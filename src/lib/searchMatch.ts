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
  matchText: string;
  sectionText: string;
  snippetPrefix: string;
  snippetMatch: string;
  snippetSuffix: string;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  contextLabel?: string;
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
 * Extracts the complete enclosing paragraph or section containing [start, end],
 * preserving all internal line breaks, indentation, and spacing verbatim.
 */
export function extractSectionForMatch(text: string, start: number, end: number): string {
  if (!text) return '';
  const separatorRegex = /\r?\n[ \t]*\r?\n+/g;
  let sectionStart = 0;
  let sectionEnd = text.length;

  let m: RegExpExecArray | null;
  while ((m = separatorRegex.exec(text)) !== null) {
    const sepStart = m.index;
    const sepEnd = m.index + m[0].length;
    if (sepEnd <= start) {
      sectionStart = sepEnd;
    } else if (sepStart >= end) {
      sectionEnd = sepStart;
      break;
    }
  }

  // Strip only stray leading/trailing blank newlines at section boundaries while keeping internal line breaks & spacing intact
  return text.slice(sectionStart, sectionEnd).replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, '');
}

export function buildFullNoteCopyText(note: Note): string {
  const parts: string[] = [];
  if (note.title) {
    parts.push(note.title);
  }
  if (note.content) {
    parts.push(note.content);
  }
  if (note.checklist.length > 0) {
    const listText = note.checklist
      .map((item) => `[${item.isChecked ? 'x' : ' '}] ${item.text}`)
      .join('\n');
    parts.push(listText);
  }
  if (note.labels.length > 0) {
    parts.push(`Labels: ${note.labels.join(', ')}`);
  }
  return parts.join('\n\n');
}

function buildSnippet(
  text: string,
  start: number,
  end: number,
  beforeChars = 48,
  afterChars = 72
): {
  snippetPrefix: string;
  snippetMatch: string;
  snippetSuffix: string;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
} {
  // Keep snippet focused on the matching line/window while preserving spaces inside that window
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

export interface TextMatchRange {
  start: number;
  end: number;
  matchIndex: number;
}

export function findTextMatchRanges(text: string, query: string): TextMatchRange[] {
  if (!text) return [];
  const trimmed = query.trim();
  if (!trimmed) return [];

  const lowerText = text.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  const needleLen = lowerQuery.length;
  const ranges: TextMatchRange[] = [];

  let cursor = 0;
  let matchIndex = 0;

  while (cursor < text.length) {
    const foundAt = lowerText.indexOf(lowerQuery, cursor);
    if (foundAt === -1) break;
    const end = foundAt + needleLen;
    ranges.push({
      start: foundAt,
      end,
      matchIndex,
    });
    matchIndex += 1;
    cursor = end;
  }

  return ranges;
}

export function findNoteOccurrences(note: Note, query: string): NoteSearchOccurrence[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const results: NoteSearchOccurrence[] = [];
  let occurrenceIndex = 0;

  const orderedChecklist = [
    ...note.checklist.filter((item) => !item.isChecked),
    ...note.checklist.filter((item) => item.isChecked),
  ];

  const checklistSectionText =
    orderedChecklist.length > 0
      ? orderedChecklist
          .map((item) => `[${item.isChecked ? 'x' : ' '}] ${item.text}`)
          .join('\n')
      : '';

  const scanString = (
    text: string,
    field: SearchNavTarget['field'],
    checklistItemId?: string,
    contextLabel?: string,
    overrideSectionText?: string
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
      const sectionText =
        overrideSectionText !== undefined
          ? overrideSectionText
          : extractSectionForMatch(text, foundAt, end);

      results.push({
        noteId: note.id,
        field,
        checklistItemId,
        occurrenceIndex,
        charStart: foundAt,
        charEnd: end,
        matchText: text.slice(foundAt, end),
        sectionText,
        contextLabel,
        ...snippet,
      });
      occurrenceIndex += 1;
      cursor = end;
    }
  };

  scanString(note.title, 'title', undefined, 'Title', note.title);
  scanString(note.content, 'content');
  for (const item of orderedChecklist) {
    scanString(item.text, 'checklist', item.id, 'Checklist', checklistSectionText || item.text);
  }
  for (const lbl of note.labels) {
    scanString(lbl, 'label', undefined, 'Label', note.labels.join(', '));
  }

  return results;
}
