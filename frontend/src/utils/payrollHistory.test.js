import test from "node:test";
import assert from "node:assert/strict";
import {
  appendPayslipSnapshot,
  createPayslipSnapshot,
  findPayslipSnapshot,
  getPayslipDirectoryPeriods,
  getPayslipPeriodsThroughNextJanuary,
  getUpcomingPayslipPeriods,
  refreshPayslipSnapshotsForAttendance,
  removePayslipSnapshot,
} from "./payrollHistory.js";
import { getPayrollPeriodForDate } from "./payrollPeriods.js";

const period = { startDate: "2026-10-26", endDate: "2026-11-10" };
const createSnapshot = (endDate = period.endDate) => createPayslipSnapshot({
  employeeId: "employee-1",
  employeeName: "Example Employee",
  period: endDate === period.endDate
    ? period
    : getPayrollPeriodForDate(endDate),
  generatedAt: "2026-11-03T00:00:00.000Z",
  summary: {
    recordedEarnings: 1000,
    regularHours: 8,
    overtimeHours: 1,
  },
  earningsBreakdown: { items: [{ id: "basicPay", total: 1000 }] },
  deductions: {
    items: [{ id: "sss", amount: 50 }],
    total: 50,
    employeeContributionTotal: 50,
  },
  netPay: 950,
  settings: { dailyWage: "1000", overtimeMultiplier: "1.25" },
});

test("payslip snapshots preserve period calculations and reject duplicates", () => {
  const first = createSnapshot();
  const history = appendPayslipSnapshot([], first);

  assert.equal(history.length, 1);
  assert.equal(findPayslipSnapshot(history, "employee-1", period), first);
  assert.throws(
    () => appendPayslipSnapshot(history, createSnapshot()),
    /already exists/,
  );
});

test("payslip history keeps distinct payroll periods", () => {
  const current = createSnapshot();
  const following = createSnapshot("2026-11-25");
  const history = appendPayslipSnapshot(
    appendPayslipSnapshot([], current),
    following,
  );

  assert.deepEqual(history.map((snapshot) => snapshot.period.endDate), [
    "2026-11-10",
    "2026-11-25",
  ]);
});

test("active payslip periods include the current period and one future period", () => {
  const currentPeriod = getPayrollPeriodForDate("2026-11-15");
  const options = getUpcomingPayslipPeriods(
    currentPeriod,
    [],
    "employee-1",
  );

  assert.deepEqual(
    options.map(({ period, isCurrent }) => [
      period.startDate,
      period.endDate,
      isCurrent,
    ]),
    [
      ["2026-11-11", "2026-11-25", true],
      ["2026-11-26", "2026-12-10", false],
    ],
  );
});

test("payslip cutoff directory includes future periods through the next January", () => {
  const currentPeriod = getPayrollPeriodForDate("2026-11-15");
  const periods = getPayslipPeriodsThroughNextJanuary(currentPeriod, 2026);

  assert.deepEqual(
    periods.map(({ period, isCurrent }) => [period.endDate, isCurrent]),
    [
      ["2026-11-25", true],
      ["2026-12-10", false],
      ["2026-12-25", false],
      ["2027-01-10", false],
      ["2027-01-25", false],
    ],
  );
});

test("payslip directory expands to the full year when the year begins", () => {
  const currentPeriod = getPayrollPeriodForDate("2027-01-15");
  const periods = getPayslipPeriodsThroughNextJanuary(currentPeriod, 2027);
  const endDates = periods.map(({ period }) => period.endDate);

  assert.equal(endDates.length, 25);
  assert.equal(endDates[0], "2027-01-25");
  assert.deepEqual(endDates.slice(-4), [
    "2027-12-10",
    "2027-12-25",
    "2028-01-10",
    "2028-01-25",
  ]);
});

test("snapshotted periods disappear from active payslip periods", () => {
  const currentPeriod = getPayrollPeriodForDate("2026-11-15");
  const options = getUpcomingPayslipPeriods(
    currentPeriod,
    [
      { employeeId: "employee-1", period: currentPeriod },
      {
        employeeId: "employee-1",
        period: getPayrollPeriodForDate("2026-11-26"),
      },
      {
        employeeId: "another-employee",
        period: getPayrollPeriodForDate("2026-12-11"),
      },
    ],
    "employee-1",
  );

  assert.deepEqual(
    options.map(({ period, isCurrent }) => [
      period.startDate,
      period.endDate,
      isCurrent,
    ]),
    [
      ["2026-12-11", "2026-12-25", false],
      ["2026-12-26", "2027-01-10", false],
    ],
  );
});

