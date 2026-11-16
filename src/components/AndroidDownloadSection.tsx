import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  ShieldAlert,
  Smartphone,
} from 'lucide-react';
import { api } from '../lib/api';
import type { PublicAndroidAppConfig } from '../types';

interface AndroidDownloadSectionProps {
  refreshKey?: number;
}

function formatApkSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const FEATURES_LIST = [
  'Create and manage notes easily.',
  'Save text, images, drawings, and audio notes.',
  'Organize notes with labels and colours.',
  'Create shopping lists and checklists.',
  'Set reminders for important activities.',
  'Pin important notes for quick access.',
  'Access your notes across supported devices.',
  'Synchronize your notes through your Tonygists Keep account.',
];

const INSTALL_STEPS = [
  'Tap the Download button to download the APK.',
  'Open the downloaded APK file on your Android device.',
  'If Android asks for permission, allow installation from this source in your device settings.',
  'Return to the downloaded APK and tap Install.',
  'Open Tonygists Keep after installation.',
  'Sign in using your existing Tonygists Keep account or create a new account.',
  'Your available synchronized notes will appear automatically.',
];

export const AndroidDownloadSection: React.FC<AndroidDownloadSectionProps> = ({
  refreshKey = 0,
}) => {
  const [config, setConfig] = useState<PublicAndroidAppConfig | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [installOpen, setInstallOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .getPublicAndroidApp()
      .then((res) => {
        if (!cancelled) {
          setConfig(res.active && res.config ? res.config : null);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setConfig(null);
          setLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  // Hide cleanly if not configured or deactivated by admin
  if (!loaded || !config) return null;

  const sizeLabel = formatApkSize(config.fileSizeBytes);

  return (
    <section
      aria-label="Tonygists Keep for Android Download"
      className="w-full rounded-2xl bg-white dark:bg-[#1C1E26] border border-orange-200/80 dark:border-orange-900/40 shadow-sm p-5 sm:p-7 space-y-5 overflow-hidden"
    >
      {/* Balanced Horizontal Layout on Desktop, Vertical Stack on Mobile */}
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-6">
        <div className="flex-1 min-w-0 space-y-4">
          <div className="flex items-start gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-orange-50 dark:bg-orange-950/50 border border-orange-200 dark:border-orange-800/60 text-orange-600 dark:text-orange-400 flex items-center justify-center shrink-0">
              <Smartphone className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-orange-600 dark:text-orange-400">
                  {config.appName} for Android
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  v{config.appVersion}
                  {sizeLabel ? ` · ${sizeLabel}` : ''}
                  {config.releaseDate ? ` · ${config.releaseDate}` : ''}
                </span>
              </div>
              <h2 className="font-display text-xl sm:text-2xl font-bold text-slate-900 dark:text-white leading-snug mt-1">
                Take Your Notes Anywhere with Tonygists Keep
              </h2>
            </div>
          </div>

          <div className="space-y-2.5 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            <p>
              Keep your important thoughts, ideas, reminders, shopping lists, and personal notes always within reach with Tonygists Keep for Android.
            </p>
            <p>
              Download the Tonygists Keep Android app and enjoy a convenient way to create, organize, and manage your notes directly from your smartphone.
            </p>
            <p>
              With your Tonygists Keep account, you can access your notes across your Android device and the Tonygists Keep website. Your changes are automatically saved and synchronized through your account, keeping your information available wherever you sign in.
            </p>
          </div>

          {/* Highlighted Features Grid */}
          <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 pt-1">
            {FEATURES_LIST.map((feat) => (
              <li
                key={feat}
                className="flex items-start gap-2 text-xs sm:text-sm text-slate-700 dark:text-slate-200"
              >
                <CheckCircle2 className="w-4 h-4 text-orange-500 shrink-0 mt-0.5" />
                <span>{feat}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Download Action Card Column */}
        <div className="w-full lg:w-80 shrink-0 rounded-2xl bg-[#FFF9F5] dark:bg-[#171920] border border-orange-200/80 dark:border-slate-800 p-4 sm:p-5 space-y-3.5">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
            <span className="font-semibold text-slate-900 dark:text-white">
              {config.appName} Android APK
            </span>
            <span className="font-mono tabular-nums">
              v{config.appVersion}
              {sizeLabel ? ` · ${sizeLabel}` : ''}
            </span>
          </div>

          <a
            href={config.downloadEndpoint}
            download
            className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-orange-500 hover:bg-orange-600 active:scale-[0.99] text-white font-display font-semibold text-sm shadow-sm shadow-orange-500/25 transition text-center"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span className="break-words">{config.buttonText || 'Download Tonygists Keep for Android'}</span>
          </a>

          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
            Get the Android app and enjoy your notes on the go. Sign in with the same Tonygists Keep account you use on the website to access your synchronized notes.
          </p>

          <div className="pt-1 flex flex-wrap items-center gap-3 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setInstallOpen((v) => !v)}
              className="inline-flex items-center gap-1 text-orange-600 dark:text-orange-400 hover:underline"
            >
              <span>Installation instructions</span>
              {installOpen ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>

            {config.releaseNotes && (
              <button
                type="button"
                onClick={() => setNotesOpen((v) => !v)}
                className="inline-flex items-center gap-1 text-purple-700 dark:text-purple-300 hover:underline"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Release notes</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Expandable Release Notes */}
      {notesOpen && config.releaseNotes && (
        <div className="rounded-xl bg-slate-50 dark:bg-[#14161D] border border-slate-200 dark:border-slate-800 p-4 space-y-1.5">
          <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
            What&apos;s new in v{config.appVersion}
          </div>
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 whitespace-pre-wrap leading-relaxed">
            {config.releaseNotes}
          </p>
        </div>
      )}

      {/* Expandable Installation Instructions (Exact 5.2 wording) */}
      {installOpen && (
        <div className="rounded-xl bg-slate-50 dark:bg-[#14161D] border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-3">
          <h3 className="font-display font-semibold text-sm text-slate-900 dark:text-white">
            Android Installation Guide
          </h3>
          <ol className="list-decimal pl-5 space-y-1.5 text-xs sm:text-sm text-slate-700 dark:text-slate-300">
            {INSTALL_STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>

          <div className="rounded-lg bg-orange-50 dark:bg-orange-950/30 border border-orange-200/80 dark:border-orange-900/50 p-3 flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300">
            <ShieldAlert className="w-4 h-4 text-orange-600 dark:text-orange-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p>
                For safety, Android may require you to authorize your browser or file manager to install applications from outside Google Play.
              </p>
              <p className="font-medium">
                Only install APK files obtained from the official Tonygists Keep download section.
              </p>
            </div>
          </div>

          <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            Your notes. Your ideas. Always within reach.
          </p>
        </div>
      )}
    </section>
  );
};
