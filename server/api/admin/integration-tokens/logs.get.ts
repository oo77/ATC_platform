/** Журнал обращений внешних систем. GET /api/admin/integration-tokens/logs?tokenId=&result=&page= */
import { defineEventHandler, getQuery } from "h3";
import { Permission, requirePermission } from "../../../utils/permissions";
import { listIntegrationLogs } from "../../../utils/integrationTokens";

export default defineEventHandler(async (event) => {
  await requirePermission(event, Permission.SETTINGS_MANAGE);
  const q = getQuery(event);
  const data = await listIntegrationLogs({
    tokenId: q.tokenId ? String(q.tokenId).slice(0, 191) : undefined,
    result: q.result ? String(q.result) : undefined,
    page: Number(q.page) || 1,
    pageSize: Number(q.pageSize) || 25,
  });
  return { success: true, ...data };
});
