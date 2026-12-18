import {
  InventoryItem,
  MicroBizSaleRecord,
  ReceivingInvoice,
  ReceivingLineItem,
  ReceivingInvoiceSource,
} from '../types/inventory';
import {
  ParsedCsvData,
  CsvColumnMapping,
  parseCsv,
  guessColumnMapping,
  buildItemsFromCsv,
  cleanBarcodeValue,
} from './csvParser';
import { loadManagedVendors, resolveVendorDisplayName } from './categories';

export interface DbfFieldDescriptor {
  name: string;
  type: string; // 'C' | 'N' | 'F' | 'I' | 'B' | 'Y' | 'L' | 'D' | 'M' | 'T'
  length: number;
  decimalCount: number;
}

export interface DbfHeaderInfo {
  version: number;
  recordCount: number;
  headerLength: number;
  recordLength: number;
  fields: DbfFieldDescriptor[];
}

// ============================================================================
// DBF FIELD MATCHING & SAVED COLUMN MAPPING ENGINE
// ============================================================================

export type DbfTableType = 'product' | 'sales' | 'po';

export type CatalogMatchTargetField = 'sku' | 'alternateBarcodes' | 'vendorSku' | 'name';

export interface DbfFieldMatchPair {
  dbfColumn: string;
  targetField: CatalogMatchTargetField;
}

export interface DbfProductMatchingRule {
  primaryDbfCol: string; // DBF column name for Primary Match (e.g. 'SKU', 'ALU', 'UPC')
  primaryTargetField: CatalogMatchTargetField; // Existing product field to match against
  fallbackDbfCol: string; // DBF column name for Fallback Match ('' for none, e.g. 'VEND_PART', 'ALU', 'DESCR')
  fallbackTargetField: CatalogMatchTargetField; // Existing product field for fallback match
  ignoreLeadingZeros: boolean; // Strip leading zeros on UPC/SKU comparisons
  onlyUpdateMatched?: boolean; // When true, skip rows that do not match an existing product
}

export interface DbfMappedColumns {
  skuCol?: string;
  alternateBarcodesCol?: string;
  vendorSkuCol?: string;
  nameCol?: string;
  sizeCol?: string;
  expectedQtyCol?: string;
  onOrderQtyCol?: string;
  categoryCol?: string;
  vendorCol?: string;
  locationCol?: string;
  costCol?: string;
  sellingPriceCol?: string;
  reorderPointCol?: string;
  restockLevelCol?: string;
  unitsPerCaseCol?: string;
  // Sales (TRANS.DBF)
  invoiceCol?: string;
  qtySoldCol?: string;
  unitPriceCol?: string;
  extPriceCol?: string;
  dateCol?: string;
  saleTimeCol?: string;
  clerkCol?: string;
  // Purchase Orders (PO.DBF / POITEM.DBF)
  poNumCol?: string;
  qtyOrderedCol?: string;
  qtyReceivedCol?: string;
  statusCol?: string;
}

export interface DbfFieldMappingProfile {
  tableType: DbfTableType;
  primaryMatch: DbfFieldMatchPair;
  fallbackMatch: DbfFieldMatchPair | null;
  normalizeLeadingZeros: boolean;
  columns: DbfMappedColumns;
  matchingRule: DbfProductMatchingRule;
  // Flat column name aliases for backward compatibility
  skuColName?: string;
  alternateBarcodesColName?: string;
  vendorSkuColName?: string;
  nameColName?: string;
  sizeColName?: string;
  expectedQtyColName?: string;
  onOrderQtyColName?: string;
  categoryColName?: string;
  vendorColName?: string;
  locationColName?: string;
  costColName?: string;
  sellingPriceColName?: string;
  invoiceColName?: string;
  qtySoldColName?: string;
  unitPriceColName?: string;
  extPriceColName?: string;
  saleDateColName?: string;
  saleTimeColName?: string;
  clerkColName?: string;
  poNumberColName?: string;
  qtyOrderedColName?: string;
  qtyReceivedColName?: string;
  orderDateColName?: string;
  updatedAt?: string;
}

const DBF_MAPPING_STORAGE_PREFIX = 'scancount_dbf_mapping_profile_v1_';

/**
 * Synchronizes `primaryMatch`, `fallbackMatch`, `normalizeLeadingZeros`, `columns`,
 * `matchingRule`, and flat `*ColName` properties so both shapes are always defined.
 */
export function syncDbfProfileFields(
  partial: Partial<DbfFieldMappingProfile> & { tableType?: DbfTableType },
  headers: string[] = []
): DbfFieldMappingProfile {
  const tableType: DbfTableType = partial.tableType || 'product';
  const defaultHeader = headers[0] || 'SKU';

  const primaryDbfCol =
    partial.primaryMatch?.dbfColumn ??
    partial.matchingRule?.primaryDbfCol ??
    partial.columns?.skuCol ??
    partial.skuColName ??
    defaultHeader;
  const primaryTargetField: CatalogMatchTargetField =
    partial.primaryMatch?.targetField ??
    partial.matchingRule?.primaryTargetField ??
    'sku';

  let fallbackMatch: DbfFieldMatchPair | null = null;
  if (partial.fallbackMatch !== undefined) {
    fallbackMatch = partial.fallbackMatch;
  } else if (partial.matchingRule?.fallbackDbfCol) {
    fallbackMatch = {
      dbfColumn: partial.matchingRule.fallbackDbfCol,
      targetField: partial.matchingRule.fallbackTargetField || 'vendorSku',
    };
  }

  const normalizeLeadingZeros =
    partial.normalizeLeadingZeros !== undefined
      ? partial.normalizeLeadingZeros
      : partial.matchingRule?.ignoreLeadingZeros !== undefined
        ? partial.matchingRule.ignoreLeadingZeros
        : true;

  const cols: DbfMappedColumns = {
    skuCol: partial.columns?.skuCol ?? partial.skuColName ?? primaryDbfCol,
    alternateBarcodesCol:
      partial.columns?.alternateBarcodesCol ?? partial.alternateBarcodesColName,
    vendorSkuCol: partial.columns?.vendorSkuCol ?? partial.vendorSkuColName,
    nameCol: partial.columns?.nameCol ?? partial.nameColName,
    sizeCol: partial.columns?.sizeCol ?? partial.sizeColName,
    expectedQtyCol: partial.columns?.expectedQtyCol ?? partial.expectedQtyColName,
    onOrderQtyCol: partial.columns?.onOrderQtyCol ?? partial.onOrderQtyColName,
    categoryCol: partial.columns?.categoryCol ?? partial.categoryColName,
    vendorCol: partial.columns?.vendorCol ?? partial.vendorColName,
    locationCol: partial.columns?.locationCol ?? partial.locationColName,
    costCol: partial.columns?.costCol ?? partial.costColName,
    sellingPriceCol: partial.columns?.sellingPriceCol ?? partial.sellingPriceColName,
    reorderPointCol: partial.columns?.reorderPointCol,
    restockLevelCol: partial.columns?.restockLevelCol,
    unitsPerCaseCol: partial.columns?.unitsPerCaseCol,
    invoiceCol: partial.columns?.invoiceCol ?? partial.invoiceColName,
    qtySoldCol: partial.columns?.qtySoldCol ?? partial.qtySoldColName,
    unitPriceCol:
      partial.columns?.unitPriceCol ??
      partial.unitPriceColName ??
      partial.columns?.sellingPriceCol ??
      partial.sellingPriceColName,
    extPriceCol: partial.columns?.extPriceCol ?? partial.extPriceColName,
    dateCol:
      partial.columns?.dateCol ??
      partial.saleDateColName ??
      partial.orderDateColName,
    saleTimeCol: partial.columns?.saleTimeCol ?? partial.saleTimeColName,
    clerkCol: partial.columns?.clerkCol ?? partial.clerkColName,
    poNumCol: partial.columns?.poNumCol ?? partial.poNumberColName,
    qtyOrderedCol: partial.columns?.qtyOrderedCol ?? partial.qtyOrderedColName,
    qtyReceivedCol: partial.columns?.qtyReceivedCol ?? partial.qtyReceivedColName,
    statusCol: partial.columns?.statusCol,
  };

  return {
    tableType,
    primaryMatch: {
      dbfColumn: primaryDbfCol,
      targetField: primaryTargetField,
    },
    fallbackMatch,
    normalizeLeadingZeros,
    columns: cols,
    matchingRule: {
      primaryDbfCol,
      primaryTargetField,
      fallbackDbfCol: fallbackMatch?.dbfColumn || '',
      fallbackTargetField: fallbackMatch?.targetField || 'vendorSku',
      ignoreLeadingZeros: normalizeLeadingZeros,
      onlyUpdateMatched: Boolean(partial.matchingRule?.onlyUpdateMatched),
    },
    skuColName: cols.skuCol || '',
    alternateBarcodesColName: cols.alternateBarcodesCol || '',
    vendorSkuColName: cols.vendorSkuCol || '',
    nameColName: cols.nameCol || '',
    sizeColName: cols.sizeCol || '',
    expectedQtyColName: cols.expectedQtyCol || '',
    onOrderQtyColName: cols.onOrderQtyCol || '',
    categoryColName: cols.categoryCol || '',
    vendorColName: cols.vendorCol || '',
    locationColName: cols.locationCol || '',
    costColName: cols.costCol || '',
    sellingPriceColName: cols.sellingPriceCol || '',
    invoiceColName: cols.invoiceCol || '',
    qtySoldColName: cols.qtySoldCol || '',
    unitPriceColName: cols.unitPriceCol || '',
    extPriceColName: cols.extPriceCol || '',
    saleDateColName: cols.dateCol || '',
    saleTimeColName: cols.saleTimeCol || '',
    clerkColName: cols.clerkCol || '',
    poNumberColName: cols.poNumCol || '',
    qtyOrderedColName: cols.qtyOrderedCol || '',
    qtyReceivedColName: cols.qtyReceivedCol || '',
    orderDateColName: cols.dateCol || '',
    updatedAt: partial.updatedAt,
  };
}

export function getSavedDbfMappingProfile(tableType: DbfTableType): DbfFieldMappingProfile | null {
  try {
    const raw = localStorage.getItem(`${DBF_MAPPING_STORAGE_PREFIX}${tableType}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && (parsed.matchingRule || parsed.primaryMatch)) {
      return syncDbfProfileFields({ ...parsed, tableType });
    }
    return null;
  } catch {
    return null;
  }
}

export function saveDbfMappingProfile(profile: DbfFieldMappingProfile): DbfFieldMappingProfile {
  const synced = syncDbfProfileFields({
    ...profile,
    updatedAt: new Date().toISOString(),
  });
  try {
    localStorage.setItem(`${DBF_MAPPING_STORAGE_PREFIX}${synced.tableType}`, JSON.stringify(synced));
  } catch (err) {
    console.warn('Failed to save DBF mapping profile:', err);
  }
  return synced;
}

export function clearSavedDbfMappingProfile(tableType: DbfTableType): void {
  try {
    localStorage.removeItem(`${DBF_MAPPING_STORAGE_PREFIX}${tableType}`);
  } catch {
    // ignore
  }
}

function normalizeDescriptionForMatch(str: string): string {
  return (str || '')
    .toLowerCase()
    .replace(/['".,/#!$%^&*;:{}=\-_`~()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function findHeaderIndexByName(headers: string[], colName?: string): number {
  if (!Array.isArray(headers) || !colName || !colName.trim()) return -1;
  const target = colName.trim().toLowerCase();
  const exactIdx = headers.findIndex((h) => String(h || '').trim().toLowerCase() === target);
  if (exactIdx !== -1) return exactIdx;
  const normTarget = target.replace(/[^a-z0-9]/g, '');
  if (!normTarget) return -1;
  return headers.findIndex(
    (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '') === normTarget
  );
}

/**
 * Builds an intelligent default `DbfFieldMappingProfile` for the given DBF headers and tableType,
 * merging any saved user preferences whose columns exist in the current file.
 * Supports both `(tableType, headers)` and `(headers, tableType)` call signatures!
 */
export function buildDefaultDbfMappingProfile(
  arg1: DbfTableType | string[],
  arg2: string[] | DbfTableType = 'product',
  savedProfile?: DbfFieldMappingProfile | null
): DbfFieldMappingProfile {
  const headers: string[] = Array.isArray(arg1)
    ? arg1
    : Array.isArray(arg2)
      ? arg2
      : [];
  const tableType: DbfTableType =
    !Array.isArray(arg1) && (arg1 === 'product' || arg1 === 'sales' || arg1 === 'po')
      ? arg1
      : !Array.isArray(arg2) && (arg2 === 'product' || arg2 === 'sales' || arg2 === 'po')
        ? arg2
        : 'product';

  const effectiveSaved =
    savedProfile !== undefined ? savedProfile : getSavedDbfMappingProfile(tableType);

  const norm = headers.map((h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, ''));
  const findColName = (patterns: string[], excludeNames: string[] = []): string => {
    const excludeSet = new Set(excludeNames.filter(Boolean).map((n) => n.toLowerCase()));
    // Pass 1: exact normalized column name match first so e.g. 'DATE' beats 'MOD_DATE' and 'SKU' beats 'VEND_SKU'
    for (const pat of patterns) {
      const idx = norm.findIndex(
        (h, i) => !excludeSet.has(String(headers[i] || '').toLowerCase()) && h === pat
      );
      if (idx !== -1) return headers[idx];
    }
    // Pass 2: substring match fallback
    for (const pat of patterns) {
      const idx = norm.findIndex(
        (h, i) => !excludeSet.has(String(headers[i] || '').toLowerCase()) && h.includes(pat)
      );
      if (idx !== -1) return headers[idx];
    }
    return '';
  };

  const resolveSavedOrGuessed = (savedColName: string | undefined, guessedColName: string): string => {
    if (savedColName !== undefined) {
      if (savedColName === '') return '';
      const foundIdx = findHeaderIndexByName(headers, savedColName);
      if (foundIdx !== -1) {
        return headers[foundIdx];
      }
    }
    return guessedColName;
  };

  const guessedMapping = guessColumnMapping(headers);
  const hAt = (idx?: number) =>
    idx !== undefined && idx >= 0 && idx < headers.length ? headers[idx] : '';

  const detectedInvoiceColName = findColName([
    'invnum',
    'invoicenum',
    'invoice',
    'invoiceno',
    'invno',
    'invid',
    'invnbr',
    'transnum',
    'trannum',
    'transno',
    'tranno',
    'transid',
    'receipt',
    'docnum',
    'docno',
    'ordernum',
    'orderno',
  ]);
  const detectedPoColName = findColName([
    'ponum',
    'pono',
    'poid',
    'purchaseorder',
    'orderno',
    'ordernum',
    'po',
    'docno',
  ]);
  const detectedCustColName = findColName(['custnum', 'custno', 'custid', 'customer']);
  const skuExcludeNames =
    tableType === 'sales'
      ? [detectedInvoiceColName, detectedCustColName].filter(Boolean)
      : tableType === 'po'
        ? [detectedPoColName, detectedCustColName].filter(Boolean)
        : [];
  const skuExcludeLower = new Set(skuExcludeNames.map((n) => n.toLowerCase()));
  const guessedSkuColName = hAt(guessedMapping.skuCol);
  const safeGuessedSkuColName =
    guessedSkuColName && !skuExcludeLower.has(guessedSkuColName.toLowerCase())
      ? guessedSkuColName
      : '';

  const skuColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.skuCol ?? effectiveSaved?.skuColName,
    safeGuessedSkuColName ||
      findColName(
        [
          'sku',
          'prodsku',
          'itemsku',
          'style',
          'prodnum',
          'prodno',
          'productno',
          'itemnum',
          'itemno',
          'partnum',
          'partno',
          'number',
          'upc',
          'barcode',
          'barcod',
          'scancode',
          'itemcode',
          'prodcode',
          'alu',
          'plu',
          'code',
          'id',
        ],
        skuExcludeNames
      )
  );
  const alternateBarcodesColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.alternateBarcodesCol ?? effectiveSaved?.alternateBarcodesColName,
    hAt(guessedMapping.alternateBarcodesCol) ||
      findColName(
        ['alu', 'altbarcode', 'alternatebarcode', 'upc2', 'upc', 'barcode', 'altsku', 'scancode'],
        [skuColName]
      )
  );
  const vendorSkuColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.vendorSkuCol ?? effectiveSaved?.vendorSkuColName,
    hAt(guessedMapping.vendorSkuCol) ||
      findColName(
        [
          'vendpart',
          'vpartno',
          'vendorsku',
          'vendorpart',
          'partnum',
          'partno',
          'mfgpart',
          'suppsku',
          'style',
          'prodnum',
        ],
        [skuColName, alternateBarcodesColName]
      )
  );
  const nameColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.nameCol ?? effectiveSaved?.nameColName,
    hAt(guessedMapping.nameCol) ||
      findColName([
        'descr',
        'desc',
        'desc1',
        'desc2',
        'descript',
        'description',
        'proddesc',
        'itemdesc',
        'itemname',
        'productname',
        'name',
        'title',
        'item',
        'product',
      ])
  );
  const sizeColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.sizeCol ?? effectiveSaved?.sizeColName,
    hAt(guessedMapping.sizeCol) || findColName(['size', 'packsize', 'volume', 'uom', 'weight'])
  );
  const expectedQtyColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.expectedQtyCol ?? effectiveSaved?.expectedQtyColName,
    hAt(guessedMapping.expectedCol) ||
      findColName([
        'onhand',
        'qtyonhnd',
        'qtyonhand',
        'qoh',
        'instock',
        'avail',
        'qtyavail',
        'stock',
        'expectedqty',
        'expected',
        'qty',
        'quan',
        'quantity',
        'totalqty',
        'totqty',
        'curqty',
        'bal',
        'balance',
      ])
  );
  const onOrderQtyColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.onOrderQtyCol ?? effectiveSaved?.onOrderQtyColName,
    findColName(['onorder', 'onord', 'qtyonord', 'qtyonorder', 'openpo'], [expectedQtyColName])
  );
  const categoryColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.categoryCol ?? effectiveSaved?.categoryColName,
    hAt(guessedMapping.categoryCol) || findColName(['dept', 'department', 'category', 'class'])
  );
  const vendorColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.vendorCol ?? effectiveSaved?.vendorColName,
    hAt(guessedMapping.vendorCol) ||
      findColName(['vendor', 'vendid', 'vendno', 'supplier', 'vendname', 'mfg'], [vendorSkuColName])
  );
  const locationColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.locationCol ?? effectiveSaved?.locationColName,
    hAt(guessedMapping.locationCol) || findColName(['location', 'bin', 'shelf', 'aisle', 'loc'])
  );
  const costColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.costCol ?? effectiveSaved?.costColName,
    hAt(guessedMapping.costCol) ||
      findColName(['cost', 'unitcost', 'avgcost', 'lastcost', 'pocost', 'buyprice'])
  );
  const sellingPriceColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.sellingPriceCol ?? effectiveSaved?.sellingPriceColName,
    hAt(guessedMapping.sellingPriceCol) ||
      findColName(['price', 'sellprice', 'retail', 'unitprice', 'price1'], [costColName])
  );
  const reorderPointColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.reorderPointCol,
    findColName(['reorder', 'minstock', 'reordpt', 'minqty'])
  );
  const restockLevelColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.restockLevelCol,
    findColName(['maxstock', 'orderupto', 'restock', 'maxqty'])
  );
  const unitsPerCaseColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.unitsPerCaseCol,
    findColName(['casepack', 'unitspercase', 'caseqty', 'pack'])
  );

  // Sales columns
  const invoiceColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.invoiceCol ?? effectiveSaved?.invoiceColName,
    detectedInvoiceColName
  );
  const qtySoldColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.qtySoldCol ?? effectiveSaved?.qtySoldColName,
    findColName(['qtysold', 'qty', 'quan', 'quantity', 'units', 'sold'])
  );
  const unitPriceColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.unitPriceCol ?? effectiveSaved?.unitPriceColName,
    findColName(['sellprice', 'unitprice', 'price', 'saleprice', 'retail', 'rate'])
  );
  const extPriceColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.extPriceCol ?? effectiveSaved?.extPriceColName,
    findColName(
      ['extprice', 'extended', 'linetotal', 'total', 'amount', 'salesamt'],
      [unitPriceColName]
    )
  );
  const saleDateColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.dateCol ?? effectiveSaved?.saleDateColName,
    findColName([
      'saledate',
      'datesold',
      'trandate',
      'invdate',
      'invoicedate',
      'invdt',
      'saledt',
      'trandt',
      'date',
      'solddate',
    ])
  );
  const saleTimeColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.saleTimeCol ?? effectiveSaved?.saleTimeColName,
    findColName(['saletime', 'trantime', 'time'])
  );
  const clerkColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.clerkCol ?? effectiveSaved?.clerkColName,
    findColName(['clerk', 'cashier', 'salesrep', 'emp', 'register'])
  );

  // PO columns
  const poNumberColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.poNumCol ?? effectiveSaved?.poNumberColName,
    detectedPoColName
  );
  const qtyOrderedColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.qtyOrderedCol ?? effectiveSaved?.qtyOrderedColName,
    findColName(['qtyord', 'orderqty', 'ordered', 'poqty', 'onorder', 'onord', 'qty', 'quan'])
  );
  const qtyReceivedColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.qtyReceivedCol ?? effectiveSaved?.qtyReceivedColName,
    findColName(
      ['qtyrec', 'qtyrcvd', 'recqty', 'receivedqty', 'received', 'rcvd'],
      [qtyOrderedColName]
    )
  );
  const orderDateColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.dateCol ?? effectiveSaved?.orderDateColName,
    findColName(['orderdate', 'podate', 'recdate', 'invdate', 'date', 'orddate'])
  );
  const statusColName = resolveSavedOrGuessed(
    effectiveSaved?.columns?.statusCol,
    findColName(['status', 'postat', 'linestat', 'closed'])
  );

  // Determine Primary & Fallback matching columns
  const defaultPrimaryCol =
    skuColName || vendorSkuColName || alternateBarcodesColName || headers[0] || '';
  const defaultPrimaryTarget: CatalogMatchTargetField =
    defaultPrimaryCol === vendorSkuColName && !skuColName ? 'vendorSku' : 'sku';

  let defaultFallbackCol = '';
  let defaultFallbackTarget: CatalogMatchTargetField = 'vendorSku';
  if (vendorSkuColName && vendorSkuColName !== defaultPrimaryCol) {
    defaultFallbackCol = vendorSkuColName;
    defaultFallbackTarget = 'vendorSku';
  } else if (alternateBarcodesColName && alternateBarcodesColName !== defaultPrimaryCol) {
    defaultFallbackCol = alternateBarcodesColName;
    defaultFallbackTarget = 'alternateBarcodes';
  } else if (nameColName && nameColName !== defaultPrimaryCol) {
    defaultFallbackCol = nameColName;
    defaultFallbackTarget = 'name';
  }

  const savedPrimaryCol =
    effectiveSaved?.primaryMatch?.dbfColumn ?? effectiveSaved?.matchingRule?.primaryDbfCol;
  const resolvedPrimaryCol =
    savedPrimaryCol && findHeaderIndexByName(headers, savedPrimaryCol) !== -1
      ? headers[findHeaderIndexByName(headers, savedPrimaryCol)]
      : defaultPrimaryCol;
  const resolvedPrimaryTarget: CatalogMatchTargetField =
    effectiveSaved?.primaryMatch?.targetField ??
    effectiveSaved?.matchingRule?.primaryTargetField ??
    defaultPrimaryTarget;

  let resolvedFallbackCol = defaultFallbackCol;
  const savedFallbackCol =
    effectiveSaved?.fallbackMatch !== undefined
      ? effectiveSaved.fallbackMatch?.dbfColumn || ''
      : effectiveSaved?.matchingRule?.fallbackDbfCol;

  if (savedFallbackCol !== undefined) {
    if (savedFallbackCol === '') {
      resolvedFallbackCol = '';
    } else if (findHeaderIndexByName(headers, savedFallbackCol) !== -1) {
      resolvedFallbackCol = headers[findHeaderIndexByName(headers, savedFallbackCol)];
    }
  }
  const resolvedFallbackTarget: CatalogMatchTargetField =
    effectiveSaved?.fallbackMatch?.targetField ??
    effectiveSaved?.matchingRule?.fallbackTargetField ??
    defaultFallbackTarget;

  const ignoreLeadingZeros =
    effectiveSaved?.normalizeLeadingZeros !== undefined
      ? effectiveSaved.normalizeLeadingZeros
      : effectiveSaved?.matchingRule?.ignoreLeadingZeros !== undefined
        ? effectiveSaved.matchingRule.ignoreLeadingZeros
        : true;

  const resolvedDateCol = tableType === 'po' ? orderDateColName : saleDateColName;

  return syncDbfProfileFields(
    {
      tableType,
      primaryMatch: {
        dbfColumn: resolvedPrimaryCol,
        targetField: resolvedPrimaryTarget,
      },
      fallbackMatch: resolvedFallbackCol
        ? {
            dbfColumn: resolvedFallbackCol,
            targetField: resolvedFallbackTarget,
          }
        : null,
      normalizeLeadingZeros: ignoreLeadingZeros,
      columns: {
        skuCol: skuColName,
        alternateBarcodesCol: alternateBarcodesColName,
        vendorSkuCol: vendorSkuColName,
        nameCol: nameColName,
        sizeCol: sizeColName,
        expectedQtyCol: expectedQtyColName,
        onOrderQtyCol: onOrderQtyColName,
        categoryCol: categoryColName,
        vendorCol: vendorColName,
        locationCol: locationColName,
        costCol: costColName,
        sellingPriceCol: sellingPriceColName || unitPriceColName,
        reorderPointCol: reorderPointColName,
        restockLevelCol: restockLevelColName,
        unitsPerCaseCol: unitsPerCaseColName,
        invoiceCol: invoiceColName,
        qtySoldCol: qtySoldColName,
        unitPriceCol: unitPriceColName,
        extPriceCol: extPriceColName,
        dateCol: resolvedDateCol,
        saleTimeCol: saleTimeColName,
        clerkCol: clerkColName,
        poNumCol: poNumberColName,
        qtyOrderedCol: qtyOrderedColName,
        qtyReceivedCol: qtyReceivedColName,
        statusCol: statusColName,
      },
      matchingRule: {
        primaryDbfCol: resolvedPrimaryCol,
        primaryTargetField: resolvedPrimaryTarget,
        fallbackDbfCol: resolvedFallbackCol,
        fallbackTargetField: resolvedFallbackTarget,
        ignoreLeadingZeros,
        onlyUpdateMatched: Boolean(effectiveSaved?.matchingRule?.onlyUpdateMatched),
      },
    },
    headers
  );
}

export interface CatalogMatcher {
  matchField: (rawVal: string, targetField: CatalogMatchTargetField) => InventoryItem | undefined;
}

