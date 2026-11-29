/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import firebaseConfig from '../../firebase-applet-config.json';
import { GoogleSignIn } from '@capawesome/capacitor-google-sign-in';
import { Capacitor } from '@capacitor/core';
import { auth } from './firebaseClient';
import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup, User } from 'firebase/auth';

export interface GoogleDriveUser {
  email: string;
  name: string;
  picture?: string;
  accessToken: string;
  expiresAt: number;
}

export interface GoogleDriveBackupFile {
  id: string;
  name: string;
  createdTime: string;
  modifiedTime?: string;
  size: number;
  formattedSize: string;
  formattedDate: string;
  description?: string;
  appProperties?: Record<string, string>;
  isAuto?: boolean;
}

const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const LEGACY_STALE_CLIENT_PREFIX = '864337937711-';

export const DRIVE_SCOPES = [
  DRIVE_FILE_SCOPE,
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile'
];

export const DEFAULT_GOOGLE_CLIENT_ID =
  (firebaseConfig as { oAuthClientId?: string }).oAuthClientId ||
  '834307898677-6sh4d2s80ucmvk7u8k4c2f647ij418v2.apps.googleusercontent.com';

// In-memory Drive session cache (never persisted to localStorage or sessionStorage)
let cachedDriveUser: GoogleDriveUser | null = null;
let isSigningIn = false;

// Clean up any legacy persisted tokens from earlier versions
if (typeof window !== 'undefined') {
  try {
    window.localStorage?.removeItem('cafe_google_drive_user');
    window.sessionStorage?.removeItem('cafe_google_drive_user');
  } catch {
    // Ignore storage cleanup restrictions
  }
}

export function getCachedGoogleDriveUser(): GoogleDriveUser | null {
  if (!cachedDriveUser || !cachedDriveUser.accessToken) {
    return null;
  }
  if (cachedDriveUser.expiresAt && Date.now() >= cachedDriveUser.expiresAt) {
    cachedDriveUser = null;
    return null;
  }
  return cachedDriveUser;
}

export function setCachedGoogleDriveUser(user: GoogleDriveUser | null): void {
  cachedDriveUser = user && user.accessToken ? user : null;
}

export function clearCachedGoogleDriveUser(): void {
  cachedDriveUser = null;
}

export async function getAccessToken(): Promise<string | null> {
  return getCachedGoogleDriveUser()?.accessToken || null;
}

/**
 * Initialize Firebase Auth state listener for Google Drive in-memory token lifecycle.
 * Clears cached token when the user signs out.
 */
export function initGoogleDriveAuth(
  onAuthSuccess?: (driveUser: GoogleDriveUser, firebaseUser: User | null) => void,
  onAuthFailure?: () => void
): () => void {
  return onAuthStateChanged(auth, (firebaseUser: User | null) => {
    const activeUser = getCachedGoogleDriveUser();
    if (firebaseUser) {
      if (activeUser) {
        onAuthSuccess?.(activeUser, firebaseUser);
      } else if (!isSigningIn) {
        cachedDriveUser = null;
        onAuthFailure?.();
      }
    } else if (activeUser) {
      // Clear cached token if user signed out of Firebase Auth
      cachedDriveUser = null;
      onAuthFailure?.();
    } else if (!isSigningIn) {
      cachedDriveUser = null;
      onAuthFailure?.();
    }
  });
}

// Ensure GIS script is loaded
export function loadGisScript(): Promise<void> {
  return new Promise((resolve) => {
    if ((window as any).google?.accounts?.oauth2) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => resolve();
    document.head.appendChild(script);
  });
}

/**
 * Fetch Google user profile using access token
 */
export async function fetchGoogleProfile(accessToken: string): Promise<{ email: string; name: string; picture?: string } | null> {
  if (!accessToken || !accessToken.trim()) {
    return null;
  }
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (res.ok) {
      const data = await res.json();
      return {
        email: data.email || 'حساب Google',
        name: data.name || data.given_name || 'مستخدم Google',
        picture: data.picture
      };
    }
  } catch {
    // Quietly ignore profile fetch failures
  }
  return null;
}

function buildDriveProvider(forceAccountSelection: boolean = true): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  DRIVE_SCOPES.forEach((scope) => provider.addScope(scope));
  if (forceAccountSelection) {
    provider.setCustomParameters({ prompt: 'select_account' });
  }
  return provider;
}

/**
 * Web sign-in using Firebase Auth GoogleAuthProvider popup (primary on Web/Laptop)
 */
