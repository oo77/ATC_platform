/**
 * Выбор порядкового номера сертификата и защита от повторной выдачи
 * одного номера параллельными запросами.
 */

/**
 * continue  — следующий после последнего номера ряда (шаблоны с одним форматом);
 * fill_gaps — сначала пропущенные номера, а когда их нет — как continue.
 */
export const CERTIFICATE_NUMBERING_MODES = ["continue", "fill_gaps"] as const;

export type CertificateNumberingMode =
  (typeof CERTIFICATE_NUMBERING_MODES)[number];

export interface NumberParts {
  format: string; // например "ATC{YY}_{CODE}_{NUM}"
  fullYear: string; // "2026"
  courseCode: string;
}

const MAX_ATTEMPTS = 1000; // Защита от бесконечного цикла

export function formatCertificateNumber(
  { format, fullYear, courseCode }: NumberParts,
  sequence: number,
): string {
  return format
    .replace("{YY}", fullYear.slice(-2))
    .replace("{YYYY}", fullYear)
    .replace("{CODE}", courseCode)
    .replace("{NUM}", sequence.toString().padStart(4, "0"));
}

/**
 * Порядковые части уже выданных номеров. Берутся только номера текущего года,
 * подходящие под формат. Код курса любой: ряд общий для всех курсов.
 */
export function extractSequenceNumbers(
  certificateNumbers: string[],
  { format, fullYear }: Pick<NumberParts, "format" | "fullYear">,
): number[] {
  const pattern = format
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace("\\{YY\\}", fullYear.slice(-2))
    .replace("\\{YYYY\\}", fullYear)
    .replace("\\{CODE\\}", ".*?")
    .replace("\\{NUM\\}", "(\\d+)");
  const regex = new RegExp(`^${pattern}$`, "i");

  return certificateNumbers.flatMap((value) => {
    const match = regex.exec(value);
    return match?.[1] ? [parseInt(match[1], 10)] : [];
  });
}

export async function pickCertificateNumber(options: {
  parts: NumberParts;
  mode: CertificateNumberingMode;
  lastNumber: number;
  /** Номера всех сертификатов шаблонов с этим форматом, включая отозванные */
  seriesNumbers: string[];
  /** Занят ли номер где угодно (другой шаблон, ручной ввод, импорт) */
  isTaken: (certificateNumber: string) => Promise<boolean>;
}): Promise<{ certificateNumber: string; sequence: number }> {
  const { parts, mode, lastNumber, seriesNumbers, isTaken } = options;
  const used = new Set(extractSequenceNumbers(seriesNumbers, parts));
  const max = Math.max(0, ...used);

  if (mode === "fill_gaps" && used.size > 0) {
    // Пропуски — только между первым и последним выданным номером: нумерация
    // ряда может начинаться не с 0001, и номера до неё заняты вне системы
    for (let sequence = Math.min(...used) + 1; sequence < max; sequence++) {
      if (used.has(sequence)) continue;
      const certificateNumber = formatCertificateNumber(parts, sequence);
      if (!(await isTaken(certificateNumber))) {
        return { certificateNumber, sequence };
      }
    }
  }

  const start = Math.max(lastNumber, max) + 1;
  for (let sequence = start; sequence < start + MAX_ATTEMPTS; sequence++) {
    const certificateNumber = formatCertificateNumber(parts, sequence);
    if (!(await isTaken(certificateNumber))) {
      return { certificateNumber, sequence };
    }
  }

  throw new Error(
    `Не удалось сгенерировать уникальный номер сертификата после ${MAX_ATTEMPTS} попыток`,
  );
}

// ----------------------------------------------------------------------------
// Бронь номеров. Номер выбирается до генерации PDF, а запись сертификата
// появляется после неё — всё это время номер не должен достаться другому.
// Хранится в памяти: приложение работает одним процессом.
// ----------------------------------------------------------------------------

const reservedNumbers = new Set<string>();
let queue: Promise<unknown> = Promise.resolve();

/** Выполняет задачи строго по очереди */
export function withNumberingLock<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task);
  queue = result.catch(() => {});
  return result;
}

export function isCertificateNumberReserved(certificateNumber: string): boolean {
  return reservedNumbers.has(certificateNumber);
}

export function reserveCertificateNumber(certificateNumber: string): void {
  reservedNumbers.add(certificateNumber);
}

/**
 * Снять бронь: после сохранения сертификата или при ошибке выдачи. Идёт через
 * общую очередь, чтобы идущий в этот момент подбор не счёл номер свободным.
 */
export function releaseCertificateNumber(
  certificateNumber: string,
): Promise<void> {
  return withNumberingLock(async () => {
    reservedNumbers.delete(certificateNumber);
  });
}
