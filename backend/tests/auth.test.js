import test from "node:test";
import assert from "node:assert/strict";
import { getServerConfig } from "../src/config/config.js";
import {
  createAuth,
  deleteUserAppData,
  getAuthCookieAttributes,
} from "../src/services/auth.js";

test("auth cookies allow secure cross-site production sessions and keep localhost settings", () => {
  const sharedEnv = {
    MONGODB_URI: "mongodb://localhost:27017",
    MONGODB_DB_NAME: "timecloud",
    AUTH_SECRET: "a".repeat(32),
  };
  const productionConfig = getServerConfig({
    ...sharedEnv,
    APP_ORIGIN: "https://time-cloud.vercel.app",
    API_ORIGIN: "https://timecloud.onrender.com",
    NODE_ENV: "production",
  });
  assert.deepEqual(getAuthCookieAttributes(productionConfig), {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    path: "/",
  });
  assert.equal(
    Object.hasOwn(getAuthCookieAttributes(productionConfig), "domain"),
    false,
  );

  const localConfig = getServerConfig({
    ...sharedEnv,
    APP_ORIGIN: "http://localhost:5173",
    API_ORIGIN: "http://localhost:10000",
    NODE_ENV: "development",
  });
  assert.deepEqual(getAuthCookieAttributes(localConfig), {
    httpOnly: true,
    secure: false,
    sameSite: "lax",
    path: "/",
  });
});

const authEnv = {
  MONGODB_URI: "mongodb://localhost:27017",
  MONGODB_DB_NAME: "timecloud",
  AUTH_SECRET: "a".repeat(32),
  APP_ORIGIN: "http://localhost:5173",
  API_ORIGIN: "http://localhost:10000",
};

test("password reset email is disabled when SMTP is not configured", () => {
  const auth = createAuth({
    database: { collection: () => ({}) },
    env: authEnv,
    createTransport: () => {
      throw new Error("SMTP transport must not be created.");
    },
  });

  assert.equal(auth.options.emailAndPassword.sendResetPassword, undefined);
});

