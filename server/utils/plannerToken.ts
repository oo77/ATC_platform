import { createError, getHeader, getMethod, type H3Event } from "h3";
import { safeEqual } from "./safeCompare";

/**
 * Проверка Bearer-токена Course Planner (PLANNER_API_TOKEN) для /api/integration/*.
 * Эти маршруты публичны в middleware/auth.ts и защищены только этим токеном.
 */
export function verifyPlannerToken(event: H3Event): void {
  if (getMethod(event) === "OPTIONS") return;

  const authHeader = getHeader(event, "authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw createError({ statusCode: 401, message: "Unauthorized: Bearer token required" });
  }
  const expected = process.env.PLANNER_API_TOKEN;
  if (!expected) {
    throw createError({ statusCode: 500, message: "Server configuration error" });
  }
  if (!safeEqual(authHeader.substring(7), expected)) {
    throw createError({ statusCode: 401, message: "Invalid token" });
  }
}
