import React, { useMemo } from 'react';
import { jsPDF } from 'jspdf';
import { LocationRecord } from '../types/inventory';
import { getEffectiveCompanyName, getCompanyAddress } from './branding';
import { triggerBrowserDownload } from './csvParser';

/**
 * Standard Code 128 module width patterns (indices 0 to 106).
 * Indices 0..105 have 6 alternating bar/space widths totaling 11 modules.
 * Index 106 (STOP) has 7 alternating bar/space widths totaling 13 modules.
 */
const CODE128_WIDTHS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312',
  '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222',
  '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131',
  '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321',
  '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121',
  '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321',
  '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224',
  '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114',
  '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112',
  '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113',
  '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412',
  '211214', '211232', '2331112',
];

export interface BarSegment {
  /** Module offset from the left edge (including quiet zone) */
  x: number;
  /** Width in modules */
  w: number;
}

export interface EncodedCode128 {
  value: string;
  bars: BarSegment[];
  totalModules: number;
}

function widthsToBits(widthPattern: string): string {
  let bits = '';
  for (let i = 0; i < widthPattern.length; i++) {
    const count = Number(widthPattern[i]) || 0;
    const bit = i % 2 === 0 ? '1' : '0';
    bits += bit.repeat(count);
  }
  return bits;
}

/**
 * Encodes an ASCII string into a scannable Code 128 (Set B) bar pattern
 * with a 10-module quiet zone on both left and right sides.
 */
export function encodeCode128B(rawValue: string): EncodedCode128 {
  // Sanitize to printable ASCII (32..126) supported by Code 128B
  const sanitized =
    rawValue
      .trim()
      .replace(/[^\x20-\x7E]/g, '') || 'LOC';

  const startCodeB = 104;
  const stopCode = 106;

  let checksum = startCodeB;
  const symbolIndices: number[] = [startCodeB];

  for (let i = 0; i < sanitized.length; i++) {
    const charCode = sanitized.charCodeAt(i);
    const val = Math.max(0, Math.min(94, charCode - 32));
    symbolIndices.push(val);
    checksum += val * (i + 1);
  }

  const checksumSymbol = checksum % 103;
  symbolIndices.push(checksumSymbol);
  symbolIndices.push(stopCode);

  const quietZoneModules = 10;
  const bitString = symbolIndices.map((idx) => widthsToBits(CODE128_WIDTHS[idx])).join('');

  const bars: BarSegment[] = [];
  let i = 0;
  while (i < bitString.length) {
    if (bitString[i] === '1') {
      let w = 0;
      const start = i;
      while (i < bitString.length && bitString[i] === '1') {
        w++;
        i++;
      }
      bars.push({ x: quietZoneModules + start, w });
    } else {
      i++;
    }
  }

  return {
    value: sanitized,
    bars,
    totalModules: bitString.length + quietZoneModules * 2,
  };
}

interface LocationBarcodeCardProps {
  barcode: string;
  locationName: string;
  description?: string;
  compact?: boolean;
  className?: string;
}

/**
 * Scannable Code 128B barcode card with a high-contrast white quiet zone
 * and the location text displayed directly below the barcode.
 */
export const LocationBarcodeCard: React.FC<LocationBarcodeCardProps> = ({
  barcode,
  locationName,
  description,
  compact = false,
  className = '',
}) => {
  const codeValue = (barcode || locationName || 'LOC').trim();
  const encoded = useMemo(() => encodeCode128B(codeValue), [codeValue]);
  const barHeight = compact ? 34 : 46;

  return (
    <div
      className={`bg-white text-slate-950 rounded-xl border border-slate-300 shadow-sm flex flex-col items-center justify-center ${
        compact ? 'px-2.5 py-2' : 'px-3.5 py-3'
      } ${className}`}
    >
      <svg
        viewBox={`0 0 ${encoded.totalModules} ${barHeight}`}
        className={`w-full ${compact ? 'h-9 max-w-[210px]' : 'h-12 max-w-[260px]'}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Barcode for location ${locationName} (${codeValue})`}
      >
        <rect x="0" y="0" width={encoded.totalModules} height={barHeight} fill="#ffffff" />
        {encoded.bars.map((bar, idx) => (
          <rect
            key={idx}
            x={bar.x}
            y={0}
            width={bar.w}
            height={barHeight}
            fill="#020617"
          />
        ))}
      </svg>

      {/* Location Text Below Barcode */}
      <div className="mt-1.5 text-center w-full leading-tight">
        <div
          className={`font-extrabold text-slate-950 tracking-tight break-words ${
            compact ? 'text-xs' : 'text-sm'
          }`}
        >
          {locationName}
        </div>
        {codeValue.toLowerCase() !== locationName.trim().toLowerCase() && (
          <div className="text-[10px] font-mono font-bold text-slate-600 mt-0.5 tracking-wider">
            {codeValue}
          </div>
        )}
        {!compact && description && (
          <div className="text-[10px] text-slate-500 truncate mt-0.5 max-w-full">
            {description}
          </div>
        )}
      </div>
    </div>
  );
};

