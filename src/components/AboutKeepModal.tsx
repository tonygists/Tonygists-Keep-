import React, { useEffect } from 'react';
import {
  Archive,
  Bell,
  CheckSquare,
  Cloud,
  FileText,
  Image as ImageIcon,
  List,
  Pin,
  ShieldCheck,
  Smartphone,
  Tag,
  X,
} from 'lucide-react';

interface AboutKeepModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const KEY_FEATURES = [
  {
    title: 'Create and Manage Notes',
    description: 'Quickly write, edit and save notes.',
    icon: FileText,
  },
  {
    title: 'Cloud Synchronization',
    description: 'Access your notes across supported devices.',
    icon: Cloud,
  },
  {
    title: 'Image Attachments',
    description: 'Upload and store images within your notes.',
    icon: ImageIcon,
  },
  {
    title: 'Checklists',
    description: 'Create task lists and mark completed activities.',
    icon: CheckSquare,
  },
  {
    title: 'Bullet Lists',
    description: 'Organize information into readable lists.',
    icon: List,
  },
  {
    title: 'Reminders',
    description: 'Keep track of important tasks and activities.',
    icon: Bell,
  },
  {
    title: 'Labels',
    description: 'Categorize and organize notes.',
    icon: Tag,
  },
  {
    title: 'Pin Important Notes',
    description: 'Keep frequently used notes easily accessible.',
    icon: Pin,
  },
  {
    title: 'Archive and Trash',
    description: 'Manage notes without cluttering your main workspace.',
    icon: Archive,
  },
  {
    title: 'Android and Web Access',
    description: 'Use Tonygists Keep on Android and through your web browser.',
    icon: Smartphone,
  },
  {
    title: 'Secure User Accounts',
    description:
      'Keep personal notes and attachments protected through user-specific access controls.',
    icon: ShieldCheck,
  },
];

export const AboutKeepModal: React.FC<AboutKeepModalProps> = ({ isOpen, onClose }) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center sm:p-4 bg-black/55 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-tonygists-keep-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full h-[100dvh] sm:h-auto sm:max-h-[90vh] sm:max-w-3xl sm:rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-slate-100 dark:border-slate-800 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src="/assets/aistudio/Screenshot_20261113-102604_174223c0.jpg"
              alt="Tonygists Keep"
              referrerPolicy="no-referrer"
              className="w-10 h-10 rounded-xl object-cover shrink-0 shadow-xs"
            />
            <div className="min-w-0">
              <h2
                id="about-tonygists-keep-title"
                className="font-display font-bold text-lg sm:text-xl text-slate-900 dark:text-white truncate"
              >
                About Tonygists Keep
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Tony G Media and Tech Hub · Secure User Data Isolation &amp; Cloud Synchronization
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close about dialog"
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-6 text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
          <section className="space-y-3">
            <p>
              Tonygists Keep is a smart, reliable and easy-to-use cloud-based note-taking and
              personal organization platform designed to help users capture ideas, organize
              information and manage their everyday tasks effortlessly.
            </p>
            <p>
              With Tonygists Keep, users can create and manage notes, write important information,
              create checklists, organize tasks using bullet lists, attach images, add labels, set
              reminders, pin important notes and access their information whenever they need it.
            </p>
            <p>
              Tonygists Keep is designed to provide a seamless experience across devices, allowing
              users to access and synchronize their notes and attachments between the Android
              application and the web platform.
            </p>
            <p>
              Whether you are recording important information, planning your daily activities,
              keeping track of tasks, saving ideas or storing useful images, Tonygists Keep gives
              you a convenient and organized place to keep everything.
            </p>
          </section>

          <section className="space-y-3">
            <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white">
              Key Features
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {KEY_FEATURES.map((feat) => {
                const Icon = feat.icon;
                return (
                  <div
                    key={feat.title}
                    className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-[#161820] p-3.5 flex items-start gap-3"
                  >
                    <Icon className="w-4 h-4 text-orange-500 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {feat.title}:
                      </span>{' '}
                      <span className="text-slate-600 dark:text-slate-300">{feat.description}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="rounded-xl border border-purple-200/80 dark:border-purple-900/50 bg-purple-50/60 dark:bg-purple-950/25 p-4 space-y-2">
            <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white">
              Our Mission
            </h3>
            <p className="text-slate-700 dark:text-slate-200">
              Our mission is to make note-taking, personal organization and information management
              simple, accessible and reliable by providing users with a convenient platform that
              keeps their important information organized and available across their devices.
            </p>
          </section>

          <div className="pt-1 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <ShieldCheck className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0" />
            <span>Secure User Data Isolation &amp; Cloud Synchronization</span>
          </div>
        </div>

        <div className="px-4 sm:px-6 py-3.5 border-t border-slate-100 dark:border-slate-800 flex justify-end shrink-0 pb-[calc(0.875rem+env(safe-area-inset-bottom))] sm:pb-3.5">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-semibold"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
