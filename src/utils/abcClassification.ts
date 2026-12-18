import { AbcClass, InventoryItem, MicroBizSaleRecord } from '../types/inventory';
import { getMicroBizSalesSync, buildPosBarcodeMatcher } from '../services/localProductDb';

export type AbcFilterTier = 'ALL' | AbcClass;

export interface AbcItemAnalysis {
  itemId: string;
  sku: string;
  abcClass: AbcClass;
  rank: number;
  salesRevenue: number;
  unitsSold: number;
  onHandValue: number;
  metricValue: number;
  metricSource: 'sales_revenue' | 'on_hand_value';
  valueSharePct: number;
  cumulativeSharePct: number;
}

export interface AbcTierSummary {
  abcClass: AbcClass;
  label: string;
  targetValuePctLabel: string;
  skuCount: number;
  skuSharePct: number;
  metricValue: number;
  totalMetricValue: number;
  totalSalesRevenue: number;
  totalOnHandValue: number;
  valueSharePct: number;
}

export interface AbcCatalogSummary {
  totalSkus: number;
  totalMetricValue: number;
  totalSalesRevenue: number;
  totalOnHandValue: number;
  hasSalesData: boolean;
  primaryMetricMode: 'sales_revenue' | 'on_hand_value' | 'hybrid';
  tiers: Record<AbcClass, AbcTierSummary>;
}

/**
 * Computes Pareto ABC Classification (80% A, 15% B, 5% C) across a catalog of items.
 * - Uses recorded sales revenue (POS Sales CSV, Restaurant & Bar POs, stock-drop deltas, or item tracked sales)
 *   as the primary metric, with an automatic fallback to On-Hand Inventory Value (`Expected/Counted Qty * Unit Cost or Price`)
 *   so every catalog item is accurately classified even before sales history is uploaded.
 * - Returns a Map keyed by both `item.id` and normalized `item.sku.trim().toLowerCase()`.
 */
