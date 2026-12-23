/**
 * Utility functions for text formatting and display in ScanCount
 */

const MINOR_WORDS = new Set([
  'a',
  'an',
  'and',
  'as',
  'at',
  'but',
  'by',
  'for',
  'in',
  'nor',
  'of',
  'on',
  'or',
  'so',
  'the',
  'to',
  'up',
  'yet',
  'with',
]);

/**
 * Formats a string to Title Case for UI display purposes without mutating raw underlying data.
 * Handles hyphens (e.g. Coca-Cola, Heavy-Duty), brackets, slashes, and numbers.
 * 
 * Example:
 * "WIRELESS BARCODE SCANNER WITH USB-C" -> "Wireless Barcode Scanner with Usb-C"
 * "coca-cola 12oz can (pack of 12)" -> "Coca-Cola 12oz Can (Pack of 12)"
 */
export function toTitleCase(str?: string | null): string {
  if (!str) return '';
  const trimmed = str.trim();
  if (!trimmed) return '';

  return trimmed
    .split(/\s+/)
    .map((word, index) => {
      if (!word) return '';

      // Split word by common delimiters like hyphens, slashes, brackets, colons, commas
      return word
        .split(/([-\/\(\)\[\]:,]+)/)
        .map((part) => {
          if (!part || /^[-\/\(\)\[\]:,]+$/.test(part)) return part;

          const lower = part.toLowerCase();
          // Keep minor words lowercase unless it's the very first word in the string
          if (index > 0 && MINOR_WORDS.has(lower)) {
            return lower;
          }

          return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
        })
        .join('');
    })
    .join(' ');
}

const SEARCH_APOSTROPHE_REGEX = /['’‘ʼ`´]/g;

/**
 * Normalizes text for search matching by lowercasing and stripping apostrophes
 * (straight or curly) so typing "jack daniels" matches "Jack Daniel's",
 * "titos" matches "Tito's", and "jack daniel's" matches "Jack Daniels".
 */
export function normalizeForSearch(str?: string | null): string {
  if (!str) return '';
  return str.toLowerCase().replace(SEARCH_APOSTROPHE_REGEX, '');
}

/**
 * Normalizes a user-entered search query (trimmed, lowercased, apostrophes stripped).
 */
export function normalizeSearchQuery(query?: string | null): string {
  if (!query) return '';
  return normalizeForSearch(query).trim();
}

/**
 * Returns true if `target` contains `normalizedQuery` (expected from `normalizeSearchQuery`),
 * ignoring case and apostrophes.
 */
export function matchesSearch(
  target: string | null | undefined,
  normalizedQuery: string
): boolean {
  if (!target || !normalizedQuery) return false;
  return normalizeForSearch(target).includes(normalizedQuery);
}

