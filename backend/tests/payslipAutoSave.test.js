import test from "node:test";
import assert from "node:assert/strict";
import {
  autoSavePayslipsForPeriod,
  getDuePayslipAutoSavePeriod,
} from "../src/services/payslipAutoSave.js";
import {
  decryptPrivateFinancialData,
  encryptPrivateFinancialData,
} from "../src/services/privateFinancialData.js";

function createCursor(getItems) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const item of getItems()) yield item;
    },
  };
}

test("payslip auto-save is due at 11:59 PM Manila time on cutoff dates", () => {
  assert.equal(
    getDuePayslipAutoSavePeriod(new Date("2026-11-25T15:58:00.000Z")),
    null,
  );
  assert.deepEqual(
    getDuePayslipAutoSavePeriod(new Date("2026-11-25T15:59:00.000Z")),
    { startDate: "2026-11-11", endDate: "2026-11-25" },
  );
  assert.deepEqual(
    getDuePayslipAutoSavePeriod(new Date("2026-11-25T16:00:00.000Z")),
    { startDate: "2026-11-11", endDate: "2026-11-25" },
  );
});

test("auto-save persists one encrypted payslip and skips an existing snapshot", async () => {
  const userId = "employee-1";
  const key = Buffer.alloc(32, 7);
  const config = { privateDataEncryptionKey: key };
  const initialData = {
    settings: {
      dailyWage: "1000",
      payrollBasis: "daily",
      workingDaysFactor: "26",
      monthlySalary: "0",
      overtimeMultiplier: "1.25",
      dailyAllowance: "0",
      nightDifferential: "10",
      payrollDeductionMode: "manual",
    },
    attendance: {
      "2026-11-15": { est: "1000" },
    },
    payslips: [],
  };
  let privateRecord = {
    _id: userId,
    ...encryptPrivateFinancialData(initialData, key, userId),
    revision: 1,
  };
  const workspaceDocument = {
    _id: userId,
    data: {
      attendance: {
        "2026-11-15": { type: "Leave", leaveCode: "SL" },
      },
      holidays: [],
      selectedLocality: "",
      holidayEligibilityConfirmed: false,
    },
  };
  const privateFinancialDataCollection = {
    find: () => createCursor(() => [privateRecord]),
    findOne: async () => privateRecord,
    updateOne: async (filter, update) => {
      if (privateRecord.revision !== filter.revision) {
        return { matchedCount: 0 };
      }
      Object.assign(privateRecord, update.$set);
      privateRecord.revision += update.$inc.revision;
      return { matchedCount: 1 };
    },
    insertOne: async (record) => {
      privateRecord = record;
    },
  };
  const database = {
    collection(name) {
      if (name === "private_financial_data") {
        return privateFinancialDataCollection;
      }
      if (name === "workspaces") {
        return {
          findOne: async () => workspaceDocument,
          find: () => createCursor(() => []),
        };
      }
      if (name === "attendance_punches") {
        return {
          find: () => ({ toArray: async () => [] }),
        };
      }
      if (name === "user") {
        return {
          findOne: async () => ({ name: "Example Employee" }),
        };
      }
      throw new Error(`Unexpected collection: ${name}`);
    },
  };
  const period = { startDate: "2026-11-11", endDate: "2026-11-25" };
  const generatedAt = new Date("2026-11-25T15:59:00.000Z");

  const firstSave = await autoSavePayslipsForPeriod({
    database,
    config,
    period,
    generatedAt,
  });
  const savedData = decryptPrivateFinancialData(
    privateRecord,
    key,
    userId,
  );

  assert.deepEqual(firstSave, { savedCount: 1, failedCount: 0 });
  assert.equal(privateRecord.revision, 2);
  assert.equal(savedData.payslips.length, 1);
  assert.equal(savedData.payslips[0].period.endDate, period.endDate);
  assert.equal(savedData.payslips[0].employeeName, "Example Employee");
  assert.equal(savedData.payslips[0].summary.recordedEarnings, 1000);

  const secondSave = await autoSavePayslipsForPeriod({
    database,
    config,
    period,
    generatedAt,
  });

  assert.deepEqual(secondSave, { savedCount: 0, failedCount: 0 });
  assert.equal(privateRecord.revision, 2);
});
