/**
 * Генератор PDF для сертификатов
 *
 * Использует pdf-lib (чистый JS) вместо Puppeteer/Chromium.
 * Поддерживает: текст, переменные, изображения, QR-коды, фигуры, фоны.
 *
 * Система координат:
 *  - HTML/шаблон: (0,0) — верхний левый угол
 *  - pdf-lib:     (0,0) — нижний левый угол
 *  - Конвертация: pdfY = pageHeight - elementY - elementHeight
 */

import {
  PDFDocument,
  PDFFont,
  PDFImage,
  PDFPage,
  StandardFonts,
  rgb,
  degrees,
  PageSizes,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import QRCode from "qrcode";
import sharp from "sharp";
import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";
import type {
  CertificateTemplateData,
  TemplateElement,
  TextElement,
  VariableElement,
  ImageElement,
  QRElement,
  ShapeElement,
  VariableSource,
} from "../types/certificate";

// ============================================================================
// КОНТЕКСТ ПЕРЕМЕННЫХ
// ============================================================================

export interface VariableContext {
  student: {
    id: string;
    fullName: string;
    organization: string;
    organizationUz?: string | null;
    organizationEn?: string | null;
    organizationRu?: string | null;
    position: string;
    department?: string | null;
    pinfl: string;
    /** Средний балл итоговых оценок (как в журнале выдачи сертификатов) */
    averageScore?: number | null;
  };
  course: {
    id: string;
    name: string;
    shortName: string;
    code: string;
    totalHours: number;
  };
  group: {
    id: string;
    code: string;
    startDate: Date | string;
    endDate: Date | string;
    classroom?: string | null;
  };
  certificate: {
    number: string;
    issueDate: Date;
    verificationUrl?: string;
    /** Расширенные функции выдачи: даты в формате YYYY-MM-DD, не заданы — пустая строка */
    theoryDate?: string | null;
    practiceDate?: string | null;
    /** Срок действия; null — бессрочный (переменная пустая) */
    expiryDate?: Date | string | null;
  };
  instructor?: {
    id: string;
    fullName: string;
    shortNameRu?: string | null;
    shortNameUz?: string | null;
    position?: string | null;
  } | null;
  attestation?: {
    examScore?: number | null;
    examDate?: Date | string | null;
    groupName?: string | null;
    chairmanName?: string | null;
    chairmanPosition?: string | null;
  } | null;
}

// ============================================================================
// ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ
// ============================================================================

export function getShortName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length === 0) return fullName;
  const lastName = parts[0];
  const initials = parts
    .slice(1)
    .map((p) => p.charAt(0).toUpperCase() + ".")
    .join("");
  return `${lastName} ${initials}`.trim();
}

export function formatDateFormatted(date: Date | string): string {
  const d = new Date(date);
  const months = [
    "января",
    "февраля",
    "марта",
    "апреля",
    "мая",
    "июня",
    "июля",
    "августа",
    "сентября",
    "октября",
    "ноября",
    "декабря",
  ];
  return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()} года`;
}

function formatDate(date: Date | string): string {
  const d = new Date(date);
  return `${d.getDate().toString().padStart(2, "0")}.${(d.getMonth() + 1).toString().padStart(2, "0")}.${d.getFullYear()}`;
}

/** "November 18, 2026" */
export function formatDateEn(date: Date | string): string {
  const d = new Date(date);
  const months = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/**
 * Дата из поля <input type="date"> (YYYY-MM-DD) → ДД.ММ.ГГГГ.
 * Разбираем строку вручную: new Date("YYYY-MM-DD") — это полночь UTC,
 * и в часовых поясах западнее UTC день съехал бы на предыдущий.
 */
function formatInputDate(value: string | null | undefined): string {
  if (!value) return "";
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : value;
}

/** Средний балл числом: до одного знака после запятой, без лишнего ".0" */
function formatScore(score: number | null | undefined): string {
  if (score == null || !Number.isFinite(score)) return "";
  return String(Math.round(score * 10) / 10);
}

// ============================================================================
// РАЗБОР CSS-ЦВЕТА → pdf-lib RGB
// ============================================================================

function parseCssColor(color: string): { r: number; g: number; b: number } {
  if (!color || color === "transparent") return { r: 0, g: 0, b: 0 };

  // #rrggbb или #rgb
  if (color.startsWith("#")) {
    let hex = color.slice(1);
    if (hex.length === 3)
      hex = hex
        .split("")
        .map((c) => c + c)
        .join("");
    const n = parseInt(hex, 16);
    return {
      r: ((n >> 16) & 255) / 255,
      g: ((n >> 8) & 255) / 255,
      b: (n & 255) / 255,
    };
  }

  // rgb(r, g, b) или rgba(r, g, b, a)
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (m) {
    return {
      r: parseInt(m[1]) / 255,
      g: parseInt(m[2]) / 255,
      b: parseInt(m[3]) / 255,
    };
  }

  return { r: 0, g: 0, b: 0 };
}

// ============================================================================
// КЭШИРОВАНИЕ ШРИФТОВ + ЗАГРУЗКА С GITHUB (google/fonts)
// ============================================================================

const fontCache = new Map<string, Uint8Array>();

// Папка с локальными TTF шрифтами (заполняется через scripts/download-fonts.mjs)
const FONT_ASSETS_DIR = path.join(process.cwd(), "server", "assets", "fonts");
// Дисковый кеш — заполняется автоматически при первой загрузке из сети
const FONT_DISK_CACHE = path.join(process.cwd(), "storage", ".font-cache");

function readLocalFont(filePath: string): Uint8Array | null {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 1000) return null;
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch {
    return null;
  }
}

/**
 * Загружает шрифт через Google Fonts CSS API.
 *
 * Хитрость: запрашиваем CSS с «неизвестным» User-Agent (не браузерным),
 * тогда Google Fonts отдаёт TTF (format truetype) вместо WOFF2 — pdf-lib
 * принимает только TTF/OTF. (С UA от IE8 Google отдаёт EOT — так ломался Inter.)
 *
 * Порядок:
 * 1. Запрос CSS с перечнем шрифтового файла через fonts.googleapis.com
 * 2. Парсим URL шрифта из CSS (src: url(https://fonts.gstatic.com/...))
 * 3. Загружаем сам TTF-файл
 */
const GOOGLE_FONTS_UA = "ATC-Platform-PDF/1.0";

async function fetchFromGoogleFontsApi(
  fontFamily: string,
  weight: number,
): Promise<Uint8Array | null> {
  try {
    const cssUrl = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(fontFamily)}:wght@${weight}&display=swap`;

    const cssRes = await fetch(cssUrl, {
      signal: AbortSignal.timeout(15_000),
      headers: {
        // Небраузерный UA → Google возвращает TTF (не WOFF2 и не EOT)
        "User-Agent":
          GOOGLE_FONTS_UA,
      },
    });

    if (!cssRes.ok) {
      console.warn(
        `[pdfGenerator] Google Fonts API: HTTP ${cssRes.status} для "${fontFamily}" ${weight}`,
      );
      return null;
    }

    const css = await cssRes.text();

    // Извлекаем прямой URL шрифта из CSS.
    // Google Fonts при старом UA возвращает обфусцированный URL без расширения:
    // src: url(https://fonts.gstatic.com/l/font?kit=JTUHjIg1_i6t8kCHKm4532VJOt5-QNFgpCtr6Ew_&skey=...&v=v31)
    // Поэтому НЕ требуем .ttf/.otf в конце — это обфусцированный endpoint, отдающий TTF-байты
    const urlMatch = css.match(/url\((https:\/\/fonts\.gstatic\.com[^)]+)\)/i);
    if (!urlMatch) {
      console.warn(
        `[pdfGenerator] Не удалось извлечь URL шрифта из CSS Google Fonts для "${fontFamily}"`,
      );
      return null;
    }

    const fontUrl = urlMatch[1];
    const fontRes = await fetch(fontUrl, {
      signal: AbortSignal.timeout(15_000),
      headers: {
        "User-Agent":
          GOOGLE_FONTS_UA,
      },
    });

    if (!fontRes.ok) return null;

    const buffer = Buffer.from(await fontRes.arrayBuffer());
    if (buffer.length < 1000) return null;

    // Проверка magic bytes: TTF=0x00010000, OTF=0x4F54544F, TrueType=0x74727565
    const magic = buffer.readUInt32BE(0);
    if (
      magic !== 0x00010000 &&
      magic !== 0x4f54544f &&
      magic !== 0x74727565 &&
      magic !== 0x74797031
    ) {
      console.warn(
        `[pdfGenerator] "${fontFamily}" вернул не TTF/OTF файл (magic=0x${magic.toString(16).padStart(8, "0")})`,
      );
      return null;
    }

    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  } catch (e) {
    console.warn(
      `[pdfGenerator] Ошибка Google Fonts API для "${fontFamily}" ${weight}: ${e}`,
    );
    return null;
  }
}

