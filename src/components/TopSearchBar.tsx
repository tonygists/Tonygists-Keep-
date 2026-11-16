import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  CheckSquare,
  Filter,
  Image as ImageIcon,
  Info,
  LayoutGrid,
  List as ListIcon,
  LogOut,
  Menu,
  Mic,
  Moon,
  Palette,
  Pin,
  RefreshCw,
  Search,
  Settings,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { KEEP_COLORS } from '../lib/colors';
import type { SaveStatus, SearchTypeFilter, UserPreferences } from '../types';

interface TopSearchBarProps {
  user: {
    name: string;
    email: string;
    avatarUrl: string;
  };
  searchQuery: string;
  onSearchChange: (q: string) => void;
  typeFilter: SearchTypeFilter;
  onTypeFilterChange: (t: SearchTypeFilter) => void;
  viewMode: 'grid' | 'list';
  onToggleViewMode: () => void;
  onOpenDrawer: () => void;
  onSyncNow: () => void;
  isSyncing: boolean;
  saveStatus: SaveStatus;
  isOnline: boolean;
  themeMode: UserPreferences['theme'];
  onCycleTheme: () => void;
  onOpenSettings: () => void;
  onOpenAbout?: () => void;
  onSignOut: () => void;
  selectedCount: number;
  onClearSelection: () => void;
  onBatchPin: () => void;
  onBatchColor: (hexColor: string) => void;
  onBatchArchive: () => void;
  onBatchTrash: () => void;
}

