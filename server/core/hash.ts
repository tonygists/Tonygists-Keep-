import type { ChecklistItemRecord } from './types';

export const KEEP_COLOR_MAP: Record<string, string> = {
  DEFAULT: '#FFFFFF',
  WHITE: '#FFFFFF',
  RED: '#F28B82',
  ORANGE: '#FBBC04',
  YELLOW: '#FFF475',
  GREEN: '#CCFF90',
  TEAL: '#A7FFEB',
  BLUE: '#CBF0F8',
  CERULEAN: '#AECBFA',
  DARKBLUE: '#AECBFA',
  PURPLE: '#D7AEFB',
  PINK: '#FDCFE8',
  BROWN: '#E6C9A8',
  GRAY: '#E8EAED',
};

export function mapKeepColorToHex(keepColor?: string): string {
  if (!keepColor) return '#FFFFFF';
  const normalized = String(keepColor).trim().toUpperCase();
  if (normalized.startsWith('#')) return normalized;
  return KEEP_COLOR_MAP[normalized] || '#FFFFFF';
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes =
    typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function computeNoteContentHash(note: {
  title?: string;
  content?: string;
  checklist?: ChecklistItemRecord[];
  color?: string;
  isPinned?: boolean;
  isArchived?: boolean;
  isInTrash?: boolean;
  labels?: string[];
}): Promise<string> {
  const canonical = JSON.stringify({
    title: String(note.title || '').trim(),
    content: String(note.content || ''),
    checklist: (note.checklist || []).map((c) => ({
      text: String(c.text || ''),
      isChecked: Boolean(c.isChecked),
    })),
    color: String(note.color || '#FFFFFF').toUpperCase(),
    isPinned: Boolean(note.isPinned),
    isArchived: Boolean(note.isArchived),
    isInTrash: Boolean(note.isInTrash),
    labels: [...(note.labels || [])].map(String).sort(),
  });
  return sha256Hex(canonical);
}

export function randomUuid(): string {
  return crypto.randomUUID();
}
