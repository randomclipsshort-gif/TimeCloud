import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Header from "./components/layout/Header.jsx";
import AuthPage from "./components/AuthPage.jsx";
import ManualEntryModal from "./components/modals/ManualEntryModal.jsx";
import AssignShiftModal from "./components/modals/AssignShiftModal.jsx";
import GrantLeaveModal from "./components/modals/GrantLeaveModal.jsx";
import PayslipModal from "./components/modals/PayslipModal.jsx";
import ConfirmationDialog from "./components/ui/ConfirmationDialog.jsx";
import ShiftIcon from "./components/ui/ShiftIcon.jsx";
import FeatureErrorBoundary from "./components/ui/FeatureErrorBoundary.jsx";
import { useToast } from "./components/ui/ToastProvider.jsx";
import { holidayCalendarByYear } from "./data/holidayCalendar.js";
import {
  getHolidayClassification,
  getHolidayForDate,
} from "./utils/holidayUtils.js";
import {
  calculateHolidayPay,
  getAttendanceHours,
  hasAttendanceTimeData,
  holidayPayRules,
} from "./utils/holidayPay.js";
import { getAttendancePunchAvailability } from "./utils/attendancePunchRules.js";
import {
  AUTH_ACTIVITY_WRITE_INTERVAL_MS,
  AUTH_IDLE_TIMEOUT_MS,
  getInitialAuthActivityTimestamp,
  getAuthActivityStorageKey,
  isAuthSessionExpired,
  parseAuthActivityTimestamp,
} from "./lib/authSessionTimeout.js";
import {
  calculateCutoffPayrollDeductions,
  getPayrollDeductionSettingsDefaults,
  payrollContributions,
  payrollDeductionSettingKeys,
  sumCutoffPayrollDeductions,
} from "./utils/payrollDeductions.js";
import {
  calculateAttendancePayroll,
  getEstimatedAttendanceEarnings,
  getPayrollDailyWage,
  getPayrollSettingsForDate,
} from "./utils/payrollCalculation.js";
import {
  createPayrollSettingsUpdate,
  recalculatePrivateAttendance,
} from "./utils/payrollSettingsService.js";
import {
  createCalendarRangeController,
  getDateRangePosition,
  getInclusiveDateKeys,
  normalizeDateRange,
} from "./utils/calendarRange.js";
import {
  clearShiftAndAttendanceRecord,
  createShiftAssignmentUpdates,
  canReplaceManualAttendanceRecord,
  getExpectedPaidMinutes,
  getShiftDurationMinutes,
  getManualEntryRangeConflicts,
  normalizeShiftTime,
  requiresQuickShiftForManualEntry,
} from "./utils/shiftAssignment.js";
import { summarizePayrollEarningsBreakdown } from "./utils/payrollEarningsBreakdown.js";
import {
  getIncentiveTotal,
  getIncentivesForDate,
  getIncentivesForPeriod,
} from "./utils/incentiveTracker.js";
import {
  appendPayslipSnapshot,
  createPayslipSnapshot,
  findPayslipSnapshot,
  getPayslipDirectoryPeriods,
  getPayslipPeriodsThroughNextJanuary,
  getUpcomingPayslipPeriods,
  refreshPayslipSnapshotsForAttendance,
  removePayslipSnapshot,
} from "./utils/payrollHistory.js";
import {
  getBudgetUtilization,
  getExpenseDate,
  getExpensesForMonth,
  getExpensesForPeriod,
} from "./utils/expenseTracker.js";
import {
  appendTravelExpense,
  getTravelPlanStatus,
  removeTravelPlan,
  removeTravelExpense,
  replaceTravelExpense,
  validateTravelExpense,
  validateTravelPlan,
} from "./utils/travelPlanner.js";
import {
  getCalendarPayrollPeriod,
  formatPayrollPeriod,
  getNextPayrollPeriod,
  getPreviousPayrollPeriod,
  getPayrollPeriodForDate,
  getPayrollPeriodForMonth,
  isPayrollPeriodEarningsAvailable,
  summarizePayrollPeriod,
} from "./utils/payrollPeriods.js";
import { authClient } from "./lib/authClient.js";
import {
  clearPunchForShift,
  clockInForShift,
  clockOutForShift,
  emptyWorkspace,
  loadWorkspace,
  migrateLegacyPrivateFinancialData,
  savePrivateFinancialData,
  saveWorkspace,
} from "./lib/workspace.js";
import {
  extractPrivateFinancialSettings,
  localPrivateFinancialDefaults,
  mergeLocalPrivateAttendance,
  mergeLocalPrivateAttendanceRecord,
  mergePrivateFinancialData,
  serializeWorkspaceForCloud,
} from "./lib/privateFinancialData.js";
import { unlockLegacySalaryVault } from "./lib/legacySalaryVault.js";

const DashboardContent = lazy(() => import("./components/DashboardContent.jsx"));
const SettingsModal = lazy(() =>
  import("./components/modals/SettingsModal.jsx"),
);

const months = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const monthAbbreviations = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const defaultEarlyPunchWindowMinutes = 15;
const defaultLateGracePeriodMinutes = 15;
const defaultAttendance = {
  type: "Unassigned",
  shift: "No Shift Assigned",
  wageRate: "0%",
  base: "P0.00",
  ot: "P0.00",
  penalty: "P0.00",
  est: "P0.00 PHP",
  assigned: "No shift assigned",
  in: "—",
  out: "—",
  dots: [],
  badges: [{ text: "No Shift Assigned", color: "bg-slate-100 text-slate-600" }],
};
const defaultShiftTemplates = [
  {
    id: "rest-day",
    name: "Rest Day",
    label: "Rest Day",
    range: "No working hours",
    assigned: "Rest Day",
    icon: "fa-calendar-xmark",
    iconColor: "text-slate-600",
    protected: true,
    isDefault: true,
  },
];

function normalizeShiftTemplateDefaults(templates) {
  if (!Array.isArray(templates) || templates.length === 0) {
    return defaultShiftTemplates;
  }
  const defaultTemplate =
    templates.find((template) => template.isDefault) ||
    templates.find(
      (template) =>
        template.id !== "rest-day" &&
        template.startTime &&
        template.endTime,
    ) ||
    templates.find((template) => template.id === "rest-day") ||
    templates[0];
  return templates.map((template) => ({
    ...template,
    isDefault: template.id === defaultTemplate.id,
  }));
}

