# ScanCount — Release Notes & Version History

All notable changes, MicroBiz Windows POS synchronization improvements, barcode scanner enhancements, and Android APK build notes for **ScanCount** (`com.scancount.app`) are documented in this file.

---

## [v1.2.2] — Day & Night Sales Report, Non-Blocking DBF Sync & Bar/Restaurant At-Cost Transfers

### New Features
- **Sales by Vendor Report (`Reports` → `Sales Report` → `Sales by Vendor`)**: Added a dedicated **Sales by Vendor** report tile and screen inside the **Sales Report** hub with independent Date Range filtering (`All Dates`, `Day (24h)`, `Week (7d)`, `Month (30d)`, `Year (365d)`, and `Custom Range`), a **Vendor filter dropdown** and 1-tap quick vendor chips, Category and Sort filters, SKU/product search, KPI summary cards (Vendors / SKUs Sold, Total Units Sold, Total Revenue, Est. Gross Profit & Margin %), expandable vendor breakdown cards showing every product sold per vendor, and 1-click **CSV** and **PDF** report exports.
- **Product Item Type Field, Settings Item Types Manager & Sales by Item Type Report (`Settings` → `Item Types` & `Reports` → `Sales Report` → `Sales by Item Type`)**: Added a customizable **Item Type** field to products across the Single Product Editor (`ProductEditScreen`), Split Product Editor (`ProductEditor` with batch apply), Product Cards & Product Information Modal, and the Products screen Filter menu. Added a dedicated **Item Types** section in **Settings** to create custom Item Types, inspect assigned products (with 1-click **Open in Products Screen**), and delete any Item Type (clearing it from assigned products), alongside a dedicated **Sales by Item Type** report screen with independent Date Range filtering, KPI summary cards, ranked Item Type revenue breakdown, click-to-expand product lists with inline Item Type assignment, and 1-click **CSV** and **PDF** report exports.
- **Product Cost Changes Report (`Reports` → `Cost Changes`)**: Added a dedicated **Cost Changes** report tile and screen on the Reports hub that lists all products whose unit cost has changed, showing **Previous Cost**, **New Cost**, dollar and percentage change, and clear **UP ▲** / **DOWN ▼** badges. Includes KPI summary cards (Products Changed, Cost Up ▲ count & average increase, Cost Down ▼ count & average decrease, and Net Stock Cost Impact), filter tabs (**All**, **Cost Up ▲**, **Cost Down ▼**), Category/Vendor/Sort filters, direct **Edit** button to update Day/Night selling prices, and 1-click **CSV** and **PDF** report exports.
- **Expired Product Write-Offs & POS Invoice List (Lot Tracking)**: Added a **Write Off** action on every active lot card, a dedicated **Write-Offs** hub tile on the Lot Tracking screen, and a **Written Off** filter in **Lot Reports**. Write off full or partial lot quantities (deducting from tracked lot quantity only), capture unit/case cost and optional reason notes, view pending and total dollar write-off value for POS invoice entry, mark individual or all pending records as **Entered in POS**, restore written-off quantities back to their source lot, and export formatted POS Write-Off Invoice sheets to PDF or CSV.
- **Day & Night Sales Report Screen**: Dedicated screen inside the **Sales Report** hub comparing **Day Sales** (`CUST_NUM = 6`) vs. **Night Sales** (`CUST_NUM = blank` or `7`) with KPI summary cards (Units, Revenue, Profit, Margin %, Share %), product-level comparison table, Date Range / Category / Vendor / Tier filters, and 1-click CSV & PDF exports.
- **Automatic `PRODUCT.DBF` Quantity Sync on New Count**: Starting a new inventory count automatically syncs expected on-hand quantities from the linked `PRODUCT.DBF` source and opens the scanner, with a seamless manual file upload fallback if offline or unlinked.
- **`PO_HI.DBF` Bar/Restaurant At-Cost Sales ($0 Profit)**: Negative-quantity lines in `PO_HI.DBF` used to supply the bar/restaurant are recorded as sales at unit cost (`unitPrice = unitCost`) with **$0.00 gross profit**, accurately tracking transferred units and cost revenue without inflating retail profit margins.

