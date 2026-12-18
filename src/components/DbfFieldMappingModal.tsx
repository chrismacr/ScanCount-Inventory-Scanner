import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  Database,
  CheckCircle2,
  Sparkles,
  RotateCcw,
  ArrowRight,
  Layers,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { InventoryItem } from '../types/inventory';
import {
  DbfTableType,
  CatalogMatchTargetField,
  DbfFieldMappingProfile,
  buildDefaultDbfMappingProfile,
  computeDbfMatchDiagnostics,
  clearSavedDbfMappingProfile,
  getSavedDbfMappingProfile,
  syncDbfProfileFields,
} from '../utils/dbfParser';
import { soundFx } from '../utils/audio';

interface DbfFieldMappingModalProps {
  isOpen: boolean;
  onClose: () => void;
  tableType: DbfTableType;
  fileName: string;
  headers: string[];
  rows: string[][];
  catalogItems: InventoryItem[];
  actionLabel?: string;
  onConfirm: (profile: DbfFieldMappingProfile, saveAsDefault: boolean) => void;
}

const TARGET_FIELD_OPTIONS: Array<{ value: CatalogMatchTargetField; label: string }> = [
  { value: 'sku', label: 'Primary Barcode / SKU (item.sku)' },
  { value: 'alternateBarcodes', label: 'Alternate Barcodes / Case UPC (item.alternateBarcodes)' },
  { value: 'vendorSku', label: 'Vendor Part # / Vendor SKU (item.vendorSku)' },
  { value: 'name', label: 'Exact Product Name (item.name)' },
];

