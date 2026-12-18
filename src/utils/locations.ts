import { InventoryItem, LocationRecord } from '../types/inventory';

const SAVED_LOCATIONS_KEY = 'scancount_saved_locations_v1';
const ACTIVE_SCAN_LOCATION_KEY = 'scancount_active_scan_location_v1';

export const MAX_LOCATION_LEVELS = 4;

export function splitLocationSegments(raw: string): string[] {
  return (raw || '')
    .split(/\s*(?:›|>)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function getLocationDepth(
  nameOrRecord: string | Pick<LocationRecord, 'name' | 'parentLocationName'>
): number {
  const rawName =
    typeof nameOrRecord === 'string'
      ? nameOrRecord
      : nameOrRecord.parentLocationName
      ? `${nameOrRecord.parentLocationName} › ${
          (nameOrRecord as LocationRecord).subLocationName || nameOrRecord.name
        }`
      : nameOrRecord.name;
  const segments = splitLocationSegments(rawName);
  return Math.max(0, segments.length - 1);
}

export function formatSubLocationPath(parentName: string, subName: string): string {
  const parentSegments = splitLocationSegments(parentName);
  const subSegments = splitLocationSegments(subName);
  if (parentSegments.length === 0) return subSegments.join(' › ');
  if (subSegments.length === 0) return parentSegments.join(' › ');

  // Avoid duplicating parent segments if subName already begins with parentName
  const startsWithParent =
    subSegments.length > parentSegments.length &&
    parentSegments.every(
      (seg, idx) => seg.toLowerCase() === subSegments[idx].toLowerCase()
    );
  const combined = startsWithParent ? subSegments : [...parentSegments, ...subSegments];
  return combined.slice(0, MAX_LOCATION_LEVELS).join(' › ');
}

export function parseLocationHierarchy(
  rawName: string,
  explicitParentName?: string
): {
  canonicalName: string;
  parentLocationName?: string;
  subLocationName?: string;
  segments: string[];
  depth: number;
} {
  const cleanExplicitParent = (explicitParentName || '').trim();
  const cleanRaw = (rawName || '').trim();

  let segments: string[] = [];
  if (cleanExplicitParent) {
    const parentSegs = splitLocationSegments(cleanExplicitParent);
    let rawSegs = splitLocationSegments(cleanRaw);
    if (
      rawSegs.length > parentSegs.length &&
      parentSegs.every((seg, idx) => seg.toLowerCase() === rawSegs[idx].toLowerCase())
    ) {
      rawSegs = rawSegs.slice(parentSegs.length);
    }
    const combined = [...parentSegs, ...rawSegs];
    if (combined.length > MAX_LOCATION_LEVELS) {
      segments = [
        ...combined.slice(0, MAX_LOCATION_LEVELS - 1),
        combined.slice(MAX_LOCATION_LEVELS - 1).join(' - '),
      ];
    } else {
      segments = combined;
    }
  } else {
    const rawSegs = splitLocationSegments(cleanRaw);
    if (rawSegs.length > MAX_LOCATION_LEVELS) {
      segments = [
        ...rawSegs.slice(0, MAX_LOCATION_LEVELS - 1),
        rawSegs.slice(MAX_LOCATION_LEVELS - 1).join(' - '),
      ];
    } else {
      segments = rawSegs;
    }
  }

  if (segments.length === 0) {
    return {
      canonicalName: '',
      segments: [],
      depth: 0,
    };
  }

  const canonicalName = segments.join(' › ');
  if (segments.length === 1) {
    return {
      canonicalName,
      segments,
      depth: 0,
    };
  }

  return {
    canonicalName,
    parentLocationName: segments.slice(0, -1).join(' › '),
    subLocationName: segments[segments.length - 1],
    segments,
    depth: segments.length - 1,
  };
}

export function sortLocationsHierarchically(locations: LocationRecord[]): LocationRecord[] {
  return [...locations].sort((a, b) => {
    const segsA = splitLocationSegments(a.name);
    const segsB = splitLocationSegments(b.name);
    const minLen = Math.min(segsA.length, segsB.length);

    for (let i = 0; i < minLen; i++) {
      const cmp = segsA[i].localeCompare(segsB[i], undefined, {
        numeric: true,
        sensitivity: 'base',
      });
      if (cmp !== 0) return cmp;
    }

    // Ancestor comes immediately before its descendants
    return segsA.length - segsB.length;
  });
}

export function generateLocationBarcode(
  name: string,
  existingLocations: LocationRecord[] = [],
  parentLocationName?: string
): string {
  const parsed = parseLocationHierarchy(name, parentLocationName);
  const segs = parsed.segments;
  let slug = '';

  if (segs.length <= 1) {
    slug = (segs[0] || parsed.canonicalName)
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 14);
  } else {
    const maxPerSeg = segs.length === 2 ? 8 : segs.length === 3 ? 6 : 5;
    slug = segs
      .map((s) =>
        s
          .toUpperCase()
          .replace(/[^A-Z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, maxPerSeg)
      )
      .filter(Boolean)
      .join('-');
  }

  const baseCode = `LOC-${slug || 'AREA'}`;
  const existingCodes = new Set(existingLocations.map((l) => l.barcode.trim().toUpperCase()));

  if (!existingCodes.has(baseCode)) {
    return baseCode;
  }

  let counter = 2;
  while (existingCodes.has(`${baseCode}-${counter}`)) {
    counter++;
  }
  return `${baseCode}-${counter}`;
}

function applySalesFloorInheritance(records: LocationRecord[]): LocationRecord[] {
  const sorted = sortLocationsHierarchically(records);
  const byNameLower = new Map<string, LocationRecord>();

  return sorted.map((loc) => {
    const key = loc.name.trim().toLowerCase();
    let inheritedSalesFloor = loc.isSalesFloor;

    const segs = splitLocationSegments(loc.name);
    if (segs.length > 1) {
      for (let len = segs.length - 1; len >= 1; len--) {
        const ancestorKey = segs.slice(0, len).join(' › ').toLowerCase();
        const ancestor = byNameLower.get(ancestorKey);
        if (ancestor && ancestor.isSalesFloor !== undefined) {
          if (ancestor.isSalesFloor) {
            inheritedSalesFloor = true;
            break;
          } else if (inheritedSalesFloor === undefined) {
            inheritedSalesFloor = false;
          }
        }
      }
    }

    const updated: LocationRecord = {
      ...loc,
      isSalesFloor: inheritedSalesFloor,
    };
    if (key) {
      byNameLower.set(key, updated);
    }
    return updated;
  });
}

let cachedSavedLocations: LocationRecord[] | null = null;
let cachedSavedLocationsRaw: string | null = null;

export function loadLocations(): LocationRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SAVED_LOCATIONS_KEY);
    if (!raw) {
      cachedSavedLocations = [];
      cachedSavedLocationsRaw = null;
      return [];
    }
    if (cachedSavedLocations !== null && cachedSavedLocationsRaw === raw) {
      return cachedSavedLocations;
    }
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const normalized = parsed
        .filter(
          (item): item is LocationRecord =>
            Boolean(item && typeof item.name === 'string' && item.name.trim().length > 0)
        )
        .map((item) => {
          const hierarchy = parseLocationHierarchy(
            item.subLocationName && item.parentLocationName ? item.subLocationName : item.name,
            item.parentLocationName
          );
          return {
            ...item,
            name: hierarchy.canonicalName,
            parentLocationName: hierarchy.parentLocationName,
            subLocationName: hierarchy.subLocationName,
          };
        });
      const inherited = applySalesFloorInheritance(normalized);
      cachedSavedLocations = inherited;
      cachedSavedLocationsRaw = raw;
      return inherited;
    }
    cachedSavedLocations = [];
    cachedSavedLocationsRaw = raw;
    return [];
  } catch {
    return [];
  }
}

