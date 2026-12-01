/**
 * Удалить токен. DELETE /api/admin/integration-tokens/:id
 * id = "legacy" — отключить общий PLANNER_API_TOKEN.
 */
import { createError, defineEventHandler, getRouterParam } from "h3";
import { Permission, requirePermission } from "../../../utils/permissions";
import { deleteToken, LEGACY_TOKEN_ID } from "../../../utils/integrationTokens";
import { clearSettingValue } from "../../../utils/systemSettings";

export default defineEventHandler(async (event) => {
  await requirePermission(event, Permission.SETTINGS_MANAGE);
  const id = String(getRouterParam(event, "id") || "");
  if (id === LEGACY_TOKEN_ID) {
    await clearSettingValue("PLANNER_API_TOKEN");
  } else if (!(await deleteToken(id))) {
    throw createError({ statusCode: 404, message: "Токен не найден" });
  }
  console.log(`[IntegrationTokens] deleted ${id}`);
  return { success: true };
});
