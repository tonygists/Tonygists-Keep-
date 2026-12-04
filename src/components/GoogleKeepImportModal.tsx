import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  CheckSquare,
  Clock,
  DownloadCloud,
  ExternalLink,
  FileArchive,
  History,
  Image as ImageIcon,
  Loader2,
  Mic,
  PauseCircle,
  Pin,
  RefreshCw,
  ShieldCheck,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { normalizeHexColor } from '../lib/colors';
import {
  authorizeGoogleKeepForUser,
  computeKeepImportPreviewStats,
  deleteImportedKeepNotes,
  fetchAllGoogleKeepApiNotes,
  getCachedGoogleKeepAuth,
  importParsedKeepNotes,
  isConsumerGmailAddress,
  isKeepNotePreviouslyDeleted,
  loadFailedKeepAttachments,
  loadKeepImportCheckpoint,
  parseGoogleKeepTakeoutFiles,
  retryFailedKeepAttachments,
  revokeAndDisconnectGoogleKeep,
  saveKeepImportCheckpoint,
  type GoogleKeepAuthResult,
  type KeepBackgroundAttachmentsResult,
  type KeepBackgroundAttachmentsStatus,
  type KeepImportProgress,
  type KeepImportResult,
  type ParsedKeepNote,
} from '../lib/googleKeepImport';
import type {
  BulkNoteOperationProgress,
  BulkNoteOperationResult,
} from '../lib/firestoreNotes';
import type {
  FailedKeepAttachmentRepairRecord,
  ImportHistoryRecord,
  KeepAttachmentProgressItem,
  NavSection,
  Note,
} from '../types';

