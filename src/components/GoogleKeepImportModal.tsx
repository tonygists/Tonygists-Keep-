import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  CheckSquare,
  DownloadCloud,
  ExternalLink,
  FileArchive,
  Image as ImageIcon,
  Loader2,
  Mic,
  Pin,
  RefreshCw,
  ShieldCheck,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  authorizeGoogleKeepForUser,
  clearGoogleKeepAuthCache,
  deleteImportedKeepNotes,
  fetchAllGoogleKeepApiNotes,
  getCachedGoogleKeepAuth,
  importParsedKeepNotes,
  isConsumerGmailAddress,
  parseGoogleKeepTakeoutFiles,
  type GoogleKeepAuthResult,
  type KeepImportProgress,
  type KeepImportResult,
  type ParsedKeepNote,
} from '../lib/googleKeepImport';
import { normalizeHexColor } from '../lib/colors';
import type { Note } from '../types';

interface GoogleKeepImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: {
    uid: string;
    email: string;
    name: string;
  };
  notes: Note[];
  existingLabels: string[];
  onAddLabels: (newLabels: string[]) => Promise<void>;
  onRegisterFallback?: (primary: string, fallback: string) => void;
  onShowToast: (msg: string) => void;
  initialTab?: 'import' | 'manage';
}

type ConfirmDeleteMode =
  | { kind: 'selected'; targets: Note[] }
  | { kind: 'all'; targets: Note[] }
  | null;

