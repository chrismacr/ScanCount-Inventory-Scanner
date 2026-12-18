import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { InventoryItem } from '../types/inventory';
import { ParsedCsvData } from './csvParser';
import { formatDateToYyyyMmDd, formatPosSaleDateYyyyMmDd } from '../services/localProductDb';

try {
  if (typeof window !== 'undefined' && pdfjsLib.GlobalWorkerOptions) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  }
} catch {
  // Fallback if workerSrc assignment is restricted
}

export interface ExtractedPdfPoLine {
  id: string;
  rowIndex: number;
  rawCode: string;
  description: string;
  size?: string;
  qty: number;
  isCaseQty?: boolean;
  unitPrice?: number;
  extendedAmount?: number;
  rawLineText: string;
}

export interface ExtractedPdfPoDocument {
  fileName: string;
  poNumber: string;
  dateYmd: string;
  detectedDestination: 'Restaurant' | 'Bar' | string;
  detectedVendor?: string;
  lines: ExtractedPdfPoLine[];
  rawTextLines: string[];
}

interface PdfTextToken {
  text: string;
  x: number;
  y: number;
  width: number;
}

interface VisualRow {
  pageIndex: number;
  y: number;
  tokens: PdfTextToken[];
  joinedText: string;
}

const IGNORE_ROW_PATTERNS = [
  /^(subtotal|sub-total|sub total|total|grand total|tax|sales tax|freight|shipping|delivery|discount|balance|amount due|total due)\b/i,
  /^(page\s+\d+|printed\s+on|generated\s+by|thank\s+you|authorized\s+by|signature|received\s+by|approved\s+by)/i,
  /^(purchase\s+order|bill\s+to|ship\s+to|deliver\s+to|vendor|supplier|payment\s+terms|terms|notes|memo|instructions)\s*:?$/i,
  /^(tel|phone|fax|email|www\.|http)/i,
];