export function saveLocations(locations: LocationRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    const normalized = applySalesFloorInheritance(locations);
    const serialized = JSON.stringify(normalized);
    localStorage.setItem(SAVED_LOCATIONS_KEY, serialized);
    cachedSavedLocations = normalized;
    cachedSavedLocationsRaw = serialized;
  } catch (err) {
    console.error('Failed to save locations to localStorage:', err);
  }
}

export function addLocation(
  name: string,
  barcode?: string,
  description?: string,
  isSalesFloor?: boolean,
  parentLocationName?: string
): LocationRecord {
  const current = loadLocations();
  const hierarchy = parseLocationHierarchy(name, parentLocationName);
  const cleanName = hierarchy.canonicalName;

  // Find immediate parent location record (can be Level 1, Level 2, or Level 3)
  const parentRecord = hierarchy.parentLocationName
    ? current.find(
        (l) => l.name.trim().toLowerCase() === hierarchy.parentLocationName!.toLowerCase()
      )
    : undefined;

  // Check if any ancestor along the path is a Sales Floor location
  let ancestorIsSalesFloor = false;
  let closestAncestorSalesFloor: boolean | undefined = parentRecord?.isSalesFloor;
  if (hierarchy.segments.length > 1) {
    for (let len = hierarchy.segments.length - 1; len >= 1; len--) {
      const ancestorKey = hierarchy.segments.slice(0, len).join(' › ').toLowerCase();
      const ancestorMatch = current.find((l) => l.name.trim().toLowerCase() === ancestorKey);
      if (ancestorMatch && ancestorMatch.isSalesFloor !== undefined) {
        if (closestAncestorSalesFloor === undefined) {
          closestAncestorSalesFloor = Boolean(ancestorMatch.isSalesFloor);
        }
        if (ancestorMatch.isSalesFloor) {
          ancestorIsSalesFloor = true;
          break;
        }
      }
    }
  }

  const existingByName = current.find(
    (l) => l.name.trim().toLowerCase() === cleanName.toLowerCase()
  );

  // Child locations inherit Sales Floor from their parent/ancestor
  const resolvedSalesFloor = ancestorIsSalesFloor
    ? true
    : isSalesFloor !== undefined
    ? Boolean(isSalesFloor)
    : closestAncestorSalesFloor !== undefined
    ? Boolean(closestAncestorSalesFloor)
    : false;

  const descendantPrefixLower = `${cleanName.toLowerCase()} › `;

  if (existingByName) {
    if (
      barcode?.trim() ||
      description?.trim() ||
      isSalesFloor !== undefined ||
      hierarchy.parentLocationName ||
      ancestorIsSalesFloor
    ) {
      const nextSalesFloor = ancestorIsSalesFloor
        ? true
        : isSalesFloor !== undefined
        ? Boolean(isSalesFloor)
        : Boolean(existingByName.isSalesFloor);

      const updated: LocationRecord = {
        ...existingByName,
        name: cleanName,
        parentLocationId: parentRecord?.id || existingByName.parentLocationId,
        parentLocationName: hierarchy.parentLocationName ?? existingByName.parentLocationName,
        subLocationName: hierarchy.subLocationName ?? existingByName.subLocationName,
        barcode: barcode?.trim() ? barcode.trim() : existingByName.barcode,
        description:
          description !== undefined ? description.trim() || undefined : existingByName.description,
        isSalesFloor: nextSalesFloor,
      };
      const next = sortLocationsHierarchically(
        current.map((l) => {
          if (l.id === existingByName.id) return updated;
          if (l.name.trim().toLowerCase().startsWith(descendantPrefixLower)) {
            return {
              ...l,
              isSalesFloor: nextSalesFloor,
            };
          }
          return l;
        })
      );
      saveLocations(next);
      return updated;
    }
    return existingByName;
  }

  const finalBarcode = barcode?.trim()
    ? barcode.trim()
    : generateLocationBarcode(
        hierarchy.subLocationName || cleanName,
        current,
        hierarchy.parentLocationName
      );

  const newRecord: LocationRecord = {
    id: `loc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    name: cleanName,
    parentLocationId: parentRecord?.id,
    parentLocationName: hierarchy.parentLocationName,
    subLocationName: hierarchy.subLocationName,
    barcode: finalBarcode,
    description: description?.trim() || undefined,
    isSalesFloor: resolvedSalesFloor,
    createdAt: new Date().toISOString(),
  };

  // Cascade resolvedSalesFloor to any existing child locations under this newly added parent
  const updatedCurrent = current.map((l) => {
    if (l.name.trim().toLowerCase().startsWith(descendantPrefixLower)) {
      return {
        ...l,
        isSalesFloor: resolvedSalesFloor,
      };
    }
    return l;
  });

  const next = sortLocationsHierarchically([...updatedCurrent, newRecord]);
  saveLocations(next);
  return newRecord;
}

export function updateLocation(
  id: string,
  updates: {
    name: string;
    barcode: string;
    description?: string;
    isSalesFloor?: boolean;
    parentLocationName?: string;
  }
): LocationRecord[] {
  const current = loadLocations();
  const target = current.find((l) => l.id === id);
  const oldName = target?.name.trim() || '';

  const hierarchy = parseLocationHierarchy(updates.name, updates.parentLocationName);
  const cleanName = hierarchy.canonicalName;

  const parentRecord = hierarchy.parentLocationName
    ? current.find(
        (l) =>
          l.id !== id &&
          l.name.trim().toLowerCase() === hierarchy.parentLocationName!.toLowerCase()
      )
    : undefined;

  let ancestorIsSalesFloor = false;
  if (hierarchy.segments.length > 1) {
    for (let len = hierarchy.segments.length - 1; len >= 1; len--) {
      const ancestorKey = hierarchy.segments.slice(0, len).join(' › ').toLowerCase();
      const ancestorMatch = current.find(
        (l) => l.id !== id && l.name.trim().toLowerCase() === ancestorKey
      );
      if (ancestorMatch?.isSalesFloor) {
        ancestorIsSalesFloor = true;
        break;
      }
    }
  }

  const resolvedSalesFloor = ancestorIsSalesFloor
    ? true
    : updates.isSalesFloor !== undefined
    ? Boolean(updates.isSalesFloor)
    : Boolean(target?.isSalesFloor);

  const cleanBarcode =
    updates.barcode.trim() ||
    generateLocationBarcode(
      hierarchy.subLocationName || cleanName,
      current.filter((l) => l.id !== id),
      hierarchy.parentLocationName
    );

  const oldPrefixLower = oldName ? `${oldName.toLowerCase()} › ` : '';
  const newPrefixLower = `${cleanName.toLowerCase()} › `;

  const next = sortLocationsHierarchically(
    current.map((l) => {
      if (l.id === id) {
        return {
          ...l,
          name: cleanName,
          parentLocationId: hierarchy.parentLocationName ? parentRecord?.id : undefined,
          parentLocationName: hierarchy.parentLocationName,
          subLocationName: hierarchy.subLocationName,
          barcode: cleanBarcode,
          description: updates.description?.trim() || undefined,
          isSalesFloor: resolvedSalesFloor,
        };
      }

      const lowerName = l.name.trim().toLowerCase();
      const isOldDescendant = Boolean(oldPrefixLower && lowerName.startsWith(oldPrefixLower));
      const isNewDescendant = lowerName.startsWith(newPrefixLower);

      // Cascade rename and Sales Floor property to any descendant locations (Levels 2, 3, or 4)
      if (isOldDescendant || isNewDescendant) {
        if (isOldDescendant && oldName.toLowerCase() !== cleanName.toLowerCase()) {
          const suffix = l.name.trim().slice(oldPrefixLower.length);
          const updatedDescendant = parseLocationHierarchy(`${cleanName} › ${suffix}`);
          return {
            ...l,
            name: updatedDescendant.canonicalName,
            parentLocationName: updatedDescendant.parentLocationName,
            subLocationName: updatedDescendant.subLocationName,
            isSalesFloor: resolvedSalesFloor,
          };
        }
        return {
          ...l,
          isSalesFloor: resolvedSalesFloor,
        };
      }

      return l;
    })
  );

  saveLocations(next);
  return next;
}

export function toggleLocationSalesFloor(
  loc: Pick<
    LocationRecord,
    | 'id'
    | 'name'
    | 'barcode'
    | 'description'
    | 'isSalesFloor'
    | 'parentLocationName'
    | 'subLocationName'
  >,
  forceValue?: boolean
): LocationRecord {
  const current = loadLocations();
  const cleanName = loc.name.trim();
  const nextVal = forceValue !== undefined ? forceValue : !Boolean(loc.isSalesFloor);
  const descendantPrefixLower = `${cleanName.toLowerCase()} › `;
  const existing = current.find(
    (l) => l.id === loc.id || l.name.trim().toLowerCase() === cleanName.toLowerCase()
  );

  if (existing) {
    const updated: LocationRecord = {
      ...existing,
      isSalesFloor: nextVal,
    };
    const next = current.map((l) => {
      if (l.id === existing.id) return updated;
      // Cascade Sales Floor property to all child/descendant locations
      if (l.name.trim().toLowerCase().startsWith(descendantPrefixLower)) {
        return {
          ...l,
          isSalesFloor: nextVal,
        };
      }
      return l;
    });
    saveLocations(next);
    return updated;
  }

  return addLocation(
    loc.subLocationName || cleanName,
    loc.barcode,
    loc.description,
    nextVal,
    loc.parentLocationName
  );
}

export function isSalesFloorLocation(
  locationName?: string,
  _items: InventoryItem[] = []
): boolean {
  const clean = (locationName || '').trim().toLowerCase();
  if (!clean) return false;
  const saved = loadLocations();

  // Check ancestor chain from top-level down to the target location so child locations inherit Sales Floor
  const segs = splitLocationSegments(locationName || '');
  for (let len = 1; len <= segs.length; len++) {
    const pathKey = segs.slice(0, len).join(' › ').toLowerCase();
    const match = saved.find((l) => l.name.trim().toLowerCase() === pathKey);
    if (match?.isSalesFloor) {
      return true;
    }
  }

  const matched = saved.find((l) => l.name.trim().toLowerCase() === clean);
  return Boolean(matched?.isSalesFloor);
}

const SHELF_PULL_STORAGE_KEY = 'scancount_shelf_replenishment_v1';

interface StoredShelfPullItem {
  id: string;
  itemId?: string;
  sku: string;
  name: string;
  size?: string;
  category?: string;
  location?: string;
  expectedQty: number;
  floorShelfCapacity?: number;
  backroomCapacity?: number;
  pullQty: number;
  isPulled: boolean;
  updatedAt: string;
}

/**
 * When a product is counted in a Sales Floor location and the count is lower
 * than its shelf capacity (`floorShelfCapacity`) while there is more stock
 * on hand (`expectedQty` or total `countedQty` > `floorCountedQty`), automatically
 * adds or updates the product on the Shelf Replenishment list.
 */
export function syncSalesFloorCountToShelfReplenishment(
  item: InventoryItem,
  locationName: string,
  floorCountedQty: number,
  allItems: InventoryItem[] = []
): {
  action: 'added' | 'updated' | 'removed' | 'none';
  pullQty: number;
  locationName: string;
} {
  const cleanLoc = (locationName || '').trim();
  if (!cleanLoc || typeof window === 'undefined') {
    return { action: 'none', pullQty: 0, locationName: cleanLoc };
  }

  if (!isSalesFloorLocation(cleanLoc, allItems)) {
    return { action: 'none', pullQty: 0, locationName: cleanLoc };
  }

  const shelfCap = item.floorShelfCapacity ?? 0;
  if (shelfCap <= 0) {
    return { action: 'none', pullQty: 0, locationName: cleanLoc };
  }

  const floorQty = Math.max(0, floorCountedQty);
  const totalAvailableStock = Math.max(item.expectedQty || 0, item.countedQty || 0);
  const extraStockAvailable = totalAvailableStock - floorQty;

  let currentList: StoredShelfPullItem[] = [];
  try {
    const raw = localStorage.getItem(SHELF_PULL_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) currentList = parsed;
    }
  } catch {
    currentList = [];
  }

  const skuKey = item.sku.trim().toLowerCase();
  const existingIdx = currentList.findIndex(
    (entry) => entry.sku.trim().toLowerCase() === skuKey
  );

  // Condition: count in sales floor location is lower than shelf capacity AND there is more in stock
  if (floorQty < shelfCap && extraStockAvailable > 0) {
    const neededOnShelf = shelfCap - floorQty;
    const pullQty = Math.max(1, Math.min(neededOnShelf, extraStockAvailable));
    const now = new Date().toISOString();

    if (existingIdx >= 0) {
      const existing = currentList[existingIdx];
      const updatedEntry: StoredShelfPullItem = {
        ...existing,
        itemId: item.id,
        name: item.name,
        size: item.size,
        category: item.category,
        location: cleanLoc || item.location,
        expectedQty: item.expectedQty,
        floorShelfCapacity: item.floorShelfCapacity,
        backroomCapacity: item.backroomCapacity,
        pullQty,
        isPulled: false,
        updatedAt: now,
      };
      const rest = currentList.filter((_, idx) => idx !== existingIdx);
      const nextList = [updatedEntry, ...rest];
      try {
        localStorage.setItem(SHELF_PULL_STORAGE_KEY, JSON.stringify(nextList));
        window.dispatchEvent(new CustomEvent('scancount_shelf_pull_updated'));
      } catch (err) {
        console.error('Failed to auto-update shelf replenishment list:', err);
      }
      return { action: 'updated', pullQty, locationName: cleanLoc };
    } else {
      const newEntry: StoredShelfPullItem = {
        id: `pull_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        itemId: item.id,
        sku: item.sku,
        name: item.name,
        size: item.size,
        category: item.category,
        location: cleanLoc || item.location,
        expectedQty: item.expectedQty,
        floorShelfCapacity: item.floorShelfCapacity,
        backroomCapacity: item.backroomCapacity,
        pullQty,
        isPulled: false,
        updatedAt: now,
      };
      const nextList = [newEntry, ...currentList];
      try {
        localStorage.setItem(SHELF_PULL_STORAGE_KEY, JSON.stringify(nextList));
        window.dispatchEvent(new CustomEvent('scancount_shelf_pull_updated'));
      } catch (err) {
        console.error('Failed to auto-add to shelf replenishment list:', err);
      }
      return { action: 'added', pullQty, locationName: cleanLoc };
    }
  }

  // If the shelf is now counted at or above capacity, remove unpulled entry if present
  if (floorQty >= shelfCap && existingIdx >= 0 && !currentList[existingIdx].isPulled) {
    const nextList = currentList.filter((_, idx) => idx !== existingIdx);
    try {
      localStorage.setItem(SHELF_PULL_STORAGE_KEY, JSON.stringify(nextList));
      window.dispatchEvent(new CustomEvent('scancount_shelf_pull_updated'));
    } catch {
      // ignore storage errors
    }
    return { action: 'removed', pullQty: 0, locationName: cleanLoc };
  }

  return { action: 'none', pullQty: 0, locationName: cleanLoc };
}

