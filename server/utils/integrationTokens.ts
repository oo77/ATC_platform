/**
 * Именованные API-токены внешних систем (Course Planner, 1С и т. д.) для /api/integration/*.
 *
 * Сам токен показывается один раз при создании; в БД — только SHA-256 и первые символы.
 * У каждого токена свои права (разделы API), срок действия, список разрешённых IP
 * и журнал обращений. Старый общий токен PLANNER_API_TOKEN продолжает работать (plannerToken.ts).
 */
import { createHash, randomBytes, randomUUID } from "crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { executeQuery } from "./db";

export const INTEGRATION_SCOPES = ["certificates", "courses", "instructors"] as const;
export type IntegrationScope = (typeof INTEGRATION_SCOPES)[number];

export const LOG_RESULTS = ["ok", "invalid", "inactive", "expired", "ip", "scope"] as const;
export type IntegrationResult = (typeof LOG_RESULTS)[number];

/** id записи журнала для общего токена PLANNER_API_TOKEN */
export const LEGACY_TOKEN_ID = "legacy";
export const LEGACY_TOKEN_NAME = "Основной токен (PLANNER_API_TOKEN)";

const PREFIX_LENGTH = 12;
const LOG_RETENTION_DAYS = 90;

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function generateToken(): { token: string; hash: string; prefix: string } {
  const token = `atc_${randomBytes(32).toString("hex")}`;
  return { token, hash: hashToken(token), prefix: token.slice(0, PREFIX_LENGTH) };
}

// ─── IP ─────────────────────────────────────────────────────────────────────

const cleanIp = (ip: string) => ip.trim().replace(/^::ffff:/i, "").replace(/^::1$/, "127.0.0.1").toLowerCase();

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    value = value * 256 + Number(p);
  }
  return value;
}

/** Запись списка: точный адрес (IPv4/IPv6) или подсеть IPv4 «10.0.0.0/24» */
export function isValidIpEntry(entry: string): boolean {
  const [address = "", bits, ...rest] = entry.trim().split("/");
  if (rest.length) return false;
  if (bits !== undefined) return ipv4ToInt(address) !== null && /^\d{1,2}$/.test(bits) && Number(bits) <= 32;
  return ipv4ToInt(cleanIp(address)) !== null || (/^[0-9a-f:]+$/i.test(address) && address.includes(":"));
}

export const parseIpList = (value: string | null | undefined) =>
  String(value || "").split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);

/** Пустой список — ограничения нет */
export function ipAllowed(ip: string, whitelist: string | null | undefined): boolean {
  const entries = parseIpList(whitelist);
  if (!entries.length) return true;
  const target = cleanIp(ip);
  const targetInt = ipv4ToInt(target);
  return entries.some((entry) => {
    const [address = "", bits] = entry.split("/");
    if (bits === undefined) return cleanIp(address) === target;
    const base = ipv4ToInt(address);
    if (base === null || targetInt === null) return false;
    const size = 2 ** (32 - Number(bits));
    return Math.floor(base / size) === Math.floor(targetInt / size);
  });
}

// ─── Проверка ───────────────────────────────────────────────────────────────

export interface TokenState {
  isActive: boolean;
  expiresAt: Date | null;
  scopes: string[];
  ipWhitelist: string | null;
}

/** Первая причина отказа или ok. scope не задан — подходит любой действующий токен */
export function evaluateToken(token: TokenState, ip: string, scope?: IntegrationScope, now = new Date()): IntegrationResult {
  if (!token.isActive) return "inactive";
  if (token.expiresAt && token.expiresAt.getTime() <= now.getTime()) return "expired";
  if (!ipAllowed(ip, token.ipWhitelist)) return "ip";
  if (scope && !token.scopes.includes(scope)) return "scope";
  return "ok";
}

// ─── Ввод из интерфейса ─────────────────────────────────────────────────────

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Дата в формате ГГГГ-ММ-ДД");

export const tokenInputSchema = z.object({
  name: z.string().trim().min(2, "Название — не короче 2 символов").max(100),
  description: z.string().trim().max(500).nullish(),
  scopes: z.array(z.enum(INTEGRATION_SCOPES)).min(1, "Отметьте хотя бы один раздел доступа"),
  /** Последний день действия; null — бессрочно */
  expiresAt: ymd.nullish(),
  ipWhitelist: z
    .string()
    .max(2000)
    .nullish()
    .refine((v) => parseIpList(v).every(isValidIpEntry), "Список IP: адреса или подсети вида 10.0.0.0/24"),
});

