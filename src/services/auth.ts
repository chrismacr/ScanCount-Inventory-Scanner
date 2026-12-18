import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  User,
  signOut,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { isNativeAndroidApk } from '../utils/csvParser';

// Initialize Firebase App singleton
export const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Google Auth Provider with Google Drive scopes (drive.file for backups + drive.readonly for reading POS-synced product.dbf)
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

export const googleProvider = new GoogleAuthProvider();
googleProvider.addScope(DRIVE_SCOPE);
googleProvider.addScope(DRIVE_READONLY_SCOPE);

// In-memory access token storage (NEVER localStorage per Workspace guidelines)
let cachedAccessToken: string | null = null;
let isSigningIn = false;
const tokenListeners = new Set<(token: string | null) => void>();

function notifyTokenListeners(token: string | null) {
  tokenListeners.forEach((listener) => {
    try {
      listener(token);
    } catch (e) {
      console.error('Error in token listener:', e);
    }
  });
}

export function setAccessToken(token: string | null) {
  cachedAccessToken = token;
  notifyTokenListeners(token);
}

export function clearAccessToken() {
  cachedAccessToken = null;
  notifyTokenListeners(null);
}

export function onDriveTokenChanged(callback: (token: string | null) => void): () => void {
  tokenListeners.add(callback);
  callback(cachedAccessToken);
  return () => {
    tokenListeners.delete(callback);
  };
}

// Check if returning from a mobile browser redirect sign-in flow (skip on native Android APK where redirect state is unsupported)
if (!isNativeAndroidApk()) {
  getRedirectResult(auth)
    .then((result) => {
      if (result) {
        const credential = GoogleAuthProvider.credentialFromResult(result);
        if (credential?.accessToken) {
          setAccessToken(credential.accessToken);
        }
      }
    })
    .catch((err) => {
      console.warn('Redirect sign-in check:', err);
    });
}

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, async (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        if (onAuthSuccess) onAuthSuccess(user, cachedAccessToken);
      } else if (!isSigningIn) {
        if (onAuthFailure) onAuthFailure();
      }
    } else {
      clearAccessToken();
      if (onAuthFailure) onAuthFailure();
    }
  });
};

export interface GoogleAuthErrorDetails {
  code?: string;
  message: string;
  isUnauthorizedDomain?: boolean;
  isPopupBlocked?: boolean;
  isNativeApk?: boolean;
  currentDomain?: string;
}

export function formatGoogleAuthError(error: any): GoogleAuthErrorDetails {
  const code = error?.code || '';
  const rawMessage = String(error?.message || '');
  const currentDomain = typeof window !== 'undefined' ? window.location.hostname : '';
  const onNativeApk = isNativeAndroidApk();

  if (onNativeApk || code === 'auth/native-apk-webview') {
    return {
      code: code || 'auth/native-apk-webview',
      isNativeApk: true,
      currentDomain,
      message:
        'Browser OAuth popups are disabled inside the Android APK to prevent "requested action is invalid" errors. To sync PRODUCT.DBF from Google Drive on Android, either pick PRODUCT.DBF directly from the Google Drive app using "Choose Synced File from Google Drive", or paste your Google Drive Shared Link.',
    };
  }

  if (code === 'auth/unauthorized-domain') {
    return {
      code,
      isUnauthorizedDomain: true,
      currentDomain,
      message: `This domain (${currentDomain}) is not yet authorized in Firebase Authentication. Use "Choose Synced File from Google Drive" (Device/Drive Picker) or paste a Google Drive Shared Link below.`,
    };
  }

  if (
    code === 'auth/popup-blocked' ||
    code === 'auth/cancelled-popup-request' ||
    code === 'auth/operation-not-supported-in-this-environment' ||
    rawMessage.toLowerCase().includes('invalid')
  ) {
    return {
      code,
      isPopupBlocked: !onNativeApk,
      currentDomain,
      message:
        'Sign-in popup or redirect was blocked by your browser or mobile WebView. Choose your PRODUCT.DBF file directly from the Google Drive picker or paste a Google Drive Shared Link instead.',
    };
  }

  if (code === 'auth/popup-closed-by-user') {
    return {
      code,
      currentDomain,
      message: 'Sign-in window was closed before completing authentication.',
    };
  }

  return {
    code,
    currentDomain,
    message: error?.message || 'Failed to authenticate with Google. Please try again.',
  };
}

export const googleSignIn = async (
  forceAccountSelect: boolean = false
): Promise<{ user: User; accessToken: string } | null> => {
  // Never call signInWithPopup inside the native Android APK WebView:
  // Android WebView with setSupportMultipleWindows(false) navigates the main window to
  // firebaseapp.com/__/auth/handler which fails with "The requested action is invalid."
  if (isNativeAndroidApk()) {
    const err: any = new Error(
      'To use Google Drive on Android, choose your synced PRODUCT.DBF directly from the Google Drive app picker or paste a Google Drive Shared Link.'
    );
    err.code = 'auth/native-apk-webview';
    throw err;
  }

  try {
    isSigningIn = true;
    const provider = new GoogleAuthProvider();
    provider.addScope(DRIVE_SCOPE);
    provider.addScope(DRIVE_READONLY_SCOPE);

    if (forceAccountSelect) {
      provider.setCustomParameters({ prompt: 'select_account' });
    } else if (auth.currentUser?.email) {
      provider.setCustomParameters({ login_hint: auth.currentUser.email });
    }

    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);

    if (!credential?.accessToken) {
      // Retry with explicit consent prompt if browser returned cached credential without Drive access token
      const consentProvider = new GoogleAuthProvider();
      consentProvider.addScope(DRIVE_SCOPE);
      consentProvider.addScope(DRIVE_READONLY_SCOPE);
      consentProvider.setCustomParameters({
        prompt: 'consent',
        ...(auth.currentUser?.email ? { login_hint: auth.currentUser.email } : {}),
      });
      const retryResult = await signInWithPopup(auth, consentProvider);
      const retryCredential = GoogleAuthProvider.credentialFromResult(retryResult);
      if (!retryCredential?.accessToken) {
        throw new Error('Failed to retrieve Google Drive access token from sign-in.');
      }
      setAccessToken(retryCredential.accessToken);
      return { user: retryResult.user, accessToken: retryCredential.accessToken };
    }

    setAccessToken(credential.accessToken);
    return { user: result.user, accessToken: credential.accessToken };
  } catch (error: any) {
    console.error('Google Sign In error:', error);
    throw error;
  } finally {
    isSigningIn = false;
  }
};

/**
 * Fallback redirect sign-in for mobile browsers (never used on native Android APK where Firebase redirect causes "requested action is invalid").
 */
export const googleSignInRedirect = async (): Promise<void> => {
  if (isNativeAndroidApk()) {
    throw new Error(
      'Firebase redirect sign-in is not supported inside the Android APK WebView. Tap "Save to Google Drive App" to export directly to your phone\'s Google Drive app.'
    );
  }
  const provider = new GoogleAuthProvider();
  provider.addScope(DRIVE_SCOPE);
  provider.addScope(DRIVE_READONLY_SCOPE);
  await signInWithRedirect(auth, provider);
};

export const getAccessToken = async (): Promise<string | null> => {
  return cachedAccessToken;
};

export const hasCachedDriveToken = (): boolean => {
  return Boolean(cachedAccessToken);
};

export const getCurrentUser = (): User | null => {
  return auth.currentUser;
};

export const logout = async (): Promise<void> => {
  await signOut(auth);
  clearAccessToken();
};
