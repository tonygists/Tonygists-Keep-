import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bell,
  Camera,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Copy,
  Crown,
  Download,
  Edit3,
  FileAudio,
  FileText,
  Highlighter,
  Image as ImageIcon,
  Languages,
  List,
  Loader2,
  Mic,
  Palette,
  Paperclip,
  PenTool,
  Pin,
  Plus,
  RotateCcw,
  RotateCw,
  Search,
  Share2,
  Smartphone,
  Square,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  blobToBase64,
  compressImageFile,
  createImageThumbnail,
  isCloudHttpUri,
  isLocalDeviceUri,
} from '../lib/api';
import { copyTextToClipboard, hasActiveTextSelection } from '../lib/clipboard';
import { getNoteColorClasses, KEEP_COLORS, normalizeHexColor } from '../lib/colors';
import { cacheMediaDataUrl, resolveWebMediaUrl } from '../lib/mediaCache';
import {
  enqueuePendingUpload,
  getPendingUploadsForNote,
  removePendingUpload,
  updatePendingUploadStatus,
} from '../lib/offlineAttachments';
import {
  findNoteOccurrences,
  splitTextWithHighlights,
  type SearchNavTarget,
} from '../lib/searchMatch';
import type {
  ChecklistItem,
  EntitlementState,
  Note,
  PendingUploadRecord,
  SaveStatus,
  ShareInfo,
} from '../types';
import { AudioRecorderModal } from './AudioRecorderModal';
import { DrawingCanvasModal } from './DrawingCanvasModal';
import { HighlightedText } from './HighlightedText';
import { ResilientMediaAudio, ResilientMediaImage } from './MediaElements';
import { ShareNoteModal } from './ShareNoteModal';

interface NoteEditorModalProps {
  note: Note;
  allLabels: string[];
  entitlement: EntitlementState;
  shareInfo: ShareInfo | null;
  attachmentFallbacks?: Record<string, string>;
  saveStatus: SaveStatus;
  searchQuery?: string;
  searchTarget?: SearchNavTarget | null;
  onClose: () => void;
  onPatchNote: (noteId: string, patch: Partial<Note>, immediate?: boolean) => Promise<void>;
  onShareUpdated: (share: ShareInfo | null) => void;
  onDeleteForever: (note: Note) => void;
  onRequirePremium?: () => void;
  onCopyText?: (text: string, label?: string) => Promise<void> | void;
  onNativeCopy?: () => void;
  onRegisterFallback?: (primaryUrl: string, fallbackUrl: string) => void;
  initialAction?: 'image' | 'drawing' | 'audio' | 'list' | null;
}

const LANGUAGES: Array<{ name: string; rtl?: boolean }> = [
  { name: 'English' },
  { name: 'Spanish' },
  { name: 'French' },
  { name: 'German' },
  { name: 'Portuguese' },
  { name: 'Italian' },
  { name: 'Japanese' },
  { name: 'Chinese (Simplified)' },
  { name: 'Chinese (Traditional)' },
  { name: 'Arabic', rtl: true },
  { name: 'Hindi' },
  { name: 'Yoruba' },
  { name: 'Igbo' },
  { name: 'Hausa' },
  { name: 'Russian' },
  { name: 'Korean' },
  { name: 'Dutch' },
  { name: 'Turkish' },
  { name: 'Swahili' },
];