export const tokenPatchSchema = tokenInputSchema.partial().extend({ isActive: z.boolean().optional() });

export type TokenInput = z.infer<typeof tokenInputSchema>;
export type TokenPatch = z.infer<typeof tokenPatchSchema>;

/** Действует весь указанный день по времени сервера */
export const expiryFromDay = (day: string | null | undefined) => (day ? `${day} 23:59:59.999` : null);

// ─── База ───────────────────────────────────────────────────────────────────

export interface IntegrationToken extends TokenState {
  id: string;
  name: string;
  description: string | null;
  prefix: string;
  /** Последний день действия (yyyy-MM-dd по времени сервера) — для формы и подписи */
  expiresDay: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  lastUsedIp: string | null;
  useCount: number;
}

const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function mapToken(r: RowDataPacket): IntegrationToken {
  return {
    id: r.id,
    name: r.name,
    description: r.description ?? null,
    prefix: r.token_prefix,
    scopes: String(r.scopes || "").split(",").filter(Boolean),
    isActive: Boolean(r.is_active),
    expiresAt: r.expires_at ? new Date(r.expires_at) : null,
    expiresDay: r.expires_at ? dayOf(new Date(r.expires_at)) : null,
    ipWhitelist: r.ip_whitelist ?? null,
    createdAt: new Date(r.created_at),
    lastUsedAt: r.last_used_at ? new Date(r.last_used_at) : null,
    lastUsedIp: r.last_used_ip ?? null,
    useCount: Number(r.use_count) || 0,
  };
}

export async function listTokens(): Promise<IntegrationToken[]> {
  const rows = await executeQuery<RowDataPacket[]>("SELECT * FROM integration_api_tokens ORDER BY created_at DESC");
  return rows.map(mapToken);
}

export async function getToken(id: string): Promise<IntegrationToken | null> {
  const rows = await executeQuery<RowDataPacket[]>("SELECT * FROM integration_api_tokens WHERE id = ? LIMIT 1", [id]);
  return rows[0] ? mapToken(rows[0]) : null;
}

export async function findTokenBySecret(secret: string): Promise<IntegrationToken | null> {
  const rows = await executeQuery<RowDataPacket[]>("SELECT * FROM integration_api_tokens WHERE token_hash = ? LIMIT 1", [hashToken(secret)]);
  return rows[0] ? mapToken(rows[0]) : null;
}

