import { jsPDF } from 'jspdf';
import { ImportSalesComparisonSummary, ProductCostChangeRecord } from '../types/inventory';
import {
  getEffectiveCompanyName,
  getEffectiveBrandPrefix,
  getCompanyAddress,
  getCounterName,
} from './branding';
import { toTitleCase } from './textUtils';
import { triggerBrowserDownload, saveAndShareOnNativeDevice } from './csvParser';

export interface TopSellerReportRow {
  rank: number;
  sku: string;
  name: string;
  category: string;
  vendor: string;
  unitsSold: number;
  revenue: number;
  profit: number;
  marginPct: number;
  velocityPerDay: number;
  onHandQty: number;
  abcClass?: 'A' | 'B' | 'C';
  lastImportMath?: string;
}

export interface SalesCategoryBreakdownRow {
  category: string;
  skuCount: number;
  unitsSold: number;
  revenue: number;
  profit: number;
  sharePct: number;
}

export interface ExportTopSellersPdfParams {
  periodLabel: string;
  rankByLabel: string;
  categoryFilter: string;
  vendorFilter: string;
  totalSkusSold: number;
  totalUnitsSold: number;
  totalRevenue: number;
  totalProfit: number;
  marginPct: number;
  categoryBreakdown?: SalesCategoryBreakdownRow[];
  rows: TopSellerReportRow[];
}

export function getSalesReportPdfFilename(params: ExportTopSellersPdfParams): string {
  const dateSlug = new Date().toISOString().slice(0, 10);
  const periodSlug = params.periodLabel
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return `${getEffectiveBrandPrefix()}_Sales_Report_${periodSlug || 'All'}_${dateSlug}.pdf`;
}