test("payslip cutoff directory keeps past estimates available after a snapshot is deleted", () => {
  const currentPeriod = getPayrollPeriodForDate("2026-11-15");
  const firstFuturePeriod = getPayrollPeriodForDate("2026-11-26");
  const secondFuturePeriod = getPayrollPeriodForDate("2026-12-11");
  const unsavedPreviousPeriod = getPayrollPeriodForDate("2026-10-25");
  const savedPreviousPayslip = createSnapshot();
  const directoryPeriods = getPayslipDirectoryPeriods({
    currentPeriod,
    activePeriods: [
      { period: currentPeriod, isCurrent: true },
      { period: firstFuturePeriod, isCurrent: false },
      { period: secondFuturePeriod, isCurrent: false },
    ],
    payrollPeriods: [
      { period: currentPeriod, isCurrent: true, netPay: 900 },
      { period: unsavedPreviousPeriod, isCurrent: false, netPay: 800 },
    ],
    payslipHistory: [savedPreviousPayslip],
  });

  assert.deepEqual(
    directoryPeriods.map(({ period }) => period.endDate),
    [
      currentPeriod.endDate,
      firstFuturePeriod.endDate,
      secondFuturePeriod.endDate,
      unsavedPreviousPeriod.endDate,
      savedPreviousPayslip.period.endDate,
    ],
  );
  assert.equal(
    directoryPeriods.find(
      ({ period }) => period.endDate === unsavedPreviousPeriod.endDate,
    ).netPay,
    800,
  );
});

test("deleted Nov 26-Dec 10 cutoff remains available after Dec 11", () => {
  const currentPeriod = getPayrollPeriodForDate("2026-12-14");
  const deletedPeriod = getPayrollPeriodForDate("2026-12-04");
  const directoryPeriods = getPayslipDirectoryPeriods({
    currentPeriod,
    activePeriods: [
      { period: currentPeriod, isCurrent: true },
      {
        period: getPayrollPeriodForDate("2026-12-26"),
        isCurrent: false,
      },
    ],
    payrollPeriods: [
      { period: currentPeriod, netPay: 1200 },
      { period: deletedPeriod, netPay: 950 },
    ],
    payslipHistory: [],
  });

  const availableDeletedPeriod = directoryPeriods.find(
    ({ period }) => period.endDate === "2026-12-10",
  );
  assert.deepEqual(availableDeletedPeriod.period, {
    startDate: "2026-11-26",
    endDate: "2026-12-10",
  });
  assert.equal(availableDeletedPeriod.netPay, 950);
});

test("payslip snapshots require a valid semi-monthly period", () => {
  assert.throws(
    () => createPayslipSnapshot({
      ...createSnapshot(),
      period: { startDate: "2026-11-02", endDate: "2026-11-30" },
    }),
    /invalid payroll data/,
  );
});

test("payslip snapshots accept a full calendar month", () => {
  const snapshot = createPayslipSnapshot({
    ...createSnapshot(),
    period: { startDate: "2026-11-01", endDate: "2026-11-30" },
  });

  assert.equal(snapshot.period.startDate, "2026-11-01");
  assert.equal(snapshot.period.endDate, "2026-11-30");
});

test("removes a saved payslip without changing the existing history", () => {
  const first = createSnapshot("2026-11-25");
  const second = createSnapshot();
  const history = [first, second];

  assert.deepEqual(removePayslipSnapshot(history, first.id), [second]);
  assert.deepEqual(history, [first, second]);
  assert.throws(
    () => removePayslipSnapshot(history, "missing"),
    /could not be found/,
  );
});

test("attendance edits refresh saved cutoffs in the edited period and month", () => {
  const employeeSnapshot = createSnapshot();
  const secondCutoff = createSnapshot("2026-11-25");
  const otherMonth = createSnapshot("2026-12-10");
  const otherEmployee = createPayslipSnapshot({
    ...employeeSnapshot,
    employeeId: "employee-2",
    period,
  });
  const history = [
    employeeSnapshot,
    secondCutoff,
    otherMonth,
    otherEmployee,
  ];
  const previousAttendance = { "2026-10-30": { type: "Present", hours: 8 } };
  const attendance = { "2026-10-30": { type: "Present", hours: 9 } };
  const refreshed = refreshPayslipSnapshotsForAttendance(
    history,
    previousAttendance,
    attendance,
    "employee-1",
    (snapshot) => ({ ...snapshot, netPay: snapshot.netPay + 10 }),
  );

  assert.notEqual(refreshed, history);
  assert.equal(refreshed[0].netPay, employeeSnapshot.netPay + 10);
  assert.equal(refreshed[1].netPay, secondCutoff.netPay + 10);
  assert.equal(refreshed[2], otherMonth);
  assert.equal(refreshed[3], otherEmployee);
  assert.equal(history[0].netPay, employeeSnapshot.netPay);
});

test("attendance edits outside a saved month leave its snapshot unchanged", () => {
  const snapshot = createSnapshot();
  const history = [snapshot];
  const refreshed = refreshPayslipSnapshotsForAttendance(
    history,
    { "2026-12-05": { type: "Present" } },
    { "2026-12-05": { type: "Absent" } },
    "employee-1",
    () => {
      throw new Error("An unrelated cutoff must not be refreshed.");
    },
  );

  assert.equal(refreshed, history);
});
