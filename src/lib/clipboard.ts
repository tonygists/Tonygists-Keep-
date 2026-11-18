export interface CopyResult {
  ok: boolean;
  error?: string;
}

/**
 * Copies text cleanly across desktop, Android, and iOS browsers while preserving
 * line breaks, indentation, and spacing. Falls back gracefully if Clipboard API
 * permissions are restricted.
 */
export async function copyTextToClipboard(text: string): Promise<CopyResult> {
  if (!text) {
    return { ok: false, error: 'Nothing to copy.' };
  }

  // Primary: Modern async Clipboard API
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return { ok: true };
    } catch {
      // Fall through to textarea selection fallback
    }
  }

  // Secondary fallback: hidden textarea + execCommand('copy') (works on iOS Safari & restricted contexts)
  if (typeof document !== 'undefined') {
    let textarea: HTMLTextAreaElement | null = null;
    try {
      textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.top = '0';
      textarea.style.left = '-9999px';
      textarea.style.opacity = '0';
      textarea.style.whiteSpace = 'pre';

      document.body.appendChild(textarea);

      const activeSelection = document.getSelection();
      const savedRanges: Range[] = [];
      if (activeSelection) {
        for (let i = 0; i < activeSelection.rangeCount; i += 1) {
          savedRanges.push(activeSelection.getRangeAt(i));
        }
      }

      textarea.focus({ preventScroll: true });
      textarea.select();
      textarea.setSelectionRange(0, text.length);

      const copied = document.execCommand('copy');

      if (activeSelection) {
        activeSelection.removeAllRanges();
        for (const r of savedRanges) {
          activeSelection.addRange(r);
        }
      }

      if (copied) {
        return { ok: true };
      }
      return {
        ok: false,
        error: 'Clipboard permission denied. Select the text and use Copy / Ctrl+C / Cmd+C.',
      };
    } catch {
      return {
        ok: false,
        error: 'Clipboard access blocked. Select the text manually to copy.',
      };
    } finally {
      if (textarea && textarea.parentNode) {
        textarea.parentNode.removeChild(textarea);
      }
    }
  }

  return { ok: false, error: 'Clipboard unavailable in this environment.' };
}
