import React from 'react';
import {
  Archive,
  Bell,
  Crown,
  Download,
  DownloadCloud,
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

type AppModalRoute =
  | 'edit-labels'
  | 'import-google-keep'
  | 'android-app-download-management'
  | 'homepage-promotions'
  | 'premium-access'
  | 'about'
  | 'settings';

const HOMEPAGE_EXTERNAL_URL = 'https://keep.tonygists.name.ng';

function getSectionHref(section: NavSection): string {
  return section === 'notes' ? '/' : `/?section=${encodeURIComponent(section)}`;
}

function getLabelHref(label: string): string {
  return `/?section=label&label=${encodeURIComponent(label)}`;
}

function getModalHref(modal: AppModalRoute): string {
  return `/?modal=${encodeURIComponent(modal)}`;
}

function isModifiedLinkEvent(e: React.MouseEvent<HTMLAnchorElement>): boolean {
  return Boolean(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0);
}

interface SideDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  activeSection: NavSection;
  activeLabel: string;
  activeModal?: AppModalRoute | null;
  labels: string[];
  onSelectSection: (section: NavSection, labelName?: string) => void;
  onOpenEditLabels: () => void;
  isAdmin?: boolean;
  onOpenAdminApk?: () => void;
  onOpenAdminPromotions?: () => void;
  hasActiveApk?: boolean;
  hasPremiumAccess?: boolean;
  onOpenUpgrade?: () => void;
  onOpenGoogleKeepImport?: () => void;
  importedKeepCount?: number;
  onOpenAbout: () => void;
  onOpenSettings: () => void;
  onOpenDeleteAllNotes?: () => void;
}

