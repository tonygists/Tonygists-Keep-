import React, { useEffect, useRef, useState } from 'react';
import { Check, Mic, Pause, Play, Square, Trash2, X } from 'lucide-react';

interface AudioRecorderModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaveAudio: (blob: Blob, durationSec: number, mimeType: string) => Promise<void> | void;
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

  useEffect(() => {
    if (!isOpen) {
      cleanupMedia();
      setStatus('idle');
      setDurationSec(0);
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      setAudioUrl(null);
      setAudioBlob(null);
      setError(null);
    }
    return () => cleanupMedia();
  }, [isOpen]);

  const cleanupMedia = () => {
    if (timerRef.current) window.clearInterval(timerRef.current);
    if (animRef.current) cancelAnimationFrame(animRef.current);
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
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
      const chosenType =
        preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || 'audio/webm';
      setMimeType(chosenType.split(';')[0]);

      const recorder = new MediaRecorder(stream, { mimeType: chosenType });
      recorderRef.current = recorder;
      chunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: chosenType.split(';')[0] });
        setAudioBlob(blob);
        const url = URL.createObjectURL(blob);
        setAudioUrl(url);
        setStatus('stopped');
        if (timerRef.current) window.clearInterval(timerRef.current);
        if (animRef.current) cancelAnimationFrame(animRef.current);
        stream.getTracks().forEach((t) => t.stop());
      };

      recorder.start(250);
      setStatus('recording');
      setDurationSec(0);

      timerRef.current = window.setInterval(() => {
        setDurationSec((s) => s + 1);
      }, 1000);

      // Web Audio API live waveform
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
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
          cctx.beginPath();
          cctx.roundRect(x, y, barWidth - 4, height, 3);
          cctx.fill();
        }
        animRef.current = requestAnimationFrame(draw);
      };
      draw();
    } catch (err: any) {
      setError(
        err?.message ||
          'Microphone permission denied or unavailable on this device.'
      );
    }
  };

  const pauseRecording = () => {
    if (recorderRef.current && recorderRef.current.state === 'recording') {
      recorderRef.current.pause();
      setStatus('paused');
      if (timerRef.current) window.clearInterval(timerRef.current);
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
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
  };

  const handleDiscard = () => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(null);
    setAudioBlob(null);
    setDurationSec(0);
    setStatus('idle');
  };

  const handleSave = async () => {
    if (!audioBlob) return;
    setSaving(true);
    try {
      await onSaveAudio(audioBlob, durationSec, mimeType);
      onClose();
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
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl p-6 space-y-5">
        <div className="flex items-center justify-between">
          <h2 className="font-display font-semibold text-lg">Audio recording</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close recorder"
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && (
          <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 p-3 text-sm text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="rounded-2xl bg-slate-50 dark:bg-[#14161D] border border-slate-200 dark:border-slate-800 p-5 flex flex-col items-center gap-4">
          <div className="font-mono text-3xl font-semibold tabular-nums text-slate-900 dark:text-white">
            {formatDuration(durationSec)}
          </div>

          <canvas
            ref={canvasRef}
            width={320}
            height={64}
            className="w-full h-16 rounded-lg"
          />

          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {status === 'idle' && 'Tap the microphone button to start recording'}
            {status === 'recording' && 'Recording in progress...'}
            {status === 'paused' && 'Recording paused'}
            {status === 'stopped' && 'Recording ready to preview or save'}
          </p>

          {audioUrl && status === 'stopped' && (
            <audio controls src={audioUrl} className="w-full" />
          )}
        </div>

        <div className="flex items-center justify-center gap-3">
          {status === 'idle' && (
            <button
              type="button"
              onClick={startRecording}
              className="px-6 py-3 rounded-full bg-orange-500 hover:bg-orange-600 text-white font-semibold flex items-center gap-2 shadow-lg"
            >
              <Mic className="w-5 h-5" />
              Start recording
            </button>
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
                className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium flex items-center gap-2"
              >
                <Trash2 className="w-4 h-4 text-red-500" />
                Re-record
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="px-5 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold text-sm flex items-center gap-2 disabled:opacity-60"
              >
                <Check className="w-4 h-4" />
                {saving ? 'Uploading...' : 'Attach to note'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