/**
 * Generates and downloads a multi-column PDF label sheet of scannable Code 128B
 * location barcodes with the location text centered below each barcode.
 */
export function exportLocationsBarcodePdf(
  locations: LocationRecord[],
  companyName?: string | null
): void {
  if (!locations || locations.length === 0) return;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'letter',
  });

  const brand = getEffectiveCompanyName(companyName);
  const address = getCompanyAddress();
  const pageWidth = 612;
  const pageHeight = 792;
  const marginX = 30;
  const marginTop = 32;
  const cols = 3;
  const rowsPerPage = 7;
  const labelsPerPage = cols * rowsPerPage; // 21 shelf labels per page
  const gapX = 10;
  const gapY = 8;

  const drawPageHeader = (pageNum: number, totalPages: number) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.setTextColor(15, 23, 42);
    doc.text(`${brand} — Location Barcode Labels`, marginX, marginTop + 10);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    const metaRight = `Page ${pageNum} of ${totalPages}  •  ${locations.length} ${
      locations.length === 1 ? 'Location' : 'Locations'
    }`;
    doc.text(metaRight, pageWidth - marginX, marginTop + 10, { align: 'right' });

    const subText = address
      ? `${address}  •  Generated ${new Date().toLocaleDateString()}  •  Scan any barcode during Stock Counting to set active location`
      : `Generated ${new Date().toLocaleDateString()}  •  Scan any barcode during Stock Counting to set active location`;
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(subText, marginX, marginTop + 23);

    doc.setDrawColor(203, 213, 225);
    doc.setLineDashPattern([], 0);
    doc.line(marginX, marginTop + 30, pageWidth - marginX, marginTop + 30);
  };

  const gridStartY = marginTop + 40;
  const usableWidth = pageWidth - marginX * 2;
  const usableHeight = pageHeight - gridStartY - 28;
  const cellWidth = (usableWidth - gapX * (cols - 1)) / cols;
  const cellHeight = (usableHeight - gapY * (rowsPerPage - 1)) / rowsPerPage;

  const totalPages = Math.max(1, Math.ceil(locations.length / labelsPerPage));

  locations.forEach((loc, index) => {
    const pageIndex = Math.floor(index / labelsPerPage);
    const indexInPage = index % labelsPerPage;

    if (indexInPage === 0) {
      if (pageIndex > 0) {
        doc.addPage();
      }
      drawPageHeader(pageIndex + 1, totalPages);
    }

    const col = indexInPage % cols;
    const row = Math.floor(indexInPage / cols);

    const cellX = marginX + col * (cellWidth + gapX);
    const cellY = gridStartY + row * (cellHeight + gapY);

    // Draw dashed cut-guide border around each shelf tag label
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(180, 190, 205);
    doc.setLineWidth(0.6);
    doc.setLineDashPattern([3, 2], 0);
    doc.roundedRect(cellX, cellY, cellWidth, cellHeight, 5, 5, 'FD');
    doc.setLineDashPattern([], 0);

    // Encode Code 128B bars for this location's barcode
    const codeValue = (loc.barcode || loc.name || 'LOC').trim();
    const encoded = encodeCode128B(codeValue);

    const maxBarcodeWidth = cellWidth - 16; // 8pt padding on each side inside the label box
    const moduleWidth = Math.min(1.35, maxBarcodeWidth / encoded.totalModules);
    const actualBarcodeWidth = encoded.totalModules * moduleWidth;
    const barcodeStartX = cellX + (cellWidth - actualBarcodeWidth) / 2;
    const barcodeStartY = cellY + 9;
    const barcodeHeight = 34;

    // Draw black vector bars
    doc.setFillColor(10, 15, 28);
    encoded.bars.forEach((bar) => {
      doc.rect(
        barcodeStartX + bar.x * moduleWidth,
        barcodeStartY,
        bar.w * moduleWidth,
        barcodeHeight,
        'F'
      );
    });

    // Location Text directly below the barcode
    const locName = loc.name.trim() || codeValue;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    const truncatedLocName =
      locName.length > 26 ? `${locName.slice(0, 25)}…` : locName;
    doc.text(truncatedLocName, cellX + cellWidth / 2, barcodeStartY + barcodeHeight + 14, {
      align: 'center',
    });

    // Barcode code / description underneath
    doc.setFont('courier', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(90, 102, 120);
    const secondaryLine = loc.description
      ? `${codeValue} • ${loc.description}`.slice(0, 34)
      : codeValue.slice(0, 34);
    doc.text(secondaryLine, cellX + cellWidth / 2, barcodeStartY + barcodeHeight + 25, {
      align: 'center',
    });
  });

  const dateStamp = new Date().toISOString().slice(0, 10);
  const safeBrand = brand.replace(/[^a-zA-Z0-9]/g, '_');
  const filename = `${safeBrand}_Location_Barcodes_${dateStamp}.pdf`;
  const pdfBlob = doc.output('blob');
  triggerBrowserDownload(pdfBlob, filename);
}