export function computeAbcClassificationMap(
  items: InventoryItem[],
  salesRecordsInput?: MicroBizSaleRecord[]
): Map<string, AbcItemAnalysis> {
  const resultMap = new Map<string, AbcItemAnalysis>();
  if (!items || items.length === 0) return resultMap;

  const salesRecords = salesRecordsInput ?? getMicroBizSalesSync();
  const matcher = buildPosBarcodeMatcher(items);

  // Aggregate sales revenue & units by item ID
  const salesByItemId = new Map<string, { revenue: number; units: number }>();

  for (const rec of salesRecords) {
    if (!rec || rec.qtySold <= 0) continue;
    const rawSku = (rec.sku || '').trim();
    const rawVendorSku = (rec.vendorSku || '').trim();
    const rawName = rec.itemName || (rec as any).name || '';
    const matched =
      matcher(rawSku, rawName).item || (rawVendorSku ? matcher(rawVendorSku, rawName).item : undefined);
    if (!matched) continue;

    const unitPrice =
      rec.unitPrice !== undefined && !Number.isNaN(rec.unitPrice) && rec.unitPrice > 0
        ? rec.unitPrice
        : matched.sellingPrice || matched.cost || 0;
    const rev =
      rec.totalRevenue !== undefined && !Number.isNaN(rec.totalRevenue) && rec.totalRevenue > 0
        ? rec.totalRevenue
        : rec.qtySold * unitPrice;

    const prev = salesByItemId.get(matched.id) || { revenue: 0, units: 0 };
    prev.revenue += Math.max(0, rev);
    prev.units += Math.max(0, rec.qtySold);
    salesByItemId.set(matched.id, prev);
  }

  // Build raw candidate list with salesRevenue and onHandValue
  const rawEntries = items.map((item) => {
    const recStats = salesByItemId.get(item.id);
    const fallbackTrackedUnits =
      item.totalUnitsSoldTracked || item.unitsSoldYtd || item.unitsSoldMtd || 0;
    const unitValuation =
      (item.sellingPrice !== undefined && item.sellingPrice > 0
        ? item.sellingPrice
        : item.cost) || 0;
    const unitCostOrPrice =
      (item.cost !== undefined && item.cost > 0 ? item.cost : item.sellingPrice) || 0;

    const unitsSold = recStats ? recStats.units : fallbackTrackedUnits;
    const salesRevenue =
      recStats && recStats.revenue > 0
        ? recStats.revenue
        : fallbackTrackedUnits > 0
        ? fallbackTrackedUnits * (unitValuation > 0 ? unitValuation : 1)
        : 0;

    const hasCounted =
      item.countedQty > 0 || (item.countedQty === 0 && Boolean(item.lastScannedAt));
    const effectiveStock = Math.max(0, hasCounted ? item.countedQty : item.expectedQty);
    const onHandValue =
      effectiveStock * (unitCostOrPrice > 0 ? unitCostOrPrice : 1);

    return {
      item,
      salesRevenue,
      unitsSold,
      onHandValue,
    };
  });

  const totalCatalogSalesRev = rawEntries.reduce((acc, e) => acc + e.salesRevenue, 0);
  const itemsWithSalesCount = rawEntries.filter((e) => e.salesRevenue > 0).length;

  // Determine metric value for each item:
  // If the catalog has recorded sales, sales revenue is primary and on-hand value is fallback for unsold items
  // (scaled so items with actual sales revenue rank ahead or proportionally with on-hand stock value).
  const scoredEntries = rawEntries.map((entry) => {
    if (totalCatalogSalesRev > 0) {
      if (entry.salesRevenue > 0) {
        return {
          ...entry,
          metricValue: entry.salesRevenue,
          metricSource: 'sales_revenue' as const,
        };
      }
      // Fallback to on-hand value when a specific item has 0 sales yet
      // If less than 20% of catalog has sales, use pure hybrid value; otherwise weight fallback modestly so active sellers stay prioritized
      const fallbackWeight = itemsWithSalesCount < Math.max(3, items.length * 0.2) ? 1 : 0.25;
      return {
        ...entry,
        metricValue: entry.onHandValue * fallbackWeight,
        metricSource: 'on_hand_value' as const,
      };
    }

    return {
      ...entry,
      metricValue: entry.onHandValue,
      metricSource: 'on_hand_value' as const,
    };
  });

  // Sort descending by metricValue (tie-breaker: salesRevenue, then onHandValue, then expectedQty, then name)
  scoredEntries.sort((a, b) => {
    if (b.metricValue !== a.metricValue) return b.metricValue - a.metricValue;
    if (b.salesRevenue !== a.salesRevenue) return b.salesRevenue - a.salesRevenue;
    if (b.onHandValue !== a.onHandValue) return b.onHandValue - a.onHandValue;
    if (b.item.expectedQty !== a.item.expectedQty) {
      return b.item.expectedQty - a.item.expectedQty;
    }
    return a.item.name.localeCompare(b.item.name);
  });

  const totalMetricValue = scoredEntries.reduce((acc, e) => acc + e.metricValue, 0);
  let runningCumulative = 0;

  scoredEntries.forEach((entry, index) => {
    const rank = index + 1;
    const valueSharePct =
      totalMetricValue > 0 ? (entry.metricValue / totalMetricValue) * 100 : 0;
    const prevCumulativePct =
      totalMetricValue > 0 ? (runningCumulative / totalMetricValue) * 100 : 100;
    runningCumulative += entry.metricValue;
    const cumulativeSharePct =
      totalMetricValue > 0 ? (runningCumulative / totalMetricValue) * 100 : 100;

    let abcClass: AbcClass = 'C';
    if (entry.metricValue <= 0 || totalMetricValue <= 0) {
      abcClass = 'C';
    } else if (rank === 1 || prevCumulativePct < 80) {
      abcClass = 'A';
    } else if (prevCumulativePct < 95) {
      abcClass = 'B';
    } else {
      abcClass = 'C';
    }

    const analysis: AbcItemAnalysis = {
      itemId: entry.item.id,
      sku: entry.item.sku,
      abcClass,
      rank,
      salesRevenue: entry.salesRevenue,
      unitsSold: entry.unitsSold,
      onHandValue: entry.onHandValue,
      metricValue: entry.metricValue,
      metricSource: entry.metricSource,
      valueSharePct,
      cumulativeSharePct,
    };

    resultMap.set(entry.item.id, analysis);
    const normSku = (entry.item.sku || '').trim().toLowerCase();
    if (normSku && !resultMap.has(normSku)) {
      resultMap.set(normSku, analysis);
    }
  });

  return resultMap;
}

export function getItemAbcAnalysis(
  item: InventoryItem | { id?: string; sku: string },
  abcMap: Map<string, AbcItemAnalysis>
): AbcItemAnalysis {
  if ('id' in item && item.id && abcMap.has(item.id)) {
    return abcMap.get(item.id)!;
  }
  const normSku = (item.sku || '').trim().toLowerCase();
  if (normSku && abcMap.has(normSku)) {
    return abcMap.get(normSku)!;
  }
  return {
    itemId: ('id' in item && item.id) ? item.id : normSku,
    sku: item.sku || '',
    abcClass: 'C',
    rank: 0,
    salesRevenue: 0,
    unitsSold: 0,
    onHandValue: 0,
    metricValue: 0,
    metricSource: 'on_hand_value',
    valueSharePct: 0,
    cumulativeSharePct: 100,
  };
}

