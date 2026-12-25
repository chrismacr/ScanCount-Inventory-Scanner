export interface LocationRecord {
  id: string;
  name: string;
  parentLocationId?: string;
  parentLocationName?: string;
  subLocationName?: string;
  barcode: string;
  description?: string;
  isSalesFloor?: boolean;
  createdAt: string;
}

export type AbcClass = 'A' | 'B' | 'C';

export interface InventoryItem {
  id: string;
  sku: string; // Primary Barcode / UPC / SKU
  caseBarcode?: string; // Outer Case / Master Carton Barcode
  alternateBarcodes?: string[]; // Additional / Alternate Barcodes mapped to this product
  vendor?: string; // Optional Vendor / Supplier Name
  vendorSku?: string; // Vendor SKU / Supplier Part Number
  name: string;
  size?: string; // Product Size (e.g. 750ml, 12oz, Large, XL)
  category?: string;
  itemType?: string; // Product Item Type (e.g. Beer, Liquor, Wine, RTD, Soft Drink, Custom)
  location?: string; // Primary / Default assigned location
  locationCounts?: Record<string, number>; // Counted quantities broken down by location
  expectedQty: number;
  countedQty: number;
  cost?: number;
  previousCost?: number; // Previous unit cost prior to the latest cost change
  costChangedAt?: string; // ISO timestamp when unit cost last changed
  costChangeSource?: string; // Source file or action that updated unit cost (e.g. PRODUCT.DBF, INVOICE.DBF, PO_HI.DBF)
  dayPrice?: number; // Day Price per unit (e.g. CUST_NUM = 6 in MicroBiz INVOICE.DBF)
  sellingPrice?: number; // Night Price / Retail Price per unit (e.g. CUST_NUM blank or 7 in MicroBiz INVOICE.DBF)
  unit?: string;
  unitsPerCase?: number; // Number of individual units in a case
  minStock?: number; // Minimum Stock / Reorder Par Level
  floorShelfCapacity?: number; // Maximum units that fit on the sales floor shelf
  backroomCapacity?: number; // Maximum units stored in the backroom
  leadTimeDays?: number;
  safetyStockDays?: number;
  reorderPoint?: number;
  abcClass?: AbcClass;
  lastScannedAt?: string;
  notes?: string;
  isNewItem?: boolean;
  // MicroBiz POS & Import-to-Import Sales, Velocity & On-Order fields
  unitsSoldMtd?: number;
  unitsSoldYtd?: number;
  totalUnitsSoldTracked?: number;
  lastSoldAt?: string;
  avgDailySales?: number;
  onOrderQty?: number;
  lastImportedQty?: number;
  lastImportedAt?: string;
  receivedSinceLastImport?: number;
  lastImportSalesDelta?: {
    previousQty: number;
    receivedQty: number;
    newQty: number;
    unitsSold: number;
    syncedAt: string;
    sourceLabel?: string;
  };
  // Beer Case-to-Pack (6-Pack / 8-Pack) Repack Tracking fields
  repackSourceSku?: string; // On a 6-pack/8-pack SKU: linked 24pk or 36pk source case SKU
  repackTargetSku?: string; // On a 24pk/36pk case SKU: default linked 6-pack or 8-pack SKU
  repackTarget6PkSku?: string; // Linked 6-pack SKU for this case
  repackTarget8PkSku?: string; // Linked 8-pack SKU for this case
  cansPerSourceUnit?: number; // e.g. 24 for 24-pack case, 36 for 36-pack case
  cansPerTargetPack?: number; // 6 for 6-pack, 8 for 8-pack
  looseCansBuffer?: number; // Leftover loose cans buffered toward the next pack (e.g. 4 cans from 36pk -> 8pk)
}

export interface ProductCostChangeRecord {
  id: string;
  itemId: string;
  sku: string;
  vendorSku?: string;
  productName: string;
  size?: string;
  category?: string;
  vendor?: string;
  previousCost: number;
  newCost: number;
  costDiff: number;
  pctChange: number;
  direction: 'up' | 'down';
  dayPrice?: number;
  sellingPrice?: number;
  source: string;
  changedAt: string;
}


export type MicroBizSaleSource =
  | 'trans_dbf'
  | 'invoice_dbf'
  | 'po_hi_negative'
  | 'sales_csv'
  | 'product_delta'
  | 'product_dbf_summary'
  | 'internal_po';

export type MicroBizPriceTier = 'day' | 'night';

export interface MicroBizSaleRecord {
  id: string;
  signature: string; // Deterministic deduplication key
  invoiceNumber?: string;
  poNumber?: string; // Purchase Order Number for Restaurant / Bar PO sales
  destination?: string; // e.g. 'Restaurant' | 'Bar' | custom outlet
  timestamp: string; // ISO string of sale or stock-drop detection
  sku: string;
  vendorSku?: string;
  vendor?: string;
  itemName: string;
  category?: string;
  itemType?: string;
  qtySold: number;
  unitPrice: number;
  unitCost?: number;
  totalRevenue: number;
  grossProfit?: number;
  clerk?: string;
  customerNumber?: string; // Raw CUST_NUM from INVOICE.DBF (e.g. '6' = Day Price, '' or '7' = Night Price)
  priceTier?: MicroBizPriceTier; // 'day' (CUST_NUM = 6) or 'night' (CUST_NUM = blank or 7)
  source: MicroBizSaleSource;
  sourceFileName?: string;
  periodSpanDays?: number; // e.g. 365 for an undated 1-Year Summary upload
  aggregatedLineCount?: number; // Number of same-day SKU receipt lines combined into this record
  previousOnHand?: number;
  receivedBetweenImports?: number;
  newOnHand?: number;
}

