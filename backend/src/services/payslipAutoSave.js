import {
  decryptPrivateFinancialData,
  encryptPrivateFinancialData,
} from "./privateFinancialData.js";
import { validatePrivateFinancialData } from "./apiService.js";
import {
  extractPrivateFinancialData,
  extractPrivateFinancialSettings,
  mergeAttendancePunches,
  mergeLocalPrivateAttendance,
  mergePrivateFinancialData,
} from "../../../frontend/src/lib/privateFinancialData.js";
import { holidayCalendarByYear } from "../../../frontend/src/data/holidayCalendar.js";
import {
  calculateCutoffPayrollDeductions,
  getPayrollDeductionSettingsDefaults,
} from "../../../frontend/src/utils/payrollDeductions.js";
import {
  calculateAttendancePayroll,
  getPayrollSettingsForDate,
} from "../../../frontend/src/utils/payrollCalculation.js";
import {
  getHolidayClassification,
  getHolidayForDate,
} from "../../../frontend/src/utils/holidayUtils.js";
import {
  getIncentivesForPeriod,
} from "../../../frontend/src/utils/incentiveTracker.js";
import {
  appendPayslipSnapshot,
  createPayslipSnapshot,
} from "../../../frontend/src/utils/payrollHistory.js";
import {
  getPayrollPeriodForDate,
  getPayrollPeriodForMonth,
  getPreviousPayrollPeriod,
  summarizePayrollPeriod,
} from "../../../frontend/src/utils/payrollPeriods.js";
import { summarizePayrollEarningsBreakdown } from "../../../frontend/src/utils/payrollEarningsBreakdown.js";

const PAYSLIP_AUTO_SAVE_TIME_ZONE = "Asia/Manila";
const SCHEDULER_INTERVAL_MS = 15_000;
const RETRY_INTERVAL_MS = 60_000;
const DEFAULT_ATTENDANCE = { type: "Unassigned" };
const MANILA_DATE_TIME_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: PAYSLIP_AUTO_SAVE_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getManilaDateTimeParts(date) {
  const parts = Object.fromEntries(
    MANILA_DATE_TIME_FORMATTER.formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map(({ type, value }) => [type, Number(value)]),
  );
  return {
    date: `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`,
    hour: parts.hour,
    minute: parts.minute,
  };
}

export function getDuePayslipAutoSavePeriod(now = new Date()) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError("A valid current date is required.");
  }

  const { date, hour, minute } = getManilaDateTimeParts(now);
  let period = getPayrollPeriodForDate(date);
  if (!period) return null;

  if (period.endDate !== date) {
    period = getPreviousPayrollPeriod(period);
  }
  if (!period) return null;

  if (
    period.endDate === date &&
    (hour < 23 || (hour === 23 && minute < 59))
  ) {
    return null;
  }

  return period;
}

function hasPayslipForPeriod(payslips, employeeId, period) {
  return payslips.some(
    (snapshot) =>
      snapshot?.employeeId === employeeId &&
      snapshot?.period?.startDate === period.startDate &&
      snapshot?.period?.endDate === period.endDate,
  );
}

