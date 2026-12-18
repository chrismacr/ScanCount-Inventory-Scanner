import React, { useState, useRef, useMemo, useEffect } from 'react';
import {
  FileText,
  Upload,
  X,
  Check,
  Search,
  Plus,
  Trash2,
  AlertCircle,
  CheckCircle2,
  Building2,
  Calendar,
  Hash,
  DollarSign,
  TrendingUp,
  Download,
  Loader2,
  Link2,
  Layers,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
} from 'lucide-react';
import { jsPDF } from 'jspdf';
import {
  InventoryItem,
  InventorySession,
  InternalTransferPO,
} from '../types/inventory';
import {
  parseSpreadsheetFile,
  downloadCsvFile,
} from '../utils/csvParser';
import {
  buildPosBarcodeMatcher,
  cleanPosSkuString,
  commitInternalTransferPo,
  formatDateToYyyyMmDd,
  formatPosSaleDateYyyyMmDd,
  getInternalTransferPosSync,
  deleteInternalTransferPoSync,
  onInternalTransferPosChanged,
  PosBarcodeMatchType,
  PosSalesCsvCommitResult,
  PosSalesCsvRowInput,
} from '../services/localProductDb';
import { soundFx } from '../utils/audio';
import { toTitleCase } from '../utils/textUtils';
import {
  getEffectiveCompanyName,
  getEffectiveBrandPrefix,
  getCompanyLogo,
} from '../utils/branding';
import { AppTopBar } from './AppTopBar';

interface InternalPoUploadModalProps {
  session: InventorySession;
  companyLogo?: string | null;
  initialTab?: 'import' | 'history';
  onClose: () => void;
  onCommittedPo?: (
    updatedCatalog: InventoryItem[],
    savedPo: InternalTransferPO
  ) => void;
  onCommittedPoSales?: (
    updatedCatalog: InventoryItem[],
    summary: {
      poNumber: string;
      destination: string;
      totalUnitsSold: number;
      uniqueSkusSold: number;
      totalRevenue: number;
    }
  ) => void;
  onOpenSalesReport?: () => void;
}

interface DraftPoLineItem {
  id: string;
  rowIndex: number;
  rawCode: string;
  description: string;
  qty: number;
  isCaseMultiplierApplied?: boolean;
  customUnitPrice?: string;
  manualMatchedItem?: InventoryItem;
  linkAsAltBarcode: boolean;
}

