import { useEffect, useRef } from 'react';
import { soundFx } from './audio';

interface BackHandlerEntry {
  id: number;
  onBack: () => void;
}

declare global {
  interface Window {
    __handleScanCountHardwareBack?: () => boolean;
  }
}

let nextHandlerId = 1;
const backHandlerStack: BackHandlerEntry[] = [];
let listenersInitialized = false;
let suppressNextPopState = false;
let lastBackHandledTimestamp = 0;

function ensureHistoryGuard(): void {
  if (typeof window === 'undefined') return;
  try {
    if (!window.history.state || !window.history.state.__scanCountBackGuard) {
      window.history.pushState({ __scanCountBackGuard: true, ts: Date.now() }, '');
    }
  } catch {
    // Ignore history API restrictions in sandboxed environments
  }
}

function triggerTopBackHandler(): boolean {
  const now = Date.now();
  // Debounce rapid duplicate events (e.g. simultaneous hardware backbutton + popstate)
  if (now - lastBackHandledTimestamp < 120) {
    return true;
  }

  if (backHandlerStack.length > 0) {
    lastBackHandledTimestamp = now;
    const topEntry = backHandlerStack[backHandlerStack.length - 1];
    soundFx.playKeyClick();
    topEntry.onBack();
    return true;
  }

  return false;
}

function initGlobalBackListeners(): void {
  if (listenersInitialized || typeof window === 'undefined') return;
  listenersInitialized = true;

  // Push initial history guard so even at root MainScreen the browser back button does not exit the app
  ensureHistoryGuard();

  window.__handleScanCountHardwareBack = () => {
    triggerTopBackHandler();
    ensureHistoryGuard();
    return true;
  };

  window.addEventListener('popstate', () => {
    if (suppressNextPopState) {
      suppressNextPopState = false;
      ensureHistoryGuard();
      return;
    }

    triggerTopBackHandler();

    // Immediately restore the history guard so subsequent back presses never exit the app/tab
    ensureHistoryGuard();
  });

  document.addEventListener('backbutton', (e: Event) => {
    e.preventDefault();
    triggerTopBackHandler();
    ensureHistoryGuard();
  });
}

/**
 * Registers a back handler onto the global LIFO back stack while `enabled` is true.
 * Only the topmost active handler is invoked when the user presses the phone or browser Back button.
 */
export function useBackHandler(enabled: boolean, onBack?: () => void): void {
  const onBackRef = useRef(onBack);
  useEffect(() => {
    onBackRef.current = onBack;
  }, [onBack]);

  useEffect(() => {
    initGlobalBackListeners();

    if (!enabled || !onBackRef.current) return;

    ensureHistoryGuard();

    const id = nextHandlerId++;
    const entry: BackHandlerEntry = {
      id,
      onBack: () => {
        if (onBackRef.current) {
          onBackRef.current();
        }
      },
    };

    backHandlerStack.push(entry);

    return () => {
      const idx = backHandlerStack.findIndex((item) => item.id === id);
      if (idx !== -1) {
        backHandlerStack.splice(idx, 1);
      }
    };
  }, [enabled]);
}
