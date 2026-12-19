import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import {
  Upload,
  RotateCcw,
  Volume2,
  VolumeX,
  ShieldCheck,
  Trash2,
  CheckCircle2,
  AlertCircle,
  ChevronRight,
  Building2,
  MapPin,
  UserCheck,
  Database,
  Layers,
  Plus,
  FileText,
  Copy,
  Check,
  GitCommit,
  Smartphone,
  Tag,
  Truck,
  Pencil,
  Package,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Download,
  RefreshCw,
  Loader2,
  ShieldAlert,
  Settings2,
} from 'lucide-react';
import {
  DEFAULT_LOGO_URL,
  DEFAULT_COMPANY_NAME,
  processLogoFile,
  saveCompanyLogo,
  resetCompanyLogo,
  saveCompanyName,
  resetCompanyName,
  getEffectiveCompanyName,
  getCompanyAddress,
  saveCompanyAddress,
  resetCompanyAddress,
  getCounterName,
  saveCounterName,
  resetCounterName,
} from '../utils/branding';
import {
  getCombinedCategories,
  saveCustomCategory,
  removeSavedCategory,
  loadCategoryFriendlyNames,
  setCategoryFriendlyName,
  getCombinedItemTypes,
  saveCustomItemType,
  removeSavedItemType,
  ManagedVendor,
  getCombinedManagedVendors,
  saveManagedVendor,
  removeSavedVendor,
  resolveVendorDisplayName,
  valuesMatchVendorId,
} from '../utils/categories';
import { getCombinedLocations } from '../utils/locations';
import { syncVendorChangesAcrossSalesAndPos } from '../services/localProductDb';
import { InventoryItem } from '../types/inventory';
import { soundFx } from '../utils/audio';
import { AppTopBar } from './AppTopBar';
import {
  APP_VERSION_TAG,
  APP_BUILD_NUMBER,
  APP_PACKAGE_ID,
  APP_APK_FILENAME,
  APP_TARGET_SDK,
  APP_SIGNING_CHANNEL,
  APP_GITHUB_REPO,
  RELEASE_NOTES_HISTORY,
  ReleaseCategoryKey,
  formatVersionReleaseNotesMarkdown,
  formatAllReleaseNotesMarkdown,
} from '../utils/version';
import {
  UpdateCheckResult,
  UpdateDownloadProgress,
  checkForGitHubUpdates,
  getConfiguredGitHubRepo,
  getInstalledAppVersionInfo,
  getLastUpdateCheckTimestamp,
  isNativeAndroidUpdaterAvailable,
  openGitHubReleasePage,
  openNativeInstallUnknownAppsSettings,
  retryPendingNativeApkInstall,
  saveGitHubRepoOverride,
  startApkUpdateInstall,
  subscribeToNativeUpdateProgress,
  formatBytes,
  extractReleaseSummaryLines,
} from '../services/appUpdater';

export type SettingsSubPage =
  | 'hub'
  | 'branding'
  | 'categories'
  | 'item_types'
  | 'vendors'
  | 'audio'
  | 'database'
  | 'updates'
  | 'releases';

interface SettingsScreenProps {
  companyLogo: string | null;
  onUpdateCompanyLogo: (newLogo: string | null) => void;
  companyName: string | null;
  onUpdateCompanyName: (newName: string | null) => void;
  counterName?: string | null;
  onUpdateCounterName?: (newCounterName: string | null) => void;
  localDbCount: number;
  sessionItemCount: number;
  sessionItems?: InventoryItem[];
  initialSubPage?: SettingsSubPage;
  onRemoveCategoryFromProducts?: (categoryName: string) => void;
  onRemoveItemTypeFromProducts?: (itemTypeName: string) => void;
  onUpdateVendorOnProducts?: (params: {
    oldName?: string;
    newName?: string;
    vendorId?: string;
  }) => void;
  onOpenCategoryInProducts?: (categoryName: string) => void;
  onOpenItemTypeInProducts?: (itemTypeName: string) => void;
  isDbSaving?: boolean;
  onBack: () => void;
  onOpenLocations: () => void;
  onOpenDbSafety: () => void;
  onOpenDeleteAllScreen: () => void;
}

