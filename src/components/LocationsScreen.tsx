import React, { useState, useMemo, useEffect, useLayoutEffect } from 'react';
import {
  MapPin,
  Plus,
  Scan,
  Pencil,
  Trash2,
  Search,
  CheckCircle2,
  AlertCircle,
  Printer,
  Package,
  X,
  Save,
  Sparkles,
  FileDown,
  Check,
  ChevronRight,
  ChevronDown,
  Download,
  Upload,
  ExternalLink,
  History,
  ShieldCheck,
} from 'lucide-react';
import { InventoryItem, InventorySession, LocationRecord } from '../types/inventory';
import {
  loadLocations,
  saveLocations,
  addLocation,
  updateLocation,
  deleteLocation,
  toggleLocationSalesFloor,
  generateLocationBarcode,
  getCombinedLocations,
  formatSubLocationPath,
  parseLocationHierarchy,
  getLocationDepth,
  splitLocationSegments,
  MAX_LOCATION_LEVELS,
} from '../utils/locations';
import {
  LOCATIONS_UPDATED_EVENT,
  ProductLocationsSnapshot,
  loadProductLocationsSnapshots,
  saveProductLocationsSnapshot,
  deleteProductLocationsSnapshot,
} from '../utils/locationsBackup';
import {
  exportProductLocationsBackup,
  restoreProductLocationsBackup,
} from '../services/localProductDb';
import { downloadJsonBackupFile, shareInventoryFile } from '../utils/csvParser';
import { LocationBarcodeCard, exportLocationsBarcodePdf } from '../utils/barcode128';
import { AppTopBar } from './AppTopBar';
import { soundFx } from '../utils/audio';
import { normalizeSearchQuery, matchesSearch } from '../utils/textUtils';

interface LocationBreadcrumbProps {
  locationPath: string;
  activeBranchFilter?: string;
  onSelectBranch?: (branchPath: string) => void;
  showRoot?: boolean;
  size?: 'sm' | 'md';
}

export function LocationBreadcrumb({
  locationPath,
  activeBranchFilter = '',
  onSelectBranch,
  showRoot = false,
  size = 'md',
}: LocationBreadcrumbProps) {
  const segments = useMemo(() => splitLocationSegments(locationPath), [locationPath]);
  const activeLower = activeBranchFilter.trim().toLowerCase();

  const items = useMemo(
    () =>
      segments.map((seg, idx) => ({
        label: seg,
        level: idx + 1,
        cumulativePath: segments.slice(0, idx + 1).join(' › '),
      })),
    [segments]
  );

  if (items.length === 0 && !showRoot) return null;

  return (
    <nav
      aria-label="Location hierarchy breadcrumb"
      className="inline-flex items-center flex-wrap gap-1 min-w-0"
    >
      {showRoot && (
        <>
          <button
            type="button"
            onClick={() => {
              if (!onSelectBranch) return;
              soundFx.playKeyClick();
              onSelectBranch('');
            }}
            className={`px-2 py-0.5 rounded-lg font-mono text-xs font-bold transition-colors cursor-pointer shrink-0 border ${
              !activeLower
                ? 'bg-amber-500/20 border-amber-400/50 text-amber-300'
                : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300 hover:text-white'
            }`}
            title="Show all locations across all hierarchy levels"
          >
            All Locations
          </button>
          {items.length > 0 && (
            <ChevronRight
              className="w-3.5 h-3.5 text-slate-500 shrink-0"
              aria-hidden="true"
            />
          )}
        </>
      )}

      {items.map((node, idx) => {
        const isLast = idx === items.length - 1;
        const isActiveBranch = activeLower === node.cumulativePath.toLowerCase();

        return (
          <React.Fragment key={node.cumulativePath}>
            {idx > 0 && (
              <ChevronRight
                className={`${
                  size === 'sm' ? 'w-3 h-3' : 'w-3.5 h-3.5'
                } text-slate-500 shrink-0`}
                aria-hidden="true"
              />
            )}
            {onSelectBranch ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  soundFx.playKeyClick();
                  onSelectBranch(
                    isActiveBranch && !showRoot ? '' : node.cumulativePath
                  );
                }}
                className={`inline-flex items-center gap-1 rounded-lg transition-colors cursor-pointer text-left ${
                  size === 'sm' ? 'px-1.5 py-0.5 text-xs' : 'px-2 py-0.5 text-xs sm:text-sm'
                } ${
                  isActiveBranch
                    ? 'bg-sky-500/25 border border-sky-400/60 text-sky-200 font-extrabold shadow-sm'
                    : isLast
                    ? node.level === 1
                      ? 'font-extrabold text-white hover:bg-slate-800/90 hover:text-amber-300'
                      : 'font-extrabold text-sky-200 hover:bg-slate-800/90 hover:text-sky-100'
                    : 'font-semibold text-slate-300 hover:bg-slate-800/90 hover:text-sky-300'
                }`}
                title={`Filter list to Level ${node.level}: ${node.cumulativePath}`}
              >
                <span className="font-mono text-[10px] font-bold text-slate-400">
                  L{node.level}
                </span>
                <span className="truncate max-w-[180px] sm:max-w-[240px]">
                  {node.label}
                </span>
              </button>
            ) : (
              <span
                className={`inline-flex items-center gap-1 ${
                  size === 'sm' ? 'text-xs' : 'text-xs sm:text-sm'
                } ${
                  isLast ? 'font-extrabold text-sky-200' : 'font-semibold text-slate-300'
                }`}
              >
                <span className="font-mono text-[10px] font-bold text-slate-400">
                  L{node.level}
                </span>
                <span>{node.label}</span>
              </span>
            )}
          </React.Fragment>
        );
      })}
    </nav>
  );
}

interface LocationsScreenProps {
  session: InventorySession;
  companyLogo?: string | null;
  onBack: () => void;
  onUpdateSession: (updated: InventorySession) => void;
  onBulkSaveProducts?: (updatedProducts: InventoryItem[]) => void;
  onOpenCountAtLocation?: (locationName: string) => void;
}

