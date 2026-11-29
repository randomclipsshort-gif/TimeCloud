import { useEffect, useRef, useState } from "react";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Download,
  Eye,
  EyeOff,
  FileText,
  Settings,
} from "lucide-react";
import { authClient } from "../lib/authClient.js";

const fieldClassName =
  "h-10 w-full rounded-lg border border-[#E2E8F0] bg-white px-3 pr-10 text-[13px] text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-[#009966] focus:ring-2 focus:ring-[#009966]/10";

function getAuthErrorMessage(error, fallback) {
  return error?.message || fallback;
}

function getAuthToastMessage(error) {
  const code = String(error?.code || "").toUpperCase();
  const message = String(error?.message || "");
  if (
    error?.status === 429 ||
    code === "TOO_MANY_REQUESTS" ||
    code === "RATE_LIMITED" ||
    code === "RATE_LIMIT_EXCEEDED" ||
    /too many requests|rate limit/i.test(message)
  ) {
    return "Too many requests. Please try again later.";
  }
  if (code === "INVALID_EMAIL_OR_PASSWORD") {
    return "The email address or password was not accepted.";
  }
  if (code === "SESSION_NOT_ESTABLISHED") {
    return "The sign-in request did not establish an authenticated session.";
  }
  if (
    error?.name === "TypeError" ||
    /could not be reached|failed to fetch|network error/i.test(message)
  ) {
    return "The authentication server could not be reached.";
  }
  return "";
}

function AuthField({ id, label, type = "text", ...inputProps }) {
  const [passwordVisible, setPasswordVisible] = useState(false);
  const isPassword = type === "password";

  return (
    <div className="w-full">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={isPassword && passwordVisible ? "text" : type}
          className={fieldClassName}
          {...inputProps}
        />
        {isPassword && (
          <button
            type="button"
            className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-slate-400 transition hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#009966]"
            aria-label={passwordVisible ? "Hide password" : "Show password"}
            aria-pressed={passwordVisible}
            onClick={() => setPasswordVisible((visible) => !visible)}
          >
            {passwordVisible ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        )}
      </div>
    </div>
  );
}

function getManilaDate() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(new Date());
  const values = Object.fromEntries(
    parts.filter((part) => part.type !== "literal").map(({ type, value }) => [type, value]),
  );
  const year = Number(values.year);
  const month = Number(values.month) - 1;
  const day = Number(values.day);
  return {
    year,
    month,
    day,
    monthLabel: new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Manila",
      month: "long",
      year: "numeric",
    }).format(new Date(Date.UTC(year, month, day, 12))),
    clock: `${values.hour}:${values.minute} ${values.dayPeriod}`,
  };
}

