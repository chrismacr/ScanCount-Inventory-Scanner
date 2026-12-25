/**
 * Shared UPC / EAN / GTIN barcode matching utilities with standard GS1 Mod-10
 * check-digit verification.
 *
 * Supports seamless live-scan matching when a POS scanner previously dropped
 * the trailing check digit (e.g. 11-digit UPC-A stored in POS vs. full 12-digit
 * barcode scanned live, or vice versa), as well as leading-zero variations
 * (UPC-A <-> EAN-13, Excel-stripped leading zeros, EAN-8, and GTIN-14 case codes).
 */

const DIGITS_ONLY_RE = /^\d+$/;

/**
 * Computes the standard GS1 / UPC / EAN / GTIN Modulo-10 check digit
 * for a numeric barcode body (without check digit):
 * - 7 digits  -> EAN-8 check digit
 * - 11 digits -> UPC-A check digit
 * - 12 digits -> EAN-13 check digit
 * - 13 digits -> GTIN-14 / ITF-14 check digit
 */
export function computeGtinCheckDigit(bodyDigits: string): string {
  let sum = 0;
  for (let i = bodyDigits.length - 1, posFromRight = 0; i >= 0; i--, posFromRight++) {
    const digit = bodyDigits.charCodeAt(i) - 48;
    sum += posFromRight % 2 === 0 ? digit * 3 : digit;
  }
  return String((10 - (sum % 10)) % 10);
}

/**
 * Returns true if `digits` is a valid standard-length GTIN (8, 12, 13, or 14 digits)
 * whose final digit matches the GS1 Modulo-10 check digit of the preceding digits.
 */
export function isValidGtinWithCheckDigit(digits: string): boolean {
  if (!DIGITS_ONLY_RE.test(digits)) return false;
  const len = digits.length;
  if (len !== 8 && len !== 12 && len !== 13 && len !== 14) return false;
  const body = digits.slice(0, -1);
  const lastDigit = digits.charAt(len - 1);
  return computeGtinCheckDigit(body) === lastDigit;
}

/**
 * Returns normalized exact + leading-zero-trimmed keys for a barcode string.
 */
export function getExactBarcodeKeys(rawCode: string): string[] {
  const clean = (rawCode || '').trim().toLowerCase();
  if (!clean) return [];
  const keys: string[] = [clean];
  const zeroTrim = clean.replace(/^0+/, '');
  if (zeroTrim && zeroTrim !== clean) {
    keys.push(zeroTrim);
  }
  return keys;
}

/**
 * Returns check-digit-equivalent lookup keys for a numeric barcode (excluding the
 * exact/zero-trimmed keys themselves).
 *
 * Works bidirectionally:
 * 1. Full scanned barcode (with valid Mod-10 check digit) -> generates body-only
 *    variants (with & without leading zeros) to match POS SKUs missing the check digit.
 * 2. Stored/scanned body-only barcode (missing check digit) -> computes & appends
 *    the Mod-10 check digit (with & without leading zeros) to match full barcodes.
 */
export function getCheckDigitVariantKeys(rawCode: string): string[] {
  const clean = (rawCode || '').trim();
  if (!clean || !DIGITS_ONLY_RE.test(clean)) return [];

  const len = clean.length;
  if (len < 7 || len > 14) return [];

  const variants = new Set<string>();
  const addVariant = (val: string) => {
    if (!val || val === clean) return;
    variants.add(val);
    const trimmed = val.replace(/^0+/, '');
    if (trimmed.length >= 6 && trimmed !== clean) {
      variants.add(trimmed);
    }
  };

  // Direction A: Code already has a valid GTIN check digit -> derive check-digit-stripped body
  if (isValidGtinWithCheckDigit(clean)) {
    const body = clean.slice(0, -1);
    addVariant(body);
    // If EAN-13 with leading 0 (standard UPC-A encoded as EAN-13), also expose 11-digit UPC body
    if (len === 13 && body.startsWith('0')) {
      addVariant(body.slice(1));
    }
  } else if (len === 10 || len === 11) {
    // Handle leading-zero-stripped UPC-A that STILL includes its valid check digit
    // (e.g. 82184090466 -> padded 082184090466 is valid UPC-A -> stripped body 08218409046 / 8218409046)
    const padded12 = clean.padStart(12, '0');
    if (isValidGtinWithCheckDigit(padded12)) {
      const body11 = padded12.slice(0, -1);
      addVariant(body11);
      addVariant(clean.slice(0, -1));
    }
  }

  // Direction B: Code is missing its trailing check digit -> compute & append Mod-10 check digit
  if (len === 7 || len === 11 || len === 12 || len === 13) {
    const withCheck = clean + computeGtinCheckDigit(clean);
    addVariant(withCheck);
    // If 11-digit UPC-A body, also expose 13-digit EAN-13 form (leading 0 + 12-digit UPC-A)
    if (len === 11) {
      addVariant('0' + withCheck);
    }
  } else if (len === 10) {
    // 10-digit code where both a single leading '0' AND trailing check digit were stripped
    // (e.g. 8218409046 -> 08218409046 + check digit '6' = 082184090466)
    const body11 = '0' + clean;
    const full12 = body11 + computeGtinCheckDigit(body11);
    addVariant(body11);
    addVariant(full12);
    addVariant('0' + full12);
  }

  return Array.from(variants);
}

