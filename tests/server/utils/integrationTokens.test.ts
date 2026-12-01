import { beforeEach, describe, expect, it, vi } from "vitest";
import type { H3Event } from "h3";

// Имитация таблицы токенов и журнала
const db = vi.hoisted(() => ({ token: null as Record<string, unknown> | null, logs: [] as unknown[][], used: 0 }));

vi.mock("../../../server/utils/db", () => ({
  executeQuery: vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("WHERE token_hash")) return db.token && db.token.token_hash === params[0] ? [db.token] : [];
    if (sql.startsWith("INSERT INTO integration_api_logs")) db.logs.push(params);
    if (sql.startsWith("UPDATE integration_api_tokens")) db.used++;
    return [];
  }),
}));

// h3 есть только внутри nitropack — в тестах подменяются используемые функции
vi.mock("h3", () => ({
  createError: (e: { statusCode: number; message: string }) => Object.assign(new Error(e.message), e),
  getHeader: (event: any, name: string) => event.node.req.headers[name],
  getRequestHeader: (event: any, name: string) => event.node.req.headers[name],
  getRequestIP: () => "unknown",
  getMethod: (event: any) => event.method,
}));

import {
  evaluateToken, expiryFromDay, generateToken, hashToken, ipAllowed, isValidIpEntry, shouldLogFailure, tokenInputSchema,
} from "../../../server/utils/integrationTokens";
import { verifyPlannerToken } from "../../../server/utils/plannerToken";

const state = { isActive: true, expiresAt: null, scopes: ["certificates"], ipWhitelist: null };

describe("токен", () => {
  it("секрет случайный, в базу идут только хеш и начало", () => {
    const a = generateToken();
    expect(a.token).toMatch(/^atc_[0-9a-f]{64}$/);
    expect(a.hash).toBe(hashToken(a.token));
    expect(a.prefix).toBe(a.token.slice(0, 12));
    expect(generateToken().token).not.toBe(a.token);
  });

  it("список IP: точный адрес, подсеть, ::ffff:", () => {
    expect(ipAllowed("1.2.3.4", null)).toBe(true);
    expect(ipAllowed("::ffff:10.0.0.7", "10.0.0.0/24")).toBe(true);
    expect(ipAllowed("10.0.1.7", "10.0.0.0/24")).toBe(false);
    expect(ipAllowed("195.158.1.1", "10.0.0.0/24\n195.158.1.1")).toBe(true);
    expect(ipAllowed("unknown", "10.0.0.1")).toBe(false);
    expect(isValidIpEntry("10.0.0.0/33")).toBe(false);
    expect(isValidIpEntry("300.1.1.1")).toBe(false);
    expect(isValidIpEntry("2001:db8::1")).toBe(true);
  });

  it("причины отказа: отключён, истёк, IP, раздел", () => {
    expect(evaluateToken(state, "1.1.1.1", "certificates")).toBe("ok");
    expect(evaluateToken({ ...state, isActive: false }, "1.1.1.1")).toBe("inactive");
    expect(evaluateToken({ ...state, expiresAt: new Date("2026-01-01") }, "1.1.1.1", undefined, new Date("2026-01-02"))).toBe("expired");
    expect(evaluateToken({ ...state, ipWhitelist: "2.2.2.2" }, "1.1.1.1")).toBe("ip");
    expect(evaluateToken(state, "1.1.1.1", "instructors")).toBe("scope");
  });

  it("проверка формы", () => {
    const ok = tokenInputSchema.safeParse({ name: "Course Planner", scopes: ["certificates"], expiresAt: null, ipWhitelist: "" });
    expect(ok.success).toBe(true);
    expect(tokenInputSchema.safeParse({ name: "x", scopes: ["certificates"] }).success).toBe(false);
    expect(tokenInputSchema.safeParse({ name: "CP", scopes: [] }).success).toBe(false);
    expect(tokenInputSchema.safeParse({ name: "CP", scopes: ["admin"] }).success).toBe(false);
    expect(tokenInputSchema.safeParse({ name: "CP", scopes: ["courses"], ipWhitelist: "abc" }).success).toBe(false);
    expect(expiryFromDay("2026-12-31")).toBe("2026-12-31 23:59:59.999");
    expect(expiryFromDay(null)).toBeNull();
  });

  it("поток неверных токенов с одного адреса не заполняет журнал", () => {
    const logged = Array.from({ length: 50 }, () => shouldLogFailure("9.9.9.9", 1000)).filter(Boolean).length;
    expect(logged).toBe(20);
    expect(shouldLogFailure("9.9.9.9", 70_000)).toBe(true);
  });
});

describe("verifyPlannerToken", () => {
  const event = (token: string | null, ip = "5.5.5.5") =>
    ({
      method: "GET",
      path: "/api/integration/certificates?x=1",
      node: { req: { method: "GET", headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "x-forwarded-for": ip }, socket: {} } },
      context: {},
    }) as unknown as H3Event;

  beforeEach(() => {
    db.token = null;
    db.logs = [];
    db.used = 0;
    process.env.PLANNER_API_TOKEN = "legacy-secret";
  });

  const row = (secret: string, over: Record<string, unknown> = {}) => ({
    id: "t1", name: "CP", token_hash: hashToken(secret), token_prefix: "atc_", scopes: "certificates",
    is_active: 1, expires_at: null, ip_whitelist: null, created_at: new Date(), ...over,
  });

  it("без токена и с чужим токеном — 401", async () => {
    await expect(verifyPlannerToken(event(null))).rejects.toMatchObject({ statusCode: 401 });
    await expect(verifyPlannerToken(event("nope", "6.6.6.6"))).rejects.toMatchObject({ statusCode: 401 });
  });

  it("старый общий токен продолжает работать", async () => {
    await expect(verifyPlannerToken(event("legacy-secret"), "instructors")).resolves.toBeUndefined();
    expect(db.logs[0]).toContain("legacy");
  });

  it("отключённый общий токен (пустое значение) не принимает пустой Bearer", async () => {
    process.env.PLANNER_API_TOKEN = "";
    await expect(verifyPlannerToken(event("legacy-secret", "7.7.7.7"))).rejects.toMatchObject({ statusCode: 401 });
    await expect(verifyPlannerToken(event(" ", "7.7.7.8"))).rejects.toMatchObject({ statusCode: 401 });
  });

  it("именованный токен: свой раздел — да и отметка использования, чужой — 403", async () => {
    db.token = row("named");
    await verifyPlannerToken(event("named"), "certificates");
    expect(db.used).toBe(1);
    await expect(verifyPlannerToken(event("named", "8.8.8.8"), "courses")).rejects.toMatchObject({ statusCode: 403 });
    expect(db.used).toBe(1);
    // путь пишется без параметров запроса
    expect(db.logs[0]).toContain("/api/integration/certificates");
  });
});
