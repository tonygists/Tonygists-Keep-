import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import {
  CheckSquare,
  Image as ImageIcon,
  Mic,
  PenTool,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { AboutKeepModal } from './components/AboutKeepModal';
import { AdminAndroidDownloadModal } from './components/AdminAndroidDownloadModal';
import { EditLabelsModal } from './components/EditLabelsModal';
import { FloatingAddFab } from './components/FloatingAddFab';
import { NoteCard } from './components/NoteCard';
import { NoteEditorModal } from './components/NoteEditorModal';
import { SettingsModal } from './components/SettingsModal';
import { SharedNoteView } from './components/SharedNoteView';
import { SideDrawer } from './components/SideDrawer';
import { SignInView } from './components/SignInView';
import { TopSearchBar } from './components/TopSearchBar';
import { api } from './lib/api';
import {
  firebaseAuth,
  signInWithGoogleIdentity,
  signOutGoogleIdentity,
} from './lib/firebase';
import {
  batchDeleteNotesForeverInFirestore,
  batchUpdateNotesInFirestore,
  cleanupExpiredTrashInFirestore,
  createNoteInFirestore,
  deleteNoteForeverInFirestore,
  emptyTrashInFirestore,
  removeLabelFromNotesInFirestore,
  renameLabelAcrossNotesInFirestore,
  restoreAllTrashInFirestore,
  subscribeToEntitlement,
  subscribeToNotes,
  updateNoteInFirestore,
} from './lib/firestoreNotes';
import {
  getAllPendingUploads,
  removePendingUpload,
  updatePendingUploadStatus,
} from './lib/offlineAttachments';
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
  const sharedToken = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('shared');
  }, []);

  const [authLoading, setAuthLoading] = useState(true);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(null);

  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const [storageBytes, setStorageBytes] = useState(0);
  const [entitlement, setEntitlement] = useState<EntitlementState>({
    tier: 'free',
    hasPremiumAccess: false,
    label: 'Standard Plan',
    currentPeriodEndMs: null,
  });

  // Workspace UI state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<NavSection>('notes');
  const [activeLabel, setActiveLabel] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<SearchTypeFilter>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  // Cloud Firestore notes & shares
  const [notes, setNotes] = useState<Note[]>([]);
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [sharesMap, setSharesMap] = useState<Record<string, ShareInfo>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Editor & modals
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [searchNavTarget, setSearchNavTarget] = useState<SearchNavTarget | null>(null);
  const [initialEditorAction, setInitialEditorAction] = useState<
    'image' | 'drawing' | 'audio' | 'list' | null
  >(null);
  const [editLabelsOpen, setEditLabelsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [adminAndroidOpen, setAdminAndroidOpen] = useState(false);
  const [androidRefreshKey, setAndroidRefreshKey] = useState(0);
  const [androidDownloadEndpoint, setAndroidDownloadEndpoint] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Sync & connectivity state
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [isSyncing, setIsSyncing] = useState(false);
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [sharingOverride, setSharingOverride] = useState<string | null>(sharedToken);

  const debounceTimersRef = useRef<Map<string, number>>(new Map());
  const pendingPatchesRef = useRef<Map<string, Partial<Note>>>(new Map());
  const draftNoteIdsRef = useRef<Set<string>>(new Set());
  const creatingPromisesRef = useRef<Map<string, Promise<void>>>(new Map());
  const firestoreNotesRef = useRef<Map<string, Note>>(new Map());
  const d1NotesRef = useRef<Map<string, Note>>(new Map());
  const deletedNoteIdsRef = useRef<Set<string>>(new Set());
  const notesRef = useRef<Note[]>([]);
  notesRef.current = notes;
  const notifiedRemindersRef = useRef<Set<string>>(new Set());
  const cleanedTrashOnBootRef = useRef(false);

  const isAdmin = Boolean(
    fbUser?.emailVerified && (fbUser.email || '').trim().toLowerCase() === 'tonygists@gmail.com'
  );

  useEffect(() => {
    api
      .getPublicAndroidApp()
      .then((res) => {
        setAndroidDownloadEndpoint(
          res.active && res.config ? res.config.downloadEndpoint : null
        );
      })
      .catch(() => {
        setAndroidDownloadEndpoint(null);
      });
  }, [androidRefreshKey]);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((cur) => (cur === msg ? null : cur));
    }, 3500);
  }, []);

  // Theme application
  useEffect(() => {
    const mode = preferences?.theme || 'system';
    const root = document.documentElement;
    const apply = () => {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const shouldDark = mode === 'dark' || (mode === 'system' && prefersDark);
      root.classList.toggle('dark', shouldDark);
    };
    apply();

    if (mode === 'system') {
      const mql = window.matchMedia('(prefers-color-scheme: dark)');
      mql.addEventListener('change', apply);
      return () => mql.removeEventListener('change', apply);
    }
  }, [preferences?.theme]);

  const rebuildMergedNotes = useCallback(() => {
    setNotes((prev) => {
      const merged = new Map<string, Note>();
      const allIds = new Set([
        ...firestoreNotesRef.current.keys(),
        ...d1NotesRef.current.keys(),
      ]);

      for (const id of allIds) {
        if (deletedNoteIdsRef.current.has(id)) continue;
        const fsNote = firestoreNotesRef.current.get(id);
        const d1Note = d1NotesRef.current.get(id);
        if (fsNote && !d1Note) {
          merged.set(id, fsNote);
        } else if (!fsNote && d1Note) {
          merged.set(id, d1Note);
        } else if (fsNote && d1Note) {
          const winner = fsNote.updatedAt >= d1Note.updatedAt ? fsNote : d1Note;
          merged.set(id, {
            ...winner,
            imageUris:
              winner.imageUris.length > 0
                ? winner.imageUris
                : fsNote.imageUris.length > 0
                  ? fsNote.imageUris
                  : d1Note.imageUris,
            drawingUris:
              winner.drawingUris.length > 0
                ? winner.drawingUris
                : fsNote.drawingUris.length > 0
                  ? fsNote.drawingUris
                  : d1Note.drawingUris,
            audioUris:
              winner.audioUris.length > 0
                ? winner.audioUris
                : fsNote.audioUris.length > 0
                  ? fsNote.audioUris
                  : d1Note.audioUris,
          });
        }
      }

      for (const n of prev) {
        if (draftNoteIdsRef.current.has(n.id) && !merged.has(n.id)) {
          merged.set(n.id, n);
        }
      }

      const list = Array.from(merged.values());
      list.sort((a, b) => {
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        return b.updatedAt - a.updatedAt;
      });
      return list;
    });
  }, []);

  const syncFromD1Cloud = useCallback(async () => {
    if (!fbUser || !navigator.onLine) return;
    try {
      const res = await api.getCloudNotes();
      d1NotesRef.current.clear();
      for (const n of res.notes || []) {
        if (!deletedNoteIdsRef.current.has(n.id)) {
          d1NotesRef.current.set(n.id, n);
        }
      }
      rebuildMergedNotes();
    } catch {
      // Non-fatal fallback if D1 route is temporarily unavailable
    }
  }, [fbUser, rebuildMergedNotes]);

  const flushOfflineAttachmentQueue = useCallback(async () => {
    if (!fbUser || !navigator.onLine) return;
    const queue = await getAllPendingUploads();
    if (queue.length === 0) return;

    for (const rec of queue) {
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
        await removePendingUpload(rec.id);

        const targetNote = notesRef.current.find((n) => n.id === rec.noteId);
        if (targetNote) {
          const field =
            rec.kind === 'drawing'
              ? 'drawingUris'
              : rec.kind === 'audio'
                ? 'audioUris'
                : 'imageUris';
          const currentUris = targetNote[field] || [];
          if (!currentUris.includes(res.url)) {
            const updatedUris = [...currentUris, res.url];
            await updateNoteInFirestore(fbUser.uid, rec.noteId, { [field]: updatedUris }).catch(
              () => {}
            );
            await api
              .upsertCloudNote({ ...targetNote, [field]: updatedUris, sourcePlatform: 'web' })
              .catch(() => {});
          }
        }
      } catch (err: any) {
        await updatePendingUploadStatus(
          rec.id,
          navigator.onLine ? 'failed' : 'pending',
          err?.message || 'Upload retry failed'
        );
      }
    }
  }, [fbUser]);

  // Online/offline listeners
  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      setSaveStatus('saved');
      flushOfflineAttachmentQueue().catch(() => {});
      syncFromD1Cloud().catch(() => {});
      api.processCleanupQueue().catch(() => {});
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
  }, [flushOfflineAttachmentQueue, syncFromD1Cloud]);

  // Firebase Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(firebaseAuth, (user) => {
      setFbUser(user);
      setAuthLoading(false);
      if (!user) {
        firestoreNotesRef.current.clear();
        d1NotesRef.current.clear();
        deletedNoteIdsRef.current.clear();
        setNotes([]);
        setPreferences(null);
        setSharesMap({});
        setEditingNoteId(null);
        cleanedTrashOnBootRef.current = false;
      }
    });
    return () => unsub();
  }, []);

  // Real-time Firestore notes + D1 cloud notes & entitlement subscriptions + companion preferences/shares
  useEffect(() => {
    if (!fbUser) return;
    setLoadingNotes(true);
    setIsSyncing(true);

    const unsubNotes = subscribeToNotes(
      fbUser.uid,
      (incoming) => {
        firestoreNotesRef.current.clear();
        for (const n of incoming) {
          if (!deletedNoteIdsRef.current.has(n.id)) {
            firestoreNotesRef.current.set(n.id, n);
          }
        }
        rebuildMergedNotes();
        setLoadingNotes(false);
        setIsSyncing(false);
        setSaveStatus(navigator.onLine ? 'saved' : 'offline');
      },
      (err) => {
        setLoadingNotes(false);
        setIsSyncing(false);
        if (d1NotesRef.current.size === 0) {
          setSaveStatus('error');
          showToast(err.message || 'Unable to sync notes from Tonygists Keep Cloud.');
        }
      }
    );

    // Fetch D1 cloud_notes + flush pending offline uploads + trigger any pending R2 cleanup retries
    syncFromD1Cloud().finally(() => setLoadingNotes(false));
    flushOfflineAttachmentQueue().catch(() => {});
    api.processCleanupQueue().catch(() => {});

    const d1PollInterval = window.setInterval(() => {
      if (navigator.onLine && document.visibilityState === 'visible') {
        syncFromD1Cloud().catch(() => {});
      }
    }, 15_000);

    const unsubEntitlement = subscribeToEntitlement(
      fbUser.uid,
      fbUser.email,
      fbUser.emailVerified,
      (state) => setEntitlement(state)
    );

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

    return () => {
      unsubNotes();
      unsubEntitlement();
      window.clearInterval(d1PollInterval);
    };
  }, [fbUser, showToast, rebuildMergedNotes, syncFromD1Cloud, flushOfflineAttachmentQueue]);

  // Automatic Trash expiry enforcement matching Android's trashRetentionPeriod (including R2 cleanup)
  useEffect(() => {
    if (!fbUser || !preferences || notes.length === 0) return;
    if (!cleanedTrashOnBootRef.current || activeSection === 'trash') {
      cleanedTrashOnBootRef.current = true;
      const snapshotNotes = [...notes];
      cleanupExpiredTrashInFirestore(
        fbUser.uid,
        snapshotNotes,
        preferences.trashRetentionPeriod
      )
        .then((expiredIds) => {
          if (expiredIds.length > 0) {
            const payload = expiredIds.map((id) => {
              const found = snapshotNotes.find((n) => n.id === id);
              return {
                noteId: id,
                attachmentUrls: found
                  ? [...found.imageUris, ...found.drawingUris, ...found.audioUris]
                  : [],
              };
            });
            api.emptyTrashPermanently(payload, 'trash_expired').catch(() => {});
          }
        })
        .catch(() => {});
    }
  }, [fbUser, preferences, notes, activeSection]);

  // Reset pagination when filters change
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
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
    try {
      await signInWithGoogleIdentity();
      setSharingOverride(null);
    } catch (err: any) {
      setAuthError(err?.message || 'Google Sign-In failed or was cancelled.');
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOutGoogleIdentity();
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

  const noteHasMeaningfulData = (n: Partial<Note>): boolean => {
    if (n.title && n.title.trim().length > 0) return true;
    if (n.content && n.content.trim().length > 0) return true;
    if (Array.isArray(n.checklist) && n.checklist.some((c) => c.text.trim().length > 0)) {
      return true;
    }
    if (Array.isArray(n.imageUris) && n.imageUris.length > 0) return true;
    if (Array.isArray(n.drawingUris) && n.drawingUris.length > 0) return true;
    if (Array.isArray(n.audioUris) && n.audioUris.length > 0) return true;
    if (Array.isArray(n.labels) && n.labels.length > 0) return true;
    if (n.reminderTime != null) return true;
    return false;
  };

  const handleCreateNote = (type: NoteType) => {
    if (!fbUser) return;
    const noteId = crypto.randomUUID();
    const initialLabels =
      activeSection === 'label' && activeLabel ? [activeLabel] : [];
    const now = Date.now();

    const draftNote: Note = {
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
      isDraft: true,
    };

    draftNoteIdsRef.current.add(noteId);
    setNotes((prev) => [draftNote, ...prev]);
    setInitialEditorAction(
      type === 'image' || type === 'drawing' || type === 'audio' || type === 'list'
        ? type
        : null
    );
    setEditingNoteId(noteId);
  };

  const flushPatch = useCallback(
    async (noteId: string) => {
      if (!fbUser) return;
      const inFlightCreate = creatingPromisesRef.current.get(noteId);
      if (inFlightCreate) {
        await inFlightCreate.catch(() => {});
      }

      const patch = pendingPatchesRef.current.get(noteId);
      if (!patch) return;
      pendingPatchesRef.current.delete(noteId);

      // If this is still a draft note, only create in Firestore once meaningful content exists
      if (draftNoteIdsRef.current.has(noteId)) {
        const localNote = notesRef.current.find((n) => n.id === noteId);
        const mergedNote = { ...(localNote || {}), ...patch };
        if (!noteHasMeaningfulData(mergedNote)) {
          return;
        }
        draftNoteIdsRef.current.delete(noteId);
        setSaveStatus('saving');
        const createPromise = createNoteInFirestore(fbUser.uid, {
          ...mergedNote,
          id: noteId,
        })
          .then(() => {
            setNotes((prev) =>
              prev.map((n) => (n.id === noteId ? { ...n, isDraft: false } : n))
            );
            api
              .upsertCloudNote({
                ...mergedNote,
                id: noteId,
                updatedAt: Date.now(),
                sourcePlatform: 'web',
              })
              .then((res) => {
                if (res?.note) d1NotesRef.current.set(noteId, res.note);
              })
              .catch(() => {});
            setSaveStatus(navigator.onLine ? 'saved' : 'offline');
          })
          .catch((err: any) => {
            draftNoteIdsRef.current.add(noteId);
            setSaveStatus('error');
            showToast(err?.message || 'Failed to save new note');
            throw err;
          })
          .finally(() => {
            creatingPromisesRef.current.delete(noteId);
          });
        creatingPromisesRef.current.set(noteId, createPromise);
        await createPromise;
        return;
      }

      setSaveStatus('saving');
      try {
        await updateNoteInFirestore(fbUser.uid, noteId, patch);
        const currentNote = notesRef.current.find((n) => n.id === noteId);
        if (currentNote) {
          api
            .upsertCloudNote({
              ...currentNote,
              ...patch,
              id: noteId,
              updatedAt: Date.now(),
              sourcePlatform: 'web',
            })
            .then((res) => {
              if (res?.note) d1NotesRef.current.set(noteId, res.note);
            })
            .catch(() => {});
        }
        setSaveStatus(navigator.onLine ? 'saved' : 'offline');
      } catch (err: any) {
        setSaveStatus('error');
        showToast(err?.message || 'Failed to sync note update');
        throw err;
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
        const localNote = notesRef.current.find((n) => n.id === noteId);
        const mergedCandidate = { ...(localNote || {}), ...merged };
        if (!draftNoteIdsRef.current.has(noteId) || noteHasMeaningfulData(mergedCandidate)) {
          setSaveStatus('saving');
        }
        const timer = window.setTimeout(() => {
          debounceTimersRef.current.delete(noteId);
          flushPatch(noteId).catch(() => {});
        }, 420);
        debounceTimersRef.current.set(noteId, timer);
      }
    },
    [flushPatch]
  );

  const handleCloseEditor = async () => {
    if (editingNoteId) {
      const timer = debounceTimersRef.current.get(editingNoteId);
      if (timer) {
        window.clearTimeout(timer);
        debounceTimersRef.current.delete(editingNoteId);
      }
      await flushPatch(editingNoteId).catch(() => {});

      if (draftNoteIdsRef.current.has(editingNoteId)) {
        const closedId = editingNoteId;
        draftNoteIdsRef.current.delete(closedId);
        pendingPatchesRef.current.delete(closedId);
        setNotes((prev) => prev.filter((n) => n.id !== closedId));
        setSaveStatus('saved');
      }
    }
    setEditingNoteId(null);
    setInitialEditorAction(null);
    setSearchNavTarget(null);
  };

  const handleDeleteForever = async (note: Note) => {
    if (!fbUser) return;
    if (!window.confirm('Permanently delete this note? This action cannot be undone.')) {
      return;
    }
    try {
      deletedNoteIdsRef.current.add(note.id);
      firestoreNotesRef.current.delete(note.id);
      d1NotesRef.current.delete(note.id);
      setNotes((prev) => prev.filter((n) => n.id !== note.id));

      const attachmentUrls = [...note.imageUris, ...note.drawingUris, ...note.audioUris];
      const [r2Result] = await Promise.all([
        api.deleteNotePermanently(note.id, attachmentUrls, 'note_deleted').catch(() => null),
        deleteNoteForeverInFirestore(fbUser.uid, note.id),
      ]);

      if (r2Result?.cleanup && r2Result.cleanup.failedCount > 0) {
        showToast('Note deleted; remaining cloud files queued for automatic cleanup retry.');
      }
    } catch (err: any) {
      deletedNoteIdsRef.current.delete(note.id);
      showToast(err?.message || 'Failed to delete note');
    }
  };

  const handleEmptyTrash = async () => {
    if (!fbUser) return;
    const trashedNotes = notes.filter((n) => n.isInTrash);
    const trashedIds = trashedNotes.map((n) => n.id);
    if (trashedIds.length === 0) return;
    if (!window.confirm('Empty Trash? All notes in Trash will be permanently deleted.')) {
      return;
    }
    for (const id of trashedIds) {
      deletedNoteIdsRef.current.add(id);
      firestoreNotesRef.current.delete(id);
      d1NotesRef.current.delete(id);
    }
    setNotes((prev) => prev.filter((n) => !n.isInTrash));

    const trashedPayload = trashedNotes.map((n) => ({
      noteId: n.id,
      attachmentUrls: [...n.imageUris, ...n.drawingUris, ...n.audioUris],
    }));

    const [r2Res] = await Promise.all([
      api.emptyTrashPermanently(trashedPayload, 'trash_emptied').catch(() => null),
      emptyTrashInFirestore(fbUser.uid, trashedIds),
    ]);
    if (r2Res && r2Res.totalFailed > 0) {
      showToast('Trash emptied; remaining R2 attachments queued for retry cleanup.');
    } else {
      showToast('Trash emptied and cloud attachments removed');
    }
  };

  const handleRestoreAllTrash = async () => {
    if (!fbUser) return;
    const trashedNotes = notes.filter((n) => n.isInTrash);
    const trashedIds = trashedNotes.map((n) => n.id);
    if (trashedIds.length === 0) return;
    await restoreAllTrashInFirestore(fbUser.uid, trashedIds);
    api
      .syncCloudNotes(
        trashedNotes.map((n) => ({
          ...n,
          isInTrash: false,
          isPinned: false,
          trashDeletedAt: null,
          updatedAt: Date.now(),
        }))
      )
      .catch(() => {});
    showToast('Restored all notes from Trash');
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

  const handleBatchPin = async () => {
    if (!fbUser || selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    const anyUnpinned = notes.some((n) => selectedIds.has(n.id) && !n.isPinned);
    await batchUpdateNotesInFirestore(fbUser.uid, ids, { isPinned: anyUnpinned });
    api
      .syncCloudNotes(
        notes
          .filter((n) => selectedIds.has(n.id))
          .map((n) => ({ ...n, isPinned: anyUnpinned, updatedAt: Date.now() }))
      )
      .catch(() => {});
    setSelectedIds(new Set());
  };

  const handleBatchColor = async (hexColor: string) => {
    if (!fbUser || selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    await batchUpdateNotesInFirestore(fbUser.uid, ids, { color: hexColor });
    api
      .syncCloudNotes(
        notes
          .filter((n) => selectedIds.has(n.id))
          .map((n) => ({ ...n, color: hexColor, updatedAt: Date.now() }))
      )
      .catch(() => {});
    setSelectedIds(new Set());
  };

  const handleBatchArchive = async () => {
    if (!fbUser || selectedIds.size === 0) return;
    const targetArchived = activeSection !== 'archive';
    await batchUpdateNotesInFirestore(fbUser.uid, Array.from(selectedIds), {
      isArchived: targetArchived,
      isPinned: false,
    });
    api
      .syncCloudNotes(
        notes
          .filter((n) => selectedIds.has(n.id))
          .map((n) => ({
            ...n,
            isArchived: targetArchived,
            isPinned: false,
            updatedAt: Date.now(),
          }))
      )
      .catch(() => {});
    setSelectedIds(new Set());
  };

  const handleBatchTrash = async () => {
    if (!fbUser || selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    if (activeSection === 'trash') {
      if (!window.confirm(`Permanently delete ${ids.length} selected notes?`)) return;
      const targetNotes = notes.filter((n) => selectedIds.has(n.id));
      for (const id of ids) {
        deletedNoteIdsRef.current.add(id);
        firestoreNotesRef.current.delete(id);
        d1NotesRef.current.delete(id);
      }
      setNotes((prev) => prev.filter((n) => !selectedIds.has(n.id)));

      const payload = targetNotes.map((n) => ({
        noteId: n.id,
        attachmentUrls: [...n.imageUris, ...n.drawingUris, ...n.audioUris],
      }));
      await Promise.all([
        api.emptyTrashPermanently(payload, 'note_deleted').catch(() => null),
        batchDeleteNotesForeverInFirestore(fbUser.uid, ids),
      ]);
    } else {
      await batchUpdateNotesInFirestore(fbUser.uid, ids, {
        isInTrash: true,
        isPinned: false,
      });
      const now = Date.now();
      api
        .syncCloudNotes(
          notes
            .filter((n) => selectedIds.has(n.id))
            .map((n) => ({
              ...n,
              isInTrash: true,
              isPinned: false,
              trashDeletedAt: now,
              updatedAt: now,
            }))
        )
        .catch(() => {});
    }
    setSelectedIds(new Set());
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
      <>
        <SignInView
          onSignIn={handleSignIn}
          isSigningIn={isSigningIn}
          error={authError}
          androidRefreshKey={androidRefreshKey}
          onOpenAbout={() => setAboutOpen(true)}
        />
        <AboutKeepModal isOpen={aboutOpen} onClose={() => setAboutOpen(false)} />
      </>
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

  const handleOpenSearchMatch = (n: Note, target: SearchNavTarget) => {
    setInitialEditorAction(null);
    setSearchNavTarget(target);
    setEditingNoteId(n.id);
  };

  const renderNoteGrid = (list: Note[]) => {
    if (viewMode === 'list') {
      return (
        <div className="max-w-2xl mx-auto space-y-3">
          {list.map((note) => (
            <NoteCard
              key={note.id}
              note={note}
              shareInfo={sharesMap[note.id] || null}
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
        onOpenAbout={() => setAboutOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        isAdmin={isAdmin}
        onOpenAdminAndroid={() => setAdminAndroidOpen(true)}
        androidDownloadEndpoint={androidDownloadEndpoint}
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
            Promise.all([
              syncFromD1Cloud(),
              flushOfflineAttachmentQueue(),
              api.processCleanupQueue().catch(() => null),
              api
                .getMyShares()
                .then((res) => {
                  const map: Record<string, ShareInfo> = {};
                  for (const s of res.shares) map[s.noteId] = s;
                  setSharesMap(map);
                })
                .catch(() => {}),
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
          onOpenAbout={() => setAboutOpen(true)}
          onSignOut={handleSignOut}
          selectedCount={selectedIds.size}
          onClearSelection={() => setSelectedIds(new Set())}
          onBatchPin={handleBatchPin}
          onBatchColor={handleBatchColor}
          onBatchArchive={handleBatchArchive}
          onBatchTrash={handleBatchTrash}
        />

        <main className="flex-1 px-3 sm:px-6 pb-24 pt-2 max-w-7xl w-full mx-auto space-y-6">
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
                  className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                >
                  <ImageIcon className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => handleCreateNote('audio')}
                  title="New audio note"
                  className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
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
                {activeSection === 'notes' && !searchQuery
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
                </div>
              )}
            </div>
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
        <FloatingAddFab onCreateNote={handleCreateNote} />
      )}

      {/* Note Editor Modal */}
      {editingNote && (
        <NoteEditorModal
          note={editingNote}
          allLabels={allLabels}
          entitlement={entitlement}
          shareInfo={sharesMap[editingNote.id] || null}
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
          initialAction={initialEditorAction}
        />
      )}

      {/* Edit Labels Modal */}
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

      {/* Settings Modal */}
      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        user={userInfo}
        preferences={activePrefs}
        entitlement={entitlement}
        notes={notes}
        storageBytes={storageBytes}
        isAdmin={isAdmin}
        onOpenAdminAndroid={() => setAdminAndroidOpen(true)}
        onUpdatePreferences={handleUpdatePreferences}
        onSignOut={handleSignOut}
      />

      {/* Admin Android App Download Management (Strictly restricted to verified tonygists@gmail.com) */}
      {isAdmin && (
        <AdminAndroidDownloadModal
          isOpen={adminAndroidOpen}
          onClose={() => setAdminAndroidOpen(false)}
          onConfigUpdated={() => setAndroidRefreshKey((k) => k + 1)}
        />
      )}

      {/* About Modal */}
      <AboutKeepModal isOpen={aboutOpen} onClose={() => setAboutOpen(false)} />

      {/* Subtle Toast Banner */}
      {toastMessage && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-semibold shadow-xl">
          {toastMessage}
        </div>
      )}
    </div>
  );
}
