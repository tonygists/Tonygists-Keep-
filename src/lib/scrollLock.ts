export function readWindowScrollY(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return 0;
  }
  const y =
    window.scrollY ??
    window.pageYOffset ??
    document.documentElement?.scrollTop ??
    document.body?.scrollTop ??
    0;
  return Number.isFinite(y) && y > 0 ? y : 0;
}

export function restoreWindowScrollY(y: number): void {
  if (typeof window === 'undefined') return;
  const targetY = Math.max(0, Number.isFinite(y) ? y : 0);
  try {
    window.scrollTo({ top: targetY, left: 0, behavior: 'instant' as ScrollBehavior });
  } catch {
    window.scrollTo(0, targetY);
  }
}

/**
 * Locks document background scroll at a captured vertical offset while a modal is open,
 * preventing focus changes or mobile soft-keyboard dismissal from resetting scroll to top,
 * and restores the exact saved scroll position upon unlock.
 */
export function lockBodyScrollAt(savedY: number): () => void {
  if (typeof document === 'undefined' || !document.body) {
    return () => {};
  }

  const targetY = Math.max(0, Number.isFinite(savedY) ? savedY : 0);
  const body = document.body;

  const prevPosition = body.style.position;
  const prevTop = body.style.top;
  const prevLeft = body.style.left;
  const prevRight = body.style.right;
  const prevWidth = body.style.width;
  const prevOverflowY = body.style.overflowY;

  // Blur any active header/search input AFTER capturing targetY so mobile virtual keyboard
  // dismissal cannot race with modal teardown and snap scroll back to the top.
  const activeEl = document.activeElement as HTMLElement | null;
  if (activeEl && typeof activeEl.blur === 'function' && activeEl.closest('header')) {
    activeEl.blur();
  }

  body.style.position = 'fixed';
  body.style.top = `-${targetY}px`;
  body.style.left = '0';
  body.style.right = '0';
  body.style.width = '100%';
  body.style.overflowY = 'hidden';

  let unlocked = false;
  return () => {
    if (unlocked) return;
    unlocked = true;

    body.style.position = prevPosition;
    body.style.top = prevTop;
    body.style.left = prevLeft;
    body.style.right = prevRight;
    body.style.width = prevWidth;
    body.style.overflowY = prevOverflowY;

    restoreWindowScrollY(targetY);
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        if (Math.abs(readWindowScrollY() - targetY) > 1) {
          restoreWindowScrollY(targetY);
        }
      });
    }
  };
}
