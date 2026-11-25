export interface DetectedLink {
  rawUrl: string;
  href: string;
  start: number;
  end: number;
}

export interface LinkSegment {
  text: string;
  isLink: boolean;
  href?: string;
  startOffset: number;
  endOffset: number;
}

const URL_CANDIDATE_REGEX = /((?:https?:\/\/|www\.)[^\s<>"'`]+)/gi;

const TRAILING_SIMPLE_PUNCTUATION = new Set(['.', ',', '!', '?', ':', ';', "'", '"', '»', '›', '”', '’', '*', '_', '~']);

function countChar(str: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i += 1) {
    if (str[i] === ch) count += 1;
  }
  return count;
}

function trimTrailingPunctuation(candidate: string): string {
  let value = candidate;
  while (value.length > 0) {
    const last = value[value.length - 1];
    if (TRAILING_SIMPLE_PUNCTUATION.has(last)) {
      value = value.slice(0, -1);
      continue;
    }
    if (last === ')' && countChar(value, ')') > countChar(value, '(')) {
      value = value.slice(0, -1);
      continue;
    }
    if (last === ']' && countChar(value, ']') > countChar(value, '[')) {
      value = value.slice(0, -1);
      continue;
    }
    if (last === '}' && countChar(value, '}') > countChar(value, '{')) {
      value = value.slice(0, -1);
      continue;
    }
    break;
  }
  return value;
}

/**
 * Normalizes a detected URL (`https://`, `http://`, or `www.`) into a safe launchable URL
 * without changing the original saved text. Returns null if malformed or unsafe.
 */
export function toLaunchableUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  let candidate: string;
  if (lower.startsWith('https://')) {
    candidate = `https://${trimmed.slice(8)}`;
  } else if (lower.startsWith('http://')) {
    candidate = `http://${trimmed.slice(7)}`;
  } else if (lower.startsWith('www.')) {
    candidate = `https://${trimmed}`;
  } else {
    return null;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const host = parsed.hostname;
    if (!host || host.startsWith('.') || host.endsWith('..')) {
      return null;
    }
    // Require at least one dot in host (or localhost) so strings like "http://foo" or "www." fail cleanly
    if (host !== 'localhost' && !host.includes('.')) {
      return null;
    }
    const labels = host.split('.');
    if (labels.some((label) => label.length === 0)) {
      return null;
    }
    return candidate;
  } catch {
    return null;
  }
}

function isValidBoundaryBefore(text: string, index: number): boolean {
  if (index <= 0) return true;
  const prev = text[index - 1];
  // Avoid matching mid-word or inside emails/subdomains like "foohttps://..." or "user@www.example.com"
  if (/[a-zA-Z0-9_@.]/.test(prev)) {
    return false;
  }
  return true;
}

/**
 * Finds all valid HTTP, HTTPS, and www. URLs inside a text string in order.
 */
export function detectUrlsInText(text: string): DetectedLink[] {
  if (!text) return [];
  const links: DetectedLink[] = [];
  URL_CANDIDATE_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = URL_CANDIDATE_REGEX.exec(text)) !== null) {
    const start = match.index;
    if (!isValidBoundaryBefore(text, start)) {
      continue;
    }

    const cleaned = trimTrailingPunctuation(match[0]);
    if (!cleaned) continue;

    const href = toLaunchableUrl(cleaned);
    if (!href) continue;

    links.push({
      rawUrl: cleaned,
      href,
      start,
      end: start + cleaned.length,
    });
  }

  return links;
}

/**
 * Splits text into plain segments and detected link segments.
 */
export function splitTextWithLinks(text: string): LinkSegment[] {
  if (!text) return [];
  const links = detectUrlsInText(text);
  if (links.length === 0) {
    return [{ text, isLink: false, startOffset: 0, endOffset: text.length }];
  }

  const segments: LinkSegment[] = [];
  let cursor = 0;

  for (const link of links) {
    if (link.start > cursor) {
      segments.push({
        text: text.slice(cursor, link.start),
        isLink: false,
        startOffset: cursor,
        endOffset: link.start,
      });
    }
    segments.push({
      text: link.rawUrl,
      isLink: true,
      href: link.href,
      startOffset: link.start,
      endOffset: link.end,
    });
    cursor = link.end;
  }

  if (cursor < text.length) {
    segments.push({
      text: text.slice(cursor),
      isLink: false,
      startOffset: cursor,
      endOffset: text.length,
    });
  }

  return segments;
}
