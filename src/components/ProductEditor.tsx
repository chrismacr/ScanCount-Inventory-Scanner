import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Pencil,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Search,
  Scan,
  Sparkles,
  Tag,
  MapPin,
  Layers,
  DollarSign,
  Package,
  FileText,
  Copy,
  ChevronRight,
  ChevronLeft,
  Save,
  Calculator,
  Table2,
  LayoutPanelLeft,
  ArrowUpDown,
  Wand2,
  X,
  List,
  ExternalLink,
  ChevronDown,
} from 'lucide-react';
import { InventoryItem, InventorySession } from '../types/inventory';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner';
import { soundFx } from '../utils/audio';
import { toTitleCase } from '../utils/textUtils';
import {
  getCombinedCategories,
  saveCustomCategory,
  getCombinedItemTypes,
  saveCustomItemType,
} from '../utils/categories';

interface ProductEditorProps {
  session: InventorySession;
  initialSelectedProduct?: InventoryItem | null;
  onSaveProduct: (updatedProduct: InventoryItem, previousSku?: string) => void;
  onBulkSaveProducts: (updatedProducts: InventoryItem[], deletedSkus?: string[]) => void;
  onDeleteProducts: (productIds: string[], skus: string[]) => void;
  onOpenCountScreen: (item: InventoryItem) => void;
  onEditProductModal?: (item: InventoryItem) => void;
  onBackToCatalog?: () => void;
}

type EditorFilter =
  | 'all'
  | 'missing_vendor_sku'
  | 'missing_location'
  | 'missing_cost'
  | 'uncategorized'
  | 'new_items';

type EditorSort = 'name' | 'sku' | 'vendorSku' | 'category' | 'location' | 'expected' | 'counted' | 'cost';

const COMMON_UNITS = [
  'ea',
  'pcs',
  'box',
  'case',
  'pk',
  'carton',
  'bag',
  'set',
  'pair',
  'lb',
  'kg',
  'pallet',
  'roll',
  'bottle',
  'meter',
];

const PRODUCT_EDITOR_FILTER_STORAGE_KEY = 'scancount_product_editor_filter_state_v1';

interface SavedProductEditorFilterState {
  editorMode: 'split' | 'grid';
  searchQuery: string;
  activeFilter: EditorFilter;
  categoryFilter: string;
  sortBy: EditorSort;
  sortDir: 'asc' | 'desc';
}

let cachedProductEditorFilterState: SavedProductEditorFilterState | null = null;

function loadSavedProductEditorFilterState(): SavedProductEditorFilterState {
  if (cachedProductEditorFilterState) return cachedProductEditorFilterState;
  try {
    const raw = sessionStorage.getItem(PRODUCT_EDITOR_FILTER_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedProductEditorFilterState>;
      cachedProductEditorFilterState = {
        editorMode: parsed.editorMode || 'split',
        searchQuery: parsed.searchQuery || '',
        activeFilter: parsed.activeFilter || 'all',
        categoryFilter: parsed.categoryFilter || 'ALL',
        sortBy: parsed.sortBy || 'name',
        sortDir: parsed.sortDir || 'asc',
      };
      return cachedProductEditorFilterState;
    }
  } catch {
    // Ignore storage read errors
  }
  return {
    editorMode: 'split',
    searchQuery: '',
    activeFilter: 'all',
    categoryFilter: 'ALL',
    sortBy: 'name',
    sortDir: 'asc',
  };
}

