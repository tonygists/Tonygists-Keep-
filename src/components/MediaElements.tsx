import React, { useEffect, useState } from 'react';
import { ImageOff, Mic } from 'lucide-react';
import { getCachedMediaObjectUrl, resolveWebMediaUrl } from '../lib/mediaCache';

interface ResilientMediaImageProps {
  uri: string;
  alt: string;
  className?: string;
  loading?: 'lazy' | 'eager';
  onClick?: () => void;
  onLoad?: () => void;
}

export const ResilientMediaImage: React.FC<ResilientMediaImageProps> = ({
  uri,
  alt,
  className = '',
  loading,
  onClick,
  onLoad,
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
      <div className="w-full h-full min-h-[96px] flex flex-col items-center justify-center gap-1.5 p-3 bg-slate-100 dark:bg-slate-800/70 text-slate-500 dark:text-slate-400 text-xs text-center">
        <ImageOff className="w-5 h-5" />
        <span>Image unavailable offline</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading={loading}
      referrerPolicy="no-referrer"
      onClick={onClick}
      onLoad={onLoad}
      onError={handleError}
      className={className}
    />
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
