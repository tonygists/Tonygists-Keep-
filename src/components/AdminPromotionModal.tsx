import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  Check,
  Eye,
  Globe,
  ImageIcon,
  Megaphone,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, getAdminSessionToken } from '../lib/api';
import type { HomepagePromotion } from '../types';
import { PromotionalBanner } from './PromotionalBanner';

interface AdminPromotionModalProps {
  isOpen: boolean;
  onClose: () => void;
  userEmail: string;
  onPromotionUpdated?: () => void;
  onOpenApkManager?: () => void;
}

export const AdminPromotionModal: React.FC<AdminPromotionModalProps> = ({
  isOpen,
  onClose,
  userEmail,
  onPromotionUpdated,
  onOpenApkManager,
}) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Form states
  const [title, setTitle] = useState('DOWNLOAD TONY GISTS KEEP ANDROID APP TODAY!');
  const [description, setDescription] = useState(
    'Take TonyGists with you everywhere. Enjoy a better and more convenient mobile experience.'
  );
  const [buttonText, setButtonText] = useState('DOWNLOAD NOW');
  const [downloadUrl, setDownloadUrl] = useState('https://appstore.tonygists.name.ng/app/keep');
  const [bannerImageUrl, setBannerImageUrl] = useState('');
  const [badgeText, setBadgeText] = useState('OFFICIAL ANDROID APP');
  const [isActive, setIsActive] = useState(true);
  const [clicksCount, setClicksCount] = useState(0);
  const [showLivePreview, setShowLivePreview] = useState(true);

  const applyPromotion = (promo: HomepagePromotion | null) => {
    if (promo) {
      setTitle(promo.title || 'DOWNLOAD TONY GISTS KEEP ANDROID APP TODAY!');
      setDescription(
        promo.description ||
          'Take TonyGists with you everywhere. Enjoy a better and more convenient mobile experience.'
      );
      setButtonText(promo.buttonText || 'DOWNLOAD NOW');
      setDownloadUrl(promo.downloadUrl || 'https://appstore.tonygists.name.ng/app/keep');
      setBannerImageUrl(promo.bannerImageUrl || '');
      setBadgeText(promo.badgeText || 'OFFICIAL ANDROID APP');
      setIsActive(Boolean(promo.isActive));
      setClicksCount(promo.clicksCount || 0);
    }
  };

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getAdminPromotion();
      applyPromotion(res.promotion);
    } catch (err: any) {
      setError(err?.message || 'Failed to load promotion configuration');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setSuccess(null);
    setError(null);
    loadData();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  if (!isOpen) return null;

  const handleImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please select a valid image file (PNG, JPG, WebP)');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError('Image file size exceeds the 15 MB limit');
      return;
    }

    setUploadingImage(true);
    setError(null);
    try {
      const res = await api.uploadPromotionImage(file);
      setBannerImageUrl(res.imageUrl);
      setSuccess('Banner image uploaded successfully! Check preview below.');
    } catch (err: any) {
      setError(err?.message || 'Failed to upload promotional image');
    } finally {
      setUploadingImage(false);
      e.target.value = '';
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((userEmail || '').toLowerCase() !== 'tonygists@gmail.com' && !getAdminSessionToken()) {
      setError('Unauthorized: Administrator access or valid Admin PIN required');
      return;
    }

    const trimmedUrl = downloadUrl.trim();
    if (!trimmedUrl) {
      setError('Please enter a valid download URL');
      return;
    }
    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        setError('Download URL must start with https:// or http://');
        return;
      }
    } catch {
      setError('Please enter a valid URL (e.g. https://appstore.tonygists.name.ng/app/keep)');
      return;
    }

    setSaving(true);
    setError(null);
    setSuccess(null);

    try {
      const res = await api.saveAdminPromotion({
        title: title.trim() || 'DOWNLOAD TONY GISTS KEEP ANDROID APP TODAY!',
        description:
          description.trim() ||
          'Take TonyGists with you everywhere. Enjoy a better and more convenient mobile experience.',
        buttonText: buttonText.trim() || 'DOWNLOAD NOW',
        downloadUrl: trimmedUrl,
        bannerImageUrl: bannerImageUrl.trim(),
        badgeText: badgeText.trim() || 'OFFICIAL ANDROID APP',
        isActive,
      });

      applyPromotion(res.promotion);
      setSuccess('Homepage promotion updated and published successfully!');
      onPromotionUpdated?.();
    } catch (err: any) {
      setError(err?.message || 'Failed to save promotion configuration');
    } finally {
      setSaving(false);
    }
  };

  const previewPromotionData: Partial<HomepagePromotion> = {
    title,
    description,
    buttonText,
    downloadUrl,
    bannerImageUrl,
    badgeText,
    isActive,
    clicksCount,
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-xs overflow-y-auto"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[92vh] rounded-3xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl flex flex-col overflow-hidden my-auto"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-5 border-b border-slate-100 dark:border-slate-800 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <Megaphone className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display font-bold text-lg text-slate-900 dark:text-white truncate">
                Homepage Promotions &amp; Announcement Management
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1 truncate">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                Authorized Admin: {userEmail}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {onOpenApkManager && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenApkManager();
                }}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 transition"
              >
                <span>APK Release Manager</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {loading ? (
            <div className="py-16 text-center text-sm text-slate-500 flex flex-col items-center justify-center gap-2">
              <RefreshCw className="w-6 h-6 animate-spin text-amber-500" />
              <span>Loading promotion settings...</span>
            </div>
          ) : (
            <>
              {error && (
                <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs sm:text-sm text-red-700 dark:text-red-300">
                  {error}
                </div>
              )}

              {success && (
                <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 text-xs sm:text-sm text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                  <Check className="w-4 h-4 shrink-0 text-emerald-500" />
                  <span>{success}</span>
                </div>
              )}

              {/* Status and Analytics Strip */}
              <div className="rounded-2xl bg-slate-50 dark:bg-[#14161D] border border-slate-200 dark:border-slate-800 p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-amber-500/10 text-amber-500 flex items-center justify-center font-bold">
                    <BarChart3 className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Total Banner Clicks
                    </div>
                    <div className="text-xl font-bold font-display text-slate-900 dark:text-white tabular-nums">
                      {clicksCount} clicks
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <span
                    className={`px-3 py-1 rounded-full text-xs font-semibold ${
                      isActive
                        ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900'
                        : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    {isActive ? '● Live on Homepage' : '○ Inactive / Hidden'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowLivePreview((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-xs font-semibold text-slate-700 dark:text-slate-200 shadow-xs"
                  >
                    <Eye className="w-3.5 h-3.5 text-amber-500" />
                    <span>{showLivePreview ? 'Hide Live Preview' : 'Show Live Preview'}</span>
                  </button>
                </div>
              </div>

              {/* Live Real-Time Interactive Banner Preview */}
              {showLivePreview && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between px-1">
                    <span className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                      Live Preview (Homepage Display)
                    </span>
                    <span className="text-[11px] text-amber-600 dark:text-amber-400 font-medium">
                      Updates instantly as you edit below
                    </span>
                  </div>
                  <PromotionalBanner previewData={previewPromotionData} />
                </div>
              )}

              {/* Editor Form */}
              <form onSubmit={handleSave} className="space-y-5 pt-2">
                {/* Visibility Toggle Box */}
                <div className="flex items-center justify-between p-4 sm:p-5 rounded-2xl bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-900/40">
                  <div className="space-y-0.5">
                    <div className="font-semibold text-sm text-slate-900 dark:text-white flex items-center gap-2">
                      <span>Enable Homepage Promotion</span>
                      <span className="text-xs font-bold px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-700 dark:text-amber-300">
                        {isActive ? 'ACTIVE' : 'INACTIVE'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      When active, visitors see the promotional banner prominently on the TonyGists homepage.
                    </p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      checked={isActive}
                      onChange={(e) => setIsActive(e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-11 h-6 bg-slate-300 peer-focus:outline-none rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-amber-500"></div>
                  </label>
                </div>

                {/* Title & Badge */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                      Promotion Title / Headline
                    </label>
                    <input
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="DOWNLOAD TONY GISTS KEEP ANDROID APP TODAY!"
                      required
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-amber-500 font-poppins font-semibold"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                      Badge Text
                    </label>
                    <input
                      type="text"
                      value={badgeText}
                      onChange={(e) => setBadgeText(e.target.value)}
                      placeholder="OFFICIAL ANDROID APP"
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-amber-500 font-poppins"
                    />
                  </div>
                </div>

                {/* Description */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                    Supporting Text / Promotional Description
                  </label>
                  <textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    rows={3}
                    placeholder="Take TonyGists with you everywhere. Enjoy a better and more convenient mobile experience."
                    required
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-amber-500 font-montserrat resize-y"
                  />
                </div>

                {/* Download URL & Button Text */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center justify-between">
                      <span>Android App Download URL (Where clicks redirect)</span>
                      <button
                        type="button"
                        onClick={() => setDownloadUrl('https://appstore.tonygists.name.ng/app/keep')}
                        className="text-[11px] text-amber-600 dark:text-amber-400 hover:underline font-normal"
                      >
                        Reset to default link
                      </button>
                    </label>
                    <div className="relative">
                      <Globe className="absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
                      <input
                        type="url"
                        value={downloadUrl}
                        onChange={(e) => setDownloadUrl(e.target.value)}
                        placeholder="https://appstore.tonygists.name.ng/app/keep"
                        required
                        className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-amber-500 font-mono"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                      Call-to-Action Button Text
                    </label>
                    <input
                      type="text"
                      value={buttonText}
                      onChange={(e) => setButtonText(e.target.value)}
                      placeholder="DOWNLOAD NOW"
                      required
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-amber-500 font-poppins font-bold"
                    />
                  </div>
                </div>

                {/* Promotional Banner Image (Option to upload custom image or use 3D smartphone mockup) */}
                <div className="space-y-3 p-4 sm:p-5 rounded-2xl bg-slate-50 dark:bg-[#14161D] border border-slate-200 dark:border-slate-800">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div>
                      <div className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                        <ImageIcon className="w-4 h-4 text-amber-500" />
                        <span>Promotional Graphic / Custom Banner Image</span>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {bannerImageUrl
                          ? 'Using custom uploaded promotional graphic'
                          : 'Using official TonyGists Android smartphone mockup with live notes interface'}
                      </p>
                    </div>

                    {bannerImageUrl && (
                      <button
                        type="button"
                        onClick={() => setBannerImageUrl('')}
                        className="text-xs text-red-600 dark:text-red-400 hover:underline flex items-center gap-1 font-semibold"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Reset to Smartphone Mockup</span>
                      </button>
                    )}
                  </div>

                  <div className="flex flex-col sm:flex-row items-center gap-4">
                    <label className="cursor-pointer px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-2 border border-slate-300 dark:border-slate-700 shadow-xs transition">
                      <Upload className="w-4 h-4 text-amber-500" />
                      <span>{uploadingImage ? 'Uploading image...' : 'Upload custom graphic / image'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleImageFileChange}
                        disabled={uploadingImage}
                        className="hidden"
                      />
                    </label>

                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      Supports PNG, JPG, or WebP up to 15 MB
                    </span>
                  </div>

                  {bannerImageUrl && (
                    <div className="pt-2 flex items-center gap-3">
                      <img
                        src={bannerImageUrl}
                        alt="Custom banner"
                        className="h-16 w-32 rounded-lg object-cover border border-slate-300 dark:border-slate-700 shadow-xs"
                      />
                      <span className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate max-w-xs">
                        {bannerImageUrl}
                      </span>
                    </div>
                  )}
                </div>

                {/* Footer Buttons */}
                <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-5 py-2.5 rounded-xl text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving || uploadingImage}
                    className="px-7 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 text-sm font-bold shadow-lg shadow-amber-500/25 flex items-center gap-2 disabled:opacity-50 transition"
                  >
                    <Save className="w-4 h-4" />
                    <span>{saving ? 'Saving changes...' : 'Save Changes'}</span>
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
