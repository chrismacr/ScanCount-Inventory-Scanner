import React from 'react';
import {
  ClipboardList,
  PackageCheck,
  FolderKanban,
  BarChart3,
  PackagePlus,
  Settings,
  CalendarClock,
  AlertTriangle,
} from 'lucide-react';
import { InventorySession } from '../types/inventory';
import { soundFx } from '../utils/audio';
import { getEffectiveCompanyName } from '../utils/branding';
import {
  loadTrackedBeverageLots,
  getBeverageLotAlertSummary,
} from '../utils/lotDecoder';
import { AppTopBar } from './AppTopBar';

interface MainScreenProps {
  session: InventorySession;
  companyLogo?: string | null;
  companyName?: string | null;
  isDbSaving?: boolean;
  localDbCount?: number;
  onOpenCountScreen: () => void;
  onOpenReceiveStock: () => void;
  onOpenProducts: () => void;
  onOpenReplenishment: () => void;
  onOpenReports: () => void;
  onOpenLotTracker: () => void;
  onOpenInternalPoUpload?: () => void;
  onOpenSettings: () => void;
}

export function MainScreen({
  session,
  companyLogo,
  companyName,
  onOpenCountScreen,
  onOpenReceiveStock,
  onOpenProducts,
  onOpenReplenishment,
  onOpenReports,
  onOpenLotTracker,
  onOpenSettings,
}: MainScreenProps) {
  const effectiveBrandName = getEffectiveCompanyName(companyName);
  const lotAlertSummary = getBeverageLotAlertSummary(loadTrackedBeverageLots());
  const hasUrgentLotAlert =
    lotAlertSummary.expiredCount > 0 || lotAlertSummary.criticalCount > 0;

  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const mainRef = React.useRef<HTMLElement | null>(null);
  const gridRef = React.useRef<HTMLDivElement | null>(null);
  const [fitsViewport, setFitsViewport] = React.useState(true);

  React.useLayoutEffect(() => {
    const checkFit = () => {
      const mainEl = mainRef.current;
      const gridEl = gridRef.current;
      if (!mainEl || !gridEl) return;
      const style = window.getComputedStyle(mainEl);
      const padTop = parseFloat(style.paddingTop) || 0;
      const padBottom = parseFloat(style.paddingBottom) || 0;
      const availableHeight = mainEl.clientHeight - padTop - padBottom;
      const contentFits = gridEl.offsetHeight <= availableHeight + 2;
      setFitsViewport(contentFits);
    };

    checkFit();
    const ro =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(checkFit) : null;
    if (ro) {
      if (containerRef.current) ro.observe(containerRef.current);
      if (mainRef.current) ro.observe(mainRef.current);
      if (gridRef.current) ro.observe(gridRef.current);
    }
    window.addEventListener('resize', checkFit);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', checkFit);
    };
  }, []);

  React.useEffect(() => {
    if (typeof document === 'undefined') return;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    if (fitsViewport) {
      document.body.style.overflow = 'hidden';
      document.documentElement.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
      document.documentElement.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
    };
  }, [fitsViewport]);

  let lowStockCount = 0;
  let hasUrgentLowStock = false;
  for (const item of session.items) {
    const min = item.minStock ?? 0;
    if (min <= 0) continue;
    const hasBeenCounted =
      item.countedQty > 0 || (item.countedQty === 0 && Boolean(item.lastScannedAt));
    const effectiveStock = hasBeenCounted ? item.countedQty : item.expectedQty;
    if (effectiveStock < min) {
      lowStockCount++;
      if (effectiveStock <= 0) {
        hasUrgentLowStock = true;
      }
    }
  }

  return (
    <div
      ref={containerRef}
      className={`relative h-[var(--app-height,100dvh)] max-h-[var(--app-height,100dvh)] bg-slate-950 text-slate-100 flex flex-col justify-between select-none ${
        fitsViewport ? 'overflow-hidden overscroll-none' : 'overflow-y-auto'
      }`}
    >
      {/* Standardized Top Bar */}
      <AppTopBar
        title={effectiveBrandName}
        companyLogo={companyLogo}
        rightAction={
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              onOpenSettings();
            }}
            aria-label="Settings"
            title="Settings"
            className="w-9 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-white border border-slate-600/80 hover:border-sky-300 flex items-center justify-center transition-all cursor-pointer shrink-0 shadow-sm"
          >
            <Settings className="w-4 h-4 text-cyan-300" />
          </button>
        }
      />

      {/* Main Content: 2-Column Square Button Grid */}
      <main
        ref={mainRef}
        className="relative z-10 flex-1 min-h-0 flex flex-col items-center justify-center px-4 sm:px-5 py-2.5 sm:py-4 w-full max-w-md mx-auto"
        style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }}
      >
        <div
          ref={gridRef}
          className="grid grid-cols-2 gap-3 sm:gap-4 w-full"
          style={{
            maxWidth:
              'min(100%, 380px, max(230px, calc((var(--app-height, 100dvh) - 4.75rem - env(safe-area-inset-bottom, 0px)) * 0.48)))',
          }}
        >
          {/* Button 1: Count Inventory */}
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              onOpenCountScreen();
            }}
            className="group aspect-square w-full p-2.5 sm:p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-sm sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2 sm:gap-2.5 transition-all cursor-pointer"
          >
            <ClipboardList className="w-6 h-6 sm:w-8 sm:h-8 text-sky-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
            <span>Count Inventory</span>
          </button>

          {/* Button 2: Receive Stock */}
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              onOpenReceiveStock();
            }}
            className="group aspect-square w-full p-2.5 sm:p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-sm sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2 sm:gap-2.5 transition-all cursor-pointer"
          >
            <PackageCheck className="w-6 h-6 sm:w-8 sm:h-8 text-cyan-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
            <span>Receive Stock</span>
          </button>

          {/* Button 3: Products */}
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              onOpenProducts();
            }}
            className="group relative aspect-square w-full p-2.5 sm:p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-sm sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2 sm:gap-2.5 transition-all cursor-pointer"
          >
            <FolderKanban className="w-6 h-6 sm:w-8 sm:h-8 text-sky-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
            <span>Products</span>
            {lowStockCount > 0 && (
              <span
                className={`absolute bottom-2 left-1/2 -translate-x-1/2 whitespace-nowrap px-1.5 py-0.5 rounded-lg font-mono text-[10px] sm:text-[11px] font-extrabold inline-flex items-center gap-1 border shadow-sm ${
                  hasUrgentLowStock
                    ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                    : 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                }`}
              >
                <AlertTriangle className="w-3 h-3 shrink-0" />
                <span>{lowStockCount} Low</span>
              </span>
            )}
          </button>

          {/* Button 4: Replenishment */}
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              onOpenReplenishment();
            }}
            className="group aspect-square w-full p-2.5 sm:p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-sm sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2 sm:gap-2.5 transition-all cursor-pointer"
          >
            <PackagePlus className="w-6 h-6 sm:w-8 sm:h-8 text-cyan-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
            <span>Replenishment</span>
          </button>

          {/* Button 5: Lot Tracker */}
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              onOpenLotTracker();
            }}
            className="group relative aspect-square w-full p-2.5 sm:p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-sm sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2 sm:gap-2.5 transition-all cursor-pointer"
          >
            <CalendarClock className="w-6 h-6 sm:w-8 sm:h-8 text-cyan-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
            <span>Lot Tracker</span>
            {lotAlertSummary.actionNeededCount > 0 && (
              <span
                className={`absolute bottom-2 left-1/2 -translate-x-1/2 whitespace-nowrap px-1.5 py-0.5 rounded-lg font-mono text-[10px] sm:text-[11px] font-extrabold inline-flex items-center gap-1 border shadow-sm ${
                  hasUrgentLotAlert
                    ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                    : 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                }`}
              >
                <AlertTriangle className="w-3 h-3 shrink-0" />
                <span>
                  {lotAlertSummary.actionNeededCount}{' '}
                  {lotAlertSummary.actionNeededCount === 1 ? 'Alert' : 'Alerts'}
                </span>
              </span>
            )}
          </button>

          {/* Button 7: Reports */}
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              onOpenReports();
            }}
            className="group aspect-square w-full p-2.5 sm:p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-sm sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2 sm:gap-2.5 transition-all cursor-pointer"
          >
            <BarChart3 className="w-6 h-6 sm:w-8 sm:h-8 text-sky-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
            <span>Reports</span>
          </button>
        </div>
      </main>
    </div>
  );
}

