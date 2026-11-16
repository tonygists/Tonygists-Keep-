import React from 'react';
import {
  AlertTriangle,
  Bell,
  Cloud,
  CloudCog,
  Download,
  FileArchive,
  HardDrive,
  History,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { EntitlementState, GoogleConnectionStatus, Note, UserPreferences } from '../types';
import type { KeepModalTab } from './ConnectGoogleKeepModal';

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
  keepConnection: GoogleConnectionStatus | null;
  unresolvedConflictsCount: number;
  onOpenConnectKeep: (tab?: KeepModalTab) => void;
  onSyncKeepNow: () => void;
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
  keepConnection,
  unresolvedConflictsCount,
  onOpenConnectKeep,
  onSyncKeepNow,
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

          {/* Google Keep Integration Status Card */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Google Keep Integration &amp; Two-Way Sync
            </h3>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-sm">
                    <CloudCog className="w-4 h-4 text-orange-500" />
                    <span className="font-semibold">
                      {keepConnection?.eligibilityStatus === 'eligible'
                        ? `Connected (${keepConnection.googleEmail})`
                        : keepConnection?.eligibilityStatus === 'ineligible_personal'
                          ? `Workspace Required (${keepConnection.googleEmail})`
                          : 'Not connected'}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap gap-x-4 gap-y-1">
                    <span>
                      Last sync:{' '}
                      {keepConnection?.lastSyncAt
                        ? new Date(keepConnection.lastSyncAt).toLocaleString()
                        : 'Never'}
                    </span>
                    <span>Pending changes: {keepConnection?.pendingChangesCount || 0}</span>
                    <span>Auto-sync: {keepConnection?.autoSyncEnabled ? 'ON' : 'OFF'}</span>
                  </div>
                  {keepConnection?.lastError && (
                    <div className="text-xs text-amber-600 dark:text-amber-400">
                      {keepConnection.lastError}
                    </div>
                  )}
                </div>

                {unresolvedConflictsCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenConnectKeep('conflicts');
                    }}
                    className="px-3 py-1.5 rounded-lg bg-orange-500/15 text-orange-700 dark:text-orange-300 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {unresolvedConflictsCount} Conflict(s)
                  </button>
                )}
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenConnectKeep('overview');
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold flex items-center gap-1.5"
                >
                  <CloudCog className="w-3.5 h-3.5" />
                  Connect Google Keep
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenConnectKeep('takeout');
                  }}
                  className="px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5"
                >
                  <FileArchive className="w-3.5 h-3.5" />
                  Import Keep Backup
                </button>
                {keepConnection?.eligibilityStatus === 'eligible' && (
                  <button
                    type="button"
                    onClick={onSyncKeepNow}
                    className="px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Sync Now
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenConnectKeep('activity');
                  }}
                  className="px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5"
                >
                  <History className="w-3.5 h-3.5" />
                  Sync Activity
                </button>
              </div>
            </div>
          </section>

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
          </section>
        </div>
      </div>
    </div>
  );
};
