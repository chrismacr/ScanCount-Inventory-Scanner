import { InventoryItem, LocationRecord } from '../types/inventory';
import {
  getCombinedLocations,
  loadLocations,
  parseLocationHierarchy,
  saveLocations,
} from './locations';

export const LOCATIONS_UPDATED_EVENT = 'scancount_locations_updated';
const LOCATIONS_SNAPSHOTS_STORAGE_KEY = 'scancount_product_locations_snapshots_v1';
const MAX_LOCAL_SNAPSHOTS = 5;

export interface ProductLocationAssignmentBackup {
  sku: string;
  vendorSku?: string;
  name?: string;
  location?: string;
  locationCounts?: Record<string, number>;
  floorShelfCapacity?: number;
  backroomCapacity?: number;
}

export interface ProductLocationsBackupPayload {
  type: 'scancount_product_locations_backup';
  version: '1.0';
  exportedAt: string;
  appName: string;
  totalLocations: number;
  totalAssignedProducts: number;
  savedLocations: LocationRecord[];
  productLocations: ProductLocationAssignmentBackup[];
}

export interface ProductLocationsSnapshot {
  id: string;
  createdAt: string;
  label: string;
  totalLocations: number;
  totalAssignedProducts: number;
  payload: ProductLocationsBackupPayload;
}

export interface RestoreProductLocationsResult {
  updatedItems: InventoryItem[];
  restoredLocationsCount: number;
  totalSavedLocations: number;
  matchedProductsCount: number;
  unmatchedBackupProductsCount: number;
  message: string;
}