export function LocationsScreen({
  session,
  companyLogo,
  onBack,
  onUpdateSession,
  onBulkSaveProducts,
  onOpenCountAtLocation,
}: LocationsScreenProps) {
  const [savedLocations, setSavedLocations] = useState<LocationRecord[]>(() => loadLocations());
  const [parentLocationInput, setParentLocationInput] = useState<string>('');
  const [nameInput, setNameInput] = useState<string>('');
  const [barcodeInput, setBarcodeInput] = useState<string>('');
  const [descriptionInput, setDescriptionInput] = useState<string>('');
  const [isSalesFloorInput, setIsSalesFloorInput] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeBranchFilter, setActiveBranchFilter] = useState<string>('');
  const createFormSectionRef = React.useRef<HTMLElement | null>(null);
  const nameInputRef = React.useRef<HTMLInputElement | null>(null);

  const [editingLoc, setEditingLoc] = useState<LocationRecord | null>(null);
  const [editParentLocation, setEditParentLocation] = useState<string>('');
  const [editName, setEditName] = useState<string>('');
  const [editBarcode, setEditBarcode] = useState<string>('');
  const [editDescription, setEditDescription] = useState<string>('');
  const [editIsSalesFloor, setEditIsSalesFloor] = useState<boolean>(false);

  const [locToDelete, setLocToDelete] = useState<LocationRecord | null>(null);
  const [showPrintSheet, setShowPrintSheet] = useState<boolean>(false);
  const [showBackupPanel, setShowBackupPanel] = useState<boolean>(false);
  const [locRestoreMode, setLocRestoreMode] = useState<'merge' | 'replace'>('merge');
  const [isBackingUpLocations, setIsBackingUpLocations] = useState<boolean>(false);
  const [isRestoringLocations, setIsRestoringLocations] = useState<boolean>(false);
  const [locationSnapshots, setLocationSnapshots] = useState<ProductLocationsSnapshot[]>(() =>
    loadProductLocationsSnapshots()
  );
  const [popupLocation, setPopupLocation] = useState<LocationRecord | null>(null);
  const [popupSearchQuery, setPopupSearchQuery] = useState<string>('');
  const [banner, setBanner] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleExternalUpdate = () => {
      setSavedLocations(loadLocations());
    };
    window.addEventListener(LOCATIONS_UPDATED_EVENT, handleExternalUpdate);
    return () => {
      window.removeEventListener(LOCATIONS_UPDATED_EVENT, handleExternalUpdate);
    };
  }, []);

  const openLocationProductsPopup = (loc: LocationRecord, hasAssignedProducts: boolean) => {
    if (!hasAssignedProducts) return;
    soundFx.playKeyClick();
    setPopupSearchQuery('');
    setPopupLocation(loc);
  };

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
    } catch {
      window.scrollTo(0, 0);
    }
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }, []);

  const showBanner = (text: string, type: 'success' | 'error' = 'success') => {
    setBanner({ text, type });
    setTimeout(() => {
      setBanner((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const assignedProductsCount = useMemo(
    () =>
      session.items.filter(
        (item) =>
          Boolean(item.location?.trim()) ||
          Boolean(item.locationCounts && Object.keys(item.locationCounts).length > 0) ||
          (item.floorShelfCapacity !== undefined && item.floorShelfCapacity > 0) ||
          (item.backroomCapacity !== undefined && item.backroomCapacity > 0)
      ).length,
    [session.items]
  );

  const handleDownloadLocationsBackup = async () => {
    setIsBackingUpLocations(true);
    soundFx.playKeyClick();
    try {
      const json = await exportProductLocationsBackup(session.items);
      saveProductLocationsSnapshot(session.items, 'Auto-saved before download');
      setLocationSnapshots(loadProductLocationsSnapshots());
      const dateStr = new Date().toISOString().slice(0, 10);
      const filename = `scancount_locations_backup_${dateStr}.json`;
      const result = await downloadJsonBackupFile(json, filename);
      soundFx.playCountConfirmed();
      showBanner(
        result === 'shared'
          ? 'Product locations backup ready to save or share on your device!'
          : `Downloaded ${filename} (${allLocations.length} locations, ${assignedProductsCount} products).`,
        'success'
      );
    } catch (err: any) {
      soundFx.playNotFound();
      showBanner(`Failed to export locations backup: ${err?.message || 'Unknown error'}`, 'error');
    } finally {
      setIsBackingUpLocations(false);
    }
  };

  const handleShareLocationsBackup = async () => {
    setIsBackingUpLocations(true);
    soundFx.playKeyClick();
    try {
      const json = await exportProductLocationsBackup(session.items);
      const dateStr = new Date().toISOString().slice(0, 10);
      const filename = `scancount_locations_backup_${dateStr}.json`;
      const blob = new Blob([json], { type: 'application/json' });
      const res = await shareInventoryFile(blob, filename, 'ScanCount Product Locations Backup');
      soundFx.playCountConfirmed();
      showBanner(
        res === 'shared'
          ? 'Opened share sheet for product locations backup (.json).'
          : `Saved ${filename} to your device.`,
        'success'
      );
    } catch (err: any) {
      soundFx.playNotFound();
      showBanner(`Failed to share locations backup: ${err?.message || 'Unknown error'}`, 'error');
    } finally {
      setIsBackingUpLocations(false);
    }
  };

  const handleSaveLocationSnapshot = () => {
    soundFx.playKeyClick();
    const snap = saveProductLocationsSnapshot(session.items);
    setLocationSnapshots(loadProductLocationsSnapshots());
    soundFx.playCountConfirmed();
    showBanner(
      `Saved on-device snapshot (${snap.totalLocations} locations, ${snap.totalAssignedProducts} products).`,
      'success'
    );
  };

  const handleRestoreLocationsFromJson = async (jsonString: string) => {
    setIsRestoringLocations(true);
    soundFx.playKeyClick();
    try {
      const res = await restoreProductLocationsBackup(
        jsonString,
        locRestoreMode,
        session.items
      );
      setSavedLocations(loadLocations());

      const updatedBySku = new Map<string, InventoryItem>();
      for (const item of res.updatedItems) {
        updatedBySku.set(item.sku.trim().toLowerCase(), item);
      }

      const nextSessionItems = session.items.map((item) => {
        const hit = updatedBySku.get(item.sku.trim().toLowerCase());
        if (!hit) return item;
        return {
          ...item,
          location: hit.location,
          locationCounts: hit.locationCounts,
          floorShelfCapacity: hit.floorShelfCapacity,
          backroomCapacity: hit.backroomCapacity,
        };
      });

      onUpdateSession({
        ...session,
        items: nextSessionItems,
        updatedAt: new Date().toISOString(),
      });
      if (onBulkSaveProducts) {
        onBulkSaveProducts(nextSessionItems);
      }

      soundFx.playCountConfirmed();
      showBanner(res.message, 'success');
    } catch (err: any) {
      soundFx.playNotFound();
      showBanner(err?.message || 'Could not restore product locations backup.', 'error');
    } finally {
      setIsRestoringLocations(false);
    }
  };

  const handleLocationsFileRestore = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await handleRestoreLocationsFromJson(text);
    } finally {
      e.target.value = '';
    }
  };

  const handleRestoreSnapshot = async (snap: ProductLocationsSnapshot) => {
    await handleRestoreLocationsFromJson(JSON.stringify(snap.payload));
  };

  const handleDeleteSnapshot = (snapshotId: string) => {
    soundFx.playKeyClick();
    setLocationSnapshots(deleteProductLocationsSnapshot(snapshotId));
  };

  // Merge saved locations with any locations discovered in catalog/session items
  const allLocations = useMemo(() => {
    // trigger re-calc when savedLocations state updates
    void savedLocations;
    return getCombinedLocations(session.items);
  }, [savedLocations, session.items]);

  // Locations eligible as a parent (Levels 1, 2, and 3 -> depth 0, 1, 2; children reach up to Level 4)
  const eligibleParentLocations = useMemo(
    () => allLocations.filter((loc) => getLocationDepth(loc) < MAX_LOCATION_LEVELS - 1),
    [allLocations]
  );

  // Count of direct child sub-locations under each parent location name (lowercase key)
  const subLocationCountsByParent = useMemo(() => {
    const counts: Record<string, number> = {};
    allLocations.forEach((loc) => {
      if (loc.parentLocationName) {
        const pKey = loc.parentLocationName.trim().toLowerCase();
        counts[pKey] = (counts[pKey] || 0) + 1;
      }
    });
    return counts;
  }, [allLocations]);

  // Map each location (lowercase name) to the products assigned to or counted in that location (including descendant sub-locations)
  const locationProductsMap = useMemo(() => {
    const map: Record<string, InventoryItem[]> = {};

    allLocations.forEach((loc) => {
      const locKey = loc.name.trim().toLowerCase();
      const subPrefix = `${locKey} › `;

      const matchedItems = session.items.filter((item) => {
        const primaryLoc = (item.location || '').trim().toLowerCase();
        if (primaryLoc === locKey || primaryLoc.startsWith(subPrefix)) {
          return true;
        }
        if (item.locationCounts && Object.keys(item.locationCounts).length > 0) {
          return Object.entries(item.locationCounts).some(([k, qty]) => {
            const kLower = k.trim().toLowerCase();
            return (
              (kLower === locKey || kLower.startsWith(subPrefix)) &&
              (qty > 0 || (qty === 0 && Boolean(item.lastScannedAt)))
            );
          });
        }
        return false;
      });

      map[locKey] = matchedItems;
    });

    return map;
  }, [allLocations, session.items]);

  // Calculate per-location metrics: assigned SKUs, scanned SKUs in location, scanned units in location
  const locationMetrics = useMemo(() => {
    const map: Record<
      string,
      {
        assignedSkus: number;
        scannedSkus: number;
        scannedUnits: number;
        expectedUnits: number;
      }
    > = {};

    const ensureEntry = (locName: string) => {
      const key = locName.trim().toLowerCase();
      if (!map[key]) {
        map[key] = {
          assignedSkus: 0,
          scannedSkus: 0,
          scannedUnits: 0,
          expectedUnits: 0,
        };
      }
      return map[key];
    };

    session.items.forEach((item) => {
      const primaryLoc = (item.location || '').trim();
      if (primaryLoc) {
        const entry = ensureEntry(primaryLoc);
        entry.assignedSkus += 1;
        entry.expectedUnits += item.expectedQty;
      }

      if (item.locationCounts && Object.keys(item.locationCounts).length > 0) {
        Object.entries(item.locationCounts).forEach(([locName, qty]) => {
          if (qty > 0 || (qty === 0 && item.lastScannedAt)) {
            const entry = ensureEntry(locName);
            entry.scannedSkus += 1;
            entry.scannedUnits += Math.max(0, qty);
          }
        });
      } else if (primaryLoc && (item.countedQty > 0 || item.lastScannedAt)) {
        const entry = ensureEntry(primaryLoc);
        entry.scannedSkus += 1;
        entry.scannedUnits += item.countedQty;
      }
    });

    // Ensure parent locations also reflect products assigned across their sub-locations
    allLocations.forEach((loc) => {
      const key = loc.name.trim().toLowerCase();
      const assignedList = locationProductsMap[key] || [];
      const entry = ensureEntry(loc.name);
      if (assignedList.length > entry.assignedSkus) {
        entry.assignedSkus = assignedList.length;
      }
    });

    return map;
  }, [session.items, allLocations, locationProductsMap]);

  const filteredLocations = useMemo(() => {
    const q = normalizeSearchQuery(searchQuery);
    const branchLower = activeBranchFilter.trim().toLowerCase();
    const branchPrefix = branchLower ? `${branchLower} › ` : '';

    return allLocations.filter((loc) => {
      if (branchLower) {
        const locLower = loc.name.trim().toLowerCase();
        if (locLower !== branchLower && !locLower.startsWith(branchPrefix)) {
          return false;
        }
      }
      if (!q) return true;
      return (
        matchesSearch(loc.name, q) ||
        matchesSearch(loc.parentLocationName, q) ||
        matchesSearch(loc.subLocationName, q) ||
        matchesSearch(loc.barcode, q) ||
        matchesSearch(loc.description, q)
      );
    });
  }, [allLocations, searchQuery, activeBranchFilter]);

  const handleExportPdf = () => {
    const targetLocations = filteredLocations.length > 0 ? filteredLocations : allLocations;
    if (targetLocations.length === 0) {
      soundFx.playNotFound();
      showBanner('Add at least one location before exporting a barcode PDF.', 'error');
      return;
    }
    soundFx.playCountConfirmed();
    exportLocationsBarcodePdf(targetLocations);
    showBanner(
      `Exported ${targetLocations.length} location barcode ${
        targetLocations.length === 1 ? 'label' : 'labels'
      } to PDF.`,
      'success'
    );
  };

  const handleStartAddSubLocation = (parentLoc: LocationRecord) => {
    soundFx.playKeyClick();
    setParentLocationInput(parentLoc.name);
    setIsSalesFloorInput(Boolean(parentLoc.isSalesFloor));
    setNameInput('');
    setBarcodeInput('');
    if (createFormSectionRef.current) {
      createFormSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    setTimeout(() => {
      nameInputRef.current?.focus();
    }, 150);
  };

  const handleCreateLocation = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = nameInput.trim();
    if (!cleanName) {
      soundFx.playNotFound();
      showBanner(
        parentLocationInput
          ? `Please enter a Sub-Location Name under "${parentLocationInput}" (e.g., Shelf 1, Bin B, Door 2).`
          : 'Please enter a Location Name (e.g., Aisle 1, Backroom, Walk-In Cooler).',
        'error'
      );
      return;
    }

    const parsedHierarchy = parseLocationHierarchy(cleanName, parentLocationInput || undefined);
    const cleanBarcode =
      barcodeInput.trim() ||
      generateLocationBarcode(
        parsedHierarchy.subLocationName || parsedHierarchy.canonicalName,
        allLocations,
        parsedHierarchy.parentLocationName
      );

    const duplicateBarcode = allLocations.find(
      (l) =>
        l.name.toLowerCase() !== parsedHierarchy.canonicalName.toLowerCase() &&
        l.barcode.trim().toLowerCase() === cleanBarcode.toLowerCase()
    );
    if (duplicateBarcode) {
      soundFx.playNotFound();
      showBanner(
        `Barcode "${cleanBarcode}" is already used by location "${duplicateBarcode.name}".`,
        'error'
      );
      return;
    }

    // Ensure any ancestor locations along the 4-level path are saved in localStorage if catalog-inferred
    if (parsedHierarchy.segments.length > 1) {
      for (let len = 1; len < parsedHierarchy.segments.length; len++) {
        const ancestorPath = parsedHierarchy.segments.slice(0, len).join(' › ');
        const ancestorLoc = allLocations.find(
          (l) => l.name.trim().toLowerCase() === ancestorPath.toLowerCase()
        );
        if (ancestorLoc) {
          addLocation(
            ancestorLoc.subLocationName || ancestorLoc.name,
            ancestorLoc.barcode,
            ancestorLoc.description,
            ancestorLoc.isSalesFloor,
            ancestorLoc.parentLocationName
          );
        }
      }
    }

    const parentObj = parsedHierarchy.parentLocationName
      ? allLocations.find(
          (l) => l.name.trim().toLowerCase() === parsedHierarchy.parentLocationName!.toLowerCase()
        )
      : undefined;
    const resolvedSalesFloorInput = parentObj?.isSalesFloor ? true : isSalesFloorInput;

    const created = addLocation(
      parsedHierarchy.subLocationName || cleanName,
      cleanBarcode,
      descriptionInput,
      resolvedSalesFloorInput,
      parsedHierarchy.parentLocationName
    );
    setSavedLocations(loadLocations());
    setNameInput('');
    setBarcodeInput('');
    setDescriptionInput('');
    soundFx.playCountConfirmed();
    showBanner(
      `Saved Level ${parsedHierarchy.depth + 1} ${
        created.parentLocationName ? 'sub-location' : 'location'
      } "${created.name}" (${created.barcode})${created.isSalesFloor ? ' [Sales Floor]' : ''}.`,
      'success'
    );
  };

  const handleToggleSalesFloor = (loc: LocationRecord) => {
    soundFx.playKeyClick();
    const parentHasSalesFloor = Boolean(
      loc.parentLocationName &&
        allLocations.some(
          (p) =>
            p.name.trim().toLowerCase() === loc.parentLocationName!.trim().toLowerCase() &&
            p.isSalesFloor
        )
    );
    if (parentHasSalesFloor && loc.isSalesFloor) {
      showBanner(
        `"${loc.name}" inherits the Sales Floor property from parent location "${loc.parentLocationName}".`,
        'success'
      );
      return;
    }

    const childPrefix = `${loc.name.trim().toLowerCase()} › `;
    const childCount = allLocations.filter((l) =>
      l.name.trim().toLowerCase().startsWith(childPrefix)
    ).length;

    const updated = toggleLocationSalesFloor(loc);
    setSavedLocations(loadLocations());
    showBanner(
      updated.isSalesFloor
        ? `"${updated.name}"${
            childCount > 0
              ? ` and ${childCount} child ${childCount === 1 ? 'location' : 'locations'}`
              : ''
          } set as Sales Floor. Counting below shelf capacity will auto-queue Shelf Replenishment.`
        : `"${updated.name}"${
            childCount > 0
              ? ` and ${childCount} child ${childCount === 1 ? 'location' : 'locations'}`
              : ''
          } removed from Sales Floor locations.`,
      'success'
    );
  };

  const handleStartEdit = (loc: LocationRecord) => {
    soundFx.playKeyClick();
    setEditingLoc(loc);
    setEditParentLocation(loc.parentLocationName || '');
    setEditName(loc.subLocationName || loc.name);
    setEditBarcode(loc.barcode);
    setEditDescription(loc.description || '');
    setEditIsSalesFloor(Boolean(loc.isSalesFloor));
  };

  const handleSaveEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLoc) return;
    const rawSubOrName = editName.trim();
    if (!rawSubOrName) {
      soundFx.playNotFound();
      showBanner('Location name cannot be empty.', 'error');
      return;
    }

    const parsedHierarchy = parseLocationHierarchy(
      rawSubOrName,
      editParentLocation.trim() || undefined
    );
    const cleanFullName = parsedHierarchy.canonicalName;

    const cleanBarcode =
      editBarcode.trim() ||
      generateLocationBarcode(
        parsedHierarchy.subLocationName || cleanFullName,
        allLocations.filter((l) => l.id !== editingLoc.id),
        parsedHierarchy.parentLocationName
      );

    // If this was a catalog-inferred location not yet in localStorage, add it first
    const currentSaved = loadLocations();
    const existsInSaved = currentSaved.some((l) => l.id === editingLoc.id);
    if (existsInSaved) {
      updateLocation(editingLoc.id, {
        name: parsedHierarchy.subLocationName || cleanFullName,
        barcode: cleanBarcode,
        description: editDescription,
        isSalesFloor: editIsSalesFloor,
        parentLocationName: parsedHierarchy.parentLocationName,
      });
    } else {
      addLocation(
        parsedHierarchy.subLocationName || cleanFullName,
        cleanBarcode,
        editDescription,
        editIsSalesFloor,
        parsedHierarchy.parentLocationName
      );
    }

    // If location name changed, update items & history in the current session (including all descendant sub-locations across Levels 2-4)
    const oldName = editingLoc.name.trim();
    if (oldName.toLowerCase() !== cleanFullName.toLowerCase()) {
      const renameMap = new Map<string, string>();
      renameMap.set(oldName.toLowerCase(), cleanFullName);

      const oldPrefixLower = `${oldName.toLowerCase()} › `;
      allLocations.forEach((child) => {
        if (child.name.trim().toLowerCase().startsWith(oldPrefixLower)) {
          const suffix = child.name.trim().slice(oldPrefixLower.length);
          const updatedDescendant = parseLocationHierarchy(`${cleanFullName} › ${suffix}`);
          renameMap.set(child.name.trim().toLowerCase(), updatedDescendant.canonicalName);
        }
      });

      if (activeBranchFilter) {
        const mappedBranch = renameMap.get(activeBranchFilter.trim().toLowerCase());
        if (mappedBranch) {
          setActiveBranchFilter(mappedBranch);
        }
      }

      let itemsModified = false;
      const updatedItems = session.items.map((item) => {
        let changed = false;
        let nextLocation = item.location;
        if (item.location) {
          const mappedLoc = renameMap.get(item.location.trim().toLowerCase());
          if (mappedLoc) {
            nextLocation = mappedLoc;
            changed = true;
          }
        }

        let nextLocationCounts = item.locationCounts;
        if (item.locationCounts) {
          const matchingKeys = Object.keys(item.locationCounts).filter((k) =>
            renameMap.has(k.trim().toLowerCase())
          );
          if (matchingKeys.length > 0) {
            const copy = { ...item.locationCounts };
            matchingKeys.forEach((k) => {
              const targetNewName = renameMap.get(k.trim().toLowerCase())!;
              if (k !== targetNewName) {
                copy[targetNewName] = (copy[targetNewName] || 0) + (copy[k] || 0);
                delete copy[k];
              }
            });
            nextLocationCounts = copy;
            changed = true;
          }
        }

        if (changed) {
          itemsModified = true;
          return {
            ...item,
            location: nextLocation,
            locationCounts: nextLocationCounts,
          };
        }
        return item;
      });

      const updatedHistory = session.history.map((h) => {
        if (!h.location) return h;
        const mappedLoc = renameMap.get(h.location.trim().toLowerCase());
        return mappedLoc ? { ...h, location: mappedLoc } : h;
      });

      if (itemsModified) {
        onUpdateSession({
          ...session,
          items: updatedItems,
          history: updatedHistory,
          updatedAt: new Date().toISOString(),
        });
        if (onBulkSaveProducts) {
          onBulkSaveProducts(updatedItems);
        }
      }
    }

    setSavedLocations(loadLocations());
    setEditingLoc(null);
    soundFx.playCountConfirmed();
    showBanner(`Updated location "${cleanFullName}" (${cleanBarcode}).`, 'success');
  };

  const handleConfirmDelete = () => {
    if (!locToDelete) return;
    soundFx.playKeyClick();
    deleteLocation(locToDelete.id);

    // Also clear matching primary location from items if user deletes a location
    const targetLower = locToDelete.name.trim().toLowerCase();
    if (activeBranchFilter.trim().toLowerCase() === targetLower) {
      setActiveBranchFilter(locToDelete.parentLocationName || '');
    }
    let itemsModified = false;
    const updatedItems = session.items.map((item) => {
      let changed = false;
      let nextLoc = item.location;
      if (item.location && item.location.trim().toLowerCase() === targetLower) {
        nextLoc = undefined;
        changed = true;
      }
      if (changed) {
        itemsModified = true;
        return { ...item, location: nextLoc };
      }
      return item;
    });

    if (itemsModified) {
      onUpdateSession({
        ...session,
        items: updatedItems,
        updatedAt: new Date().toISOString(),
      });
      if (onBulkSaveProducts) {
        onBulkSaveProducts(updatedItems);
      }
    }

    // Ensure any remaining saved entries with same name are removed
    const remaining = loadLocations().filter(
      (l) => l.name.trim().toLowerCase() !== targetLower
    );
    saveLocations(remaining);
    setSavedLocations(remaining);
    showBanner(`Deleted location "${locToDelete.name}".`, 'success');
    setLocToDelete(null);
  };

  const selectedParentDepth = parentLocationInput
    ? splitLocationSegments(parentLocationInput).length
    : 0;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col select-none">
      <AppTopBar
        title="Locations"
        companyLogo={companyLogo}
        onBack={onBack}
      />

      <main className="flex-1 max-w-4xl w-full mx-auto px-3.5 sm:px-6 pt-5 pb-10 space-y-5">
        {banner && (
          <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
            <div
              className={`px-4 py-3.5 rounded-2xl border shadow-2xl shadow-black/80 backdrop-blur-md flex items-center justify-between gap-2.5 text-xs font-bold ${
                banner.type === 'success'
                  ? 'bg-slate-900/95 border-emerald-500/50 text-emerald-200'
                  : 'bg-slate-900/95 border-rose-500/50 text-rose-200'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {banner.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                )}
                <span className="leading-snug">{banner.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setBanner(null)}
                className="text-xs opacity-75 hover:opacity-100 cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* Scannable Location Barcode Sheet (Printable / Scannable On-Screen) */}
        {showPrintSheet && allLocations.length > 0 && (
          <section className="bg-slate-900 border border-amber-500/40 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4 shadow-xl">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-amber-400 block">
                  Shelf &amp; Area Barcode Labels
                </span>
                <h2 className="text-base sm:text-lg font-extrabold text-white">
                  Scannable Location Codes
                </h2>
                <p className="text-xs text-slate-400">
                  Scan any location barcode below while in the Count Inventory scanner to switch your active counting location.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportPdf}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5 cursor-pointer shadow-md shadow-amber-500/20"
                >
                  <FileDown className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>Export PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Sheet</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowPrintSheet(false)}
                  className="min-h-[40px] px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
              {allLocations.map((loc) => {
                const assignedProducts =
                  locationProductsMap[loc.name.trim().toLowerCase()] || [];
                const hasAssigned = assignedProducts.length > 0;
                const isPopupActive = popupLocation?.id === loc.id;

                return (
                  <div
                    key={loc.id}
                    onClick={() => openLocationProductsPopup(loc, hasAssigned)}
                    className={`p-3 rounded-2xl bg-slate-950 border flex flex-col justify-between gap-2.5 transition-all ${
                      hasAssigned
                        ? isPopupActive
                          ? 'cursor-pointer border-amber-400 ring-2 ring-amber-400/50'
                          : 'cursor-pointer border-slate-800 hover:border-amber-400/60'
                        : 'border-slate-800'
                    }`}
                    title={
                      hasAssigned
                        ? `Click to view ${assignedProducts.length} assigned ${
                            assignedProducts.length === 1 ? 'product' : 'products'
                          }`
                        : undefined
                    }
                  >
                    <LocationBarcodeCard
                      barcode={loc.barcode}
                      locationName={loc.name}
                      description={loc.description}
                    />
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Section 1: Create New Location or Sub-Location (4-Level Hierarchy) */}
        <section
          ref={createFormSectionRef}
          className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4 shadow-md"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-amber-400 block">
                4-Level Location Hierarchy &bull; Level 1 Main &rsaquo; Level 2 Sub &rsaquo; Level 3 Sub-Sub &rsaquo; Level 4 Bin
              </span>
              <h2 className="text-base sm:text-lg font-extrabold text-white mt-0.5">
                {parentLocationInput
                  ? `Add Level ${selectedParentDepth + 1} Sub-Location under "${parentLocationInput}"`
                  : 'Add a New Location or Sub-Location (Up to 4 Levels)'}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Organize up to 4 levels deep (e.g., <span className="font-mono text-slate-300">Walk-In Cooler &rsaquo; Door 1 &rsaquo; Shelf A &rsaquo; Bin 2</span>). Every level gets its own scannable barcode and inherits its parent&apos;s Sales Floor setting.
              </p>
            </div>
            {parentLocationInput && (
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setParentLocationInput('');
                }}
                className="self-start sm:self-center px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
                <span>Switch to Level 1 Main Location</span>
              </button>
            )}
          </div>

          <form onSubmit={handleCreateLocation} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              {/* Parent Location Selector (Optional — Levels 1, 2, or 3) */}
              <div>
                <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5 mb-1.5">
                  <MapPin className="w-3.5 h-3.5 text-sky-400" />
                  <span>Parent Location (Levels 1–3)</span>
                </label>
                <select
                  value={parentLocationInput}
                  onChange={(e) => {
                    soundFx.playKeyClick();
                    const nextParentName = e.target.value;
                    setParentLocationInput(nextParentName);
                    if (nextParentName) {
                      const parentObj = eligibleParentLocations.find(
                        (l) => l.name.trim().toLowerCase() === nextParentName.trim().toLowerCase()
                      );
                      if (parentObj) {
                        setIsSalesFloorInput(Boolean(parentObj.isSalesFloor));
                      }
                    }
                  }}
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs sm:text-sm font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                >
                  <option value="">— Level 1 Main Location (Top-Level) —</option>
                  {eligibleParentLocations.map((parentLoc) => {
                    const pDepth = getLocationDepth(parentLoc);
                    const indentPrefix = pDepth > 0 ? `${'↳'.repeat(pDepth)} ` : '';
                    return (
                      <option key={parentLoc.id} value={parentLoc.name}>
                        {indentPrefix}[L{pDepth + 1}] {parentLoc.name}
                        {parentLoc.isSalesFloor ? ' (Sales Floor)' : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              {/* Location / Sub-Location Name */}
              <div>
                <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5 mb-1.5">
                  <MapPin className="w-3.5 h-3.5 text-amber-400" />
                  <span>
                    {parentLocationInput
                      ? `Level ${selectedParentDepth + 1} Sub-Location Name *`
                      : 'Level 1 Location Name *'}
                  </span>
                </label>
                <input
                  ref={nameInputRef}
                  type="text"
                  value={nameInput}
                  onChange={(e) => {
                    const val = e.target.value;
                    setNameInput(val);
                  }}
                  placeholder={
                    selectedParentDepth === 0
                      ? 'e.g. Walk-In Cooler, Aisle 1, Backroom...'
                      : selectedParentDepth === 1
                      ? 'e.g. Door 1, Bay A, Rack 2...'
                      : selectedParentDepth === 2
                      ? 'e.g. Shelf A, Row 3, Middle Tier...'
                      : 'e.g. Bin 2, Slot B, Left Tray...'
                  }
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-semibold text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                />
                {(parentLocationInput || nameInput.trim()) && (
                  <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                    <span className="text-[11px] font-mono text-slate-400">Path:</span>
                    <LocationBreadcrumb
                      locationPath={
                        parentLocationInput
                          ? formatSubLocationPath(
                              parentLocationInput,
                              nameInput.trim() || '...'
                            )
                          : nameInput.trim()
                      }
                      size="sm"
                    />
                  </div>
                )}
              </div>

              {/* Location Scannable Barcode */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <Scan className="w-3.5 h-3.5 text-amber-400" />
                    <span>Barcode / Scan Code</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      setBarcodeInput(
                        generateLocationBarcode(
                          nameInput || 'AREA',
                          allLocations,
                          parentLocationInput || undefined
                        )
                      );
                    }}
                    className="text-[11px] font-semibold text-amber-400 hover:text-amber-300 flex items-center gap-1 cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>Auto-Generate</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={barcodeInput}
                    onChange={(e) => setBarcodeInput(e.target.value)}
                    placeholder={
                      nameInput.trim()
                        ? `Auto: ${generateLocationBarcode(
                            nameInput,
                            allLocations,
                            parentLocationInput || undefined
                          )}`
                        : 'Scan shelf barcode or leave blank...'
                    }
                    className="flex-1 px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono font-bold text-amber-400 placeholder-slate-500 focus:outline-none focus:border-amber-400"
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3">
              <div className="flex-1">
                <label className="text-xs font-bold text-slate-200 block mb-1.5">
                  Description / Notes (Optional)
                </label>
                <input
                  type="text"
                  value={descriptionInput}
                  onChange={(e) => setDescriptionInput(e.target.value)}
                  placeholder="e.g. North wall shelving unit, top rack..."
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                />
              </div>

              {/* Sales Floor Checkmark Toggle */}
              <button
                type="button"
                role="checkbox"
                aria-checked={isSalesFloorInput}
                onClick={() => {
                  soundFx.playKeyClick();
                  setIsSalesFloorInput((prev) => !prev);
                }}
                className={`px-3.5 py-2.5 rounded-xl font-bold text-xs flex items-center gap-2 transition-all cursor-pointer shrink-0 border ${
                  isSalesFloorInput
                    ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                    : 'bg-slate-950 border-slate-700 text-slate-300 hover:text-white'
                }`}
                title="When checked, counting products below shelf capacity in this location automatically adds them to the Shelf Replenishment list"
              >
                <span
                  className={`w-4 h-4 rounded flex items-center justify-center border transition-colors ${
                    isSalesFloorInput
                      ? 'bg-emerald-500 border-emerald-400 text-slate-950'
                      : 'bg-slate-900 border-slate-500 text-transparent'
                  }`}
                >
                  <Check className="w-3 h-3 stroke-[3]" />
                </span>
                <span>Sales Floor Location</span>
              </button>

              <button
                type="submit"
                className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-black text-xs sm:text-sm flex items-center justify-center gap-2 transition-all cursor-pointer shadow-lg shadow-amber-500/20 shrink-0"
              >
                <Plus className="w-4 h-4 stroke-[2.5]" />
                <span>
                  {parentLocationInput
                    ? `Add Level ${selectedParentDepth + 1} Sub-Location`
                    : 'Add Level 1 Location'}
                </span>
              </button>
            </div>
          </form>
        </section>

        {/* Section 1.5: Product Locations Backup & Restore */}
        <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl overflow-hidden shadow-md">
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              setShowBackupPanel((prev) => !prev);
            }}
            className="w-full px-4 sm:px-6 py-3.5 sm:py-4 flex items-center justify-between gap-3 text-left hover:bg-slate-800/40 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-extrabold text-white">
                  Product Locations Backup &amp; Restore
                </h2>
                <p className="text-xs text-slate-400 truncate">
                  {allLocations.length} saved location{allLocations.length === 1 ? '' : 's'} &middot;{' '}
                  {assignedProductsCount} product{assignedProductsCount === 1 ? '' : 's'} with assigned locations
                  {locationSnapshots.length > 0
                    ? ` · ${locationSnapshots.length} snapshot${locationSnapshots.length === 1 ? '' : 's'}`
                    : ''}
                </p>
              </div>
            </div>
            <ChevronDown
              className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${
                showBackupPanel ? 'rotate-180 text-amber-400' : ''
              }`}
            />
          </button>

          {showBackupPanel && (
            <div className="px-4 sm:px-6 pb-5 pt-1 border-t border-slate-800/80 space-y-4">
              <p className="text-xs text-slate-400 leading-relaxed pt-2">
                Export or restore all shelf &amp; aisle locations, hierarchy levels, location barcodes, Sales Floor flags, and per-SKU product location assignments without changing prices, costs, or stock counts. Saved locations are also included automatically in Full &amp; Google Drive backups.
              </p>

              {/* Export & Quick Snapshot Actions */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadLocationsBackup}
                  disabled={isBackingUpLocations}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer transition-colors shadow-sm"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{isBackingUpLocations ? 'Exporting...' : 'Download Locations (.json)'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleShareLocationsBackup}
                  disabled={isBackingUpLocations}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-amber-500/35 text-amber-300 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Share / Save to Phone</span>
                </button>
                <button
                  type="button"
                  onClick={handleSaveLocationSnapshot}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-emerald-500/35 text-emerald-300 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <History className="w-3.5 h-3.5" />
                  <span>Save On-Device Snapshot</span>
                </button>
              </div>

              {/* Restore from File */}
              <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-slate-200 flex items-center gap-2">
                    <Upload className="w-4 h-4 text-emerald-400" />
                    <span>Restore Locations from Backup (.json)</span>
                  </span>
                  <div className="flex items-center gap-3 text-xs">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="radio"
                        name="locRestoreMode"
                        value="merge"
                        checked={locRestoreMode === 'merge'}
                        onChange={() => setLocRestoreMode('merge')}
                        className="text-emerald-500"
                      />
                      <span className="text-emerald-400 font-semibold">Merge (Safe)</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="radio"
                        name="locRestoreMode"
                        value="replace"
                        checked={locRestoreMode === 'replace'}
                        onChange={() => setLocRestoreMode('replace')}
                        className="text-rose-500"
                      />
                      <span className="text-slate-400">Replace</span>
                    </label>
                  </div>
                </div>

                <label className="block w-full px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 hover:border-emerald-400 text-xs text-slate-200 font-mono text-center cursor-pointer transition-colors">
                  <span>
                    {isRestoringLocations
                      ? 'Restoring product locations...'
                      : 'Choose Locations or Full Database .json Backup'}
                  </span>
                  <input
                    type="file"
                    accept=".json"
                    onChange={handleLocationsFileRestore}
                    disabled={isRestoringLocations}
                    className="hidden"
                  />
                </label>
              </div>

              {/* Recent On-Device Snapshots */}
              {locationSnapshots.length > 0 && (
                <div className="space-y-2">
                  <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-slate-400 block">
                    Recent On-Device Snapshots (Up to 5)
                  </span>
                  <div className="space-y-2">
                    {locationSnapshots.map((snap) => (
                      <div
                        key={snap.id}
                        className="px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <span className="text-xs font-bold text-slate-200 block truncate">
                            {snap.label}
                          </span>
                          <span className="text-[11px] text-slate-400 font-mono">
                            {new Date(snap.createdAt).toLocaleString([], {
                              month: 'short',
                              day: 'numeric',
                              hour: 'numeric',
                              minute: '2-digit',
                            })}{' '}
                            &middot; {snap.totalLocations} locs &middot; {snap.totalAssignedProducts} products
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleRestoreSnapshot(snap)}
                            disabled={isRestoringLocations}
                            className="px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 font-bold text-xs cursor-pointer transition-colors"
                          >
                            Restore ({locRestoreMode === 'merge' ? 'Merge' : 'Replace'})
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteSnapshot(snap.id)}
                            className="p-1.5 rounded-lg bg-slate-900 hover:bg-rose-500/20 border border-slate-800 hover:border-rose-500/35 text-slate-400 hover:text-rose-300 cursor-pointer transition-colors"
                            title="Delete snapshot"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Section 2: Saved & Catalog Locations List */}
        <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4 shadow-md">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-extrabold text-white flex items-center gap-2">
                <MapPin className="w-4 h-4 text-amber-400" />
                <span>
                  All Locations &amp; Sub-Locations ({filteredLocations.length}
                  {filteredLocations.length !== allLocations.length
                    ? ` of ${allLocations.length}`
                    : ''}
                  )
                </span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Click any breadcrumb segment below to filter by that location branch (<span className="font-mono text-slate-300">L1 &gt; L2 &gt; L3 &gt; L4</span>).
              </p>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
              <div className="relative flex-1 sm:w-60">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search any level or barcode..."
                  className="w-full pl-8 pr-8 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {allLocations.length > 0 && (
                <button
                  type="button"
                  onClick={handleExportPdf}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-md shadow-amber-500/20 shrink-0"
                >
                  <FileDown className="w-4 h-4 stroke-[2.5]" />
                  <span>Export to PDF</span>
                </button>
              )}
            </div>
          </div>

          {/* Top Filter Bar: Interactive 4-Level Breadcrumb Navigation */}
          {allLocations.length > 0 && (
            <div className="p-3 rounded-2xl bg-slate-950/90 border border-slate-800/90 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                  <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-slate-400 shrink-0">
                    Hierarchy Path:
                  </span>
                  <LocationBreadcrumb
                    locationPath={activeBranchFilter}
                    activeBranchFilter={activeBranchFilter}
                    onSelectBranch={setActiveBranchFilter}
                    showRoot
                    size="sm"
                  />
                </div>

                {activeBranchFilter && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    {splitLocationSegments(activeBranchFilter).length < MAX_LOCATION_LEVELS && (
                      <button
                        type="button"
                        onClick={() => {
                          const match = allLocations.find(
                            (l) =>
                              l.name.trim().toLowerCase() ===
                              activeBranchFilter.trim().toLowerCase()
                          );
                          if (match) {
                            handleStartAddSubLocation(match);
                          } else {
                            setParentLocationInput(activeBranchFilter);
                            createFormSectionRef.current?.scrollIntoView({
                              behavior: 'smooth',
                              block: 'start',
                            });
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-sky-300 font-bold text-xs flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3 h-3 stroke-[2.5]" />
                        <span>
                          Add L{splitLocationSegments(activeBranchFilter).length + 1} Here
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setActiveBranchFilter('');
                      }}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white font-semibold text-xs flex items-center gap-1 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                      <span>Clear Branch</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-2 border-t border-slate-800/70">
                <label className="text-[11px] font-mono font-bold uppercase tracking-wider text-slate-400 shrink-0">
                  Filter by Location:
                </label>
                <select
                  value={activeBranchFilter}
                  onChange={(e) => {
                    soundFx.playKeyClick();
                    setActiveBranchFilter(e.target.value);
                  }}
                  className="flex-1 sm:max-w-md px-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                >
                  <option value="">— All Locations ({allLocations.length}) —</option>
                  {allLocations.map((loc) => {
                    const locDepth = getLocationDepth(loc);
                    const indentPrefix = locDepth > 0 ? `${'↳'.repeat(locDepth)} ` : '';
                    const childSubCount =
                      subLocationCountsByParent[loc.name.trim().toLowerCase()] || 0;
                    return (
                      <option key={loc.id} value={loc.name}>
                        {indentPrefix}[L{locDepth + 1}] {loc.name}
                        {childSubCount > 0 ? ` (${childSubCount})` : ''}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>
          )}

          {filteredLocations.length === 0 ? (
            <div className="py-12 px-4 text-center space-y-2 bg-slate-950/50 rounded-2xl border border-slate-800/80">
              <MapPin className="w-9 h-9 text-slate-600 mx-auto" />
              <p className="text-sm font-bold text-white">No Locations Found</p>
              <p className="text-xs text-slate-400 max-w-sm mx-auto">
                {allLocations.length === 0
                  ? 'Add your first warehouse aisle, shelf, or bin location above to start scanning and organizing stock by location.'
                  : 'No locations match your active search or breadcrumb branch filter.'}
              </p>
              {activeBranchFilter && (
                <button
                  type="button"
                  onClick={() => setActiveBranchFilter('')}
                  className="mt-2 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-amber-300 cursor-pointer"
                >
                  Show All Locations
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-800/80 border border-slate-800 rounded-2xl overflow-hidden bg-slate-950/50">
              {filteredLocations.map((loc) => {
                const depth = getLocationDepth(loc);
                const levelNumber = depth + 1;
                const isSubLocation = depth > 0;
                const canAddChild = depth < MAX_LOCATION_LEVELS - 1;
                const subCount = subLocationCountsByParent[loc.name.trim().toLowerCase()] || 0;
                const metrics = locationMetrics[loc.name.trim().toLowerCase()] || {
                  assignedSkus: 0,
                  scannedSkus: 0,
                  scannedUnits: 0,
                  expectedUnits: 0,
                };
                const isEditingThis = editingLoc?.id === loc.id;

                if (isEditingThis) {
                  // Compute max descendant depth below this location so we don't exceed 4 levels
                  const locPrefixLower = `${loc.name.trim().toLowerCase()} › `;
                  let maxDescendantExtraDepth = 0;
                  allLocations.forEach((other) => {
                    if (other.name.trim().toLowerCase().startsWith(locPrefixLower)) {
                      const extra = Math.max(0, getLocationDepth(other) - depth);
                      if (extra > maxDescendantExtraDepth) {
                        maxDescendantExtraDepth = extra;
                      }
                    }
                  });
                  const maxAllowedParentDepth =
                    MAX_LOCATION_LEVELS - 2 - maxDescendantExtraDepth;

                  return (
                    <form
                      key={loc.id}
                      onSubmit={handleSaveEdit}
                      className="p-4 bg-slate-900/90 space-y-3"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-extrabold text-amber-400 uppercase font-mono">
                          Editing Level {levelNumber} {isSubLocation ? 'Sub-Location' : 'Location'}: {loc.name}
                        </span>
                        <button
                          type="button"
                          onClick={() => setEditingLoc(null)}
                          className="text-xs text-slate-400 hover:text-white cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                        <div>
                          <label className="text-[11px] font-bold text-slate-300 block mb-1">
                            Parent Location (Up to Level {maxAllowedParentDepth + 1})
                          </label>
                          <select
                            value={editParentLocation}
                            onChange={(e) => {
                              const nextParent = e.target.value;
                              setEditParentLocation(nextParent);
                              if (nextParent) {
                                const parentObj = eligibleParentLocations.find(
                                  (l) =>
                                    l.name.trim().toLowerCase() === nextParent.trim().toLowerCase()
                                );
                                if (parentObj) {
                                  setEditIsSalesFloor(Boolean(parentObj.isSalesFloor));
                                }
                              }
                            }}
                            disabled={maxAllowedParentDepth < 0}
                            className="w-full px-3 py-2 bg-slate-950 border border-slate-700 disabled:opacity-50 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                          >
                            <option value="">— Level 1 Main Location —</option>
                            {eligibleParentLocations
                              .filter(
                                (p) =>
                                  p.id !== loc.id &&
                                  !p.name.trim().toLowerCase().startsWith(locPrefixLower) &&
                                  getLocationDepth(p) <= maxAllowedParentDepth
                              )
                              .map((parentLoc) => {
                                const pDepth = getLocationDepth(parentLoc);
                                const indentPrefix = pDepth > 0 ? `${'↳'.repeat(pDepth)} ` : '';
                                return (
                                  <option key={parentLoc.id} value={parentLoc.name}>
                                    {indentPrefix}[L{pDepth + 1}] {parentLoc.name}
                                  </option>
                                );
                              })}
                          </select>
                        </div>

                        <div>
                          <label className="text-[11px] font-bold text-slate-300 block mb-1">
                            {editParentLocation ? 'Sub-Location Name *' : 'Location Name *'}
                          </label>
                          <input
                            type="text"
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400"
                          />
                        </div>

                        <div>
                          <label className="text-[11px] font-bold text-slate-300 block mb-1">
                            Location Barcode
                          </label>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={editBarcode}
                              onChange={(e) => setEditBarcode(e.target.value)}
                              className="flex-1 px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono font-bold text-amber-400 focus:outline-none focus:border-amber-400"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="text-[11px] font-bold text-slate-300 block mb-1">
                            Description / Notes
                          </label>
                          <input
                            type="text"
                            value={editDescription}
                            onChange={(e) => setEditDescription(e.target.value)}
                            placeholder="Optional notes..."
                            className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white focus:outline-none focus:border-amber-400"
                          />
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={editIsSalesFloor}
                          onClick={() => {
                            soundFx.playKeyClick();
                            setEditIsSalesFloor((prev) => !prev);
                          }}
                          className={`px-3 py-1.5 rounded-xl font-bold text-xs flex items-center gap-2 transition-all cursor-pointer border ${
                            editIsSalesFloor
                              ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                              : 'bg-slate-950 border-slate-700 text-slate-300 hover:text-white'
                          }`}
                        >
                          <span
                            className={`w-4 h-4 rounded flex items-center justify-center border transition-colors ${
                              editIsSalesFloor
                                ? 'bg-emerald-500 border-emerald-400 text-slate-950'
                                : 'bg-slate-900 border-slate-500 text-transparent'
                            }`}
                          >
                            <Check className="w-3 h-3 stroke-[3]" />
                          </span>
                          <span>Sales Floor Location</span>
                        </button>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingLoc(null)}
                            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            className="px-4 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5 cursor-pointer"
                          >
                            <Save className="w-3.5 h-3.5" />
                            <span>Save Changes</span>
                          </button>
                        </div>
                      </div>
                    </form>
                  );
                }

                const indentClass =
                  depth === 0
                    ? ''
                    : depth === 1
                    ? 'pl-6 sm:pl-9 bg-slate-950/75'
                    : depth === 2
                    ? 'pl-10 sm:pl-14 bg-slate-950/90'
                    : 'pl-14 sm:pl-20 bg-slate-950';

                const assignedProducts =
                  locationProductsMap[loc.name.trim().toLowerCase()] || [];
                const hasAssignedProducts = assignedProducts.length > 0;
                const isPopupActive =
                  hasAssignedProducts && popupLocation?.id === loc.id;

                return (
                  <div
                    key={loc.id}
                    className={`p-3.5 sm:p-4 hover:bg-slate-900/60 transition-colors flex flex-col gap-3.5 ${indentClass}`}
                  >
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3.5">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          {isSubLocation && (
                            <span
                              className="font-mono text-xs font-bold text-sky-400"
                              aria-hidden="true"
                            >
                              {'↳'.repeat(depth)}
                            </span>
                          )}

                          <LocationBreadcrumb
                            locationPath={loc.name}
                            activeBranchFilter={activeBranchFilter}
                            onSelectBranch={setActiveBranchFilter}
                          />

                          <button
                            type="button"
                            onClick={() =>
                              openLocationProductsPopup(loc, hasAssignedProducts)
                            }
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border font-mono text-xs font-bold transition-all ${
                              hasAssignedProducts
                                ? isPopupActive
                                  ? 'bg-amber-500 text-slate-950 border-amber-400 cursor-pointer shadow-sm'
                                  : 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/30 hover:border-amber-400 text-amber-300 cursor-pointer'
                                : 'bg-amber-500/15 border-amber-500/30 text-amber-300 cursor-default'
                            }`}
                            title={
                              hasAssignedProducts
                                ? `Click to view ${assignedProducts.length} assigned ${
                                    assignedProducts.length === 1 ? 'product' : 'products'
                                  }`
                                : 'No products currently assigned to this location'
                            }
                          >
                            <Scan className="w-3 h-3" />
                            <span>{loc.barcode}</span>
                          </button>

                          {/* 1-Tap Sales Floor Checkmark */}
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={Boolean(loc.isSalesFloor)}
                            onClick={() => handleToggleSalesFloor(loc)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer border ${
                              loc.isSalesFloor
                                ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                                : 'bg-slate-900/90 border-slate-800 hover:bg-slate-800 text-slate-300 hover:text-white'
                            }`}
                            title="Set as Sales Floor location (auto-adds products counted below shelf capacity to Shelf Replenishment)"
                          >
                            <span
                              className={`w-3.5 h-3.5 rounded flex items-center justify-center border transition-colors ${
                                loc.isSalesFloor
                                  ? 'bg-emerald-500 border-emerald-400 text-slate-950'
                                  : 'bg-slate-950 border-slate-500 text-transparent'
                              }`}
                            >
                              <Check className="w-2.5 h-2.5 stroke-[3]" />
                            </span>
                            <span>Sales Floor</span>
                          </button>

                          {canAddChild && (
                            <button
                              type="button"
                              onClick={() => handleStartAddSubLocation(loc)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-sky-300 font-bold text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
                              title={`Add a Level ${levelNumber + 1} sub-location under ${loc.name}`}
                            >
                              <Plus className="w-3 h-3 stroke-[2.5]" />
                              <span>
                                {levelNumber === 1
                                  ? 'Sub-Location'
                                  : `Sub (L${levelNumber + 1})`}
                              </span>
                            </button>
                          )}
                        </div>

                        {loc.description && (
                          <p className="text-xs text-slate-400">{loc.description}</p>
                        )}

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-slate-400 pt-0.5 tabular-nums">
                          {subCount > 0 && (
                            <>
                              <span className="text-sky-300 font-bold">
                                {subCount} {subCount === 1 ? 'Child Location' : 'Child Locations'}
                              </span>
                              <span aria-hidden="true">&bull;</span>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              openLocationProductsPopup(loc, hasAssignedProducts)
                            }
                            className={`inline-flex items-center gap-1 ${
                              hasAssignedProducts
                                ? 'cursor-pointer hover:text-amber-300 underline decoration-dotted underline-offset-2'
                                : 'cursor-default'
                            }`}
                          >
                            <Package className="w-3 h-3 text-slate-500" />
                            <span>Assigned SKUs:</span>
                            <strong className="text-slate-200">{metrics.assignedSkus}</strong>
                          </button>
                          <span aria-hidden="true">&bull;</span>
                          <span>
                            Scanned in Location:{' '}
                            <strong className="text-emerald-400">
                              {metrics.scannedUnits.toLocaleString()} units
                            </strong>{' '}
                            ({metrics.scannedSkus} {metrics.scannedSkus === 1 ? 'SKU' : 'SKUs'})
                          </span>
                        </div>
                      </div>

                      {/* Scannable Barcode with Location Text Below — Clickable when products are assigned */}
                      <div
                        onClick={() =>
                          openLocationProductsPopup(loc, hasAssignedProducts)
                        }
                        role={hasAssignedProducts ? 'button' : undefined}
                        tabIndex={hasAssignedProducts ? 0 : undefined}
                        onKeyDown={(e) => {
                          if (
                            hasAssignedProducts &&
                            (e.key === 'Enter' || e.key === ' ')
                          ) {
                            e.preventDefault();
                            openLocationProductsPopup(loc, hasAssignedProducts);
                          }
                        }}
                        title={
                          hasAssignedProducts
                            ? `Click to view ${assignedProducts.length} assigned ${
                                assignedProducts.length === 1 ? 'product' : 'products'
                              }`
                            : undefined
                        }
                        className={`w-full md:w-56 shrink-0 rounded-xl transition-all ${
                          hasAssignedProducts
                            ? isPopupActive
                              ? 'cursor-pointer ring-2 ring-amber-400 shadow-lg shadow-amber-500/10'
                              : 'cursor-pointer hover:ring-2 hover:ring-amber-400/70'
                            : ''
                        }`}
                      >
                        <LocationBarcodeCard
                          barcode={loc.barcode}
                          locationName={loc.name}
                          compact
                        />
                      </div>

                      <div className="flex items-center gap-2 self-end md:self-center shrink-0">
                        <button
                          type="button"
                          onClick={() => handleStartEdit(loc)}
                          className="min-h-[40px] min-w-[40px] p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-amber-400 border border-slate-700 flex items-center justify-center transition-colors cursor-pointer"
                          title="Edit Location"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setLocToDelete(loc);
                          }}
                          className="min-h-[40px] min-w-[40px] p-2 rounded-xl bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 border border-slate-700 hover:border-rose-500/30 flex items-center justify-center transition-colors cursor-pointer"
                          title="Delete Location"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </main>

      {/* Assigned Products Popup Card Modal */}
      {popupLocation && (() => {
        const locKeyLower = popupLocation.name.trim().toLowerCase();
        const assignedProducts = locationProductsMap[locKeyLower] || [];
        const q = normalizeSearchQuery(popupSearchQuery);
        const filteredAssignedProducts = q
          ? assignedProducts.filter(
              (item) =>
                matchesSearch(item.name, q) ||
                matchesSearch(item.sku, q) ||
                matchesSearch(item.vendorSku, q) ||
                matchesSearch(item.category, q) ||
                matchesSearch(item.location, q)
            )
          : assignedProducts;

        const totalExpectedUnits = assignedProducts.reduce(
          (sum, item) => sum + (Number(item.expectedQty) || 0),
          0
        );
        const totalCountedUnits = assignedProducts.reduce((sum, item) => {
          const locSpecificCount =
            item.locationCounts &&
            Object.entries(item.locationCounts).find(
              ([k]) => k.trim().toLowerCase() === locKeyLower
            )?.[1];
          const qty =
            locSpecificCount !== undefined
              ? Number(locSpecificCount) || 0
              : Number(item.countedQty) || 0;
          return sum + qty;
        }, 0);

        return (
          <div
            onClick={() => {
              soundFx.playKeyClick();
              setPopupLocation(null);
            }}
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-label={`Products assigned to ${popupLocation.name}`}
              className="bg-slate-900 border border-slate-700/90 rounded-2xl sm:rounded-3xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-2xl overflow-hidden"
            >
              {/* Popup Card Header */}
              <div className="p-4 sm:p-5 border-b border-slate-800 bg-slate-950/80 flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono text-xs font-bold">
                      <Scan className="w-3.5 h-3.5" />
                      <span>{popupLocation.barcode}</span>
                    </span>
                    {popupLocation.isSalesFloor && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[11px] font-bold">
                        <Check className="w-3 h-3 stroke-[3]" />
                        <span>Sales Floor</span>
                      </span>
                    )}
                    <span className="text-xs font-mono text-slate-400">
                      {assignedProducts.length}{' '}
                      {assignedProducts.length === 1 ? 'Assigned Product' : 'Assigned Products'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Package className="w-4 h-4 text-amber-400 shrink-0" />
                    <h3 className="text-base sm:text-lg font-extrabold text-white break-words">
                      {popupLocation.name}
                    </h3>
                  </div>
                  {popupLocation.description && (
                    <p className="text-xs text-slate-400">{popupLocation.description}</p>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setPopupLocation(null);
                  }}
                  className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition-colors cursor-pointer shrink-0"
                  title="Close popup"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Summary Metrics + Search Bar */}
              <div className="px-4 sm:px-5 py-3 bg-slate-900/90 border-b border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex items-center gap-3 flex-wrap text-xs font-mono tabular-nums">
                  <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300">
                    SKUs: <strong className="text-white">{assignedProducts.length}</strong>
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300">
                    On-Hand Units:{' '}
                    <strong className="text-white">{totalExpectedUnits.toLocaleString()}</strong>
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">
                    Counted Units:{' '}
                    <strong className="text-emerald-400">
                      {totalCountedUnits.toLocaleString()}
                    </strong>
                  </span>
                </div>

                {assignedProducts.length > 3 && (
                  <div className="relative w-full sm:w-56">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={popupSearchQuery}
                      onChange={(e) => setPopupSearchQuery(e.target.value)}
                      placeholder="Filter assigned products..."
                      className="w-full pl-8 pr-7 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                    />
                    {popupSearchQuery && (
                      <button
                        type="button"
                        onClick={() => setPopupSearchQuery('')}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Scrollable Product List */}
              <div className="flex-1 overflow-y-auto divide-y divide-slate-800/80 bg-slate-950/50">
                {filteredAssignedProducts.length === 0 ? (
                  <div className="py-10 px-4 text-center text-xs text-slate-400">
                    No assigned products match &ldquo;{popupSearchQuery}&rdquo;.
                  </div>
                ) : (
                  filteredAssignedProducts.map((item) => {
                    const locSpecificCount =
                      item.locationCounts &&
                      Object.entries(item.locationCounts).find(
                        ([k]) => k.trim().toLowerCase() === locKeyLower
                      )?.[1];
                    const displayedCounted =
                      locSpecificCount !== undefined ? locSpecificCount : item.countedQty;

                    return (
                      <div
                        key={item.id}
                        className="px-4 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-slate-900/70 transition-colors"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs sm:text-sm font-bold text-white break-words">
                              {item.name}
                            </span>
                            {item.size && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px] font-semibold">
                                {item.size}
                              </span>
                            )}
                            {item.location &&
                              item.location.trim().toLowerCase() !== locKeyLower && (
                                <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[10px] font-bold">
                                  {item.location}
                                </span>
                              )}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono text-slate-400 mt-1">
                            <span>
                              SKU: <strong className="text-amber-300">{item.sku}</strong>
                            </span>
                            {item.vendorSku && (
                              <span>
                                Vendor SKU:{' '}
                                <strong className="text-slate-300">{item.vendorSku}</strong>
                              </span>
                            )}
                            {item.category && (
                              <span>
                                Dept: <strong className="text-slate-300">{item.category}</strong>
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2.5 self-end sm:self-center shrink-0 font-mono text-xs tabular-nums">
                          <div className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-300">
                            On-Hand: <strong className="text-white">{item.expectedQty}</strong>
                          </div>
                          <div className="px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">
                            Counted:{' '}
                            <strong className="text-emerald-400">{displayedCounted}</strong>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Popup Card Footer */}
              <div className="p-3.5 sm:px-5 border-t border-slate-800 bg-slate-950/90 flex items-center justify-between gap-2">
                {onOpenCountAtLocation ? (
                  <button
                    type="button"
                    onClick={() => {
                      const targetName = popupLocation.name;
                      soundFx.playKeyClick();
                      setPopupLocation(null);
                      onOpenCountAtLocation(targetName);
                    }}
                    className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <Scan className="w-3.5 h-3.5" />
                    <span>Count This Location</span>
                  </button>
                ) : (
                  <div />
                )}
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setPopupLocation(null);
                  }}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Delete Confirmation Modal */}
      {locToDelete && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-2xl">
            <div className="flex items-center gap-2.5 text-rose-400">
              <Trash2 className="w-5 h-5 shrink-0" />
              <h3 className="text-base font-bold text-white">Delete Location?</h3>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Remove location <strong className="text-white">&ldquo;{locToDelete.name}&rdquo;</strong> ({locToDelete.barcode})? Products assigned to this location will remain in your catalog with their location cleared.
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setLocToDelete(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                className="px-4 py-2 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-bold text-xs cursor-pointer"
              >
                Delete Location
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
