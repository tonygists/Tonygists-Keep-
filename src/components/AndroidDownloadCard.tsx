import React, { useEffect, useState } from 'react';
import { CheckCircle2, Download, Smartphone, Star } from 'lucide-react';

interface ApkReleaseInfo {
  appName: string;
  version: string;
  versionCode: number;
  fileSize: number;
  releaseDate: string;
  releaseNotes: string;
  sourceType: 'url' | 'upload';
  downloadUrl: string;
  buttonText: string;
  isActive: boolean;
  filename: string;
}

interface AndroidDownloadCardProps {
  onOpenAdminApk?: () => void;
  userEmail?: string;
}

export const AndroidDownloadCard: React.FC<AndroidDownloadCardProps> = ({
  onOpenAdminApk,
  userEmail,
}) => {
  const [release, setRelease] = useState<ApkReleaseInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [showInstructions, setShowInstructions] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/public/apk')
      .then((r) => r.json())
      .then((data) => {
        if (!active) return;
        if (data.release && data.release.isActive) {
          setRelease(data.release);
        } else {
          setRelease(null);
        }
      })
      .catch(() => {
        if (active) setRelease(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (loading || !release) {
    return null;
  }

  const formatBytes = (bytes: number) => {
    if (!bytes || bytes === 0) return '14.8 MB';
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const handleDownload = () => {
    window.location.href = '/api/download/apk';
  };

  const features = [
    'Create and manage notes easily.',
    'Save text, images, drawings, and audio notes.',
    'Organize notes with labels and colours.',
    'Create shopping lists and checklists.',
    'Set reminders for important activities.',
    'Pin important notes for quick access.',
    'Access your notes across supported devices.',
    'Synchronize your notes through your Tonygists Keep account.',
  ];

  return (
    <section className="my-8 max-w-5xl w-full mx-auto px-4 sm:px-0">
      <div className="rounded-3xl bg-white dark:bg-[#1C1E26] border border-orange-200 dark:border-orange-950/60 shadow-xl overflow-hidden p-6 sm:p-10 space-y-8">
        {/* Top Header Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
          <div className="lg:col-span-8 space-y-4">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-orange-100 dark:bg-orange-950/60 text-orange-700 dark:text-orange-300 text-xs font-semibold">
              <Smartphone className="w-4 h-4" />
              Tonygists Keep Official Android App · v{release.version}
            </div>
            <h2 className="font-display text-2xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white leading-tight">
              Take Your Notes Anywhere with Tonygists Keep
            </h2>
            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
              Keep your important thoughts, ideas, reminders, shopping lists, and personal notes always within reach with Tonygists Keep for Android.
            </p>
            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
              Download the Tonygists Keep Android app and enjoy a convenient way to create, organize, and manage your notes directly from your smartphone.
            </p>
            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
              With your Tonygists Keep account, you can access your notes across your Android device and the Tonygists Keep website. Your changes are automatically saved and synchronized through your account, keeping your information available wherever you sign in.
            </p>
          </div>

          <div className="lg:col-span-4 flex flex-col items-center justify-center p-6 rounded-2xl bg-orange-50/60 dark:bg-orange-950/20 border border-orange-100 dark:border-orange-900/40 text-center space-y-4">
            <img
              src="/assets/aistudio/Screenshot_20261113-102604_174223c0.jpg"
              alt="Tonygists Keep"
              referrerPolicy="no-referrer"
              className="w-20 h-20 rounded-2xl object-cover shadow-md border border-white dark:border-slate-800"
            />
            <div className="space-y-1">
              <h3 className="font-display font-bold text-base text-slate-900 dark:text-white">
                {release.appName}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Version {release.version} · {formatBytes(release.fileSize)}
              </p>
            </div>
            <button
              type="button"
              onClick={handleDownload}
              className="w-full py-3 px-6 rounded-2xl bg-orange-500 hover:bg-orange-600 active:scale-95 text-white font-semibold text-sm shadow-lg shadow-orange-500/25 flex items-center justify-center gap-2 transition"
            >
              <Download className="w-4 h-4" />
              <span>{release.buttonText || 'Download Tonygists Keep for Android'}</span>
            </button>
            {onOpenAdminApk && (
              <button
                type="button"
                onClick={onOpenAdminApk}
                className="w-full py-2.5 px-4 rounded-2xl bg-amber-500 hover:bg-amber-600 active:scale-95 text-white font-semibold text-xs flex items-center justify-center gap-2 transition shadow"
              >
                <Smartphone className="w-4 h-4" />
                <span>Upload / Manage APK (Admin)</span>
              </button>
            )}
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Released {release.releaseDate || 'Recent'}
            </p>
          </div>
        </div>

        {/* Features Grid */}
        <div className="space-y-4 pt-6 border-t border-slate-100 dark:border-slate-800">
          <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white">
            Features to highlight:
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {features.map((feat, idx) => (
              <div key={idx} className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-200">
                <CheckCircle2 className="w-4 h-4 text-orange-500 shrink-0 mt-0.5" />
                <span>{feat}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Supporting text & Installation instructions toggle */}
        <div className="space-y-4 pt-6 border-t border-slate-100 dark:border-slate-800">
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            Get the Android app and enjoy your notes on the go. Sign in with the same Tonygists Keep account you use on the website to access your synchronized notes.
          </p>

          <div>
            <button
              type="button"
              onClick={() => setShowInstructions((v: boolean) => !v)}
              className="text-xs font-semibold text-orange-600 dark:text-orange-400 hover:underline flex items-center gap-1.5"
            >
              <Star className="w-3.5 h-3.5" />
              {showInstructions ? 'Hide installation instructions' : 'View step-by-step installation instructions'}
            </button>

            {showInstructions && (
              <ol className="mt-3 space-y-2 text-xs sm:text-sm text-slate-700 dark:text-slate-300 list-decimal pl-5 bg-slate-50 dark:bg-[#14161D] p-5 rounded-2xl border border-slate-200 dark:border-slate-800">
                <li>Tap the Download button to download the APK.</li>
                <li>Open the downloaded APK file on your Android device.</li>
                <li>If Android asks for permission, allow installation from this source in your device settings.</li>
                <li>Return to the downloaded APK and tap Install.</li>
                <li>Open Tonygists Keep after installation.</li>
                <li>Sign in using your existing Tonygists Keep account or create a new account.</li>
                <li>Your available synchronized notes will appear automatically.</li>
              </ol>
            )}
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400 italic">
            For safety, Android may require you to authorize your browser or file manager to install applications from outside Google Play. Only install APK files obtained from the official Tonygists Keep download section.
          </p>
        </div>

        {/* Closing */}
        <div className="text-center pt-4 border-t border-slate-100 dark:border-slate-800">
          <p className="font-display font-semibold text-sm text-slate-800 dark:text-slate-200">
            Your notes. Your ideas. Always within reach.
          </p>
        </div>
      </div>
    </section>
  );
};
