import { jsPDF } from 'jspdf';
import { getEffectiveCompanyName, getEffectiveBrandPrefix, getCompanyAddress } from './branding';
import { downloadCsvFile, triggerBrowserDownload } from './csvParser';

export type LotCodeFormatType =
  | 'julian_l_code'
  | 'julian_yyddd'
  | 'julian_yddd'
  | 'month_letter'
  | 'gs1_128'
  | 'explicit_date'
  | 'custom_lot';

export type LotFreshnessStatus = 'expired' | 'critical' | 'warning' | 'fresh' | 'no_expiry';

export type ShelfLifePresetId =
  | 'ipa_90'
  | 'craft_beer_180'
  | 'lager_seltzer_270'
  | 'rtd_soda_365'
  | 'spirits_wine_none'
  | 'already_expiry'
  | 'custom';

export interface ShelfLifePreset {
  id: ShelfLifePresetId;
  label: string;
  shortLabel: string;
  days: number | null; // null means no expiration or code is already expiration
  description: string;
}

export const SHELF_LIFE_PRESETS: ShelfLifePreset[] = [
  {
    id: 'craft_beer_180',
    label: 'Standard Beer / Ale (180 Days)',
    shortLabel: '180d Beer',
    days: 180,
    description: 'Standard packaged beer, ales & malt beverages (+180 days from package date)',
  },
  {
    id: 'ipa_90',
    label: 'Hop-Forward IPA / Fresh Craft (90 Days)',
    shortLabel: '90d IPA',
    days: 90,
    description: 'Unpasteurized or hop-heavy IPAs best rotated within 90 days',
  },
  {
    id: 'lager_seltzer_270',
    label: 'Domestic Lager / Hard Seltzer / Cider (270 Days)',
    shortLabel: '270d Lager/Seltzer',
    days: 270,
    description: 'Pasteurized lagers, hard seltzers, and ciders (+9 months)',
  },
  {
    id: 'rtd_soda_365',
    label: 'RTD Cocktails / Soda / Energy / Mixers (365 Days)',
    shortLabel: '365d RTD/Soda',
    days: 365,
    description: 'Canned RTD cocktails, energy drinks, sodas & mixers (+1 year)',
  },
  {
    id: 'already_expiry',
    label: 'Code Is Already Best-By / Enjoy-By Date',
    shortLabel: 'Printed Best-By',
    days: 0,
    description: 'The stamped date on the can/case is already the final expiration date',
  },
  {
    id: 'spirits_wine_none',
    label: 'Spirits / Wine (Lot Record Only — No Expiry)',
    shortLabel: 'No Expiry (Spirits/Wine)',
    days: null,
    description: 'Track bottling date & batch lot for TTB/recall traceability without expiration',
  },
  {
    id: 'custom',
    label: 'Custom Shelf-Life Days',
    shortLabel: 'Custom Days',
    days: 120,
    description: 'Specify custom shelf-life days from production date',
  },
];

export interface DecodedLotAlternative {
  id: string;
  shortLabel: string;
  formatType: LotCodeFormatType;
  formatLabel: string;
  explanation: string;
  productionDate: string | null;
  expirationDate: string | null;
  plantOrLineInfo?: string;
}

export interface DecodedLotResult {
  rawInput: string;
  normalizedLot: string;
  formatType: LotCodeFormatType;
  formatLabel: string;
  explanation: string;
  productionDate: string | null; // ISO YYYY-MM-DD
  expirationDate: string | null; // ISO YYYY-MM-DD
  ageDays: number | null;
  daysRemaining: number | null;
  status: LotFreshnessStatus;
  plantOrLineInfo?: string;
  gs1Gtin?: string;
  selectedAlternativeId?: string;
  alternatives?: DecodedLotAlternative[];
}

export type LotRotationFlagReason = 'sold_stock' | 'scheduled_due' | 'manual';
export type LotRotationScheduleInterval = 7 | 14 | 30 | null;

