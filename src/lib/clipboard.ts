export interface ClipboardCopyResult {
  ok: boolean;
  method?: 'clipboard-api' | 'exec-command';
  error?: string;
}

/**
 * Checks whether the user currently has a non-empty text selection in the document.
 * Used to avoid triggering click-to-open or click-to-edit after mouse drag or long-press selection.
 */
export function hasActiveTextSelection(): boolean {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') {
    return false;
  }
  try {
    const sel = window.getSelection();
    return Boolean(sel && !sel.isCollapsed && sel.toString().length > 0);
  } catch {
    return false;
  }
}

/**
 * Copies text to the clipboard while preserving exact line breaks (\n, \r\n) and spacing.
 * Uses the modern async Clipboard API first and falls back to an off-screen textarea + execCommand
 * for older browsers, non-secure contexts, or restricted WebViews.
 */
export async function copyTextToClipboard(text: string): Promise<ClipboardCopyResult> {
  const payload = typeof text === 'string' ? text : String(text ?? '');

  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(payload);
      return { ok: true, method: 'clipboard-api' };
    } catch {
      // Fall through to execCommand fallback on permission or context errors
    }
  }

  if (typeof document !== 'undefined' && document.body) {
    let textarea: HTMLTextAreaElement | null = null;
    const prevActive = document.activeElement as HTMLElement | null;
    const prevScrollX = typeof window !== 'undefined' ? window.scrollX : 0;
    const prevScrollY = typeof window !== 'undefined' ? window.scrollY : 0;
    const selection = typeof window !== 'undefined' ? window.getSelection() : null;
    const prevRanges: Range[] = [];
    if (selection) {
      for (let i = 0; i < selection.rangeCount; i += 1) {
        prevRanges.push(selection.getRangeAt(i).cloneRange());
      }
    }

    try {
      textarea = document.createElement('textarea');
      textarea.value = payload;
      textarea.setAttribute('readonly', '');
      textarea.setAttribute('aria-hidden', 'true');
      textarea.style.position = 'fixed';
      textarea.style.top = '50%';
      textarea.style.left = '-9999px';
      textarea.style.fontSize = '16px';
      textarea.style.width = '2em';
      textarea.style.height = '2em';
      textarea.style.padding = '0';
      textarea.style.border = 'none';
      textarea.style.outline = 'none';
      textarea.style.boxShadow = 'none';
      textarea.style.background = 'transparent';
      textarea.style.whiteSpace = 'pre-wrap';
      textarea.style.opacity = '0';

      document.body.appendChild(textarea);
      textarea.focus({ preventScroll: true });
      textarea.select();
      textarea.setSelectionRange(0, payload.length);

      const copied = document.execCommand('copy');
      if (copied) {
        return { ok: true, method: 'exec-command' };
      }
    } catch {
      // Handled below with user-friendly fallback error
    } finally {
      if (textarea && textarea.parentNode) {
        textarea.parentNode.removeChild(textarea);
      }
      if (selection) {
        try {
          selection.removeAllRanges();
          for (const r of prevRanges) {
            selection.addRange(r);
          }
        } catch {
          // Ignore selection restore issues
        }
      }
      if (prevActive && typeof prevActive.focus === 'function') {
        try {
          prevActive.focus({ preventScroll: true });
        } catch {
          // Ignore focus restore issues
        }
      }
      if (
        typeof window !== 'undefined' &&
        (window.scrollX !== prevScrollX || window.scrollY !== prevScrollY)
      ) {
        window.scrollTo(prevScrollX, prevScrollY);
      }
    }
  }

  return {
    ok: false,
    error:
      'Clipboard permission was blocked by your browser. Use the manual copy box with Ctrl+C / Cmd+C or long-press Copy.',
  };
}
