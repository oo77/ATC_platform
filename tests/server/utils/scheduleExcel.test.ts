import { describe, it, expect } from "vitest";
import {
  assignGroupColors,
  computeHourSpans,
  shortenDiscipline,
  formatMinutes,
  isMixedPair,
  shortPersonName,
  abbreviateAviation,
  abbreviateDiscipline,
  eventKindCell,
  compareLocations,
  formatShortDate,
  type ExcelPeriod,
} from "../../../server/utils/scheduleExcel";
import { latinToCyrillic } from "../../../shared/utils/latinToCyrillic";

const GRID: ExcelPeriod[] = [
  ["9:00", "9:40"], ["9:40", "10:20"], ["10:30", "11:10"], ["11:10", "11:50"],
  ["12:00", "12:40"], ["12:40", "13:20"], ["14:00", "14:40"], ["14:40", "15:20"],
  ["15:30", "16:10"], ["16:10", "16:50"],
].map(([startTime, endTime], i) => ({ periodNumber: i + 1, startTime, endTime }));

const render = (mixed: number[], ending: number[] = []) =>
  [...computeHourSpans(GRID, new Set(mixed), new Set(ending))]
    .map(([n, s]) => `${n}:${formatMinutes(s.start)}-${formatMinutes(s.end)}`)
    .join(" ");

const ev = (id: string, discipline: string, eventType: string) =>
  ({ id, title: discipline, discipline: { id: discipline, name: discipline }, eventType }) as any;

describe("computeHourSpans", () => {
  it("занятие кончается на 5 часу (перед обедом) — после обеда всё равно с 14:00", () => {
    expect(render([], [3])).toContain("5:12:00-12:45 6:12:45-13:25 7:14:00-14:40 8:14:40-15:20 9:15:30-16:10");
  });

  it("смешанная пара перед обедом не сдвигает время после обеда", () => {
    expect(render([3])).toContain("5:12:00-12:45 6:12:50-13:35 7:14:00-14:40");
  });

  it("обычные пары — по сетке 40 минут", () => {
    expect(render([])).toContain("7:14:00-14:40 8:14:40-15:20 9:15:30-16:10 10:16:10-16:50");
  });

  it("практика на 7 часу, экзамен на 8: 14:00-14:45 и 14:50-15:35, 5-я пара сдвигается", () => {
    expect(render([4])).toContain("7:14:00-14:45 8:14:50-15:35 9:15:45-16:25 10:16:25-17:05");
  });

  it("смешанная первая пара сдвигает все следующие", () => {
    expect(render([1])).toContain("1:9:00-9:45 2:9:50-10:35 3:10:45-11:25 4:11:25-12:05");
  });

  it("занятие кончается на нечётном часе — последний час 45 минут, следующие пары сдвигаются на 5 минут", () => {
    const r = render([], [4]);
    expect(r).toContain("5:12:00-12:40 6:12:40-13:20 7:14:00-14:45 8:14:45-15:25");
    expect(r).toContain("9:15:35-16:15");
  });

  it("занятие кончается на 3 часу: 10:30-11:15, 4 час 11:15-11:55, пары до обеда +5 минут, после обеда — с 14:00", () => {
    expect(render([], [2])).toContain("3:10:30-11:15 4:11:15-11:55 5:12:05-12:45 6:12:45-13:25 7:14:00-14:40 8:14:40-15:20");
  });
});

describe("isMixedPair", () => {
  it("практика → экзамен и смена дисциплины — особая пара", () => {
    expect(isMixedPair(ev("1", "A", "practice"), ev("2", "A", "assessment"))).toBe(true);
    expect(isMixedPair(ev("1", "A", "theory"), ev("2", "A", "assessment"))).toBe(true);
    expect(isMixedPair(ev("1", "A", "theory"), ev("2", "B", "theory"))).toBe(true);
  });

  it("то же занятие, теория → практика без экзамена — обычная пара", () => {
    expect(isMixedPair(ev("1", "A", "theory"), ev("1", "A", "theory"))).toBe(false);
    expect(isMixedPair(ev("1", "A", "theory"), ev("2", "A", "practice"))).toBe(false);
    expect(isMixedPair(undefined, ev("2", "A", "assessment"))).toBe(false);
  });
});

describe("имена инструкторов", () => {
  it("латиница → русский", () => {
    expect(latinToCyrillic("Yunusov Xurshid")).toBe("Юнусов Хуршид");
    expect(shortPersonName("Jalilov Otabek Ahmadovich")).toBe("Джалилов О.");
    expect(shortPersonName("O'rinov G'ayrat")).toBe("Уринов Г.");
  });

  it("кириллица не меняется", () => {
    expect(shortPersonName("Кашаев Рустам Олегович")).toBe("Кашаев Р.");
  });
});

