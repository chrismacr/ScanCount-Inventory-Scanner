import React, { useState, useLayoutEffect } from 'react';
import {
  ArrowLeft,
  AlertTriangle,
  Trash2,
  RotateCcw,
  Download,
  ShieldAlert,
  CheckCircle2,
  Database,
  Lock,
  Unlock,
  Layers,
  ShieldCheck,
} from 'lucide-react';
import { InventorySession } from '../types/inventory';
import { exportFullDatabaseBackup } from '../services/localProductDb';
import { downloadJsonBackupFile } from '../utils/csvParser';
import { soundFx } from '../utils/audio';
import { DEFAULT_LOGO_URL } from '../utils/branding';
import { AppTopBar } from './AppTopBar';

interface DeleteAllScreenProps {
  session: InventorySession;
  localDbCount: number;
  isDbSaving?: boolean;
  companyLogo?: string | null;
  onBack: () => void;
  onOpenDbSafety?: () => void;
  onResetAllCounts: () => void;
  onDeleteAllProducts: () => void;
}

export function DeleteAllScreen({
  session,
  localDbCount,
  isDbSaving,
  companyLogo,
  onBack,
  onOpenDbSafety,
  onResetAllCounts,
  onDeleteAllProducts,
}: DeleteAllScreenProps) {
  const [selectedAction, setSelectedAction] = useState<'reset_counts' | 'delete_all'>('reset_counts');
  const [confirmText, setConfirmText] = useState<string>('');
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [backupSaved, setBackupSaved] = useState<boolean>(false);

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
    } catch {
      window.scrollTo(0, 0);
    }
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }, []);

  const totalSessionItems = session.items.length;
  const countedItemsCount = session.items.filter(
    (i) => i.countedQty > 0 || (i.countedQty === 0 && i.lastScannedAt)
  ).length;
  const totalCountedUnits = session.items.reduce((acc, it) => acc + it.countedQty, 0);
  const totalExpectedUnits = session.items.reduce((acc, it) => acc + it.expectedQty, 0);
  const catalogTotal = Math.max(totalSessionItems, localDbCount);

  const isUnlocked = confirmText.trim() === 'DELETE';

  const handleExportBackupFirst = async () => {
    setIsExporting(true);
    soundFx.playKeyClick();
    try {
      const json = await exportFullDatabaseBackup();
      const dateStr = new Date().toISOString().slice(0, 10);
      await downloadJsonBackupFile(json, `scancount_pre_reset_backup_${dateStr}.json`);
      setBackupSaved(true);
      soundFx.playCountConfirmed();
    } catch (err) {
      console.error('Pre-reset backup failed:', err);
    } finally {
      setIsExporting(false);
    }
  };

  const handleExecute = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isUnlocked) return;

    soundFx.playCountConfirmed();
    if (selectedAction === 'reset_counts') {
      onResetAllCounts();
    } else {
      onDeleteAllProducts();
    }
    setConfirmText('');
    onBack();
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Standardized Top Bar */}
      <AppTopBar
        title="Catalog Purge & Count Reset"
        companyLogo={companyLogo}
        onBack={onBack}
      />

      {/* Main Content */}
      <main className="flex-1 max-w-3xl w-full mx-auto px-3.5 sm:px-6 pt-5 pb-[max(env(safe-area-inset-bottom,0px),5rem)] md:pb-10 space-y-5">
        {/* Step 1: Pre-Flight Inventory Snapshot & Safety Backup */}
        <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-emerald-400 block">
                Step 1 &bull; Pre-Flight Snapshot
              </span>
              <h2 className="text-base font-extrabold text-white mt-0.5">
                Current Inventory &amp; Database Totals
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Review your current catalog counts or download a portable JSON backup before resetting.
              </p>
            </div>

            <button
              type="button"
              onClick={handleExportBackupFirst}
              disabled={isExporting}
              className="px-4 py-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer shrink-0"
            >
              {backupSaved ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span>Backup Downloaded (.json)</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4 text-emerald-400" />
                  <span>{isExporting ? 'Exporting...' : 'Download Safety Backup (.json)'}</span>
                </>
              )}
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 font-mono tabular-nums">
            <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
              <span className="text-[10px] font-sans font-semibold uppercase tracking-wider text-slate-400 block">
                Session SKUs
              </span>
              <span className="text-lg font-extrabold text-white mt-0.5 block">
                {totalSessionItems}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
              <span className="text-[10px] font-sans font-semibold uppercase tracking-wider text-slate-400 block">
                Counted SKUs
              </span>
              <span className="text-lg font-extrabold text-amber-400 mt-0.5 block">
                {countedItemsCount}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
              <span className="text-[10px] font-sans font-semibold uppercase tracking-wider text-slate-400 block">
                Counted Units
              </span>
              <span className="text-lg font-extrabold text-amber-400 mt-0.5 block">
                {totalCountedUnits}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
              <span className="text-[10px] font-sans font-semibold uppercase tracking-wider text-slate-400 block">
                Local Offline DB
              </span>
              <span className="text-lg font-extrabold text-emerald-400 mt-0.5 block">
                {localDbCount}
              </span>
            </div>
          </div>
        </section>

        {/* Step 2: Select Reset / Delete Operation */}
        <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-5 space-y-4">
          <div>
            <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-amber-400 block">
              Step 2 &bull; Choose Reset Mode
            </span>
            <h2 className="text-base font-extrabold text-white mt-0.5">
              Select What You Want to Reset or Delete
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {/* Option 1: Reset Counts Only */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setSelectedAction('reset_counts');
              }}
              className={`p-4 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between gap-3 ${
                selectedAction === 'reset_counts'
                  ? 'bg-amber-500/10 border-amber-500 ring-1 ring-amber-500/50'
                  : 'bg-slate-950/60 border-slate-800 hover:border-slate-700'
              }`}
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
                    <RotateCcw className="w-4 h-4 stroke-[2.2]" />
                  </div>
                  <span
                    className={`px-2.5 py-0.5 rounded-md text-[10px] font-mono font-bold uppercase ${
                      selectedAction === 'reset_counts'
                        ? 'bg-amber-500 text-slate-950'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {selectedAction === 'reset_counts' ? 'Selected' : 'Keep Catalog'}
                  </span>
                </div>

                <h3 className="text-sm font-extrabold text-white">
                  Reset All Counted Quantities to Zero
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Keeps all <strong>{totalSessionItems}</strong> products, barcodes, categories, locations, and expected quantities (<span className="font-mono">{totalExpectedUnits}</span> units) intact, while resetting counted quantities to <code className="font-mono text-amber-300">0</code> for a fresh cycle count.
                </p>
              </div>

              <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono text-amber-300">
                <span>Preserves Product Catalog</span>
                <span>Clears {totalCountedUnits} Counted Units</span>
              </div>
            </button>

            {/* Option 2: Permanently Delete All Products & Counts */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setSelectedAction('delete_all');
              }}
              className={`p-4 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between gap-3 ${
                selectedAction === 'delete_all'
                  ? 'bg-rose-500/10 border-rose-500 ring-1 ring-rose-500/50'
                  : 'bg-slate-950/60 border-slate-800 hover:border-slate-700'
              }`}
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="w-9 h-9 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
                    <Trash2 className="w-4 h-4 stroke-[2.2]" />
                  </div>
                  <span
                    className={`px-2.5 py-0.5 rounded-md text-[10px] font-mono font-bold uppercase ${
                      selectedAction === 'delete_all'
                        ? 'bg-rose-600 text-white'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {selectedAction === 'delete_all' ? 'Selected' : 'Full Wipe'}
                  </span>
                </div>

                <h3 className="text-sm font-extrabold text-white">
                  Delete All Products &amp; Counts Permanently
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Completely removes all <strong>{catalogTotal}</strong> products, barcodes, counted quantities, and scan history from your active session, Local Offline Database, and Cloud mirror.
                </p>
              </div>

              <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono text-rose-300">
                <span>Wipes Session &amp; Local DB</span>
                <span>Removes {catalogTotal} Items</span>
              </div>
            </button>
          </div>
        </section>

        {/* Step 3: Type DELETE to Unlock Confirmation */}
        <form
          onSubmit={handleExecute}
          className={`rounded-2xl sm:rounded-3xl border p-4 sm:p-5 space-y-4 transition-colors ${
            selectedAction === 'delete_all'
              ? 'bg-rose-500/5 border-rose-500/30'
              : 'bg-amber-500/5 border-amber-500/30'
          }`}
        >
          <div className="flex items-start gap-3">
            <div
              className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 border ${
                selectedAction === 'delete_all'
                  ? 'bg-rose-500/15 border-rose-500/30 text-rose-400'
                  : 'bg-amber-500/15 border-amber-500/30 text-amber-400'
              }`}
            >
              <AlertTriangle className="w-5 h-5 stroke-[2.2]" />
            </div>
            <div>
              <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-slate-400 block">
                Step 3 &bull; Final Safeguard Confirmation
              </span>
              <h2 className="text-base font-extrabold text-white mt-0.5">
                {selectedAction === 'delete_all'
                  ? `Confirm Deleting All ${catalogTotal} Products`
                  : `Confirm Resetting Counts for ${totalSessionItems} Products`}
              </h2>
              <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                To prevent accidental data loss, please type{' '}
                <code className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono font-extrabold text-rose-400">
                  DELETE
                </code>{' '}
                in uppercase below to unlock the final confirmation button.
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-300">
              Type <span className="font-mono text-rose-400">DELETE</span> to unlock:
            </label>
            <div className="relative">
              <input
                type="text"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder="Type DELETE in uppercase..."
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 focus:border-rose-500 focus:outline-none font-mono font-bold text-sm text-white tracking-wider placeholder:text-slate-600"
              />
              <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1.5 text-xs font-mono">
                {isUnlocked ? (
                  <span className="text-emerald-400 flex items-center gap-1 font-bold">
                    <Unlock className="w-3.5 h-3.5" />
                    Unlocked
                  </span>
                ) : (
                  <span className="text-slate-500 flex items-center gap-1">
                    <Lock className="w-3.5 h-3.5" />
                    Locked
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="pt-2 flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                onBack();
              }}
              className="px-5 py-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs transition-colors cursor-pointer text-center"
            >
              Cancel &amp; Return Safely
            </button>

            <button
              type="submit"
              disabled={!isUnlocked}
              className={`px-6 py-3 rounded-xl font-extrabold text-xs flex items-center justify-center gap-2 transition-all ${
                !isUnlocked
                  ? 'bg-slate-800/60 text-slate-500 border border-slate-800 cursor-not-allowed'
                  : selectedAction === 'delete_all'
                  ? 'bg-rose-600 hover:bg-rose-500 active:scale-95 text-white shadow-lg shadow-rose-600/30 cursor-pointer'
                  : 'bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 shadow-lg shadow-amber-500/25 cursor-pointer'
              }`}
            >
              {selectedAction === 'delete_all' ? (
                <>
                  <Trash2 className="w-4 h-4" />
                  <span>Permanently Delete All {catalogTotal} Items</span>
                </>
              ) : (
                <>
                  <RotateCcw className="w-4 h-4" />
                  <span>Reset All Counted Quantities to Zero</span>
                </>
              )}
            </button>
          </div>
        </form>
      </main>
    </div>
  );
}