/**
 * Загружает TTF-шрифт. Порядок поиска:
 * 1. Память (Map — мгновенно)
 * 2. server/assets/fonts/ (TTF скопированные через scripts/copy-system-fonts.ps1)
 * 3. storage/.font-cache/ (дисковый кеш от предыдущих запусков)
 * 4. C:\Windows\Fonts\ (системные Windows-шрифты: Georgia, Arial и др.)
 * 5. Google Fonts CSS API (загрузка по требованию + кеш)
 */
async function fetchFontBytes(
  fontFamily: string,
  weight: number = 400,
): Promise<Uint8Array | null> {
  const key = `${fontFamily.replace(/\s+/g, "_")}-${weight}`;

  // 1. Память
  if (fontCache.has(key)) return fontCache.get(key)!;

  // 2. server/assets/fonts/
  const assetsBytes = readLocalFont(path.join(FONT_ASSETS_DIR, `${key}.ttf`));
  if (assetsBytes) {
    fontCache.set(key, assetsBytes);
    return assetsBytes;
  }

  // 3. Дисковый кеш
  const diskPath = path.join(FONT_DISK_CACHE, `${key}.ttf`);
  const diskBytes = readLocalFont(diskPath);
  if (diskBytes) {
    fontCache.set(key, diskBytes);
    return diskBytes;
  }

  // 4. Windows системные шрифты (Georgia, Arial, Tahoma и др.)
  const winBytes = readWindowsFont(fontFamily, weight);
  if (winBytes) {
    fontCache.set(key, winBytes);
    return winBytes;
  }

  // 5. Загрузка через Google Fonts CSS API (по требованию + кеш на диск)
  const googleBytes = await fetchFromGoogleFontsApi(fontFamily, weight);
  if (googleBytes) {
    // Кешируем на диск для следующих запусков сервера
    try {
      fs.mkdirSync(FONT_DISK_CACHE, { recursive: true });
      fs.writeFileSync(diskPath, Buffer.from(googleBytes));
    } catch {
      /* некритично */
    }
    fontCache.set(key, googleBytes);
    console.log(
      `[pdfGenerator] Шрифт загружен с Google Fonts: ${key} (${Math.round(googleBytes.length / 1024)} KB)`,
    );
    return googleBytes;
  }

  console.warn(`[pdfGenerator] Font not available: ${fontFamily} ${weight}`);
  return null;
}

/**
 * Маппинг системных Windows-шрифтов на файлы в C:\Windows\Fonts
 * Поддерживает кириллицу и другие расширенные наборы символов.
 */
const WINDOWS_FONT_MAP: Record<string, Record<number, string>> = {
  Georgia: { 400: "georgia.ttf", 700: "georgiab.ttf" },
  Arial: { 400: "arial.ttf", 700: "arialbd.ttf" },
  "Arial Unicode MS": { 400: "ARIALUNICODEMS.TTF", 700: "ARIALUNICODEMS.TTF" },
  "Times New Roman": { 400: "times.ttf", 700: "timesbd.ttf" },
  Calibri: { 400: "calibri.ttf", 700: "calibrib.ttf" },
  Segoe: { 400: "segoeui.ttf", 700: "segoeuib.ttf" },
  "Segoe UI": { 400: "segoeui.ttf", 700: "segoeuib.ttf" },
  Verdana: { 400: "verdana.ttf", 700: "verdanab.ttf" },
  Tahoma: { 400: "tahoma.ttf", 700: "tahomabd.ttf" },
};

const WINDOWS_FONTS_DIR = "C:\\Windows\\Fonts";

/** Ищет шрифт в системных папках Windows (C:\Windows\Fonts) */
function readWindowsFont(
  fontFamily: string,
  weight: number,
): Uint8Array | null {
  const fileMap = WINDOWS_FONT_MAP[fontFamily];
  if (!fileMap) return null;

  const fileName = fileMap[weight] ?? fileMap[400];
  if (!fileName) return null;

  // Пробуем несколько регистров имени файла
  const attempts = [
    path.join(WINDOWS_FONTS_DIR, fileName),
    path.join(WINDOWS_FONTS_DIR, fileName.toLowerCase()),
    path.join(WINDOWS_FONTS_DIR, fileName.toUpperCase()),
  ];

  for (const p of attempts) {
    const bytes = readLocalFont(p);
    if (bytes) return bytes;
  }
  return null;
}

/**
 * Загружает fallback-шрифт (если запрошенный не найден).
 * Использует только шрифты из server/assets/fonts/.
 */
async function getFallbackFont(
  pdfDoc: PDFDocument,
  weight: number,
): Promise<PDFFont | null> {
  pdfDoc.registerFontkit(fontkit);

  // Цепочка шрифтов, которые реально есть в server/assets/fonts/
  // И поддерживают кириллицу, латиницу и узбекский
  const fallbackChain = [
    "Montserrat",
    "Lato",
    "Poppins",
    "Ubuntu",
    "Fira Sans",
  ];

  for (const family of fallbackChain) {
    const bytes = await fetchFontBytes(family, weight);
    if (bytes) {
      try {
        return await pdfDoc.embedFont(bytes, { subset: true });
      } catch {
        /* пробуем следующий */
      }
    }
  }
  return null;
}

