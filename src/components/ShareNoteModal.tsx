import React, { useEffect, useState } from 'react';
import { Check, Copy, Globe, Lock, ShieldOff, Users, X } from 'lucide-react';
import { api } from '../lib/api';
import { copyTextToClipboard } from '../lib/clipboard';
import type { Note, ShareInfo } from '../types';

interface ShareNoteModalProps {
  note: Note;
  shareInfo: ShareInfo | null;
  isOpen: boolean;
  onClose: () => void;
  onShareUpdated: (share: ShareInfo | null) => void;
}

export const ShareNoteModal: React.FC<ShareNoteModalProps> = ({
  note,
  shareInfo,
  isOpen,
  onClose,
  onShareUpdated,
}) => {
  const existing = shareInfo && !shareInfo.isRevoked ? shareInfo : null;
  const [accessMode, setAccessMode] = useState<'restricted' | 'link_readonly' | 'link_edit'>(
    existing?.accessMode || 'restricted'
  );
  const [emailsInput, setEmailsInput] = useState(
    existing?.allowedEmails?.join(', ') || ''
  );
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setAccessMode(existing?.accessMode || 'restricted');
      setEmailsInput(existing?.allowedEmails?.join(', ') || '');
      setError(null);
    }
  }, [isOpen, existing?.accessMode, existing?.allowedEmails]);

  if (!isOpen) return null;

  const shareUrl = existing
    ? `${window.location.origin}/?shared=${encodeURIComponent(existing.shareToken)}`
    : '';

  const handleSaveShare = async () => {
    setSaving(true);
    setError(null);
    try {
      const allowedEmails = emailsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.shareNote({
        noteId: note.id,
        accessMode,
        allowedEmails,
        noteSnapshot: note,
      });
      onShareUpdated(res.shareInfo);
    } catch (err: any) {
      setError(err?.message || 'Failed to update sharing settings');
    } finally {
      setSaving(false);
    }
  };

  const handleRevoke = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.revokeShare(note.id);
      onShareUpdated(null);
    } catch (err: any) {
      setError(err?.message || 'Failed to revoke sharing');
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    if (!shareUrl) return;
    const res = await copyTextToClipboard(shareUrl);
    if (res.ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } else {
      setError(res.error || 'Unable to copy share link automatically. Please copy it manually.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Users className="w-5 h-5 text-purple-600 dark:text-purple-400" />
            <h2 className="font-display font-semibold text-lg">Share note</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share dialog"
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400">
          Private notes are never publicly accessible unless you explicitly create a share link below.
        </p>

        <div className="space-y-2">
          <label className="flex items-start gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50">
            <input
              type="radio"
              name="accessMode"
              checked={accessMode === 'restricted'}
              onChange={() => setAccessMode('restricted')}
              className="mt-1 accent-purple-600"
            />
            <div className="text-sm">
              <div className="font-semibold flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-purple-600" />
                Restricted (specific Google accounts)
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Only signed-in users whose email matches below can open the link.
              </p>
            </div>
          </label>

          <label className="flex items-start gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50">
            <input
              type="radio"
              name="accessMode"
              checked={accessMode === 'link_readonly'}
              onChange={() => setAccessMode('link_readonly')}
              className="mt-1 accent-purple-600"
            />
            <div className="text-sm">
              <div className="font-semibold flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-slate-500" />
                Anyone with link (Read-only)
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Viewers can read the note and cloud attachments without editing.
              </p>
            </div>
          </label>

          <label className="flex items-start gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50">
            <input
              type="radio"
              name="accessMode"
              checked={accessMode === 'link_edit'}
              onChange={() => setAccessMode('link_edit')}
              className="mt-1 accent-purple-600"
            />
            <div className="text-sm">
              <div className="font-semibold flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-orange-500" />
                Anyone with link (Can edit)
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Collaborators with the link can edit title, text, and checklist items.
              </p>
            </div>
          </label>
        </div>

        {accessMode === 'restricted' && (
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Allowed Google email addresses (comma-separated)
            </label>
            <input
              type="text"
              value={emailsInput}
              onChange={(e) => setEmailsInput(e.target.value)}
              placeholder="colleague@gmail.com, partner@company.com"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
            />
          </div>
        )}

        {error && (
          <p className="text-xs text-red-600 dark:text-red-400">{error}</p>
        )}

        {existing && (
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
            <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              Active Share Link
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={shareUrl}
                className="flex-1 text-xs font-mono bg-white dark:bg-slate-800 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 truncate"
              />
              <button
                type="button"
                onClick={handleCopy}
                className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-700 text-white text-xs font-semibold flex items-center gap-1 shrink-0"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
          {existing ? (
            <button
              type="button"
              onClick={handleRevoke}
              disabled={saving}
              className="px-3 py-2 rounded-xl text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center gap-1.5"
            >
              <ShieldOff className="w-4 h-4" />
              Revoke link
            </button>
          ) : (
            <div />
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Close
            </button>
            <button
              type="button"
              onClick={handleSaveShare}
              disabled={saving}
              className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-semibold disabled:opacity-50"
            >
              {saving ? 'Saving...' : existing ? 'Update sharing' : 'Create link'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
