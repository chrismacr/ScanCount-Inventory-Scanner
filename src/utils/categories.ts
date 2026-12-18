import { InventoryItem } from '../types/inventory';

export const DEFAULT_PRODUCT_CATEGORIES = [
  'General',
  'Electronics',
  'Hardware',
  'Tools & Equipment',
  'Office Supplies',
  'Apparel & Accessories',
  'Grocery & Food',
  'Beverages',
  'Health & Beauty',
  'Home & Kitchen',
  'Automotive',
  'Industrial & Scientific',
  'Packaging & Shipping',
  'Raw Materials',
  'Sporting Goods',
  'Toys & Games',
  'Pet Supplies',
  'Uncategorized',
];

const CUSTOM_CATEGORIES_STORAGE_KEY = 'scancount_custom_categories_v1';
const REMOVED_CATEGORIES_STORAGE_KEY = 'scancount_removed_categories_v1';
const CATEGORY_FRIENDLY_NAMES_STORAGE_KEY = 'scancount_category_friendly_names_v1';

export function loadCategoryFriendlyNames(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(CATEGORY_FRIENDLY_NAMES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const cleanMap: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof k === 'string' && typeof v === 'string' && k.trim() && v.trim()) {
          cleanMap[k.trim().toLowerCase()] = v.trim();
        }
      }
      return cleanMap;
    }
    return {};
  } catch {
    return {};
  }
}

export function getCategoryFriendlyName(
  category?: string,
  friendlyMap?: Record<string, string>
): string | undefined {
  if (!category || !category.trim()) return undefined;
  const map = friendlyMap || loadCategoryFriendlyNames();
  return map[category.trim().toLowerCase()];
}

export function setCategoryFriendlyName(
  category: string,
  friendlyName?: string
): Record<string, string> {
  const cleanCat = (category || '').trim().toLowerCase();
  if (!cleanCat || typeof window === 'undefined') return loadCategoryFriendlyNames();
  try {
    const existing = loadCategoryFriendlyNames();
    const cleanFriendly = (friendlyName || '').trim();
    if (cleanFriendly) {
      existing[cleanCat] = cleanFriendly;
    } else {
      delete existing[cleanCat];
    }
    localStorage.setItem(CATEGORY_FRIENDLY_NAMES_STORAGE_KEY, JSON.stringify(existing));
    window.dispatchEvent(new CustomEvent('scancount_categories_updated'));
    return existing;
  } catch {
    return loadCategoryFriendlyNames();
  }
}

/**
 * Formats a category for display, returning its user-defined friendly name if configured,
 * or the raw category name otherwise.
 */
export function formatCategoryDisplay(
  category?: string,
  friendlyMap?: Record<string, string>
): string {
  const raw = (category || '').trim();
  if (!raw) return 'Uncategorized';
  const friendly = getCategoryFriendlyName(raw, friendlyMap);
  return friendly || raw;
}

export function loadRemovedCategories(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(REMOVED_CATEGORIES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((c) => typeof c === 'string' && c.trim().length > 0);
    }
    return [];
  } catch {
    return [];
  }
}

export function loadSavedCustomCategories(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CUSTOM_CATEGORIES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((c) => typeof c === 'string' && c.trim().length > 0);
    }
    return [];
  } catch {
    return [];
  }
}

export function saveCustomCategory(category: string, friendlyName?: string): string[] {
  const clean = category.trim();
  if (!clean || typeof window === 'undefined') return loadSavedCustomCategories();
  try {
    // If this category was previously removed, un-remove it
    const removed = loadRemovedCategories();
    const filteredRemoved = removed.filter((c) => c.toLowerCase() !== clean.toLowerCase());
    if (filteredRemoved.length !== removed.length) {
      localStorage.setItem(REMOVED_CATEGORIES_STORAGE_KEY, JSON.stringify(filteredRemoved));
    }

    if (friendlyName !== undefined && friendlyName.trim()) {
      setCategoryFriendlyName(clean, friendlyName.trim());
    }

    const existing = loadSavedCustomCategories();
    const lowerSet = new Set(existing.map((c) => c.toLowerCase()));
    if (!lowerSet.has(clean.toLowerCase())) {
      const updated = [...existing, clean].sort((a, b) => a.localeCompare(b));
      localStorage.setItem(CUSTOM_CATEGORIES_STORAGE_KEY, JSON.stringify(updated));
      return updated;
    }
    return existing;
  } catch {
    return [];
  }
}