/**
 * Шрифты, которые встраиваются целиком. У Inter, который сейчас отдаёт
 * Google Fonts, fontkit при урезании до нужных символов теряет большинство
 * букв: «ABDURAXMANOV» печатается как «U O». Целиком шрифт рисуется верно
 * (PDF тяжелее примерно на 300 КБ).
 */
const FONTS_WITHOUT_SUBSET = new Set(["Inter"]);

// Кэш шрифтов на один PDF: шрифт встраивается один раз, а не на каждый текстовый элемент
const embeddedFontCache = new WeakMap<PDFDocument, Map<string, PDFFont>>();

async function getEmbeddedFont(
  pdfDoc: PDFDocument,
  fontFamily: string,
  fontWeight: string,
  fontStyle: string,
): Promise<PDFFont> {
  const weight =
    fontWeight === "bold" || parseInt(fontWeight) >= 700 ? 700 : 400;
  const cacheKey = `${fontFamily}|${weight}|${fontStyle}`;

  let cache = embeddedFontCache.get(pdfDoc);
  if (!cache) {
    cache = new Map();
    embeddedFontCache.set(pdfDoc, cache);
  }
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const font = await loadEmbeddedFont(pdfDoc, fontFamily, fontWeight, fontStyle);
  cache.set(cacheKey, font);
  return font;
}

async function loadEmbeddedFont(
  pdfDoc: PDFDocument,
  fontFamily: string,
  fontWeight: string,
  fontStyle: string,
): Promise<PDFFont> {
  const weight =
    fontWeight === "bold" || parseInt(fontWeight) >= 700 ? 700 : 400;
  const isItalic = fontStyle === "italic";

  // Стандартные шрифты только для латиницы (WinAnsi — нет кириллицы)
  // Times New Roman и Courier используются редко и обычно с латиницей
  const standardFonts: Record<string, StandardFonts> = {
    "Times New Roman": isItalic
      ? weight >= 700
        ? StandardFonts.TimesRomanBoldItalic
        : StandardFonts.TimesRomanItalic
      : weight >= 700
        ? StandardFonts.TimesRomanBold
        : StandardFonts.TimesRoman,
    "Courier New": isItalic
      ? weight >= 700
        ? StandardFonts.CourierBoldOblique
        : StandardFonts.CourierOblique
      : weight >= 700
        ? StandardFonts.CourierBold
        : StandardFonts.Courier,
    Courier: isItalic
      ? weight >= 700
        ? StandardFonts.CourierBoldOblique
        : StandardFonts.CourierOblique
      : weight >= 700
        ? StandardFonts.CourierBold
        : StandardFonts.Courier,
  };

  if (standardFonts[fontFamily]) {
    // Сначала системный TTF (Windows): в нём есть кириллица и узбекские ʻ/‘,
    // которых нет в WinAnsi — иначе такие имена роняют генерацию PDF.
    // Начертания в WINDOWS_FONT_MAP только прямые, курсив — стандартным шрифтом.
    if (!isItalic && WINDOWS_FONT_MAP[fontFamily]) {
      const ttf = await fetchFontBytes(fontFamily, weight);
      if (ttf) {
        pdfDoc.registerFontkit(fontkit);
        try {
          return await pdfDoc.embedFont(ttf, { subset: true });
        } catch {
          /* ниже — стандартный шрифт */
        }
      }
    }
    return pdfDoc.embedFont(standardFonts[fontFamily]);
  }

  // Загружаем запрошенный шрифт из Google Fonts (TTF)
  pdfDoc.registerFontkit(fontkit);
  const fontBytes = await fetchFontBytes(fontFamily, weight);
  if (fontBytes) {
    try {
      return await pdfDoc.embedFont(fontBytes, {
        subset: !FONTS_WITHOUT_SUBSET.has(fontFamily),
      });
    } catch {
      console.warn(
        `[pdfGenerator] Failed to embed font ${fontFamily}, trying Roboto fallback`,
      );
    }
  }

  // Fallback: Roboto — поддерживает кириллицу, латиницу, узбекский
  const roboto = await getFallbackFont(pdfDoc, weight);
  if (roboto) return roboto;

  // Последний резерв: Helvetica (только латиница — для PDF без кириллицы)
  console.warn(
    `[pdfGenerator] Using Helvetica for "${fontFamily}" — Cyrillic may not render`,
  );
  const fallback =
    weight >= 700
      ? isItalic
        ? StandardFonts.HelveticaBoldOblique
        : StandardFonts.HelveticaBold
      : isItalic
        ? StandardFonts.HelveticaOblique
        : StandardFonts.Helvetica;
  return pdfDoc.embedFont(fallback);
}

// ============================================================================
// РАЗРЕШЕНИЕ ПЕРЕМЕННЫХ
// ============================================================================

export function resolveVariable(
  key: VariableSource,
  context: VariableContext,
): string {
  const { student, course, group, certificate } = context;
  const nameParts = student.fullName.split(/\s+/);

  switch (key) {
    case "student.fullName":
      return student.fullName;
    case "student.shortName":
      return getShortName(student.fullName);
    case "student.lastName":
      return nameParts[0] || "";
    case "student.firstName":
      return nameParts[1] || "";
    case "student.middleName":
      return nameParts[2] || "";
    case "student.firstLastName":
      return `${(nameParts[0] || "").toUpperCase()} ${(nameParts[1] || "").toUpperCase()}`.trim();
    case "student.organization":
      return student.organization;
    case "student.organizationUz":
      return student.organizationUz || "";
    case "student.organizationEn": {
      const orgEn = student.organizationEn?.trim();
      return orgEn ? `from ${orgEn}` : "";
    }
    case "student.organizationRu":
      return student.organizationRu || "";
    case "student.position":
      return student.position;
    case "student.department":
      return student.department || "";
    case "student.pinfl":
      return student.pinfl;
    case "student.averageScore":
      return formatScore(student.averageScore);
    case "course.name":
      return course.name;
    case "course.shortName":
      return course.shortName;
    case "course.code":
      return course.code;
    case "course.totalHours":
      return course.totalHours.toString();
    case "course.description":
      return "";
    case "group.code":
      return group.code;
    case "group.startDate":
      return formatDate(group.startDate);
    case "group.endDate":
      return formatDate(group.endDate);
    case "group.classroom":
      return group.classroom || "";
    case "certificate.number":
      return certificate.number;
    case "certificate.issueDate":
      return formatDate(certificate.issueDate);
    case "certificate.issueDateFormatted":
      return formatDateFormatted(certificate.issueDate);
    case "certificate.issueDateEn":
      return formatDateEn(certificate.issueDate);
    case "certificate.theoryDate":
      return formatInputDate(certificate.theoryDate);
    case "certificate.practiceDate":
      return formatInputDate(certificate.practiceDate);
    case "certificate.expiryDate":
      return certificate.expiryDate ? formatDate(certificate.expiryDate) : "";
    case "instructor.fullName":
      return context.instructor?.fullName || "";
    case "instructor.shortName": {
      // Сохранённые сокращения инструктора: русское и узбекское через «/»
      const stored = [
        context.instructor?.shortNameRu,
        context.instructor?.shortNameUz,
      ].filter(Boolean);
      if (stored.length > 0) return stored.join(" / ");
      return context.instructor?.fullName
        ? getShortName(context.instructor.fullName)
        : "";
    }
    case "instructor.shortNameRu":
      if (context.instructor?.shortNameRu) return context.instructor.shortNameRu;
      return context.instructor?.fullName
        ? getShortName(context.instructor.fullName)
        : "";
    case "instructor.shortNameUz":
      return context.instructor?.shortNameUz || "";
    case "instructor.position":
      return context.instructor?.position || "";
    case "attestation.examScore":
      return context.attestation?.examScore != null ? `${Math.round(context.attestation.examScore)}%` : "";
    case "attestation.examDate":
      return context.attestation?.examDate ? formatDate(context.attestation.examDate) : "";
    case "attestation.groupName":
      return context.attestation?.groupName || "";
    case "attestation.chairmanName":
      return context.attestation?.chairmanName || "";
    case "attestation.chairmanPosition":
      return context.attestation?.chairmanPosition || "";
    case "custom":
      return "";
    default:
      console.warn(`[pdfGenerator] Unknown variable: ${key}`);
      return `[${key}]`;
  }
}

