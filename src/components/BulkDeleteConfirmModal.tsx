import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RotateCcw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';

export type BulkDeleteModalMode =
  | 'trash_selected'
  | 'delete_forever_selected'
  | 'restore_selected'
  | 'empty_trash'
  | 'delete_all_notes';

interface BulkDeleteConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  mode: BulkDeleteModalMode;
  targetCount: number;
  userEmail: string;
  isProcessing: boolean;
  progress?: { current: number; total: number } | null;
  onConfirm: (options?: { deleteAllMode?: 'trash' | 'forever' }) => Promise<void> | void;
}

export const BulkDeleteConfirmModal: React.FC<BulkDeleteConfirmModalProps> = ({
  isOpen,
  onClose,
  mode,
  targetCount,
  userEmail,
  isProcessing,
  progress,
  onConfirm,
}) => {
  const [deleteAllOption, setDeleteAllOption] = useState<'trash' | 'forever'>('trash');
  const [typedConfirmation, setTypedConfirmation] = useState('');
  const [acknowledgedSafety, setAcknowledgedSafety] = useState(false);

  if (!isOpen) return null;

  const requiresTyping = mode === 'delete_all_notes' && deleteAllOption === 'forever';
  const isConfirmDisabled =
    isProcessing ||
    targetCount === 0 ||
    (requiresTyping && typedConfirmation.trim().toUpperCase() !== 'DELETE ALL') ||
    (mode === 'delete_all_notes' && deleteAllOption === 'forever' && !acknowledgedSafety);

  const handleExecute = async () => {
    if (isConfirmDisabled) return;
    await onConfirm({
      deleteAllMode: mode === 'delete_all_notes' ? deleteAllOption : undefined,
    });
  };

  const pct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.current / progress.total) * 100))
      : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bulk-delete-title"
    >
      <div
        className="w-full max-w-lg rounded-2xl bg-white dark:bg-[#1E2028] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 dark:border-slate-800/80">
          <div className="flex items-center gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                mode === 'restore_selected'
                  ? 'bg-purple-100 dark:bg-purple-900/40 text-purple-600 dark:text-purple-300'
                  : mode === 'delete_all_notes' || mode === 'delete_forever_selected' || mode === 'empty_trash'
                    ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400'
                    : 'bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400'
              }`}
            >
              {mode === 'restore_selected' ? (
                <RotateCcw className="w-5 h-5" />
              ) : mode === 'delete_all_notes' ? (
                <ShieldAlert className="w-5 h-5" />
              ) : (
                <Trash2 className="w-5 h-5" />
              )}
            </div>
            <div>
              <h2
                id="bulk-delete-title"
                className="font-display font-semibold text-base sm:text-lg text-slate-900 dark:text-slate-100"
              >
                {mode === 'restore_selected' && `Restore ${targetCount} selected ${targetCount === 1 ? 'note' : 'notes'}?`}
                {mode === 'trash_selected' && `Move ${targetCount} selected ${targetCount === 1 ? 'note' : 'notes'} to Trash?`}
                {mode === 'delete_forever_selected' && `Delete ${targetCount} selected ${targetCount === 1 ? 'note' : 'notes'} forever?`}
                {mode === 'empty_trash' && `Empty Trash (${targetCount} ${targetCount === 1 ? 'note' : 'notes'})?`}
                {mode === 'delete_all_notes' && 'Delete All Notes'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Account: {userEmail}
              </p>
            </div>
          </div>

          {!isProcessing && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              aria-label="Close dialog"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Content Body */}
        <div className="p-6 space-y-4 text-sm text-slate-600 dark:text-slate-300">
          {mode === 'trash_selected' && (
            <p>
              Moving <strong className="text-slate-900 dark:text-slate-100 font-semibold">{targetCount} selected {targetCount === 1 ? 'note' : 'notes'}</strong> to Trash will remove them from your active workspace and automatically synchronize the change with the Tonygists Keep Android app. You can restore them from Trash anytime before expiration.
            </p>
          )}

          {mode === 'restore_selected' && (
            <p>
              Restore <strong className="text-slate-900 dark:text-slate-100 font-semibold">{targetCount} selected {targetCount === 1 ? 'note' : 'notes'}</strong> back to your active notes list across all connected devices.
            </p>
          )}

          {mode === 'delete_forever_selected' && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 flex items-start gap-3 text-rose-800 dark:text-rose-200 text-xs sm:text-sm">
                <AlertTriangle className="w-5 h-5 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
                <div>
                  <p className="font-semibold">Permanent deletion cannot be undone.</p>
                  <p className="mt-0.5 text-xs text-rose-700 dark:text-rose-300">
                    These notes and their associated attachments will be permanently removed from this browser, the Tonygists Keep Android mobile app, and cloud servers.
                  </p>
                </div>
              </div>
              <p>
                Are you sure you want to delete these <strong className="text-slate-900 dark:text-slate-100 font-semibold">{targetCount} notes</strong> permanently?
              </p>
            </div>
          )}

          {mode === 'empty_trash' && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 flex items-start gap-3 text-rose-800 dark:text-rose-200 text-xs sm:text-sm">
                <AlertTriangle className="w-5 h-5 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
                <div>
                  <p className="font-semibold">All items in Trash will be permanently deleted.</p>
                  <p className="mt-0.5 text-xs text-rose-700 dark:text-rose-300">
                    Emptying the trash removes all {targetCount} notes forever from all synchronized devices.
                  </p>
                </div>
              </div>
            </div>
          )}

          {mode === 'delete_all_notes' && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-amber-900 dark:text-amber-200 text-xs sm:text-sm flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
                <div>
                  <p className="font-semibold">Account-wide operation ({targetCount} total notes)</p>
                  <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
                    You are about to delete all notes in your Tonygists Keep account (<strong>{userEmail}</strong>). This action will affect all your connected devices including the Android mobile app.
                  </p>
                </div>
              </div>

              {/* Mode choice */}
              <div className="space-y-2">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Select deletion method:
                </label>
                <div className="grid grid-cols-1 gap-2">
                  <label
                    className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                      deleteAllOption === 'trash'
                        ? 'border-purple-500 bg-purple-50/60 dark:bg-purple-950/30 text-purple-950 dark:text-purple-100'
                        : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="deleteAllChoice"
                      value="trash"
                      checked={deleteAllOption === 'trash'}
                      onChange={() => setDeleteAllOption('trash')}
                      disabled={isProcessing}
                      className="mt-1 text-purple-600 focus:ring-purple-500"
                    />
                    <div>
                      <div className="font-semibold text-sm">Move all notes to Trash (Recommended)</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Safely cleans your workspace while letting you restore notes from Trash if you change your mind.
                      </div>
                    </div>
                  </label>

                  <label
                    className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                      deleteAllOption === 'forever'
                        ? 'border-rose-500 bg-rose-50/60 dark:bg-rose-950/30 text-rose-950 dark:text-rose-100'
                        : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="deleteAllChoice"
                      value="forever"
                      checked={deleteAllOption === 'forever'}
                      onChange={() => setDeleteAllOption('forever')}
                      disabled={isProcessing}
                      className="mt-1 text-rose-600 focus:ring-rose-500"
                    />
                    <div>
                      <div className="font-semibold text-sm text-rose-600 dark:text-rose-400">
                        Permanently delete all notes forever
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Irreversible. Destroys all notes and attachments and writes tombstones across all devices.
                      </div>
                    </div>
                  </label>
                </div>
              </div>

              {/* Extra safety guard for permanent wipe */}
              {deleteAllOption === 'forever' && (
                <div className="p-3.5 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50/50 dark:bg-rose-950/20 space-y-3">
                  <label className="flex items-start gap-2.5 cursor-pointer text-xs text-rose-900 dark:text-rose-200">
                    <input
                      type="checkbox"
                      checked={acknowledgedSafety}
                      onChange={(e) => setAcknowledgedSafety(e.target.checked)}
                      disabled={isProcessing}
                      className="mt-0.5 rounded text-rose-600 focus:ring-rose-500"
                    />
                    <span>
                      I understand that this permanently deletes all my notes on all devices and cannot be undone.
                    </span>
                  </label>

                  <div>
                    <label className="block text-xs font-semibold text-rose-800 dark:text-rose-300 mb-1">
                      Type <strong className="underline">DELETE ALL</strong> to confirm:
                    </label>
                    <input
                      type="text"
                      value={typedConfirmation}
                      onChange={(e) => setTypedConfirmation(e.target.value)}
                      placeholder="DELETE ALL"
                      disabled={isProcessing}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-[#171920] text-slate-900 dark:text-slate-100 uppercase focus:outline-none focus:ring-2 focus:ring-rose-500"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Progress Indicator */}
          {isProcessing && (
            <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                  <Loader2 className="w-4 h-4 animate-spin text-purple-600" />
                  Processing deletion...
                </span>
                <span className="text-slate-500 tabular-nums">
                  {progress ? `${progress.current} / ${progress.total} (${pct}%)` : 'Working...'}
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-purple-600 to-rose-600 transition-all duration-200"
                  style={{ width: `${Math.max(5, pct)}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Footer Buttons */}
        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-slate-100 dark:border-slate-800/80 bg-slate-50/50 dark:bg-[#1A1C24]/50">
          <button
            type="button"
            onClick={onClose}
            disabled={isProcessing}
            className="px-4 py-2 text-sm font-medium rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 disabled:opacity-50 transition-colors"
          >
            Cancel
          </button>

          <button
            type="button"
            onClick={handleExecute}
            disabled={isConfirmDisabled}
            className={`px-5 py-2 text-sm font-semibold rounded-xl text-white shadow-xs transition-all flex items-center gap-2 ${
              mode === 'restore_selected'
                ? 'bg-purple-600 hover:bg-purple-700 disabled:opacity-50'
                : mode === 'trash_selected' || (mode === 'delete_all_notes' && deleteAllOption === 'trash')
                  ? 'bg-amber-600 hover:bg-amber-700 disabled:opacity-50'
                  : 'bg-rose-600 hover:bg-rose-700 disabled:opacity-50'
            }`}
          >
            {isProcessing && <Loader2 className="w-4 h-4 animate-spin" />}
            {mode === 'restore_selected' && `Restore ${targetCount} Notes`}
            {mode === 'trash_selected' && `Move ${targetCount} Notes to Trash`}
            {mode === 'delete_forever_selected' && `Delete ${targetCount} Notes Forever`}
            {mode === 'empty_trash' && `Empty Trash (${targetCount})`}
            {mode === 'delete_all_notes' &&
              (deleteAllOption === 'trash'
                ? `Move All ${targetCount} Notes to Trash`
                : `Delete All ${targetCount} Notes Forever`)}
          </button>
        </div>
      </div>
    </div>
  );
};