export interface TrackedBeverageLot {
  id: string;
  itemId?: string;
  sku: string;
  productName: string;
  category?: string;
  location?: string;
  lotCode: string;
  formatLabel: string;
  productionDate: string | null;
  expirationDate: string | null;
  shelfLifePresetId: ShelfLifePresetId;
  shelfLifeDays: number | null;
  quantity: number;
  initialQuantity?: number;
  soldQuantity?: number;
  lastSoldAt?: string | null;
  writtenOffQuantity?: number;
  lastWrittenOffAt?: string | null;
  needsRotationCheck?: boolean;
  rotationFlagReason?: LotRotationFlagReason;
  rotationScheduleDays?: LotRotationScheduleInterval;
  lastRotationCheckedAt?: string | null;
  nextRotationCheckDate?: string | null;
  unitLabel: 'units' | 'cases';
  plantOrLineInfo?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExpiredWriteOffRecord {
  id: string;
  lotId?: string;
  itemId?: string;
  sku: string;
  vendorSku?: string;
  productName: string;
  category?: string;
  location?: string;
  lotCode: string;
  productionDate: string | null;
  expirationDate: string | null;
  quantity: number;
  unitLabel: 'units' | 'cases';
  unitCost: number;
  totalCost: number;
  reason: string;
  createdAt: string;
  enteredInPos: boolean;
  enteredInPosAt?: string | null;
}

const TRACKED_LOTS_STORAGE_KEY = 'scancount_beverage_lots_v1';
const EXPIRED_WRITEOFFS_STORAGE_KEY = 'scancount_expired_writeoffs_v1';

/** Month-letter mapping used by breweries & beverage bottlers (skips 'I' to avoid confusion with '1') */
const BEVERAGE_MONTH_LETTERS: Record<string, { monthIndex: number; name: string }> = {
  A: { monthIndex: 0, name: 'January' },
  B: { monthIndex: 1, name: 'February' },
  C: { monthIndex: 2, name: 'March' },
  D: { monthIndex: 3, name: 'April' },
  E: { monthIndex: 4, name: 'May' },
  F: { monthIndex: 5, name: 'June' },
  G: { monthIndex: 6, name: 'July' },
  H: { monthIndex: 7, name: 'August' },
  J: { monthIndex: 8, name: 'September' },
  K: { monthIndex: 9, name: 'October' },
  L: { monthIndex: 10, name: 'November' },
  M: { monthIndex: 11, name: 'December' },
};

const MONTH_ABBR_MAP: Record<string, number> = {
  JAN: 0,
  FEB: 1,
  MAR: 2,
  APR: 3,
  MAY: 4,
  JUN: 5,
  JUL: 6,
  AUG: 7,
  SEP: 8,
  OCT: 9,
  NOV: 10,
  DEC: 11,
};

function toIsoDateString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatReadableDate(isoDate: string | null | undefined): string {
  if (!isoDate) return '—';
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return isoDate;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function resolveTwoDigitYear(yy: number): number {
  const currentYear = new Date().getFullYear();
  const century = Math.floor(currentYear / 100) * 100;
  let candidate = century + yy;
  if (candidate > currentYear + 10) {
    candidate -= 100;
  }
  return candidate;
}

function resolveSingleDigitYear(yDigit: number): number {
  const currentYear = new Date().getFullYear();
  const currentDecadeBase = Math.floor(currentYear / 10) * 10;
  let candidate = currentDecadeBase + yDigit;
  // If candidate is more than 2 years in the future (e.g. digit 9 when year is 2026), assume previous decade (2019)
  if (candidate > currentYear + 2) {
    candidate -= 10;
  }
  return candidate;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function dateFromJulian(year: number, dayOfYear: number): Date | null {
  const maxDays = isLeapYear(year) ? 366 : 365;
  if (dayOfYear < 1 || dayOfYear > maxDays) return null;
  const date = new Date(year, 0, dayOfYear);
  if (isNaN(date.getTime())) return null;
  return date;
}

function buildValidDate(year: number, monthIndex: number, day: number): Date | null {
  if (monthIndex < 0 || monthIndex > 11 || day < 1 || day > 31) return null;
  const d = new Date(year, monthIndex, day);
  if (
    isNaN(d.getTime()) ||
    d.getFullYear() !== year ||
    d.getMonth() !== monthIndex ||
    d.getDate() !== day
  ) {
    return null;
  }
  return d;
}

function addDaysToIso(isoDate: string, daysToAdd: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + daysToAdd);
  return toIsoDateString(dt);
}

function diffDaysFromToday(targetIso: string): number {
  const now = new Date();
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const [y, m, d] = targetIso.split('-').map(Number);
  const targetMidnight = new Date(y, m - 1, d);
  return Math.round((targetMidnight.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24));
}

export function evaluateLotFreshness(
  productionDate: string | null,
  expirationDate: string | null
): {
  ageDays: number | null;
  daysRemaining: number | null;
  status: LotFreshnessStatus;
} {
  const ageDays = productionDate !== null ? -diffDaysFromToday(productionDate) : null;
  if (!expirationDate) {
    return {
      ageDays,
      daysRemaining: null,
      status: 'no_expiry',
    };
  }
  const daysRemaining = diffDaysFromToday(expirationDate);
  let status: LotFreshnessStatus = 'fresh';
  if (daysRemaining < 0) {
    status = 'expired';
  } else if (daysRemaining <= 7) {
    status = 'critical';
  } else if (daysRemaining <= 30) {
    status = 'warning';
  }
  return { ageDays, daysRemaining, status };
}

function scoreDatePlausibility(
  dt: Date,
  isBestByMode: boolean,
  basePriority: number
): number {
  const now = new Date();
  const currentYear = now.getFullYear();
  const todayMidnight = new Date(currentYear, now.getMonth(), now.getDate());
  const diffDays = Math.round(
    (dt.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24)
  );
  const yearDiff = dt.getFullYear() - currentYear;

  let score = basePriority;

  if (isBestByMode) {
    if (diffDays >= -180 && diffDays <= 730) {
      score += 600;
    } else if (yearDiff >= -2 && yearDiff <= 3) {
      score += 250;
    } else if (Math.abs(yearDiff) > 5) {
      score -= 2000;
    }
  } else {
    // Production / packaged date mode
    if (diffDays >= -365 && diffDays <= 2) {
      score += 750;
    } else if (diffDays >= -1095 && diffDays <= 7) {
      score += 500;
    } else if (yearDiff >= -4 && yearDiff <= 0) {
      score += 250;
    } else if (diffDays > 7 && diffDays <= 45) {
      score += 50;
    } else if (diffDays > 45 && yearDiff <= 2) {
      // Slightly in the future (could be a printed best-by code entered in production mode)
      score -= 100;
    } else if (yearDiff < -6 || yearDiff > 3) {
      // Unlikely decade (e.g. 1961 or 2005)
      score -= 2000;
    }
  }

  return score;
}

export function isLikelyBeverageLotCode(rawInput: string): boolean {
  const clean = rawInput.trim().toUpperCase();
  if (!clean) return false;
  // GS1-128 with application identifiers
  if (/\((01|10|11|15|17)\)/.test(clean) || /^01\d{14}(11|15|17)\d{6}/.test(clean)) {
    return true;
  }
  const compact = clean.replace(/[\s-]+/g, '');
  // L-prefixed lot code (e.g. L + 4..12 digits + optional suffix, like L26145, L61451, L614501, L051426)
  if (/^L\d{3,10}[A-Z0-9:]*$/.test(compact)) {
    return true;
  }
  // Month-letter lot code (e.g. A27, K286, K2826B)
  if (/^[ABCDEFGHJKLM]\d{2,4}[A-Z0-9:]*$/.test(compact)) {
    return true;
  }
  // Inkjet date stamp with month abbreviation (e.g. 28OCT26, OCT2826)
  if (/(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)/.test(clean)) {
    return true;
  }
  return false;
}

/**
 * Automatically detects and decodes standard beverage lot codes:
 * 1. GS1-128 Case Barcodes: (01) GTIN, (10) Lot, (11) Prod Date, (15) Best Before, (17) Exp Date
 * 2. Explicit Date Stamps: 28OCT26, OCT2826, 10/28/26, 2026-10-28
 * 3. TTB / Julian & Calendar L-Codes (4, 5, 6, 7, 8+ digits):
 *    - L + YYDDD (+ optional line/shift, e.g. L26145, L261451, L26301B09:42)
 *    - L + YDDD (+ optional 1- or 2-digit line/plant, e.g. L6301, L61451, L614501)
 *    - L + DDDYY (+ optional line, reversed Julian day + 2-digit year, e.g. L14526, L145261)
 *    - L + MMDDYY (6-digit US calendar date, e.g. L051426)
 *    - L + YYMMDD (6-digit ISO calendar date, e.g. L260514)
 *    - L + DDMMYY (6-digit EU/import calendar date, e.g. L140526)
 *    - L + MMDDY (5-digit calendar date with 1-digit year, e.g. L05146)
 * 4. Month-Letter Codes (A-M skipping I): K286, K2826, B146C, L1526
 * 5. Standard 5-digit, 6-digit, or 4-digit Julian / Calendar Codes: 26301, 61451, 6301
 */
export function decodeBeverageLotCode(
  rawInput: string,
  presetId: ShelfLifePresetId = 'craft_beer_180',
  customShelfLifeDays: number = 120,
  preferredAlternativeId?: string
): DecodedLotResult {
  const trimmed = rawInput.trim();
  const preset = SHELF_LIFE_PRESETS.find((p) => p.id === presetId) || SHELF_LIFE_PRESETS[0];
  const effectiveShelfDays =
    presetId === 'custom' ? Math.max(1, customShelfLifeDays) : preset.days;
  const isBestByMode = presetId === 'already_expiry';

  const computeProdAndExp = (
    decodedDateIso: string | null,
    explicitExpiryIso: string | null = null
  ): { productionDate: string | null; expirationDate: string | null } => {
    let productionDate: string | null = decodedDateIso;
    let expirationDate: string | null = explicitExpiryIso;

    if (!expirationDate && decodedDateIso) {
      if (presetId === 'already_expiry') {
        productionDate = null;
        expirationDate = decodedDateIso;
      } else if (effectiveShelfDays !== null && effectiveShelfDays > 0) {
        expirationDate = addDaysToIso(decodedDateIso, effectiveShelfDays);
      }
    }
    return { productionDate, expirationDate };
  };

  const finalizeResult = (
    formatType: LotCodeFormatType,
    formatLabel: string,
    normalizedLot: string,
    explanation: string,
    decodedDateIso: string | null,
    explicitExpiryIso: string | null = null,
    plantOrLineInfo?: string,
    gs1Gtin?: string,
    selectedAlternativeId?: string,
    alternatives?: DecodedLotAlternative[]
  ): DecodedLotResult => {
    const { productionDate, expirationDate } = computeProdAndExp(
      decodedDateIso,
      explicitExpiryIso
    );

    const { ageDays, daysRemaining, status } = evaluateLotFreshness(
      productionDate,
      expirationDate
    );

    return {
      rawInput: trimmed,
      normalizedLot: normalizedLot || trimmed.toUpperCase(),
      formatType,
      formatLabel,
      explanation,
      productionDate,
      expirationDate,
      ageDays,
      daysRemaining,
      status,
      plantOrLineInfo,
      gs1Gtin,
      selectedAlternativeId,
      alternatives,
    };
  };

  if (!trimmed) {
    return finalizeResult(
      'custom_lot',
      'Enter or Scan a Lot Code',
      '',
      'Enter a Julian or L-code (e.g. L26301, L61451, L614501, L051426), Month-Letter code (e.g. K286), GS1-128 barcode, or date stamp.',
      null
    );
  }

  const upper = trimmed.toUpperCase();

  // 1. Check GS1-128 Application Identifiers (parenthesized or raw 01...15/17/11/10)
  if (
    /\((01|10|11|15|17)\)/.test(upper) ||
    /^01\d{14}(11|15|17)\d{6}/.test(upper)
  ) {
    let gtin: string | undefined;
    let lot: string | undefined;
    let prodIso: string | null = null;
    let expIso: string | null = null;

    const parseGs1Date = (yymmdd: string): string | null => {
      if (!/^\d{6}$/.test(yymmdd)) return null;
      const yy = Number(yymmdd.slice(0, 2));
      const mm = Number(yymmdd.slice(2, 4));
      let dd = Number(yymmdd.slice(4, 6));
      const year = resolveTwoDigitYear(yy);
      if (dd === 0) {
        // In GS1 specification, DD = 00 means last day of that month
        dd = new Date(year, mm, 0).getDate();
      }
      const dt = buildValidDate(year, mm - 1, dd);
      return dt ? toIsoDateString(dt) : null;
    };

    if (upper.includes('(')) {
      const gtinMatch = upper.match(/\(01\)(\d{14})/);
      const prodMatch = upper.match(/\(11\)(\d{6})/);
      const bestByMatch = upper.match(/\(15\)(\d{6})/);
      const expMatch = upper.match(/\(17\)(\d{6})/);
      const lotMatch = upper.match(/\(10\)([^\(\)]+)/);

      if (gtinMatch) gtin = gtinMatch[1];
      if (prodMatch) prodIso = parseGs1Date(prodMatch[1]);
      if (bestByMatch) expIso = parseGs1Date(bestByMatch[1]);
      if (expMatch) expIso = parseGs1Date(expMatch[1]);
      if (lotMatch) lot = lotMatch[1].trim();
    } else {
      gtin = upper.slice(2, 16);
      const ai = upper.slice(16, 18);
      const dateDigits = upper.slice(18, 24);
      if (ai === '11') prodIso = parseGs1Date(dateDigits);
      if (ai === '15' || ai === '17') expIso = parseGs1Date(dateDigits);
      const rest = upper.slice(24);
      if (rest.startsWith('10') && rest.length > 2) {
        lot = rest.slice(2);
      }
    }

    const summaryParts: string[] = [];
    if (gtin) summaryParts.push(`GTIN: ${gtin}`);
    if (lot) summaryParts.push(`Batch/Lot: ${lot}`);
    if (prodIso) summaryParts.push(`Packaged: ${formatReadableDate(prodIso)}`);
    if (expIso) summaryParts.push(`Best-By/Exp: ${formatReadableDate(expIso)}`);

    return finalizeResult(
      'gs1_128',
      'GS1-128 Case Barcode',
      lot || upper,
      summaryParts.join(' • ') || 'Decoded GS1-128 Case Application Identifiers',
      prodIso,
      expIso,
      undefined,
      gtin
    );
  }

  // 2. Check Explicit Date Stamps: YYYY-MM-DD, MM/DD/YY(YY), DDMMMYY(YY), MMMDDYY(YY)
  const isoMatch = upper.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (isoMatch) {
    const dt = buildValidDate(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
    if (dt) {
      const iso = toIsoDateString(dt);
      return finalizeResult(
        'explicit_date',
        'Standard Calendar Date Stamp',
        upper,
        `Calendar date stamp: ${formatReadableDate(iso)}`,
        iso
      );
    }
  }

  const slashMatch = upper.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (slashMatch) {
    const m = Number(slashMatch[1]);
    const d = Number(slashMatch[2]);
    const rawY = Number(slashMatch[3]);
    const year = slashMatch[3].length === 2 ? resolveTwoDigitYear(rawY) : rawY;
    const dt = buildValidDate(year, m - 1, d);
    if (dt) {
      const iso = toIsoDateString(dt);
      return finalizeResult(
        'explicit_date',
        'MM/DD/YY Date Stamp',
        upper,
        `Explicit date stamp: ${formatReadableDate(iso)}`,
        iso
      );
    }
  }

  const ddMmmYyMatch = upper.match(
    /^(\d{1,2})\s*(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\s*(\d{2,4})(?:\s+([A-Z0-9:-]+))?$/
  );
  if (ddMmmYyMatch) {
    const day = Number(ddMmmYyMatch[1]);
    const monthIndex = MONTH_ABBR_MAP[ddMmmYyMatch[2]];
    const rawYear = Number(ddMmmYyMatch[3]);
    const year = ddMmmYyMatch[3].length === 2 ? resolveTwoDigitYear(rawYear) : rawYear;
    const extra = ddMmmYyMatch[4];
    const dt = buildValidDate(year, monthIndex, day);
    if (dt) {
      const iso = toIsoDateString(dt);
      return finalizeResult(
        'explicit_date',
        'Inkjet Date Stamp (DDMMMYY)',
        upper,
        `Inkjet date stamp: ${formatReadableDate(iso)}${extra ? ` • Line/Shift: ${extra}` : ''}`,
        iso,
        null,
        extra
      );
    }
  }

  const mmmDdYyMatch = upper.match(
    /^(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\s*(\d{1,2})[,/-]?\s*(\d{2,4})(?:\s+([A-Z0-9:-]+))?$/
  );
  if (mmmDdYyMatch) {
    const monthIndex = MONTH_ABBR_MAP[mmmDdYyMatch[1]];
    const day = Number(mmmDdYyMatch[2]);
    const rawYear = Number(mmmDdYyMatch[3]);
    const year = mmmDdYyMatch[3].length === 2 ? resolveTwoDigitYear(rawYear) : rawYear;
    const extra = mmmDdYyMatch[4];
    const dt = buildValidDate(year, monthIndex, day);
    if (dt) {
      const iso = toIsoDateString(dt);
      return finalizeResult(
        'explicit_date',
        'Inkjet Date Stamp (MMMDDYY)',
        upper,
        `Inkjet date stamp: ${formatReadableDate(iso)}${extra ? ` • Line/Shift: ${extra}` : ''}`,
        iso,
        null,
        extra
      );
    }
  }

  // Clean hyphens/spaces/periods/slashes for compact lot formats
  const compact = upper.replace(/[\s./-]+/g, '');

  // 3. Multi-Format L-Code Candidate Engine: L + 4, 5, 6, 7, 8+ digits (+ optional trailing line/shift code)
  const lCodeDigitsMatch = compact.match(/^L(\d{4,10})([A-Z0-9:]*)$/);
  if (lCodeDigitsMatch) {
    const digits = lCodeDigitsMatch[1];
    const trailingAlpha = lCodeDigitsMatch[2] || '';

    interface ScoredCandidate extends DecodedLotAlternative {
      score: number;
      decodedDateIso: string;
    }

    const candidates: ScoredCandidate[] = [];
    const pushCandidate = (
      id: string,
      shortFormatName: string,
      formatType: LotCodeFormatType,
      formatLabel: string,
      explanation: string,
      dt: Date,
      basePriority: number,
      plantOrLineInfo?: string
    ) => {
      const iso = toIsoDateString(dt);
      // Avoid duplicate candidates with identical ID
      if (candidates.some((c) => c.id === id)) return;
      const { productionDate, expirationDate } = computeProdAndExp(iso, null);
      const score = scoreDatePlausibility(dt, isBestByMode, basePriority);
      candidates.push({
        id,
        shortLabel: `${shortFormatName}: ${formatReadableDate(iso)}${
          plantOrLineInfo ? ` (Line ${plantOrLineInfo})` : ''
        }`,
        formatType,
        formatLabel,
        explanation,
        productionDate,
        expirationDate,
        plantOrLineInfo,
        score,
        decodedDateIso: iso,
      });
    };

    // Candidate A: L + YYDDD (+ optional extra line digits/suffix) when digits.length >= 5
    if (digits.length >= 5) {
      const yyStr = digits.slice(0, 2);
      const dddStr = digits.slice(2, 5);
      const extraDigits = digits.slice(5);
      const lineSuffix = `${extraDigits}${trailingAlpha}` || undefined;
      const year = resolveTwoDigitYear(Number(yyStr));
      const ddd = Number(dddStr);
      const dt = dateFromJulian(year, ddd);
      if (dt) {
        pushCandidate(
          'l_yyddd',
          extraDigits ? 'L+YYDDD+Line' : 'L+YYDDD',
          'julian_l_code',
          extraDigits
            ? 'Julian L-Code (L + YYDDD + Line)'
            : 'Julian L-Code (L + YYDDD)',
          `"L" (Lot) + Year ${year} (${yyStr}) + Julian Day ${ddd} = ${formatReadableDate(
            toIsoDateString(dt)
          )}${lineSuffix ? ` • Line/Shift: ${lineSuffix}` : ''}`,
          dt,
          digits.length === 5 ? 48 : 34,
          lineSuffix
        );
      }
    }

    // Candidate B: L + YDDD (+ optional 1, 2, or more line/plant digits/suffix) when digits.length >= 4
    if (digits.length >= 4 && digits.length <= 8) {
      const yDigit = Number(digits[0]);
      const dddStr = digits.slice(1, 4);
      const extraDigits = digits.slice(4);
      const lineSuffix = `${extraDigits}${trailingAlpha}` || undefined;
      const year = resolveSingleDigitYear(yDigit);
      const ddd = Number(dddStr);
      const dt = dateFromJulian(year, ddd);
      if (dt) {
        pushCandidate(
          'l_yddd_line',
          extraDigits ? 'L+YDDD+Line' : 'L+YDDD',
          'julian_l_code',
          extraDigits
            ? 'Julian L-Code (L + YDDD + Line)'
            : 'Julian L-Code (L + YDDD)',
          `"L" (Lot) + Year ${year} (${yDigit}) + Julian Day ${ddd} = ${formatReadableDate(
            toIsoDateString(dt)
          )}${lineSuffix ? ` • Line/Plant: ${lineSuffix}` : ''}`,
          dt,
          digits.length === 4 ? 45 : digits.length === 5 ? 42 : 38,
          lineSuffix
        );
      }
    }

    // Candidate C: L + DDDYY (Reversed Julian: 3-digit Julian Day + 2-digit Year + optional line suffix) when digits.length >= 5
    if (digits.length >= 5 && digits.length <= 7) {
      const dddStr = digits.slice(0, 3);
      const yyStr = digits.slice(3, 5);
      const extraDigits = digits.slice(5);
      const lineSuffix = `${extraDigits}${trailingAlpha}` || undefined;
      const ddd = Number(dddStr);
      const year = resolveTwoDigitYear(Number(yyStr));
      const dt = dateFromJulian(year, ddd);
      if (dt) {
        pushCandidate(
          'l_dddyy',
          extraDigits ? 'L+DDDYY+Line' : 'L+DDDYY',
          'julian_l_code',
          extraDigits
            ? 'Reversed Julian L-Code (L + DDDYY + Line)'
            : 'Reversed Julian L-Code (L + DDDYY)',
          `"L" (Lot) + Julian Day ${ddd} + Year ${year} (${yyStr}) = ${formatReadableDate(
            toIsoDateString(dt)
          )}${lineSuffix ? ` • Line/Shift: ${lineSuffix}` : ''}`,
          dt,
          digits.length === 5 ? 36 : 30,
          lineSuffix
        );
      }
    }

    // Candidate D: L + MMDDYY (6-digit US Calendar Date + optional suffix) when digits.length >= 6
    if (digits.length >= 6) {
      const mmStr = digits.slice(0, 2);
      const ddStr = digits.slice(2, 4);
      const yyStr = digits.slice(4, 6);
      const extraDigits = digits.slice(6);
      const lineSuffix = `${extraDigits}${trailingAlpha}` || undefined;
      const mm = Number(mmStr);
      const dd = Number(ddStr);
      const year = resolveTwoDigitYear(Number(yyStr));
      const dt = buildValidDate(year, mm - 1, dd);
      if (dt) {
        pushCandidate(
          'l_mmddyy',
          'L+MMDDYY',
          'explicit_date',
          'Calendar L-Code (L + MMDDYY)',
          `"L" (Lot) + Month ${mmStr} + Day ${ddStr} + Year ${year} (${yyStr}) = ${formatReadableDate(
            toIsoDateString(dt)
          )}${lineSuffix ? ` • Line/Shift: ${lineSuffix}` : ''}`,
          dt,
          digits.length === 6 ? 44 : 28,
          lineSuffix
        );
      }
    }

    // Candidate E: L + YYMMDD (6-digit ISO Calendar Date + optional suffix) when digits.length >= 6
    if (digits.length >= 6) {
      const yyStr = digits.slice(0, 2);
      const mmStr = digits.slice(2, 4);
      const ddStr = digits.slice(4, 6);
      const extraDigits = digits.slice(6);
      const lineSuffix = `${extraDigits}${trailingAlpha}` || undefined;
      const year = resolveTwoDigitYear(Number(yyStr));
      const mm = Number(mmStr);
      const dd = Number(ddStr);
      const dt = buildValidDate(year, mm - 1, dd);
      if (dt) {
        pushCandidate(
          'l_yymmdd',
          'L+YYMMDD',
          'explicit_date',
          'Calendar L-Code (L + YYMMDD)',
          `"L" (Lot) + Year ${year} (${yyStr}) + Month ${mmStr} + Day ${ddStr} = ${formatReadableDate(
            toIsoDateString(dt)
          )}${lineSuffix ? ` • Line/Shift: ${lineSuffix}` : ''}`,
          dt,
          digits.length === 6 ? 43 : 27,
          lineSuffix
        );
      }
    }

    // Candidate F: L + DDMMYY (6-digit EU/Import Calendar Date + optional suffix) when digits.length >= 6
    if (digits.length >= 6) {
      const ddStr = digits.slice(0, 2);
      const mmStr = digits.slice(2, 4);
      const yyStr = digits.slice(4, 6);
      const extraDigits = digits.slice(6);
      const lineSuffix = `${extraDigits}${trailingAlpha}` || undefined;
      const dd = Number(ddStr);
      const mm = Number(mmStr);
      const year = resolveTwoDigitYear(Number(yyStr));
      const dt = buildValidDate(year, mm - 1, dd);
      if (dt) {
        pushCandidate(
          'l_ddmmyy',
          'L+DDMMYY',
          'explicit_date',
          'Calendar L-Code (L + DDMMYY)',
          `"L" (Lot) + Day ${ddStr} + Month ${mmStr} + Year ${year} (${yyStr}) = ${formatReadableDate(
            toIsoDateString(dt)
          )}${lineSuffix ? ` • Line/Shift: ${lineSuffix}` : ''}`,
          dt,
          digits.length === 6 ? 35 : 24,
          lineSuffix
        );
      }
    }

    // Candidate G: L + MMDDY (5-digit US Calendar Date with 1-digit Year) when digits.length === 5
    if (digits.length === 5) {
      const mmStr = digits.slice(0, 2);
      const ddStr = digits.slice(2, 4);
      const yDigit = Number(digits[4]);
      const mm = Number(mmStr);
      const dd = Number(ddStr);
      const year = resolveSingleDigitYear(yDigit);
      const dt = buildValidDate(year, mm - 1, dd);
      if (dt) {
        pushCandidate(
          'l_mmddy',
          'L+MMDDY',
          'explicit_date',
          'Calendar L-Code (L + MMDDY)',
          `"L" (Lot) + Month ${mmStr} + Day ${ddStr} + Year ${year} (${yDigit}) = ${formatReadableDate(
            toIsoDateString(dt)
          )}${trailingAlpha ? ` • Line/Shift: ${trailingAlpha}` : ''}`,
          dt,
          34,
          trailingAlpha || undefined
        );
      }
    }

    // Candidate H: L + YYYYDDD (7-digit 4-digit Year + 3-digit Julian Day) when digits.length >= 7
    if (digits.length >= 7) {
      const yyyy = Number(digits.slice(0, 4));
      const ddd = Number(digits.slice(4, 7));
      const extraDigits = digits.slice(7);
      const lineSuffix = `${extraDigits}${trailingAlpha}` || undefined;
      if (yyyy >= 2000 && yyyy <= 2099) {
        const dt = dateFromJulian(yyyy, ddd);
        if (dt) {
          pushCandidate(
            'l_yyyyddd',
            'L+YYYYDDD',
            'julian_l_code',
            'Julian L-Code (L + YYYYDDD)',
            `"L" (Lot) + Year ${yyyy} + Julian Day ${ddd} = ${formatReadableDate(
              toIsoDateString(dt)
            )}${lineSuffix ? ` • Line/Shift: ${lineSuffix}` : ''}`,
            dt,
            50,
            lineSuffix
          );
        }
      }
    }

    // Candidate I: L + YYYYMMDD or L + MMDDYYYY (8-digit full calendar date) when digits.length >= 8
    if (digits.length >= 8) {
      const extraDigits = digits.slice(8);
      const lineSuffix = `${extraDigits}${trailingAlpha}` || undefined;
      const y1 = Number(digits.slice(0, 4));
      const m1 = Number(digits.slice(4, 6));
      const d1 = Number(digits.slice(6, 8));
      if (y1 >= 2000 && y1 <= 2099) {
        const dt1 = buildValidDate(y1, m1 - 1, d1);
        if (dt1) {
          pushCandidate(
            'l_yyyymmdd',
            'L+YYYYMMDD',
            'explicit_date',
            'Calendar L-Code (L + YYYYMMDD)',
            `"L" (Lot) + Year ${y1} + Month ${String(m1).padStart(2, '0')} + Day ${String(
              d1
            ).padStart(2, '0')} = ${formatReadableDate(toIsoDateString(dt1))}${
              lineSuffix ? ` • Line/Shift: ${lineSuffix}` : ''
            }`,
            dt1,
            52,
            lineSuffix
          );
        }
      }
      const m2 = Number(digits.slice(0, 2));
      const d2 = Number(digits.slice(2, 4));
      const y2 = Number(digits.slice(4, 8));
      if (y2 >= 2000 && y2 <= 2099) {
        const dt2 = buildValidDate(y2, m2 - 1, d2);
        if (dt2) {
          pushCandidate(
            'l_mmddyyyy',
            'L+MMDDYYYY',
            'explicit_date',
            'Calendar L-Code (L + MMDDYYYY)',
            `"L" (Lot) + Month ${String(m2).padStart(2, '0')} + Day ${String(d2).padStart(
              2,
              '0'
            )} + Year ${y2} = ${formatReadableDate(toIsoDateString(dt2))}${
              lineSuffix ? ` • Line/Shift: ${lineSuffix}` : ''
            }`,
            dt2,
            51,
            lineSuffix
          );
        }
      }
    }

    // Candidate J: Letter "L" as November Month-Letter (L = November + DD + YY or Y + optional line)
    if (digits.length >= 3 && digits.length <= 6) {
      const novDay = Number(digits.slice(0, 2));
      if (novDay >= 1 && novDay <= 30) {
        if (digits.length === 4 || digits.length >= 5) {
          const yyStr = digits.slice(2, 4);
          const extraDigits = digits.slice(4);
          const lineSuffix = `${extraDigits}${trailingAlpha}` || undefined;
          const year = resolveTwoDigitYear(Number(yyStr));
          const dt = buildValidDate(year, 10, novDay);
          if (dt) {
            pushCandidate(
              'l_nov_ddyy',
              'Nov (L+DDYY)',
              'month_letter',
              'Month-Letter Code (L = Nov + DDYY)',
              `Letter "L" (November, skipping I) + Day ${String(novDay).padStart(
                2,
                '0'
              )} + Year ${year} (${yyStr}) = ${formatReadableDate(toIsoDateString(dt))}${
                lineSuffix ? ` • Plant/Line: ${lineSuffix}` : ''
              }`,
              dt,
              digits.length === 4 ? 46 : 25,
              lineSuffix
            );
          }
        }
        const yDigit = Number(digits[2]);
        const extraDigits1 = digits.slice(3);
        const lineSuffix1 = `${extraDigits1}${trailingAlpha}` || undefined;
        const year1 = resolveSingleDigitYear(yDigit);
        const dt1 = buildValidDate(year1, 10, novDay);
        if (dt1 && digits.length <= 5) {
          pushCandidate(
            'l_nov_ddy',
            'Nov (L+DDY)',
            'month_letter',
            'Month-Letter Code (L = Nov + DDY)',
            `Letter "L" (November, skipping I) + Day ${String(novDay).padStart(
              2,
              '0'
            )} + Year ${year1} (${yDigit}) = ${formatReadableDate(toIsoDateString(dt1))}${
              lineSuffix1 ? ` • Plant/Line: ${lineSuffix1}` : ''
            }`,
            dt1,
            digits.length === 3 ? 46 : 24,
            lineSuffix1
          );
        }
      }
    }

    // Candidate K: L + Y + Plant(1d) + DDD + Line (e.g. L671212 -> Year 6 (2026), Plant 7, Julian Day 121 (May 1), Line 2)
    if (digits.length >= 5) {
      const yDigit = Number(digits[0]);
      const plantDigit = digits[1];
      const dddStr = digits.slice(2, 5);
      const extraDigits = digits.slice(5);
      const lineParts = [`Plant ${plantDigit}`];
      if (extraDigits || trailingAlpha) {
        lineParts.push(`Shift/Line ${extraDigits}${trailingAlpha}`);
      }
      const lineSuffix = lineParts.join(' • ');
      const year = resolveSingleDigitYear(yDigit);
      const ddd = Number(dddStr);
      const dt = dateFromJulian(year, ddd);
      if (dt) {
        pushCandidate(
          'l_y_plant_ddd',
          'L+Y+Plant+DDD',
          'julian_l_code',
          'Julian L-Code (L + Y + Plant + DDD)',
          `"L" (Lot) + Year ${year} (${yDigit}) + Plant ${plantDigit} + Julian Day ${dddStr} = ${formatReadableDate(
            toIsoDateString(dt)
          )}${extraDigits || trailingAlpha ? ` • Shift/Line: ${extraDigits}${trailingAlpha}` : ''}`,
          dt,
          digits.length === 6 ? 41 : 32,
          lineSuffix
        );
      }
    }

    // Candidate L: L + Y + M(1d) + DD + Line (e.g. L671212 -> Year 6 (2026), Month 7 (July), Day 12, Line 12)
    if (digits.length >= 4 && digits.length <= 7) {
      const yDigit = Number(digits[0]);
      const mDigit = Number(digits[1]);
      const ddStr = digits.slice(2, 4);
      const extraDigits = digits.slice(4);
      const lineSuffix = `${extraDigits}${trailingAlpha}` || undefined;
      if (mDigit >= 1 && mDigit <= 9) {
        const year = resolveSingleDigitYear(yDigit);
        const dd = Number(ddStr);
        const dt = buildValidDate(year, mDigit - 1, dd);
        if (dt) {
          pushCandidate(
            'l_y_m_dd',
            'L+Y+M+DD',
            'explicit_date',
            'Calendar L-Code (L + Y + M + DD)',
            `"L" (Lot) + Year ${year} (${yDigit}) + Month ${mDigit} + Day ${ddStr} = ${formatReadableDate(
              toIsoDateString(dt)
            )}${lineSuffix ? ` • Line/Time: ${lineSuffix}` : ''}`,
            dt,
            digits.length === 6 ? 39 : 30,
            lineSuffix
          );
        }
      }
    }

    // Candidate M: L + Plant/Batch(2d) + MM + DD (e.g. L671212 -> Plant/Batch 67, Month 12, Day 12 of current year)
    if (digits.length === 6) {
      const plantPrefix = digits.slice(0, 2);
      const mmStr = digits.slice(2, 4);
      const ddStr = digits.slice(4, 6);
      const mm = Number(mmStr);
      const dd = Number(ddStr);
      if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
        const currentYear = new Date().getFullYear();
        const dt = buildValidDate(currentYear, mm - 1, dd);
        if (dt) {
          const lineSuffix = `Plant/Batch ${plantPrefix}${trailingAlpha ? ` • ${trailingAlpha}` : ''}`;
          pushCandidate(
            'l_plant2_mmdd',
            'L+Batch+MMDD',
            'explicit_date',
            'Batch + Calendar L-Code (L + Batch + MMDD)',
            `"L" (Lot) + Plant/Batch ${plantPrefix} + Month ${mmStr} + Day ${ddStr} (${currentYear}) = ${formatReadableDate(
              toIsoDateString(dt)
            )}`,
            dt,
            28,
            lineSuffix
          );
        }
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => b.score - a.score);
      const plausibleCandidates = candidates.filter((c) => c.score > -500);
      const effectiveCandidates =
        plausibleCandidates.length > 0 ? plausibleCandidates : candidates;

      const chosen =
        (preferredAlternativeId &&
          effectiveCandidates.find((c) => c.id === preferredAlternativeId)) ||
        effectiveCandidates[0];

      // Deduplicate alternatives by production/expiration date + format label so pills stay clean
      const altList: DecodedLotAlternative[] = effectiveCandidates.map(
        ({ score: _s, decodedDateIso: _d, ...rest }) => rest
      );

      return finalizeResult(
        chosen.formatType,
        chosen.formatLabel,
        compact,
        chosen.explanation,
        chosen.decodedDateIso,
        null,
        chosen.plantOrLineInfo,
        undefined,
        chosen.id,
        altList
      );
    }
  }

  // 4. Check Month-Letter Alphanumeric Code (A-M skipping I + DD + Y or YY + optional plant/line)
  // e.g. K286 -> K (Oct), 28, 6 (2026) or K2826 -> K (Oct), 28, 26 (2026)
  const monthLetterMatch = compact.match(/^([ABCDEFGHJKLM])(\d{2})(\d{1,2})([A-Z0-9:]*)$/);
  if (monthLetterMatch) {
    const letter = monthLetterMatch[1];
    const day = Number(monthLetterMatch[2]);
    const yearStr = monthLetterMatch[3];
    const suffix = monthLetterMatch[4] || undefined;
    const monthInfo = BEVERAGE_MONTH_LETTERS[letter];

    if (monthInfo && day >= 1 && day <= 31) {
      const year =
        yearStr.length === 2
          ? resolveTwoDigitYear(Number(yearStr))
          : resolveSingleDigitYear(Number(yearStr));
      const dt = buildValidDate(year, monthInfo.monthIndex, day);
      if (dt) {
        const iso = toIsoDateString(dt);
        return finalizeResult(
          'month_letter',
          'Month-Letter Code (A–M)',
          compact,
          `Letter "${letter}" (${monthInfo.name}, skipping I) + Day ${String(day).padStart(
            2,
            '0'
          )} + Year ${year} (${yearStr}) = ${formatReadableDate(iso)}${
            suffix ? ` • Plant/Line: ${suffix}` : ''
          }`,
          iso,
          null,
          suffix
        );
      }
    }
  }

  // 4b. Check Short 3-Character Beer Lot Code: 1 Letter (A–M) + 2 Digits (e.g., A27, K15, M05, or K56)
  const shortMonthLetterMatch = compact.match(/^([ABCDEFGHIJKLM])(\d{2})([A-Z:]*)$/);
  if (shortMonthLetterMatch) {
    const letter = shortMonthLetterMatch[1];
    const twoDigits = shortMonthLetterMatch[2];
    const suffix = shortMonthLetterMatch[3] || undefined;
    const monthInfo =
      BEVERAGE_MONTH_LETTERS[letter] ||
      (letter === 'I' ? { monthIndex: 8, name: 'September' } : undefined);

    if (monthInfo) {
      const numVal = Number(twoDigits);
      const now = new Date();
      const currentYear = now.getFullYear();
      const todayMidnight = new Date(currentYear, now.getMonth(), now.getDate());

      // Case 1: 2-digit Day of Month (01–31), e.g. A27 = Jan 27, K15 = Oct 15
      if (numVal >= 1 && numVal <= 31) {
        let inferredYear = currentYear;
        let candidate = buildValidDate(inferredYear, monthInfo.monthIndex, numVal);

        if (candidate) {
          if (presetId === 'already_expiry') {
            // If stamped date is a Best-By date and is > 180 days in the past, assume next year
            const diffDays = Math.round(
              (candidate.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24)
            );
            if (diffDays < -180) {
              inferredYear = currentYear + 1;
              candidate = buildValidDate(inferredYear, monthInfo.monthIndex, numVal) || candidate;
            }
          } else if (candidate.getTime() > todayMidnight.getTime()) {
            // Production date cannot be in the future -> use previous year
            inferredYear = currentYear - 1;
            candidate = buildValidDate(inferredYear, monthInfo.monthIndex, numVal) || candidate;
          }
        } else if (monthInfo.monthIndex === 1 && numVal === 29) {
          // Feb 29 on a non-leap current year -> check previous year
          if (isLeapYear(currentYear - 1)) {
            inferredYear = currentYear - 1;
            candidate = buildValidDate(inferredYear, 1, 29);
          }
        }

        if (candidate) {
          const iso = toIsoDateString(candidate);
          return finalizeResult(
            'month_letter',
            'Short Month-Letter Code (A–M + DD)',
            compact,
            `Letter "${letter}" (${monthInfo.name}${
              letter !== 'I' ? ', skipping I' : ''
            }) + Day ${String(numVal).padStart(2, '0')} (${inferredYear}) = ${formatReadableDate(
              iso
            )}${suffix ? ` • Plant/Line: ${suffix}` : ''}`,
            iso,
            null,
            suffix
          );
        }
      }

      // Case 2: 1-digit Day (1–9) + 1-digit Year (0–9) when 2-digit number > 31 (e.g. K56 = Oct 5, 2026)
      const singleDay = Number(twoDigits[0]);
      const singleYearDigit = Number(twoDigits[1]);
      if (singleDay >= 1 && singleDay <= 9) {
        const year = resolveSingleDigitYear(singleYearDigit);
        const dt = buildValidDate(year, monthInfo.monthIndex, singleDay);
        if (dt) {
          const iso = toIsoDateString(dt);
          return finalizeResult(
            'month_letter',
            'Short Month-Letter Code (A–M + D + Y)',
            compact,
            `Letter "${letter}" (${monthInfo.name}${
              letter !== 'I' ? ', skipping I' : ''
            }) + Day ${singleDay} + Year ${year} (${singleYearDigit}) = ${formatReadableDate(
              iso
            )}${suffix ? ` • Plant/Line: ${suffix}` : ''}`,
            iso,
            null,
            suffix
          );
        }
      }
    }
  }

  // 5. Multi-Format Bare Numeric Codes (4, 5, 6, 7, 8 digits + optional suffix):
  // Supports YYDDD, YDDD (+ line), DDDYY, MMDDYY, YYMMDD, DDMMYY
  const bareDigitsMatch = compact.match(/^(\d{4,8})([A-Z0-9:]*)$/);
  if (bareDigitsMatch) {
    const digits = bareDigitsMatch[1];
    const trailingAlpha = bareDigitsMatch[2] || '';

    interface ScoredBareCandidate extends DecodedLotAlternative {
      score: number;
      decodedDateIso: string;
    }

    const bareCandidates: ScoredBareCandidate[] = [];
    const pushBare = (
      id: string,
      shortFormatName: string,
      formatType: LotCodeFormatType,
      formatLabel: string,
      explanation: string,
      dt: Date,
      basePriority: number,
      plantOrLineInfo?: string
    ) => {
      const iso = toIsoDateString(dt);
      if (bareCandidates.some((c) => c.id === id)) return;
      const { productionDate, expirationDate } = computeProdAndExp(iso, null);
      const score = scoreDatePlausibility(dt, isBestByMode, basePriority);
      bareCandidates.push({
        id,
        shortLabel: `${shortFormatName}: ${formatReadableDate(iso)}${
          plantOrLineInfo ? ` (Line ${plantOrLineInfo})` : ''
        }`,
        formatType,
        formatLabel,
        explanation,
        productionDate,
        expirationDate,
        plantOrLineInfo,
        score,
        decodedDateIso: iso,
      });
    };

    if (digits.length >= 5) {
      const yyStr = digits.slice(0, 2);
      const dddStr = digits.slice(2, 5);
      const extraDigits = digits.slice(5);
      const lineSuffix = `${extraDigits}${trailingAlpha}` || undefined;
      const year = resolveTwoDigitYear(Number(yyStr));
      const ddd = Number(dddStr);
      const dt = dateFromJulian(year, ddd);
      if (dt) {
        pushBare(
          'bare_yyddd',
          extraDigits ? 'YYDDD+Line' : 'YYDDD',
          'julian_yyddd',
          extraDigits ? 'Julian Date Code (YYDDD + Line)' : 'Julian Date Code (YYDDD)',
          `Year ${year} (${yyStr}) + Julian Day ${ddd} of ${
            isLeapYear(year) ? 366 : 365
          } = ${formatReadableDate(toIsoDateString(dt))}${
            lineSuffix ? ` • Plant/Line: ${lineSuffix}` : ''
          }`,
          dt,
          digits.length === 5 ? 48 : 34,
          lineSuffix
        );
      }
    }

    if (digits.length >= 4 && digits.length <= 6) {
      const yDigit = Number(digits[0]);
      const dddStr = digits.slice(1, 4);
      const extraDigits = digits.slice(4);
      const lineSuffix = `${extraDigits}${trailingAlpha}` || undefined;
      const year = resolveSingleDigitYear(yDigit);
      const ddd = Number(dddStr);
      const dt = dateFromJulian(year, ddd);
      if (dt) {
        pushBare(
          'bare_yddd',
          extraDigits ? 'YDDD+Line' : 'YDDD',
          'julian_yddd',
          extraDigits ? 'Julian Date Code (YDDD + Line)' : 'Julian Date Code (YDDD)',
          `Year ${year} (digit ${yDigit}) + Julian Day ${ddd} = ${formatReadableDate(
            toIsoDateString(dt)
          )}${lineSuffix ? ` • Plant/Line: ${lineSuffix}` : ''}`,
          dt,
          digits.length === 4 ? 46 : 38,
          lineSuffix
        );
      }
    }

    if (digits.length >= 5 && digits.length <= 6) {
      const dddStr = digits.slice(0, 3);
      const yyStr = digits.slice(3, 5);
      const extraDigits = digits.slice(5);
      const lineSuffix = `${extraDigits}${trailingAlpha}` || undefined;
      const ddd = Number(dddStr);
      const year = resolveTwoDigitYear(Number(yyStr));
      const dt = dateFromJulian(year, ddd);
      if (dt) {
        pushBare(
          'bare_dddyy',
          extraDigits ? 'DDDYY+Line' : 'DDDYY',
          'julian_yyddd',
          'Reversed Julian Code (DDDYY)',
          `Julian Day ${ddd} + Year ${year} (${yyStr}) = ${formatReadableDate(
            toIsoDateString(dt)
          )}${lineSuffix ? ` • Plant/Line: ${lineSuffix}` : ''}`,
          dt,
          digits.length === 5 ? 36 : 30,
          lineSuffix
        );
      }
    }

    if (digits.length === 6) {
      const mm1 = Number(digits.slice(0, 2));
      const dd1 = Number(digits.slice(2, 4));
      const yy1 = resolveTwoDigitYear(Number(digits.slice(4, 6)));
      const dt1 = buildValidDate(yy1, mm1 - 1, dd1);
      if (dt1) {
        pushBare(
          'bare_mmddyy',
          'MMDDYY',
          'explicit_date',
          '6-Digit Calendar Code (MMDDYY)',
          `Month ${digits.slice(0, 2)} + Day ${digits.slice(
            2,
            4
          )} + Year ${yy1} = ${formatReadableDate(toIsoDateString(dt1))}${
            trailingAlpha ? ` • Line: ${trailingAlpha}` : ''
          }`,
          dt1,
          44,
          trailingAlpha || undefined
        );
      }

      const yy2 = resolveTwoDigitYear(Number(digits.slice(0, 2)));
      const mm2 = Number(digits.slice(2, 4));
      const dd2 = Number(digits.slice(4, 6));
      const dt2 = buildValidDate(yy2, mm2 - 1, dd2);
      if (dt2) {
        pushBare(
          'bare_yymmdd',
          'YYMMDD',
          'explicit_date',
          '6-Digit Calendar Code (YYMMDD)',
          `Year ${yy2} + Month ${digits.slice(2, 4)} + Day ${digits.slice(
            4,
            6
          )} = ${formatReadableDate(toIsoDateString(dt2))}${
            trailingAlpha ? ` • Line: ${trailingAlpha}` : ''
          }`,
          dt2,
          43,
          trailingAlpha || undefined
        );
      }
    }

    if (bareCandidates.length > 0) {
      bareCandidates.sort((a, b) => b.score - a.score);
      const chosen =
        (preferredAlternativeId &&
          bareCandidates.find((c) => c.id === preferredAlternativeId)) ||
        bareCandidates[0];
      const altList: DecodedLotAlternative[] = bareCandidates.map(
        ({ score: _s, decodedDateIso: _d, ...rest }) => rest
      );
      return finalizeResult(
        chosen.formatType,
        chosen.formatLabel,
        compact,
        chosen.explanation,
        chosen.decodedDateIso,
        null,
        chosen.plantOrLineInfo,
        undefined,
        chosen.id,
        altList
      );
    }
  }

  // 7. Check if a Julian code is embedded after a plant prefix (e.g. "AB-26301-C")
  const embeddedJulian = compact.match(/^([A-Z]{1,3})(\d{2})(\d{3})([A-Z0-9]*)$/);
  if (embeddedJulian) {
    const prefix = embeddedJulian[1];
    const yy = Number(embeddedJulian[2]);
    const ddd = Number(embeddedJulian[3]);
    const suffix = embeddedJulian[4];
    const year = resolveTwoDigitYear(yy);
    const dt = dateFromJulian(year, ddd);
    if (dt) {
      const iso = toIsoDateString(dt);
      const plantInfo = [prefix ? `Plant ${prefix}` : '', suffix ? `Line ${suffix}` : '']
        .filter(Boolean)
        .join(' / ');
      return finalizeResult(
        'julian_yyddd',
        'Plant + Julian Code (YYDDD)',
        compact,
        `Plant "${prefix}" + Year ${year} (${embeddedJulian[2]}) + Julian Day ${ddd} = ${formatReadableDate(
          iso
        )}${suffix ? ` • Line: ${suffix}` : ''}`,
        iso,
        null,
        plantInfo || undefined
      );
    }
  }

  return finalizeResult(
    'custom_lot',
    'Custom / Unrecognized Lot Format',
    upper,
    'Saved as a custom batch/lot number. You can still set a manual production or expiration date below.',
    null
  );
}

export function loadTrackedBeverageLots(): TrackedBeverageLot[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(TRACKED_LOTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveTrackedBeverageLots(lots: TrackedBeverageLot[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(TRACKED_LOTS_STORAGE_KEY, JSON.stringify(lots));
  } catch (err) {
    console.error('Failed to save tracked beverage lots:', err);
  }
}

export function loadExpiredWriteOffRecords(): ExpiredWriteOffRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(EXPIRED_WRITEOFFS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveExpiredWriteOffRecords(records: ExpiredWriteOffRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(EXPIRED_WRITEOFFS_STORAGE_KEY, JSON.stringify(records));
  } catch (err) {
    console.error('Failed to save expired write-off records:', err);
  }
}

export function computeNextRotationCheckDate(
  scheduleDays: LotRotationScheduleInterval
): string | null {
  if (!scheduleDays || scheduleDays <= 0) return null;
  const now = new Date();
  const todayIso = toIsoDateString(now);
  return addDaysToIso(todayIso, scheduleDays);
}

export function evaluateLotRotationStatus(lot: TrackedBeverageLot): {
  isCheckNeeded: boolean;
  isScheduleDue: boolean;
  reason: LotRotationFlagReason | null;
  reasonLabel: string;
  daysUntilNextCheck: number | null;
  scheduleLabel: string;
} {
  const scheduleDays = lot.rotationScheduleDays ?? null;
  const scheduleLabel =
    scheduleDays === 7
      ? 'Weekly (7d)'
      : scheduleDays === 14
      ? 'Bi-Weekly (14d)'
      : scheduleDays === 30
      ? 'Monthly (30d)'
      : 'On Sales Only';

  if (lot.quantity <= 0) {
    return {
      isCheckNeeded: false,
      isScheduleDue: false,
      reason: null,
      reasonLabel: 'Sold Out',
      daysUntilNextCheck: null,
      scheduleLabel,
    };
  }

  const daysUntilNextCheck = lot.nextRotationCheckDate
    ? diffDaysFromToday(lot.nextRotationCheckDate)
    : null;
  const isScheduleDue = daysUntilNextCheck !== null && daysUntilNextCheck <= 0;
  const isFlagged = Boolean(lot.needsRotationCheck);
  const isCheckNeeded = isFlagged || isScheduleDue;

  let reason: LotRotationFlagReason | null = null;
  let reasonLabel = 'Up to Date';

  if (isFlagged && lot.rotationFlagReason === 'sold_stock') {
    reason = 'sold_stock';
    reasonLabel = 'Sold Stock — Check Rotation';
  } else if (isScheduleDue) {
    reason = 'scheduled_due';
    reasonLabel =
      daysUntilNextCheck !== null && daysUntilNextCheck < 0
        ? `Schedule Due (${Math.abs(daysUntilNextCheck)}d overdue)`
        : 'Scheduled Rotation Due Today';
  } else if (isFlagged) {
    reason = lot.rotationFlagReason || 'manual';
    reasonLabel = 'Flagged — Check Rotation';
  }

  return {
    isCheckNeeded,
    isScheduleDue,
    reason,
    reasonLabel,
    daysUntilNextCheck,
    scheduleLabel,
  };
}

export function getBeverageLotAlertSummary(
  lots?: TrackedBeverageLot[],
  writeOffs?: ExpiredWriteOffRecord[]
): {
  totalLots: number;
  expiredCount: number;
  criticalCount: number;
  warningCount: number;
  freshCount: number;
  actionNeededCount: number;
  soldDepletedCount: number;
  writtenOffLotsCount: number;
  rotationCheckCount: number;
  scheduledLotsCount: number;
  pendingWriteOffItemsCount: number;
  pendingWriteOffTotalQty: number;
  pendingWriteOffTotalCost: number;
  enteredWriteOffItemsCount: number;
  totalWriteOffRecordsCount: number;
} {
  const list = lots || loadTrackedBeverageLots();
  const writeOffList = writeOffs || loadExpiredWriteOffRecords();
  let activeCount = 0;
  let expiredCount = 0;
  let criticalCount = 0;
  let warningCount = 0;
  let freshCount = 0;
  let soldDepletedCount = 0;
  let writtenOffLotsCount = 0;
  let rotationCheckCount = 0;
  let scheduledLotsCount = 0;

  list.forEach((lot) => {
    if ((lot.writtenOffQuantity || 0) > 0) {
      writtenOffLotsCount++;
    }
    if (lot.quantity <= 0) {
      soldDepletedCount++;
      return;
    }
    activeCount++;
    const { status } = evaluateLotFreshness(lot.productionDate, lot.expirationDate);
    if (status === 'expired') expiredCount++;
    else if (status === 'critical') criticalCount++;
    else if (status === 'warning') warningCount++;
    else if (status === 'fresh') freshCount++;

    const rot = evaluateLotRotationStatus(lot);
    if (rot.isCheckNeeded) {
      rotationCheckCount++;
    }
    if (rot.isCheckNeeded || (lot.rotationScheduleDays && lot.rotationScheduleDays > 0)) {
      scheduledLotsCount++;
    }
  });

  let pendingWriteOffItemsCount = 0;
  let pendingWriteOffTotalQty = 0;
  let pendingWriteOffTotalCost = 0;
  let enteredWriteOffItemsCount = 0;

  writeOffList.forEach((rec) => {
    if (rec.enteredInPos) {
      enteredWriteOffItemsCount++;
    } else {
      pendingWriteOffItemsCount++;
      pendingWriteOffTotalQty += rec.quantity || 0;
      pendingWriteOffTotalCost += rec.totalCost || 0;
    }
  });

  return {
    totalLots: activeCount,
    expiredCount,
    criticalCount,
    warningCount,
    freshCount,
    actionNeededCount: expiredCount + criticalCount + warningCount,
    soldDepletedCount,
    writtenOffLotsCount,
    rotationCheckCount,
    scheduledLotsCount,
    pendingWriteOffItemsCount,
    pendingWriteOffTotalQty,
    pendingWriteOffTotalCost,
    enteredWriteOffItemsCount,
    totalWriteOffRecordsCount: writeOffList.length,
  };
}

/**
 * Automatically deducts sold units from active tracked beverage lots in FEFO order
 * (First Expired, First Out — earliest expiration date first, then earliest production/created date).
 */
export function applySalesToTrackedLotsFefo(
  salesItems: Array<{
    itemId?: string;
    sku: string;
    unitsSold: number;
    soldAt?: string;
  }>,
  catalog?: Array<{
    id?: string;
    sku: string;
    unitsPerCase?: number;
    vendorSku?: string;
    alternateBarcodes?: string[];
  }>
): {
  updatedLotsCount: number;
  depletedLotsCount: number;
  totalUnitsDeducted: number;
} {
  const validSales = (salesItems || []).filter((s) => s && s.unitsSold > 0);
  if (validSales.length === 0) {
    return { updatedLotsCount: 0, depletedLotsCount: 0, totalUnitsDeducted: 0 };
  }

  const allLots = loadTrackedBeverageLots();
  if (allLots.length === 0) {
    return { updatedLotsCount: 0, depletedLotsCount: 0, totalUnitsDeducted: 0 };
  }

  const normalizeCode = (raw?: string) => (raw || '').trim().toLowerCase();
  const stripZeros = (raw?: string) => normalizeCode(raw).replace(/^0+/, '');

  const workingLots = allLots.map((lot) => ({ ...lot }));
  const touchedLotIds = new Set<string>();
  const newlyDepletedIds = new Set<string>();
  let totalUnitsDeducted = 0;
  const nowIso = new Date().toISOString();

  for (const sale of validSales) {
    let remainingUnitsToDeduct = Math.round(sale.unitsSold);
    if (remainingUnitsToDeduct <= 0) continue;

    const saleSkuLower = normalizeCode(sale.sku);
    const saleSkuNoZero = stripZeros(sale.sku);

    const matchedCatalog = catalog?.find((it) => {
      if (sale.itemId && it.id && it.id === sale.itemId) return true;
      const itSku = normalizeCode(it.sku);
      const itZero = stripZeros(it.sku);
      if (itSku && itSku === saleSkuLower) return true;
      if (saleSkuNoZero.length >= 4 && itZero === saleSkuNoZero) return true;
      return false;
    });

    const unitsPerCase =
      matchedCatalog?.unitsPerCase && matchedCatalog.unitsPerCase > 1
        ? matchedCatalog.unitsPerCase
        : 1;

    // Find all active lots (quantity > 0) matching this product
    const matchingActiveLots = workingLots
      .filter((lot) => {
        if (lot.quantity <= 0) return false;
        if (sale.itemId && lot.itemId && lot.itemId === sale.itemId) return true;
        if (matchedCatalog?.id && lot.itemId && lot.itemId === matchedCatalog.id) return true;

        const lotSkuLower = normalizeCode(lot.sku);
        const lotSkuNoZero = stripZeros(lot.sku);
        if (lotSkuLower && lotSkuLower === saleSkuLower) return true;
        if (saleSkuNoZero.length >= 4 && lotSkuNoZero === saleSkuNoZero) return true;

        if (matchedCatalog) {
          const catSkuLower = normalizeCode(matchedCatalog.sku);
          const catSkuNoZero = stripZeros(matchedCatalog.sku);
          if (lotSkuLower && lotSkuLower === catSkuLower) return true;
          if (catSkuNoZero.length >= 4 && lotSkuNoZero === catSkuNoZero) return true;
        }
        return false;
      })
      .sort((a, b) => {
        // FEFO: earliest expirationDate first
        if (a.expirationDate && b.expirationDate) {
          const expCmp = a.expirationDate.localeCompare(b.expirationDate);
          if (expCmp !== 0) return expCmp;
        } else if (a.expirationDate && !b.expirationDate) {
          return -1;
        } else if (!a.expirationDate && b.expirationDate) {
          return 1;
        }
        // Fallback: earliest productionDate first
        if (a.productionDate && b.productionDate) {
          const prodCmp = a.productionDate.localeCompare(b.productionDate);
          if (prodCmp !== 0) return prodCmp;
        }
        return a.createdAt.localeCompare(b.createdAt);
      });

    for (const lot of matchingActiveLots) {
      if (remainingUnitsToDeduct <= 0) break;

      const prevSold = lot.soldQuantity || 0;
      const baseInitial =
        lot.initialQuantity !== undefined && lot.initialQuantity > 0
          ? lot.initialQuantity
          : lot.quantity + prevSold;

      if (lot.unitLabel === 'cases' && unitsPerCase > 1) {
        // If the sale is not an exact case multiple, convert this lot to units so unit sales are tracked accurately
        if (remainingUnitsToDeduct % unitsPerCase !== 0) {
          lot.quantity = lot.quantity * unitsPerCase;
          lot.soldQuantity = prevSold * unitsPerCase;
          lot.initialQuantity = baseInitial * unitsPerCase;
          lot.unitLabel = 'units';

          const deductHere = Math.min(lot.quantity, remainingUnitsToDeduct);
          if (deductHere > 0) {
            lot.quantity -= deductHere;
            lot.soldQuantity = (lot.soldQuantity || 0) + deductHere;
            lot.lastSoldAt = sale.soldAt || nowIso;
            lot.updatedAt = nowIso;
            if (lot.quantity > 0) {
              lot.needsRotationCheck = true;
              lot.rotationFlagReason = 'sold_stock';
            } else {
              lot.needsRotationCheck = false;
            }
            remainingUnitsToDeduct -= deductHere;
            totalUnitsDeducted += deductHere;
            touchedLotIds.add(lot.id);
            if (lot.quantity === 0) {
              newlyDepletedIds.add(lot.id);
            }
          }
        } else {
          // Exact case multiple
          const casesNeeded = Math.floor(remainingUnitsToDeduct / unitsPerCase);
          const casesToDeduct = Math.min(lot.quantity, casesNeeded);
          if (casesToDeduct > 0) {
            lot.initialQuantity = baseInitial;
            lot.quantity -= casesToDeduct;
            lot.soldQuantity = prevSold + casesToDeduct;
            lot.lastSoldAt = sale.soldAt || nowIso;
            lot.updatedAt = nowIso;
            if (lot.quantity > 0) {
              lot.needsRotationCheck = true;
              lot.rotationFlagReason = 'sold_stock';
            } else {
              lot.needsRotationCheck = false;
            }
            const unitsRepresented = casesToDeduct * unitsPerCase;
            remainingUnitsToDeduct -= unitsRepresented;
            totalUnitsDeducted += unitsRepresented;
            touchedLotIds.add(lot.id);
            if (lot.quantity === 0) {
              newlyDepletedIds.add(lot.id);
            }
          }
        }
      } else {
        // Lot is in units (or unitsPerCase === 1)
        const deductHere = Math.min(lot.quantity, remainingUnitsToDeduct);
        if (deductHere > 0) {
          lot.initialQuantity = baseInitial;
          lot.quantity -= deductHere;
          lot.soldQuantity = prevSold + deductHere;
          lot.lastSoldAt = sale.soldAt || nowIso;
          lot.updatedAt = nowIso;
          if (lot.quantity > 0) {
            lot.needsRotationCheck = true;
            lot.rotationFlagReason = 'sold_stock';
          } else {
            lot.needsRotationCheck = false;
          }
          remainingUnitsToDeduct -= deductHere;
          totalUnitsDeducted += deductHere;
          touchedLotIds.add(lot.id);
          if (lot.quantity === 0) {
            newlyDepletedIds.add(lot.id);
          }
        }
      }
    }

    // Also flag any remaining active lots of this same product so staff rotate the next lot forward
    if (matchingActiveLots.some((l) => touchedLotIds.has(l.id))) {
      for (const activeLot of matchingActiveLots) {
        if (activeLot.quantity > 0 && !activeLot.needsRotationCheck) {
          activeLot.needsRotationCheck = true;
          activeLot.rotationFlagReason = 'sold_stock';
          activeLot.updatedAt = nowIso;
          touchedLotIds.add(activeLot.id);
        }
      }
    }
  }

  if (touchedLotIds.size > 0) {
    saveTrackedBeverageLots(workingLots);
  }

  return {
    updatedLotsCount: touchedLotIds.size,
    depletedLotsCount: newlyDepletedIds.size,
    totalUnitsDeducted,
  };
}

export function exportTrackedLotsCsv(lots: TrackedBeverageLot[]): void {
  if (lots.length === 0) return;
  const headers = [
    'Product Name',
    'SKU / Barcode',
    'Location',
    'Lot Code',
    'Format',
    'Production Date',
    'Best-By / Expiration Date',
    'Age (Days)',
    'Initial Qty',
    'Sold Qty',
    'Written Off Qty',
    'Remaining Qty',
    'Unit',
    'Last Sold / Sold-Out Date',
    'Last Written-Off Date',
    'Rotation Check Status',
    'Rotation Schedule',
    'Last Rotation Checked',
    'Next Scheduled Rotation',
    'Plant / Line',
    'Notes',
  ];

  const rows = lots.map((lot) => {
    const { ageDays } = evaluateLotFreshness(
      lot.productionDate,
      lot.expirationDate
    );
    const rot = evaluateLotRotationStatus(lot);
    const soldQty = lot.soldQuantity || 0;
    const writtenOffQty = lot.writtenOffQuantity || 0;
    const initialQty =
      lot.initialQuantity !== undefined && lot.initialQuantity > 0
        ? lot.initialQuantity
        : lot.quantity + soldQty + writtenOffQty;

    return [
      lot.productName,
      lot.sku,
      lot.location || '',
      lot.lotCode,
      lot.formatLabel,
      lot.productionDate || '',
      lot.expirationDate || '',
      ageDays !== null ? String(ageDays) : '',
      String(initialQty),
      String(soldQty),
      String(writtenOffQty),
      String(lot.quantity),
      lot.unitLabel,
      lot.lastSoldAt ? lot.lastSoldAt.slice(0, 10) : '',
      lot.lastWrittenOffAt ? lot.lastWrittenOffAt.slice(0, 10) : '',
      rot.isCheckNeeded ? rot.reasonLabel : 'OK',
      rot.scheduleLabel,
      lot.lastRotationCheckedAt ? lot.lastRotationCheckedAt.slice(0, 10) : '',
      lot.nextRotationCheckDate || '',
      lot.plantOrLineInfo || '',
      lot.notes || '',
    ].map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`);
  });

  const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
  const dateStamp = new Date().toISOString().slice(0, 10);
  downloadCsvFile(csv, `${getEffectiveBrandPrefix()}_Beverage_Lot_Rotation_${dateStamp}.csv`);
}

export function exportTrackedLotsPdf(
  lots: TrackedBeverageLot[],
  companyName?: string | null
): void {
  if (lots.length === 0) return;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'letter',
  });

  const brand = getEffectiveCompanyName(companyName);
  const address = getCompanyAddress();
  const summary = getBeverageLotAlertSummary(lots);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(15, 23, 42);
  doc.text(`${brand} — Beverage Lot & FEFO Expiration Report`, 36, 40);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  const subHeader = `Generated: ${new Date().toLocaleString()}  •  Active Lots: ${
    summary.totalLots
  }  •  Sold/Depleted: ${summary.soldDepletedCount}  •  Written Off: ${summary.writtenOffLotsCount}`;
  doc.text(subHeader, 36, 55);
  if (address) {
    doc.text(address, 36, 68);
  }

  let y = address ? 86 : 74;

  const drawTableHeader = () => {
    doc.setFillColor(15, 23, 42);
    doc.rect(36, y - 11, 540, 18, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(255, 255, 255);
    doc.text('PRODUCT / SKU', 42, y + 1);
    doc.text('LOT CODE', 235, y + 1);
    doc.text('PACKAGED', 330, y + 1);
    doc.text('BEST-BY / EXP', 405, y + 1);
    doc.text('SOLD / W.OFF / REM', 570, y + 1, { align: 'right' });
    y += 18;
  };

  drawTableHeader();

  lots.forEach((lot, idx) => {
    if (y > 740) {
      doc.addPage();
      y = 44;
      drawTableHeader();
    }

    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(36, y - 11, 540, 20, 'F');
    }

    const soldQty = lot.soldQuantity || 0;
    const writtenOffQty = lot.writtenOffQuantity || 0;
    const initialQty =
      lot.initialQuantity !== undefined && lot.initialQuantity > 0
        ? lot.initialQuantity
        : lot.quantity + soldQty + writtenOffQty;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    const prodTitle = `${lot.productName.slice(0, 35)}`;
    doc.text(prodTitle, 42, y - 2);
    doc.setFont('courier', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `${lot.sku.slice(0, 20)}${lot.location ? ` • ${lot.location.slice(0, 15)}` : ''}${
        lot.lastSoldAt ? ` • Sold: ${lot.lastSoldAt.slice(0, 10)}` : ''
      }`,
      42,
      y + 6
    );

    doc.setFont('courier', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text(lot.lotCode.slice(0, 16), 235, y);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(51, 65, 85);
    doc.text(lot.productionDate || '—', 330, y);
    doc.text(lot.expirationDate || 'No Expiry', 405, y);

    doc.setFont('courier', 'bold');
    doc.text(
      `S:${soldQty}${writtenOffQty > 0 ? ` W:${writtenOffQty}` : ''} / ${initialQty} • Rem ${lot.quantity} ${lot.unitLabel}`,
      570,
      y,
      { align: 'right' }
    );

    y += 22;
  });

  const dateStamp = new Date().toISOString().slice(0, 10);
  const filename = `${getEffectiveBrandPrefix()}_Beverage_Lot_Rotation_${dateStamp}.pdf`;
  doc.setProperties({ title: filename.replace(/\.pdf$/i, '') });
  triggerBrowserDownload(doc.output('blob'), filename);
}

export function exportExpiredWriteOffsCsv(records: ExpiredWriteOffRecord[]): void {
  if (records.length === 0) return;
  const headers = [
    'Write-Off Date',
    'POS Status',
    'SKU / Barcode',
    'Vendor SKU',
    'Product Name',
    'Category',
    'Location',
    'Lot Code',
    'Production Date',
    'Expiration Date',
    'Write-Off Qty',
    'Unit',
    'Unit Cost ($)',
    'Extended Loss ($)',
    'Reason / Note',
    'Entered in POS At',
  ];

  const rows = records.map((rec) =>
    [
      rec.createdAt ? rec.createdAt.slice(0, 10) : '',
      rec.enteredInPos ? 'Entered in POS' : 'Pending POS Entry',
      rec.sku,
      rec.vendorSku || '',
      rec.productName,
      rec.category || '',
      rec.location || '',
      rec.lotCode,
      rec.productionDate || '',
      rec.expirationDate || '',
      String(rec.quantity),
      rec.unitLabel,
      rec.unitCost.toFixed(2),
      rec.totalCost.toFixed(2),
      rec.reason || '',
      rec.enteredInPosAt ? rec.enteredInPosAt.slice(0, 10) : '',
    ].map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`)
  );

  const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
  const dateStamp = new Date().toISOString().slice(0, 10);
  downloadCsvFile(
    csv,
    `${getEffectiveBrandPrefix()}_Expired_Write_Off_POS_Invoice_${dateStamp}.csv`
  );
}

export function exportExpiredWriteOffsPdf(
  records: ExpiredWriteOffRecord[],
  companyName?: string | null
): void {
  if (records.length === 0) return;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'letter',
  });

  const brand = getEffectiveCompanyName(companyName);
  const address = getCompanyAddress();
  const totalQty = records.reduce((sum, r) => sum + (r.quantity || 0), 0);
  const totalCost = records.reduce((sum, r) => sum + (r.totalCost || 0), 0);
  const pendingCount = records.filter((r) => !r.enteredInPos).length;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(15, 23, 42);
  doc.text(`${brand} — Expired Product Write-Off POS Invoice Sheet`, 36, 40);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  const subHeader = `Generated: ${new Date().toLocaleString()}  •  Items: ${
    records.length
  } (${pendingCount} Pending POS)  •  Total Qty: ${totalQty}  •  Total Write-Off Value: $${totalCost.toFixed(
    2
  )}`;
  doc.text(subHeader, 36, 55);
  if (address) {
    doc.text(address, 36, 68);
  }

  let y = address ? 86 : 74;

  const drawTableHeader = () => {
    doc.setFillColor(15, 23, 42);
    doc.rect(36, y - 11, 540, 18, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(255, 255, 255);
    doc.text('PRODUCT / SKU / V-SKU', 42, y + 1);
    doc.text('LOT / EXP DATE', 255, y + 1);
    doc.text('QTY', 375, y + 1, { align: 'right' });
    doc.text('UNIT COST', 440, y + 1, { align: 'right' });
    doc.text('EXT LOSS', 505, y + 1, { align: 'right' });
    doc.text('POS STATUS', 570, y + 1, { align: 'right' });
    y += 18;
  };

  drawTableHeader();

  records.forEach((rec, idx) => {
    if (y > 730) {
      doc.addPage();
      y = 44;
      drawTableHeader();
    }

    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(36, y - 11, 540, 22, 'F');
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text(rec.productName.slice(0, 38), 42, y - 2);

    doc.setFont('courier', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    const subLine = `SKU: ${rec.sku.slice(0, 18)}${
      rec.vendorSku ? ` • V-SKU: ${rec.vendorSku.slice(0, 14)}` : ''
    }${rec.reason ? ` • ${rec.reason.slice(0, 20)}` : ''}`;
    doc.text(subLine, 42, y + 7);

    doc.setFont('courier', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text(rec.lotCode.slice(0, 14), 255, y - 2);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(185, 28, 28);
    doc.text(rec.expirationDate ? `Exp: ${rec.expirationDate}` : 'No Exp', 255, y + 7);

    doc.setFont('courier', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text(`${rec.quantity} ${rec.unitLabel}`, 375, y, { align: 'right' });
    doc.text(`$${rec.unitCost.toFixed(2)}`, 440, y, { align: 'right' });
    doc.text(`$${rec.totalCost.toFixed(2)}`, 505, y, { align: 'right' });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    if (rec.enteredInPos) {
      doc.setTextColor(22, 163, 74);
      doc.text('ENTERED', 570, y, { align: 'right' });
    } else {
      doc.setTextColor(185, 28, 28);
      doc.text('PENDING', 570, y, { align: 'right' });
    }

    y += 24;
  });

  // Footer Total Row
  if (y > 730) {
    doc.addPage();
    y = 44;
  }
  doc.setDrawColor(15, 23, 42);
  doc.line(36, y - 6, 576, y - 6);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text('TOTAL WRITE-OFF VALUE FOR POS INVOICE:', 380, y + 8, { align: 'right' });
  doc.setFont('courier', 'bold');
  doc.text(`$${totalCost.toFixed(2)}`, 505, y + 8, { align: 'right' });

  const dateStamp = new Date().toISOString().slice(0, 10);
  const filename = `${getEffectiveBrandPrefix()}_Expired_Write_Off_POS_Invoice_${dateStamp}.pdf`;
  doc.setProperties({ title: filename.replace(/\.pdf$/i, '') });
  triggerBrowserDownload(doc.output('blob'), filename);
}

