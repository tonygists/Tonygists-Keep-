import React from 'react';
import {
  Archive,
  Bell,
  Crown,
  Download,
  Info,
  Lightbulb,
  Megaphone,
  Pencil,
  Settings,
  Smartphone,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { NavSection } from '../types';

interface SideDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  activeSection: NavSection;
  activeLabel: string;
  labels: string[];
  onSelectSection: (section: NavSection, labelName?: string) => void;
  onOpenEditLabels: () => void;
  isAdmin?: boolean;
  onOpenAdminApk?: () => void;
  onOpenAdminPromotions?: () => void;
  hasActiveApk?: boolean;
  hasPremiumAccess?: boolean;
  onOpenUpgrade?: () => void;
  onOpenAbout: () => void;
  onOpenSettings: () => void;
}

export const SideDrawer: React.FC<SideDrawerProps> = ({
  isOpen,
  onClose,
  activeSection,
  activeLabel,
  labels,
  onSelectSection,
  onOpenEditLabels,
  isAdmin,
  onOpenAdminApk,
  onOpenAdminPromotions,
  hasActiveApk,
  hasPremiumAccess,
  onOpenUpgrade,
  onOpenAbout,
  onOpenSettings,
}) => {
  const navBtnClass = (active: boolean) =>
    `w-full flex items-center gap-3.5 px-4 py-3 rounded-r-full text-sm font-medium transition-colors min-h-[44px] ${
      active
        ? 'bg-purple-100 text-purple-900 dark:bg-purple-900/40 dark:text-purple-100 font-semibold'
        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
    }`;

  const content = (
    <div className="flex flex-col h-full bg-white dark:bg-[#171920] text-slate-900 dark:text-slate-100 select-none">
      <div className="flex items-center justify-between px-4 py-4 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-3">
          <img
            src="/assets/aistudio/Screenshot_20261113-102604_174223c0.jpg"
            alt="Tonygists Keep"
            referrerPolicy="no-referrer"
            className="w-8 h-8 rounded-lg object-cover"
          />
          <span className="font-display text-lg font-bold tracking-tight">
            Tonygists Keep
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close navigation menu"
          className="lg:hidden min-w-[40px] min-h-[40px] flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto py-2 pr-3 space-y-0.5">
        <button
          type="button"
          onClick={() => {
            onSelectSection('notes');
            onClose();
          }}
          className={navBtnClass(activeSection === 'notes')}
        >
          <Lightbulb className="w-5 h-5 shrink-0" />
          <span>Notes</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectSection('reminders');
            onClose();
          }}
          className={navBtnClass(activeSection === 'reminders')}
        >
          <Bell className="w-5 h-5 shrink-0" />
          <span>Reminders</span>
        </button>

        <div className="my-2 border-t border-slate-100 dark:border-slate-800 pt-2">
          <div className="flex items-center justify-between px-4 py-1.5">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Labels
            </span>
            <button
              type="button"
              onClick={() => {
                onOpenEditLabels();
                onClose();
              }}
              className="text-xs font-medium text-purple-700 dark:text-purple-300 hover:underline px-2 py-1 rounded"
            >
              Edit
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              onOpenEditLabels();
              onClose();
            }}
            className={navBtnClass(false)}
          >
            <Pencil className="w-5 h-5 shrink-0" />
            <span>Edit labels</span>
          </button>

          {labels.map((label) => (
            <button
              key={label}
              type="button"
              onClick={() => {
                onSelectSection('label', label);
                onClose();
              }}
              className={navBtnClass(activeSection === 'label' && activeLabel === label)}
            >
              <Tag className="w-5 h-5 shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          ))}
        </div>

        <div className="my-2 border-t border-slate-100 dark:border-slate-800 pt-2">
          <button
            type="button"
            onClick={() => {
              onSelectSection('archive');
              onClose();
            }}
            className={navBtnClass(activeSection === 'archive')}
          >
            <Archive className="w-5 h-5 shrink-0" />
            <span>Archive</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onSelectSection('trash');
              onClose();
            }}
            className={navBtnClass(activeSection === 'trash')}
          >
            <Trash2 className="w-5 h-5 shrink-0" />
            <span>Trash</span>
          </button>
        </div>

        <div className="my-2 border-t border-slate-100 dark:border-slate-800 pt-2">
          {isAdmin && onOpenAdminApk && (
            <button
              type="button"
              onClick={() => {
                onOpenAdminApk();
                onClose();
              }}
              className={navBtnClass(false)}
            >
              <Smartphone className="w-5 h-5 shrink-0 text-orange-500" />
              <span className="leading-snug text-left">Android App Download Management</span>
            </button>
          )}

          {isAdmin && onOpenAdminPromotions && (
            <button
              type="button"
              onClick={() => {
                onOpenAdminPromotions();
                onClose();
              }}
              className={navBtnClass(false)}
            >
              <Megaphone className="w-5 h-5 shrink-0 text-amber-500" />
              <span className="leading-snug text-left">Homepage Promotions</span>
            </button>
          )}

          {hasActiveApk && (
            <a
              href="/api/download/apk"
              onClick={onClose}
              className={navBtnClass(false)}
            >
              <Download className="w-5 h-5 shrink-0 text-orange-500" />
              <span>Download Android App</span>
            </a>
          )}

          {onOpenUpgrade && (
            <button
              type="button"
              onClick={() => {
                onOpenUpgrade();
                onClose();
              }}
              className={navBtnClass(false)}
            >
              <Crown className="w-5 h-5 shrink-0 text-amber-500" />
              <span>{hasPremiumAccess ? 'Premium & Access' : 'Upgrade to Premium'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              onOpenAbout();
              onClose();
            }}
            className={navBtnClass(false)}
          >
            <Info className="w-5 h-5 shrink-0" />
            <span>About Keep</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onOpenSettings();
              onClose();
            }}
            className={navBtnClass(false)}
          >
            <Settings className="w-5 h-5 shrink-0" />
            <span>Settings</span>
          </button>
        </div>
      </nav>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-64 shrink-0 border-r border-slate-200/80 dark:border-slate-800/80 h-screen sticky top-0">
        {content}
      </aside>

      {isOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-[1px]"
            onClick={onClose}
            aria-hidden="true"
          />
          <aside className="relative w-72 max-w-[82vw] h-full shadow-2xl z-10">
            {content}
          </aside>
        </div>
      )}
    </>
  );
};
