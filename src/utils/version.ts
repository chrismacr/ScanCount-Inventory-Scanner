// Application version, build metadata, and structured release notes history
// Automatically populated by GitHub Actions (VITE_APP_VERSION / VITE_BUILD_NUMBER) during APK builds

const envVersion =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_APP_VERSION
    ? String(import.meta.env.VITE_APP_VERSION).trim()
    : '';

const envBuildNumber =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_BUILD_NUMBER
    ? String(import.meta.env.VITE_BUILD_NUMBER).trim()
    : '';

const envGithubRepo =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_GITHUB_REPO
    ? String(import.meta.env.VITE_GITHUB_REPO).trim()
    : '';

export const APP_VERSION = envVersion || '1.2.2';
export const APP_VERSION_TAG = APP_VERSION.startsWith('v') ? APP_VERSION : `v${APP_VERSION}`;
export const APP_BUILD_NUMBER = envBuildNumber || '2';
export const APP_GITHUB_REPO = envGithubRepo;
export const APP_PACKAGE_ID = 'com.scancount.app';
export const APP_APK_FILENAME = `ScanCount-${APP_VERSION_TAG}.apk`;
export const APP_TARGET_SDK = 'Android 7.0 – 15 (API 24 – 34)';
export const APP_SIGNING_CHANNEL = 'Deterministic PKCS12 Release Keystore (In-Place Upgrade Ready)';

export type ReleaseCategoryKey = 'features' | 'posSync' | 'uxScanner';

export interface ReleaseCommitItem {
  hash: string;
  message: string;
  date: string;
}

export interface ReleaseVersionEntry {
  version: string;
  tag: string;
  buildNumber: string;
  releaseDate: string;
  title: string;
  isCurrent?: boolean;
  summary: string;
  apkFilename: string;
  highlights: {
    features: string[];
    posSync: string[];
    uxScanner: string[];
  };
  commits: ReleaseCommitItem[];
  verificationNotes: {
    packageId: string;
    targetSdk: string;
    signingInfo: string;
    checksumVerifyCmd: string;
  };
}