export interface InternalTransferLineItem {
  id: string;
  rawCode: string;
  rawDescription: string;
  matchedItemId?: string;
  sku: string;
  vendorSku?: string;
  name: string;
  size?: string;
  category?: string;
  vendor?: string;
  qtySold: number;
  unitPrice: number; // PO Price or Unit Cost billed as sale
  unitCost: number;
  totalAmount: number;
  previousStock?: number;
  newStock?: number;
}

export interface InternalTransferPO {
  id: string;
  poNumber: string;
  destination: string; // 'Restaurant' | 'Bar' | custom
  date: string; // YYYY-MM-DD
  createdAt: string;
  fileName?: string;
  notes?: string;
  deductedFromStock: boolean;
  totalSkus: number;
  totalUnits: number;
  totalAmount: number;
  items: InternalTransferLineItem[];
}

export interface ShelfSalesReplenishmentSummary {
  addedSkus: number;
  updatedSkus: number;
  reopenedSkus: number;
  totalSkusAffected: number;
  totalUnitsAdded: number;
  processedSaleCount: number;
  skippedOutOfStock: number;
  skippedUnmatched: number;
  skippedAlreadyProcessed: number;
  skippedOutsideWindow: number;
}

export interface MicroBizSalesSyncResult {
  addedCount: number;
  duplicateCount: number;
  totalSalesCount: number;
  totalUnitsAdded: number;
  totalRevenueAdded: number;
  fileName: string;
  syncedAt: string;
  parsedRowCount?: number;
  dateRangeStart?: string;
  dateRangeEnd?: string;
  shelfReplenishment?: ShelfSalesReplenishmentSummary;
}

export interface ImportSalesDeltaItem {
  item: InventoryItem;
  sku: string;
  name: string;
  category?: string;
  vendor?: string;
  vendorSku?: string;
  previousQty: number;
  receivedQty: number;
  availableQty: number;
  newQty: number;
  unitsSold: number;
  unitPrice: number;
  unitCost: number;
  revenue: number;
  profit: number;
}

export interface ImportSalesComparisonSummary {
  id: string;
  syncedAt: string;
  sourceLabel: string;
  totalSkusCompared: number;
  skusWithSalesCount: number;
  totalUnitsSold: number;
  totalRevenue: number;
  totalProfit: number;
  items: ImportSalesDeltaItem[];
}


export interface ScanLogEntry {
  id: string;
  timestamp: string;
  itemId: string;
  sku: string;
  itemName: string;
  qtyChanged: number;
  previousQty: number;
  newQty: number;
  location?: string;
  actionType: 'scan_increment' | 'numpad_set' | 'numpad_add' | 'manual_edit' | 'reset' | 'quantity_upload' | 'receive' | 'finalize_counts';
}

export type FinalizeCountsMode = 'counted_only' | 'all_zero';

export interface ReceivingLineItem {
  id: string;
  sku: string;
  caseBarcode?: string;
  alternateBarcodes?: string[];
  vendor?: string;
  vendorSku?: string;
  name: string;
  size?: string;
  category?: string;
  location?: string;
  expectedInvoiceQty: number; // 0 for ad-hoc receipts
  receivedQty: number;
  cost?: number;
  unit?: string;
  unitsPerCase?: number;
  isDone?: boolean;
}

export type ReceivingInvoiceSource =
  | 'manual'
  | 'csv'
  | 'microbiz_po_dbf'
  | 'po_hi_dbf'
  | 'microbiz_product_on_order'
  | 'dropbox_po';

export interface ReceivingInvoice {
  id: string;
  invoiceNumber: string;
  vendorName: string;
  date: string;
  createdAt: string;
  completedAt?: string;
  status: 'pending' | 'completed';
  isAdHoc?: boolean;
  source?: ReceivingInvoiceSource;
  notes?: string;
  items: ReceivingLineItem[];
}

export interface InventorySession {
  id: string;
  name: string;
  counterName?: string;
  createdAt: string;
  updatedAt: string;
  status: 'active' | 'completed';
  isPosted?: boolean;
  postedAt?: string;
  postedMode?: FinalizeCountsMode;
  postedItems?: InventoryItem[];
  notes?: string;
  items: InventoryItem[];
  history: ScanLogEntry[];
}

export type FilterStatus =
  | 'all'
  | 'counted'
  | 'uncounted'
  | 'discrepancy'
  | 'over'
  | 'under'
  | 'under_min'
  | 'no_location'
  | 'new_items';

export type SortField =
  | 'sku'
  | 'vendor'
  | 'vendorSku'
  | 'name'
  | 'abcClass'
  | 'expected'
  | 'minStock'
  | 'sellingPrice'
  | 'counted'
  | 'variance'
  | 'location'
  | 'lastScanned';

export type SortOrder = 'asc' | 'desc';

