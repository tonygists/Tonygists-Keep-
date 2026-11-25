import React from 'react';
import { hasActiveTextSelection } from '../lib/clipboard';
import { splitTextWithLinks, type LinkSegment } from '../lib/linkify';
import { findTextMatchRanges, type TextMatchRange } from '../lib/searchMatch';

interface HighlightedTextProps {
  text: string;
  query: string;
  /** Starting global occurrence index within the note for data-note-occurrence tracking */
  occurrenceOffset?: number;
  activeOccurrenceIndex?: number | null;
  /** Whether URLs beginning with https://, http://, or www. should be rendered as clickable hyperlinks */
  detectLinks?: boolean;
  /** Optional handler invoked when user clicks/taps an individual highlighted match outside a link */
  onCopyMatch?: (matchedText: string, event: React.MouseEvent<HTMLElement>) => void;
}

export const HighlightedText: React.FC<HighlightedTextProps> = ({
  text,
  query,
  occurrenceOffset,
  activeOccurrenceIndex,
  detectLinks = true,
  onCopyMatch,
}) => {
  if (!text) return null;

  const trimmedQuery = query.trim();
  const matchRanges: TextMatchRange[] = trimmedQuery
    ? findTextMatchRanges(text, trimmedQuery)
    : [];

  const linkSegments: LinkSegment[] = detectLinks
    ? splitTextWithLinks(text)
    : [{ text, isLink: false, startOffset: 0, endOffset: text.length }];

  const renderRangeWithMatches = (
    segStart: number,
    segEnd: number,
    insideLink: boolean,
    keyPrefix: string
  ): React.ReactNode[] => {
    const overlapping = matchRanges.filter(
      (m) => m.end > segStart && m.start < segEnd
    );
    if (overlapping.length === 0) {
      return [text.slice(segStart, segEnd)];
    }

    const nodes: React.ReactNode[] = [];
    let cursor = segStart;

    for (const m of overlapping) {
      const ovStart = Math.max(segStart, m.start);
      const ovEnd = Math.min(segEnd, m.end);

      if (ovStart > cursor) {
        nodes.push(
          <React.Fragment key={`${keyPrefix}-t-${cursor}`}>
            {text.slice(cursor, ovStart)}
          </React.Fragment>
        );
      }

      const globalIdx =
        occurrenceOffset !== undefined ? occurrenceOffset + m.matchIndex : undefined;
      const isPrimaryPiece = ovStart === m.start;
      const isActive =
        globalIdx !== undefined &&
        activeOccurrenceIndex !== undefined &&
        activeOccurrenceIndex !== null &&
        globalIdx === activeOccurrenceIndex;

      const sliceText = text.slice(ovStart, ovEnd);
      const canCopyOnClick = Boolean(onCopyMatch && !insideLink);

      nodes.push(
        <mark
          key={`${keyPrefix}-m-${ovStart}`}
          data-note-occurrence={isPrimaryPiece ? globalIdx : undefined}
          title={canCopyOnClick ? 'Click or tap to copy highlighted match' : undefined}
          onClick={
            canCopyOnClick && onCopyMatch
              ? (e) => {
                  if (hasActiveTextSelection()) return;
                  e.stopPropagation();
                  onCopyMatch(text.slice(m.start, m.end), e);
                }
              : undefined
          }
          className={`select-text ${
            isActive
              ? 'bg-yellow-300 dark:bg-yellow-400 text-slate-950 font-semibold rounded-xs px-0.5 ring-2 ring-orange-500 shadow-xs transition-all'
              : 'bg-yellow-200 dark:bg-yellow-300/95 text-slate-950 rounded-xs px-0.5'
          } ${
            canCopyOnClick
              ? 'cursor-pointer hover:ring-2 hover:ring-amber-500/80 active:opacity-80'
              : ''
          }`}
        >
          {sliceText}
        </mark>
      );

      cursor = ovEnd;
    }

    if (cursor < segEnd) {
      nodes.push(
        <React.Fragment key={`${keyPrefix}-t-${cursor}`}>
          {text.slice(cursor, segEnd)}
        </React.Fragment>
      );
    }

    return nodes;
  };

  return (
    <>
      {linkSegments.map((seg, idx) => {
        const inner = renderRangeWithMatches(
          seg.startOffset,
          seg.endOffset,
          seg.isLink,
          `seg-${idx}`
        );

        if (!seg.isLink || !seg.href) {
          return <React.Fragment key={`seg-${idx}`}>{inner}</React.Fragment>;
        }

        return (
          <a
            key={`link-${idx}`}
            href={seg.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if (hasActiveTextSelection()) {
                e.preventDefault();
                e.stopPropagation();
                return;
              }
              e.stopPropagation();
            }}
            onMouseDown={(e) => {
              // Keep card/editor focus or drag selection clean without swallowing click
              e.stopPropagation();
            }}
            title={`Open ${seg.href}`}
            className="text-blue-700 dark:text-blue-400 underline decoration-blue-600/70 dark:decoration-blue-400/70 underline-offset-2 hover:text-blue-800 dark:hover:text-blue-300 break-words select-text cursor-pointer"
          >
            {inner}
          </a>
        );
      })}
    </>
  );
};
