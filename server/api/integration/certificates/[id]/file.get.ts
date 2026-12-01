/**
 * Файл сертификата для Course Planner
 * GET /api/integration/certificates/:id/file
 *
 * Отозванный сертификат не отдаётся.
 */
import * as fs from "fs";
import * as path from "path";
import { createError, defineEventHandler, getRouterParam, sendStream, setHeader } from "h3";
import { verifyPlannerToken } from "../../../../utils/plannerToken";
import { CERTIFICATE_MIME, findCertificateFilesByIds } from "../../../../utils/integrationCertificates";

export default defineEventHandler(async (event) => {
  await verifyPlannerToken(event, "certificates");
  const id = String(getRouterParam(event, "id") || "");
  if (!id || id.length > 191) throw createError({ statusCode: 400, message: "Не указан сертификат" });

  const cert = (await findCertificateFilesByIds([id])).get(id);
  if (!cert) throw createError({ statusCode: 404, message: "Сертификат не найден" });
  if (cert.status === "revoked") throw createError({ statusCode: 410, message: "Сертификат отозван" });
  if (!cert.filePath) throw createError({ statusCode: 404, message: "Файл сертификата не найден на сервере" });

  const ext = path.extname(cert.filePath).slice(1).toLowerCase() || "pdf";
  const name = `${cert.number.replace(/[\/\\:*?"<>|]/g, "_")}.${ext}`;
  setHeader(event, "Content-Type", CERTIFICATE_MIME[ext] || "application/octet-stream");
  setHeader(event, "Content-Length", fs.statSync(cert.filePath).size);
  setHeader(event, "Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(name)}`);
  setHeader(event, "Cache-Control", "no-store");
  return sendStream(event, fs.createReadStream(cert.filePath));
});
