import React, { useState, useRef, useMemo, useEffect } from 'react';
import {
  Upload,
  FileSpreadsheet,
  X,
  Check,
  Download,
  AlertCircle,
  Hash,
  Sparkles,
  Layers,
  CheckCircle2,
  HelpCircle,
  Plus,
  RefreshCw,
  Search,
  CheckSquare,
  PackagePlus,
  ArrowRight,
  Database,
  Loader2,
} from 'lucide-react';
import { InventoryItem, InventorySession, ScanLogEntry } from '../types/inventory';
import {
  parseCsv,
  parseSpreadsheetFile,
  extractSheetData,
  ParsedCsvData,
  guessQuantityColumnMapping,
  QuantityColumnMapping,
  downloadCsvFile,
  downloadWindowsBatScriptFile,
  generateExistingProductsQuantityTemplate,
  generateBlankQuantityTemplate,
  generateSampleQuantityUpdateCsv,
  cleanBarcodeValue,
  parseUploadedQuantity,
} from '../utils/csvParser';
import {
  buildDefaultDbfMappingProfile,
  profileToCsvColumnMapping,
} from '../utils/dbfParser';
import { previewImportSalesComparison } from '../services/localProductDb';
import { generateWindowsSingleFilePosSyncBatScript } from '../services/googleDrive';
import { soundFx } from '../utils/audio';
import { toTitleCase } from '../utils/textUtils';

export type QuantityTargetField = 'counted' | 'expected';
export type QuantityApplyMode = 'set' | 'add';
export type MatchStrategy = 'auto' | 'sku' | 'vendor_sku' | 'name';

interface QuantityUploadModalProps {
  session: InventorySession;
  onApplyQuantities: (
    updatedItems: InventoryItem[],
    newHistoryEntries: ScanLogEntry[],
    summary: {
      matchedCount: number;
      unmatchedCount: number;
      addedCount: number;
      targetField: QuantityTargetField;
    }
  ) => void;
  onClose: () => void;
  onSwitchToFullImport?: () => void;
  onSyncFromDb?: () => void;
  onOpenAutoPosSync?: () => void;
}

interface ParsedQuantityRow {
  rowIdx: number;
  rawBarcode: string;
  uploadedBarcodeInput: string;
  rawVendorSku?: string;
  rawName?: string;
  matchedItem: InventoryItem | null;
  uploadedQty: number;
  currentQty: number;
  newQty: number;
  qtyDiff: number;
  isMatched: boolean;
  isManualMatch?: boolean;
  matchReason?: string;
  matchPriority?: number;
  uploadedCost?: number;
  uploadedDayPrice?: number;
  uploadedSellingPrice?: number;
}

