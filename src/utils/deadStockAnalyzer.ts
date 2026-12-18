import { jsPDF } from 'jspdf';
import { InventoryItem, MicroBizSaleRecord } from '../types/inventory';
import {
  getReceivingInvoicesSync,
  buildPosBarcodeMatcher,
} from '../services/localProductDb';
import { downloadCsvFile } from './csvParser';
import {
  getEffectiveCompanyName,
  getEffectiveBrandPrefix,
  getCompanyAddress,
  getCounterName,
} from './branding';
import { loadManagedVendors, resolveVendorDisplayName } from './categories';
import { getSaleRecordEffectiveTimeBounds } from './dbfParser';

export type DeadStockDisposition = 'none' | 'clearance' | 'discontinue';
export type DeadStockFilterMode =
  | 'low_stock'
  | 'all_stocked'
  | 'below_min'
  | 'flagged_only';

export interface DeadStockItemRow {
  item: InventoryItem;
  sku: string;
  vendorSku?: string;
  name: string;
  category: string;
  vendor: string;
  location?: string;
  currentStock: number;
  minStock: number;
  isLowStock: boolean;
  isBelowMinStock: boolean;
  unitCost: number;
  sellingPrice: number;
  tiedUpCost: number;
  tiedUpRetail: number;
  lastSoldAt?: string;
  lastReplenishedAt?: string;
  lastActivityAt?: string;
  daysSinceLastActivity: number | null;
  disposition: DeadStockDisposition;
}

const DEAD_STOCK_FLAGS_STORAGE_KEY = 'scancount_dead_stock_flags_v1';
const SHELF_REPLENISHMENT_STORAGE_KEY = 'scancount_shelf_replenishment_v1';
const ORDER_SCAN_STORAGE_KEY = 'scancount_order_scan_list_v1';

export function loadDeadStockFlags(): Record<string, DeadStockDisposition> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(DEAD_STOCK_FLAGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveDeadStockFlags(flags: Record<string, DeadStockDisposition>): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(DEAD_STOCK_FLAGS_STORAGE_KEY, JSON.stringify(flags));
  } catch {
    // Ignore storage quota errors
  }
}

function normalizeKey(sku: string): string {
  return (sku || '').trim().toLowerCase();
}

function parseValidTimestampMs(isoOrDate?: string): number | null {
  if (!isoOrDate) return null;
  const ms = Date.parse(isoOrDate);
  return Number.isNaN(ms) ? null : ms;
}