export function ProductEditor({
  session,
  initialSelectedProduct,
  onSaveProduct,
  onBulkSaveProducts,
  onDeleteProducts,
  onOpenCountScreen,
  onEditProductModal,
  onBackToCatalog,
}: ProductEditorProps) {
  const initialFilterState = loadSavedProductEditorFilterState();
  const [editorMode, setEditorMode] = useState<'split' | 'grid'>(() => initialFilterState.editorMode);
  const [searchQuery, setSearchQuery] = useState<string>(() => initialFilterState.searchQuery);
  const [activeFilter, setActiveFilter] = useState<EditorFilter>(() => initialFilterState.activeFilter);
  const [categoryFilter, setCategoryFilter] = useState<string>(() => initialFilterState.categoryFilter);
  const [sortBy, setSortBy] = useState<EditorSort>(() => initialFilterState.sortBy);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(() => initialFilterState.sortDir);

  useEffect(() => {
    const nextState: SavedProductEditorFilterState = {
      editorMode,
      searchQuery,
      activeFilter,
      categoryFilter,
      sortBy,
      sortDir,
    };
    cachedProductEditorFilterState = nextState;
    try {
      sessionStorage.setItem(PRODUCT_EDITOR_FILTER_STORAGE_KEY, JSON.stringify(nextState));
    } catch {
      // Ignore storage write errors
    }
  }, [editorMode, searchQuery, activeFilter, categoryFilter, sortBy, sortDir]);

  // Selected product in Split Inspector mode (null = creating new product if isCreatingNew is true)
  const [selectedItemId, setSelectedItemId] = useState<string | null>(() => {
    if (initialSelectedProduct) return initialSelectedProduct.id;
    return session.items[0]?.id || null;
  });
  const [isCreatingNew, setIsCreatingNew] = useState<boolean>(() => session.items.length === 0);
  const [mobileActiveTab, setMobileActiveTab] = useState<'list' | 'editor'>(() =>
    initialSelectedProduct ? 'editor' : 'list'
  );

  // Form state for Split Inspector (ALL fields editable)
  const [sku, setSku] = useState<string>('');
  const [caseBarcode, setCaseBarcode] = useState<string>('');
  const [vendorSku, setVendorSku] = useState<string>('');
  const [name, setName] = useState<string>('');
  const [size, setSize] = useState<string>('');
  const [category, setCategory] = useState<string>('');
  const [itemType, setItemType] = useState<string>('');
  const [location, setLocation] = useState<string>('');
  const [expectedQty, setExpectedQty] = useState<string>('0');
  const [countedQty, setCountedQty] = useState<string>('0');
  const [cost, setCost] = useState<string>('');
  const [dayPrice, setDayPrice] = useState<string>('');
  const [sellingPrice, setSellingPrice] = useState<string>('');
  const [unit, setUnit] = useState<string>('ea');
  const [unitsPerCase, setUnitsPerCase] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [isNewItem, setIsNewItem] = useState<boolean>(false);

  const [formError, setFormError] = useState<string | null>(null);
  const [formSavedBanner, setFormSavedBanner] = useState<string | null>(null);
  const [confirmDeleteSingle, setConfirmDeleteSingle] = useState<boolean>(false);
  const [isCustomCategory, setIsCustomCategory] = useState<boolean>(false);
  const [isCustomItemType, setIsCustomItemType] = useState<boolean>(false);

  // Batch tools for filtered items (without needing individual checkboxes)
  const [bulkCategory, setBulkCategory] = useState<string>('');
  const [bulkItemType, setBulkItemType] = useState<string>('');
  const [bulkLocation, setBulkLocation] = useState<string>('');
  const [bulkUnit, setBulkUnit] = useState<string>('');
  const [showBatchBar, setShowBatchBar] = useState<boolean>(false);

  // Inline Grid edits buffer: itemId -> partial InventoryItem
  const [gridEdits, setGridEdits] = useState<Record<string, Partial<InventoryItem>>>({});

  const skuInputRef = useRef<HTMLInputElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const customCategoryInputRef = useRef<HTMLInputElement | null>(null);
  const customItemTypeInputRef = useRef<HTMLInputElement | null>(null);
  const inspectorFormRef = useRef<HTMLDivElement | null>(null);

  // Unique categories & standard categories for Category Dropdowns
  const { catalogCategories, standardCategories, allCategories } = useMemo(
    () => getCombinedCategories(session.items, isCustomCategory ? undefined : category),
    [session.items, category, isCustomCategory]
  );

  // Unique item types & standard item types for Item Type Dropdowns
  const {
    catalogTypes: catalogItemTypes,
    standardTypes: standardItemTypes,
    all: allItemTypes,
  } = useMemo(
    () => getCombinedItemTypes(session.items, isCustomItemType ? undefined : itemType),
    [session.items, itemType, isCustomItemType]
  );

  const existingCategories = catalogCategories;

  const existingLocations = useMemo(() => {
    const set = new Set<string>();
    session.items.forEach((item) => {
      if (item.location && item.location.trim()) {
        set.add(item.location.trim());
      }
    });
    return Array.from(set).sort();
  }, [session.items]);

  // Sync initialSelectedProduct when passed from outside
  useEffect(() => {
    if (initialSelectedProduct) {
      setSelectedItemId(initialSelectedProduct.id);
      setIsCreatingNew(false);
      setMobileActiveTab('editor');
      setTimeout(() => {
        inspectorFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 50);
    }
  }, [initialSelectedProduct]);

  const activeItem = useMemo(() => {
    if (isCreatingNew || !selectedItemId) return null;
    return session.items.find((i) => i.id === selectedItemId) || null;
  }, [session.items, selectedItemId, isCreatingNew]);

  // Populate form whenever activeItem or isCreatingNew changes
  useEffect(() => {
    setFormError(null);
    setConfirmDeleteSingle(false);
    if (isCreatingNew) {
      setSku('');
      setCaseBarcode('');
      setVendorSku('');
      setName('');
      setSize('');
      setCategory('');
      setItemType('');
      setLocation('');
      setExpectedQty('0');
      setCountedQty('0');
      setCost('');
      setDayPrice('');
      setSellingPrice('');
      setUnit('ea');
      setUnitsPerCase('');
      setNotes('');
      setIsNewItem(true);
    } else if (activeItem) {
      setSku(activeItem.sku || '');
      setCaseBarcode(activeItem.caseBarcode || '');
      setVendorSku(activeItem.vendorSku || '');
      setName(activeItem.name || '');
      setSize(activeItem.size || '');
      setCategory(activeItem.category || '');
      setItemType(activeItem.itemType || '');
      setLocation(activeItem.location || '');
      setExpectedQty(String(activeItem.expectedQty ?? 0));
      setCountedQty(String(activeItem.countedQty ?? 0));
      setCost(activeItem.cost !== undefined ? String(activeItem.cost) : '');
      setDayPrice(activeItem.dayPrice !== undefined ? String(activeItem.dayPrice) : '');
      setSellingPrice(
        activeItem.sellingPrice !== undefined ? String(activeItem.sellingPrice) : ''
      );
      setUnit(activeItem.unit || 'ea');
      setUnitsPerCase(
        activeItem.unitsPerCase !== undefined && activeItem.unitsPerCase > 0
          ? String(activeItem.unitsPerCase)
          : ''
      );
      setNotes(activeItem.notes || '');
      setIsNewItem(!!activeItem.isNewItem);
    }
  }, [activeItem, isCreatingNew]);

  // Hardware barcode scanner support inside Product Editor
  useBarcodeScanner({
    enabled: editorMode === 'split',
    onScan: (scannedCode) => {
      const clean = scannedCode.trim();
      if (!clean) return;
      soundFx.playScanSuccess();
      const lower = clean.toLowerCase();
      const existing = session.items.find(
        (i) =>
          i.sku.toLowerCase() === lower ||
          (i.caseBarcode && i.caseBarcode.toLowerCase() === lower) ||
          (i.vendorSku && i.vendorSku.toLowerCase() === lower)
      );
      if (existing) {
        setIsCreatingNew(false);
        setSelectedItemId(existing.id);
        setMobileActiveTab('editor');
        setTimeout(() => {
          inspectorFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 50);
        setFormSavedBanner(`Loaded "${existing.name}" from scan`);
        setTimeout(() => setFormSavedBanner(null), 2500);
      } else {
        setIsCreatingNew(true);
        setSelectedItemId(null);
        setSku(clean);
        setMobileActiveTab('editor');
        setTimeout(() => {
          nameInputRef.current?.focus({ preventScroll: true });
          inspectorFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 50);
      }
    },
  });

  // Filtering
  const filteredItems = useMemo(() => {
    return session.items.filter((item) => {
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchSku = item.sku.toLowerCase().includes(q);
        const matchCase = item.caseBarcode?.toLowerCase().includes(q);
        const matchVendor = item.vendorSku?.toLowerCase().includes(q);
        const matchName = item.name.toLowerCase().includes(q);
        const matchCat = item.category?.toLowerCase().includes(q);
        const matchLoc = item.location?.toLowerCase().includes(q);
        if (!matchSku && !matchCase && !matchVendor && !matchName && !matchCat && !matchLoc) {
          return false;
        }
      }

      if (categoryFilter !== 'ALL') {
        if ((item.category || '').toLowerCase() !== categoryFilter.toLowerCase()) {
          return false;
        }
      }

      if (activeFilter === 'missing_vendor_sku') return !item.vendorSku || !item.vendorSku.trim();
      if (activeFilter === 'missing_location') {
        const hasPrimary = Boolean(item.location && item.location.trim());
        const hasCounts = Boolean(
          item.locationCounts &&
            Object.keys(item.locationCounts).some((k) => k.trim().length > 0)
        );
        return !hasPrimary && !hasCounts;
      }
      if (activeFilter === 'missing_cost') return item.cost === undefined || item.cost === null;
      if (activeFilter === 'uncategorized') return !item.category || item.category === 'General';
      if (activeFilter === 'new_items') return !!item.isNewItem;

      return true;
    });
  }, [session.items, searchQuery, categoryFilter, activeFilter]);

  // Sorting
  const sortedItems = useMemo(() => {
    return [...filteredItems].sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'name') cmp = a.name.localeCompare(b.name);
      else if (sortBy === 'sku') cmp = a.sku.localeCompare(b.sku);
      else if (sortBy === 'vendorSku') cmp = (a.vendorSku || '').localeCompare(b.vendorSku || '');
      else if (sortBy === 'category') cmp = (a.category || '').localeCompare(b.category || '');
      else if (sortBy === 'location') cmp = (a.location || '').localeCompare(b.location || '');
      else if (sortBy === 'expected') cmp = a.expectedQty - b.expectedQty;
      else if (sortBy === 'counted') cmp = a.countedQty - b.countedQty;
      else if (sortBy === 'cost') cmp = (a.cost || 0) - (b.cost || 0);

      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [filteredItems, sortBy, sortDir]);

  // Calculations
  const numExpected = Math.max(0, parseInt(expectedQty, 10) || 0);
  const numCounted = Math.max(0, parseInt(countedQty, 10) || 0);
  const inspectorVariance = numCounted - numExpected;
  const numCost = cost.trim() !== '' ? parseFloat(cost) : NaN;
  const hasCost = !isNaN(numCost) && numCost >= 0;
  const numDayPrice = dayPrice.trim() !== '' ? parseFloat(dayPrice) : NaN;
  const hasDayPrice = !isNaN(numDayPrice) && numDayPrice >= 0;
  const numSellingPrice = sellingPrice.trim() !== '' ? parseFloat(sellingPrice) : NaN;
  const hasSellingPrice = !isNaN(numSellingPrice) && numSellingPrice >= 0;

  // Single Product Save
  const handleSaveInspectorForm = (advanceToNext = false) => {
    const cleanSku = sku.trim();
    const cleanName = name.trim();

    if (!cleanSku) {
      soundFx.playNotFound();
      setFormError('Barcode / SKU cannot be blank.');
      skuInputRef.current?.focus();
      return;
    }

    if (!cleanName) {
      soundFx.playNotFound();
      setFormError('Product Name cannot be blank.');
      nameInputRef.current?.focus();
      return;
    }

    if (!isCreatingNew && activeItem) {
      const duplicateOther = session.items.find(
        (i) => i.id !== activeItem.id && i.sku.toLowerCase() === cleanSku.toLowerCase()
      );
      if (duplicateOther) {
        soundFx.playNotFound();
        setFormError(`Another product ("${duplicateOther.name}") already has SKU "${cleanSku}".`);
        return;
      }
    } else if (isCreatingNew) {
      const duplicateExisting = session.items.find(
        (i) => i.sku.toLowerCase() === cleanSku.toLowerCase()
      );
      if (duplicateExisting) {
        soundFx.playNotFound();
        setFormError(`A product with SKU "${cleanSku}" already exists.`);
        return;
      }
    }

    const previousSku =
      !isCreatingNew && activeItem && activeItem.sku !== cleanSku ? activeItem.sku : undefined;

    const finalCategory = category.trim() || 'General';
    saveCustomCategory(finalCategory);
    const cleanItemType = itemType.trim();
    if (cleanItemType) {
      saveCustomItemType(cleanItemType);
    }

    const parsedUnitsPerCase = unitsPerCase.trim() !== '' ? parseInt(unitsPerCase, 10) : NaN;
    const validUnitsPerCase =
      !isNaN(parsedUnitsPerCase) && parsedUnitsPerCase > 0 ? parsedUnitsPerCase : undefined;

    const updatedProduct: InventoryItem = {
      id: isCreatingNew
        ? `item_manual_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
        : activeItem!.id,
      sku: cleanSku,
      caseBarcode: caseBarcode.trim() || undefined,
      vendorSku: vendorSku.trim() || undefined,
      name: cleanName,
      size: size.trim() || undefined,
      category: finalCategory,
      itemType: cleanItemType || undefined,
      location: location.trim() || undefined,
      expectedQty: numExpected,
      countedQty: numCounted,
      cost: hasCost ? numCost : undefined,
      dayPrice: hasDayPrice ? numDayPrice : undefined,
      sellingPrice: hasSellingPrice ? numSellingPrice : undefined,
      unit: unit.trim() || 'ea',
      unitsPerCase: validUnitsPerCase,
      notes: notes.trim() || undefined,
      isNewItem: isNewItem,
      lastScannedAt:
        numCounted > 0
          ? (activeItem?.lastScannedAt || new Date().toISOString())
          : activeItem?.lastScannedAt,
    };

    soundFx.playCountConfirmed();
    onSaveProduct(updatedProduct, previousSku);

    setFormSavedBanner(`Saved "${cleanName}" (${cleanSku})`);
    setTimeout(() => setFormSavedBanner(null), 3000);

    if (isCreatingNew) {
      setIsCreatingNew(false);
      setSelectedItemId(updatedProduct.id);
    } else if (advanceToNext) {
      const currIdx = sortedItems.findIndex((i) => i.id === activeItem!.id);
      if (currIdx >= 0 && currIdx < sortedItems.length - 1) {
        setSelectedItemId(sortedItems[currIdx + 1].id);
      }
    }
  };

  const handleStartNewProduct = () => {
    soundFx.playKeyClick();
    setIsCreatingNew(true);
    setSelectedItemId(null);
    setSku('');
    setCaseBarcode('');
    setVendorSku('');
    setName('');
    setSize('');
    setCategory('');
    setItemType('');
    setLocation('');
    setExpectedQty('0');
    setCountedQty('0');
    setCost('');
    setDayPrice('');
    setSellingPrice('');
    setUnit('ea');
    setUnitsPerCase('');
    setNotes('');
    setIsNewItem(true);
    setMobileActiveTab('editor');
    setTimeout(() => {
      skuInputRef.current?.focus({ preventScroll: true });
      inspectorFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  };

  const handleGenerateSku = () => {
    soundFx.playKeyClick();
    const randomNum = Math.floor(100000 + Math.random() * 900000);
    setSku(`SKU-${randomNum}`);
    setFormError(null);
    nameInputRef.current?.focus({ preventScroll: true });
  };

  const handleDeleteCurrent = () => {
    if (!activeItem) return;
    soundFx.playKeyClick();
    onDeleteProducts([activeItem.id], [activeItem.sku]);
    setConfirmDeleteSingle(false);

    const remaining = session.items.filter((i) => i.id !== activeItem.id);
    if (remaining.length > 0) {
      setSelectedItemId(remaining[0].id);
      setIsCreatingNew(false);
    } else {
      setIsCreatingNew(true);
      setSelectedItemId(null);
    }
  };

  const handleDuplicateCurrent = () => {
    if (!activeItem) return;
    soundFx.playKeyClick();
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    const duplicated: InventoryItem = {
      ...activeItem,
      id: `item_dup_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      sku: `${activeItem.sku}-COPY-${randomSuffix}`,
      name: `${activeItem.name} (Copy)`,
      countedQty: 0,
      isNewItem: true,
      lastScannedAt: undefined,
    };
    onSaveProduct(duplicated);
    setSelectedItemId(duplicated.id);
    setIsCreatingNew(false);
    setFormSavedBanner(`Duplicated product as ${duplicated.sku}`);
    setTimeout(() => setFormSavedBanner(null), 3000);
  };

  // Batch Title Case for all currently filtered items
  const handleBatchTitleCaseFiltered = () => {
    if (filteredItems.length === 0) return;
    const filteredIdSet = new Set(filteredItems.map((i) => i.id));
    const updatedList = session.items.map((item) => {
      if (!filteredIdSet.has(item.id)) return item;
      return {
        ...item,
        name: toTitleCase(item.name),
      };
    });
    soundFx.playCountConfirmed();
    onBulkSaveProducts(updatedList);
    setFormSavedBanner(`Formatted ${filteredItems.length} product names to Title Case`);
    setTimeout(() => setFormSavedBanner(null), 3000);
  };

  // Batch Apply Category/Item Type/Location/Unit to all currently filtered items
  const handleBatchApplyFiltered = () => {
    if (filteredItems.length === 0) return;
    if (!bulkCategory.trim() && !bulkItemType.trim() && !bulkLocation.trim() && !bulkUnit.trim())
      return;

    if (bulkItemType.trim()) {
      saveCustomItemType(bulkItemType.trim());
    }

    const filteredIdSet = new Set(filteredItems.map((i) => i.id));
    const updatedList = session.items.map((item) => {
      if (!filteredIdSet.has(item.id)) return item;
      return {
        ...item,
        category: bulkCategory.trim() ? bulkCategory.trim() : item.category,
        itemType: bulkItemType.trim() ? bulkItemType.trim() : item.itemType,
        location: bulkLocation.trim() ? bulkLocation.trim() : item.location,
        unit: bulkUnit.trim() ? bulkUnit.trim() : item.unit,
      };
    });

    soundFx.playCountConfirmed();
    onBulkSaveProducts(updatedList);
    setBulkCategory('');
    setBulkItemType('');
    setBulkLocation('');
    setBulkUnit('');
    setShowBatchBar(false);
    setFormSavedBanner(`Updated attributes for ${filteredItems.length} filtered items`);
    setTimeout(() => setFormSavedBanner(null), 3000);
  };

  // Inline Grid helpers
  const handleGridFieldChange = (
    itemId: string,
    field: keyof InventoryItem,
    value: string | number | undefined
  ) => {
    setGridEdits((prev) => ({
      ...prev,
      [itemId]: {
        ...(prev[itemId] || {}),
        [field]: value,
      },
    }));
  };

  const modifiedGridCount = Object.keys(gridEdits).length;

  const handleSaveAllGridEdits = () => {
    if (modifiedGridCount === 0) return;
    const deletedOldSkus: string[] = [];

    const updatedItems = session.items.map((item) => {
      const patch = gridEdits[item.id];
      if (!patch) return item;

      const updatedSku = patch.sku !== undefined ? String(patch.sku).trim() || item.sku : item.sku;
      if (updatedSku !== item.sku) {
        deletedOldSkus.push(item.sku);
      }

      return {
        ...item,
        ...patch,
        sku: updatedSku,
        caseBarcode:
          patch.caseBarcode !== undefined
            ? String(patch.caseBarcode).trim() || undefined
            : item.caseBarcode,
        name: patch.name !== undefined ? String(patch.name).trim() || item.name : item.name,
        size:
          patch.size !== undefined
            ? String(patch.size).trim() || undefined
            : item.size,
        vendorSku:
          patch.vendorSku !== undefined
            ? String(patch.vendorSku).trim() || undefined
            : item.vendorSku,
        category:
          patch.category !== undefined
            ? String(patch.category).trim() || 'General'
            : item.category,
        location:
          patch.location !== undefined
            ? String(patch.location).trim() || undefined
            : item.location,
        expectedQty:
          patch.expectedQty !== undefined
            ? Math.max(0, Number(patch.expectedQty) || 0)
            : item.expectedQty,
        countedQty:
          patch.countedQty !== undefined
            ? Math.max(0, Number(patch.countedQty) || 0)
            : item.countedQty,
        unitsPerCase:
          patch.unitsPerCase !== undefined
            ? String(patch.unitsPerCase).trim() === '' || isNaN(Number(patch.unitsPerCase)) || Number(patch.unitsPerCase) <= 0
              ? undefined
              : Math.round(Number(patch.unitsPerCase))
            : item.unitsPerCase,
        cost:
          patch.cost !== undefined
            ? String(patch.cost).trim() === '' || isNaN(Number(patch.cost))
              ? undefined
              : Math.max(0, Number(patch.cost))
            : item.cost,
        sellingPrice:
          patch.sellingPrice !== undefined
            ? String(patch.sellingPrice).trim() === '' || isNaN(Number(patch.sellingPrice))
              ? undefined
              : Math.max(0, Number(patch.sellingPrice))
            : item.sellingPrice,
      };
    });

    soundFx.playCountConfirmed();
    onBulkSaveProducts(updatedItems, deletedOldSkus);
    setGridEdits({});
    setFormSavedBanner(`Saved changes to ${modifiedGridCount} products`);
    setTimeout(() => setFormSavedBanner(null), 3000);
  };

  return (
    <div className="space-y-4">
      {/* Top Workspace Header */}
      <div
        className={`${
          editorMode === 'split' && mobileActiveTab === 'editor' ? 'hidden lg:flex' : 'flex'
        } bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-5 shadow-xl flex-col lg:flex-row lg:items-center justify-between gap-4`}
      >
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center shrink-0">
            <Pencil className="w-5 h-5 stroke-[2.2]" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-lg sm:text-xl font-extrabold text-white tracking-tight">
                Product Catalog Editor
              </h2>
              <span className="text-[11px] font-mono font-bold px-2.5 py-0.5 rounded-lg bg-slate-800 text-amber-400 border border-slate-700">
                {session.items.length} Products
              </span>
              {formSavedBanner && (
                <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
                  <div className="px-4 py-3.5 rounded-2xl bg-slate-900/95 border border-emerald-500/50 text-emerald-200 shadow-2xl shadow-black/80 backdrop-blur-md text-xs font-bold flex items-center gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span className="leading-snug">{formSavedBanner}</span>
                  </div>
                </div>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Click any product to edit every attribute: Barcode, Vendor SKU, Name, Location, Expected, Counted, Unit &amp; Cost
            </p>
          </div>
        </div>

        {/* Mode Switcher & Top Actions */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Split View vs Inline Spreadsheet Grid Toggle */}
          <div className="flex items-center bg-slate-950 p-1 rounded-xl border border-slate-800">
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setEditorMode('split');
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                editorMode === 'split'
                  ? 'bg-amber-500 text-slate-950 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <LayoutPanelLeft className="w-3.5 h-3.5" />
              <span>Inspector View</span>
            </button>

            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setEditorMode('grid');
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                editorMode === 'grid'
                  ? 'bg-amber-500 text-slate-950 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              <span>Spreadsheet Grid</span>
            </button>
          </div>

          {/* Batch Tools Toggle */}
          <button
            type="button"
            onClick={() => setShowBatchBar(!showBatchBar)}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer flex items-center gap-1.5 ${
              showBatchBar
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border-slate-700'
            }`}
          >
            <Wand2 className="w-3.5 h-3.5 text-amber-400" />
            <span>Batch Tools</span>
          </button>

          {/* Add New Product Button */}
          <button
            type="button"
            onClick={handleStartNewProduct}
            className="px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5 shadow-md shadow-amber-500/20 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 stroke-[3]" />
            <span>New Product</span>
          </button>

          {onBackToCatalog && (
            <button
              type="button"
              onClick={onBackToCatalog}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-semibold border border-slate-700 cursor-pointer"
            >
              Back to Catalog
            </button>
          )}
        </div>
      </div>

      {/* Optional Batch Tools Drawer for Filtered Items */}
      {showBatchBar && (
        <div className="bg-slate-900 border border-amber-500/30 rounded-2xl p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 animate-in fade-in">
          <div className="text-xs text-amber-300 font-semibold flex items-center gap-2">
            <Wand2 className="w-4 h-4 text-amber-400" />
            <span>Batch update all <strong>{filteredItems.length}</strong> currently filtered items:</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <select
                value={bulkCategory}
                onChange={(e) => setBulkCategory(e.target.value)}
                className="appearance-none pl-2.5 pr-7 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white focus:outline-none focus:border-amber-400 cursor-pointer"
              >
                <option value="">Set Category...</option>
                {catalogCategories.length > 0 && (
                  <optgroup label="Catalog Categories">
                    {catalogCategories.map((cat) => (
                      <option key={`bulk-cat-${cat}`} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Standard Categories">
                  {standardCategories.map((cat) => (
                    <option key={`bulk-std-${cat}`} value={cat}>
                      {cat}
                    </option>
                  ))}
                </optgroup>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
            </div>
            <div className="relative">
              <select
                value={bulkItemType}
                onChange={(e) => setBulkItemType(e.target.value)}
                className="appearance-none pl-2.5 pr-7 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white focus:outline-none focus:border-cyan-400 cursor-pointer"
              >
                <option value="">Set Item Type...</option>
                {allItemTypes.map((t) => (
                  <option key={`bulk-type-${t}`} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
            </div>
            <input
              type="text"
              value={bulkLocation}
              onChange={(e) => setBulkLocation(e.target.value)}
              placeholder="Set Location..."
              className="px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white placeholder-slate-500 w-32 focus:outline-none focus:border-amber-400"
            />
            <input
              type="text"
              value={bulkUnit}
              onChange={(e) => setBulkUnit(e.target.value)}
              placeholder="Set Unit (ea)..."
              className="px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white placeholder-slate-500 w-28 focus:outline-none focus:border-amber-400"
            />
            <button
              type="button"
              onClick={handleBatchApplyFiltered}
              className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer"
            >
              Apply to Filtered
            </button>

            <button
              type="button"
              onClick={handleBatchTitleCaseFiltered}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700 flex items-center gap-1 cursor-pointer"
              title="Format filtered product names to Title Case"
            >
              <Wand2 className="w-3.5 h-3.5 text-amber-400" />
              <span>Title Case Names</span>
            </button>
          </div>
        </div>
      )}

      {/* Filter and Search Bar */}
      <div
        className={`${
          editorMode === 'split' && mobileActiveTab === 'editor' ? 'hidden lg:flex' : 'flex'
        } bg-slate-900 border border-slate-800 rounded-2xl p-3 sm:p-4 flex-col md:flex-row items-stretch md:items-center justify-between gap-3`}
      >
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1">
          {/* Search */}
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by Barcode, Vendor SKU, Name, Location..."
              className="w-full pl-10 pr-8 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Category Filter Dropdown */}
          <div className="relative min-w-[180px]">
            <Layers className="w-3.5 h-3.5 text-amber-400 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="w-full appearance-none pl-8 pr-8 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs font-semibold text-slate-200 focus:outline-none focus:border-amber-400 cursor-pointer"
              title="Filter products by category"
            >
              <option value="ALL">All Categories ({session.items.length})</option>
              {catalogCategories.map((cat) => {
                const count = session.items.filter(
                  (i) => (i.category || '').toLowerCase() === cat.toLowerCase()
                ).length;
                return (
                  <option key={`filter-cat-${cat}`} value={cat}>
                    {cat} ({count})
                  </option>
                );
              })}
            </select>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
          </div>
        </div>

        {/* Quick Filter Buttons */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0 scrollbar-none">
          {(
            [
              { id: 'all', label: `All (${session.items.length})` },
              { id: 'missing_vendor_sku', label: 'Missing Vendor SKU' },
              { id: 'missing_location', label: 'No Location Assigned' },
              { id: 'missing_cost', label: 'Missing Cost' },
              { id: 'uncategorized', label: 'Uncategorized' },
              { id: 'new_items', label: 'New Items' },
            ] as const
          ).map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => setActiveFilter(chip.id)}
              className={`px-2.5 py-1 rounded-xl text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                activeFilter === chip.id
                  ? 'bg-amber-500 text-slate-950 shadow-sm'
                  : 'bg-slate-950 text-slate-400 hover:text-slate-200 border border-slate-800'
              }`}
            >
              {chip.label}
            </button>
          ))}
        </div>
      </div>

      {editorMode === 'grid' ? (
        /* SPREADSHEET INLINE GRID EDITOR (NO CHECKBOXES) */
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
          <div className="p-3.5 border-b border-slate-800 bg-slate-950/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Table2 className="w-4 h-4 text-amber-400" />
              <span>
                Click any cell below to edit inline. Showing <strong className="text-white">{filteredItems.length}</strong> products.
              </span>
            </div>

            {modifiedGridCount > 0 && (
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono text-amber-400 font-bold">
                  {modifiedGridCount} unsaved row{modifiedGridCount === 1 ? '' : 's'}
                </span>
                <button
                  type="button"
                  onClick={() => setGridEdits({})}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                >
                  Discard
                </button>
                <button
                  type="button"
                  onClick={handleSaveAllGridEdits}
                  className="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs flex items-center gap-1.5 shadow-md cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save All Changes ({modifiedGridCount})</span>
                </button>
              </div>
            )}
          </div>

          <div className="overflow-x-auto max-h-[68vh]">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="sticky top-0 z-10 bg-slate-950 border-b border-slate-800 text-slate-400 font-mono text-[11px]">
                <tr>
                  <th className="py-2.5 px-3 min-w-[140px]">Barcode / SKU</th>
                  <th className="py-2.5 px-2 min-w-[140px]">Case Barcode</th>
                  <th className="py-2.5 px-2 w-20 text-right">Units/Cs</th>
                  <th className="py-2.5 px-2 min-w-[130px]">Vendor SKU</th>
                  <th className="py-2.5 px-2 min-w-[220px]">Product Name</th>
                  <th className="py-2.5 px-2 min-w-[130px]">Category</th>
                  <th className="py-2.5 px-2 min-w-[120px]">Location / Bin</th>
                  <th className="py-2.5 px-2 w-24 text-right">Expected</th>
                  <th className="py-2.5 px-2 w-24 text-right">Counted</th>
                  <th className="py-2.5 px-2 w-24 text-right">Cost ($)</th>
                  <th className="py-2.5 px-2 w-24 text-right">Day Price ($)</th>
                  <th className="py-2.5 px-2 w-24 text-right">Night Price ($)</th>
                  <th className="py-2.5 px-2 w-20">Unit</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredItems.map((item) => {
                  const rowPatch = gridEdits[item.id] || {};
                  const isRowModified = Boolean(gridEdits[item.id]);

                  return (
                    <tr
                      key={item.id}
                      className={`${
                        isRowModified ? 'bg-amber-500/10' : 'hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="p-2">
                        <input
                          type="text"
                          value={rowPatch.sku !== undefined ? String(rowPatch.sku) : item.sku}
                          onChange={(e) => handleGridFieldChange(item.id, 'sku', e.target.value)}
                          className="w-full px-2 py-1.5 bg-slate-950 border border-slate-800 focus:border-amber-400 rounded-lg font-mono text-amber-400 font-bold text-xs focus:outline-none"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="text"
                          value={rowPatch.caseBarcode !== undefined ? String(rowPatch.caseBarcode) : (item.caseBarcode || '')}
                          onChange={(e) => handleGridFieldChange(item.id, 'caseBarcode', e.target.value)}
                          placeholder="Case barcode..."
                          className="w-full px-2 py-1.5 bg-slate-950 border border-slate-800 focus:border-sky-400 rounded-lg font-mono text-sky-300 font-bold text-xs focus:outline-none"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          min="1"
                          value={rowPatch.unitsPerCase !== undefined ? String(rowPatch.unitsPerCase) : (item.unitsPerCase !== undefined ? String(item.unitsPerCase) : '')}
                          onChange={(e) => handleGridFieldChange(item.id, 'unitsPerCase', e.target.value)}
                          placeholder="—"
                          className="w-full px-2 py-1.5 bg-slate-950 border border-slate-800 focus:border-amber-400 rounded-lg font-mono text-amber-300 text-right text-xs focus:outline-none"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="text"
                          value={rowPatch.vendorSku !== undefined ? String(rowPatch.vendorSku) : (item.vendorSku || '')}
                          onChange={(e) => handleGridFieldChange(item.id, 'vendorSku', e.target.value)}
                          placeholder="Vendor SKU..."
                          className="w-full px-2 py-1.5 bg-slate-950 border border-slate-800 focus:border-amber-400 rounded-lg font-mono text-slate-300 text-xs focus:outline-none"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="text"
                          value={rowPatch.name !== undefined ? String(rowPatch.name) : item.name}
                          onChange={(e) => handleGridFieldChange(item.id, 'name', e.target.value)}
                          className="w-full px-2 py-1.5 bg-slate-950 border border-slate-800 focus:border-amber-400 rounded-lg text-white font-medium text-xs focus:outline-none"
                        />
                      </td>
                      <td className="p-2">
                        <div className="relative">
                          <select
                            value={rowPatch.category !== undefined ? String(rowPatch.category) : (item.category || 'General')}
                            onChange={(e) => handleGridFieldChange(item.id, 'category', e.target.value)}
                            className="w-full appearance-none pl-2 pr-6 py-1.5 bg-slate-950 border border-slate-800 focus:border-amber-400 rounded-lg text-slate-200 text-xs focus:outline-none cursor-pointer"
                          >
                            {allCategories.map((cat) => (
                              <option key={`grid-cat-${item.id}-${cat}`} value={cat}>
                                {cat}
                              </option>
                            ))}
                          </select>
                          <ChevronDown className="w-3 h-3 text-slate-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                        </div>
                      </td>
                      <td className="p-2">
                        <input
                          type="text"
                          value={rowPatch.location !== undefined ? String(rowPatch.location) : (item.location || '')}
                          onChange={(e) => handleGridFieldChange(item.id, 'location', e.target.value)}
                          className="w-full px-2 py-1.5 bg-slate-950 border border-slate-800 focus:border-amber-400 rounded-lg text-slate-300 text-xs focus:outline-none"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          min="0"
                          value={rowPatch.expectedQty !== undefined ? String(rowPatch.expectedQty) : String(item.expectedQty)}
                          onChange={(e) => handleGridFieldChange(item.id, 'expectedQty', e.target.value)}
                          className="w-full px-2 py-1.5 bg-slate-950 border border-slate-800 focus:border-amber-400 rounded-lg font-mono text-white text-right text-xs focus:outline-none"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          min="0"
                          value={rowPatch.countedQty !== undefined ? String(rowPatch.countedQty) : String(item.countedQty)}
                          onChange={(e) => handleGridFieldChange(item.id, 'countedQty', e.target.value)}
                          className="w-full px-2 py-1.5 bg-slate-950 border border-slate-800 focus:border-amber-400 rounded-lg font-mono text-emerald-400 font-bold text-right text-xs focus:outline-none"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={rowPatch.cost !== undefined ? String(rowPatch.cost) : item.cost !== undefined ? String(item.cost) : ''}
                          onChange={(e) => handleGridFieldChange(item.id, 'cost', e.target.value)}
                          placeholder="0.00"
                          className="w-full px-2 py-1.5 bg-slate-950 border border-slate-800 focus:border-amber-400 rounded-lg font-mono text-slate-300 text-right text-xs focus:outline-none"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={
                            rowPatch.dayPrice !== undefined
                              ? String(rowPatch.dayPrice)
                              : item.dayPrice !== undefined
                              ? String(item.dayPrice)
                              : ''
                          }
                          onChange={(e) =>
                            handleGridFieldChange(item.id, 'dayPrice', e.target.value)
                          }
                          placeholder="0.00"
                          className="w-full px-2 py-1.5 bg-slate-950 border border-slate-800 focus:border-amber-400 rounded-lg font-mono text-amber-300 font-bold text-right text-xs focus:outline-none"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={
                            rowPatch.sellingPrice !== undefined
                              ? String(rowPatch.sellingPrice)
                              : item.sellingPrice !== undefined
                              ? String(item.sellingPrice)
                              : ''
                          }
                          onChange={(e) =>
                            handleGridFieldChange(item.id, 'sellingPrice', e.target.value)
                          }
                          placeholder="0.00"
                          className="w-full px-2 py-1.5 bg-slate-950 border border-slate-800 focus:border-amber-400 rounded-lg font-mono text-emerald-400 font-bold text-right text-xs focus:outline-none"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="text"
                          value={rowPatch.unit !== undefined ? String(rowPatch.unit) : (item.unit || 'ea')}
                          onChange={(e) => handleGridFieldChange(item.id, 'unit', e.target.value)}
                          className="w-full px-2 py-1.5 bg-slate-950 border border-slate-800 focus:border-amber-400 rounded-lg text-slate-300 text-xs focus:outline-none"
                        />
                      </td>
                      <td className="p-2 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {onEditProductModal && (
                            <button
                              type="button"
                              onClick={() => onEditProductModal(item)}
                              className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-amber-400 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                              title="Open in Product Edit Window"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>Edit</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedItemId(item.id);
                              setIsCreatingNew(false);
                              setEditorMode('split');
                            }}
                            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                            title="Inspect in form"
                          >
                            Inspect
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <>
        {/* Responsive Mobile Tab Switcher on Small Screens (< lg) */}
        <div className="lg:hidden flex items-center bg-slate-900 p-1.5 rounded-2xl border border-slate-800 gap-1.5 shadow-md">
          <button
            type="button"
            onClick={() => setMobileActiveTab('list')}
            className={`flex-1 py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              mobileActiveTab === 'list'
                ? 'bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <List className="w-3.5 h-3.5" />
            <span>Product List ({filteredItems.length})</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMobileActiveTab('editor');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className={`flex-1 py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              mobileActiveTab === 'editor'
                ? 'bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Pencil className="w-3.5 h-3.5" />
            <span className="truncate">
              {isCreatingNew ? '+ New Product' : `Edit: ${activeItem?.sku || 'Product'}`}
            </span>
          </button>
        </div>

        {/* SPLIT-PANE MASTER-DETAIL PRODUCT EDITOR (NO CHECKBOXES) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Left Pane: Product Catalog List (5 cols on lg) */}
          <div
            className={`${
              mobileActiveTab === 'list' ? 'flex' : 'hidden lg:flex'
            } lg:col-span-5 bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl flex-col max-h-[75vh]`}
          >
            <div className="p-3 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between text-xs">
              <span className="font-bold text-slate-300">
                Products ({filteredItems.length})
              </span>
              <span className="text-[11px] font-mono text-slate-400">
                Click any product to edit
              </span>
            </div>

            <div className="overflow-y-auto p-3 space-y-2.5 bg-slate-950/60 flex-1">
              {filteredItems.length === 0 ? (
                <div className="p-10 text-center space-y-3">
                  <Package className="w-10 h-10 text-slate-600 mx-auto" />
                  <p className="text-xs text-slate-400">
                    No products match your current search.
                  </p>
                  <button
                    type="button"
                    onClick={handleStartNewProduct}
                    className="px-4 py-2 rounded-xl bg-amber-500 text-slate-950 font-bold text-xs cursor-pointer"
                  >
                    + Create First Product
                  </button>
                </div>
              ) : (
                filteredItems.map((item) => {
                  const isSelected = !isCreatingNew && activeItem?.id === item.id;

                  return (
                    <div
                      key={item.id}
                      onClick={() => {
                        soundFx.playKeyClick();
                        setIsCreatingNew(false);
                        setSelectedItemId(item.id);
                        setMobileActiveTab('editor');
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className={`p-3.5 rounded-2xl border cursor-pointer transition-all shadow-sm overflow-hidden w-full max-w-full ${
                        isSelected
                          ? 'bg-amber-500/15 border-amber-400 ring-1 ring-amber-400/40'
                          : 'bg-slate-900 border-slate-700/80 hover:bg-slate-800/80 hover:border-slate-600'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-800/70">
                        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                          <span className="font-mono font-bold text-xs text-amber-400">
                            {item.sku}
                          </span>
                          {item.vendorSku && (
                            <span className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-slate-950 border border-slate-800 text-slate-300">
                              {item.vendorSku}
                            </span>
                          )}
                          {item.isNewItem && (
                            <span className="text-[9px] px-1.5 py-0.2 rounded bg-purple-500/20 text-purple-300 font-bold">
                              NEW
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono text-xs text-slate-400 tabular-nums">
                            Book: <strong className="text-white">{item.expectedQty}</strong>
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              soundFx.playKeyClick();
                              setIsCreatingNew(false);
                              setSelectedItemId(item.id);
                              setMobileActiveTab('editor');
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                            className="px-2 py-0.5 rounded-lg bg-amber-500/15 hover:bg-amber-500 hover:text-slate-950 text-amber-400 font-bold text-[11px] border border-amber-500/30 flex items-center gap-1 cursor-pointer transition-colors ml-1"
                            title="Edit this product"
                          >
                            <Pencil className="w-3 h-3" />
                            <span>Edit</span>
                          </button>
                        </div>
                      </div>

                      <div
                        className="text-xs text-slate-100 font-bold line-clamp-2 break-words [overflow-wrap:anywhere] mt-1.5 leading-snug"
                        title={item.name}
                      >
                        {toTitleCase(item.name)}
                      </div>

                      <div className="flex items-center gap-2 mt-1 text-[11px] text-slate-400">
                        {item.location && (
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="w-3 h-3 text-slate-500" />
                            {item.location}
                          </span>
                        )}
                        {item.category && (
                          <span className="inline-flex items-center gap-1">
                            <Layers className="w-3 h-3 text-slate-500" />
                            {item.category}
                          </span>
                        )}
                        {item.cost !== undefined && (
                          <span className="font-mono text-slate-400 ml-auto tabular-nums">
                            ${item.cost.toFixed(2)}/{item.unit || 'ea'}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Pane: Complete Product Inspector Form (7 cols on lg) */}
          <div
            ref={inspectorFormRef}
            className={`${
              mobileActiveTab === 'editor' ? 'block' : 'hidden lg:block'
            } lg:col-span-7 bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-xl space-y-4`}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setMobileActiveTab('list')}
                  className="lg:hidden px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-xs flex items-center gap-1 cursor-pointer shrink-0"
                  title="Back to Product List"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>List</span>
                </button>
                <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center font-bold shrink-0">
                  {isCreatingNew ? <Plus className="w-4 h-4" /> : <Pencil className="w-4 h-4" />}
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-white">
                    {isCreatingNew ? 'Create New Product' : 'Edit Product Details'}
                  </h3>
                  <p className="text-xs text-slate-400">
                    {isCreatingNew
                      ? 'Add product directly to catalog & session'
                      : `Modifying product SKU: ${activeItem?.sku}`}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {/* Dedicated Open in Edit Window Button */}
                {onEditProductModal && activeItem && !isCreatingNew && (
                  <button
                    type="button"
                    onClick={() => onEditProductModal(activeItem)}
                    className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-400 hover:text-amber-300 text-xs font-bold border border-slate-700 flex items-center gap-1.5 cursor-pointer transition-colors"
                    title="Open full edit window modal"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open in Window</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleStartNewProduct}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                >
                  + Add New
                </button>
              </div>
            </div>

            {formError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 flex items-center gap-2 text-xs text-rose-300">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSaveInspectorForm(false);
              }}
              className="space-y-4"
            >
              {/* Row 1: Product Name / Description & Size */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5 mb-1.5">
                    <Package className="w-3.5 h-3.5 text-amber-400" />
                    <span>Product Name / Description *</span>
                  </label>
                  <input
                    ref={nameInputRef}
                    type="text"
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      if (formError) setFormError(null);
                    }}
                    placeholder="e.g. Laser Barcode Scanner Pro 2D"
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-semibold text-white focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5 mb-1.5">
                    <Tag className="w-3.5 h-3.5 text-amber-400" />
                    <span>Size</span>
                  </label>
                  <input
                    type="text"
                    value={size}
                    onChange={(e) => setSize(e.target.value)}
                    placeholder="e.g. 750ml, 12oz, Large..."
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-semibold text-white focus:outline-none focus:border-amber-400"
                  />
                </div>
              </div>

              {/* Row 2: Barcode / Primary SKU & Case Barcode */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                      <Scan className="w-3.5 h-3.5 text-amber-400" />
                      <span>Barcode / Primary SKU *</span>
                    </label>
                    <button
                      type="button"
                      onClick={handleGenerateSku}
                      className="text-[11px] font-semibold text-amber-400 hover:text-amber-300 flex items-center gap-1 cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>Auto-Generate SKU</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      ref={skuInputRef}
                      type="text"
                      value={sku}
                      onChange={(e) => {
                        setSku(e.target.value);
                        if (formError) setFormError(null);
                      }}
                      placeholder="Scan or type Barcode / SKU..."
                      className="flex-1 px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono text-amber-400 font-bold focus:outline-none focus:border-amber-400"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                      <Package className="w-3.5 h-3.5 text-sky-400" />
                      <span>Case Barcode (Optional)</span>
                    </label>
                    <span className="text-[10px] font-mono text-sky-300/90">
                      +{Math.max(1, parseInt(unitsPerCase, 10) || 1)} units/scan
                    </span>
                  </div>

                  <input
                    type="text"
                    value={caseBarcode}
                    onChange={(e) => {
                      setCaseBarcode(e.target.value);
                      if (formError) setFormError(null);
                    }}
                    placeholder="Scan or type Case Barcode..."
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono text-sky-300 font-bold focus:outline-none focus:border-sky-400"
                  />
                </div>
              </div>

              {/* Row 3: Vendor SKU & Items per Case */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5 mb-1.5">
                    <Tag className="w-3.5 h-3.5 text-amber-400" />
                    <span>Vendor SKU / Supplier Code</span>
                  </label>
                  <input
                    type="text"
                    value={vendorSku}
                    onChange={(e) => setVendorSku(e.target.value)}
                    placeholder="e.g. VND-99021, manufacturer code..."
                    className="w-full px-3.5 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5 mb-1.5">
                    <Package className="w-3.5 h-3.5 text-amber-400" />
                    <span>Items per Case</span>
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={unitsPerCase}
                    onChange={(e) => setUnitsPerCase(e.target.value)}
                    placeholder="e.g. 6, 12, 24..."
                    className="w-full px-3.5 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono font-bold text-amber-300 focus:outline-none focus:border-amber-400 tabular-nums"
                  />
                </div>
              </div>

              {/* Row 4: Category, Item Type & Location */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-amber-400" />
                      <span>Category</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        const next = !isCustomCategory;
                        setIsCustomCategory(next);
                        if (next) {
                          setTimeout(() => {
                            customCategoryInputRef.current?.focus({ preventScroll: true });
                          }, 40);
                        }
                      }}
                      className="text-[11px] font-semibold text-amber-400 hover:text-amber-300 flex items-center gap-1 cursor-pointer"
                    >
                      {isCustomCategory ? (
                        <>
                          <ChevronDown className="w-3 h-3" />
                          <span>Use Dropdown</span>
                        </>
                      ) : (
                        <>
                          <Plus className="w-3 h-3" />
                          <span>Custom Category</span>
                        </>
                      )}
                    </button>
                  </div>

                  {!isCustomCategory ? (
                    <div className="relative">
                      <select
                        value={category || ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '__custom__') {
                            setIsCustomCategory(true);
                            setCategory('');
                            setTimeout(() => {
                              customCategoryInputRef.current?.focus({ preventScroll: true });
                            }, 40);
                          } else {
                            setCategory(val);
                          }
                        }}
                        className="w-full appearance-none px-3 py-2 pr-8 bg-slate-950 border border-slate-700 rounded-xl text-xs font-semibold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                      >
                        <option value="">-- Select Category --</option>
                        {catalogCategories.length > 0 && (
                          <optgroup label="Your Catalog Categories">
                            {catalogCategories.map((cat) => (
                              <option key={`editor-cat-exist-${cat}`} value={cat}>
                                {cat}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        <optgroup label="Standard Categories">
                          {standardCategories.map((cat) => (
                            <option key={`editor-cat-std-${cat}`} value={cat}>
                              {cat}
                            </option>
                          ))}
                        </optgroup>
                        <option value="__custom__">+ Add New Custom Category...</option>
                      </select>
                      <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <input
                        ref={customCategoryInputRef}
                        type="text"
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                        placeholder="Type new category..."
                        className="flex-1 px-3 py-2 bg-slate-950 border border-amber-500/60 rounded-xl text-xs text-white focus:outline-none focus:border-amber-400"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (category.trim()) {
                            saveCustomCategory(category.trim());
                          }
                          setIsCustomCategory(false);
                        }}
                        className="px-2.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shrink-0 cursor-pointer"
                      >
                        Done
                      </button>
                    </div>
                  )}

                  {existingCategories.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {existingCategories.slice(0, 5).map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => {
                            setIsCustomCategory(false);
                            setCategory(cat);
                          }}
                          className={`px-2 py-0.5 rounded text-[10px] font-medium border cursor-pointer ${
                            category === cat
                              ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                              : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                          }`}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Item Type Dropdown & Custom Entry */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                      <Tag className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Item Type</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        const next = !isCustomItemType;
                        setIsCustomItemType(next);
                        if (next) {
                          setTimeout(() => {
                            customItemTypeInputRef.current?.focus({ preventScroll: true });
                          }, 40);
                        }
                      }}
                      className="text-[11px] font-semibold text-cyan-400 hover:text-cyan-300 flex items-center gap-1 cursor-pointer"
                    >
                      {isCustomItemType ? (
                        <>
                          <ChevronDown className="w-3 h-3" />
                          <span>Dropdown</span>
                        </>
                      ) : (
                        <>
                          <Plus className="w-3 h-3" />
                          <span>Custom Type</span>
                        </>
                      )}
                    </button>
                  </div>

                  {!isCustomItemType ? (
                    <div className="relative">
                      <select
                        value={itemType || ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '__custom__') {
                            setIsCustomItemType(true);
                            setItemType('');
                            setTimeout(() => {
                              customItemTypeInputRef.current?.focus({ preventScroll: true });
                            }, 40);
                          } else {
                            setItemType(val);
                          }
                        }}
                        className="w-full appearance-none px-3 py-2 pr-8 bg-slate-950 border border-slate-700 rounded-xl text-xs font-semibold text-white focus:outline-none focus:border-cyan-400 cursor-pointer"
                      >
                        <option value="">-- Select Item Type --</option>
                        {catalogItemTypes.length > 0 && (
                          <optgroup label="Your Item Types">
                            {catalogItemTypes.map((t) => (
                              <option key={`editor-type-exist-${t}`} value={t}>
                                {t}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {standardItemTypes.length > 0 && (
                          <optgroup label="Standard Item Types">
                            {standardItemTypes.map((t) => (
                              <option key={`editor-type-std-${t}`} value={t}>
                                {t}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        <option value="__custom__">+ Add New Custom Item Type...</option>
                      </select>
                      <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <input
                        ref={customItemTypeInputRef}
                        type="text"
                        value={itemType}
                        onChange={(e) => setItemType(e.target.value)}
                        placeholder="Type new item type..."
                        className="flex-1 px-3 py-2 bg-slate-950 border border-cyan-500/60 rounded-xl text-xs text-white focus:outline-none focus:border-cyan-400"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (itemType.trim()) {
                            saveCustomItemType(itemType.trim());
                          }
                          setIsCustomItemType(false);
                        }}
                        className="px-2.5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs shrink-0 cursor-pointer"
                      >
                        Done
                      </button>
                    </div>
                  )}

                  {catalogItemTypes.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {catalogItemTypes.slice(0, 5).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => {
                            setIsCustomItemType(false);
                            setItemType(t);
                          }}
                          className={`px-2 py-0.5 rounded text-[10px] font-medium border cursor-pointer ${
                            itemType === t
                              ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-300'
                              : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                          }`}
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5 mb-1.5">
                    <MapPin className="w-3.5 h-3.5 text-amber-400" />
                    <span>Location / Bin / Aisle</span>
                  </label>
                  <input
                    type="text"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder="e.g. Aisle 4, Bin B2..."
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white focus:outline-none focus:border-amber-400"
                  />
                  {existingLocations.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {existingLocations.slice(0, 5).map((loc) => (
                        <button
                          key={loc}
                          type="button"
                          onClick={() => setLocation(loc)}
                          className={`px-2 py-0.5 rounded text-[10px] font-medium border cursor-pointer ${
                            location === loc
                              ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                              : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                          }`}
                        >
                          {loc}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Row 5: Quantities, Cost, Day Price, Night Price, Unit */}
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-200 block mb-1.5">
                    Expected Qty
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={expectedQty}
                    onChange={(e) => setExpectedQty(e.target.value)}
                    onFocus={(e) => e.target.select()}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-white focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-200 block mb-1.5">
                    Counted Qty
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={countedQty}
                    onChange={(e) => setCountedQty(e.target.value)}
                    onFocus={(e) => e.target.select()}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-emerald-400 focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-200 flex items-center gap-1 mb-1.5">
                    <DollarSign className="w-3 h-3 text-amber-400" />
                    <span>Unit Cost</span>
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={cost}
                    onChange={(e) => setCost(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono text-white placeholder-slate-600 focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-bold text-amber-300 flex items-center gap-1 mb-1.5">
                    <DollarSign className="w-3 h-3 text-amber-400" />
                    <span>Day Price</span>
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={dayPrice}
                    onChange={(e) => setDayPrice(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-amber-300 placeholder-slate-600 focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-200 flex items-center gap-1 mb-1.5">
                    <DollarSign className="w-3 h-3 text-emerald-400" />
                    <span>Night Price</span>
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={sellingPrice}
                    onChange={(e) => setSellingPrice(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-emerald-400 placeholder-slate-600 focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-200 block mb-1.5">
                    Unit of Measure
                  </label>
                  <input
                    type="text"
                    list="common-units-editor-list"
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                    placeholder="ea, box..."
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white focus:outline-none focus:border-amber-400"
                  />
                  <datalist id="common-units-editor-list">
                    {COMMON_UNITS.map((u) => (
                      <option key={u} value={u} />
                    ))}
                  </datalist>
                </div>
              </div>

              {/* Row 6: Variance & Valuation Pill */}
              <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between text-xs font-mono">
                <div>
                  <span className="text-slate-400">Variance: </span>
                  <span
                    className={`font-bold ${
                      inspectorVariance === 0
                        ? 'text-emerald-400'
                        : inspectorVariance > 0
                        ? 'text-blue-400'
                        : 'text-rose-400'
                    }`}
                  >
                    {inspectorVariance > 0 ? `+${inspectorVariance}` : inspectorVariance}
                  </span>
                </div>
                {hasCost && (
                  <div>
                    <span className="text-slate-400">Total Count Value: </span>
                    <strong className="text-emerald-400">
                      ${(numCounted * numCost).toFixed(2)}
                    </strong>
                  </div>
                )}
              </div>

              {/* Row 7: Notes & Flags */}
              <div>
                <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5 mb-1.5">
                  <FileText className="w-3.5 h-3.5 text-slate-400" />
                  <span>Notes &amp; Description</span>
                </label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Supplier notes, audit remarks, batch numbers..."
                  className="w-full px-3.5 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400 resize-none"
                />
              </div>

              <div className="flex items-center gap-2 pt-1">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={isNewItem}
                    onChange={(e) => setIsNewItem(e.target.checked)}
                    className="w-4 h-4 rounded bg-slate-950 border-slate-700 text-amber-500 focus:ring-amber-400 cursor-pointer"
                  />
                  <span className="text-xs font-medium text-slate-300">
                    Flag as <strong className="text-purple-300">New / Unplanned Item</strong>
                  </span>
                </label>
              </div>

              {/* Action Footer */}
              <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
                {/* Left Actions: Delete / Duplicate / Count */}
                <div className="flex flex-wrap items-center gap-2">
                  {!isCreatingNew && activeItem && (
                    <>
                      {!confirmDeleteSingle ? (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSingle(true)}
                          className="px-3 py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 border border-rose-500/25 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Delete</span>
                        </button>
                      ) : (
                        <div className="flex items-center gap-1.5 bg-rose-950/90 border border-rose-500/40 px-2.5 py-1.5 rounded-xl">
                          <span className="text-xs text-rose-200 font-bold">Delete product?</span>
                          <button
                            type="button"
                            onClick={handleDeleteCurrent}
                            className="px-2 py-0.5 rounded bg-rose-500 text-white text-xs font-bold cursor-pointer"
                          >
                            Yes
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteSingle(false)}
                            className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-xs cursor-pointer"
                          >
                            No
                          </button>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={handleDuplicateCurrent}
                        className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                        title="Create a duplicate copy of this product"
                      >
                        <Copy className="w-3.5 h-3.5 text-amber-400" />
                        <span>Duplicate</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onOpenCountScreen(activeItem)}
                        className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                        title="Open this product on the Keypad Count Screen"
                      >
                        <Calculator className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Count Screen</span>
                      </button>
                    </>
                  )}
                </div>

                {/* Right Actions: Save & Next / Primary Save */}
                <div className="flex items-center gap-2">
                  {!isCreatingNew && filteredItems.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleSaveInspectorForm(true)}
                      className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-400 border border-amber-500/30 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Save &amp; Next</span>
                    </button>
                  )}

                  <button
                    type="submit"
                    className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-black text-xs shadow-lg shadow-amber-500/20 flex items-center gap-1.5 cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4 stroke-[2.5]" />
                    <span>{isCreatingNew ? 'Create Product' : 'Save Product'}</span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
        </>
      )}
    </div>
  );
}