describe("shortenDiscipline", () => {
  it("до трёх слов — без изменений", () => {
    expect(shortenDiscipline("Авиационная  безопасность")).toEqual({
      text: "Авиационная безопасность",
      truncated: false,
    });
  });
  it("больше трёх слов — первые три и «...»", () => {
    expect(shortenDiscipline("Авиационная безопасность для персонала аэропорта").text).toBe(
      "Авиационная безопасность для\u00A0...",
    );
  });
});

describe("assignGroupColors", () => {
  it("пока хватает палитры — у каждой группы свой цвет", () => {
    const grid = [["a", "b", "c"], ["d", null, "e"]];
    const colors = assignGroupColors(grid, 9);
    expect(new Set(colors.values()).size).toBe(5);
  });

  it("больше групп, чем цветов: соседи по строке и по вертикали не совпадают", () => {
    // 4 дорожки, 3 цвета, 12 групп
    const grid = [
      ["g1", "g2", "g3", "g4"],
      ["g1", "g2", "g3", "g4"],
      ["g5", "g6", "g7", "g8"],
      ["g9", "g10", "g11", "g12"],
    ];
    const colors = assignGroupColors(grid, 3);
    grid.forEach((row, r) => {
      row.forEach((key, c) => {
        if (c + 1 < row.length) expect(colors.get(key)).not.toBe(colors.get(row[c + 1]!));
        const below = grid[r + 1]?.[c];
        if (below && below !== key) expect(colors.get(key)).not.toBe(colors.get(below));
      });
    });
  });

  it("соседство через пустую дорожку тоже учитывается", () => {
    const colors = assignGroupColors([["a", null, "b"], ["c", null, "d"]], 2);
    expect(colors.get("a")).not.toBe(colors.get("b"));
    expect(colors.get("c")).not.toBe(colors.get("d"));
  });
});

describe("порядок мест проведения", () => {
  it("ATC 203, 205, 317, 202, 215 — первыми, остальные по алфавиту", () => {
    const names = ["AP Andijon", "ATC 202", "Cargo Tashkent", "ATC 215", "ATC 317 (ВК-14)", "ATC 205", "ATC 203", "Без аудитории"];
    expect([...names].sort(compareLocations)).toEqual([
      "ATC 203", "ATC 205", "ATC 317 (ВК-14)", "ATC 202", "ATC 215", "AP Andijon", "Cargo Tashkent", "Без аудитории",
    ]);
  });
  it("кириллическое «АТС» и номер с другим хвостом цифр не путаются", () => {
    expect(["ATC 2031", "АТС 203"].sort(compareLocations)).toEqual(["АТС 203", "ATC 2031"]);
  });
});

describe("abbreviateAviation", () => {
  it("любая форма «Авиационн…» → «Авиа»", () => {
    expect(abbreviateAviation("Авиационная безопасность")).toBe("Авиа безопасность");
    expect(abbreviateAviation("Подготовка авиационных специалистов")).toBe("Подготовка авиа специалистов");
    expect(abbreviateAviation("Авиационно-спасательные работы")).toBe("Авиа-спасательные работы");
    expect(abbreviateAviation("АВИАЦИОННЫЕ перевозки")).toBe("АВИА перевозки");
    expect(abbreviateAviation("Авиация общего назначения")).toBe("Авиация общего назначения");
  });
});

describe("formatShortDate", () => {
  it("23.11.2026 → «23 Ноя.»", () => {
    expect(formatShortDate(new Date(2026, 10, 23))).toBe("23 Ноя.");
    expect(formatShortDate(new Date(2026, 0, 5))).toBe("5 Янв.");
  });
});

describe("abbreviateDiscipline", () => {
  it("«Эксплуатационн…» → «Экспл-н…»", () => {
    expect(abbreviateDiscipline("Обеспечение эксплуатационной безопасности")).toBe("Обеспечение экспл-ной безопасности");
    expect(abbreviateDiscipline("ЭКСПЛУАТАЦИОННЫЕ требования")).toBe("ЭКСПЛ-НЫЕ требования");
    expect(abbreviateDiscipline("Эксплуатационная авиационная техника")).toBe("Экспл-ная авиа техника");
  });
});

describe("eventKindCell", () => {
  it("экзамен в ATC 317 — «Э КТ», в других аудиториях — «Э»", () => {
    expect(eventKindCell("assessment", "ATC 317 (ПК-14)")).toBe("Э КТ");
    expect(eventKindCell("assessment", "ATC 203")).toBe("Э");
    expect(eventKindCell("theory", "ATC 317 (ПК-14)")).toBe(eventKindCell("theory", "ATC 203"));
  });
});