export function analyzeDeadAndSlowStock(
  catalogItems: InventoryItem[],
  salesRecords: MicroBizSaleRecord[],
  lookbackDays: number = 30,
  flagsMap: Record<string, DeadStockDisposition> = {}
): DeadStockItemRow[] {
  const nowMs = Date.now();
  const cutoffMs = nowMs - lookbackDays * 86_400_000;
  const managedVendors = loadManagedVendors();
  const rawMatcher = buildPosBarcodeMatcher(catalogItems);
  const matcherCache = new Map<string, InventoryItem | undefined>();
  const matchCached = (
    rawSku: string,
    rawName: string,
    rawVendorSku: string = ''
  ): InventoryItem | undefined => {
    const cacheKey = `${rawSku}\0${rawVendorSku}\0${rawName}`;
    if (matcherCache.has(cacheKey)) return matcherCache.get(cacheKey);
    let matched = rawMatcher(rawSku, rawName).item;
    if (!matched && rawVendorSku) {
      matched = rawMatcher(rawVendorSku, rawName).item;
    }
    matcherCache.set(cacheKey, matched);
    return matched;
  };

  // 1. Track latest sale timestamp and units sold within lookback window per SKU
  const recentSalesSkus = new Set<string>();
  const latestSaleMsBySku = new Map<string, number>();

  for (const rec of salesRecords) {
    if ((rec.qtySold || 0) <= 0) continue;
    const rawSku = (rec.sku || '').trim();
    const rawVendorSku = (rec.vendorSku || '').trim();
    const rawName = rec.itemName || (rec as any).name || '';
    const matched = matchCached(rawSku, rawName, rawVendorSku);
    const key = normalizeKey(matched ? matched.sku : rawSku);
    if (!key) continue;

    const bounds = getSaleRecordEffectiveTimeBounds(rec.timestamp);
    if (bounds.valid) {
      const saleMs = bounds.soldMs;
      const prev = latestSaleMsBySku.get(key);
      if (prev === undefined || saleMs > prev) {
        latestSaleMsBySku.set(key, saleMs);
      }
      if (bounds.endOfDayMs >= cutoffMs) {
        recentSalesSkus.add(key);
      }
    }
  }

  // 2. Track replenishment activity within lookback window (Receiving Invoices/POs, Shelf Pulls, Order Scan List)
  const recentReplenishedSkus = new Set<string>();
  const latestReplenishedMsBySku = new Map<string, number>();

  const recordReplenishmentTimestamp = (rawSku: string, rawName: string, dateStr?: string) => {
    const matched = matchCached(rawSku, rawName);
    const key = normalizeKey(matched ? matched.sku : rawSku);
    if (!key) return;
    const ms = parseValidTimestampMs(dateStr);
    if (ms !== null) {
      const prev = latestReplenishedMsBySku.get(key);
      if (prev === undefined || ms > prev) {
        latestReplenishedMsBySku.set(key, ms);
      }
      if (ms >= cutoffMs) {
        recentReplenishedSkus.add(key);
      }
    }
  };

  // 2a. Receiving Invoices & POs
  const invoices = getReceivingInvoicesSync();
  for (const inv of invoices) {
    const invDateStr = inv.completedAt || inv.createdAt || inv.date;
    for (const line of inv.items || []) {
      if ((line.receivedQty || 0) > 0 || inv.status === 'completed') {
        recordReplenishmentTimestamp(line.sku, line.name, invDateStr);
      }
    }
  }

  // 2b. Shelf Replenishment Pull List activity
  if (typeof window !== 'undefined') {
    try {
      const rawShelf = localStorage.getItem(SHELF_REPLENISHMENT_STORAGE_KEY);
      if (rawShelf) {
        const parsedShelf = JSON.parse(rawShelf);
        if (Array.isArray(parsedShelf)) {
          for (const entry of parsedShelf) {
            if (entry && entry.sku) {
              recordReplenishmentTimestamp(entry.sku, entry.name || '', entry.updatedAt);
            }
          }
        }
      }
    } catch {
      // Ignore parse errors
    }

    // 2c. Order Scan List activity
    try {
      const rawOrder = localStorage.getItem(ORDER_SCAN_STORAGE_KEY);
      if (rawOrder) {
        const parsedOrder = JSON.parse(rawOrder);
        if (Array.isArray(parsedOrder)) {
          for (const entry of parsedOrder) {
            if (entry && entry.sku) {
              recordReplenishmentTimestamp(entry.sku, entry.name || '', entry.updatedAt);
            }
          }
        }
      }
    } catch {
      // Ignore parse errors
    }
  }

  const rows: DeadStockItemRow[] = [];

  for (const item of catalogItems) {
    const key = normalizeKey(item.sku);
    if (!key) continue;

    // Check item-level lastSoldAt and MTD sales
    const itemLastSoldBounds = item.lastSoldAt
      ? getSaleRecordEffectiveTimeBounds(item.lastSoldAt)
      : null;
    const itemLastSoldMs =
      itemLastSoldBounds && itemLastSoldBounds.valid ? itemLastSoldBounds.soldMs : null;
    const itemLastSoldEndOfDayMs =
      itemLastSoldBounds && itemLastSoldBounds.valid ? itemLastSoldBounds.endOfDayMs : null;
    const prevSaleMs = latestSaleMsBySku.get(key);
    const effectiveLastSaleMs =
      itemLastSoldMs !== null && (prevSaleMs === undefined || itemLastSoldMs > prevSaleMs)
        ? itemLastSoldMs
        : prevSaleMs ?? null;

    const hasRecentSale =
      recentSalesSkus.has(key) ||
      (itemLastSoldEndOfDayMs !== null && itemLastSoldEndOfDayMs >= cutoffMs) ||
      (effectiveLastSaleMs !== null && effectiveLastSaleMs >= cutoffMs) ||
      (lookbackDays <= 30 && (item.unitsSoldMtd || 0) > 0);

    const effectiveLastReplenishMs = latestReplenishedMsBySku.get(key) ?? null;
    const hasRecentReplenishment =
      recentReplenishedSkus.has(key) ||
      (effectiveLastReplenishMs !== null && effectiveLastReplenishMs >= cutoffMs);

    // Must have ZERO sales and ZERO replenishment activity in the lookback window
    if (hasRecentSale || hasRecentReplenishment) {
      continue;
    }

    const currentStock =
      item.countedQty > 0 ? item.countedQty : Math.max(0, item.expectedQty || 0);
    const minStock = Math.max(0, item.minStock || 0);
    const isBelowMinStock = minStock > 0 && currentStock > 0 && currentStock <= minStock;
    // Default low-stock definition: 1+ units on hand AND (at or below Min Stock OR 1 to 3 units on hand)
    const isLowStock =
      currentStock > 0 && (isBelowMinStock || (currentStock >= 1 && currentStock <= 3));

    const unitCost = Math.max(0, item.cost || 0);
    const sellingPrice = Math.max(0, item.sellingPrice || 0);
    const tiedUpCost = currentStock * unitCost;
    const tiedUpRetail = currentStock * sellingPrice;

    const lastActivityMs =
      effectiveLastSaleMs !== null && effectiveLastReplenishMs !== null
        ? Math.max(effectiveLastSaleMs, effectiveLastReplenishMs)
        : effectiveLastSaleMs ?? effectiveLastReplenishMs;

    const daysSinceLastActivity =
      lastActivityMs !== null
        ? Math.max(lookbackDays, Math.floor((nowMs - lastActivityMs) / 86_400_000))
        : null;

    const disposition: DeadStockDisposition = flagsMap[key] || 'none';

    rows.push({
      item,
      sku: item.sku,
      vendorSku: item.vendorSku,
      name: item.name,
      category: (item.category || 'Uncategorized').trim() || 'Uncategorized',
      vendor: resolveVendorDisplayName(item.vendor, managedVendors) || 'Unassigned',
      location: item.location,
      currentStock,
      minStock,
      isLowStock,
      isBelowMinStock,
      unitCost,
      sellingPrice,
      tiedUpCost,
      tiedUpRetail,
      lastSoldAt:
        effectiveLastSaleMs !== null ? new Date(effectiveLastSaleMs).toISOString() : undefined,
      lastReplenishedAt:
        effectiveLastReplenishMs !== null
          ? new Date(effectiveLastReplenishMs).toISOString()
          : undefined,
      lastActivityAt:
        lastActivityMs !== null ? new Date(lastActivityMs).toISOString() : undefined,
      daysSinceLastActivity,
      disposition,
    });
  }

  // Sort by highest tied-up cost first, then by current stock ascending (lowest stock first)
  rows.sort((a, b) => {
    if (b.tiedUpCost !== a.tiedUpCost) return b.tiedUpCost - a.tiedUpCost;
    if (a.currentStock !== b.currentStock) return a.currentStock - b.currentStock;
    return a.name.localeCompare(b.name);
  });

  return rows;
}

