import React, { useEffect, useState } from 'react';
import { ImageOff, Loader2, Mic, RotateCw } from 'lucide-react';
import { getCachedMediaObjectUrl, resolveWebMediaUrl } from '../lib/mediaCache';

interface ResilientMediaImageProps {
  uri: string;
  alt: string;
  className?: string;
  thumb?: boolean;
  loading?: 'lazy' | 'eager';
  onClick?: () => void;
  onLoad?: () => void;
}

export const ResilientMediaImage: React.FC<ResilientMediaImageProps> = ({
  uri,
  alt,
  className = '',
  thumb = false,
  loading,
  onClick,
  onLoad,
}) => {
  const [src, setSrc] = useState(() => resolveWebMediaUrl(uri, { thumb }));
  const [triedFallback, setTriedFallback] = useState(false);
  const [triedCache, setTriedCache] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setSrc(resolveWebMediaUrl(uri, { thumb }));
    setTriedFallback(false);
    setTriedCache(false);
    setLoaded(false);
    setFailed(false);
  }, [uri, thumb]);

  useEffect(() => {
    return () => {
      if (src.startsWith('blob:')) URL.revokeObjectURL(src);
    };
  }, [src]);

  const handleError = async () => {
    // If thumbnail failed (e.g., Android-uploaded image without a WebP thumb), fall back to full resolution
    if (thumb && !triedFallback) {
      setTriedFallback(true);
      setSrc(resolveWebMediaUrl(uri, { thumb: false }));
      return;
    }

    if (!triedCache) {
      setTriedCache(true);
      const cached =
        (await getCachedMediaObjectUrl(uri, thumb)) ||
        (thumb ? await getCachedMediaObjectUrl(uri, false) : null);
      if (cached) {
        setSrc(cached);
        setLoaded(true);
        return;
      }
    }
    setFailed(true);
  };

  const handleManualRetry = (e: React.MouseEvent) => {
    e.stopPropagation();
    setTriedFallback(false);
    setTriedCache(false);
    setLoaded(false);
    setFailed(false);
    const base = resolveWebMediaUrl(uri, { thumb });
    const sep = base.includes('?') ? '&' : '?';
    setSrc(`${base}${sep}_retry=${Date.now()}`);
  };

  if (failed) {
    return (
      <div className="w-full h-full min-h-[112px] flex flex-col items-center justify-center gap-2 p-3 bg-slate-100 dark:bg-slate-800/70 text-slate-500 dark:text-slate-400 text-xs text-center">
        <ImageOff className="w-5 h-5" />
        <span>Image failed to load</span>
        <button
          type="button"
          onClick={handleManualRetry}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-700 border border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-200 font-medium hover:bg-slate-50 dark:hover:bg-slate-600"
        >
          <RotateCw className="w-3 h-3" />
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="relative w-full h-full">
      {!loaded && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-100/80 dark:bg-slate-800/60 animate-pulse pointer-events-none">
          <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
        </div>
      )}
      <img
        src={src}
        alt={alt}
        loading={loading}
        referrerPolicy="no-referrer"
        onClick={onClick}
        onLoad={() => {
          setLoaded(true);
          onLoad?.();
        }}
        onError={handleError}
        className={className}
      />
    </div>
  );
};

interface ResilientMediaAudioProps {
  uri: string;
  className?: string;
}

export const ResilientMediaAudio: React.FC<ResilientMediaAudioProps> = ({
  uri,
  className = 'w-full h-9',
}) => {
  const [src, setSrc] = useState(() => resolveWebMediaUrl(uri));
  const [triedCache, setTriedCache] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setSrc(resolveWebMediaUrl(uri));
    setTriedCache(false);
    setFailed(false);
  }, [uri]);

  useEffect(() => {
    return () => {
      if (src.startsWith('blob:')) URL.revokeObjectURL(src);
    };
  }, [src]);

  const handleError = async () => {
    if (!triedCache) {
      setTriedCache(true);
      const cached = await getCachedMediaObjectUrl(uri);
      if (cached) {
        setSrc(cached);
        return;
      }
    }
    setFailed(true);
  };

  if (failed) {
    return (
      <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 py-1">
        <Mic className="w-3.5 h-3.5 shrink-0" />
        <span>Audio unavailable offline</span>
        <button
          type="button"
          onClick={() => {
            setTriedCache(false);
            setFailed(false);
            const base = resolveWebMediaUrl(uri);
            const sep = base.includes('?') ? '&' : '?';
            setSrc(`${base}${sep}_retry=${Date.now()}`);
          }}
          className="text-orange-600 dark:text-orange-400 hover:underline font-medium"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <audio
      controls
      preload="metadata"
      src={src}
      onError={handleError}
      className={className}
    />
  );
};
