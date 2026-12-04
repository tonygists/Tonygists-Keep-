import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  CheckSquare,
  ChevronDown,
  Filter,
  Image as ImageIcon,
  Info,
  LayoutGrid,
  List as ListIcon,
  LogOut,
  Menu,
  Moon,
  Palette,
  Pin,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  ShieldAlert,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { KEEP_COLORS } from '../lib/colors';
import type { SaveStatus, SearchTypeFilter, SyncStatusState, UserPreferences } from '../types';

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
  syncStatus?: SyncStatusState;
  isOnline: boolean;
  themeMode: UserPreferences['theme'];
  onCycleTheme: () => void;
  onOpenSettings: () => void;
  onOpenAbout?: () => void;
  onSignOut: () => void;
  isSigningOut?: boolean;
  selectedCount: number;
  onClearSelection: () => void;
  onBatchPin: () => void;
  onBatchColor: (hexColor: string) => void;
  onBatchArchive: () => void;
  onBatchTrash: () => void;
  isTrashSection?: boolean;
  onBatchRestore?: () => void;
  onBatchDeleteForever?: () => void;
  visibleCount?: number;
  totalSectionCount?: number;
  totalAccountCount?: number;
  onSelectAllVisible?: () => void;
  onSelectAllAccount?: () => void;
  onOpenDeleteAllNotes?: () => void;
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
  syncStatus = 'synced',
  isOnline,
  themeMode,
  onCycleTheme,
  onOpenSettings,
  onOpenAbout,
  onSignOut,
  isSigningOut = false,
  selectedCount,
  onClearSelection,
  onBatchPin,
  onBatchColor,
  onBatchArchive,
  onBatchTrash,
  isTrashSection = false,
  onBatchRestore,
  onBatchDeleteForever,
  visibleCount = 0,
  totalSectionCount = 0,
  totalAccountCount = 0,
  onSelectAllVisible,
  onSelectAllAccount,
  onOpenDeleteAllNotes,
}) => {
  const [accountOpen, setAccountOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [batchColorOpen, setBatchColorOpen] = useState(false);
  const [selectAllDropdownOpen, setSelectAllDropdownOpen] = useState(false);
  const accountRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);
  const selectAllRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) {
        setAccountOpen(false);
      }
      if (filterRef.current && !filterRef.current.contains(e.target as Node)) {
        setFilterOpen(false);
      }
      if (selectAllRef.current && !selectAllRef.current.contains(e.target as Node)) {
        setSelectAllDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const isAllVisibleSelected = visibleCount > 0 && selectedCount >= visibleCount;
  const isAllAccountSelected = totalAccountCount > 0 && selectedCount >= totalAccountCount;

  if (selectedCount > 0) {
    return (
      <header className="sticky top-0 z-30 bg-purple-50 dark:bg-[#231F35] border-b border-purple-200 dark:border-purple-900/50 px-3 sm:px-6 py-2 transition-colors">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
          {/* Left section: Deselect + Count + Select All controls */}
          <div className="flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={onClearSelection}
              aria-label="Clear selection"
              title="Clear selection (Esc)"
              className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-purple-200/60 dark:hover:bg-purple-800/40 text-slate-800 dark:text-slate-100"
            >
              <X className="w-5 h-5" />
            </button>
            <span className="font-display font-semibold text-base sm:text-lg tabular-nums text-slate-900 dark:text-slate-100">
              {selectedCount} selected
            </span>

            {/* Select All dropdown */}
            <div className="relative ml-1 sm:ml-2" ref={selectAllRef}>
              <button
                type="button"
                onClick={() => setSelectAllDropdownOpen((v) => !v)}
                className="px-2.5 py-1.5 rounded-lg border border-purple-300 dark:border-purple-800 hover:bg-purple-100 dark:hover:bg-purple-900/40 text-xs font-semibold text-purple-900 dark:text-purple-200 flex items-center gap-1.5 transition-colors"
              >
                <span>Select</span>
                <ChevronDown className="w-3.5 h-3.5" />
              </button>

              {selectAllDropdownOpen && (
                <div className="absolute left-0 mt-1.5 w-60 rounded-xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-xl py-1.5 z-50 text-xs">
                  {onSelectAllVisible && (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectAllVisible();
                        setSelectAllDropdownOpen(false);
                      }}
                      className="w-full text-left px-3.5 py-2 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between text-slate-800 dark:text-slate-200"
                    >
                      <span>Select all visible</span>
                      <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
                        {visibleCount}
                      </span>
                    </button>
                  )}

                  {onSelectAllAccount && (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectAllAccount();
                        setSelectAllDropdownOpen(false);
                      }}
                      className="w-full text-left px-3.5 py-2 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between text-slate-800 dark:text-slate-200 border-t border-slate-100 dark:border-slate-800"
                    >
                      <span className="font-semibold text-purple-700 dark:text-purple-300">
                        Select all in account
                      </span>
                      <span className="text-[11px] font-bold text-purple-700 dark:text-purple-300 tabular-nums">
                        {totalAccountCount}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      onClearSelection();
                      setSelectAllDropdownOpen(false);
                    }}
                    className="w-full text-left px-3.5 py-2 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800"
                  >
                    Deselect all
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Right section: Action Buttons */}
          <div className="flex items-center gap-1 sm:gap-1.5 relative">
            {isTrashSection ? (
              <>
                {onBatchRestore && (
                  <button
                    type="button"
                    onClick={onBatchRestore}
                    title="Restore selected notes"
                    className="px-3 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs transition-colors"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>Restore ({selectedCount})</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={onBatchDeleteForever || onBatchTrash}
                  title="Permanently delete selected notes forever"
                  className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Delete Forever ({selectedCount})</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onBatchPin}
                  title="Pin / Unpin selected"
                  className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-purple-200/60 dark:hover:bg-purple-800/40 text-slate-700 dark:text-slate-200"
                >
                  <Pin className="w-5 h-5" />
                </button>

                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setBatchColorOpen((v) => !v)}
                    title="Change note colour"
                    className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-purple-200/60 dark:hover:bg-purple-800/40 text-slate-700 dark:text-slate-200"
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
                  className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-purple-200/60 dark:hover:bg-purple-800/40 text-slate-700 dark:text-slate-200"
                >
                  <Archive className="w-5 h-5" />
                </button>

                <button
                  type="button"
                  onClick={onBatchTrash}
                  title="Delete selected (Move to Trash)"
                  className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs transition-colors ml-1"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Delete Selected ({selectedCount})</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Global Select-All Banner (Google Keep style) */}
        {isAllVisibleSelected && !isAllAccountSelected && totalAccountCount > visibleCount && onSelectAllAccount && (
          <div className="max-w-7xl mx-auto mt-2 pt-2 border-t border-purple-200 dark:border-purple-800/60 flex items-center justify-center text-xs text-purple-900 dark:text-purple-200 text-center">
            <span>
              All {visibleCount} notes on this view are selected.&nbsp;
              <button
                type="button"
                onClick={onSelectAllAccount}
                className="font-bold underline text-purple-700 dark:text-purple-300 hover:text-purple-900 dark:hover:text-purple-100 cursor-pointer"
              >
                Select all {totalAccountCount} notes in your account
              </button>
            </span>
          </div>
        )}

        {isAllAccountSelected && (
          <div className="max-w-7xl mx-auto mt-2 pt-2 border-t border-purple-200 dark:border-purple-800/60 flex items-center justify-center text-xs text-purple-900 dark:text-purple-200 text-center">
            <span>
              All <strong className="font-bold">{totalAccountCount} notes</strong> in your account are selected.&nbsp;
              <button
                type="button"
                onClick={onClearSelection}
                className="font-semibold underline text-purple-700 dark:text-purple-300 hover:text-purple-900 cursor-pointer"
              >
                Clear selection
              </button>
            </span>
          </div>
        )}
      </header>
    );
  }

  const filterLabels: Array<{ id: SearchTypeFilter; label: string; icon?: React.ReactNode }> = [
    { id: 'all', label: 'All notes' },
    { id: 'text', label: 'Text' },
    { id: 'list', label: 'Lists' },
    { id: 'image', label: 'Images' },
    { id: 'audio', label: 'Audio' },
    { id: 'reminders', label: 'Reminders' },
    { id: 'archived', label: 'Archived' },
  ];

  return (
    <header className="sticky top-0 z-30 bg-white/95 dark:bg-[#171920]/95 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800/80 px-3 sm:px-6 py-2 transition-colors">
      <div className="max-w-7xl mx-auto flex items-center justify-between gap-2 sm:gap-4">
        {/* Left: Hamburger menu + Brand */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <button
            type="button"
            onClick={onOpenDrawer}
            aria-label="Open navigation drawer"
            className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div className="hidden sm:flex items-center gap-2">
            <span className="font-display font-bold text-lg tracking-tight text-slate-900 dark:text-slate-100">
              Tonygists Keep
            </span>
          </div>
        </div>

        {/* Center: Search input */}
        <div className="flex-1 max-w-2xl relative">
          <div className="relative flex items-center">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search your notes, lists, labels..."
              className="w-full pl-10 pr-10 py-2 sm:py-2.5 rounded-full bg-slate-100 dark:bg-[#1F222C] border border-transparent focus:border-purple-500 focus:bg-white dark:focus:bg-[#171920] text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 transition-all outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label="Clear search"
                className="absolute right-3 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Right: Quick Select + Filter + View Toggle + Sync Status + Profile Menu */}
        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          {/* Quick Select All trigger */}
          {onSelectAllVisible && visibleCount > 0 && (
            <button
              type="button"
              onClick={onSelectAllVisible}
              title={`Select notes (${visibleCount} visible)`}
              className="hidden md:flex items-center gap-1 px-2.5 py-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-600 dark:text-slate-300 transition-colors"
            >
              <CheckSquare className="w-4 h-4 text-slate-500" />
              <span>Select ({visibleCount})</span>
            </button>
          )}

          {/* Type filter dropdown */}
          <div className="relative" ref={filterRef}>
            <button
              type="button"
              onClick={() => setFilterOpen((v) => !v)}
              title="Filter by note type"
              className={`w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors ${
                typeFilter !== 'all'
                  ? 'text-purple-600 dark:text-purple-400 font-bold bg-purple-50 dark:bg-purple-950/40'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <Filter className="w-4 h-4" />
            </button>

            {filterOpen && (
              <div className="absolute right-0 mt-2 w-48 rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-xl py-2 z-50">
                <div className="px-3 pb-1 text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                  Filter by Type
                </div>
                {filterLabels.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      onTypeFilterChange(f.id);
                      setFilterOpen(false);
                    }}
                    className={`w-full text-left px-3.5 py-2 text-xs flex items-center justify-between hover:bg-slate-100 dark:hover:bg-slate-800 ${
                      typeFilter === f.id
                        ? 'font-semibold text-purple-600 dark:text-purple-400 bg-purple-50/50 dark:bg-purple-950/20'
                        : 'text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <span>{f.label}</span>
                    {typeFilter === f.id && <Check className="w-3.5 h-3.5" />}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Grid / List toggle */}
          <button
            type="button"
            onClick={onToggleViewMode}
            title={viewMode === 'grid' ? 'Switch to list view' : 'Switch to grid view'}
            className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
          >
            {viewMode === 'grid' ? <ListIcon className="w-4 h-4" /> : <LayoutGrid className="w-4 h-4" />}
          </button>

          {/* Sync indicator */}
          <button
            type="button"
            onClick={onSyncNow}
            title={
              isSyncing
                ? 'Syncing with cloud database...'
                : syncStatus === 'offline'
                  ? 'Offline - cached changes queued'
                  : 'Sync now with Tonygists Keep cloud database'
            }
            className={`w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors ${
              isSyncing ? 'text-purple-600 dark:text-purple-400 animate-spin' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <RefreshCw className="w-4 h-4" />
          </button>

          {/* User profile dropdown */}
          <div className="relative" ref={accountRef}>
            <button
              type="button"
              onClick={() => setAccountOpen((v) => !v)}
              className="flex items-center gap-1.5 p-1 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 focus:outline-none"
              aria-label="User account menu"
            >
              {user.avatarUrl ? (
                <img
                  src={user.avatarUrl}
                  alt={user.name}
                  referrerPolicy="no-referrer"
                  className="w-8 h-8 rounded-full object-cover ring-2 ring-purple-600/30"
                />
              ) : (
                <div className="w-8 h-8 rounded-full bg-purple-600 text-white font-bold text-xs flex items-center justify-center">
                  {(user.name || user.email || 'U')[0].toUpperCase()}
                </div>
              )}
            </button>

            {accountOpen && (
              <div className="absolute right-0 mt-2 w-64 rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-xl p-3 z-50 space-y-2">
                <div className="flex items-center gap-3 p-2 rounded-xl bg-slate-50 dark:bg-slate-800/50">
                  {user.avatarUrl ? (
                    <img
                      src={user.avatarUrl}
                      alt={user.name}
                      referrerPolicy="no-referrer"
                      className="w-10 h-10 rounded-full object-cover"
                    />
                  ) : (
                    <div className="w-10 h-10 rounded-full bg-purple-600 text-white font-bold text-sm flex items-center justify-center">
                      {(user.name || user.email || 'U')[0].toUpperCase()}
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

                {onOpenDeleteAllNotes && (
                  <button
                    type="button"
                    onClick={() => {
                      setAccountOpen(false);
                      onOpenDeleteAllNotes();
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 font-medium"
                  >
                    <ShieldAlert className="w-4 h-4" />
                    Delete All Notes...
                  </button>
                )}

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
                  disabled={isSigningOut}
                  onClick={() => {
                    setAccountOpen(false);
                    onSignOut();
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm hover:bg-red-50 dark:hover:bg-red-950/40 text-red-600 dark:text-red-400 border-t border-slate-100 dark:border-slate-800 pt-2.5 disabled:opacity-60"
                >
                  <LogOut className="w-4 h-4" />
                  {isSigningOut ? 'Signing out...' : 'Sign out'}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};