export function removeSavedCategory(category: string): void {
  const clean = category.trim();
  if (!clean || clean.toLowerCase() === 'uncategorized' || typeof window === 'undefined') return;
  try {
    // Remove from custom categories
    const existingCustom = loadSavedCustomCategories();
    const updatedCustom = existingCustom.filter((c) => c.toLowerCase() !== clean.toLowerCase());
    localStorage.setItem(CUSTOM_CATEGORIES_STORAGE_KEY, JSON.stringify(updatedCustom));

    // Remove friendly name if set
    setCategoryFriendlyName(clean, '');

    // Also record in removed categories so default presets stay removed
    const removed = loadRemovedCategories();
    if (!removed.some((c) => c.toLowerCase() === clean.toLowerCase())) {
      const updatedRemoved = [...removed, clean];
      localStorage.setItem(REMOVED_CATEGORIES_STORAGE_KEY, JSON.stringify(updatedRemoved));
    }
  } catch {
    // Ignore storage errors
  }
}

/**
 * Builds a deduplicated, sorted list of categories combining:
 * 1. Categories currently used by items in the session
 * 2. Custom categories saved by the user
 * 3. Standard default product categories (excluding any removed by the user)
 * 4. Optional active category value (so it is always represented in the select)
 */
export function getCombinedCategories(
  items: InventoryItem[],
  currentCategory?: string
): {
  catalogCategories: string[];
  standardCategories: string[];
  allCategories: string[];
} {
  const seen = new Set<string>();
  const removedSet = new Set(loadRemovedCategories().map((c) => c.toLowerCase()));
  const catalogCategories: string[] = [];

  // 1. Extract from current catalog items
  items.forEach((item) => {
    const cat = item.category?.trim();
    if (cat && !seen.has(cat.toLowerCase()) && !removedSet.has(cat.toLowerCase())) {
      seen.add(cat.toLowerCase());
      catalogCategories.push(cat);
    }
  });

  // 2. Include saved custom categories in catalog group
  const savedCustom = loadSavedCustomCategories();
  savedCustom.forEach((cat) => {
    const clean = cat.trim();
    if (clean && !seen.has(clean.toLowerCase()) && !removedSet.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      catalogCategories.push(clean);
    }
  });

  // 3. Ensure currentCategory (if non-empty) is included
  if (currentCategory && currentCategory.trim()) {
    const cleanCurrent = currentCategory.trim();
    if (!seen.has(cleanCurrent.toLowerCase())) {
      seen.add(cleanCurrent.toLowerCase());
      catalogCategories.push(cleanCurrent);
    }
  }

  catalogCategories.sort((a, b) => a.localeCompare(b));

  // 4. Add standard default categories not already in catalogCategories and not removed
  const standardCategories: string[] = [];
  DEFAULT_PRODUCT_CATEGORIES.forEach((preset) => {
    if (!seen.has(preset.toLowerCase()) && !removedSet.has(preset.toLowerCase())) {
      seen.add(preset.toLowerCase());
      standardCategories.push(preset);
    }
  });

  const allCategories = [...catalogCategories, ...standardCategories];

  return {
    catalogCategories,
    standardCategories,
    allCategories,
  };
}

const CUSTOM_VENDORS_STORAGE_KEY = 'scancount_custom_vendors_v1';
const MANAGED_VENDORS_STORAGE_KEY = 'scancount_managed_vendors_v1';
const REMOVED_VENDORS_STORAGE_KEY = 'scancount_removed_vendors_v1';

export interface ManagedVendor {
  name: string;
  id?: string;
}

