import React, { useState } from 'react';
import { Check, Plus, Tag, Trash2, X } from 'lucide-react';

interface EditLabelsModalProps {
  isOpen: boolean;
  onClose: () => void;
  labels: string[];
  onCreateLabel: (name: string) => Promise<void>;
  onRenameLabel: (oldName: string, newName: string) => Promise<void>;
  onDeleteLabel: (name: string) => Promise<void>;
}

export const EditLabelsModal: React.FC<EditLabelsModalProps> = ({
  isOpen,
  onClose,
  labels,
  onCreateLabel,
  onRenameLabel,
  onDeleteLabel,
}) => {
  const [newName, setNewName] = useState('');
  const [editingLabel, setEditingLabel] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!isOpen) return null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    if (labels.some((l) => l.toLowerCase() === trimmed.toLowerCase())) {
      setError('A label with that name already exists');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCreateLabel(trimmed);
      setNewName('');
    } catch (err: any) {
      setError(err?.message || 'Failed to create label');
    } finally {
      setBusy(false);
    }
  };

  const handleRename = async (oldName: string) => {
    const trimmed = editingName.trim();
    if (!trimmed) return;
    if (
      trimmed.toLowerCase() !== oldName.toLowerCase() &&
      labels.some((l) => l.toLowerCase() === trimmed.toLowerCase())
    ) {
      setError('Another label already uses this name');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onRenameLabel(oldName, trimmed);
      setEditingLabel(null);
    } catch (err: any) {
      setError(err?.message || 'Failed to rename label');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
      <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100 dark:border-slate-800">
          <h2 className="font-display font-semibold text-base">Edit labels</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close edit labels"
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={handleCreate}
          className="flex items-center gap-2 px-4 py-3 border-b border-slate-100 dark:border-slate-800"
        >
          <Plus className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Create new label"
            maxLength={48}
            className="flex-1 bg-transparent text-sm focus:outline-none text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
          />
          <button
            type="submit"
            disabled={busy || !newName.trim()}
            className="p-1.5 rounded-lg text-purple-600 dark:text-purple-400 hover:bg-purple-50 dark:hover:bg-purple-900/30 disabled:opacity-40"
          >
            <Check className="w-4 h-4" />
          </button>
        </form>

        {error && (
          <div className="px-4 py-2 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40">
            {error}
          </div>
        )}

        <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
          {labels.map((label) => (
            <div key={label} className="flex items-center gap-2 px-4 py-2.5">
              <button
                type="button"
                onClick={() => onDeleteLabel(label)}
                disabled={busy}
                title="Delete label"
                className="p-1.5 rounded-full text-slate-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40"
              >
                <Trash2 className="w-4 h-4" />
              </button>

              {editingLabel === label ? (
                <input
                  type="text"
                  value={editingName}
                  onChange={(e) => setEditingName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleRename(label);
                    if (e.key === 'Escape') setEditingLabel(null);
                  }}
                  autoFocus
                  className="flex-1 bg-slate-100 dark:bg-slate-800 px-2 py-1 rounded text-sm focus:outline-none"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setEditingLabel(label);
                    setEditingName(label);
                  }}
                  className="flex-1 text-left text-sm font-medium text-slate-800 dark:text-slate-200 flex items-center gap-2 truncate"
                >
                  <Tag className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">{label}</span>
                </button>
              )}

              {editingLabel === label && (
                <button
                  type="button"
                  onClick={() => handleRename(label)}
                  disabled={busy}
                  className="p-1.5 rounded-lg text-purple-600 dark:text-purple-400"
                >
                  <Check className="w-4 h-4" />
                </button>
              )}
            </div>
          ))}
        </div>

        <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-sm font-medium rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