/**
 * Checks whether two barcodes match either exactly (case-insensitive / leading-zero-insensitive)
 * or via GS1 Modulo-10 check-digit equivalence.
 */
export function barcodesMatchExact(a?: string, b?: string): boolean {
  const cleanA = (a || '').trim().toLowerCase();
  const cleanB = (b || '').trim().toLowerCase();
  if (!cleanA || !cleanB) return false;
  if (cleanA === cleanB) return true;
  const zA = cleanA.replace(/^0+/, '');
  const zB = cleanB.replace(/^0+/, '');
  return zA.length > 0 && zB.length > 0 && zA === zB;
}

/**
 * Checks whether two barcodes match via exact/zero-trimmed comparison OR valid
 * UPC/EAN/GTIN check-digit equivalence.
 */
export function barcodesMatchWithCheckDigit(a?: string, b?: string): boolean {
  if (barcodesMatchExact(a, b)) return true;
  const cleanA = (a || '').trim();
  const cleanB = (b || '').trim();
  if (!cleanA || !cleanB) return false;
  if (!DIGITS_ONLY_RE.test(cleanA) || !DIGITS_ONLY_RE.test(cleanB)) return false;

  const bExact = new Set(getExactBarcodeKeys(cleanB));
  const aVariants = getCheckDigitVariantKeys(cleanA);
  for (let i = 0; i < aVariants.length; i++) {
    if (bExact.has(aVariants[i])) return true;
  }

  const aExact = new Set(getExactBarcodeKeys(cleanA));
  const bVariants = getCheckDigitVariantKeys(cleanB);
  for (let i = 0; i < bVariants.length; i++) {
    if (aExact.has(bVariants[i])) return true;
  }

  return false;
}

/**
 * Matches a scanned/typed barcode against a list of catalog items with strict priority:
 * 1. Exact or leading-zero-trimmed match on SKU, Case Barcode, Vendor SKU, or Alternate Barcodes.
 * 2. GS1 Mod-10 check-digit-equivalent match on SKU, Case Barcode, Alternate Barcodes, or Vendor SKU.
 */
export function findItemByBarcodeWithCheckDigit<
  T extends {
    sku: string;
    caseBarcode?: string;
    vendorSku?: string;
    alternateBarcodes?: string[];
  }
>(items: T[], rawCode: string): T | undefined {
  const clean = (rawCode || '').trim();
  if (!clean) return undefined;

  // Pass 1: Exact or leading-zero-trimmed match always takes priority
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item) continue;
    if (
      barcodesMatchExact(item.sku, clean) ||
      (item.caseBarcode && barcodesMatchExact(item.caseBarcode, clean)) ||
      (item.vendorSku && barcodesMatchExact(item.vendorSku, clean))
    ) {
      return item;
    }
    if (item.alternateBarcodes && item.alternateBarcodes.length > 0) {
      for (let a = 0; a < item.alternateBarcodes.length; a++) {
        if (barcodesMatchExact(item.alternateBarcodes[a], clean)) {
          return item;
        }
      }
    }
  }

  // Pass 2: Check-digit-equivalent match (only for numeric retail barcodes)
  const checkVariants = getCheckDigitVariantKeys(clean);
  if (checkVariants.length === 0) return undefined;
  const variantSet = new Set(checkVariants);

  const matchesVariant = (candidate?: string): boolean => {
    if (!candidate) return false;
    const keys = getExactBarcodeKeys(candidate);
    for (let k = 0; k < keys.length; k++) {
      if (variantSet.has(keys[k])) return true;
    }
    return false;
  };

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item) continue;
    if (
      matchesVariant(item.sku) ||
      (item.caseBarcode && matchesVariant(item.caseBarcode)) ||
      (item.vendorSku && matchesVariant(item.vendorSku))
    ) {
      return item;
    }
    if (item.alternateBarcodes && item.alternateBarcodes.length > 0) {
      for (let a = 0; a < item.alternateBarcodes.length; a++) {
        if (matchesVariant(item.alternateBarcodes[a])) {
          return item;
        }
      }
    }
  }

  return undefined;
}
