import type { Note } from '../types';

export interface SearchNavTarget {
  noteId: string;
  field: 'title' | 'content' | 'checklist' | 'label';
  checklistItemId?: string;
  occurrenceIndex: number;
  charStart: number;
  charEnd: number;
}

export interface NoteSearchOccurrence extends SearchNavTarget {
  snippetPrefix: string;
  snippetMatch: string;
  snippetSuffix: string;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  contextLabel?: string;
  paragraphText: string;
  fullFieldText: string;
}

export interface TextSegment {
  text: string;
  isMatch: boolean;
  matchIndex: number;
  startOffset: number;
}

export function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function splitTextWithHighlights(text: string, query: string): TextSegment[] {
  if (!text) return [];
  const trimmed = query.trim();
  if (!trimmed) {
    return [{ text, isMatch: false, matchIndex: -1, startOffset: 0 }];
  }

  const lowerText = text.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  const needleLen = lowerQuery.length;

  const segments: TextSegment[] = [];
  let cursor = 0;
  let matchIndex = 0;

  while (cursor < text.length) {
    const foundAt = lowerText.indexOf(lowerQuery, cursor);
    if (foundAt === -1) {
      segments.push({
        text: text.slice(cursor),
        isMatch: false,
        matchIndex: -1,
        startOffset: cursor,
      });
      break;
    }

    if (foundAt > cursor) {
      segments.push({
        text: text.slice(cursor, foundAt),
        isMatch: false,
        matchIndex: -1,
        startOffset: cursor,
      });
    }

    segments.push({
      text: text.slice(foundAt, foundAt + needleLen),
      isMatch: true,
      matchIndex,
      startOffset: foundAt,
    });

    matchIndex += 1;
    cursor = foundAt + needleLen;
  }

  return segments;
}

/**
 * Extracts the complete paragraph containing [charStart, charEnd] (delimited by blank lines),
 * preserving all internal line breaks and spacing. Falls back to the full line or text.
 */
export function extractParagraphAtOffset(
  text: string,
  charStart: number,
  charEnd: number
): string {
  if (!text) return '';
  const blankLineBreakRegex = /\r?\n[ \t]*\r?\n/g;
  let blockStart = 0;
  let blockEnd = text.length;
  let match: RegExpExecArray | null;

  while ((match = blankLineBreakRegex.exec(text)) !== null) {
    const sepStart = match.index;
    const sepEnd = sepStart + match[0].length;
    if (sepEnd <= charStart) {
      blockStart = sepEnd;
    } else if (sepStart >= charEnd) {
      blockEnd = sepStart;
      break;
    }
  }

  const paragraph = text.slice(blockStart, blockEnd);
  return paragraph || text;
}

/**
 * Builds the complete note section text preserving original title, line breaks, spacing,
 * and checklist items for one-tap copying from search results.
 */
export function buildNoteSectionCopyText(note: Note): string {
  const parts: string[] = [];
  if (note.title) {
    parts.push(note.title);
  }
  if (note.content) {
    parts.push(note.content);
  }
  if (note.checklist && note.checklist.length > 0) {
    const checklistLines = note.checklist.map(
      (item) => `${item.isChecked ? '[x]' : '[ ]'} ${item.text || ''}`
    );
    parts.push(checklistLines.join('\n'));
  }
  return parts.join('\n\n');
}

function buildSnippet(
  text: string,
  start: number,
  end: number,
  beforeChars = 40,
  afterChars = 64
): {
  snippetPrefix: string;
  snippetMatch: string;
  snippetSuffix: string;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
} {
  // Keep snippet focused on the matching line/window
  const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
  const rawNextNewline = text.indexOf('\n', end);
  const lineEnd = rawNextNewline === -1 ? text.length : rawNextNewline;

  const windowStart = Math.max(lineStart, start - beforeChars);
  const windowEnd = Math.min(lineEnd, end + afterChars);

  return {
    snippetPrefix: text.slice(windowStart, start),
    snippetMatch: text.slice(start, end),
    snippetSuffix: text.slice(end, windowEnd),
    hasMoreBefore: windowStart > 0,
    hasMoreAfter: windowEnd < text.length,
  };
}

export function findNoteOccurrences(note: Note, query: string): NoteSearchOccurrence[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const results: NoteSearchOccurrence[] = [];
  let occurrenceIndex = 0;

  const scanString = (
    text: string,
    field: SearchNavTarget['field'],
    checklistItemId?: string,
    contextLabel?: string
  ) => {
    if (!text) return;
    const lowerText = text.toLowerCase();
    const lowerQuery = trimmed.toLowerCase();
    const len = lowerQuery.length;
    let cursor = 0;

    while (cursor < text.length) {
      const foundAt = lowerText.indexOf(lowerQuery, cursor);
      if (foundAt === -1) break;
      const end = foundAt + len;
      const snippet = buildSnippet(text, foundAt, end);
      const paragraphText = extractParagraphAtOffset(text, foundAt, end);
      results.push({
        noteId: note.id,
        field,
        checklistItemId,
        occurrenceIndex,
        charStart: foundAt,
        charEnd: end,
        contextLabel,
        paragraphText,
        fullFieldText: text,
        ...snippet,
      });
      occurrenceIndex += 1;
      cursor = end;
    }
  };

  scanString(note.title, 'title', undefined, 'Title');
  scanString(note.content, 'content');
  for (const item of note.checklist) {
    scanString(item.text, 'checklist', item.id, 'Checklist');
  }
  for (const lbl of note.labels) {
    scanString(lbl, 'label', undefined, 'Label');
  }

  return results;
}