export function createCatalogMatcher(
  catalogItems: InventoryItem[],
  ignoreLeadingZeros: boolean = true
): CatalogMatcher {
  const bySku = new Map<string, InventoryItem>();
  const byAlt = new Map<string, InventoryItem>();
  const byVendorSku = new Map<string, InventoryItem>();
  const byName = new Map<string, InventoryItem>();

  const indexBarcodeVariants = (
    map: Map<string, InventoryItem>,
    rawCode: string,
    item: InventoryItem,
    overwritePrimary: boolean = false
  ) => {
    const cleaned = cleanBarcodeValue(rawCode || '').toLowerCase();
    if (!cleaned) return;
    if (overwritePrimary || !map.has(cleaned)) map.set(cleaned, item);
    if (ignoreLeadingZeros) {
      const z = cleaned.replace(/^0+/, '');
      if (z && !map.has(z)) map.set(z, item);
    }
    // Strip trailing check digit for 11-14 digit numeric UPC/EAN codes so 11-digit POS SKUs match 12-digit UPCs
    if (/^\d{11,14}$/.test(cleaned)) {
      const noCheck = cleaned.slice(0, -1);
      if (noCheck.length >= 10 && !map.has(noCheck)) map.set(noCheck, item);
      if (ignoreLeadingZeros) {
        const noCheckZ = noCheck.replace(/^0+/, '');
        if (noCheckZ.length >= 6 && !map.has(noCheckZ)) map.set(noCheckZ, item);
      }
    }
  };

  const lookupBarcodeVariants = (
    map: Map<string, InventoryItem>,
    cleaned: string
  ): InventoryItem | undefined => {
    const direct = map.get(cleaned);
    if (direct) return direct;
    if (ignoreLeadingZeros) {
      const z = cleaned.replace(/^0+/, '');
      if (z) {
        const zHit = map.get(z);
        if (zHit) return zHit;
      }
    }
    if (/^\d{11,14}$/.test(cleaned)) {
      const noCheck = cleaned.slice(0, -1);
      if (noCheck.length >= 10) {
        const ncHit = map.get(noCheck);
        if (ncHit) return ncHit;
        if (ignoreLeadingZeros) {
          const ncz = noCheck.replace(/^0+/, '');
          if (ncz.length >= 6) {
            const nczHit = map.get(ncz);
            if (nczHit) return nczHit;
          }
        }
      }
    }
    return undefined;
  };

  for (const item of catalogItems) {
    if (item.sku) {
      indexBarcodeVariants(bySku, item.sku, item, true);
      indexBarcodeVariants(byAlt, item.sku, item, true);
    }

    if (item.caseBarcode) {
      indexBarcodeVariants(byAlt, item.caseBarcode, item, false);
      indexBarcodeVariants(bySku, item.caseBarcode, item, false);
    }

    if (item.alternateBarcodes && item.alternateBarcodes.length > 0) {
      for (const alt of item.alternateBarcodes) {
        if (alt) {
          indexBarcodeVariants(byAlt, alt, item, false);
          indexBarcodeVariants(bySku, alt, item, false);
        }
      }
    }

    if (item.vendorSku) {
      indexBarcodeVariants(byVendorSku, item.vendorSku, item, false);
    }

    const normName = normalizeDescriptionForMatch(item.name || '');
    if (normName && !byName.has(normName)) {
      byName.set(normName, item);
    }
  }

  return {
    matchField: (rawVal: string, targetField: CatalogMatchTargetField): InventoryItem | undefined => {
      const trimmed = (rawVal || '').trim();
      if (!trimmed) return undefined;

      if (targetField === 'name') {
        const norm = normalizeDescriptionForMatch(trimmed);
        return norm ? byName.get(norm) : undefined;
      }

      const cleaned = cleanBarcodeValue(trimmed).toLowerCase();
      if (!cleaned) return undefined;

      if (targetField === 'sku') {
        return lookupBarcodeVariants(bySku, cleaned);
      }
      if (targetField === 'alternateBarcodes') {
        return lookupBarcodeVariants(byAlt, cleaned);
      }
      if (targetField === 'vendorSku') {
        return (
          lookupBarcodeVariants(byVendorSku, cleaned) ||
          lookupBarcodeVariants(bySku, cleaned)
        );
      }
      return undefined;
    },
  };
}

export interface DbfRowMatchResult {
  matchedItem?: InventoryItem;
  matchedVia: 'primary' | 'fallback' | null;
  primaryRawValue: string;
  fallbackRawValue: string;
}

function extractMatchingRule(
  ruleOrProfile: DbfProductMatchingRule | DbfFieldMappingProfile
): DbfProductMatchingRule {
  if ('primaryMatch' in ruleOrProfile && ruleOrProfile.primaryMatch) {
    return {
      primaryDbfCol: ruleOrProfile.primaryMatch.dbfColumn || '',
      primaryTargetField: ruleOrProfile.primaryMatch.targetField || 'sku',
      fallbackDbfCol: ruleOrProfile.fallbackMatch?.dbfColumn || '',
      fallbackTargetField: ruleOrProfile.fallbackMatch?.targetField || 'vendorSku',
      ignoreLeadingZeros:
        ruleOrProfile.normalizeLeadingZeros !== undefined
          ? ruleOrProfile.normalizeLeadingZeros
          : true,
      onlyUpdateMatched: Boolean(ruleOrProfile.matchingRule?.onlyUpdateMatched),
    };
  }
  if ('matchingRule' in ruleOrProfile && ruleOrProfile.matchingRule) {
    return ruleOrProfile.matchingRule;
  }
  return ruleOrProfile as DbfProductMatchingRule;
}

const headerIndexCache = new WeakMap<string[], Map<string, number>>();

function getCachedHeaderIndex(headers: string[], columnName: string | undefined): number {
  if (!columnName) return -1;
  let map = headerIndexCache.get(headers);
  if (!map) {
    map = new Map<string, number>();
    headerIndexCache.set(headers, map);
  }
  const cached = map.get(columnName);
  if (cached !== undefined) return cached;
  const idx = findHeaderIndexByName(headers, columnName);
  map.set(columnName, idx);
  return idx;
}

export function matchDbfRowToCatalog(
  row: string[],
  headers: string[],
  ruleOrProfile: DbfProductMatchingRule | DbfFieldMappingProfile,
  matcher: CatalogMatcher
): DbfRowMatchResult {
  const rule = extractMatchingRule(ruleOrProfile);
  const primaryColIdx = getCachedHeaderIndex(headers, rule.primaryDbfCol);
  const fallbackColIdx = getCachedHeaderIndex(headers, rule.fallbackDbfCol);

  const primaryRawValue =
    primaryColIdx >= 0 && row[primaryColIdx] ? String(row[primaryColIdx]).trim() : '';
  const fallbackRawValue =
    fallbackColIdx >= 0 && row[fallbackColIdx] ? String(row[fallbackColIdx]).trim() : '';

  if (primaryRawValue) {
    const primaryHit = matcher.matchField(primaryRawValue, rule.primaryTargetField);
    if (primaryHit) {
      return {
        matchedItem: primaryHit,
        matchedVia: 'primary',
        primaryRawValue,
        fallbackRawValue,
      };
    }
  }

  if (fallbackRawValue && rule.fallbackDbfCol) {
    const fallbackHit = matcher.matchField(fallbackRawValue, rule.fallbackTargetField);
    if (fallbackHit) {
      return {
        matchedItem: fallbackHit,
        matchedVia: 'fallback',
        primaryRawValue,
        fallbackRawValue,
      };
    }
  }

  return {
    matchedItem: undefined,
    matchedVia: null,
    primaryRawValue,
    fallbackRawValue,
  };
}

/**
 * Yields control back to the browser main thread so animations, scrolling, and touch inputs never pause during large DBF syncs.
 */