function normalizeVendorIdKey(val?: string): string {
  const clean = (val || '').trim().toLowerCase();
  if (!clean) return '';
  // Normalize leading zeros on numeric or alphanumeric IDs so "00105" matches "105"
  return clean.replace(/^0+(?=\d)/, '');
}

export function valuesMatchVendorId(candidate?: string, vendorId?: string): boolean {
  const c = (candidate || '').trim();
  const v = (vendorId || '').trim();
  if (!c || !v) return false;
  if (c.toLowerCase() === v.toLowerCase()) return true;
  const cNorm = normalizeVendorIdKey(c);
  const vNorm = normalizeVendorIdKey(v);
  return Boolean(cNorm && vNorm && cNorm === vNorm);
}

export function loadRemovedVendors(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(REMOVED_VENDORS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((v) => typeof v === 'string' && v.trim().length > 0);
    }
    return [];
  } catch {
    return [];
  }
}

function saveRemovedVendors(list: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(REMOVED_VENDORS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage errors
  }
}

export function loadSavedCustomVendors(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CUSTOM_VENDORS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((v) => typeof v === 'string' && v.trim().length > 0);
    }
    return [];
  } catch {
    return [];
  }
}

/**
 * Loads structured vendors (`{ name, id? }`) from localStorage, seamlessly
 * merging any legacy string entries from `scancount_custom_vendors_v1` while
 * hiding any raw string that matches a configured vendor's `id`.
 */
export function loadManagedVendors(): ManagedVendor[] {
  if (typeof window === 'undefined') return [];
  const removedLower = new Set(loadRemovedVendors().map((v) => v.trim().toLowerCase()));
  const managed: ManagedVendor[] = [];
  const seenNames = new Set<string>();

  try {
    const raw = localStorage.getItem(MANAGED_VENDORS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          if (entry && typeof entry === 'object' && typeof entry.name === 'string') {
            const cleanName = entry.name.trim();
            const cleanId =
              typeof entry.id === 'string' && entry.id.trim().length > 0
                ? entry.id.trim()
                : undefined;
            if (
              cleanName &&
              !removedLower.has(cleanName.toLowerCase()) &&
              !seenNames.has(cleanName.toLowerCase())
            ) {
              seenNames.add(cleanName.toLowerCase());
              managed.push(cleanId ? { name: cleanName, id: cleanId } : { name: cleanName });
            }
          } else if (typeof entry === 'string' && entry.trim().length > 0) {
            const cleanName = entry.trim();
            if (
              !removedLower.has(cleanName.toLowerCase()) &&
              !seenNames.has(cleanName.toLowerCase())
            ) {
              seenNames.add(cleanName.toLowerCase());
              managed.push({ name: cleanName });
            }
          }
        }
      }
    }
  } catch {
    // Ignore parse errors
  }

  // Merge legacy custom vendor strings unless they match a removed vendor or an existing vendor's ID
  const legacyStrings = loadSavedCustomVendors();
  for (const rawLegacy of legacyStrings) {
    const clean = rawLegacy.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (removedLower.has(lower) || seenNames.has(lower)) continue;
    const matchesExistingId = managed.some((m) => m.id && valuesMatchVendorId(clean, m.id));
    if (matchesExistingId) continue;
    seenNames.add(lower);
    managed.push({ name: clean });
  }

  managed.sort((a, b) => a.name.localeCompare(b.name));
  return managed;
}

function persistManagedVendorsList(list: ManagedVendor[]): ManagedVendor[] {
  const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
  if (typeof window === 'undefined') return sorted;
  try {
    localStorage.setItem(MANAGED_VENDORS_STORAGE_KEY, JSON.stringify(sorted));
    // Keep legacy string list synced with vendor display names only (never IDs)
    localStorage.setItem(
      CUSTOM_VENDORS_STORAGE_KEY,
      JSON.stringify(sorted.map((v) => v.name))
    );
    window.dispatchEvent(new CustomEvent('scancount_vendors_updated'));
  } catch {
    // Ignore storage errors
  }
  return sorted;
}

/**
 * Adds or updates a vendor with a display `name` and an optional `.DBF` matching `id`.
 * When `previousName` is supplied, updates that vendor entry in place.
 */
