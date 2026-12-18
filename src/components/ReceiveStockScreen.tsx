import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  PackageCheck,
  FilePlus2,
  Scan,
  Plus,
  Minus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Search,
  Truck,
  FileSpreadsheet,
  Calendar,
  Hash,
  DollarSign,
  ArrowRight,
  Calculator,
  Download,
  Clock,
  Check,
  X,
  Pencil,
  Layers,
  Sparkles,
  Link2,
  ChevronDown,
} from 'lucide-react';
import { ScannerKeyboardButton, useBluetoothKeyboard } from './BluetoothSoftKeyboard';
import {
  InventoryItem,
  InventorySession,
  ReceivingInvoice,
  ReceivingLineItem,
} from '../types/inventory';
import { AppTopBar } from './AppTopBar';
import { NumberPad, CountEntryMode } from './NumberPad';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner';
import { soundFx } from '../utils/audio';
import { toTitleCase } from '../utils/textUtils';
import { getCombinedVendors, saveCustomVendor } from '../utils/categories';
import {
  parseSpreadsheetFile,
  guessColumnMapping,
  ParsedCsvData,
  CsvColumnMapping,
  downloadCsvFile,
} from '../utils/csvParser';
import { getEffectiveBrandPrefix } from '../utils/branding';
import {
  getReceivingInvoicesSync,
  notifyReceivingInvoicesChanged,
  isCaseBarcodeMatch,
} from '../services/localProductDb';

const INVOICES_STORAGE_KEY = 'scancount_receiving_invoices_v1';

function loadReceivingInvoices(): ReceivingInvoice[] {
  return getReceivingInvoicesSync();
}

function saveReceivingInvoices(invoices: ReceivingInvoice[]): void {
  try {
    localStorage.setItem(INVOICES_STORAGE_KEY, JSON.stringify(invoices));
    notifyReceivingInvoicesChanged(invoices);
  } catch (err) {
    console.warn('Failed to save receiving invoices:', err);
    notifyReceivingInvoicesChanged(invoices);
  }
}

interface ReceiveStockScreenProps {
  session: InventorySession;
  companyLogo?: string | null;
  onBack: () => void;
  onCommitReceivedStock: (invoice: ReceivingInvoice) => void;
  onLinkBarcodeToCatalogItem?: (item: InventoryItem, newBarcode: string) => void;
  onUpdateProductUnitsPerCase?: (sku: string, unitsPerCase?: number) => void;
}

