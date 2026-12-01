import { defineEventHandler } from "h3";
import { verifyPlannerToken } from "../../utils/plannerToken";

export default defineEventHandler(async (event) => {
  await verifyPlannerToken(event);
  console.log("[Integration] GET /api/integration/test");

  return {
    status: "ok",
    message: "Connection successful",
  };
});