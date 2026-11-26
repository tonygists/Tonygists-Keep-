import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  CheckSquare,
  ExternalLink,
  FileArchive,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  importParsedKeepNotes,
  parseGoogleKeepFiles,
  type GoogleKeepImportProgress,
  type GoogleKeepImportResult,
  type GoogleKeepParseResult,
} from '../lib/googleKeepImport';

interface ImportGoogleKeepModalProps {
  isOpen: boolean;
  onClose: () => void;
  uid: string;
  existingLabels: string[];
  onUpdateLabels: (nextLabels: string[]) => Promise<void>;
  onRegisterFallback?: (primaryUrl: string, fallbackUrl: string) => void;
  onImportComplete?: (result: GoogleKeepImportResult) => void;
}

async function collectDroppedFiles(dataTransfer: DataTransfer): Promise<File[]> {
  const items = Array.from(dataTransfer.items || []);
  const entries = items
    .map((item) => (typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null))
    .filter((entry): entry is FileSystemEntry => Boolean(entry));

  if (entries.length === 0) {
    return Array.from(dataTransfer.files || []);
  }

  const files: File[] = [];

  const readEntry = async (entry: FileSystemEntry, prefix = ''): Promise<void> => {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      const file = await new Promise<File>((resolve, reject) => {
        fileEntry.file(resolve, reject);
      });
      if (prefix && !(file as any).webkitRelativePath) {
        try {
          Object.defineProperty(file, 'webkitRelativePath', {
            value: `${prefix}${file.name}`,
            configurable: true,
          });
        } catch {
          // Ignore if non-configurable
        }
      }
      files.push(file);
    } else if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      const readAllBatch = async (): Promise<FileSystemEntry[]> =>
        new Promise((resolve, reject) => {
          reader.readEntries(resolve, reject);
        });
      while (true) {
        const batch = await readAllBatch();
        if (batch.length === 0) break;
        for (const child of batch) {
          await readEntry(child, `${prefix}${entry.name}/`);
        }
      }
    }
  };

  for (const entry of entries) {
    await readEntry(entry);
  }
  return files;
}

