import React, {
  createContext,
  useContext,
  useState,
  useRef,
  useEffect,
  useCallback,
} from 'react';
import {
  Keyboard,
  X,
  Delete,
  CornerDownLeft,
  ArrowBigUp,
  Space,
} from 'lucide-react';
import { soundFx } from '../utils/audio';
import { useBackHandler } from '../utils/backNavigation';

interface OpenKeyboardOptions {
  inputElement?: HTMLInputElement | HTMLTextAreaElement | null;
  label?: string;
  placeholder?: string;
  initialValue?: string;
  onValueChange?: (nextValue: string) => void;
  onSubmit?: (finalValue: string) => void;
  tryNativeAndroidIme?: boolean;
}

interface BluetoothKeyboardContextValue {
  isOpen: boolean;
  openKeyboard: (options?: OpenKeyboardOptions) => void;
  closeKeyboard: () => void;
  triggerNativeSoftKeyboard: (
    targetInput?: HTMLInputElement | HTMLTextAreaElement | null
  ) => boolean;
  openAndroidHardKeyboardSettings: () => boolean;
}

const BluetoothKeyboardContext = createContext<BluetoothKeyboardContextValue>({
  isOpen: false,
  openKeyboard: () => {},
  closeKeyboard: () => {},
  triggerNativeSoftKeyboard: () => false,
  openAndroidHardKeyboardSettings: () => false,
});

export function useBluetoothKeyboard() {
  return useContext(BluetoothKeyboardContext);
}

/**
 * Updates a controlled React <input> or <textarea> element in the DOM so React's
 * synthetic onChange handler fires exactly as if the user typed on a native keyboard.
 */
function setReactInputValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string
) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (nativeSetter) {
    nativeSetter.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  const inputEvent = new Event('input', { bubbles: true });
  el.dispatchEvent(inputEvent);
}

/**
 * Triggers form submission or Enter keydown on a target input element.
 */
function triggerReactInputSubmit(el: HTMLInputElement | HTMLTextAreaElement) {
  const enterDown = new KeyboardEvent('keydown', {
    key: 'Enter',
    code: 'Enter',
    keyCode: 13,
    which: 13,
    bubbles: true,
    cancelable: true,
  });
  const notCancelled = el.dispatchEvent(enterDown);
  if (notCancelled && el.form) {
    if (typeof el.form.requestSubmit === 'function') {
      el.form.requestSubmit();
    } else {
      el.form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    }
  }
}

const NUMBER_ROW = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
const QWERTY_ROW_1 = ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'];
const QWERTY_ROW_2 = ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'];
const QWERTY_ROW_3 = ['z', 'x', 'c', 'v', 'b', 'n', 'm'];
const SYMBOL_ROW = ['-', '_', '/', '.', '#', '@', '&', '+', '(', ')'];

export function BluetoothSoftKeyboardProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [isShift, setIsShift] = useState<boolean>(false);
  const [showSymbols, setShowSymbols] = useState<boolean>(false);
  const [currentValue, setCurrentValue] = useState<string>('');
  const [activeLabel, setActiveLabel] = useState<string>('On-Screen Keyboard');
  const [activePlaceholder, setActivePlaceholder] = useState<string>(
    'Type barcode, SKU, or search text...'
  );

  const targetInputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(
    null
  );
  const onValueChangeRef = useRef<((val: string) => void) | undefined>(
    undefined
  );
  const onSubmitRef = useRef<((val: string) => void) | undefined>(undefined);
  const lastFocusedInputRef = useRef<
    HTMLInputElement | HTMLTextAreaElement | null
  >(null);

  // Track the most recently focused text/search input across the app
  useEffect(() => {
    const handleFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement
      ) {
        const type = (target.getAttribute('type') || 'text').toLowerCase();
        if (
          type === 'text' ||
          type === 'search' ||
          type === 'tel' ||
          type === 'number' ||
          type === 'url' ||
          type === 'email'
        ) {
          lastFocusedInputRef.current = target;
          if (isOpen && targetInputRef.current === target) {
            setCurrentValue(target.value || '');
          }
        }
      }
    };

    const handleInput = (e: Event) => {
      if (isOpen && e.target === targetInputRef.current && targetInputRef.current) {
        setCurrentValue(targetInputRef.current.value || '');
      }
    };

    window.addEventListener('focusin', handleFocusIn, true);
    window.addEventListener('input', handleInput, true);
    return () => {
      window.removeEventListener('focusin', handleFocusIn, true);
      window.removeEventListener('input', handleInput, true);
    };
  }, [isOpen]);

  const prevInputModeRef = useRef<string | null>(null);

  const restoreTargetInputMode = useCallback(() => {
    const el = targetInputRef.current;
    if (!el) return;
    if (prevInputModeRef.current === null) {
      el.removeAttribute('inputmode');
    } else {
      el.setAttribute('inputmode', prevInputModeRef.current);
    }
    prevInputModeRef.current = null;
  }, []);

  const closeKeyboard = useCallback(() => {
    restoreTargetInputMode();
    setIsOpen(false);
  }, [restoreTargetInputMode]);

  useBackHandler(isOpen, closeKeyboard);

  const triggerNativeSoftKeyboard = useCallback(
    (_targetInput?: HTMLInputElement | HTMLTextAreaElement | null): boolean => {
      return false;
    },
    []
  );

  const openAndroidHardKeyboardSettings = useCallback((): boolean => {
    const androidBridge = (window as any).AndroidExporter;
    if (
      androidBridge &&
      typeof androidBridge.openPhysicalKeyboardSettings === 'function'
    ) {
      try {
        androidBridge.openPhysicalKeyboardSettings();
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }, []);

  const openKeyboard = useCallback(
    (options?: OpenKeyboardOptions) => {
      soundFx.playKeyClick();
      restoreTargetInputMode();

      const resolvedInput =
        options?.inputElement || lastFocusedInputRef.current || null;
      targetInputRef.current = resolvedInput;
      onValueChangeRef.current = options?.onValueChange;
      onSubmitRef.current = options?.onSubmit;

      if (resolvedInput) {
        prevInputModeRef.current = resolvedInput.getAttribute('inputmode');
        resolvedInput.setAttribute('inputmode', 'none');
        try {
          resolvedInput.blur();
        } catch {
          // Ignore blur errors
        }
      }
      if (
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body
      ) {
        try {
          document.activeElement.blur();
        } catch {
          // Ignore blur errors
        }
      }

      const startVal =
        options?.initialValue !== undefined
          ? options.initialValue
          : resolvedInput
          ? resolvedInput.value
          : '';
      setCurrentValue(startVal);
      setActiveLabel(
        options?.label ||
          resolvedInput?.getAttribute('aria-label') ||
          'In-App Keyboard'
      );
      setActivePlaceholder(
        options?.placeholder ||
          resolvedInput?.getAttribute('placeholder') ||
          'Type barcode, SKU, or product name...'
      );

      setIsOpen(true);
    },
    [restoreTargetInputMode]
  );

  const applyNextValue = useCallback((nextVal: string) => {
    setCurrentValue(nextVal);
    if (onValueChangeRef.current) {
      onValueChangeRef.current(nextVal);
    }
    const el = targetInputRef.current;
    if (el) {
      setReactInputValue(el, nextVal);
    }
  }, []);

  const handleKeyPress = (char: string) => {
    soundFx.playKeyClick();
    const outChar = isShift ? char.toUpperCase() : char;
    applyNextValue(currentValue + outChar);
  };

  const handleBackspace = () => {
    soundFx.playKeyClick();
    if (!currentValue) return;
    applyNextValue(currentValue.slice(0, -1));
  };

  const handleClear = () => {
    soundFx.playKeyClick();
    applyNextValue('');
  };

  const handleSubmit = () => {
    soundFx.playCountConfirmed();
    const finalVal = currentValue;
    restoreTargetInputMode();
    if (onSubmitRef.current) {
      onSubmitRef.current(finalVal);
    } else if (targetInputRef.current) {
      triggerReactInputSubmit(targetInputRef.current);
    }
    setIsOpen(false);
  };

  return (
    <BluetoothKeyboardContext.Provider
      value={{
        isOpen,
        openKeyboard,
        closeKeyboard,
        triggerNativeSoftKeyboard,
        openAndroidHardKeyboardSettings,
      }}
    >
      {children}

      {isOpen && (
        <div
          className="fixed inset-x-0 bottom-0 z-[90] bg-slate-950/98 border-t-2 border-amber-500/60 shadow-[0_-12px_40px_rgba(0,0,0,0.75)] backdrop-blur-md select-none animate-in slide-in-from-bottom-4 duration-150"
          style={{
            paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))',
          }}
        >
          <div className="max-w-2xl mx-auto px-1.5 sm:px-3 pt-2.5 pb-1.5 space-y-2">
            {/* Top Bar: Live Input Preview + Close */}
            <div className="flex items-center justify-between gap-2 px-0.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <Keyboard className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="text-xs font-mono font-bold uppercase tracking-wider text-amber-300 truncate">
                  {activeLabel}
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    closeKeyboard();
                  }}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white border border-slate-700 text-xs font-bold flex items-center gap-1 cursor-pointer touch-manipulation"
                  title="Hide keyboard"
                >
                  <X className="w-4 h-4" />
                  <span>Hide</span>
                </button>
              </div>
            </div>

            {/* Number Row (Always visible for fast SKU & barcode entry) */}
            <div className="grid grid-cols-10 gap-1.5">
              {NUMBER_ROW.map((num) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => handleKeyPress(num)}
                  className="h-12 sm:h-14 rounded-xl bg-slate-900 hover:bg-slate-800 active:bg-amber-500 active:text-slate-950 border border-slate-700/80 font-mono text-base sm:text-lg font-extrabold text-amber-300 flex items-center justify-center cursor-pointer transition-colors touch-manipulation"
                >
                  {num}
                </button>
              ))}
            </div>

            {/* Symbol Row (Optional toggle) */}
            {showSymbols && (
              <div className="grid grid-cols-10 gap-1.5">
                {SYMBOL_ROW.map((sym) => (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => handleKeyPress(sym)}
                    className="h-12 sm:h-14 rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-amber-500 active:text-slate-950 border border-slate-600 font-mono text-base sm:text-lg font-bold text-sky-300 flex items-center justify-center cursor-pointer transition-colors touch-manipulation"
                  >
                    {sym}
                  </button>
                ))}
              </div>
            )}

            {/* QWERTY Row 1 */}
            <div className="grid grid-cols-10 gap-1.5">
              {QWERTY_ROW_1.map((ch) => (
                <button
                  key={ch}
                  type="button"
                  onClick={() => handleKeyPress(ch)}
                  className="h-12 sm:h-14 rounded-xl bg-slate-800/90 hover:bg-slate-700 active:bg-amber-500 active:text-slate-950 border border-slate-700/80 font-sans text-base sm:text-lg font-bold text-white flex items-center justify-center cursor-pointer transition-colors touch-manipulation"
                >
                  {isShift ? ch.toUpperCase() : ch}
                </button>
              ))}
            </div>

            {/* QWERTY Row 2 */}
            <div className="grid grid-cols-9 gap-1.5 px-2.5 sm:px-4">
              {QWERTY_ROW_2.map((ch) => (
                <button
                  key={ch}
                  type="button"
                  onClick={() => handleKeyPress(ch)}
                  className="h-12 sm:h-14 rounded-xl bg-slate-800/90 hover:bg-slate-700 active:bg-amber-500 active:text-slate-950 border border-slate-700/80 font-sans text-base sm:text-lg font-bold text-white flex items-center justify-center cursor-pointer transition-colors touch-manipulation"
                >
                  {isShift ? ch.toUpperCase() : ch}
                </button>
              ))}
            </div>

            {/* QWERTY Row 3: Shift + Z-M + Backspace */}
            <div className="grid grid-cols-10 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setIsShift((s) => !s);
                }}
                className={`col-span-1 h-12 sm:h-14 rounded-xl border font-bold text-sm flex items-center justify-center cursor-pointer transition-colors touch-manipulation ${
                  isShift
                    ? 'bg-amber-500 text-slate-950 border-amber-400'
                    : 'bg-slate-900 hover:bg-slate-800 text-slate-300 border-slate-700'
                }`}
                title="Toggle Uppercase / Shift"
              >
                <ArrowBigUp className="w-5 h-5" />
              </button>

              {QWERTY_ROW_3.map((ch) => (
                <button
                  key={ch}
                  type="button"
                  onClick={() => handleKeyPress(ch)}
                  className="h-12 sm:h-14 rounded-xl bg-slate-800/90 hover:bg-slate-700 active:bg-amber-500 active:text-slate-950 border border-slate-700/80 font-sans text-base sm:text-lg font-bold text-white flex items-center justify-center cursor-pointer transition-colors touch-manipulation"
                >
                  {isShift ? ch.toUpperCase() : ch}
                </button>
              ))}

              <button
                type="button"
                onClick={handleBackspace}
                className="col-span-2 h-12 sm:h-14 rounded-xl bg-slate-900 hover:bg-rose-500/20 active:bg-rose-500 active:text-white border border-slate-700 text-rose-300 font-bold text-sm flex items-center justify-center gap-1 cursor-pointer transition-colors touch-manipulation"
                title="Backspace"
              >
                <Delete className="w-5 h-5" />
              </button>
            </div>

            {/* Bottom Row: Symbols, Dash, Spacebar, Period, Enter / Search */}
            <div className="grid grid-cols-10 gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setShowSymbols((s) => !s);
                }}
                className={`col-span-2 h-12 sm:h-14 rounded-xl border font-mono text-sm font-extrabold flex items-center justify-center cursor-pointer transition-colors touch-manipulation ${
                  showSymbols
                    ? 'bg-sky-500/25 border-sky-400 text-sky-300'
                    : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300'
                }`}
              >
                #+=
              </button>

              <button
                type="button"
                onClick={() => handleKeyPress('-')}
                className="col-span-1 h-12 sm:h-14 rounded-xl bg-slate-900 hover:bg-slate-800 active:bg-amber-500 active:text-slate-950 border border-slate-700 font-mono text-base sm:text-lg font-bold text-slate-200 flex items-center justify-center cursor-pointer touch-manipulation"
              >
                -
              </button>

              <button
                type="button"
                onClick={() => handleKeyPress(' ')}
                className="col-span-4 h-12 sm:h-14 rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-amber-500 active:text-slate-950 border border-slate-700 text-sm font-bold text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer touch-manipulation"
              >
                <Space className="w-5 h-5" />
                <span>Space</span>
              </button>

              <button
                type="button"
                onClick={() => handleKeyPress('.')}
                className="col-span-1 h-12 sm:h-14 rounded-xl bg-slate-900 hover:bg-slate-800 active:bg-amber-500 active:text-slate-950 border border-slate-700 font-mono text-base sm:text-lg font-bold text-slate-200 flex items-center justify-center cursor-pointer touch-manipulation"
              >
                .
              </button>

              <button
                type="button"
                onClick={handleSubmit}
                className="col-span-2 h-12 sm:h-14 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-black text-sm flex items-center justify-center gap-1 cursor-pointer shadow-md shadow-amber-500/20 touch-manipulation"
              >
                <CornerDownLeft className="w-4 h-4 stroke-[2.5]" />
                <span>Enter</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </BluetoothKeyboardContext.Provider>
  );
}