function sanitizeLocationRecord(raw: any): LocationRecord | null {
  if (!raw || typeof raw.name !== 'string' || !raw.name.trim()) return null;
  const hierarchy = parseLocationHierarchy(
    raw.subLocationName && raw.parentLocationName ? raw.subLocationName : raw.name,
    raw.parentLocationName
  );
  if (!hierarchy.canonicalName) return null;
  return {
    id:
      typeof raw.id === 'string' && raw.id.trim()
        ? raw.id
        : `loc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: hierarchy.canonicalName,
    parentLocationName: hierarchy.parentLocationName,
    subLocationName: hierarchy.subLocationName,
    barcode:
      typeof raw.barcode === 'string' && raw.barcode.trim()
        ? raw.barcode.trim()
        : `LOC-${hierarchy.canonicalName
            .toUpperCase()
            .replace(/[^A-Z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 16) || 'AREA'}`,
    description:
      typeof raw.description === 'string' && raw.description.trim()
        ? raw.description.trim()
        : undefined,
    isSalesFloor: typeof raw.isSalesFloor === 'boolean' ? raw.isSalesFloor : undefined,
    createdAt:
      typeof raw.createdAt === 'string' && raw.createdAt.trim()
        ? raw.createdAt
        : new Date().toISOString(),
  };
}

function sanitizeLocationCounts(raw: any): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const clean: Record<string, number> = {};
  let hasAny = false;
  for (const [k, v] of Object.entries(raw)) {
    const cleanKey = k.trim();
    const num = Number(v);
    if (cleanKey && Number.isFinite(num) && num >= 0) {
      clean[cleanKey] = num;
      hasAny = true;
    }
  }
  return hasAny ? clean : undefined;
}

/**
 * Merges incoming LocationRecord[] into existing saved locations by canonical lowercase name.
 */
export function mergeLocationRecords(
  existing: LocationRecord[],
  incoming: LocationRecord[]
): LocationRecord[] {
  const byName = new Map<string, LocationRecord>();
  for (const loc of existing) {
    const clean = sanitizeLocationRecord(loc);
    if (clean) {
      byName.set(clean.name.trim().toLowerCase(), clean);
    }
  }
  for (const loc of incoming) {
    const clean = sanitizeLocationRecord(loc);
    if (!clean) continue;
    const key = clean.name.trim().toLowerCase();
    const prev = byName.get(key);
    if (prev) {
      byName.set(key, {
        ...prev,
        barcode: clean.barcode || prev.barcode,
        description: clean.description ?? prev.description,
        isSalesFloor: clean.isSalesFloor ?? prev.isSalesFloor,
        parentLocationName: clean.parentLocationName ?? prev.parentLocationName,
        subLocationName: clean.subLocationName ?? prev.subLocationName,
      });
    } else {
      byName.set(key, clean);
    }
  }
  return Array.from(byName.values());
}

/**
 * Builds a portable JSON payload containing all saved Locations (4-level hierarchy,
 * scannable barcodes, Sales Floor flags) and all per-SKU product location assignments.
 */
export function buildProductLocationsBackupPayload(
  catalogItems: InventoryItem[]
): ProductLocationsBackupPayload {
  const savedLocations = getCombinedLocations(catalogItems);
  const productLocations: ProductLocationAssignmentBackup[] = [];

  for (const item of catalogItems) {
    if (!item || !item.sku) continue;
    const cleanLoc = item.location?.trim() || undefined;
    const cleanCounts = sanitizeLocationCounts(item.locationCounts);
    const hasFloorCap =
      item.floorShelfCapacity !== undefined &&
      Number.isFinite(item.floorShelfCapacity) &&
      item.floorShelfCapacity > 0;
    const hasBackroomCap =
      item.backroomCapacity !== undefined &&
      Number.isFinite(item.backroomCapacity) &&
      item.backroomCapacity > 0;

    if (!cleanLoc && !cleanCounts && !hasFloorCap && !hasBackroomCap) {
      continue;
    }

    productLocations.push({
      sku: item.sku.trim(),
      vendorSku: item.vendorSku?.trim() || undefined,
      name: item.name?.trim() || undefined,
      location: cleanLoc,
      locationCounts: cleanCounts,
      floorShelfCapacity: hasFloorCap ? item.floorShelfCapacity : undefined,
      backroomCapacity: hasBackroomCap ? item.backroomCapacity : undefined,
    });
  }

  let appName = 'ScanCount';
  if (typeof window !== 'undefined') {
    appName = localStorage.getItem('scancount_company_name_v1')?.trim() || 'ScanCount';
  }

  return {
    type: 'scancount_product_locations_backup',
    version: '1.0',
    exportedAt: new Date().toISOString(),
    appName,
    totalLocations: savedLocations.length,
    totalAssignedProducts: productLocations.length,
    savedLocations,
    productLocations,
  };
}

export function exportProductLocationsBackupJson(catalogItems: InventoryItem[]): string {
  const payload = buildProductLocationsBackupPayload(catalogItems);
  return JSON.stringify(payload, null, 2);
}

/**
 * Parses either a dedicated Product Locations backup JSON OR a full ScanCount
 * database backup JSON (extracting `savedLocations` and per-SKU locations from `products`).
 */
export function parseProductLocationsBackupJson(jsonString: string): {
  savedLocations: LocationRecord[];
  productLocations: ProductLocationAssignmentBackup[];
  exportedAt?: string;
} {
  let data: any;
  try {
    data = JSON.parse(jsonString);
  } catch {
    throw new Error('Invalid JSON file. Please select a valid locations backup (.json).');
  }

  if (!data || typeof data !== 'object') {
    throw new Error('Invalid backup format.');
  }

  const savedLocationsRaw: any[] = Array.isArray(data.savedLocations)
    ? data.savedLocations
    : Array.isArray(data.locations)
    ? data.locations
    : [];

  const savedLocations: LocationRecord[] = savedLocationsRaw
    .map(sanitizeLocationRecord)
    .filter((l): l is LocationRecord => l !== null);

  let productLocations: ProductLocationAssignmentBackup[] = [];

  if (Array.isArray(data.productLocations)) {
    productLocations = data.productLocations
      .filter((entry: any) => entry && typeof entry.sku === 'string' && entry.sku.trim().length > 0)
      .map((entry: any) => ({
        sku: entry.sku.trim(),
        vendorSku: typeof entry.vendorSku === 'string' ? entry.vendorSku.trim() || undefined : undefined,
        name: typeof entry.name === 'string' ? entry.name.trim() || undefined : undefined,
        location: typeof entry.location === 'string' ? entry.location.trim() || undefined : undefined,
        locationCounts: sanitizeLocationCounts(entry.locationCounts),
        floorShelfCapacity:
          typeof entry.floorShelfCapacity === 'number' && entry.floorShelfCapacity > 0
            ? entry.floorShelfCapacity
            : undefined,
        backroomCapacity:
          typeof entry.backroomCapacity === 'number' && entry.backroomCapacity > 0
            ? entry.backroomCapacity
            : undefined,
      }));
  } else if (Array.isArray(data.products)) {
    // Also gracefully support restoring product locations from a full database backup .json
    for (const p of data.products) {
      if (!p || typeof p.sku !== 'string' || !p.sku.trim()) continue;
      const cleanLoc = typeof p.location === 'string' ? p.location.trim() || undefined : undefined;
      const cleanCounts = sanitizeLocationCounts(p.locationCounts);
      const hasFloorCap = typeof p.floorShelfCapacity === 'number' && p.floorShelfCapacity > 0;
      const hasBackroomCap = typeof p.backroomCapacity === 'number' && p.backroomCapacity > 0;
      if (!cleanLoc && !cleanCounts && !hasFloorCap && !hasBackroomCap) continue;
      productLocations.push({
        sku: p.sku.trim(),
        vendorSku: typeof p.vendorSku === 'string' ? p.vendorSku.trim() || undefined : undefined,
        name: typeof p.name === 'string' ? p.name.trim() || undefined : undefined,
        location: cleanLoc,
        locationCounts: cleanCounts,
        floorShelfCapacity: hasFloorCap ? p.floorShelfCapacity : undefined,
        backroomCapacity: hasBackroomCap ? p.backroomCapacity : undefined,
      });
    }
  } else if (savedLocations.length === 0) {
    throw new Error(
      'This file does not contain any product locations or saved locations.'
    );
  }

  return {
    savedLocations,
    productLocations,
    exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : undefined,
  };
}

/**
 * Restores saved Location definitions and applies product location assignments
 * onto the catalog without overwriting prices, costs, or expected quantities.
 */
export function applyProductLocationsRestore(
  catalogItems: InventoryItem[],
  parsed: {
    savedLocations: LocationRecord[];
    productLocations: ProductLocationAssignmentBackup[];
  },
  mode: 'merge' | 'replace' = 'merge'
): RestoreProductLocationsResult {
  const existingLocations = loadLocations();
  const nextSavedLocations =
    mode === 'replace'
      ? parsed.savedLocations
      : mergeLocationRecords(existingLocations, parsed.savedLocations);

  saveLocations(nextSavedLocations);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(LOCATIONS_UPDATED_EVENT));
  }

  // Index backup product location entries by SKU, zero-trimmed SKU, and Vendor SKU
  const bySku = new Map<string, ProductLocationAssignmentBackup>();
  const byZeroTrimmed = new Map<string, ProductLocationAssignmentBackup>();
  const byVendorSku = new Map<string, ProductLocationAssignmentBackup>();

  for (const entry of parsed.productLocations) {
    const skuKey = entry.sku.trim().toLowerCase();
    if (skuKey) {
      bySku.set(skuKey, entry);
      const trimmed = skuKey.replace(/^0+/, '');
      if (trimmed) byZeroTrimmed.set(trimmed, entry);
    }
    const venKey = entry.vendorSku?.trim().toLowerCase();
    if (venKey) {
      byVendorSku.set(venKey, entry);
    }
  }

  const matchedBackupSkus = new Set<string>();
  let matchedProductsCount = 0;

  const findBackupEntry = (item: InventoryItem): ProductLocationAssignmentBackup | undefined => {
    const skuKey = item.sku.trim().toLowerCase();
    if (skuKey) {
      const exact = bySku.get(skuKey);
      if (exact) return exact;
      const trimmed = skuKey.replace(/^0+/, '');
      if (trimmed) {
        const fuzzy = byZeroTrimmed.get(trimmed);
        if (fuzzy) return fuzzy;
      }
    }
    if (item.alternateBarcodes) {
      for (const alt of item.alternateBarcodes) {
        const altKey = alt.trim().toLowerCase();
        if (!altKey) continue;
        const hit = bySku.get(altKey) || byZeroTrimmed.get(altKey.replace(/^0+/, ''));
        if (hit) return hit;
      }
    }
    const venKey = item.vendorSku?.trim().toLowerCase();
    if (venKey) {
      const venHit = byVendorSku.get(venKey);
      if (venHit) return venHit;
    }
    return undefined;
  };

  const updatedItems = catalogItems.map((item) => {
    const match = findBackupEntry(item);
    if (match) {
      matchedProductsCount += 1;
      matchedBackupSkus.add(match.sku.trim().toLowerCase());

      if (mode === 'replace') {
        return {
          ...item,
          location: match.location,
          locationCounts: match.locationCounts,
          floorShelfCapacity:
            match.floorShelfCapacity !== undefined
              ? match.floorShelfCapacity
              : item.floorShelfCapacity,
          backroomCapacity:
            match.backroomCapacity !== undefined
              ? match.backroomCapacity
              : item.backroomCapacity,
        };
      }

      // Safe merge: apply backup location & merge locationCounts keys
      const mergedCounts =
        match.locationCounts || item.locationCounts
          ? {
              ...(item.locationCounts || {}),
              ...(match.locationCounts || {}),
            }
          : undefined;

      return {
        ...item,
        location: match.location || item.location,
        locationCounts: mergedCounts,
        floorShelfCapacity:
          match.floorShelfCapacity !== undefined
            ? match.floorShelfCapacity
            : item.floorShelfCapacity,
        backroomCapacity:
          match.backroomCapacity !== undefined
            ? match.backroomCapacity
            : item.backroomCapacity,
      };
    }

    if (mode === 'replace' && (item.location || item.locationCounts)) {
      return {
        ...item,
        location: undefined,
        locationCounts: undefined,
      };
    }

    return item;
  });

  const unmatchedBackupProductsCount = Math.max(
    0,
    parsed.productLocations.length - matchedBackupSkus.size
  );

  const verb = mode === 'replace' ? 'Restored' : 'Merged';
  const message = `${verb} ${parsed.savedLocations.length} location${
    parsed.savedLocations.length === 1 ? '' : 's'
  } and updated ${matchedProductsCount} product location${
    matchedProductsCount === 1 ? '' : 's'
  }${
    unmatchedBackupProductsCount > 0
      ? ` (${unmatchedBackupProductsCount} backup SKU${
          unmatchedBackupProductsCount === 1 ? '' : 's'
        } not in current catalog)`
      : ''
  }.`;

  return {
    updatedItems,
    restoredLocationsCount: parsed.savedLocations.length,
    totalSavedLocations: nextSavedLocations.length,
    matchedProductsCount,
    unmatchedBackupProductsCount,
    message,
  };
}

export function loadProductLocationsSnapshots(): ProductLocationsSnapshot[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LOCATIONS_SNAPSHOTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (snap): snap is ProductLocationsSnapshot =>
        Boolean(snap && typeof snap.id === 'string' && snap.payload)
    );
  } catch {
    return [];
  }
}

export function saveProductLocationsSnapshot(
  catalogItems: InventoryItem[],
  label?: string
): ProductLocationsSnapshot {
  const payload = buildProductLocationsBackupPayload(catalogItems);
  const now = new Date();
  const snapshot: ProductLocationsSnapshot = {
    id: `locsnap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: now.toISOString(),
    label:
      label?.trim() ||
      `Snapshot ${now.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`,
    totalLocations: payload.totalLocations,
    totalAssignedProducts: payload.totalAssignedProducts,
    payload,
  };

  if (typeof window !== 'undefined') {
    const existing = loadProductLocationsSnapshots();
    const next = [snapshot, ...existing].slice(0, MAX_LOCAL_SNAPSHOTS);
    try {
      localStorage.setItem(LOCATIONS_SNAPSHOTS_STORAGE_KEY, JSON.stringify(next));
    } catch (err) {
      console.warn('Failed to persist location snapshot to localStorage:', err);
    }
  }

  return snapshot;
}

export function deleteProductLocationsSnapshot(
  snapshotId: string
): ProductLocationsSnapshot[] {
  const next = loadProductLocationsSnapshots().filter((s) => s.id !== snapshotId);
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(LOCATIONS_SNAPSHOTS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  return next;
}