function createAutomaticPayslipSnapshot({
  userId,
  employeeName,
  data,
  workspaceData,
  punchRows,
  period,
  generatedAt,
}) {
  const settings = extractPrivateFinancialSettings(data.settings);
  const payrollSettingsHistory = Array.isArray(settings.payrollSettingsHistory)
    ? settings.payrollSettingsHistory
    : [];
  const incentives = Array.isArray(settings.employeeIncentives)
    ? settings.employeeIncentives
    : [];
  const holidays = (
    Array.isArray(workspaceData.holidays)
      ? workspaceData.holidays
      : (holidayCalendarByYear[2026] || []).map((holiday) => ({
          ...holiday,
          enabled: true,
        }))
  ).filter(isObject);
  const locality =
    typeof workspaceData.selectedLocality === "string"
      ? workspaceData.selectedLocality
      : "";
  const holidayEligibilityConfirmed =
    workspaceData.holidayEligibilityConfirmed === true;
  const workspaceAttendance = mergeAttendancePunches(
    workspaceData.attendance,
    punchRows,
  );
  const attendance = mergeLocalPrivateAttendance(
    workspaceAttendance,
    data.attendance,
  );
  const payrollAttendance = { ...attendance };

  for (const holiday of holidays) {
    if (
      typeof holiday.date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(holiday.date)
    ) {
      continue;
    }
    if (payrollAttendance[holiday.date]) continue;
    const applicableHoliday = getHolidayForDate(
      holidays,
      holiday.date,
      locality,
    );
    if (
      getHolidayClassification(applicableHoliday) === "Regular Holiday" &&
      /^\d{4}-\d{2}-\d{2}$/.test(holiday.date)
    ) {
      payrollAttendance[holiday.date] = DEFAULT_ATTENDANCE;
    }
  }

  const getSettingsAtDate = (date) =>
    getPayrollSettingsForDate(payrollSettingsHistory, settings, date);
  const getRecordCalculation = (record, date) =>
    calculateAttendancePayroll({
      record,
      date,
      settings: getSettingsAtDate(date),
      holiday: getHolidayForDate(holidays, date, locality),
      holidayEligibilityConfirmed,
    });
  const getRecordEarnings = (record, date) =>
    getRecordCalculation(record, date).earnings;
  const getRecordBreakdown = (record, date) =>
    getRecordCalculation(record, date).breakdown;
  const getRecordHours = (record, date) =>
    getRecordCalculation(record, date).hours;
  const summary = summarizePayrollPeriod(
    payrollAttendance,
    period,
    getRecordEarnings,
    incentives,
    getRecordHours,
  );
  const hasAttendanceInPeriod = Object.keys(attendance).some(
    (date) => date >= period.startDate && date <= period.endDate,
  );
  const hasIncentivesInPeriod =
    getIncentivesForPeriod(incentives, period).length > 0;
  if (
    !hasAttendanceInPeriod &&
    !hasIncentivesInPeriod &&
    summary.recordedEarnings === 0
  ) {
    return null;
  }

  const payrollMonth = period.endDate.slice(0, 7);
  const monthlyGrossPay = [10, 25].reduce(
    (total, cutoffDay) =>
      total +
      summarizePayrollPeriod(
        payrollAttendance,
        getPayrollPeriodForMonth(payrollMonth, cutoffDay),
        getRecordEarnings,
        incentives,
        getRecordHours,
      ).recordedEarnings,
    0,
  );
  const periodSettings = getSettingsAtDate(period.endDate);
  const deductionSettings =
    getPayrollDeductionSettingsDefaults(periodSettings);
  const deductions = calculateCutoffPayrollDeductions({
    period,
    mode: deductionSettings.payrollDeductionMode,
    monthlyGrossPay,
    manualPerPaycheck: {
      sss: deductionSettings.manualSssPerPaycheck,
      philHealth: deductionSettings.manualPhilHealthPerPaycheck,
      pagIbig: deductionSettings.manualPagIbigPerPaycheck,
    },
    settings: deductionSettings,
  });
  const earningsBreakdown = summarizePayrollEarningsBreakdown(
    payrollAttendance,
    period,
    getRecordBreakdown,
    incentives,
    payrollSettingsHistory,
  );

  return createPayslipSnapshot({
    employeeId: userId,
    employeeName,
    period,
    generatedAt: generatedAt.toISOString(),
    summary,
    earningsBreakdown,
    deductions,
    netPay: summary.recordedEarnings - deductions.total,
    settings: {
      dailyWage: periodSettings.dailyWage,
      dailyAllowance: periodSettings.dailyAllowance,
      overtimeMultiplier: periodSettings.overtimeMultiplier,
      nightDifferential: periodSettings.nightDifferential,
      payrollDeductions: deductionSettings,
    },
  });
}

async function getEmployeeName(database, userId) {
  const users = database.collection("user");
  const user =
    (await users.findOne({ _id: userId }, { projection: { name: 1 } })) ||
    (await users.findOne({ id: userId }, { projection: { name: 1 } }));
  return typeof user?.name === "string" && user.name.trim()
    ? user.name
    : "Employee";
}

async function autoSavePayslipForUser({
  database,
  config,
  userId,
  period,
  generatedAt,
  initialPrivateRecord,
}) {
  const privateFinancialData = database.collection("private_financial_data");
  const workspaces = database.collection("workspaces");
  const punches = database.collection("attendance_punches");
  let privateRecord = initialPrivateRecord;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const workspaceDocument = await workspaces.findOne({ _id: userId });
    const legacyFinancialData = extractPrivateFinancialData(
      workspaceDocument?.data,
    );
    if (!privateRecord && !legacyFinancialData.hasData) return false;

    const storedFinancialData = privateRecord
      ? validatePrivateFinancialData(
          decryptPrivateFinancialData(
            privateRecord,
            config.privateDataEncryptionKey,
            userId,
          ),
        )
      : legacyFinancialData.data;
    const data = validatePrivateFinancialData(
      mergePrivateFinancialData(
        legacyFinancialData.data,
        storedFinancialData,
      ),
    );
    if (hasPayslipForPeriod(data.payslips, userId, period)) return false;

    const workspaceData = isObject(workspaceDocument?.data)
      ? workspaceDocument.data
      : {};
    const punchRows = await punches
      .find({ userId }, { projection: { shiftDate: 1, attendanceRecord: 1 } })
      .toArray();
    const snapshot = createAutomaticPayslipSnapshot({
      userId,
      employeeName: await getEmployeeName(database, userId),
      data,
      workspaceData,
      punchRows: punchRows.map((row) => ({
        shift_date: row.shiftDate,
        attendance_record: row.attendanceRecord,
      })),
      period,
      generatedAt,
    });
    if (!snapshot) return false;

    const nextPayslips = appendPayslipSnapshot(data.payslips, snapshot);
    const nextData = validatePrivateFinancialData({
      ...data,
      payslips: nextPayslips,
    });
    const encrypted = encryptPrivateFinancialData(
      nextData,
      config.privateDataEncryptionKey,
      userId,
    );
    const updatedAt = new Date();

    if (privateRecord) {
      const revision = privateRecord.revision;
      if (!Number.isSafeInteger(revision) || revision < 1) {
        throw new Error("Private financial data has an invalid revision.");
      }
      const result = await privateFinancialData.updateOne(
        { _id: userId, revision },
        {
          $set: { ...encrypted, updatedAt },
          $inc: { revision: 1 },
        },
      );
      if (result.matchedCount === 1) return true;
    } else {
      try {
        await privateFinancialData.insertOne({
          _id: userId,
          ...encrypted,
          revision: 1,
          updatedAt,
        });
        return true;
      } catch (error) {
        if (error?.code !== 11000) throw error;
      }
    }

    privateRecord = await privateFinancialData.findOne({ _id: userId });
  }

  throw new Error("Private financial data kept changing during auto-save.");
}