export async function signInWithFirebaseGooglePopup(): Promise<GoogleDriveUser | null> {
  try {
    isSigningIn = true;
    const provider = buildDriveProvider(true);
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken;

    if (!accessToken) {
      throw new Error('لم يتم استلام تصريح Google Drive Access Token من تسجيل الدخول.');
    }

    const email = result.user.email || 'user@google.com';
    const name = result.user.displayName || 'مستخدم Google';
    const picture = result.user.photoURL || undefined;

    const driveUser: GoogleDriveUser = {
      accessToken,
      expiresAt: Date.now() + 3500 * 1000,
      email,
      name,
      picture
    };

    setCachedGoogleDriveUser(driveUser);
    return driveUser;
  } catch (err: any) {
    console.warn('[Firebase Google Popup] Sign-in notice:', err);
    const code = String(err?.code || '');
    const msg = String(err?.message || '').toLowerCase();
    if (code === 'auth/popup-blocked') {
      throw new Error('تم حظر النافذة المنبثقة من قِبل المتصفح. يرجى السماح بالنوافذ المنبثقة (Popups) وإعادة المحاولة.');
    }
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      throw new Error('تم إغلاق نافذة تسجيل الدخول قبل إتمام الربط.');
    }
    if (code === 'auth/unauthorized-domain' || msg.includes('unauthorized-domain')) {
      throw new Error(`ORIGIN_MISMATCH: ${window.location.origin}`);
    }
    throw err;
  } finally {
    isSigningIn = false;
  }
}