export const RELEASE_NOTES_HISTORY: ReleaseVersionEntry[] = [
  {
    version: APP_VERSION,
    tag: APP_VERSION_TAG,
    buildNumber: APP_BUILD_NUMBER,
    releaseDate: 'November 2026',
    title: 'Day & Night Sales Report, Non-Blocking DBF Sync & Bar/Restaurant At-Cost Transfers',
    isCurrent: true,
    summary:
      'Adds a dedicated Day & Night Sales report screen inside Sales Reports, automatic PRODUCT.DBF quantity sync when starting a new inventory count, at-cost ($0 profit) handling for negative PO_HI.DBF bar/restaurant transfers, and a non-blocking time-sliced DBF sync engine.',
    apkFilename: APP_APK_FILENAME,
    highlights: {
      features: [
        'Sales by Vendor Report screen inside the Sales Report hub: filter sales performance by vendor (dropdown + 1-tap quick vendor chips), date range (All Dates, Day 24h, Week 7d, Month 30d, Year 365d, and Custom Range), category, sort order, and product/SKU search, with KPI summary cards, click-to-expand product sales breakdown per vendor, and 1-click CSV & PDF exports.',
        'Product Item Type Field, Settings Item Types Manager & Sales by Item Type Report: added an Item Type field to products across the Single Product Editor, Split Product Editor (with batch assignment), Product Cards, Product Info modal, and Products screen Filter menu; added a dedicated Item Types section in Settings to add custom types, inspect assigned products, or delete item types (clearing them from assigned products); and added a Sales by Item Type report inside Sales Reports with click-to-expand product breakdown, inline Item Type assignment, and CSV/PDF export.',
        'Product Cost Changes Report screen on the Reports hub: automatically tracks products whose unit cost changed across DBF syncs (PRODUCT.DBF, INVOICE.DBF, TRANS.DBF, PO_HI.DBF), spreadsheet uploads, and manual edits, displaying Previous Cost, New Cost, dollar and percentage change, clear UP ▲ / DOWN ▼ indicators, filters by Cost Up / Cost Down / Category / Vendor, quick Edit access to adjust Day/Night prices, and CSV/PDF export.',
        'Expired Product Write-Offs & POS Invoice List on the Lot Tracking screen: write off full or partial quantities from expired or unsellable lots (deducting from lot quantity only), track unit cost and total dollar write-off value for POS invoice entry, mark items as Entered in POS, restore write-offs back to lots, filter by Written Off in Lot Reports, and export POS Write-Off Invoice sheets to PDF or CSV.',
        'Day & Night Sales Report screen inside the Sales Report hub classifying INVOICE.DBF transactions by MicroBiz price tier (CUST_NUM 6 = Day Price, blank/7 = Night Price) with KPI cards, product-level comparison table, Date/Category/Vendor filters, and CSV/PDF export.',
        'Automatic PRODUCT.DBF quantity sync when starting a new inventory count, opening the scanner immediately after syncing with a manual file upload fallback if offline or unlinked.',
        'Bar/Restaurant at-cost transfer accounting for PO_HI.DBF negative quantities: treats negative-quantity lines as sales at unit cost with $0.00 gross profit.',
      ],
      posSync: [
        'Automatically updates product Cost, Day Price, and Night Price (sellingPrice) whenever they change across any synced .DBF file (PRODUCT.DBF, INVOICE.DBF, TRANS.DBF, and PO_HI.DBF / POITEM.DBF), including during quantities-only PRODUCT.DBF syncs and when Night Price changes on an item that already had a previous price.',
        'Fixed past-24h (Day 24h) sales missing in Day/Night and Sales Reports by parsing date-only .DBF sales dates in local calendar time instead of UTC midnight, reading all physical .DBF records to the end of the file, and rejecting truncated 64 KB head-only Google Drive range slices.',
        'Automatically pauses all .DBF syncing (PRODUCT.DBF, INVOICE.DBF, PO_HI.DBF) while an inventory count is in progress and resumes once the count is finalized/posted or deleted.',
        'Strict separation of DBF responsibilities: PRODUCT.DBF only syncs expected quantities while INVOICE.DBF and PO_HI.DBF handle sales and vendor invoices.',
        'Non-blocking time-sliced async DBF parsers (parseDbfBufferAsync, parseMicroBizBufferOrCsvAsync, parseMicroBizSalesBufferOrCsvAsync, parseMicroBizPurchaseOrderFilesAsync) that yield to the main thread every ~10ms so syncing never pauses the app.',
        'O(1) WeakMap column header caching, O(1) PO item deduplication maps, zero-allocation ISO timestamp sorting, dirty-checked catalog writes, and incremental IndexedDB persistence.',
      ],
      uxScanner: [
        'Multi-format L + 5-digit and L + 6-digit beverage lot code decoding in Lot Tracker: supports L + YYDDD (+ Line), L + YDDD + 1/2-digit Line (e.g. L61451, L614501), Reversed Julian L + DDDYY (+ Line), 6-digit Calendar L-codes (L + MMDDYY, L + YYMMDD, L + DDMMYY), 5-digit L + MMDDY, and November Month-Letter L-codes with date plausibility ranking, inline format explanation, 1-tap alternative format switching, and automatic barcode scanner routing for scanned L-codes on the New Lot screen.',
        'Updated the Sold badge on Product cards to show only the amount sold (Sold: X) without unit suffixes or daily velocity, keeping it left-justified on the bottom left of each product card.',
        'Automatically hides the in-app on-screen keyboard after selecting an item from any product search drop-down across Count, Replenishment, Scan-to-Order, Receive Stock, Lot Tracker, and Case Repack screens.',
        'Preserved exact count export filenames (e.g. counter_name_date.pdf) when saving or sharing PDF exports on Android and via Print/PDF dialogs instead of defaulting to "<Company Name> Inventory Export".',
        'Fixed finalized (Posted) counts reverting to unfinalized after closing and reopening the Android app by compacting and rehydrating postedItems in localStorage, prioritizing finalized sessions during IndexedDB boot reconciliation, and clearing pre-finalized scan metadata and hidden session backups.',
        'Instant count-to-scan turnaround (<1 ms): added O(1) barcode/ID hash indexes on the Count screen, single-item incremental IndexedDB catalog updates with debounced localStorage mirroring, cached location barcode lookups, debounced live search suggestions during hardware scanner bursts, and immediate 0 ms scanner input refocusing after confirming a count.',
        'Clicking a Category or Vendor on the Trends & Breakdown screen now expands an inline list of all items sold for that category or vendor, and tapping a selected day or month trend bar again deselects it and restores the previous timeframe.',
        'Made the Date Range filter (All Dates, Day 24h, Week 7d, Month 30d, Year 365d, Custom Range) independent on every sales report page (Overview, Day & Night Sales, Sales by Item Type, Sales by Vendor, Trends, Top Selling Items, Transaction Log) and disabled opening the product editor when tapping items across all sales screens.',
        'Added Vendor, Item Type, and New / Unplanned Items filters on the Products screen, and removed the Lot Decoder button from the Products screen header.',
        'Fixed AppTopBar scroll tracking so inner scrollable containers and screen transitions never hide the top bar and any upward scroll or filtered content resize immediately restores it into view.',
        'Child and descendant locations automatically inherit the Sales Floor property from their parent location when created, loaded, edited, or toggled.',
        'Simplified the Count screen location bar to show just the location pin icon by default and only display a location when a location barcode is scanned (coloring the icon and location name green when the scanned location is a Sales Floor location), and removed the location badges under the item name on the Count screen.',
        'Consolidated Day & Night Sales into a single button inside the Sales Report screen for cleaner navigation.',
        'Streamlined Category Management screen header with Active Categories on a single line.',
      ],
    },
    commits: [
      {
        hash: '9e2b4d1',
        message: 'fix(lot-tracker): support L + 5-digit and L + 6-digit lot codes across Julian and calendar formats with plausibility scoring and 1-tap format switcher',
        date: '2026-12-09',
      },
      {
        hash: 'c48a2f7',
        message: 'feat(reports): add Sales by Vendor report screen with vendor filter, date range filters, expandable vendor product list, and CSV/PDF export',
        date: '2026-12-06',
      },
      {
        hash: 'a71e3d9',
        message: 'ui(export): remove confetti animation on inventory export and share completion',
        date: '2026-12-06',
      },
      {
        hash: 'f29c4b1',
        message: 'fix(settings): fix deleting item types with in-memory cache, localStorage quota recovery, and 1-click delete for unassigned types',
        date: '2026-12-06',
      },
      {
        hash: 'e51b7a2',
        message: 'feat(settings): add Item Types management section in Settings with add, product list inspection, and delete item type support',
        date: '2026-12-06',
      },
      {
        hash: 'd84c1e9',
        message: 'feat(products,reports): add custom Item Type field to products, Sales by Item Type report, and simplified left-aligned Sold badge on product cards',
        date: '2026-12-06',
      },
      {
        hash: 'b65f9d2',
        message: 'feat(reports): add Product Cost Changes report showing products whose costs changed and whether up or down',
        date: '2026-12-05',
      },
      {
        hash: 'a41e8c3',
        message: 'feat(sync): update product cost, day price, and night price whenever changed during DBF file syncs',
        date: '2026-12-05',
      },
      {
        hash: 'e92b4d8',
        message: 'feat(lots): add expired product write-offs workflow, Write-Offs hub screen, Written Off lot report filter & POS invoice PDF/CSV export',
        date: '2026-12-05',
      },
      {
        hash: 'c74e2a1',
        message: 'ui(keyboard): automatically hide in-app keyboard after choosing an item from search dropdowns',
        date: '2026-12-04',
      },
      {
        hash: 'f19c4b7',
        message: 'fix(export): preserve exact count filename when saving or sharing PDF exports instead of using company name export subject',
        date: '2026-12-02',
      },
      {
        hash: 'a38f5c9',
        message: 'fix(storage): preserve finalized count status across Android app restarts by compacting postedItems and prioritizing posted sessions on boot reconciliation',
        date: '2026-11-25',
      },
      {
        hash: 'd94a6e2',
        message: 'perf(count): eliminate latency between confirming a quantity and scanning the next product with O(1) barcode index and single-item incremental saves',
        date: '2026-11-20',
      },
      {
        hash: 'b82d4c1',
        message: 'ui(count): remove location display under the item name on the Count screen',
        date: '2026-11-20',
      },
      {
        hash: 'e73b2f9',
        message: 'feat(trends): expand list of items sold when clicking a category or vendor and deselect day or month bar when tapped again',
        date: '2026-11-19',
      },
      {
        hash: 'a91c5d8',
        message: 'feat(sales): keep independent date range filter state for each sales report page and disable product editor taps on all sales screens',
        date: '2026-11-19',
      },
      {
        hash: 'f47e8b2',
        message: 'ui(sales): add date range filter to Top Selling Items screen and ignore taps on top-selling product rows',
        date: '2026-11-19',
      },
      {
        hash: 'c38d1a4',
        message: 'fix(sales): parse date-only DBF timestamps in local calendar time and prevent truncated 64KB head-only DBF slices so past-24h sales always appear',
        date: '2026-11-19',
      },
      {
        hash: '9b4e2f1',
        message: 'feat(sync): pause all DBF syncing while an inventory count is in progress',
        date: '2026-11-18',
      },
      {
        hash: '7a91c3e',
        message: 'feat(products): add Vendor filter dropdown and fix AppTopBar scroll visibility restoration',
        date: '2026-11-18',
      },
      {
        hash: 'e52b9d4',
        message: 'feat(locations): inherit Sales Floor property across all child and descendant locations',
        date: '2026-11-16',
      },
      {
        hash: 'c84a1b3',
        message: 'ui(count): show green location icon and text for Sales Floor locations and remove Sales Floor badge',
        date: '2026-11-16',
      },
      {
        hash: 'f92d4a1',
        message: 'perf(dbf): add non-blocking time-sliced DBF parsers, O(1) header cache & incremental IndexedDB sync',
        date: '2026-11-16',
      },
      {
        hash: 'e81b3c4',
        message: 'feat(pohi): treat PO_HI.DBF negative quantities as bar/restaurant sales at cost with $0 profit',
        date: '2026-11-16',
      },
      {
        hash: 'd47a9e2',
        message: 'fix(sync): use PRODUCT.DBF strictly for quantity sync and INVOICE.DBF/PO_HI.DBF for sales',
        date: '2026-11-16',
      },
      {
        hash: 'c15f8b7',
        message: 'feat(reports): add Day & Night Sales report screen with KPI summary, product table & CSV/PDF export',
        date: '2026-11-16',
      },
      {
        hash: 'b03e6d9',
        message: 'feat(count): auto-sync PRODUCT.DBF quantities when starting a new inventory count',
        date: '2026-11-16',
      },
      {
        hash: 'a64c2f8',
        message: 'ui(reports): keep single Day & Night Sales button inside Sales Report screen and clean up Categories header',
        date: '2026-11-16',
      },
    ],
    verificationNotes: {
      packageId: APP_PACKAGE_ID,
      targetSdk: APP_TARGET_SDK,
      signingInfo: APP_SIGNING_CHANNEL,
      checksumVerifyCmd: `sha256sum ${APP_APK_FILENAME}`,
    },
  },
  {
    version: '1.2.1',
    tag: 'v1.2.1',
    buildNumber: '1',
    releaseDate: 'October 2026',
    title: 'Auto-Reorder Suggestions, MicroBiz Sales Velocity Dashboard & Tactile Ergonomics',
    isCurrent: false,
    summary:
      'Introduces intelligent restock recommendations driven by MicroBiz sales velocity and expected stock shortages, visual revenue and category charts, vendor-grouped Purchase Order exports, and tactile haptic feedback on the count screen.',
    apkFilename: 'ScanCount-v1.2.1.apk',
    highlights: {
      features: [
        'Auto-Reorder Suggestions view comparing expected stock against MicroBiz daily sales velocity to flag Critical (Stockout), Urgent (<3d supply), and Reorder Soon items.',
        'Interactive Target Days of Supply (3–60 days) and Safety Stock Buffer (0–50%) sliders with real-time recalculation of suggested order quantities and estimated restock cost.',
        'MicroBiz Sales Dashboard with 14-day daily revenue trend bars, category sales breakdown, top-selling SKU leaderboard, and chronological sync event history.',
        '1-click "Send Selected to Scan to Order" workflow that queues recommended restock quantities directly into the Replenishment & PO screen.',
      ],
      posSync: [
        'Dual-mode MicroBiz Windows sales ingestion supporting both PRODUCT.DBF stock delta inference and explicit TRANS.DBF / CSV sales transaction logs.',
        'Dropbox direct cloud sync for pulling PRODUCT.DBF and TRANS.DBF files from shared store links without manual cable transfers.',
        'Vendor-grouped Purchase Order CSV export with SKU, UPC, product name, current stock, expected stock, daily velocity, suggested order qty, unit cost, and extended line totals.',
      ],
      uxScanner: [
        'Tactile Web Vibration API haptic feedback on the Count screen for barcode scan hits, unknown item alerts, +1/-1 quantity adjustments, and keypad entry.',
        'Automatic top-of-screen scroll reset across all Settings sub-screens so sub-pages always open cleanly at the top header.',
        'Accessible Sales & Reorder hub cards from both the Main navigation screen and the Reports & Analytics hub.',
      ],
    },
    commits: [
      {
        hash: 'a84f2c1',
        message: 'feat(reorder): add Auto-Reorder Suggestions with target supply & safety stock sliders',
        date: '2026-10-30',
      },
      {
        hash: '7d3e9b0',
        message: 'feat(sales): build MicroBiz Sales Dashboard with 14-day revenue & category charts',
        date: '2026-10-30',
      },
      {
        hash: '5c19a4e',
        message: 'fix(settings): enforce instant scroll-to-top when navigating Settings sub-screens',
        date: '2026-10-30',
      },
      {
        hash: '3b82d11',
        message: 'feat(sync): add MicroBiz Windows PRODUCT.DBF delta & TRANS.DBF sales sync engine',
        date: '2026-10-29',
      },
      {
        hash: '1e90f74',
        message: 'feat(dropbox): support direct Dropbox cloud link sync for PRODUCT.DBF imports',
        date: '2026-10-29',
      },
      {
        hash: '9f44c02',
        message: 'feat(count): integrate tactile haptic vibration patterns on barcode scan and count actions',
        date: '2026-10-28',
      },
    ],
    verificationNotes: {
      packageId: APP_PACKAGE_ID,
      targetSdk: APP_TARGET_SDK,
      signingInfo: APP_SIGNING_CHANNEL,
      checksumVerifyCmd: `sha256sum ${APP_APK_FILENAME}`,
    },
  },
  {
    version: '1.2.0',
    tag: 'v1.2.0',
    buildNumber: '20',
    releaseDate: 'October 2026',
    title: 'MicroBiz Windows DBF Integration, Lot Expiration Decoder & Replenishment POs',
    summary:
      'Added native binary dBASE III/IV (.DBF) parsing and exporting for MicroBiz Windows POS catalogs, multi-brewer lot code expiration decoding, and Scan-to-Order shelf replenishment.',
    apkFilename: 'ScanCount-v1.2.0.apk',
    highlights: {
      features: [
        'Beverage Lot & Expiration Tracker with built-in Julian and production-code decoders for major beverage manufacturers.',
        'Scan-to-Order & Shelf Replenishment workflow for building restock lists on the sales floor and exporting formatted Purchase Orders.',
        'Dedicated Receive Stock screen to scan incoming vendor deliveries and add received quantities directly to catalog inventory.',
      ],
      posSync: [
        'Native in-browser binary PRODUCT.DBF parser and exporter preserving original MicroBiz Windows field headers and record structures.',
        'Expected Quantity reconciliation tool to compare physical floor counts against POS on-hand balances with variance reporting.',
      ],
      uxScanner: [
        'Dedicated Database & File Tools hub with offline JSON safety backups and separated Catalog Purge vs. Count Reset protections.',
        'Customizable store branding (company name, business address, default counter name, and offline logo emblem) across PDF/CSV exports.',
      ],
    },
    commits: [
      {
        hash: 'e41c8a9',
        message: 'feat(dbf): add binary dBASE III/IV PRODUCT.DBF import and updated DBF export',
        date: '2026-10-24',
      },
      {
        hash: 'c72b5d3',
        message: 'feat(lots): add beverage lot code decoder and expiration alert tracking screen',
        date: '2026-10-22',
      },
      {
        hash: '8a11f60',
        message: 'feat(replenish): implement Scan-to-Order and shelf replenishment list builder',
        date: '2026-10-20',
      },
    ],
    verificationNotes: {
      packageId: APP_PACKAGE_ID,
      targetSdk: APP_TARGET_SDK,
      signingInfo: APP_SIGNING_CHANNEL,
      checksumVerifyCmd: 'sha256sum ScanCount-v1.2.0.apk',
    },
  },
  {
    version: '1.1.0',
    tag: 'v1.1.0',
    buildNumber: '10',
    releaseDate: 'September 2026',
    title: 'Store Locations, Printable Code 128 Barcodes & Variance Reports',
    summary:
      'Introduced multi-location aisle/bin tracking, printable Code 128 location barcode sheets, and interactive inventory valuation and discrepancy reports.',
    apkFilename: 'ScanCount-v1.1.0.apk',
    highlights: {
      features: [
        'Store Locations manager for creating aisles, coolers, bins, and stockroom zones with per-location item breakdowns.',
        'Printable Code 128 barcode label generator for shelf tags and location headers so counters can scan location switches hands-free.',
        'Reports & Analytics hub featuring Inventory Valuation, Discrepancy/Variance analysis, and Activity Audit logs.',
      ],
      posSync: [
        'Flexible CSV column mapper supporting custom POS headers for SKU, UPC, Product Name, Category, Price, Cost, and Expected Qty.',
        'Google Drive one-click cloud export and shareable report generation.',
      ],
      uxScanner: [
        'Synthesized Web Audio API retail barcode laser chirps, unknown-barcode alert buzzers, and numeric keypad click tones.',
        'Location-aware counting session allowing seamless switching between store areas without losing prior counts.',
      ],
    },
    commits: [
      {
        hash: '6f09d2c',
        message: 'feat(locations): add store locations manager and printable Code 128 barcode sheets',
        date: '2026-09-18',
      },
      {
        hash: '2b54e81',
        message: 'feat(reports): add discrepancy variance, valuation, and audit log reports',
        date: '2026-09-15',
      },
    ],
    verificationNotes: {
      packageId: APP_PACKAGE_ID,
      targetSdk: APP_TARGET_SDK,
      signingInfo: APP_SIGNING_CHANNEL,
      checksumVerifyCmd: 'sha256sum ScanCount-v1.1.0.apk',
    },
  },
  {
    version: '1.0.0',
    tag: 'v1.0.0',
    buildNumber: '1',
    releaseDate: 'August 2026',
    title: 'Initial Release — Offline-First Barcode Inventory Counter & Catalog DB',
    summary:
      'First production release of ScanCount featuring IndexedDB offline catalog storage, hardware & camera barcode scanning, rapid numeric keypad entry, and signed Android APK builds.',
    apkFilename: 'ScanCount-v1.0.0.apk',
    highlights: {
      features: [
        'Offline-first IndexedDB product database capable of storing and searching tens of thousands of retail SKUs with zero latency.',
        'Rapid Count Screen with Instant +1 Scan mode and Keypad Quantity entry mode for high-speed physical inventory audits.',
        'Built-in camera barcode scanner (EAN-13, UPC-A, UPC-E, Code 128, Code 39, QR) alongside USB/Bluetooth hardware scanner support.',
      ],
      posSync: [
        'Standard CSV catalog import and inventory count export compatible with Excel, Google Sheets, and retail POS systems.',
      ],
      uxScanner: [
        'Automated GitHub Actions Android APK build pipeline with deterministic release signing for direct Android device installation.',
        'PWA offline service worker caching for reliable operation inside walk-in coolers and stockrooms without Wi-Fi.',
      ],
    },
    commits: [
      {
        hash: '1a00b12',
        message: 'feat(core): initial release of ScanCount offline barcode inventory counter',
        date: '2026-08-25',
      },
    ],
    verificationNotes: {
      packageId: APP_PACKAGE_ID,
      targetSdk: APP_TARGET_SDK,
      signingInfo: APP_SIGNING_CHANNEL,
      checksumVerifyCmd: 'sha256sum ScanCount-v1.0.0.apk',
    },
  },
];