export function ReceiveStockScreen({
  session,
  companyLogo,
  onBack,
  onCommitReceivedStock,
  onLinkBarcodeToCatalogItem,
  onUpdateProductUnitsPerCase,
}: ReceiveStockScreenProps) {
  const { closeKeyboard } = useBluetoothKeyboard();
  const [view, setView] = useState<'hub' | 'receive' | 'enter_invoices'>('hub');
  const [invoices, setInvoices] = useState<ReceivingInvoice[]>(() => loadReceivingInvoices());

  // Active receiving invoice state (inside 'receive' view)
  const [activeReceipt, setActiveReceipt] = useState<ReceivingInvoice | null>(null);
  const [scanSearchInput, setScanSearchInput] = useState<string>('');
  const [lastScannedLineId, setLastScannedLineId] = useState<string | null>(null);
  const [receiveCaseScanBanner, setReceiveCaseScanBanner] = useState<string | null>(null);
  const [numpadLineItem, setNumpadLineItem] = useState<ReceivingLineItem | null>(null);
  const [confirmCompleteReceipt, setConfirmCompleteReceipt] = useState<boolean>(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  // Full-screen Counting-style Receiving Scanner view state
  const [isReceiveScannerOpen, setIsReceiveScannerOpen] = useState<boolean>(false);
  const [activeScannerLineId, setActiveScannerLineId] = useState<string | null>(null);
  const [scannerSearchInput, setScannerSearchInput] = useState<string>('');
  const [scannerHighlight, setScannerHighlight] = useState<{
    type: 'scanned' | 'saved';
    id: number;
  } | null>(null);
  const [scannerCasePackPrompt, setScannerCasePackPrompt] = useState<{
    lineId: string;
    lineSku: string;
    lineName: string;
    cases: number;
    mode: CountEntryMode;
  } | null>(null);
  const [scannerCasePackPromptInput, setScannerCasePackPromptInput] = useState<string>('');
  const scannerBarcodeInputRef = useRef<HTMLInputElement | null>(null);
  const scannerCasePackInputRef = useRef<HTMLInputElement | null>(null);

  const triggerScannerHighlight = (type: 'scanned' | 'saved') => {
    const hid = Date.now();
    setScannerHighlight({ type, id: hid });
    window.setTimeout(() => {
      setScannerHighlight((prev) => (prev?.id === hid ? null : prev));
    }, 1200);
  };

  // Ad-hoc setup state
  const [adHocVendor, setAdHocVendor] = useState<string>('');
  const [adHocRefNumber, setAdHocRefNumber] = useState<string>('');
  const [adHocError, setAdHocError] = useState<string | null>(null);
  const [receiveError, setReceiveError] = useState<string | null>(null);
  const [isCustomAdHocVendor, setIsCustomAdHocVendor] = useState<boolean>(false);
  const [isCustomInvoiceVendor, setIsCustomInvoiceVendor] = useState<boolean>(false);
  const [isCustomActiveVendor, setIsCustomActiveVendor] = useState<boolean>(false);

  const customAdHocVendorRef = useRef<HTMLInputElement | null>(null);
  const customInvoiceVendorRef = useRef<HTMLInputElement | null>(null);
  const customActiveVendorRef = useRef<HTMLInputElement | null>(null);

  // Quick-add unplanned item modal inside Receive view
  const [showAddUnplannedModal, setShowAddUnplannedModal] = useState<boolean>(false);
  const [unplannedModalMode, setUnplannedModalMode] = useState<'create' | 'link'>('create');
  const [unplannedLinkSearch, setUnplannedLinkSearch] = useState<string>('');
  const [unplannedSku, setUnplannedSku] = useState<string>('');
  const [unplannedName, setUnplannedName] = useState<string>('');
  const [unplannedVendor, setUnplannedVendor] = useState<string>('');
  const [unplannedVendorSku, setUnplannedVendorSku] = useState<string>('');
  const [unplannedCost, setUnplannedCost] = useState<string>('');
  const [unplannedUnitsPerCase, setUnplannedUnitsPerCase] = useState<string>('');
  const [unplannedCases, setUnplannedCases] = useState<string>('');
  const [unplannedQty, setUnplannedQty] = useState<string>('1');

  // 'enter_invoices' view state
  const [editingInvoiceId, setEditingInvoiceId] = useState<string | null>(null);
  const [entryTab, setEntryTab] = useState<'manual' | 'import'>('manual');
  const [invoiceNumber, setInvoiceNumber] = useState<string>('');
  const [invoiceVendor, setInvoiceVendor] = useState<string>('');
  const [invoiceDate, setInvoiceDate] = useState<string>(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [invoiceNotes, setInvoiceNotes] = useState<string>('');
  const [invoiceLines, setInvoiceLines] = useState<ReceivingLineItem[]>([]);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);
  const [invoiceSuccessBanner, setInvoiceSuccessBanner] = useState<string | null>(null);

  // Manual line item adder inside 'enter_invoices'
  const [lineSearchQuery, setLineSearchQuery] = useState<string>('');
  const [newLineSku, setNewLineSku] = useState<string>('');
  const [newLineName, setNewLineName] = useState<string>('');
  const [newLineVendorSku, setNewLineVendorSku] = useState<string>('');
  const [newLineUnitsPerCase, setNewLineUnitsPerCase] = useState<string>('');
  const [newLineCases, setNewLineCases] = useState<string>('');
  const [newLineExpectedQty, setNewLineExpectedQty] = useState<string>('1');
  const [newLineCost, setNewLineCost] = useState<string>('');
  const [casePackPrompt, setCasePackPrompt] = useState<{
    cases: number;
    autoAddLine: boolean;
  } | null>(null);
  const [casePackPromptInput, setCasePackPromptInput] = useState<string>('');
  const casePackInputRef = useRef<HTMLInputElement | null>(null);

  // CSV / Excel import state inside 'enter_invoices'
  const [parsedImportData, setParsedImportData] = useState<ParsedCsvData | null>(null);
  const [importMapping, setImportMapping] = useState<CsvColumnMapping | null>(null);
  const [isImportingFile, setIsImportingFile] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Persist invoices whenever updated
  useEffect(() => {
    saveReceivingInvoices(invoices);
  }, [invoices]);

  // Keep activeReceipt synced into invoices array if it is a saved pending invoice
  const updateActiveReceipt = (updated: ReceivingInvoice) => {
    setActiveReceipt(updated);
    setInvoices((prev) => {
      const exists = prev.some((inv) => inv.id === updated.id);
      if (exists) {
        return prev.map((inv) => (inv.id === updated.id ? updated : inv));
      }
      return [updated, ...prev];
    });
  };

  // Extract combined vendors from catalog, saved custom vendors, & invoices
  const existingVendors = useMemo(() => {
    const baseVendors = getCombinedVendors(session.items);
    const map = new Map<string, string>();
    baseVendors.forEach((v) => {
      if (v.trim()) map.set(v.trim().toLowerCase(), v.trim());
    });
    invoices.forEach((inv) => {
      if (inv.vendorName && inv.vendorName.trim()) {
        const clean = inv.vendorName.trim();
        if (!map.has(clean.toLowerCase())) {
          map.set(clean.toLowerCase(), clean);
        }
      }
    });
    [adHocVendor, invoiceVendor, activeReceipt?.vendorName || ''].forEach((v) => {
      const clean = v.trim();
      if (clean && !map.has(clean.toLowerCase())) {
        map.set(clean.toLowerCase(), clean);
      }
    });
    return Array.from(map.values()).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' })
    );
  }, [session.items, invoices, adHocVendor, invoiceVendor, activeReceipt?.vendorName]);

  const pendingInvoices = useMemo(
    () => invoices.filter((inv) => inv.status === 'pending'),
    [invoices]
  );

  const completedInvoices = useMemo(
    () => invoices.filter((inv) => inv.status === 'completed'),
    [invoices]
  );

  // Sort receiving line items alphabetically by product name (A -> Z)
  const sortedActiveReceiptItems = useMemo(() => {
    if (!activeReceipt) return [];
    return [...activeReceipt.items].sort((a, b) => {
      const nameCmp = (a.name || '').localeCompare(b.name || '', undefined, {
        numeric: true,
        sensitivity: 'base',
      });
      if (nameCmp !== 0) return nameCmp;
      return (a.sku || '').localeCompare(b.sku || '', undefined, {
        numeric: true,
        sensitivity: 'base',
      });
    });
  }, [activeReceipt]);

  const pendingActiveReceiptItems = useMemo(
    () => sortedActiveReceiptItems.filter((line) => !line.isDone),
    [sortedActiveReceiptItems]
  );

  const doneActiveReceiptItems = useMemo(
    () => sortedActiveReceiptItems.filter((line) => Boolean(line.isDone)),
    [sortedActiveReceiptItems]
  );

  // Items completed or with received quantity for the Review & Receive screen
  const completedReviewItems = useMemo(
    () => sortedActiveReceiptItems.filter((line) => Boolean(line.isDone) || line.receivedQty > 0),
    [sortedActiveReceiptItems]
  );

  const uncompletedReviewItems = useMemo(
    () => sortedActiveReceiptItems.filter((line) => !line.isDone && line.receivedQty <= 0),
    [sortedActiveReceiptItems]
  );

  const sortedInvoiceLines = useMemo(() => {
    return [...invoiceLines].sort((a, b) => {
      const nameCmp = (a.name || '').localeCompare(b.name || '', undefined, {
        numeric: true,
        sensitivity: 'base',
      });
      if (nameCmp !== 0) return nameCmp;
      return (a.sku || '').localeCompare(b.sku || '', undefined, {
        numeric: true,
        sensitivity: 'base',
      });
    });
  }, [invoiceLines]);

  // Lookup helper in catalog (matches by Barcode/SKU, Case Barcode, Vendor SKU, or Alternate Barcodes)
  const findCatalogItem = (codeOrQuery: string): InventoryItem | undefined => {
    const clean = codeOrQuery.trim().toLowerCase();
    if (!clean) return undefined;
    const cleanZero = clean.replace(/^0+/, '');
    return session.items.find((item) => {
      const skuLower = item.sku.trim().toLowerCase();
      const caseBarcodeLower = (item.caseBarcode || '').trim().toLowerCase();
      const vendorSkuLower = (item.vendorSku || '').trim().toLowerCase();
      if (
        skuLower === clean ||
        (caseBarcodeLower && caseBarcodeLower === clean) ||
        (vendorSkuLower && vendorSkuLower === clean)
      ) {
        return true;
      }
      if (cleanZero && skuLower.replace(/^0+/, '') === cleanZero) return true;
      if (cleanZero && caseBarcodeLower && caseBarcodeLower.replace(/^0+/, '') === cleanZero) {
        return true;
      }
      if (cleanZero && vendorSkuLower && vendorSkuLower.replace(/^0+/, '') === cleanZero) {
        return true;
      }
      if (
        item.alternateBarcodes &&
        item.alternateBarcodes.some((alt) => {
          const altLower = alt.trim().toLowerCase();
          return (
            altLower === clean ||
            (cleanZero.length > 0 && altLower.replace(/^0+/, '') === cleanZero)
          );
        })
      ) {
        return true;
      }
      return false;
    });
  };

  // Match catalog item using either primary Barcode/SKU, Case Barcode, or Vendor SKU
  const findCatalogItemBySkuOrVendorSku = (
    rawSku: string,
    rawVendorSku?: string
  ): InventoryItem | undefined => {
    if (rawSku && rawSku.trim()) {
      const bySku = findCatalogItem(rawSku);
      if (bySku) return bySku;
    }
    if (rawVendorSku && rawVendorSku.trim()) {
      const byVendorSku = findCatalogItem(rawVendorSku);
      if (byVendorSku) return byVendorSku;
    }
    return undefined;
  };

  // Match catalog item strictly by Vendor SKU only (used when importing an invoice to receive)
  const findCatalogItemByVendorSkuOnly = (rawVendorSku?: string): InventoryItem | undefined => {
    const clean = (rawVendorSku || '').trim().toLowerCase();
    if (!clean) return undefined;
    const cleanZero = clean.replace(/^0+/, '');
    return session.items.find((item) => {
      const vendorSkuLower = (item.vendorSku || '').trim().toLowerCase();
      if (!vendorSkuLower) return false;
      if (vendorSkuLower === clean) return true;
      if (cleanZero && vendorSkuLower.replace(/^0+/, '') === cleanZero) return true;
      return false;
    });
  };

  // Find index of an existing invoice line strictly by Vendor SKU
  const findMatchingInvoiceLineIndexByVendorSkuOnly = (
    lines: ReceivingLineItem[],
    vendorSku?: string
  ): number => {
    const clean = (vendorSku || '').trim().toLowerCase();
    if (!clean) return -1;
    const cleanZero = clean.replace(/^0+/, '');
    return lines.findIndex((line) => {
      const lineVSku = (line.vendorSku || '').trim().toLowerCase();
      if (!lineVSku) return false;
      if (lineVSku === clean) return true;
      if (cleanZero && lineVSku.replace(/^0+/, '') === cleanZero) return true;
      return false;
    });
  };

  // Check if a SKU string is an auto-generated placeholder like ITEM-1 or SKU-123456
  const isGeneratedPlaceholderSku = (s?: string): boolean => {
    if (!s) return true;
    return /^(item|sku|mb-item)-\d+$/i.test(s.trim());
  };

  // Find index of an existing line item on a receiving invoice by SKU, Case Barcode, Vendor SKU, Alternate Barcodes, or Name
  const findMatchingInvoiceLineIndex = (
    lines: ReceivingLineItem[],
    candidate: {
      sku?: string;
      rawSku?: string;
      caseBarcode?: string;
      vendorSku?: string;
      name?: string;
      alternateBarcodes?: string[];
    }
  ): number => {
    const candCodes = new Set<string>();
    const candZeroCodes = new Set<string>();

    const addCode = (val?: string, checkPlaceholder = false) => {
      if (!val) return;
      const clean = val.trim().toLowerCase();
      if (!clean) return;
      if (checkPlaceholder && isGeneratedPlaceholderSku(clean)) return;
      candCodes.add(clean);
      const z = clean.replace(/^0+/, '');
      if (z.length > 0) candZeroCodes.add(z);
    };

    addCode(candidate.sku, true);
    addCode(candidate.rawSku, true);
    addCode(candidate.caseBarcode, false);
    addCode(candidate.vendorSku, false);
    if (candidate.alternateBarcodes) {
      candidate.alternateBarcodes.forEach((alt) => addCode(alt, false));
    }

    const catalogMatch = findCatalogItemBySkuOrVendorSku(
      candidate.rawSku || candidate.sku || '',
      candidate.vendorSku
    );
    if (catalogMatch) {
      addCode(catalogMatch.sku, true);
      addCode(catalogMatch.caseBarcode, false);
      addCode(catalogMatch.vendorSku, false);
      if (catalogMatch.alternateBarcodes) {
        catalogMatch.alternateBarcodes.forEach((alt) => addCode(alt, false));
      }
    }

    const candNameLower = (candidate.name || catalogMatch?.name || '').trim().toLowerCase();

    return lines.findIndex((line) => {
      const lineSku = line.sku.trim().toLowerCase();
      const lineSkuZero = lineSku.replace(/^0+/, '');
      const lineCase = (line.caseBarcode || '').trim().toLowerCase();
      const lineCaseZero = lineCase.replace(/^0+/, '');
      const lineVSku = (line.vendorSku || '').trim().toLowerCase();
      const lineVSkuZero = lineVSku.replace(/^0+/, '');

      if (!isGeneratedPlaceholderSku(lineSku)) {
        if (candCodes.has(lineSku) || (lineSkuZero && candZeroCodes.has(lineSkuZero))) {
          return true;
        }
      }
      if (lineCase) {
        if (candCodes.has(lineCase) || (lineCaseZero && candZeroCodes.has(lineCaseZero))) {
          return true;
        }
      }
      if (lineVSku) {
        if (candCodes.has(lineVSku) || (lineVSkuZero && candZeroCodes.has(lineVSkuZero))) {
          return true;
        }
      }
      if (line.alternateBarcodes && line.alternateBarcodes.length > 0) {
        const hitAlt = line.alternateBarcodes.some((alt) => {
          const a = alt.trim().toLowerCase();
          if (!a) return false;
          const az = a.replace(/^0+/, '');
          return candCodes.has(a) || (az.length > 0 && candZeroCodes.has(az));
        });
        if (hitAlt) return true;
      }

      // Also check if existing line maps to the same catalog item
      const lineCatalog = findCatalogItemBySkuOrVendorSku(line.sku, line.vendorSku);
      if (lineCatalog && catalogMatch && lineCatalog.id === catalogMatch.id) {
        return true;
      }

      // Fallback name match when SKU is a placeholder or identical
      const lineNameLower = (line.name || '').trim().toLowerCase();
      if (
        candNameLower &&
        lineNameLower &&
        candNameLower === lineNameLower &&
        (candCodes.size === 0 || isGeneratedPlaceholderSku(lineSku) || lineSku === (candidate.sku || '').trim().toLowerCase())
      ) {
        return true;
      }

      return false;
    });
  };

  // Handle barcode scan inside active Receive session
  const handleReceiveBarcodeScan = (rawCode: string) => {
    const clean = rawCode.trim();
    if (!clean || !activeReceipt) return;

    const catalogMatch = findCatalogItem(clean);

    // 1. Check if item is already on the active receipt (by direct SKU, Case Barcode, vendorSKU, alternateBarcodes, or matched catalog SKU)
    const existingLineIdx = findMatchingInvoiceLineIndex(activeReceipt.items, {
      sku: catalogMatch?.sku || clean,
      rawSku: clean,
      caseBarcode: catalogMatch?.caseBarcode,
      vendorSku: catalogMatch?.vendorSku,
      name: catalogMatch?.name,
      alternateBarcodes: catalogMatch?.alternateBarcodes,
    });

    if (existingLineIdx >= 0) {
      const targetLine = activeReceipt.items[existingLineIdx];
      const isCaseScan =
        isCaseBarcodeMatch(clean, targetLine) || isCaseBarcodeMatch(clean, catalogMatch);
      const effectiveUnitsPerCase =
        targetLine.unitsPerCase && targetLine.unitsPerCase > 0
          ? targetLine.unitsPerCase
          : catalogMatch?.unitsPerCase && catalogMatch.unitsPerCase > 0
          ? catalogMatch.unitsPerCase
          : 1;
      const addQty = isCaseScan ? Math.max(1, effectiveUnitsPerCase) : 1;

      if (isCaseScan) {
        soundFx.playCountConfirmed();
        const msg = `Case Barcode Scanned: Added +1 Case (+${addQty} unit${
          addQty === 1 ? '' : 's'
        }) to "${toTitleCase(targetLine.name)}"`;
        setReceiveCaseScanBanner(msg);
        window.setTimeout(() => {
          setReceiveCaseScanBanner((prev) => (prev === msg ? null : prev));
        }, 3500);
      } else {
        soundFx.playScanSuccess();
      }

      const updatedItems = activeReceipt.items.map((line, idx) =>
        idx === existingLineIdx
          ? {
              ...line,
              caseBarcode: line.caseBarcode || catalogMatch?.caseBarcode,
              unitsPerCase: line.unitsPerCase ?? catalogMatch?.unitsPerCase,
              receivedQty: line.receivedQty + addQty,
            }
          : line
      );
      updateActiveReceipt({
        ...activeReceipt,
        items: updatedItems,
      });
      setLastScannedLineId(targetLine.id);
      setScanSearchInput('');
      return;
    }

    // 2. Check if item exists in the product catalog
    if (catalogMatch) {
      const isCaseScan = isCaseBarcodeMatch(clean, catalogMatch);
      const effectiveUnitsPerCase =
        catalogMatch.unitsPerCase && catalogMatch.unitsPerCase > 0 ? catalogMatch.unitsPerCase : 1;
      const addQty = isCaseScan ? Math.max(1, effectiveUnitsPerCase) : 1;

      if (isCaseScan) {
        soundFx.playCountConfirmed();
        const msg = `Case Barcode Scanned: Added +1 Case (+${addQty} unit${
          addQty === 1 ? '' : 's'
        }) for "${toTitleCase(catalogMatch.name)}"`;
        setReceiveCaseScanBanner(msg);
        window.setTimeout(() => {
          setReceiveCaseScanBanner((prev) => (prev === msg ? null : prev));
        }, 3500);
      } else {
        soundFx.playScanSuccess();
      }

      const newLine: ReceivingLineItem = {
        id: `rcv_line_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        sku: catalogMatch.sku,
        caseBarcode: catalogMatch.caseBarcode,
        alternateBarcodes: catalogMatch.alternateBarcodes,
        vendor: catalogMatch.vendor || activeReceipt.vendorName || undefined,
        vendorSku: catalogMatch.vendorSku,
        name: catalogMatch.name,
        category: catalogMatch.category,
        location: catalogMatch.location,
        expectedInvoiceQty: 0,
        receivedQty: addQty,
        cost: catalogMatch.cost,
        unit: catalogMatch.unit || 'ea',
        unitsPerCase: catalogMatch.unitsPerCase,
      };
      updateActiveReceipt({
        ...activeReceipt,
        items: [newLine, ...activeReceipt.items],
      });
      setLastScannedLineId(newLine.id);
      setScanSearchInput('');
      return;
    }

    // 3. Unknown barcode -> open quick add modal prefilled with scanned barcode
    soundFx.playNotFound();
    setUnplannedModalMode('create');
    setUnplannedLinkSearch('');
    setUnplannedSku(clean);
    setUnplannedName('');
    setUnplannedVendor(activeReceipt.vendorName || '');
    setUnplannedVendorSku('');
    setUnplannedCost('');
    setUnplannedUnitsPerCase('');
    setUnplannedCases('');
    setUnplannedQty('1');
    setShowAddUnplannedModal(true);
    setScanSearchInput('');
  };

  // Handle barcode scan or selection inside the Counting-style Receiving Scanner view
  const handleReceiveScannerBarcode = (rawCode: string) => {
    const clean = rawCode.trim();
    if (!clean || !activeReceipt) return;

    const catalogMatch = findCatalogItem(clean);

    // 1. Check if item is already on the active receipt
    const existingLineIdx = findMatchingInvoiceLineIndex(activeReceipt.items, {
      sku: catalogMatch?.sku || clean,
      rawSku: clean,
      caseBarcode: catalogMatch?.caseBarcode,
      vendorSku: catalogMatch?.vendorSku,
      name: catalogMatch?.name,
      alternateBarcodes: catalogMatch?.alternateBarcodes,
    });

    if (existingLineIdx >= 0) {
      const targetLine = activeReceipt.items[existingLineIdx];
      const isCaseScan =
        isCaseBarcodeMatch(clean, targetLine) || isCaseBarcodeMatch(clean, catalogMatch);
      const effectiveUnitsPerCase =
        targetLine.unitsPerCase && targetLine.unitsPerCase > 0
          ? targetLine.unitsPerCase
          : catalogMatch?.unitsPerCase && catalogMatch.unitsPerCase > 0
          ? catalogMatch.unitsPerCase
          : undefined;

      setActiveScannerLineId(targetLine.id);
      setLastScannedLineId(targetLine.id);
      setScannerSearchInput('');
      scannerBarcodeInputRef.current?.blur();

      if (isCaseScan) {
        if (effectiveUnitsPerCase && effectiveUnitsPerCase > 0) {
          soundFx.playCountConfirmed();
          const addQty = effectiveUnitsPerCase;
          const msg = `Case Barcode Scanned: Added +1 Case (+${addQty} unit${
            addQty === 1 ? '' : 's'
          }) to "${toTitleCase(targetLine.name)}"`;
          setReceiveCaseScanBanner(msg);
          window.setTimeout(() => {
            setReceiveCaseScanBanner((prev) => (prev === msg ? null : prev));
          }, 3500);

          const updatedItems = activeReceipt.items.map((line, idx) =>
            idx === existingLineIdx
              ? {
                  ...line,
                  caseBarcode: line.caseBarcode || catalogMatch?.caseBarcode,
                  unitsPerCase: line.unitsPerCase ?? catalogMatch?.unitsPerCase,
                  receivedQty: line.receivedQty + addQty,
                }
              : line
          );
          updateActiveReceipt({
            ...activeReceipt,
            items: updatedItems,
          });
          triggerScannerHighlight('saved');
        } else {
          // Case barcode scanned on a product without Units/Case set -> prompt for Units per Case
          soundFx.playKeyClick();
          setScannerCasePackPromptInput('');
          setScannerCasePackPrompt({
            lineId: targetLine.id,
            lineSku: targetLine.sku,
            lineName: targetLine.name,
            cases: 1,
            mode: 'add',
          });
          window.setTimeout(() => {
            scannerCasePackInputRef.current?.focus({ preventScroll: true });
          }, 40);
        }
      } else {
        soundFx.playScanSuccess();
        triggerScannerHighlight('scanned');
      }
      return;
    }

    // 2. Check if item exists in the product catalog
    if (catalogMatch) {
      const isCaseScan = isCaseBarcodeMatch(clean, catalogMatch);
      const hasCasePack = Boolean(catalogMatch.unitsPerCase && catalogMatch.unitsPerCase > 0);
      const addQty = isCaseScan && hasCasePack ? catalogMatch.unitsPerCase! : 0;

      const newLine: ReceivingLineItem = {
        id: `rcv_line_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        sku: catalogMatch.sku,
        caseBarcode: catalogMatch.caseBarcode,
        alternateBarcodes: catalogMatch.alternateBarcodes,
        vendor: catalogMatch.vendor || activeReceipt.vendorName || undefined,
        vendorSku: catalogMatch.vendorSku,
        name: catalogMatch.name,
        category: catalogMatch.category,
        location: catalogMatch.location,
        expectedInvoiceQty: 0,
        receivedQty: addQty,
        cost: catalogMatch.cost,
        unit: catalogMatch.unit || 'ea',
        unitsPerCase: catalogMatch.unitsPerCase,
      };

      updateActiveReceipt({
        ...activeReceipt,
        items: [newLine, ...activeReceipt.items],
      });
      setActiveScannerLineId(newLine.id);
      setLastScannedLineId(newLine.id);
      setScannerSearchInput('');
      scannerBarcodeInputRef.current?.blur();

      if (isCaseScan) {
        if (hasCasePack) {
          soundFx.playCountConfirmed();
          const msg = `Case Barcode Scanned: Added +1 Case (+${addQty} unit${
            addQty === 1 ? '' : 's'
          }) for "${toTitleCase(catalogMatch.name)}"`;
          setReceiveCaseScanBanner(msg);
          window.setTimeout(() => {
            setReceiveCaseScanBanner((prev) => (prev === msg ? null : prev));
          }, 3500);
          triggerScannerHighlight('saved');
        } else {
          soundFx.playKeyClick();
          setScannerCasePackPromptInput('');
          setScannerCasePackPrompt({
            lineId: newLine.id,
            lineSku: newLine.sku,
            lineName: newLine.name,
            cases: 1,
            mode: 'add',
          });
          window.setTimeout(() => {
            scannerCasePackInputRef.current?.focus({ preventScroll: true });
          }, 40);
        }
      } else {
        soundFx.playScanSuccess();
        triggerScannerHighlight('scanned');
      }
      return;
    }

    // 3. Unknown barcode -> open quick add / link modal prefilled with scanned barcode
    soundFx.playNotFound();
    setUnplannedModalMode('create');
    setUnplannedLinkSearch('');
    setUnplannedSku(clean);
    setUnplannedName('');
    setUnplannedVendor(activeReceipt.vendorName || '');
    setUnplannedVendorSku('');
    setUnplannedCost('');
    setUnplannedUnitsPerCase('');
    setUnplannedCases('');
    setUnplannedQty('1');
    setShowAddUnplannedModal(true);
    setScannerSearchInput('');
  };

  const handleConfirmScannerCasePackPrompt = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!scannerCasePackPrompt || !activeReceipt) return;
    const parsedUpc = parseInt(scannerCasePackPromptInput.trim(), 10);
    if (isNaN(parsedUpc) || parsedUpc <= 0) {
      soundFx.playNotFound();
      return;
    }

    const casesCount = Math.max(1, scannerCasePackPrompt.cases);
    const caseUnits = Math.round(casesCount * parsedUpc);
    const targetLine = activeReceipt.items.find((l) => l.id === scannerCasePackPrompt.lineId);
    const newReceivedQty =
      scannerCasePackPrompt.mode === 'add'
        ? (targetLine?.receivedQty || 0) + caseUnits
        : caseUnits;

    const updatedItems = activeReceipt.items.map((line) =>
      line.id === scannerCasePackPrompt.lineId
        ? { ...line, unitsPerCase: parsedUpc, receivedQty: Math.max(0, newReceivedQty) }
        : line
    );
    updateActiveReceipt({
      ...activeReceipt,
      items: updatedItems,
    });

    if (onUpdateProductUnitsPerCase && scannerCasePackPrompt.lineSku) {
      onUpdateProductUnitsPerCase(scannerCasePackPrompt.lineSku, parsedUpc);
    }

    soundFx.playCountConfirmed();
    triggerScannerHighlight('saved');
    setScannerCasePackPrompt(null);
    setScannerCasePackPromptInput('');
  };

  // Active item inside the Counting-style Receiving Scanner view
  const activeScannerLine = useMemo(() => {
    if (!activeReceipt || activeReceipt.items.length === 0) return null;
    if (activeScannerLineId) {
      const found = activeReceipt.items.find((l) => l.id === activeScannerLineId);
      if (found) return found;
    }
    if (lastScannedLineId) {
      const found = activeReceipt.items.find((l) => l.id === lastScannedLineId);
      if (found) return found;
    }
    return sortedActiveReceiptItems[0] || activeReceipt.items[0] || null;
  }, [activeReceipt, activeScannerLineId, lastScannedLineId, sortedActiveReceiptItems]);

  const activeScannerCatalogItem = useMemo(() => {
    if (!activeScannerLine) return undefined;
    return findCatalogItem(activeScannerLine.sku);
  }, [activeScannerLine, session.items]);

  const activeScannerUnitsPerCase = useMemo(() => {
    if (!activeScannerLine) return undefined;
    if (activeScannerLine.unitsPerCase && activeScannerLine.unitsPerCase > 0) {
      return activeScannerLine.unitsPerCase;
    }
    if (activeScannerCatalogItem?.unitsPerCase && activeScannerCatalogItem.unitsPerCase > 0) {
      return activeScannerCatalogItem.unitsPerCase;
    }
    return undefined;
  }, [activeScannerLine, activeScannerCatalogItem]);

  // Live search suggestions inside Receiving Scanner view (matches invoice lines first, then catalog)
  const receiveScannerSuggestions = useMemo(() => {
    const q = scannerSearchInput.trim().toLowerCase();
    if (!q || !activeReceipt) return [];

    const results: Array<{
      id: string;
      sku: string;
      vendorSku?: string;
      caseBarcode?: string;
      name: string;
      receivedQty: number;
      expectedInvoiceQty: number;
      isOnInvoice: boolean;
      lineId?: string;
    }> = [];
    const seenSkus = new Set<string>();

    for (const line of sortedActiveReceiptItems) {
      const matches =
        line.sku.toLowerCase().includes(q) ||
        (line.caseBarcode && line.caseBarcode.toLowerCase().includes(q)) ||
        line.name.toLowerCase().includes(q) ||
        (line.vendorSku && line.vendorSku.toLowerCase().includes(q)) ||
        (line.alternateBarcodes && line.alternateBarcodes.some((b) => b.toLowerCase().includes(q)));
      if (matches) {
        seenSkus.add(line.sku.trim().toLowerCase());
        results.push({
          id: `line_${line.id}`,
          sku: line.sku,
          vendorSku: line.vendorSku,
          caseBarcode: line.caseBarcode,
          name: line.name,
          receivedQty: line.receivedQty,
          expectedInvoiceQty: line.expectedInvoiceQty,
          isOnInvoice: true,
          lineId: line.id,
        });
        if (results.length >= 8) return results;
      }
    }

    for (const item of session.items) {
      const skuKey = item.sku.trim().toLowerCase();
      if (seenSkus.has(skuKey)) continue;
      const matches =
        item.sku.toLowerCase().includes(q) ||
        (item.caseBarcode && item.caseBarcode.toLowerCase().includes(q)) ||
        item.name.toLowerCase().includes(q) ||
        (item.vendorSku && item.vendorSku.toLowerCase().includes(q)) ||
        (item.alternateBarcodes && item.alternateBarcodes.some((b) => b.toLowerCase().includes(q)));
      if (matches) {
        seenSkus.add(skuKey);
        results.push({
          id: `cat_${item.id}`,
          sku: item.sku,
          vendorSku: item.vendorSku,
          caseBarcode: item.caseBarcode,
          name: item.name,
          receivedQty: 0,
          expectedInvoiceQty: 0,
          isOnInvoice: false,
        });
        if (results.length >= 8) break;
      }
    }

    return results;
  }, [scannerSearchInput, activeReceipt, sortedActiveReceiptItems, session.items]);

  // Hardware scanner listener
  useBarcodeScanner({
    enabled:
      !numpadLineItem &&
      !showAddUnplannedModal &&
      !casePackPrompt &&
      !scannerCasePackPrompt &&
      ((view === 'receive' && !!activeReceipt) || view === 'enter_invoices'),
    onScan: (code) => {
      if (view === 'receive' && activeReceipt) {
        if (isReceiveScannerOpen) {
          handleReceiveScannerBarcode(code);
        } else {
          handleReceiveBarcodeScan(code);
        }
      } else if (view === 'enter_invoices') {
        const clean = code.trim();
        if (!clean) return;
        const match = findCatalogItem(clean);
        soundFx.playScanSuccess();
        if (match) {
          const isCase = isCaseBarcodeMatch(clean, match);
          const hasCasePack = match.unitsPerCase !== undefined && match.unitsPerCase > 0;
          setNewLineSku(match.sku);
          setNewLineName(match.name);
          setNewLineVendorSku(match.vendorSku || '');
          setNewLineCost(match.cost !== undefined ? String(match.cost) : '');
          setNewLineUnitsPerCase(hasCasePack ? String(match.unitsPerCase) : '');
          if (hasCasePack && match.unitsPerCase && match.unitsPerCase > 1) {
            const existingCases = parseInt(newLineCases, 10);
            const effectiveCases = !isNaN(existingCases) && existingCases > 0 ? existingCases : 1;
            setNewLineCases(String(effectiveCases));
            setNewLineExpectedQty(String(effectiveCases * match.unitsPerCase));
          } else if (isCase) {
            setNewLineCases('1');
            if (hasCasePack) {
              setNewLineExpectedQty(String(match.unitsPerCase));
            } else {
              setCasePackPromptInput('');
              setCasePackPrompt({ cases: 1, autoAddLine: false });
              setTimeout(() => {
                casePackInputRef.current?.focus({ preventScroll: true });
              }, 40);
            }
          }
          if (match.vendor && !invoiceVendor) {
            setInvoiceVendor(match.vendor);
          }
        } else {
          setNewLineSku(clean);
          setNewLineUnitsPerCase('');
        }
      }
    },
  });

  // Search suggestions in Receive view
  const receiveSearchMatches = useMemo(() => {
    const q = scanSearchInput.trim().toLowerCase();
    if (!q) return [];
    return session.items
      .filter(
        (item) =>
          item.sku.toLowerCase().includes(q) ||
          (item.caseBarcode && item.caseBarcode.toLowerCase().includes(q)) ||
          item.name.toLowerCase().includes(q) ||
          (item.vendorSku && item.vendorSku.toLowerCase().includes(q)) ||
          (item.alternateBarcodes &&
            item.alternateBarcodes.some((b) => b.toLowerCase().includes(q))) ||
          (item.vendor && item.vendor.toLowerCase().includes(q))
      )
      .slice(0, 6);
  }, [scanSearchInput, session.items]);

  // Search suggestions in Enter Invoices view
  const invoiceCatalogMatches = useMemo(() => {
    const q = lineSearchQuery.trim().toLowerCase();
    if (!q) return [];
    return session.items
      .filter(
        (item) =>
          item.sku.toLowerCase().includes(q) ||
          (item.caseBarcode && item.caseBarcode.toLowerCase().includes(q)) ||
          item.name.toLowerCase().includes(q) ||
          (item.vendorSku && item.vendorSku.toLowerCase().includes(q)) ||
          (item.alternateBarcodes &&
            item.alternateBarcodes.some((b) => b.toLowerCase().includes(q))) ||
          (item.vendor && item.vendor.toLowerCase().includes(q))
      )
      .slice(0, 6);
  }, [lineSearchQuery, session.items]);

  const unplannedLinkCandidates = useMemo(() => {
    if (!showAddUnplannedModal || unplannedModalMode !== 'link') return [];
    const q = unplannedLinkSearch.trim().toLowerCase();
    if (!q) return session.items.slice(0, 25);
    return session.items
      .filter(
        (item) =>
          item.name.toLowerCase().includes(q) ||
          item.sku.toLowerCase().includes(q) ||
          (item.caseBarcode && item.caseBarcode.toLowerCase().includes(q)) ||
          (item.vendorSku && item.vendorSku.toLowerCase().includes(q)) ||
          (item.vendor && item.vendor.toLowerCase().includes(q)) ||
          (item.alternateBarcodes &&
            item.alternateBarcodes.some((b) => b.toLowerCase().includes(q)))
      )
      .slice(0, 30);
  }, [showAddUnplannedModal, unplannedModalMode, unplannedLinkSearch, session.items]);

  // Update a line item's receivedQty manually in Receive view
  const handleSetLineReceivedQty = (lineId: string, newQty: number) => {
    if (!activeReceipt) return;
    const safeQty = Math.max(0, isNaN(newQty) ? 0 : newQty);
    const updatedItems = activeReceipt.items.map((line) =>
      line.id === lineId ? { ...line, receivedQty: safeQty } : line
    );
    updateActiveReceipt({
      ...activeReceipt,
      items: updatedItems,
    });
    setLastScannedLineId(lineId);
  };

  // Update a line item's unitsPerCase in Receive view and automatically persist to catalog product
  const handleSetLineUnitsPerCase = (lineId: string, lineSku: string, rawVal: string) => {
    if (!activeReceipt) return;
    const parsed = rawVal.trim() !== '' ? parseInt(rawVal, 10) : NaN;
    const validUnitsPerCase = !isNaN(parsed) && parsed > 0 ? parsed : undefined;
    const updatedItems = activeReceipt.items.map((line) =>
      line.id === lineId ? { ...line, unitsPerCase: validUnitsPerCase } : line
    );
    updateActiveReceipt({
      ...activeReceipt,
      items: updatedItems,
    });
    if (onUpdateProductUnitsPerCase) {
      onUpdateProductUnitsPerCase(lineSku, validUnitsPerCase);
    }
  };

  // Toggle a line item's Done status in Receive view
  const handleToggleLineDone = (lineId: string) => {
    if (!activeReceipt) return;
    soundFx.playKeyClick();
    const updatedItems = activeReceipt.items.map((line) =>
      line.id === lineId ? { ...line, isDone: !line.isDone } : line
    );
    updateActiveReceipt({
      ...activeReceipt,
      items: updatedItems,
    });
  };

  // Start Ad-Hoc Receipt (without an invoice)
  const handleStartAdHocReceipt = () => {
    setAdHocError(null);
    const cleanVendor = adHocVendor.trim();
    if (!cleanVendor) {
      soundFx.playNotFound();
      setAdHocError('Please select or enter a Vendor / Supplier before starting a stock receipt.');
      return;
    }

    saveCustomVendor(cleanVendor);
    soundFx.playKeyClick();
    const now = new Date();
    const vendorSlug =
      cleanVendor.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'Vendor';
    const refNum =
      adHocRefNumber.trim() ||
      `RCV-${vendorSlug}-${now.getFullYear()}${String(now.getMonth() + 1).padStart(
        2,
        '0'
      )}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(
        2,
        '0'
      )}${String(now.getMinutes()).padStart(2, '0')}`;

    const newReceipt: ReceivingInvoice = {
      id: `inv_adhoc_${Date.now()}`,
      invoiceNumber: refNum,
      vendorName: cleanVendor,
      date: now.toISOString().slice(0, 10),
      createdAt: now.toISOString(),
      status: 'pending',
      isAdHoc: true,
      items: [],
    };

    setInvoices((prev) => [newReceipt, ...prev]);
    setActiveReceipt(newReceipt);
    setReceiveError(null);
    setConfirmCompleteReceipt(false);
    setIsReceiveScannerOpen(false);
    setActiveScannerLineId(null);
    setView('receive');
  };

  // Open an existing pending invoice for receiving
  const handleSelectInvoiceToReceive = (inv: ReceivingInvoice) => {
    soundFx.playKeyClick();
    setActiveReceipt(inv);
    setReceiveError(null);
    setIsCustomActiveVendor(false);
    setConfirmCompleteReceipt(false);
    setIsReceiveScannerOpen(false);
    setActiveScannerLineId(null);
    setView('receive');
  };

  // Complete & commit active receipt
  const handleCompleteReceipt = () => {
    if (!activeReceipt) return;
    const cleanVendor = (activeReceipt.vendorName || '').trim();
    if (!cleanVendor) {
      soundFx.playNotFound();
      setReceiveError('Please select or enter a Vendor / Supplier before completing this receipt.');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    saveCustomVendor(cleanVendor);
    soundFx.playCountConfirmed();
    const completedInvoice: ReceivingInvoice = {
      ...activeReceipt,
      vendorName: cleanVendor,
      status: 'completed',
      completedAt: new Date().toISOString(),
    };
    setInvoices((prev) =>
      prev.map((inv) => (inv.id === completedInvoice.id ? completedInvoice : inv))
    );
    onCommitReceivedStock(completedInvoice);
    setActiveReceipt(null);
    setReceiveError(null);
    setConfirmCompleteReceipt(false);
    setIsReceiveScannerOpen(false);
    setActiveScannerLineId(null);
    setView('hub');
  };

  // Open Enter Invoices view (new or editing)
  const openEnterInvoiceForm = (invoiceToEdit?: ReceivingInvoice) => {
    soundFx.playKeyClick();
    setInvoiceError(null);
    setInvoiceSuccessBanner(null);
    setParsedImportData(null);
    setImportMapping(null);
    setIsCustomInvoiceVendor(false);
    setEntryTab('manual');

    if (invoiceToEdit) {
      setEditingInvoiceId(invoiceToEdit.id);
      setInvoiceNumber(invoiceToEdit.invoiceNumber);
      setInvoiceVendor(invoiceToEdit.vendorName);
      setInvoiceDate(invoiceToEdit.date);
      setInvoiceNotes(invoiceToEdit.notes || '');
      setInvoiceLines(invoiceToEdit.items);
    } else {
      setEditingInvoiceId(null);
      setInvoiceNumber('');
      setInvoiceVendor('');
      setInvoiceDate(new Date().toISOString().slice(0, 10));
      setInvoiceNotes('');
      setInvoiceLines([]);
    }

    setNewLineSku('');
    setNewLineName('');
    setNewLineVendorSku('');
    setNewLineUnitsPerCase('');
    setNewLineCases('');
    setNewLineExpectedQty('1');
    setNewLineCost('');
    setCasePackPrompt(null);
    setCasePackPromptInput('');
    setLineSearchQuery('');
    setView('enter_invoices');
  };

  // Resolve effective Units/Case for the current manual line item in Enter Invoices
  const getEffectiveNewLineUnitsPerCase = (): number | undefined => {
    const parsed = parseInt(newLineUnitsPerCase, 10);
    if (!isNaN(parsed) && parsed > 0) return parsed;
    const catalogMatch = findCatalogItemBySkuOrVendorSku(newLineSku, newLineVendorSku);
    if (catalogMatch?.unitsPerCase && catalogMatch.unitsPerCase > 0) {
      return catalogMatch.unitsPerCase;
    }
    return undefined;
  };

  // Add manual line item to invoice form
  const handleAddLineToInvoice = (overrideUnitsPerCase?: number, overrideExpectedQty?: number) => {
    setInvoiceError(null);
    const cleanSku = newLineSku.trim();
    const cleanVendorSku = newLineVendorSku.trim();
    const cleanName = newLineName.trim();

    if (!cleanSku && !cleanVendorSku && !cleanName) {
      soundFx.playNotFound();
      setInvoiceError('Please enter a Barcode / SKU, Vendor SKU, or Product Name for the line item.');
      return;
    }

    const catalogMatch = findCatalogItemBySkuOrVendorSku(cleanSku, cleanVendorSku);
    const parsedCaseSize =
      overrideUnitsPerCase !== undefined
        ? overrideUnitsPerCase
        : newLineUnitsPerCase.trim() !== ''
        ? parseInt(newLineUnitsPerCase, 10)
        : NaN;
    const validCaseSize = !isNaN(parsedCaseSize) && parsedCaseSize > 0 ? parsedCaseSize : undefined;
    const effectiveCaseSize = validCaseSize ?? catalogMatch?.unitsPerCase;

    const enteredCases = newLineCases.trim() !== '' ? parseInt(newLineCases, 10) : NaN;
    if (!isNaN(enteredCases) && enteredCases > 0 && (!effectiveCaseSize || effectiveCaseSize <= 0)) {
      soundFx.playKeyClick();
      setCasePackPromptInput('');
      setCasePackPrompt({ cases: enteredCases, autoAddLine: true });
      setTimeout(() => {
        casePackInputRef.current?.focus({ preventScroll: true });
      }, 40);
      return;
    }

    const rawExpQty =
      overrideExpectedQty !== undefined
        ? overrideExpectedQty
        : !isNaN(enteredCases) && enteredCases > 0 && effectiveCaseSize && effectiveCaseSize > 0
        ? enteredCases * effectiveCaseSize
        : parseInt(newLineExpectedQty, 10) || 0;
    const expQty = Math.max(0, rawExpQty);
    const parsedCost = newLineCost.trim() !== '' ? parseFloat(newLineCost) : undefined;

    const finalSku = catalogMatch
      ? catalogMatch.sku
      : cleanSku || cleanVendorSku || `ITEM-${invoiceLines.length + 1}`;
    const finalVendorSku = cleanVendorSku || catalogMatch?.vendorSku || undefined;
    const finalName = cleanName || catalogMatch?.name || `Item ${finalSku}`;

    if (validCaseSize !== undefined && onUpdateProductUnitsPerCase) {
      onUpdateProductUnitsPerCase(finalSku, validCaseSize);
    }

    soundFx.playKeyClick();

    // Check if product already exists in invoiceLines (by SKU, Vendor SKU, Alternate Barcodes, or Name)
    const existingIdx = findMatchingInvoiceLineIndex(invoiceLines, {
      sku: finalSku,
      rawSku: cleanSku,
      vendorSku: finalVendorSku,
      name: finalName,
      alternateBarcodes: catalogMatch?.alternateBarcodes,
    });

    if (existingIdx >= 0) {
      const existingLine = invoiceLines[existingIdx];
      const newTotalQty = existingLine.expectedInvoiceQty + expQty;
      setInvoiceLines((prev) =>
        prev.map((l, idx) =>
          idx === existingIdx
            ? {
                ...l,
                sku: !isGeneratedPlaceholderSku(l.sku) ? l.sku : finalSku,
                vendorSku: finalVendorSku || l.vendorSku,
                alternateBarcodes: catalogMatch?.alternateBarcodes
                  ? Array.from(
                      new Set([...(l.alternateBarcodes || []), ...catalogMatch.alternateBarcodes])
                    )
                  : l.alternateBarcodes,
                expectedInvoiceQty: l.expectedInvoiceQty + expQty,
                cost: parsedCost !== undefined && !isNaN(parsedCost) ? parsedCost : l.cost,
                unitsPerCase: effectiveCaseSize ?? l.unitsPerCase,
              }
            : l
        )
      );
      setInvoiceSuccessBanner(
        `Added +${expQty} to existing item "${existingLine.name}" (New Expected Qty: ${newTotalQty}).`
      );
    } else {
      const line: ReceivingLineItem = {
        id: `inv_line_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        sku: finalSku,
        caseBarcode: catalogMatch?.caseBarcode,
        alternateBarcodes: catalogMatch?.alternateBarcodes,
        vendor: invoiceVendor.trim() || catalogMatch?.vendor || undefined,
        vendorSku: finalVendorSku,
        name: finalName,
        category: catalogMatch?.category,
        location: catalogMatch?.location,
        expectedInvoiceQty: expQty,
        receivedQty: 0,
        cost: parsedCost !== undefined && !isNaN(parsedCost) ? parsedCost : catalogMatch?.cost,
        unit: catalogMatch?.unit || 'ea',
        unitsPerCase: effectiveCaseSize,
      };
      setInvoiceLines((prev) => [...prev, line]);
    }

    setNewLineSku('');
    setNewLineName('');
    setNewLineVendorSku('');
    setNewLineUnitsPerCase('');
    setNewLineCases('');
    setNewLineExpectedQty('1');
    setNewLineCost('');
    setLineSearchQuery('');
  };

  const handleConfirmCasePackPrompt = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!casePackPrompt) return;
    const parsedUpc = parseInt(casePackPromptInput.trim(), 10);
    if (isNaN(parsedUpc) || parsedUpc <= 0) {
      soundFx.playNotFound();
      return;
    }
    const casesCount = Math.max(1, casePackPrompt.cases);
    const totalUnits = casesCount * parsedUpc;
    const shouldAutoAdd = casePackPrompt.autoAddLine;

    setNewLineUnitsPerCase(String(parsedUpc));
    setNewLineExpectedQty(String(totalUnits));
    setCasePackPrompt(null);
    setCasePackPromptInput('');

    const catalogMatch = findCatalogItemBySkuOrVendorSku(newLineSku, newLineVendorSku);
    const targetSku = catalogMatch?.sku || newLineSku.trim() || newLineVendorSku.trim();
    if (targetSku && onUpdateProductUnitsPerCase) {
      onUpdateProductUnitsPerCase(targetSku, parsedUpc);
    }

    if (shouldAutoAdd) {
      handleAddLineToInvoice(parsedUpc, totalUnits);
    } else {
      soundFx.playCountConfirmed();
    }
  };

  // Download a sample CSV template for importing invoices to receive
  const handleDownloadSampleInvoiceCsv = () => {
    soundFx.playKeyClick();
    const escapeCsv = (val: string | number | undefined) => {
      if (val === undefined || val === null) return '""';
      return `"${String(val).replace(/"/g, '""')}"`;
    };

    const headers = ['Vendor SKU', 'Quantity', 'Cost'];

    const sampleItems = session.items.filter((i) => i.vendorSku && i.vendorSku.trim()).slice(0, 3);
    const fallbackItems = sampleItems.length > 0 ? sampleItems : session.items.slice(0, 3);
    const dataRows: string[] = [];

    if (fallbackItems.length > 0) {
      fallbackItems.forEach((item, idx) => {
        const sampleVendorSku = item.vendorSku || `VND-${1001 + idx}`;
        const sampleQty = item.unitsPerCase && item.unitsPerCase > 0 ? 2 : 12;
        const sampleCost = item.cost !== undefined ? item.cost.toFixed(2) : '4.50';
        dataRows.push([escapeCsv(sampleVendorSku), sampleQty, sampleCost].join(','));
      });
    } else {
      dataRows.push(
        [escapeCsv('VND-1001'), 2, '4.50'].join(','),
        [escapeCsv('VND-2045'), 12, '8.25'].join(','),
        [escapeCsv('VND-3099'), 3, '2.99'].join(',')
      );
    }

    const csvContent = [headers.join(','), ...dataRows].join('\r\n');
    const prefix = getEffectiveBrandPrefix();
    downloadCsvFile(csvContent, `${prefix}_Sample_Invoice_To_Receive.csv`);
  };

  // Handle CSV / Excel file upload for invoice
  const handleInvoiceFileUpload = async (file: File) => {
    setInvoiceError(null);
    setInvoiceSuccessBanner(null);
    setIsImportingFile(true);
    try {
      const parsed = await parseSpreadsheetFile(file);
      if (parsed.headers.length === 0 || parsed.rows.length === 0) {
        setInvoiceError(`No readable rows found in "${file.name}".`);
        setIsImportingFile(false);
        return;
      }
      const guessed = guessColumnMapping(parsed.headers);
      const resolvedVendorSkuCol =
        guessed.vendorSkuCol >= 0
          ? guessed.vendorSkuCol
          : guessed.skuCol >= 0
          ? guessed.skuCol
          : 0;
      const hasExplicitNameHeader =
        guessed.nameCol >= 0 &&
        guessed.nameCol !== resolvedVendorSkuCol &&
        /name|desc|title|product/i.test(parsed.headers[guessed.nameCol] || '');
      const mapping: CsvColumnMapping = {
        ...guessed,
        vendorSkuCol: resolvedVendorSkuCol,
        nameCol: hasExplicitNameHeader ? guessed.nameCol : -1,
        skuCol: -1,
      };
      setParsedImportData(parsed);
      setImportMapping(mapping);
      if (!invoiceNumber.trim()) {
        setInvoiceNumber(file.name.replace(/\.[^/.]+$/, ''));
      }
      soundFx.playKeyClick();
    } catch (err: any) {
      setInvoiceError(`Failed to read invoice file: ${err.message || 'Invalid format'}`);
    } finally {
      setIsImportingFile(false);
    }
  };

  // Apply mapped CSV/Excel rows into invoiceLines (matches strictly by Vendor SKU only)
  const handleApplyImportedInvoiceRows = () => {
    if (!parsedImportData || !importMapping) return;
    const newLines: ReceivingLineItem[] = [];
    let detectedVendor = invoiceVendor.trim();
    let matchedCatalogCount = 0;

    for (let i = 0; i < parsedImportData.rows.length; i++) {
      const row = parsedImportData.rows[i];
      const rawVendor =
        importMapping.vendorCol >= 0 && row[importMapping.vendorCol]
          ? row[importMapping.vendorCol].trim()
          : '';
      const rawVendorSku =
        importMapping.vendorSkuCol >= 0 && row[importMapping.vendorSkuCol]
          ? row[importMapping.vendorSkuCol].trim()
          : '';
      const rawName =
        importMapping.nameCol >= 0 && row[importMapping.nameCol]
          ? row[importMapping.nameCol].trim()
          : '';

      if (!rawVendorSku && !rawName) continue;

      if (rawVendor && !detectedVendor) {
        detectedVendor = rawVendor;
      }

      const qtyRaw =
        importMapping.expectedCol >= 0 && row[importMapping.expectedCol]
          ? row[importMapping.expectedCol]
          : '1';
      const parsedQty = parseFloat(qtyRaw.replace(/[^0-9.-]/g, ''));
      const rawRowQty = isNaN(parsedQty) ? 1 : Math.max(0, Math.round(parsedQty));

      const costRaw =
        importMapping.costCol >= 0 && row[importMapping.costCol]
          ? row[importMapping.costCol]
          : '';
      const parsedCost = parseFloat(costRaw.replace(/[^0-9.-]/g, ''));
      const cost = isNaN(parsedCost) ? undefined : parsedCost;

      const catalogMatch = findCatalogItemByVendorSkuOnly(rawVendorSku);
      if (catalogMatch) {
        matchedCatalogCount++;
        if (!detectedVendor && catalogMatch.vendor && catalogMatch.vendor.trim()) {
          detectedVendor = catalogMatch.vendor.trim();
        }
      }

      const caseMultiplier =
        catalogMatch?.unitsPerCase && catalogMatch.unitsPerCase > 1
          ? catalogMatch.unitsPerCase
          : 1;
      const expectedInvoiceQty = rawRowQty * caseMultiplier;

      const finalSku = catalogMatch
        ? catalogMatch.sku
        : rawVendorSku || `ITEM-${i + 1}`;
      const finalVendorSku = rawVendorSku || catalogMatch?.vendorSku || undefined;
      const finalName = catalogMatch?.name || rawName || `Item ${finalSku}`;

      newLines.push({
        id: `inv_import_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
        sku: finalSku,
        caseBarcode: catalogMatch?.caseBarcode,
        alternateBarcodes: catalogMatch?.alternateBarcodes,
        vendor: rawVendor || detectedVendor || catalogMatch?.vendor || undefined,
        vendorSku: finalVendorSku,
        name: finalName,
        category: catalogMatch?.category,
        location: catalogMatch?.location,
        expectedInvoiceQty,
        receivedQty: 0,
        cost: cost !== undefined ? cost : catalogMatch?.cost,
        unit: catalogMatch?.unit || 'ea',
        unitsPerCase: catalogMatch?.unitsPerCase,
      });
    }

    if (newLines.length === 0) {
      setInvoiceError('No valid line items could be extracted with the selected columns.');
      return;
    }

    if (detectedVendor && !invoiceVendor.trim()) {
      setInvoiceVendor(detectedVendor);
    }

    const mergedLines = [...invoiceLines];
    let addedCount = 0;
    let combinedCount = 0;

    for (const incoming of newLines) {
      const existingIdx = findMatchingInvoiceLineIndexByVendorSkuOnly(
        mergedLines,
        incoming.vendorSku
      );

      if (existingIdx >= 0) {
        const prev = mergedLines[existingIdx];
        mergedLines[existingIdx] = {
          ...prev,
          sku: !isGeneratedPlaceholderSku(prev.sku) ? prev.sku : incoming.sku,
          vendorSku: prev.vendorSku || incoming.vendorSku,
          expectedInvoiceQty: prev.expectedInvoiceQty + incoming.expectedInvoiceQty,
          receivedQty: prev.receivedQty + incoming.receivedQty,
          cost: incoming.cost !== undefined ? incoming.cost : prev.cost,
          unitsPerCase: incoming.unitsPerCase ?? prev.unitsPerCase,
        };
        combinedCount++;
      } else {
        mergedLines.push(incoming);
        addedCount++;
      }
    }

    setInvoiceLines(mergedLines);
    setParsedImportData(null);
    setImportMapping(null);
    setEntryTab('manual');
    soundFx.playCountConfirmed();
    setInvoiceSuccessBanner(
      `Imported ${newLines.length} row${newLines.length === 1 ? '' : 's'} (${addedCount} new line${
        addedCount === 1 ? '' : 's'
      }${
        combinedCount > 0
          ? `, ${combinedCount} existing item${combinedCount === 1 ? '' : 's'} had quantities added together`
          : ''
      }, ${matchedCatalogCount} matched by Vendor SKU).`
    );
  };

  // Save invoice (either to queue or immediately open in Receive)
  const handleSaveInvoice = (startReceivingNow: boolean) => {
    setInvoiceError(null);
    const cleanVendor = invoiceVendor.trim();
    if (!cleanVendor) {
      soundFx.playNotFound();
      setInvoiceError('Please select or enter a Vendor / Supplier for this invoice.');
      return;
    }

    if (invoiceLines.length === 0) {
      soundFx.playNotFound();
      setInvoiceError('Please add at least one product line item to the invoice.');
      return;
    }

    saveCustomVendor(cleanVendor);
    const vendorSlug =
      cleanVendor.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'Vendor';
    const cleanNum =
      invoiceNumber.trim() ||
      `INV-${vendorSlug}-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${
        invoices.length + 1
      }`;

    const syncedLines: ReceivingLineItem[] = [];
    for (const rawLine of invoiceLines) {
      const lineWithVendor = {
        ...rawLine,
        vendor: rawLine.vendor || cleanVendor || undefined,
      };
      const existingIdx = findMatchingInvoiceLineIndex(syncedLines, {
        sku: lineWithVendor.sku,
        vendorSku: lineWithVendor.vendorSku,
        name: lineWithVendor.name,
        alternateBarcodes: lineWithVendor.alternateBarcodes,
      });
      if (existingIdx >= 0) {
        const prev = syncedLines[existingIdx];
        syncedLines[existingIdx] = {
          ...prev,
          expectedInvoiceQty: prev.expectedInvoiceQty + lineWithVendor.expectedInvoiceQty,
          receivedQty: prev.receivedQty + lineWithVendor.receivedQty,
          vendorSku: prev.vendorSku || lineWithVendor.vendorSku,
          cost: lineWithVendor.cost !== undefined ? lineWithVendor.cost : prev.cost,
          unitsPerCase: lineWithVendor.unitsPerCase ?? prev.unitsPerCase,
        };
      } else {
        syncedLines.push(lineWithVendor);
      }
    }

    const savedInvoice: ReceivingInvoice = {
      id: editingInvoiceId || `inv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      invoiceNumber: cleanNum,
      vendorName: cleanVendor,
      date: invoiceDate || new Date().toISOString().slice(0, 10),
      createdAt: new Date().toISOString(),
      status: 'pending',
      notes: invoiceNotes.trim() || undefined,
      items: syncedLines,
    };

    soundFx.playCountConfirmed();

    setInvoices((prev) => {
      const exists = prev.some((i) => i.id === savedInvoice.id);
      if (exists) {
        return prev.map((i) => (i.id === savedInvoice.id ? savedInvoice : i));
      }
      return [savedInvoice, ...prev];
    });

    if (startReceivingNow) {
      setActiveReceipt(savedInvoice);
      setReceiveError(null);
      setConfirmCompleteReceipt(false);
      setView('receive');
    } else {
      setView('hub');
    }
  };

  // Export a completed or pending invoice to CSV
  const handleExportInvoiceCsv = (inv: ReceivingInvoice) => {
    soundFx.playKeyClick();
    const escapeCsv = (val: string | number | undefined) => {
      if (val === undefined || val === null) return '""';
      const str = String(val);
      return `"${str.replace(/"/g, '""')}"`;
    };

    const headers = [
      'Invoice / Ref #',
      'Vendor',
      'Date',
      'Barcode / SKU',
      'Vendor SKU',
      'Product Name',
      'Expected Invoice Qty',
      'Received Qty',
      'Variance',
      'Unit Cost',
      'Extended Value ($)',
    ];
    const rows = [headers.join(',')];

    inv.items.forEach((line) => {
      const variance = line.receivedQty - line.expectedInvoiceQty;
      const extVal = line.cost !== undefined ? (line.receivedQty * line.cost).toFixed(2) : '';
      rows.push(
        [
          escapeCsv(inv.invoiceNumber),
          escapeCsv(line.vendor || inv.vendorName || ''),
          escapeCsv(inv.date),
          escapeCsv(line.sku),
          escapeCsv(line.vendorSku || ''),
          escapeCsv(line.name),
          line.expectedInvoiceQty,
          line.receivedQty,
          variance > 0 ? `+${variance}` : variance,
          line.cost !== undefined ? line.cost.toFixed(2) : '',
          extVal,
        ].join(',')
      );
    });

    const prefix = getEffectiveBrandPrefix();
    const rawVendor = (inv.vendorName || inv.items.find((i) => i.vendor)?.vendor || 'Vendor').trim();
    const vendorSlug =
      rawVendor.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'Vendor';
    const invNumLower = inv.invoiceNumber.toLowerCase();
    const vendorSlugLower = vendorSlug.toLowerCase();
    const fileName = invNumLower.includes(vendorSlugLower)
      ? `${prefix}_Receipt_${inv.invoiceNumber}.csv`
      : `${prefix}_Receipt_${vendorSlug}_${inv.invoiceNumber}.csv`;
    downloadCsvFile(rows.join('\r\n'), fileName);
  };

  // Totals for active receipt
  const activeReceiptStats = useMemo(() => {
    if (!activeReceipt) {
      return { totalLines: 0, totalExpected: 0, totalReceived: 0, totalValue: 0 };
    }
    const totalLines = activeReceipt.items.length;
    const totalExpected = activeReceipt.items.reduce(
      (sum, item) => sum + item.expectedInvoiceQty,
      0
    );
    const totalReceived = activeReceipt.items.reduce((sum, item) => sum + item.receivedQty, 0);
    const totalValue = activeReceipt.items.reduce(
      (sum, item) => sum + item.receivedQty * (item.cost || 0),
      0
    );
    return { totalLines, totalExpected, totalReceived, totalValue };
  }, [activeReceipt]);

  const isScannerViewActive = Boolean(view === 'receive' && activeReceipt && isReceiveScannerOpen);

  return (
    <div
      className={
        isScannerViewActive
          ? 'h-[100dvh] max-h-[100dvh] w-full bg-slate-950 text-slate-100 flex flex-col overflow-hidden select-none'
          : 'min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-between select-none'
      }
    >
      {/* Top Navigation Bar */}
      <AppTopBar
        title={
          view === 'hub'
            ? 'Receive Stock'
            : view === 'enter_invoices'
            ? editingInvoiceId
              ? 'Edit Invoice'
              : 'Enter Invoices to Receive'
            : activeReceipt
            ? confirmCompleteReceipt
              ? `Review & Receive: ${activeReceipt.invoiceNumber}`
              : `Receiving: ${activeReceipt.invoiceNumber}`
            : 'Receive Stock'
        }
        companyLogo={companyLogo}
        onBack={() => {
          soundFx.playKeyClick();
          if (view === 'hub') {
            onBack();
          } else if (view === 'receive' && activeReceipt && isReceiveScannerOpen) {
            setIsReceiveScannerOpen(false);
          } else if (view === 'receive' && activeReceipt && confirmCompleteReceipt) {
            setConfirmCompleteReceipt(false);
          } else if (view === 'receive' && activeReceipt) {
            setActiveReceipt(null);
            setConfirmCompleteReceipt(false);
            setIsReceiveScannerOpen(false);
          } else {
            setView('hub');
          }
        }}
        rightAction={
          isScannerViewActive && activeReceipt ? (
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setIsReceiveScannerOpen(false);
              }}
              className="min-h-[40px] px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-400 border border-slate-700 hover:border-amber-400/50 font-extrabold text-xs flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap shrink-0 active:scale-95"
              title="Return to Invoice Line Items list"
            >
              <span>Invoice List ({activeReceipt.items.length})</span>
            </button>
          ) : undefined
        }
      />

      {/* =====================================================================
          VIEW 1: RECEIVE STOCK HUB
         ===================================================================== */}
      {view === 'hub' && (
        <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 pt-5 pb-12 space-y-6">
          {/* Primary 2 Options: Side-by-side square buttons matching Main Screen dimensions */}
          <div className="grid grid-cols-2 gap-3.5 sm:gap-4 w-full max-w-[360px] sm:max-w-[400px] mx-auto">
            {/* Option 1: New Invoice */}
            <button
              type="button"
              onClick={() => openEnterInvoiceForm()}
              className="aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white font-bold text-base sm:text-lg leading-tight tracking-tight border border-slate-700 hover:border-sky-300/80 shadow-md flex flex-col items-center justify-center text-center gap-3 transition-all cursor-pointer"
            >
              <FilePlus2 className="w-8 h-8 sm:w-9 sm:h-9 text-amber-400 shrink-0" />
              <span>New Invoice</span>
            </button>

            {/* Option 2: Receive */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setActiveReceipt(null);
                setView('receive');
              }}
              className="aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white font-bold text-base sm:text-lg leading-tight tracking-tight border border-slate-700 hover:border-sky-300/80 shadow-md flex flex-col items-center justify-center text-center gap-3 transition-all cursor-pointer"
            >
              <PackageCheck className="w-8 h-8 sm:w-9 sm:h-9 text-cyan-300 shrink-0" />
              <span>Receive</span>
            </button>
          </div>

          {/* Pending Invoices Queue */}
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5 space-y-3.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div>
                <h3 className="text-sm font-extrabold text-white uppercase tracking-wider font-mono">
                  Pending Invoices to Receive ({pendingInvoices.length})
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Select any pending invoice or synced MicroBiz PO below to start scanning or entering received quantities
                </p>
              </div>
            </div>

            {pendingInvoices.length === 0 ? (
              <div className="p-6 rounded-2xl bg-slate-950/60 border border-slate-800/80 text-center space-y-2">
                <p className="text-xs text-slate-400">
                  No pending invoices queued. Click <strong className="text-white">New Invoice</strong>, <strong className="text-amber-400">Receive</strong> for an ad-hoc receipt, or sync open MicroBiz Purchase Orders in <strong className="text-sky-400">Settings &rarr; Database &amp; File Tools</strong>.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80 border border-slate-800 rounded-2xl overflow-hidden bg-slate-950/50">
                {pendingInvoices.map((inv) => {
                  const totalExp = inv.items.reduce((s, i) => s + i.expectedInvoiceQty, 0);
                  const totalRcv = inv.items.reduce((s, i) => s + i.receivedQty, 0);
                  return (
                    <div
                      key={inv.id}
                      className="p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-900/60 transition-colors"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono font-bold text-sm text-amber-400">
                            {inv.invoiceNumber}
                          </span>
                          {inv.source && inv.source !== 'manual' && (
                            <span className="px-2 py-0.5 rounded-md bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[10px] font-bold uppercase">
                              {inv.source === 'dropbox_po'
                                ? 'Dropbox PO'
                                : inv.source === 'microbiz_product_on_order'
                                ? 'MicroBiz On-Order'
                                : 'MicroBiz PO'}
                            </span>
                          )}
                          {inv.vendorName && (
                            <>
                              <span className="text-slate-600">·</span>
                              <span className="text-xs font-semibold text-white">
                                {inv.vendorName}
                              </span>
                            </>
                          )}
                          {inv.isAdHoc && (
                            <>
                              <span className="text-slate-600">·</span>
                              <span className="text-[11px] font-mono text-slate-400">Ad-Hoc</span>
                            </>
                          )}
                        </div>
                        <div className="text-xs text-slate-400 font-mono flex items-center gap-2 flex-wrap">
                          <span>{inv.date}</span>
                          <span className="text-slate-600">·</span>
                          <span>{inv.items.length} Line Items</span>
                          <span className="text-slate-600">·</span>
                          <span>
                            Received: <strong className="text-emerald-400">{totalRcv}</strong>
                            {totalExp > 0 ? ` / ${totalExp} Units` : ' Units'}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleSelectInvoiceToReceive(inv)}
                          className="px-4 py-2.5 min-h-[44px] rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer shadow-sm"
                        >
                          <PackageCheck className="w-4 h-4" />
                          <span>Receive</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => openEnterInvoiceForm(inv)}
                          className="h-11 w-11 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 flex items-center justify-center cursor-pointer"
                          title="Edit Invoice"
                        >
                          <Pencil className="w-4 h-4 text-amber-400" />
                        </button>

                        {deleteConfirmId === inv.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setInvoices((prev) => prev.filter((i) => i.id !== inv.id));
                                setDeleteConfirmId(null);
                              }}
                              className="px-2.5 py-2 min-h-[44px] rounded-xl bg-rose-500 text-white text-xs font-bold cursor-pointer"
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteConfirmId(null)}
                              className="px-2 py-2 min-h-[44px] rounded-xl bg-slate-800 text-slate-300 text-xs cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setDeleteConfirmId(inv.id)}
                            className="h-11 w-11 rounded-xl bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 border border-slate-700 flex items-center justify-center cursor-pointer"
                            title="Delete Invoice"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Completed Receipts History */}
          {completedInvoices.length > 0 && (
            <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5 space-y-3.5">
              <h3 className="text-sm font-extrabold text-white uppercase tracking-wider font-mono">
                Completed Stock Receipts ({completedInvoices.length})
              </h3>
              <div className="divide-y divide-slate-800/80 border border-slate-800 rounded-2xl overflow-hidden bg-slate-950/50">
                {completedInvoices.slice(0, 10).map((inv) => {
                  const totalRcv = inv.items.reduce((s, i) => s + i.receivedQty, 0);
                  return (
                    <div
                      key={inv.id}
                      className="p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                          <span className="font-mono font-bold text-sm text-white">
                            {inv.invoiceNumber}
                          </span>
                          {inv.vendorName && (
                            <>
                              <span className="text-slate-600">·</span>
                              <span className="text-xs font-semibold text-amber-300">
                                {inv.vendorName}
                              </span>
                            </>
                          )}
                        </div>
                        <div className="text-xs text-slate-400 font-mono flex items-center gap-2 flex-wrap">
                          <span>
                            {inv.completedAt
                              ? new Date(inv.completedAt).toLocaleString()
                              : inv.date}
                          </span>
                          <span className="text-slate-600">·</span>
                          <span>{inv.items.length} SKUs</span>
                          <span className="text-slate-600">·</span>
                          <span className="text-emerald-400 font-bold">
                            +{totalRcv} Units Added to Stock
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleExportInvoiceCsv(inv)}
                          className="px-3.5 py-2 min-h-[44px] rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5 text-amber-400" />
                          <span>Export CSV</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </main>
      )}

      {/* =====================================================================
          VIEW 2: ENTER INVOICES TO RECEIVE (MANUAL & CSV/EXCEL IMPORT)
         ===================================================================== */}
      {view === 'enter_invoices' && (
        <main className="flex-1 max-w-5xl w-full mx-auto px-3.5 sm:px-6 pt-4 pb-44 sm:pb-32 space-y-4">
          {invoiceError && (
            <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
              <div className="px-4 py-3.5 rounded-2xl bg-slate-900/95 border border-rose-500/50 shadow-2xl shadow-black/80 backdrop-blur-md flex items-center justify-between gap-2.5 text-xs font-bold text-rose-200">
                <div className="flex items-center gap-2.5 min-w-0">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span className="leading-snug">{invoiceError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setInvoiceError(null)}
                  className="text-rose-300 font-bold cursor-pointer shrink-0"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {invoiceSuccessBanner && (
            <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
              <div className="px-4 py-3.5 rounded-2xl bg-slate-900/95 border border-emerald-500/50 shadow-2xl shadow-black/80 backdrop-blur-md flex items-center justify-between gap-2.5 text-xs font-bold text-emerald-200">
                <div className="flex items-center gap-2.5 min-w-0">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="leading-snug">{invoiceSuccessBanner}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setInvoiceSuccessBanner(null)}
                  className="text-emerald-300 font-bold cursor-pointer shrink-0"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* Invoice Header Details */}
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5 space-y-4">
            <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-amber-400 block">
              Invoice / Purchase Order Header
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div>
                <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5 mb-1.5">
                  <Hash className="w-3.5 h-3.5 text-amber-400" />
                  <span>Invoice / PO Number *</span>
                </label>
                <input
                  type="text"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  placeholder="e.g. INV-20485 or PO-901"
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                />
              </div>

              <div>
                <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5 mb-1.5">
                  <Truck className="w-3.5 h-3.5 text-amber-400" />
                  <span>Vendor / Supplier *</span>
                </label>
                {!isCustomInvoiceVendor ? (
                  <div className="relative">
                    <select
                      value={invoiceVendor || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (invoiceError) setInvoiceError(null);
                        if (val === '__custom__') {
                          setIsCustomInvoiceVendor(true);
                          setInvoiceVendor('');
                          setTimeout(() => {
                            customInvoiceVendorRef.current?.focus({ preventScroll: true });
                          }, 40);
                        } else {
                          setInvoiceVendor(val);
                        }
                      }}
                      className="w-full appearance-none px-3.5 py-2.5 pr-9 bg-slate-950 border border-slate-700 rounded-xl text-sm font-semibold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                    >
                      <option value="">-- Select Vendor / Supplier * --</option>
                      {existingVendors.map((v) => (
                        <option key={`inv-vendor-${v}`} value={v}>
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
                      ref={customInvoiceVendorRef}
                      type="text"
                      value={invoiceVendor}
                      onChange={(e) => {
                        setInvoiceVendor(e.target.value);
                        if (invoiceError) setInvoiceError(null);
                      }}
                      placeholder="Type new vendor (e.g. Acme Supply Co.)..."
                      className="flex-1 px-3.5 py-2.5 bg-slate-950 border border-amber-500/60 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (invoiceVendor.trim()) {
                          saveCustomVendor(invoiceVendor.trim());
                        }
                        setIsCustomInvoiceVendor(false);
                      }}
                      className="px-3 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shrink-0 cursor-pointer"
                      title="Confirm custom vendor"
                    >
                      Done
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsCustomInvoiceVendor(false)}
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
                  <Calendar className="w-3.5 h-3.5 text-amber-400" />
                  <span>Invoice Date</span>
                </label>
                <input
                  type="date"
                  value={invoiceDate}
                  onChange={(e) => setInvoiceDate(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono text-white focus:outline-none focus:border-amber-400"
                />
              </div>
            </div>
          </div>

          {/* Mode Tabs: Manual Entry (left) vs CSV/Excel Import (right-justified) */}
          <div className="flex items-center justify-between gap-2.5 w-full">
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setEntryTab('manual');
              }}
              className={`px-4 py-2.5 min-h-[44px] rounded-2xl text-xs font-extrabold flex items-center gap-2 transition-all cursor-pointer border ${
                entryTab === 'manual'
                  ? 'bg-amber-500 text-slate-950 border-amber-400 shadow-sm'
                  : 'bg-slate-900 text-slate-300 border-slate-800 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Plus className="w-4 h-4" />
              <span>Manual Line Entry</span>
            </button>

            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setEntryTab('import');
              }}
              className={`ml-auto px-4 py-2.5 min-h-[44px] rounded-2xl text-xs font-extrabold flex items-center gap-2 transition-all cursor-pointer border ${
                entryTab === 'import'
                  ? 'bg-amber-500 text-slate-950 border-amber-400 shadow-sm'
                  : 'bg-slate-900 text-slate-300 border-slate-800 hover:text-white hover:bg-slate-800'
              }`}
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>Import CSV / Excel</span>
            </button>
          </div>

          {entryTab === 'manual' ? (
            /* Manual Line Item Builder */
            <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-amber-400">
                  Add Product Line Item to Invoice
                </span>
              </div>

              {/* Quick Catalog Search to auto-fill line item */}
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={lineSearchQuery}
                  onChange={(e) => setLineSearchQuery(e.target.value)}
                  placeholder="Search existing catalog by Name, Barcode, Vendor, or Vendor SKU to pre-fill..."
                  className="w-full pl-10 pr-4 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                />
                {invoiceCatalogMatches.length > 0 && (
                  <div className="mt-1.5 bg-slate-950 border border-slate-700 rounded-2xl overflow-hidden divide-y divide-slate-800 shadow-2xl">
                    {invoiceCatalogMatches.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setNewLineSku(item.sku);
                          setNewLineName(item.name);
                          setNewLineVendorSku(item.vendorSku || '');
                          setNewLineCost(item.cost !== undefined ? String(item.cost) : '');
                          const hasCasePack =
                            item.unitsPerCase !== undefined && item.unitsPerCase > 0;
                          setNewLineUnitsPerCase(hasCasePack ? String(item.unitsPerCase) : '');
                          if (hasCasePack && item.unitsPerCase && item.unitsPerCase > 1) {
                            const existingCases = parseInt(newLineCases, 10);
                            const effectiveCases =
                              !isNaN(existingCases) && existingCases > 0 ? existingCases : 1;
                            setNewLineCases(String(effectiveCases));
                            setNewLineExpectedQty(String(effectiveCases * item.unitsPerCase));
                          } else {
                            setNewLineCases('');
                            setNewLineExpectedQty('1');
                          }
                          if (item.vendor && !invoiceVendor) {
                            setInvoiceVendor(item.vendor);
                          }
                          setLineSearchQuery('');
                          closeKeyboard();
                        }}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-slate-900 flex items-center justify-between gap-2 text-xs cursor-pointer"
                      >
                        <div className="min-w-0 flex-1 line-clamp-2 break-words [overflow-wrap:anywhere]">
                          <span className="font-mono font-bold text-amber-400">{item.sku}</span>
                          {item.vendorSku && (
                            <>
                              <span className="text-slate-600 mx-1.5">·</span>
                              <span className="font-mono text-blue-400">V-SKU: {item.vendorSku}</span>
                            </>
                          )}
                          <span className="text-slate-600 mx-1.5">·</span>
                          <span className="font-semibold text-white">{toTitleCase(item.name)}</span>
                          {item.vendor && (
                            <>
                              <span className="text-slate-600 mx-1.5">·</span>
                              <span className="text-slate-400">{item.vendor}</span>
                            </>
                          )}
                        </div>
                        <span className="text-[11px] font-mono text-slate-400 shrink-0">
                          On Hand: {item.expectedQty}
                          {item.unitsPerCase ? ` · ${item.unitsPerCase}/cs` : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-3">
                  <label className="text-[11px] font-bold text-slate-300 block mb-1">
                    Barcode / SKU
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newLineSku}
                      onChange={(e) => {
                        const val = e.target.value;
                        setNewLineSku(val);
                        const match = findCatalogItem(val);
                        if (match) {
                          if (!newLineName) setNewLineName(match.name);
                          if (!newLineVendorSku && match.vendorSku) setNewLineVendorSku(match.vendorSku);
                          if (!newLineCost && match.cost !== undefined) setNewLineCost(String(match.cost));
                          const hasCasePack = match.unitsPerCase && match.unitsPerCase > 0;
                          setNewLineUnitsPerCase(hasCasePack ? String(match.unitsPerCase) : '');
                          if (hasCasePack && match.unitsPerCase && match.unitsPerCase > 1) {
                            const existingCases = parseInt(newLineCases, 10);
                            const effectiveCases =
                              !isNaN(existingCases) && existingCases > 0 ? existingCases : 1;
                            setNewLineCases(String(effectiveCases));
                            setNewLineExpectedQty(String(effectiveCases * match.unitsPerCase));
                          } else if (isCaseBarcodeMatch(val, match)) {
                            setNewLineCases('1');
                            if (hasCasePack) {
                              setNewLineExpectedQty(String(match.unitsPerCase));
                            } else {
                              setCasePackPromptInput('');
                              setCasePackPrompt({ cases: 1, autoAddLine: false });
                              setTimeout(() => {
                                casePackInputRef.current?.focus({ preventScroll: true });
                              }, 40);
                            }
                          }
                        } else {
                          setNewLineUnitsPerCase('');
                        }
                      }}
                      placeholder="Scan/type SKU or Case Barcode"
                      className="flex-1 min-w-0 px-2.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono font-bold text-amber-400 focus:outline-none focus:border-amber-400"
                    />
                  </div>
                </div>

                <div className="sm:col-span-3">
                  <label className="text-[11px] font-bold text-blue-400 block mb-1">
                    Vendor SKU
                  </label>
                  <input
                    type="text"
                    value={newLineVendorSku}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNewLineVendorSku(val);
                      const match = findCatalogItem(val);
                      if (match) {
                        if (!newLineSku) setNewLineSku(match.sku);
                        if (!newLineName) setNewLineName(match.name);
                        if (!newLineCost && match.cost !== undefined) setNewLineCost(String(match.cost));
                        const hasCasePack = Boolean(match.unitsPerCase && match.unitsPerCase > 0);
                        setNewLineUnitsPerCase(
                          hasCasePack ? String(match.unitsPerCase) : ''
                        );
                        if (hasCasePack && match.unitsPerCase && match.unitsPerCase > 1) {
                          const existingCases = parseInt(newLineCases, 10);
                          const effectiveCases =
                            !isNaN(existingCases) && existingCases > 0 ? existingCases : 1;
                          setNewLineCases(String(effectiveCases));
                          setNewLineExpectedQty(String(effectiveCases * match.unitsPerCase));
                        }
                      }
                    }}
                    placeholder="Vendor SKU"
                    className="w-full px-2.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono font-bold text-blue-400 focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div className="sm:col-span-6">
                  <label className="text-[11px] font-bold text-slate-300 block mb-1">
                    Product Name *
                  </label>
                  <input
                    type="text"
                    value={newLineName}
                    onChange={(e) => setNewLineName(e.target.value)}
                    placeholder="Product description"
                    className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white focus:outline-none focus:border-amber-400"
                  />
                </div>
              </div>

              {/* Units (left-justified) and Cases (right-justified) on the same line with +/- buttons */}
              <div className="flex items-end justify-between gap-3 w-full pt-1">
                <div className="flex flex-col items-start">
                  <label className="text-[11px] font-bold text-slate-300 block mb-1 text-left">
                    Total Units
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        const currentUnits = parseInt(newLineExpectedQty, 10) || 0;
                        const nextUnits = Math.max(0, currentUnits - 1);
                        setNewLineExpectedQty(String(nextUnits));
                        const effectiveUpc = getEffectiveNewLineUnitsPerCase();
                        if (effectiveUpc && effectiveUpc > 0) {
                          setNewLineCases(String(Math.floor(nextUnits / effectiveUpc)));
                        }
                      }}
                      className="w-9 h-[38px] rounded-xl bg-slate-950 hover:bg-slate-800 active:scale-95 border border-slate-700 text-slate-200 flex items-center justify-center cursor-pointer shrink-0"
                      title="Decrease units"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={newLineExpectedQty}
                      onChange={(e) => {
                        setNewLineExpectedQty(e.target.value);
                        const units = parseInt(e.target.value, 10);
                        const effectiveUpc = getEffectiveNewLineUnitsPerCase();
                        if (!isNaN(units) && effectiveUpc && effectiveUpc > 0) {
                          setNewLineCases(String(Math.floor(units / effectiveUpc)));
                        }
                      }}
                      onFocus={(e) => e.target.select()}
                      className="w-20 px-2.5 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono font-bold text-white text-center focus:outline-none focus:border-amber-400"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        const currentUnits = parseInt(newLineExpectedQty, 10) || 0;
                        const nextUnits = currentUnits + 1;
                        setNewLineExpectedQty(String(nextUnits));
                        const effectiveUpc = getEffectiveNewLineUnitsPerCase();
                        if (effectiveUpc && effectiveUpc > 0) {
                          setNewLineCases(String(Math.floor(nextUnits / effectiveUpc)));
                        }
                      }}
                      className="w-9 h-[38px] rounded-xl bg-slate-950 hover:bg-slate-800 active:scale-95 border border-slate-700 text-slate-200 flex items-center justify-center cursor-pointer shrink-0"
                      title="Increase units"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-col items-end">
                  <label
                    className="text-[11px] font-bold text-amber-300 block mb-1 text-right"
                    title="Number of cases"
                  >
                    Cases
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        const currentCases = parseInt(newLineCases, 10) || 0;
                        const nextCases = Math.max(0, currentCases - 1);
                        setNewLineCases(nextCases > 0 ? String(nextCases) : '0');
                        const effectiveUpc = getEffectiveNewLineUnitsPerCase();
                        if (effectiveUpc && effectiveUpc > 0) {
                          setNewLineExpectedQty(String(nextCases * effectiveUpc));
                        }
                      }}
                      className="w-9 h-[38px] rounded-xl bg-slate-950 hover:bg-slate-800 active:scale-95 border border-slate-700 text-amber-300 flex items-center justify-center cursor-pointer shrink-0"
                      title="Decrease cases"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={newLineCases}
                      onChange={(e) => {
                        const val = e.target.value;
                        setNewLineCases(val);
                        const cs = parseInt(val, 10);
                        const effectiveUpc = getEffectiveNewLineUnitsPerCase();
                        if (!isNaN(cs) && cs >= 0 && effectiveUpc && effectiveUpc > 0) {
                          setNewLineExpectedQty(String(cs * effectiveUpc));
                        }
                      }}
                      onBlur={(e) => {
                        const cs = parseInt(e.target.value, 10);
                        const effectiveUpc = getEffectiveNewLineUnitsPerCase();
                        if (!isNaN(cs) && cs > 0 && (!effectiveUpc || effectiveUpc <= 0)) {
                          setCasePackPromptInput('');
                          setCasePackPrompt({ cases: cs, autoAddLine: false });
                          setTimeout(() => {
                            casePackInputRef.current?.focus({ preventScroll: true });
                          }, 40);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const cs = parseInt(newLineCases, 10);
                          const effectiveUpc = getEffectiveNewLineUnitsPerCase();
                          if (!isNaN(cs) && cs > 0 && (!effectiveUpc || effectiveUpc <= 0)) {
                            e.preventDefault();
                            setCasePackPromptInput('');
                            setCasePackPrompt({ cases: cs, autoAddLine: false });
                            setTimeout(() => {
                              casePackInputRef.current?.focus({ preventScroll: true });
                            }, 40);
                          }
                        }
                      }}
                      placeholder="0"
                      className="w-16 px-2 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono font-bold text-amber-300 text-center focus:outline-none focus:border-amber-400"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        const currentCases = parseInt(newLineCases, 10) || 0;
                        const nextCases = currentCases + 1;
                        setNewLineCases(String(nextCases));
                        const effectiveUpc = getEffectiveNewLineUnitsPerCase();
                        if (effectiveUpc && effectiveUpc > 0) {
                          setNewLineExpectedQty(String(nextCases * effectiveUpc));
                        } else {
                          setCasePackPromptInput('');
                          setCasePackPrompt({ cases: nextCases, autoAddLine: false });
                          setTimeout(() => {
                            casePackInputRef.current?.focus({ preventScroll: true });
                          }, 40);
                        }
                      }}
                      className="w-9 h-[38px] rounded-xl bg-slate-950 hover:bg-slate-800 active:scale-95 border border-slate-700 text-amber-300 flex items-center justify-center cursor-pointer shrink-0"
                      title="Increase cases"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-4">
                  <label className="text-[11px] font-bold text-slate-300 block mb-1">
                    Cost ($)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={newLineCost}
                    onChange={(e) => setNewLineCost(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-2.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div className="sm:col-span-8">
                  <button
                    type="button"
                    onClick={() => handleAddLineToInvoice()}
                    className="w-full py-2.5 min-h-[42px] rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
                    title="Add Line Item"
                  >
                    <Plus className="w-4 h-4 stroke-[2.5]" />
                    <span>Add Line Item</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            /* CSV / Excel Invoice Import */
            <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-amber-400 block">
                  Import Invoice Line Items from CSV (.csv) or Excel (.xls / .xlsx)
                </span>
                <button
                  type="button"
                  onClick={handleDownloadSampleInvoiceCsv}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-400 border border-slate-700 text-xs font-bold flex items-center gap-1.5 w-fit cursor-pointer transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Sample CSV Template</span>
                </button>
              </div>

              {!parsedImportData ? (
                <div
                  onClick={() => !isImportingFile && fileInputRef.current?.click()}
                  className="border-2 border-dashed border-slate-700 hover:border-amber-400 rounded-2xl p-8 text-center cursor-pointer bg-slate-950/60 transition-colors space-y-2"
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,.xls,.xlsx,.xlsm,.tsv,.txt"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files && e.target.files[0]) {
                        handleInvoiceFileUpload(e.target.files[0]);
                        e.target.value = '';
                      }
                    }}
                  />
                  <div className="flex items-center justify-center gap-2">
                    <FileSpreadsheet className="w-9 h-9 text-sky-400" />
                  </div>
                  <p className="text-sm font-bold text-white">
                    Click to select an Invoice <span className="text-amber-400">.CSV</span>,{' '}
                    <span className="text-amber-400">.XLS</span>, or{' '}
                    <span className="text-amber-400">.XLSX</span> file
                  </p>
                  <p className="text-xs text-slate-400">
                    Automatically extracts <strong className="text-amber-300">Invoice / PO #</strong>,{' '}
                    <strong className="text-amber-300">Vendor</strong>, and matches products by{' '}
                    <strong className="text-blue-400">Vendor SKU</strong> only, plus Product Name, Expected Invoice Qty, and Unit Cost
                  </p>
                </div>
              ) : (
                importMapping && (
                  <div className="space-y-4 bg-slate-950 p-4 rounded-2xl border border-slate-800">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-mono font-bold text-emerald-400">
                        {parsedImportData.rows.length} rows detected — Verify Column Mapping
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setParsedImportData(null);
                          setImportMapping(null);
                        }}
                        className="text-xs text-amber-400 hover:underline cursor-pointer"
                      >
                        Change File
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="text-[11px] font-bold text-blue-400 block mb-1">
                          Vendor SKU Column (Matches Products) *
                        </label>
                        <select
                          value={importMapping.vendorSkuCol}
                          onChange={(e) =>
                            setImportMapping({
                              ...importMapping,
                              vendorSkuCol: parseInt(e.target.value, 10),
                            })
                          }
                          className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-white"
                        >
                          <option value={-1}>-- Select Vendor SKU Column --</option>
                          {parsedImportData.headers.map((h, idx) => (
                            <option key={idx} value={idx}>
                              Col {idx + 1}: {h}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="text-[11px] font-bold text-slate-300 block mb-1">
                          Product Name Column
                        </label>
                        <select
                          value={importMapping.nameCol}
                          onChange={(e) =>
                            setImportMapping({
                              ...importMapping,
                              nameCol: parseInt(e.target.value, 10),
                            })
                          }
                          className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-white"
                        >
                          <option value={-1}>-- Lookup from Catalog --</option>
                          {parsedImportData.headers.map((h, idx) => (
                            <option key={idx} value={idx}>
                              Col {idx + 1}: {h}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="text-[11px] font-bold text-emerald-400 block mb-1">
                          Invoice Quantity Column *
                        </label>
                        <select
                          value={importMapping.expectedCol}
                          onChange={(e) =>
                            setImportMapping({
                              ...importMapping,
                              expectedCol: parseInt(e.target.value, 10),
                            })
                          }
                          className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-white"
                        >
                          <option value={-1}>-- Default to 1 --</option>
                          {parsedImportData.headers.map((h, idx) => (
                            <option key={idx} value={idx}>
                              Col {idx + 1}: {h}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="text-[11px] font-bold text-slate-300 block mb-1">
                          Vendor Name Column
                        </label>
                        <select
                          value={importMapping.vendorCol}
                          onChange={(e) =>
                            setImportMapping({
                              ...importMapping,
                              vendorCol: parseInt(e.target.value, 10),
                            })
                          }
                          className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-white"
                        >
                          <option value={-1}>-- Optional --</option>
                          {parsedImportData.headers.map((h, idx) => (
                            <option key={idx} value={idx}>
                              Col {idx + 1}: {h}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="text-[11px] font-bold text-slate-300 block mb-1">
                          Unit Cost ($) Column
                        </label>
                        <select
                          value={importMapping.costCol}
                          onChange={(e) =>
                            setImportMapping({
                              ...importMapping,
                              costCol: parseInt(e.target.value, 10),
                            })
                          }
                          className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-white"
                        >
                          <option value={-1}>-- Optional --</option>
                          {parsedImportData.headers.map((h, idx) => (
                            <option key={idx} value={idx}>
                              Col {idx + 1}: {h}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleApplyImportedInvoiceRows}
                      className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <Check className="w-4 h-4 stroke-[2.5]" />
                      <span>Load {parsedImportData.rows.length} Rows into Invoice</span>
                    </button>
                  </div>
                )
              )}
            </div>
          )}

          {/* Invoice Line Items Preview & Editor */}
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-bold uppercase tracking-wider text-white">
                Invoice Line Items ({invoiceLines.length})
              </span>
              <span className="text-xs font-mono text-slate-400">
                Total Expected Units:{' '}
                <strong className="text-amber-400">
                  {invoiceLines.reduce((s, l) => s + l.expectedInvoiceQty, 0)}
                </strong>
              </span>
            </div>

            {invoiceLines.length === 0 ? (
              <div className="p-6 rounded-2xl bg-slate-950/60 border border-slate-800/80 text-center text-xs text-slate-400">
                No items added to this invoice yet. Add items manually above or import from a CSV/Excel file.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80 border border-slate-800 rounded-2xl overflow-hidden bg-slate-950/50">
                {sortedInvoiceLines.map((line) => (
                  <div
                    key={line.id}
                    className="p-3 sm:p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 overflow-hidden"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono font-bold text-xs text-amber-400">
                          {line.sku}
                        </span>
                        {line.vendorSku && (
                          <>
                            <span className="text-slate-600">·</span>
                            <span className="font-mono text-[11px] text-slate-300">
                              {line.vendorSku}
                            </span>
                          </>
                        )}
                      </div>
                      <div
                        className="text-sm font-bold text-white mt-0.5 line-clamp-2 break-words [overflow-wrap:anywhere] leading-snug"
                        title={line.name}
                      >
                        {toTitleCase(line.name)}
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2.5 shrink-0 w-full sm:w-auto">
                      <div className="flex items-end justify-between gap-3 w-full sm:w-auto">
                        {/* Left-justified: Units (Expected Qty) with +/- */}
                        <div className="flex flex-col items-start">
                          <label className="text-[10px] font-mono uppercase text-slate-400 block mb-1 text-left">
                            Units
                          </label>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                soundFx.playKeyClick();
                                const nextVal = Math.max(0, line.expectedInvoiceQty - 1);
                                setInvoiceLines((prev) =>
                                  prev.map((l) =>
                                    l.id === line.id ? { ...l, expectedInvoiceQty: nextVal } : l
                                  )
                                );
                              }}
                              className="w-7 h-8 rounded-lg bg-slate-900 hover:bg-slate-800 active:scale-95 border border-slate-700 text-slate-200 flex items-center justify-center cursor-pointer shrink-0"
                              title="Decrease units"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <input
                              type="number"
                              min="0"
                              step="1"
                              value={line.expectedInvoiceQty}
                              onChange={(e) => {
                                const val = Math.max(0, parseInt(e.target.value, 10) || 0);
                                setInvoiceLines((prev) =>
                                  prev.map((l) =>
                                    l.id === line.id ? { ...l, expectedInvoiceQty: val } : l
                                  )
                                );
                              }}
                              onFocus={(e) => e.target.select()}
                              className="w-16 px-2 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono font-bold text-white text-center"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                soundFx.playKeyClick();
                                const nextVal = line.expectedInvoiceQty + 1;
                                setInvoiceLines((prev) =>
                                  prev.map((l) =>
                                    l.id === line.id ? { ...l, expectedInvoiceQty: nextVal } : l
                                  )
                                );
                              }}
                              className="w-7 h-8 rounded-lg bg-slate-900 hover:bg-slate-800 active:scale-95 border border-slate-700 text-slate-200 flex items-center justify-center cursor-pointer shrink-0"
                              title="Increase units"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                        </div>

                        {/* Right-justified: Cases with +/- */}
                        {line.unitsPerCase && line.unitsPerCase > 1 && (
                          <div className="flex flex-col items-end">
                            <label className="text-[10px] font-mono uppercase text-amber-300 block mb-1 text-right">
                              Cases (×{line.unitsPerCase})
                            </label>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  soundFx.playKeyClick();
                                  const curCases = Math.floor(
                                    line.expectedInvoiceQty / (line.unitsPerCase || 1)
                                  );
                                  const nextCases = Math.max(0, curCases - 1);
                                  const nextUnits = nextCases * (line.unitsPerCase || 1);
                                  setInvoiceLines((prev) =>
                                    prev.map((l) =>
                                      l.id === line.id ? { ...l, expectedInvoiceQty: nextUnits } : l
                                    )
                                  );
                                }}
                                className="w-7 h-8 rounded-lg bg-slate-900 hover:bg-slate-800 active:scale-95 border border-amber-500/40 text-amber-300 flex items-center justify-center cursor-pointer shrink-0"
                                title="Decrease cases"
                              >
                                <Minus className="w-3 h-3" />
                              </button>
                              <input
                                type="number"
                                min="0"
                                step="1"
                                value={Math.floor(line.expectedInvoiceQty / line.unitsPerCase)}
                                onChange={(e) => {
                                  const casesVal = Math.max(0, parseInt(e.target.value, 10) || 0);
                                  const nextUnits = casesVal * (line.unitsPerCase || 1);
                                  setInvoiceLines((prev) =>
                                    prev.map((l) =>
                                      l.id === line.id ? { ...l, expectedInvoiceQty: nextUnits } : l
                                    )
                                  );
                                }}
                                onFocus={(e) => e.target.select()}
                                className="w-14 px-2 py-1.5 bg-slate-900 border border-amber-500/40 rounded-xl text-xs font-mono font-bold text-amber-300 text-center"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  soundFx.playKeyClick();
                                  const curCases = Math.floor(
                                    line.expectedInvoiceQty / (line.unitsPerCase || 1)
                                  );
                                  const nextCases = curCases + 1;
                                  const nextUnits = nextCases * (line.unitsPerCase || 1);
                                  setInvoiceLines((prev) =>
                                    prev.map((l) =>
                                      l.id === line.id ? { ...l, expectedInvoiceQty: nextUnits } : l
                                    )
                                  );
                                }}
                                className="w-7 h-8 rounded-lg bg-slate-900 hover:bg-slate-800 active:scale-95 border border-amber-500/40 text-amber-300 flex items-center justify-center cursor-pointer shrink-0"
                                title="Increase cases"
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="flex items-end justify-end gap-2">
                        <div>
                          <label className="text-[10px] font-mono uppercase text-slate-400 block mb-1">
                            Cost ($)
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={line.cost !== undefined ? line.cost : ''}
                            onChange={(e) => {
                              const raw = e.target.value;
                              const num = raw === '' ? undefined : parseFloat(raw);
                              setInvoiceLines((prev) =>
                                prev.map((l) =>
                                  l.id === line.id
                                    ? { ...l, cost: num !== undefined && !isNaN(num) ? num : undefined }
                                    : l
                                )
                              );
                            }}
                            placeholder="0.00"
                            className="w-24 px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono text-white text-center"
                          />
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            setInvoiceLines((prev) => prev.filter((l) => l.id !== line.id))
                          }
                          className="h-8 w-8 rounded-xl bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 flex items-center justify-center cursor-pointer"
                          title="Remove line item"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Sticky Footer to Save Invoice or Save & Receive Immediately */}
          <footer
            className="fixed bottom-0 left-0 right-0 z-30 border-t border-slate-800 bg-slate-900/95 backdrop-blur px-3.5 sm:px-4 py-2.5 sm:py-3"
            style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
          >
            <div className="max-w-5xl mx-auto grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => handleSaveInvoice(false)}
                className="py-2.5 sm:py-3 px-3 sm:px-4 min-h-[44px] rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs sm:text-sm border border-slate-700 flex items-center justify-center gap-1.5 sm:gap-2 cursor-pointer"
              >
                <FilePlus2 className="w-4 h-4 text-amber-400 shrink-0" />
                <span>Save Invoice to Queue</span>
              </button>

              <button
                type="button"
                onClick={() => handleSaveInvoice(true)}
                className="py-2.5 sm:py-3 px-3 sm:px-4 min-h-[44px] rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs sm:text-sm shadow-lg shadow-amber-500/20 flex items-center justify-center gap-1.5 sm:gap-2 cursor-pointer"
              >
                <PackageCheck className="w-4 h-4 stroke-[2.5] shrink-0" />
                <span>Save &amp; Receive Now</span>
              </button>
            </div>
          </footer>
        </main>
      )}

      {/* =====================================================================
          VIEW 3A: COUNTING-STYLE RECEIVING SCANNER & NUMBER PAD VIEW
         ===================================================================== */}
      {isScannerViewActive && activeReceipt && (
        <div className="flex-1 min-h-0 flex flex-col justify-start gap-1.5 sm:gap-2 w-full max-w-xl mx-auto px-2.5 sm:px-3 pb-2 sm:pb-3 overflow-hidden">
          {/* 1. Compact Active Invoice Status Indicator Line */}
          <div className="mt-1 shrink-0 flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg border bg-slate-900/90 border-slate-800/80 text-[11px] font-mono text-slate-300">
            <div className="flex items-center gap-1.5 min-w-0 truncate">
              <Truck className="w-3 h-3 text-amber-400 shrink-0" />
              <span className="font-semibold text-slate-400 shrink-0">Vendor:</span>
              <strong className="font-bold text-white truncate">
                {activeReceipt.vendorName || 'Unassigned'}
              </strong>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span>
                SKUs: <strong className="text-white">{activeReceiptStats.totalLines}</strong>
              </span>
              {activeReceiptStats.totalExpected > 0 && (
                <span>
                  Exp: <strong className="text-slate-200">{activeReceiptStats.totalExpected}</strong>
                </span>
              )}
              <span>
                Rcv:{' '}
                <strong className="text-emerald-400">+{activeReceiptStats.totalReceived}</strong>
              </span>
            </div>
          </div>

          {/* 2. Sticky Barcode & Search Entry Field */}
          <div className="relative z-30 bg-slate-950/95 backdrop-blur-md pb-0.5 shrink-0">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (scannerSearchInput.trim()) {
                  handleReceiveScannerBarcode(scannerSearchInput);
                }
              }}
              className="relative flex items-center gap-1.5"
            >
              <div className="relative flex-1">
                <Scan className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-amber-400" />
                <input
                  ref={scannerBarcodeInputRef}
                  data-scanner-input="true"
                  type="text"
                  value={scannerSearchInput}
                  onChange={(e) => setScannerSearchInput(e.target.value)}
                  placeholder="Scan item or case barcode, or search SKU / Name..."
                  className="w-full pl-9 pr-8 py-2.5 bg-slate-900 border border-slate-700/80 rounded-xl text-base sm:text-sm font-mono text-white placeholder-slate-500 focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck="false"
                />
                {scannerSearchInput && (
                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      setScannerSearchInput('');
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-0.5 cursor-pointer"
                    title="Clear search"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <ScannerKeyboardButton
                inputRef={scannerBarcodeInputRef}
                label="Receive Stock Scanner / Search"
                placeholder="Scan item or case barcode, or search SKU / Name..."
              />
            </form>

            {/* Live Matching Suggestions while typing */}
            {scannerSearchInput.trim().length > 0 && receiveScannerSuggestions.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1 z-40 bg-slate-900 border border-slate-700 rounded-xl shadow-2xl overflow-hidden divide-y divide-slate-800/80 max-h-48 overflow-y-auto">
                {receiveScannerSuggestions.map((sug) => (
                  <button
                    key={sug.id}
                    type="button"
                    onClick={() => {
                      closeKeyboard();
                      if (sug.isOnInvoice && sug.lineId) {
                        soundFx.playScanSuccess();
                        setActiveScannerLineId(sug.lineId);
                        setLastScannedLineId(sug.lineId);
                        setScannerSearchInput('');
                        scannerBarcodeInputRef.current?.blur();
                        triggerScannerHighlight('scanned');
                      } else {
                        handleReceiveScannerBarcode(sug.sku);
                      }
                    }}
                    className="w-full px-3 py-2 text-left hover:bg-slate-800/90 active:bg-slate-800 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs font-bold text-amber-400 truncate">
                          {sug.sku}
                        </span>
                        {sug.vendorSku && (
                          <span className="font-mono text-[10px] text-slate-400 truncate">
                            ({sug.vendorSku})
                          </span>
                        )}
                      </div>
                      <p
                        className="text-xs font-semibold text-white line-clamp-2 break-words [overflow-wrap:anywhere] leading-snug"
                        title={sug.name}
                      >
                        {toTitleCase(sug.name)}
                      </p>
                    </div>
                    <span className="text-[11px] font-mono text-slate-300 bg-slate-950 px-2 py-0.5 rounded-lg border border-slate-800 shrink-0">
                      {sug.isOnInvoice ? (
                        <>
                          Rcv: <strong className="text-emerald-400">{sug.receivedQty}</strong>
                          {sug.expectedInvoiceQty > 0 ? ` / ${sug.expectedInvoiceQty}` : ''}
                        </>
                      ) : (
                        <strong className="text-amber-400">+ Select</strong>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 3. Scanned Item Barcode & Name Card */}
          <div
            className={`p-2.5 sm:p-3 rounded-2xl shrink-0 shadow-md transition-colors duration-200 border overflow-hidden ${
              scannerHighlight?.type === 'saved'
                ? 'bg-emerald-950/25 border-emerald-500/70'
                : scannerHighlight?.type === 'scanned'
                ? 'bg-slate-900 border-amber-400/70'
                : 'bg-slate-900/90 border-slate-800'
            }`}
          >
            {activeScannerLine ? (
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <div className="flex items-center gap-2 min-w-0 flex-1 flex-wrap">
                    <span className="font-mono text-sm font-extrabold text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2.5 py-1 rounded-lg tracking-wide shrink-0 inline-flex items-center">
                      {activeScannerLine.sku}
                    </span>
                    {(activeScannerLine.caseBarcode || activeScannerCatalogItem?.caseBarcode) && (
                      <span
                        className="font-mono text-[11px] font-bold text-amber-300 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-lg truncate"
                        title={`Case Barcode: ${
                          activeScannerLine.caseBarcode || activeScannerCatalogItem?.caseBarcode
                        }${activeScannerUnitsPerCase ? ` (${activeScannerUnitsPerCase} units/case)` : ''}`}
                      >
                        Case: {activeScannerLine.caseBarcode || activeScannerCatalogItem?.caseBarcode}
                        {activeScannerUnitsPerCase ? ` (×${activeScannerUnitsPerCase})` : ''}
                      </span>
                    )}
                    {activeScannerCatalogItem?.size && (
                      <span className="font-mono text-xs font-bold text-sky-300 bg-slate-950/80 border border-slate-700/80 px-2 py-1 rounded-lg truncate">
                        {activeScannerCatalogItem.size}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-mono border transition-all duration-200 ${
                        scannerHighlight?.type === 'saved'
                          ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300 ring-1 ring-emerald-400/30'
                          : 'bg-slate-950/80 border-slate-700/80 text-slate-300'
                      }`}
                    >
                      {scannerHighlight?.type === 'saved' && (
                        <Check className="w-3.5 h-3.5 text-emerald-400 stroke-[2.75] shrink-0" />
                      )}
                      <span className="text-slate-400">Received:</span>
                      <strong
                        className={`text-sm font-bold ${
                          scannerHighlight?.type === 'saved' ? 'text-emerald-300' : 'text-white'
                        }`}
                      >
                        {activeScannerLine.receivedQty}
                      </strong>
                      {activeScannerLine.expectedInvoiceQty > 0 && (
                        <span className="text-slate-500">
                          / {activeScannerLine.expectedInvoiceQty}
                        </span>
                      )}
                    </span>
                  </div>
                </div>

                <h2
                  className="text-base sm:text-lg font-bold text-white leading-tight line-clamp-2 break-words [overflow-wrap:anywhere]"
                  title={activeScannerLine.name}
                >
                  {toTitleCase(activeScannerLine.name)}
                </h2>

                {receiveCaseScanBanner && (
                  <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
                    <div className="px-4 py-3.5 rounded-2xl bg-slate-900/95 border border-emerald-500/50 shadow-2xl shadow-black/80 backdrop-blur-md text-xs font-mono font-bold text-emerald-200 flex items-center gap-2.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span className="leading-snug">{receiveCaseScanBanner}</span>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="py-2 text-center text-slate-400 text-xs">
                Scan a product barcode or search SKU above to begin receiving
              </div>
            )}
          </div>

          {/* 4. Number Pad with Case Button Replacing 00 (Fills Remaining Viewport Without Scrolling) */}
          <div className="flex-1 min-h-0 flex flex-col">
            <NumberPad
              currentCount={activeScannerLine?.receivedQty || 0}
              expectedCount={activeScannerLine?.expectedInvoiceQty || 0}
              itemName={toTitleCase(activeScannerLine?.name)}
              itemSku={activeScannerLine?.sku}
              scanResetKey={scannerHighlight?.id}
              unitsPerCase={activeScannerUnitsPerCase}
              showCaseButton={true}
              addModeLabel="Add to Received"
              setModeLabel="Set Received"
              totalLabel="Received:"
              confirmLabel="CONFIRM RECEIVED"
              savedLabel="RECEIVED SAVED"
              showVarianceBadge={Boolean(
                activeScannerLine && activeScannerLine.expectedInvoiceQty > 0
              )}
              disabled={!activeScannerLine}
              onBarcodeDetected={handleReceiveScannerBarcode}
              onConfirm={(finalCount: number, _mode: CountEntryMode, enteredVal: number) => {
                if (enteredVal > 9999 || finalCount > 9999) {
                  handleReceiveScannerBarcode(
                    String(enteredVal > 9999 ? enteredVal : finalCount)
                  );
                  return;
                }
                if (!activeScannerLine) return;
                handleSetLineReceivedQty(activeScannerLine.id, finalCount);
                triggerScannerHighlight('saved');
              }}
              onRequestUnitsPerCase={(enteredCases: number, mode: CountEntryMode) => {
                if (!activeScannerLine) return;
                setScannerCasePackPromptInput('');
                setScannerCasePackPrompt({
                  lineId: activeScannerLine.id,
                  lineSku: activeScannerLine.sku,
                  lineName: activeScannerLine.name,
                  cases: enteredCases,
                  mode,
                });
                window.setTimeout(() => {
                  scannerCasePackInputRef.current?.focus({ preventScroll: true });
                }, 40);
              }}
            />
          </div>
        </div>
      )}

      {/* =====================================================================
          VIEW 3: RECEIVE (AGAINST INVOICE OR AD-HOC, SCAN + MANUAL QTY)
         ===================================================================== */}
      {view === 'receive' && !isScannerViewActive && (
        <main className="flex-1 max-w-5xl w-full mx-auto px-3.5 sm:px-6 pt-4 pb-44 sm:pb-32 space-y-4">
          {!activeReceipt ? (
            /* Step 1: Choose Ad-Hoc Receipt OR Select a Pending Invoice */
            <div className="space-y-5">
              {/* Ad-Hoc Receipt Card */}
              <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-4">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
                    <Scan className="w-6 h-6" />
                  </div>
                  <div>
                    <h2 className="text-base sm:text-lg font-extrabold text-white">
                      Receive Ad-Hoc Delivery (Without an Invoice)
                    </h2>
                    <p className="text-[12px] text-slate-400">
                      Scan items or enter quantities manually to add received stock directly to your catalog
                    </p>
                  </div>
                </div>

                {adHocError && (
                  <div className="p-3 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center gap-2 text-xs text-rose-300">
                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>{adHocError}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-bold text-slate-300 flex items-center gap-1.5 mb-1">
                      <Truck className="w-3.5 h-3.5 text-amber-400" />
                      <span>Vendor / Supplier *</span>
                    </label>
                    {!isCustomAdHocVendor ? (
                      <div className="relative">
                        <select
                          value={adHocVendor || ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (adHocError) setAdHocError(null);
                            if (val === '__custom__') {
                              setIsCustomAdHocVendor(true);
                              setAdHocVendor('');
                              setTimeout(() => {
                                customAdHocVendorRef.current?.focus({ preventScroll: true });
                              }, 40);
                            } else {
                              setAdHocVendor(val);
                            }
                          }}
                          className="w-full appearance-none px-3.5 py-2.5 pr-9 bg-slate-950 border border-slate-700 rounded-xl text-xs font-semibold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                        >
                          <option value="">-- Select Vendor / Supplier * --</option>
                          {existingVendors.map((v) => (
                            <option key={`adhoc-vendor-${v}`} value={v}>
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
                          ref={customAdHocVendorRef}
                          type="text"
                          value={adHocVendor}
                          onChange={(e) => {
                            setAdHocVendor(e.target.value);
                            if (adHocError) setAdHocError(null);
                          }}
                          placeholder="Type new vendor (e.g. Acme Supply Co.)..."
                          className="flex-1 px-3.5 py-2.5 bg-slate-950 border border-amber-500/60 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                          autoComplete="off"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (adHocVendor.trim()) {
                              saveCustomVendor(adHocVendor.trim());
                            }
                            setIsCustomAdHocVendor(false);
                          }}
                          className="px-3 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shrink-0 cursor-pointer"
                          title="Confirm custom vendor"
                        >
                          Done
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsCustomAdHocVendor(false)}
                          className="px-2.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs shrink-0 cursor-pointer"
                          title="Back to vendor dropdown"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                  <div>
                    <label className="text-xs font-bold text-slate-300 flex items-center gap-1.5 mb-1">
                      <Hash className="w-3.5 h-3.5 text-amber-400" />
                      <span>Reference / Packing Slip # (Optional)</span>
                    </label>
                    <input
                      type="text"
                      value={adHocRefNumber}
                      onChange={(e) => setAdHocRefNumber(e.target.value)}
                      placeholder="Auto-generated with vendor name if left blank"
                      className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                    />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleStartAdHocReceipt}
                  className="w-full py-3.5 min-h-[48px] rounded-2xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-sm shadow-lg shadow-amber-500/20 flex items-center justify-center gap-2 cursor-pointer"
                >
                  <PackageCheck className="w-5 h-5 stroke-[2.5]" />
                  <span>Start Ad-Hoc Stock Receipt</span>
                </button>
              </div>

              {/* Saved Pending Invoices Selector */}
              <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-3.5">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-extrabold text-white uppercase tracking-wider font-mono">
                      Or Receive Against a Pending Invoice ({pendingInvoices.length})
                    </h3>
                    <p className="w-[200px] h-[32px] text-[13px] text-slate-400 mt-0.5">
                      Select a pre-entered invoice to verify and receive line items
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openEnterInvoiceForm()}
                    className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-400 text-xs font-bold border border-slate-700 flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Enter Invoice</span>
                  </button>
                </div>

                {pendingInvoices.length === 0 ? (
                  <p className="text-[13px] text-slate-400 py-4 text-center">
                    No pending invoices saved yet. Start an Ad-Hoc Receipt above or click{' '}
                    <strong className="text-amber-400">Enter Invoice</strong>.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-800 border border-slate-800 rounded-2xl overflow-hidden bg-slate-950/60">
                    {pendingInvoices.map((inv) => (
                      <div
                        key={inv.id}
                        className="p-3.5 flex items-center justify-between gap-3 hover:bg-slate-900/60"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-bold text-sm text-amber-400">
                              {inv.invoiceNumber}
                            </span>
                            {inv.vendorName && (
                              <>
                                <span className="text-slate-600">·</span>
                                <span className="text-xs font-semibold text-white">
                                  {inv.vendorName}
                                </span>
                              </>
                            )}
                          </div>
                          <div className="text-xs font-mono text-slate-400 mt-0.5">
                            {inv.items.length} Line Items · {inv.date}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleSelectInvoiceToReceive(inv)}
                          className="px-4 py-2.5 min-h-[44px] rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5 cursor-pointer shrink-0"
                        >
                          <span>Receive Invoice</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* Step 2: Active Receiving Session (Scan OR Enter Manual Quantity on each Line Item) */
            <div className="space-y-4">
              {receiveError && (
                <div className="p-3.5 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center gap-2.5 text-xs text-rose-300">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{receiveError}</span>
                </div>
              )}

              {/* Receipt Metadata Banner */}
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <span className="font-mono font-extrabold text-sm text-amber-400">
                    {activeReceipt.invoiceNumber}
                  </span>
                  <span className="text-slate-600">·</span>
                  <div className="flex items-center gap-1.5">
                    <Truck className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    {!isCustomActiveVendor ? (
                      <div className="relative">
                        <select
                          value={activeReceipt.vendorName || ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (receiveError) setReceiveError(null);
                            if (val === '__custom__') {
                              setIsCustomActiveVendor(true);
                              setTimeout(() => {
                                customActiveVendorRef.current?.focus({ preventScroll: true });
                              }, 40);
                            } else {
                              updateActiveReceipt({
                                ...activeReceipt,
                                vendorName: val,
                              });
                            }
                          }}
                          className="appearance-none px-2.5 py-1 pr-7 bg-slate-950 border border-slate-700 rounded-lg text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                        >
                          <option value="">-- Select Vendor * --</option>
                          {existingVendors.map((v) => (
                            <option key={`active-vendor-${v}`} value={v}>
                              {v}
                            </option>
                          ))}
                          <option value="__custom__">+ Add New Vendor...</option>
                        </select>
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                      </div>
                    ) : (
                      <div className="flex items-center gap-1">
                        <input
                          ref={customActiveVendorRef}
                          type="text"
                          value={activeReceipt.vendorName || ''}
                          onChange={(e) => {
                            if (receiveError) setReceiveError(null);
                            updateActiveReceipt({
                              ...activeReceipt,
                              vendorName: e.target.value,
                            });
                          }}
                          placeholder="Type new vendor..."
                          className="w-36 px-2.5 py-1 bg-slate-950 border border-amber-500/60 rounded-lg text-xs text-white focus:outline-none focus:border-amber-400"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (activeReceipt.vendorName.trim()) {
                              saveCustomVendor(activeReceipt.vendorName.trim());
                            }
                            setIsCustomActiveVendor(false);
                          }}
                          className="px-2 py-1 rounded-lg bg-amber-500 text-slate-950 font-bold text-[11px] cursor-pointer"
                        >
                          Done
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsCustomActiveVendor(false)}
                          className="p-1 rounded-lg bg-slate-800 text-slate-300 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                  </div>
                  <span className="text-slate-600">·</span>
                  <span className="text-xs font-mono text-slate-400">{activeReceipt.date}</span>
                </div>

                <div className="flex items-center gap-3 text-xs font-mono">
                  <span className="text-slate-400">
                    SKUs: <strong className="text-white">{activeReceiptStats.totalLines}</strong>
                  </span>
                  {activeReceiptStats.totalExpected > 0 && (
                    <span className="text-slate-400">
                      Invoice Qty:{' '}
                      <strong className="text-slate-200">{activeReceiptStats.totalExpected}</strong>
                    </span>
                  )}
                  <span className="text-slate-400">
                    Received:{' '}
                    <strong className="text-emerald-400 text-sm">
                      {activeReceiptStats.totalReceived}
                    </strong>
                  </span>
                </div>
              </div>

              {confirmCompleteReceipt ? (
                /* Step 3: Review Completed Stock to Receive */
                <div className="space-y-4">
                  {/* Review Header Banner */}
                  <div className="bg-emerald-950/30 border border-emerald-500/40 rounded-3xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-lg">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <PackageCheck className="w-5 h-5 text-emerald-400 shrink-0" />
                        <h3 className="text-sm sm:text-base font-extrabold text-white uppercase tracking-wider font-mono">
                          Review Completed Stock to Receive ({completedReviewItems.length})
                        </h3>
                      </div>
                      <p className="text-xs text-slate-300">
                        Review the completed stock items and quantities below, then click{' '}
                        <strong className="text-emerald-400">Receive Stock</strong> to add them to inventory.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setConfirmCompleteReceipt(false);
                      }}
                      className="px-3.5 py-2.5 min-h-[40px] rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                    >
                      <span>← Back to Invoice Items</span>
                    </button>
                  </div>

                  {/* Completed Stock List */}
                  <div className="bg-slate-900 border border-emerald-500/30 rounded-3xl overflow-hidden shadow-xl">
                    <div className="px-4 py-3 border-b border-emerald-500/20 bg-emerald-950/25 flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span className="text-xs font-mono font-bold uppercase tracking-wider text-emerald-300">
                          Completed Stock Ready to Receive ({completedReviewItems.length} SKU
                          {completedReviewItems.length === 1 ? '' : 's'})
                        </span>
                      </div>
                      <span className="text-xs font-mono text-emerald-400 font-bold">
                        Total Adding: +{activeReceiptStats.totalReceived} Units
                        {activeReceiptStats.totalValue > 0
                          ? ` · $${activeReceiptStats.totalValue.toFixed(2)}`
                          : ''}
                      </span>
                    </div>

                    {completedReviewItems.length === 0 ? (
                      <div className="p-8 text-center space-y-3">
                        <AlertCircle className="w-8 h-8 text-amber-400 mx-auto" />
                        <h4 className="text-sm font-bold text-white">
                          No Completed Stock Items Yet
                        </h4>
                        <p className="text-xs text-slate-400 max-w-md mx-auto">
                          None of the line items have a received quantity or have been marked Done yet. Go back to enter received quantities or mark items Done.
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setConfirmCompleteReceipt(false);
                          }}
                          className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <span>← Return to Invoice Line Items</span>
                        </button>
                      </div>
                    ) : (
                      <div className="p-3 sm:p-4 space-y-3 bg-slate-950/40">
                        {completedReviewItems.map((line, idx) => {
                          const catalogMatch = findCatalogItem(line.sku);
                          const effectiveUnitsPerCase =
                            line.unitsPerCase !== undefined
                              ? line.unitsPerCase
                              : catalogMatch?.unitsPerCase;
                          const hasCasePack =
                            effectiveUnitsPerCase !== undefined && effectiveUnitsPerCase > 0;
                          const fullCases = hasCasePack
                            ? Math.floor(line.receivedQty / effectiveUnitsPerCase)
                            : 0;
                          const looseUnits = hasCasePack
                            ? line.receivedQty % effectiveUnitsPerCase
                            : line.receivedQty;

                          const hasExpected = line.expectedInvoiceQty > 0;
                          const diff = line.receivedQty - line.expectedInvoiceQty;

                          let statusText = line.isDone ? 'Completed' : 'Ready to Receive';
                          let statusColor = 'text-emerald-400';
                          if (line.receivedQty > 0) {
                            if (!hasExpected || diff === 0) {
                              statusText = hasExpected ? 'Matched' : 'Ready to Receive';
                              statusColor = 'text-emerald-400';
                            } else if (diff < 0) {
                              statusText = `Partial (${diff})`;
                              statusColor = 'text-amber-400';
                            } else {
                              statusText = `Over (+${diff})`;
                              statusColor = 'text-red-500';
                            }
                          }

                          return (
                            <React.Fragment key={line.id}>
                              {idx > 0 && (
                                <div className="border-t border-slate-700/80 my-1" role="separator" />
                              )}
                              <div className="p-3.5 sm:p-4 rounded-2xl border border-slate-800 bg-slate-900/90 hover:bg-slate-800/50 flex flex-col gap-3 transition-colors overflow-hidden shadow-sm">
                                <div className="min-w-0 w-full space-y-1.5 text-left">
                                  {/* Top Row: Left-justified SKU + Top-Right Done Text */}
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                                      <span className="font-mono font-bold text-xs text-amber-400">
                                        {line.sku}
                                      </span>
                                      {(line.vendorSku || catalogMatch?.vendorSku) && (
                                        <>
                                          <span className="text-slate-600">·</span>
                                          <span className="font-mono text-[11px] text-slate-300">
                                            Vendor SKU: {line.vendorSku || catalogMatch?.vendorSku}
                                          </span>
                                        </>
                                      )}
                                    </div>

                                    <span className="px-2.5 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 font-mono text-xs font-bold text-emerald-300 inline-flex items-center gap-1 shrink-0 ml-auto">
                                      <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                                      <span>Done</span>
                                    </span>
                                  </div>

                                  {/* Item Name directly under SKU, Left-Justified */}
                                  <div
                                    className="text-sm font-bold text-white leading-snug text-left line-clamp-2 break-words [overflow-wrap:anywhere]"
                                    title={line.name}
                                  >
                                    {toTitleCase(line.name)}
                                  </div>

                                  <div className="flex items-center gap-2.5 text-xs font-mono text-slate-400 flex-wrap pt-0.5">
                                    {hasExpected && (
                                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-500/15 border border-sky-400/50 text-xs font-mono font-bold text-sky-300 shadow-sm">
                                        <span>Expected:</span>
                                        <strong className="font-black text-white">
                                          {hasCasePack
                                            ? `${Number(
                                                (line.expectedInvoiceQty / effectiveUnitsPerCase).toFixed(
                                                  2
                                                )
                                              )} cases (${line.expectedInvoiceQty} units)`
                                            : `${line.expectedInvoiceQty} units`}
                                        </strong>
                                      </span>
                                    )}
                                    <span className={`font-bold ${statusColor}`}>{statusText}</span>
                                    {hasCasePack && line.receivedQty > 0 && (
                                      <span className="text-slate-300">
                                        ({fullCases} cs{looseUnits > 0 ? ` + ${looseUnits}` : ''})
                                      </span>
                                    )}
                                    {line.cost !== undefined && line.cost > 0 && (
                                      <span className="text-slate-300">
                                        Cost: ${line.cost.toFixed(2)}/ea · Ext:{' '}
                                        <strong className="text-white">
                                          ${(line.receivedQty * line.cost).toFixed(2)}
                                        </strong>
                                      </span>
                                    )}
                                  </div>
                                </div>

                              {/* Quick Review Quantity Adjustment Controls */}
                              <div className="w-full flex items-end justify-between gap-2 sm:gap-4 pt-2.5 border-t border-slate-800/60">
                                <div className="flex flex-col items-start">
                                  <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-400 font-bold mb-1 text-left">
                                    Adjust Units:
                                  </span>
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        soundFx.playKeyClick();
                                        handleSetLineReceivedQty(line.id, line.receivedQty - 1);
                                      }}
                                      className="h-10 w-9 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 border border-slate-700 flex items-center justify-center cursor-pointer"
                                      title="Decrease units by 1"
                                    >
                                      <Minus className="w-3.5 h-3.5" />
                                    </button>
                                    <input
                                      type="number"
                                      min="0"
                                      step="1"
                                      value={line.receivedQty}
                                      onChange={(e) => {
                                        const val = parseInt(e.target.value, 10);
                                        handleSetLineReceivedQty(line.id, isNaN(val) ? 0 : val);
                                      }}
                                      onFocus={(e) => e.target.select()}
                                      className="w-16 sm:w-20 h-10 px-1.5 bg-slate-950 border border-slate-700 focus:border-amber-400 rounded-xl text-center font-mono text-sm font-black text-emerald-400 focus:outline-none"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => {
                                        soundFx.playKeyClick();
                                        handleSetLineReceivedQty(line.id, line.receivedQty + 1);
                                      }}
                                      className="h-10 w-9 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-amber-400 border border-slate-700 flex items-center justify-center cursor-pointer"
                                      title="Increase units by 1"
                                    >
                                      <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        soundFx.playKeyClick();
                                        setNumpadLineItem(line);
                                      }}
                                      className="h-10 w-9 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 active:scale-95 text-amber-400 border border-amber-500/30 flex items-center justify-center cursor-pointer"
                                      title="Open Touch Keypad"
                                    >
                                      <Calculator className="w-4 h-4" />
                                    </button>
                                  </div>
                                </div>

                                <div className="flex flex-col items-start">
                                  <span className="text-[10px] font-mono uppercase tracking-wider text-amber-400 font-bold mb-1 text-left">
                                    Adjust Cases:
                                  </span>
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={!hasCasePack}
                                      onClick={() => {
                                        if (!hasCasePack) return;
                                        soundFx.playKeyClick();
                                        handleSetLineReceivedQty(
                                          line.id,
                                          line.receivedQty - effectiveUnitsPerCase
                                        );
                                      }}
                                      className="h-10 w-9 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed active:scale-95 text-slate-200 border border-slate-700 flex items-center justify-center cursor-pointer"
                                    >
                                      <Minus className="w-3.5 h-3.5" />
                                    </button>
                                    <input
                                      type="number"
                                      min="0"
                                      step="1"
                                      disabled={!hasCasePack}
                                      value={hasCasePack ? fullCases : ''}
                                      onChange={(e) => {
                                        if (!hasCasePack) return;
                                        const casesVal = Math.max(
                                          0,
                                          parseInt(e.target.value, 10) || 0
                                        );
                                        handleSetLineReceivedQty(
                                          line.id,
                                          casesVal * effectiveUnitsPerCase
                                        );
                                      }}
                                      onFocus={(e) => e.target.select()}
                                      placeholder="—"
                                      className="w-14 sm:w-16 h-10 px-1 bg-slate-950 border border-amber-500/40 focus:border-amber-400 disabled:border-slate-800 disabled:opacity-40 rounded-xl text-center font-mono text-sm font-black text-amber-300 focus:outline-none"
                                    />
                                    <button
                                      type="button"
                                      disabled={!hasCasePack}
                                      onClick={() => {
                                        if (!hasCasePack) return;
                                        soundFx.playKeyClick();
                                        handleSetLineReceivedQty(
                                          line.id,
                                          line.receivedQty + effectiveUnitsPerCase
                                        );
                                      }}
                                      className="h-10 w-9 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed active:scale-95 text-amber-400 border border-slate-700 flex items-center justify-center cursor-pointer"
                                    >
                                      <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                                    </button>
                                  </div>
                                </div>
                              </div>
                              </div>
                            </React.Fragment>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Uncompleted / 0 Qty Items Notice (if any remain on the invoice) */}
                  {uncompletedReviewItems.length > 0 && (
                    <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="text-xs font-mono text-slate-400">
                        <strong className="text-slate-200">
                          {uncompletedReviewItems.length} unreceived line item
                          {uncompletedReviewItems.length === 1 ? '' : 's'}
                        </strong>{' '}
                        have 0 received quantity and will not change stock counts.
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setConfirmCompleteReceipt(false);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-400 border border-slate-700 text-xs font-bold cursor-pointer shrink-0"
                      >
                        Edit Remaining Items
                      </button>
                    </div>
                  )}

                  {/* Sticky Footer for Review Completed Stock Screen */}
                  <footer
                    className="fixed bottom-0 left-0 right-0 z-30 border-t border-slate-800 bg-slate-900/95 backdrop-blur px-4 py-3"
                    style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
                  >
                    <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                      <div className="text-xs font-mono text-slate-300 flex items-center justify-between sm:justify-start gap-3">
                        <span>
                          Completed SKUs:{' '}
                          <strong className="text-white">{completedReviewItems.length}</strong>
                        </span>
                        <span className="text-slate-600">·</span>
                        <span>
                          Total Receiving:{' '}
                          <strong className="text-emerald-400 text-sm">
                            +{activeReceiptStats.totalReceived} Units
                          </strong>
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setConfirmCompleteReceipt(false);
                          }}
                          className="px-4 py-3 min-h-[44px] rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-bold cursor-pointer"
                        >
                          Back to Edit
                        </button>
                        <button
                          type="button"
                          onClick={handleCompleteReceipt}
                          className="flex-1 sm:flex-initial px-6 py-3 min-h-[44px] rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-emerald-500/20"
                        >
                          <PackageCheck className="w-4 h-4 stroke-[2.5]" />
                          <span>
                            Receive Stock (+{activeReceiptStats.totalReceived} Units)
                          </span>
                        </button>
                      </div>
                    </div>
                  </footer>
                </div>
              ) : (
                <>
              {/* Scan Barcode or Search Product Bar */}
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-amber-400 font-bold flex items-center gap-1.5">
                    <Scan className="w-3.5 h-3.5" />
                    <span>Scan Barcode to Receive (+1) or Search Catalog</span>
                  </span>

                  <button
                    type="button"
                    onClick={() => {
                      setUnplannedSku('');
                      setUnplannedName('');
                      setUnplannedVendor(activeReceipt.vendorName || '');
                      setUnplannedVendorSku('');
                      setUnplannedCost('');
                      setUnplannedUnitsPerCase('');
                      setUnplannedCases('');
                      setUnplannedQty('1');
                      setShowAddUnplannedModal(true);
                    }}
                    className="text-xs font-bold text-amber-400 hover:text-amber-300 flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Item Manually</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      data-scanner-input="true"
                      value={scanSearchInput}
                      onChange={(e) => setScanSearchInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && scanSearchInput.trim()) {
                          e.preventDefault();
                          handleReceiveBarcodeScan(scanSearchInput);
                        }
                      }}
                      placeholder="Scan barcode or type SKU / Product Name..."
                      className="w-full pl-10 pr-4 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                      autoComplete="off"
                    />
                  </div>

                  <ScannerKeyboardButton
                    label="Invoice Line Item Scan / Search"
                    placeholder="Scan barcode or type SKU / Product Name..."
                    value={scanSearchInput}
                    onChange={setScanSearchInput}
                    onSubmit={(val) => {
                      if (val.trim()) {
                        handleReceiveBarcodeScan(val);
                      }
                    }}
                  />

                  {scanSearchInput.trim() && (
                    <button
                      type="button"
                      onClick={() => handleReceiveBarcodeScan(scanSearchInput)}
                      className="px-3.5 py-2.5 min-h-[44px] rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs cursor-pointer shrink-0"
                    >
                      Receive
                    </button>
                  )}
                </div>

                {receiveCaseScanBanner && (
                  <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
                    <div className="px-4 py-3.5 rounded-2xl bg-slate-900/95 border border-emerald-500/50 shadow-2xl shadow-black/80 backdrop-blur-md text-xs font-mono font-bold text-emerald-200 flex items-center gap-2.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span className="leading-snug">{receiveCaseScanBanner}</span>
                    </div>
                  </div>
                )}

                {/* Autocomplete Catalog Matches */}
                {receiveSearchMatches.length > 0 && (
                  <div className="bg-slate-950 border border-slate-700 rounded-2xl overflow-hidden divide-y divide-slate-800 shadow-2xl">
                    {receiveSearchMatches.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          closeKeyboard();
                          handleReceiveBarcodeScan(item.sku);
                        }}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-slate-900 flex items-center justify-between gap-2 text-xs cursor-pointer"
                      >
                        <div className="min-w-0 flex-1 line-clamp-2 break-words [overflow-wrap:anywhere]">
                          <span className="font-mono font-bold text-amber-400">{item.sku}</span>
                          <span className="text-slate-600 mx-1.5">·</span>
                          <span className="font-semibold text-white">{toTitleCase(item.name)}</span>
                          {item.vendor && (
                            <>
                              <span className="text-slate-600 mx-1.5">·</span>
                              <span className="text-amber-300/90">{item.vendor}</span>
                            </>
                          )}
                        </div>
                        <span className="text-[11px] font-mono text-emerald-400 font-bold shrink-0">
                          +1 Receive (Stock: {item.expectedQty}
                          {item.unitsPerCase ? ` · ${item.unitsPerCase}/cs` : ''})
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Line Items List with Scan AND Manual Cases + Units Entry on EVERY Line Item */}
              <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
                <div className="px-4 py-3 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between gap-2">
                  <span className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300">
                    Line Items ({pendingActiveReceiptItems.length}) — Enter Units or Cases
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      if (!activeScannerLineId && sortedActiveReceiptItems.length > 0) {
                        setActiveScannerLineId(
                          lastScannedLineId ||
                            (pendingActiveReceiptItems[0]?.id ?? sortedActiveReceiptItems[0].id)
                        );
                      }
                      setIsReceiveScannerOpen(true);
                    }}
                    className="px-3.5 py-1.5 min-h-[36px] rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-black text-xs flex items-center gap-1.5 cursor-pointer shadow-sm shrink-0"
                  >
                    <Scan className="w-3.5 h-3.5 stroke-[2.5]" />
                    <span>Scanner</span>
                  </button>
                </div>

                {activeReceipt.items.length === 0 ? (
                  <div className="p-10 text-center space-y-3">
                    <Scan className="w-10 h-10 text-slate-600 mx-auto" />
                    <h4 className="text-sm font-bold text-white">
                      Ready to Receive Stock
                    </h4>
                    <p className="text-xs text-slate-400 max-w-md mx-auto">
                      Scan any product barcode with your scanner, search your catalog above, or click <strong className="text-amber-400">Add Item Manually</strong> to add line items.
                    </p>
                  </div>
                ) : pendingActiveReceiptItems.length === 0 ? (
                  <div className="p-8 text-center space-y-2">
                    <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto" />
                    <h4 className="text-sm font-bold text-white">
                      All Line Items Marked as Done
                    </h4>
                    <p className="text-xs text-slate-400 max-w-md mx-auto">
                      All {doneActiveReceiptItems.length} product{doneActiveReceiptItems.length === 1 ? '' : 's'} are in the Done list below.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-800/80">
                    {pendingActiveReceiptItems.map((line) => {
                      const catalogMatch = findCatalogItem(line.sku);
                      const effectiveUnitsPerCase =
                        line.unitsPerCase !== undefined
                          ? line.unitsPerCase
                          : catalogMatch?.unitsPerCase;
                      const hasCasePack =
                        effectiveUnitsPerCase !== undefined && effectiveUnitsPerCase > 0;
                      const fullCases = hasCasePack
                        ? Math.floor(line.receivedQty / effectiveUnitsPerCase)
                        : 0;
                      const looseUnits = hasCasePack
                        ? line.receivedQty % effectiveUnitsPerCase
                        : line.receivedQty;

                      const hasExpected = line.expectedInvoiceQty > 0;
                      const diff = line.receivedQty - line.expectedInvoiceQty;
                      const isHighlighted = lastScannedLineId === line.id;

                      let statusText = 'Pending';
                      let statusColor = 'text-slate-500';
                      if (line.receivedQty > 0) {
                        if (!hasExpected || diff === 0) {
                          statusText = hasExpected ? 'Matched' : 'Receiving';
                          statusColor = 'text-emerald-400';
                        } else if (diff < 0) {
                          statusText = `Partial (${diff})`;
                          statusColor = 'text-amber-400';
                        } else {
                          statusText = `Over (+${diff})`;
                          statusColor = 'text-red-500';
                        }
                      }

                      return (
                        <div
                          key={line.id}
                          className={`p-3.5 sm:p-4 flex flex-col gap-3 transition-colors overflow-hidden ${
                            isHighlighted ? 'bg-amber-500/10' : 'hover:bg-slate-800/40'
                          }`}
                        >
                          {/* Product Identification */}
                          <div className="min-w-0 w-full space-y-1.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-mono font-bold text-xs text-amber-400">
                                {line.sku}
                              </span>
                              {(line.vendorSku || catalogMatch?.vendorSku) && (
                                <>
                                  <span className="text-slate-600">·</span>
                                  <span className="font-mono text-[11px] text-slate-300">
                                    Vendor SKU: {line.vendorSku || catalogMatch?.vendorSku}
                                  </span>
                                </>
                              )}
                              {(line.caseBarcode || catalogMatch?.caseBarcode) && (
                                <span
                                  className="px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 font-mono text-[10px] font-bold text-amber-300"
                                  title="Case Barcode"
                                >
                                  Case: {line.caseBarcode || catalogMatch?.caseBarcode}
                                </span>
                              )}
                            </div>

                            <div
                              className="text-sm font-bold text-white leading-snug line-clamp-2 break-words [overflow-wrap:anywhere]"
                              title={line.name}
                            >
                              {toTitleCase(line.name)}
                            </div>

                            <div className="flex items-center gap-2.5 text-xs font-mono text-slate-400 flex-wrap pt-0.5">
                              {hasExpected && (
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-500/15 border border-sky-400/50 text-xs sm:text-sm font-mono font-bold text-sky-300 shadow-sm">
                                  <span>Quantity Exp:</span>
                                  <strong className="font-black text-white">
                                    {hasCasePack
                                      ? `${Number(
                                          (line.expectedInvoiceQty / effectiveUnitsPerCase).toFixed(
                                            2
                                          )
                                        )} cases`
                                      : `${line.expectedInvoiceQty} units`}
                                  </strong>
                                </span>
                              )}
                              <span className={`font-bold ${statusColor}`}>{statusText}</span>
                            </div>

                            {/* Units per Case directly underneath Invoice Exp */}
                            <div className="pt-0.5">
                              <label className="inline-flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-[11px] font-mono text-slate-300">
                                <Layers className="w-3 h-3 text-amber-400 shrink-0" />
                                <span>Units per Case:</span>
                                <input
                                  type="number"
                                  min="1"
                                  step="1"
                                  value={effectiveUnitsPerCase ?? ''}
                                  onChange={(e) =>
                                    handleSetLineUnitsPerCase(line.id, line.sku, e.target.value)
                                  }
                                  onFocus={(e) => e.target.select()}
                                  placeholder="Set"
                                  title="Enter how many items are in a case (automatically saved to this product in your catalog)"
                                  className="w-12 bg-slate-900 border border-slate-700 focus:border-amber-400 rounded px-1 py-0.5 text-center font-mono font-bold text-amber-300 placeholder-slate-600 focus:outline-none"
                                />
                              </label>
                            </div>
                          </div>

                          {/* Dedicated Units (Left-Justified) AND Cases (Right-Justified) Quantity Controls */}
                          <div className="w-full flex items-end justify-between gap-2 sm:gap-4 pt-2.5 border-t border-slate-800/60">
                            {/* Total Units Entry Control (Left-Justified) */}
                            <div className="flex flex-col items-start">
                              <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-400 font-bold mb-1 text-left">
                                Total Units:
                                {hasCasePack && line.receivedQty > 0
                                  ? ` (${fullCases} cs${looseUnits > 0 ? ` + ${looseUnits}` : ''})`
                                  : ''}
                              </span>
                              <div className="flex items-center gap-1">
                                {/* Decrement -1 */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    soundFx.playKeyClick();
                                    handleSetLineReceivedQty(line.id, line.receivedQty - 1);
                                  }}
                                  className="h-11 w-9 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 border border-slate-700 flex items-center justify-center cursor-pointer"
                                  title="Decrease units by 1"
                                  aria-label="Decrease quantity"
                                >
                                  <Minus className="w-3.5 h-3.5" />
                                </button>

                                {/* Direct Manual Numeric Input */}
                                <input
                                  type="number"
                                  min="0"
                                  step="1"
                                  value={line.receivedQty}
                                  onChange={(e) => {
                                    const val = parseInt(e.target.value, 10);
                                    handleSetLineReceivedQty(line.id, isNaN(val) ? 0 : val);
                                  }}
                                  onFocus={(e) => e.target.select()}
                                  aria-label={`Received quantity for ${line.name}`}
                                  className="w-16 sm:w-20 h-11 px-1.5 bg-slate-950 border border-slate-700 focus:border-amber-400 rounded-xl text-center font-mono text-base font-black text-emerald-400 focus:outline-none"
                                />

                                {/* Increment +1 */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    soundFx.playKeyClick();
                                    handleSetLineReceivedQty(line.id, line.receivedQty + 1);
                                  }}
                                  className="h-11 w-9 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-amber-400 border border-slate-700 flex items-center justify-center cursor-pointer"
                                  title="Increase units by 1"
                                  aria-label="Increase quantity"
                                >
                                  <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                                </button>

                                {/* Open Touch NumberPad for this line item */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    soundFx.playKeyClick();
                                    setNumpadLineItem(line);
                                  }}
                                  className="h-11 w-10 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 active:scale-95 text-amber-400 border border-amber-500/30 flex items-center justify-center cursor-pointer"
                                  title="Open Touch Keypad for Manual Quantity Entry"
                                  aria-label="Open Touch Keypad"
                                >
                                  <Calculator className="w-4 h-4" />
                                </button>
                              </div>
                            </div>

                            {/* Dedicated Cases Entry Control (Right-Justified on card, label left-justified above +/- field) */}
                            <div className="flex flex-col items-start">
                              <span className="text-[10px] font-mono uppercase tracking-wider text-amber-400 font-bold mb-1 text-left">
                                Total Cases:
                              </span>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={!hasCasePack}
                                  onClick={() => {
                                    if (!hasCasePack) return;
                                    soundFx.playKeyClick();
                                    handleSetLineReceivedQty(
                                      line.id,
                                      line.receivedQty - effectiveUnitsPerCase
                                    );
                                  }}
                                  className="h-11 w-9 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed active:scale-95 text-slate-200 border border-slate-700 flex items-center justify-center cursor-pointer"
                                  title={
                                    hasCasePack
                                      ? `Decrease by 1 case (-${effectiveUnitsPerCase} units)`
                                      : 'Enter Units/Case first to use Cases'
                                  }
                                  aria-label="Decrease cases"
                                >
                                  <Minus className="w-3.5 h-3.5" />
                                </button>

                                <input
                                  type="number"
                                  min="0"
                                  step="1"
                                  disabled={!hasCasePack}
                                  value={hasCasePack ? fullCases : ''}
                                  onChange={(e) => {
                                    if (!hasCasePack) return;
                                    const casesVal = Math.max(
                                      0,
                                      parseInt(e.target.value, 10) || 0
                                    );
                                    handleSetLineReceivedQty(
                                      line.id,
                                      casesVal * effectiveUnitsPerCase
                                    );
                                  }}
                                  onFocus={(e) => e.target.select()}
                                  placeholder="—"
                                  title={
                                    hasCasePack
                                      ? `Enter number of cases (1 case = ${effectiveUnitsPerCase} units)`
                                      : 'Set Units/Case on this product to enter by cases'
                                  }
                                  aria-label={`Received cases for ${line.name}`}
                                  className="w-14 sm:w-16 h-11 px-1 bg-slate-950 border border-amber-500/40 focus:border-amber-400 disabled:border-slate-800 disabled:opacity-40 rounded-xl text-center font-mono text-base font-black text-amber-300 focus:outline-none"
                                />

                                <button
                                  type="button"
                                  disabled={!hasCasePack}
                                  onClick={() => {
                                    if (!hasCasePack) return;
                                    soundFx.playKeyClick();
                                    handleSetLineReceivedQty(
                                      line.id,
                                      line.receivedQty + effectiveUnitsPerCase
                                    );
                                  }}
                                  className="h-11 w-9 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed active:scale-95 text-amber-400 border border-slate-700 flex items-center justify-center cursor-pointer"
                                  title={
                                    hasCasePack
                                      ? `Increase by 1 case (+${effectiveUnitsPerCase} units)`
                                      : 'Enter Units/Case first to use Cases'
                                  }
                                  aria-label="Increase cases"
                                >
                                  <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                                </button>
                              </div>
                            </div>
                          </div>

                          {/* Lower-Right Done Button */}
                          <div className="w-full flex justify-end pt-1">
                            <button
                              type="button"
                              onClick={() => handleToggleLineDone(line.id)}
                              className="px-3.5 py-2 min-h-[36px] rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 active:scale-95 text-emerald-300 border border-emerald-500/40 font-mono font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
                              title="Mark this product as done and move to the Done list at the bottom"
                            >
                              <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                              <span>Done</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Done List at Bottom of Screen */}
              {doneActiveReceiptItems.length > 0 && (
                <div className="bg-slate-900/80 border border-emerald-500/30 rounded-3xl overflow-hidden shadow-xl">
                  <div className="px-4 py-3 border-b border-emerald-500/20 bg-emerald-950/30 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span className="text-xs font-mono font-bold uppercase tracking-wider text-emerald-300">
                        Done ({doneActiveReceiptItems.length})
                      </span>
                    </div>
                    <span className="text-[11px] font-mono text-slate-400">
                      Click Done on any card to move back up
                    </span>
                  </div>

                  <div className="divide-y divide-slate-800/80">
                    {doneActiveReceiptItems.map((line) => {
                      const catalogMatch = findCatalogItem(line.sku);
                      const effectiveUnitsPerCase =
                        line.unitsPerCase !== undefined
                          ? line.unitsPerCase
                          : catalogMatch?.unitsPerCase;
                      const hasCasePack =
                        effectiveUnitsPerCase !== undefined && effectiveUnitsPerCase > 0;
                      const fullCases = hasCasePack
                        ? Math.floor(line.receivedQty / effectiveUnitsPerCase)
                        : 0;
                      const looseUnits = hasCasePack
                        ? line.receivedQty % effectiveUnitsPerCase
                        : line.receivedQty;

                      const hasExpected = line.expectedInvoiceQty > 0;
                      const diff = line.receivedQty - line.expectedInvoiceQty;
                      const isHighlighted = lastScannedLineId === line.id;

                      let statusText = 'Done';
                      let statusColor = 'text-emerald-400';
                      if (line.receivedQty > 0) {
                        if (!hasExpected || diff === 0) {
                          statusText = hasExpected ? 'Matched' : 'Receiving';
                          statusColor = 'text-emerald-400';
                        } else if (diff < 0) {
                          statusText = `Partial (${diff})`;
                          statusColor = 'text-amber-400';
                        } else {
                          statusText = `Over (+${diff})`;
                          statusColor = 'text-red-500';
                        }
                      }

                      return (
                        <div
                          key={line.id}
                          className={`p-3.5 sm:p-4 flex flex-col gap-3 transition-colors overflow-hidden ${
                            isHighlighted ? 'bg-amber-500/10' : 'bg-slate-950/30 hover:bg-slate-800/40'
                          }`}
                        >
                          {/* Product Identification */}
                          <div className="min-w-0 w-full space-y-1.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-mono font-bold text-xs text-amber-400">
                                {line.sku}
                              </span>
                              {(line.vendorSku || catalogMatch?.vendorSku) && (
                                <>
                                  <span className="text-slate-600">·</span>
                                  <span className="font-mono text-[11px] text-slate-300">
                                    Vendor SKU: {line.vendorSku || catalogMatch?.vendorSku}
                                  </span>
                                </>
                              )}
                              {(line.caseBarcode || catalogMatch?.caseBarcode) && (
                                <span
                                  className="px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 font-mono text-[10px] font-bold text-amber-300"
                                  title="Case Barcode"
                                >
                                  Case: {line.caseBarcode || catalogMatch?.caseBarcode}
                                </span>
                              )}
                            </div>

                            <div
                              className="text-sm font-bold text-slate-200 leading-snug line-clamp-2 break-words [overflow-wrap:anywhere]"
                              title={line.name}
                            >
                              {toTitleCase(line.name)}
                            </div>

                            <div className="flex items-center gap-2.5 text-xs font-mono text-slate-400 flex-wrap pt-0.5">
                              {hasExpected && (
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-500/15 border border-sky-400/50 text-xs sm:text-sm font-mono font-bold text-sky-300 shadow-sm">
                                  <span>Quantity Exp:</span>
                                  <strong className="font-black text-white">
                                    {hasCasePack
                                      ? `${Number(
                                          (line.expectedInvoiceQty / effectiveUnitsPerCase).toFixed(
                                            2
                                          )
                                        )} cases`
                                      : `${line.expectedInvoiceQty} units`}
                                  </strong>
                                </span>
                              )}
                              <span className={`font-bold ${statusColor}`}>{statusText}</span>
                            </div>

                            {/* Units per Case directly underneath Invoice Exp */}
                            <div className="pt-0.5">
                              <label className="inline-flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-[11px] font-mono text-slate-300">
                                <Layers className="w-3 h-3 text-amber-400 shrink-0" />
                                <span>Units per Case:</span>
                                <input
                                  type="number"
                                  min="1"
                                  step="1"
                                  value={effectiveUnitsPerCase ?? ''}
                                  onChange={(e) =>
                                    handleSetLineUnitsPerCase(line.id, line.sku, e.target.value)
                                  }
                                  onFocus={(e) => e.target.select()}
                                  placeholder="Set"
                                  title="Enter how many items are in a case (automatically saved to this product in your catalog)"
                                  className="w-12 bg-slate-900 border border-slate-700 focus:border-amber-400 rounded px-1 py-0.5 text-center font-mono font-bold text-amber-300 placeholder-slate-600 focus:outline-none"
                                />
                              </label>
                            </div>
                          </div>

                          {/* Dedicated Units (Left-Justified) AND Cases (Right-Justified) Quantity Controls */}
                          <div className="w-full flex items-end justify-between gap-2 sm:gap-4 pt-2.5 border-t border-slate-800/60">
                            {/* Total Units Entry Control (Left-Justified) */}
                            <div className="flex flex-col items-start">
                              <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-400 font-bold mb-1 text-left">
                                Total Units:
                                {hasCasePack && line.receivedQty > 0
                                  ? ` (${fullCases} cs${looseUnits > 0 ? ` + ${looseUnits}` : ''})`
                                  : ''}
                              </span>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    soundFx.playKeyClick();
                                    handleSetLineReceivedQty(line.id, line.receivedQty - 1);
                                  }}
                                  className="h-11 w-9 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 border border-slate-700 flex items-center justify-center cursor-pointer"
                                  title="Decrease units by 1"
                                  aria-label="Decrease quantity"
                                >
                                  <Minus className="w-3.5 h-3.5" />
                                </button>

                                <input
                                  type="number"
                                  min="0"
                                  step="1"
                                  value={line.receivedQty}
                                  onChange={(e) => {
                                    const val = parseInt(e.target.value, 10);
                                    handleSetLineReceivedQty(line.id, isNaN(val) ? 0 : val);
                                  }}
                                  onFocus={(e) => e.target.select()}
                                  aria-label={`Received quantity for ${line.name}`}
                                  className="w-16 sm:w-20 h-11 px-1.5 bg-slate-950 border border-slate-700 focus:border-amber-400 rounded-xl text-center font-mono text-base font-black text-emerald-400 focus:outline-none"
                                />

                                <button
                                  type="button"
                                  onClick={() => {
                                    soundFx.playKeyClick();
                                    handleSetLineReceivedQty(line.id, line.receivedQty + 1);
                                  }}
                                  className="h-11 w-9 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-amber-400 border border-slate-700 flex items-center justify-center cursor-pointer"
                                  title="Increase units by 1"
                                  aria-label="Increase quantity"
                                >
                                  <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                                </button>

                                <button
                                  type="button"
                                  onClick={() => {
                                    soundFx.playKeyClick();
                                    setNumpadLineItem(line);
                                  }}
                                  className="h-11 w-10 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 active:scale-95 text-amber-400 border border-amber-500/30 flex items-center justify-center cursor-pointer"
                                  title="Open Touch Keypad for Manual Quantity Entry"
                                  aria-label="Open Touch Keypad"
                                >
                                  <Calculator className="w-4 h-4" />
                                </button>
                              </div>
                            </div>

                            {/* Dedicated Cases Entry Control (Right-Justified on card, label left-justified above +/- field) */}
                            <div className="flex flex-col items-start">
                              <span className="text-[10px] font-mono uppercase tracking-wider text-amber-400 font-bold mb-1 text-left">
                                Total Cases:
                              </span>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={!hasCasePack}
                                  onClick={() => {
                                    if (!hasCasePack) return;
                                    soundFx.playKeyClick();
                                    handleSetLineReceivedQty(
                                      line.id,
                                      line.receivedQty - effectiveUnitsPerCase
                                    );
                                  }}
                                  className="h-11 w-9 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed active:scale-95 text-slate-200 border border-slate-700 flex items-center justify-center cursor-pointer"
                                  title={
                                    hasCasePack
                                      ? `Decrease by 1 case (-${effectiveUnitsPerCase} units)`
                                      : 'Enter Units/Case first to use Cases'
                                  }
                                  aria-label="Decrease cases"
                                >
                                  <Minus className="w-3.5 h-3.5" />
                                </button>

                                <input
                                  type="number"
                                  min="0"
                                  step="1"
                                  disabled={!hasCasePack}
                                  value={hasCasePack ? fullCases : ''}
                                  onChange={(e) => {
                                    if (!hasCasePack) return;
                                    const casesVal = Math.max(
                                      0,
                                      parseInt(e.target.value, 10) || 0
                                    );
                                    handleSetLineReceivedQty(
                                      line.id,
                                      casesVal * effectiveUnitsPerCase
                                    );
                                  }}
                                  onFocus={(e) => e.target.select()}
                                  placeholder="—"
                                  title={
                                    hasCasePack
                                      ? `Enter number of cases (1 case = ${effectiveUnitsPerCase} units)`
                                      : 'Set Units/Case on this product to enter by cases'
                                  }
                                  aria-label={`Received cases for ${line.name}`}
                                  className="w-14 sm:w-16 h-11 px-1 bg-slate-950 border border-amber-500/40 focus:border-amber-400 disabled:border-slate-800 disabled:opacity-40 rounded-xl text-center font-mono text-base font-black text-amber-300 focus:outline-none"
                                />

                                <button
                                  type="button"
                                  disabled={!hasCasePack}
                                  onClick={() => {
                                    if (!hasCasePack) return;
                                    soundFx.playKeyClick();
                                    handleSetLineReceivedQty(
                                      line.id,
                                      line.receivedQty + effectiveUnitsPerCase
                                    );
                                  }}
                                  className="h-11 w-9 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed active:scale-95 text-amber-400 border border-slate-700 flex items-center justify-center cursor-pointer"
                                  title={
                                    hasCasePack
                                      ? `Increase by 1 case (+${effectiveUnitsPerCase} units)`
                                      : 'Enter Units/Case first to use Cases'
                                  }
                                  aria-label="Increase cases"
                                >
                                  <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                                </button>
                              </div>
                            </div>
                          </div>

                          {/* Lower-Right Done Button (Active / Marked Done) */}
                          <div className="w-full flex justify-end pt-1">
                            <button
                              type="button"
                              onClick={() => handleToggleLineDone(line.id)}
                              className="px-3.5 py-2 min-h-[36px] rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-95 text-slate-950 font-mono font-black text-xs flex items-center gap-1.5 cursor-pointer shadow-sm transition-colors"
                              title="Done — click to move back to active Line Items"
                            >
                              <Check className="w-3.5 h-3.5 stroke-[3]" />
                              <span>Done</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Sticky Footer: Complete & Add to Stock */}
              <footer
                className="fixed bottom-0 left-0 right-0 z-30 border-t border-slate-800 bg-slate-900/95 backdrop-blur px-4 py-3"
                style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
              >
                <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                  <div className="text-xs font-mono text-slate-300 flex items-center justify-between sm:justify-start gap-3">
                    <span>
                      Total Receiving:{' '}
                      <strong className="text-emerald-400 text-sm">
                        +{activeReceiptStats.totalReceived} Units
                      </strong>
                    </span>
                    <span className="text-slate-600">·</span>
                    <span>
                      Adds to <strong className="text-white">Counted &amp; Expected Qty</strong>
                    </span>
                  </div>

                  <button
                    type="button"
                    disabled={activeReceipt.items.length === 0}
                    onClick={() => {
                      soundFx.playKeyClick();
                      setReceiveError(null);
                      setConfirmCompleteReceipt(true);
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="px-6 py-3 min-h-[44px] rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 font-black text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-emerald-500/20"
                  >
                    <PackageCheck className="w-4 h-4 stroke-[2.5]" />
                    <span>Complete &amp; Receive Stock</span>
                  </button>
                </div>
              </footer>
                </>
              )}
            </div>
          )}
        </main>
      )}

      {/* Touch NumberPad Modal for any Line Item */}
      {numpadLineItem && activeReceipt && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm overflow-y-auto flex p-3 sm:p-4">
          <div className="my-auto mx-auto w-full max-w-md bg-slate-900 border border-slate-800 rounded-3xl p-4 shadow-2xl flex flex-col h-[520px] max-h-[calc(100dvh-1.5rem)]">
            <div className="flex items-center justify-between pb-3 mb-2 border-b border-slate-800">
              <div className="min-w-0">
                <span className="text-[11px] font-mono font-bold text-amber-400 block">
                  {numpadLineItem.sku}
                </span>
                <h4 className="text-sm font-extrabold text-white truncate">
                  {toTitleCase(numpadLineItem.name)}
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setNumpadLineItem(null)}
                className="w-9 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <NumberPad
              currentCount={numpadLineItem.receivedQty}
              expectedCount={numpadLineItem.expectedInvoiceQty}
              itemName={numpadLineItem.name}
              itemSku={numpadLineItem.sku}
              unitsPerCase={
                numpadLineItem.unitsPerCase ?? findCatalogItem(numpadLineItem.sku)?.unitsPerCase
              }
              showCaseButton={true}
              addModeLabel="Add to Received"
              setModeLabel="Set Received"
              totalLabel="Received:"
              confirmLabel="CONFIRM RECEIVED"
              savedLabel="RECEIVED SAVED"
              onConfirm={(finalCount: number, _mode: CountEntryMode) => {
                handleSetLineReceivedQty(numpadLineItem.id, finalCount);
                setNumpadLineItem(null);
              }}
              onRequestUnitsPerCase={(enteredCases: number, mode: CountEntryMode) => {
                const target = numpadLineItem;
                setNumpadLineItem(null);
                setScannerCasePackPromptInput('');
                setScannerCasePackPrompt({
                  lineId: target.id,
                  lineSku: target.sku,
                  lineName: target.name,
                  cases: enteredCases,
                  mode,
                });
                window.setTimeout(() => {
                  scannerCasePackInputRef.current?.focus({ preventScroll: true });
                }, 40);
              }}
            />
          </div>
        </div>
      )}

      {/* Add Unplanned / New Item Modal during Receiving */}
      {showAddUnplannedModal && activeReceipt && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm overflow-y-auto flex p-3 sm:p-4">
          <div className="my-auto mx-auto w-full max-w-md max-h-[calc(100dvh-1.5rem)] overflow-y-auto bg-slate-900 border border-slate-800 rounded-3xl p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-extrabold text-white">Add Item to Receipt</h3>
                <p className="text-xs text-slate-400">
                  {unplannedSku
                    ? `Barcode ${unplannedSku} was not recognized. Link to an existing product or add as new:`
                    : 'Enter details and received quantity for this item'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddUnplannedModal(false)}
                className="w-8 h-8 rounded-xl bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {unplannedSku.trim() && (
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-950 border border-slate-800 rounded-xl">
                <button
                  type="button"
                  onClick={() => setUnplannedModalMode('link')}
                  className={`py-2 px-2.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    unplannedModalMode === 'link'
                      ? 'bg-amber-500 text-slate-950 shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>Link to Existing</span>
                </button>
                <button
                  type="button"
                  onClick={() => setUnplannedModalMode('create')}
                  className={`py-2 px-2.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    unplannedModalMode === 'create'
                      ? 'bg-amber-500 text-slate-950 shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>New Product</span>
                </button>
              </div>
            )}

            {unplannedModalMode === 'link' && unplannedSku.trim() ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2">
                  <span className="text-xs text-slate-400">
                    New Barcode:{' '}
                    <strong className="font-mono text-amber-400">{unplannedSku.trim()}</strong>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold text-emerald-400">Qty:</span>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={unplannedQty}
                      onChange={(e) => setUnplannedQty(e.target.value)}
                      className="w-16 px-2 py-1 bg-slate-900 border border-slate-700 rounded-lg text-xs font-mono font-bold text-emerald-400 text-center"
                    />
                  </div>
                </div>

                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={unplannedLinkSearch}
                    onChange={(e) => setUnplannedLinkSearch(e.target.value)}
                    placeholder="Search existing product by name, SKU, vendor SKU..."
                    className="w-full pl-9 pr-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white focus:outline-none focus:border-amber-400"
                    autoFocus
                  />
                </div>

                <div className="max-h-60 overflow-y-auto divide-y divide-slate-800/80 border border-slate-800 rounded-xl bg-slate-950/60">
                  {unplannedLinkCandidates.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-500">
                      No matching products found.
                    </div>
                  ) : (
                    unplannedLinkCandidates.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          const newCode = unplannedSku.trim();
                          const qtyToAdd = Math.max(1, parseInt(unplannedQty, 10) || 1);
                          if (onLinkBarcodeToCatalogItem && newCode) {
                            onLinkBarcodeToCatalogItem(item, newCode);
                          }
                          const updatedAlts = Array.from(
                            new Set([...(item.alternateBarcodes || []), newCode])
                          );
                          const existingIdx = findMatchingInvoiceLineIndex(activeReceipt.items, {
                            sku: item.sku,
                            rawSku: newCode,
                            vendorSku: item.vendorSku,
                            name: item.name,
                            alternateBarcodes: updatedAlts,
                          });

                          soundFx.playCountConfirmed();
                          if (existingIdx >= 0) {
                            const targetLine = activeReceipt.items[existingIdx];
                            const updatedItems = activeReceipt.items.map((l, idx) =>
                              idx === existingIdx
                                ? {
                                    ...l,
                                    receivedQty: l.receivedQty + qtyToAdd,
                                    alternateBarcodes: Array.from(
                                      new Set([...(l.alternateBarcodes || []), ...updatedAlts])
                                    ),
                                  }
                                : l
                            );
                            updateActiveReceipt({
                              ...activeReceipt,
                              items: updatedItems,
                            });
                            setLastScannedLineId(targetLine.id);
                          } else {
                            const newLine: ReceivingLineItem = {
                              id: `rcv_line_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                              sku: item.sku,
                              alternateBarcodes: updatedAlts,
                              vendor: item.vendor || activeReceipt.vendorName || undefined,
                              vendorSku: item.vendorSku,
                              name: item.name,
                              category: item.category,
                              location: item.location,
                              expectedInvoiceQty: 0,
                              receivedQty: qtyToAdd,
                              cost: item.cost,
                              unit: item.unit || 'ea',
                              unitsPerCase: item.unitsPerCase,
                            };
                            updateActiveReceipt({
                              ...activeReceipt,
                              items: [newLine, ...activeReceipt.items],
                            });
                            setLastScannedLineId(newLine.id);
                          }
                          setShowAddUnplannedModal(false);
                          closeKeyboard();
                        }}
                        className="w-full text-left p-3 hover:bg-slate-800/70 active:bg-slate-800 transition-colors flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-bold text-white truncate">
                            {toTitleCase(item.name)}
                          </div>
                          <div className="flex items-center gap-2 text-[11px] font-mono text-slate-400 mt-0.5 flex-wrap">
                            <span>
                              SKU: <strong className="text-amber-400">{item.sku}</strong>
                            </span>
                            {item.vendorSku && (
                              <span>
                                · Vendor SKU:{' '}
                                <strong className="text-slate-300">{item.vendorSku}</strong>
                              </span>
                            )}
                            {item.unitsPerCase && (
                              <span>
                                · Case: <strong className="text-amber-300">{item.unitsPerCase}</strong>
                              </span>
                            )}
                          </div>
                        </div>
                        <span className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 font-bold text-[11px] shrink-0 flex items-center gap-1">
                          <Link2 className="w-3 h-3" />
                          Link &amp; Receive
                        </span>
                      </button>
                    ))
                  )}
                </div>

                <div className="flex items-center justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => setShowAddUnplannedModal(false)}
                    className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="space-y-3">
                  <div>
                    <label className="text-xs font-bold text-slate-200 block mb-1">
                      Barcode / SKU *
                    </label>
                    <input
                      type="text"
                      value={unplannedSku}
                      onChange={(e) => {
                        const val = e.target.value;
                        setUnplannedSku(val);
                        const match = findCatalogItem(val);
                        if (match) {
                          if (!unplannedName) setUnplannedName(match.name);
                          if (!unplannedVendorSku && match.vendorSku) {
                            setUnplannedVendorSku(match.vendorSku);
                          }
                          if (!unplannedCost && match.cost !== undefined) {
                            setUnplannedCost(String(match.cost));
                          }
                          if (!unplannedUnitsPerCase && match.unitsPerCase) {
                            setUnplannedUnitsPerCase(String(match.unitsPerCase));
                          }
                        }
                      }}
                      placeholder="Scan or type SKU..."
                      className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-amber-400"
                    />
                  </div>

                  <div>
                    <label className="text-xs font-bold text-slate-200 block mb-1">
                      Product Name *
                    </label>
                    <input
                      type="text"
                      value={unplannedName}
                      onChange={(e) => setUnplannedName(e.target.value)}
                      placeholder="e.g. Industrial Widget"
                      className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs font-bold text-slate-200 block mb-1">
                        Vendor (Optional)
                      </label>
                      <input
                        type="text"
                        value={unplannedVendor}
                        onChange={(e) => setUnplannedVendor(e.target.value)}
                        placeholder="Supplier name"
                        className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-bold text-slate-200 block mb-1">
                        Vendor SKU (Optional)
                      </label>
                      <input
                        type="text"
                        value={unplannedVendorSku}
                        onChange={(e) => {
                          const val = e.target.value;
                          setUnplannedVendorSku(val);
                          const match = findCatalogItem(val);
                          if (match) {
                            if (!unplannedSku) setUnplannedSku(match.sku);
                            if (!unplannedName) setUnplannedName(match.name);
                            if (!unplannedCost && match.cost !== undefined) {
                              setUnplannedCost(String(match.cost));
                            }
                            if (!unplannedUnitsPerCase && match.unitsPerCase) {
                              setUnplannedUnitsPerCase(String(match.unitsPerCase));
                            }
                          }
                        }}
                        placeholder="Supplier Part #"
                        className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-white"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs font-bold text-amber-300 block mb-1">
                        Units per Case
                      </label>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={unplannedUnitsPerCase}
                        onChange={(e) => {
                          const val = e.target.value;
                          setUnplannedUnitsPerCase(val);
                          const cs = parseInt(unplannedCases, 10);
                          const upc = parseInt(val, 10);
                          if (!isNaN(cs) && cs >= 0 && !isNaN(upc) && upc > 0) {
                            setUnplannedQty(String(cs * upc));
                          }
                        }}
                        placeholder="e.g. 12, 24..."
                        className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-amber-300"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-bold text-amber-300 block mb-1">
                        Cases Received
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={unplannedCases}
                        onChange={(e) => {
                          const val = e.target.value;
                          setUnplannedCases(val);
                          const cs = parseInt(val, 10);
                          const upc = parseInt(unplannedUnitsPerCase, 10);
                          if (!isNaN(cs) && cs >= 0 && !isNaN(upc) && upc > 0) {
                            setUnplannedQty(String(cs * upc));
                          }
                        }}
                        placeholder="0"
                        className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-amber-300"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs font-bold text-emerald-400 block mb-1">
                        Total Received Units *
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={unplannedQty}
                        onChange={(e) => {
                          setUnplannedQty(e.target.value);
                          const units = parseInt(e.target.value, 10);
                          const upc = parseInt(unplannedUnitsPerCase, 10);
                          if (!isNaN(units) && !isNaN(upc) && upc > 0) {
                            setUnplannedCases(String(Math.floor(units / upc)));
                          }
                        }}
                        onFocus={(e) => e.target.select()}
                        className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-emerald-400"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-bold text-slate-200 block mb-1">
                        Unit Cost ($)
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={unplannedCost}
                        onChange={(e) => setUnplannedCost(e.target.value)}
                        placeholder="0.00"
                        className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono text-white"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowAddUnplannedModal(false)}
                    className="px-4 py-2.5 rounded-xl bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const rawSku = unplannedSku.trim();
                      const rawVSku = unplannedVendorSku.trim();
                      const catalogMatch = findCatalogItemBySkuOrVendorSku(rawSku, rawVSku);
                      const finalSku =
                        catalogMatch?.sku ||
                        rawSku ||
                        rawVSku ||
                        `SKU-${Math.floor(100000 + Math.random() * 900000)}`;
                      const finalVendorSku = rawVSku || catalogMatch?.vendorSku || undefined;
                      const finalName =
                        unplannedName.trim() || catalogMatch?.name || `Item ${finalSku}`;
                      const qty = Math.max(0, parseInt(unplannedQty, 10) || 0);
                      const costNum =
                        unplannedCost.trim() !== '' ? parseFloat(unplannedCost) : undefined;
                      const parsedUpc =
                        unplannedUnitsPerCase.trim() !== ''
                          ? parseInt(unplannedUnitsPerCase, 10)
                          : NaN;
                      const validUpc = !isNaN(parsedUpc) && parsedUpc > 0 ? parsedUpc : undefined;
                      const effectiveUpc = validUpc ?? catalogMatch?.unitsPerCase;

                      if (validUpc !== undefined && onUpdateProductUnitsPerCase) {
                        onUpdateProductUnitsPerCase(finalSku, validUpc);
                      }

                      // Check if product is already on activeReceipt.items — if so, add qty to previous receivedQty
                      const existingIdx = findMatchingInvoiceLineIndex(activeReceipt.items, {
                        sku: finalSku,
                        rawSku,
                        vendorSku: finalVendorSku,
                        name: finalName,
                        alternateBarcodes: catalogMatch?.alternateBarcodes,
                      });

                      soundFx.playCountConfirmed();

                      if (existingIdx >= 0) {
                        const targetLine = activeReceipt.items[existingIdx];
                        const updatedItems = activeReceipt.items.map((l, idx) =>
                          idx === existingIdx
                            ? {
                                ...l,
                                sku: !isGeneratedPlaceholderSku(l.sku) ? l.sku : finalSku,
                                vendor:
                                  unplannedVendor.trim() ||
                                  l.vendor ||
                                  activeReceipt.vendorName ||
                                  undefined,
                                vendorSku: finalVendorSku || l.vendorSku,
                                receivedQty: l.receivedQty + qty,
                                cost:
                                  costNum !== undefined && !isNaN(costNum)
                                    ? costNum
                                    : l.cost ?? catalogMatch?.cost,
                                unitsPerCase: effectiveUpc ?? l.unitsPerCase,
                              }
                            : l
                        );
                        updateActiveReceipt({
                          ...activeReceipt,
                          items: updatedItems,
                        });
                        setLastScannedLineId(targetLine.id);
                      } else {
                        const newLine: ReceivingLineItem = {
                          id: `rcv_custom_${Date.now()}`,
                          sku: finalSku,
                          alternateBarcodes: catalogMatch?.alternateBarcodes,
                          vendor:
                            unplannedVendor.trim() ||
                            catalogMatch?.vendor ||
                            activeReceipt.vendorName ||
                            undefined,
                          vendorSku: finalVendorSku,
                          name: finalName,
                          category: catalogMatch?.category,
                          location: catalogMatch?.location,
                          expectedInvoiceQty: 0,
                          receivedQty: qty,
                          cost:
                            costNum !== undefined && !isNaN(costNum)
                              ? costNum
                              : catalogMatch?.cost,
                          unit: catalogMatch?.unit || 'ea',
                          unitsPerCase: effectiveUpc,
                        };

                        updateActiveReceipt({
                          ...activeReceipt,
                          items: [newLine, ...activeReceipt.items],
                        });
                        setLastScannedLineId(newLine.id);
                      }

                      setShowAddUnplannedModal(false);
                    }}
                    className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs cursor-pointer"
                  >
                    Add &amp; Receive
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Prompt for Units per Case when Cases > 0 is entered on a product without Units/Case set */}
      {casePackPrompt && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm overflow-y-auto flex p-3 sm:p-4">
          <form
            onSubmit={handleConfirmCasePackPrompt}
            className="my-auto mx-auto w-full max-w-sm bg-slate-900 border border-slate-800 rounded-3xl p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
                  <Layers className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-white">Units per Case Needed</h3>
                  <p className="text-[11px] text-slate-400">
                    {casePackPrompt.cases} {casePackPrompt.cases === 1 ? 'case' : 'cases'} entered
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCasePackPrompt(null);
                  setCasePackPromptInput('');
                }}
                className="w-7 h-7 rounded-xl bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              This product does not have a case pack amount set yet. How many units are in{' '}
              <strong className="text-amber-300">1 case</strong>
              {newLineName.trim() ? (
                <>
                  {' '}
                  of <strong className="text-white">{toTitleCase(newLineName.trim())}</strong>
                </>
              ) : (
                ''
              )}
              ?
            </p>

            <div>
              <label className="text-xs font-bold text-amber-300 block mb-1.5">
                Units per Case *
              </label>
              <input
                ref={casePackInputRef}
                type="number"
                min="1"
                step="1"
                required
                value={casePackPromptInput}
                onChange={(e) => setCasePackPromptInput(e.target.value)}
                placeholder="e.g. 6, 12, 24..."
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-amber-500/50 focus:border-amber-400 rounded-xl text-base font-mono font-bold text-white text-center focus:outline-none"
                autoFocus
              />
              {parseInt(casePackPromptInput, 10) > 0 && (
                <p className="text-[11px] font-mono text-emerald-400 text-center mt-1.5">
                  {casePackPrompt.cases} {casePackPrompt.cases === 1 ? 'case' : 'cases'} ×{' '}
                  {parseInt(casePackPromptInput, 10)} units ={' '}
                  <strong>{casePackPrompt.cases * parseInt(casePackPromptInput, 10)} Total Units</strong>
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setCasePackPrompt(null);
                  setCasePackPromptInput('');
                }}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!(parseInt(casePackPromptInput, 10) > 0)}
                className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-black text-xs cursor-pointer"
              >
                {casePackPrompt.autoAddLine ? 'Save & Add Line' : 'Save Amount'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Prompt for Units per Case when Case button is pressed in Receiving Scanner on a product without Units/Case set */}
      {scannerCasePackPrompt && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm overflow-y-auto flex p-3 sm:p-4">
          <form
            onSubmit={handleConfirmScannerCasePackPrompt}
            className="my-auto mx-auto w-full max-w-sm bg-slate-900 border border-slate-800 rounded-3xl p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
                  <Layers className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-white">Units per Case Needed</h3>
                  <p className="text-[11px] text-slate-400">
                    {scannerCasePackPrompt.cases}{' '}
                    {scannerCasePackPrompt.cases === 1 ? 'case' : 'cases'} entered
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setScannerCasePackPrompt(null);
                  setScannerCasePackPromptInput('');
                }}
                className="w-7 h-7 rounded-xl bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              This product does not have a case pack amount set yet. How many units are in{' '}
              <strong className="text-amber-300">1 case</strong> of{' '}
              <strong className="text-white">
                {toTitleCase(scannerCasePackPrompt.lineName.trim())}
              </strong>
              ?
            </p>

            <div>
              <label className="text-xs font-bold text-amber-300 block mb-1.5">
                Units per Case *
              </label>
              <input
                ref={scannerCasePackInputRef}
                type="number"
                min="1"
                step="1"
                required
                value={scannerCasePackPromptInput}
                onChange={(e) => setScannerCasePackPromptInput(e.target.value)}
                placeholder="e.g. 6, 12, 24..."
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-amber-500/50 focus:border-amber-400 rounded-xl text-base font-mono font-bold text-white text-center focus:outline-none"
                autoFocus
              />
              {parseInt(scannerCasePackPromptInput, 10) > 0 && (
                <p className="text-[11px] font-mono text-emerald-400 text-center mt-1.5">
                  {scannerCasePackPrompt.cases}{' '}
                  {scannerCasePackPrompt.cases === 1 ? 'case' : 'cases'} ×{' '}
                  {parseInt(scannerCasePackPromptInput, 10)} units ={' '}
                  <strong>
                    {Math.round(
                      scannerCasePackPrompt.cases * parseInt(scannerCasePackPromptInput, 10)
                    )}{' '}
                    Total Units
                  </strong>
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setScannerCasePackPrompt(null);
                  setScannerCasePackPromptInput('');
                }}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!(parseInt(scannerCasePackPromptInput, 10) > 0)}
                className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-black text-xs cursor-pointer"
              >
                Save &amp; Receive
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
