import { clearUserOfflineMemoryState } from './offlineSyncQueue';
import { safeRandomId } from './id';

export interface StoredAuthSession {
  uid: string;
  sessionToken: string;
  refreshToken: string;
  sessionId: string;
  sessionVersion: number;
  revokedBeforeMs?: number;
  establishedAtMs: number;
}

export interface GlobalLogoutNotification {
  type: 'GLOBAL_LOGOUT';
  uid: string;
  reason: string;
  source: 'tab' | 'sse' | 'ws' | 'firestore' | 'api';
  sessionVersion?: number;
  revokedAtMs?: number;
  sourceTabId?: string;
  timestamp: number;
}

const SESSION_STORAGE_PREFIX = 'tgk_session_v1_';
const ADMIN_SESSION_STORAGE_KEY = 'tgk_admin_session_token';
const BROADCAST_CHANNEL_NAME = 'tgk_global_auth';
const STORAGE_LOGOUT_EVENT_KEY = 'tgk_global_logout_event';
const CURRENT_TAB_ID = `tab_${safeRandomId()}`;

const USER_CACHE_KEY_PREFIXES = [
  'tgk_notes_',
  'tgk_note_tombs_',
  'tgk_keep_tombs_',
  'tgk_sync_queue_',
  'tgk_labels_',
  'tgk_keep_ckpt_',
  'tgk_keep_failed_att_',
  SESSION_STORAGE_PREFIX,
];

let activeSessionUid: string | null = null;
const memorySessionByUid = new Map<string, StoredAuthSession>();

function getSessionStorageKey(uid: string): string {
  return `${SESSION_STORAGE_PREFIX}${uid}`;
}

export function getTabSessionId(): string {
  return CURRENT_TAB_ID;
}

export function setActiveAuthSessionUid(uid: string | null): void {
  activeSessionUid = uid || null;
}

export function getActiveAuthSessionUid(): string | null {
  return activeSessionUid;
}

export function getStoredAuthSession(uid?: string | null): StoredAuthSession | null {
  const targetUid = uid || activeSessionUid;
  if (!targetUid) return null;
  const mem = memorySessionByUid.get(targetUid);
  if (mem) return mem;
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(getSessionStorageKey(targetUid));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.uid === targetUid &&
      typeof parsed.sessionToken === 'string' &&
      parsed.sessionToken.length > 0
    ) {
      const normalized: StoredAuthSession = {
        uid: targetUid,
        sessionToken: parsed.sessionToken,
        refreshToken: String(parsed.refreshToken || ''),
        sessionId: String(parsed.sessionId || ''),
        sessionVersion: Number(parsed.sessionVersion || 1),
        revokedBeforeMs: Number(parsed.revokedBeforeMs || 0),
        establishedAtMs: Number(parsed.establishedAtMs || Date.now()),
      };
      memorySessionByUid.set(targetUid, normalized);
      return normalized;
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

export function setStoredAuthSession(session: StoredAuthSession): void {
  if (!session?.uid || !session?.sessionToken) return;
  activeSessionUid = session.uid;
  memorySessionByUid.set(session.uid, session);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(getSessionStorageKey(session.uid), JSON.stringify(session));
    }
  } catch {
    // Ignore storage write errors
  }
}

export function clearStoredAuthSession(uid?: string | null): void {
  const targetUid = uid || activeSessionUid;
  if (!targetUid) {
    activeSessionUid = null;
    return;
  }
  if (activeSessionUid === targetUid) {
    activeSessionUid = null;
  }
  memorySessionByUid.delete(targetUid);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(getSessionStorageKey(targetUid));
    }
  } catch {
    // Ignore storage errors
  }
}

export function getActiveSessionToken(uid?: string | null): string {
  return getStoredAuthSession(uid)?.sessionToken || '';
}

