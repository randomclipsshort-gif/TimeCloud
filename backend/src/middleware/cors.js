import { ApiError } from "../services/apiService.js";

export function createCorsMiddleware(
  appOrigin,
  { allowLocalhostAliases = false } = {},
) {
  const allowedOrigins = new Set([appOrigin]);
  if (
    allowLocalhostAliases &&
    ["http://localhost:5173", "http://127.0.0.1:5173"].includes(appOrigin)
  ) {
    allowedOrigins.add("http://localhost:5173");
    allowedOrigins.add("http://127.0.0.1:5173");
  }

  return function corsMiddleware(request, response, next) {
    const origin = request.get("origin");
    response.vary("Origin");
    if (origin && !allowedOrigins.has(origin)) {
      if (request.method === "OPTIONS" || !["GET", "HEAD"].includes(request.method)) {
        next(new ApiError(403, "ORIGIN_REJECTED", "Cross-origin request rejected."));
        return;
      }
      next();
      return;
    }

    if (origin && allowedOrigins.has(origin)) {
      response.set("Access-Control-Allow-Origin", origin);
      response.set("Access-Control-Allow-Credentials", "true");
    }
    if (request.method === "OPTIONS") {
      response.set("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
      response.set(
        "Access-Control-Allow-Headers",
        request.get("access-control-request-headers") || "Content-Type, Authorization",
      );
      response.set("Access-Control-Max-Age", "600");
      response.status(204).end();
      return;
    }
    next();
  };
}
