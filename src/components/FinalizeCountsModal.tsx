import React, { useState } from 'react';
import {
  CheckCircle2,
  X,
  Database,
  RotateCcw,
  AlertTriangle,
  CheckCheck,
  Layers,
} from 'lucide-react';
import { InventorySession, FinalizeCountsMode } from '../types/inventory';
import { soundFx } from '../utils/audio';

interface FinalizeCountsModalProps {
  isOpen: boolean;
  session: InventorySession;
  onClose: () => void;
  onConfirm: (mode: FinalizeCountsMode) => void;
}

export function FinalizeCountsModal({
  isOpen,
  session,
  onClose,
  onConfirm,
}: FinalizeCountsModalProps) {
  const [mode, setMode] = useState<FinalizeCountsMode>('counted_only');

  if (!isOpen) return null;

  const totalSkus = session.items.length;
  const countedSkus = session.items.filter(
    (i) => i.countedQty > 0 || Boolean(i.lastScannedAt)
  ).length;
  const uncountedSkus = totalSkus - countedSkus;
  const totalCountedUnits = session.items.reduce((acc, i) => acc + i.countedQty, 0);

  const handleConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    onConfirm(mode);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm overflow-y-auto flex p-3 sm:p-4">
      <form
        onSubmit={handleConfirm}
        className="my-auto mx-auto w-full max-w-lg bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-2xl space-y-4 max-h-[calc(100dvh-1.5rem)] overflow-y-auto"
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0">
              <CheckCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-extrabold text-white leading-tight">
                Finalize Inventory Counts
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Set counted quantities to official stock quantities
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              onClose();
            }}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Session Metrics Summary */}
        <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3.5 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-400 font-semibold">Active Session:</span>
            <span className="font-mono font-bold text-amber-400 truncate max-w-[220px]">
              {session.name}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2 pt-1 border-t border-slate-800/80 text-center">
            <div className="bg-slate-900/90 rounded-lg p-2 border border-slate-800/60">
              <span className="text-[10px] font-mono uppercase text-slate-400 block">
                Counted SKUs
              </span>
              <span className="text-sm sm:text-base font-mono font-extrabold text-emerald-400">
                {countedSkus}
              </span>
              <span className="text-[10px] font-mono text-slate-500 block">
                of {totalSkus}
              </span>
            </div>
            <div className="bg-slate-900/90 rounded-lg p-2 border border-slate-800/60">
              <span className="text-[10px] font-mono uppercase text-slate-400 block">
                Uncounted SKUs
              </span>
              <span className="text-sm sm:text-base font-mono font-extrabold text-amber-400">
                {uncountedSkus}
              </span>
              <span className="text-[10px] font-mono text-slate-500 block">
                not scanned
              </span>
            </div>
            <div className="bg-slate-900/90 rounded-lg p-2 border border-slate-800/60">
              <span className="text-[10px] font-mono uppercase text-slate-400 block">
                Counted Units
              </span>
              <span className="text-sm sm:text-base font-mono font-extrabold text-white">
                {totalCountedUnits}
              </span>
              <span className="text-[10px] font-mono text-slate-500 block">
                total units
              </span>
            </div>
          </div>
        </div>

        {/* Uncounted Items Choice */}
        <div className="space-y-2">
          <label className="block text-xs font-bold text-slate-200">
            How should uncounted items ({uncountedSkus} SKUs) be handled?
          </label>

          <div className="grid grid-cols-1 gap-2.5">
            {/* Option 1: Counted Only */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setMode('counted_only');
              }}
              className={`w-full flex items-start gap-3 p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                mode === 'counted_only'
                  ? 'bg-emerald-500/10 border-emerald-400 text-white shadow-sm'
                  : 'bg-slate-950/60 border-slate-800 hover:border-slate-700 text-slate-300'
              }`}
            >
              <div
                className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                  mode === 'counted_only'
                    ? 'border-emerald-400 bg-emerald-400/20'
                    : 'border-slate-600'
                }`}
              >
                {mode === 'counted_only' && (
                  <div className="w-2 h-2 rounded-full bg-emerald-400" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-white">
                    Only update items that were counted ({countedSkus} SKUs)
                  </span>
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 shrink-0">
                    Recommended
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                  Updates stock quantities for counted items only. Keeps current stock quantities unchanged for the {uncountedSkus} uncounted items (ideal for partial or cycle counts).
                </p>
              </div>
            </button>

            {/* Option 2: All Items (Uncounted = 0) */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setMode('all_zero');
              }}
              className={`w-full flex items-start gap-3 p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                mode === 'all_zero'
                  ? 'bg-amber-500/10 border-amber-400 text-white shadow-sm'
                  : 'bg-slate-950/60 border-slate-800 hover:border-slate-700 text-slate-300'
              }`}
            >
              <div
                className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                  mode === 'all_zero'
                    ? 'border-amber-400 bg-amber-400/20'
                    : 'border-slate-600'
                }`}
              >
                {mode === 'all_zero' && (
                  <div className="w-2 h-2 rounded-full bg-amber-400" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-white">
                    Update all items &amp; set uncounted to zero ({totalSkus} SKUs)
                  </span>
                  <Layers className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                </div>
                <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                  Sets every catalog item&apos;s stock quantity to its counted quantity, setting the {uncountedSkus} uncounted items to 0 stock (ideal for full wall-to-wall audits).
                </p>
              </div>
            </button>
          </div>
        </div>

        {/* What Happens Next Info Box */}
        <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-3 space-y-2 text-[11px] text-slate-300">
          <div className="flex items-start gap-2">
            <Database className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
            <span>
              <strong className="text-white">Updates Stock Quantities:</strong> Saves the new stock quantities to your product catalog and Local Offline Database.
            </span>
          </div>
          <div className="flex items-start gap-2">
            <RotateCcw className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
            <span>
              <strong className="text-white">Resets Counted Quantities to 0:</strong> Clears active count numbers after finalizing so your catalog is ready for the next count.
            </span>
          </div>
        </div>

        {totalSkus === 0 && (
          <div className="flex items-center gap-2 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>There are no products in this session to finalize.</span>
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              onClose();
            }}
            className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-xs transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={totalSkus === 0}
            className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-black text-xs flex items-center gap-1.5 transition-all cursor-pointer shadow-lg shadow-emerald-500/20"
          >
            <CheckCircle2 className="w-4 h-4 stroke-[2.5]" />
            <span>Finalize &amp; Set Stock Quantities</span>
          </button>
        </div>
      </form>
    </div>
  );
}
