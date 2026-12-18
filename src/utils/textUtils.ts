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
