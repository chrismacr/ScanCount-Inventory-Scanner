import React, { useState, useRef, useMemo } from 'react';
import {
  Upload,
  FileSpreadsheet,
  X,
  Check,
  Download,
  AlertCircle,
  TrendingUp,
  Sparkles,
  CheckCircle2,
  Search,
  ArrowRight,
  Loader2,
  ShieldCheck,
  Layers,
} from 'lucide-react';
import { InventoryItem, InventorySession } from '../types/inventory';
import {
  parseSpreadsheetFile,
  extractSheetData,
  ParsedCsvData,
  downloadCsvFile,
} from '../utils/csvParser';
import {
  buildPosBarcodeMatcher,
  cleanPosSkuString,
  commitPosSalesCsvUpload,
  commitInternalTransferPo,
  formatDateToYyyyMmDd,
  formatPosSaleDateYyyyMmDd,
  PosBarcodeMatchType,
  PosSalesCsvCommitResult,
  PosSalesCsvRowInput,
} from '../services/localProductDb';
import { parsePdfPoToSpreadsheetData } from '../utils/pdfPoParser';
import { soundFx } from '../utils/audio';
import { toTitleCase, normalizeSearchQuery, matchesSearch } from '../utils/textUtils';
import { getCompanyLogo } from '../utils/branding';
import { AppTopBar } from './AppTopBar';

interface SalesCsvUploadModalProps {
  session: InventorySession;
  companyLogo?: string | null;
  onClose: () => void;
  onSalesUploaded?: (result: PosSalesCsvCommitResult, fileName: string) => void;
  onCommittedSales?: (
    updatedCatalog: InventoryItem[],
    summary: {
      totalUnitsSold: number;
      uniqueSkusSold: number;
      totalRevenue: number;
      totalProfit: number;
    }
  ) => void;
  onOpenTopSellersReport?: () => void;
}

interface SalesColumnMapping {
  dateCol: number;
  skuCol: number;
  qtyCol: number;
  descCol: number;
  priceCol: number;
  costCol: number;
}

interface PreviewSaleRow extends PosSalesCsvRowInput {
  matchedItem?: InventoryItem;
  matchType: PosBarcodeMatchType;
  matchedCatalogBarcode?: string;
  effectiveSku: string;
  effectiveName: string;
  effectivePrice: number;
  effectiveCost: number;
  revenue: number;
  profit: number;
}

function isLineTotalHeaderName(header: string | undefined): boolean {
  const norm = (header || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!norm) return false;
  return [
    'extprice',
    'extendedprice',
    'extended',
    'extamt',
    'linetotal',
    'totalsales',
    'netsales',
    'grosssales',
    'salesamount',
    'saleamount',
    'totalrevenue',
    'revenue',
    'amount',
    'total',
  ].some((cand) => norm === cand || norm.includes(cand));
}

function guessSalesColumnMapping(headers: string[]): SalesColumnMapping {
  const norm = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));

  const findCol = (candidates: string[], fallback = -1): number => {
    for (const cand of candidates) {
      const exactIdx = norm.findIndex((h) => h === cand);
      if (exactIdx !== -1) return exactIdx;
    }
    for (const cand of candidates) {
      const partIdx = norm.findIndex((h) => h.includes(cand));
      if (partIdx !== -1) return partIdx;
    }
    return fallback;
  };

  const dateCol = findCol(
    ['date', 'saledate', 'trandate', 'transdate', 'timestamp', 'day', 'invoicedate'],
    -1
  );
  const skuCol = findCol(
    ['sku', 'barcode', 'upc', 'itemno', 'itemnumber', 'partno', 'code', 'plu', 'alu'],
    0
  );
  const qtyCol = findCol(
    [
      'qtysold',
      'quantitysold',
      'unitssold',
      'sold',
      'quantity',
      'qty',
      'units',
      'quan',
      'count',
    ],
    -1
  );
  const descCol = findCol(
    ['description', 'desc', 'name', 'itemname', 'product', 'productname', 'title', 'item'],
    -1
  );
  const priceCol = findCol(
    [
      'unitprice',
      'sellingprice',
      'sellprice',
      'retailprice',
      'retail',
      'price',
      'extprice',
      'extendedprice',
      'linetotal',
      'totalsales',
      'netsales',
      'revenue',
      'sales',
      'amount',
      'total',
    ],
    -1
  );
  const costCol = findCol(['cost', 'unitcost', 'avgcost', 'wholesale', 'buyprice', 'extcost'], -1);

  return {
    dateCol,
    skuCol: skuCol >= 0 ? skuCol : 0,
    qtyCol: qtyCol >= 0 ? qtyCol : headers.length > 2 ? 2 : 1,
    descCol,
    priceCol,
    costCol,
  };
}

function parseCurrencyNumber(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  const cleaned = String(raw).replace(/[$,\s]/g, '').trim();
  if (!cleaned) return undefined;
  const num = parseFloat(cleaned);
  return isNaN(num) ? undefined : num;
}

function parseQuantityNumber(raw: string | undefined): number {
  if (raw === undefined || raw === null) return 0;
  const cleaned = String(raw).replace(/[,\s]/g, '').trim();
  if (!cleaned) return 0;
  const num = parseFloat(cleaned);
  return isNaN(num) ? 0 : num;
}

