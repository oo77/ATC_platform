/**
 * POST /api/certificates/issue/[groupId]
 * Выдать сертификат(ы) слушателям группы
 *
 * Использует визуальный редактор шаблонов и Puppeteer для генерации PDF
 */

import { computeTemplateRenderHash } from "../../../utils/templateRenderHash";
import { z } from "zod";
import * as fs from "fs";
import * as path from "path";
import {
  getTemplateById,
  checkStudentEligibility,
  generateCertificateNumber,
  createIssuedCertificate,
  reissueCertificate,
  updateCertificateFiles,
  getStudentCertificateInGroup,
} from "../../../repositories/certificateTemplateRepository";
import { getGroupById } from "../../../repositories/groupRepository";
import { getStudentById } from "../../../repositories/studentRepository";
import {
  generateCertificatePdf,
  resolveVariable,
  type VariableContext,
} from "../../../utils/pdfGenerator";
import {
  CERTIFICATE_NUMBERING_MODES,
  releaseCertificateNumber,
} from "../../../utils/certificateNumbering";
import { logActivity } from "../../../utils/activityLogger";
import { executeQuery } from "../../../utils/db";
import type { RowDataPacket } from "mysql2/promise";
import type {
  IssueWarning,
  CertificateTemplateData,
} from "../../../types/certificate";
import { Permission, requirePermission } from "../../../utils/permissions";

interface InstructorRow extends RowDataPacket {
  id: string;
  full_name: string;
  short_name_ru: string | null;
  short_name_uz: string | null;
}

const optionalInputDate = z
  .string()
  .regex(/^(\d{4}-\d{2}-\d{2})?$/, "Некорректная дата")
  .nullable()
  .optional();

const issueSchema = z.object({
  templateId: z.string().uuid("Некорректный ID шаблона"),
  studentIds: z
    .array(z.string().uuid())
    .min(1, "Выберите хотя бы одного студента"),
  issueDate: z.string().optional(),
  expiryMode: z.enum(["auto", "custom", "none"]).optional().default("auto"),
  expiryDate: z.string().nullable().optional(), // Конкретная дата истечения (при expiryMode = 'custom')
  instructorId: z.string().uuid().nullable().optional(), // ID инструктора для сертификата
  overrideWarnings: z.boolean().optional(),
  notes: z.string().max(1000).optional(),
  // Расширенные функции: необязательные даты (YYYY-MM-DD), пусто — пустая строка в шаблоне
  theoryDate: optionalInputDate,
  practiceDate: optionalInputDate,
  // Как выбирать номер: после последнего или сначала пропущенные
  numberingMode: z
    .enum(CERTIFICATE_NUMBERING_MODES)
    .optional()
    .default("continue"),
});

// Директория для генерируемых файлов
const GENERATED_DIR = path.join(process.cwd(), "storage", "Certificates");

