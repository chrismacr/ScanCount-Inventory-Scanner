import React, { useState, useEffect } from 'react';
import {
  X,
  Smartphone,
  Download,
  ExternalLink,
  Copy,
  Check,
  Terminal,
  Layers,
  Sparkles,
  ShieldCheck,
  CheckCircle2,
  Cpu,
  ArrowRight,
  Info,
  AlertTriangle,
  Image
} from 'lucide-react';
import { APP_VERSION_TAG, APP_APK_FILENAME } from '../utils/version';

interface ApkExportModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const ApkExportModal: React.FC<ApkExportModalProps> = ({ isOpen, onClose }) => {
  if (!isOpen) return null;

  const [activeTab, setActiveTab] = useState<'android-studio' | 'quick' | 'pwa'>('android-studio');
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedManifest, setCopiedManifest] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isInstalled, setIsInstalled] = useState(false);

  // Read optional deployed URLs from Vite environment variables (never hardcoded in repo)
  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const isLocal = currentOrigin.includes('localhost') || currentOrigin.includes('127.0.0.1');
  const configuredSharedUrl = (
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SHARED_APP_URL) ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const configuredDevUrl = (
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_DEV_APP_URL) ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');

  const sharedAppUrl = configuredSharedUrl || (!isLocal ? currentOrigin : '');
  const devAppUrl = configuredDevUrl || currentOrigin;
  const activeUrl = isLocal ? sharedAppUrl || currentOrigin : currentOrigin;

  const pwabuilderSharedUrl = `https://www.pwabuilder.com/reportcard?site=${encodeURIComponent(sharedAppUrl || activeUrl)}`;
  const pwabuilderCurrentUrl = `https://www.pwabuilder.com/reportcard?site=${encodeURIComponent(activeUrl)}`;

  const manifestJsonString = JSON.stringify({
    id: "/",
    name: "ScanCount - Barcode Inventory Counter",
    short_name: "ScanCount",
    description: "Barcode inventory counter with CSV import/export, camera barcode scanning, and Google Drive export.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#020617",
    theme_color: "#0f172a",
    orientation: "portrait-primary",
    icons: [
      { src: "/pwa-192x192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/pwa-512x512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/pwa-maskable-512x512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
    ],
    screenshots: [
      { src: "/screenshot-wide.png", sizes: "1280x720", type: "image/png", form_factor: "wide", label: "ScanCount Desktop Dashboard" },
      { src: "/screenshot-narrow.png", sizes: "750x1334", type: "image/png", form_factor: "narrow", label: "ScanCount Mobile Barcode Scanner" }
    ],
    categories: ["business", "productivity", "utilities"]
  }, null, 2);

  useEffect(() => {
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    });

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    };
  }, []);

  if (!isOpen) return null;

  const handleCopy = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedUrl(id);
    setTimeout(() => setCopiedUrl(null), 2000);
  };

  const handleCopyCmd = (cmd: string) => {
    navigator.clipboard.writeText(cmd);
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 2000);
  };

  const handleCopyManifest = () => {
    navigator.clipboard.writeText(manifestJsonString);
    setCopiedManifest(true);
    setTimeout(() => setCopiedManifest(false), 2000);
  };

  const handleTriggerInstall = async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setIsInstalled(true);
      }
      setDeferredPrompt(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center px-3 sm:px-4 pt-[max(env(safe-area-inset-top,0px),2.75rem)] md:pt-4 pb-[max(env(safe-area-inset-bottom,0px),4.25rem)] md:pb-4 bg-slate-950/80 backdrop-blur-md animate-in fade-in duration-200">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-2xl max-h-[calc(100dvh-7rem)] md:max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="p-5 border-b border-slate-800 flex items-center justify-between bg-slate-900/50">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-lg text-white">Generate Android APK / Mobile App</h3>
              <p className="text-xs text-slate-400">
                Complete guides, PWABuilder links & ready-to-build Android source code for ScanCount
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Navigation */}
        <div className="flex border-b border-slate-800 bg-slate-950/40 px-5 pt-2 gap-2 overflow-x-auto">
          <button
            onClick={() => setActiveTab('android-studio')}
            className={`px-4 py-2.5 text-xs font-semibold rounded-t-xl transition-all cursor-pointer flex items-center gap-2 border-b-2 shrink-0 ${
              activeTab === 'android-studio'
                ? 'bg-slate-800/80 text-amber-400 border-amber-400 font-bold'
                : 'text-slate-400 border-transparent hover:text-slate-200'
            }`}
          >
            <Cpu className="w-3.5 h-3.5" />
            <span>Download Project (.zip)</span>
            <span className="px-1.5 py-0.2 bg-amber-500/20 text-amber-300 text-[10px] rounded font-mono font-bold">
              Build APK
            </span>
          </button>

          <button
            onClick={() => setActiveTab('pwa')}
            className={`px-4 py-2.5 text-xs font-semibold rounded-t-xl transition-all cursor-pointer flex items-center gap-2 border-b-2 shrink-0 ${
              activeTab === 'pwa'
                ? 'bg-slate-800/80 text-amber-400 border-amber-400 font-bold'
                : 'text-slate-400 border-transparent hover:text-slate-200'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" />
            <span>Direct Phone Install (PWA)</span>
          </button>

          <button
            onClick={() => setActiveTab('quick')}
            className={`px-4 py-2.5 text-xs font-semibold rounded-t-xl transition-all cursor-pointer flex items-center gap-2 border-b-2 shrink-0 ${
              activeTab === 'quick'
                ? 'bg-slate-800/80 text-amber-400 border-amber-400 font-bold'
                : 'text-slate-400 border-transparent hover:text-slate-200'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>PWABuilder Cloud</span>
          </button>
        </div>

        {/* Content Body */}
        <div className="p-6 overflow-y-auto space-y-6 flex-1 text-slate-300 text-sm">
          {activeTab === 'quick' && (
            <div className="space-y-5">
              <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div className="text-xs space-y-1.5">
                  <div className="font-semibold text-amber-300">Why PWABuilder says &quot;Failed to download icon&quot;:</div>
                  <p className="text-slate-300 leading-relaxed">
                    AI Studio preview URLs (<code className="text-amber-200 font-mono text-[11px]">ais-pre-*.run.app</code>) are protected by Google Cloud&apos;s authentication layer (<code className="text-slate-400 font-mono text-[10px]">/__cookie_check.html</code>). Because PWABuilder is an external automated robot, Google blocks it from downloading images.
                  </p>
                  <p className="text-emerald-400 font-medium">
                    👉 <strong>Fastest Solution:</strong> Click the <strong>&quot;Direct Phone Install (PWA)&quot;</strong> tab above to install directly onto your Android device in 5 seconds with zero build tools!
                  </p>
                </div>
              </div>

              {/* Direct PWABuilder Action Button */}
              <div className="bg-gradient-to-br from-amber-500/10 via-slate-800/60 to-slate-900 border border-amber-500/30 rounded-2xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                  <div>
                    <h4 className="text-sm font-bold text-white flex items-center gap-2">
                      <span>Direct PWABuilder Report Card Link</span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 font-medium">Ready</span>
                    </h4>
                    <p className="text-xs text-slate-400 mt-1">
                      Direct link configured with your app's public URL and pre-packaged manifest.
                    </p>
                  </div>
                  <a
                    href={pwabuilderSharedUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-gradient-to-r from-amber-500 to-amber-400 hover:from-amber-400 hover:to-amber-300 text-slate-950 font-bold text-xs shadow-lg shadow-amber-500/25 transition-all cursor-pointer shrink-0"
                  >
                    <span>Launch PWABuilder</span>
                    <ExternalLink className="w-4 h-4" />
                  </a>
                </div>

                <div className="pt-2 border-t border-slate-700/60 flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-slate-400">PWABuilder URL:</span>
                  <code className="bg-slate-950 px-2.5 py-1 rounded-lg border border-slate-800 text-amber-300 text-[11px] font-mono select-all break-all">
                    {pwabuilderSharedUrl}
                  </code>
                  <button
                    onClick={() => handleCopy(pwabuilderSharedUrl, 'pwa-direct')}
                    className="ml-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-200 text-xs cursor-pointer transition-colors"
                  >
                    {copiedUrl === 'pwa-direct' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedUrl === 'pwa-direct' ? 'Copied Link' : 'Copy PWABuilder Link'}</span>
                  </button>
                </div>
              </div>

              {/* Public App URLs */}
              <div className="bg-slate-800/60 border border-slate-700/60 rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white uppercase tracking-wider">
                    Your Application URLs
                  </span>
                </div>
                
                {/* Shared App URL */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300 font-medium">Shared Public URL (Use this for PWABuilder):</span>
                    <button
                      onClick={() => handleCopy(sharedAppUrl, 'shared')}
                      className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-700 hover:bg-slate-600 text-[11px] text-amber-300 transition-colors cursor-pointer"
                    >
                      {copiedUrl === 'shared' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedUrl === 'shared' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <div className="font-mono text-xs bg-slate-950 p-2.5 rounded-xl border border-slate-800 text-slate-300 break-all select-all">
                    {sharedAppUrl}
                  </div>
                  <p className="text-[11px] text-slate-400">
                    💡 <em>Important:</em> If you get an error in PWABuilder, make sure you clicked the <strong>Share</strong> button in the top right of the Google AI Studio toolbar to activate the public preview.
                  </p>
                </div>

                {/* Development App URL */}
                <div className="space-y-1.5 pt-2 border-t border-slate-700/50">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400 font-medium">Development URL (Requires Google Login):</span>
                    <button
                      onClick={() => handleCopy(devAppUrl, 'dev')}
                      className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-700 hover:bg-slate-600 text-[11px] text-slate-300 transition-colors cursor-pointer"
                    >
                      {copiedUrl === 'dev' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedUrl === 'dev' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <div className="font-mono text-xs bg-slate-950/60 p-2 rounded-xl border border-slate-800/60 text-slate-400 break-all select-all">
                    {devAppUrl}
                  </div>
                </div>
              </div>

              {/* PWABuilder Icon Diagnostic & 1-Click Fix */}
              <div className="bg-slate-800/80 border border-amber-500/30 rounded-2xl p-4 space-y-4">
                <div className="flex items-start gap-3">
                  <div className="w-8 h-8 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center shrink-0 mt-0.5">
                    <AlertTriangle className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-white uppercase tracking-wider">
                      PWABuilder Icon Fix (Why it happens &amp; 1-Click Solution)
                    </h4>
                    <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                      <strong>Why PWABuilder says it won't accept your icon:</strong> AI Studio URLs (<code className="text-amber-300 font-mono text-[11px]">ais-dev-...</code> &amp; <code className="text-amber-300 font-mono text-[11px]">ais-pre-...</code>) require Google authentication cookies. When PWABuilder’s automated cloud bot tries to fetch <code className="text-slate-200 font-mono text-[11px]">/pwa-512x512.png</code>, Google redirects it to the login screen (<code className="text-slate-400 font-mono text-[10px]">/__cookie_check.html</code>) instead of returning the PNG image.
                    </p>
                  </div>
                </div>

                <div className="bg-slate-950/70 rounded-xl p-3 border border-slate-800 space-y-2.5">
                  <div className="text-xs font-semibold text-amber-300 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Quick 2-Step Fix:</span>
                  </div>
                  <ol className="text-xs text-slate-300 space-y-1.5 list-decimal list-inside pl-1 leading-relaxed">
                    <li>Download the 512×512 PNG icon using the button below.</li>
                    <li>In PWABuilder, on the Report Card under <strong>"Manifest" &gt; "Icons"</strong> (or "Edit Manifest"), click <strong>"Upload Icon"</strong> and choose the downloaded file.</li>
                  </ol>
                  <p className="text-[11px] text-emerald-400 font-medium">
                    ✅ PWABuilder will immediately accept the icon and enable the <strong>"Package for Android"</strong> button!
                  </p>
                </div>

                {/* Icon Previews & Direct Downloads */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  {/* Standard 512x512 */}
                  <div className="bg-slate-900/90 border border-slate-700/60 rounded-xl p-3 flex items-center gap-3">
                    <div className="w-14 h-14 rounded-2xl bg-slate-950 border border-slate-800 p-1 flex items-center justify-center shrink-0 overflow-hidden shadow-inner">
                      <img src="/pwa-512x512.png" alt="ScanCount 512x512 Icon" className="w-full h-full object-contain rounded-xl" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-bold text-white truncate">Standard 512×512 PNG</div>
                      <div className="text-[11px] text-slate-400">Universal Android &amp; PWA</div>
                      <a
                        href="/pwa-512x512.png"
                        download="scancount-icon-512.png"
                        className="mt-1.5 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold transition-all cursor-pointer shadow-sm"
                      >
                        <Download className="w-3 h-3" />
                        <span>Download 512px PNG</span>
                      </a>
                    </div>
                  </div>

                  {/* Maskable 512x512 */}
                  <div className="bg-slate-900/90 border border-slate-700/60 rounded-xl p-3 flex items-center gap-3">
                    <div className="w-14 h-14 rounded-2xl bg-slate-950 border border-slate-800 p-1 flex items-center justify-center shrink-0 overflow-hidden shadow-inner relative">
                      <img src="/pwa-maskable-512x512.png" alt="ScanCount Maskable Icon" className="w-full h-full object-contain" />
                      <div className="absolute inset-1.5 border border-dashed border-amber-400/40 rounded-full pointer-events-none" title="Safe zone" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-bold text-white truncate">Maskable 512×512 PNG</div>
                      <div className="text-[11px] text-slate-400">Android Adaptive Safe Zone</div>
                      <a
                        href="/pwa-maskable-512x512.png"
                        download="scancount-maskable-512.png"
                        className="mt-1.5 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 text-amber-300 text-xs font-medium transition-all cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        <span>Download Maskable PNG</span>
                      </a>
                    </div>
                  </div>
                </div>
              </div>

              {/* Backup: Copy Manifest JSON */}
              <div className="bg-slate-800/60 border border-slate-700/60 rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-xs font-semibold text-white uppercase tracking-wider block">
                      Manifest JSON (Fallback)
                    </span>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      If PWABuilder asks you to paste or verify your manifest manually, you can copy the full JSON here:
                    </p>
                  </div>
                  <button
                    onClick={handleCopyManifest}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-medium text-amber-300 transition-colors cursor-pointer shrink-0"
                  >
                    {copiedManifest ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedManifest ? 'Manifest Copied!' : 'Copy Manifest JSON'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'android-studio' && (
            <div className="space-y-5">
              <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center gap-3.5">
                <img
                  src="/pwa-512x512.png"
                  alt="ScanCount Custom App Icon"
                  referrerPolicy="no-referrer"
                  className="w-14 h-14 rounded-2xl shadow-lg border border-amber-500/30 shrink-0"
                />
                <div className="text-xs space-y-1">
                  <div className="font-semibold text-emerald-300 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Kotlin Native Shell (<code className="text-amber-300 font-mono">MainActivity.kt</code>) &amp; Permanently Signed APK Ready!</span>
                  </div>
                  <p className="text-slate-300 leading-relaxed">
                    Configured with idiomatic <strong>Kotlin 2.1</strong> (<code className="text-amber-400 font-mono">MainActivity.kt</code>), custom ScanCount barcode launcher icon across all Android densities (<code className="text-amber-400 font-mono">mdpi</code>–<code className="text-amber-400 font-mono">xxxhdpi</code> &amp; Adaptive Vector), permanent RSA-2048 keystore (<code className="text-amber-400 font-mono">scancount-release.keystore</code>), <strong>v1 + v2 APK Signature Schemes</strong>, and <code className="text-amber-400 font-mono">targetSdkVersion 34</code>.
                  </p>
                </div>
              </div>

              {/* Why an APK might say "App not installed" & how it is fixed */}
              <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4 space-y-2 text-xs">
                <div className="font-bold text-amber-300 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>Important When Installing on Your Phone:</span>
                </div>
                <ul className="list-disc list-inside space-y-1.5 text-slate-300 leading-relaxed">
                  <li>
                    <strong>Versioned GitHub Releases (Never Overwrites Old Releases):</strong> Every push to GitHub automatically creates a new versioned release tag (e.g. <code className="text-amber-300 font-mono">{APP_VERSION_TAG}</code>) with its own <code className="text-emerald-300 font-mono font-bold">{APP_APK_FILENAME}</code> file in your repository&apos;s <strong>Releases</strong> section while preserving all earlier versions.
                  </li>
                  <li>
                    <strong>Play Protect Prompt:</strong> If Google Play Protect shows &ldquo;Unrecognized app developer&rdquo;, tap <strong>More details &gt; Install anyway</strong>.
                  </li>
                  <li>
                    <strong>Consistent Signature Guarantee:</strong> Package ID is <code className="text-amber-300 font-mono">com.scancount.app</code> signed with a fixed certificate so future builds install right on top without signature conflicts.
                  </li>
                </ul>
              </div>

              {/* Download Source Zip */}
              <div className="bg-slate-800/60 border border-slate-700/60 rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-xs font-bold text-white uppercase tracking-wider">
                      Option A: Download Ready Android Studio Project (.zip)
                    </h4>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Includes Kotlin source (<code className="text-amber-300 font-mono">MainActivity.kt</code>), Gradle files, permanent signing keystore, AndroidManifest with Camera access, and synced assets.
                    </p>
                  </div>
                  <a
                    href="/scancount-android-project.zip"
                    download="scancount-android-project.zip"
                    className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow-md transition-all cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download Project (.zip)</span>
                  </a>
                </div>
              </div>

              {/* Steps in Android Studio */}
              <div className="bg-slate-800/60 border border-slate-700/60 rounded-2xl p-4 space-y-3">
                <span className="text-xs font-semibold text-white uppercase tracking-wider block">
                  Option B: Build in Android Studio
                </span>
                <ol className="text-xs space-y-2.5 list-decimal list-inside text-slate-300 leading-relaxed">
                  <li>Download or open the <code className="text-amber-300 font-mono">android/</code> folder in <strong>Android Studio</strong>.</li>
                  <li>Wait for Gradle to sync dependencies automatically.</li>
                  <li>
                    Go to the top menu: <strong className="text-amber-300">Build &gt; Build Bundle(s) / APK(s) &gt; Build APK(s)</strong>.
                  </li>
                  <li>
                    Android Studio will build a signed APK ready to install on any Android phone or barcode scanner!
                  </li>
                </ol>
              </div>

              {/* CLI Command */}
              <div className="bg-slate-800/60 border border-slate-700/60 rounded-2xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white uppercase tracking-wider flex items-center gap-1.5">
                    <Terminal className="w-3.5 h-3.5 text-amber-400" />
                    <span>Or Build Signed Release APK with Command Line:</span>
                  </span>
                  <button
                    onClick={() => handleCopyCmd('cd android && ./gradlew assembleRelease')}
                    className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-700 hover:bg-slate-600 text-[11px] text-amber-300 cursor-pointer"
                  >
                    {copiedCmd ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedCmd ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <div className="font-mono text-xs bg-slate-950 p-2.5 rounded-xl border border-slate-800 text-slate-300">
                  cd android &amp;&amp; ./gradlew assembleRelease
                </div>
                <p className="text-[11px] text-slate-400">
                  The signed release APK will be output to: <code className="text-slate-300 font-mono">android/app/build/outputs/apk/release/app-release.apk</code>
                </p>
              </div>
            </div>
          )}

          {activeTab === 'pwa' && (
            <div className="space-y-5">
              <div className="p-4 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 flex items-start gap-3">
                <Smartphone className="w-5 h-5 text-indigo-400 shrink-0 mt-0.5" />
                <div className="text-xs space-y-1">
                  <div className="font-semibold text-indigo-300">Install Directly on Phone (No APK Compilation Needed)</div>
                  <p className="text-slate-300 leading-relaxed">
                    Progressive Web Apps (PWAs) run with identical standalone app behavior as an APK: fullscreen mode, home screen icon, instant loading, hardware/camera barcode scanning, and offline local storage.
                  </p>
                  <p className="text-emerald-400 font-semibold pt-1">
                    ✓ <strong>Zero-Overwrite Guarantee:</strong> Installing the app operates in persistent device storage. It will never overwrite, erase, or reset any existing databases or inventory records.
                  </p>
                </div>
              </div>

              {deferredPrompt && (
                <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-between gap-4">
                  <div>
                    <h4 className="text-xs font-bold text-amber-300">Browser Ready to Install</h4>
                    <p className="text-[11px] text-slate-300">Add ScanCount directly to your apps screen now.</p>
                  </div>
                  <button
                    onClick={handleTriggerInstall}
                    className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow-md transition-all cursor-pointer shrink-0"
                  >
                    Install ScanCount
                  </button>
                </div>
              )}

              <div className="bg-slate-800/60 border border-slate-700/60 rounded-2xl p-4 space-y-3">
                <span className="text-xs font-semibold text-white uppercase tracking-wider block">
                  How to Install on Android / Zebra / Honeywell:
                </span>
                <ol className="text-xs space-y-2.5 list-decimal list-inside text-slate-300 leading-relaxed">
                  <li>
                    Open Chrome or Samsung Internet on your mobile device.
                  </li>
                  <li>
                    Navigate to: <strong className="text-amber-300">{sharedAppUrl}</strong>
                  </li>
                  <li>
                    Tap the <strong>three dots (⋮)</strong> in the top-right corner of Chrome.
                  </li>
                  <li>
                    Select <strong className="text-white">"Install app"</strong> or <strong className="text-white">"Add to Home screen"</strong>.
                  </li>
                  <li>
                    Launch ScanCount from your app drawer — it will open in fullscreen mode without any browser interface!
                  </li>
                </ol>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-slate-800 bg-slate-900/50 flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Kotlin 2.1 &bull; Capacitor 8 &bull; Camera Permissions &bull; Offline PWA Ready</span>
          </div>
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