// ============================================================================
// ЗАГРУЗКА ИЗОБРАЖЕНИЯ
// ============================================================================

async function loadImageBuffer(url: string): Promise<Buffer | null> {
  try {
    if (url.startsWith("data:image/")) {
      const base64 = url.split(",")[1];
      return Buffer.from(base64, "base64");
    }

    if (url.startsWith("/uploads/") || url.startsWith("/storage/")) {
      const cleanUrl = url.split("?")[0];
      const publicDir = path.join(process.cwd(), "public");
      const filePath = path.join(publicDir, cleanUrl);
      if (fs.existsSync(filePath)) return fs.readFileSync(filePath);
    }

    // Абсолютный URL
    if (url.startsWith("http")) {
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
    }

    return null;
  } catch {
    return null;
  }
}

// ============================================================================
// ПОДГОТОВКА ИЗОБРАЖЕНИЙ ДЛЯ PDF
// ============================================================================
//
// pdf-lib встраивает PNG, полностью распаковывая его в память (RGBA) и заново
// сжимая на JS. Фон шаблона бывает 9909×14032 px (~1200 DPI на A4) — это
// ~0.5 ГБ на одну распаковку, ~30 с работы и >1 ГБ памяти на сертификат.
// Поэтому перед встраиванием уменьшаем картинку до 300 DPI от размера на листе
// (единицы шаблона — CSS px, 96 на дюйм), непрозрачные переводим в JPEG
// и кэшируем результат (память + диск): фон шаблона обрабатывается один раз.

const PRINT_DPI = 300;
const TEMPLATE_UNITS_PER_INCH = 96;
const IMAGE_DISK_CACHE = path.join(process.cwd(), "storage", ".image-cache");
const IMAGE_MEM_CACHE_LIMIT = 30;

type PreparedImage = { bytes: Buffer; kind: "png" | "jpg" };
const preparedImageCache = new Map<string, Promise<PreparedImage>>();

async function prepareImageUncached(
  buf: Buffer,
  boxW: number,
  boxH: number,
  hash: string,
): Promise<PreparedImage> {
  const scale = PRINT_DPI / TEMPLATE_UNITS_PER_INCH;
  const targetW = Math.max(1, Math.round(boxW * scale));
  const targetH = Math.max(1, Math.round(boxH * scale));

  const meta = await sharp(buf, { limitInputPixels: false }).metadata();
  const isSmallEnough =
    (meta.width ?? 0) <= targetW * 1.2 && (meta.height ?? 0) <= targetH * 1.2;
  if (isSmallEnough && (meta.format === "png" || meta.format === "jpeg")) {
    return { bytes: buf, kind: meta.format === "png" ? "png" : "jpg" };
  }

  const diskBase = path.join(IMAGE_DISK_CACHE, `${hash}-${targetW}x${targetH}`);
  for (const kind of ["jpg", "png"] as const) {
    try {
      const cached = fs.readFileSync(`${diskBase}.${kind}`);
      if (cached.length > 0) return { bytes: cached, kind };
    } catch {
      /* нет в кэше */
    }
  }

  // Растягиваем ровно в рамку: drawImage всё равно рисует в w×h,
  // так что вид на листе не меняется
  let pipeline = sharp(buf, { limitInputPixels: false });
  if (!isSmallEnough) pipeline = pipeline.resize(targetW, targetH, { fit: "fill" });
  const resizedPng = await pipeline.png({ compressionLevel: 6 }).toBuffer();

  const opaque = !meta.hasAlpha || (await sharp(resizedPng).stats()).isOpaque;
  const result: PreparedImage = opaque
    ? {
        bytes: await sharp(resizedPng).flatten({ background: "#ffffff" }).jpeg({ quality: 90, mozjpeg: true }).toBuffer(),
        kind: "jpg",
      }
    : { bytes: resizedPng, kind: "png" };

  try {
    fs.mkdirSync(IMAGE_DISK_CACHE, { recursive: true });
    fs.writeFileSync(`${diskBase}.${result.kind}`, result.bytes);
  } catch {
    /* кэш некритичен */
  }
  console.log(
    `[pdfGenerator] Изображение ${meta.width}×${meta.height} → ${targetW}×${targetH} ${result.kind}, ` +
      `${Math.round(buf.length / 1024)} KB → ${Math.round(result.bytes.length / 1024)} KB`,
  );
  return result;
}

/** Картинка, готовая к встраиванию: уменьшенная до 300 DPI для рамки boxW×boxH */
async function prepareImageForPdf(buf: Buffer, boxW: number, boxH: number): Promise<PreparedImage> {
  const hash = createHash("sha1").update(buf).digest("hex").slice(0, 16);
  const key = `${hash}|${Math.round(boxW)}x${Math.round(boxH)}`;
  let p = preparedImageCache.get(key);
  if (!p) {
    p = prepareImageUncached(buf, boxW, boxH, hash).catch((e) => {
      preparedImageCache.delete(key);
      console.warn("[pdfGenerator] Не удалось оптимизировать изображение, встраиваю как есть:", e?.message ?? e);
      const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
      return { bytes: buf, kind: isPng ? "png" : "jpg" } as PreparedImage;
    });
    if (preparedImageCache.size >= IMAGE_MEM_CACHE_LIMIT) {
      preparedImageCache.delete(preparedImageCache.keys().next().value!);
    }
    preparedImageCache.set(key, p);
  }
  return p;
}

/**
 * Встраивает картинку в документ один раз: одинаковый фон на нескольких
 * страницах ссылается на один объект PDF, а не копируется.
 */
