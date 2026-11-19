import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Eraser,
  Highlighter,
  Loader2,
  Palette,
  Pen,
  Pencil,
  Redo2,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { getCachedMediaObjectUrl, resolveWebMediaUrl } from '../lib/mediaCache';

interface DrawingCanvasModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaveDrawing: (dataUrl: string) => Promise<void> | void;
  initialImageUrl?: string | null;
  initialFallbackUrl?: string | null;
  mode?: 'create' | 'edit';
}

type DrawTool = 'pen' | 'pencil' | 'highlighter' | 'eraser';

interface Point {
  x: number;
  y: number;
}

interface StrokeStyle {
  tool: DrawTool;
  color: string;
  lineWidth: number;
}

const INK_COLORS = [
  '#111827',
  '#475569',
  '#DC2626',
  '#EA580C',
  '#EAB308',
  '#16A34A',
  '#0D9488',
  '#2563EB',
  '#7C3AED',
  '#DB2777',
];

const BG_OPTIONS = [
  { id: 'white', label: 'White', hex: '#FFFFFF' },
  { id: 'cream', label: 'Paper', hex: '#FEFCE8' },
  { id: 'slate', label: 'Soft', hex: '#F1F5F9' },
];

const SIZE_PRESETS = [2, 4, 8, 14, 22];
const MAX_HISTORY = 30;

function getEffectiveStrokeConfig(style: StrokeStyle) {
  if (style.tool === 'eraser') {
    return {
      width: Math.max(12, style.lineWidth * 3.5),
      alpha: 1,
      color: '#000000',
      composite: 'destination-out' as GlobalCompositeOperation,
    };
  }
  if (style.tool === 'highlighter') {
    return {
      width: Math.max(14, style.lineWidth * 3.2),
      alpha: 0.34,
      color: style.color,
      composite: 'source-over' as GlobalCompositeOperation,
    };
  }
  if (style.tool === 'pencil') {
    return {
      width: Math.max(1.5, style.lineWidth * 0.78),
      alpha: 0.74,
      color: style.color,
      composite: 'source-over' as GlobalCompositeOperation,
    };
  }
  return {
    width: style.lineWidth,
    alpha: 1,
    color: style.color,
    composite: 'source-over' as GlobalCompositeOperation,
  };
}

function drawSmoothStroke(
  ctx: CanvasRenderingContext2D,
  points: Point[],
  style: StrokeStyle,
  scale: number
) {
  if (points.length === 0) return;
  const cfg = getEffectiveStrokeConfig(style);

  ctx.save();
  ctx.globalCompositeOperation = cfg.composite;
  ctx.globalAlpha = cfg.alpha;
  ctx.strokeStyle = cfg.color;
  ctx.fillStyle = cfg.color;
  ctx.lineWidth = cfg.width * scale;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (style.tool === 'pencil') {
    ctx.shadowColor = cfg.color;
    ctx.shadowBlur = 0.6 * scale;
  }

  if (points.length === 1) {
    ctx.beginPath();
    ctx.arc(
      points[0].x * scale,
      points[0].y * scale,
      Math.max(1, (cfg.width * scale) / 2),
      0,
      Math.PI * 2
    );
    ctx.fill();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(points[0].x * scale, points[0].y * scale);
  for (let i = 1; i < points.length - 1; i++) {
    const midX = ((points[i].x + points[i + 1].x) / 2) * scale;
    const midY = ((points[i].y + points[i + 1].y) / 2) * scale;
    ctx.quadraticCurveTo(points[i].x * scale, points[i].y * scale, midX, midY);
  }
  const last = points[points.length - 1];
  ctx.lineTo(last.x * scale, last.y * scale);
  ctx.stroke();
  ctx.restore();
}

function hasVisibleInk(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || canvas.width === 0 || canvas.height === 0) return false;
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 3; i < data.length; i += 16) {
    if (data[i] > 8) return true;
  }
  return false;
}

