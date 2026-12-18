import { User } from 'firebase/auth';
import { InventoryItem } from '../types/inventory';
import { app, auth, googleProvider, googleSignIn, logout } from './auth';
import {
  saveProductsToLocalDb,
  deleteProductsFromLocalDb,
  clearAllProductsFromLocalDb,
  loadLocalProductsFromDb,
} from './localProductDb';
import { scheduleAutoSyncToGoogleDrive } from './googleDrive';

export { app, auth, googleProvider };

// Google Authentication helpers for Google Drive access
export async function signInWithGoogle(): Promise<User> {
  try {
    const result = await googleSignIn();
    if (!result?.user) {
      throw new Error('Failed to sign in with Google');
    }
    return result.user;
  } catch (err) {
    console.error('Google Sign In error:', err);
    throw err;
  }
}

export async function signOutCurrentUser(): Promise<void> {
  try {
    await logout();
  } catch (err) {
    console.error('Sign Out error:', err);
    throw err;
  }
}

export interface SaveResult {
  success: boolean;
  savedCount: number;
  totalCatalogCount?: number;
  message: string;
  authenticated: boolean;
  savedOffline: boolean;
}

/**
 * Persists an array of InventoryItems directly to the Local Offline Product Database (IndexedDB + localStorage),
 * and schedules a Google Drive auto-sync if the user has enabled Google Drive Auto-Sync.
 */
export async function saveImportedProductsToDb(
  items: InventoryItem[],
  _session?: { id: string; name: string; createdAt?: string },
  saveOptions?: { sourceLabel?: string; immediateMirror?: boolean }
): Promise<SaveResult> {
  const localRes = await saveProductsToLocalDb(items, saveOptions);

  // Trigger debounced Google Drive auto-sync if enabled
  scheduleAutoSyncToGoogleDrive();

  const currentUser = auth.currentUser;
  return {
    success: true,
    savedCount: localRes.savedCount,
    totalCatalogCount: localRes.totalCatalogCount,
    message: `Saved ${localRes.savedCount} products to Local Offline Database (${localRes.totalCatalogCount} total in catalog).`,
    authenticated: !!currentUser,
    savedOffline: true,
  };
}

/**
 * Deletes one or more products by SKU from the Local Offline Product Database,
 * and schedules a Google Drive auto-sync if enabled.
 */
export async function deleteProductsFromDb(
  skus: string[],
  _sessionId?: string
): Promise<boolean> {
  if (skus.length === 0) return false;

  await deleteProductsFromLocalDb(skus);
  scheduleAutoSyncToGoogleDrive();

  return true;
}

/**
 * Explicitly clears all products from the Local Offline Product Database,
 * and schedules a Google Drive auto-sync if enabled.
 */
export async function clearAllProductsFromDb(
  skus: string[] = [],
  _sessionId?: string
): Promise<{ deletedCount: number }> {
  const localRes = await clearAllProductsFromLocalDb();
  scheduleAutoSyncToGoogleDrive();

  return { deletedCount: Math.max(localRes.deletedCount, skus.length) };
}

/**
 * Loads products from the Local Offline Product Database (IndexedDB + localStorage).
 */
export async function loadProductsFromDb(): Promise<InventoryItem[]> {
  return loadLocalProductsFromDb();
}