export function InternalPoUploadModal({
  session,
  companyLogo,
  initialTab = 'import',
  onClose,
  onCommittedPo,
  onCommittedPoSales,
  onOpenSalesReport,
}: InternalPoUploadModalProps) {
  const [activeTab, setActiveTab] = useState<'import' | 'history'>(initialTab);

  // PO Header Metadata
  const [fileName, setFileName] = useState<string>('');
  const [poNumber, setPoNumber] = useState<string>(() => {
    const todaySlug = formatDateToYyyyMmDd(new Date()).replace(/-/g, '').slice(4);
    return `PO-${todaySlug}`;
  });
  const [destination, setDestination] = useState<string>('Restaurant');
  const [customDestination, setCustomDestination] = useState<string>('');
  const [poDateYmd, setPoDateYmd] = useState<string>(() =>
    formatDateToYyyyMmDd(new Date())
  );
  const [pricingMode, setPricingMode] = useState<'cost_or_po' | 'retail'>('cost_or_po');
  const [deductFromBookQty, setDeductFromBookQty] = useState<boolean>(true);
  const [notes, setNotes] = useState<string>('');

  // Parsed CSV / Excel Sheet & Interactive Column Mapping State
  const [rawSheet, setRawSheet] = useState<{
    headers: string[];
    rows: string[][];
  } | null>(null);
  const [columnMap, setColumnMap] = useState<{
    skuCol: number;
    descCol: number;
    qtyCol: number;
    priceCol: number;
    poNumCol: number;
    dateCol: number;
  }>({
    skuCol: 0,
    descCol: 1,
    qtyCol: 2,
    priceCol: -1,
    poNumCol: -1,
    dateCol: -1,
  });

  // Draft Line Items extracted from CSV/Excel or added manually
  const [draftLines, setDraftLines] = useState<DraftPoLineItem[]>([]);
  const [isParsing, setIsParsing] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [commitSuccess, setCommitSuccess] = useState<{
    result: PosSalesCsvCommitResult;
    savedPo: InternalTransferPO;
  } | null>(null);

  // Inline Catalog Linker state (for linking an unmatched CSV line to a catalog item)
  const [linkingLineId, setLinkingLineId] = useState<string | null>(null);
  const [linkSearchQuery, setLinkSearchQuery] = useState<string>('');

  // Quick Add Product bar at bottom of PO table
  const [quickAddQuery, setQuickAddQuery] = useState<string>('');
  const [quickAddQty, setQuickAddQty] = useState<string>('1');

  // History Tab state
  const [savedPos, setSavedPos] = useState<InternalTransferPO[]>(() =>
    getInternalTransferPosSync()
  );
  const [historyDestFilter, setHistoryDestFilter] = useState<string>('ALL');
  const [expandedPoId, setExpandedPoId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const quickAddSearchInputRef = useRef<HTMLInputElement | null>(null);
  const qtyInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const pendingFocusLineIdRef = useRef<string | null>(null);

  useEffect(() => {
    const unsub = onInternalTransferPosChanged(() => {
      setSavedPos(getInternalTransferPosSync());
    });
    return () => unsub();
  }, []);

  // Automatically focus and highlight the quantity field after choosing a product
  useEffect(() => {
    const lineId = pendingFocusLineIdRef.current;
    if (!lineId) return;
    const inputEl = qtyInputRefs.current[lineId];
    if (inputEl) {
      pendingFocusLineIdRef.current = null;
      inputEl.focus();
      inputEl.select();
      const timerId = window.setTimeout(() => {
        inputEl.focus();
        inputEl.select();
      }, 25);
      return () => window.clearTimeout(timerId);
    }
  }, [draftLines, linkingLineId]);

  const barcodeMatcher = useMemo(
    () => buildPosBarcodeMatcher(session.items),
    [session.items]
  );

  const effectiveDestination =
    destination === 'Custom'
      ? customDestination.trim() || 'Internal Transfer'
      : destination;

  // Rebuild draftLines from rawSheet using the selected columnMap
  const applyMappingToSheet = (
    sheet: { headers: string[]; rows: string[][] },
    map: {
      skuCol: number;
      descCol: number;
      qtyCol: number;
      priceCol: number;
      poNumCol: number;
      dateCol: number;
    }
  ) => {
    const mapped: DraftPoLineItem[] = [];
    let detectedPoNum = '';
    let detectedDateYmd = '';

    sheet.rows.forEach((r, idx) => {
      const rawCode =
        map.skuCol >= 0 ? cleanPosSkuString(r[map.skuCol] ?? '') : '';
      const desc =
        map.descCol >= 0 ? String(r[map.descCol] ?? '').trim() : '';
      const rawQty =
        map.qtyCol >= 0
          ? parseFloat(String(r[map.qtyCol] ?? '0').replace(/[,\s]/g, ''))
          : 0;
      const rawPrice =
        map.priceCol >= 0
          ? parseFloat(String(r[map.priceCol] ?? '').replace(/[$,\s]/g, ''))
          : NaN;

      if (!detectedPoNum && map.poNumCol >= 0) {
        const val = String(r[map.poNumCol] ?? '').trim();
        if (val) detectedPoNum = val;
      }

      if (!detectedDateYmd && map.dateCol >= 0) {
        const val = String(r[map.dateCol] ?? '').trim();
        if (val) {
          const parsedYmd = formatPosSaleDateYyyyMmDd(val);
          if (parsedYmd) detectedDateYmd = parsedYmd;
        }
      }

      if ((rawCode || desc) && rawQty > 0) {
        const autoMatch = barcodeMatcher(rawCode, desc);
        const casePack =
          autoMatch.item?.unitsPerCase && autoMatch.item.unitsPerCase > 1
            ? autoMatch.item.unitsPerCase
            : 1;
        const effectiveQty =
          casePack > 1 ? Number((rawQty * casePack).toFixed(2)) : rawQty;
        mapped.push({
          id: `csvpo_${Date.now()}_${idx}`,
          rowIndex: idx + 1,
          rawCode,
          description: desc || `Item ${rawCode}`,
          qty: effectiveQty,
          customUnitPrice:
            !isNaN(rawPrice) && rawPrice >= 0 ? rawPrice.toFixed(2) : undefined,
          isCaseMultiplierApplied: casePack > 1,
          linkAsAltBarcode: true,
        });
      }
    });

    if (detectedPoNum) setPoNumber(detectedPoNum);
    if (detectedDateYmd) setPoDateYmd(detectedDateYmd);

    setDraftLines(mapped);
    if (mapped.length === 0) {
      setError(
        'No rows with positive quantities were found with the selected column mapping. Adjust the column dropdowns below.'
      );
    } else {
      setError(null);
    }
  };

  // Handle CSV / Excel PO File Upload
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setError(null);
    setCommitSuccess(null);
    setIsParsing(true);
    setFileName(file.name);

    try {
      const lowerName = file.name.toLowerCase();
      if (lowerName.includes('bar')) {
        setDestination('Bar');
      } else if (lowerName.includes('rest')) {
        setDestination('Restaurant');
      }

      const sheet = await parseSpreadsheetFile(file);
      if (sheet.rows.length === 0) {
        setError('The selected CSV / Excel file appears to be empty.');
        setRawSheet(null);
        setDraftLines([]);
      } else {
        const norm = sheet.headers.map((h) =>
          h.toLowerCase().replace(/[^a-z0-9]/g, '')
        );
        const findIdx = (cands: string[], fb = -1) => {
          for (const c of cands) {
            const i = norm.findIndex((h) => h === c || h.includes(c));
            if (i !== -1) return i;
          }
          return fb;
        };

        const autoMap = {
          skuCol: findIdx(
            ['sku', 'upc', 'barcode', 'code', 'itemno', 'vendorsku', 'part'],
            0
          ),
          descCol: findIdx(
            ['description', 'desc', 'name', 'product', 'item', 'title'],
            sheet.headers.length > 1 ? 1 : -1
          ),
          qtyCol: findIdx(
            ['qty', 'quantity', 'supplied', 'ordered', 'units', 'count', 'shipped'],
            sheet.headers.length > 2 ? 2 : 0
          ),
          priceCol: findIdx(
            ['cost', 'unitcost', 'price', 'unitprice', 'poprice', 'rate'],
            -1
          ),
          poNumCol: findIdx(['ponumber', 'ponum', 'po', 'orderno', 'ref'], -1),
          dateCol: findIdx(['date', 'podate', 'transferdate', 'saledate'], -1),
        };

        setRawSheet(sheet);
        setColumnMap(autoMap);
        applyMappingToSheet(sheet, autoMap);
        soundFx.playScanSuccess();
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to parse CSV / Excel Purchase Order file.');
    } finally {
      setIsParsing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDownloadSamplePoCsv = () => {
    soundFx.playKeyClick();
    const today = formatDateToYyyyMmDd(new Date());
    const sampleRows = [
      ['SKU / Barcode', 'Product Name', 'Qty Supplied', 'Unit Cost', 'PO Number', 'Date'],
      ['080686001027', 'Jim Beam Bourbon 750ml', '6', '16.50', poNumber || 'PO-1042', today],
      ['082000757764', 'Smirnoff Vodka 1L', '12', '13.25', poNumber || 'PO-1042', today],
    ];
    const csv = sampleRows
      .map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))
      .join('\r\n');
    downloadCsvFile(csv, `${getEffectiveBrandPrefix()}_Sample_Bar_Restaurant_PO.csv`);
  };

  // Enrich draft lines with live catalog match, unit price, cost, and extended sale total
  const enrichedLines = useMemo(() => {
    return draftLines.map((line) => {
      const autoMatch = barcodeMatcher(line.rawCode, line.description);
      const matchedItem = line.manualMatchedItem || autoMatch.item;
      const matchType: PosBarcodeMatchType = line.manualMatchedItem
        ? 'exact_sku'
        : autoMatch.matchType;

      const catalogCost = matchedItem?.cost ?? 0;
      const catalogRetail = matchedItem?.sellingPrice ?? 0;

      const defaultUnitPrice =
        pricingMode === 'retail'
          ? catalogRetail > 0
            ? catalogRetail
            : catalogCost
          : catalogCost > 0
          ? catalogCost
          : catalogRetail;

      const parsedCustomPrice =
        line.customUnitPrice !== undefined && line.customUnitPrice.trim() !== ''
          ? parseFloat(line.customUnitPrice)
          : NaN;

      const effectiveUnitPrice =
        !isNaN(parsedCustomPrice) && parsedCustomPrice >= 0
          ? parsedCustomPrice
          : defaultUnitPrice;

      const effectiveUnitCost = catalogCost > 0 ? catalogCost : effectiveUnitPrice;
      const extendedTotal = Number((line.qty * effectiveUnitPrice).toFixed(2));

      return {
        ...line,
        matchedItem,
        matchType,
        effectiveSku: matchedItem?.sku || line.rawCode || `PO-ITEM-${line.rowIndex}`,
        effectiveName: matchedItem?.name || line.description || `Item #${line.rowIndex}`,
        effectiveUnitPrice,
        effectiveUnitCost,
        extendedTotal,
      };
    });
  }, [draftLines, barcodeMatcher, pricingMode]);

  const poSummary = useMemo(() => {
    let totalUnits = 0;
    let totalAmount = 0;
    let matchedCount = 0;
    let unmatchedCount = 0;

    for (const row of enrichedLines) {
      if (row.qty <= 0) continue;
      totalUnits += row.qty;
      totalAmount += row.extendedTotal;
      if (row.matchedItem) {
        matchedCount++;
      } else {
        unmatchedCount++;
      }
    }

    return {
      lineCount: enrichedLines.length,
      totalUnits: Number(totalUnits.toFixed(2)),
      totalAmount: Number(totalAmount.toFixed(2)),
      matchedCount,
      unmatchedCount,
    };
  }, [enrichedLines]);

  // Search suggestions for linking an unmatched row to a catalog product
  const linkCatalogSuggestions = useMemo(() => {
    const q = linkSearchQuery.trim().toLowerCase();
    if (!q) return session.items.slice(0, 12);
    return session.items
      .filter(
        (item) =>
          item.name.toLowerCase().includes(q) ||
          item.sku.toLowerCase().includes(q) ||
          (item.vendorSku && item.vendorSku.toLowerCase().includes(q)) ||
          (item.category && item.category.toLowerCase().includes(q))
      )
      .slice(0, 15);
  }, [session.items, linkSearchQuery]);

  // Search suggestions for the bottom Quick-Add bar
  const quickAddSuggestions = useMemo(() => {
    const q = quickAddQuery.trim().toLowerCase();
    if (!q) return [];
    return session.items
      .filter(
        (item) =>
          item.name.toLowerCase().includes(q) ||
          item.sku.toLowerCase().includes(q) ||
          (item.vendorSku && item.vendorSku.toLowerCase().includes(q))
      )
      .slice(0, 8);
  }, [session.items, quickAddQuery]);

  const handleAddCatalogItemToPo = (item: InventoryItem) => {
    soundFx.playScanSuccess();
    const enteredQty = Math.max(1, parseFloat(quickAddQty) || 1);
    const hasCasePack = Boolean(item.unitsPerCase && item.unitsPerCase > 1);
    const qtyNum = hasCasePack
      ? Number((enteredQty * (item.unitsPerCase || 1)).toFixed(2))
      : enteredQty;
    const unitPriceVal =
      pricingMode === 'retail'
        ? item.sellingPrice ?? item.cost ?? 0
        : item.cost ?? item.sellingPrice ?? 0;

    const newLineId = `manual_poline_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    setDraftLines((prev) => {
      const skuLower = item.sku.trim().toLowerCase();
      const existingIdx = prev.findIndex(
        (l) =>
          (l.manualMatchedItem && l.manualMatchedItem.id === item.id) ||
          l.rawCode.trim().toLowerCase() === skuLower
      );
      if (existingIdx >= 0) {
        const existingId = prev[existingIdx].id;
        pendingFocusLineIdRef.current = existingId;
        return prev.map((l, idx) =>
          idx === existingIdx
            ? {
                ...l,
                qty: Number((l.qty + qtyNum).toFixed(2)),
                isCaseMultiplierApplied: hasCasePack || l.isCaseMultiplierApplied,
              }
            : l
        );
      }
      pendingFocusLineIdRef.current = newLineId;
      return [
        ...prev,
        {
          id: newLineId,
          rowIndex: prev.length + 1,
          rawCode: item.sku,
          description: item.name,
          qty: qtyNum,
          customUnitPrice: unitPriceVal > 0 ? unitPriceVal.toFixed(2) : undefined,
          manualMatchedItem: item,
          isCaseMultiplierApplied: hasCasePack,
          linkAsAltBarcode: false,
        },
      ];
    });
    setQuickAddQuery('');
    setQuickAddQty('1');
  };

  const handleToggleCasePack = (lineId: string, unitsPerCase: number) => {
    if (!unitsPerCase || unitsPerCase <= 1) return;
    soundFx.playKeyClick();
    setDraftLines((prev) =>
      prev.map((l) => {
        if (l.id !== lineId) return l;
        if (l.isCaseMultiplierApplied) {
          return {
            ...l,
            qty: Math.max(1, Number((l.qty / unitsPerCase).toFixed(2))),
            isCaseMultiplierApplied: false,
          };
        } else {
          return {
            ...l,
            qty: Number((l.qty * unitsPerCase).toFixed(2)),
            isCaseMultiplierApplied: true,
          };
        }
      })
    );
  };

  const handleCommitPoAsSales = async () => {
    if (enrichedLines.length === 0) return;
    setIsSubmitting(true);
    setError(null);

    try {
      const rowsToCommit: PosSalesCsvRowInput[] = enrichedLines
        .filter((r) => r.qty > 0)
        .map((r, i) => ({
          rowIndex: i + 1,
          rawDate: poDateYmd,
          rawSku: r.rawCode || r.effectiveSku,
          qtySold: r.qty,
          description: r.effectiveName,
          unitPrice: r.effectiveUnitPrice,
          unitCost: r.effectiveUnitCost,
          poNumber: poNumber.trim() || 'INTERNAL-PO',
          destination: effectiveDestination,
          manualMatchedItem: r.matchedItem,
          linkRawSkuAsAltBarcode: Boolean(r.manualMatchedItem && r.linkAsAltBarcode),
        }));

      const { commitResult, savedPo } = await commitInternalTransferPo(session.items, {
        poNumber: poNumber.trim() || 'INTERNAL-PO',
        destination: effectiveDestination,
        dateYmd: poDateYmd,
        fileName: fileName || `${effectiveDestination}_${poNumber}.csv`,
        notes: notes.trim() || undefined,
        deductFromBookQty,
        rows: rowsToCommit,
      });

      soundFx.playCountConfirmed();
      setCommitSuccess({ result: commitResult, savedPo });
      setSavedPos(getInternalTransferPosSync());

      if (onCommittedPo) {
        onCommittedPo(commitResult.updatedCatalog, savedPo);
      }

      if (onCommittedPoSales) {
        onCommittedPoSales(commitResult.updatedCatalog, {
          poNumber: savedPo.poNumber,
          destination: savedPo.destination,
          totalUnitsSold: commitResult.totalUnitsAdded,
          uniqueSkusSold: rowsToCommit.length,
          totalRevenue: commitResult.totalRevenueAdded,
        });
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to record Purchase Order as sales.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Filtered History POs
  const filteredHistoryPos = useMemo(() => {
    if (historyDestFilter === 'ALL') return savedPos;
    return savedPos.filter(
      (po) => po.destination.toLowerCase() === historyDestFilter.toLowerCase()
    );
  }, [savedPos, historyDestFilter]);

  const historyTotals = useMemo(() => {
    let restaurantTotal = 0;
    let barTotal = 0;
    let totalUnits = 0;
    let totalAmount = 0;

    for (const po of savedPos) {
      if (po.destination.toLowerCase().includes('bar')) {
        barTotal += po.totalAmount;
      } else {
        restaurantTotal += po.totalAmount;
      }
    }

    for (const po of filteredHistoryPos) {
      totalUnits += po.totalUnits;
      totalAmount += po.totalAmount;
    }

    return {
      restaurantTotal,
      barTotal,
      totalUnits: Number(totalUnits.toFixed(2)),
      totalAmount: Number(totalAmount.toFixed(2)),
    };
  }, [savedPos, filteredHistoryPos]);

  const handleExportHistoryCsv = () => {
    if (filteredHistoryPos.length === 0) return;
    soundFx.playCountConfirmed();
    const headers = [
      'PO Date',
      'PO Number',
      'Destination',
      'SKU / Barcode',
      'Product Name',
      'Category',
      'Qty Supplied (Sold)',
      'Unit Price ($)',
      'Unit Cost ($)',
      'Total Sale Amount ($)',
    ];
    const rows: (string | number)[][] = [];
    filteredHistoryPos.forEach((po) => {
      po.items.forEach((item) => {
        rows.push([
          po.date,
          `"${po.poNumber.replace(/"/g, '""')}"`,
          `"${po.destination.replace(/"/g, '""')}"`,
          `"${item.sku.replace(/"/g, '""')}"`,
          `"${item.name.replace(/"/g, '""')}"`,
          `"${(item.category || 'Uncategorized').replace(/"/g, '""')}"`,
          item.qtySold,
          item.unitPrice.toFixed(2),
          item.unitCost.toFixed(2),
          item.totalAmount.toFixed(2),
        ]);
      });
    });
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const dateStr = formatDateToYyyyMmDd(new Date());
    downloadCsvFile(
      csv,
      `${getEffectiveBrandPrefix()}_Restaurant_Bar_PO_Sales_${dateStr}.csv`
    );
  };

  const handleExportHistoryPdf = () => {
    if (filteredHistoryPos.length === 0) return;
    soundFx.playCountConfirmed();
    const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' });
    const brand = getEffectiveCompanyName();

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.text(`${brand} — Restaurant & Bar PO Sales Report`, 40, 44);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(80, 80, 80);
    doc.text(
      `Generated: ${new Date().toLocaleString()}  •  Filter: ${historyDestFilter}  •  POs: ${filteredHistoryPos.length}  •  Units: ${historyTotals.totalUnits}  •  Total Billed: $${historyTotals.totalAmount.toFixed(2)}`,
      40,
      62
    );

    let y = 84;
    for (const po of filteredHistoryPos) {
      if (y > 700) {
        doc.addPage();
        y = 44;
      }
      doc.setFillColor(241, 245, 249);
      doc.rect(40, y - 11, 532, 20, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(15, 23, 42);
      doc.text(
        `${po.destination.toUpperCase()} — PO #${po.poNumber} (${po.date})`,
        46,
        y + 2
      );
      doc.text(
        `${po.totalUnits} units  •  $${po.totalAmount.toFixed(2)}`,
        566,
        y + 2,
        { align: 'right' }
      );
      y += 20;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(51, 65, 85);
      for (const item of po.items) {
        if (y > 730) {
          doc.addPage();
          y = 44;
        }
        doc.text(item.sku.slice(0, 16), 46, y);
        doc.text(toTitleCase(item.name).slice(0, 48), 140, y);
        doc.text(`${item.qtySold} u`, 410, y, { align: 'right' });
        doc.text(`$${item.unitPrice.toFixed(2)}`, 485, y, { align: 'right' });
        doc.text(`$${item.totalAmount.toFixed(2)}`, 566, y, { align: 'right' });
        y += 14;
      }
      y += 8;
    }

    const dateStr = formatDateToYyyyMmDd(new Date());
    doc.save(`${getEffectiveBrandPrefix()}_Restaurant_Bar_PO_Sales_${dateStr}.pdf`);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Standardized App Top Bar */}
      <AppTopBar
        title="Restaurant & Bar PO Import"
        companyLogo={companyLogo ?? getCompanyLogo()}
        onBack={() => {
          if (activeTab === 'history') {
            setActiveTab('import');
          } else {
            onClose();
          }
        }}
      />

      {/* Mode Switcher Sub-Bar: Past Restaurant/Bar POs */}
      <div className="bg-slate-950 border-b border-slate-800/80 px-3.5 sm:px-6 py-2.5 shrink-0">
        <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setActiveTab(activeTab === 'history' ? 'import' : 'history');
              }}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition-all cursor-pointer ${
                activeTab === 'history'
                  ? 'bg-amber-500 text-slate-950 shadow-sm'
                  : 'bg-slate-900 text-slate-300 hover:text-white border border-slate-800'
              }`}
            >
              <Building2 className="w-3.5 h-3.5" />
              <span>Past Restaurant &amp; Bar POs</span>
              <span
                className={`px-1.5 py-0.2 rounded text-[10px] font-mono ${
                  activeTab === 'history'
                    ? 'bg-slate-950/20 text-slate-950'
                    : 'bg-slate-800 text-amber-300'
                }`}
              >
                {savedPos.length}
              </span>
            </button>
          </div>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,.xlsx,.xls,.tsv,text/csv"
        onChange={handleFileUpload}
        className="hidden"
      />

      {/* Body Content */}
      <main className="flex-1 max-w-5xl w-full mx-auto px-3.5 sm:px-6 pt-5 pb-[max(env(safe-area-inset-bottom,0px),5rem)] md:pb-10 space-y-5">
          {error && (
            <div className="p-3.5 rounded-2xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs font-semibold flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="flex-1">{error}</div>
              <button
                type="button"
                onClick={() => setError(null)}
                className="text-rose-300 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {activeTab === 'import' ? (
            commitSuccess ? (
              /* Post-Commit Confirmation Screen */
              <div className="py-8 px-4 max-w-xl mx-auto text-center space-y-5">
                <div className="w-16 h-16 rounded-3xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-400 flex items-center justify-center mx-auto shadow-lg">
                  <CheckCircle2 className="w-9 h-9" />
                </div>

                <div className="space-y-1.5">
                  <span className="px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-mono font-bold">
                    {commitSuccess.savedPo.destination} • PO #{commitSuccess.savedPo.poNumber}
                  </span>
                  <h3 className="text-xl font-black text-white">
                    Purchase Order Recorded as Sales!
                  </h3>
                  <p className="text-xs text-slate-300">
                    All items on this purchase order have been added to your Sales Report and Reorder Velocity engine.
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-3 bg-slate-950 border border-slate-800 rounded-2xl p-4 text-left">
                  <div>
                    <span className="text-[10px] font-mono uppercase text-slate-400 block">
                      Units Sold / Supplied
                    </span>
                    <span className="text-lg font-mono font-black text-emerald-400">
                      {commitSuccess.result.totalUnitsAdded.toLocaleString()} u
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-mono uppercase text-slate-400 block">
                      PO Sale Total
                    </span>
                    <span className="text-lg font-mono font-black text-amber-400">
                      ${commitSuccess.result.totalRevenueAdded.toFixed(2)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-mono uppercase text-slate-400 block">
                      Stock Deducted
                    </span>
                    <span className="text-lg font-mono font-black text-sky-400">
                      {commitSuccess.result.deductedFromBookQty
                        ? `-${commitSuccess.result.totalUnitsDeducted} u`
                        : 'No Deduction'}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                  {onOpenSalesReport && (
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        onOpenSalesReport();
                      }}
                      className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs flex items-center gap-1.5 cursor-pointer shadow-md"
                    >
                      <TrendingUp className="w-4 h-4" />
                      <span>Open Sales Report</span>
                    </button>
                  )}
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setCommitSuccess(null);
                        setRawSheet(null);
                        setDraftLines([]);
                        setFileName('');
                      }}
                      className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      <Upload className="w-4 h-4" />
                      <span>Import Another PO</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setCommitSuccess(null);
                        setActiveTab('history');
                      }}
                      className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
                    >
                      View Past Restaurant &amp; Bar POs
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {/* 1. Upload Dropzone (when no CSV file loaded yet) */}
                  {!rawSheet && draftLines.length === 0 && (
                    <div className="space-y-3">
                      <div
                        onClick={() => fileInputRef.current?.click()}
                        className="border-2 border-dashed border-amber-500/40 hover:border-amber-400 bg-slate-950/70 hover:bg-slate-950 rounded-3xl p-6 sm:p-8 text-center transition-all cursor-pointer space-y-3"
                      >
                        {isParsing ? (
                          <div className="py-6 space-y-2">
                            <Loader2 className="w-9 h-9 text-amber-400 animate-spin mx-auto" />
                            <p className="text-sm font-bold text-white">
                              Reading Purchase Order Rows from {fileName}...
                            </p>
                          </div>
                        ) : (
                          <>
                            <div className="w-14 h-14 rounded-2xl bg-amber-500/15 border border-amber-400/30 text-amber-300 flex items-center justify-center mx-auto">
                              <FileSpreadsheet className="w-7 h-7" />
                            </div>
                            <div className="space-y-1">
                              <h3 className="text-base font-black text-white">
                                Click to Upload a Restaurant or Bar CSV / Excel Purchase Order
                              </h3>
                              <p className="text-xs text-slate-400 max-w-lg mx-auto">
                                Supports <strong className="text-amber-300">.csv</strong>,{' '}
                                <strong className="text-amber-300">.xlsx</strong>, and{' '}
                                <strong className="text-amber-300">.xls</strong> spreadsheets. Automatically detects columns with interactive mapping dropdowns.
                              </p>
                            </div>
                          </>
                        )}
                      </div>

                      <div className="flex justify-center">
                        <button
                          type="button"
                          onClick={handleDownloadSamplePoCsv}
                          className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 border border-slate-800 hover:border-amber-400/50 text-xs font-bold flex items-center gap-2 cursor-pointer transition-colors"
                        >
                          <Download className="w-4 h-4 text-amber-400" />
                          <span>Download Sample CSV</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Interactive CSV Column Mapping Panel */}
                  {rawSheet && (
                    <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-xs font-mono font-bold text-emerald-400 block">
                            CSV Loaded: {fileName} ({rawSheet.rows.length} rows)
                          </span>
                          <span className="text-[11px] text-slate-400">
                            Verify or change how your CSV columns map to Purchase Order fields:
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 border border-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          <span>Change CSV File</span>
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <div>
                          <label className="text-[11px] font-bold text-amber-400 block mb-1">
                            SKU / Barcode Column
                          </label>
                          <select
                            value={columnMap.skuCol}
                            onChange={(e) => {
                              const next = {
                                ...columnMap,
                                skuCol: parseInt(e.target.value, 10),
                              };
                              setColumnMap(next);
                              applyMappingToSheet(rawSheet, next);
                            }}
                            className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-white"
                          >
                            <option value={-1}>-- None (Match by Product Name) --</option>
                            {rawSheet.headers.map((h, idx) => (
                              <option key={`sku-${idx}`} value={idx}>
                                Col {idx + 1}: {h}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-[11px] font-bold text-slate-300 block mb-1">
                            Product Name / Description Column
                          </label>
                          <select
                            value={columnMap.descCol}
                            onChange={(e) => {
                              const next = {
                                ...columnMap,
                                descCol: parseInt(e.target.value, 10),
                              };
                              setColumnMap(next);
                              applyMappingToSheet(rawSheet, next);
                            }}
                            className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-white"
                          >
                            <option value={-1}>-- Lookup from Catalog --</option>
                            {rawSheet.headers.map((h, idx) => (
                              <option key={`desc-${idx}`} value={idx}>
                                Col {idx + 1}: {h}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-[11px] font-bold text-emerald-400 block mb-1">
                            Quantity Supplied Column *
                          </label>
                          <select
                            value={columnMap.qtyCol}
                            onChange={(e) => {
                              const next = {
                                ...columnMap,
                                qtyCol: parseInt(e.target.value, 10),
                              };
                              setColumnMap(next);
                              applyMappingToSheet(rawSheet, next);
                            }}
                            className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-white"
                          >
                            {rawSheet.headers.map((h, idx) => (
                              <option key={`qty-${idx}`} value={idx}>
                                Col {idx + 1}: {h}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-[11px] font-bold text-slate-300 block mb-1">
                            Unit Cost / PO Price ($) Column
                          </label>
                          <select
                            value={columnMap.priceCol}
                            onChange={(e) => {
                              const next = {
                                ...columnMap,
                                priceCol: parseInt(e.target.value, 10),
                              };
                              setColumnMap(next);
                              applyMappingToSheet(rawSheet, next);
                            }}
                            className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-white"
                          >
                            <option value={-1}>-- Use Catalog Cost / Price --</option>
                            {rawSheet.headers.map((h, idx) => (
                              <option key={`price-${idx}`} value={idx}>
                                Col {idx + 1}: {h}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-[11px] font-bold text-slate-300 block mb-1">
                            PO Number Column (Optional)
                          </label>
                          <select
                            value={columnMap.poNumCol}
                            onChange={(e) => {
                              const next = {
                                ...columnMap,
                                poNumCol: parseInt(e.target.value, 10),
                              };
                              setColumnMap(next);
                              applyMappingToSheet(rawSheet, next);
                            }}
                            className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-white"
                          >
                            <option value={-1}>-- Use PO # Field Below --</option>
                            {rawSheet.headers.map((h, idx) => (
                              <option key={`po-${idx}`} value={idx}>
                                Col {idx + 1}: {h}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-[11px] font-bold text-slate-300 block mb-1">
                            Date Column (Optional)
                          </label>
                          <select
                            value={columnMap.dateCol}
                            onChange={(e) => {
                              const next = {
                                ...columnMap,
                                dateCol: parseInt(e.target.value, 10),
                              };
                              setColumnMap(next);
                              applyMappingToSheet(rawSheet, next);
                            }}
                            className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-white"
                          >
                            <option value={-1}>-- Use Date Field Below --</option>
                            {rawSheet.headers.map((h, idx) => (
                              <option key={`date-${idx}`} value={idx}>
                                Col {idx + 1}: {h}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                  )}

                {/* 2. PO Header Metadata & Sales Settings */}
                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    {/* Destination Outlet */}
                    <div>
                      <label className="text-[11px] font-mono uppercase text-slate-400 font-bold block mb-1.5">
                        Supplied To (Destination)
                      </label>
                      <div className="flex items-center gap-1.5">
                        {(['Restaurant', 'Bar', 'Custom'] as const).map((destOpt) => (
                          <button
                            key={destOpt}
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setDestination(destOpt);
                            }}
                            className={`flex-1 py-2 px-2.5 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
                              destination === destOpt
                                ? 'bg-amber-500 text-slate-950 border-amber-400 shadow-sm'
                                : 'bg-slate-900 text-slate-300 border-slate-800 hover:text-white'
                            }`}
                          >
                            {destOpt}
                          </button>
                        ))}
                      </div>
                      {destination === 'Custom' && (
                        <input
                          type="text"
                          value={customDestination}
                          onChange={(e) => setCustomDestination(e.target.value)}
                          placeholder="e.g. Banquet Hall, Rooftop Bar..."
                          className="mt-2 w-full px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-amber-400"
                        />
                      )}
                    </div>

                    {/* PO Number */}
                    <div>
                      <label className="text-[11px] font-mono uppercase text-slate-400 font-bold block mb-1.5">
                        Purchase Order #
                      </label>
                      <div className="relative">
                        <Hash className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={poNumber}
                          onChange={(e) => setPoNumber(e.target.value)}
                          placeholder="PO-1042"
                          className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs font-mono font-bold text-white focus:outline-none focus:border-amber-400"
                        />
                      </div>
                    </div>

                    {/* PO Date */}
                    <div>
                      <label className="text-[11px] font-mono uppercase text-slate-400 font-bold block mb-1.5">
                        Sale / Transfer Date
                      </label>
                      <div className="relative">
                        <Calendar className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="date"
                          value={poDateYmd}
                          onChange={(e) => setPoDateYmd(e.target.value)}
                          className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs font-mono font-bold text-white focus:outline-none focus:border-amber-400"
                        />
                      </div>
                    </div>

                    {/* Pricing Mode */}
                    <div>
                      <label className="text-[11px] font-mono uppercase text-slate-400 font-bold block mb-1.5">
                        Default Sale Pricing
                      </label>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setPricingMode('cost_or_po');
                          }}
                          className={`flex-1 py-2 px-2 rounded-xl text-[11px] font-extrabold border transition-all cursor-pointer ${
                            pricingMode === 'cost_or_po'
                              ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                              : 'bg-slate-900 text-slate-300 border-slate-800 hover:text-white'
                          }`}
                        >
                          PO / Unit Cost
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setPricingMode('retail');
                          }}
                          className={`flex-1 py-2 px-2 rounded-xl text-[11px] font-extrabold border transition-all cursor-pointer ${
                            pricingMode === 'retail'
                              ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                              : 'bg-slate-900 text-slate-300 border-slate-800 hover:text-white'
                          }`}
                        >
                          Retail Price
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Deduct Stock Checkbox & Summary Bar */}
                  <div className="pt-3 border-t border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <label className="flex items-center gap-2.5 text-xs font-bold text-slate-200 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={deductFromBookQty}
                        onChange={(e) => setDeductFromBookQty(e.target.checked)}
                        className="w-4 h-4 rounded accent-emerald-500 cursor-pointer"
                      />
                      <span>
                        Deduct supplied quantities from Store On-Hand Stock (<code className="text-emerald-300 font-mono">expectedQty</code>) &amp; include in Reorder Velocity
                      </span>
                    </label>

                    <div className="flex items-center gap-3 text-xs font-mono">
                      <span className="text-slate-400">
                        Lines: <strong className="text-white">{poSummary.lineCount}</strong>
                      </span>
                      <span className="text-slate-400">
                        Units: <strong className="text-emerald-400">{poSummary.totalUnits}</strong>
                      </span>
                      <span className="text-slate-400">
                        Total Sale: <strong className="text-amber-400">${poSummary.totalAmount.toFixed(2)}</strong>
                      </span>
                    </div>
                  </div>
                </div>

                {/* 3. Extracted / Staged PO Line Items Table */}
                {enrichedLines.length > 0 && (
                  <div className="bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden">
                    <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-900/60">
                      <div className="flex items-center gap-2">
                        <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-300">
                          Purchase Order Line Items ({enrichedLines.length})
                        </h4>
                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-mono font-bold">
                          {poSummary.matchedCount} Matched
                        </span>
                        {poSummary.unmatchedCount > 0 && (
                          <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px] font-mono font-bold">
                            {poSummary.unmatchedCount} Unmatched (Tap Link to Map)
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setDraftLines([]);
                          setRawSheet(null);
                          setFileName('');
                        }}
                        className="text-[11px] font-bold text-rose-400 hover:text-rose-300 cursor-pointer"
                      >
                        Clear All Lines
                      </button>
                    </div>

                    <div className="overflow-x-auto max-h-[340px]">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-800 text-[10px] font-mono uppercase text-slate-400 bg-slate-950 sticky top-0 z-10">
                            <th className="py-2.5 px-3">Status</th>
                            <th className="py-2.5 px-3">SKU / Code</th>
                            <th className="py-2.5 px-3">Product Description</th>
                            <th className="py-2.5 px-3 text-right">Qty Supplied</th>
                            <th className="py-2.5 px-3 text-right">Sale / PO Price ($)</th>
                            <th className="py-2.5 px-3 text-right">Line Total</th>
                            <th className="py-2.5 px-3 text-center">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {enrichedLines.map((row) => {
                            const isLinkingThis = linkingLineId === row.id;
                            const unitsPerCase = row.matchedItem?.unitsPerCase || 0;

                            return (
                              <React.Fragment key={row.id}>
                                <tr className="hover:bg-slate-900/50 transition-colors">
                                  <td className="py-2.5 px-3 whitespace-nowrap">
                                    {row.matchedItem ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-mono font-bold">
                                        <Check className="w-3 h-3" />
                                        {row.matchType === 'product_name' ? 'Name Match' : 'Matched'}
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setLinkingLineId(isLinkingThis ? null : row.id);
                                          setLinkSearchQuery(row.description || row.rawCode);
                                        }}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-[10px] font-mono font-bold cursor-pointer"
                                      >
                                        <Link2 className="w-3 h-3" />
                                        <span>Link Product</span>
                                      </button>
                                    )}
                                  </td>

                                  <td className="py-2.5 px-3 font-mono font-bold text-amber-400 whitespace-nowrap">
                                    {row.effectiveSku}
                                    {row.rawCode &&
                                      row.matchedItem &&
                                      row.rawCode.toLowerCase() !==
                                        row.matchedItem.sku.toLowerCase() && (
                                        <span className="block text-[10px] text-slate-400">
                                          PO Code: {row.rawCode}
                                        </span>
                                      )}
                                  </td>

                                  <td className="py-2.5 px-3">
                                    <div className="font-bold text-white">
                                      {toTitleCase(row.effectiveName)}
                                    </div>
                                    <div className="text-[10px] text-slate-400 flex items-center gap-2 mt-0.5">
                                      {row.matchedItem ? (
                                        <>
                                          <span>
                                            On-Hand: <strong className="text-slate-200">{row.matchedItem.expectedQty}</strong>
                                          </span>
                                          {row.matchedItem.cost !== undefined && (
                                            <span>
                                              • Cost: <strong className="text-slate-200">${row.matchedItem.cost.toFixed(2)}</strong>
                                            </span>
                                          )}
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setLinkingLineId(isLinkingThis ? null : row.id);
                                              setLinkSearchQuery(row.description || '');
                                            }}
                                            className="text-sky-400 hover:underline cursor-pointer ml-1"
                                          >
                                            Change
                                          </button>
                                        </>
                                      ) : (
                                        <span className="text-amber-300/90">
                                          CSV Description: &ldquo;{row.description}&rdquo;
                                        </span>
                                      )}
                                    </div>
                                  </td>

                                  <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                    <div className="inline-flex items-center justify-end gap-1">
                                      <input
                                        ref={(el) => {
                                          qtyInputRefs.current[row.id] = el;
                                        }}
                                        type="number"
                                        min="0"
                                        step="any"
                                        value={row.qty}
                                        onFocus={(e) => e.currentTarget.select()}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            e.preventDefault();
                                            quickAddSearchInputRef.current?.focus();
                                            quickAddSearchInputRef.current?.select();
                                          }
                                        }}
                                        onChange={(e) => {
                                          const val = Math.max(0, parseFloat(e.target.value) || 0);
                                          setDraftLines((prev) =>
                                            prev.map((l) =>
                                              l.id === row.id ? { ...l, qty: val } : l
                                            )
                                          );
                                        }}
                                        className="w-16 px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-right font-mono font-bold text-emerald-400 focus:outline-none focus:border-emerald-400"
                                      />
                                      {unitsPerCase > 1 && (
                                        <button
                                          type="button"
                                          onClick={() => handleToggleCasePack(row.id, unitsPerCase)}
                                          title={`Multiply/divide by ${unitsPerCase} units per case`}
                                          className={`px-1.5 py-1 rounded text-[10px] font-mono font-bold border cursor-pointer ${
                                            row.isCaseMultiplierApplied
                                              ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                                              : 'bg-slate-900 text-cyan-300 border-slate-700 hover:border-cyan-400'
                                          }`}
                                        >
                                          ×{unitsPerCase}cs
                                        </button>
                                      )}
                                    </div>
                                  </td>

                                  <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                    <input
                                      type="number"
                                      min="0"
                                      step="0.01"
                                      value={
                                        row.customUnitPrice !== undefined
                                          ? row.customUnitPrice
                                          : row.effectiveUnitPrice.toFixed(2)
                                      }
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        setDraftLines((prev) =>
                                          prev.map((l) =>
                                            l.id === row.id ? { ...l, customUnitPrice: val } : l
                                          )
                                        );
                                      }}
                                      className="w-20 px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-right font-mono font-bold text-white focus:outline-none focus:border-amber-400"
                                    />
                                  </td>

                                  <td className="py-2.5 px-3 text-right font-mono font-bold text-amber-300 whitespace-nowrap">
                                    ${row.extendedTotal.toFixed(2)}
                                  </td>

                                  <td className="py-2.5 px-3 text-center">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setDraftLines((prev) =>
                                          prev.filter((l) => l.id !== row.id)
                                        )
                                      }
                                      className="p-1 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-slate-800 cursor-pointer"
                                      title="Remove line"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </td>
                                </tr>

                                {/* Inline Product Linker Drawer */}
                                {isLinkingThis && (
                                  <tr className="bg-slate-900/95 border-b border-amber-500/30">
                                    <td colSpan={7} className="p-3 space-y-2.5">
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="text-xs font-bold text-amber-300 flex items-center gap-1.5">
                                          <Link2 className="w-3.5 h-3.5" />
                                          <span>
                                            Link &ldquo;{row.description}&rdquo; to Store Catalog Product:
                                          </span>
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => setLinkingLineId(null)}
                                          className="text-xs text-slate-400 hover:text-white cursor-pointer"
                                        >
                                          Cancel
                                        </button>
                                      </div>

                                      <div className="relative">
                                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                                        <input
                                          type="text"
                                          value={linkSearchQuery}
                                          onChange={(e) => setLinkSearchQuery(e.target.value)}
                                          placeholder="Search store catalog by product name, SKU, or barcode..."
                                          className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:border-amber-400"
                                          autoFocus
                                        />
                                      </div>

                                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto">
                                        {linkCatalogSuggestions.map((catItem) => (
                                          <button
                                            key={catItem.id}
                                            type="button"
                                            onClick={() => {
                                              soundFx.playScanSuccess();
                                              pendingFocusLineIdRef.current = row.id;
                                              const hasCasePack = Boolean(
                                                catItem.unitsPerCase && catItem.unitsPerCase > 1
                                              );
                                              setDraftLines((prev) =>
                                                prev.map((l) =>
                                                  l.id === row.id
                                                    ? {
                                                        ...l,
                                                        manualMatchedItem: catItem,
                                                        qty:
                                                          hasCasePack && !l.isCaseMultiplierApplied
                                                            ? Number(
                                                                (
                                                                  l.qty *
                                                                  (catItem.unitsPerCase || 1)
                                                                ).toFixed(2)
                                                              )
                                                            : l.qty,
                                                        isCaseMultiplierApplied:
                                                          hasCasePack || l.isCaseMultiplierApplied,
                                                        customUnitPrice:
                                                          l.customUnitPrice ??
                                                          (catItem.cost !== undefined
                                                            ? catItem.cost.toFixed(2)
                                                            : undefined),
                                                      }
                                                    : l
                                                )
                                              );
                                              setLinkingLineId(null);
                                            }}
                                            className="p-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 hover:border-amber-400/50 text-left flex items-center justify-between gap-2 cursor-pointer"
                                          >
                                            <div className="min-w-0">
                                              <div className="text-xs font-bold text-white truncate">
                                                {toTitleCase(catItem.name)}
                                              </div>
                                              <div className="text-[10px] font-mono text-slate-400">
                                                SKU: {catItem.sku} • Stock: {catItem.expectedQty}
                                              </div>
                                            </div>
                                            <span className="text-xs font-mono font-bold text-emerald-400 shrink-0">
                                              ${(catItem.cost ?? catItem.sellingPrice ?? 0).toFixed(2)}
                                            </span>
                                          </button>
                                        ))}
                                      </div>
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* 4. Quick-Add Catalog Item by Barcode / Search */}
                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                      <Plus className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Add Product to Purchase Order by Barcode or Search</span>
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        ref={quickAddSearchInputRef}
                        type="text"
                        value={quickAddQuery}
                        onChange={(e) => setQuickAddQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && quickAddSuggestions.length > 0) {
                            e.preventDefault();
                            handleAddCatalogItemToPo(quickAddSuggestions[0]);
                          }
                        }}
                        placeholder="Scan barcode or type alcohol brand / SKU to add to this PO..."
                        className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-400"
                      />
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[11px] font-mono text-slate-400">Qty:</span>
                      <input
                        type="number"
                        min="1"
                        value={quickAddQty}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => setQuickAddQty(e.target.value)}
                        className="w-16 px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs font-mono font-bold text-white text-right"
                      />
                    </div>
                  </div>

                  {quickAddSuggestions.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                      {quickAddSuggestions.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleAddCatalogItemToPo(item)}
                          className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 hover:border-emerald-400/50 text-left flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-white truncate">
                              {toTitleCase(item.name)}
                            </div>
                            <div className="text-[10px] font-mono text-slate-400">
                              SKU: {item.sku} • Stock: {item.expectedQty} • Cost: $
                              {(item.cost ?? 0).toFixed(2)}
                            </div>
                          </div>
                          <span className="px-2 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 text-[10px] font-mono font-bold shrink-0">
                            + Add
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )
          ) : (
            /* =============================================================== */
            /* TAB 2: PAST RESTAURANT & BAR PURCHASE ORDERS (SALES HISTORY)     */
            /* =============================================================== */
            <div className="space-y-4">
              {/* Summary KPI Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3">
                  <span className="text-[10px] font-mono uppercase text-slate-400 block">
                    Total POs Imported
                  </span>
                  <span className="text-lg font-mono font-black text-white">
                    {filteredHistoryPos.length} POs
                  </span>
                </div>
                <div className="bg-slate-950 border border-emerald-500/30 rounded-2xl p-3">
                  <span className="text-[10px] font-mono uppercase text-emerald-300 block">
                    Units Supplied (Sold)
                  </span>
                  <span className="text-lg font-mono font-black text-emerald-400">
                    {historyTotals.totalUnits.toLocaleString()} units
                  </span>
                </div>
                <div className="bg-slate-950 border border-amber-500/30 rounded-2xl p-3">
                  <span className="text-[10px] font-mono uppercase text-amber-300 block">
                    Restaurant PO Sales
                  </span>
                  <span className="text-lg font-mono font-black text-amber-400">
                    ${historyTotals.restaurantTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="bg-slate-950 border border-sky-500/30 rounded-2xl p-3">
                  <span className="text-[10px] font-mono uppercase text-sky-300 block">
                    Bar PO Sales
                  </span>
                  <span className="text-lg font-mono font-black text-sky-400">
                    ${historyTotals.barTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>
              </div>

              {/* Filter & Export Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 bg-slate-950 p-1 rounded-xl border border-slate-800">
                  {(['ALL', 'Restaurant', 'Bar'] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setHistoryDestFilter(tab)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                        historyDestFilter === tab
                          ? 'bg-amber-500 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {tab === 'ALL' ? 'All Destinations' : tab}
                    </button>
                  ))}
                </div>

                {filteredHistoryPos.length > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleExportHistoryPdf}
                      className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black flex items-center gap-1.5 cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>Export PO Sales PDF</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleExportHistoryCsv}
                      className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-slate-700 flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Export CSV</span>
                    </button>
                  </div>
                )}
              </div>

              {/* PO List */}
              {filteredHistoryPos.length === 0 ? (
                <div className="py-12 text-center bg-slate-950 border border-slate-800 rounded-2xl space-y-2">
                  <Building2 className="w-9 h-9 text-slate-600 mx-auto" />
                  <p className="text-sm font-bold text-white">
                    No Restaurant or Bar Purchase Orders Yet
                  </p>
                  <p className="text-xs text-slate-400 max-w-md mx-auto">
                    Import a CSV or Excel Purchase Order on the Import tab to record Restaurant or Bar alcohol supplies as sales.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredHistoryPos.map((po) => {
                    const isExpanded = expandedPoId === po.id;
                    const isBar = po.destination.toLowerCase().includes('bar');
                    return (
                      <div
                        key={po.id}
                        className="bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden"
                      >
                        <div
                          onClick={() => setExpandedPoId(isExpanded ? null : po.id)}
                          className="p-3.5 sm:p-4 flex items-center justify-between gap-3 cursor-pointer hover:bg-slate-900/60 transition-colors"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span
                              className={`px-2.5 py-1 rounded-xl text-xs font-mono font-black shrink-0 ${
                                isBar
                                  ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30'
                                  : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                              }`}
                            >
                              {po.destination}
                            </span>
                            <div className="min-w-0">
                              <div className="text-sm font-black text-white truncate">
                                PO #{po.poNumber}{' '}
                                <span className="text-xs font-mono font-normal text-slate-400">
                                  • {po.date}
                                </span>
                              </div>
                              <div className="text-[11px] font-mono text-slate-400">
                                {po.totalSkus} SKUs • {po.totalUnits} units supplied
                                {po.fileName ? ` • ${po.fileName}` : ''}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-3 shrink-0">
                            <span className="text-sm font-mono font-black text-emerald-400">
                              ${po.totalAmount.toFixed(2)}
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSavedPos(deleteInternalTransferPoSync(po.id));
                              }}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-slate-800 cursor-pointer"
                              title="Remove PO log entry"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                            {isExpanded ? (
                              <ChevronUp className="w-4 h-4 text-slate-400" />
                            ) : (
                              <ChevronDown className="w-4 h-4 text-slate-400" />
                            )}
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="border-t border-slate-800 bg-slate-900/40 p-3 overflow-x-auto">
                            <table className="w-full text-left border-collapse text-xs">
                              <thead>
                                <tr className="border-b border-slate-800 text-[10px] font-mono uppercase text-slate-400">
                                  <th className="py-1.5 px-2">SKU</th>
                                  <th className="py-1.5 px-2">Product Name</th>
                                  <th className="py-1.5 px-2 text-right">Qty Sold</th>
                                  <th className="py-1.5 px-2 text-right">Unit Price</th>
                                  <th className="py-1.5 px-2 text-right">Total</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-800/60">
                                {po.items.map((item) => (
                                  <tr key={item.id}>
                                    <td className="py-1.5 px-2 font-mono text-amber-400">
                                      {item.sku}
                                    </td>
                                    <td className="py-1.5 px-2 font-semibold text-white">
                                      {toTitleCase(item.name)}
                                    </td>
                                    <td className="py-1.5 px-2 text-right font-mono text-emerald-400 font-bold">
                                      {item.qtySold}
                                    </td>
                                    <td className="py-1.5 px-2 text-right font-mono text-slate-300">
                                      ${item.unitPrice.toFixed(2)}
                                    </td>
                                    <td className="py-1.5 px-2 text-right font-mono text-amber-300 font-bold">
                                      ${item.totalAmount.toFixed(2)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          {/* Bottom Footer Actions */}
          {activeTab === 'import' && !commitSuccess && (
            <div className="p-4 sm:p-5 rounded-2xl border border-slate-800 bg-slate-900 flex flex-wrap items-center justify-between gap-3 shadow-lg">
              <div className="text-xs text-slate-300">
                {enrichedLines.length > 0 ? (
                  <span>
                    Ready to record <strong className="text-white">{poSummary.totalUnits} units</strong> across{' '}
                    <strong className="text-white">{poSummary.lineCount} items</strong> as{' '}
                    <strong className="text-amber-300">{effectiveDestination}</strong> sales.
                  </span>
                ) : (
                  <span>Upload a CSV / Excel Purchase Order or search above to add items.</span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={enrichedLines.length === 0 || isSubmitting}
                  onClick={handleCommitPoAsSales}
                  className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-black text-xs flex items-center gap-1.5 shadow-lg shadow-emerald-500/20 cursor-pointer transition-all"
                >
                  {isSubmitting ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Check className="w-4 h-4 stroke-[2.5]" />
                  )}
                  <span>Record PO as Sales (${poSummary.totalAmount.toFixed(2)})</span>
                </button>
              </div>
            </div>
          )}
        </main>
    </div>
  );
}
