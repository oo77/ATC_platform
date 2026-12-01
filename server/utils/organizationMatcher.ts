/**
 * Сопоставление организации из внешнего источника (Course Planner) с организацией ATC.
 * Организации не создаются: если совпадения нет, возвращается null.
 *
 * Порядок: ИНН → название целиком → название без правовой формы и кавычек.
 * «Stratos», «СТРАТОС МЧЖ» и «"STRATOS" MCHJ» — одна организация. Частичные совпадения
 * не принимаются («Fly Khiva» и «Fly Khiva Group» — разные организации).
 */

export interface MatchableOrganization {
  id: string;
  name: string;
  inn?: string | null;
  name_uz?: string | null;
  name_en?: string | null;
  name_ru?: string | null;
}

const CYRILLIC: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "j", з: "z", и: "i", й: "y",
  к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f",
  х: "x", ц: "ts", ч: "ch", ш: "sh", щ: "sh", ъ: "", ы: "i", ь: "", э: "e", ю: "yu", я: "ya",
  ў: "o", қ: "q", ғ: "g", ҳ: "h",
};

/** Правовые формы (уже в латинице после транслитерации) */
const LEGAL_FORMS = new Set([
  "mchj", "mchzh", "mchdj", "ooo", "llc", "ltd", "ao", "aj", "jsc", "oao", "zao", "pao",
  "xk", "qk", "chp", "sp", "gup", "duk",
]);

const words = (value: string): string[] =>
  value
    .toLowerCase()
    .replace(/[а-яёўқғҳ]/g, (c) => CYRILLIC[c] ?? c)
    // апострофы внутри слов (o‘zbekiston) не разделяют слово
    .replace(/(?<=[a-z])['`’‘ʻʼ](?=[a-z])/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

const fullKey = (value: string) => words(value).join("");

const coreKey = (value: string) =>
  words(value)
    .filter((w) => !LEGAL_FORMS.has(w))
    .join("");

export function createOrganizationMatcher<T extends MatchableOrganization>(organizations: T[]) {
  const byInn = new Map<string, T>();
  const byFull = new Map<string, Set<T>>();
  const byCore = new Map<string, Set<T>>();

  const add = (map: Map<string, Set<T>>, key: string, org: T) => {
    if (!key) return;
    const set = map.get(key) ?? new Set<T>();
    set.add(org);
    map.set(key, set);
  };

  for (const org of organizations) {
    if (org.inn) byInn.set(String(org.inn).trim(), org);
    for (const name of [org.name, org.name_uz, org.name_en, org.name_ru]) {
      if (!name) continue;
      add(byFull, fullKey(name), org);
      add(byCore, coreKey(name), org);
    }
  }

  /** Основное название (name) важнее переводов; неоднозначное совпадение не принимается */
  const pick = (set: Set<T> | undefined, name: string, keyOf: (v: string) => string): T | null => {
    if (!set) return null;
    const candidates = Array.from(set);
    if (candidates.length === 1) return candidates[0]!;
    const byMainName = candidates.filter((o) => keyOf(o.name) === keyOf(name));
    return byMainName.length === 1 ? byMainName[0]! : null;
  };

  return (source: { name?: string | null; tin?: string | null } | null | undefined): T | null => {
    const tin = String(source?.tin || "").trim();
    if (tin && byInn.has(tin)) return byInn.get(tin)!;

    const name = String(source?.name || "").trim();
    if (!name) return null;
    return (
      pick(byFull.get(fullKey(name)), name, fullKey) ??
      pick(byCore.get(coreKey(name)), name, coreKey)
    );
  };
}

/** Текст предупреждения, когда организацию слушателя не нашли на платформе */
export const missingOrganizationMessage = (name: string | null | undefined) =>
  name?.trim()
    ? `Организации «${name.trim()}» нет на платформе — слушатель не добавлен`
    : "В Course Planner не указана организация — слушатель не добавлен";