async function embedPreparedImage(
  pdfDoc: PDFDocument,
  buf: Buffer,
  boxW: number,
  boxH: number,
): Promise<PDFImage> {
  const prepared = await prepareImageForPdf(buf, boxW, boxH);
  let perDoc = embeddedImages.get(pdfDoc);
  if (!perDoc) {
    perDoc = new Map();
    embeddedImages.set(pdfDoc, perDoc);
  }
  let img = perDoc.get(prepared.bytes);
  if (!img) {
    img = prepared.kind === "png" ? pdfDoc.embedPng(prepared.bytes) : pdfDoc.embedJpg(prepared.bytes);
    perDoc.set(prepared.bytes, img);
  }
  return img;
}
const embeddedImages = new WeakMap<PDFDocument, Map<Buffer, Promise<PDFImage>>>();

// ============================================================================
// ГЕНЕРАЦИЯ PDF
// ============================================================================

interface GeneratePdfOptions {
  templateData: CertificateTemplateData;
  context: VariableContext;
  outputPath: string;
}

/**
 * Основная функция: рисует все элементы шаблона на PDF-странице
 */
async function buildPdf(
  templateData: CertificateTemplateData,
  context: VariableContext,
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  const pageWidth = templateData.width;
  const pageHeight = templateData.height;

  // Нормализация данных (миграция v1 -> v2)
  const pages = templateData.pages && templateData.pages.length > 0
    ? templateData.pages
    : [{
        id: "page_0",
        background: templateData.background,
        elements: templateData.elements || [],
      }];

  for (const pageData of pages) {
    const page = pdfDoc.addPage([pageWidth, pageHeight]);

    // 1. ОТРИСОВКА ФОНА
    if (pageData.background) {
      if (pageData.background.type === "color" && pageData.background.value !== "transparent") {
        const c = parseCssColor(pageData.background.value);
        if (c) {
          page.drawRectangle({
            x: 0,
            y: 0,
            width: pageWidth,
            height: pageHeight,
            color: rgb(c.r, c.g, c.b),
          });
        }
      } else if (pageData.background.type === "image") {
        const buf = await loadImageBuffer(pageData.background.value);
        if (buf) {
          try {
            const pdfImage = await embedPreparedImage(pdfDoc, buf, pageWidth, pageHeight);
            page.drawImage(pdfImage, {
              x: 0,
              y: 0,
              width: pageWidth,
              height: pageHeight,
            });
          } catch (e) {
            console.error("[pdfGenerator] Failed to embed background image", e);
          }
        }
      }
    }

    // 2. ОТРИСОВКА ЭЛЕМЕНТОВ
    const elements = [...(pageData.elements || [])].sort(
      (a, b) => a.zIndex - b.zIndex,
    );

    for (const element of elements) {
      try {
        await drawElement(pdfDoc, page, element, context, pageWidth, pageHeight);
      } catch (e) {
        console.warn(`[pdfGenerator] Failed to draw element ${element.id}:`, e);
      }
    }
  }

  // 3. СОХРАНЕНИЕ
  return await pdfDoc.save();
}

/**
 * Конвертирует Y из системы HTML (top-left) в систему PDF (bottom-left)
 */
function toPdfY(
  htmlY: number,
  elementHeight: number,
  pageHeight: number,
): number {
  return pageHeight - htmlY - elementHeight;
}

/**
 * Вычисляет скорректированный origin (drawX, drawY) для pdf-lib при повороте вокруг центра элемента.
 *
 * pdf-lib применяет rotate вокруг точки (x, y) — нижнего-левого угла в системе PDF.
 * В HTML/CSS шаблоне поворот — всегда вокруг центра (transform-origin: center center).
 *
 * Формула: смещаем точку рисования обратным поворотом offset (-w/2, -h/2) от центра,
 * чтобы после применения поворота pdf-lib визуальный центр элемента остался на месте.
 */
function rotatedOrigin(
  x: number,
  y: number,
  w: number,
  h: number,
  rotDeg: number,
): { drawX: number; drawY: number } {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rad = (-rotDeg * Math.PI) / 180;
  const offX = -w / 2;
  const offY = -h / 2;
  const drawX = cx + offX * Math.cos(rad) - offY * Math.sin(rad);
  const drawY = cy + offX * Math.sin(rad) + offY * Math.cos(rad);
  return { drawX, drawY };
}

/**
 * Высота над базовой линией (ascent) и под ней (descent, положительное)
 * для шрифта и кегля — те же метрики, по которым браузер ставит строку.
 * font.heightAtSize(size, { descender: false }) для TTF-шрифтов врёт:
 * pdf-lib вычитает descent в единицах шрифта без масштабирования.
 */
function fontVerticalMetrics(
  font: PDFFont,
  size: number,
): { ascent: number; descent: number } {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const src = (font as any).embedder?.font;
  if (src && typeof src.unitsPerEm === "number" && src.ascent) {
    // Встроенный TTF/OTF (fontkit)
    return {
      ascent: (src.ascent / src.unitsPerEm) * size,
      descent: (Math.abs(src.descent || 0) / src.unitsPerEm) * size,
    };
  }
  if (src && typeof src.Ascender === "number") {
    // Стандартный шрифт PDF (метрики AFM на 1000 единиц)
    return {
      ascent: (src.Ascender / 1000) * size,
      descent: (Math.abs(src.Descender || 0) / 1000) * size,
    };
  }
  const full = font.heightAtSize(size);
  return { ascent: full * 0.8, descent: full * 0.2 };
}

/**
 * Рисует один элемент шаблона на странице
 */