function resolveEffectiveClientId(clientId?: string): string {
  const storedSettings = ((): any => {
    try {
      const s = window.localStorage?.getItem('cafe_settings') || window.localStorage?.getItem('cafe_eldeeb_settings');
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  })();

  const isValidCustom = (id?: string | null) =>
    Boolean(id && id.includes('.apps.googleusercontent.com') && !id.trim().startsWith(LEGACY_STALE_CLIENT_PREFIX));

  const passedClientId = isValidCustom(clientId) ? clientId!.trim() : null;
  const settingsClientId = isValidCustom(storedSettings?.google_drive_client_id)
    ? storedSettings.google_drive_client_id.trim()
    : null;

  return passedClientId || settingsClientId || DEFAULT_GOOGLE_CLIENT_ID;
}

async function signInWithGisTokenClient(resolvedClientId: string, forcePrompt: boolean = false): Promise<GoogleDriveUser> {
  await loadGisScript();

  return await new Promise<GoogleDriveUser>((resolve, reject) => {
    let hasFinished = false;

    const timeoutId = setTimeout(() => {
      if (!hasFinished) {
        hasFinished = true;
        reject(new Error('انتهت مهلة انتظار تسجيل الدخول أو تم إغلاق النافذة المنبثقة.'));
      }
    }, 45000);

    const google = (window as any).google;
    if (!google?.accounts?.oauth2) {
      clearTimeout(timeoutId);
      reject(new Error('تعذر تحميل مكتبة مصادقة Google. تأكد من اتصال الإنترنت.'));
      return;
    }

    try {
      const clientConfig: any = {
        client_id: resolvedClientId,
        scope: DRIVE_SCOPES.join(' '),
        callback: async (response: any) => {
          if (hasFinished) return;
          if (response && response.access_token && !response.error) {
            hasFinished = true;
            clearTimeout(timeoutId);
            try {
              const token = response.access_token;
              const expiresIn = response.expires_in || 3600;
              const profile = await fetchGoogleProfile(token);

              const user: GoogleDriveUser = {
                accessToken: token,
                expiresAt: Date.now() + expiresIn * 1000,
                email: profile?.email || 'user@google.com',
                name: profile?.name || 'مستخدم Google',
                picture: profile?.picture
              };
              setCachedGoogleDriveUser(user);
              resolve(user);
            } catch {
              const fallbackUser: GoogleDriveUser = {
                accessToken: response.access_token,
                expiresAt: Date.now() + 3600 * 1000,
                email: 'user@google.com',
                name: 'مستخدم Google'
              };
              setCachedGoogleDriveUser(fallbackUser);
              resolve(fallbackUser);
            }
          } else {
            hasFinished = true;
            clearTimeout(timeoutId);
            const errDetails = response?.error || 'فشل الحصول على تصريح Google Drive';
            const errStr = String(errDetails).toLowerCase();
            if (errStr.includes('origin_mismatch') || errStr.includes('idpiframe_initialization_failed')) {
              reject(new Error(`ORIGIN_MISMATCH: ${window.location.origin}`));
            } else if (errStr.includes('access_denied') || errStr.includes('user_cancel')) {
              reject(new Error('تم إلغاء منح الإذن للوصول إلى Google Drive.'));
            } else {
              reject(new Error(`خطأ من Google: ${errDetails}`));
            }
          }
        },
        error_callback: (err: any) => {
          if (hasFinished) return;
          hasFinished = true;
          clearTimeout(timeoutId);
          console.warn('GIS token client error_callback:', err);
          const errType = String(err?.type || '');
          const errMsg = String(err?.message || err?.error || JSON.stringify(err)).toLowerCase();

          if (errType === 'popup_failed_to_open') {
            reject(new Error('تم حظر النافذة المنبثقة من قِبل المتصفح. يرجى السماح بالنوافذ المنبثقة (Popups) وإعادة المحاولة.'));
          } else if (errType === 'popup_closed') {
            reject(new Error('تم إغلاق نافذة تسجيل الدخول من قِبل المستخدم.'));
          } else if (errMsg.includes('origin_mismatch') || errMsg.includes('idpiframe_initialization_failed')) {
            reject(new Error(`ORIGIN_MISMATCH: ${window.location.origin}`));
          } else {
            reject(new Error(err?.message || 'تعذر إتمام المصادقة مع Google Drive.'));
          }
        }
      };

      const client = google.accounts.oauth2.initTokenClient(clientConfig);
      client.requestAccessToken({ prompt: forcePrompt ? 'select_account' : '' });
    } catch (e: any) {
      if (!hasFinished) {
        hasFinished = true;
        clearTimeout(timeoutId);
        const eMsg = String(e?.message || e).toLowerCase();
        if (eMsg.includes('origin_mismatch')) {
          reject(new Error(`ORIGIN_MISMATCH: ${window.location.origin}`));
        } else {
          reject(e);
        }
      }
    }
  });
}

/**
 * Trigger OAuth Sign-In flow:
 * - On Capacitor Android: Native GoogleSignIn
 * - On Web / Laptop: Firebase Auth GoogleAuthProvider popup first, with GIS fallback
 */
export async function requestGoogleDriveAuth(clientId?: string, forcePrompt: boolean = true): Promise<GoogleDriveUser | null> {
  const resolvedClientId = resolveEffectiveClientId(clientId);

  // ==========================================
  // 1. Android Native Flow (Capacitor Native Platform)
  // ==========================================
  if (Capacitor.isNativePlatform()) {
    const scopes = [...DRIVE_SCOPES];

    try {
      await GoogleSignIn.initialize({
        clientId: resolvedClientId,
        scopes
      });
    } catch (initErr: any) {
      console.warn('[Android Native GoogleDrive] GoogleSignIn.initialize notice:', initErr?.message || initErr);
    }

    try {
      isSigningIn = true;
      const result = await GoogleSignIn.signIn();

      if (result?.accessToken && !result.accessToken.startsWith('eyJ')) {
        let profile = null;
        try {
          profile = await fetchGoogleProfile(result.accessToken);
        } catch {
          // Ignore optional profile lookup failure
        }

        const nativeUser: GoogleDriveUser = {
          accessToken: result.accessToken,
          expiresAt: Date.now() + 3600 * 1000,
          email: profile?.email || result?.email || 'user@google.com',
          name: profile?.name || result?.displayName || result?.givenName || 'مستخدم Google',
          picture: profile?.picture || result?.imageUrl || undefined
        };
        setCachedGoogleDriveUser(nativeUser);
        return nativeUser;
      }

      throw new Error('لم يتم استلام تصريح Google Drive (Access Token). يرجى منح صلاحية الوصول لحفظ الملفات عند تسجيل الدخول.');
    } catch (nativeErr: any) {
      console.warn('[Android Native GoogleDrive] Native sign-in notice:', nativeErr);
      const rawMsg = (nativeErr?.message || String(nativeErr || '')).toLowerCase();
      if (rawMsg.includes('sign_in_canceled') || rawMsg.includes('user_canceled') || rawMsg.includes('12501')) {
        throw new Error('تم إلغاء اختيار حساب Google.');
      }
      throw new Error(nativeErr?.message || 'فشل تسجيل الدخول بحساب Google على الجهاز.');
    } finally {
      isSigningIn = false;
    }
  }

  // ==========================================
  // 2. Web & Laptop Primary Flow: Firebase Auth Google Popup
  // ==========================================
  try {
    const firebaseUser = await signInWithFirebaseGooglePopup();
    if (firebaseUser && firebaseUser.accessToken) {
      return firebaseUser;
    }
  } catch (popupErr: any) {
    const errMsg = String(popupErr?.message || '');
    // If user explicitly closed/cancelled or browser blocked popup, surface directly without opening a second broken popup
    if (
      errMsg.includes('تم إغلاق نافذة') ||
      errMsg.includes('تم حظر النافذة')
    ) {
      throw popupErr;
    }
    console.warn('[GoogleDrive] Firebase popup fallback to GIS token client:', errMsg);
  }

  // ==========================================
  // 3. GIS Token Client Fallback (for custom origins when configured)
  // ==========================================
  isSigningIn = true;
  try {
    return await signInWithGisTokenClient(resolvedClientId, forcePrompt);
  } finally {
    isSigningIn = false;
  }
}

/**
 * Format bytes into human readable size (KB/MB)
 */
export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Format ISO date string into Arabic friendly format
 */
export function formatArabicDateTime(isoString: string): string {
  try {
    const date = new Date(isoString);
    if (isNaN(date.getTime())) return isoString;
    
    return date.toLocaleDateString('ar-EG', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch (e) {
    return isoString;
  }
}

/**
 * List backup files in Google Drive
 */
export async function listGoogleDriveBackups(accessToken: string): Promise<GoogleDriveBackupFile[]> {
  if (!accessToken || !accessToken.trim()) {
    throw new Error('UNAUTHORIZED');
  }

  try {
    const q = encodeURIComponent("mimeType = 'application/json' and trashed = false");
    const fields = encodeURIComponent('files(id, name, createdTime, modifiedTime, size, description, appProperties)');
    const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&orderBy=createdTime%20desc`;

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });

    if (!res.ok) {
      if (res.status === 401) {
        throw new Error('UNAUTHORIZED');
      }
      throw new Error(`Google Drive API error: ${res.status}`);
    }

    const data = await res.json();
    const files = data.files || [];

    return files.map((f: any) => {
      const sizeNum = parseInt(f.size || '0', 10);
      const isAuto = f.name?.includes('auto') || f.appProperties?.type === 'auto';
      return {
        id: f.id,
        name: f.name,
        createdTime: f.createdTime,
        modifiedTime: f.modifiedTime,
        size: sizeNum,
        formattedSize: formatBytes(sizeNum),
        formattedDate: formatArabicDateTime(f.createdTime),
        description: f.description || 'نسخة احتياطية لكافيه الديب POS',
        appProperties: f.appProperties || {},
        isAuto
      };
    });
  } catch (e: any) {
    if (e?.message !== 'UNAUTHORIZED') {
      console.warn('Failed to list backups from Google Drive:', e?.message || e);
    }
    throw e;
  }
}

/**
 * Upload a backup file to Google Drive (Multipart)
 */
export async function uploadBackupToGoogleDrive(
  accessToken: string,
  fileName: string,
  jsonContent: string,
  cafeName: string = 'كافيه الديب',
  isAuto: boolean = false
): Promise<GoogleDriveBackupFile> {
  const metadata = {
    name: fileName,
    mimeType: 'application/json',
    description: `نسخة احتياطية شاملة لكافيه (${cafeName}) - ${isAuto ? 'تلقائية' : 'يدوية'}`,
    appProperties: {
      app: 'eldeeb_pos_enterprise',
      cafe: cafeName,
      type: isAuto ? 'auto' : 'manual'
    }
  };

  const boundary = '-------314159265358979323846';
  const delimiter = "\r\n--" + boundary + "\r\n";
  const close_delim = "\r\n--" + boundary + "--";

  const multipartRequestBody =
    delimiter +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) +
    delimiter +
    'Content-Type: application/json\r\n\r\n' +
    jsonContent +
    close_delim;

  const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`
    },
    body: multipartRequestBody
  });

  if (!res.ok) {
    if (res.status === 401) {
      throw new Error('UNAUTHORIZED');
    }
    throw new Error(`Upload failed with status ${res.status}`);
  }

  const uploaded = await res.json();
  const sizeNum = jsonContent.length;

  return {
    id: uploaded.id,
    name: uploaded.name || fileName,
    createdTime: new Date().toISOString(),
    size: sizeNum,
    formattedSize: formatBytes(sizeNum),
    formattedDate: formatArabicDateTime(new Date().toISOString()),
    description: metadata.description,
    isAuto
  };
}

/**
 * Download a backup file content from Google Drive
 */
export async function downloadBackupFromGoogleDrive(accessToken: string, fileId: string): Promise<string> {
  const url = `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  if (!res.ok) {
    if (res.status === 401) {
      throw new Error('UNAUTHORIZED');
    }
    throw new Error(`Download failed with status ${res.status}`);
  }

  return await res.text();
}

/**
 * Delete a backup file from Google Drive
 */
export async function deleteBackupFromGoogleDrive(accessToken: string, fileId: string): Promise<boolean> {
  const url = `https://www.googleapis.com/drive/v3/files/${fileId}`;
  const res = await fetch(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  if (res.ok || res.status === 204) {
    return true;
  }
  if (res.status === 401) {
    throw new Error('UNAUTHORIZED');
  }
  return false;
}