export function SettingsScreen({
  companyLogo,
  onUpdateCompanyLogo,
  companyName,
  onUpdateCompanyName,
  counterName,
  onUpdateCounterName,
  localDbCount,
  sessionItemCount,
  sessionItems = [],
  initialSubPage,
  onRemoveCategoryFromProducts,
  onRemoveItemTypeFromProducts,
  onUpdateVendorOnProducts,
  onOpenCategoryInProducts,
  onOpenItemTypeInProducts,
  onBack,
  onOpenLocations,
  onOpenDbSafety,
  onOpenDeleteAllScreen,
}: SettingsScreenProps) {
  const [activeSubPage, setActiveSubPage] = useState<SettingsSubPage>(
    () => initialSubPage || 'hub'
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => soundFx.isEnabled());
  const [isUploadingLogo, setIsUploadingLogo] = useState<boolean>(false);
  const [companyNameInput, setCompanyNameInput] = useState<string>(() => companyName || '');
  const [savedCompanyAddress, setSavedCompanyAddress] = useState<string | null>(() =>
    getCompanyAddress()
  );
  const [companyAddressInput, setCompanyAddressInput] = useState<string>(
    () => getCompanyAddress() || ''
  );
  const [savedCounterName, setSavedCounterName] = useState<string | null>(() =>
    counterName !== undefined ? counterName : getCounterName()
  );
  const [counterNameInput, setCounterNameInput] = useState<string>(
    () => (counterName !== undefined ? counterName : getCounterName()) || ''
  );
  const [newCategoryInput, setNewCategoryInput] = useState<string>('');
  const [newCategoryFriendlyInput, setNewCategoryFriendlyInput] = useState<string>('');
  const [categoriesVersion, setCategoriesVersion] = useState<number>(0);
  const [confirmDeleteCategory, setConfirmDeleteCategory] = useState<string | null>(null);
  const [categoryFriendlyNames, setCategoryFriendlyNamesState] = useState<Record<string, string>>(
    () => loadCategoryFriendlyNames()
  );
  const [editingFriendlyCategory, setEditingFriendlyCategory] = useState<string | null>(null);
  const [editingFriendlyValue, setEditingFriendlyValue] = useState<string>('');
  const [expandedCategoryProducts, setExpandedCategoryProducts] = useState<Record<string, boolean>>(
    {}
  );

  // Item Types state
  const [newItemTypeInput, setNewItemTypeInput] = useState<string>('');
  const [itemTypesVersion, setItemTypesVersion] = useState<number>(0);
  const [confirmDeleteItemType, setConfirmDeleteItemType] = useState<string | null>(null);
  const [expandedItemTypeProducts, setExpandedItemTypeProducts] = useState<Record<string, boolean>>(
    {}
  );

  // Vendors state
  const [newVendorNameInput, setNewVendorNameInput] = useState<string>('');
  const [newVendorIdInput, setNewVendorIdInput] = useState<string>('');
  const [vendorsVersion, setVendorsVersion] = useState<number>(0);
  const [editingVendorTarget, setEditingVendorTarget] = useState<string | null>(null);
  const [editingVendorNameInput, setEditingVendorNameInput] = useState<string>('');
  const [editingVendorIdInput, setEditingVendorIdInput] = useState<string>('');
  const [confirmDeleteVendor, setConfirmDeleteVendor] = useState<string | null>(null);

  const [bannerMsg, setBannerMsg] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [releaseCategoryFilter, setReleaseCategoryFilter] = useState<'all' | ReleaseCategoryKey>('all');
  const [copiedReleaseKey, setCopiedReleaseKey] = useState<string | null>(null);

  // GitHub App Updates state
  const installedVersionInfo = React.useMemo(() => getInstalledAppVersionInfo(), []);
  const isNativeAndroidUpdater = React.useMemo(() => isNativeAndroidUpdaterAvailable(), []);
  const [githubRepo, setGithubRepo] = useState<string>(() => getConfiguredGitHubRepo());
  const [githubRepoInput, setGithubRepoInput] = useState<string>(() => getConfiguredGitHubRepo());
  const [isEditingGithubRepo, setIsEditingGithubRepo] = useState<boolean>(
    () => !getConfiguredGitHubRepo()
  );
  const [isCheckingUpdate, setIsCheckingUpdate] = useState<boolean>(false);
  const [updateCheckResult, setUpdateCheckResult] = useState<UpdateCheckResult | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [lastUpdateCheckAt, setLastUpdateCheckAt] = useState<string | null>(() =>
    getLastUpdateCheckTimestamp()
  );
  const [downloadProgress, setDownloadProgress] = useState<UpdateDownloadProgress>({
    phase: 'idle',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    message: '',
  });

  useEffect(() => {
    return subscribeToNativeUpdateProgress((progress) => {
      setDownloadProgress(progress);
      if (progress.phase === 'error') {
        soundFx.playNotFound();
        showFeedback(progress.message || 'Update download failed.', 'error');
      } else if (progress.phase === 'installing') {
        soundFx.playCountConfirmed();
      }
    });
  }, []);

  const handleCheckForUpdates = async (repoOverride?: string) => {
    soundFx.playKeyClick();
    const targetRepo = (repoOverride ?? githubRepo).trim();
    if (!targetRepo) {
      setIsEditingGithubRepo(true);
      setUpdateError(
        'Enter your GitHub repository (owner/repo) below so ScanCount can check GitHub Releases.'
      );
      return;
    }

    setIsCheckingUpdate(true);
    setUpdateError(null);
    try {
      const result = await checkForGitHubUpdates(targetRepo);
      setUpdateCheckResult(result);
      setLastUpdateCheckAt(result.checkedAt);
      if (result.status === 'update_available') {
        soundFx.playCountConfirmed();
        showFeedback(result.message, 'success');
      } else {
        showFeedback(result.message, 'success');
      }
    } catch (err: unknown) {
      soundFx.playNotFound();
      const message =
        err instanceof Error ? err.message : 'Failed to check GitHub for updates.';
      setUpdateError(message);
      showFeedback(message, 'error');
    } finally {
      setIsCheckingUpdate(false);
    }
  };

  const handleSaveGithubRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    soundFx.playKeyClick();
    const trimmed = githubRepoInput.trim();
    if (!trimmed) {
      saveGitHubRepoOverride('');
      const fallback = getConfiguredGitHubRepo();
      setGithubRepo(fallback);
      setGithubRepoInput(fallback);
      setIsEditingGithubRepo(!fallback);
      setUpdateError(null);
      showFeedback(
        fallback
          ? `Restored build default repository (${fallback}).`
          : 'Cleared GitHub repository setting.',
        'success'
      );
      return;
    }
    const saved = saveGitHubRepoOverride(trimmed);
    if (!saved) {
      soundFx.playNotFound();
      setUpdateError('Please enter a valid GitHub repository like owner/repo or a https://github.com/owner/repo URL.');
      return;
    }
    setGithubRepo(saved);
    setGithubRepoInput(saved);
    setIsEditingGithubRepo(false);
    setUpdateError(null);
    await handleCheckForUpdates(saved);
  };

  const handleInstallUpdate = () => {
    if (!updateCheckResult?.latest) return;
    soundFx.playKeyClick();
    setUpdateError(null);

    if (isNativeAndroidUpdater) {
      setDownloadProgress({
        phase: 'downloading',
        progress: 0,
        downloadedBytes: 0,
        totalBytes: updateCheckResult.latest.apkAsset?.size || 0,
        message: 'Starting download from GitHub Releases...',
      });
    }

    const res = startApkUpdateInstall(updateCheckResult.latest);
    if (!res.started) {
      soundFx.playNotFound();
      const msg = res.error || 'Could not start APK download.';
      setUpdateError(msg);
      setDownloadProgress({
        phase: 'error',
        progress: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        message: msg,
      });
      showFeedback(msg, 'error');
      return;
    }

    if (res.mode === 'web') {
      soundFx.playCountConfirmed();
      showFeedback(
        `Downloading ${updateCheckResult.latest.apkAsset?.name || 'ScanCount APK'} from GitHub...`,
        'success'
      );
    }
  };

  const handleOpenUpdatesAndCheck = () => {
    handleOpenSubPage('updates');
    if (githubRepo && !isCheckingUpdate) {
      void handleCheckForUpdates(githubRepo);
    }
  };

  const handleCopyReleaseText = (text: string, key: string, label: string) => {
    soundFx.playKeyClick();
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopiedReleaseKey(key);
    showFeedback(label, 'success');
    window.setTimeout(() => {
      setCopiedReleaseKey((prev) => (prev === key ? null : prev));
    }, 2200);
  };

  const forceScrollToTop = () => {
    if (typeof window === 'undefined') return;
    try {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
    } catch {
      window.scrollTo(0, 0);
    }
    if (document.scrollingElement) {
      document.scrollingElement.scrollTop = 0;
    }
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    const rootEl = document.getElementById('root');
    if (rootEl) rootEl.scrollTop = 0;
    if (containerRef.current) containerRef.current.scrollTop = 0;
    if (mainRef.current) mainRef.current.scrollTop = 0;
  };

  useLayoutEffect(() => {
    forceScrollToTop();
    const rafId = window.requestAnimationFrame(() => {
      forceScrollToTop();
    });
    const timerId = window.setTimeout(() => {
      forceScrollToTop();
    }, 30);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
  }, [activeSubPage]);

  useEffect(() => {
    setCompanyNameInput(companyName || '');
  }, [companyName]);

  useEffect(() => {
    if (counterName !== undefined) {
      setSavedCounterName(counterName);
      setCounterNameInput(counterName || '');
    }
  }, [counterName]);

  useEffect(() => {
    const onItemTypesUpdated = () => setItemTypesVersion((v) => v + 1);
    window.addEventListener('scancount_item_types_updated', onItemTypesUpdated);
    return () => window.removeEventListener('scancount_item_types_updated', onItemTypesUpdated);
  }, []);

  const showFeedback = (text: string, type: 'success' | 'error' = 'success') => {
    setBannerMsg({ text, type });
    setTimeout(() => {
      setBannerMsg((prev) => (prev?.text === text ? null : prev));
    }, 4000);
  };

  const handleOpenSubPage = (page: SettingsSubPage) => {
    soundFx.playKeyClick();
    setBannerMsg(null);
    setConfirmDeleteCategory(null);
    setConfirmDeleteItemType(null);
    forceScrollToTop();
    setActiveSubPage(page);
  };

  useEffect(() => {
    if (initialSubPage) {
      setActiveSubPage(initialSubPage);
    }
  }, [initialSubPage]);

  const handleTopBarBack = () => {
    if (activeSubPage !== 'hub' && !initialSubPage) {
      setBannerMsg(null);
      setConfirmDeleteCategory(null);
      setConfirmDeleteItemType(null);
      forceScrollToTop();
      setActiveSubPage('hub');
    } else {
      onBack();
    }
  };

  const handleLogoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploadingLogo(true);
    soundFx.playKeyClick();
    try {
      const dataUrl = await processLogoFile(file);
      saveCompanyLogo(dataUrl);
      onUpdateCompanyLogo(dataUrl);
      soundFx.playCountConfirmed();
      showFeedback('Company logo updated and saved offline!', 'success');
    } catch (err: any) {
      soundFx.playNotFound();
      showFeedback(err?.message || 'Failed to upload company logo.', 'error');
    } finally {
      setIsUploadingLogo(false);
      e.target.value = '';
    }
  };

  const handleRestoreDefaultLogo = () => {
    soundFx.playKeyClick();
    resetCompanyLogo();
    onUpdateCompanyLogo(null);
    showFeedback('Restored default logo.', 'success');
  };

  const handleSaveCompanyName = (e: React.FormEvent) => {
    e.preventDefault();
    soundFx.playKeyClick();
    const trimmed = companyNameInput.trim();
    if (!trimmed) {
      resetCompanyName();
      onUpdateCompanyName(null);
      showFeedback(`Restored default "${DEFAULT_COMPANY_NAME}" app branding.`, 'success');
    } else {
      saveCompanyName(trimmed);
      onUpdateCompanyName(trimmed);
      soundFx.playCountConfirmed();
      showFeedback(`Company name set to "${trimmed}".`, 'success');
    }
  };

  const handleRestoreDefaultCompanyName = () => {
    soundFx.playKeyClick();
    setCompanyNameInput('');
    resetCompanyName();
    onUpdateCompanyName(null);
    showFeedback(`Restored default "${DEFAULT_COMPANY_NAME}" app branding.`, 'success');
  };

  const handleSaveCompanyAddress = (e: React.FormEvent) => {
    e.preventDefault();
    soundFx.playKeyClick();
    const trimmed = companyAddressInput.trim();
    if (!trimmed) {
      resetCompanyAddress();
      setSavedCompanyAddress(null);
      showFeedback('Cleared business address from branding.', 'success');
    } else {
      saveCompanyAddress(trimmed);
      setSavedCompanyAddress(trimmed);
      soundFx.playCountConfirmed();
      showFeedback(`Business address saved as "${trimmed}".`, 'success');
    }
  };

  const handleClearCompanyAddress = () => {
    soundFx.playKeyClick();
    setCompanyAddressInput('');
    resetCompanyAddress();
    setSavedCompanyAddress(null);
    showFeedback('Cleared business address from branding.', 'success');
  };

  const handleSaveCounterName = (e: React.FormEvent) => {
    e.preventDefault();
    soundFx.playKeyClick();
    const trimmed = counterNameInput.trim();
    if (!trimmed) {
      resetCounterName();
      setSavedCounterName(null);
      onUpdateCounterName?.(null);
      showFeedback('Cleared saved counter name.', 'success');
    } else {
      saveCounterName(trimmed);
      setSavedCounterName(trimmed);
      onUpdateCounterName?.(trimmed);
      soundFx.playCountConfirmed();
      showFeedback(`Default counter name saved as "${trimmed}".`, 'success');
    }
  };

  const handleClearCounterName = () => {
    soundFx.playKeyClick();
    setCounterNameInput('');
    resetCounterName();
    setSavedCounterName(null);
    onUpdateCounterName?.(null);
    showFeedback('Cleared saved counter name.', 'success');
  };

  const handleToggleSound = () => {
    const next = !soundEnabled;
    soundFx.setEnabled(next);
    setSoundEnabled(next);
    if (next) {
      soundFx.playScanSuccess();
    }
  };

  const effectiveBrandName = getEffectiveCompanyName(companyName);

  const allManagedCategories = React.useMemo(() => {
    const { allCategories } = getCombinedCategories(sessionItems);
    return [...allCategories].sort((a, b) => {
      if (a.toLowerCase() === 'uncategorized') return 1;
      if (b.toLowerCase() === 'uncategorized') return -1;
      return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
    });
  }, [sessionItems, categoriesVersion]);

  const { allManagedItemTypes, customItemTypeSet } = React.useMemo(() => {
    const { all, customTypes } = getCombinedItemTypes(sessionItems);
    const customSet = new Set(customTypes.map((t) => t.toLowerCase()));
    const sorted = [...all].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
    );
    return { allManagedItemTypes: sorted, customItemTypeSet: customSet };
  }, [sessionItems, itemTypesVersion]);

  const allManagedLocations = React.useMemo(() => {
    return getCombinedLocations(sessionItems);
  }, [sessionItems]);

  const allManagedVendors = React.useMemo<ManagedVendor[]>(() => {
    return getCombinedManagedVendors(sessionItems);
  }, [sessionItems, vendorsVersion]);

  const handleAddCategory = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newCategoryInput.trim();
    const cleanFriendly = newCategoryFriendlyInput.trim();
    if (!clean) {
      soundFx.playNotFound();
      showFeedback('Please enter a category name to add.', 'error');
      return;
    }
    saveCustomCategory(clean, cleanFriendly || undefined);
    setCategoryFriendlyNamesState(loadCategoryFriendlyNames());
    setNewCategoryInput('');
    setNewCategoryFriendlyInput('');
    setConfirmDeleteCategory(null);
    setCategoriesVersion((v) => v + 1);
    soundFx.playCountConfirmed();
    showFeedback(
      cleanFriendly
        ? `Added category "${clean}" with friendly name "${cleanFriendly}".`
        : `Added category "${clean}".`,
      'success'
    );
  };

  const handleSaveCategoryFriendlyName = (catName: string) => {
    soundFx.playKeyClick();
    const cleanFriendly = editingFriendlyValue.trim();
    const nextMap = setCategoryFriendlyName(catName, cleanFriendly || undefined);
    setCategoryFriendlyNamesState(nextMap);
    setEditingFriendlyCategory(null);
    setEditingFriendlyValue('');
    setCategoriesVersion((v) => v + 1);
    soundFx.playCountConfirmed();
    showFeedback(
      cleanFriendly
        ? `Saved friendly name "${cleanFriendly}" for category "${catName}".`
        : `Cleared friendly name for category "${catName}".`,
      'success'
    );
  };

  const handleRemoveCategory = (catName: string) => {
    if (catName.toLowerCase() === 'uncategorized') return;
    soundFx.playKeyClick();
    removeSavedCategory(catName);
    setCategoryFriendlyNamesState(loadCategoryFriendlyNames());
    onRemoveCategoryFromProducts?.(catName);
    setConfirmDeleteCategory(null);
    setCategoriesVersion((v) => v + 1);
    showFeedback(
      `Removed category "${catName}". Any assigned products were moved to Uncategorized.`,
      'success'
    );
  };

  const handleAddItemType = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newItemTypeInput.trim();
    if (!clean) {
      soundFx.playNotFound();
      showFeedback('Please enter an item type name to add.', 'error');
      return;
    }
    saveCustomItemType(clean);
    setNewItemTypeInput('');
    setConfirmDeleteItemType(null);
    setItemTypesVersion((v) => v + 1);
    soundFx.playCountConfirmed();
    showFeedback(`Added item type "${clean}".`, 'success');
  };

  const handleRemoveItemType = (itemTypeName: string) => {
    soundFx.playKeyClick();
    removeSavedItemType(itemTypeName);
    onRemoveItemTypeFromProducts?.(itemTypeName);
    setConfirmDeleteItemType(null);
    setItemTypesVersion((v) => v + 1);
    showFeedback(
      `Deleted item type "${itemTypeName}" and cleared it from any assigned products.`,
      'success'
    );
  };

  const handleAddVendor = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newVendorNameInput.trim();
    const cleanId = newVendorIdInput.trim();
    if (!cleanName) {
      soundFx.playNotFound();
      showFeedback('Please enter a vendor name.', 'error');
      return;
    }
    saveManagedVendor(cleanName, cleanId || undefined);
    syncVendorChangesAcrossSalesAndPos({
      oldName: cleanName,
      newName: cleanName,
      vendorId: cleanId || undefined,
    });
    onUpdateVendorOnProducts?.({
      oldName: cleanName,
      newName: cleanName,
      vendorId: cleanId || undefined,
    });
    setNewVendorNameInput('');
    setNewVendorIdInput('');
    setConfirmDeleteVendor(null);
    setVendorsVersion((v) => v + 1);
    soundFx.playCountConfirmed();
    showFeedback(
      cleanId
        ? `Added vendor "${cleanName}" (matched to DBF Vendor ID).`
        : `Added vendor "${cleanName}".`,
      'success'
    );
  };

  const handleStartEditVendor = (vendor: ManagedVendor) => {
    soundFx.playKeyClick();
    setConfirmDeleteVendor(null);
    setEditingVendorTarget(vendor.name);
    setEditingVendorNameInput(vendor.name);
    setEditingVendorIdInput(vendor.id || '');
  };

  const handleSaveEditedVendor = (originalVendor: ManagedVendor) => {
    const cleanName = editingVendorNameInput.trim();
    const cleanId = editingVendorIdInput.trim();
    if (!cleanName) {
      soundFx.playNotFound();
      showFeedback('Vendor name cannot be empty.', 'error');
      return;
    }
    saveManagedVendor(cleanName, cleanId || undefined, originalVendor.name);
    syncVendorChangesAcrossSalesAndPos({
      oldName: originalVendor.name,
      newName: cleanName,
      vendorId: cleanId || originalVendor.id || undefined,
    });
    onUpdateVendorOnProducts?.({
      oldName: originalVendor.name,
      newName: cleanName,
      vendorId: cleanId || originalVendor.id || undefined,
    });
    setEditingVendorTarget(null);
    setEditingVendorNameInput('');
    setEditingVendorIdInput('');
    setVendorsVersion((v) => v + 1);
    soundFx.playCountConfirmed();
    showFeedback(`Updated vendor "${cleanName}".`, 'success');
  };

  const handleRemoveVendor = (vendor: ManagedVendor) => {
    soundFx.playKeyClick();
    removeSavedVendor(vendor.name);
    syncVendorChangesAcrossSalesAndPos({
      oldName: vendor.name,
      newName: undefined,
      vendorId: vendor.id,
    });
    onUpdateVendorOnProducts?.({
      oldName: vendor.name,
      newName: undefined,
      vendorId: vendor.id,
    });
    setConfirmDeleteVendor(null);
    if (editingVendorTarget === vendor.name) {
      setEditingVendorTarget(null);
    }
    setVendorsVersion((v) => v + 1);
    showFeedback(`Removed vendor "${vendor.name}".`, 'success');
  };

  const topBarTitle =
    activeSubPage === 'branding'
      ? 'Branding'
      : activeSubPage === 'categories'
      ? 'Categories'
      : activeSubPage === 'item_types'
      ? 'Item Types'
      : activeSubPage === 'vendors'
      ? 'Vendors'
      : activeSubPage === 'audio'
      ? 'Scanner Audio'
      : activeSubPage === 'database'
      ? 'Database'
      : activeSubPage === 'updates'
      ? 'App Updates'
      : activeSubPage === 'releases'
      ? 'Release Notes'
      : 'Settings';

  return (
    <div
      ref={containerRef}
      className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-start"
    >
      {/* Standardized Top Header */}
      <AppTopBar
        title={topBarTitle}
        companyLogo={companyLogo}
        onBack={handleTopBarBack}
        backLabel={activeSubPage === 'hub' || initialSubPage ? 'Back' : 'Back to Settings'}
      />

      {/* Settings Content */}
      <main
        ref={mainRef}
        className="flex-1 max-w-4xl w-full mx-auto px-3.5 sm:px-6 pt-3.5 sm:pt-5 pb-[max(env(safe-area-inset-bottom,0px),5rem)] md:pb-10 space-y-5 flex flex-col justify-start"
      >
        {bannerMsg && (
          <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
            <div
              className={`px-4 py-3.5 rounded-2xl border shadow-2xl shadow-black/80 backdrop-blur-md flex items-center justify-between gap-2.5 text-xs font-bold ${
                bannerMsg.type === 'success'
                  ? 'bg-slate-900/95 border-emerald-500/50 text-emerald-200'
                  : 'bg-slate-900/95 border-rose-500/50 text-rose-200'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {bannerMsg.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                )}
                <span className="leading-snug">{bannerMsg.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setBannerMsg(null)}
                className="text-xs opacity-75 hover:opacity-100 cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* MAIN SETTINGS HUB */}
        {activeSubPage === 'hub' && (
          <div className="space-y-4">
            <div className="px-1">
              <h2 className="text-base sm:text-lg font-extrabold text-white">
                Application Settings
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Select a section below to customize your branding, product categories, item types, scanner audio, or offline database tools.
              </p>
            </div>

            <div className="space-y-3.5">
              {/* 1. Branding Button */}
              <button
                type="button"
                onClick={() => handleOpenSubPage('branding')}
                className="w-full p-5 sm:p-6 rounded-2xl sm:rounded-3xl bg-slate-900 hover:bg-slate-800/90 border border-slate-800 hover:border-sky-400/50 text-left transition-all cursor-pointer flex items-center justify-between gap-4 group shadow-sm"
              >
                <div className="flex items-start gap-4 min-w-0">
                  <div className="w-12 h-12 rounded-2xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 shrink-0 group-hover:bg-sky-500 group-hover:text-slate-950 transition-colors">
                    <Building2 className="w-6 h-6" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <h3 className="text-base sm:text-lg font-extrabold text-white group-hover:text-sky-300 transition-colors">
                      Branding
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                      Set your company name, business address, custom logo, and default counter&apos;s name for reports and exports.
                    </p>
                    <div className="pt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-slate-400">
                      <span className="text-amber-300 font-semibold">{effectiveBrandName}</span>
                      {savedCompanyAddress && (
                        <>
                          <span aria-hidden="true">&bull;</span>
                          <span className="truncate max-w-[200px]">{savedCompanyAddress}</span>
                        </>
                      )}
                      <span aria-hidden="true">&bull;</span>
                      <span>
                        Counter: {savedCounterName ? savedCounterName : 'Not set'}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="w-9 h-9 rounded-xl bg-slate-950 border border-slate-800 group-hover:border-sky-400/40 flex items-center justify-center shrink-0">
                  <ChevronRight className="w-5 h-5 text-slate-400 group-hover:text-sky-400 transition-colors" />
                </div>
              </button>

              {/* 2. Categories Button */}
              <button
                type="button"
                onClick={() => handleOpenSubPage('categories')}
                className="w-full p-5 sm:p-6 rounded-2xl sm:rounded-3xl bg-slate-900 hover:bg-slate-800/90 border border-slate-800 hover:border-amber-500/50 text-left transition-all cursor-pointer flex items-center justify-between gap-4 group shadow-sm"
              >
                <div className="flex items-start gap-4 min-w-0">
                  <div className="w-12 h-12 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0 group-hover:bg-amber-500 group-hover:text-slate-950 transition-colors">
                    <Layers className="w-6 h-6" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <h3 className="text-base sm:text-lg font-extrabold text-white group-hover:text-amber-400 transition-colors">
                      Categories
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                      Manage product categories, set custom friendly names for each category, and view assigned products.
                    </p>
                    <div className="pt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-slate-400">
                      <span className="text-amber-300 font-semibold">
                        {allManagedCategories.length} Active Categories
                      </span>
                      <span aria-hidden="true">&bull;</span>
                      <span>Friendly Names &amp; Product Lists</span>
                    </div>
                  </div>
                </div>
                <div className="w-9 h-9 rounded-xl bg-slate-950 border border-slate-800 group-hover:border-amber-500/40 flex items-center justify-center shrink-0">
                  <ChevronRight className="w-5 h-5 text-slate-400 group-hover:text-amber-400 transition-colors" />
                </div>
              </button>

              {/* 2a. Item Types Button */}
              <button
                type="button"
                onClick={() => handleOpenSubPage('item_types')}
                className="w-full p-5 sm:p-6 rounded-2xl sm:rounded-3xl bg-slate-900 hover:bg-slate-800/90 border border-slate-800 hover:border-violet-500/50 text-left transition-all cursor-pointer flex items-center justify-between gap-4 group shadow-sm"
              >
                <div className="flex items-start gap-4 min-w-0">
                  <div className="w-12 h-12 rounded-2xl bg-violet-500/15 border border-violet-500/30 flex items-center justify-center text-violet-400 shrink-0 group-hover:bg-violet-500 group-hover:text-slate-950 transition-colors">
                    <Tag className="w-6 h-6" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <h3 className="text-base sm:text-lg font-extrabold text-white group-hover:text-violet-300 transition-colors">
                      Item Types
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                      Manage product item types (Single, 6-Pack, 12-Pack, Case, Bottle, Can, etc.), add custom types, view assigned products, or delete types.
                    </p>
                    <div className="pt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-slate-400">
                      <span className="text-violet-300 font-semibold">
                        {allManagedItemTypes.length} Active {allManagedItemTypes.length === 1 ? 'Item Type' : 'Item Types'}
                      </span>
                      <span aria-hidden="true">&bull;</span>
                      <span>Add, Inspect &amp; Delete Types</span>
                    </div>
                  </div>
                </div>
                <div className="w-9 h-9 rounded-xl bg-slate-950 border border-slate-800 group-hover:border-violet-500/40 flex items-center justify-center shrink-0">
                  <ChevronRight className="w-5 h-5 text-slate-400 group-hover:text-violet-300 transition-colors" />
                </div>
              </button>

              {/* 2b. Vendors Button */}
              <button
                type="button"
                onClick={() => handleOpenSubPage('vendors')}
                className="w-full p-5 sm:p-6 rounded-2xl sm:rounded-3xl bg-slate-900 hover:bg-slate-800/90 border border-slate-800 hover:border-emerald-500/50 text-left transition-all cursor-pointer flex items-center justify-between gap-4 group shadow-sm"
              >
                <div className="flex items-start gap-4 min-w-0">
                  <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0 group-hover:bg-emerald-500 group-hover:text-slate-950 transition-colors">
                    <Truck className="w-6 h-6" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <h3 className="text-base sm:text-lg font-extrabold text-white group-hover:text-emerald-400 transition-colors">
                      Vendors
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                      Add or edit vendors with a display name and an optional vendor ID used to match sales from MicroBiz .DBF files.
                    </p>
                    <div className="pt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-slate-400">
                      <span className="text-emerald-300 font-semibold">
                        {allManagedVendors.length} Active {allManagedVendors.length === 1 ? 'Vendor' : 'Vendors'}
                      </span>
                      <span aria-hidden="true">&bull;</span>
                      <span>Add or Edit Vendor Name &amp; Optional DBF ID</span>
                    </div>
                  </div>
                </div>
                <div className="w-9 h-9 rounded-xl bg-slate-950 border border-slate-800 group-hover:border-emerald-500/40 flex items-center justify-center shrink-0">
                  <ChevronRight className="w-5 h-5 text-slate-400 group-hover:text-emerald-400 transition-colors" />
                </div>
              </button>

              {/* 3. Locations Button (Moved to Settings) */}
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  forceScrollToTop();
                  onOpenLocations();
                }}
                className="w-full p-5 sm:p-6 rounded-2xl sm:rounded-3xl bg-slate-900 hover:bg-slate-800/90 border border-slate-800 hover:border-cyan-400/50 text-left transition-all cursor-pointer flex items-center justify-between gap-4 group shadow-sm"
              >
                <div className="flex items-start gap-4 min-w-0">
                  <div className="w-12 h-12 rounded-2xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-300 shrink-0 group-hover:bg-cyan-400 group-hover:text-slate-950 transition-colors">
                    <MapPin className="w-6 h-6" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <h3 className="text-base sm:text-lg font-extrabold text-white group-hover:text-cyan-300 transition-colors">
                      Locations
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                      Create and manage store aisles, bins, and stockroom locations, print location barcodes, and review per-location stock.
                    </p>
                    <div className="pt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-slate-400">
                      <span className="text-cyan-300 font-semibold">
                        {allManagedLocations.length} Active Locations
                      </span>
                      <span aria-hidden="true">&bull;</span>
                      <span>Manage Barcodes &amp; Areas</span>
                    </div>
                  </div>
                </div>
                <div className="w-9 h-9 rounded-xl bg-slate-950 border border-slate-800 group-hover:border-cyan-400/40 flex items-center justify-center shrink-0">
                  <ChevronRight className="w-5 h-5 text-slate-400 group-hover:text-cyan-300 transition-colors" />
                </div>
              </button>

              {/* 4. Scanner Audio Button */}
              <button
                type="button"
                onClick={() => handleOpenSubPage('audio')}
                className="w-full p-5 sm:p-6 rounded-2xl sm:rounded-3xl bg-slate-900 hover:bg-slate-800/90 border border-slate-800 hover:border-sky-400/50 text-left transition-all cursor-pointer flex items-center justify-between gap-4 group shadow-sm"
              >
                <div className="flex items-start gap-4 min-w-0">
                  <div className="w-12 h-12 rounded-2xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 shrink-0 group-hover:bg-sky-500 group-hover:text-slate-950 transition-colors">
                    {soundEnabled ? <Volume2 className="w-6 h-6" /> : <VolumeX className="w-6 h-6" />}
                  </div>
                  <div className="min-w-0 space-y-1">
                    <h3 className="text-base sm:text-lg font-extrabold text-white group-hover:text-sky-300 transition-colors">
                      Scanner Audio &amp; Beep
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                      Configure barcode scan confirmation chirps, unknown-item alert tones, and numeric keypad clicks.
                    </p>
                    <div className="pt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-slate-400">
                      <span className={soundEnabled ? 'text-emerald-400 font-semibold' : 'text-slate-400'}>
                        {soundEnabled ? 'Sound Enabled' : 'Audio Muted'}
                      </span>
                      <span aria-hidden="true">&bull;</span>
                      <span>Tap to test or toggle audio</span>
                    </div>
                  </div>
                </div>
                <div className="w-9 h-9 rounded-xl bg-slate-950 border border-slate-800 group-hover:border-sky-400/40 flex items-center justify-center shrink-0">
                  <ChevronRight className="w-5 h-5 text-slate-400 group-hover:text-sky-400 transition-colors" />
                </div>
              </button>

              {/* 4. Database & File Tools Button */}
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  forceScrollToTop();
                  onOpenDbSafety();
                }}
                className="w-full p-5 sm:p-6 rounded-2xl sm:rounded-3xl bg-slate-900 hover:bg-slate-800/90 border border-slate-800 hover:border-emerald-500/50 text-left transition-all cursor-pointer flex items-center justify-between gap-4 group shadow-sm"
              >
                <div className="flex items-start gap-4 min-w-0">
                  <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0 group-hover:bg-emerald-500 group-hover:text-slate-950 transition-colors">
                    <Database className="w-6 h-6" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <h3 className="text-base sm:text-lg font-extrabold text-white group-hover:text-emerald-400 transition-colors">
                      Database &amp; File Tools
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                      Sync MicroBiz for Windows POS stock (<code className="text-sky-300">PRODUCT.DBF</code>), sales (<code className="text-emerald-300">TRANS.DBF</code>), and purchase orders (<code className="text-sky-300">PO.DBF</code>), import &amp; export spreadsheets, or manage backups.
                    </p>
                    <div className="pt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-slate-400">
                      <span className="text-emerald-300 font-semibold">
                        {localDbCount.toLocaleString()} Saved Catalog Items
                      </span>
                      <span aria-hidden="true">&bull;</span>
                      <span>MicroBiz POS Sync, Import, Export &amp; Backups</span>
                    </div>
                  </div>
                </div>
                <div className="w-9 h-9 rounded-xl bg-slate-950 border border-slate-800 group-hover:border-emerald-500/40 flex items-center justify-center shrink-0">
                  <ChevronRight className="w-5 h-5 text-slate-400 group-hover:text-emerald-400 transition-colors" />
                </div>
              </button>
              {/* 5. App Updates (GitHub Releases) Button */}
              <button
                type="button"
                onClick={() => handleOpenSubPage('updates')}
                className="w-full p-5 sm:p-6 rounded-2xl sm:rounded-3xl bg-slate-900 hover:bg-slate-800/90 border border-slate-800 hover:border-emerald-400/50 text-left transition-all cursor-pointer flex items-center justify-between gap-4 group shadow-sm"
              >
                <div className="flex items-start gap-4 min-w-0">
                  <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0 group-hover:bg-emerald-500 group-hover:text-slate-950 transition-colors">
                    <Download className="w-6 h-6" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-base sm:text-lg font-extrabold text-white group-hover:text-emerald-300 transition-colors">
                        App Updates
                      </h3>
                      {updateCheckResult?.status === 'update_available' && updateCheckResult.latest && (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 font-mono text-[11px] font-bold">
                          {updateCheckResult.latest.tagName} Ready
                        </span>
                      )}
                    </div>
                    <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                      Check GitHub Releases for newer ScanCount versions, verify APK SHA-256 checksums, and download or install updates in place.
                    </p>
                    <div className="pt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-slate-400">
                      <span className="text-emerald-300 font-semibold">
                        Installed: {installedVersionInfo.versionTag} (Build #{installedVersionInfo.buildNumber})
                      </span>
                      <span aria-hidden="true">&bull;</span>
                      <span className="truncate max-w-[220px]">
                        {githubRepo ? githubRepo : 'Tap to set GitHub repository'}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="w-9 h-9 rounded-xl bg-slate-950 border border-slate-800 group-hover:border-emerald-400/40 flex items-center justify-center shrink-0">
                  <ChevronRight className="w-5 h-5 text-slate-400 group-hover:text-emerald-400 transition-colors" />
                </div>
              </button>

              {/* 6. Release Notes & Version History Button */}
              <button
                type="button"
                onClick={() => handleOpenSubPage('releases')}
                className="w-full p-5 sm:p-6 rounded-2xl sm:rounded-3xl bg-slate-900 hover:bg-slate-800/90 border border-slate-800 hover:border-amber-400/50 text-left transition-all cursor-pointer flex items-center justify-between gap-4 group shadow-sm"
              >
                <div className="flex items-start gap-4 min-w-0">
                  <div className="w-12 h-12 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0 group-hover:bg-amber-500 group-hover:text-slate-950 transition-colors">
                    <FileText className="w-6 h-6" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <h3 className="text-base sm:text-lg font-extrabold text-white group-hover:text-amber-300 transition-colors">
                      Release Notes &amp; Version History
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                      Review categorized feature highlights, automatic git commit logs, APK SHA-256 verification commands, and Android upgrade notes for each version.
                    </p>
                    <div className="pt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-slate-400">
                      <span className="text-amber-300 font-semibold">
                        Current: {installedVersionInfo.versionTag} (Build #{installedVersionInfo.buildNumber})
                      </span>
                      <span aria-hidden="true">&bull;</span>
                      <span>{RELEASE_NOTES_HISTORY.length} Documented Releases</span>
                    </div>
                  </div>
                </div>
                <div className="w-9 h-9 rounded-xl bg-slate-950 border border-slate-800 group-hover:border-amber-400/40 flex items-center justify-center shrink-0">
                  <ChevronRight className="w-5 h-5 text-slate-400 group-hover:text-amber-400 transition-colors" />
                </div>
              </button>
            </div>

            {/* App Version & Release Info Footer Card */}
            <div className="p-4 sm:p-5 rounded-2xl sm:rounded-3xl bg-slate-900/70 border border-slate-800/90 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap text-xs font-mono text-slate-400">
                  <span className="font-sans font-extrabold text-white">
                    App Version {installedVersionInfo.versionTag}
                  </span>
                  <span aria-hidden="true">&bull;</span>
                  <span className="text-amber-300 font-bold tabular-nums">
                    Build #{installedVersionInfo.buildNumber}
                  </span>
                  <span aria-hidden="true">&bull;</span>
                  <span className="text-slate-300">{APP_PACKAGE_ID}</span>
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Each GitHub push publishes a signed release (<span className="font-mono text-slate-300">{APP_APK_FILENAME}</span>) with automatic commit logs and SHA-256 verification.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleOpenUpdatesAndCheck}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-95 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap shrink-0 shadow-md shadow-emerald-500/15"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isCheckingUpdate ? 'animate-spin' : ''}`} />
                  <span>Check for Updates</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenSubPage('releases')}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Release Notes</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* SUB-PAGE: BRANDING */}
        {activeSubPage === 'branding' && (
          <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-amber-400 block">
                  Branding &bull; Custom Identity &amp; Header Emblem
                </span>
                <h2 className="text-base sm:text-lg font-extrabold text-white mt-0.5">
                  Company Name, Address &amp; Logo
                </h2>
                <p className="text-xs text-slate-300 mt-0.5">
                  Set your company name, business address, default counter&apos;s name, and logo to customize branding across the app and reports.
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-300 self-start">
                {companyLogo || companyName || savedCompanyAddress ? 'Custom Branding Active' : 'Default Branding Active'}
              </span>
            </div>

            {/* Company Name Input Form */}
            <form
              onSubmit={handleSaveCompanyName}
              className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="company-name-input"
                  className="text-xs font-extrabold text-white flex items-center gap-1.5"
                >
                  <Building2 className="w-4 h-4 text-sky-400 shrink-0" />
                  <span>Company Name</span>
                </label>
                <span className="text-[11px] font-mono text-slate-400">
                  {companyName ? `Active: ${companyName}` : `Default: ${DEFAULT_COMPANY_NAME}`}
                </span>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <input
                  id="company-name-input"
                  type="text"
                  value={companyNameInput}
                  onChange={(e) => setCompanyNameInput(e.target.value)}
                  placeholder={`Enter company name (replaces "${DEFAULT_COMPANY_NAME}")...`}
                  maxLength={60}
                  className="flex-1 px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:border-sky-400 focus:ring-1 focus:ring-sky-400"
                />
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="submit"
                    className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs transition-colors cursor-pointer shadow-md shadow-amber-500/20 flex-1 sm:flex-initial"
                  >
                    Apply Name
                  </button>
                  {(companyName || companyNameInput.trim().length > 0) && (
                    <button
                      type="button"
                      onClick={handleRestoreDefaultCompanyName}
                      className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
                      <span>Reset Name</span>
                    </button>
                  )}
                </div>
              </div>
              <p className="text-[11px] text-slate-400">
                When set, your Company Name replaces &ldquo;{DEFAULT_COMPANY_NAME}&rdquo; across the Main Screen and on all PDF, Print, Excel, and CSV reports.
              </p>
            </form>

            {/* Business Address Input Form */}
            <form
              onSubmit={handleSaveCompanyAddress}
              className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="company-address-input"
                  className="text-xs font-extrabold text-white flex items-center gap-1.5"
                >
                  <MapPin className="w-4 h-4 text-sky-400 shrink-0" />
                  <span>Business Address</span>
                </label>
                <span className="text-[11px] font-mono text-slate-400 truncate max-w-[220px]">
                  {savedCompanyAddress ? `Saved: ${savedCompanyAddress}` : 'Not Set'}
                </span>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <input
                  id="company-address-input"
                  type="text"
                  value={companyAddressInput}
                  onChange={(e) => setCompanyAddressInput(e.target.value)}
                  placeholder="Enter business address (e.g., 123 Warehouse Way, Suite 100, Austin, TX)..."
                  maxLength={120}
                  className="flex-1 px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:border-sky-400 focus:ring-1 focus:ring-sky-400"
                />
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="submit"
                    className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs transition-colors cursor-pointer shadow-md shadow-amber-500/20 flex-1 sm:flex-initial"
                  >
                    Save Address
                  </button>
                  {(savedCompanyAddress || companyAddressInput.trim().length > 0) && (
                    <button
                      type="button"
                      onClick={handleClearCompanyAddress}
                      className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
                      <span>Clear</span>
                    </button>
                  )}
                </div>
              </div>
              <p className="text-[11px] text-slate-400">
                Displayed directly underneath your business name on all PDF, Print, and on-screen reports.
              </p>
            </form>

            {/* Default Counter Name Input Form */}
            <form
              onSubmit={handleSaveCounterName}
              className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="counter-name-input"
                  className="text-xs font-extrabold text-white flex items-center gap-1.5"
                >
                  <UserCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Default Counter&apos;s Name</span>
                </label>
                <span className="text-[11px] font-mono text-slate-400">
                  {savedCounterName ? `Saved: ${savedCounterName}` : 'Not Set'}
                </span>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <input
                  id="counter-name-input"
                  type="text"
                  value={counterNameInput}
                  onChange={(e) => setCounterNameInput(e.target.value)}
                  placeholder="Enter counter or auditor name (saved for all new counts & reports)..."
                  maxLength={60}
                  className="flex-1 px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:border-sky-400 focus:ring-1 focus:ring-sky-400"
                />
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="submit"
                    className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs transition-colors cursor-pointer shadow-md shadow-amber-500/20 flex-1 sm:flex-initial"
                  >
                    Save Counter
                  </button>
                  {(savedCounterName || counterNameInput.trim().length > 0) && (
                    <button
                      type="button"
                      onClick={handleClearCounterName}
                      className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
                      <span>Clear</span>
                    </button>
                  )}
                </div>
              </div>
              <p className="text-[11px] text-slate-400">
                Automatically remembered for every new inventory count and printed on PDF headers, sign-off blocks, and Excel/CSV exports.
              </p>
            </form>

            {/* Company Logo Upload & Header Preview */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-4 rounded-2xl bg-slate-950/70 border border-slate-800">
              {/* Live Header Preview */}
              <div className="flex items-center gap-3.5">
                <div className="w-14 h-14 rounded-2xl bg-slate-900 border border-slate-700 flex items-center justify-center p-1.5 overflow-hidden shrink-0 shadow-md">
                  <img
                    src={companyLogo || DEFAULT_LOGO_URL}
                    onError={(e) => {
                      e.currentTarget.onerror = null;
                      e.currentTarget.src = DEFAULT_LOGO_URL;
                    }}
                    alt="Current App Logo Preview"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain rounded-xl"
                  />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-extrabold text-sm text-white">
                      {companyNameInput.trim() || effectiveBrandName}
                    </span>
                    <span className="text-[10px] font-mono text-amber-300">
                      &bull; Header Preview
                    </span>
                  </div>
                  {(companyAddressInput.trim() || savedCompanyAddress) && (
                    <p className="text-[11px] font-medium text-amber-300/90 mt-0.5 flex items-center gap-1">
                      <MapPin className="w-3 h-3 shrink-0" />
                      <span>{companyAddressInput.trim() || savedCompanyAddress}</span>
                    </p>
                  )}
                  <p className="text-xs text-slate-300 mt-1">
                    {companyLogo
                      ? 'Displaying your custom uploaded company logo across the app.'
                      : 'Displaying the built-in default ScanCount barcode icon.'}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5 font-mono">
                    Supports PNG, JPG, SVG, WebP &bull; Stored offline
                  </p>
                </div>
              </div>

              {/* Upload & Reset Controls */}
              <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
                <label className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-2 cursor-pointer transition-colors shadow-md shadow-amber-500/20 flex-1 sm:flex-initial">
                  <Upload className="w-4 h-4 stroke-[2.5]" />
                  <span>{isUploadingLogo ? 'Uploading...' : 'Upload Company Logo'}</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml,image/*"
                    onChange={handleLogoFileChange}
                    disabled={isUploadingLogo}
                    className="hidden"
                  />
                </label>

                {companyLogo && (
                  <button
                    type="button"
                    onClick={handleRestoreDefaultLogo}
                    className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
                    <span>Reset Logo</span>
                  </button>
                )}
              </div>
            </div>
          </section>
        )}

        {/* SUB-PAGE: SCANNER AUDIO */}
        {activeSubPage === 'audio' && (
          <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 shrink-0">
                  {soundEnabled ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5" />}
                </div>
                <div>
                  <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-sky-400 block">
                    Audio Feedback &bull; Barcode &amp; Keypad
                  </span>
                  <h2 className="text-base sm:text-lg font-extrabold text-white mt-0.5">
                    Scanner Beep &amp; Touchpad Audio
                  </h2>
                  <p className="text-xs text-slate-300 mt-0.5">
                    Play retail barcode scan chirps, unknown-item buzzers, and numeric keypad clicks.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playScanSuccess();
                  }}
                  disabled={!soundEnabled}
                  className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-100 font-semibold text-xs border border-slate-700 cursor-pointer transition-colors"
                >
                  Test Beep
                </button>

                <button
                  type="button"
                  onClick={handleToggleSound}
                  className={`px-4 py-2.5 rounded-xl font-extrabold text-xs border transition-all cursor-pointer ${
                    soundEnabled
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : 'bg-slate-800 border-slate-700 text-slate-400'
                  }`}
                >
                  {soundEnabled ? 'Sound Enabled' : 'Muted'}
                </button>
              </div>
            </div>
          </section>
        )}

        {/* SUB-PAGE: CATEGORIES */}
        {activeSubPage === 'categories' && (
          <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-amber-400 block">
                  Categories &bull; Catalog Organization
                </span>
                <h2 className="text-base sm:text-lg font-extrabold text-white mt-0.5">
                  Product Categories, Friendly Names &amp; Assigned Products
                </h2>
                <p className="text-xs text-slate-300 mt-0.5">
                  Set a user-friendly display name for any category, inspect products in each category, or remove unused categories.
                </p>
              </div>
              <span className="text-xs font-mono font-bold text-amber-400 self-start">
                {allManagedCategories.length} categories
              </span>
            </div>

            {/* Add Category Form */}
            <form
              onSubmit={handleAddCategory}
              className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-3"
            >
              <label
                htmlFor="settings-new-category-input"
                className="text-xs font-bold text-slate-200 flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5 text-amber-400" />
                <span>Add New Category</span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="space-y-1 min-w-0">
                  <span className="text-[11px] font-mono text-slate-400 block">
                    Category Name / POS Code *
                  </span>
                  <input
                    id="settings-new-category-input"
                    type="text"
                    value={newCategoryInput}
                    onChange={(e) => setNewCategoryInput(e.target.value)}
                    placeholder="e.g., Seasonal, DEPT04, Cold Storage..."
                    maxLength={60}
                    className="w-full min-w-0 px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-sky-400"
                  />
                </div>
                <div className="space-y-1 min-w-0">
                  <span className="text-[11px] font-mono text-slate-400 block">
                    Friendly Name (Optional)
                  </span>
                  <input
                    id="settings-new-category-friendly-input"
                    type="text"
                    value={newCategoryFriendlyInput}
                    onChange={(e) => setNewCategoryFriendlyInput(e.target.value)}
                    placeholder="e.g., Craft Beer & Cider..."
                    maxLength={60}
                    className="w-full min-w-0 px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                  />
                </div>
              </div>
              <div className="flex items-center justify-end pt-0.5">
                <button
                  type="submit"
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-md shadow-amber-500/20"
                >
                  <Plus className="w-4 h-4 stroke-[2.5]" />
                  <span>Add Category</span>
                </button>
              </div>
            </form>

            {/* Existing Categories Multiline Cards */}
            <div className="space-y-3">
              <div className="flex items-center px-1">
                <span className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300 whitespace-nowrap">
                  Active Categories
                </span>
              </div>

              <div className="space-y-3">
                {allManagedCategories.map((cat) => {
                  const isUncategorized = cat.toLowerCase() === 'uncategorized';
                  const assignedProducts = sessionItems.filter(
                    (i) => (i.category || 'Uncategorized').trim().toLowerCase() === cat.toLowerCase()
                  );
                  const assignedCount = assignedProducts.length;
                  const totalUnitsOnHand = assignedProducts.reduce(
                    (sum, i) => sum + Math.max(0, Number(i.expectedQty || 0)),
                    0
                  );
                  const friendlyName = categoryFriendlyNames[cat.trim().toLowerCase()] || '';
                  const isEditingFriendly = editingFriendlyCategory === cat;
                  const isShowingProducts = Boolean(expandedCategoryProducts[cat]);
                  const isConfirming = confirmDeleteCategory === cat;

                  return (
                    <div
                      key={cat}
                      className={`p-4 rounded-2xl border transition-colors space-y-2.5 ${
                        isConfirming
                          ? 'bg-rose-500/10 border-rose-500/40'
                          : 'bg-slate-950/70 hover:bg-slate-950 border-slate-800'
                      }`}
                    >
                      {/* Line 1 & 2: Category Title, Friendly Name Badge, and Inventory Stats */}
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm sm:text-base font-extrabold text-white break-words">
                            {friendlyName || cat}
                          </span>
                          {friendlyName && (
                            <span className="px-2 py-0.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-[11px] font-mono font-bold text-amber-300">
                              Category: {cat}
                            </span>
                          )}
                          {isUncategorized && (
                            <span className="px-2 py-0.5 rounded-lg bg-slate-800 text-[10px] font-mono text-slate-300">
                              Default Fallback
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-300">
                          <span>
                            <span className="text-slate-400">Friendly Name: </span>
                            {friendlyName ? (
                              <strong className="text-amber-300">{friendlyName}</strong>
                            ) : (
                              <span className="text-slate-500 italic">Not set</span>
                            )}
                          </span>
                          <span className="text-slate-600" aria-hidden="true">
                            &bull;
                          </span>
                          <span className="font-mono text-slate-300 tabular-nums">
                            {assignedCount} {assignedCount === 1 ? 'product' : 'products'}
                          </span>
                          <span className="text-slate-600" aria-hidden="true">
                            &bull;
                          </span>
                          <span className="font-mono text-slate-400 tabular-nums">
                            {totalUnitsOnHand.toLocaleString()} units on hand
                          </span>
                        </div>
                      </div>

                      {/* Action Line 1: Set Friendly Name (left justified) & Show Products (right justified) */}
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            if (isEditingFriendly) {
                              setEditingFriendlyCategory(null);
                              setEditingFriendlyValue('');
                            } else {
                              setEditingFriendlyCategory(cat);
                              setEditingFriendlyValue(friendlyName);
                            }
                          }}
                          className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 border border-slate-700 hover:border-amber-500/40 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                          title={`Set or edit friendly name for "${cat}"`}
                        >
                          <Pencil className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>{friendlyName ? 'Edit Friendly Name' : 'Set Friendly Name'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setExpandedCategoryProducts((prev) => ({
                              ...prev,
                              [cat]: !prev[cat],
                            }));
                          }}
                          className={`px-3 py-1.5 rounded-xl font-bold text-xs flex items-center gap-1.5 border transition-colors cursor-pointer ml-auto ${
                            isShowingProducts
                              ? 'bg-sky-500 text-slate-950 border-sky-400'
                              : 'bg-slate-900 hover:bg-slate-800 text-sky-300 border-slate-700 hover:border-sky-500/40'
                          }`}
                          title={`Show products in category "${friendlyName || cat}"`}
                        >
                          <Package className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {isShowingProducts
                              ? `Hide Products (${assignedCount})`
                              : `Show Products (${assignedCount})`}
                          </span>
                          {isShowingProducts ? (
                            <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                          )}
                        </button>
                      </div>

                      {/* Action Line 2: Delete button left justified on the next line */}
                      {!isUncategorized && !isConfirming && (
                        <div className="flex items-center justify-start">
                          <button
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setConfirmDeleteCategory(cat);
                            }}
                            className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-rose-500/20 text-slate-200 hover:text-rose-300 border border-slate-700 hover:border-rose-500/40 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                            title={`Delete category "${cat}"`}
                          >
                            <Trash2 className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                            <span>Delete</span>
                          </button>
                        </div>
                      )}

                      {/* Inline Friendly Name Editor */}
                      {isEditingFriendly && (
                        <div className="pt-2.5 border-t border-slate-800/90 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                          <div className="flex-1 flex flex-col sm:flex-row sm:items-center gap-2">
                            <span className="text-xs font-mono text-amber-300 shrink-0">
                              Friendly Name for &ldquo;{cat}&rdquo;:
                            </span>
                            <input
                              type="text"
                              value={editingFriendlyValue}
                              onChange={(e) => setEditingFriendlyValue(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleSaveCategoryFriendlyName(cat);
                                } else if (e.key === 'Escape') {
                                  setEditingFriendlyCategory(null);
                                  setEditingFriendlyValue('');
                                }
                              }}
                              placeholder={`Enter friendly display name for ${cat}...`}
                              maxLength={60}
                              autoFocus
                              className="flex-1 min-w-0 px-3 py-2 bg-slate-900 border border-amber-500/50 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                            />
                          </div>
                          <div className="flex items-center gap-2 justify-end shrink-0">
                            {friendlyName && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingFriendlyValue('');
                                  setCategoryFriendlyName(cat, '');
                                  setCategoryFriendlyNamesState(loadCategoryFriendlyNames());
                                  setEditingFriendlyCategory(null);
                                  showFeedback(`Cleared friendly name for "${cat}".`, 'success');
                                }}
                                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 font-bold text-xs transition-colors cursor-pointer"
                              >
                                Clear
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setEditingFriendlyCategory(null);
                                setEditingFriendlyValue('');
                              }}
                              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs transition-colors cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSaveCategoryFriendlyName(cat)}
                              className="px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                              <span>Save Friendly Name</span>
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Expandable Products List in this Category */}
                      {isShowingProducts && (
                        <div className="pt-3 border-t border-slate-800/90 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-mono font-bold text-sky-300">
                              Products in &ldquo;{friendlyName || cat}&rdquo; ({assignedCount})
                            </span>
                            {onOpenCategoryInProducts && assignedCount > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  soundFx.playKeyClick();
                                  onOpenCategoryInProducts(cat);
                                }}
                                className="px-3 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                                <span>Open in Products Screen</span>
                              </button>
                            )}
                          </div>

                          {assignedCount === 0 ? (
                            <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 text-xs text-slate-400">
                              No products are currently assigned to this category.
                            </div>
                          ) : (
                            <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/70 rounded-xl border border-slate-800 bg-slate-900/60">
                              {assignedProducts.map((prod) => {
                                const resolvedVen = prod.vendor
                                  ? resolveVendorDisplayName(prod.vendor) || prod.vendor
                                  : undefined;
                                return (
                                  <div
                                    key={prod.id || prod.sku}
                                    className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
                                  >
                                    <div className="min-w-0 flex-1 space-y-0.5">
                                      <div className="font-bold text-white truncate">
                                        {prod.name}
                                      </div>
                                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-slate-400">
                                        <span className="text-amber-300 font-semibold">
                                          SKU: {prod.sku}
                                        </span>
                                        {prod.size && <span>&bull; Size: {prod.size}</span>}
                                        {resolvedVen && (
                                          <span className="text-emerald-300">
                                            &bull; {resolvedVen}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0 font-mono text-[11px]">
                                      <span className="px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-200 tabular-nums">
                                        Qty: {prod.expectedQty}
                                      </span>
                                      {prod.sellingPrice !== undefined && (
                                        <span className="px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-emerald-400 font-bold tabular-nums">
                                          ${prod.sellingPrice.toFixed(2)}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Delete Confirmation */}
                      {isConfirming && !isUncategorized && (
                        <div className="pt-2.5 border-t border-rose-500/25 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                          <div className="flex items-start gap-2 text-xs text-rose-200">
                            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                            <span>
                              Delete category <strong className="text-white">&ldquo;{cat}&rdquo;</strong>?{' '}
                              {assignedCount > 0
                                ? `${assignedCount} assigned ${
                                    assignedCount === 1 ? 'product' : 'products'
                                  } will be moved to Uncategorized.`
                                : 'No products are currently assigned to this category.'}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                soundFx.playKeyClick();
                                setConfirmDeleteCategory(null);
                              }}
                              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs transition-colors cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveCategory(cat)}
                              className="px-3 py-1.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-sm"
                            >
                              <Trash2 className="w-3.5 h-3.5 stroke-[2.5]" />
                              <span>Confirm Delete</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        )}

        {/* SUB-PAGE: ITEM TYPES */}
        {activeSubPage === 'item_types' && (
          <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-violet-400 block">
                  Item Types &bull; Pack &amp; Container Classification
                </span>
                <h2 className="text-base sm:text-lg font-extrabold text-white mt-0.5">
                  Product Item Types &amp; Assigned Products
                </h2>
                <p className="text-xs text-slate-300 mt-0.5">
                  Add custom item types, inspect products assigned to each item type, or delete item types from your catalog.
                </p>
              </div>
              <span className="text-xs font-mono font-bold text-violet-400 self-start">
                {allManagedItemTypes.length} {allManagedItemTypes.length === 1 ? 'item type' : 'item types'}
              </span>
            </div>

            {/* Add Item Type Form */}
            <form
              onSubmit={handleAddItemType}
              className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-3"
            >
              <label
                htmlFor="settings-new-item-type-input"
                className="text-xs font-bold text-slate-200 flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5 text-violet-400" />
                <span>Add New Item Type</span>
              </label>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5">
                <div className="flex-1 space-y-1 min-w-0">
                  <span className="text-[11px] font-mono text-slate-400 block">
                    Item Type Name *
                  </span>
                  <input
                    id="settings-new-item-type-input"
                    type="text"
                    value={newItemTypeInput}
                    onChange={(e) => setNewItemTypeInput(e.target.value)}
                    placeholder="e.g., 15-Pack, Pint, Magnum, Variety Pack, Draft..."
                    maxLength={60}
                    className="w-full min-w-0 px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-violet-400"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-violet-500 hover:bg-violet-400 active:scale-95 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-md shadow-violet-500/20 shrink-0"
                >
                  <Plus className="w-4 h-4 stroke-[2.5]" />
                  <span>Add Item Type</span>
                </button>
              </div>
            </form>

            {/* Existing Item Types Cards */}
            <div className="space-y-3">
              <div className="flex items-center px-1">
                <span className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300 whitespace-nowrap">
                  Active Item Types
                </span>
              </div>

              {allManagedItemTypes.length === 0 ? (
                <div className="p-6 rounded-2xl bg-slate-950/70 border border-slate-800 text-center space-y-1.5">
                  <p className="text-sm font-bold text-slate-200">No Active Item Types</p>
                  <p className="text-xs text-slate-400">
                    Use the form above to add a custom item type.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {allManagedItemTypes.map((itemType) => {
                    const isCustomType = customItemTypeSet.has(itemType.toLowerCase());
                    const assignedProducts = sessionItems.filter(
                      (i) => (i.itemType || '').trim().toLowerCase() === itemType.toLowerCase()
                    );
                    const assignedCount = assignedProducts.length;
                    const totalUnitsOnHand = assignedProducts.reduce(
                      (sum, i) => sum + Math.max(0, Number(i.expectedQty || 0)),
                      0
                    );
                    const isShowingProducts = Boolean(expandedItemTypeProducts[itemType]);
                    const isConfirming = confirmDeleteItemType === itemType;

                    return (
                      <div
                        key={itemType}
                        className={`p-4 rounded-2xl border transition-colors space-y-2.5 ${
                          isConfirming
                            ? 'bg-rose-500/10 border-rose-500/40'
                            : 'bg-slate-950/70 hover:bg-slate-950 border-slate-800'
                        }`}
                      >
                        {/* Title, Badge, and Inventory Stats */}
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm sm:text-base font-extrabold text-white break-words">
                              {itemType}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-lg text-[10px] font-mono font-bold border ${
                                isCustomType
                                  ? 'bg-violet-500/15 border-violet-500/30 text-violet-300'
                                  : 'bg-slate-800 border-slate-700 text-slate-300'
                              }`}
                            >
                              {isCustomType ? 'Custom Type' : 'Standard Type'}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-300">
                            <span className="font-mono text-slate-300 tabular-nums">
                              {assignedCount} {assignedCount === 1 ? 'product' : 'products'}
                            </span>
                            <span className="text-slate-600" aria-hidden="true">
                              &bull;
                            </span>
                            <span className="font-mono text-slate-400 tabular-nums">
                              {totalUnitsOnHand.toLocaleString()} units on hand
                            </span>
                          </div>
                        </div>

                        {/* Actions: Delete (left justified) & Show Products (right justified) */}
                        <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
                          {!isConfirming ? (
                            <button
                              type="button"
                              onClick={() => {
                                if (assignedCount === 0) {
                                  handleRemoveItemType(itemType);
                                } else {
                                  soundFx.playKeyClick();
                                  setConfirmDeleteItemType(itemType);
                                }
                              }}
                              className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-rose-500/20 text-slate-200 hover:text-rose-300 border border-slate-700 hover:border-rose-500/40 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                              title={`Delete item type "${itemType}"`}
                            >
                              <Trash2 className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                              <span>Delete</span>
                            </button>
                          ) : (
                            <div className="flex items-center gap-2 flex-wrap">
                              <button
                                type="button"
                                onClick={() => handleRemoveItemType(itemType)}
                                className="px-3 py-1.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-sm"
                              >
                                <Trash2 className="w-3.5 h-3.5 stroke-[2.5]" />
                                <span>Confirm Delete</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  soundFx.playKeyClick();
                                  setConfirmDeleteItemType(null);
                                }}
                                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs transition-colors cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setExpandedItemTypeProducts((prev) => ({
                                ...prev,
                                [itemType]: !prev[itemType],
                              }));
                            }}
                            className={`px-3 py-1.5 rounded-xl font-bold text-xs flex items-center gap-1.5 border transition-colors cursor-pointer ml-auto ${
                              isShowingProducts
                                ? 'bg-violet-500 text-slate-950 border-violet-400'
                                : 'bg-slate-900 hover:bg-slate-800 text-violet-300 border-slate-700 hover:border-violet-500/40'
                            }`}
                            title={`Show products with item type "${itemType}"`}
                          >
                            <Package className="w-3.5 h-3.5 shrink-0" />
                            <span>
                              {isShowingProducts
                                ? `Hide Products (${assignedCount})`
                                : `Show Products (${assignedCount})`}
                            </span>
                            {isShowingProducts ? (
                              <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                            )}
                          </button>
                        </div>

                        {/* Delete Confirmation Notice (above expandable products so it is always visible) */}
                        {isConfirming && (
                          <div className="pt-2.5 border-t border-rose-500/25 flex items-start gap-2 text-xs text-rose-200">
                            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                            <span>
                              Delete item type <strong className="text-white">&ldquo;{itemType}&rdquo;</strong>?{' '}
                              {assignedCount > 0
                                ? `It will be cleared from ${assignedCount} assigned ${
                                    assignedCount === 1 ? 'product' : 'products'
                                  }.`
                                : 'No products are currently assigned to this item type.'}
                            </span>
                          </div>
                        )}

                        {/* Expandable Products List in this Item Type */}
                        {isShowingProducts && (
                          <div className="pt-3 border-t border-slate-800/90 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-mono font-bold text-violet-300">
                                Products with Item Type &ldquo;{itemType}&rdquo; ({assignedCount})
                              </span>
                              {onOpenItemTypeInProducts && assignedCount > 0 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    soundFx.playKeyClick();
                                    onOpenItemTypeInProducts(itemType);
                                  }}
                                  className="px-3 py-1.5 rounded-xl bg-violet-500/15 hover:bg-violet-500/25 text-violet-300 border border-violet-500/30 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                  <span>Open in Products Screen</span>
                                </button>
                              )}
                            </div>

                            {assignedCount === 0 ? (
                              <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 text-xs text-slate-400">
                                No products are currently assigned to this item type.
                              </div>
                            ) : (
                              <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/70 rounded-xl border border-slate-800 bg-slate-900/60">
                                {assignedProducts.map((prod) => {
                                  const resolvedVen = prod.vendor
                                    ? resolveVendorDisplayName(prod.vendor) || prod.vendor
                                    : undefined;
                                  return (
                                    <div
                                      key={prod.id || prod.sku}
                                      className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
                                    >
                                      <div className="min-w-0 flex-1 space-y-0.5">
                                        <div className="font-bold text-white truncate">
                                          {prod.name}
                                        </div>
                                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-slate-400">
                                          <span className="text-amber-300 font-semibold">
                                            SKU: {prod.sku}
                                          </span>
                                          {prod.category && (
                                            <span>&bull; {prod.category}</span>
                                          )}
                                          {prod.size && <span>&bull; Size: {prod.size}</span>}
                                          {resolvedVen && (
                                            <span className="text-emerald-300">
                                              &bull; {resolvedVen}
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                      <div className="flex items-center gap-2 shrink-0 font-mono text-[11px]">
                                        <span className="px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-200 tabular-nums">
                                          Qty: {prod.expectedQty}
                                        </span>
                                        {prod.sellingPrice !== undefined && (
                                          <span className="px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-emerald-400 font-bold tabular-nums">
                                            ${prod.sellingPrice.toFixed(2)}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        )}

        {/* SUB-PAGE: VENDORS */}
        {activeSubPage === 'vendors' && (
          <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-emerald-400 block">
                  Vendors &bull; Supplier Management &amp; DBF Sales Matching
                </span>
                <h2 className="text-base sm:text-lg font-extrabold text-white mt-0.5">
                  Add or Edit Vendors
                </h2>
                <p className="text-xs text-slate-300 mt-0.5">
                  Set each vendor&apos;s display name and an optional Vendor ID. The Vendor ID is used strictly to match sales and invoices from <code className="text-emerald-300">.DBF</code> files and is hidden from filters, dropdowns, and product cards.
                </p>
              </div>
              <span className="text-xs font-mono font-bold text-emerald-400 self-start">
                {allManagedVendors.length} {allManagedVendors.length === 1 ? 'vendor' : 'vendors'}
              </span>
            </div>

            {/* Add Vendor Form */}
            <form
              onSubmit={handleAddVendor}
              className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-3"
            >
              <label
                htmlFor="settings-new-vendor-name"
                className="text-xs font-bold text-slate-200 flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5 text-emerald-400" />
                <span>Add New Vendor</span>
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="space-y-1 min-w-0">
                  <span className="text-[11px] font-mono text-slate-400 block">
                    Vendor Name *
                  </span>
                  <input
                    id="settings-new-vendor-name"
                    type="text"
                    value={newVendorNameInput}
                    onChange={(e) => setNewVendorNameInput(e.target.value)}
                    placeholder="Enter vendor name (e.g., Acme Beverage)..."
                    maxLength={80}
                    className="w-full min-w-0 px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400"
                  />
                </div>

                <div className="space-y-1 min-w-0">
                  <span className="text-[11px] font-mono text-slate-400 block">
                    Vendor ID (Optional &bull; Matches .DBF Sales &bull; Not Displayed)
                  </span>
                  <input
                    id="settings-new-vendor-id"
                    type="text"
                    value={newVendorIdInput}
                    onChange={(e) => setNewVendorIdInput(e.target.value)}
                    placeholder="Optional DBF Vendor ID (e.g., 105, VEN02)..."
                    maxLength={40}
                    className="w-full min-w-0 px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400 font-mono"
                  />
                </div>
              </div>
              <div className="flex items-center justify-end pt-0.5">
                <button
                  type="submit"
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-95 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-md shadow-emerald-500/20"
                >
                  <Plus className="w-4 h-4 stroke-[2.5]" />
                  <span>Add Vendor</span>
                </button>
              </div>
            </form>

            {/* Existing Vendors List */}
            <div className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300">
                  Active Vendors (A–Z)
                </span>
                <span className="text-[11px] text-slate-400 font-mono">
                  Tap Edit to update Name or optional .DBF ID
                </span>
              </div>

              {allManagedVendors.length === 0 ? (
                <div className="p-6 rounded-2xl bg-slate-950/50 border border-slate-800 text-center text-xs text-slate-400">
                  No vendors added yet. Add a vendor above to get started.
                </div>
              ) : (
                <div className="divide-y divide-slate-800/80 border border-slate-800 rounded-2xl overflow-hidden bg-slate-950/50">
                  {allManagedVendors.map((vendor) => {
                    const assignedCount = sessionItems.filter((i) => {
                      const raw = (i.vendor || '').trim();
                      if (!raw) return false;
                      if (raw.toLowerCase() === vendor.name.toLowerCase()) return true;
                      if (vendor.id && valuesMatchVendorId(raw, vendor.id)) return true;
                      return false;
                    }).length;
                    const isEditing = editingVendorTarget === vendor.name;
                    const isConfirming = confirmDeleteVendor === vendor.name;

                    return (
                      <div
                        key={vendor.name}
                        className={`px-4 py-3.5 transition-colors ${
                          isConfirming
                            ? 'bg-rose-500/10'
                            : isEditing
                            ? 'bg-slate-900/90'
                            : 'hover:bg-slate-900/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0 flex-1 flex items-center gap-2.5 flex-wrap">
                            <span className="text-xs sm:text-sm font-bold text-white truncate">
                              {vendor.name}
                            </span>
                            <span className="text-xs font-mono text-slate-400 tabular-nums">
                              &bull; {assignedCount} {assignedCount === 1 ? 'item' : 'items'}
                            </span>
                            {vendor.id && (
                              <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/25 text-[10px] font-mono text-emerald-300">
                                DBF ID Linked
                              </span>
                            )}
                          </div>

                          {!isConfirming && (
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  if (isEditing) {
                                    setEditingVendorTarget(null);
                                  } else {
                                    handleStartEditVendor(vendor);
                                  }
                                }}
                                className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-emerald-300 border border-slate-700 hover:border-emerald-500/40 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                                title={`Edit vendor "${vendor.name}"`}
                              >
                                <Pencil className="w-3.5 h-3.5 text-emerald-400" />
                                <span>{isEditing ? 'Close' : 'Edit'}</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  soundFx.playKeyClick();
                                  setEditingVendorTarget(null);
                                  setConfirmDeleteVendor(vendor.name);
                                }}
                                className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-rose-500/20 text-slate-200 hover:text-rose-300 border border-slate-700 hover:border-rose-500/40 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                                title={`Remove vendor "${vendor.name}"`}
                              >
                                <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                                <span>Remove</span>
                              </button>
                            </div>
                          )}
                        </div>

                        {/* Inline Edit Vendor Form (Name + Optional ID) */}
                        {isEditing && (
                          <div className="mt-3 pt-3 border-t border-slate-800 space-y-3">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                              <div className="space-y-1">
                                <label className="text-[11px] font-mono text-slate-300 block">
                                  Vendor Name *
                                </label>
                                <input
                                  type="text"
                                  value={editingVendorNameInput}
                                  onChange={(e) => setEditingVendorNameInput(e.target.value)}
                                  placeholder="Vendor Name..."
                                  maxLength={80}
                                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400"
                                />
                              </div>

                              <div className="space-y-1">
                                <label className="text-[11px] font-mono text-slate-300 block">
                                  Vendor ID (Optional &bull; Matches .DBF Sales &bull; Hidden)
                                </label>
                                <input
                                  type="text"
                                  value={editingVendorIdInput}
                                  onChange={(e) => setEditingVendorIdInput(e.target.value)}
                                  placeholder="Optional DBF Vendor ID..."
                                  maxLength={40}
                                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400 font-mono"
                                />
                              </div>
                            </div>

                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingVendorTarget(null)}
                                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs transition-colors cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSaveEditedVendor(vendor)}
                                className="px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-sm"
                              >
                                <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                                <span>Save Vendor</span>
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Delete Confirmation */}
                        {isConfirming && (
                          <div className="mt-2.5 pt-2.5 border-t border-rose-500/25 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                            <div className="flex items-start gap-2 text-xs text-rose-200">
                              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                              <span>
                                Delete vendor <strong className="text-white">&ldquo;{vendor.name}&rdquo;</strong>?{' '}
                                {assignedCount > 0
                                  ? `${assignedCount} assigned ${
                                      assignedCount === 1 ? 'product' : 'products'
                                    } will have their vendor cleared.`
                                  : 'No products are currently assigned to this vendor.'}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  soundFx.playKeyClick();
                                  setConfirmDeleteVendor(null);
                                }}
                                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs transition-colors cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRemoveVendor(vendor)}
                                className="px-3 py-1.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-sm"
                              >
                                <Trash2 className="w-3.5 h-3.5 stroke-[2.5]" />
                                <span>Confirm Delete</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        )}

        {/* SUB-PAGE: DATABASE */}
        {activeSubPage === 'database' && (
          <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4">
            <div>
              <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-emerald-400 block">
                Database &bull; Storage &amp; Administration
              </span>
              <h2 className="text-base sm:text-lg font-extrabold text-white mt-0.5">
                Offline Database &amp; Catalog Reset Tools
              </h2>
              <p className="text-xs text-slate-300 mt-0.5">
                Manage offline JSON backups, restore saved catalogs, or reset inventory counts and catalog items.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3.5">
              {/* Database Safety & Backup Modal Button */}
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  onOpenDbSafety();
                }}
                className="p-5 rounded-2xl bg-slate-950/70 hover:bg-slate-950 border border-slate-800 hover:border-emerald-500/40 text-left transition-all cursor-pointer flex items-center justify-between gap-4"
              >
                <div className="flex items-start gap-3.5">
                  <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="text-sm sm:text-base font-extrabold text-white block">
                      Database Safety &amp; Backups
                    </span>
                    <span className="text-xs text-slate-300 block mt-0.5">
                      Export or restore portable JSON backups ({localDbCount.toLocaleString()} saved items)
                    </span>
                  </div>
                </div>
                <ChevronRight className="w-5 h-5 text-slate-400 shrink-0" />
              </button>

              {/* Dedicated Delete All / Reset Counts Screen Entry */}
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  onOpenDeleteAllScreen();
                }}
                className="p-5 rounded-2xl bg-rose-500/5 hover:bg-rose-500/10 border border-rose-500/25 hover:border-rose-500/40 text-left transition-all cursor-pointer flex items-center justify-between gap-4"
              >
                <div className="flex items-start gap-3.5">
                  <div className="w-11 h-11 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400 shrink-0">
                    <Trash2 className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="text-sm sm:text-base font-extrabold text-rose-300 block">
                      Catalog Purge &amp; Count Reset Screen
                    </span>
                    <span className="text-xs text-slate-300 block mt-0.5">
                      Separate screen to reset counts to 0 or delete all ({Math.max(localDbCount, sessionItemCount).toLocaleString()}) items
                    </span>
                  </div>
                </div>
                <ChevronRight className="w-5 h-5 text-rose-400 shrink-0" />
              </button>
            </div>
          </section>
        )}

        {/* SUB-PAGE: APP UPDATES (GITHUB RELEASES) */}
        {activeSubPage === 'updates' && (
          <div className="space-y-5">
            {/* Installed Version & Update Check Card */}
            <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3.5">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs font-mono text-emerald-400">
                    <span>GitHub Releases Updater</span>
                    <span aria-hidden="true">&bull;</span>
                    <span>{isNativeAndroidUpdater ? 'Android Direct Install' : 'Browser APK Download'}</span>
                  </div>
                  <h2 className="text-base sm:text-lg font-extrabold text-white">
                    Check &amp; Install App Updates
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-300 leading-relaxed max-w-2xl">
                    Pulls the latest signed release directly from GitHub Releases and installs it over your existing app without losing your offline catalog, counts, or settings.
                  </p>
                </div>

                <button
                  type="button"
                  disabled={
                    isCheckingUpdate ||
                    downloadProgress.phase === 'downloading' ||
                    downloadProgress.phase === 'verifying'
                  }
                  onClick={() => void handleCheckForUpdates()}
                  className="min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 disabled:cursor-not-allowed active:scale-95 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer whitespace-nowrap shrink-0 self-start shadow-md shadow-emerald-500/20"
                >
                  {isCheckingUpdate ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <RefreshCw className="w-4 h-4 stroke-[2.3]" />
                  )}
                  <span>{isCheckingUpdate ? 'Checking GitHub...' : 'Check for Updates'}</span>
                </button>
              </div>

              {/* Installed Build Summary */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800/90 space-y-1">
                  <span className="text-slate-400 block">Currently Installed</span>
                  <div className="font-mono font-bold text-white tabular-nums">
                    {installedVersionInfo.versionTag} &middot; Build #{installedVersionInfo.buildNumber}
                  </div>
                  {lastUpdateCheckAt && (
                    <span className="text-[11px] text-slate-400 block">
                      Last checked {new Date(lastUpdateCheckAt).toLocaleString()}
                    </span>
                  )}
                </div>

                <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800/90 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-400">GitHub Repository</span>
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setGithubRepoInput(githubRepo);
                        setIsEditingGithubRepo((prev) => !prev);
                      }}
                      className="text-[11px] font-bold text-sky-400 hover:text-sky-300 flex items-center gap-1 cursor-pointer"
                    >
                      <Settings2 className="w-3 h-3" />
                      <span>{isEditingGithubRepo ? 'Close' : githubRepo ? 'Change' : 'Configure'}</span>
                    </button>
                  </div>
                  <div className="font-mono font-bold text-amber-300 truncate">
                    {githubRepo || 'Not configured yet'}
                  </div>
                  {APP_GITHUB_REPO && githubRepo === APP_GITHUB_REPO && (
                    <span className="text-[11px] text-slate-400 block">
                      Auto-linked from GitHub Actions build
                    </span>
                  )}
                </div>
              </div>

              {/* Optional Repository Configuration Form */}
              {isEditingGithubRepo && (
                <form
                  onSubmit={(e) => void handleSaveGithubRepo(e)}
                  className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-3"
                >
                  <div className="space-y-0.5">
                    <label
                      htmlFor="github-repo-input"
                      className="text-xs font-extrabold text-white block"
                    >
                      GitHub Repository (public repo)
                    </label>
                    <p className="text-[11px] text-slate-400">
                      Enter <span className="font-mono text-slate-300">owner/repo</span> or paste the full GitHub repository URL. APKs built by GitHub Actions populate this automatically.
                    </p>
                  </div>
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                    <input
                      id="github-repo-input"
                      type="text"
                      value={githubRepoInput}
                      onChange={(e) => setGithubRepoInput(e.target.value)}
                      placeholder="username/scancount-app"
                      className="flex-1 px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm font-mono text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400 focus:ring-1 focus:ring-emerald-400"
                    />
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="submit"
                        disabled={isCheckingUpdate}
                        className="min-h-[42px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-extrabold text-xs transition-colors cursor-pointer flex-1 sm:flex-initial"
                      >
                        Save &amp; Check
                      </button>
                      {APP_GITHUB_REPO && githubRepo !== APP_GITHUB_REPO && (
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            saveGitHubRepoOverride('');
                            setGithubRepo(APP_GITHUB_REPO);
                            setGithubRepoInput(APP_GITHUB_REPO);
                            setIsEditingGithubRepo(false);
                          }}
                          className="min-h-[42px] px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs cursor-pointer"
                        >
                          Use Build Default
                        </button>
                      )}
                    </div>
                  </div>
                </form>
              )}

              {/* Error Banner */}
              {updateError && (
                <div className="p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/35 text-rose-200 text-xs flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span className="leading-relaxed">{updateError}</span>
                </div>
              )}
            </section>

            {/* Update Check Result Card */}
            {updateCheckResult && (
              <section
                className={`rounded-2xl sm:rounded-3xl p-4 sm:p-6 border space-y-4 ${
                  updateCheckResult.status === 'update_available'
                    ? 'bg-emerald-500/5 border-emerald-500/40'
                    : 'bg-slate-900 border-slate-800'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div
                      className={`w-11 h-11 rounded-2xl border flex items-center justify-center shrink-0 ${
                        updateCheckResult.status === 'update_available'
                          ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-400'
                          : updateCheckResult.status === 'up_to_date'
                          ? 'bg-sky-500/15 border-sky-500/35 text-sky-400'
                          : 'bg-amber-500/15 border-amber-500/35 text-amber-400'
                      }`}
                    >
                      {updateCheckResult.status === 'update_available' ? (
                        <Download className="w-5 h-5" />
                      ) : updateCheckResult.status === 'up_to_date' ? (
                        <CheckCircle2 className="w-5 h-5" />
                      ) : (
                        <AlertCircle className="w-5 h-5" />
                      )}
                    </div>
                    <div className="min-w-0 space-y-1">
                      <h3 className="text-base font-extrabold text-white">
                        {updateCheckResult.status === 'update_available' && updateCheckResult.latest
                          ? `Update Available: ${updateCheckResult.latest.tagName}`
                          : updateCheckResult.status === 'up_to_date'
                          ? 'You Are Up to Date'
                          : 'No Releases Published Yet'}
                      </h3>
                      <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                        {updateCheckResult.message}
                      </p>
                      {updateCheckResult.latest && (
                        <div className="pt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-slate-400">
                          {updateCheckResult.latest.apkAsset && (
                            <>
                              <span className="text-amber-300 font-semibold">
                                {updateCheckResult.latest.apkAsset.name}
                              </span>
                              <span aria-hidden="true">&bull;</span>
                              <span>{formatBytes(updateCheckResult.latest.apkAsset.size)}</span>
                            </>
                          )}
                          {updateCheckResult.latest.publishedAt && (
                            <>
                              <span aria-hidden="true">&bull;</span>
                              <span>
                                Published {new Date(updateCheckResult.latest.publishedAt).toLocaleDateString()}
                              </span>
                            </>
                          )}
                          {updateCheckResult.latest.expectedSha256 && (
                            <>
                              <span aria-hidden="true">&bull;</span>
                              <span className="text-emerald-300">SHA-256 Verified</span>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {updateCheckResult.latest && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {updateCheckResult.latest.apkAsset && (
                        <button
                          type="button"
                          disabled={
                            downloadProgress.phase === 'downloading' ||
                            downloadProgress.phase === 'verifying'
                          }
                          onClick={handleInstallUpdate}
                          className={`min-h-[44px] px-4 py-2.5 rounded-xl font-extrabold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                            updateCheckResult.status === 'update_available'
                              ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-md shadow-emerald-500/20'
                              : 'bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700'
                          } disabled:opacity-60 disabled:cursor-not-allowed`}
                        >
                          {downloadProgress.phase === 'downloading' ||
                          downloadProgress.phase === 'verifying' ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Download className="w-4 h-4" />
                          )}
                          <span>
                            {updateCheckResult.status === 'update_available'
                              ? isNativeAndroidUpdater
                                ? `Download & Install ${updateCheckResult.latest.tagName}`
                                : `Download ${updateCheckResult.latest.tagName} APK`
                              : isNativeAndroidUpdater
                              ? `Reinstall ${updateCheckResult.latest.tagName}`
                              : `Download ${updateCheckResult.latest.tagName} APK`}
                          </span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          if (updateCheckResult.latest) {
                            openGitHubReleasePage(updateCheckResult.latest.htmlUrl);
                          }
                        }}
                        className="min-h-[44px] px-3.5 py-2.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-slate-200 border border-slate-800 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <ExternalLink className="w-3.5 h-3.5 text-slate-400" />
                        <span>View on GitHub</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Live Native Android Download & Install Progress */}
                {downloadProgress.phase !== 'idle' && (
                  <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-3">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span
                        className={`font-bold flex items-center gap-1.5 ${
                          downloadProgress.phase === 'error'
                            ? 'text-rose-300'
                            : downloadProgress.phase === 'permission_required'
                            ? 'text-amber-300'
                            : 'text-emerald-300'
                        }`}
                      >
                        {downloadProgress.phase === 'downloading' ||
                        downloadProgress.phase === 'verifying' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        ) : downloadProgress.phase === 'permission_required' ? (
                          <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                        ) : downloadProgress.phase === 'error' ? (
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>{downloadProgress.message}</span>
                      </span>
                      {downloadProgress.totalBytes > 0 && (
                        <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                          {formatBytes(downloadProgress.downloadedBytes)} /{' '}
                          {formatBytes(downloadProgress.totalBytes)} ({downloadProgress.progress}%)
                        </span>
                      )}
                    </div>

                    {(downloadProgress.phase === 'downloading' ||
                      downloadProgress.phase === 'verifying' ||
                      downloadProgress.phase === 'installing') && (
                      <div className="w-full h-2.5 rounded-full bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-emerald-400 transition-all duration-150"
                          style={{
                            width: `${Math.max(4, Math.min(100, downloadProgress.progress))}%`,
                          }}
                        />
                      </div>
                    )}

                    {downloadProgress.sha256Verified && (
                      <div className="text-[11px] font-mono text-emerald-300 flex items-center gap-1.5">
                        <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                        <span>SHA-256 checksum verified against GitHub Release</span>
                      </div>
                    )}

                    {downloadProgress.phase === 'permission_required' && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            openNativeInstallUnknownAppsSettings();
                          }}
                          className="min-h-[40px] px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs cursor-pointer"
                        >
                          Open Install Permission Settings
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            retryPendingNativeApkInstall();
                          }}
                          className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 font-bold text-xs cursor-pointer"
                        >
                          Install Downloaded APK
                        </button>
                      </div>
                    )}

                    {downloadProgress.phase === 'installing' && isNativeAndroidUpdater && (
                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            retryPendingNativeApkInstall();
                          }}
                          className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 font-bold text-xs cursor-pointer"
                        >
                          Re-open Android Installer
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Release Notes Highlights from GitHub */}
                {updateCheckResult.latest &&
                  (() => {
                    const highlights = extractReleaseSummaryLines(
                      updateCheckResult.latest.body,
                      10
                    );
                    if (highlights.length === 0) return null;
                    return (
                      <div className="pt-3 border-t border-slate-800/80 space-y-2">
                        <h4 className="text-xs font-mono font-bold text-amber-300">
                          What&apos;s Included in {updateCheckResult.latest.tagName}
                        </h4>
                        <ul className="space-y-1.5 text-xs sm:text-sm text-slate-200 leading-relaxed list-disc list-inside">
                          {highlights.map((line, idx) => (
                            <li key={idx}>{line}</li>
                          ))}
                        </ul>
                      </div>
                    );
                  })()}
              </section>
            )}

            {/* In-Place Upgrade Safety Note */}
            <section className="bg-slate-900/70 border border-slate-800/90 rounded-2xl sm:rounded-3xl p-4 sm:p-5 flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div className="space-y-1 text-xs text-slate-300 leading-relaxed">
                <h4 className="font-extrabold text-white">Zero Data Loss on In-Place Upgrades</h4>
                <p>
                  Because every GitHub release APK is signed with the same release certificate (<span className="font-mono text-slate-200">{APP_PACKAGE_ID}</span>), Android upgrades the app directly in place while keeping your local product catalog, saved counts, locations, and settings intact.
                </p>
              </div>
            </section>
          </div>
        )}

        {/* SUB-PAGE: RELEASE NOTES & VERSION HISTORY */}
        {activeSubPage === 'releases' && (
          <div className="space-y-5">
            {/* Top Overview & Filter Toolbar */}
            <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs font-mono text-amber-400">
                    <span>Release Notes &amp; Changelog</span>
                    <span aria-hidden="true">&bull;</span>
                    <span className="tabular-nums">{RELEASE_NOTES_HISTORY.length} Versions</span>
                  </div>
                  <h2 className="text-base sm:text-lg font-extrabold text-white">
                    Version History, Commit Logs &amp; APK Build Metadata
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-300 leading-relaxed max-w-2xl">
                    Complete release notes for every ScanCount milestone, synchronized with the automated GitHub Releases APK build pipeline.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    handleCopyReleaseText(
                      formatAllReleaseNotesMarkdown(),
                      'all-releases',
                      'Copied full Markdown changelog to clipboard.'
                    )
                  }
                  className="min-h-[44px] px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer whitespace-nowrap shrink-0 self-start"
                >
                  {copiedReleaseKey === 'all-releases' ? (
                    <Check className="w-4 h-4 stroke-[2.5]" />
                  ) : (
                    <Copy className="w-4 h-4 stroke-[2.2]" />
                  )}
                  <span>
                    {copiedReleaseKey === 'all-releases' ? 'Copied Changelog' : 'Copy Full Changelog'}
                  </span>
                </button>
              </div>

              {/* Interactive Category Filter Segmented Bar */}
              <div className="pt-2 border-t border-slate-800 flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: 'All Highlights' },
                    { id: 'features', label: 'New Features' },
                    { id: 'posSync', label: 'POS & Database Sync' },
                    { id: 'uxScanner', label: 'UX & Scanner' },
                  ] as const
                ).map((tab) => {
                  const isActive = releaseCategoryFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setReleaseCategoryFilter(tab.id);
                      }}
                      className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        isActive
                          ? 'bg-amber-500 text-slate-950 shadow-sm'
                          : 'bg-slate-950/80 text-slate-300 hover:text-white hover:bg-slate-800 border border-slate-800'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Current APK Build Metadata, SHA-256 Verification & Android Install Guide */}
            <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 shrink-0">
                    <Smartphone className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm sm:text-base font-extrabold text-white">
                      APK Build Metadata, SHA-256 Checksum &amp; Android Install Guide
                    </h3>
                    <p className="text-xs text-slate-400">
                      Published automatically to GitHub Releases on every push to main/master
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handleCopyReleaseText(
                      `sha256sum ${APP_APK_FILENAME}`,
                      'sha256-cmd',
                      'Copied SHA-256 checksum command to clipboard.'
                    )
                  }
                  className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-mono text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 self-start sm:self-auto"
                >
                  {copiedReleaseKey === 'sha256-cmd' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-slate-400" />
                  )}
                  <span>Copy sha256sum Command</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800/90 space-y-1">
                  <span className="text-slate-400 block">Active APK Asset &amp; Build</span>
                  <div className="font-mono font-bold text-amber-300 tabular-nums">
                    {APP_APK_FILENAME} &middot; Build #{APP_BUILD_NUMBER}
                  </div>
                </div>
                <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800/90 space-y-1">
                  <span className="text-slate-400 block">Package ID &amp; Target Android SDK</span>
                  <div className="font-mono font-bold text-slate-200">
                    {APP_PACKAGE_ID} &middot; {APP_TARGET_SDK}
                  </div>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-800/80 space-y-2 text-xs text-slate-300 leading-relaxed">
                <div className="font-bold text-white">
                  Signing Channel: <span className="font-normal text-emerald-300">{APP_SIGNING_CHANNEL}</span>
                </div>
                <ol className="list-decimal list-inside space-y-1 text-slate-300">
                  <li>
                    Download <span className="font-mono text-amber-300">{APP_APK_FILENAME}</span> from the GitHub Releases page onto your Android phone or handheld barcode scanner.
                  </li>
                  <li>
                    Verify the file size and <span className="font-mono text-slate-200">SHA-256 Checksum</span> table printed automatically in the GitHub Release body.
                  </li>
                  <li>
                    Tap the APK file to install directly over your existing ScanCount app—your offline IndexedDB product catalog, counts, and settings remain intact.
                  </li>
                </ol>
              </div>
            </section>

            {/* Version Timeline Cards */}
            <div className="space-y-4">
              {RELEASE_NOTES_HISTORY.map((entry) => {
                const showFeatures =
                  releaseCategoryFilter === 'all' || releaseCategoryFilter === 'features';
                const showPosSync =
                  releaseCategoryFilter === 'all' || releaseCategoryFilter === 'posSync';
                const showUxScanner =
                  releaseCategoryFilter === 'all' || releaseCategoryFilter === 'uxScanner';

                return (
                  <section
                    key={entry.tag}
                    className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4"
                  >
                    {/* Version Header */}
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-3.5 border-b border-slate-800">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-slate-400 tabular-nums">
                          <span className="text-amber-400 font-bold text-sm">{entry.tag}</span>
                          <span aria-hidden="true">&bull;</span>
                          <span>Build #{entry.buildNumber}</span>
                          <span aria-hidden="true">&bull;</span>
                          <span>{entry.releaseDate}</span>
                          {entry.isCurrent && (
                            <>
                              <span aria-hidden="true">&bull;</span>
                              <span className="text-emerald-400 font-semibold">Current Installed Release</span>
                            </>
                          )}
                        </div>
                        <h3 className="text-base sm:text-lg font-extrabold text-white">
                          {entry.title}
                        </h3>
                        <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                          {entry.summary}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          handleCopyReleaseText(
                            formatVersionReleaseNotesMarkdown(entry),
                            entry.tag,
                            `Copied ${entry.tag} release notes to clipboard.`
                          )
                        }
                        className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-slate-200 border border-slate-800 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 self-start"
                      >
                        {copiedReleaseKey === entry.tag ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5 text-slate-400" />
                        )}
                        <span>{copiedReleaseKey === entry.tag ? 'Copied' : `Copy ${entry.tag} Notes`}</span>
                      </button>
                    </div>

                    {/* Categorized Highlights */}
                    <div className="space-y-4">
                      {showFeatures && entry.highlights.features.length > 0 && (
                        <div className="space-y-2">
                          <h4 className="text-xs font-mono font-bold text-amber-300">
                            New Features ({entry.highlights.features.length})
                          </h4>
                          <ul className="space-y-1.5 text-xs sm:text-sm text-slate-200 leading-relaxed list-disc list-inside">
                            {entry.highlights.features.map((item, idx) => (
                              <li key={idx}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {showPosSync && entry.highlights.posSync.length > 0 && (
                        <div className="space-y-2">
                          <h4 className="text-xs font-mono font-bold text-emerald-300">
                            POS &amp; Database Sync ({entry.highlights.posSync.length})
                          </h4>
                          <ul className="space-y-1.5 text-xs sm:text-sm text-slate-200 leading-relaxed list-disc list-inside">
                            {entry.highlights.posSync.map((item, idx) => (
                              <li key={idx}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {showUxScanner && entry.highlights.uxScanner.length > 0 && (
                        <div className="space-y-2">
                          <h4 className="text-xs font-mono font-bold text-sky-300">
                            UX, Scanner &amp; Hardware ({entry.highlights.uxScanner.length})
                          </h4>
                          <ul className="space-y-1.5 text-xs sm:text-sm text-slate-200 leading-relaxed list-disc list-inside">
                            {entry.highlights.uxScanner.map((item, idx) => (
                              <li key={idx}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>

                    {/* Automatic Git Commit Log Section */}
                    <div className="pt-3.5 border-t border-slate-800/80 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs font-mono text-slate-400">
                        <span className="flex items-center gap-1.5 font-bold text-slate-300">
                          <GitCommit className="w-3.5 h-3.5 text-amber-400" />
                          <span>Git Commit Log ({entry.commits.length})</span>
                        </span>
                        <span className="tabular-nums">{entry.apkFilename}</span>
                      </div>
                      <div className="divide-y divide-slate-800/60 rounded-2xl bg-slate-950/60 border border-slate-800/80 overflow-hidden">
                        {entry.commits.map((commit) => (
                          <div
                            key={commit.hash}
                            className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
                          >
                            <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                              <code className="font-mono text-amber-300 font-bold shrink-0 tabular-nums">
                                {commit.hash}
                              </code>
                              <span className="text-slate-200 break-words">{commit.message}</span>
                            </div>
                            <span className="font-mono text-[11px] text-slate-400 shrink-0 tabular-nums">
                              {commit.date}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </section>
                );
              })}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
