import React, { useState, useRef, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Plus,
  Scan,
  Sparkles,
  Tag,
  MapPin,
  DollarSign,
  Package,
  CheckCircle2,
  AlertCircle,
  Layers,
  FileText,
  Pencil,
  Trash2,
  Clock,
  Save,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Truck,
} from 'lucide-react';
import { InventoryItem, InventorySession } from '../types/inventory';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner';
import { soundFx } from '../utils/audio';
import {
  getCombinedCategories,
  saveCustomCategory,
  getCombinedVendors,
  saveCustomVendor,
  resolveVendorDisplayName,
} from '../utils/categories';
import { getCombinedLocations, addLocation } from '../utils/locations';

interface AddProductModalProps {
  session: InventorySession;
  initialBarcode?: string;
  editingProduct?: InventoryItem | null;
  onAddProduct: (
    product: InventoryItem,
    options?: {
      keepOpen?: boolean;
      openInCountScreen?: boolean;
      previousSku?: string;
      navigateToProduct?: InventoryItem;
    }
  ) => void;
  onDeleteProduct?: (product: InventoryItem) => void;
  onClose: () => void;
}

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

export function AddProductModal({
  session,
  initialBarcode = '',
  editingProduct = null,
  onAddProduct,
  onDeleteProduct,
  onClose,
}: AddProductModalProps) {
  // Controlled field states for ALL product attributes
  const [sku, setSku] = useState<string>(() => editingProduct?.sku || initialBarcode);
  const [caseBarcode, setCaseBarcode] = useState<string>(() => editingProduct?.caseBarcode || '');
  const [alternateBarcodes, setAlternateBarcodes] = useState<string[]>(
    () => editingProduct?.alternateBarcodes || []
  );
  const [newAltBarcodeInput, setNewAltBarcodeInput] = useState<string>('');
  const [vendor, setVendor] = useState<string>(
    () => resolveVendorDisplayName(editingProduct?.vendor) || editingProduct?.vendor || ''
  );
  const [vendorSku, setVendorSku] = useState<string>(() => editingProduct?.vendorSku || '');
  const [name, setName] = useState<string>(() => editingProduct?.name || '');
  const [size, setSize] = useState<string>(() => editingProduct?.size || '');
  const [category, setCategory] = useState<string>(() => editingProduct?.category || '');
  const [location, setLocation] = useState<string>(() => editingProduct?.location || '');
  const [expectedQty, setExpectedQty] = useState<string>(() =>
    editingProduct !== null && editingProduct !== undefined ? String(editingProduct.expectedQty) : '0'
  );
  const [countedQty, setCountedQty] = useState<string>(() =>
    editingProduct !== null && editingProduct !== undefined ? String(editingProduct.countedQty) : '0'
  );
  const [cost, setCost] = useState<string>(() =>
    editingProduct?.cost !== undefined ? String(editingProduct.cost) : ''
  );
  const [dayPrice, setDayPrice] = useState<string>(() =>
    editingProduct?.dayPrice !== undefined ? String(editingProduct.dayPrice) : ''
  );
  const [sellingPrice, setSellingPrice] = useState<string>(() =>
    editingProduct?.sellingPrice !== undefined ? String(editingProduct.sellingPrice) : ''
  );
  const [unit, setUnit] = useState<string>(() => editingProduct?.unit || 'ea');
  const [unitsPerCase, setUnitsPerCase] = useState<string>(() =>
    editingProduct?.unitsPerCase !== undefined && editingProduct.unitsPerCase > 0
      ? String(editingProduct.unitsPerCase)
      : ''
  );
  const [minStock, setMinStock] = useState<string>(() =>
    editingProduct?.minStock !== undefined && editingProduct.minStock >= 0
      ? String(editingProduct.minStock)
      : ''
  );
  const [floorShelfCapacity, setFloorShelfCapacity] = useState<string>(() =>
    editingProduct?.floorShelfCapacity !== undefined && editingProduct.floorShelfCapacity >= 0
      ? String(editingProduct.floorShelfCapacity)
      : ''
  );
  const [backroomCapacity, setBackroomCapacity] = useState<string>(() =>
    editingProduct?.backroomCapacity !== undefined && editingProduct.backroomCapacity >= 0
      ? String(editingProduct.backroomCapacity)
      : ''
  );
  const [notes, setNotes] = useState<string>(() => editingProduct?.notes || '');
  const [isNewItem, setIsNewItem] = useState<boolean>(() =>
    editingProduct ? !!editingProduct.isNewItem : !initialBarcode && !editingProduct
  );

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [addedCountInModal, setAddedCountInModal] = useState<number>(0);
  const [confirmDelete, setConfirmDelete] = useState<boolean>(false);
  const [isCustomCategory, setIsCustomCategory] = useState<boolean>(false);
  const [isCustomVendor, setIsCustomVendor] = useState<boolean>(false);
  const [isCustomLocation, setIsCustomLocation] = useState<boolean>(false);
  const [showAltBarcodeInput, setShowAltBarcodeInput] = useState<boolean>(false);

  const skuInputRef = useRef<HTMLInputElement | null>(null);
  const caseBarcodeInputRef = useRef<HTMLInputElement | null>(null);
  const altBarcodeInputRef = useRef<HTMLInputElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const customCategoryInputRef = useRef<HTMLInputElement | null>(null);
  const customVendorInputRef = useRef<HTMLInputElement | null>(null);
  const customLocationInputRef = useRef<HTMLInputElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

  // Alphabetically sorted items for Previous / Next navigation
  const alphabeticalItems = useMemo(() => {
    return [...session.items].sort(
      (a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) ||
        a.sku.localeCompare(b.sku, undefined, { numeric: true, sensitivity: 'base' })
    );
  }, [session.items]);

  // Position of the currently edited item inside alphabeticalItems
  const currentItemIndex = useMemo(() => {
    if (!editingProduct) return -1;
    return alphabeticalItems.findIndex(
      (i) =>
        i.id === editingProduct.id ||
        i.sku.toLowerCase() === editingProduct.sku.toLowerCase()
    );
  }, [editingProduct, alphabeticalItems]);

  // Sync state whenever editingProduct or initialBarcode prop changes
  useEffect(() => {
    // Lock document body scroll while modal is open
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    // Immediately reset backdrop and form scroll positions to top
    if (backdropRef.current) {
      backdropRef.current.scrollTop = 0;
    }
    if (formRef.current) {
      formRef.current.scrollTop = 0;
    }

    if (editingProduct) {
      setSku(editingProduct.sku);
      setCaseBarcode(editingProduct.caseBarcode || '');
      setAlternateBarcodes(editingProduct.alternateBarcodes || []);
      setNewAltBarcodeInput('');
      setVendor(resolveVendorDisplayName(editingProduct.vendor) || editingProduct.vendor || '');
      setVendorSku(editingProduct.vendorSku || '');
      setName(editingProduct.name);
      setSize(editingProduct.size || '');
      setCategory(editingProduct.category || '');
      setLocation(editingProduct.location || '');
      setExpectedQty(String(editingProduct.expectedQty));
      setCountedQty(String(editingProduct.countedQty));
      setCost(editingProduct.cost !== undefined ? String(editingProduct.cost) : '');
      setDayPrice(editingProduct.dayPrice !== undefined ? String(editingProduct.dayPrice) : '');
      setSellingPrice(
        editingProduct.sellingPrice !== undefined ? String(editingProduct.sellingPrice) : ''
      );
      setUnit(editingProduct.unit || 'ea');
      setUnitsPerCase(
        editingProduct.unitsPerCase !== undefined && editingProduct.unitsPerCase > 0
          ? String(editingProduct.unitsPerCase)
          : ''
      );
      setMinStock(
        editingProduct.minStock !== undefined && editingProduct.minStock >= 0
          ? String(editingProduct.minStock)
          : ''
      );
      setFloorShelfCapacity(
        editingProduct.floorShelfCapacity !== undefined && editingProduct.floorShelfCapacity >= 0
          ? String(editingProduct.floorShelfCapacity)
          : ''
      );
      setBackroomCapacity(
        editingProduct.backroomCapacity !== undefined && editingProduct.backroomCapacity >= 0
          ? String(editingProduct.backroomCapacity)
          : ''
      );
      setNotes(editingProduct.notes || '');
      setIsNewItem(!!editingProduct.isNewItem);
      setConfirmDelete(false);
      setIsCustomCategory(false);
      setIsCustomVendor(false);
      setIsCustomLocation(false);
      setShowAltBarcodeInput(false);
      setErrorMsg(null);
    } else {
      setSku(initialBarcode || '');
      setCaseBarcode('');
      setAlternateBarcodes([]);
      setNewAltBarcodeInput('');
      setVendor('');
      setVendorSku('');
      setName('');
      setSize('');
      setCategory('');
      setLocation('');
      setExpectedQty('0');
      setCountedQty('0');
      setCost('');
      setDayPrice('');
      setSellingPrice('');
      setUnit('ea');
      setUnitsPerCase('');
      setMinStock('');
      setFloorShelfCapacity('');
      setBackroomCapacity('');
      setNotes('');
      setIsNewItem(true);
      setConfirmDelete(false);
      setIsCustomCategory(false);
      setIsCustomVendor(false);
      setIsCustomLocation(false);
      setShowAltBarcodeInput(false);
      setErrorMsg(null);
    }

    // Only auto-focus on non-touch devices to avoid popping up mobile keyboards and scrolling the viewport down
    const isTouchDevice =
      typeof window !== 'undefined' &&
      (window.matchMedia('(pointer: coarse)').matches ||
        'ontouchstart' in window ||
        navigator.maxTouchPoints > 0);

    if (!isTouchDevice) {
      setTimeout(() => {
        if (editingProduct || initialBarcode) {
          nameInputRef.current?.focus({ preventScroll: true });
        } else {
          skuInputRef.current?.focus({ preventScroll: true });
        }
      }, 60);
    }

    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, [editingProduct, initialBarcode]);

  // Extract existing unique categories and standard preset categories for the Category Dropdown
  const { catalogCategories, standardCategories } = useMemo(
    () => getCombinedCategories(session.items, isCustomCategory ? undefined : category),
    [session.items, category, isCustomCategory]
  );

  // Extract combined vendors for the Vendor Dropdown
  const catalogVendors = useMemo(
    () => getCombinedVendors(session.items, isCustomVendor ? undefined : vendor),
    [session.items, vendor, isCustomVendor]
  );

  // Extract combined locations for the Location Dropdown
  const catalogLocations = useMemo(
    () => getCombinedLocations(session.items, isCustomLocation ? undefined : location),
    [session.items, location, isCustomLocation]
  );

  // Check if typed/scanned SKU, Case Barcode, or Vendor SKU matches another item in session (when adding)
  const existingMatch = useMemo(() => {
    if (editingProduct) return undefined;
    const cleanSku = sku.trim().toLowerCase();
    const cleanCase = caseBarcode.trim().toLowerCase();
    const cleanVendor = vendorSku.trim().toLowerCase();
    if (!cleanSku && !cleanCase && !cleanVendor) return undefined;
    return session.items.find((item) => {
      const itemSku = item.sku.toLowerCase();
      const itemCase = item.caseBarcode?.toLowerCase() || '';
      const itemVendor = item.vendorSku?.toLowerCase() || '';
      const itemAlts = (item.alternateBarcodes || []).map((a) => a.toLowerCase());
      if (
        cleanSku &&
        (itemSku === cleanSku ||
          (itemCase && itemCase === cleanSku) ||
          (itemVendor && itemVendor === cleanSku) ||
          itemAlts.includes(cleanSku))
      ) {
        return true;
      }
      if (
        cleanCase &&
        (itemSku === cleanCase ||
          (itemCase && itemCase === cleanCase) ||
          (itemVendor && itemVendor === cleanCase) ||
          itemAlts.includes(cleanCase))
      ) {
        return true;
      }
      if (
        cleanVendor &&
        ((itemVendor && itemVendor === cleanVendor) ||
          itemSku === cleanVendor ||
          (itemCase && itemCase === cleanVendor) ||
          itemAlts.includes(cleanVendor))
      ) {
        return true;
      }
      return false;
    });
  }, [sku, caseBarcode, vendorSku, session.items, editingProduct]);

  // Pre-fill fields if user chooses to load existing catalog match
  const handleLoadExistingMatch = () => {
    if (!existingMatch) return;
    soundFx.playKeyClick();
    setSku(existingMatch.sku);
    setCaseBarcode(existingMatch.caseBarcode || '');
    setAlternateBarcodes(existingMatch.alternateBarcodes || []);
    setNewAltBarcodeInput('');
    setVendor(existingMatch.vendor || '');
    setVendorSku(existingMatch.vendorSku || '');
    setName(existingMatch.name);
    setSize(existingMatch.size || '');
    setCategory(existingMatch.category || '');
    setLocation(existingMatch.location || '');
    setExpectedQty(String(existingMatch.expectedQty));
    setCountedQty(String(existingMatch.countedQty));
    setCost(existingMatch.cost !== undefined ? String(existingMatch.cost) : '');
    setSellingPrice(
      existingMatch.sellingPrice !== undefined ? String(existingMatch.sellingPrice) : ''
    );
    setUnit(existingMatch.unit || 'ea');
    setUnitsPerCase(
      existingMatch.unitsPerCase !== undefined && existingMatch.unitsPerCase > 0
        ? String(existingMatch.unitsPerCase)
        : ''
    );
    setMinStock(
      existingMatch.minStock !== undefined && existingMatch.minStock >= 0
        ? String(existingMatch.minStock)
        : ''
    );
    setFloorShelfCapacity(
      existingMatch.floorShelfCapacity !== undefined && existingMatch.floorShelfCapacity >= 0
        ? String(existingMatch.floorShelfCapacity)
        : ''
    );
    setBackroomCapacity(
      existingMatch.backroomCapacity !== undefined && existingMatch.backroomCapacity >= 0
        ? String(existingMatch.backroomCapacity)
        : ''
    );
    setNotes(existingMatch.notes || '');
    setIsNewItem(!!existingMatch.isNewItem);
  };

  const handleAddAlternateBarcode = (rawCode?: string) => {
    const codeToAdd = (rawCode !== undefined ? rawCode : newAltBarcodeInput).trim();
    if (!codeToAdd) return;

    const lower = codeToAdd.toLowerCase();
    if (sku.trim().toLowerCase() === lower) {
      soundFx.playNotFound();
      setErrorMsg(`"${codeToAdd}" is already set as the Primary Barcode / SKU.`);
      return;
    }

    if (alternateBarcodes.some((b) => b.toLowerCase() === lower)) {
      soundFx.playNotFound();
      setErrorMsg(`"${codeToAdd}" is already in this product's alternate barcodes list.`);
      return;
    }

    const baseId = (editingProduct || existingMatch)?.id;
    const duplicateOther = session.items.find(
      (i) =>
        i.id !== baseId &&
        (i.sku.toLowerCase() === lower ||
          (i.alternateBarcodes && i.alternateBarcodes.some((a) => a.toLowerCase() === lower)))
    );

    if (duplicateOther) {
      soundFx.playNotFound();
      setErrorMsg(
        `Barcode "${codeToAdd}" is already assigned to "${duplicateOther.name}" (${duplicateOther.sku}).`
      );
      return;
    }

    soundFx.playKeyClick();
    setAlternateBarcodes((prev) => [...prev, codeToAdd]);
    setNewAltBarcodeInput('');
    setErrorMsg(null);
  };

  const handleRemoveAlternateBarcode = (codeToRemove: string) => {
    soundFx.playKeyClick();
    setAlternateBarcodes((prev) => prev.filter((b) => b !== codeToRemove));
  };

  // Listen for hardware barcode scanner inputs
  useBarcodeScanner({
    enabled: true,
    onScan: (scannedCode) => {
      const clean = scannedCode.trim();
      if (!clean) return;
      soundFx.playScanSuccess();
      if (
        typeof document !== 'undefined' &&
        document.activeElement === altBarcodeInputRef.current
      ) {
        handleAddAlternateBarcode(clean);
      } else if (
        typeof document !== 'undefined' &&
        document.activeElement === caseBarcodeInputRef.current
      ) {
        setCaseBarcode(clean);
        setErrorMsg(null);
      } else {
        setSku(clean);
        setErrorMsg(null);
        setTimeout(() => {
          nameInputRef.current?.focus({ preventScroll: true });
        }, 50);
      }
    },
  });

  const resetForm = () => {
    setSku('');
    setCaseBarcode('');
    setAlternateBarcodes([]);
    setNewAltBarcodeInput('');
    setVendor('');
    setVendorSku('');
    setName('');
    setSize('');
    setExpectedQty('0');
    setCountedQty('0');
    setCost('');
    setSellingPrice('');
    setUnitsPerCase('');
    setMinStock('');
    setFloorShelfCapacity('');
    setBackroomCapacity('');
    setNotes('');
    setIsNewItem(true);
    setErrorMsg(null);
    setTimeout(() => {
      skuInputRef.current?.focus({ preventScroll: true });
    }, 50);
  };

  // Real-time calculation helpers
  const numExpected = Math.max(0, parseInt(expectedQty, 10) || 0);
  const numCounted = Math.max(0, parseInt(countedQty, 10) || 0);
  const variance = numCounted - numExpected;
  const numCost = cost.trim() !== '' ? parseFloat(cost) : NaN;
  const hasCost = !isNaN(numCost) && numCost >= 0;
  const numSellingPrice = sellingPrice.trim() !== '' ? parseFloat(sellingPrice) : NaN;
  const hasSellingPrice = !isNaN(numSellingPrice) && numSellingPrice >= 0;
  const countedVal = hasCost ? numCounted * numCost : null;
  const expectedVal = hasCost ? numExpected * numCost : null;

  const buildAndSubmit = (options: {
    keepOpen?: boolean;
    openInCountScreen?: boolean;
    navigateDirection?: 'prev' | 'next';
  }) => {
    const cleanSku = sku.trim();
    const cleanCaseBarcode = caseBarcode.trim();
    const cleanVendor = vendor.trim();
    const cleanVendorSku = vendorSku.trim();
    const cleanName = name.trim();

    if (!cleanSku) {
      soundFx.playNotFound();
      setErrorMsg('Please enter or scan a Barcode / SKU.');
      skuInputRef.current?.focus({ preventScroll: true });
      return;
    }

    if (!cleanName) {
      soundFx.playNotFound();
      setErrorMsg('Please enter a Product Name / Description.');
      nameInputRef.current?.focus({ preventScroll: true });
      return;
    }

    if (cleanCaseBarcode && cleanCaseBarcode.toLowerCase() === cleanSku.toLowerCase()) {
      soundFx.playNotFound();
      setErrorMsg('Case Barcode cannot be identical to the Primary Barcode / SKU.');
      caseBarcodeInputRef.current?.focus({ preventScroll: true });
      return;
    }

    // Ensure SKU and Case Barcode uniqueness against OTHER products
    if (editingProduct) {
      const duplicateOther = session.items.find(
        (i) =>
          i.id !== editingProduct.id &&
          (i.sku.toLowerCase() === cleanSku.toLowerCase() ||
            (i.caseBarcode && i.caseBarcode.toLowerCase() === cleanSku.toLowerCase()) ||
            (i.alternateBarcodes &&
              i.alternateBarcodes.some((a) => a.toLowerCase() === cleanSku.toLowerCase())))
      );
      if (duplicateOther) {
        soundFx.playNotFound();
        setErrorMsg(`Another product ("${duplicateOther.name}") already uses barcode "${cleanSku}".`);
        return;
      }

      if (cleanCaseBarcode) {
        const duplicateCaseOther = session.items.find(
          (i) =>
            i.id !== editingProduct.id &&
            (i.sku.toLowerCase() === cleanCaseBarcode.toLowerCase() ||
              (i.caseBarcode && i.caseBarcode.toLowerCase() === cleanCaseBarcode.toLowerCase()) ||
              (i.alternateBarcodes &&
                i.alternateBarcodes.some((a) => a.toLowerCase() === cleanCaseBarcode.toLowerCase())))
        );
        if (duplicateCaseOther) {
          soundFx.playNotFound();
          setErrorMsg(
            `Another product ("${duplicateCaseOther.name}") already uses barcode "${cleanCaseBarcode}".`
          );
          return;
        }
      }
    }

    const finalAltBarcodes = [...alternateBarcodes];
    const pendingAlt = newAltBarcodeInput.trim();
    if (
      pendingAlt &&
      pendingAlt.toLowerCase() !== cleanSku.toLowerCase() &&
      pendingAlt.toLowerCase() !== cleanCaseBarcode.toLowerCase() &&
      !finalAltBarcodes.some((b) => b.toLowerCase() === pendingAlt.toLowerCase())
    ) {
      finalAltBarcodes.push(pendingAlt);
    }
    const dedupedAltBarcodes = finalAltBarcodes.filter(
      (b) =>
        b.trim().length > 0 &&
        b.trim().toLowerCase() !== cleanSku.toLowerCase() &&
        b.trim().toLowerCase() !== cleanCaseBarcode.toLowerCase()
    );

    const nowIso = new Date().toISOString();
    const baseItem = editingProduct || existingMatch;

    const finalCategory = category.trim() || 'General';
    saveCustomCategory(finalCategory);
    if (cleanVendor) {
      saveCustomVendor(cleanVendor);
    }
    const cleanLocation = location.trim();
    if (cleanLocation) {
      addLocation(cleanLocation);
    }

    const parsedUnitsPerCase = unitsPerCase.trim() !== '' ? parseInt(unitsPerCase, 10) : NaN;
    const validUnitsPerCase =
      !isNaN(parsedUnitsPerCase) && parsedUnitsPerCase > 0
        ? parsedUnitsPerCase
        : baseItem?.unitsPerCase;

    const parsedMinStock = minStock.trim() !== '' ? parseInt(minStock, 10) : NaN;
    const validMinStock =
      !isNaN(parsedMinStock) && parsedMinStock >= 0 ? parsedMinStock : baseItem?.minStock;

    const parsedFloorCap =
      floorShelfCapacity.trim() !== '' ? parseInt(floorShelfCapacity, 10) : NaN;
    const validFloorCap =
      !isNaN(parsedFloorCap) && parsedFloorCap >= 0
        ? parsedFloorCap
        : baseItem?.floorShelfCapacity;

    const parsedBackroomCap =
      backroomCapacity.trim() !== '' ? parseInt(backroomCapacity, 10) : NaN;
    const validBackroomCap =
      !isNaN(parsedBackroomCap) && parsedBackroomCap >= 0
        ? parsedBackroomCap
        : baseItem?.backroomCapacity;

    const newItem: InventoryItem = {
      id: baseItem
        ? baseItem.id
        : `item_manual_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      sku: cleanSku,
      caseBarcode: cleanCaseBarcode || undefined,
      alternateBarcodes: dedupedAltBarcodes.length > 0 ? dedupedAltBarcodes : undefined,
      vendor: cleanVendor || undefined,
      vendorSku: cleanVendorSku || undefined,
      name: cleanName,
      size: size.trim() || undefined,
      category: finalCategory,
      location: cleanLocation || undefined,
      locationCounts: baseItem?.locationCounts,
      expectedQty: numExpected,
      countedQty: numCounted,
      minStock: validMinStock,
      floorShelfCapacity: validFloorCap,
      backroomCapacity: validBackroomCap,
      cost: hasCost ? numCost : undefined,
      dayPrice:
        dayPrice.trim() !== '' && !isNaN(parseFloat(dayPrice)) && parseFloat(dayPrice) >= 0
          ? parseFloat(dayPrice)
          : baseItem?.dayPrice,
      sellingPrice: hasSellingPrice ? numSellingPrice : undefined,
      unit: unit.trim() || 'ea',
      unitsPerCase: validUnitsPerCase,
      notes: notes.trim() || undefined,
      lastScannedAt: numCounted > 0 ? (baseItem?.lastScannedAt || nowIso) : baseItem?.lastScannedAt,
      isNewItem: isNewItem,
    };

    const previousSku =
      editingProduct && editingProduct.sku !== cleanSku ? editingProduct.sku : undefined;

    if (options.navigateDirection && editingProduct && alphabeticalItems.length > 0) {
      const total = alphabeticalItems.length;
      const baseIdx = currentItemIndex >= 0 ? currentItemIndex : 0;
      const targetIdx =
        options.navigateDirection === 'next'
          ? (baseIdx + 1) % total
          : (baseIdx - 1 + total) % total;
      const nextTarget =
        targetIdx === baseIdx ? newItem : alphabeticalItems[targetIdx];

      soundFx.playCountConfirmed();
      onAddProduct(newItem, {
        keepOpen: true,
        previousSku,
        navigateToProduct: nextTarget,
      });
      return;
    }

    soundFx.playCountConfirmed();
    onAddProduct(newItem, { ...options, previousSku });

    if (options.keepOpen) {
      setAddedCountInModal((prev) => prev + 1);
      resetForm();
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    buildAndSubmit({ keepOpen: false });
  };

  const modalContent = (
    <div
      ref={backdropRef}
      className="fixed inset-0 z-[9999] bg-black/85 backdrop-blur-sm flex flex-col items-center justify-start sm:justify-center p-2 sm:p-4 overflow-hidden"
    >
      <div className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl max-w-2xl w-full h-full sm:h-auto max-h-full sm:max-h-[90vh] overflow-hidden shadow-2xl flex flex-col">
        {/* Modal Header with Cancel & Save Changes at the top */}
        <div className="p-3.5 sm:p-5 border-b border-slate-800 flex items-center justify-between bg-slate-900 shrink-0 gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700 transition-colors cursor-pointer shrink-0"
              title="Cancel"
            >
              Cancel
            </button>

            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm sm:text-base font-extrabold text-white truncate">
                  {editingProduct
                    ? 'Edit Product'
                    : existingMatch
                    ? 'Update Product in Catalog'
                    : 'Add New Product'}
                </h3>
                {editingProduct && currentItemIndex >= 0 && session.items.length > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-slate-800 text-slate-300 border border-slate-700 font-mono text-[10px] sm:text-[11px] font-bold">
                    {currentItemIndex + 1} of {session.items.length}
                  </span>
                )}
                {addedCountInModal > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-mono text-[10px] sm:text-[11px] font-bold">
                    +{addedCountInModal}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => buildAndSubmit({ keepOpen: false })}
              aria-label={editingProduct ? 'Save Changes' : existingMatch ? 'Update Product' : 'Add Product'}
              title={editingProduct ? 'Save Changes' : existingMatch ? 'Update Product' : 'Add Product'}
              className="w-10 h-10 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-black shadow-md shadow-amber-500/20 flex items-center justify-center transition-all cursor-pointer shrink-0"
            >
              <Save className="w-4 h-4 sm:w-5 sm:h-5 stroke-[2.25]" />
            </button>

            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
              title="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Modal Body: Complete, Unrestricted Product Field Form */}
        <form ref={formRef} onSubmit={handleFormSubmit} className="p-3.5 sm:p-6 space-y-4 overflow-y-auto flex-auto min-h-0 overscroll-contain">

          {/* Error Banner */}
          {errorMsg && (
            <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/25 flex items-center gap-2 text-xs text-rose-300">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Section 1: Identification (Product Name FIRST, then Barcodes) */}
          <div className="bg-slate-950/60 border border-slate-800/80 rounded-2xl p-3.5 sm:p-4 space-y-3.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-400/90 block">
              Identification &amp; Barcodes
            </span>

            {/* 1. Product Name / Description & Size */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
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
                    if (errorMsg) setErrorMsg(null);
                  }}
                  placeholder="e.g. Wireless Laser Barcode Scanner Pro 2D"
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-semibold text-white placeholder-slate-500 focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400"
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
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-semibold text-white placeholder-slate-500 focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400"
                />
              </div>
            </div>

            {/* 2. Barcode / Primary SKU & Case Barcode Fields */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <Scan className="w-3.5 h-3.5 text-amber-400" />
                    <span>Primary Barcode / SKU *</span>
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <input
                      ref={skuInputRef}
                      data-scanner-input="true"
                      type="text"
                      value={sku}
                      onChange={(e) => {
                        setSku(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      placeholder="Scan barcode or type SKU / UPC..."
                      className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono text-amber-400 font-bold placeholder-slate-500 focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400"
                      autoComplete="off"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      setShowAltBarcodeInput(true);
                      setTimeout(() => {
                        altBarcodeInputRef.current?.focus({ preventScroll: true });
                      }, 40);
                    }}
                    className="px-3 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-400 hover:text-amber-300 text-xs font-bold flex items-center gap-1 shrink-0 cursor-pointer transition-colors"
                    title="Add Alternate Barcode"
                  >
                    <Plus className="w-4 h-4 stroke-[2.5]" />
                  </button>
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

                <div className="relative">
                  <input
                    ref={caseBarcodeInputRef}
                    data-scanner-input="true"
                    type="text"
                    value={caseBarcode}
                    onChange={(e) => {
                      setCaseBarcode(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    placeholder="Scan or type master case barcode..."
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono text-sky-300 font-bold placeholder-slate-500 focus:outline-none focus:border-sky-400 focus:ring-1 focus:ring-sky-400"
                    autoComplete="off"
                  />
                </div>
              </div>
            </div>

            {/* Duplicate SKU Warning / Load Existing (when adding) */}
            {!editingProduct && existingMatch && (
              <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 flex items-center justify-between gap-2 text-xs">
                <div className="text-amber-200 min-w-0">
                  <span className="font-bold text-amber-400">Item already exists:</span>{' '}
                  <span className="truncate">{existingMatch.name}</span> (Exp: {existingMatch.expectedQty}, Counted: {existingMatch.countedQty})
                </div>
                <button
                  type="button"
                  onClick={handleLoadExistingMatch}
                  className="px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 font-bold text-[11px] shrink-0 hover:bg-amber-400 cursor-pointer"
                >
                  Load Details
                </button>
              </div>
            )}

            {/* 2B. Alternate / Additional Barcodes (Hidden unless populated or + button clicked) */}
            {(alternateBarcodes.length > 0 || showAltBarcodeInput) && (
              <div className="pt-1 border-t border-slate-800/70">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <Scan className="w-3.5 h-3.5 text-amber-400" />
                    <span>Alternate Barcodes</span>
                  </label>
                  <div className="flex items-center gap-2">
                    {alternateBarcodes.length > 0 && (
                      <span className="text-[11px] font-mono text-amber-400 font-semibold">
                        {alternateBarcodes.length} extra {alternateBarcodes.length === 1 ? 'code' : 'codes'}
                      </span>
                    )}
                    {alternateBarcodes.length === 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowAltBarcodeInput(false);
                          setNewAltBarcodeInput('');
                        }}
                        className="text-slate-400 hover:text-slate-200 text-[11px] flex items-center gap-0.5 cursor-pointer"
                        title="Hide alternate barcode field"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    ref={altBarcodeInputRef}
                    data-scanner-input="true"
                    type="text"
                    value={newAltBarcodeInput}
                    onChange={(e) => {
                      setNewAltBarcodeInput(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddAlternateBarcode();
                      }
                    }}
                    placeholder="Scan or type extra barcode..."
                    className="flex-1 px-3.5 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-400"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => handleAddAlternateBarcode()}
                    disabled={!newAltBarcodeInput.trim()}
                    className="px-3 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-40 border border-amber-500/40 text-amber-300 text-xs font-bold flex items-center gap-1 shrink-0 cursor-pointer transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add</span>
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5 mt-2.5">
                  {alternateBarcodes.map((altCode) => (
                    <span
                      key={altCode}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs font-mono text-amber-300 font-semibold"
                    >
                      <span>{altCode}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveAlternateBarcode(altCode)}
                        className="text-slate-400 hover:text-rose-400 transition-colors cursor-pointer"
                        title={`Remove barcode ${altCode}`}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* 3. Vendor (Optional) & Vendor SKU */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <Truck className="w-3.5 h-3.5 text-amber-400" />
                    <span>Vendor / Supplier (Optional)</span>
                  </label>
                </div>

                {!isCustomVendor ? (
                  <div className="relative">
                    <select
                      value={vendor || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '__custom__') {
                          setIsCustomVendor(true);
                          setVendor('');
                          setTimeout(() => {
                            customVendorInputRef.current?.focus({ preventScroll: true });
                          }, 40);
                        } else {
                          setVendor(val);
                        }
                      }}
                      className="w-full appearance-none px-3.5 py-2.5 pr-9 bg-slate-950 border border-slate-700 rounded-xl text-xs font-semibold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                    >
                      <option value="">-- Select Vendor / Supplier --</option>
                      {catalogVendors.map((v) => (
                        <option key={`vendor-opt-${v}`} value={v}>
                          {v}
                        </option>
                      ))}
                      <option value="__custom__">+ Add New Vendor...</option>
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <input
                      ref={customVendorInputRef}
                      type="text"
                      value={vendor}
                      onChange={(e) => setVendor(e.target.value)}
                      placeholder="Type new vendor (e.g. Acme Supply Co.)..."
                      className="flex-1 px-3.5 py-2.5 bg-slate-950 border border-amber-500/60 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (vendor.trim()) {
                          saveCustomVendor(vendor.trim());
                        }
                        setIsCustomVendor(false);
                      }}
                      className="px-3 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shrink-0 cursor-pointer"
                      title="Confirm custom vendor"
                    >
                      Done
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsCustomVendor(false)}
                      className="px-2.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs shrink-0 cursor-pointer"
                      title="Back to vendor dropdown"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5 mb-1.5">
                  <Tag className="w-3.5 h-3.5 text-amber-400" />
                  <span>Vendor SKU / Supplier Part #</span>
                </label>
                <input
                  type="text"
                  value={vendorSku}
                  onChange={(e) => setVendorSku(e.target.value)}
                  placeholder="e.g. VND-99021, manufacturer code..."
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400"
                  autoComplete="off"
                />
              </div>
            </div>
          </div>

          {/* Section 2: Organization (Category & Location) */}
          <div className="bg-slate-950/60 border border-slate-800/80 rounded-2xl p-3.5 sm:p-4 space-y-3.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-400/90 block">
              Categorization &amp; Warehouse Location
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {/* Category Dropdown & Custom Entry */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-amber-400" />
                    <span>Category / Department</span>
                  </label>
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
                      className="w-full appearance-none px-3.5 py-2.5 pr-9 bg-slate-950 border border-slate-700 rounded-xl text-xs font-semibold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                    >
                      <option value="">-- Select Product Category --</option>
                      {catalogCategories.length > 0 && (
                        <optgroup label="Your Catalog Categories">
                          {catalogCategories.map((cat) => (
                            <option key={`cat-existing-${cat}`} value={cat}>
                              {cat}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      <optgroup label="Standard Categories">
                        {standardCategories.map((cat) => (
                          <option key={`cat-std-${cat}`} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </optgroup>
                      <option value="__custom__">+ Add New Custom Category...</option>
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <input
                      ref={customCategoryInputRef}
                      type="text"
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                      placeholder="Type new category (e.g. Hardware, Dairy)..."
                      className="flex-1 px-3.5 py-2.5 bg-slate-950 border border-amber-500/60 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (category.trim()) {
                          saveCustomCategory(category.trim());
                        }
                        setIsCustomCategory(false);
                      }}
                      className="px-3 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shrink-0 cursor-pointer"
                      title="Confirm custom category"
                    >
                      Done
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsCustomCategory(false)}
                      className="px-2.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs shrink-0 cursor-pointer"
                      title="Back to category dropdown"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {/* Location Dropdown & Custom Entry */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-amber-400" />
                    <span>Location / Bin / Aisle / Shelf</span>
                  </label>
                </div>

                {!isCustomLocation ? (
                  <div className="relative">
                    <select
                      value={location || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '__custom__') {
                          setIsCustomLocation(true);
                          setLocation('');
                          setTimeout(() => {
                            customLocationInputRef.current?.focus({ preventScroll: true });
                          }, 40);
                        } else {
                          setLocation(val);
                        }
                      }}
                      className="w-full appearance-none px-3.5 py-2.5 pr-9 bg-slate-950 border border-slate-700 rounded-xl text-xs font-semibold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                    >
                      <option value="">-- Select Location / Bin --</option>
                      {catalogLocations.map((loc) => (
                        <option key={loc.id} value={loc.name}>
                          {loc.name}
                        </option>
                      ))}
                      <option value="__custom__">+ Add New Location...</option>
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <input
                      ref={customLocationInputRef}
                      type="text"
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                      placeholder="Type new location (e.g. Aisle 4, Bin B-12)..."
                      className="flex-1 px-3.5 py-2.5 bg-slate-950 border border-amber-500/60 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (location.trim()) {
                          addLocation(location.trim());
                        }
                        setIsCustomLocation(false);
                      }}
                      className="px-3 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shrink-0 cursor-pointer"
                      title="Confirm new location"
                    >
                      Done
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsCustomLocation(false)}
                      className="px-2.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs shrink-0 cursor-pointer"
                      title="Back to location dropdown"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {editingProduct?.locationCounts &&
                  Object.keys(editingProduct.locationCounts).length > 0 && (
                    <div className="mt-2 pt-2 border-t border-slate-800/80">
                      <span className="text-[10px] font-mono uppercase text-slate-400 block mb-1">
                        Scanned Counts by Location:
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {Object.entries(editingProduct.locationCounts).map(([locName, qty]) => (
                          <span
                            key={locName}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-950 border border-slate-700 text-[11px] font-mono text-slate-300"
                          >
                            <MapPin className="w-3 h-3 text-amber-400" />
                            <span>{locName}:</span>
                            <strong className="text-emerald-400">{qty}</strong>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
              </div>
            </div>
          </div>

          {/* Section 3: Inventory Quantities, Capacities & Valuation */}
          <div className="bg-slate-950/60 border border-slate-800/80 rounded-2xl p-3.5 sm:p-4 space-y-3.5">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-amber-400/90 block">
                Quantities, Shelf &amp; Backroom Capacity, Cost &amp; Unit
              </span>
              <div className="flex items-center gap-2 flex-wrap">
                {((parseInt(floorShelfCapacity, 10) || 0) > 0 ||
                  (parseInt(backroomCapacity, 10) || 0) > 0) && (
                  <span className="px-2 py-0.5 rounded-lg bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 font-mono text-[11px] font-bold">
                    Total Capacity:{' '}
                    {Math.max(0, parseInt(floorShelfCapacity, 10) || 0) +
                      Math.max(0, parseInt(backroomCapacity, 10) || 0)}{' '}
                    ({Math.max(0, parseInt(floorShelfCapacity, 10) || 0)} Floor +{' '}
                    {Math.max(0, parseInt(backroomCapacity, 10) || 0)} Backroom)
                  </span>
                )}
                {/* Real-time Variance Badge */}
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-slate-400 font-mono">Variance:</span>
                  <span
                    className={`font-mono font-bold text-xs px-2 py-0.5 rounded-lg border ${
                      variance === 0
                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                        : variance > 0
                        ? 'bg-blue-500/15 border-blue-500/30 text-blue-400'
                        : 'bg-rose-500/15 border-rose-500/30 text-rose-400'
                    }`}
                  >
                    {variance > 0 ? `+${variance}` : variance} ({variance === 0 ? 'Match' : variance > 0 ? 'Over' : 'Under'})
                  </span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {/* Expected Quantity */}
              <div>
                <label className="text-[11px] font-bold text-slate-200 block mb-1.5">
                  Expected (Book) Qty
                </label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={expectedQty}
                  onChange={(e) => setExpectedQty(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-base font-mono font-bold text-white focus:outline-none focus:border-amber-400"
                />
              </div>

              {/* Counted Quantity */}
              <div>
                <label className="text-[11px] font-bold text-slate-200 block mb-1.5">
                  Counted (Actual) Qty
                </label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={countedQty}
                  onChange={(e) => setCountedQty(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-base font-mono font-bold text-emerald-400 focus:outline-none focus:border-amber-400"
                />
              </div>

              {/* Minimum Stock (Par) */}
              <div>
                <label className="text-[11px] font-bold text-sky-300 block mb-1.5">
                  Min Stock (Par)
                </label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={minStock}
                  onChange={(e) => setMinStock(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  placeholder="Optional par..."
                  className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-base font-mono font-bold text-sky-300 placeholder-slate-600 focus:outline-none focus:border-sky-400"
                />
              </div>

              {/* Floor Shelf Capacity */}
              <div>
                <label className="text-[11px] font-bold text-cyan-300 block mb-1.5">
                  Floor Shelf Capacity
                </label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={floorShelfCapacity}
                  onChange={(e) => setFloorShelfCapacity(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  placeholder="Max floor units..."
                  className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-base font-mono font-bold text-cyan-300 placeholder-slate-600 focus:outline-none focus:border-cyan-400"
                />
              </div>

              {/* Backroom Capacity */}
              <div>
                <label className="text-[11px] font-bold text-emerald-300 block mb-1.5">
                  Backroom Capacity
                </label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={backroomCapacity}
                  onChange={(e) => setBackroomCapacity(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  placeholder="Max backroom units..."
                  className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-base font-mono font-bold text-emerald-300 placeholder-slate-600 focus:outline-none focus:border-emerald-400"
                />
              </div>

              {/* Items per Case */}
              <div>
                <label className="text-[11px] font-bold text-slate-200 flex items-center gap-1 mb-1.5">
                  <Package className="w-3 h-3 text-amber-400" />
                  <span>Items per Case</span>
                </label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={unitsPerCase}
                  onChange={(e) => setUnitsPerCase(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  placeholder="e.g. 6, 12, 24..."
                  className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-amber-300 placeholder-slate-600 focus:outline-none focus:border-amber-400"
                />
              </div>

              {/* Unit Cost ($) */}
              <div>
                <label className="text-[11px] font-bold text-slate-200 flex items-center gap-1 mb-1.5">
                  <DollarSign className="w-3 h-3 text-amber-400" />
                  <span>Unit Cost ($)</span>
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={cost}
                  onChange={(e) => setCost(e.target.value)}
                  placeholder="0.00"
                  className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono text-white placeholder-slate-600 focus:outline-none focus:border-amber-400"
                />
              </div>

              {/* Day Price ($) */}
              <div>
                <label className="text-[11px] font-bold text-amber-300 flex items-center gap-1 mb-1.5">
                  <DollarSign className="w-3 h-3 text-amber-400" />
                  <span>Day Price ($)</span>
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={dayPrice}
                  onChange={(e) => setDayPrice(e.target.value)}
                  placeholder="0.00"
                  className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-amber-300 placeholder-slate-600 focus:outline-none focus:border-amber-400"
                />
              </div>

              {/* Night Price ($) */}
              <div>
                <label className="text-[11px] font-bold text-slate-200 flex items-center gap-1 mb-1.5">
                  <DollarSign className="w-3 h-3 text-emerald-400" />
                  <span>Night Price ($)</span>
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={sellingPrice}
                  onChange={(e) => setSellingPrice(e.target.value)}
                  placeholder="0.00"
                  className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-emerald-400 placeholder-slate-600 focus:outline-none focus:border-amber-400"
                />
              </div>

              {/* Unit of Measure: Custom typing + Datalist presets */}
              <div>
                <label className="text-[11px] font-bold text-slate-200 flex items-center gap-1 mb-1.5">
                  <Tag className="w-3 h-3 text-amber-400" />
                  <span>Unit of Measure</span>
                </label>
                <div className="relative">
                  <input
                    type="text"
                    list="common-units-list"
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                    placeholder="ea, box, kg..."
                    className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono text-white placeholder-slate-600 focus:outline-none focus:border-amber-400"
                  />
                  <datalist id="common-units-list">
                    {COMMON_UNITS.map((u) => (
                      <option key={u} value={u} />
                    ))}
                  </datalist>
                </div>
              </div>
            </div>

            {/* Live Valuation Summary (if cost entered) */}
            {hasCost && (
              <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-between text-xs font-mono text-slate-300">
                <div>
                  <span className="text-slate-400">Expected Value:</span>{' '}
                  <strong className="text-white">${expectedVal?.toFixed(2)}</strong>
                </div>
                <div>
                  <span className="text-slate-400">Counted Value:</span>{' '}
                  <strong className="text-emerald-400">${countedVal?.toFixed(2)}</strong>
                </div>
              </div>
            )}
          </div>

          {/* Section 4: Notes & Flags */}
          <div className="bg-slate-950/60 border border-slate-800/80 rounded-2xl p-3.5 sm:p-4 space-y-3">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-400/90 block">
              Notes &amp; Item Status
            </span>

            {/* Notes Textarea */}
            <div>
              <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5 mb-1.5">
                <FileText className="w-3.5 h-3.5 text-slate-400" />
                <span>Notes &amp; Internal Comments</span>
              </label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Audit notes, supplier, serial / lot number, shelf condition..."
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400 resize-y min-h-[50px]"
              />
            </div>

            {/* New Item Flag Toggle & Scan Timestamp */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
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

              {editingProduct?.lastScannedAt && (
                <div className="flex items-center gap-1.5 text-[11px] font-mono text-slate-400">
                  <Clock className="w-3.5 h-3.5 text-slate-500" />
                  <span>Last Scanned: {new Date(editingProduct.lastScannedAt).toLocaleTimeString()}</span>
                </div>
              )}
            </div>
          </div>

          {/* Delete Product Area (Under Product Notes) */}
          {editingProduct && onDeleteProduct && (
            <div className="bg-slate-950/60 border border-rose-500/20 rounded-2xl p-3.5 sm:p-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <span className="text-xs font-bold text-rose-400 block">
                  Delete Product from Inventory
                </span>
                <p className="text-[11px] text-slate-400">
                  Permanently remove this item and its count from the current catalog.
                </p>
              </div>

              {confirmDelete ? (
                <div className="flex items-center justify-end gap-2 bg-rose-950/90 border border-rose-500/40 px-3 py-1.5 rounded-xl animate-in fade-in shrink-0">
                  <span className="text-xs text-rose-200 font-bold mr-1">Confirm Delete?</span>
                  <button
                    type="button"
                    onClick={() => {
                      onDeleteProduct(editingProduct);
                      onClose();
                    }}
                    className="px-2.5 py-1 rounded-lg bg-rose-500 hover:bg-rose-600 text-white text-xs font-bold cursor-pointer transition-colors"
                  >
                    Yes, Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer transition-colors"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="py-2 px-3.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 border border-rose-500/30 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors shrink-0"
                  title="Delete product from inventory"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Delete Product</span>
                </button>
              )}
            </div>
          )}
        </form>

        {/* Modal Footer: Previous and Next buttons at the bottom row */}
        {((editingProduct && session.items.length > 1) || !editingProduct) && (
          <div className="p-3 sm:p-4 border-t border-slate-800 bg-slate-950 shrink-0 flex items-center justify-between gap-3">
            {editingProduct && session.items.length > 1 ? (
              <>
                {/* Previous Item Button */}
                <button
                  type="button"
                  onClick={() => buildAndSubmit({ keepOpen: true, navigateDirection: 'prev' })}
                  className="flex-1 py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-98 text-amber-400 hover:text-amber-300 border border-slate-700 hover:border-amber-500/40 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-md"
                  title="Save any edits and go to Previous item"
                >
                  <ChevronLeft className="w-4 h-4 stroke-[2.5]" />
                  <span>Previous Item</span>
                </button>

                {/* Next Item Button */}
                <button
                  type="button"
                  onClick={() => buildAndSubmit({ keepOpen: true, navigateDirection: 'next' })}
                  className="flex-1 py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-98 text-amber-400 hover:text-amber-300 border border-slate-700 hover:border-amber-500/40 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-md"
                  title="Save any edits and go to Next item"
                >
                  <span>Next Item</span>
                  <ChevronRight className="w-4 h-4 stroke-[2.5]" />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => buildAndSubmit({ keepOpen: true })}
                className="w-full py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-400 border border-amber-500/30 font-bold text-xs flex items-center justify-center gap-2 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Save &amp; Add Another</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modalContent, document.body);
  }

  return modalContent;
}