async function drawElement(
  pdfDoc: PDFDocument,
  page: PDFPage,
  element: TemplateElement,
  context: VariableContext,
  pageWidth: number,
  pageHeight: number,
): Promise<void> {
  const x = element.x;
  const y = toPdfY(element.y, element.height, pageHeight);
  const w = element.width;
  const h = element.height;

  switch (element.type) {
    case "text":
    case "variable": {
      const el = element as TextElement | VariableElement;
      const text =
        element.type === "variable"
          ? resolveVariable((el as VariableElement).variableKey, context)
          : (el as TextElement).content;

      // ── Заливка фона блока (как в редакторе) — под текстом ──
      if (el.backgroundColor && el.backgroundColor !== "transparent") {
        const bgC = parseCssColor(el.backgroundColor);
        const rot = element.rotation ?? 0;
        const { drawX, drawY } =
          rot !== 0 ? rotatedOrigin(x, y, w, h, rot) : { drawX: x, drawY: y };
        page.drawRectangle({
          x: drawX,
          y: drawY,
          width: w,
          height: h,
          color: rgb(bgC.r, bgC.g, bgC.b),
          ...(rot !== 0 ? { rotate: degrees(-rot) } : {}),
        });
      }

      if (!text) break;

      const font = await getEmbeddedFont(
        pdfDoc,
        el.fontFamily,
        el.fontWeight,
        el.fontStyle,
      );
      let fontSize = el.fontSize;
      // Переменная в блоке высотой в одну строку (ФИО, номер) не должна
      // переноситься на вторую строку и наезжать на соседние элементы:
      // длинное значение уменьшаем, пока оно не влезет по ширине
      if (
        element.type === "variable" &&
        !text.includes("\n") &&
        h < 2 * (el.lineHeight as number) * fontSize
      ) {
        try {
          const full = font.widthOfTextAtSize(text, fontSize);
          if (full > w) fontSize = Math.floor(fontSize * (w / full) * 10) / 10;
        } catch {
          // символа нет в шрифте — оставляем размер как есть
        }
      }
      const c = parseCssColor(el.color);
      const lineH = (el.lineHeight as number) * fontSize;
      const textAlign = el.textAlign || "left";

      // ── Ручной перенос строк ──────────────────────────────────
      // pdf-lib при maxWidth переносит текст, но дополнительные строки
      // всегда рисует от исходного x. Поэтому выравнивание (center/right)
      // для многострочных текстов работает только с ручным разбиением.
      const measure = (s: string) => {
        try {
          return font.widthOfTextAtSize(s, fontSize);
        } catch {
          return Infinity; // символ отсутствует в шрифте
        }
      };

      // Список: каждая непустая строка — пункт с маркером и отступом.
      // Отступы совпадают с редактором (1.1em — маркеры, 1.6em — номера).
      const listStyle =
        element.type === "text" ? (el as TextElement).listStyle || "none" : "none";
      const listIndent =
        listStyle === "bullet"
          ? fontSize * 1.1
          : listStyle === "number"
            ? fontSize * 1.6
            : 0;
      const bulletChar = measure("•") === Infinity ? "-" : "•";

      type Line = {
        text: string;
        /** Последняя строка абзаца — не растягивается при justify */
        last: boolean;
        /** Смещение текста от левого края (отступ пункта списка) */
        indent: number;
        /** Маркер пункта — только у первой строки пункта */
        marker?: string;
      };
      const lines: Line[] = [];
      const paragraphs = text.split("\n");
      // Перенос в конце текста не добавляет пустую строку
      if (paragraphs.length > 1 && paragraphs[paragraphs.length - 1] === "") {
        paragraphs.pop();
      }
      let itemNumber = 0;

      for (const paragraph of paragraphs) {
        const isItem = listStyle !== "none" && paragraph.trim() !== "";
        const indent = isItem ? listIndent : 0;
        const avail = w - indent;
        let marker: string | undefined;
        if (isItem) {
          marker = listStyle === "number" ? `${++itemNumber}.` : bulletChar;
        }

        let currentLine = "";
        for (const word of paragraph.split(" ")) {
          const testLine = currentLine ? currentLine + " " + word : word;
          if (measure(testLine) > avail && currentLine) {
            lines.push({ text: currentLine, last: false, indent, marker });
            marker = undefined;
            currentLine = word;
          } else {
            currentLine = testLine;
          }
        }
        lines.push({ text: currentLine, last: true, indent, marker });
      }

      // ── Вычисляем стартовую Y с учётом количества строк ───────
      // Вертикально центрируем весь блок текста внутри элемента — так же,
      // как редактор (CSS flex + line-height): блок из N строк высотой lineH
      // по центру, в каждой строке базовая линия на lineH/2 + (ascent − descent)/2
      // от её верха. Раньше считали от кегля (fontSize/2), и в PDF текст
      // стоял ниже, чем в редакторе, на ~0.16 кегля.
      const { ascent, descent } = fontVerticalMetrics(font, fontSize);
      const totalTextHeight = lines.length * lineH;
      let currentY =
        y + h / 2 + totalTextHeight / 2 - lineH / 2 - (ascent - descent) / 2;

      // ── Рисуем каждую строку с правильным x ───────────────────
      for (const lineInfo of lines) {
        const line = lineInfo.text;
        const lx = x + lineInfo.indent;
        const lw = w - lineInfo.indent;

        // ── Маркер пункта списка — у левого края элемента ───────
        if (lineInfo.marker) {
          try {
            page.drawText(lineInfo.marker, {
              x,
              y: currentY,
              size: fontSize,
              font,
              color: rgb(c.r, c.g, c.b),
              ...(element.rotation ? { rotate: degrees(-element.rotation) } : {}),
            });
          } catch {
            // маркер не отрисовался — продолжаем без него
          }
        }

        // ── По ширине: растягиваем пробелы между словами ────────
        if (textAlign === "justify" && !lineInfo.last) {
          const lineWords = line.split(" ").filter((wd) => wd.length > 0);
          if (lineWords.length > 1) {
            try {
              const wordsWidth = lineWords.reduce(
                (sum, wd) => sum + font.widthOfTextAtSize(wd, fontSize),
                0,
              );
              const gap = (lw - wordsWidth) / (lineWords.length - 1);
              let wx = lx;
              for (const wd of lineWords) {
                page.drawText(wd, {
                  x: wx,
                  y: currentY,
                  size: fontSize,
                  font,
                  color: rgb(c.r, c.g, c.b),
                  ...(element.rotation
                    ? { rotate: degrees(-element.rotation) }
                    : {}),
                });
                wx += font.widthOfTextAtSize(wd, fontSize) + gap;
              }
              currentY -= lineH;
              continue;
            } catch {
              // fallthrough — рисуем обычной строкой
            }
          }
        }
        if (!line) {
          currentY -= lineH;
          continue;
        }
        let lineX = lx;
        try {
          const lineWidth = font.widthOfTextAtSize(line, fontSize);
          if (textAlign === "center") lineX = lx + (lw - lineWidth) / 2;
          else if (textAlign === "right") lineX = lx + lw - lineWidth;
        } catch {
          // Оставляем x
        }

        page.drawText(line, {
          x: lineX,
          y: currentY,
          size: fontSize,
          font,
          color: rgb(c.r, c.g, c.b),
          ...(element.rotation ? { rotate: degrees(-element.rotation) } : {}),
        });

        currentY -= lineH;
      }
      break;
    }

    case "image": {
      const el = element as ImageElement;
      const imgBuffer = await loadImageBuffer(el.src);
      if (!imgBuffer) break;

      try {
        const img = await embedPreparedImage(pdfDoc, imgBuffer, w, h);

        const imgRotDeg = element.rotation ?? 0;
        // pdf-lib поворачивает вокруг (x, y) — нижнего-левого угла.
        // Компенсируем смещение для поворота вокруг центра элемента.
        const { drawX: imgDrawX, drawY: imgDrawY } =
          imgRotDeg !== 0
            ? rotatedOrigin(x, y, w, h, imgRotDeg)
            : { drawX: x, drawY: y };

        page.drawImage(img, {
          x: imgDrawX,
          y: imgDrawY,
          width: w,
          height: h,
          opacity: el.opacity ?? 1,
          ...(imgRotDeg !== 0 ? { rotate: degrees(-imgRotDeg) } : {}),
        });
      } catch (e) {
        console.warn("[pdfGenerator] Image embed failed:", e);
      }
      break;
    }

    case "qr": {
      const el = element as QRElement;
      let qrData = "";

      switch (el.dataSource) {
        case "certificate_url":
          qrData =
            context.certificate.verificationUrl ||
            `https://example.com/verify/${context.certificate.number}`;
          break;
        case "certificate_number":
          qrData = context.certificate.number;
          break;
        case "custom":
          qrData = el.customData || "";
          break;
        case "custom_url":
          qrData = `${(el.customData || "").replace(/\/$/, "")}/verify/${context.certificate.number}`;
          break;
      }

      try {
        const qrPngBuffer = await QRCode.toBuffer(qrData, {
          width: Math.min(w, h),
          margin: 1,
          color: {
            dark: el.color?.replace("#", "") || "000000FF",
            light: el.backgroundColor?.replace("#", "") || "FFFFFFFF",
          },
        });

        const qrImg = await pdfDoc.embedPng(qrPngBuffer);
        page.drawImage(qrImg, { x, y, width: w, height: h });
      } catch (e) {
        console.warn("[pdfGenerator] QR generation failed:", e);
      }
      break;
    }

    case "shape": {
      const el = element as ShapeElement;
      const fillC =
        el.fillColor && el.fillColor !== "transparent"
          ? parseCssColor(el.fillColor)
          : null;
      const strokeC = parseCssColor(el.strokeColor || "#000000");
      const shapeRotDeg = element.rotation ?? 0;
      // Толщина 0 — без обводки (lineWidth 0 в PDF рисует тончайшую линию)
      const strokeW = el.strokeWidth ?? 1;
      const border =
        strokeW > 0
          ? { borderColor: rgb(strokeC.r, strokeC.g, strokeC.b), borderWidth: strokeW }
          : {};

      if (el.shapeType === "rectangle") {
        // Компенсируем pivot: pdf-lib поворачивает вокруг (x,y), а нужно — вокруг центра
        const { drawX: rectX, drawY: rectY } =
          shapeRotDeg !== 0
            ? rotatedOrigin(x, y, w, h, shapeRotDeg)
            : { drawX: x, drawY: y };

        page.drawRectangle({
          x: rectX,
          y: rectY,
          width: w,
          height: h,
          ...(fillC
            ? { color: rgb(fillC.r, fillC.g, fillC.b) }
            : { color: undefined }),
          ...border,
          ...(shapeRotDeg !== 0 ? { rotate: degrees(-shapeRotDeg) } : {}),
        });
      } else if (el.shapeType === "circle") {
        // Эллипс задаётся центром — поворот уже относительно центра, компенсация не нужна
        page.drawEllipse({
          x: x + w / 2,
          y: y + h / 2,
          xScale: w / 2,
          yScale: h / 2,
          ...(fillC
            ? { color: rgb(fillC.r, fillC.g, fillC.b) }
            : { color: undefined }),
          ...border,
          ...(shapeRotDeg !== 0 ? { rotate: degrees(-shapeRotDeg) } : {}),
        });
      } else if (el.shapeType === "line" && strokeW > 0) {
        // Для линии не используем rotate pdf-lib (она поворачивает вокруг start-точки).
        // Вместо этого поворачиваем конечные точки математически вокруг центра bbox.
        if (shapeRotDeg !== 0) {
          const cx = x + w / 2;
          const cy = y + h / 2;
          const rad = (-shapeRotDeg * Math.PI) / 180;

          // Опорные точки линии (диагональ bbox в системе PDF)
          const sx0 = x;
          const sy0 = y + h; // start: левый-нижний
          const ex0 = x + w;
          const ey0 = y; // end:   правый-верхний

          const startX =
            cx + (sx0 - cx) * Math.cos(rad) - (sy0 - cy) * Math.sin(rad);
          const startY =
            cy + (sx0 - cx) * Math.sin(rad) + (sy0 - cy) * Math.cos(rad);
          const endX =
            cx + (ex0 - cx) * Math.cos(rad) - (ey0 - cy) * Math.sin(rad);
          const endY =
            cy + (ex0 - cx) * Math.sin(rad) + (ey0 - cy) * Math.cos(rad);

          page.drawLine({
            start: { x: startX, y: startY },
            end: { x: endX, y: endY },
            color: rgb(strokeC.r, strokeC.g, strokeC.b),
            thickness: el.strokeWidth ?? 1,
          });
        } else {
          page.drawLine({
            start: { x, y: y + h },
            end: { x: x + w, y },
            color: rgb(strokeC.r, strokeC.g, strokeC.b),
            thickness: el.strokeWidth ?? 1,
          });
        }
      }
      break;
    }
  }
}

