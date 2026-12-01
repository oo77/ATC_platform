/**
 * API endpoint для создания нового студента
 * POST /api/students
 *
 * ПИНФЛ необязателен. Если он указан — автоматически создаётся учётная запись (user).
 * Логин: ПИНФЛ@student.local, Пароль: ПИНФЛ (или указанный).
 * Без ПИНФЛ слушатель создаётся без учётной записи.
 */

import { createStudent, studentExistsByPinfl, linkStudentToUser } from '../../repositories/studentRepository';
import { ensureStudentUser, studentAccountEmail } from '../../utils/studentAccount';
import { logActivity } from '../../utils/activityLogger';
import { z } from 'zod';
import { Permission, requirePermission } from "../../utils/permissions";

const studentSchema = z.object({
  fullName: z.string().min(1, 'ФИО обязательно'),
  // ПИНФЛ необязателен; если указан — ровно 14 цифр
  pinfl: z
    .union([z.string().trim().regex(/^\d{14}$/, 'ПИНФЛ должен содержать ровно 14 цифр'), z.literal('')])
    .optional()
    .nullable(),
  organization: z.string().min(1, 'Организация обязательна'),
  department: z.string().optional(),
  position: z.string().min(1, 'Должность обязательна'),
  // Опциональный пароль (если не указан — используется ПИНФЛ)
  accountPassword: z.string().min(8, 'Пароль должен быть минимум 8 символов').optional(),
  birthDate: z.string().optional().nullable(),
  photo_base64: z.string().optional().nullable(),
});

export default defineEventHandler(async (event) => {
  // P0-ACCESS: проверка прав доступа
  await requirePermission(event, Permission.STUDENTS_CREATE);

  try {
    const body = await readBody(event);

    console.log('[Students API] Создание студента:', {
      fullName: body.fullName,
      pinfl: body.pinfl,
      createAccount: body.createAccount
    });

    // Валидация
    const validationResult = studentSchema.safeParse(body);
    if (!validationResult.success) {
      return {
        success: false,
        message: 'Ошибка валидации данных',
        errors: validationResult.error.issues.map((e: any) => ({
          field: e.path.join('.'),
          message: e.message,
        })),
      };
    }

    const data = validationResult.data;
    const pinfl = data.pinfl?.trim() || null;

    // Проверка уникальности ПИНФЛ (только если указан)
    if (pinfl && (await studentExistsByPinfl(pinfl))) {
      return {
        success: false,
        message: 'Студент с таким ПИНФЛ уже существует',
        field: 'pinfl',
      };
    }

    let userId: string | null = null;
    let accountEmail: string | null = null;

    // Учётную запись создаём только при наличии ПИНФЛ (общая логика с Course Planner)
    if (pinfl) {
      accountEmail = studentAccountEmail(pinfl);
      ({ userId } = await ensureStudentUser({
        fullName: data.fullName,
        pinfl,
        organization: data.organization,
        position: data.position,
        password: data.accountPassword,
      }));
    }

    // Создаём студента
    const student = await createStudent({
      fullName: data.fullName.trim(),
      pinfl,
      organization: data.organization.trim(),
      department: data.department?.trim() || undefined,
      position: data.position.trim(),
      birthDate: body.birthDate || undefined,
      photo_base64: body.photo_base64 || undefined,
    });

    // Если создали пользователя, связываем со студентом
    if (userId) {
      await linkStudentToUser(student.id, userId);
      console.log(`[Students API] Связан student.id=${student.id} с user.id=${userId}`);
    }

    // Логируем действие
    await logActivity(
      event,
      'CREATE',
      'STUDENT',
      student.id,
      student.fullName,
      {
        pinfl: student.pinfl,
        organization: student.organization,
        accountCreated: !!userId,
        accountEmail: accountEmail || undefined
      }
    );

    return {
      success: true,
      message: userId
        ? 'Студент и учётная запись успешно созданы'
        : 'Студент создан (без учётной записи — не указан ПИНФЛ)',
      student,
      accountEmail,
    };
  } catch (error) {
    console.error('Ошибка создания студента:', error);

    return {
      success: false,
      message: error instanceof Error ? error.message : 'Ошибка при создании студента',
    };
  }
});
