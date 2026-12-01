import { defineEventHandler } from "h3";
import { executeQuery } from "../../utils/db";
import type { RowDataPacket } from "mysql2/promise";
import { verifyPlannerToken } from "../../utils/plannerToken";

interface CourseRow extends RowDataPacket {
  code: string;
  name: string;
  short_name: string;
  description: string | null;
  course_type: "КПП" | "КПК";
  total_hours: number;
  is_active: boolean;
}

export default defineEventHandler(async (event) => {
  await verifyPlannerToken(event, "courses");

  console.log("[Integration] GET /api/integration/courses");

  const sql = `
    SELECT code, name, short_name, description, course_type, total_hours, is_active
    FROM courses
    WHERE is_active = 1
      AND (is_archived = 0 OR is_archived IS NULL)
    ORDER BY name ASC
  `;

  const rows = await executeQuery<CourseRow[]>(sql);

  const courses = rows.map((row) => ({
    code: row.code,
    name: row.name,
    shortName: row.short_name,
    description: row.description,
    courseType: row.course_type,
    totalHours: row.total_hours,
    isActive: Boolean(row.is_active),
  }));

  console.log(`[Integration] ${courses.length} courses found`);

  return {
    success: true,
    courses,
  };
});