export function yieldToBrowserMainThread(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

export interface DbfSampleMatchEntry {
  rowIndex: number;
  values: string[];
  rawRow: string[];
  matchedItem?: InventoryItem;
  matchedVia: 'primary' | 'fallback' | null;
  primaryRawValue: string;
  fallbackRawValue: string;
  primaryValue: string;
  fallbackValue: string;
}

export interface DbfMatchDiagnostics {
  totalRows: number;
  matchedPrimary: number;
  matchedFallback: number;
  unmatchedNew: number;
  primaryMatchedCount: number;
  fallbackMatchedCount: number;
  unmatchedCount: number;
  sampleMatches: DbfSampleMatchEntry[];
  sampleRowMatches: DbfSampleMatchEntry[];
}

/**
 * Computes live catalog match statistics and sample row previews.
 * Supports both `(headers, rows, profile, catalogItems, maxSampleRows)` and
 * `(rows, headers, ruleOrProfile, catalogItems, maxSampleRows)` argument orders!
 */
export function computeDbfMatchDiagnostics(
  arg1: string[] | string[][],
  arg2: string[][] | string[],
  ruleOrProfile: DbfProductMatchingRule | DbfFieldMappingProfile,
  catalogItems: InventoryItem[],
  maxSampleRows: number = 25
): DbfMatchDiagnostics {
  const isArg1Headers =
    Array.isArray(arg1) && (arg1.length === 0 || typeof arg1[0] === 'string');
  const headers: string[] = isArg1Headers ? (arg1 as string[]) : (arg2 as string[]);
  const rows: string[][] = isArg1Headers ? (arg2 as string[][]) : (arg1 as string[][]);

  const rule = extractMatchingRule(ruleOrProfile);
  const matcher = createCatalogMatcher(catalogItems || [], rule.ignoreLeadingZeros);
  const primaryColIdx = findHeaderIndexByName(headers, rule.primaryDbfCol);
  const fallbackColIdx = findHeaderIndexByName(headers, rule.fallbackDbfCol);

  let primaryMatchedCount = 0;
  let fallbackMatchedCount = 0;
  let unmatchedCount = 0;
  const sampleMatches: DbfSampleMatchEntry[] = [];

  // Cap live UI preview scanning to 5,000 rows so huge DBF files never block the UI thread
  const scanLimit = Math.min(rows.length, 5000);

  for (let i = 0; i < scanLimit; i++) {
    const row = rows[i];
    if (!Array.isArray(row)) continue;

    const primaryRawValue =
      primaryColIdx >= 0 && row[primaryColIdx] ? String(row[primaryColIdx]).trim() : '';
    const fallbackRawValue =
      fallbackColIdx >= 0 && row[fallbackColIdx] ? String(row[fallbackColIdx]).trim() : '';

    let matchedItem: InventoryItem | undefined;
    let matchedVia: 'primary' | 'fallback' | null = null;

    if (primaryRawValue) {
      const primaryHit = matcher.matchField(primaryRawValue, rule.primaryTargetField);
      if (primaryHit) {
        matchedItem = primaryHit;
        matchedVia = 'primary';
      }
    }

    if (!matchedItem && fallbackRawValue && rule.fallbackDbfCol) {
      const fallbackHit = matcher.matchField(fallbackRawValue, rule.fallbackTargetField);
      if (fallbackHit) {
        matchedItem = fallbackHit;
        matchedVia = 'fallback';
      }
    }

    if (matchedVia === 'primary') {
      primaryMatchedCount++;
    } else if (matchedVia === 'fallback') {
      fallbackMatchedCount++;
    } else {
      unmatchedCount++;
    }

    if (sampleMatches.length < maxSampleRows) {
      sampleMatches.push({
        rowIndex: i,
        values: row,
        rawRow: row,
        matchedItem,
        matchedVia,
        primaryRawValue,
        fallbackRawValue,
        primaryValue: primaryRawValue,
        fallbackValue: fallbackRawValue,
      });
    }
  }

  return {
    totalRows: rows.length,
    matchedPrimary: primaryMatchedCount,
    matchedFallback: fallbackMatchedCount,
    unmatchedNew: unmatchedCount,
    primaryMatchedCount,
    fallbackMatchedCount,
    unmatchedCount,
    sampleMatches,
    sampleRowMatches: sampleMatches,
  };
}

/**
 * Converts a `DbfFieldMappingProfile` into a `CsvColumnMapping`.
 * Supports both `(profile, headers)` and `(headers, profile)` argument orders!
 */
export function profileToCsvColumnMapping(
  arg1: DbfFieldMappingProfile | string[],
  arg2: string[] | DbfFieldMappingProfile
): CsvColumnMapping {
  const headers: string[] = Array.isArray(arg1) ? arg1 : (arg2 as string[]);
  const rawProfile: DbfFieldMappingProfile = Array.isArray(arg1)
    ? (arg2 as DbfFieldMappingProfile)
    : arg1;
  const profile = syncDbfProfileFields(rawProfile, headers);

  const guessed = guessColumnMapping(headers);
  const idxOr = (colName: string | undefined, fallbackIdx: number): number => {
    if (colName === undefined) return fallbackIdx;
    if (colName === '') return -1;
    const found = findHeaderIndexByName(headers, colName);
    return found !== -1 ? found : fallbackIdx;
  };

  return {
    skuCol: idxOr(profile.columns.skuCol || profile.skuColName, guessed.skuCol),
    alternateBarcodesCol: idxOr(
      profile.columns.alternateBarcodesCol || profile.alternateBarcodesColName,
      guessed.alternateBarcodesCol
    ),
    vendorCol: idxOr(profile.columns.vendorCol || profile.vendorColName, guessed.vendorCol),
    vendorSkuCol: idxOr(
      profile.columns.vendorSkuCol || profile.vendorSkuColName,
      guessed.vendorSkuCol
    ),
    nameCol: idxOr(profile.columns.nameCol || profile.nameColName, guessed.nameCol),
    sizeCol: idxOr(profile.columns.sizeCol || profile.sizeColName, guessed.sizeCol ?? -1),
    expectedCol: idxOr(
      profile.columns.expectedQtyCol || profile.expectedQtyColName,
      guessed.expectedCol
    ),
    minStockCol: idxOr(profile.columns.reorderPointCol, guessed.minStockCol ?? -1),
    categoryCol: idxOr(
      profile.columns.categoryCol || profile.categoryColName,
      guessed.categoryCol
    ),
    locationCol: idxOr(
      profile.columns.locationCol || profile.locationColName,
      guessed.locationCol
    ),
    costCol: idxOr(profile.columns.costCol || profile.costColName, guessed.costCol),
    sellingPriceCol: idxOr(
      profile.columns.sellingPriceCol || profile.sellingPriceColName,
      guessed.sellingPriceCol
    ),
    unitCol: guessed.unitCol,
  };
}

/**
 * Singleton Windows-1252 TextDecoder reused across all DBF records so parsing 10,000+ rows is instantaneous.
 */
const sharedWin1252Decoder: TextDecoder | null = (() => {
  try {
    return new TextDecoder('windows-1252');
  } catch {
    return null;
  }
})();

/**
 * Decodes a byte slice using Windows-1252 / ISO-8859-1 / ASCII so MicroBiz DOS/Windows strings never fail.
 */
function decodeDbfBytes(bytes: Uint8Array): string {
  if (sharedWin1252Decoder) {
    try {
      return sharedWin1252Decoder.decode(bytes);
    } catch {
      // fall through to manual ASCII/Latin1 loop
    }
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) break;
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

/**
 * Formats a single binary field value from a dBase III/IV/V or Visual FoxPro (.DBF) record.
 */
function parseDbfFieldValue(
  fieldBytes: Uint8Array,
  field: DbfFieldDescriptor,
  dataView: DataView,
  byteOffset: number
): string {
  const type = field.type.toUpperCase();

  // Visual FoxPro 4-byte binary Integer ('I')
  if (type === 'I' && field.length === 4) {
    const intVal = dataView.getInt32(byteOffset, true);
    return String(intVal);
  }

  // Visual FoxPro 8-byte Currency ('Y') stored as Int64 * 10000
  if (type === 'Y' && field.length === 8) {
    try {
      const low = dataView.getUint32(byteOffset, true);
      const high = dataView.getInt32(byteOffset + 4, true);
      const combined = high * 4294967296 + low;
      const currencyVal = combined / 10000;
      return currencyVal.toFixed(field.decimalCount || 2);
    } catch {
      return '0';
    }
  }

  // Visual FoxPro 8-byte IEEE Double ('B') or 8-byte Float ('O')
  if ((type === 'B' || type === 'O') && field.length === 8) {
    const floatVal = dataView.getFloat64(byteOffset, true);
    if (isNaN(floatVal) || !isFinite(floatVal)) return '0';
    return field.decimalCount > 0 ? floatVal.toFixed(field.decimalCount) : String(floatVal);
  }

  // Visual FoxPro 8-byte DateTime ('T'): 4-byte Julian Day Number + 4-byte milliseconds since midnight
  if (type === 'T' && field.length === 8) {
    try {
      const julianDay = dataView.getInt32(byteOffset, true);
      const msSinceMidnight = dataView.getInt32(byteOffset + 4, true);
      if (julianDay > 0) {
        const a = julianDay + 32044;
        const b = Math.floor((4 * a + 3) / 146097);
        const c = a - Math.floor((146097 * b) / 4);
        const d = Math.floor((4 * c + 3) / 1461);
        const e = c - Math.floor((1461 * d) / 4);
        const m = Math.floor((5 * e + 2) / 153);
        const day = e - Math.floor((153 * m + 2) / 5) + 1;
        const month = m + 3 - 12 * Math.floor(m / 10);
        const year = 100 * b + d - 4800 + Math.floor(m / 10);
        if (year >= 1970 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
          const totalSec = Math.max(0, Math.floor(msSinceMidnight / 1000));
          const hh = String(Math.floor(totalSec / 3600) % 24).padStart(2, '0');
          const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
          const ss = String(totalSec % 60).padStart(2, '0');
          const ymd = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          return msSinceMidnight > 0 ? `${ymd} ${hh}:${mm}:${ss}` : ymd;
        }
      }
      return '';
    } catch {
      return '';
    }
  }

  const rawStr = decodeDbfBytes(fieldBytes).replace(/\0/g, '').trim();

  if (type === 'N' || type === 'F') {
    if (!rawStr || rawStr === '*' || rawStr === '.') return '0';
    const num = Number(rawStr);
    if (!isNaN(num)) {
      return rawStr;
    }
    return '0';
  }

  if (type === 'L') {
    const upper = rawStr.toUpperCase();
    if (upper === 'T' || upper === 'Y' || upper === '1') return 'TRUE';
    if (upper === 'F' || upper === 'N' || upper === '0') return 'FALSE';
    return '';
  }

  if (type === 'D' && rawStr.length === 8 && /^\d{8}$/.test(rawStr)) {
    return `${rawStr.slice(0, 4)}-${rawStr.slice(4, 6)}-${rawStr.slice(6, 8)}`;
  }

  return rawStr;
}

/**
 * Reads a local File or Blob (such as a 300 MB INVOICE.DBF on Android) using `file.slice()`
 * so only the 64 KB DBF header + the most recent `maxKeepRecords` rows (~2 MB) are read into RAM.
 * Prevents OutOfMemoryError on Android WebView when opening huge multi-year .DBF files.
 */
export async function readFileAsTailTrimmedDbfBuffer(
  file: Blob & { name?: string },
  maxKeepRecords: number = 45000
): Promise<ArrayBuffer> {
  const fileName = (file.name || '').toLowerCase();
  const isLikelyCsv = fileName.endsWith('.csv') || fileName.endsWith('.txt');
  // For files under 8 MB or CSV files, read normally
  if (isLikelyCsv || file.size <= 8 * 1024 * 1024 || maxKeepRecords <= 0) {
    return file.arrayBuffer();
  }

  try {
    const headSliceLen = Math.min(65536, file.size);
    const headBuffer = await file.slice(0, headSliceLen).arrayBuffer();
    if (headBuffer.byteLength < 64) {
      return file.arrayBuffer();
    }

    const view = new DataView(headBuffer);
    const uint8 = new Uint8Array(headBuffer);
    const recordCount = view.getUint32(4, true);
    const headerLength = view.getUint16(8, true);
    const recordLength = view.getUint16(10, true);

    if (
      headerLength < 32 ||
      headerLength >= headBuffer.byteLength ||
      recordLength < 4 ||
      recordLength > 65535
    ) {
      return file.arrayBuffer();
    }

    let startRecordOffset = headerLength;
    if (
      startRecordOffset < uint8.byteLength &&
      uint8[startRecordOffset] !== 0x20 &&
      uint8[startRecordOffset] !== 0x2a
    ) {
      if (
        startRecordOffset + 1 < uint8.byteLength &&
        (uint8[startRecordOffset + 1] === 0x20 || uint8[startRecordOffset + 1] === 0x2a)
      ) {
        startRecordOffset = headerLength + 1;
      } else if (
        startRecordOffset > 32 &&
        (uint8[startRecordOffset - 1] === 0x20 || uint8[startRecordOffset - 1] === 0x2a)
      ) {
        startRecordOffset = headerLength - 1;
      }
    }

    const physicalMaxRecords = Math.floor(
      Math.max(0, file.size - startRecordOffset) / recordLength
    );
    const totalRecords = physicalMaxRecords;

    if (totalRecords <= maxKeepRecords) {
      return file.arrayBuffer();
    }

    const skipRecords = totalRecords - maxKeepRecords;
    const tailStartOffset = startRecordOffset + skipRecords * recordLength;
    const tailByteLength = maxKeepRecords * recordLength;
    if (tailStartOffset + tailByteLength > file.size) {
      return file.arrayBuffer();
    }

    const tailBuffer = await file
      .slice(tailStartOffset, tailStartOffset + tailByteLength)
      .arrayBuffer();
    const tailUint8 = new Uint8Array(tailBuffer);
    const actualRecords = Math.floor(tailUint8.byteLength / recordLength);
    const usableTailBytes = actualRecords * recordLength;

    const trimmed = new Uint8Array(startRecordOffset + usableTailBytes + 1);
    trimmed.set(uint8.subarray(0, startRecordOffset), 0);
    trimmed.set(tailUint8.subarray(0, usableTailBytes), startRecordOffset);
    trimmed[startRecordOffset + usableTailBytes] = 0x1a;

    const trimmedView = new DataView(trimmed.buffer);
    trimmedView.setUint32(4, actualRecords, true);
    trimmedView.setUint16(8, startRecordOffset, true);
    return trimmed.buffer;
  } catch {
    return file.arrayBuffer();
  }
}

/**
 * Parses a binary dBase III / IV / V or Visual FoxPro (.dbf) ArrayBuffer (such as MicroBiz PRODUCT.DBF)
 * into the standard ParsedCsvData structure used across the app.
 */
export function parseDbfBuffer(
  buffer: ArrayBuffer,
  options?: { maxTailRecords?: number }
): ParsedCsvData {
  if (!buffer || buffer.byteLength < 32) {
    throw new Error('The .DBF file is too small or empty to contain a valid dBase/FoxPro header.');
  }

  const dataView = new DataView(buffer);
  const uint8 = new Uint8Array(buffer);

  const version = uint8[0];
  const recordCount = dataView.getUint32(4, true);
  let headerLength = dataView.getUint16(8, true);
  let recordLength = dataView.getUint16(10, true);

  if (headerLength < 32 || headerLength > buffer.byteLength) {
    // Fallback: scan for 0x0D header terminator if headerLength was unusual
    let foundTerminator = -1;
    for (let pos = 32; pos + 32 <= Math.min(buffer.byteLength, 65535); pos += 32) {
      if (uint8[pos] === 0x0d) {
        foundTerminator = pos + 1;
        break;
      }
    }
    if (foundTerminator !== -1) {
      headerLength = foundTerminator;
    } else {
      throw new Error('Invalid .DBF file header structure. Make sure this is a MicroBiz PRODUCT.DBF file.');
    }
  }

  interface InternalDbfField extends DbfFieldDescriptor {
    isHidden: boolean;
  }

  const allFields: InternalDbfField[] = [];
  let offset = 32;

  // Field descriptors are 32 bytes each until 0x0D header terminator or headerLength
  while (offset + 32 <= headerLength && offset + 32 <= buffer.byteLength) {
    if (uint8[offset] === 0x0d || uint8[offset] === 0x00) {
      break;
    }

    const nameBytes = uint8.subarray(offset, offset + 11);
    const nullIndex = nameBytes.indexOf(0);
    const cleanNameBytes = nullIndex !== -1 ? nameBytes.subarray(0, nullIndex) : nameBytes;
    const rawFieldName = decodeDbfBytes(cleanNameBytes).replace(/[^\x20-\x7E]/g, '').trim();

    const fieldType = String.fromCharCode(uint8[offset + 11] || 0x43).toUpperCase();
    // In FoxPro / dBase, Character ('C') and Varchar ('V') fields can use a 16-bit length in bytes 16..17
    const isCharType = fieldType === 'C' || fieldType === 'V';
    const fieldLength = isCharType
      ? uint8[offset + 16] | (uint8[offset + 17] << 8)
      : uint8[offset + 16];
    const decimalCount = isCharType ? 0 : uint8[offset + 17];
    const fieldFlags = uint8[offset + 18];
    const isSystemNullFlags =
      fieldType === '0' ||
      rawFieldName.toUpperCase() === '_NULLFLAGS' ||
      (fieldFlags & 0x01) !== 0;

    if (fieldLength > 0) {
      allFields.push({
        name: rawFieldName || `COL_${allFields.length + 1}`,
        type: fieldType,
        length: fieldLength,
        decimalCount,
        isHidden: !rawFieldName || isSystemNullFlags,
      });
    }

    offset += 32;
  }

  const visibleFields = allFields.filter((f) => !f.isHidden);
  if (visibleFields.length === 0 && allFields.length > 0) {
    allFields.forEach((f) => {
      f.isHidden = false;
    });
  }

  const finalVisibleFields = allFields.filter((f) => !f.isHidden);
  if (finalVisibleFields.length === 0) {
    throw new Error('No readable column definitions found in the .DBF file header.');
  }

  const sumFieldLengths = 1 + allFields.reduce((acc, f) => acc + f.length, 0);
  if (recordLength < 1) {
    recordLength = sumFieldLengths;
  }

  // Auto-align start of records if headerLength is off by 1 byte in some FoxPro / dBase variants
  let startRecordOffset = headerLength;
  if (
    startRecordOffset < buffer.byteLength &&
    uint8[startRecordOffset] !== 0x20 &&
    uint8[startRecordOffset] !== 0x2a
  ) {
    if (
      startRecordOffset + 1 < buffer.byteLength &&
      (uint8[startRecordOffset + 1] === 0x20 || uint8[startRecordOffset + 1] === 0x2a)
    ) {
      startRecordOffset = headerLength + 1;
    } else if (
      startRecordOffset > 32 &&
      (uint8[startRecordOffset - 1] === 0x20 || uint8[startRecordOffset - 1] === 0x2a)
    ) {
      startRecordOffset = headerLength - 1;
    }
  }

  const headers = finalVisibleFields.map((f) => f.name);
  const physicalMaxRecords = Math.floor(
    Math.max(0, buffer.byteLength - startRecordOffset) / recordLength
  );
  const maxRecords = physicalMaxRecords;
  const maxTail =
    options?.maxTailRecords && options.maxTailRecords > 0
      ? options.maxTailRecords
      : 0;
  const startRecordIndex =
    maxTail > 0 && maxRecords > maxTail ? maxRecords - maxTail : 0;

  const extractRows = (includeSoftDeleted: boolean): string[][] => {
    const extracted: string[][] = [];
    let recordOffset = startRecordOffset + startRecordIndex * recordLength;

    for (let r = startRecordIndex; r < maxRecords; r++) {
      if (recordOffset + recordLength > buffer.byteLength) break;

      const deletionFlag = uint8[recordOffset];
      // 0x1A is EOF marker only if at the very end of the file
      if (deletionFlag === 0x1a && r >= maxRecords - 1) break;
      if (!includeSoftDeleted && deletionFlag === 0x2a) {
        recordOffset += recordLength;
        continue;
      }

      let fieldCursor = recordOffset + 1; // +1 for the deletion flag byte
      const rowValues: string[] = [];
      let hasAnyTextOrNumber = false;

      for (let f = 0; f < allFields.length; f++) {
        const field = allFields[f];
        if (fieldCursor + field.length > recordOffset + recordLength) {
          if (!field.isHidden) rowValues.push('');
          fieldCursor += field.length;
          continue;
        }

        if (field.isHidden) {
          fieldCursor += field.length;
          continue;
        }

        // Skip FoxPro Memo ('M'), General ('G'), or Picture ('P') pointer columns
        const upperType = field.type.toUpperCase();
        if (upperType === 'M' || upperType === 'G' || upperType === 'P') {
          rowValues.push('');
          fieldCursor += field.length;
          continue;
        }

        const slice = uint8.subarray(fieldCursor, fieldCursor + field.length);
        const val = parseDbfFieldValue(slice, field, dataView, fieldCursor);
        if (val.length > 0 && val !== '0' && val !== '0.00' && val !== 'FALSE') {
          hasAnyTextOrNumber = true;
        }
        rowValues.push(val);
        fieldCursor += field.length;
      }

      if (hasAnyTextOrNumber) {
        extracted.push(rowValues);
      }

      recordOffset += recordLength;
    }

    return extracted;
  };

  let rows = extractRows(false);
  if (rows.length === 0 && maxRecords > 0) {
    rows = extractRows(true);
  }

  // Build a preview rawText for compatibility with ParsedCsvData consumers
  const samplePreviewRows = rows.slice(0, 50);
  const rawText =
    headers.join(',') + '\n' + samplePreviewRows.map((r) => r.join(',')).join('\n');

  void version;

  return {
    headers,
    rows,
    rawText,
    fileType: 'dbf',
  };
}

/**
 * Non-blocking async version of `parseDbfBuffer` that time-slices binary row extraction
 * every ~10ms so 10,000+ row .DBF files never freeze the browser UI.
 */
export async function parseDbfBufferAsync(
  buffer: ArrayBuffer,
  options?: { maxTailRecords?: number }
): Promise<ParsedCsvData> {
  if (!buffer || buffer.byteLength < 32) {
    throw new Error('The .DBF file is too small or empty to contain a valid dBase/FoxPro header.');
  }

  const dataView = new DataView(buffer);
  const uint8 = new Uint8Array(buffer);

  const recordCount = dataView.getUint32(4, true);
  let headerLength = dataView.getUint16(8, true);
  let recordLength = dataView.getUint16(10, true);

  if (headerLength < 32 || headerLength > buffer.byteLength) {
    let foundTerminator = -1;
    for (let pos = 32; pos + 32 <= Math.min(buffer.byteLength, 65535); pos += 32) {
      if (uint8[pos] === 0x0d) {
        foundTerminator = pos + 1;
        break;
      }
    }
    if (foundTerminator !== -1) {
      headerLength = foundTerminator;
    } else {
      throw new Error('Invalid .DBF file header structure. Make sure this is a MicroBiz PRODUCT.DBF file.');
    }
  }

  interface InternalDbfField extends DbfFieldDescriptor {
    isHidden: boolean;
  }

  const allFields: InternalDbfField[] = [];
  let offset = 32;

  while (offset + 32 <= headerLength && offset + 32 <= buffer.byteLength) {
    if (uint8[offset] === 0x0d || uint8[offset] === 0x00) {
      break;
    }

    const nameBytes = uint8.subarray(offset, offset + 11);
    const nullIndex = nameBytes.indexOf(0);
    const cleanNameBytes = nullIndex !== -1 ? nameBytes.subarray(0, nullIndex) : nameBytes;
    const rawFieldName = decodeDbfBytes(cleanNameBytes).replace(/[^\x20-\x7E]/g, '').trim();

    const fieldType = String.fromCharCode(uint8[offset + 11] || 0x43).toUpperCase();
    const isCharType = fieldType === 'C' || fieldType === 'V';
    const fieldLength = isCharType
      ? uint8[offset + 16] | (uint8[offset + 17] << 8)
      : uint8[offset + 16];
    const decimalCount = isCharType ? 0 : uint8[offset + 17];
    const fieldFlags = uint8[offset + 18];
    const isSystemNullFlags =
      fieldType === '0' ||
      rawFieldName.toUpperCase() === '_NULLFLAGS' ||
      (fieldFlags & 0x01) !== 0;

    if (fieldLength > 0) {
      allFields.push({
        name: rawFieldName || `COL_${allFields.length + 1}`,
        type: fieldType,
        length: fieldLength,
        decimalCount,
        isHidden: !rawFieldName || isSystemNullFlags,
      });
    }

    offset += 32;
  }

  const visibleFields = allFields.filter((f) => !f.isHidden);
  if (visibleFields.length === 0 && allFields.length > 0) {
    allFields.forEach((f) => {
      f.isHidden = false;
    });
  }

  const finalVisibleFields = allFields.filter((f) => !f.isHidden);
  if (finalVisibleFields.length === 0) {
    throw new Error('No readable column definitions found in the .DBF file header.');
  }

  const sumFieldLengths = 1 + allFields.reduce((acc, f) => acc + f.length, 0);
  if (recordLength < 1) {
    recordLength = sumFieldLengths;
  }

  let startRecordOffset = headerLength;
  if (
    startRecordOffset < buffer.byteLength &&
    uint8[startRecordOffset] !== 0x20 &&
    uint8[startRecordOffset] !== 0x2a
  ) {
    if (
      startRecordOffset + 1 < buffer.byteLength &&
      (uint8[startRecordOffset + 1] === 0x20 || uint8[startRecordOffset + 1] === 0x2a)
    ) {
      startRecordOffset = headerLength + 1;
    } else if (
      startRecordOffset > 32 &&
      (uint8[startRecordOffset - 1] === 0x20 || uint8[startRecordOffset - 1] === 0x2a)
    ) {
      startRecordOffset = headerLength - 1;
    }
  }

  const headers = finalVisibleFields.map((f) => f.name);
  const physicalMaxRecords = Math.floor(
    Math.max(0, buffer.byteLength - startRecordOffset) / recordLength
  );
  const maxRecords = physicalMaxRecords;
  void recordCount;
  const maxTail =
    options?.maxTailRecords && options.maxTailRecords > 0
      ? options.maxTailRecords
      : 0;
  const startRecordIndex =
    maxTail > 0 && maxRecords > maxTail ? maxRecords - maxTail : 0;

  const extractRowsAsync = async (includeSoftDeleted: boolean): Promise<string[][]> => {
    const extracted: string[][] = [];
    let recordOffset = startRecordOffset + startRecordIndex * recordLength;
    let sliceStart = performance.now();

    for (let r = startRecordIndex; r < maxRecords; r++) {
      if ((r - startRecordIndex) > 0 && (r - startRecordIndex) % 800 === 0) {
        if (performance.now() - sliceStart > 10) {
          await yieldToBrowserMainThread();
          sliceStart = performance.now();
        }
      }

      if (recordOffset + recordLength > buffer.byteLength) break;

      const deletionFlag = uint8[recordOffset];
      if (deletionFlag === 0x1a && r >= maxRecords - 1) break;
      if (!includeSoftDeleted && deletionFlag === 0x2a) {
        recordOffset += recordLength;
        continue;
      }

      let fieldCursor = recordOffset + 1;
      const rowValues: string[] = [];
      let hasAnyTextOrNumber = false;

      for (let f = 0; f < allFields.length; f++) {
        const field = allFields[f];
        if (fieldCursor + field.length > recordOffset + recordLength) {
          if (!field.isHidden) rowValues.push('');
          fieldCursor += field.length;
          continue;
        }

        if (field.isHidden) {
          fieldCursor += field.length;
          continue;
        }

        const upperType = field.type.toUpperCase();
        if (upperType === 'M' || upperType === 'G' || upperType === 'P') {
          rowValues.push('');
          fieldCursor += field.length;
          continue;
        }

        const slice = uint8.subarray(fieldCursor, fieldCursor + field.length);
        const val = parseDbfFieldValue(slice, field, dataView, fieldCursor);
        if (val.length > 0 && val !== '0' && val !== '0.00' && val !== 'FALSE') {
          hasAnyTextOrNumber = true;
        }
        rowValues.push(val);
        fieldCursor += field.length;
      }

      if (hasAnyTextOrNumber) {
        extracted.push(rowValues);
      }

      recordOffset += recordLength;
    }

    return extracted;
  };

  let rows = await extractRowsAsync(false);
  if (rows.length === 0 && maxRecords > 0) {
    rows = await extractRowsAsync(true);
  }

  const samplePreviewRows = rows.slice(0, 50);
  const rawText =
    headers.join(',') + '\n' + samplePreviewRows.map((r) => r.join(',')).join('\n');

  return {
    headers,
    rows,
    rawText,
    fileType: 'dbf',
  };
}

/**
 * Parses either a MicroBiz PRODUCT.DBF binary ArrayBuffer or a CSV text export
 * directly into structured InventoryItem records with live POS on-hand stock (`expectedQty`).
 */
export function parseMicroBizBufferOrCsv(
  data: ArrayBuffer | string,
  fileName: string = 'PRODUCT.DBF',
  options?: {
    catalogItems?: InventoryItem[];
    customProfile?: DbfFieldMappingProfile;
  }
): {
  items: InventoryItem[];
  headers: string[];
  totalRows: number;
  format: 'dbf' | 'csv';
  matchedPrimaryCount?: number;
  matchedFallbackCount?: number;
  unmatchedCount?: number;
} {
  const lowerName = fileName.toLowerCase();
  const isDbf =
    lowerName.endsWith('.dbf') ||
    (typeof data !== 'string' &&
      data.byteLength >= 32 &&
      !lowerName.endsWith('.csv') &&
      !lowerName.endsWith('.txt'));

  let parsed: ParsedCsvData;
  let format: 'dbf' | 'csv' = 'dbf';

  if (isDbf && typeof data !== 'string') {
    parsed = parseDbfBuffer(data);
    format = 'dbf';
  } else {
    const text =
      typeof data === 'string'
        ? data
        : new TextDecoder('utf-8').decode(new Uint8Array(data));
    parsed = parseCsv(text);
    format = 'csv';
  }

  if (parsed.headers.length === 0 || parsed.rows.length === 0) {
    return { items: [], headers: parsed.headers, totalRows: 0, format };
  }

  const rawProfile =
    options?.customProfile || buildDefaultDbfMappingProfile('product', parsed.headers);
  const profile = syncDbfProfileFields(rawProfile, parsed.headers);
  const mapping = profileToCsvColumnMapping(profile, parsed.headers);

  const normHeaders = parsed.headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const catalogItems = options?.catalogItems || [];
  const matcher =
    catalogItems.length > 0
      ? createCatalogMatcher(catalogItems, profile.matchingRule.ignoreLeadingZeros)
      : null;

  // Data-driven column verification for MicroBiz PRODUCT.DBF:
  // In many MicroBiz installations, `UPC` or `BARCODE` is present in the header but blank on most rows,
  // while the actual product codes are in `SKU`, `STYLE`, `PROD_NUM`, `ITEM_NUM`, `ALU`, or `VEND_PART`.
  const sampleLimit = Math.min(parsed.rows.length, 250);
  const countPopulatedInCol = (colIdx: number): number => {
    if (colIdx < 0 || colIdx >= parsed.headers.length) return 0;
    let count = 0;
    for (let i = 0; i < sampleLimit; i++) {
      const val = parsed.rows[i]?.[colIdx] ? String(parsed.rows[i][colIdx]).trim() : '';
      if (val && val !== '0' && val !== '0.00' && val !== 'FALSE') {
        count++;
      }
    }
    return count;
  };

  const codeHeaderPatterns = [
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
    'upc',
    'barcode',
    'barcod',
    'scancode',
    'alu',
    'plu',
    'itemcode',
    'prodcode',
    'vendpart',
    'vpartno',
    'vendorsku',
    'code',
    'id',
  ];

  const candidateCodeCols: number[] = [];
  for (const pat of codeHeaderPatterns) {
    normHeaders.forEach((h, idx) => {
      if ((h === pat || h.includes(pat)) && !candidateCodeCols.includes(idx)) {
        // Avoid treating description/name or price/qty columns as code columns
        if (
          !h.includes('desc') &&
          !h.includes('price') &&
          !h.includes('cost') &&
          !h.includes('qty') &&
          !h.includes('onhand') &&
          !h.includes('tax') &&
          !h.includes('date')
        ) {
          candidateCodeCols.push(idx);
        }
      }
    });
  }

  // If mapping.skuCol is missing or empty on >= 80% of sample rows, pick the best populated code column
  const currentSkuPopulated = countPopulatedInCol(mapping.skuCol);
  if (mapping.skuCol < 0 || currentSkuPopulated < Math.max(1, sampleLimit * 0.1)) {
    let bestCol = mapping.skuCol;
    let bestScore = currentSkuPopulated;

    for (const colIdx of candidateCodeCols) {
      const pop = countPopulatedInCol(colIdx);
      let matchBonus = 0;
      if (matcher && pop > 0) {
        for (let i = 0; i < sampleLimit; i++) {
          const val = parsed.rows[i]?.[colIdx] ? String(parsed.rows[i][colIdx]).trim() : '';
          if (
            val &&
            (matcher.matchField(val, 'sku') ||
              matcher.matchField(val, 'alternateBarcodes') ||
              matcher.matchField(val, 'vendorSku'))
          ) {
            matchBonus += 3;
          }
        }
      }
      const totalScore = pop + matchBonus;
      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestCol = colIdx;
      }
    }

    // If still no header-matched code column had data, find the first text column with non-empty values
    if (bestCol < 0 || bestScore === 0) {
      for (let colIdx = 0; colIdx < parsed.headers.length; colIdx++) {
        if (colIdx === mapping.nameCol || colIdx === mapping.expectedCol) continue;
        const pop = countPopulatedInCol(colIdx);
        if (pop > bestScore) {
          bestScore = pop;
          bestCol = colIdx;
        }
      }
    }

    if (bestCol >= 0) {
      mapping.skuCol = bestCol;
    }
  }

  // Ensure nameCol points to a populated description column if current nameCol is empty
  if (mapping.nameCol < 0 || countPopulatedInCol(mapping.nameCol) === 0) {
    const namePatterns = [
      'descr',
      'desc',
      'desc1',
      'desc2',
      'descript',
      'description',
      'proddesc',
      'itemdesc',
      'name',
      'title',
      'item',
      'product',
    ];
    for (const pat of namePatterns) {
      const idx = normHeaders.findIndex(
        (h, i) => i !== mapping.skuCol && (h === pat || h.includes(pat)) && countPopulatedInCol(i) > 0
      );
      if (idx !== -1) {
        mapping.nameCol = idx;
        break;
      }
    }
  }

  // Ensure expectedCol points to a valid quantity column
  if (mapping.expectedCol < 0) {
    const qtyPatterns = [
      'onhand',
      'qtyonhnd',
      'qtyonhand',
      'qoh',
      'instock',
      'avail',
      'qtyavail',
      'stock',
      'qty',
      'quan',
      'quantity',
      'totalqty',
      'totqty',
      'curqty',
      'bal',
      'balance',
    ];
    for (const pat of qtyPatterns) {
      const idx = normHeaders.findIndex((h) => h === pat || h.includes(pat));
      if (idx !== -1) {
        mapping.expectedCol = idx;
        break;
      }
    }
  }

  // Extract optional MicroBiz PRODUCT.DBF embedded sales & on-order columns (MTD_SOLD, YTD_SOLD, QTY_SOLD, LAST_SOLD, ON_ORDER)
  const mtdSoldCol = normHeaders.findIndex((h) =>
    ['mtdsold', 'soldmtd', 'qtysoldmtd', 'monthkty', 'mtdqty'].includes(h)
  );
  const ytdSoldCol = normHeaders.findIndex((h) =>
    ['ytdsold', 'soldytd', 'qtysoldytd', 'qtysold', 'sold', 'totsold', 'ytdqty'].includes(h)
  );
  const lastSoldCol = normHeaders.findIndex((h) =>
    ['lastsold', 'lastsale', 'datesold', 'saldate'].includes(h)
  );
  const configuredOnOrderCol = profile.columns.onOrderQtyCol ?? profile.onOrderQtyColName;
  const onOrderCol =
    configuredOnOrderCol !== undefined && configuredOnOrderCol !== ''
      ? findHeaderIndexByName(parsed.headers, configuredOnOrderCol)
      : normHeaders.findIndex((h) =>
          [
            'onorder',
            'onord',
            'qtyonord',
            'qtyonorder',
            'qtyord',
            'orderqty',
            'poqty',
            'openpo',
            'qtyordered',
          ].includes(h)
        );
  const casePackCol =
    profile.columns.unitsPerCaseCol !== undefined && profile.columns.unitsPerCaseCol !== ''
      ? findHeaderIndexByName(parsed.headers, profile.columns.unitsPerCaseCol)
      : normHeaders.findIndex((h) => ['casepack', 'unitspercase', 'caseqty', 'pack'].includes(h));
  const minStockCol =
    profile.columns.reorderPointCol !== undefined && profile.columns.reorderPointCol !== ''
      ? findHeaderIndexByName(parsed.headers, profile.columns.reorderPointCol)
      : mapping.minStockCol !== undefined && mapping.minStockCol >= 0
      ? mapping.minStockCol
      : normHeaders.findIndex((h) =>
          ['reorder', 'minstock', 'reordpt', 'minqty', 'minimum', 'parlevel', 'reorderpt'].includes(h)
        );

  const countedColIdx = normHeaders.findIndex((h) =>
    ['counted', 'countedqty', 'actual', 'actualqty', 'physical'].includes(h)
  );
  const dayPriceColIdx = normHeaders.findIndex(
    (h, idx) =>
      idx !== mapping.sellingPriceCol &&
      idx !== mapping.costCol &&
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
  const notesColIdx = normHeaders.findIndex((h) => ['notes', 'note', 'comment'].includes(h));

  let matchedPrimaryCount = 0;
  let matchedFallbackCount = 0;
  let unmatchedCount = 0;
  const finalItems: InventoryItem[] = [];

  for (let r = 0; r < parsed.rows.length; r++) {
    const row = parsed.rows[r];
    if (!Array.isArray(row)) continue;

    const rawSku =
      mapping.skuCol >= 0 && row[mapping.skuCol] ? String(row[mapping.skuCol]).trim() : '';
    const rawAltBarcodes =
      mapping.alternateBarcodesCol >= 0 && row[mapping.alternateBarcodesCol]
        ? String(row[mapping.alternateBarcodesCol]).trim()
        : '';
    const rawVendor =
      mapping.vendorCol >= 0 && row[mapping.vendorCol] ? String(row[mapping.vendorCol]).trim() : '';
    const rawVendorSku =
      mapping.vendorSkuCol >= 0 && row[mapping.vendorSkuCol]
        ? String(row[mapping.vendorSkuCol]).trim()
        : '';
    const rawName =
      mapping.nameCol >= 0 && row[mapping.nameCol] ? String(row[mapping.nameCol]).trim() : '';

    // Collect all non-empty code values across all candidate code columns on this row
    const rowCodes: string[] = [];
    if (rawSku) rowCodes.push(rawSku);
    if (rawAltBarcodes) rowCodes.push(rawAltBarcodes);
    if (rawVendorSku) rowCodes.push(rawVendorSku);
    for (const cIdx of candidateCodeCols) {
      const val = row[cIdx] ? String(row[cIdx]).trim() : '';
      if (val && !rowCodes.includes(val)) {
        rowCodes.push(val);
      }
    }

    if (rowCodes.length === 0 && !rawName) continue;

    let matchRes: DbfRowMatchResult | null = matcher
      ? matchDbfRowToCatalog(row, parsed.headers, profile, matcher)
      : null;

    // If primary/fallback profile columns didn't hit, test all populated code columns and name on this row
    if (matcher && !matchRes?.matchedItem) {
      for (const codeVal of rowCodes) {
        const hit =
          matcher.matchField(codeVal, 'sku') ||
          matcher.matchField(codeVal, 'alternateBarcodes') ||
          matcher.matchField(codeVal, 'vendorSku');
        if (hit) {
          matchRes = {
            matchedItem: hit,
            matchedVia: 'fallback',
            primaryRawValue: rawSku || codeVal,
            fallbackRawValue: codeVal,
          };
          break;
        }
      }
      if (!matchRes?.matchedItem && rawName) {
        const nameHit = matcher.matchField(rawName, 'name');
        if (nameHit) {
          matchRes = {
            matchedItem: nameHit,
            matchedVia: 'fallback',
            primaryRawValue: rawSku,
            fallbackRawValue: rawName,
          };
        }
      }
    }

    const candidateSku = (
      matchRes?.matchedItem?.sku ||
      rawSku ||
      rowCodes[0] ||
      rawVendorSku ||
      rawAltBarcodes ||
      (rawName ? `MB-${r + 1}` : '')
    ).trim();
    if (!candidateSku) continue;

    const expectedRaw =
      mapping.expectedCol >= 0 && row[mapping.expectedCol] ? String(row[mapping.expectedCol]) : '0';
    const parsedExpected = parseFloat(expectedRaw.replace(/[^0-9.-]/g, ''));
    const expectedQty = isNaN(parsedExpected) ? 0 : Math.max(0, parsedExpected);

    let countedQty = 0;
    if (countedColIdx >= 0 && row[countedColIdx]) {
      const parsedCounted = parseFloat(String(row[countedColIdx]).replace(/[^0-9.-]/g, ''));
      if (!isNaN(parsedCounted)) countedQty = Math.max(0, parsedCounted);
    }

    const costRaw =
      mapping.costCol >= 0 && row[mapping.costCol] ? String(row[mapping.costCol]) : '';
    const parsedCost = parseFloat(costRaw.replace(/[^0-9.-]/g, ''));
    const cost = !isNaN(parsedCost) && parsedCost > 0 ? parsedCost : undefined;

    const sellingPriceRaw =
      mapping.sellingPriceCol !== undefined &&
      mapping.sellingPriceCol >= 0 &&
      row[mapping.sellingPriceCol]
        ? String(row[mapping.sellingPriceCol])
        : '';
    const parsedSellingPrice = parseFloat(sellingPriceRaw.replace(/[^0-9.-]/g, ''));
    const sellingPrice =
      !isNaN(parsedSellingPrice) && parsedSellingPrice > 0 ? parsedSellingPrice : undefined;

    const dayPriceRaw =
      dayPriceColIdx >= 0 && row[dayPriceColIdx] ? String(row[dayPriceColIdx]) : '';
    const parsedDayPrice = parseFloat(dayPriceRaw.replace(/[^0-9.-]/g, ''));
    const dayPrice =
      !isNaN(parsedDayPrice) && parsedDayPrice > 0 ? parsedDayPrice : undefined;

    const category =
      mapping.categoryCol >= 0 && row[mapping.categoryCol]
        ? String(row[mapping.categoryCol]).trim() || undefined
        : undefined;
    const location =
      mapping.locationCol >= 0 && row[mapping.locationCol]
        ? String(row[mapping.locationCol]).trim() || undefined
        : undefined;
    const size =
      mapping.sizeCol !== undefined && mapping.sizeCol >= 0 && row[mapping.sizeCol]
        ? String(row[mapping.sizeCol]).trim() || undefined
        : undefined;
    const unit =
      mapping.unitCol >= 0 && row[mapping.unitCol]
        ? String(row[mapping.unitCol]).trim() || undefined
        : undefined;
    const notes =
      notesColIdx >= 0 && row[notesColIdx] ? String(row[notesColIdx]).trim() || '' : '';

    const extraBarcodesPool = [rawAltBarcodes, ...rowCodes.slice(1)].filter(Boolean).join(',');
    const parsedAltBarcodes = extraBarcodesPool
      ? Array.from(
          new Set(
            extraBarcodesPool
              .split(/[,;|\r\n]+/)
              .map((code) => cleanBarcodeValue(code))
              .filter(
                (code) => code.length > 0 && code.toLowerCase() !== candidateSku.toLowerCase()
              )
          )
        )
      : [];

    const resolvedVendorName = rawVendor
      ? resolveVendorDisplayName(rawVendor)
      : undefined;

    const item: InventoryItem = {
      id: `item_${Date.now()}_${r}_${Math.random().toString(36).slice(2, 7)}`,
      sku: candidateSku,
      alternateBarcodes: parsedAltBarcodes.length > 0 ? parsedAltBarcodes : undefined,
      vendor: resolvedVendorName || undefined,
      vendorSku: rawVendorSku || undefined,
      name: rawName || `Item ${candidateSku}`,
      size,
      category,
      location,
      expectedQty,
      countedQty,
      cost,
      dayPrice,
      sellingPrice,
      unit,
      notes,
    };

    // PRODUCT.DBF is used strictly for syncing product quantities & catalog attributes (sales come from INVOICE.DBF & PO_HI.DBF)
    void mtdSoldCol;
    void ytdSoldCol;
    void lastSoldCol;
    if (onOrderCol !== -1 && row[onOrderCol]) {
      const val = parseFloat(String(row[onOrderCol]).replace(/[^0-9.-]/g, ''));
      if (!isNaN(val) && val >= 0) item.onOrderQty = Math.round(val);
    }
    if (casePackCol !== -1 && row[casePackCol]) {
      const val = parseInt(String(row[casePackCol]).replace(/[^0-9]/g, ''), 10);
      if (!isNaN(val) && val > 1) item.unitsPerCase = val;
    }
    if (minStockCol !== -1 && row[minStockCol]) {
      const val = parseFloat(String(row[minStockCol]).replace(/[^0-9.-]/g, ''));
      if (!isNaN(val) && val >= 0) item.minStock = Math.round(val);
    }

    if (matcher && matchRes) {
      if (matchRes.matchedItem) {
        if (matchRes.matchedVia === 'primary') matchedPrimaryCount++;
        else if (matchRes.matchedVia === 'fallback') matchedFallbackCount++;

        const existing = matchRes.matchedItem;
        const incomingSku = (item.sku || '').trim();
        const existingSkuLower = existing.sku.trim().toLowerCase();
        const mergedAltSet = new Set<string>();
        (existing.alternateBarcodes || []).forEach((b) => {
          if (b.trim() && b.trim().toLowerCase() !== existingSkuLower) mergedAltSet.add(b.trim());
        });
        (item.alternateBarcodes || []).forEach((b) => {
          if (b.trim() && b.trim().toLowerCase() !== existingSkuLower) mergedAltSet.add(b.trim());
        });
        if (
          incomingSku &&
          incomingSku.toLowerCase() !== existingSkuLower &&
          !incomingSku.toUpperCase().startsWith('ITEM-')
        ) {
          mergedAltSet.add(incomingSku);
        }

        finalItems.push({
          ...item,
          id: existing.id,
          sku: existing.sku,
          alternateBarcodes: mergedAltSet.size > 0 ? Array.from(mergedAltSet) : undefined,
          name: item.name && !item.name.startsWith('Item ') ? item.name : existing.name,
          vendor:
            item.vendor ||
            (existing.vendor ? resolveVendorDisplayName(existing.vendor) : undefined),
          vendorSku: item.vendorSku || existing.vendorSku,
          size: item.size || existing.size,
          category:
            item.category && item.category !== 'General' ? item.category : existing.category,
          location: item.location || existing.location,
          cost: item.cost !== undefined ? item.cost : existing.cost,
          dayPrice: item.dayPrice !== undefined ? item.dayPrice : existing.dayPrice,
          sellingPrice:
            item.sellingPrice !== undefined ? item.sellingPrice : existing.sellingPrice,
          unitsPerCase: item.unitsPerCase ?? existing.unitsPerCase,
          minStock: item.minStock ?? existing.minStock,
        });
      } else {
        unmatchedCount++;
        finalItems.push(item);
      }
    } else {
      finalItems.push(item);
    }
  }

  return {
    items: finalItems,
    headers: parsed.headers,
    totalRows: parsed.rows.length,
    format,
    matchedPrimaryCount,
    matchedFallbackCount,
    unmatchedCount,
  };
}

/**
 * Non-blocking async version of `parseMicroBizBufferOrCsv` that yields to the main UI thread
 * during binary DBF decoding and catalog row matching so the app never pauses.
 */
export async function parseMicroBizBufferOrCsvAsync(
  data: ArrayBuffer | string,
  fileName: string = 'PRODUCT.DBF',
  options?: {
    catalogItems?: InventoryItem[];
    customProfile?: DbfFieldMappingProfile;
  }
): Promise<{
  items: InventoryItem[];
  headers: string[];
  totalRows: number;
  format: 'dbf' | 'csv';
  matchedPrimaryCount?: number;
  matchedFallbackCount?: number;
  unmatchedCount?: number;
}> {
  const lowerName = fileName.toLowerCase();
  const isDbf =
    lowerName.endsWith('.dbf') ||
    (typeof data !== 'string' &&
      data.byteLength >= 32 &&
      !lowerName.endsWith('.csv') &&
      !lowerName.endsWith('.txt'));

  let parsed: ParsedCsvData;
  let format: 'dbf' | 'csv' = 'dbf';

  if (isDbf && typeof data !== 'string') {
    parsed = await parseDbfBufferAsync(data);
    format = 'dbf';
  } else {
    const text =
      typeof data === 'string'
        ? data
        : new TextDecoder('utf-8').decode(new Uint8Array(data));
    await yieldToBrowserMainThread();
    parsed = parseCsv(text);
    format = 'csv';
  }

  await yieldToBrowserMainThread();

  if (parsed.headers.length === 0 || parsed.rows.length === 0) {
    return { items: [], headers: parsed.headers, totalRows: 0, format };
  }

  const rawProfile =
    options?.customProfile || buildDefaultDbfMappingProfile('product', parsed.headers);
  const profile = syncDbfProfileFields(rawProfile, parsed.headers);
  const mapping = profileToCsvColumnMapping(profile, parsed.headers);

  const normHeaders = parsed.headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const catalogItems = options?.catalogItems || [];
  const matcher =
    catalogItems.length > 0
      ? createCatalogMatcher(catalogItems, profile.matchingRule.ignoreLeadingZeros)
      : null;

  const sampleLimit = Math.min(parsed.rows.length, 250);
  const countPopulatedInCol = (colIdx: number): number => {
    if (colIdx < 0 || colIdx >= parsed.headers.length) return 0;
    let count = 0;
    for (let i = 0; i < sampleLimit; i++) {
      const val = parsed.rows[i]?.[colIdx] ? String(parsed.rows[i][colIdx]).trim() : '';
      if (val && val !== '0' && val !== '0.00' && val !== 'FALSE') {
        count++;
      }
    }
    return count;
  };

  const codeHeaderPatterns = [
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
    'upc',
    'barcode',
    'barcod',
    'scancode',
    'alu',
    'plu',
    'itemcode',
    'prodcode',
    'vendpart',
    'vpartno',
    'vendorsku',
    'code',
    'id',
  ];

  const candidateCodeCols: number[] = [];
  for (const pat of codeHeaderPatterns) {
    normHeaders.forEach((h, idx) => {
      if ((h === pat || h.includes(pat)) && !candidateCodeCols.includes(idx)) {
        if (
          !h.includes('desc') &&
          !h.includes('price') &&
          !h.includes('cost') &&
          !h.includes('qty') &&
          !h.includes('onhand') &&
          !h.includes('tax') &&
          !h.includes('date')
        ) {
          candidateCodeCols.push(idx);
        }
      }
    });
  }

  const currentSkuPopulated = countPopulatedInCol(mapping.skuCol);
  if (mapping.skuCol < 0 || currentSkuPopulated < Math.max(1, sampleLimit * 0.1)) {
    let bestCol = mapping.skuCol;
    let bestScore = currentSkuPopulated;

    for (const colIdx of candidateCodeCols) {
      const pop = countPopulatedInCol(colIdx);
      let matchBonus = 0;
      if (matcher && pop > 0) {
        for (let i = 0; i < sampleLimit; i++) {
          const val = parsed.rows[i]?.[colIdx] ? String(parsed.rows[i][colIdx]).trim() : '';
          if (
            val &&
            (matcher.matchField(val, 'sku') ||
              matcher.matchField(val, 'alternateBarcodes') ||
              matcher.matchField(val, 'vendorSku'))
          ) {
            matchBonus += 3;
          }
        }
      }
      const totalScore = pop + matchBonus;
      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestCol = colIdx;
      }
    }

    if (bestCol < 0 || bestScore === 0) {
      for (let colIdx = 0; colIdx < parsed.headers.length; colIdx++) {
        if (colIdx === mapping.nameCol || colIdx === mapping.expectedCol) continue;
        const pop = countPopulatedInCol(colIdx);
        if (pop > bestScore) {
          bestScore = pop;
          bestCol = colIdx;
        }
      }
    }

    if (bestCol >= 0) {
      mapping.skuCol = bestCol;
    }
  }

  if (mapping.nameCol < 0 || countPopulatedInCol(mapping.nameCol) === 0) {
    const namePatterns = [
      'descr',
      'desc',
      'desc1',
      'desc2',
      'descript',
      'description',
      'proddesc',
      'itemdesc',
      'name',
      'title',
      'item',
      'product',
    ];
    for (const pat of namePatterns) {
      const idx = normHeaders.findIndex(
        (h, i) => i !== mapping.skuCol && (h === pat || h.includes(pat)) && countPopulatedInCol(i) > 0
      );
      if (idx !== -1) {
        mapping.nameCol = idx;
        break;
      }
    }
  }

  if (mapping.expectedCol < 0) {
    const qtyPatterns = [
      'onhand',
      'qtyonhnd',
      'qtyonhand',
      'qoh',
      'instock',
      'avail',
      'qtyavail',
      'stock',
      'qty',
      'quan',
      'quantity',
      'totalqty',
      'totqty',
      'curqty',
      'bal',
      'balance',
    ];
    for (const pat of qtyPatterns) {
      const idx = normHeaders.findIndex((h) => h === pat || h.includes(pat));
      if (idx !== -1) {
        mapping.expectedCol = idx;
        break;
      }
    }
  }

  const configuredOnOrderCol = profile.columns.onOrderQtyCol ?? profile.onOrderQtyColName;
  const onOrderCol =
    configuredOnOrderCol !== undefined && configuredOnOrderCol !== ''
      ? findHeaderIndexByName(parsed.headers, configuredOnOrderCol)
      : normHeaders.findIndex((h) =>
          [
            'onorder',
            'onord',
            'qtyonord',
            'qtyonorder',
            'qtyord',
            'orderqty',
            'poqty',
            'openpo',
            'qtyordered',
          ].includes(h)
        );
  const casePackCol =
    profile.columns.unitsPerCaseCol !== undefined && profile.columns.unitsPerCaseCol !== ''
      ? findHeaderIndexByName(parsed.headers, profile.columns.unitsPerCaseCol)
      : normHeaders.findIndex((h) => ['casepack', 'unitspercase', 'caseqty', 'pack'].includes(h));
  const minStockCol =
    profile.columns.reorderPointCol !== undefined && profile.columns.reorderPointCol !== ''
      ? findHeaderIndexByName(parsed.headers, profile.columns.reorderPointCol)
      : mapping.minStockCol !== undefined && mapping.minStockCol >= 0
      ? mapping.minStockCol
      : normHeaders.findIndex((h) =>
          ['reorder', 'minstock', 'reordpt', 'minqty', 'minimum', 'parlevel', 'reorderpt'].includes(h)
        );

  const countedColIdx = normHeaders.findIndex((h) =>
    ['counted', 'countedqty', 'actual', 'actualqty', 'physical'].includes(h)
  );
  const dayPriceColIdx = normHeaders.findIndex(
    (h, idx) =>
      idx !== mapping.sellingPriceCol &&
      idx !== mapping.costCol &&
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
  const notesColIdx = normHeaders.findIndex((h) => ['notes', 'note', 'comment'].includes(h));

  let matchedPrimaryCount = 0;
  let matchedFallbackCount = 0;
  let unmatchedCount = 0;
  const finalItems: InventoryItem[] = [];
  let sliceStart = performance.now();

  for (let r = 0; r < parsed.rows.length; r++) {
    if (r > 0 && r % 600 === 0 && performance.now() - sliceStart > 10) {
      await yieldToBrowserMainThread();
      sliceStart = performance.now();
    }

    const row = parsed.rows[r];
    if (!Array.isArray(row)) continue;

    const rawSku =
      mapping.skuCol >= 0 && row[mapping.skuCol] ? String(row[mapping.skuCol]).trim() : '';
    const rawAltBarcodes =
      mapping.alternateBarcodesCol >= 0 && row[mapping.alternateBarcodesCol]
        ? String(row[mapping.alternateBarcodesCol]).trim()
        : '';
    const rawVendor =
      mapping.vendorCol >= 0 && row[mapping.vendorCol] ? String(row[mapping.vendorCol]).trim() : '';
    const rawVendorSku =
      mapping.vendorSkuCol >= 0 && row[mapping.vendorSkuCol]
        ? String(row[mapping.vendorSkuCol]).trim()
        : '';
    const rawName =
      mapping.nameCol >= 0 && row[mapping.nameCol] ? String(row[mapping.nameCol]).trim() : '';

    const rowCodes: string[] = [];
    if (rawSku) rowCodes.push(rawSku);
    if (rawAltBarcodes) rowCodes.push(rawAltBarcodes);
    if (rawVendorSku) rowCodes.push(rawVendorSku);
    for (const cIdx of candidateCodeCols) {
      const val = row[cIdx] ? String(row[cIdx]).trim() : '';
      if (val && !rowCodes.includes(val)) {
        rowCodes.push(val);
      }
    }

    if (rowCodes.length === 0 && !rawName) continue;

    let matchRes: DbfRowMatchResult | null = matcher
      ? matchDbfRowToCatalog(row, parsed.headers, profile, matcher)
      : null;

    if (matcher && !matchRes?.matchedItem) {
      for (const codeVal of rowCodes) {
        const hit =
          matcher.matchField(codeVal, 'sku') ||
          matcher.matchField(codeVal, 'alternateBarcodes') ||
          matcher.matchField(codeVal, 'vendorSku');
        if (hit) {
          matchRes = {
            matchedItem: hit,
            matchedVia: 'fallback',
            primaryRawValue: rawSku || codeVal,
            fallbackRawValue: codeVal,
          };
          break;
        }
      }
      if (!matchRes?.matchedItem && rawName) {
        const nameHit = matcher.matchField(rawName, 'name');
        if (nameHit) {
          matchRes = {
            matchedItem: nameHit,
            matchedVia: 'fallback',
            primaryRawValue: rawSku,
            fallbackRawValue: rawName,
          };
        }
      }
    }

    const candidateSku = (
      matchRes?.matchedItem?.sku ||
      rawSku ||
      rowCodes[0] ||
      rawVendorSku ||
      rawAltBarcodes ||
      (rawName ? `MB-${r + 1}` : '')
    ).trim();
    if (!candidateSku) continue;

    const expectedRaw =
      mapping.expectedCol >= 0 && row[mapping.expectedCol] ? String(row[mapping.expectedCol]) : '0';
    const parsedExpected = parseFloat(expectedRaw.replace(/[^0-9.-]/g, ''));
    const expectedQty = isNaN(parsedExpected) ? 0 : Math.max(0, parsedExpected);

    let countedQty = 0;
    if (countedColIdx >= 0 && row[countedColIdx]) {
      const parsedCounted = parseFloat(String(row[countedColIdx]).replace(/[^0-9.-]/g, ''));
      if (!isNaN(parsedCounted)) countedQty = Math.max(0, parsedCounted);
    }

    const costRaw =
      mapping.costCol >= 0 && row[mapping.costCol] ? String(row[mapping.costCol]) : '';
    const parsedCost = parseFloat(costRaw.replace(/[^0-9.-]/g, ''));
    const cost = !isNaN(parsedCost) && parsedCost > 0 ? parsedCost : undefined;

    const sellingPriceRaw =
      mapping.sellingPriceCol !== undefined &&
      mapping.sellingPriceCol >= 0 &&
      row[mapping.sellingPriceCol]
        ? String(row[mapping.sellingPriceCol])
        : '';
    const parsedSellingPrice = parseFloat(sellingPriceRaw.replace(/[^0-9.-]/g, ''));
    const sellingPrice =
      !isNaN(parsedSellingPrice) && parsedSellingPrice > 0 ? parsedSellingPrice : undefined;

    const dayPriceRaw =
      dayPriceColIdx >= 0 && row[dayPriceColIdx] ? String(row[dayPriceColIdx]) : '';
    const parsedDayPrice = parseFloat(dayPriceRaw.replace(/[^0-9.-]/g, ''));
    const dayPrice =
      !isNaN(parsedDayPrice) && parsedDayPrice > 0 ? parsedDayPrice : undefined;

    const category =
      mapping.categoryCol >= 0 && row[mapping.categoryCol]
        ? String(row[mapping.categoryCol]).trim() || undefined
        : undefined;
    const location =
      mapping.locationCol >= 0 && row[mapping.locationCol]
        ? String(row[mapping.locationCol]).trim() || undefined
        : undefined;
    const size =
      mapping.sizeCol !== undefined && mapping.sizeCol >= 0 && row[mapping.sizeCol]
        ? String(row[mapping.sizeCol]).trim() || undefined
        : undefined;
    const unit =
      mapping.unitCol >= 0 && row[mapping.unitCol]
        ? String(row[mapping.unitCol]).trim() || undefined
        : undefined;
    const notes =
      notesColIdx >= 0 && row[notesColIdx] ? String(row[notesColIdx]).trim() || '' : '';

    const extraBarcodesPool = [rawAltBarcodes, ...rowCodes.slice(1)].filter(Boolean).join(',');
    const parsedAltBarcodes = extraBarcodesPool
      ? Array.from(
          new Set(
            extraBarcodesPool
              .split(/[,;|\r\n]+/)
              .map((code) => cleanBarcodeValue(code))
              .filter(
                (code) => code.length > 0 && code.toLowerCase() !== candidateSku.toLowerCase()
              )
          )
        )
      : [];

    const resolvedVendorName = rawVendor
      ? resolveVendorDisplayName(rawVendor)
      : undefined;

    const item: InventoryItem = {
      id: `item_${Date.now()}_${r}_${Math.random().toString(36).slice(2, 7)}`,
      sku: candidateSku,
      alternateBarcodes: parsedAltBarcodes.length > 0 ? parsedAltBarcodes : undefined,
      vendor: resolvedVendorName || undefined,
      vendorSku: rawVendorSku || undefined,
      name: rawName || `Item ${candidateSku}`,
      size,
      category,
      location,
      expectedQty,
      countedQty,
      cost,
      dayPrice,
      sellingPrice,
      unit,
      notes,
    };

    if (onOrderCol !== -1 && row[onOrderCol]) {
      const val = parseFloat(String(row[onOrderCol]).replace(/[^0-9.-]/g, ''));
      if (!isNaN(val) && val >= 0) item.onOrderQty = Math.round(val);
    }
    if (casePackCol !== -1 && row[casePackCol]) {
      const val = parseInt(String(row[casePackCol]).replace(/[^0-9]/g, ''), 10);
      if (!isNaN(val) && val > 1) item.unitsPerCase = val;
    }
    if (minStockCol !== -1 && row[minStockCol]) {
      const val = parseFloat(String(row[minStockCol]).replace(/[^0-9.-]/g, ''));
      if (!isNaN(val) && val >= 0) item.minStock = Math.round(val);
    }

    if (matcher && matchRes) {
      if (matchRes.matchedItem) {
        if (matchRes.matchedVia === 'primary') matchedPrimaryCount++;
        else if (matchRes.matchedVia === 'fallback') matchedFallbackCount++;

        const existing = matchRes.matchedItem;
        const incomingSku = (item.sku || '').trim();
        const existingSkuLower = existing.sku.trim().toLowerCase();
        const mergedAltSet = new Set<string>();
        (existing.alternateBarcodes || []).forEach((b) => {
          if (b.trim() && b.trim().toLowerCase() !== existingSkuLower) mergedAltSet.add(b.trim());
        });
        (item.alternateBarcodes || []).forEach((b) => {
          if (b.trim() && b.trim().toLowerCase() !== existingSkuLower) mergedAltSet.add(b.trim());
        });
        if (
          incomingSku &&
          incomingSku.toLowerCase() !== existingSkuLower &&
          !incomingSku.toUpperCase().startsWith('ITEM-')
        ) {
          mergedAltSet.add(incomingSku);
        }

        finalItems.push({
          ...item,
          id: existing.id,
          sku: existing.sku,
          alternateBarcodes: mergedAltSet.size > 0 ? Array.from(mergedAltSet) : undefined,
          name: item.name && !item.name.startsWith('Item ') ? item.name : existing.name,
          vendor:
            item.vendor ||
            (existing.vendor ? resolveVendorDisplayName(existing.vendor) : undefined),
          vendorSku: item.vendorSku || existing.vendorSku,
          size: item.size || existing.size,
          category:
            item.category && item.category !== 'General' ? item.category : existing.category,
          location: item.location || existing.location,
          cost: item.cost !== undefined ? item.cost : existing.cost,
          dayPrice: item.dayPrice !== undefined ? item.dayPrice : existing.dayPrice,
          sellingPrice:
            item.sellingPrice !== undefined ? item.sellingPrice : existing.sellingPrice,
          unitsPerCase: item.unitsPerCase ?? existing.unitsPerCase,
          minStock: item.minStock ?? existing.minStock,
        });
      } else {
        unmatchedCount++;
        finalItems.push(item);
      }
    } else {
      finalItems.push(item);
    }
  }

  return {
    items: finalItems,
    headers: parsed.headers,
    totalRows: parsed.rows.length,
    format,
    matchedPrimaryCount,
    matchedFallbackCount,
    unmatchedCount,
  };
}


/**
 * Generates a realistic binary MicroBiz for Windows `PRODUCT.DBF` file (dBase III / FoxPro format)
 * so the user can test MicroBiz .DBF parsing or initialize a template in Google Drive.
 */
export function createSampleMicroBizDbfBuffer(existingItems?: InventoryItem[]): ArrayBuffer {
  const fields: { name: string; type: 'C' | 'N'; length: number; decimals: number }[] = [
    { name: 'SKU', type: 'C', length: 20, decimals: 0 },
    { name: 'ALU', type: 'C', length: 20, decimals: 0 },
    { name: 'VEND_PART', type: 'C', length: 18, decimals: 0 },
    { name: 'DESCR', type: 'C', length: 40, decimals: 0 },
    { name: 'SIZE', type: 'C', length: 12, decimals: 0 },
    { name: 'DEPT', type: 'C', length: 20, decimals: 0 },
    { name: 'VENDOR', type: 'C', length: 20, decimals: 0 },
    { name: 'LOCATION', type: 'C', length: 16, decimals: 0 },
    { name: 'ON_HAND', type: 'N', length: 10, decimals: 2 },
    { name: 'ON_ORDER', type: 'N', length: 10, decimals: 2 },
    { name: 'COST', type: 'N', length: 10, decimals: 2 },
    { name: 'PRICE', type: 'N', length: 10, decimals: 2 },
  ];

  const sourceItems: InventoryItem[] =
    existingItems && existingItems.length > 0
      ? existingItems
      : [
          {
            id: 'mb_1',
            sku: '012345678905',
            vendorSku: 'MB-1001',
            name: 'MicroBiz POS Wireless Scanner',
            size: 'Standard',
            category: 'Hardware',
            vendor: 'MicroBiz Supply',
            location: 'Front Counter',
            expectedQty: 18,
            countedQty: 0,
            cost: 89.5,
            sellingPrice: 149.99,
          },
          {
            id: 'mb_2',
            sku: '049000000443',
            vendorSku: 'MB-1002',
            name: 'Thermal Receipt Paper Roll 80mm',
            size: '80mm x 230ft',
            category: 'POS Supplies',
            vendor: 'Retail Paper Co',
            location: 'Backroom Shelf A',
            expectedQty: 64,
            countedQty: 0,
            cost: 2.15,
            sellingPrice: 4.99,
          },
          {
            id: 'mb_3',
            sku: '793573194821',
            vendorSku: 'MB-1003',
            name: 'Heavy Duty Cash Drawer 16in',
            size: '16x16',
            category: 'Hardware',
            vendor: 'MicroBiz Supply',
            location: 'Aisle 2',
            expectedQty: 7,
            countedQty: 0,
            cost: 68.0,
            sellingPrice: 119.0,
          },
        ];

  const headerLength = 32 + fields.length * 32 + 1;
  const recordLength = 1 + fields.reduce((acc, f) => acc + f.length, 0);
  const totalBytes = headerLength + sourceItems.length * recordLength + 1;

  const buffer = new ArrayBuffer(totalBytes);
  const view = new DataView(buffer);
  const uint8 = new Uint8Array(buffer);

  const now = new Date();
  uint8[0] = 0x03; // dBase III / FoxPro without memo
  uint8[1] = now.getFullYear() - 1900;
  uint8[2] = now.getMonth() + 1;
  uint8[3] = now.getDate();
  view.setUint32(4, sourceItems.length, true);
  view.setUint16(8, headerLength, true);
  view.setUint16(10, recordLength, true);

  let offset = 32;
  for (const field of fields) {
    for (let i = 0; i < field.name.length && i < 10; i++) {
      uint8[offset + i] = field.name.charCodeAt(i);
    }
    uint8[offset + 11] = field.type.charCodeAt(0);
    uint8[offset + 16] = field.length;
    uint8[offset + 17] = field.decimals;
    offset += 32;
  }
  uint8[offset] = 0x0d; // Header terminator

  let recOffset = headerLength;
  for (const item of sourceItems) {
    uint8[recOffset] = 0x20; // Active record (' ')
    let cursor = recOffset + 1;

    const values: Record<string, string> = {
      SKU: (item.sku || '').slice(0, 20),
      ALU: (item.alternateBarcodes?.[0] || '').slice(0, 20),
      VEND_PART: (item.vendorSku || '').slice(0, 18),
      DESCR: (item.name || '').slice(0, 40),
      SIZE: (item.size || '').slice(0, 12),
      DEPT: (item.category || '').slice(0, 20),
      VENDOR: (item.vendor || '').slice(0, 20),
      LOCATION: (item.location || '').slice(0, 16),
      ON_HAND: Number(item.expectedQty || 0).toFixed(2),
      ON_ORDER: Number(item.onOrderQty || 0).toFixed(2),
      COST: item.cost !== undefined ? Number(item.cost).toFixed(2) : '0.00',
      PRICE: item.sellingPrice !== undefined ? Number(item.sellingPrice).toFixed(2) : '0.00',
    };

    for (const field of fields) {
      const val = values[field.name] || '';
      const padded =
        field.type === 'N'
          ? val.padStart(field.length, ' ').slice(0, field.length)
          : val.padEnd(field.length, ' ').slice(0, field.length);
      for (let c = 0; c < field.length; c++) {
        uint8[cursor + c] = padded.charCodeAt(c) & 0xff;
      }
      cursor += field.length;
    }

    recOffset += recordLength;
  }

  uint8[recOffset] = 0x1a; // EOF marker
  return buffer;
}

/**
 * Parses a MicroBiz for Windows transaction/sales file (`TRANS.DBF`, `INVOICE.DBF`, `HIST.DBF`, `DETAIL.DBF`, or Sales `.CSV`)
 * into structured `MicroBizSaleRecord` entries, enriching them with catalog metadata when matched by SKU.
 */
export function parseMicroBizSalesBufferOrCsv(
  data: ArrayBuffer | string,
  fileName: string = 'TRANS.DBF',
  catalogItems: InventoryItem[] = [],
  customProfile?: DbfFieldMappingProfile
): {
  sales: MicroBizSaleRecord[];
  headers: string[];
  totalRows: number;
  format: 'dbf' | 'csv';
  profile: DbfFieldMappingProfile;
} {
  const lowerName = fileName.toLowerCase();
  const isDbf =
    lowerName.endsWith('.dbf') ||
    (typeof data !== 'string' &&
      data.byteLength >= 32 &&
      !lowerName.endsWith('.csv') &&
      !lowerName.endsWith('.txt'));

  let parsed: ParsedCsvData;
  let format: 'dbf' | 'csv' = 'dbf';

  if (isDbf && typeof data !== 'string') {
    parsed = parseDbfBuffer(data, { maxTailRecords: 45000 });
    format = 'dbf';
  } else {
    const text =
      typeof data === 'string'
        ? data
        : new TextDecoder('utf-8').decode(new Uint8Array(data));
    parsed = parseCsv(text);
    format = 'csv';
  }

  const profile = customProfile || buildDefaultDbfMappingProfile(parsed.headers, 'sales');

  if (parsed.headers.length === 0 || parsed.rows.length === 0) {
    return { sales: [], headers: parsed.headers, totalRows: 0, format, profile };
  }

  const headerIdx = (colName?: string): number =>
    colName ? parsed.headers.findIndex((h) => h.toLowerCase() === colName.toLowerCase()) : -1;

  const norm = parsed.headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const findCol = (patterns: string[], exclude: number[] = []): number => {
    // Pass 1: exact normalized column name match first
    for (const pat of patterns) {
      const idx = norm.findIndex((h, i) => !exclude.includes(i) && h === pat);
      if (idx !== -1) return idx;
    }
    // Pass 2: substring match fallback
    for (const pat of patterns) {
      const idx = norm.findIndex((h, i) => !exclude.includes(i) && h.includes(pat));
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const invoiceCol =
    headerIdx(profile.columns.invoiceCol) !== -1
      ? headerIdx(profile.columns.invoiceCol)
      : findCol([
          'invnum',
          'invoicenum',
          'invoice',
          'invoiceno',
          'invno',
          'invid',
          'invnbr',
          'transnum',
          'trannum',
          'transno',
          'tranno',
          'transid',
          'receipt',
          'ticket',
          'ordernum',
          'orderno',
          'docnum',
          'docno',
        ]);
  const custCol = findCol(['custnum', 'custno', 'customer', 'custid', 'account', 'cust']);
  const skuExclude = [
    ...(invoiceCol !== -1 ? [invoiceCol] : []),
    ...(custCol !== -1 ? [custCol] : []),
  ];
  let skuCol =
    headerIdx(profile.columns.skuCol) !== -1 &&
    !skuExclude.includes(headerIdx(profile.columns.skuCol))
      ? headerIdx(profile.columns.skuCol)
      : findCol(
          [
            'sku',
            'prodsku',
            'itemsku',
            'style',
            'itemno',
            'itemnum',
            'itemcode',
            'prodcode',
            'prodno',
            'prodnum',
            'product',
            'partno',
            'partnum',
            'upc',
            'barcode',
            'barcod',
            'alu',
            'plu',
            'vendpart',
            'vpartno',
            'vendorsku',
            'stockno',
            'code',
            'id',
          ],
          skuExclude
        );
  const vendorSkuCol =
    headerIdx(profile.columns.vendorSkuCol) !== -1 &&
    !skuExclude.includes(headerIdx(profile.columns.vendorSkuCol))
      ? headerIdx(profile.columns.vendorSkuCol)
      : findCol(
          [
            'vendpart',
            'vpartno',
            'vendorsku',
            'vendorpart',
            'partnum',
            'partno',
            'mfgpart',
            'suppsku',
            'style',
            'alu',
          ],
          [...skuExclude, ...(skuCol !== -1 ? [skuCol] : [])]
        );
  const nameCol =
    headerIdx(profile.columns.nameCol) !== -1
      ? headerIdx(profile.columns.nameCol)
      : findCol(
          [
            'descr',
            'descript',
            'description',
            'desc',
            'itemname',
            'productname',
            'prodname',
            'name',
            'item',
            'title',
            'custname',
            'company',
          ],
          skuExclude
        );
  const qtyCol =
    headerIdx(profile.columns.qtySoldCol) !== -1
      ? headerIdx(profile.columns.qtySoldCol)
      : findCol(['qtysold', 'qty', 'quan', 'quantity', 'units', 'sold', 'shipped', 'qship']);
  const priceCol =
    headerIdx(profile.columns.sellingPriceCol) !== -1
      ? headerIdx(profile.columns.sellingPriceCol)
      : findCol([
          'sellprice',
          'unitprice',
          'price',
          'saleprice',
          'retail',
          'rate',
          'subtotal',
          'subtot',
        ]);
  const extPriceCol =
    headerIdx(profile.columns.extPriceCol) !== -1
      ? headerIdx(profile.columns.extPriceCol)
      : findCol(
          [
            'extprice',
            'extended',
            'linetotal',
            'invtotal',
            'total',
            'amount',
            'amt',
            'salesamt',
            'netamt',
            'subtotal',
          ],
          priceCol !== -1 ? [priceCol] : []
        );
  const costCol =
    headerIdx(profile.columns.costCol) !== -1
      ? headerIdx(profile.columns.costCol)
      : findCol(['cost', 'unitcost', 'avgcost', 'buyprice']);
  const dateCol =
    headerIdx(profile.columns.dateCol) !== -1
      ? headerIdx(profile.columns.dateCol)
      : findCol([
          'saledate',
          'datesold',
          'trandate',
          'invdate',
          'invoicedate',
          'invdt',
          'saledt',
          'trandt',
          'date',
          'solddate',
          'timestamp',
          'orderdate',
        ]);
  const timeCol = findCol(['saletime', 'trantime', 'time']);
  const clerkCol =
    headerIdx(profile.columns.clerkCol) !== -1
      ? headerIdx(profile.columns.clerkCol)
      : findCol(['clerk', 'cashier', 'salesrep', 'emp', 'user', 'register']);
  const deptCol =
    headerIdx(profile.columns.categoryCol) !== -1
      ? headerIdx(profile.columns.categoryCol)
      : findCol(['dept', 'department', 'category', 'class']);
  const vendorCol =
    headerIdx(profile.columns.vendorCol) !== -1
      ? headerIdx(profile.columns.vendorCol)
      : findCol([
          'vendid',
          'vendno',
          'vennum',
          'venno',
          'vencode',
          'vendor',
          'supplier',
          'mfg',
        ]);
  const vendorIdCol = findCol([
    'vendid',
    'vendno',
    'vennum',
    'venno',
    'vencode',
    'suppid',
    'suppno',
  ]);
  const managedVendors = loadManagedVendors();

  // Data-driven SKU column verification: if chosen skuCol is blank on >90% of the first 250 rows,
  // switch to the best-populated product code column (e.g., STYLE / UPC / PROD_NUM / PART_NO)
  const nonCodeColSet = new Set(
    [invoiceCol, custCol, qtyCol, priceCol, extPriceCol, costCol, dateCol, timeCol, clerkCol, deptCol, vendorCol, vendorIdCol].filter(
      (c) => c >= 0
    )
  );
  const codeColPatterns = [
    'sku',
    'prodsku',
    'itemsku',
    'style',
    'upc',
    'barcode',
    'barcod',
    'alu',
    'plu',
    'itemno',
    'itemnum',
    'itemcode',
    'prodcode',
    'prodno',
    'prodnum',
    'partno',
    'partnum',
    'vendpart',
    'vpartno',
    'vendorsku',
    'stockno',
  ];
  const candidateCodeCols: number[] = [];
  for (let c = 0; c < norm.length; c++) {
    if (nonCodeColSet.has(c)) continue;
    const h = norm[c];
    if (codeColPatterns.some((pat) => h === pat || h.includes(pat))) {
      candidateCodeCols.push(c);
    }
  }
  const sampleLimit = Math.min(parsed.rows.length, 250);
  if (sampleLimit > 0 && candidateCodeCols.length > 0) {
    let currentSkuPopulated = 0;
    if (skuCol >= 0) {
      for (let s = 0; s < sampleLimit; s++) {
        if (parsed.rows[s][skuCol]?.trim()) currentSkuPopulated++;
      }
    }
    if (skuCol < 0 || currentSkuPopulated < Math.max(1, Math.floor(sampleLimit * 0.1))) {
      let bestCol = skuCol;
      let bestCount = currentSkuPopulated;
      for (const c of candidateCodeCols) {
        let count = 0;
        for (let s = 0; s < sampleLimit; s++) {
          if (parsed.rows[s][c]?.trim()) count++;
        }
        if (count > bestCount) {
          bestCount = count;
          bestCol = c;
        }
      }
      if (bestCol >= 0 && bestCount > currentSkuPopulated) {
        skuCol = bestCol;
      }
    }
  }
  const altCodeCols = candidateCodeCols.filter((c) => c !== skuCol && c !== vendorSkuCol);

  // Pre-seed lastValidDateVal from the first non-blank date in the slice so undated continuation rows
  // at the start of a tail slice never get stamped with today's timestamp
  let lastValidDateVal = '';
  if (dateCol >= 0) {
    const dateProbeLimit = Math.min(parsed.rows.length, 200);
    for (let p = 0; p < dateProbeLimit; p++) {
      const probe = parsed.rows[p][dateCol]?.trim() || '';
      if (probe && parseDbfDateToYmd(probe, '')) {
        lastValidDateVal = probe;
        break;
      }
    }
  }
  const invoiceDateMap = new Map<string, string>();

  const matcher = createCatalogMatcher(catalogItems);
  const sales: MicroBizSaleRecord[] = [];
  const lineOccurrenceMap = new Map<string, number>();
  const nowIso = new Date().toISOString();
  const isInvoiceFile = lowerName.includes('invoice');

  for (let i = 0; i < parsed.rows.length; i++) {
    const row = parsed.rows[i];
    const rawSku = skuCol >= 0 && row[skuCol] ? row[skuCol].trim() : '';
    const rawVendorSku = vendorSkuCol >= 0 && row[vendorSkuCol] ? row[vendorSkuCol].trim() : '';
    const rawName = nameCol >= 0 && row[nameCol] ? row[nameCol].trim() : '';
    const invoiceNumber =
      invoiceCol >= 0 && row[invoiceCol] ? row[invoiceCol].trim() : undefined;

    const rawPrice = priceCol >= 0 && row[priceCol] ? row[priceCol] : '';
    const parsedPrice = parseFloat(rawPrice.replace(/[^0-9.-]/g, ''));

    const rawExt = extPriceCol >= 0 && row[extPriceCol] ? row[extPriceCol] : '';
    const parsedExt = parseFloat(rawExt.replace(/[^0-9.-]/g, ''));

    const hasPositiveAmount =
      (!isNaN(parsedPrice) && parsedPrice > 0) || (!isNaN(parsedExt) && parsedExt > 0);

    if (!rawSku && !rawVendorSku && !rawName && !(isInvoiceFile && (invoiceNumber || hasPositiveAmount))) {
      continue;
    }

    const rawQty = qtyCol >= 0 && row[qtyCol] ? row[qtyCol].trim() : '';
    const parsedQty = rawQty ? parseFloat(rawQty.replace(/[^0-9.-]/g, '')) : 1;
    let qtySold = isNaN(parsedQty) ? 0 : parsedQty;
    if (qtySold <= 0 && isInvoiceFile && !rawSku && hasPositiveAmount) {
      qtySold = 1;
    }
    if (qtySold <= 0) continue; // Ignore zero or negative return lines if non-sale

    const rowMatch =
      rawSku || rawVendorSku || rawName
        ? matchDbfRowToCatalog(row, parsed.headers, profile, matcher)
        : { matchedItem: undefined, matchedVia: null };
    let matchedItem = rowMatch.matchedItem;
    if (!matchedItem) {
      if (rawSku) {
        matchedItem =
          matcher.matchField(rawSku, 'sku') ||
          matcher.matchField(rawSku, 'alternateBarcodes') ||
          matcher.matchField(rawSku, 'vendorSku');
      }
      if (!matchedItem && rawVendorSku) {
        matchedItem =
          matcher.matchField(rawVendorSku, 'vendorSku') ||
          matcher.matchField(rawVendorSku, 'sku');
      }
      if (!matchedItem && altCodeCols.length > 0) {
        for (let ac = 0; ac < altCodeCols.length; ac++) {
          const altVal = row[altCodeCols[ac]]?.trim();
          if (!altVal) continue;
          matchedItem =
            matcher.matchField(altVal, 'sku') ||
            matcher.matchField(altVal, 'alternateBarcodes') ||
            matcher.matchField(altVal, 'vendorSku');
          if (matchedItem) break;
        }
      }
      if (!matchedItem && rawName) {
        matchedItem = matcher.matchField(rawName, 'name');
      }
    }

    // Determine CUST_NUM and Day vs. Night price tier:
    // Customer number 6 is Day Price ('day'); blank or 7 is Night Price ('night')
    const rawCustNum = custCol >= 0 && row[custCol] ? row[custCol].trim() : '';
    const normalizedCustNum = rawCustNum
      .replace(/\.0+$/, '')
      .replace(/^0+(?=\d)/, '')
      .trim();
    const priceTier: 'day' | 'night' =
      normalizedCustNum === '6' ? 'day' : 'night';

    let unitPrice = !isNaN(parsedPrice) && parsedPrice > 0 ? parsedPrice : undefined;
    if (unitPrice === undefined && !isNaN(parsedExt) && parsedExt > 0 && qtySold > 0) {
      unitPrice = parsedExt / qtySold;
    }
    if (unitPrice === undefined) {
      unitPrice =
        priceTier === 'day'
          ? matchedItem?.dayPrice ?? matchedItem?.sellingPrice ?? 0
          : matchedItem?.sellingPrice ?? matchedItem?.dayPrice ?? 0;
    }

    const totalRevenue =
      !isNaN(parsedExt) && parsedExt > 0
        ? parsedExt
        : Number((qtySold * unitPrice).toFixed(2));

    const rawCost = costCol >= 0 && row[costCol] ? row[costCol] : '';
    const parsedCost = parseFloat(rawCost.replace(/[^0-9.-]/g, ''));
    const unitCost =
      !isNaN(parsedCost) && parsedCost > 0 ? parsedCost : matchedItem?.cost;

    const grossProfit =
      unitCost !== undefined
        ? Number((totalRevenue - unitCost * qtySold).toFixed(2))
        : undefined;

    // Parse timestamp from DATE + optional TIME columns in local calendar time;
    // inherit same-invoice or last valid row date if date cell is blank instead of stamping nowIso
    const rawDateVal = dateCol >= 0 && row[dateCol] ? row[dateCol].trim() : '';
    const invKeyLower = invoiceNumber ? invoiceNumber.toLowerCase() : '';
    let dateVal = rawDateVal;
    if (dateVal && parseDbfDateToYmd(dateVal, '')) {
      lastValidDateVal = dateVal;
      if (invKeyLower) invoiceDateMap.set(invKeyLower, dateVal);
    } else if (!dateVal && dateCol >= 0) {
      dateVal = (invKeyLower ? invoiceDateMap.get(invKeyLower) : undefined) || lastValidDateVal;
    }
    const timeVal = timeCol >= 0 && row[timeCol] ? row[timeCol].trim() : '';
    const timestamp = parseDbfSaleTimestamp(dateVal, timeVal, nowIso);

    const clerk = clerkCol >= 0 && row[clerkCol] ? row[clerkCol].trim() : undefined;
    const customerNumber = rawCustNum || undefined;
    const category =
      (deptCol >= 0 && row[deptCol] ? row[deptCol].trim() : '') ||
      matchedItem?.category ||
      undefined;
    const rawRowVendorId =
      vendorIdCol >= 0 && row[vendorIdCol] ? row[vendorIdCol].trim() : '';
    const rawRowVendor =
      vendorCol >= 0 && row[vendorCol] ? row[vendorCol].trim() : '';
    const vendor =
      resolveVendorDisplayName(rawRowVendorId, managedVendors) ||
      resolveVendorDisplayName(rawRowVendor, managedVendors) ||
      resolveVendorDisplayName(matchedItem?.vendor, managedVendors) ||
      undefined;

    const finalSku =
      matchedItem?.sku ||
      rawSku ||
      rawVendorSku ||
      (invoiceNumber ? `INV-${invoiceNumber}` : 'SALE-ITEM-UNKNOWN');
    const finalName =
      rawName ||
      matchedItem?.name ||
      (invoiceNumber
        ? `Invoice #${invoiceNumber} (${priceTier === 'day' ? 'Day Price' : 'Night Price'})`
        : `Item ${finalSku}`);

    const normalizedDateKey = dateVal ? parseDbfDateToYmd(dateVal, dateVal) : 'nodate';
    const baseSignature = [
      (invoiceNumber || 'noinv').toLowerCase(),
      finalSku.toLowerCase(),
      normalizedDateKey,
      timeVal || '',
      qtySold.toFixed(2),
      unitPrice.toFixed(2),
      priceTier,
      normalizedCustNum || 'blank',
    ].join('|');
    const lineOcc = lineOccurrenceMap.get(baseSignature) || 0;
    lineOccurrenceMap.set(baseSignature, lineOcc + 1);
    const signature = lineOcc === 0 ? baseSignature : `${baseSignature}|#${lineOcc}`;

    sales.push({
      id: `mbsale_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      signature,
      invoiceNumber,
      timestamp,
      sku: finalSku,
      vendorSku: rawVendorSku || matchedItem?.vendorSku,
      vendor,
      itemName: finalName,
      category,
      qtySold,
      unitPrice,
      unitCost,
      totalRevenue,
      grossProfit,
      clerk,
      customerNumber,
      priceTier,
      source: isInvoiceFile
        ? 'invoice_dbf'
        : format === 'dbf'
        ? 'trans_dbf'
        : 'sales_csv',
      sourceFileName: fileName,
    });
  }

  return {
    sales,
    headers: parsed.headers,
    totalRows: parsed.rows.length,
    format,
    profile,
  };
}

/**
 * Extracts a local YYYY-MM-DD calendar date string from a MicroBiz .DBF or CSV date field
 * without shifting to the previous calendar day due to UTC midnight parsing.
 */
export function parseDbfDateToYmd(rawDate: string, fallbackYmd: string): string {
  const clean = (rawDate || '').trim();
  if (!clean) return fallbackYmd;
  const isoPrefix = clean.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoPrefix) {
    const y = isoPrefix[1];
    const m = isoPrefix[2].padStart(2, '0');
    const d = isoPrefix[3].padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const compactYmd = clean.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compactYmd) {
    return `${compactYmd[1]}-${compactYmd[2]}-${compactYmd[3]}`;
  }
  const usDate = clean.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/);
  if (usDate) {
    const m = usDate[1].padStart(2, '0');
    const d = usDate[2].padStart(2, '0');
    const rawY = usDate[3];
    const y = rawY.length === 2 ? (Number(rawY) >= 70 ? `19${rawY}` : `20${rawY}`) : rawY;
    return `${y}-${m}-${d}`;
  }
  const t = Date.parse(clean);
  if (!Number.isNaN(t)) {
    const dt = new Date(t);
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return fallbackYmd;
}

/**
 * Parses a MicroBiz .DBF / CSV sale date + optional time into an ISO timestamp anchored in
 * local time so date-only records (YYYY-MM-DD) are never shifted to the prior day by UTC midnight.
 */
export function parseDbfSaleTimestamp(
  dateVal: string,
  timeVal: string,
  fallbackIso: string
): string {
  const cleanDate = (dateVal || '').trim();
  let cleanTime = (timeVal || '').trim();
  if (!cleanDate) return fallbackIso;

  // If cleanDate came from a Visual FoxPro 'T' DateTime or ISO/space-delimited datetime string, extract embedded time
  if (!cleanTime) {
    const embeddedTime = cleanDate.match(/[T ](\d{1,2}:\d{2}(?::\d{2})?(?:\s*[APap][Mm])?)/);
    if (embeddedTime) {
      cleanTime = embeddedTime[1].trim();
    }
  }

  const ymd = parseDbfDateToYmd(cleanDate, '');
  const ymdMatch = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymdMatch) {
    const year = Number(ymdMatch[1]);
    const month = Number(ymdMatch[2]);
    const day = Number(ymdMatch[3]);

    if (cleanTime) {
      const timeMatch = cleanTime.match(
        /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM|am|pm)?$/
      );
      if (timeMatch) {
        let hours = Number(timeMatch[1]);
        const mins = Number(timeMatch[2]);
        const secs = timeMatch[3] ? Number(timeMatch[3]) : 0;
        const ampm = (timeMatch[4] || '').toUpperCase();
        if (ampm === 'PM' && hours < 12) hours += 12;
        if (ampm === 'AM' && hours === 12) hours = 0;
        const localDt = new Date(year, month - 1, day, hours, mins, secs);
        if (!Number.isNaN(localDt.getTime())) {
          return localDt.toISOString();
        }
      }
      const combined = Date.parse(`${ymd}T${cleanTime}`);
      if (!Number.isNaN(combined)) {
        return new Date(combined).toISOString();
      }
    }

    // Date-only DBF record: anchor at local noon (12:00:00 local time)
    const localNoon = new Date(year, month - 1, day, 12, 0, 0, 0);
    if (!Number.isNaN(localNoon.getTime())) {
      return localNoon.toISOString();
    }
  }

  const parsedMs = Date.parse(cleanTime ? `${cleanDate} ${cleanTime}` : cleanDate);
  if (!Number.isNaN(parsedMs)) {
    return new Date(parsedMs).toISOString();
  }
  return fallbackIso;
}

/**
 * Evaluates a sale record timestamp, normalizing date-only DBF timestamps (including legacy
 * `YYYY-MM-DDT00:00:00.000Z` or `YYYY-MM-DDT12:00:00.000Z` records) to their local calendar day
 * so 24-hour ("Day (24h)") and custom date filters never drop recent date-only sales due to timezone offsets.
 */
export function getSaleRecordEffectiveTimeBounds(rawTime?: string): {
  valid: boolean;
  soldDate: Date;
  soldMs: number;
  endOfDayMs: number;
  isDateOnlyRecord: boolean;
  localYmd: string;
} {
  const INVALID = {
    valid: false,
    soldDate: new Date(NaN),
    soldMs: NaN,
    endOfDayMs: NaN,
    isDateOnlyRecord: false,
    localYmd: '',
  };
  if (!rawTime) return INVALID;
  const trimmed = String(rawTime).trim();
  if (!trimmed) return INVALID;

  // Detect date-only strings or UTC midnight / UTC noon ISO strings generated from date-only DBF fields
  const dateOnlyIsoMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:T(?:00:00:00(?:\.000)?Z|12:00:00(?:\.000)?Z))?$/
  );
  if (dateOnlyIsoMatch) {
    const year = Number(dateOnlyIsoMatch[1]);
    const month = Number(dateOnlyIsoMatch[2]);
    const day = Number(dateOnlyIsoMatch[3]);
    const localNoon = new Date(year, month - 1, day, 12, 0, 0, 0);
    const localEndOfDay = new Date(year, month - 1, day, 23, 59, 59, 999);
    const soldMs = localNoon.getTime();
    if (!Number.isNaN(soldMs)) {
      return {
        valid: true,
        soldDate: localNoon,
        soldMs,
        endOfDayMs: localEndOfDay.getTime(),
        isDateOnlyRecord: true,
        localYmd: `${dateOnlyIsoMatch[1]}-${dateOnlyIsoMatch[2]}-${dateOnlyIsoMatch[3]}`,
      };
    }
  }

  const d = new Date(trimmed);
  const t = d.getTime();
  if (Number.isNaN(t)) return INVALID;

  const isLocalNoonSynthetic =
    d.getHours() === 12 &&
    d.getMinutes() === 0 &&
    d.getSeconds() === 0 &&
    d.getMilliseconds() === 0;
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const endOfDayMs = isLocalNoonSynthetic
    ? new Date(yyyy, d.getMonth(), d.getDate(), 23, 59, 59, 999).getTime()
    : t;

  return {
    valid: true,
    soldDate: d,
    soldMs: t,
    endOfDayMs,
    isDateOnlyRecord: isLocalNoonSynthetic,
    localYmd: `${yyyy}-${mm}-${dd}`,
  };
}

/**
 * Non-blocking async version of `parseMicroBizSalesBufferOrCsv` that yields to the main UI thread
 * during binary DBF decoding and 15,000-row transaction matching so syncing `INVOICE.DBF` never freezes the UI.
 */
export async function parseMicroBizSalesBufferOrCsvAsync(
  data: ArrayBuffer | string,
  fileName: string = 'TRANS.DBF',
  catalogItems: InventoryItem[] = [],
  customProfile?: DbfFieldMappingProfile
): Promise<{
  sales: MicroBizSaleRecord[];
  headers: string[];
  totalRows: number;
  format: 'dbf' | 'csv';
  profile: DbfFieldMappingProfile;
}> {
  const lowerName = fileName.toLowerCase();
  const isDbf =
    lowerName.endsWith('.dbf') ||
    (typeof data !== 'string' &&
      data.byteLength >= 32 &&
      !lowerName.endsWith('.csv') &&
      !lowerName.endsWith('.txt'));

  let parsed: ParsedCsvData;
  let format: 'dbf' | 'csv' = 'dbf';

  if (isDbf && typeof data !== 'string') {
    parsed = await parseDbfBufferAsync(data, { maxTailRecords: 45000 });
    format = 'dbf';
  } else {
    const text =
      typeof data === 'string'
        ? data
        : new TextDecoder('utf-8').decode(new Uint8Array(data));
    await yieldToBrowserMainThread();
    parsed = parseCsv(text);
    format = 'csv';
  }

  await yieldToBrowserMainThread();

  const profile = customProfile || buildDefaultDbfMappingProfile(parsed.headers, 'sales');

  if (parsed.headers.length === 0 || parsed.rows.length === 0) {
    return { sales: [], headers: parsed.headers, totalRows: 0, format, profile };
  }

  const headerIdx = (colName?: string): number =>
    colName ? parsed.headers.findIndex((h) => h.toLowerCase() === colName.toLowerCase()) : -1;

  const norm = parsed.headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const findCol = (patterns: string[], exclude: number[] = []): number => {
    // Pass 1: exact normalized column name match first
    for (const pat of patterns) {
      const idx = norm.findIndex((h, i) => !exclude.includes(i) && h === pat);
      if (idx !== -1) return idx;
    }
    // Pass 2: substring match fallback
    for (const pat of patterns) {
      const idx = norm.findIndex((h, i) => !exclude.includes(i) && h.includes(pat));
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const invoiceCol =
    headerIdx(profile.columns.invoiceCol) !== -1
      ? headerIdx(profile.columns.invoiceCol)
      : findCol([
          'invnum',
          'invoicenum',
          'invoice',
          'invoiceno',
          'invno',
          'invid',
          'invnbr',
          'transnum',
          'trannum',
          'transno',
          'tranno',
          'transid',
          'receipt',
          'ticket',
          'ordernum',
          'orderno',
          'docnum',
          'docno',
        ]);
  const custCol = findCol(['custnum', 'custno', 'customer', 'custid', 'account', 'cust']);
  const skuExclude = [
    ...(invoiceCol !== -1 ? [invoiceCol] : []),
    ...(custCol !== -1 ? [custCol] : []),
  ];
  let skuCol =
    headerIdx(profile.columns.skuCol) !== -1 &&
    !skuExclude.includes(headerIdx(profile.columns.skuCol))
      ? headerIdx(profile.columns.skuCol)
      : findCol(
          [
            'sku',
            'prodsku',
            'itemsku',
            'style',
            'itemno',
            'itemnum',
            'itemcode',
            'prodcode',
            'prodno',
            'prodnum',
            'product',
            'partno',
            'partnum',
            'upc',
            'barcode',
            'barcod',
            'alu',
            'plu',
            'vendpart',
            'vpartno',
            'vendorsku',
            'stockno',
            'code',
            'id',
          ],
          skuExclude
        );
  const vendorSkuCol =
    headerIdx(profile.columns.vendorSkuCol) !== -1 &&
    !skuExclude.includes(headerIdx(profile.columns.vendorSkuCol))
      ? headerIdx(profile.columns.vendorSkuCol)
      : findCol(
          [
            'vendpart',
            'vpartno',
            'vendorsku',
            'vendorpart',
            'partnum',
            'partno',
            'mfgpart',
            'suppsku',
            'style',
            'alu',
          ],
          [...skuExclude, ...(skuCol !== -1 ? [skuCol] : [])]
        );
  const nameCol =
    headerIdx(profile.columns.nameCol) !== -1
      ? headerIdx(profile.columns.nameCol)
      : findCol(
          [
            'descr',
            'descript',
            'description',
            'desc',
            'itemname',
            'productname',
            'prodname',
            'name',
            'item',
            'title',
            'custname',
            'company',
          ],
          skuExclude
        );
  const qtyCol =
    headerIdx(profile.columns.qtySoldCol) !== -1
      ? headerIdx(profile.columns.qtySoldCol)
      : findCol(['qtysold', 'qty', 'quan', 'quantity', 'units', 'sold', 'shipped', 'qship']);
  const priceCol =
    headerIdx(profile.columns.sellingPriceCol) !== -1
      ? headerIdx(profile.columns.sellingPriceCol)
      : findCol([
          'sellprice',
          'unitprice',
          'price',
          'saleprice',
          'retail',
          'rate',
          'subtotal',
          'subtot',
        ]);
  const extPriceCol =
    headerIdx(profile.columns.extPriceCol) !== -1
      ? headerIdx(profile.columns.extPriceCol)
      : findCol(
          [
            'extprice',
            'extended',
            'linetotal',
            'invtotal',
            'total',
            'amount',
            'amt',
            'salesamt',
            'netamt',
            'subtotal',
          ],
          priceCol !== -1 ? [priceCol] : []
        );
  const costCol =
    headerIdx(profile.columns.costCol) !== -1
      ? headerIdx(profile.columns.costCol)
      : findCol(['cost', 'unitcost', 'avgcost', 'buyprice']);
  const dateCol =
    headerIdx(profile.columns.dateCol) !== -1
      ? headerIdx(profile.columns.dateCol)
      : findCol([
          'saledate',
          'datesold',
          'trandate',
          'invdate',
          'invoicedate',
          'invdt',
          'saledt',
          'trandt',
          'date',
          'solddate',
          'timestamp',
          'orderdate',
        ]);
  const timeCol = findCol(['saletime', 'trantime', 'time']);
  const clerkCol =
    headerIdx(profile.columns.clerkCol) !== -1
      ? headerIdx(profile.columns.clerkCol)
      : findCol(['clerk', 'cashier', 'salesrep', 'emp', 'user', 'register']);
  const deptCol =
    headerIdx(profile.columns.categoryCol) !== -1
      ? headerIdx(profile.columns.categoryCol)
      : findCol(['dept', 'department', 'category', 'class']);
  const vendorCol =
    headerIdx(profile.columns.vendorCol) !== -1
      ? headerIdx(profile.columns.vendorCol)
      : findCol([
          'vendid',
          'vendno',
          'vennum',
          'venno',
          'vencode',
          'vendor',
          'supplier',
          'mfg',
        ]);
  const vendorIdCol = findCol([
    'vendid',
    'vendno',
    'vennum',
    'venno',
    'vencode',
    'suppid',
    'suppno',
  ]);
  const managedVendors = loadManagedVendors();

  // Data-driven SKU column verification: if chosen skuCol is blank on >90% of the first 250 rows,
  // switch to the best-populated product code column (e.g., STYLE / UPC / PROD_NUM / PART_NO)
  const nonCodeColSet = new Set(
    [invoiceCol, custCol, qtyCol, priceCol, extPriceCol, costCol, dateCol, timeCol, clerkCol, deptCol, vendorCol, vendorIdCol].filter(
      (c) => c >= 0
    )
  );
  const codeColPatterns = [
    'sku',
    'prodsku',
    'itemsku',
    'style',
    'upc',
    'barcode',
    'barcod',
    'alu',
    'plu',
    'itemno',
    'itemnum',
    'itemcode',
    'prodcode',
    'prodno',
    'prodnum',
    'partno',
    'partnum',
    'vendpart',
    'vpartno',
    'vendorsku',
    'stockno',
  ];
  const candidateCodeCols: number[] = [];
  for (let c = 0; c < norm.length; c++) {
    if (nonCodeColSet.has(c)) continue;
    const h = norm[c];
    if (codeColPatterns.some((pat) => h === pat || h.includes(pat))) {
      candidateCodeCols.push(c);
    }
  }
  const sampleLimit = Math.min(parsed.rows.length, 250);
  if (sampleLimit > 0 && candidateCodeCols.length > 0) {
    let currentSkuPopulated = 0;
    if (skuCol >= 0) {
      for (let s = 0; s < sampleLimit; s++) {
        if (parsed.rows[s][skuCol]?.trim()) currentSkuPopulated++;
      }
    }
    if (skuCol < 0 || currentSkuPopulated < Math.max(1, Math.floor(sampleLimit * 0.1))) {
      let bestCol = skuCol;
      let bestCount = currentSkuPopulated;
      for (const c of candidateCodeCols) {
        let count = 0;
        for (let s = 0; s < sampleLimit; s++) {
          if (parsed.rows[s][c]?.trim()) count++;
        }
        if (count > bestCount) {
          bestCount = count;
          bestCol = c;
        }
      }
      if (bestCol >= 0 && bestCount > currentSkuPopulated) {
        skuCol = bestCol;
      }
    }
  }
  const altCodeCols = candidateCodeCols.filter((c) => c !== skuCol && c !== vendorSkuCol);

  // Pre-seed lastValidDateVal from the first non-blank date in the slice so undated continuation rows
  // at the start of a tail slice never get stamped with today's timestamp
  let lastValidDateVal = '';
  if (dateCol >= 0) {
    const dateProbeLimit = Math.min(parsed.rows.length, 200);
    for (let p = 0; p < dateProbeLimit; p++) {
      const probe = parsed.rows[p][dateCol]?.trim() || '';
      if (probe && parseDbfDateToYmd(probe, '')) {
        lastValidDateVal = probe;
        break;
      }
    }
  }
  const invoiceDateMap = new Map<string, string>();

  const matcher = createCatalogMatcher(catalogItems);
  const sales: MicroBizSaleRecord[] = [];
  const lineOccurrenceMap = new Map<string, number>();
  const nowIso = new Date().toISOString();
  const isInvoiceFile = lowerName.includes('invoice');
  let sliceStart = performance.now();

  for (let i = 0; i < parsed.rows.length; i++) {
    if (i > 0 && i % 600 === 0 && performance.now() - sliceStart > 10) {
      await yieldToBrowserMainThread();
      sliceStart = performance.now();
    }

    const row = parsed.rows[i];
    const rawSku = skuCol >= 0 && row[skuCol] ? row[skuCol].trim() : '';
    const rawVendorSku = vendorSkuCol >= 0 && row[vendorSkuCol] ? row[vendorSkuCol].trim() : '';
    const rawName = nameCol >= 0 && row[nameCol] ? row[nameCol].trim() : '';
    const invoiceNumber =
      invoiceCol >= 0 && row[invoiceCol] ? row[invoiceCol].trim() : undefined;

    const rawPrice = priceCol >= 0 && row[priceCol] ? row[priceCol] : '';
    const parsedPrice = parseFloat(rawPrice.replace(/[^0-9.-]/g, ''));

    const rawExt = extPriceCol >= 0 && row[extPriceCol] ? row[extPriceCol] : '';
    const parsedExt = parseFloat(rawExt.replace(/[^0-9.-]/g, ''));

    const hasPositiveAmount =
      (!isNaN(parsedPrice) && parsedPrice > 0) || (!isNaN(parsedExt) && parsedExt > 0);

    if (!rawSku && !rawVendorSku && !rawName && !(isInvoiceFile && (invoiceNumber || hasPositiveAmount))) {
      continue;
    }

    const rawQty = qtyCol >= 0 && row[qtyCol] ? row[qtyCol].trim() : '';
    const parsedQty = rawQty ? parseFloat(rawQty.replace(/[^0-9.-]/g, '')) : 1;
    let qtySold = isNaN(parsedQty) ? 0 : parsedQty;
    if (qtySold <= 0 && isInvoiceFile && !rawSku && hasPositiveAmount) {
      qtySold = 1;
    }
    if (qtySold <= 0) continue;

    const rowMatch =
      rawSku || rawVendorSku || rawName
        ? matchDbfRowToCatalog(row, parsed.headers, profile, matcher)
        : { matchedItem: undefined, matchedVia: null };
    let matchedItem = rowMatch.matchedItem;
    if (!matchedItem) {
      if (rawSku) {
        matchedItem =
          matcher.matchField(rawSku, 'sku') ||
          matcher.matchField(rawSku, 'alternateBarcodes') ||
          matcher.matchField(rawSku, 'vendorSku');
      }
      if (!matchedItem && rawVendorSku) {
        matchedItem =
          matcher.matchField(rawVendorSku, 'vendorSku') ||
          matcher.matchField(rawVendorSku, 'sku');
      }
      if (!matchedItem && altCodeCols.length > 0) {
        for (let ac = 0; ac < altCodeCols.length; ac++) {
          const altVal = row[altCodeCols[ac]]?.trim();
          if (!altVal) continue;
          matchedItem =
            matcher.matchField(altVal, 'sku') ||
            matcher.matchField(altVal, 'alternateBarcodes') ||
            matcher.matchField(altVal, 'vendorSku');
          if (matchedItem) break;
        }
      }
      if (!matchedItem && rawName) {
        matchedItem = matcher.matchField(rawName, 'name');
      }
    }

    const rawCustNum = custCol >= 0 && row[custCol] ? row[custCol].trim() : '';
    const normalizedCustNum = rawCustNum
      .replace(/\.0+$/, '')
      .replace(/^0+(?=\d)/, '')
      .trim();
    const priceTier: 'day' | 'night' =
      normalizedCustNum === '6' ? 'day' : 'night';

    let unitPrice = !isNaN(parsedPrice) && parsedPrice > 0 ? parsedPrice : undefined;
    if (unitPrice === undefined && !isNaN(parsedExt) && parsedExt > 0 && qtySold > 0) {
      unitPrice = parsedExt / qtySold;
    }
    if (unitPrice === undefined) {
      unitPrice =
        priceTier === 'day'
          ? matchedItem?.dayPrice ?? matchedItem?.sellingPrice ?? 0
          : matchedItem?.sellingPrice ?? matchedItem?.dayPrice ?? 0;
    }

    const totalRevenue =
      !isNaN(parsedExt) && parsedExt > 0
        ? parsedExt
        : Number((qtySold * unitPrice).toFixed(2));

    const rawCost = costCol >= 0 && row[costCol] ? row[costCol] : '';
    const parsedCost = parseFloat(rawCost.replace(/[^0-9.-]/g, ''));
    const unitCost =
      !isNaN(parsedCost) && parsedCost > 0 ? parsedCost : matchedItem?.cost;

    const grossProfit =
      unitCost !== undefined
        ? Number((totalRevenue - unitCost * qtySold).toFixed(2))
        : undefined;

    const rawDateVal = dateCol >= 0 && row[dateCol] ? row[dateCol].trim() : '';
    const invKeyLower = invoiceNumber ? invoiceNumber.toLowerCase() : '';
    let dateVal = rawDateVal;
    if (dateVal && parseDbfDateToYmd(dateVal, '')) {
      lastValidDateVal = dateVal;
      if (invKeyLower) invoiceDateMap.set(invKeyLower, dateVal);
    } else if (!dateVal && dateCol >= 0) {
      dateVal = (invKeyLower ? invoiceDateMap.get(invKeyLower) : undefined) || lastValidDateVal;
    }
    const timeVal = timeCol >= 0 && row[timeCol] ? row[timeCol].trim() : '';
    const timestamp = parseDbfSaleTimestamp(dateVal, timeVal, nowIso);

    const clerk = clerkCol >= 0 && row[clerkCol] ? row[clerkCol].trim() : undefined;
    const customerNumber = rawCustNum || undefined;
    const category =
      (deptCol >= 0 && row[deptCol] ? row[deptCol].trim() : '') ||
      matchedItem?.category ||
      undefined;
    const rawRowVendorId =
      vendorIdCol >= 0 && row[vendorIdCol] ? row[vendorIdCol].trim() : '';
    const rawRowVendor =
      vendorCol >= 0 && row[vendorCol] ? row[vendorCol].trim() : '';
    const vendor =
      resolveVendorDisplayName(rawRowVendorId, managedVendors) ||
      resolveVendorDisplayName(rawRowVendor, managedVendors) ||
      resolveVendorDisplayName(matchedItem?.vendor, managedVendors) ||
      undefined;

    const finalSku =
      matchedItem?.sku ||
      rawSku ||
      rawVendorSku ||
      (invoiceNumber ? `INV-${invoiceNumber}` : 'SALE-ITEM-UNKNOWN');
    const finalName =
      rawName ||
      matchedItem?.name ||
      (invoiceNumber
        ? `Invoice #${invoiceNumber} (${priceTier === 'day' ? 'Day Price' : 'Night Price'})`
        : `Item ${finalSku}`);

    const normalizedDateKey = dateVal ? parseDbfDateToYmd(dateVal, dateVal) : 'nodate';
    const baseSignature = [
      (invoiceNumber || 'noinv').toLowerCase(),
      finalSku.toLowerCase(),
      normalizedDateKey,
      timeVal || '',
      qtySold.toFixed(2),
      unitPrice.toFixed(2),
      priceTier,
      normalizedCustNum || 'blank',
    ].join('|');
    const lineOcc = lineOccurrenceMap.get(baseSignature) || 0;
    lineOccurrenceMap.set(baseSignature, lineOcc + 1);
    const signature = lineOcc === 0 ? baseSignature : `${baseSignature}|#${lineOcc}`;

    sales.push({
      id: `mbsale_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      signature,
      invoiceNumber,
      timestamp,
      sku: finalSku,
      vendorSku: rawVendorSku || matchedItem?.vendorSku,
      vendor,
      itemName: finalName,
      category,
      qtySold,
      unitPrice,
      unitCost,
      totalRevenue,
      grossProfit,
      clerk,
      customerNumber,
      priceTier,
      source: isInvoiceFile
        ? 'invoice_dbf'
        : format === 'dbf'
        ? 'trans_dbf'
        : 'sales_csv',
      sourceFileName: fileName,
    });
  }

  return {
    sales,
    headers: parsed.headers,
    totalRows: parsed.rows.length,
    format,
    profile,
  };
}

/**
 * Generates a realistic binary MicroBiz for Windows `TRANS.DBF` transaction file (dBase III / FoxPro format)
 * using the user's current catalog items so they can test syncing MicroBiz sales history and auto-reorder suggestions.
 */
export function createSampleMicroBizTransDbfBuffer(
  existingItems?: InventoryItem[]
): ArrayBuffer {
  const fields: { name: string; type: 'C' | 'N' | 'D'; length: number; decimals: number }[] = [
    { name: 'INVOICE', type: 'C', length: 12, decimals: 0 },
    { name: 'CUST_NUM', type: 'C', length: 8, decimals: 0 },
    { name: 'SKU', type: 'C', length: 20, decimals: 0 },
    { name: 'DESCR', type: 'C', length: 40, decimals: 0 },
    { name: 'DEPT', type: 'C', length: 18, decimals: 0 },
    { name: 'VENDOR', type: 'C', length: 18, decimals: 0 },
    { name: 'QTY', type: 'N', length: 8, decimals: 2 },
    { name: 'PRICE', type: 'N', length: 10, decimals: 2 },
    { name: 'COST', type: 'N', length: 10, decimals: 2 },
    { name: 'EXT_PRICE', type: 'N', length: 10, decimals: 2 },
    { name: 'SALE_DATE', type: 'D', length: 8, decimals: 0 },
    { name: 'TIME', type: 'C', length: 8, decimals: 0 },
    { name: 'CLERK', type: 'C', length: 10, decimals: 0 },
  ];

  const pool =
    existingItems && existingItems.length > 0
      ? existingItems.slice(0, 18)
      : [
          {
            id: 'mb_1',
            sku: '012345678905',
            name: 'MicroBiz POS Wireless Scanner',
            category: 'Hardware',
            vendor: 'MicroBiz Supply',
            expectedQty: 4,
            countedQty: 0,
            cost: 89.5,
            dayPrice: 139.99,
            sellingPrice: 149.99,
          },
          {
            id: 'mb_2',
            sku: '049000000443',
            name: 'Thermal Receipt Paper Roll 80mm',
            category: 'POS Supplies',
            vendor: 'Retail Paper Co',
            expectedQty: 12,
            countedQty: 0,
            cost: 2.15,
            dayPrice: 4.49,
            sellingPrice: 4.99,
          },
          {
            id: 'mb_3',
            sku: '793573194821',
            name: 'Heavy Duty Cash Drawer 16in',
            category: 'Hardware',
            vendor: 'MicroBiz Supply',
            expectedQty: 2,
            countedQty: 0,
            cost: 68.0,
            dayPrice: 109.0,
            sellingPrice: 119.0,
          },
        ];

  const now = new Date();
  const formatDbfDate = (daysAgo: number): string => {
    const d = new Date(now.getTime() - daysAgo * 86400000);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}${mm}${dd}`;
  };

  const sampleTransactions: Record<string, string>[] = [];
  const clerks = ['REG1-AMY', 'REG1-DAN', 'REG2-SAM'];
  const times = ['09:42:15', '11:18:40', '13:05:22', '19:31:09', '21:48:51'];

  pool.forEach((item, idx) => {
    const unitCost = item.cost !== undefined && item.cost > 0 ? item.cost : 8.5;
    const nightUnitPrice =
      item.sellingPrice !== undefined && item.sellingPrice > 0
        ? item.sellingPrice
        : Number((unitCost * 1.65).toFixed(2));
    const dayUnitPrice =
      item.dayPrice !== undefined && item.dayPrice > 0
        ? item.dayPrice
        : Number((nightUnitPrice * 0.92).toFixed(2));

    // Create 4 realistic transactions per item spread across the last 14 days (alternating CUST_NUM 6 Day Price and blank/7 Night Price)
    const txDays = [
      idx % 3,
      (idx % 5) + 2,
      (idx % 6) + 5,
      (idx % 5) + 9,
    ];
    txDays.forEach((daysAgo, tIdx) => {
      const isDayTier = tIdx % 2 === 0;
      const custNum = isDayTier ? '6' : tIdx === 1 ? '' : '7';
      const activePrice = isDayTier ? dayUnitPrice : nightUnitPrice;
      const qty = ((idx + tIdx * 2) % 5) + 1;
      const ext = qty * activePrice;
      const invNum = `INV-${10450 + idx * 4 + tIdx}`;
      sampleTransactions.push({
        INVOICE: invNum,
        CUST_NUM: custNum,
        SKU: (item.sku || '').slice(0, 20),
        DESCR: (item.name || '').slice(0, 40),
        DEPT: (item.category || 'General').slice(0, 18),
        VENDOR: (item.vendor || 'Primary Vendor').slice(0, 18),
        QTY: qty.toFixed(2),
        PRICE: activePrice.toFixed(2),
        COST: unitCost.toFixed(2),
        EXT_PRICE: ext.toFixed(2),
        SALE_DATE: formatDbfDate(daysAgo),
        TIME: times[(idx + tIdx) % times.length],
        CLERK: clerks[(idx + tIdx) % clerks.length],
      });
    });
  });

  const headerLength = 32 + fields.length * 32 + 1;
  const recordLength = 1 + fields.reduce((acc, f) => acc + f.length, 0);
  const totalBytes = headerLength + sampleTransactions.length * recordLength + 1;

  const buffer = new ArrayBuffer(totalBytes);
  const view = new DataView(buffer);
  const uint8 = new Uint8Array(buffer);

  uint8[0] = 0x03; // dBase III / FoxPro
  uint8[1] = now.getFullYear() - 1900;
  uint8[2] = now.getMonth() + 1;
  uint8[3] = now.getDate();
  view.setUint32(4, sampleTransactions.length, true);
  view.setUint16(8, headerLength, true);
  view.setUint16(10, recordLength, true);

  let offset = 32;
  for (const field of fields) {
    for (let i = 0; i < field.name.length && i < 10; i++) {
      uint8[offset + i] = field.name.charCodeAt(i);
    }
    uint8[offset + 11] = field.type.charCodeAt(0);
    uint8[offset + 16] = field.length;
    uint8[offset + 17] = field.decimals;
    offset += 32;
  }
  uint8[offset] = 0x0d; // Header terminator

  let recOffset = headerLength;
  for (const tx of sampleTransactions) {
    uint8[recOffset] = 0x20; // Active record
    let cursor = recOffset + 1;

    for (const field of fields) {
      const val = tx[field.name] || '';
      const padded =
        field.type === 'N'
          ? val.padStart(field.length, ' ').slice(0, field.length)
          : val.padEnd(field.length, ' ').slice(0, field.length);
      for (let c = 0; c < field.length; c++) {
        uint8[cursor + c] = padded.charCodeAt(c) & 0xff;
      }
      cursor += field.length;
    }

    recOffset += recordLength;
  }

  uint8[recOffset] = 0x1a; // EOF marker
  return buffer;
}

// ============================================================================
// MICROBIZ FOR WINDOWS — PURCHASE ORDERS (`PO.DBF` + `POITEM.DBF` / CSV / `PRODUCT.DBF` ON_ORDER)
// ============================================================================

export interface MicroBizPoParseResult {
  invoices: ReceivingInvoice[];
  totalOpenLines: number;
  totalOpenUnits: number;
  negativeQtySales: MicroBizSaleRecord[];
  totalNegativeSaleLines: number;
  totalNegativeSaleUnits: number;
  sourceSummary: string;
}

function parseSignedDbfQty(raw: string | undefined): number {
  if (!raw) return 0;
  const trimmed = String(raw).trim();
  if (!trimmed) return 0;
  // Support MicroBiz trailing minus e.g. "6-" or "12.00-" as well as standard "-6" or "(6)"
  const isTrailingNegative = /-\s*$/.test(trimmed) || /^\(.*\)$/.test(trimmed);
  const cleaned = trimmed.replace(/[^0-9.-]/g, '').replace(/-$/, '');
  const parsed = parseFloat(cleaned);
  if (isNaN(parsed)) return 0;
  return isTrailingNegative && parsed > 0 ? -parsed : parsed;
}

function parseDbfOrCsvInput(data: ArrayBuffer | string, fileName: string): {
  parsed: ParsedCsvData;
  format: 'dbf' | 'csv';
} {
  const lowerName = fileName.toLowerCase();
  const isDbf =
    lowerName.endsWith('.dbf') ||
    (typeof data !== 'string' &&
      data.byteLength >= 32 &&
      !lowerName.endsWith('.csv') &&
      !lowerName.endsWith('.txt'));

  if (isDbf && typeof data !== 'string') {
    return { parsed: parseDbfBuffer(data, { maxTailRecords: 45000 }), format: 'dbf' };
  }
  const text =
    typeof data === 'string'
      ? data
      : new TextDecoder('utf-8').decode(new Uint8Array(data));
  return { parsed: parseCsv(text), format: 'csv' };
}

/**
 * Parses MicroBiz for Windows Purchase Order & Vendor Invoice History files
 * (`PO_HI.DBF`, `PO.DBF` / `POHDR.DBF` + `POITEM.DBF` / `PODET.DBF` / `POLINE.DBF`,
 * standard PO `.CSV` spreadsheets, or `PRODUCT.DBF` with `ON_ORDER` quantities) into:
 * - `invoices`: Open / vendor `ReceivingInvoice` records for positive-quantity lines.
 * - `negativeQtySales`: `MicroBizSaleRecord` entries for negative-quantity lines on `PO_HI.DBF` / PO files.
 */
export function parseMicroBizPurchaseOrderFiles(
  files: Array<{ data: ArrayBuffer | string; fileName: string }>,
  catalogItems: InventoryItem[] = [],
  sourceOverride?: ReceivingInvoiceSource,
  customProfile?: DbfFieldMappingProfile
): MicroBizPoParseResult {
  if (!files || files.length === 0) {
    return {
      invoices: [],
      totalOpenLines: 0,
      totalOpenUnits: 0,
      negativeQtySales: [],
      totalNegativeSaleLines: 0,
      totalNegativeSaleUnits: 0,
      sourceSummary: 'No files provided',
    };
  }

  const matcher = createCatalogMatcher(catalogItems);
  // Build fast catalog lookup by SKU, zero-trimmed UPC, vendorSku, and alternateBarcodes
  const catalogByCode = new Map<string, InventoryItem>();
  for (const item of catalogItems) {
    const skuKey = (item.sku || '').trim().toLowerCase();
    if (skuKey) {
      catalogByCode.set(skuKey, item);
      const z = skuKey.replace(/^0+/, '');
      if (z) catalogByCode.set(z, item);
    }
    if (item.vendorSku) {
      const vKey = item.vendorSku.trim().toLowerCase();
      if (vKey) {
        catalogByCode.set(vKey, item);
        const vz = vKey.replace(/^0+/, '');
        if (vz) catalogByCode.set(vz, item);
      }
    }
    if (item.alternateBarcodes) {
      for (const alt of item.alternateBarcodes) {
        const aKey = (alt || '').trim().toLowerCase();
        if (aKey) {
          catalogByCode.set(aKey, item);
          const az = aKey.replace(/^0+/, '');
          if (az) catalogByCode.set(az, item);
        }
      }
    }
  }

  const lookupCatalog = (sku?: string, vendorSku?: string): InventoryItem | undefined => {
    for (const raw of [sku, vendorSku]) {
      const clean = (raw || '').trim().toLowerCase();
      if (!clean) continue;
      const direct = catalogByCode.get(clean) || catalogByCode.get(clean.replace(/^0+/, ''));
      if (direct) return direct;
    }
    return undefined;
  };

  interface PoHeaderRecord {
    poNum: string;
    vendor: string;
    orderDate: string;
    status: string;
    notes?: string;
    isClosed: boolean;
  }

  const headerMap = new Map<string, PoHeaderRecord>();
  const lineFiles: Array<{ parsed: ParsedCsvData; fileName: string; format: 'dbf' | 'csv' }> = [];
  const productOnOrderFiles: Array<{ data: ArrayBuffer | string; fileName: string }> = [];

  for (const file of files) {
    const { parsed, format } = parseDbfOrCsvInput(file.data, file.fileName);
    if (parsed.headers.length === 0 || parsed.rows.length === 0) continue;

    const norm = parsed.headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
    const lowerName = file.fileName.toLowerCase();

    const hasPoNumCol = norm.some((h) =>
      ['ponum', 'pono', 'po', 'poid', 'orderno', 'ordernum', 'invno', 'invoiceno', 'docno'].includes(h)
    );
    const hasSkuCol = norm.some((h) =>
      [
        'sku',
        'itemno',
        'itemcode',
        'prodcode',
        'partno',
        'vendpart',
        'vpartno',
        'upc',
        'barcode',
        'alu',
        'code',
      ].includes(h)
    );
    const hasOnHandCol = norm.some((h) => ['onhand', 'qtyonhand', 'qoh'].includes(h));
    const hasOnOrderCol = norm.some((h) =>
      ['onorder', 'onord', 'qtyonord', 'qtyonorder', 'openpo'].includes(h)
    );

    const isHeaderOnlyFile =
      (lowerName.includes('pohdr') ||
        lowerName === 'po.dbf' ||
        lowerName.endsWith('/po.dbf') ||
        (hasPoNumCol && !hasSkuCol)) &&
      !lowerName.includes('poitem') &&
      !lowerName.includes('podet') &&
      !lowerName.includes('poline');

    if (isHeaderOnlyFile && !hasSkuCol) {
      // Parse as PO.DBF / POHDR.DBF header table
      const findIdx = (pats: string[]) =>
        norm.findIndex((h) => pats.some((p) => h === p || h.includes(p)));

      const poCol = findIdx(['ponum', 'pono', 'poid', 'orderno', 'po', 'docno']);
      const vendCol = findIdx([
        'vendid',
        'vendno',
        'vennum',
        'venno',
        'vencode',
        'vendor',
        'supplier',
        'vendname',
        'company',
      ]);
      const dateCol = findIdx(['orderdate', 'podate', 'date', 'orddate', 'created']);
      const statusCol = findIdx(['status', 'postat', 'state', 'closed', 'complete', 'received']);
      const notesCol = findIdx(['notes', 'comment', 'memo', 'remark', 'shipvia']);

      for (const row of parsed.rows) {
        const rawPo = poCol >= 0 && row[poCol] ? row[poCol].trim() : '';
        if (!rawPo) continue;
        const rawVend = vendCol >= 0 && row[vendCol] ? row[vendCol].trim() : '';
        const vendor = resolveVendorDisplayName(rawVend) || rawVend;
        const rawDate = dateCol >= 0 && row[dateCol] ? row[dateCol].trim() : '';
        const rawStatus = statusCol >= 0 && row[statusCol] ? row[statusCol].trim() : '';
        const notes = notesCol >= 0 && row[notesCol] ? row[notesCol].trim() : undefined;

        const statusUpper = rawStatus.toUpperCase();
        const isClosed =
          statusUpper === 'C' ||
          statusUpper === 'CLOSED' ||
          statusUpper === 'R' ||
          statusUpper === 'RECEIVED' ||
          statusUpper === 'COMPLETE' ||
          statusUpper === 'COMPLETED' ||
          statusUpper === 'CANCELLED' ||
          statusUpper === 'VOID' ||
          statusUpper === 'TRUE';

        const formattedDate = parseDbfDateToYmd(
          rawDate,
          new Date().toISOString().slice(0, 10)
        );

        headerMap.set(rawPo.toLowerCase(), {
          poNum: rawPo,
          vendor,
          orderDate: formattedDate,
          status: rawStatus || 'OPEN',
          notes,
          isClosed,
        });
      }
    } else if (
      (lowerName.includes('product') || (hasOnHandCol && hasOnOrderCol && !hasPoNumCol)) &&
      !lowerName.includes('poitem')
    ) {
      // Looks like MicroBiz PRODUCT.DBF with ON_ORDER field
      productOnOrderFiles.push(file);
    } else {
      // Line items table (POITEM.DBF, PODET.DBF, POLINE.DBF, or combined PO.DBF / PO CSV)
      lineFiles.push({ parsed, fileName: file.fileName, format });
    }
  }

  const nowIso = new Date().toISOString();
  const todayStr = nowIso.slice(0, 10);
  const groupedPoMap = new Map<
    string,
    {
      poNumber: string;
      vendorName: string;
      date: string;
      notes?: string;
      source: ReceivingInvoiceSource;
      items: ReceivingLineItem[];
      itemBySkuMap: Map<string, ReceivingLineItem>;
    }
  >();

  const negativeQtySales: MicroBizSaleRecord[] = [];

  // Process PO_HI.DBF / POITEM.DBF / PO CSV line files
  for (const lf of lineFiles) {
    const { parsed, fileName, format } = lf;
    const isPoHiFile =
      fileName.toLowerCase().includes('po_hi') || fileName.toLowerCase().includes('pohi');
    const poProfile = customProfile || buildDefaultDbfMappingProfile(parsed.headers, 'po');
    const headerIdx = (colName?: string): number =>
      colName ? parsed.headers.findIndex((h) => h.toLowerCase() === colName.toLowerCase()) : -1;

    const norm = parsed.headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));

    const findCol = (patterns: string[], exclude: number[] = []): number => {
      for (const pat of patterns) {
        const idx = norm.findIndex((h, i) => !exclude.includes(i) && h === pat);
        if (idx !== -1) return idx;
      }
      for (const pat of patterns) {
        const idx = norm.findIndex((h, i) => !exclude.includes(i) && h.includes(pat));
        if (idx !== -1) return idx;
      }
      return -1;
    };

    const poNumCol =
      headerIdx(poProfile.columns.poNumCol) !== -1
        ? headerIdx(poProfile.columns.poNumCol)
        : findCol([
            'ponum',
            'pono',
            'poid',
            'purchaseorder',
            'orderno',
            'ordernum',
            'invoiceno',
            'invno',
            'docno',
            'po',
          ]);
    const skuCol =
      headerIdx(poProfile.columns.skuCol || poProfile.primaryMatch.dbfColumn) !== -1
        ? headerIdx(poProfile.columns.skuCol || poProfile.primaryMatch.dbfColumn)
        : findCol(
            ['sku', 'itemno', 'itemcode', 'prodcode', 'upc', 'barcode', 'alu', 'plu', 'code'],
            poNumCol !== -1 ? [poNumCol] : []
          );
    const vendorSkuCol =
      headerIdx(poProfile.columns.vendorSkuCol) !== -1
        ? headerIdx(poProfile.columns.vendorSkuCol)
        : findCol(
            ['vendpart', 'vpartno', 'vendorsku', 'partno', 'mfgpart', 'suppsku'],
            [poNumCol, skuCol].filter((c) => c !== -1)
          );
    const nameCol =
      headerIdx(poProfile.columns.nameCol) !== -1
        ? headerIdx(poProfile.columns.nameCol)
        : findCol([
            'descr',
            'descript',
            'description',
            'itemname',
            'productname',
            'name',
            'title',
          ]);
    const vendorCol =
      headerIdx(poProfile.columns.vendorCol) !== -1
        ? headerIdx(poProfile.columns.vendorCol)
        : findCol([
            'vendid',
            'vendno',
            'vennum',
            'venno',
            'vencode',
            'vendor',
            'supplier',
            'vendname',
            'mfg',
          ]);
    const vendorIdCol = findCol([
      'vendid',
      'vendno',
      'vennum',
      'venno',
      'vencode',
      'suppid',
      'suppno',
    ]);
    const managedVendors = loadManagedVendors();
    const qtyOrdCol =
      headerIdx(poProfile.columns.qtyOrderedCol) !== -1
        ? headerIdx(poProfile.columns.qtyOrderedCol)
        : findCol([
            'qtyord',
            'orderqty',
            'ordered',
            'poqty',
            'onorder',
            'onord',
            'expectedqty',
            'expectedinvoiceqty',
            'qty',
            'quan',
            'quantity',
          ]);
    const qtyRcvCol =
      headerIdx(poProfile.columns.qtyReceivedCol) !== -1
        ? headerIdx(poProfile.columns.qtyReceivedCol)
        : findCol(
            ['qtyrec', 'qtyrcvd', 'recqty', 'receivedqty', 'received', 'rcvd'],
            qtyOrdCol !== -1 ? [qtyOrdCol] : []
          );
    const costCol =
      headerIdx(poProfile.columns.costCol) !== -1
        ? headerIdx(poProfile.columns.costCol)
        : findCol(['cost', 'unitcost', 'pocost', 'ordercost', 'buyprice', 'price']);
    const dateCol =
      headerIdx(poProfile.columns.dateCol) !== -1
        ? headerIdx(poProfile.columns.dateCol)
        : findCol(['orderdate', 'podate', 'recdate', 'invdate', 'date', 'orddate', 'expdate']);
    const statusCol =
      headerIdx(poProfile.columns.statusCol) !== -1
        ? headerIdx(poProfile.columns.statusCol)
        : findCol(['status', 'postat', 'linestat', 'closed']);
    const deptCol =
      headerIdx(poProfile.columns.categoryCol) !== -1
        ? headerIdx(poProfile.columns.categoryCol)
        : findCol(['dept', 'department', 'category', 'class']);
    const caseCol =
      headerIdx(poProfile.columns.unitsPerCaseCol) !== -1
        ? headerIdx(poProfile.columns.unitsPerCaseCol)
        : findCol(['casepack', 'unitspercase', 'packsize', 'caseqty']);

    const defaultPoBase =
      fileName.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-') || 'MB-PO';
    const negSaleOccMap = new Map<string, number>();
    let lastValidPoDate = '';
    if (dateCol >= 0) {
      const probeLimit = Math.min(parsed.rows.length, 200);
      for (let p = 0; p < probeLimit; p++) {
        const probeYmd = parsed.rows[p][dateCol]
          ? parseDbfDateToYmd(parsed.rows[p][dateCol], '')
          : '';
        if (probeYmd) {
          lastValidPoDate = probeYmd;
          break;
        }
      }
    }
    const poDateMap = new Map<string, string>();

    for (let r = 0; r < parsed.rows.length; r++) {
      const row = parsed.rows[r];
      const rawSku = skuCol >= 0 && row[skuCol] ? row[skuCol].trim() : '';
      const rawVendorSku =
        vendorSkuCol >= 0 && row[vendorSkuCol] ? row[vendorSkuCol].trim() : '';
      const rawName = nameCol >= 0 && row[nameCol] ? row[nameCol].trim() : '';

      if (!rawSku && !rawVendorSku && !rawName) continue;

      const rawOrd = qtyOrdCol >= 0 && row[qtyOrdCol] ? row[qtyOrdCol] : '0';
      const qtyOrdered = parseSignedDbfQty(rawOrd);

      const rawRcv = qtyRcvCol >= 0 && row[qtyRcvCol] ? row[qtyRcvCol] : '0';
      const qtyReceived = parseSignedDbfQty(rawRcv);

      // Determine the effective signed quantity on this row
      const signedLineQty =
        qtyOrdered < 0
          ? qtyOrdered
          : qtyReceived < 0
          ? qtyReceived
          : isPoHiFile
          ? qtyReceived > 0
            ? qtyReceived
            : qtyOrdered
          : qtyOrdered;

      const rawPo = poNumCol >= 0 && row[poNumCol] ? row[poNumCol].trim() : '';
      const matchedHeader = rawPo ? headerMap.get(rawPo.toLowerCase()) : undefined;

      const rowMatch = matchDbfRowToCatalog(row, parsed.headers, poProfile, matcher);
      const catalogMatch = rowMatch.matchedItem || lookupCatalog(rawSku, rawVendorSku);
      const rowVendorId =
        vendorIdCol >= 0 && row[vendorIdCol] ? row[vendorIdCol].trim() : '';
      const rowVendor = vendorCol >= 0 && row[vendorCol] ? row[vendorCol].trim() : '';
      const resolvedVendor =
        resolveVendorDisplayName(matchedHeader?.vendor, managedVendors) ||
        resolveVendorDisplayName(rowVendorId, managedVendors) ||
        resolveVendorDisplayName(rowVendor, managedVendors) ||
        resolveVendorDisplayName(catalogMatch?.vendor, managedVendors) ||
        'MicroBiz Vendor';

      const poNumber = rawPo
        ? rawPo.toUpperCase().startsWith('PO')
          ? rawPo
          : `PO-${rawPo}`
        : `PO-${defaultPoBase}-${resolvedVendor.replace(/[^a-zA-Z0-9]+/g, '').slice(0, 8) || 'OPEN'}`;

      const poDateKey = poNumber.toLowerCase();
      const rowDateYmd =
        dateCol >= 0 && row[dateCol] ? parseDbfDateToYmd(row[dateCol], '') : '';
      if (rowDateYmd) {
        lastValidPoDate = rowDateYmd;
        poDateMap.set(poDateKey, rowDateYmd);
      }
      const resolvedDate =
        rowDateYmd ||
        matchedHeader?.orderDate ||
        poDateMap.get(poDateKey) ||
        lastValidPoDate ||
        todayStr;

      const rawCost = costCol >= 0 && row[costCol] ? row[costCol] : '';
      const parsedCost = parseFloat(rawCost.replace(/[^0-9.-]/g, ''));
      const resolvedCost =
        !isNaN(parsedCost) && parsedCost > 0 ? parsedCost : catalogMatch?.cost;

      const finalSku = catalogMatch?.sku || rawSku || rawVendorSku || `MB-ITEM-${r + 1}`;
      const finalVendorSku = rawVendorSku || catalogMatch?.vendorSku || undefined;
      const finalName = rawName || catalogMatch?.name || `Item ${finalSku}`;
      const finalCategory =
        (deptCol >= 0 && row[deptCol] ? row[deptCol].trim() : '') ||
        catalogMatch?.category ||
        undefined;

      // NEGATIVE QUANTITY LINE ON PO_HI.DBF (OR PO FILE): Bar/Restaurant supply at cost -> Treat as a Sale at cost with $0 profit!
      if (signedLineQty < 0) {
        const qtySold = Math.abs(signedLineQty);
        const unitCost = resolvedCost ?? catalogMatch?.cost ?? 0;
        const unitPrice = unitCost;
        const totalRevenue = Number((qtySold * unitPrice).toFixed(2));
        const grossProfit = 0;
        const timestamp = parseDbfSaleTimestamp(resolvedDate, '', nowIso);
        const negCoreKey = [
          'po_hi_neg_cost',
          poNumber.toLowerCase(),
          finalSku.toLowerCase(),
          resolvedDate,
          qtySold.toFixed(2),
        ].join('|');
        const negOcc = negSaleOccMap.get(negCoreKey) || 0;
        negSaleOccMap.set(negCoreKey, negOcc + 1);
        const signature = `${negCoreKey}|occ_${negOcc}`;

        negativeQtySales.push({
          id: `pohisale_${Date.now()}_${r}_${Math.random().toString(36).slice(2, 6)}`,
          signature,
          invoiceNumber: poNumber,
          poNumber,
          destination: resolvedVendor,
          timestamp,
          sku: finalSku,
          vendorSku: finalVendorSku,
          vendor: resolvedVendor,
          itemName: finalName,
          category: finalCategory,
          qtySold,
          unitPrice,
          unitCost,
          totalRevenue,
          grossProfit,
          source: 'po_hi_negative',
          sourceFileName: fileName,
        });
        continue;
      }

      // For standard open PO files (not PO_HI.DBF vendor invoice history), skip closed/received lines
      const lineStatus =
        statusCol >= 0 && row[statusCol] ? row[statusCol].trim().toUpperCase() : '';
      if (
        !isPoHiFile &&
        (lineStatus === 'C' ||
          lineStatus === 'CLOSED' ||
          lineStatus === 'R' ||
          lineStatus === 'RECEIVED' ||
          lineStatus === 'CANCELLED')
      ) {
        continue;
      }

      if (!isPoHiFile && matchedHeader?.isClosed) continue;

      const qtyReceivedAlready = qtyReceived > 0 ? qtyReceived : 0;
      const openQty = isPoHiFile
        ? Math.round(Math.max(0, signedLineQty))
        : Math.round(Math.max(0, qtyOrdered - qtyReceivedAlready));
      if (openQty <= 0) continue;

      const rawCase = caseCol >= 0 && row[caseCol] ? row[caseCol] : '';
      const parsedCase = parseInt(rawCase.replace(/[^0-9]/g, ''), 10);
      const resolvedUnitsPerCase =
        !isNaN(parsedCase) && parsedCase > 1 ? parsedCase : catalogMatch?.unitsPerCase;

      const poKey = poNumber.toLowerCase();
      let poGroup = groupedPoMap.get(poKey);
      if (!poGroup) {
        poGroup = {
          poNumber,
          vendorName: resolvedVendor,
          date: resolvedDate,
          notes:
            matchedHeader?.notes ||
            `Synced from MicroBiz ${fileName}${headerMap.size > 0 ? ' + PO.DBF' : ''}`,
          source:
            sourceOverride ||
            (isPoHiFile ? 'po_hi_dbf' : format === 'dbf' ? 'microbiz_po_dbf' : 'csv'),
          items: [],
          itemBySkuMap: new Map<string, ReceivingLineItem>(),
        };
        groupedPoMap.set(poKey, poGroup);
      }

      // Merge duplicate SKU lines within the same PO in O(1) time
      const normSkuKey = finalSku.trim().toLowerCase();
      const existingLine = poGroup.itemBySkuMap.get(normSkuKey);
      if (existingLine) {
        existingLine.expectedInvoiceQty += openQty;
        if (resolvedCost !== undefined) existingLine.cost = resolvedCost;
      } else {
        const newLine: ReceivingLineItem = {
          id: `mbpo_line_${Date.now()}_${r}_${Math.random().toString(36).slice(2, 6)}`,
          sku: finalSku,
          alternateBarcodes: catalogMatch?.alternateBarcodes,
          vendor: resolvedVendor,
          vendorSku: finalVendorSku,
          name: finalName,
          size: catalogMatch?.size,
          category: finalCategory,
          location: catalogMatch?.location,
          expectedInvoiceQty: openQty,
          receivedQty: 0,
          cost: resolvedCost,
          unit: catalogMatch?.unit || 'ea',
          unitsPerCase: resolvedUnitsPerCase,
        };
        poGroup.items.push(newLine);
        poGroup.itemBySkuMap.set(normSkuKey, newLine);
      }
    }
  }

  // Process PRODUCT.DBF files that contain ON_ORDER > 0 items
  for (const pf of productOnOrderFiles) {
    const parsedProd = parseMicroBizBufferOrCsv(pf.data, pf.fileName, {
      catalogItems,
      customProfile: customProfile?.tableType === 'product' ? customProfile : undefined,
    });
    const onOrderItems = parsedProd.items.filter((i) => (i.onOrderQty || 0) > 0);
    for (let idx = 0; idx < onOrderItems.length; idx++) {
      const item = onOrderItems[idx];
      const openQty = Math.round(item.onOrderQty || 0);
      if (openQty <= 0) continue;

      const catalogMatch = lookupCatalog(item.sku, item.vendorSku);
      const vendorName = (
        resolveVendorDisplayName(item.vendor) ||
        resolveVendorDisplayName(catalogMatch?.vendor) ||
        'MicroBiz On-Order Vendor'
      ).trim();
      const vendorSlug =
        vendorName.replace(/[^a-zA-Z0-9]+/g, '').toUpperCase().slice(0, 8) || 'VENDOR';
      const poNumber = `PO-ONORD-${vendorSlug}`;
      const poKey = poNumber.toLowerCase();

      let poGroup = groupedPoMap.get(poKey);
      if (!poGroup) {
        poGroup = {
          poNumber,
          vendorName,
          date: todayStr,
          notes: `Auto-generated from MicroBiz ${pf.fileName} ON_ORDER column`,
          source: sourceOverride || 'microbiz_product_on_order',
          items: [],
          itemBySkuMap: new Map<string, ReceivingLineItem>(),
        };
        groupedPoMap.set(poKey, poGroup);
      }

      const finalSku = catalogMatch?.sku || item.sku;
      const normSkuKey = finalSku.trim().toLowerCase();
      const existingLine = poGroup.itemBySkuMap.get(normSkuKey);
      if (existingLine) {
        existingLine.expectedInvoiceQty += openQty;
        if ((item.cost ?? catalogMatch?.cost) !== undefined) {
          existingLine.cost = item.cost ?? catalogMatch?.cost;
        }
      } else {
        const newLine: ReceivingLineItem = {
          id: `mbonord_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
          sku: finalSku,
          alternateBarcodes: catalogMatch?.alternateBarcodes || item.alternateBarcodes,
          vendor: vendorName,
          vendorSku: item.vendorSku || catalogMatch?.vendorSku,
          name: item.name || catalogMatch?.name || `Item ${item.sku}`,
          size: item.size || catalogMatch?.size,
          category: item.category || catalogMatch?.category,
          location: item.location || catalogMatch?.location,
          expectedInvoiceQty: openQty,
          receivedQty: 0,
          cost: item.cost ?? catalogMatch?.cost,
          unit: item.unit || catalogMatch?.unit || 'ea',
          unitsPerCase: item.unitsPerCase ?? catalogMatch?.unitsPerCase,
        };
        poGroup.items.push(newLine);
        poGroup.itemBySkuMap.set(normSkuKey, newLine);
      }
    }
  }

  const invoices: ReceivingInvoice[] = [];
  let totalOpenLines = 0;
  let totalOpenUnits = 0;

  groupedPoMap.forEach((group, idx) => {
    if (group.items.length === 0) return;
    totalOpenLines += group.items.length;
    totalOpenUnits += group.items.reduce((sum, i) => sum + i.expectedInvoiceQty, 0);

    invoices.push({
      id: `mbpo_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      invoiceNumber: group.poNumber,
      vendorName: group.vendorName,
      date: group.date,
      createdAt: nowIso,
      status: 'pending',
      source: group.source,
      notes: group.notes,
      items: group.items,
    });
  });

  const totalNegativeSaleLines = negativeQtySales.length;
  const totalNegativeSaleUnits = negativeQtySales.reduce((sum, s) => sum + s.qtySold, 0);

  const fileNamesList = files.map((f) => f.fileName).join(' + ');
  return {
    invoices,
    totalOpenLines,
    totalOpenUnits,
    negativeQtySales,
    totalNegativeSaleLines,
    totalNegativeSaleUnits,
    sourceSummary: fileNamesList,
  };
}

/**
 * Non-blocking async version of `parseMicroBizPurchaseOrderFiles` that time-slices binary DBF decoding
 * and 15,000-row PO/PO_HI parsing so syncing `PO_HI.DBF` never freezes the UI thread.
 */
export async function parseMicroBizPurchaseOrderFilesAsync(
  files: Array<{ data: ArrayBuffer | string; fileName: string }>,
  catalogItems: InventoryItem[] = [],
  sourceOverride?: ReceivingInvoiceSource,
  customProfile?: DbfFieldMappingProfile
): Promise<MicroBizPoParseResult> {
  if (!files || files.length === 0) {
    return {
      invoices: [],
      totalOpenLines: 0,
      totalOpenUnits: 0,
      negativeQtySales: [],
      totalNegativeSaleLines: 0,
      totalNegativeSaleUnits: 0,
      sourceSummary: 'No files provided',
    };
  }

  const matcher = createCatalogMatcher(catalogItems);
  const catalogByCode = new Map<string, InventoryItem>();
  for (const item of catalogItems) {
    const skuKey = (item.sku || '').trim().toLowerCase();
    if (skuKey) {
      catalogByCode.set(skuKey, item);
      const z = skuKey.replace(/^0+/, '');
      if (z) catalogByCode.set(z, item);
    }
    if (item.vendorSku) {
      const vKey = item.vendorSku.trim().toLowerCase();
      if (vKey) {
        catalogByCode.set(vKey, item);
        const vz = vKey.replace(/^0+/, '');
        if (vz) catalogByCode.set(vz, item);
      }
    }
    if (item.alternateBarcodes) {
      for (const alt of item.alternateBarcodes) {
        const aKey = (alt || '').trim().toLowerCase();
        if (aKey) {
          catalogByCode.set(aKey, item);
          const az = aKey.replace(/^0+/, '');
          if (az) catalogByCode.set(az, item);
        }
      }
    }
  }

  const lookupCatalog = (sku?: string, vendorSku?: string): InventoryItem | undefined => {
    for (const raw of [sku, vendorSku]) {
      const clean = (raw || '').trim().toLowerCase();
      if (!clean) continue;
      const direct = catalogByCode.get(clean) || catalogByCode.get(clean.replace(/^0+/, ''));
      if (direct) return direct;
    }
    return undefined;
  };

  interface PoHeaderRecord {
    poNum: string;
    vendor: string;
    orderDate: string;
    status: string;
    notes?: string;
    isClosed: boolean;
  }

  const headerMap = new Map<string, PoHeaderRecord>();
  const lineFiles: Array<{ parsed: ParsedCsvData; fileName: string; format: 'dbf' | 'csv' }> = [];
  const productOnOrderFiles: Array<{ data: ArrayBuffer | string; fileName: string }> = [];

  for (const file of files) {
    const lowerName = file.fileName.toLowerCase();
    const isDbf =
      lowerName.endsWith('.dbf') ||
      (typeof file.data !== 'string' &&
        file.data.byteLength >= 32 &&
        !lowerName.endsWith('.csv') &&
        !lowerName.endsWith('.txt'));

    let parsed: ParsedCsvData;
    let format: 'dbf' | 'csv' = 'dbf';
    if (isDbf && typeof file.data !== 'string') {
      parsed = await parseDbfBufferAsync(file.data, { maxTailRecords: 45000 });
      format = 'dbf';
    } else {
      const text =
        typeof file.data === 'string'
          ? file.data
          : new TextDecoder('utf-8').decode(new Uint8Array(file.data));
      await yieldToBrowserMainThread();
      parsed = parseCsv(text);
      format = 'csv';
    }

    await yieldToBrowserMainThread();
    if (parsed.headers.length === 0 || parsed.rows.length === 0) continue;

    const norm = parsed.headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
    const hasPoNumCol = norm.some((h) =>
      ['ponum', 'pono', 'po', 'poid', 'orderno', 'ordernum', 'invno', 'invoiceno', 'docno'].includes(h)
    );
    const hasSkuCol = norm.some((h) =>
      [
        'sku',
        'itemno',
        'itemcode',
        'prodcode',
        'partno',
        'vendpart',
        'vpartno',
        'upc',
        'barcode',
        'alu',
        'code',
      ].includes(h)
    );
    const hasOnHandCol = norm.some((h) => ['onhand', 'qtyonhand', 'qoh'].includes(h));
    const hasOnOrderCol = norm.some((h) =>
      ['onorder', 'onord', 'qtyonord', 'qtyonorder', 'openpo'].includes(h)
    );

    const isHeaderOnlyFile =
      (lowerName.includes('pohdr') ||
        lowerName === 'po.dbf' ||
        lowerName.endsWith('/po.dbf') ||
        (hasPoNumCol && !hasSkuCol)) &&
      !lowerName.includes('poitem') &&
      !lowerName.includes('podet') &&
      !lowerName.includes('poline');

    if (isHeaderOnlyFile && !hasSkuCol) {
      const findIdx = (pats: string[]) =>
        norm.findIndex((h) => pats.some((p) => h === p || h.includes(p)));

      const poCol = findIdx(['ponum', 'pono', 'poid', 'orderno', 'po', 'docno']);
      const vendCol = findIdx([
        'vendid',
        'vendno',
        'vennum',
        'venno',
        'vencode',
        'vendor',
        'supplier',
        'vendname',
        'company',
      ]);
      const dateCol = findIdx(['orderdate', 'podate', 'date', 'orddate', 'created']);
      const statusCol = findIdx(['status', 'postat', 'state', 'closed', 'complete', 'received']);
      const notesCol = findIdx(['notes', 'comment', 'memo', 'remark', 'shipvia']);

      const managedVendors = loadManagedVendors();
      for (const row of parsed.rows) {
        const rawPo = poCol >= 0 && row[poCol] ? row[poCol].trim() : '';
        if (!rawPo) continue;
        const rawVend = vendCol >= 0 && row[vendCol] ? row[vendCol].trim() : '';
        const vendor = resolveVendorDisplayName(rawVend, managedVendors) || rawVend;
        const rawDate = dateCol >= 0 && row[dateCol] ? row[dateCol].trim() : '';
        const rawStatus = statusCol >= 0 && row[statusCol] ? row[statusCol].trim() : '';
        const notes = notesCol >= 0 && row[notesCol] ? row[notesCol].trim() : undefined;

        const statusUpper = rawStatus.toUpperCase();
        const isClosed =
          statusUpper === 'C' ||
          statusUpper === 'CLOSED' ||
          statusUpper === 'R' ||
          statusUpper === 'RECEIVED' ||
          statusUpper === 'COMPLETE' ||
          statusUpper === 'COMPLETED' ||
          statusUpper === 'CANCELLED' ||
          statusUpper === 'VOID' ||
          statusUpper === 'TRUE';

        const formattedDate = parseDbfDateToYmd(
          rawDate,
          new Date().toISOString().slice(0, 10)
        );

        headerMap.set(rawPo.toLowerCase(), {
          poNum: rawPo,
          vendor,
          orderDate: formattedDate,
          status: rawStatus || 'OPEN',
          notes,
          isClosed,
        });
      }
    } else if (
      (lowerName.includes('product') || (hasOnHandCol && hasOnOrderCol && !hasPoNumCol)) &&
      !lowerName.includes('poitem')
    ) {
      productOnOrderFiles.push(file);
    } else {
      lineFiles.push({ parsed, fileName: file.fileName, format });
    }
  }

  const nowIso = new Date().toISOString();
  const todayStr = nowIso.slice(0, 10);
  const groupedPoMap = new Map<
    string,
    {
      poNumber: string;
      vendorName: string;
      date: string;
      notes?: string;
      source: ReceivingInvoiceSource;
      items: ReceivingLineItem[];
      itemBySkuMap: Map<string, ReceivingLineItem>;
    }
  >();

  const negativeQtySales: MicroBizSaleRecord[] = [];
  const managedVendors = loadManagedVendors();

  for (const lf of lineFiles) {
    const { parsed, fileName, format } = lf;
    const isPoHiFile =
      fileName.toLowerCase().includes('po_hi') || fileName.toLowerCase().includes('pohi');
    const poProfile = customProfile || buildDefaultDbfMappingProfile(parsed.headers, 'po');
    const headerIdx = (colName?: string): number =>
      colName ? parsed.headers.findIndex((h) => h.toLowerCase() === colName.toLowerCase()) : -1;

    const norm = parsed.headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
    const findCol = (patterns: string[], exclude: number[] = []): number => {
      for (const pat of patterns) {
        const idx = norm.findIndex((h, i) => !exclude.includes(i) && h === pat);
        if (idx !== -1) return idx;
      }
      for (const pat of patterns) {
        const idx = norm.findIndex((h, i) => !exclude.includes(i) && h.includes(pat));
        if (idx !== -1) return idx;
      }
      return -1;
    };

    const poNumCol =
      headerIdx(poProfile.columns.poNumCol) !== -1
        ? headerIdx(poProfile.columns.poNumCol)
        : findCol([
            'ponum',
            'pono',
            'poid',
            'purchaseorder',
            'orderno',
            'ordernum',
            'invoiceno',
            'invno',
            'docno',
            'po',
          ]);
    const skuCol =
      headerIdx(poProfile.columns.skuCol || poProfile.primaryMatch.dbfColumn) !== -1
        ? headerIdx(poProfile.columns.skuCol || poProfile.primaryMatch.dbfColumn)
        : findCol(
            ['sku', 'itemno', 'itemcode', 'prodcode', 'upc', 'barcode', 'alu', 'plu', 'code'],
            poNumCol !== -1 ? [poNumCol] : []
          );
    const vendorSkuCol =
      headerIdx(poProfile.columns.vendorSkuCol) !== -1
        ? headerIdx(poProfile.columns.vendorSkuCol)
        : findCol(
            ['vendpart', 'vpartno', 'vendorsku', 'partno', 'mfgpart', 'suppsku'],
            [poNumCol, skuCol].filter((c) => c !== -1)
          );
    const nameCol =
      headerIdx(poProfile.columns.nameCol) !== -1
        ? headerIdx(poProfile.columns.nameCol)
        : findCol([
            'descr',
            'descript',
            'description',
            'itemname',
            'productname',
            'name',
            'title',
          ]);
    const vendorCol =
      headerIdx(poProfile.columns.vendorCol) !== -1
        ? headerIdx(poProfile.columns.vendorCol)
        : findCol([
            'vendid',
            'vendno',
            'vennum',
            'venno',
            'vencode',
            'vendor',
            'supplier',
            'vendname',
            'mfg',
          ]);
    const vendorIdCol = findCol([
      'vendid',
      'vendno',
      'vennum',
      'venno',
      'vencode',
      'suppid',
      'suppno',
    ]);
    const qtyOrdCol =
      headerIdx(poProfile.columns.qtyOrderedCol) !== -1
        ? headerIdx(poProfile.columns.qtyOrderedCol)
        : findCol([
            'qtyord',
            'orderqty',
            'ordered',
            'poqty',
            'onorder',
            'onord',
            'expectedqty',
            'expectedinvoiceqty',
            'qty',
            'quan',
            'quantity',
          ]);
    const qtyRcvCol =
      headerIdx(poProfile.columns.qtyReceivedCol) !== -1
        ? headerIdx(poProfile.columns.qtyReceivedCol)
        : findCol(
            ['qtyrec', 'qtyrcvd', 'recqty', 'receivedqty', 'received', 'rcvd'],
            qtyOrdCol !== -1 ? [qtyOrdCol] : []
          );
    const costCol =
      headerIdx(poProfile.columns.costCol) !== -1
        ? headerIdx(poProfile.columns.costCol)
        : findCol(['cost', 'unitcost', 'pocost', 'ordercost', 'buyprice', 'price']);
    const dateCol =
      headerIdx(poProfile.columns.dateCol) !== -1
        ? headerIdx(poProfile.columns.dateCol)
        : findCol(['orderdate', 'podate', 'recdate', 'invdate', 'date', 'orddate', 'expdate']);
    const statusCol =
      headerIdx(poProfile.columns.statusCol) !== -1
        ? headerIdx(poProfile.columns.statusCol)
        : findCol(['status', 'postat', 'linestat', 'closed']);
    const deptCol =
      headerIdx(poProfile.columns.categoryCol) !== -1
        ? headerIdx(poProfile.columns.categoryCol)
        : findCol(['dept', 'department', 'category', 'class']);
    const caseCol =
      headerIdx(poProfile.columns.unitsPerCaseCol) !== -1
        ? headerIdx(poProfile.columns.unitsPerCaseCol)
        : findCol(['casepack', 'unitspercase', 'packsize', 'caseqty']);

    const defaultPoBase =
      fileName.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-') || 'MB-PO';
    const negSaleOccMap = new Map<string, number>();
    let lastValidPoDate = '';
    if (dateCol >= 0) {
      const probeLimit = Math.min(parsed.rows.length, 200);
      for (let p = 0; p < probeLimit; p++) {
        const probeYmd = parsed.rows[p][dateCol]
          ? parseDbfDateToYmd(parsed.rows[p][dateCol], '')
          : '';
        if (probeYmd) {
          lastValidPoDate = probeYmd;
          break;
        }
      }
    }
    const poDateMap = new Map<string, string>();

    let sliceStart = performance.now();
    for (let r = 0; r < parsed.rows.length; r++) {
      if (r > 0 && r % 600 === 0 && performance.now() - sliceStart > 10) {
        await yieldToBrowserMainThread();
        sliceStart = performance.now();
      }

      const row = parsed.rows[r];
      const rawSku = skuCol >= 0 && row[skuCol] ? row[skuCol].trim() : '';
      const rawVendorSku =
        vendorSkuCol >= 0 && row[vendorSkuCol] ? row[vendorSkuCol].trim() : '';
      const rawName = nameCol >= 0 && row[nameCol] ? row[nameCol].trim() : '';

      if (!rawSku && !rawVendorSku && !rawName) continue;

      const rawOrd = qtyOrdCol >= 0 && row[qtyOrdCol] ? row[qtyOrdCol] : '0';
      const qtyOrdered = parseSignedDbfQty(rawOrd);

      const rawRcv = qtyRcvCol >= 0 && row[qtyRcvCol] ? row[qtyRcvCol] : '0';
      const qtyReceived = parseSignedDbfQty(rawRcv);

      const signedLineQty =
        qtyOrdered < 0
          ? qtyOrdered
          : qtyReceived < 0
          ? qtyReceived
          : isPoHiFile
          ? qtyReceived > 0
            ? qtyReceived
            : qtyOrdered
          : qtyOrdered;

      const rawPo = poNumCol >= 0 && row[poNumCol] ? row[poNumCol].trim() : '';
      const matchedHeader = rawPo ? headerMap.get(rawPo.toLowerCase()) : undefined;

      const rowMatch = matchDbfRowToCatalog(row, parsed.headers, poProfile, matcher);
      const catalogMatch = rowMatch.matchedItem || lookupCatalog(rawSku, rawVendorSku);
      const rowVendorId =
        vendorIdCol >= 0 && row[vendorIdCol] ? row[vendorIdCol].trim() : '';
      const rowVendor = vendorCol >= 0 && row[vendorCol] ? row[vendorCol].trim() : '';
      const resolvedVendor =
        resolveVendorDisplayName(matchedHeader?.vendor, managedVendors) ||
        resolveVendorDisplayName(rowVendorId, managedVendors) ||
        resolveVendorDisplayName(rowVendor, managedVendors) ||
        resolveVendorDisplayName(catalogMatch?.vendor, managedVendors) ||
        'MicroBiz Vendor';

      const poNumber = rawPo
        ? rawPo.toUpperCase().startsWith('PO')
          ? rawPo
          : `PO-${rawPo}`
        : `PO-${defaultPoBase}-${resolvedVendor.replace(/[^a-zA-Z0-9]+/g, '').slice(0, 8) || 'OPEN'}`;

      const poDateKey = poNumber.toLowerCase();
      const rowDateYmd =
        dateCol >= 0 && row[dateCol] ? parseDbfDateToYmd(row[dateCol], '') : '';
      if (rowDateYmd) {
        lastValidPoDate = rowDateYmd;
        poDateMap.set(poDateKey, rowDateYmd);
      }
      const resolvedDate =
        rowDateYmd ||
        matchedHeader?.orderDate ||
        poDateMap.get(poDateKey) ||
        lastValidPoDate ||
        todayStr;

      const rawCost = costCol >= 0 && row[costCol] ? row[costCol] : '';
      const parsedCost = parseFloat(rawCost.replace(/[^0-9.-]/g, ''));
      const resolvedCost =
        !isNaN(parsedCost) && parsedCost > 0 ? parsedCost : catalogMatch?.cost;

      const finalSku = catalogMatch?.sku || rawSku || rawVendorSku || `MB-ITEM-${r + 1}`;
      const finalVendorSku = rawVendorSku || catalogMatch?.vendorSku || undefined;
      const finalName = rawName || catalogMatch?.name || `Item ${finalSku}`;
      const finalCategory =
        (deptCol >= 0 && row[deptCol] ? row[deptCol].trim() : '') ||
        catalogMatch?.category ||
        undefined;

      // NEGATIVE QUANTITY LINE ON PO_HI.DBF (OR PO FILE): Bar/Restaurant supply at cost -> Treat as a Sale at cost with $0 profit!
      if (signedLineQty < 0) {
        const qtySold = Math.abs(signedLineQty);
        const unitCost = resolvedCost ?? catalogMatch?.cost ?? 0;
        const unitPrice = unitCost;
        const totalRevenue = Number((qtySold * unitPrice).toFixed(2));
        const grossProfit = 0;
        const timestamp = parseDbfSaleTimestamp(resolvedDate, '', nowIso);
        const negCoreKey = [
          'po_hi_neg_cost',
          poNumber.toLowerCase(),
          finalSku.toLowerCase(),
          resolvedDate,
          qtySold.toFixed(2),
        ].join('|');
        const negOcc = negSaleOccMap.get(negCoreKey) || 0;
        negSaleOccMap.set(negCoreKey, negOcc + 1);
        const signature = `${negCoreKey}|occ_${negOcc}`;

        negativeQtySales.push({
          id: `pohisale_${Date.now()}_${r}_${Math.random().toString(36).slice(2, 6)}`,
          signature,
          invoiceNumber: poNumber,
          poNumber,
          destination: resolvedVendor,
          timestamp,
          sku: finalSku,
          vendorSku: finalVendorSku,
          vendor: resolvedVendor,
          itemName: finalName,
          category: finalCategory,
          qtySold,
          unitPrice,
          unitCost,
          totalRevenue,
          grossProfit,
          source: 'po_hi_negative',
          sourceFileName: fileName,
        });
        continue;
      }

      const lineStatus =
        statusCol >= 0 && row[statusCol] ? row[statusCol].trim().toUpperCase() : '';
      if (
        !isPoHiFile &&
        (lineStatus === 'C' ||
          lineStatus === 'CLOSED' ||
          lineStatus === 'R' ||
          lineStatus === 'RECEIVED' ||
          lineStatus === 'CANCELLED')
      ) {
        continue;
      }

      if (!isPoHiFile && matchedHeader?.isClosed) continue;

      const qtyReceivedAlready = qtyReceived > 0 ? qtyReceived : 0;
      const openQty = isPoHiFile
        ? Math.round(Math.max(0, signedLineQty))
        : Math.round(Math.max(0, qtyOrdered - qtyReceivedAlready));
      if (openQty <= 0) continue;

      const rawCase = caseCol >= 0 && row[caseCol] ? row[caseCol] : '';
      const parsedCase = parseInt(rawCase.replace(/[^0-9]/g, ''), 10);
      const resolvedUnitsPerCase =
        !isNaN(parsedCase) && parsedCase > 1 ? parsedCase : catalogMatch?.unitsPerCase;

      const poKey = poNumber.toLowerCase();
      let poGroup = groupedPoMap.get(poKey);
      if (!poGroup) {
        poGroup = {
          poNumber,
          vendorName: resolvedVendor,
          date: resolvedDate,
          notes:
            matchedHeader?.notes ||
            `Synced from MicroBiz ${fileName}${headerMap.size > 0 ? ' + PO.DBF' : ''}`,
          source:
            sourceOverride ||
            (isPoHiFile ? 'po_hi_dbf' : format === 'dbf' ? 'microbiz_po_dbf' : 'csv'),
          items: [],
          itemBySkuMap: new Map<string, ReceivingLineItem>(),
        };
        groupedPoMap.set(poKey, poGroup);
      }

      const normSkuKey = finalSku.trim().toLowerCase();
      const existingLine = poGroup.itemBySkuMap.get(normSkuKey);
      if (existingLine) {
        existingLine.expectedInvoiceQty += openQty;
        if (resolvedCost !== undefined) existingLine.cost = resolvedCost;
      } else {
        const newLine: ReceivingLineItem = {
          id: `mbpo_line_${Date.now()}_${r}_${Math.random().toString(36).slice(2, 6)}`,
          sku: finalSku,
          alternateBarcodes: catalogMatch?.alternateBarcodes,
          vendor: resolvedVendor,
          vendorSku: finalVendorSku,
          name: finalName,
          size: catalogMatch?.size,
          category: finalCategory,
          location: catalogMatch?.location,
          expectedInvoiceQty: openQty,
          receivedQty: 0,
          cost: resolvedCost,
          unit: catalogMatch?.unit || 'ea',
          unitsPerCase: resolvedUnitsPerCase,
        };
        poGroup.items.push(newLine);
        poGroup.itemBySkuMap.set(normSkuKey, newLine);
      }
    }
  }

  for (const pf of productOnOrderFiles) {
    const parsedProd = await parseMicroBizBufferOrCsvAsync(pf.data, pf.fileName, {
      catalogItems,
      customProfile: customProfile?.tableType === 'product' ? customProfile : undefined,
    });
    const onOrderItems = parsedProd.items.filter((i) => (i.onOrderQty || 0) > 0);
    for (let idx = 0; idx < onOrderItems.length; idx++) {
      const item = onOrderItems[idx];
      const openQty = Math.round(item.onOrderQty || 0);
      if (openQty <= 0) continue;

      const catalogMatch = lookupCatalog(item.sku, item.vendorSku);
      const vendorName = (
        resolveVendorDisplayName(item.vendor, managedVendors) ||
        resolveVendorDisplayName(catalogMatch?.vendor, managedVendors) ||
        'MicroBiz On-Order Vendor'
      ).trim();
      const vendorSlug =
        vendorName.replace(/[^a-zA-Z0-9]+/g, '').toUpperCase().slice(0, 8) || 'VENDOR';
      const poNumber = `PO-ONORD-${vendorSlug}`;
      const poKey = poNumber.toLowerCase();

      let poGroup = groupedPoMap.get(poKey);
      if (!poGroup) {
        poGroup = {
          poNumber,
          vendorName,
          date: todayStr,
          notes: `Auto-generated from MicroBiz ${pf.fileName} ON_ORDER column`,
          source: sourceOverride || 'microbiz_product_on_order',
          items: [],
          itemBySkuMap: new Map<string, ReceivingLineItem>(),
        };
        groupedPoMap.set(poKey, poGroup);
      }

      const finalSku = catalogMatch?.sku || item.sku;
      const normSkuKey = finalSku.trim().toLowerCase();
      const existingLine = poGroup.itemBySkuMap.get(normSkuKey);
      if (existingLine) {
        existingLine.expectedInvoiceQty += openQty;
        if ((item.cost ?? catalogMatch?.cost) !== undefined) {
          existingLine.cost = item.cost ?? catalogMatch?.cost;
        }
      } else {
        const newLine: ReceivingLineItem = {
          id: `mbonord_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
          sku: finalSku,
          alternateBarcodes: catalogMatch?.alternateBarcodes || item.alternateBarcodes,
          vendor: vendorName,
          vendorSku: item.vendorSku || catalogMatch?.vendorSku,
          name: item.name || catalogMatch?.name || `Item ${item.sku}`,
          size: item.size || catalogMatch?.size,
          category: item.category || catalogMatch?.category,
          location: item.location || catalogMatch?.location,
          expectedInvoiceQty: openQty,
          receivedQty: 0,
          cost: item.cost ?? catalogMatch?.cost,
          unit: item.unit || catalogMatch?.unit || 'ea',
          unitsPerCase: item.unitsPerCase ?? catalogMatch?.unitsPerCase,
        };
        poGroup.items.push(newLine);
        poGroup.itemBySkuMap.set(normSkuKey, newLine);
      }
    }
  }

  const invoices: ReceivingInvoice[] = [];
  let totalOpenLines = 0;
  let totalOpenUnits = 0;

  groupedPoMap.forEach((group, idx) => {
    if (group.items.length === 0) return;
    totalOpenLines += group.items.length;
    totalOpenUnits += group.items.reduce((sum, i) => sum + i.expectedInvoiceQty, 0);

    invoices.push({
      id: `mbpo_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      invoiceNumber: group.poNumber,
      vendorName: group.vendorName,
      date: group.date,
      createdAt: nowIso,
      status: 'pending',
      source: group.source,
      notes: group.notes,
      items: group.items,
    });
  });

  const totalNegativeSaleLines = negativeQtySales.length;
  const totalNegativeSaleUnits = negativeQtySales.reduce((sum, s) => sum + s.qtySold, 0);

  const fileNamesList = files.map((f) => f.fileName).join(' + ');
  return {
    invoices,
    totalOpenLines,
    totalOpenUnits,
    negativeQtySales,
    totalNegativeSaleLines,
    totalNegativeSaleUnits,
    sourceSummary: fileNamesList,
  };
}

/**
 * Generates realistic binary MicroBiz for Windows `PO.DBF` (header) and `POITEM.DBF` (line items) buffers
 * using the current catalog so staff can test syncing open MicroBiz Purchase Orders with 1 click.
 */
export function createSampleMicroBizPoDbfBuffers(
  existingItems?: InventoryItem[]
): { poHeaderBuffer: ArrayBuffer; poItemBuffer: ArrayBuffer } {
  const pool: InventoryItem[] =
    existingItems && existingItems.length > 0
      ? existingItems.slice(0, 9)
      : [
          {
            id: 'mb_1',
            sku: '012345678905',
            vendorSku: 'MB-1001',
            name: 'MicroBiz POS Wireless Scanner',
            category: 'Hardware',
            vendor: 'MicroBiz Supply',
            expectedQty: 4,
            countedQty: 0,
            cost: 89.5,
            sellingPrice: 149.99,
          },
          {
            id: 'mb_2',
            sku: '049000000443',
            vendorSku: 'MB-1002',
            name: 'Thermal Receipt Paper Roll 80mm',
            category: 'POS Supplies',
            vendor: 'Retail Paper Co',
            expectedQty: 12,
            countedQty: 0,
            cost: 2.15,
            sellingPrice: 4.99,
          },
          {
            id: 'mb_3',
            sku: '793573194821',
            vendorSku: 'MB-1003',
            name: 'Heavy Duty Cash Drawer 16in',
            category: 'Hardware',
            vendor: 'MicroBiz Supply',
            expectedQty: 2,
            countedQty: 0,
            cost: 68.0,
            sellingPrice: 119.0,
          },
        ];

  const now = new Date();
  const formatDbfDate = (daysAgo: number): string => {
    const d = new Date(now.getTime() - daysAgo * 86400000);
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(
      d.getDate()
    ).padStart(2, '0')}`;
  };

  // Group items into up to 3 open Purchase Orders by vendor
  const vendorGroups = new Map<string, InventoryItem[]>();
  pool.forEach((item, idx) => {
    const v =
      (item.vendor || '').trim() ||
      (idx % 2 === 0 ? 'MicroBiz Supply Co.' : 'Premier Wholesale Dist.');
    const list = vendorGroups.get(v) || [];
    list.push(item);
    vendorGroups.set(v, list);
  });

  const headerRows: Record<string, string>[] = [];
  const itemRows: Record<string, string>[] = [];

  let poCounter = 4080;
  vendorGroups.forEach((groupItems, vendorName) => {
    poCounter += 1;
    const poNum = `PO-${poCounter}`;
    const orderDate = formatDbfDate(poCounter % 4);
    let poTotal = 0;

    groupItems.forEach((item, idx) => {
      const qtyOrd = (item.unitsPerCase && item.unitsPerCase > 1 ? item.unitsPerCase : 6) * ((idx % 2) + 1);
      const qtyRec = idx === 2 ? Math.floor(qtyOrd / 2) : 0; // Demonstrate partial receipt calculation
      const unitCost = item.cost && item.cost > 0 ? item.cost : 6.5;
      poTotal += (qtyOrd - qtyRec) * unitCost;

      itemRows.push({
        PO_NUM: poNum,
        SKU: (item.sku || '').slice(0, 20),
        VEND_PART: (item.vendorSku || `VP-${100 + idx}`).slice(0, 18),
        DESCR: (item.name || '').slice(0, 40),
        VENDOR: vendorName.slice(0, 22),
        QTY_ORD: qtyOrd.toFixed(2),
        QTY_REC: qtyRec.toFixed(2),
        COST: unitCost.toFixed(2),
        ORDER_DATE: orderDate,
        STATUS: 'O',
      });
    });

    headerRows.push({
      PO_NUM: poNum,
      VENDOR: vendorName.slice(0, 24),
      ORDER_DATE: orderDate,
      STATUS: 'OPEN',
      TOTAL: poTotal.toFixed(2),
      NOTES: 'MicroBiz Windows Open PO',
    });
  });

  const buildDbfBuffer = (
    fields: { name: string; type: 'C' | 'N' | 'D'; length: number; decimals: number }[],
    records: Record<string, string>[]
  ): ArrayBuffer => {
    const headerLength = 32 + fields.length * 32 + 1;
    const recordLength = 1 + fields.reduce((acc, f) => acc + f.length, 0);
    const totalBytes = headerLength + records.length * recordLength + 1;

    const buffer = new ArrayBuffer(totalBytes);
    const view = new DataView(buffer);
    const uint8 = new Uint8Array(buffer);

    uint8[0] = 0x03;
    uint8[1] = now.getFullYear() - 1900;
    uint8[2] = now.getMonth() + 1;
    uint8[3] = now.getDate();
    view.setUint32(4, records.length, true);
    view.setUint16(8, headerLength, true);
    view.setUint16(10, recordLength, true);

    let offset = 32;
    for (const field of fields) {
      for (let i = 0; i < field.name.length && i < 10; i++) {
        uint8[offset + i] = field.name.charCodeAt(i);
      }
      uint8[offset + 11] = field.type.charCodeAt(0);
      uint8[offset + 16] = field.length;
      uint8[offset + 17] = field.decimals;
      offset += 32;
    }
    uint8[offset] = 0x0d;

    let recOffset = headerLength;
    for (const rec of records) {
      uint8[recOffset] = 0x20;
      let cursor = recOffset + 1;
      for (const field of fields) {
        const val = rec[field.name] || '';
        const padded =
          field.type === 'N'
            ? val.padStart(field.length, ' ').slice(0, field.length)
            : val.padEnd(field.length, ' ').slice(0, field.length);
        for (let c = 0; c < field.length; c++) {
          uint8[cursor + c] = padded.charCodeAt(c) & 0xff;
        }
        cursor += field.length;
      }
      recOffset += recordLength;
    }
    uint8[recOffset] = 0x1a;
    return buffer;
  };

  const poHeaderFields: { name: string; type: 'C' | 'N' | 'D'; length: number; decimals: number }[] = [
    { name: 'PO_NUM', type: 'C', length: 14, decimals: 0 },
    { name: 'VENDOR', type: 'C', length: 24, decimals: 0 },
    { name: 'ORDER_DATE', type: 'D', length: 8, decimals: 0 },
    { name: 'STATUS', type: 'C', length: 10, decimals: 0 },
    { name: 'TOTAL', type: 'N', length: 10, decimals: 2 },
    { name: 'NOTES', type: 'C', length: 30, decimals: 0 },
  ];

  const poItemFields: { name: string; type: 'C' | 'N' | 'D'; length: number; decimals: number }[] = [
    { name: 'PO_NUM', type: 'C', length: 14, decimals: 0 },
    { name: 'SKU', type: 'C', length: 20, decimals: 0 },
    { name: 'VEND_PART', type: 'C', length: 18, decimals: 0 },
    { name: 'DESCR', type: 'C', length: 40, decimals: 0 },
    { name: 'VENDOR', type: 'C', length: 22, decimals: 0 },
    { name: 'QTY_ORD', type: 'N', length: 10, decimals: 2 },
    { name: 'QTY_REC', type: 'N', length: 10, decimals: 2 },
    { name: 'COST', type: 'N', length: 10, decimals: 2 },
    { name: 'ORDER_DATE', type: 'D', length: 8, decimals: 0 },
    { name: 'STATUS', type: 'C', length: 6, decimals: 0 },
  ];

  return {
    poHeaderBuffer: buildDbfBuffer(poHeaderFields, headerRows),
    poItemBuffer: buildDbfBuffer(poItemFields, itemRows),
  };
}


