/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import { EldeebLogoHeader } from './EldeebLogo';
import {
  Cloud,
  CloudLightning,
  RefreshCw,
  Database,
  ShieldCheck,
  CheckCircle,
  AlertTriangle,
  Download,
  Trash2,
  FileUp,
  Calendar,
  HardDrive,
  Info,
  X,
  FileText,
  Lock,
  Mail,
  LogIn,
  LogOut,
  UserCheck
} from 'lucide-react';
import { dbService, safeStorage } from '../dbService';
const localStorage = safeStorage;
import { AppSettings } from '../types';
import {
  ACTIVE_FIREBASE_PROJECT_ID,
  DEFAULT_GOOGLE_CLIENT_ID,
  GoogleDriveUser,
  GoogleDriveBackupFile,
  initGoogleDriveAuth,
  clearCachedGoogleDriveUser,
  consumeGoogleDriveRedirectResult,
  signInWithFirebaseGoogleRedirect,
  listGoogleDriveBackups,
  uploadBackupToGoogleDrive,
  downloadBackupFromGoogleDrive,
  deleteBackupFromGoogleDrive
} from '../lib/googleDriveService';
import {
  getSavedGoogleDriveUser,
  saveGoogleDriveUser,
  authenticateGoogleDrive
} from '../lib/cloudBackupUnifiedService';