test("configured Resend credentials send reset email over HTTPS", async () => {
  const requests = [];
  const auth = createAuth({
    database: { collection: () => ({}) },
    env: {
      ...authEnv,
      RESEND_API_KEY: "re_test_key",
      RESEND_FROM: "TimeCloud <onboarding@resend.dev>",
    },
    createTransport: () => {
      throw new Error("Resend delivery must not use SMTP.");
    },
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return new Response(JSON.stringify({ id: "email-test-id" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });

  await auth.options.emailAndPassword.sendResetPassword({
    user: { email: "person@example.test" },
    url: "https://api.example.test/api/auth/reset-password/example-token",
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://api.resend.com/emails");
  assert.equal(requests[0].options.method, "POST");
  assert.equal(requests[0].options.headers.Authorization, "Bearer re_test_key");
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    from: "TimeCloud <onboarding@resend.dev>",
    to: ["person@example.test"],
    subject: "Reset your TimeCloud password",
    text: expectResetEmailText(),
  });
});

test("Resend rejection logs a sanitized provider reason", async () => {
  const originalError = console.error;
  const loggedErrors = [];
  console.error = (...args) => loggedErrors.push(args);
  const auth = createAuth({
    database: { collection: () => ({}) },
    env: {
      ...authEnv,
      RESEND_API_KEY: "re_test_key",
      RESEND_FROM: "TimeCloud <onboarding@resend.dev>",
    },
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          name: "validation_error",
          message:
            "Sender onboarding@resend.dev cannot send to person@example.test.",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      ),
  });

  try {
    await assert.rejects(
      auth.options.emailAndPassword.sendResetPassword({
        user: { email: "person@example.test" },
        url: "https://api.example.test/api/auth/reset-password/example-token",
      }),
      /status 400/,
    );
  } finally {
    console.error = originalError;
  }

  assert.equal(loggedErrors.length, 1);
  assert.deepEqual(loggedErrors[0][1], {
    provider: "resend",
    name: "Error",
    code: "RESEND_EMAIL_REJECTED",
    status: 400,
    providerCode: "validation_error",
    providerMessage:
      "Sender [email redacted] cannot send to [email redacted].",
  });
});

test("configured password reset emails use the supplied recipient and link", async () => {
  let transportUrl;
  let mail;
  const auth = createAuth({
    database: { collection: () => ({}) },
    env: {
      ...authEnv,
      SMTP_URL: "smtps://mail.example.test",
      SMTP_FROM: "TimeCloud <no-reply@example.test>",
    },
    createTransport: (url) => {
      transportUrl = url;
      return {
        async sendMail(message) {
          mail = message;
        },
      };
    },
  });

  await auth.options.emailAndPassword.sendResetPassword({
    user: { email: "person@example.test" },
    url: "https://api.example.test/api/auth/reset-password/example-token",
  });

  assert.equal(transportUrl, "smtps://mail.example.test");
  assert.equal(mail.from, "TimeCloud <no-reply@example.test>");
  assert.equal(mail.to, "person@example.test");
  assert.equal(mail.subject, "Reset your TimeCloud password");
  assert.match(mail.text, /https:\/\/api\.example\.test\/api\/auth\/reset-password\/example-token/);
});

function expectResetEmailText() {
  return "Use this link to reset the password for your TimeCloud account:\n\nhttps://api.example.test/api/auth/reset-password/example-token\n\nIf you did not request this, you can ignore this email.";
}

function createDatabase(initialDocuments = {}) {
  const collections = new Map(
    Object.entries(initialDocuments).map(([name, documents]) => [
      name,
      structuredClone(documents),
    ]),
  );
  const wrappers = new Map();
  const database = {
    sessionEnded: false,
    collection(name) {
      if (wrappers.has(name)) return wrappers.get(name);
      if (!collections.has(name)) collections.set(name, []);
      const documents = collections.get(name);
      const collection = {
        async deleteOne(filter) {
          const index = documents.findIndex((document) =>
            Object.entries(filter).every(([key, value]) => document[key] === value),
          );
          if (index >= 0) documents.splice(index, 1);
        },
        async deleteMany(filter) {
          for (let index = documents.length - 1; index >= 0; index -= 1) {
            if (
              Object.entries(filter).every(
                ([key, value]) => documents[index][key] === value,
              )
            ) {
              documents.splice(index, 1);
            }
          }
        },
        async findOne(filter) {
          return (
            documents.find((document) =>
              Object.entries(filter).every(
                ([key, value]) => document[key] === value,
              ),
            ) ?? null
          );
        },
      };
      wrappers.set(name, collection);
      return collection;
    },
    client: {
      startSession() {
        return {
          async withTransaction(operation) {
            await operation();
          },
          async endSession() {
            database.sessionEnded = true;
          },
        };
      },
    },
  };
  return database;
}

test("account cleanup removes only the target user's application documents", async () => {
  const database = createDatabase({
    workspaces: [
      { _id: "alice", data: {} },
      { _id: "bob", data: {} },
    ],
    attendance_punches: [
      { _id: "alice:2026-11-01", userId: "alice" },
      { _id: "bob:2026-11-01", userId: "bob" },
    ],
    private_salary_vault: [
      { _id: "alice", ciphertext: "encrypted" },
      { _id: "bob", ciphertext: "encrypted" },
    ],
    private_financial_data: [
      { _id: "alice", ciphertext: "encrypted" },
      { _id: "bob", ciphertext: "encrypted" },
    ],
  });

  await deleteUserAppData(database, "alice");

  assert.deepEqual(await database.collection("workspaces").findOne({ _id: "alice" }), null);
  assert.equal((await database.collection("workspaces").findOne({ _id: "bob" }))._id, "bob");
  assert.equal(
    (await database.collection("attendance_punches").findOne({ userId: "alice" })),
    null,
  );
  assert.equal(
    (await database.collection("private_salary_vault").findOne({ _id: "alice" })),
    null,
  );
  assert.equal(
    (await database.collection("private_financial_data").findOne({ _id: "alice" })),
    null,
  );
  assert.equal(
    (await database.collection("private_financial_data").findOne({ _id: "bob" }))._id,
    "bob",
  );
  assert.equal(database.sessionEnded, true);
});

test("account cleanup ends the MongoDB session when deletion fails", async () => {
  const database = createDatabase();
  database.collection("attendance_punches").deleteMany = async () => {
    throw new Error("database write failed");
  };

  await assert.rejects(deleteUserAppData(database, "alice"), /database write failed/);
  assert.equal(database.sessionEnded, true);
});
