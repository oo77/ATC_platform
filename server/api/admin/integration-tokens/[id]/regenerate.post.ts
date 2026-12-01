/** Перевыпустить секрет токена. POST /api/admin/integration-tokens/:id/regenerate */
import { createError, defineEventHandler, getRouterParam } from "h3";
import { Permission, requirePermission } from "../../../../utils/permissions";
import { regenerateToken } from "../../../../utils/integrationTokens";

export default defineEventHandler(async (event) => {
  await requirePermission(event, Permission.SETTINGS_MANAGE);
  const id = String(getRouterParam(event, "id") || "");
  const token = await regenerateToken(id);
  if (!token) throw createError({ statusCode: 404, message: "Токен не найден" });
  console.log(`[IntegrationTokens] regenerated ${id}`);
  return { success: true, id, token };
});
