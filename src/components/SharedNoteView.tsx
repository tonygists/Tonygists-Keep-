import React, { useEffect, useState } from 'react';
import { ArrowLeft, CheckSquare, Lock, Mic, Square } from 'lucide-react';
import { api, isCloudHttpUri } from '../lib/api';
import { getNoteColorClasses } from '../lib/colors';
import type { Note } from '../types';
import { HighlightedText } from './HighlightedText';

interface SharedNoteViewProps {
  shareToken: string;
  onExit: () => void;
  onRequestSignIn: () => void;
}

export const SharedNoteView: React.FC<SharedNoteViewProps> = ({
  shareToken,
  onExit,
  onRequestSignIn,
}) => {
  const [note, setNote] = useState<Note | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [ownerName, setOwnerName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [requiresAuth, setRequiresAuth] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getSharedNote(shareToken);
      setNote(res.note);
      setCanEdit(res.canEdit);
      setOwnerName(res.ownerName);
      setRequiresAuth(false);
    } catch (err: any) {
      setError(err?.message || 'Unable to load shared note');
      setRequiresAuth(Boolean(err?.data?.requiresAuth));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [shareToken]);

  const handleSavePatch = async (patch: Partial<Pick<Note, 'title' | 'content' | 'checklist'>>) => {
    if (!note || !canEdit) return;
    setSaving(true);
    try {
      const res = await api.updateSharedNote(shareToken, patch);
      setNote(res.note);
    } finally {
      setSaving(false);
    }
  };

  const cloudImages = note ? note.imageUris.filter(isCloudHttpUri) : [];
  const cloudDrawings = note ? note.drawingUris.filter(isCloudHttpUri) : [];
  const cloudAudio = note ? note.audioUris.filter(isCloudHttpUri) : [];

  return (
    <div className="min-h-screen bg-[#F8F9FA] dark:bg-[#121318] text-slate-900 dark:text-slate-100 p-4 sm:p-8">
      <div className="max-w-2xl mx-auto space-y-4">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={onExit}
            className="flex items-center gap-2 px-3 py-2 rounded-xl hover:bg-slate-200/70 dark:hover:bg-slate-800 text-sm font-medium"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Tonygists Keep
          </button>
          {saving && <span className="text-xs text-slate-500">Saving...</span>}
        </div>

        {loading && (
          <div className="rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-800 p-8 text-center text-sm text-slate-500">
            Loading shared note...
          </div>
        )}

        {error && (
          <div className="rounded-2xl bg-white dark:bg-[#1C1E26] border border-red-200 dark:border-red-900 p-6 space-y-4 text-center">
            <Lock className="w-8 h-8 text-purple-600 mx-auto" />
            <p className="text-sm font-medium">{error}</p>
            {requiresAuth && (
              <button
                type="button"
                onClick={onRequestSignIn}
                className="px-5 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-semibold"
              >
                Sign in with Google
              </button>
            )}
          </div>
        )}

        {note && (
          <div
            className={`rounded-3xl border p-6 space-y-4 shadow-sm ${getNoteColorClasses(
              note.color
            )}`}
          >
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 border-b border-black/5 dark:border-white/10 pb-2">
              <span>Shared by {ownerName}</span>
              <span>{canEdit ? 'Can edit' : 'Read-only'}</span>
            </div>

            {cloudImages.map((uri, idx) => (
              <img
                key={`${uri}-${idx}`}
                src={uri}
                alt={note.title || 'Shared attachment'}
                referrerPolicy="no-referrer"
                className="w-full max-h-80 object-cover rounded-xl"
              />
            ))}

            {cloudDrawings.map((uri, idx) => (
              <img
                key={`drawing-${uri}-${idx}`}
                src={uri}
                alt={note.title ? `${note.title} drawing` : 'Shared drawing'}
                referrerPolicy="no-referrer"
                className="w-full max-h-80 object-contain rounded-xl bg-white border border-black/10 p-1"
              />
            ))}

            {cloudAudio.map((uri, idx) => (
              <div
                key={`${uri}-${idx}`}
                className="rounded-xl bg-black/5 dark:bg-white/10 p-3 flex items-center gap-3"
              >
                <Mic className="w-4 h-4 text-orange-500 shrink-0" />
                <audio controls src={uri} className="w-full h-9" />
              </div>
            ))}

            {canEdit ? (
              <input
                type="text"
                value={note.title}
                onChange={(e) => {
                  const title = e.target.value;
                  setNote({ ...note, title });
                  handleSavePatch({ title });
                }}
                placeholder="Title"
                className="w-full bg-transparent font-display text-2xl font-bold focus:outline-none"
              />
            ) : (
              <h1 className="font-display text-2xl font-bold select-text">
                {note.title ? <HighlightedText text={note.title} query="" /> : 'Untitled note'}
              </h1>
            )}

            {note.checklist.length > 0 ? (
              <div className="space-y-2">
                {note.checklist.map((item) => (
                  <div key={item.id} className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!canEdit}
                      onClick={() => {
                        const updated = note.checklist.map((c) =>
                          c.id === item.id ? { ...c, isChecked: !c.isChecked } : c
                        );
                        setNote({ ...note, checklist: updated });
                        handleSavePatch({ checklist: updated });
                      }}
                      className="p-1"
                    >
                      {item.isChecked ? (
                        <CheckSquare className="w-4 h-4 text-purple-600" />
                      ) : (
                        <Square className="w-4 h-4 text-slate-500" />
                      )}
                    </button>
                    <span className={`select-text ${item.isChecked ? 'line-through opacity-60 text-sm' : 'text-sm'}`}>
                      <HighlightedText text={item.text} query="" />
                    </span>
                  </div>
                ))}
              </div>
            ) : canEdit ? (
              <textarea
                value={note.content}
                onChange={(e) => {
                  const content = e.target.value;
                  setNote({ ...note, content });
                  handleSavePatch({ content });
                }}
                rows={8}
                className="w-full bg-transparent text-sm sm:text-base focus:outline-none resize-y"
              />
            ) : (
              <p className="text-sm sm:text-base whitespace-pre-wrap break-words leading-relaxed select-text">
                <HighlightedText text={note.content} query="" />
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