export function deleteLocation(id: string): LocationRecord[] {
  const current = loadLocations();
  const next = current.filter((l) => l.id !== id);
  saveLocations(next);
  return next;
}

export function getCombinedLocations(
  items: InventoryItem[] = [],
  includeExtraLocation?: string
): LocationRecord[] {
  const saved = loadLocations();
  const byNameLower = new Map<string, LocationRecord>();

  saved.forEach((loc) => {
    const hierarchy = parseLocationHierarchy(
      loc.subLocationName && loc.parentLocationName ? loc.subLocationName : loc.name,
      loc.parentLocationName
    );
    const key = hierarchy.canonicalName.toLowerCase();
    if (key) {
      byNameLower.set(key, {
        ...loc,
        name: hierarchy.canonicalName,
        parentLocationName: hierarchy.parentLocationName,
        subLocationName: hierarchy.subLocationName,
      });
    }
  });

  const ensureName = (raw?: string) => {
    const trimmed = (raw || '').trim();
    if (!trimmed || trimmed.toLowerCase() === 'no location scanned') return;
    const hierarchy = parseLocationHierarchy(trimmed);
    const key = hierarchy.canonicalName.toLowerCase();
    if (!byNameLower.has(key)) {
      const allSoFar = Array.from(byNameLower.values());
      const parentMatch = hierarchy.parentLocationName
        ? byNameLower.get(hierarchy.parentLocationName.toLowerCase())
        : undefined;
      byNameLower.set(key, {
        id: `loc_catalog_${key.replace(/[^a-z0-9]/g, '_')}`,
        name: hierarchy.canonicalName,
        parentLocationId: parentMatch?.id,
        parentLocationName: hierarchy.parentLocationName,
        subLocationName: hierarchy.subLocationName,
        barcode: generateLocationBarcode(
          hierarchy.subLocationName || hierarchy.canonicalName,
          allSoFar,
          hierarchy.parentLocationName
        ),
        isSalesFloor: parentMatch ? Boolean(parentMatch.isSalesFloor) : undefined,
        createdAt: new Date(0).toISOString(),
      });
    }
  };

  items.forEach((item) => {
    ensureName(item.location);
    if (item.locationCounts) {
      Object.keys(item.locationCounts).forEach((locName) => ensureName(locName));
    }
  });

  if (includeExtraLocation) {
    ensureName(includeExtraLocation);
  }

  // Ensure every intermediate ancestor (Levels 1, 2, 3) exists in byNameLower
  const currentValues = Array.from(byNameLower.values());
  currentValues.forEach((loc) => {
    const segs = splitLocationSegments(loc.name);
    for (let len = 1; len < segs.length; len++) {
      const ancestorPath = segs.slice(0, len).join(' › ');
      const ancestorKey = ancestorPath.toLowerCase();
      if (ancestorKey && !byNameLower.has(ancestorKey)) {
        const ancestorHierarchy = parseLocationHierarchy(ancestorPath);
        const allSoFar = Array.from(byNameLower.values());
        byNameLower.set(ancestorKey, {
          id: `loc_parent_${ancestorKey.replace(/[^a-z0-9]/g, '_')}`,
          name: ancestorHierarchy.canonicalName,
          parentLocationName: ancestorHierarchy.parentLocationName,
          subLocationName: ancestorHierarchy.subLocationName,
          barcode: generateLocationBarcode(
            ancestorHierarchy.subLocationName || ancestorHierarchy.canonicalName,
            allSoFar,
            ancestorHierarchy.parentLocationName
          ),
          isSalesFloor: undefined,
          createdAt: new Date(0).toISOString(),
        });
      }
    }
  });

  // Sort top-down first so parent records resolve before child records across all 4 levels
  const sortedTopDown = sortLocationsHierarchically(Array.from(byNameLower.values()));
  sortedTopDown.forEach((loc) => {
    if (!loc.parentLocationName) return;
    const parentRec = byNameLower.get(loc.parentLocationName.trim().toLowerCase());
    if (!parentRec) return;
    const updated: LocationRecord = {
      ...loc,
      parentLocationId: loc.parentLocationId || parentRec.id,
      parentLocationName: parentRec.name,
      name: formatSubLocationPath(parentRec.name, loc.subLocationName || loc.name),
      isSalesFloor: parentRec.isSalesFloor
        ? true
        : loc.isSalesFloor !== undefined
        ? loc.isSalesFloor
        : Boolean(parentRec.isSalesFloor),
    };
    byNameLower.set(updated.name.toLowerCase(), updated);
  });

  return sortLocationsHierarchically(Array.from(byNameLower.values()));
}

