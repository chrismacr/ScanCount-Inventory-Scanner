export const DEFAULT_LOGO_URL = '/icon.svg';
export const DEFAULT_COMPANY_NAME = 'ScanCount';
const COMPANY_LOGO_STORAGE_KEY = 'scancount_company_logo_v1';
const COMPANY_NAME_STORAGE_KEY = 'scancount_company_name_v1';
const COMPANY_ADDRESS_STORAGE_KEY = 'scancount_company_address_v1';
const COUNTER_NAME_STORAGE_KEY = 'scancount_counter_name_v1';

export function getCompanyLogo(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = localStorage.getItem(COMPANY_LOGO_STORAGE_KEY);
    return stored && stored.trim().length > 0 ? stored : null;
  } catch {
    return null;
  }
}

export function getEffectiveLogoUrl(customLogo?: string | null): string {
  const logo = customLogo !== undefined ? customLogo : getCompanyLogo();
  return logo && logo.trim().length > 0 ? logo : DEFAULT_LOGO_URL;
}

export function saveCompanyLogo(dataUrl: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!dataUrl || !dataUrl.trim()) {
      localStorage.removeItem(COMPANY_LOGO_STORAGE_KEY);
    } else {
      localStorage.setItem(COMPANY_LOGO_STORAGE_KEY, dataUrl);
    }
  } catch (err) {
    console.error('Failed to save company logo to localStorage:', err);
    throw new Error('Image is too large for browser storage. Please choose a smaller logo image.');
  }
}

export function resetCompanyLogo(): void {
  saveCompanyLogo(null);
}

export function getCompanyName(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = localStorage.getItem(COMPANY_NAME_STORAGE_KEY);
    return stored && stored.trim().length > 0 ? stored.trim() : null;
  } catch {
    return null;
  }
}

export function getEffectiveCompanyName(customName?: string | null): string {
  const name = customName !== undefined ? customName : getCompanyName();
  return name && name.trim().length > 0 ? name.trim() : DEFAULT_COMPANY_NAME;
}

export function getEffectiveBrandPrefix(customName?: string | null): string {
  const effective = getEffectiveCompanyName(customName);
  const sanitized = effective.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  return sanitized || DEFAULT_COMPANY_NAME;
}

export function saveCompanyName(name: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const trimmed = name ? name.trim() : '';
    if (!trimmed) {
      localStorage.removeItem(COMPANY_NAME_STORAGE_KEY);
    } else {
      localStorage.setItem(COMPANY_NAME_STORAGE_KEY, trimmed);
    }
  } catch (err) {
    console.error('Failed to save company name to localStorage:', err);
  }
}

export function resetCompanyName(): void {
  saveCompanyName(null);
}

export function getCompanyAddress(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = localStorage.getItem(COMPANY_ADDRESS_STORAGE_KEY);
    return stored && stored.trim().length > 0 ? stored.trim() : null;
  } catch {
    return null;
  }
}

export function saveCompanyAddress(address: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const trimmed = address ? address.trim() : '';
    if (!trimmed) {
      localStorage.removeItem(COMPANY_ADDRESS_STORAGE_KEY);
    } else {
      localStorage.setItem(COMPANY_ADDRESS_STORAGE_KEY, trimmed);
    }
  } catch (err) {
    console.error('Failed to save company address to localStorage:', err);
  }
}

export function resetCompanyAddress(): void {
  saveCompanyAddress(null);
}

export function getCounterName(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = localStorage.getItem(COUNTER_NAME_STORAGE_KEY);
    return stored && stored.trim().length > 0 ? stored.trim() : null;
  } catch {
    return null;
  }
}

export function saveCounterName(name: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const trimmed = name ? name.trim() : '';
    if (!trimmed) {
      localStorage.removeItem(COUNTER_NAME_STORAGE_KEY);
    } else {
      localStorage.setItem(COUNTER_NAME_STORAGE_KEY, trimmed);
    }
  } catch (err) {
    console.error('Failed to save counter name to localStorage:', err);
  }
}

export function resetCounterName(): void {
  saveCounterName(null);
}

const SHORT_MONTHS_LOWER = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];

/**
 * Formats a Date or ISO date string into `oct_13_2026` style (lowercase 3-letter month, day, 4-digit year).
 */
export function formatExportDateSlug(dateInput?: Date | string): string {
  const parsed = dateInput ? new Date(dateInput) : new Date();
  const validDate = isNaN(parsed.getTime()) ? new Date() : parsed;
  const month = SHORT_MONTHS_LOWER[validDate.getMonth()];
  const day = validDate.getDate();
  const year = validDate.getFullYear();
  return `${month}_${day}_${year}`;
}

/**
 * Builds the default exported counts filename in the format `counter_name_date`
 * where date is in the format `oct_13_2026`.
 */
export function buildExportedCountsFileName(
  customCounterName?: string | null,
  dateInput?: Date | string
): string {
  const rawCounter =
    (customCounterName !== undefined && customCounterName !== null
      ? customCounterName.trim()
      : '') ||
    getCounterName() ||
    'counter';
  const safeCounter =
    rawCounter
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '') || 'counter';
  return `${safeCounter}_${formatExportDateSlug(dateInput)}`;
}

/**
 * Processes an uploaded image file (PNG, JPG, WebP, SVG) and returns a compact Data URL
 * suitable for instant offline persistence in localStorage.
 */
export function processLogoFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Please select a valid image file (PNG, JPG, SVG, or WebP).'));
      return;
    }

    // Limit raw file size to 8MB before processing
    if (file.size > 8 * 1024 * 1024) {
      reject(new Error('Image file must be under 8 MB.'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));

    reader.onload = () => {
      const result = reader.result as string;
      if (!result) {
        reject(new Error('Empty image data.'));
        return;
      }

      // If it's an SVG and reasonably sized, keep vector quality directly
      if (file.type === 'image/svg+xml' && result.length < 300_000) {
        resolve(result);
        return;
      }

      // Scale raster images onto a 256x256 bounding box while preserving aspect ratio and transparency
      const img = new Image();
      img.onload = () => {
        try {
          const maxDim = 256;
          let width = img.naturalWidth || 256;
          let height = img.naturalHeight || 256;

          if (width > maxDim || height > maxDim) {
            if (width >= height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }

          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, width);
          canvas.height = Math.max(1, height);
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(result);
            return;
          }
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

          const optimizedDataUrl = canvas.toDataURL('image/png');
          resolve(optimizedDataUrl);
        } catch {
          resolve(result);
        }
      };
      img.onerror = () => reject(new Error('Selected file could not be decoded as an image.'));
      img.src = result;
    };

    reader.readAsDataURL(file);
  });
}
