/**
 * Сертификаты для Course Planner (GET /api/integration/certificates).
 *
 * Course Planner сам решает, кому и что можно скачать (статус договора, совпадение ФИО,
 * группы и дат), поэтому здесь отдаются только данные сертификата и признак наличия файла.
 * Связь с планером: study_groups.planner_group_id (группа) и students.pinfl (слушатель).
 */
import * as fs from "fs";
import * as path from "path";
import { executeQuery } from "./db";
import { findCertificateFile } from "./certificateFile";

export const MAX_INTEGRATION_CERTIFICATES = 5000;

export interface IntegrationCertificateFilters {
  plannerGroupIds?: string[];
  pinfls?: string[];
  search?: string;
  course?: string;
  /** Период обучения группы (пересечение), yyyy-MM-dd */
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
}

export interface IntegrationCertificate {
  id: string;
  number: string;
  status: "issued" | "revoked";
  issueDate: string | null;
  expiryDate: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
  student: { pinfl: string; fullName: string; organization: string | null };
  group: {
    id: string | null;
    code: string | null;
    plannerGroupId: string | null;
    startDate: string | null;
    endDate: string | null;
  };
  course: { name: string | null; code: string | null; hours: number | null };
}

const list = (v: unknown): string[] =>
  (Array.isArray(v) ? v : String(v ?? "").split(","))
    .map((s) => String(s).trim())
    .filter(Boolean);

const ymd = (v: unknown): string | null => {
  if (!v) return null;
  if (v instanceof Date) {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
  }
  const s = String(v);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
};

const isYmd = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

export function parseIntegrationFilters(q: Record<string, unknown>): IntegrationCertificateFilters {
  const limit = Number(q.limit);
  return {
    plannerGroupIds: list(q.plannerGroupIds).slice(0, 1000),
    pinfls: list(q.pinfls).filter((p) => /^\d{14}$/.test(p)).slice(0, 5000),
    search: q.search ? String(q.search).trim().slice(0, 200) : undefined,
    course: q.course ? String(q.course).trim().slice(0, 200) : undefined,
    dateFrom: isYmd(q.dateFrom) ? String(q.dateFrom) : undefined,
    dateTo: isYmd(q.dateTo) ? String(q.dateTo) : undefined,
    limit: Number.isFinite(limit) && limit > 0 ? Math.min(limit, MAX_INTEGRATION_CERTIFICATES) : MAX_INTEGRATION_CERTIFICATES,
  };
}

const SELECT = `
  SELECT
    ic.id, ic.certificate_number, ic.status, ic.issue_date, ic.expiry_date,
    ic.revoked_at, ic.revoke_reason,
    s.pinfl, s.full_name, COALESCE(o.name, s.organization) AS organization_name,
    g.id AS group_id, COALESCE(g.code, ic.group_code) AS group_code, g.planner_group_id,
    COALESCE(g.start_date, ic.group_start_date) AS group_start_date,
    COALESCE(g.end_date, ic.group_end_date) AS group_end_date,
    COALESCE(c.name, ic.course_name) AS course_name,
    COALESCE(c.code, ic.course_code) AS course_code,
    COALESCE(c.total_hours, ic.course_hours) AS course_hours
  FROM issued_certificates ic
  JOIN students s ON s.id = ic.student_id
  LEFT JOIN organizations o ON o.id = s.organization_id
  LEFT JOIN study_groups g ON g.id = ic.group_id
  LEFT JOIN courses c ON c.id = g.course_id
`;

