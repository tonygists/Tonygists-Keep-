import React from 'react';
import {
  Bell,
  Cloud,
  Crown,
  Download,
  DownloadCloud,
  HardDrive,
  KeyRound,
  LogOut,
  Megaphone,
  ShieldCheck,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import type { EntitlementState, Note, UserPreferences } from '../types';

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
  onOpenGoogleKeepImport?: (tab?: 'import' | 'manage') => void;
  onUpdatePreferences: (
    patch: Partial<
      Pick<
        UserPreferences,
        'theme' | 'defaultView' | 'notificationsEnabled' | 'trashRetentionPeriod'
      >
    >
  ) => Promise<void>;
  onSignOut: () => void;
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
}) => {
  if (!isOpen) return null;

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
                onClick={onSignOut}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign out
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
                      onClick={() => {
                        onClose();
                        onOpenGoogleKeepImport('import');
                      }}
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
        </div>
      </div>
    </div>
  );
};
