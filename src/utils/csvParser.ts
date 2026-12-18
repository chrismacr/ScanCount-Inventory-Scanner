import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { InventoryItem } from '../types/inventory';
import {
  getEffectiveCompanyName,
  getEffectiveBrandPrefix,
  getCompanyAddress,
  getCounterName,
  buildExportedCountsFileName,
} from './branding';
import { parseDbfBufferAsync } from './dbfParser';
import {
  getItemCountedLocationEntries,
  formatItemCountedLocationsSummary,
  buildCountedLocationRollups,
} from './locations';

export type ExportScope = 'full_audit' | 'discrepancies' | 'counted_only' | 'simple_barcode_count';

export interface ParsedCsvData {
  headers: string[];
  rows: string[][];
  rawText: string;
  sheetNames?: string[];
  activeSheet?: string;
  fileType?: 'xls' | 'xlsx' | 'csv' | 'txt' | 'dbf' | 'other';
  workbook?: XLSX.WorkBook;
}

export interface CsvColumnMapping {
  skuCol: number; // Barcode / SKU
  caseBarcodeCol?: number; // Outer Case / Master Carton Barcode (-1 if none)
  alternateBarcodesCol: number; // Optional Alternate / Additional Barcodes (-1 if none)
  vendorCol: number; // Vendor / Supplier Name (-1 if none)
  vendorSkuCol: number; // Vendor SKU / Supplier Code (-1 if none)
  nameCol: number; // Item Name
  sizeCol?: number; // Product Size (-1 if none)
  expectedCol: number; // Expected quantity (-1 if none)
  minStockCol?: number; // Minimum Stock / Reorder Point (-1 if none)
  categoryCol: number; // Category / Dept (-1 if none)
  locationCol: number; // Bin / Shelf / Aisle (-1 if none)
  costCol: number; // Unit Cost (-1 if none)
  sellingPriceCol: number; // Selling / Retail Price (-1 if none)
  unitCol: number; // Unit of measure (-1 if none)
  unitsPerCaseCol?: number; // Units / Items per Case (-1 if none)
}

/**
 * Robust RFC 4180 compliant CSV parser that handles commas inside quotes, line breaks, etc.
 */
export function parseCsv(text: string): ParsedCsvData {
  const cleanText = text.trim();
  if (!cleanText) {
    return { headers: [], rows: [], rawText: text };
  }

  // Detect delimiter: comma, semicolon, tab
  const firstLine = cleanText.split(/\r\n|\n|\r/)[0];
  let delimiter = ',';
  if ((firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length) {
    delimiter = ';';
  } else if ((firstLine.match(/\t/g) || []).length > (firstLine.match(/,/g) || []).length) {
    delimiter = '\t';
  }

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let insideQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const char = cleanText[i];
    const nextChar = cleanText[i + 1];

    if (char === '"') {
      if (insideQuotes && nextChar === '"') {
        currentField += '"';
        i++; // skip escaped quote
      } else {
        insideQuotes = !insideQuotes;
      }
    } else if (char === delimiter && !insideQuotes) {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if ((char === '\r' || char === '\n') && !insideQuotes) {
      if (char === '\r' && nextChar === '\n') {
        i++; // skip \n of \r\n
      }
      currentRow.push(currentField.trim());
      currentField = '';
      if (currentRow.some((f) => f.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
    } else {
      currentField += char;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((f) => f.length > 0)) {
      rows.push(currentRow);
    }
  }

  if (rows.length === 0) {
    return { headers: [], rows: [], rawText: text };
  }

  const headers = rows[0].map((h) => h.replace(/^["']|["']$/g, '').trim());
  const dataRows = rows.slice(1);

  return {
    headers,
    rows: dataRows,
    rawText: text,
  };
}

/**
 * Automatically inspects headers and guesses the best column mapping
 */
export function guessColumnMapping(headers: string[]): CsvColumnMapping {
  const norm = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));

  const findCol = (patterns: string[], excludeIndices: number[] = []): number => {
    // Pass 1: exact match on normalized header
    for (const pat of patterns) {
      const idx = norm.findIndex(
        (h, i) => !excludeIndices.includes(i) && h === pat
      );
      if (idx !== -1) return idx;
    }
    // Pass 2: substring match on normalized header
    for (const pat of patterns) {
      const idx = norm.findIndex(
        (h, i) => !excludeIndices.includes(i) && h.includes(pat)
      );
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const caseBarcodeCol = findCol([
    'casebarcode',
    'caseupc',
    'casegtin',
    'cartonbarcode',
    'boxbarcode',
    'mastercasebarcode',
    'mastercase',
    'casecode',
  ]);

  const alternateBarcodesCol = findCol(
    [
      'alternatebarcodes',
      'alternatebarcode',
      'altbarcodes',
      'altbarcode',
      'additionalbarcodes',
      'additionalbarcode',
      'extrabarcodes',
      'extrabarcode',
      'otherbarcodes',
      'secondarybarcode',
      'secondarysku',
      'altsku',
      'alu',
      'upc2',
    ],
    caseBarcodeCol !== -1 ? [caseBarcodeCol] : []
  );

  const vendorSkuCol = findCol(
    [
      'vendorsku',
      'vendorcode',
      'vendorpart',
      'vendpart',
      'vendcode',
      'vendoritem',
      'suppliersku',
      'suppliercode',
      'mfgsku',
      'mpn',
      'mfgpart',
      'partnumber',
      'partno',
      'vendorid',
    ],
    [alternateBarcodesCol, caseBarcodeCol].filter((idx) => idx !== -1)
  );

  const vendorCol = findCol(
    ['vendor', 'vendorname', 'vendname', 'supplier', 'suppliername', 'manufacturer', 'distributor', 'brand'],
    [vendorSkuCol, alternateBarcodesCol, caseBarcodeCol].filter((idx) => idx !== -1)
  );

  const skuCol = findCol(
    [
      'sku',
      'style',
      'prodnum',
      'prodno',
      'productno',
      'itemnum',
      'itemno',
      'partnum',
      'partno',
      'number',
      'barcode',
      'upc',
      'ean',
      'itemcode',
      'prodcode',
      'plu',
      'alu',
      'code',
      'gtin',
      'id',
    ],
    [vendorSkuCol, vendorCol, alternateBarcodesCol, caseBarcodeCol].filter((idx) => idx !== -1)
  );
  const nameCol = findCol([
    'name',
    'itemname',
    'productname',
    'description',
    'descript',
    'descr',
    'desc1',
    'desc2',
    'desc',
    'proddesc',
    'itemdesc',
    'title',
    'item',
    'product',
  ]);
  const minStockCol = findCol([
    'minstock',
    'minimumstock',
    'minqty',
    'minimumqty',
    'reorderpoint',
    'reorderlevel',
    'reorderpt',
    'reordpt',
    'parlevel',
    'parstock',
    'minimum',
    'reorder',
  ]);
  const sizeCol = findCol(['size', 'productsize', 'itemsize', 'dimensions', 'volume', 'weight']);
  const unitsPerCaseCol = findCol(
    ['unitspercase', 'itemspercase', 'casepack', 'qtypercase', 'caseqty', 'unitsincase'],
    [sizeCol, minStockCol].filter((idx) => idx !== -1)
  );
  const onOrderCol = findCol(
    ['onorder', 'onord', 'qtyonord', 'qtyonorder', 'openpo'],
    [minStockCol, unitsPerCaseCol].filter((idx) => idx !== -1)
  );
  const expectedCol = findCol(
    [
      'expected',
      'expectedqty',
      'onhand',
      'qtyonhnd',
      'qtyonhand',
      'qoh',
      'instock',
      'avail',
      'qtyavail',
      'qty',
      'quan',
      'quantity',
      'stock',
      'totalqty',
      'totqty',
      'curqty',
      'bal',
      'balance',
      'count',
      'systemcount',
    ],
    [minStockCol, unitsPerCaseCol, onOrderCol, skuCol, vendorSkuCol, caseBarcodeCol, alternateBarcodesCol].filter(
      (idx) => idx !== -1
    )
  );
  const categoryCol = findCol(['category', 'dept', 'department', 'group', 'class', 'type']);
  const locationCol = findCol(['location', 'loc', 'bin', 'shelf', 'aisle', 'rack', 'bay', 'zone']);
  const costCol = findCol(['cost', 'unitcost', 'avgcost', 'lastcost', 'wholesale', 'buyprice', 'rate', 'value']);
  const sellingPriceCol = findCol(
    ['sellingprice', 'retailprice', 'saleprice', 'sellprice', 'retail', 'price1', 'msrp', 'price', 'unitprice'],
    costCol !== -1 ? [costCol] : []
  );
  const unitCol = findCol(
    ['unit', 'uom', 'pack'],
    [sizeCol, unitsPerCaseCol].filter((idx) => idx !== -1)
  );

  return {
    skuCol: skuCol !== -1 ? skuCol : 0,
    caseBarcodeCol: caseBarcodeCol,
    alternateBarcodesCol: alternateBarcodesCol,
    vendorCol: vendorCol,
    vendorSkuCol: vendorSkuCol,
    nameCol: nameCol !== -1 ? nameCol : (skuCol === 0 && headers.length > 1 ? 1 : 0),
    sizeCol: sizeCol,
    expectedCol: expectedCol,
    minStockCol: minStockCol,
    categoryCol: categoryCol,
    locationCol: locationCol,
    costCol: costCol,
    sellingPriceCol: sellingPriceCol,
    unitCol: unitCol,
    unitsPerCaseCol: unitsPerCaseCol,
  };
}

/**
 * Returns true if a SKU is an auto-generated placeholder containing "item-" (case-insensitive).
 */
export function isPlaceholderItemSku(sku?: string | null): boolean {
  if (!sku) return false;
  const trimmed = sku.trim();
  if (/item-/i.test(trimmed)) return true;
  if (/^(grand total|location total|all categories total|subtotal)/i.test(trimmed)) return true;
  return false;
}

/**
 * Transforms parsed rows into structured InventoryItems using mapping
 */
export function buildItemsFromCsv(
  parsed: ParsedCsvData,
  mapping: CsvColumnMapping
): InventoryItem[] {
  const items: InventoryItem[] = [];

  const normHeaders = parsed.headers.map((h) =>
    (h || '').toLowerCase().replace(/[^a-z0-9]/g, '')
  );
  const countedColIdx = normHeaders.findIndex(
    (h, idx) =>
      idx !== mapping.expectedCol &&
      ['countedqty', 'counted', 'physicalcount', 'actualqty'].includes(h)
  );
  const resolvedMinStockCol =
    mapping.minStockCol !== undefined
      ? mapping.minStockCol
      : normHeaders.findIndex(
          (h, idx) =>
            idx !== mapping.expectedCol &&
            [
              'minstock',
              'minimumstock',
              'minqty',
              'minimumqty',
              'reorderpoint',
              'reorderlevel',
              'reorderpt',
              'reordpt',
              'parlevel',
              'minimum',
              'reorder',
            ].includes(h)
        );
  const lastScannedColIdx = normHeaders.findIndex((h) =>
    ['lastscanned', 'lastscannedat', 'scannedat'].includes(h)
  );
  const notesColIdx = normHeaders.findIndex((h) => ['notes', 'note', 'comment'].includes(h));

  const resolvedCaseBarcodeCol =
    mapping.caseBarcodeCol !== undefined
      ? mapping.caseBarcodeCol
      : normHeaders.findIndex(
          (h, idx) =>
            idx !== mapping.skuCol &&
            [
              'casebarcode',
              'caseupc',
              'casegtin',
              'cartonbarcode',
              'boxbarcode',
              'mastercasebarcode',
              'mastercase',
              'casecode',
            ].includes(h)
        );
  const resolvedUnitsPerCaseCol =
    mapping.unitsPerCaseCol !== undefined
      ? mapping.unitsPerCaseCol
      : normHeaders.findIndex(
          (h, idx) =>
            idx !== mapping.expectedCol &&
            ['unitspercase', 'itemspercase', 'casepack', 'qtypercase', 'caseqty', 'unitsincase'].includes(h)
        );

  const fallbackCodeCols = normHeaders
    .map((h, idx) => ({ h, idx }))
    .filter(({ h }) =>
      [
        'sku',
        'style',
        'prodnum',
        'prodno',
        'itemnum',
        'itemno',
        'partnum',
        'partno',
        'number',
        'upc',
        'barcode',
        'alu',
        'plu',
        'code',
      ].some((pat) => h === pat || h.includes(pat))
    )
    .map(({ idx }) => idx);

  for (let i = 0; i < parsed.rows.length; i++) {
    const row = parsed.rows[i];
    const rawSku = (mapping.skuCol >= 0 && row[mapping.skuCol]) ? row[mapping.skuCol] : '';
    const rawCaseBarcode =
      resolvedCaseBarcodeCol >= 0 && row[resolvedCaseBarcodeCol]
        ? cleanBarcodeValue(row[resolvedCaseBarcodeCol])
        : '';
    const rawAltBarcodes =
      mapping.alternateBarcodesCol >= 0 && row[mapping.alternateBarcodesCol]
        ? row[mapping.alternateBarcodesCol]
        : '';
    const rawVendor = (mapping.vendorCol >= 0 && row[mapping.vendorCol]) ? row[mapping.vendorCol] : '';
    const rawVendorSku = (mapping.vendorSkuCol >= 0 && row[mapping.vendorSkuCol]) ? row[mapping.vendorSkuCol] : '';
    const rawName = (mapping.nameCol >= 0 && row[mapping.nameCol]) ? row[mapping.nameCol] : '';

    let fallbackCode = '';
    if (!rawSku.trim()) {
      for (const cIdx of fallbackCodeCols) {
        if (row[cIdx] && String(row[cIdx]).trim()) {
          fallbackCode = String(row[cIdx]).trim();
          break;
        }
      }
    }

    if (!rawSku && !rawName && !rawVendorSku && !rawAltBarcodes && !fallbackCode) continue; // skip blank rows

    const sku = (
      rawSku ||
      fallbackCode ||
      rawAltBarcodes.split(/[,;|\r\n]+/)[0] ||
      rawVendorSku ||
      ''
    ).trim();
    // Skip rows with no barcode/SKU or with placeholder "item-" SKUs
    if (!sku || isPlaceholderItemSku(sku)) continue;

    const caseBarcode =
      rawCaseBarcode && rawCaseBarcode.toLowerCase() !== sku.toLowerCase()
        ? rawCaseBarcode
        : undefined;

    const expectedRaw = (mapping.expectedCol >= 0 && row[mapping.expectedCol]) ? row[mapping.expectedCol] : '0';
    const expectedQty = parseUploadedQuantity(expectedRaw);

    let minStock: number | undefined = undefined;
    if (resolvedMinStockCol >= 0 && row[resolvedMinStockCol]) {
      const parsedMin = parseUploadedQuantity(row[resolvedMinStockCol]);
      if (!isNaN(parsedMin) && parsedMin >= 0) {
        minStock = Math.round(parsedMin);
      }
    }

    let unitsPerCase: number | undefined = undefined;
    if (resolvedUnitsPerCaseCol >= 0 && row[resolvedUnitsPerCaseCol]) {
      const parsedUpc = parseUploadedQuantity(row[resolvedUnitsPerCaseCol]);
      if (!isNaN(parsedUpc) && parsedUpc > 0) {
        unitsPerCase = Math.round(parsedUpc);
      }
    }

    let countedQty = 0;
    if (countedColIdx >= 0 && row[countedColIdx]) {
      countedQty = parseUploadedQuantity(row[countedColIdx]);
    }

    let lastScannedAt: string | undefined = undefined;
    if (lastScannedColIdx >= 0 && row[lastScannedColIdx]?.trim()) {
      const rawTs = row[lastScannedColIdx].trim();
      const parsedDate = new Date(rawTs);
      lastScannedAt = !isNaN(parsedDate.getTime()) ? parsedDate.toISOString() : rawTs;
    }

    const notes =
      notesColIdx >= 0 && row[notesColIdx]?.trim() ? row[notesColIdx].trim() : '';

    const costRaw = (mapping.costCol >= 0 && row[mapping.costCol]) ? row[mapping.costCol] : '';
    const parsedCost = parseFloat(costRaw.replace(/[^0-9.-]/g, ''));
    const cost = isNaN(parsedCost) ? undefined : parsedCost;

    const sellingPriceRaw =
      mapping.sellingPriceCol !== undefined &&
      mapping.sellingPriceCol >= 0 &&
      row[mapping.sellingPriceCol]
        ? row[mapping.sellingPriceCol]
        : '';
    const parsedSellingPrice = parseFloat(sellingPriceRaw.replace(/[^0-9.-]/g, ''));
    const sellingPrice = isNaN(parsedSellingPrice) ? undefined : parsedSellingPrice;

    const category = (mapping.categoryCol >= 0 && row[mapping.categoryCol]) ? row[mapping.categoryCol] : undefined;
    const location = (mapping.locationCol >= 0 && row[mapping.locationCol]) ? row[mapping.locationCol] : undefined;
    const size =
      mapping.sizeCol !== undefined && mapping.sizeCol >= 0 && row[mapping.sizeCol]
        ? row[mapping.sizeCol].trim() || undefined
        : undefined;
    const unit = (mapping.unitCol >= 0 && row[mapping.unitCol]) ? row[mapping.unitCol] : undefined;
    const vendor = rawVendor.trim() || undefined;
    const vendorSku = rawVendorSku.trim() || undefined;

    const name = (rawName || `Item ${sku}`).trim();

    const parsedAltBarcodes = rawAltBarcodes
      ? Array.from(
          new Set(
            rawAltBarcodes
              .split(/[,;|\r\n]+/)
              .map((code) => cleanBarcodeValue(code))
              .filter(
                (code) =>
                  code.length > 0 &&
                  code.toLowerCase() !== sku.toLowerCase() &&
                  (!caseBarcode || code.toLowerCase() !== caseBarcode.toLowerCase())
              )
          )
        )
      : [];

    items.push({
      id: `item_${Date.now()}_${i}_${Math.random().toString(36).substr(2, 5)}`,
      sku,
      caseBarcode,
      alternateBarcodes: parsedAltBarcodes.length > 0 ? parsedAltBarcodes : undefined,
      vendor,
      vendorSku,
      name,
      size,
      category,
      location,
      expectedQty,
      minStock,
      countedQty,
      cost,
      sellingPrice,
      unit,
      unitsPerCase,
      notes,
      lastScannedAt,
    });
  }

  return items;
}

/**
 * Generates CSV string for export in various formats
 */
export function exportToCsvString(
  items: InventoryItem[],
  format: ExportScope = 'full_audit',
  counterName?: string,
  isPosted?: boolean
): string {
  const effectiveCounter = (counterName !== undefined ? counterName : getCounterName()) || '';
  const postingStatusLabel = isPosted ? 'Posted' : 'Not Posted';
  const escapeCsv = (val: string | number | undefined | null) => {
    if (val === undefined || val === null) return '""';
    const str = String(val);
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return `"${str}"`;
  };

  if (format === 'simple_barcode_count') {
    const headers = [
      'Barcode / SKU',
      'Alternate Barcodes',
      'Vendor SKU',
      'Counted Location(s)',
      'Counted Quantity',
      'Posting Status',
      'Discrepancy Note',
      'Counter Name',
    ];
    const lines = [headers.join(',')];
    items.forEach((item) => {
      const variance = item.countedQty - item.expectedQty;
      const discrepancyNote =
        variance !== 0
          ? `${postingStatusLabel} — Discrepancy: Counted ${item.countedQty} vs Expected ${item.expectedQty} (${variance > 0 ? `+${variance} Over` : `${variance} Under`})`
          : `${postingStatusLabel} — No Discrepancy`;
      lines.push(
        [
          escapeCsv(item.sku),
          escapeCsv(item.alternateBarcodes?.join(', ') || ''),
          escapeCsv(item.vendorSku || ''),
          escapeCsv(formatItemCountedLocationsSummary(item)),
          item.countedQty,
          escapeCsv(postingStatusLabel),
          escapeCsv(discrepancyNote),
          escapeCsv(effectiveCounter),
        ].join(',')
      );
    });

    const locSummary = buildCountedLocationRollups(items);
    locSummary.rollups.forEach((loc) => {
      lines.push(
        [
          escapeCsv(`LOCATION TOTAL: ${loc.location}`),
          escapeCsv(''),
          escapeCsv(''),
          escapeCsv(loc.location),
          loc.countedUnits,
          escapeCsv(postingStatusLabel),
          escapeCsv(`Location Total (${loc.skuCount} SKUs)`),
          escapeCsv(effectiveCounter),
        ].join(',')
      );
    });
    lines.push(
      [
        escapeCsv('GRAND TOTAL'),
        escapeCsv(''),
        escapeCsv(''),
        escapeCsv('All Locations Grand Total'),
        locSummary.grandTotal.countedUnits,
        escapeCsv(postingStatusLabel),
        escapeCsv(`Grand Total (${locSummary.grandTotal.skuCount} SKUs)`),
        escapeCsv(effectiveCounter),
      ].join(',')
    );

    return lines.join('\r\n');
  }

  const filteredItems =
    format === 'discrepancies'
      ? items.filter((item) => item.countedQty !== item.expectedQty)
      : format === 'counted_only'
      ? items.filter((item) => item.countedQty > 0 || (item.countedQty === 0 && !!item.lastScannedAt))
      : items;

  const headers = [
    'Barcode / SKU',
    'Case Barcode',
    'Units / Case',
    'Alternate Barcodes',
    'Vendor SKU',
    'Item Name',
    'Category',
    'Counted Location(s)',
    'Expected Qty',
    'Min Stock',
    'Counted Qty',
    'Variance',
    'Unit Cost',
    'Selling Price',
    'Variance Value ($)',
    'Status',
    'Posting Status',
    'Discrepancy Note',
    'Counter Name',
    'Last Scanned',
    'Notes',
  ];

  const lines = [headers.join(',')];

  for (const item of filteredItems) {
    const variance = item.countedQty - item.expectedQty;
    const cost = item.cost || 0;
    const sellingPrice = item.sellingPrice;
    const varianceVal = (variance * cost).toFixed(2);
    const hasCounted = item.countedQty > 0 || (item.countedQty === 0 && Boolean(item.lastScannedAt));

    let status = 'Uncounted';
    if (hasCounted) {
      if (variance === 0) status = 'Matched';
      else if (variance > 0) status = `Over (+${variance})`;
      else status = `Under (${variance})`;
    }

    let discrepancyNote = '';
    if (variance !== 0) {
      discrepancyNote = isPosted
        ? `Posted Discrepancy: Stock adjusted from ${item.expectedQty} to ${item.countedQty} (${variance > 0 ? `+${variance} Over` : `${variance} Under`})`
        : `Not Posted — Discrepancy: Counted ${item.countedQty} vs Expected ${item.expectedQty} (${variance > 0 ? `+${variance} Over` : `${variance} Under`})`;
    } else if (hasCounted) {
      discrepancyNote = `${postingStatusLabel} — Matched Expected`;
    } else {
      discrepancyNote = `${postingStatusLabel} — Uncounted`;
    }

    const row = [
      escapeCsv(item.sku),
      escapeCsv(item.caseBarcode || ''),
      item.unitsPerCase !== undefined && item.unitsPerCase > 0 ? item.unitsPerCase : '',
      escapeCsv(item.alternateBarcodes?.join(', ') || ''),
      escapeCsv(item.vendorSku || ''),
      escapeCsv(item.name),
      escapeCsv(item.category || ''),
      escapeCsv(formatItemCountedLocationsSummary(item)),
      item.expectedQty,
      item.minStock !== undefined ? item.minStock : '',
      item.countedQty,
      variance > 0 ? `+${variance}` : variance,
      cost > 0 ? cost.toFixed(2) : '',
      sellingPrice !== undefined ? sellingPrice.toFixed(2) : '',
      cost > 0 ? varianceVal : '',
      escapeCsv(status),
      escapeCsv(postingStatusLabel),
      escapeCsv(discrepancyNote),
      escapeCsv(effectiveCounter),
      escapeCsv(item.lastScannedAt ? new Date(item.lastScannedAt).toLocaleString() : ''),
      escapeCsv(item.notes || ''),
    ];

    lines.push(row.join(','));
  }

  const locSummary = buildCountedLocationRollups(filteredItems);
  locSummary.rollups.forEach((loc) => {
    lines.push(
      [
        escapeCsv(`LOCATION TOTAL: ${loc.location}`),
        escapeCsv(''),
        '',
        escapeCsv(''),
        escapeCsv(''),
        escapeCsv(`${loc.skuCount} SKUs`),
        escapeCsv(''),
        escapeCsv(loc.location),
        loc.expectedUnits,
        '',
        loc.countedUnits,
        loc.unitVariance > 0 ? `+${loc.unitVariance}` : loc.unitVariance,
        '',
        '',
        loc.varianceVal.toFixed(2),
        escapeCsv('Location Total'),
        escapeCsv(postingStatusLabel),
        escapeCsv(''),
        escapeCsv(effectiveCounter),
        escapeCsv(''),
        escapeCsv(''),
      ].join(',')
    );
  });

  lines.push(
    [
      escapeCsv('GRAND TOTAL'),
      escapeCsv(''),
      '',
      escapeCsv(''),
      escapeCsv(''),
      escapeCsv(`${locSummary.grandTotal.skuCount} SKUs`),
      escapeCsv(''),
      escapeCsv('All Locations Grand Total'),
      locSummary.grandTotal.expectedUnits,
      '',
      locSummary.grandTotal.countedUnits,
      locSummary.grandTotal.unitVariance > 0
        ? `+${locSummary.grandTotal.unitVariance}`
        : locSummary.grandTotal.unitVariance,
      '',
      '',
      locSummary.grandTotal.varianceVal.toFixed(2),
      escapeCsv('Grand Total'),
      escapeCsv(postingStatusLabel),
      escapeCsv(''),
      escapeCsv(effectiveCounter),
      escapeCsv(''),
      escapeCsv(''),
    ].join(',')
  );

  return lines.join('\r\n');
}

/**
 * Detects whether the app is running inside the installed Android APK (Capacitor native runtime or Android WebView bridge).
 */
export function isNativeAndroidApk(): boolean {
  try {
    if (typeof window !== 'undefined' && (window as any).AndroidExporter) {
      return true;
    }
    if (Capacitor.isNativePlatform()) {
      return true;
    }
    if (typeof navigator !== 'undefined') {
      const ua = navigator.userAgent || '';
      const isAndroid = /Android/i.test(ua);
      const isCapacitorLocalhost =
        typeof window !== 'undefined' &&
        window.location.hostname === 'localhost' &&
        (window.location.protocol === 'https:' || window.location.protocol === 'capacitor:');
      if (isAndroid && isCapacitorLocalhost) {
        return true;
      }
    }
  } catch {
    // ignore
  }
  return false;
}

/**
 * Converts a Blob into a raw Base64 payload string (without data:...;base64, prefix)
 */
function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      resolve(base64);
    };
    reader.onerror = (err) => reject(err);
    reader.readAsDataURL(blob);
  });
}

/**
 * Infers a clean MIME type from a filename and optional Blob type
 */
function getExportMimeType(filename: string, fallbackType?: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx')) {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  if (lower.endsWith('.xls')) {
    return 'application/vnd.ms-excel';
  }
  if (lower.endsWith('.pdf')) {
    return 'application/pdf';
  }
  if (lower.endsWith('.csv')) {
    return 'text/csv';
  }
  if (lower.endsWith('.json')) {
    return 'application/json';
  }
  if (lower.endsWith('.bat') || lower.endsWith('.txt')) {
    return 'text/plain';
  }
  if (lower.endsWith('.dbf')) {
    return 'application/octet-stream';
  }
  return (fallbackType && fallbackType.split(';')[0]) || 'application/octet-stream';
}

/**
 * Writes a Blob to the native Android cache/downloads directory and opens the native Android Share / Save sheet
 * (supports saving directly to Google Drive app, Files/Downloads, Excel, Gmail, Print, etc.).
 */
export async function saveAndShareOnNativeDevice(
  blob: Blob,
  filename: string,
  title?: string
): Promise<boolean> {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  const mimeType = getExportMimeType(safeName, blob.type);
  const effectiveFileTitle = safeName;

  try {
    const base64Data = await blobToBase64(blob);

    // 1. Try native Java/Kotlin @JavascriptInterface bridge if registered on MainActivity
    if (
      typeof window !== 'undefined' &&
      (window as any).AndroidExporter &&
      typeof (window as any).AndroidExporter.saveAndShareBase64File === 'function'
    ) {
      // Pass safeName as the 4th argument so MainActivity sets EXTRA_SUBJECT to the exact file name
      const handled = (window as any).AndroidExporter.saveAndShareBase64File(
        base64Data,
        safeName,
        mimeType,
        effectiveFileTitle
      );
      // Note: Kotlin @JavascriptInterface methods returning Unit return undefined in JS; treat non-false as handled
      if (handled !== false) {
        return true;
      }
    }

    // 2. Try Capacitor Filesystem + Capacitor Share plugin
    if (Capacitor.isNativePlatform()) {
      // Also try writing to Documents/Downloads if possible, plus Cache for Share sheet
      try {
        await Filesystem.writeFile({
          path: safeName,
          data: base64Data,
          directory: Directory.Documents,
        });
      } catch {
        // Ignore if Documents permission not granted; Cache always works
      }

      const writeResult = await Filesystem.writeFile({
        path: safeName,
        data: base64Data,
        directory: Directory.Cache,
      });

      if (writeResult && writeResult.uri) {
        await Share.share({
          title: effectiveFileTitle,
          files: [writeResult.uri],
          dialogTitle: title ? `${title} (${safeName})` : `Save or Share ${safeName}`,
        });
        return true;
      }
    }
  } catch (err: any) {
    if (
      err?.message?.toLowerCase()?.includes('cancel') ||
      err?.name === 'AbortError'
    ) {
      return true; // User dismissed the share sheet intentionally
    }
    console.warn('Capacitor native file export fallback:', err);
  }

  // 3. Fallback to Web Share API with File object if available
  // Note: Chrome on Android blocks 'application/json' and '.bat' in navigator.canShare({ files }),
  // so we automatically fall back to 'text/plain' or '.bat.txt' when needed.
  try {
    const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
    if (nav && typeof nav.share === 'function') {
      let file = new File([blob], safeName, {
        type: mimeType,
        lastModified: Date.now(),
      });
      let canShareFile =
        typeof nav.canShare !== 'function' || nav.canShare({ files: [file] });

      if (!canShareFile && safeName.toLowerCase().endsWith('.json')) {
        const textFallbackFile = new File([blob], safeName, {
          type: 'text/plain',
          lastModified: Date.now(),
        });
        if (typeof nav.canShare !== 'function' || nav.canShare({ files: [textFallbackFile] })) {
          file = textFallbackFile;
          canShareFile = true;
        }
      }

      if (!canShareFile && safeName.toLowerCase().endsWith('.bat')) {
        const txtFallbackFile = new File([blob], `${safeName}.txt`, {
          type: 'text/plain',
          lastModified: Date.now(),
        });
        if (typeof nav.canShare !== 'function' || nav.canShare({ files: [txtFallbackFile] })) {
          file = txtFallbackFile;
          canShareFile = true;
        }
      }

      if (canShareFile) {
        await nav.share({
          title: effectiveFileTitle,
          files: [file],
        });
        return true;
      }

      if (safeName.toLowerCase().endsWith('.bat') || safeName.toLowerCase().endsWith('.txt')) {
        const textContent = await blob.text();
        await nav.share({
          title: effectiveFileTitle,
          text: textContent,
        });
        return true;
      }
    }
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return true;
    }
  }

  return false;
}