export function clearAllUserCaches(uid: string): void {
  if (!uid) return;
  clearUserOfflineMemoryState(uid);
  clearStoredAuthSession(uid);

  const removeKeys = (store: Storage | undefined) => {
    if (!store) return;
    try {
      for (const prefix of USER_CACHE_KEY_PREFIXES) {
        store.removeItem(`${prefix}${uid}`);
      }
      store.removeItem(ADMIN_SESSION_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  };

  if (typeof localStorage !== 'undefined') {
    removeKeys(localStorage);
  }
  if (typeof sessionStorage !== 'undefined') {
    removeKeys(sessionStorage);
  }
}

export function broadcastGlobalLogout(
  uid: string,
  payload?: {
    reason?: string;
    sessionVersion?: number;
    revokedAtMs?: number;
  }
): void {
  if (!uid) return;
  const eventPayload: GlobalLogoutNotification = {
    type: 'GLOBAL_LOGOUT',
    uid,
    reason: payload?.reason || 'SESSION_REVOKED',
    source: 'tab',
    sessionVersion: payload?.sessionVersion,
    revokedAtMs: payload?.revokedAtMs ?? Date.now(),
    sourceTabId: CURRENT_TAB_ID,
    timestamp: Date.now(),
  };

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      channel.postMessage(eventPayload);
      channel.close();
    }
  } catch {
    // Ignore BroadcastChannel errors
  }

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_LOGOUT_EVENT_KEY, JSON.stringify(eventPayload));
    }
  } catch {
    // Ignore storage errors
  }
}

export interface GlobalLogoutSubscriptionOptions {
  sessionToken?: string;
  firebaseToken?: string;
  onRevoked: (info: {
    reason: string;
    source: 'tab' | 'sse' | 'ws' | 'firestore' | 'api';
    sessionVersion?: number;
    revokedAtMs?: number;
  }) => void;
  checkStatusFn?: () => Promise<{ revoked: boolean; reason?: string }>;
}

