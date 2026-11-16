import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  ArrowLeftRight,
  CheckCircle2,
  Clock,
  CloudCog,
  FileArchive,
  History,
  Link2,
  Link2Off,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { api, blobToBase64 } from '../lib/api';
import {
  clearInMemoryKeepToken,
  getInMemoryKeepToken,
  requestGoogleKeepAccess,
  setInMemoryKeepToken,
} from '../lib/keepAuth';
import type {
  ConflictRecord,
  GoogleConnectionStatus,
  ImportHistoryRecord,
  ImportInspectionSummary,
  Note,
  SyncDirection,
  SyncLogRecord,
} from '../types';

export type KeepModalTab = 'overview' | 'import' | 'takeout' | 'conflicts' | 'activity';

interface ConnectGoogleKeepModalProps {
  isOpen: boolean;
  initialTab?: KeepModalTab;
  onClose: () => void;
  userEmail: string;
  connection: GoogleConnectionStatus | null;
  unresolvedConflictsCount: number;
  mappedNotesCount: number;
  onConnectionUpdated: (conn: GoogleConnectionStatus | null, conflictsCount?: number) => void;
  onNotesImportedOrUpdated: (notes: Note[]) => Promise<void>;
  onToast: (msg: string) => void;
}

export const ConnectGoogleKeepModal: React.FC<ConnectGoogleKeepModalProps> = ({
  isOpen,
  initialTab = 'overview',
  onClose,
  userEmail,
  connection,
  unresolvedConflictsCount,
  mappedNotesCount,
  onConnectionUpdated,
  onNotesImportedOrUpdated,
  onToast,
}) => {
  const [activeTab, setActiveTab] = useState<KeepModalTab>(initialTab);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [showEnterpriseTokenBox, setShowEnterpriseTokenBox] = useState(false);
  const [manualWorkspaceToken, setManualWorkspaceToken] = useState('');

  // Keep API Import state
  const [inspectingKeep, setInspectingKeep] = useState(false);
  const [keepSummary, setKeepSummary] = useState<ImportInspectionSummary | null>(null);
  const [selectedKeepIds, setSelectedKeepIds] = useState<Set<string>>(new Set());
  const [importingKeep, setImportingKeep] = useState(false);
  const [importProgress, setImportProgress] = useState<{ current: number; total: number } | null>(null);
  const [keepImportResult, setKeepImportResult] = useState<{
    imported: number;
    skipped: number;
    failures: Array<{ externalName: string; title: string; error: string }>;
  } | null>(null);

  // Sync & Confirmation Dialog state
  const [syncingNow, setSyncingNow] = useState(false);
  const [pendingSyncConfirm, setPendingSyncConfirm] = useState<{
    direction: SyncDirection;
    pendingChangesCount: number;
  } | null>(null);
  const [pendingDisconnectConfirm, setPendingDisconnectConfirm] = useState(false);

  // Takeout state
  const takeoutInputRef = useRef<HTMLInputElement | null>(null);
  const [takeoutFile, setTakeoutFile] = useState<{ filename: string; base64Data: string } | null>(null);
  const [previewingTakeout, setPreviewingTakeout] = useState(false);
  const [takeoutSummary, setTakeoutSummary] = useState<ImportInspectionSummary | null>(null);
  const [takeoutParseErrors, setTakeoutParseErrors] = useState<Array<{ file: string; error: string }>>([]);
  const [selectedTakeoutIds, setSelectedTakeoutIds] = useState<Set<string>>(new Set());
  const [importingTakeout, setImportingTakeout] = useState(false);
  const [takeoutResult, setTakeoutResult] = useState<{
    imported: number;
    skipped: number;
    failures: Array<{ externalName: string; title: string; error: string }>;
  } | null>(null);

  // Conflicts & Activity state
  const [conflicts, setConflicts] = useState<ConflictRecord[]>([]);
  const [loadingConflicts, setLoadingConflicts] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  const [syncLogs, setSyncLogs] = useState<SyncLogRecord[]>([]);
  const [importHistory, setImportHistory] = useState<ImportHistoryRecord[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setConnectError(null);
    }
  }, [isOpen, initialTab]);

  const loadConflicts = useCallback(async () => {
    setLoadingConflicts(true);
    try {
      const res = await api.getKeepConflicts();
      setConflicts(res.conflicts);
    } catch (err: any) {
      onToast(err?.message || 'Unable to load conflict records');
    } finally {
      setLoadingConflicts(false);
    }
  }, [onToast]);

  const loadLogs = useCallback(async () => {
    setLoadingLogs(true);
    try {
      const res = await api.getKeepLogs();
      setSyncLogs(res.syncLogs);
      setImportHistory(res.importHistory);
    } catch (err: any) {
      onToast(err?.message || 'Unable to load sync activity');
    } finally {
      setLoadingLogs(false);
    }
  }, [onToast]);

  useEffect(() => {
    if (!isOpen) return;
    if (activeTab === 'conflicts') loadConflicts();
    if (activeTab === 'activity') loadLogs();
  }, [isOpen, activeTab, loadConflicts, loadLogs]);

  if (!isOpen) return null;

  const isEligible = connection?.eligibilityStatus === 'eligible';
  const hasSessionToken = Boolean(getInMemoryKeepToken());

  const verifyWithToken = async (token: string) => {
    setConnecting(true);
    setConnectError(null);
    try {
      setInMemoryKeepToken(token);
      const res = await api.connectKeep(token);
      onConnectionUpdated(res.connection);
      if (res.eligibility.eligible) {
        onToast(`Connected Google Keep (${res.eligibility.googleEmail})`);
      } else {
        setConnectError(res.eligibility.reason);
      }
    } catch (err: any) {
      clearInMemoryKeepToken();
      setConnectError(err?.message || 'Could not connect Google Keep.');
    } finally {
      setConnecting(false);
    }
  };

  const handleConnectGoogleAccount = async () => {
    setConnecting(true);
    setConnectError(null);
    try {
      const { accessToken } = await requestGoogleKeepAccess();
      await verifyWithToken(accessToken);
    } catch (err: any) {
      const msg = String(err?.message || '');
      const isConsumer =
        userEmail.toLowerCase().endsWith('@gmail.com') ||
        userEmail.toLowerCase().endsWith('@googlemail.com');
      if (
        msg.includes('invalid_scope') ||
        msg.includes('access_denied') ||
        msg.includes('admin_policy_enforced') ||
        isConsumer
      ) {
        setConnectError(
          `Google restricts the live Google Keep API to eligible Google Workspace Enterprise accounts${
            userEmail ? ` (${userEmail} appears to be a personal account or restricted OAuth app)` : ''
          }. You can still import all your Google Keep notes, checklists, labels, colors, and attachments right now using Google Takeout Backup.`
        );
      } else {
        setConnectError(msg || 'Google authorization cancelled or unavailable.');
      }
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    setPendingDisconnectConfirm(false);
    clearInMemoryKeepToken();
    try {
      await api.disconnectKeep();
      onConnectionUpdated(null, 0);
      setKeepSummary(null);
      onToast('Disconnected Google Keep');
    } catch (err: any) {
      onToast(err?.message || 'Failed to disconnect Google Keep');
    }
  };

  const handleUpdateSyncSetting = async (patch: {
    autoSyncEnabled?: boolean;
    syncFrequencyMinutes?: number;
    syncDirection?: SyncDirection;
  }) => {
    try {
      const res = await api.updateKeepSettings(patch);
      onConnectionUpdated(res.connection);
      onToast('Synchronization settings saved');
    } catch (err: any) {
      onToast(err?.message || 'Failed to update settings');
    }
  };

  const handleInspectKeep = async () => {
    const token = getInMemoryKeepToken();
    if (!token) {
      setConnectError('Connect your eligible Google Workspace account first to inspect Google Keep.');
      return;
    }
    setInspectingKeep(true);
    setKeepImportResult(null);
    try {
      const res = await api.inspectKeepNotes(token);
      setKeepSummary(res.summary);
      const nonDupes = res.summary.items.filter((i) => !i.alreadyImported).map((i) => i.externalName);
      setSelectedKeepIds(new Set(nonDupes));
    } catch (err: any) {
      onToast(err?.message || 'Failed to inspect Google Keep notes');
    } finally {
      setInspectingKeep(false);
    }
  };

  const handleImportKeep = async (allNew = false) => {
    const token = getInMemoryKeepToken();
    if (!token || !keepSummary) return;
    const names = allNew
      ? keepSummary.items.filter((i) => !i.alreadyImported).map((i) => i.externalName)
      : Array.from(selectedKeepIds);
    if (names.length === 0) {
      onToast('Select at least one note to import');
      return;
    }

    setImportingKeep(true);
    setKeepImportResult(null);
    setImportProgress({ current: 0, total: names.length });

    try {
      // Chunk imports in batches of 15 so user sees accurate live progress (X of Y)
      const CHUNK = 15;
      let totalImported = 0;
      let totalSkipped = 0;
      const allFailures: Array<{ externalName: string; title: string; error: string }> = [];

      for (let i = 0; i < names.length; i += CHUNK) {
        const batch = names.slice(i, i + CHUNK);
        const res = await api.importKeepNotes({
          googleAccessToken: token,
          selectedExternalNames: batch,
        });
        if (res.importedNotes.length > 0) {
          await onNotesImportedOrUpdated(res.importedNotes);
        }
        totalImported += res.importedNotes.length;
        totalSkipped += res.skippedDuplicates;
        allFailures.push(...res.failures);
        setImportProgress({ current: Math.min(i + batch.length, names.length), total: names.length });
      }

      setKeepImportResult({
        imported: totalImported,
        skipped: totalSkipped,
        failures: allFailures,
      });
      await handleInspectKeep();
      onToast(`Imported ${totalImported} Google Keep note(s)`);
    } catch (err: any) {
      onToast(err?.message || 'Google Keep import encountered an error');
    } finally {
      setImportingKeep(false);
    }
  };

  const executeSyncNow = async (direction: SyncDirection, confirmMutations: boolean) => {
    const token = getInMemoryKeepToken();
    if (!token) {
      onToast('Reconnect Google Keep session first to sync.');
      return;
    }
    setPendingSyncConfirm(null);
    setSyncingNow(true);
    try {
      const res = await api.syncKeepNow({
        googleAccessToken: token,
        direction,
        confirmMutations,
      });
      if (res.updatedLocalNotes.length > 0) {
        await onNotesImportedOrUpdated(res.updatedLocalNotes);
      }
      const statusRes = await api.getKeepStatus();
      onConnectionUpdated(statusRes.connection, statusRes.unresolvedConflictsCount);

      if (res.conflictsCreated.length > 0) {
        onToast(
          `Sync finished with ${res.conflictsCreated.length} conflict(s) needing review.`
        );
        setActiveTab('conflicts');
      } else {
        onToast(
          `Synced · Imported ${res.log.notesImported}, Pushed ${res.log.notesPushed}`
        );
      }
    } catch (err: any) {
      onToast(err?.message || 'Synchronization failed');
    } finally {
      setSyncingNow(false);
    }
  };

  const handleRequestSyncNow = () => {
    const dir = connection?.syncDirection || 'both';
    if (dir === 'both' || dir === 'app_to_keep') {
      setPendingSyncConfirm({
        direction: dir,
        pendingChangesCount: connection?.pendingChangesCount || 0,
      });
    } else {
      executeSyncNow(dir, false);
    }
  };

  const handleTakeoutFilePicked = async (file: File) => {
    setPreviewingTakeout(true);
    setTakeoutResult(null);
    setTakeoutParseErrors([]);
    try {
      const base64Data = await blobToBase64(file);
      setTakeoutFile({ filename: file.name, base64Data });
      const res = await api.previewTakeoutBackup(file.name, base64Data);
      setTakeoutSummary(res.summary);
      setTakeoutParseErrors(res.parseErrors || []);
      const nonDupes = res.summary.items.filter((i) => !i.alreadyImported).map((i) => i.externalName);
      setSelectedTakeoutIds(new Set(nonDupes));
    } catch (err: any) {
      onToast(err?.message || 'Failed to parse Google Takeout file');
    } finally {
      setPreviewingTakeout(false);
    }
  };

  const handleImportTakeout = async (allNew = false) => {
    if (!takeoutFile || !takeoutSummary) return;
    const names = allNew
      ? takeoutSummary.items.filter((i) => !i.alreadyImported).map((i) => i.externalName)
      : Array.from(selectedTakeoutIds);
    if (names.length === 0) {
      onToast('Select at least one note from backup to import');
      return;
    }

    setImportingTakeout(true);
    setTakeoutResult(null);
    try {
      const res = await api.importTakeoutBackup(takeoutFile.filename, takeoutFile.base64Data, names);
      if (res.importedNotes.length > 0) {
        await onNotesImportedOrUpdated(res.importedNotes);
      }
      setTakeoutResult({
        imported: res.importedNotes.length,
        skipped: res.skippedDuplicates,
        failures: res.failures || [],
      });
      const previewRefresh = await api.previewTakeoutBackup(takeoutFile.filename, takeoutFile.base64Data);
      setTakeoutSummary(previewRefresh.summary);
      onToast(`Imported ${res.importedNotes.length} note(s) from Google Takeout backup`);
    } catch (err: any) {
      onToast(err?.message || 'Takeout import failed');
    } finally {
      setImportingTakeout(false);
    }
  };

  const handleResolveConflict = async (conflictId: string, choice: 'local' | 'keep' | 'both') => {
    setResolvingId(conflictId);
    try {
      const res = await api.resolveKeepConflict(conflictId, choice);
      if (res.affectedNotes.length > 0) {
        await onNotesImportedOrUpdated(res.affectedNotes);
      }
      await loadConflicts();
      const statusRes = await api.getKeepStatus();
      onConnectionUpdated(statusRes.connection, statusRes.unresolvedConflictsCount);
      onToast('Conflict resolved cleanly');
    } catch (err: any) {
      onToast(err?.message || 'Could not resolve conflict');
    } finally {
      setResolvingId(null);
    }
  };

  const tabClass = (tab: KeepModalTab) =>
    `px-3.5 py-2 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap flex items-center gap-1.5 ${
      activeTab === tab
        ? 'bg-purple-600 text-white shadow-xs'
        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
    }`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-xs">
      <div className="w-full max-w-3xl max-h-[92vh] rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-orange-500/15 text-orange-600 dark:text-orange-400 flex items-center justify-center">
              <CloudCog className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display font-bold text-base sm:text-lg leading-tight">
                Connect Google Keep
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Official Keep API import, two-way synchronization &amp; Google Takeout backup
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Connect Google Keep"
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-5 py-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center gap-1.5 overflow-x-auto bg-slate-50/70 dark:bg-[#16181F]">
          <button type="button" onClick={() => setActiveTab('overview')} className={tabClass('overview')}>
            <Link2 className="w-3.5 h-3.5" />
            Connection &amp; Sync
          </button>
          <button type="button" onClick={() => setActiveTab('import')} className={tabClass('import')}>
            <Sparkles className="w-3.5 h-3.5" />
            Import Keep Notes
          </button>
          <button type="button" onClick={() => setActiveTab('takeout')} className={tabClass('takeout')}>
            <FileArchive className="w-3.5 h-3.5" />
            Import Keep Backup
          </button>
          <button type="button" onClick={() => setActiveTab('conflicts')} className={tabClass('conflicts')}>
            <AlertTriangle className="w-3.5 h-3.5" />
            Conflicts
            {unresolvedConflictsCount > 0 && (
              <span className="ml-0.5 px-1.5 py-0.5 text-[10px] font-bold rounded-full bg-orange-500 text-white">
                {unresolvedConflictsCount}
              </span>
            )}
          </button>
          <button type="button" onClick={() => setActiveTab('activity')} className={tabClass('activity')}>
            <History className="w-3.5 h-3.5" />
            Sync History
          </button>
        </div>

        {/* Tab Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {activeTab === 'overview' && (
            <>
              {/* Overview Explanation Card */}
              <div className="rounded-xl border border-purple-200/80 dark:border-purple-900/60 bg-purple-50/70 dark:bg-purple-950/20 p-4 space-y-2">
                <h3 className="text-sm font-semibold text-purple-950 dark:text-purple-100">
                  How Google Keep Integration Works
                </h3>
                <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                  Connect an eligible Google Workspace account using official Google Keep authorization
                  to import text notes, checklists, and attachments, and enable automatic polling-based
                  synchronization between Google Keep and Tonygists Keep. Personal{' '}
                  <span className="font-mono">@gmail.com</span> accounts can migrate anytime via the{' '}
                  <strong>Import Keep Backup (Google Takeout)</strong> tab.
                </p>
              </div>

              {/* Connection Status Card */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                        Account Status:
                      </span>
                      {isEligible && hasSessionToken ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Connected ({connection?.googleEmail})
                        </span>
                      ) : isEligible && !hasSessionToken ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-600 dark:text-amber-400">
                          <Clock className="w-3.5 h-3.5" />
                          Reconnect session needed ({connection?.googleEmail})
                        </span>
                      ) : connection?.eligibilityStatus === 'ineligible_personal' ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-600 dark:text-amber-400">
                          <ShieldAlert className="w-3.5 h-3.5" />
                          Workspace Enterprise Account Required ({connection.googleEmail})
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 dark:text-slate-400">
                          Not connected
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap gap-x-4 gap-y-1">
                      <span>
                        Last sync:{' '}
                        {connection?.lastSyncAt
                          ? new Date(connection.lastSyncAt).toLocaleString()
                          : 'Never'}
                      </span>
                      <span>Tracked mappings: {mappedNotesCount}</span>
                      <span>Pending outbound: {connection?.pendingChangesCount || 0}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={connecting}
                      onClick={handleConnectGoogleAccount}
                      className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-60 text-white text-xs font-semibold shadow-xs flex items-center gap-1.5"
                    >
                      <Link2 className="w-3.5 h-3.5" />
                      {connecting
                        ? 'Authorizing...'
                        : isEligible && hasSessionToken
                          ? 'Refresh Google Authorization'
                          : 'Connect Google Account'}
                    </button>

                    {connection && (
                      <button
                        type="button"
                        onClick={() => setPendingDisconnectConfirm(true)}
                        className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-semibold text-red-600 dark:text-red-400 flex items-center gap-1.5"
                      >
                        <Link2Off className="w-3.5 h-3.5" />
                        Disconnect
                      </button>
                    )}
                  </div>
                </div>

                {(connectError || connection?.lastError) && (
                  <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 p-3.5 text-xs text-amber-900 dark:text-amber-200 space-y-2">
                    <div className="font-semibold flex items-center gap-1.5">
                      <ShieldAlert className="w-4 h-4 shrink-0" />
                      Google Keep API Eligibility Notice
                    </div>
                    <p>{connectError || connection?.lastError}</p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setActiveTab('takeout')}
                        className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold"
                      >
                        Import Google Keep Backup (Takeout)
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowEnterpriseTokenBox((v) => !v)}
                        className="px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 font-medium"
                      >
                        Use Workspace Access Token
                      </button>
                    </div>
                  </div>
                )}

                {showEnterpriseTokenBox && (
                  <div className="rounded-xl bg-slate-50 dark:bg-[#16181F] border border-slate-200 dark:border-slate-800 p-3.5 space-y-2">
                    <label className="block text-xs font-semibold">
                      Google Workspace Bearer Access Token (stored in memory only for this session)
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="password"
                        value={manualWorkspaceToken}
                        onChange={(e) => setManualWorkspaceToken(e.target.value)}
                        placeholder="Paste authorized Workspace ya29... access token"
                        className="flex-1 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1C1E26] text-xs font-mono"
                      />
                      <button
                        type="button"
                        disabled={!manualWorkspaceToken.trim() || connecting}
                        onClick={() => verifyWithToken(manualWorkspaceToken.trim())}
                        className="px-3.5 py-2 rounded-lg bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white text-xs font-semibold"
                      >
                        Verify Token
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Synchronization Preferences */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                <div className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-semibold">Automatic Synchronization</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Periodically poll Google Keep for changes when an eligible Workspace session is active
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    disabled={!isEligible}
                    checked={Boolean(connection?.autoSyncEnabled)}
                    onChange={(e) => handleUpdateSyncSetting({ autoSyncEnabled: e.target.checked })}
                    className="w-4 h-4 accent-orange-500 disabled:opacity-40"
                  />
                </div>

                <div className="p-4 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium">Sync Direction</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Google Keep API v1 supports reading, creating, and deleting Keep notes (no PATCH update endpoint).
                    </div>
                  </div>
                  <select
                    disabled={!connection}
                    value={connection?.syncDirection || 'both'}
                    onChange={(e) =>
                      handleUpdateSyncSetting({ syncDirection: e.target.value as SyncDirection })
                    }
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1C1E26] text-xs"
                  >
                    <option value="both">Two-way (Keep ↔ Tonygists Keep)</option>
                    <option value="keep_to_app">Google Keep → Tonygists Keep</option>
                    <option value="app_to_keep">Tonygists Keep → Google Keep</option>
                  </select>
                </div>

                <div className="p-4 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium">Sync Frequency</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Polling interval for background &amp; Cloudflare Cron maintenance
                    </div>
                  </div>
                  <select
                    disabled={!connection}
                    value={connection?.syncFrequencyMinutes || 15}
                    onChange={(e) =>
                      handleUpdateSyncSetting({ syncFrequencyMinutes: Number(e.target.value) })
                    }
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1C1E26] text-xs"
                  >
                    <option value={5}>Every 5 minutes</option>
                    <option value={15}>Every 15 minutes</option>
                    <option value={30}>Every 30 minutes</option>
                    <option value={60}>Every 60 minutes</option>
                  </select>
                </div>

                <div className="p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                    <ArrowLeftRight className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                    <span>Run manual comparison &amp; two-way sync</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!isEligible || !hasSessionToken || syncingNow}
                      onClick={handleRequestSyncNow}
                      className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${syncingNow ? 'animate-spin' : ''}`} />
                      {syncingNow ? 'Syncing...' : 'Sync Now'}
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}

          {activeTab === 'import' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold">Inspect &amp; Import Google Keep Notes</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Preview notes before importing and prevent duplicates using saved Keep resource IDs.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!isEligible || !hasSessionToken || inspectingKeep}
                  onClick={handleInspectKeep}
                  className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${inspectingKeep ? 'animate-spin' : ''}`} />
                  {inspectingKeep ? 'Scanning Keep...' : 'Scan Google Keep Notes'}
                </button>
              </div>

              {(!isEligible || !hasSessionToken) && (
                <div className="rounded-xl bg-slate-100 dark:bg-[#16181F] p-4 text-xs text-slate-600 dark:text-slate-300 flex flex-wrap items-center justify-between gap-3">
                  <span>
                    Connect an eligible Google Workspace account on the Connection tab first, or use
                    Google Takeout Backup for any Google account.
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveTab('takeout')}
                    className="px-3 py-1.5 rounded-lg bg-orange-500 text-white font-semibold"
                  >
                    Open Takeout Import
                  </button>
                </div>
              )}

              {keepSummary && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                    {[
                      { label: 'Total Found', val: keepSummary.totalFound },
                      { label: 'Text Notes', val: keepSummary.textNotes },
                      { label: 'Checklists', val: keepSummary.checklistNotes },
                      { label: 'Attachments', val: keepSummary.attachmentsCount },
                      { label: 'Already Imported', val: keepSummary.alreadyImportedCount },
                    ].map((stat) => (
                      <div
                        key={stat.label}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 text-center"
                      >
                        <div className="text-lg font-bold tabular-nums">{stat.val}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {stat.label}
                        </div>
                      </div>
                    ))}
                  </div>

                  {importProgress && importingKeep && (
                    <div className="rounded-xl border border-purple-200 dark:border-purple-800 bg-purple-50/70 dark:bg-purple-950/30 p-3 space-y-1.5">
                      <div className="flex justify-between text-xs font-semibold">
                        <span>Importing notes...</span>
                        <span>
                          Importing {importProgress.current} of {importProgress.total}
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-purple-200 dark:bg-purple-900 overflow-hidden">
                        <div
                          className="h-full bg-orange-500 transition-all"
                          style={{
                            width: `${Math.round((importProgress.current / Math.max(1, importProgress.total)) * 100)}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {keepImportResult && (
                    <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 p-3 text-xs space-y-1">
                      <div className="font-semibold text-emerald-800 dark:text-emerald-300">
                        Import Complete: {keepImportResult.imported} imported ·{' '}
                        {keepImportResult.skipped} skipped as duplicates ·{' '}
                        {keepImportResult.failures.length} failed
                      </div>
                      {keepImportResult.failures.map((f, i) => (
                        <div key={i} className="text-red-600 dark:text-red-400">
                          {f.title}: {f.error}
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {selectedKeepIds.size} selected for import
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={importingKeep || selectedKeepIds.size === 0}
                        onClick={() => handleImportKeep(false)}
                        className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-xs font-semibold"
                      >
                        Import Selected ({selectedKeepIds.size})
                      </button>
                      <button
                        type="button"
                        disabled={
                          importingKeep ||
                          keepSummary.totalFound === keepSummary.alreadyImportedCount
                        }
                        onClick={() => handleImportKeep(true)}
                        className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white text-xs font-semibold"
                      >
                        Import All New ({keepSummary.totalFound - keepSummary.alreadyImportedCount})
                      </button>
                    </div>
                  </div>

                  <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                    {keepSummary.items.map((item) => {
                      const checked = selectedKeepIds.has(item.externalName);
                      return (
                        <label
                          key={item.externalName}
                          className="flex items-start gap-3 p-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            disabled={item.alreadyImported}
                            checked={checked}
                            onChange={() => {
                              setSelectedKeepIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(item.externalName)) next.delete(item.externalName);
                                else next.add(item.externalName);
                                return next;
                              });
                            }}
                            className="mt-1 accent-orange-500"
                          />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold truncate">{item.title}</span>
                              {item.isChecklist && (
                                <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-900/50 text-purple-800 dark:text-purple-200">
                                  Checklist ({item.checklistCount})
                                </span>
                              )}
                              {item.attachmentCount > 0 && (
                                <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                                  {item.attachmentCount} file(s)
                                </span>
                              )}
                              {item.alreadyImported && (
                                <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                                  Already imported
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                              {item.previewText || '(Empty note)'}
                            </p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          {activeTab === 'takeout' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#16181F] p-4 space-y-2">
                <h3 className="text-sm font-semibold">
                  Import Google Keep Backup (Google Takeout)
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  Works for <strong>all Google accounts</strong> (including personal{' '}
                  <span className="font-mono">@gmail.com</span>). Export your notes from{' '}
                  <strong>takeout.google.com</strong> (select <em>Keep</em>) and upload the{' '}
                  <span className="font-mono">.zip</span> archive or individual{' '}
                  <span className="font-mono">.json</span> note file below. Preserves titles, note
                  text, checked/unchecked checklists, labels, colors, pins, archives, timestamps,
                  and attached media. Note: Takeout is a one-time or manual backup import (not
                  live background sync).
                </p>
              </div>

              <div className="rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-700 p-6 text-center space-y-3">
                <input
                  ref={takeoutInputRef}
                  type="file"
                  accept=".zip,.json,application/zip,application/json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleTakeoutFilePicked(f);
                  }}
                />
                <div className="w-11 h-11 rounded-xl bg-orange-500/15 text-orange-600 dark:text-orange-400 mx-auto flex items-center justify-center">
                  <Upload className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-sm font-semibold">
                    {takeoutFile ? takeoutFile.filename : 'Upload Google Takeout Archive (.zip or .json)'}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Files are previewed before import and deduplicated automatically
                  </div>
                </div>
                <button
                  type="button"
                  disabled={previewingTakeout}
                  onClick={() => takeoutInputRef.current?.click()}
                  className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white text-xs font-semibold"
                >
                  {previewingTakeout ? 'Inspecting Backup...' : 'Choose Takeout File'}
                </button>
              </div>

              {takeoutParseErrors.length > 0 && (
                <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200">
                  Skipped {takeoutParseErrors.length} unrecognized file(s) inside archive.
                </div>
              )}

              {takeoutSummary && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                    {[
                      { label: 'Total Found', val: takeoutSummary.totalFound },
                      { label: 'Text Notes', val: takeoutSummary.textNotes },
                      { label: 'Checklists', val: takeoutSummary.checklistNotes },
                      { label: 'Attachments', val: takeoutSummary.attachmentsCount },
                      { label: 'Already Imported', val: takeoutSummary.alreadyImportedCount },
                    ].map((stat) => (
                      <div
                        key={stat.label}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 text-center"
                      >
                        <div className="text-lg font-bold tabular-nums">{stat.val}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {stat.label}
                        </div>
                      </div>
                    ))}
                  </div>

                  {takeoutResult && (
                    <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 p-3 text-xs space-y-1">
                      <div className="font-semibold text-emerald-800 dark:text-emerald-300">
                        Backup Import Finished: {takeoutResult.imported} imported ·{' '}
                        {takeoutResult.skipped} duplicates skipped ·{' '}
                        {takeoutResult.failures.length} failed
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {selectedTakeoutIds.size} selected
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={importingTakeout || selectedTakeoutIds.size === 0}
                        onClick={() => handleImportTakeout(false)}
                        className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-xs font-semibold"
                      >
                        {importingTakeout ? 'Importing...' : `Import Selected (${selectedTakeoutIds.size})`}
                      </button>
                      <button
                        type="button"
                        disabled={
                          importingTakeout ||
                          takeoutSummary.totalFound === takeoutSummary.alreadyImportedCount
                        }
                        onClick={() => handleImportTakeout(true)}
                        className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white text-xs font-semibold"
                      >
                        Import All New ({takeoutSummary.totalFound - takeoutSummary.alreadyImportedCount})
                      </button>
                    </div>
                  </div>

                  <div className="max-h-64 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                    {takeoutSummary.items.map((item) => {
                      const checked = selectedTakeoutIds.has(item.externalName);
                      return (
                        <label
                          key={item.externalName}
                          className="flex items-start gap-3 p-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            disabled={item.alreadyImported}
                            checked={checked}
                            onChange={() => {
                              setSelectedTakeoutIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(item.externalName)) next.delete(item.externalName);
                                else next.add(item.externalName);
                                return next;
                              });
                            }}
                            className="mt-1 accent-orange-500"
                          />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold truncate">{item.title}</span>
                              {item.isChecklist && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-900/50 text-purple-800 dark:text-purple-200">
                                  Checklist ({item.checklistCount})
                                </span>
                              )}
                              {item.attachmentCount > 0 && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                                  {item.attachmentCount} attachment(s)
                                </span>
                              )}
                              {item.alreadyImported && (
                                <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                                  Already imported
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                              {item.previewText || '(Empty note)'}
                            </p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          {activeTab === 'conflicts' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold">Synchronization Conflicts</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    When the same note changes independently in both Google Keep and Tonygists Keep,
                    both versions are preserved so you can choose cleanly.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={loadConflicts}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold"
                >
                  Refresh
                </button>
              </div>

              {loadingConflicts ? (
                <div className="text-xs text-slate-500 py-8 text-center">Loading conflicts...</div>
              ) : conflicts.length === 0 ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-8 text-center space-y-2">
                  <ArchiveRestore className="w-8 h-8 text-emerald-500 mx-auto" />
                  <div className="text-sm font-semibold">No synchronization conflicts</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    All synchronized notes are cleanly aligned.
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {conflicts.map((c) => (
                    <div
                      key={c.id}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-sm font-bold">{c.title || 'Untitled note'}</div>
                          <div className="text-[11px] font-mono text-slate-400">
                            {c.externalKeepName}
                          </div>
                        </div>
                        <span
                          className={`text-xs font-semibold ${
                            c.status === 'unresolved'
                              ? 'text-orange-600 dark:text-orange-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          {c.status === 'unresolved' ? 'Needs review' : c.resolutionNote}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                        <div className="rounded-xl bg-slate-50 dark:bg-[#16181F] border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
                          <div className="font-semibold text-purple-700 dark:text-purple-300">
                            Tonygists Keep Version
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Updated {new Date(c.localUpdatedAt).toLocaleString()}
                          </div>
                          <div className="font-semibold">{c.localSnapshot.title || '(No title)'}</div>
                          <p className="text-slate-600 dark:text-slate-300 whitespace-pre-wrap max-h-28 overflow-y-auto">
                            {c.localSnapshot.content ||
                              (c.localSnapshot.checklist?.length
                                ? `${c.localSnapshot.checklist.length} checklist items`
                                : '(Empty body)')}
                          </p>
                        </div>

                        <div className="rounded-xl bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-900/50 p-3 space-y-1.5">
                          <div className="font-semibold text-amber-800 dark:text-amber-300">
                            Google Keep Version
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Updated {new Date(c.remoteUpdatedAt).toLocaleString()}
                          </div>
                          <div className="font-semibold">{c.remoteSnapshot.title || '(No title)'}</div>
                          <p className="text-slate-600 dark:text-slate-300 whitespace-pre-wrap max-h-28 overflow-y-auto">
                            {c.remoteSnapshot.content ||
                              (c.remoteSnapshot.checklist?.length
                                ? `${c.remoteSnapshot.checklist.length} checklist items`
                                : '(Empty body)')}
                          </p>
                        </div>
                      </div>

                      {c.status === 'unresolved' && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          <button
                            type="button"
                            disabled={resolvingId === c.id}
                            onClick={() => handleResolveConflict(c.id, 'local')}
                            className="px-3.5 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-700 text-white text-xs font-semibold"
                          >
                            Keep Tonygists Keep
                          </button>
                          <button
                            type="button"
                            disabled={resolvingId === c.id}
                            onClick={() => handleResolveConflict(c.id, 'keep')}
                            className="px-3.5 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold"
                          >
                            Keep Google Keep
                          </button>
                          <button
                            type="button"
                            disabled={resolvingId === c.id}
                            onClick={() => handleResolveConflict(c.id, 'both')}
                            className="px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold"
                          >
                            Keep Both Copies
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'activity' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">Synchronization &amp; Import History</h3>
                <button
                  type="button"
                  onClick={loadLogs}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold"
                >
                  Refresh
                </button>
              </div>

              {loadingLogs ? (
                <div className="text-xs text-slate-500 py-8 text-center">Loading activity...</div>
              ) : syncLogs.length === 0 && importHistory.length === 0 ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-8 text-center text-xs text-slate-500">
                  No synchronization or import events recorded yet.
                </div>
              ) : (
                <div className="space-y-3">
                  {importHistory.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                        Import Batches
                      </h4>
                      <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                        {importHistory.map((h) => (
                          <div key={h.id} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div>
                              <div className="font-semibold">
                                {h.source === 'google_takeout' ? 'Takeout Backup' : 'Google Keep API'} ·{' '}
                                {h.filename}
                              </div>
                              <div className="text-slate-500 dark:text-slate-400">
                                Found {h.totalFound} · Imported {h.importedCount} · Skipped{' '}
                                {h.skippedDuplicates} · Failed {h.failedCount}
                              </div>
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {new Date(h.createdAt).toLocaleString()}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {syncLogs.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                        Sync Activity Log
                      </h4>
                      <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                        {syncLogs.map((log) => (
                          <div key={log.id} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div>
                              <div className="font-semibold">
                                {log.action} ({log.direction}) —{' '}
                                <span
                                  className={
                                    log.status === 'success'
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : log.status === 'partial'
                                        ? 'text-amber-600 dark:text-amber-400'
                                        : 'text-red-600 dark:text-red-400'
                                  }
                                >
                                  {log.status}
                                </span>
                              </div>
                              <div className="text-slate-500 dark:text-slate-400">
                                Processed {log.notesProcessed} · Imported {log.notesImported} · Pushed{' '}
                                {log.notesPushed} · Conflicts {log.conflictsDetected}
                                {log.details?.error ? ` · ${log.details.error}` : ''}
                              </div>
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {new Date(log.startedAt).toLocaleString()}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Explicit Confirmation Modal for Outbound Google Keep API Mutations */}
      {pendingSyncConfirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 p-5 shadow-2xl space-y-4">
            <h3 className="font-display font-bold text-base">
              Confirm Google Keep Synchronization
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              This will run <strong>{pendingSyncConfirm.direction}</strong> synchronization and may
              create or delete notes inside your connected Google Keep account (
              {pendingSyncConfirm.pendingChangesCount} queued outbound change(s)). Existing notes
              changed in both places will be saved as conflicts rather than overwritten.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingSyncConfirm(null)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => executeSyncNow(pendingSyncConfirm.direction, true)}
                className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold"
              >
                Confirm &amp; Sync
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Confirmation Modal for Disconnecting Google Keep */}
      {pendingDisconnectConfirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 p-5 shadow-2xl space-y-4">
            <h3 className="font-display font-bold text-base">Disconnect Google Keep?</h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              This turns off automatic synchronization and clears the active Google Keep connection.
              Your imported notes in Tonygists Keep will remain untouched.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDisconnectConfirm(false)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDisconnect}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
              >
                Disconnect Google Keep
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