/**
 * Reliable cross-browser & mobile APK download helper.
 * On the installed Android APK, blob: URLs are ignored by Android System WebView,
 * so we write the file to native cache and open the Android Save / Share sheet.
 */
export function triggerBrowserDownload(blob: Blob, filename: string) {
  if (isNativeAndroidApk()) {
    void saveAndShareOnNativeDevice(blob, filename, filename);
    return;
  }

  const nav = window.navigator as any;
  if (nav && typeof nav.msSaveOrOpenBlob === 'function') {
    nav.msSaveOrOpenBlob(blob, filename);
    return;
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();

  setTimeout(() => {
    if (document.body.contains(link)) {
      document.body.removeChild(link);
    }
    URL.revokeObjectURL(url);
  }, 60000);
}

/**
 * Reliable JSON backup file download helper for both Desktop and Android (Chrome, PWA, and Native APK).
 * Keeps the Blob URL alive for 60s so Android DownloadManager never sees a revoked URL,
 * and uses native file save/share when running inside the Android APK or WebView.
 */
export async function downloadJsonBackupFile(
  jsonString: string,
  filename: string
): Promise<'downloaded' | 'shared'> {
  const safeName = filename.endsWith('.json') ? filename : `${filename}.json`;
  const blob = new Blob([jsonString], { type: 'application/json;charset=utf-8' });

  if (isNativeAndroidApk()) {
    await saveAndShareOnNativeDevice(
      blob,
      safeName,
      safeName
    );
    return 'shared';
  }

  // Detect Android WebView (; wv) where <a download="blob:..."> is unsupported by system WebView
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isAndroidWebView = /Android/i.test(ua) && /; wv\b|Version\/\d+\.\d+/i.test(ua);
  if (isAndroidWebView) {
    const sharedOk = await saveAndShareOnNativeDevice(
      blob,
      safeName,
      safeName
    );
    if (sharedOk) return 'shared';
  }

  triggerBrowserDownload(blob, safeName);
  return 'downloaded';
}

/**
 * Reliable Windows .bat POS auto-sync script download/share helper for Desktop browsers,
 * mobile Chrome, Android WebView, and Native Android APK.
 * Keeps the Blob URL alive for 60s instead of revoking synchronously before download starts.
 */
export async function downloadWindowsBatScriptFile(
  batContent: string,
  filename: string = 'Monitor_PRODUCT_DBF_To_Google_Drive.ps1'
): Promise<'downloaded' | 'shared'> {
  const safeName = /\.(ps1|bat|cmd|vbs)$/i.test(filename) ? filename : `${filename}.ps1`;
  const blob = new Blob([batContent], { type: 'text/plain;charset=utf-8' });

  if (isNativeAndroidApk()) {
    await saveAndShareOnNativeDevice(
      blob,
      safeName,
      safeName
    );
    return 'shared';
  }

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isAndroidWebView = /Android/i.test(ua) && /; wv\b|Version\/\d+\.\d+/i.test(ua);
  if (isAndroidWebView) {
    const sharedOk = await saveAndShareOnNativeDevice(
      blob,
      safeName,
      safeName
    );
    if (sharedOk) return 'shared';
  }

  triggerBrowserDownload(blob, safeName);
  return 'downloaded';
}

/**
 * Checks whether the current device/browser supports sharing files via the native OS Share Sheet
 * (e.g., Android APK / Chrome, iOS Safari -> Share directly to Google Drive app, Files, Gmail, Excel).
 */
export function canShareExportFiles(): boolean {
  if (isNativeAndroidApk()) {
    return true;
  }
  try {
    const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
    if (!nav || typeof nav.share !== 'function') return false;
    if (typeof nav.canShare === 'function') {
      const testFile = new File(['test'], 'test.csv', { type: 'text/csv' });
      return nav.canShare({ files: [testFile] });
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Opens the native OS Share Sheet with the exported inventory file so users on mobile/APK
 * can save directly to the Google Drive app, Files app, Email, or Excel without OAuth popups.
 */
export async function shareInventoryFile(
  blob: Blob,
  filename: string,
  title?: string
): Promise<'shared' | 'cancelled' | 'unsupported'> {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (isNativeAndroidApk()) {
    const ok = await saveAndShareOnNativeDevice(blob, safeName, title || safeName);
    return ok ? 'shared' : 'unsupported';
  }

  try {
    const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
    if (!nav || typeof nav.share !== 'function') {
      return 'unsupported';
    }
    const mimeType = getExportMimeType(safeName, blob.type);
    let file = new File([blob], safeName, {
      type: mimeType,
      lastModified: Date.now(),
    });
    if (typeof nav.canShare === 'function' && !nav.canShare({ files: [file] })) {
      // Chrome on Android blocks application/json in Web Share API unless typed as text/plain
      if (safeName.toLowerCase().endsWith('.json')) {
        const textFile = new File([blob], safeName, {
          type: 'text/plain',
          lastModified: Date.now(),
        });
        if (nav.canShare({ files: [textFile] })) {
          file = textFile;
        } else {
          const nativeOk = await saveAndShareOnNativeDevice(blob, safeName, title || safeName);
          return nativeOk ? 'shared' : 'unsupported';
        }
      } else {
        const nativeOk = await saveAndShareOnNativeDevice(blob, safeName, title || safeName);
        return nativeOk ? 'shared' : 'unsupported';
      }
    }
    await nav.share({
      title: safeName,
      files: [file],
    });
    return 'shared';
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return 'cancelled';
    }
    const nativeOk = await saveAndShareOnNativeDevice(blob, safeName, title || safeName);
    if (nativeOk) return 'shared';
    console.warn('Native file share not available:', err);
    return 'unsupported';
  }
}

/**
 * Generates Tab-Separated Values (TSV) string that pastes cleanly into Google Sheets or Excel cells
 */
export function exportToTsvString(
  items: InventoryItem[],
  format: ExportScope = 'full_audit',
  counterName?: string,
  isPosted?: boolean
): string {
  const effectiveCounter = (counterName !== undefined ? counterName : getCounterName()) || '';
  const postingStatusLabel = isPosted ? 'Posted' : 'Not Posted';
  const cleanCell = (val: string | number | undefined | null) => {
    if (val === undefined || val === null) return '';
    return String(val).replace(/[\t\r\n]+/g, ' ').trim();
  };

  if (format === 'simple_barcode_count') {
    const headers = [
      'Barcode / SKU',
      'Alternate Barcodes',
      'Vendor SKU',
      'Counted Location(s)',
      'Counted Quantity',
      'Posting Status',
      'Discrepancy Note',
      'Counter Name',
    ];
    const lines = [headers.join('\t')];
    items.forEach((item) => {
      const variance = item.countedQty - item.expectedQty;
      const discrepancyNote =
        variance !== 0
          ? `${postingStatusLabel} — Discrepancy: Counted ${item.countedQty} vs Expected ${item.expectedQty} (${variance > 0 ? `+${variance} Over` : `${variance} Under`})`
          : `${postingStatusLabel} — No Discrepancy`;
      lines.push(
        [
          cleanCell(item.sku),
          cleanCell(item.alternateBarcodes?.join(', ')),
          cleanCell(item.vendorSku),
          cleanCell(formatItemCountedLocationsSummary(item)),
          item.countedQty,
          postingStatusLabel,
          cleanCell(discrepancyNote),
          cleanCell(effectiveCounter),
        ].join('\t')
      );
    });

    const locSummary = buildCountedLocationRollups(items);
    locSummary.rollups.forEach((loc) => {
      lines.push(
        [
          `LOCATION TOTAL: ${cleanCell(loc.location)}`,
          '',
          '',
          cleanCell(loc.location),
          loc.countedUnits,
          postingStatusLabel,
          `Location Total (${loc.skuCount} SKUs)`,
          cleanCell(effectiveCounter),
        ].join('\t')
      );
    });
    lines.push(
      [
        'GRAND TOTAL',
        '',
        '',
        'All Locations Grand Total',
        locSummary.grandTotal.countedUnits,
        postingStatusLabel,
        `Grand Total (${locSummary.grandTotal.skuCount} SKUs)`,
        cleanCell(effectiveCounter),
      ].join('\t')
    );

    return lines.join('\n');
  }

  const filteredItems =
    format === 'discrepancies'
      ? items.filter((item) => item.countedQty !== item.expectedQty)
      : format === 'counted_only'
      ? items.filter((item) => item.countedQty > 0 || (item.countedQty === 0 && !!item.lastScannedAt))
      : items;

  const headers = [
    'Barcode / SKU',
    'Case Barcode',
    'Units / Case',
    'Alternate Barcodes',
    'Vendor SKU',
    'Item Name',
    'Category',
    'Counted Location(s)',
    'Expected Qty',
    'Counted Qty',
    'Variance',
    'Unit Cost',
    'Selling Price',
    'Variance Value ($)',
    'Status',
    'Posting Status',
    'Discrepancy Note',
    'Counter Name',
    'Last Scanned',
    'Notes',
  ];

  const lines = [headers.join('\t')];

  for (const item of filteredItems) {
    const variance = item.countedQty - item.expectedQty;
    const cost = item.cost || 0;
    const sellingPrice = item.sellingPrice;
    const varianceVal = (variance * cost).toFixed(2);
    const hasCounted = item.countedQty > 0 || (item.countedQty === 0 && Boolean(item.lastScannedAt));

    let status = 'Uncounted';
    if (hasCounted) {
      if (variance === 0) status = 'Matched';
      else if (variance > 0) status = `Over (+${variance})`;
      else status = `Under (${variance})`;
    }

    let discrepancyNote = '';
    if (variance !== 0) {
      discrepancyNote = isPosted
        ? `Posted Discrepancy: Stock adjusted from ${item.expectedQty} to ${item.countedQty} (${variance > 0 ? `+${variance} Over` : `${variance} Under`})`
        : `Not Posted — Discrepancy: Counted ${item.countedQty} vs Expected ${item.expectedQty} (${variance > 0 ? `+${variance} Over` : `${variance} Under`})`;
    } else if (hasCounted) {
      discrepancyNote = `${postingStatusLabel} — Matched Expected`;
    } else {
      discrepancyNote = `${postingStatusLabel} — Uncounted`;
    }

    const row = [
      cleanCell(item.sku),
      cleanCell(item.caseBarcode),
      item.unitsPerCase !== undefined && item.unitsPerCase > 0 ? item.unitsPerCase : '',
      cleanCell(item.alternateBarcodes?.join(', ')),
      cleanCell(item.vendorSku),
      cleanCell(item.name),
      cleanCell(item.category),
      cleanCell(formatItemCountedLocationsSummary(item)),
      item.expectedQty,
      item.countedQty,
      variance > 0 ? `+${variance}` : variance,
      cost > 0 ? cost.toFixed(2) : '',
      sellingPrice !== undefined ? sellingPrice.toFixed(2) : '',
      cost > 0 ? varianceVal : '',
      status,
      postingStatusLabel,
      cleanCell(discrepancyNote),
      cleanCell(effectiveCounter),
      cleanCell(item.lastScannedAt ? new Date(item.lastScannedAt).toLocaleString() : ''),
      cleanCell(item.notes),
    ];

    lines.push(row.join('\t'));
  }

  const locSummary = buildCountedLocationRollups(filteredItems);
  locSummary.rollups.forEach((loc) => {
    lines.push(
      [
        `LOCATION TOTAL: ${cleanCell(loc.location)}`,
        '',
        '',
        '',
        '',
        `${loc.skuCount} SKUs`,
        '',
        cleanCell(loc.location),
        loc.expectedUnits,
        loc.countedUnits,
        loc.unitVariance > 0 ? `+${loc.unitVariance}` : loc.unitVariance,
        '',
        '',
        loc.varianceVal.toFixed(2),
        'Location Total',
        postingStatusLabel,
        '',
        cleanCell(effectiveCounter),
        '',
        '',
      ].join('\t')
    );
  });

  lines.push(
    [
      'GRAND TOTAL',
      '',
      '',
      '',
      '',
      `${locSummary.grandTotal.skuCount} SKUs`,
      '',
      'All Locations Grand Total',
      locSummary.grandTotal.expectedUnits,
      locSummary.grandTotal.countedUnits,
      locSummary.grandTotal.unitVariance > 0
        ? `+${locSummary.grandTotal.unitVariance}`
        : locSummary.grandTotal.unitVariance,
      '',
      '',
      locSummary.grandTotal.varianceVal.toFixed(2),
      'Grand Total',
      postingStatusLabel,
      '',
      cleanCell(effectiveCounter),
      '',
      '',
    ].join('\t')
  );

  return lines.join('\n');
}

/**
 * Creates a UTF-8 CSV Blob (with UTF-8 BOM so Excel opens it with proper encoding)
 */
export function createCsvBlob(content: string): Blob {
  const bomContent = content.startsWith('\uFEFF') ? content : `\uFEFF${content}`;
  return new Blob([bomContent], { type: 'text/csv;charset=utf-8;' });
}

/**
 * Triggers a direct browser file download for a CSV string
 */
export function downloadCsvFile(content: string, filename: string) {
  const safeName = filename.replace(/\.(csv|xls|xlsx)$/i, '') + '.csv';
  const blob = createCsvBlob(content);
  triggerBrowserDownload(blob, safeName);
}

/**
 * Parses .xls (Excel 97-2004 BIFF8), .xlsx (OpenXML), .csv, .tsv, and .txt files into standard ParsedCsvData.
 * Preserves full barcode numbers without scientific notation truncation or leading zero loss.
 */
export async function parseSpreadsheetFile(
  file: File,
  targetSheetName?: string
): Promise<ParsedCsvData> {
  const extension = file.name.split('.').pop()?.toLowerCase() || '';
  if (extension === 'dbf') {
    const arrayBuffer = await file.arrayBuffer();
    return await parseDbfBufferAsync(arrayBuffer);
  }

  const isExcel = ['xls', 'xlsx', 'xlsm', 'xlsb'].includes(extension);

  if (isExcel) {
    const arrayBuffer = await file.arrayBuffer();
    const workbook = XLSX.read(arrayBuffer, {
      type: 'array',
      cellDates: true,
      raw: false,
    });

    const sheetNames = workbook.SheetNames;
    if (!sheetNames || sheetNames.length === 0) {
      throw new Error('This Excel file does not contain any readable worksheets.');
    }

    const activeSheet = targetSheetName && sheetNames.includes(targetSheetName)
      ? targetSheetName
      : sheetNames[0];

    return extractSheetData(workbook, activeSheet, extension as 'xls' | 'xlsx');
  } else {
    // CSV, TSV, TXT
    const text = await file.text();
    const parsed = parseCsv(text);
    return {
      ...parsed,
      fileType: extension === 'tsv' ? 'txt' : (extension as 'csv' | 'txt' || 'csv'),
    };
  }
}

/**
 * Extracts rows and headers from a specific sheet in an Excel workbook
 */
export function extractSheetData(
  workbook: XLSX.WorkBook,
  sheetName: string,
  fileType: 'xls' | 'xlsx' | 'other' = 'xls'
): ParsedCsvData {
  const worksheet = workbook.Sheets[sheetName];
  if (!worksheet) {
    throw new Error(`Worksheet "${sheetName}" was not found in workbook.`);
  }

  // Convert to 2D array: raw: false formats cells, while raw: true preserves exact unrounded numbers (preventing scientific notation rounding on 12-14 digit barcodes)
  const formattedMatrix: any[][] = XLSX.utils.sheet_to_json(worksheet, {
    header: 1,
    defval: '',
    raw: false,
    blankrows: false,
  });
  const rawValueMatrix: any[][] = XLSX.utils.sheet_to_json(worksheet, {
    header: 1,
    defval: '',
    raw: true,
    blankrows: false,
  });

  // Pair formatted rows with raw rows and filter out empty rows
  const nonEmptyPairs: { formatted: any[]; raw: any[] }[] = [];
  for (let r = 0; r < formattedMatrix.length; r++) {
    const fRow = formattedMatrix[r];
    const rRow = rawValueMatrix[r] || [];
    if (
      Array.isArray(fRow) &&
      fRow.some((cell) => cell !== undefined && cell !== null && String(cell).trim().length > 0)
    ) {
      nonEmptyPairs.push({ formatted: fRow, raw: Array.isArray(rRow) ? rRow : [] });
    }
  }

  if (nonEmptyPairs.length === 0) {
    return {
      headers: [],
      rows: [],
      rawText: '',
      sheetNames: workbook.SheetNames,
      activeSheet: sheetName,
      fileType,
      workbook,
    };
  }

  // Row 0 as headers
  const headers = nonEmptyPairs[0].formatted.map((h, i) => {
    const val = String(h ?? '').trim();
    return val || `Column ${i + 1}`;
  });

  // Data rows
  const rows = nonEmptyPairs.slice(1).map(({ formatted, raw }) => {
    const normalizedRow: string[] = [];
    for (let c = 0; c < headers.length; c++) {
      const cellVal = formatted[c];
      const rawVal = raw[c];
      if (cellVal === undefined || cellVal === null) {
        normalizedRow.push('');
      } else {
        let strCandidate = String(cellVal).trim();
        // If Excel formatted a large integer (e.g. 12-digit UPC) in scientific notation, use the exact raw numeric value
        if (
          typeof rawVal === 'number' &&
          Number.isFinite(rawVal) &&
          (/^[+-]?\d+(?:\.\d+)?e[+-]?\d+$/i.test(strCandidate) ||
            (Number.isInteger(rawVal) && Math.abs(rawVal) >= 1e8))
        ) {
          strCandidate = Math.round(rawVal).toString();
        }
        const strVal = cleanBarcodeValue(strCandidate);
        normalizedRow.push(strVal);
      }
    }
    return normalizedRow;
  });

  return {
    headers,
    rows,
    rawText: headers.join(',') + '\n' + rows.map((r) => r.join(',')).join('\n'),
    sheetNames: workbook.SheetNames,
    activeSheet: sheetName,
    fileType,
    workbook,
  };
}

/**
 * Generates and downloads a clean, sample .xls template formatted for Excel users
 */
export function downloadXlsTemplate(
  filename = `${getEffectiveBrandPrefix()}_Product_Template.xls`
) {
  const wb = XLSX.utils.book_new();
  const headers = ['Barcode / SKU', 'Case Barcode', 'Units / Case', 'Alternate Barcodes', 'Vendor SKU', 'Item Name', 'Category', 'Location / Bin', 'Expected Qty', 'Unit Cost', 'Selling Price', 'Unit'];
  const sampleData = [
    headers,
    ['012345678905', '10012345678902', 12, '012345678906, 012345678907', 'VND-1001', 'Sample Product Alpha', 'Electronics', 'Aisle 1 - Bin 4', 25, 19.99, 29.99, 'ea'],
    ['098765432109', '', 6, '', 'VND-1002', 'Sample Product Beta', 'Office Supplies', 'Shelf A-2', 50, 4.50, 7.99, 'box'],
    ['112233445566', '10112233445563', 24, '', 'VND-1003', 'Sample Product Gamma', 'Warehouse Goods', 'Rack 3', 12, 85.00, 129.00, 'case'],
    ['793573194821', '', '', '', 'VND-1004', 'Industrial Barcode Scanner', 'Hardware', 'Storage Cage 2', 8, 249.00, 349.00, 'ea'],
    ['049000000443', '10049000000440', 24, '049000000444', 'VND-1005', 'Coca-Cola 12oz Can', 'Beverages', 'Cooler 3', 120, 1.25, 2.25, 'can'],
  ];

  const ws = XLSX.utils.aoa_to_sheet(sampleData);
  // Column width hints
  ws['!cols'] = [
    { wch: 18 }, // Barcode
    { wch: 18 }, // Case Barcode
    { wch: 14 }, // Units / Case
    { wch: 24 }, // Alternate Barcodes
    { wch: 16 }, // Vendor SKU
    { wch: 28 }, // Item Name
    { wch: 18 }, // Category
    { wch: 18 }, // Location
    { wch: 14 }, // Expected Qty
    { wch: 12 }, // Unit Cost
    { wch: 14 }, // Selling Price
    { wch: 10 }, // Unit
  ];

  XLSX.utils.book_append_sheet(wb, ws, 'Products');
  const fileBytes = XLSX.write(wb, { type: 'array', bookType: 'biff8' });
  const blob = new Blob([fileBytes], { type: 'application/vnd.ms-excel' });
  const safeName = filename.endsWith('.xls') ? filename : `${filename}.xls`;
  triggerBrowserDownload(blob, safeName);
}

/**
 * Helper to build an XLSX WorkBook for inventory export
 */
function buildInventoryWorkbook(
  items: InventoryItem[],
  format: ExportScope = 'full_audit',
  counterName?: string,
  isPosted?: boolean,
  postedAt?: string
): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  const effectiveCounter = (counterName !== undefined ? counterName : getCounterName()) || '';
  const postingStatusLabel = isPosted ? 'Posted' : 'Not Posted';

  if (format === 'simple_barcode_count') {
    const data: any[][] = [
      [
        'Barcode / SKU',
        'Case Barcode',
        'Alternate Barcodes',
        'Vendor SKU',
        'Counted Location(s)',
        'Counted Quantity',
        'Posting Status',
        'Discrepancy Note',
        'Counter Name',
      ],
    ];
    items.forEach((item) => {
      const variance = item.countedQty - item.expectedQty;
      const discrepancyNote =
        variance !== 0
          ? `${postingStatusLabel} — Discrepancy: Counted ${item.countedQty} vs Expected ${item.expectedQty} (${variance > 0 ? `+${variance} Over` : `${variance} Under`})`
          : `${postingStatusLabel} — No Discrepancy`;
      data.push([
        item.sku,
        item.caseBarcode || '',
        item.alternateBarcodes?.join(', ') || '',
        item.vendorSku || '',
        formatItemCountedLocationsSummary(item),
        item.countedQty,
        postingStatusLabel,
        discrepancyNote,
        effectiveCounter,
      ]);
    });

    const locSummary = buildCountedLocationRollups(items);
    locSummary.rollups.forEach((loc) => {
      data.push([
        `LOCATION TOTAL: ${loc.location}`,
        '',
        '',
        '',
        loc.location,
        loc.countedUnits,
        postingStatusLabel,
        `Location Total (${loc.skuCount} SKUs)`,
        effectiveCounter,
      ]);
    });
    data.push([
      'GRAND TOTAL',
      '',
      '',
      '',
      'All Locations Grand Total',
      locSummary.grandTotal.countedUnits,
      postingStatusLabel,
      `Grand Total (${locSummary.grandTotal.skuCount} SKUs)`,
      effectiveCounter,
    ]);

    const ws = XLSX.utils.aoa_to_sheet(data);
    ws['!cols'] = [
      { wch: 24 },
      { wch: 20 },
      { wch: 24 },
      { wch: 18 },
      { wch: 34 },
      { wch: 18 },
      { wch: 16 },
      { wch: 44 },
      { wch: 20 },
    ];
    XLSX.utils.book_append_sheet(wb, ws, 'Counts');
  } else {
    const filteredItems =
      format === 'discrepancies'
        ? items.filter((item) => item.countedQty !== item.expectedQty)
        : format === 'counted_only'
        ? items.filter((item) => item.countedQty > 0 || (item.countedQty === 0 && !!item.lastScannedAt))
        : items;

    const headers = [
      'Barcode / SKU',
      'Case Barcode',
      'Units / Case',
      'Alternate Barcodes',
      'Vendor SKU',
      'Item Name',
      'Category',
      'Counted Location(s)',
      'Expected Qty',
      'Counted Qty',
      'Variance',
      'Unit Cost ($)',
      'Selling Price ($)',
      'Variance Value ($)',
      'Status',
      'Posting Status',
      'Discrepancy Note',
      'Counter Name',
      'Last Scanned',
      'Notes',
    ];

    const data: any[][] = [headers];

    filteredItems.forEach((item) => {
      const variance = item.countedQty - item.expectedQty;
      const cost = item.cost || 0;
      const sellingPrice = item.sellingPrice;
      const varianceVal = variance * cost;
      const hasCounted = item.countedQty > 0 || (item.countedQty === 0 && Boolean(item.lastScannedAt));

      let status = 'Uncounted';
      if (hasCounted) {
        if (variance === 0) status = 'Matched';
        else if (variance > 0) status = `Over (+${variance})`;
        else status = `Under (${variance})`;
      }

      let discrepancyNote = '';
      if (variance !== 0) {
        discrepancyNote = isPosted
          ? `Posted Discrepancy: Stock adjusted from ${item.expectedQty} to ${item.countedQty} (${variance > 0 ? `+${variance} Over` : `${variance} Under`})`
          : `Not Posted — Discrepancy: Counted ${item.countedQty} vs Expected ${item.expectedQty} (${variance > 0 ? `+${variance} Over` : `${variance} Under`})`;
      } else if (hasCounted) {
        discrepancyNote = `${postingStatusLabel} — Matched Expected`;
      } else {
        discrepancyNote = `${postingStatusLabel} — Uncounted`;
      }

      data.push([
        item.sku,
        item.caseBarcode || '',
        item.unitsPerCase !== undefined && item.unitsPerCase > 0 ? item.unitsPerCase : '',
        item.alternateBarcodes?.join(', ') || '',
        item.vendorSku || '',
        item.name,
        item.category || '',
        formatItemCountedLocationsSummary(item),
        item.expectedQty,
        item.countedQty,
        variance,
        cost > 0 ? Number(cost.toFixed(2)) : '',
        sellingPrice !== undefined ? Number(sellingPrice.toFixed(2)) : '',
        cost > 0 ? Number(varianceVal.toFixed(2)) : '',
        status,
        postingStatusLabel,
        discrepancyNote,
        effectiveCounter,
        item.lastScannedAt ? new Date(item.lastScannedAt).toLocaleString() : '',
        item.notes || '',
      ]);
    });

    const locSummary = buildCountedLocationRollups(filteredItems);
    locSummary.rollups.forEach((loc) => {
      data.push([
        `LOCATION TOTAL: ${loc.location}`,
        '',
        '',
        '',
        '',
        `${loc.skuCount} SKUs`,
        '',
        loc.location,
        loc.expectedUnits,
        loc.countedUnits,
        loc.unitVariance,
        '',
        '',
        Number(loc.varianceVal.toFixed(2)),
        'Location Total',
        postingStatusLabel,
        '',
        effectiveCounter,
        '',
        '',
      ]);
    });

    data.push([
      'GRAND TOTAL',
      '',
      '',
      '',
      '',
      `${locSummary.grandTotal.skuCount} SKUs`,
      '',
      'All Locations Grand Total',
      locSummary.grandTotal.expectedUnits,
      locSummary.grandTotal.countedUnits,
      locSummary.grandTotal.unitVariance,
      '',
      '',
      Number(locSummary.grandTotal.varianceVal.toFixed(2)),
      'Grand Total',
      postingStatusLabel,
      '',
      effectiveCounter,
      '',
      '',
    ]);

    const ws = XLSX.utils.aoa_to_sheet(data);
    ws['!cols'] = [
      { wch: 24 }, // Barcode
      { wch: 18 }, // Case Barcode
      { wch: 14 }, // Units / Case
      { wch: 24 }, // Alternate Barcodes
      { wch: 16 }, // Vendor SKU
      { wch: 28 }, // Name
      { wch: 16 }, // Category
      { wch: 36 }, // Counted Location(s)
      { wch: 14 }, // Expected
      { wch: 14 }, // Counted
      { wch: 12 }, // Variance
      { wch: 14 }, // Unit Cost
      { wch: 16 }, // Selling Price
      { wch: 18 }, // Variance Value
      { wch: 14 }, // Status
      { wch: 16 }, // Posting Status
      { wch: 46 }, // Discrepancy Note
      { wch: 18 }, // Counter Name
      { wch: 20 }, // Last Scanned
      { wch: 24 }, // Notes
    ];
    XLSX.utils.book_append_sheet(
      wb,
      ws,
      format === 'discrepancies'
        ? 'Discrepancies'
        : format === 'counted_only'
        ? 'Counted Items'
        : 'Inventory Audit'
    );

    // Append a dedicated Location Totals & Grand Total worksheet
    const locSheetData: any[][] = [
      [
        'Location',
        'SKUs Counted',
        'Expected Qty',
        'Counted Qty',
        'Unit Variance',
        'Expected Value ($)',
        'Counted Value ($)',
        'Value Variance ($)',
      ],
    ];
    locSummary.rollups.forEach((loc) => {
      locSheetData.push([
        loc.location,
        loc.skuCount,
        loc.expectedUnits,
        loc.countedUnits,
        loc.unitVariance,
        Number(loc.expectedVal.toFixed(2)),
        Number(loc.countedVal.toFixed(2)),
        Number(loc.varianceVal.toFixed(2)),
      ]);
    });
    locSheetData.push([
      'GRAND TOTAL',
      locSummary.grandTotal.skuCount,
      locSummary.grandTotal.expectedUnits,
      locSummary.grandTotal.countedUnits,
      locSummary.grandTotal.unitVariance,
      Number(locSummary.grandTotal.expectedVal.toFixed(2)),
      Number(locSummary.grandTotal.countedVal.toFixed(2)),
      Number(locSummary.grandTotal.varianceVal.toFixed(2)),
    ]);
    const locWs = XLSX.utils.aoa_to_sheet(locSheetData);
    locWs['!cols'] = [
      { wch: 28 },
      { wch: 14 },
      { wch: 14 },
      { wch: 14 },
      { wch: 14 },
      { wch: 18 },
      { wch: 18 },
      { wch: 18 },
    ];
    XLSX.utils.book_append_sheet(wb, locWs, 'Location Totals');

    // Append an Audit Summary & Discrepancy Notes sheet
    const discrepancyItems = items.filter((i) => i.countedQty !== i.expectedQty);
    const overCount = discrepancyItems.filter((i) => i.countedQty > i.expectedQty).length;
    const underCount = discrepancyItems.filter((i) => i.countedQty < i.expectedQty).length;
    const summaryData: any[][] = [
      ['Inventory Audit Summary & Posting Status'],
      ['Company', getEffectiveCompanyName()],
      ['Count Posting Status', postingStatusLabel],
      [
        'Finalized / Posted Timestamp',
        isPosted && postedAt ? new Date(postedAt).toLocaleString() : isPosted ? 'Posted' : 'Not Posted',
      ],
      ['Counter Name', effectiveCounter || 'Not Specified'],
      ['Total Catalog SKUs', items.length],
      ['Total Discrepancies Noted', discrepancyItems.length],
      ['Overages (+)', overCount],
      ['Shortages (-)', underCount],
      [
        'Discrepancy Summary Note',
        discrepancyItems.length > 0
          ? isPosted
            ? `POSTED WITH DISCREPANCIES: ${discrepancyItems.length} item(s) had discrepancies when the count was finalized (${overCount} Over, ${underCount} Under).`
            : `NOT POSTED: ${discrepancyItems.length} pending item discrepancy(ies) detected (${overCount} Over, ${underCount} Under).`
          : `${postingStatusLabel}: Zero discrepancies detected.`,
      ],
      ['', ''],
      ['Counted Totals by Location', 'Counted Units'],
      ...locSummary.rollups.map((loc) => [loc.location, loc.countedUnits]),
      ['GRAND TOTAL', locSummary.grandTotal.countedUnits],
    ];
    const summaryWs = XLSX.utils.aoa_to_sheet(summaryData);
    summaryWs['!cols'] = [{ wch: 34 }, { wch: 70 }];
    XLSX.utils.book_append_sheet(wb, summaryWs, 'Audit Summary');
  }

  return wb;
}

/**
 * Exports inventory items to Excel .xls (BIFF8) format Blob
 */
export function exportToXlsBlob(
  items: InventoryItem[],
  format: ExportScope = 'full_audit',
  counterName?: string,
  isPosted?: boolean,
  postedAt?: string
): Blob {
  const wb = buildInventoryWorkbook(items, format, counterName, isPosted, postedAt);
  const fileBytes = XLSX.write(wb, { type: 'array', bookType: 'biff8' });
  return new Blob([fileBytes], { type: 'application/vnd.ms-excel' });
}

/**
 * Exports inventory items to modern Excel .xlsx (OpenXML) format Blob
 */
export function exportToXlsxBlob(
  items: InventoryItem[],
  format: ExportScope = 'full_audit',
  counterName?: string,
  isPosted?: boolean,
  postedAt?: string
): Blob {
  const wb = buildInventoryWorkbook(items, format, counterName, isPosted, postedAt);
  const fileBytes = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  return new Blob([fileBytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

/**
 * Downloads .xls file directly
 */
export function downloadXlsFile(
  items: InventoryItem[],
  filename: string,
  format: ExportScope = 'full_audit',
  counterName?: string,
  isPosted?: boolean,
  postedAt?: string
) {
  const blob = exportToXlsBlob(items, format, counterName, isPosted, postedAt);
  const safeName = filename.replace(/\.(csv|xls|xlsx)$/i, '') + '.xls';
  triggerBrowserDownload(blob, safeName);
}

/**
 * Downloads .xlsx file directly
 */
export function downloadXlsxFile(
  items: InventoryItem[],
  filename: string,
  format: ExportScope = 'full_audit',
  counterName?: string,
  isPosted?: boolean,
  postedAt?: string
) {
  const blob = exportToXlsxBlob(items, format, counterName, isPosted, postedAt);
  const safeName = filename.replace(/\.(csv|xls|xlsx)$/i, '') + '.xlsx';
  triggerBrowserDownload(blob, safeName);
}

/**
 * Downloads inventory items as a clean CSV file directly
 */
export function downloadInventoryCsv(
  items: InventoryItem[],
  filename: string,
  format: ExportScope = 'full_audit',
  counterName?: string,
  isPosted?: boolean
) {
  const csv = exportToCsvString(items, format, counterName, isPosted);
  downloadCsvFile(csv, filename);
}

/**
 * Generates and triggers a direct .pdf file download using jsPDF vector engine.
 * Formats high-contrast multi-page audit report with KPIs, tables, and pagination.
 */
interface CategoryGroupRollup {
  category: string;
  items: InventoryItem[];
  skuCount: number;
  expectedUnits: number;
  countedUnits: number;
  unitVariance: number;
  expectedVal: number;
  countedVal: number;
  varianceVal: number;
}

/**
 * Groups items by category, sorts categories alphabetically A-Z (with 'Uncategorized' at the end),
 * and sorts items within each category alphabetically A-Z by product name (then SKU).
 */
function groupAndSortItemsByCategory(items: InventoryItem[]): CategoryGroupRollup[] {
  const categoryMap = new Map<string, CategoryGroupRollup>();

  items.forEach((item) => {
    const rawCat = (item.category || '').trim();
    const displayCat = rawCat || 'Uncategorized';
    const key = displayCat.toLowerCase();

    let group = categoryMap.get(key);
    if (!group) {
      group = {
        category: displayCat,
        items: [],
        skuCount: 0,
        expectedUnits: 0,
        countedUnits: 0,
        unitVariance: 0,
        expectedVal: 0,
        countedVal: 0,
        varianceVal: 0,
      };
      categoryMap.set(key, group);
    }

    const cost = item.cost || 0;
    group.items.push(item);
    group.skuCount += 1;
    group.expectedUnits += item.expectedQty;
    group.countedUnits += item.countedQty;
    group.unitVariance = group.countedUnits - group.expectedUnits;
    group.expectedVal += item.expectedQty * cost;
    group.countedVal += item.countedQty * cost;
    group.varianceVal = group.countedVal - group.expectedVal;
  });

  const groups = Array.from(categoryMap.values());

  // Sort categories A-Z, placing Uncategorized at the very end
  groups.sort((a, b) => {
    const aIsUncat = a.category.toLowerCase() === 'uncategorized';
    const bIsUncat = b.category.toLowerCase() === 'uncategorized';
    if (aIsUncat && !bIsUncat) return 1;
    if (!aIsUncat && bIsUncat) return -1;
    return a.category.localeCompare(b.category, undefined, {
      sensitivity: 'base',
      numeric: true,
    });
  });

  // Sort products alphabetically A-Z within each category
  groups.forEach((group) => {
    group.items.sort((a, b) => {
      const nameCmp = (a.name || '').trim().localeCompare((b.name || '').trim(), undefined, {
        sensitivity: 'base',
        numeric: true,
      });
      if (nameCmp !== 0) return nameCmp;
      return (a.sku || '').trim().localeCompare((b.sku || '').trim(), undefined, {
        sensitivity: 'base',
        numeric: true,
      });
    });
  });

  return groups;
}

/**
 * Generates a PDF Blob using jsPDF vector engine.
 * Formats high-contrast multi-page audit report with KPIs, category grouping, subtotals, and pagination.
 */
export function exportToPdfBlob(
  sessionName: string,
  items: InventoryItem[],
  format: ExportScope = 'full_audit',
  counterName?: string,
  isPosted?: boolean,
  postedAt?: string,
  filename?: string
): Blob {
  const brandName = getEffectiveCompanyName();
  const companyAddress = getCompanyAddress();
  const effectiveCounter =
    (counterName !== undefined ? counterName.trim() : getCounterName()) || '';
  const postingStatusLabel = isPosted ? 'Posted' : 'Not Posted';

  const filteredItems =
    format === 'discrepancies'
      ? items.filter((item) => item.countedQty !== item.expectedQty)
      : format === 'counted_only'
      ? items.filter((item) => item.countedQty > 0 || (item.countedQty === 0 && !!item.lastScannedAt))
      : items;

  const totalSkus = items.length;
  const countedSkus = items.filter(
    (i) => i.countedQty > 0 || (i.countedQty === 0 && i.lastScannedAt)
  ).length;
  const totalExpected = items.reduce((acc, i) => acc + i.expectedQty, 0);
  const totalCounted = items.reduce((acc, i) => acc + i.countedQty, 0);
  const discrepancies = items.filter((i) => i.countedQty !== i.expectedQty).length;
  const overItemsCount = items.filter((i) => i.countedQty > i.expectedQty).length;
  const underItemsCount = items.filter((i) => i.countedQty < i.expectedQty).length;

  // Scoped unit & financial totals
  const scopedExpectedUnits = filteredItems.reduce((acc, i) => acc + i.expectedQty, 0);
  const scopedCountedUnits = filteredItems.reduce((acc, i) => acc + i.countedQty, 0);
  const scopedUnitVariance = scopedCountedUnits - scopedExpectedUnits;
  const scopedExpectedVal = filteredItems.reduce(
    (acc, i) => acc + i.expectedQty * (i.cost || 0),
    0
  );
  const scopedCountedVal = filteredItems.reduce(
    (acc, i) => acc + i.countedQty * (i.cost || 0),
    0
  );
  const scopedVarianceVal = scopedCountedVal - scopedExpectedVal;
  const valuedSkusCount = filteredItems.filter((i) => (i.cost || 0) > 0).length;

  // Alphabetical category groups (A-Z with Uncategorized last) and alphabetical products within each category
  const categoryRollups = groupAndSortItemsByCategory(filteredItems);

  const formatCurrency = (val: number) => `$${val.toFixed(2)}`;
  const formatSignedCurrency = (val: number) => {
    if (Math.abs(val) < 0.005) return '$0.00';
    return val > 0 ? `+$${val.toFixed(2)}` : `-$${Math.abs(val).toFixed(2)}`;
  };

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'letter',
  });

  const cleanPdfTitle = (
    (filename && filename.trim()) ||
    buildExportedCountsFileName(effectiveCounter || undefined, postedAt)
  ).replace(/\.(pdf|csv|xlsx|xls)$/i, '');

  doc.setProperties({
    title: cleanPdfTitle,
    subject: `${brandName} Inventory Audit Report - ${sessionName}`,
    creator: brandName,
  });

  const pageWidth = 612;
  const pageHeight = 792;
  const margin = 36;
  const contentWidth = pageWidth - margin * 2; // 540 pt
  const rowHeight = 18;

  let y = margin;
  let pageNumber = 1;

  const formatScopeLabel =
    format === 'discrepancies'
      ? 'Variances Only'
      : format === 'counted_only'
      ? 'Counted Items Only'
      : 'Full Audit (All Items)';

  const drawFooter = () => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `${brandName} Inventory — Status: ${postingStatusLabel.toUpperCase()} — Page ${pageNumber}`,
      margin,
      pageHeight - 20
    );
    if (effectiveCounter) {
      doc.text(
        `Counter: ${effectiveCounter}`,
        margin + contentWidth,
        pageHeight - 20,
        { align: 'right' }
      );
    }
  };

  const drawKpiCards = (kpis: { label: string; value: string }[]) => {
    const kpiWidth = (contentWidth - 24) / 4;
    const kpiHeight = 38;

    kpis.forEach((kpi, idx) => {
      const kpiX = margin + idx * (kpiWidth + 8);
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(kpiX, y, kpiWidth, kpiHeight, 4, 4, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text(kpi.label.toUpperCase(), kpiX + 6, y + 13);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11.5);
      doc.setTextColor(15, 23, 42);
      doc.text(kpi.value, kpiX + 6, y + 29);
    });

    y += kpiHeight + 12;
  };

  const metaLineText = `Session: ${sessionName}   |   Status: ${postingStatusLabel.toUpperCase()}   |   Counter: ${effectiveCounter || 'Not Specified'}   |   Scope: ${formatScopeLabel}`;

  const drawReportHeaderTitle = (titleSuffix: string) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.setTextColor(15, 23, 42);
    doc.text(`${brandName} ${titleSuffix}`, margin, y + 14);

    // Draw Posted / Not Posted Status Badge in Top Right
    const badgeText = isPosted ? 'STATUS: POSTED' : 'STATUS: NOT POSTED';
    const badgeWidth = isPosted ? 92 : 114;
    const badgeX = margin + contentWidth - badgeWidth;
    if (isPosted) {
      doc.setFillColor(209, 250, 229);
      doc.setDrawColor(16, 185, 129);
      doc.setTextColor(6, 95, 70);
    } else {
      doc.setFillColor(254, 243, 199);
      doc.setDrawColor(245, 158, 11);
      doc.setTextColor(146, 64, 14);
    }
    doc.roundedRect(badgeX, y + 2, badgeWidth, 18, 4, 4, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text(badgeText, badgeX + badgeWidth / 2, y + 14, { align: 'center' });

    if (companyAddress) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      doc.setTextColor(51, 65, 85);
      doc.text(companyAddress, margin, y + 27);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(metaLineText, margin, y + 40);

      y += 50;
    } else {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(71, 85, 105);
      doc.text(metaLineText, margin, y + 28);

      y += 38;
    }
  };

  const drawDiscrepancyNoteBanner = () => {
    const bannerHeight = 28;
    if (isPosted && discrepancies > 0) {
      doc.setFillColor(255, 251, 235);
      doc.setDrawColor(245, 158, 11);
      doc.roundedRect(margin, y, contentWidth, bannerHeight, 4, 4, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(146, 64, 14);
      doc.text(
        `FINALIZED COUNT (POSTED) — DISCREPANCIES NOTED: ${discrepancies} item(s) had variances (+${overItemsCount} Over, -${underItemsCount} Under | Net Units: ${
          totalCounted - totalExpected > 0 ? `+${totalCounted - totalExpected}` : totalCounted - totalExpected
        }).`,
        margin + 8,
        y + 12
      );
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.text(
        `Stock quantities were updated to finalized counts${
          postedAt ? ` on ${new Date(postedAt).toLocaleString()}` : ''
        }. Discrepancies from this count are preserved below.`,
        margin + 8,
        y + 22
      );
      y += bannerHeight + 10;
    } else if (isPosted && discrepancies === 0) {
      doc.setFillColor(236, 253, 245);
      doc.setDrawColor(16, 185, 129);
      doc.roundedRect(margin, y, contentWidth, 20, 4, 4, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(6, 95, 70);
      doc.text(
        `FINALIZED COUNT (POSTED) — All ${totalSkus} item(s) reconciled with 0 discrepancies.`,
        margin + 8,
        y + 13
      );
      y += 28;
    } else {
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(margin, y, contentWidth, 20, 4, 4, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(71, 85, 105);
      doc.text(
        `COUNT STATUS: NOT POSTED — ${
          discrepancies > 0
            ? `${discrepancies} discrepancy SKU(s) detected (+${overItemsCount} Over, -${underItemsCount} Under). Count has not yet been finalized into stock.`
            : 'Count is in progress and has not yet been finalized into stock.'
        }`,
        margin + 8,
        y + 13
      );
      y += 28;
    }
  };

  // ==========================================================================
  // SECTION 1: CATEGORY TOTALS PAGE(S) (ALPHABETICAL A-Z, UNCATEGORIZED LAST)
  // ==========================================================================
  const drawCategoryHeader = (isFirstPageOfSection: boolean) => {
    drawReportHeaderTitle('Category Totals Summary');

    if (isFirstPageOfSection) {
      drawKpiCards([
        { label: 'Categories', value: `${categoryRollups.length}` },
        { label: 'Total SKUs', value: `${filteredItems.length}` },
        { label: 'Counted / Exp Qty', value: `${scopedCountedUnits} / ${scopedExpectedUnits}` },
        { label: 'Total Counted Val', value: formatCurrency(scopedCountedVal) },
      ]);
      drawDiscrepancyNoteBanner();
    }

    // Table Column Header Bar (20pt height, y += 34 advance)
    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y, contentWidth, 20, 'F');
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, y + 20, margin + contentWidth, y + 20);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(51, 65, 85);

    doc.text('CATEGORY', margin + 6, y + 13);
    doc.text('SKUS', margin + 165, y + 13, { align: 'right' });
    doc.text('EXP QTY', margin + 218, y + 13, { align: 'right' });
    doc.text('CNT QTY', margin + 270, y + 13, { align: 'right' });
    doc.text('QTY VAR', margin + 322, y + 13, { align: 'right' });
    doc.text('EXP VALUE', margin + 392, y + 13, { align: 'right' });
    doc.text('CNT VALUE', margin + 462, y + 13, { align: 'right' });
    doc.text('VAL VAR', margin + 534, y + 13, { align: 'right' });

    y += 34;
  };

  drawCategoryHeader(true);

  categoryRollups.forEach((cat, index) => {
    if (y + rowHeight > pageHeight - 50) {
      drawFooter();
      doc.addPage();
      pageNumber++;
      y = margin;
      drawCategoryHeader(false);
    }

    if (index % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y - 11, contentWidth, rowHeight, 'F');
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text(String(cat.category).slice(0, 24), margin + 6, y);

    doc.setFont('courier', 'normal');
    doc.setFontSize(7.5);
    doc.text(String(cat.skuCount), margin + 165, y, { align: 'right' });
    doc.text(String(cat.expectedUnits), margin + 218, y, { align: 'right' });
    doc.setFont('courier', 'bold');
    doc.text(String(cat.countedUnits), margin + 270, y, { align: 'right' });

    const unitVarStr =
      cat.unitVariance > 0 ? `+${cat.unitVariance}` : `${cat.unitVariance}`;
    if (cat.unitVariance === 0) {
      doc.setTextColor(5, 150, 105);
    } else if (cat.unitVariance > 0) {
      doc.setTextColor(37, 99, 235);
    } else {
      doc.setTextColor(225, 29, 72);
    }
    doc.text(unitVarStr, margin + 322, y, { align: 'right' });

    doc.setFont('courier', 'normal');
    doc.setTextColor(15, 23, 42);
    doc.text(formatCurrency(cat.expectedVal), margin + 392, y, { align: 'right' });
    doc.setFont('courier', 'bold');
    doc.text(formatCurrency(cat.countedVal), margin + 462, y, { align: 'right' });

    if (Math.abs(cat.varianceVal) < 0.005) {
      doc.setTextColor(5, 150, 105);
    } else if (cat.varianceVal > 0) {
      doc.setTextColor(37, 99, 235);
    } else {
      doc.setTextColor(225, 29, 72);
    }
    doc.text(formatSignedCurrency(cat.varianceVal), margin + 534, y, { align: 'right' });

    y += rowHeight;
  });

  if (categoryRollups.length > 0) {
    if (y + rowHeight + 8 > pageHeight - 45) {
      drawFooter();
      doc.addPage();
      pageNumber++;
      y = margin;
      drawCategoryHeader(false);
    }
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, y - 8, margin + contentWidth, y - 8);
    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y - 7, contentWidth, 20, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text('ALL CATEGORIES TOTAL', margin + 6, y + 6);

    doc.setFont('courier', 'bold');
    doc.setFontSize(7.5);
    doc.text(String(filteredItems.length), margin + 165, y + 6, { align: 'right' });
    doc.text(String(scopedExpectedUnits), margin + 218, y + 6, { align: 'right' });
    doc.text(String(scopedCountedUnits), margin + 270, y + 6, { align: 'right' });

    const totalUnitVarStr =
      scopedUnitVariance > 0 ? `+${scopedUnitVariance}` : `${scopedUnitVariance}`;
    if (scopedUnitVariance === 0) {
      doc.setTextColor(5, 150, 105);
    } else if (scopedUnitVariance > 0) {
      doc.setTextColor(37, 99, 235);
    } else {
      doc.setTextColor(225, 29, 72);
    }
    doc.text(totalUnitVarStr, margin + 322, y + 6, { align: 'right' });

    doc.setTextColor(15, 23, 42);
    doc.text(formatCurrency(scopedExpectedVal), margin + 392, y + 6, { align: 'right' });
    doc.text(formatCurrency(scopedCountedVal), margin + 462, y + 6, { align: 'right' });

    if (Math.abs(scopedVarianceVal) < 0.005) {
      doc.setTextColor(5, 150, 105);
    } else if (scopedVarianceVal > 0) {
      doc.setTextColor(37, 99, 235);
    } else {
      doc.setTextColor(225, 29, 72);
    }
    doc.text(formatSignedCurrency(scopedVarianceVal), margin + 534, y + 6, { align: 'right' });
    y += 28;
  } else {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text('No categories match the selected export criteria.', margin + 6, y + 6);
    y += 28;
  }

  const locationRollupSummary = buildCountedLocationRollups(filteredItems);

  const drawLocationSummaryHeader = () => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text('Counted Totals by Location & Grand Total', margin, y + 6);
    y += 14;

    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y, contentWidth, 20, 'F');
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, y + 20, margin + contentWidth, y + 20);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(51, 65, 85);

    doc.text('LOCATION', margin + 6, y + 13);
    doc.text('SKUS', margin + 165, y + 13, { align: 'right' });
    doc.text('EXP QTY', margin + 218, y + 13, { align: 'right' });
    doc.text('CNT QTY', margin + 270, y + 13, { align: 'right' });
    doc.text('QTY VAR', margin + 322, y + 13, { align: 'right' });
    doc.text('EXP VALUE', margin + 392, y + 13, { align: 'right' });
    doc.text('CNT VALUE', margin + 462, y + 13, { align: 'right' });
    doc.text('VAL VAR', margin + 534, y + 13, { align: 'right' });

    y += 34;
  };

  if (locationRollupSummary.rollups.length > 0) {
    if (y + 60 + rowHeight > pageHeight - 50) {
      drawFooter();
      doc.addPage();
      pageNumber++;
      y = margin;
      drawReportHeaderTitle('Location Totals Summary');
    } else {
      y += 6;
    }

    drawLocationSummaryHeader();

    locationRollupSummary.rollups.forEach((loc, index) => {
      if (y + rowHeight > pageHeight - 50) {
        drawFooter();
        doc.addPage();
        pageNumber++;
        y = margin;
        drawReportHeaderTitle('Location Totals Summary (Cont.)');
        drawLocationSummaryHeader();
      }

      if (index % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y - 11, contentWidth, rowHeight, 'F');
      }

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(15, 23, 42);
      doc.text(String(loc.location).slice(0, 24), margin + 6, y);

      doc.setFont('courier', 'normal');
      doc.setFontSize(7.5);
      doc.text(String(loc.skuCount), margin + 165, y, { align: 'right' });
      doc.text(String(loc.expectedUnits), margin + 218, y, { align: 'right' });
      doc.setFont('courier', 'bold');
      doc.text(String(loc.countedUnits), margin + 270, y, { align: 'right' });

      const unitVarStr =
        loc.unitVariance > 0 ? `+${loc.unitVariance}` : `${loc.unitVariance}`;
      if (loc.unitVariance === 0) {
        doc.setTextColor(5, 150, 105);
      } else if (loc.unitVariance > 0) {
        doc.setTextColor(37, 99, 235);
      } else {
        doc.setTextColor(225, 29, 72);
      }
      doc.text(unitVarStr, margin + 322, y, { align: 'right' });

      doc.setFont('courier', 'normal');
      doc.setTextColor(15, 23, 42);
      doc.text(formatCurrency(loc.expectedVal), margin + 392, y, { align: 'right' });
      doc.setFont('courier', 'bold');
      doc.text(formatCurrency(loc.countedVal), margin + 462, y, { align: 'right' });

      if (Math.abs(loc.varianceVal) < 0.005) {
        doc.setTextColor(5, 150, 105);
      } else if (loc.varianceVal > 0) {
        doc.setTextColor(37, 99, 235);
      } else {
        doc.setTextColor(225, 29, 72);
      }
      doc.text(formatSignedCurrency(loc.varianceVal), margin + 534, y, { align: 'right' });

      y += rowHeight;
    });

    if (y + rowHeight + 8 > pageHeight - 45) {
      drawFooter();
      doc.addPage();
      pageNumber++;
      y = margin;
      drawReportHeaderTitle('Location Totals Summary (Cont.)');
      drawLocationSummaryHeader();
    }
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, y - 8, margin + contentWidth, y - 8);
    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y - 7, contentWidth, 20, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text('GRAND TOTAL (ALL LOCATIONS)', margin + 6, y + 6);

    doc.setFont('courier', 'bold');
    doc.setFontSize(7.5);
    doc.text(String(locationRollupSummary.grandTotal.skuCount), margin + 165, y + 6, {
      align: 'right',
    });
    doc.text(String(locationRollupSummary.grandTotal.expectedUnits), margin + 218, y + 6, {
      align: 'right',
    });
    doc.text(String(locationRollupSummary.grandTotal.countedUnits), margin + 270, y + 6, {
      align: 'right',
    });

    const totalLocVarStr =
      locationRollupSummary.grandTotal.unitVariance > 0
        ? `+${locationRollupSummary.grandTotal.unitVariance}`
        : `${locationRollupSummary.grandTotal.unitVariance}`;
    if (locationRollupSummary.grandTotal.unitVariance === 0) {
      doc.setTextColor(5, 150, 105);
    } else if (locationRollupSummary.grandTotal.unitVariance > 0) {
      doc.setTextColor(37, 99, 235);
    } else {
      doc.setTextColor(225, 29, 72);
    }
    doc.text(totalLocVarStr, margin + 322, y + 6, { align: 'right' });

    doc.setTextColor(15, 23, 42);
    doc.text(formatCurrency(locationRollupSummary.grandTotal.expectedVal), margin + 392, y + 6, {
      align: 'right',
    });
    doc.text(formatCurrency(locationRollupSummary.grandTotal.countedVal), margin + 462, y + 6, {
      align: 'right',
    });

    if (Math.abs(locationRollupSummary.grandTotal.varianceVal) < 0.005) {
      doc.setTextColor(5, 150, 105);
    } else if (locationRollupSummary.grandTotal.varianceVal > 0) {
      doc.setTextColor(37, 99, 235);
    } else {
      doc.setTextColor(225, 29, 72);
    }
    doc.text(
      formatSignedCurrency(locationRollupSummary.grandTotal.varianceVal),
      margin + 534,
      y + 6,
      { align: 'right' }
    );
    y += 28;
  }

  drawFooter();

  // ==========================================================================
  // SECTION 2: ITEM AUDIT PAGES (GROUPED BY CATEGORY A-Z, ITEMS A-Z)
  // ==========================================================================
  doc.addPage();
  pageNumber++;
  y = margin;

  const drawAuditHeader = (isFirstPageOfSection: boolean) => {
    drawReportHeaderTitle('Inventory Audit Report');

    if (isFirstPageOfSection) {
      drawKpiCards([
        { label: 'SKUs Counted', value: `${countedSkus} / ${totalSkus}` },
        { label: 'Expected Units', value: `${totalExpected}` },
        { label: 'Counted Units', value: `${totalCounted}` },
        { label: 'Discrepancies', value: `${discrepancies} (${postingStatusLabel})` },
      ]);
      drawDiscrepancyNoteBanner();
    }

    // Table Column Header Bar (20pt height, generous y += 34 advance so first row is well clear)
    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y, contentWidth, 20, 'F');
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, y + 20, margin + contentWidth, y + 20);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(51, 65, 85);

    doc.text('BARCODE / SKU', margin + 6, y + 13);
    doc.text('VENDOR SKU', margin + 106, y + 13);
    doc.text('PRODUCT NAME', margin + 178, y + 13);
    doc.text('COUNTED LOCATION(S)', margin + 305, y + 13);
    doc.text('EXP', margin + 450, y + 13, { align: 'right' });
    doc.text('CNT', margin + 492, y + 13, { align: 'right' });
    doc.text('VAR', margin + 534, y + 13, { align: 'right' });

    y += 34;
  };

  const drawCategoryGroupHeaderBar = (categoryName: string, skuCount: number) => {
    doc.setFillColor(226, 232, 240);
    doc.rect(margin, y - 12, contentWidth, 18, 'F');
    doc.setDrawColor(148, 163, 184);
    doc.line(margin, y + 6, margin + contentWidth, y + 6);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text(`CATEGORY: ${categoryName.toUpperCase()}`, margin + 6, y);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `${skuCount} ${skuCount === 1 ? 'Product' : 'Products'}`,
      margin + contentWidth - 6,
      y,
      { align: 'right' }
    );

    y += 20;
  };

  drawAuditHeader(true);

  categoryRollups.forEach((group) => {
    // Ensure category header + at least one product row fits on the current page
    if (y + 20 + rowHeight > pageHeight - 45) {
      drawFooter();
      doc.addPage();
      pageNumber++;
      y = margin;
      drawAuditHeader(false);
    }

    drawCategoryGroupHeaderBar(group.category, group.skuCount);

    group.items.forEach((item, index) => {
      const locEntries = getItemCountedLocationEntries(item);
      const wrappedLocLines: string[] = [];
      locEntries.forEach((entry) => {
        const subLines: string[] = doc.splitTextToSize(`${entry.location}: ${entry.qty}`, 122);
        wrappedLocLines.push(...subLines);
      });
      wrappedLocLines.push(`Grand Total: ${item.countedQty}`);
      const itemRowHeight = Math.max(rowHeight, wrappedLocLines.length * 10 + 8);

      if (y + itemRowHeight > pageHeight - 45) {
        drawFooter();
        doc.addPage();
        pageNumber++;
        y = margin;
        drawAuditHeader(false);
        drawCategoryGroupHeaderBar(`${group.category} (Cont.)`, group.skuCount);
      }

      const variance = item.countedQty - item.expectedQty;
      const varianceStr = variance > 0 ? `+${variance}` : `${variance}`;

      if (index % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y - 11, contentWidth, itemRowHeight, 'F');
      }

      doc.setFont('courier', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(15, 23, 42);
      const barcodeStr = String(item.sku || '').slice(0, 16);
      doc.text(barcodeStr, margin + 6, y);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      const vendorStr = String(item.vendorSku || '—').slice(0, 12);
      doc.text(vendorStr, margin + 106, y);

      const nameStr = String(item.name || '').slice(0, 24);
      doc.text(nameStr, margin + 178, y);

      doc.setFontSize(6.5);
      wrappedLocLines.forEach((lineText: string, lineIdx: number) => {
        const isGrandTotalLine = lineIdx === wrappedLocLines.length - 1;
        doc.setFont('helvetica', isGrandTotalLine ? 'bold' : 'normal');
        doc.text(lineText, margin + 305, y + lineIdx * 9.5);
      });

      doc.setFont('courier', 'normal');
      doc.setFontSize(7.5);
      doc.text(String(item.expectedQty), margin + 450, y, { align: 'right' });
      doc.setFont('courier', 'bold');
      doc.text(String(item.countedQty), margin + 492, y, { align: 'right' });

      if (variance === 0) {
        doc.setTextColor(5, 150, 105);
      } else if (variance > 0) {
        doc.setTextColor(37, 99, 235);
      } else {
        doc.setTextColor(225, 29, 72);
      }
      doc.text(varianceStr, margin + 534, y, { align: 'right' });

      y += itemRowHeight;
    });

    // Category Subtotal Row for Item Audit
    if (y + rowHeight + 6 > pageHeight - 45) {
      drawFooter();
      doc.addPage();
      pageNumber++;
      y = margin;
      drawAuditHeader(false);
    }

    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y - 11, contentWidth, rowHeight, 'F');
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, y - 11, margin + contentWidth, y - 11);
    doc.line(margin, y + 7, margin + contentWidth, y + 7);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(30, 41, 59);
    doc.text(
      `Subtotal — ${String(group.category).slice(0, 32)} (${group.skuCount} ${
        group.skuCount === 1 ? 'item' : 'items'
      })`,
      margin + 6,
      y
    );

    doc.setFont('courier', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(15, 23, 42);
    doc.text(String(group.expectedUnits), margin + 450, y, { align: 'right' });
    doc.text(String(group.countedUnits), margin + 492, y, { align: 'right' });

    const groupVarStr =
      group.unitVariance > 0 ? `+${group.unitVariance}` : `${group.unitVariance}`;
    if (group.unitVariance === 0) {
      doc.setTextColor(5, 150, 105);
    } else if (group.unitVariance > 0) {
      doc.setTextColor(37, 99, 235);
    } else {
      doc.setTextColor(225, 29, 72);
    }
    doc.text(groupVarStr, margin + 534, y, { align: 'right' });

    y += rowHeight + 8;
  });

  if (filteredItems.length > 0) {
    if (y + rowHeight + 8 > pageHeight - 45) {
      drawFooter();
      doc.addPage();
      pageNumber++;
      y = margin;
      drawAuditHeader(false);
    }
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, y - 8, margin + contentWidth, y - 8);
    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y - 7, contentWidth, 20, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text(`GRAND TOTAL (${filteredItems.length} ITEMS)`, margin + 6, y + 6);

    doc.setFont('courier', 'bold');
    doc.setFontSize(7.5);
    doc.text(String(scopedExpectedUnits), margin + 450, y + 6, { align: 'right' });
    doc.text(String(scopedCountedUnits), margin + 492, y + 6, { align: 'right' });

    const grandVarStr =
      scopedUnitVariance > 0 ? `+${scopedUnitVariance}` : `${scopedUnitVariance}`;
    if (scopedUnitVariance === 0) {
      doc.setTextColor(5, 150, 105);
    } else if (scopedUnitVariance > 0) {
      doc.setTextColor(37, 99, 235);
    } else {
      doc.setTextColor(225, 29, 72);
    }
    doc.text(grandVarStr, margin + 534, y + 6, { align: 'right' });
    y += 28;
  } else {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text('No items match the selected export criteria.', margin + 6, y + 6);
    y += 24;
  }

  drawFooter();

  // ==========================================================================
  // SECTION 3: INVENTORY VALUE PAGE(S) (GROUPED BY CATEGORY A-Z, ITEMS A-Z)
  // ==========================================================================
  doc.addPage();
  pageNumber++;
  y = margin;

  const drawValuationHeader = (isFirstPageOfSection: boolean) => {
    drawReportHeaderTitle('Inventory Valuation Report');

    if (isFirstPageOfSection) {
      drawKpiCards([
        { label: 'Expected Value', value: formatCurrency(scopedExpectedVal) },
        { label: 'Counted Value', value: formatCurrency(scopedCountedVal) },
        { label: 'Value Variance', value: formatSignedCurrency(scopedVarianceVal) },
        { label: 'Valued SKUs', value: `${valuedSkusCount} / ${filteredItems.length}` },
      ]);
    }

    // Table Column Header Bar (20pt height, y += 34 advance)
    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y, contentWidth, 20, 'F');
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, y + 20, margin + contentWidth, y + 20);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(51, 65, 85);

    doc.text('BARCODE / SKU', margin + 6, y + 13);
    doc.text('PRODUCT NAME', margin + 110, y + 13);
    doc.text('CATEGORY', margin + 258, y + 13);
    doc.text('UNIT COST', margin + 368, y + 13, { align: 'right' });
    doc.text('EXP VALUE', margin + 424, y + 13, { align: 'right' });
    doc.text('CNT VALUE', margin + 478, y + 13, { align: 'right' });
    doc.text('VAL VAR', margin + 534, y + 13, { align: 'right' });

    y += 34;
  };

  drawValuationHeader(true);

  categoryRollups.forEach((group) => {
    // Ensure category header + at least one valuation row fits on the current page
    if (y + 20 + rowHeight > pageHeight - 50) {
      drawFooter();
      doc.addPage();
      pageNumber++;
      y = margin;
      drawValuationHeader(false);
    }

    drawCategoryGroupHeaderBar(group.category, group.skuCount);

    group.items.forEach((item, index) => {
      if (y + rowHeight > pageHeight - 50) {
        drawFooter();
        doc.addPage();
        pageNumber++;
        y = margin;
        drawValuationHeader(false);
        drawCategoryGroupHeaderBar(`${group.category} (Cont.)`, group.skuCount);
      }

      const cost = item.cost || 0;
      const expVal = item.expectedQty * cost;
      const cntVal = item.countedQty * cost;
      const valVar = cntVal - expVal;

      if (index % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y - 11, contentWidth, rowHeight, 'F');
      }

      doc.setFont('courier', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(15, 23, 42);
      doc.text(String(item.sku || '').slice(0, 17), margin + 6, y);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.text(String(item.name || '').slice(0, 28), margin + 110, y);
      doc.text(String(item.category || 'Uncategorized').slice(0, 16), margin + 258, y);

      doc.setFont('courier', 'normal');
      doc.text(formatCurrency(cost), margin + 368, y, { align: 'right' });
      doc.text(formatCurrency(expVal), margin + 424, y, { align: 'right' });
      doc.setFont('courier', 'bold');
      doc.text(formatCurrency(cntVal), margin + 478, y, { align: 'right' });

      if (Math.abs(valVar) < 0.005) {
        doc.setTextColor(5, 150, 105);
      } else if (valVar > 0) {
        doc.setTextColor(37, 99, 235);
      } else {
        doc.setTextColor(225, 29, 72);
      }
      doc.text(formatSignedCurrency(valVar), margin + 534, y, { align: 'right' });

      y += rowHeight;
    });

    // Category Subtotal Row for Valuation
    if (y + rowHeight + 6 > pageHeight - 50) {
      drawFooter();
      doc.addPage();
      pageNumber++;
      y = margin;
      drawValuationHeader(false);
    }

    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y - 11, contentWidth, rowHeight, 'F');
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, y - 11, margin + contentWidth, y - 11);
    doc.line(margin, y + 7, margin + contentWidth, y + 7);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(30, 41, 59);
    doc.text(
      `Subtotal — ${String(group.category).slice(0, 32)} (${group.skuCount} ${
        group.skuCount === 1 ? 'item' : 'items'
      })`,
      margin + 6,
      y
    );

    doc.setFont('courier', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(15, 23, 42);
    doc.text(formatCurrency(group.expectedVal), margin + 424, y, { align: 'right' });
    doc.text(formatCurrency(group.countedVal), margin + 478, y, { align: 'right' });

    if (Math.abs(group.varianceVal) < 0.005) {
      doc.setTextColor(5, 150, 105);
    } else if (group.varianceVal > 0) {
      doc.setTextColor(37, 99, 235);
    } else {
      doc.setTextColor(225, 29, 72);
    }
    doc.text(formatSignedCurrency(group.varianceVal), margin + 534, y, { align: 'right' });

    y += rowHeight + 8;
  });

  if (filteredItems.length > 0) {
    if (y + rowHeight + 8 > pageHeight - 45) {
      drawFooter();
      doc.addPage();
      pageNumber++;
      y = margin;
      drawValuationHeader(false);
    }
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, y - 8, margin + contentWidth, y - 8);
    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y - 7, contentWidth, 20, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text('TOTAL INVENTORY VALUATION', margin + 6, y + 6);

    doc.setFont('courier', 'bold');
    doc.text(formatCurrency(scopedExpectedVal), margin + 424, y + 6, { align: 'right' });
    doc.text(formatCurrency(scopedCountedVal), margin + 478, y + 6, { align: 'right' });

    if (Math.abs(scopedVarianceVal) < 0.005) {
      doc.setTextColor(5, 150, 105);
    } else if (scopedVarianceVal > 0) {
      doc.setTextColor(37, 99, 235);
    } else {
      doc.setTextColor(225, 29, 72);
    }
    doc.text(formatSignedCurrency(scopedVarianceVal), margin + 534, y + 6, { align: 'right' });
    y += 24;
  } else {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text('No items match the selected export criteria.', margin + 6, y + 6);
    y += 24;
  }

  // Auditor / Counter Sign-Off Block at the bottom of the report
  if (y + 68 > pageHeight - 45) {
    drawFooter();
    doc.addPage();
    pageNumber++;
    y = margin + 10;
  } else {
    y += 12;
  }

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(margin, y, contentWidth, 56, 4, 4, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text('AUDITOR / COUNTER SIGN-OFF', margin + 10, y + 14);

  const colW = (contentWidth - 40) / 3;
  const col1X = margin + 10;
  const col2X = col1X + colW + 10;
  const col3X = col2X + colW + 10;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text(
    `Counted By: ${effectiveCounter || '_______________________'}`,
    col1X,
    y + 32
  );
  doc.text('Approved By: _______________________', col2X, y + 32);
  doc.text(`Date: ${new Date().toLocaleDateString()}`, col3X, y + 32);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(100, 116, 139);
  doc.text('Counter / Auditor Name', col1X, y + 46);
  doc.text('Supervisor Signature', col2X, y + 46);
  doc.text('Audit Sign-Off Date', col3X, y + 46);

  drawFooter();

  return doc.output('blob');
}

