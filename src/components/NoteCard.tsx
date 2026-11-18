import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowUpRight,
  Bell,
  Check,
  CheckSquare,
  Copy,
  FileText,
  Image as ImageIcon,
  Mic,
  Palette,
  Pin,
  RotateCcw,
  Smartphone,
  Square,
  Trash2,
  Users,
} from 'lucide-react';
import { isCloudHttpUri, isLocalDeviceUri } from '../lib/api';
import { copyTextToClipboard, hasActiveTextSelection } from '../lib/clipboard';
import { getNoteColorClasses, KEEP_COLORS, normalizeHexColor } from '../lib/colors';
import {
  buildFullNoteCopyText,
  findNoteOccurrences,
  type SearchNavTarget,
} from '../lib/searchMatch';
import type { Note, ShareInfo } from '../types';
import { HighlightedText } from './HighlightedText';
import { ResilientMediaAudio, ResilientMediaImage } from './MediaElements';

interface NoteCardProps {
  note: Note;
  shareInfo?: ShareInfo | null;
  attachmentFallbacks?: Record<string, string>;
  searchQuery?: string;
  isSelected: boolean;
  selectionActive: boolean;
  onToggleSelect: (id: string) => void;
  onOpen: (note: Note) => void;
  onOpenSearchMatch?: (note: Note, target: SearchNavTarget) => void;
  onTogglePin: (note: Note) => void;
  onChangeColor: (note: Note, hexColor: string) => void;
  onToggleArchive: (note: Note) => void;
  onMoveToTrash: (note: Note) => void;
  onRestoreFromTrash: (note: Note) => void;
  onDeleteForever: (note: Note) => void;
  onToggleChecklistItem: (note: Note, itemId: string) => void;
  onCopyText?: (text: string, label?: string) => Promise<void> | void;
  onNativeCopy?: () => void;
}

