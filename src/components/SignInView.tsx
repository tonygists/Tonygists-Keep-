import React from 'react';
import { CheckSquare, Lock, RefreshCw, Smartphone } from 'lucide-react';
import { AndroidDownloadCard } from './AndroidDownloadCard';

interface SignInViewProps {
  onSignIn: () => void;
  isSigningIn: boolean;
  error: string | null;
  onOpenAdminApk?: () => void;
  userEmail?: string;
}

export const SignInView: React.FC<SignInViewProps> = ({
  onSignIn,
  isSigningIn,
  error,
  onOpenAdminApk,
  userEmail,
}) => {
  return (
    <div className="min-h-screen flex flex-col justify-between bg-[#F8F9FA] dark:bg-[#121318] text-slate-900 dark:text-slate-100 px-4 py-8 sm:px-8">
      <header className="max-w-5xl w-full mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-3">
        <div className="flex items-center gap-3">
          <img
            src="/assets/aistudio/Screenshot_20261113-102604_174223c0.jpg"
            alt="Tonygists Keep Logo"
            referrerPolicy="no-referrer"
            className="w-10 h-10 rounded-xl object-cover shadow-sm"
          />
          <span className="font-display text-xl font-bold tracking-tight whitespace-nowrap">
            Tonygists Keep
          </span>
        </div>
        <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
          Android &amp; Web Cloud Companion
        </span>
      </header>

      <main className="max-w-5xl w-full mx-auto my-8 sm:my-12 space-y-12">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-7 space-y-6">
            <h1 className="font-display text-3xl sm:text-5xl font-bold tracking-tight text-slate-900 dark:text-white leading-tight [text-wrap:balance]">
              Your Tonygists Keep notes, synced in real time across Android and the web.
            </h1>
            <p className="text-base sm:text-lg text-slate-600 dark:text-slate-300 max-w-2xl leading-relaxed">
              Sign in with the same Google account you use on the Tonygists Keep Android app. Every note, checklist, drawing, voice memo, label, and reminder stays synchronized automatically.
            </p>

            <div className="pt-2 flex flex-col sm:flex-row sm:items-center gap-4">
              <button
                type="button"
                onClick={onSignIn}
                disabled={isSigningIn}
                className="gsi-material-button shadow-sm"
              >
                <div className="gsi-material-button-content-wrapper">
                  <div className="gsi-material-button-icon">
                    <svg
                      version="1.1"
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 48 48"
                      style={{ display: 'block' }}
                    >
                      <path
                        fill="#EA4335"
                        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                      />
                      <path
                        fill="#4285F4"
                        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                      />
                      <path
                        fill="#34A853"
                        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                      />
                      <path fill="none" d="M0 0h48v48H0z" />
                    </svg>
                  </div>
                  <span>{isSigningIn ? 'Signing in with Google...' : 'Sign in with Google'}</span>
                </div>
              </button>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                One Tonygists Keep account across phone, tablet, and desktop
              </span>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-700 dark:text-red-300"
              >
                {error}
              </div>
            )}
          </div>

          <div className="lg:col-span-5">
            <div className="rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-800 p-6 sm:p-8 space-y-6 shadow-sm">
              <div className="flex items-center gap-4">
                <img
                  src="/assets/aistudio/Screenshot_20261113-102604_174223c0.jpg"
                  alt="Tonygists Keep Icon"
                  referrerPolicy="no-referrer"
                  className="w-14 h-14 rounded-2xl object-cover shadow-sm"
                />
                <div>
                  <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                    Built for fast capture
                  </h2>
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    Unified cloud database with Tonygists Keep Android
                  </p>
                </div>
              </div>

              <div className="space-y-4 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-start gap-3">
                  <Smartphone className="w-5 h-5 text-orange-500 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      One account, two platforms
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Notes created on your Android phone appear instantly on the web and vice versa.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <RefreshCw className="w-5 h-5 text-purple-600 dark:text-purple-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Real-time cloud sync &amp; offline cache
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Automatic cloud saving with local offline caching when connectivity drops.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <CheckSquare className="w-5 h-5 text-orange-500 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      All 5 note formats
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Text notes, checklists, photos, canvas drawings, and audio memos.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <Lock className="w-5 h-5 text-purple-600 dark:text-purple-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Strict account isolation
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Protected by Firebase Authentication and Firestore user-ownership rules.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Android App Download Card placed immediately below hero/banner and before main features */}
        <AndroidDownloadCard onOpenAdminApk={onOpenAdminApk} userEmail={userEmail} />
      </main>

      <footer className="max-w-5xl w-full mx-auto text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 dark:border-slate-800 pt-4">
        <span>Tonygists Keep · Tony G Media and Tech Hub</span>
        <span>Cloud-synchronized notes, lists, and reminders</span>
      </footer>
    </div>
  );
};
