/**
 * Репозиторий для работы с шаблонами сертификатов
 */

import { executeQuery, executeTransaction } from "../utils/db";
import {
  isCertificateNumberReserved,
  pickCertificateNumber,
  reserveCertificateNumber,
  withNumberingLock,
  type CertificateNumberingMode,
} from "../utils/certificateNumbering";
import { v4 as uuidv4 } from "uuid";
import { getAcademicHourMinutes } from "../utils/academicHours";
import type {
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";
import type {
  CertificateTemplate,
  CertificateTemplateData,
  CreateCertificateTemplateInput,
  UpdateCertificateTemplateInput,
  VariableMapping,
  QRSettings,
  IssuedCertificate,
  IssueCertificateInput,
  IssueWarning,
  StudentEligibility,
  IssuedCertificateStatus,
  CertificateSourceType,
  TemplateLayout,
} from "../types/certificate";

// ============================================================================
// ИНТЕРФЕЙСЫ
// ============================================================================

interface TemplateRow extends RowDataPacket {
  id: string;
  name: string;
  description: string | null;
  template_file_url: string | null;
  original_file_url: string | null;
  variables: string | null;
  qr_settings: string | null;
  number_format: string;
  last_number: number;
  is_active: boolean;
  // Новые поля для визуального редактора
  template_data: string | null;
  layout: TemplateLayout | null;
  background_url: string | null;
  created_at: Date;
  updated_at: Date;
}

interface IssuedCertificateRow extends RowDataPacket {
  id: string;
  group_id: string | null;
  attestation_group_id: string | null;
  student_id: string | null;
  instructor_id: string | null;
  template_id: string | null;
  certificate_number: string;
  issue_date: Date;
  // Standalone поля
  course_name: string | null;
  course_code: string | null;
  course_hours: number | null;
  group_code: string | null;
  group_start_date: Date | null;
  group_end_date: Date | null;
  source_type: CertificateSourceType;
  // Файлы
  docx_file_url: string | null;
  pdf_file_url: string | null;
  original_file_url: string | null;
  // Статус и данные
  status: IssuedCertificateStatus;
  variables_data: string | null;
  warnings: string | null;
  override_warnings: boolean;
  // Срок действия
  expiry_date: Date | null;
  // Telegram
  is_sent_via_telegram: boolean;
  sent_at: Date | null;
  // Аудит
  issued_by: string | null;
  issued_at: Date | null;
  revoked_by: string | null;
  revoked_at: Date | null;
  revoke_reason: string | null;
  notes: string | null;
  // Legacy
  legacy_id: string | null;
  created_at: Date;
  updated_at: Date;
  // Joined fields
  student_full_name?: string;
  student_organization?: string;
  student_organization_uz?: string;
  student_organization_en?: string;
  student_organization_ru?: string;
  student_position?: string;
  template_name?: string;
}

interface CountRow extends RowDataPacket {
  total: number;
}

// ============================================================================
// МАППИНГ
// ============================================================================

function mapRowToTemplate(row: TemplateRow): CertificateTemplate {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    templateFileUrl: row.template_file_url,
    originalFileUrl: row.original_file_url,
    variables: row.variables ? JSON.parse(row.variables) : null,
    qrSettings: row.qr_settings ? JSON.parse(row.qr_settings) : null,
    numberFormat: row.number_format || "ATC{YY}_{CODE}_{NUM}",
    lastNumber: row.last_number || 0,
    isActive: Boolean(row.is_active),
    // Новые поля для визуального редактора
    templateData: row.template_data ? JSON.parse(row.template_data) : null,
    layout: row.layout || null,
    backgroundUrl: row.background_url || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRowToIssuedCertificate(
  row: IssuedCertificateRow,
): IssuedCertificate {
  const cert: IssuedCertificate = {
    id: row.id,
    groupId: row.group_id,
    attestationGroupId: row.attestation_group_id,
    studentId: row.student_id,
    instructorId: row.instructor_id,
    templateId: row.template_id,
    certificateNumber: row.certificate_number,
    issueDate: row.issue_date,
    // Standalone поля
    courseName: row.course_name,
    courseCode: row.course_code,
    courseHours: row.course_hours,
    groupCode: row.group_code,
    groupStartDate: row.group_start_date,
    groupEndDate: row.group_end_date,
    sourceType: row.source_type || "group_journal",
    // Файлы
    docxFileUrl: row.docx_file_url,
    pdfFileUrl: row.pdf_file_url,
    originalFileUrl: row.original_file_url,
    // Статус и данные
    status: row.status,
    variablesData: row.variables_data ? JSON.parse(row.variables_data) : null,
    warnings: row.warnings ? JSON.parse(row.warnings) : null,
    overrideWarnings: Boolean(row.override_warnings),
    // Срок действия
    expiryDate: row.expiry_date,
    // Telegram
    isSentViaTelegram: Boolean(row.is_sent_via_telegram),
    sentAt: row.sent_at,
    // Аудит
    issuedBy: row.issued_by,
    issuedAt: row.issued_at,
    revokedBy: row.revoked_by,
    revokedAt: row.revoked_at,
    revokeReason: row.revoke_reason,
    notes: row.notes,
    // Legacy
    legacyId: row.legacy_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  // Добавляем связанные данные, если они есть
  if (row.template_name) {
    cert.templateName = row.template_name;
  }
  if (row.student_full_name) {
    cert.student = {
      id: row.student_id,
      fullName: row.student_full_name,
      organization: row.student_organization || "",
      organizationUz: row.student_organization_uz || "",
      organizationEn: row.student_organization_en || "",
      organizationRu: row.student_organization_ru || "",
      position: row.student_position || "",
    };
  }

  return cert;
}

// ============================================================================
// ШАБЛОНЫ СЕРТИФИКАТОВ - CRUD
// ============================================================================

/**
 * Получить все шаблоны сертификатов
 */
export async function getTemplates(filters?: {
  isActive?: boolean;
}): Promise<CertificateTemplate[]> {
  let sql = "SELECT * FROM certificate_templates WHERE 1=1";
  const params: any[] = [];

  if (filters?.isActive !== undefined) {
    sql += " AND is_active = ?";
    params.push(filters.isActive);
  }

  sql += " ORDER BY name ASC";

  const rows = await executeQuery<TemplateRow[]>(sql, params);
  return rows.map(mapRowToTemplate);
}

/**
 * Получить шаблон по ID
 */
export async function getTemplateById(
  id: string,
): Promise<CertificateTemplate | null> {
  const rows = await executeQuery<TemplateRow[]>(
    "SELECT * FROM certificate_templates WHERE id = ? LIMIT 1",
    [id],
  );
  return rows.length > 0 ? mapRowToTemplate(rows[0]) : null;
}

/**
 * Создать шаблон
 */
export async function createTemplate(
  data: CreateCertificateTemplateInput,
): Promise<CertificateTemplate> {
  const id = uuidv4();
  const now = new Date();

  await executeQuery<ResultSetHeader>(
    `INSERT INTO certificate_templates 
     (id, name, description, number_format, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, TRUE, ?, ?)`,
    [
      id,
      data.name,
      data.description || null,
      data.numberFormat || "ATC{YY}_{CODE}_{NUM}",
      now,
      now,
    ],
  );

  return (await getTemplateById(id))!;
}

/**
 * Обновить шаблон
 */
export async function updateTemplate(
  id: string,
  data: UpdateCertificateTemplateInput,
): Promise<CertificateTemplate | null> {
  const updates: string[] = [];
  const params: any[] = [];

  if (data.name !== undefined) {
    updates.push("name = ?");
    params.push(data.name);
  }

  if (data.description !== undefined) {
    updates.push("description = ?");
    params.push(data.description);
  }

  if (data.variables !== undefined) {
    updates.push("variables = ?");
    params.push(JSON.stringify(data.variables));
  }

  if (data.qrSettings !== undefined) {
    updates.push("qr_settings = ?");
    params.push(JSON.stringify(data.qrSettings));
  }

  if (data.numberFormat !== undefined) {
    updates.push("number_format = ?");
    params.push(data.numberFormat);
  }

  if (data.isActive !== undefined) {
    updates.push("is_active = ?");
    params.push(data.isActive);
  }

  // Новые поля для визуального редактора
  if (data.templateData !== undefined) {
    updates.push("template_data = ?");
    const templateDataJson = JSON.stringify(data.templateData);
    const sizeInBytes = Buffer.byteLength(templateDataJson, "utf8");
    const sizeInMB = (sizeInBytes / 1024 / 1024).toFixed(2);

    console.log(
      `[updateTemplate] templateData size: ${sizeInMB} MB (${sizeInBytes} bytes)`,
    );

    // Предупреждение, если размер больше 16MB (типичный лимит MySQL)
    if (sizeInBytes > 16 * 1024 * 1024) {
      console.warn(
        `⚠️  [updateTemplate] templateData очень большой (${sizeInMB} MB)! Это может вызвать ошибку max_allowed_packet.`,
      );
      console.warn(
        `   Рекомендуется использовать загрузку изображений через API вместо base64.`,
      );
    }

    params.push(templateDataJson);
  }

  if (data.layout !== undefined) {
    updates.push("layout = ?");
    params.push(data.layout);
  }

  if (data.backgroundUrl !== undefined) {
    updates.push("background_url = ?");
    params.push(data.backgroundUrl);
  }

  if (updates.length === 0) {
    return getTemplateById(id);
  }

  updates.push("updated_at = ?");
  params.push(new Date());
  params.push(id);

  await executeQuery<ResultSetHeader>(
    `UPDATE certificate_templates SET ${updates.join(", ")} WHERE id = ?`,
    params,
  );

  return getTemplateById(id);
}

/**
 * Обновить файлы шаблона
 */
export async function updateTemplateFiles(
  id: string,
  originalFileUrl: string,
  previewFileUrl?: string,
): Promise<void> {
  await executeQuery<ResultSetHeader>(
    `UPDATE certificate_templates 
     SET original_file_url = ?, template_file_url = ?, updated_at = ?
     WHERE id = ?`,
    [originalFileUrl, previewFileUrl || null, new Date(), id],
  );
}

/**
 * Удалить шаблон
 */
export async function deleteTemplate(id: string): Promise<boolean> {
  // Проверяем, нет ли выданных сертификатов с этим шаблоном
  const [countRow] = await executeQuery<CountRow[]>(
    "SELECT COUNT(*) as total FROM issued_certificates WHERE template_id = ?",
    [id],
  );

  if (countRow && countRow.total > 0) {
    throw new Error(
      `Невозможно удалить шаблон: существует ${countRow.total} выданных сертификатов`,
    );
  }

  const result = await executeQuery<ResultSetHeader>(
    "DELETE FROM certificate_templates WHERE id = ?",
    [id],
  );

  return result.affectedRows > 0;
}

// ============================================================================
// ГЕНЕРАЦИЯ НОМЕРА СЕРТИФИКАТА
// ============================================================================

/**
 * Выдать номер сертификата и забронировать его.
 * Шаблоны с одинаковым форматом номера ведут один общий ряд.
 * mode: "continue" — после последнего номера, "fill_gaps" — сначала пропущенные.
 * Вызывающий обязан снять бронь (releaseCertificateNumber), когда сертификат
 * сохранён или выдача не удалась.
 */
export async function generateCertificateNumber(
  templateId: string,
  courseCode: string,
  mode: CertificateNumberingMode = "continue",
): Promise<string> {
  return withNumberingLock(async () => {
    const result = await executeTransaction(async (connection) => {
      // Получаем шаблон и блокируем строку
      const [template] = await connection.query<TemplateRow[]>(
        "SELECT * FROM certificate_templates WHERE id = ? FOR UPDATE",
        [templateId],
      );

      if (!template || template.length === 0) {
        throw new Error("Шаблон не найден");
      }

      const tpl = template[0];
      const format = tpl.number_format || "ATC{YY}_{CODE}_{NUM}";

      // Счётчик и выданные номера — по всем шаблонам этого формата
      const [counter] = await connection.query<RowDataPacket[]>(
        "SELECT MAX(last_number) AS last_number FROM certificate_templates WHERE number_format = ?",
        [format],
      );
      const [issued] = await connection.query<RowDataPacket[]>(
        `SELECT ic.certificate_number
         FROM issued_certificates ic
         JOIN certificate_templates t ON t.id = ic.template_id
         WHERE t.number_format = ?`,
        [format],
      );

      const picked = await pickCertificateNumber({
        parts: {
          format,
          fullYear: new Date().getFullYear().toString(),
          courseCode,
        },
        mode,
        lastNumber: Number(counter[0]?.last_number) || 0,
        seriesNumbers: issued.map((row) => String(row.certificate_number)),
        isTaken: async (certificateNumber) => {
          if (isCertificateNumberReserved(certificateNumber)) return true;
          const [existing] = await connection.query<RowDataPacket[]>(
            "SELECT id FROM issued_certificates WHERE certificate_number = ? LIMIT 1",
            [certificateNumber],
          );
          return existing.length > 0;
        },
      });

      // Заполнение пропуска не откатывает счётчик назад
      if (picked.sequence > (tpl.last_number || 0)) {
        await connection.query(
          "UPDATE certificate_templates SET last_number = ?, updated_at = ? WHERE id = ?",
          [picked.sequence, new Date(), templateId],
        );
      }

      return picked;
    });

    reserveCertificateNumber(result.certificateNumber);
    console.log(
      `[generateCertificateNumber] Сгенерирован номер: ${result.certificateNumber} (режим: ${mode})`,
    );

    return result.certificateNumber;
  });
}

/**
 * Синхронизировать счетчик номеров с реальными данными
 * Полезно после импорта или удаления сертификатов, если счетчик сбился
 */
export async function syncCertificateNumberCounter(
  templateId: string,
): Promise<{ oldCounter: number; newCounter: number; synced: boolean }> {
  return executeTransaction(async (connection) => {
    // Получаем текущий счетчик
    const [template] = await connection.query<TemplateRow[]>(
      "SELECT last_number, number_format FROM certificate_templates WHERE id = ? FOR UPDATE",
      [templateId],
    );

    if (!template || template.length === 0) {
      throw new Error("Шаблон не найден");
    }

    const oldCounter = template[0].last_number || 0;
    const format = template[0].number_format || "ATC{YY}_{CODE}_{NUM}";

    // Извлекаем паттерн для поиска номеров этого шаблона
    // Например: "ATC{YY}_{CODE}_{NUM}" -> "ATC%"
    const searchPattern = format.split("{")[0] + "%";

    // Находим максимальный номер среди существующих сертификатов
    const [maxCerts] = await connection.query<RowDataPacket[]>(
      `SELECT certificate_number 
       FROM issued_certificates 
       WHERE template_id = ? AND certificate_number LIKE ?
       ORDER BY certificate_number DESC
       LIMIT 100`,
      [templateId, searchPattern],
    );

    let maxNumber = 0;

    if (maxCerts && maxCerts.length > 0) {
      // Извлекаем числовую часть из каждого номера
      for (const cert of maxCerts) {
        const certNumber = cert.certificate_number;
        // Ищем последовательность цифр в конце номера
        const match = certNumber.match(/_(\d+)$/);
        if (match) {
          const num = parseInt(match[1], 10);
          if (num > maxNumber) {
            maxNumber = num;
          }
        }
      }
    }

    // Счётчик равен реальному максимуму: если последний сертификат удалён,
    // его номер освобождается и счётчик откатывается назад
    const newCounter = maxNumber;
    const synced = newCounter !== oldCounter;

    if (synced) {
      await connection.query(
        "UPDATE certificate_templates SET last_number = ?, updated_at = ? WHERE id = ?",
        [newCounter, new Date(), templateId],
      );

      console.log(
        `[syncCertificateNumberCounter] Счетчик обновлен: ${oldCounter} -> ${newCounter}`,
      );
    } else {
      console.log(
        `[syncCertificateNumberCounter] Счетчик актуален: ${oldCounter}`,
      );
    }

    return { oldCounter, newCounter, synced };
  });
}

// ============================================================================
// ВЫДАННЫЕ СЕРТИФИКАТЫ - CRUD
// ============================================================================

/**
 * Порядок записей одного слушателя в группе. После отзыва и повторной выдачи
 * записей несколько: первым идёт выданный сертификат, за ним — отозванные
 * (архив) от свежего к старому.
 */
const CURRENT_CERTIFICATE_FIRST =
  "(ic.status = 'issued') DESC, ic.created_at DESC, ic.id DESC";

/**
 * Получить выданные сертификаты для группы (включая архив отозванных).
 * У каждого слушателя первой идёт текущая запись.
 */
export async function getIssuedCertificatesByGroup(
  groupId: string,
): Promise<IssuedCertificate[]> {
  const rows = await executeQuery<IssuedCertificateRow[]>(
    `SELECT ic.*, 
            s.full_name as student_full_name,
            s.organization as student_organization,
            o.name_uz as student_organization_uz,
            o.name_en as student_organization_en,
            o.name_ru as student_organization_ru,
            s.position as student_position
     FROM issued_certificates ic
     LEFT JOIN students s ON ic.student_id = s.id
     LEFT JOIN organizations o ON s.organization_id = o.id
     WHERE ic.group_id = ?
     ORDER BY s.full_name ASC, ${CURRENT_CERTIFICATE_FIRST}`,
    [groupId],
  );

  return rows.map(mapRowToIssuedCertificate);
}

/**
 * Текущий сертификат каждого слушателя группы: выданный, а если его нет —
 * самый свежий отозванный
 */
export async function getCurrentCertificatesByGroup(
  groupId: string,
): Promise<Map<string, IssuedCertificate>> {
  const certificates = await getIssuedCertificatesByGroup(groupId);
  const current = new Map<string, IssuedCertificate>();

  for (const certificate of certificates) {
    if (certificate.studentId && !current.has(certificate.studentId)) {
      current.set(certificate.studentId, certificate);
    }
  }

  return current;
}

/**
 * Получить сертификат по ID
 */
export async function getIssuedCertificateById(
  id: string,
): Promise<IssuedCertificate | null> {
  const rows = await executeQuery<IssuedCertificateRow[]>(
    `SELECT ic.*, 
            s.full_name as student_full_name,
            s.organization as student_organization,
            o.name_uz as student_organization_uz,
            o.name_en as student_organization_en,
            o.name_ru as student_organization_ru,
            s.position as student_position
     FROM issued_certificates ic
     LEFT JOIN students s ON ic.student_id = s.id
     LEFT JOIN organizations o ON s.organization_id = o.id
     WHERE ic.id = ?
     LIMIT 1`,
    [id],
  );

  return rows.length > 0 ? mapRowToIssuedCertificate(rows[0]) : null;
}

/**
 * Получить текущий сертификат студента в группе: выданный, а если его нет —
 * самый свежий отозванный
 */
export async function getStudentCertificateInGroup(
  studentId: string,
  groupId: string,
): Promise<IssuedCertificate | null> {
  const rows = await executeQuery<IssuedCertificateRow[]>(
    `SELECT ic.* FROM issued_certificates ic
     WHERE ic.student_id = ? AND ic.group_id = ?
     ORDER BY ${CURRENT_CERTIFICATE_FIRST}
     LIMIT 1`,
    [studentId, groupId],
  );

  return rows.length > 0 ? mapRowToIssuedCertificate(rows[0]) : null;
}

/**
 * Создать запись о выданном сертификате (из журнала группы)
 */
export async function createIssuedCertificate(data: {
  groupId: string;
  studentId: string;
  templateId: string;
  certificateNumber: string;
  issueDate: Date;
  expiryDate?: Date | null;
  variablesData?: Record<string, string>;
  warnings?: IssueWarning[];
  overrideWarnings?: boolean;
  issuedBy?: string;
  notes?: string;
}): Promise<IssuedCertificate> {
  const id = uuidv4();
  const now = new Date();

  await executeQuery<ResultSetHeader>(
    `INSERT INTO issued_certificates 
     (id, group_id, student_id, template_id, certificate_number, issue_date, expiry_date,
      source_type, status, variables_data, warnings, override_warnings, issued_by, issued_at, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'group_journal', 'issued', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      data.groupId,
      data.studentId,
      data.templateId,
      data.certificateNumber,
      data.issueDate,
      data.expiryDate || null,
      data.variablesData ? JSON.stringify(data.variablesData) : null,
      data.warnings ? JSON.stringify(data.warnings) : null,
      data.overrideWarnings || false,
      data.issuedBy || null,
      now,
      data.notes || null,
      now,
      now,
    ],
  );

  return (await getIssuedCertificateById(id))!;
}

/**
 * Создать standalone сертификат (для импорта или ручного добавления)
 */
export async function createStandaloneCertificate(data: {
  studentId: string;
  certificateNumber: string;
  issueDate: Date;
  expiryDate?: Date | null;
  // Данные курса
  courseName: string;
  courseCode?: string;
  courseHours?: number;
  // Данные группы (опционально)
  groupCode?: string;
  groupStartDate?: Date;
  groupEndDate?: Date;
  // Источник
  sourceType: "manual" | "import";
  importSource?: "manual" | "ai_scan" | "excel";
  // Файлы
  pdfFileUrl?: string;
  // Прочее
  issuedBy?: string;
  notes?: string;
}): Promise<IssuedCertificate> {
  const id = uuidv4();
  const now = new Date();

  await executeQuery<ResultSetHeader>(
    `INSERT INTO issued_certificates 
     (id, student_id, certificate_number, issue_date, expiry_date,
      course_name, course_code, course_hours, group_code, group_start_date, group_end_date,
      source_type, import_source, status, pdf_file_url, issued_by, issued_at, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'issued', ?, ?, ?, ?, ?, ?)`,
    [
      id,
      data.studentId,
      data.certificateNumber,
      data.issueDate,
      data.expiryDate || null,
      data.courseName,
      data.courseCode || null,
      data.courseHours || null,
      data.groupCode || null,
      data.groupStartDate || null,
      data.groupEndDate || null,

      data.sourceType,
      data.importSource || null,
      data.pdfFileUrl || null,
      data.issuedBy || null,
      now,
      data.notes || null,
      now,
      now,
    ],
  );

  return (await getIssuedCertificateById(id))!;
}

/**
 * Создать сертификат по итогам аттестации инструктора
 */
export async function createAttestationCertificate(data: {
  attestationGroupId: string;
  instructorId: string;
  templateId: string;
  certificateNumber: string;
  issueDate: Date;
  expiryDate?: Date | null;
  variablesData?: Record<string, string>;
  issuedBy?: string;
}): Promise<IssuedCertificate> {
  const id = uuidv4();
  const now = new Date();

  await executeQuery<ResultSetHeader>(
    `INSERT INTO issued_certificates
     (id, attestation_group_id, instructor_id, template_id, certificate_number, issue_date, expiry_date,
      source_type, status, variables_data, issued_by, issued_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'attestation', 'issued', ?, ?, ?, ?, ?)`,
    [
      id,
      data.attestationGroupId,
      data.instructorId,
      data.templateId,
      data.certificateNumber,
      data.issueDate,
      data.expiryDate || null,
      data.variablesData ? JSON.stringify(data.variablesData) : null,
      data.issuedBy || null,
      now,
      now,
      now,
    ],
  );

  return (await getIssuedCertificateById(id))!;
}

/**
 * Проверить, выдан ли уже сертификат инструктору за данную группу аттестации
 */
export async function getAttestationCertificate(
  attestationGroupId: string,
  instructorId: string
): Promise<IssuedCertificate | null> {
  const rows = await executeQuery<IssuedCertificateRow[]>(
    `SELECT * FROM issued_certificates
     WHERE attestation_group_id = ? AND instructor_id = ? AND status = 'issued'
     LIMIT 1`,
    [attestationGroupId, instructorId]
  );
  return rows.length > 0 ? mapRowToIssuedCertificate(rows[0]) : null;
}

/**
 * Получить сертификаты, выданные инструктору по итогам аттестации
 */
export async function getInstructorCertificates(
  instructorId: string,
): Promise<IssuedCertificate[]> {
  const rows = await executeQuery<IssuedCertificateRow[]>(
    `SELECT ic.*, ct.name as template_name
     FROM issued_certificates ic
     LEFT JOIN certificate_templates ct ON ic.template_id = ct.id
     WHERE ic.instructor_id = ? AND ic.status = 'issued'
     ORDER BY ic.issued_at DESC`,
    [instructorId],
  );

  return rows.map(mapRowToIssuedCertificate);
}

/**
 * Проверить существование сертификата по номеру
 */
export async function getCertificateByNumber(
  certificateNumber: string,
): Promise<IssuedCertificate | null> {
  const rows = await executeQuery<IssuedCertificateRow[]>(
    `SELECT ic.*, 
            s.full_name as student_full_name,
            s.organization as student_organization,
            o.name_uz as student_organization_uz,
            o.name_en as student_organization_en,
            o.name_ru as student_organization_ru,
            s.position as student_position
     FROM issued_certificates ic
     LEFT JOIN students s ON ic.student_id = s.id
     LEFT JOIN organizations o ON s.organization_id = o.id
     WHERE ic.certificate_number = ?
     LIMIT 1`,
    [certificateNumber],
  );

  return rows.length > 0 ? mapRowToIssuedCertificate(rows[0]) : null;
}

/**
 * Обновить файлы сертификата
 */
export async function updateCertificateFiles(
  id: string,
  docxFileUrl: string,
  pdfFileUrl: string,
  renderHash?: string | null,
): Promise<void> {
  const now = new Date();
  if (renderHash) {
    // Запоминаем, по какой версии шаблона отрисован PDF
    await executeQuery<ResultSetHeader>(
      `UPDATE issued_certificates 
       SET docx_file_url = ?, pdf_file_url = ?, render_hash = ?, rendered_at = ?, updated_at = ?
       WHERE id = ?`,
      [docxFileUrl, pdfFileUrl, renderHash, now, now, id],
    );
    return;
  }
  await executeQuery<ResultSetHeader>(
    `UPDATE issued_certificates 
     SET docx_file_url = ?, pdf_file_url = ?, updated_at = ?
     WHERE id = ?`,
    [docxFileUrl, pdfFileUrl, now, id],
  );
}

/**
 * Отозвать сертификат
 */
export async function revokeCertificate(
  id: string,
  revokedBy: string,
  reason: string,
): Promise<IssuedCertificate | null> {
  const now = new Date();

  await executeQuery<ResultSetHeader>(
    `UPDATE issued_certificates 
     SET status = 'revoked', revoked_by = ?, revoked_at = ?, revoke_reason = ?, updated_at = ?
     WHERE id = ?`,
    [revokedBy, now, reason, now, id],
  );

  return getIssuedCertificateById(id);
}

/**
 * Используется ли файл каким-либо сертификатом (по ссылке на PDF или DOCX)
 */
export async function isCertificateFileInUse(
  fileUrl: string,
): Promise<boolean> {
  const [countRow] = await executeQuery<CountRow[]>(
    `SELECT COUNT(*) as total FROM issued_certificates
     WHERE pdf_file_url = ? OR docx_file_url = ?`,
    [fileUrl, fileUrl],
  );

  return Number(countRow?.total) > 0;
}

/**
 * Удалить сертификат (черновик или отозванный; выданный сначала отзывают)
 */
export async function deleteCertificate(id: string): Promise<boolean> {
  // Сначала проверяем статус
  const cert = await getIssuedCertificateById(id);
  if (!cert) {
    return false;
  }

  if (cert.status === "issued") {
    throw new Error("Нельзя удалить выданный сертификат. Используйте отзыв.");
  }

  const result = await executeQuery<ResultSetHeader>(
    "DELETE FROM issued_certificates WHERE id = ?",
    [id],
  );

  return result.affectedRows > 0;
}

/**
 * Переиздать сертификат (обновить существующий вместо создания нового)
 * Используется только для черновиков: отозванный сертификат остаётся в базе
 * как архив, повторная выдача создаёт рядом новую запись
 */
export async function reissueCertificate(
  existingCertId: string,
  data: {
    templateId: string;
    certificateNumber: string;
    issueDate: Date;
    expiryDate?: Date | null;
    variablesData?: Record<string, string>;
    warnings?: IssueWarning[];
    overrideWarnings?: boolean;
    issuedBy?: string;
    notes?: string;
  },
): Promise<IssuedCertificate> {
  const now = new Date();

  await executeQuery<ResultSetHeader>(
    `UPDATE issued_certificates 
     SET template_id = ?, 
         certificate_number = ?, 
         issue_date = ?, 
         expiry_date = ?,
         status = 'issued', 
         variables_data = ?, 
         warnings = ?, 
         override_warnings = ?, 
         issued_by = ?, 
         issued_at = ?,
         revoked_by = NULL,
         revoked_at = NULL,
         revoke_reason = NULL,
         notes = ?, 
         updated_at = ?
     WHERE id = ?`,
    [
      data.templateId,
      data.certificateNumber,
      data.issueDate,
      data.expiryDate || null,
      data.variablesData ? JSON.stringify(data.variablesData) : null,
      data.warnings ? JSON.stringify(data.warnings) : null,
      data.overrideWarnings || false,
      data.issuedBy || null,
      now,
      data.notes || null,
      now,
      existingCertId,
    ],
  );

  return (await getIssuedCertificateById(existingCertId))!;
}

// ============================================================================
// ПРОВЕРКА ДОПУСКА
// ============================================================================

/**
 * Минимальные требования для получения сертификата
 */
export const ELIGIBILITY_REQUIREMENTS = {
  minAttendancePercent: 75, // Минимальная посещаемость
  minGrade: 60, // Минимальный балл (если есть оценки)
  requireAllDisciplines: true, // Требуется посещение всех дисциплин
};

/**
 * Проверить допуск студента к получению сертификата
 */
export async function checkStudentEligibility(
  studentId: string,
  groupId: string,
): Promise<StudentEligibility> {
  // Получаем данные студента
  const [studentRow] = await executeQuery<RowDataPacket[]>(
    "SELECT id, full_name FROM students WHERE id = ?",
    [studentId],
  );

  if (!studentRow) {
    throw new Error("Студент не найден");
  }

  // Получаем существующий сертификат
  const existingCert = await getStudentCertificateInGroup(studentId, groupId);

  // Получаем информацию о группе и курсе
  const [groupInfo] = await executeQuery<RowDataPacket[]>(
    `SELECT sg.id, sg.course_id, c.total_hours as course_total_hours
     FROM study_groups sg
     JOIN courses c ON sg.course_id = c.id
     WHERE sg.id = ?`,
    [groupId],
  );

  if (!groupInfo) {
    throw new Error("Группа не найдена");
  }

  // Получаем список дисциплин курса
  const disciplines = await executeQuery<RowDataPacket[]>(
    `SELECT d.id, d.name, d.hours
     FROM disciplines d
     WHERE d.course_id = ?
     ORDER BY d.order_index`,
    [groupInfo.course_id],
  );

  // Получаем суммарную посещаемость студента по занятиям группы
  // Исключаем перездачи, к которым студент не допущен
  const [attendanceStats] = await executeQuery<RowDataPacket[]>(
    `SELECT 
       COALESCE(SUM(a.hours_attended), 0) as total_attended_hours,
       COUNT(DISTINCT a.schedule_event_id) as attended_events
     FROM attendance a
     JOIN schedule_events se ON a.schedule_event_id = se.id
     WHERE a.student_id = ? 
       AND se.group_id = ?
       AND (
         se.allowed_student_ids IS NULL 
         OR JSON_CONTAINS(se.allowed_student_ids, ?)
       )`,
    [studentId, groupId, JSON.stringify(studentId)],
  );

  // Получаем длительность академического часа из настроек
  const academicHourMinutes = await getAcademicHourMinutes();

  // Получаем общее количество часов запланированных занятий для группы
  // Исключаем перездачи, к которым студент не допущен
  const [scheduledStats] = await executeQuery<RowDataPacket[]>(
    `SELECT 
       COALESCE(SUM(
         CASE 
           WHEN se.academic_hours IS NOT NULL THEN se.academic_hours
           WHEN se.duration_minutes IS NOT NULL THEN se.duration_minutes / ?
           ELSE TIMESTAMPDIFF(MINUTE, se.start_time, se.end_time) / ?
         END
       ), 0) as scheduled_hours,
       COUNT(*) as total_events
     FROM schedule_events se
     WHERE se.group_id = ?
       AND (
         se.allowed_student_ids IS NULL 
         OR JSON_CONTAINS(se.allowed_student_ids, ?)
       )`,
    [
      academicHourMinutes,
      academicHourMinutes,
      groupId,
      JSON.stringify(studentId),
    ],
  );

  // DEBUG: Логирование для отладки
  const debugEvents = await executeQuery<RowDataPacket[]>(
    `SELECT 
       se.id,
       se.title,
       se.allowed_student_ids,
       CASE 
         WHEN se.academic_hours IS NOT NULL THEN se.academic_hours
         WHEN se.duration_minutes IS NOT NULL THEN se.duration_minutes / ?
         ELSE TIMESTAMPDIFF(MINUTE, se.start_time, se.end_time) / ?
       END as hours,
       CASE 
         WHEN se.allowed_student_ids IS NULL THEN 'regular'
         WHEN JSON_CONTAINS(se.allowed_student_ids, ?) THEN 'retake_for_student'
         ELSE 'retake_for_others'
       END as event_type
     FROM schedule_events se
     WHERE se.group_id = ?`,
    [
      academicHourMinutes,
      academicHourMinutes,
      JSON.stringify(studentId),
      groupId,
    ],
  );

  /*
  console.log(`[Eligibility DEBUG] Student ${studentId}:`);
  console.log(`  Total events in group: ${debugEvents.length}`);
  console.log(
    `  Regular events: ${
      debugEvents.filter((e) => e.event_type === "regular").length
    }`,
  );
  console.log(
    `  Retakes for this student: ${
      debugEvents.filter((e) => e.event_type === "retake_for_student").length
    }`,
  );
  console.log(
    `  Retakes for others: ${
      debugEvents.filter((e) => e.event_type === "retake_for_others").length
    }`,
  );
  console.log(
    `  Scheduled hours (filtered): ${scheduledStats?.scheduled_hours}`,
  );
  console.log(`  Attended hours: ${attendanceStats?.total_attended_hours}`);
  */

  // DEBUG: Детальная информация о посещаемости
  const attendanceDetails = await executeQuery<RowDataPacket[]>(
    `SELECT 
       a.id,
       a.schedule_event_id,
       a.hours_attended,
       a.max_hours,
       se.title as event_title,
       se.allowed_student_ids
     FROM attendance a
     JOIN schedule_events se ON a.schedule_event_id = se.id
     WHERE a.student_id = ? 
       AND se.group_id = ?
       AND (
         se.allowed_student_ids IS NULL 
         OR JSON_CONTAINS(se.allowed_student_ids, ?)
       )`,
    [studentId, groupId, JSON.stringify(studentId)],
  );

  /*
  console.log(`  Attendance records (${attendanceDetails.length}):`);
  attendanceDetails.forEach((rec) => {
    console.log(
      `    - ${rec.event_title}: ${rec.hours_attended}/${
        rec.max_hours
      }h (allowed_ids: ${rec.allowed_student_ids || "NULL"})`,
    );
  });
  */

  // Получаем итоговые оценки студента в группе
  const gradesData = await executeQuery<RowDataPacket[]>(
    `SELECT fg.discipline_id, fg.final_grade, fg.status
     FROM final_grades fg
     WHERE fg.student_id = ? AND fg.group_id = ?`,
    [studentId, groupId],
  );

  // Подсчёт статистики
  const totalAttendedHours = Number(attendanceStats?.total_attended_hours) || 0;

  // Используем максимально возможные часы или часы курса
  let totalHours = Number(scheduledStats?.scheduled_hours) || 0;
  if (totalHours === 0) {
    // Если нет запланированных занятий, используем часы курса
    totalHours = Number(groupInfo.course_total_hours) || 0;
  }

  const totalDisciplines = disciplines.length;
  let gradesSum = 0;
  let gradesCount = 0;
  let completedDisciplines = 0;

  // Создаём набор дисциплин с оценками
  const gradedDisciplineIds = new Set<string>();
  for (const grade of gradesData) {
    if (grade.final_grade !== null) {
      gradesSum += Number(grade.final_grade);
      gradesCount++;
      gradedDisciplineIds.add(grade.discipline_id);
      if (grade.status === "passed") {
        completedDisciplines++;
      }
    }
  }

  // Если нет итоговых оценок, считаем посещение как выполнение дисциплины
  if (gradesCount === 0 && attendanceStats?.attended_events > 0) {
    // Получаем уникальные дисциплины с посещением
    // Исключаем перездачи, к которым студент не допущен
    const attendedDisciplines = await executeQuery<RowDataPacket[]>(
      `SELECT DISTINCT se.discipline_id 
       FROM attendance a
       JOIN schedule_events se ON a.schedule_event_id = se.id
       WHERE a.student_id = ? 
         AND se.group_id = ? 
         AND a.hours_attended > 0
         AND (
           se.allowed_student_ids IS NULL 
           OR JSON_CONTAINS(se.allowed_student_ids, ?)
         )`,
      [studentId, groupId, JSON.stringify(studentId)],
    );
    completedDisciplines = attendedDisciplines.length;
  }

  // Расчёт процента посещаемости
  // Ограничиваем максимум 100% (защита от некорректных данных в attendance)
  const totalAttendancePercent =
    totalHours > 0 ? Math.min(100, (totalAttendedHours / totalHours) * 100) : 0;

  const averageGrade = gradesCount > 0 ? gradesSum / gradesCount : null;

  // Проверяем требования
  const warnings: IssueWarning[] = [];

  if (totalAttendancePercent < ELIGIBILITY_REQUIREMENTS.minAttendancePercent) {
    warnings.push({
      type: "low_attendance",
      message: `Посещаемость ${totalAttendancePercent.toFixed(
        1,
      )}% ниже минимальной (${ELIGIBILITY_REQUIREMENTS.minAttendancePercent}%)`,
      details: {
        actual: totalAttendancePercent,
        required: ELIGIBILITY_REQUIREMENTS.minAttendancePercent,
      },
    });
  }

  if (
    ELIGIBILITY_REQUIREMENTS.requireAllDisciplines &&
    completedDisciplines < totalDisciplines &&
    totalDisciplines > 0
  ) {
    warnings.push({
      type: "incomplete_disciplines",
      message: `Пройдено ${completedDisciplines} из ${totalDisciplines} дисциплин`,
      details: { completed: completedDisciplines, total: totalDisciplines },
    });
  }

  if (
    averageGrade !== null &&
    averageGrade < ELIGIBILITY_REQUIREMENTS.minGrade
  ) {
    warnings.push({
      type: "low_grade",
      message: `Средний балл ${averageGrade.toFixed(1)} ниже минимального (${
        ELIGIBILITY_REQUIREMENTS.minGrade
      })`,
      details: {
        actual: averageGrade,
        required: ELIGIBILITY_REQUIREMENTS.minGrade,
      },
    });
  }

  if (gradesCount < totalDisciplines && totalDisciplines > 0) {
    warnings.push({
      type: "missing_grades",
      message: `Оценки выставлены только по ${gradesCount} из ${totalDisciplines} дисциплин`,
      details: { graded: gradesCount, total: totalDisciplines },
    });
  }

  /*
  console.log(
    `[Eligibility] Student ${studentId}: attendance=${totalAttendancePercent.toFixed(
      1,
    )}% (${totalAttendedHours}/${totalHours}h), grades=${gradesCount}/${totalDisciplines}, avgGrade=${
      averageGrade?.toFixed(1) || "N/A"
    }`,
  );
  */

  return {
    studentId,
    studentName: studentRow.full_name,
    isEligible: warnings.length === 0,
    warnings,
    attendancePercent: totalAttendancePercent,
    completedDisciplines,
    totalDisciplines,
    averageGrade,
    hasCertificate: existingCert !== null,
    certificateStatus: existingCert?.status,
  };
}

/**
 * Обновить снимок переменных сертификата (после перегенерации PDF)
 */
export async function updateCertificateVariablesData(
  id: string,
  variablesData: Record<string, string>,
): Promise<void> {
  await executeQuery<ResultSetHeader>(
    `UPDATE issued_certificates SET variables_data = ?, updated_at = ? WHERE id = ?`,
    [JSON.stringify(variablesData), new Date(), id],
  );
}