export function findLocationByBarcode(
  scannedCode: string,
  items: InventoryItem[] = []
): LocationRecord | null {
  const clean = scannedCode.trim();
  if (!clean) return null;
  const cleanLower = clean.toLowerCase();

  // Fast path: check saved locations first without scanning 10,000+ catalog items
  const savedLocations = loadLocations();
  for (let i = 0; i < savedLocations.length; i++) {
    const loc = savedLocations[i];
    if (
      loc.barcode.trim().toLowerCase() === cleanLower ||
      loc.name.trim().toLowerCase() === cleanLower
    ) {
      return loc;
    }
  }

  // Prefix match: e.g., "LOC:Aisle 1" or "LOC-Aisle 1"
  if (cleanLower.startsWith('loc:') || cleanLower.startsWith('loc-')) {
    const allLocations = getCombinedLocations(items);
    const barcodeMatch = allLocations.find(
      (loc) => loc.barcode.trim().toLowerCase() === cleanLower
    );
    if (barcodeMatch) {
      return barcodeMatch;
    }
    const stripped = clean.slice(4).trim();
    if (stripped) {
      const strippedLower = stripped.toLowerCase();
      const strippedSlug = stripped.toUpperCase().replace(/[^A-Z0-9]+/g, '-');
      const existing = allLocations.find(
        (loc) =>
          loc.name.trim().toLowerCase() === strippedLower ||
          loc.barcode.trim().toUpperCase() === `LOC-${strippedSlug}`
      );
      if (existing) {
        return existing;
      }
      // If user scanned a LOC:... barcode that isn't saved yet, auto-register it!
      return addLocation(stripped, clean.toUpperCase());
    }
  }

  return null;
}

