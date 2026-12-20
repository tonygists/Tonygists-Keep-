import React from 'react';
import { CheckSquare, Lock, RefreshCw, Smartphone } from 'lucide-react';
import { AndroidDownloadSection } from './AndroidDownloadSection';
import { PromotionalBanner } from './PromotionalBanner';

interface SignInViewProps {
  onSignIn: () => void;
  isSigningIn: boolean;
  error: string | null;
  androidRefreshKey?: number;
  onOpenAbout?: () => void;
  pendingRouteNotice?: string | null;
  logoutNotice?: { kind: 'info' | 'warning'; message: string } | null;
}

export const SignInView: React.FC<SignInViewProps> = ({
  onSignIn,
  isSigningIn,
  error,
  androidRefreshKey = 0,
  onOpenAbout,
  pendingRouteNotice = null,
  logoutNotice = null,
}) => {
  return (
    <div className="min-h-screen flex flex-col justify-between bg-[#F8F9FA] dark:bg-[#121318] text-slate-900 dark:text-slate-100 px-4 py-6 sm:px-8 sm:py-8">
      <header className="max-w-5xl w-full mx-auto flex flex-wrap items-center justify-between gap-2">
        <a
          href="https://keep.tonygists.name.ng/"
          aria-label="Tonygists Keep Homepage"
          title="Go to Tonygists Keep Homepage"
          className="flex items-center gap-3 min-w-0 rounded-xl px-1 py-0.5 -ml-1 hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 transition-opacity"
        >
          <img
            src="/assets/aistudio/Screenshot_20261113-102604_174223c0.jpg"
            alt="Tonygists Keep Logo"
            referrerPolicy="no-referrer"
            className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl object-cover shadow-sm shrink-0"
          />
          <span className="font-display text-lg sm:text-xl font-bold tracking-tight whitespace-nowrap truncate">
            Tonygists Keep
          </span>
        </a>
        <div className="flex items-center gap-3">
          {onOpenAbout && (
            <button
              type="button"
              onClick={onOpenAbout}
              className="text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-orange-600 dark:hover:text-orange-400 px-2.5 py-1.5 rounded-lg hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
            >
              About Tonygists Keep
            </button>
          )}
          <span className="text-xs font-medium text-slate-500 dark:text-slate-400 hidden sm:inline">
            Android &amp; Web Cloud Companion
          </span>
        </div>
      </header>

      <main className="max-w-5xl w-full mx-auto my-8 sm:my-10 space-y-8 sm:space-y-10">
        {/* Main Hero / Sign-In Banner */}
        <section className="space-y-5 max-w-3xl">
          {logoutNotice && (
            <div
              role="status"
              className={`rounded-xl border px-4 py-3 text-xs sm:text-sm font-medium ${
                logoutNotice.kind === 'warning'
                  ? 'border-amber-300/80 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
                  : 'border-emerald-300/80 dark:border-emerald-800/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200'
              }`}
            >
              {logoutNotice.message}
            </div>
          )}

          {pendingRouteNotice && (
            <div className="rounded-xl border border-amber-300/80 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 text-xs sm:text-sm text-amber-900 dark:text-amber-200 font-medium">
              {pendingRouteNotice}
            </div>
          )}

          <h1 className="font-display text-2xl sm:text-4xl lg:text-5xl font-bold tracking-tight text-slate-900 dark:text-white leading-tight [text-wrap:balance]">
            Your Tonygists Keep notes, synced in real time across Android and the web.
          </h1>
          <p className="text-sm sm:text-lg text-slate-600 dark:text-slate-300 max-w-2xl leading-relaxed">
            Sign in with the same Google account you use on the Tonygists Keep Android app. Every note, checklist, drawing, voice memo, label, and reminder stays synchronized automatically.
          </p>

          <div className="pt-1 flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4">
            <button
              type="button"
              onClick={onSignIn}
              disabled={isSigningIn}
              className="gsi-material-button shadow-sm self-start"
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
        </section>

        {/* Dynamic Promotional Announcement Banner for TonyGists Keep Android App */}
        <PromotionalBanner />

        {/* Dynamic Android APK Download Section (Immediately below Hero, above Features) */}
        <AndroidDownloadSection refreshKey={androidRefreshKey} />

        {/* Main Features Card */}
        <section className="rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-800 p-5 sm:p-8 space-y-6 shadow-sm">
          <div className="flex items-center gap-4">
            <img
              src="/assets/aistudio/Screenshot_20261113-102604_174223c0.jpg"
              alt="Tonygists Keep Icon"
              referrerPolicy="no-referrer"
              className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl object-cover shadow-sm shrink-0"
            />
            <div className="min-w-0">
              <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                Built for fast capture
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                Unified cloud workspace with Tonygists Keep Android
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6 pt-3 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-start gap-3">
              <Smartphone className="w-5 h-5 text-orange-500 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  One account, two platforms
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Notes created on your Android phone appear automatically on the web and vice versa.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <RefreshCw className="w-5 h-5 text-purple-600 dark:text-purple-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Two-way cloud sync &amp; offline cache
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Automatic cloud saving with local offline caching and queued uploads when connectivity drops.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <CheckSquare className="w-5 h-5 text-orange-500 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Notes, checklists &amp; attachments
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Text notes, checklists, bullet lists, photos, canvas drawings, and audio memos.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Lock className="w-5 h-5 text-purple-600 dark:text-purple-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Secure User Data Isolation &amp; Cloud Synchronization
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Keep personal notes and attachments protected through user-specific access controls.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="max-w-5xl w-full mx-auto text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 dark:border-slate-800 pt-4">
        <span>Tonygists Keep · Tonygists Media and Tech Hub</span>
        <div className="flex items-center gap-4">
          {onOpenAbout && (
            <button
              type="button"
              onClick={onOpenAbout}
              className="hover:text-orange-600 dark:hover:text-orange-400 font-medium underline-offset-2 hover:underline"
            >
              About Tonygists Keep
            </button>
          )}
          <span>Cloud-synchronized notes, lists, and reminders</span>
        </div>
      </footer>
    </div>
  );
};