export function subscribeGlobalLogoutEvents(
  uid: string,
  options: GlobalLogoutSubscriptionOptions
): () => void {
  if (!uid || typeof window === 'undefined') {
    return () => {};
  }

  let closed = false;
  let notified = false;
  const triggerRevoked = (info: {
    reason: string;
    source: 'tab' | 'sse' | 'ws' | 'firestore' | 'api';
    sessionVersion?: number;
    revokedAtMs?: number;
  }) => {
    if (closed || notified) return;
    notified = true;
    options.onRevoked(info);
  };

  const handleParsedEvent = (raw: any, fallbackSource: 'tab' | 'sse' | 'ws') => {
    if (!raw || typeof raw !== 'object') return;
    if (raw.type !== 'GLOBAL_LOGOUT' && raw.type !== 'session_revoked') return;
    if (raw.uid && raw.uid !== uid) return;
    if (fallbackSource === 'tab' && raw.sourceTabId === CURRENT_TAB_ID) return;
    triggerRevoked({
      reason: String(raw.reason || 'SESSION_REVOKED'),
      source: fallbackSource,
      sessionVersion: typeof raw.sessionVersion === 'number' ? raw.sessionVersion : undefined,
      revokedAtMs: typeof raw.revokedAtMs === 'number' ? raw.revokedAtMs : undefined,
    });
  };

  // 1. Cross-tab BroadcastChannel listener
  let bc: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      bc = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      bc.onmessage = (ev) => {
        handleParsedEvent(ev.data, 'tab');
      };
    } catch {
      bc = null;
    }
  }

  // 2. Cross-tab localStorage event listener
  const onStorage = (ev: StorageEvent) => {
    if (ev.key !== STORAGE_LOGOUT_EVENT_KEY || !ev.newValue) return;
    try {
      const parsed = JSON.parse(ev.newValue);
      handleParsedEvent(parsed, 'tab');
    } catch {
      // Ignore malformed storage payload
    }
  };
  window.addEventListener('storage', onStorage);

  // 3. Real-time Server-Sent Events stream (/api/auth/session-stream)
  let eventSource: EventSource | null = null;
  if (typeof EventSource !== 'undefined' && (options.sessionToken || options.firebaseToken)) {
    try {
      const params = new URLSearchParams();
      if (options.sessionToken) params.set('sessionToken', options.sessionToken);
      if (options.firebaseToken) params.set('firebaseToken', options.firebaseToken);
      eventSource = new EventSource(`/api/auth/session-stream?${params.toString()}`);
      eventSource.addEventListener('session_revoked', (ev: MessageEvent) => {
        try {
          const data = JSON.parse(String(ev.data || '{}'));
          handleParsedEvent({ ...data, type: 'GLOBAL_LOGOUT' }, 'sse');
        } catch {
          triggerRevoked({ reason: 'SESSION_REVOKED', source: 'sse' });
        }
      });
    } catch {
      eventSource = null;
    }
  }

  // 4. Real-time WebSocket stream (/ws/auth-session) with bounded backoff reconnect
  let ws: WebSocket | null = null;
  let wsReconnectTimer: number | null = null;
  let wsAttempt = 0;

  const connectWs = () => {
    if (closed || notified || typeof WebSocket === 'undefined') return;
    if (!options.sessionToken && !options.firebaseToken) return;
    try {
      const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const params = new URLSearchParams();
      if (options.sessionToken) params.set('sessionToken', options.sessionToken);
      if (options.firebaseToken) params.set('firebaseToken', options.firebaseToken);
      const url = `${wsProto}//${window.location.host}/ws/auth-session?${params.toString()}`;
      ws = new WebSocket(url);
      ws.onopen = () => {
        wsAttempt = 0;
      };
      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(String(ev.data || '{}'));
          if (data?.type === 'GLOBAL_LOGOUT' || data?.reason === 'SESSION_REVOKED') {
            handleParsedEvent({ ...data, type: 'GLOBAL_LOGOUT' }, 'ws');
          }
        } catch {
          // Ignore malformed WS messages
        }
      };
      ws.onclose = (ev) => {
        ws = null;
        if (closed || notified) return;
        if (ev.code === 4401) {
          triggerRevoked({ reason: 'SESSION_REVOKED', source: 'ws' });
          return;
        }
        const delayMs = Math.min(15_000, 1_000 * Math.pow(2, Math.min(wsAttempt, 4)));
        wsAttempt++;
        wsReconnectTimer = window.setTimeout(connectWs, delayMs);
      };
      ws.onerror = () => {
        // Error triggers onclose retry
      };
    } catch {
      // Ignore WS initialization failures
    }
  };
  connectWs();

  // 5. Offline-recovery / window focus / visibility check via session-status API
  let lastStatusCheckMs = 0;
  let statusCheckInFlight = false;
  const runStatusCheck = () => {
    if (closed || notified || statusCheckInFlight || !options.checkStatusFn) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const now = Date.now();
    if (now - lastStatusCheckMs < 4_000) return;
    lastStatusCheckMs = now;
    statusCheckInFlight = true;
    options
      .checkStatusFn()
      .then((res) => {
        if (res?.revoked) {
          triggerRevoked({ reason: res.reason || 'SESSION_REVOKED', source: 'api' });
        }
      })
      .catch(() => {})
      .finally(() => {
        statusCheckInFlight = false;
      });
  };

  const onOnline = () => runStatusCheck();
  const onFocus = () => runStatusCheck();
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') runStatusCheck();
  };

  window.addEventListener('online', onOnline);
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', onVisibilityChange);

  return () => {
    closed = true;
    try {
      bc?.close();
    } catch {}
    window.removeEventListener('storage', onStorage);
    try {
      eventSource?.close();
    } catch {}
    if (wsReconnectTimer !== null) {
      window.clearTimeout(wsReconnectTimer);
    }
    try {
      ws?.close();
    } catch {}
    window.removeEventListener('online', onOnline);
    window.removeEventListener('focus', onFocus);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