### POS & Database Sync
- **Automatic Cost, Day Price & Night Price Updates on `.DBF` Sync**: Syncing any MicroBiz `.DBF` file (`PRODUCT.DBF`, `INVOICE.DBF`, `TRANS.DBF`, or `PO_HI.DBF` / `POITEM.DBF`) now automatically updates each matched product's **Cost**, **Day Price**, and **Night Price** (`sellingPrice`) in the local catalog and active session whenever a newer positive cost or price is detected, including when `PRODUCT.DBF` runs in quantities-only mode or when a product already had a previous Night Price.
- **Accurate Past-24h (`Day (24h)`) Sales & Complete `.DBF` Tail Sync**: Fixed date-only `.DBF` sales timestamp parsing (`YYYY-MM-DD` in `INVOICE.DBF` and `PO_HI.DBF`) so sales are anchored in local calendar time instead of UTC midnight (`00:00 UTC`), and hardened Google Drive `.DBF` range downloading (`MainActivity.kt`, `server.ts`, and `googleDrive.ts`) to reject truncated 64 KB head-only slices and read all physical records through the end of the file so recent sales within the past 24 hours always appear in the **Day & Night Sales Report** and **Sales Report**.
- **Automatic `.DBF` Sync Pause During Active Counts**: Automatically pauses all `.DBF` syncing (`PRODUCT.DBF`, `INVOICE.DBF`, `PO_HI.DBF`) while an inventory count is in progress (after any initial pre-count `PRODUCT.DBF` quantity sync on new count creation) and resumes once the count is finalized/posted or deleted.
- **Strict Separation of Quantity vs. Sales DBF Sources**: `PRODUCT.DBF` is used strictly for syncing product quantities (`expectedQty`), while `INVOICE.DBF` and `PO_HI.DBF` drive all sales ledger and vendor invoice records.
- **Non-Blocking Time-Sliced `.DBF` Sync Engine**: Asynchronous time-sliced `.DBF` binary decoding and catalog matching (`parseDbfBufferAsync`, `parseMicroBizBufferOrCsvAsync`, `parseMicroBizSalesBufferOrCsvAsync`, `parseMicroBizPurchaseOrderFilesAsync`) yield to the main UI thread every ~10ms so syncing 15,000+ rows never pauses scrolling, animations, or scanner input.
- **$O(1)$ Header Caching & Incremental Storage**: Added `WeakMap` column header index caching, $O(1)$ PO line deduplication maps, zero-allocation ISO-8601 timestamp sorting, dirty-checked catalog updates, and incremental IndexedDB writes with debounced `localStorage` mirroring.

