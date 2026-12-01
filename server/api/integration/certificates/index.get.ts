/**
 * Сертификаты для Course Planner
 * GET /api/integration/certificates?plannerGroupIds=a,b&pinfls=...&search=&course=&dateFrom=&dateTo=&limit=
 *
 * Нужен хотя бы один из plannerGroupIds / pinfls — выгрузки «всей базы» нет.
 * Решение о праве скачивания принимает Course Planner.
 */
import { defineEventHandler, getQuery } from "h3";
import { verifyPlannerToken } from "../../../utils/plannerToken";
import { findIntegrationCertificates, parseIntegrationFilters } from "../../../utils/integrationCertificates";

export default defineEventHandler(async (event) => {
  await verifyPlannerToken(event, "certificates");
  const filters = parseIntegrationFilters(getQuery(event) as Record<string, unknown>);
  const certificates = await findIntegrationCertificates(filters);
  return { success: true, total: certificates.length, certificates };
});
