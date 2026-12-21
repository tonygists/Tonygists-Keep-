import React, { useEffect, useMemo, useState } from 'react';
import { Clock } from 'lucide-react';

export interface GreetingCardProps {
  displayName?: string | null;
  email?: string | null;
  className?: string;
}

const GENERIC_FALLBACK_NAMES = new Set([
  'tonygists keep user',
  'user',
  'anonymous',
  'unknown',
]);

// Standard abbreviations for IANA timezones where some browser/Node ICU builds return generic "GMT+X"
const IANA_ABBREV_FALLBACKS: Record<string, string> = {
  // West Africa Time (UTC+1, no DST)
  'Africa/Lagos': 'WAT',
  'Africa/Luanda': 'WAT',
  'Africa/Kinshasa': 'WAT',
  'Africa/Libreville': 'WAT',
  'Africa/Douala': 'WAT',
  'Africa/Malabo': 'WAT',
  'Africa/Ndjamena': 'WAT',
  'Africa/Niamey': 'WAT',
  'Africa/Porto-Novo': 'WAT',
  'Africa/Bangui': 'WAT',
  'Africa/Brazzaville': 'WAT',
  // Central & South Africa
  'Africa/Harare': 'CAT',
  'Africa/Lusaka': 'CAT',
  'Africa/Maputo': 'CAT',
  'Africa/Gaborone': 'CAT',
  'Africa/Lilongwe': 'CAT',
  'Africa/Kigali': 'CAT',
  'Africa/Bujumbura': 'CAT',
  'Africa/Lubumbashi': 'CAT',
  'Africa/Blantyre': 'CAT',
  'Africa/Windhoek': 'CAT',
  'Africa/Johannesburg': 'SAST',
  'Africa/Maseru': 'SAST',
  'Africa/Mbabane': 'SAST',
  // East Africa Time
  'Africa/Nairobi': 'EAT',
  'Africa/Addis_Ababa': 'EAT',
  'Africa/Dar_es_Salaam': 'EAT',
  'Africa/Kampala': 'EAT',
  'Africa/Mogadishu': 'EAT',
  'Africa/Asmara': 'EAT',
  'Africa/Djibouti': 'EAT',
  // Asia / Middle East
  'Asia/Kolkata': 'IST',
  'Asia/Calcutta': 'IST',
  'Asia/Dubai': 'GST',
  'Asia/Riyadh': 'AST',
  'Asia/Singapore': 'SGT',
  'Asia/Shanghai': 'CST',
  'Asia/Hong_Kong': 'HKT',
  'Asia/Tokyo': 'JST',
  'Asia/Seoul': 'KST',
  'Asia/Manila': 'PHT',
  'Asia/Karachi': 'PKT',
  'Asia/Dhaka': 'BST',
  'Asia/Bangkok': 'ICT',
  // Africa GMT zones
  'Africa/Accra': 'GMT',
  'Africa/Dakar': 'GMT',
  'Africa/Abidjan': 'GMT',
  'Africa/Monrovia': 'GMT',
  'Africa/Freetown': 'GMT',
  // Europe / Americas edge cases
  'America/Sao_Paulo': 'BRT',
  'America/Argentina/Buenos_Aires': 'ART',
  'Europe/Moscow': 'MSK',
};

/**
 * Extracts the authenticated user's first name cleanly without hardcoding.
 * Falls back to the email local-part only when no real display name is present.
 */
export function extractFirstName(
  displayName?: string | null,
  email?: string | null
): string {
  const cleanedName = String(displayName || '').trim();
  if (cleanedName && !GENERIC_FALLBACK_NAMES.has(cleanedName.toLowerCase())) {
    const firstToken = cleanedName.split(/\s+/)[0]?.trim() || '';
    if (firstToken) {
      return firstToken.charAt(0).toUpperCase() + firstToken.slice(1);
    }
  }

  const cleanedEmail = String(email || '').trim();
  if (cleanedEmail && cleanedEmail.includes('@')) {
    const localPart = cleanedEmail.split('@')[0] || '';
    const firstSegment = localPart.split(/[._-]+/)[0]?.trim() || '';
    if (firstSegment && /[a-zA-Z]/.test(firstSegment)) {
      return firstSegment.charAt(0).toUpperCase() + firstSegment.slice(1);
    }
  }

  return '';
}

