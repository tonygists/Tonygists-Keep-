import React from 'react';
import { splitTextWithHighlights } from '../lib/searchMatch';

interface HighlightedTextProps {
  text: string;
  query: string;
  /** Starting global occurrence index within the note for data-note-occurrence tracking */
  occurrenceOffset?: number;
  activeOccurrenceIndex?: number | null;
}

export const HighlightedText: React.FC<HighlightedTextProps> = ({
  text,
  query,
  occurrenceOffset,
  activeOccurrenceIndex,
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
            className={
              isActive
                ? 'bg-yellow-300 dark:bg-yellow-400 text-slate-950 font-semibold rounded-xs px-0.5 ring-2 ring-orange-500 shadow-xs transition-all'
                : 'bg-yellow-200 dark:bg-yellow-300/90 text-slate-950 rounded-xs px-0.5'
            }
          >
            {seg.text}
          </mark>
        );
      })}
    </>
  );
};