export async function autoSavePayslipsForPeriod({
  database,
  config,
  period,
  generatedAt = new Date(),
}) {
  if (
    !period ||
    getPayrollPeriodForDate(period.endDate)?.startDate !== period.startDate
  ) {
    throw new Error("The auto-save payroll period is invalid.");
  }
  if (
    !Buffer.isBuffer(config?.privateDataEncryptionKey) ||
    config.privateDataEncryptionKey.length !== 32
  ) {
    throw new Error("Private financial data encryption is not configured.");
  }

  let savedCount = 0;
  let failedCount = 0;
  const processedUserIds = new Set();
  const financialDataCursor = database
    .collection("private_financial_data")
    .find({});

  for await (const privateRecord of financialDataCursor) {
    const userId = String(privateRecord?._id ?? "");
    if (!userId) continue;
    processedUserIds.add(userId);
    try {
      if (
        await autoSavePayslipForUser({
          database,
          config,
          userId,
          period,
          generatedAt,
          initialPrivateRecord: privateRecord,
        })
      ) {
        savedCount += 1;
      }
    } catch (error) {
      failedCount += 1;
      console.error("Automatic payslip save failed for an account.", {
        periodEndDate: period.endDate,
        name: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  const workspaceCursor = database.collection("workspaces").find({});
  for await (const workspaceDocument of workspaceCursor) {
    const userId = String(workspaceDocument?._id ?? "");
    if (!userId || processedUserIds.has(userId)) continue;
    if (!extractPrivateFinancialData(workspaceDocument.data).hasData) continue;

    try {
      if (
        await autoSavePayslipForUser({
          database,
          config,
          userId,
          period,
          generatedAt,
        })
      ) {
        savedCount += 1;
      }
    } catch (error) {
      failedCount += 1;
      console.error("Automatic payslip save failed for an account.", {
        periodEndDate: period.endDate,
        name: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  return { savedCount, failedCount };
}

export function startPayslipAutoSaveScheduler({
  loadMongoDb,
  config,
  intervalMs = SCHEDULER_INTERVAL_MS,
  now = () => new Date(),
}) {
  if (
    !Buffer.isBuffer(config?.privateDataEncryptionKey) ||
    config.privateDataEncryptionKey.length !== 32
  ) {
    console.error(
      "Automatic payslip saves are disabled because private-data encryption is not configured.",
    );
    return () => {};
  }

  let running = false;
  let completedPeriodEndDate = "";
  let lastAttemptPeriodEndDate = "";
  let lastAttemptAt = 0;
  const checkForDuePayslips = async () => {
    if (running) return;
    const currentTime = now();
    const period = getDuePayslipAutoSavePeriod(currentTime);
    if (!period || period.endDate === completedPeriodEndDate) return;

    const wallClockNow = Date.now();
    if (
      period.endDate === lastAttemptPeriodEndDate &&
      wallClockNow - lastAttemptAt < RETRY_INTERVAL_MS
    ) {
      return;
    }

    running = true;
    lastAttemptPeriodEndDate = period.endDate;
    lastAttemptAt = wallClockNow;
    try {
      const database = await loadMongoDb();
      const result = await autoSavePayslipsForPeriod({
        database,
        config,
        period,
        generatedAt: currentTime,
      });
      if (result.failedCount === 0) {
        completedPeriodEndDate = period.endDate;
      }
    } catch (error) {
      console.error("Automatic payslip scheduler failed.", {
        periodEndDate: period.endDate,
        name: error instanceof Error ? error.name : "UnknownError",
      });
    } finally {
      running = false;
    }
  };

  void checkForDuePayslips();
  const timer = setInterval(() => {
    void checkForDuePayslips();
  }, intervalMs);
  timer.unref?.();

  return () => clearInterval(timer);
}