export function getStoredActiveScanLocation(): string {
  if (typeof window === 'undefined') return '';
  try {
    return sessionStorage.getItem(ACTIVE_SCAN_LOCATION_KEY) || '';
  } catch {
    return '';
  }
}

export function setStoredActiveScanLocation(locationName: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (!locationName.trim()) {
      sessionStorage.removeItem(ACTIVE_SCAN_LOCATION_KEY);
    } else {
      sessionStorage.setItem(ACTIVE_SCAN_LOCATION_KEY, locationName.trim());
    }
  } catch {
    // ignore storage errors
  }
}

export const NO_LOCATION_SCANNED_LABEL = 'no location scanned';

export interface ItemCountedLocationEntry {
  location: string;
  qty: number;
}

/**
 * Returns the breakdown of locations where an item was counted, with a total for each location.
 * If no location was scanned for any or all of the counted quantity, uses 'no location scanned'.
 */
export function getItemCountedLocationEntries(item: InventoryItem): ItemCountedLocationEntry[] {
  const map = new Map<string, { display: string; qty: number }>();

  if (item.locationCounts && Object.keys(item.locationCounts).length > 0) {
    for (const [rawLoc, rawQty] of Object.entries(item.locationCounts)) {
      const qty = Math.max(0, Number(rawQty) || 0);
      const cleanLoc = (rawLoc || '').trim() || NO_LOCATION_SCANNED_LABEL;
      const key = cleanLoc.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.qty += qty;
      } else {
        map.set(key, { display: cleanLoc, qty });
      }
    }
  }

  const positiveEntries = Array.from(map.values()).filter((e) => e.qty > 0);
  const sumTracked = positiveEntries.reduce((acc, e) => acc + e.qty, 0);
  const totalCounted = Math.max(0, item.countedQty || 0);

  if (totalCounted > sumTracked) {
    const remainder = totalCounted - sumTracked;
    const noLocKey = NO_LOCATION_SCANNED_LABEL.toLowerCase();
    const existingNoLoc = positiveEntries.find((e) => e.display.toLowerCase() === noLocKey);
    if (existingNoLoc) {
      existingNoLoc.qty += remainder;
    } else {
      positiveEntries.push({ display: NO_LOCATION_SCANNED_LABEL, qty: remainder });
    }
  }

  if (positiveEntries.length > 0) {
    return positiveEntries.map((e) => ({ location: e.display, qty: e.qty }));
  }

  const zeroEntries = Array.from(map.values());
  if (zeroEntries.length > 0) {
    return zeroEntries.map((e) => ({ location: e.display, qty: 0 }));
  }

  return [{ location: NO_LOCATION_SCANNED_LABEL, qty: totalCounted }];
}