export function QuantityUploadModal({
  session,
  onApplyQuantities,
  onClose,
  onSwitchToFullImport,
  onSyncFromDb,
  onOpenAutoPosSync,
}: QuantityUploadModalProps) {
  const [dragActive, setDragActive] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [parsedData, setParsedData] = useState<ParsedCsvData | null>(null);
  const [columnMapping, setColumnMapping] = useState<QuantityColumnMapping | null>(null);
  const [targetField, setTargetField] = useState<QuantityTargetField>('expected');
  const [applyMode, setApplyMode] = useState<QuantityApplyMode>('set');
  // If catalog is empty, default to 'add' so user is never blocked
  const [unmatchedMode, setUnmatchedMode] = useState<'skip' | 'add'>(
    session.items.length === 0 ? 'add' : 'skip'
  );
  const [matchStrategy, setMatchStrategy] = useState<MatchStrategy>('auto');
  const [hasHeaderRow, setHasHeaderRow] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [previewTab, setPreviewTab] = useState<'all' | 'matched' | 'unmatched'>('all');

  // Manual row-to-product overrides: rowIdx -> InventoryItem.id
  const [manualMatches, setManualMatches] = useState<Record<number, string>>({});
  const [activePickerRowIdx, setActivePickerRowIdx] = useState<number | null>(null);
  const [pickerSearchQuery, setPickerSearchQuery] = useState<string>('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // If session changes and has no items, make sure unmatchedMode is 'add'
  useEffect(() => {
    if (session.items.length === 0) {
      setUnmatchedMode('add');
    }
  }, [session.items.length]);

  // Comprehensive multi-strategy maps storing candidate arrays so products sharing a Vendor SKU or similar name never overwrite each other
  const lookupMaps = useMemo(() => {
    const exactPrimarySku = new Map<string, InventoryItem[]>();
    const cleanPrimarySku = new Map<string, InventoryItem[]>();
    const zeroPrimarySku = new Map<string, InventoryItem[]>();

    const exactAltBarcode = new Map<string, InventoryItem[]>();
    const cleanAltBarcode = new Map<string, InventoryItem[]>();
    const zeroAltBarcode = new Map<string, InventoryItem[]>();

    const exactVendorSku = new Map<string, InventoryItem[]>();
    const cleanVendorSku = new Map<string, InventoryItem[]>();
    const zeroStrippedVendorSku = new Map<string, InventoryItem[]>();

    const exactName = new Map<string, InventoryItem[]>();
    const normalizedName = new Map<string, InventoryItem[]>();
    const cleanName = new Map<string, InventoryItem[]>();
    const idMap = new Map<string, InventoryItem>();

    const pushToMap = (map: Map<string, InventoryItem[]>, key: string, item: InventoryItem) => {
      if (!key) return;
      const list = map.get(key);
      if (list) {
        if (!list.some((existing) => existing.id === item.id)) {
          list.push(item);
        }
      } else {
        map.set(key, [item]);
      }
    };

    const normalizeDesc = (str: string) =>
      str
        .toLowerCase()
        .replace(/['".,/#!$%^&*;:{}=\-_`~()]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    session.items.forEach((item) => {
      idMap.set(item.id.toLowerCase(), item);

      const skuRaw = cleanBarcodeValue(item.sku || '').trim().toLowerCase();
      if (skuRaw) {
        pushToMap(exactPrimarySku, skuRaw, item);

        const clean = skuRaw.replace(/[^a-z0-9]/g, '');
        if (clean) pushToMap(cleanPrimarySku, clean, item);

        const zeroTrim = skuRaw.replace(/^0+/, '');
        if (zeroTrim) pushToMap(zeroPrimarySku, zeroTrim, item);
      }

      const altList = [
        ...(item.caseBarcode ? [item.caseBarcode] : []),
        ...(item.alternateBarcodes || []),
      ];
      if (altList.length > 0) {
        altList.forEach((alt) => {
          const altRaw = cleanBarcodeValue(alt || '').trim().toLowerCase();
          if (!altRaw) return;
          pushToMap(exactAltBarcode, altRaw, item);

          const cleanAlt = altRaw.replace(/[^a-z0-9]/g, '');
          if (cleanAlt) pushToMap(cleanAltBarcode, cleanAlt, item);

          const zeroTrimAlt = altRaw.replace(/^0+/, '');
          if (zeroTrimAlt) pushToMap(zeroAltBarcode, zeroTrimAlt, item);
        });
      }

      const vendorRaw = cleanBarcodeValue(item.vendorSku || '').trim().toLowerCase();
      if (vendorRaw) {
        pushToMap(exactVendorSku, vendorRaw, item);

        const cleanV = vendorRaw.replace(/[^a-z0-9]/g, '');
        if (cleanV) pushToMap(cleanVendorSku, cleanV, item);

        const zeroTrimV = vendorRaw.replace(/^0+/, '');
        if (zeroTrimV) pushToMap(zeroStrippedVendorSku, zeroTrimV, item);
      }

      const nameRaw = (item.name || '').trim().toLowerCase();
      if (nameRaw) {
        pushToMap(exactName, nameRaw, item);

        const normN = normalizeDesc(nameRaw);
        if (normN) pushToMap(normalizedName, normN, item);

        const cleanN = nameRaw.replace(/[^a-z0-9]/g, '');
        if (cleanN) pushToMap(cleanName, cleanN, item);
      }
    });

    return {
      exactPrimarySku,
      cleanPrimarySku,
      zeroPrimarySku,
      exactAltBarcode,
      cleanAltBarcode,
      zeroAltBarcode,
      exactVendorSku,
      cleanVendorSku,
      zeroStrippedVendorSku,
      exactName,
      normalizedName,
      cleanName,
      idMap,
    };
  }, [session.items]);

  const handleFileProcess = async (file: File) => {
    setErrorMessage(null);
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const allowed = ['dbf', 'xls', 'xlsx', 'xlsm', 'csv', 'tsv', 'txt'];
    if (!allowed.includes(ext)) {
      setErrorMessage(
        'Please upload a MicroBiz PRODUCT.DBF (.dbf), .xls, .xlsx, .csv, .tsv, or .txt file containing barcode and quantity columns.'
      );
      return;
    }

    setIsLoading(true);
    try {
      const parsed = await parseSpreadsheetFile(file);
      if (parsed.headers.length === 0 || parsed.rows.length === 0) {
        if (parsed.headers.length > 0) {
          const generatedHeaders = parsed.headers.map((_, i) => `Column ${i + 1}`);
          parsed.rows = [parsed.headers];
          parsed.headers = generatedHeaders;
        } else {
          setErrorMessage('Could not find readable rows in this file.');
          setIsLoading(false);
          return;
        }
      }

      let mapping = guessQuantityColumnMapping(parsed.headers);
      if (ext === 'dbf') {
        const dbfProfile = buildDefaultDbfMappingProfile(parsed.headers, 'product');
        const dbfCsvMap = profileToCsvColumnMapping(parsed.headers, dbfProfile);
        mapping = {
          skuCol: dbfCsvMap.skuCol >= 0 ? dbfCsvMap.skuCol : mapping.skuCol,
          vendorSkuCol:
            dbfCsvMap.vendorSkuCol !== undefined && dbfCsvMap.vendorSkuCol >= 0
              ? dbfCsvMap.vendorSkuCol
              : mapping.vendorSkuCol,
          qtyCol:
            dbfCsvMap.expectedCol >= 0
              ? dbfCsvMap.expectedCol
              : mapping.qtyCol,
          nameCol:
            dbfCsvMap.nameCol >= 0 ? dbfCsvMap.nameCol : mapping.nameCol,
          isExpectedTargetHint: true,
        };
      }

      setParsedData(parsed);
      setColumnMapping(mapping);
      setManualMatches({});
      setActivePickerRowIdx(null);

      if (mapping.isExpectedTargetHint || ext === 'dbf') {
        setTargetField('expected');
      }

      if (session.items.length === 0) {
        setUnmatchedMode('add');
      } else if (ext === 'dbf') {
        setUnmatchedMode('skip');
      }

      soundFx.playKeyClick();
    } catch (err: any) {
      console.error('Quantity file parsing error:', err);
      setErrorMessage(`Failed to read file: ${err.message || 'Unknown error'}`);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileProcess(e.dataTransfer.files[0]);
    }
  };

  const handleLoadSampleQuantities = () => {
    const sampleCsv = generateSampleQuantityUpdateCsv(session.items);
    const parsed = parseCsv(sampleCsv);
    const mapping = guessQuantityColumnMapping(parsed.headers);
    setParsedData(parsed);
    setColumnMapping(mapping);
    setManualMatches({});
    setActivePickerRowIdx(null);
    setTargetField('expected');
    setErrorMessage(null);
    soundFx.playKeyClick();
  };

  const handleDownloadExistingProductsTemplate = () => {
    const content = generateExistingProductsQuantityTemplate(session.items, targetField);
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadCsvFile(content, `Existing_Products_Quantities_${session.name.replace(/\s+/g, '_')}_${dateStr}.csv`);
    soundFx.playKeyClick();
  };

  const handleDownloadBlankTemplate = () => {
    const content = generateBlankQuantityTemplate();
    downloadCsvFile(content, 'Blank_Barcode_Expected_Quantity_Template.csv');
    soundFx.playKeyClick();
  };

  // Multi-pass, 1-to-1 aware row analysis so fallback matches (Vendor SKU / Description)
  // can never steal or overwrite a catalog item matched by Primary Barcode on another row.
  const rowAnalysis = useMemo(() => {
    if (!parsedData || !columnMapping) return [];

    const normalizeDesc = (str: string) =>
      str
        .toLowerCase()
        .replace(/['".,/#!$%^&*;:{}=\-_`~()]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const extractNumericTokens = (str: string): string[] => {
      return (str.toLowerCase().match(/\d+(?:\.\d+)?/g) || []);
    };

    // Disambiguate when multiple catalog items share a key (e.g. shared Vendor SKU or similar name)
    const selectBestCandidate = (
      candidates: InventoryItem[] | undefined,
      claimedIds: Set<string>,
      allowAlreadyClaimed: boolean,
      rowNameHint?: string
    ): InventoryItem | null => {
      if (!candidates || candidates.length === 0) return null;
      const unclaimed = candidates.filter((item) => !claimedIds.has(item.id));
      const pool = unclaimed.length > 0 ? unclaimed : allowAlreadyClaimed ? candidates : [];
      if (pool.length === 0) return null;
      if (pool.length === 1) return pool[0];

      if (rowNameHint && rowNameHint.trim()) {
        const hintNorm = normalizeDesc(rowNameHint);
        const hintWords = hintNorm.split(' ').filter((w) => w.length >= 2);
        const hintNums = extractNumericTokens(hintNorm);

        let bestItem = pool[0];
        let bestScore = -1;
        for (const cand of pool) {
          const candNorm = normalizeDesc(`${cand.name || ''} ${cand.size || ''}`);
          if (candNorm === hintNorm) return cand;
          let score = 0;
          for (const w of hintWords) {
            if (candNorm.includes(w)) score += 2;
          }
          const candNums = extractNumericTokens(candNorm);
          for (const n of hintNums) {
            if (candNums.includes(n)) score += 4;
            else score -= 3;
          }
          if (score > bestScore) {
            bestScore = score;
            bestItem = cand;
          }
        }
        return bestItem;
      }

      return pool[0];
    };

    interface PreparedRow {
      rowIdx: number;
      rawBarcode: string;
      rawVendorSku?: string;
      rawName?: string;
      fallbackDescCandidates: string[];
      uploadedQty: number;
      uploadedCost?: number;
      uploadedDayPrice?: number;
      uploadedSellingPrice?: number;
      matchedItem: InventoryItem | null;
      matchReason?: string;
      isManualMatch: boolean;
      matchPriority: number;
    }

    const normHeaders = parsedData.headers.map((h) =>
      String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '')
    );
    const costColIdx = normHeaders.findIndex((h) =>
      ['cost', 'unitcost', 'avgcost', 'lastcost', 'pocost', 'buyprice'].includes(h)
    );
    const sellingPriceColIdx = normHeaders.findIndex(
      (h, idx) =>
        idx !== costColIdx &&
        ['price', 'sellprice', 'retail', 'unitprice', 'price1', 'nightprice'].includes(h)
    );
    const dayPriceColIdx = normHeaders.findIndex(
      (h, idx) =>
        idx !== costColIdx &&
        idx !== sellingPriceColIdx &&
        [
          'dayprice',
          'price2',
          'priceb',
          'level2',
          'ret2',
          'retail2',
          'saleprice',
          'specprice',
          'specialprice',
          'price6',
          'level6',
          'tier2',
          'tier6',
          'wholesale',
          'wsale',
        ].includes(h)
    );

    const preparedRows: PreparedRow[] = [];

    parsedData.rows.forEach((row, idx) => {
      const rawBarcode =
        columnMapping.skuCol >= 0 && row[columnMapping.skuCol]
          ? cleanBarcodeValue(row[columnMapping.skuCol])
          : '';
      const rawVendorSku =
        columnMapping.vendorSkuCol !== undefined &&
        columnMapping.vendorSkuCol >= 0 &&
        row[columnMapping.vendorSkuCol]
          ? cleanBarcodeValue(row[columnMapping.vendorSkuCol])
          : undefined;
      const rawQty =
        columnMapping.qtyCol >= 0 && row[columnMapping.qtyCol]
          ? row[columnMapping.qtyCol].trim()
          : '0';
      const rawName =
        columnMapping.nameCol !== undefined &&
        columnMapping.nameCol >= 0 &&
        row[columnMapping.nameCol]
          ? row[columnMapping.nameCol].trim()
          : undefined;

      const extraTextCandidates = row
        .filter((_, colIdx) => {
          if (colIdx === columnMapping.qtyCol) return false;
          if (colIdx === columnMapping.skuCol) return false;
          if (colIdx === columnMapping.vendorSkuCol) return false;
          if (colIdx === columnMapping.nameCol) return false;
          return true;
        })
        .map((cell) => (cell || '').trim())
        .filter((val) => val.length > 1 && isNaN(Number(val)));

      if (!rawBarcode && !rawVendorSku && !rawName && extraTextCandidates.length === 0) {
        return; // skip completely blank rows
      }

      const uploadedQty = parseUploadedQuantity(rawQty);
      const parsedCost =
        costColIdx >= 0 && row[costColIdx]
          ? parseFloat(String(row[costColIdx]).replace(/[^0-9.-]/g, ''))
          : NaN;
      const uploadedCost = !isNaN(parsedCost) && parsedCost > 0 ? parsedCost : undefined;

      const parsedSellingPrice =
        sellingPriceColIdx >= 0 && row[sellingPriceColIdx]
          ? parseFloat(String(row[sellingPriceColIdx]).replace(/[^0-9.-]/g, ''))
          : NaN;
      const uploadedSellingPrice =
        !isNaN(parsedSellingPrice) && parsedSellingPrice > 0 ? parsedSellingPrice : undefined;

      const parsedDayPrice =
        dayPriceColIdx >= 0 && row[dayPriceColIdx]
          ? parseFloat(String(row[dayPriceColIdx]).replace(/[^0-9.-]/g, ''))
          : NaN;
      const uploadedDayPrice =
        !isNaN(parsedDayPrice) && parsedDayPrice > 0 ? parsedDayPrice : undefined;

      preparedRows.push({
        rowIdx: idx,
        rawBarcode,
        rawVendorSku,
        rawName,
        fallbackDescCandidates: rawName ? [rawName] : extraTextCandidates.slice(0, 1),
        uploadedQty,
        uploadedCost,
        uploadedDayPrice,
        uploadedSellingPrice,
        matchedItem: null,
        matchReason: undefined,
        isManualMatch: false,
        matchPriority: 99,
      });
    });

    const claimedItemIds = new Set<string>();
    const allowDuplicatePrimaryMatch = applyMode === 'add';

    // PASS 0: Manual overrides chosen by user
    for (const r of preparedRows) {
      const manualProductId = manualMatches[r.rowIdx];
      if (manualProductId) {
        const manualProduct = session.items.find((i) => i.id === manualProductId) || null;
        if (manualProduct) {
          r.matchedItem = manualProduct;
          r.matchReason = 'Manually Matched';
          r.isManualMatch = true;
          r.matchPriority = 1;
          claimedItemIds.add(manualProduct.id);
        }
      }
    }

    // Helper for Primary SKU lookup
    const matchPrimarySku = (val: string | undefined, rowNameHint?: string, allowClaimed = false): { item: InventoryItem; reason: string } | null => {
      if (!val) return null;
      const cleaned = cleanBarcodeValue(val);
      const bLower = cleaned.toLowerCase();
      if (!bLower) return null;
      const bClean = bLower.replace(/[^a-z0-9]/g, '');
      const bZeroTrim = bLower.replace(/^0+/, '');

      const exactCand = selectBestCandidate(lookupMaps.exactPrimarySku.get(bLower), claimedItemIds, allowClaimed, rowNameHint);
      if (exactCand) return { item: exactCand, reason: 'Matched by Barcode' };

      const prefixZeroCand = selectBestCandidate(lookupMaps.exactPrimarySku.get('0' + bLower), claimedItemIds, allowClaimed, rowNameHint);
      if (prefixZeroCand) return { item: prefixZeroCand, reason: 'Matched by Barcode (Prefix 0)' };

      if (bZeroTrim) {
        const zeroCand = selectBestCandidate(lookupMaps.zeroPrimarySku.get(bZeroTrim), claimedItemIds, allowClaimed, rowNameHint);
        if (zeroCand) return { item: zeroCand, reason: 'Matched by Barcode (0-trimmed)' };
      }

      if (bClean) {
        const cleanCand = selectBestCandidate(lookupMaps.cleanPrimarySku.get(bClean), claimedItemIds, allowClaimed, rowNameHint);
        if (cleanCand) return { item: cleanCand, reason: 'Matched by Barcode' };
      }

      const idHit = lookupMaps.idMap.get(bLower);
      if (idHit && (!claimedItemIds.has(idHit.id) || allowClaimed)) {
        return { item: idHit, reason: 'Matched by Item ID' };
      }

      return null;
    };

    // Helper for Alternate / Case Barcode lookup
    const matchAltBarcode = (val: string | undefined, rowNameHint?: string): { item: InventoryItem; reason: string } | null => {
      if (!val) return null;
      const cleaned = cleanBarcodeValue(val);
      const bLower = cleaned.toLowerCase();
      if (!bLower) return null;
      const bClean = bLower.replace(/[^a-z0-9]/g, '');
      const bZeroTrim = bLower.replace(/^0+/, '');

      const exactCand = selectBestCandidate(lookupMaps.exactAltBarcode.get(bLower), claimedItemIds, allowDuplicatePrimaryMatch, rowNameHint);
      if (exactCand) return { item: exactCand, reason: 'Matched by Alternate Barcode' };

      if (bZeroTrim) {
        const zeroCand = selectBestCandidate(lookupMaps.zeroAltBarcode.get(bZeroTrim), claimedItemIds, allowDuplicatePrimaryMatch, rowNameHint);
        if (zeroCand) return { item: zeroCand, reason: 'Matched by Alternate Barcode (0-trimmed)' };
      }

      if (bClean) {
        const cleanCand = selectBestCandidate(lookupMaps.cleanAltBarcode.get(bClean), claimedItemIds, allowDuplicatePrimaryMatch, rowNameHint);
        if (cleanCand) return { item: cleanCand, reason: 'Matched by Alternate Barcode' };
      }

      return null;
    };

    // Helper for Vendor SKU lookup (strictly against unclaimed items so shared Vendor SKUs never overwrite another product)
    const matchVendorSku = (val: string | undefined, rowNameHint?: string): { item: InventoryItem; reason: string } | null => {
      if (!val) return null;
      const cleaned = cleanBarcodeValue(val);
      const vLower = cleaned.toLowerCase();
      if (!vLower) return null;
      const vClean = vLower.replace(/[^a-z0-9]/g, '');
      const vZeroTrim = vLower.replace(/^0+/, '');

      const exactCand = selectBestCandidate(lookupMaps.exactVendorSku.get(vLower), claimedItemIds, false, rowNameHint);
      if (exactCand) return { item: exactCand, reason: 'Matched by Vendor SKU' };

      if (vZeroTrim) {
        const zeroCand = selectBestCandidate(lookupMaps.zeroStrippedVendorSku.get(vZeroTrim), claimedItemIds, false, rowNameHint);
        if (zeroCand) return { item: zeroCand, reason: 'Matched by Vendor SKU' };
      }

      if (vClean) {
        const cleanCand = selectBestCandidate(lookupMaps.cleanVendorSku.get(vClean), claimedItemIds, false, rowNameHint);
        if (cleanCand) return { item: cleanCand, reason: 'Matched by Vendor SKU' };
      }

      return null;
    };

    // Helper for Description / Product Name lookup (strictly against unclaimed items, requiring numeric pack/size tokens to match)
    const matchDescription = (candidates: string[]): { item: InventoryItem; reason: string } | null => {
      for (const rawCandidate of candidates) {
        const cTrim = rawCandidate.trim();
        if (!cTrim) continue;
        const cLower = cTrim.toLowerCase();

        const exactCand = selectBestCandidate(lookupMaps.exactName.get(cLower), claimedItemIds, false, cTrim);
        if (exactCand) return { item: exactCand, reason: 'Matched by Description' };

        const cNorm = normalizeDesc(cLower);
        if (cNorm) {
          const normCand = selectBestCandidate(lookupMaps.normalizedName.get(cNorm), claimedItemIds, false, cTrim);
          if (normCand) return { item: normCand, reason: 'Matched by Description' };
        }

        const cClean = cLower.replace(/[^a-z0-9]/g, '');
        if (cClean) {
          const cleanCand = selectBestCandidate(lookupMaps.cleanName.get(cClean), claimedItemIds, false, cTrim);
          if (cleanCand) return { item: cleanCand, reason: 'Matched by Description' };
        }

        // Unambiguous partial description match ONLY on unclaimed items and ONLY when all numeric tokens (e.g. 8pk vs 12pk) match
        if (cNorm.length >= 5 && !/^\d+$/.test(cNorm)) {
          const cNums = extractNumericTokens(cNorm);
          const partialMatches = session.items.filter((item) => {
            if (claimedItemIds.has(item.id)) return false;
            const itemNorm = normalizeDesc(item.name || '');
            if (itemNorm.length < 5) return false;
            if (!(itemNorm.includes(cNorm) || cNorm.includes(itemNorm))) return false;
            const iNums = extractNumericTokens(itemNorm);
            if (cNums.length > 0 || iNums.length > 0) {
              if (cNums.join('|') !== iNums.join('|')) return false;
            }
            return true;
          });
          if (partialMatches.length === 1) {
            return { item: partialMatches[0], reason: 'Matched by Description' };
          }
        }
      }
      return null;
    };

    if (session.items.length > 0) {
      // PASS 1: Primary Barcode / SKU matches on rawBarcode
      if (matchStrategy === 'auto' || matchStrategy === 'sku') {
        for (const r of preparedRows) {
          if (r.matchedItem) continue;
          const hit = matchPrimarySku(r.rawBarcode, r.rawName, allowDuplicatePrimaryMatch);
          if (hit) {
            r.matchedItem = hit.item;
            r.matchReason = hit.reason;
            r.matchPriority = 2;
            claimedItemIds.add(hit.item.id);
          }
        }

        // PASS 2: Alternate / Case Barcode matches on rawBarcode, then Primary/Alt Barcode on rawVendorSku
        for (const r of preparedRows) {
          if (r.matchedItem) continue;
          const hit =
            matchAltBarcode(r.rawBarcode, r.rawName) ||
            matchPrimarySku(r.rawVendorSku, r.rawName, false) ||
            matchAltBarcode(r.rawVendorSku, r.rawName);
          if (hit) {
            r.matchedItem = hit.item;
            r.matchReason = hit.reason;
            r.matchPriority = 3;
            claimedItemIds.add(hit.item.id);
          }
        }
      }

      // PASS 3: Vendor SKU matches on remaining unmatched rows
      if (matchStrategy === 'auto' || matchStrategy === 'vendor_sku' || matchStrategy === 'sku') {
        for (const r of preparedRows) {
          if (r.matchedItem) continue;
          const hit =
            matchVendorSku(r.rawVendorSku, r.rawName) ||
            matchVendorSku(r.rawBarcode, r.rawName);
          if (hit) {
            r.matchedItem = hit.item;
            r.matchReason = hit.reason;
            r.matchPriority = 4;
            claimedItemIds.add(hit.item.id);
          }
        }
      }

      // PASS 4: Description / Product Name matches on remaining unmatched rows
      if (matchStrategy === 'auto' || matchStrategy === 'name') {
        for (const r of preparedRows) {
          if (r.matchedItem) continue;
          // Only fall back to Description if the row has no barcode OR if its barcode didn't match anything
          const descCandidates =
            matchStrategy === 'name'
              ? [r.rawName, ...r.fallbackDescCandidates, r.rawBarcode, r.rawVendorSku].filter(
                  (v): v is string => Boolean(v && v.trim().length > 0)
                )
              : r.fallbackDescCandidates;
          const hit = matchDescription(descCandidates);
          if (hit) {
            r.matchedItem = hit.item;
            r.matchReason = hit.reason;
            r.matchPriority = 5;
            claimedItemIds.add(hit.item.id);
          }
        }
      }
    }

    return preparedRows.map((r): ParsedQuantityRow => {
      const matchedItem = r.matchedItem;
      const isMatched = matchedItem !== null;
      const currentQty = matchedItem
        ? targetField === 'counted'
          ? matchedItem.countedQty
          : matchedItem.expectedQty
        : 0;

      let newQty = r.uploadedQty;
      if (applyMode === 'add') {
        newQty = currentQty + r.uploadedQty;
      }

      const qtyDiff = newQty - currentQty;

      return {
        rowIdx: r.rowIdx,
        rawBarcode:
          r.rawBarcode ||
          r.rawVendorSku ||
          matchedItem?.sku ||
          (r.rawName ? `ITEM-${r.rowIdx + 1}` : ''),
        uploadedBarcodeInput: r.rawBarcode || r.rawVendorSku || '',
        rawVendorSku: r.rawVendorSku,
        rawName: r.rawName || r.fallbackDescCandidates[0],
        matchedItem,
        uploadedQty: r.uploadedQty,
        currentQty,
        newQty,
        qtyDiff,
        isMatched,
        isManualMatch: r.isManualMatch,
        matchReason: r.matchReason,
        matchPriority: r.matchPriority,
        uploadedCost: r.uploadedCost,
        uploadedDayPrice: r.uploadedDayPrice,
        uploadedSellingPrice: r.uploadedSellingPrice,
      };
    });
  }, [parsedData, columnMapping, lookupMaps, targetField, applyMode, matchStrategy, manualMatches, session.items]);

  // Summary counts
  const matchedRows = useMemo(() => rowAnalysis.filter((r) => r.isMatched), [rowAnalysis]);
  const unmatchedRows = useMemo(() => rowAnalysis.filter((r) => !r.isMatched), [rowAnalysis]);

  const displayedRows = useMemo(() => {
    if (previewTab === 'matched') return matchedRows;
    if (previewTab === 'unmatched') return unmatchedRows;
    return rowAnalysis;
  }, [rowAnalysis, matchedRows, unmatchedRows, previewTab]);

  const activePickerRow = useMemo(() => {
    if (activePickerRowIdx === null) return null;
    return rowAnalysis.find((r) => r.rowIdx === activePickerRowIdx) || null;
  }, [activePickerRowIdx, rowAnalysis]);

  // Ranked and filtered catalog products for the manual product picker modal
  const pickerProducts = useMemo(() => {
    const query = pickerSearchQuery.trim().toLowerCase();
    const rowNameWords = (activePickerRow?.rawName || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3);
    const rowCodeClean = (activePickerRow?.uploadedBarcodeInput || '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');

    const scoreItem = (item: InventoryItem): number => {
      let score = 0;
      const itemNameLower = (item.name || '').toLowerCase();
      const itemSkuClean = (item.sku || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const itemVendorClean = (item.vendorSku || '').toLowerCase().replace(/[^a-z0-9]/g, '');

      if (rowCodeClean && rowCodeClean.length >= 3) {
        if (itemSkuClean.includes(rowCodeClean) || rowCodeClean.includes(itemSkuClean)) {
          score += 5;
        }
        if (itemVendorClean && (itemVendorClean.includes(rowCodeClean) || rowCodeClean.includes(itemVendorClean))) {
          score += 4;
        }
      }

      rowNameWords.forEach((word) => {
        if (itemNameLower.includes(word)) {
          score += 2;
        }
      });

      return score;
    };

    const filtered = session.items.filter((item) => {
      if (!query) return true;
      const matchName = (item.name || '').toLowerCase().includes(query);
      const matchSku = (item.sku || '').toLowerCase().includes(query);
      const matchVendorSku = (item.vendorSku || '').toLowerCase().includes(query);
      const matchVendor = (item.vendor || '').toLowerCase().includes(query);
      const matchLocation = (item.location || '').toLowerCase().includes(query);
      const matchCategory = (item.category || '').toLowerCase().includes(query);
      const matchAlt =
        item.alternateBarcodes?.some((alt) => alt.toLowerCase().includes(query)) || false;
      return (
        matchName ||
        matchSku ||
        matchVendorSku ||
        matchVendor ||
        matchLocation ||
        matchCategory ||
        matchAlt
      );
    });

    return filtered
      .map((item) => ({ item, score: scoreItem(item) }))
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return (a.item.name || '').localeCompare(b.item.name || '');
      });
  }, [session.items, pickerSearchQuery, activePickerRow]);

  const salesComparisonPreview = useMemo(() => {
    if (matchedRows.length === 0 || session.items.length === 0) return null;
    return previewImportSalesComparison(
      session.items,
      matchedRows.map((r) => ({
        sku: r.matchedItem?.sku || r.rawBarcode,
        vendorSku: r.matchedItem?.vendorSku || r.rawVendorSku,
        name: r.matchedItem?.name || r.rawName,
        incomingQty: r.newQty,
        cost: r.matchedItem?.cost,
        sellingPrice: r.matchedItem?.sellingPrice,
      }))
    );
  }, [matchedRows, session.items]);

  const handleConfirmApply = () => {
    if (!parsedData || !columnMapping || rowAnalysis.length === 0) return;

    // If 0 items matched and user is in 'skip' mode, switch to 'add' mode so they are unblocked!
    let effectiveUnmatchedMode = unmatchedMode;
    if (matchedRows.length === 0 && unmatchedMode === 'skip') {
      effectiveUnmatchedMode = 'add';
      setUnmatchedMode('add');
    }

    // Group matched rows directly by their matched catalog item ID (supports Barcode, Vendor SKU, Description, and Manual matches!)
    const matchedUpdatesByItemId = new Map<string, ParsedQuantityRow>();
    const manualAltBarcodesByItemId = new Map<string, Set<string>>();
    const unmatchedUpdatesByKey = new Map<string, ParsedQuantityRow>();

    rowAnalysis.forEach((row) => {
      if (row.isMatched && row.matchedItem) {
        const itemId = row.matchedItem.id;

        // If manually matched and has a real uploaded barcode, save it as an alternate barcode for future uploads
        if (row.isManualMatch && row.uploadedBarcodeInput) {
          const candidateCode = row.uploadedBarcodeInput.trim();
          const primarySkuLower = (row.matchedItem.sku || '').trim().toLowerCase();
          const vendorSkuLower = (row.matchedItem.vendorSku || '').trim().toLowerCase();
          if (
            candidateCode &&
            !candidateCode.startsWith('ITEM-') &&
            candidateCode.toLowerCase() !== primarySkuLower &&
            candidateCode.toLowerCase() !== vendorSkuLower
          ) {
            if (!manualAltBarcodesByItemId.has(itemId)) {
              manualAltBarcodesByItemId.set(itemId, new Set<string>());
            }
            manualAltBarcodesByItemId.get(itemId)!.add(candidateCode);
          }
        }

        if (matchedUpdatesByItemId.has(itemId)) {
          const prev = matchedUpdatesByItemId.get(itemId)!;
          if (applyMode === 'add') {
            const combinedUpload = prev.uploadedQty + row.uploadedQty;
            const finalQty = prev.currentQty + combinedUpload;
            matchedUpdatesByItemId.set(itemId, {
              ...prev,
              uploadedQty: combinedUpload,
              newQty: finalQty,
              qtyDiff: finalQty - prev.currentQty,
            });
          } else {
            // Never allow a lower-priority match (e.g. fallback Vendor SKU / Description) to overwrite a higher-priority match (e.g. Manual / Primary Barcode)
            const prevPriority = prev.matchPriority ?? 99;
            const nextPriority = row.matchPriority ?? 99;
            if (nextPriority <= prevPriority) {
              matchedUpdatesByItemId.set(itemId, row);
            }
          }
        } else {
          matchedUpdatesByItemId.set(itemId, row);
        }
      } else {
        const key = (row.rawBarcode || row.rawVendorSku || row.rawName || `row_${row.rowIdx}`).toLowerCase();
        if (applyMode === 'add' && unmatchedUpdatesByKey.has(key)) {
          const prev = unmatchedUpdatesByKey.get(key)!;
          unmatchedUpdatesByKey.set(key, {
            ...prev,
            uploadedQty: prev.uploadedQty + row.uploadedQty,
            newQty: prev.newQty + row.uploadedQty,
            qtyDiff: prev.qtyDiff + row.uploadedQty,
          });
        } else {
          unmatchedUpdatesByKey.set(key, row);
        }
      }
    });

    const now = new Date().toISOString();
    const updatedItems: InventoryItem[] = [];
    const newHistoryEntries: ScanLogEntry[] = [];
    let matchedCount = 0;

    // 1. Update existing items matched by Barcode, Vendor SKU, Description, or Manual Picker
    session.items.forEach((item) => {
      const matchedUpdate = matchedUpdatesByItemId.get(item.id);

      if (matchedUpdate) {
        matchedCount++;
        const prevQty = targetField === 'counted' ? item.countedQty : item.expectedQty;
        const finalQty = matchedUpdate.newQty;

        // Merge any newly linked alternate barcodes from manual matches
        const newAltSet = manualAltBarcodesByItemId.get(item.id);
        let mergedAlternateBarcodes = item.alternateBarcodes;
        if (newAltSet && newAltSet.size > 0) {
          const existingAlts = item.alternateBarcodes || [];
          const seenLower = new Set(existingAlts.map((a) => a.trim().toLowerCase()));
          seenLower.add((item.sku || '').trim().toLowerCase());
          const combined = [...existingAlts];
          newAltSet.forEach((code) => {
            if (!seenLower.has(code.toLowerCase())) {
              seenLower.add(code.toLowerCase());
              combined.push(code);
            }
          });
          mergedAlternateBarcodes = combined;
        }

        const nextCost =
          matchedUpdate.uploadedCost !== undefined && matchedUpdate.uploadedCost > 0
            ? matchedUpdate.uploadedCost
            : item.cost;
        const didCostChange = Boolean(
          item.cost !== undefined &&
            item.cost > 0 &&
            nextCost !== undefined &&
            nextCost > 0 &&
            Math.round(nextCost * 100) !== Math.round(item.cost * 100)
        );

        const updatedItem: InventoryItem = {
          ...item,
          alternateBarcodes: mergedAlternateBarcodes,
          countedQty: targetField === 'counted' ? finalQty : item.countedQty,
          expectedQty: targetField === 'expected' ? finalQty : item.expectedQty,
          cost: nextCost,
          previousCost: didCostChange ? item.cost : item.previousCost,
          costChangedAt: didCostChange ? now : item.costChangedAt,
          costChangeSource: didCostChange ? 'Quantity Upload' : item.costChangeSource,
          dayPrice:
            matchedUpdate.uploadedDayPrice !== undefined && matchedUpdate.uploadedDayPrice > 0
              ? matchedUpdate.uploadedDayPrice
              : item.dayPrice,
          sellingPrice:
            matchedUpdate.uploadedSellingPrice !== undefined &&
            matchedUpdate.uploadedSellingPrice > 0
              ? matchedUpdate.uploadedSellingPrice
              : item.sellingPrice,
          lastScannedAt: targetField === 'counted' ? now : item.lastScannedAt,
        };
        updatedItems.push(updatedItem);

        if (targetField === 'counted') {
          newHistoryEntries.push({
            id: `hist_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            timestamp: now,
            itemId: item.id,
            sku: item.sku,
            itemName: item.name,
            qtyChanged: finalQty - prevQty,
            previousQty: prevQty,
            newQty: finalQty,
            actionType: 'quantity_upload',
          });
        }
      } else {
        updatedItems.push(item);
      }
    });

    // 2. Add unmatched as new items if effectiveUnmatchedMode === 'add'
    let addedCount = 0;
    if (effectiveUnmatchedMode === 'add') {
      unmatchedUpdatesByKey.forEach((unmatched) => {
        addedCount++;
        const itemSku =
          unmatched.rawBarcode ||
          unmatched.rawVendorSku ||
          `SKU-${Date.now().toString().slice(-6)}`;
        const itemName =
          unmatched.rawName ||
          (unmatched.rawBarcode
            ? `Product (${unmatched.rawBarcode})`
            : `Catalog Item ${addedCount}`);

        const newItem: InventoryItem = {
          id: `item_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          sku: itemSku,
          vendorSku: unmatched.rawVendorSku,
          name: itemName,
          category: 'Uploaded Quantities',
          expectedQty: targetField === 'expected' ? unmatched.uploadedQty : 0,
          countedQty: targetField === 'counted' ? unmatched.uploadedQty : 0,
          lastScannedAt: targetField === 'counted' ? now : undefined,
          isNewItem: true,
        };
        updatedItems.push(newItem);

        if (targetField === 'counted') {
          newHistoryEntries.push({
            id: `hist_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            timestamp: now,
            itemId: newItem.id,
            sku: newItem.sku,
            itemName: newItem.name,
            qtyChanged: unmatched.uploadedQty,
            previousQty: 0,
            newQty: unmatched.uploadedQty,
            actionType: 'quantity_upload',
          });
        }
      });
    }

    soundFx.playCountConfirmed();
    onApplyQuantities(updatedItems, newHistoryEntries, {
      matchedCount,
      unmatchedCount: unmatchedRows.length,
      addedCount,
      targetField,
    });
  };

  // Dynamic apply button properties
  const isCatalogEmpty = session.items.length === 0;
  const hasRows = rowAnalysis.length > 0;
  const noMatchesFound = hasRows && matchedRows.length === 0;

  let applyButtonText = `Apply Quantities (${matchedRows.length} Existing Products)`;
  if (unmatchedMode === 'add') {
    if (matchedRows.length > 0 && unmatchedRows.length > 0) {
      applyButtonText = `Apply Quantities (${matchedRows.length} Matched + ${unmatchedRows.length} New)`;
    } else if (matchedRows.length > 0) {
      applyButtonText = `Apply Quantities (${matchedRows.length} Existing Products)`;
    } else {
      applyButtonText = `Add & Apply All (${unmatchedRows.length} Products with Quantities)`;
    }
  } else if (noMatchesFound) {
    applyButtonText = `Add as New Products (${unmatchedRows.length} Items)`;
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm overflow-y-auto flex p-3 sm:p-4">
      <div className="my-auto mx-auto w-full max-w-3xl bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl flex flex-col max-h-[calc(100dvh-1.5rem)] md:max-h-[90vh] overflow-hidden">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 bg-slate-900/90">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center font-bold">
              <Hash className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-bold text-white text-base">
                  Upload Quantities for Products
                </h3>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
                  {session.items.length} Products in Current Catalog
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Update Expected Stock Targets or Counted Quantities from CSV, scanner files, or Excel
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {errorMessage && (
            <div className="p-3.5 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Empty Catalog Notice */}
          {isCatalogEmpty && (
            <div className="p-4 rounded-2xl bg-blue-950/40 border border-blue-500/30 text-xs space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-blue-300 font-semibold">
                  <PackagePlus className="w-4 h-4 text-blue-400" />
                  <span>Current session is empty (0 products)</span>
                </div>
                {onSyncFromDb && (
                  <button
                    type="button"
                    onClick={onSyncFromDb}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-600/30 hover:bg-blue-600/50 text-blue-200 border border-blue-500/30 font-medium transition-colors cursor-pointer"
                  >
                    <Database className="w-3.5 h-3.5" />
                    Load from Local Offline DB
                  </button>
                )}
              </div>
              <p className="text-slate-300">
                Any quantities you upload now will be registered as active inventory items and saved to your Local Offline Database.
              </p>
            </div>
          )}

          {!parsedData ? (
            /* Upload State */
            <div className="space-y-5">
              {/* Dropzone */}
              <div
                onDragEnter={handleDrag}
                onDragLeave={handleDrag}
                onDragOver={handleDrag}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                className={`border-2 border-dashed rounded-3xl p-8 sm:p-10 text-center cursor-pointer transition-all flex flex-col items-center justify-center gap-3 ${
                  dragActive
                    ? 'border-amber-400 bg-amber-500/10 scale-[1.01]'
                    : 'border-slate-700 hover:border-slate-500 bg-slate-950/60'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".dbf,.DBF,.xls,.xlsx,.xlsm,.csv,.txt,.tsv,application/x-dbf,application/dbf,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files && e.target.files[0]) {
                      handleFileProcess(e.target.files[0]);
                    }
                  }}
                />
                {isLoading ? (
                  <div className="flex flex-col items-center gap-2 py-4">
                    <Loader2 className="w-10 h-10 text-amber-400 animate-spin" />
                    <p className="text-sm font-semibold text-white">Reading product quantities...</p>
                    <p className="text-xs text-slate-400">Parsing columns and barcode quantities</p>
                  </div>
                ) : (
                  <>
                    <div className="w-14 h-14 rounded-2xl bg-amber-500/10 text-amber-400 flex items-center justify-center shadow-inner">
                      <FileSpreadsheet className="w-7 h-7" />
                    </div>
                    <div>
                      <p className="text-base font-bold text-white mb-1">
                        Drop your single <span className="text-sky-400">PRODUCT.DBF</span>, <span className="text-amber-400">.xls</span>, <span className="text-amber-400">.xlsx</span>, or <span className="text-amber-400">.csv</span> file here, or{' '}
                        <span className="text-amber-400 underline underline-offset-2">Browse</span>
                      </p>
                      <p className="text-xs text-slate-400">
                        Updates only stock quantities (ON_HAND) — never overwrites your product names, prices, or categories
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
                      <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 font-mono text-[10px] font-semibold border border-sky-500/30">
                        PRODUCT.DBF (Single POS File)
                      </span>
                      <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono text-[10px] font-semibold border border-emerald-500/25">
                        .XLS / .XLSX
                      </span>
                      <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 font-mono text-[10px] font-semibold border border-amber-500/25">
                        .CSV / .TSV
                      </span>
                    </div>
                  </>
                )}
              </div>

              {/* Template Helpers & Sample Testing */}
              <div className="bg-slate-950/80 rounded-2xl p-4 border border-slate-800 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
                    <FileSpreadsheet className="w-4 h-4 text-amber-400" />
                    Templates & Quick Testing
                  </span>
                  {session.items.length > 0 && (
                    <button
                      type="button"
                      onClick={handleLoadSampleQuantities}
                      className="text-xs font-semibold text-amber-400 hover:text-amber-300 flex items-center gap-1.5 transition-colors bg-amber-500/10 px-3 py-1.5 rounded-lg border border-amber-500/20 cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      Try Sample Expected Quantities
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={handleDownloadExistingProductsTemplate}
                    disabled={session.items.length === 0}
                    className="p-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-left transition-all hover:border-amber-500/40 group disabled:opacity-50 cursor-pointer"
                  >
                    <div className="flex items-center justify-between mb-1">
                      <h4 className="font-semibold text-xs text-white group-hover:text-amber-300">
                        Export Existing Catalog Template
                      </h4>
                      <Download className="w-3.5 h-3.5 text-slate-400 group-hover:text-amber-400" />
                    </div>
                    <p className="text-[11px] text-slate-400">
                      Pre-filled with all {session.items.length} barcodes & names ready for expected or physical counts.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadBlankTemplate}
                    className="p-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-left transition-all hover:border-amber-500/40 group cursor-pointer"
                  >
                    <div className="flex items-center justify-between mb-1">
                      <h4 className="font-semibold text-xs text-white group-hover:text-amber-300">
                        Blank Barcode + Quantity CSV
                      </h4>
                      <Download className="w-3.5 h-3.5 text-slate-400 group-hover:text-amber-400" />
                    </div>
                    <p className="text-[11px] text-slate-400">
                      Minimal 2-column CSV layout for barcode scanners or quick bulk counts.
                    </p>
                  </button>
                </div>
              </div>

              {/* Link to Full Catalog Import */}
              {onSwitchToFullImport && (
                <div className="flex items-center justify-between p-3.5 rounded-xl bg-slate-950 border border-slate-800/80 text-xs">
                  <div className="flex items-center gap-2 text-slate-400">
                    <Layers className="w-4 h-4 text-blue-400 shrink-0" />
                    <span>Need to import brand new products, prices, categories, and shelf locations?</span>
                  </div>
                  <button
                    type="button"
                    onClick={onSwitchToFullImport}
                    className="text-amber-400 font-bold hover:underline whitespace-nowrap ml-2 cursor-pointer"
                  >
                    Switch to Full Import &rarr;
                  </button>
                </div>
              )}
            </div>
          ) : (
            /* Mapping, Options & Live Match Preview */
            <div className="space-y-5">
              {/* File Info Bar */}
              <div className="flex items-center justify-between bg-slate-950 p-3 rounded-2xl border border-slate-800">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span className="text-xs font-mono text-slate-300 font-semibold">
                    {parsedData.rows.length} rows parsed from file ({parsedData.headers.length} columns)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setParsedData(null);
                    setColumnMapping(null);
                    setManualMatches({});
                    setActivePickerRowIdx(null);
                  }}
                  className="text-xs text-amber-400 hover:underline cursor-pointer"
                >
                  Choose Different File
                </button>
              </div>

              {/* Target Field Quick Selector Banner */}
              <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <span className="text-xs font-bold text-white block">
                    Which quantity are you uploading?
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {targetField === 'expected'
                      ? 'Updating Expected Stock Targets (Book inventory to reconcile against)'
                      : 'Updating Counted Physical Stock (Scanned audit counts on shelf)'}
                  </span>
                </div>
                <div className="flex items-center bg-slate-900 p-1 rounded-xl border border-slate-700/80 shrink-0">
                  <button
                    type="button"
                    onClick={() => setTargetField('expected')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                      targetField === 'expected'
                        ? 'bg-blue-600 text-white shadow-md'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <PackagePlus className="w-3.5 h-3.5" />
                    Expected Quantity
                  </button>
                  <button
                    type="button"
                    onClick={() => setTargetField('counted')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                      targetField === 'counted'
                        ? 'bg-amber-500 text-slate-950 shadow-md'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <CheckSquare className="w-3.5 h-3.5" />
                    Counted Quantity
                  </button>
                </div>
              </div>

              {/* Column Selection & Match Strategy */}
              {columnMapping && (
                <div className="bg-slate-950/70 p-4 rounded-2xl border border-slate-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-bold text-white uppercase tracking-wider">
                      Select File Columns
                    </h4>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-slate-400">Matching Mode:</span>
                      <select
                        value={matchStrategy}
                        onChange={(e) => setMatchStrategy(e.target.value as MatchStrategy)}
                        className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-xs text-amber-400 font-semibold focus:outline-none cursor-pointer"
                      >
                        <option value="auto">
                          Auto (Barcode &rarr; Vendor SKU &rarr; Description)
                        </option>
                        <option value="sku">Barcode / SKU only</option>
                        <option value="vendor_sku">Vendor SKU only</option>
                        <option value="name">Description / Product Name only</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    {/* Barcode / SKU Column */}
                    <div>
                      <label className="text-[11px] font-semibold text-amber-400 block mb-1">
                        Barcode / SKU Column
                      </label>
                      <select
                        value={columnMapping.skuCol}
                        onChange={(e) =>
                          setColumnMapping({
                            ...columnMapping,
                            skuCol: parseInt(e.target.value),
                          })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400 cursor-pointer"
                      >
                        <option value={-1}>None</option>
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Vendor SKU Column */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                        Vendor SKU Column (Optional)
                      </label>
                      <select
                        value={columnMapping.vendorSkuCol ?? -1}
                        onChange={(e) => {
                          const val = parseInt(e.target.value);
                          setColumnMapping({
                            ...columnMapping,
                            vendorSkuCol: val === -1 ? undefined : val,
                          });
                        }}
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400 cursor-pointer"
                      >
                        <option value={-1}>None</option>
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Description / Product Name Column */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                        Description / Name Column
                      </label>
                      <select
                        value={columnMapping.nameCol ?? -1}
                        onChange={(e) => {
                          const val = parseInt(e.target.value);
                          setColumnMapping({
                            ...columnMapping,
                            nameCol: val === -1 ? undefined : val,
                          });
                        }}
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400 cursor-pointer"
                      >
                        <option value={-1}>Auto-detect from row</option>
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Quantity Column */}
                    <div>
                      <label className="text-[11px] font-semibold text-amber-400 block mb-1">
                        Quantity Column *
                      </label>
                      <select
                        value={columnMapping.qtyCol}
                        onChange={(e) =>
                          setColumnMapping({
                            ...columnMapping,
                            qtyCol: parseInt(e.target.value),
                          })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400 cursor-pointer"
                      >
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {/* Update Options (Target field & Apply mode) */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {/* 1. Target Quantity Field */}
                <div className="bg-slate-950 p-3.5 rounded-2xl border border-slate-800 space-y-2">
                  <label className="text-[11px] font-bold text-white uppercase tracking-wider block">
                    1. Target Field
                  </label>
                  <div className="space-y-1.5">
                    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                      <input
                        type="radio"
                        name="targetField"
                        value="expected"
                        checked={targetField === 'expected'}
                        onChange={() => setTargetField('expected')}
                        className="text-blue-500 focus:ring-0"
                      />
                      <span>
                        <strong className="text-white block">Expected Quantity</strong>
                        <span className="text-[10px] text-slate-400">Book inventory / system target</span>
                      </span>
                    </label>

                    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer pt-1">
                      <input
                        type="radio"
                        name="targetField"
                        value="counted"
                        checked={targetField === 'counted'}
                        onChange={() => setTargetField('counted')}
                        className="text-amber-500 focus:ring-0"
                      />
                      <span>
                        <strong className="text-white block">Counted Quantity</strong>
                        <span className="text-[10px] text-slate-400">Physical audit on shelf</span>
                      </span>
                    </label>
                  </div>
                </div>

                {/* 2. Apply Mode */}
                <div className="bg-slate-950 p-3.5 rounded-2xl border border-slate-800 space-y-2">
                  <label className="text-[11px] font-bold text-white uppercase tracking-wider block">
                    2. Quantity Mode
                  </label>
                  <div className="space-y-1.5">
                    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                      <input
                        type="radio"
                        name="applyMode"
                        value="set"
                        checked={applyMode === 'set'}
                        onChange={() => setApplyMode('set')}
                        className="text-amber-500 focus:ring-0"
                      />
                      <span>
                        <strong className="text-white block">Set Value (Overwrite)</strong>
                        <span className="text-[10px] text-slate-400">Replace current with uploaded</span>
                      </span>
                    </label>

                    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer pt-1">
                      <input
                        type="radio"
                        name="applyMode"
                        value="add"
                        checked={applyMode === 'add'}
                        onChange={() => setApplyMode('add')}
                        className="text-amber-500 focus:ring-0"
                      />
                      <span>
                        <strong className="text-white block">Add to Current</strong>
                        <span className="text-[10px] text-slate-400">Sum with existing quantity</span>
                      </span>
                    </label>
                  </div>
                </div>

                {/* 3. Unmatched Items */}
                <div className="bg-slate-950 p-3.5 rounded-2xl border border-slate-800 space-y-2">
                  <label className="text-[11px] font-bold text-white uppercase tracking-wider block">
                    3. Unmatched Barcodes
                  </label>
                  <div className="space-y-1.5">
                    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                      <input
                        type="radio"
                        name="unmatchedMode"
                        value="add"
                        checked={unmatchedMode === 'add'}
                        onChange={() => setUnmatchedMode('add')}
                        className="text-emerald-500 focus:ring-0"
                      />
                      <span>
                        <strong className="text-white block">Add as New Items</strong>
                        <span className="text-[10px] text-slate-400">Create new items with quantity</span>
                      </span>
                    </label>

                    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer pt-1">
                      <input
                        type="radio"
                        name="unmatchedMode"
                        value="skip"
                        checked={unmatchedMode === 'skip'}
                        onChange={() => setUnmatchedMode('skip')}
                        className="text-amber-500 focus:ring-0"
                      />
                      <span>
                        <strong className="text-white block">Only Existing Products</strong>
                        <span className="text-[10px] text-slate-400">Skip barcodes not in catalog</span>
                      </span>
                    </label>
                  </div>
                </div>
              </div>

              {/* Live Import-to-Import Sales Sync Preview */}
              {salesComparisonPreview && salesComparisonPreview.matchedCount > 0 && (
                <div className="p-3.5 rounded-2xl bg-slate-950 border border-emerald-500/30 text-xs space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-emerald-300">
                      Import Sales Sync Preview (Prev Import + Received − New Qty)
                    </span>
                    <span className="font-mono tabular-nums font-bold text-emerald-400">
                      {salesComparisonPreview.skusWithSalesCount} SKUs Sold ·{' '}
                      {salesComparisonPreview.totalUnitsSold} Units · $
                      {salesComparisonPreview.totalRevenue.toFixed(2)}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Comparing {salesComparisonPreview.matchedCount} matched products against their previous imported counts plus any stock received since the last import.
                  </p>
                </div>
              )}

              {/* Unmatched Rows Helper Banner */}
              {unmatchedRows.length > 0 && !isCatalogEmpty && (
                <div className="p-4 rounded-2xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold text-white text-sm">
                        {unmatchedRows.length} row{unmatchedRows.length === 1 ? '' : 's'} could not be automatically matched
                      </p>
                      <p className="text-slate-300 mt-0.5">
                        Click <strong className="text-amber-300">Choose Product</strong> on any unmatched row below to link it to an existing product and save its barcode for future uploads.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    {previewTab !== 'unmatched' && (
                      <button
                        type="button"
                        onClick={() => setPreviewTab('unmatched')}
                        className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 border border-amber-500/40 font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer"
                      >
                        <Search className="w-3.5 h-3.5" />
                        <span>Show Unmatched ({unmatchedRows.length})</span>
                      </button>
                    )}
                    {noMatchesFound && (
                      <button
                        type="button"
                        onClick={() => setUnmatchedMode('add')}
                        className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 transition-all shadow-md cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Add All as New Items</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Match Summary Metrics */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="bg-slate-950 p-3 rounded-xl border border-slate-800">
                  <span className="text-[10px] uppercase font-bold text-slate-400 block">Total in File</span>
                  <span className="text-lg font-mono font-bold text-white tabular-nums">{rowAnalysis.length} rows</span>
                </div>

                <div className="bg-slate-950 p-3 rounded-xl border border-slate-800">
                  <span className="text-[10px] uppercase font-bold text-emerald-400 block">Matched Existing</span>
                  <span className="text-lg font-mono font-bold text-emerald-400 tabular-nums">
                    {matchedRows.length} items
                  </span>
                </div>

                <div className="bg-slate-950 p-3 rounded-xl border border-slate-800">
                  <span className="text-[10px] uppercase font-bold text-amber-400 block">Unmatched</span>
                  <span className="text-lg font-mono font-bold text-amber-400 tabular-nums">
                    {unmatchedRows.length} {unmatchedMode === 'skip' ? '(will skip)' : '(will add)'}
                  </span>
                </div>

                <div className="bg-slate-950 p-3 rounded-xl border border-slate-800">
                  <span className="text-[10px] uppercase font-bold text-blue-400 block">Target Field</span>
                  <span className="text-xs font-mono font-bold text-blue-400 uppercase mt-1 block">
                    {targetField === 'expected' ? 'Expected Qty' : 'Counted Qty'}
                  </span>
                </div>
              </div>

              {/* Preview Table with Filter Tabs */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                    Upload Preview
                  </h4>
                  <div className="flex bg-slate-950 p-1 rounded-xl border border-slate-800">
                    <button
                      type="button"
                      onClick={() => setPreviewTab('all')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                        previewTab === 'all'
                          ? 'bg-slate-800 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      All ({rowAnalysis.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewTab('matched')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                        previewTab === 'matched'
                          ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Matched ({matchedRows.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewTab('unmatched')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                        previewTab === 'unmatched'
                          ? 'bg-amber-950 text-amber-300 border border-amber-800'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Unmatched ({unmatchedRows.length})
                    </button>
                  </div>
                </div>

                <div className="border border-slate-800 rounded-xl overflow-x-auto bg-slate-950 max-h-72 overflow-y-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-900 text-slate-400 font-mono sticky top-0 z-10">
                      <tr>
                        <th className="py-2.5 px-3">Uploaded Code</th>
                        <th className="py-2.5 px-3">Product Match</th>
                        <th className="py-2.5 px-3 text-right">Current {targetField === 'expected' ? 'Expected' : 'Count'}</th>
                        <th className="py-2.5 px-3 text-right">Upload Qty</th>
                        <th className="py-2.5 px-3 text-right">New Final</th>
                        <th className="py-2.5 px-3 text-center">Status / Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {displayedRows.slice(0, 250).map((row) => (
                        <tr key={row.rowIdx} className="hover:bg-slate-900/60">
                          <td className="py-2.5 px-3 font-mono">
                            <span className="font-bold text-amber-400 block">
                              {row.uploadedBarcodeInput || row.rawBarcode}
                            </span>
                            {row.rawName && row.matchedItem && (
                              <span className="text-[10px] text-slate-500 font-sans block truncate max-w-[140px]" title={`File description: ${row.rawName}`}>
                                File: {toTitleCase(row.rawName)}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-white max-w-[240px]">
                            {row.matchedItem ? (
                              <div className="space-y-0.5">
                                <div className="font-semibold text-white truncate" title={row.matchedItem.name}>
                                  {toTitleCase(row.matchedItem.name)}
                                </div>
                                <div className="text-[10px] font-mono text-slate-400 flex items-center gap-1.5 flex-wrap">
                                  <span>SKU: {row.matchedItem.sku}</span>
                                  {row.isManualMatch &&
                                    row.uploadedBarcodeInput &&
                                    !row.uploadedBarcodeInput.startsWith('ITEM-') &&
                                    row.uploadedBarcodeInput.toLowerCase() !== row.matchedItem.sku.toLowerCase() && (
                                      <span className="text-sky-300 font-sans">
                                        &bull; +Alt Barcode
                                      </span>
                                    )}
                                </div>
                              </div>
                            ) : (
                              <div className="flex flex-col items-start gap-1">
                                {row.rawName ? (
                                  <span className="text-slate-300 truncate max-w-[200px]" title={row.rawName}>
                                    {toTitleCase(row.rawName)}
                                  </span>
                                ) : (
                                  <span className="text-slate-500 italic">Not found in catalog</span>
                                )}
                                {!isCatalogEmpty && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      soundFx.playKeyClick();
                                      setActivePickerRowIdx(row.rowIdx);
                                      setPickerSearchQuery('');
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500 hover:text-slate-950 text-amber-300 border border-amber-500/40 font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer transition-colors"
                                  >
                                    <Search className="w-3 h-3" />
                                    <span>Choose Product...</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-slate-400 text-right tabular-nums">
                            {row.matchedItem ? row.currentQty : '-'}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-white font-bold text-right tabular-nums">
                            {row.uploadedQty}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-right tabular-nums">
                            <span className="font-bold text-white mr-1.5">{row.newQty}</span>
                            {row.qtyDiff !== 0 && (
                              <span
                                className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                                  row.qtyDiff > 0
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : 'bg-rose-500/20 text-rose-300'
                                }`}
                              >
                                {row.qtyDiff > 0 ? `+${row.qtyDiff}` : row.qtyDiff}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-center">
                            {row.isMatched ? (
                              <div className="inline-flex items-center gap-1.5 flex-wrap justify-center">
                                <span
                                  title={row.matchReason}
                                  className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-lg font-semibold border ${
                                    row.isManualMatch
                                      ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                                      : 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                                  }`}
                                >
                                  <Check className="w-3 h-3" />{' '}
                                  {row.isManualMatch
                                    ? 'Manual Match'
                                    : row.matchReason?.includes('Description')
                                    ? 'By Description'
                                    : row.matchReason?.includes('Vendor')
                                    ? 'By Vendor SKU'
                                    : 'Matched'}
                                </span>
                                {row.isManualMatch && (
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        soundFx.playKeyClick();
                                        setActivePickerRowIdx(row.rowIdx);
                                        setPickerSearchQuery('');
                                      }}
                                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-amber-300 text-[10px] font-semibold cursor-pointer"
                                      title="Choose a different product"
                                    >
                                      Change
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        soundFx.playKeyClick();
                                        setManualMatches((prev) => {
                                          const next = { ...prev };
                                          delete next[row.rowIdx];
                                          return next;
                                        });
                                      }}
                                      className="p-0.5 rounded bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer"
                                      title="Clear manual match"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div className="inline-flex items-center gap-1.5 justify-center">
                                {!isCatalogEmpty ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      soundFx.playKeyClick();
                                      setActivePickerRowIdx(row.rowIdx);
                                      setPickerSearchQuery('');
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-400 border border-slate-700 font-semibold text-[10px] cursor-pointer transition-colors"
                                  >
                                    Match Product
                                  </button>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-lg bg-slate-800 text-slate-400 font-semibold">
                                    {unmatchedMode === 'skip' ? 'Skip' : 'New Item'}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                      {displayedRows.length === 0 && (
                        <tr>
                          <td colSpan={6} className="text-center py-6 text-slate-500 italic text-xs">
                            No rows match the selected filter.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
                {displayedRows.length > 250 && (
                  <p className="text-[11px] text-slate-500 text-right">
                    Showing first 250 of {displayedRows.length} rows
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Searchable Product Picker Modal for Unmatched Row */}
        {activePickerRow && (
          <div
            className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
            onClick={() => setActivePickerRowIdx(null)}
          >
            <div
              className="w-full max-w-xl bg-slate-900 border border-slate-700 rounded-3xl shadow-2xl flex flex-col max-h-[85vh] overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Picker Header */}
              <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3 bg-slate-950/80">
                <div>
                  <h4 className="text-sm sm:text-base font-bold text-white">
                    Choose Matching Catalog Product
                  </h4>
                  <p className="text-xs text-slate-400">
                    Select which product this uploaded quantity belongs to
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActivePickerRowIdx(null)}
                  className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Uploaded Row Context Banner */}
              <div className="px-5 py-3 bg-slate-950 border-b border-slate-800 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-slate-400">Uploaded Code:</span>
                    <span className="font-mono font-bold text-amber-400">
                      {activePickerRow.uploadedBarcodeInput || activePickerRow.rawVendorSku || 'None'}
                    </span>
                    {activePickerRow.rawName && (
                      <>
                        <span className="text-slate-600">&bull;</span>
                        <span className="text-slate-200 font-semibold">
                          {toTitleCase(activePickerRow.rawName)}
                        </span>
                      </>
                    )}
                  </div>
                  <span className="font-mono font-bold text-emerald-400 tabular-nums">
                    Upload Qty: {activePickerRow.uploadedQty}
                  </span>
                </div>
                {activePickerRow.uploadedBarcodeInput &&
                  !activePickerRow.uploadedBarcodeInput.startsWith('ITEM-') && (
                    <p className="text-[11px] text-sky-300">
                      Barcode <span className="font-mono font-bold">{activePickerRow.uploadedBarcodeInput}</span> will also be saved as an alternate barcode on the product you choose.
                    </p>
                  )}
              </div>

              {/* Search Input */}
              <div className="p-4 border-b border-slate-800 bg-slate-900">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    autoFocus
                    value={pickerSearchQuery}
                    onChange={(e) => setPickerSearchQuery(e.target.value)}
                    placeholder="Search catalog by Product Name, SKU, Vendor SKU, or Location..."
                    className="w-full pl-10 pr-9 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                  />
                  {pickerSearchQuery && (
                    <button
                      type="button"
                      onClick={() => setPickerSearchQuery('')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Product List */}
              <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5 bg-slate-950/60">
                {pickerProducts.length === 0 ? (
                  <div className="text-center py-8 space-y-2">
                    <p className="text-xs font-bold text-slate-300">
                      No matching catalog products found
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Try searching with a different keyword or SKU.
                    </p>
                  </div>
                ) : (
                  pickerProducts.map(({ item, score }) => {
                    const isCurrentlySelected =
                      manualMatches[activePickerRow.rowIdx] === item.id;
                    const itemCurrentQty =
                      targetField === 'counted' ? item.countedQty : item.expectedQty;

                    return (
                      <div
                        key={item.id}
                        onClick={() => {
                          soundFx.playKeyClick();
                          setManualMatches((prev) => ({
                            ...prev,
                            [activePickerRow.rowIdx]: item.id,
                          }));
                          setActivePickerRowIdx(null);
                        }}
                        className={`p-3.5 rounded-2xl border transition-all cursor-pointer flex items-center justify-between gap-3 ${
                          isCurrentlySelected
                            ? 'bg-amber-500/15 border-amber-400 ring-1 ring-amber-400/40'
                            : 'bg-slate-900 border-slate-700/80 hover:bg-slate-800 hover:border-amber-500/40'
                        }`}
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-xs font-bold text-amber-400">
                              SKU: {item.sku}
                            </span>
                            {item.vendorSku && (
                              <span className="font-mono text-[11px] text-slate-400">
                                &bull; Vendor SKU: {item.vendorSku}
                              </span>
                            )}
                            {score > 0 && !pickerSearchQuery && (
                              <span className="text-[10px] font-bold text-emerald-400">
                                &bull; Suggested Match
                              </span>
                            )}
                          </div>
                          <div className="text-xs sm:text-sm font-bold text-white truncate">
                            {toTitleCase(item.name)}
                          </div>
                          {(item.vendor || item.category || item.location) && (
                            <div className="flex items-center gap-1.5 text-[11px] text-slate-400 flex-wrap">
                              {item.vendor && <span className="text-amber-300/90">{item.vendor}</span>}
                              {item.vendor && (item.category || item.location) && <span>&bull;</span>}
                              {item.category && <span>{item.category}</span>}
                              {item.category && item.location && <span>&bull;</span>}
                              {item.location && <span>{item.location}</span>}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-col items-end gap-1.5 shrink-0">
                          <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                            Current: <strong className="text-white">{itemCurrentQty}</strong>
                          </span>
                          <span className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center gap-1 shadow-sm">
                            <Check className="w-3.5 h-3.5" />
                            <span>Select</span>
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}

        {/* Modal Footer */}
        <div className="px-6 py-4 border-t border-slate-800 bg-slate-900/90 flex items-center justify-between">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
          >
            Cancel
          </button>

          {parsedData && (
            <button
              type="button"
              onClick={handleConfirmApply}
              disabled={rowAnalysis.length === 0}
              className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-amber-400 hover:from-amber-400 hover:to-amber-300 disabled:opacity-50 text-slate-950 font-bold text-xs shadow-lg shadow-amber-500/20 flex items-center gap-2 transition-all cursor-pointer"
            >
              <Check className="w-4 h-4" />
              {applyButtonText}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