function AuthDashboardPreview() {
  const { year, month, day, monthLabel, clock } = getManilaDate();
  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const attendanceDays = new Set([2, 4, 7, 9, 12, 15, 18, 21, 24, 27]);
  const calendarCells = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...Array.from({ length: daysInMonth }, (_, index) => index + 1),
  ];

  return (
    <div
      className="min-h-screen bg-slate-50 text-slate-800"
      aria-hidden="true"
    >
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex min-h-16 max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#009966] text-white">
              <Clock3 size={18} />
            </span>
            <div>
              <p className="text-sm font-bold leading-tight">TimeCloud</p>
              <p className="text-[10px] text-slate-500">Personal Time &amp; Financial Hub</p>
            </div>
          </div>
          <div className="hidden items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1 sm:flex">
            <span className="rounded-lg bg-[#009966] px-3 py-2 text-[11px] font-semibold text-white">
              Time &amp; Calendar Hub
            </span>
            <span className="px-3 py-2 text-[11px] font-medium text-slate-500">
              Quick Stats &amp; Finance Hub
            </span>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex h-8 items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 font-mono text-[11px] text-slate-600">
              <Clock3 size={13} className="text-[#009966]" />
              {clock} <span className="font-sans text-[10px]">PHT</span>
            </div>
            <span className="hidden h-8 items-center gap-1.5 rounded-lg bg-[#009966] px-3 text-[11px] font-semibold text-white md:flex">
              <FileText size={13} /> View Payslip
            </span>
            <span className="hidden h-8 w-8 items-center justify-center rounded-lg text-slate-400 sm:flex">
              <Download size={15} />
            </span>
            <span className="hidden h-8 w-8 items-center justify-center rounded-lg text-slate-400 sm:flex">
              <Settings size={15} />
            </span>
          </div>
        </div>
      </header>

      <nav className="mx-auto flex max-w-[1080px] justify-center px-4 pt-5 sm:pt-7">
        <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] font-semibold text-[#009966]">
          <CalendarDays size={14} />
          Time &amp; Calendar Hub
        </div>
      </nav>

      <main className="mx-auto grid w-full max-w-[1080px] grid-cols-1 gap-5 px-4 py-5 sm:px-6 sm:py-7 lg:grid-cols-[300px_minmax(0,1fr)]">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="mb-5 flex items-center justify-between border-b border-slate-100 pb-4">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-[#009966]">
                Selected Day
              </p>
              <h2 className="mt-1 text-base font-semibold">Attendance Breakdown</h2>
            </div>
            <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-medium text-slate-500">
              {year}-{String(month + 1).padStart(2, "0")}-{String(day).padStart(2, "0")}
            </span>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="rounded bg-slate-200/70 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-600">
                Regular Workday
              </span>
              <span className="text-[10px] font-semibold text-[#009966]">100% + OT</span>
            </div>
            <p className="text-sm font-semibold">Standard Shift Day</p>
            <p className="mt-1 text-[11px] text-slate-500">Attendance summary</p>
          </div>
          <div className="mt-4 rounded-xl border border-emerald-100 bg-emerald-50/60 p-4">
            <div className="mb-3 flex items-center justify-between border-b border-emerald-100 pb-3">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-emerald-900">
                Estimated Daily Earnings
              </span>
              <span className="text-sm font-bold text-[#009966]">₱—</span>
            </div>
            <div className="space-y-2 text-[11px] text-slate-500">
              <div className="flex justify-between"><span>Base Daily Wage</span><span>—</span></div>
              <div className="flex justify-between"><span>Overtime</span><span>—</span></div>
              <div className="flex justify-between"><span>Penalty</span><span>—</span></div>
            </div>
          </div>
          <div className="mt-4 flex gap-2">
            <span className="rounded-lg bg-[#009966] px-4 py-2 text-[11px] font-semibold text-white">Time In</span>
            <span className="rounded-lg border border-slate-200 px-4 py-2 text-[11px] font-semibold text-slate-500">Time Out</span>
          </div>
        </section>

        <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-[#009966]">
                Your schedule
              </p>
              <h2 className="mt-1 text-lg font-semibold">{monthLabel}</h2>
            </div>
            <div className="flex items-center gap-1">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-400"><ChevronLeft size={15} /></span>
              <span className="rounded-lg bg-[#009966] px-3 py-2 text-[10px] font-semibold text-white">Today</span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-400"><ChevronRight size={15} /></span>
            </div>
          </div>
          <div className="grid grid-cols-7 border-b border-slate-100 pb-2 text-center text-[10px] font-semibold text-slate-400">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((weekday) => (
              <span key={weekday}>{weekday}</span>
            ))}
          </div>
          <div className="mt-2 grid grid-cols-7 gap-1.5 sm:gap-2">
            {calendarCells.map((date, index) => (
              <div
                key={`${date || "blank"}-${index}`}
                className={`flex min-h-[45px] flex-col items-center justify-center rounded-lg text-[11px] sm:min-h-[54px] ${
                  date === day
                    ? "bg-[#009966] font-semibold text-white"
                    : date
                      ? "border border-slate-100 bg-white text-slate-600"
                      : ""
                }`}
              >
                {date && (
                  <>
                    <span>{date}</span>
                    {attendanceDays.has(date) && (
                      <span className={`mt-1 h-1 w-1 rounded-full ${date === day ? "bg-white" : "bg-[#009966]"}`} />
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-3 border-t border-slate-100 pt-4 text-[10px] text-slate-500">
            <span className="flex items-center gap-1.5"><i className="h-1.5 w-1.5 rounded-full bg-[#009966]" /> Workday</span>
            <span className="flex items-center gap-1.5"><i className="h-1.5 w-1.5 rounded-full bg-indigo-400" /> Leave</span>
            <span className="flex items-center gap-1.5"><i className="h-1.5 w-1.5 rounded-full bg-amber-400" /> Holiday</span>
          </div>
        </section>
      </main>
    </div>
  );
}

function PasswordStrength({ password }) {
  const score = [
    password.length >= 8,
    /[a-z]/.test(password) && /[A-Z]/.test(password),
    /\d/.test(password),
    /[^A-Za-z0-9]/.test(password),
  ].filter(Boolean).length;
  const levels = ["", "Weak", "Fair", "Good", "Strong"];
  const segmentColor =
    score < 2 ? "bg-rose-400" : score < 3 ? "bg-amber-400" : score < 4 ? "bg-lime-500" : "bg-[#009966]";

  return (
    <div className="pt-1" aria-live="polite">
      <div className="grid grid-cols-4 gap-1.5" role="meter" aria-label="Password strength" aria-valuemin={0} aria-valuemax={4} aria-valuenow={score}>
        {[0, 1, 2, 3].map((segment) => (
          <span
            key={segment}
            className={`h-0.5 rounded-full ${segment < score ? segmentColor : "bg-slate-200"}`}
          />
        ))}
      </div>
      {password && <p className="mt-1 text-[10px] text-slate-400">{levels[score]}</p>}
    </div>
  );
}

export default function AuthPage({
  open,
  showPreview = false,
  recoveryMode = false,
  onRecoveryComplete,
  onLoginStart,
  onLoginFailure,
}) {
  const [activeTab, setActiveTab] = useState("login");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [registerPassword, setRegisterPassword] = useState("");
  const loginFormRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab(recoveryMode ? "set-password" : "login");
    setError("");
    setMessage("");
    setRegisterPassword("");
  }, [open, recoveryMode]);

  const switchTab = (tab) => {
    setActiveTab(tab);
    setError("");
    setMessage("");
    if (tab !== "register") setRegisterPassword("");
  };

  const handleLogin = async (event) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const email = String(formData.get("email")).trim();
    const password = String(formData.get("password"));
    setLoading(true);
    setError("");
    onLoginStart?.(email);
    try {
      const { error: signInError } = await authClient.signIn.email({ email, password });
      if (signInError) {
        const message = getAuthErrorMessage(
          signInError,
          "Sign in failed. Try again.",
        );
        setError(message);
        onLoginFailure?.(getAuthToastMessage(signInError), () => {
          loginFormRef.current?.requestSubmit();
          return false;
        });
      }
    } catch (signInError) {
      const message = getAuthErrorMessage(
        signInError,
        "Sign in failed because the authentication service could not be reached. Try again.",
      );
      setError(message);
      onLoginFailure?.(getAuthToastMessage(signInError), () => {
        loginFormRef.current?.requestSubmit();
        return false;
      });
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (event) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const email = String(formData.get("email")).trim();
    const password = String(formData.get("password"));

    setLoading(true);
    setError("");
    try {
      const { data, error: signUpError } = await authClient.signUp.email({
        email,
        password,
        name: email.split("@")[0],
      });
      if (signUpError) {
        setError(getAuthErrorMessage(signUpError, "Registration failed. Try again."));
        return;
      }
      if (!data?.token) {
        setMessage("Your account was created. Sign in to continue.");
      }
    } catch (signUpError) {
      setError(getAuthErrorMessage(
        signUpError,
        "Registration failed because the authentication service could not be reached. Try again.",
      ));
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordReset = async (event) => {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("email")).trim();
    setLoading(true);
    setError("");
    try {
      const { error: resetError } = await authClient.requestPasswordReset({
        email,
        redirectTo: new URL(
          window.location.pathname,
          window.location.origin,
        ).toString(),
      });
      if (resetError) {
        setError(
          resetError.code === "RESET_PASSWORD_DISABLED"
            ? "Password reset email is not configured. Please contact support."
            : getAuthErrorMessage(
                resetError,
                "The reset link could not be sent. Please try again.",
              ),
        );
        return;
      }
      setMessage("If an account exists for that email, a password reset link has been sent.");
    } catch (resetError) {
      setError(getAuthErrorMessage(
        resetError,
        "Password reset could not be requested because the authentication service is unavailable.",
      ));
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordUpdate = async (event) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const password = String(formData.get("password"));
    const confirmation = String(formData.get("confirmPassword"));
    if (password !== confirmation) {
      setError("The passwords do not match.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const token =
        new URLSearchParams(window.location.search).get("token") ||
        new URLSearchParams(window.location.hash.slice(1)).get("token");
      if (!token) {
        setError("This password reset link is invalid or has expired. Request a new one.");
        return;
      }
      const { error: updateError } = await authClient.resetPassword({
        newPassword: password,
        token,
      });
      if (updateError) {
        setError(updateError.message);
        return;
      }
      setMessage("Password updated successfully.");
      window.history.replaceState({}, "", window.location.pathname);
      onRecoveryComplete?.();
    } catch {
      setError("Password could not be updated because the authentication service is unavailable.");
    } finally {
      setLoading(false);
    }
  };

  const isLogin = activeTab === "login";
  const isRecovery = activeTab === "recover";

  return (
    <>
      {showPreview && <AuthDashboardPreview />}
      <div
        className={`fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/20 p-4 backdrop-blur-[6px] transition-opacity duration-200 sm:p-6 ${open ? "opacity-100" : "pointer-events-none invisible opacity-0"}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-title"
        aria-hidden={!open}
      >
        <section className="max-h-[95vh] w-full max-w-[360px] overflow-y-auto rounded-xl border border-[#E2E8F0] bg-white p-7 shadow-[0_24px_70px_rgba(15,23,42,0.16)]">
          <div className="mb-5 text-center">
            <div className="mx-auto mb-3 flex h-9 w-9 items-center justify-center rounded-[9px] bg-[#009966] text-white">
              <Clock3 size={17} strokeWidth={2.2} aria-hidden="true" />
            </div>
            <h2 id="auth-title" className="text-[17px] font-semibold tracking-tight text-slate-900">
              TimeCloud
            </h2>
            <p className="mt-1 whitespace-nowrap text-[11px] text-slate-500">
              {recoveryMode
                ? "Choose a new password for your account"
                : isRecovery
                  ? "We'll send you a secure reset link"
                  : isLogin
                    ? "Sign in to unlock your workspace"
                    : "Create your private workspace"}
            </p>
          </div>

          {!recoveryMode && !isRecovery && (
            <div className="mb-4 flex border-b border-slate-100" role="tablist" aria-label="Account access">
              {[
                { id: "login", label: "Sign In" },
                { id: "register", label: "Register" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  id={`auth-tab-${tab.id}`}
                  aria-selected={activeTab === tab.id}
                  aria-controls={`auth-panel-${tab.id}`}
                  onClick={() => switchTab(tab.id)}
                  className={`h-9 flex-1 border-b-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#009966] ${
                    activeTab === tab.id
                      ? "border-[#009966] font-semibold text-[#009966]"
                      : "border-transparent font-medium text-slate-400 hover:text-slate-600"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}

          {error && (
            <p className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700" role="alert">
              {error}
            </p>
          )}
          {message && (
            <p className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800" role="status">
              {message}
            </p>
          )}

          {recoveryMode ? (
            <form key="set-password" onSubmit={handlePasswordUpdate} className="space-y-3">
              <AuthField
                id="newPassword"
                name="password"
                label="New password"
                type="password"
                autoComplete="new-password"
                minLength={8}
                required
                placeholder="New password"
              />
              <AuthField
                id="confirmPassword"
                name="confirmPassword"
                label="Confirm password"
                type="password"
                autoComplete="new-password"
                minLength={8}
                required
                placeholder="Confirm password"
              />
              <button type="submit" disabled={loading} className="h-10 w-full rounded-lg bg-[#009966] text-xs font-semibold text-white transition hover:bg-[#00855a] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009966] focus-visible:ring-offset-2 disabled:opacity-60">
                {loading ? "Updating..." : "Update password"}
              </button>
            </form>
          ) : isRecovery ? (
            <form key="recover" onSubmit={handlePasswordReset} className="space-y-3">
              <AuthField
                id="recoveryEmail"
                name="email"
                label="Email address"
                type="email"
                autoComplete="email"
                required
                placeholder="Email address"
              />
              <button type="submit" disabled={loading} className="h-10 w-full rounded-lg bg-[#009966] text-xs font-semibold text-white transition hover:bg-[#00855a] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009966] focus-visible:ring-offset-2 disabled:opacity-60">
                {loading ? "Sending..." : "Send reset link"}
              </button>
              <button type="button" onClick={() => switchTab("login")} className="w-full pt-1 text-center text-[11px] font-medium text-slate-400 transition hover:text-[#009966] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009966]">
                Back to sign in
              </button>
            </form>
          ) : isLogin ? (
            <form
              key="login"
              id="auth-panel-login"
              ref={loginFormRef}
              role="tabpanel"
              aria-labelledby="auth-tab-login"
              onSubmit={handleLogin}
              className="space-y-3"
            >
              <AuthField
                id="loginEmail"
                name="email"
                label="Email address"
                type="email"
                autoComplete="email"
                required
                placeholder="Email address"
              />
              <AuthField
                id="loginPassword"
                name="password"
                label="Password"
                type="password"
                autoComplete="current-password"
                required
                placeholder="Password"
              />
              <button
                type="submit"
                disabled={loading}
                className="h-10 w-full rounded-lg bg-[#009966] text-xs font-semibold text-white transition hover:bg-[#00855a] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009966] focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
              >
                {loading ? "Signing in..." : "Unlock"}
              </button>
              <div className="pt-1 text-center" role="note">
                <p className="text-[11px] font-medium text-slate-400">
                  Forgot password? Temporarily unavailable.
                </p>
                <p className="mt-1 text-[10px] leading-relaxed text-slate-400">
                  Password reset is paused while email delivery is being set up.
                  Please remember your password and keep it stored securely.
                </p>
              </div>
            </form>
          ) : (
            <form
              key="register"
              id="auth-panel-register"
              role="tabpanel"
              aria-labelledby="auth-tab-register"
              onSubmit={handleRegister}
              className="space-y-3"
            >
              <AuthField
                id="regEmail"
                name="email"
                label="Email address"
                type="email"
                autoComplete="email"
                required
                placeholder="Email address"
              />
              <div>
                <AuthField
                  id="regPassword"
                  name="password"
                  label="Password"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  placeholder="Create a password"
                  value={registerPassword}
                  onChange={(event) => setRegisterPassword(event.target.value)}
                />
                <PasswordStrength password={registerPassword} />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="h-10 w-full rounded-lg bg-[#009966] text-xs font-semibold text-white transition hover:bg-[#00855a] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009966] focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
              >
                {loading ? "Creating account..." : "Create account"}
              </button>
            </form>
          )}
        </section>
      </div>
    </>
  );
}