### UX, Scanner & Hardware
- **Multi-Format `L` + 5-Digit & `L` + 6-Digit Lot Code Support (`Lot Tracking` → `New Lot`)**: Upgraded the beverage lot decoder to handle all 5-digit and 6-digit `L`-prefixed lot formats—including `L + YYDDD` (+ Line), `L + YDDD + 1/2-Digit Line` (e.g., `L61451`, `L614501`), Reversed Julian `L + DDDYY` (+ Line), 6-digit Calendar `L`-codes (`L + MMDDYY`, `L + YYMMDD`, `L + DDMMYY`), 5-digit `L + MMDDY`, and November Month-Letter `L`-codes—using date plausibility scoring to select the modern production/best-by date automatically. Added an inline decoded format breakdown with 1-tap alternative interpretation pills when a 5/6-digit code matches multiple conventions, and updated the New Lot barcode scanner to automatically route scanned `L`-codes into Step 3 (Lot Code).
- **Simplified Left-Aligned Sold Badge on Product Cards**: Updated the **Sold** badge on product cards to show only the amount sold (`Sold: {amount}`) without the `u` suffix or daily velocity (`(/day)`), keeping it left-justified on the bottom left of each product card.
- **Auto-Hide In-App Keyboard on Search Selection**: Automatically hides the in-app on-screen keyboard (`BluetoothSoftKeyboard`) after choosing an item from any product search drop-down across the Count, Shelf Replenishment, Scan-to-Order, Receive Stock, Lot Tracker, and Case Repack screens.
- **PDF Count Export Filename Preservation**: Fixed PDF count exports saving as `"<Company Name> Inventory Export"` (e.g., `"Tropical Cold Beer and Liquor Inventory Export"`) on Android and in PDF/print dialogs by passing the exact export filename (`safeName`) into native Android Share Sheet intents (`EXTRA_SUBJECT` / `EXTRA_TITLE` / `ClipData`), Capacitor/Web Share API calls, `jsPDF` document `/Title` metadata, and print-to-PDF document titles.
- **Finalized Count Persistence Across Android App Restarts**: Fixed finalized (`Posted`) counts reverting to in-progress after closing and reopening the Android app by compacting and rehydrating `postedItems` in `localStorage` (preventing `QuotaExceededError` on large catalogs), prioritizing finalized session state over stale pre-finalized `localStorage` snapshots during boot reconciliation (`reconcileSessionsWithIndexedDb`), clearing `locationCounts` and `lastScannedAt` in the local catalog database upon finalization, and purging stale hidden active-session backups when finalizing.
- **Instant Count-to-Scan Turnaround**: Reduced latency between confirming a quantity and scanning the next product to near-zero (<1 ms) by indexing session barcodes/IDs in $O(1)$ hash maps, updating only the single counted product in IndexedDB with debounced `localStorage` mirroring, caching saved locations in memory, debouncing live search suggestions during rapid hardware scanner bursts, and removing the 50 ms post-confirm scanner focus delay.
- **Trends & Breakdown Expandable Item List & Day/Month Bar Toggle**: Clicking on any Category or Vendor row in the **Trends & Breakdown** screen now expands an inline ranked list of all items sold in that category or vendor while keeping all category and vendor rows visible, and tapping an isolated day or month bar a second time deselects that day or month and restores the previous timeframe.
- **Independent Per-Page Sales Date Range Filters & Sales Screen Tap Protection**: Added the full Date Range selector (`All Dates`, `Day (24h)`, `Week (7d)`, `Month (30d)`, `Year (365d)`, and `Custom Range`) onto the **Top Selling Items** and **Transaction Log** screens, made each sales page maintain its own independent date range selection, and disabled product editor tap triggers across all sales screens (`Day & Night Sales`, `Sales by Item Type`, `Top Selling Items`, `Transaction Log`, `Sales Forecasting`, and `Sales Dashboard`).
- **Products Screen Vendor, Item Type & New/Unplanned Filters**: Added **Vendor** and **Item Type** filter dropdowns (with per-group SKU counts and unassigned filter options) and a **New / Unplanned** filter button inside the Products screen Filter menu alongside Category, Location, ABC Tier, and Under Min filters, and removed the Lot Decoder button from the Products screen toolbar.
- **Reliable Top Bar Visibility (`AppTopBar`)**: Fixed top bar scroll tracking so inner scroll containers (tables, modals, dropdowns) and screen transitions never hide the header, and any upward scroll or content filter shrink immediately brings the top bar back into view.
- **Child Location Sales Floor Inheritance**: Child and descendant locations across all hierarchy levels automatically inherit the `Sales Floor` property from their parent location when created, loaded, edited, or toggled.
- **Minimal Count Screen Location Bar**: Simplified the Count screen location bar to display just the location pin icon by default and only show a location name when a location barcode is scanned (colored green when the scanned location is a Sales Floor location, with the separate `Sales Floor` badge removed), and removed the location row under the item name on the Count screen.
- **Streamlined Sales Report Navigation**: Consolidated the **Day & Night Sales** button inside the **Sales Report** screen and cleaned up the Category Management **Active Categories** header onto a single line.

---

## [v1.2.1] — Auto-Reorder Suggestions, MicroBiz Sales Velocity Dashboard & Tactile Ergonomics

### New Features
- **Auto-Reorder Suggestions**: Analyzes the difference between expected inventory levels and recent daily sales velocity from MicroBiz data to flag **Critical (Stockout)**, **Urgent (<3d supply)**, and **Reorder Soon** items.
- **Interactive Supply & Safety Stock Sliders**: Adjust **Target Days of Supply** (3–60 days) and **Safety Stock Buffer** (0–50%) with live recalculation of recommended order quantities and total restock cost.
- **MicroBiz Sales Velocity Dashboard**: Visualizes 14-day daily revenue trend bars, category sales breakdown, top-selling products leaderboard, and recent sync batch logs.
- **Direct Scan-to-Order Queueing**: Send selected reorder recommendations straight into the **Scan to Order / Replenishment** workflow with 1 click.