export const GoogleKeepImportModal: React.FC<GoogleKeepImportModalProps> = ({
  isOpen,
  onClose,
  user,
  notes,
  existingLabels,
  onAddLabels,
  onRegisterFallback,
  onShowToast,
  initialTab = 'import',
}) => {
  const [activeTab, setActiveTab] = useState<'import' | 'manage'>(initialTab);
  const [importSourceMode, setImportSourceMode] = useState<'google_account' | 'takeout'>(
    'google_account'
  );

  // Google Account authorization state (access token stays strictly in memory)
  const [authLoading, setAuthLoading] = useState(false);
  const [authResult, setAuthResult] = useState<GoogleKeepAuthResult | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [connectedEmail, setConnectedEmail] = useState<string | null>(null);
  const [hasKeepScope, setHasKeepScope] = useState(false);
  const [isConsumerGmail, setIsConsumerGmail] = useState<boolean>(() =>
    isConsumerGmailAddress(user.email)
  );
  const [scopeError, setScopeError] = useState<{ title: string; message: string } | null>(null);

  // Fetched / parsed notes preview before or during import
  const [fetchingNotes, setFetchingNotes] = useState(false);
  const [fetchedCount, setFetchedCount] = useState(0);
  const [parsedNotes, setParsedNotes] = useState<ParsedKeepNote[] | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [selectedTakeoutLabel, setSelectedTakeoutLabel] = useState<string | null>(null);

  // Import execution progress & result
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<KeepImportProgress | null>(null);
  const [importResult, setImportResult] = useState<KeepImportResult | null>(null);

  // Manage & Delete Imported Notes state
  const [selectedImportedIds, setSelectedImportedIds] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState<ConfirmDeleteMode>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteBanner, setDeleteBanner] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const importedNotes = useMemo(
    () =>
      notes
        .filter((n) => n.userId === user.uid && n.importSource === 'google_keep')
        .sort((a, b) => (b.importedAt || b.updatedAt) - (a.importedAt || a.updatedAt)),
    [notes, user.uid]
  );

  const existingKeepIds = useMemo(() => {
    const set = new Set<string>();
    for (const n of importedNotes) {
      if (n.externalKeepId) set.add(n.externalKeepId);
    }
    return set;
  }, [importedNotes]);

  const previewStats = useMemo(() => {
    if (!parsedNotes) return null;
    let duplicates = 0;
    let checklists = 0;
    let attachments = 0;
    const seen = new Set<string>();
    for (const item of parsedNotes) {
      if (existingKeepIds.has(item.externalKeepId) || seen.has(item.externalKeepId)) {
        duplicates++;
      } else {
        seen.add(item.externalKeepId);
      }
      if (item.checklist.length > 0) checklists++;
      attachments += item.attachments.length;
    }
    return {
      total: parsedNotes.length,
      newCount: Math.max(0, parsedNotes.length - duplicates),
      duplicates,
      checklists,
      attachments,
    };
  }, [parsedNotes, existingKeepIds]);

  useEffect(() => {
    if (!isOpen) return;
    setActiveTab(initialTab);
    setDeleteBanner(null);
    setScopeError(null);
    const cached = getCachedGoogleKeepAuth(user.uid);
    if (cached.accessToken && cached.email && !cached.isExpired) {
      const consumerAccount =
        cached.isConsumerGmail || isConsumerGmailAddress(cached.email);
      setAccessToken(cached.accessToken);
      setConnectedEmail(cached.email);
      setHasKeepScope(cached.hasKeepScope);
      setIsConsumerGmail(consumerAccount);
      if (!cached.hasKeepScope && !consumerAccount) {
        setScopeError({
          title: 'Google Keep permission required',
          message:
            'Your Google account is connected, but it has not granted the permissions needed to import your notes. Please reconnect Google Keep to authorize note access.',
        });
      }
    } else {
      setAccessToken(null);
      setConnectedEmail(null);
      setHasKeepScope(false);
      setIsConsumerGmail(isConsumerGmailAddress(user.email));
    }
  }, [isOpen, initialTab, user.uid, user.email]);

  // Keep selectedImportedIds pruned to currently existing imported notes
  useEffect(() => {
    const validIds = new Set(importedNotes.map((n) => n.id));
    setSelectedImportedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [importedNotes]);

  if (!isOpen) return null;

  const handleConnectGoogleKeep = async (options?: {
    forceConsent?: boolean;
    autoFetch?: boolean;
  }) => {
    setAuthLoading(true);
    setParseError(null);
    setScopeError(null);
    setImportResult(null);
    try {
      const res = await authorizeGoogleKeepForUser(user.email, {
        forceConsent: options?.forceConsent,
        requestKeepScope: true,
      });
      setAuthResult(res);
      if (res.ok && res.accessToken) {
        const consumerAccount = Boolean(
          res.isConsumerGmail || isConsumerGmailAddress(res.authorizedEmail || user.email)
        );
        setAccessToken(res.accessToken);
        setConnectedEmail(res.authorizedEmail || user.email);
        setHasKeepScope(Boolean(res.hasKeepScope));
        setIsConsumerGmail(consumerAccount);

        if (!res.hasKeepScope) {
          if (consumerAccount) {
            setScopeError(null);
            onShowToast('Google account verified! Use Google Takeout below to import your notes.');
          } else {
            setScopeError({
              title: res.title || 'Google Keep permission required',
              message:
                res.error ||
                'Your Google account is connected, but it has not granted the permissions needed to import your notes. Please reconnect Google Keep to authorize note access.',
            });
            onShowToast('Google Keep permission is missing. Please reconnect to authorize.');
          }
        } else {
          setScopeError(null);
          onShowToast('Google Keep account connected and verified.');
          if (options?.autoFetch) {
            await handleFetchFromKeepApi(res.accessToken);
          }
        }
      } else {
        setAccessToken(null);
        setConnectedEmail(null);
        setHasKeepScope(false);
      }
    } finally {
      setAuthLoading(false);
    }
  };

  const handleReconnectGoogleKeep = async () => {
    await handleConnectGoogleKeep({ forceConsent: true, autoFetch: true });
  };

  const handleDisconnectGoogleKeep = () => {
    clearGoogleKeepAuthCache();
    setAccessToken(null);
    setConnectedEmail(null);
    setHasKeepScope(false);
    setIsConsumerGmail(isConsumerGmailAddress(user.email));
    setScopeError(null);
    setAuthResult(null);
    setParsedNotes(null);
    setImportResult(null);
    onShowToast('Disconnected from Google Keep.');
  };

  const handleFetchFromKeepApi = async (overrideToken?: string) => {
    const token = overrideToken || accessToken;
    if (!token) return;

    if (!overrideToken && !hasKeepScope) {
      setScopeError({
        title: 'Google Keep permission required',
        message:
          'Your Google account is connected, but it has not granted the permissions needed to import your notes. Please reconnect Google Keep to authorize note access.',
      });
      return;
    }

    setFetchingNotes(true);
    setFetchedCount(0);
    setParseError(null);
    setImportResult(null);
    try {
      const list = await fetchAllGoogleKeepApiNotes(token, (c) => setFetchedCount(c));
      setParsedNotes(list);
      setScopeError(null);
      if (list.length === 0) {
        setParseError('No Google Keep notes were found in this account.');
      }
    } catch (err: any) {
      if (
        err?.isInsufficientScope ||
        (err?.status === 403 &&
          String(err?.message || '').toLowerCase().includes('insufficient'))
      ) {
        setHasKeepScope(false);
        setScopeError({
          title: 'Google Keep permission required',
          message:
            'Your Google account is connected, but it has not granted the permissions needed to import your notes. Please reconnect Google Keep to authorize note access.',
        });
      } else if (err?.isExpired || err?.status === 401) {
        setAccessToken(null);
        setConnectedEmail(null);
        setHasKeepScope(false);
        setParseError('Your Google authorization has expired. Please reconnect Google Keep.');
      } else {
        setParseError(err?.message || 'Unable to retrieve notes from Google Keep.');
      }
    } finally {
      setFetchingNotes(false);
    }
  };

  const handleTakeoutFilesSelected = async (files: File[]) => {
    if (files.length === 0) return;
    setFetchingNotes(true);
    setParseError(null);
    setImportResult(null);
    setSelectedTakeoutLabel(
      files.length === 1 ? files[0].name : `${files.length} files selected`
    );
    try {
      const list = await parseGoogleKeepTakeoutFiles(files);
      setParsedNotes(list);
      if (list.length === 0) {
        setParseError(
          'No Google Keep notes were found in the selected file(s). Please upload your Google Takeout Keep .zip archive or Keep .json note files.'
        );
      }
    } catch (err: any) {
      setParseError(err?.message || 'Failed to read Google Takeout export.');
      setParsedNotes(null);
    } finally {
      setFetchingNotes(false);
    }
  };

  const handleRunImport = async () => {
    if (!parsedNotes || parsedNotes.length === 0 || importing) return;
    setImporting(true);
    setImportResult(null);
    setParseError(null);
    setImportProgress({
      phase: 'importing',
      current: 0,
      total: parsedNotes.length,
      importedCount: 0,
      skippedDuplicates: 0,
      failedCount: 0,
      currentTitle: 'Preparing import...',
    });

    try {
      const result = await importParsedKeepNotes({
        uid: user.uid,
        userEmail: connectedEmail || user.email,
        parsedNotes,
        existingNotes: notes,
        onProgress: (p) => setImportProgress(p),
        onRegisterFallback,
      });

      const missingLabels = result.discoveredLabels.filter(
        (l: string) => !existingLabels.includes(l)
      );
      if (missingLabels.length > 0) {
        await onAddLabels(missingLabels).catch(() => {});
      }

      setImportResult(result);
      if (result.importedCount > 0) {
        onShowToast(
          `Imported ${result.importedCount} Google Keep ${
            result.importedCount === 1 ? 'note' : 'notes'
          }!`
        );
      } else if (result.skippedDuplicates > 0) {
        onShowToast('All notes from this Google Keep export were already imported.');
      }
    } catch (err: any) {
      setParseError(err?.message || 'Import failed unexpectedly.');
    } finally {
      setImporting(false);
    }
  };

  const toggleSelectImported = (id: string) => {
    setSelectedImportedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllImported = () => {
    if (selectedImportedIds.size === importedNotes.length) {
      setSelectedImportedIds(new Set());
    } else {
      setSelectedImportedIds(new Set(importedNotes.map((n) => n.id)));
    }
  };

  const handleExecuteConfirmedDelete = async () => {
    if (!confirmDelete || deleting) return;
    setDeleting(true);
    setDeleteBanner(null);
    try {
      const deletedCount = await deleteImportedKeepNotes(user.uid, confirmDelete.targets);
      setSelectedImportedIds((prev) => {
        const next = new Set(prev);
        for (const t of confirmDelete.targets) next.delete(t.id);
        return next;
      });
      setConfirmDelete(null);
      const msg = `Deleted ${deletedCount} imported Google Keep ${
        deletedCount === 1 ? 'note' : 'notes'
      } from Tonygists Keep. Original Google Keep notes were not affected.`;
      setDeleteBanner(msg);
      onShowToast(
        `Deleted ${deletedCount} imported ${deletedCount === 1 ? 'note' : 'notes'}`
      );
    } catch (err: any) {
      setDeleteBanner(err?.message || 'Failed to delete imported notes.');
      setConfirmDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-xs"
      onClick={() => {
        if (!importing && !deleting) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="google-keep-import-title"
        className="w-full max-w-2xl max-h-[92vh] rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl flex flex-col overflow-hidden relative"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <DownloadCloud className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="google-keep-import-title"
                className="font-display font-semibold text-base sm:text-lg truncate"
              >
                Import from Google Keep
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Signed in as <span className="font-medium text-slate-700 dark:text-slate-200">{user.email}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={importing || deleting}
            onClick={onClose}
            aria-label="Close Google Keep import"
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-5 pt-3 border-b border-slate-100 dark:border-slate-800 flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('import')}
            className={`px-3.5 py-2 text-xs sm:text-sm font-semibold border-b-2 transition-colors ${
              activeTab === 'import'
                ? 'border-orange-500 text-orange-600 dark:text-orange-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            Import Notes
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('manage')}
            className={`px-3.5 py-2 text-xs sm:text-sm font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === 'manage'
                ? 'border-orange-500 text-orange-600 dark:text-orange-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <span>Manage Imported</span>
            <span className="px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[11px] tabular-nums">
              {importedNotes.length}
            </span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {activeTab === 'import' ? (
            <>
              {/* Source Switcher */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setImportSourceMode('google_account');
                    setParseError(null);
                  }}
                  className={`p-3 rounded-xl border text-left transition-all ${
                    importSourceMode === 'google_account'
                      ? 'border-purple-500 bg-purple-50/70 dark:bg-purple-950/30'
                      : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Connect Google Account
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Authorize Google Keep access (Google Workspace accounts)
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setImportSourceMode('takeout');
                    setParseError(null);
                  }}
                  className={`p-3 rounded-xl border text-left transition-all ${
                    importSourceMode === 'takeout'
                      ? 'border-orange-500 bg-orange-50/70 dark:bg-orange-950/30'
                      : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Google Takeout Export (.zip / .json)
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Works for all @gmail.com &amp; Workspace Keep exports
                  </div>
                </button>
              </div>

              {importSourceMode === 'google_account' ? (
                <section className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <h3 className="text-sm font-semibold">
                        1. Google Keep Account Matching &amp; Authorization
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {isConsumerGmailAddress(user.email)
                          ? `Verify your matching Gmail account (${user.email}) with Google Sign-In. Because Google limits direct Keep REST API access to Google Workspace Enterprise accounts, personal @gmail.com accounts import notes via Google Takeout.`
                          : `Signing into Tonygists Keep does not automatically grant access to Google Keep. Authorize with your matching Google Workspace account (${user.email}) to check for and retrieve your Google Keep notes.`}
                      </p>
                    </div>
                  </div>

                  {/* Scope Error Banner */}
                  {scopeError && (
                    <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/90 dark:bg-red-950/40 p-4 text-xs space-y-3">
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
                        <div className="space-y-1 flex-1">
                          <h4 className="font-semibold text-sm leading-tight text-red-900 dark:text-red-200">
                            {scopeError.title}
                          </h4>
                          <p className="leading-relaxed text-red-800 dark:text-red-300">
                            {scopeError.message}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pt-1 pl-6.5">
                        <button
                          type="button"
                          onClick={handleReconnectGoogleKeep}
                          disabled={authLoading}
                          className="px-3.5 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-semibold text-xs inline-flex items-center gap-1.5 transition shadow-xs disabled:opacity-60"
                        >
                          {authLoading ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="w-3.5 h-3.5" />
                          )}
                          <span>{authLoading ? 'Authorizing Keep...' : 'Reconnect Google Keep'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setScopeError(null)}
                          className="px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold text-xs transition"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {!accessToken ? (
                    /* State 1: Not Connected */
                    <div className="space-y-3">
                      <button
                        type="button"
                        disabled={authLoading}
                        onClick={() => handleConnectGoogleKeep()}
                        className="inline-flex items-center gap-3 px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-semibold text-slate-800 dark:text-slate-100 shadow-xs disabled:opacity-60"
                      >
                        {authLoading ? (
                          <Loader2 className="w-4 h-4 animate-spin text-purple-600" />
                        ) : (
                          <svg className="w-4 h-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                            <path
                              fill="#EA4335"
                              d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                            />
                            <path
                              fill="#4285F4"
                              d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                            />
                            <path
                              fill="#FBBC05"
                              d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                            />
                            <path
                              fill="#34A853"
                              d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                            />
                          </svg>
                        )}
                        <span>{authLoading ? 'Verifying Google Account...' : 'Connect Google Account'}</span>
                      </button>

                      {authResult && !authResult.ok && (
                        <div
                          className={`rounded-2xl border p-4 text-xs space-y-3 ${
                            authResult.emailMismatch
                              ? 'border-red-200 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/40 text-red-800 dark:text-red-200'
                              : 'border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200'
                          }`}
                        >
                          <div className="flex items-start gap-2.5">
                            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                            <div className="space-y-1 flex-1">
                              <h4 className="font-semibold text-sm leading-tight">
                                {authResult.title || 'Unable to connect to Google Keep'}
                              </h4>
                              <p className="leading-relaxed">{authResult.error}</p>
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 pt-1 pl-6.5">
                            <button
                              type="button"
                              onClick={() => handleConnectGoogleKeep()}
                              disabled={authLoading}
                              className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 font-semibold text-xs inline-flex items-center gap-1.5 transition disabled:opacity-60"
                            >
                              {authLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                              Retry Connection
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setImportSourceMode('takeout');
                                setParseError(null);
                              }}
                              className="px-3 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-600 text-white font-semibold text-xs inline-flex items-center gap-1.5 transition"
                            >
                              <FileArchive className="w-3.5 h-3.5" />
                              Use Google Takeout (.zip / .json)
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : !hasKeepScope && isConsumerGmail ? (
                    /* Verified Consumer @gmail.com Account -> Guide directly to Google Takeout */
                    <div className="space-y-3">
                      <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs text-emerald-800 dark:text-emerald-200">
                          <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          <span>
                            Verified match: <strong>{connectedEmail || user.email}</strong>
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={handleDisconnectGoogleKeep}
                          className="text-xs font-semibold text-slate-600 dark:text-slate-300 hover:underline"
                        >
                          Disconnect
                        </button>
                      </div>

                      <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 p-4 space-y-3">
                        <div className="space-y-1">
                          <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                            Ready to Import via Google Takeout
                          </h4>
                          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                            Your account (<strong>{connectedEmail || user.email}</strong>) is verified. Google limits direct Keep REST API access to Google Workspace Enterprise accounts, so personal <code className="px-1 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800">@gmail.com</code> accounts import all notes, checklists, labels, colors, images, and audio using Google Takeout.
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setImportSourceMode('takeout');
                              setParseError(null);
                            }}
                            className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs transition"
                          >
                            <FileArchive className="w-3.5 h-3.5" />
                            <span>Upload Google Takeout (.zip / .json)</span>
                          </button>
                          <a
                            href="https://takeout.google.com/settings/takeout/custom/keep"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 transition"
                          >
                            <span>Open Google Takeout</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        </div>
                      </div>
                    </div>
                  ) : !hasKeepScope ? (
                    /* State 2: Connected Workspace Account Missing Keep Permissions */
                    <div className="space-y-3">
                      <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 p-4 space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-start gap-2.5">
                            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                            <div className="space-y-1">
                              <h4 className="font-semibold text-sm text-amber-900 dark:text-amber-200">
                                Google Keep permission is missing
                              </h4>
                              <p className="text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
                                Your Google account (<strong>{connectedEmail || user.email}</strong>) is connected, but it has not granted the permissions needed to import your notes. Please reconnect Google Keep to authorize note access.
                              </p>
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pt-1 pl-6.5">
                          <button
                            type="button"
                            disabled={authLoading}
                            onClick={handleReconnectGoogleKeep}
                            className="px-3.5 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs disabled:opacity-60 transition"
                          >
                            {authLoading ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <RefreshCw className="w-3.5 h-3.5" />
                            )}
                            <span>{authLoading ? 'Authorizing Keep...' : 'Reconnect Google Keep'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleDisconnectGoogleKeep}
                            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-300 transition"
                          >
                            Disconnect
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setImportSourceMode('takeout');
                              setParseError(null);
                            }}
                            className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 transition"
                          >
                            <FileArchive className="w-3.5 h-3.5" />
                            Use Google Takeout
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    /* State 3: Connected and Authorized */
                    <div className="space-y-3">
                      <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs text-emerald-800 dark:text-emerald-200">
                          <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          <span>
                            <strong>Google Keep Connected</strong> · Verified match: <strong>{connectedEmail || user.email}</strong>
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={handleDisconnectGoogleKeep}
                          className="text-xs font-semibold text-slate-600 dark:text-slate-300 hover:underline"
                        >
                          Disconnect
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          disabled={fetchingNotes || importing}
                          onClick={() => handleFetchFromKeepApi()}
                          className="px-4 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 shadow-xs disabled:opacity-60 transition"
                        >
                          {fetchingNotes ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <RefreshCw className="w-4 h-4" />
                          )}
                          <span>
                            {fetchingNotes
                              ? `Importing your Google Keep notes (${fetchedCount})...`
                              : parsedNotes
                                ? 'Refresh Keep Notes'
                                : 'Load All Google Keep Notes'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* No Notes Found State */}
                  {parsedNotes !== null && parsedNotes.length === 0 && !fetchingNotes && (
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-6 text-center space-y-3 bg-slate-50/50 dark:bg-slate-900/30">
                      <DownloadCloud className="w-8 h-8 mx-auto text-slate-400" />
                      <div className="space-y-1">
                        <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                          No Google Keep notes were found in this account.
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                          Verify that notes exist at keep.google.com for {connectedEmail || user.email}, or upload your notes using Google Takeout.
                        </p>
                      </div>
                      <div className="flex justify-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => handleFetchFromKeepApi()}
                          disabled={fetchingNotes}
                          className="px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold"
                        >
                          Check Again
                        </button>
                        <button
                          type="button"
                          onClick={() => setImportSourceMode('takeout')}
                          className="px-3.5 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                        >
                          <FileArchive className="w-3.5 h-3.5" />
                          Use Google Takeout
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              ) : (
                <section className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3.5">
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold">
                      Import Google Keep Notes via Google Takeout
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Export your notes from{' '}
                      <span className="font-medium text-slate-700 dark:text-slate-200">
                        takeout.google.com
                      </span>{' '}
                      (select <strong>Keep</strong>) for <strong>{user.email}</strong>, then upload the downloaded <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800">.zip</code> archive or <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800">.json</code> files. Titles, text, checklists, labels, colors, pins, archives, and images are preserved.
                    </p>
                  </div>

                  <div
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const dropped = Array.from(e.dataTransfer.files || []);
                      handleTakeoutFilesSelected(dropped);
                    }}
                    className="rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-orange-400 dark:hover:border-orange-500 p-5 text-center space-y-2.5 transition-colors"
                  >
                    <Upload className="w-6 h-6 mx-auto text-orange-500" />
                    <div className="text-xs sm:text-sm font-medium">
                      {selectedTakeoutLabel
                        ? `Loaded: ${selectedTakeoutLabel}`
                        : 'Drag and drop your Google Takeout .zip or Keep .json files here'}
                    </div>
                    <div>
                      <button
                        type="button"
                        disabled={fetchingNotes || importing}
                        onClick={() => fileInputRef.current?.click()}
                        className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                      >
                        {fetchingNotes ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FileArchive className="w-3.5 h-3.5" />
                        )}
                        <span>{fetchingNotes ? 'Reading files...' : 'Choose .zip or .json files'}</span>
                      </button>
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".zip,.json,application/zip,application/json"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        const picked = Array.from(e.target.files || []);
                        e.target.value = '';
                        handleTakeoutFilesSelected(picked);
                      }}
                    />
                  </div>
                </section>
              )}

              {parseError && !fetchingNotes && (
                <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 p-3.5 text-xs text-red-700 dark:text-red-300 flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{parseError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (parsedNotes && parsedNotes.length > 0) {
                        handleRunImport();
                      } else if (importSourceMode === 'takeout') {
                        fileInputRef.current?.click();
                      } else {
                        handleFetchFromKeepApi();
                      }
                    }}
                    className="shrink-0 font-semibold underline hover:no-underline"
                  >
                    Retry
                  </button>
                </div>
              )}

              {/* Preview & Import Action */}
              {previewStats && previewStats.total > 0 && (
                <section className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold">Ready to Import</h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Duplicates already in Tonygists Keep are skipped automatically.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={importing || previewStats.newCount === 0}
                      onClick={handleRunImport}
                      className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-50"
                    >
                      {importing ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <DownloadCloud className="w-4 h-4" />
                      )}
                      <span>
                        {importing
                          ? 'Importing...'
                          : previewStats.newCount === 0
                            ? 'All Notes Already Imported'
                            : `Import All Notes (${previewStats.newCount} new)`}
                      </span>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                    <div className="rounded-lg bg-slate-50 dark:bg-slate-900/70 p-2.5">
                      <div className="text-base font-bold tabular-nums">{previewStats.total}</div>
                      <div className="text-[11px] text-slate-500">Found</div>
                    </div>
                    <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/30 p-2.5">
                      <div className="text-base font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
                        {previewStats.newCount}
                      </div>
                      <div className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">
                        New to Import
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-50 dark:bg-slate-900/70 p-2.5">
                      <div className="text-base font-bold tabular-nums">{previewStats.duplicates}</div>
                      <div className="text-[11px] text-slate-500">Already Imported</div>
                    </div>
                    <div className="rounded-lg bg-slate-50 dark:bg-slate-900/70 p-2.5">
                      <div className="text-base font-bold tabular-nums">{previewStats.attachments}</div>
                      <div className="text-[11px] text-slate-500">Media Attachments</div>
                    </div>
                  </div>

                  {/* Live Import Progress */}
                  {importProgress && importing && (
                    <div className="space-y-2 pt-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium truncate max-w-[75%]">
                          Importing {importProgress.current} of {importProgress.total}:{' '}
                          {importProgress.currentTitle}
                        </span>
                        <span className="tabular-nums font-semibold">
                          {Math.round(
                            (importProgress.current / Math.max(1, importProgress.total)) * 100
                          )}
                          %
                        </span>
                      </div>
                      <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-orange-500 transition-all duration-150"
                          style={{
                            width: `${Math.round(
                              (importProgress.current / Math.max(1, importProgress.total)) * 100
                            )}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Import Completion Confirmation */}
                  {importResult && !importing && (
                    <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/80 dark:bg-emerald-950/30 p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold text-emerald-800 dark:text-emerald-200">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          <span>
                            Successfully imported {importResult.importedCount}{' '}
                            {importResult.importedCount === 1 ? 'note' : 'notes'}
                            {importResult.skippedDuplicates > 0
                              ? ` (${importResult.skippedDuplicates} duplicate${
                                  importResult.skippedDuplicates === 1 ? '' : 's'
                                } skipped)`
                              : ''}
                            {importResult.failedCount > 0
                              ? `, ${importResult.failedCount} failed`
                              : ''}
                            .
                          </span>
                        </div>
                        {importedNotes.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setActiveTab('manage')}
                            className="text-xs font-semibold text-purple-700 dark:text-purple-300 hover:underline shrink-0"
                          >
                            Manage Imported
                          </button>
                        )}
                      </div>
                      {importResult.errors.length > 0 && (
                        <p className="text-[11px] text-amber-700 dark:text-amber-300">
                          Notes with warnings: {importResult.errors.slice(0, 3).join(' · ')}
                        </p>
                      )}
                    </div>
                  )}
                </section>
              )}
            </>
          ) : (
            /* Manage & Delete Imported Google Keep Notes */
            <section className="space-y-4">
              <div className="rounded-xl bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900/60 p-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Notes listed here originated from Google Keep. Deleting imported notes removes them only from your Tonygists Keep account — your original notes in Google Keep and notes created natively in Tonygists Keep will not be affected.
                </span>
              </div>

              {deleteBanner && (
                <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 p-3 text-xs text-emerald-800 dark:text-emerald-200 flex items-center justify-between gap-2">
                  <span>{deleteBanner}</span>
                  <button type="button" onClick={() => setDeleteBanner(null)}>
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {importedNotes.length === 0 ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-8 text-center space-y-2">
                  <DownloadCloud className="w-8 h-8 mx-auto text-slate-400" />
                  <p className="text-sm font-semibold">No imported Google Keep notes yet</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Use the Import Notes tab to import notes from Google Keep.
                  </p>
                </div>
              ) : (
                <>
                  {/* Action bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2.5 pb-1">
                    <button
                      type="button"
                      onClick={toggleSelectAllImported}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>
                        {selectedImportedIds.size === importedNotes.length
                          ? 'Deselect All'
                          : `Select All (${importedNotes.length})`}
                      </span>
                    </button>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={selectedImportedIds.size === 0 || deleting}
                        onClick={() => {
                          const targets = importedNotes.filter((n) =>
                            selectedImportedIds.has(n.id)
                          );
                          if (targets.length > 0) {
                            setConfirmDelete({ kind: 'selected', targets });
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete Selected ({selectedImportedIds.size})</span>
                      </button>

                      <button
                        type="button"
                        disabled={importedNotes.length === 0 || deleting}
                        onClick={() =>
                          setConfirmDelete({ kind: 'all', targets: importedNotes })
                        }
                        className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete All Imported ({importedNotes.length})</span>
                      </button>
                    </div>
                  </div>

                  {/* Imported notes list */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
                    {importedNotes.map((n) => {
                      const isChecked = selectedImportedIds.has(n.id);
                      const swatch = normalizeHexColor(n.color);
                      const preview =
                        n.title.trim() ||
                        n.content.trim().split('\n')[0] ||
                        (n.checklist[0]?.text
                          ? `${n.checklist[0].text} (${n.checklist.length} items)`
                          : 'Untitled note');
                      return (
                        <label
                          key={n.id}
                          className="flex items-start gap-3 p-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleSelectImported(n.id)}
                            className="mt-1 w-4 h-4 accent-purple-600 shrink-0"
                          />
                          <span
                            className="w-3.5 h-3.5 rounded-full border border-slate-300 dark:border-slate-600 mt-1 shrink-0"
                            style={{ backgroundColor: swatch }}
                            title={`Color ${swatch}`}
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-xs sm:text-sm font-semibold truncate">
                                {preview}
                              </span>
                              {n.isPinned && (
                                <Pin className="w-3 h-3 text-orange-500 shrink-0" />
                              )}
                              {n.isArchived && (
                                <Archive className="w-3 h-3 text-slate-400 shrink-0" />
                              )}
                              {n.isInTrash && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-950/60 text-red-600 dark:text-red-300">
                                  In Trash
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                              {n.checklist.length > 0 && (
                                <span className="inline-flex items-center gap-1">
                                  <CheckSquare className="w-3 h-3" />
                                  {n.checklist.length} items
                                </span>
                              )}
                              {n.imageUris.length > 0 && (
                                <span className="inline-flex items-center gap-1">
                                  <ImageIcon className="w-3 h-3" />
                                  {n.imageUris.length}
                                </span>
                              )}
                              {n.audioUris.length > 0 && (
                                <span className="inline-flex items-center gap-1">
                                  <Mic className="w-3 h-3" />
                                  {n.audioUris.length}
                                </span>
                              )}
                              {n.labels.length > 0 && (
                                <span className="inline-flex items-center gap-1 truncate max-w-[180px]">
                                  <Tag className="w-3 h-3 shrink-0" />
                                  {n.labels.join(', ')}
                                </span>
                              )}
                              <span className="ml-auto tabular-nums">
                                Imported{' '}
                                {new Date(n.importedAt || n.updatedAt).toLocaleDateString()}
                              </span>
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </>
              )}
            </section>
          )}
        </div>

        {/* Explicit Confirmation Dialog for Deleting Imported Notes */}
        {confirmDelete && (
          <div className="absolute inset-0 z-20 flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs">
            <div
              role="alertdialog"
              aria-modal="true"
              className="w-full max-w-md rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl p-5 space-y-4"
            >
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-full bg-red-100 dark:bg-red-950/60 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
                  <Trash2 className="w-4 h-4" />
                </div>
                <div className="space-y-1">
                  <h3 className="font-display font-bold text-sm sm:text-base">
                    {confirmDelete.kind === 'all'
                      ? `Delete all ${confirmDelete.targets.length} imported Google Keep notes?`
                      : `Delete ${confirmDelete.targets.length} selected imported ${
                          confirmDelete.targets.length === 1 ? 'note' : 'notes'
                        }?`}
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    This permanently removes the selected imported notes from your Tonygists Keep account. Your original notes in Google Keep and your native Tonygists Keep notes will not be deleted.
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => setConfirmDelete(null)}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleExecuteConfirmedDelete}
                  className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {deleting
                      ? 'Deleting...'
                      : confirmDelete.kind === 'all'
                        ? 'Delete All Imported'
                        : 'Delete Selected'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
