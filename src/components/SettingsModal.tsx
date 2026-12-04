import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  Clock,
  Cloud,
  Crown,
  Download,
  DownloadCloud,
  FileArchive,
  HardDrive,
  History,
  KeyRound,
  Loader2,
  LogOut,
  Megaphone,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  authorizeGoogleKeepForUser,
  getCachedGoogleKeepAuth,
  isConsumerGmailAddress,
  revokeAndDisconnectGoogleKeep,
} from '../lib/googleKeepImport';
import type {
  EntitlementState,
  ImportHistoryRecord,
  Note,
  UserPreferences,
} from '../types';

export interface OpenGoogleKeepImportOptions {
  tab?: 'import' | 'manage' | 'history';
  sourceMode?: 'google_account' | 'takeout';
  reimportMode?: 'skip_existing' | 'update_imported';
}

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: {
    uid: string;
    name: string;
    email: string;
    avatarUrl: string;
  };
  preferences: UserPreferences;
  entitlement: EntitlementState;
  notes: Note[];
  storageBytes: number;
  isAdmin?: boolean;
  onOpenAdminApk?: () => void;
  onOpenAdminPromotions?: () => void;
  onOpenUpgrade?: (tab?: 'upgrade' | 'pin') => void;
  onOpenGoogleKeepImport?: (options?: OpenGoogleKeepImportOptions) => void;
  onUpdatePreferences: (
    patch: Partial<
      Pick<
        UserPreferences,
        'theme' | 'defaultView' | 'notificationsEnabled' | 'trashRetentionPeriod'
      >
    >
  ) => Promise<void>;
  onSignOut: () => void;
  isSigningOut?: boolean;
  onOpenDeleteAllNotes?: () => void;
  historyRefreshKey?: number;
}

