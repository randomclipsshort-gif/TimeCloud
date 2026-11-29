import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Clock3, Eye, EyeOff } from "lucide-react";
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
  restoringSession = false,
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
  const authCardRef = useRef(null);
  const shouldAnimateAuthHeightRef = useRef(false);
  const [authCardHeight, setAuthCardHeight] = useState(null);
  const progressBarRef = useRef(null);
  const [completionStartWidth, setCompletionStartWidth] = useState("0px");
  const [sessionCardPhase, setSessionCardPhase] = useState(
    restoringSession ? "loading" : "hidden",
  );
  const wasRestoringSessionRef = useRef(restoringSession);

  useLayoutEffect(() => {
    if (restoringSession) {
      wasRestoringSessionRef.current = true;
      setSessionCardPhase("loading");
      return undefined;
    }
    if (!wasRestoringSessionRef.current) return undefined;
    wasRestoringSessionRef.current = false;
    const progressWidth =
      progressBarRef.current?.getBoundingClientRect().width;
    if (Number.isFinite(progressWidth)) {
      setCompletionStartWidth(`${progressWidth}px`);
    }
    setSessionCardPhase("complete");
    const fadeTimeout = window.setTimeout(
      () => setSessionCardPhase("fading"),
      520,
    );
    const hideTimeout = window.setTimeout(
      () => setSessionCardPhase("hidden"),
      870,
    );
    return () => {
      window.clearTimeout(fadeTimeout);
      window.clearTimeout(hideTimeout);
    };
  }, [restoringSession]);

  useEffect(() => {
    if (!open) return;
    setActiveTab(recoveryMode ? "set-password" : "login");
    setError("");
    setMessage("");
    setRegisterPassword("");
  }, [open, recoveryMode]);

  useLayoutEffect(() => {
    if (!shouldAnimateAuthHeightRef.current) return undefined;
    shouldAnimateAuthHeightRef.current = false;
    const card = authCardRef.current;
    if (!card) return undefined;
    const currentHeight = card.style.height;
    card.style.height = "auto";
    const nextHeight = card.getBoundingClientRect().height;
    card.style.height = currentHeight;
    card.getBoundingClientRect();
    setAuthCardHeight(nextHeight);
    const timeout = window.setTimeout(() => setAuthCardHeight(null), 350);
    return () => window.clearTimeout(timeout);
  }, [activeTab]);

  const switchTab = (tab) => {
    if (tab === activeTab) return;
    const card = authCardRef.current;
    if (card) {
      shouldAnimateAuthHeightRef.current = true;
      setAuthCardHeight(card.getBoundingClientRect().height);
    }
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
    const name = String(formData.get("name")).trim();
    const email = String(formData.get("email")).trim();
    const password = String(formData.get("password"));
    if (!name) {
      setError("Enter your display name.");
      return;
    }

    setLoading(true);
    setError("");
    try {
      const { data, error: signUpError } = await authClient.signUp.email({
        email,
        password,
        name,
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
  const showSessionCard = sessionCardPhase !== "hidden";
  const showAuthCard =
    open && (sessionCardPhase === "fading" || sessionCardPhase === "hidden");
  const sessionStatusVisible =
    restoringSession || sessionCardPhase === "complete";
  const showOverlay = open || restoringSession || showSessionCard;

  return (
    <>
      <div
        className={`fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/20 p-4 backdrop-blur-[6px] transition-opacity duration-300 ease-out motion-reduce:transition-none sm:p-6 ${showOverlay ? "opacity-100" : "pointer-events-none opacity-0"}`}
        role={showAuthCard ? "dialog" : sessionStatusVisible ? "status" : undefined}
        aria-modal={showAuthCard || undefined}
        aria-labelledby={
          showAuthCard
            ? "auth-title"
            : sessionStatusVisible
              ? "session-restoration-title"
              : undefined
        }
        aria-hidden={!showOverlay}
      >
        <div className="grid w-full max-w-[360px]">
          {showSessionCard && (
            <section
              className={`col-start-1 row-start-1 min-h-[178px] w-full max-w-[340px] justify-self-center self-center rounded-[14px] border border-[#E2E8F0] bg-white px-6 py-6 shadow-[0_24px_70px_rgba(15,23,42,0.16)] transition-[opacity,transform] duration-[350ms] ease-out motion-reduce:transition-none ${
                sessionCardPhase === "loading" ||
                sessionCardPhase === "complete"
                  ? "session-card-enter scale-100 opacity-100"
                  : "pointer-events-none scale-[0.98] opacity-0"
              }`}
              aria-hidden={!sessionStatusVisible}
            >
              <div className="flex flex-col items-center text-center">
                <div className="relative mb-4 flex h-11 w-11 items-center justify-center">
                  <span
                    className="absolute inset-0 animate-spin rounded-full border-2 border-slate-100 border-b-[#009966] motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-50 text-[#009966]">
                    <Clock3 size={12} strokeWidth={2.5} aria-hidden="true" />
                  </span>
                </div>
                <h2
                  id="session-restoration-title"
                  className="text-[14px] font-semibold tracking-tight text-slate-900"
                >
                  Restoring your secure session...
                </h2>
                <p className="mt-1 text-[12px] text-slate-500">
                  Checking for an active account session.
                </p>
                <div
                  className="relative mx-auto mt-4 h-[3px] w-32 overflow-hidden rounded-full bg-slate-100"
                  role="progressbar"
                  aria-label={
                    sessionCardPhase === "complete"
                      ? "Session check complete"
                      : "Session check in progress"
                  }
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={
                    sessionCardPhase === "complete" ? 100 : undefined
                  }
                >
                  <span
                    ref={progressBarRef}
                    className={`session-progress-indicator block h-full rounded-full bg-[#009966] ${
                      sessionCardPhase === "loading"
                        ? "session-progress-active"
                        : "session-progress-complete"
                    }`}
                    style={{
                      "--session-progress-start-width": completionStartWidth,
                    }}
                  />
                </div>
              </div>
            </section>
          )}
          {showAuthCard && (
            <section
              ref={authCardRef}
              className="auth-card-enter col-start-1 row-start-1 max-h-[95vh] w-full self-center overflow-y-auto rounded-xl border border-[#E2E8F0] bg-white p-7 shadow-[0_24px_70px_rgba(15,23,42,0.16)] transition-[height] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
              style={{
                height:
                  authCardHeight === null ? undefined : `${authCardHeight}px`,
                overflow: authCardHeight === null ? undefined : "hidden",
              }}
            >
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
              className="auth-panel-enter space-y-3"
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
              </div>
            </form>
          ) : (
            <form
              key="register"
              id="auth-panel-register"
              role="tabpanel"
              aria-labelledby="auth-tab-register"
              onSubmit={handleRegister}
              className="auth-panel-enter space-y-3"
            >
              <AuthField
                id="regName"
                name="name"
                label="Display name"
                autoComplete="name"
                required
                placeholder="Display name"
              />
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
          )}
        </div>
      </div>
    </>
  );
}