export function saveManagedVendor(
  name: string,
  id?: string,
  previousName?: string
): ManagedVendor[] {
  const cleanName = name.trim();
  const cleanId = id && id.trim().length > 0 ? id.trim() : undefined;
  const cleanPrev = previousName?.trim();
  if (!cleanName || typeof window === 'undefined') return loadManagedVendors();

  // Un-remove the new name (and new id) if previously removed
  const removed = loadRemovedVendors().filter((r) => {
    const rl = r.trim().toLowerCase();
    if (rl === cleanName.toLowerCase()) return false;
    if (cleanId && valuesMatchVendorId(r, cleanId)) return false;
    return true;
  });

  // If renaming from previousName or assigning an ID that used to be a standalone vendor string, mark old raw ID/name removed so it doesn't resurrect from catalog items before save completes
  if (cleanPrev && cleanPrev.toLowerCase() !== cleanName.toLowerCase()) {
    if (!removed.some((r) => r.trim().toLowerCase() === cleanPrev.toLowerCase())) {
      removed.push(cleanPrev);
    }
  }
  saveRemovedVendors(removed);

  const current = loadManagedVendors();
  const filtered = current.filter((v) => {
    const vNameLower = v.name.toLowerCase();
    if (vNameLower === cleanName.toLowerCase()) return false;
    if (cleanPrev && vNameLower === cleanPrev.toLowerCase()) return false;
    // Also absorb any entry whose name was the raw vendor ID now being assigned
    if (cleanId && valuesMatchVendorId(v.name, cleanId)) return false;
    // Or whose id is the same cleanId
    if (cleanId && v.id && valuesMatchVendorId(v.id, cleanId)) return false;
    return true;
  });

  // If not editing and an existing entry already had an ID and we're just ensuring the vendor name exists (e.g. from saveCustomVendor), preserve its existing ID if cleanId wasn't passed
  const existingMatch = current.find(
    (v) =>
      v.name.toLowerCase() === cleanName.toLowerCase() ||
      (cleanPrev && v.name.toLowerCase() === cleanPrev.toLowerCase())
  );
  const resolvedId =
    id !== undefined ? cleanId : existingMatch?.id;

  const nextEntry: ManagedVendor = resolvedId
    ? { name: cleanName, id: resolvedId }
    : { name: cleanName };

  return persistManagedVendorsList([...filtered, nextEntry]);
}

export function saveCustomVendor(vendor: string): string[] {
  const clean = vendor.trim();
  if (!clean || typeof window === 'undefined') {
    return loadManagedVendors().map((v) => v.name);
  }
  // If `clean` matches an existing vendor's ID, do not add the raw ID as a separate vendor name!
  const existing = loadManagedVendors();
  const matchedById = existing.find((v) => v.id && valuesMatchVendorId(clean, v.id));
  if (matchedById) {
    return existing.map((v) => v.name);
  }
  return saveManagedVendor(clean).map((v) => v.name);
}

export function removeSavedVendor(vendorName: string): ManagedVendor[] {
  const clean = vendorName.trim();
  if (!clean || typeof window === 'undefined') return loadManagedVendors();

  const current = loadManagedVendors();
  const target = current.find((v) => v.name.toLowerCase() === clean.toLowerCase());

  const removed = loadRemovedVendors();
  if (!removed.some((r) => r.trim().toLowerCase() === clean.toLowerCase())) {
    removed.push(clean);
  }
  if (target?.id && !removed.some((r) => valuesMatchVendorId(r, target.id))) {
    removed.push(target.id);
  }
  saveRemovedVendors(removed);

  const remaining = current.filter((v) => v.name.toLowerCase() !== clean.toLowerCase());
  return persistManagedVendorsList(remaining);
}

/**
 * Resolves a raw vendor name or `.DBF` vendor ID to the human-readable Vendor `name`.
 * - If `rawVendorOrId` matches a configured vendor's `id`, returns that vendor's `name` (hiding the `id`).
 * - If `rawVendorOrId` matches a configured vendor's `name` (case-insensitively), returns the canonical `name`.
 * - Otherwise returns the trimmed string (or `undefined` if empty or removed).
 */
