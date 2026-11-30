import { beforeEach, describe, expect, it, vi } from "vitest";

// Имитация БД: счётчик шаблона и таблица выданных сертификатов
const db = { lastNumber: 0, format: "ATC{YY}_{CODE}_{NUM}", own: [] as string[], other: [] as string[], sibling: { lastNumber: 0, numbers: [] as string[] } };

vi.mock("../../../server/utils/db", () => ({
  executeQuery: vi.fn(),
  executeTransaction: async (callback: (connection: unknown) => unknown) =>
    callback({
      query: async (sql: string, params: unknown[]) => {
        if (sql.includes("MAX(last_number)")) {
          return [[{ last_number: Math.max(db.lastNumber, db.sibling.lastNumber) }]];
        }
        if (sql.includes("JOIN certificate_templates")) {
          return [[...db.own, ...db.sibling.numbers].map((certificate_number) => ({ certificate_number }))];
        }
        if (sql.includes("FROM certificate_templates")) {
          return [[{ number_format: db.format, last_number: db.lastNumber }]];
        }
        if (sql.includes("WHERE certificate_number")) {
          const taken = [...db.own, ...db.sibling.numbers, ...db.other].includes(params[0] as string);
          return [taken ? [{ id: "x" }] : []];
        }
        if (sql.startsWith("UPDATE certificate_templates")) {
          db.lastNumber = params[0] as number;
          return [{}];
        }
        throw new Error(`Неожиданный запрос: ${sql}`);
      },
    }),
}));

import { generateCertificateNumber } from "../../../server/repositories/certificateTemplateRepository";
import {
  releaseCertificateNumber,
  type CertificateNumberingMode,
} from "../../../server/utils/certificateNumbering";

const num = (sequence: number, code = "AB") =>
  `ATC26_${code}_${String(sequence).padStart(4, "0")}`;

// Выдача так же, как в API: номер → запись сертификата → снятие брони
async function issue(mode?: CertificateNumberingMode, code = "AB") {
  const number = await generateCertificateNumber("tpl", code, mode);
  db.own.push(number);
  await releaseCertificateNumber(number);
  return number;
}

const issued: string[] = [];
async function reserveOnly(mode: CertificateNumberingMode) {
  const number = await generateCertificateNumber("tpl", "AB", mode);
  issued.push(number);
  return number;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
  await Promise.all(issued.splice(0).map(releaseCertificateNumber));
  db.format = "ATC{YY}_{CODE}_{NUM}";
  db.lastNumber = 4;
  db.own = [num(1), num(2), num(4)];
  db.other = [];
  db.sibling = { lastNumber: 0, numbers: [] };
});

describe("generateCertificateNumber", () => {
  it("по умолчанию продолжает с последнего номера", async () => {
    expect(await issue()).toBe(num(5));
    expect(db.lastNumber).toBe(5);
  });

  it("группе сначала раздаёт пропуски, потом продолжает с последнего", async () => {
    db.lastNumber = 6;
    db.own = [num(1), num(2), num(4), num(6)];

    expect([
      await issue("fill_gaps"),
      await issue("fill_gaps"),
      await issue("fill_gaps"),
      await issue("fill_gaps"),
    ]).toEqual([num(3), num(5), num(7), num(8)]);
    expect(db.lastNumber).toBe(8);
  });

  it("заполнение пропуска не откатывает счётчик", async () => {
    expect(await issue("fill_gaps")).toBe(num(3));
    expect(db.lastNumber).toBe(4);
    expect(await issue("continue")).toBe(num(5));
  });

  it("не считает пропусками номера до первого выданного", async () => {
    db.lastNumber = 19;
    db.own = [num(18), num(19)];
    expect(await issue("fill_gaps")).toBe(num(20));
  });

  it("продолжает после последнего номера другого шаблона с тем же форматом", async () => {
    // Как OTP-B-757 (дошёл до 20) рядом с OTP-B (дошёл до 227)
    db.lastNumber = 20;
    db.own = [num(11), num(20)];
    db.sibling = { lastNumber: 227, numbers: [num(21), num(227)] };
    expect(await issue()).toBe(num(228));
    expect(await issue()).toBe(num(229));
    expect(db.lastNumber).toBe(229);
  });

  it("берёт пропуски из общего ряда", async () => {
    db.lastNumber = 2;
    db.own = [num(1), num(2)];
    db.sibling = { lastNumber: 5, numbers: [num(3), num(5)] };
    expect(await issue("fill_gaps")).toBe(num(4));
    expect(await issue("fill_gaps")).toBe(num(6));
  });

  it("пропускает номер, занятый другим шаблоном или ручным вводом", async () => {
    db.other = [num(3), num(5)];
    expect(await issue("fill_gaps")).toBe(num(6));
  });

  it("продолжает с наибольшего номера, если счётчик отстал", async () => {
    db.lastNumber = 0;
    expect(await issue("continue")).toBe(num(5));
  });

  it("не переиспользует номер удалённого последнего сертификата в обычном режиме", async () => {
    db.lastNumber = 7;
    expect(await issue("continue")).toBe(num(8));
  });

  it("считает номера всех кодов курса одним рядом", async () => {
    db.own = [num(1), num(2, "CD"), num(4)];
    expect(await issue("fill_gaps", "CD")).toBe(num(3, "CD"));
  });

  it("работает с форматом без подчёркивания перед номером", async () => {
    db.format = "ATC{YY}/AB/SSTK-{NUM}";
    db.lastNumber = 0;
    db.own = ["ATC26/AB/SSTK-0013", "ATC26/AB/SSTK-0015"];
    expect(await issue("fill_gaps")).toBe("ATC26/AB/SSTK-0014");
    expect(await issue("continue")).toBe("ATC26/AB/SSTK-0016");
  });

  it.each(["continue", "fill_gaps"] as const)(
    "не выдаёт один номер параллельным запросам, пока сертификат не сохранён (%s)",
    async (mode) => {
      db.lastNumber = 6;
      db.own = [num(1), num(6)];
      const numbers = await Promise.all([
        reserveOnly(mode),
        reserveOnly(mode),
        reserveOnly(mode),
      ]);
      expect(new Set(numbers).size).toBe(3);
    },
  );

  it("освобождает номер, если выдача не удалась", async () => {
    const failed = await generateCertificateNumber("tpl", "AB", "fill_gaps");
    await releaseCertificateNumber(failed);
    expect(await issue("fill_gaps")).toBe(failed);
  });
});