export const SideDrawer: React.FC<SideDrawerProps> = ({
  isOpen,
  onClose,
  activeSection,
  activeLabel,
  activeModal = null,
  labels,
  onSelectSection,
  onOpenEditLabels,
  isAdmin,
  onOpenAdminApk,
  onOpenAdminPromotions,
  hasActiveApk,
  hasPremiumAccess,
  onOpenUpgrade,
  onOpenGoogleKeepImport,
  importedKeepCount = 0,
  onOpenAbout,
  onOpenSettings,
  onOpenDeleteAllNotes,
}) => {
  const navBtnClass = (active: boolean) =>
    `w-full flex items-center gap-3.5 px-4 py-3 rounded-r-full text-sm font-medium transition-colors min-h-[44px] ${
      active
        ? 'bg-purple-100 text-purple-900 dark:bg-purple-900/40 dark:text-purple-100 font-semibold'
        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
    }`;

  const handleLinkNav = (
    e: React.MouseEvent<HTMLAnchorElement>,
    action: () => void
  ) => {
    if (isModifiedLinkEvent(e)) {
      return;
    }
    e.preventDefault();
    action();
    onClose();
  };

  const content = (
    <div className="flex flex-col h-full bg-white dark:bg-[#171920] text-slate-900 dark:text-slate-100">
      <div className="flex items-center justify-between px-4 py-4 border-b border-slate-100 dark:border-slate-800">
        <a
          href={HOMEPAGE_EXTERNAL_URL}
          aria-label="Tonygists Keep Homepage"
          title="Go to Tonygists Keep Homepage"
          onClick={(e) => {
            if (!isModifiedLinkEvent(e)) {
              onClose();
            }
          }}
          className="flex items-center gap-3 rounded-xl px-1 py-0.5 -ml-1 hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 transition-opacity"
        >
          <img
            src="/assets/aistudio/Screenshot_20261113-102604_174223c0.jpg"
            alt="Tonygists Keep"
            referrerPolicy="no-referrer"
            className="w-8 h-8 rounded-lg object-cover"
          />
          <span className="font-display text-lg font-bold tracking-tight">
            Tonygists Keep
          </span>
        </a>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close navigation menu"
          className="lg:hidden min-w-[40px] min-h-[40px] flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto py-2 pr-3 space-y-0.5" aria-label="Main navigation">
        <a
          href={getSectionHref('notes')}
          onClick={(e) => handleLinkNav(e, () => onSelectSection('notes'))}
          className={navBtnClass(!activeModal && activeSection === 'notes')}
        >
          <Lightbulb className="w-5 h-5 shrink-0" />
          <span>Notes</span>
        </a>

        <a
          href={getSectionHref('reminders')}
          onClick={(e) => handleLinkNav(e, () => onSelectSection('reminders'))}
          className={navBtnClass(!activeModal && activeSection === 'reminders')}
        >
          <Bell className="w-5 h-5 shrink-0" />
          <span>Reminders</span>
        </a>

        <div className="my-2 border-t border-slate-100 dark:border-slate-800 pt-2">
          <div className="flex items-center justify-between px-4 py-1.5">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Labels
            </span>
            <a
              href={getModalHref('edit-labels')}
              onClick={(e) => handleLinkNav(e, onOpenEditLabels)}
              className="text-xs font-medium text-purple-700 dark:text-purple-300 hover:underline px-2 py-1 rounded"
            >
              Edit
            </a>
          </div>

          <a
            href={getModalHref('edit-labels')}
            onClick={(e) => handleLinkNav(e, onOpenEditLabels)}
            className={navBtnClass(activeModal === 'edit-labels')}
          >
            <Pencil className="w-5 h-5 shrink-0" />
            <span>Edit labels</span>
          </a>

          {labels.map((label) => (
            <a
              key={label}
              href={getLabelHref(label)}
              onClick={(e) => handleLinkNav(e, () => onSelectSection('label', label))}
              className={navBtnClass(!activeModal && activeSection === 'label' && activeLabel === label)}
            >
              <Tag className="w-5 h-5 shrink-0" />
              <span className="truncate">{label}</span>
            </a>
          ))}
        </div>

        <div className="my-2 border-t border-slate-100 dark:border-slate-800 pt-2">
          <a
            href={getSectionHref('archive')}
            onClick={(e) => handleLinkNav(e, () => onSelectSection('archive'))}
            className={navBtnClass(!activeModal && activeSection === 'archive')}
          >
            <Archive className="w-5 h-5 shrink-0" />
            <span>Archive</span>
          </a>

          <a
            href={getSectionHref('trash')}
            onClick={(e) => handleLinkNav(e, () => onSelectSection('trash'))}
            className={navBtnClass(!activeModal && activeSection === 'trash')}
          >
            <Trash2 className="w-5 h-5 shrink-0" />
            <span>Trash</span>
          </a>
        </div>

        <div className="my-2 border-t border-slate-100 dark:border-slate-800 pt-2">
          {isAdmin && onOpenAdminApk && (
            <a
              href={getModalHref('android-app-download-management')}
              onClick={(e) => handleLinkNav(e, onOpenAdminApk)}
              className={navBtnClass(activeModal === 'android-app-download-management')}
            >
              <Smartphone className="w-5 h-5 shrink-0 text-orange-500" />
              <span className="leading-snug text-left">Android App Download Management</span>
            </a>
          )}

          {isAdmin && onOpenAdminPromotions && (
            <a
              href={getModalHref('homepage-promotions')}
              onClick={(e) => handleLinkNav(e, onOpenAdminPromotions)}
              className={navBtnClass(activeModal === 'homepage-promotions')}
            >
              <Megaphone className="w-5 h-5 shrink-0 text-amber-500" />
              <span className="leading-snug text-left">Homepage Promotions</span>
            </a>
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
            <a
              href={getModalHref('premium-access')}
              onClick={(e) => handleLinkNav(e, onOpenUpgrade)}
              className={navBtnClass(activeModal === 'premium-access')}
            >
              <Crown className="w-5 h-5 shrink-0 text-amber-500" />
              <span>{hasPremiumAccess ? 'Premium & Access' : 'Upgrade to Premium'}</span>
            </a>
          )}

          {onOpenGoogleKeepImport && (
            <a
              href={getModalHref('import-google-keep')}
              onClick={(e) => handleLinkNav(e, onOpenGoogleKeepImport)}
              className={navBtnClass(activeModal === 'import-google-keep')}
            >
              <DownloadCloud className="w-5 h-5 shrink-0 text-amber-500" />
              <span className="flex-1 truncate text-left">Import from Google Keep</span>
              {importedKeepCount > 0 && (
                <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 tabular-nums">
                  {importedKeepCount}
                </span>
              )}
            </a>
          )}

          <a
            href={getModalHref('about')}
            onClick={(e) => handleLinkNav(e, onOpenAbout)}
            className={navBtnClass(activeModal === 'about')}
          >
            <Info className="w-5 h-5 shrink-0" />
            <span>About Keep</span>
          </a>

          <a
            href={getModalHref('settings')}
            onClick={(e) => handleLinkNav(e, onOpenSettings)}
            className={navBtnClass(activeModal === 'settings')}
          >
            <Settings className="w-5 h-5 shrink-0" />
            <span>Settings</span>
          </a>

          {onOpenDeleteAllNotes && (
            <button
              type="button"
              onClick={() => {
                onOpenDeleteAllNotes();
                onClose();
              }}
              className="w-full flex items-center gap-3.5 px-4 py-3 rounded-r-full text-sm font-medium transition-colors min-h-[44px] text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            >
              <Trash2 className="w-5 h-5 shrink-0" />
              <span>Delete All Notes...</span>
            </button>
          )}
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