function getDefaultShiftTemplateId(templates) {
  return (
    templates.find((template) => template.isDefault)?.id ||
    templates.find((template) => template.id === "rest-day")?.id ||
    templates[0]?.id ||
    "rest-day"
  );
}
const leaveTypes = {
  VL: {
    name: "Vacation Leave",
    icon: "fa-umbrella-beach",
    badgeColor: "bg-amber-100 text-amber-800",
  },
  SL: {
    name: "Sick Leave",
    icon: "fa-kit-medical",
    badgeColor: "bg-sky-100 text-sky-800",
  },
  EL: {
    name: "Emergency Leave",
    icon: "fa-kit-medical",
    badgeColor: "bg-rose-100 text-rose-800",
  },
};
const formatDate = (year, monthIndex, day) =>
  `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

function formatCalendarRangeDate(dateKey) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
  }).format(new Date(year, month - 1, day));
}

function getAttendanceKey(monthIndex, day, year) {
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function formatDuration(minutes) {
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours === 0) return `${remainingMinutes}m`;
  if (remainingMinutes === 0) return `${hours}h`;
  return `${hours}h ${remainingMinutes}m`;
}

function getRecord(records, monthIndex, day, year) {
  const key = getAttendanceKey(monthIndex, day, year);
  return (key && records[key]) || defaultAttendance;
}

function isAttendanceClearable(record) {
  const hasAssignedShift =
    record.type === "Rest Day" ||
    record.hasAssignedShift === true ||
    Boolean(record.shiftStartTime && record.shiftEndTime);
  return hasAssignedShift || record.type !== "Unassigned";
}

function getAmount(value) {
  const amount = Number(String(value).replace(/[^\d.-]/g, ""));
  return Number.isFinite(amount) ? amount : 0;
}

function getManilaTimestamp(date, minuteOffset) {
  const [yearValue, monthValue, dayValue] = date.split("-").map(Number);
  const utcMilliseconds =
    Date.UTC(yearValue, monthValue - 1, dayValue) +
    minuteOffset * 60_000 -
    8 * 60 * 60_000;
  return new Date(utcMilliseconds).toISOString();
}

function getWorkspaceLoadErrorMessage(error) {
  const code = typeof error?.code === "string" ? error.code : "";

  if (code === "AUTH_REQUIRED") {
    return "This cloud-data request was rejected because the server did not recognize an authenticated session. Refresh and try again; if the problem continues, sign in again.";
  }
  return "Cloud data could not be loaded. Check your connection and try again.";
}

function formatPayAmount(amount) {
  return `P${amount.toFixed(2)}`;
}

function parseTimeMinutes(time) {
  if (!time) return null;
  const match = time.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const meridiem = match[3]?.toUpperCase();
  if (minute > 59 || hour > (meridiem ? 12 : 23) || (meridiem && hour < 1))
    return null;
  if (meridiem) hour = (hour % 12) + (meridiem === "PM" ? 12 : 0);
  return hour * 60 + minute;
}

function applyNightDifferential(record, calculation) {
  if (calculation.status === "not-applicable") {
    return { ...record, payrollCalculationNotice: "" };
  }
  if (calculation.status !== "ready") {
    return {
      ...record,
      payrollCalculationStatus: calculation.status,
      payrollCalculationMessage: calculation.reasons.join(" "),
      payrollCalculationNotice: "",
    };
  }
  const componentTotal =
    (Number(calculation.nightDifferentialPay) || 0) +
    (Number(calculation.overtimePay) || 0);
  return {
    ...record,
    base:
      calculation.dailyWage == null
        ? record.base
        : formatPayAmount(calculation.dailyWage),
    ot: formatPayAmount(componentTotal),
    est: `${formatPayAmount(calculation.earnings)} PHP`,
    payrollCalculationStatus: calculation.status,
    payrollCalculationMessage: "",
    payrollCalculationNotice: calculation.notice || "",
  };
}

function applyHoliday(record, holiday) {
  if (!holiday) return record;
  const classification = getHolidayClassification(holiday);
  const hasAttendance = hasValidAttendanceRecord(record);
  const hasAttendanceTime =
    record.type !== "Absent" &&
    (record.clockedIn || hasAttendanceTimeData(record));
  const isUnworkedRegularHoliday =
    classification === "Regular Holiday" &&
    (record.type === "Absent" || !hasAttendanceTime);
  const holidayDutyLabel =
    record.type === "Absent"
      ? "Unworked Holiday"
      : isUnworkedRegularHoliday
        ? "Holiday Pay"
        : record.type === "Rest Day"
          ? "Rest Day"
          : record.type === "Leave"
            ? "On Leave"
            : record.type === "Unassigned"
              ? "Not Scheduled"
              : hasAttendance
                ? "Holiday Duty"
                : "No attendance recorded";
  return {
    ...record,
    holidayName: holiday.name,
    holidayClassification: classification,
    holidayDescription: holiday.description || "",
    holidayLocality: holiday.locality || "",
    holidayUnworked: record.type === "Absent" || isUnworkedRegularHoliday,
    holidayDutyLabel:
      classification === "Company Break" ? "Company Break" : holidayDutyLabel,
  };
}

function formatCurrency(amount) {
  return `₱${amount.toLocaleString("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatTime(time, format = "12h") {
  if (!time) return "";
  const minutes = parseTimeMinutes(time);
  if (minutes === null) return "";
  const hour = Math.floor(minutes / 60) % 24;
  if (format === "24h") {
    return `${String(hour).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  }
  return `${String(hour % 12 || 12).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`;
}

function getAttendanceTimingFlags(
  record,
  timeIn = record.workStartTime,
  timeOut = record.workEndTime,
  lateGracePeriodMinutes = defaultLateGracePeriodMinutes,
) {
  if (["Absent", "Leave", "Rest Day"].includes(record.type)) {
    return {
      late: false,
      lateMinutes: 0,
      undertime: false,
      undertimeMinutes: 0,
    };
  }
  const scheduledStart = parseTimeMinutes(record.shiftStartTime);
  const scheduledEndOfDay = parseTimeMinutes(record.shiftEndTime);
  const actualStartOfDay = parseTimeMinutes(timeIn);
  const actualEndOfDay = parseTimeMinutes(timeOut);
  if (
    scheduledStart === null ||
    scheduledEndOfDay === null ||
    actualStartOfDay === null
  )
    return {
      late: false,
      lateMinutes: 0,
      undertime: false,
      undertimeMinutes: 0,
    };

  const isOvernightShift = scheduledEndOfDay <= scheduledStart;
  const scheduledEnd = isOvernightShift
    ? scheduledEndOfDay + 1440
    : scheduledEndOfDay;
  const actualStart =
    isOvernightShift && actualStartOfDay < scheduledEndOfDay
      ? actualStartOfDay + 1440
      : actualStartOfDay;
  const actualEnd =
    actualEndOfDay === null
      ? null
      : actualEndOfDay <= actualStartOfDay ||
          (isOvernightShift && actualStart >= 1440)
        ? actualEndOfDay + 1440
        : actualEndOfDay;
  const isLate = actualStart > scheduledStart + lateGracePeriodMinutes;
  const lateMinutes = isLate
    ? actualStart - scheduledStart - lateGracePeriodMinutes
    : 0;
  const undertimeMinutes =
    actualEnd === null || record.isHalfDay
      ? 0
      : Math.max(0, scheduledEnd - actualEnd);

  return {
    late: isLate,
    lateMinutes,
    undertime: actualEnd !== null && undertimeMinutes > 0,
    undertimeMinutes,
  };
}

function getTimingIndicators({
  late,
  lateMinutes,
  undertime,
  undertimeMinutes,
}) {
  return {
    dots: [
      ...(late
        ? [{ title: `Late ${lateMinutes} min`, color: "bg-orange-500" }]
        : []),
      ...(undertime
        ? [{ title: `Undertime ${undertimeMinutes} min`, color: "bg-rose-500" }]
        : []),
    ],
    badges: [
      ...(late
        ? [
            {
              text: `Late (${formatDuration(lateMinutes)})`,
              color: "bg-orange-100 text-orange-800",
            },
          ]
        : []),
      ...(undertime
        ? [
            {
              text: `Undertime (${formatDuration(undertimeMinutes)})`,
              color: "bg-rose-100 text-rose-800",
            },
          ]
        : []),
    ],
  };
}

function applyAttendanceTiming(
  record,
  timeIn = record.workStartTime,
  timeOut = record.workEndTime,
  lateGracePeriodMinutes = defaultLateGracePeriodMinutes,
) {
  const timingFlags = getAttendanceTimingFlags(
    record,
    timeIn,
    timeOut,
    lateGracePeriodMinutes,
  );
  const indicators = getTimingIndicators(timingFlags);
  return {
    ...record,
    ...timingFlags,
    dots: [
      ...(record.dots || []).filter(
        (dot) => !/^(Late|Undertime)\b/.test(dot.title),
      ),
      ...indicators.dots,
    ],
    badges: [
      ...(record.badges || []).filter(
        (badge) => !/^(Late|Undertime)\b/.test(badge.text),
      ),
      ...indicators.badges,
    ],
  };
}

function applyConfiguredAttendanceTiming(record, lateGracePeriodMinutes) {
  return applyAttendanceTiming(
    record,
    record.workStartTime,
    record.workEndTime,
    lateGracePeriodMinutes,
  );
}

function getManilaDateTime(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(
    parts.map(({ type, value }) => [type, value]),
  );
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    time: `${values.hour}:${values.minute}`,
  };
}

function getManilaTime(date = new Date()) {
  return getManilaDateTime(date).time;
}

function getShiftWindow(record, date) {
  const start = parseTimeMinutes(record.shiftStartTime);
  const endOfDay = parseTimeMinutes(record.shiftEndTime);
  if (start === null || endOfDay === null) return null;
  const dayNumber = Date.parse(`${date}T00:00:00Z`) / 86400000;
  const startAt = dayNumber * 1440 + start;
  const endAt =
    dayNumber * 1440 + (endOfDay <= start ? endOfDay + 1440 : endOfDay);
  return { startAt, endAt };
}

function getCurrentManilaMinutes(manilaNow) {
  const minutes = parseTimeMinutes(manilaNow.time);
  if (minutes === null) return null;
  return (
    (Date.parse(`${manilaNow.date}T00:00:00Z`) / 86400000) * 1440 + minutes
  );
}

function hasValidAttendanceRecord(record) {
  if (record.clockedIn) return true;
  const timeIn = parseTimeMinutes(record.in);
  const timeOut = parseTimeMinutes(record.out);
  if (timeIn === null || timeOut === null || timeIn === timeOut) return false;
  const duration = (timeOut <= timeIn ? timeOut + 1440 : timeOut) - timeIn;
  return duration > 0 && duration <= 1440;
}

function getAutomaticAttendanceStatus(record, date, manilaNow, holiday = null) {
  if (
    getHolidayClassification(holiday) === "Regular Holiday" ||
    record.type !== "Regular" ||
    (record.hasAssignedShift !== true &&
      !(record.shiftStartTime && record.shiftEndTime)) ||
    hasValidAttendanceRecord(record)
  )
    return record;

  const shiftWindow = getShiftWindow(record, date);
  const nowAt = getCurrentManilaMinutes(manilaNow);
  if (!shiftWindow || nowAt === null) return record;
  if (nowAt < shiftWindow.endAt) return record;

  return {
    ...record,
    type: "Absent",
    shift: "Absent",
    wageRate: "0%",
    base: "P0.00",
    ot: "P0.00",
    penalty: "P0.00",
    est: "P0.00 PHP",
    dots: [{ title: "Absent", color: "bg-red-500" }],
    badges: [{ text: "Absent", color: "bg-red-100 text-red-800" }],
  };
}

function actionArgument(action) {
  return action.match(/\(\s*(['"])(.*?)\1/)?.[2] || "";
}

function getMatchingShiftTemplate(record, shiftTemplates) {
  if (record.assignedShiftSnapshot?.id) {
    return record.assignedShiftSnapshot;
  }
  const assignedTemplate = record.assignedShiftTemplateId
    ? shiftTemplates.find(
        (template) => template.id === record.assignedShiftTemplateId,
      )
    : null;
  if (assignedTemplate) {
    return {
      ...assignedTemplate,
      label:
        record.assignedShiftName ||
        (record.shift === "Manual Entry Adjustment"
          ? assignedTemplate.label
          : record.shift) ||
        assignedTemplate.label,
      range: record.assigned || assignedTemplate.range,
      startTime: record.shiftStartTime || assignedTemplate.startTime,
      endTime: record.shiftEndTime || assignedTemplate.endTime,
    };
  }
  if (!record.shiftStartTime || !record.shiftEndTime) return null;
  return shiftTemplates.find(
    (template) =>
      template.startTime === record.shiftStartTime &&
      template.endTime === record.shiftEndTime,
  );
}

function getAssignedShiftName(record, shiftTemplates) {
  if (record.assignedShiftSnapshot?.name) {
    return record.assignedShiftSnapshot.name;
  }
  const matchingTemplate = getMatchingShiftTemplate(record, shiftTemplates);
  if (matchingTemplate?.label) return matchingTemplate.label;
  if (
    record.assignedShiftName &&
    record.assignedShiftName !== "Manual Entry Adjustment"
  ) {
    return record.assignedShiftName;
  }
  return record.shift === "Manual Entry Adjustment"
    ? "Assigned Shift"
    : record.shift;
}

function CalendarDay({
  day,
  year,
  monthIndex,
  dateKey,
  record,
  shiftTemplates,
  shiftTimeFormat,
  selected,
  hasIncentive,
  rangePosition,
  rangeMode,
  onSelect,
  onRangePointerStart,
  onRangePointerMove,
  onRangePointerEnd,
  onRangePointerCancel,
  onNavigate,
}) {
  let cardStyle =
    "bg-white border border-slate-200 hover:border-slate-300 hover:bg-slate-50/50";
  if (record.type === "Absent") {
    cardStyle = "bg-rose-50/50 border border-rose-300 hover:border-rose-400";
  } else if (record.type === "Rest Day") {
    cardStyle = "bg-slate-50 border border-slate-200 hover:border-slate-300";
  } else if (record.type === "Leave") {
    const leaveCardStyles = {
      VL: "bg-amber-50/50 border border-amber-300 hover:border-amber-400",
      SL: "bg-sky-50/50 border border-sky-300 hover:border-sky-400",
      EL: "bg-rose-50/50 border border-rose-300 hover:border-rose-400",
    };
    cardStyle =
      leaveCardStyles[record.leaveCode] || "bg-sky-50/50 border border-sky-300";
  } else if (["Regular Holiday", "Unworked Holiday"].includes(record.type)) {
    cardStyle = "bg-rose-50/30 border border-rose-200 hover:border-rose-300";
  } else if (record.type === "Company Break") {
    cardStyle =
      "bg-emerald-50/50 border border-emerald-200 hover:border-emerald-300";
  } else if (["Special Holiday", "Special Non-Working"].includes(record.type)) {
    cardStyle =
      "bg-indigo-50/30 border border-indigo-200 hover:border-indigo-300";
  }
  const holidayCellStyles = {
    "Regular Holiday":
      "bg-rose-50/30 border border-rose-200 hover:border-rose-300",
    "Special Non-Working Day":
      "bg-indigo-50/30 border border-indigo-200 hover:border-indigo-300",
    "Special Working Day":
      "bg-teal-50/30 border border-teal-200 hover:border-teal-300",
    "Local Holiday":
      "bg-violet-50/30 border border-violet-200 hover:border-violet-300",
    "Ordinary Working Day":
      "bg-white border border-slate-200 hover:border-slate-300",
    "Company Break":
      "bg-emerald-50/50 border border-emerald-200 hover:border-emerald-300",
  };
  if (record.type !== "Absent" && record.holidayClassification) {
    cardStyle = holidayCellStyles[record.holidayClassification] || cardStyle;
  }
  const selectionRingColor =
    record.type === "Absent"
      ? "ring-rose-400"
      : record.type === "Leave"
        ? record.leaveCode === "VL"
          ? "ring-amber-400"
          : record.leaveCode === "EL"
            ? "ring-rose-400"
            : "ring-sky-400"
        : record.type === "Rest Day"
          ? "ring-slate-400"
          : record.holidayClassification === "Regular Holiday"
            ? "ring-rose-400"
            : record.holidayClassification === "Special Non-Working Day"
              ? "ring-indigo-400"
              : record.holidayClassification === "Special Working Day"
                ? "ring-teal-400"
                : record.holidayClassification === "Local Holiday"
                  ? "ring-violet-400"
                  : "ring-teal-500";
  const selectedStyle = selected
    ? `shadow-md ring-2 ${selectionRingColor} ring-offset-1`
    : "";

  const holidayLabelColors = {
    "Regular Holiday": "text-rose-700",
    "Special Non-Working Day": "text-indigo-700",
    "Special Working Day": "text-teal-700",
    "Local Holiday": "text-violet-700",
    "Ordinary Working Day": "text-slate-700",
    "Company Break": "text-emerald-700",
  };
  const matchingShift = getMatchingShiftTemplate(record, shiftTemplates);
  const calendarShiftName =
    matchingShift?.label ||
    (record.punchSource === "manual"
      ? getAssignedShiftName(record, shiftTemplates)
      : record.shift);
  const calendarHasShift =
    record.hasAssignedShift === true ||
    Boolean(record.shiftStartTime && record.shiftEndTime);
  const calendarStatus = (() => {
    if (record.type === "Absent") return "Absent";
    if (record.type === "Leave") return record.shift;
    if (record.type === "Rest Day") return "Rest Day";
    if (
      record.holidayClassification === "Regular Holiday" &&
      record.holidayUnworked &&
      !calendarHasShift
    ) {
      return null;
    }
    if (calendarHasShift) return calendarShiftName;
    return null;
  })();
  const calendarStatusIcon =
    record.type === "Absent"
      ? "fa-user-xmark"
      : record.type === "Leave"
        ? record.leaveIcon || "fa-umbrella-beach"
        : record.type === "Rest Day"
          ? matchingShift?.icon || "fa-calendar-xmark"
          : matchingShift?.icon || record.customIcon;
  const calendarStatusColor =
    record.type === "Absent"
      ? "text-rose-600"
      : record.type === "Leave"
        ? record.leaveCode === "VL"
          ? "text-amber-700"
          : record.leaveCode === "EL"
            ? "text-rose-600"
            : "text-sky-700"
        : record.type === "Rest Day"
          ? "text-slate-600"
          : "text-slate-800";
  const calendarStatusIconColor =
    record.type === "Absent"
      ? "text-rose-600"
      : record.type === "Leave"
        ? calendarStatusColor
        : record.type === "Rest Day"
          ? "text-slate-600"
          : matchingShift?.iconColor ||
            record.customIconColor ||
            "text-slate-600";
  const isMorningShift = calendarStatus?.toLowerCase() === "morning";
  const isNightShift = calendarStatus?.toLowerCase() === "night";
  const isAfternoonShift = calendarStatus?.toLowerCase().includes("afternoon");
  const calendarCellDetail =
    record.type === "Absent"
      ? record.holidayName
        ? "Unworked Holiday"
        : "Unexcused / No Pay"
      : record.type === "Leave"
        ? `Paid Leave (${record.wageRate || "100%"})`
        : record.type === "Rest Day"
          ? "Rest Day"
          : record.holidayClassification === "Regular Holiday" &&
              record.holidayUnworked &&
              !calendarHasShift
            ? "Paid · 100%"
            : calendarHasShift
              ? [
                  formatTime(record.shiftStartTime, shiftTimeFormat),
                  formatTime(record.shiftEndTime, shiftTimeFormat),
                ]
                  .filter(Boolean)
                  .join(" - ") || record.assigned
              : record.holidayName
                ? record.holidayDutyLabel || "Not Scheduled"
                : "No shift assigned";
  const rangeStyle = {
    single: "rounded-xl bg-indigo-100/90 ring-2 ring-inset ring-indigo-400",
    start: "rounded-xl bg-indigo-100/90 ring-2 ring-inset ring-indigo-400",
    middle: "rounded-xl bg-indigo-100/90 ring-1 ring-inset ring-indigo-400",
    end: "rounded-xl bg-indigo-100/90 ring-2 ring-inset ring-indigo-400",
  }[rangePosition];
  return (
    <button
      type="button"
      data-calendar-date={dateKey}
      aria-label={`${dateKey}: ${record.holidayName ? `${record.holidayName}, ${record.holidayClassification}, ` : ""}${calendarStatus || calendarShiftName || (record.holidayUnworked ? "Holiday" : record.type)}, ${calendarCellDetail}${hasIncentive ? ", incentive recorded" : ""}${rangePosition ? `, ${rangePosition} of selected date range` : ""}`}
      aria-pressed={selected}
      tabIndex={selected ? 0 : -1}
      onClick={onSelect}
      onPointerDown={(event) => {
        if (event.button !== 0 && event.pointerType !== "touch") return;
        if (onRangePointerStart(dateKey, event)) {
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }
      }}
      onPointerMove={(event) => onRangePointerMove(dateKey, event)}
      onPointerUp={onRangePointerEnd}
      onPointerCancel={onRangePointerCancel}
      onLostPointerCapture={onRangePointerCancel}
      onDragStart={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        const offsets = {
          ArrowLeft: -1,
          ArrowRight: 1,
          ArrowUp: -7,
          ArrowDown: 7,
        };
        if (offsets[event.key]) {
          event.preventDefault();
          onNavigate(dateKey, offsets[event.key]);
        }
      }}
      title={hasIncentive ? "Incentive recorded" : undefined}
      style={{ touchAction: rangeMode ? "none" : "pan-y" }}
      className={`select-none rounded-xl min-h-[100px] flex flex-col transition cursor-pointer relative box-border text-left ${cardStyle} ${selectedStyle}`}
    >
      {rangeStyle && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 z-0 ${rangeStyle}`}
        />
      )}
      <span className="relative z-10 flex h-full w-full flex-col p-2.5 font-mono">
        <span className="flex justify-between items-center">
          <span
            className={`text-[13px] font-bold ${
              rangePosition
                ? "text-indigo-950"
                : record.type === "Absent"
                  ? "text-rose-600"
                  : record.type === "Leave"
                    ? record.leaveCode === "VL"
                      ? "text-amber-700"
                      : record.leaveCode === "EL"
                        ? "text-rose-600"
                        : "text-sky-700"
                    : record.holidayName
                      ? holidayLabelColors[record.holidayClassification] ||
                        "text-slate-700"
                      : selected
                        ? "text-teal-700"
                        : "text-slate-700"
            }`}
          >
            {day}
          </span>
          <span className="flex items-center gap-1">
            {rangePosition && (
              <span
                className="h-2 w-2 rounded-full bg-indigo-600 ring-2 ring-white"
                title="Selected for shift assignment"
                aria-hidden="true"
              />
            )}
            {record.holidayClassification === "Regular Holiday" &&
              record.holidayUnworked &&
              !calendarHasShift && (
                <span aria-hidden="true">
                  <ShiftIcon
                    icon="fa-calendar-check"
                    size={10}
                    className="shrink-0 text-[11px] text-rose-700"
                  />
                </span>
              )}
            {record.clockedIn && (
              <span className="text-[9px] font-bold text-amber-700">
                Tracking
              </span>
            )}
            {hasIncentive && (
              <i
                className="fa-solid fa-gift text-[11px] text-teal-600"
                aria-hidden="true"
              ></i>
            )}
            {record.late && (
              <span
                className="text-[8px] font-bold text-orange-700"
                title={`Late Arrival (${formatDuration(record.lateMinutes)})`}
              >
                Late
              </span>
            )}
            {record.undertime && (
              <span
                className="text-[8px] font-bold text-rose-700"
                title={`Undertime (${formatDuration(record.undertimeMinutes)})`}
              >
                UT
              </span>
            )}
            {record.type !== "Absent" &&
              record.dots
                ?.filter((dot) => !/^(Late|Undertime)\b/.test(dot.title))
                .map((dot, index) => (
                  <span
                    key={`${dot.title}-${index}`}
                    className={`w-2.5 h-2.5 rounded-full ${dot.color} inline-block`}
                    title={dot.title}
                  />
                ))}
          </span>
        </span>
        {record.holidayName && (
          <span
            className={`mt-0.5 truncate text-[10px] font-semibold leading-tight ${
              holidayLabelColors[record.holidayClassification] ||
              "text-indigo-700"
            }`}
            title={record.holidayName}
          >
            {record.holidayName}
          </span>
        )}
        <span className="mt-auto flex min-h-0 flex-col pt-1">
          {calendarStatus && (
            <span
              className="flex min-w-0 items-center gap-1 truncate text-[11px] font-semibold leading-tight"
              title={calendarStatus}
            >
              {calendarStatusIcon && (
                <ShiftIcon
                  icon={calendarStatusIcon}
                  size={11}
                  className={`shrink-0 ${
                    isMorningShift || isAfternoonShift
                      ? "text-indigo-600"
                      : isNightShift
                        ? "text-slate-600"
                        : calendarStatusIconColor
                  }`}
                />
              )}
              <span className={`truncate ${calendarStatusColor}`}>
                {calendarStatus}
              </span>
            </span>
          )}
          {calendarCellDetail && (
            <span
              className={`mt-0.5 truncate text-[10px] leading-tight ${
                record.type === "Absent"
                  ? "text-rose-600"
                  : record.type === "Leave"
                    ? "text-amber-800"
                    : "text-slate-500"
              }`}
              title={calendarCellDetail}
            >
              {calendarCellDetail}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}

export default function App() {
  const [confirmation, setConfirmation] = useState(null);
  const {
    notify,
    update: updateToast,
    dismiss: dismissToast,
  } = useToast();
  const {
    data: authSession,
    isPending: authLoading,
    error: authError,
    refetch: refetchAuthSession,
  } = authClient.useSession();
  const [workspaceLoadedForUser, setWorkspaceLoadedForUser] = useState(null);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [workspaceError, setWorkspaceError] = useState("");
  const [attendancePunchError, setAttendancePunchError] = useState("");
  const [workspaceDataWarning, setWorkspaceDataWarning] = useState("");
  const [workspaceSaveError, setWorkspaceSaveError] = useState("");
  const [signOutStatus, setSignOutStatus] = useState("");
  const [privateFinancialDataStatus, setPrivateFinancialDataStatus] =
    useState("loading");
  const [privateFinancialDataError, setPrivateFinancialDataError] =
    useState("");
  const [privateFinancialDataConflict, setPrivateFinancialDataConflict] =
    useState(false);
  const [legacySalaryVault, setLegacySalaryVault] = useState(null);
  const [privateFinancialDataSyncing, setPrivateFinancialDataSyncing] =
    useState(false);
  const [historicalPayslips, setHistoricalPayslips] = useState([]);
  const [activeHistoricalPayslip, setActiveHistoricalPayslip] = useState(null);
  const [payslipHistorySaving, setPayslipHistorySaving] = useState(false);
  const [workspaceLoadAttempt, setWorkspaceLoadAttempt] = useState(0);
  const [saveRequest, setSaveRequest] = useState(0);
  const [settingsRestoreRevision, setSettingsRestoreRevision] = useState(0);
  const [settingsUndoing, setSettingsUndoing] = useState(false);
  const settingsUndoInProgressRef = useRef(false);
  const settingsUndoToastRef = useRef(null);
  const saveSettingsHandlerRef = useRef(null);
  const [recoveryMode, setRecoveryMode] = useState(() => {
    const searchToken = new URLSearchParams(window.location.search).get(
      "token",
    );
    const hashToken = new URLSearchParams(window.location.hash.slice(1)).get(
      "token",
    );
    return Boolean(searchToken || hashToken);
  });
  const [accountDeletionLoading, setAccountDeletionLoading] = useState(false);
  const [activeModal, setActiveModal] = useState(null);
  const [manualEntryInitialType, setManualEntryInitialType] =
    useState("Present");
  const [activeSettingsTab, setActiveSettingsTab] = useState("earnings");
  const [page, setPage] = useState(0);
  const [payslipHistoryNavigationRequest, setPayslipHistoryNavigationRequest] =
    useState(0);
  const [initialCalendarDate] = useState(() => getManilaDateTime().date);
  const [selectedPayslipPeriodEndDate, setSelectedPayslipPeriodEndDate] =
    useState(null);
  const [monthIndex, setMonthIndex] = useState(
    () => Number(initialCalendarDate.slice(5, 7)) - 1,
  );
  const [year, setYear] = useState(() =>
    Number(initialCalendarDate.slice(0, 4)),
  );
  const [monthCarouselMotion, setMonthCarouselMotion] = useState(null);
  const [selectedDay, setSelectedDay] = useState(() =>
    Number(initialCalendarDate.slice(8, 10)),
  );
  const [selectedCalendarRange, setSelectedCalendarRange] = useState(null);
  const [calendarRangePreview, setCalendarRangePreview] = useState(null);
  const [calendarRangeAnchor, setCalendarRangeAnchor] = useState(null);
  const [calendarRangeMode, setCalendarRangeMode] = useState(false);
  const calendarRangeControllerRef = useRef(null);
  if (!calendarRangeControllerRef.current) {
    calendarRangeControllerRef.current = createCalendarRangeController();
  }
  const calendarRangePreviewRef = useRef(null);
  const calendarRangePointerRef = useRef(null);
  const [financeTrackingScope, setFinanceTrackingScope] = useState("current");
  const [financeCustomRange, setFinanceCustomRange] = useState({
    startDate: "",
    endDate: "",
  });
  const [attendance, setAttendance] = useState({});
  const [activeTimeEntry, setActiveTimeEntry] = useState(null);
  const [holidays, setHolidays] = useState(() =>
    holidayCalendarByYear[2026].map((holiday) => ({
      ...holiday,
      enabled: true,
    })),
  );
  const [selectedLocality, setSelectedLocality] = useState("");
  const [holidayEligibilityConfirmed, setHolidayEligibilityConfirmed] =
    useState(false);
  const [dailyWage, setDailyWage] = useState("");
  const [dailyAllowance, setDailyAllowance] = useState(
    localPrivateFinancialDefaults.dailyAllowance,
  );
  const [overtimeMultiplier, setOvertimeMultiplier] = useState(
    localPrivateFinancialDefaults.overtimeMultiplier,
  );
  const [privateFinancialSettings, setPrivateFinancialSettings] = useState({});
  const shiftTimeFormat =
    privateFinancialSettings.shiftTimeFormat === "12h" ? "12h" : "24h";
  const [expenses, setExpenses] = useState([]);
  const [travelPlans, setTravelPlans] = useState([]);
  const [expenseName, setExpenseName] = useState("");
  const [expenseAmount, setExpenseAmount] = useState("");
  const [expenseDate, setExpenseDate] = useState(
    () => getManilaDateTime().date,
  );
  const [expenseCategory, setExpenseCategory] = useState("Utilities");
  const [expensePaymentMethod, setExpensePaymentMethod] = useState("GCash");
  const [expenseNote, setExpenseNote] = useState("");
  const [editingExpenseId, setEditingExpenseId] = useState(null);
  const loginToastFlowRef = useRef(null);
  const handleLogoutRef = useRef(null);
  const confirmationResolver = useRef(null);
  const monthCarouselTimer = useRef(null);
  const [clock, setClock] = useState(() =>
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Manila",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    }).format(new Date()),
  );
  const [manilaNow, setManilaNow] = useState(() => getManilaDateTime());
  const [shiftTemplates, setShiftTemplates] = useState(defaultShiftTemplates);
  const [selectedShiftTemplate, setSelectedShiftTemplate] =
    useState("rest-day");
  const [isCustomShiftActive, setIsCustomShiftActive] = useState(false);
  const [customShiftName, setCustomShiftName] = useState("");
  const [customShiftStart, setCustomShiftStart] = useState("10:00 PM");
  const [customShiftEnd, setCustomShiftEnd] = useState("06:00 AM");
  const [customBreakDuration, setCustomBreakDuration] = useState("0");
  const [customBreakType, setCustomBreakType] = useState("paid");
  const [editingShiftTemplateId, setEditingShiftTemplateId] = useState(null);
  const [selectedIcon, setSelectedIcon] = useState("fa-moon");
  const [leaveBalances, setLeaveBalances] = useState(
    emptyWorkspace.leaveBalances,
  );
  const [settingsBalances, setSettingsBalances] = useState(
    emptyWorkspace.settingsBalances,
  );
  const [nightDifferential, setNightDifferential] = useState(
    localPrivateFinancialDefaults.nightDifferential,
  );
  const earlyPunchWindowMinutes = defaultEarlyPunchWindowMinutes;
  const lateGracePeriodMinutes = defaultLateGracePeriodMinutes;
  const workspaceLoadedRef = useRef(false);
  const signOutInProgressRef = useRef(false);
  const userRef = useRef(null);
  const pendingSuccessToasts = useRef([]);
  const pendingExpenseClearRef = useRef(false);
  const saveQueueRef = useRef(Promise.resolve());
  const workspaceRevisionRef = useRef(0);
  const privateFinancialDataRevisionRef = useRef(0);
  const privateFinancialDataQueueRef = useRef(Promise.resolve());
  const privateFinancialDataSkipNextSyncRef = useRef(false);
  const privateFinancialDataSyncTimerRef = useRef(null);
  const privateFinancialDataNeedsInitialSaveRef = useRef(false);
  const attendanceSnapshotRefreshRef = useRef({
    userId: null,
    attendance: null,
  });
  const payslipAttendanceRefreshErrorRef = useRef(false);
  const legacyWorkspacePrivateDataRef = useRef({
    settings: localPrivateFinancialDefaults,
    attendance: {},
    payslips: [],
  });
  const historicalPayslipsRef = useRef([]);

  const requestConfirmation = useCallback(
    (options) =>
      new Promise((resolve) => {
        confirmationResolver.current?.(false);
        confirmationResolver.current = resolve;
        setConfirmation(options);
      }),
    [],
  );
  const resolveConfirmation = useCallback((confirmed) => {
    const resolve = confirmationResolver.current;
    confirmationResolver.current = null;
    setConfirmation(null);
    resolve?.(confirmed);
  }, []);
  const retryWorkspaceLoad = useCallback(async () => {
    const confirmed = await requestConfirmation({
      title: "Reload cloud data?",
      message:
        "Retrying reloads workspace data and may discard changes not yet saved to the cloud. Continue?",
      confirmLabel: "Reload data",
      variant: "warning",
    });
    if (confirmed) {
      setWorkspaceLoadAttempt((attempt) => attempt + 1);
    }
  }, [requestConfirmation]);

  const employeeIncentives = Array.isArray(
    privateFinancialSettings.employeeIncentives,
  )
    ? privateFinancialSettings.employeeIncentives
    : [];
  const availableEmployeeIncentives =
    privateFinancialDataStatus === "ready" ? employeeIncentives : [];
  const selectedDate = formatDate(year, monthIndex, selectedDay);
  const monthLabel = `${months[monthIndex]} ${year}`;
  const calendarPayrollMonth = `${year}-${String(monthIndex + 1).padStart(2, "0")}`;
  const financeAnchorDate =
    calendarPayrollMonth === manilaNow.date.slice(0, 7)
      ? manilaNow.date
      : selectedDate;
  useEffect(() => {
    const activePeriod = getPayrollPeriodForDate(financeAnchorDate);
    setFinanceTrackingScope(
      activePeriod ? `period:${activePeriod.endDate}` : "current",
    );
  }, [financeAnchorDate]);
  const currentPayrollPeriod = useMemo(
    () => getPayrollPeriodForDate(manilaNow.date),
    [manilaNow.date],
  );
  const payrollPeriod = currentPayrollPeriod;
  const holidaysByDate = useMemo(
    () =>
      new Map(
        holidays
          .filter(
            (holiday) =>
              holiday.enabled &&
              (!holiday.locality ||
                (selectedLocality.trim() &&
                  holiday.locality.trim().toLocaleLowerCase() ===
                    selectedLocality.trim().toLocaleLowerCase())),
          )
          .map((holiday) => [holiday.date, holiday]),
      ),
    [holidays, selectedLocality],
  );
  const selectedHoliday = getHolidayForDate(
    holidays,
    selectedDate,
    selectedLocality,
  );
  const selectedAttendanceRecord = getRecord(
    attendance,
    monthIndex,
    selectedDay,
    year,
  );
  const selectedRecord = applyHoliday(
    applyConfiguredAttendanceTiming(
      getAutomaticAttendanceStatus(
        {
          ...selectedAttendanceRecord,
          assignedShiftName: getAssignedShiftName(
            selectedAttendanceRecord,
            shiftTemplates,
          ),
        },
        selectedDate,
        manilaNow,
        selectedHoliday,
      ),
      lateGracePeriodMinutes,
    ),
    selectedHoliday,
  );
  const selectedRangeDates = selectedCalendarRange
    ? getInclusiveDateKeys(
        selectedCalendarRange.startDate,
        selectedCalendarRange.endDate,
      )
    : [selectedDate];
  const selectedRangeAttendanceConflicts = selectedCalendarRange
    ? getManualEntryRangeConflicts(
        attendance,
        selectedRangeDates,
        activeTimeEntry?.date,
      )
    : [];
  const canClearSelectedShift =
    selectedRangeDates.some((date) =>
      isAttendanceClearable(attendance[date] || defaultAttendance),
    ) && !selectedRangeDates.some((date) => activeTimeEntry?.date === date);
  const payrollSettingsHistory = Array.isArray(
    privateFinancialSettings.payrollSettingsHistory,
  )
    ? privateFinancialSettings.payrollSettingsHistory
    : [];
  const getPayrollSettingsAtDate = useCallback(
    (date) =>
      getPayrollSettingsForDate(
        payrollSettingsHistory,
        privateFinancialSettings,
        date,
      ),
    [payrollSettingsHistory, privateFinancialSettings],
  );
  const getPayrollRecordCalculation = useCallback(
    (record, date) =>
      calculateAttendancePayroll({
        record,
        date,
        settings: getPayrollSettingsAtDate(date),
        holiday: getHolidayForDate(holidays, date, selectedLocality),
        holidayEligibilityConfirmed,
      }),
    [
      getPayrollSettingsAtDate,
      holidayEligibilityConfirmed,
      holidays,
      selectedLocality,
    ],
  );
  const getPayrollRecordBreakdown = useCallback(
    (record, date) => getPayrollRecordCalculation(record, date).breakdown,
    [getPayrollRecordCalculation],
  );
  const getPayrollRecordHours = useCallback(
    (record, date) => getPayrollRecordCalculation(record, date).hours,
    [getPayrollRecordCalculation],
  );
  const getPayrollRecordEarnings = useCallback(
    (record, date) => getPayrollRecordCalculation(record, date).earnings,
    [getPayrollRecordCalculation],
  );
  const payrollAttendance = useMemo(() => {
    const records = { ...attendance };
    const calendarHolidays = Array.isArray(holidays) ? holidays : [];
    const holidayDates = new Set(
      calendarHolidays
        .map((holiday) => holiday.date)
        .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)),
    );
    for (const date of holidayDates) {
      if (records[date]) continue;
      const holiday = getHolidayForDate(
        calendarHolidays,
        date,
        selectedLocality,
      );
      if (getHolidayClassification(holiday) !== "Regular Holiday") continue;
      records[date] = defaultAttendance;
    }
    return records;
  }, [attendance, holidays, selectedLocality]);
  const countPendingPayrollRecords = useCallback(
    (period) => {
      if (!period) return 0;
      return Object.entries(payrollAttendance).reduce(
        (count, [date, record]) => {
          if (date < period.startDate || date > period.endDate) return count;
          return getPayrollRecordCalculation(record, date).status === "pending"
            ? count + 1
            : count;
        },
        0,
      );
    },
    [getPayrollRecordCalculation, payrollAttendance],
  );
  const payrollPeriodSummary = useMemo(
    () =>
      summarizePayrollPeriod(
        payrollAttendance,
        payrollPeriod,
        getPayrollRecordEarnings,
        availableEmployeeIncentives,
        getPayrollRecordHours,
      ),
    [
      availableEmployeeIncentives,
      getPayrollRecordEarnings,
      getPayrollRecordHours,
      payrollAttendance,
      payrollPeriod,
    ],
  );
  const payrollEarningsBreakdown = useMemo(
    () =>
      summarizePayrollEarningsBreakdown(
        payrollAttendance,
        payrollPeriod,
        getPayrollRecordBreakdown,
        availableEmployeeIncentives,
        payrollSettingsHistory,
      ),
    [
      availableEmployeeIncentives,
      getPayrollRecordBreakdown,
      payrollAttendance,
      payrollSettingsHistory,
      payrollPeriod,
    ],
  );
  const payrollDeductionSettings = useMemo(
    () =>
      getPayrollDeductionSettingsDefaults(
        getPayrollSettingsAtDate(payrollPeriod.endDate),
      ),
    [getPayrollSettingsAtDate, payrollPeriod.endDate],
  );
  const payrollPeriodMonthGross = useMemo(() => {
    const payrollMonth = payrollPeriod.endDate.slice(0, 7);
    return [10, 25].reduce((sum, cutoffDay) => {
      const period = getPayrollPeriodForMonth(payrollMonth, cutoffDay);
      return (
        sum +
        summarizePayrollPeriod(
          payrollAttendance,
          period,
          getPayrollRecordEarnings,
          availableEmployeeIncentives,
          getPayrollRecordHours,
        ).recordedEarnings
      );
    }, 0);
  }, [
    availableEmployeeIncentives,
    getPayrollRecordEarnings,
    getPayrollRecordHours,
    payrollAttendance,
    payrollPeriod,
  ]);
  const cutoffPayrollDeductions = useMemo(
    () =>
      calculateCutoffPayrollDeductions({
        period: payrollPeriod,
        mode: payrollDeductionSettings.payrollDeductionMode,
        monthlyGrossPay: payrollPeriodMonthGross,
        manualPerPaycheck: {
          sss: payrollDeductionSettings.manualSssPerPaycheck,
          philHealth: payrollDeductionSettings.manualPhilHealthPerPaycheck,
          pagIbig: payrollDeductionSettings.manualPagIbigPerPaycheck,
        },
        settings: payrollDeductionSettings,
      }),
    [payrollDeductionSettings, payrollPeriod, payrollPeriodMonthGross],
  );
  const payrollPeriodNetPay =
    payrollPeriodSummary.recordedEarnings - cutoffPayrollDeductions.total;
  const payslipPeriodOptions = useMemo(
    () =>
      getUpcomingPayslipPeriods(
        currentPayrollPeriod,
        historicalPayslips,
        authSession?.user?.id,
      ),
    [authSession?.user?.id, currentPayrollPeriod, historicalPayslips],
  );
  const selectedPayslipPeriod = useMemo(() => {
    return (
      payslipPeriodOptions.find(
        ({ period }) => period.endDate === selectedPayslipPeriodEndDate,
      )?.period ||
      (selectedPayslipPeriodEndDate
        ? getPayrollPeriodForDate(selectedPayslipPeriodEndDate)
        : null) ||
      currentPayrollPeriod ||
      payslipPeriodOptions[0]?.period
    );
  }, [
    currentPayrollPeriod,
    payslipPeriodOptions,
    selectedPayslipPeriodEndDate,
  ]);
  const payslipMonth = selectedPayslipPeriod.endDate.slice(0, 7);
  const selectedPayslipSettings = getPayrollSettingsAtDate(
    selectedPayslipPeriod.endDate,
  );
  const selectedPayslipDeductionSettings = getPayrollDeductionSettingsDefaults(
    selectedPayslipSettings,
  );
  const selectedPayslipSummary = useMemo(
    () =>
      summarizePayrollPeriod(
        payrollAttendance,
        selectedPayslipPeriod,
        getPayrollRecordEarnings,
        availableEmployeeIncentives,
        getPayrollRecordHours,
      ),
    [
      availableEmployeeIncentives,
      getPayrollRecordEarnings,
      getPayrollRecordHours,
      payrollAttendance,
      selectedPayslipPeriod,
    ],
  );
  const selectedPayslipPendingCount = countPendingPayrollRecords(
    selectedPayslipPeriod,
  );
  const monthlyPayslipPeriods = useMemo(
    () =>
      [10, 25].map((cutoffDay) =>
        getPayrollPeriodForMonth(payslipMonth, cutoffDay),
      ),
    [payslipMonth],
  );
  const monthlyPayslipRange = {
    startDate: monthlyPayslipPeriods[0].startDate,
    endDate: monthlyPayslipPeriods[monthlyPayslipPeriods.length - 1].endDate,
  };
  const monthlyPayslipGross = useMemo(
    () =>
      monthlyPayslipPeriods.reduce(
        (total, period) =>
          total +
          summarizePayrollPeriod(
            payrollAttendance,
            period,
            getPayrollRecordEarnings,
            availableEmployeeIncentives,
            getPayrollRecordHours,
          ).recordedEarnings,
        0,
      ),
    [
      availableEmployeeIncentives,
      getPayrollRecordEarnings,
      getPayrollRecordHours,
      payrollAttendance,
      monthlyPayslipPeriods,
    ],
  );
  const monthlyPayslipDeductions = useMemo(
    () =>
      sumCutoffPayrollDeductions(
        ...monthlyPayslipPeriods.map((period) =>
          calculateCutoffPayrollDeductions({
            period,
            mode: getPayrollDeductionSettingsDefaults(
              getPayrollSettingsAtDate(period.endDate),
            ).payrollDeductionMode,
            monthlyGrossPay: monthlyPayslipGross,
            manualPerPaycheck: {
              sss: getPayrollDeductionSettingsDefaults(
                getPayrollSettingsAtDate(period.endDate),
              ).manualSssPerPaycheck,
              philHealth: getPayrollDeductionSettingsDefaults(
                getPayrollSettingsAtDate(period.endDate),
              ).manualPhilHealthPerPaycheck,
              pagIbig: getPayrollDeductionSettingsDefaults(
                getPayrollSettingsAtDate(period.endDate),
              ).manualPagIbigPerPaycheck,
            },
            settings: getPayrollDeductionSettingsDefaults(
              getPayrollSettingsAtDate(period.endDate),
            ),
          }),
        ),
      ),
    [getPayrollSettingsAtDate, monthlyPayslipGross, monthlyPayslipPeriods],
  );
  const monthlyPayslipNet =
    monthlyPayslipGross - monthlyPayslipDeductions.total;
  const selectedPayslipBreakdown = useMemo(
    () =>
      summarizePayrollEarningsBreakdown(
        payrollAttendance,
        selectedPayslipPeriod,
        getPayrollRecordBreakdown,
        availableEmployeeIncentives,
        payrollSettingsHistory,
      ),
    [
      availableEmployeeIncentives,
      getPayrollRecordBreakdown,
      payrollAttendance,
      payrollSettingsHistory,
      selectedPayslipPeriod,
    ],
  );
  const selectedPayslipDeductions = useMemo(() => {
    return calculateCutoffPayrollDeductions({
      period: selectedPayslipPeriod,
      mode: selectedPayslipDeductionSettings.payrollDeductionMode,
      monthlyGrossPay: payrollPeriodMonthGross,
      manualPerPaycheck: {
        sss: selectedPayslipDeductionSettings.manualSssPerPaycheck,
        philHealth:
          selectedPayslipDeductionSettings.manualPhilHealthPerPaycheck,
        pagIbig: selectedPayslipDeductionSettings.manualPagIbigPerPaycheck,
      },
      settings: selectedPayslipDeductionSettings,
    });
  }, [
    selectedPayslipDeductionSettings,
    payrollPeriodMonthGross,
    selectedPayslipPeriod,
  ]);
  const selectedPayslipNetPay =
    selectedPayslipSummary.recordedEarnings - selectedPayslipDeductions.total;
  const selectedWorkedHours = hasValidAttendanceRecord(selectedAttendanceRecord)
    ? getAttendanceHours(selectedAttendanceRecord)
    : 0;
  const selectedPayrollSettings = getPayrollSettingsAtDate(selectedDate);
  const selectedPayrollCalculation = getPayrollRecordCalculation(
    selectedRecord,
    selectedDate,
  );
  const selectedHolidayPay = selectedHoliday
    ? selectedAttendanceRecord.clockedIn
      ? {
          amount: null,
          message: "The holiday-pay estimate is available after Time Out.",
        }
      : calculateHolidayPay({
          holiday: {
            ...selectedHoliday,
            classification: getHolidayClassification(selectedHoliday),
          },
          dailyWage: Number(selectedPayrollSettings.dailyWage),
          hoursWorked: Math.min(
            selectedPayrollCalculation.hours?.actualPaidMinutes === null ||
              selectedPayrollCalculation.hours?.actualPaidMinutes === undefined
              ? (getAttendanceHours(selectedRecord) ?? 0)
              : selectedPayrollCalculation.hours.actualPaidMinutes / 60,
            holidayPayRules.standardHours,
          ),
          hasSchedule:
            selectedRecord.type === "Rest Day" ||
            (selectedRecord.hasAssignedShift === true &&
              Boolean(
                selectedRecord.shiftStartTime && selectedRecord.shiftEndTime,
              )),
          isRestDay: selectedRecord.type === "Rest Day",
          eligibilityKnown: holidayEligibilityConfirmed,
          worked:
            selectedRecord.type !== "Absent" &&
            hasValidAttendanceRecord(selectedRecord) &&
            !selectedRecord.clockedIn,
          hasAttendanceTime:
            selectedRecord.type !== "Absent" &&
            hasAttendanceTimeData(selectedRecord),
          overtimeMultiplier: Number(
            selectedPayrollSettings.overtimeMultiplier,
          ),
          regularHolidayMultiplier: Number(
            selectedPayrollSettings.regularHolidayMultiplier,
          ),
          specialHolidayMultiplier: Number(
            selectedPayrollSettings.specialHolidayMultiplier,
          ),
        })
    : null;
  const selectedNightDifferentialPay =
    selectedPayrollCalculation.status === "ready"
      ? selectedPayrollCalculation.nightDifferentialPay
      : null;
  const selectedOvertimePay = selectedHoliday
    ? selectedPayrollCalculation.status === "ready"
      ? selectedPayrollCalculation.overtimePay
      : null
    : selectedPayrollCalculation.status === "ready"
      ? selectedPayrollCalculation.overtimePay
      : null;
  const selectedOvertimeCalculation = (() => {
    const multiplier = Number(selectedPayrollSettings.overtimeMultiplier);
    if (!Number.isFinite(multiplier) || multiplier <= 0) return null;
    if (selectedAttendanceRecord.overtimeMinutes > 0) {
      const shiftStart = parseTimeMinutes(
        selectedAttendanceRecord.shiftStartTime,
      );
      const shiftEndOfDay = parseTimeMinutes(
        selectedAttendanceRecord.shiftEndTime,
      );
      if (shiftStart === null || shiftEndOfDay === null) return null;
      const shiftEnd =
        shiftEndOfDay <= shiftStart ? shiftEndOfDay + 1440 : shiftEndOfDay;
      const expectedPaidMinutes =
        selectedPayrollCalculation.hours?.expectedPaidMinutes;
      const scheduledHours =
        (expectedPaidMinutes ?? shiftEnd - shiftStart) / 60;
      const hourlyRate =
        Number(selectedPayrollSettings.dailyWage) / scheduledHours;
      return `${formatDuration(selectedAttendanceRecord.overtimeMinutes)} × ₱${hourlyRate.toFixed(2)}/hr × ${multiplier}x`;
    }
    if (selectedHolidayPay?.overtimeHours > 0) {
      const holidayMultiplier = selectedHolidayPay.multiplier || 1;
      const hourlyRate =
        (Number(selectedPayrollSettings.dailyWage) / 8) * holidayMultiplier;
      return `${selectedHolidayPay.overtimeHours}h × ₱${hourlyRate.toFixed(2)}/hr × ${multiplier}x`;
    }
    return `Hourly rate × OT hours × ${multiplier}x`;
  })();
  const selectedDateIncentives = getIncentivesForDate(
    availableEmployeeIncentives,
    selectedDate,
  );
  const selectedDailyIncentiveTotal = getIncentiveTotal(selectedDateIncentives);
  const selectedEstimatedEarnings = getEstimatedAttendanceEarnings(
    selectedPayrollCalculation,
    selectedDailyIncentiveTotal,
  );
  const canMarkAbsent = selectedRangeDates.every((date) => {
    const record = attendance[date] || defaultAttendance;
    const hasAssignedShift =
      record.hasAssignedShift === true ||
      Boolean(record.shiftStartTime && record.shiftEndTime);
    const isShiftlessAbsence =
      !hasAssignedShift && ["Unassigned", "Regular"].includes(record.type);
    return (
      record.type !== "Absent" &&
      !record.clockedIn &&
      activeTimeEntry?.date !== date &&
      (record.type === "Regular" || isShiftlessAbsence) &&
      (!selectedCalendarRange || !selectedRangeAttendanceConflicts.length)
    );
  });
  const punchRecord = activeTimeEntry
    ? attendance[activeTimeEntry.date] || defaultAttendance
    : selectedAttendanceRecord;
  const punchShiftDate = activeTimeEntry?.date || selectedDate;
  const punchShiftWindow = getShiftWindow(punchRecord, punchShiftDate);
  const currentManilaMinutes = getCurrentManilaMinutes(manilaNow);
  const punchAvailability = getAttendancePunchAvailability({
    record: punchRecord,
    shiftWindow: punchShiftWindow,
    date: selectedDate,
    currentDate: manilaNow.date,
    currentMinutes: currentManilaMinutes,
    activeTimeEntryDate: activeTimeEntry?.date,
    earlyPunchWindowMinutes,
    hasAttendanceRecord:
      hasValidAttendanceRecord(selectedAttendanceRecord) ||
      selectedAttendanceRecord.clockedIn ||
      (selectedAttendanceRecord.in && selectedAttendanceRecord.in !== "—") ||
      (selectedAttendanceRecord.out && selectedAttendanceRecord.out !== "—"),
  });
  const canTimeIn = !attendancePunchError && punchAvailability.canTimeIn;
  const canTimeOut = !attendancePunchError && punchAvailability.canTimeOut;
  const selectedRecordWithNightDifferential = applyNightDifferential(
    selectedRecord,
    selectedPayrollCalculation,
  );
  const yearOptions = useMemo(
    () => Array.from({ length: 11 }, (_, index) => year - 5 + index),
    [year],
  );
  const user = authSession?.user
    ? {
        id: authSession.user.id,
        email: authSession.user.email || "",
        name:
          authSession.user.name ||
          authSession.user.email?.split("@")[0] ||
          "TimeCloud user",
      }
    : null;
  const showAuthBackdrop = !user || recoveryMode;
  const showDashboardBackdrop = authLoading || showAuthBackdrop;
  const currentMonthPrefix = `${year}-${String(monthIndex + 1).padStart(2, "0")}-`;
  const calendarPayrollPeriod = getCalendarPayrollPeriod(calendarPayrollMonth);
  const grossPay = summarizePayrollPeriod(
    payrollAttendance,
    calendarPayrollPeriod,
    getPayrollRecordEarnings,
    availableEmployeeIncentives,
    getPayrollRecordHours,
  ).recordedEarnings;
  const payrollDeductions = sumCutoffPayrollDeductions(
    ...[10, 25].map((cutoffDay) =>
      (() => {
        const period = getPayrollPeriodForMonth(
          calendarPayrollMonth,
          cutoffDay,
        );
        const settings = getPayrollDeductionSettingsDefaults(
          getPayrollSettingsAtDate(period.endDate),
        );
        return calculateCutoffPayrollDeductions({
          period,
          mode: settings.payrollDeductionMode,
          monthlyGrossPay: grossPay,
          manualPerPaycheck: {
            sss: settings.manualSssPerPaycheck,
            philHealth: settings.manualPhilHealthPerPaycheck,
            pagIbig: settings.manualPagIbigPerPaycheck,
          },
          settings,
        });
      })(),
    ),
  );
  const netPay = Math.max(0, grossPay - payrollDeductions.total);
  const totalHours = Object.entries(attendance)
    .filter(([date]) => date.startsWith(currentMonthPrefix))
    .reduce(
      (sum, [date, record]) =>
        sum +
        (hasValidAttendanceRecord(record)
          ? (getPayrollRecordHours(record, date)?.actualPaidMinutes ??
              getAttendanceHours(record) * 60) / 60
          : 0),
      0,
    );
  const monthExpenses = getExpensesForMonth(expenses, calendarPayrollMonth);
  const totalExpenses = monthExpenses.reduce(
    (sum, item) => sum + Number(item.amount || 0),
    0,
  );
  const { remaining, percentage } = getBudgetUtilization(netPay, totalExpenses);
  const financePayrollHistory = useMemo(() => {
    let period = getPayrollPeriodForDate(financeAnchorDate);
    if (!period) return [];
    const anchorPeriod = period;

    const sourceDates = [
      ...Object.keys(payrollAttendance),
      ...expenses.map(getExpenseDate).filter(Boolean),
      ...availableEmployeeIncentives.map((incentive) => incentive.date),
      ...historicalPayslips
        .map((snapshot) => snapshot?.period?.startDate)
        .filter(Boolean),
    ].filter((date) => typeof date === "string" && date <= financeAnchorDate);
    const sourcePeriods = sourceDates
      .map((date) => getPayrollPeriodForDate(date))
      .filter(Boolean);
    let earliestPeriod =
      sourcePeriods.reduce(
        (earliest, candidate) =>
          candidate.endDate < earliest.endDate ? candidate : earliest,
        period,
      ) || period;
    for (let index = 0; index < 3; index += 1) {
      earliestPeriod =
        getPreviousPayrollPeriod(earliestPeriod) || earliestPeriod;
    }

    const history = [];
    while (
      period &&
      period.endDate >= earliestPeriod.endDate &&
      history.length < 500
    ) {
      const summary = summarizePayrollPeriod(
        payrollAttendance,
        period,
        getPayrollRecordEarnings,
        availableEmployeeIncentives,
        getPayrollRecordHours,
      );
      const payrollMonth = period.endDate.slice(0, 7);
      const monthlyGrossPay = [10, 25].reduce((total, cutoffDay) => {
        const monthPeriod = getPayrollPeriodForMonth(payrollMonth, cutoffDay);
        return (
          total +
          summarizePayrollPeriod(
            payrollAttendance,
            monthPeriod,
            getPayrollRecordEarnings,
            availableEmployeeIncentives,
            getPayrollRecordHours,
          ).recordedEarnings
        );
      }, 0);
      const settings = getPayrollDeductionSettingsDefaults(
        getPayrollSettingsAtDate(period.endDate),
      );
      const deductions = calculateCutoffPayrollDeductions({
        period,
        mode: settings.payrollDeductionMode,
        monthlyGrossPay,
        manualPerPaycheck: {
          sss: settings.manualSssPerPaycheck,
          philHealth: settings.manualPhilHealthPerPaycheck,
          pagIbig: settings.manualPagIbigPerPaycheck,
        },
        settings,
      });
      const savedPayslip = historicalPayslips.find(
        (snapshot) =>
          period.endDate < anchorPeriod.endDate &&
          snapshot?.period?.startDate === period.startDate &&
          snapshot?.period?.endDate === period.endDate,
      );
      history.push({
        period,
        summary: savedPayslip?.summary ?? summary,
        grossPay:
          savedPayslip?.summary?.recordedEarnings ?? summary.recordedEarnings,
        deductions: savedPayslip?.deductions ?? deductions,
        netPay:
          savedPayslip?.netPay ??
          Math.max(0, summary.recordedEarnings - deductions.total),
        pendingCount: savedPayslip ? 0 : countPendingPayrollRecords(period),
        isCurrent:
          period.startDate === anchorPeriod.startDate &&
          period.endDate === anchorPeriod.endDate,
      });
      period = getPreviousPayrollPeriod(period);
    }

    return history;
  }, [
    availableEmployeeIncentives,
    countPendingPayrollRecords,
    expenses,
    financeAnchorDate,
    getPayrollRecordEarnings,
    getPayrollRecordHours,
    getPayrollSettingsAtDate,
    historicalPayslips,
    payrollAttendance,
  ]);
  const payslipDirectoryActivePeriods = useMemo(
    () =>
      getPayslipPeriodsThroughNextJanuary(
        currentPayrollPeriod,
        new Date().getFullYear(),
      ),
    [currentPayrollPeriod],
  );
  const payslipArchivePeriods = useMemo(() => {
    return getPayslipDirectoryPeriods({
      currentPeriod: currentPayrollPeriod,
      activePeriods: payslipDirectoryActivePeriods,
      payrollPeriods: financePayrollHistory,
      payslipHistory: historicalPayslips,
    });
  }, [
    currentPayrollPeriod,
    financePayrollHistory,
    historicalPayslips,
    payslipDirectoryActivePeriods,
  ]);
  const financePeriodSelection =
    financeTrackingScope === "current"
      ? `period:${getPayrollPeriodForDate(financeAnchorDate)?.endDate}`
      : financeTrackingScope;
  const financeNextPeriodData = useMemo(() => {
    const currentPeriod = getPayrollPeriodForDate(financeAnchorDate);
    const period = getNextPayrollPeriod(currentPeriod);
    if (!period) return null;

    const summary = summarizePayrollPeriod(
      payrollAttendance,
      period,
      getPayrollRecordEarnings,
      availableEmployeeIncentives,
      getPayrollRecordHours,
    );
    const payrollMonth = period.endDate.slice(0, 7);
    const monthlyGrossPay = [10, 25].reduce((total, cutoffDay) => {
      const monthPeriod = getPayrollPeriodForMonth(payrollMonth, cutoffDay);
      return (
        total +
        summarizePayrollPeriod(
          payrollAttendance,
          monthPeriod,
          getPayrollRecordEarnings,
          availableEmployeeIncentives,
          getPayrollRecordHours,
        ).recordedEarnings
      );
    }, 0);
    const settings = getPayrollDeductionSettingsDefaults(
      getPayrollSettingsAtDate(period.endDate),
    );
    const deductions = calculateCutoffPayrollDeductions({
      period,
      mode: settings.payrollDeductionMode,
      monthlyGrossPay,
      manualPerPaycheck: {
        sss: settings.manualSssPerPaycheck,
        philHealth: settings.manualPhilHealthPerPaycheck,
        pagIbig: settings.manualPagIbigPerPaycheck,
      },
      settings,
    });

    return {
      period,
      summary,
      grossPay: summary.recordedEarnings,
      deductions,
      netPay: Math.max(0, summary.recordedEarnings - deductions.total),
      pendingCount: countPendingPayrollRecords(period),
      isCurrent: false,
    };
  }, [
    availableEmployeeIncentives,
    countPendingPayrollRecords,
    financeAnchorDate,
    getPayrollRecordEarnings,
    getPayrollRecordHours,
    getPayrollSettingsAtDate,
    payrollAttendance,
  ]);
  const selectedFinanceData = financePayrollHistory.find(
    (item) => financePeriodSelection === `period:${item.period.endDate}`,
  ) || (
    financeNextPeriodData &&
    financePeriodSelection === `period:${financeNextPeriodData.period.endDate}`
      ? financeNextPeriodData
      : null
  );
  const isAllHistorySelected = financePeriodSelection === "all-history";
  const isCustomRangeSelected = financePeriodSelection === "custom-range";
  const customRangeIsValid =
    /^\d{4}-\d{2}-\d{2}$/.test(financeCustomRange.startDate) &&
    /^\d{4}-\d{2}-\d{2}$/.test(financeCustomRange.endDate) &&
    financeCustomRange.startDate <= financeCustomRange.endDate;
  const customRangeSummary = customRangeIsValid
    ? summarizePayrollPeriod(
        payrollAttendance,
        financeCustomRange,
        getPayrollRecordEarnings,
        availableEmployeeIncentives,
        getPayrollRecordHours,
      )
    : null;
  const customRangeOverlappingPeriods = customRangeIsValid
    ? financePayrollHistory.filter(
        (item) =>
          item.period.endDate >= financeCustomRange.startDate &&
          item.period.startDate <= financeCustomRange.endDate,
      )
    : [];
  const customRangePayrollDeductions = customRangeOverlappingPeriods.reduce(
    (total, item) => {
      const overlapPeriod = {
        startDate:
          item.period.startDate > financeCustomRange.startDate
            ? item.period.startDate
            : financeCustomRange.startDate,
        endDate:
          item.period.endDate < financeCustomRange.endDate
            ? item.period.endDate
            : financeCustomRange.endDate,
      };
      const overlapSummary = summarizePayrollPeriod(
        payrollAttendance,
        overlapPeriod,
        getPayrollRecordEarnings,
        availableEmployeeIncentives,
        getPayrollRecordHours,
      );
      const ratio =
        item.grossPay > 0
          ? Math.min(overlapSummary.recordedEarnings / item.grossPay, 1)
          : 0;
      return total + item.deductions.total * ratio;
    },
    0,
  );
  const customRangePendingCount = customRangeOverlappingPeriods.reduce(
    (total, item) =>
      total +
      countPendingPayrollRecords({
        startDate:
          item.period.startDate > financeCustomRange.startDate
            ? item.period.startDate
            : financeCustomRange.startDate,
        endDate:
          item.period.endDate < financeCustomRange.endDate
            ? item.period.endDate
            : financeCustomRange.endDate,
      }),
    0,
  );
  const allHistorySummary = financePayrollHistory.reduce(
    (total, item) => ({
      grossPay: total.grossPay + item.grossPay,
      deductions: total.deductions + item.deductions.total,
      netPay: total.netPay + item.netPay,
      hours:
        total.hours +
        (Number.isFinite(item.summary.actualPaidHours)
          ? item.summary.actualPaidHours
          : item.summary.regularHours + item.summary.overtimeHours),
      pendingCount: total.pendingCount + item.pendingCount,
    }),
    { grossPay: 0, deductions: 0, netPay: 0, hours: 0, pendingCount: 0 },
  );
  const financeExpenses = isAllHistorySelected
    ? expenses.filter((expense) => getExpenseDate(expense))
    : isCustomRangeSelected
      ? customRangeIsValid
        ? getExpensesForPeriod(expenses, financeCustomRange)
        : []
      : getExpensesForPeriod(
          expenses,
          selectedFinanceData?.period || financePayrollHistory[0]?.period,
        );
  const financeTotalExpenses = financeExpenses.reduce(
    (sum, item) => sum + Number(item.amount || 0),
    0,
  );
  const financeGrossPay = isAllHistorySelected
    ? allHistorySummary.grossPay
    : isCustomRangeSelected
      ? customRangeSummary?.recordedEarnings || 0
      : selectedFinanceData?.grossPay || 0;
  const financePayrollDeductions = {
    total: isAllHistorySelected
      ? allHistorySummary.deductions
      : isCustomRangeSelected
        ? customRangePayrollDeductions
        : selectedFinanceData?.deductions.total || 0,
  };
  const financeNetPay = isAllHistorySelected
    ? allHistorySummary.netPay
    : isCustomRangeSelected
      ? Math.max(0, financeGrossPay - financePayrollDeductions.total)
      : selectedFinanceData?.netPay || 0;
  const financePendingPayrollCount = isAllHistorySelected
    ? allHistorySummary.pendingCount
    : isCustomRangeSelected
      ? customRangePendingCount
      : selectedFinanceData?.pendingCount || 0;
  const financeTotalHours = isAllHistorySelected
    ? allHistorySummary.hours
    : isCustomRangeSelected
      ? customRangeSummary?.actualPaidHours || 0
      : Number.isFinite(selectedFinanceData?.summary.actualPaidHours)
        ? selectedFinanceData.summary.actualPaidHours
        : (selectedFinanceData?.summary.regularHours || 0) +
          (selectedFinanceData?.summary.overtimeHours || 0);
  const financePeriodLabel = isAllHistorySelected
    ? "All history"
    : isCustomRangeSelected
      ? customRangeIsValid
        ? formatPayrollPeriod(financeCustomRange)
        : "Select a custom date range"
      : formatPayrollPeriod(
          selectedFinanceData?.period || financePayrollHistory[0]?.period,
        );
  const { remaining: financeRemaining, percentage: financePercentage } =
    getBudgetUtilization(financeNetPay, financeTotalExpenses);
  const financeCutoffHistory = [
    ...financePayrollHistory.slice(0, 1),
    ...(financeNextPeriodData ? [financeNextPeriodData] : []),
    ...financePayrollHistory.slice(1),
  ].map((item) => ({
    ...item,
    isSelected: financePeriodSelection === `period:${item.period.endDate}`,
  }));
  const financeActivePeriodOptions = [
    ...financePayrollHistory.slice(0, 1),
    ...(financeNextPeriodData ? [financeNextPeriodData] : []),
  ].map((item) => ({
    ...item,
    isSelected: financePeriodSelection === `period:${item.period.endDate}`,
  }));
  const workspaceData = useMemo(
    () => ({
      attendance: serializeWorkspaceForCloud({ attendance }).attendance,
      activeTimeEntry,
      holidays,
      selectedLocality,
      holidayEligibilityConfirmed,
      expenses,
      travelPlans,
      shiftTemplates,
      leaveBalances,
      settingsBalances,
    }),
    [
      attendance,
      activeTimeEntry,
      holidays,
      selectedLocality,
      holidayEligibilityConfirmed,
      expenses,
      travelPlans,
      shiftTemplates,
      leaveBalances,
      settingsBalances,
      payrollPeriod.endDate,
    ],
  );

  const addToast = useCallback(
    (message, type = "success") =>
      notify({
        variant: type,
        title: message,
      }),
    [notify],
  );

  const beginLoginToast = useCallback(
    () => {
      if (loginToastFlowRef.current) {
        dismissToast(loginToastFlowRef.current);
      }
      const toast = notify({
        variant: "loading",
        title: "Signing in...",
        description: "Verifying your email and password and establishing your session...",
        persistent: true,
      });
      loginToastFlowRef.current = toast?.id ?? null;
      return toast?.id ?? null;
    },
    [dismissToast, notify],
  );

  const updateLoginToast = useCallback(
    (description, title = "Signing in...") => {
      const id = loginToastFlowRef.current;
      if (id) updateToast(id, { variant: "loading", title, description });
    },
    [updateToast],
  );

  const completeLoginToast = useCallback(
    ({ title, message, type, actionLabel = "", onAction = null }) => {
      const id = loginToastFlowRef.current;
      loginToastFlowRef.current = null;
      if (!id) return;
      updateToast(id, {
        variant: type,
        title,
        description: message,
        actionLabel,
        onAction,
        duration: 4500,
      });
    },
    [updateToast],
  );

  const showToast = useCallback(
    (message, type = "success", options = {}) => {
      const workspaceAvailable =
        workspaceLoadedRef.current && userRef.current;
      if (options.toastId && (type !== "success" || !workspaceAvailable)) {
        updateToast(options.toastId, {
          variant: type,
          title: message,
          description: options.description || "",
          duration: options.duration || 4500,
        });
        return { id: options.toastId };
      }
      if (type === "success" && workspaceAvailable) {
        const toast = options.toastId
          ? { id: options.toastId }
          : notify({
              variant: "loading",
              title: options.loadingTitle || "Saving changes...",
              description:
                options.loadingDescription ||
                "Waiting for cloud confirmation.",
              persistent: true,
              dedupeKey: options.dedupeKey,
            });
        if (toast) {
          let resolveConfirmation;
          const confirmation = options.awaitConfirmation
            ? new Promise((resolve) => {
                resolveConfirmation = resolve;
              })
            : null;
          pendingSuccessToasts.current.push({
            id: toast.id,
            message,
            description: options.description || "",
            actionLabel: options.actionLabel || "",
            onAction: options.onAction,
            errorTitle: options.errorTitle || "Changes were not saved",
            errorDescription: options.errorDescription,
            resolveConfirmation,
          });
          setSaveRequest((request) => request + 1);
          return confirmation ? { ...toast, confirmation } : toast;
        }
        setSaveRequest((request) => request + 1);
        return toast;
      }
      addToast(message, type);
      return undefined;
    },
    [addToast, notify, updateToast],
  );

  const resolvePendingWorkspaceToasts = useCallback(
    (saved, errorMessage) => {
      const pending = pendingSuccessToasts.current.splice(0);
      pending.forEach(
        ({
          id,
          message,
          description,
          actionLabel,
          onAction,
          errorTitle,
          errorDescription,
          resolveConfirmation,
        }) => {
          updateToast(
            id,
            saved
              ? {
                  variant: "success",
                  title: message,
                  description,
                  actionLabel,
                  onAction,
                  duration: 4500,
                }
              : {
                  variant: "error",
                  title: errorTitle,
                  description: errorDescription || errorMessage,
                  actionLabel: "",
                  onAction: null,
                  duration: 4500,
                },
          );
          resolveConfirmation?.(saved);
        },
      );
    },
    [updateToast],
  );

  const discardPendingWorkspaceToasts = useCallback(() => {
    pendingSuccessToasts.current
      .splice(0)
      .forEach(({ id, resolveConfirmation }) => {
        dismissToast(id);
        resolveConfirmation?.(false);
      });
  }, [dismissToast]);

  const queueWorkspaceSave = useCallback(
    (userId, snapshot, onSaveStart) => {
      const write = async () => {
        onSaveStart?.();
        workspaceRevisionRef.current = await saveWorkspace(
          snapshot,
          workspaceRevisionRef.current,
          userId,
        );
      };
      const operation = saveQueueRef.current.then(write, () => {
        if (userRef.current === userId) {
          addToast(
            "Retrying the latest cloud save after an earlier failure.",
            "warning",
          );
        }
        return write();
      });
      saveQueueRef.current = operation;
      return operation;
    },
    [addToast],
  );

  const applyPrivateFinancialData = useCallback((payload) => {
    const settings = extractPrivateFinancialSettings(payload?.settings);
    const payslips = Array.isArray(payload?.payslips) ? payload.payslips : [];
    historicalPayslipsRef.current = payslips;
    setHistoricalPayslips(payslips);
    setActiveHistoricalPayslip(null);
    const effectiveDailyWage = getPayrollDailyWage(settings);
    setDailyWage(
      effectiveDailyWage === null ? "" : String(effectiveDailyWage),
    );
    setDailyAllowance(settings.dailyAllowance);
    setOvertimeMultiplier(settings.overtimeMultiplier);
    setNightDifferential(settings.nightDifferential);
    setPrivateFinancialSettings(settings);
    setAttendance((current) =>
      mergeLocalPrivateAttendance(current, payload?.attendance),
    );
    privateFinancialDataSkipNextSyncRef.current = true;
  }, []);

  const createPrivateAttendancePayload = useCallback(
    (
      records = attendance,
      settings = privateFinancialSettings,
      calculationOptions = {},
    ) => {
      const currentSettings = {
        ...settings,
        dailyWage: settings.dailyWage ?? dailyWage,
        dailyAllowance: settings.dailyAllowance ?? dailyAllowance,
        overtimeMultiplier: settings.overtimeMultiplier ?? overtimeMultiplier,
        nightDifferential: settings.nightDifferential ?? nightDifferential,
      };
      const calculationHolidays = calculationOptions.holidays ?? holidays;
      const calculationLocality =
        calculationOptions.selectedLocality ?? selectedLocality;
      const calculationEligibility =
        calculationOptions.holidayEligibilityConfirmed ??
        holidayEligibilityConfirmed;
      return recalculatePrivateAttendance({
        attendance: records,
        settings: currentSettings,
        holidays: calculationHolidays,
        selectedLocality: calculationLocality,
        holidayEligibilityConfirmed: calculationEligibility,
      });
    },
    [
      attendance,
      dailyAllowance,
      dailyWage,
      holidayEligibilityConfirmed,
      holidays,
      nightDifferential,
      overtimeMultiplier,
      privateFinancialSettings,
      selectedLocality,
    ],
  );

  const createPrivateFinancialPayload = useCallback(
    (payslips = historicalPayslipsRef.current) => ({
      settings: {
        ...privateFinancialSettings,
        dailyWage,
        dailyAllowance,
        overtimeMultiplier,
        nightDifferential,
      },
      attendance: createPrivateAttendancePayload(),
      payslips,
    }),
    [createPrivateAttendancePayload, privateFinancialSettings],
  );

  const persistPrivateFinancialData = useCallback(
    (payload = createPrivateFinancialPayload(), { expectedRevision } = {}) => {
      if (!user?.id || privateFinancialDataStatus !== "ready") {
        return Promise.reject(
          new Error("Private financial data is not ready to sync."),
        );
      }
      const operation = privateFinancialDataQueueRef.current.then(async () => {
        if (userRef.current !== user.id) {
          throw new Error(
            "The signed-in account changed before private financial data could be saved.",
          );
        }
        if (
          expectedRevision !== undefined &&
          privateFinancialDataRevisionRef.current !== expectedRevision
        ) {
          const error = new Error(
            "Private financial data changed before the operation could be applied.",
          );
          error.code = "REVISION_CONFLICT";
          throw error;
        }
        const revision = await savePrivateFinancialData(
          payload,
          privateFinancialDataRevisionRef.current,
          user.id,
        );
        if (userRef.current !== user.id) {
          throw new Error(
            "The signed-in account changed before private financial data could be saved.",
          );
        }
        privateFinancialDataRevisionRef.current = revision;
        setPrivateFinancialDataError("");
        setPrivateFinancialDataConflict(false);
        const shouldResumeWorkspaceSaves =
          privateFinancialDataNeedsInitialSaveRef.current;
        privateFinancialDataNeedsInitialSaveRef.current = false;
        if (shouldResumeWorkspaceSaves) {
          setSaveRequest((request) => request + 1);
        }
        return revision;
      });
      privateFinancialDataQueueRef.current = operation.catch((error) => {
        if (
          userRef.current === user.id &&
          error?.code === "REVISION_CONFLICT"
        ) {
          setPrivateFinancialDataConflict(true);
        }
      });
      return operation;
    },
    [user?.id, privateFinancialDataStatus, createPrivateFinancialPayload],
  );

  const migrateLegacySalaryVault = useCallback(
    async (passphrase) => {
      if (!user?.id || !legacySalaryVault) {
        throw new Error(
          "No legacy encrypted financial data is available to migrate.",
        );
      }
      const legacyPayload = await unlockLegacySalaryVault(
        legacySalaryVault,
        passphrase,
      );
      const mergedPayload = mergePrivateFinancialData(
        legacyWorkspacePrivateDataRef.current,
        legacyPayload,
      );
      const payload = {
        settings: extractPrivateFinancialSettings(mergedPayload.settings),
        attendance: extractPrivateFinancialAttendance(mergedPayload.attendance),
        payslips: mergedPayload.payslips,
      };
      const revision = await migrateLegacyPrivateFinancialData(
        payload,
        legacySalaryVault.revision,
        user.id,
      );
      privateFinancialDataRevisionRef.current = revision;
      privateFinancialDataNeedsInitialSaveRef.current = false;
      applyPrivateFinancialData(payload);
      setLegacySalaryVault(null);
      setPrivateFinancialDataStatus("ready");
      setPrivateFinancialDataError("");
      setPrivateFinancialDataConflict(false);
      legacyWorkspacePrivateDataRef.current = {
        settings: localPrivateFinancialDefaults,
        attendance: {},
        payslips: [],
      };
    },
    [user?.id, legacySalaryVault, applyPrivateFinancialData],
  );

  useEffect(() => {
    if (authLoading) return;
    if (authError) {
      console.error("Could not restore the sign-in session:", authError.message);
      if (loginToastFlowRef.current) {
        completeLoginToast({
          title: "Session could not be restored",
          message: "The saved session could not be confirmed. Sign in to continue.",
          type: "error",
        });
      } else {
        addToast(
          "Unable to restore the saved session. Sign in to continue.",
          "warning",
        );
      }
      return;
    }
    if (user?.id && !loginToastFlowRef.current) {
      const toast = notify({
        variant: "loading",
        title: "Loading your workspace...",
        description: "Fetching your workspace and private data from the cloud.",
        persistent: true,
      });
      loginToastFlowRef.current = toast?.id ?? null;
    }
  }, [
    authLoading,
    authError,
    user?.id,
    addToast,
    completeLoginToast,
    notify,
  ]);

  useEffect(() => {
    if (!user?.id) return undefined;

    const activityKey = getAuthActivityStorageKey(user.id);
    let lastActivityAt;
    let lastPersistedActivityAt;
    let signOutStarted = false;
    let storageWarningShown = false;
    let expirationTimer = null;

    const warnStorageFailure = (error) => {
      if (storageWarningShown) return;
      storageWarningShown = true;
      console.warn(
        "Could not persist the authentication activity timestamp:",
        error,
      );
      addToast(
        "This browser cannot save the session activity timer. Sign out manually when finished.",
        "warning",
      );
    };

    const readStoredActivity = () => {
      try {
        return parseAuthActivityTimestamp(
          window.localStorage.getItem(activityKey),
        );
      } catch (error) {
        warnStorageFailure(error);
        return null;
      }
    };

    const writeStoredActivity = (timestamp) => {
      try {
        window.localStorage.setItem(activityKey, String(timestamp));
        lastPersistedActivityAt = timestamp;
      } catch (error) {
        warnStorageFailure(error);
      }
    };

    const storedActivityAt = readStoredActivity();
    const lastSignInAt = Date.parse(authSession?.session?.createdAt || "");
    lastActivityAt = getInitialAuthActivityTimestamp(
      storedActivityAt,
      Number.isFinite(lastSignInAt) ? lastSignInAt : null,
    );
    lastPersistedActivityAt =
      storedActivityAt === lastActivityAt ? storedActivityAt : 0;

    const expireSession = () => {
      if (signOutStarted) return;
      signOutStarted = true;
      if (expirationTimer !== null) window.clearInterval(expirationTimer);
      const expiryToast = notify({
        variant: "loading",
        title: "Signing out...",
        description: "Your session expired due to inactivity.",
        persistent: true,
      });
      const retrySignOut = async () => {
        updateToast(expiryToast.id, {
          variant: "loading",
          title: "Signing out...",
          description: "Your session expired due to inactivity.",
          persistent: true,
          actionLabel: "",
          onAction: null,
        });
        try {
          const { error } = await authClient.signOut();
          if (error) {
            console.error("Automatic inactivity sign-out failed:", error);
            updateToast(expiryToast.id, {
              variant: "error",
              title: "Sign-out incomplete",
              description:
                "Could not reach the auth server to revoke your session. Retry sign out.",
              actionLabel: "Retry Sign Out",
              onAction: async () => {
                await retrySignOut();
                return false;
              },
            });
            return false;
          }
          try {
            window.localStorage.removeItem(activityKey);
          } catch (error) {
            warnStorageFailure(error);
          }
          updateToast(expiryToast.id, {
            variant: "sync",
            title: "Signed out",
            description: "Your session expired due to inactivity.",
          });
          return false;
        } catch (error) {
          console.error("Automatic inactivity sign-out failed:", error);
          updateToast(expiryToast.id, {
            variant: "error",
            title: "Sign-out incomplete",
            description:
              "The auth server could not confirm sign-out. Retry sign out.",
            actionLabel: "Retry Sign Out",
            onAction: async () => {
              await retrySignOut();
              return false;
            },
          });
          return false;
        }
      };
      void retrySignOut();
    };

    const checkExpiration = () => {
      const currentStoredActivity = readStoredActivity();
      if (currentStoredActivity && currentStoredActivity > lastActivityAt) {
        lastActivityAt = currentStoredActivity;
      }
      if (isAuthSessionExpired(lastActivityAt, Date.now())) {
        expireSession();
        return true;
      }
      return false;
    };

    if (!lastPersistedActivityAt) writeStoredActivity(lastActivityAt);
    if (checkExpiration()) return undefined;

    const handleActivity = () => {
      if (signOutStarted || checkExpiration()) return;
      const now = Date.now();
      lastActivityAt = now;
      if (now - lastPersistedActivityAt >= AUTH_ACTIVITY_WRITE_INTERVAL_MS) {
        writeStoredActivity(now);
      }
    };

    const handleStorage = (event) => {
      if (event.key !== activityKey) return;
      const newActivityAt = parseAuthActivityTimestamp(event.newValue);
      if (newActivityAt && newActivityAt > lastActivityAt) {
        lastActivityAt = newActivityAt;
      }
      checkExpiration();
    };

    expirationTimer = window.setInterval(
      checkExpiration,
      AUTH_ACTIVITY_WRITE_INTERVAL_MS,
    );
    const activityEvents = [
      "pointerdown",
      "keydown",
      "touchstart",
      "scroll",
      "mousemove",
    ];
    activityEvents.forEach((eventName) =>
      window.addEventListener(eventName, handleActivity, { passive: true }),
    );
    window.addEventListener("storage", handleStorage);
    document.addEventListener("visibilitychange", checkExpiration);

    return () => {
      window.clearInterval(expirationTimer);
      activityEvents.forEach((eventName) =>
        window.removeEventListener(eventName, handleActivity),
      );
      window.removeEventListener("storage", handleStorage);
      document.removeEventListener("visibilitychange", checkExpiration);
      if (!signOutStarted) {
        try {
          window.localStorage.removeItem(activityKey);
        } catch (error) {
          warnStorageFailure(error);
        }
      }
    };
  }, [user?.id, authSession?.session?.createdAt, addToast, notify, updateToast]);

  useEffect(() => {
    if (!user?.id) {
      userRef.current = null;
      workspaceLoadedRef.current = false;
      workspaceRevisionRef.current = 0;
      historicalPayslipsRef.current = [];
      setHistoricalPayslips([]);
      setActiveHistoricalPayslip(null);
      privateFinancialDataRevisionRef.current = 0;
      privateFinancialDataSkipNextSyncRef.current = false;
      privateFinancialDataNeedsInitialSaveRef.current = false;
      legacyWorkspacePrivateDataRef.current = {
        settings: localPrivateFinancialDefaults,
        attendance: {},
        payslips: [],
      };
      setPrivateFinancialDataStatus("loading");
      setLegacySalaryVault(null);
      setPrivateFinancialDataError("");
      setPrivateFinancialDataConflict(false);
      setPrivateFinancialDataSyncing(false);
      setWorkspaceLoadedForUser(null);
      setWorkspaceLoading(false);
      setAttendancePunchError("");
      setWorkspaceDataWarning("");
      discardPendingWorkspaceToasts();
      pendingExpenseClearRef.current = false;
      setAttendance({});
      setActiveTimeEntry(null);
      setHolidays(
        holidayCalendarByYear[2026].map((holiday) => ({
          ...holiday,
          enabled: true,
        })),
      );
      setSelectedLocality("");
      setHolidayEligibilityConfirmed(false);
      setDailyWage("");
      setDailyAllowance(localPrivateFinancialDefaults.dailyAllowance);
      setOvertimeMultiplier(localPrivateFinancialDefaults.overtimeMultiplier);
      setExpenses([]);
      setTravelPlans([]);
      setShiftTemplates(defaultShiftTemplates);
      setSelectedShiftTemplate("rest-day");
      setIsCustomShiftActive(false);
      setLeaveBalances(emptyWorkspace.leaveBalances);
      setSettingsBalances(emptyWorkspace.settingsBalances);
      setNightDifferential(localPrivateFinancialDefaults.nightDifferential);
      setExpenseName("");
      setExpenseAmount("");
      setActiveModal(null);
      return undefined;
    }

    let active = true;
    userRef.current = user.id;
    workspaceLoadedRef.current = false;
    setTravelPlans([]);
    setWorkspaceLoadedForUser(null);
    setWorkspaceLoading(true);
    setWorkspaceError("");
    setAttendancePunchError("");
    setWorkspaceDataWarning("");
    setPrivateFinancialDataStatus("loading");
    setPrivateFinancialDataError("");
    setPrivateFinancialDataConflict(false);
    setPrivateFinancialDataSyncing(false);
    setLegacySalaryVault(null);
    updateLoginToast(
      "Fetching your workspace and private data from the cloud.",
      "Loading your workspace...",
    );

    loadWorkspace(user.id)
      .then(
        ({
          workspace,
          revision,
          privateFinancialData,
          privateFinancialDataLoadError,
          legacyWorkspacePrivateData,
          attendancePunchLoadError,
          workspaceDataWarning: loadedWorkspaceDataWarning,
        }) => {
          if (!active) return;
          privateFinancialDataRevisionRef.current =
            privateFinancialData?.revision ?? 0;
          legacyWorkspacePrivateDataRef.current =
            legacyWorkspacePrivateData?.data ?? {
              settings: localPrivateFinancialDefaults,
              attendance: {},
              payslips: [],
            };
          const hasLegacyWorkspaceData =
            legacyWorkspacePrivateData?.hasData === true;
          privateFinancialDataNeedsInitialSaveRef.current =
            hasLegacyWorkspaceData;
          setLegacySalaryVault(privateFinancialData?.legacyVault ?? null);
          if (privateFinancialDataLoadError) {
            const unavailable =
              privateFinancialDataLoadError.code === "PRIVATE_DATA_UNAVAILABLE";
            setPrivateFinancialDataStatus(
              unavailable ? "unavailable" : "error",
            );
            setPrivateFinancialDataError(
              unavailable
                ? "Private financial storage is not configured on this server."
                : `Private financial data could not be loaded. ${getWorkspaceLoadErrorMessage(privateFinancialDataLoadError)}`,
            );
          } else if (privateFinancialData?.legacyVault) {
            setPrivateFinancialDataStatus("migration-required");
            setPrivateFinancialDataError("");
          } else {
            if (hasLegacyWorkspaceData) {
              privateFinancialDataSkipNextSyncRef.current = false;
            }
            setPrivateFinancialDataStatus("ready");
            setPrivateFinancialDataError("");
          }
          setAttendancePunchError(
            attendancePunchLoadError
              ? getWorkspaceLoadErrorMessage(attendancePunchLoadError)
              : "",
          );
          setWorkspaceDataWarning(loadedWorkspaceDataWarning);
          setPrivateFinancialDataConflict(false);
          const attendance = Object.fromEntries(
            Object.entries(workspace.attendance).map(([date, record]) => [
              date,
              record.punchSource === "ordinary"
                ? applyAttendanceTiming(
                    record,
                    record.workStartTime,
                    record.workEndTime,
                    lateGracePeriodMinutes,
                  )
                : record,
            ]),
          );
          const activePunch = attendancePunchLoadError
            ? null
            : Object.entries(attendance).find(
                ([, record]) =>
                  record.punchSource === "ordinary" && record.clockedIn,
              );
          setAttendance(attendance);
          setActiveTimeEntry(
            activePunch
              ? { date: activePunch[0], time: activePunch[1].workStartTime }
              : null,
          );
          setHolidays(
            workspace.holidays ||
              holidayCalendarByYear[2026].map((holiday) => ({
                ...holiday,
                enabled: true,
              })),
          );
          setSelectedLocality(workspace.selectedLocality);
          setHolidayEligibilityConfirmed(workspace.holidayEligibilityConfirmed);
          setDailyWage("");
          setDailyAllowance(localPrivateFinancialDefaults.dailyAllowance);
          setOvertimeMultiplier(
            localPrivateFinancialDefaults.overtimeMultiplier,
          );
          setExpenses(workspace.expenses);
          setTravelPlans(workspace.travelPlans);
          setShiftTemplates(
            normalizeShiftTemplateDefaults(workspace.shiftTemplates),
          );
          setLeaveBalances(workspace.leaveBalances);
          setSettingsBalances(workspace.settingsBalances);
          setNightDifferential(localPrivateFinancialDefaults.nightDifferential);
          if (
            !privateFinancialDataLoadError &&
            !privateFinancialData?.legacyVault
          ) {
            const legacyWorkspaceData = legacyWorkspacePrivateData?.data ?? {
              settings: localPrivateFinancialDefaults,
              attendance: {},
              payslips: [],
            };
            const loadedPrivateFinancialData = privateFinancialData?.data
              ? mergePrivateFinancialData(
                  legacyWorkspaceData,
                  privateFinancialData.data,
                )
              : legacyWorkspaceData;
            applyPrivateFinancialData(loadedPrivateFinancialData);
            if (legacyWorkspacePrivateData?.hasData) {
              privateFinancialDataSkipNextSyncRef.current = false;
            }
          } else {
            setPrivateFinancialSettings(extractPrivateFinancialSettings({}));
            setHistoricalPayslips([]);
            historicalPayslipsRef.current = [];
          }
          workspaceRevisionRef.current = revision;
          setWorkspaceLoadedForUser(user.id);
          workspaceLoadedRef.current = true;
          setWorkspaceSaveError("");
          setWorkspaceLoading(false);
          completeLoginToast({
            title: `Welcome back, ${user.name}`,
            message: user.email
              ? `Signed in as ${user.email}.`
              : "Your workspace is ready.",
            type: "info",
            actionLabel: "Workspace",
            onAction: () => {
              window.scrollTo({ top: 0, behavior: "smooth" });
              return true;
            },
          });
        },
      )
      .catch((loadError) => {
        if (!active) return;
        const message = getWorkspaceLoadErrorMessage(loadError);
        setWorkspaceError(message);
        setWorkspaceLoading(false);
        completeLoginToast({
          title: "Workspace could not be loaded",
          message,
          type: "error",
        });
      });

    return () => {
      active = false;
    };
  }, [
    user?.id,
    workspaceLoadAttempt,
    applyPrivateFinancialData,
    updateLoginToast,
    completeLoginToast,
    discardPendingWorkspaceToasts,
  ]);

  useEffect(() => {
    if (
      !user?.id ||
      workspaceLoadedForUser !== user.id ||
      !workspaceLoadedRef.current ||
      privateFinancialDataStatus !== "ready"
    ) {
      attendanceSnapshotRefreshRef.current = {
        userId: null,
        attendance: null,
      };
      return;
    }

    const previous = attendanceSnapshotRefreshRef.current;
    attendanceSnapshotRefreshRef.current = {
      userId: user.id,
      attendance,
    };
    if (previous.userId !== user.id || !previous.attendance) return;
    if (previous.attendance !== attendance) {
      privateFinancialDataSkipNextSyncRef.current = false;
    }

    try {
      const nextHistory = refreshPayslipSnapshotsForAttendance(
        historicalPayslipsRef.current,
        previous.attendance,
        attendance,
        user.id,
        (snapshot) => {
          const period = snapshot.period;
          const summary = summarizePayrollPeriod(
            payrollAttendance,
            period,
            getPayrollRecordEarnings,
            availableEmployeeIncentives,
            getPayrollRecordHours,
          );
          const monthlyGrossPay = [10, 25].reduce((total, cutoffDay) => {
            const monthPeriod = getPayrollPeriodForMonth(
              period.endDate.slice(0, 7),
              cutoffDay,
            );
            return total + summarizePayrollPeriod(
              payrollAttendance,
              monthPeriod,
              getPayrollRecordEarnings,
              availableEmployeeIncentives,
              getPayrollRecordHours,
            ).recordedEarnings;
          }, 0);
          const settings = getPayrollSettingsAtDate(period.endDate);
          const deductionSettings =
            getPayrollDeductionSettingsDefaults(settings);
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
            getPayrollRecordBreakdown,
            availableEmployeeIncentives,
            payrollSettingsHistory,
          );

          return createPayslipSnapshot({
            employeeId: snapshot.employeeId,
            employeeName: snapshot.employeeName,
            period,
            summary,
            earningsBreakdown,
            deductions,
            netPay: summary.recordedEarnings - deductions.total,
            settings: {
              dailyWage: settings.dailyWage,
              dailyAllowance: settings.dailyAllowance,
              overtimeMultiplier: settings.overtimeMultiplier,
              nightDifferential: settings.nightDifferential,
              payrollDeductions: deductionSettings,
            },
          });
        },
      );
      payslipAttendanceRefreshErrorRef.current = false;
      if (nextHistory !== historicalPayslipsRef.current) {
        historicalPayslipsRef.current = nextHistory;
        setHistoricalPayslips(nextHistory);
        setActiveHistoricalPayslip((current) =>
          current
            ? nextHistory.find((snapshot) => snapshot.id === current.id) ||
              current
            : current,
        );
      }
      if (privateFinancialDataError.startsWith(
        "Attendance changed, but saved payslips",
      )) {
        setPrivateFinancialDataError("");
      }
    } catch {
      attendanceSnapshotRefreshRef.current = previous;
      payslipAttendanceRefreshErrorRef.current = true;
      const message =
        "Attendance changed, but saved payslips could not be refreshed. Check the attendance and payroll data, then try again.";
      setPrivateFinancialDataError(message);
      notify({
        variant: "error",
        title: "Saved payslips were not refreshed",
        description: message,
      });
    }
  }, [
    attendance,
    availableEmployeeIncentives,
    getPayrollRecordBreakdown,
    getPayrollRecordEarnings,
    getPayrollRecordHours,
    getPayrollSettingsAtDate,
    notify,
    payrollAttendance,
    payrollSettingsHistory,
    privateFinancialDataError,
    privateFinancialDataStatus,
    user?.id,
    workspaceLoadedForUser,
  ]);

  useEffect(() => {
    if (
      !user?.id ||
      workspaceLoadedForUser !== user.id ||
      !workspaceLoadedRef.current ||
      privateFinancialDataStatus !== "ready"
    )
      return;
    if (privateFinancialDataSkipNextSyncRef.current) {
      privateFinancialDataSkipNextSyncRef.current = false;
      return;
    }
    if (payslipAttendanceRefreshErrorRef.current) return;
    const payload = createPrivateFinancialPayload();
    privateFinancialDataSyncTimerRef.current = window.setTimeout(() => {
      privateFinancialDataSyncTimerRef.current = null;
      setPrivateFinancialDataSyncing(true);
      const syncToast = notify({
        variant: "loading",
        title: "Syncing private data...",
        description: "Saving encrypted data to your account.",
        persistent: true,
        dedupeKey: "private-financial-data-sync",
      });
      persistPrivateFinancialData(payload)
        .then(() => {
          setPrivateFinancialDataSyncing(false);
          if (syncToast) {
            updateToast(syncToast.id, {
              variant: "sync",
              title: "Background Sync",
              description: "Your private data is up to date.",
            });
          }
        })
        .catch((error) => {
          setPrivateFinancialDataSyncing(false);
          const conflict = error?.code === "REVISION_CONFLICT";
          const message = conflict
            ? "Private financial data changed on another device. Reload before retrying."
            : "Private financial data could not be saved. Your changes remain in memory; retry after checking your connection.";
          setPrivateFinancialDataError(message);
          if (syncToast) {
            updateToast(syncToast.id, {
            variant: "error",
            title: "Private data sync failed",
            description: conflict
              ? "The data changed on another device. Reload before retrying."
              : "Your changes remain in memory. Check your connection and retry.",
            });
          }
        });
    }, 500);
    return () => {
      window.clearTimeout(privateFinancialDataSyncTimerRef.current);
      privateFinancialDataSyncTimerRef.current = null;
    };
  }, [
    user?.id,
    workspaceLoadedForUser,
    privateFinancialDataStatus,
    dailyWage,
    dailyAllowance,
    overtimeMultiplier,
    nightDifferential,
    privateFinancialSettings,
    attendance,
    createPrivateFinancialPayload,
    persistPrivateFinancialData,
    notify,
    updateToast,
  ]);

  useEffect(() => {
    if (
      !user?.id ||
      workspaceLoadedForUser !== user.id ||
      !workspaceLoadedRef.current ||
      privateFinancialDataNeedsInitialSaveRef.current
    )
      return undefined;

    const snapshot = workspaceData;
    const timer = window.setTimeout(() => {
      const loginToastId = loginToastFlowRef.current;
      let syncToast = loginToastId
        ? { id: loginToastId, isLoginFlow: true }
        : null;
      if (!syncToast && pendingSuccessToasts.current.length === 0) {
        const toast = notify({
          variant: "loading",
          title: "Syncing workspace data...",
          description: "Queuing the latest workspace update...",
          persistent: true,
          dedupeKey: "workspace-sync",
        });
        syncToast = toast ? { id: toast.id, isLoginFlow: false } : null;
      }
      if (syncToast?.isLoginFlow) {
        updateToast(syncToast.id, {
          variant: "loading",
          title: "Syncing workspace data...",
          description: "Queuing the latest workspace update...",
          persistent: true,
        });
      }
      const saveOperation = queueWorkspaceSave(user.id, snapshot, () => {
        if (syncToast && userRef.current === user.id) {
          updateToast(syncToast.id, {
            variant: "loading",
            title: "Syncing workspace data...",
            description: "Saving workspace changes to the cloud...",
            persistent: true,
          });
        }
      });
      saveOperation
        .then(() => {
          if (userRef.current !== user.id) {
            if (syncToast) {
              dismissToast(syncToast.id);
              if (loginToastFlowRef.current === syncToast.id) {
                loginToastFlowRef.current = null;
              }
            }
            return;
          }
          setWorkspaceSaveError("");
          if (pendingExpenseClearRef.current) {
            pendingExpenseClearRef.current = false;
            setExpenseName("");
            setExpenseAmount("");
            setExpenseNote("");
          }
          resolvePendingWorkspaceToasts(true);
          if (syncToast) {
            if (
              syncToast.isLoginFlow &&
              loginToastFlowRef.current === syncToast.id
            ) {
              completeLoginToast({
                title: "Workspace synced",
                message: "Your workspace data is up to date.",
                type: "sync",
              });
            } else {
              updateToast(syncToast.id, {
                variant: "sync",
                title: "Workspace synced",
                description: "Your workspace data is up to date.",
              });
            }
          }
        })
        .catch(() => {
          if (userRef.current !== user.id) {
            if (syncToast) {
              dismissToast(syncToast.id);
              if (loginToastFlowRef.current === syncToast.id) {
                loginToastFlowRef.current = null;
              }
            }
            return;
          }
          resolvePendingWorkspaceToasts(
            false,
            "Cloud save failed. Your changes are not confirmed as saved.",
          );
          if (syncToast) {
            const message =
              "Your changes are not confirmed as saved. Retry after checking your connection.";
            if (
              syncToast.isLoginFlow &&
              loginToastFlowRef.current === syncToast.id
            ) {
              completeLoginToast({
                title: "Workspace sync failed",
                message,
                type: "error",
              });
            } else {
              updateToast(syncToast.id, {
                variant: "error",
                title: "Workspace sync failed",
                description: message,
              });
            }
          }
          setWorkspaceSaveError(
            "Cloud save failed. Changes are not confirmed. Retry, or reload to discard unsynced changes and load the latest cloud copy.",
          );
          if (!syncToast) {
            addToast(
              "Cloud save failed. Your changes are not confirmed as saved.",
              "error",
            );
          }
        });
    }, 500);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    user?.id,
    workspaceLoadedForUser,
    privateFinancialDataStatus,
    workspaceData,
    saveRequest,
    addToast,
    notify,
    updateToast,
    dismissToast,
    completeLoginToast,
    resolvePendingWorkspaceToasts,
    queueWorkspaceSave,
  ]);

  useEffect(
    () => () => {
      window.clearTimeout(monthCarouselTimer.current);
      const pointer = calendarRangePointerRef.current;
      if (pointer?.target?.hasPointerCapture?.(pointer.pointerId)) {
        pointer.target.releasePointerCapture(pointer.pointerId);
      }
      calendarRangeControllerRef.current.clear();
    },
    [],
  );

  useEffect(() => {
    const tick = () => {
      const now = new Date();
      setClock(
        new Intl.DateTimeFormat("en-US", {
          timeZone: "Asia/Manila",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: true,
        }).format(now),
      );
      setManilaNow(getManilaDateTime(now));
    };
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!activeModal) return undefined;
    document.body.style.overflow = "hidden";
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setActiveModal(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [activeModal]);

  useEffect(() => {
    if (activeModal !== "payslipModal") {
      setSelectedPayslipPeriodEndDate(null);
    }
  }, [activeModal]);

  const clearCalendarRange = () => {
    const pointer = calendarRangePointerRef.current;
    if (pointer?.target?.hasPointerCapture?.(pointer.pointerId)) {
      pointer.target.releasePointerCapture(pointer.pointerId);
    }
    calendarRangePointerRef.current = null;
    calendarRangeControllerRef.current.clear();
    calendarRangePreviewRef.current = null;
    setCalendarRangePreview(null);
    setCalendarRangeAnchor(null);
    setCalendarRangeMode(false);
    setSelectedCalendarRange(null);
  };

  useEffect(() => {
    clearCalendarRange();
  }, [monthIndex, user?.id, year]);

  useEffect(() => {
    const cancelRangeOnEscape = (event) => {
      if (
        event.key === "Escape" &&
        (calendarRangeMode ||
          calendarRangeControllerRef.current.getState().pointerActive)
      ) {
        clearCalendarRange();
      }
    };
    window.addEventListener("keydown", cancelRangeOnEscape);
    return () => window.removeEventListener("keydown", cancelRangeOnEscape);
  }, [calendarRangeMode]);

  const commitCalendarRange = (range) => {
    if (!range) return;
    calendarRangePointerRef.current = null;
    calendarRangeControllerRef.current.completeRange();
    calendarRangePreviewRef.current = null;
    setCalendarRangePreview(null);
    setCalendarRangeAnchor(null);
    setCalendarRangeMode(false);
    setSelectedCalendarRange(range);
    setSelectedDay(Number(range.startDate.slice(8, 10)));
    setCustomShiftName("");
    setSelectedShiftTemplate("rest-day");
    setIsCustomShiftActive(false);
  };

  const clearAttendanceDates = async (dates) => {
    const clearableDates = dates.filter((date) =>
      isAttendanceClearable(attendance[date] || defaultAttendance),
    );
    const activeTimeEntryDate = dates.find(
      (date) => activeTimeEntry?.date === date,
    );
    if (activeTimeEntryDate) {
      showToast(
        `Cannot clear attendance while Time In is active on ${activeTimeEntryDate}.`,
        "warning",
      );
      return;
    }
    if (!clearableDates.length) {
      showToast(
        "No shifts, attendance, or leave records were found to clear.",
        "warning",
      );
      return;
    }

    const confirmed = await requestConfirmation({
      title: "Clear shift and attendance?",
      message:
        "This removes the selected shift and attendance records. Completed clock-in/out records are permanently deleted, and cleared leave days are returned to their balances. Saved payslip snapshots are not changed.",
      confirmLabel: "Clear records",
      variant: "danger",
    });
    if (!confirmed) return;

    const ordinaryPunchDates = clearableDates.filter(
      (date) => attendance[date]?.punchSource === "ordinary",
    );
    const punchResults = await Promise.allSettled(
      ordinaryPunchDates.map((date) => clearPunchForShift(date, user?.id)),
    );
    const failedPunchDates = new Set(
      punchResults.flatMap((result, index) =>
        result.status === "rejected" ? [ordinaryPunchDates[index]] : [],
      ),
    );
    const clearedDates = clearableDates.filter(
      (date) => !failedPunchDates.has(date),
    );
    if (clearedDates.length) {
      setAttendance((state) => ({
        ...state,
        ...Object.fromEntries(
          clearedDates.map((date) => [
            date,
            clearShiftAndAttendanceRecord(state[date] || defaultAttendance),
          ]),
        ),
      }));
      const leaveRefunds = clearedDates.reduce((refunds, date) => {
        const leaveCode =
          attendance[date]?.type === "Leave"
            ? attendance[date].leaveCode
            : null;
        if (leaveCode && Object.hasOwn(leaveBalances, leaveCode)) {
          refunds[leaveCode] = (refunds[leaveCode] || 0) + 1;
        }
        return refunds;
      }, {});
      if (Object.keys(leaveRefunds).length) {
        setLeaveBalances((balances) => {
          const updated = { ...balances };
          Object.entries(leaveRefunds).forEach(([code, count]) => {
            updated[code] = (Number(updated[code]) || 0) + count;
          });
          return updated;
        });
      }
      setActiveModal(null);
    }

    if (failedPunchDates.size) {
      showToast(
        `Cleared ${clearedDates.length} day(s). Server attendance could not be deleted for: ${[...failedPunchDates].join(", ")}. Those dates were left unchanged.`,
        "warning",
      );
      return;
    }
    setSelectedCalendarRange(null);
    const skippedCount = dates.length - clearedDates.length;
    showToast(
      `Cleared shifts and attendance on ${clearedDates.length} day(s)${skippedCount ? `; ${skippedCount} had no records to clear` : ""}.`,
      "success",
    );
  };

  const handleCalendarDateClick = (date, event) => {
    const result = calendarRangeControllerRef.current.click(date, {
      shiftKey: event.shiftKey,
    });
    if (result.type === "ignored") return;
    setSelectedDay(Number(date.slice(8, 10)));
    if (result.type === "range") {
      commitCalendarRange(result.range);
      return;
    }
    setSelectedCalendarRange(null);
    setCalendarRangeAnchor(result.anchorDate);
    const preview = result.rangeMode ? normalizeDateRange(date, date) : null;
    calendarRangePreviewRef.current = preview;
    setCalendarRangePreview(preview);
  };

  const handleCalendarRangeModeToggle = () => {
    const nextMode = !calendarRangeMode;
    const state = calendarRangeControllerRef.current.setRangeMode(nextMode);
    setCalendarRangeMode(state.rangeMode);
    setCalendarRangeAnchor(state.anchorDate);
    const preview =
      nextMode && state.anchorDate
        ? normalizeDateRange(state.anchorDate, state.anchorDate)
        : null;
    calendarRangePreviewRef.current = preview;
    setCalendarRangePreview(preview);
    setSelectedCalendarRange(null);
  };

  const handleRangePointerStart = (date, event) => {
    const started = calendarRangeControllerRef.current.beginPointer({
      date,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    });
    if (started) {
      calendarRangePointerRef.current = {
        target: event.currentTarget,
        pointerId: event.pointerId,
      };
    }
    return started;
  };

  const handleRangePointerMove = (_date, event) => {
    const point = document.elementFromPoint(event.clientX, event.clientY);
    const hoveredCell =
      point instanceof Element ? point.closest("[data-calendar-date]") : null;
    const range = calendarRangeControllerRef.current.movePointer({
      date: hoveredCell?.getAttribute("data-calendar-date") || null,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    });
    if (
      range &&
      (range.startDate !== calendarRangePreviewRef.current?.startDate ||
        range.endDate !== calendarRangePreviewRef.current?.endDate)
    ) {
      calendarRangePreviewRef.current = range;
      setCalendarRangePreview(range);
    }
  };

  const handleRangePointerEnd = (event) => {
    const range = calendarRangeControllerRef.current.endPointer(
      event.pointerId,
    );
    if (calendarRangePointerRef.current?.pointerId === event.pointerId) {
      calendarRangePointerRef.current = null;
    }
    if (range) commitCalendarRange(range);
  };

  const handleRangePointerCancel = (event) => {
    const cancelled = calendarRangeControllerRef.current.cancelPointer(
      event.pointerId,
    );
    if (!cancelled) return;
    calendarRangePointerRef.current = null;
    calendarRangePreviewRef.current = null;
    setCalendarRangePreview(null);
  };

  const handleCalendarDayNavigate = (date, offset) => {
    const [currentYear, currentMonth, currentDay] = date.split("-").map(Number);
    const nextDate = new Date(
      Date.UTC(currentYear, currentMonth - 1, currentDay),
    );
    nextDate.setUTCDate(nextDate.getUTCDate() + offset);
    const nextDateKey = nextDate.toISOString().slice(0, 10);
    const [nextYear, nextMonth, nextDay] = nextDateKey.split("-").map(Number);
    if (nextYear !== year || nextMonth - 1 !== monthIndex) {
      changeMonthTo(nextYear, nextMonth - 1);
      setSelectedDay(nextDay);
      window.requestAnimationFrame(() => {
        document
          .querySelector(`[data-calendar-date="${nextDateKey}"]`)
          ?.focus();
      });
      return;
    }
    setSelectedDay(nextDay);
    document.querySelector(`[data-calendar-date="${nextDateKey}"]`)?.focus();
  };

  const changeMonthTo = (nextYear, nextMonthIndex) => {
    clearCalendarRange();
    const baseYear = monthCarouselMotion?.year ?? year;
    const baseMonthIndex = monthCarouselMotion?.monthIndex ?? monthIndex;
    const offset = (nextYear - baseYear) * 12 + nextMonthIndex - baseMonthIndex;
    window.clearTimeout(monthCarouselTimer.current);
    setMonthCarouselMotion(
      offset === 0
        ? null
        : {
            year: baseYear,
            monthIndex: baseMonthIndex,
            offset,
          },
    );
    if (offset !== 0) {
      monthCarouselTimer.current = window.setTimeout(() => {
        setMonthCarouselMotion(null);
      }, 380);
    }
    setMonthIndex(nextMonthIndex);
    setYear(nextYear);
    setSelectedDay(1);
  };

  const changeMonth = (offset) => {
    const next = new Date(year, monthIndex + offset, 1);
    changeMonthTo(next.getFullYear(), next.getMonth());
  };

  const finishMonthCarouselMotion = (event) => {
    if (event.propertyName !== "transform") return;
    window.clearTimeout(monthCarouselTimer.current);
    setMonthCarouselMotion(null);
  };

  const changeYear = (nextYear) => {
    clearCalendarRange();
    window.clearTimeout(monthCarouselTimer.current);
    setMonthCarouselMotion(null);
    setYear(nextYear);
    setSelectedDay(1);
  };

  const resetCalendar = () => {
    clearCalendarRange();
    const today = getManilaDateTime().date;
    window.clearTimeout(monthCarouselTimer.current);
    setMonthCarouselMotion(null);
    setMonthIndex(Number(today.slice(5, 7)) - 1);
    setYear(Number(today.slice(0, 4)));
    setSelectedDay(Number(today.slice(8, 10)));
    showToast("Calendar view reset", "info");
  };

  const addExpense = () => {
    const name = expenseName.trim();
    const amount = Number(expenseAmount);
    const isEditing = editingExpenseId !== null;
    if (!name)
      return showToast(
        "Please provide a valid expense description.",
        "warning",
      );
    if (!getExpenseDate({ date: expenseDate })) {
      return showToast("Please select a valid expense date.", "warning");
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      return showToast(
        "Please enter a valid expense amount greater than 0.",
        "warning",
      );
    }
    if (isEditing) {
      setExpenses((current) =>
        current.map((expense) =>
          String(expense.id) === String(editingExpenseId)
            ? {
                ...expense,
                name,
                category: expenseCategory,
                amount,
                date: expenseDate,
                method: expensePaymentMethod,
                notes: expenseNote.trim(),
              }
            : expense,
        ),
      );
      setEditingExpenseId(null);
    } else {
      setExpenses((current) => [
        {
          id:
            globalThis.crypto?.randomUUID?.() ||
            `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          name,
          category: expenseCategory,
          amount,
          date: expenseDate,
          method: expensePaymentMethod,
          notes: expenseNote.trim(),
          createdAt: new Date().toISOString(),
        },
        ...current,
      ]);
    }
    const [expenseYear, expenseMonth, expenseDay] = expenseDate
      .split("-")
      .map(Number);
    setYear(expenseYear);
    setMonthIndex(expenseMonth - 1);
    setSelectedDay(
      Math.min(
        expenseDay,
        new Date(Date.UTC(expenseYear, expenseMonth, 0)).getUTCDate(),
      ),
    );
    pendingExpenseClearRef.current = true;
    showToast(
      isEditing
        ? "Expense record updated successfully."
        : "Expense record added successfully.",
      "success",
    );
  };

  const prepareExpenseForm = (expense, isEditing) => {
    setEditingExpenseId(isEditing ? String(expense.id) : null);
    setExpenseName(expense.name || "");
    setExpenseAmount(String(expense.amount ?? ""));
    setExpenseDate(getExpenseDate(expense) || getManilaDateTime().date);
    setExpenseCategory(expense.category || "Utilities");
    setExpensePaymentMethod(expense.method || expense.paymentMethod || "GCash");
    setExpenseNote(expense.notes || expense.note || "");
    document
      .getElementById("expenseName")
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const editExpense = (expense) => prepareExpenseForm(expense, true);
  const duplicateExpense = (expense) => prepareExpenseForm(expense, false);
  const cancelExpenseEdit = () => {
    setEditingExpenseId(null);
    setExpenseName("");
    setExpenseAmount("");
    setExpenseNote("");
  };

  const addEmployeeIncentive = ({
    name: incentiveName,
    amount: incentiveAmount,
    date,
  }) => {
    if (privateFinancialDataStatus !== "ready") {
      showToast("Private financial data is not ready yet.", "warning");
      return false;
    }
    const name = incentiveName.trim();
    const amount = Number(incentiveAmount);
    if (!name) {
      showToast("Please provide an incentive description.", "warning");
      return false;
    }
    if (name.length > 80) {
      showToast(
        "Incentive descriptions must be 80 characters or fewer.",
        "warning",
      );
      return false;
    }
    if (!getExpenseDate({ date })) {
      showToast("Please select a valid incentive date.", "warning");
      return false;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      showToast(
        "Please enter a valid incentive amount greater than 0.",
        "warning",
      );
      return false;
    }
    const incentive = {
      id:
        globalThis.crypto?.randomUUID?.() ||
        `incentive-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name,
      amount,
      date,
    };
    setPrivateFinancialSettings((current) => ({
      ...current,
      employeeIncentives: [
        incentive,
        ...(Array.isArray(current.employeeIncentives)
          ? current.employeeIncentives
          : []),
      ],
    }));
    const [incentiveYear, incentiveMonth, incentiveDay] = date
      .split("-")
      .map(Number);
    setYear(incentiveYear);
    setMonthIndex(incentiveMonth - 1);
    setSelectedDay(incentiveDay);
    showToast("Employee incentive added.", "success");
    return true;
  };

  const deleteEmployeeIncentive = (id) => {
    setPrivateFinancialSettings((current) => ({
      ...current,
      employeeIncentives: (Array.isArray(current.employeeIncentives)
        ? current.employeeIncentives
        : []
      ).filter((incentive) => incentive.id !== id),
    }));
    showToast("Employee incentive removed.", "success");
  };

  const deleteExpense = (id) => {
    if (editingExpenseId !== null && String(editingExpenseId) === String(id)) {
      cancelExpenseEdit();
    }
    setExpenses((current) => current.filter((item) => item.id !== id));
    showToast("Expense item removed.", "success");
  };

  const createTravelPlan = (draft) => {
    if (!userRef.current || !workspaceLoadedRef.current) {
      showToast(
        "Wait for your travel data to load before making changes.",
        "warning",
      );
      return false;
    }
    const error = validateTravelPlan(draft);
    if (error) {
      showToast(error, "warning");
      return false;
    }
    const id =
      globalThis.crypto?.randomUUID?.() ||
      `travel-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setTravelPlans((current) => [
      {
        id,
        name: draft.name.trim(),
        destination: draft.destination.trim(),
        startDate: draft.startDate,
        endDate: draft.endDate,
        budget: Number(draft.budget),
        currency: draft.currency,
        notes: draft.notes.trim(),
        completedAt: null,
        expenses: [],
      },
      ...current,
    ]);
    showToast("Travel plan created.", "success");
    return id;
  };

  const updateTravelPlan = (id, draft) => {
    if (!userRef.current || !workspaceLoadedRef.current) {
      showToast(
        "Wait for your travel data to load before making changes.",
        "warning",
      );
      return false;
    }
    const error = validateTravelPlan(draft);
    if (error) {
      showToast(error, "warning");
      return false;
    }
    const existing = travelPlans.find((plan) => plan.id === id);
    if (!existing) {
      showToast("The travel plan could not be found.", "error");
      return false;
    }
    if (getTravelPlanStatus(existing, manilaNow.date) === "Completed") {
      showToast(
        "Completed trips are read-only to preserve their final history.",
        "warning",
      );
      return false;
    }
    if (existing.expenses.length > 0 && existing.currency !== draft.currency) {
      showToast(
        "Currency cannot be changed after trip expenses have been recorded.",
        "warning",
      );
      return false;
    }
    setTravelPlans((current) =>
      current.map((plan) =>
        plan.id === id
          ? {
              ...plan,
              name: draft.name.trim(),
              destination: draft.destination.trim(),
              startDate: draft.startDate,
              endDate: draft.endDate,
              budget: Number(draft.budget),
              currency: draft.currency,
              notes: draft.notes.trim(),
            }
          : plan,
      ),
    );
    showToast("Travel plan updated.", "success");
    return true;
  };

  const completeTravelPlan = (id) => {
    if (!userRef.current || !workspaceLoadedRef.current) {
      showToast(
        "Wait for your travel data to load before making changes.",
        "warning",
      );
      return false;
    }
    const existing = travelPlans.find((plan) => plan.id === id);
    if (!existing) {
      showToast("The travel plan could not be found.", "error");
      return false;
    }
    if (getTravelPlanStatus(existing, manilaNow.date) === "Completed")
      return false;
    setTravelPlans((current) =>
      current.map((plan) =>
        plan.id === id
          ? { ...plan, completedAt: new Date().toISOString() }
          : plan,
      ),
    );
    showToast("Trip completed and saved to travel history.", "success");
    return true;
  };

  const deleteTravelPlan = (id) => {
    if (!userRef.current || !workspaceLoadedRef.current) {
      showToast(
        "Wait for your travel data to load before making changes.",
        "warning",
      );
      return false;
    }
    if (!travelPlans.some((plan) => plan.id === id)) {
      showToast("The travel plan could not be found.", "error");
      return false;
    }
    setTravelPlans((current) => removeTravelPlan(current, id));
    showToast("Travel plan and its expenses removed.", "success");
    return true;
  };

  const addTravelExpense = (tripId, draft) => {
    if (!userRef.current || !workspaceLoadedRef.current) {
      showToast(
        "Wait for your travel data to load before making changes.",
        "warning",
      );
      return false;
    }
    const error = validateTravelExpense(draft);
    if (error) {
      showToast(error, "warning");
      return false;
    }
    const trip = travelPlans.find((plan) => plan.id === tripId);
    if (!trip) {
      showToast("The travel plan could not be found.", "error");
      return false;
    }
    if (getTravelPlanStatus(trip, manilaNow.date) === "Completed") {
      showToast(
        "Completed trips are read-only to preserve their final history.",
        "warning",
      );
      return false;
    }
    const expense = {
      id:
        globalThis.crypto?.randomUUID?.() ||
        `travel-expense-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name: draft.name.trim(),
      category: draft.category.trim(),
      date: draft.date,
      amount: Number(draft.amount),
      paidBy: draft.paidBy.trim(),
      forPeople: draft.forPeople,
      splitEqually: draft.splitEqually === true,
      method: draft.method,
      notes: draft.notes.trim(),
    };
    setTravelPlans((current) => appendTravelExpense(current, tripId, expense));
    showToast("Travel expense added.", "success");
    return true;
  };

  const updateTravelExpense = (tripId, expenseId, draft) => {
    if (!userRef.current || !workspaceLoadedRef.current) {
      showToast(
        "Wait for your travel data to load before making changes.",
        "warning",
      );
      return false;
    }
    const error = validateTravelExpense(draft);
    if (error) {
      showToast(error, "warning");
      return false;
    }
    const trip = travelPlans.find((plan) => plan.id === tripId);
    if (!trip) {
      showToast("The travel plan could not be found.", "error");
      return false;
    }
    if (getTravelPlanStatus(trip, manilaNow.date) === "Completed") {
      showToast(
        "Completed trips are read-only to preserve their final history.",
        "warning",
      );
      return false;
    }
    if (!trip.expenses.some((expense) => expense.id === expenseId)) {
      showToast("The travel expense could not be found.", "error");
      return false;
    }
    const updatedExpense = {
      name: draft.name.trim(),
      category: draft.category.trim(),
      date: draft.date,
      amount: Number(draft.amount),
      paidBy: draft.paidBy.trim(),
      forPeople: draft.forPeople,
      splitEqually: draft.splitEqually === true,
      method: draft.method,
      notes: draft.notes.trim(),
    };
    setTravelPlans((current) =>
      replaceTravelExpense(current, tripId, expenseId, updatedExpense),
    );
    showToast("Travel expense updated.", "success");
    return true;
  };

  const deleteTravelExpense = (tripId, expenseId) => {
    if (!userRef.current || !workspaceLoadedRef.current) {
      showToast(
        "Wait for your travel data to load before making changes.",
        "warning",
      );
      return false;
    }
    const trip = travelPlans.find((plan) => plan.id === tripId);
    if (!trip || getTravelPlanStatus(trip, manilaNow.date) === "Completed") {
      showToast(
        "The travel expense cannot be changed for this trip.",
        "warning",
      );
      return false;
    }
    if (!trip.expenses.some((expense) => expense.id === expenseId)) {
      showToast("The travel expense could not be found.", "error");
      return false;
    }
    setTravelPlans((current) =>
      removeTravelExpense(current, tripId, expenseId),
    );
    showToast("Travel expense removed.", "success");
    return true;
  };

  const savePayslipToHistory = async () => {
    if (privateFinancialDataStatus !== "ready" || !user?.id) {
      showToast(
        "Private financial data is not ready to save a payslip snapshot.",
        "warning",
      );
      return false;
    }

    let nextHistory;
    try {
      const settings = getPayrollSettingsAtDate(selectedPayslipPeriod.endDate);
      const deductionSettings = getPayrollDeductionSettingsDefaults(settings);
      const snapshot = createPayslipSnapshot({
        employeeId: user.id,
        employeeName:
          typeof user.name === "string" && user.name.trim()
            ? user.name
            : "Employee",
        period: selectedPayslipPeriod,
        summary: selectedPayslipSummary,
        earningsBreakdown: selectedPayslipBreakdown,
        deductions: selectedPayslipDeductions,
        netPay: selectedPayslipNetPay,
        settings: {
          dailyWage: settings.dailyWage,
          dailyAllowance: settings.dailyAllowance,
          overtimeMultiplier: settings.overtimeMultiplier,
          nightDifferential: settings.nightDifferential,
          payrollDeductions: deductionSettings,
        },
      });
      nextHistory = appendPayslipSnapshot(
        historicalPayslipsRef.current,
        snapshot,
      );
    } catch {
      showToast("Payslip history could not be updated.", "warning");
      return false;
    }

    window.clearTimeout(privateFinancialDataSyncTimerRef.current);
    privateFinancialDataSyncTimerRef.current = null;
    setPayslipHistorySaving(true);
    setPrivateFinancialDataSyncing(true);
    const saveToast = notify({
      variant: "loading",
      title: "Saving payslip...",
      description: "Saving the snapshot to your private data.",
      persistent: true,
    });
    try {
      await persistPrivateFinancialData(
        createPrivateFinancialPayload(nextHistory),
      );
      historicalPayslipsRef.current = nextHistory;
      setHistoricalPayslips(nextHistory);
      privateFinancialDataSkipNextSyncRef.current = true;
      updateToast(saveToast.id, {
        variant: "success",
        title: "Payslip saved",
        description: "The snapshot was saved to your history.",
        actionLabel: "View payslip history",
        onAction: () => {
          setActiveModal(null);
          setActiveHistoricalPayslip(null);
          setPage(1);
          setPayslipHistoryNavigationRequest((request) => request + 1);
        },
      });
      return true;
    } catch (error) {
      const conflict = error?.code === "REVISION_CONFLICT";
      const message = conflict
        ? "Private financial data changed on another device. Reload before saving this payslip."
        : "Payslip history could not be saved. No success was recorded.";
      setPrivateFinancialDataError(message);
      updateToast(saveToast.id, {
        variant: "error",
        title: "Payslip not saved",
        description: conflict
          ? "Private data changed on another device. Reload and retry."
          : "The server could not confirm the save. Please retry.",
      });
      return false;
    } finally {
      setPrivateFinancialDataSyncing(false);
      setPayslipHistorySaving(false);
    }
  };

  const viewHistoricalPayslip = (snapshot) => {
    setActiveHistoricalPayslip(snapshot);
    setActiveModal("payslipModal");
  };

  const viewCurrentPayslip = useCallback(() => {
    setActiveHistoricalPayslip(null);
    setActiveModal("payslipModal");
  }, []);

  const undoDeleteHistoricalPayslip = async (snapshot, toastId) => {
    const stopUndo = (variant, title, description) => {
      updateToast(toastId, {
        variant,
        title,
        description,
        actionLabel: "",
        onAction: null,
      });
      return false;
    };

    if (payslipHistorySaving) {
      return stopUndo(
        "warning",
        "Payslip not restored",
        "Finish the current payslip update before undoing this deletion.",
      );
    }
    if (privateFinancialDataStatus !== "ready" || !user?.id) {
      return stopUndo(
        "error",
        "Payslip not restored",
        "Private payslip history is unavailable. Reload it before restoring this snapshot.",
      );
    }

    let restoredHistory;
    try {
      restoredHistory = appendPayslipSnapshot(
        historicalPayslipsRef.current,
        snapshot,
      );
    } catch {
      return stopUndo(
        "error",
        "Payslip not restored",
        "This payslip could not be added back to your history.",
      );
    }

    window.clearTimeout(privateFinancialDataSyncTimerRef.current);
    privateFinancialDataSyncTimerRef.current = null;
    setPayslipHistorySaving(true);
    setPrivateFinancialDataSyncing(true);
    updateToast(toastId, {
      variant: "loading",
      title: "Restoring payslip...",
      description: `Saving ${formatPayrollPeriod(snapshot.period)} back to your private history.`,
      persistent: true,
      actionLabel: "",
      onAction: null,
    });
    try {
      await persistPrivateFinancialData(
        createPrivateFinancialPayload(restoredHistory),
      );
      historicalPayslipsRef.current = restoredHistory;
      setHistoricalPayslips(restoredHistory);
      privateFinancialDataSkipNextSyncRef.current = true;
      updateToast(toastId, {
        variant: "success",
        title: "Payslip restored",
        description: "The saved snapshot is back in your payslip history.",
        actionLabel: "",
        onAction: null,
      });
      return false;
    } catch (error) {
      const conflict = error?.code === "REVISION_CONFLICT";
      const message = conflict
        ? "Private financial data changed on another device. Reload before restoring this payslip."
        : "The saved payslip could not be restored. Please retry.";
      setPrivateFinancialDataError(message);
      return stopUndo(
        "error",
        "Payslip not restored",
        conflict
          ? "Private data changed on another device. Reload and retry."
          : "The server could not confirm the restore.",
      );
    } finally {
      setPrivateFinancialDataSyncing(false);
      setPayslipHistorySaving(false);
    }
  };

  const deleteHistoricalPayslip = async (snapshot) => {
    if (payslipHistorySaving) return false;
    if (privateFinancialDataStatus !== "ready" || !user?.id) {
      showToast(
        "Private financial data is not ready to delete a saved payslip.",
        "warning",
      );
      return false;
    }

    let nextHistory;
    try {
      nextHistory = removePayslipSnapshot(
        historicalPayslipsRef.current,
        snapshot.id,
      );
    } catch {
      showToast("The saved payslip could not be deleted.", "error");
      return false;
    }

    window.clearTimeout(privateFinancialDataSyncTimerRef.current);
    privateFinancialDataSyncTimerRef.current = null;
    setPayslipHistorySaving(true);
    setPrivateFinancialDataSyncing(true);
    const deleteToast = notify({
      variant: "loading",
      title: `Deleting payslip for ${formatPayrollPeriod(snapshot.period)}...`,
      description: "Keeping a temporary recovery copy before removing it from your history.",
      persistent: true,
    });
    try {
      await persistPrivateFinancialData(
        createPrivateFinancialPayload(nextHistory),
      );
      historicalPayslipsRef.current = nextHistory;
      setHistoricalPayslips(nextHistory);
      if (activeHistoricalPayslip?.id === snapshot.id) {
        setActiveHistoricalPayslip(null);
      }
      privateFinancialDataSkipNextSyncRef.current = true;
      updateToast(deleteToast.id, {
        variant: "success",
        title: "Payslip deleted",
        description: `${formatPayrollPeriod(snapshot.period)} was removed from your payslip history. Undo is available for 30 seconds.`,
        actionLabel: "Undo",
        persistent: false,
        autoDismiss: true,
        duration: 30_000,
        onAction: () =>
          undoDeleteHistoricalPayslip(snapshot, deleteToast.id),
      });
      return true;
    } catch (error) {
      const conflict = error?.code === "REVISION_CONFLICT";
      const message = conflict
        ? "Private financial data changed on another device. Reload before deleting this payslip."
        : "Saved payslip could not be deleted. No deletion was recorded.";
      setPrivateFinancialDataError(message);
      updateToast(deleteToast.id, {
        variant: "error",
        title: "Payslip not deleted",
        description: conflict
          ? "Private data changed on another device. Reload and retry."
          : "The server could not confirm the deletion. Please retry.",
      });
      return false;
    } finally {
      setPrivateFinancialDataSyncing(false);
      setPayslipHistorySaving(false);
    }
  };

  const flushWorkspace = async ({ notifyError = true } = {}) => {
    if (!user?.id || !workspaceLoadedRef.current) return true;
    if (privateFinancialDataNeedsInitialSaveRef.current) {
      setWorkspaceSaveError(
        "Workspace changes will not be saved until legacy private financial data has been preserved.",
      );
      return false;
    }
    const operation = queueWorkspaceSave(user.id, workspaceData);
    try {
      await operation;
      setWorkspaceSaveError("");
      if (pendingExpenseClearRef.current) {
        pendingExpenseClearRef.current = false;
        setExpenseName("");
        setExpenseAmount("");
        setExpenseNote("");
      }
      resolvePendingWorkspaceToasts(true);
      return true;
    } catch {
      resolvePendingWorkspaceToasts(
        false,
        "Cloud save failed. Your changes are not confirmed as saved.",
      );
      setWorkspaceSaveError(
        "Cloud save failed. Changes are not confirmed. Retry, or reload to discard unsynced changes and load the latest cloud copy.",
      );
      if (notifyError) {
        addToast(
          "Cloud save failed. Your changes are not confirmed as saved.",
          "error",
        );
      }
      return false;
    }
  };

  const flushPrivateFinancialData = async ({ notifyError = true } = {}) => {
    if (privateFinancialDataStatus !== "ready") return true;
    window.clearTimeout(privateFinancialDataSyncTimerRef.current);
    privateFinancialDataSyncTimerRef.current = null;
    setPrivateFinancialDataSyncing(true);
    try {
      await persistPrivateFinancialData(createPrivateFinancialPayload());
      setPrivateFinancialDataSyncing(false);
      return true;
    } catch (error) {
      setPrivateFinancialDataSyncing(false);
      const message =
        error?.code === "REVISION_CONFLICT"
          ? "Private financial data changed on another device. Reload before signing out."
          : "Private financial data could not be saved. Stay signed in and retry before signing out.";
      setPrivateFinancialDataError(message);
      if (notifyError) addToast(message, "error");
      return false;
    }
  };

  const exportWorkspace = async () => {
    if (privateFinancialDataStatus !== "ready") {
      addToast(
        "Private financial data must finish loading or migration before a complete export is available.",
        "warning",
      );
      return;
    }
    if (!(await flushPrivateFinancialData())) return;
    if (!(await flushWorkspace())) return;
    const exportData = {
      exportedAt: new Date().toISOString(),
      workspace: workspaceData,
      privateFinancialData: createPrivateFinancialPayload(),
      deviceOnlyFinancialData: {
        dailyWage,
        dailyAllowance,
        overtimeMultiplier,
        nightDifferential,
        attendance: Object.fromEntries(
          Object.entries(attendance).map(([date, record]) => [
            date,
            mergeLocalPrivateAttendanceRecord({}, record),
          ]),
        ),
      },
    };
    const objectUrl = URL.createObjectURL(
      new Blob([JSON.stringify(exportData, null, 2)], {
        type: "application/json",
      }),
    );
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = `timecloud-export-${manilaNow.date}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
    addToast("Workspace export downloaded. Keep this file private.", "info");
  };

  const deleteAccount = async () => {
    if (accountDeletionLoading) return;
    const confirmed = await requestConfirmation({
      title: "Permanently delete your account?",
      message:
        "This deletes your account and all TimeCloud app data, including your workspace, attendance, and private financial data. Unsaved changes will be discarded. This cannot be undone. Operational logs and backups may be retained under the provider's retention policies.",
      confirmLabel: "Delete account",
      variant: "danger",
    });
    if (!confirmed) return;

    const password = window.prompt(
      "Enter your current password to permanently delete this account.",
    );
    if (password === null || password.length === 0) return;

    setAccountDeletionLoading(true);
    const deletionToast = notify({
      variant: "loading",
      title: "Deleting account...",
      description: "Waiting for the account service to confirm deletion.",
      persistent: true,
    });
    try {
      const { error } = await authClient.deleteUser({ password });
      if (error) {
        updateToast(deletionToast.id, {
          variant: "error",
          title: "Account deletion not confirmed",
          description:
            "The account service could not confirm deletion. Check your account status before retrying.",
        });
        return;
      }

      discardPendingWorkspaceToasts();
      await refetchAuthSession();
      setWorkspaceLoadedForUser(null);
      setActiveModal(null);
      privateFinancialDataRevisionRef.current = 0;
      historicalPayslipsRef.current = [];
      setHistoricalPayslips([]);
      setLegacySalaryVault(null);
      setPrivateFinancialDataStatus("loading");
      setPrivateFinancialDataError("");
      updateToast(deletionToast.id, {
        variant: "success",
        title: "Account deleted",
        description: "Your account deletion was confirmed.",
      });
    } catch (error) {
      console.error("Account deletion request failed:", error);
      updateToast(deletionToast.id, {
        variant: "error",
        title: "Account deletion not confirmed",
        description:
          "Check your account status before retrying or contacting support.",
      });
    } finally {
      setAccountDeletionLoading(false);
    }
  };

  const buildShiftTemplateDraft = () => {
    const name = customShiftName.trim();
    if (!name) {
      showToast("Enter a shift name before saving the template.", "warning");
      return null;
    }

    const startTime = normalizeShiftTime(customShiftStart, shiftTimeFormat);
    const endTime = normalizeShiftTime(customShiftEnd, shiftTimeFormat);
    if (startTime === null || endTime === null) {
      showToast(
        shiftTimeFormat === "24h"
          ? "Enter valid custom shift times in 24-hour format, such as 22:00."
          : "Enter valid custom shift times in 12-hour format, such as 10:00 PM.",
        "warning",
      );
      return null;
    }

    const breakDurationMinutes = Number(customBreakDuration);
    const scheduledMinutes = getShiftDurationMinutes(startTime, endTime);
    const expectedPaidMinutes = getExpectedPaidMinutes({
      startTime,
      endTime,
      breakDurationMinutes,
      breakType: customBreakType,
    });
    if (
      customBreakDuration.trim() === "" ||
      !Number.isInteger(breakDurationMinutes) ||
      breakDurationMinutes < 0 ||
      scheduledMinutes === null ||
      breakDurationMinutes > scheduledMinutes ||
      !["paid", "unpaid"].includes(customBreakType) ||
      expectedPaidMinutes === null ||
      expectedPaidMinutes <= 0
    ) {
      showToast(
        "Enter valid shift times, a break duration within the shift, and a paid or unpaid break type.",
        "warning",
      );
      return null;
    }

    const editingTemplate = shiftTemplates.find(
      (template) => template.id === editingShiftTemplateId,
    );
    let iconColor =
      editingTemplate?.icon === selectedIcon
        ? editingTemplate.iconColor
        : "text-teal-600";
    if (selectedIcon.includes("sun") && !selectedIcon.includes("cloud"))
      iconColor = "text-amber-500";
    else if (selectedIcon.includes("moon")) iconColor = "text-indigo-600";
    else if (selectedIcon.includes("cloud-sun")) iconColor = "text-orange-500";
    else if (selectedIcon.includes("shield")) iconColor = "text-rose-600";
    else if (selectedIcon.includes("bolt")) iconColor = "text-amber-500";
    else if (selectedIcon.includes("clock")) iconColor = "text-slate-600";

    const range = `${formatTime(startTime, shiftTimeFormat)} - ${formatTime(endTime, shiftTimeFormat)}`;
    const id = editingTemplate?.id || `custom-${crypto.randomUUID()}`;
    return {
      isNew: !editingTemplate,
      template: {
        ...editingTemplate,
        id,
        name,
        label: name,
        range,
        assigned: range,
        startTime,
        endTime,
        breakDurationMinutes,
        breakType: customBreakType,
        expectedPaidMinutes,
        icon: selectedIcon,
        iconColor,
      },
    };
  };

  const saveShiftTemplateDraft = (template) => {
    setShiftTemplates((current) => {
      const exists = current.some((item) => item.id === template.id);
      return exists
        ? current.map((item) => (item.id === template.id ? template : item))
        : [...current, template];
    });
    setSelectedShiftTemplate(template.id);
    setEditingShiftTemplateId(template.id);
  };

  const setDefaultShiftTemplate = (templateId) => {
    const template = shiftTemplates.find((item) => item.id === templateId);
    if (!template) return;
    setShiftTemplates((current) =>
      normalizeShiftTemplateDefaults(
        current.map((item) => ({
          ...item,
          isDefault: item.id === templateId,
        })),
      ),
    );
    showToast(
      `"${template.label || template.name}" is now the default shift preset.`,
      "success",
    );
  };

  const deleteShiftTemplate = (templateId) => {
    const template = shiftTemplates.find((item) => item.id === templateId);
    if (!template || template.protected) return;
    const nextTemplates = normalizeShiftTemplateDefaults(
      shiftTemplates.filter((item) => item.id !== templateId),
    );
    setShiftTemplates(nextTemplates);
    if (selectedShiftTemplate === templateId) {
      setSelectedShiftTemplate(getDefaultShiftTemplateId(nextTemplates));
      setIsCustomShiftActive(false);
      setEditingShiftTemplateId(null);
    }
    showToast(`"${template.label || template.name}" template deleted.`, "success");
  };

  const createShiftTemplateFromSettings = ({
    name,
    startTime: rawStartTime,
    endTime: rawEndTime,
    breakDurationMinutes,
  }) => {
    const startTime = normalizeShiftTime(rawStartTime, "24h");
    const endTime = normalizeShiftTime(rawEndTime, "24h");
    const templateDetails = {
      startTime,
      endTime,
      breakDurationMinutes,
      breakType: "unpaid",
    };
    const expectedPaidMinutes = getExpectedPaidMinutes(templateDetails);
    if (
      !name.trim() ||
      expectedPaidMinutes === null ||
      expectedPaidMinutes <= 0
    ) {
      showToast(
        "Enter a shift name, valid start and end times, and a break within the shift.",
        "warning",
      );
      return false;
    }

    const range = `${formatTime(startTime, shiftTimeFormat)} - ${formatTime(endTime, shiftTimeFormat)}`;
    const template = {
      ...templateDetails,
      id: `custom-${crypto.randomUUID()}`,
      name: name.trim(),
      label: name.trim(),
      range,
      assigned: range,
      expectedPaidMinutes,
      icon: "fa-clock",
      iconColor: "text-slate-600",
      isDefault: false,
    };
    setShiftTemplates((current) =>
      normalizeShiftTemplateDefaults([...current, template]),
    );
    showToast(`"${template.label}" preset added.`, "success");
    return true;
  };

  const handleClick = (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target instanceof HTMLElement && target.id.endsWith("Modal")) {
      setActiveModal(null);
      return;
    }
    const actionElement = target.closest("[data-action]");
    if (!actionElement) return;
    const action = actionElement.dataset.action.trim();
    if (action.startsWith("openModal(")) setActiveModal(actionArgument(action));
    else if (action.startsWith("closeModal(")) setActiveModal(null);
    else if (action.startsWith("showToast(")) {
      const match = action.match(
        /showToast\(\s*['"]([\s\S]*?)['"]\s*(?:,\s*['"]([^'"]+)['"])?/,
      );
      if (match) showToast(match[1], match[2] || "success");
    } else if (action.startsWith("slidePage("))
      setPage(Number(action.match(/\d+/)?.[0] || 0));
    else if (action === "exportWorkspace()") exportWorkspace();
    else if (action.startsWith("changeMonth("))
      changeMonth(Number(action.match(/-?\d+/)?.[0] || 0));
    else if (action === "resetCalendar()") resetCalendar();
    else if (action === "openManualEntryModal()") {
      setManualEntryInitialType("Present");
      setActiveModal("manualEntryModal");
    } else if (action === "openMarkAbsentModal()") {
      setManualEntryInitialType("Absent");
      setActiveModal("manualEntryModal");
    } else if (action === "markSelectedDateAbsent()") {
      markSelectedDateAbsent();
    } else if (action.startsWith("grantSelectedDateLeave(")) {
      const startDate = selectedCalendarRange?.startDate || selectedDate;
      const endDate = selectedCalendarRange?.endDate || selectedDate;
      grantLeaveForDateRange(actionArgument(action), startDate, endDate);
    } else if (action === "clearSelectedShift()") {
      const dates = selectedCalendarRange
        ? getInclusiveDateKeys(
            selectedCalendarRange.startDate,
            selectedCalendarRange.endDate,
          )
        : [selectedDate];
      void clearAttendanceDates(dates);
    } else if (action === "openAssignShiftModal()") {
      setCustomShiftName("");
      setSelectedShiftTemplate(getDefaultShiftTemplateId(shiftTemplates));
      setIsCustomShiftActive(false);
      setEditingShiftTemplateId(null);
      setCustomBreakDuration("0");
      setCustomBreakType("paid");
      setActiveModal("assignShiftModal");
    } else if (action === "openNewShiftTemplate()") {
      setCustomShiftName("");
      setCustomShiftStart(
        shiftTimeFormat === "24h" ? "22:00" : "10:00 PM",
      );
      setCustomShiftEnd(shiftTimeFormat === "24h" ? "06:00" : "06:00 AM");
      setCustomBreakDuration("0");
      setCustomBreakType("paid");
      setSelectedIcon("fa-moon");
      setEditingShiftTemplateId(null);
      setIsCustomShiftActive(true);
    } else if (action === "closeShiftTemplateBuilder()") {
      setIsCustomShiftActive(false);
      setEditingShiftTemplateId(null);
    } else if (action === "addExpense()") addExpense();
    else if (action.startsWith("switchSettingsTab("))
      setActiveSettingsTab(actionArgument(action));
    else if (action.startsWith("selectShiftIcon(")) {
      setSelectedIcon(
        actionArgument(action)
          .replace(/\bfa-solid\b/g, "")
          .trim(),
      );
    } else if (action.startsWith("selectShiftCard(")) {
      setSelectedShiftTemplate(actionArgument(action));
      setCustomShiftName("");
      setIsCustomShiftActive(false);
      setEditingShiftTemplateId(null);
    } else if (action.startsWith("editShiftTemplate(")) {
      const id = actionArgument(action);
      const template = shiftTemplates.find((item) => item.id === id);
      if (!template || !template.startTime || !template.endTime) return;
      setSelectedShiftTemplate(id);
      setCustomShiftName(template.label || template.name || "");
      setCustomShiftStart(formatTime(template.startTime, shiftTimeFormat));
      setCustomShiftEnd(formatTime(template.endTime, shiftTimeFormat));
      setCustomBreakDuration(
        template.breakDurationMinutes === null ||
          template.breakDurationMinutes === undefined
          ? ""
          : String(template.breakDurationMinutes),
      );
      setCustomBreakType(template.breakType || "");
      setSelectedIcon(template.icon || "fa-moon");
      setEditingShiftTemplateId(id);
      setIsCustomShiftActive(true);
    } else if (action.startsWith("deleteShiftTemplate(")) {
      deleteShiftTemplate(actionArgument(action));
    } else if (action.startsWith("handleSaveCustomShift(")) {
      event.preventDefault();
      const draft = buildShiftTemplateDraft();
      if (!draft) return;
      saveShiftTemplateDraft(draft.template);
      showToast(
        draft.isNew
          ? `Custom shift "${draft.template.name}" saved to options.`
          : `Shift "${draft.template.name}" updated. Existing assignments are unchanged.`,
        "success",
      );
    } else if (action === "handleSaveAndAssignShiftTemplate(event)") {
      event.preventDefault();
      const form = actionElement.closest("form");
      const data = form ? new FormData(form) : null;
      const startValue = String(data?.get("assignStartDate") || "");
      const endValue = String(data?.get("assignEndDate") || "");
      if (!startValue || !endValue || startValue > endValue) {
        showToast("Choose a valid start and end date range.", "warning");
        return;
      }
      const dateKeys = getInclusiveDateKeys(startValue, endValue);
      if (!dateKeys.length) {
        showToast("Choose a valid start and end date range.", "warning");
        return;
      }
      const draft = buildShiftTemplateDraft();
      if (!draft) return;
      const nextTemplates = [
        ...shiftTemplates.filter((item) => item.id !== draft.template.id),
        draft.template,
      ];
      saveShiftTemplateDraft(draft.template);
      setAttendance((state) => ({
        ...state,
        ...createShiftAssignmentUpdates(
          state,
          dateKeys,
          draft.template,
          dailyWage,
          nextTemplates,
        ),
      }));
      setActiveModal(null);
      setSelectedCalendarRange(null);
      showToast(
        `Shift "${draft.template.name}" assigned to ${dateKeys.length} day(s).`,
        "success",
      );
    }
  };

  const handleTimeClockClick = async () => {
    if (attendancePunchError) {
      showToast(
        "Cloud attendance records could not be loaded. Retry after restoring the connection before recording a punch.",
        "error",
      );
      return;
    }

    if (activeTimeEntry) {
      const { date, time: timeIn } = activeTimeEntry;
      const activeRecord = attendance[date] || defaultAttendance;
      const activeShiftWindow = getShiftWindow(activeRecord, date);
      const nowAt = getCurrentManilaMinutes(manilaNow);
      const availability = getAttendancePunchAvailability({
        record: activeRecord,
        shiftWindow: activeShiftWindow,
        date,
        currentDate: manilaNow.date,
        currentMinutes: nowAt,
        activeTimeEntryDate: activeTimeEntry.date,
        earlyPunchWindowMinutes,
        hasAttendanceRecord: hasValidAttendanceRecord(activeRecord),
      });
      if (!availability.canTimeOut) {
        showToast(
          "Time Out is available after Time In and until the assigned shift ends. Select the scheduled date or today for an overnight shift.",
          "warning",
        );
        return;
      }
      const punchToast = notify({
        variant: "loading",
        title: "Saving Time Out...",
        description: "Waiting for attendance confirmation.",
        persistent: true,
      });
      try {
        const punch = await clockOutForShift(date, user?.id);
        const timeOut = getManilaTime(new Date(punch.timeAt));
        const recordedTimeIn = punch.record.workStartTime || timeIn;
        const inValue = formatTime(recordedTimeIn);
        const outValue = formatTime(timeOut);
        const completedRecord = applyAttendanceTiming(
          mergeLocalPrivateAttendanceRecord(
            {
              ...punch.record,
              assigned: punch.record.hasAssignedShift
                ? punch.record.assigned
                : `${inValue} - ${outValue}`,
              in: inValue,
              out: outValue,
              workStartTime: recordedTimeIn,
              workEndTime: timeOut,
              clockedIn: false,
              dots: [{ title: "Present", color: "bg-emerald-500" }],
              badges: [
                { text: "Present", color: "bg-emerald-100 text-emerald-800" },
              ],
            },
            activeRecord,
          ),
          recordedTimeIn,
          timeOut,
          lateGracePeriodMinutes,
        );
        setAttendance((state) => ({ ...state, [date]: completedRecord }));
        setActiveTimeEntry(null);
        updateToast(punchToast.id, {
          variant: "success",
          title: "Time Out saved",
          description: "Your attendance record was confirmed.",
        });
      } catch (error) {
        if (error?.code === "ACTIVE_PUNCH_REQUIRED") {
          updateToast(punchToast.id, {
            variant: "warning",
            title: "Time Out not recorded",
            description:
              "An active cloud-recorded Time In is required and can only be recorded once.",
          });
        } else if (
          error?.code === "INVALID_SCHEDULE" ||
          error?.code === "PUNCH_WINDOW_CLOSED"
        ) {
          updateToast(punchToast.id, {
            variant: "error",
            title: "Time Out not recorded",
            description:
              "The schedule or clock-out window is invalid. Use Manual Entry to correct a missed punch.",
          });
        } else {
          console.error("Time Out cloud save failed:", error);
          updateToast(punchToast.id, {
            variant: "error",
            title: "Time Out could not be saved",
            description:
              "The server did not confirm this clock-out. Verify the attendance entry before retrying.",
          });
        }
        return;
      }
      return;
    }

    const currentRecord = attendance[selectedDate] || defaultAttendance;
    const currentShiftWindow = getShiftWindow(currentRecord, selectedDate);
    const nowAt = getCurrentManilaMinutes(manilaNow);
    const availability = getAttendancePunchAvailability({
      record: currentRecord,
      shiftWindow: currentShiftWindow,
      date: selectedDate,
      currentDate: manilaNow.date,
      currentMinutes: nowAt,
      activeTimeEntryDate: activeTimeEntry?.date,
      earlyPunchWindowMinutes,
      hasAttendanceRecord: hasValidAttendanceRecord(currentRecord),
    });
    if (!availability.canTimeIn) {
      showToast(
        `Time In is available only on the scheduled date, up to ${earlyPunchWindowMinutes} minutes before shift start and before shift end.`,
        "warning",
      );
      return;
    }
    if (
      currentRecord.hasAssignedShift !== true &&
      !(currentRecord.shiftStartTime && currentRecord.shiftEndTime)
    ) {
      showToast("Assign a shift to this date before clocking in.", "warning");
      return;
    }
    if (
      ["Leave", "Absent", "Rest Day", "Company Break"].includes(
        currentRecord.type,
      )
    ) {
      showToast(
        `Cannot clock in on a ${currentRecord.type.toLowerCase()} record.`,
        "warning",
      );
      return;
    }
    if (
      currentRecord.clockedIn ||
      (currentRecord.in && currentRecord.in !== "—") ||
      (currentRecord.out && currentRecord.out !== "—")
    ) {
      showToast(
        "A time record already exists for this date. Use Manual Entry to correct it.",
        "warning",
      );
      return;
    }

    const targetDate = selectedDate;
    const hasScheduledShift =
      currentRecord.hasAssignedShift === true ||
      Boolean(currentRecord.shiftStartTime && currentRecord.shiftEndTime);
    const punchToast = notify({
      variant: "loading",
      title: "Saving Time In...",
      description: "Preparing and confirming your attendance record.",
      persistent: true,
    });
    try {
      if (!(await flushWorkspace({ notifyError: false }))) {
        updateToast(punchToast.id, {
          variant: "error",
          title: "Time In not recorded",
          description:
            "Workspace changes could not be saved. Check your connection and retry.",
        });
        return;
      }
      const punch = await clockInForShift(targetDate, user?.id);
      const time = punch.record.workStartTime;
      const inValue = formatTime(time);
      const clockedInRecord = applyAttendanceTiming(
        mergeLocalPrivateAttendanceRecord(
          {
            ...punch.record,
            assigned: hasScheduledShift
              ? currentRecord.assigned
              : `${inValue} - Tracking`,
          },
          currentRecord,
        ),
        time,
        "",
        lateGracePeriodMinutes,
      );
      setAttendance((state) => ({ ...state, [targetDate]: clockedInRecord }));
      setActiveTimeEntry({ date: targetDate, time });
      updateToast(punchToast.id, {
        variant: "success",
        title: "Time In saved",
        description: "Your attendance record was confirmed.",
      });
    } catch (error) {
      if (error?.code === "PUNCH_ALREADY_EXISTS") {
        updateToast(punchToast.id, {
          variant: "warning",
          title: "Time In already recorded",
          description:
            "A record already exists for this shift. Refresh to see the latest attendance.",
        });
      } else {
        updateToast(punchToast.id, {
          variant: "error",
          title: "Time In could not be saved",
          description:
            "The server did not confirm this clock-in. Verify attendance before submitting again.",
        });
      }
    }
  };

  const handleChange = (event) => {
    const { id, value } = event.target;
    if (id === "customShiftName") setCustomShiftName(value);
    else if (id === "customShiftStart") setCustomShiftStart(value);
    else if (id === "customShiftEnd") setCustomShiftEnd(value);
    else if (id === "customBreakDuration") setCustomBreakDuration(value);
    else if (id === "customBreakType") setCustomBreakType(value);
  };

  const createAbsentAttendanceRecord = (assignedRecord) => {
    const timingIndicators = getTimingIndicators({
      late: false,
      lateMinutes: 0,
      undertime: false,
      undertimeMinutes: 0,
    });
    const hasAssignedShift =
      assignedRecord.hasAssignedShift === true ||
      Boolean(assignedRecord.shiftStartTime && assignedRecord.shiftEndTime);

    return applyAttendanceTiming(
      {
        ...assignedRecord,
        type: "Absent",
        punchSource: "manual",
        assignedShiftName: getAssignedShiftName(assignedRecord, shiftTemplates),
        shift: "Absent",
        wageRate: "0%",
        base: "P0.00",
        ot: "P0.00",
        penalty: `-${formatPayAmount(getAmount(assignedRecord.base))} (Absence)`,
        est: "P0.00 PHP",
        assigned: "— - —",
        in: "—",
        out: "—",
        hasAssignedShift,
        clockedIn: false,
        workStartTime: "",
        workEndTime: "",
        manualTimeInAt: null,
        manualTimeOutAt: null,
        timeZone: "Asia/Manila",
        isHalfDay: false,
        overtimeAmount: 0,
        overtimeMinutes: 0,
        dots: [...timingIndicators.dots],
        badges: [
          { text: "Absent", color: "bg-red-100 text-red-800" },
          ...timingIndicators.badges,
        ],
      },
      "",
      "",
      lateGracePeriodMinutes,
    );
  };

  const markSelectedDateAbsent = async () => {
    const targetDates = selectedCalendarRange
      ? getInclusiveDateKeys(
          selectedCalendarRange.startDate,
          selectedCalendarRange.endDate,
        )
      : selectedDate
        ? [selectedDate]
        : [];
    if (!targetDates.length) {
      showToast("Choose a date before marking attendance absent.", "warning");
      return;
    }

    for (const date of targetDates) {
      const assignedRecord = attendance[date] || defaultAttendance;
      if (assignedRecord.type === "Absent") {
        showToast(
          selectedCalendarRange
            ? `${date} is already marked absent. No dates were changed.`
            : "This date is already marked absent.",
          "info",
        );
        return;
      }
      if (assignedRecord.clockedIn || activeTimeEntry?.date === date) {
        showToast(
          "Cannot mark attendance absent while Time In is active.",
          "warning",
        );
        return;
      }

      const hasAssignedShift =
        assignedRecord.hasAssignedShift === true ||
        Boolean(assignedRecord.shiftStartTime && assignedRecord.shiftEndTime);
      const isShiftlessAbsence =
        !hasAssignedShift &&
        ["Unassigned", "Regular"].includes(assignedRecord.type);
      if (!hasAssignedShift && !isShiftlessAbsence) {
        showToast(
          `Assign a shift to ${date} before marking it absent.`,
          "warning",
        );
        return;
      }
      if (assignedRecord.type !== "Regular" && !isShiftlessAbsence) {
        showToast(
          `Attendance cannot be marked absent on a ${assignedRecord.type.toLowerCase()} date.`,
          "warning",
        );
        return;
      }
    }

    const datesWithExistingStatus = targetDates.filter((date) => {
      const record = attendance[date] || defaultAttendance;
      return (
        record.type !== "Unassigned" &&
        record.type !== "Regular" &&
        record.type !== "Absent"
      ) ||
        record.clockedIn ||
        hasValidAttendanceRecord(record) ||
        ["workStartTime", "workEndTime", "in", "out"].some((field) => {
          const value = record[field];
          return typeof value === "string" && value.trim() !== "" && value.trim() !== "—";
        });
    });

    if (datesWithExistingStatus.length) {
      const confirmed = await requestConfirmation({
        title:
          targetDates.length > 1
            ? "Replace existing attendance?"
            : "Replace existing status?",
        message:
          targetDates.length > 1
            ? `Existing attendance or status records on ${datesWithExistingStatus.join(", ")} will be changed to Absent. Continue?`
            : `${selectedDate} already has an attendance status. Marking it Absent will replace the existing status. Continue?`,
        confirmLabel: "Mark Absent",
        variant: "danger",
      });
      if (!confirmed) return;
    }

    setAttendance((state) => {
      const updated = { ...state };
      targetDates.forEach((date) => {
        updated[date] = createAbsentAttendanceRecord(
          state[date] || defaultAttendance,
        );
      });
      return updated;
    });
    setSelectedCalendarRange(null);
    setActiveModal(null);
    showToast(
      targetDates.length > 1
        ? `${targetDates.length} dates marked absent.`
        : `${targetDates[0]} marked absent.`,
      "success",
    );
  };

  const grantLeaveForDateRange = (typeValue, startDateValue, endDateValue) => {
    const type = String(typeValue || "");
    if (
      !Object.hasOwn(leaveBalances, type) ||
      !Object.hasOwn(leaveTypes, type)
    ) {
      showToast("Choose a valid leave type.", "warning");
      return false;
    }

    const startDate = String(startDateValue || "");
    const endDate = String(endDateValue || "");
    const parsedStart = new Date(`${startDate}T00:00:00Z`);
    const parsedEnd = new Date(`${endDate}T00:00:00Z`);
    const isValidDate = (value, parsed) =>
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      !Number.isNaN(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value;
    if (
      !isValidDate(startDate, parsedStart) ||
      !isValidDate(endDate, parsedEnd)
    ) {
      showToast("Choose valid leave start and end dates.", "warning");
      return false;
    }
    if (parsedStart > parsedEnd) {
      showToast("Leave start date cannot be after the end date.", "warning");
      return false;
    }

    const dayCount = Math.round((parsedEnd - parsedStart) / 86400000) + 1;
    if (dayCount > leaveBalances[type]) {
      showToast(
        `Not enough ${type} credits for ${dayCount} day(s).`,
        "warning",
      );
      return false;
    }
    const leaveDates = Array.from({ length: dayCount }, (_, index) => {
      const date = new Date(parsedStart);
      date.setUTCDate(date.getUTCDate() + index);
      return date.toISOString().slice(0, 10);
    });
    const hasIneligibleDate = leaveDates.some((date) => {
      const record = attendance[date] || defaultAttendance;
      return (
        record.type === "Leave" ||
        record.type === "Rest Day" ||
        record.clockedIn ||
        (record.in && record.in !== "—")
      );
    });
    if (hasIneligibleDate) {
      showToast(
        "The selected range includes a rest day, existing leave, or a date with attendance already recorded.",
        "warning",
      );
      return false;
    }

    const leave = leaveTypes[type];
    const leaveName = leave.name;
    setAttendance((state) => {
      const updated = { ...state };
      leaveDates.forEach((date) => {
        updated[date] = {
          type: "Leave",
          shift: leaveName,
          wageRate: "100%",
          base:
            Number(dailyWage) > 0
              ? formatPayAmount(Number(dailyWage))
              : "P0.00",
          ot: "P0.00",
          penalty: "P0.00",
          est: `${Number(dailyWage) > 0 ? formatPayAmount(Number(dailyWage)) : "P0.00"} PHP`,
          assigned: "Leave",
          in: "—",
          out: "—",
          dots: [],
          leaveCode: type,
          leaveIcon: leave.icon,
          badges: [{ text: leaveName, color: leave.badgeColor }],
        };
      });
      return updated;
    });
    setLeaveBalances((state) => ({
      ...state,
      [type]: state[type] - dayCount,
    }));
    const [firstYear, firstMonth, firstDay] = startDate.split("-").map(Number);
    changeMonthTo(firstYear, firstMonth - 1);
    setYear(firstYear);
    setMonthIndex(firstMonth - 1);
    setSelectedDay(firstDay);
    setActiveModal(null);
    setSelectedCalendarRange(null);
    showToast(
      `${leaveName} granted for ${dayCount} day(s). Remaining credits updated.`,
      "success",
    );
    return true;
  };

  const handleSubmit = (event) => {
    const form = event.target;
    const action = form.dataset.submitAction;
    if (!action) return;
    event.preventDefault();
    const data = new FormData(form);
    if (action.startsWith("handleManualEntrySubmit")) {
      const entryType = String(data.get("manualEntryType") || "Present");
      const isAbsentEntry = entryType === "Absent";
      const targetDate = String(
        data.get("manualEntryDate") || selectedCalendarRange?.startDate || "",
      );
      const targetDates = selectedCalendarRange
        ? getInclusiveDateKeys(
            selectedCalendarRange.startDate,
            selectedCalendarRange.endDate,
          )
        : getInclusiveDateKeys(targetDate, targetDate);
      const isRangeEntry = Boolean(selectedCalendarRange);
      const manualTimeIn = String(data.get("manualTimeIn") || "");
      const manualTimeOut = String(data.get("manualTimeOut") || "");
      const manualInMinutes = parseTimeMinutes(manualTimeIn);
      const manualOutMinutes = parseTimeMinutes(manualTimeOut);
      if (!targetDates.length) {
        showToast("Choose a valid target date.", "warning");
        return;
      }
      if (isAbsentEntry && targetDates.includes(activeTimeEntry?.date)) {
        showToast(
          "Cannot mark attendance absent while Time In is active.",
          "warning",
        );
        return;
      }
      if (isRangeEntry) {
        const conflictingDates = getManualEntryRangeConflicts(
          attendance,
          targetDates,
          activeTimeEntry?.date,
        );
        if (conflictingDates.length) {
          showToast(
            `Manual entry was not applied. Attendance already exists or Time In is active on: ${conflictingDates.join(", ")}.`,
            "warning",
          );
          return;
        }
      }
      if (entryType === "Leave") {
        const leaveCode = String(data.get("manualLeaveType") || "");
        const startDate = selectedCalendarRange?.startDate || targetDate;
        const endDate = selectedCalendarRange?.endDate || targetDate;
        grantLeaveForDateRange(leaveCode, startDate, endDate);
        return;
      }
      if (
        !isAbsentEntry &&
        (manualInMinutes === null ||
          manualOutMinutes === null ||
          manualInMinutes === manualOutMinutes)
      ) {
        showToast(
          "Enter valid Time In and Time Out values. Overnight shifts are supported.",
          "warning",
        );
        return;
      }
      const manualShiftTemplateId = String(
        data.get("manualShiftTemplateId") || "",
      );
      const manualShiftTemplate = manualShiftTemplateId
        ? shiftTemplates.find(
            (template) => template.id === manualShiftTemplateId,
          )
        : null;
      if (manualShiftTemplateId && !manualShiftTemplate) {
        showToast(
          "The selected quick shift is no longer available. Choose it again before applying attendance.",
          "warning",
        );
        return;
      }
      if (
        manualShiftTemplate &&
        getExpectedPaidMinutes(manualShiftTemplate) === null
      ) {
        showToast(
          `Edit "${manualShiftTemplate.label}" and configure its break duration and type before assigning it.`,
          "warning",
        );
        return;
      }
      const attendanceWithQuickShift = manualShiftTemplate
        ? {
            ...attendance,
            ...createShiftAssignmentUpdates(
              attendance,
              targetDates,
              manualShiftTemplate,
              dailyWage,
              shiftTemplates,
            ),
          }
        : attendance;
      const isOvertimeClaim = entryType === "Overtime";
      const configuredOvertimeMultiplier = Number(overtimeMultiplier);
      if (
        isOvertimeClaim &&
        (!Number.isFinite(configuredOvertimeMultiplier) ||
          configuredOvertimeMultiplier <= 0)
      ) {
        showToast(
          "Enter a valid overtime multiplier in Settings before recording overtime.",
          "warning",
        );
        return;
      }

      const attendanceUpdates = {};
      for (const targetDate of targetDates) {
        const assignedRecord =
          attendanceWithQuickShift[targetDate] || defaultAttendance;
        const hasAssignedShift =
          assignedRecord.hasAssignedShift === true ||
          Boolean(assignedRecord.shiftStartTime && assignedRecord.shiftEndTime);
        const isShiftlessAbsence =
          isAbsentEntry &&
          !hasAssignedShift &&
          ["Unassigned", "Regular"].includes(assignedRecord.type);
        if (requiresQuickShiftForManualEntry(assignedRecord, entryType)) {
          showToast(
            `Select a Quick Shift or assign a shift to ${targetDate} before applying attendance.`,
            "warning",
          );
          return;
        }
        if (!hasAssignedShift && !isShiftlessAbsence) {
          showToast(
            `Assign a shift to ${targetDate} before adding a manual attendance entry.`,
            "warning",
          );
          return;
        }
        if (
          !canReplaceManualAttendanceRecord(
            assignedRecord,
            hasAssignedShift,
            isShiftlessAbsence,
          )
        ) {
          showToast(
            `Manual attendance cannot replace a ${assignedRecord.type.toLowerCase()} date on ${targetDate} without an eligible scheduled shift.`,
            "warning",
          );
          return;
        }
        if (isAbsentEntry) {
          attendanceUpdates[targetDate] =
            createAbsentAttendanceRecord(assignedRecord);
          continue;
        }
        let scheduledStart = null;
        let scheduledEnd = null;
        let manualStart = manualInMinutes;
        let manualEnd = manualOutMinutes;
        if (hasAssignedShift) {
          const scheduledStartValue = parseTimeMinutes(
            assignedRecord.shiftStartTime,
          );
          const scheduledEndValue = parseTimeMinutes(
            assignedRecord.shiftEndTime,
          );
          if (scheduledStartValue === null || scheduledEndValue === null) {
            showToast(
              `The assigned shift on ${targetDate} has invalid scheduled times. Update the shift before entering attendance.`,
              "warning",
            );
            return;
          }
          scheduledStart = scheduledStartValue;
          const scheduledEndOfDay = scheduledEndValue;
          const overnightShift = scheduledEndOfDay <= scheduledStart;
          scheduledEnd = overnightShift
            ? scheduledEndOfDay + 1440
            : scheduledEndOfDay;
          manualStart =
            overnightShift && manualInMinutes < scheduledEndOfDay
              ? manualInMinutes + 1440
              : manualInMinutes;
          manualEnd =
            overnightShift &&
            (manualOutMinutes <= manualInMinutes || manualStart >= 1440)
              ? manualOutMinutes + 1440
              : manualOutMinutes;
          const invalidShiftTimes =
            manualStart < scheduledStart - earlyPunchWindowMinutes ||
            manualStart > scheduledEnd ||
            manualEnd <= manualStart ||
            manualEnd > manualStart + 1440 ||
            (isOvertimeClaim
              ? manualEnd <= scheduledEnd
              : manualEnd > scheduledEnd);
          if (invalidShiftTimes) {
            showToast(
              isOvertimeClaim
                ? `An overtime claim on ${targetDate} must end after the assigned shift. Time In must fall within the shift and its allowed early-punch window.`
                : `Time In and Time Out on ${targetDate} must fall within the assigned shift and its allowed early-punch window.`,
              "warning",
            );
            return;
          }
        }

        let badges = [
          { text: "Present", color: "bg-emerald-100 text-emerald-800" },
        ];
        let dots = [{ title: "Present", color: "bg-emerald-500" }];
        let shift = manualShiftTemplate
          ? assignedRecord.assignedShiftName || assignedRecord.shift
          : "Manual Entry Adjustment";
        let base = assignedRecord.base || "P0.00";
        let ot = "P0.00";
        let est = `${base} PHP`;
        let overtimeAmount = 0;
        let overtimeMinutes = 0;
        let inValue = formatTime(manualTimeIn);
        let outValue = formatTime(manualTimeOut);
        const rawTimingFlags = getAttendanceTimingFlags(
          assignedRecord,
          manualTimeIn,
          manualTimeOut,
          lateGracePeriodMinutes,
        );
        const timingFlags =
          entryType === "Half-day"
            ? { ...rawTimingFlags, undertime: false, undertimeMinutes: 0 }
            : rawTimingFlags;
        const timingIndicators = getTimingIndicators(timingFlags);
        if (entryType === "Half-day") {
          const scheduledShiftMinutes = scheduledEnd - scheduledStart;
          const regularPaidMinutes =
            getExpectedPaidMinutes(assignedRecord.assignedShiftSnapshot) ||
            scheduledShiftMinutes;
          const hourlyBase =
            getAmount(assignedRecord.base) / (regularPaidMinutes / 60);
          base = formatPayAmount(hourlyBase * 4);
          est = `${base} PHP`;
          shift = "Half-day";
          badges = [{ text: "Half-day", color: "bg-amber-100 text-amber-800" }];
          dots = [{ title: "Half-day", color: "bg-amber-500" }];
        } else if (isOvertimeClaim) {
          const scheduledShiftMinutes = scheduledEnd - scheduledStart;
          const regularPaidMinutes =
            getExpectedPaidMinutes(assignedRecord.assignedShiftSnapshot) ||
            scheduledShiftMinutes;
          overtimeMinutes = manualEnd - scheduledEnd;
          const hourlyBase =
            getAmount(assignedRecord.base) / (regularPaidMinutes / 60);
          overtimeAmount =
            hourlyBase * (overtimeMinutes / 60) * configuredOvertimeMultiplier;
          const overtimeDurationLabel = formatDuration(overtimeMinutes);
          badges.push({
            text: "Overtime Claim",
            color: "bg-purple-100 text-purple-800",
            title: `Overtime: ${overtimeDurationLabel}`,
          });
          dots.push({
            title: `Overtime: ${overtimeDurationLabel}`,
            color: "bg-purple-500",
          });
          shift = "Overtime Claim";
          est = formatPayAmount(getAmount(base) + overtimeAmount) + " PHP";
          ot = `${formatPayAmount(overtimeAmount)} (${formatDuration(overtimeMinutes)} OT)`;
        } else if (entryType === "Official Business") {
          badges = [
            { text: "Official Business", color: "bg-teal-100 text-teal-800" },
          ];
          shift = "Official Business / Field Work";
        }

        attendanceUpdates[targetDate] = applyAttendanceTiming(
          {
            ...assignedRecord,
            type: "Regular",
            punchSource: "manual",
            assignedShiftName: getAssignedShiftName(
              assignedRecord,
              shiftTemplates,
            ),
            shift,
            wageRate: "100%",
            base,
            ot,
            penalty: "P0.00",
            est,
            assigned: `${inValue} - ${outValue}`,
            in: inValue,
            out: outValue,
            hasAssignedShift:
              assignedRecord.hasAssignedShift === true ||
              Boolean(
                assignedRecord.shiftStartTime && assignedRecord.shiftEndTime,
              ),
            clockedIn: false,
            workStartTime: manualTimeIn,
            workEndTime: manualTimeOut,
            manualTimeInAt: getManilaTimestamp(targetDate, manualStart),
            manualTimeOutAt: getManilaTimestamp(targetDate, manualEnd),
            timeZone: "Asia/Manila",
            isHalfDay: entryType === "Half-day",
            overtimeAmount,
            overtimeMinutes,
            dots: [...dots, ...timingIndicators.dots],
            badges: [...badges, ...timingIndicators.badges],
          },
          manualTimeIn,
          manualTimeOut,
          lateGracePeriodMinutes,
        );
      }
      setAttendance((state) => ({ ...state, ...attendanceUpdates }));
      const [targetYear, targetMonth, targetDay] = targetDates[0]
        .split("-")
        .map(Number);
      changeMonthTo(targetYear, targetMonth - 1);
      setSelectedDay(targetDay);
      if (targetDates.includes(activeTimeEntry?.date)) setActiveTimeEntry(null);
      setActiveModal(null);
      setSelectedCalendarRange(null);
      showToast(
        isRangeEntry
          ? `Manual entry applied to ${targetDates.length} day(s).`
          : "Manual entry applied successfully!",
        "success",
      );
    } else if (action.startsWith("handleAssignShiftSubmit")) {
      const startValue = String(
        data.get("assignStartDate") || selectedCalendarRange?.startDate || "",
      );
      const endValue = String(
        data.get("assignEndDate") || selectedCalendarRange?.endDate || "",
      );
      if (!startValue || !endValue) {
        showToast("Please select both start and end dates.", "warning");
        return;
      }
      if (startValue > endValue) {
        showToast("Start date cannot be after end date.", "warning");
        return;
      }
      const dateKeys = getInclusiveDateKeys(startValue, endValue);
      if (!dateKeys.length) {
        showToast("Please select valid start and end dates.", "warning");
        return;
      }
      const template =
        shiftTemplates.find((item) => item.id === selectedShiftTemplate) ||
        shiftTemplates.find((item) => item.id === "rest-day");
      if (
        template.id !== "rest-day" &&
        getExpectedPaidMinutes(template) === null
      ) {
        showToast(
          `Edit "${template.label}" and configure its break duration and type before assigning it.`,
          "warning",
        );
        return;
      }
      setAttendance((state) => ({
        ...state,
        ...createShiftAssignmentUpdates(
          state,
          dateKeys,
          template,
          dailyWage,
          shiftTemplates,
        ),
      }));
      setActiveModal(null);
      setSelectedCalendarRange(null);
      showToast(
        `Shift "${template.name}" assigned to ${dateKeys.length} day(s).`,
        "success",
      );
    } else if (action.startsWith("handleGrantLeaveSubmit")) {
      const type = String(data.get("grantLeaveTypeSelect") || "VL");
      const startDate = String(data.get("grantLeaveStartDate") || "");
      const endDate = String(data.get("grantLeaveEndDate") || "");
      grantLeaveForDateRange(type, startDate, endDate);
    }
  };

  const monthTabs = useMemo(() => {
    const baseYear = monthCarouselMotion?.year ?? year;
    const baseMonthIndex = monthCarouselMotion?.monthIndex ?? monthIndex;
    const offset = monthCarouselMotion?.offset ?? 0;
    const padding = Math.max(4, Math.abs(offset));
    return Array.from({ length: padding * 2 + 1 }, (_, position) => {
      const monthOffset = position - padding;
      const tabDate = new Date(baseYear, baseMonthIndex + monthOffset, 1);
      const tabMonthIndex = tabDate.getMonth();
      const tabYear = tabDate.getFullYear();
      const isActive = tabMonthIndex === monthIndex && tabYear === year;
      return (
        <button
          key={`${tabYear}-${tabMonthIndex}`}
          type="button"
          onClick={() => changeMonthTo(tabYear, tabMonthIndex)}
          aria-current={isActive ? "date" : undefined}
          className={`relative z-10 inline-flex h-6 w-10 shrink-0 items-center justify-center rounded-lg text-center text-xs font-medium transition-colors duration-300 cursor-pointer ${isActive ? "text-white font-bold" : "text-slate-600 hover:text-slate-900"}`}
        >
          {monthAbbreviations[tabMonthIndex]}
        </button>
      );
    });
  }, [monthIndex, monthCarouselMotion, year]);

  const activeCalendarRange = calendarRangePreview || selectedCalendarRange;
  const calendarRangeStatus = calendarRangePreview
    ? `Selecting: ${formatCalendarRangeDate(calendarRangePreview.startDate)} – ${formatCalendarRangeDate(calendarRangePreview.endDate)} (${calendarRangePreview.dayCount} day${calendarRangePreview.dayCount === 1 ? "" : "s"})`
    : calendarRangeMode
      ? calendarRangeAnchor
        ? `Select an end date after ${formatCalendarRangeDate(calendarRangeAnchor)}`
        : "Select a start date"
      : "Single-click any day to inspect";
  const calendarCells = useMemo(() => {
    const firstDay = new Date(year, monthIndex, 1).getDay();
    const totalDays = new Date(year, monthIndex + 1, 0).getDate();
    const previousMonthDays = new Date(year, monthIndex, 0).getDate();
    const incentiveDates = new Set(
      availableEmployeeIncentives.map((incentive) => incentive.date),
    );
    const cells = [];
    for (let offset = firstDay; offset > 0; offset -= 1) {
      cells.push(
        <div
          key={`previous-${offset}`}
          className="min-h-[100px] rounded-xl border border-slate-100 bg-slate-50/50 p-0 opacity-40"
        >
          <div className="p-2.5 h-full flex flex-col">
            <span className="text-xs font-semibold text-slate-400">
              {previousMonthDays - offset + 1}
            </span>
          </div>
        </div>,
      );
    }
    for (let day = 1; day <= totalDays; day += 1) {
      const date = formatDate(year, monthIndex, day);
      const calendarHoliday = getHolidayForDate(
        holidays,
        date,
        selectedLocality,
      );
      const calendarRecord = applyHoliday(
        applyConfiguredAttendanceTiming(
          getAutomaticAttendanceStatus(
            getRecord(attendance, monthIndex, day, year),
            date,
            manilaNow,
            calendarHoliday,
          ),
          lateGracePeriodMinutes,
        ),
        calendarHoliday,
      );
      const payrollCalculation = getPayrollRecordCalculation(
        calendarRecord,
        date,
      );
      cells.push(
        <CalendarDay
          key={`${year}-${monthIndex}-${day}`}
          day={day}
          year={year}
          monthIndex={monthIndex}
          dateKey={date}
          shiftTemplates={shiftTemplates}
          shiftTimeFormat={shiftTimeFormat}
          record={applyNightDifferential(calendarRecord, payrollCalculation)}
          selected={day === selectedDay && !activeCalendarRange}
          hasIncentive={incentiveDates.has(date)}
          rangePosition={getDateRangePosition(date, activeCalendarRange)}
          rangeMode={calendarRangeMode}
          onSelect={(event) => handleCalendarDateClick(date, event)}
          onRangePointerStart={handleRangePointerStart}
          onRangePointerMove={handleRangePointerMove}
          onRangePointerEnd={handleRangePointerEnd}
          onRangePointerCancel={handleRangePointerCancel}
          onNavigate={handleCalendarDayNavigate}
        />,
      );
    }
    return cells;
  }, [
    attendance,
    activeCalendarRange,
    availableEmployeeIncentives,
    calendarRangeMode,
    getPayrollRecordCalculation,
    handleCalendarDateClick,
    handleCalendarDayNavigate,
    handleRangePointerCancel,
    handleRangePointerEnd,
    handleRangePointerMove,
    handleRangePointerStart,
    holidays,
    lateGracePeriodMinutes,
    manilaNow,
    monthIndex,
    selectedDay,
    selectedLocality,
    shiftTemplates,
    shiftTimeFormat,
    year,
  ]);

  const selectedShiftTemplateData = shiftTemplates.find(
    (template) => template.id === selectedShiftTemplate,
  );
  const selectedShiftTemplatePaidMinutes = selectedShiftTemplateData
    ? getExpectedPaidMinutes(selectedShiftTemplateData)
    : null;

  const shiftTemplateCards = shiftTemplates.map((template) => {
    const isSelected = selectedShiftTemplate === template.id;
    const expectedMinutes = getExpectedPaidMinutes(template);
    const hasBreakSettings =
      template.breakDurationMinutes !== null &&
      template.breakDurationMinutes !== undefined &&
      Number.isFinite(Number(template.breakDurationMinutes)) &&
      Number(template.breakDurationMinutes) >= 0 &&
      ["paid", "unpaid"].includes(template.breakType);
    const breakMinutes = Number(template.breakDurationMinutes);
    const breakLabel = !hasBreakSettings
      ? "Break settings needed"
      : breakMinutes === 0
        ? "No break"
        : `${breakMinutes % 60 === 0 ? `${breakMinutes / 60}h` : `${breakMinutes}m`} ${template.breakType} break`;

    return (
      <div
        key={template.id}
        role="button"
        tabIndex={0}
        aria-pressed={isSelected}
        onClick={(event) => {
          if (event.target.closest("button")) return;
          setSelectedShiftTemplate(template.id);
          setCustomShiftName("");
          setIsCustomShiftActive(false);
          setEditingShiftTemplateId(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setSelectedShiftTemplate(template.id);
            setCustomShiftName("");
            setIsCustomShiftActive(false);
            setEditingShiftTemplateId(null);
          }
        }}
        className={`shift-card group relative flex min-h-[112px] cursor-pointer flex-col items-start rounded-xl border-2 p-3.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
          isSelected
            ? "border-emerald-500 bg-emerald-50/60 shadow-sm"
            : "border-slate-200 bg-white hover:border-slate-300"
        }`}
      >
        <span
          className={`mb-2 flex h-8 w-8 items-center justify-center rounded-lg ${
            isSelected ? "bg-emerald-100" : "bg-slate-100"
          }`}
        >
          <ShiftIcon
            icon={template.icon}
            size={16}
            className={
              template.label?.toLowerCase() === "night"
                ? "text-slate-600"
                : template.iconColor
            }
          />
        </span>
        <span className="pr-16 text-xs font-bold text-slate-800">
          {template.label}
        </span>
        <span className="mt-0.5 text-[10px] text-slate-500">
          {template.range}
        </span>
        {template.startTime && template.endTime && (
          <span className="mt-1 text-[9px] text-slate-500">
            {hasBreakSettings ? breakLabel : "Break settings needed"}
            {expectedMinutes !== null && (
              <span className="text-slate-600">
                {" "}
                · {(expectedMinutes / 60).toFixed(2)}h paid
              </span>
            )}
          </span>
        )}
        {((template.startTime && template.endTime) || !template.protected) && (
          <div
            className={`absolute right-1.5 top-1.5 flex items-center gap-1 transition-opacity ${
              isSelected
                ? "opacity-100"
                : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            }`}
          >
            {template.startTime && template.endTime && (
              <button
                type="button"
                data-action={`editShiftTemplate('${template.id}')`}
                aria-label={`Edit ${template.label} template`}
                title="Edit shift"
                className="flex h-7 cursor-pointer items-center gap-1 rounded-lg px-1.5 text-slate-400 transition hover:bg-teal-50 hover:text-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
              >
                <i
                  className="fa-solid fa-pen-to-square text-[10px]"
                  aria-hidden="true"
                />
                <span className="text-[9px] font-semibold">Edit</span>
              </button>
            )}
            {!template.protected && (
              <button
                type="button"
                data-action={`deleteShiftTemplate('${template.id}')`}
                aria-label={`Delete ${template.label} template`}
                title="Delete shift"
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
              >
                <i
                  className="fa-solid fa-trash-can text-[10px]"
                  aria-hidden="true"
                />
              </button>
            )}
            {isSelected && (
              <span
                className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 text-white"
                aria-label="Selected"
              >
                <i
                  className="fa-solid fa-check text-[10px]"
                  aria-hidden="true"
                />
              </span>
            )}
          </div>
        )}
      </div>
    );
  });

  const saveConfigurationSettings = async (draft, options = {}) => {
    if (!options.isUndo && settingsUndoToastRef.current) {
      dismissToast(settingsUndoToastRef.current);
      settingsUndoToastRef.current = null;
    }

    const currentPayrollSettings = {
      ...localPrivateFinancialDefaults,
      ...getPayrollDeductionSettingsDefaults(privateFinancialSettings),
      ...privateFinancialSettings,
      dailyWage,
      dailyAllowance,
      overtimeMultiplier,
      nightDifferential,
    };
    const previousPrivateFinancialPayload = options.isUndo
      ? null
      : createPrivateFinancialPayload();
    const previousDraft = {
      ...currentPayrollSettings,
      holidays: holidays.map((holiday) => ({ ...holiday })),
      selectedLocality,
      holidayEligibilityConfirmed,
      dailyWage,
      dailyAllowance,
      overtimeMultiplier,
      regularHolidayMultiplier:
        currentPayrollSettings.regularHolidayMultiplier,
      specialHolidayMultiplier:
        currentPayrollSettings.specialHolidayMultiplier,
      shiftTimeFormat: currentPayrollSettings.shiftTimeFormat,
      primaryTimezone: currentPayrollSettings.primaryTimezone,
      dateFormat: currentPayrollSettings.dateFormat,
      displayCurrency: currentPayrollSettings.displayCurrency,
      nightDifferential,
      payrollEffectiveDate: draft.payrollEffectiveDate,
      settingsBalances: { ...settingsBalances },
    };
    const nextPayrollSettings = {
      ...currentPayrollSettings,
      dailyWage: draft.dailyWage,
      dailyAllowance: draft.dailyAllowance,
      workingDaysFactor: draft.workingDaysFactor,
      payrollBasis: draft.payrollBasis,
      monthlySalary: draft.monthlySalary,
      overtimeMultiplier: draft.overtimeMultiplier,
      regularHolidayMultiplier: draft.regularHolidayMultiplier,
      specialHolidayMultiplier: draft.specialHolidayMultiplier,
      shiftTimeFormat: draft.shiftTimeFormat,
      nightDifferential: draft.nightDifferential,
      primaryTimezone: draft.primaryTimezone,
      dateFormat: draft.dateFormat,
      displayCurrency: draft.displayCurrency,
      ...Object.fromEntries(
        payrollDeductionSettingKeys.map((key) => [key, draft[key]]),
      ),
    };
    const nextDailyWage = getPayrollDailyWage(nextPayrollSettings);
    const payrollRatesChanged =
      nextDailyWage !== Number(dailyWage) ||
      draft.dailyAllowance !== dailyAllowance ||
      draft.workingDaysFactor !== currentPayrollSettings.workingDaysFactor ||
      draft.payrollBasis !== currentPayrollSettings.payrollBasis ||
      ((draft.payrollBasis === "monthly" ||
        currentPayrollSettings.payrollBasis === "monthly") &&
        draft.monthlySalary !== currentPayrollSettings.monthlySalary);
    const payrollRulesChanged =
      draft.overtimeMultiplier !== overtimeMultiplier ||
      draft.regularHolidayMultiplier !==
        currentPayrollSettings.regularHolidayMultiplier ||
      draft.specialHolidayMultiplier !==
        currentPayrollSettings.specialHolidayMultiplier ||
      draft.nightDifferential !== nightDifferential;
    const payrollDeductionsChanged = payrollDeductionSettingKeys.some(
      (key) => draft[key] !== currentPayrollSettings[key],
    );
    const financialSettingsChanged =
      payrollRatesChanged || payrollRulesChanged || payrollDeductionsChanged;
    const privatePreferencesChanged =
      draft.shiftTimeFormat !== currentPayrollSettings.shiftTimeFormat ||
      draft.primaryTimezone !== currentPayrollSettings.primaryTimezone ||
      draft.dateFormat !== currentPayrollSettings.dateFormat ||
      draft.displayCurrency !== currentPayrollSettings.displayCurrency;
    const privateSettingsChanged =
      financialSettingsChanged || privatePreferencesChanged;
    const changedPrivateItems = [];
    if (payrollRatesChanged) changedPrivateItems.push("pay rates and allowances");
    if (payrollRulesChanged) {
      changedPrivateItems.push("overtime, holiday, and night-differential rates");
    }
    if (
      draft.payrollDeductionMode !== currentPayrollSettings.payrollDeductionMode
    ) {
      changedPrivateItems.push("payroll deduction method");
    }
    const changedContributionLabels = payrollContributions
      .filter(({ id, manualAmountKey }) =>
        [
          manualAmountKey,
          `${id}Frequency`,
          `${id}MonthlyCutoff`,
          `${id}FirstCutoffAmount`,
          `${id}SecondCutoffAmount`,
        ].some((key) => draft[key] !== currentPayrollSettings[key]),
      )
      .map(({ label }) => `${label} contribution settings`);
    changedPrivateItems.push(...changedContributionLabels);
    if (draft.shiftTimeFormat !== currentPayrollSettings.shiftTimeFormat) {
      changedPrivateItems.push("shift time format");
    }
    if (draft.primaryTimezone !== currentPayrollSettings.primaryTimezone) {
      changedPrivateItems.push("timezone");
    }
    if (draft.dateFormat !== currentPayrollSettings.dateFormat) {
      changedPrivateItems.push("date format");
    }
    if (draft.displayCurrency !== currentPayrollSettings.displayCurrency) {
      changedPrivateItems.push("display currency");
    }
    const changedWorkspaceItems = [];
    if (JSON.stringify(draft.holidays) !== JSON.stringify(holidays)) {
      changedWorkspaceItems.push("holiday calendar");
    }
    if (
      draft.selectedLocality !== selectedLocality ||
      draft.holidayEligibilityConfirmed !== holidayEligibilityConfirmed
    ) {
      changedWorkspaceItems.push("holiday locality and eligibility");
    }
    if (
      ["VL", "SL", "EL"].some(
        (code) =>
          Number(draft.settingsBalances?.[code]) !==
          Number(settingsBalances?.[code]),
      )
    ) {
      changedWorkspaceItems.push("leave balances");
    }
    const describeItems = (items) => {
      if (items.length < 2) return items[0] || "settings";
      if (items.length === 2) return `${items[0]} and ${items[1]}`;
      return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
    };
    const privateSaveDescription =
      changedPrivateItems.length > 0
        ? `Saving ${describeItems(changedPrivateItems)} to private financial data...`
        : "";
    const workspaceSaveDescription =
      changedWorkspaceItems.length > 0
        ? `Saving ${describeItems(changedWorkspaceItems)} to your workspace...`
        : "Saving your workspace snapshot to the cloud...";
    const updatedPreferenceDetails = [];
    if (
      nextDailyWage !== Number(dailyWage) ||
      draft.payrollBasis !== currentPayrollSettings.payrollBasis ||
      ((draft.payrollBasis === "monthly" ||
        currentPayrollSettings.payrollBasis === "monthly") &&
        draft.monthlySalary !== currentPayrollSettings.monthlySalary)
    ) {
      updatedPreferenceDetails.push(
        draft.payrollBasis === "monthly"
          ? "Monthly pay settings updated."
          : "Daily pay rate updated.",
      );
    }
    if (draft.dailyAllowance !== dailyAllowance) {
      updatedPreferenceDetails.push("Daily allowance updated.");
    }
    if (
      draft.workingDaysFactor !== currentPayrollSettings.workingDaysFactor
    ) {
      updatedPreferenceDetails.push("Working-days factor updated.");
    }
    if (draft.overtimeMultiplier !== overtimeMultiplier) {
      updatedPreferenceDetails.push("Overtime rate updated.");
    }
    if (
      draft.regularHolidayMultiplier !==
      currentPayrollSettings.regularHolidayMultiplier
    ) {
      updatedPreferenceDetails.push("Regular holiday rate updated.");
    }
    if (
      draft.specialHolidayMultiplier !==
      currentPayrollSettings.specialHolidayMultiplier
    ) {
      updatedPreferenceDetails.push("Special holiday rate updated.");
    }
    if (draft.nightDifferential !== nightDifferential) {
      updatedPreferenceDetails.push("Night differential updated.");
    }
    if (
      draft.payrollDeductionMode !== currentPayrollSettings.payrollDeductionMode
    ) {
      updatedPreferenceDetails.push("Payroll deduction method updated.");
    }
    updatedPreferenceDetails.push(
      ...changedContributionLabels.map((label) => `${label} updated.`),
    );
    if (draft.shiftTimeFormat !== currentPayrollSettings.shiftTimeFormat) {
      const timeFormat =
        draft.shiftTimeFormat === "12h" ? "12-hour" : "24-hour";
      updatedPreferenceDetails.push(
        `Shift time format set to ${timeFormat}.`,
      );
    }
    if (draft.primaryTimezone !== currentPayrollSettings.primaryTimezone) {
      updatedPreferenceDetails.push(
        `Timezone set to ${draft.primaryTimezone}.`,
      );
    }
    if (draft.dateFormat !== currentPayrollSettings.dateFormat) {
      updatedPreferenceDetails.push(`Date format set to ${draft.dateFormat}.`);
    }
    if (draft.displayCurrency !== currentPayrollSettings.displayCurrency) {
      updatedPreferenceDetails.push(
        `Display currency set to ${draft.displayCurrency}.`,
      );
    }
    if (JSON.stringify(draft.holidays) !== JSON.stringify(holidays)) {
      updatedPreferenceDetails.push("Holiday calendar updated.");
    }
    if (draft.selectedLocality !== selectedLocality) {
      updatedPreferenceDetails.push(
        `Holiday locality set to ${draft.selectedLocality || "none"}.`,
      );
    }
    if (draft.holidayEligibilityConfirmed !== holidayEligibilityConfirmed) {
      updatedPreferenceDetails.push(
        draft.holidayEligibilityConfirmed
          ? "Holiday eligibility confirmed."
          : "Holiday eligibility confirmation cleared.",
      );
    }
    const leaveLabels = {
      VL: "Vacation leave",
      SL: "Sick leave",
      EL: "Emergency leave",
    };
    for (const code of ["VL", "SL", "EL"]) {
      if (
        Number(draft.settingsBalances?.[code]) !==
        Number(settingsBalances?.[code])
      ) {
        const days = Number(draft.settingsBalances?.[code]) || 0;
        updatedPreferenceDetails.push(
          `${leaveLabels[code]} set to ${days.toLocaleString()} ${days === 1 ? "day" : "days"}.`,
        );
      }
    }
    const updatedPreferencesDescription =
      updatedPreferenceDetails.join(" ") ||
      "No preference changes were detected.";
    const settingsToast = options.toastId
      ? { id: options.toastId }
      : notify({
          variant: "loading",
          title: "Updating preferences...",
          description:
            privateSaveDescription ||
            (changedWorkspaceItems.length > 0
              ? `Preparing ${describeItems(changedWorkspaceItems)} for your workspace...`
              : "Preparing the current settings snapshot..."),
          persistent: true,
        });

    if (options.isUndo) {
      updateToast(settingsToast.id, {
        variant: "loading",
        title: "Undoing preferences...",
        description:
          options.restorePrivateFinancialData
            ? "Restoring payroll settings, attendance records, and payslip history..."
            : `Restoring ${describeItems(changedWorkspaceItems)}...`,
        persistent: true,
        actionLabel: "",
        onAction: null,
      });
    }

    const restoresPrivateFinancialData =
      options.isUndo && options.restorePrivateFinancialData;
    const needsPrivateData =
      privateSettingsChanged || restoresPrivateFinancialData;
    if (needsPrivateData && privateFinancialDataStatus !== "ready") {
      updateToast(settingsToast.id, {
        variant: "warning",
        title: options.isUndo
          ? "Preferences not reverted"
          : "Settings not saved",
        description:
          "Private financial settings are still loading, so this configuration change was not applied.",
        actionLabel: "",
        onAction: null,
      });
      return false;
    }

    if (needsPrivateData) {
      window.clearTimeout(privateFinancialDataSyncTimerRef.current);
      privateFinancialDataSyncTimerRef.current = null;
      try {
        if (restoresPrivateFinancialData) {
          await persistPrivateFinancialData(
            options.previousPrivateFinancialPayload,
            { expectedRevision: options.expectedPrivateRevision },
          );
          applyPrivateFinancialData(options.previousPrivateFinancialPayload);
        } else {
          const payrollUpdate = financialSettingsChanged
            ? createPayrollSettingsUpdate({
                currentSettings: currentPayrollSettings,
                nextSettings: nextPayrollSettings,
                effectiveDate: draft.payrollEffectiveDate,
                attendance,
                holidays: draft.holidays,
                selectedLocality: draft.selectedLocality,
                holidayEligibilityConfirmed:
                  draft.holidayEligibilityConfirmed,
              })
            : null;
          await persistPrivateFinancialData({
            settings: payrollUpdate?.settings ?? nextPayrollSettings,
            attendance:
              payrollUpdate?.attendance ?? createPrivateAttendancePayload(),
            payslips: historicalPayslipsRef.current,
          });
          privateFinancialDataSkipNextSyncRef.current = true;
          setPrivateFinancialSettings((current) => ({
            ...current,
            ...nextPayrollSettings,
            ...(payrollUpdate
              ? {
                  payrollSettingsHistory:
                    payrollUpdate.settings.payrollSettingsHistory,
                }
              : {}),
          }));
          if (payrollUpdate) {
            setAttendance((current) =>
                mergeLocalPrivateAttendance(current, payrollUpdate.attendance),
            );
          }
        }
      } catch (error) {
        const conflict = error?.code === "REVISION_CONFLICT";
        const message = conflict
          ? options.isUndo
            ? "Private financial data changed on another device. Reload before undoing."
            : "Private financial data changed on another device. Reload before saving."
          : error instanceof Error
            ? error.message
            : options.isUndo
              ? "The previous configuration could not be restored."
              : "Salary settings could not be saved. Your settings were not confirmed as saved.";
        setPrivateFinancialDataError(message);
        updateToast(settingsToast.id, {
          variant: "error",
          title: options.isUndo ? "Preferences not reverted" : "Settings not saved",
          description: conflict
            ? options.isUndo
              ? "Private data changed on another device. Reload before undoing."
              : "Private data changed on another device. Reload before saving."
            : options.isUndo
              ? "The server could not confirm the restore. Please retry."
              : "The server could not confirm the save. Please retry.",
          actionLabel: "",
          onAction: null,
        });
        return false;
      }
    }

    updateToast(settingsToast.id, {
      variant: "loading",
      title: options.isUndo ? "Undoing preferences..." : "Updating preferences...",
      description: `${options.isUndo ? "Restoring" : "Applying"} ${describeItems([
        ...changedPrivateItems,
        ...changedWorkspaceItems,
      ])} ${options.isUndo ? "in" : "to"} your active session...`,
      persistent: true,
      actionLabel: "",
      onAction: null,
    });
    setHolidays(draft.holidays);
    setSelectedLocality(draft.selectedLocality);
    setHolidayEligibilityConfirmed(draft.holidayEligibilityConfirmed);
    setDailyWage(nextDailyWage === null ? "" : String(nextDailyWage));
    setDailyAllowance(draft.dailyAllowance);
    setOvertimeMultiplier(draft.overtimeMultiplier);
    setNightDifferential(draft.nightDifferential);
    setSettingsBalances(draft.settingsBalances);
    setLeaveBalances({
      VL: Number(draft.settingsBalances.VL) || 0,
      SL: Number(draft.settingsBalances.SL) || 0,
      EL: Number(draft.settingsBalances.EL) || 0,
    });
    if (options.isUndo) {
      setSettingsRestoreRevision((revision) => revision + 1);
    }
    const savedPrivateRevision = privateFinancialDataRevisionRef.current;
    updateToast(settingsToast.id, {
      variant: "loading",
      title: options.isUndo ? "Undoing preferences..." : "Updating preferences...",
      description: options.isUndo
        ? changedWorkspaceItems.length > 0
          ? `Saving restored ${describeItems(changedWorkspaceItems)} to your workspace...`
          : "Saving the restored workspace snapshot to the cloud..."
        : workspaceSaveDescription,
      persistent: true,
      actionLabel: "",
      onAction: null,
    });

    const undoAction = async () => {
      if (settingsUndoInProgressRef.current) return false;
      settingsUndoInProgressRef.current = true;
      setSettingsUndoing(true);
      updateToast(settingsToast.id, {
        variant: "loading",
        title: "Undoing preferences...",
        description: "Waiting for confirmation to restore the previous settings.",
        persistent: true,
        actionLabel: "",
        onAction: null,
      });
      try {
        const confirmed = await requestConfirmation({
          title: "Undo configuration save?",
          message:
            "This restores the previous saved settings and replaces any unsaved Settings changes.",
          confirmLabel: "Undo configuration",
          variant: "warning",
        });
        if (!confirmed) {
          updateToast(settingsToast.id, {
            variant: "success",
            title: "Preferences updated",
            description: updatedPreferencesDescription,
            actionLabel: "Undo",
            onAction: undoAction,
            duration: 4500,
          });
          settingsUndoToastRef.current = settingsToast.id;
          return false;
        }

        if (
          privateSettingsChanged &&
          privateFinancialDataRevisionRef.current !== savedPrivateRevision
        ) {
          settingsUndoToastRef.current = null;
          updateToast(settingsToast.id, {
            variant: "warning",
            title: "Preferences not reverted",
            description:
              "Private data changed since this save. Reload before undoing.",
            actionLabel: "",
            onAction: null,
          });
          return false;
        }

        const saveHandler = saveSettingsHandlerRef.current;
        if (!saveHandler) {
          settingsUndoToastRef.current = null;
          updateToast(settingsToast.id, {
            variant: "error",
            title: "Preferences not reverted",
            description:
              "No settings restore handler is available, so the previous configuration was not changed.",
            actionLabel: "",
            onAction: null,
          });
          return false;
        }
        await saveHandler(previousDraft, {
          toastId: settingsToast.id,
          isUndo: true,
          restorePrivateFinancialData: privateSettingsChanged,
          expectedPrivateRevision: savedPrivateRevision,
          previousPrivateFinancialPayload,
          awaitWorkspaceSave: true,
        });
        return false;
      } catch {
        settingsUndoToastRef.current = null;
        updateToast(settingsToast.id, {
          variant: "error",
          title: "Preferences not reverted",
          description:
            "The restore request failed before the previous configuration could be confirmed.",
          actionLabel: "",
          onAction: null,
        });
        return false;
      } finally {
        settingsUndoInProgressRef.current = false;
        setSettingsUndoing(false);
      }
    };

    const outcomeToast = showToast(
      options.isUndo
        ? "Reverted preference change"
        : "Preferences updated",
      "success",
      {
        toastId: settingsToast.id,
        description: options.isUndo
          ? "Your previous configuration was restored."
          : updatedPreferencesDescription,
        actionLabel: options.isUndo ? "" : "Undo",
        onAction: options.isUndo ? null : undoAction,
        errorTitle: options.isUndo
          ? "Preferences not reverted"
          : "Preferences not saved",
        errorDescription: options.isUndo
          ? "The previous configuration could not be saved to your workspace. Check your connection and retry."
          : "Your configuration is not confirmed as saved. Check your connection and retry.",
        awaitConfirmation: options.awaitWorkspaceSave,
      },
    );
    if (!options.isUndo) {
      settingsUndoToastRef.current = settingsToast.id;
    } else {
      settingsUndoToastRef.current = null;
    }
    if (options.awaitWorkspaceSave && outcomeToast?.confirmation) {
      return outcomeToast.confirmation;
    }
    return true;
  };
  saveSettingsHandlerRef.current = saveConfigurationSettings;

  const handleLogout = async ({
    toastId = null,
    savePendingChanges = true,
  } = {}) => {
    if (signOutInProgressRef.current) return false;
    signOutInProgressRef.current = true;
    const signOutToast = toastId
      ? { id: toastId }
      : notify({
          variant: "loading",
          title: "Signing out...",
          description: savePendingChanges
            ? "Saving private financial data..."
            : "Closing your authenticated session...",
          persistent: true,
        });
    const updateSignOutToast = (variant, title, description, retryable = false) =>
      updateToast(signOutToast.id, {
        variant,
        title,
        description,
        duration: variant === "loading" ? undefined : 4500,
        persistent: variant === "loading",
        actionLabel: retryable ? "Retry Sign Out" : "",
        onAction: retryable
          ? async () => {
              await handleLogoutRef.current?.({
                toastId: signOutToast.id,
                savePendingChanges,
              });
              return false;
            }
          : null,
      });

    const setSignOutProgress = (status, description = status) => {
      setSignOutStatus(status);
      updateSignOutToast("loading", "Signing out...", description);
    };

    if (toastId) {
      updateSignOutToast(
        "loading",
        "Signing out...",
        savePendingChanges
          ? "Saving private financial data..."
          : "Closing your authenticated session...",
      );
    }

    try {
      if (savePendingChanges) {
        setSignOutProgress("Saving private financial data...");
        if (!(await flushPrivateFinancialData({ notifyError: false }))) {
          updateSignOutToast(
            "error",
            "Sign-out incomplete",
            "Private data could not be saved. Stay signed in and retry.",
            true,
          );
          return false;
        }

        setSignOutProgress("Saving workspace changes...");
        if (!(await flushWorkspace({ notifyError: false }))) {
          updateSignOutToast(
            "error",
            "Sign-out incomplete",
            "Workspace changes could not be saved. Stay signed in and retry.",
            true,
          );
          return false;
        }
      }

      setSignOutProgress("Signing out...", "Closing your authenticated session...");
      const { error } = await authClient.signOut();
      if (error) {
        updateSignOutToast(
          "error",
          "Sign-out incomplete",
          "Could not reach the auth server to revoke your session. Retry sign out.",
          true,
        );
        return false;
      }

      updateSignOutToast(
        "sync",
        "Signed out",
        "Your session was closed.",
      );
      return true;
    } catch {
      updateSignOutToast(
        "error",
        "Sign-out incomplete",
        "The auth server could not confirm sign-out. Retry sign out.",
        true,
      );
      return false;
    } finally {
      signOutInProgressRef.current = false;
      setSignOutStatus("");
    }
  };
  handleLogoutRef.current = handleLogout;

  return (
    <div
      className="min-h-screen flex flex-col overflow-x-clip bg-slate-50 font-sans text-textMain antialiased selection:bg-teal-500 selection:text-white"
      onClick={handleClick}
      onChange={handleChange}
      onSubmit={handleSubmit}
    >
      {workspaceError && user && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-50 p-6">
          <div className="max-w-md rounded-2xl bg-white p-8 text-center shadow-lg">
            <p className="text-sm text-rose-700" role="alert">
              {workspaceError}
            </p>
            <button
              type="button"
              onClick={() => setWorkspaceLoadAttempt((attempt) => attempt + 1)}
              className="mt-5 rounded-lg bg-teal-600 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-700"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => handleLogout({ savePendingChanges: false })}
              disabled={Boolean(signOutStatus)}
              className="ml-2 rounded-lg bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-200 disabled:cursor-wait disabled:opacity-70"
            >
              {signOutStatus || "Sign out"}
            </button>
          </div>
        </div>
      )}
      {((user &&
        !recoveryMode &&
        workspaceLoadedForUser === user.id &&
        !workspaceError) ||
        showDashboardBackdrop) && (
        <div
          aria-hidden={showDashboardBackdrop}
          className={
            showDashboardBackdrop ? "pointer-events-none select-none" : undefined
          }
        >
          <>
            <div className="sticky top-0 z-50">
              <Header
                clock={clock}
                user={user}
                onViewPayslip={viewCurrentPayslip}
                isSigningOut={Boolean(signOutStatus)}
                onLogout={handleLogout}
              />
              {user && privateFinancialDataStatus !== "ready" && (
                <div
                  className="flex flex-col gap-2 border-b border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 sm:flex-row sm:items-center sm:justify-between"
                  role="status"
                >
                  <span>
                    {privateFinancialDataStatus === "migration-required"
                      ? "Existing encrypted salary data needs a one-time migration. Enter your current passphrase in Settings; it will not be needed after migration."
                      : privateFinancialDataStatus === "error"
                        ? "Private financial data could not be loaded. It is not available for editing until the data can be loaded."
                        : privateFinancialDataStatus === "unavailable"
                          ? "Private financial storage is not configured. Legacy financial data will be preserved until it is available."
                          : "Private financial data is loading."}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      privateFinancialDataStatus === "migration-required"
                        ? (setActiveSettingsTab("general"),
                          setActiveModal("settingsModal"))
                        : retryWorkspaceLoad()
                    }
                    className="shrink-0 rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-semibold hover:bg-amber-100"
                  >
                    {privateFinancialDataStatus === "migration-required"
                      ? "Migrate data"
                      : "Retry loading"}
                  </button>
                </div>
              )}
            </div>
            {(attendancePunchError || workspaceDataWarning) && (
              <div
                className="flex flex-col gap-2 border-b border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 sm:flex-row sm:items-center sm:justify-between"
                role="status"
              >
                <div className="space-y-1">
                  {attendancePunchError && (
                    <p>
                      Attendance punch records could not be loaded. Time In and
                      Time Out are unavailable; other workspace features remain
                      usable. {attendancePunchError}
                    </p>
                  )}
                  {workspaceDataWarning && <p>{workspaceDataWarning}</p>}
                </div>
                {attendancePunchError && (
                  <button
                    type="button"
                    onClick={retryWorkspaceLoad}
                    className="shrink-0 rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-semibold hover:bg-amber-100"
                  >
                    Retry cloud data
                  </button>
                )}
              </div>
            )}
            {privateFinancialDataError && (
              <div
                className="border-b border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800"
                role="alert"
              >
                {privateFinancialDataError}
              </div>
            )}
            {workspaceSaveError && (
              <div
                className="flex flex-col gap-3 border-b border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800 sm:flex-row sm:items-center sm:justify-between"
                role="alert"
              >
                <span>{workspaceSaveError}</span>
                <div className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    onClick={() => setSaveRequest((request) => request + 1)}
                    className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 font-semibold hover:bg-rose-100"
                  >
                    Retry save
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (
                        await requestConfirmation({
                          title: "Reload cloud data?",
                          message:
                            "Reloading will discard unsynced changes. Continue only if you are sure you do not need them.",
                          confirmLabel: "Reload data",
                          variant: "warning",
                        })
                      ) {
                        window.location.reload();
                      }
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    Reload cloud data
                  </button>
                </div>
              </div>
            )}
            <FeatureErrorBoundary name="Dashboard">
              <Suspense
                fallback={
                  <div
                    className="flex min-h-[50vh] items-center justify-center text-sm text-slate-500"
                    role="status"
                  >
                    Loading your workspace...
                  </div>
                }
              >
                <DashboardContent
                  requestConfirmation={requestConfirmation}
                  page={page}
                  payslipHistoryNavigationRequest={
                    payslipHistoryNavigationRequest
                  }
                  monthTabs={monthTabs}
                  monthCarouselOffset={monthCarouselMotion?.offset ?? 0}
                  onMonthCarouselTransitionEnd={finishMonthCarouselMotion}
                  yearOptions={yearOptions}
                  onYearChange={changeYear}
                  calendarCells={calendarCells}
                  calendarRangeMode={calendarRangeMode}
                  calendarRangeStatus={calendarRangeStatus}
                  onCalendarRangeModeToggle={handleCalendarRangeModeToggle}
                  monthLabel={monthLabel}
                  monthValue={calendarPayrollMonth}
                  year={year}
                  selectedDate={selectedDate}
                  selectedCalendarRange={selectedCalendarRange}
                  leaveBalances={leaveBalances}
                  canClearShift={canClearSelectedShift}
                  canMarkAbsent={canMarkAbsent}
                  isTimedIn={Boolean(
                    activeTimeEntry &&
                    (activeTimeEntry.date === selectedDate || canTimeOut),
                  )}
                  canTimeIn={canTimeIn}
                  canTimeOut={canTimeOut}
                  earlyPunchWindowMinutes={earlyPunchWindowMinutes}
                  holidayPayEstimate={selectedHolidayPay}
                  estimatedEarnings={selectedEstimatedEarnings}
                  selectedDateIncentives={selectedDateIncentives}
                  onAddIncentive={addEmployeeIncentive}
                  dailyAllowance={selectedPayrollSettings.dailyAllowance}
                  holidayWorkedHours={selectedWorkedHours}
                  nightDifferentialPay={selectedNightDifferentialPay}
                  overtimePay={selectedOvertimePay}
                  overtimeCalculation={selectedOvertimeCalculation}
                  workHours={selectedPayrollCalculation.hours}
                  configuredDailyWage={selectedPayrollSettings.dailyWage}
                  onOpenHolidayPaySettings={() => {
                    setActiveSettingsTab("earnings");
                    setActiveModal("settingsModal");
                  }}
                  onTimeClockClick={handleTimeClockClick}
                  record={selectedRecordWithNightDifferential}
                  monthExpenses={financeExpenses}
                  expenses={expenses}
                  totalExpenses={financeTotalExpenses}
                  grossPay={financeGrossPay}
                  payrollDeductions={financePayrollDeductions}
                  pendingPayrollRecords={financePendingPayrollCount}
                  remaining={financeRemaining}
                  percentage={financePercentage}
                  netPay={financeNetPay}
                  totalHours={financeTotalHours}
                  financeTrackingScope={financeTrackingScope}
                  setFinanceTrackingScope={setFinanceTrackingScope}
                  financeCustomRange={financeCustomRange}
                  setFinanceCustomRange={setFinanceCustomRange}
                  financePeriodLabel={financePeriodLabel}
                  financeCutoffHistory={financeCutoffHistory}
                  financeActivePeriodOptions={financeActivePeriodOptions}
                  formatCurrency={formatCurrency}
                  expenseName={expenseName}
                  setExpenseName={setExpenseName}
                  expenseAmount={expenseAmount}
                  setExpenseAmount={setExpenseAmount}
                  expenseDate={expenseDate}
                  setExpenseDate={setExpenseDate}
                  expenseCategory={expenseCategory}
                  setExpenseCategory={setExpenseCategory}
                  expensePaymentMethod={expensePaymentMethod}
                  setExpensePaymentMethod={setExpensePaymentMethod}
                  expenseNote={expenseNote}
                  setExpenseNote={setExpenseNote}
                  editingExpenseId={editingExpenseId}
                  onEditExpense={editExpense}
                  onDuplicateExpense={duplicateExpense}
                  onCancelExpenseEdit={cancelExpenseEdit}
                  onDeleteExpense={deleteExpense}
                  employeeIncentives={availableEmployeeIncentives}
                  onDeleteIncentive={deleteEmployeeIncentive}
                  privateFinancialDataError={privateFinancialDataError}
                  workspaceLoading={workspaceLoading}
                  workspaceError={workspaceError}
                  workspaceSaveError={workspaceSaveError}
                  historicalPayslips={
                    privateFinancialDataStatus === "ready" ? historicalPayslips : []
                  }
                  payslipHistorySaving={payslipHistorySaving}
                  privateFinancialDataStatus={privateFinancialDataStatus}
                  onViewHistoricalPayslip={viewHistoricalPayslip}
                  onDeleteHistoricalPayslip={deleteHistoricalPayslip}
                  travelPlans={travelPlans}
                  today={manilaNow.date}
                  onCreateTravelPlan={createTravelPlan}
                  onUpdateTravelPlan={updateTravelPlan}
                  onCompleteTravelPlan={completeTravelPlan}
                  onDeleteTravelPlan={deleteTravelPlan}
                  onAddTravelExpense={addTravelExpense}
                  onUpdateTravelExpense={updateTravelExpense}
                  onDeleteTravelExpense={deleteTravelExpense}
                />
              </Suspense>
            </FeatureErrorBoundary>
            <ManualEntryModal
              key={`manual-${selectedDate}-${selectedCalendarRange?.startDate || ""}-${selectedCalendarRange?.endDate || ""}`}
              open={activeModal === "manualEntryModal"}
              selectedDate={selectedDate}
              selectedRange={selectedCalendarRange}
              initialEntryType={manualEntryInitialType}
              leaveBalances={leaveBalances}
              leaveTypes={leaveTypes}
              shiftTemplates={shiftTemplates}
              initialTimeIn={
                selectedAttendanceRecord.shiftStartTime ||
                selectedAttendanceRecord.workStartTime ||
                "06:00"
              }
              initialTimeOut={
                selectedAttendanceRecord.shiftEndTime ||
                selectedAttendanceRecord.workEndTime ||
                "14:00"
              }
            />
            <AssignShiftModal
              key={`shift-${selectedDate}-${selectedCalendarRange?.startDate || ""}-${selectedCalendarRange?.endDate || ""}`}
              open={activeModal === "assignShiftModal"}
              selectedDate={selectedDate}
              selectedRange={selectedCalendarRange}
              shiftTemplateCards={shiftTemplateCards}
              isCustomShiftActive={isCustomShiftActive}
              setIsCustomShiftActive={setIsCustomShiftActive}
              customShiftName={customShiftName}
              setCustomShiftName={setCustomShiftName}
              customShiftStart={customShiftStart}
              setCustomShiftStart={setCustomShiftStart}
              customShiftEnd={customShiftEnd}
              shiftTimeFormat={shiftTimeFormat}
              setCustomShiftEnd={setCustomShiftEnd}
              customBreakDuration={customBreakDuration}
              setCustomBreakDuration={setCustomBreakDuration}
              customBreakType={customBreakType}
              setCustomBreakType={setCustomBreakType}
              expectedPaidHours={(() => {
                const startTime =
                  normalizeShiftTime(customShiftStart, shiftTimeFormat);
                const endTime = normalizeShiftTime(
                  customShiftEnd,
                  shiftTimeFormat,
                );
                if (startTime === null || endTime === null) return null;
                const expectedPaidMinutes = getExpectedPaidMinutes({
                  startTime,
                  endTime,
                  breakDurationMinutes:
                    customBreakDuration.trim() === ""
                      ? null
                      : Number(customBreakDuration),
                  breakType: customBreakType,
                });
                return expectedPaidMinutes === null
                  ? null
                  : Number((expectedPaidMinutes / 60).toFixed(2));
              })()}
              editingShiftTemplateId={editingShiftTemplateId}
              selectedIcon={selectedIcon}
              setEditingShiftTemplateId={setEditingShiftTemplateId}
              selectedShiftTemplateName={
                selectedShiftTemplateData?.label ||
                selectedShiftTemplateData?.name
              }
              selectedShiftTemplateExpectedHours={
                selectedShiftTemplatePaidMinutes === null
                  ? null
                  : selectedShiftTemplatePaidMinutes / 60
              }
              selectedShiftTemplateIsRestDay={
                selectedShiftTemplateData?.id === "rest-day"
              }
              dailyWage={selectedPayrollSettings.dailyWage}
            />
            <GrantLeaveModal
              key={`leave-${selectedDate}`}
              open={activeModal === "grantLeaveModal"}
              balances={leaveBalances}
              selectedDate={selectedDate}
            />
            <PayslipModal
              open={activeModal === "payslipModal"}
              userName={user?.name}
              historicalPayslip={
                privateFinancialDataStatus === "ready"
                  ? activeHistoricalPayslip
                  : null
              }
              historicalPayslips={
                privateFinancialDataStatus === "ready" ? historicalPayslips : []
              }
              payslipArchivePeriods={
                privateFinancialDataStatus === "ready" ? payslipArchivePeriods : []
              }
              payslipPeriodOptions={payslipPeriodOptions}
              onPayslipPeriodChange={setSelectedPayslipPeriodEndDate}
              onArchivedPeriodSelect={(endDate) => {
                setActiveHistoricalPayslip(null);
                setSelectedPayslipPeriodEndDate(endDate);
              }}
              onHistoricalPayslipSelect={viewHistoricalPayslip}
              payrollPeriod={selectedPayslipPeriod}
              payrollPeriodSummary={selectedPayslipSummary}
              monthlyPayslipRange={monthlyPayslipRange}
              monthlyPayslipGross={monthlyPayslipGross}
              monthlyPayslipNet={monthlyPayslipNet}
              payrollEarningsBreakdown={selectedPayslipBreakdown}
              cutoffPayrollDeductions={selectedPayslipDeductions}
              payrollPeriodNetPay={selectedPayslipNetPay}
              payrollPeriodEarningsAvailable={isPayrollPeriodEarningsAvailable(
                privateFinancialDataStatus,
              )}
              pendingPayrollRecords={selectedPayslipPendingCount}
              dailyWage={dailyWage}
              formatCurrency={formatCurrency}
              canSavePayslip={privateFinancialDataStatus === "ready"}
              payslipAlreadySaved={Boolean(
                findPayslipSnapshot(
                  historicalPayslips,
                  user?.id,
                  selectedPayslipPeriod,
                ),
              )}
              payslipHistorySaving={payslipHistorySaving}
              onSavePayslipToHistory={savePayslipToHistory}
            />
            <FeatureErrorBoundary name="Settings">
              <Suspense fallback={null}>
                <SettingsModal
                  open={activeModal === "settingsModal"}
                  activeSettingsTab={activeSettingsTab}
                  holidays={holidays}
                  selectedLocality={selectedLocality}
                  holidayEligibilityConfirmed={holidayEligibilityConfirmed}
                  settingsBalances={settingsBalances}
                  dailyWage={dailyWage}
                  dailyAllowance={dailyAllowance}
                  overtimeMultiplier={overtimeMultiplier}
                  payrollSettings={privateFinancialSettings}
                  nightDifferential={nightDifferential}
                  payrollEffectiveDate={manilaNow.date}
                  shiftTemplates={shiftTemplates}
                  onDeleteAccount={deleteAccount}
                  accountDeletionLoading={accountDeletionLoading}
                  privateFinancialDataStatus={privateFinancialDataStatus}
                  privateFinancialDataError={privateFinancialDataError}
                  privateFinancialDataConflict={privateFinancialDataConflict}
                  privateFinancialDataSyncing={privateFinancialDataSyncing}
                  settingsRestoreRevision={settingsRestoreRevision}
                  settingsUndoing={settingsUndoing}
                  legacySalaryVaultAvailable={Boolean(legacySalaryVault)}
                  onMigrateLegacySalaryVault={migrateLegacySalaryVault}
                  onReloadPrivateFinancialData={retryWorkspaceLoad}
                  onCreateShiftTemplate={createShiftTemplateFromSettings}
                  onSetDefaultShiftTemplate={setDefaultShiftTemplate}
                  onDeleteShiftTemplate={deleteShiftTemplate}
                  onSettingsValidationError={(message) =>
                    showToast(message, "warning")
                  }
                  onSaveSettings={saveConfigurationSettings}
                />
              </Suspense>
            </FeatureErrorBoundary>
          </>
        </div>
      )}
      <ConfirmationDialog
        options={confirmation}
        onResolve={resolveConfirmation}
      />
      <AuthPage
        open={!authLoading && showAuthBackdrop}
        restoringSession={authLoading}
        recoveryMode={recoveryMode}
        onLoginStart={beginLoginToast}
        onLoginFailure={(message, retrySignIn) =>
          completeLoginToast({
            title: "Authentication failed",
            message,
            type: "error",
            actionLabel: "Retry Sign In",
            onAction: retrySignIn,
          })
        }
        onRecoveryComplete={() => {
          setRecoveryMode(false);
          addToast("Password updated successfully.", "success");
        }}
      />
    </div>
  );
}
