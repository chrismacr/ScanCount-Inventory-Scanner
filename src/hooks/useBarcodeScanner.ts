import { useEffect, useRef } from 'react';

interface UseBarcodeScannerProps {
  onScan: (barcode: string) => void;
  enabled?: boolean;
  minChars?: number;
  maxDelayMs?: number; // threshold between keystrokes to detect hardware scanner vs human typing
}

/**
 * Hook to listen for hardware barcode scanners (USB/Bluetooth HID keyboard wedges).
 * Also buffers rapid keystrokes globally when enabled.
 */
export function useBarcodeScanner({
  onScan,
  enabled = true,
  minChars = 3,
  maxDelayMs = 150,
}: UseBarcodeScannerProps) {
  const bufferRef = useRef<string>('');
  const lastTimeRef = useRef<number>(0);
  const clearTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled) {
      bufferRef.current = '';
      return;
    }

    const resetBuffer = () => {
      bufferRef.current = '';
      if (clearTimerRef.current !== null) {
        window.clearTimeout(clearTimerRef.current);
        clearTimerRef.current = null;
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't intercept if user is typing inside an explicit input or textarea UNLESS it's our designated scanner input
      const target = e.target as HTMLElement | null;
      const isInput = Boolean(
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      );
      const isDesignatedScannerInput = target?.getAttribute('data-scanner-input') === 'true';

      const now = Date.now();
      const timeDiff = now - lastTimeRef.current;
      lastTimeRef.current = now;

      if (e.key === 'Enter' || e.key === 'Tab') {
        // If Enter or Tab is pressed, check if we accumulated a scanner payload
        const barcode = bufferRef.current.trim();
        resetBuffer();

        if (barcode.length >= minChars) {
          e.preventDefault();
          e.stopPropagation();
          onScan(barcode);
          return;
        }

        // If inside designated scanner input, allow submission of the input's current value
        if (e.key === 'Enter' && isDesignatedScannerInput && target && 'value' in target) {
          const val = String((target as HTMLInputElement).value).trim();
          if (val.length >= minChars) {
            e.preventDefault();
            e.stopPropagation();
            onScan(val);
          }
        }
        return;
      }

      // Ignore modifiers
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      // Only printable single characters
      if (e.key.length === 1) {
        // If typing on a standard non-scanner form field (like a modal text input or numeric input), ignore
        if (isInput && !isDesignatedScannerInput) {
          resetBuffer();
          return;
        }

        // When no input is focused (e.g. after tapping the touch NumberPad), prevent printable scanner keys
        // from interacting with focused buttons or browser shortcuts
        if (!isInput) {
          e.preventDefault();
          e.stopPropagation();
        }

        // If keystroke took too long, start a fresh scan buffer
        if (timeDiff > maxDelayMs && bufferRef.current.length > 0) {
          bufferRef.current = '';
        }

        bufferRef.current += e.key;

        if (clearTimerRef.current !== null) {
          window.clearTimeout(clearTimerRef.current);
        }
        clearTimerRef.current = window.setTimeout(() => {
          bufferRef.current = '';
          clearTimerRef.current = null;
        }, Math.max(400, maxDelayMs * 3));
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      resetBuffer();
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onScan, enabled, minChars, maxDelayMs]);
}