export function resolveVendorDisplayName(
  rawVendorOrId?: string,
  managedList?: ManagedVendor[]
): string | undefined {
  if (!rawVendorOrId) return undefined;
  const clean = rawVendorOrId.trim();
  if (!clean) return undefined;

  const managed = managedList || loadManagedVendors();

  // 1. Check if `clean` matches any vendor's optional `id`
  for (const v of managed) {
    if (v.id && valuesMatchVendorId(clean, v.id)) {
      return v.name;
    }
  }

  // 2. Check if `clean` matches any vendor's `name`
  const lower = clean.toLowerCase();
  for (const v of managed) {
    if (v.name.toLowerCase() === lower) {
      return v.name;
    }
  }

  return clean;
}

/**
 * Returns true if `rawVal` is a configured vendor's `id` (and not its display `name`),
 * meaning the raw ID should be hidden from filters and options in favor of the vendor's `name`.
 */
export function isMatchedVendorId(
  rawVal?: string,
  managedList?: ManagedVendor[]
): boolean {
  if (!rawVal || !rawVal.trim()) return false;
  const clean = rawVal.trim();
  const managed = managedList || loadManagedVendors();
  return managed.some(
    (v) =>
      Boolean(v.id) &&
      valuesMatchVendorId(clean, v.id) &&
      v.name.trim().toLowerCase() !== clean.toLowerCase()
  );
}

/**
 * Returns true if `candidateVendorOrId` (from a `.DBF` sale record, PO line, or product)
 * matches `targetVendorNameOrId` either by resolved display name or by vendor `id`.
 */
export function matchesVendorNameOrId(
  candidateVendorOrId: string | undefined,
  targetVendorNameOrId: string | undefined,
  managedList?: ManagedVendor[]
): boolean {
  const cClean = (candidateVendorOrId || '').trim();
  const tClean = (targetVendorNameOrId || '').trim();
  if (!cClean || !tClean) return cClean.toLowerCase() === tClean.toLowerCase();

  const managed = managedList || loadManagedVendors();
  const cResolved = resolveVendorDisplayName(cClean, managed) || cClean;
  const tResolved = resolveVendorDisplayName(tClean, managed) || tClean;
  return cResolved.toLowerCase() === tResolved.toLowerCase();
}

/**
 * Builds the full list of managed vendors (`{ name, id? }`) combining saved vendors
 * and vendors present on catalog items (after resolving any matched vendor IDs to their display names).
 */
export function getCombinedManagedVendors(items: InventoryItem[]): ManagedVendor[] {
  const managed = loadManagedVendors();
  const removedLower = new Set(loadRemovedVendors().map((v) => v.trim().toLowerCase()));
  const byLowerName = new Map<string, ManagedVendor>();

  for (const v of managed) {
    byLowerName.set(v.name.toLowerCase(), v);
  }

  for (const item of items) {
    const raw = item.vendor?.trim();
    if (!raw) continue;
    // Resolve any matched vendor ID to its vendor display name so the raw ID never appears as a separate vendor
    const resolved = resolveVendorDisplayName(raw, managed);
    if (!resolved) continue;
    const lower = resolved.toLowerCase();
    if (removedLower.has(lower)) continue;
    if (!byLowerName.has(lower)) {
      byLowerName.set(lower, { name: resolved });
    }
  }

  return Array.from(byLowerName.values()).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Builds a deduplicated, sorted list of vendor display names combining:
 * 1. Vendors currently used by items in the session (with any matched vendor IDs resolved to vendor names)
 * 2. Managed vendors saved by the user
 * 3. Optional active vendor value (resolved to vendor name so matched IDs are hidden)
 */
export function getCombinedVendors(
  items: InventoryItem[],
  currentVendor?: string
): string[] {
  const managed = loadManagedVendors();
  const combinedManaged = getCombinedManagedVendors(items);
  const seen = new Set<string>();
  const vendors: string[] = [];

  for (const v of combinedManaged) {
    const lower = v.name.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      vendors.push(v.name);
    }
  }

  if (currentVendor && currentVendor.trim()) {
    const resolvedCurrent =
      resolveVendorDisplayName(currentVendor.trim(), managed) || currentVendor.trim();
    if (!seen.has(resolvedCurrent.toLowerCase())) {
      seen.add(resolvedCurrent.toLowerCase());
      vendors.push(resolvedCurrent);
    }
  }

  vendors.sort((a, b) => a.localeCompare(b));
  return vendors;
}

