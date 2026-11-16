import React from 'react';
import { X } from 'lucide-react';

interface AboutKeepModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const AboutKeepModal: React.FC<AboutKeepModalProps> = ({ isOpen, onClose }) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <img
              src="/assets/aistudio/Screenshot_20261113-102604_174223c0.jpg"
              alt="Tonygists Keep"
              referrerPolicy="no-referrer"
              className="w-10 h-10 rounded-xl object-cover"
            />
            <div>
              <h2 className="font-display font-bold text-lg">Tonygists Keep</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Developer: Tony G Media and Tech Hub
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close about dialog"
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-2.5 text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
          <p>
            Tonygists Keep is your unified cloud notes workspace across Android (keep.tonymedia)
            and the web. Sign in with your Google account to access the exact same notes, checklists,
            labels, colors, drawings, audio memos, and reminders everywhere.
          </p>
          <ul className="list-disc pl-5 space-y-1 text-xs text-slate-600 dark:text-slate-400">
            <li>Real-time bidirectional cloud sync with offline local caching.</li>
            <li>Configurable Trash retention (default 30 days) matching Android settings.</li>
            <li>Strict user isolation powered by Firebase Authentication &amp; Cloud Firestore.</li>
          </ul>
        </div>

        <div className="pt-2 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-semibold"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
