import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  HardDrive,
  Link2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  AdminAndroidAppConfig,
  AndroidAppRelease,
  AndroidDownloadAnalytics,
} from '../types';

interface AdminAndroidDownloadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfigUpdated: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const AdminAndroidDownloadModal: React.FC<AdminAndroidDownloadModalProps> = ({
  isOpen,
  onClose,
  onConfigUpdated,
}) => {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [analytics, setAnalytics] = useState<AndroidDownloadAnalytics | null>(null);
  const [releases, setReleases] = useState<AndroidAppRelease[]>([]);
  const [hasUploadedApk, setHasUploadedApk] = useState(false);
  const [apkFilename, setApkFilename] = useState('');

  // Editable form fields
  const [appName, setAppName] = useState('Tonygists Keep');
  const [appVersion, setAppVersion] = useState('1.0.0');
  const [versionCode, setVersionCode] = useState(1);
  const [fileSizeBytes, setFileSizeBytes] = useState(0);
  const [releaseDate, setReleaseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [releaseNotes, setReleaseNotes] = useState('');
  const [downloadSource, setDownloadSource] = useState<'url' | 'apk'>('url');
  const [downloadUrl, setDownloadUrl] = useState('');
  const [buttonText, setButtonText] = useState('Download Tonygists Keep for Android');
  const [isActive, setIsActive] = useState(true);

  // Genuine APK upload state
  const [selectedApkFile, setSelectedApkFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    loaded: number;
    total: number;
    percent: number;
  } | null>(null);

  const apkInputRef = useRef<HTMLInputElement>(null);

  const applyServerState = (
    cfg: AdminAndroidAppConfig | null,
    nextAnalytics: AndroidDownloadAnalytics,
    nextReleases?: AndroidAppRelease[]
  ) => {
    setAnalytics(nextAnalytics);
    if (nextReleases) setReleases(nextReleases);
    if (cfg) {
      setAppName(cfg.appName || 'Tonygists Keep');
      setAppVersion(cfg.appVersion || '1.0.0');
      setVersionCode(cfg.versionCode || 1);
      setFileSizeBytes(cfg.fileSizeBytes || 0);
      setReleaseDate(cfg.releaseDate || new Date().toISOString().slice(0, 10));
      setReleaseNotes(cfg.releaseNotes || '');
      setDownloadSource(cfg.downloadSource || 'url');
      setDownloadUrl(cfg.downloadUrl || '');
      setApkFilename(cfg.apkFilename || '');
      setHasUploadedApk(Boolean(cfg.hasUploadedApk));
      setButtonText(cfg.buttonText || 'Download Tonygists Keep for Android');
      setIsActive(Boolean(cfg.isActive));
    }
  };

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getAdminAndroidApp();
      applyServerState(res.config, res.analytics, res.releases);
    } catch (err: any) {
      setError(err?.message || 'Unable to load Android App Download Management.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setSuccessMsg(null);
      setSelectedApkFile(null);
      setUploadProgress(null);
      loadData();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      const res = await api.saveAdminAndroidApp({
        appName,
        appVersion,
        versionCode,
        fileSizeBytes,
        releaseDate,
        releaseNotes,
        downloadSource,
        downloadUrl,
        buttonText,
        isActive,
      });
      applyServerState(res.config, res.analytics);
      await loadData();
      onConfigUpdated();
      setSuccessMsg('Android download configuration saved and published to the homepage.');
    } catch (err: any) {
      setError(err?.message || 'Failed to save configuration.');
    } finally {
      setSaving(false);
    }
  };

  const handleUploadApk = async () => {
    if (!selectedApkFile) return;
    if (!selectedApkFile.name.toLowerCase().endsWith('.apk')) {
      setError('Please choose a valid Android .apk file.');
      return;
    }

    setError(null);
    setSuccessMsg(null);
    setUploading(true);
    setUploadProgress({ loaded: 0, total: selectedApkFile.size, percent: 0 });

    try {
      const res = await api.uploadAdminAndroidApk(
        selectedApkFile,
        {
          appName,
          appVersion,
          versionCode,
          releaseDate,
          releaseNotes,
          buttonText,
          isActive,
        },
        (loaded, total, percent) => {
          setUploadProgress({ loaded, total, percent });
        }
      );
      applyServerState(res.config, res.analytics);
      setSelectedApkFile(null);
      setDownloadSource('apk');
      await loadData();
      onConfigUpdated();
      setSuccessMsg(
        `Uploaded ${res.config.apkFilename} (${formatBytes(res.config.fileSizeBytes)}) and updated the active homepage download.`
      );
    } catch (err: any) {
      setError(err?.message || 'APK upload failed. Previous active APK (if any) was preserved.');
    } finally {
      setUploading(false);
    }
  };

  const handleDeactivateOrRemove = async () => {
    if (
      !window.confirm(
        'Remove the active Android APK and deactivate the homepage download section?'
      )
    ) {
      return;
    }
    setError(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      await api.deleteAdminAndroidApp();
      setIsActive(false);
      setHasUploadedApk(false);
      setApkFilename('');
      setDownloadUrl('');
      setFileSizeBytes(0);
      await loadData();
      onConfigUpdated();
      setSuccessMsg('Android download removed and hidden from the homepage.');
    } catch (err: any) {
      setError(err?.message || 'Failed to remove Android download.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center sm:p-4 bg-black/55 backdrop-blur-xs">
      <div className="w-full h-[100dvh] sm:h-auto sm:max-h-[92vh] sm:max-w-3xl sm:rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-slate-100 dark:border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-orange-100 dark:bg-orange-950/60 text-orange-600 dark:text-orange-400 flex items-center justify-center shrink-0">
              <Smartphone className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display font-semibold text-base sm:text-lg truncate">
                Android App Download Management
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1 truncate">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                Authorized Admin: tonygists@gmail.com
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Android App Download Management"
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
          {error && (
            <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-4 py-3 text-xs sm:text-sm text-red-700 dark:text-red-300">
              {error}
            </div>
          )}
          {successMsg && (
            <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 px-4 py-3 text-xs sm:text-sm text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Download Analytics */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Download Analytics &amp; Status
              </h3>
              <button
                type="button"
                onClick={loadData}
                disabled={loading}
                className="text-xs font-medium text-purple-700 dark:text-purple-300 hover:underline flex items-center gap-1"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Total Downloads</div>
                <div className="font-display text-xl font-bold tabular-nums mt-0.5">
                  {analytics?.totalDownloads ?? 0}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Today</div>
                <div className="font-display text-xl font-bold tabular-nums mt-0.5">
                  {analytics?.downloadsToday ?? 0}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">This Week</div>
                <div className="font-display text-xl font-bold tabular-nums mt-0.5">
                  {analytics?.downloadsThisWeek ?? 0}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">This Month</div>
                <div className="font-display text-xl font-bold tabular-nums mt-0.5">
                  {analytics?.downloadsThisMonth ?? 0}
                </div>
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-[#14161D] border border-slate-200 dark:border-slate-800 p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">Status</span>
                <span className="font-semibold text-slate-900 dark:text-white">
                  {analytics?.statusLabel || 'Not configured'}
                </span>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">Active Version</span>
                <span className="font-semibold tabular-nums">
                  {analytics?.activeVersion ? `v${analytics.activeVersion}` : '—'}
                </span>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">APK Size</span>
                <span className="font-semibold tabular-nums">
                  {analytics?.fileSizeBytes ? formatBytes(analytics.fileSizeBytes) : '—'}
                </span>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">Last Upload</span>
                <span className="font-semibold tabular-nums">
                  {analytics?.lastUploadAt
                    ? new Date(analytics.lastUploadAt).toLocaleDateString()
                    : '—'}
                </span>
              </div>
            </div>
          </section>

          {/* Main Configuration Form */}
          <form onSubmit={handleSaveConfig} className="space-y-5">
            {/* Download Source Selector */}
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Download Source (One active source at a time)
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label
                  className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition ${
                    downloadSource === 'url'
                      ? 'border-orange-500 bg-orange-50/70 dark:bg-orange-950/25'
                      : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <input
                    type="radio"
                    name="downloadSource"
                    checked={downloadSource === 'url'}
                    onChange={() => setDownloadSource('url')}
                    className="mt-1 accent-orange-500"
                  />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold flex items-center gap-1.5">
                      <Link2 className="w-4 h-4 text-orange-500 shrink-0" />
                      Option A: HTTPS Download URL
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Use a direct HTTPS APK URL or Tonygists app download page.
                    </p>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition ${
                    downloadSource === 'apk'
                      ? 'border-orange-500 bg-orange-50/70 dark:bg-orange-950/25'
                      : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <input
                    type="radio"
                    name="downloadSource"
                    checked={downloadSource === 'apk'}
                    onChange={() => setDownloadSource('apk')}
                    className="mt-1 accent-orange-500"
                  />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold flex items-center gap-1.5">
                      <HardDrive className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0" />
                      Option B: Uploaded APK (R2 Storage)
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {hasUploadedApk
                        ? `Uploaded: ${apkFilename}`
                        : 'Upload an APK binary file below.'}
                    </p>
                  </div>
                </label>
              </div>
            </section>

            {/* Option A: URL Input */}
            {downloadSource === 'url' && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Android APK / Download Page URL (HTTPS only)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="url"
                    value={downloadUrl}
                    onChange={(e) => setDownloadUrl(e.target.value)}
                    placeholder="https://downloads.tonygists.com/tonygists-keep.apk"
                    className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                  {downloadUrl.startsWith('https://') && (
                    <a
                      href={downloadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Preview link
                    </a>
                  )}
                </div>
              </div>
            )}

            {/* Option B: Direct APK Upload */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold">Upload / Replace Android APK</div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Accepts valid .apk packages. Existing APK remains active until replacement upload finishes.
                  </p>
                </div>
                {hasUploadedApk && (
                  <span className="text-xs font-mono text-emerald-700 dark:text-emerald-300">
                    Current: {apkFilename} ({formatBytes(fileSizeBytes)})
                  </span>
                )}
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                <input
                  ref={apkInputRef}
                  type="file"
                  accept=".apk,application/vnd.android.package-archive"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0] || null;
                    setSelectedApkFile(file);
                    if (file) {
                      setFileSizeBytes(file.size);
                    }
                  }}
                />
                <button
                  type="button"
                  onClick={() => apkInputRef.current?.click()}
                  disabled={uploading}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-2"
                >
                  <Upload className="w-4 h-4 text-orange-500" />
                  {selectedApkFile ? selectedApkFile.name : 'Choose .apk file'}
                </button>

                {selectedApkFile && (
                  <button
                    type="button"
                    onClick={handleUploadApk}
                    disabled={uploading}
                    className="px-4 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    {uploading ? 'Uploading APK...' : `Upload & Activate (${formatBytes(selectedApkFile.size)})`}
                  </button>
                )}
              </div>

              {uploadProgress && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs tabular-nums text-slate-600 dark:text-slate-300">
                    <span>
                      {formatBytes(uploadProgress.loaded)} / {formatBytes(uploadProgress.total)}
                    </span>
                    <span className="font-semibold">{uploadProgress.percent}%</span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-orange-500 transition-all duration-150"
                      style={{ width: `${uploadProgress.percent}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* App Information Fields */}
            <section className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  App Name
                </label>
                <input
                  type="text"
                  value={appName}
                  onChange={(e) => setAppName(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Download Button Text
                </label>
                <input
                  type="text"
                  value={buttonText}
                  onChange={(e) => setButtonText(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  App Version (e.g. 1.2.0)
                </label>
                <input
                  type="text"
                  value={appVersion}
                  onChange={(e) => setAppVersion(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Version Code
                </label>
                <input
                  type="number"
                  min={1}
                  value={versionCode}
                  onChange={(e) => setVersionCode(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  APK File Size (bytes)
                </label>
                <input
                  type="number"
                  min={0}
                  value={fileSizeBytes}
                  readOnly={downloadSource === 'apk'}
                  onChange={(e) => setFileSizeBytes(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-orange-500 read-only:opacity-70"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Release Date
                </label>
                <input
                  type="date"
                  value={releaseDate}
                  onChange={(e) => setReleaseDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  What&apos;s New / Release Notes
                </label>
                <textarea
                  rows={3}
                  value={releaseNotes}
                  onChange={(e) => setReleaseNotes(e.target.value)}
                  placeholder="Bug fixes, improved sync speed, and offline support..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>
            </section>

            {/* Active Toggle */}
            <label className="flex items-center justify-between gap-4 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer">
              <div>
                <div className="text-sm font-semibold">Show Download Section on Homepage</div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  When disabled, the Android download card is hidden from the public homepage.
                </p>
              </div>
              <input
                type="checkbox"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
                className="w-5 h-5 accent-orange-500 shrink-0"
              />
            </label>

            {/* Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={handleDeactivateOrRemove}
                disabled={saving || uploading}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-4 h-4" />
                Remove &amp; Deactivate
              </button>

              <div className="flex items-center gap-2 ml-auto">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={saving || uploading}
                  className="px-5 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-semibold disabled:opacity-60"
                >
                  {saving ? 'Saving...' : 'Save Configuration'}
                </button>
              </div>
            </div>
          </form>

          {/* Recent Releases */}
          {releases.length > 0 && (
            <section className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Recent Releases
              </h3>
              <div className="space-y-1.5">
                {releases.slice(0, 5).map((rel) => (
                  <div
                    key={rel.id}
                    className="flex flex-wrap items-center justify-between gap-2 text-xs px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#14161D] border border-slate-200 dark:border-slate-800"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-semibold tabular-nums">
                        v{rel.appVersion} (#{rel.versionCode})
                      </span>
                      <span className="text-slate-500 dark:text-slate-400 truncate">
                        {rel.downloadSource === 'apk' ? rel.apkFilename : rel.downloadUrl}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 tabular-nums text-slate-500 dark:text-slate-400">
                      {rel.fileSizeBytes > 0 && <span>{formatBytes(rel.fileSizeBytes)}</span>}
                      <span>{new Date(rel.createdAt).toLocaleDateString()}</span>
                      {rel.isActive && (
                        <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                          Active
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
