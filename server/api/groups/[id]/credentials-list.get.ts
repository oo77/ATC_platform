/**
 * GET /api/groups/:id/credentials-list
 * Текстовый файл (блокнот) со слушателями группы:
 *   «1. FAMILIYA IMYA || логин || пароль»
 * Колонки выровнены по ширине. Нет учётной записи (нет ПИНФЛ) — логин и пароль пустые.
 * Пароль — начальный (= ПИНФЛ); хэши в базе прочитать нельзя.
 *
 * Доступ: как к странице группы — GROUPS_VIEW_ALL / GROUPS_VIEW_OWN.
 */

import type { RowDataPacket } from "mysql2/promise";
import { executeQuery } from "../../../utils/db";
import {
  canAccessGroup,
  getPermissionContext,
  roleHasPermission,
} from "../../../utils/permissions";
import { Permission } from "../../../types/permissions";
import { sanitizeFilename } from "../../../utils/sanitizeFilename";

interface Row extends RowDataPacket {
  full_name: string | null;
  pinfl: string | null;
  email: string | null;
}

export default defineEventHandler(async (event) => {
  try {
    const context = await getPermissionContext(event);
    if (!context) {
      throw createError({ statusCode: 401, statusMessage: "Unauthorized", message: "Требуется авторизация" });
    }
    if (
      !roleHasPermission(context, Permission.GROUPS_VIEW_ALL) &&
      !roleHasPermission(context, Permission.GROUPS_VIEW_OWN)
    ) {
      throw createError({ statusCode: 403, statusMessage: "Forbidden", message: "Недостаточно прав для просмотра группы" });
    }

    const groupId = getRouterParam(event, "id");
    if (!groupId) {
      throw createError({ statusCode: 400, statusMessage: "Bad Request", message: "ID группы не указан" });
    }
    if (!(await canAccessGroup(context, groupId))) {
      throw createError({ statusCode: 403, statusMessage: "Forbidden", message: "Нет доступа к этой группе" });
    }

    const groups = await executeQuery<RowDataPacket[]>(
      "SELECT code FROM study_groups WHERE id = ? LIMIT 1",
      [groupId],
    );
    if (!groups[0]) {
      throw createError({ statusCode: 404, statusMessage: "Not Found", message: "Группа не найдена" });
    }

    const rows = await executeQuery<Row[]>(
      `SELECT s.full_name, s.pinfl, u.email
       FROM study_group_students sgs
       JOIN students s ON s.id = sgs.student_id
       LEFT JOIN users u ON u.id = s.user_id
       WHERE sgs.group_id = ?
       ORDER BY s.full_name`,
      [groupId],
    );

    const people = rows
      .map((r) => {
        // «Фамилия Имя» (без отчества), как в образце
        const name = (r.full_name ?? "").replace(/\s+/g, " ").trim().split(" ").slice(0, 2).join(" ").toUpperCase();
        const login = r.email ?? "";
        // Начальный пароль = ПИНФЛ; у слушателей без ПИНФЛ (логин 000014@student.local) = номер из логина
        const password = login ? (r.pinfl || login.split("@")[0] || "") : "";
        return { name, login, password };
      })
      .filter((p) => p.name);

    const numWidth = String(people.length).length;
    const nameWidth = Math.max(0, ...people.map((p) => p.name.length));
    const loginWidth = Math.max(0, ...people.map((p) => p.login.length));

    const lines = people.map((p, i) => {
      const num = `${i + 1}.`.padEnd(numWidth + 1);
      return `${num} ${p.name.padEnd(nameWidth)} || ${p.login.padEnd(loginWidth)} || ${p.password}`.trimEnd();
    });

    // BOM — чтобы Блокнот корректно открыл UTF-8
    const buffer = Buffer.from("﻿" + lines.join("\r\n") + "\r\n", "utf8");
    const fileName = `${sanitizeFilename(groups[0].code)}.txt`;

    setHeader(event, "Content-Type", "text/plain; charset=utf-8");
    setHeader(event, "Content-Disposition", `attachment; filename="${fileName}"`);
    setHeader(event, "Content-Length", buffer.byteLength);
    setHeader(event, "Cache-Control", "no-store");
    return send(event, buffer);
  } catch (error: any) {
    if (error.statusCode) throw error;
    console.error("[API] Ошибка формирования списка логинов группы:", error);
    throw createError({ statusCode: 500, statusMessage: "Ошибка формирования списка логинов" });
  }
});