const RETENTION_OPTIONS = [
  'Keep for 30 Days',
  'Keep for 14 Days',
  'Keep for 7 Days',
  'Keep Forever',
  'Keep None (Delete Immediately)',
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  user,
  preferences,
  entitlement,
  notes,
  storageBytes,
  isAdmin,
  onOpenAdminApk,
  onOpenAdminPromotions,
  onOpenUpgrade,
  onOpenGoogleKeepImport,
  onUpdatePreferences,
  onSignOut,
  isSigningOut = false,
  onOpenDeleteAllNotes,
  historyRefreshKey = 0,
}) => {
  const [keepAuthState, setKeepAuthState] = useState(() => getCachedGoogleKeepAuth(user.uid));
  const [keepAuthBusy, setKeepAuthBusy] = useState(false);
  const [keepNotice, setKeepNotice] = useState<string | null>(null);
  const [keepHistory, setKeepHistory] = useState<ImportHistoryRecord[]>([]);
  const [loadingKeepHistory, setLoadingKeepHistory] = useState(false);

  const importedKeepCount = useMemo(
    () => notes.filter((n) => n.userId === user.uid && n.importSource === 'google_keep').length,
    [notes, user.uid]
  );

  const refreshKeepState = useCallback(() => {
    setKeepAuthState(getCachedGoogleKeepAuth(user.uid));
    setLoadingKeepHistory(true);
    api
      .getKeepImportHistory()
      .then((res) => setKeepHistory(res.history || []))
      .catch(() => {})
      .finally(() => setLoadingKeepHistory(false));
  }, [user.uid]);

  useEffect(() => {
    if (!isOpen) return;
    setKeepNotice(null);
    refreshKeepState();
  }, [isOpen, refreshKeepState, historyRefreshKey]);

  const handlePrefChange = async (
    patch: Partial<
      Pick<
        UserPreferences,
        'theme' | 'defaultView' | 'notificationsEnabled' | 'trashRetentionPeriod'
      >
    >
  ) => {
    if (patch.notificationsEnabled && 'Notification' in window) {
      await Notification.requestPermission().catch(() => {});
    }
    await onUpdatePreferences(patch);
  };

  const handleExportJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      account: user.email,
      uid: user.uid,
      count: notes.length,
      notes,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tonygists-keep-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const handleConnectKeep = async () => {
    setKeepAuthBusy(true);
    setKeepNotice(null);
    try {
      const res = await authorizeGoogleKeepForUser(user.email, {
        forceConsent: true,
        requestKeepScope: true,
      });
      setKeepAuthState(getCachedGoogleKeepAuth(user.uid));
      if (res.ok && res.apiVerified) {
        setKeepNotice(`Connected & verified Google Keep access for ${res.authorizedEmail || user.email}.`);
      } else if (res.message) {
        setKeepNotice(res.message);
      }
    } catch (err: any) {
      setKeepNotice(err?.message || 'Unable to connect Google Keep.');
    } finally {
      setKeepAuthBusy(false);
    }
  };

  const handleDisconnectKeep = async () => {
    setKeepAuthBusy(true);
    setKeepNotice(null);
    try {
      await revokeAndDisconnectGoogleKeep();
      setKeepAuthState(getCachedGoogleKeepAuth(user.uid));
      setKeepNotice('Google Keep token revoked and disconnected.');
    } finally {
      setKeepAuthBusy(false);
    }
  };

  const launchKeepModal = (opts: OpenGoogleKeepImportOptions) => {
    if (!onOpenGoogleKeepImport) return;
    onClose();
    onOpenGoogleKeepImport(opts);
  };

  const latestImport = keepHistory[0] || null;
  const hasConnectedKeepSession = Boolean(keepAuthState.accessToken && !keepAuthState.isExpired);
  const isConsumerAccount =
    keepAuthState.isConsumerGmail || isConsumerGmailAddress(keepAuthState.email || user.email);
  const canDirectApiSync = hasConnectedKeepSession && keepAuthState.apiVerified && !isConsumerAccount;
  const latestHasFailuresOrInterruption = Boolean(
    latestImport && (latestImport.failedCount > 0 || latestImport.status === 'interrupted')
  );

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs">
      <div className="w-full max-w-2xl max-h-[90vh] rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-800">
          <h2 className="font-display font-semibold text-lg">Settings</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* Profile & Unified Tonygists Keep Account */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Tonygists Keep Account
            </h3>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3.5">
                {user.avatarUrl ? (
                  <img
                    src={user.avatarUrl}
                    alt={user.name}
                    referrerPolicy="no-referrer"
                    className="w-12 h-12 rounded-full object-cover"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-full bg-purple-600 text-white font-bold flex items-center justify-center">
                    {user.name.charAt(0).toUpperCase()}
                  </div>
                )}
                <div>
                  <div className="font-semibold text-sm">{user.name}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">{user.email}</div>
                  <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                    Account ID: {user.uid.slice(0, 14)}… · {entitlement.label}
                  </div>
                </div>
              </div>

              <button
                type="button"
                disabled={isSigningOut}
                onClick={onSignOut}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60"
              >
                <LogOut className="w-3.5 h-3.5" />
                {isSigningOut ? 'Signing out...' : 'Sign out'}
              </button>
            </div>
          </section>

          {/* Subscription & Access Control */}
          {onOpenUpgrade && (
            <section className="space-y-3">
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Subscription &amp; Feature Access
              </h3>
              <div className="rounded-xl border border-amber-300/70 dark:border-amber-900/50 bg-amber-50/40 dark:bg-amber-950/15 p-4 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-3 min-w-0">
                  <Crown className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold">{entitlement.label}</div>
                    <div className="text-xs text-slate-600 dark:text-slate-300">
                      {entitlement.hasPremiumAccess
                        ? entitlement.isAdmin
                          ? 'Full administrator access to image attachments, audio recording, and management controls.'
                          : 'Active Paystack subscription — image uploads & voice recording unlocked.'
                        : 'Text notes, checklists, and drawings are free. Upgrade for ₦1,000/month to unlock Image & Audio notes.'}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenUpgrade('upgrade');
                    }}
                    className="px-3.5 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold"
                  >
                    {entitlement.hasPremiumAccess ? 'Manage Plan' : 'Upgrade (₦1,000/mo)'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenUpgrade('pin');
                    }}
                    className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <KeyRound className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
                    Admin PIN
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* Appearance & Defaults */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Display &amp; Behavior
            </h3>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
              <div className="p-4 flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium">Theme</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Choose Light, Dark, or follow system appearance
                  </div>
                </div>
                <select
                  value={preferences.theme}
                  onChange={(e) => handlePrefChange({ theme: e.target.value as any })}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1C1E26] text-sm"
                >
                  <option value="system">System</option>
                  <option value="light">Light</option>
                  <option value="dark">Dark</option>
                </select>
              </div>

              <div className="p-4 flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium">Default note view</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Layout used when opening Tonygists Keep
                  </div>
                </div>
                <select
                  value={preferences.defaultView}
                  onChange={(e) => handlePrefChange({ defaultView: e.target.value as any })}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1C1E26] text-sm"
                >
                  <option value="grid">Grid</option>
                  <option value="list">List</option>
                </select>
              </div>

              <div className="p-4 flex items-center justify-between gap-4">
                <div className="flex items-center gap-2.5">
                  <Bell className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                  <div>
                    <div className="text-sm font-medium">Browser reminder alerts</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Notify when scheduled note reminders become due
                    </div>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={preferences.notificationsEnabled}
                  onChange={(e) => handlePrefChange({ notificationsEnabled: e.target.checked })}
                  className="w-4 h-4 accent-orange-500"
                />
              </div>

              <div className="p-4 flex items-center justify-between gap-4">
                <div className="flex items-center gap-2.5">
                  <Trash2 className="w-4 h-4 text-slate-500" />
                  <div>
                    <div className="text-sm font-medium">Trash retention period</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      How long deleted notes remain in Trash before auto-purge
                    </div>
                  </div>
                </div>
                <select
                  value={preferences.trashRetentionPeriod}
                  onChange={(e) => handlePrefChange({ trashRetentionPeriod: e.target.value })}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1C1E26] text-sm"
                >
                  {RETENTION_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          {/* Admin Android App Download Management & Homepage Promotions */}
          {isAdmin && (onOpenAdminApk || onOpenAdminPromotions) && (
            <section className="space-y-3">
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Administrator Tools
              </h3>

              {onOpenAdminPromotions && (
                <div className="rounded-xl border border-amber-300/80 dark:border-amber-900/50 bg-amber-50/60 dark:bg-amber-950/20 p-4 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-start gap-3 min-w-0">
                    <Megaphone className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-sm font-semibold">Homepage Promotions &amp; Announcement</div>
                      <div className="text-xs text-slate-600 dark:text-slate-300">
                        Customize headline, description, button text, download URL, banner image, and visibility on the homepage.
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenAdminPromotions();
                    }}
                    className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs shrink-0 shadow-xs"
                  >
                    Manage Promotions
                  </button>
                </div>
              )}

              {onOpenAdminApk && (
                <div className="rounded-xl border border-orange-200 dark:border-orange-900/50 bg-orange-50/50 dark:bg-orange-950/20 p-4 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-start gap-3 min-w-0">
                    <Smartphone className="w-5 h-5 text-orange-500 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-sm font-semibold">Android App Download Management</div>
                      <div className="text-xs text-slate-600 dark:text-slate-300">
                        Upload APK packages, configure HTTPS links, and manage homepage download visibility.
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenAdminApk();
                    }}
                    className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold shrink-0"
                  >
                    Manage Android APK
                  </button>
                </div>
              )}
            </section>
          )}

          {/* Google Keep Import & Sync */}
          {onOpenGoogleKeepImport && (
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Google Keep Import &amp; Sync
                </h3>
                <span className="text-[11px] font-medium tabular-nums text-slate-500 dark:text-slate-400">
                  {importedKeepCount} imported note{importedKeepCount === 1 ? '' : 's'}
                </span>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
                {/* Connection status & account actions */}
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 text-sm font-semibold">
                      <DownloadCloud className="w-4 h-4 text-amber-500 shrink-0" />
                      <span>
                        {canDirectApiSync
                          ? 'Google Keep API Connected'
                          : hasConnectedKeepSession
                            ? 'Google Account Verified (Takeout Ready)'
                            : 'Google Keep Connection'}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      {hasConnectedKeepSession
                        ? `Connected account: ${keepAuthState.email || user.email}`
                        : isConsumerAccount
                          ? `${user.email} is a personal @gmail.com account — Google restricts direct Keep API access to Google Workspace domains, so Google Takeout archive import is recommended.`
                          : `Signed in as ${user.email}. Connect a Google Workspace account or import directly via Google Takeout.`}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {hasConnectedKeepSession ? (
                      <button
                        type="button"
                        disabled={keepAuthBusy}
                        onClick={handleDisconnectKeep}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60"
                      >
                        {keepAuthBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Unplug className="w-3.5 h-3.5 text-rose-500" />
                        )}
                        Disconnect
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={keepAuthBusy}
                        onClick={handleConnectKeep}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#222530] hover:bg-slate-50 dark:hover:bg-[#2B2F3D] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60 shadow-2xs"
                      >
                        {keepAuthBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        )}
                        {isConsumerAccount ? 'Verify Google Account' : 'Connect Google Keep'}
                      </button>
                    )}
                  </div>
                </div>

                {keepNotice && (
                  <div className="rounded-lg border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                    {keepNotice}
                  </div>
                )}

                {/* Quick status metrics */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-100 dark:border-slate-800 px-3 py-2">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Imported Notes
                    </div>
                    <div className="font-semibold text-sm tabular-nums mt-0.5">
                      {importedKeepCount}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-100 dark:border-slate-800 px-3 py-2">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Last Import Date
                    </div>
                    <div className="font-semibold mt-0.5 truncate">
                      {latestImport
                        ? new Date(latestImport.createdAt).toLocaleDateString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                          })
                        : 'No imports yet'}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-100 dark:border-slate-800 px-3 py-2">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Last Import Status
                    </div>
                    <div className="font-semibold mt-0.5 flex items-center gap-1 capitalize">
                      {latestImport ? (
                        <>
                          {latestImport.status === 'completed' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                          ) : (
                            <Clock className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                          )}
                          <span>
                            {latestImport.status} ({latestImport.importedCount} new
                            {latestImport.updatedCount ? `, ${latestImport.updatedCount} upd` : ''})
                          </span>
                        </>
                      ) : (
                        <span className="text-slate-400">Ready</span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Action buttons */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      launchKeepModal({
                        tab: 'import',
                        sourceMode: isConsumerAccount ? 'takeout' : 'google_account',
                        reimportMode: 'skip_existing',
                      })
                    }
                    className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold flex items-center gap-1.5 shadow-xs"
                  >
                    <DownloadCloud className="w-3.5 h-3.5" />
                    Import All Notes
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      launchKeepModal({
                        tab: 'import',
                        sourceMode: isConsumerAccount ? 'takeout' : 'google_account',
                        reimportMode: 'skip_existing',
                      })
                    }
                    className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5"
                  >
                    Import New Notes Only
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      launchKeepModal({
                        tab: 'import',
                        sourceMode: isConsumerAccount ? 'takeout' : 'google_account',
                        reimportMode: 'update_imported',
                      })
                    }
                    className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Update Previously Imported
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      launchKeepModal({
                        tab: 'import',
                        sourceMode: 'takeout',
                        reimportMode: 'skip_existing',
                      })
                    }
                    className="px-3 py-2 rounded-xl border border-emerald-300 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100 dark:hover:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <FileArchive className="w-3.5 h-3.5" />
                    Google Takeout Import
                  </button>

                  {latestHasFailuresOrInterruption && (
                    <button
                      type="button"
                      onClick={() =>
                        launchKeepModal({
                          tab: 'import',
                          sourceMode:
                            latestImport?.method === 'google_keep_api'
                              ? 'google_account'
                              : 'takeout',
                          reimportMode: 'skip_existing',
                        })
                      }
                      className="px-3 py-2 rounded-xl border border-rose-300 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/30 hover:bg-rose-100 text-rose-800 dark:text-rose-200 text-xs font-semibold flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Retry Failed Imports
                    </button>
                  )}

                  {importedKeepCount > 0 && (
                    <button
                      type="button"
                      onClick={() => launchKeepModal({ tab: 'manage' })}
                      className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold"
                    >
                      Manage Imported ({importedKeepCount})
                    </button>
                  )}
                </div>

                {/* Compact Import History */}
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
                      <History className="w-3.5 h-3.5 text-slate-400" />
                      <span>Import History</span>
                    </div>
                    {keepHistory.length > 0 && (
                      <button
                        type="button"
                        onClick={() => launchKeepModal({ tab: 'history' })}
                        className="text-[11px] font-semibold text-purple-600 dark:text-purple-400 hover:underline"
                      >
                        View all
                      </button>
                    )}
                  </div>

                  {loadingKeepHistory ? (
                    <div className="text-xs text-slate-400 flex items-center gap-1.5 py-1">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Loading import history...
                    </div>
                  ) : keepHistory.length === 0 ? (
                    <div className="text-xs text-slate-400 py-1">
                      No Google Keep imports recorded yet for this account.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40">
                      {keepHistory.slice(0, 5).map((rec) => (
                        <div
                          key={rec.id}
                          className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-medium truncate">
                              {rec.method === 'google_keep_api' ? 'Google Keep API' : 'Google Takeout'}
                              {rec.accountEmail ? ` · ${rec.accountEmail}` : ''}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {new Date(rec.createdAt).toLocaleString(undefined, {
                                month: 'short',
                                day: 'numeric',
                                hour: 'numeric',
                                minute: '2-digit',
                              })}{' '}
                              · {rec.importedCount} imported
                              {rec.updatedCount > 0 ? `, ${rec.updatedCount} updated` : ''}
                              {rec.skippedDuplicates > 0 ? `, ${rec.skippedDuplicates} skipped` : ''}
                              {rec.failedCount > 0 ? `, ${rec.failedCount} failed` : ''}
                            </div>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-md text-[11px] font-semibold capitalize ${
                              rec.status === 'completed'
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                                : rec.status === 'interrupted'
                                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                                  : 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                            }`}
                          >
                            {rec.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </section>
          )}

          {/* Cloud Synchronization & Backup */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Android &amp; Web Cloud Sync
            </h3>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Cloud className="w-4 h-4 text-orange-500" />
                  <div className="text-sm">
                    <span className="font-medium">Cloud Database: </span>
                    <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                      Connected (Tonygists Keep Android + Web)
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 text-xs text-purple-700 dark:text-purple-300 font-medium">
                  <ShieldCheck className="w-4 h-4" />
                  {entitlement.label}
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 text-sm">
                  <HardDrive className="w-4 h-4 text-slate-500" />
                  <span className="tabular-nums">
                    {notes.length} notes · {formatBytes(storageBytes)} cloud media
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {onOpenGoogleKeepImport && (
                    <button
                      type="button"
                      onClick={() =>
                        launchKeepModal({ tab: 'import', sourceMode: 'google_account' })
                      }
                      className="px-3.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-950/50 text-amber-900 dark:text-amber-200 text-xs font-semibold flex items-center gap-1.5"
                    >
                      <DownloadCloud className="w-3.5 h-3.5" />
                      Import from Google Keep
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleExportJson}
                    className="px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download JSON backup
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* Account Data & Danger Zone */}
          <section className="space-y-3 pt-2">
            <h3 className="text-xs font-semibold text-rose-600 dark:text-rose-400 uppercase tracking-wider">
              Account Data &amp; Bulk Deletion
            </h3>
            <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/40 dark:bg-rose-950/20 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Delete All Notes
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Total notes in account: <strong className="font-semibold text-slate-800 dark:text-slate-200">{notes.length}</strong> (
                    {notes.filter((n) => !n.isInTrash).length} active,{' '}
                    {notes.filter((n) => n.isInTrash).length} in trash)
                  </div>
                </div>

                {onOpenDeleteAllNotes && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenDeleteAllNotes();
                    }}
                    disabled={notes.length === 0}
                    className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Delete All Notes...</span>
                  </button>
                )}
              </div>
              <p className="text-[11px] text-rose-700/80 dark:text-rose-300/80">
                This operation strictly targets notes belonging to your Google account (<strong>{user.email}</strong>) and synchronizes removals across all connected devices and the mobile app.
              </p>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
