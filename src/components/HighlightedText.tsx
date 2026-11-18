import React from 'react';
import { hasActiveTextSelection } from '../lib/clipboard';
import { splitTextWithHighlights } from '../lib/searchMatch';

interface HighlightedTextProps {
  text: string;
  query: string;
  /** Starting global occurrence index within the note for data-note-occurrence tracking */
  occurrenceOffset?: number;
  activeOccurrenceIndex?: number | null;
  /** Optional handler invoked when user clicks/taps an individual highlighted match */
  onCopyMatch?: (matchedText: string, event: React.MouseEvent<HTMLElement>) => void;
}

export const HighlightedText: React.FC<HighlightedTextProps> = ({
  text,
  query,
  occurrenceOffset,
  activeOccurrenceIndex,
  onCopyMatch,
}) => {
  if (!query.trim()) {
    return <>{text}</>;
  }

  const segments = splitTextWithHighlights(text, query);

  return (
    <>
      {segments.map((seg, i) => {
        if (!seg.isMatch) {
          return <React.Fragment key={i}>{seg.text}</React.Fragment>;
        }
        const globalIdx =
          occurrenceOffset !== undefined ? occurrenceOffset + seg.matchIndex : undefined;
        const isActive =
          globalIdx !== undefined &&
          activeOccurrenceIndex !== undefined &&
          activeOccurrenceIndex !== null &&
          globalIdx === activeOccurrenceIndex;

        return (
          <mark
            key={i}
            data-note-occurrence={globalIdx}
            title={onCopyMatch ? 'Click or tap to copy highlighted match' : undefined}
            onClick={
              onCopyMatch
                ? (e) => {
                    if (hasActiveTextSelection()) return;
                    e.stopPropagation();
                    onCopyMatch(seg.text, e);
                  }
                : undefined
            }
            className={`select-text ${
              isActive
                ? 'bg-yellow-300 dark:bg-yellow-400 text-slate-950 font-semibold rounded-xs px-0.5 ring-2 ring-orange-500 shadow-xs transition-all'
                : 'bg-yellow-200 dark:bg-yellow-300/90 text-slate-950 rounded-xs px-0.5'
            } ${
              onCopyMatch
                ? 'cursor-pointer hover:ring-2 hover:ring-amber-500/80 active:opacity-80'
                : ''
            }`}
          >
            {seg.text}
          </mark>
        );
      })}
    </>
  );
};