export function DbfFieldMappingModal({
  isOpen,
  onClose,
  tableType,
  fileName,
  headers,
  rows,
  catalogItems,
  actionLabel,
  onConfirm,
}: DbfFieldMappingModalProps) {
  const [profile, setProfile] = useState<DbfFieldMappingProfile>(() =>
    buildDefaultDbfMappingProfile(headers, tableType)
  );
  const [saveAsDefault, setSaveAsDefault] = useState<boolean>(true);
  const [hasSavedDefault, setHasSavedDefault] = useState<boolean>(() =>
    Boolean(getSavedDbfMappingProfile(tableType))
  );

  useEffect(() => {
    if (isOpen && headers.length > 0) {
      setProfile(buildDefaultDbfMappingProfile(headers, tableType));
      setHasSavedDefault(Boolean(getSavedDbfMappingProfile(tableType)));
    }
  }, [isOpen, headers, tableType]);

  const diagnostics = useMemo(() => {
    if (!isOpen || headers.length === 0) {
      return {
        totalRows: 0,
        matchedPrimary: 0,
        matchedFallback: 0,
        unmatchedNew: 0,
        sampleMatches: [],
      };
    }
    return computeDbfMatchDiagnostics(headers, rows, profile, catalogItems, 8);
  }, [isOpen, headers, rows, profile, catalogItems]);

  if (!isOpen) return null;

  const updatePrimaryMatch = (
    patch: Partial<DbfFieldMappingProfile['primaryMatch']>
  ) => {
    soundFx.playKeyClick();
    setProfile((prev) =>
      syncDbfProfileFields(
        {
          ...prev,
          primaryMatch: {
            ...prev.primaryMatch,
            ...patch,
          },
          columns:
            patch.dbfColumn !== undefined
              ? { ...prev.columns, skuCol: patch.dbfColumn }
              : prev.columns,
        },
        headers
      )
    );
  };

  const handleToggleFallback = (enabled: boolean) => {
    soundFx.playKeyClick();
    if (!enabled) {
      setProfile((prev) =>
        syncDbfProfileFields(
          {
            ...prev,
            fallbackMatch: null,
          },
          headers
        )
      );
    } else {
      const defaultFallbackCol =
        headers.find(
          (h) =>
            h.toLowerCase() !== (profile.primaryMatch?.dbfColumn || '').toLowerCase() &&
            /vend|part|upc|barcode|descr|name/i.test(h)
        ) ||
        headers[1] ||
        headers[0] ||
        '';
      setProfile((prev) =>
        syncDbfProfileFields(
          {
            ...prev,
            fallbackMatch: {
              dbfColumn: defaultFallbackCol,
              targetField: 'vendorSku',
            },
          },
          headers
        )
      );
    }
  };

  const updateFallbackMatch = (
    patch: Partial<NonNullable<DbfFieldMappingProfile['fallbackMatch']>>
  ) => {
    soundFx.playKeyClick();
    setProfile((prev) =>
      syncDbfProfileFields(
        {
          ...prev,
          fallbackMatch: {
            dbfColumn: prev.fallbackMatch?.dbfColumn || headers[0] || '',
            targetField: prev.fallbackMatch?.targetField || 'vendorSku',
            ...patch,
          },
        },
        headers
      )
    );
  };

  const updateColumnField = (
    key: keyof DbfFieldMappingProfile['columns'],
    value: string
  ) => {
    soundFx.playKeyClick();
    setProfile((prev) =>
      syncDbfProfileFields(
        {
          ...prev,
          columns: {
            ...prev.columns,
            [key]: value || undefined,
          },
        },
        headers
      )
    );
  };

  const handleResetDefaults = () => {
    soundFx.playKeyClick();
    clearSavedDbfMappingProfile(tableType);
    setHasSavedDefault(false);
    setProfile(buildDefaultDbfMappingProfile(headers, tableType, null));
  };

  const handleConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    soundFx.playCountConfirmed();
    onConfirm(syncDbfProfileFields(profile, headers), saveAsDefault);
  };

  const tableLabel =
    tableType === 'product'
      ? 'Product & Stock DBF (PRODUCT.DBF)'
      : tableType === 'sales'
        ? 'Sales Transactions DBF (TRANS.DBF / INVOICE.DBF)'
        : 'Purchase Order DBF (POITEM.DBF / PO.DBF)';

  const totalMatched = diagnostics.matchedPrimary + diagnostics.matchedFallback;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-4 overflow-y-auto">
      <div className="bg-slate-900 border border-slate-700 rounded-2xl sm:rounded-3xl max-w-4xl w-full overflow-hidden shadow-2xl flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-slate-800 flex items-center justify-between gap-3 bg-slate-950/60">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center shrink-0">
              <Database className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm sm:text-base font-extrabold text-white truncate">
                  DBF Field Matching &amp; Column Mapping
                </h2>
                <span className="text-[11px] font-mono font-bold text-amber-300 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-md">
                  {fileName}
                </span>
                {hasSavedDefault && (
                  <span className="text-[11px] font-mono text-emerald-400">
                    Saved Profile Active
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 truncate">
                {tableLabel} &bull; {headers.length} columns &bull;{' '}
                <span className="font-mono tabular-nums text-slate-200">{rows.length}</span> records
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleConfirm} className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
          {/* Live Match Diagnostics Bar */}
          <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 sm:p-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                <span className="text-xs font-extrabold uppercase tracking-wider text-slate-200">
                  Live Catalog Match Diagnostics ({catalogItems.length} Existing Products)
                </span>
              </div>
              <span className="text-xs font-mono tabular-nums text-emerald-400 font-bold">
                {totalMatched} of {diagnostics.totalRows} DBF rows matched to existing products
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5">
                <span className="text-[10px] uppercase tracking-wider text-slate-400 block">
                  Total DBF Rows
                </span>
                <span className="text-base sm:text-lg font-extrabold font-mono tabular-nums text-white">
                  {diagnostics.totalRows}
                </span>
              </div>
              <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-2.5">
                <span className="text-[10px] uppercase tracking-wider text-emerald-300 block">
                  Matched via Primary
                </span>
                <span className="text-base sm:text-lg font-extrabold font-mono tabular-nums text-emerald-400">
                  {diagnostics.matchedPrimary}
                </span>
              </div>
              <div className="bg-cyan-500/10 border border-cyan-500/30 rounded-xl p-2.5">
                <span className="text-[10px] uppercase tracking-wider text-cyan-300 block">
                  Matched via Fallback
                </span>
                <span className="text-base sm:text-lg font-extrabold font-mono tabular-nums text-cyan-400">
                  {diagnostics.matchedFallback}
                </span>
              </div>
              <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-2.5">
                <span className="text-[10px] uppercase tracking-wider text-amber-300 block">
                  New / Unmatched
                </span>
                <span className="text-base sm:text-lg font-extrabold font-mono tabular-nums text-amber-400">
                  {diagnostics.unmatchedNew}
                </span>
              </div>
            </div>
          </div>

          {/* Step 1: Product Matching Rules (Primary + Fallback) */}
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-xs sm:text-sm font-extrabold text-white flex items-center gap-2">
                  <Search className="w-4 h-4 text-amber-400" />
                  <span>Step 1: Match Incoming DBF Records to Existing Products</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Choose which DBF field matches against your existing ScanCount product database first, plus an optional fallback field.
                </p>
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none shrink-0">
                <input
                  type="checkbox"
                  checked={profile.normalizeLeadingZeros}
                  onChange={(e) => {
                    soundFx.playKeyClick();
                    setProfile((prev) =>
                      syncDbfProfileFields(
                        {
                          ...prev,
                          normalizeLeadingZeros: e.target.checked,
                        },
                        headers
                      )
                    );
                  }}
                  className="rounded border-slate-700 bg-slate-900 text-amber-500 focus:ring-amber-500"
                />
                <span>Match UPCs with or without leading zeros</span>
              </label>
            </div>

            {/* Primary Key Matching Row */}
            <div className="p-3.5 rounded-xl bg-slate-900 border border-emerald-500/30 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold text-emerald-400 uppercase tracking-wider">
                  1. Primary Matching Key (Required)
                </span>
                <span className="text-[11px] font-mono text-slate-400">
                  Checked first for every row
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-11 gap-2.5 items-center">
                <div className="sm:col-span-5">
                  <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                    Incoming DBF Column
                  </label>
                  <select
                    value={profile.primaryMatch.dbfColumn}
                    onChange={(e) => updatePrimaryMatch({ dbfColumn: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
                  >
                    {headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="hidden sm:flex sm:col-span-1 items-center justify-center pt-5 text-emerald-400">
                  <ArrowRight className="w-4 h-4" />
                </div>

                <div className="sm:col-span-5">
                  <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                    Match Against Existing Product Field
                  </label>
                  <select
                    value={profile.primaryMatch.targetField}
                    onChange={(e) =>
                      updatePrimaryMatch({
                        targetField: e.target.value as CatalogMatchTargetField,
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400"
                  >
                    {TARGET_FIELD_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* Fallback Key Matching Row */}
            <div className="p-3.5 rounded-xl bg-slate-900 border border-cyan-500/25 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={Boolean(profile.fallbackMatch)}
                    onChange={(e) => handleToggleFallback(e.target.checked)}
                    className="rounded border-slate-700 bg-slate-950 text-cyan-500 focus:ring-cyan-500"
                  />
                  <span className="text-xs font-extrabold text-cyan-300 uppercase tracking-wider">
                    2. Fallback Matching Key (If Primary Doesn&apos;t Match)
                  </span>
                </label>
                <span className="text-[11px] font-mono text-slate-400">
                  {profile.fallbackMatch ? 'Active' : 'Disabled'}
                </span>
              </div>

              {profile.fallbackMatch && (
                <div className="grid grid-cols-1 sm:grid-cols-11 gap-2.5 items-center pt-1">
                  <div className="sm:col-span-5">
                    <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                      Fallback DBF Column
                    </label>
                    <select
                      value={profile.fallbackMatch.dbfColumn}
                      onChange={(e) => updateFallbackMatch({ dbfColumn: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-cyan-400"
                    >
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="hidden sm:flex sm:col-span-1 items-center justify-center pt-5 text-cyan-400">
                    <ArrowRight className="w-4 h-4" />
                  </div>

                  <div className="sm:col-span-5">
                    <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                      Match Against Existing Product Field
                    </label>
                    <select
                      value={profile.fallbackMatch.targetField}
                      onChange={(e) =>
                        updateFallbackMatch({
                          targetField: e.target.value as CatalogMatchTargetField,
                        })
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:border-cyan-400"
                    >
                      {TARGET_FIELD_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Step 2: DBF Data Column Mapping */}
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs sm:text-sm font-extrabold text-white flex items-center gap-2">
                <Layers className="w-4 h-4 text-amber-400" />
                <span>Step 2: Map DBF Data Columns</span>
              </h3>
              <button
                type="button"
                onClick={handleResetDefaults}
                className="text-xs text-slate-400 hover:text-amber-300 flex items-center gap-1 cursor-pointer transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset to Auto-Detect</span>
              </button>
            </div>

            {tableType === 'product' && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  { key: 'skuCol', label: 'SKU / Barcode Column' },
                  { key: 'nameCol', label: 'Product Name / Description' },
                  { key: 'expectedQtyCol', label: 'On-Hand Stock (ON_HAND / QOH)' },
                  { key: 'costCol', label: 'Unit Cost (COST)' },
                  { key: 'sellingPriceCol', label: 'Selling Price (PRICE / RETAIL)' },
                  { key: 'categoryCol', label: 'Department / Category (DEPT)' },
                  { key: 'vendorCol', label: 'Vendor Name (VENDOR)' },
                  { key: 'vendorSkuCol', label: 'Vendor Part # (VEND_PART)' },
                  { key: 'onOrderQtyCol', label: 'On-Order Qty (ON_ORDER)' },
                  { key: 'reorderPointCol', label: 'Minimum Stock / Reorder Level (REORDER)' },
                  { key: 'restockLevelCol', label: 'Order Up To / Max (MAX_STOCK)' },
                  { key: 'unitsPerCaseCol', label: 'Case Pack Size (CASE_PACK)' },
                ].map((field) => (
                  <div key={field.key}>
                    <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                      {field.label}
                    </label>
                    <select
                      value={(profile.columns as any)[field.key] || ''}
                      onChange={(e) =>
                        updateColumnField(
                          field.key as keyof DbfFieldMappingProfile['columns'],
                          e.target.value
                        )
                      }
                      className="w-full px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                    >
                      <option value="">-- Not Mapped --</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}

            {tableType === 'sales' && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  { key: 'skuCol', label: 'SKU / Item Code Column' },
                  { key: 'nameCol', label: 'Item Description (DESCR)' },
                  { key: 'qtySoldCol', label: 'Quantity Sold (QTY)' },
                  { key: 'sellingPriceCol', label: 'Unit Selling Price (PRICE)' },
                  { key: 'extPriceCol', label: 'Extended Total (EXT_PRICE)' },
                  { key: 'costCol', label: 'Unit Cost (COST)' },
                  { key: 'invoiceCol', label: 'Invoice / Trans # (INVOICE)' },
                  { key: 'dateCol', label: 'Sale Date (SALE_DATE)' },
                  { key: 'clerkCol', label: 'Clerk / Register (CLERK)' },
                ].map((field) => (
                  <div key={field.key}>
                    <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                      {field.label}
                    </label>
                    <select
                      value={(profile.columns as any)[field.key] || ''}
                      onChange={(e) =>
                        updateColumnField(
                          field.key as keyof DbfFieldMappingProfile['columns'],
                          e.target.value
                        )
                      }
                      className="w-full px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                    >
                      <option value="">-- Not Mapped --</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}

            {tableType === 'po' && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  { key: 'poNumCol', label: 'PO Number (PO_NUM / PONO)' },
                  { key: 'skuCol', label: 'SKU / Barcode (SKU)' },
                  { key: 'vendorSkuCol', label: 'Vendor Part # (VEND_PART)' },
                  { key: 'nameCol', label: 'Description (DESCR)' },
                  { key: 'qtyOrderedCol', label: 'Qty Ordered (QTY_ORD)' },
                  { key: 'qtyReceivedCol', label: 'Qty Already Received (QTY_REC)' },
                  { key: 'costCol', label: 'Order Cost (COST)' },
                  { key: 'vendorCol', label: 'Vendor (VENDOR)' },
                  { key: 'dateCol', label: 'Order Date (ORDER_DATE)' },
                ].map((field) => (
                  <div key={field.key}>
                    <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                      {field.label}
                    </label>
                    <select
                      value={(profile.columns as any)[field.key] || ''}
                      onChange={(e) =>
                        updateColumnField(
                          field.key as keyof DbfFieldMappingProfile['columns'],
                          e.target.value
                        )
                      }
                      className="w-full px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                    >
                      <option value="">-- Not Mapped --</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Step 3: Live Sample Row Preview & Match Verification */}
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs sm:text-sm font-extrabold text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-emerald-400" />
                <span>Step 3: Live DBF Sample Rows &amp; Product Match Preview</span>
              </h3>
              <span className="text-[11px] font-mono text-slate-400">
                Showing first {diagnostics.sampleMatches.length} rows
              </span>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-900 border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                    <th className="py-2.5 px-3 font-bold">Row</th>
                    <th className="py-2.5 px-3 font-bold text-emerald-300">
                      Primary ({profile.primaryMatch.dbfColumn || '—'})
                    </th>
                    {profile.fallbackMatch && (
                      <th className="py-2.5 px-3 font-bold text-cyan-300">
                        Fallback ({profile.fallbackMatch.dbfColumn})
                      </th>
                    )}
                    <th className="py-2.5 px-3 font-bold">Matched Existing ScanCount Product</th>
                    {headers.slice(0, 4).map((h) => (
                      <th key={h} className="py-2.5 px-3 font-mono font-bold text-slate-300">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 bg-slate-950">
                  {diagnostics.sampleMatches.map((sample) => (
                    <tr key={sample.rowIndex} className="hover:bg-slate-900/50">
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-500">
                        #{sample.rowIndex + 1}
                      </td>
                      <td className="py-2 px-3 font-mono text-emerald-300">
                        {sample.primaryValue || '—'}
                      </td>
                      {profile.fallbackMatch && (
                        <td className="py-2 px-3 font-mono text-cyan-300">
                          {sample.fallbackValue || '—'}
                        </td>
                      )}
                      <td className="py-2 px-3">
                        {sample.matchedItem ? (
                          <div className="flex flex-col">
                            <span className="font-bold text-white truncate max-w-[220px]">
                              {sample.matchedItem.name}
                            </span>
                            <span
                              className={`text-[11px] font-mono ${
                                sample.matchedVia === 'primary'
                                  ? 'text-emerald-400'
                                  : 'text-cyan-400'
                              }`}
                            >
                              SKU {sample.matchedItem.sku} &bull; Matched via{' '}
                              {sample.matchedVia === 'primary' ? 'Primary' : 'Fallback'}
                            </span>
                          </div>
                        ) : (
                          <span className="text-[11px] font-mono text-amber-400">
                            New Product (No catalog match)
                          </span>
                        )}
                      </td>
                      {headers.slice(0, 4).map((h, cIdx) => (
                        <td
                          key={h}
                          className="py-2 px-3 font-mono text-slate-300 truncate max-w-[140px]"
                        >
                          {sample.rawRow[cIdx] || '—'}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Footer Controls */}
          <div className="pt-2 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={saveAsDefault}
                onChange={(e) => {
                  soundFx.playKeyClick();
                  setSaveAsDefault(e.target.checked);
                }}
                className="rounded border-slate-700 bg-slate-950 text-amber-500 focus:ring-amber-500"
              />
              <span>
                Save my selected DBF field mapping as the default for future syncs and auto-polling
              </span>
            </label>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer transition-colors shadow-lg shadow-amber-500/20"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{actionLabel || 'Confirm Mapping & Import DBF'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
