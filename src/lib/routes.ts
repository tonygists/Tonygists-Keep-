import type React from 'react';
import type { NavSection } from '../types';

export type AppModalRoute =
  | 'android-app-download-management'
  | 'homepage-promotions'
  | 'premium-access'
  | 'about'
  | 'settings'
  | 'edit-labels'
  | 'google-keep-import';

export interface ParsedAppRoute {
  section: NavSection;
  labelName: string;
  modal: AppModalRoute | null;
  canonicalPath: string;
}

export const HOMEPAGE_EXTERNAL_URL = 'https://keep.tonygists.name.ng/';

export const ROUTE_PATHS = {
  home: '/',
  reminders: '/reminders',
  personal: '/personal',
  work: '/work',
  ideas: '/ideas',
  shopping: '/shopping',
  archive: '/archive',
  trash: '/trash',
  androidAdmin: '/android-app-download-management',
  promotionsAdmin: '/homepage-promotions',
  premiumAccess: '/premium-access',
  about: '/about',
  settings: '/settings',
  editLabels: '/edit-labels',
  googleKeepImport: '/google-keep-import',
} as const;

const DIRECT_LABEL_PATHS: Record<string, string> = {
  personal: 'Personal',
  work: 'Work',
  ideas: 'Ideas',
  shopping: 'Shopping',
};

export function slugifyLabel(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function getLabelHref(labelName: string): string {
  const clean = labelName.trim();
  const slug = slugifyLabel(clean);
  if (DIRECT_LABEL_PATHS[slug]) {
    return `/${slug}`;
  }
  return `/label/${encodeURIComponent(clean)}`;
}

export function getSectionHref(section: NavSection, labelName = ''): string {
  switch (section) {
    case 'reminders':
      return ROUTE_PATHS.reminders;
    case 'archive':
      return ROUTE_PATHS.archive;
    case 'trash':
      return ROUTE_PATHS.trash;
    case 'label':
      return labelName ? getLabelHref(labelName) : ROUTE_PATHS.home;
    case 'notes':
    default:
      return ROUTE_PATHS.home;
  }
}

export function getModalHref(modal: AppModalRoute): string {
  switch (modal) {
    case 'android-app-download-management':
      return ROUTE_PATHS.androidAdmin;
    case 'homepage-promotions':
      return ROUTE_PATHS.promotionsAdmin;
    case 'premium-access':
      return ROUTE_PATHS.premiumAccess;
    case 'about':
      return ROUTE_PATHS.about;
    case 'settings':
      return ROUTE_PATHS.settings;
    case 'edit-labels':
      return ROUTE_PATHS.editLabels;
    case 'google-keep-import':
      return ROUTE_PATHS.googleKeepImport;
  }
}

export function parseAppRoute(
  pathname: string,
  knownLabels: string[] = ['Personal', 'Work', 'Ideas', 'Shopping']
): ParsedAppRoute {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  const lower = normalized.toLowerCase();

  if (lower === '/' || lower === '/home') {
    return { section: 'notes', labelName: '', modal: null, canonicalPath: '/' };
  }
  if (lower === '/reminders') {
    return { section: 'reminders', labelName: '', modal: null, canonicalPath: '/reminders' };
  }
  if (lower === '/archive') {
    return { section: 'archive', labelName: '', modal: null, canonicalPath: '/archive' };
  }
  if (lower === '/trash') {
    return { section: 'trash', labelName: '', modal: null, canonicalPath: '/trash' };
  }

  // Modal-backed dedicated sections
  if (lower === ROUTE_PATHS.androidAdmin) {
    return {
      section: 'notes',
      labelName: '',
      modal: 'android-app-download-management',
      canonicalPath: ROUTE_PATHS.androidAdmin,
    };
  }
  if (lower === ROUTE_PATHS.promotionsAdmin) {
    return {
      section: 'notes',
      labelName: '',
      modal: 'homepage-promotions',
      canonicalPath: ROUTE_PATHS.promotionsAdmin,
    };
  }
  if (lower === ROUTE_PATHS.premiumAccess) {
    return {
      section: 'notes',
      labelName: '',
      modal: 'premium-access',
      canonicalPath: ROUTE_PATHS.premiumAccess,
    };
  }
  if (lower === ROUTE_PATHS.about) {
    return {
      section: 'notes',
      labelName: '',
      modal: 'about',
      canonicalPath: ROUTE_PATHS.about,
    };
  }
  if (lower === ROUTE_PATHS.googleKeepImport) {
    return {
      section: 'notes',
      labelName: '',
      modal: 'google-keep-import',
      canonicalPath: ROUTE_PATHS.googleKeepImport,
    };
  }
  if (lower === ROUTE_PATHS.settings) {
    return {
      section: 'notes',
      labelName: '',
      modal: 'settings',
      canonicalPath: ROUTE_PATHS.settings,
    };
  }
  if (lower === ROUTE_PATHS.editLabels) {
    return {
      section: 'notes',
      labelName: '',
      modal: 'edit-labels',
      canonicalPath: ROUTE_PATHS.editLabels,
    };
  }

  // Explicit /label/:name routes
  if (lower.startsWith('/label/')) {
    const rawSegment = normalized.slice('/label/'.length);
    let decoded = rawSegment;
    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      decoded = rawSegment;
    }
    const targetSlug = slugifyLabel(decoded);
    const matchedKnown = knownLabels.find(
      (l) => l.toLowerCase() === decoded.toLowerCase() || slugifyLabel(l) === targetSlug
    );
    const resolvedLabel = matchedKnown || DIRECT_LABEL_PATHS[targetSlug] || decoded;
    return {
      section: 'label',
      labelName: resolvedLabel,
      modal: null,
      canonicalPath: getLabelHref(resolvedLabel),
    };
  }

  // Direct label routes: /personal, /work, /ideas, /shopping, or custom label slug
  const singleSegment = normalized.slice(1);
  if (singleSegment && !singleSegment.includes('/')) {
    let decoded = singleSegment;
    try {
      decoded = decodeURIComponent(singleSegment);
    } catch {
      decoded = singleSegment;
    }
    const segSlug = slugifyLabel(decoded);
    if (DIRECT_LABEL_PATHS[segSlug]) {
      const matched =
        knownLabels.find((l) => slugifyLabel(l) === segSlug) || DIRECT_LABEL_PATHS[segSlug];
      return {
        section: 'label',
        labelName: matched,
        modal: null,
        canonicalPath: `/${segSlug}`,
      };
    }

    const matchedKnown = knownLabels.find(
      (l) => l.toLowerCase() === decoded.toLowerCase() || slugifyLabel(l) === segSlug
    );
    if (matchedKnown) {
      return {
        section: 'label',
        labelName: matchedKnown,
        modal: null,
        canonicalPath: getLabelHref(matchedKnown),
      };
    }
  }

  return { section: 'notes', labelName: '', modal: null, canonicalPath: '/' };
}

export function isModifiedLinkEvent(e: React.MouseEvent<HTMLElement>): boolean {
  return e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
}
