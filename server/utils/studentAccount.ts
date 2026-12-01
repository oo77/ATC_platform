/**
 * Учётная запись слушателя — одна логика для создания вручную и из Course Planner.
 * Логин: ПИНФЛ@student.local, пароль по умолчанию — ПИНФЛ, роль STUDENT.
 */
import { randomUUID } from "crypto";
import type { RowDataPacket } from "mysql2/promise";
import { executeQuery } from "./db";
import { hashPassword } from "./auth";

export const studentAccountEmail = (pinfl: string) => `${pinfl}@student.local`;

/** Создать пользователя слушателя или вернуть id уже существующего с таким логином */
export async function ensureStudentUser(data: {
  fullName: string;
  pinfl: string;
  organization: string;
  position: string;
  password?: string;
}): Promise<{ userId: string; created: boolean }> {
  const email = studentAccountEmail(data.pinfl);
  const existing = await executeQuery<RowDataPacket[]>(
    "SELECT id FROM users WHERE email = ? LIMIT 1",
    [email],
  );
  if (existing[0]) return { userId: existing[0].id, created: false };

  const userId = randomUUID();
  const passwordHash = await hashPassword(data.password || data.pinfl);
  await executeQuery(
    `INSERT INTO users (id, role, name, email, password_hash, pinfl, workplace, position, created_at, updated_at)
     VALUES (?, 'STUDENT', ?, ?, ?, ?, ?, ?, NOW(3), NOW(3))`,
    [userId, data.fullName, email, passwordHash, data.pinfl, data.organization, data.position],
  );
  return { userId, created: true };
}
