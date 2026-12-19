// GitHub Releases app update checker and Android APK / web installer service

import { APP_VERSION, APP_VERSION_TAG, APP_BUILD_NUMBER, APP_GITHUB_REPO } from '../utils/version';

const GITHUB_REPO_STORAGE_KEY = 'scancount_github_update_repo_v1';
const LAST_UPDATE_CHECK_STORAGE_KEY = 'scancount_last_update_check_v1';

export interface GitHubReleaseAssetInfo {
  name: string;
  size: number;
  downloadUrl: string;
  contentType: string;
  updatedAt: string;
}

export interface GitHubReleaseInfo {
  repo: string;
  tagName: string;
  version: string;
  buildNumber: number | null;
  title: string;
  body: string;
  publishedAt: string;
  htmlUrl: string;
  isPrerelease: boolean;
  apkAsset: GitHubReleaseAssetInfo | null;
  expectedSha256: string | null;
}

export interface InstalledAppVersionInfo {
  version: string;
  versionTag: string;
  buildNumber: number;
  versionCode: number | null;
  isNativeAndroid: boolean;
}

export interface UpdateCheckResult {
  status: 'update_available' | 'up_to_date' | 'no_releases';
  checkedAt: string;
  repo: string;
  installed: InstalledAppVersionInfo;
  latest: GitHubReleaseInfo | null;
  message: string;
}

export type UpdateDownloadPhase =
  | 'idle'
  | 'downloading'
  | 'verifying'
  | 'permission_required'
  | 'installing'
  | 'error';

export interface UpdateDownloadProgress {
  phase: UpdateDownloadPhase;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
  sha256Verified?: boolean;
}

interface NativeAndroidUpdaterBridge {
  getInstalledAppVersionInfo?: () => string;
  canRequestPackageInstalls?: () => boolean;
  openInstallUnknownAppsSettings?: () => boolean;
  downloadAndInstallApk?: (apkUrl: string, fileName: string, expectedSha256: string) => boolean;
  installPendingApk?: () => boolean;
  openExternalUrl?: (url: string) => boolean;
}

function getAndroidUpdaterBridge(): NativeAndroidUpdaterBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { AndroidExporter?: NativeAndroidUpdaterBridge })
    .AndroidExporter;
  return bridge && typeof bridge.downloadAndInstallApk === 'function' ? bridge : null;
}

export function isNativeAndroidUpdaterAvailable(): boolean {
  return getAndroidUpdaterBridge() !== null;
}

/**
 * Normalizes a GitHub repository input such as "owner/repo",
 * "https://github.com/owner/repo", or "https://github.com/owner/repo/releases"
 * into a clean "owner/repo" string, or returns null if invalid.
 */
export function normalizeGitHubRepo(input: string): string | null {
  const trimmed = (input || '').trim();
  if (!trimmed) return null;

  let candidate = trimmed
    .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
    .replace(/^github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');

  const parts = candidate.split('/').filter(Boolean);
  if (parts.length < 2) return null;

  const owner = parts[0];
  const repo = parts[1];
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    return null;
  }

  return `${owner}/${repo}`;
}