interface ScannerKeyboardButtonProps {
  inputRef?: React.RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  label?: string;
  placeholder?: string;
  value?: string;
  onChange?: (nextValue: string) => void;
  onSubmit?: (finalValue: string) => void;
  className?: string;
  compact?: boolean;
}

/**
 * Tactile Keyboard Toggle Button to place inside or next to any scan/search bar.
 * Opens the built-in QWERTY + numeric keyboard and also invokes the native Android
 * soft-keyboard bridge when a Bluetooth HID barcode scanner is connected.
 */
export function ScannerKeyboardButton({
  inputRef,
  label,
  placeholder,
  value,
  onChange,
  onSubmit,
  className = '',
  compact = false,
}: ScannerKeyboardButtonProps) {
  const { isOpen, openKeyboard, closeKeyboard } = useBluetoothKeyboard();
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();

    if (isOpen) {
      soundFx.playKeyClick();
      closeKeyboard();
      return;
    }

    // Resolve target input either from explicit inputRef or nearest sibling/parent input
    let resolvedInput: HTMLInputElement | HTMLTextAreaElement | null =
      inputRef?.current || null;

    if (!resolvedInput && buttonRef.current) {
      const parentFormOrContainer =
        buttonRef.current.closest('form') ||
        buttonRef.current.parentElement?.parentElement ||
        buttonRef.current.parentElement;
      if (parentFormOrContainer) {
        resolvedInput = parentFormOrContainer.querySelector(
          'input[type="text"], input[type="search"], input:not([type])'
        );
      }
    }

    openKeyboard({
      inputElement: resolvedInput,
      label,
      placeholder,
      initialValue: value,
      onValueChange: onChange,
      onSubmit,
      tryNativeAndroidIme: false,
    });
  };

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={handleClick}
      aria-label="Open on-screen keyboard (works while Bluetooth scanner is connected)"
      title="Open on-screen keyboard (works while Bluetooth barcode scanner is connected)"
      className={
        className ||
        (compact
          ? `p-1.5 rounded-lg border transition-colors cursor-pointer shrink-0 flex items-center justify-center ${
              isOpen
                ? 'bg-amber-500 text-slate-950 border-amber-400'
                : 'bg-slate-800 hover:bg-slate-700 text-amber-400 border-slate-700'
            }`
          : `px-2.5 py-2.5 rounded-xl border font-bold text-xs flex items-center justify-center gap-1 shrink-0 cursor-pointer transition-all ${
              isOpen
                ? 'bg-amber-500 text-slate-950 border-amber-300 shadow-md shadow-amber-500/20'
                : 'bg-slate-900 hover:bg-slate-800 border-slate-700/80 text-amber-400 hover:text-amber-300'
            }`)
      }
    >
      <Keyboard className={compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} />
    </button>
  );
}
