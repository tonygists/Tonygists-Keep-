import React, { useMemo, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowUpRight,
  Bell,
  Check,
  CheckSquare,
  Copy,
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
import { copyTextToClipboard, type CopyResult } from '../lib/clipboard';
import { getNoteColorClasses, KEEP_COLORS, normalizeHexColor } from '../lib/colors';
import {
  buildNoteSectionCopyText,
  findNoteOccurrences,
  type SearchNavTarget,
} from '../lib/searchMatch';
import type { Note, ShareInfo } from '../types';
import { HighlightedText } from './HighlightedText';
import { ResilientMediaAudio, ResilientMediaImage } from './MediaElements';

const SELECTABLE_TEXT_STYLE: React.CSSProperties = {
  WebkitUserSelect: 'text',
  userSelect: 'text',
  WebkitTouchCallout: 'default',
};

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
  onCopyText?: (text: string) => Promise<CopyResult | boolean | void> | void;
  onTogglePin: (note: Note) => void;
  onChangeColor: (note: Note, hexColor: string) => void;
  onToggleArchive: (note: Note) => void;
  onMoveToTrash: (note: Note) => void;
  onRestoreFromTrash: (note: Note) => void;
  onDeleteForever: (note: Note) => void;
  onToggleChecklistItem: (note: Note, itemId: string) => void;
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
  onCopyText,
  onTogglePin,
  onChangeColor,
  onToggleArchive,
  onMoveToTrash,
  onRestoreFromTrash,
  onDeleteForever,
  onToggleChecklistItem,
}) => {
  const [colorMenuOpen, setColorMenuOpen] = useState(false);
  const [showAllMatches, setShowAllMatches] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyFeedbackMsg, setCopyFeedbackMsg] = useState<string | null>(null);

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

  const handleCopy = async (text: string, key: string) => {
    if (!text) return;
    let res: CopyResult;
    if (onCopyText) {
      const externalRes = await onCopyText(text);
      if (externalRes && typeof externalRes === 'object' && 'ok' in externalRes) {
        res = externalRes;
      } else if (externalRes === false) {
        res = { ok: false, error: 'Unable to copy.' };
      } else {
        res = { ok: true };
      }
    } else {
      res = await copyTextToClipboard(text);
    }

    if (res.ok) {
      setCopiedKey(key);
      setCopyFeedbackMsg('Copied successfully!');
      setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
        setCopyFeedbackMsg((cur) => (cur === 'Copied successfully!' ? null : cur));
      }, 2000);
    } else {
      setCopyFeedbackMsg(res.error || 'Unable to copy.');
      setTimeout(() => setCopyFeedbackMsg(null), 3000);
    }
  };

  const handlePrimaryOpen = () => {
    const selectedText = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
    if (selectedText && selectedText.length > 0) {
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

  return (
    <article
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
        className="cursor-pointer focus:outline-none rounded-2xl overflow-hidden"
      >
        {/* Cloud Image / Drawing thumbnails */}
        {cloudVisualUris.length > 0 && (
          <div
            className={`grid gap-0.5 ${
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
          {/* Header row: Title + Pin button */}
          <div className="flex items-start justify-between gap-2 min-w-0">
            {note.title ? (
              <div className="flex items-start gap-1.5 min-w-0 flex-1">
                <h3
                  style={SELECTABLE_TEXT_STYLE}
                  onClick={isSearching ? (e) => e.stopPropagation() : undefined}
                  className="font-display font-semibold text-sm sm:text-base text-slate-900 dark:text-slate-100 leading-snug line-clamp-2 break-words min-w-0 select-text"
                >
                  <HighlightedText
                    text={note.title}
                    query={trimmedQuery}
                    onCopyMatchText={
                      isSearching ? (matched) => handleCopy(matched, `title-match-${note.id}`) : undefined
                    }
                  />
                </h3>
                {isSearching && note.title.toLowerCase().includes(trimmedQuery.toLowerCase()) && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleCopy(note.title, `title-full-${note.id}`);
                    }}
                    aria-label="Copy matching title"
                    title="Copy matching title"
                    className="min-w-[34px] min-h-[34px] shrink-0 flex items-center justify-center rounded-lg hover:bg-black/10 dark:hover:bg-white/15 text-slate-600 dark:text-slate-300 transition-colors touch-manipulation"
                  >
                    {copiedKey === `title-full-${note.id}` ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}
              </div>
            ) : (
              <span className="sr-only">Untitled note</span>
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

          {/* Search-aware preview OR standard note text preview */}
          {isSearching && occurrences.length > 1 ? (
            <div
              style={SELECTABLE_TEXT_STYLE}
              className="space-y-1.5 select-text"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold text-orange-600 dark:text-orange-400 tabular-nums">
                  {occurrences.length} matches in note
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy(buildNoteSectionCopyText(note), `section-${note.id}`)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 min-h-[34px] rounded-lg bg-black/5 dark:bg-white/10 hover:bg-purple-100 dark:hover:bg-purple-900/40 text-[11px] font-semibold text-slate-700 dark:text-slate-200 transition-colors touch-manipulation"
                  title="Copy entire note section"
                >
                  {copiedKey === `section-${note.id}` ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span className="text-emerald-700 dark:text-emerald-300">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy section</span>
                    </>
                  )}
                </button>
              </div>
              <div className="space-y-1.5">
                {visibleOccurrences.map((occ, idx) => {
                  const occKey = `${occ.field}-${occ.charStart}-${idx}`;
                  return (
                    <div
                      key={occKey}
                      style={SELECTABLE_TEXT_STYLE}
                      className="flex items-start gap-1.5 rounded-lg px-2 py-1.5 bg-black/5 dark:bg-white/10 text-xs text-slate-800 dark:text-slate-200 leading-snug break-words select-text"
                    >
                      <div
                        style={SELECTABLE_TEXT_STYLE}
                        className="flex-1 min-w-0 select-text whitespace-pre-wrap"
                      >
                        <span className="inline-block font-semibold text-[10px] text-slate-500 dark:text-slate-400 mr-1.5 tabular-nums">
                          #{occ.occurrenceIndex + 1}
                          {occ.contextLabel ? ` (${occ.contextLabel})` : ''}
                        </span>
                        {occ.hasMoreBefore && <span className="text-slate-400">…</span>}
                        <span>{occ.snippetPrefix}</span>
                        <mark
                          style={SELECTABLE_TEXT_STYLE}
                          title="Click to copy highlighted match"
                          onClick={(e) => {
                            const sel = window.getSelection()?.toString();
                            if (sel && sel.length > 0) return;
                            e.stopPropagation();
                            handleCopy(occ.snippetMatch, `word-${occKey}`);
                          }}
                          className="bg-yellow-300 dark:bg-yellow-400 text-slate-950 font-semibold rounded-xs px-0.5 cursor-pointer hover:ring-1 hover:ring-orange-500 select-text"
                        >
                          {occ.snippetMatch}
                        </mark>
                        <span>{occ.snippetSuffix}</span>
                        {occ.hasMoreAfter && <span className="text-slate-400">…</span>}
                      </div>

                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleCopy(occ.paragraphText, `para-${occKey}`)}
                          aria-label="Copy matching paragraph"
                          title="Copy paragraph containing this match"
                          className="min-w-[38px] min-h-[38px] flex items-center justify-center rounded-lg hover:bg-black/10 dark:hover:bg-white/15 text-slate-600 dark:text-slate-300 transition-colors touch-manipulation"
                        >
                          {copiedKey === `para-${occKey}` ? (
                            <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <Copy className="w-4 h-4" />
                          )}
                        </button>
                        {onOpenSearchMatch && (
                          <button
                            type="button"
                            onClick={() => {
                              if (selectionActive) onToggleSelect(note.id);
                              else onOpenSearchMatch(note, occ);
                            }}
                            aria-label="Open note at match"
                            title="Open note at this match"
                            className="min-w-[34px] min-h-[38px] flex items-center justify-center rounded-lg hover:bg-purple-100 dark:hover:bg-purple-900/40 text-purple-700 dark:text-purple-300 transition-colors touch-manipulation"
                          >
                            <ArrowUpRight className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              {occurrences.length > 4 && (
                <button
                  type="button"
                  onClick={() => setShowAllMatches((v) => !v)}
                  className="text-[11px] font-semibold text-purple-700 dark:text-purple-300 hover:underline px-1"
                >
                  {showAllMatches
                    ? 'Show fewer matches'
                    : `Show all ${occurrences.length} matches`}
                </button>
              )}
              {copyFeedbackMsg && (
                <div role="status" className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 px-1">
                  {copyFeedbackMsg}
                </div>
              )}
            </div>
          ) : isSearching && contentOccurrences.length === 1 ? (
            <div
              style={SELECTABLE_TEXT_STYLE}
              className="space-y-1.5 select-text"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start gap-1.5 rounded-lg px-2 py-1.5 bg-black/5 dark:bg-white/10">
                <p
                  style={SELECTABLE_TEXT_STYLE}
                  className="flex-1 min-w-0 text-xs sm:text-sm text-slate-700 dark:text-slate-200 break-words leading-relaxed select-text whitespace-pre-wrap"
                >
                  {contentOccurrences[0].hasMoreBefore && (
                    <span className="text-slate-400">…</span>
                  )}
                  <span>{contentOccurrences[0].snippetPrefix}</span>
                  <mark
                    style={SELECTABLE_TEXT_STYLE}
                    title="Click to copy highlighted match"
                    onClick={(e) => {
                      const sel = window.getSelection()?.toString();
                      if (sel && sel.length > 0) return;
                      e.stopPropagation();
                      handleCopy(contentOccurrences[0].snippetMatch, `single-word-${note.id}`);
                    }}
                    className="bg-yellow-300 dark:bg-yellow-400 text-slate-950 font-semibold rounded-xs px-0.5 cursor-pointer hover:ring-1 hover:ring-orange-500 select-text"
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
                  onClick={() =>
                    handleCopy(contentOccurrences[0].paragraphText, `single-para-${note.id}`)
                  }
                  aria-label="Copy matching paragraph"
                  title="Copy paragraph containing this match"
                  className="min-w-[38px] min-h-[38px] shrink-0 flex items-center justify-center rounded-lg hover:bg-black/10 dark:hover:bg-white/15 text-slate-600 dark:text-slate-300 transition-colors touch-manipulation"
                >
                  {copiedKey === `single-para-${note.id}` ? (
                    <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                </button>
              </div>
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => handleCopy(buildNoteSectionCopyText(note), `section-${note.id}`)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 min-h-[34px] rounded-lg bg-black/5 dark:bg-white/10 hover:bg-purple-100 dark:hover:bg-purple-900/40 text-[11px] font-semibold text-slate-700 dark:text-slate-200 transition-colors touch-manipulation"
                  title="Copy entire note section"
                >
                  {copiedKey === `section-${note.id}` ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span className="text-emerald-700 dark:text-emerald-300">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy section</span>
                    </>
                  )}
                </button>
                {onOpenSearchMatch && (
                  <button
                    type="button"
                    onClick={() => {
                      if (selectionActive) onToggleSelect(note.id);
                      else onOpenSearchMatch(note, contentOccurrences[0]);
                    }}
                    className="text-[11px] font-semibold text-purple-700 dark:text-purple-300 hover:underline px-2 py-1.5 touch-manipulation"
                  >
                    Open match
                  </button>
                )}
              </div>
              {copyFeedbackMsg && (
                <div role="status" className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 px-1">
                  {copyFeedbackMsg}
                </div>
              )}
            </div>
          ) : (
            note.content && (
              <p
                style={SELECTABLE_TEXT_STYLE}
                onClick={isSearching ? (e) => e.stopPropagation() : undefined}
                className="text-xs sm:text-sm text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words line-clamp-6 leading-relaxed select-text"
              >
                <HighlightedText
                  text={note.content}
                  query={trimmedQuery}
                  onCopyMatchText={
                    isSearching ? (matched) => handleCopy(matched, `body-match-${note.id}`) : undefined
                  }
                />
              </p>
            )
          )}

          {/* Search copy quick bar when match occurred only in title, checklist, or labels */}
          {isSearching && occurrences.length === 1 && contentOccurrences.length === 0 && (
            <div
              className="flex flex-wrap items-center justify-between gap-2 pt-0.5 select-text"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() =>
                  handleCopy(occurrences[0].paragraphText, `field-para-${note.id}`)
                }
                className="inline-flex items-center gap-1 px-2 py-1 min-h-[32px] rounded-lg bg-black/5 dark:bg-white/10 hover:bg-purple-100 dark:hover:bg-purple-900/40 text-[11px] font-semibold text-slate-700 dark:text-slate-200 transition-colors"
                title="Copy matching text"
              >
                {copiedKey === `field-para-${note.id}` ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>Copy match</span>
              </button>
              <button
                type="button"
                onClick={() => handleCopy(buildNoteSectionCopyText(note), `section-${note.id}`)}
                className="inline-flex items-center gap-1 px-2 py-1 min-h-[32px] rounded-lg bg-black/5 dark:bg-white/10 hover:bg-purple-100 dark:hover:bg-purple-900/40 text-[11px] font-semibold text-slate-700 dark:text-slate-200 transition-colors"
                title="Copy entire note section"
              >
                {copiedKey === `section-${note.id}` ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>Copy section</span>
              </button>
              {copyFeedbackMsg && (
                <div role="status" className="w-full text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                  {copyFeedbackMsg}
                </div>
              )}
            </div>
          )}

          {/* Checklist preview */}
          {note.checklist.length > 0 && (!isSearching || occurrences.length <= 1) && (
            <div className="space-y-1.5 pt-0.5">
              {visibleChecklist.map((item) => {
                const checklistMatch = isSearching
                  ? occurrences.find((o) => o.checklistItemId === item.id)
                  : undefined;
                return (
                  <div
                    key={item.id}
                    onClick={(e) => {
                      if (isSearching) {
                        e.stopPropagation();
                        return;
                      }
                      e.stopPropagation();
                      onToggleChecklistItem(note, item.id);
                    }}
                    className="flex items-start gap-2 text-xs sm:text-sm text-slate-800 dark:text-slate-200 hover:opacity-80"
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleChecklistItem(note, item.id);
                      }}
                      aria-label={item.isChecked ? 'Mark unchecked' : 'Mark checked'}
                      className="shrink-0 mt-0.5"
                    >
                      {item.isChecked ? (
                        <CheckSquare className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                      ) : (
                        <Square className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                      )}
                    </button>
                    <span
                      style={SELECTABLE_TEXT_STYLE}
                      className={`flex-1 min-w-0 line-clamp-2 break-words select-text ${
                        item.isChecked ? 'line-through opacity-70' : ''
                      }`}
                    >
                      <HighlightedText
                        text={item.text || 'Empty item'}
                        query={trimmedQuery}
                        onCopyMatchText={
                          isSearching ? (matched) => handleCopy(matched, `check-match-${item.id}`) : undefined
                        }
                      />
                    </span>
                    {checklistMatch && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleCopy(item.text, `check-full-${item.id}`);
                        }}
                        aria-label="Copy matching checklist item"
                        title="Copy matching checklist item"
                        className="min-w-[34px] min-h-[34px] shrink-0 flex items-center justify-center rounded-lg hover:bg-black/10 dark:hover:bg-white/15 text-slate-600 dark:text-slate-300 transition-colors touch-manipulation"
                      >
                        {copiedKey === `check-full-${item.id}` ? (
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
                  <span className="font-medium text-slate-600 dark:text-slate-300 truncate max-w-[160px]">
                    <HighlightedText text={note.labels.join(' · ')} query={trimmedQuery} />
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