// ============================================================================
// ITEM TYPE MANAGEMENT (DEFAULT + CUSTOM ITEM TYPES)
// ============================================================================

export const DEFAULT_ITEM_TYPES = [
  'Beer',
  'Liquor',
  'Wine',
  'RTD & Seltzers',
  'Soft Drinks & Mixers',
  'Water & Energy',
  'Snacks & Food',
  'Tobacco & Vapes',
  'Ice & Supplies',
  'Merchandise',
  'General',
];

const CUSTOM_ITEM_TYPES_STORAGE_KEY = 'scancount_custom_item_types_v1';
const REMOVED_ITEM_TYPES_STORAGE_KEY = 'scancount_removed_item_types_v1';

// In-memory authoritative caches so item type additions/deletions always work
// immediately even when localStorage is full (5MB quota reached by large catalogs).
let memoryRemovedItemTypes: string[] | null = null;
let memoryCustomItemTypes: string[] | null = null;

/**
 * Writes a small settings JSON payload to localStorage. If localStorage throws
 * QuotaExceededError (because large IndexedDB-backed catalog/sales mirrors filled
 * the 5MB quota), frees space from those redundant mirrors and retries.
 */
function safeSetSettingsLocalStorage(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, value);
    return;
  } catch {
    // QuotaExceededError: free redundant IndexedDB-backed mirrors so small settings always persist
    try {
      localStorage.removeItem('scancount_microbiz_sales_v1');
      localStorage.setItem(key, value);
      return;
    } catch {
      try {
        localStorage.removeItem('scancount_local_catalog_v1');
        localStorage.setItem(key, value);
      } catch {
        // In-memory cache still holds the authoritative value for the session
      }
    }
  }
}

export function loadRemovedItemTypes(): string[] {
  if (memoryRemovedItemTypes !== null) {
    return [...memoryRemovedItemTypes];
  }
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(REMOVED_ITEM_TYPES_STORAGE_KEY);
    if (!raw) {
      memoryRemovedItemTypes = [];
      return [];
    }
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      memoryRemovedItemTypes = parsed
        .filter((t) => typeof t === 'string' && t.trim().length > 0)
        .map((t) => t.trim());
      return [...memoryRemovedItemTypes];
    }
    memoryRemovedItemTypes = [];
    return [];
  } catch {
    memoryRemovedItemTypes = [];
    return [];
  }
}

export function loadSavedCustomItemTypes(): string[] {
  if (memoryCustomItemTypes !== null) {
    return [...memoryCustomItemTypes];
  }
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CUSTOM_ITEM_TYPES_STORAGE_KEY);
    if (!raw) {
      memoryCustomItemTypes = [];
      return [];
    }
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      memoryCustomItemTypes = parsed
        .filter((t) => typeof t === 'string' && t.trim().length > 0)
        .map((t) => t.trim());
      return [...memoryCustomItemTypes];
    }
    memoryCustomItemTypes = [];
    return [];
  } catch {
    memoryCustomItemTypes = [];
    return [];
  }
}

