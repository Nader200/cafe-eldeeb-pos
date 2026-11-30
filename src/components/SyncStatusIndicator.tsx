/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import { Cloud, CloudOff, RefreshCw, CheckCircle2, AlertCircle, ShieldCheck, X, ExternalLink } from 'lucide-react';
import { firebaseSyncService, SyncState } from '../lib/firebaseSyncService';
import { ACTIVE_FIREBASE_PROJECT_ID } from '../lib/googleDriveService';

interface SyncStatusIndicatorProps {
  className?: string;
}

export default function SyncStatusIndicator({ className = '' }: SyncStatusIndicatorProps) {
  const [syncState, setSyncState] = useState<SyncState>(firebaseSyncService.getState());
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [isManualSyncing, setIsManualSyncing] = useState<boolean>(false);
  const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
  const firebaseUpgradeUrl = `https://console.firebase.google.com/project/${ACTIVE_FIREBASE_PROJECT_ID}/firestore/databases/${syncState.databaseId}/data?openUpgradeDialog=true`;

  useEffect(() => {
    const unsubscribe = firebaseSyncService.subscribe((newState) => {
      setSyncState(newState);
    });
    return () => unsubscribe();
  }, []);

  const handleManualSync = async () => {
    setIsManualSyncing(true);
    try {
      await firebaseSyncService.forcePushAllKeys();
      firebaseSyncService.restartFirestoreListener();
    } finally {
      setTimeout(() => {
        setIsManualSyncing(false);
      }, 600);
    }
  };

  const getStatusBadge = () => {
    if (syncState.status === 'syncing' || isManualSyncing) {
      return (
        <div className="flex items-center gap-1.5 bg-blue-500/10 text-blue-400 border border-blue-500/30 px-2.5 py-1 rounded-full text-[11px] font-bold animate-pulse whitespace-nowrap shrink-0">
          <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-400 shrink-0" />
          <span>تتم المزامنة...</span>
        </div>
      );
    }

    if (syncState.status === 'quota_exceeded' || syncState.quotaExceeded) {
      return (
        <div className="flex items-center gap-1.5 bg-amber-500/10 text-amber-400 border border-amber-500/30 px-2.5 py-1 rounded-full text-[11px] font-bold whitespace-nowrap shrink-0">
          <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>حد السحابة اليومي (حفظ محلي)</span>
        </div>
      );
    }

    if (syncState.status === 'offline' || !syncState.isOnline) {
      return (
        <div className="flex items-center gap-1.5 bg-amber-500/10 text-amber-400 border border-amber-500/30 px-2.5 py-1 rounded-full text-[11px] font-bold whitespace-nowrap shrink-0">
          <CloudOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>
            أوفلاين (حفظ محلي{syncState.pendingDirtyCount > 0 ? ` • ${syncState.pendingDirtyCount}` : ''})
          </span>
        </div>
      );
    }

    if (syncState.status === 'error') {
      return (
        <div className="flex items-center gap-1.5 bg-red-500/10 text-red-400 border border-red-500/30 px-2.5 py-1 rounded-full text-[11px] font-bold whitespace-nowrap shrink-0">
          <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
          <span>خطأ بالمزامنة</span>
        </div>
      );
    }

    if (syncState.pendingDirtyCount > 0) {
      return (
        <div className="flex items-center gap-1.5 bg-amber-500/10 text-amber-400 border border-amber-500/30 px-2.5 py-1 rounded-full text-[11px] font-bold whitespace-nowrap shrink-0">
          <RefreshCw className="w-3.5 h-3.5 animate-spin text-amber-400 shrink-0" />
          <span>جاري حفظ {syncState.pendingDirtyCount}...</span>
        </div>
      );
    }

    return (
      <div className="flex items-center gap-1.5 bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 px-2.5 py-1 rounded-full text-[11px] font-extrabold shadow-sm whitespace-nowrap shrink-0">
        <div className="w-2 h-2 rounded-full bg-emerald-400 animate-ping shrink-0" />
        <Cloud className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
        <span>مزامنة سحابية فورية</span>
      </div>
    );
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setIsModalOpen(true)}
        className={`flex items-center gap-2 hover:opacity-90 transition-all cursor-pointer shrink-0 whitespace-nowrap ${className}`}
        title="انقر لمشاهدة تفاصيل المزامنة السحابية الفورية بين الأجهزة"
      >
        {getStatusBadge()}
        {syncState.lastSyncTime && (
          <span className="text-[10px] text-gray-400 font-mono hidden sm:inline-block dir-ltr">
            {syncState.lastSyncTime}
          </span>
        )}
      </button>

      {isModalOpen && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-md z-50 flex items-center justify-center p-4 animate-fade-in" dir="rtl">
          <div className="bg-luxury-card border border-luxury-border rounded-3xl p-6 max-w-md w-full shadow-2xl relative overflow-hidden space-y-5">
            <div className="absolute top-0 left-0 w-48 h-48 bg-gold-500/5 rounded-full blur-3xl pointer-events-none" />

            <div className="flex items-center justify-between border-b border-gray-800 pb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl bg-gold-500/10 border border-gold-500/20 text-gold-500 flex items-center justify-center">
                  <Cloud className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-white">نظام المزامنة السحابية الفورية</h3>
                  <p className="text-[11px] text-gray-400">Firebase Live Multi-Device Sync</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="w-8 h-8 rounded-full bg-gray-800 hover:bg-gray-700 text-gray-400 hover:text-white flex items-center justify-center transition-all cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-luxury-bg border border-gray-800 rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs text-gray-400 font-bold">حالة الاتصال بالسحابة:</span>
                {getStatusBadge()}
              </div>

              <div className="flex items-center justify-between border-t border-gray-800/60 pt-2.5">
                <span className="text-xs text-gray-400 font-bold">توقيت آخر مزامنة:</span>
                <span className="text-xs text-gold-400 font-mono font-bold">
                  {syncState.lastSyncTime || 'لم تتم بعد'}
                </span>
              </div>

              <div className="flex items-center justify-between border-t border-gray-800/60 pt-2.5">
                <span className="text-xs text-gray-400 font-bold">الجداول المرفوعة بالسحابة:</span>
                <span className="text-xs text-emerald-400 font-mono font-bold">
                  {syncState.cloudKeysCount} / {syncState.syncedKeysCount}
                </span>
              </div>

              <div className="flex items-center justify-between border-t border-gray-800/60 pt-2.5">
                <span className="text-xs text-gray-400 font-bold">معرّف الكافيه السحابي:</span>
                <span className="text-[11px] text-emerald-400 font-mono bg-emerald-950/30 px-2 py-0.5 rounded border border-emerald-900/40">
                  {syncState.cafeId}
                </span>
              </div>

              <div className="flex items-center justify-between border-t border-gray-800/60 pt-2.5">
                <span className="text-xs text-gray-400 font-bold">مشروع السحابة (Firebase):</span>
                <span className="text-[11px] text-gold-400 font-mono font-bold" dir="ltr">
                  {ACTIVE_FIREBASE_PROJECT_ID}
                </span>
              </div>

              <div className="flex items-center justify-between border-t border-gray-800/60 pt-2.5 gap-2">
                <span className="text-xs text-gray-400 font-bold shrink-0">قاعدة البيانات:</span>
                <span className="text-[10px] text-gray-300 font-mono truncate max-w-[200px]" dir="ltr" title={syncState.databaseId}>
                  {syncState.databaseId}
                </span>
              </div>

              <div className="flex items-center justify-between border-t border-gray-800/60 pt-2.5 gap-2">
                <span className="text-xs text-gray-400 font-bold shrink-0">الرابط الحالي:</span>
                <span className="text-[10px] text-gray-300 font-mono truncate max-w-[200px]" dir="ltr" title={currentHost}>
                  {currentHost}
                </span>
              </div>

              <div className="flex items-center justify-between border-t border-gray-800/60 pt-2.5">
                <span className="text-xs text-gray-400 font-bold">رمز الجهاز الحالي:</span>
                <span className="text-[10px] text-gray-300 font-mono truncate max-w-[150px]">
                  {syncState.deviceId}
                </span>
              </div>

              {syncState.quotaExceeded && (
                <div className="border-t border-amber-900/40 pt-2.5 space-y-2">
                  <p className="text-[11px] text-amber-300 leading-relaxed font-bold">
                    تم استهلاك الحد المجاني اليومي لعمليات الكتابة في Firestore. يتم حفظ فواتيرك محلياً بأمان، وتُجدَّد الحصة المجانية تلقائياً في اليوم التالي.
                  </p>
                  <a
                    href={firebaseUpgradeUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-[11px] text-gold-400 hover:text-gold-300 underline font-bold"
                  >
                    <span>فتح إعدادات حصة قاعدة البيانات في Firebase</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              )}

              {syncState.lastError && !syncState.quotaExceeded && (
                <div className="border-t border-red-900/40 pt-2.5 text-[11px] text-red-400 font-mono break-all" dir="ltr">
                  {syncState.lastError}
                </div>
              )}
            </div>

            <div className="space-y-2 text-xs text-gray-300">
              <div className="flex items-start gap-2 bg-gray-900/40 p-2.5 rounded-xl border border-gray-800/80">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>مزامنة فورية لكل المبيعات والفواتير والمنتجات والمخزون عبر الأجهزة المتعددة مع تقليل استهلاك السحابة.</span>
              </div>
              <div className="flex items-start gap-2 bg-gray-900/40 p-2.5 rounded-xl border border-gray-800/80">
                <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>دعم كامل للحفظ المحلي (Offline) واستئناف المزامنة تلقائياً دون فقدان أي بيانات.</span>
              </div>
            </div>

            <div className="pt-2 flex flex-col sm:flex-row items-center gap-2.5">
              <button
                type="button"
                onClick={handleManualSync}
                disabled={isManualSyncing || !syncState.isOnline}
                className="w-full sm:flex-1 py-2.5 bg-gradient-to-r from-gold-600 to-gold-500 hover:from-gold-500 hover:to-gold-400 text-black font-black text-xs rounded-xl shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 ${isManualSyncing ? 'animate-spin' : ''}`} />
                {isManualSyncing
                  ? 'جاري المزامنة...'
                  : (syncState.quotaExceeded ? 'إعادة فحص الحصة والمزامنة الآن' : 'مزامنة الكافيه بالكامل الآن')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