/**
 * Returns the time-appropriate greeting strictly matching:
 * - 12:00 AM – 11:59 AM (0–11): Good Morning
 * - 12:00 PM – 4:59 PM (12–16): Good Afternoon
 * - 5:00 PM – 11:59 PM (17–23): Good Evening
 */
export function getGreetingForHour(hour24: number): string {
  if (hour24 >= 0 && hour24 < 12) return 'Good Morning';
  if (hour24 >= 12 && hour24 < 17) return 'Good Afternoon';
  return 'Good Evening';
}

export function getLocalHour24(date: Date, timeZone?: string): number {
  if (!timeZone) return date.getHours();
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      hourCycle: 'h23',
      timeZone,
    }).formatToParts(date);
    const hourStr = parts.find((p) => p.type === 'hour')?.value;
    const parsed = Number(hourStr);
    if (Number.isFinite(parsed)) {
      return parsed % 24;
    }
  } catch {
    // Fall back to device local hour
  }
  return date.getHours();
}

export function formatFullDate(date: Date, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      ...(timeZone ? { timeZone } : {}),
    }).format(date);
  } catch {
    return date.toDateString();
  }
}

export function formatDigitalClock(date: Date, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
      ...(timeZone ? { timeZone } : {}),
    }).format(date);
  } catch {
    return date.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    });
  }
}

function formatUtcOffsetFromMinutes(offsetEastMinutes: number): string {
  const sign = offsetEastMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(Math.round(offsetEastMinutes));
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  return mins === 0 ? `UTC${sign}${hours}` : `UTC${sign}${hours}:${String(mins).padStart(2, '0')}`;
}

function getUtcOffsetLabel(date: Date, timeZone?: string): string {
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        timeZoneName: 'longOffset',
      }).formatToParts(date);
      const raw = parts.find((p) => p.type === 'timeZoneName')?.value || '';
      if (/^GMT$/i.test(raw)) {
        return 'UTC+0';
      }
      const match = raw.match(/^GMT([+-])(\d{1,2})(?::(\d{2}))?$/i);
      if (match) {
        const sign = match[1];
        const hours = parseInt(match[2], 10);
        const mins = match[3] ? parseInt(match[3], 10) : 0;
        return mins === 0
          ? `UTC${sign}${hours}`
          : `UTC${sign}${hours}:${String(mins).padStart(2, '0')}`;
      }
    } catch {
      // Fall through to getTimezoneOffset fallback
    }
  }
  return formatUtcOffsetFromMinutes(-date.getTimezoneOffset());
}

function getTimezoneAbbreviation(date: Date, timeZone?: string): string {
  if (!timeZone) return '';

  // Check en-US (Americas: EST/EDT, PST/PDT, etc.) and en-GB (Europe: BST, CET/CEST, etc.)
  for (const locale of ['en-US', 'en-GB']) {
    try {
      const parts = new Intl.DateTimeFormat(locale, {
        timeZone,
        timeZoneName: 'short',
      }).formatToParts(date);
      const shortName = (parts.find((p) => p.type === 'timeZoneName')?.value || '').trim();
      if (shortName && !/^GMT[+-]\d+/i.test(shortName) && !/^UTC[+-]\d+/i.test(shortName)) {
        return shortName;
      }
    } catch {
      // Try next locale/fallback
    }
  }

  if (IANA_ABBREV_FALLBACKS[timeZone]) {
    return IANA_ABBREV_FALLBACKS[timeZone];
  }

  // Handle DST-aware Australian & New Zealand long names (e.g. AEST/AEDT, AWST, NZST/NZDT)
  try {
    const longName =
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        timeZoneName: 'long',
      })
        .formatToParts(date)
        .find((p) => p.type === 'timeZoneName')?.value || '';
    if (longName) {
      const words = longName.split(/\s+/).filter(Boolean);
      if (
        words.length >= 3 &&
        words.length <= 4 &&
        /^(Australian|New Zealand|West Africa|Central Africa|East Africa|South Africa|Japan|India|China|Korea|Philippine|Singapore|Indochina|Arabian|Gulf|Pakistan|Bangladesh)/i.test(
          longName
        )
      ) {
        if (/^New Zealand/i.test(longName)) {
          return /Daylight|Summer/i.test(longName) ? 'NZDT' : 'NZST';
        }
        return words.map((w) => w.charAt(0).toUpperCase()).join('');
      }
    }
  } catch {
    // Ignore and fall back to offset only
  }

  return '';
}