export function exportDeadStockCsv(
  rows: DeadStockItemRow[],
  lookbackDays: number,
  filterLabel: string
): string {
  const headers = [
    'SKU / Barcode',
    'Vendor SKU',
    'Product Name',
    'Category',
    'Vendor',
    'Location',
    'On-Hand Stock',
    'Min Stock',
    'Unit Cost ($)',
    'Tied-Up Cost ($)',
    'Retail Price ($)',
    'Tied-Up Retail ($)',
    'Last Sold Date',
    'Last Replenished Date',
    'Inactivity Window',
    'Disposition Action',
  ];

  const csvRows = rows.map((r) => [
    `"${r.sku.replace(/"/g, '""')}"`,
    `"${(r.vendorSku || '').replace(/"/g, '""')}"`,
    `"${r.name.replace(/"/g, '""')}"`,
    `"${r.category.replace(/"/g, '""')}"`,
    `"${r.vendor.replace(/"/g, '""')}"`,
    `"${(r.location || '').replace(/"/g, '""')}"`,
    r.currentStock,
    r.minStock,
    r.unitCost.toFixed(2),
    r.tiedUpCost.toFixed(2),
    r.sellingPrice.toFixed(2),
    r.tiedUpRetail.toFixed(2),
    `"${r.lastSoldAt ? new Date(r.lastSoldAt).toLocaleDateString() : `None in ${lookbackDays}d`}"`,
    `"${r.lastReplenishedAt ? new Date(r.lastReplenishedAt).toLocaleDateString() : `None in ${lookbackDays}d`}"`,
    `"No Activity >= ${lookbackDays} Days (${filterLabel})"`,
    `"${
      r.disposition === 'clearance'
        ? 'CLEARANCE'
        : r.disposition === 'discontinue'
        ? 'DISCONTINUE'
        : 'UNFLAGGED'
    }"`,
  ]);

  const csvContent = [headers.join(','), ...csvRows.map((r) => r.join(','))].join('\r\n');
  const dateStr = new Date().toISOString().slice(0, 10);
  const filename = `${getEffectiveBrandPrefix()}_Dead_Slow_Stock_${lookbackDays}d_${dateStr}.csv`;
  downloadCsvFile(csvContent, filename);
  return filename;
}