const HEADER_ROW_REGEX =
  /\b(sku|upc|item\s*#?|code|part\s*#?|product|description|brand|qty|quantity|ordered|shipped|units|cases|cost|price|rate|amount|ext\.?\s*price|total)\b/i;

const SIZE_TOKEN_REGEX = /\b(\d+(?:\.\d+)?\s*(?:ml|l|ltr|liter|oz|fl\s*oz|pk|pack|gal))\b/i;

function detectDestinationFromText(fullText: string, fileName: string): string {
  const combined = `${fileName}\n${fullText}`.toLowerCase();
  const hasBar = /\b(bar|lounge|taproom|tavern|pub|cocktail)\b/i.test(combined);
  const hasRestaurant = /\b(restaurant|kitchen|dining|bistro|grill|cafe)\b/i.test(combined);

  // Check explicit "Ship To / Department / Destination / Location / Customer" lines first
  const destMatch = fullText.match(
    /(?:ship\s*to|deliver\s*to|destination|department|dept|outlet|location|customer|for)\s*[:\-]\s*([^\n\r]+)/i
  );
  if (destMatch && destMatch[1]) {
    const val = destMatch[1].trim();
    if (/\bbar\b/i.test(val) && !/\brestaurant\b/i.test(val)) return 'Bar';
    if (/\brestaurant\b/i.test(val)) return 'Restaurant';
  }

  if (hasBar && !hasRestaurant) return 'Bar';
  if (hasRestaurant && !hasBar) return 'Restaurant';
  if (/\bbar\b/i.test(fileName)) return 'Bar';
  return 'Restaurant';
}

function detectVendorFromText(
  fullText: string,
  catalogItems: InventoryItem[] = [],
  lines: ExtractedPdfPoLine[] = []
): string {
  // 1. Check explicit labeled vendor/supplier/distributor lines in the PDF text
  const labeledVendorMatch = fullText.match(
    /(?:vendor|supplier|distributor|wholesaler|sold\s*by|remit\s*to|from)\s*(?:name)?\s*[:\-]\s*([^\n\r]+)/i
  );
  if (labeledVendorMatch && labeledVendorMatch[1]) {
    const rawVendor = labeledVendorMatch[1]
      .split(/\b(?:ship\s*to|bill\s*to|date|invoice|po\s*#|phone|tel|account)\b/i)[0]
      .trim()
      .replace(/[.,;:]+$/, '');
    if (rawVendor.length >= 2 && rawVendor.length <= 60 && !/^\d+$/.test(rawVendor)) {
      return rawVendor;
    }
  }

  // 2. Match against known vendor names in catalogItems
  const knownVendors = Array.from(
    new Set(
      catalogItems
        .map((item) => (item.vendor || '').trim())
        .filter((v) => v.length >= 3)
    )
  ).sort((a, b) => b.length - a.length);

  const lowerFullText = fullText.toLowerCase();
  for (const vendor of knownVendors) {
    if (lowerFullText.includes(vendor.toLowerCase())) {
      return vendor;
    }
  }

  // 3. Fallback: infer vendor from matched catalog items in the extracted lines
  if (lines.length > 0 && catalogItems.length > 0) {
    const vendorCounts = new Map<string, number>();
    for (const line of lines) {
      const code = (line.rawCode || '').trim().toLowerCase();
      if (!code) continue;
      const match = catalogItems.find(
        (item) =>
          item.sku.trim().toLowerCase() === code ||
          (item.vendorSku && item.vendorSku.trim().toLowerCase() === code) ||
          (item.caseBarcode && item.caseBarcode.trim().toLowerCase() === code) ||
          (item.alternateBarcodes &&
            item.alternateBarcodes.some((alt) => alt.trim().toLowerCase() === code))
      );
      if (match && match.vendor && match.vendor.trim()) {
        const v = match.vendor.trim();
        vendorCounts.set(v, (vendorCounts.get(v) || 0) + 1);
      }
    }
    let bestVendor = '';
    let bestCount = 0;
    for (const [v, count] of vendorCounts.entries()) {
      if (count > bestCount) {
        bestCount = count;
        bestVendor = v;
      }
    }
    if (bestVendor) return bestVendor;
  }

  return '';
}

function detectPoNumberFromText(fullText: string, fileName: string): string {
  const patterns = [
    /(?:invoice|inv\.?|packing\s*slip|purchase\s*order|p\.?\s*o\.?)\s*(?:no\.?|number|#)?\s*[:#\-]?\s*([A-Z0-9][A-Z0-9\-_\/]{1,20})/i,
    /(?:order|transfer|requisition|invoice|ref(?:erence)?)\s*(?:no\.?|number|#)\s*[:#\-]?\s*([A-Z0-9][A-Z0-9\-_\/]{1,20})/i,
    /\b(?:INV|PO)[\s\-_#]*(\d{2,12}[A-Z0-9\-]*)\b/i,
  ];

  const badWords = new Set([
    'DATE',
    'NUMBER',
    'NO',
    'TOTAL',
    'QTY',
    'ITEM',
    'DESCRIPTION',
    'SUMMARY',
    'PAGE',
    'BOX',
    'SHIP',
    'BILL',
    'TERMS',
    'VENDOR',
    'DETAILS',
    'SUMMARY',
  ]);

  for (const regex of patterns) {
    const m = fullText.match(regex);
    if (m && m[1]) {
      const candidate = m[1].trim().replace(/[.,;:]$/, '');
      if (
        candidate.length >= 2 &&
        !badWords.has(candidate.toUpperCase()) &&
        /\d/.test(candidate)
      ) {
        return candidate;
      }
    }
  }

  // Fallback to filename digits or clean stem
  const cleanStem = fileName.replace(/\.pdf$/i, '').trim();
  const fileInvMatch = cleanStem.match(/(?:inv|invoice)[\s\-_#]*(\d{3,10})/i);
  if (fileInvMatch && fileInvMatch[1]) {
    return `INV-${fileInvMatch[1]}`;
  }
  const filePoMatch = cleanStem.match(/(?:po|order|transfer)?[\s\-_#]*(\d{3,10})/i);
  if (filePoMatch && filePoMatch[1]) {
    return `PO-${filePoMatch[1]}`;
  }
  return cleanStem ? cleanStem.slice(0, 24) : `INV-${formatDateToYyyyMmDd(new Date()).replace(/-/g, '')}`;
}

function detectDateFromText(fullText: string): string {
  const labeledDate = fullText.match(
    /(?:invoice\s*date|delivery\s*date|ship\s*date|date|order\s*date|po\s*date|issued|created)\s*[:\-]?\s*(\d{1,4}[\/\-]\d{1,2}[\/\-]\d{1,4}|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{2,4})/i
  );
  if (labeledDate && labeledDate[1]) {
    return formatPosSaleDateYyyyMmDd(labeledDate[1].trim());
  }

  const anyNumericDate = fullText.match(/\b(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|\d{4}[\/\-]\d{1,2}[\/\-]\d{1,2})\b/);
  if (anyNumericDate && anyNumericDate[1]) {
    return formatPosSaleDateYyyyMmDd(anyNumericDate[1].trim());
  }

  return formatDateToYyyyMmDd(new Date());
}

function parseNumericToken(raw: string): number | null {
  const cleaned = raw.replace(/[$,\s]/g, '').trim();
  if (!cleaned) return null;
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const val = parseFloat(cleaned);
  return isNaN(val) ? null : val;
}

function looksLikeSkuOrBarcode(token: string): boolean {
  const clean = token.replace(/^#/, '').trim();
  if (clean.length < 3 || clean.length > 18) return false;
  if (/^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}$/.test(clean)) return false;
  if (/^\$/.test(token)) return false;
  if (/^\d+\.\d{2}$/.test(clean)) return false; // Currency decimal like 14.99
  if (/^\d{4,14}$/.test(clean)) return true; // Standard UPC / SKU / PLU
  if (/^[A-Z]{1,5}[\-_]?\d{2,10}[A-Z0-9\-]*$/i.test(clean)) return true; // Alphanumeric SKU like LIQ-1042
  return false;
}

/**
 * Extracts structured PO lines from visual PDF rows, optionally assisted by the store's product catalog.
 */
function extractLinesFromVisualRows(
  visualRows: VisualRow[],
  catalogItems: InventoryItem[] = [],
  options?: { matchByVendorSkuOnly?: boolean }
): ExtractedPdfPoLine[] {
  const extracted: ExtractedPdfPoLine[] = [];
  const matchByVendorSkuOnly = Boolean(options?.matchByVendorSkuOnly);

  // Index catalog items for fast barcode/SKU/name recognition inside PDF lines
  const skuSet = new Map<string, InventoryItem>();
  for (const item of catalogItems) {
    if (matchByVendorSkuOnly) {
      if (item.vendorSku) {
        const vSku = item.vendorSku.trim().toLowerCase();
        if (vSku) {
          skuSet.set(vSku, item);
          const noZeros = vSku.replace(/^0+/, '');
          if (noZeros.length >= 3) skuSet.set(noZeros, item);
        }
      }
      continue;
    }

    const primary = (item.sku || '').trim().toLowerCase();
    if (primary) {
      skuSet.set(primary, item);
      const noZeros = primary.replace(/^0+/, '');
      if (noZeros.length >= 4) skuSet.set(noZeros, item);
    }
    if (item.caseBarcode) {
      const cCode = item.caseBarcode.trim().toLowerCase();
      if (cCode) {
        skuSet.set(cCode, item);
        const noZeros = cCode.replace(/^0+/, '');
        if (noZeros.length >= 4) skuSet.set(noZeros, item);
      }
    }
    if (item.vendorSku) {
      const vSku = item.vendorSku.trim().toLowerCase();
      if (vSku) skuSet.set(vSku, item);
    }
    if (item.alternateBarcodes) {
      for (const alt of item.alternateBarcodes) {
        const a = (alt || '').trim().toLowerCase();
        if (a) skuSet.set(a, item);
      }
    }
  }

  let rowCounter = 0;

  for (const vRow of visualRows) {
    const lineText = vRow.joinedText.trim();
    if (!lineText || lineText.length < 3) continue;

    // Skip obvious non-item lines
    if (IGNORE_ROW_PATTERNS.some((re) => re.test(lineText))) continue;

    // Skip table header rows
    const headerKeywordHits = (
      lineText.match(
        /\b(sku|upc|item|code|description|product|size|pack|qty|quantity|ordered|units|cases|price|cost|unit\s*cost|amount|total|ext)\b/gi
      ) || []
    ).length;
    if (headerKeywordHits >= 3 && !/\d{5,}/.test(lineText)) {
      continue;
    }

    // Skip metadata lines (PO#, Date, Ship To, Phone, Address)
    if (
      /^(po\s*#|p\.o\.|purchase\s+order|order\s+date|date\s*:|ship\s+to|bill\s+to|vendor\s*:|destination\s*:|department\s*:)/i.test(
        lineText
      ) &&
      headerKeywordHits <= 1 &&
      vRow.tokens.length <= 5
    ) {
      continue;
    }

    // Separate tokens in visual left-to-right order
    const rawParts = lineText.split(/\s+/).filter(Boolean);
    if (rawParts.length < 2) continue;

    // Detect if any token matches a catalog SKU/UPC directly
    let matchedCatalogItem: InventoryItem | undefined;
    let detectedSkuToken = '';
    let skuTokenIndex = -1;

    for (let i = 0; i < Math.min(rawParts.length, 4); i++) {
      const cleanTok = rawParts[i].replace(/^#|^0x|[,:;]$/g, '').trim();
      const lowerTok = cleanTok.toLowerCase();
      const noZeroTok = lowerTok.replace(/^0+/, '');
      const catalogHit = skuSet.get(lowerTok) || (noZeroTok.length >= 4 ? skuSet.get(noZeroTok) : undefined);
      if (catalogHit) {
        matchedCatalogItem = catalogHit;
        detectedSkuToken = cleanTok;
        skuTokenIndex = i;
        break;
      }
    }

    // If no direct catalog hit on first tokens, check if token 0 (or token 1 after line number) looks like a SKU/Barcode
    if (!detectedSkuToken) {
      if (looksLikeSkuOrBarcode(rawParts[0])) {
        detectedSkuToken = rawParts[0].replace(/^#/, '');
        skuTokenIndex = 0;
      } else if (
        /^\d{1,3}[.)]?$/.test(rawParts[0]) &&
        rawParts.length > 2 &&
        looksLikeSkuOrBarcode(rawParts[1])
      ) {
        detectedSkuToken = rawParts[1].replace(/^#/, '');
        skuTokenIndex = 1;
      }
    }

    // Parse trailing numeric columns (e.g. Qty, Unit Cost, Extended Cost) from the right side of the line
    // Handle unit suffixes like "6 cs", "12 btl", "2 cases", "4 ea"
    const numericTail: Array<{ value: number; hasCurrencyOrDecimal: boolean; unitHint?: string; tokenIdx: number }> = [];

    for (let i = rawParts.length - 1; i >= 0; i--) {
      if (i === skuTokenIndex) break;
      const tok = rawParts[i];

      // Check if token is a unit indicator for the preceding number (e.g. "cs", "case", "cases", "btl", "bottles", "ea", "units")
      if (/^(cs|case|cases|btl|btls|bottle|bottles|ea|each|unit|units|pk|pack)$/i.test(tok)) {
        if (i > 0 && i - 1 !== skuTokenIndex) {
          const prevNum = parseNumericToken(rawParts[i - 1]);
          if (prevNum !== null && prevNum > 0) {
            numericTail.unshift({
              value: prevNum,
              hasCurrencyOrDecimal: /\$|\.\d{2}$/.test(rawParts[i - 1]),
              unitHint: tok.toLowerCase(),
              tokenIdx: i - 1,
            });
            i--; // skip consumed number
            continue;
          }
        }
        continue;
      }

      // Check combined qty+unit token like "2cs", "12btl", "6ea"
      const combinedQtyMatch = tok.match(/^(\d+(?:\.\d+)?)(cs|case|cases|btl|btls|ea|pk)$/i);
      if (combinedQtyMatch) {
        numericTail.unshift({
          value: parseFloat(combinedQtyMatch[1]),
          hasCurrencyOrDecimal: false,
          unitHint: combinedQtyMatch[2].toLowerCase(),
          tokenIdx: i,
        });
        continue;
      }

      const num = parseNumericToken(tok);
      if (num !== null && num >= 0) {
        numericTail.unshift({
          value: num,
          hasCurrencyOrDecimal: /\$|\.\d{2}$/.test(tok),
          tokenIdx: i,
        });
        if (numericTail.length >= 4) break;
      } else {
        // Stop scanning tail once we hit product description words
        if (numericTail.length > 0) break;
      }
    }

    if (numericTail.length === 0) continue;

    // Determine Qty, Unit Price/Cost, and Extended Total from numericTail
    let qty = 0;
    let isCaseQty = false;
    let unitPrice: number | undefined = undefined;
    let extendedAmount: number | undefined = undefined;
    let firstTailTokenIdx = numericTail[0].tokenIdx;

    if (numericTail.length === 1) {
      // Single trailing number: Quantity
      qty = numericTail[0].value;
      isCaseQty = /^(cs|case|cases)$/.test(numericTail[0].unitHint || '');
    } else if (numericTail.length === 2) {
      const [first, second] = numericTail;
      // Usually [Qty, UnitPrice] or [UnitPrice, Qty]
      if (!first.hasCurrencyOrDecimal && first.value > 0 && first.value <= 500) {
        qty = first.value;
        isCaseQty = /^(cs|case|cases)$/.test(first.unitHint || '');
        unitPrice = second.value;
      } else if (!second.hasCurrencyOrDecimal && second.value > 0 && second.value <= 500) {
        unitPrice = first.value;
        qty = second.value;
        isCaseQty = /^(cs|case|cases)$/.test(second.unitHint || '');
      } else {
        qty = first.value;
        unitPrice = second.value;
      }
    } else {
      // 3 or more numbers at the end: typically [Qty, UnitCost, ExtendedTotal] or [Pack, Qty, UnitCost, ExtendedTotal]
      const last3 = numericTail.slice(-3);
      const [n1, n2, n3] = last3;
      firstTailTokenIdx = numericTail[numericTail.length - 3].tokenIdx;

      // Verify if n1 * n2 ≈ n3 (Qty * UnitCost = ExtendedTotal)
      if (n1.value > 0 && n2.value >= 0 && Math.abs(n1.value * n2.value - n3.value) <= 0.15) {
        qty = n1.value;
        isCaseQty = /^(cs|case|cases)$/.test(n1.unitHint || '');
        unitPrice = n2.value;
        extendedAmount = n3.value;
      } else if (n2.value > 0 && n1.value >= 0 && Math.abs(n2.value * n1.value - n3.value) <= 0.15) {
        qty = n2.value;
        isCaseQty = /^(cs|case|cases)$/.test(n2.unitHint || '');
        unitPrice = n1.value;
        extendedAmount = n3.value;
      } else {
        qty = n1.value;
        isCaseQty = /^(cs|case|cases)$/.test(n1.unitHint || '');
        unitPrice = n2.value;
        extendedAmount = n3.value;
      }
    }

    if (qty <= 0 || qty > 10000) continue;

    // Extract description tokens between SKU token and the first numeric tail token
    const descStartIdx =
      skuTokenIndex === 0
        ? 1
        : skuTokenIndex === 1
        ? 2
        : /^\d{1,3}[.)]$/.test(rawParts[0])
        ? 1
        : 0;
    const descTokens = rawParts.slice(descStartIdx, firstTailTokenIdx);
    let description = descTokens.join(' ').replace(/^[\-:•]+|[\-:•]+$/g, '').trim();

    if (!description && matchedCatalogItem) {
      description = matchedCatalogItem.name;
    }

    // If no catalog SKU matched directly, check if the extracted description matches a catalog item's name
    if (!matchedCatalogItem && !matchByVendorSkuOnly && description && catalogItems.length > 0) {
      const normDesc = description
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (normDesc.length >= 3) {
        matchedCatalogItem = catalogItems.find((item) => {
          const normName = (item.name || '')
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          return normName === normDesc || (normName.length >= 5 && normDesc.includes(normName));
        });
      }
    }

    // Must have either a valid product description (with letters) or a matched catalog SKU
    if (!/[a-zA-Z]{2,}/.test(description) && !matchedCatalogItem && !detectedSkuToken) {
      continue;
    }

    const sizeMatch = description.match(SIZE_TOKEN_REGEX);
    const size = sizeMatch ? sizeMatch[1] : matchedCatalogItem?.size;

    rowCounter++;
    extracted.push({
      id: `pdfline_${Date.now()}_${rowCounter}`,
      rowIndex: rowCounter,
      rawCode:
        detectedSkuToken ||
        (matchByVendorSkuOnly ? matchedCatalogItem?.vendorSku : matchedCatalogItem?.sku) ||
        '',
      description: description || matchedCatalogItem?.name || `Item ${detectedSkuToken}`,
      size,
      qty,
      isCaseQty,
      unitPrice,
      extendedAmount,
      rawLineText: lineText,
    });
  }

  return extracted;
}

/**
 * Parses a PDF Purchase Order or Receiving Invoice file
 * into header metadata and structured line items.
 */
export async function parsePdfPurchaseOrderFile(
  file: File,
  catalogItems: InventoryItem[] = [],
  options?: { matchByVendorSkuOnly?: boolean }
): Promise<ExtractedPdfPoDocument> {
  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(arrayBuffer),
  });
  const pdfDoc = await loadingTask.promise;

  const visualRows: VisualRow[] = [];
  const allTextChunks: string[] = [];

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent();

    const tokens: PdfTextToken[] = [];
    for (const item of textContent.items as any[]) {
      const str = String(item.str ?? '').trim();
      if (!str) continue;
      const transform = item.transform || [1, 0, 0, 1, 0, 0];
      const x = Number(transform[4]) || 0;
      const y = Number(transform[5]) || 0;
      const width = Number(item.width) || str.length * 5;
      tokens.push({ text: str, x, y, width });
    }

    // Sort top-to-bottom (descending Y in PDF coordinate space), then left-to-right (ascending X)
    tokens.sort((a, b) => {
      if (Math.abs(b.y - a.y) > 3.5) {
        return b.y - a.y;
      }
      return a.x - b.x;
    });

    // Group tokens into horizontal visual rows within 3.5pt Y tolerance
    const pageRows: VisualRow[] = [];
    for (const tok of tokens) {
      const existingRow = pageRows.find((r) => Math.abs(r.y - tok.y) <= 3.5);
      if (existingRow) {
        existingRow.tokens.push(tok);
      } else {
        pageRows.push({
          pageIndex: pageNum - 1,
          y: tok.y,
          tokens: [tok],
          joinedText: '',
        });
      }
    }

    for (const row of pageRows) {
      row.tokens.sort((a, b) => a.x - b.x);
      row.joinedText = row.tokens.map((t) => t.text).join(' ');
      if (row.joinedText.trim()) {
        visualRows.push(row);
        allTextChunks.push(row.joinedText.trim());
      }
    }
  }

  const fullText = allTextChunks.join('\n');
  const poNumber = detectPoNumberFromText(fullText, file.name);
  const dateYmd = detectDateFromText(fullText);
  const detectedDestination = detectDestinationFromText(fullText, file.name);
  const lines = extractLinesFromVisualRows(visualRows, catalogItems, options);
  const detectedVendor = detectVendorFromText(fullText, catalogItems, lines);

  return {
    fileName: file.name,
    poNumber,
    dateYmd,
    detectedDestination,
    detectedVendor: detectedVendor || undefined,
    lines,
    rawTextLines: allTextChunks,
  };
}

/**
 * Converts a PDF Purchase Order into `ParsedCsvData` so `SalesCsvUploadModal` can also load PDF POs seamlessly.
 */
export async function parsePdfPoToSpreadsheetData(
  file: File,
  catalogItems: InventoryItem[] = []
): Promise<{
  parsedData: ParsedCsvData;
  poNumber: string;
  dateYmd: string;
  detectedDestination: string;
}> {
  const doc = await parsePdfPurchaseOrderFile(file, catalogItems);
  const headers = ['Date', 'SKU', 'Quantity', 'Description', 'Price', 'Cost', 'PO Number', 'Destination'];
  const rows = doc.lines.map((line) => [
    doc.dateYmd,
    line.rawCode,
    String(line.qty),
    line.description,
    line.unitPrice !== undefined ? line.unitPrice.toFixed(2) : '',
    line.unitPrice !== undefined ? line.unitPrice.toFixed(2) : '',
    doc.poNumber,
    doc.detectedDestination,
  ]);

  return {
    parsedData: {
      headers,
      rows,
      rawText: doc.rawTextLines.join('\n'),
      fileType: 'other',
    },
    poNumber: doc.poNumber,
    dateYmd: doc.dateYmd,
    detectedDestination: doc.detectedDestination,
  };
}

/**
 * Parses a PDF Invoice, Purchase Order, or Packing Slip for Receiving Stock.
 */
export async function parsePdfInvoiceForReceiving(
  file: File,
  catalogItems: InventoryItem[] = []
): Promise<{
  doc: ExtractedPdfPoDocument;
  invoiceNumber: string;
  dateYmd: string;
  detectedVendor: string;
  lines: ExtractedPdfPoLine[];
}> {
  const doc = await parsePdfPurchaseOrderFile(file, catalogItems, {
    matchByVendorSkuOnly: true,
  });
  return {
    doc,
    invoiceNumber: doc.poNumber,
    dateYmd: doc.dateYmd,
    detectedVendor: doc.detectedVendor || '',
    lines: doc.lines,
  };
}
