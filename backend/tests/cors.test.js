import test from "node:test";
import assert from "node:assert/strict";
import { createCorsMiddleware } from "../src/middleware/cors.js";

function runCors({ appOrigin, origin, method = "POST", allowLocalhostAliases }) {
  const headers = {};
  let nextError;
  let nextCalled = false;
  const request = {
    method,
    get(name) {
      return name.toLowerCase() === "origin" ? origin : undefined;
    },
  };
  const response = {
    vary(value) {
      headers.vary = value;
      return this;
    },
    set(name, value) {
      headers[name] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    },
  };
  const middleware = createCorsMiddleware(appOrigin, { allowLocalhostAliases });
  middleware(request, response, (error) => {
    nextCalled = true;
    nextError = error;
  });
  return { headers, nextCalled, nextError, response };
}

test("local CORS accepts the localhost and loopback Vite origins", () => {
  const result = runCors({
    appOrigin: "http://localhost:5173",
    origin: "http://127.0.0.1:5173",
    allowLocalhostAliases: true,
  });

  assert.equal(result.headers["Access-Control-Allow-Origin"], "http://127.0.0.1:5173");
  assert.equal(result.headers["Access-Control-Allow-Credentials"], "true");
  assert.equal(result.nextCalled, true);
  assert.equal(result.nextError, undefined);
});

test("local CORS does not allow loopback aliases when the option is disabled", () => {
  const result = runCors({
    appOrigin: "http://localhost:5173",
    origin: "http://127.0.0.1:5173",
  });

  assert.equal(result.nextCalled, true);
  assert.equal(result.nextError.status, 403);
});
