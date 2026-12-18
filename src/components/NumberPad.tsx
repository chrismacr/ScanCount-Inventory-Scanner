import React, { useState, useEffect } from 'react';
import { Delete, RotateCcw, Check, Plus, Equal, X as MultiplyIcon, Package } from 'lucide-react';
import { soundFx } from '../utils/audio';

export type CountEntryMode = 'add' | 'set';

interface NumberPadProps {
  currentCount: number;
  expectedCount?: number;
  itemName?: string;
  itemSku?: string;
  scanResetKey?: string | number | null;
  onConfirm: (finalCount: number, mode: CountEntryMode, enteredVal: number) => void;
  onBarcodeDetected?: (barcode: string) => void;
  disabled?: boolean;
  addModeLabel?: string;
  setModeLabel?: string;
  totalLabel?: string;
  confirmLabel?: string;
  savedLabel?: string;
  showVarianceBadge?: boolean;
  unitsPerCase?: number;
  suggestedQty?: number;
  unitCost?: number;
  showCaseButton?: boolean;
  roundToCaseOnConfirm?: boolean;
  onRequestUnitsPerCase?: (enteredCases: number, mode: CountEntryMode) => void;
}

const MAX_QUANTITY_VALUE = 9999;
const MAX_KEYPAD_DIGITS = 4;