// ============================================================================
// ПУБЛИЧНОЕ API
// ============================================================================

/**
 * Генерировать PDF сертификата и сохранить на диск
 */
export async function generateCertificatePdf(
  options: GeneratePdfOptions,
): Promise<void> {
  const { templateData, context, outputPath } = options;

  console.log("[pdfGenerator] Starting PDF generation (pdf-lib)...");
  console.log(
    `[pdfGenerator] Template size: ${templateData.width}x${templateData.height}`,
  );
  const pages = templateData.pages && templateData.pages.length > 0 
    ? templateData.pages 
    : [{ id: "v1_legacy", background: templateData.background!, elements: templateData.elements || [] }];

  const totalElements = pages.reduce((sum, p) => sum + p.elements.length, 0);

  console.log(`[pdfGenerator] Pages: ${pages.length}, Total elements: ${totalElements}`);

  const pdfBytes = await buildPdf(templateData, context);

  const dir = path.dirname(outputPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  fs.writeFileSync(outputPath, pdfBytes);
  console.log(`[pdfGenerator] PDF saved to: ${outputPath}`);
}

/**
 * Генерировать PDF сертификата как Buffer
 */
export async function generateCertificatePdfBuffer(
  templateData: CertificateTemplateData,
  context: VariableContext,
): Promise<Buffer> {
  console.log("[pdfGenerator] Generating PDF buffer (pdf-lib)...");
  const pdfBytes = await buildPdf(templateData, context);
  console.log("[pdfGenerator] PDF buffer generated");
  return Buffer.from(pdfBytes);
}

// ============================================================================
// HTML ПРЕДПРОСМОТР (для iframe в браузере, без Puppeteer)
// ============================================================================

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (m) =>
      (
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#039;",
        }) as Record<string, string>
      )[m] || m,
  );
}

async function convertForPreview(url: string): Promise<string> {
  if (!url || url.startsWith("data:image/")) return url;
  if (url.startsWith("/uploads/") || url.startsWith("/storage/")) {
    try {
      const cleanUrl = url.split("?")[0];
      const filePath = path.join(process.cwd(), "public", cleanUrl);
      if (fs.existsSync(filePath)) {
        const buf = fs.readFileSync(filePath);
        const ext = path.extname(filePath).toLowerCase();
        const mime =
          ext === ".jpg" || ext === ".jpeg"
            ? "image/jpeg"
            : ext === ".png"
              ? "image/png"
              : ext === ".webp"
                ? "image/webp"
                : ext === ".svg"
                  ? "image/svg+xml"
                  : "image/png";
        return `data:${mime};base64,${buf.toString("base64")}`;
      }
    } catch {
      /* ignore */
    }
  }
  return url;
}

