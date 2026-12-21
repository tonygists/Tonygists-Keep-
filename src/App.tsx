import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import {
  Check,
  CheckSquare,
  Copy,
  Image as ImageIcon,
  Loader2,
  Mic,
  PenTool,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { AboutKeepModal } from './components/AboutKeepModal';
import { AdminApkManagerModal } from './components/AdminApkManagerModal';
import { AdminPromotionModal } from './components/AdminPromotionModal';
import {
  BulkDeleteConfirmModal,
  type BulkDeleteModalMode,
} from './components/BulkDeleteConfirmModal';
import { EditLabelsModal } from './components/EditLabelsModal';
import { FloatingAddFab } from './components/FloatingAddFab';
import { GoogleKeepImportModal } from './components/GoogleKeepImportModal';
import { GreetingCard } from './components/GreetingCard';
import { NoteCard } from './components/NoteCard';
import { NoteEditorModal } from './components/NoteEditorModal';
import {
  PremiumUpgradeModal,
  type PaymentVerificationBanner,
} from './components/PremiumUpgradeModal';
import { PromotionalBanner } from './components/PromotionalBanner';
import { SettingsModal } from './components/SettingsModal';
import { SharedNoteView } from './components/SharedNoteView';
import { SideDrawer } from './components/SideDrawer';
import { SignInView } from './components/SignInView';
import { TopSearchBar } from './components/TopSearchBar';
import {
  api,
  isCloudHttpUri,
  isLocalDeviceUri,
  setAdminSessionToken,
  setGlobalSessionRevokedHandler,
} from './lib/api';
import {
  broadcastGlobalLogout,
  clearAllUserCaches,
  getStoredAuthSession,
  setActiveAuthSessionUid,
  setStoredAuthSession,
  subscribeGlobalLogoutEvents,
  type StoredAuthSession,
} from './lib/authSession';
import { copyTextToClipboard } from './lib/clipboard';
import { safeRandomId } from './lib/id';
import { cacheMediaDataUrl } from './lib/mediaCache';
import {
  getAllPendingUploads,
  releaseUploadLock,
  removePendingUpload,
  tryAcquireUploadLock,
  updatePendingUploadStatus,
} from './lib/offlineAttachments';
import {
  firebaseAuth,
  getFirebaseIdToken,
  signInWithGoogleIdentity,
  signOutGoogleIdentity,
} from './lib/firebase';
import {
  cancelBackgroundKeepAttachments,
  cancelBackgroundKeepImport,
  clearGoogleKeepAuthCache,
  getBackgroundKeepImportSnapshot,
  hydrateBackgroundKeepImportForUser,
  resumeBackgroundKeepImport,
  subscribeBackgroundKeepImport,
  type BackgroundKeepImportState,
} from './lib/googleKeepImport';
import {
  batchDeleteNotesForeverInFirestore,
  batchRestoreFromTrashInFirestore,
  batchTrashNotesInFirestore,
  batchUpdateNotesInFirestore,
  cleanupExpiredTrashInFirestore,
  createNoteInFirestore,
  deleteNoteForeverInFirestore,
  emptyTrashInFirestore,
  refreshNotesForUserInFirestore,
  removeLabelFromNotesInFirestore,
  renameLabelAcrossNotesInFirestore,
  restoreAllTrashInFirestore,
  saveLocalCachedNotes,
  subscribeToEntitlement,
  subscribeToFirestoreSessionState,
  subscribeToKeepTombstones,
  subscribeToNotes,
  updateNoteInFirestore,
  writeGlobalLogoutMarkerInFirestore,
  type BulkNoteOperationProgress,
  type BulkNoteOperationResult,
} from './lib/firestoreNotes';
import type { SearchNavTarget } from './lib/searchMatch';
import type {
  EntitlementState,
  NavSection,
  Note,
  NoteType,
  SaveStatus,
  SearchTypeFilter,
  ShareInfo,
  UserPreferences,
} from './types';

const DEFAULT_LABELS = ['Personal', 'Work', 'Ideas', 'Shopping'];
const PAGE_SIZE = 60;

export default function App() {
  const initialUrlState = useMemo(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const secParam = params.get('section');
      const section: NavSection =
        secParam === 'reminders' || secParam === 'archive' || secParam === 'trash' || secParam === 'label'
          ? secParam
          : 'notes';
      const label = section === 'label' ? params.get('label') || '' : '';
      const modal = params.get('modal') || '';
      return {
        shared: params.get('shared'),
        section,
        label,
        modal,
      };
    } catch {
      return { shared: null, section: 'notes' as NavSection, label: '', modal: '' };
    }
  }, []);
  const sharedToken = initialUrlState.shared;

  const [authLoading, setAuthLoading] = useState(true);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [logoutNotice, setLogoutNotice] = useState<{
    kind: 'info' | 'warning';
    message: string;
  } | null>(null);
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(null);
  const [activeSessionState, setActiveSessionState] = useState<StoredAuthSession | null>(null);

  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const [storageBytes, setStorageBytes] = useState(0);
  const [firestoreEntitlement, setFirestoreEntitlement] = useState<EntitlementState>({
    tier: 'free',
    hasPremiumAccess: false,
    label: 'Standard Plan',
    currentPeriodEndMs: null,
  });
  const [backendAccess, setBackendAccess] = useState<EntitlementState | null>(null);

  const entitlement: EntitlementState = useMemo(() => {
    if (backendAccess?.tier === 'admin' || backendAccess?.isAdmin) {
      return backendAccess;
    }
    if (firestoreEntitlement.tier === 'admin') {
      return {
        ...firestoreEntitlement,
        isAdmin: true,
        isAdminEmail: true,
        paystackConfigured: backendAccess?.paystackConfigured,
        paystackPublicKey: backendAccess?.paystackPublicKey,
        r2Configured: backendAccess?.r2Configured,
        r2PublicUrl: backendAccess?.r2PublicUrl,
      };
    }
    if (backendAccess?.hasPremiumAccess) {
      return backendAccess;
    }
    if (firestoreEntitlement.hasPremiumAccess) {
      return {
        ...firestoreEntitlement,
        paystackConfigured: backendAccess?.paystackConfigured,
        paystackPublicKey: backendAccess?.paystackPublicKey,
        r2Configured: backendAccess?.r2Configured,
        r2PublicUrl: backendAccess?.r2PublicUrl,
      };
    }
    return backendAccess || firestoreEntitlement;
  }, [backendAccess, firestoreEntitlement]);

  // Workspace UI state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<NavSection>(initialUrlState.section);
  const [activeLabel, setActiveLabel] = useState(initialUrlState.label);
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<SearchTypeFilter>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  // Cloud Firestore notes & shares
  const [notes, setNotes] = useState<Note[]>([]);
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [sharesMap, setSharesMap] = useState<Record<string, ShareInfo>>({});
  const [attachmentFallbacks, setAttachmentFallbacks] = useState<Record<string, string>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deletedKeepIds, setDeletedKeepIds] = useState<Set<string>>(new Set());

  // Bulk deletion & selection state
  const [bulkDeleteModalOpen, setBulkDeleteModalOpen] = useState(false);
  const [bulkDeleteModalMode, setBulkDeleteModalMode] = useState<BulkDeleteModalMode>('trash_selected');
  const [bulkTargetSnapshot, setBulkTargetSnapshot] = useState<{
    mode: BulkDeleteModalMode;
    targetCount: number;
    initialIds?: string[];
  } | null>(null);
  const [isBulkProcessing, setIsBulkProcessing] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<BulkNoteOperationProgress | null>(null);
  const [bulkResult, setBulkResult] = useState<BulkNoteOperationResult | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const bulkAbortControllerRef = useRef<AbortController | null>(null);

  // Editor & modals
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [searchNavTarget, setSearchNavTarget] = useState<SearchNavTarget | null>(null);
  const [initialEditorAction, setInitialEditorAction] = useState<
    'image' | 'drawing' | 'audio' | 'list' | null
  >(null);
  const [editLabelsOpen, setEditLabelsOpen] = useState(initialUrlState.modal === 'edit-labels');
  const [settingsOpen, setSettingsOpen] = useState(initialUrlState.modal === 'settings');
  const [aboutOpen, setAboutOpen] = useState(initialUrlState.modal === 'about');
  const [adminApkOpen, setAdminApkOpen] = useState(
    initialUrlState.modal === 'android-app-download-management'
  );
  const [adminPromoOpen, setAdminPromoOpen] = useState(
    initialUrlState.modal === 'homepage-promotions'
  );
  const [premiumModalOpen, setPremiumModalOpen] = useState(
    initialUrlState.modal === 'premium-access'
  );
  const [premiumInitialTab, setPremiumInitialTab] = useState<'upgrade' | 'pin'>('upgrade');
  const [googleKeepImportOpen, setGoogleKeepImportOpen] = useState(
    initialUrlState.modal === 'import-google-keep'
  );
  const [googleKeepImportTab, setGoogleKeepImportTab] = useState<'import' | 'manage' | 'history'>(
    'import'
  );
  const [googleKeepSourceMode, setGoogleKeepSourceMode] = useState<'google_account' | 'takeout'>(
    'google_account'
  );
  const [googleKeepReimportMode, setGoogleKeepReimportMode] = useState<
    'skip_existing' | 'update_imported'
  >('skip_existing');
  const [keepHistoryRefreshKey, setKeepHistoryRefreshKey] = useState(0);
  const [bgKeepState, setBgKeepState] = useState<BackgroundKeepImportState>(() =>
    getBackgroundKeepImportSnapshot()
  );
  const lastMergedBgSeqRef = useRef(0);
  const lastBgHistorySeqRef = useRef(0);
  const allLabelsRef = useRef<string[]>(DEFAULT_LABELS);
  const deletedKeepIdsRef = useRef<Set<string>>(deletedKeepIds);
  deletedKeepIdsRef.current = deletedKeepIds;
  const [paymentBanner, setPaymentBanner] = useState<PaymentVerificationBanner | null>(null);
  const [promoRefreshKey, setPromoRefreshKey] = useState(0);
  const [hasActiveApk, setHasActiveApk] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [manualCopyDialog, setManualCopyDialog] = useState<{
    text: string;
    label: string;
    error: string;
  } | null>(null);

  // Sync & connectivity state
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [isSyncing, setIsSyncing] = useState(false);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [sharingOverride, setSharingOverride] = useState<string | null>(sharedToken);

  const debounceTimersRef = useRef<Map<string, number>>(new Map());
  const pendingPatchesRef = useRef<Map<string, Partial<Note>>>(new Map());
  const notifiedRemindersRef = useRef<Set<string>>(new Set());
  const cleanedTrashOnBootRef = useRef(false);
  const reconciledNotesRef = useRef<Set<string>>(new Set());
  const verifiedPaystackRef = useRef<string | null>(null);
  const activeMatchByNoteRef = useRef<Record<string, number>>({});
  const notesRef = useRef<Note[]>(notes);
  notesRef.current = notes;
  const entitlementRef = useRef<EntitlementState>(entitlement);
  entitlementRef.current = entitlement;
  const syncOfflineQueueRef = useRef<(() => Promise<void>) | null>(null);
  const syncedBootQueueForUidRef = useRef<string | null>(null);
  const signingOutRef = useRef(false);
  const interactiveLoginPendingRef = useRef(false);
  const activeUidRef = useRef<string | null>(null);
  const activeSessionRef = useRef<StoredAuthSession | null>(null);
  activeUidRef.current = fbUser?.uid || null;
  activeSessionRef.current = activeSessionState;

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((cur) => (cur === msg ? null : cur));
    }, 3500);
  }, []);

  const handleCopyText = useCallback(
    async (text: string, label = 'Text') => {
      const res = await copyTextToClipboard(text);
      if (res.ok) {
        showToast('Copied successfully!');
      } else {
        setManualCopyDialog({
          text,
          label,
          error:
            res.error ||
            'Clipboard access was denied. Select the text below and press Ctrl+C / Cmd+C or long-press Copy.',
        });
      }
    },
    [showToast]
  );

  // Theme application
  useEffect(() => {
    const mode = preferences?.theme || 'system';
    const root = document.documentElement;
    const hasMatchMedia = typeof window !== 'undefined' && typeof window.matchMedia === 'function';
    const apply = () => {
      const prefersDark = hasMatchMedia
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : false;
      const shouldDark = mode === 'dark' || (mode === 'system' && prefersDark);
      root.classList.toggle('dark', shouldDark);
    };
    apply();

    if (mode === 'system' && hasMatchMedia) {
      const mql = window.matchMedia('(prefers-color-scheme: dark)');
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', apply);
        return () => mql.removeEventListener('change', apply);
      }
    }
  }, [preferences?.theme]);

  // Online/offline listeners
  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      setSaveStatus('saved');
      syncOfflineQueueRef.current?.().catch(() => {});
    };
    const onOffline = () => {
      setIsOnline(false);
      setSaveStatus('offline');
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const forceLocalSignOut = useCallback(
    async (opts: {
      uid?: string | null;
      source?: 'local' | 'remote';
      message?: string;
    }) => {
      const targetUid = opts.uid || activeUidRef.current;

      for (const timer of debounceTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      debounceTimersRef.current.clear();
      pendingPatchesRef.current.clear();

      if (bulkAbortControllerRef.current) {
        try {
          bulkAbortControllerRef.current.abort();
        } catch {}
        bulkAbortControllerRef.current = null;
      }

      cancelBackgroundKeepImport();
      cancelBackgroundKeepAttachments();
      clearGoogleKeepAuthCache();
      setAdminSessionToken(null);
      setActiveAuthSessionUid(null);
      setActiveSessionState(null);
      if (targetUid) {
        clearAllUserCaches(targetUid);
      }

      setEditingNoteId(null);
      setSettingsOpen(false);
      setGoogleKeepImportOpen(false);
      setPremiumModalOpen(false);
      setBulkDeleteModalOpen(false);
      setEditLabelsOpen(false);
      setAdminApkOpen(false);
      setAdminPromoOpen(false);

      setFbUser(null);
      setNotes([]);
      setPreferences(null);
      setSharesMap({});
      setBackendAccess(null);
      setFirestoreEntitlement({
        tier: 'free',
        hasPremiumAccess: false,
        label: 'Standard Plan',
        currentPeriodEndMs: null,
      });
      setAttachmentFallbacks({});
      setDeletedKeepIds(new Set());
      setSelectedIds(new Set());
      cleanedTrashOnBootRef.current = false;
      reconciledNotesRef.current.clear();
      syncedBootQueueForUidRef.current = null;

      if (opts.message) {
        setLogoutNotice({
          kind: opts.source === 'remote' ? 'warning' : 'info',
          message: opts.message,
        });
      }

      try {
        await signOutGoogleIdentity();
      } catch {
        // Ignore Google Identity sign-out errors during cleanup
      }
    },
    []
  );

  // Firebase Auth listener with authoritative session verification & timeout fallback
  useEffect(() => {
    if (!firebaseAuth) {
      setAuthError('Authentication service could not initialize in this browser. Please refresh or try another browser.');
      setAuthLoading(false);
      return;
    }

    let resolved = false;
    let unmounted = false;
    const timeoutId = window.setTimeout(() => {
      if (!resolved) {
        resolved = true;
        setAuthLoading(false);
      }
    }, 8000);

    const unsub = onAuthStateChanged(
      firebaseAuth,
      (user) => {
        resolved = true;
        window.clearTimeout(timeoutId);
        if (!user) {
          setFbUser(null);
          setActiveSessionState(null);
          setActiveAuthSessionUid(null);
          setAuthLoading(false);
          clearGoogleKeepAuthCache();
          setAdminSessionToken(null);
          setNotes([]);
          setPreferences(null);
          setSharesMap({});
          setBackendAccess(null);
          setAttachmentFallbacks({});
          setDeletedKeepIds(new Set());
          setEditingNoteId(null);
          cleanedTrashOnBootRef.current = false;
          reconciledNotesRef.current.clear();
          syncedBootQueueForUidRef.current = null;
          return;
        }

        if (signingOutRef.current) {
          return;
        }

        const mode: 'login' | 'resume' = interactiveLoginPendingRef.current ? 'login' : 'resume';
        interactiveLoginPendingRef.current = false;
        if (mode === 'login') {
          setLogoutNotice(null);
        }

        // Skip redundant resume handshake if the exact same UID session is already active
        if (
          mode === 'resume' &&
          activeSessionRef.current?.uid === user.uid &&
          activeSessionRef.current?.sessionToken
        ) {
          setFbUser(user);
          setAuthLoading(false);
          return;
        }

        const stored = getStoredAuthSession(user.uid);
        setActiveAuthSessionUid(user.uid);

        void (async () => {
          try {
            const issued = await api.establishSession(mode, stored?.sessionToken);
            if (unmounted || signingOutRef.current) return;
            const nextSession: StoredAuthSession = {
              uid: user.uid,
              sessionToken: issued.sessionToken,
              refreshToken: issued.refreshToken,
              sessionId: issued.sessionId,
              sessionVersion: issued.sessionVersion,
              revokedBeforeMs: issued.revokedBeforeMs,
              establishedAtMs: Date.now(),
            };
            setStoredAuthSession(nextSession);
            setActiveSessionState(nextSession);
            setFbUser(user);
            setAuthLoading(false);
          } catch (err: any) {
            if (unmounted || signingOutRef.current) return;
            if (err?.code === 'SESSION_REVOKED') {
              await forceLocalSignOut({
                uid: user.uid,
                source: 'remote',
                message:
                  'Your session was signed out from another tab or device. Please sign in again.',
              });
              setAuthLoading(false);
              return;
            }
            if (stored?.sessionToken) {
              setActiveSessionState(stored);
            }
            setFbUser(user);
            setAuthLoading(false);
          }
        })();
      },
      (err) => {
        resolved = true;
        window.clearTimeout(timeoutId);
        console.error('Firebase Auth state listener error:', err);
        setAuthError('Unable to verify sign-in status. You can sign in again below.');
        setAuthLoading(false);
      }
    );

    return () => {
      unmounted = true;
      window.clearTimeout(timeoutId);
      unsub();
    };
  }, [forceLocalSignOut]);

  // Multi-channel live global sign-out watchers (BroadcastChannel, storage, SSE, WebSocket, Firestore, API 401)
  useEffect(() => {
    const uid = fbUser?.uid;
    if (!uid) {
      setGlobalSessionRevokedHandler(null);
      return;
    }

    let cancelled = false;
    let cleanupEvents: (() => void) | null = null;

    const handleRemoteRevocation = () => {
      if (cancelled || signingOutRef.current) return;
      void forceLocalSignOut({
        uid,
        source: 'remote',
        message: 'Your session was signed out from another tab or device. Please sign in again.',
      });
    };

    setGlobalSessionRevokedHandler((info) => {
      if (info.uid && info.uid !== uid) return;
      handleRemoteRevocation();
    });

    const unsubFirestoreSession = subscribeToFirestoreSessionState(
      uid,
      {
        sessionCreatedAtMs: activeSessionState?.establishedAtMs || Date.now(),
        sessionVersion: activeSessionState?.sessionVersion || 1,
      },
      () => {
        handleRemoteRevocation();
      }
    );

    void getFirebaseIdToken(false)
      .catch(() => '')
      .then((firebaseToken) => {
        if (cancelled) return;
        cleanupEvents = subscribeGlobalLogoutEvents(uid, {
          sessionToken: activeSessionState?.sessionToken,
          firebaseToken: firebaseToken || undefined,
          checkStatusFn: async () => {
            try {
              await api.getSessionStatus();
              return { revoked: false };
            } catch (err: any) {
              if (err?.code === 'SESSION_REVOKED' || err?.status === 401) {
                return { revoked: true, reason: err?.code || 'SESSION_REVOKED' };
              }
              return { revoked: false };
            }
          },
          onRevoked: () => {
            handleRemoteRevocation();
          },
        });
      });

    return () => {
      cancelled = true;
      setGlobalSessionRevokedHandler(null);
      unsubFirestoreSession();
      cleanupEvents?.();
    };
  }, [
    fbUser?.uid,
    activeSessionState?.sessionToken,
    activeSessionState?.sessionVersion,
    activeSessionState?.establishedAtMs,
    forceLocalSignOut,
  ]);

  // Real-time Firestore notes & entitlement subscriptions + companion preferences/shares/billing
  useEffect(() => {
    if (!fbUser) return;
    setLoadingNotes(true);
    setIsSyncing(true);

    const unsubNotes = subscribeToNotes(
      fbUser.uid,
      (incoming) => {
        setNotes(incoming);
        setLoadingNotes(false);
        setIsSyncing(false);
        setSaveStatus(navigator.onLine ? 'saved' : 'offline');
      },
      (err) => {
        setLoadingNotes(false);
        setIsSyncing(false);
        setSaveStatus('error');
        showToast(err.message || 'Unable to sync notes from Tonygists Keep Cloud.');
      }
    );

    const unsubEntitlement = subscribeToEntitlement(
      fbUser.uid,
      fbUser.email,
      fbUser.emailVerified,
      (state) => setFirestoreEntitlement(state)
    );

    const unsubKeepTombstones = subscribeToKeepTombstones(
      fbUser.uid,
      (tombstones) => {
        setDeletedKeepIds(tombstones);
      }
    );

    api
      .getBillingStatus()
      .then((access) => setBackendAccess(access))
      .catch(() => {});

    // Handle Paystack checkout callback return (?paystack_callback=1&reference=...)
    const params = new URLSearchParams(window.location.search);
    const paystackRef = params.get('reference') || params.get('trxref');
    if (paystackRef && verifiedPaystackRef.current !== paystackRef) {
      verifiedPaystackRef.current = paystackRef;
      setPremiumInitialTab('upgrade');
      setPremiumModalOpen(true);
      setPaymentBanner({
        status: 'verifying',
        message: 'Verifying your Paystack payment with Tonygists Keep...',
      });
      api
        .verifyBillingPayment(paystackRef)
        .then((res) => {
          if (res.access) setBackendAccess(res.access);
          setPaymentBanner({
            status: res.verified ? 'success' : 'failed',
            message:
              res.message ||
              (res.verified
                ? 'Paystack payment verified! Premium unlocked.'
                : 'Payment was not completed.'),
          });
        })
        .catch((err: any) => {
          setPaymentBanner({
            status: 'failed',
            message: err?.message || 'Unable to verify Paystack transaction.',
          });
        })
        .finally(() => {
          const cleanedUrl = new URL(window.location.href);
          cleanedUrl.searchParams.delete('reference');
          cleanedUrl.searchParams.delete('trxref');
          cleanedUrl.searchParams.delete('paystack_callback');
          window.history.replaceState({}, '', cleanedUrl.pathname + cleanedUrl.search);
        });
    }

    api
      .getPreferences()
      .then((res) => {
        setPreferences(res.preferences);
        setStorageBytes(res.storageBytes);
        setViewMode(res.preferences.defaultView || 'grid');
      })
      .catch(() => {
        setPreferences({
          uid: fbUser.uid,
          email: fbUser.email || '',
          name: fbUser.displayName || 'Tonygists Keep User',
          avatarUrl: fbUser.photoURL || '',
          theme: 'system',
          defaultView: 'grid',
          notificationsEnabled: true,
          trashRetentionPeriod: 'Keep for 30 Days',
          customLabels: DEFAULT_LABELS,
          updatedAt: Date.now(),
        });
      });

    api
      .getMyShares()
      .then((res) => {
        const map: Record<string, ShareInfo> = {};
        for (const s of res.shares) {
          map[s.noteId] = s;
        }
        setSharesMap(map);
      })
      .catch(() => {});

    api
      .getPublicApk()
      .then((res) => {
        setHasActiveApk(Boolean(res?.release?.isActive));
      })
      .catch(() => {});

    return () => {
      unsubNotes();
      unsubEntitlement();
      unsubKeepTombstones();
    };
  }, [fbUser, showToast]);

  // Subscribe to module-level background Google Keep import runner & hydrate durable job state
  useEffect(() => {
    return subscribeBackgroundKeepImport((snap) => {
      setBgKeepState(snap);
    });
  }, []);

  useEffect(() => {
    const uid = fbUser?.uid;
    if (!uid) return;
    let cancelled = false;
    void hydrateBackgroundKeepImportForUser(uid).then((hydrated) => {
      if (cancelled || !hydrated) return;
      // Only auto-resume jobs that were interrupted by reload/crash or waiting for network when online
      if (
        (hydrated.status === 'interrupted' || hydrated.status === 'paused_offline') &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        void resumeBackgroundKeepImport({
          uid,
          userEmail: fbUser.email || '',
          existingNotes: notesRef.current,
          existingLabels: allLabelsRef.current,
          deletedKeepIds: deletedKeepIdsRef.current,
          jobOverride: hydrated,
          onAddLabels: async (newLabels) => {
            const next = Array.from(new Set([...allLabelsRef.current, ...newLabels]));
            await handleUpdatePreferences({ customLabels: next });
          },
          onRegisterFallback: (primary, fallback) =>
            setAttachmentFallbacks((prev) => ({ ...prev, [primary]: fallback })),
          onShowToast: showToast,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [fbUser?.uid, fbUser?.email, showToast]);

  useEffect(() => {
    if (!fbUser || !isOnline) return;
    if (
      bgKeepState.uid === fbUser.uid &&
      !bgKeepState.running &&
      bgKeepState.status === 'paused_offline' &&
      bgKeepState.resumableHasParsedNotes
    ) {
      void resumeBackgroundKeepImport({
        uid: fbUser.uid,
        userEmail: fbUser.email || '',
        existingNotes: notesRef.current,
        existingLabels: allLabelsRef.current,
        deletedKeepIds: deletedKeepIdsRef.current,
        onAddLabels: async (newLabels) => {
          const next = Array.from(new Set([...allLabelsRef.current, ...newLabels]));
          await handleUpdatePreferences({ customLabels: next });
        },
        onRegisterFallback: (primary, fallback) =>
          setAttachmentFallbacks((prev) => ({ ...prev, [primary]: fallback })),
        onShowToast: showToast,
      });
    }
  }, [
    fbUser,
    isOnline,
    bgKeepState.uid,
    bgKeepState.running,
    bgKeepState.status,
    bgKeepState.resumableHasParsedNotes,
    showToast,
  ]);

  useEffect(() => {
    if (!fbUser || bgKeepState.uid !== fbUser.uid) return;
    if (bgKeepState.lastSavedNotesSeq > lastMergedBgSeqRef.current) {
      lastMergedBgSeqRef.current = bgKeepState.lastSavedNotesSeq;
      const incoming = bgKeepState.lastSavedNotes;
      if (incoming.length > 0) {
        setLoadingNotes(false);
        setNotes((prev) => {
          const map = new Map(prev.map((n) => [n.id, n]));
          for (const n of incoming) {
            map.set(n.id, n);
          }
          const combined = Array.from(map.values()).sort((a, b) => {
            if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
            return b.updatedAt - a.updatedAt;
          });
          saveLocalCachedNotes(fbUser.uid, combined);
          return combined;
        });
      }
      const missingLabels = bgKeepState.lastDiscoveredLabels.filter(
        (l) => !allLabelsRef.current.includes(l)
      );
      if (missingLabels.length > 0) {
        const next = Array.from(new Set([...allLabelsRef.current, ...missingLabels]));
        void handleUpdatePreferences({ customLabels: next });
      }
    }
    if (bgKeepState.historySeq > lastBgHistorySeqRef.current) {
      lastBgHistorySeqRef.current = bgKeepState.historySeq;
      setKeepHistoryRefreshKey((k) => k + 1);
    }
  }, [
    fbUser,
    bgKeepState.uid,
    bgKeepState.lastSavedNotesSeq,
    bgKeepState.lastSavedNotes,
    bgKeepState.lastDiscoveredLabels,
    bgKeepState.historySeq,
  ]);

  // Reconcile Android-synced R2 attachments and populate signed proxy fallback URLs
  useEffect(() => {
    if (!fbUser || notes.length === 0) return;

    const candidates = notes.filter((n) => {
      const cacheKey = `${n.id}:${n.updatedAt}`;
      if (reconciledNotesRef.current.has(cacheKey)) return false;
      const allUris = [...n.imageUris, ...n.drawingUris, ...n.audioUris];
      return allUris.some(
        (u) => isLocalDeviceUri(u) || (u.startsWith('https://') && u.includes('/attachments/'))
      );
    });

    if (candidates.length === 0) return;

    let cancelled = false;
    (async () => {
      for (const n of candidates.slice(0, 12)) {
        if (cancelled) break;
        const cacheKey = `${n.id}:${n.updatedAt}`;
        reconciledNotesRef.current.add(cacheKey);
        try {
          const res = await api.getNoteAttachments(n.id);
          if (!res.attachments || res.attachments.length === 0) continue;

          const fbMap: Record<string, string> = {};
          const syncedByKind = {
            image: [] as string[],
            drawing: [] as string[],
            audio: [] as string[],
          };
          for (const att of res.attachments) {
            const primary = att.publicUrl || att.url;
            const fallback = att.fallbackUrl || att.relativeUrl || '';
            if (primary && fallback && primary !== fallback) {
              fbMap[primary] = fallback;
            }
            if (att.syncStatus === 'synced' && primary) {
              syncedByKind[att.kind]?.push(primary);
            }
          }
          if (!cancelled && Object.keys(fbMap).length > 0) {
            setAttachmentFallbacks((prev) => ({ ...prev, ...fbMap }));
          }

          const patch: Partial<Note> = {};
          if (n.imageUris.some(isLocalDeviceUri) && syncedByKind.image.length > 0) {
            patch.imageUris = Array.from(
              new Set([...n.imageUris.filter(isCloudHttpUri), ...syncedByKind.image])
            );
          }
          if (n.drawingUris.some(isLocalDeviceUri) && syncedByKind.drawing.length > 0) {
            patch.drawingUris = Array.from(
              new Set([...n.drawingUris.filter(isCloudHttpUri), ...syncedByKind.drawing])
            );
          }
          if (n.audioUris.some(isLocalDeviceUri) && syncedByKind.audio.length > 0) {
            patch.audioUris = Array.from(
              new Set([...n.audioUris.filter(isCloudHttpUri), ...syncedByKind.audio])
            );
          }
          if (Object.keys(patch).length > 0) {
            await updateNoteInFirestore(fbUser.uid, n.id, patch).catch(() => {});
          }
        } catch {
          // Ignore transient lookup errors
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [fbUser, notes]);

  // Automatic Trash expiry enforcement matching Android's trashRetentionPeriod + R2 cleanup
  useEffect(() => {
    if (!fbUser || !preferences || notes.length === 0) return;
    if (!cleanedTrashOnBootRef.current || activeSection === 'trash') {
      cleanedTrashOnBootRef.current = true;
      cleanupExpiredTrashInFirestore(
        fbUser.uid,
        notes,
        preferences.trashRetentionPeriod
      )
        .then((expiredIds) => {
          if (Array.isArray(expiredIds) && expiredIds.length > 0) {
            const payload = expiredIds.map((id) => {
              const matched = notes.find((n) => n.id === id);
              return {
                noteId: id,
                attachmentUrls: matched
                  ? [...matched.imageUris, ...matched.drawingUris, ...matched.audioUris]
                  : [],
              };
            });
            api.emptyTrashInCloud(payload, 'trash_expired').catch(() => {});
          }
        })
        .catch(() => {});
    }
  }, [fbUser, preferences, notes, activeSection]);

  // Reset pagination when filters change; clear remembered match indices when search clears
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
    if (!searchQuery.trim()) {
      activeMatchByNoteRef.current = {};
    }
  }, [activeSection, activeLabel, searchQuery, typeFilter]);

  // Combined labels list across preferences + live Firestore notes
  const allLabels = useMemo(() => {
    const set = new Set<string>(preferences?.customLabels || DEFAULT_LABELS);
    for (const n of notes) {
      for (const l of n.labels) {
        if (l.trim()) set.add(l.trim());
      }
    }
    return Array.from(set);
  }, [preferences?.customLabels, notes]);
  allLabelsRef.current = allLabels;

  // Browser Reminders Notification Loop
  useEffect(() => {
    if (!fbUser || !preferences?.notificationsEnabled) return;

    const checkDueReminders = () => {
      const now = Date.now();
      for (const note of notes) {
        if (note.isInTrash || !note.reminderTime) continue;
        const key = `${note.id}:${note.reminderTime}`;
        if (note.reminderTime <= now && !notifiedRemindersRef.current.has(key)) {
          notifiedRemindersRef.current.add(key);
          if ('Notification' in window && Notification.permission === 'granted') {
            new Notification(note.title || 'Tonygists Keep Reminder', {
              body:
                note.content ||
                (note.checklist.length > 0
                  ? `${note.checklist.length} checklist items`
                  : 'Scheduled reminder'),
              icon: '/assets/aistudio/Screenshot_20261113-102604_174223c0.jpg',
            });
          } else {
            showToast(`Reminder: ${note.title || 'Untitled note'}`);
          }
        }
      }
    };

    checkDueReminders();
    const interval = window.setInterval(checkDueReminders, 20_000);
    return () => window.clearInterval(interval);
  }, [fbUser, preferences?.notificationsEnabled, notes, showToast]);

  const handleSignIn = async () => {
    setIsSigningIn(true);
    setAuthError(null);
    setLogoutNotice(null);
    interactiveLoginPendingRef.current = true;
    try {
      await signInWithGoogleIdentity();
      setSharingOverride(null);
    } catch (err: any) {
      interactiveLoginPendingRef.current = false;
      setAuthError(err?.message || 'Google Sign-In failed or was cancelled.');
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    setIsSigningOut(true);

    const targetUid = fbUser?.uid || activeUidRef.current;
    const currentSession =
      activeSessionRef.current || (targetUid ? getStoredAuthSession(targetUid) : null);
    const firebaseToken = await getFirebaseIdToken(false).catch(() => null);

    try {
      if (targetUid) {
        const nextVersion = (currentSession?.sessionVersion || 1) + 1;
        broadcastGlobalLogout(targetUid, {
          reason: 'user_signout',
          sessionVersion: nextVersion,
          revokedAtMs: Date.now(),
        });

        const serverRes = await api.logoutAllSessions({
          sessionToken: currentSession?.sessionToken || null,
          firebaseToken,
          reason: 'user_signout',
        });

        await writeGlobalLogoutMarkerInFirestore(targetUid, {
          sessionVersion: serverRes?.sessionVersion || nextVersion,
          revokedAtMs: serverRes?.revokedAtMs || Date.now(),
          reason: 'user_signout',
        }).catch(() => {});
      }

      await forceLocalSignOut({
        uid: targetUid,
        source: 'local',
        message: 'You have been signed out from all Tonygists Keep tabs and devices.',
      });
    } finally {
      signingOutRef.current = false;
      setIsSigningOut(false);
    }
  };

  const handleUpdatePreferences = async (
    patch: Partial<
      Pick<
        UserPreferences,
        'theme' | 'defaultView' | 'notificationsEnabled' | 'trashRetentionPeriod' | 'customLabels'
      >
    >
  ) => {
    setPreferences((prev) => (prev ? { ...prev, ...patch } : prev));
    if (patch.defaultView) setViewMode(patch.defaultView);
    try {
      const res = await api.updatePreferences(patch);
      setPreferences(res.preferences);
    } catch {
      // Keep local state if transient network error occurs
    }
  };

  const handleCreateNote = async (type: NoteType) => {
    if (!fbUser) return;
    const noteId = safeRandomId();
    const initialLabels =
      activeSection === 'label' && activeLabel ? [activeLabel] : [];
    const now = Date.now();

    const optimistic: Note = {
      id: noteId,
      userId: fbUser.uid,
      title: '',
      content: '',
      color: '#FFFFFF',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      trashDeletedAt: null,
      labels: initialLabels,
      checklist: [],
      imageUris: [],
      drawingUris: [],
      audioUris: [],
      reminderTime: null,
      createdAt: now,
      updatedAt: now,
      hasPendingWrites: true,
    };

    setNotes((prev) => [optimistic, ...prev]);
    setInitialEditorAction(
      type === 'image' || type === 'drawing' || type === 'audio' || type === 'list'
        ? type
        : null
    );
    setEditingNoteId(noteId);
    setSaveStatus('saving');

    try {
      await createNoteInFirestore(fbUser.uid, {
        id: noteId,
        labels: initialLabels,
        checklist: optimistic.checklist,
      });
      setSaveStatus(navigator.onLine ? 'saved' : 'offline');
    } catch (err: any) {
      setSaveStatus('error');
      showToast(err?.message || 'Could not create note');
    }
  };

  const flushPatch = useCallback(
    async (noteId: string) => {
      if (!fbUser) return;
      const patch = pendingPatchesRef.current.get(noteId);
      if (!patch) return;
      pendingPatchesRef.current.delete(noteId);

      setSaveStatus('saving');
      try {
        await updateNoteInFirestore(fbUser.uid, noteId, patch);
        setSaveStatus(navigator.onLine ? 'saved' : 'offline');
      } catch (err: any) {
        const newer = pendingPatchesRef.current.get(noteId);
        pendingPatchesRef.current.set(noteId, newer ? { ...patch, ...newer } : patch);
        setSaveStatus(navigator.onLine ? 'error' : 'offline');
        if (navigator.onLine) {
          showToast(err?.message || 'Failed to sync note update');
        }
      }
    },
    [fbUser, showToast]
  );

  const handlePatchNote = useCallback(
    async (noteId: string, patch: Partial<Note>, immediate = false) => {
      const now = Date.now();
      setNotes((prev) =>
        prev.map((n) => (n.id === noteId ? { ...n, ...patch, updatedAt: now } : n))
      );

      const merged = { ...(pendingPatchesRef.current.get(noteId) || {}), ...patch };
      pendingPatchesRef.current.set(noteId, merged);

      const existingTimer = debounceTimersRef.current.get(noteId);
      if (existingTimer) window.clearTimeout(existingTimer);

      if (immediate) {
        debounceTimersRef.current.delete(noteId);
        await flushPatch(noteId);
      } else {
        setSaveStatus('saving');
        const timer = window.setTimeout(() => {
          debounceTimersRef.current.delete(noteId);
          flushPatch(noteId);
        }, 420);
        debounceTimersRef.current.set(noteId, timer);
      }
    },
    [flushPatch]
  );

  const syncOfflineQueue = useCallback(async () => {
    if (!fbUser) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    for (const timer of debounceTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    debounceTimersRef.current.clear();
    const pendingNoteIds = Array.from(pendingPatchesRef.current.keys());
    for (const id of pendingNoteIds) {
      await flushPatch(id);
    }

    const queued = await getAllPendingUploads();
    if (queued.length === 0) return;

    const currentNotesById = new Map(notesRef.current.map((n) => [n.id, n]));
    for (const rec of queued) {
      const targetNote = currentNotesById.get(rec.noteId);
      if (!targetNote) continue;
      if (!tryAcquireUploadLock(rec.id)) continue;

      try {
        await updatePendingUploadStatus(rec.id, 'uploading');
        const res = await api.uploadMedia({
          attachmentId: rec.id,
          noteId: rec.noteId,
          kind: rec.kind,
          filename: rec.filename,
          mimeType: rec.mimeType,
          base64Data: rec.base64Data,
          thumbnailBase64: rec.thumbnailBase64,
          width: rec.width ?? null,
          height: rec.height ?? null,
          sourcePlatform: 'web',
        });

        if (res.publicUrl && res.fallbackUrl && res.publicUrl !== res.fallbackUrl) {
          setAttachmentFallbacks((prev) => ({
            ...prev,
            [res.publicUrl!]: res.fallbackUrl!,
          }));
        }
        await cacheMediaDataUrl(res.url, rec.base64Data);
        if (rec.thumbnailBase64) {
          await cacheMediaDataUrl(res.url, rec.thumbnailBase64, true);
        }
        await removePendingUpload(rec.id);

        const field =
          rec.kind === 'drawing'
            ? 'drawingUris'
            : rec.kind === 'audio'
              ? 'audioUris'
              : 'imageUris';
        const latestNote = notesRef.current.find((n) => n.id === rec.noteId) || targetNote;
        const mergedUris = Array.from(new Set([...(latestNote[field] || []), res.url]));
        await handlePatchNote(rec.noteId, { [field]: mergedUris }, true);
        window.dispatchEvent(
          new CustomEvent('tgk-pending-uploads-changed', { detail: { noteId: rec.noteId } })
        );
      } catch (err: any) {
        const offline = typeof navigator !== 'undefined' && !navigator.onLine;
        await updatePendingUploadStatus(
          rec.id,
          offline ? 'pending' : 'failed',
          offline ? 'Offline — queued for upload' : err?.message || 'Upload failed'
        );
        window.dispatchEvent(
          new CustomEvent('tgk-pending-uploads-changed', { detail: { noteId: rec.noteId } })
        );
      } finally {
        releaseUploadLock(rec.id);
      }
    }
  }, [fbUser, flushPatch, handlePatchNote]);

  syncOfflineQueueRef.current = syncOfflineQueue;

  useEffect(() => {
    if (!fbUser || loadingNotes || !isOnline) return;
    if (syncedBootQueueForUidRef.current === fbUser.uid) return;
    syncedBootQueueForUidRef.current = fbUser.uid;
    syncOfflineQueue().catch(() => {});
  }, [fbUser, loadingNotes, isOnline, syncOfflineQueue]);

  const handleActiveMatchChange = useCallback(
    (noteId: string, occurrenceIndex: number) => {
      const q = searchQuery.trim().toLowerCase();
      if (!q) return;
      activeMatchByNoteRef.current[`${q}::${noteId}`] = occurrenceIndex;
    },
    [searchQuery]
  );

  const handleCloseEditor = async () => {
    if (editingNoteId) {
      const timer = debounceTimersRef.current.get(editingNoteId);
      if (timer) {
        window.clearTimeout(timer);
        debounceTimersRef.current.delete(editingNoteId);
      }
      await flushPatch(editingNoteId);
    }
    setEditingNoteId(null);
    setInitialEditorAction(null);
    setSearchNavTarget(null);
  };

  const handleDeleteForever = async (note: Note) => {
    if (!fbUser) return;
    openBulkDeleteModal('delete_forever_selected', [note.id]);
  };

  const openBulkDeleteModal = useCallback(
    (mode: BulkDeleteModalMode, explicitTargetIds?: string[]) => {
      if (!fbUser) return;
      let count = 0;
      if (explicitTargetIds && explicitTargetIds.length > 0) {
        count = explicitTargetIds.length;
      } else if (mode === 'delete_all_notes') {
        count = notesRef.current.filter((n) => n.userId === fbUser.uid).length;
      } else if (mode === 'empty_trash') {
        count = notesRef.current.filter((n) => n.isInTrash && n.userId === fbUser.uid).length;
      } else {
        count = selectedIds.size;
      }

      setBulkTargetSnapshot({
        mode,
        targetCount: count,
        initialIds: explicitTargetIds,
      });
      setBulkProgress(null);
      setBulkResult(null);
      setBulkError(null);
      setBulkDeleteModalMode(mode);
      setBulkDeleteModalOpen(true);
    },
    [fbUser, selectedIds]
  );

  const closeBulkDeleteModal = useCallback(() => {
    if (isBulkProcessing) {
      bulkAbortControllerRef.current?.abort();
      return;
    }
    setBulkTargetSnapshot(null);
    setBulkProgress(null);
    setBulkResult(null);
    setBulkError(null);
    setBulkDeleteModalOpen(false);
  }, [isBulkProcessing]);

  const handleEmptyTrash = () => {
    if (!fbUser) return;
    const trashedNotes = notes.filter((n) => n.isInTrash && n.userId === fbUser.uid);
    if (trashedNotes.length === 0) return;
    openBulkDeleteModal('empty_trash');
  };

  const handleRestoreAllTrash = async () => {
    if (!fbUser) return;
    const trashedIds = notes.filter((n) => n.isInTrash).map((n) => n.id);
    if (trashedIds.length === 0) return;
    const notesById = new Map(notesRef.current.map((n) => [n.id, n]));
    const res = await restoreAllTrashInFirestore(fbUser.uid, trashedIds, { notesById });
    if (res.succeededIds.length > 0) {
      const restoredSet = new Set(res.succeededIds);
      const now = Date.now();
      setNotes((prev) =>
        prev.map((n) =>
          restoredSet.has(n.id)
            ? { ...n, isInTrash: false, trashDeletedAt: null, updatedAt: now }
            : n
        )
      );
    }
    showToast(
      res.failedItems.length > 0
        ? `Restored ${res.succeededIds.length} notes (${res.failedItems.length} failed)`
        : `Restored ${res.succeededIds.length} notes from Trash`
    );
  };

  const handleToggleChecklistOnCard = async (note: Note, itemId: string) => {
    const toggled = note.checklist.map((i) =>
      i.id === itemId ? { ...i, isChecked: !i.isChecked } : i
    );
    const unfinished = toggled.filter((i) => !i.isChecked);
    const finished = toggled.filter((i) => i.isChecked);
    await handlePatchNote(note.id, { checklist: [...unfinished, ...finished] }, true);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAllVisible = () => {
    const ids = paginatedNotes.map((n) => n.id);
    setSelectedIds(new Set(ids));
  };

  const handleSelectAllAccount = () => {
    const userNotes = notes.filter(
      (n) => n.userId === fbUser?.uid && (activeSection === 'trash' ? n.isInTrash : !n.isInTrash)
    );
    setSelectedIds(new Set(userNotes.map((n) => n.id)));
  };

  const applyLocalBulkMutation = useCallback(
    (succeededIds: string[], kind: 'trash' | 'restore' | 'delete_forever') => {
      if (succeededIds.length === 0) return;
      const idSet = new Set(succeededIds);
      const now = Date.now();

      setSelectedIds((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const id of idSet) {
          if (next.delete(id)) changed = true;
        }
        return changed ? next : prev;
      });

      setNotes((prev) => {
        if (kind === 'delete_forever') {
          return prev.filter((n) => !idSet.has(n.id));
        }
        if (kind === 'trash') {
          return prev.map((n) =>
            idSet.has(n.id)
              ? { ...n, isInTrash: true, isPinned: false, trashDeletedAt: now, updatedAt: now }
              : n
          );
        }
        return prev.map((n) =>
          idSet.has(n.id)
            ? { ...n, isInTrash: false, trashDeletedAt: null, updatedAt: now }
            : n
        );
      });
    },
    []
  );

  const executeBulkOperation = async (
    options?: { deleteAllMode?: 'trash' | 'forever' },
    retryIdsOverride?: string[]
  ) => {
    if (!fbUser || isBulkProcessing) return;

    const previousSucceededIds =
      retryIdsOverride && bulkResult ? bulkResult.succeededIds : [];
    const notesById = new Map(notesRef.current.map((n) => [n.id, n]));
    const controller = new AbortController();
    bulkAbortControllerRef.current = controller;

    const deleteAllMode = options?.deleteAllMode || 'trash';
    const isPermanentMode =
      bulkDeleteModalMode === 'delete_forever_selected' ||
      bulkDeleteModalMode === 'empty_trash' ||
      (bulkDeleteModalMode === 'delete_all_notes' && deleteAllMode === 'forever');
    const mutationKind: 'trash' | 'restore' | 'delete_forever' = isPermanentMode
      ? 'delete_forever'
      : bulkDeleteModalMode === 'restore_selected'
        ? 'restore'
        : 'trash';

    let targetIds: string[] = [];
    if (retryIdsOverride && retryIdsOverride.length > 0) {
      targetIds = Array.from(new Set(retryIdsOverride));
    } else if (bulkTargetSnapshot?.initialIds && bulkTargetSnapshot.initialIds.length > 0) {
      targetIds = bulkTargetSnapshot.initialIds;
    } else if (bulkDeleteModalMode === 'delete_all_notes') {
      const userNotes = notesRef.current.filter((n) => n.userId === fbUser.uid);
      targetIds = (
        deleteAllMode === 'trash' ? userNotes.filter((n) => !n.isInTrash) : userNotes
      ).map((n) => n.id);
    } else if (bulkDeleteModalMode === 'empty_trash') {
      targetIds = notesRef.current
        .filter((n) => n.isInTrash && n.userId === fbUser.uid)
        .map((n) => n.id);
    } else {
      targetIds = Array.from(selectedIds);
    }

    if (targetIds.length === 0) {
      setBulkResult({
        total: 0,
        succeededIds: [],
        failedItems: [],
        cancelled: false,
        elapsedMs: 0,
      });
      return;
    }

    // Cancel any pending debounced single-note edits on targeted notes to avoid race conditions
    for (const id of targetIds) {
      const timer = debounceTimersRef.current.get(id);
      if (timer) {
        window.clearTimeout(timer);
        debounceTimersRef.current.delete(id);
      }
      pendingPatchesRef.current.delete(id);
    }

    setIsBulkProcessing(true);
    setBulkError(null);
    setBulkResult(null);
    setBulkProgress({
      current: previousSucceededIds.length,
      succeeded: previousSucceededIds.length,
      failed: 0,
      total: previousSucceededIds.length + targetIds.length,
      phase: 'running',
    });

    try {
      const appliedLocalIds = new Set<string>();
      const handleProgress = (p: BulkNoteOperationProgress) => {
        if (p.lastSucceededIds && p.lastSucceededIds.length > 0) {
          const freshIds = p.lastSucceededIds.filter((id) => !appliedLocalIds.has(id));
          for (const id of freshIds) appliedLocalIds.add(id);
          if (freshIds.length > 0) {
            applyLocalBulkMutation(freshIds, mutationKind);
          }
        }
        setBulkProgress({
          ...p,
          current: previousSucceededIds.length + p.current,
          succeeded: previousSucceededIds.length + p.succeeded,
          total: previousSucceededIds.length + p.total,
        });
      };

      let stepResult: BulkNoteOperationResult;
      if (bulkDeleteModalMode === 'trash_selected') {
        stepResult = await batchTrashNotesInFirestore(fbUser.uid, targetIds, {
          notesById,
          signal: controller.signal,
          onProgress: handleProgress,
        });
      } else if (bulkDeleteModalMode === 'restore_selected') {
        stepResult = await batchRestoreFromTrashInFirestore(fbUser.uid, targetIds, {
          notesById,
          signal: controller.signal,
          onProgress: handleProgress,
        });
      } else if (
        bulkDeleteModalMode === 'delete_forever_selected' ||
        bulkDeleteModalMode === 'empty_trash'
      ) {
        const targetNotes = targetIds
          .map((id) => notesById.get(id))
          .filter((n): n is Note => Boolean(n));
        const notesMeta = targetNotes.map((n) => ({
          id: n.id,
          externalKeepId: n.externalKeepId,
        }));
        stepResult =
          bulkDeleteModalMode === 'empty_trash'
            ? await emptyTrashInFirestore(fbUser.uid, targetIds, notesMeta, {
                notesById,
                signal: controller.signal,
                onProgress: handleProgress,
              })
            : await batchDeleteNotesForeverInFirestore(fbUser.uid, targetIds, notesMeta, {
                notesById,
                signal: controller.signal,
                onProgress: handleProgress,
              });

        const deletedSet = new Set(stepResult.succeededIds);
        const deletedNotes = targetNotes.filter((n) => deletedSet.has(n.id));
        if (deletedNotes.length > 0) {
          const cleanupBatches = async () => {
            for (let i = 0; i < deletedNotes.length; i += 40) {
              const slice = deletedNotes.slice(i, i + 40);
              await api
                .emptyTrashInCloud(
                  slice.map((n) => ({
                    noteId: n.id,
                    attachmentUrls: [...n.imageUris, ...n.drawingUris, ...n.audioUris],
                  })),
                  'trash_emptied'
                )
                .catch(() => {});
            }
          };
          await Promise.race([
            cleanupBatches(),
            new Promise<void>((resolve) => setTimeout(resolve, 3_500)),
          ]);
        }
      } else {
        // delete_all_notes
        if (deleteAllMode === 'trash') {
          stepResult = await batchTrashNotesInFirestore(fbUser.uid, targetIds, {
            notesById,
            signal: controller.signal,
            onProgress: handleProgress,
          });
        } else {
          const targetNotes = targetIds
            .map((id) => notesById.get(id))
            .filter((n): n is Note => Boolean(n));
          const notesMeta = targetNotes.map((n) => ({
            id: n.id,
            externalKeepId: n.externalKeepId,
          }));
          stepResult = await batchDeleteNotesForeverInFirestore(
            fbUser.uid,
            targetIds,
            notesMeta,
            {
              notesById,
              signal: controller.signal,
              onProgress: handleProgress,
            }
          );
          const deletedSet = new Set(stepResult.succeededIds);
          const deletedNotes = targetNotes.filter((n) => deletedSet.has(n.id));
          if (deletedNotes.length > 0) {
            const cleanupBatches = async () => {
              for (let i = 0; i < deletedNotes.length; i += 40) {
                const slice = deletedNotes.slice(i, i + 40);
                await api
                  .emptyTrashInCloud(
                    slice.map((n) => ({
                      noteId: n.id,
                      attachmentUrls: [...n.imageUris, ...n.drawingUris, ...n.audioUris],
                    })),
                    'trash_emptied'
                  )
                  .catch(() => {});
              }
            };
            await Promise.race([
              cleanupBatches(),
              new Promise<void>((resolve) => setTimeout(resolve, 3_500)),
            ]);
          }
        }
      }

      // Ensure any succeeded IDs missed by progress callback are applied cleanly
      const remainingLocal = stepResult.succeededIds.filter((id) => !appliedLocalIds.has(id));
      if (remainingLocal.length > 0) {
        applyLocalBulkMutation(remainingLocal, mutationKind);
      }

      const combinedSucceeded = Array.from(
        new Set([...previousSucceededIds, ...stepResult.succeededIds])
      );
      const combinedResult: BulkNoteOperationResult = {
        total: previousSucceededIds.length + stepResult.total,
        succeededIds: combinedSucceeded,
        failedItems: stepResult.failedItems,
        cancelled: stepResult.cancelled,
        elapsedMs: stepResult.elapsedMs,
      };
      setBulkResult(combinedResult);

      if (combinedResult.failedItems.length === 0 && !combinedResult.cancelled) {
        setBulkDeleteModalOpen(false);
        setBulkTargetSnapshot(null);
        setSelectedIds(new Set());
        if (mutationKind === 'trash') {
          showToast(
            `${combinedSucceeded.length} ${combinedSucceeded.length === 1 ? 'note' : 'notes'} moved to Trash`
          );
        } else if (mutationKind === 'restore') {
          showToast(
            `Restored ${combinedSucceeded.length} ${combinedSucceeded.length === 1 ? 'note' : 'notes'} from Trash`
          );
        } else {
          showToast(
            `Permanently deleted ${combinedSucceeded.length} ${combinedSucceeded.length === 1 ? 'note' : 'notes'}`
          );
        }
      } else if (combinedResult.failedItems.length > 0) {
        showToast(
          `${combinedSucceeded.length} processed, ${combinedResult.failedItems.length} failed`
        );
      }
    } catch (err: any) {
      const msg = err?.message || 'Bulk operation failed unexpectedly.';
      setBulkError(msg);
      showToast(msg);
    } finally {
      bulkAbortControllerRef.current = null;
      setIsBulkProcessing(false);
    }
  };

  const handleExecuteBulkOperation = async (options?: { deleteAllMode?: 'trash' | 'forever' }) => {
    await executeBulkOperation(options);
  };

  const handleRetryFailedBulkOperation = async (
    failedIds: string[],
    options?: { deleteAllMode?: 'trash' | 'forever' }
  ) => {
    await executeBulkOperation(options, failedIds);
  };

  const handleBatchPin = async () => {
    if (!fbUser || selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    const anyUnpinned = notes.some((n) => selectedIds.has(n.id) && !n.isPinned);
    await batchUpdateNotesInFirestore(fbUser.uid, ids, { isPinned: anyUnpinned });
    setSelectedIds(new Set());
  };

  const handleBatchColor = async (hexColor: string) => {
    if (!fbUser || selectedIds.size === 0) return;
    await batchUpdateNotesInFirestore(fbUser.uid, Array.from(selectedIds), { color: hexColor });
    setSelectedIds(new Set());
  };

  const handleBatchArchive = async () => {
    if (!fbUser || selectedIds.size === 0) return;
    const targetArchived = activeSection !== 'archive';
    await batchUpdateNotesInFirestore(fbUser.uid, Array.from(selectedIds), {
      isArchived: targetArchived,
      isPinned: false,
    });
    setSelectedIds(new Set());
  };

  const handleBatchTrash = async () => {
    if (!fbUser || selectedIds.size === 0) return;
    if (activeSection === 'trash') {
      openBulkDeleteModal('delete_forever_selected');
    } else {
      openBulkDeleteModal('trash_selected');
    }
  };

  // Client-side filtered notes (real-time synced with Android Firestore)
  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return notes.filter((n) => {
      // Section filter
      if (activeSection === 'trash') {
        if (!n.isInTrash) return false;
      } else if (activeSection === 'archive') {
        if (n.isInTrash || !n.isArchived) return false;
      } else if (activeSection === 'reminders') {
        if (n.isInTrash || n.reminderTime == null) return false;
      } else if (activeSection === 'label') {
        if (n.isInTrash || !n.labels.includes(activeLabel)) return false;
      } else {
        // Default 'notes' section: when searching or filtering archived, search across all saved (non-trashed) notes
        if (n.isInTrash) return false;
        if (!q && typeFilter !== 'archived' && n.isArchived) return false;
      }

      // Type filter
      if (typeFilter === 'text') {
        if (
          n.checklist.length > 0 ||
          n.imageUris.length > 0 ||
          n.drawingUris.length > 0 ||
          n.audioUris.length > 0
        ) {
          return false;
        }
      } else if (typeFilter === 'list') {
        if (n.checklist.length === 0) return false;
      } else if (typeFilter === 'image') {
        if (n.imageUris.length === 0 && n.drawingUris.length === 0) return false;
      } else if (typeFilter === 'audio') {
        if (n.audioUris.length === 0) return false;
      } else if (typeFilter === 'reminders') {
        if (n.reminderTime == null) return false;
      } else if (typeFilter === 'archived') {
        if (!n.isArchived) return false;
      }

      // Search query
      if (q) {
        const matches =
          n.title.toLowerCase().includes(q) ||
          n.content.toLowerCase().includes(q) ||
          n.labels.some((l) => l.toLowerCase().includes(q)) ||
          n.checklist.some((c) => c.text.toLowerCase().includes(q));
        if (!matches) return false;
      }

      return true;
    });
  }, [notes, activeSection, activeLabel, typeFilter, searchQuery]);

  const importedKeepCount = useMemo(
    () =>
      fbUser
        ? notes.filter(
            (n) => n.userId === fbUser.uid && n.importSource === 'google_keep'
          ).length
        : 0,
    [notes, fbUser]
  );

  if (sharingOverride) {
    return (
      <SharedNoteView
        shareToken={sharingOverride}
        onExit={() => {
          window.history.replaceState({}, '', '/');
          setSharingOverride(null);
        }}
        onRequestSignIn={() => {
          setSharingOverride(null);
        }}
      />
    );
  }

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8F9FA] dark:bg-[#121318]">
        <div className="flex flex-col items-center gap-3">
          <img
            src="/assets/aistudio/Screenshot_20261113-102604_174223c0.jpg"
            alt="Tonygists Keep"
            referrerPolicy="no-referrer"
            className="w-12 h-12 rounded-2xl object-cover shadow-sm"
          />
          <span className="text-sm text-slate-500 dark:text-slate-400">
            Loading Tonygists Keep...
          </span>
        </div>
      </div>
    );
  }

  if (!fbUser) {
    return (
      <SignInView
        onSignIn={handleSignIn}
        isSigningIn={isSigningIn}
        error={authError}
        logoutNotice={logoutNotice}
      />
    );
  }

  const userInfo = {
    uid: fbUser.uid,
    name: fbUser.displayName || preferences?.name || 'Tonygists Keep User',
    email: fbUser.email || preferences?.email || '',
    avatarUrl: fbUser.photoURL || preferences?.avatarUrl || '',
  };

  const activePrefs: UserPreferences = preferences || {
    uid: fbUser.uid,
    email: userInfo.email,
    name: userInfo.name,
    avatarUrl: userInfo.avatarUrl,
    theme: 'system',
    defaultView: viewMode,
    notificationsEnabled: true,
    trashRetentionPeriod: 'Keep for 30 Days',
    customLabels: DEFAULT_LABELS,
    updatedAt: Date.now(),
  };

  const paginatedNotes = filteredNotes.slice(0, visibleCount);
  const hasMore = filteredNotes.length > visibleCount;

  const editingNote = editingNoteId ? notes.find((n) => n.id === editingNoteId) || null : null;

  const showPinnedSplit =
    activeSection === 'notes' && !searchQuery && typeFilter === 'all';
  const pinnedNotes = showPinnedSplit ? paginatedNotes.filter((n) => n.isPinned) : [];
  const savedNotes = showPinnedSplit ? paginatedNotes.filter((n) => !n.isPinned) : paginatedNotes;

  const sectionTitle =
    activeSection === 'reminders'
      ? 'Reminders'
      : activeSection === 'archive'
        ? 'Archive'
        : activeSection === 'trash'
          ? 'Trash'
          : activeSection === 'label'
            ? activeLabel || 'Label'
            : 'Saved';

  const handleOpenNoteNormal = (n: Note) => {
    setInitialEditorAction(null);
    setSearchNavTarget(null);
    setEditingNoteId(n.id);
  };

  const handleOpenSearchMatch = (
    n: Note,
    target: SearchNavTarget,
    preserveLastIndex = false
  ) => {
    setInitialEditorAction(null);
    const key = `${searchQuery.trim().toLowerCase()}::${n.id}`;
    const remembered = activeMatchByNoteRef.current[key];
    setSearchNavTarget(
      preserveLastIndex && remembered !== undefined
        ? { ...target, occurrenceIndex: remembered }
        : target
    );
    setEditingNoteId(n.id);
  };

  const isAdminUser = Boolean(
    entitlement.isAdmin ||
      entitlement.tier === 'admin' ||
      userInfo.email.toLowerCase() === 'tonygists@gmail.com'
  );

  const renderNoteGrid = (list: Note[]) => {
    if (viewMode === 'list') {
      return (
        <div className="max-w-2xl mx-auto space-y-3">
          {list.map((note) => (
            <NoteCard
              key={note.id}
              note={note}
              shareInfo={sharesMap[note.id] || null}
              attachmentFallbacks={attachmentFallbacks}
              searchQuery={searchQuery}
              isSelected={selectedIds.has(note.id)}
              selectionActive={selectedIds.size > 0}
              onToggleSelect={toggleSelect}
              onOpen={handleOpenNoteNormal}
              onOpenSearchMatch={handleOpenSearchMatch}
              onTogglePin={(n) => handlePatchNote(n.id, { isPinned: !n.isPinned }, true)}
              onChangeColor={(n, color) => handlePatchNote(n.id, { color }, true)}
              onToggleArchive={(n) =>
                handlePatchNote(n.id, { isArchived: !n.isArchived, isPinned: false }, true)
              }
              onMoveToTrash={(n) =>
                handlePatchNote(n.id, { isInTrash: true, isPinned: false }, true)
              }
              onRestoreFromTrash={(n) => handlePatchNote(n.id, { isInTrash: false }, true)}
              onDeleteForever={handleDeleteForever}
              onToggleChecklistItem={handleToggleChecklistOnCard}
              onCopyText={handleCopyText}
              onNativeCopy={() => showToast('Copied successfully!')}
            />
          ))}
        </div>
      );
    }

    return (
      <div className="keep-masonry columns-2 md:columns-3 xl:columns-4">
        {list.map((note) => (
          <div key={note.id} className="keep-masonry-item">
            <NoteCard
              note={note}
              shareInfo={sharesMap[note.id] || null}
              attachmentFallbacks={attachmentFallbacks}
              searchQuery={searchQuery}
              isSelected={selectedIds.has(note.id)}
              selectionActive={selectedIds.size > 0}
              onToggleSelect={toggleSelect}
              onOpen={handleOpenNoteNormal}
              onOpenSearchMatch={handleOpenSearchMatch}
              onTogglePin={(n) => handlePatchNote(n.id, { isPinned: !n.isPinned }, true)}
              onChangeColor={(n, color) => handlePatchNote(n.id, { color }, true)}
              onToggleArchive={(n) =>
                handlePatchNote(n.id, { isArchived: !n.isArchived, isPinned: false }, true)
              }
              onMoveToTrash={(n) =>
                handlePatchNote(n.id, { isInTrash: true, isPinned: false }, true)
              }
              onRestoreFromTrash={(n) => handlePatchNote(n.id, { isInTrash: false }, true)}
              onDeleteForever={handleDeleteForever}
              onToggleChecklistItem={handleToggleChecklistOnCard}
              onCopyText={handleCopyText}
              onNativeCopy={() => showToast('Copied successfully!')}
            />
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="min-h-screen flex bg-[#F8F9FA] dark:bg-[#121318] text-slate-900 dark:text-slate-100">
      <SideDrawer
        isOpen={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        activeSection={activeSection}
        activeLabel={activeLabel}
        labels={allLabels}
        onSelectSection={(sec, lblName) => {
          setActiveSection(sec);
          setActiveLabel(lblName || '');
          setSelectedIds(new Set());
        }}
        onOpenEditLabels={() => setEditLabelsOpen(true)}
        isAdmin={isAdminUser}
        onOpenAdminApk={() => setAdminApkOpen(true)}
        onOpenAdminPromotions={() => setAdminPromoOpen(true)}
        hasActiveApk={hasActiveApk}
        hasPremiumAccess={entitlement.hasPremiumAccess}
        onOpenUpgrade={() => {
          setPremiumInitialTab('upgrade');
          setPremiumModalOpen(true);
        }}
        onOpenGoogleKeepImport={() => {
          setGoogleKeepImportTab('import');
          setGoogleKeepSourceMode('google_account');
          setGoogleKeepReimportMode('skip_existing');
          setGoogleKeepImportOpen(true);
        }}
        importedKeepCount={importedKeepCount}
        onOpenAbout={() => setAboutOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenDeleteAllNotes={() => openBulkDeleteModal('delete_all_notes')}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <TopSearchBar
          user={userInfo}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          typeFilter={typeFilter}
          onTypeFilterChange={setTypeFilter}
          viewMode={viewMode}
          onToggleViewMode={() => {
            const next = viewMode === 'grid' ? 'list' : 'grid';
            setViewMode(next);
            handleUpdatePreferences({ defaultView: next });
          }}
          onOpenDrawer={() => setDrawerOpen(true)}
          onSyncNow={() => {
            setIsSyncing(true);
            Promise.allSettled([
              syncOfflineQueue(),
              api
                .getMyShares()
                .then((res) => {
                  const map: Record<string, ShareInfo> = {};
                  for (const s of res.shares) map[s.noteId] = s;
                  setSharesMap(map);
                }),
            ]).finally(() => {
              setTimeout(() => setIsSyncing(false), 500);
              showToast(
                isOnline
                  ? 'Synced with Tonygists Keep Cloud'
                  : 'Offline — changes queued locally'
              );
            });
          }}
          isSyncing={isSyncing}
          saveStatus={saveStatus}
          isOnline={isOnline}
          themeMode={activePrefs.theme}
          onCycleTheme={() => {
            const order: Array<'light' | 'dark' | 'system'> = ['light', 'dark', 'system'];
            const next = order[(order.indexOf(activePrefs.theme) + 1) % order.length];
            handleUpdatePreferences({ theme: next });
          }}
          onOpenSettings={() => setSettingsOpen(true)}
          onSignOut={handleSignOut}
          isSigningOut={isSigningOut}
          selectedCount={selectedIds.size}
          onClearSelection={() => setSelectedIds(new Set())}
          onBatchPin={handleBatchPin}
          onBatchColor={handleBatchColor}
          onBatchArchive={handleBatchArchive}
          onBatchTrash={handleBatchTrash}
          isTrashSection={activeSection === 'trash'}
          onBatchRestore={() => openBulkDeleteModal('restore_selected')}
          onBatchDeleteForever={() => openBulkDeleteModal('delete_forever_selected')}
          visibleCount={paginatedNotes.length}
          totalSectionCount={filteredNotes.length}
          totalAccountCount={
            notes.filter(
              (n) =>
                n.userId === fbUser.uid &&
                (activeSection === 'trash' ? n.isInTrash : !n.isInTrash)
            ).length
          }
          onSelectAllVisible={handleSelectAllVisible}
          onSelectAllAccount={handleSelectAllAccount}
          onOpenDeleteAllNotes={() => openBulkDeleteModal('delete_all_notes')}
        />

        <main className="flex-1 px-3 sm:px-6 pb-24 pt-2 max-w-7xl w-full mx-auto space-y-6">
          {/* Background Google Keep Import Indicator (visible only while actively running with modal closed) */}
          {bgKeepState.running && bgKeepState.uid === fbUser.uid && !googleKeepImportOpen && (
            <button
              type="button"
              onClick={() => {
                setGoogleKeepImportTab('import');
                setGoogleKeepImportOpen(true);
              }}
              className="w-full max-w-5xl mx-auto flex items-center justify-between gap-3 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/90 dark:bg-amber-950/40 px-4 py-2.5 text-left shadow-xs hover:bg-amber-100/80 dark:hover:bg-amber-950/60 transition"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Loader2 className="w-4 h-4 shrink-0 animate-spin text-amber-600 dark:text-amber-400" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {bgKeepState.status === 'paused_offline'
                      ? 'Google Keep import paused (offline)'
                      : `Importing Google Keep notes in background (${bgKeepState.progress?.completedEligible ?? 0}/${bgKeepState.progress?.totalEligible ?? 0})`}
                  </p>
                  {bgKeepState.progress?.currentTitle && (
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 truncate">
                      {bgKeepState.progress.currentTitle}
                    </p>
                  )}
                </div>
              </div>
              <span className="shrink-0 text-xs font-bold text-amber-700 dark:text-amber-300">
                {bgKeepState.progress?.notesProgressPct ?? 0}% · View
              </span>
            </button>
          )}

          {/* Dynamic Personalised Greeting, Date, Live Clock & Timezone Card */}
          {activeSection === 'notes' && !searchQuery && typeFilter === 'all' && (
            <GreetingCard
              displayName={userInfo.name}
              email={userInfo.email}
              className="max-w-5xl mx-auto"
            />
          )}

          {/* Dynamic Promotional Announcement Banner for TonyGists Keep Android App */}
          {activeSection === 'notes' && !searchQuery && typeFilter === 'all' && (
            <PromotionalBanner
              refreshKey={promoRefreshKey}
              className="max-w-5xl mx-auto"
            />
          )}

          {/* Desktop Quick Capture Bar */}
          {activeSection !== 'trash' && activeSection !== 'archive' && (
            <div className="hidden sm:flex max-w-xl mx-auto items-center justify-between rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-800 shadow-xs px-4 py-2.5">
              <button
                type="button"
                onClick={() => handleCreateNote('text')}
                className="flex-1 text-left text-sm font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 py-1"
              >
                Take a note...
              </button>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => handleCreateNote('list')}
                  title="New list"
                  className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                >
                  <CheckSquare className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => handleCreateNote('drawing')}
                  title="New note with drawing"
                  className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                >
                  <PenTool className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => handleCreateNote('image')}
                  title="New note with image"
                  className="relative p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                >
                  <ImageIcon className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => handleCreateNote('audio')}
                  title="New audio note"
                  className="relative p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                >
                  <Mic className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Trash Info Banner */}
          {activeSection === 'trash' && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-slate-100 dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-800 px-4 py-3 text-sm">
              <span className="text-slate-600 dark:text-slate-300 italic">
                Retention: {activePrefs.trashRetentionPeriod}
              </span>
              {filteredNotes.length > 0 && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleRestoreAllTrash}
                    className="px-3.5 py-1.5 rounded-xl text-xs font-semibold text-purple-700 dark:text-purple-300 hover:bg-purple-100 dark:hover:bg-purple-950/50 flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Restore All
                  </button>
                  <button
                    type="button"
                    onClick={handleEmptyTrash}
                    className="px-3.5 py-1.5 rounded-xl text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-950/50 flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Empty Trash
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Active Search / Filter Chip Summary */}
          {(searchQuery || typeFilter !== 'all') && (
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>
                {filteredNotes.length} matching {filteredNotes.length === 1 ? 'note' : 'notes'}
                {typeFilter !== 'all' && ` · Filter: ${typeFilter}`}
                {searchQuery.trim() && ` · Query: "${searchQuery.trim()}"`}
              </span>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setTypeFilter('all');
                }}
                className="text-purple-600 dark:text-purple-400 hover:underline font-medium"
              >
                Clear filters
              </button>
            </div>
          )}

          {loadingNotes && notes.length === 0 ? (
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-4">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <div
                  key={i}
                  className="h-36 rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-800 animate-pulse"
                />
              ))}
            </div>
          ) : filteredNotes.length === 0 ? (
            (() => {
              const archivedNotesCount = notes.filter(
                (n) => n.userId === fbUser.uid && !n.isInTrash && n.isArchived
              ).length;
              const trashedNotesCount = notes.filter(
                (n) => n.userId === fbUser.uid && n.isInTrash
              ).length;
              const hasHiddenInOtherSections =
                activeSection === 'notes' &&
                !searchQuery &&
                typeFilter === 'all' &&
                (archivedNotesCount > 0 || trashedNotesCount > 0);

              return (
                <div className="py-16 text-center space-y-3 max-w-md mx-auto">
                  <div className="w-16 h-16 rounded-2xl bg-purple-100 dark:bg-purple-950/50 text-purple-600 dark:text-purple-300 mx-auto flex items-center justify-center">
                    <img
                      src="/assets/aistudio/Screenshot_20261113-102604_174223c0.jpg"
                      alt=""
                      referrerPolicy="no-referrer"
                      className="w-10 h-10 rounded-xl object-cover"
                    />
                  </div>
                  <h2 className="font-display font-semibold text-lg">
                    {searchQuery || typeFilter !== 'all'
                      ? 'No matching notes'
                      : activeSection === 'trash'
                        ? 'Trash is empty'
                        : activeSection === 'archive'
                          ? 'Your archived notes appear here'
                          : activeSection === 'reminders'
                            ? 'Notes with upcoming reminders appear here'
                            : 'No notes yet'}
                  </h2>
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    {hasHiddenInOtherSections
                      ? `You have ${
                          archivedNotesCount > 0 ? `${archivedNotesCount} archived` : ''
                        }${
                          archivedNotesCount > 0 && trashedNotesCount > 0 ? ' and ' : ''
                        }${
                          trashedNotesCount > 0 ? `${trashedNotesCount} trashed` : ''
                        } note${archivedNotesCount + trashedNotesCount === 1 ? '' : 's'} saved in your account.`
                      : activeSection === 'notes' && !searchQuery
                        ? 'Notes created on your Tonygists Keep Android app appear here automatically — or tap the orange + button to create one now.'
                        : 'Try adjusting your search or switching sections from the menu.'}
                  </p>
                  {activeSection === 'notes' && !searchQuery && (
                    <div className="pt-2 flex flex-wrap justify-center gap-3">
                      <button
                        type="button"
                        onClick={() => handleCreateNote('text')}
                        className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-semibold"
                      >
                        Create first note
                      </button>
                      {archivedNotesCount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setTypeFilter('all');
                            setActiveSection('archive');
                          }}
                          className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-semibold"
                        >
                          View Archive ({archivedNotesCount})
                        </button>
                      )}
                      {trashedNotesCount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setTypeFilter('all');
                            setActiveSection('trash');
                          }}
                          className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-semibold"
                        >
                          View Trash ({trashedNotesCount})
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })()
          ) : (
            <div className="space-y-6">
              {pinnedNotes.length > 0 && (
                <section className="space-y-2.5">
                  <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 px-1">
                    Pinned
                  </h2>
                  {renderNoteGrid(pinnedNotes)}
                </section>
              )}

              {savedNotes.length > 0 && (
                <section className="space-y-2.5">
                  <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 px-1">
                    {pinnedNotes.length > 0 ? 'Saved' : sectionTitle}
                  </h2>
                  {renderNoteGrid(savedNotes)}
                </section>
              )}

              {hasMore && (
                <div className="flex justify-center pt-4">
                  <button
                    type="button"
                    onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                    className="px-5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1C1E26] hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-semibold"
                  >
                    Load more notes ({filteredNotes.length - visibleCount} remaining)
                  </button>
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Floating Orange + FAB */}
      {activeSection !== 'trash' && (
        <FloatingAddFab
          onCreateNote={handleCreateNote}
          hasPremiumAccess={entitlement.hasPremiumAccess}
        />
      )}

      {/* Note Editor Modal */}
      {editingNote && (
        <NoteEditorModal
          note={editingNote}
          allLabels={allLabels}
          entitlement={entitlement}
          shareInfo={sharesMap[editingNote.id] || null}
          attachmentFallbacks={attachmentFallbacks}
          saveStatus={saveStatus}
          searchQuery={searchQuery}
          searchTarget={searchNavTarget}
          onClose={handleCloseEditor}
          onPatchNote={handlePatchNote}
          onShareUpdated={(share) => {
            setSharesMap((prev) => {
              const next = { ...prev };
              if (share) next[editingNote.id] = share;
              else delete next[editingNote.id];
              return next;
            });
          }}
          onDeleteForever={handleDeleteForever}
          onRequirePremium={() => {
            setPremiumInitialTab('upgrade');
            setPremiumModalOpen(true);
          }}
          onCopyText={handleCopyText}
          onNativeCopy={() => showToast('Copied successfully!')}
          onActiveMatchChange={handleActiveMatchChange}
          onRegisterFallback={(primary, fallback) =>
            setAttachmentFallbacks((prev) => ({ ...prev, [primary]: fallback }))
          }
          initialAction={initialEditorAction}
        />
      )}

      {/* Edit Labels Modal */}
      {editLabelsOpen && (
        <EditLabelsModal
          isOpen={editLabelsOpen}
          onClose={() => setEditLabelsOpen(false)}
          labels={allLabels}
          onCreateLabel={async (name) => {
            const next = Array.from(new Set([...allLabels, name]));
            await handleUpdatePreferences({ customLabels: next });
          }}
          onRenameLabel={async (oldName, newName) => {
            const next = Array.from(
              new Set(allLabels.map((l) => (l === oldName ? newName : l)))
            );
            await handleUpdatePreferences({ customLabels: next });
            await renameLabelAcrossNotesInFirestore(fbUser.uid, oldName, newName);
            if (activeSection === 'label' && activeLabel === oldName) {
              setActiveLabel(newName);
            }
          }}
          onDeleteLabel={async (name) => {
            const next = allLabels.filter((l) => l !== name);
            await handleUpdatePreferences({ customLabels: next });
            await removeLabelFromNotesInFirestore(fbUser.uid, name);
            if (activeSection === 'label' && activeLabel === name) {
              setActiveSection('notes');
              setActiveLabel('');
            }
          }}
        />
      )}

      {/* Settings Modal */}
      {settingsOpen && (
        <SettingsModal
          isOpen={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          user={userInfo}
          preferences={activePrefs}
          entitlement={entitlement}
          notes={notes}
          storageBytes={storageBytes}
          isAdmin={isAdminUser}
          onOpenAdminApk={() => setAdminApkOpen(true)}
          onOpenAdminPromotions={() => setAdminPromoOpen(true)}
          onOpenUpgrade={(tab = 'upgrade') => {
            setPremiumInitialTab(tab);
            setPremiumModalOpen(true);
          }}
          onOpenGoogleKeepImport={(opts) => {
            setGoogleKeepImportTab(opts?.tab || 'import');
            setGoogleKeepSourceMode(opts?.sourceMode || 'google_account');
            setGoogleKeepReimportMode(opts?.reimportMode || 'skip_existing');
            setGoogleKeepImportOpen(true);
          }}
          historyRefreshKey={keepHistoryRefreshKey}
          onUpdatePreferences={handleUpdatePreferences}
          onSignOut={handleSignOut}
          isSigningOut={isSigningOut}
          onOpenDeleteAllNotes={() => openBulkDeleteModal('delete_all_notes')}
        />
      )}

      {/* Import from Google Keep Modal */}
      {googleKeepImportOpen && (
        <GoogleKeepImportModal
          isOpen={googleKeepImportOpen}
          onClose={() => setGoogleKeepImportOpen(false)}
          user={{
            uid: userInfo.uid,
            email: userInfo.email,
            name: userInfo.name,
          }}
          isAdmin={isAdminUser}
          notes={notes}
          deletedKeepIds={deletedKeepIds}
          existingLabels={allLabels}
          initialTab={googleKeepImportTab}
          initialSourceMode={googleKeepSourceMode}
          initialReimportMode={googleKeepReimportMode}
          onHistoryUpdated={() => setKeepHistoryRefreshKey((k) => k + 1)}
          onAddLabels={async (newLabels) => {
            const next = Array.from(new Set([...allLabels, ...newLabels]));
            await handleUpdatePreferences({ customLabels: next });
          }}
          onRegisterFallback={(primary, fallback) =>
            setAttachmentFallbacks((prev) => ({ ...prev, [primary]: fallback }))
          }
          onImportedNotesDeleted={(deletedIds) =>
            applyLocalBulkMutation(deletedIds, 'delete_forever')
          }
          onNotesImported={(savedNotes) => {
            if (savedNotes.length === 0) return;
            setLoadingNotes(false);
            setNotes((prev) => {
              const map = new Map(prev.map((n) => [n.id, n]));
              for (const n of savedNotes) {
                map.set(n.id, n);
              }
              const combined = Array.from(map.values()).sort((a, b) => {
                if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
                return b.updatedAt - a.updatedAt;
              });
              if (fbUser) {
                saveLocalCachedNotes(fbUser.uid, combined);
              }
              return combined;
            });
          }}
          onViewImportedNotes={(targetSection) => {
            setSearchQuery('');
            setTypeFilter('all');
            setActiveLabel('');
            setActiveSection(targetSection);
            setGoogleKeepImportOpen(false);
            setLoadingNotes(false);
            if (fbUser) {
              const targetUid = fbUser.uid;
              refreshNotesForUserInFirestore(targetUid)
                .then((freshNotes) => {
                  if (freshNotes.length === 0) return;
                  setNotes((prev) => {
                    const freshMap = new Map(freshNotes.map((n) => [n.id, n]));
                    const now = Date.now();
                    for (const existing of prev) {
                      if (
                        !freshMap.has(existing.id) &&
                        existing.userId === targetUid &&
                        (existing.hasPendingWrites ||
                          (existing.importedAt && now - existing.importedAt < 15_000))
                      ) {
                        freshMap.set(existing.id, existing);
                      }
                    }
                    const combined = Array.from(freshMap.values()).sort((a, b) => {
                      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
                      return b.updatedAt - a.updatedAt;
                    });
                    saveLocalCachedNotes(targetUid, combined);
                    return combined;
                  });
                })
                .catch(() => {});
            }
          }}
          onShowToast={showToast}
        />
      )}

      {/* Premium Subscription & Admin PIN Modal */}
      {premiumModalOpen && (
        <PremiumUpgradeModal
          isOpen={premiumModalOpen}
          onClose={() => setPremiumModalOpen(false)}
          entitlement={entitlement}
          userEmail={userInfo.email}
          initialTab={premiumInitialTab}
          paymentBanner={paymentBanner}
          onClearPaymentBanner={() => setPaymentBanner(null)}
          onAccessUpdated={(access) => {
            setBackendAccess(access);
            if (access.tier === 'admin') {
              showToast('Administrator access unlocked');
            } else if (access.hasPremiumAccess) {
              showToast('Tonygists Keep Premium is active');
            }
          }}
        />
      )}

      {/* Admin Android App Download Management Modal */}
      {isAdminUser && adminApkOpen && (
        <AdminApkManagerModal
          isOpen={adminApkOpen}
          onClose={() => setAdminApkOpen(false)}
          userEmail={userInfo.email}
          onOpenPromotionManager={() => setAdminPromoOpen(true)}
          onConfigUpdated={() => {
            api
              .getPublicApk()
              .then((res) => setHasActiveApk(Boolean(res?.release?.isActive)))
              .catch(() => {});
          }}
        />
      )}

      {/* Admin Homepage Promotions & Announcement Management Modal */}
      {isAdminUser && adminPromoOpen && (
        <AdminPromotionModal
          isOpen={adminPromoOpen}
          onClose={() => setAdminPromoOpen(false)}
          userEmail={userInfo.email}
          onOpenApkManager={() => setAdminApkOpen(true)}
          onPromotionUpdated={() => {
            setPromoRefreshKey((k) => k + 1);
            showToast('Homepage promotion updated successfully!');
          }}
        />
      )}

      {/* About Modal */}
      {aboutOpen && <AboutKeepModal isOpen={aboutOpen} onClose={() => setAboutOpen(false)} />}

      {/* Graceful Clipboard Permission Fallback Dialog */}
      {manualCopyDialog && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs"
          onClick={() => setManualCopyDialog(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="manual-copy-title"
            className="w-full max-w-md rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Copy className="w-4 h-4 text-orange-500 shrink-0" />
                <h3
                  id="manual-copy-title"
                  className="font-display font-bold text-sm sm:text-base text-slate-900 dark:text-white truncate"
                >
                  Copy {manualCopyDialog.label}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setManualCopyDialog(null)}
                aria-label="Close manual copy dialog"
                className="p-1.5 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-xl px-3 py-2">
              {manualCopyDialog.error}
            </p>
            <textarea
              readOnly
              value={manualCopyDialog.text}
              rows={6}
              onFocus={(e) => e.currentTarget.select()}
              onCopy={() => {
                showToast('Copied successfully!');
                setManualCopyDialog(null);
              }}
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-3 text-xs sm:text-sm text-slate-800 dark:text-slate-100 whitespace-pre-wrap select-all focus:outline-none focus:ring-2 focus:ring-purple-500"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setManualCopyDialog(null)}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Close
              </button>
              <button
                type="button"
                onClick={async () => {
                  const retry = await copyTextToClipboard(manualCopyDialog.text);
                  if (retry.ok) {
                    setManualCopyDialog(null);
                    showToast('Copied successfully!');
                  }
                }}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-orange-500 hover:bg-orange-600 text-white flex items-center gap-1.5"
              >
                <Copy className="w-3.5 h-3.5" />
                Try Copy Again
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Deletion & Confirmation Modal */}
      <BulkDeleteConfirmModal
        isOpen={bulkDeleteModalOpen}
        onClose={closeBulkDeleteModal}
        onCancelRunning={() => bulkAbortControllerRef.current?.abort()}
        mode={bulkDeleteModalMode}
        targetCount={
          bulkTargetSnapshot?.targetCount ??
          (bulkDeleteModalMode === 'delete_all_notes'
            ? notes.filter((n) => n.userId === fbUser.uid).length
            : bulkDeleteModalMode === 'empty_trash'
              ? notes.filter((n) => n.isInTrash && n.userId === fbUser.uid).length
              : selectedIds.size)
        }
        userEmail={userInfo.email}
        isProcessing={isBulkProcessing}
        progress={bulkProgress}
        result={bulkResult}
        errorMessage={bulkError}
        onConfirm={handleExecuteBulkOperation}
        onRetryFailed={handleRetryFailedBulkOperation}
      />

      {/* Subtle Toast Banner */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-semibold shadow-xl flex items-center gap-1.5"
        >
          {toastMessage === 'Copied successfully!' && (
            <Check className="w-3.5 h-3.5 text-emerald-400 dark:text-emerald-600 shrink-0" />
          )}
          <span>{toastMessage}</span>
        </div>
      )}
    </div>
  );
}
