export interface KeepColorDef {
  hex: string;
  name: string;
  lightBg: string;
  lightBorder: string;
  darkBg: string;
  darkBorder: string;
  swatch: string;
}

/**
 * Matches NOTE_COLORS in Android NoteEditorScreen.kt verbatim so notes
 * created or recolored on Android or Web render consistently across both platforms.
 */
export const KEEP_COLORS: KeepColorDef[] = [
  {
    hex: '#FFFFFF',
    name: 'Default',
    lightBg: 'bg-white',
    lightBorder: 'border-slate-200',
    darkBg: 'dark:bg-[#1C1E26]',
    darkBorder: 'dark:border-slate-800',
    swatch: '#FFFFFF',
  },
  {
    hex: '#F28B82',
    name: 'Coral',
    lightBg: 'bg-[#F28B82]/45',
    lightBorder: 'border-[#F28B82]',
    darkBg: 'dark:bg-[#77172E]',
    darkBorder: 'dark:border-[#94223C]',
    swatch: '#F28B82',
  },
  {
    hex: '#FBBC04',
    name: 'Orange',
    lightBg: 'bg-[#FBBC04]/30',
    lightBorder: 'border-[#FBBC04]/80',
    darkBg: 'dark:bg-[#692B17]',
    darkBorder: 'dark:border-[#853920]',
    swatch: '#FBBC04',
  },
  {
    hex: '#FFF475',
    name: 'Yellow',
    lightBg: 'bg-[#FFF475]/55',
    lightBorder: 'border-[#E6D950]',
    darkBg: 'dark:bg-[#7C4A03]',
    darkBorder: 'dark:border-[#995C05]',
    swatch: '#FFF475',
  },
  {
    hex: '#CCFF90',
    name: 'Green',
    lightBg: 'bg-[#CCFF90]/55',
    lightBorder: 'border-[#A8DE6B]',
    darkBg: 'dark:bg-[#264D3B]',
    darkBorder: 'dark:border-[#32654D]',
    swatch: '#CCFF90',
  },
  {
    hex: '#A7FFEB',
    name: 'Teal',
    lightBg: 'bg-[#A7FFEB]/55',
    lightBorder: 'border-[#7CE0CA]',
    darkBg: 'dark:bg-[#0C625D]',
    darkBorder: 'dark:border-[#107A74]',
    swatch: '#A7FFEB',
  },
  {
    hex: '#CBF0F8',
    name: 'Blue',
    lightBg: 'bg-[#CBF0F8]/70',
    lightBorder: 'border-[#9AD7E5]',
    darkBg: 'dark:bg-[#256377]',
    darkBorder: 'dark:border-[#2F7B93]',
    swatch: '#CBF0F8',
  },
  {
    hex: '#AECBFA',
    name: 'Dark Blue',
    lightBg: 'bg-[#AECBFA]/55',
    lightBorder: 'border-[#84AEEB]',
    darkBg: 'dark:bg-[#284255]',
    darkBorder: 'dark:border-[#34556E]',
    swatch: '#AECBFA',
  },
  {
    hex: '#D7AEFB',
    name: 'Purple',
    lightBg: 'bg-[#D7AEFB]/50',
    lightBorder: 'border-[#BA87EA]',
    darkBg: 'dark:bg-[#472E5B]',
    darkBorder: 'dark:border-[#5C3C76]',
    swatch: '#D7AEFB',
  },
  {
    hex: '#FDCFE8',
    name: 'Pink',
    lightBg: 'bg-[#FDCFE8]/60',
    lightBorder: 'border-[#E8A7C9]',
    darkBg: 'dark:bg-[#6C394F]',
    darkBorder: 'dark:border-[#854762]',
    swatch: '#FDCFE8',
  },
  {
    hex: '#E8EAED',
    name: 'Grey',
    lightBg: 'bg-[#E8EAED]',
    lightBorder: 'border-[#CFD3D9]',
    darkBg: 'dark:bg-[#2A2C34]',
    darkBorder: 'dark:border-[#3F424E]',
    swatch: '#E8EAED',
  },
];

const COLOR_NAME_ALIASES: Record<string, string> = {
  DEFAULT: '#FFFFFF',
  WHITE: '#FFFFFF',
  CORAL: '#F28B82',
  RED: '#F28B82',
  ORANGE: '#FBBC04',
  PEACH: '#FBBC04',
  YELLOW: '#FFF475',
  SAND: '#FFF475',
  GREEN: '#CCFF90',
  MINT: '#CCFF90',
  SAGE: '#A7FFEB',
  TEAL: '#A7FFEB',
  BLUE: '#CBF0F8',
  FOG: '#CBF0F8',
  CERULEAN: '#AECBFA',
  DARK_BLUE: '#AECBFA',
  DARKBLUE: '#AECBFA',
  STORM: '#AECBFA',
  PURPLE: '#D7AEFB',
  DUSK: '#D7AEFB',
  PINK: '#FDCFE8',
  BLOSSOM: '#FDCFE8',
  BROWN: '#FBBC04',
  CLAY: '#F28B82',
  GREY: '#E8EAED',
  GRAY: '#E8EAED',
  CHALK: '#E8EAED',
};

function argbIntToHex(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '#FFFFFF';
  const unsigned = value >>> 0;
  const rgb = unsigned & 0xffffff;
  return `#${rgb.toString(16).padStart(6, '0').toUpperCase()}`;
}

export function normalizeHexColor(color?: string | number | null): string {
  if (typeof color === 'number') {
    const hex = argbIntToHex(color);
    const match = KEEP_COLORS.find((c) => c.hex === hex);
    return match ? match.hex : '#FFFFFF';
  }
  if (!color || typeof color !== 'string') return '#FFFFFF';

  const trimmed = color.trim();
  if (!trimmed) return '#FFFFFF';

  // Android integer stored as string
  if (/^-?\d+$/.test(trimmed)) {
    const hex = argbIntToHex(parseInt(trimmed, 10));
    const match = KEEP_COLORS.find((c) => c.hex === hex);
    return match ? match.hex : '#FFFFFF';
  }

  const upper = trimmed.toUpperCase();
  if (COLOR_NAME_ALIASES[upper]) return COLOR_NAME_ALIASES[upper];
  const byName = KEEP_COLORS.find((c) => c.name.toUpperCase() === upper);
  if (byName) return byName.hex;

  // Strip optional leading # and 0X
  let rawHex = upper.startsWith('#') ? upper.slice(1) : upper.startsWith('0X') ? upper.slice(2) : upper;
  if (rawHex.length === 8) {
    // 8-digit ARGB hex (Android Color): if alpha is 00 -> default white
    if (rawHex.startsWith('00')) return '#FFFFFF';
    rawHex = rawHex.slice(2);
  }
  if (rawHex.length === 6) {
    const normalized = `#${rawHex}`;
    const match = KEEP_COLORS.find((c) => c.hex === normalized);
    return match ? match.hex : '#FFFFFF';
  }

  return '#FFFFFF';
}

export function getNoteColorClasses(color?: string | number | null): string {
  const norm = normalizeHexColor(color);
  const def = KEEP_COLORS.find((c) => c.hex === norm) || KEEP_COLORS[0];
  return `${def.lightBg} ${def.lightBorder} ${def.darkBg} ${def.darkBorder}`;
}