interface GoogleKeepImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: {
    uid: string;
    email: string;
    name: string;
  };
  notes: Note[];
  deletedKeepIds?: Set<string>;
  existingLabels: string[];
  onAddLabels: (newLabels: string[]) => Promise<void>;
  onRegisterFallback?: (primary: string, fallback: string) => void;
  onImportedNotesDeleted?: (deletedIds: string[]) => void;
  onNotesImported?: (savedNotes: Note[]) => void;
  onViewImportedNotes?: (targetSection: NavSection) => void;
  onShowToast: (msg: string) => void;
  onHistoryUpdated?: () => void;
  initialTab?: 'import' | 'manage' | 'history';
  initialSourceMode?: 'google_account' | 'takeout';
  initialReimportMode?: 'skip_existing' | 'update_imported';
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
  deletedKeepIds,
  existingLabels,
  onAddLabels,
  onRegisterFallback,
  onImportedNotesDeleted,
  onNotesImported,
  onViewImportedNotes,
  onShowToast,
  onHistoryUpdated,
  initialTab = 'import',
  initialSourceMode = 'google_account',
  initialReimportMode = 'skip_existing',
}) => {
  const [activeTab, setActiveTab] = useState<'import' | 'manage' | 'history'>(initialTab);
  const [importSourceMode, setImportSourceMode] = useState<'google_account' | 'takeout'>(
    initialSourceMode
  );
  const [reimportMode, setReimportMode] = useState<'skip_existing' | 'update_imported'>(
    initialReimportMode
  );

  // Google Account authorization state (access token stays strictly in memory)
  const [authLoading, setAuthLoading] = useState(false);
  const [allowDifferentAccount, setAllowDifferentAccount] = useState(false);
  const [authResult, setAuthResult] = useState<GoogleKeepAuthResult | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [connectedEmail, setConnectedEmail] = useState<string | null>(null);
  const [hasKeepScope, setHasKeepScope] = useState(false);
  const [apiVerified, setApiVerified] = useState(false);
  const [isConsumerGmail, setIsConsumerGmail] = useState<boolean>(() =>
    isConsumerGmailAddress(user.email)
  );
  const [scopeError, setScopeError] = useState<{ title: string; message: string } | null>(null);

  // Fetched / parsed notes preview & active job controls
  const [fetchingNotes, setFetchingNotes] = useState(false);
  const [fetchedCount, setFetchedCount] = useState(0);
  const [parsedNotes, setParsedNotes] = useState<ParsedKeepNote[] | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [selectedTakeoutLabel, setSelectedTakeoutLabel] = useState<string | null>(null);

  // Import execution progress & result
  const [recoverDeleted, setRecoverDeleted] = useState(true);
  const [confirmRestoreDeleted, setConfirmRestoreDeleted] = useState<{ count: number } | null>(null);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<KeepImportProgress | null>(null);
  const [importResult, setImportResult] = useState<KeepImportResult | null>(null);
  const [sessionBaseline, setSessionBaseline] = useState<{
    total: number;
    newCount: number;
    modifiedCount?: number;
    previouslyDeletedCount: number;
    duplicates: number;
    invalidOrEmpty: number;
    checklists: number;
    attachments: number;
  } | null>(null);
  const [backgroundAttachmentStatus, setBackgroundAttachmentStatus] =
    useState<KeepBackgroundAttachmentsStatus | null>(null);
  const [attachmentItems, setAttachmentItems] = useState<KeepAttachmentProgressItem[]>([]);
  const [failedRepairRecords, setFailedRepairRecords] = useState<
    FailedKeepAttachmentRepairRecord[]
  >(() => loadFailedKeepAttachments(user.uid));
  const [repairingAttachments, setRepairingAttachments] = useState(false);
  const [repairStatus, setRepairStatus] = useState<KeepBackgroundAttachmentsStatus | null>(null);
  const [showFailedRepairDetails, setShowFailedRepairDetails] = useState(false);
  const [showImportDetails, setShowImportDetails] = useState(false);
  const [checkpointDismissed, setCheckpointDismissed] = useState(false);

  // Persistent import history
  const [history, setHistory] = useState<ImportHistoryRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Manage & Delete Imported Notes state
  const [selectedImportedIds, setSelectedImportedIds] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState<ConfirmDeleteMode>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteProgress, setDeleteProgress] = useState<BulkNoteOperationProgress | null>(null);
  const [deleteResult, setDeleteResult] = useState<BulkNoteOperationResult | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [locallyDeletedIds, setLocallyDeletedIds] = useState<Set<string>>(new Set());
  const [deleteBanner, setDeleteBanner] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importAbortRef = useRef<AbortController | null>(null);
  const attachmentAbortRef = useRef<AbortController | null>(null);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const deleteAbortRef = useRef<AbortController | null>(null);
  const lastHistoryRecordIdRef = useRef<string | null>(null);

  const importedNotes = useMemo(
    () =>
      notes
        .filter(
          (n) =>
            n.userId === user.uid &&
            n.importSource === 'google_keep' &&
            !locallyDeletedIds.has(n.id)
        )
        .sort((a, b) => (b.importedAt || b.updatedAt) - (a.importedAt || a.updatedAt)),
    [notes, user.uid, locallyDeletedIds]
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
    const activeExisting =
      locallyDeletedIds.size > 0
        ? notes.filter((n) => !locallyDeletedIds.has(n.id))
        : notes;
    return computeKeepImportPreviewStats({
      uid: user.uid,
      parsedNotes,
      existingNotes: activeExisting,
      deletedKeepIds,
    });
  }, [parsedNotes, notes, locallyDeletedIds, user.uid, deletedKeepIds]);

  const displayPreviewStats = sessionBaseline || previewStats;

  const loadImportHistory = async () => {
    setLoadingHistory(true);
    try {
      const res = await api.getKeepImportHistory();
      setHistory(res.history || []);
    } catch {
      // Non-blocking
    } finally {
      setLoadingHistory(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setActiveTab(initialTab);
    setImportSourceMode(initialSourceMode);
    setReimportMode(initialReimportMode);
    setDeleteBanner(null);
    setDeleteProgress(null);
    setDeleteResult(null);
    setDeleteError(null);
    setLocallyDeletedIds(new Set());
    setRecoverDeleted(true);
    setConfirmRestoreDeleted(null);
    setScopeError(null);
    setCheckpointDismissed(false);
    setFailedRepairRecords(loadFailedKeepAttachments(user.uid));
    loadImportHistory();

    const cached = getCachedGoogleKeepAuth(user.uid);
    if (cached.accessToken && cached.email && !cached.isExpired) {
      const consumerAccount =
        cached.isConsumerGmail || isConsumerGmailAddress(cached.email);
      setAccessToken(cached.accessToken);
      setConnectedEmail(cached.email);
      setHasKeepScope(cached.hasKeepScope);
      setApiVerified(cached.apiVerified);
      setIsConsumerGmail(consumerAccount);
      if (!cached.apiVerified && !consumerAccount && cached.hasKeepScope) {
        setScopeError({
          title: 'Google Keep API unavailable',
          message:
            'Direct Google Keep import is currently unavailable for this Google account. You can still import all your notes using Google Takeout.',
        });
      } else if (!cached.hasKeepScope && !consumerAccount) {
        setScopeError({
          title: 'Google Keep permission required',
          message:
            'Your Google account is connected, but read-only Google Keep access was not granted. Please reconnect to approve permission, or use Google Takeout.',
        });
      }
    } else {
      setAccessToken(null);
      setConnectedEmail(null);
      setHasKeepScope(false);
      setApiVerified(false);
      setIsConsumerGmail(isConsumerGmailAddress(user.email));
    }
  }, [isOpen, initialTab, initialSourceMode, initialReimportMode, user.uid, user.email]);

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
        allowDifferentAccount,
      });
      setAuthResult(res);
      if (res.ok && res.accessToken) {
        const resolvedEmail = res.authorizedEmail || user.email;
        const consumerAccount = Boolean(
          res.isConsumerGmail || isConsumerGmailAddress(resolvedEmail)
        );
        setAccessToken(res.accessToken);
        setConnectedEmail(resolvedEmail);
        setHasKeepScope(Boolean(res.hasKeepScope));
        setApiVerified(Boolean(res.apiVerified));
        setIsConsumerGmail(consumerAccount);

        if (!res.apiVerified) {
          if (consumerAccount || res.apiUnavailable) {
            setScopeError(null);
            onShowToast('Google account verified. Use Google Takeout below to import your notes.');
          } else {
            setScopeError({
              title: res.title || 'Google Keep permission required',
              message:
                res.error ||
                'Your Google account is connected, but it has not granted the permissions needed to import your notes. Please reconnect Google Keep or use Google Takeout.',
            });
            onShowToast('Google Keep permission is missing.');
          }
        } else {
          setScopeError(null);
          onShowToast('Google Keep connected and verified.');
          if (options?.autoFetch) {
            await handleFetchFromKeepApi(res.accessToken);
          }
        }
      } else {
        setAccessToken(null);
        setConnectedEmail(null);
        setHasKeepScope(false);
        setApiVerified(false);
      }
    } finally {
      setAuthLoading(false);
    }
  };

  const handleReconnectGoogleKeep = async () => {
    await handleConnectGoogleKeep({ forceConsent: true, autoFetch: true });
  };

  const handleDisconnectGoogleKeep = async () => {
    attachmentAbortRef.current?.abort();
    await revokeAndDisconnectGoogleKeep();
    setAccessToken(null);
    setConnectedEmail(null);
    setHasKeepScope(false);
    setApiVerified(false);
    setIsConsumerGmail(isConsumerGmailAddress(user.email));
    setScopeError(null);
    setAuthResult(null);
    setParsedNotes(null);
    setSessionBaseline(null);
    setImportResult(null);
    setBackgroundAttachmentStatus(null);
    onShowToast('Google Keep access revoked and disconnected.');
  };

  const handleFetchFromKeepApi = async (overrideToken?: string) => {
    const token = overrideToken || accessToken;
    if (!token) return;

    if (!overrideToken && (!hasKeepScope || !apiVerified)) {
      setScopeError({
        title: 'Google Keep API unavailable',
        message:
          'Direct Google Keep import is currently unavailable for this Google account. You can still import all your notes using Google Takeout.',
      });
      return;
    }

    const controller = new AbortController();
    fetchAbortRef.current = controller;

    setFetchingNotes(true);
    setFetchedCount(0);
    setParseError(null);
    setImportResult(null);
    setSessionBaseline(null);
    setRecoverDeleted(true);
    setBackgroundAttachmentStatus(null);
    try {
      const list = await fetchAllGoogleKeepApiNotes(
        token,
        (c) => setFetchedCount(c),
        controller.signal
      );
      setParsedNotes(list);
      setScopeError(null);
      if (list.length === 0) {
        setParseError('No Google Keep notes were found in this account.');
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setParseError('Note retrieval was cancelled.');
      } else if (err?.isInsufficientScope) {
        setHasKeepScope(false);
        setApiVerified(false);
        setScopeError({
          title: 'Permission revoked',
          message:
            'Google Keep access has been revoked. Reconnect your Google account to continue.',
        });
      } else if (err?.apiUnavailable) {
        setApiVerified(false);
        setScopeError({
          title: 'Google Keep API unavailable',
          message:
            'Direct Google Keep import is currently unavailable for this Google account. You can still import all your notes using Google Takeout.',
        });
      } else if (err?.isExpired || err?.status === 401) {
        setAccessToken(null);
        setConnectedEmail(null);
        setHasKeepScope(false);
        setApiVerified(false);
        setParseError('Your Google authorization has expired. Please reconnect your Google account.');
      } else {
        setParseError(err?.message || 'Unable to retrieve notes from Google Keep.');
      }
    } finally {
      fetchAbortRef.current = null;
      setFetchingNotes(false);
    }
  };

  const handleTakeoutFilesSelected = async (files: File[]) => {
    if (files.length === 0) return;
    setFetchingNotes(true);
    setParseError(null);
    setImportResult(null);
    setSessionBaseline(null);
    setRecoverDeleted(true);
    setBackgroundAttachmentStatus(null);
    setSelectedTakeoutLabel(
      files.length === 1 ? files[0].name : `${files.length} files selected`
    );
    try {
      const list = await parseGoogleKeepTakeoutFiles(files);
      setParsedNotes(list);
      if (list.length === 0) {
        setParseError(
          'No Google Keep notes were found in the selected file(s). Please upload your Google Takeout Keep .zip archive or Keep .json / .html note files.'
        );
      }
    } catch (err: any) {
      setParseError(err?.message || 'Failed to read Google Takeout export.');
      setParsedNotes(null);
    } finally {
      setFetchingNotes(false);
    }
  };

  const executeImportRun = async (runOpts?: {
    onlyExternalIds?: Set<string>;
    skipCompletedExternalIds?: Set<string>;
    modeOverride?: 'skip_existing' | 'update_imported';
    recoverDeletedOverride?: boolean;
  }) => {
    if (!parsedNotes || parsedNotes.length === 0 || importing) return;
    const activeMode = runOpts?.modeOverride || reimportMode;
    const shouldRecoverDeleted = runOpts?.recoverDeletedOverride ?? recoverDeleted;
    const controller = new AbortController();
    const attController = new AbortController();
    importAbortRef.current = controller;
    attachmentAbortRef.current = attController;

    // Freeze baseline preview counters so live Firestore onSnapshot updates never contradict session stats
    if (previewStats) {
      setSessionBaseline(previewStats);
    }

    setImporting(true);
    setParseError(null);
    setShowImportDetails(false);
    setBackgroundAttachmentStatus(null);
    setAttachmentItems([]);
    lastHistoryRecordIdRef.current = null;
    if (!runOpts?.onlyExternalIds) {
      setImportResult(null);
    }

    const totalDiscovered = parsedNotes.length;
    setImportProgress({
      phase: 'preparing',
      totalDiscovered,
      alreadyImportedCount: 0,
      previouslyDeletedCount: 0,
      totalEligible: totalDiscovered,
      completedEligible: 0,
      remainingEligible: totalDiscovered,
      pendingCount: 0,
      retryingCount: 0,
      stalledRecoveries: 0,
      activeWorkers: 0,
      current: 0,
      total: totalDiscovered,
      importedCount: 0,
      restoredCount: 0,
      updatedCount: 0,
      skippedDuplicates: 0,
      intraBatchSkipped: 0,
      invalidSkipped: 0,
      unrecoverableSkipped: 0,
      failedCount: 0,
      attachmentsTotal: 0,
      attachmentsCompleted: 0,
      attachmentsFailed: 0,
      attachmentsRemaining: 0,
      attachmentsInBackground: false,
      notesProgressPct: 0,
      attachmentsProgressPct: 0,
      progressPct: 0,
      concurrency: 2,
      stageStatus: 'Scanning eligible notes',
      currentStage: 'Scanning eligible notes...',
      currentTitle: 'Preparing batch import queue...',
    });

    const settledBgAttBox: { current: KeepBackgroundAttachmentsResult | null } = { current: null };

    try {
      const result = await importParsedKeepNotes({
        uid: user.uid,
        userEmail: connectedEmail || user.email,
        parsedNotes,
        existingNotes: notes,
        reimportMode: activeMode,
        deletedKeepIds,
        respectDeletedTombstones: !shouldRecoverDeleted,
        onlyExternalIds: runOpts?.onlyExternalIds,
        skipCompletedExternalIds: runOpts?.skipCompletedExternalIds,
        concurrency: 2,
        batchSize: 25,
        attachmentConcurrency: 3,
        signal: controller.signal,
        attachmentSignal: attController.signal,
        onProgress: (p) => {
          setImportProgress(p);
          if (p.attachmentItems && p.attachmentItems.length > 0) {
            setAttachmentItems(p.attachmentItems);
          }
        },
        onAttachmentsProgress: (attStatus) => {
          setBackgroundAttachmentStatus(attStatus);
          if (attStatus.items && attStatus.items.length > 0) {
            setAttachmentItems(attStatus.items);
          }
        },
        onAttachmentsComplete: (bgResult) => {
          settledBgAttBox.current = bgResult;
          setBackgroundAttachmentStatus({
            running: false,
            total: bgResult.total,
            completed: bgResult.completed,
            failed: bgResult.failed,
            remaining: 0,
            progressPct:
              bgResult.total === 0
                ? 100
                : Math.round((bgResult.completed / bgResult.total) * 100),
            currentFilename: '',
            interrupted: bgResult.interrupted,
            items: bgResult.items,
          });
          if (bgResult.items && bgResult.items.length > 0) {
            setAttachmentItems(bgResult.items);
          }
          setFailedRepairRecords(loadFailedKeepAttachments(user.uid));
          setImportResult((prev) =>
            prev
              ? {
                  ...prev,
                  attachmentsCompleted: bgResult.completed,
                  attachmentsFailed: bgResult.failed,
                  attachmentsInBackground: false,
                  failedAttachmentExternalIds: bgResult.failedAttachmentExternalIds,
                  attachmentItems: bgResult.items,
                  failedAttachmentRecords: bgResult.failedRecords,
                  errors:
                    bgResult.errors.length > 0
                      ? [...prev.errors, ...bgResult.errors]
                      : prev.errors,
                }
              : prev
          );

          const histId = lastHistoryRecordIdRef.current;
          if (histId) {
            const finalStatus: 'completed' | 'interrupted' | 'partial' | 'failed' =
              bgResult.interrupted || bgResult.failed > 0 ? 'partial' : 'completed';
            api
              .updateKeepImportHistory(histId, {
                attachmentsTotal: bgResult.total,
                attachmentsCompleted: bgResult.completed,
                attachmentsFailed: bgResult.failed,
                status: finalStatus,
              })
              .then(() => {
                loadImportHistory();
                onHistoryUpdated?.();
              })
              .catch(() => {});
          }

          if (bgResult.interrupted) {
            onShowToast('Attachment uploads were paused.');
          } else if (bgResult.failed > 0) {
            setShowImportDetails(true);
            onShowToast(
              `Attachments finished with ${bgResult.failed} error${bgResult.failed === 1 ? '' : 's'} (${bgResult.completed}/${bgResult.total} uploaded). Use "Retry Failed Attachments" to repair.`
            );
          } else if (bgResult.total > 0) {
            onShowToast(
              `All Google Keep attachments completed (${bgResult.completed}/${bgResult.total}).`
            );
          }
        },
        onRegisterFallback,
      });

      const missingLabels = result.discoveredLabels.filter(
        (l: string) => !existingLabels.includes(l)
      );
      if (missingLabels.length > 0) {
        await onAddLabels(missingLabels).catch(() => {});
      }

      const settledBgAttResult = settledBgAttBox.current;
      const finalResultSnapshot = settledBgAttResult
        ? {
            ...result,
            attachmentsCompleted: settledBgAttResult.completed,
            attachmentsFailed: settledBgAttResult.failed,
            attachmentsInBackground: false,
            failedAttachmentExternalIds: settledBgAttResult.failedAttachmentExternalIds,
            attachmentItems: settledBgAttResult.items,
            failedAttachmentRecords: settledBgAttResult.failedRecords,
            errors:
              settledBgAttResult.errors.length > 0
                ? [...result.errors, ...settledBgAttResult.errors]
                : result.errors,
          }
        : result;

      setImportResult(finalResultSnapshot);
      if (finalResultSnapshot.savedNotes && finalResultSnapshot.savedNotes.length > 0) {
        onNotesImported?.(finalResultSnapshot.savedNotes);
      }
      if (finalResultSnapshot.attachmentItems.length > 0) {
        setAttachmentItems(finalResultSnapshot.attachmentItems);
      }

      const usedMethod =
        parsedNotes[0]?.method === 'google_keep_api' ? 'google_keep_api' : 'google_takeout';
      const status: 'completed' | 'interrupted' | 'partial' | 'failed' =
        finalResultSnapshot.interrupted
          ? 'interrupted'
          : finalResultSnapshot.failedCount > 0 &&
              finalResultSnapshot.importedCount + finalResultSnapshot.updatedCount === 0
            ? 'failed'
            : finalResultSnapshot.failedCount > 0 || finalResultSnapshot.attachmentsFailed > 0
              ? 'partial'
              : 'completed';

      try {
        const histRes = await api.recordKeepImportHistory({
          source: usedMethod === 'google_keep_api' ? 'Google Keep API' : 'Google Takeout',
          method: usedMethod,
          accountEmail: connectedEmail || user.email,
          filename:
            usedMethod === 'google_keep_api'
              ? `Keep API (${connectedEmail || user.email})`
              : selectedTakeoutLabel || 'Takeout archive',
          reimportMode: activeMode,
          totalFound: finalResultSnapshot.totalDiscovered,
          importedCount: finalResultSnapshot.importedCount,
          updatedCount: finalResultSnapshot.updatedCount,
          skippedDuplicates:
            finalResultSnapshot.skippedDuplicates + finalResultSnapshot.invalidSkipped,
          failedCount: finalResultSnapshot.failedCount,
          attachmentsTotal: finalResultSnapshot.attachmentsTotal,
          attachmentsCompleted:
            settledBgAttResult?.completed ?? finalResultSnapshot.attachmentsCompleted,
          attachmentsFailed:
            settledBgAttResult?.failed ?? finalResultSnapshot.attachmentsFailed,
          status: settledBgAttResult
            ? settledBgAttResult.interrupted ||
              settledBgAttResult.failed > 0 ||
              finalResultSnapshot.failedCount > 0
              ? 'partial'
              : status
            : status,
        });
        if (histRes?.record?.id) {
          lastHistoryRecordIdRef.current = histRes.record.id;
          if (settledBgAttResult) {
            api
              .updateKeepImportHistory(histRes.record.id, {
                attachmentsTotal: settledBgAttResult.total,
                attachmentsCompleted: settledBgAttResult.completed,
                attachmentsFailed: settledBgAttResult.failed,
                status:
                  settledBgAttResult.interrupted ||
                  settledBgAttResult.failed > 0 ||
                  finalResultSnapshot.failedCount > 0
                    ? 'partial'
                    : 'completed',
              })
              .catch(() => {});
          }
        }
      } catch {
        // Non-blocking
      }
      loadImportHistory();
      onHistoryUpdated?.();

      if (result.interrupted) {
        onShowToast('Import paused safely. Your imported notes have been saved.');
      } else if (result.attachmentsInBackground && result.attachmentsTotal > 0) {
        onShowToast(
          `Notes import completed (100%)! Uploading ${result.attachmentsTotal} attachment${result.attachmentsTotal === 1 ? '' : 's'}...`
        );
      } else if (result.restoredCount > 0 && result.restoredCount === result.importedCount) {
        onShowToast(
          `Restored ${result.restoredCount} previously deleted Google Keep ${
            result.restoredCount === 1 ? 'note' : 'notes'
          }!`
        );
      } else if (result.importedCount > 0 || result.updatedCount > 0) {
        onShowToast(
          `Imported ${result.importedCount} new${
            result.updatedCount > 0 ? ` and updated ${result.updatedCount}` : ''
          }${result.restoredCount > 0 ? ` (${result.restoredCount} restored)` : ''} Google Keep notes!`
        );
      } else if ((result.previouslyDeletedCount ?? 0) > 0 && result.importedCount === 0) {
        onShowToast(
          `Skipped ${result.previouslyDeletedCount} permanently deleted note${
            result.previouslyDeletedCount === 1 ? '' : 's'
          } still present in your Google Keep source.`
        );
      } else if (result.skippedDuplicates + result.invalidSkipped > 0) {
        onShowToast('All notes from this export are already in Tonygists Keep.');
      }
    } catch (err: any) {
      setParseError(err?.message || 'Import failed unexpectedly.');
    } finally {
      importAbortRef.current = null;
      setImporting(false);
    }
  };

  const handleRetryFailedAttachments = async (onlyIds?: Set<string>) => {
    if (repairingAttachments || importing) return;
    const recordsToRetry = loadFailedKeepAttachments(user.uid);
    if (recordsToRetry.length === 0) {
      setFailedRepairRecords([]);
      onShowToast('No failed attachments left to repair.');
      return;
    }

    const attController = new AbortController();
    attachmentAbortRef.current = attController;
    setRepairingAttachments(true);
    setRepairStatus({
      running: true,
      total: onlyIds ? onlyIds.size : recordsToRetry.length,
      completed: 0,
      failed: 0,
      remaining: onlyIds ? onlyIds.size : recordsToRetry.length,
      progressPct: 0,
      currentFilename: recordsToRetry[0]?.filename || '',
      interrupted: false,
    });

    try {
      const repairRes = await retryFailedKeepAttachments({
        uid: user.uid,
        existingNotes: notes,
        parsedNotes,
        onlyIds,
        concurrency: 3,
        signal: attController.signal,
        onProgress: (st) => {
          setRepairStatus(st);
          if (st.items && st.items.length > 0) {
            setAttachmentItems((prev) => {
              if (prev.length === 0) return st.items!;
              const byId = new Map(prev.map((item) => [item.id, item]));
              for (const updated of st.items!) {
                byId.set(updated.id, updated);
              }
              return Array.from(byId.values());
            });
          }
        },
        onRegisterFallback,
      });

      const remaining = repairRes.remainingRecords;
      setFailedRepairRecords(remaining);
      setImportResult((prev) => {
        if (!prev) return prev;
        const nextCompleted = Math.min(
          prev.attachmentsTotal,
          prev.attachmentsCompleted + repairRes.recovered
        );
        const nextFailed = Math.max(0, prev.attachmentsTotal - nextCompleted);
        const updatedMap = new Map(prev.attachmentItems.map((it) => [it.id, it]));
        for (const it of repairRes.items) {
          updatedMap.set(it.id, it);
        }
        return {
          ...prev,
          attachmentsCompleted: nextCompleted,
          attachmentsFailed: nextFailed,
          attachmentItems: Array.from(updatedMap.values()),
          failedAttachmentRecords: remaining,
          errors: repairRes.errors.length > 0 ? repairRes.errors : remaining.length === 0 ? [] : prev.errors,
        };
      });

      const histId = lastHistoryRecordIdRef.current;
      if (histId && importResult) {
        const nextCompleted = Math.min(
          importResult.attachmentsTotal,
          importResult.attachmentsCompleted + repairRes.recovered
        );
        const nextFailed = Math.max(0, importResult.attachmentsTotal - nextCompleted);
        await api
          .updateKeepImportHistory(histId, {
            attachmentsTotal: importResult.attachmentsTotal,
            attachmentsCompleted: nextCompleted,
            attachmentsFailed: nextFailed,
            status:
              importResult.failedCount > 0 || nextFailed > 0 ? 'partial' : 'completed',
          })
          .catch(() => {});
        loadImportHistory();
        onHistoryUpdated?.();
      }

      if (repairRes.recovered > 0 && repairRes.failed === 0) {
        onShowToast(
          `Successfully repaired ${repairRes.recovered} attachment${repairRes.recovered === 1 ? '' : 's'} without duplicates!`
        );
      } else if (repairRes.recovered > 0) {
        onShowToast(
          `Recovered ${repairRes.recovered} attachment${repairRes.recovered === 1 ? '' : 's'}; ${repairRes.failed} still need attention.`
        );
      } else {
        onShowToast(
          repairRes.errors[0] || 'Could not recover failed attachments. See details below.'
        );
      }
    } finally {
      attachmentAbortRef.current = null;
      setRepairingAttachments(false);
    }
  };

  const handleCancelImport = () => {
    importAbortRef.current?.abort();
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

  const openConfirmDeleteModal = (mode: NonNullable<ConfirmDeleteMode>) => {
    setDeleteProgress(null);
    setDeleteResult(null);
    setDeleteError(null);
    setConfirmDelete(mode);
  };

  const closeConfirmDeleteModal = () => {
    if (deleting) return;
    setConfirmDelete(null);
    setDeleteProgress(null);
    setDeleteResult(null);
    setDeleteError(null);
  };

  const executeConfirmedDelete = async (
    targetsOverride?: Note[],
    previousSucceededIds: string[] = []
  ) => {
    if (!confirmDelete || deleting) return;
    const targets = targetsOverride || confirmDelete.targets;
    if (targets.length === 0) {
      closeConfirmDeleteModal();
      return;
    }

    const controller = new AbortController();
    deleteAbortRef.current = controller;
    setDeleting(true);
    setDeleteBanner(null);
    setDeleteError(null);
    setDeleteResult(null);
    setDeleteProgress({
      current: previousSucceededIds.length,
      succeeded: previousSucceededIds.length,
      failed: 0,
      total: previousSucceededIds.length + targets.length,
      phase: 'running',
    });

    const appliedLocalIds = new Set<string>();
    const markDeletedLocally = (idsToMark: string[]) => {
      const freshIds = idsToMark.filter((id) => !appliedLocalIds.has(id));
      if (freshIds.length === 0) return;
      for (const id of freshIds) appliedLocalIds.add(id);

      setLocallyDeletedIds((prev) => {
        const next = new Set(prev);
        for (const id of freshIds) next.add(id);
        return next;
      });
      setSelectedImportedIds((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const id of freshIds) {
          if (next.delete(id)) changed = true;
        }
        return changed ? next : prev;
      });
      onImportedNotesDeleted?.(freshIds);
    };

    try {
      const stepRes = await deleteImportedKeepNotes(user.uid, targets, {
        signal: controller.signal,
        onProgress: (p) => {
          if (p.lastSucceededIds && p.lastSucceededIds.length > 0) {
            markDeletedLocally(p.lastSucceededIds);
          }
          setDeleteProgress({
            ...p,
            current: previousSucceededIds.length + p.current,
            succeeded: previousSucceededIds.length + p.succeeded,
            total: previousSucceededIds.length + p.total,
          });
        },
      });

      if (stepRes.succeededIds.length > 0) {
        markDeletedLocally(stepRes.succeededIds);
      }

      setFailedRepairRecords(loadFailedKeepAttachments(user.uid));

      const combinedSucceeded = Array.from(
        new Set([...previousSucceededIds, ...stepRes.succeededIds])
      );
      const combinedResult: BulkNoteOperationResult = {
        total: previousSucceededIds.length + stepRes.total,
        succeededIds: combinedSucceeded,
        failedItems: stepRes.failedItems,
        cancelled: stepRes.cancelled,
        elapsedMs: stepRes.elapsedMs,
      };
      setDeleteResult(combinedResult);

      if (combinedResult.failedItems.length === 0 && !combinedResult.cancelled) {
        const deletedCount = combinedResult.succeededIds.length;
        setConfirmDelete(null);
        setDeleteProgress(null);
        setDeleteResult(null);
        const msg = `Deleted ${deletedCount} imported Google Keep ${
          deletedCount === 1 ? 'note' : 'notes'
        } from Tonygists Keep. Original Google Keep notes were not affected.`;
        setDeleteBanner(msg);
        onShowToast(
          `Deleted ${deletedCount} imported ${deletedCount === 1 ? 'note' : 'notes'}`
        );
      } else if (combinedResult.failedItems.length > 0) {
        onShowToast(
          `Deleted ${combinedResult.succeededIds.length}, ${combinedResult.failedItems.length} failed`
        );
      } else if (combinedResult.cancelled) {
        onShowToast(`Stopped after deleting ${combinedResult.succeededIds.length} imported notes`);
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to delete imported notes.';
      setDeleteError(msg);
      onShowToast(msg);
    } finally {
      deleteAbortRef.current = null;
      setDeleting(false);
    }
  };

  const handleExecuteConfirmedDelete = async () => {
    await executeConfirmedDelete();
  };

  const handleRetryFailedImportedDelete = async () => {
    if (!confirmDelete || !deleteResult || deleteResult.failedItems.length === 0 || deleting) return;
    const failedIdSet = new Set(deleteResult.failedItems.map((f) => f.noteId));
    const retryTargets = confirmDelete.targets.filter((n) => failedIdSet.has(n.id));
    await executeConfirmedDelete(retryTargets, deleteResult.succeededIds);
  };

  const savedCheckpoint = useMemo(() => loadKeepImportCheckpoint(user.uid), [user.uid, isOpen]);
  const checkpointResumeCount = useMemo(() => {
    if (!savedCheckpoint || !parsedNotes || parsedNotes.length === 0) return 0;
    const completed = new Set(savedCheckpoint.completedExternalIds);
    return parsedNotes.filter((n) => !completed.has(n.externalKeepId) && !existingKeepIds.has(n.externalKeepId)).length;
  }, [savedCheckpoint, parsedNotes, existingKeepIds]);

  const notesSavedCanBrowseEarly = Boolean(
    importing && importProgress?.phase === 'processing_attachments'
  );

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-xs"
      onClick={() => {
        if ((!importing || notesSavedCanBrowseEarly) && !deleting) onClose();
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
                Tonygists Keep account: <span className="font-medium text-slate-700 dark:text-slate-200">{user.email}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={(importing && !notesSavedCanBrowseEarly) || deleting}
            onClick={onClose}
            aria-label="Close Google Keep import"
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-5 pt-3 border-b border-slate-100 dark:border-slate-800 flex items-center gap-2 shrink-0 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('import')}
            className={`px-3.5 py-2 text-xs sm:text-sm font-semibold border-b-2 transition-colors whitespace-nowrap ${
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
            className={`px-3.5 py-2 text-xs sm:text-sm font-semibold border-b-2 transition-colors flex items-center gap-1.5 whitespace-nowrap ${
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
          <button
            type="button"
            onClick={() => {
              setActiveTab('history');
              loadImportHistory();
            }}
            className={`px-3.5 py-2 text-xs sm:text-sm font-semibold border-b-2 transition-colors flex items-center gap-1.5 whitespace-nowrap ${
              activeTab === 'history'
                ? 'border-orange-500 text-orange-600 dark:text-orange-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>History</span>
            {history.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[11px] tabular-nums">
                {history.length}
              </span>
            )}
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {activeTab === 'import' ? (
            <>
              {/* Persistent Failed Attachment Repair Banner (visible even across reloads/reopens) */}
              {failedRepairRecords.length > 0 && !importing && !backgroundAttachmentStatus?.running && (
                <div className="rounded-xl border border-amber-300 dark:border-amber-800/70 bg-amber-50/90 dark:bg-amber-950/35 p-3.5 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-2.5">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                      <div className="space-y-0.5 min-w-0">
                        <div className="font-semibold text-amber-950 dark:text-amber-100">
                          {failedRepairRecords.length} attachment{failedRepairRecords.length === 1 ? '' : 's'} failed to save during import
                        </div>
                        <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
                          Retry failed attachments directly onto their existing notes without creating duplicate notes or duplicate files.
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setShowFailedRepairDetails((v) => !v)}
                        className="px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 font-semibold text-[11px] hover:bg-amber-100/70 dark:hover:bg-amber-900/40"
                      >
                        {showFailedRepairDetails ? 'Hide List' : 'View Failed'}
                      </button>
                      <button
                        type="button"
                        disabled={repairingAttachments}
                        onClick={() => handleRetryFailedAttachments()}
                        className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold text-xs inline-flex items-center gap-1.5 shadow-xs disabled:opacity-60"
                      >
                        {repairingAttachments ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {repairingAttachments
                            ? `Repairing (${repairStatus?.completed ?? 0}/${repairStatus?.total ?? failedRepairRecords.length})...`
                            : `Retry Failed Attachments (${failedRepairRecords.length})`}
                        </span>
                      </button>
                    </div>
                  </div>

                  {repairingAttachments && repairStatus && (
                    <div className="space-y-1 pt-1">
                      <div className="flex items-center justify-between text-[11px] text-amber-900 dark:text-amber-200 tabular-nums">
                        <span className="truncate">
                          Repairing {repairStatus.currentFilename || 'attachments'} ({repairStatus.completed} uploaded · {repairStatus.failed} failed · {repairStatus.remaining} pending)
                        </span>
                        <span className="font-semibold">{repairStatus.progressPct}%</span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-amber-200 dark:bg-amber-900/60 overflow-hidden">
                        <div
                          className="h-full bg-amber-600 transition-all duration-150"
                          style={{ width: `${repairStatus.progressPct}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {showFailedRepairDetails && (
                    <div className="rounded-lg bg-white/85 dark:bg-slate-900/80 border border-amber-200 dark:border-amber-900/60 divide-y divide-slate-100 dark:divide-slate-800 max-h-40 overflow-y-auto">
                      {failedRepairRecords.map((rec) => (
                        <div key={rec.id} className="p-2 text-[11px] flex items-start justify-between gap-2">
                          <div className="min-w-0 space-y-0.5">
                            <div className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                              {rec.filename} <span className="font-normal text-slate-500">on "{rec.noteTitle}"</span>
                            </div>
                            <div className="text-red-600 dark:text-red-400 break-words">
                              {rec.lastError}
                            </div>
                          </div>
                          <span className="px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 text-[10px] font-semibold shrink-0">
                            Failed ({rec.attempts}/3)
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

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
                    Direct Google Keep API (Google Workspace accounts)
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
                    Import via Google Takeout
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Full .zip / .json / .html import for @gmail.com &amp; all accounts
                  </div>
                </button>
              </div>

              {importSourceMode === 'google_account' ? (
                <section className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
                  <div className="space-y-1.5">
                    <h3 className="text-sm font-semibold">
                      Connect your Google account to import your notes, checklists, labels and supported attachments into Tonygists Keep.
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      {isConsumerGmailAddress(user.email) && !allowDifferentAccount
                        ? `Personal @gmail.com accounts (${user.email}) cannot authorize Google's enterprise-only Keep API scope directly. Verify your Google account below or switch directly to Google Takeout to import 100% of your notes.`
                        : 'Continue with Google to grant read-only Google Keep access (`keep.readonly`). Your notes will import strictly into your Tonygists Keep account.'}
                    </p>
                  </div>

                  {/* Scope / Availability Error Banner */}
                  {scopeError && (
                    <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/90 dark:bg-amber-950/35 p-4 text-xs space-y-3">
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                        <div className="space-y-1 flex-1">
                          <h4 className="font-semibold text-sm leading-tight text-amber-950 dark:text-amber-100">
                            {scopeError.title}
                          </h4>
                          <p className="leading-relaxed text-amber-900 dark:text-amber-200">
                            {scopeError.message}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pt-1 pl-6.5">
                        <button
                          type="button"
                          onClick={() => {
                            setImportSourceMode('takeout');
                            setParseError(null);
                          }}
                          className="px-3.5 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-600 text-white font-semibold text-xs inline-flex items-center gap-1.5 shadow-xs transition"
                        >
                          <FileArchive className="w-3.5 h-3.5" />
                          <span>Import via Google Takeout</span>
                        </button>
                        {!isConsumerGmail && (
                          <button
                            type="button"
                            onClick={handleReconnectGoogleKeep}
                            disabled={authLoading}
                            className="px-3.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 font-semibold text-xs inline-flex items-center gap-1.5 transition disabled:opacity-60"
                          >
                            {authLoading ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <RefreshCw className="w-3.5 h-3.5" />
                            )}
                            <span>{authLoading ? 'Authorizing...' : 'Retry Google Keep'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {!accessToken ? (
                    /* State 1: Not Connected */
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          disabled={authLoading}
                          onClick={() => handleConnectGoogleKeep()}
                          className="gsi-material-button shadow-xs"
                        >
                          <div className="gsi-material-button-content-wrapper">
                            <div className="gsi-material-button-icon">
                              {authLoading ? (
                                <Loader2 className="w-5 h-5 animate-spin text-purple-600" />
                              ) : (
                                <svg viewBox="0 0 48 48" aria-hidden="true" style={{ display: 'block' }}>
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
                            </div>
                            <span>
                              {authLoading ? 'Connecting Google...' : 'Continue with Google'}
                            </span>
                          </div>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setImportSourceMode('takeout');
                            setParseError(null);
                          }}
                          className="px-4 py-2.5 rounded-full bg-orange-500 hover:bg-orange-600 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 shadow-xs transition"
                        >
                          <FileArchive className="w-4 h-4" />
                          <span>Use Google Takeout Instead</span>
                        </button>
                      </div>

                      <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none pt-1">
                        <input
                          type="checkbox"
                          checked={allowDifferentAccount}
                          onChange={(e) => setAllowDifferentAccount(e.target.checked)}
                          className="w-4 h-4 accent-purple-600 rounded"
                        />
                        <span>
                          Connect a different Google Workspace account (imported notes still save safely to{' '}
                          <strong className="font-medium">{user.email}</strong>)
                        </span>
                      </label>

                      {authResult && !authResult.ok && (
                        <div
                          className={`rounded-xl border p-4 text-xs space-y-3 ${
                            authResult.emailMismatch
                              ? 'border-red-200 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/40 text-red-800 dark:text-red-200'
                              : 'border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200'
                          }`}
                        >
                          <div className="flex items-start gap-2.5">
                            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                            <div className="space-y-1 flex-1">
                              <h4 className="font-semibold text-sm leading-tight">
                                {authResult.title || 'Google authorization failed'}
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
                              {authLoading ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <RefreshCw className="w-3.5 h-3.5" />
                              )}
                              <span>Try Again</span>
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
                              <span>Use Google Takeout (.zip / .json / .html)</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : !apiVerified ? (
                    /* State 2: Account Verified, Direct Keep API Unavailable (Consumer @gmail.com or Restricted Workspace) */
                    <div className="space-y-3">
                      <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs text-emerald-800 dark:text-emerald-200">
                          <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          <span>
                            Google account verified: <strong>{connectedEmail || user.email}</strong>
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
                            Google Keep API unavailable — Import using Google Takeout
                          </h4>
                          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                            Direct Google Keep import is currently unavailable for{' '}
                            <strong>{connectedEmail || user.email}</strong> because Google limits the Keep REST API to Google Workspace Enterprise accounts with domain-wide delegation. You can still import ALL your notes, checklists, labels, colors, images, and audio using Google Takeout.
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
                          {!isConsumerGmail && (
                            <button
                              type="button"
                              onClick={handleReconnectGoogleKeep}
                              disabled={authLoading}
                              className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 transition"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              <span>Reconnect Keep API</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ) : (
                    /* State 3: Connected & API Verified (Workspace Keep Access) */
                    <div className="space-y-3">
                      <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs text-emerald-800 dark:text-emerald-200">
                          <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          <span>
                            <strong>Google Keep Connected</strong> · Account:{' '}
                            <strong>{connectedEmail || user.email}</strong>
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
                              ? `Discovering Keep notes (${fetchedCount})...`
                              : parsedNotes
                                ? 'Refresh Google Keep Notes'
                                : 'Load All Google Keep Notes'}
                          </span>
                        </button>
                        {fetchingNotes && (
                          <button
                            type="button"
                            onClick={() => fetchAbortRef.current?.abort()}
                            className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            Cancel
                          </button>
                        )}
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
                <section className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <h3 className="text-sm font-semibold">
                        Import Google Keep using Google Takeout
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                        Export your Google Keep archive and upload the downloaded <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800">.zip</code> file (or <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800">.json</code> / <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800">.html</code> Keep files).
                      </p>
                    </div>
                    <a
                      href="https://takeout.google.com/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
                    >
                      <span>Open Google Takeout</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>

                  <ol className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-900/50 rounded-xl p-3 border border-slate-200/70 dark:border-slate-800">
                    <li>1. Visit <strong>takeout.google.com</strong> and click <strong>Deselect all</strong>.</li>
                    <li>2. Check only <strong>Keep</strong>, then click <strong>Next step → Create export</strong>.</li>
                    <li>3. Download your exported <strong>.zip</strong> archive when Google notifies you.</li>
                    <li>4. Upload the <strong>.zip</strong> file below — Tonygists Keep preserves checklists, labels, colors &amp; media.</li>
                  </ol>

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
                        : 'Drag and drop your Google Takeout .zip, .json, or .html Keep files here'}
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
                        <span>{fetchingNotes ? 'Scanning archive...' : 'Choose .zip, .json, or .html'}</span>
                      </button>
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".zip,.json,.html,.htm,application/zip,application/json,text/html"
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
                        executeImportRun();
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

              {/* Preview, Duplicate Options, Live Progress & Completion Report */}
              {displayPreviewStats && displayPreviewStats.total > 0 && (
                <section className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold">
                        {importing
                          ? 'Import in Progress'
                          : importResult && !importResult.interrupted
                            ? 'Import Summary'
                            : 'Ready to Import'}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Account: <strong>{connectedEmail || user.email}</strong> → Tonygists Keep ({user.email})
                      </p>
                    </div>
                    {!importing ? (
                      (() => {
                        const prevDel = previewStats?.previouslyDeletedCount ?? 0;
                        const newCnt = previewStats?.newCount ?? 0;
                        const modCnt = previewStats?.modifiedCount ?? 0;
                        const recoverableDel = recoverDeleted ? prevDel : 0;
                        const actionableCount =
                          reimportMode === 'update_imported'
                            ? previewStats?.total ?? displayPreviewStats.total
                            : newCnt + modCnt + recoverableDel;
                        const isButtonDisabled =
                          importing || (reimportMode === 'skip_existing' && actionableCount === 0);

                        let buttonLabel = 'All Notes Already Imported';
                        if (reimportMode === 'update_imported') {
                          buttonLabel = `Import & Sync (${previewStats?.total ?? displayPreviewStats.total})`;
                        } else if (actionableCount > 0) {
                          if (newCnt === 0 && modCnt === 0 && recoverableDel > 0) {
                            buttonLabel = `Import & Restore ${recoverableDel} ${recoverableDel === 1 ? 'Note' : 'Notes'}`;
                          } else if (newCnt === 0 && recoverableDel === 0 && modCnt > 0) {
                            buttonLabel = `Sync ${modCnt} Updated ${modCnt === 1 ? 'Note' : 'Notes'}`;
                          } else if (recoverableDel > 0 && newCnt > 0) {
                            buttonLabel = `Import & Restore ${actionableCount} Notes`;
                          } else {
                            buttonLabel = `Import ${newCnt} New ${newCnt === 1 ? 'Note' : 'Notes'}`;
                          }
                        } else if (prevDel > 0 && !recoverDeleted) {
                          buttonLabel = '0 New Notes (Recovery Unchecked)';
                        }

                        return (
                          <button
                            type="button"
                            disabled={isButtonDisabled}
                            onClick={() => executeImportRun()}
                            className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-50"
                          >
                            <DownloadCloud className="w-4 h-4" />
                            <span>{buttonLabel}</span>
                          </button>
                        );
                      })()
                    ) : (
                      <button
                        type="button"
                        onClick={handleCancelImport}
                        className="px-4 py-2 rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 hover:bg-red-100 text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <PauseCircle className="w-4 h-4" />
                        <span>Cancel Safely</span>
                      </button>
                    )}
                  </div>

                  {/* Duplicate / Reimport Policy Selector */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <label
                      className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer ${
                        reimportMode === 'skip_existing'
                          ? 'border-orange-500 bg-orange-50/50 dark:bg-orange-950/20'
                          : 'border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <input
                        type="radio"
                        name="keepReimportMode"
                        checked={reimportMode === 'skip_existing'}
                        disabled={importing}
                        onChange={() => setReimportMode('skip_existing')}
                        className="mt-0.5 accent-orange-500"
                      />
                      <div>
                        <div className="font-semibold">Import new notes only</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          Skip notes previously imported from Google Keep.
                        </div>
                      </div>
                    </label>
                    <label
                      className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer ${
                        reimportMode === 'update_imported'
                          ? 'border-purple-500 bg-purple-50/50 dark:bg-purple-950/20'
                          : 'border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <input
                        type="radio"
                        name="keepReimportMode"
                        checked={reimportMode === 'update_imported'}
                        disabled={importing}
                        onChange={() => setReimportMode('update_imported')}
                        className="mt-0.5 accent-purple-600"
                      />
                      <div>
                        <div className="font-semibold">Update previously imported</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          Sync Keep edits without touching manual notes.
                        </div>
                      </div>
                    </label>
                  </div>

                  <div
                    className={`grid gap-2 text-center ${
                      (displayPreviewStats.previouslyDeletedCount ?? 0) > 0
                        ? 'grid-cols-2 sm:grid-cols-5'
                        : 'grid-cols-2 sm:grid-cols-4'
                    }`}
                  >
                    <div className="rounded-lg bg-slate-50 dark:bg-slate-900/70 p-2.5">
                      <div className="text-base font-bold tabular-nums">{displayPreviewStats.total}</div>
                      <div className="text-[11px] text-slate-500">Discovered</div>
                    </div>
                    <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/30 p-2.5">
                      <div className="text-base font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
                        {displayPreviewStats.newCount +
                          ((displayPreviewStats.modifiedCount ?? 0) > 0
                            ? displayPreviewStats.modifiedCount!
                            : 0)}
                      </div>
                      <div className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">
                        {(displayPreviewStats.modifiedCount ?? 0) > 0 && displayPreviewStats.newCount === 0
                          ? 'Updated Notes'
                          : 'New Notes'}
                      </div>
                    </div>
                    {(displayPreviewStats.previouslyDeletedCount ?? 0) > 0 && (
                      <div className="rounded-lg bg-amber-50 dark:bg-amber-950/30 p-2.5">
                        <div className="text-base font-bold tabular-nums text-amber-700 dark:text-amber-300">
                          {displayPreviewStats.previouslyDeletedCount}
                        </div>
                        <div className="text-[11px] text-amber-700/80 dark:text-amber-300/80">
                          {recoverDeleted ? 'Restorable Notes' : 'Deleted Here (Skipped)'}
                        </div>
                      </div>
                    )}
                    <div className="rounded-lg bg-slate-50 dark:bg-slate-900/70 p-2.5">
                      <div className="text-base font-bold tabular-nums">{displayPreviewStats.duplicates}</div>
                      <div className="text-[11px] text-slate-500">Already Imported</div>
                    </div>
                    <div className="rounded-lg bg-slate-50 dark:bg-slate-900/70 p-2.5">
                      <div className="text-base font-bold tabular-nums">{displayPreviewStats.attachments}</div>
                      <div className="text-[11px] text-slate-500">Attachments</div>
                    </div>
                  </div>

                  {(displayPreviewStats.previouslyDeletedCount ?? 0) > 0 && !importing && (
                    <div className="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/20 p-3.5 space-y-2 text-xs text-slate-700 dark:text-slate-200">
                      <div className="flex items-start gap-2">
                        <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                        <div className="space-y-1">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {displayPreviewStats.previouslyDeletedCount}{' '}
                            {displayPreviewStats.previouslyDeletedCount === 1
                              ? 'previously deleted note ready to restore'
                              : 'previously deleted notes ready to restore'}
                          </div>
                          <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                            These notes were previously deleted from Tonygists Keep, and fresh copies exist in your Google Keep export ({connectedEmail || 'Google Keep'}). They will be restored cleanly without duplicates when you click Import.
                          </p>
                        </div>
                      </div>
                      <label className="flex items-center gap-2.5 pt-1 border-t border-amber-200/70 dark:border-amber-800/40 cursor-pointer font-medium text-[11px] text-slate-700 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={recoverDeleted}
                          onChange={(e) => setRecoverDeleted(e.target.checked)}
                          disabled={importing}
                          className="rounded text-orange-500 focus:ring-orange-500"
                        />
                        <span>
                          Restore and re-import previously deleted Google Keep notes automatically ({displayPreviewStats.previouslyDeletedCount} found)
                        </span>
                      </label>
                    </div>
                  )}

                  {/* Keep-Inspired Sample Preview Strip */}
                  {!importing && !importResult && parsedNotes && parsedNotes.length > 0 && (() => {
                    const visiblePreviewNotes = parsedNotes.filter(
                      (note) =>
                        recoverDeleted ||
                        reimportMode === 'update_imported' ||
                        !isKeepNotePreviouslyDeleted(note, deletedKeepIds)
                    );
                    if (visiblePreviewNotes.length === 0) {
                      return (
                        <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 px-3.5 py-3 text-[11px] text-slate-500 dark:text-slate-400">
                          All {parsedNotes.length} notes returned by Google Keep were permanently deleted from Tonygists Keep and remain hidden &amp; excluded from import.
                        </div>
                      );
                    }
                    return (
                      <div className="space-y-2">
                        <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                          Note Preview ({Math.min(4, visiblePreviewNotes.length)} of {visiblePreviewNotes.length})
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {visiblePreviewNotes.slice(0, 4).map((note) => (
                            <div
                              key={note.externalKeepId}
                              className="rounded-xl border border-slate-200 dark:border-slate-700 p-2.5 space-y-1 text-xs"
                              style={{
                                borderLeftWidth: 4,
                                borderLeftColor:
                                  note.color && note.color !== '#FFFFFF' ? note.color : '#f97316',
                              }}
                            >
                              <div className="font-semibold truncate">
                                {note.title || note.content.split('\n')[0] || 'Checklist note'}
                              </div>
                              {note.checklist.length > 0 ? (
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                                  <CheckSquare className="w-3 h-3 shrink-0" />
                                  <span className="truncate">
                                    {note.checklist.length} checklist items
                                  </span>
                                </div>
                              ) : (
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2">
                                  {note.content || 'Media note'}
                                </div>
                              )}
                              {note.labels.length > 0 && (
                                <div className="flex flex-wrap gap-1 pt-0.5">
                                  {note.labels.slice(0, 3).map((lbl) => (
                                    <span
                                      key={lbl}
                                      className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px]"
                                    >
                                      {lbl}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Resume saved checkpoint banner if available */}
                  {!importing && !importResult && !checkpointDismissed && savedCheckpoint && checkpointResumeCount > 0 && (
                    <div className="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/30 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-amber-900 dark:text-amber-200">
                        Previous paused import detected — {checkpointResumeCount} remaining note
                        {checkpointResumeCount === 1 ? '' : 's'} ready to resume without duplicates.
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            executeImportRun({
                              skipCompletedExternalIds: new Set(
                                savedCheckpoint.completedExternalIds
                              ),
                            })
                          }
                          className="px-3 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-600 text-white font-semibold"
                        >
                          Resume Import
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            saveKeepImportCheckpoint(user.uid, null);
                            setCheckpointDismissed(true);
                          }}
                          className="text-slate-500 hover:underline"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Live Self-Recovering Queue Progress */}
                  {importProgress && importing && (
                    <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 p-4 space-y-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                                importProgress.stageStatus === 'Recovering stalled worker'
                                  ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                                  : importProgress.stageStatus === 'Retrying note'
                                    ? 'bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300'
                                    : 'bg-orange-100 dark:bg-orange-950/60 text-orange-700 dark:text-orange-300'
                              }`}
                            >
                              {importProgress.stageStatus}
                            </span>
                            {importProgress.activeWorkers > 0 && (
                              <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                                {importProgress.activeWorkers} active workers
                              </span>
                            )}
                            {importProgress.stalledRecoveries > 0 && (
                              <span className="text-[11px] text-amber-700 dark:text-amber-300 tabular-nums">
                                · Auto-recovered {importProgress.stalledRecoveries} slow task
                                {importProgress.stalledRecoveries === 1 ? '' : 's'}
                              </span>
                            )}
                          </div>
                          <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {importProgress.currentStage}
                          </div>
                          {importProgress.currentTitle && (
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[360px]">
                              {importProgress.currentTitle}
                            </div>
                          )}
                        </div>
                        <span className="tabular-nums font-bold text-base text-orange-600 dark:text-orange-400">
                          {importProgress.progressPct}%
                        </span>
                      </div>

                      {/* Track 1: Notes Import */}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                          <span>
                            Notes Import ({importProgress.completedEligible}/
                            {importProgress.totalEligible} eligible)
                          </span>
                          <span>{importProgress.notesProgressPct}%</span>
                        </div>
                        <div className="w-full h-2.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-orange-500 transition-all duration-150"
                            style={{ width: `${importProgress.notesProgressPct}%` }}
                          />
                        </div>
                      </div>

                      {/* Track 2: Attachment Uploads (if any discovered) */}
                      {importProgress.attachmentsTotal > 0 && (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[11px] font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                            <span>
                              Attachment Uploads ({importProgress.attachmentsCompleted}/
                              {importProgress.attachmentsTotal} queued)
                            </span>
                            <span>{importProgress.attachmentsProgressPct}%</span>
                          </div>
                          <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                            <div
                              className="h-full bg-purple-600 transition-all duration-150"
                              style={{ width: `${importProgress.attachmentsProgressPct}%` }}
                            />
                          </div>
                        </div>
                      )}

                      {/* Reconciled Live Counters Grid */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] text-slate-600 dark:text-slate-300 tabular-nums pt-0.5">
                        <div>Discovered: {importProgress.totalDiscovered}</div>
                        <div>Already imported: {importProgress.alreadyImportedCount}</div>
                        <div>Eligible: {importProgress.totalEligible}</div>
                        <div className="text-emerald-600 dark:text-emerald-400 font-semibold">
                          Imported: {importProgress.importedCount}
                          {importProgress.updatedCount > 0
                            ? ` (+${importProgress.updatedCount} upd)`
                            : ''}
                        </div>
                        <div>
                          Skipped:{' '}
                          {importProgress.skippedDuplicates + importProgress.invalidSkipped}
                        </div>
                        <div>
                          Failed:{' '}
                          <span
                            className={
                              importProgress.failedCount > 0
                                ? 'text-red-600 dark:text-red-400 font-semibold'
                                : ''
                            }
                          >
                            {importProgress.failedCount}
                          </span>
                        </div>
                        <div>Pending retry: {importProgress.pendingCount}</div>
                        <div className="font-semibold text-slate-800 dark:text-slate-200">
                          Remaining: {importProgress.remainingEligible}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Import Completion / Warning / Paused Summary */}
                  {importResult && !importing && (() => {
                    const totalAtt = importResult.attachmentsTotal;
                    const completedAtt =
                      backgroundAttachmentStatus?.completed ?? importResult.attachmentsCompleted;
                    const failedAtt =
                      backgroundAttachmentStatus?.failed ?? importResult.attachmentsFailed;
                    const pendingAtt = Math.max(0, totalAtt - completedAtt - failedAtt);
                    const rawRemainingAtt = backgroundAttachmentStatus?.remaining ?? pendingAtt;
                    const attRunning = Boolean(
                      backgroundAttachmentStatus?.running && rawRemainingAtt > 0 && pendingAtt > 0
                    );
                    const attPct =
                      totalAtt === 0
                        ? 100
                        : attRunning
                          ? backgroundAttachmentStatus?.progressPct ?? 0
                          : Math.round((completedAtt / totalAtt) * 100);
                    const hasNoteFailures = importResult.failedCount > 0;
                    const hasAttachmentFailures = failedAtt > 0;
                    const hasUnrecoverable = (importResult.unrecoverableSkipped ?? 0) > 0;
                    const prevDeletedCount = importResult.previouslyDeletedCount ?? 0;
                    const restoredTotal = importResult.restoredCount ?? 0;
                    const newlyImportedTotal = Math.max(
                      0,
                      importResult.importedCount - restoredTotal
                    );
                    const isZeroImportedWithDeleted =
                      importResult.importedCount + importResult.updatedCount === 0 &&
                      prevDeletedCount > 0;
                    const hasWarnings =
                      hasNoteFailures ||
                      hasAttachmentFailures ||
                      hasUnrecoverable ||
                      isZeroImportedWithDeleted;
                    const isFullyCompleted =
                      !importResult.interrupted &&
                      !attRunning &&
                      !hasWarnings &&
                      importResult.importedCount + importResult.updatedCount > 0;
                    const totalSkipped =
                      importResult.skippedDuplicates + importResult.invalidSkipped;
                    const notesTotalProcessed =
                      importResult.importedCount + importResult.updatedCount;
                    const notesDenominator = Math.max(1, importResult.totalEligible);
                    const notesPct =
                      importResult.totalEligible === 0
                        ? 0
                        : Math.round((notesTotalProcessed / notesDenominator) * 100);

                    return (
                      <div
                        className={`rounded-xl border p-4 space-y-3.5 ${
                          importResult.interrupted || hasWarnings
                            ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/30'
                            : attRunning
                              ? 'border-purple-200 dark:border-purple-900/60 bg-purple-50/60 dark:bg-purple-950/25'
                              : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/80 dark:bg-emerald-950/30'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2.5">
                          <div className="flex items-start gap-2.5 min-w-0">
                            {importResult.interrupted ? (
                              <PauseCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                            ) : attRunning ? (
                              <Loader2 className="w-5 h-5 text-purple-600 dark:text-purple-400 animate-spin shrink-0 mt-0.5" />
                            ) : isZeroImportedWithDeleted || hasWarnings ? (
                              <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                            ) : (
                              <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                            )}
                            <div className="space-y-1 min-w-0">
                              <h4 className="text-sm font-bold tracking-wide text-slate-900 dark:text-slate-100">
                                {importResult.interrupted
                                  ? 'Import paused safely. Your imported notes have been saved.'
                                  : attRunning
                                    ? 'NOTES SAVED · UPLOADING ATTACHMENTS...'
                                    : isZeroImportedWithDeleted
                                      ? 'DELETED NOTES KEPT EXCLUDED'
                                      : hasWarnings
                                        ? 'IMPORT COMPLETED WITH WARNINGS'
                                        : restoredTotal > 0 && newlyImportedTotal === 0
                                          ? 'GOOGLE KEEP NOTES RE-IMPORTED'
                                          : 'GOOGLE KEEP IMPORT COMPLETED'}
                              </h4>
                              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                                {importResult.interrupted
                                  ? 'Resume anytime without creating duplicate notes.'
                                  : attRunning
                                    ? `Notes finished in ${(Math.max(100, importResult.durationMs) / 1000).toFixed(1)}s · Saving ${totalAtt} attachment${totalAtt === 1 ? '' : 's'}...`
                                    : isZeroImportedWithDeleted
                                      ? `${prevDeletedCount} permanently deleted ${prevDeletedCount === 1 ? 'note remains' : 'notes remain'} skipped. They only appear in scans because copies still live inside your external Google Keep source.`
                                      : hasWarnings
                                        ? `Finished notes in ${(Math.max(100, importResult.durationMs) / 1000).toFixed(1)}s · ${failedAtt > 0 ? `${failedAtt} attachment${failedAtt === 1 ? '' : 's'} failed` : ''}${hasNoteFailures && failedAtt > 0 ? ' · ' : ''}${hasNoteFailures ? `${importResult.failedCount} note${importResult.failedCount === 1 ? '' : 's'} failed` : ''}${hasUnrecoverable ? ` · ${importResult.unrecoverableSkipped} empty/unrecoverable skipped` : ''}`
                                        : restoredTotal > 0
                                          ? `Finished in ${(Math.max(100, importResult.durationMs) / 1000).toFixed(1)}s · ${restoredTotal} restored${newlyImportedTotal > 0 ? `, ${newlyImportedTotal} imported` : ''} · 100% verified`
                                          : `Finished in ${(Math.max(100, importResult.durationMs) / 1000).toFixed(1)}s · 100% completed`}
                                {importResult.stalledRecoveries > 0
                                  ? ` · ${importResult.stalledRecoveries} stalled task${importResult.stalledRecoveries === 1 ? '' : 's'} auto-recovered`
                                  : ''}
                              </p>
                            </div>
                          </div>
                          {!importResult.interrupted && (
                            <span
                              className={`px-2 py-0.5 rounded-md text-white text-xs font-bold tabular-nums shrink-0 ${
                                isFullyCompleted
                                  ? 'bg-emerald-600'
                                  : attRunning
                                    ? 'bg-purple-600'
                                    : 'bg-amber-600'
                              }`}
                            >
                              {attRunning
                                ? `${attPct}% att.`
                                : isZeroImportedWithDeleted
                                  ? '0 imported'
                                  : hasWarnings
                                    ? totalAtt > 0
                                      ? `${completedAtt}/${totalAtt} att.`
                                      : 'Partial'
                                    : '100%'}
                            </span>
                          )}
                        </div>

                        {/* Separate Progress Tracks: Notes Import vs Attachment Uploads */}
                        <div className="rounded-lg bg-white/85 dark:bg-slate-900/75 border border-slate-200/80 dark:border-slate-800 px-3 py-2.5 space-y-2.5">
                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-[11px] font-medium tabular-nums">
                              <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                                {hasNoteFailures || isZeroImportedWithDeleted ? (
                                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                ) : (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                )}
                                <span>
                                  {restoredTotal > 0 && newlyImportedTotal === 0
                                    ? `Notes Restored: ${restoredTotal} restored`
                                    : `Notes Import: ${newlyImportedTotal} imported${restoredTotal > 0 ? `, ${restoredTotal} restored` : ''}`}
                                  {importResult.updatedCount > 0 ? `, ${importResult.updatedCount} updated` : ''}
                                  {hasNoteFailures ? `, ${importResult.failedCount} failed` : ''}
                                  {isZeroImportedWithDeleted ? ` (${prevDeletedCount} previously deleted skipped)` : ''}
                                </span>
                              </span>
                              <span className="font-semibold text-slate-700 dark:text-slate-200">
                                {notesPct}%
                              </span>
                            </div>
                            <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                              <div
                                className={`h-full transition-all duration-150 ${
                                  hasNoteFailures || isZeroImportedWithDeleted ? 'bg-amber-500' : 'bg-emerald-600'
                                }`}
                                style={{ width: `${notesPct}%` }}
                              />
                            </div>
                          </div>

                          {totalAtt > 0 && (
                            <div className="space-y-1 pt-1 border-t border-slate-100 dark:border-slate-800">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium tabular-nums">
                                <span
                                  className={`inline-flex items-center gap-1.5 ${
                                    attRunning
                                      ? 'text-purple-700 dark:text-purple-300'
                                      : hasAttachmentFailures
                                        ? 'text-amber-800 dark:text-amber-300'
                                        : 'text-emerald-700 dark:text-emerald-300'
                                  }`}
                                >
                                  {attRunning ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                                  ) : hasAttachmentFailures ? (
                                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                  ) : (
                                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                  )}
                                  <span>
                                    Attachments: {completedAtt}/{totalAtt} uploaded
                                    {failedAtt > 0 ? ` · ${failedAtt} failed` : ''}
                                    {pendingAtt > 0 ? ` · ${pendingAtt} pending` : ''}
                                  </span>
                                </span>
                                <span
                                  className={`font-semibold ${
                                    hasAttachmentFailures
                                      ? 'text-amber-700 dark:text-amber-300'
                                      : ''
                                  }`}
                                >
                                  {attPct}%
                                </span>
                              </div>
                              <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex">
                                <div
                                  className={`h-full transition-all duration-150 ${
                                    attRunning ? 'bg-purple-600' : 'bg-emerald-600'
                                  }`}
                                  style={{
                                    width: `${totalAtt > 0 ? Math.round((completedAtt / totalAtt) * 100) : 0}%`,
                                  }}
                                />
                                {failedAtt > 0 && (
                                  <div
                                    className="h-full bg-red-500 transition-all duration-150"
                                    style={{
                                      width: `${Math.round((failedAtt / totalAtt) * 100)}%`,
                                    }}
                                  />
                                )}
                              </div>
                              {repairingAttachments && repairStatus && (
                                <div className="text-[11px] text-amber-700 dark:text-amber-300">
                                  Repairing failed attachments ({repairStatus.completed}/{repairStatus.total})...
                                </div>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Reconciled Counters Grid */}
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs tabular-nums">
                          <div className="rounded-lg bg-white/80 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 px-3 py-2">
                            <div className="text-[11px] text-slate-500">Discovered</div>
                            <div className="font-bold text-sm">{importResult.totalDiscovered}</div>
                          </div>
                          <div className="rounded-lg bg-white/80 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 px-3 py-2">
                            <div className="text-[11px] text-slate-500">Already imported</div>
                            <div className="font-bold text-sm">{importResult.alreadyImportedCount}</div>
                          </div>
                          {(prevDeletedCount > 0 || restoredTotal > 0) && (
                            <div className="rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 px-3 py-2">
                              <div className="text-[11px] text-amber-700 dark:text-amber-400">Previously deleted</div>
                              <div className="font-bold text-sm text-amber-700 dark:text-amber-300">
                                {prevDeletedCount > 0 ? prevDeletedCount : restoredTotal}
                              </div>
                            </div>
                          )}
                          {restoredTotal > 0 && (
                            <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 px-3 py-2">
                              <div className="text-[11px] text-emerald-700 dark:text-emerald-400">
                                Restored
                              </div>
                              <div className="font-bold text-sm text-emerald-700 dark:text-emerald-300">
                                {restoredTotal}
                              </div>
                            </div>
                          )}
                          <div className="rounded-lg bg-white/80 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 px-3 py-2">
                            <div className="text-[11px] text-emerald-700 dark:text-emerald-400">
                              Imported
                            </div>
                            <div className="font-bold text-sm text-emerald-700 dark:text-emerald-300">
                              {newlyImportedTotal}
                              {importResult.updatedCount > 0
                                ? ` (+${importResult.updatedCount} upd)`
                                : ''}
                            </div>
                          </div>
                          <div className="rounded-lg bg-white/80 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 px-3 py-2">
                            <div className="text-[11px] text-slate-500">
                              Skipped
                              {importResult.invalidSkipped > 0 || importResult.intraBatchSkipped > 0
                                ? ` (${importResult.alreadyImportedCount} dup, ${importResult.invalidSkipped + importResult.intraBatchSkipped} empty/intra)`
                                : ''}
                            </div>
                            <div className="font-bold text-sm">{totalSkipped}</div>
                          </div>
                          <div className="rounded-lg bg-white/80 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 px-3 py-2">
                            <div className="text-[11px] text-slate-500">Failed</div>
                            <div
                              className={`font-bold text-sm ${
                                importResult.failedCount > 0 || failedAtt > 0
                                  ? 'text-red-600 dark:text-red-400'
                                  : ''
                              }`}
                            >
                              {importResult.failedCount} notes
                              {totalAtt > 0 ? ` · ${failedAtt} att.` : ''}
                            </div>
                          </div>
                          <div className="rounded-lg bg-white/80 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 px-3 py-2">
                            <div className="text-[11px] text-slate-500">Remaining</div>
                            <div className="font-bold text-sm">
                              {importResult.remainingExternalIds.length}
                            </div>
                          </div>
                        </div>

                        {importResult.importedCount + importResult.updatedCount > 0 &&
                          importResult.activeImportedCount === 0 && (
                            <div className="rounded-lg bg-slate-100/90 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 px-3 py-2 text-[11px] text-slate-700 dark:text-slate-200">
                              {importResult.archivedImportedCount > 0 &&
                              importResult.trashedImportedCount === 0
                                ? `These ${importResult.archivedImportedCount} imported Google Keep notes were archived in Google Keep, so they appear in Archive rather than the main Notes view.`
                                : importResult.trashedImportedCount > 0 &&
                                    importResult.archivedImportedCount === 0
                                  ? `These ${importResult.trashedImportedCount} imported Google Keep notes were trashed in Google Keep, so they appear in Trash.`
                                  : `Imported notes were placed in ${
                                      importResult.archivedImportedCount > 0 ? 'Archive' : 'Notes'
                                    }${
                                      importResult.trashedImportedCount > 0 ? ' / Trash' : ''
                                    } matching their Google Keep status.`}
                            </div>
                          )}

                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                          {isZeroImportedWithDeleted ? (
                            <button
                              type="button"
                              onClick={() => {
                                setRecoverDeleted(true);
                                executeImportRun({ recoverDeletedOverride: true });
                              }}
                              className="px-3.5 py-2 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              <span>
                                Restore &amp; Re-import {prevDeletedCount} Notes
                              </span>
                            </button>
                          ) : (
                            importResult.importedCount + importResult.updatedCount > 0 &&
                            (() => {
                              const targetSection: NavSection =
                                importResult.activeImportedCount > 0 ||
                                (importResult.archivedImportedCount === 0 &&
                                  importResult.trashedImportedCount === 0)
                                  ? 'notes'
                                  : importResult.archivedImportedCount > 0
                                    ? 'archive'
                                    : 'trash';
                              const btnLabel =
                                targetSection === 'archive'
                                  ? 'View in Archive'
                                  : targetSection === 'trash'
                                    ? 'View in Trash'
                                    : 'View My Notes';
                              return (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onViewImportedNotes
                                      ? onViewImportedNotes(targetSection)
                                      : onClose()
                                  }
                                  className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                                >
                                  {btnLabel}
                                </button>
                              );
                            })()
                          )}
                          {(failedRepairRecords.length > 0 || failedAtt > 0) && !attRunning && (
                            <button
                              type="button"
                              disabled={repairingAttachments}
                              onClick={() => handleRetryFailedAttachments()}
                              className="px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                            >
                              {repairingAttachments ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <RefreshCw className="w-3.5 h-3.5" />
                              )}
                              <span>
                                Retry Failed Attachments ({Math.max(failedRepairRecords.length, failedAtt)})
                              </span>
                            </button>
                          )}
                          {importResult.failedExternalIds.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                executeImportRun({
                                  onlyExternalIds: new Set(importResult.failedExternalIds),
                                  recoverDeletedOverride:
                                    recoverDeleted ||
                                    (importResult.restoredCount ?? 0) > 0 ||
                                    (importResult.previouslyDeletedCount ?? 0) > 0,
                                })
                              }
                              className="px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                            >
                              Retry Failed Notes ({importResult.failedExternalIds.length})
                            </button>
                          )}
                          {importResult.remainingExternalIds.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                executeImportRun({
                                  onlyExternalIds: new Set(importResult.remainingExternalIds),
                                })
                              }
                              className="px-3.5 py-2 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold"
                            >
                              Resume Remaining ({importResult.remainingExternalIds.length})
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setShowImportDetails((v) => !v)}
                            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold"
                          >
                            {showImportDetails ? 'Hide Details' : 'View Import Details'}
                          </button>
                          <button
                            type="button"
                            onClick={onClose}
                            className="px-3 py-2 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 ml-auto"
                          >
                            Close
                          </button>
                        </div>

                        {showImportDetails && (
                          <div className="rounded-lg bg-white/95 dark:bg-slate-900/85 border border-slate-200 dark:border-slate-800 p-3 space-y-3 text-[11px]">
                            <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-slate-700 dark:text-slate-200">
                              <span>Import Details &amp; Attachment Diagnostics</span>
                              <span className="tabular-nums text-slate-500">
                                Eligible: {importResult.totalEligible} · Intra-batch dup:{' '}
                                {importResult.intraBatchSkipped} · Invalid/empty:{' '}
                                {importResult.invalidSkipped}
                              </span>
                            </div>

                            {/* Per-attachment status breakdown */}
                            {attachmentItems.length > 0 && (
                              <div className="space-y-1.5">
                                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                                  <span>
                                    Attachments ({completedAtt} uploaded · {failedAtt} failed · {pendingAtt} pending)
                                  </span>
                                  {failedRepairRecords.length > 0 && !attRunning && (
                                    <button
                                      type="button"
                                      disabled={repairingAttachments}
                                      onClick={() => handleRetryFailedAttachments()}
                                      className="text-amber-700 dark:text-amber-300 hover:underline inline-flex items-center gap-1 disabled:opacity-50"
                                    >
                                      <RefreshCw className={`w-3 h-3 ${repairingAttachments ? 'animate-spin' : ''}`} />
                                      <span>Retry Failed</span>
                                    </button>
                                  )}
                                </div>
                                <div className="max-h-44 overflow-y-auto rounded-lg border border-slate-100 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                                  {attachmentItems.map((att) => (
                                    <div key={att.id} className="p-2 flex items-start justify-between gap-2">
                                      <div className="min-w-0 flex-1 space-y-0.5">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                          {att.kind === 'audio' ? (
                                            <Mic className="w-3 h-3 text-purple-500 shrink-0" />
                                          ) : (
                                            <ImageIcon className="w-3 h-3 text-orange-500 shrink-0" />
                                          )}
                                          <span className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                                            {att.filename}
                                          </span>
                                          <span className="text-slate-400 truncate">
                                            · {att.noteTitle}
                                          </span>
                                        </div>
                                        {att.error && (
                                          <div className="text-red-600 dark:text-red-400 break-words">
                                            {att.error}
                                          </div>
                                        )}
                                      </div>
                                      <span
                                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 capitalize ${
                                          att.status === 'uploaded'
                                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                            : att.status === 'failed'
                                              ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300'
                                              : att.status === 'retrying'
                                                ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                                                : att.status === 'uploading'
                                                  ? 'bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300'
                                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                                        }`}
                                      >
                                        {att.status === 'retrying'
                                          ? `Retrying (${att.attempts}/${att.maxAttempts})`
                                          : att.status === 'failed'
                                            ? `Failed (${att.attempts}/${att.maxAttempts})`
                                            : att.status}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {importResult.importLogs.length > 0 && (
                              <div className="max-h-36 overflow-y-auto space-y-1 divide-y divide-slate-100 dark:divide-slate-800/70">
                                {importResult.importLogs.slice(-25).map((entry, idx) => (
                                  <div key={`${entry.timestamp}-${idx}`} className="pt-1 flex items-start gap-2">
                                    <span className="text-[10px] text-slate-400 tabular-nums shrink-0">
                                      {new Date(entry.timestamp).toLocaleTimeString()}
                                    </span>
                                    <span
                                      className={`font-semibold shrink-0 ${
                                        entry.level === 'error'
                                          ? 'text-red-600 dark:text-red-400'
                                          : entry.level === 'warning'
                                            ? 'text-amber-600 dark:text-amber-400'
                                            : entry.level === 'success'
                                              ? 'text-emerald-600 dark:text-emerald-400'
                                              : 'text-slate-600 dark:text-slate-300'
                                      }`}
                                    >
                                      [{entry.stage}]
                                    </span>
                                    <span className="text-slate-600 dark:text-slate-300 break-words">
                                      {entry.message}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        {importResult.errors.length > 0 && !showImportDetails && (
                          <div className="rounded-lg bg-amber-100/70 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900/50 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200 space-y-1">
                            <div className="font-semibold">
                              Attachment / Note Warnings ({importResult.errors.length})
                            </div>
                            <ul className="list-disc pl-4 space-y-0.5">
                              {importResult.errors.slice(0, 3).map((errText, idx) => (
                                <li key={idx} className="break-words">
                                  {errText}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </section>
              )}
            </>
          ) : activeTab === 'manage' ? (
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
                            openConfirmDeleteModal({ kind: 'selected', targets });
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
                          openConfirmDeleteModal({ kind: 'all', targets: importedNotes })
                        }
                        className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete All Imported ({importedNotes.length})</span>
                      </button>
                    </div>
                  </div>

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
                              {n.isArchived && !n.isInTrash && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 inline-flex items-center gap-1 shrink-0">
                                  <Archive className="w-2.5 h-2.5" />
                                  Archived
                                </span>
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
          ) : (
            /* Import History Tab */
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">Google Keep Import History</h3>
                <button
                  type="button"
                  onClick={loadImportHistory}
                  disabled={loadingHistory}
                  className="text-xs font-semibold text-purple-600 dark:text-purple-400 hover:underline inline-flex items-center gap-1"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingHistory ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              </div>
              {loadingHistory && history.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">Loading history...</div>
              ) : history.length === 0 ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-8 text-center space-y-2">
                  <Clock className="w-7 h-7 mx-auto text-slate-400" />
                  <p className="text-sm font-semibold">No import runs recorded yet</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Your Google Keep API and Google Takeout imports will appear here.
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                  {history.map((item) => (
                    <div key={item.id} className="p-3.5 text-xs space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {item.source} · {item.filename || item.accountEmail}
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-semibold capitalize ${
                            item.status === 'completed'
                              ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                              : item.status === 'interrupted' || item.status === 'partial'
                                ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                                : 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300'
                          }`}
                        >
                          {item.status}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        <span>Found: {item.totalFound}</span>
                        <span>Imported: {item.importedCount}</span>
                        {item.updatedCount > 0 && <span>Updated: {item.updatedCount}</span>}
                        <span>Skipped: {item.skippedDuplicates}</span>
                        {(item.attachmentsTotal || 0) > 0 && (
                          <span
                            className={
                              (item.attachmentsFailed || 0) > 0
                                ? 'text-amber-700 dark:text-amber-300 font-medium'
                                : ''
                            }
                          >
                            Attachments: {item.attachmentsCompleted ?? 0}/{item.attachmentsTotal}
                            {(item.attachmentsFailed || 0) > 0
                              ? ` (${item.attachmentsFailed} failed)`
                              : ''}
                          </span>
                        )}
                        {item.failedCount > 0 && (
                          <span className="text-red-600 dark:text-red-400">
                            Failed: {item.failedCount}
                          </span>
                        )}
                        <span className="ml-auto">
                          {new Date(item.createdAt).toLocaleString()}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>

        {/* Explicit Confirmation Dialog for Deleting Imported Notes */}
        {confirmDelete && (() => {
          const totalCount = deleteResult
            ? deleteResult.total
            : deleteProgress
              ? deleteProgress.total
              : confirmDelete.targets.length;
          const succeededCount = deleteResult
            ? deleteResult.succeededIds.length
            : deleteProgress
              ? deleteProgress.succeeded
              : 0;
          const failedCount = deleteResult
            ? deleteResult.failedItems.length
            : deleteProgress
              ? deleteProgress.failed
              : 0;
          const currentCount = deleteResult
            ? deleteResult.succeededIds.length + deleteResult.failedItems.length
            : deleteProgress
              ? deleteProgress.current
              : 0;
          const hasFinished = Boolean(deleteResult) && !deleting;
          const isFullSuccess =
            hasFinished &&
            !deleteError &&
            !deleteResult?.cancelled &&
            failedCount === 0 &&
            succeededCount >= totalCount;
          const pct =
            totalCount <= 0
              ? 0
              : isFullSuccess
                ? 100
                : Math.min(99, Math.floor((currentCount / totalCount) * 100));

          return (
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
                  <div className="space-y-1 min-w-0">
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

                {(deleting || hasFinished) && (
                  <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                        {deleting ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-red-600" />
                        ) : isFullSuccess ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                        ) : failedCount > 0 && succeededCount === 0 ? (
                          <AlertTriangle className="w-3.5 h-3.5 text-red-600" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                        )}
                        {deleting
                          ? currentCount === 0
                            ? 'Starting deletion...'
                            : 'Deleting imported notes...'
                          : isFullSuccess
                            ? 'Completed'
                            : deleteResult?.cancelled
                              ? 'Stopped'
                              : failedCount > 0 && succeededCount === 0
                                ? 'Deletion failed'
                                : 'Completed with errors'}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                        {currentCount} / {totalCount} ({pct}%)
                      </span>
                    </div>

                    <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full transition-all duration-200 ${
                          isFullSuccess
                            ? 'bg-emerald-600'
                            : failedCount > 0 && succeededCount === 0
                              ? 'bg-red-600'
                              : failedCount > 0
                                ? 'bg-amber-500'
                                : 'bg-red-600'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>

                    {(succeededCount > 0 || failedCount > 0) && (
                      <div className="flex items-center justify-between text-[11px] font-medium tabular-nums">
                        <span className="text-emerald-600 dark:text-emerald-400">
                          Deleted: {succeededCount}
                        </span>
                        {failedCount > 0 && (
                          <span className="text-red-600 dark:text-red-400">
                            Failed: {failedCount}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {!deleting && (deleteError || (deleteResult && (deleteResult.failedItems.length > 0 || deleteResult.cancelled))) && (
                  <div className="space-y-2">
                    <div
                      className={`rounded-xl border p-3 text-xs ${
                        failedCount > 0 && succeededCount === 0
                          ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900/60 text-rose-900 dark:text-rose-200'
                          : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/60 text-amber-900 dark:text-amber-200'
                      }`}
                    >
                      <p className="font-semibold">
                        {deleteError
                          ? deleteError
                          : deleteResult?.cancelled
                            ? `Stopped after deleting ${succeededCount} imported ${succeededCount === 1 ? 'note' : 'notes'}.`
                            : `${succeededCount} deleted, ${failedCount} failed.`}
                      </p>
                      {failedCount > 0 && (
                        <p className="mt-0.5 text-[11px] opacity-90">
                          Completed deletions are already saved. Click Retry Failed to finish the remaining notes.
                        </p>
                      )}
                    </div>

                    {deleteResult && deleteResult.failedItems.length > 0 && (
                      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#171920] max-h-32 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800">
                        {deleteResult.failedItems.slice(0, 30).map((item) => (
                          <div key={item.noteId} className="px-3 py-2 text-[11px] flex flex-col gap-0.5">
                            <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                              {item.title?.trim() || `Note (${item.noteId.slice(0, 12)})`}
                            </span>
                            <span className="text-red-600 dark:text-red-400">{item.error}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  {deleting ? (
                    <button
                      type="button"
                      onClick={() => deleteAbortRef.current?.abort()}
                      className="px-3.5 py-2 rounded-xl text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      Stop Remaining
                    </button>
                  ) : hasFinished || deleteError ? (
                    <>
                      {failedCount > 0 && (
                        <button
                          type="button"
                          onClick={handleRetryFailedImportedDelete}
                          className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>Retry Failed ({failedCount})</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={closeConfirmDeleteModal}
                        className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-semibold"
                      >
                        Close
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={closeConfirmDeleteModal}
                        className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleExecuteConfirmedDelete}
                        className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <span>
                          {confirmDelete.kind === 'all'
                            ? 'Delete All Imported'
                            : 'Delete Selected'}
                        </span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })()}

        {/* Explicit Confirmation Prompt for Restoring Previously Deleted Google Keep Notes */}
        {confirmRestoreDeleted && (
          <div className="absolute inset-0 z-20 flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs">
            <div
              role="alertdialog"
              aria-modal="true"
              className="w-full max-w-md rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl p-5 space-y-4"
            >
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                  <RefreshCw className="w-4 h-4" />
                </div>
                <div className="space-y-1.5 min-w-0">
                  <h3 className="font-display font-bold text-sm sm:text-base">
                    Re-import permanently deleted notes from Google Keep?
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    These {confirmRestoreDeleted.count} Google Keep{' '}
                    {confirmRestoreDeleted.count === 1 ? 'note was' : 'notes were'} permanently deleted from Tonygists Keep (workspace &amp; Trash), but copies still exist in your Google Keep source ({connectedEmail || 'Google Keep'}). Pull fresh copies back into Tonygists Keep, or click Cancel to keep them deleted here.
                  </p>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setConfirmRestoreDeleted(null)}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmRestoreDeleted(null);
                    setRecoverDeleted(true);
                    executeImportRun({ recoverDeletedOverride: true });
                  }}
                  className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>
                    Re-import {confirmRestoreDeleted.count}{' '}
                    {confirmRestoreDeleted.count === 1 ? 'Note' : 'Notes'}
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