export function downloadPdfFile(
  sessionName: string,
  items: InventoryItem[],
  filename: string,
  format: ExportScope = 'full_audit',
  counterName?: string,
  isPosted?: boolean,
  postedAt?: string
) {
  const safeName = filename.replace(/\.(pdf|csv|xlsx|xls)$/i, '') + '.pdf';
  const blob = exportToPdfBlob(
    sessionName,
    items,
    format,
    counterName,
    isPosted,
    postedAt,
    safeName
  );
  triggerBrowserDownload(blob, safeName);
}

/**
 * Generates and prints a clean, high-contrast HTML audit sign-off report using an isolated print iframe
 */
export function printInventoryReport(
  sessionName: string,
  items: InventoryItem[],
  format: 'full_audit' | 'discrepancies' | 'simple_barcode_count' = 'full_audit',
  counterName?: string,
  isPosted?: boolean,
  postedAt?: string,
  filename?: string
) {
  const brandName = getEffectiveCompanyName();
  const brandPrefix = getEffectiveBrandPrefix();
  const companyAddress = getCompanyAddress();
  const effectiveCounter =
    (counterName !== undefined ? counterName.trim() : getCounterName()) || '';
  const postingStatusLabel = isPosted ? 'Posted' : 'Not Posted';
  const cleanPrintFileName = (
    (filename && filename.trim()) ||
    buildExportedCountsFileName(effectiveCounter || undefined, postedAt)
  ).replace(/\.(pdf|csv|xlsx|xls|html)$/i, '');

  const filteredItems =
    format === 'discrepancies'
      ? items.filter((item) => item.countedQty !== item.expectedQty)
      : items;

  const totalSkus = items.length;
  const countedSkus = items.filter(
    (i) => i.countedQty > 0 || (i.countedQty === 0 && i.lastScannedAt)
  ).length;
  const totalExpected = items.reduce((acc, i) => acc + i.expectedQty, 0);
  const totalCounted = items.reduce((acc, i) => acc + i.countedQty, 0);
  const discrepancies = items.filter((i) => i.countedQty !== i.expectedQty).length;
  const overItemsCount = items.filter((i) => i.countedQty > i.expectedQty).length;
  const underItemsCount = items.filter((i) => i.countedQty < i.expectedQty).length;

  const scopedExpectedUnits = filteredItems.reduce((acc, i) => acc + i.expectedQty, 0);
  const scopedCountedUnits = filteredItems.reduce((acc, i) => acc + i.countedQty, 0);
  const scopedExpectedVal = filteredItems.reduce(
    (acc, i) => acc + i.expectedQty * (i.cost || 0),
    0
  );
  const scopedCountedVal = filteredItems.reduce(
    (acc, i) => acc + i.countedQty * (i.cost || 0),
    0
  );
  const scopedVarianceVal = scopedCountedVal - scopedExpectedVal;

  // Alphabetical category groups (A-Z with Uncategorized last) and alphabetical products within each category
  const categoryRollups = groupAndSortItemsByCategory(filteredItems);

  const escapeHtml = (str: string | number | undefined) =>
    String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const formatSignedDollars = (val: number) => {
    if (Math.abs(val) < 0.005) return '$0.00';
    return val > 0 ? `+$${val.toFixed(2)}` : `-$${Math.abs(val).toFixed(2)}`;
  };

  const rowsHtml = categoryRollups
    .map((group) => {
      const colSpan = format === 'simple_barcode_count' ? 5 : 9;
      const headerRow = `<tr style="background:#e2e8f0;font-weight:800;">
        <td colspan="${colSpan}" style="padding:7px 8px;color:#0f172a;font-size:11px;letter-spacing:0.03em;">
          CATEGORY: ${escapeHtml(group.category.toUpperCase())} (${group.skuCount} ${
            group.skuCount === 1 ? 'Product' : 'Products'
          })
        </td>
      </tr>`;

      const itemRows = group.items
        .map((item) => {
          const variance = item.countedQty - item.expectedQty;
          const varianceStr = variance > 0 ? `+${variance}` : `${variance}`;
          const varianceColor =
            variance === 0 ? '#059669' : variance > 0 ? '#2563eb' : '#e11d48';
          const discrepancyNote =
            variance !== 0
              ? isPosted
                ? `Posted Discrepancy (${varianceStr})`
                : `Not Posted Discrepancy (${varianceStr})`
              : `${postingStatusLabel} — Matched`;
          const locEntries = getItemCountedLocationEntries(item);
          const countedLocationsHtml =
            locEntries
              .map(
                (entry) =>
                  `<div style="line-height:1.35;">${escapeHtml(entry.location)}: <strong>${entry.qty}</strong></div>`
              )
              .join('') +
            `<div style="line-height:1.35;margin-top:2px;font-weight:800;color:#0f172a;">Grand Total: ${item.countedQty}</div>`;

          if (format === 'simple_barcode_count') {
            return `<tr>
              <td style="font-family:monospace;font-weight:700;">${escapeHtml(item.sku)}</td>
              <td style="font-family:monospace;">${escapeHtml(item.vendorSku || '—')}</td>
              <td>${countedLocationsHtml}</td>
              <td style="text-align:right;font-family:monospace;font-weight:700;">${item.countedQty}</td>
              <td>${escapeHtml(postingStatusLabel)}</td>
            </tr>`;
          }

          return `<tr>
            <td style="font-family:monospace;font-weight:700;">${escapeHtml(item.sku)}</td>
            <td style="font-family:monospace;">${escapeHtml(item.vendorSku || '—')}</td>
            <td>${escapeHtml(item.name)}</td>
            <td>${escapeHtml(item.category || 'Uncategorized')}</td>
            <td>${countedLocationsHtml}</td>
            <td style="text-align:right;font-family:monospace;">${item.expectedQty}</td>
            <td style="text-align:right;font-family:monospace;font-weight:700;">${item.countedQty}</td>
            <td style="text-align:right;font-family:monospace;font-weight:700;color:${varianceColor};">${varianceStr}</td>
            <td>${escapeHtml(discrepancyNote)}</td>
          </tr>`;
        })
        .join('');

      const groupVarStr =
        group.unitVariance > 0 ? `+${group.unitVariance}` : `${group.unitVariance}`;
      const groupVarColor =
        group.unitVariance === 0 ? '#059669' : group.unitVariance > 0 ? '#2563eb' : '#e11d48';

      const subtotalRow =
        format === 'simple_barcode_count'
          ? `<tr style="background:#f1f5f9;font-weight:700;">
              <td colspan="3">Subtotal — ${escapeHtml(group.category)} (${group.skuCount} ${
                group.skuCount === 1 ? 'item' : 'items'
              })</td>
              <td style="text-align:right;font-family:monospace;font-weight:800;">${group.countedUnits}</td>
              <td></td>
            </tr>`
          : `<tr style="background:#f1f5f9;font-weight:700;">
              <td colspan="5">Subtotal — ${escapeHtml(group.category)} (${group.skuCount} ${
                group.skuCount === 1 ? 'item' : 'items'
              })</td>
              <td style="text-align:right;font-family:monospace;font-weight:800;">${group.expectedUnits}</td>
              <td style="text-align:right;font-family:monospace;font-weight:800;">${group.countedUnits}</td>
              <td style="text-align:right;font-family:monospace;font-weight:800;color:${groupVarColor};">${groupVarStr}</td>
              <td></td>
            </tr>`;

      return `${headerRow}${itemRows}${subtotalRow}`;
    })
    .join('');

  const grandUnitVar = scopedCountedUnits - scopedExpectedUnits;
  const grandUnitVarStr = grandUnitVar > 0 ? `+${grandUnitVar}` : `${grandUnitVar}`;
  const grandUnitVarColor =
    grandUnitVar === 0 ? '#059669' : grandUnitVar > 0 ? '#2563eb' : '#e11d48';

  const grandTotalAuditRowHtml =
    format === 'simple_barcode_count'
      ? `<tr style="background:#e2e8f0;font-weight:800;">
          <td colspan="3">GRAND TOTAL (${filteredItems.length} Items)</td>
          <td style="text-align:right;font-family:monospace;font-weight:800;">${scopedCountedUnits}</td>
          <td></td>
        </tr>`
      : `<tr style="background:#e2e8f0;font-weight:800;">
          <td colspan="5">GRAND TOTAL (${filteredItems.length} Items)</td>
          <td style="text-align:right;font-family:monospace;font-weight:800;">${scopedExpectedUnits}</td>
          <td style="text-align:right;font-family:monospace;font-weight:800;">${scopedCountedUnits}</td>
          <td style="text-align:right;font-family:monospace;font-weight:800;color:${grandUnitVarColor};">${grandUnitVarStr}</td>
          <td></td>
        </tr>`;

  const valuationRowsHtml = categoryRollups
    .map((group) => {
      const headerRow = `<tr style="background:#e2e8f0;font-weight:800;">
        <td colspan="7" style="padding:7px 8px;color:#0f172a;font-size:11px;letter-spacing:0.03em;">
          CATEGORY: ${escapeHtml(group.category.toUpperCase())} (${group.skuCount} ${
            group.skuCount === 1 ? 'Product' : 'Products'
          })
        </td>
      </tr>`;

      const itemRows = group.items
        .map((item) => {
          const cost = item.cost || 0;
          const expVal = item.expectedQty * cost;
          const cntVal = item.countedQty * cost;
          const valVar = cntVal - expVal;
          const varColor =
            Math.abs(valVar) < 0.005 ? '#059669' : valVar > 0 ? '#2563eb' : '#e11d48';
          return `<tr>
            <td style="font-family:monospace;font-weight:700;">${escapeHtml(item.sku)}</td>
            <td>${escapeHtml(item.name)}</td>
            <td>${escapeHtml(item.category || 'Uncategorized')}</td>
            <td style="text-align:right;font-family:monospace;">$${cost.toFixed(2)}</td>
            <td style="text-align:right;font-family:monospace;">$${expVal.toFixed(2)}</td>
            <td style="text-align:right;font-family:monospace;font-weight:700;">$${cntVal.toFixed(2)}</td>
            <td style="text-align:right;font-family:monospace;font-weight:700;color:${varColor};">${formatSignedDollars(valVar)}</td>
          </tr>`;
        })
        .join('');

      const groupValColor =
        Math.abs(group.varianceVal) < 0.005
          ? '#059669'
          : group.varianceVal > 0
          ? '#2563eb'
          : '#e11d48';

      const subtotalRow = `<tr style="background:#f1f5f9;font-weight:700;">
        <td colspan="4">Subtotal — ${escapeHtml(group.category)} (${group.skuCount} ${
          group.skuCount === 1 ? 'item' : 'items'
        })</td>
        <td style="text-align:right;font-family:monospace;font-weight:800;">$${group.expectedVal.toFixed(2)}</td>
        <td style="text-align:right;font-family:monospace;font-weight:800;">$${group.countedVal.toFixed(2)}</td>
        <td style="text-align:right;font-family:monospace;font-weight:800;color:${groupValColor};">${formatSignedDollars(group.varianceVal)}</td>
      </tr>`;

      return `${headerRow}${itemRows}${subtotalRow}`;
    })
    .join('');

  const categoryRowsHtml = categoryRollups
    .map((cat) => {
      const unitVarStr = cat.unitVariance > 0 ? `+${cat.unitVariance}` : `${cat.unitVariance}`;
      const unitColor =
        cat.unitVariance === 0 ? '#059669' : cat.unitVariance > 0 ? '#2563eb' : '#e11d48';
      const valColor =
        Math.abs(cat.varianceVal) < 0.005 ? '#059669' : cat.varianceVal > 0 ? '#2563eb' : '#e11d48';
      return `<tr>
        <td style="font-weight:700;">${escapeHtml(cat.category)}</td>
        <td style="text-align:right;font-family:monospace;">${cat.skuCount}</td>
        <td style="text-align:right;font-family:monospace;">${cat.expectedUnits}</td>
        <td style="text-align:right;font-family:monospace;font-weight:700;">${cat.countedUnits}</td>
        <td style="text-align:right;font-family:monospace;font-weight:700;color:${unitColor};">${unitVarStr}</td>
        <td style="text-align:right;font-family:monospace;">$${cat.expectedVal.toFixed(2)}</td>
        <td style="text-align:right;font-family:monospace;font-weight:700;">$${cat.countedVal.toFixed(2)}</td>
        <td style="text-align:right;font-family:monospace;font-weight:700;color:${valColor};">${formatSignedDollars(cat.varianceVal)}</td>
      </tr>`;
    })
    .join('');

  const locationRollupSummary = buildCountedLocationRollups(filteredItems);
  const locationRowsHtml = locationRollupSummary.rollups
    .map((loc) => {
      const unitVarStr = loc.unitVariance > 0 ? `+${loc.unitVariance}` : `${loc.unitVariance}`;
      const unitColor =
        loc.unitVariance === 0 ? '#059669' : loc.unitVariance > 0 ? '#2563eb' : '#e11d48';
      const valColor =
        Math.abs(loc.varianceVal) < 0.005 ? '#059669' : loc.varianceVal > 0 ? '#2563eb' : '#e11d48';
      return `<tr>
        <td style="font-weight:700;">${escapeHtml(loc.location)}</td>
        <td style="text-align:right;font-family:monospace;">${loc.skuCount}</td>
        <td style="text-align:right;font-family:monospace;">${loc.expectedUnits}</td>
        <td style="text-align:right;font-family:monospace;font-weight:700;">${loc.countedUnits}</td>
        <td style="text-align:right;font-family:monospace;font-weight:700;color:${unitColor};">${unitVarStr}</td>
        <td style="text-align:right;font-family:monospace;">$${loc.expectedVal.toFixed(2)}</td>
        <td style="text-align:right;font-family:monospace;font-weight:700;">$${loc.countedVal.toFixed(2)}</td>
        <td style="text-align:right;font-family:monospace;font-weight:700;color:${valColor};">${formatSignedDollars(loc.varianceVal)}</td>
      </tr>`;
    })
    .join('');

  const locGrandVar = locationRollupSummary.grandTotal.unitVariance;
  const locGrandVarStr = locGrandVar > 0 ? `+${locGrandVar}` : `${locGrandVar}`;
  const locGrandUnitColor =
    locGrandVar === 0 ? '#059669' : locGrandVar > 0 ? '#2563eb' : '#e11d48';
  const locGrandValColor =
    Math.abs(locationRollupSummary.grandTotal.varianceVal) < 0.005
      ? '#059669'
      : locationRollupSummary.grandTotal.varianceVal > 0
      ? '#2563eb'
      : '#e11d48';

  const locationGrandTotalRowHtml = `<tr style="background:#e2e8f0;font-weight:800;">
    <td>GRAND TOTAL (ALL LOCATIONS)</td>
    <td style="text-align:right;font-family:monospace;">${locationRollupSummary.grandTotal.skuCount}</td>
    <td style="text-align:right;font-family:monospace;">${locationRollupSummary.grandTotal.expectedUnits}</td>
    <td style="text-align:right;font-family:monospace;font-weight:800;">${locationRollupSummary.grandTotal.countedUnits}</td>
    <td style="text-align:right;font-family:monospace;font-weight:800;color:${locGrandUnitColor};">${locGrandVarStr}</td>
    <td style="text-align:right;font-family:monospace;">$${locationRollupSummary.grandTotal.expectedVal.toFixed(2)}</td>
    <td style="text-align:right;font-family:monospace;font-weight:800;">$${locationRollupSummary.grandTotal.countedVal.toFixed(2)}</td>
    <td style="text-align:right;font-family:monospace;font-weight:800;color:${locGrandValColor};">${formatSignedDollars(locationRollupSummary.grandTotal.varianceVal)}</td>
  </tr>`;

  const addressHtml = companyAddress
    ? `<div class="brand-address">${escapeHtml(companyAddress)}</div>`
    : '';

  const discrepancyBannerHtml =
    isPosted && discrepancies > 0
      ? `<div style="margin-bottom:16px;padding:10px 12px;border-radius:8px;background:#fffbeb;border:1px solid #f59e0b;color:#92400e;font-size:11px;">
          <strong>FINALIZED COUNT (POSTED) — DISCREPANCIES NOTED:</strong> ${discrepancies} item(s) had discrepancies at posting (+${overItemsCount} Over, -${underItemsCount} Under). Stock quantities were updated${postedAt ? ` on ${escapeHtml(new Date(postedAt).toLocaleString())}` : ''}.
        </div>`
      : isPosted
      ? `<div style="margin-bottom:16px;padding:10px 12px;border-radius:8px;background:#ecfdf5;border:1px solid #10b981;color:#065f46;font-size:11px;">
          <strong>FINALIZED COUNT (POSTED):</strong> Count finalized with 0 discrepancies.
        </div>`
      : `<div style="margin-bottom:16px;padding:10px 12px;border-radius:8px;background:#f8fafc;border:1px solid #cbd5e1;color:#334155;font-size:11px;">
          <strong>COUNT STATUS: NOT POSTED</strong> — ${discrepancies > 0 ? `${discrepancies} discrepancy SKU(s) noted (+${overItemsCount} Over, -${underItemsCount} Under).` : 'No discrepancies detected.'} Count has not yet been finalized into stock.
        </div>`;

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(cleanPrintFileName)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 24px; font-size: 12px; }
    .header-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 4px; }
    h1 { font-size: 20px; margin: 0; }
    .status-badge { padding: 4px 10px; border-radius: 6px; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.04em; ${
      isPosted
        ? 'background: #d1fae5; color: #065f46; border: 1px solid #10b981;'
        : 'background: #fef3c7; color: #92400e; border: 1px solid #f59e0b;'
    } }
    .brand-address { color: #334155; font-size: 12px; font-weight: 600; margin: 0 0 6px 0; }
    .page-break { page-break-before: always; padding-top: 12px; }
    .meta { color: #475569; margin-bottom: 14px; font-size: 11px; }
    .kpis { display: flex; gap: 16px; margin-bottom: 16px; padding: 12px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; }
    .kpi { flex: 1; }
    .kpi-label { font-size: 10px; text-transform: uppercase; color: #64748b; font-weight: 700; }
    .kpi-val { font-size: 16px; font-weight: 800; font-family: monospace; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; }
    th, td { border: 1px solid #cbd5e1; padding: 8px 8px; text-align: left; font-size: 11px; }
    th { background: #f1f5f9; font-weight: 700; text-transform: uppercase; font-size: 10px; color: #334155; }
    tr:nth-child(even) { background: #f8fafc; }
    .signoff { margin-top: 36px; display: flex; gap: 32px; page-break-inside: avoid; }
    .sig-line { flex: 1; border-top: 1px solid #475569; padding-top: 6px; font-size: 11px; color: #475569; }
  </style>
</head>
<body>
  <div class="header-row">
    <h1>${escapeHtml(brandName)} Category &amp; Location Totals Summary</h1>
    <span class="status-badge">Status: ${escapeHtml(postingStatusLabel)}</span>
  </div>
  ${addressHtml}
  <div class="meta">Session: <strong>${escapeHtml(sessionName)}</strong> &bull; Posting Status: <strong>${escapeHtml(postingStatusLabel)}</strong> &bull; Counter: <strong>${escapeHtml(effectiveCounter || 'Not Specified')}</strong> &bull; Generated: ${escapeHtml(new Date().toLocaleString())} &bull; Department &amp; Location Rollup</div>
  <div class="kpis">
    <div class="kpi"><div class="kpi-label">Categories / Locations</div><div class="kpi-val">${categoryRollups.length} / ${locationRollupSummary.rollups.length}</div></div>
    <div class="kpi"><div class="kpi-label">Total SKUs</div><div class="kpi-val">${filteredItems.length}</div></div>
    <div class="kpi"><div class="kpi-label">Counted / Exp Qty</div><div class="kpi-val">${scopedCountedUnits} / ${scopedExpectedUnits}</div></div>
    <div class="kpi"><div class="kpi-label">Total Counted Value</div><div class="kpi-val">$${scopedCountedVal.toFixed(2)}</div></div>
  </div>
  ${discrepancyBannerHtml}
  <table>
    <thead>
      <tr><th>Category</th><th style="text-align:right;">SKUs</th><th style="text-align:right;">Exp Qty</th><th style="text-align:right;">Cnt Qty</th><th style="text-align:right;">Qty Var</th><th style="text-align:right;">Exp Value</th><th style="text-align:right;">Cnt Value</th><th style="text-align:right;">Val Variance</th></tr>
    </thead>
    <tbody>${categoryRowsHtml}${locationGrandTotalRowHtml.replace('GRAND TOTAL (ALL LOCATIONS)', 'ALL CATEGORIES TOTAL')}</tbody>
  </table>

  <h2 style="font-size:15px;margin:20px 0 6px 0;">Counted Totals by Location &amp; Grand Total</h2>
  <table>
    <thead>
      <tr><th>Location</th><th style="text-align:right;">SKUs</th><th style="text-align:right;">Exp Qty</th><th style="text-align:right;">Cnt Qty</th><th style="text-align:right;">Qty Var</th><th style="text-align:right;">Exp Value</th><th style="text-align:right;">Cnt Value</th><th style="text-align:right;">Val Variance</th></tr>
    </thead>
    <tbody>${locationRowsHtml}${locationGrandTotalRowHtml}</tbody>
  </table>

  <div class="page-break">
    <div class="header-row">
      <h1>${escapeHtml(brandName)} Inventory Audit Report</h1>
      <span class="status-badge">Status: ${escapeHtml(postingStatusLabel)}</span>
    </div>
    ${addressHtml}
    <div class="meta">Session: <strong>${escapeHtml(sessionName)}</strong> &bull; Posting Status: <strong>${escapeHtml(postingStatusLabel)}</strong> &bull; Counter: <strong>${escapeHtml(effectiveCounter || 'Not Specified')}</strong> &bull; Generated: ${escapeHtml(new Date().toLocaleString())} &bull; Report Mode: ${escapeHtml(format.replace(/_/g, ' ').toUpperCase())}</div>
    <div class="kpis">
      <div class="kpi"><div class="kpi-label">Posting Status</div><div class="kpi-val">${escapeHtml(postingStatusLabel)}</div></div>
      <div class="kpi"><div class="kpi-label">SKUs Counted</div><div class="kpi-val">${countedSkus} / ${totalSkus}</div></div>
      <div class="kpi"><div class="kpi-label">Counted / Exp Units</div><div class="kpi-val">${totalCounted} / ${totalExpected}</div></div>
      <div class="kpi"><div class="kpi-label">Discrepancies</div><div class="kpi-val">${discrepancies}</div></div>
    </div>
    ${discrepancyBannerHtml}
    <table>
      <thead>
        ${
          format === 'simple_barcode_count'
            ? '<tr><th>Barcode / SKU</th><th>Vendor SKU</th><th>Counted Location(s)</th><th style="text-align:right;">Counted Qty</th><th>Posting Status</th></tr>'
            : '<tr><th>Barcode / SKU</th><th>Vendor SKU</th><th>Product Name</th><th>Category</th><th>Counted Location(s)</th><th style="text-align:right;">Expected</th><th style="text-align:right;">Counted</th><th style="text-align:right;">Variance</th><th>Discrepancy / Status Note</th></tr>'
        }
      </thead>
      <tbody>${rowsHtml}${grandTotalAuditRowHtml}</tbody>
    </table>
  </div>

  <div class="page-break">
    <div class="header-row">
      <h1>${escapeHtml(brandName)} Inventory Valuation Report</h1>
      <span class="status-badge">Status: ${escapeHtml(postingStatusLabel)}</span>
    </div>
    ${addressHtml}
    <div class="meta">Session: <strong>${escapeHtml(sessionName)}</strong> &bull; Posting Status: <strong>${escapeHtml(postingStatusLabel)}</strong> &bull; Counter: <strong>${escapeHtml(effectiveCounter || 'Not Specified')}</strong> &bull; Financial Valuation Breakdown</div>
    <div class="kpis">
      <div class="kpi"><div class="kpi-label">Expected Value</div><div class="kpi-val">$${scopedExpectedVal.toFixed(2)}</div></div>
      <div class="kpi"><div class="kpi-label">Counted Value</div><div class="kpi-val">$${scopedCountedVal.toFixed(2)}</div></div>
      <div class="kpi"><div class="kpi-label">Value Variance</div><div class="kpi-val">${formatSignedDollars(scopedVarianceVal)}</div></div>
      <div class="kpi"><div class="kpi-label">Items</div><div class="kpi-val">${filteredItems.length} SKUs</div></div>
    </div>
    <table>
      <thead>
        <tr><th>Barcode / SKU</th><th>Product Name</th><th>Category</th><th style="text-align:right;">Unit Cost</th><th style="text-align:right;">Exp Value</th><th style="text-align:right;">Cnt Value</th><th style="text-align:right;">Val Variance</th></tr>
      </thead>
      <tbody>${valuationRowsHtml}</tbody>
    </table>
    <div class="signoff">
      <div class="sig-line"><strong>Counted By:</strong> ${escapeHtml(effectiveCounter || '______________________')}<br/>Auditor / Counter Signature</div>
      <div class="sig-line"><strong>Posting Status:</strong> ${escapeHtml(postingStatusLabel)}<br/>Supervisor Approval</div>
      <div class="sig-line"><strong>Date:</strong> ${escapeHtml(new Date().toLocaleDateString())}<br/>Audit Sign-Off Date</div>
    </div>
  </div>
</body>
</html>`;

  // On the installed Android APK, ExportModal already calls downloadPdfFile (which opens the native Android Share/Print sheet with the vector PDF).
  if (isNativeAndroidApk()) {
    return;
  }

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow?.document;
  if (doc && iframe.contentWindow) {
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      const previousDocTitle = document.title;
      try {
        document.title = cleanPrintFileName;
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch {
        const htmlBlob = new Blob([html], { type: 'text/html;charset=utf-8;' });
        triggerBrowserDownload(htmlBlob, `${cleanPrintFileName || `${brandPrefix}_Report_${sessionName.replace(/[^a-zA-Z0-9]/g, '_')}`}.html`);
      } finally {
        setTimeout(() => {
          document.title = previousDocTitle;
        }, 1500);
      }
      setTimeout(() => {
        if (document.body.contains(iframe)) {
          document.body.removeChild(iframe);
        }
      }, 60000);
    }, 250);
  } else {
    const htmlBlob = new Blob([html], { type: 'text/html;charset=utf-8;' });
    triggerBrowserDownload(htmlBlob, `${cleanPrintFileName || `${brandPrefix}_Report_${sessionName.replace(/[^a-zA-Z0-9]/g, '_')}`}.html`);
  }
}

export interface QuantityColumnMapping {
  skuCol: number;
  vendorSkuCol?: number;
  qtyCol: number;
  nameCol?: number;
  isExpectedTargetHint?: boolean;
}

/**
 * Normalizes barcode string, stripping outer quotes, trimming spaces,
 * and unpacking scientific notation (e.g. 1.2000000133E+11 from Excel) into full digit string.
 */
export function cleanBarcodeValue(raw: string): string {
  if (!raw) return '';
  const trimmed = raw.trim().replace(/^["']|["']$/g, '');
  if (/^[0-9]+(\.[0-9]+)?[eE]\+[0-9]+$/.test(trimmed)) {
    try {
      const num = Number(trimmed);
      if (!isNaN(num)) return BigInt(Math.round(num)).toString();
    } catch {
      // keep trimmed
    }
  }
  return trimmed;
}

/**
 * Safely parses an uploaded quantity cell without concatenating unrelated numbers or misinterpreting trailing minus / accounting parentheses.
 */
export function parseUploadedQuantity(raw: string | number | undefined | null): number {
  if (raw === undefined || raw === null) return 0;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Math.max(0, raw) : 0;
  }
  const str = String(raw).trim();
  if (!str) return 0;

  // Accounting parentheses e.g. "(5)" or "(12.50)" -> negative -> clamp to 0
  if (/^\(\s*[\d,.]+\s*\)$/.test(str)) {
    return 0;
  }
  // Trailing minus e.g. "5-" or "12.00-" (MicroBiz negative stock format) -> negative -> clamp to 0
  if (/^[\d,.]+\s*-\s*$/.test(str)) {
    return 0;
  }

  // Strip thousand separators (e.g. "1,250" -> "1250")
  const withoutThousandCommas = str.replace(/(\d),(?=\d{3}(?:\D|$))/g, '$1');

  // Extract first signed number token so "12 pcs (6 pack)" parses as 12 instead of 126
  const match = withoutThousandCommas.match(/[-+]?\d+(?:\.\d+)?/);
  if (!match) return 0;

  const parsed = parseFloat(match[0]);
  if (isNaN(parsed)) return 0;
  return Math.max(0, parsed);
}

/**
 * Auto-detects Barcode/SKU, Vendor SKU, Quantity, and Description/Product Name columns from headers
 */
export function guessQuantityColumnMapping(headers: string[]): QuantityColumnMapping {
  const norm = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));

  const findCol = (patterns: string[], excludeIndices: number[] = []): number => {
    // Pass 1: exact match on normalized header
    for (const pat of patterns) {
      const idx = norm.findIndex(
        (h, i) => !excludeIndices.includes(i) && h === pat
      );
      if (idx !== -1) return idx;
    }
    // Pass 2: substring match on normalized header
    for (const pat of patterns) {
      const idx = norm.findIndex(
        (h, i) => !excludeIndices.includes(i) && h.includes(pat)
      );
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const vendorSkuCol = findCol([
    'vendorsku',
    'vendorcode',
    'vendorpart',
    'vendoritem',
    'suppliersku',
    'suppliercode',
    'mfgsku',
    'mpn',
    'mfgpart',
    'partnumber',
    'partno',
    'vendorid',
    'vpart',
    'vendpart',
  ]);

  const skuCol = findCol(
    [
      'barcode',
      'upc',
      'ean',
      'sku',
      'prodnum',
      'partnum',
      'alternate',
      'altsku',
      'itemcode',
      'productcode',
      'code',
      'gtin',
      'id',
      'itemid',
      'productid',
    ],
    vendorSkuCol !== -1 ? [vendorSkuCol] : []
  );

  // Exclude non-stock numeric columns (like Case Pack, Min Stock, On Order) from being mistaken for the main Quantity column
  const nonStockQtyCols = norm
    .map((h, i) => ({ h, i }))
    .filter(({ h }) =>
      [
        'unitspercase',
        'itemspercase',
        'casepack',
        'qtypercase',
        'caseqty',
        'unitsincase',
        'minstock',
        'minimumstock',
        'minqty',
        'reorderpoint',
        'reorderlevel',
        'onorder',
        'qtyonord',
        'qtyonorder',
      ].some((pat) => h === pat || h.includes(pat))
    )
    .map(({ i }) => i);

  const expectedPatterns = [
    'expected',
    'expectedqty',
    'targetqty',
    'target',
    'book',
    'system',
    'systemqty',
    'forecast',
    'onhand',
    'qoh',
    'qtyonhnd',
    'instock',
  ];
  const hasExpectedHeader = headers.some((h) => {
    const l = h.toLowerCase().replace(/[^a-z0-9]/g, '');
    return expectedPatterns.some((p) => l.includes(p));
  });

  const qtyCol = findCol(
    [
      ...expectedPatterns,
      'qty',
      'quantity',
      'counted',
      'countedqty',
      'count',
      'physical',
      'physicalqty',
      'stock',
      'units',
      'amount',
      'balance',
      'total',
    ],
    [skuCol, vendorSkuCol, ...nonStockQtyCols].filter((idx) => idx !== -1)
  );

  const nameCol = findCol(
    [
      'descr',
      'description',
      'itemdescription',
      'productdescription',
      'itemdesc',
      'proddesc',
      'desc',
      'name',
      'itemname',
      'productname',
      'title',
      'item',
      'product',
    ],
    [skuCol, vendorSkuCol, qtyCol].filter((idx) => idx !== -1)
  );

  const resolvedSkuCol = skuCol !== -1 ? skuCol : vendorSkuCol !== -1 ? vendorSkuCol : 0;
  let resolvedQtyCol = qtyCol !== -1 ? qtyCol : headers.length > 1 ? 1 : 0;
  if (resolvedQtyCol === resolvedSkuCol && headers.length > 1) {
    resolvedQtyCol = resolvedSkuCol === 0 ? 1 : 0;
  }

  const resolvedVendorSkuCol =
    vendorSkuCol !== -1 && vendorSkuCol !== resolvedQtyCol ? vendorSkuCol : undefined;

  let resolvedNameCol =
    nameCol !== -1 && nameCol !== resolvedQtyCol ? nameCol : undefined;

  // If still no nameCol detected and there is another unmapped column in a 3+ column sheet, use it as Description fallback
  if (resolvedNameCol === undefined && headers.length >= 3) {
    const usedCols = new Set(
      [resolvedSkuCol, resolvedQtyCol, resolvedVendorSkuCol].filter(
        (c): c is number => c !== undefined && c >= 0
      )
    );
    const fallbackNameIdx = headers.findIndex((_, idx) => !usedCols.has(idx));
    if (fallbackNameIdx !== -1) {
      resolvedNameCol = fallbackNameIdx;
    }
  }

  return {
    skuCol: resolvedSkuCol,
    vendorSkuCol: resolvedVendorSkuCol,
    qtyCol: resolvedQtyCol,
    nameCol: resolvedNameCol,
    isExpectedTargetHint: hasExpectedHeader,
  };
}

/**
 * Generates an editable CSV template containing all current products with their Barcodes, Vendor SKUs, and Descriptions
 */
export function generateExistingProductsQuantityTemplate(
  items: InventoryItem[],
  targetField: 'counted' | 'expected' = 'counted'
): string {
  const escapeCsv = (val: string | number | undefined | null) => {
    if (val === undefined || val === null) return '""';
    const str = String(val);
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return `"${str}"`;
  };

  const headers = [
    'Barcode / SKU',
    'Alternate Barcodes',
    'Vendor SKU',
    'Product Name / Description',
    targetField === 'counted' ? 'Counted Quantity' : 'Expected Quantity',
    'Current On-Hand',
    'Location',
  ];
  const lines = [headers.join(',')];

  items.forEach((item) => {
    lines.push(
      [
        escapeCsv(item.sku),
        escapeCsv(item.alternateBarcodes?.join(', ') || ''),
        escapeCsv(item.vendorSku || ''),
        escapeCsv(item.name),
        targetField === 'counted' ? item.countedQty : item.expectedQty,
        item.expectedQty,
        escapeCsv(item.location || ''),
      ].join(',')
    );
  });

  return lines.join('\r\n');
}

/**
 * Generates a clean 2-column blank CSV template for quantity uploads
 */
export function generateBlankQuantityTemplate(): string {
  return [
    'Barcode,Quantity',
    '012345678905,25',
    '098765432109,50',
    '112233445566,12',
  ].join('\r\n');
}

/**
 * Generates a realistic sample CSV of quantities for the active items to demo the feature
 */
export function generateSampleQuantityUpdateCsv(items: InventoryItem[]): string {
  const sampleItems = items.length > 0 ? items.slice(0, 12) : [];
  const rows = ['Barcode,Quantity'];
  sampleItems.forEach((item, idx) => {
    const variation = idx % 3 === 0 ? 0 : idx % 2 === 0 ? 3 : -2;
    const simulatedCount = Math.max(0, item.expectedQty + variation);
    rows.push(`${item.sku},${simulatedCount}`);
  });
  return rows.join('\r\n');
}


/**
 * Sample datasets with realistic barcodes (UPC / EAN) for quick testing
 */
export const SAMPLE_DATASETS = {
  retail: {
    name: 'Retail Store (Clothing & Footwear)',
    description: '15 retail apparel items with UPC barcodes, Vendor SKUs, sizes, colors, and bin locations',
    csv: `Barcode,Vendor SKU,Item Name,Category,Location,Expected Qty,Unit Cost
012000000133,VND-TEE-BLK-M,Cotton Crewneck Tee - Black / M,Apparel,Aisle 1 - Bay A,24,14.50
012000000140,VND-TEE-NVY-L,Cotton Crewneck Tee - Navy / L,Apparel,Aisle 1 - Bay A,18,14.50
012000000157,VND-TEE-WHT-S,Cotton Crewneck Tee - White / S,Apparel,Aisle 1 - Bay B,12,14.50
049000050103,VND-DNM-3232,Slim Denim Jeans 32x32 - Dark Wash,Denim,Aisle 2 - Shelf 1,15,45.00
049000050110,VND-DNM-3432,Slim Denim Jeans 34x32 - Dark Wash,Denim,Aisle 2 - Shelf 1,20,45.00
078000082404,VND-HDY-GRY-M,Classic Pullover Hoodie - Heather Grey / M,Outerwear,Aisle 3 - Rack 4,10,38.00
078000082411,VND-HDY-GRY-L,Classic Pullover Hoodie - Heather Grey / L,Outerwear,Aisle 3 - Rack 4,8,38.00
028400070560,VND-RUN-105,Pro Running Shoes Men - Size 10.5,Footwear,Backroom - Wall B,6,85.00
028400070577,VND-RUN-110,Pro Running Shoes Men - Size 11,Footwear,Backroom - Wall B,4,85.00
044000032029,VND-SCK-3PK,Thermal Socks 3-Pack - Black,Accessories,Bin 12,30,8.25
044000032036,VND-BLT-KHK34,Canvas Belt - Khaki / 34,Accessories,Bin 14,16,12.00
037000121111,VND-WND-OLV-L,Waterproof Windbreaker - Olive / L,Outerwear,Aisle 3 - Rack 2,9,62.00
037000121128,VND-LNN-SKY-M,Casual Linen Button-Down - Sky Blue / M,Apparel,Aisle 1 - Bay C,14,29.50
051000123456,VND-BNE-CHR,Wool Blend Beanie - Charcoal,Accessories,Front Display,25,9.50
071100098765,VND-TOT-CNV,Everyday Canvas Tote Bag,Bags,Checkout Stand,40,6.00`,
  },
  grocery: {
    name: 'Grocery & Convenience Store',
    description: '15 everyday supermarket grocery products with UPCs, Vendor SKUs, departments, and prices',
    csv: `Barcode,Vendor SKU,Item Name,Category,Location,Expected Qty,Unit Cost
049000000443,CC-12PK-CL,Coca-Cola Classic 12oz Can 12-Pack,Beverages,Aisle 4 - Bottom,36,6.99
049000000450,CC-12PK-DT,Diet Coke 12oz Can 12-Pack,Beverages,Aisle 4 - Bottom,24,6.99
028400090858,FL-LAYS-8OZ,Lay's Classic Potato Chips 8oz,Snacks,Aisle 2 - Shelf 3,45,3.49
028400090865,FL-DOR-925,Doritos Nacho Cheese 9.25oz,Snacks,Aisle 2 - Shelf 3,40,3.99
044000032142,MDZ-OREO-143,Oreo Original Sandwich Cookies 14.3oz,Bakery/Cookies,Aisle 3 - Mid,32,4.29
037000123894,PG-TIDE-42CT,Tide PODS Laundry Detergent 42ct,Household,Aisle 7 - Rack 2,18,12.99
011110417009,KR-MLK-2PCT,Kroger 2% Reduced Fat Milk 1 Gal,Dairy,Cooler 3,25,3.19
011110820014,KR-EGG-12L,Grade A Large Eggs 12ct,Dairy,Cooler 4,50,2.89
073420000115,GM-HNC-154,Honey Nut Cheerios Cereal 15.4oz,Breakfast,Aisle 1 - Top,22,4.79
078000002402,KDP-DRP-2L,Dr Pepper Soda 2-Liter Bottle,Beverages,Aisle 4 - Endcap,28,2.49
038000359210,KLG-PPT-STR8,Pop-Tarts Frosted Strawberry 8ct,Breakfast,Aisle 1 - Mid,30,2.99
024100106851,KLG-CHZ-7OZ,Cheez-It Original Baked Crackers 7oz,Snacks,Aisle 2 - Shelf 1,26,2.79
041196910759,BTL-EVOO-500,Extra Virgin Olive Oil 500ml,Condiments,Aisle 5 - Top,15,8.99
070074534824,ORG-PB-16CRM,Organic Peanut Butter Creamy 16oz,Pantry,Aisle 5 - Mid,19,4.49
051500255162,JIF-PB-16CRN,Jif Extra Crunchy Peanut Butter 16oz,Pantry,Aisle 5 - Mid,16,3.89`,
  },
  hardware: {
    name: 'Hardware & Warehouse Depot',
    description: '15 tools, fasteners, and warehouse stock items with shelf locations, UPCs, and Vendor SKUs',
    csv: `Barcode,Vendor SKU,Item Name,Category,Location,Expected Qty,Unit Cost
885911321456,DW-DCD771C2,DeWalt 20V Cordless Compact Drill Kit,Power Tools,Aisle 9 - Cage A,8,129.00
885911321463,DW-DCB205-2,DeWalt 20V Max XR 5.0Ah Battery 2-Pack,Power Tools,Aisle 9 - Cage A,14,99.00
045242258901,MW-48-22-6625,Milwaukee 25ft Compact Tape Measure,Hand Tools,Aisle 11 - Peg 4,35,16.97
045242258918,MW-48-22-1502,Milwaukee Fastback Flip Utility Knife,Hand Tools,Aisle 11 - Peg 2,42,12.99
744453001200,GRL-6035180,Gorilla Heavy Duty Duct Tape 35yd,Adhesives,Aisle 8 - Shelf 2,60,8.48
025800014523,WD40-490057,WD-40 Multi-Use Lubricant 12oz Smart Straw,Lubricants,Aisle 8 - Shelf 4,48,6.24
088381559812,MK-XDT131,Makita 18V LXT Brushless Impact Driver,Power Tools,Aisle 9 - Cage B,10,139.00
076174100525,ST-51-621,Stanley 16oz Fiberglass Curved Claw Hammer,Hand Tools,Aisle 11 - Peg 6,22,11.88
037103212855,CR-AC210VS,Crescent 10-Inch Adjustable Wrench,Hand Tools,Aisle 11 - Peg 8,18,19.97
042526081121,GRK-DWS-6114,Drywall Screws #6 x 1-1/4" 5lb Box,Fasteners,Aisle 14 - Bin 22,25,18.50
042526081138,GRK-DCK-9212,Deck Screws #9 x 2-1/2" Star Drive 5lb,Fasteners,Aisle 14 - Bin 24,20,29.98
078141012543,LEV-T5320-MP,Leviton 15A Tamper-Resistant Outlet 10-Pack,Electrical,Aisle 6 - Shelf 1,30,19.98
078141012550,LEV-1451-2W,Leviton Single-Pole Light Switch 10-Pack,Electrical,Aisle 6 - Shelf 1,28,14.50
732890045201,3M-8210-10PK,3M N95 Respirator Mask 10-Pack,Safety,Aisle 16 - Shelf 3,40,15.99
073289012349,MCX-MFF-05-010,Mechanix Wear FastFit Work Gloves - Large,Safety,Aisle 16 - Peg 12,32,15.99`,
  },
};