export function exportDeadStockPdf(
  rows: DeadStockItemRow[],
  lookbackDays: number,
  filterLabel: string,
  companyName?: string
): string {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter' });
  const brand = getEffectiveCompanyName(companyName);
  const address = getCompanyAddress();
  const counter = getCounterName();

  const totalUnits = rows.reduce((sum, r) => sum + r.currentStock, 0);
  const totalCost = rows.reduce((sum, r) => sum + r.tiedUpCost, 0);
  const totalRetail = rows.reduce((sum, r) => sum + r.tiedUpRetail, 0);
  const flaggedCount = rows.filter((r) => r.disposition !== 'none').length;

  doc.setFontSize(16);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text(`${brand} — Dead & Slow-Moving Stock Report (${lookbackDays}+ Days Inactive)`, 40, 40);

  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(71, 85, 105);
  const metaLines: string[] = [
    `Generated: ${new Date().toLocaleString()} • Filter: ${filterLabel} • Zero Sales & Zero Replenishment in Last ${lookbackDays} Days`,
    `Stagnant SKUs: ${rows.length} • Idle Units: ${totalUnits.toLocaleString()} • Tied-Up Cost: $${totalCost.toFixed(2)} • Retail Value: $${totalRetail.toFixed(2)} • Flagged: ${flaggedCount}`,
  ];
  if (address || counter) {
    metaLines.push(
      [address ? `Location: ${address}` : '', counter ? `Prepared By: ${counter}` : '']
        .filter(Boolean)
        .join(' • ')
    );
  }

  metaLines.forEach((line, idx) => {
    doc.text(line, 40, 56 + idx * 13);
  });

  let y = 68 + metaLines.length * 13;
  const cols = [
    { label: 'SKU / UPC', x: 40, align: 'left' as const },
    { label: 'Product Name', x: 135, align: 'left' as const },
    { label: 'Category', x: 335, align: 'left' as const },
    { label: 'Vendor', x: 425, align: 'left' as const },
    { label: 'On-Hand', x: 540, align: 'right' as const },
    { label: 'Min', x: 575, align: 'right' as const },
    { label: 'Unit Cost', x: 630, align: 'right' as const },
    { label: 'Tied Cost', x: 688, align: 'right' as const },
    { label: 'Action Flag', x: 752, align: 'right' as const },
  ];

  const drawHeader = () => {
    doc.setFillColor(30, 41, 59);
    doc.rect(36, y - 11, 720, 18, 'F');
    doc.setFontSize(8.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(255, 255, 255);
    cols.forEach((c) => {
      doc.text(c.label, c.x, y + 1, { align: c.align });
    });
    y += 16;
  };

  drawHeader();

  rows.forEach((row, idx) => {
    if (y > 555) {
      doc.addPage();
      y = 45;
      drawHeader();
    }
    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(36, y - 10, 720, 15, 'F');
    }
    doc.setFontSize(8);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(30, 41, 59);
    doc.text(row.sku.slice(0, 16), cols[0].x, y);
    doc.text(row.name.slice(0, 36), cols[1].x, y);
    doc.text(row.category.slice(0, 16), cols[2].x, y);
    doc.text(row.vendor.slice(0, 16), cols[3].x, y);
    doc.setFont('helvetica', 'bold');
    doc.text(String(row.currentStock), cols[4].x, y, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.text(row.minStock > 0 ? String(row.minStock) : '—', cols[5].x, y, { align: 'right' });
    doc.text(`$${row.unitCost.toFixed(2)}`, cols[6].x, y, { align: 'right' });
    doc.setFont('helvetica', 'bold');
    doc.text(`$${row.tiedUpCost.toFixed(2)}`, cols[7].x, y, { align: 'right' });

    const flagText =
      row.disposition === 'clearance'
        ? 'CLEARANCE'
        : row.disposition === 'discontinue'
        ? 'DISCONTINUE'
        : '—';
    doc.text(flagText, cols[8].x, y, { align: 'right' });
    y += 15;
  });

  const dateStr = new Date().toISOString().slice(0, 10);
  const filename = `${getEffectiveBrandPrefix()}_Dead_Slow_Stock_${lookbackDays}d_${dateStr}.pdf`;
  doc.save(filename);
  return filename;
}