function GoogleSignInButton({
  onClick,
  disabled,
  loading,
  label = 'Sign in with Google',
  subLabel = 'ربط Google Drive'
}: {
  onClick: () => void;
  disabled?: boolean;
  loading?: boolean;
  label?: string;
  subLabel?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex items-center justify-center gap-2.5 px-4 py-2.5 bg-white hover:bg-gray-100 active:bg-gray-200 text-[#1f1f1f] border border-[#747775]/40 rounded-full shadow-md transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed font-sans"
    >
      <span className="w-5 h-5 shrink-0 flex items-center justify-center">
        <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" style={{ display: 'block' }}>
          <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
          <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
          <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
          <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
          <path fill="none" d="M0 0h48v48H0z" />
        </svg>
      </span>
      <span className="text-xs font-bold tracking-tight whitespace-nowrap">
        {loading ? 'جاري الربط...' : `${label} (${subLabel})`}
      </span>
    </button>
  );
}

interface GoogleDriveBackupViewProps {
  onShowSuccessAlert: (msg: string) => void;
  onShowWarningAlert: (msg: string) => void;
  onSettingsChanged?: () => void;
}

type ConfirmActionState =
  | { type: 'UPLOAD_BACKUP'; fileName: string }
  | { type: 'DELETE_BACKUP'; backup: GoogleDriveBackupFile }
  | { type: 'DISCONNECT_DRIVE' }
  | { type: 'LOCAL_RESTORE'; fileName: string; content: string }
  | null;

export default function GoogleDriveBackupView({
  onShowSuccessAlert,
  onShowWarningAlert,
  onSettingsChanged
}: GoogleDriveBackupViewProps) {
  const [settings, setSettings] = useState<AppSettings>(() => dbService.getSettings());
  const [googleUser, setGoogleUser] = useState<GoogleDriveUser | null>(() => getSavedGoogleDriveUser());
  const [isConnected, setIsConnected] = useState<boolean>(() => !!getSavedGoogleDriveUser());
  const [needsAuth, setNeedsAuth] = useState<boolean>(() => !getSavedGoogleDriveUser());

  // Backups List
  const [backups, setBackups] = useState<GoogleDriveBackupFile[]>([]);
  const [isLoadingBackups, setIsLoadingBackups] = useState<boolean>(false);
  const [isCreatingBackup, setIsCreatingBackup] = useState<boolean>(false);
  const [isRestoring, setIsRestoring] = useState<boolean>(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [isTestingConnection, setIsTestingConnection] = useState<boolean>(false);
  const [diagnosticStatus, setDiagnosticStatus] = useState<string | null>(null);

  // Origin mismatch & popup-blocked diagnostics
  const [originMismatchError, setOriginMismatchError] = useState<string | null>(null);
  const [popupBlockedHelp, setPopupBlockedHelp] = useState<boolean>(false);
  const [copiedOrigin, setCopiedOrigin] = useState<boolean>(false);
  const [showCustomClientConfig, setShowCustomClientConfig] = useState<boolean>(false);
  const [customClientIdInput, setCustomClientIdInput] = useState<string>(() => {
    const raw = settings.google_drive_client_id;
    return raw && raw.includes('.apps.googleusercontent.com') ? raw : DEFAULT_GOOGLE_CLIENT_ID;
  });

  // Restore & Explicit Confirmation Modals
  const [selectedBackupToRestore, setSelectedBackupToRestore] = useState<GoogleDriveBackupFile | null>(null);
  const [showRestoreModal, setShowRestoreModal] = useState<boolean>(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmActionState>(null);

  // Login Loading State
  const [isConnectingDrive, setIsConnectingDrive] = useState<boolean>(false);

  // Local File Upload Ref
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isInIframe = typeof window !== 'undefined' && window.self !== window.top;
  const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const isVercelDeployment = currentHost.includes('vercel.app');

  // Load cloud backups & subscribe to auth state changes
  useEffect(() => {
    const s = dbService.getSettings();
    setSettings(s);
    const cleanClientId =
      s.google_drive_client_id && s.google_drive_client_id.includes('.apps.googleusercontent.com')
        ? s.google_drive_client_id
        : DEFAULT_GOOGLE_CLIENT_ID;
    setCustomClientIdInput(cleanClientId);

    // Load cached list first
    loadCachedBackupList();

    const savedUser = getSavedGoogleDriveUser();
    if (savedUser && savedUser.accessToken) {
      setGoogleUser(savedUser);
      setIsConnected(true);
      setNeedsAuth(false);
      fetchBackupsFromDrive(savedUser);
    } else {
      setNeedsAuth(true);
      // Complete any pending redirect sign-in from standalone laptop tab
      consumeGoogleDriveRedirectResult()
        .then((redirectedUser) => {
          if (redirectedUser && redirectedUser.accessToken) {
            saveGoogleDriveUser(redirectedUser);
            setGoogleUser(redirectedUser);
            setIsConnected(true);
            setNeedsAuth(false);
            setDiagnosticStatus(`✅ تم ربط حساب Google Drive بنجاح (${redirectedUser.email})`);
            onShowSuccessAlert(`🎉 تم ربط حساب Google Drive بنجاح (${redirectedUser.email})!`);
            fetchBackupsFromDrive(redirectedUser);
          }
        })
        .catch((err: any) => {
          const msg = err?.message || 'تعذر إتمام الربط بعد إعادة التوجيه.';
          if (msg.includes('ORIGIN_MISMATCH') || msg.includes('origin_mismatch') || msg.includes('unauthorized-domain')) {
            setOriginMismatchError(typeof window !== 'undefined' ? window.location.hostname : '');
          }
          setDiagnosticStatus(`❌ خطأ: ${msg}`);
          onShowWarningAlert(msg);
        });
    }

    const unsubscribe = initGoogleDriveAuth(
      (activeDriveUser) => {
        setGoogleUser(activeDriveUser);
        setIsConnected(true);
        setNeedsAuth(false);
      },
      () => {
        setGoogleUser(null);
        setIsConnected(false);
        setNeedsAuth(true);
      }
    );

    return () => unsubscribe();
  }, []);

  const loadCachedBackupList = () => {
    const cached = localStorage.getItem('cafe_google_drive_backups_cache') || localStorage.getItem('cafe_cloud_backups_cache');
    if (cached) {
      try {
        setBackups(JSON.parse(cached));
      } catch (e) {}
    }
  };

  const fetchBackupsFromDrive = async (activeUser?: GoogleDriveUser | null) => {
    const userToUse = activeUser || googleUser || getSavedGoogleDriveUser();
    if (!userToUse || !userToUse.accessToken) {
      loadCachedBackupList();
      return;
    }

    setIsLoadingBackups(true);
    try {
      const list = await listGoogleDriveBackups(userToUse.accessToken);
      setBackups(list);
      localStorage.setItem('cafe_google_drive_backups_cache', JSON.stringify(list));
      setIsConnected(true);
    } catch (err: any) {
      console.warn('[GoogleDriveBackupView] List notice:', err?.message || err);
      if (err?.message === 'UNAUTHORIZED') {
        saveGoogleDriveUser(null);
        setGoogleUser(null);
        setIsConnected(false);
        onShowWarningAlert('انتهت صلاحية جلسة Google Drive، يرجى إعادة تسجيل الدخول.');
      }
      loadCachedBackupList();
    } finally {
      setIsLoadingBackups(false);
    }
  };

  const handleConnectGoogleDrive = async () => {
    setIsConnectingDrive(true);
    setOriginMismatchError(null);
    setPopupBlockedHelp(false);
    setDiagnosticStatus('جاري فتح نافذة تسجيل الدخول بحساب Google لربط Google Drive...');
    try {
      const user = await authenticateGoogleDrive(true);
      setGoogleUser(user);
      setIsConnected(true);
      setNeedsAuth(false);
      setOriginMismatchError(null);
      setPopupBlockedHelp(false);
      onShowSuccessAlert(`🎉 تم ربط حساب Google Drive بنجاح (${user.email})!`);
      setDiagnosticStatus(`✅ متصل بحساب: ${user.email}`);
      await fetchBackupsFromDrive(user);
    } catch (err: any) {
      console.error('[GoogleDriveBackupView] Connect error:', err);
      const msg = err?.message || 'فشل الاتصال بـ Google Drive.';
      if (
        msg.includes('ORIGIN_MISMATCH') ||
        msg.includes('origin_mismatch') ||
        msg.includes('unauthorized-domain')
      ) {
        setOriginMismatchError(currentHost || currentOrigin);
      }
      if (msg.includes('حظر النافذة المنبثقة') || msg.includes('popup-blocked') || msg.includes('popup_failed_to_open')) {
        setPopupBlockedHelp(true);
      }
      setDiagnosticStatus(`❌ خطأ: ${msg}`);
      onShowWarningAlert(msg.includes('ORIGIN_MISMATCH') ? `تنبيه: النطاق الحالي (${currentHost}) غير مفعّل في مشروع Firebase (${ACTIVE_FIREBASE_PROJECT_ID}).` : msg);
    } finally {
      setIsConnectingDrive(false);
    }
  };

  const handleSaveCustomClientId = () => {
    const trimmed = customClientIdInput.trim();
    const effectiveValue = trimmed || DEFAULT_GOOGLE_CLIENT_ID;
    const updatedSettings: AppSettings = {
      ...settings,
      google_drive_client_id: trimmed || undefined,
      updated_at: new Date().toISOString()
    };
    dbService.saveSettings(updatedSettings);
    setSettings(updatedSettings);
    setCustomClientIdInput(effectiveValue);
    if (onSettingsChanged) onSettingsChanged();
    onShowSuccessAlert(
      trimmed && trimmed !== DEFAULT_GOOGLE_CLIENT_ID
        ? 'تم حفظ معرّف العميل Google Client ID بنجاح! سيتم استخدامه في محاولات الربط التالية.'
        : 'تم اعتماد معرّف العميل الافتراضي المثبّت بنجاح.'
    );
  };

  const handleConnectWithRedirect = async () => {
    setIsConnectingDrive(true);
    setOriginMismatchError(null);
    setPopupBlockedHelp(false);
    setDiagnosticStatus('جاري التحويل إلى صفحة تسجيل الدخول الآمنة في Google...');
    try {
      await signInWithFirebaseGoogleRedirect();
    } catch (err: any) {
      console.error('[GoogleDriveBackupView] Firebase redirect connect error:', err);
      const msg = err?.message || 'فشل الاتصال بـ Google Drive عبر إعادة التوجيه.';
      if (
        msg.includes('ORIGIN_MISMATCH') ||
        msg.includes('origin_mismatch') ||
        msg.includes('unauthorized-domain')
      ) {
        setOriginMismatchError(currentHost || currentOrigin);
      }
      setDiagnosticStatus(`❌ خطأ: ${msg}`);
      onShowWarningAlert(msg);
      setIsConnectingDrive(false);
    }
  };

  const handleClearCacheAndReload = async () => {
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch {
      // Ignore cache clear failures
    }
    window.location.reload();
  };

  const handleDisconnectGoogleDrive = () => {
    setConfirmAction({ type: 'DISCONNECT_DRIVE' });
  };

  const executeDisconnectGoogleDrive = () => {
    clearCachedGoogleDriveUser();
    saveGoogleDriveUser(null);
    setGoogleUser(null);
    setIsConnected(false);
    setNeedsAuth(true);
    setBackups([]);
    setDiagnosticStatus(null);
    localStorage.removeItem('cafe_google_drive_backups_cache');
    setConfirmAction(null);
    onShowSuccessAlert('تم فصل حساب Google Drive بنجاح.');
  };

  const handleToggleAutoBackup = (enabled: boolean) => {
    const updatedSettings: AppSettings = {
      ...settings,
      google_drive_auto_backup_enabled: enabled,
      updated_at: new Date().toISOString()
    };
    dbService.saveSettings(updatedSettings);
    setSettings(updatedSettings);
    if (onSettingsChanged) onSettingsChanged();
    if (enabled) {
      onShowSuccessAlert('تم تفعيل النسخ الاحتياطي التلقائي اليومي بنجاح! ⏰');
    } else {
      onShowWarningAlert('تم إيقاف النسخ التلقائي اليومي.');
    }
  };

  const buildBackupFileName = () => {
    const now = new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}`;
    return `كافيه_الديب_نسخة_احتياطية_${dateStr}.json`;
  };

  const handleCreateBackupNow = async () => {
    const activeUser = googleUser || getSavedGoogleDriveUser();
    if (!activeUser || !activeUser.accessToken) {
      onShowWarningAlert('يرجى ربط حساب Google Drive أولاً لرفع النسخة الاحتياطية.');
      handleConnectGoogleDrive();
      return;
    }

    setConfirmAction({ type: 'UPLOAD_BACKUP', fileName: buildBackupFileName() });
  };

  const executeCreateBackupNow = async (fileName: string) => {
    setConfirmAction(null);
    const activeUser = googleUser || getSavedGoogleDriveUser();
    if (!activeUser || !activeUser.accessToken) {
      setNeedsAuth(true);
      onShowWarningAlert('انتهت صلاحية الجلسة، يرجى ربط حساب Google Drive أولاً.');
      return;
    }

    setIsCreatingBackup(true);
    onShowSuccessAlert('جاري استخراج ونسخ بيانات الكافيه بالكامل وبدء الرفع إلى Google Drive... ☁️');

    try {
      const backupJson = dbService.exportBackupData();
      const newFile = await uploadBackupToGoogleDrive(
        activeUser.accessToken,
        fileName,
        backupJson,
        settings.cafe_name || 'كافيه الديب',
        false
      );

      dbService.logBackup('MANUAL', 'SUCCESS', fileName);

      // Update last backup date in settings
      const updatedSettings: AppSettings = {
        ...settings,
        google_drive_last_backup_date: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      dbService.saveSettings(updatedSettings);
      setSettings(updatedSettings);

      const updatedList = [newFile, ...backups.filter(b => b.id !== newFile.id)];
      setBackups(updatedList);
      localStorage.setItem('cafe_google_drive_backups_cache', JSON.stringify(updatedList));

      onShowSuccessAlert('🎉 تم إنشاء النسخة الاحتياطية ورفعها إلى Google Drive بنجاح!');
    } catch (err: any) {
      console.error('[GoogleDriveBackupView] Backup creation error:', err?.message || err);
      if (err?.message === 'UNAUTHORIZED') {
        saveGoogleDriveUser(null);
        setGoogleUser(null);
        setIsConnected(false);
        setNeedsAuth(true);
        onShowWarningAlert('انتهت صلاحية الجلسة، يرجى إعادة ربط حساب Google Drive.');
      } else {
        onShowWarningAlert(err?.message || 'حدث خطأ أثناء رفع النسخة الاحتياطية إلى Google Drive.');
      }
    } finally {
      setIsCreatingBackup(false);
    }
  };

  const handleTestConnection = async () => {
    setIsTestingConnection(true);
    setDiagnosticStatus('جاري فحص اتصال الإنترنت واستجابة Google Drive API...');
    try {
      const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
      if (!isOnline) {
        const msg = '❌ الجهاز غير متصل بالإنترنت حالياً.';
        setDiagnosticStatus(msg);
        onShowWarningAlert(msg);
        return;
      }

      const activeUser = googleUser || getSavedGoogleDriveUser();
      if (!activeUser || !activeUser.accessToken) {
        const msg = '❌ لم يتم ربط حساب Google Drive بعد. اضغط على "ربط حساب Google Drive".';
        setDiagnosticStatus(msg);
        onShowWarningAlert(msg);
        return;
      }

      const t0 = performance.now();
      const list = await listGoogleDriveBackups(activeUser.accessToken);
      const latency = Math.round(performance.now() - t0);

      setBackups(list);
      localStorage.setItem('cafe_google_drive_backups_cache', JSON.stringify(list));
      setIsConnected(true);

      const successMsg = `✅ الاتصال بـ Google Drive سليم تماماً (${latency}ms) - الحساب: ${activeUser.email} (عدد النسخ: ${list.length})`;
      setDiagnosticStatus(successMsg);
      onShowSuccessAlert(`الاتصال السحابي يعمل بكفاءة (${latency}ms)! 🚀`);
    } catch (e: any) {
      console.error('[GoogleDriveBackupView] Test connection error:', e);
      let errMsg = `❌ خطأ في الاتصال: ${e?.message || e}`;
      if (e?.message === 'UNAUTHORIZED') {
        errMsg = '❌ انتهت صلاحية إذن Google Drive، يرجى إعادة تسجيل الدخول.';
        saveGoogleDriveUser(null);
        setGoogleUser(null);
        setIsConnected(false);
      } else if (!navigator.onLine) {
        errMsg = '❌ تعذر الوصول إلى الخوادم السحابية: يرجى التحقق من اتصال الإنترنت.';
      }
      setDiagnosticStatus(errMsg);
      onShowWarningAlert(errMsg);
    } finally {
      setIsTestingConnection(false);
    }
  };

  const handlePromptRestore = (backup: GoogleDriveBackupFile) => {
    setSelectedBackupToRestore(backup);
    setShowRestoreModal(true);
  };

  const handleExecuteRestore = async (createSafetyBackupFirst: boolean) => {
    if (!selectedBackupToRestore) return;
    const activeUser = googleUser || getSavedGoogleDriveUser();
    if (!activeUser || !activeUser.accessToken) {
      onShowWarningAlert('يرجى تسجيل الدخول إلى Google Drive.');
      return;
    }

    setIsRestoring(true);
    setShowRestoreModal(false);

    try {
      // 1. Safety Backup
      if (createSafetyBackupFirst) {
        onShowSuccessAlert('جاري إنشاء نسخة احتياطية للحماية قبل الاستعادة... 🛡️');
        try {
          const currentBackupJson = dbService.exportBackupData();
          const now = new Date();
          const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}`;
          const safetyFileName = `نسخة_حماية_قبل_الاستعادة_${dateStr}.json`;

          await uploadBackupToGoogleDrive(
            activeUser.accessToken,
            safetyFileName,
            currentBackupJson,
            settings.cafe_name || 'كافيه الديب',
            false
          );
        } catch (safetyErr) {
          console.warn('[GoogleDriveBackupView] Safety backup error:', safetyErr);
        }
      }

      // 2. Download and restore target backup
      onShowSuccessAlert('جاري تنزيل النسخة الاحتياطية واستعادة كافة بيانات السيستم...');
      const backupContent = await downloadBackupFromGoogleDrive(
        activeUser.accessToken,
        selectedBackupToRestore.id
      );

      if (!backupContent) {
        throw new Error('فشل تنزيل ملف النسخة الاحتياطية أو الملف فارغ.');
      }

      const success = dbService.restoreBackupData(backupContent);

      if (success) {
        onShowSuccessAlert('تمت استعادة البيانات محلياً وجاري رفعها للسحابة لتظهر على باقي الأجهزة...');
        await dbService.flushCloudSyncNow(12000);
        onShowSuccessAlert('🎉 تم استعادة جميع بيانات النظام ومزامنتها سحابياً بنجاح!');
        setTimeout(() => {
          window.location.reload();
        }, 800);
      } else {
        onShowWarningAlert('❌ فشل استعادة البيانات: ملف النسخة غير صالح أو تالف.');
      }
    } catch (err: any) {
      console.error('[GoogleDriveBackupView] Restore error:', err?.message || err);
      onShowWarningAlert(err?.message || 'حدث خطأ أثناء تنزيل واستعادة النسخة الاحتياطية من Google Drive.');
    } finally {
      setIsRestoring(false);
    }
  };

  const handleDeleteBackup = (backup: GoogleDriveBackupFile) => {
    const activeUser = googleUser || getSavedGoogleDriveUser();
    if (!activeUser || !activeUser.accessToken) {
      onShowWarningAlert('يرجى تسجيل الدخول إلى Google Drive.');
      return;
    }

    setConfirmAction({ type: 'DELETE_BACKUP', backup });
  };

  const executeDeleteBackup = async (backup: GoogleDriveBackupFile) => {
    setConfirmAction(null);
    const activeUser = googleUser || getSavedGoogleDriveUser();
    if (!activeUser || !activeUser.accessToken) {
      setNeedsAuth(true);
      onShowWarningAlert('يرجى تسجيل الدخول إلى Google Drive.');
      return;
    }

    setDeletingId(backup.id);
    try {
      await deleteBackupFromGoogleDrive(activeUser.accessToken, backup.id);

      const updatedList = backups.filter(b => b.id !== backup.id);
      setBackups(updatedList);
      localStorage.setItem('cafe_google_drive_backups_cache', JSON.stringify(updatedList));

      onShowSuccessAlert('تم حذف النسخة الاحتياطية من Google Drive بنجاح.');
    } catch (err: any) {
      console.error('[GoogleDriveBackupView] Delete backup error:', err?.message || err);
      onShowWarningAlert(err?.message || 'فشل حذف النسخة من Google Drive.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleDownloadToPhone = async (backup: GoogleDriveBackupFile) => {
    const activeUser = googleUser || getSavedGoogleDriveUser();
    if (!activeUser || !activeUser.accessToken) {
      onShowWarningAlert('يرجى تسجيل الدخول إلى Google Drive.');
      return;
    }

    try {
      onShowSuccessAlert('جاري تحضير ملف النسخة للتنزيل على جهازك...');
      const content = await downloadBackupFromGoogleDrive(
        activeUser.accessToken,
        backup.id
      );

      const blob = new Blob([content], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = backup.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      onShowSuccessAlert(`تم تنزيل ملف (${backup.name}) على جهازك بنجاح! 📥`);
    } catch (err: any) {
      console.error('[GoogleDriveBackupView] Download to phone error:', err);
      onShowWarningAlert(err?.message || 'فشل تنزيل الملف على الجهاز.');
    }
  };

  const handleLocalFileRestore = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      if (!content) {
        onShowWarningAlert('الملف المختار فارغ أو تالف.');
        return;
      }

      setConfirmAction({ type: 'LOCAL_RESTORE', fileName: file.name, content });
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const executeLocalFileRestore = async (content: string) => {
    setConfirmAction(null);
    const success = dbService.restoreBackupData(content);
    if (success) {
      onShowSuccessAlert('تمت استعادة قاعدة البيانات وجاري رفعها للسحابة لتظهر على جميع الأجهزة...');
      await dbService.flushCloudSyncNow(12000);
      onShowSuccessAlert('🎉 تم استعادة قاعدة البيانات بالكامل ومزامنتها سحابياً بنجاح!');
      setTimeout(() => {
        window.location.reload();
      }, 800);
    } else {
      onShowWarningAlert('❌ فشل استعادة ملف البيانات المحلي: بنيته غير صالحة.');
    }
  };

  return (
    <div className="space-y-6 w-full animate-fade-in" dir="rtl">
      
      {/* 1. Header & Account Status */}
      <div className="bg-luxury-card border border-luxury-border rounded-3xl p-6 shadow-xl relative overflow-hidden">
        <div className="absolute top-0 left-0 w-64 h-64 bg-gold-600/5 rounded-full blur-3xl pointer-events-none" />

        <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-6 relative z-10">
          <div>
            <div className="flex items-center gap-3 mb-2">
              <div className="shrink-0 p-1">
                <EldeebLogoHeader className="h-10" />
              </div>
              <div>
                <h2 className="text-lg font-black text-white flex items-center gap-2">
                  النسخ الاحتياطي والاستعادة السحابية (Google Drive)
                </h2>
                <p className="text-gray-400 text-xs">
                  تأمين شامل لكافة بيانات الكافيه (المنتجات، الفواتير، العملاء، والمخزون) على حساب Google Drive الخاص بك مجاناً وآمناً 100%.
                </p>
              </div>
            </div>
          </div>

          {/* Account Status Badge & Actions */}
          <div className="flex flex-wrap items-center gap-3 bg-luxury-bg border border-gray-800 p-3 rounded-2xl w-full lg:w-auto justify-between">
            <div className="flex items-center gap-3">
              <div className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-sm border ${
                isConnected && !needsAuth && googleUser
                  ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-400'
                  : 'bg-amber-500/20 border-amber-500/40 text-amber-400'
              }`}>
                <Cloud className="w-5 h-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <p className="text-xs font-bold text-white">Google Drive</p>
                  {isConnected && !needsAuth && googleUser ? (
                    <span className="text-[10px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 px-2 py-0.5 rounded-full font-extrabold flex items-center gap-1">
                      <CheckCircle className="w-3 h-3 text-emerald-400" />
                      {googleUser.email}
                    </span>
                  ) : (
                    <span className="text-[10px] bg-amber-500/10 text-amber-400 border border-amber-500/30 px-2 py-0.5 rounded-full font-bold flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3 text-amber-400" />
                      غير متصل
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {isConnected && !needsAuth && googleUser ? (
                <>
                  <button
                    type="button"
                    onClick={handleTestConnection}
                    disabled={isTestingConnection}
                    className="px-3 py-2 bg-luxury-bg border border-gold-500/40 hover:border-gold-500 text-gold-400 hover:text-gold-300 text-xs font-bold rounded-xl transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <CloudLightning className={`w-3.5 h-3.5 ${isTestingConnection ? 'animate-spin' : ''}`} />
                    {isTestingConnection ? 'جاري الفحص...' : 'فحص الاتصال'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDisconnectGoogleDrive}
                    className="p-2 bg-luxury-bg border border-gray-800 hover:border-red-500/40 text-gray-400 hover:text-red-400 rounded-xl transition-all cursor-pointer"
                    title="تسجيل الخروج"
                  >
                    <LogOut className="w-4 h-4" />
                  </button>
                </>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <GoogleSignInButton
                    onClick={handleConnectGoogleDrive}
                    disabled={isConnectingDrive}
                    loading={isConnectingDrive}
                  />
                  {!isInIframe && (
                    <button
                      type="button"
                      onClick={handleConnectWithRedirect}
                      disabled={isConnectingDrive}
                      className="px-3 py-2 bg-luxury-card border border-gold-500/40 hover:border-gold-500 text-gold-400 text-[11px] font-bold rounded-full transition-all cursor-pointer disabled:opacity-50"
                      title="بديل لا يحتاج للنوافذ المنبثقة"
                    >
                      ربط بدون نافذة منبثقة
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Proactive Environment / Standalone Tab Hint for Laptop */}
        {(!isConnected || needsAuth || !googleUser) && (isInIframe || isVercelDeployment) && (
          <div className="mt-4 p-3.5 bg-luxury-bg/80 border border-gold-500/30 rounded-2xl flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-gray-300 leading-relaxed">
              <Info className="w-4 h-4 text-gold-400 shrink-0" />
              <span>
                {isVercelDeployment
                  ? 'أنت تفتح التطبيق عبر رابط Vercel. تأكد من رفع آخر تحديث للكود إلى Vercel أو استخدم رابط المعاينة المباشر المربوط بمشروع النظام.'
                  : 'أنت تستخدم التطبيق داخل إطار المعاينة؛ على اللاب توب يُفضّل فتح التطبيق في تبويب متصفح مستقل حتى لا يمنع المتصفح نافذة تسجيل الدخول بحساب Google.'}
              </span>
            </div>
            {isInIframe && (
              <a
                href={window.location.href}
                target="_blank"
                rel="noopener noreferrer"
                className="px-3 py-1.5 bg-gold-600 hover:bg-gold-500 text-black font-extrabold text-[11px] rounded-xl transition-all shrink-0"
              >
                فتح في تبويب مستقل ↗
              </a>
            )}
          </div>
        )}

        {diagnosticStatus && (
          <div className="mt-3 p-3 bg-luxury-bg/80 border border-gray-800 rounded-2xl flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
            <span className="text-gray-300 break-words flex-1">{diagnosticStatus}</span>
            <div className="flex items-center gap-2 shrink-0">
              {isInIframe && (
                <a
                  href={window.location.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-2.5 py-1 bg-gold-600/20 hover:bg-gold-600/30 text-gold-400 border border-gold-500/40 rounded-lg text-[10px] font-sans font-bold transition-all"
                >
                  فتح في تبويب مستقل بالمتصفح ↗
                </a>
              )}
              <button
                type="button"
                onClick={handleClearCacheAndReload}
                className="px-2.5 py-1 bg-gray-800 hover:bg-gray-700 text-gray-200 rounded-lg text-[10px] font-sans font-bold transition-all cursor-pointer"
              >
                تحديث الكاش ↻
              </button>
              <button
                type="button"
                onClick={() => setDiagnosticStatus(null)}
                className="text-gray-500 hover:text-white text-[10px] px-2 py-0.5 font-sans cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          </div>
        )}

        {popupBlockedHelp && (
          <div className="mt-4 p-5 bg-gradient-to-r from-amber-950/40 via-yellow-950/20 to-amber-950/40 border border-amber-500/40 rounded-3xl shadow-xl animate-fade-in text-right" dir="rtl">
            <div className="flex items-start justify-between gap-3 mb-3">
              <div className="flex items-center gap-2.5 text-amber-400 font-extrabold text-sm">
                <AlertTriangle className="w-5 h-5 shrink-0 text-amber-400" />
                <span>طريقة السماح بالنوافذ المنبثقة (Pop-ups) أو الربط بدونها</span>
              </div>
              <button
                type="button"
                onClick={() => setPopupBlockedHelp(false)}
                className="text-gray-400 hover:text-white text-xs p-1 rounded-lg hover:bg-white/10"
                title="إغلاق التنبيه"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <ol className="list-decimal list-inside space-y-2 text-xs text-gray-200 leading-relaxed">
              <li>
                انظر في شريط العنوان أعلى المتصفح (جهة اليمين أو اليسار) ستجد أيقونة نافذة صغيرة عليها علامة <strong>× حمراء</strong> (تم حظر نافذة منبثقة).
              </li>
              <li>
                اضغط على الأيقونة واختر <strong>السماح دائماً بالنوافذ المنبثقة وعمليات إعادة التوجيه لهذا الموقع</strong> (Always allow pop-ups and redirects)، ثم اضغط <strong>تم (Done)</strong>.
              </li>
              <li>
                أو اضغط على أيقونة القفل/الإعدادات بجانب رابط الموقع ⬅️ <strong>إعدادات الموقع (Site settings)</strong> ⬅️ غيّر خيار <strong>النوافذ المنبثقة (Pop-ups and redirects)</strong> إلى <strong>سماح (Allow)</strong>.
              </li>
              <li>
                أو يمكنك تخطي النوافذ المنبثقة تماماً بالضغط على زر <strong>ربط بدون نافذة منبثقة</strong> بعد فتح التطبيق في تبويب مستقل.
              </li>
            </ol>
            {!isInIframe && (
              <div className="mt-3 pt-3 border-t border-amber-500/20 flex justify-end">
                <button
                  type="button"
                  onClick={handleConnectWithRedirect}
                  disabled={isConnectingDrive}
                  className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-black font-extrabold text-xs rounded-xl transition-all cursor-pointer"
                >
                  ربط الآن بدون نافذة منبثقة ➔
                </button>
              </div>
            )}
          </div>
        )}

        {originMismatchError && (
          <div className="mt-4 p-5 bg-gradient-to-r from-amber-950/40 via-yellow-950/20 to-amber-950/40 border border-amber-500/40 rounded-3xl shadow-xl animate-fade-in text-right" dir="rtl">
            <div className="flex items-start justify-between gap-3 mb-3">
              <div className="flex items-center gap-2.5 text-amber-400 font-extrabold text-sm">
                <AlertTriangle className="w-5 h-5 shrink-0 text-amber-400" />
                <span>تنبيه هام: النطاق الحالي غير مضاف في النطاقات المعتمدة للمشروع الفعلي</span>
              </div>
              <button
                type="button"
                onClick={() => setOriginMismatchError(null)}
                className="text-gray-400 hover:text-white text-xs p-1 rounded-lg hover:bg-white/10"
                title="إغلاق التنبيه"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-gray-300 text-xs leading-relaxed mb-3">
              النطاق الذي تتصفح منه حالياً هو{' '}
              <code className="bg-black/70 px-1.5 py-0.5 rounded text-amber-300 font-bold" dir="ltr">
                {originMismatchError.replace(/^https?:\/\//, '')}
              </code>{' '}
              وهو غير مضاف في النطاقات المعتمدة لمشروع Firebase رقم{' '}
              <code className="bg-black/70 px-1.5 py-0.5 rounded text-gold-400 font-bold" dir="ltr">
                {ACTIVE_FIREBASE_PROJECT_ID}
              </code>
              . يرجى إضافته داخل إعدادات هذا المشروع:
            </p>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 mb-4 bg-luxury-bg/90 p-3 rounded-2xl border border-amber-500/30">
              <span className="font-mono text-xs text-amber-300 font-bold flex-1 truncate px-2 select-all" dir="ltr">
                {originMismatchError.replace(/^https?:\/\//, '')}
              </span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(originMismatchError.replace(/^https?:\/\//, ''));
                  setCopiedOrigin(true);
                  setTimeout(() => setCopiedOrigin(false), 3000);
                }}
                className="px-4 py-2 bg-gradient-to-r from-amber-500 to-yellow-500 hover:opacity-90 text-black font-extrabold text-xs rounded-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow shrink-0"
              >
                {copiedOrigin ? (
                  <>
                    <CheckCircle className="w-4 h-4 text-emerald-950" />
                    <span>تم النسخ بنجاح!</span>
                  </>
                ) : (
                  <>
                    <FileText className="w-4 h-4" />
                    <span>نسخ اسم النطاق</span>
                  </>
                )}
              </button>
            </div>

            <div className="bg-luxury-bg/60 p-4 rounded-2xl border border-gray-800 text-xs text-gray-300 space-y-2">
              <p className="font-bold text-white text-xs mb-2">📌 خطوات الحل الصحيحة:</p>
              <ol className="list-decimal list-inside space-y-1.5 text-gray-300 text-[11px] leading-relaxed">
                <li>
                  افتح إعدادات المصادقة للمشروع الفعلي مباشرة:{' '}
                  <a
                    href={`https://console.firebase.google.com/project/${ACTIVE_FIREBASE_PROJECT_ID}/authentication/settings`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-gold-400 underline font-bold hover:text-gold-300"
                  >
                    فتح Firebase Console ({ACTIVE_FIREBASE_PROJECT_ID}) ↗
                  </a>
                </li>
                <li>
                  من قسم <strong>Authorized domains</strong> اضغط <strong>Add domain</strong> وألصق اسم النطاق فقط بدون <code dir="ltr">https://</code>:{' '}
                  <code className="bg-black/60 px-1.5 py-0.5 rounded text-amber-300" dir="ltr">
                    {originMismatchError.replace(/^https?:\/\//, '')}
                  </code>
                </li>
                {!currentHost.endsWith('.run.app') && (
                  <li>
                    أو افتح النظام مباشرة من الرابط السحابي المعتمد بالفعل:{' '}
                    <a
                      href="https://ais-dev-oavszra2g4vi5gn5qshsm5-474750311910.europe-west2.run.app"
                      target="_blank"
                      rel="noreferrer"
                      className="text-emerald-400 underline font-bold hover:text-emerald-300"
                    >
                      فتح الرابط المفعّل مباشرة ↗
                    </a>
                  </li>
                )}
                <li>
                  بعد الحفظ في Firebase اضغط <strong>تحديث الكاش ↻</strong> ثم أعد محاولة الربط.
                </li>
              </ol>
            </div>
          </div>
        )}

        {/* Current Domain & Firebase Project Info */}
        <div className="mt-3 pt-3 border-t border-gray-900/60 flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-400">
          <span>
            النطاق الحالي: <code className="text-gray-200 font-mono" dir="ltr">{currentHost || 'unknown'}</code>
          </span>
          <span>
            مشروع Firebase: <code className="text-gold-400 font-mono" dir="ltr">{ACTIVE_FIREBASE_PROJECT_ID}</code>
          </span>
        </div>

        {/* Custom Client ID Toggle / Accordion */}
        <div className="mt-3 pt-3 border-t border-gray-900/60 flex flex-col gap-2">
          <button
            type="button"
            onClick={() => setShowCustomClientConfig(!showCustomClientConfig)}
            className="text-[11px] text-gray-400 hover:text-gold-400 flex items-center gap-1.5 transition-colors cursor-pointer self-start"
          >
            <Lock className="w-3.5 h-3.5 text-gold-500" />
            <span>{showCustomClientConfig ? 'إخفاء إعدادات معرّف العميل المتقدمة' : 'إعدادات متقدمة: تخصيص Google Client ID (اختياري)'}</span>
          </button>

          {showCustomClientConfig && (
            <div className="p-4 bg-luxury-bg/60 border border-gray-800 rounded-2xl space-y-3 animate-fade-in text-right" dir="rtl">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-white">معرّف العميل المخصص (Google OAuth Client ID):</span>
                <span className="text-[10px] text-gray-400">ينتهي بـ .apps.googleusercontent.com</span>
              </div>
              <p className="text-[11px] text-gray-400 leading-relaxed">
                إذا قمت بإنشاء مشروعك الخاص على Google Cloud Console وترغب بربط التطبيق به بدلاً من المعرف الافتراضي، أدخل معرّف العميل هنا:
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={customClientIdInput}
                  onChange={(e) => setCustomClientIdInput(e.target.value)}
                  placeholder="مثال: 123456789-xxxx.apps.googleusercontent.com"
                  className="flex-1 px-3 py-2 bg-black/60 border border-gray-800 focus:border-gold-500 rounded-xl text-xs font-mono text-gray-200 outline-none"
                  dir="ltr"
                />
                <button
                  type="button"
                  onClick={handleSaveCustomClientId}
                  className="px-4 py-2 bg-gold-600/20 hover:bg-gold-600/30 text-gold-400 border border-gold-600/40 text-xs font-bold rounded-xl transition-all cursor-pointer whitespace-nowrap"
                >
                  حفظ المعرّف
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 2. Control Cards: Instant Backup & Auto Backup Configuration */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        
        {/* Instant Backup Card */}
        <div className="bg-luxury-card border border-luxury-border rounded-3xl p-6 shadow-xl flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-gray-900">
              <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                <Database className="w-4 h-4 text-gold-500" />
                إنشاء نسخة احتياطية فورية
              </h3>
              <span className="text-[10px] bg-gold-600/10 text-gold-500 px-2.5 py-1 rounded-full font-mono font-bold">
                كل البيانات بملف واحد
              </span>
            </div>

            <p className="text-gray-400 text-xs leading-relaxed mb-6">
              تتيح لك حفظ حالة الكافيه الكاملة في ملف سحابي واحد آمن يرفع تلقائياً إلى مجلد Google Drive الخاص بك لحماية المبيعات، المنتجات، والعملاء.
            </p>

            {settings.google_drive_last_backup_date && (
              <div className="mb-6 p-3 bg-luxury-bg border border-gray-800 rounded-xl flex items-center justify-between text-xs font-mono">
                <span className="text-gray-400">آخر نسخة احتياطية:</span>
                <span className="text-gold-400 font-bold">
                  {new Date(settings.google_drive_last_backup_date).toLocaleString('ar-EG')}
                </span>
              </div>
            )}
          </div>

          <button
            type="button"
            id="create-cloud-backup-btn"
            onClick={handleCreateBackupNow}
            disabled={isCreatingBackup}
            className="w-full py-3.5 bg-gradient-to-r from-gold-600 to-gold-500 text-black font-black text-xs rounded-2xl shadow-lg hover:opacity-90 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 active:scale-98"
          >
            <RefreshCw className={`w-4.5 h-4.5 ${isCreatingBackup ? 'animate-spin' : ''}`} />
            {isCreatingBackup ? 'جاري رفع النسخة الاحتياطية إلى Google Drive...' : 'إنشاء نسخة احتياطية على Google Drive الآن'}
          </button>
        </div>

        {/* Auto Daily Backup Configuration Card */}
        <div className="bg-luxury-card border border-luxury-border rounded-3xl p-6 shadow-xl flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-gray-900">
              <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                <Calendar className="w-4 h-4 text-gold-500" />
                إعدادات النسخ الاحتياطي التلقائي اليومي
              </h3>
              <span className="text-[10px] bg-emerald-500/10 text-emerald-400 px-2.5 py-1 rounded-full font-bold">
                تلقائي 24 ساعة
              </span>
            </div>

            <p className="text-gray-400 text-xs leading-relaxed mb-6">
              تلقائياً وبدون أي تدخل، سيقوم النظام بتأمين نسخة جديدة ورفعها إلى Google Drive عند فتح التطبيق يومياً وتوفر اتصال بالإنترنت.
            </p>

            <label className="flex items-center gap-3 p-4 bg-luxury-bg border border-gray-800 rounded-2xl cursor-pointer hover:border-gold-600/40 transition-all mb-4">
              <input
                type="checkbox"
                checked={!!settings.google_drive_auto_backup_enabled}
                onChange={(e) => handleToggleAutoBackup(e.target.checked)}
                className="w-5 h-5 accent-gold-500 rounded cursor-pointer"
              />
              <div>
                <span className="text-xs font-bold text-white block">
                  ☑ إنشاء نسخة احتياطية تلقائياً كل يوم على Google Drive
                </span>
                <span className="text-[10px] text-gray-500">
                  تنفذ مرة واحدة يومياً عند الاتصال بالإنترنت
                </span>
              </div>
            </label>
          </div>

          <div className="p-3 bg-gold-600/5 border border-gold-600/20 rounded-xl flex items-center gap-2 text-[11px] text-gold-400">
            <Info className="w-4 h-4 shrink-0 text-gold-500" />
            <span>يتم تخزين النسخ الاحتياطية بشكل مشفر وآمن ومجاني 100% على حساب Google Drive.</span>
          </div>
        </div>

      </div>

      {/* 3. Cloud Backups List Table */}
      <div className="bg-luxury-card border border-luxury-border rounded-3xl p-6 shadow-xl space-y-4">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 pb-4 border-b border-gray-900">
          <div>
            <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-gold-500" />
              النسخ الاحتياطية المحفوظة على Google Drive
            </h3>
            <p className="text-gray-400 text-xs mt-0.5">
              استعرض النسخ المحفوظة على درايف، واستعد أي حالة سابقة للسيستم بضغطة زر واحدة.
            </p>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => fetchBackupsFromDrive()}
              disabled={isLoadingBackups || !isConnected}
              className="px-3 py-2 bg-luxury-bg border border-gray-800 hover:bg-gray-900 text-gray-300 text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-gold-500 ${isLoadingBackups ? 'animate-spin' : ''}`} />
              تحديث القائمة
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-2 bg-luxury-bg border border-gray-800 hover:bg-gray-900 text-gray-300 text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all cursor-pointer"
            >
              <FileUp className="w-3.5 h-3.5 text-emerald-400" />
              استعادة من ملف محلي
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.enc"
              onChange={handleLocalFileRestore}
              className="hidden"
            />
          </div>
        </div>

        {/* Backups List Display */}
        {isLoadingBackups ? (
          <div className="py-12 text-center text-gray-400 text-xs flex flex-col items-center justify-center gap-3">
            <RefreshCw className="w-6 h-6 text-gold-500 animate-spin" />
            <span>جاري جلب قائمة النسخ الاحتياطية من Google Drive...</span>
          </div>
        ) : !isConnected || needsAuth || !googleUser ? (
          <div className="py-10 text-center text-gray-400 text-xs space-y-4 bg-luxury-bg/50 border border-dashed border-gray-800 rounded-2xl p-6">
            <Lock className="w-8 h-8 text-amber-500 mx-auto" />
            <p className="font-bold text-white text-sm">يتطلب الوصول ربط حساب Google Drive</p>
            <p className="text-gray-400 text-xs max-w-md mx-auto">
              لحفظ واستعراض النسخ الاحتياطية السحابية بأمان على اللاب توب، سجّل الدخول بحساب Google لمنح صلاحية حفظ ملفات النسخ الاحتياطي.
            </p>
            <div className="flex justify-center pt-1">
              <GoogleSignInButton
                onClick={handleConnectGoogleDrive}
                disabled={isConnectingDrive}
                loading={isConnectingDrive}
              />
            </div>
          </div>
        ) : backups.length === 0 ? (
          <div className="py-12 text-center text-gray-500 text-xs space-y-2 bg-luxury-bg/50 border border-dashed border-gray-800 rounded-2xl">
            <Database className="w-8 h-8 text-gray-600 mx-auto" />
            <p className="font-bold text-gray-400">لا توجد نسخ احتياطية مسجلة على Google Drive بعد</p>
            <p className="text-[11px] text-gray-500">اضغط على زر "إنشاء نسخة احتياطية على Google Drive الآن" لحفظ أول نسخة سحابية بالكافيه.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="border-b border-gray-900 text-gray-400 text-[11px]">
                  <th className="pb-3 pr-2">اسم النسخة وتاريخ الإنشاء</th>
                  <th className="pb-3 text-center">النوع</th>
                  <th className="pb-3 text-center">الحجم</th>
                  <th className="pb-3 text-left pl-2">الإجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-900/60">
                {backups.map((backup) => (
                  <tr key={backup.id} className="hover:bg-gray-900/40 transition-colors">
                    <td className="py-3.5 pr-2">
                      <div className="flex items-center gap-2.5">
                        <FileText className="w-4 h-4 text-gold-500 shrink-0" />
                        <div>
                          <p className="font-bold text-white font-mono dir-ltr text-right">{backup.name}</p>
                          <p className="text-[10px] text-gray-500 mt-0.5">{backup.formattedDate}</p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 text-center">
                      {backup.isAuto ? (
                        <span className="text-[10px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 px-2 py-0.5 rounded-full font-bold">
                          تلقائية
                        </span>
                      ) : (
                        <span className="text-[10px] bg-gold-600/10 text-gold-400 border border-gold-600/30 px-2 py-0.5 rounded-full font-bold">
                          يدوية
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 text-center font-mono text-gray-400 text-[11px]">
                      {backup.formattedSize}
                    </td>
                    <td className="py-3.5 text-left pl-2">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => handlePromptRestore(backup)}
                          disabled={isRestoring}
                          className="px-2.5 py-1.5 bg-emerald-600/10 hover:bg-emerald-600 text-emerald-400 hover:text-white border border-emerald-500/30 rounded-lg text-[11px] font-bold transition-all flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          title="استعادة هذه النسخة"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          <span>استعادة</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDownloadToPhone(backup)}
                          className="p-1.5 bg-luxury-bg border border-gray-800 hover:border-gold-500/40 text-gray-300 hover:text-gold-400 rounded-lg transition-all cursor-pointer"
                          title="تنزيل الملف على الهاتف"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDeleteBackup(backup)}
                          disabled={deletingId === backup.id}
                          className="p-1.5 bg-luxury-bg border border-gray-800 hover:border-red-500/40 text-gray-400 hover:text-red-400 rounded-lg transition-all cursor-pointer disabled:opacity-50"
                          title="حذف من السحابة"
                        >
                          <Trash2 className={`w-3.5 h-3.5 ${deletingId === backup.id ? 'animate-spin' : ''}`} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 4. Restoration Confirmation & Safety Backup Prompt Modal */}
      {showRestoreModal && selectedBackupToRestore && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-fade-in overflow-y-auto" dir="rtl">
          <div className="bg-luxury-card border border-gold-600/30 rounded-3xl p-6 max-w-lg w-full shadow-2xl relative space-y-6 max-h-[90vh] overflow-y-auto my-auto">
            
            <div className="flex items-center justify-between pb-3 border-b border-gray-900">
              <div className="flex items-center gap-3">
                <div className="shrink-0 p-1">
                  <EldeebLogoHeader className="h-9" />
                </div>
                <h3 className="text-base font-black text-white flex items-center gap-2">
                  <AlertTriangle className="w-5 h-5 text-amber-500 animate-bounce" />
                  تأكيد استعادة بيانات كافيه الديب (Drive Restore)
                </h3>
              </div>
              <button
                onClick={() => setShowRestoreModal(false)}
                className="text-gray-400 hover:text-white p-1 rounded-lg transition-all"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 bg-amber-500/10 border border-amber-500/30 rounded-2xl text-amber-300 text-xs leading-relaxed space-y-2">
              <p className="font-bold text-sm text-white">⚠️ تنبيه هام قبل الاستعادة:</p>
              <p>
                أنت على وشك استعادة النسخة الاحتياطية <span className="font-bold text-gold-400 dir-ltr inline-block">({selectedBackupToRestore.name})</span>.
              </p>
              <p>
                سيؤدي الاستعادة إلى استبدال كافة الفواتير، المخزون، والعملاء الحالية بالبيانات المخزنة في هذه النسخة السحابية.
              </p>
            </div>

            <div className="p-4 bg-luxury-bg border border-gray-800 rounded-2xl space-y-2 text-xs">
              <p className="text-gray-300 font-extrabold text-sm mb-2">
                هل تريد إنشاء نسخة احتياطية من البيانات الحالية قبل الاستعادة؟
              </p>
              <p className="text-gray-400 text-[11px]">
                نوصي بإنشاء نسخة حماية فورية حتى لا تفقد أي عمل تم تسجيله بعد تاريخ هذه النسخة.
              </p>
            </div>

            <div className="space-y-3 pt-2">
              <button
                type="button"
                onClick={() => handleExecuteRestore(true)}
                className="w-full py-3 bg-gradient-to-r from-emerald-600 to-emerald-500 text-white font-extrabold text-xs rounded-xl shadow-lg hover:opacity-90 transition-all flex items-center justify-center gap-2 cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4" />
                نعم، أنشئ نسخة حماية أولاً ثم استعد البيانات (موصى به)
              </button>

              <button
                type="button"
                onClick={() => handleExecuteRestore(false)}
                className="w-full py-3 bg-luxury-bg border border-gray-800 hover:bg-gray-800 text-gray-300 font-bold text-xs rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer"
              >
                <CloudLightning className="w-4 h-4 text-gold-500" />
                استعادة مباشرة دون حفظ النسخة الحالية
              </button>

              <button
                type="button"
                onClick={() => setShowRestoreModal(false)}
                className="w-full py-2.5 text-gray-500 hover:text-gray-300 text-xs font-bold transition-all cursor-pointer text-center"
              >
                إلغاء الإجراء
              </button>
            </div>

          </div>
        </div>
      )}

      {/* 5. Explicit User Confirmation Modal for Upload / Delete / Disconnect / Local Restore */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-fade-in overflow-y-auto" dir="rtl">
          <div className="bg-luxury-card border border-gold-600/30 rounded-3xl p-6 max-w-md w-full shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto my-auto">
            <div className="flex items-center justify-between pb-3 border-b border-gray-900">
              <h3 className="text-sm font-black text-white flex items-center gap-2">
                <AlertTriangle className={`w-5 h-5 ${confirmAction.type === 'DELETE_BACKUP' ? 'text-red-400' : 'text-gold-400'}`} />
                {confirmAction.type === 'UPLOAD_BACKUP' && 'تأكيد رفع نسخة احتياطية إلى Google Drive'}
                {confirmAction.type === 'DELETE_BACKUP' && 'تأكيد حذف نسخة احتياطية من Google Drive'}
                {confirmAction.type === 'DISCONNECT_DRIVE' && 'تأكيد فصل حساب Google Drive'}
                {confirmAction.type === 'LOCAL_RESTORE' && 'تأكيد استعادة البيانات من ملف محلي'}
              </h3>
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="text-gray-400 hover:text-white p-1 rounded-lg transition-all cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs text-gray-300 leading-relaxed space-y-2 bg-luxury-bg border border-gray-800 rounded-2xl p-4">
              {confirmAction.type === 'UPLOAD_BACKUP' && (
                <>
                  <p>سيتم إنشاء ورفع ملف نسخة احتياطية كاملة لبيانات الكافيه إلى حساب Google Drive المرتبط:</p>
                  <p className="font-mono text-gold-400 text-[11px] break-all" dir="ltr">{confirmAction.fileName}</p>
                </>
              )}
              {confirmAction.type === 'DELETE_BACKUP' && (
                <>
                  <p className="text-red-300 font-bold">هل أنت متأكد من حذف هذا الملف نهائياً من Google Drive؟ لا يمكن التراجع عن هذا الإجراء.</p>
                  <p className="font-mono text-white text-[11px] break-all" dir="ltr">{confirmAction.backup.name}</p>
                </>
              )}
              {confirmAction.type === 'DISCONNECT_DRIVE' && (
                <p>سيتم تسجيل الخروج من جلسة Google Drive الحالية على هذا المتصفح. يمكنك إعادة الربط في أي وقت.</p>
              )}
              {confirmAction.type === 'LOCAL_RESTORE' && (
                <>
                  <p className="text-amber-300 font-bold">سيتم استبدال قاعدة البيانات الحالية بالكامل بمحتوى الملف التالي:</p>
                  <p className="font-mono text-gold-400 text-[11px] break-all" dir="ltr">{confirmAction.fileName}</p>
                </>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="px-4 py-2.5 bg-luxury-bg border border-gray-800 hover:bg-gray-800 text-gray-300 text-xs font-bold rounded-xl transition-all cursor-pointer"
              >
                إلغاء
              </button>
              {confirmAction.type === 'UPLOAD_BACKUP' && (
                <button
                  type="button"
                  onClick={() => executeCreateBackupNow(confirmAction.fileName)}
                  className="px-4 py-2.5 bg-gradient-to-r from-gold-600 to-gold-500 text-black text-xs font-black rounded-xl shadow hover:opacity-90 transition-all cursor-pointer"
                >
                  تأكيد والرفع الآن
                </button>
              )}
              {confirmAction.type === 'DELETE_BACKUP' && (
                <button
                  type="button"
                  onClick={() => executeDeleteBackup(confirmAction.backup)}
                  className="px-4 py-2.5 bg-red-600 hover:bg-red-500 text-white text-xs font-black rounded-xl shadow transition-all cursor-pointer"
                >
                  تأكيد الحذف نهائياً
                </button>
              )}
              {confirmAction.type === 'DISCONNECT_DRIVE' && (
                <button
                  type="button"
                  onClick={executeDisconnectGoogleDrive}
                  className="px-4 py-2.5 bg-red-600 hover:bg-red-500 text-white text-xs font-black rounded-xl shadow transition-all cursor-pointer"
                >
                  تأكيد الفصل
                </button>
              )}
              {confirmAction.type === 'LOCAL_RESTORE' && (
                <button
                  type="button"
                  onClick={() => executeLocalFileRestore(confirmAction.content)}
                  className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black rounded-xl shadow transition-all cursor-pointer"
                >
                  تأكيد الاستعادة
                </button>
              )}
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