export function buildSalesReportPdfDoc(params: ExportTopSellersPdfParams): jsPDF {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'pt',
    format: 'letter',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 36;
  const contentWidth = pageWidth - margin * 2;

  const companyName = getEffectiveCompanyName();
  const companyAddress = getCompanyAddress();
  const counterName = getCounterName();
  const generatedStr = new Date().toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

  let y = margin;

  // 1. Header Banner
  doc.setFillColor(15, 23, 42);
  doc.roundedRect(margin, y, contentWidth, 62, 8, 8, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(255, 255, 255);
  doc.text(`${companyName} — Sales & Top Selling Items Report`, margin + 14, y + 24);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(203, 213, 225);
  const subParts = [
    `Period: ${params.periodLabel}`,
    `Ranked By: ${params.rankByLabel}`,
    params.categoryFilter !== 'ALL' ? `Category: ${params.categoryFilter}` : 'All Categories',
    params.vendorFilter !== 'ALL' ? `Vendor: ${params.vendorFilter}` : 'All Vendors',
  ];
  if (companyAddress) subParts.unshift(companyAddress);
  doc.text(subParts.join('  •  '), margin + 14, y + 42);

  doc.setFontSize(8.5);
  doc.setTextColor(251, 191, 36);
  const rightMeta = `Generated: ${generatedStr}${counterName ? `  •  By: ${counterName}` : ''}`;
  doc.text(rightMeta, pageWidth - margin - 14, y + 24, { align: 'right' });

  y += 74;

  // 2. Executive KPI Summary Strip
  const kpis = [
    { label: 'SKUs Sold in Period', value: `${params.totalSkusSold.toLocaleString()}` },
    { label: 'Total Units Sold', value: `${params.totalUnitsSold.toLocaleString()}` },
    {
      label: 'Total Sales Revenue',
      value: `$${params.totalRevenue.toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`,
    },
    {
      label: 'Gross Profit & Margin',
      value: `$${params.totalProfit.toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })} (${params.marginPct.toFixed(1)}%)`,
    },
  ];

  const kpiWidth = (contentWidth - 12 * (kpis.length - 1)) / kpis.length;
  kpis.forEach((kpi, idx) => {
    const kx = margin + idx * (kpiWidth + 12);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(kx, y, kpiWidth, 42, 6, 6, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(kpi.label.toUpperCase(), kx + 10, y + 15);

    doc.setFont('courier', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(15, 23, 42);
    doc.text(kpi.value, kx + 10, y + 32);
  });

  y += 54;

  // 3. Category Breakdown Summary Section
  if (params.categoryBreakdown && params.categoryBreakdown.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text('Sales Breakdown by Category', margin, y + 10);
    y += 16;

    const catCols = [
      { label: 'Category', width: 240, align: 'left' as const },
      { label: 'SKUs Sold', width: 90, align: 'right' as const },
      { label: 'Units Sold', width: 110, align: 'right' as const },
      { label: 'Sales Revenue', width: 130, align: 'right' as const },
      { label: 'Est. Profit', width: 120, align: 'right' as const },
      { label: 'Revenue Share', width: 110, align: 'right' as const },
    ];

    const drawCatHeader = (topY: number) => {
      doc.setFillColor(51, 65, 85);
      doc.rect(margin, topY, contentWidth, 20, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(248, 250, 252);

      let cx = margin + 8;
      catCols.forEach((col) => {
        if (col.align === 'right') {
          doc.text(col.label, cx + col.width - 8, topY + 13, { align: 'right' });
        } else {
          doc.text(col.label, cx, topY + 13);
        }
        cx += col.width;
      });
      return topY + 20;
    };

    y = drawCatHeader(y);

    const catRowHeight = 18;
    params.categoryBreakdown.forEach((catRow, idx) => {
      if (y + catRowHeight > pageHeight - margin - 32) {
        doc.addPage();
        y = margin;
        y = drawCatHeader(y);
      }

      if (idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y, contentWidth, catRowHeight, 'F');
      }

      doc.setDrawColor(226, 232, 240);
      doc.line(margin, y + catRowHeight, margin + contentWidth, y + catRowHeight);

      let cx = margin + 8;
      const textY = y + 12.5;

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(15, 23, 42);
      doc.text((catRow.category || 'Uncategorized').slice(0, 38), cx, textY);
      cx += catCols[0].width;

      doc.setFont('courier', 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text(String(catRow.skuCount), cx + catCols[1].width - 8, textY, { align: 'right' });
      cx += catCols[1].width;

      doc.setFont('courier', 'bold');
      doc.setTextColor(5, 150, 105);
      doc.text(catRow.unitsSold.toLocaleString(), cx + catCols[2].width - 8, textY, {
        align: 'right',
      });
      cx += catCols[2].width;

      doc.setTextColor(15, 23, 42);
      doc.text(
        `$${catRow.revenue.toLocaleString(undefined, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`,
        cx + catCols[3].width - 8,
        textY,
        { align: 'right' }
      );
      cx += catCols[3].width;

      doc.setTextColor(71, 85, 105);
      doc.text(
        `$${catRow.profit.toLocaleString(undefined, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`,
        cx + catCols[4].width - 8,
        textY,
        { align: 'right' }
      );
      cx += catCols[4].width;

      doc.setFont('courier', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text(`${catRow.sharePct.toFixed(1)}%`, cx + catCols[5].width - 8, textY, {
        align: 'right',
      });

      y += catRowHeight;
    });

    y += 16;
  }

  // 4. Ranked Top Selling Items Table
  if (y + 55 > pageHeight - margin - 24) {
    doc.addPage();
    y = margin;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(15, 23, 42);
  doc.text(`Top Selling Items (${params.rows.length} SKUs)`, margin, y + 10);
  y += 16;

  const cols = [
    { label: '#', width: 28, align: 'left' as const },
    { label: 'Barcode / SKU', width: 92, align: 'left' as const },
    { label: 'Product Name', width: 185, align: 'left' as const },
    { label: 'Category / Vendor', width: 115, align: 'left' as const },
    { label: 'Last Import Math', width: 96, align: 'left' as const },
    { label: 'Units Sold', width: 58, align: 'right' as const },
    { label: 'Revenue', width: 66, align: 'right' as const },
    { label: 'Profit', width: 62, align: 'right' as const },
    { label: 'Vel / Day', width: 50, align: 'right' as const },
    { label: 'On-Hand', width: 48, align: 'right' as const },
  ];

  const drawTableHeader = (topY: number) => {
    doc.setFillColor(30, 41, 59);
    doc.rect(margin, topY, contentWidth, 22, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(248, 250, 252);

    let cx = margin + 6;
    cols.forEach((col) => {
      if (col.align === 'right') {
        doc.text(col.label, cx + col.width - 8, topY + 14, { align: 'right' });
      } else {
        doc.text(col.label, cx, topY + 14);
      }
      cx += col.width;
    });

    return topY + 22;
  };

  y = drawTableHeader(y);

  const rowHeight = 20;
  params.rows.forEach((row, index) => {
    if (y + rowHeight > pageHeight - margin - 24) {
      doc.addPage();
      y = margin;
      y = drawTableHeader(y);
    }

    if (index % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, contentWidth, rowHeight, 'F');
    }

    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y + rowHeight, margin + contentWidth, y + rowHeight);

    let cx = margin + 6;
    const textY = y + 13;

    // 1. Rank + ABC Class
    doc.setFont('courier', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(`#${row.rank}`, cx, textY);
    cx += cols[0].width;

    // 2. SKU + ABC Tier
    doc.setFont('courier', 'bold');
    doc.setTextColor(15, 23, 42);
    const skuWithAbc = row.abcClass
      ? `[${row.abcClass}] ${String(row.sku).slice(0, 12)}`
      : String(row.sku).slice(0, 16);
    doc.text(skuWithAbc, cx, textY);
    cx += cols[1].width;

    // 3. Name
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    const cleanTitle = toTitleCase(row.name || '').slice(0, 36);
    doc.text(cleanTitle, cx, textY);
    cx += cols[2].width;

    // 4. Category / Vendor
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    const catVendor = [row.category, row.vendor].filter(Boolean).join(' • ').slice(0, 24);
    doc.text(catVendor || '—', cx, textY);
    cx += cols[3].width;

    // 5. Last Import Math
    doc.setFont('courier', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text((row.lastImportMath || '—').slice(0, 20), cx, textY);
    cx += cols[4].width;

    // 6. Units Sold
    doc.setFont('courier', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(5, 150, 105);
    doc.text(String(row.unitsSold), cx + cols[5].width - 8, textY, { align: 'right' });
    cx += cols[5].width;

    // 7. Revenue
    doc.setTextColor(15, 23, 42);
    doc.text(`$${row.revenue.toFixed(2)}`, cx + cols[6].width - 8, textY, { align: 'right' });
    cx += cols[6].width;

    // 8. Profit
    doc.setTextColor(71, 85, 105);
    doc.text(`$${row.profit.toFixed(2)}`, cx + cols[7].width - 8, textY, { align: 'right' });
    cx += cols[7].width;

    // 9. Velocity / Day
    doc.text(`${row.velocityPerDay.toFixed(2)}/d`, cx + cols[8].width - 8, textY, {
      align: 'right',
    });
    cx += cols[8].width;

    // 10. On-Hand
    doc.setTextColor(15, 23, 42);
    doc.text(String(row.onHandQty), cx + cols[9].width - 8, textY, { align: 'right' });

    y += rowHeight;
  });

  // Page numbering footer
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `${companyName} Sales Report  •  Period: ${params.periodLabel}  •  Page ${p} of ${totalPages}`,
      margin,
      pageHeight - 16
    );
  }

  return doc;
}

export function exportTopSellingItemsPdf(params: ExportTopSellersPdfParams): string {
  const doc = buildSalesReportPdfDoc(params);
  const filename = getSalesReportPdfFilename(params);
  doc.setProperties({ title: filename.replace(/\.pdf$/i, '') });
  const rawBlob = doc.output('blob');
  const pdfBlob = new Blob([rawBlob], { type: 'application/pdf' });
  triggerBrowserDownload(pdfBlob, filename);
  return filename;
}

export async function shareTopSellingItemsPdf(params: ExportTopSellersPdfParams): Promise<boolean> {
  const doc = buildSalesReportPdfDoc(params);
  const filename = getSalesReportPdfFilename(params);
  doc.setProperties({ title: filename.replace(/\.pdf$/i, '') });
  const rawBlob = doc.output('blob');
  const pdfBlob = new Blob([rawBlob], { type: 'application/pdf' });
  const shared = await saveAndShareOnNativeDevice(
    pdfBlob,
    filename,
    filename
  );
  if (!shared) {
    triggerBrowserDownload(pdfBlob, filename);
  }
  return shared;
}

export function exportImportSalesSummaryPdf(summary: ImportSalesComparisonSummary): string {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'pt',
    format: 'letter',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 36;
  const contentWidth = pageWidth - margin * 2;
  const companyName = getEffectiveCompanyName();

  let y = margin;

  // Header
  doc.setFillColor(15, 23, 42);
  doc.roundedRect(margin, y, contentWidth, 58, 8, 8, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(255, 255, 255);
  doc.text(`${companyName} — Import Sales Comparison Report`, margin + 14, y + 22);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(203, 213, 225);
  doc.text(
    `Source: ${summary.sourceLabel}  •  Synced: ${new Date(summary.syncedAt).toLocaleString()}  •  Formula: Prev Import + Received − New Import = Sold`,
    margin + 14,
    y + 40
  );

  y += 70;

  // KPI strip
  const kpis = [
    { label: 'SKUs Compared', value: `${summary.totalSkusCompared}` },
    { label: 'SKUs with Sales', value: `${summary.skusWithSalesCount}` },
    { label: 'Total Units Sold', value: `${summary.totalUnitsSold}` },
    {
      label: 'Estimated Revenue',
      value: `$${summary.totalRevenue.toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`,
    },
  ];
  const kpiWidth = (contentWidth - 36) / 4;
  kpis.forEach((kpi, idx) => {
    const kx = margin + idx * (kpiWidth + 12);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(kx, y, kpiWidth, 40, 6, 6, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(kpi.label.toUpperCase(), kx + 10, y + 14);

    doc.setFont('courier', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(15, 23, 42);
    doc.text(kpi.value, kx + 10, y + 30);
  });

  y += 52;

  const cols = [
    { label: 'Barcode / SKU', width: 100, align: 'left' as const },
    { label: 'Product Name', width: 220, align: 'left' as const },
    { label: 'Category', width: 110, align: 'left' as const },
    { label: 'Prev Import', width: 65, align: 'right' as const },
    { label: '+ Received', width: 65, align: 'right' as const },
    { label: 'New Import', width: 65, align: 'right' as const },
    { label: '= Sold', width: 55, align: 'right' as const },
    { label: 'Revenue', width: 60, align: 'right' as const },
    { label: 'Profit', width: 60, align: 'right' as const },
  ];

  const drawHeader = (topY: number) => {
    doc.setFillColor(30, 41, 59);
    doc.rect(margin, topY, contentWidth, 22, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(248, 250, 252);
    let cx = margin + 6;
    cols.forEach((col) => {
      if (col.align === 'right') {
        doc.text(col.label, cx + col.width - 8, topY + 14, { align: 'right' });
      } else {
        doc.text(col.label, cx, topY + 14);
      }
      cx += col.width;
    });
    return topY + 22;
  };

  y = drawHeader(y);

  const rowHeight = 19;
  summary.items.forEach((row, index) => {
    if (y + rowHeight > pageHeight - margin - 20) {
      doc.addPage();
      y = margin;
      y = drawHeader(y);
    }

    if (index % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, contentWidth, rowHeight, 'F');
    }

    let cx = margin + 6;
    const textY = y + 13;

    doc.setFont('courier', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text(String(row.sku).slice(0, 16), cx, textY);
    cx += cols[0].width;

    doc.setFont('helvetica', 'bold');
    doc.text(toTitleCase(row.name || '').slice(0, 42), cx, textY);
    cx += cols[1].width;

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text((row.category || 'Uncategorized').slice(0, 20), cx, textY);
    cx += cols[2].width;

    doc.setFont('courier', 'normal');
    doc.setTextColor(15, 23, 42);
    doc.text(String(row.previousQty), cx + cols[3].width - 8, textY, { align: 'right' });
    cx += cols[3].width;

    doc.setTextColor(2, 132, 199);
    doc.text(`+${row.receivedQty}`, cx + cols[4].width - 8, textY, { align: 'right' });
    cx += cols[4].width;

    doc.setTextColor(15, 23, 42);
    doc.text(String(row.newQty), cx + cols[5].width - 8, textY, { align: 'right' });
    cx += cols[5].width;

    doc.setFont('courier', 'bold');
    doc.setTextColor(
      row.unitsSold > 0 ? 5 : 100,
      row.unitsSold > 0 ? 150 : 116,
      row.unitsSold > 0 ? 105 : 139
    );
    doc.text(String(row.unitsSold), cx + cols[6].width - 8, textY, { align: 'right' });
    cx += cols[6].width;

    doc.setTextColor(15, 23, 42);
    doc.text(`$${row.revenue.toFixed(2)}`, cx + cols[7].width - 8, textY, { align: 'right' });
    cx += cols[7].width;

    doc.setTextColor(71, 85, 105);
    doc.text(`$${row.profit.toFixed(2)}`, cx + cols[8].width - 8, textY, { align: 'right' });

    y += rowHeight;
  });

  const dateSlug = new Date().toISOString().slice(0, 10);
  const filename = `${getEffectiveBrandPrefix()}_Import_Sales_Comparison_${dateSlug}.pdf`;
  const rawBlob = doc.output('blob');
  const pdfBlob = new Blob([rawBlob], { type: 'application/pdf' });
  triggerBrowserDownload(pdfBlob, filename);
  return filename;
}

export interface DayNightReportRow {
  rank: number;
  sku: string;
  vendorSku?: string;
  name: string;
  category: string;
  vendor: string;
  dayPrice?: number;
  nightPrice?: number;
  dayUnits: number;
  dayRevenue: number;
  dayProfit: number;
  nightUnits: number;
  nightRevenue: number;
  nightProfit: number;
  totalUnits: number;
  totalRevenue: number;
  totalProfit: number;
  daySharePct: number;
  nightSharePct: number;
}

export interface ExportDayNightSalesPdfParams {
  periodLabel: string;
  categoryFilter: string;
  vendorFilter: string;
  tierFilterLabel: string;
  sortByLabel: string;
  dayUnits: number;
  dayRevenue: number;
  dayProfit: number;
  dayMarginPct: number;
  daySharePct: number;
  nightUnits: number;
  nightRevenue: number;
  nightProfit: number;
  nightMarginPct: number;
  nightSharePct: number;
  totalUnits: number;
  totalRevenue: number;
  totalProfit: number;
  rows: DayNightReportRow[];
}

export function getDayNightSalesPdfFilename(params: ExportDayNightSalesPdfParams): string {
  const dateSlug = new Date().toISOString().slice(0, 10);
  const periodSlug = params.periodLabel
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28);
  return `${getEffectiveBrandPrefix()}_Day_Night_Sales_${periodSlug || 'All'}_${dateSlug}.pdf`;
}

export function buildDayNightSalesPdfDoc(params: ExportDayNightSalesPdfParams): jsPDF {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'pt',
    format: 'letter',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 36;
  const contentWidth = pageWidth - margin * 2;

  const companyName = getEffectiveCompanyName();
  const companyAddress = getCompanyAddress();
  const counterName = getCounterName();
  const generatedStr = new Date().toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

  let y = margin;

  // 1. Header Banner
  doc.setFillColor(15, 23, 42);
  doc.roundedRect(margin, y, contentWidth, 62, 8, 8, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(255, 255, 255);
  doc.text(`${companyName} — Day & Night Sales Report`, margin + 14, y + 24);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(203, 213, 225);
  const subParts = [
    `Period: ${params.periodLabel}`,
    `Filter: ${params.tierFilterLabel}`,
    `Sorted By: ${params.sortByLabel}`,
    params.categoryFilter !== 'ALL' ? `Category: ${params.categoryFilter}` : 'All Categories',
    params.vendorFilter !== 'ALL' ? `Vendor: ${params.vendorFilter}` : 'All Vendors',
  ];
  if (companyAddress) subParts.unshift(companyAddress);
  doc.text(subParts.join('  •  '), margin + 14, y + 42);

  doc.setFontSize(8.5);
  doc.setTextColor(251, 191, 36);
  const rightMeta = `Generated: ${generatedStr}${counterName ? `  •  By: ${counterName}` : ''}`;
  doc.text(rightMeta, pageWidth - margin - 14, y + 24, { align: 'right' });

  y += 74;

  // 2. Day vs. Night Executive KPI Strip
  const fmtCurrency = (val: number) =>
    `$${val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const kpis = [
    {
      label: 'DAY SALES (CUST_NUM = 6)',
      value: `${fmtCurrency(params.dayRevenue)} (${params.daySharePct.toFixed(1)}%)`,
      sub: `${params.dayUnits.toLocaleString()} units • Profit: ${fmtCurrency(params.dayProfit)} (${params.dayMarginPct.toFixed(1)}%)`,
    },
    {
      label: 'NIGHT SALES (CUST_NUM BLANK / 7)',
      value: `${fmtCurrency(params.nightRevenue)} (${params.nightSharePct.toFixed(1)}%)`,
      sub: `${params.nightUnits.toLocaleString()} units • Profit: ${fmtCurrency(params.nightProfit)} (${params.nightMarginPct.toFixed(1)}%)`,
    },
    {
      label: 'COMBINED TOTAL SALES',
      value: fmtCurrency(params.totalRevenue),
      sub: `${params.totalUnits.toLocaleString()} total units • Total Profit: ${fmtCurrency(params.totalProfit)}`,
    },
  ];

  const kpiWidth = (contentWidth - 12 * (kpis.length - 1)) / kpis.length;
  kpis.forEach((kpi, idx) => {
    const kx = margin + idx * (kpiWidth + 12);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(kx, y, kpiWidth, 52, 6, 6, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(kpi.label, kx + 10, y + 15);

    doc.setFont('courier', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(15, 23, 42);
    doc.text(kpi.value, kx + 10, y + 31);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    doc.text(kpi.sub, kx + 10, y + 44);
  });

  y += 66;

  // 3. Product-Level Day vs. Night Table
  const cols = [
    { label: '#', width: 26, align: 'left' as const },
    { label: 'SKU / BARCODE', width: 84, align: 'left' as const },
    { label: 'PRODUCT NAME', width: 166, align: 'left' as const },
    { label: 'CATEGORY', width: 82, align: 'left' as const },
    { label: 'DAY QTY', width: 48, align: 'right' as const },
    { label: 'DAY REV', width: 68, align: 'right' as const },
    { label: 'NIGHT QTY', width: 54, align: 'right' as const },
    { label: 'NIGHT REV', width: 68, align: 'right' as const },
    { label: 'TOTAL QTY', width: 52, align: 'right' as const },
    { label: 'TOTAL REV', width: 72, align: 'right' as const },
  ];

  const drawTableHeader = (topY: number) => {
    doc.setFillColor(30, 41, 59);
    doc.rect(margin, topY, contentWidth, 22, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(248, 250, 252);

    let cx = margin + 6;
    cols.forEach((col) => {
      if (col.align === 'right') {
        doc.text(col.label, cx + col.width - 8, topY + 14, { align: 'right' });
      } else {
        doc.text(col.label, cx, topY + 14);
      }
      cx += col.width;
    });
    return topY + 22;
  };

  y = drawTableHeader(y);
  const rowHeight = 19;

  params.rows.forEach((row, idx) => {
    if (y + rowHeight > pageHeight - margin - 20) {
      doc.addPage();
      y = drawTableHeader(margin);
    }

    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, contentWidth, rowHeight, 'F');
    }

    let cx = margin + 6;
    const textY = y + 13;

    doc.setFont('courier', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(String(row.rank), cx, textY);
    cx += cols[0].width;

    doc.setFont('courier', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(String(row.sku || '').slice(0, 14), cx, textY);
    cx += cols[1].width;

    doc.setFont('helvetica', 'bold');
    doc.text(toTitleCase(row.name || '').slice(0, 32), cx, textY);
    cx += cols[2].width;

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text(String(row.category || 'Uncategorized').slice(0, 15), cx, textY);
    cx += cols[3].width;

    doc.setFont('courier', 'bold');
    doc.setTextColor(180, 83, 9); // Amber for Day
    doc.text(row.dayUnits.toLocaleString(), cx + cols[4].width - 8, textY, { align: 'right' });
    cx += cols[4].width;

    doc.text(`$${row.dayRevenue.toFixed(2)}`, cx + cols[5].width - 8, textY, { align: 'right' });
    cx += cols[5].width;

    doc.setTextColor(3, 105, 161); // Sky/Blue for Night
    doc.text(row.nightUnits.toLocaleString(), cx + cols[6].width - 8, textY, { align: 'right' });
    cx += cols[6].width;

    doc.text(`$${row.nightRevenue.toFixed(2)}`, cx + cols[7].width - 8, textY, { align: 'right' });
    cx += cols[7].width;

    doc.setTextColor(15, 23, 42);
    doc.text(row.totalUnits.toLocaleString(), cx + cols[8].width - 8, textY, { align: 'right' });
    cx += cols[8].width;

    doc.setTextColor(5, 150, 105);
    doc.text(`$${row.totalRevenue.toFixed(2)}`, cx + cols[9].width - 8, textY, { align: 'right' });

    y += rowHeight;
  });

  return doc;
}

export function exportDayNightSalesPdf(params: ExportDayNightSalesPdfParams): string {
  const doc = buildDayNightSalesPdfDoc(params);
  const filename = getDayNightSalesPdfFilename(params);
  doc.setProperties({ title: filename.replace(/\.pdf$/i, '') });
  const rawBlob = doc.output('blob');
  const pdfBlob = new Blob([rawBlob], { type: 'application/pdf' });
  triggerBrowserDownload(pdfBlob, filename);
  return filename;
}

export async function shareDayNightSalesPdf(
  params: ExportDayNightSalesPdfParams
): Promise<boolean> {
  const doc = buildDayNightSalesPdfDoc(params);
  const filename = getDayNightSalesPdfFilename(params);
  doc.setProperties({ title: filename.replace(/\.pdf$/i, '') });
  const rawBlob = doc.output('blob');
  const pdfBlob = new Blob([rawBlob], { type: 'application/pdf' });
  const shared = await saveAndShareOnNativeDevice(
    pdfBlob,
    filename,
    filename
  );
  if (shared) return true;
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const file = new File([pdfBlob], filename, { type: 'application/pdf' });
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: filename,
          files: [file],
        });
        return true;
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return false;
    }
  }
  triggerBrowserDownload(pdfBlob, filename);
  return true;
}

export interface ExportProductCostChangesPdfParams {
  filterLabel: string;
  totalChangedCount: number;
  upCount: number;
  downCount: number;
  rows: ProductCostChangeRecord[];
}

export function exportProductCostChangesPdf(params: ExportProductCostChangesPdfParams): string {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'pt',
    format: 'letter',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 36;
  const contentWidth = pageWidth - margin * 2;

  const companyName = getEffectiveCompanyName();
  const companyAddress = getCompanyAddress();
  const generatedStr = new Date().toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

  let y = margin;

  // Header Banner
  doc.setFillColor(15, 23, 42);
  doc.roundedRect(margin, y, contentWidth, 62, 8, 8, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(255, 255, 255);
  doc.text(`${companyName.toUpperCase()} — PRODUCT COST CHANGES REPORT`, margin + 16, y + 24);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(186, 230, 253);
  doc.text(
    `Filter: ${params.filterLabel}   |   Total Changed: ${params.totalChangedCount}   |   Cost Up: ${params.upCount}   |   Cost Down: ${params.downCount}`,
    margin + 16,
    y + 42
  );

  doc.setFontSize(8.5);
  doc.setTextColor(148, 163, 184);
  doc.text(
    `${companyAddress ? `${companyAddress}   |   ` : ''}Generated: ${generatedStr}`,
    margin + 16,
    y + 55
  );

  y += 74;

  const cols = [
    { label: 'SKU', width: 85, align: 'left' as const },
    { label: 'PRODUCT NAME', width: 195, align: 'left' as const },
    { label: 'VENDOR / CAT', width: 110, align: 'left' as const },
    { label: 'PREV COST', width: 65, align: 'right' as const },
    { label: 'NEW COST', width: 65, align: 'right' as const },
    { label: 'CHANGE ($ / %)', width: 95, align: 'right' as const },
    { label: 'DIR', width: 55, align: 'center' as const },
    { label: 'DAY / NIGHT', width: 80, align: 'right' as const },
  ];

  const renderTableHeader = (topY: number): number => {
    doc.setFillColor(30, 41, 59);
    doc.rect(margin, topY, contentWidth, 22, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(226, 232, 240);

    let cx = margin;
    for (const col of cols) {
      if (col.align === 'right') {
        doc.text(col.label, cx + col.width - 6, topY + 14, { align: 'right' });
      } else if (col.align === 'center') {
        doc.text(col.label, cx + col.width / 2, topY + 14, { align: 'center' });
      } else {
        doc.text(col.label, cx + 6, topY + 14);
      }
      cx += col.width;
    }
    return topY + 22;
  };

  y = renderTableHeader(y);
  const rowHeight = 20;

  params.rows.forEach((row, idx) => {
    if (y + rowHeight > pageHeight - margin) {
      doc.addPage();
      y = renderTableHeader(margin);
    }

    if (idx % 2 === 0) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, contentWidth, rowHeight, 'F');
    }

    const textY = y + 13.5;
    let cx = margin;

    doc.setFont('courier', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(30, 41, 59);
    doc.text(String(row.sku || '').slice(0, 16), cx + 6, textY);
    cx += cols[0].width;

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    const titleName = toTitleCase(row.productName || 'Unnamed Product');
    doc.text(titleName.slice(0, 36), cx + 6, textY);
    cx += cols[1].width;

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(71, 85, 105);
    const vendorCat = [row.vendor, row.category].filter(Boolean).join(' / ') || '—';
    doc.text(vendorCat.slice(0, 22), cx + 6, textY);
    cx += cols[2].width;

    doc.setFont('courier', 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text(`$${row.previousCost.toFixed(2)}`, cx + cols[3].width - 6, textY, { align: 'right' });
    cx += cols[3].width;

    doc.setFont('courier', 'bold');
    if (row.direction === 'up') {
      doc.setTextColor(190, 18, 60);
    } else {
      doc.setTextColor(4, 120, 87);
    }
    doc.text(`$${row.newCost.toFixed(2)}`, cx + cols[4].width - 6, textY, { align: 'right' });
    cx += cols[4].width;

    const sign = row.costDiff > 0 ? '+' : '';
    const diffStr = `${sign}$${row.costDiff.toFixed(2)} (${sign}${row.pctChange.toFixed(1)}%)`;
    doc.text(diffStr, cx + cols[5].width - 6, textY, { align: 'right' });
    cx += cols[5].width;

    doc.setFont('helvetica', 'bold');
    doc.text(row.direction === 'up' ? 'UP ▲' : 'DOWN ▼', cx + cols[6].width / 2, textY, {
      align: 'center',
    });
    cx += cols[6].width;

    doc.setFont('courier', 'normal');
    doc.setTextColor(51, 65, 85);
    const dayStr = row.dayPrice && row.dayPrice > 0 ? `$${row.dayPrice.toFixed(2)}` : '—';
    const nightStr =
      row.sellingPrice && row.sellingPrice > 0 ? `$${row.sellingPrice.toFixed(2)}` : '—';
    doc.text(`${dayStr} / ${nightStr}`, cx + cols[7].width - 6, textY, { align: 'right' });

    y += rowHeight;
  });

  const dateSlug = new Date().toISOString().slice(0, 10);
  const filename = `${getEffectiveBrandPrefix()}_Cost_Changes_Report_${dateSlug}.pdf`;
  doc.setProperties({ title: filename.replace(/\.pdf$/i, '') });
  const rawBlob = doc.output('blob');
  const pdfBlob = new Blob([rawBlob], { type: 'application/pdf' });
  triggerBrowserDownload(pdfBlob, filename);
  return filename;
}

export interface SalesItemTypeBreakdownRow {
  itemType: string;
  skuCount: number;
  unitsSold: number;
  revenue: number;
  profit: number;
  marginPct: number;
  sharePct: number;
}

export interface SalesItemTypeProductRow {
  rank: number;
  sku: string;
  name: string;
  itemType: string;
  category: string;
  vendor: string;
  unitsSold: number;
  revenue: number;
  profit: number;
  marginPct: number;
  onHandQty: number;
}

export interface ExportSalesByItemTypePdfParams {
  periodLabel: string;
  totalItemTypesSold: number;
  totalSkusSold: number;
  totalUnitsSold: number;
  totalRevenue: number;
  totalProfit: number;
  marginPct: number;
  itemTypeRows: SalesItemTypeBreakdownRow[];
  productRows: SalesItemTypeProductRow[];
}

export function exportSalesByItemTypePdf(params: ExportSalesByItemTypePdfParams): string {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'pt',
    format: 'letter',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 36;
  const contentWidth = pageWidth - margin * 2;

  const companyName = getEffectiveCompanyName();
  const companyAddress = getCompanyAddress();
  const counterName = getCounterName();
  const generatedStr = new Date().toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

  let y = margin;

  // 1. Header Banner
  doc.setFillColor(15, 23, 42);
  doc.roundedRect(margin, y, contentWidth, 62, 8, 8, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(255, 255, 255);
  doc.text(`${companyName.toUpperCase()} — SALES BY ITEM TYPE REPORT`, margin + 16, y + 24);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(186, 230, 253);
  doc.text(
    `Period: ${params.periodLabel}   |   Item Types Sold: ${params.totalItemTypesSold}   |   SKUs Sold: ${params.totalSkusSold}   |   Units Sold: ${params.totalUnitsSold.toLocaleString()}   |   Revenue: $${params.totalRevenue.toFixed(2)}`,
    margin + 16,
    y + 42
  );

  doc.setFontSize(8.5);
  doc.setTextColor(148, 163, 184);
  doc.text(
    `${companyAddress ? `${companyAddress}   |   ` : ''}Generated: ${generatedStr}${counterName ? `   |   By: ${counterName}` : ''}`,
    margin + 16,
    y + 55
  );

  y += 74;

  // 2. Item Type Summary Table
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text('Sales Breakdown by Item Type', margin, y);
  y += 8;

  const summaryCols = [
    { label: 'ITEM TYPE', width: 210, align: 'left' as const },
    { label: 'SKUS SOLD', width: 85, align: 'right' as const },
    { label: 'UNITS SOLD', width: 95, align: 'right' as const },
    { label: 'REVENUE ($)', width: 110, align: 'right' as const },
    { label: 'EST. PROFIT ($)', width: 110, align: 'right' as const },
    { label: 'MARGIN %', width: 65, align: 'right' as const },
    { label: 'REV SHARE %', width: 65, align: 'right' as const },
  ];

  const renderSummaryHeader = (topY: number) => {
    doc.setFillColor(30, 41, 59);
    doc.rect(margin, topY, contentWidth, 20, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(248, 250, 252);
    let cx = margin + 8;
    for (const col of summaryCols) {
      if (col.align === 'right') {
        doc.text(col.label, cx + col.width - 8, topY + 13.5, { align: 'right' });
      } else {
        doc.text(col.label, cx, topY + 13.5);
      }
      cx += col.width;
    }
    return topY + 20;
  };

  y = renderSummaryHeader(y);
  const sumRowH = 18;

  params.itemTypeRows.forEach((row, idx) => {
    if (y + sumRowH > pageHeight - margin) {
      doc.addPage();
      y = renderSummaryHeader(margin);
    }
    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, contentWidth, sumRowH, 'F');
    }
    let cx = margin + 8;
    const ty = y + 12.5;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text(String(row.itemType || 'Unassigned').slice(0, 34), cx, ty);
    cx += summaryCols[0].width;

    doc.setFont('courier', 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text(String(row.skuCount), cx + summaryCols[1].width - 8, ty, { align: 'right' });
    cx += summaryCols[1].width;

    doc.setFont('courier', 'bold');
    doc.setTextColor(4, 120, 87);
    doc.text(row.unitsSold.toLocaleString(), cx + summaryCols[2].width - 8, ty, { align: 'right' });
    cx += summaryCols[2].width;

    doc.setTextColor(180, 83, 9);
    doc.text(`$${row.revenue.toFixed(2)}`, cx + summaryCols[3].width - 8, ty, { align: 'right' });
    cx += summaryCols[3].width;

    doc.setTextColor(3, 105, 161);
    doc.text(`$${row.profit.toFixed(2)}`, cx + summaryCols[4].width - 8, ty, { align: 'right' });
    cx += summaryCols[4].width;

    doc.setFont('courier', 'normal');
    doc.setTextColor(51, 65, 85);
    doc.text(`${row.marginPct.toFixed(1)}%`, cx + summaryCols[5].width - 8, ty, { align: 'right' });
    cx += summaryCols[5].width;

    doc.text(`${row.sharePct.toFixed(1)}%`, cx + summaryCols[6].width - 8, ty, { align: 'right' });

    y += sumRowH;
  });

  y += 22;

  // 3. Product-Level Detail Table by Item Type
  if (params.productRows.length > 0) {
    if (y + 50 > pageHeight - margin) {
      doc.addPage();
      y = margin;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text('Product Sales Detail by Item Type', margin, y);
    y += 8;

    const prodCols = [
      { label: '#', width: 28, align: 'left' as const },
      { label: 'ITEM TYPE', width: 105, align: 'left' as const },
      { label: 'SKU / BARCODE', width: 90, align: 'left' as const },
      { label: 'PRODUCT NAME', width: 195, align: 'left' as const },
      { label: 'CATEGORY', width: 92, align: 'left' as const },
      { label: 'UNITS SOLD', width: 65, align: 'right' as const },
      { label: 'REVENUE ($)', width: 85, align: 'right' as const },
      { label: 'PROFIT ($)', width: 80, align: 'right' as const },
    ];

    const renderProdHeader = (topY: number) => {
      doc.setFillColor(30, 41, 59);
      doc.rect(margin, topY, contentWidth, 20, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(248, 250, 252);
      let cx = margin + 6;
      for (const col of prodCols) {
        if (col.align === 'right') {
          doc.text(col.label, cx + col.width - 8, topY + 13.5, { align: 'right' });
        } else {
          doc.text(col.label, cx, topY + 13.5);
        }
        cx += col.width;
      }
      return topY + 20;
    };

    y = renderProdHeader(y);
    const prodRowH = 18;

    params.productRows.forEach((row, idx) => {
      if (y + prodRowH > pageHeight - margin) {
        doc.addPage();
        y = renderProdHeader(margin);
      }
      if (idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y, contentWidth, prodRowH, 'F');
      }
      let cx = margin + 6;
      const ty = y + 12.5;

      doc.setFont('courier', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(String(row.rank), cx, ty);
      cx += prodCols[0].width;

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(14, 116, 144);
      doc.text(String(row.itemType || 'Unassigned').slice(0, 18), cx, ty);
      cx += prodCols[1].width;

      doc.setFont('courier', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text(String(row.sku || '').slice(0, 15), cx, ty);
      cx += prodCols[2].width;

      doc.setFont('helvetica', 'bold');
      doc.text(toTitleCase(row.name || '').slice(0, 35), cx, ty);
      cx += prodCols[3].width;

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text(String(row.category || 'Uncategorized').slice(0, 16), cx, ty);
      cx += prodCols[4].width;

      doc.setFont('courier', 'bold');
      doc.setTextColor(4, 120, 87);
      doc.text(row.unitsSold.toLocaleString(), cx + prodCols[5].width - 8, ty, { align: 'right' });
      cx += prodCols[5].width;

      doc.setTextColor(180, 83, 9);
      doc.text(`$${row.revenue.toFixed(2)}`, cx + prodCols[6].width - 8, ty, { align: 'right' });
      cx += prodCols[6].width;

      doc.setTextColor(3, 105, 161);
      doc.text(`$${row.profit.toFixed(2)}`, cx + prodCols[7].width - 8, ty, { align: 'right' });

      y += prodRowH;
    });
  }

  const dateSlug = new Date().toISOString().slice(0, 10);
  const filename = `${getEffectiveBrandPrefix()}_Sales_By_Item_Type_${dateSlug}.pdf`;
  doc.setProperties({ title: filename.replace(/\.pdf$/i, '') });
  const rawBlob = doc.output('blob');
  const pdfBlob = new Blob([rawBlob], { type: 'application/pdf' });
  triggerBrowserDownload(pdfBlob, filename);
  return filename;
}

export interface SalesVendorBreakdownRow {
  vendor: string;
  skuCount: number;
  unitsSold: number;
  revenue: number;
  profit: number;
  marginPct: number;
  sharePct: number;
}

export interface SalesVendorProductRow {
  rank: number;
  sku: string;
  vendorSku?: string;
  name: string;
  vendor: string;
  category: string;
  itemType?: string;
  unitsSold: number;
  revenue: number;
  profit: number;
  marginPct: number;
  onHandQty: number;
}

export interface ExportSalesByVendorPdfParams {
  periodLabel: string;
  vendorFilterLabel: string;
  categoryFilterLabel: string;
  totalVendorsSold: number;
  totalSkusSold: number;
  totalUnitsSold: number;
  totalRevenue: number;
  totalProfit: number;
  marginPct: number;
  vendorRows: SalesVendorBreakdownRow[];
  productRows: SalesVendorProductRow[];
}

export function exportSalesByVendorPdf(params: ExportSalesByVendorPdfParams): string {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'pt',
    format: 'letter',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 36;
  const contentWidth = pageWidth - margin * 2;

  const companyName = getEffectiveCompanyName();
  const companyAddress = getCompanyAddress();
  const counterName = getCounterName();
  const generatedStr = new Date().toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

  let y = margin;

  // 1. Header Banner
  doc.setFillColor(15, 23, 42);
  doc.roundedRect(margin, y, contentWidth, 62, 8, 8, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(255, 255, 255);
  doc.text(`${companyName.toUpperCase()} — SALES BY VENDOR REPORT`, margin + 16, y + 24);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(186, 230, 253);
  doc.text(
    `Period: ${params.periodLabel}   |   Vendor Filter: ${params.vendorFilterLabel}   |   Vendors: ${params.totalVendorsSold}   |   SKUs Sold: ${params.totalSkusSold}   |   Units Sold: ${params.totalUnitsSold.toLocaleString()}   |   Revenue: $${params.totalRevenue.toFixed(2)}`,
    margin + 16,
    y + 42
  );

  doc.setFontSize(8.5);
  doc.setTextColor(148, 163, 184);
  doc.text(
    `${companyAddress ? `${companyAddress}   |   ` : ''}Generated: ${generatedStr}${counterName ? `   |   By: ${counterName}` : ''}`,
    margin + 16,
    y + 55
  );

  y += 74;

  // 2. Vendor Summary Table
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text('Sales Breakdown by Vendor', margin, y);
  y += 8;

  const summaryCols = [
    { label: 'VENDOR', width: 210, align: 'left' as const },
    { label: 'SKUS SOLD', width: 85, align: 'right' as const },
    { label: 'UNITS SOLD', width: 95, align: 'right' as const },
    { label: 'REVENUE ($)', width: 110, align: 'right' as const },
    { label: 'EST. PROFIT ($)', width: 110, align: 'right' as const },
    { label: 'MARGIN %', width: 65, align: 'right' as const },
    { label: 'REV SHARE %', width: 65, align: 'right' as const },
  ];

  const renderSummaryHeader = (topY: number) => {
    doc.setFillColor(30, 41, 59);
    doc.rect(margin, topY, contentWidth, 20, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(248, 250, 252);
    let cx = margin + 8;
    for (const col of summaryCols) {
      if (col.align === 'right') {
        doc.text(col.label, cx + col.width - 8, topY + 13.5, { align: 'right' });
      } else {
        doc.text(col.label, cx, topY + 13.5);
      }
      cx += col.width;
    }
    return topY + 20;
  };

  y = renderSummaryHeader(y);
  const sumRowH = 18;

  params.vendorRows.forEach((row, idx) => {
    if (y + sumRowH > pageHeight - margin) {
      doc.addPage();
      y = renderSummaryHeader(margin);
    }
    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, contentWidth, sumRowH, 'F');
    }
    let cx = margin + 8;
    const ty = y + 12.5;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text(String(row.vendor || 'Unassigned').slice(0, 34), cx, ty);
    cx += summaryCols[0].width;

    doc.setFont('courier', 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text(String(row.skuCount), cx + summaryCols[1].width - 8, ty, { align: 'right' });
    cx += summaryCols[1].width;

    doc.setFont('courier', 'bold');
    doc.setTextColor(4, 120, 87);
    doc.text(row.unitsSold.toLocaleString(), cx + summaryCols[2].width - 8, ty, { align: 'right' });
    cx += summaryCols[2].width;

    doc.setTextColor(180, 83, 9);
    doc.text(`$${row.revenue.toFixed(2)}`, cx + summaryCols[3].width - 8, ty, { align: 'right' });
    cx += summaryCols[3].width;

    doc.setTextColor(3, 105, 161);
    doc.text(`$${row.profit.toFixed(2)}`, cx + summaryCols[4].width - 8, ty, { align: 'right' });
    cx += summaryCols[4].width;

    doc.setFont('courier', 'normal');
    doc.setTextColor(51, 65, 85);
    doc.text(`${row.marginPct.toFixed(1)}%`, cx + summaryCols[5].width - 8, ty, { align: 'right' });
    cx += summaryCols[5].width;

    doc.text(`${row.sharePct.toFixed(1)}%`, cx + summaryCols[6].width - 8, ty, { align: 'right' });

    y += sumRowH;
  });

  y += 22;

  // 3. Product-Level Detail Table by Vendor
  if (params.productRows.length > 0) {
    if (y + 50 > pageHeight - margin) {
      doc.addPage();
      y = margin;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text('Product Sales Detail by Vendor', margin, y);
    y += 8;

    const prodCols = [
      { label: '#', width: 28, align: 'left' as const },
      { label: 'VENDOR', width: 110, align: 'left' as const },
      { label: 'SKU / BARCODE', width: 90, align: 'left' as const },
      { label: 'PRODUCT NAME', width: 190, align: 'left' as const },
      { label: 'CATEGORY', width: 92, align: 'left' as const },
      { label: 'UNITS SOLD', width: 65, align: 'right' as const },
      { label: 'REVENUE ($)', width: 85, align: 'right' as const },
      { label: 'PROFIT ($)', width: 80, align: 'right' as const },
    ];

    const renderProdHeader = (topY: number) => {
      doc.setFillColor(30, 41, 59);
      doc.rect(margin, topY, contentWidth, 20, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(248, 250, 252);
      let cx = margin + 6;
      for (const col of prodCols) {
        if (col.align === 'right') {
          doc.text(col.label, cx + col.width - 8, topY + 13.5, { align: 'right' });
        } else {
          doc.text(col.label, cx, topY + 13.5);
        }
        cx += col.width;
      }
      return topY + 20;
    };

    y = renderProdHeader(y);
    const prodRowH = 18;

    params.productRows.forEach((row, idx) => {
      if (y + prodRowH > pageHeight - margin) {
        doc.addPage();
        y = renderProdHeader(margin);
      }
      if (idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y, contentWidth, prodRowH, 'F');
      }
      let cx = margin + 6;
      const ty = y + 12.5;

      doc.setFont('courier', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(String(row.rank), cx, ty);
      cx += prodCols[0].width;

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(14, 116, 144);
      doc.text(String(row.vendor || 'Unassigned').slice(0, 19), cx, ty);
      cx += prodCols[1].width;

      doc.setFont('courier', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text(String(row.sku || '').slice(0, 15), cx, ty);
      cx += prodCols[2].width;

      doc.setFont('helvetica', 'bold');
      doc.text(toTitleCase(row.name || '').slice(0, 34), cx, ty);
      cx += prodCols[3].width;

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text(String(row.category || 'Uncategorized').slice(0, 16), cx, ty);
      cx += prodCols[4].width;

      doc.setFont('courier', 'bold');
      doc.setTextColor(4, 120, 87);
      doc.text(row.unitsSold.toLocaleString(), cx + prodCols[5].width - 8, ty, { align: 'right' });
      cx += prodCols[5].width;

      doc.setTextColor(180, 83, 9);
      doc.text(`$${row.revenue.toFixed(2)}`, cx + prodCols[6].width - 8, ty, { align: 'right' });
      cx += prodCols[6].width;

      doc.setTextColor(3, 105, 161);
      doc.text(`$${row.profit.toFixed(2)}`, cx + prodCols[7].width - 8, ty, { align: 'right' });

      y += prodRowH;
    });
  }

  const dateSlug = new Date().toISOString().slice(0, 10);
  const filename = `${getEffectiveBrandPrefix()}_Sales_By_Vendor_${dateSlug}.pdf`;
  doc.setProperties({ title: filename.replace(/\.pdf$/i, '') });
  const rawBlob = doc.output('blob');
  const pdfBlob = new Blob([rawBlob], { type: 'application/pdf' });
  triggerBrowserDownload(pdfBlob, filename);
  return filename;
}