export function getSavedGitHubRepoOverride(): string {
  if (typeof window === 'undefined') return '';
  try {
    return localStorage.getItem(GITHUB_REPO_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function saveGitHubRepoOverride(repoInput: string): string | null {
  const trimmed = (repoInput || '').trim();
  if (!trimmed) {
    try {
      localStorage.removeItem(GITHUB_REPO_STORAGE_KEY);
    } catch {
      // ignore storage error
    }
    return '';
  }
  const normalized = normalizeGitHubRepo(trimmed);
  if (!normalized) return null;
  try {
    localStorage.setItem(GITHUB_REPO_STORAGE_KEY, normalized);
  } catch {
    // ignore storage error
  }
  return normalized;
}

export function getConfiguredGitHubRepo(): string {
  const override = normalizeGitHubRepo(getSavedGitHubRepoOverride());
  if (override) return override;
  const buildRepo = normalizeGitHubRepo(APP_GITHUB_REPO);
  if (buildRepo) return buildRepo;
  return '';
}

export function getLastUpdateCheckTimestamp(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(LAST_UPDATE_CHECK_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function getInstalledAppVersionInfo(): InstalledAppVersionInfo {
  const fallbackBuild = Number.parseInt(APP_BUILD_NUMBER, 10) || 1;
  const bridge = getAndroidUpdaterBridge();

  if (bridge && typeof bridge.getInstalledAppVersionInfo === 'function') {
    try {
      const raw = bridge.getInstalledAppVersionInfo();
      const parsed = raw ? JSON.parse(raw) : null;
      const nativeName =
        parsed && typeof parsed.versionName === 'string' && parsed.versionName.trim()
          ? parsed.versionName.trim()
          : '';
      const nativeCode =
        parsed && typeof parsed.versionCode === 'number' && Number.isFinite(parsed.versionCode)
          ? parsed.versionCode
          : null;

      if (nativeName) {
        const cleanVersion = nativeName.replace(/^v/i, '');
        const derivedBuild =
          nativeCode !== null && nativeCode > 100 ? nativeCode - 100 : fallbackBuild;
        return {
          version: cleanVersion,
          versionTag: `v${cleanVersion}`,
          buildNumber: derivedBuild,
          versionCode: nativeCode,
          isNativeAndroid: true,
        };
      }
    } catch {
      // fall through to web build metadata
    }
  }

  const cleanWebVersion = APP_VERSION.replace(/^v/i, '');
  return {
    version: cleanWebVersion,
    versionTag: APP_VERSION_TAG,
    buildNumber: fallbackBuild,
    versionCode: null,
    isNativeAndroid: bridge !== null,
  };
}

/**
 * Compares two dot-separated semantic versions numerically (e.g. "v1.2.15" vs "1.2.2").
 * Returns > 0 if `a > b`, < 0 if `a < b`, and 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string): number[] =>
    (v || '')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((part) => {
        const n = Number.parseInt(part.replace(/[^0-9]/g, ''), 10);
        return Number.isFinite(n) ? n : 0;
      });

  const pa = parse(a);
  const pb = parse(b);
  const maxLen = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < maxLen; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function extractBuildNumberFromRelease(tagName: string, title: string, body: string): number | null {
  const titleMatch = /\(Build\s*#(\d+)\)/i.exec(title || '');
  if (titleMatch) return Number.parseInt(titleMatch[1], 10);

  const bodyMatch = /Build\s*#`?(\d+)`?/i.exec(body || '');
  if (bodyMatch) return Number.parseInt(bodyMatch[1], 10);

  // Fallback for v1.2.<run_number> tags
  const parts = (tagName || '').replace(/^v/i, '').split('.');
  if (parts.length >= 3) {
    const patch = Number.parseInt(parts[2], 10);
    if (Number.isFinite(patch)) return patch;
  }
  return null;
}

function extractSha256FromReleaseBody(body: string): string | null {
  if (!body) return null;
  const tableMatch = /SHA-256\s+Checksum[^0-9a-fA-F]*`?([0-9a-fA-F]{64})`?/i.exec(body);
  if (tableMatch) return tableMatch[1].toLowerCase();

  const echoMatch = /echo\s+"([0-9a-fA-F]{64})\s+[^"]+\.apk"/i.exec(body);
  if (echoMatch) return echoMatch[1].toLowerCase();

  return null;
}

interface RawGitHubAsset {
  name?: string;
  size?: number;
  browser_download_url?: string;
  content_type?: string;
  updated_at?: string;
}

interface RawGitHubRelease {
  tag_name?: string;
  name?: string;
  body?: string;
  published_at?: string;
  created_at?: string;
  html_url?: string;
  prerelease?: boolean;
  draft?: boolean;
  assets?: RawGitHubAsset[];
}

function parseGitHubRelease(repo: string, raw: RawGitHubRelease): GitHubReleaseInfo {
  const tagName = String(raw.tag_name || '').trim();
  const version = tagName.replace(/^v/i, '');
  const title = String(raw.name || tagName || 'Latest Release').trim();
  const body = String(raw.body || '');
  const assets = Array.isArray(raw.assets) ? raw.assets : [];

  const apkCandidates = assets.filter(
    (a) =>
      typeof a.name === 'string' &&
      a.name.toLowerCase().endsWith('.apk') &&
      typeof a.browser_download_url === 'string' &&
      a.browser_download_url.startsWith('https://')
  );
  const preferredApk =
    apkCandidates.find((a) => /^scancount/i.test(a.name || '')) || apkCandidates[0] || null;

  return {
    repo,
    tagName: tagName || `v${version}`,
    version,
    buildNumber: extractBuildNumberFromRelease(tagName, title, body),
    title,
    body,
    publishedAt: String(raw.published_at || raw.created_at || ''),
    htmlUrl:
      typeof raw.html_url === 'string' && raw.html_url.startsWith('https://github.com/')
        ? raw.html_url
        : `https://github.com/${repo}/releases`,
    isPrerelease: Boolean(raw.prerelease),
    apkAsset: preferredApk
      ? {
          name: preferredApk.name || 'ScanCount.apk',
          size: Number(preferredApk.size) || 0,
          downloadUrl: preferredApk.browser_download_url || '',
          contentType:
            preferredApk.content_type || 'application/vnd.android.package-archive',
          updatedAt: preferredApk.updated_at || '',
        }
      : null,
    expectedSha256: extractSha256FromReleaseBody(body),
  };
}

/**
 * Checks GitHub Releases for a newer version of ScanCount.
 */
export async function checkForGitHubUpdates(repoInput?: string): Promise<UpdateCheckResult> {
  const repo = normalizeGitHubRepo(repoInput || getConfiguredGitHubRepo());
  if (!repo) {
    throw new Error(
      'GitHub repository is not configured yet. Enter your repository (owner/repo) below to check for updates.'
    );
  }

  const installed = getInstalledAppVersionInfo();
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
  };

  let response: Response;
  try {
    response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      method: 'GET',
      headers,
      cache: 'no-store',
    });
  } catch {
    throw new Error(
      'Could not reach GitHub. Check your internet connection and try again.'
    );
  }

  let releaseData: RawGitHubRelease | null = null;

  if (response.ok) {
    releaseData = (await response.json()) as RawGitHubRelease;
  } else if (response.status === 404) {
    // Either repo has no published stable release yet, or repo is private/not found.
    const listResp = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=5`, {
      method: 'GET',
      headers,
      cache: 'no-store',
    });

    if (listResp.ok) {
      const list = (await listResp.json()) as RawGitHubRelease[];
      releaseData = Array.isArray(list) ? list.find((r) => !r.draft) || null : null;
    } else if (listResp.status === 404) {
      throw new Error(
        `Repository "${repo}" was not found or is private. Make sure the repository is public and spelled as owner/repo.`
      );
    } else if (listResp.status === 403) {
      throw new Error(
        'GitHub API rate limit reached for this network. Please wait a few minutes and try again.'
      );
    } else {
      throw new Error(`GitHub returned HTTP ${listResp.status} while checking releases.`);
    }
  } else if (response.status === 403) {
    throw new Error(
      'GitHub API rate limit reached for this network. Please wait a few minutes and try again.'
    );
  } else {
    throw new Error(`GitHub returned HTTP ${response.status} while checking for updates.`);
  }

  const checkedAt = new Date().toISOString();
  try {
    localStorage.setItem(LAST_UPDATE_CHECK_STORAGE_KEY, checkedAt);
  } catch {
    // ignore storage error
  }

  if (!releaseData) {
    return {
      status: 'no_releases',
      checkedAt,
      repo,
      installed,
      latest: null,
      message: `No published GitHub Releases were found yet for ${repo}.`,
    };
  }

  const latest = parseGitHubRelease(repo, releaseData);
  const versionComparison = compareSemver(latest.version, installed.version);
  const isNewer =
    versionComparison > 0 ||
    (versionComparison === 0 &&
      latest.buildNumber !== null &&
      latest.buildNumber > installed.buildNumber);

  return {
    status: isNewer ? 'update_available' : 'up_to_date',
    checkedAt,
    repo,
    installed,
    latest,
    message: isNewer
      ? `Update ${latest.tagName} is available (currently on ${installed.versionTag}).`
      : `You are running the latest version (${installed.versionTag}).`,
  };
}

export function subscribeToNativeUpdateProgress(
  listener: (progress: UpdateDownloadProgress) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const win = window as unknown as {
    __onScanCountUpdateProgress?: (progress: UpdateDownloadProgress) => void;
  };
  win.__onScanCountUpdateProgress = listener;
  return () => {
    if (win.__onScanCountUpdateProgress === listener) {
      delete win.__onScanCountUpdateProgress;
    }
  };
}

/**
 * Starts downloading and installing a GitHub Release APK.
 * On Android APK builds, streams the APK natively via MainActivity, verifies SHA-256,
 * and opens the Android Package Installer.
 * On web browsers, triggers a direct APK file download.
 */
export function startApkUpdateInstall(
  release: GitHubReleaseInfo
): { mode: 'native' | 'web'; started: boolean; error?: string } {
  const apk = release.apkAsset;
  if (!apk || !apk.downloadUrl) {
    return {
      mode: isNativeAndroidUpdaterAvailable() ? 'native' : 'web',
      started: false,
      error: 'This GitHub release does not have a downloadable .apk file attached yet.',
    };
  }

  const bridge = getAndroidUpdaterBridge();
  if (bridge && typeof bridge.downloadAndInstallApk === 'function') {
    const started = bridge.downloadAndInstallApk(
      apk.downloadUrl,
      apk.name,
      release.expectedSha256 || ''
    );
    return {
      mode: 'native',
      started,
      error: started ? undefined : 'An update download is already in progress.',
    };
  }

  // Web browser fallback: trigger direct download via anchor element
  if (typeof document !== 'undefined') {
    const link = document.createElement('a');
    link.href = apk.downloadUrl;
    link.download = apk.name;
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return { mode: 'web', started: true };
  }

  return {
    mode: 'web',
    started: false,
    error: 'Browser download is unavailable in this environment.',
  };
}

export function retryPendingNativeApkInstall(): boolean {
  const bridge = getAndroidUpdaterBridge();
  if (bridge && typeof bridge.installPendingApk === 'function') {
    return bridge.installPendingApk();
  }
  return false;
}

export function openNativeInstallUnknownAppsSettings(): boolean {
  const bridge = getAndroidUpdaterBridge();
  if (bridge && typeof bridge.openInstallUnknownAppsSettings === 'function') {
    return bridge.openInstallUnknownAppsSettings();
  }
  return false;
}

export function openGitHubReleasePage(url: string): void {
  const bridge = getAndroidUpdaterBridge();
  if (bridge && typeof bridge.openExternalUrl === 'function') {
    bridge.openExternalUrl(url);
    return;
  }
  if (typeof document !== 'undefined' && url.startsWith('https://github.com/')) {
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

/**
 * Extracts concise bullet/summary lines from the GitHub release markdown body
 * for display inside the Settings update card.
 */
export function extractReleaseSummaryLines(body: string, maxLines = 8): string[] {
  if (!body) return [];
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const highlights: string[] = [];
  for (const line of lines) {
    if (line.startsWith('### APK Build Metadata') || line.startsWith('### Android Installation')) {
      break;
    }
    if (line.startsWith('- ') || line.startsWith('* ')) {
      const cleaned = line
        .replace(/^[-*]\s+/, '')
        .replace(/\*\*/g, '')
        .replace(/`/g, '')
        .trim();
      if (cleaned) {
        highlights.push(cleaned);
        if (highlights.length >= maxLines) break;
      }
    }
  }
  return highlights;
}
