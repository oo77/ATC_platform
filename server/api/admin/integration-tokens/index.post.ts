/** Создать токен. Секрет возвращается только в этом ответе. POST /api/admin/integration-tokens */
import { createError, defineEventHandler, readBody } from "h3";
import { Permission, requirePermission } from "../../../utils/permissions";
import { createToken, tokenInputSchema } from "../../../utils/integrationTokens";

export default defineEventHandler(async (event) => {
  const user = await requirePermission(event, Permission.SETTINGS_MANAGE);
  const parsed = tokenInputSchema.safeParse(await readBody(event));
  if (!parsed.success) {
    throw createError({ statusCode: 400, message: parsed.error.issues[0]?.message || "Неверные данные токена" });
  }
  const created = await createToken(parsed.data, user.userId);
  console.log(`[IntegrationTokens] created "${parsed.data.name}" (${created.id})`);
  return { success: true, ...created };
});