/**
 * Returns an array of lines for an item's counted locations, with each location on its own line
 * followed by a Grand Total line.
 */
export function getItemCountedLocationLines(item: InventoryItem): string[] {
  const entries = getItemCountedLocationEntries(item);
  const lines = entries.map((e) => `${e.location}: ${e.qty}`);
  lines.push(`Grand Total: ${item.countedQty}`);
  return lines;
}

/**
 * Formats an item's counted locations with each location on its own line and a grand total line.
 */
export function formatItemCountedLocationsSummary(item: InventoryItem): string {
  return getItemCountedLocationLines(item).join('\n');
}

export interface CountedLocationRollup {
  location: string;
  skuCount: number;
  expectedUnits: number;
  countedUnits: number;
  unitVariance: number;
  expectedVal: number;
  countedVal: number;
  varianceVal: number;
}

export interface CountedLocationRollupSummary {
  rollups: CountedLocationRollup[];
  grandTotal: {
    skuCount: number;
    expectedUnits: number;
    countedUnits: number;
    unitVariance: number;
    expectedVal: number;
    countedVal: number;
    varianceVal: number;
  };
}

/**
 * Aggregates items by counted location (using 'no location scanned' when no location was scanned)
 * and computes both per-location totals and a grand total.
 */
export function buildCountedLocationRollups(
  items: InventoryItem[]
): CountedLocationRollupSummary {
  const locationMap = new Map<string, CountedLocationRollup>();

  items.forEach((item) => {
    const entries = getItemCountedLocationEntries(item);
    const cost = item.cost || 0;
    const primaryLocLower = (item.location || '').trim().toLowerCase();
    const matchingIdx = primaryLocLower
      ? entries.findIndex((e) => e.location.trim().toLowerCase() === primaryLocLower)
      : -1;
    const expectedTargetIdx = matchingIdx >= 0 ? matchingIdx : 0;

    entries.forEach((entry, idx) => {
      const displayLoc = (entry.location || '').trim() || NO_LOCATION_SCANNED_LABEL;
      const key = displayLoc.toLowerCase();
      let group = locationMap.get(key);
      if (!group) {
        group = {
          location: displayLoc,
          skuCount: 0,
          expectedUnits: 0,
          countedUnits: 0,
          unitVariance: 0,
          expectedVal: 0,
          countedVal: 0,
          varianceVal: 0,
        };
        locationMap.set(key, group);
      }

      const locExpected = idx === expectedTargetIdx ? item.expectedQty : 0;
      group.skuCount += 1;
      group.expectedUnits += locExpected;
      group.countedUnits += entry.qty;
      group.unitVariance = group.countedUnits - group.expectedUnits;
      group.expectedVal += locExpected * cost;
      group.countedVal += entry.qty * cost;
      group.varianceVal = group.countedVal - group.expectedVal;
    });
  });

  const rollups = Array.from(locationMap.values()).sort((a, b) => {
    const aIsNoLoc = a.location.toLowerCase() === NO_LOCATION_SCANNED_LABEL.toLowerCase();
    const bIsNoLoc = b.location.toLowerCase() === NO_LOCATION_SCANNED_LABEL.toLowerCase();
    if (aIsNoLoc && !bIsNoLoc) return 1;
    if (!aIsNoLoc && bIsNoLoc) return -1;
    return a.location.localeCompare(b.location, undefined, {
      sensitivity: 'base',
      numeric: true,
    });
  });

  const expectedUnits = items.reduce((acc, i) => acc + i.expectedQty, 0);
  const countedUnits = items.reduce((acc, i) => acc + i.countedQty, 0);
  const expectedVal = items.reduce((acc, i) => acc + i.expectedQty * (i.cost || 0), 0);
  const countedVal = items.reduce((acc, i) => acc + i.countedQty * (i.cost || 0), 0);

  return {
    rollups,
    grandTotal: {
      skuCount: items.length,
      expectedUnits,
      countedUnits,
      unitVariance: countedUnits - expectedUnits,
      expectedVal,
      countedVal,
      varianceVal: countedVal - expectedVal,
    },
  };
}

