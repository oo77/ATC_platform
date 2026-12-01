import { describe, expect, it } from "vitest";
import { createOrganizationMatcher } from "../../../server/utils/organizationMatcher";

const match = createOrganizationMatcher([
  { id: "stratos", name: '"STRATOS" MCHJ', name_en: '"STRATOS" LLC' },
  { id: "humo", name: "“Toshkent Humo xalqaro aeroporti” MChJ", name_en: "TASHKENT-HUMO INTERNATIONAL AIRPORT LLC" },
  { id: "humoShort", name: "Toshkent Humo" },
  { id: "tas", name: "AP TASHKENT", name_en: "TASHKENT INTERNATIONAL AIRPORT LLC" },
  { id: "khiva", name: "FLY KHIVA" },
  { id: "khivaGroup", name: "Fly Khiva Group", name_en: "FLY KHIVA GROUP LLC" },
  { id: "inn", name: "CARGO", inn: "123456789" },
]);
const id = (name: string | null, tin?: string) => match({ name, tin })?.id ?? null;

describe("organizationMatcher", () => {
  it("ignores case, quotes, legal form and Cyrillic", () => {
    expect(id("stratos")).toBe("stratos");
    expect(id("Stratos")).toBe("stratos");
    expect(id("ООО «STRATOS»")).toBe("stratos");
    expect(id("СТРАТОС МЧЖ")).toBe("stratos");
  });

  it("matches translations and INN", () => {
    expect(id("Tashkent International Airport")).toBe("tas");
    expect(id("что угодно", "123456789")).toBe("inn");
  });

  it("does not accept partial matches", () => {
    expect(id("Fly Khiva")).toBe("khiva");
    expect(id("Fly Khiva Group")).toBe("khivaGroup");
    expect(id("Toshkent Humo")).toBe("humoShort");
    expect(id("Toshkent")).toBeNull();
    expect(id("Stratos Aviation")).toBeNull();
    expect(id(null)).toBeNull();
    expect(id("MCHJ")).toBeNull();
  });
});