async function elementToHtml(
  element: TemplateElement,
  context: VariableContext,
): Promise<string> {
  const base = `position:absolute;left:${element.x}px;top:${element.y}px;width:${element.width}px;height:${element.height}px;${element.rotation ? `transform:rotate(${element.rotation}deg);` : ""}`;

  switch (element.type) {
    case "text":
    case "variable": {
      const el = element as TextElement | VariableElement;
      const text =
        element.type === "variable"
          ? resolveVariable((el as VariableElement).variableKey, context)
          : (el as TextElement).content;
      const justify =
        el.textAlign === "left" || el.textAlign === "justify"
          ? "flex-start"
          : el.textAlign === "right"
            ? "flex-end"
            : "center";
      // Заливка фона текста — как в редакторе
      const bg =
        el.backgroundColor && el.backgroundColor !== "transparent"
          ? `background-color:${el.backgroundColor};`
          : "";
      const style = `font-family:'${el.fontFamily}',sans-serif;font-size:${el.fontSize}px;font-weight:${el.fontWeight};font-style:${el.fontStyle};text-align:${el.textAlign};color:${el.color};line-height:${el.lineHeight};display:flex;align-items:center;justify-content:${justify};white-space:pre-wrap;word-break:break-word;${bg}`;
      const listStyle =
        element.type === "text" ? (el as TextElement).listStyle || "none" : "none";
      if (listStyle !== "none") {
        // Список: каждая непустая строка — пункт (как в редакторе)
        const indent = listStyle === "number" ? "1.6em" : "1.1em";
        let n = 0;
        const items = (text || "")
          .split("\n")
          .map((line) => {
            if (!line.trim()) return `<div> </div>`;
            n++;
            const marker = listStyle === "number" ? `${n}.` : "•";
            return `<div style="display:flex;"><span style="flex-shrink:0;width:${indent};text-align:left;">${marker}</span><span style="flex:1;min-width:0;">${escapeHtml(line)}</span></div>`;
          })
          .join("");
        return `<div style="${base}${style}"><div style="flex:1;min-width:0;">${items}</div></div>`;
      }
      // Текст в отдельном блоке — единственный flex-потомок, как на холсте
      return `<div style="${base}${style}"><div style="flex:1 1 auto;min-width:0;">${escapeHtml(text)}</div></div>`;
    }
    case "image": {
      const el = element as ImageElement;
      const src = await convertForPreview(el.src);
      return `<div style="${base}"><img src="${src}" style="width:100%;height:100%;object-fit:${el.objectFit};opacity:${el.opacity ?? 1};" /></div>`;
    }
    case "qr": {
      const el = element as QRElement;
      let qrData = "";
      if (el.dataSource === "certificate_url")
        qrData =
          context.certificate.verificationUrl ||
          `https://example.com/verify/${context.certificate.number}`;
      else if (el.dataSource === "certificate_number")
        qrData = context.certificate.number;
      else if (el.dataSource === "custom") qrData = el.customData || "";
      else if (el.dataSource === "custom_url")
        qrData = `${(el.customData || "").replace(/\/$/, "")}/verify/${context.certificate.number}`;
      const qrDataUrl = await QRCode.toDataURL(qrData, {
        width: el.size,
        margin: 1,
        color: { dark: el.color, light: el.backgroundColor },
      });
      return `<div style="${base}"><img src="${qrDataUrl}" style="width:100%;height:100%;" /></div>`;
    }
    case "shape": {
      const el = element as ShapeElement;
      // Та же SVG-разметка, что на холсте: обводка по краю фигуры
      // (половина снаружи, overflow:visible) — так же рисует и PDF
      const fill =
        !el.fillColor || el.fillColor === "transparent" ? "none" : el.fillColor;
      const sw = el.strokeWidth || 0;
      const stroke = sw > 0 ? el.strokeColor || "#000000" : "none";
      // SVG нулевой высоты/ширины не рисуется — а горизонтальная линия это высота 0
      const svgOpen = `<svg style="${base}overflow:visible;min-width:1px;min-height:1px;" width="${Math.max(el.width, 1)}" height="${Math.max(el.height, 1)}">`;
      if (el.shapeType === "rectangle")
        return `${svgOpen}<rect x="0" y="0" width="${el.width}" height="${el.height}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/></svg>`;
      if (el.shapeType === "circle")
        return `${svgOpen}<ellipse cx="${el.width / 2}" cy="${el.height / 2}" rx="${el.width / 2}" ry="${el.height / 2}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/></svg>`;
      if (el.shapeType === "line")
        return `${svgOpen}<line x1="0" y1="0" x2="${el.width}" y2="${el.height}" stroke="${stroke}" stroke-width="${sw}"/></svg>`;
      return "";
    }
    default:
      return "";
  }
}

/**
 * Генерирует HTML-представление сертификата для предпросмотра в браузере (iframe srcdoc).
 * Не требует Puppeteer — рендерит сам браузер.
 */
export async function generateCertificateHtml(
  templateData: CertificateTemplateData,
  context: VariableContext,
): Promise<string> {
  // Миграция v1 -> v2
  const pages = templateData.pages && templateData.pages.length > 0
    ? templateData.pages
    : [{
        id: "page_0",
        background: templateData.background,
        elements: templateData.elements || [],
      }];

  const pagesHtml: string[] = [];
  const fonts = new Set<string>();

  for (const [index, page] of pages.entries()) {
    const sorted = [...(page.elements || [])].sort((a, b) => a.zIndex - b.zIndex);
    const elementsHtml: string[] = [];
    
    for (const el of sorted) {
      elementsHtml.push(await elementToHtml(el, context));
      if (el.type === "text" || el.type === "variable") {
        fonts.add((el as TextElement).fontFamily);
      }
    }

    let backgroundStyle = "";
    if (page.background) {
      if (page.background.type === "color") {
        backgroundStyle = `background-color:${page.background.value};`;
      } else if (page.background.type === "image") {
        const imgUrl = await convertForPreview(page.background.value);
        backgroundStyle = `background-image:url(${imgUrl});background-size:cover;background-position:center;`;
      }
    }

    // Добавляем margin-bottom между страницами, кроме последней
    const marginBottom = index < pages.length - 1 ? 'margin-bottom: 20px;' : '';
    const pageWrapper = `<div style="width:${templateData.width}px;height:${templateData.height}px;position:relative;overflow:hidden;${backgroundStyle}font-family:'Inter',Arial,sans-serif;${marginBottom}box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06);">${elementsHtml.join("\n")}</div>`;
    
    pagesHtml.push(pageWrapper);
  }

  const fontLinks = Array.from(fonts)
    .filter(
      (f) =>
        !["Arial", "Times New Roman", "Georgia", "Courier New"].includes(f),
    )
    .map(
      (f) =>
        `<link href="https://fonts.googleapis.com/css2?family=${encodeURIComponent(f)}:wght@400;700&display=swap" rel="stylesheet">`,
    )
    .join("\n");

  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8">${fontLinks}
<style>*{margin:0;padding:0;box-sizing:border-box;}body{background:#f3f4f6;display:flex;flex-direction:column;align-items:center;padding:20px;min-height:100vh;}</style>
</head><body>${pagesHtml.join("\n")}</body></html>`;
}