export const ImportGoogleKeepModal: React.FC<ImportGoogleKeepModalProps> = ({
  isOpen,
  onClose,
  uid,
  existingLabels,
  onUpdateLabels,
  onRegisterFallback,
  onImportComplete,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const [dragActive, setDragActive] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [parsed, setParsed] = useState<GoogleKeepParseResult | null>(null);
  const [includeArchived, setIncludeArchived] = useState(true);
  const [includeTrashed, setIncludeTrashed] = useState(false);
  const [progress, setProgress] = useState<GoogleKeepImportProgress | null>(null);
  const [result, setResult] = useState<GoogleKeepImportResult | null>(null);

  const resetState = () => {
    setDragActive(false);
    setScanning(false);
    setImporting(false);
    setError(null);
    setParsed(null);
    setIncludeArchived(true);
    setIncludeTrashed(false);
    setProgress(null);
    setResult(null);
  };

  useEffect(() => {
    if (!isOpen) {
      resetState();
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !importing && !scanning) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, importing, scanning, onClose]);

  const targetImportCount = useMemo(() => {
    if (!parsed) return 0;
    return parsed.notes.filter((n) => {
      if (n.isInTrash && !includeTrashed) return false;
      if (n.isArchived && !includeArchived) return false;
      return true;
    }).length;
  }, [parsed, includeArchived, includeTrashed]);

  if (!isOpen) return null;

  const handleFilesSelected = async (files: File[]) => {
    if (files.length === 0 || scanning || importing) return;
    setError(null);
    setResult(null);
    setScanning(true);
    try {
      const scanResult = await parseGoogleKeepFiles(files);
      if (scanResult.notes.length === 0) {
        setParsed(null);
        setError(
          'No Google Keep notes were found in the selected files. Please select your Google Takeout Keep .zip file or extracted Keep folder.'
        );
      } else {
        setParsed(scanResult);
      }
    } catch (err: any) {
      setParsed(null);
      setError(err?.message || 'Could not read the selected Google Keep export files.');
    } finally {
      setScanning(false);
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (scanning || importing) return;
    try {
      const files = await collectDroppedFiles(e.dataTransfer);
      await handleFilesSelected(files);
    } catch (err: any) {
      setError(err?.message || 'Failed to read dropped files.');
    }
  };

  const handleStartImport = async () => {
    if (!parsed || importing || targetImportCount === 0) return;
    setError(null);
    setImporting(true);
    setProgress({
      completed: 0,
      total: targetImportCount,
      currentTitle: 'Preparing notes...',
      phase: 'creating',
    });

    try {
      const importResult = await importParsedKeepNotes({
        uid,
        notes: parsed.notes,
        existingLabels,
        includeArchived,
        includeTrashed,
        onProgress: setProgress,
        onUpdateLabels,
        onRegisterFallback,
      });
      setResult(importResult);
      onImportComplete?.(importResult);
    } catch (err: any) {
      setError(err?.message || 'Import failed while saving notes.');
    } finally {
      setImporting(false);
    }
  };

  const progressPct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
      : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center sm:p-4 bg-black/55 backdrop-blur-xs"
      onClick={() => {
        if (!importing && !scanning) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-google-keep-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full h-[100dvh] sm:h-auto sm:max-h-[90vh] sm:max-w-2xl sm:rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-800 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-orange-100 dark:bg-orange-950/50 text-orange-600 dark:text-orange-400 flex items-center justify-center shrink-0">
              <Upload className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="import-google-keep-title"
                className="font-display font-bold text-base sm:text-lg text-slate-900 dark:text-white truncate"
              >
                Import from Google Keep
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Bring your notes, checklists, labels, colors, and attachments into Tonygists Keep
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={importing || scanning}
            onClick={onClose}
            aria-label="Close import dialog"
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Instructions */}
          <div className="rounded-xl border border-purple-200/80 dark:border-purple-900/50 bg-purple-50/60 dark:bg-purple-950/20 p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-purple-900 dark:text-purple-200">
                How to export your notes from Google Keep
              </h3>
              <a
                href="https://takeout.google.com"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-semibold text-orange-600 dark:text-orange-400 hover:underline shrink-0"
              >
                Open Google Takeout
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
            <ol className="text-xs text-slate-600 dark:text-slate-300 space-y-1 list-decimal list-inside">
              <li>
                Open <span className="font-medium">Google Takeout</span>, click{' '}
                <span className="font-medium">Deselect all</span>, and check only{' '}
                <span className="font-medium">Keep</span>.
              </li>
              <li>Create and download your export as a <span className="font-medium">.zip</span> archive.</li>
              <li>
                Upload the <span className="font-medium">.zip</span> file below (or select an extracted{' '}
                <span className="font-medium">Keep</span> folder / JSON files).
              </li>
            </ol>
          </div>

          {/* Error banner */}
          {error && (
            <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3.5 flex items-start gap-2.5 text-xs text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Completion View */}
          {result ? (
            <div className="rounded-2xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/25 p-5 space-y-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h3 className="font-display font-bold text-base text-slate-900 dark:text-white">
                    Import Complete
                  </h3>
                  <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300">
                    Imported <span className="font-semibold">{result.importedCount}</span>{' '}
                    {result.importedCount === 1 ? 'note' : 'notes'} safely without modifying any existing notes.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="rounded-xl bg-white dark:bg-[#171920] border border-emerald-200/70 dark:border-emerald-900/40 p-3">
                  <div className="text-lg font-bold tabular-nums text-slate-900 dark:text-white">
                    {result.importedCount}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Notes imported</div>
                </div>
                <div className="rounded-xl bg-white dark:bg-[#171920] border border-emerald-200/70 dark:border-emerald-900/40 p-3">
                  <div className="text-lg font-bold tabular-nums text-slate-900 dark:text-white">
                    {result.attachmentsUploaded}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Media uploaded</div>
                </div>
                <div className="rounded-xl bg-white dark:bg-[#171920] border border-emerald-200/70 dark:border-emerald-900/40 p-3">
                  <div className="text-lg font-bold tabular-nums text-slate-900 dark:text-white">
                    {result.labelsAdded.length}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">New labels</div>
                </div>
              </div>

              {result.attachmentWarnings > 0 && (
                <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 rounded-xl px-3 py-2">
                  {result.attachmentWarnings}{' '}
                  {result.attachmentWarnings === 1 ? 'attachment could not' : 'attachments could not'} be uploaded (unsupported, empty, or over 20 MB), though all note text was imported.
                </p>
              )}
            </div>
          ) : importing && progress ? (
            /* Importing Progress */
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#161820] p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Loader2 className="w-5 h-5 text-orange-500 animate-spin shrink-0" />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      {progress.phase === 'uploading'
                        ? 'Uploading attachments...'
                        : `Importing note ${Math.min(progress.completed + 1, progress.total)} of ${progress.total}`}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      {progress.currentTitle}
                    </div>
                  </div>
                </div>
                <span className="text-xs font-semibold tabular-nums text-orange-600 dark:text-orange-400">
                  {progressPct}%
                </span>
              </div>

              <div className="w-full h-2.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-orange-500 transition-all duration-200"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Please keep this window open until your notes finish syncing to Tonygists Keep Cloud.
              </p>
            </div>
          ) : parsed ? (
            /* Scan Summary & Import Options */
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#161820] p-4 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Ready to import {parsed.summary.total} Google Keep{' '}
                      {parsed.summary.total === 1 ? 'note' : 'notes'}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Existing Tonygists Keep notes will not be modified or replaced.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={resetState}
                    className="text-xs font-semibold text-purple-700 dark:text-purple-300 hover:underline shrink-0"
                  >
                    Choose different files
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="rounded-xl bg-white dark:bg-[#1C1E26] border border-slate-200/80 dark:border-slate-800 p-3">
                    <div className="text-base font-bold tabular-nums">{parsed.summary.active}</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Active notes</div>
                  </div>
                  <div className="rounded-xl bg-white dark:bg-[#1C1E26] border border-slate-200/80 dark:border-slate-800 p-3">
                    <div className="flex items-center gap-1.5 text-base font-bold tabular-nums">
                      <Archive className="w-3.5 h-3.5 text-slate-400" />
                      {parsed.summary.archived}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Archived</div>
                  </div>
                  <div className="rounded-xl bg-white dark:bg-[#1C1E26] border border-slate-200/80 dark:border-slate-800 p-3">
                    <div className="flex items-center gap-1.5 text-base font-bold tabular-nums">
                      <CheckSquare className="w-3.5 h-3.5 text-purple-500" />
                      {parsed.summary.checklists}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Checklists</div>
                  </div>
                  <div className="rounded-xl bg-white dark:bg-[#1C1E26] border border-slate-200/80 dark:border-slate-800 p-3">
                    <div className="flex items-center gap-1.5 text-base font-bold tabular-nums">
                      <ImageIcon className="w-3.5 h-3.5 text-orange-500" />
                      {parsed.summary.attachments}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Attachments</div>
                  </div>
                </div>

                {parsed.labels.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                      <Tag className="w-3.5 h-3.5 text-purple-500" />
                      <span>Labels found ({parsed.labels.length})</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {parsed.labels.slice(0, 16).map((label) => (
                        <span
                          key={label}
                          className="px-2 py-0.5 rounded-md bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 text-[11px] text-slate-700 dark:text-slate-300"
                        >
                          {label}
                        </span>
                      ))}
                      {parsed.labels.length > 16 && (
                        <span className="px-2 py-0.5 text-[11px] text-slate-500">
                          +{parsed.labels.length - 16} more
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {parsed.skippedCount > 0 && (
                  <p className="text-xs text-amber-700 dark:text-amber-300">
                    {parsed.skippedCount} non-note or empty metadata{' '}
                    {parsed.skippedCount === 1 ? 'file was' : 'files were'} skipped automatically.
                  </p>
                )}
              </div>

              {/* Filter Options */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                <label className="flex items-center justify-between gap-3 p-3.5 cursor-pointer">
                  <div className="flex items-center gap-2.5">
                    <Archive className="w-4 h-4 text-slate-500 shrink-0" />
                    <div>
                      <div className="text-sm font-medium">Include archived notes</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        Import {parsed.summary.archived} archived notes into your Archive section
                      </div>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={includeArchived}
                    onChange={(e) => setIncludeArchived(e.target.checked)}
                    className="w-4 h-4 accent-orange-500"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 p-3.5 cursor-pointer">
                  <div className="flex items-center gap-2.5">
                    <Trash2 className="w-4 h-4 text-slate-500 shrink-0" />
                    <div>
                      <div className="text-sm font-medium">Include trashed notes</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        Import {parsed.summary.trashed} notes into Trash
                      </div>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={includeTrashed}
                    onChange={(e) => setIncludeTrashed(e.target.checked)}
                    className="w-4 h-4 accent-orange-500"
                  />
                </label>
              </div>
            </div>
          ) : (
            /* Dropzone & File/Folder Pickers */
            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!scanning) setDragActive(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setDragActive(false);
              }}
              onDrop={handleDrop}
              className={`rounded-2xl border-2 border-dashed p-6 sm:p-8 text-center transition-colors ${
                dragActive
                  ? 'border-orange-500 bg-orange-50/70 dark:bg-orange-950/20'
                  : 'border-slate-300 dark:border-slate-700 bg-slate-50/60 dark:bg-[#161820]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".zip,.json,.html,.htm,image/*,audio/*"
                className="hidden"
                onChange={(e) => {
                  const chosen = Array.from(e.target.files || []);
                  e.target.value = '';
                  handleFilesSelected(chosen);
                }}
              />
              <input
                ref={folderInputRef}
                type="file"
                multiple
                {...({ webkitdirectory: '', directory: '' } as any)}
                className="hidden"
                onChange={(e) => {
                  const chosen = Array.from(e.target.files || []);
                  e.target.value = '';
                  handleFilesSelected(chosen);
                }}
              />

              {scanning ? (
                <div className="py-4 flex flex-col items-center gap-3">
                  <Loader2 className="w-8 h-8 text-orange-500 animate-spin" />
                  <div className="text-sm font-semibold">Scanning Google Keep export...</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Reading notes, checklists, labels, and media attachments
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="w-12 h-12 rounded-2xl bg-orange-100 dark:bg-orange-950/40 text-orange-600 dark:text-orange-400 mx-auto flex items-center justify-center">
                    <FileArchive className="w-6 h-6" />
                  </div>
                  <div className="space-y-1">
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      Drop your Google Takeout .zip or Keep folder here
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Supports Takeout <span className="font-medium">.zip</span> archives,{' '}
                      <span className="font-medium">.json</span> / <span className="font-medium">.html</span> notes, and image/audio attachments
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      Select .zip or Files
                    </button>
                    <button
                      type="button"
                      onClick={() => folderInputRef.current?.click()}
                      className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#1C1E26] hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      Select Keep Folder
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2.5 shrink-0 pb-[calc(0.875rem+env(safe-area-inset-bottom))] sm:pb-3.5">
          {result ? (
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-semibold"
            >
              Done
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={importing || scanning}
                onClick={onClose}
                className="px-4 py-2 rounded-xl text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
              >
                Cancel
              </button>
              {parsed && (
                <button
                  type="button"
                  disabled={importing || targetImportCount === 0}
                  onClick={handleStartImport}
                  className="px-5 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-40 text-white text-sm font-semibold inline-flex items-center gap-2"
                >
                  {importing && <Loader2 className="w-4 h-4 animate-spin" />}
                  Import {targetImportCount} {targetImportCount === 1 ? 'Note' : 'Notes'}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
