import React, { useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Flame,
  Globe,
  Share2,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import html2canvas from 'html2canvas';

interface PromoPosterModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const PromoPosterModal: React.FC<PromoPosterModalProps> = ({ isOpen, onClose }) => {
  const posterRef = useRef<HTMLDivElement>(null);
  const [downloading, setDownloading] = useState(false);
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const downloadUrl = 'https://appstore.tonygists.name.ng/app/keep';

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(downloadUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // Fallback
    }
  };

  const handleDownloadPosterImage = async () => {
    const el = posterRef.current;
    if (!el || downloading) return;
    setDownloading(true);
    try {
      // Temporarily scale up for high-res 1080x1350 export
      const canvas = await html2canvas(el, {
        scale: 2,
        useCORS: true,
        allowTaint: true,
        backgroundColor: '#070A12',
        logging: false,
        width: 1080,
        height: 1350,
      });
      const dataUrl = canvas.toDataURL('image/png', 1.0);
      const link = document.createElement('a');
      link.download = 'Tonygists-Keep-Android-App-Promo-Poster.png';
      link.href = dataUrl;
      link.click();
    } catch (err) {
      console.error('Failed to export poster image:', err);
    } finally {
      setDownloading(false);
    }
  };

  const handleWhatsAppShare = () => {
    const text = encodeURIComponent(
      `🔥 DOWNLOAD THE TONYGISTS KEEP ANDROID APP TODAY!\n\nTake TonyGists with you everywhere! Enjoy a smoother, more convenient mobile experience.\n\n📲 Download Now: ${downloadUrl}\n\nTonyGists Keep – Your Content, Your Space, Your Convenience!`
    );
    window.open(`https://api.whatsapp.com/send?text=${text}`, '_blank');
  };

  const handleFacebookShare = () => {
    const url = encodeURIComponent(downloadUrl);
    window.open(`https://www.facebook.com/sharer/sharer.php?u=${url}`, '_blank');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/80 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[96dvh] rounded-3xl bg-[#0B0F1A] border border-amber-500/30 shadow-2xl flex flex-col overflow-hidden text-slate-100"
      >
        {/* MODAL HEADER */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10 bg-[#070A12]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-amber-400 to-amber-600 text-slate-950 flex items-center justify-center shadow-lg shadow-amber-500/20 font-bold">
              <Sparkles className="w-5 h-5 fill-current" />
            </div>
            <div>
              <h2 className="font-display font-bold text-lg tracking-tight text-white flex items-center gap-2">
                Tonygists Keep Android App Promo Poster
              </h2>
              <p className="text-xs text-amber-400/90 font-medium">
                Portrait 1080 × 1350 Social Media Announcement Poster
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadPosterImage}
              disabled={downloading}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 text-xs font-bold shadow-lg shadow-amber-500/30 flex items-center gap-2 disabled:opacity-50 transition"
            >
              <Download className="w-4 h-4" />
              <span>{downloading ? 'Exporting HD...' : 'Download HD Poster (PNG)'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close poster preview"
              className="w-9 h-9 flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-white transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* POSTER PREVIEW SCROLLER */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-8 flex flex-col items-center justify-center bg-[#04060A]">
          <div className="w-full max-w-[540px] shadow-2xl rounded-2xl overflow-hidden border border-amber-500/20">
            {/* 1080x1350 Poster Root Container */}
            <div
              ref={posterRef}
              style={{ width: '1080px', height: '1350px' }}
              className="relative bg-gradient-to-b from-[#0B0F1A] via-[#070A12] to-[#030407] text-white flex flex-col justify-between p-16 select-none overflow-hidden origin-top-left transform scale-[0.45] sm:scale-[0.52] md:scale-[0.62] xl:scale-[0.72] transition-transform"
            >
              {/* Background Glows & Geometric Accents */}
              <div className="absolute top-0 right-0 w-[600px] h-[600px] bg-amber-500/10 rounded-full blur-[140px] pointer-events-none" />
              <div className="absolute bottom-0 left-0 w-[600px] h-[600px] bg-amber-600/10 rounded-full blur-[140px] pointer-events-none" />
              <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-amber-400/5 via-transparent to-transparent pointer-events-none" />

              {/* HEADER BADGE & BRAND */}
              <div className="relative z-10 flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-amber-500 via-amber-400 to-yellow-300 p-0.5 shadow-xl shadow-amber-500/30 flex items-center justify-center">
                    <div className="w-full h-full bg-[#0B0F1A] rounded-[14px] flex items-center justify-center">
                      <img
                        src="/assets/aistudio/Screenshot_20261113-102604_174223c0.jpg"
                        alt="Tonygists Keep"
                        className="w-10 h-10 rounded-lg object-cover shadow-md"
                      />
                    </div>
                  </div>
                  <div>
                    <h3 className="font-display font-extrabold text-3xl tracking-wider bg-gradient-to-r from-amber-200 via-amber-400 to-yellow-500 bg-clip-text text-transparent">
                      TONYGISTS KEEP
                    </h3>
                    <p className="text-amber-400/80 font-semibold text-sm tracking-widest uppercase">
                      Official Android App
                    </p>
                  </div>
                </div>

                <div className="px-6 py-2.5 rounded-full bg-amber-500/15 border border-amber-500/40 text-amber-300 font-bold text-sm uppercase tracking-widest flex items-center gap-2 shadow-lg shadow-amber-500/10">
                  <Flame className="w-4 h-4 text-amber-400 fill-current" />
                  <span>Now Available</span>
                </div>
              </div>

              {/* MAIN HERO CONTENT */}
              <div className="relative z-10 my-auto py-8 grid grid-cols-12 gap-8 items-center">
                {/* Text Column */}
                <div className="col-span-7 space-y-6">
                  <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-amber-400/10 border border-amber-400/30 text-amber-300 font-bold text-xs uppercase tracking-widest">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Mobile Excellence</span>
                  </div>

                  <h1 className="font-display font-black text-6xl leading-[1.08] tracking-tight text-white drop-shadow-md">
                    DOWNLOAD THE{' '}
                    <span className="bg-gradient-to-r from-amber-300 via-amber-400 to-yellow-500 bg-clip-text text-transparent">
                      TONYGISTS KEEP
                    </span>{' '}
                    ANDROID APP TODAY!
                  </h1>

                  <p className="text-slate-300 text-xl font-normal leading-relaxed max-w-xl">
                    Take TonyGists with you everywhere! Enjoy a smoother, more convenient mobile
                    experience and stay connected with TonyGists directly from your Android device.
                  </p>

                  <div className="pt-2 flex flex-col gap-4">
                    {/* CTA Button */}
                    <div className="inline-flex items-center gap-4 px-10 py-5 rounded-2xl bg-gradient-to-r from-amber-500 via-amber-400 to-yellow-500 text-slate-950 font-black text-2xl tracking-wide shadow-2xl shadow-amber-500/40 transform hover:scale-105 transition">
                      <div className="w-9 h-9 rounded-xl bg-slate-950 text-amber-400 flex items-center justify-center">
                        <Smartphone className="w-5 h-5 fill-current" />
                      </div>
                      <span>DOWNLOAD NOW</span>
                    </div>

                    <div className="flex items-center gap-3 text-amber-300/90 font-mono text-base font-semibold bg-white/5 border border-white/10 px-6 py-3.5 rounded-xl w-fit">
                      <Globe className="w-5 h-5 text-amber-400 shrink-0" />
                      <span>{downloadUrl}</span>
                    </div>
                  </div>
                </div>

                {/* Mockup Column */}
                <div className="col-span-5 flex justify-center relative">
                  <div className="absolute inset-0 bg-amber-500/20 rounded-full blur-3xl pointer-events-none" />
                  {/* Realistic Phone Frame */}
                  <div className="w-[340px] h-[680px] bg-slate-950 rounded-[48px] border-4 border-amber-500/40 p-4 shadow-2xl shadow-amber-500/20 relative z-10 flex flex-col overflow-hidden">
                    {/* Notch & Status Bar */}
                    <div className="w-32 h-5 bg-black rounded-full mx-auto mb-3 shrink-0" />
                    <div className="flex items-center justify-between text-[11px] font-bold text-amber-400 px-3 mb-3">
                      <span>9:41</span>
                      <div className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                        <span>5G ONLINE</span>
                      </div>
                    </div>

                    {/* App Header Inside Phone */}
                    <div className="bg-[#121622] rounded-2xl p-4 border border-amber-500/30 mb-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-display font-extrabold text-sm text-amber-300">
                          Tonygists Keep
                        </span>
                        <div className="w-6 h-6 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center text-xs font-bold">
                          TG
                        </div>
                      </div>
                      <div className="bg-black/40 rounded-xl px-3 py-2 text-[11px] text-slate-400 flex items-center gap-2">
                        <span>🔍 Search notes, ideas, APK...</span>
                      </div>
                    </div>

                    {/* App Notes Feed Inside Phone */}
                    <div className="flex-1 space-y-3 overflow-hidden">
                      <div className="bg-gradient-to-br from-amber-500/20 to-amber-600/10 rounded-2xl p-4 border border-amber-500/30 space-y-2">
                        <div className="text-xs font-bold text-amber-300">🚀 Official Android Release</div>
                        <p className="text-[11px] text-slate-300 leading-snug">
                          Fast, lightweight, cloud-synced notes &amp; Android APK download manager.
                        </p>
                      </div>

                      <div className="bg-[#121622] rounded-2xl p-4 border border-white/10 space-y-2">
                        <div className="text-xs font-bold text-white">📌 Daily Reminders &amp; Lists</div>
                        <div className="space-y-1.5 pt-1">
                          <div className="flex items-center gap-2 text-[11px] text-slate-300">
                            <span className="w-3.5 h-3.5 rounded bg-amber-500/20 border border-amber-400 flex items-center justify-center text-[9px] text-amber-300">✓</span>
                            <span>Download Tonygists Keep APK</span>
                          </div>
                          <div className="flex items-center gap-2 text-[11px] text-slate-300">
                            <span className="w-3.5 h-3.5 rounded bg-white/10 border border-slate-600" />
                            <span>Explore offline notes &amp; media</span>
                          </div>
                        </div>
                      </div>

                      <div className="bg-[#121622] rounded-2xl p-4 border border-white/10 space-y-2">
                        <div className="text-xs font-bold text-white">💡 Voice Memos &amp; Drawings</div>
                        <div className="h-10 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center px-3 justify-between">
                          <span className="text-[10px] text-amber-300 font-mono">▶ Audio Note (0:24)</span>
                          <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
                        </div>
                      </div>
                    </div>

                    {/* Phone Bottom Bar */}
                    <div className="pt-3 text-center border-t border-white/10 mt-auto">
                      <span className="text-[10px] font-bold text-amber-400 uppercase tracking-widest">
                        Tonygists Mobile v1.0.0
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* FOOTER MOTTO & BRAND */}
              <div className="relative z-10 pt-8 border-t border-amber-500/20 flex items-center justify-between">
                <div>
                  <h4 className="font-display font-black text-2xl tracking-wider bg-gradient-to-r from-amber-300 via-amber-400 to-yellow-500 bg-clip-text text-transparent">
                    TONY GISTS KEEP – YOUR CONTENT, YOUR SPACE, YOUR CONVENIENCE!
                  </h4>
                  <p className="text-slate-400 text-sm mt-1">
                    Secure Cloud Sync &bull; Android App &bull; Offline Ready
                  </p>
                </div>

                <div className="text-right">
                  <div className="text-xs font-bold uppercase tracking-widest text-amber-400/80">
                    Official Portal
                  </div>
                  <div className="font-mono font-bold text-base text-white">
                    appstore.tonygists.name.ng
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* MODAL FOOTER ACTIONS */}
        <div className="px-6 py-4 bg-[#070A12] border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
            <span>Ready to share on WhatsApp, Facebook, Instagram &amp; Website!</span>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleCopyLink}
              className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-semibold flex items-center gap-2 transition"
            >
              {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
              <span>{copied ? 'Link Copied!' : 'Copy Download Link'}</span>
            </button>

            <button
              type="button"
              onClick={handleWhatsAppShare}
              className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-2 transition shadow-lg shadow-emerald-600/25"
            >
              <Share2 className="w-4 h-4" />
              <span>Share to WhatsApp</span>
            </button>

            <button
              type="button"
              onClick={handleFacebookShare}
              className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-2 transition shadow-lg shadow-blue-600/25"
            >
              <Share2 className="w-4 h-4" />
              <span>Share to Facebook</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