export function saveCustomItemType(itemType: string): string[] {
  const clean = itemType.trim();
  if (!clean) return loadSavedCustomItemTypes();

  const removed = loadRemovedItemTypes();
  const filteredRemoved = removed.filter((t) => t.toLowerCase() !== clean.toLowerCase());
  memoryRemovedItemTypes = filteredRemoved;
  if (filteredRemoved.length !== removed.length) {
    safeSetSettingsLocalStorage(REMOVED_ITEM_TYPES_STORAGE_KEY, JSON.stringify(filteredRemoved));
  }

  const existing = loadSavedCustomItemTypes();
  const lowerSet = new Set(existing.map((t) => t.toLowerCase()));
  let finalCustom = existing;
  if (!lowerSet.has(clean.toLowerCase())) {
    finalCustom = [...existing, clean].sort((a, b) => a.localeCompare(b));
    memoryCustomItemTypes = finalCustom;
    safeSetSettingsLocalStorage(CUSTOM_ITEM_TYPES_STORAGE_KEY, JSON.stringify(finalCustom));
  } else {
    memoryCustomItemTypes = existing;
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('scancount_item_types_updated'));
  }
  return [...finalCustom];
}

export function removeSavedItemType(itemType: string): void {
  const clean = itemType.trim();
  if (!clean) return;

  const existingCustom = loadSavedCustomItemTypes();
  const updatedCustom = existingCustom.filter((t) => t.toLowerCase() !== clean.toLowerCase());
  memoryCustomItemTypes = updatedCustom;
  safeSetSettingsLocalStorage(CUSTOM_ITEM_TYPES_STORAGE_KEY, JSON.stringify(updatedCustom));

  const removed = loadRemovedItemTypes();
  const removedLower = new Set(removed.map((t) => t.toLowerCase()));
  if (!removedLower.has(clean.toLowerCase())) {
    const updatedRemoved = [...removed, clean];
    memoryRemovedItemTypes = updatedRemoved;
    safeSetSettingsLocalStorage(REMOVED_ITEM_TYPES_STORAGE_KEY, JSON.stringify(updatedRemoved));
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('scancount_item_types_updated'));
  }
}

export function formatItemTypeDisplay(itemType?: string): string {
  const raw = (itemType || '').trim();
  return raw || 'Unassigned';
}

/**
 * Builds a deduplicated, sorted list of all available Item Types combining:
 * 1. Item types currently used by items in the session/catalog
 * 2. Custom item types saved by the user
 * 3. Built-in default item types (minus any removed by the user)
 * 4. Optional active itemType value
 */
export function getCombinedItemTypes(
  items: InventoryItem[],
  currentItemType?: string
): {
  all: string[];
  catalogTypes: string[];
  customTypes: string[];
  standardTypes: string[];
} {
  const removedLower = new Set(loadRemovedItemTypes().map((t) => t.trim().toLowerCase()));
  const catalogSet = new Set<string>();
  const catalogLower = new Set<string>();

  for (const item of items) {
    const raw = item.itemType?.trim();
    if (raw && !removedLower.has(raw.toLowerCase())) {
      if (!catalogLower.has(raw.toLowerCase())) {
        catalogLower.add(raw.toLowerCase());
        catalogSet.add(raw);
      }
    }
  }

  const savedCustom = loadSavedCustomItemTypes();
  const customTypes: string[] = [];
  for (const custom of savedCustom) {
    const clean = custom.trim();
    if (!clean || removedLower.has(clean.toLowerCase())) continue;
    customTypes.push(clean);
    if (!catalogLower.has(clean.toLowerCase())) {
      catalogLower.add(clean.toLowerCase());
      catalogSet.add(clean);
    }
  }

  if (currentItemType && currentItemType.trim()) {
    const cleanCurrent = currentItemType.trim();
    if (!removedLower.has(cleanCurrent.toLowerCase()) && !catalogLower.has(cleanCurrent.toLowerCase())) {
      catalogLower.add(cleanCurrent.toLowerCase());
      catalogSet.add(cleanCurrent);
    }
  }

  const catalogTypes = Array.from(catalogSet).sort((a, b) => a.localeCompare(b));

  const standardTypes = DEFAULT_ITEM_TYPES.filter(
    (def) =>
      !catalogLower.has(def.toLowerCase()) && !removedLower.has(def.toLowerCase())
  );

  const all = [...catalogTypes, ...standardTypes];

  return {
    all,
    catalogTypes,
    customTypes,
    standardTypes,
  };
}