### POS & Database Sync
- **Dual-Mode MicroBiz Windows Sales Sync**: Supports both `PRODUCT.DBF` stock delta calculation (`Previous On-Hand − New On-Hand = Sold`) and explicit `TRANS.DBF` / CSV sales transaction logs.
- **Dropbox Cloud Sync for `PRODUCT.DBF`**: Pull `PRODUCT.DBF` and `TRANS.DBF` files directly from a shared Dropbox link without USB cables.
- **Vendor-Grouped Purchase Order CSV Export**: Export recommended restock items grouped by vendor with SKU, UPC, current stock, expected stock, daily velocity, suggested order qty, unit cost, and extended cost.

### UX, Scanner & Hardware
- **Count Screen Haptic Feedback**: Web Vibration API tactile feedback for barcode scan hits, unknown item alerts, `+1`/`-1` adjustments, and keypad confirmations.
- **Settings Sub-Screen Scroll Ergonomics**: Opening or returning from any Settings sub-screen automatically positions the viewport at the top of the screen.
- **Main & Reports Hub Shortcuts**: Quick-launch cards for Sales & Auto-Reorder added to both the Main Screen and Reports Hub.

---

## [v1.2.0] — MicroBiz Windows DBF Integration, Lot Expiration Decoder & Replenishment POs

### New Features
- **Beverage Lot & Expiration Tracker**: Built-in Julian and production-code decoders for beverage manufacturers with expiration status filtering.
- **Scan-to-Order & Shelf Replenishment**: Rapidly scan shelf tags on the sales floor to build vendor restock lists and export Purchase Orders.
- **Receive Stock Workflow**: Dedicated receiving screen to scan incoming vendor deliveries and increment local catalog stock.

### POS & Database Sync
- **Native Binary `PRODUCT.DBF` Parser & Exporter**: In-browser dBASE III/IV reader and writer preserving MicroBiz Windows field structures.
- **Expected Quantity Reconciliation**: Upload POS on-hand quantities to compare against physical floor counts.

### UX, Scanner & Hardware
- **Database Safety & Reset Protections**: Offline JSON backup/restore modal and separated Catalog Purge vs. Count Reset confirmation screens.
- **Custom Store Branding**: Configure company name, business address, default counter name, and custom offline logo across reports.

---

## [v1.1.0] — Store Locations, Printable Code 128 Barcodes & Variance Reports

### New Features
- **Store Locations Manager**: Create and manage store aisles, coolers, bins, and stockroom zones with per-location item counts.
- **Printable Code 128 Location Barcodes**: Generate and print scannable location barcode sheets for hands-free zone switching.
- **Reports & Analytics Hub**: Inventory Valuation, Discrepancy/Variance analysis, and Activity Audit logs.

### POS & Database Sync
- **Flexible CSV Column Mapper**: Map custom spreadsheet headers for SKU, UPC, Name, Category, Price, Cost, and Expected Qty.
- **Google Drive Cloud Export**: Save inventory count spreadsheets directly to Google Drive.

### UX, Scanner & Hardware
- **Synthesized Scanner Audio**: Web Audio API barcode scan chirps, unknown-item buzzers, and keypad clicks.
- **Location-Aware Counting**: Switch active counting locations on the fly while preserving item-by-location tallies.

---

## [v1.0.0] — Initial Release: Offline-First Barcode Inventory Counter & Catalog DB

### New Features
- **Offline IndexedDB Product Catalog**: High-speed local database storing thousands of SKUs offline.
- **Dual Counting Modes**: Instant `+1` Barcode Scan mode and numeric Keypad Quantity mode.
- **Camera & Hardware Barcode Scanning**: Built-in camera barcode reader (UPC-A, UPC-E, EAN-13, Code 128, Code 39, QR) plus USB/Bluetooth laser scanner support.

### POS & Database Sync
- **Standard CSV Import & Export**: Import master product catalogs and export finalized physical counts.

### UX, Scanner & Hardware
- **Automated Signed Android APK Builds**: GitHub Actions CI/CD workflow compiling deterministic PKCS12-signed APKs for Android 7.0–15 (`API 24–34`).
- **PWA Offline Service Worker**: Full offline reliability inside coolers, basements, and stockrooms.