export async function createToken(input: TokenInput, createdBy: string | null): Promise<{ id: string; token: string }> {
  const id = randomUUID();
  const secret = generateToken();
  await executeQuery(
    `INSERT INTO integration_api_tokens (id, name, description, token_hash, token_prefix, scopes, expires_at, ip_whitelist, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, input.name, input.description || null, secret.hash, secret.prefix, input.scopes.join(","),
      expiryFromDay(input.expiresAt), parseIpList(input.ipWhitelist).join("\n") || null, createdBy],
  );
  return { id, token: secret.token };
}

export async function updateToken(id: string, patch: TokenPatch): Promise<boolean> {
  const set: string[] = [];
  const params: unknown[] = [];
  const add = (column: string, value: unknown) => {
    set.push(`${column} = ?`);
    params.push(value);
  };
  if (patch.name !== undefined) add("name", patch.name);
  if (patch.description !== undefined) add("description", patch.description || null);
  if (patch.scopes !== undefined) add("scopes", patch.scopes.join(","));
  if (patch.expiresAt !== undefined) add("expires_at", expiryFromDay(patch.expiresAt));
  if (patch.ipWhitelist !== undefined) add("ip_whitelist", parseIpList(patch.ipWhitelist).join("\n") || null);
  if (patch.isActive !== undefined) add("is_active", patch.isActive ? 1 : 0);
  if (!set.length) return Boolean(await getToken(id));
  const result = await executeQuery<ResultSetHeader>(`UPDATE integration_api_tokens SET ${set.join(", ")} WHERE id = ?`, [...params, id]);
  return result.affectedRows > 0;
}

/** Новый секрет при тех же настройках; старый перестаёт действовать сразу */
export async function regenerateToken(id: string): Promise<string | null> {
  const secret = generateToken();
  const result = await executeQuery<ResultSetHeader>(
    "UPDATE integration_api_tokens SET token_hash = ?, token_prefix = ?, last_used_at = NULL, last_used_ip = NULL, use_count = 0 WHERE id = ?",
    [secret.hash, secret.prefix, id],
  );
  return result.affectedRows > 0 ? secret.token : null;
}

export async function deleteToken(id: string): Promise<boolean> {
  const result = await executeQuery<ResultSetHeader>("DELETE FROM integration_api_tokens WHERE id = ?", [id]);
  return result.affectedRows > 0;
}

export async function markTokenUsed(id: string, ip: string) {
  await executeQuery(
    "UPDATE integration_api_tokens SET last_used_at = NOW(3), last_used_ip = ?, use_count = use_count + 1, updated_at = updated_at WHERE id = ?",
    [ip.slice(0, 64), id],
  );
}

// ─── Журнал ─────────────────────────────────────────────────────────────────

// Маршруты публичны: перебор токенов не должен заполнять таблицу
const failures = new Map<string, { count: number; since: number }>();
const MAX_FAILURE_LOGS_PER_MINUTE = 20;

export function shouldLogFailure(ip: string, now = Date.now()): boolean {
  if (failures.size > 5000) failures.clear();
  const entry = failures.get(ip);
  if (!entry || now - entry.since > 60_000) {
    failures.set(ip, { count: 1, since: now });
    return true;
  }
  entry.count++;
  return entry.count <= MAX_FAILURE_LOGS_PER_MINUTE;
}

let lastCleanup = 0;

export async function logIntegrationRequest(entry: {
  tokenId: string | null;
  tokenName: string | null;
  method: string;
  path: string;
  ip: string;
  result: IntegrationResult;
}) {
  if (entry.result !== "ok" && !shouldLogFailure(entry.ip)) return;
  await executeQuery(
    "INSERT INTO integration_api_logs (token_id, token_name, method, path, ip, result) VALUES (?, ?, ?, ?, ?, ?)",
    [entry.tokenId, entry.tokenName, entry.method.slice(0, 10), entry.path.slice(0, 500), entry.ip.slice(0, 64), entry.result],
  );
  if (Date.now() - lastCleanup > 3_600_000) {
    lastCleanup = Date.now();
    await executeQuery(`DELETE FROM integration_api_logs WHERE at < NOW() - INTERVAL ${LOG_RETENTION_DAYS} DAY`);
  }
}

export async function listIntegrationLogs(q: { tokenId?: string; result?: string; page?: number; pageSize?: number }) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (q.tokenId) {
    where.push("token_id = ?");
    params.push(q.tokenId);
  }
  if (q.result === "failed") where.push("result <> 'ok'");
  else if (q.result && (LOG_RESULTS as readonly string[]).includes(q.result)) {
    where.push("result = ?");
    params.push(q.result);
  }
  const sql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const pageSize = Math.min(Math.max(Number(q.pageSize) || 25, 10), 100);
  const page = Math.max(Number(q.page) || 1, 1);
  const count = await executeQuery<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM integration_api_logs ${sql}`, params);
  const rows = await executeQuery<RowDataPacket[]>(
    `SELECT id, token_id, token_name, method, path, ip, result, at FROM integration_api_logs ${sql}
     ORDER BY at DESC, id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
    params,
  );
  return {
    total: Number(count[0]?.total) || 0,
    page,
    pageSize,
    entries: rows.map((r) => ({
      id: Number(r.id),
      tokenId: r.token_id ?? null,
      tokenName: r.token_name ?? null,
      method: r.method as string,
      path: r.path as string,
      ip: r.ip ?? null,
      result: r.result as IntegrationResult,
      at: new Date(r.at).toISOString(),
    })),
  };
}

/** Последнее успешное обращение по общему токену */
export async function legacyTokenUsage(): Promise<{ lastUsedAt: string | null; lastUsedIp: string | null }> {
  const rows = await executeQuery<RowDataPacket[]>(
    "SELECT at, ip FROM integration_api_logs WHERE token_id = ? AND result = 'ok' ORDER BY at DESC LIMIT 1",
    [LEGACY_TOKEN_ID],
  );
  return { lastUsedAt: rows[0] ? new Date(rows[0].at).toISOString() : null, lastUsedIp: rows[0]?.ip ?? null };
}
