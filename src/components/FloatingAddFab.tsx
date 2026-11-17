import React, { useState } from 'react';
import {
  CheckSquare,
  Crown,
  FileText,
  Image as ImageIcon,
  Mic,
  PenTool,
  Plus,
  X,
} from 'lucide-react';
import type { NoteType } from '../types';

interface FloatingAddFabProps {
  onCreateNote: (type: NoteType) => void;
  hasPremiumAccess?: boolean;
}

export const FloatingAddFab: React.FC<FloatingAddFabProps> = ({
  onCreateNote,
  hasPremiumAccess = true,
}) => {
  const [expanded, setExpanded] = useState(false);

  const options: Array<{
    type: NoteType;
    label: string;
    icon: React.ReactNode;
    requiresPremium?: boolean;
  }> = [
    {
      type: 'image',
      label: 'Image',
      icon: <ImageIcon className="w-5 h-5" />,
      requiresPremium: true,
    },
    { type: 'drawing', label: 'Drawing', icon: <PenTool className="w-5 h-5" /> },
    {
      type: 'audio',
      label: 'Audio',
      icon: <Mic className="w-5 h-5" />,
      requiresPremium: true,
    },
    { type: 'list', label: 'List', icon: <CheckSquare className="w-5 h-5" /> },
    { type: 'text', label: 'Text', icon: <FileText className="w-5 h-5" /> },
  ];

  return (
    <>
      {expanded && (
        <div
          className="fixed inset-0 z-30 bg-black/25 backdrop-blur-[1px]"
          onClick={() => setExpanded(false)}
          aria-hidden="true"
        />
      )}

      <div className="fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom))] right-4 sm:bottom-8 sm:right-8 z-40 flex flex-col items-end gap-3">
        {expanded && (
          <div className="flex flex-col items-end gap-2.5 mb-1">
            {options.map((opt) => {
              const showLockBadge = Boolean(opt.requiresPremium && !hasPremiumAccess);
              return (
                <button
                  key={opt.type}
                  type="button"
                  onClick={() => {
                    setExpanded(false);
                    onCreateNote(opt.type);
                  }}
                  className="flex items-center gap-3 group focus:outline-none"
                >
                  <span className="px-3.5 py-2 rounded-xl bg-white dark:bg-[#232631] text-slate-900 dark:text-slate-100 text-sm font-semibold shadow-lg border border-slate-200 dark:border-slate-700 group-hover:border-orange-400 transition flex items-center gap-1.5">
                    <span>{opt.label}</span>
                    {showLockBadge && (
                      <Crown className="w-3.5 h-3.5 text-amber-500 shrink-0" aria-label="Premium" />
                    )}
                  </span>
                  <span className="w-12 h-12 rounded-2xl bg-orange-500 hover:bg-orange-600 text-white shadow-lg flex items-center justify-center transition-transform group-hover:scale-105">
                    {opt.icon}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-label={expanded ? 'Close note creation menu' : 'Create new note'}
          className="w-14 h-14 rounded-2xl bg-orange-500 hover:bg-orange-600 active:scale-95 text-white shadow-xl shadow-orange-500/30 flex items-center justify-center transition-all"
        >
          {expanded ? <X className="w-6 h-6" /> : <Plus className="w-7 h-7" />}
        </button>
      </div>
    </>
  );
};