async function loadEditableImage(
  primaryUrl: string,
  fallbackUrl?: string | null
): Promise<HTMLImageElement> {
  const candidates: string[] = [];

  const cachedPrimary = await getCachedMediaObjectUrl(primaryUrl, false);
  if (cachedPrimary) candidates.push(cachedPrimary);

  if (fallbackUrl) {
    const cachedFallback = await getCachedMediaObjectUrl(fallbackUrl, false);
    if (cachedFallback) candidates.push(cachedFallback);
    candidates.push(resolveWebMediaUrl(fallbackUrl));
  }

  const resolvedPrimary = resolveWebMediaUrl(primaryUrl);
  if (resolvedPrimary && !candidates.includes(resolvedPrimary)) {
    candidates.push(resolvedPrimary);
  }

  for (const candidate of candidates) {
    try {
      if (candidate.startsWith('blob:') || candidate.startsWith('data:')) {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Blob image load failed'));
          el.src = candidate;
        });
        return img;
      }

      const res = await fetch(candidate, { mode: 'cors' });
      if (!res.ok) continue;
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Fetched image decode failed'));
          el.src = objUrl;
        });
        return img;
      } finally {
        URL.revokeObjectURL(objUrl);
      }
    } catch {
      // Try next candidate
    }
  }

  throw new Error('Could not load existing drawing for editing.');
}

