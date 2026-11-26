import React, { useEffect, useRef, useState } from 'react';
import { Check, FileAudio, Mic, Pause, Play, Square, Trash2, X } from 'lucide-react';
import { inferAudioMimeType } from '../lib/api';

interface AudioRecorderModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaveAudio: (blob: Blob, durationSec: number, mimeType: string, filename?: string) => Promise<void> | void;
}

function drawRoundedBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export const AudioRecorderModal: React.FC<AudioRecorderModalProps> = ({
  isOpen,
  onClose,
  onSaveAudio,
}) => {
  const [status, setStatus] = useState<'idle' | 'recording' | 'paused' | 'stopped'>('idle');
  const [durationSec, setDurationSec] = useState(0);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [selectedFilename, setSelectedFilename] = useState<string | undefined>(undefined);
  const [mimeType, setMimeType] = useState('audio/webm');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) {
      cleanupMedia();
      setStatus('idle');
      setDurationSec(0);
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      setAudioUrl(null);
      setAudioBlob(null);
      setSelectedFilename(undefined);
      setError(null);
      setSaving(false);
    }
    return () => cleanupMedia();
  }, [isOpen]);

  const cleanupMedia = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (animRef.current) {
      cancelAnimationFrame(animRef.current);
      animRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // Ignore
      }
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
  };

  if (!isOpen) return null;

  const startRecording = async () => {
    setError(null);
    setSelectedFilename(undefined);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Audio recording is not supported in this browser. You can attach an existing audio file below.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
      const chosenType =
        preferredTypes.find((t) => {
          try {
            return MediaRecorder.isTypeSupported(t);
          } catch {
            return false;
          }
        }) || '';

      let recorder: MediaRecorder;
      try {
        recorder = chosenType
          ? new MediaRecorder(stream, { mimeType: chosenType })
          : new MediaRecorder(stream);
      } catch {
        recorder = new MediaRecorder(stream);
      }

      const resolvedMime = (recorder.mimeType || chosenType || 'audio/webm').split(';')[0];
      setMimeType(resolvedMime);
      recorderRef.current = recorder;
      chunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onerror = () => {
        setError('Recording encountered an audio capture error. Please try again.');
        cleanupMedia();
        setStatus('idle');
      };

      recorder.onstop = () => {
        if (timerRef.current) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        if (animRef.current) {
          cancelAnimationFrame(animRef.current);
          animRef.current = null;
        }
        stream.getTracks().forEach((t) => t.stop());

        const blob = new Blob(chunksRef.current, { type: resolvedMime });
        if (blob.size === 0) {
          setError('No audio data was captured. Please check microphone permissions and try again.');
          setStatus('idle');
          return;
        }
        if (audioUrl) URL.revokeObjectURL(audioUrl);
        setAudioBlob(blob);
        setAudioUrl(URL.createObjectURL(blob));
        setStatus('stopped');
      };

      recorder.start(250);
      setStatus('recording');
      setDurationSec(0);

      timerRef.current = window.setInterval(() => {
        setDurationSec((s) => s + 1);
      }, 1000);

      // Web Audio API live waveform (graceful fallback if unavailable)
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        source.connect(analyser);

        const dataArray = new Uint8Array(analyser.frequencyBinCount);
        const draw = () => {
          const canvas = canvasRef.current;
          if (!canvas) return;
          const cctx = canvas.getContext('2d');
          if (!cctx) return;

          analyser.getByteFrequencyData(dataArray);
          cctx.clearRect(0, 0, canvas.width, canvas.height);

          const barCount = 24;
          const barWidth = canvas.width / barCount;
          for (let i = 0; i < barCount; i++) {
            const val = dataArray[i] || 4;
            const height = Math.max(4, (val / 255) * (canvas.height - 8));
            const x = i * barWidth + 2;
            const y = (canvas.height - height) / 2;
            cctx.fillStyle = '#F97316';
            drawRoundedBar(cctx, x, y, Math.max(2, barWidth - 4), height, 3);
            cctx.fill();
          }
          animRef.current = requestAnimationFrame(draw);
        };
        draw();
      }
    } catch (err: any) {
      cleanupMedia();
      setError(
        err?.message ||
          'Microphone permission denied or unavailable on this device. You can still attach an audio file.'
      );
    }
  };

  const handleFileChosen = (files: FileList | File[] | null) => {
    const file = files?.[0];
    if (!file) return;
    setError(null);
    if (file.size === 0) {
      setError('Selected audio file is empty.');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setError('Audio file exceeds the 20 MB upload limit.');
      return;
    }
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    const detectedMime = inferAudioMimeType(file.name, file.type);
    setMimeType(detectedMime);
    setSelectedFilename(file.name);
    setAudioBlob(file);
    setAudioUrl(URL.createObjectURL(file));
    setStatus('stopped');
  };

  const pauseRecording = () => {
    if (recorderRef.current && recorderRef.current.state === 'recording') {
      recorderRef.current.pause();
      setStatus('paused');
      if (timerRef.current) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
    }
  };

  const resumeRecording = () => {
    if (recorderRef.current && recorderRef.current.state === 'paused') {
      recorderRef.current.resume();
      setStatus('recording');
      timerRef.current = window.setInterval(() => {
        setDurationSec((s) => s + 1);
      }, 1000);
    }
  };

  const stopRecording = () => {
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      if (rec.state === 'recording') {
        try {
          rec.requestData();
        } catch {
          // Ignore if requestData is unsupported
        }
      }
      rec.stop();
    }
  };

  const handleDiscard = () => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(null);
    setAudioBlob(null);
    setSelectedFilename(undefined);
    setDurationSec(0);
    setError(null);
    setStatus('idle');
  };

  const handleSave = async () => {
    if (!audioBlob || saving) return;
    setError(null);
    setSaving(true);
    try {
      await onSaveAudio(audioBlob, durationSec, mimeType, selectedFilename);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to upload and attach audio to note.');
    } finally {
      setSaving(false);
    }
  };

  const formatDuration = (sec: number) => {
    const m = Math.floor(sec / 60)
      .toString()
      .padStart(2, '0');
    const s = (sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/55 backdrop-blur-xs">
      <div className="w-full max-w-md max-h-[92dvh] overflow-y-auto rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl p-4 sm:p-6 space-y-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display font-semibold text-lg truncate">Audio note</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close recorder"
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && (
          <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 p-3 text-xs sm:text-sm text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="rounded-2xl bg-slate-50 dark:bg-[#14161D] border border-slate-200 dark:border-slate-800 p-4 sm:p-5 flex flex-col items-center gap-4">
          <div className="font-mono text-3xl font-semibold tabular-nums text-slate-900 dark:text-white">
            {selectedFilename ? 'Audio file' : formatDuration(durationSec)}
          </div>

          {selectedFilename && (
            <div className="text-xs font-medium text-slate-600 dark:text-slate-300 truncate max-w-full">
              {selectedFilename}
            </div>
          )}

          {!selectedFilename && (
            <canvas
              ref={canvasRef}
              width={320}
              height={64}
              className="w-full h-16 rounded-lg"
            />
          )}

          <p className="text-xs font-medium text-slate-500 dark:text-slate-400 text-center">
            {status === 'idle' && 'Record live with your microphone or choose an audio file'}
            {status === 'recording' && 'Recording in progress...'}
            {status === 'paused' && 'Recording paused'}
            {status === 'stopped' && 'Audio ready to preview or save to note'}
          </p>

          {audioUrl && status === 'stopped' && (
            <audio controls src={audioUrl} className="w-full" />
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*,.mp3,.m4a,.wav,.ogg,.aac,.flac,.opus,.webm,.3gp,.amr"
          className="hidden"
          onChange={(e) => {
            const picked = Array.from(e.target.files || []);
            e.target.value = '';
            handleFileChosen(picked);
          }}
        />

        <div className="flex flex-wrap items-center justify-center gap-2.5 sm:gap-3">
          {status === 'idle' && (
            <>
              <button
                type="button"
                onClick={startRecording}
                className="px-5 py-2.5 rounded-full bg-orange-500 hover:bg-orange-600 text-white text-sm font-semibold flex items-center gap-2 shadow-lg"
              >
                <Mic className="w-4 h-4" />
                Start recording
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-4 py-2.5 rounded-full border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium flex items-center gap-2"
              >
                <FileAudio className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                Attach audio file
              </button>
            </>
          )}

          {status === 'recording' && (
            <>
              <button
                type="button"
                onClick={pauseRecording}
                className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 font-semibold text-sm flex items-center gap-2"
              >
                <Pause className="w-4 h-4" />
                Pause
              </button>
              <button
                type="button"
                onClick={stopRecording}
                className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-semibold text-sm flex items-center gap-2"
              >
                <Square className="w-4 h-4 fill-current" />
                Stop
              </button>
            </>
          )}

          {status === 'paused' && (
            <>
              <button
                type="button"
                onClick={resumeRecording}
                className="px-4 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold text-sm flex items-center gap-2"
              >
                <Play className="w-4 h-4 fill-current" />
                Resume
              </button>
              <button
                type="button"
                onClick={stopRecording}
                className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-semibold text-sm flex items-center gap-2"
              >
                <Square className="w-4 h-4 fill-current" />
                Stop
              </button>
            </>
          )}

          {status === 'stopped' && (
            <>
              <button
                type="button"
                onClick={handleDiscard}
                disabled={saving}
                className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium flex items-center gap-2 disabled:opacity-50"
              >
                <Trash2 className="w-4 h-4 text-red-500" />
                Discard
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="px-5 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold text-sm flex items-center gap-2 disabled:opacity-60"
              >
                <Check className="w-4 h-4" />
                {saving ? 'Uploading...' : 'Save audio to note'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