export default defineEventHandler(async (event) => {
  // P0-ACCESS: проверка прав доступа
  await requirePermission(event, Permission.CERTIFICATES_ISSUE);

  try {
    const groupId = getRouterParam(event, "groupId");

    if (!groupId) {
      throw createError({
        statusCode: 400,
        message: "ID группы обязателен",
      });
    }

    const body = await readBody(event);
    const validated = issueSchema.parse(body);

    // Получаем группу
    const group = await getGroupById(groupId);
    if (!group) {
      throw createError({
        statusCode: 404,
        message: "Группа не найдена",
      });
    }

    // Получаем шаблон
    const template = await getTemplateById(validated.templateId);
    if (!template) {
      throw createError({
        statusCode: 404,
        message: "Шаблон не найден",
      });
    }

    // Вместо стандартного шаблона программы можно выбрать только активный
    if (
      template.id !== group.course?.certificateTemplateId &&
      !template.isActive
    ) {
      throw createError({
        statusCode: 400,
        message: "Выбранный шаблон неактивен",
      });
    }

    // Проверяем наличие данных визуального редактора
    if (!template.templateData) {
      throw createError({
        statusCode: 400,
        message:
          "Шаблон не настроен. Откройте визуальный редактор и создайте дизайн сертификата.",
      });
    }

    const templateData = template.templateData as CertificateTemplateData;

    // Подсчитываем общее количество элементов (с учетом страниц v2 и legacy v1)
    let totalElements = 0;
    if (templateData.pages && templateData.pages.length > 0) {
      totalElements = templateData.pages.reduce(
        (sum, p) => sum + (p.elements?.length || 0),
        0,
      );
    } else {
      totalElements = templateData.elements?.length || 0;
    }

    if (totalElements === 0) {
      throw createError({
        statusCode: 400,
        message: "Шаблон пустой. Добавьте элементы в визуальном редакторе.",
      });
    }

    // Создаём директорию для генерируемых файлов
    if (!fs.existsSync(GENERATED_DIR)) {
      fs.mkdirSync(GENERATED_DIR, { recursive: true });
    }

    // Получаем инструктора, если указан
    let instructor: {
      id: string;
      fullName: string;
      shortNameRu: string | null;
      shortNameUz: string | null;
      position: null;
    } | null = null;
    if (validated.instructorId) {
      const instructorRows = await executeQuery<InstructorRow[]>(
        `SELECT id, full_name, short_name_ru, short_name_uz FROM instructors WHERE id = ? AND is_active = true LIMIT 1`,
        [validated.instructorId],
      );
      if (instructorRows.length > 0) {
        instructor = {
          id: instructorRows[0].id,
          fullName: instructorRows[0].full_name,
          shortNameRu: instructorRows[0].short_name_ru,
          shortNameUz: instructorRows[0].short_name_uz,
          position: null,
        };
      }
    }

    const issueDate = validated.issueDate
      ? new Date(validated.issueDate)
      : new Date();
    const results: {
      studentId: string;
      studentName: string;
      success: boolean;
      certificateId?: string;
      certificateNumber?: string;
      pdfUrl?: string;
      warnings?: IssueWarning[];
      error?: string;
    }[] = [];

    // Получаем ID текущего пользователя
    const userId = event.context.user?.id;

    for (const studentId of validated.studentIds) {
      let reservedNumber: string | null = null;
      try {
        // Проверяем, нет ли уже сертификата
        const existing = await getStudentCertificateInGroup(studentId, groupId);
        if (existing) {
          // Если сертификат уже выдан - пропускаем
          if (existing.status === "issued") {
            results.push({
              studentId,
              studentName: existing.student?.fullName || studentId,
              success: false,
              error: "Сертификат уже выдан",
            });
            continue;
          }

          // Черновик ниже переиздаём в той же записи, а вместо отозванного
          // создаём новую: отозванный остаётся в базе как архив
        }

        // Получаем студента
        const student = await getStudentById(studentId);
        if (!student) {
          results.push({
            studentId,
            studentName: studentId,
            success: false,
            error: "Студент не найден",
          });
          continue;
        }

        // Проверяем допуск
        const eligibility = await checkStudentEligibility(studentId, groupId);

        // Если есть предупреждения и не указан overrideWarnings
        if (!eligibility.isEligible && !validated.overrideWarnings) {
          results.push({
            studentId,
            studentName: student.fullName,
            success: false,
            warnings: eligibility.warnings,
            error: "Требуется подтверждение выдачи",
          });
          continue;
        }

        // Генерируем номер сертификата
        const courseCode = group.course?.code || "UNKNOWN";
        const certificateNumber = await generateCertificateNumber(
          template.id,
          courseCode,
          validated.numberingMode,
        );
        reservedNumber = certificateNumber;

        // Срок действия — до генерации PDF: шаблон может его печатать
        let expiryDate: Date | null = null;

        switch (validated.expiryMode) {
          case "custom":
            // Пользователь указал конкретную дату
            if (validated.expiryDate) {
              expiryDate = new Date(validated.expiryDate);
            }
            break;
          case "none":
            // Бессрочный сертификат
            expiryDate = null;
            break;
          case "auto":
          default:
            // Автоматический расчёт из настроек курса
            if (group.course?.certificateValidityMonths) {
              expiryDate = new Date(issueDate);
              expiryDate.setMonth(
                expiryDate.getMonth() + group.course.certificateValidityMonths,
              );
            }
            break;
        }

        // Подготавливаем контекст для генерации PDF
        const context: VariableContext = {
          student: {
            id: student.id,
            fullName: student.fullName,
            organization: student.organization,
            organizationUz: student.organizationUz,
            organizationEn: student.organizationEn,
            organizationRu: student.organizationRu,
            position: student.position,
            department: student.department || null,
            pinfl: student.pinfl || "",
            averageScore: eligibility.averageGrade,
          },
          course: {
            id: group.course?.id || "",
            name: group.course?.name || "",
            shortName: group.course?.shortName || "",
            code: group.course?.code || "",
            totalHours: group.course?.totalHours || 0,
          },
          group: {
            id: group.id,
            code: group.code,
            startDate: group.startDate,
            endDate: group.endDate,
            classroom: group.classroom,
          },
          certificate: {
            number: certificateNumber,
            issueDate,
            verificationUrl: `${
              process.env.APP_URL || "https://atc.uz"
            }/verify/${certificateNumber}`,
            theoryDate: validated.theoryDate || null,
            practiceDate: validated.practiceDate || null,
            expiryDate,
          },
          instructor,
        };

        // Генерируем PDF
        const pdfFilename = `${certificateNumber.replace(
          /[\/\\:*?"<>|]/g,
          "_",
        )}.pdf`;
        const pdfPath = path.join(GENERATED_DIR, pdfFilename);

        await generateCertificatePdf({
          templateData,
          context,
          outputPath: pdfPath,
        });

        const pdfUrl = `/storage/Certificates/${pdfFilename}`;

        // Создаём или переиздаём сертификат
        let certificate;
        const certData = {
          templateId: template.id,
          certificateNumber,
          issueDate,
          expiryDate,
          // Снимок на момент выдачи: при перегенерации PDF значения берутся отсюда
          variablesData: {
            studentName: student.fullName,
            courseName: group.course?.name || "",
            certificateNumber,
            averageScore: resolveVariable("student.averageScore", context),
            issueDateEn: resolveVariable("certificate.issueDateEn", context),
            theoryDate: resolveVariable("certificate.theoryDate", context),
            practiceDate: resolveVariable("certificate.practiceDate", context),
            instructorId: instructor?.id || "",
          },
          warnings:
            eligibility.warnings.length > 0 ? eligibility.warnings : undefined,
          overrideWarnings: validated.overrideWarnings,
          issuedBy: userId,
          notes: validated.notes,
        };

        const reissueInPlace = existing?.status === "draft";

        if (existing && reissueInPlace) {
          // Переиздаём существующий сертификат
          console.log(
            `[Certificates] Reissuing certificate for student ${studentId}, existing status: ${existing.status}`,
          );
          certificate = await reissueCertificate(existing.id, certData);
        } else {
          // Создаём новый сертификат. Отозванный (existing) не трогаем: он
          // остаётся архивом со своим номером, PDF и причиной отзыва
          certificate = await createIssuedCertificate({
            groupId,
            studentId,
            ...certData,
          });
        }

        // Обновляем файлы (для нового подхода только PDF)
        await updateCertificateFiles(
          certificate.id,
          pdfUrl,
          pdfUrl,
          computeTemplateRenderHash(templateData),
        );

        // Логируем
        const logAction = reissueInPlace ? "UPDATE" : "CREATE";
        await logActivity(
          event,
          logAction,
          "ISSUED_CERTIFICATE",
          certificate.id,
          `${certificateNumber} — ${student.fullName}`,
          {
            groupId,
            studentId,
            certificateNumber,
            templateId: template.id,
            templateName: template.name,
            hasWarnings: eligibility.warnings.length > 0,
            overrideWarnings: validated.overrideWarnings,
            reissued: !!existing,
            previousCertificateNumber: existing?.certificateNumber,
          },
        );

        results.push({
          studentId,
          studentName: student.fullName,
          success: true,
          certificateId: certificate.id,
          certificateNumber,
          pdfUrl,
          warnings:
            eligibility.warnings.length > 0 ? eligibility.warnings : undefined,
        });
      } catch (studentError: any) {
        console.error(
          `Error issuing certificate for student ${studentId}:`,
          studentError,
        );
        results.push({
          studentId,
          studentName: studentId,
          success: false,
          error: studentError.message || "Ошибка выдачи сертификата",
        });
      } finally {
        // Сертификат уже в базе (или не создан) — бронь номера больше не нужна
        if (reservedNumber) await releaseCertificateNumber(reservedNumber);
      }
    }

    const successCount = results.filter((r) => r.success).length;
    const failCount = results.filter((r) => !r.success).length;

    console.log(
      `[POST /api/certificates/issue/${groupId}] Выдано: ${successCount}, ошибок: ${failCount}`,
    );

    return {
      success: true,
      message: `Выдано ${successCount} сертификатов`,
      results,
      stats: {
        total: results.length,
        success: successCount,
        failed: failCount,
      },
    };
  } catch (error: any) {
    console.error("[POST /api/certificates/issue/[groupId]] Error:", error);

    if (error.statusCode) {
      throw error;
    }

    if (error.name === "ZodError") {
      throw createError({
        statusCode: 400,
        message: "Ошибка валидации",
        data: error.errors,
      });
    }

    throw createError({
      statusCode: 500,
      message: error.message || "Ошибка выдачи сертификатов",
    });
  }
});
