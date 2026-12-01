import { defineEventHandler } from "h3";
import { getAllInstructors } from "../../repositories/instructorRepository";
import { verifyPlannerToken } from "../../utils/plannerToken";

export default defineEventHandler(async (event) => {
  await verifyPlannerToken(event, "instructors");

  console.log("[Integration] GET /api/integration/instructors");

  const instructors = await getAllInstructors(true);

  // Маппим данные для planner (адаптируем под структуру Instructor в course planner)
  const result = instructors.map((instructor) => ({
    id: instructor.id,
    name: instructor.fullName,
    email: instructor.email || null,
    phone: instructor.phone || null,
    bio: null,
    specialization: instructor.specialty || null,
    active: instructor.isActive,
    // ПИНФЛ из ATC_platform (passportData)
    passportData: instructor.passportData || null,
    // Дополнительные поля из ATC_platform
    hireDate: instructor.hireDate,
    maxHours: instructor.maxHours,
    education: instructor.education,
    university: instructor.university,
    academic_degree: instructor.academic_degree,
    academic_rank: instructor.academic_rank,
    languages: instructor.languages,
  }));

  console.log(`[Integration] ${result.length} instructors found`);

  return {
    success: true,
    instructors: result,
  };
});