export const DrawingCanvasModal: React.FC<DrawingCanvasModalProps> = ({
  isOpen,
  onClose,
  onSaveDrawing,
  initialImageUrl = null,
  initialFallbackUrl = null,
  mode = 'create',
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement>(null);
  const strokesCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const activePointerIdRef = useRef<number | null>(null);
  const livePointsRef = useRef<Point[]>([]);
  const isDrawingRef = useRef(false);
  const logicalSizeRef = useRef<{ width: number; height: number; dpr: number }>({
    width: 900,
    height: 600,
    dpr: 1,
  });

  const historyRef = useRef<ImageData[]>([]);
  const redoRef = useRef<ImageData[]>([]);

  const [tool, setTool] = useState<DrawTool>('pen');
  const [color, setColor] = useState('#111827');
  const [lineWidth, setLineWidth] = useState(4);
  const [backgroundHex, setBackgroundHex] = useState('#FFFFFF');
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const syncHistoryFlags = useCallback(() => {
    setCanUndo(historyRef.current.length > 1);
    setCanRedo(redoRef.current.length > 0);
  }, []);

  const ensureOffscreenCanvases = useCallback((pixelW: number, pixelH: number) => {
    if (!strokesCanvasRef.current) {
      strokesCanvasRef.current = document.createElement('canvas');
    }
    if (!scratchCanvasRef.current) {
      scratchCanvasRef.current = document.createElement('canvas');
    }
    const strokes = strokesCanvasRef.current;
    const scratch = scratchCanvasRef.current;

    if (strokes.width !== pixelW || strokes.height !== pixelH) {
      let prevCopy: HTMLCanvasElement | null = null;
      if (strokes.width > 0 && strokes.height > 0) {
        prevCopy = document.createElement('canvas');
        prevCopy.width = strokes.width;
        prevCopy.height = strokes.height;
        prevCopy.getContext('2d')?.drawImage(strokes, 0, 0);
      }
      strokes.width = pixelW;
      strokes.height = pixelH;
      if (prevCopy) {
        strokes.getContext('2d')?.drawImage(prevCopy, 0, 0, pixelW, pixelH);
      }
    }
    if (scratch.width !== pixelW || scratch.height !== pixelH) {
      scratch.width = pixelW;
      scratch.height = pixelH;
    }
  }, []);

  const renderComposite = useCallback(
    (liveStyle?: StrokeStyle) => {
      const display = displayCanvasRef.current;
      const strokes = strokesCanvasRef.current;
      if (!display || !strokes) return;
      const ctx = display.getContext('2d');
      if (!ctx) return;

      const { width, height, dpr } = logicalSizeRef.current;
      const pixelW = display.width;
      const pixelH = display.height;

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, pixelW, pixelH);
      ctx.fillStyle = backgroundHex;
      ctx.fillRect(0, 0, pixelW, pixelH);

      if (isDrawingRef.current && liveStyle && livePointsRef.current.length > 0) {
        const scratch = scratchCanvasRef.current;
        if (scratch) {
          const sCtx = scratch.getContext('2d');
          if (sCtx) {
            sCtx.setTransform(1, 0, 0, 1, 0, 0);
            sCtx.clearRect(0, 0, pixelW, pixelH);
            sCtx.drawImage(strokes, 0, 0);

            if (liveStyle.tool === 'eraser') {
              drawSmoothStroke(sCtx, livePointsRef.current, liveStyle, dpr);
              ctx.drawImage(scratch, 0, 0);
            } else {
              ctx.drawImage(strokes, 0, 0);
              drawSmoothStroke(ctx, livePointsRef.current, liveStyle, dpr);
            }
          }
        }
      } else {
        ctx.drawImage(strokes, 0, 0);
      }
      ctx.restore();
      void width;
      void height;
    },
    [backgroundHex]
  );

  const pushSnapshot = useCallback(() => {
    const strokes = strokesCanvasRef.current;
    if (!strokes || strokes.width === 0 || strokes.height === 0) return;
    const sCtx = strokes.getContext('2d', { willReadFrequently: true });
    if (!sCtx) return;
    const snap = sCtx.getImageData(0, 0, strokes.width, strokes.height);
    historyRef.current = [...historyRef.current.slice(-(MAX_HISTORY - 1)), snap];
    redoRef.current = [];
    syncHistoryFlags();
  }, [syncHistoryFlags]);

  // Initialize / resize canvas to fit container crisply with DPR
  useEffect(() => {
    if (!isOpen) return;
    setSaveError(null);
    setBackgroundHex('#FFFFFF');

    const updateCanvasDimensions = (isInitialMount: boolean) => {
      const container = containerRef.current;
      const display = displayCanvasRef.current;
      if (!container || !display) return;

      const rect = container.getBoundingClientRect();
      const padX = window.innerWidth >= 640 ? 32 : 12;
      const padY = window.innerWidth >= 640 ? 32 : 12;
      const availW = Math.max(260, Math.floor(rect.width - padX));
      const availH = Math.max(240, Math.floor(rect.height - padY));

      const logicalW = Math.min(1120, availW);
      const logicalH = Math.min(760, availH);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pixelW = Math.max(1, Math.round(logicalW * dpr));
      const pixelH = Math.max(1, Math.round(logicalH * dpr));

      logicalSizeRef.current = { width: logicalW, height: logicalH, dpr };
      display.style.width = `${logicalW}px`;
      display.style.height = `${logicalH}px`;

      if (isInitialMount) {
        strokesCanvasRef.current = document.createElement('canvas');
        strokesCanvasRef.current.width = pixelW;
        strokesCanvasRef.current.height = pixelH;
        scratchCanvasRef.current = document.createElement('canvas');
        scratchCanvasRef.current.width = pixelW;
        scratchCanvasRef.current.height = pixelH;
      } else {
        ensureOffscreenCanvases(pixelW, pixelH);
      }

      if (display.width !== pixelW || display.height !== pixelH) {
        display.width = pixelW;
        display.height = pixelH;
      }

      if (isInitialMount) {
        const sCtx = strokesCanvasRef.current?.getContext('2d', { willReadFrequently: true });
        if (sCtx) {
          historyRef.current = [sCtx.getImageData(0, 0, pixelW, pixelH)];
          redoRef.current = [];
          syncHistoryFlags();
        }
      }
      renderComposite();
    };

    updateCanvasDimensions(true);

    let cancelled = false;
    if (initialImageUrl) {
      setLoadingInitial(true);
      loadEditableImage(initialImageUrl, initialFallbackUrl)
        .then((img) => {
          if (cancelled) return;
          const strokes = strokesCanvasRef.current;
          const sCtx = strokes?.getContext('2d', { willReadFrequently: true });
          if (!strokes || !sCtx) return;

          const scale = Math.min(
            strokes.width / (img.naturalWidth || img.width || 1),
            strokes.height / (img.naturalHeight || img.height || 1)
          );
          const drawW = Math.round((img.naturalWidth || img.width) * scale);
          const drawH = Math.round((img.naturalHeight || img.height) * scale);
          const offsetX = Math.floor((strokes.width - drawW) / 2);
          const offsetY = Math.floor((strokes.height - drawH) / 2);

          sCtx.clearRect(0, 0, strokes.width, strokes.height);
          sCtx.drawImage(img, offsetX, offsetY, drawW, drawH);

          historyRef.current = [sCtx.getImageData(0, 0, strokes.width, strokes.height)];
          redoRef.current = [];
          syncHistoryFlags();
          renderComposite();
        })
        .catch((err) => {
          if (!cancelled) {
            setSaveError(err?.message || 'Unable to load existing drawing for editing.');
          }
        })
        .finally(() => {
          if (!cancelled) setLoadingInitial(false);
        });
    }

    const observer =
      typeof ResizeObserver !== 'undefined' && containerRef.current
        ? new ResizeObserver(() => {
            if (!isDrawingRef.current) {
              updateCanvasDimensions(false);
            }
          })
        : null;
    if (observer && containerRef.current) {
      observer.observe(containerRef.current);
    }

    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [
    isOpen,
    initialImageUrl,
    initialFallbackUrl,
    ensureOffscreenCanvases,
    renderComposite,
    syncHistoryFlags,
  ]);

  // Re-composite whenever background color changes
  useEffect(() => {
    if (isOpen) {
      renderComposite();
    }
  }, [isOpen, backgroundHex, renderComposite]);

  // Prevent browser touch scrolling / pinch gestures inside Android WebViews
  useEffect(() => {
    if (!isOpen) return;
    const canvas = displayCanvasRef.current;
    if (!canvas) return;
    const preventTouch = (ev: TouchEvent) => {
      if (ev.cancelable) ev.preventDefault();
    };
    canvas.addEventListener('touchstart', preventTouch, { passive: false });
    canvas.addEventListener('touchmove', preventTouch, { passive: false });
    return () => {
      canvas.removeEventListener('touchstart', preventTouch);
      canvas.removeEventListener('touchmove', preventTouch);
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const getPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const canvas = displayCanvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const { width, height } = logicalSizeRef.current;
    return {
      x: Math.max(0, Math.min(width, ((e.clientX - rect.left) / Math.max(1, rect.width)) * width)),
      y: Math.max(0, Math.min(height, ((e.clientY - rect.top) / Math.max(1, rect.height)) * height)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (loadingInitial || saving) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (activePointerIdRef.current !== null && activePointerIdRef.current !== e.pointerId) {
      return;
    }

    const canvas = displayCanvasRef.current;
    if (!canvas) return;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic/unsupported pointer capture
    }

    activePointerIdRef.current = e.pointerId;
    isDrawingRef.current = true;
    setSaveError(null);
    const pt = getPoint(e);
    livePointsRef.current = [pt];
    renderComposite({ tool, color, lineWidth });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || activePointerIdRef.current !== e.pointerId) return;
    const pt = getPoint(e);
    const pts = livePointsRef.current;
    const last = pts[pts.length - 1];
    if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.75) {
      return;
    }
    pts.push(pt);
    renderComposite({ tool, color, lineWidth });
  };

  const finishStroke = (e?: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    if (e && activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
      return;
    }

    const canvas = displayCanvasRef.current;
    if (canvas && activePointerIdRef.current !== null) {
      try {
        if (canvas.hasPointerCapture(activePointerIdRef.current)) {
          canvas.releasePointerCapture(activePointerIdRef.current);
        }
      } catch {
        // Ignore
      }
    }

    isDrawingRef.current = false;
    activePointerIdRef.current = null;

    const strokes = strokesCanvasRef.current;
    const sCtx = strokes?.getContext('2d');
    if (strokes && sCtx && livePointsRef.current.length > 0) {
      drawSmoothStroke(sCtx, livePointsRef.current, { tool, color, lineWidth }, logicalSizeRef.current.dpr);
      pushSnapshot();
    }
    livePointsRef.current = [];
    renderComposite();
  };

  const handleUndo = () => {
    if (historyRef.current.length <= 1) return;
    const strokes = strokesCanvasRef.current;
    const sCtx = strokes?.getContext('2d');
    if (!strokes || !sCtx) return;

    const current = historyRef.current[historyRef.current.length - 1];
    const previous = historyRef.current[historyRef.current.length - 2];
    if (
      previous.width === strokes.width &&
      previous.height === strokes.height
    ) {
      sCtx.putImageData(previous, 0, 0);
    } else {
      const tmp = document.createElement('canvas');
      tmp.width = previous.width;
      tmp.height = previous.height;
      tmp.getContext('2d')?.putImageData(previous, 0, 0);
      sCtx.clearRect(0, 0, strokes.width, strokes.height);
      sCtx.drawImage(tmp, 0, 0, strokes.width, strokes.height);
    }
    historyRef.current = historyRef.current.slice(0, -1);
    redoRef.current = [...redoRef.current, current];
    syncHistoryFlags();
    renderComposite();
  };

  const handleRedo = () => {
    if (redoRef.current.length === 0) return;
    const strokes = strokesCanvasRef.current;
    const sCtx = strokes?.getContext('2d');
    if (!strokes || !sCtx) return;

    const next = redoRef.current[redoRef.current.length - 1];
    if (next.width === strokes.width && next.height === strokes.height) {
      sCtx.putImageData(next, 0, 0);
    } else {
      const tmp = document.createElement('canvas');
      tmp.width = next.width;
      tmp.height = next.height;
      tmp.getContext('2d')?.putImageData(next, 0, 0);
      sCtx.clearRect(0, 0, strokes.width, strokes.height);
      sCtx.drawImage(tmp, 0, 0, strokes.width, strokes.height);
    }
    redoRef.current = redoRef.current.slice(0, -1);
    historyRef.current = [...historyRef.current, next];
    syncHistoryFlags();
    renderComposite();
  };

  const handleClear = () => {
    const strokes = strokesCanvasRef.current;
    const sCtx = strokes?.getContext('2d');
    if (!strokes || !sCtx) return;
    sCtx.clearRect(0, 0, strokes.width, strokes.height);
    pushSnapshot();
    renderComposite();
    setSaveError(null);
  };

  const handleSave = async () => {
    const strokes = strokesCanvasRef.current;
    if (!strokes || saving || loadingInitial) return;
    setSaveError(null);

    if (!hasVisibleInk(strokes)) {
      setSaveError('Draw something on the canvas before saving.');
      return;
    }

    setSaving(true);
    try {
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = strokes.width;
      exportCanvas.height = strokes.height;
      const eCtx = exportCanvas.getContext('2d');
      if (!eCtx) throw new Error('Unable to prepare drawing export.');

      eCtx.fillStyle = backgroundHex;
      eCtx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
      eCtx.drawImage(strokes, 0, 0);

      const dataUrl = exportCanvas.toDataURL('image/png');
      if (!dataUrl || dataUrl.length < 100) {
        throw new Error('Generated drawing image was empty.');
      }

      await onSaveDrawing(dataUrl);
      onClose();
    } catch (err: any) {
      setSaveError(err?.message || 'Failed to save drawing. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const isCustomColor = !INK_COLORS.includes(color.toUpperCase()) && !INK_COLORS.includes(color);

  return (
    <div className="fixed inset-0 h-[100dvh] z-50 bg-slate-950/85 backdrop-blur-xs flex flex-col select-none">
      {/* Top Bar */}
      <div className="flex items-center justify-between px-3 sm:px-4 py-2.5 sm:py-3 bg-white dark:bg-[#1C1E26] border-b border-slate-200 dark:border-slate-800 shrink-0">
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <button
            type="button"
            onClick={onClose}
            aria-label="Cancel drawing"
            title="Cancel"
            className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <h2 className="font-display font-semibold text-sm sm:text-base truncate">
              {mode === 'edit' ? 'Edit drawing' : 'Drawing pad'}
            </h2>
          </div>
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleUndo}
            disabled={!canUndo || loadingInitial}
            title="Undo"
            aria-label="Undo"
            className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={!canRedo || loadingInitial}
            title="Redo"
            aria-label="Redo"
            className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35"
          >
            <Redo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleClear}
            disabled={loadingInitial}
            title="Clear canvas"
            aria-label="Clear canvas"
            className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-red-600 dark:text-red-400 disabled:opacity-35"
          >
            <Trash2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="hidden sm:inline-flex px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || loadingInitial}
            className="ml-1 px-3.5 sm:px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs sm:text-sm font-semibold flex items-center gap-1.5 disabled:opacity-60"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
            <span>{saving ? 'Saving...' : mode === 'edit' ? 'Save changes' : 'Save'}</span>
          </button>
        </div>
      </div>

      {saveError && (
        <div className="bg-red-50 dark:bg-red-950/90 border-b border-red-200 dark:border-red-900 px-4 py-2 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2 shrink-0">
          <span>{saveError}</span>
          <button type="button" onClick={() => setSaveError(null)} aria-label="Dismiss error">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Canvas Area */}
      <div
        ref={containerRef}
        className="flex-1 min-h-0 flex items-center justify-center p-1.5 sm:p-4 overflow-hidden relative"
        style={{ touchAction: 'none' }}
      >
        <canvas
          ref={displayCanvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          onLostPointerCapture={() => finishStroke()}
          style={{ touchAction: 'none', userSelect: 'none' }}
          className="rounded-xl sm:rounded-2xl bg-white shadow-2xl border border-slate-300 dark:border-slate-700 touch-none cursor-crosshair block"
        />
        {loadingInitial && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-950/45 text-white text-xs font-medium gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading drawing...
          </div>
        )}
      </div>

      {/* Bottom Tool Controls */}
      <div className="bg-white dark:bg-[#1C1E26] border-t border-slate-200 dark:border-slate-800 px-2.5 sm:px-4 py-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] flex flex-wrap items-center justify-center gap-2 sm:gap-3.5 shrink-0">
        {/* Drawing Tools */}
        <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
          <button
            type="button"
            onClick={() => setTool('pen')}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 ${
              tool === 'pen'
                ? 'bg-white dark:bg-slate-700 shadow-xs text-purple-700 dark:text-purple-300'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <Pen className="w-3.5 h-3.5" />
            Pen
          </button>
          <button
            type="button"
            onClick={() => setTool('pencil')}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 ${
              tool === 'pencil'
                ? 'bg-white dark:bg-slate-700 shadow-xs text-purple-700 dark:text-purple-300'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <Pencil className="w-3.5 h-3.5" />
            Pencil
          </button>
          <button
            type="button"
            onClick={() => setTool('highlighter')}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 ${
              tool === 'highlighter'
                ? 'bg-white dark:bg-slate-700 shadow-xs text-purple-700 dark:text-purple-300'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <Highlighter className="w-3.5 h-3.5" />
            Highlighter
          </button>
          <button
            type="button"
            onClick={() => setTool('eraser')}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 ${
              tool === 'eraser'
                ? 'bg-white dark:bg-slate-700 shadow-xs text-purple-700 dark:text-purple-300'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <Eraser className="w-3.5 h-3.5" />
            Eraser
          </button>
        </div>

        {/* Brush Sizes */}
        <div className="flex items-center gap-1 sm:gap-1.5">
          {SIZE_PRESETS.map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => setLineWidth(w)}
              aria-label={`Stroke size ${w}px`}
              title={`Size ${w}px`}
              className={`w-7 h-7 sm:w-8 sm:h-8 rounded-full flex items-center justify-center border ${
                lineWidth === w
                  ? 'border-orange-500 bg-orange-50 dark:bg-orange-950/40'
                  : 'border-transparent hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <span
                className="rounded-full bg-slate-800 dark:bg-slate-200"
                style={{ width: Math.min(w + 2, 18), height: Math.min(w + 2, 18) }}
              />
            </button>
          ))}
          <input
            type="range"
            min={1}
            max={32}
            value={lineWidth}
            onChange={(e) => setLineWidth(Number(e.target.value) || 4)}
            aria-label="Adjust brush size"
            className="w-16 sm:w-20 accent-orange-500 cursor-pointer"
          />
          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums w-8">
            {lineWidth}px
          </span>
        </div>

        {/* Ink Colours + Custom Picker */}
        <div className="flex items-center gap-1.5 flex-wrap justify-center">
          {INK_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => {
                setColor(c);
                if (tool === 'eraser') setTool('pen');
              }}
              aria-label={`Select color ${c}`}
              className={`w-6 h-6 sm:w-7 sm:h-7 rounded-full border transition-transform hover:scale-110 ${
                color.toLowerCase() === c.toLowerCase() && tool !== 'eraser'
                  ? 'ring-2 ring-orange-500 border-white'
                  : 'border-slate-300 dark:border-slate-600'
              }`}
              style={{ backgroundColor: c }}
            />
          ))}

          <label
            title="Custom colour"
            aria-label="Custom colour picker"
            className={`relative w-6 h-6 sm:w-7 sm:h-7 rounded-full border cursor-pointer flex items-center justify-center overflow-hidden transition-transform hover:scale-110 ${
              isCustomColor && tool !== 'eraser'
                ? 'ring-2 ring-orange-500 border-white'
                : 'border-slate-300 dark:border-slate-600'
            }`}
            style={{
              background: isCustomColor
                ? color
                : 'conic-gradient(red, yellow, lime, aqua, blue, magenta, red)',
            }}
          >
            <Palette className="w-3.5 h-3.5 text-white drop-shadow" />
            <input
              type="color"
              value={color}
              onChange={(e) => {
                setColor(e.target.value);
                if (tool === 'eraser') setTool('pen');
              }}
              className="sr-only"
            />
          </label>
        </div>

        {/* Canvas Background */}
        <div className="flex items-center gap-1 border-l border-slate-200 dark:border-slate-700 pl-2">
          <span className="text-[11px] text-slate-500 dark:text-slate-400 hidden md:inline">
            Canvas:
          </span>
          {BG_OPTIONS.map((bg) => (
            <button
              key={bg.id}
              type="button"
              onClick={() => setBackgroundHex(bg.hex)}
              title={`${bg.label} background`}
              className={`px-2 py-1 rounded-lg border text-[11px] font-medium flex items-center gap-1 ${
                backgroundHex === bg.hex
                  ? 'border-orange-500 text-orange-600 dark:text-orange-400 bg-orange-50 dark:bg-orange-950/30'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              <span
                className="w-3 h-3 rounded-full border border-slate-300"
                style={{ backgroundColor: bg.hex }}
              />
              <span className="hidden sm:inline">{bg.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