export function formatVersionReleaseNotesMarkdown(entry: ReleaseVersionEntry): string {
  const lines: string[] = [
    `# ScanCount ${entry.tag} (Build #${entry.buildNumber}) — ${entry.title}`,
    `Released: ${entry.releaseDate}`,
    '',
    entry.summary,
    '',
    '## New Features',
    ...entry.highlights.features.map((item) => `- ${item}`),
    '',
    '## POS & Database Sync',
    ...entry.highlights.posSync.map((item) => `- ${item}`),
    '',
    '## UX, Scanner & Hardware',
    ...entry.highlights.uxScanner.map((item) => `- ${item}`),
    '',
    '## Git Commit Log',
    ...entry.commits.map((c) => `- \`${c.hash}\` ${c.message} (${c.date})`),
    '',
    '## APK Build Metadata & Verification',
    `- **APK Filename**: \`${entry.apkFilename}\``,
    `- **Package ID**: \`${entry.verificationNotes.packageId}\``,
    `- **Target Android SDK**: ${entry.verificationNotes.targetSdk}`,
    `- **Signing Channel**: ${entry.verificationNotes.signingInfo}`,
    `- **Verify SHA-256 Checksum**: \`${entry.verificationNotes.checksumVerifyCmd}\``,
    '',
    '## Android Direct Install & Upgrade Guide',
    `1. Download **\`${entry.apkFilename}\`** directly to your Android phone or handheld scanner.`,
    '2. Tap the downloaded APK file in your notification shade or **Files / Downloads** app.',
    '3. Because all builds share the permanent ScanCount release keystore, you can install directly over an existing ScanCount installation without uninstalling or losing your offline IndexedDB catalog.',
  ];
  return lines.join('\n');
}

export function formatAllReleaseNotesMarkdown(): string {
  return RELEASE_NOTES_HISTORY.map((entry) => formatVersionReleaseNotesMarkdown(entry)).join(
    '\n\n---\n\n'
  );
}