export function detectUserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}

export function formatTimezoneDisplay(date: Date, timeZone?: string): string {
  const resolvedTz = timeZone || detectUserTimezone();
  const offset = getUtcOffsetLabel(date, resolvedTz || undefined);
  const abbrev = getTimezoneAbbreviation(date, resolvedTz || undefined);
  if (abbrev) {
    return `${abbrev} (${offset})`;
  }
  return offset;
}

export const GreetingCard: React.FC<GreetingCardProps> = ({
  displayName,
  email,
  className = '',
}) => {
  const [now, setNow] = useState<Date | null>(null);
  const [timeZone, setTimeZone] = useState<string>('');

  useEffect(() => {
    setTimeZone(detectUserTimezone());
    setNow(new Date());

    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let intervalId: ReturnType<typeof setInterval> | null = null;
    let disposed = false;

    const tick = () => {
      if (disposed) return;
      const current = new Date();
      setNow(current);
      // Keep timezone fresh if the user travels or changes system timezone
      const detected = detectUserTimezone();
      setTimeZone((prev) => (prev === detected ? prev : detected));
    };

    // Align the repeating 1s interval cleanly to the wall-clock second boundary
    const msUntilNextSecond = Math.max(20, 1000 - (Date.now() % 1000));
    timeoutId = setTimeout(() => {
      tick();
      intervalId = setInterval(tick, 1000);
    }, msUntilNextSecond);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        tick();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      disposed = true;
      if (timeoutId !== null) clearTimeout(timeoutId);
      if (intervalId !== null) clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  const firstName = useMemo(
    () => extractFirstName(displayName, email),
    [displayName, email]
  );

  const greetingText = useMemo(() => {
    if (!now) return '';
    const prefix = getGreetingForHour(getLocalHour24(now, timeZone || undefined));
    return firstName ? `${prefix}, ${firstName}` : prefix;
  }, [now, timeZone, firstName]);

  const dateText = useMemo(() => {
    if (!now) return '';
    return formatFullDate(now, timeZone || undefined);
  }, [now, timeZone]);

  const clockText = useMemo(() => {
    if (!now) return '';
    return formatDigitalClock(now, timeZone || undefined);
  }, [now, timeZone]);

  const timezoneText = useMemo(() => {
    if (!now) return '';
    return formatTimezoneDisplay(now, timeZone || undefined);
  }, [now, timeZone]);

  return (
    <section
      aria-label="Personalised greeting and live clock"
      className={`rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200/90 dark:border-slate-800 shadow-xs px-5 py-4 sm:px-6 sm:py-5 transition-colors ${className}`}
    >
      <div className="min-w-0 space-y-1.5">
        <h1 className="font-display font-bold text-xl sm:text-2xl tracking-tight text-slate-900 dark:text-white leading-snug truncate">
          {greetingText || '\u00A0'}
        </h1>
        <p className="text-xs sm:text-sm font-medium text-slate-500 dark:text-slate-400">
          {dateText || '\u00A0'}
        </p>
        <div className="pt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="inline-flex items-center gap-1.5 text-sm sm:text-base font-display font-semibold text-purple-700 dark:text-purple-400 tabular-nums">
            <Clock className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0" aria-hidden="true" />
            <span>{clockText || '\u00A0'}</span>
          </span>
          {timezoneText && (
            <span className="text-xs sm:text-sm font-medium text-slate-500 dark:text-slate-400">
              {timezoneText}
            </span>
          )}
        </div>
      </div>
    </section>
  );
};