export function getItemAbcClass(
  item: InventoryItem | { id?: string; sku: string },
  abcMap: Map<string, AbcItemAnalysis>
): AbcClass {
  return getItemAbcAnalysis(item, abcMap).abcClass;
}

export function computeAbcSummaryStats(
  items: InventoryItem[],
  abcMap: Map<string, AbcItemAnalysis>
): AbcCatalogSummary {
  const tiers: Record<AbcClass, AbcTierSummary> = {
    A: {
      abcClass: 'A',
      label: 'Class A (Top 80% Value)',
      targetValuePctLabel: '80% Value',
      skuCount: 0,
      skuSharePct: 0,
      metricValue: 0,
      totalMetricValue: 0,
      totalSalesRevenue: 0,
      totalOnHandValue: 0,
      valueSharePct: 0,
    },
    B: {
      abcClass: 'B',
      label: 'Class B (Next 15% Value)',
      targetValuePctLabel: '15% Value',
      skuCount: 0,
      skuSharePct: 0,
      metricValue: 0,
      totalMetricValue: 0,
      totalSalesRevenue: 0,
      totalOnHandValue: 0,
      valueSharePct: 0,
    },
    C: {
      abcClass: 'C',
      label: 'Class C (Bottom 5% Value)',
      targetValuePctLabel: '5% Value',
      skuCount: 0,
      skuSharePct: 0,
      metricValue: 0,
      totalMetricValue: 0,
      totalSalesRevenue: 0,
      totalOnHandValue: 0,
      valueSharePct: 0,
    },
  };

  let totalMetricValue = 0;
  let totalSalesRevenue = 0;
  let totalOnHandValue = 0;
  let salesRevenueCount = 0;
  let onHandCount = 0;

  for (const item of items) {
    const analysis = getItemAbcAnalysis(item, abcMap);
    const tierKey: AbcClass = analysis?.abcClass ?? 'C';
    const metricVal = analysis?.metricValue ?? 0;
    const salesRev = analysis?.salesRevenue ?? 0;
    const onHandVal =
      analysis?.onHandValue ??
      Math.max(0, item.expectedQty) * (item.cost || item.sellingPrice || 0);

    if (analysis?.metricSource === 'sales_revenue') salesRevenueCount++;
    else onHandCount++;

    tiers[tierKey].skuCount += 1;
    tiers[tierKey].metricValue += metricVal;
    tiers[tierKey].totalMetricValue += metricVal;
    tiers[tierKey].totalSalesRevenue += salesRev;
    tiers[tierKey].totalOnHandValue += onHandVal;

    totalMetricValue += metricVal;
    totalSalesRevenue += salesRev;
    totalOnHandValue += onHandVal;
  }

  const totalSkus = items.length;
  (['A', 'B', 'C'] as const).forEach((cls) => {
    tiers[cls].skuSharePct = totalSkus > 0 ? (tiers[cls].skuCount / totalSkus) * 100 : 0;
    tiers[cls].valueSharePct =
      totalMetricValue > 0 ? (tiers[cls].totalMetricValue / totalMetricValue) * 100 : 0;
  });

  const primaryMetricMode: AbcCatalogSummary['primaryMetricMode'] =
    salesRevenueCount > 0 && onHandCount > 0
      ? 'hybrid'
      : salesRevenueCount > 0
      ? 'sales_revenue'
      : 'on_hand_value';

  return {
    totalSkus,
    totalMetricValue,
    totalSalesRevenue,
    totalOnHandValue,
    hasSalesData: totalSalesRevenue > 0,
    primaryMetricMode,
    tiers,
  };
}

export function getAbcBadgeClasses(abcClass: AbcClass): string {
  switch (abcClass) {
    case 'A':
      return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
    case 'B':
      return 'bg-amber-500/20 text-amber-300 border-amber-500/40';
    case 'C':
    default:
      return 'bg-slate-800 text-slate-300 border-slate-700';
  }
}

export function getAbcRankWeight(abcClass: AbcClass): number {
  if (abcClass === 'A') return 3;
  if (abcClass === 'B') return 2;
  return 1;
}
