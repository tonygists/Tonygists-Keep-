import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  Check,
  CloudUpload,
  Globe,
  RefreshCw,
  Save,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import { api, getAdminSessionToken } from '../lib/api';

interface AdminApkManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  userEmail: string;
  onConfigUpdated?: () => void;
  onOpenPromotionManager?: () => void;
}

interface ApkReleaseState {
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
  hasUploadedFile?: boolean;
  downloadsCount: number;
  downloadsToday: number;
  downloadsWeek: number;
  downloadsMonth: number;
  updatedAt: number;
}

export const AdminApkManagerModal: React.FC<AdminApkManagerModalProps> = ({
  isOpen,
  onClose,
  userEmail,
  onConfigUpdated,
  onOpenPromotionManager,
}) => {
  const [release, setRelease] = useState<ApkReleaseState | null>(null);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Form states
  const [sourceType, setSourceType] = useState<'url' | 'upload'>('url');
  const [appName, setAppName] = useState('Tonygists Keep');
  const [version, setVersion] = useState('1.0.0');
  const [versionCode, setVersionCode] = useState(1);
  const [releaseDate, setReleaseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [releaseNotes, setReleaseNotes] = useState(
    'Initial official release with real-time cloud synchronization.'
  );
  const [downloadUrl, setDownloadUrl] = useState('');
  const [buttonText, setButtonText] = useState('Download Tonygists Keep for Android');
  const [isActive, setIsActive] = useState(true);

  // APK file upload state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);

  const applyRelease = (rel: ApkReleaseState | null) => {
    setRelease(rel);
    if (rel) {
      setAppName(rel.appName || 'Tonygists Keep');
      setVersion(rel.version || '1.0.0');
      setVersionCode(rel.versionCode || 1);
      setReleaseDate(rel.releaseDate || new Date().toISOString().slice(0, 10));
      setReleaseNotes(rel.releaseNotes || '');
      setSourceType(rel.sourceType || 'url');
      setDownloadUrl(rel.downloadUrl || '');
      setButtonText(rel.buttonText || 'Download Tonygists Keep for Android');
      setIsActive(Boolean(rel.isActive));
    }
  };

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const json = await api.getAdminApk();
      applyRelease(json.release);
      setHasLoaded(true);
    } catch (err: any) {
      setError(err?.message || 'Unable to access admin APK management');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setSuccess(null);
    setSelectedFile(null);
    setUploadProgress(null);
    loadData();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  if (!isOpen) return null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.apk')) {
      setError('Please select a valid Android .apk file');
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      setError('APK file size exceeds 100 MB limit');
      return;
    }
    setError(null);
    setSelectedFile(file);
    setUploadProgress(
      `Selected: ${file.name} (${(file.size / (1024 * 1024)).toFixed(1)} MB)`
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((userEmail || '').toLowerCase() !== 'tonygists@gmail.com' && !getAdminSessionToken()) {
      setError('Unauthorized: Administrator access or valid Admin PIN required');
      return;
    }

    const trimmedUrl = downloadUrl.trim();
    if (sourceType === 'url') {
      if (!trimmedUrl) {
        setError('Please enter a valid HTTPS or HTTP APK download URL');
        return;
      }
      try {
        const parsed = new URL(trimmedUrl);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          setError('Download URL must start with https:// or http://');
          return;
        }
      } catch {
        setError('Please enter a valid APK download URL (e.g. https://example.com/app.apk)');
        return;
      }
    } else if (sourceType === 'upload' && !selectedFile && !release?.hasUploadedFile) {
      setError('Please select an Android .apk file to upload');
      return;
    }

    setSaving(true);
    setError(null);
    setSuccess(null);

    try {
      if (sourceType === 'upload' && selectedFile) {
        setUploadProgress('Uploading APK package (0%)...');
        const res = await api.uploadAdminApk(
          selectedFile,
          {
            appName: appName.trim() || 'Tonygists Keep',
            version: version.trim() || '1.0.0',
            versionCode: Number(versionCode) || 1,
            releaseDate,
            releaseNotes,
            buttonText: buttonText.trim() || 'Download Tonygists Keep for Android',
            isActive,
          },
          (_loaded, _total, percent) => {
            setUploadProgress(`Uploading APK package (${percent}%)...`);
          }
        );
        if (res.release) applyRelease(res.release);
      } else {
        const res = await api.saveAdminApk({
          appName: appName.trim() || 'Tonygists Keep',
          version: version.trim() || '1.0.0',
          versionCode: Number(versionCode) || 1,
          releaseDate,
          releaseNotes,
          sourceType,
          downloadUrl: trimmedUrl,
          buttonText: buttonText.trim() || 'Download Tonygists Keep for Android',
          isActive,
          filename: release?.filename,
        });
        if (res.release) applyRelease(res.release);
      }

      setSuccess(
        'Android app download configuration saved and published to the homepage.'
      );
      setSelectedFile(null);
      setUploadProgress(null);
      onConfigUpdated?.();
    } catch (err: any) {
      setError(err?.message || 'Failed to update APK settings');
    } finally {
      setSaving(false);
    }
  };

  const formatBytes = (bytes: number) => {
    if (!bytes) return '0 B';
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[92vh] rounded-3xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-5 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-orange-100 dark:bg-orange-950/60 text-orange-600 dark:text-orange-400 flex items-center justify-center shrink-0">
              <Smartphone className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display font-bold text-lg text-slate-900 dark:text-white truncate">
                Android App Download Management
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1 truncate">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                Authorized Admin: {userEmail}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {onOpenPromotionManager && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenPromotionManager();
                }}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-amber-300 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 text-xs font-semibold text-amber-800 dark:text-amber-300 transition"
              >
                <span>Homepage Promotions</span>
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
          {loading && !hasLoaded ? (
            <div className="py-12 text-center text-sm text-slate-500">
              Loading download management settings...
            </div>
          ) : error && !hasLoaded ? (
            <div className="space-y-3">
              <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
                {error}
              </div>
              <button
                type="button"
                onClick={loadData}
                className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
            </div>
          ) : (
            <>
              {error && (
                <div className="p-3.5 rounded-2xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs sm:text-sm text-red-700 dark:text-red-300">
                  {error}
                </div>
              )}

              {success && (
                <div className="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 text-xs sm:text-sm text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                  <Check className="w-4 h-4 shrink-0" />
                  <span>{success}</span>
                </div>
              )}

              {/* Analytics Summary */}
              {release && (
                <div className="rounded-2xl bg-slate-50 dark:bg-[#14161D] border border-slate-200 dark:border-slate-800 p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <BarChart3 className="w-4 h-4 text-orange-500" />
                      <h3 className="font-display font-semibold text-sm">
                        Download Analytics &amp; Status
                      </h3>
                    </div>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={loadData}
                        disabled={loading}
                        className="text-xs font-medium text-purple-700 dark:text-purple-300 hover:underline flex items-center gap-1"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                        Refresh
                      </button>
                      <span
                        className={`px-2.5 py-1 rounded-full text-xs font-semibold ${
                          release.isActive
                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                            : 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {release.isActive ? 'Active on Homepage' : 'Hidden / Inactive'}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="rounded-xl bg-white dark:bg-[#1C1E26] p-3 border border-slate-200/80 dark:border-slate-800">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Total Downloads
                      </div>
                      <div className="text-xl font-bold font-display text-slate-900 dark:text-white mt-1 tabular-nums">
                        {release.downloadsCount}
                      </div>
                    </div>
                    <div className="rounded-xl bg-white dark:bg-[#1C1E26] p-3 border border-slate-200/80 dark:border-slate-800">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Downloads Today
                      </div>
                      <div className="text-xl font-bold font-display text-orange-600 dark:text-orange-400 mt-1 tabular-nums">
                        {release.downloadsToday}
                      </div>
                    </div>
                    <div className="rounded-xl bg-white dark:bg-[#1C1E26] p-3 border border-slate-200/80 dark:border-slate-800">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        This Week
                      </div>
                      <div className="text-xl font-bold font-display text-slate-900 dark:text-white mt-1 tabular-nums">
                        {release.downloadsWeek}
                      </div>
                    </div>
                    <div className="rounded-xl bg-white dark:bg-[#1C1E26] p-3 border border-slate-200/80 dark:border-slate-800">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        This Month
                      </div>
                      <div className="text-xl font-bold font-display text-slate-900 dark:text-white mt-1 tabular-nums">
                        {release.downloadsMonth}
                      </div>
                    </div>
                  </div>

                  <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span>
                      Active Version: v{release.version} (Code {release.versionCode})
                    </span>
                    <span>·</span>
                    <span>Size: {formatBytes(release.fileSize)}</span>
                    <span>·</span>
                    <span>Source: {release.sourceType.toUpperCase()}</span>
                  </div>
                </div>
              )}

              {/* Management Form */}
              <form onSubmit={handleSave} className="space-y-5">
                <div className="flex items-center justify-between p-4 rounded-2xl bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-900/50">
                  <div>
                    <div className="font-semibold text-sm text-slate-900 dark:text-white">
                      Display Download Section on Homepage
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      When enabled, the download card automatically appears on the public homepage.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                    className="w-5 h-5 accent-orange-500"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                      App Name
                    </label>
                    <input
                      type="text"
                      value={appName}
                      onChange={(e) => setAppName(e.target.value)}
                      required
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Version Name (e.g. 1.0.0)
                    </label>
                    <input
                      type="text"
                      value={version}
                      onChange={(e) => setVersion(e.target.value)}
                      required
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Version Code (Integer)
                    </label>
                    <input
                      type="number"
                      value={versionCode}
                      onChange={(e) => setVersionCode(parseInt(e.target.value, 10) || 1)}
                      required
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-orange-500 tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Release Date
                    </label>
                    <input
                      type="date"
                      value={releaseDate}
                      onChange={(e) => setReleaseDate(e.target.value)}
                      required
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Download Button Text
                    </label>
                    <input
                      type="text"
                      value={buttonText}
                      onChange={(e) => setButtonText(e.target.value)}
                      required
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    What&apos;s New / Release Notes
                  </label>
                  <textarea
                    value={releaseNotes}
                    onChange={(e) => setReleaseNotes(e.target.value)}
                    rows={3}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none resize-y"
                  />
                </div>

                {/* Source Selection: Option A vs Option B */}
                <div className="space-y-3 pt-2">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Choose Android App Source
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label
                      className={`flex items-start gap-3 p-4 rounded-2xl border cursor-pointer transition ${
                        sourceType === 'url'
                          ? 'border-orange-500 bg-orange-50/50 dark:bg-orange-950/30'
                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <input
                        type="radio"
                        name="sourceType"
                        checked={sourceType === 'url'}
                        onChange={() => setSourceType('url')}
                        className="mt-1 accent-orange-500"
                      />
                      <div>
                        <div className="font-semibold text-sm flex items-center gap-1.5">
                          <Globe className="w-4 h-4 text-orange-500" />
                          Option A: Enter Download URL
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                          Provide a direct APK download link or hosting page URL.
                        </p>
                      </div>
                    </label>

                    <label
                      className={`flex items-start gap-3 p-4 rounded-2xl border cursor-pointer transition ${
                        sourceType === 'upload'
                          ? 'border-orange-500 bg-orange-50/50 dark:bg-orange-950/30'
                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <input
                        type="radio"
                        name="sourceType"
                        checked={sourceType === 'upload'}
                        onChange={() => setSourceType('upload')}
                        className="mt-1 accent-orange-500"
                      />
                      <div>
                        <div className="font-semibold text-sm flex items-center gap-1.5">
                          <CloudUpload className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                          Option B: Upload APK File
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                          Upload Android APK directly to server storage (up to 100 MB).
                        </p>
                      </div>
                    </label>
                  </div>
                </div>

                {sourceType === 'url' ? (
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Android App Download URL (HTTPS)
                    </label>
                    <input
                      type="url"
                      value={downloadUrl}
                      onChange={(e) => setDownloadUrl(e.target.value)}
                      placeholder="https://example.com/downloads/tonygists-keep-v1.0.apk"
                      required={sourceType === 'url'}
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-orange-500 font-mono"
                    />
                  </div>
                ) : (
                  <div className="space-y-3 p-4 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#14161D]">
                    <div className="flex flex-col items-center justify-center text-center space-y-2">
                      <CloudUpload className="w-8 h-8 text-orange-500" />
                      <div>
                        <label className="cursor-pointer px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold shadow-md inline-block">
                          <span>Browse APK file</span>
                          <input
                            type="file"
                            accept=".apk,application/vnd.android.package-archive"
                            onChange={handleFileChange}
                            className="hidden"
                          />
                        </label>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-2">
                          {uploadProgress ||
                            (release?.hasUploadedFile && release?.filename
                              ? `Currently stored: ${release.filename} (${formatBytes(release.fileSize)})`
                              : 'Select an Android .apk package up to 100 MB')}
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-6 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-semibold shadow-lg shadow-orange-500/25 flex items-center gap-2 disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    <span>{saving ? 'Saving configuration...' : 'Save Configuration'}</span>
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
