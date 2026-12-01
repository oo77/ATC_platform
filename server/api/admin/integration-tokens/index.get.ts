/** Токены внешних систем и состояние общего PLANNER_API_TOKEN. GET /api/admin/integration-tokens */
import { defineEventHandler } from "h3";
import { Permission, requirePermission } from "../../../utils/permissions";
import { legacyTokenUsage, listTokens } from "../../../utils/integrationTokens";
import { getSetting } from "../../../utils/systemSettings";

export default defineEventHandler(async (event) => {
  await requirePermission(event, Permission.SETTINGS_MANAGE);
  const [tokens, legacy, usage] = await Promise.all([listTokens(), getSetting("PLANNER_API_TOKEN", ""), legacyTokenUsage()]);
  return {
    success: true,
    tokens,
    // Значение общего токена не отдаётся — только начало, чтобы его опознать
    legacy: { configured: Boolean(legacy), prefix: legacy ? legacy.slice(0, 8) : null, ...usage },
  };
});