export const TopSearchBar: React.FC<TopSearchBarProps> = ({
  user,
  searchQuery,
  onSearchChange,
  typeFilter,
  onTypeFilterChange,
  viewMode,
  onToggleViewMode,
  onOpenDrawer,
  onSyncNow,
  isSyncing,
  saveStatus,
  isOnline,
  themeMode,
  onCycleTheme,
  onOpenSettings,
  onOpenAbout,
  onSignOut,
  selectedCount,
  onClearSelection,
  onBatchPin,
  onBatchColor,
  onBatchArchive,
  onBatchTrash,
}) => {
  const [accountOpen, setAccountOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [batchColorOpen, setBatchColorOpen] = useState(false);
  const accountRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) {
        setAccountOpen(false);
      }
      if (filterRef.current && !filterRef.current.contains(e.target as Node)) {
        setFilterOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  if (selectedCount > 0) {
    return (
      <header className="sticky top-0 z-30 bg-purple-50 dark:bg-[#231F35] border-b border-purple-200 dark:border-purple-900/50 px-3 sm:px-6 py-2">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={onClearSelection}
              aria-label="Clear selection"
              className="w-10 h-10 sm:w-11 sm:h-11 flex items-center justify-center rounded-full hover:bg-purple-200/60 dark:hover:bg-purple-800/40 text-slate-800 dark:text-slate-100"
            >
              <X className="w-5 h-5" />
            </button>
            <span className="font-display font-semibold text-base sm:text-lg tabular-nums">
              {selectedCount} selected
            </span>
          </div>

          <div className="flex items-center gap-0.5 sm:gap-1 relative">
            <button
              type="button"
              onClick={onBatchPin}
              title="Pin / Unpin selected"
              className="w-10 h-10 sm:w-11 sm:h-11 flex items-center justify-center rounded-full hover:bg-purple-200/60 dark:hover:bg-purple-800/40"
            >
              <Pin className="w-5 h-5" />
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setBatchColorOpen((v) => !v)}
                title="Change note colour"
                className="w-10 h-10 sm:w-11 sm:h-11 flex items-center justify-center rounded-full hover:bg-purple-200/60 dark:hover:bg-purple-800/40"
              >
                <Palette className="w-5 h-5" />
              </button>
              {batchColorOpen && (
                <div className="absolute right-0 mt-2 p-3 rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-xl grid grid-cols-4 gap-2 z-50 w-48 max-w-[calc(100vw-24px)]">
                  {KEEP_COLORS.map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      title={c.name}
                      onClick={() => {
                        onBatchColor(c.hex);
                        setBatchColorOpen(false);
                      }}
                      className="w-8 h-8 rounded-full border border-slate-300 dark:border-slate-600 hover:scale-110 transition-transform"
                      style={{ backgroundColor: c.swatch }}
                    />
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={onBatchArchive}
              title="Archive selected"
              className="w-10 h-10 sm:w-11 sm:h-11 flex items-center justify-center rounded-full hover:bg-purple-200/60 dark:hover:bg-purple-800/40"
            >
              <Archive className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={onBatchTrash}
              title="Move selected to Trash"
              className="w-10 h-10 sm:w-11 sm:h-11 flex items-center justify-center rounded-full hover:bg-red-100 dark:hover:bg-red-950/60 text-red-600 dark:text-red-400"
            >
              <Trash2 className="w-5 h-5" />
            </button>
          </div>
        </div>
      </header>
    );
  }

  const filterLabels: Array<{ id: SearchTypeFilter; label: string; icon?: React.ReactNode }> = [
    { id: 'all', label: 'All notes' },
    { id: 'text', label: 'Text' },
    { id: 'list', label: 'Lists', icon: <CheckSquare className="w-3.5 h-3.5" /> },
    { id: 'image', label: 'Images', icon: <ImageIcon className="w-3.5 h-3.5" /> },
    { id: 'audio', label: 'Audio', icon: <Mic className="w-3.5 h-3.5" /> },
    { id: 'reminders', label: 'Reminders' },
    { id: 'archived', label: 'Archived' },
  ];

  return (
    <header className="sticky top-0 z-30 px-2.5 sm:px-6 pt-2.5 sm:pt-3 pb-2 bg-[#F8F9FA]/90 dark:bg-[#121318]/90 backdrop-blur-md">
      <div className="max-w-7xl mx-auto">
        <div className="flex items-center gap-1 sm:gap-2 rounded-full bg-white dark:bg-[#1E2029] border border-slate-200/90 dark:border-slate-800 px-1.5 sm:px-3 py-1 shadow-sm">
          <button
            type="button"
            onClick={onOpenDrawer}
            aria-label="Open navigation menu"
            className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 shrink-0"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="flex-1 flex items-center gap-1.5 sm:gap-2 min-w-0">
            <Search className="w-4 h-4 text-slate-400 hidden sm:block shrink-0" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search your notes"
              aria-label="Search your notes"
              className="w-full bg-transparent text-sm sm:text-base text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400 focus:outline-none py-1.5 min-w-0"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label="Clear search"
                className="p-1.5 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
            <div ref={filterRef} className="relative">
              <button
                type="button"
                onClick={() => setFilterOpen((v) => !v)}
                aria-label="Filter note types"
                title="Filter note types"
                className={`w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-full transition-colors ${
                  typeFilter !== 'all'
                    ? 'bg-purple-100 text-purple-700 dark:bg-purple-900/50 dark:text-purple-300'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                <Filter className="w-4 h-4" />
              </button>

              {filterOpen && (
                <div className="absolute right-0 mt-2 w-48 max-w-[calc(100vw-24px)] rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-xl py-1.5 z-50">
                  <div className="px-3 py-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Filter by type
                  </div>
                  {filterLabels.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        onTypeFilterChange(item.id);
                        setFilterOpen(false);
                      }}
                      className={`w-full px-3 py-2 text-left text-sm flex items-center justify-between hover:bg-slate-100 dark:hover:bg-slate-800 ${
                        typeFilter === item.id
                          ? 'text-purple-700 dark:text-purple-300 font-semibold'
                          : 'text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        {item.icon}
                        {item.label}
                      </span>
                      {typeFilter === item.id && <span className="text-xs">Active</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={onSyncNow}
              aria-label="Refresh and sync notes"
              title={
                !isOnline
                  ? 'Offline — edits cached locally and will sync automatically'
                  : saveStatus === 'saving'
                    ? 'Syncing to Tonygists Keep Cloud...'
                    : 'Synced in real time with Tonygists Keep Cloud'
              }
              className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 relative"
            >
              <RefreshCw
                className={`w-4 h-4 ${
                  isSyncing || saveStatus === 'saving' ? 'animate-spin text-orange-500' : ''
                }`}
              />
              {!isOnline && (
                <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-amber-500" />
              )}
            </button>

            <button
              type="button"
              onClick={onToggleViewMode}
              aria-label={viewMode === 'grid' ? 'Switch to list view' : 'Switch to grid view'}
              title={viewMode === 'grid' ? 'List view' : 'Grid view'}
              className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
            >
              {viewMode === 'grid' ? (
                <ListIcon className="w-4 h-4" />
              ) : (
                <LayoutGrid className="w-4 h-4" />
              )}
            </button>

            <div ref={accountRef} className="relative ml-0.5">
              <button
                type="button"
                onClick={() => setAccountOpen((v) => !v)}
                aria-label="Account menu"
                className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-full hover:ring-2 hover:ring-purple-400/50 transition"
              >
                {user.avatarUrl ? (
                  <img
                    src={user.avatarUrl}
                    alt={user.name}
                    referrerPolicy="no-referrer"
                    className="w-7 h-7 sm:w-8 sm:h-8 rounded-full object-cover border border-slate-200 dark:border-slate-700"
                  />
                ) : (
                  <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-purple-600 text-white text-xs font-bold flex items-center justify-center">
                    {(user.name || user.email || 'T').charAt(0).toUpperCase()}
                  </div>
                )}
              </button>

              {accountOpen && (
                <div className="absolute right-0 mt-2 w-72 max-w-[calc(100vw-20px)] rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl p-4 z-50 space-y-3">
                  <div className="flex items-center gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
                    {user.avatarUrl ? (
                      <img
                        src={user.avatarUrl}
                        alt={user.name}
                        referrerPolicy="no-referrer"
                        className="w-11 h-11 rounded-full object-cover"
                      />
                    ) : (
                      <div className="w-11 h-11 rounded-full bg-purple-600 text-white font-bold flex items-center justify-center">
                        {(user.name || 'T').charAt(0).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {user.name}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {user.email}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={onCycleTheme}
                    className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-sm hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                  >
                    <span className="flex items-center gap-2.5">
                      {themeMode === 'dark' ? (
                        <Moon className="w-4 h-4 text-purple-500" />
                      ) : (
                        <Sun className="w-4 h-4 text-orange-500" />
                      )}
                      Appearance
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400 capitalize">
                      {themeMode}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setAccountOpen(false);
                      onOpenSettings();
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                  >
                    <Settings className="w-4 h-4 text-slate-500" />
                    Settings
                  </button>

                  {onOpenAbout && (
                    <button
                      type="button"
                      onClick={() => {
                        setAccountOpen(false);
                        onOpenAbout();
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                    >
                      <Info className="w-4 h-4 text-orange-500" />
                      About Tonygists Keep
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setAccountOpen(false);
                      onSignOut();
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm hover:bg-red-50 dark:hover:bg-red-950/40 text-red-600 dark:text-red-400 border-t border-slate-100 dark:border-slate-800 pt-2.5"
                  >
                    <LogOut className="w-4 h-4" />
                    Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </header>
  );
};
