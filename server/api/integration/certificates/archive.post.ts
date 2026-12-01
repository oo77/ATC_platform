/**
 * ZIP-архив сертификатов для Course Planner
 * POST /api/integration/certificates/archive
 * { items: [{ id, name: "Организация/Группа/ФИО_номер.pdf" }], extraFiles?: [{ name, base64 }] }
 *
 * Состав и структуру папок определяет Course Planner (он же проверяет права);
 * здесь — только файлы выданных (не отозванных) сертификатов.
 */
import * as path from "path";
import archiver from "archiver";
import { z } from "zod";
import { createError, defineEventHandler, readBody, setHeader } from "h3";
import { verifyPlannerToken } from "../../../utils/plannerToken";
import { findCertificateFilesByIds, safeArchivePath } from "../../../utils/integrationCertificates";

const MAX_ITEMS = 3000;

const bodySchema = z.object({
  items: z.array(z.object({ id: z.string().min(1).max(191), name: z.string().min(1).max(500) })).min(1).max(MAX_ITEMS),
  extraFiles: z.array(z.object({ name: z.string().min(1).max(200), base64: z.string().max(20_000_000) })).max(5).optional(),
});

export default defineEventHandler(async (event) => {
  await verifyPlannerToken(event, "certificates");
  const parsed = bodySchema.safeParse(await readBody(event).catch(() => null));
  if (!parsed.success) throw createError({ statusCode: 400, message: "Неверный состав архива" });

  const { items, extraFiles = [] } = parsed.data;
  const files = await findCertificateFilesByIds([...new Set(items.map((i) => i.id))]);

  const archive = archiver("zip", { zlib: { level: 6 } });
  const used = new Set<string>();
  const missing: string[] = [];
  let added = 0;

  for (const item of items) {
    const cert = files.get(item.id);
    if (!cert || cert.status === "revoked" || !cert.filePath) {
      missing.push(cert?.number || item.id);
      continue;
    }
    let name = safeArchivePath(item.name);
    if (!name) continue;
    // Расширение — как у настоящего файла (у сканов может быть jpg)
    const ext = path.extname(cert.filePath).toLowerCase();
    if (ext && !name.toLowerCase().endsWith(ext)) name = name.replace(/\.[a-z0-9]{2,4}$/i, "") + ext;
    if (used.has(name)) name = name.replace(/(\.[a-z0-9]+)?$/i, `_${cert.number.replace(/[\/\\:*?"<>|]/g, "_")}$1`);
    used.add(name);
    archive.file(cert.filePath, { name });
    added++;
  }

  if (added === 0) throw createError({ statusCode: 404, message: "Файлы сертификатов не найдены" });

  for (const f of extraFiles) {
    const name = safeArchivePath(f.name);
    if (name) archive.append(Buffer.from(f.base64, "base64"), { name });
  }
  if (missing.length) {
    archive.append(`Не найдены или отозваны (${missing.length}):\n${missing.join("\n")}\n`, { name: "_не_найдены.txt" });
  }

  setHeader(event, "Content-Type", "application/zip");
  setHeader(event, "Content-Disposition", `attachment; filename="certificates.zip"`);
  setHeader(event, "X-Certificates-Added", String(added));
  setHeader(event, "X-Certificates-Missing", String(missing.length));
  archive.finalize();
  return archive;
});