export function downloadSampleSalesTransactionsCsv(items: InventoryItem[] = []): void {
  const now = new Date();
  const todayStr = formatDateToYyyyMmDd(now);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const yesterdayStr = formatDateToYyyyMmDd(yesterday);

  const sampleItems = items.slice(0, 5);
  const headers = ['Date', 'SKU', 'Quantity', 'Description', 'Price', 'Cost'];
  const rows: string[][] = [];

  if (sampleItems.length > 0) {
    sampleItems.forEach((item, idx) => {
      const rowDate = idx % 2 === 0 ? todayStr : yesterdayStr;
      rows.push([
        rowDate,
        item.sku.trim(),
        String((idx + 1) * 3),
        `"${item.name.replace(/"/g, '""')}"`,
        (item.sellingPrice ?? 14.99).toFixed(2),
        (item.cost ?? 8.5).toFixed(2),
      ]);
    });
  } else {
    rows.push(
      [todayStr, '082184090466', '6', '"Jack Daniels Old No 7 750ml"', '24.99', '16.50'],
      [todayStr, '085000012345', '12', '"Titos Handmade Vodka 750ml"', '21.99', '14.20'],
      [yesterdayStr, '750105531088', '4', '"Patron Silver Tequila 750ml"', '49.99', '34.00'],
      [yesterdayStr, '018200530470', '18', '"Bud Light 12pk 12oz Cans"', '15.99', '11.40']
    );
  }

  const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
  downloadCsvFile(csv, 'Sample_Sales_Transactions.csv');
}

