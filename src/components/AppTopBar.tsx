import React from 'react';
import { ArrowLeft } from 'lucide-react';
import { DEFAULT_LOGO_URL } from '../utils/branding';
import { soundFx } from '../utils/audio';
import { useBackHandler } from '../utils/backNavigation';

export interface AppTopBarProps {
  title: string;
  companyLogo?: string | null;
  onBack?: () => void;
  backLabel?: string;
  badge?: React.ReactNode;
  rightAction?: React.ReactNode;
  maxWidthClass?: string;
}

export function AppTopBar({
  title,
  companyLogo,
  onBack,
  backLabel = 'Back',
  badge,
  rightAction,
  maxWidthClass = 'max-w-7xl',
}: AppTopBarProps) {
  useBackHandler(Boolean(onBack), onBack);

  const [isVisible, setIsVisible] = React.useState(true);
  const lastScrollYRef = React.useRef(0);
  const scrollAnchorYRef = React.useRef(0);
  const mountTimeRef = React.useRef(0);

  React.useLayoutEffect(() => {
    setIsVisible(true);
    mountTimeRef.current = Date.now();
    if (typeof window !== 'undefined') {
      const y =
        window.scrollY ??
        window.pageYOffset ??
        document.documentElement.scrollTop ??
        document.body.scrollTop ??
        0;
      lastScrollYRef.current = Math.max(0, y);
      scrollAnchorYRef.current = Math.max(0, y);
    }
  }, [title, backLabel, Boolean(onBack)]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;

    const getWindowScrollY = () =>
      Math.max(
        0,
        window.scrollY ??
          window.pageYOffset ??
          document.documentElement.scrollTop ??
          document.body.scrollTop ??
          0
      );

    const isPageScrollable = () =>
      document.documentElement.scrollHeight > window.innerHeight + 64;

    const handleScroll = (e: Event) => {
      const target = e.target;
      // Ignore scroll events from inner scrollable elements (tables, modals, dropdowns)
      if (
        target &&
        target !== document &&
        target !== window &&
        target !== document.documentElement &&
        target !== document.body
      ) {
        return;
      }

      const currentY = getWindowScrollY();
      const prevY = lastScrollYRef.current;
      const delta = currentY - prevY;

      if (currentY <= 40 || !isPageScrollable()) {
        setIsVisible(true);
        scrollAnchorYRef.current = currentY;
      } else if (delta < 0) {
        // Any upward scroll immediately brings the top bar back into view
        setIsVisible(true);
        scrollAnchorYRef.current = currentY;
      } else if (
        delta > 0 &&
        currentY > 56 &&
        currentY - scrollAnchorYRef.current > 16 &&
        Date.now() - mountTimeRef.current > 250
      ) {
        setIsVisible(false);
      }

      lastScrollYRef.current = currentY;
    };

    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY < 0 || getWindowScrollY() <= 40) {
        setIsVisible(true);
        scrollAnchorYRef.current = getWindowScrollY();
      }
    };

    const checkViewportFit = () => {
      const currentY = getWindowScrollY();
      if (currentY <= 40 || !isPageScrollable()) {
        setIsVisible(true);
        lastScrollYRef.current = currentY;
        scrollAnchorYRef.current = currentY;
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('wheel', handleWheel, { passive: true });
    window.addEventListener('resize', checkViewportFit, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && document.body) {
      resizeObserver = new ResizeObserver(checkViewportFit);
      resizeObserver.observe(document.body);
    }

    return () => {
      window.removeEventListener('scroll', handleScroll);
      window.removeEventListener('wheel', handleWheel);
      window.removeEventListener('resize', checkViewportFit);
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
    };
  }, []);

  return (
    <header
      className={`sticky top-0 z-40 border-b border-slate-700/80 bg-slate-900/95 backdrop-blur-md shadow-sm px-3.5 sm:px-6 pt-1 pb-1.5 w-full shrink-0 transition-transform duration-200 ease-out ${
        isVisible ? 'translate-y-0' : '-translate-y-full pointer-events-none'
      }`}
    >
      <div className={`${maxWidthClass} mx-auto flex items-center justify-between gap-3 min-h-[2.25rem]`}>
        {/* Left: Back arrow (when needed), Logo, and Title */}
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
          {onBack && (
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                onBack();
              }}
              aria-label={backLabel}
              title={backLabel}
              className="w-9 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-white border border-slate-600/80 hover:border-sky-300 flex items-center justify-center transition-all cursor-pointer shrink-0 shadow-sm"
            >
              <ArrowLeft className="w-4 h-4 text-sky-300" />
            </button>
          )}

          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <img
              src={companyLogo || DEFAULT_LOGO_URL}
              onError={(e) => {
                e.currentTarget.onerror = null;
                e.currentTarget.src = DEFAULT_LOGO_URL;
              }}
              alt="Logo"
              referrerPolicy="no-referrer"
              className="w-7 h-7 rounded-xl object-contain bg-slate-800/80 p-0.5 border border-slate-600/70 shrink-0"
            />
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <h1 className="font-extrabold text-sm sm:text-base tracking-tight text-white truncate">
                {title}
              </h1>
              {badge}
            </div>
          </div>
        </div>

        {/* Right: Save Icon on Edit screen (empty on other screens) */}
        <div className="flex items-center gap-2 shrink-0">
          {rightAction}
        </div>
      </div>
    </header>
  );
}
