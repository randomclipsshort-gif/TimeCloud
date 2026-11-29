import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { betterAuth } from "better-auth";
import nodemailer from "nodemailer";
import { getServerConfig } from "../config/config.js";
import { CLIENT_IP_HEADER } from "../config/gateway.js";
import { getMongoDb } from "../config/mongodb.js";

function sanitizeProviderMessage(message) {
  if (typeof message !== "string") return undefined;
  return message
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[email redacted]")
    .replace(/\bre_[A-Za-z0-9_-]+\b/g, "[API key redacted]")
    .slice(0, 300);
}

export function getAuthCookieAttributes(config) {
  const isProduction = config.isProduction === true;
  const appHostname = new URL(config.appOrigin).hostname;
  const apiHostname = new URL(config.apiOrigin).hostname;
  const requiresCrossSiteCookies = appHostname !== apiHostname;
  return {
    httpOnly: true,
    secure: isProduction || config.apiOrigin.startsWith("https://"),
    sameSite: isProduction || requiresCrossSiteCookies ? "none" : "lax",
    path: "/",
  };
}

export async function deleteUserAppData(database, userId) {
  if (!database || typeof userId !== "string" || !userId) {
    throw new Error("A MongoDB database and user ID are required for deletion.");
  }
  const mongoSession = database.client.startSession();
  try {
    await mongoSession.withTransaction(async () => {
      await database
        .collection("workspaces")
        .deleteOne({ _id: userId }, { session: mongoSession });
      await database
        .collection("attendance_punches")
        .deleteMany({ userId }, { session: mongoSession });
      await database
        .collection("private_salary_vault")
        .deleteOne({ _id: userId }, { session: mongoSession });
      await database
        .collection("private_financial_data")
        .deleteOne({ _id: userId }, { session: mongoSession });

      const workspace = await database.collection("workspaces").findOne(
        { _id: userId },
        { session: mongoSession, projection: { _id: 1 } },
      );
      const punch = await database.collection("attendance_punches").findOne(
        { userId },
        { session: mongoSession, projection: { _id: 1 } },
      );
      const salaryVault = await database.collection("private_salary_vault").findOne(
        { _id: userId },
        { session: mongoSession, projection: { _id: 1 } },
      );
      const privateFinancialData = await database
        .collection("private_financial_data")
        .findOne(
          { _id: userId },
          { session: mongoSession, projection: { _id: 1 } },
        );
      if (workspace || punch || salaryVault || privateFinancialData) {
        throw new Error("Account data deletion could not be verified.");
      }
    });
  } finally {
    await mongoSession.endSession();
  }
}

export function createAuth({
  database,
  env = process.env,
  createTransport = nodemailer.createTransport,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!database) {
    throw new Error("A MongoDB database is required to initialize authentication.");
  }
  const config = getServerConfig(env);
  const cookieAttributes = getAuthCookieAttributes(config);
  let emailTransport;
  const sendMail = async ({ to, subject, url, purpose }) => {
    const text = `Use this link to ${purpose} for your TimeCloud account:\n\n${url}\n\nIf you did not request this, you can ignore this email.`;
    if (config.resendApiKey && config.resendFrom) {
      const response = await fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: config.resendFrom,
          to: [to],
          subject,
          text,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        const responseBody = await response.json().catch(() => null);
        const error = new Error(
          `Resend rejected the email request with status ${response.status}.`,
        );
        error.code = "RESEND_EMAIL_REJECTED";
        error.status = response.status;
        error.providerCode =
          typeof responseBody?.name === "string"
            ? responseBody.name.slice(0, 80)
            : undefined;
        error.providerMessage = sanitizeProviderMessage(
          responseBody?.message,
        );
        throw error;
      }
      return;
    }
    if (!config.smtpUrl || !config.smtpFrom) {
      throw new Error("Email delivery is not configured.");
    }

    emailTransport ??= createTransport(config.smtpUrl);
    await emailTransport.sendMail({
      from: config.smtpFrom,
      to,
      subject,
      text,
    });
  };
  const trustedOrigins = [config.appOrigin];
  if (!config.isProduction && config.appOrigin !== "http://localhost:5173") {
    trustedOrigins.push("http://localhost:5173");
  }
  if (!config.isProduction && config.appOrigin !== "http://127.0.0.1:5173") {
    trustedOrigins.push("http://127.0.0.1:5173");
  }
  const emailAndPassword = {
    enabled: true,
    requireEmailVerification: false,
    revokeSessionsOnPasswordReset: true,
  };
  if (
    (config.resendApiKey && config.resendFrom) ||
    (config.smtpUrl && config.smtpFrom)
  ) {
    emailAndPassword.sendResetPassword = async ({ user, url }) => {
      try {
        await sendMail({
          to: user.email,
          subject: "Reset your TimeCloud password",
          url,
          purpose: "reset the password",
        });
      } catch (error) {
        console.error("TimeCloud password-reset email delivery failed.", {
          provider: config.resendApiKey ? "resend" : "smtp",
          name: error instanceof Error ? error.name : "UnknownError",
          code: typeof error?.code === "string" ? error.code : undefined,
          status: Number.isInteger(error?.status) ? error.status : undefined,
          providerCode:
            typeof error?.providerCode === "string"
              ? error.providerCode
              : undefined,
          providerMessage:
            typeof error?.providerMessage === "string"
              ? error.providerMessage
              : undefined,
        });
        throw error;
      }
    };
  }

  return betterAuth({
    appName: "TimeCloud",
    baseURL: config.apiOrigin,
    basePath: "/api/auth",
    secret: config.secret,
    database: mongodbAdapter(database),
    trustedOrigins,
    emailAndPassword,
    session: {
      expiresIn: 60 * 60,
      updateAge: 15 * 60,
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: 60, max: 5 },
        "/request-password-reset": { window: 300, max: 3 },
      },
    },
    user: {
      deleteUser: {
        enabled: true,
        afterDelete: async (user) => {
          const userDatabase = await getMongoDb();
          await deleteUserAppData(userDatabase, user.id);
        },
      },
    },
    advanced: {
      cookiePrefix: "timecloud",
      useSecureCookies: cookieAttributes.secure,
      defaultCookieAttributes: cookieAttributes,
      ipAddress: {
        ipAddressHeaders: [CLIENT_IP_HEADER],
        ipv6Subnet: 64,
      },
    },
  });
}

let authPromise;

export async function getAuth() {
  if (!authPromise) {
    const pendingAuth = getMongoDb().then((database) => createAuth({ database }));
    authPromise = pendingAuth;
    pendingAuth.catch(() => {
      if (authPromise === pendingAuth) authPromise = null;
    });
  }
  return authPromise;
}