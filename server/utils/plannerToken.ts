import { createError, getHeader, getMethod, type H3Event } from "h3";
import { safeEqual } from "./safeCompare";
import { getClientIp } from "./clientIp";
import {
  evaluateToken,
  findTokenBySecret,
  LEGACY_TOKEN_ID,
  LEGACY_TOKEN_NAME,
  logIntegrationRequest,
  markTokenUsed,
  type IntegrationResult,
  type IntegrationScope,
} from "./integrationTokens";

const DENIED: Record<Exclude<IntegrationResult, "ok">, { status: number; message: string }> = {
  invalid: { status: 401, message: "Invalid token" },
  inactive: { status: 401, message: "Токен отключён" },
  expired: { status: 401, message: "Срок действия токена истёк" },
  ip: { status: 403, message: "Этот IP-адрес не разрешён для токена" },
  scope: { status: 403, message: "У токена нет доступа к этому разделу API" },
};

/**
 * Проверка Bearer-токена для /api/integration/* (маршруты публичны в middleware/auth.ts
 * и защищены только этим токеном).
 *
 * Принимается общий PLANNER_API_TOKEN или именованный токен из «Настройки → Course Planner 2».
 * scope — раздел API, на который у именованного токена должно быть право.
 */
export async function verifyPlannerToken(event: H3Event, scope?: IntegrationScope): Promise<void> {
  if (getMethod(event) === "OPTIONS") return;

  const authHeader = getHeader(event, "authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw createError({ statusCode: 401, message: "Unauthorized: Bearer token required" });
  }
  const secret = authHeader.substring(7).trim();
  const ip = getClientIp(event);
  const request = { method: getMethod(event), path: String(event.path || "").split("?")[0] || "", ip };
  // Сбой журнала не должен ломать интеграцию
  const log = (tokenId: string | null, tokenName: string | null, result: IntegrationResult) =>
    logIntegrationRequest({ ...request, tokenId, tokenName, result }).catch((e) =>
      console.error("[Integration] log failed:", e?.message || e),
    );

  const legacy = process.env.PLANNER_API_TOKEN;
  if (legacy && safeEqual(secret, legacy)) {
    await log(LEGACY_TOKEN_ID, LEGACY_TOKEN_NAME, "ok");
    return;
  }

  const token = secret ? await findTokenBySecret(secret) : null;
  const result: IntegrationResult = token ? evaluateToken(token, ip, scope) : "invalid";
  await log(token?.id ?? null, token?.name ?? null, result);
  if (result !== "ok") {
    throw createError({ statusCode: DENIED[result].status, message: DENIED[result].message });
  }
  await markTokenUsed(token!.id, ip).catch((e) => console.error("[Integration] usage update failed:", e?.message || e));
}
