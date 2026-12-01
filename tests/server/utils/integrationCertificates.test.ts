import { describe, expect, it, vi } from "vitest";

vi.mock("../../../server/utils/db", () => ({ executeQuery: vi.fn() }));

import {
  buildIntegrationWhere,
  mapIntegrationRow,
  parseIntegrationFilters,
  safeArchivePath,
} from "../../../server/utils/integrationCertificates";

describe("parseIntegrationFilters", () => {
  it("разбирает списки, отбрасывает неверные ПИНФЛ и даты", () => {
    const f = parseIntegrationFilters({
      plannerGroupIds: "g1, g2,,",
      pinfls: "12345678901234,123",
      dateFrom: "2026-01-01",
      dateTo: "01.02.2026",
      limit: "999999",
    });
    expect(f.plannerGroupIds).toEqual(["g1", "g2"]);
    expect(f.pinfls).toEqual(["12345678901234"]);
    expect(f.dateFrom).toBe("2026-01-01");
    expect(f.dateTo).toBeUndefined();
    expect(f.limit).toBe(5000);
  });
});

describe("buildIntegrationWhere", () => {
  it("без групп и слушателей — ничего (не вся база)", () => {
    expect(buildIntegrationWhere({ search: "Иванов" })).toBeNull();
  });

  it("группы и слушатели объединяются через OR, фильтры — через AND", () => {
    const built = buildIntegrationWhere({ plannerGroupIds: ["g1"], pinfls: ["12345678901234"], search: "Ив", dateFrom: "2026-01-01" })!;
    expect(built.where).toContain("(g.planner_group_id IN (?) OR s.pinfl IN (?))");
    expect(built.where).toContain("AND (s.full_name LIKE ?");
    expect(built.params).toEqual(["g1", "12345678901234", "%Ив%", "%Ив%", "2026-01-01"]);
  });
});

describe("mapIntegrationRow", () => {
  it("даты — yyyy-MM-dd, отозванный статус сохраняется", () => {
    const c = mapIntegrationRow({
      id: "c1", certificate_number: "ATC-1", status: "revoked",
      issue_date: new Date(2026, 4, 3), group_start_date: "2026-04-01", group_end_date: null,
      pinfl: "1", full_name: "Иванов Иван", planner_group_id: "pg",
    });
    expect(c.status).toBe("revoked");
    expect(c.issueDate).toBe("2026-05-03");
    expect(c.group).toMatchObject({ plannerGroupId: "pg", startDate: "2026-04-01", endDate: null });
  });
});

describe("safeArchivePath", () => {
  it("убирает выход из архива и запрещённые символы", () => {
    expect(safeArchivePath("../../etc/passwd")).toBe("etc/passwd");
    expect(safeArchivePath("/Орг\\Гр:1/Иванов?.pdf")).toBe("Орг/Гр_1/Иванов_.pdf");
    expect(safeArchivePath("../..")).toBeNull();
  });
});