export function SalesCsvUploadModal({
  session,
  companyLogo,
  onClose,
  onSalesUploaded,
  onCommittedSales,
  onOpenTopSellersReport,
}: SalesCsvUploadModalProps) {
  const [parsedData, setParsedData] = useState<ParsedCsvData | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [mapping, setMapping] = useState<SalesColumnMapping>({
    dateCol: 0,
    skuCol: 1,
    qtyCol: 2,
    descCol: 3,
    priceCol: 4,
    costCol: 5,
  });
  const [priceColMode, setPriceColMode] = useState<'unit_price' | 'line_total'>('unit_price');
  const [dateMode, setDateMode] = useState<'all' | 'filter_date' | 'override_date'>('all');
  const [defaultDateYmd, setDefaultDateYmd] = useState<string>(() =>
    formatDateToYyyyMmDd(new Date())
  );
  const [summaryPeriodSpanDays, setSummaryPeriodSpanDays] = useState<number>(365);
  const [deductFromBookQty, setDeductFromBookQty] = useState<boolean>(false);
  const [isPdfPoFile, setIsPdfPoFile] = useState<boolean>(false);
  const [pdfPoNumber, setPdfPoNumber] = useState<string>('');
  const [pdfDestination, setPdfDestination] = useState<string>('Restaurant');
  const [previewFilter, setPreviewFilter] = useState<
    'all' | 'matched' | 'fuzzy_matched' | 'unmatched'
  >('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [isParsing, setIsParsing] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [uploadSuccessResult, setUploadSuccessResult] =
    useState<PosSalesCsvCommitResult | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const detectDefaultSummarySpan = (name: string, dateColIdx: number): number => {
    const lower = name.toLowerCase();
    if (/(year|annual|ytd|365|12m|2024|2025|2026)/i.test(lower) && dateColIdx < 0) {
      return 365;
    }
    if (/(quarter|q1|q2|q3|q4|90d)/i.test(lower) && dateColIdx < 0) {
      return 90;
    }
    if (/(month|mtd|30d)/i.test(lower) && dateColIdx < 0) {
      return 30;
    }
    if (/(week|7d)/i.test(lower) && dateColIdx < 0) {
      return 7;
    }
    return dateColIdx < 0 ? 365 : 1;
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setError(null);
    setUploadSuccessResult(null);
    setIsParsing(true);
    setFileName(file.name);

    try {
      const lowerName = file.name.toLowerCase();
      if (lowerName.endsWith('.pdf') || file.type === 'application/pdf') {
        const pdfResult = await parsePdfPoToSpreadsheetData(file, session.items);
        if (pdfResult.parsedData.rows.length === 0) {
          setError('No product line items were detected in this PDF Purchase Order.');
          setParsedData(null);
        } else {
          setIsPdfPoFile(true);
          setPdfPoNumber(pdfResult.poNumber);
          setPdfDestination(pdfResult.detectedDestination || 'Restaurant');
          setDefaultDateYmd(pdfResult.dateYmd);
          setDeductFromBookQty(true);
          setParsedData(pdfResult.parsedData);
          const guessed = guessSalesColumnMapping(pdfResult.parsedData.headers);
          setMapping(guessed);
          setSummaryPeriodSpanDays(1);
          setPriceColMode(
            guessed.priceCol >= 0 && isLineTotalHeaderName(pdfResult.parsedData.headers[guessed.priceCol])
              ? 'line_total'
              : 'unit_price'
          );
          setDateMode('all');
          soundFx.playScanSuccess();
        }
      } else {
        setIsPdfPoFile(false);
        const data = await parseSpreadsheetFile(file);
        if (data.headers.length === 0 || data.rows.length === 0) {
          setError('The selected file appears to be empty or has no data rows.');
          setParsedData(null);
        } else {
          setParsedData(data);
          const guessed = guessSalesColumnMapping(data.headers);
          setMapping(guessed);
          setSummaryPeriodSpanDays(detectDefaultSummarySpan(file.name, guessed.dateCol));
          setPriceColMode(
            guessed.priceCol >= 0 && isLineTotalHeaderName(data.headers[guessed.priceCol])
              ? 'line_total'
              : 'unit_price'
          );
          setDateMode('all');
          soundFx.playScanSuccess();
        }
      }
    } catch (err: any) {
      setError(err?.message || 'Could not parse the selected Sales or Purchase Order file.');
      setParsedData(null);
    } finally {
      setIsParsing(false);
    }
  };

  const handleSheetChange = (sheetName: string) => {
    if (!parsedData?.workbook) return;
    const sheetFileType =
      parsedData.fileType === 'xlsx' || parsedData.fileType === 'xls'
        ? parsedData.fileType
        : 'other';
    const nextData = extractSheetData(parsedData.workbook, sheetName, sheetFileType);
    setParsedData(nextData);
    const guessed = guessSalesColumnMapping(nextData.headers);
    setMapping(guessed);
    setSummaryPeriodSpanDays(detectDefaultSummarySpan(fileName, guessed.dateCol));
    setPriceColMode(
      guessed.priceCol >= 0 && isLineTotalHeaderName(nextData.headers[guessed.priceCol])
        ? 'line_total'
        : 'unit_price'
    );
    setDateMode('all');
  };

  // Detect if the uploaded file looks like an Inventory / Catalog snapshot instead of a Sales file
  const inventoryFileWarning = useMemo<string | null>(() => {
    if (!parsedData || isPdfPoFile) return null;
    const normHeaders = parsedData.headers.map((h) =>
      (h || '').toLowerCase().replace(/[^a-z0-9]/g, '')
    );
    const hasStockSnapshotCols = normHeaders.some((h) =>
      [
        'expectedqty',
        'countedqty',
        'onhand',
        'qtyonhand',
        'qoh',
        'minstock',
        'reorderpoint',
        'parlevel',
        'alternatebarcodes',
      ].includes(h)
    );
    const hasExplicitSalesCols = normHeaders.some((h) =>
      [
        'qtysold',
        'quantitysold',
        'unitssold',
        'saledate',
        'trandate',
        'transdate',
        'totalsales',
        'netsales',
        'invoice',
        'invoiceno',
      ].includes(h)
    );
    if (hasStockSnapshotCols && !hasExplicitSalesCols) {
      return 'This file contains inventory stock columns (such as On Hand / Expected Qty / Min Stock) and no explicit Sales Date or Qty Sold column. Make sure this is your POS Sales export and not a Product Catalog / Stock Count file.';
    }
    return null;
  }, [parsedData, isPdfPoFile]);

  // Build POS barcode matcher once per catalog change
  const barcodeMatcher = useMemo(
    () => buildPosBarcodeMatcher(session.items),
    [session.items]
  );

  // Detect all unique YYYY-MM-DD dates present in the uploaded CSV
  const availableCsvDates = useMemo<string[]>(() => {
    if (!parsedData || mapping.dateCol < 0) return [];
    const dateSet = new Set<string>();
    parsedData.rows.forEach((row) => {
      const cellDate = String(row[mapping.dateCol] ?? '').trim();
      if (cellDate) {
        dateSet.add(formatPosSaleDateYyyyMmDd(cellDate));
      }
    });
    return Array.from(dateSet).sort();
  }, [parsedData, mapping.dateCol]);

  // Compute live preview rows
  const previewRows = useMemo<PreviewSaleRow[]>(() => {
    if (!parsedData) return [];
    const fallbackTodayYmd = formatDateToYyyyMmDd(new Date());
    const result: PreviewSaleRow[] = [];

    parsedData.rows.forEach((row, idx) => {
      const cellDate = mapping.dateCol >= 0 ? String(row[mapping.dateCol] ?? '').trim() : '';
      const csvRowDate = cellDate
        ? formatPosSaleDateYyyyMmDd(cellDate)
        : defaultDateYmd || fallbackTodayYmd;

      if (dateMode === 'filter_date' && csvRowDate !== defaultDateYmd) {
        return;
      }

      const rawDate =
        dateMode === 'override_date'
          ? formatPosSaleDateYyyyMmDd(defaultDateYmd || fallbackTodayYmd)
          : csvRowDate;

      const rawSku = mapping.skuCol >= 0 ? cleanPosSkuString(row[mapping.skuCol] ?? '') : '';
      const qtySold = mapping.qtyCol >= 0 ? parseQuantityNumber(row[mapping.qtyCol]) : 0;
      const description =
        mapping.descCol >= 0 ? String(row[mapping.descCol] ?? '').trim() : '';
      const rawPriceVal =
        mapping.priceCol >= 0 ? parseCurrencyNumber(row[mapping.priceCol]) : undefined;
      const unitPrice =
        rawPriceVal !== undefined && rawPriceVal >= 0
          ? priceColMode === 'line_total' && qtySold > 0
            ? Number((rawPriceVal / qtySold).toFixed(4))
            : rawPriceVal
          : undefined;
      const unitCost =
        mapping.costCol >= 0 ? parseCurrencyNumber(row[mapping.costCol]) : undefined;

      if (!rawSku && !description && qtySold === 0) return;
      if (qtySold <= 0) return;

      const match = barcodeMatcher(rawSku, description);
      const matchedItem = match.item;

      const effectiveSku = matchedItem ? matchedItem.sku : rawSku || `ROW-${idx + 1}`;
      const effectiveName = matchedItem
        ? matchedItem.name
        : description || `Item ${effectiveSku}`;
      const effectiveCost =
        unitCost !== undefined && unitCost >= 0 ? unitCost : matchedItem?.cost || 0;
      const effectivePrice =
        unitPrice !== undefined && unitPrice >= 0
          ? unitPrice
          : matchedItem?.sellingPrice !== undefined
          ? matchedItem.sellingPrice
          : effectiveCost > 0
          ? Number((effectiveCost * 1.5).toFixed(2))
          : 0;

      const revenue =
        rawPriceVal !== undefined && rawPriceVal >= 0 && priceColMode === 'line_total'
          ? Number(rawPriceVal.toFixed(2))
          : Number((qtySold * effectivePrice).toFixed(2));
      const profit = Number((revenue - qtySold * effectiveCost).toFixed(2));

      const effectivePeriodSpan =
        !isPdfPoFile && (mapping.dateCol < 0 || dateMode === 'override_date')
          ? summaryPeriodSpanDays
          : undefined;

      result.push({
        rowIndex: idx + 1,
        rawDate,
        rawSku,
        qtySold,
        description,
        unitPrice,
        unitCost,
        periodSpanDays: effectivePeriodSpan,
        matchedItem,
        matchType: match.matchType,
        matchedCatalogBarcode: match.matchedCatalogBarcode,
        effectiveSku,
        effectiveName,
        effectivePrice,
        effectiveCost,
        revenue,
        profit,
      });
    });

    return result;
  }, [
    parsedData,
    mapping,
    priceColMode,
    barcodeMatcher,
    dateMode,
    defaultDateYmd,
    isPdfPoFile,
    summaryPeriodSpanDays,
  ]);

  const previewStats = useMemo(() => {
    let totalUnits = 0;
    let totalRevenue = 0;
    let totalProfit = 0;
    let exactMatched = 0;
    let fuzzyMatched = 0; // stripped_check_digit or leading_zero
    let descMatched = 0;
    let unmatched = 0;
    const dailySkuKeys = new Set<string>();

    for (const r of previewRows) {
      totalUnits += r.qtySold;
      totalRevenue += r.revenue;
      totalProfit += r.profit;
      dailySkuKeys.add(`${r.rawDate}|${r.effectiveSku.toLowerCase()}`);
      if (r.matchType === 'exact') exactMatched++;
      else if (r.matchType === 'stripped_check_digit' || r.matchType === 'leading_zero') {
        fuzzyMatched++;
      } else if (r.matchType === 'description') {
        descMatched++;
      } else {
        unmatched++;
      }
    }

    return {
      totalRows: previewRows.length,
      compactedDailySkuCount: dailySkuKeys.size,
      totalUnits: Number(totalUnits.toFixed(2)),
      totalRevenue: Number(totalRevenue.toFixed(2)),
      totalProfit: Number(totalProfit.toFixed(2)),
      totalMatched: exactMatched + fuzzyMatched + descMatched,
      exactMatched,
      fuzzyMatched,
      descMatched,
      unmatched,
    };
  }, [previewRows]);

  const filteredPreviewRows = useMemo(() => {
    const q = normalizeSearchQuery(searchQuery);
    return previewRows.filter((r) => {
      if (previewFilter === 'matched' && !r.matchedItem) return false;
      if (
        previewFilter === 'fuzzy_matched' &&
        r.matchType !== 'stripped_check_digit' &&
        r.matchType !== 'leading_zero'
      ) {
        return false;
      }
      if (previewFilter === 'unmatched' && r.matchedItem) return false;

      if (q) {
        const matchRaw = matchesSearch(r.rawSku, q);
        const matchEff = matchesSearch(r.effectiveSku, q);
        const matchName = matchesSearch(r.effectiveName, q);
        const matchDesc = matchesSearch(r.description, q);
        return matchRaw || matchEff || matchName || matchDesc;
      }
      return true;
    });
  }, [previewRows, previewFilter, searchQuery]);

  const handleDownloadSampleSalesCsv = () => {
    soundFx.playKeyClick();
    downloadSampleSalesTransactionsCsv(session.items);
  };

  const handleCommitUpload = async () => {
    if (previewRows.length === 0) return;
    setIsSubmitting(true);
    setError(null);
    try {
      let res: PosSalesCsvCommitResult;
      if (isPdfPoFile) {
        const poCommit = await commitInternalTransferPo(session.items, {
          poNumber: pdfPoNumber || 'INTERNAL-PO',
          destination: pdfDestination || 'Restaurant',
          dateYmd: defaultDateYmd,
          fileName: fileName || 'Purchase_Order.pdf',
          deductFromBookQty,
          rows: previewRows,
        });
        res = poCommit.commitResult;
      } else {
        const effectivePeriodSpan =
          mapping.dateCol < 0 || dateMode === 'override_date'
            ? summaryPeriodSpanDays
            : undefined;
        res = await commitPosSalesCsvUpload(session.items, previewRows, {
          fileName: fileName || 'POS_Sales.csv',
          deductFromBookQty,
          periodSpanDays: effectivePeriodSpan,
        });
      }
      soundFx.playCountConfirmed();
      setUploadSuccessResult(res);
      if (onSalesUploaded) {
        onSalesUploaded(res, fileName || 'POS_Sales.csv');
      }
      if (onCommittedSales) {
        const uniqueSkus = new Set(previewRows.map((r) => r.effectiveSku.toLowerCase())).size;
        onCommittedSales(res.updatedCatalog, {
          totalUnitsSold: res.totalUnitsAdded,
          uniqueSkusSold: uniqueSkus,
          totalRevenue: res.totalRevenueAdded,
          totalProfit: res.totalProfitAdded,
        });
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to save uploaded sales records.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Standardized App Top Bar */}
      <AppTopBar
        title="Upload POS Sales CSV"
        companyLogo={companyLogo ?? getCompanyLogo()}
        onBack={onClose}
      />

      {/* Body Content */}
      <main className="flex-1 max-w-5xl w-full mx-auto px-3.5 sm:px-6 pt-5 pb-[max(env(safe-area-inset-bottom,0px),5rem)] md:pb-10 space-y-5">
        {error && (
          <div className="p-3.5 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-semibold flex items-center gap-2.5">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
        )}

          {/* Post-Upload Confirmation State */}
          {uploadSuccessResult ? (
            <div className="bg-slate-950 border border-emerald-500/40 rounded-3xl p-5 sm:p-6 space-y-5 text-center">
              <div className="w-14 h-14 rounded-2xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-8 h-8" />
              </div>

              <div className="space-y-1">
                <h4 className="text-lg font-extrabold text-white">
                  POS Sales CSV Imported Successfully!
                </h4>
                <p className="text-xs text-slate-400 max-w-lg mx-auto">
                  Imported from <strong className="text-slate-200">{fileName}</strong>. Your Top Selling Items report (Day, Week, Month, Year) and Auto-Reorder velocities have been updated.
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-left max-w-3xl mx-auto">
                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5">
                  <span className="text-[10px] font-mono uppercase text-slate-400 block">
                    New Sales Added
                  </span>
                  <span className="text-base font-mono font-black text-emerald-400 mt-0.5 block">
                    {uploadSuccessResult.addedSalesCount} rows ({uploadSuccessResult.totalUnitsAdded} u)
                  </span>
                  {uploadSuccessResult.duplicateSalesCount > 0 && (
                    <span className="text-[10px] font-mono text-slate-500 block mt-0.5">
                      {uploadSuccessResult.duplicateSalesCount} duplicate rows skipped
                    </span>
                  )}
                </div>

                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5">
                  <span className="text-[10px] font-mono uppercase text-slate-400 block">
                    Revenue &amp; Profit
                  </span>
                  <span className="text-base font-mono font-black text-amber-400 mt-0.5 block">
                    ${uploadSuccessResult.totalRevenueAdded.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                  <span className="text-[10px] font-mono text-sky-400 block mt-0.5">
                    Profit: ${uploadSuccessResult.totalProfitAdded.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>

                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5">
                  <span className="text-[10px] font-mono uppercase text-slate-400 block">
                    Catalog SKU Matches
                  </span>
                  <span className="text-base font-mono font-black text-white mt-0.5 block">
                    {uploadSuccessResult.matchedCatalogRows} matched
                  </span>
                  <span className="text-[10px] font-mono text-emerald-400 block mt-0.5">
                    {uploadSuccessResult.fuzzyMatchedRows} via check-digit / zero match
                  </span>
                </div>

                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5">
                  <span className="text-[10px] font-mono uppercase text-slate-400 block">
                    Unmatched CSV Items
                  </span>
                  <span className="text-base font-mono font-black text-slate-200 mt-0.5 block">
                    {uploadSuccessResult.unmatchedRows} recorded
                  </span>
                  <span className="text-[10px] font-mono text-slate-400 block mt-0.5">
                    {uploadSuccessResult.deductedFromBookQty
                      ? `Deducted ${uploadSuccessResult.totalUnitsDeducted} u from Book Qty`
                      : 'Book Qty kept unchanged'}
                  </span>
                </div>
              </div>

              {uploadSuccessResult.shelfReplenishment &&
                uploadSuccessResult.shelfReplenishment.totalSkusAffected > 0 && (
                  <div className="max-w-xl mx-auto px-4 py-2.5 rounded-2xl bg-sky-500/10 border border-sky-500/30 text-xs text-sky-200 font-semibold">
                    Added{' '}
                    <span className="font-mono font-black text-sky-300">
                      +{uploadSuccessResult.shelfReplenishment.totalUnitsAdded} unit
                      {uploadSuccessResult.shelfReplenishment.totalUnitsAdded === 1 ? '' : 's'}
                    </span>{' '}
                    across{' '}
                    <span className="font-mono font-black text-white">
                      {uploadSuccessResult.shelfReplenishment.totalSkusAffected} SKU
                      {uploadSuccessResult.shelfReplenishment.totalSkusAffected === 1 ? '' : 's'}
                    </span>{' '}
                    to Shelf Replenishment
                    {uploadSuccessResult.shelfReplenishment.skippedOutOfStock > 0 && (
                      <span className="text-slate-400 font-mono">
                        {' '}
                        ({uploadSuccessResult.shelfReplenishment.skippedOutOfStock} out-of-stock skipped)
                      </span>
                    )}
                    .
                  </div>
                )}

              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setParsedData(null);
                    setUploadSuccessResult(null);
                    setFileName('');
                  }}
                  className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-slate-700 cursor-pointer"
                >
                  Upload Another File
                </button>
                {onOpenTopSellersReport && (
                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      onOpenTopSellersReport();
                    }}
                    className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black flex items-center gap-1.5 cursor-pointer shadow-lg shadow-emerald-500/20"
                  >
                    <TrendingUp className="w-4 h-4" />
                    <span>View Sales Report</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          ) : !parsedData ? (
            /* Step 1: Select File */
            <div className="space-y-4">
              <div className="bg-slate-950 border border-emerald-500/30 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs font-extrabold text-emerald-300">
                    <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Smart POS Check-Digit &amp; Leading-Zero Matching Active</span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Automatically matches POS SKUs where the <strong className="text-slate-200">last barcode digit (check digit) is stripped</strong> and/or <strong className="text-slate-200">leading zeros are missing</strong> (e.g. POS <code className="text-amber-300 font-mono">8218409046</code> matches Catalog <code className="text-emerald-300 font-mono">082184090466</code>). Unmatched rows are still recorded in your sales reports using their CSV Description, Price, and Cost without adding them to your catalog.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleDownloadSampleSalesCsv}
                  className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 border border-slate-700 text-xs font-bold flex items-center gap-1.5 shrink-0 self-start sm:self-center cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-amber-400" />
                  <span>Sample Sales CSV</span>
                </button>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.txt,.xls,.xlsx,.pdf,application/pdf"
                onChange={handleFileSelect}
                className="hidden"
              />

              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-slate-700 hover:border-emerald-400/60 bg-slate-950/70 hover:bg-slate-950 rounded-3xl p-8 sm:p-10 text-center cursor-pointer transition-all space-y-3"
              >
                <div className="w-14 h-14 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center mx-auto">
                  {isParsing ? (
                    <Loader2 className="w-7 h-7 animate-spin" />
                  ) : (
                    <Upload className="w-7 h-7" />
                  )}
                </div>
                <div className="space-y-1">
                  <p className="text-sm sm:text-base font-extrabold text-white">
                    {isParsing
                      ? 'Reading Sales / PO File...'
                      : 'Tap to Select POS Sales CSV, Excel, or Restaurant / Bar PDF PO'}
                  </p>
                  <p className="text-xs text-slate-400">
                    Supports <span className="font-mono text-slate-200">.CSV, .XLSX, and .PDF Purchase Orders</span> (Date, SKU, Quantity, Description, Price, Cost)
                  </p>
                </div>
                <div className="pt-2 flex justify-center">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDownloadSampleSalesCsv();
                    }}
                    className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 border border-amber-500/40 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
                  >
                    <Download className="w-3.5 h-3.5 text-amber-400" />
                    <span>Download Sample Sales Transactions CSV</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            /* Step 2: Column Mapping, Book Qty Toggle & Live Match Preview */
            <div className="space-y-4">
              {/* File Info & Sheet Selector */}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-2xl px-4 py-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="text-xs font-bold text-white truncate">{fileName}</span>
                  <span className="text-[11px] font-mono text-slate-400">
                    ({parsedData.rows.length} rows)
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  {parsedData.sheetNames && parsedData.sheetNames.length > 1 && (
                    <select
                      value={parsedData.activeSheet}
                      onChange={(e) => handleSheetChange(e.target.value)}
                      className="bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1 text-xs text-white font-semibold"
                    >
                      {parsedData.sheetNames.map((s) => (
                        <option key={s} value={s}>
                          Sheet: {s}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setParsedData(null);
                      setFileName('');
                    }}
                    className="px-3 py-1 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-300 cursor-pointer"
                  >
                    Change File
                  </button>
                </div>
              </div>

              {inventoryFileWarning && (
                <div className="p-3.5 rounded-2xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-xs flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="font-extrabold text-amber-300">
                      Possible Wrong File Type Detected (Looks Like an Inventory Stock File)
                    </div>
                    <p className="text-amber-200/90 leading-relaxed">{inventoryFileWarning}</p>
                  </div>
                </div>
              )}

              {/* Column Mapping Grid */}
              <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-mono uppercase tracking-wider text-amber-400 font-bold">
                    1. Verify Sales CSV Column Mapping &amp; Date (YYYY-MM-DD)
                  </span>
                  {mapping.priceCol >= 0 && (
                    <div className="flex items-center gap-1.5 bg-slate-900 p-1 rounded-xl border border-slate-800">
                      <span className="text-[10px] font-mono uppercase text-slate-400 px-1.5">
                        Price Column Is:
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setPriceColMode('unit_price');
                        }}
                        className={`px-2 py-1 rounded-lg text-[10px] font-bold cursor-pointer transition-colors ${
                          priceColMode === 'unit_price'
                            ? 'bg-amber-500 text-slate-950'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Unit Price ($)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setPriceColMode('line_total');
                        }}
                        className={`px-2 py-1 rounded-lg text-[10px] font-bold cursor-pointer transition-colors ${
                          priceColMode === 'line_total'
                            ? 'bg-emerald-500 text-slate-950'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Line Total / Ext ($)
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
                  {(
                    [
                      { key: 'dateCol', label: 'Date (YYYY-MM-DD)', allowNone: true },
                      { key: 'skuCol', label: 'SKU / Barcode *', allowNone: false },
                      { key: 'qtyCol', label: 'Quantity Sold *', allowNone: false },
                      { key: 'descCol', label: 'Description', allowNone: true },
                      {
                        key: 'priceCol',
                        label:
                          priceColMode === 'line_total'
                            ? 'Line Total / Revenue'
                            : 'Selling Price (Unit)',
                        allowNone: true,
                      },
                      { key: 'costCol', label: 'Unit Cost', allowNone: true },
                    ] as const
                  ).map((col) => (
                    <div key={col.key} className="space-y-1">
                      <label className="text-[10px] font-mono uppercase text-slate-400 block">
                        {col.label}
                      </label>
                      <select
                        value={mapping[col.key]}
                        onChange={(e) => {
                          const nextIdx = parseInt(e.target.value, 10);
                          setMapping((prev) => ({
                            ...prev,
                            [col.key]: nextIdx,
                          }));
                          if (col.key === 'priceCol' && nextIdx >= 0) {
                            setPriceColMode(
                              isLineTotalHeaderName(parsedData.headers[nextIdx])
                                ? 'line_total'
                                : 'unit_price'
                            );
                          }
                        }}
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-white font-semibold focus:outline-none focus:border-amber-400"
                      >
                        {col.allowNone && <option value={-1}>— None / Not Used —</option>}
                        {parsedData.headers.map((h, i) => (
                          <option key={`${col.key}-${i}`} value={i}>
                            {h || `Column ${i + 1}`}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>

                {/* YYYY-MM-DD Date Control Bar */}
                <div className="pt-3 border-t border-slate-800/80 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-slate-300 font-semibold">
                        Sale Date Option:
                      </span>
                      <div className="inline-flex flex-wrap items-center gap-1 bg-slate-900 p-1 rounded-xl border border-slate-800">
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setDateMode('all');
                          }}
                          className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all cursor-pointer flex items-center gap-1.5 ${
                            dateMode === 'all'
                              ? 'bg-emerald-500 text-slate-950 shadow-sm'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          {dateMode === 'all' && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                          <span>All Dates (Use CSV Dates)</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            if (
                              availableCsvDates.length > 0 &&
                              !availableCsvDates.includes(defaultDateYmd)
                            ) {
                              setDefaultDateYmd(
                                availableCsvDates[availableCsvDates.length - 1]
                              );
                            }
                            setDateMode('filter_date');
                          }}
                          className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all cursor-pointer flex items-center gap-1.5 ${
                            dateMode === 'filter_date'
                              ? 'bg-amber-500 text-slate-950 shadow-sm'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          {dateMode === 'filter_date' && (
                            <Check className="w-3.5 h-3.5 stroke-[3]" />
                          )}
                          <span>Filter to Specific Date</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setDateMode('override_date');
                          }}
                          className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all cursor-pointer flex items-center gap-1.5 ${
                            dateMode === 'override_date'
                              ? 'bg-sky-500 text-slate-950 shadow-sm'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          {dateMode === 'override_date' && (
                            <Check className="w-3.5 h-3.5 stroke-[3]" />
                          )}
                          <span>Set Single Date for All</span>
                        </button>
                      </div>
                    </div>

                    {dateMode === 'all' && (
                      <span className="text-[11px] font-mono text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-2.5 py-1 rounded-lg">
                        {availableCsvDates.length > 1
                          ? `Importing all ${availableCsvDates.length} dates (${availableCsvDates[0]} → ${availableCsvDates[availableCsvDates.length - 1]})`
                          : availableCsvDates.length === 1
                          ? `Importing CSV date: ${availableCsvDates[0]}`
                          : `Importing all rows (${defaultDateYmd})`}
                      </span>
                    )}
                  </div>

                  {dateMode !== 'all' && (
                    <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/70 border border-slate-800 rounded-xl px-3 py-2">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <label className="text-slate-300 font-semibold">
                          {dateMode === 'filter_date'
                            ? 'Only Import Rows Matching Date (YYYY-MM-DD):'
                            : 'Assign Date to All Uploaded Rows (YYYY-MM-DD):'}
                        </label>
                        <input
                          type="date"
                          value={defaultDateYmd}
                          onChange={(e) =>
                            setDefaultDateYmd(
                              e.target.value || formatDateToYyyyMmDd(new Date())
                            )
                          }
                          className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-1.5 font-mono text-xs text-emerald-300 font-bold focus:outline-none focus:border-emerald-400"
                        />

                        {availableCsvDates.length > 0 && (
                          <select
                            value={
                              availableCsvDates.includes(defaultDateYmd)
                                ? defaultDateYmd
                                : ''
                            }
                            onChange={(e) => {
                              if (e.target.value === '__ALL__') {
                                setDateMode('all');
                              } else if (e.target.value) {
                                setDefaultDateYmd(e.target.value);
                              }
                            }}
                            className="bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-1.5 font-mono text-xs text-amber-300 font-bold focus:outline-none focus:border-amber-400"
                          >
                            <option value="__ALL__">★ All Dates in CSV ({availableCsvDates.length})</option>
                            {availableCsvDates.map((d) => (
                              <option key={d} value={d}>
                                CSV Date: {d}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setDateMode('all');
                        }}
                        className="text-[11px] font-mono text-emerald-400 hover:text-emerald-300 underline cursor-pointer"
                      >
                        Reset to All Dates
                      </button>
                    </div>
                  )}

                  {/* Summary Period Span Selector (shown when no Date column is mapped or Single Date is set) */}
                  {!isPdfPoFile && (mapping.dateCol < 0 || dateMode === 'override_date') && (
                    <div className="flex flex-wrap items-center justify-between gap-2.5 bg-slate-900/90 border border-amber-500/30 rounded-xl px-3.5 py-2.5">
                      <div className="space-y-0.5">
                        <span className="text-xs font-extrabold text-amber-300 block">
                          Summary Report Time Span (for Daily Velocity Calculation):
                        </span>
                        <span className="text-[11px] text-slate-400 block">
                          Since this upload uses a single date or has no Date column, choose how many days of sales this file covers (e.g. <strong className="text-slate-200">Full Year / 365 Days</strong>).
                        </span>
                      </div>
                      <div className="inline-flex flex-wrap items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
                        {(
                          [
                            { days: 1, label: '1 Day' },
                            { days: 7, label: '7 Days (Week)' },
                            { days: 30, label: '30 Days (Month)' },
                            { days: 90, label: '90 Days (Qtr)' },
                            { days: 365, label: 'Full Year (365d)' },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.days}
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setSummaryPeriodSpanDays(opt.days);
                            }}
                            className={`px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold cursor-pointer transition-all ${
                              summaryPeriodSpanDays === opt.days
                                ? 'bg-amber-500 text-slate-950 shadow-sm'
                                : 'text-slate-400 hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Same-Day SKU Transaction Compaction Notice for Large / Full-Year Files */}
                  {previewStats.totalRows > previewStats.compactedDailySkuCount && (
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-3 py-2 text-[11px] text-emerald-200">
                      <span>
                        <strong>Full-Year Smart Compaction Active:</strong>{' '}
                        {previewStats.totalRows.toLocaleString()} receipt rows will be combined by same Date + SKU into{' '}
                        <strong>{previewStats.compactedDailySkuCount.toLocaleString()}</strong> daily SKU records in IndexedDB (preserving 100% of units and revenue).
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Book Quantity Effect Toggle */}
              <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-2.5">
                <span className="text-xs font-mono uppercase tracking-wider text-amber-400 font-bold block">
                  2. On-Hand Book Quantity Option
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      setDeductFromBookQty(false);
                    }}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-start gap-2.5 ${
                      !deductFromBookQty
                        ? 'bg-emerald-500/15 border-emerald-400 text-white'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full border flex items-center justify-center mt-0.5 shrink-0 ${
                        !deductFromBookQty
                          ? 'border-emerald-400 bg-emerald-400 text-slate-950'
                          : 'border-slate-600'
                      }`}
                    >
                      {!deductFromBookQty && <Check className="w-3 h-3 stroke-[3]" />}
                    </div>
                    <div>
                      <div className="text-xs font-extrabold">
                        Record Sales History &amp; Velocity Only (Keep Book Qty Unchanged)
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Updates Top Selling Items (Day/Week/Month/Year) and Auto-Reorder without changing current on-hand stock.
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      setDeductFromBookQty(true);
                    }}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-start gap-2.5 ${
                      deductFromBookQty
                        ? 'bg-amber-500/15 border-amber-400 text-white'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full border flex items-center justify-center mt-0.5 shrink-0 ${
                        deductFromBookQty
                          ? 'border-amber-400 bg-amber-400 text-slate-950'
                          : 'border-slate-600'
                      }`}
                    >
                      {deductFromBookQty && <Check className="w-3 h-3 stroke-[3]" />}
                    </div>
                    <div>
                      <div className="text-xs font-extrabold">
                        Also Deduct Sold Quantities from Current Book Qty
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Subtracts sold units from matched catalog items&apos; expected on-hand stock AND records sales history.
                      </p>
                    </div>
                  </button>
                </div>
              </div>

              {/* Live Summary KPI Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="bg-slate-950 border border-emerald-500/30 rounded-xl p-3">
                  <span className="text-[10px] font-mono uppercase text-emerald-300 block">
                    Total Units Sold
                  </span>
                  <span className="text-base font-mono font-black text-emerald-400 tabular-nums mt-0.5 block">
                    {previewStats.totalUnits.toLocaleString()} u ({previewStats.totalRows} rows)
                  </span>
                </div>

                <div className="bg-slate-950 border border-amber-500/30 rounded-xl p-3">
                  <span className="text-[10px] font-mono uppercase text-amber-300 block">
                    Sales Revenue / Profit
                  </span>
                  <span className="text-base font-mono font-black text-amber-400 tabular-nums mt-0.5 block">
                    ${previewStats.totalRevenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                  <span className="text-[10px] font-mono text-sky-400 block">
                    Profit: ${previewStats.totalProfit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>

                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <span className="text-[10px] font-mono uppercase text-slate-400 block">
                    Matched Catalog SKUs
                  </span>
                  <span className="text-base font-mono font-black text-white tabular-nums mt-0.5 block">
                    {previewStats.totalMatched} rows
                  </span>
                  <span className="text-[10px] font-mono text-emerald-400 block">
                    {previewStats.fuzzyMatched} via check-digit / zero match
                  </span>
                </div>

                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <span className="text-[10px] font-mono uppercase text-slate-400 block">
                    Unmatched CSV Rows
                  </span>
                  <span className="text-base font-mono font-black text-slate-200 tabular-nums mt-0.5 block">
                    {previewStats.unmatched} rows
                  </span>
                  <span className="text-[10px] font-mono text-slate-400 block">
                    Recorded using CSV details
                  </span>
                </div>
              </div>

              {/* Filter & Search Preview Table */}
              <div className="bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden">
                <div className="p-3 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none">
                    {(
                      [
                        { id: 'all', label: `All (${previewRows.length})` },
                        { id: 'matched', label: `Matched (${previewStats.totalMatched})` },
                        {
                          id: 'fuzzy_matched',
                          label: `Check-Digit / Zero Match (${previewStats.fuzzyMatched})`,
                        },
                        { id: 'unmatched', label: `Unmatched CSV (${previewStats.unmatched})` },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setPreviewFilter(tab.id)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap cursor-pointer ${
                          previewFilter === tab.id
                            ? 'bg-amber-500 text-slate-950'
                            : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  <div className="relative w-full sm:w-64">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter preview rows..."
                      className="w-full pl-8 pr-3 py-1.5 bg-slate-900 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                    />
                  </div>
                </div>

                <div className="max-h-64 overflow-y-auto overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-[10px] font-mono uppercase text-slate-400 bg-slate-900/80 sticky top-0">
                        <th className="py-2.5 px-3">Date (YYYY-MM-DD)</th>
                        <th className="py-2.5 px-3">POS SKU → Catalog Match</th>
                        <th className="py-2.5 px-3">Description</th>
                        <th className="py-2.5 px-3 text-right">Qty Sold</th>
                        <th className="py-2.5 px-3 text-right">Price</th>
                        <th className="py-2.5 px-3 text-right">Cost</th>
                        <th className="py-2.5 px-3 text-right">Revenue</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {filteredPreviewRows.slice(0, 150).map((r) => (
                        <tr key={r.rowIndex} className="hover:bg-slate-900/50">
                          <td className="py-2 px-3 font-mono text-slate-300 tabular-nums whitespace-nowrap">
                            {r.rawDate}
                          </td>
                          <td className="py-2 px-3 font-mono whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className="text-slate-300">{r.rawSku || '—'}</span>
                              {r.matchedItem ? (
                                <>
                                  <ArrowRight className="w-3 h-3 text-emerald-400 shrink-0" />
                                  <span className="font-bold text-amber-400">
                                    {r.matchedItem.sku}
                                  </span>
                                  {(r.matchType === 'stripped_check_digit' ||
                                    r.matchType === 'leading_zero') && (
                                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[9px] font-bold">
                                      {r.matchType === 'stripped_check_digit'
                                        ? 'Check-Digit Match'
                                        : '+Leading 0'}
                                    </span>
                                  )}
                                </>
                              ) : (
                                <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 text-[9px]">
                                  CSV Only
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2 px-3 text-white font-medium max-w-xs truncate">
                            {toTitleCase(r.effectiveName)}
                          </td>
                          <td className="py-2 px-3 text-right font-mono font-bold text-emerald-400">
                            {r.qtySold}
                          </td>
                          <td className="py-2 px-3 text-right font-mono text-slate-300">
                            ${r.effectivePrice.toFixed(2)}
                          </td>
                          <td className="py-2 px-3 text-right font-mono text-slate-400">
                            ${r.effectiveCost.toFixed(2)}
                          </td>
                          <td className="py-2 px-3 text-right font-mono font-bold text-amber-300">
                            ${r.revenue.toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        {/* Footer Actions */}
        {!uploadSuccessResult && parsedData && (
          <div className="p-4 sm:p-5 rounded-2xl border border-slate-800 bg-slate-900/95 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold cursor-pointer"
            >
              Cancel
            </button>

            <button
              type="button"
              onClick={handleCommitUpload}
              disabled={isSubmitting || previewRows.length === 0}
              className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-black text-xs sm:text-sm flex items-center gap-2 cursor-pointer shadow-lg shadow-emerald-500/20"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Importing Sales...</span>
                </>
              ) : (
                <>
                  <Check className="w-4 h-4 stroke-[2.5]" />
                  <span>
                    Import {previewStats.totalRows} Sales Rows ({previewStats.totalUnits} Units)
                  </span>
                </>
              )}
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