/** WHERE и параметры. Без фильтра по группам или слушателям — пустой результат, а не вся база */
export function buildIntegrationWhere(f: IntegrationCertificateFilters): { where: string; params: unknown[] } | null {
  const scope: string[] = [];
  const params: unknown[] = [];

  if (f.plannerGroupIds?.length) {
    scope.push(`g.planner_group_id IN (${f.plannerGroupIds.map(() => "?").join(",")})`);
    params.push(...f.plannerGroupIds);
  }
  if (f.pinfls?.length) {
    scope.push(`s.pinfl IN (${f.pinfls.map(() => "?").join(",")})`);
    params.push(...f.pinfls);
  }
  if (!scope.length) return null;

  const where = [`(${scope.join(" OR ")})`];
  if (f.search) {
    where.push("(s.full_name LIKE ? OR ic.certificate_number LIKE ?)");
    params.push(`%${f.search}%`, `%${f.search}%`);
  }
  if (f.course) {
    where.push("(COALESCE(c.name, ic.course_name) LIKE ? OR COALESCE(c.code, ic.course_code) LIKE ?)");
    params.push(`%${f.course}%`, `%${f.course}%`);
  }
  if (f.dateFrom) {
    where.push("COALESCE(g.end_date, ic.group_end_date, ic.issue_date) >= ?");
    params.push(f.dateFrom);
  }
  if (f.dateTo) {
    where.push("COALESCE(g.start_date, ic.group_start_date, ic.issue_date) <= ?");
    params.push(f.dateTo);
  }
  return { where: where.join(" AND "), params };
}

export function mapIntegrationRow(r: any): IntegrationCertificate {
  return {
    id: r.id,
    number: r.certificate_number,
    status: r.status === "revoked" ? "revoked" : "issued",
    issueDate: ymd(r.issue_date),
    expiryDate: ymd(r.expiry_date),
    revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
    revokeReason: r.revoke_reason ?? null,
    student: { pinfl: r.pinfl, fullName: r.full_name, organization: r.organization_name ?? null },
    group: {
      id: r.group_id ?? null,
      code: r.group_code ?? null,
      plannerGroupId: r.planner_group_id ?? null,
      startDate: ymd(r.group_start_date),
      endDate: ymd(r.group_end_date),
    },
    course: { name: r.course_name ?? null, code: r.course_code ?? null, hours: r.course_hours != null ? Number(r.course_hours) : null },
  };
}

export async function findIntegrationCertificates(f: IntegrationCertificateFilters): Promise<IntegrationCertificate[]> {
  const built = buildIntegrationWhere(f);
  if (!built) return [];
  const limit = Math.min(f.limit || MAX_INTEGRATION_CERTIFICATES, MAX_INTEGRATION_CERTIFICATES);
  const rows = await executeQuery<any[]>(
    `${SELECT} WHERE ${built.where} ORDER BY ic.issue_date DESC, s.full_name ASC LIMIT ${limit}`,
    built.params,
  );
  return rows.map(mapIntegrationRow);
}

/** Строки сертификатов с путями к файлам — для отдачи PDF и архива */
export async function findCertificateFilesByIds(ids: string[]): Promise<Map<string, { number: string; status: string; filePath: string | null }>> {
  const out = new Map<string, { number: string; status: string; filePath: string | null }>();
  if (!ids.length) return out;
  const rows = await executeQuery<any[]>(
    `SELECT id, certificate_number, status, pdf_file_url, docx_file_url, source_type, import_source, original_file_url
     FROM issued_certificates WHERE id IN (${ids.map(() => "?").join(",")})`,
    ids,
  );
  for (const r of rows) out.set(r.id, { number: r.certificate_number, status: r.status, filePath: resolveCertificatePath(r) });
  return out;
}

/** PDF сертификата; у отсканированных (AI-импорт) — оригинальный файл */
export function resolveCertificatePath(r: any): string | null {
  if (r.source_type === "import" && (r.import_source === "ai_scan" || r.import_source === "ai")) {
    if (r.original_file_url) {
      const clean = String(r.original_file_url).replace(/^[\\/]+/, "");
      const abs = path.join(process.cwd(), clean);
      if (fs.existsSync(abs)) return abs;
    }
  }
  return findCertificateFile({
    pdfFileUrl: r.pdf_file_url,
    docxFileUrl: r.docx_file_url,
    certificateNumber: r.certificate_number,
  });
}

/** Путь внутри архива: без «..», абсолютных путей и запрещённых символов */
export function safeArchivePath(name: string): string | null {
  const parts = String(name)
    .replace(/\\/g, "/")
    .split("/")
    .map((p) => p.replace(/[:*?"<>|\x00-\x1f]/g, "_").trim())
    .filter((p) => p && p !== "." && p !== "..");
  if (!parts.length) return null;
  return parts.map((p) => p.slice(0, 120)).join("/");
}

export const CERTIFICATE_MIME: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};
