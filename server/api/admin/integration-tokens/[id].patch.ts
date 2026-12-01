/** Изменить токен (в том числе отключить / включить). PATCH /api/admin/integration-tokens/:id */
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import { Permission, requirePermission } from "../../../utils/permissions";
import { tokenPatchSchema, updateToken } from "../../../utils/integrationTokens";

export default defineEventHandler(async (event) => {
  await requirePermission(event, Permission.SETTINGS_MANAGE);
  const id = String(getRouterParam(event, "id") || "");
  const parsed = tokenPatchSchema.safeParse(await readBody(event));
  if (!parsed.success) {
    throw createError({ statusCode: 400, message: parsed.error.issues[0]?.message || "Неверные данные токена" });
  }
  if (!(await updateToken(id, parsed.data))) throw createError({ statusCode: 404, message: "Токен не найден" });
  console.log(`[IntegrationTokens] updated ${id}: ${Object.keys(parsed.data).join(", ")}`);
  return { success: true };
});