export const NoteCard: React.FC<NoteCardProps> = ({
  note,
  shareInfo,
  attachmentFallbacks = {},
  searchQuery = '',
  isSelected,
  selectionActive,
  onToggleSelect,
  onOpen,
  onOpenSearchMatch,
  onTogglePin,
  onChangeColor,
  onToggleArchive,
  onMoveToTrash,
  onRestoreFromTrash,
  onDeleteForever,
  onToggleChecklistItem,
  onCopyText,
  onNativeCopy,
}) => {
  const [colorMenuOpen, setColorMenuOpen] = useState(false);
  const [showAllMatches, setShowAllMatches] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const triggerCopy = async (text: string, key: string, label?: string) => {
    if (onCopyText) {
      await onCopyText(text, label);
    } else {
      await copyTextToClipboard(text);
    }
    setCopiedKey(key);
    if (copiedTimerRef.current) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      setCopiedKey((curr) => (curr === key ? null : curr));
    }, 1800);
  };

  const trimmedQuery = searchQuery.trim();
  const isSearching = trimmedQuery.length > 0;

  const occurrences = useMemo(
    () => (isSearching ? findNoteOccurrences(note, trimmedQuery) : []),
    [note, isSearching, trimmedQuery]
  );

  const contentOccurrences = useMemo(
    () => occurrences.filter((o) => o.field === 'content'),
    [occurrences]
  );

  const visualUris = [...note.imageUris, ...note.drawingUris];
  const cloudVisualUris = visualUris.filter(isCloudHttpUri);
  const localVisualCount = visualUris.filter(isLocalDeviceUri).length;

  const cloudAudioUris = note.audioUris.filter(isCloudHttpUri);
  const localAudioCount = note.audioUris.filter(isLocalDeviceUri).length;

  const uncheckedItems = note.checklist.filter((i) => !i.isChecked);
  const checkedItems = note.checklist.filter((i) => i.isChecked);
  const visibleChecklist = useMemo(() => {
    if (!isSearching) return uncheckedItems.slice(0, 6);
    const needle = trimmedQuery.toLowerCase();
    const matching = note.checklist.filter((i) => i.text.toLowerCase().includes(needle));
    if (matching.length > 0) return matching.slice(0, 6);
    return uncheckedItems.slice(0, 6);
  }, [isSearching, trimmedQuery, note.checklist, uncheckedItems]);

  const normalizedColor = normalizeHexColor(note.color);
  const colorClasses = getNoteColorClasses(normalizedColor);

  const formatDate = (ts: number) => {
    const d = new Date(ts);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) {
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  };

  const handlePrimaryOpen = () => {
    if (hasActiveTextSelection()) {
      return;
    }
    if (selectionActive) {
      onToggleSelect(note.id);
      return;
    }
    if (isSearching && onOpenSearchMatch && occurrences.length > 0) {
      onOpenSearchMatch(note, occurrences[0]);
      return;
    }
    onOpen(note);
  };

  const visibleOccurrences = showAllMatches ? occurrences : occurrences.slice(0, 4);
  const titleHasMatch = occurrences.some((o) => o.field === 'title');

  return (
    <article
      onCopy={() => {
        if (isSearching && hasActiveTextSelection()) {
          onNativeCopy?.();
        }
      }}
      className={`group relative rounded-2xl border transition-all duration-150 ${colorClasses} ${
        isSelected
          ? 'ring-2 ring-purple-600 dark:ring-purple-400 border-purple-500 shadow-md'
          : 'hover:shadow-md'
      }`}
    >
      {/* Multi-select checkbox */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleSelect(note.id);
        }}
        aria-label={isSelected ? 'Deselect note' : 'Select note'}
        className={`absolute -top-2 -left-2 z-10 w-7 h-7 rounded-full border shadow-sm flex items-center justify-center transition-opacity ${
          isSelected
            ? 'opacity-100 bg-purple-600 border-purple-600 text-white'
            : selectionActive
              ? 'opacity-100 bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-600 text-transparent'
              : 'opacity-0 group-hover:opacity-100 focus:opacity-100 bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-600 text-transparent hover:border-purple-500'
        }`}
      >
        <Check className="w-3.5 h-3.5" />
      </button>

      {/* Main clickable body */}
      <div
        role="button"
        tabIndex={0}
        onClick={handlePrimaryOpen}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handlePrimaryOpen();
          }
        }}
        className="cursor-pointer focus:outline-none rounded-2xl"
      >
        {/* Cloud Image / Drawing thumbnails */}
        {cloudVisualUris.length > 0 && (
          <div
            className={`grid gap-0.5 rounded-t-2xl overflow-hidden ${
              cloudVisualUris.length === 1 ? 'grid-cols-1' : 'grid-cols-2'
            }`}
          >
            {cloudVisualUris.slice(0, 4).map((uri, idx) => (
              <div
                key={`${uri}-${idx}`}
                className="relative bg-slate-100 dark:bg-slate-800/60 overflow-hidden aspect-[4/3]"
              >
                <ResilientMediaImage
                  uri={uri}
                  fallbackUrl={attachmentFallbacks[uri]}
                  thumb
                  alt={note.title || 'Note attachment'}
                  loading="lazy"
                  className="w-full h-full object-cover"
                />
                {idx === 3 && cloudVisualUris.length > 4 && (
                  <div className="absolute inset-0 bg-black/55 text-white font-display font-bold text-sm flex items-center justify-center">
                    +{cloudVisualUris.length - 4}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="p-3 sm:p-4 space-y-2.5 min-w-0">
          {/* Header row: Title + Copy Title + Pin button */}
          <div className="flex items-start justify-between gap-2 min-w-0">
            {note.title ? (
              <h3 className="font-display font-semibold text-sm sm:text-base text-slate-900 dark:text-slate-100 leading-snug line-clamp-2 break-words min-w-0 select-text cursor-text">
                <HighlightedText
                  text={note.title}
                  query={trimmedQuery}
                  onCopyMatch={
                    isSearching
                      ? (matched) => triggerCopy(matched, 'title-mark', 'Highlighted word')
                      : undefined
                  }
                />
              </h3>
            ) : (
              <span className="sr-only">Untitled note</span>
            )}
            <div className="flex items-center gap-0.5 shrink-0">
              {isSearching && titleHasMatch && note.title && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    triggerCopy(note.title, 'title-full', 'Title');
                  }}
                  title="Copy matching title"
                  aria-label="Copy matching title"
                  className="w-8 h-8 flex items-center justify-center rounded-full text-slate-600 dark:text-slate-300 hover:bg-black/10 dark:hover:bg-white/10 touch-manipulation"
                >
                  {copiedKey === 'title-full' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              )}
              {!note.isInTrash && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onTogglePin(note);
                  }}
                  aria-label={note.isPinned ? 'Unpin note' : 'Pin note'}
                  className={`p-1.5 rounded-full shrink-0 transition-opacity ${
                    note.isPinned
                      ? 'opacity-100 text-orange-600 dark:text-orange-400 bg-black/5 dark:bg-white/10'
                      : 'opacity-0 group-hover:opacity-100 focus:opacity-100 text-slate-500 hover:bg-black/5 dark:hover:bg-white/10'
                  }`}
                >
                  <Pin className={`w-4 h-4 ${note.isPinned ? 'fill-current' : ''}`} />
                </button>
              )}
            </div>
          </div>

          {/* Search-aware copyable preview OR standard note text preview */}
          {isSearching && occurrences.length > 1 && onOpenSearchMatch ? (
            <div className="space-y-1.5" onClick={(e) => e.stopPropagation()}>
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold text-orange-600 dark:text-orange-400 tabular-nums">
                  {occurrences.length} matches · Tap highlight or copy icons
                </span>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => triggerCopy(buildFullNoteCopyText(note), 'copy-note-all', 'Full note')}
                  title="Copy entire note with line breaks"
                  aria-label="Copy entire note"
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold bg-black/5 dark:bg-white/10 hover:bg-purple-100 dark:hover:bg-purple-900/40 text-slate-700 dark:text-slate-200 transition-colors touch-manipulation"
                >
                  {copiedKey === 'copy-note-all' ? (
                    <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>Copy note</span>
                </button>
              </div>
              <div className="space-y-1.5">
                {visibleOccurrences.map((occ, idx) => {
                  const snippetCopyText = `${occ.snippetPrefix}${occ.snippetMatch}${occ.snippetSuffix}`;
                  const matchRowKey = `occ-match-${occ.occurrenceIndex}`;
                  const sectionRowKey = `occ-sec-${occ.occurrenceIndex}`;
                  const markRowKey = `occ-mark-${occ.occurrenceIndex}`;

                  return (
                    <div
                      key={`${occ.field}-${occ.charStart}-${idx}`}
                      className="w-full rounded-lg px-2 py-1.5 bg-black/5 dark:bg-white/10 hover:bg-purple-100/60 dark:hover:bg-purple-900/30 transition-colors text-xs text-slate-800 dark:text-slate-200 leading-snug flex items-start justify-between gap-1.5"
                    >
                      <div className="min-w-0 flex-1 whitespace-pre-wrap break-words select-text cursor-text">
                        <span className="inline-block font-semibold text-[10px] text-slate-500 dark:text-slate-400 mr-1.5 tabular-nums select-none">
                          #{occ.occurrenceIndex + 1}
                          {occ.contextLabel ? ` (${occ.contextLabel})` : ''}
                        </span>
                        {occ.hasMoreBefore && <span className="text-slate-400">…</span>}
                        <span>{occ.snippetPrefix}</span>
                        <mark
                          title="Click or tap to copy highlighted word"
                          onClick={(e) => {
                            if (hasActiveTextSelection()) return;
                            e.stopPropagation();
                            triggerCopy(occ.snippetMatch, markRowKey, 'Highlighted word');
                          }}
                          className="select-text cursor-pointer bg-yellow-300 dark:bg-yellow-400 text-slate-950 font-semibold rounded-xs px-0.5 hover:ring-2 hover:ring-amber-500/80"
                        >
                          {occ.snippetMatch}
                        </mark>
                        <span>{occ.snippetSuffix}</span>
                        {occ.hasMoreAfter && <span className="text-slate-400">…</span>}
                      </div>

                      <div className="flex items-center gap-0.5 shrink-0 pt-0.5">
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => triggerCopy(snippetCopyText, matchRowKey, 'Matching result')}
                          title="Copy matching result"
                          aria-label={`Copy matching result #${occ.occurrenceIndex + 1}`}
                          className="w-8 h-8 sm:w-7 sm:h-7 flex items-center justify-center rounded-md hover:bg-black/10 dark:hover:bg-white/15 text-slate-600 dark:text-slate-300 touch-manipulation"
                        >
                          {copiedKey === matchRowKey ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() =>
                            triggerCopy(occ.sectionText || snippetCopyText, sectionRowKey, 'Paragraph / section')
                          }
                          title="Copy entire paragraph or section"
                          aria-label={`Copy entire paragraph or section for match #${occ.occurrenceIndex + 1}`}
                          className="w-8 h-8 sm:w-7 sm:h-7 flex items-center justify-center rounded-md hover:bg-black/10 dark:hover:bg-white/15 text-slate-600 dark:text-slate-300 touch-manipulation"
                        >
                          {copiedKey === sectionRowKey ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <FileText className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            if (selectionActive) onToggleSelect(note.id);
                            else onOpenSearchMatch(note, occ);
                          }}
                          title="Jump to match in note"
                          aria-label={`Open note at match #${occ.occurrenceIndex + 1}`}
                          className="w-8 h-8 sm:w-7 sm:h-7 flex items-center justify-center rounded-md hover:bg-black/10 dark:hover:bg-white/15 text-purple-700 dark:text-purple-300 touch-manipulation"
                        >
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
              {occurrences.length > 4 && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setShowAllMatches((v) => !v)}
                  className="text-[11px] font-semibold text-purple-700 dark:text-purple-300 hover:underline px-1"
                >
                  {showAllMatches
                    ? 'Show fewer matches'
                    : `Show all ${occurrences.length} matches`}
                </button>
              )}
            </div>
          ) : isSearching && contentOccurrences.length === 1 ? (
            <div className="space-y-1.5" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-start justify-between gap-1.5">
                <p className="flex-1 min-w-0 text-xs sm:text-sm text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words leading-relaxed select-text cursor-text">
                  {contentOccurrences[0].hasMoreBefore && (
                    <span className="text-slate-400">…</span>
                  )}
                  <span>{contentOccurrences[0].snippetPrefix}</span>
                  <mark
                    title="Click or tap to copy highlighted word"
                    onClick={(e) => {
                      if (hasActiveTextSelection()) return;
                      e.stopPropagation();
                      triggerCopy(
                        contentOccurrences[0].snippetMatch,
                        'single-mark',
                        'Highlighted word'
                      );
                    }}
                    className="select-text cursor-pointer bg-yellow-300 dark:bg-yellow-400 text-slate-950 font-semibold rounded-xs px-0.5 hover:ring-2 hover:ring-amber-500/80"
                  >
                    {contentOccurrences[0].snippetMatch}
                  </mark>
                  <span>{contentOccurrences[0].snippetSuffix}</span>
                  {contentOccurrences[0].hasMoreAfter && (
                    <span className="text-slate-400">…</span>
                  )}
                </p>

                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    triggerCopy(
                      `${contentOccurrences[0].snippetPrefix}${contentOccurrences[0].snippetMatch}${contentOccurrences[0].snippetSuffix}`,
                      'single-match',
                      'Matching result'
                    )
                  }
                  title="Copy matching result"
                  aria-label="Copy matching result"
                  className="w-8 h-8 sm:w-7 sm:h-7 flex items-center justify-center rounded-md bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-slate-600 dark:text-slate-300 shrink-0 touch-manipulation"
                >
                  {copiedKey === 'single-match' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    triggerCopy(
                      contentOccurrences[0].sectionText || note.content,
                      'single-section',
                      'Paragraph / section'
                    )
                  }
                  title="Copy entire paragraph or section with line breaks"
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium bg-black/5 dark:bg-white/10 hover:bg-purple-100 dark:hover:bg-purple-900/40 text-slate-700 dark:text-slate-200 transition-colors touch-manipulation"
                >
                  {copiedKey === 'single-section' ? (
                    <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <FileText className="w-3 h-3" />
                  )}
                  <span>Copy paragraph</span>
                </button>

                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => triggerCopy(buildFullNoteCopyText(note), 'single-note', 'Full note')}
                  title="Copy entire note"
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium bg-black/5 dark:bg-white/10 hover:bg-purple-100 dark:hover:bg-purple-900/40 text-slate-700 dark:text-slate-200 transition-colors touch-manipulation"
                >
                  {copiedKey === 'single-note' ? (
                    <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>Copy note</span>
                </button>
              </div>
            </div>
          ) : (
            note.content && (
              <p
                className={`text-xs sm:text-sm text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words line-clamp-6 leading-relaxed ${
                  isSearching ? 'select-text cursor-text' : ''
                }`}
              >
                <HighlightedText
                  text={note.content}
                  query={trimmedQuery}
                  onCopyMatch={
                    isSearching
                      ? (matched) => triggerCopy(matched, 'content-mark', 'Highlighted word')
                      : undefined
                  }
                />
              </p>
            )
          )}

          {/* Checklist preview */}
          {note.checklist.length > 0 && (!isSearching || occurrences.length <= 1) && (
            <div className="space-y-1.5 pt-0.5">
              {visibleChecklist.map((item) => {
                const itemMatches =
                  isSearching && item.text.toLowerCase().includes(trimmedQuery.toLowerCase());
                const clKey = `cl-${item.id}`;
                return (
                  <div
                    key={item.id}
                    onClick={(e) => {
                      if (hasActiveTextSelection()) {
                        e.stopPropagation();
                        return;
                      }
                      if (isSearching && onOpenSearchMatch) {
                        const match = occurrences.find((o) => o.checklistItemId === item.id);
                        if (match) {
                          e.stopPropagation();
                          onOpenSearchMatch(note, match);
                          return;
                        }
                      }
                      e.stopPropagation();
                      onToggleChecklistItem(note, item.id);
                    }}
                    className="flex items-start gap-2 text-xs sm:text-sm text-slate-800 dark:text-slate-200 hover:opacity-90"
                  >
                    {item.isChecked ? (
                      <CheckSquare className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0 mt-0.5" />
                    ) : (
                      <Square className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0 mt-0.5" />
                    )}
                    <span
                      className={`flex-1 min-w-0 break-words ${
                        isSearching ? 'select-text cursor-text whitespace-pre-wrap' : 'line-clamp-1'
                      } ${item.isChecked ? 'line-through opacity-70' : ''}`}
                    >
                      <HighlightedText
                        text={item.text || 'Empty item'}
                        query={trimmedQuery}
                        onCopyMatch={
                          isSearching
                            ? (matched) => triggerCopy(matched, `${clKey}-mark`, 'Highlighted word')
                            : undefined
                        }
                      />
                    </span>
                    {itemMatches && (
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerCopy(item.text, clKey, 'Checklist item');
                        }}
                        title="Copy matching checklist item"
                        aria-label="Copy matching checklist item"
                        className="w-7 h-7 flex items-center justify-center rounded-md bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-slate-600 dark:text-slate-300 shrink-0 touch-manipulation"
                      >
                        {copiedKey === clKey ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                  </div>
                );
              })}
              {!isSearching && uncheckedItems.length > 6 && (
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  +{uncheckedItems.length - 6} more items
                </p>
              )}
              {checkedItems.length > 0 && (
                <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 pt-1 border-t border-black/5 dark:border-white/10 tabular-nums">
                  <CheckSquare className="w-3.5 h-3.5" />
                  <span>
                    {checkedItems.length} checked{' '}
                    {checkedItems.length === 1 ? 'item' : 'items'}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Pending unmigrated Android visual media indicator */}
          {localVisualCount > 0 && (
            <div className="rounded-xl bg-black/5 dark:bg-white/10 px-2.5 py-2 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <ImageIcon className="w-3.5 h-3.5 text-purple-600 dark:text-purple-300 shrink-0" />
              <Smartphone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span className="truncate">
                {localVisualCount} {localVisualCount === 1 ? 'image' : 'images'} pending cloud upload from Android
              </span>
            </div>
          )}

          {/* Audio attachments */}
          {cloudAudioUris.length > 0 && (
            <div onClick={(e) => e.stopPropagation()} className="pt-1 space-y-1.5">
              {cloudAudioUris.slice(0, 1).map((uri, idx) => (
                <div
                  key={`${uri}-${idx}`}
                  className="rounded-xl bg-black/5 dark:bg-white/10 p-2 space-y-1"
                >
                  <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-200">
                    <Mic className="w-3.5 h-3.5 text-orange-500 shrink-0" />
                    <span className="truncate">Voice recording</span>
                  </div>
                  <ResilientMediaAudio
                    uri={uri}
                    fallbackUrl={attachmentFallbacks[uri]}
                    className="w-full h-8"
                  />
                </div>
              ))}
              {cloudAudioUris.length > 1 && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  +{cloudAudioUris.length - 1} more audio recordings
                </p>
              )}
            </div>
          )}

          {localAudioCount > 0 && (
            <div className="rounded-xl bg-black/5 dark:bg-white/10 px-2.5 py-2 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <Mic className="w-3.5 h-3.5 text-orange-500 shrink-0" />
              <Smartphone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span className="truncate">
                {localAudioCount} {localAudioCount === 1 ? 'recording' : 'recordings'} pending cloud upload from Android
              </span>
            </div>
          )}

          {/* Clean unboxed metadata row */}
          {(note.labels.length > 0 || note.reminderTime || note.isArchived || (shareInfo && !shareInfo.isRevoked) || note.updatedAt) && (
            <div className="pt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
              {note.reminderTime && (
                <span
                  className={`inline-flex items-center gap-1 font-medium tabular-nums ${
                    note.reminderTime < Date.now()
                      ? 'text-orange-600 dark:text-orange-400'
                      : 'text-purple-700 dark:text-purple-300'
                  }`}
                >
                  <Bell className="w-3 h-3" />
                  {new Date(note.reminderTime).toLocaleString([], {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              )}

              {note.labels.length > 0 && (
                <>
                  {note.reminderTime && <span aria-hidden="true">·</span>}
                  <span
                    className={`font-medium text-slate-600 dark:text-slate-300 truncate max-w-[160px] ${
                      isSearching ? 'select-text cursor-text' : ''
                    }`}
                  >
                    <HighlightedText
                      text={note.labels.join(' · ')}
                      query={trimmedQuery}
                      onCopyMatch={
                        isSearching
                          ? (matched) => triggerCopy(matched, 'label-mark', 'Label')
                          : undefined
                      }
                    />
                  </span>
                </>
              )}

              {isSearching && note.isArchived && (
                <>
                  {(note.reminderTime || note.labels.length > 0) && <span aria-hidden="true">·</span>}
                  <span className="font-medium text-slate-500 dark:text-slate-400">
                    Archived
                  </span>
                </>
              )}

              {shareInfo && !shareInfo.isRevoked && (
                <>
                  {(note.reminderTime || note.labels.length > 0 || (isSearching && note.isArchived)) && <span aria-hidden="true">·</span>}
                  <span className="inline-flex items-center gap-1 text-purple-700 dark:text-purple-300">
                    <Users className="w-3 h-3" />
                    Shared
                  </span>
                </>
              )}

              <span className="ml-auto tabular-nums">{formatDate(note.updatedAt)}</span>
            </div>
          )}
        </div>
      </div>

      {/* Hover / touch quick action toolbar */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="px-2 pb-1.5 pt-0.5 flex items-center justify-between opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100 transition-opacity relative"
      >
        {note.isInTrash ? (
          <div className="flex items-center gap-1 w-full justify-end">
            <button
              type="button"
              onClick={() => onRestoreFromTrash(note)}
              title="Restore note"
              className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-slate-600 dark:text-slate-300"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onDeleteForever(note)}
              title="Delete forever"
              className="p-2 rounded-full hover:bg-red-100 dark:hover:bg-red-950/60 text-red-600 dark:text-red-400"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-0.5">
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setColorMenuOpen((v) => !v)}
                  title="Background colour"
                  className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-slate-600 dark:text-slate-300"
                >
                  <Palette className="w-4 h-4" />
                </button>
                {colorMenuOpen && (
                  <div className="absolute left-0 bottom-full mb-1 p-2.5 rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-xl grid grid-cols-4 gap-1.5 z-40 w-40 max-w-[calc(100vw-32px)]">
                    {KEEP_COLORS.map((c) => (
                      <button
                        key={c.hex}
                        type="button"
                        title={c.name}
                        onClick={() => {
                          onChangeColor(note, c.hex);
                          setColorMenuOpen(false);
                        }}
                        className={`w-7 h-7 rounded-full border transition-transform hover:scale-110 ${
                          normalizedColor === c.hex
                            ? 'border-purple-600 ring-2 ring-purple-400'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                        style={{ backgroundColor: c.swatch }}
                      />
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => onToggleArchive(note)}
                title={note.isArchived ? 'Unarchive' : 'Archive'}
                className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-slate-600 dark:text-slate-300"
              >
                {note.isArchived ? (
                  <ArchiveRestore className="w-4 h-4" />
                ) : (
                  <Archive className="w-4 h-4" />
                )}
              </button>

              {isSearching && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    triggerCopy(buildFullNoteCopyText(note), 'toolbar-copy-note', 'Full note')
                  }
                  title="Copy matching note"
                  aria-label="Copy matching note"
                  className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-slate-600 dark:text-slate-300 touch-manipulation"
                >
                  {copiedKey === 'toolbar-copy-note' ? (
                    <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => onMoveToTrash(note)}
              title="Delete note"
              className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </>
        )}
      </div>
    </article>
  );
};
