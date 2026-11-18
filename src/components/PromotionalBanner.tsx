import React, { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Download,
  Mic,
  PenTool,
  Share2,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { api } from '../lib/api';
import type { HomepagePromotion } from '../types';

interface PromotionalBannerProps {
  previewData?: Partial<HomepagePromotion> | null;
  onRefreshNeeded?: () => void;
  className?: string;
  refreshKey?: number;
}

const DEFAULT_PROMO: HomepagePromotion = {
  id: 'active',
  title: 'DOWNLOAD TONY GISTS KEEP ANDROID APP TODAY!',
  description:
    'Take TonyGists with you everywhere. Enjoy a better and more convenient mobile experience.',
  buttonText: 'DOWNLOAD NOW',
  downloadUrl: 'https://appstore.tonygists.name.ng/app/keep',
  bannerImageUrl: '',
  badgeText: 'OFFICIAL ANDROID APP',
  isActive: true,
  clicksCount: 0,
  updatedAt: 0,
};

export const PromotionalBanner: React.FC<PromotionalBannerProps> = ({
  previewData,
  className = '',
  refreshKey = 0,
}) => {
  const [promo, setPromo] = useState<HomepagePromotion>(DEFAULT_PROMO);
  const [explicitlyDisabled, setExplicitlyDisabled] = useState(false);

  useEffect(() => {
    if (previewData) {
      setExplicitlyDisabled(false);
      return;
    }
    let cancelled = false;
    api
      .getPublicPromotion()
      .then((res) => {
        if (cancelled) return;
        const resolvedConfig = res.promotion || res.config || null;
        if (res.active === false && res.config && res.config.isActive === false) {
          setExplicitlyDisabled(true);
          setPromo(res.config);
        } else if (resolvedConfig) {
          setExplicitlyDisabled(false);
          setPromo(resolvedConfig);
        }
      })
      .catch(() => {
        // Keep DEFAULT_PROMO visible if backend is temporarily unreachable
        if (!cancelled) {
          setExplicitlyDisabled(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [previewData, refreshKey]);

  const activeData: HomepagePromotion = previewData
    ? {
        id: 'preview',
        title: previewData.title || DEFAULT_PROMO.title,
        description: previewData.description || DEFAULT_PROMO.description,
        buttonText: previewData.buttonText || DEFAULT_PROMO.buttonText,
        downloadUrl: previewData.downloadUrl || DEFAULT_PROMO.downloadUrl,
        bannerImageUrl: previewData.bannerImageUrl || '',
        badgeText: previewData.badgeText || DEFAULT_PROMO.badgeText,
        isActive: previewData.isActive !== false,
        clicksCount: previewData.clicksCount || 0,
        updatedAt: Date.now(),
      }
    : promo;

  if (!previewData && explicitlyDisabled) return null;

  const rawUrl = (activeData.downloadUrl || '').trim();
  const targetDownloadUrl = /^https?:\/\//i.test(rawUrl)
    ? rawUrl
    : DEFAULT_PROMO.downloadUrl;

  const trackPromoClick = () => {
    if (previewData) return;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        navigator.sendBeacon('/api/promotions/click');
        return;
      }
      fetch('/api/promotions/click', { method: 'POST', keepalive: true }).catch(() => {});
    } catch {
      // Non-blocking analytics failure must never block navigation
    }
  };

  const handleBannerClick = (e: React.MouseEvent) => {
    // Let native <a> links and <button> elements handle their own navigation without double-opening
    if ((e.target as HTMLElement).closest('button, a')) return;
    trackPromoClick();
    window.open(targetDownloadUrl, '_blank', 'noopener,noreferrer');
  };

  return (
    <aside
      aria-label="TonyGists Keep Android App Promotion"
      onClick={handleBannerClick}
      className={`group relative w-full overflow-hidden rounded-3xl border border-amber-500/30 bg-gradient-to-br from-[#070B14] via-[#0D1527] to-[#04070F] text-white shadow-2xl transition-all duration-300 hover:border-amber-400/50 hover:shadow-amber-500/10 cursor-pointer ${className}`}
    >
      {/* Decorative Gold & Navy Ambient Background Orbs */}
      <div
        className="pointer-events-none absolute -top-24 -left-24 h-72 w-72 rounded-full bg-amber-500/10 blur-3xl transition-opacity duration-500 group-hover:bg-amber-500/20"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute -bottom-24 -right-24 h-80 w-80 rounded-full bg-blue-600/15 blur-3xl transition-opacity duration-500 group-hover:bg-blue-600/25"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-amber-400/5 via-transparent to-transparent"
        aria-hidden="true"
      />

      <div className="relative z-10 grid grid-cols-1 items-center gap-8 p-6 sm:p-8 lg:grid-cols-12 lg:gap-10">
        {/* Left Column: Promotion Copy & CTA */}
        <div className="space-y-5 lg:col-span-7">
          {/* Badge & Rating Line */}
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="font-poppins inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-gradient-to-r from-amber-500/20 to-amber-600/10 px-3.5 py-1 text-xs font-bold tracking-wider text-amber-300 uppercase shadow-xs">
              <Sparkles className="h-3.5 w-3.5 text-amber-400" />
              {activeData.badgeText || 'OFFICIAL ANDROID APP'}
            </span>
            <span className="font-montserrat inline-flex items-center gap-1 text-xs font-medium text-slate-300">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              Direct &amp; Verified APK Download
            </span>
          </div>

          {/* Headline */}
          <h2 className="font-poppins text-2xl font-black tracking-tight text-white sm:text-3xl lg:text-4xl leading-[1.15]">
            <span className="bg-gradient-to-r from-white via-slate-100 to-amber-200 bg-clip-text text-transparent">
              {activeData.title}
            </span>
          </h2>

          {/* Description */}
          <p className="font-montserrat text-sm leading-relaxed text-slate-300 sm:text-base max-w-xl">
            {activeData.description}
          </p>

          {/* Feature Highlights Grid */}
          <div className="grid grid-cols-2 gap-2.5 pt-1 text-xs sm:text-sm text-slate-200 font-montserrat">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-amber-400 shrink-0" />
              <span>Real-Time Cloud Sync</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-amber-400 shrink-0" />
              <span>Voice Memos &amp; Audio</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-amber-400 shrink-0" />
              <span>Drawing Canvas &amp; Lists</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-amber-400 shrink-0" />
              <span>Offline Cache Protection</span>
            </div>
          </div>

          {/* Download CTA Button & Security Note */}
          <div className="pt-2 flex flex-col sm:flex-row sm:items-center gap-4">
            <a
              href={targetDownloadUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.stopPropagation();
                trackPromoClick();
              }}
              className="font-poppins group/btn relative z-20 inline-flex items-center justify-center gap-3 rounded-2xl bg-gradient-to-r from-amber-400 via-amber-500 to-yellow-500 px-7 py-4 text-sm font-black tracking-wide text-slate-950 shadow-xl shadow-amber-500/25 transition-all duration-200 hover:from-amber-300 hover:to-yellow-400 hover:shadow-amber-400/40 hover:scale-[1.02] active:scale-[0.98] cursor-pointer touch-manipulation"
            >
              <Download className="h-5 w-5 transition-transform duration-200 group-hover/btn:-translate-y-0.5" />
              <span>{activeData.buttonText || 'DOWNLOAD NOW'}</span>
              <ArrowUpRight className="h-4 w-4 text-slate-900 transition-transform duration-200 group-hover/btn:translate-x-0.5 group-hover/btn:-translate-y-0.5" />
            </a>

            <div className="text-xs text-slate-400 font-montserrat space-y-0.5">
              <div className="font-semibold text-slate-200">
                100% Free · No Ads · Seamless Sign-In
              </div>
              <div className="text-slate-400">
                Compatible with Android 8.0 and above
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Promotional Graphic / Android Smartphone Mockup */}
        <div className="lg:col-span-5 flex justify-center items-center">
          <a
            href={targetDownloadUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              e.stopPropagation();
              trackPromoClick();
            }}
            aria-label={`${activeData.buttonText || 'DOWNLOAD NOW'} - ${activeData.title}`}
            className="relative z-20 flex justify-center items-center w-full cursor-pointer touch-manipulation focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded-3xl"
          >
            {activeData.bannerImageUrl ? (
              <div className="relative w-full max-w-sm rounded-2xl overflow-hidden border border-amber-500/30 shadow-2xl bg-slate-950/60 group-hover:border-amber-400/60 transition">
                <img
                  src={activeData.bannerImageUrl}
                  alt={activeData.title}
                  className="w-full h-auto object-cover max-h-80 sm:max-h-96"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent pointer-events-none" />
              </div>
            ) : (
              /* Professional Android Smartphone Mockup */
              <div className="relative w-64 sm:w-72 select-none py-2 transition-transform duration-300 group-hover:scale-[1.02]">
                {/* Gold Glow Behind Device */}
                <div className="pointer-events-none absolute -inset-2 rounded-[42px] bg-gradient-to-tr from-amber-500/25 via-blue-500/20 to-amber-300/25 blur-xl opacity-75 group-hover:opacity-100 transition-opacity" />

                {/* Smartphone Outer Titanium Frame */}
                <div className="relative rounded-[40px] border-[4px] border-amber-500/40 bg-[#0B0F19] p-2.5 shadow-2xl shadow-black ring-1 ring-white/10">
                {/* Smartphone Screen Enclosure */}
                <div className="relative h-[380px] sm:h-[400px] w-full overflow-hidden rounded-[32px] bg-[#121622] border border-slate-800 flex flex-col justify-between">
                  {/* Status Bar */}
                  <div className="flex items-center justify-between px-5 pt-3 pb-1 text-[10px] font-mono font-medium text-slate-400 z-10">
                    <span>9:41</span>
                    {/* Punch-hole Camera */}
                    <div className="h-3 w-3 rounded-full bg-black ring-1 ring-slate-800" />
                    <div className="flex items-center gap-1">
                      <span>5G</span>
                      <div className="h-2 w-3 rounded-xs border border-slate-400" />
                    </div>
                  </div>

                  {/* App Header Inside Phone */}
                  <div className="px-4 py-2 border-b border-slate-800/80 flex items-center justify-between bg-[#151B2B]">
                    <div className="flex items-center gap-2">
                      <img
                        src="/assets/aistudio/Screenshot_20261113-102604_174223c0.jpg"
                        alt="Keep Icon"
                        className="h-6 w-6 rounded-lg object-cover shadow-xs"
                      />
                      <span className="font-poppins font-bold text-xs text-white">
                        Tonygists Keep
                      </span>
                    </div>
                    <span className="font-poppins text-[10px] font-bold text-amber-400 bg-amber-400/10 px-2 py-0.5 rounded-full border border-amber-400/30">
                      LIVE
                    </span>
                  </div>

                  {/* Scrollable Screen Note Cards */}
                  <div className="flex-1 p-3 space-y-2.5 overflow-hidden">
                    {/* Note Card 1 */}
                    <div className="rounded-xl border border-amber-500/30 bg-gradient-to-br from-[#1C2333] to-[#161B28] p-3 shadow-md">
                      <div className="flex items-center justify-between text-[11px] font-bold text-amber-300">
                        <span>Project Milestones</span>
                        <Share2 className="h-3 w-3 text-slate-400" />
                      </div>
                      <p className="mt-1 text-[10px] text-slate-300 leading-snug">
                        Real-time note synchronization with web companion active.
                      </p>
                      <div className="mt-2 flex items-center gap-1.5 text-[9px] text-amber-400/90 font-medium">
                        <CheckCircle2 className="h-3 w-3 text-amber-400" />
                        <span>All changes synced</span>
                      </div>
                    </div>

                    {/* Note Card 2 */}
                    <div className="rounded-xl border border-purple-500/25 bg-gradient-to-br from-[#1B1A2C] to-[#141423] p-3 shadow-md">
                      <div className="flex items-center justify-between text-[11px] font-bold text-purple-300">
                        <span>Audio Memo &amp; Checklist</span>
                        <Mic className="h-3 w-3 text-purple-400" />
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <div className="h-1 flex-1 rounded-full bg-purple-900/50 overflow-hidden">
                          <div className="h-full w-2/3 bg-purple-400" />
                        </div>
                        <span className="text-[9px] font-mono text-purple-300">
                          01:24
                        </span>
                      </div>
                    </div>

                    {/* Note Card 3 - Drawing Preview */}
                    <div className="rounded-xl border border-blue-500/25 bg-gradient-to-br from-[#152033] to-[#101726] p-2.5 shadow-md flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <PenTool className="h-3.5 w-3.5 text-blue-400" />
                        <span className="text-[10px] font-semibold text-slate-200">
                          Handwritten Sketch
                        </span>
                      </div>
                      <span className="text-[9px] text-slate-400">Canvas</span>
                    </div>
                  </div>

                  {/* App Bottom Floating Bar & Android Gesture Bar */}
                  <div className="p-3 bg-gradient-to-t from-[#0B0F19] to-transparent pt-0">
                    <div className="flex items-center justify-between rounded-xl bg-slate-900/90 border border-slate-700/60 px-3 py-2 text-[10px] text-slate-300">
                      <span>Take a note...</span>
                      <div className="h-5 w-5 rounded-lg bg-amber-500 text-slate-950 flex items-center justify-center font-bold">
                        +
                      </div>
                    </div>
                    {/* Android Gesture Bar */}
                    <div className="mx-auto mt-2 h-1 w-20 rounded-full bg-slate-600" />
                  </div>
                </div>
              </div>
            </div>
            )}
          </a>
        </div>
      </div>
    </aside>
  );
};