export const NoteEditorModal: React.FC<NoteEditorModalProps> = ({
  note,
  allLabels,
  entitlement,
  shareInfo,
  attachmentFallbacks = {},
  saveStatus,
  searchQuery = '',
  searchTarget = null,
  onClose,
  onPatchNote,
  onShareUpdated,
  onDeleteForever,
  onRequirePremium,
  onCopyText,
  onNativeCopy,
  onRegisterFallback,
  initialAction,
}) => {
  const trimmedQuery = searchQuery.trim();
  const isSearchActive = trimmedQuery.length > 0;

  const [title, setTitle] = useState(note.title);
  const [content, setContent] = useState(note.content);
  const [checklist, setChecklist] = useState<ChecklistItem[]>(note.checklist);
  const [isListMode, setIsListMode] = useState(
    initialAction === 'list' || note.checklist.length > 0
  );
  const [newItemText, setNewItemText] = useState('');

  // Search highlight & edit-mode states
  const [isEditingTitle, setIsEditingTitle] = useState(!isSearchActive);
  const [isEditingBody, setIsEditingBody] = useState(!isSearchActive);
  const [editingChecklistId, setEditingChecklistId] = useState<string | null>(null);
  const [activeOccurrenceIdx, setActiveOccurrenceIdx] = useState<number>(() =>
    searchTarget && searchTarget.noteId === note.id ? searchTarget.occurrenceIndex : 0
  );
  const [copiedEditorKey, setCopiedEditorKey] = useState<string | null>(null);

  const handleEditorCopy = async (text: string, key: string, label?: string) => {
    if (onCopyText) {
      await onCopyText(text, label);
    } else {
      await copyTextToClipboard(text);
    }
    setCopiedEditorKey(key);
    window.setTimeout(() => {
      setCopiedEditorKey((curr) => (curr === key ? null : curr));
    }, 1800);
  };

  // Popovers & modals
  const [colorOpen, setColorOpen] = useState(false);
  const [labelOpen, setLabelOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [reminderOpen, setReminderOpen] = useState(false);
  const [translateOpen, setTranslateOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [drawingOpen, setDrawingOpen] = useState(initialAction === 'drawing');
  const [editingDrawingUri, setEditingDrawingUri] = useState<string | null>(null);
  const [audioOpen, setAudioOpen] = useState(
    initialAction === 'audio' && entitlement.hasPremiumAccess
  );
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [translating, setTranslating] = useState(false);
  const [selectedLanguage, setSelectedLanguage] = useState<string | null>(null);
  const [translationError, setTranslationError] = useState<string | null>(null);
  const [confirmReplaceOriginal, setConfirmReplaceOriginal] = useState(false);
  const [translatedResult, setTranslatedResult] = useState<{
    targetLanguage: string;
    title: string;
    content: string;
    checklistItems: string[];
    rtl?: boolean;
  } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadStatusText, setUploadStatusText] = useState<string | null>(null);
  const [pendingUploads, setPendingUploads] = useState<PendingUploadRecord[]>([]);
  const [localFallbacks, setLocalFallbacks] = useState<Record<string, string>>({});

  // Reminder draft fields
  const defaultRemDate = useMemo(() => {
    const d = note.reminderTime ? new Date(note.reminderTime) : new Date(Date.now() + 3600_000);
    return d.toISOString().slice(0, 10);
  }, [note.reminderTime]);
  const defaultRemTime = useMemo(() => {
    const d = note.reminderTime ? new Date(note.reminderTime) : new Date(Date.now() + 3600_000);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }, [note.reminderTime]);

  const [remDate, setRemDate] = useState(defaultRemDate);
  const [remTime, setRemTime] = useState(defaultRemTime);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const audioFileInputRef = useRef<HTMLInputElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLTextAreaElement>(null);
  const newItemInputRef = useRef<HTMLInputElement>(null);
  const checklistContainerRef = useRef<HTMLDivElement>(null);
  const scrollBodyRef = useRef<HTMLDivElement>(null);
  const translateMenuRef = useRef<HTMLDivElement>(null);
  const hasAutoTriggeredImageRef = useRef(false);
  const uploadingIdsRef = useRef<Set<string>>(new Set());
  const noteRef = useRef(note);
  noteRef.current = note;

  const resolvedFallbacks = useMemo(
    () => ({ ...attachmentFallbacks, ...localFallbacks }),
    [attachmentFallbacks, localFallbacks]
  );

  // Compute live search occurrences aligned 1:1 with rendered fields
  const liveNote = useMemo(
    () => ({ ...note, title, content, checklist }),
    [note, title, content, checklist]
  );

  const noteOccurrences = useMemo(
    () => (isSearchActive ? findNoteOccurrences(liveNote, trimmedQuery) : []),
    [liveNote, isSearchActive, trimmedQuery]
  );

  const occurrenceOffsets = useMemo(() => {
    if (!isSearchActive) {
      return {
        title: 0,
        content: 0,
        checklist: new Map<string, number>(),
        labels: new Map<string, number>(),
      };
    }
    const countMatches = (t: string) =>
      splitTextWithHighlights(t, trimmedQuery).filter((s) => s.isMatch).length;

    let cursor = 0;
    const titleOffset = cursor;
    cursor += countMatches(title);

    const contentOffset = cursor;
    cursor += countMatches(content);

    const checklistMap = new Map<string, number>();
    for (const item of checklist) {
      checklistMap.set(item.id, cursor);
      cursor += countMatches(item.text);
    }

    const labelMap = new Map<string, number>();
    for (const lbl of note.labels) {
      labelMap.set(lbl, cursor);
      cursor += countMatches(lbl);
    }

    return {
      title: titleOffset,
      content: contentOffset,
      checklist: checklistMap,
      labels: labelMap,
    };
  }, [isSearchActive, trimmedQuery, title, content, checklist, note.labels]);

  // Reset search/edit state whenever opening a different note or search target
  useEffect(() => {
    setTitle(note.title);
    setContent(note.content);
    setChecklist(note.checklist);
    setIsListMode(initialAction === 'list' || note.checklist.length > 0);
    setEditingChecklistId(null);
    setDrawingOpen(initialAction === 'drawing');
    setEditingDrawingUri(null);
    setAudioOpen(initialAction === 'audio' && entitlement.hasPremiumAccess);
    setTranslateOpen(false);
    setTranslatedResult(null);
    setConfirmReplaceOriginal(false);
    setTranslationError(null);
    hasAutoTriggeredImageRef.current = false;

    if (isSearchActive) {
      const targetIdx =
        searchTarget && searchTarget.noteId === note.id
          ? searchTarget.occurrenceIndex
          : 0;
      setActiveOccurrenceIdx(targetIdx);
      setIsEditingTitle(false);
      setIsEditingBody(false);
    } else {
      setActiveOccurrenceIdx(0);
      setIsEditingTitle(true);
      setIsEditingBody(true);
    }

    let cancelled = false;
    getPendingUploadsForNote(note.id).then((list) => {
      if (!cancelled) setPendingUploads(list);
    });

    // Reconcile cloud attachment metadata & R2 URLs with note URIs (fixes stale Android pending local URIs)
    api
      .getNoteAttachments(note.id)
      .then((res) => {
        if (cancelled || !Array.isArray(res.attachments) || res.attachments.length === 0) return;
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
        setLocalFallbacks((prev) => ({ ...prev, ...fbMap }));

        const currentNote = noteRef.current;
        const patch: Partial<Note> = {};
        if (currentNote.imageUris.some(isLocalDeviceUri) && syncedByKind.image.length > 0) {
          const cloudExisting = currentNote.imageUris.filter(isCloudHttpUri);
          patch.imageUris = Array.from(new Set([...cloudExisting, ...syncedByKind.image]));
        }
        if (currentNote.drawingUris.some(isLocalDeviceUri) && syncedByKind.drawing.length > 0) {
          const cloudExisting = currentNote.drawingUris.filter(isCloudHttpUri);
          patch.drawingUris = Array.from(new Set([...cloudExisting, ...syncedByKind.drawing]));
        }
        if (currentNote.audioUris.some(isLocalDeviceUri) && syncedByKind.audio.length > 0) {
          const cloudExisting = currentNote.audioUris.filter(isCloudHttpUri);
          patch.audioUris = Array.from(new Set([...cloudExisting, ...syncedByKind.audio]));
        }
        if (Object.keys(patch).length > 0) {
          onPatchNote(currentNote.id, patch, true).catch(() => {});
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [note.id, searchTarget, isSearchActive, initialAction, entitlement.hasPremiumAccess]);

  // Sync incoming remote updates from Android/another tab when not actively editing that field
  useEffect(() => {
    if (document.activeElement !== titleInputRef.current) {
      setTitle(note.title);
    }
    if (document.activeElement !== contentRef.current) {
      setContent(note.content);
    }
    const isEditingChecklist = Boolean(
      checklistContainerRef.current &&
        document.activeElement &&
        checklistContainerRef.current.contains(document.activeElement)
    );
    if (!isEditingChecklist) {
      setChecklist(note.checklist);
    }
    if (note.checklist.length > 0) setIsListMode(true);
  }, [note.id, note.updatedAt, note.title, note.content, note.checklist]);

  useEffect(() => {
    if (initialAction === 'image' && !hasAutoTriggeredImageRef.current) {
      hasAutoTriggeredImageRef.current = true;
      if (!entitlement.hasPremiumAccess) {
        onRequirePremium?.();
      } else {
        fileInputRef.current?.click();
      }
      return;
    }
    if (initialAction === 'audio' && !entitlement.hasPremiumAccess) {
      onRequirePremium?.();
      return;
    }
    if (initialAction === 'list') {
      const raf = requestAnimationFrame(() => newItemInputRef.current?.focus());
      return () => cancelAnimationFrame(raf);
    }
  }, [initialAction, note.id, entitlement.hasPremiumAccess, onRequirePremium]);

  const handleRequestClose = useCallback(async () => {
    const pendingText = newItemText.trim();
    if (pendingText) {
      const next: ChecklistItem[] = [
        ...checklist,
        { id: crypto.randomUUID(), text: pendingText, isChecked: false },
      ];
      setChecklist(next);
      setNewItemText('');
      await onPatchNote(note.id, { checklist: next }, true);
    }
    onClose();
  }, [newItemText, checklist, note.id, onPatchNote, onClose]);

  // Escape key closes modal cleanly (or open translate dropdown first)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (translateOpen) {
          setTranslateOpen(false);
          return;
        }
        if (!drawingOpen && !audioOpen && !shareOpen && !lightboxUrl) {
          handleRequestClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRequestClose, translateOpen, drawingOpen, audioOpen, shareOpen, lightboxUrl]);

  // Close language dropdown on outside click
  useEffect(() => {
    if (!translateOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        translateMenuRef.current &&
        e.target instanceof Node &&
        !translateMenuRef.current.contains(e.target)
      ) {
        setTranslateOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [translateOpen]);

  const scrollToOccurrence = useCallback((idx: number) => {
    const container = scrollBodyRef.current;
    if (!container) return;
    const markEl = container.querySelector<HTMLElement>(
      `[data-note-occurrence="${idx}"]`
    );
    if (!markEl) return;

    const containerRect = container.getBoundingClientRect();
    const markRect = markEl.getBoundingClientRect();
    const offsetInsideContainer =
      markRect.top - containerRect.top + container.scrollTop;
    const desiredTop = Math.max(
      0,
      offsetInsideContainer - container.clientHeight * 0.36
    );
    container.scrollTo({ top: desiredTop, behavior: 'smooth' });
  }, []);

  // Scroll reliably to the active search match after render & layout settle
  useEffect(() => {
    if (!isSearchActive || noteOccurrences.length === 0) return;

    const clampedIdx = Math.min(activeOccurrenceIdx, noteOccurrences.length - 1);
    let cancelled = false;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (!cancelled) scrollToOccurrence(clampedIdx);
      });
    });

    const settleTimer = window.setTimeout(() => {
      if (!cancelled) scrollToOccurrence(clampedIdx);
    }, 120);

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      window.clearTimeout(settleTimer);
    };
  }, [
    note.id,
    isSearchActive,
    activeOccurrenceIdx,
    noteOccurrences.length,
    isEditingBody,
    isEditingTitle,
    editingChecklistId,
    isListMode,
    scrollToOccurrence,
  ]);

  const jumpToOccurrence = (nextIdx: number) => {
    if (noteOccurrences.length === 0) return;
    const wrapped =
      ((nextIdx % noteOccurrences.length) + noteOccurrences.length) %
      noteOccurrences.length;
    const targetOcc = noteOccurrences[wrapped];
    if (targetOcc.field === 'title') setIsEditingTitle(false);
    if (targetOcc.field === 'content') setIsEditingBody(false);
    if (targetOcc.field === 'checklist') setEditingChecklistId(null);
    setActiveOccurrenceIdx(wrapped);
  };

  const wordCount = useMemo(() => {
    const combined = `${title} ${content} ${checklist.map((c) => c.text).join(' ')}`.trim();
    if (!combined) return 0;
    return combined.split(/\s+/).filter(Boolean).length;
  }, [title, content, checklist]);

  const charCount = useMemo(() => {
    return (
      title.length +
      content.length +
      checklist.reduce((acc, c) => acc + c.text.length, 0)
    );
  }, [title, content, checklist]);

  const handleTitleChange = (val: string) => {
    setTitle(val);
    onPatchNote(note.id, { title: val });
  };

  const handleContentChange = (val: string) => {
    setContent(val);
    onPatchNote(note.id, { content: val });
  };

  const handleInsertPrefix = (prefix: string) => {
    setIsEditingBody(true);
    requestAnimationFrame(() => {
      const el = contentRef.current;
      if (!el) {
        const next = content ? `${content}\n${prefix}` : prefix;
        handleContentChange(next);
        return;
      }
      const start = el.selectionStart ?? content.length;
      const end = el.selectionEnd ?? content.length;
      const before = content.slice(0, start);
      const after = content.slice(end);
      const needsNewline = before.length > 0 && !before.endsWith('\n');
      const insertion = `${needsNewline ? '\n' : ''}${prefix}`;
      const next = `${before}${insertion}${after}`;
      handleContentChange(next);
      requestAnimationFrame(() => {
        el.focus();
        const cursor = before.length + insertion.length;
        el.setSelectionRange(cursor, cursor);
      });
    });
  };

  const commitChecklist = (next: ChecklistItem[], immediate = false) => {
    setChecklist(next);
    onPatchNote(note.id, { checklist: next }, immediate);
  };

  const handleAddChecklistItem = () => {
    const text = newItemText.trim();
    if (!text) return;
    const next: ChecklistItem[] = [
      ...checklist,
      {
        id: crypto.randomUUID(),
        text,
        isChecked: false,
      },
    ];
    setNewItemText('');
    commitChecklist(next, true);
  };

  const handleToggleItem = (itemId: string) => {
    const toggled = checklist.map((item) =>
      item.id === itemId ? { ...item, isChecked: !item.isChecked } : item
    );
    const unfinished = toggled.filter((i) => !i.isChecked);
    const finished = toggled.filter((i) => i.isChecked);
    commitChecklist([...unfinished, ...finished], true);
  };

  const handleMoveItem = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= checklist.length) return;
    const copy = [...checklist];
    const [removed] = copy.splice(index, 1);
    copy.splice(target, 0, removed);
    commitChecklist(copy, true);
  };

  const handleUpdateItemText = (itemId: string, text: string) => {
    const next = checklist.map((i) => (i.id === itemId ? { ...i, text } : i));
    setChecklist(next);
    onPatchNote(note.id, { checklist: next });
  };

  const handleDeleteItem = (itemId: string) => {
    commitChecklist(checklist.filter((i) => i.id !== itemId), true);
  };

  const handleToggleChecklistMode = () => {
    if (!isListMode) {
      setIsListMode(true);
      const lines = content
        .split('\n')
        .map((l) => l.replace(/^[•\-*]\s+/, '').trim())
        .filter(Boolean);
      const items: ChecklistItem[] =
        checklist.length > 0
          ? checklist
          : lines.map((line) => ({
              id: crypto.randomUUID(),
              text: line,
              isChecked: false,
            }));
      setChecklist(items);
      onPatchNote(note.id, { checklist: items, content: checklist.length > 0 ? content : '' }, true);
      if (checklist.length === 0) setContent('');
      requestAnimationFrame(() => newItemInputRef.current?.focus());
    } else {
      setIsListMode(false);
      setIsEditingBody(true);
      const allItems = newItemText.trim()
        ? [...checklist, { id: crypto.randomUUID(), text: newItemText.trim(), isChecked: false }]
        : checklist;
      setNewItemText('');
      const plain = allItems.map((i) => i.text).filter(Boolean).join('\n');
      const nextContent = content ? `${content}\n${plain}`.trim() : plain;
      setContent(nextContent);
      setChecklist([]);
      onPatchNote(note.id, { content: nextContent, checklist: [] }, true);
    }
  };

  const uploadSinglePendingRecord = async (
    record: PendingUploadRecord
  ): Promise<{ url: string | null; error: string | null }> => {
    if (uploadingIdsRef.current.has(record.id)) {
      return { url: null, error: null };
    }
    uploadingIdsRef.current.add(record.id);
    await updatePendingUploadStatus(record.id, 'uploading');
    setPendingUploads((prev) =>
      prev.map((p) =>
        p.id === record.id
          ? { ...p, status: 'uploading', progressPercent: 5, error: undefined }
          : p
      )
    );
    try {
      const res = await api.uploadMedia(
        {
          attachmentId: record.id,
          noteId: record.noteId,
          kind: record.kind,
          filename: record.filename,
          mimeType: record.mimeType,
          base64Data: record.base64Data,
          thumbnailBase64: record.thumbnailBase64,
          width: record.width ?? null,
          height: record.height ?? null,
          sourcePlatform: 'web',
        },
        (pct) => {
          setPendingUploads((prev) =>
            prev.map((p) => (p.id === record.id ? { ...p, progressPercent: pct } : p))
          );
          setUploadStatusText(
            record.kind === 'audio'
              ? `Uploading audio (${pct}%)...`
              : record.kind === 'drawing'
                ? `Uploading drawing (${pct}%)...`
                : `Uploading image (${pct}%)...`
          );
        }
      );
      if (res.publicUrl && res.fallbackUrl && res.publicUrl !== res.fallbackUrl) {
        setLocalFallbacks((prev) => ({
          ...prev,
          [res.publicUrl!]: res.fallbackUrl!,
        }));
      }
      await cacheMediaDataUrl(res.url, record.base64Data);
      if (record.thumbnailBase64) {
        await cacheMediaDataUrl(res.url, record.thumbnailBase64, true);
      }
      await removePendingUpload(record.id);
      setPendingUploads((prev) => prev.filter((p) => p.id !== record.id));
      return { url: res.url, error: null };
    } catch (err: any) {
      const offline = !navigator.onLine;
      const nextStatus: PendingUploadRecord['status'] = offline ? 'pending' : 'failed';
      const errMsg = offline
        ? 'Offline — queued for upload'
        : err?.message || 'Upload failed';
      if (err?.status === 403 && err?.data?.code === 'PREMIUM_REQUIRED') {
        onRequirePremium?.();
      }
      await updatePendingUploadStatus(record.id, nextStatus, errMsg);
      setPendingUploads((prev) =>
        prev.map((p) =>
          p.id === record.id
            ? { ...p, status: nextStatus, progressPercent: undefined, error: errMsg }
            : p
        )
      );
      return { url: null, error: errMsg };
    } finally {
      uploadingIdsRef.current.delete(record.id);
    }
  };

  const handleRetryPendingUpload = async (record: PendingUploadRecord) => {
    if (record.kind !== 'drawing' && !entitlement.hasPremiumAccess) {
      onRequirePremium?.();
      return;
    }
    setUploadError(null);
    setUploading(true);
    setUploadStatusText(
      record.kind === 'audio'
        ? 'Uploading audio...'
        : record.kind === 'drawing'
          ? 'Uploading drawing...'
          : 'Uploading image...'
    );
    try {
      const { url: uploadedUrl, error } = await uploadSinglePendingRecord(record);
      if (uploadedUrl) {
        const field =
          record.kind === 'drawing'
            ? 'drawingUris'
            : record.kind === 'audio'
              ? 'audioUris'
              : 'imageUris';
        const existing = noteRef.current[field];
        if (!existing.includes(uploadedUrl)) {
          await onPatchNote(note.id, { [field]: [...existing, uploadedUrl] }, true);
        }
        setUploadStatusText(
          record.kind === 'audio'
            ? 'Audio synced.'
            : record.kind === 'drawing'
              ? 'Drawing synced.'
              : 'Image synced.'
        );
        window.setTimeout(() => setUploadStatusText(null), 3000);
      } else {
        setUploadError(error || 'Upload failed – Tap to retry.');
        setUploadStatusText(null);
      }
    } finally {
      setUploading(false);
    }
  };

  // Auto-retry offline pending uploads inside editor once connection restores
  useEffect(() => {
    const onOnline = () => {
      pendingUploads
        .filter((p) => p.status === 'pending')
        .forEach((rec) => {
          handleRetryPendingUpload(rec).catch(() => {});
        });
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [pendingUploads]);

  const handleDiscardPendingUpload = async (recordId: string) => {
    await removePendingUpload(recordId);
    setPendingUploads((prev) => prev.filter((p) => p.id !== recordId));
  };

  const handleImageFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    if (!entitlement.hasPremiumAccess) {
      onRequirePremium?.();
      return;
    }
    setUploadError(null);
    setUploading(true);
    setUploadStatusText('Uploading image...');
    try {
      const nextUris = [...noteRef.current.imageUris];
      let anySynced = false;
      let anyFailedError: string | null = null;
      for (const file of Array.from(files)) {
        if (file.size === 0) continue;
        const compressed = await compressImageFile(file);
        const attachmentId = crypto.randomUUID();
        const record: PendingUploadRecord = {
          id: attachmentId,
          noteId: note.id,
          kind: 'image',
          filename: file.name || 'photo.jpg',
          mimeType: compressed.mimeType,
          base64Data: compressed.base64,
          thumbnailBase64: compressed.thumbnailBase64,
          width: compressed.width,
          height: compressed.height,
          status: navigator.onLine ? 'uploading' : 'pending',
          createdAt: Date.now(),
        };
        await enqueuePendingUpload(record);
        setPendingUploads((prev) => [...prev, record]);

        if (!navigator.onLine) {
          setUploadStatusText('Pending upload.');
          continue;
        }

        const { url: uploadedUrl, error } = await uploadSinglePendingRecord(record);
        if (uploadedUrl) {
          nextUris.push(uploadedUrl);
          anySynced = true;
        } else {
          anyFailedError = error || 'Upload failed – Tap to retry.';
        }
      }
      if (nextUris.length !== noteRef.current.imageUris.length) {
        await onPatchNote(note.id, { imageUris: nextUris }, true);
      }
      if (anyFailedError) {
        setUploadError(anyFailedError);
        setUploadStatusText(null);
      } else if (anySynced) {
        setUploadStatusText('Image synced.');
        window.setTimeout(() => setUploadStatusText(null), 3000);
      }
    } catch (err: any) {
      setUploadError(err?.message || 'Failed to upload image');
      setUploadStatusText(null);
    } finally {
      setUploading(false);
      setAttachOpen(false);
    }
  };

  const handleSaveDrawing = async (dataUrl: string) => {
    const replacingUri = editingDrawingUri;
    setUploadError(null);
    setUploading(true);
    setUploadStatusText(replacingUri ? 'Updating drawing...' : 'Uploading drawing...');
    try {
      const thumbInfo = await createImageThumbnail(dataUrl);
      const attachmentId = crypto.randomUUID();

      if (!navigator.onLine) {
        const record: PendingUploadRecord = {
          id: attachmentId,
          noteId: note.id,
          kind: 'drawing',
          filename: `drawing-${Date.now()}.png`,
          mimeType: 'image/png',
          base64Data: dataUrl,
          thumbnailBase64: thumbInfo.thumbnailBase64,
          width: thumbInfo.width,
          height: thumbInfo.height,
          status: 'pending',
          createdAt: Date.now(),
        };
        await enqueuePendingUpload(record);
        setPendingUploads((prev) => [...prev, record]);
        setUploadStatusText('Drawing queued for upload.');
        setEditingDrawingUri(null);
        return;
      }

      const res = await api.uploadMedia({
        attachmentId,
        noteId: note.id,
        kind: 'drawing',
        filename: `drawing-${Date.now()}.png`,
        mimeType: 'image/png',
        base64Data: dataUrl,
        thumbnailBase64: thumbInfo.thumbnailBase64,
        width: thumbInfo.width,
        height: thumbInfo.height,
        sourcePlatform: 'web',
      });
      if (res.publicUrl && res.fallbackUrl && res.publicUrl !== res.fallbackUrl) {
        setLocalFallbacks((prev) => ({
          ...prev,
          [res.publicUrl!]: res.fallbackUrl!,
        }));
        onRegisterFallback?.(res.publicUrl, res.fallbackUrl);
      }
      await cacheMediaDataUrl(res.url, dataUrl);
      if (thumbInfo.thumbnailBase64) {
        await cacheMediaDataUrl(res.url, thumbInfo.thumbnailBase64, true);
      }

      const currentDrawings = noteRef.current.drawingUris;
      const nextDrawings =
        replacingUri && currentDrawings.includes(replacingUri)
          ? currentDrawings.map((u) => (u === replacingUri ? res.url : u))
          : [...currentDrawings, res.url];

      await onPatchNote(note.id, { drawingUris: nextDrawings }, true);

      if (replacingUri && replacingUri !== res.url && isCloudHttpUri(replacingUri)) {
        await api.deleteMedia(replacingUri, note.id).catch(() => {});
      }
      setEditingDrawingUri(null);
      setUploadStatusText(replacingUri ? 'Drawing updated.' : 'Drawing synced.');
      window.setTimeout(() => setUploadStatusText(null), 3000);
    } catch (err: any) {
      const msg = err?.message || 'Failed to save drawing';
      setUploadError(msg);
      setUploadStatusText(null);
      throw new Error(msg);
    } finally {
      setUploading(false);
    }
  };

  const handleSaveAudio = async (
    blob: Blob,
    _durationSec: number,
    mimeType: string,
    customFilename?: string
  ) => {
    if (!entitlement.hasPremiumAccess) {
      onRequirePremium?.();
      throw new Error('Audio recording requires Tonygists Keep Premium.');
    }
    setUploadError(null);
    setUploading(true);
    setUploadStatusText('Uploading audio...');
    try {
      const base64Data = await blobToBase64(blob);
      const ext = mimeType.includes('mp4')
        ? 'm4a'
        : mimeType.includes('ogg')
          ? 'ogg'
          : mimeType.includes('mpeg') || mimeType.includes('mp3')
            ? 'mp3'
            : mimeType.includes('wav')
              ? 'wav'
              : 'webm';
      const filename = customFilename || `voice-memo-${Date.now()}.${ext}`;
      const attachmentId = crypto.randomUUID();

      if (!navigator.onLine) {
        const record: PendingUploadRecord = {
          id: attachmentId,
          noteId: note.id,
          kind: 'audio',
          filename,
          mimeType: mimeType || 'audio/webm',
          base64Data,
          status: 'pending',
          createdAt: Date.now(),
        };
        await enqueuePendingUpload(record);
        setPendingUploads((prev) => [...prev, record]);
        setUploadStatusText('Audio queued for upload.');
        return;
      }

      const res = await api.uploadMedia(
        {
          attachmentId,
          noteId: note.id,
          kind: 'audio',
          filename,
          mimeType: mimeType || 'audio/webm',
          base64Data,
          sourcePlatform: 'web',
        },
        (pct) => setUploadStatusText(`Uploading audio (${pct}%)...`)
      );
      if (res.publicUrl && res.fallbackUrl && res.publicUrl !== res.fallbackUrl) {
        setLocalFallbacks((prev) => ({
          ...prev,
          [res.publicUrl!]: res.fallbackUrl!,
        }));
      }
      await cacheMediaDataUrl(res.url, base64Data);
      await onPatchNote(
        note.id,
        { audioUris: [...noteRef.current.audioUris, res.url] },
        true
      );
      setUploadStatusText('Audio synced.');
      window.setTimeout(() => setUploadStatusText(null), 3000);
    } catch (err: any) {
      const msg = err?.message || 'Failed to save audio recording';
      if (err?.status === 403 && err?.data?.code === 'PREMIUM_REQUIRED') {
        onRequirePremium?.();
      }
      setUploadError(msg);
      setUploadStatusText(null);
      throw new Error(msg);
    } finally {
      setUploading(false);
    }
  };

  const handleAudioFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    if (!entitlement.hasPremiumAccess) {
      onRequirePremium?.();
      return;
    }
    setUploadError(null);
    setUploading(true);
    setUploadStatusText('Uploading audio...');
    try {
      const nextUris = [...noteRef.current.audioUris];
      let anySynced = false;
      let anyFailedError: string | null = null;
      for (const file of Array.from(files)) {
        if (file.size === 0) continue;
        if (file.size > 20 * 1024 * 1024) {
          throw new Error(`${file.name} exceeds the 20 MB audio upload limit.`);
        }
        const base64Data = await blobToBase64(file);
        const attachmentId = crypto.randomUUID();
        const record: PendingUploadRecord = {
          id: attachmentId,
          noteId: note.id,
          kind: 'audio',
          filename: file.name || `audio-${Date.now()}.mp3`,
          mimeType: file.type || 'audio/mpeg',
          base64Data,
          status: navigator.onLine ? 'uploading' : 'pending',
          createdAt: Date.now(),
        };
        await enqueuePendingUpload(record);
        setPendingUploads((prev) => [...prev, record]);

        if (!navigator.onLine) {
          setUploadStatusText('Audio queued for upload.');
          continue;
        }

        const { url: uploadedUrl, error } = await uploadSinglePendingRecord(record);
        if (uploadedUrl) {
          nextUris.push(uploadedUrl);
          anySynced = true;
        } else {
          anyFailedError = error || 'Audio upload failed – Tap to retry.';
        }
      }
      if (nextUris.length !== noteRef.current.audioUris.length) {
        await onPatchNote(note.id, { audioUris: nextUris }, true);
      }
      if (anyFailedError) {
        setUploadError(anyFailedError);
        setUploadStatusText(null);
      } else if (anySynced) {
        setUploadStatusText('Audio synced.');
        window.setTimeout(() => setUploadStatusText(null), 3000);
      }
    } catch (err: any) {
      setUploadError(err?.message || 'Failed to upload audio file');
      setUploadStatusText(null);
    } finally {
      setUploading(false);
      setAttachOpen(false);
    }
  };

  const handleRemoveMediaUri = async (
    field: 'imageUris' | 'drawingUris' | 'audioUris',
    uri: string
  ) => {
    try {
      const next = noteRef.current[field].filter((u) => u !== uri);
      await onPatchNote(note.id, { [field]: next }, true);
      if (isCloudHttpUri(uri)) {
        await api.deleteMedia(uri, note.id).catch(() => {});
      }
    } catch (err: any) {
      setUploadError(err?.message || 'Failed to remove attachment');
    }
  };

  const handleToggleLabel = (labelName: string) => {
    const has = note.labels.includes(labelName);
    const nextLabels = has
      ? note.labels.filter((l) => l !== labelName)
      : [...note.labels, labelName];
    onPatchNote(note.id, { labels: nextLabels }, true);
  };

  const handleSaveReminder = async () => {
    const timestamp = new Date(`${remDate}T${remTime || '09:00'}`).getTime();
    if (Number.isNaN(timestamp)) return;
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
    await onPatchNote(note.id, { reminderTime: timestamp }, true);
    setReminderOpen(false);
  };

  const handleTranslate = async (lang: string) => {
    if (translating) return;
    setTranslateOpen(false);
    setTranslationError(null);
    setConfirmReplaceOriginal(false);

    const hasTitle = title.trim().length > 0;
    const hasContent = content.trim().length > 0;
    const hasChecklist = checklist.some((c) => c.text.trim().length > 0);
    if (!hasTitle && !hasContent && !hasChecklist) {
      setTranslationError(
        'Note is empty. Add a title, content, or checklist item before translating.'
      );
      return;
    }

    setSelectedLanguage(lang);
    setTranslating(true);
    try {
      const res = await api.translateNote({
        title,
        content,
        checklistItems: checklist.map((c) => c.text),
        targetLanguage: lang,
      });
      const langMeta = LANGUAGES.find((l) => l.name === lang);
      setTranslatedResult({
        targetLanguage: res.targetLanguage || lang,
        title: res.title ?? '',
        content: res.content ?? '',
        checklistItems: Array.isArray(res.checklistItems)
          ? res.checklistItems
          : checklist.map((c) => c.text),
        rtl: langMeta?.rtl,
      });
    } catch (err: any) {
      setTranslationError(err?.message || 'Translation failed. Please try again.');
    } finally {
      setTranslating(false);
    }
  };

  const buildTranslatedCopyText = () => {
    if (!translatedResult) return '';
    const parts: string[] = [];
    if (translatedResult.title.trim()) {
      parts.push(translatedResult.title);
    }
    if (translatedResult.content.trim()) {
      parts.push(translatedResult.content);
    }
    if (translatedResult.checklistItems.length > 0) {
      const lines = checklist.map((item, idx) => {
        const prefix = item.isChecked ? '[x] ' : '[ ] ';
        return `${prefix}${translatedResult.checklistItems[idx] ?? item.text}`;
      });
      parts.push(lines.join('\n'));
    }
    return parts.join('\n\n');
  };

  const handleConfirmReplaceWithTranslation = async () => {
    if (!translatedResult) return;
    const nextTitle = translatedResult.title;
    const nextContent = translatedResult.content;
    const nextList = checklist.map((item, idx) => ({
      ...item,
      text: translatedResult.checklistItems[idx] ?? item.text,
    }));

    setTitle(nextTitle);
    setContent(nextContent);
    setChecklist(nextList);
    setTranslatedResult(null);
    setConfirmReplaceOriginal(false);

    await onPatchNote(
      note.id,
      {
        title: nextTitle,
        content: nextContent,
        checklist: nextList,
      },
      true
    );
  };

  const handleKeepBothVersions = async () => {
    if (!translatedResult) return;
    const langLabel = translatedResult.targetLanguage;

    if (isListMode && checklist.length > 0) {
      const appendedItems: ChecklistItem[] = translatedResult.checklistItems.map((txt, idx) => ({
        id: crypto.randomUUID(),
        text: `[${langLabel}] ${txt}`,
        isChecked: checklist[idx]?.isChecked ?? false,
      }));
      const nextList = [...checklist, ...appendedItems];
      const nextTitle =
        translatedResult.title.trim() &&
        translatedResult.title.trim() !== title.trim()
          ? `${title}${title.trim() ? ' / ' : ''}${translatedResult.title}`
          : title;

      setTitle(nextTitle);
      setChecklist(nextList);
      setTranslatedResult(null);
      setConfirmReplaceOriginal(false);
      await onPatchNote(
        note.id,
        {
          title: nextTitle,
          checklist: nextList,
        },
        true
      );
      return;
    }

    const translatedSections: string[] = [];
    if (translatedResult.title.trim()) {
      translatedSections.push(translatedResult.title.trim());
    }
    if (translatedResult.content.trim()) {
      translatedSections.push(translatedResult.content);
    }
    const block = `--- ${langLabel} Translation ---\n${translatedSections.join('\n\n')}`;
    const nextContent = content.trim() ? `${content.trimEnd()}\n\n${block}` : block;

    setContent(nextContent);
    setTranslatedResult(null);
    setConfirmReplaceOriginal(false);
    await onPatchNote(note.id, { content: nextContent }, true);
  };

  const normalizedColor = normalizeHexColor(note.color);
  const colorClasses = getNoteColorClasses(normalizedColor);

  const visualMedia: Array<{ field: 'imageUris' | 'drawingUris'; uri: string }> = [
    ...note.imageUris.map((uri) => ({ field: 'imageUris' as const, uri })),
    ...note.drawingUris.map((uri) => ({ field: 'drawingUris' as const, uri })),
  ];

  const uncheckedItems = checklist.filter((i) => !i.isChecked);
  const checkedItems = checklist.filter((i) => i.isChecked);

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center sm:p-4 bg-black/55 backdrop-blur-xs"
      onClick={handleRequestClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full h-[100dvh] sm:h-auto sm:max-h-[90vh] sm:max-w-2xl sm:rounded-3xl border flex flex-col overflow-hidden shadow-2xl transition-colors ${colorClasses}`}
      >
        {/* TOP TOOLBAR */}
        <div className="flex items-center justify-between px-2 sm:px-4 py-2.5 border-b border-black/5 dark:border-white/10 shrink-0">
          <div className="flex items-center gap-1 sm:gap-2 min-w-0">
            <button
              type="button"
              onClick={handleRequestClose}
              aria-label="Back to notes"
              className="w-10 h-10 sm:w-11 sm:h-11 flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>

            <span className="text-xs font-medium text-slate-600 dark:text-slate-300 truncate">
              {translating
                ? 'Translating...'
                : uploadStatusText
                  ? uploadStatusText
                  : uploading
                    ? 'Uploading image...'
                    : saveStatus === 'saving' || note.hasPendingWrites
                      ? 'Syncing...'
                      : saveStatus === 'offline'
                        ? 'Offline (cached)'
                        : saveStatus === 'error'
                          ? 'Save error'
                          : 'Synced'}
            </span>
          </div>

          <div className="flex items-center gap-0.5 sm:gap-1 relative shrink-0">
            <div ref={translateMenuRef} className="relative">
              <button
                type="button"
                disabled={translating}
                onClick={() => {
                  if (!translating) setTranslateOpen((v) => !v);
                }}
                title={translating ? 'Translating note...' : 'Translate note'}
                aria-label="Translate note"
                aria-expanded={translateOpen}
                className={`w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-60 ${
                  translatedResult || translateOpen ? 'text-purple-700 dark:text-purple-300 bg-black/5 dark:bg-white/10' : ''
                }`}
              >
                {translating ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Languages className="w-5 h-5" />
                )}
              </button>
              {translateOpen && (
                <div
                  role="menu"
                  aria-label="Select translation language"
                  className="absolute right-0 mt-2 w-56 max-w-[calc(100vw-24px)] rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-xl py-1.5 z-50 max-h-72 overflow-y-auto"
                >
                  <div className="px-3 py-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                    Translate note to
                  </div>
                  {LANGUAGES.map((lang) => {
                    const isActive = selectedLanguage === lang.name;
                    return (
                      <button
                        key={lang.name}
                        type="button"
                        role="menuitem"
                        disabled={translating}
                        onClick={() => handleTranslate(lang.name)}
                        className={`w-full px-3 py-2 text-left text-sm flex items-center justify-between gap-2 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 ${
                          isActive
                            ? 'bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 font-semibold'
                            : 'text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        <span className="truncate">{lang.name}</span>
                        {isActive && <Check className="w-4 h-4 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => onPatchNote(note.id, { isPinned: !note.isPinned }, true)}
              title={note.isPinned ? 'Unpin' : 'Pin'}
              className={`w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 ${
                note.isPinned ? 'text-orange-600 dark:text-orange-400' : ''
              }`}
            >
              <Pin className={`w-5 h-5 ${note.isPinned ? 'fill-current' : ''}`} />
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setReminderOpen((v) => !v)}
                title="Set reminder"
                className={`w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 ${
                  note.reminderTime ? 'text-purple-700 dark:text-purple-300' : ''
                }`}
              >
                <Bell className="w-5 h-5" />
              </button>
              {reminderOpen && (
                <div className="absolute right-0 mt-2 w-72 max-w-[calc(100vw-24px)] rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl p-4 z-50 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-display font-semibold text-sm">Set reminder</span>
                    {note.reminderTime && (
                      <button
                        type="button"
                        onClick={async () => {
                          await onPatchNote(note.id, { reminderTime: null }, true);
                          setReminderOpen(false);
                        }}
                        className="text-xs text-red-600 dark:text-red-400 hover:underline"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="date"
                      value={remDate}
                      onChange={(e) => setRemDate(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent text-xs"
                    />
                    <input
                      type="time"
                      value={remTime}
                      onChange={(e) => setRemTime(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent text-xs"
                    />
                  </div>
                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setReminderOpen(false)}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveReminder}
                      className="px-3.5 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold"
                    >
                      Save reminder
                    </button>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() =>
                onPatchNote(
                  note.id,
                  { isArchived: !note.isArchived, isPinned: false },
                  true
                )
              }
              title={note.isArchived ? 'Unarchive' : 'Archive'}
              className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10"
            >
              {note.isArchived ? (
                <ArchiveRestore className="w-5 h-5" />
              ) : (
                <Archive className="w-5 h-5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setShareOpen(true)}
              title="Share note"
              className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10"
            >
              <Share2 className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* SEARCH MATCH NAVIGATOR BAR */}
        {isSearchActive && noteOccurrences.length > 0 && (
          <div className="px-3 sm:px-5 py-2 bg-yellow-50/90 dark:bg-yellow-950/35 border-b border-yellow-200/80 dark:border-yellow-900/50 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <Search className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400 shrink-0" />
              <span className="font-medium text-slate-800 dark:text-slate-100 truncate">
                Match{' '}
                <span className="font-semibold tabular-nums">
                  {Math.min(activeOccurrenceIdx + 1, noteOccurrences.length)} of{' '}
                  {noteOccurrences.length}
                </span>{' '}
                for &ldquo;{trimmedQuery}&rdquo;
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => jumpToOccurrence(activeOccurrenceIdx - 1)}
                title="Previous match"
                aria-label="Previous match"
                className="p-1.5 rounded-lg hover:bg-yellow-200/70 dark:hover:bg-yellow-900/50 text-slate-700 dark:text-slate-200"
              >
                <ChevronUp className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => jumpToOccurrence(activeOccurrenceIdx + 1)}
                title="Next match"
                aria-label="Next match"
                className="p-1.5 rounded-lg hover:bg-yellow-200/70 dark:hover:bg-yellow-900/50 text-slate-700 dark:text-slate-200"
              >
                <ChevronDown className="w-4 h-4" />
              </button>
              {(() => {
                const currentOcc =
                  noteOccurrences[Math.min(activeOccurrenceIdx, noteOccurrences.length - 1)];
                if (!currentOcc) return null;
                return (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        handleEditorCopy(currentOcc.matchText, 'nav-match', 'Highlighted word')
                      }
                      title="Copy active matching word"
                      className="px-2 py-1 rounded-lg bg-white/80 dark:bg-slate-800/90 border border-yellow-300/70 dark:border-yellow-700/60 font-medium text-slate-800 dark:text-slate-100 flex items-center gap-1 hover:bg-white dark:hover:bg-slate-800 touch-manipulation"
                    >
                      {copiedEditorKey === 'nav-match' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span className="hidden sm:inline">Copy match</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleEditorCopy(
                          currentOcc.sectionText || currentOcc.matchText,
                          'nav-section',
                          'Paragraph / section'
                        )
                      }
                      title="Copy entire paragraph or section containing this match"
                      className="px-2 py-1 rounded-lg bg-white/80 dark:bg-slate-800/90 border border-yellow-300/70 dark:border-yellow-700/60 font-medium text-slate-800 dark:text-slate-100 flex items-center gap-1 hover:bg-white dark:hover:bg-slate-800 touch-manipulation"
                    >
                      {copiedEditorKey === 'nav-section' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <FileText className="w-3.5 h-3.5" />
                      )}
                      <span className="hidden sm:inline">Copy section</span>
                    </button>
                  </>
                );
              })()}
              {!isListMode && (
                <button
                  type="button"
                  onClick={() => {
                    if (isEditingBody) {
                      setIsEditingBody(false);
                      setIsEditingTitle(false);
                    } else {
                      setIsEditingBody(true);
                      requestAnimationFrame(() => contentRef.current?.focus());
                    }
                  }}
                  className="ml-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1"
                >
                  {isEditingBody ? (
                    <>
                      <Highlighter className="w-3.5 h-3.5 text-orange-500" />
                      Show highlights
                    </>
                  ) : (
                    <>
                      <Edit3 className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
                      Edit
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        )}

        {/* MAIN SCROLLABLE EDITOR BODY */}
        <div
          ref={scrollBodyRef}
          onCopy={() => {
            if (isSearchActive && hasActiveTextSelection()) {
              onNativeCopy?.();
            }
          }}
          className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-4"
        >
          {uploadError && (
            <div className="rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2">
              <span>{uploadError}</span>
              <button type="button" onClick={() => setUploadError(null)}>
                <X className="w-4 h-4 shrink-0" />
              </button>
            </div>
          )}

          {translating && (
            <div className="rounded-2xl border border-purple-200 dark:border-purple-800/70 bg-purple-50/70 dark:bg-purple-950/30 px-4 py-3 flex items-center gap-2.5 text-xs sm:text-sm text-purple-800 dark:text-purple-200">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>Translating note to {selectedLanguage || 'selected language'}...</span>
            </div>
          )}

          {translationError && (
            <div className="rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 px-3 py-2.5 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2">
              <span>{translationError}</span>
              <button
                type="button"
                onClick={() => setTranslationError(null)}
                aria-label="Dismiss translation error"
              >
                <X className="w-4 h-4 shrink-0" />
              </button>
            </div>
          )}

          {translatedResult && !translating && (
            <div className="rounded-2xl border border-purple-200 dark:border-purple-800/70 bg-white/95 dark:bg-[#181A22] shadow-sm p-3.5 sm:p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Languages className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0" />
                  <span className="font-display font-semibold text-xs sm:text-sm text-purple-800 dark:text-purple-200 truncate">
                    {translatedResult.targetLanguage} Translation
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setTranslatedResult(null);
                    setConfirmReplaceOriginal(false);
                  }}
                  title="Close translation preview"
                  aria-label="Close translation preview"
                  className="p-1 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div
                dir={translatedResult.rtl ? 'rtl' : 'auto'}
                className="space-y-2 text-slate-900 dark:text-slate-100 select-text"
              >
                {translatedResult.title.trim() && (
                  <h3 className="font-display font-bold text-base sm:text-lg break-words">
                    {translatedResult.title}
                  </h3>
                )}
                {translatedResult.content.trim() && (
                  <p className="text-xs sm:text-sm whitespace-pre-wrap break-words leading-relaxed">
                    {translatedResult.content}
                  </p>
                )}
                {translatedResult.checklistItems.length > 0 && (
                  <ul className="space-y-1 text-xs sm:text-sm">
                    {translatedResult.checklistItems.map((itemText, idx) => (
                      <li key={idx} className="flex items-start gap-2">
                        <span className="text-purple-600 dark:text-purple-400 font-semibold">
                          {checklist[idx]?.isChecked ? '☑' : '☐'}
                        </span>
                        <span className={checklist[idx]?.isChecked ? 'line-through opacity-70' : ''}>
                          {itemText}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {confirmReplaceOriginal ? (
                <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-amber-900 dark:text-amber-200">
                    Replace the original note with this {translatedResult.targetLanguage} version?
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmReplaceOriginal(false)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 font-medium hover:bg-white dark:hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirmReplaceWithTranslation}
                      className="px-3 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-600 text-white font-semibold"
                    >
                      Confirm replace
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      handleEditorCopy(
                        buildTranslatedCopyText(),
                        'translated-preview',
                        'Translated note'
                      )
                    }
                    className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    {copiedEditorKey === 'translated-preview' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy translated</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmReplaceOriginal(true)}
                    className="px-3 py-1.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Replace original</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleKeepBothVersions}
                    className="px-3 py-1.5 rounded-xl border border-purple-300 dark:border-purple-700 text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-950/40 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Keep both</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Quick Image Picker Prompt when opening via + Image and no image is attached yet */}
          {initialAction === 'image' &&
            visualMedia.length === 0 &&
            pendingUploads.filter((p) => p.kind !== 'audio').length === 0 && (
              <div className="rounded-2xl border border-dashed border-orange-300 dark:border-orange-700/70 bg-orange-50/60 dark:bg-orange-950/20 px-4 py-3 flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2 text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200">
                  <ImageIcon className="w-4 h-4 text-orange-500 shrink-0" />
                  <span>Select an image or take a photo to attach</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (!entitlement.hasPremiumAccess) onRequirePremium?.();
                      else fileInputRef.current?.click();
                    }}
                    className="px-3 py-1.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    Choose image
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!entitlement.hasPremiumAccess) onRequirePremium?.();
                      else cameraInputRef.current?.click();
                    }}
                    className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-600 hover:bg-black/5 dark:hover:bg-white/10 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    Camera
                  </button>
                </div>
              </div>
            )}

          {/* Attached Images & Drawings */}
          {(visualMedia.length > 0 || pendingUploads.filter((p) => p.kind !== 'audio').length > 0) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {visualMedia.map(({ field, uri }, idx) => {
                const isCloud = isCloudHttpUri(uri);
                const isDrawing = field === 'drawingUris';
                return (
                  <div
                    key={`${uri}-${idx}`}
                    className={`group relative rounded-xl overflow-hidden border border-black/10 dark:border-white/10 ${
                      isDrawing ? 'bg-white' : 'bg-black/5 dark:bg-white/5'
                    }`}
                  >
                    {isCloud ? (
                      <ResilientMediaImage
                        uri={uri}
                        fallbackUrl={resolvedFallbacks[uri]}
                        alt={isDrawing ? 'Drawing attachment' : 'Image attachment'}
                        onLoad={() => {
                          if (isSearchActive && noteOccurrences.length > 0) {
                            scrollToOccurrence(activeOccurrenceIdx);
                          }
                        }}
                        onClick={() => setLightboxUrl(uri)}
                        className={`w-full max-h-64 cursor-zoom-in ${
                          isDrawing ? 'object-contain bg-white' : 'object-cover'
                        }`}
                      />
                    ) : (
                      <div className="p-4 flex items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
                        <Smartphone className="w-5 h-5 text-purple-600 dark:text-purple-400 shrink-0" />
                        <div className="min-w-0">
                          <div className="font-semibold">
                            {isDrawing
                              ? 'Pending Android drawing sync'
                              : 'Pending Android image sync'}
                          </div>
                          <div className="text-[11px] opacity-80">
                            Sync pending from the Android device to cloud storage
                          </div>
                        </div>
                      </div>
                    )}
                    {isDrawing && (
                      <span className="absolute bottom-2 left-2 px-2 py-0.5 rounded-md bg-black/60 text-white text-[10px] font-semibold pointer-events-none">
                        Drawing
                      </span>
                    )}
                    <div className="absolute top-2 right-2 flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                      {isCloud && isDrawing && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingDrawingUri(uri);
                            setDrawingOpen(true);
                          }}
                          title="Edit drawing"
                          aria-label="Edit drawing"
                          className="p-1.5 rounded-full bg-black/65 text-white hover:bg-purple-600"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {isCloud && (
                        <a
                          href={resolveWebMediaUrl(resolvedFallbacks[uri] || uri)}
                          download
                          title="Download image"
                          className="p-1.5 rounded-full bg-black/65 text-white hover:bg-black/85"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemoveMediaUri(field, uri)}
                        title="Remove attachment"
                        className="p-1.5 rounded-full bg-black/65 text-white hover:bg-red-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}

              {pendingUploads
                .filter((p) => p.kind !== 'audio')
                .map((rec) => (
                  <div
                    key={rec.id}
                    className="group relative rounded-xl overflow-hidden bg-black/5 dark:bg-white/5 border border-amber-300 dark:border-amber-700/60"
                  >
                    <img
                      src={rec.base64Data}
                      alt={rec.filename}
                      className="w-full max-h-64 object-cover opacity-75"
                    />
                    <div className="absolute inset-x-0 bottom-0 bg-black/80 text-white px-3 py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0 flex-1">
                        {rec.status === 'uploading' && (
                          <span className="flex items-center gap-1.5 truncate">
                            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                            <span>
                              {rec.kind === 'drawing' ? 'Uploading drawing' : 'Uploading image'}
                              {typeof rec.progressPercent === 'number'
                                ? ` (${rec.progressPercent}%)`
                                : '...'}
                            </span>
                          </span>
                        )}
                        {rec.status === 'pending' && <span>Pending upload.</span>}
                        {rec.status === 'failed' && (
                          <div className="space-y-0.5">
                            <button
                              type="button"
                              onClick={() => handleRetryPendingUpload(rec)}
                              className="inline-flex items-center gap-1 text-amber-300 hover:text-amber-200 font-semibold underline"
                            >
                              <RotateCw className="w-3.5 h-3.5 shrink-0" />
                              Upload failed – Tap to retry.
                            </button>
                            {rec.error && (
                              <p className="text-[11px] text-red-200 truncate">{rec.error}</p>
                            )}
                          </div>
                        )}
                      </div>
                      {rec.status !== 'uploading' && (
                        <button
                          type="button"
                          onClick={() => handleDiscardPendingUpload(rec.id)}
                          title="Cancel queued upload"
                          className="p-1 rounded-full hover:bg-white/20 shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
            </div>
          )}

          {/* Audio Attachments */}
          {(note.audioUris.length > 0 || pendingUploads.some((p) => p.kind === 'audio')) && (
            <div className="space-y-2">
              {note.audioUris.map((uri, idx) => {
                const isCloud = isCloudHttpUri(uri);
                return (
                  <div
                    key={`${uri}-${idx}`}
                    className="rounded-xl bg-black/5 dark:bg-white/10 p-3 flex flex-col sm:flex-row sm:items-center gap-2.5"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Mic className="w-4 h-4 text-orange-500 shrink-0" />
                      <span className="text-xs font-medium truncate">
                        {isCloud ? `Audio note ${idx + 1}` : 'Pending Android recording sync'}
                      </span>
                    </div>
                    {isCloud ? (
                      <ResilientMediaAudio
                        uri={uri}
                        fallbackUrl={resolvedFallbacks[uri]}
                        className="flex-1 w-full sm:w-auto h-9 min-w-0"
                      />
                    ) : (
                      <span className="flex-1 text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                        <Smartphone className="w-3.5 h-3.5 shrink-0" />
                        Pending cloud upload from Android device
                      </span>
                    )}
                    <div className="flex items-center gap-1 shrink-0 self-end sm:self-auto">
                      {isCloud && (
                        <a
                          href={resolveWebMediaUrl(resolvedFallbacks[uri] || uri)}
                          download
                          title="Download audio"
                          className="p-2 rounded-full hover:bg-black/10 dark:hover:bg-white/10"
                        >
                          <Download className="w-4 h-4" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemoveMediaUri('audioUris', uri)}
                        title="Delete recording"
                        className="p-2 rounded-full hover:bg-red-100 dark:hover:bg-red-950/60 text-red-600 dark:text-red-400"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}

              {pendingUploads
                .filter((p) => p.kind === 'audio')
                .map((rec) => (
                  <div
                    key={rec.id}
                    className="rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-700/60 p-3 flex items-center justify-between gap-2.5 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="font-medium truncate flex items-center gap-1.5">
                        <Mic className="w-3.5 h-3.5 text-orange-500 shrink-0" />
                        <span className="truncate">{rec.filename}</span>
                      </div>
                      {rec.status === 'uploading' && (
                        <span className="text-slate-600 dark:text-slate-300 flex items-center gap-1">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          Uploading audio
                          {typeof rec.progressPercent === 'number'
                            ? ` (${rec.progressPercent}%)`
                            : '...'}
                        </span>
                      )}
                      {rec.status === 'pending' && (
                        <span className="text-slate-600 dark:text-slate-300">Pending upload.</span>
                      )}
                      {rec.status === 'failed' && (
                        <button
                          type="button"
                          onClick={() => handleRetryPendingUpload(rec)}
                          className="inline-flex items-center gap-1 text-orange-600 dark:text-orange-400 font-semibold underline"
                        >
                          <RotateCw className="w-3 h-3 shrink-0" />
                          Upload failed – Tap to retry.{rec.error ? ` (${rec.error})` : ''}
                        </button>
                      )}
                    </div>
                    {rec.status !== 'uploading' && (
                      <button
                        type="button"
                        onClick={() => handleDiscardPendingUpload(rec.id)}
                        title="Cancel queued upload"
                        className="p-1.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10 shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
            </div>
          )}

          {/* Title (highlighted in search mode; tap to edit) */}
          {isSearchActive && !isEditingTitle && title ? (
            <h2
              role="button"
              tabIndex={0}
              onClick={() => {
                if (hasActiveTextSelection()) return;
                setIsEditingTitle(true);
                requestAnimationFrame(() => titleInputRef.current?.focus());
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setIsEditingTitle(true);
                  requestAnimationFrame(() => titleInputRef.current?.focus());
                }
              }}
              title="Click highlighted word to copy, or click title to edit"
              className="w-full font-display text-xl sm:text-2xl font-bold text-slate-900 dark:text-white cursor-text break-words select-text"
            >
              <HighlightedText
                text={title}
                query={trimmedQuery}
                occurrenceOffset={occurrenceOffsets.title}
                activeOccurrenceIndex={activeOccurrenceIdx}
                onCopyMatch={(matched) => handleEditorCopy(matched, 'ed-title-mark', 'Highlighted word')}
              />
            </h2>
          ) : (
            <input
              ref={titleInputRef}
              type="text"
              value={title}
              onChange={(e) => handleTitleChange(e.target.value)}
              onBlur={() => {
                if (isSearchActive) setIsEditingTitle(false);
              }}
              placeholder="Title"
              className="w-full bg-transparent font-display text-xl sm:text-2xl font-bold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
            />
          )}

          {/* Complete Original Body (highlighted view during search navigation; tap to edit) OR Checklist */}
          {!isListMode ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 pb-1 border-b border-black/5 dark:border-white/10">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleInsertPrefix('• ')}
                    title="Insert bullet line"
                    className="px-2 py-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 text-xs font-medium flex items-center gap-1 text-slate-600 dark:text-slate-300"
                  >
                    <List className="w-3.5 h-3.5" />
                    Bullet
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleChecklistMode}
                    title="Convert to checklist"
                    className="px-2 py-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 text-xs font-medium flex items-center gap-1 text-slate-600 dark:text-slate-300"
                  >
                    <CheckSquare className="w-3.5 h-3.5" />
                    Checklist
                  </button>
                </div>

                {isSearchActive && !isEditingBody && content && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsEditingBody(true);
                      requestAnimationFrame(() => contentRef.current?.focus());
                    }}
                    className="px-2 py-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 text-xs font-medium text-purple-700 dark:text-purple-300 flex items-center gap-1"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    Tap text to edit
                  </button>
                )}
              </div>

              {isSearchActive && !isEditingBody && content ? (
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (hasActiveTextSelection()) return;
                    setIsEditingBody(true);
                    requestAnimationFrame(() => contentRef.current?.focus());
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      setIsEditingBody(true);
                      requestAnimationFrame(() => contentRef.current?.focus());
                    }
                  }}
                  className="min-h-[180px] text-sm sm:text-base text-slate-800 dark:text-slate-100 whitespace-pre-wrap break-words leading-relaxed cursor-text select-text"
                >
                  <HighlightedText
                    text={content}
                    query={trimmedQuery}
                    occurrenceOffset={occurrenceOffsets.content}
                    activeOccurrenceIndex={activeOccurrenceIdx}
                    onCopyMatch={(matched) => handleEditorCopy(matched, 'ed-body-mark', 'Highlighted word')}
                  />
                </div>
              ) : (
                <textarea
                  ref={contentRef}
                  value={content}
                  onChange={(e) => handleContentChange(e.target.value)}
                  placeholder="Note"
                  rows={8}
                  className="w-full min-h-[180px] bg-transparent text-sm sm:text-base text-slate-800 dark:text-slate-100 placeholder:text-slate-400 leading-relaxed focus:outline-none resize-y"
                />
              )}
            </div>
          ) : (
            <div ref={checklistContainerRef} className="space-y-2">
              {uncheckedItems.map((item) => {
                const idx = checklist.findIndex((c) => c.id === item.id);
                const isEditingItem = !isSearchActive || editingChecklistId === item.id;
                return (
                  <div key={item.id} className="flex items-center gap-2 group">
                    <button
                      type="button"
                      onClick={() => handleToggleItem(item.id)}
                      aria-label="Mark item completed"
                      className="p-1 text-slate-500 hover:text-purple-600"
                    >
                      <Square className="w-4 h-4" />
                    </button>
                    {isEditingItem ? (
                      <input
                        type="text"
                        data-checklist-id={item.id}
                        value={item.text}
                        placeholder="List item"
                        autoFocus={isSearchActive && editingChecklistId === item.id}
                        onBlur={() => {
                          if (isSearchActive) setEditingChecklistId(null);
                        }}
                        onChange={(e) => handleUpdateItemText(item.id, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            const newId = crypto.randomUUID();
                            const copy = [...checklist];
                            copy.splice(idx + 1, 0, { id: newId, text: '', isChecked: false });
                            commitChecklist(copy, true);
                            requestAnimationFrame(() => {
                              const nextInput = checklistContainerRef.current?.querySelector<HTMLInputElement>(
                                `input[data-checklist-id="${newId}"]`
                              );
                              nextInput?.focus();
                            });
                          } else if (e.key === 'Backspace' && item.text === '') {
                            e.preventDefault();
                            const prevUnchecked = uncheckedItems[uncheckedItems.findIndex((u) => u.id === item.id) - 1];
                            handleDeleteItem(item.id);
                            requestAnimationFrame(() => {
                              if (prevUnchecked) {
                                const prevInput = checklistContainerRef.current?.querySelector<HTMLInputElement>(
                                  `input[data-checklist-id="${prevUnchecked.id}"]`
                                );
                                prevInput?.focus();
                              } else {
                                newItemInputRef.current?.focus();
                              }
                            });
                          }
                        }}
                        className="flex-1 bg-transparent text-sm sm:text-base placeholder:text-slate-400 focus:outline-none"
                      />
                    ) : (
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          if (hasActiveTextSelection()) return;
                          setEditingChecklistId(item.id);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') setEditingChecklistId(item.id);
                        }}
                        className="flex-1 text-left text-sm sm:text-base break-words cursor-text select-text"
                      >
                        <HighlightedText
                          text={item.text || 'Empty item'}
                          query={trimmedQuery}
                          occurrenceOffset={occurrenceOffsets.checklist.get(item.id)}
                          activeOccurrenceIndex={activeOccurrenceIdx}
                          onCopyMatch={(matched) =>
                            handleEditorCopy(matched, `ed-cl-${item.id}`, 'Highlighted word')
                          }
                        />
                      </div>
                    )}
                    <div className="flex items-center gap-0.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                      <button
                        type="button"
                        onClick={() => handleMoveItem(idx, -1)}
                        disabled={idx === 0}
                        title="Move up"
                        className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-30"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleMoveItem(idx, 1)}
                        disabled={idx === checklist.length - 1}
                        title="Move down"
                        className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-30"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteItem(item.id)}
                        title="Remove item"
                        className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 text-slate-500 hover:text-red-500"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}

              {/* Add new checklist item */}
              <div className="flex items-center gap-2 pt-1">
                <Plus className="w-4 h-4 text-slate-400 ml-1 shrink-0" />
                <input
                  ref={newItemInputRef}
                  type="text"
                  value={newItemText}
                  onChange={(e) => setNewItemText(e.target.value)}
                  onBlur={() => {
                    if (newItemText.trim()) handleAddChecklistItem();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddChecklistItem();
                    }
                  }}
                  placeholder="List item"
                  className="flex-1 bg-transparent text-sm sm:text-base placeholder:text-slate-400 focus:outline-none min-w-0"
                />
                {newItemText.trim() && (
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleAddChecklistItem();
                    }}
                    className="px-2.5 py-1 rounded-lg bg-orange-500 text-white text-xs font-semibold shrink-0"
                  >
                    Add
                  </button>
                )}
              </div>

              {checkedItems.length > 0 && (
                <div className="pt-3 mt-3 border-t border-black/10 dark:border-white/10 space-y-2">
                  <div className="text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                    {checkedItems.length} completed {checkedItems.length === 1 ? 'item' : 'items'}
                  </div>
                  {checkedItems.map((item) => (
                    <div key={item.id} className="flex items-center gap-2 opacity-75 group">
                      <button
                        type="button"
                        onClick={() => handleToggleItem(item.id)}
                        aria-label="Uncheck item"
                        className="p-1 text-purple-600 dark:text-purple-400"
                      >
                        <CheckSquare className="w-4 h-4" />
                      </button>
                      <span className="flex-1 text-sm line-through break-words select-text">
                        <HighlightedText
                          text={item.text}
                          query={trimmedQuery}
                          occurrenceOffset={occurrenceOffsets.checklist.get(item.id)}
                          activeOccurrenceIndex={activeOccurrenceIdx}
                          onCopyMatch={(matched) =>
                            handleEditorCopy(matched, `ed-cl-done-${item.id}`, 'Highlighted word')
                          }
                        />
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDeleteItem(item.id)}
                        className="p-1 rounded opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Metadata & Word/Character Counts */}
          <div className="pt-3 border-t border-black/5 dark:border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <div className="flex flex-wrap items-center gap-2">
              {note.reminderTime && (
                <span className="inline-flex items-center gap-1 font-medium text-purple-700 dark:text-purple-300">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Reminder: {new Date(note.reminderTime).toLocaleString()}
                </span>
              )}
              {note.labels.length > 0 && (
                <span className="inline-flex flex-wrap items-center gap-1 select-text">
                  Labels:{' '}
                  {note.labels.map((lbl, idx) => (
                    <React.Fragment key={lbl}>
                      {idx > 0 && <span aria-hidden="true">·</span>}
                      <HighlightedText
                        text={lbl}
                        query={trimmedQuery}
                        occurrenceOffset={occurrenceOffsets.labels.get(lbl)}
                        activeOccurrenceIndex={activeOccurrenceIdx}
                        onCopyMatch={(matched) =>
                          handleEditorCopy(matched, `ed-lbl-${lbl}`, 'Highlighted label')
                        }
                      />
                    </React.Fragment>
                  ))}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 tabular-nums ml-auto">
              <span>{wordCount} words</span>
              <span aria-hidden="true">·</span>
              <span>{charCount} chars</span>
              <span aria-hidden="true">·</span>
              <span>
                Edited{' '}
                {new Date(note.updatedAt).toLocaleString([], {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            </div>
          </div>
        </div>

        {/* BOTTOM TOOLBAR */}
        <div className="px-2 sm:px-4 py-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] sm:pb-2 border-t border-black/5 dark:border-white/10 flex items-center justify-between shrink-0 relative">
          <div className="flex items-center gap-0.5 sm:gap-1">
            {/* Add Attachment */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setAttachOpen((v) => !v);
                  setColorOpen(false);
                  setLabelOpen(false);
                }}
                title="Add attachment"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10"
              >
                <Paperclip className="w-5 h-5" />
              </button>

              {attachOpen && (
                <div className="absolute left-0 bottom-full mb-2 w-60 max-w-[calc(100vw-24px)] rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl py-1.5 z-50">
                  <button
                    type="button"
                    onClick={() => {
                      setAttachOpen(false);
                      if (!entitlement.hasPremiumAccess) {
                        onRequirePremium?.();
                        return;
                      }
                      fileInputRef.current?.click();
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-sm flex items-center justify-between gap-2 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="flex items-center gap-2.5">
                      <ImageIcon className="w-4 h-4 text-orange-500 shrink-0" />
                      <span>Add image</span>
                    </span>
                    {!entitlement.hasPremiumAccess && (
                      <Crown className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAttachOpen(false);
                      if (!entitlement.hasPremiumAccess) {
                        onRequirePremium?.();
                        return;
                      }
                      cameraInputRef.current?.click();
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-sm flex items-center justify-between gap-2 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="flex items-center gap-2.5">
                      <Camera className="w-4 h-4 text-purple-600 shrink-0" />
                      <span>Take photo</span>
                    </span>
                    {!entitlement.hasPremiumAccess && (
                      <Crown className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAttachOpen(false);
                      setEditingDrawingUri(null);
                      setDrawingOpen(true);
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-sm flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <PenTool className="w-4 h-4 text-orange-500 shrink-0" />
                    <span>Drawing</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAttachOpen(false);
                      if (!entitlement.hasPremiumAccess) {
                        onRequirePremium?.();
                        return;
                      }
                      setAudioOpen(true);
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-sm flex items-center justify-between gap-2 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="flex items-center gap-2.5">
                      <Mic className="w-4 h-4 text-purple-600 shrink-0" />
                      <span>Record audio</span>
                    </span>
                    {!entitlement.hasPremiumAccess && (
                      <Crown className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAttachOpen(false);
                      if (!entitlement.hasPremiumAccess) {
                        onRequirePremium?.();
                        return;
                      }
                      audioFileInputRef.current?.click();
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-sm flex items-center justify-between gap-2 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="flex items-center gap-2.5">
                      <FileAudio className="w-4 h-4 text-orange-500 shrink-0" />
                      <span>Attach audio file</span>
                    </span>
                    {!entitlement.hasPremiumAccess && (
                      <Crown className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    )}
                  </button>
                </div>
              )}
            </div>

            {/* Toggle Checklist */}
            <button
              type="button"
              onClick={handleToggleChecklistMode}
              title={isListMode ? 'Convert to text note' : 'Add checkboxes'}
              className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 ${
                isListMode ? 'text-purple-700 dark:text-purple-300' : ''
              }`}
            >
              <CheckSquare className="w-5 h-5" />
            </button>

            {/* Add Label */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setLabelOpen((v) => !v);
                  setColorOpen(false);
                  setAttachOpen(false);
                }}
                title="Add label"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10"
              >
                <Tag className="w-5 h-5" />
              </button>
              {labelOpen && (
                <div className="absolute left-0 bottom-full mb-2 w-56 max-w-[calc(100vw-24px)] rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl p-2 z-50 max-h-60 overflow-y-auto">
                  <div className="px-2 py-1 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Label note
                  </div>
                  {allLabels.map((lbl) => {
                    const checked = note.labels.includes(lbl);
                    return (
                      <button
                        key={lbl}
                        type="button"
                        onClick={() => handleToggleLabel(lbl)}
                        className="w-full px-2.5 py-2 rounded-lg text-left text-sm flex items-center justify-between hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <span className="truncate">{lbl}</span>
                        {checked && <Check className="w-4 h-4 text-purple-600 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Background Colour */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setColorOpen((v) => !v);
                  setLabelOpen(false);
                  setAttachOpen(false);
                }}
                title="Background colour"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10"
              >
                <Palette className="w-5 h-5" />
              </button>
              {colorOpen && (
                <div className="absolute left-0 bottom-full mb-2 p-3 rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl grid grid-cols-6 gap-2 z-50 w-64 max-w-[calc(100vw-24px)]">
                  {KEEP_COLORS.map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      title={c.name}
                      onClick={() => {
                        onPatchNote(note.id, { color: c.hex }, true);
                        setColorOpen(false);
                      }}
                      className={`w-8 h-8 rounded-full border transition-transform hover:scale-110 ${
                        normalizedColor === c.hex
                          ? 'ring-2 ring-purple-600 border-purple-600'
                          : 'border-slate-300 dark:border-slate-600'
                      }`}
                      style={{ backgroundColor: c.swatch }}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1">
            {note.isInTrash ? (
              <>
                <button
                  type="button"
                  onClick={async () => {
                    await onPatchNote(note.id, { isInTrash: false }, true);
                    onClose();
                  }}
                  className="px-3 py-2 rounded-xl text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/10 flex items-center gap-1.5"
                >
                  <RotateCcw className="w-4 h-4" />
                  Restore
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDeleteForever(note);
                    onClose();
                  }}
                  className="px-3 py-2 rounded-xl text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center gap-1.5"
                >
                  <Trash2 className="w-4 h-4" />
                  Delete forever
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleRequestClose}
                  className="px-3 py-1.5 rounded-xl text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/10 text-slate-700 dark:text-slate-200"
                >
                  Done
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await onPatchNote(note.id, { isInTrash: true, isPinned: false }, true);
                    onClose();
                  }}
                  title="Delete note"
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-red-100 dark:hover:bg-red-950/50 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400"
                >
                  <Trash2 className="w-5 h-5" />
                </button>
              </>
            )}
          </div>
        </div>

        {/* Hidden file, camera, and audio inputs */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            handleImageFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            handleImageFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={audioFileInputRef}
          type="file"
          accept="audio/*"
          multiple
          className="hidden"
          onChange={(e) => {
            handleAudioFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      {/* Image Lightbox */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
          onClick={() => setLightboxUrl(null)}
        >
          <div className="absolute top-4 right-4 flex items-center gap-2">
            {note.drawingUris.includes(lightboxUrl) && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const targetUri = lightboxUrl;
                  setLightboxUrl(null);
                  setEditingDrawingUri(targetUri);
                  setDrawingOpen(true);
                }}
                className="px-3 py-2 rounded-full bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold flex items-center gap-1.5"
              >
                <Edit3 className="w-4 h-4" />
                Edit drawing
              </button>
            )}
            <button
              type="button"
              onClick={() => setLightboxUrl(null)}
              className="p-2 rounded-full bg-white/10 text-white hover:bg-white/20"
            >
              <X className="w-6 h-6" />
            </button>
          </div>
          <div onClick={(e) => e.stopPropagation()} className="max-w-full max-h-full flex items-center justify-center">
            <ResilientMediaImage
              uri={lightboxUrl}
              fallbackUrl={resolvedFallbacks[lightboxUrl]}
              alt="Full preview"
              className={`max-w-full max-h-[88dvh] rounded-xl object-contain ${
                note.drawingUris.includes(lightboxUrl) ? 'bg-white' : ''
              }`}
            />
          </div>
        </div>
      )}

      {/* Drawing Studio */}
      <DrawingCanvasModal
        isOpen={drawingOpen}
        onClose={() => {
          setDrawingOpen(false);
          setEditingDrawingUri(null);
        }}
        onSaveDrawing={handleSaveDrawing}
        initialImageUrl={editingDrawingUri}
        initialFallbackUrl={editingDrawingUri ? resolvedFallbacks[editingDrawingUri] : null}
        mode={editingDrawingUri ? 'edit' : 'create'}
      />

      {/* Audio Recorder */}
      <AudioRecorderModal
        isOpen={audioOpen}
        onClose={() => setAudioOpen(false)}
        onSaveAudio={handleSaveAudio}
      />

      {/* Share Modal */}
      <ShareNoteModal
        note={note}
        shareInfo={shareInfo}
        isOpen={shareOpen}
        onClose={() => setShareOpen(false)}
        onShareUpdated={onShareUpdated}
      />
    </div>
  );
};