export function NumberPad({
  currentCount,
  expectedCount = 0,
  itemName,
  itemSku,
  scanResetKey,
  onConfirm,
  onBarcodeDetected,
  disabled = false,
  addModeLabel = 'Add to Count',
  setModeLabel = 'Set Total',
  totalLabel = 'Total:',
  confirmLabel = 'CONFIRM COUNT',
  savedLabel = 'COUNT SAVED',
  showVarianceBadge = true,
  unitsPerCase,
  suggestedQty,
  unitCost,
  showCaseButton = false,
  roundToCaseOnConfirm = false,
  onRequestUnitsPerCase,
}: NumberPadProps) {
  const [inputVal, setInputVal] = useState<string>('0');
  const [mode, setMode] = useState<CountEntryMode>('add');
  const [multiplier, setMultiplier] = useState<number | null>(null);
  const [isUnitValueStaged, setIsUnitValueStaged] = useState<boolean>(false);
  const [confirmedFlash, setConfirmedFlash] = useState<{ qty: number; id: number } | null>(null);

  // Preserve any unconfirmed number the user has entered on the keypad when scan highlights or item badges update;
  // inputVal is only reset to '0' when the user presses Confirm, Clear (C), or Backspace.
  useEffect(() => {
    setConfirmedFlash(null);
  }, [itemSku, scanResetKey]);

  const triggerConfirmedFlash = (qty: number) => {
    const flashId = Date.now();
    setConfirmedFlash({ qty, id: flashId });
    setTimeout(() => {
      setConfirmedFlash((prev) => (prev?.id === flashId ? null : prev));
    }, 450);
  };

  const hasCaseShortcut = Boolean(unitsPerCase && unitsPerCase > 1);
  const casePackSize = hasCaseShortcut && unitsPerCase ? Math.round(unitsPerCase) : 1;

  // Compute calculated quantity
  // When roundToCaseOnConfirm && hasCaseShortcut is active (Purchase Order entry with a case amount set),
  // each entered keypad number represents cases and multiplies by casePackSize (unless already staged as units).
  const parsedNum = parseFloat(inputVal) || 0;
  const baseEntered = multiplier !== null ? multiplier * parsedNum : parsedNum;
  const effectiveEntered =
    roundToCaseOnConfirm && hasCaseShortcut && !isUnitValueStaged
      ? Math.round(baseEntered * casePackSize)
      : baseEntered;
  const rawCalculatedCount = mode === 'add' ? currentCount + effectiveEntered : effectiveEntered;
  const finalCalculatedCount =
    roundToCaseOnConfirm && hasCaseShortcut && rawCalculatedCount > 0
      ? Math.ceil(rawCalculatedCount / casePackSize) * casePackSize
      : rawCalculatedCount;

  const dismissVirtualKeyboard = () => {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  };

  const handleKeyPress = (key: string) => {
    dismissVirtualKeyboard();
    soundFx.playKeyClick();
    if (isUnitValueStaged || inputVal === '0') {
      setIsUnitValueStaged(false);
      setInputVal(key === '00' ? '0' : key.slice(0, MAX_KEYPAD_DIGITS));
    } else {
      setInputVal((prev) => {
        const next = prev + key;
        return next.length <= MAX_KEYPAD_DIGITS ? next : prev;
      });
    }
  };

  const handleBackspace = () => {
    dismissVirtualKeyboard();
    soundFx.playKeyClick();
    if (isUnitValueStaged) {
      setIsUnitValueStaged(false);
      setInputVal('0');
      return;
    }
    if (inputVal.length <= 1) {
      setInputVal('0');
    } else {
      setInputVal((prev) => prev.slice(0, -1));
    }
  };

  const handleClear = () => {
    dismissVirtualKeyboard();
    soundFx.playKeyClick();
    setInputVal('0');
    setMultiplier(null);
    setIsUnitValueStaged(false);
  };

  const handleQuickAdd = (amount: number, alreadyInUnits = false) => {
    dismissVirtualKeyboard();
    soundFx.playKeyClick();
    const clampedAmount = Math.min(MAX_QUANTITY_VALUE, amount);
    setInputVal(String(clampedAmount));
    setMultiplier(null);
    setIsUnitValueStaged(alreadyInUnits);
  };

  const handleAddCasePack = (casePack: number) => {
    dismissVirtualKeyboard();
    soundFx.playKeyClick();
    setMultiplier(null);
    const currentEntered = parseInt(inputVal, 10) || 0;
    if (roundToCaseOnConfirm && hasCaseShortcut && !isUnitValueStaged) {
      const nextCases = Math.min(MAX_QUANTITY_VALUE, currentEntered + 1);
      setInputVal(String(nextCases));
    } else {
      const nextUnits = Math.min(MAX_QUANTITY_VALUE, currentEntered + casePack);
      setInputVal(String(nextUnits));
    }
  };

  // Add 1 case to the keypad entry (or prompt for Units per Case if not configured yet)
  const handleCaseKeyPress = () => {
    dismissVirtualKeyboard();
    if (disabled) return;
    if (!hasCaseShortcut) {
      if (onRequestUnitsPerCase) {
        soundFx.playKeyClick();
        setMultiplier(null);
        setIsUnitValueStaged(false);
        setInputVal('0');
        onRequestUnitsPerCase(1, mode);
      }
      return;
    }
    handleAddCasePack(casePackSize);
  };

  const handleConfirm = () => {
    dismissVirtualKeyboard();
    if (disabled) return;

    // Safeguard: If a barcode-sized number (> 9,999 or 5+ digits) is ever present, block saving as quantity and route as barcode scan
    const trimmedRaw = inputVal.trim();
    if (trimmedRaw.length >= 5 || effectiveEntered > MAX_QUANTITY_VALUE || finalCalculatedCount > MAX_QUANTITY_VALUE) {
      const barcodeCandidate =
        trimmedRaw.length >= 5
          ? trimmedRaw
          : String(effectiveEntered > MAX_QUANTITY_VALUE ? effectiveEntered : finalCalculatedCount);
      setInputVal('0');
      setMultiplier(null);
      setIsUnitValueStaged(false);
      if (onBarcodeDetected && barcodeCandidate.length >= 5) {
        onBarcodeDetected(barcodeCandidate);
      }
      return;
    }

    soundFx.playCountConfirmed();
    onConfirm(finalCalculatedCount, mode, effectiveEntered);
    triggerConfirmedFlash(finalCalculatedCount);
    setInputVal('0');
    setMultiplier(null);
    setIsUnitValueStaged(false);
  };

  const varianceAfterConfirm = finalCalculatedCount - expectedCount;
  const hasSuggestedShortcut = Boolean(suggestedQty && suggestedQty > 0);

  return (
    <div
      onKeyDown={(e) => {
        // Prevent hardware barcode scanner Enter/Space keystrokes from activating any focused button inside the touch NumberPad
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
        }
      }}
      className="flex-1 h-full flex flex-col justify-between bg-slate-900 border border-slate-800 rounded-2xl p-2 sm:p-3 shadow-xl select-none min-h-0"
    >
      {/* Mode Switcher */}
      <div className="flex items-center justify-between gap-2 mb-1 shrink-0">
        <div className="flex bg-slate-950 p-0.5 rounded-xl border border-slate-800">
          <button
            type="button"
            onClick={() => {
              dismissVirtualKeyboard();
              soundFx.playKeyClick();
              setMode('add');
            }}
            className={`px-3 py-1 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
              mode === 'add'
                ? 'bg-amber-500 text-slate-950 shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Plus className="w-3 h-3" />
            {addModeLabel}
          </button>
          <button
            type="button"
            onClick={() => {
              dismissVirtualKeyboard();
              soundFx.playKeyClick();
              setMode('set');
            }}
            className={`px-3 py-1 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
              mode === 'set'
                ? 'bg-blue-500 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Equal className="w-3 h-3" />
            {setModeLabel}
          </button>
        </div>

        {((!showCaseButton && hasCaseShortcut) || hasSuggestedShortcut) && (
          <div className="flex items-center gap-1.5">
            {!showCaseButton && hasCaseShortcut && unitsPerCase && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => handleAddCasePack(unitsPerCase)}
                className="px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 active:scale-95 text-cyan-300 border border-cyan-500/35 font-mono text-xs font-bold cursor-pointer disabled:opacity-40 whitespace-nowrap"
                title={`Add 1 case (${unitsPerCase} units) to keypad entry`}
              >
                +1 Case ({unitsPerCase})
              </button>
            )}
            {hasSuggestedShortcut && suggestedQty && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => handleQuickAdd(suggestedQty, true)}
                className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 active:scale-95 text-emerald-300 border border-emerald-500/35 font-mono text-xs font-bold cursor-pointer disabled:opacity-40 whitespace-nowrap"
                title={`Load suggested reorder quantity (${suggestedQty} units)`}
              >
                Suggested ({suggestedQty})
              </button>
            )}
          </div>
        )}
      </div>

      {/* Input Display Bar */}
      <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 sm:py-2 mb-1 shrink-0 flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">
            {mode === 'add' ? 'Add:' : 'Set:'}
          </span>
          <div className="flex items-center text-xl sm:text-2xl font-mono font-extrabold text-amber-400 tabular-nums">
            {multiplier !== null && (
              <span className="text-amber-300 text-base mr-1">
                {multiplier} <MultiplyIcon className="inline w-3 h-3 -mt-0.5" />
              </span>
            )}
            <span>
              {roundToCaseOnConfirm && hasCaseShortcut && !isUnitValueStaged && parsedNum > 0
                ? `${inputVal} cs (${effectiveEntered})`
                : inputVal || '0'}
            </span>
          </div>
        </div>

        <div className="flex items-baseline gap-2 font-mono tabular-nums">
          <span className="text-xs text-slate-400">{totalLabel}</span>
          <span className="text-lg sm:text-xl font-bold text-white">
            {showCaseButton && hasCaseShortcut && finalCalculatedCount > 0
              ? `${Math.ceil(finalCalculatedCount / casePackSize)} cs (${finalCalculatedCount})`
              : finalCalculatedCount}
          </span>
          {showVarianceBadge ? (
            <span
              className={`text-[11px] px-1.5 py-0.5 rounded font-bold ${
                varianceAfterConfirm === 0
                  ? 'bg-emerald-500/20 text-emerald-400'
                  : varianceAfterConfirm > 0
                  ? 'bg-blue-500/20 text-blue-400'
                  : 'bg-rose-500/20 text-rose-400'
              }`}
            >
              {varianceAfterConfirm === 0
                ? 'Match'
                : varianceAfterConfirm > 0
                ? `+${varianceAfterConfirm}`
                : varianceAfterConfirm}
            </span>
          ) : unitCost !== undefined && unitCost > 0 ? (
            <span className="text-[11px] px-1.5 py-0.5 rounded font-bold bg-emerald-500/20 text-emerald-300">
              ${(finalCalculatedCount * unitCost).toFixed(2)}
            </span>
          ) : (
            <span className="text-[11px] px-1.5 py-0.5 rounded font-bold bg-slate-800 text-slate-300">
              Stock: {expectedCount}
            </span>
          )}
        </div>
      </div>

      {/* Quick Presets (+1 and +5 removed) */}
      <div className="grid grid-cols-4 gap-1 sm:gap-1.5 mb-1 shrink-0">
        {[10, 12, 24, 50].map((preset) => (
          <button
            key={preset}
            type="button"
            onClick={() => handleQuickAdd(preset)}
            className="py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 font-mono text-xs font-semibold border border-slate-700/60 cursor-pointer"
          >
            +{preset}
          </button>
        ))}
      </div>

      {/* Extended Keypad Grid (Fills Vertical Height Without Page Scrolling) */}
      <div className="flex-1 min-h-0 grid grid-cols-4 grid-rows-4 gap-1 sm:gap-1.5 my-0.5 sm:my-1">
        {/* Row 1 */}
        <button
          type="button"
          onClick={() => handleKeyPress('7')}
          className="h-full w-full rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono text-xl sm:text-2xl font-bold border border-slate-700/50 flex items-center justify-center cursor-pointer shadow-sm active:scale-95 transition-transform"
        >
          7
        </button>
        <button
          type="button"
          onClick={() => handleKeyPress('8')}
          className="h-full w-full rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono text-xl sm:text-2xl font-bold border border-slate-700/50 flex items-center justify-center cursor-pointer shadow-sm active:scale-95 transition-transform"
        >
          8
        </button>
        <button
          type="button"
          onClick={() => handleKeyPress('9')}
          className="h-full w-full rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono text-xl sm:text-2xl font-bold border border-slate-700/50 flex items-center justify-center cursor-pointer shadow-sm active:scale-95 transition-transform"
        >
          9
        </button>
        <button
          type="button"
          onClick={handleBackspace}
          className="h-full w-full rounded-xl bg-slate-800/70 hover:bg-rose-500/20 hover:text-rose-400 text-slate-300 font-semibold border border-slate-700/50 flex items-center justify-center cursor-pointer shadow-sm active:scale-95 transition-transform"
          title="Backspace"
        >
          <Delete className="w-5 h-5 sm:w-6 sm:h-6" />
        </button>

        {/* Row 2 */}
        <button
          type="button"
          onClick={() => handleKeyPress('4')}
          className="h-full w-full rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono text-xl sm:text-2xl font-bold border border-slate-700/50 flex items-center justify-center cursor-pointer shadow-sm active:scale-95 transition-transform"
        >
          4
        </button>
        <button
          type="button"
          onClick={() => handleKeyPress('5')}
          className="h-full w-full rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono text-xl sm:text-2xl font-bold border border-slate-700/50 flex items-center justify-center cursor-pointer shadow-sm active:scale-95 transition-transform"
        >
          5
        </button>
        <button
          type="button"
          onClick={() => handleKeyPress('6')}
          className="h-full w-full rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono text-xl sm:text-2xl font-bold border border-slate-700/50 flex items-center justify-center cursor-pointer shadow-sm active:scale-95 transition-transform"
        >
          6
        </button>
        {/* Clear Button (Replaces × Cases button) */}
        <button
          type="button"
          onClick={handleClear}
          className="h-full w-full rounded-xl bg-rose-500/15 hover:bg-rose-500/25 active:bg-rose-500/35 text-rose-300 font-semibold border border-rose-500/30 flex flex-col items-center justify-center cursor-pointer shadow-sm active:scale-95 transition-transform"
          title="Clear (C)"
        >
          <span className="font-mono text-base sm:text-lg font-bold">C</span>
          <span className="text-[10px] -mt-0.5">Clear</span>
        </button>

        {/* Row 3 */}
        <button
          type="button"
          onClick={() => handleKeyPress('1')}
          className="h-full w-full rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono text-xl sm:text-2xl font-bold border border-slate-700/50 flex items-center justify-center cursor-pointer shadow-sm active:scale-95 transition-transform"
        >
          1
        </button>
        <button
          type="button"
          onClick={() => handleKeyPress('2')}
          className="h-full w-full rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono text-xl sm:text-2xl font-bold border border-slate-700/50 flex items-center justify-center cursor-pointer shadow-sm active:scale-95 transition-transform"
        >
          2
        </button>
        <button
          type="button"
          onClick={() => handleKeyPress('3')}
          className="h-full w-full rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono text-xl sm:text-2xl font-bold border border-slate-700/50 flex items-center justify-center cursor-pointer shadow-sm active:scale-95 transition-transform"
        >
          3
        </button>
        {showCaseButton ? (
          <button
            type="button"
            disabled={disabled || (!hasCaseShortcut && !onRequestUnitsPerCase)}
            onClick={handleCaseKeyPress}
            className={`h-full w-full rounded-xl flex flex-col items-center justify-center shadow-sm transition-all ${
              hasCaseShortcut || onRequestUnitsPerCase
                ? 'bg-amber-500/20 hover:bg-amber-500/30 active:bg-amber-500/40 text-amber-300 border border-amber-500/45 cursor-pointer active:scale-95'
                : 'bg-slate-800/40 text-slate-500 border border-slate-800 cursor-not-allowed'
            }`}
            title={
              hasCaseShortcut
                ? `Add 1 case (+${casePackSize} units) to keypad entry`
                : onRequestUnitsPerCase
                ? 'Press Case to set Units per Case and add 1 case'
                : 'No case quantity configured for this product'
            }
          >
            <span className="font-mono text-xs sm:text-sm font-black uppercase tracking-wide flex items-center gap-1">
              <Package className="w-3.5 h-3.5 shrink-0" />
              <span>Case</span>
            </span>
            <span className="font-mono text-[10px] font-bold -mt-0.5">
              {hasCaseShortcut
                ? `+${casePackSize} pcs`
                : onRequestUnitsPerCase
                ? 'Set Pack'
                : 'No Case'}
            </span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => handleKeyPress('00')}
            className="h-full w-full rounded-xl bg-slate-800/70 hover:bg-slate-700 text-slate-300 font-mono text-sm sm:text-base font-semibold border border-slate-700/50 flex items-center justify-center cursor-pointer shadow-sm active:scale-95 transition-transform"
          >
            00
          </button>
        )}

        {/* Row 4 (Decimal and +1 removed, wide full-width 0) */}
        <button
          type="button"
          onClick={() => handleKeyPress('0')}
          className="h-full w-full col-span-4 rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono text-xl sm:text-2xl font-bold border border-slate-700/50 flex items-center justify-center cursor-pointer shadow-sm active:scale-95 transition-transform"
        >
          0
        </button>
      </div>

      {/* Confirm Button (Taller Touch Target, In-Place Confirmation Feedback) */}
      <button
        type="button"
        disabled={disabled}
        onClick={handleConfirm}
        className={`w-full py-3.5 sm:py-4 min-h-[3.25rem] sm:min-h-[3.5rem] rounded-xl active:scale-[0.99] font-extrabold text-base sm:text-lg shadow-lg flex items-center justify-center gap-2 cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed transition-all mt-1 ${
          confirmedFlash
            ? 'bg-emerald-400 text-slate-950 ring-2 ring-emerald-200 shadow-emerald-400/30'
            : 'bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 shadow-emerald-500/20'
        }`}
      >
        <Check className="w-5 h-5 stroke-[2.75]" />
        <span>
          {confirmedFlash
            ? `${savedLabel} (${
                showCaseButton && hasCaseShortcut && confirmedFlash.qty > 0
                  ? `${Math.ceil(confirmedFlash.qty / casePackSize)} cs (${confirmedFlash.qty})`
                  : confirmedFlash.qty
              })`
            : confirmLabel}
        </span>
      </button>
    </div>
  );
}
