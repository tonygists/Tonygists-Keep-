import React from 'react';
import { splitTextWithHighlights } from '../lib/searchMatch';

interface HighlightedTextProps {
  text: string;
  query: string;
  /** Starting global occurrence index within the note for data-note-occurrence tracking */
  occurrenceOffset?: number;
  activeOccurrenceIndex?: number | null;
  onCopyMatchText?: (matchedText: string) => void;
}

export const HighlightedText: React.FC<HighlightedTextProps> = ({
  text,
  query,
  occurrenceOffset,
  activeOccurrenceIndex,
  onCopyMatchText,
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
            title={onCopyMatchText ? 'Click to copy highlighted match' : undefined}
            onClick={
              onCopyMatchText
                ? (e) => {
                    const sel = window.getSelection()?.toString();
                    if (sel && sel.length > 0) return;
                    e.stopPropagation();
                    onCopyMatchText(seg.text);
                  }
                : undefined
            }
            className={`${
              isActive
                ? 'bg-yellow-300 dark:bg-yellow-400 text-slate-950 font-semibold rounded-xs px-0.5 ring-2 ring-orange-500 shadow-xs transition-all'
                : 'bg-yellow-200 dark:bg-yellow-300/90 text-slate-950 rounded-xs px-0.5'
            } ${onCopyMatchText ? 'cursor-pointer hover:bg-yellow-300 dark:hover:bg-yellow-300 select-text' : 'select-text'}`}
          >
            {seg.text}
          </mark>
        );
      })}
    </>
  );
};
