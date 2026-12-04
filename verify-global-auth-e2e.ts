import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import WebSocket from 'ws';
import { db, runMigrations } from './server/db';
import { verifyAuthTokenAndSession } from './server/auth';
import { createApiRouter } from './server/routes';
import {
  attachSessionWebSocketServer,
  checkFirebaseTokenAgainstSessionState,
  createOrResumeSessionForUser,
  refreshServerSession,
  revokeAllSessionsForUid,
  verifyServerSessionToken,
} from './server/sessionManager';
import {
  broadcastGlobalLogout,
  clearAllUserCaches,
  getStoredAuthSession,
  setStoredAuthSession,
  subscribeGlobalLogoutEvents,
} from './src/lib/authSession';
import {
  getLocalCachedNotes,
  saveLocalCachedNotes,
  setOfflineSyncStorageAdapter,
  type StorageAdapter,
} from './src/lib/offlineSyncQueue';
import type { Note } from './src/types';

class MemoryStorage implements StorageAdapter {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

async function runGlobalAuthE2E() {
  runMigrations();

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', createApiRouter());

  const server = http.createServer(app);
  attachSessionWebSocketServer(server, verifyAuthTokenAndSession);

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsBaseUrl = `ws://127.0.0.1:${addr.port}`;

  const UID_A = `test_global_auth_A_${Date.now()}`;
  const UID_B = `test_global_auth_B_${Date.now()}`;

  const cleanupDbForTestUids = () => {
    for (const uid of [UID_A, UID_B]) {
      try {
        db.prepare('DELETE FROM user_auth_sessions WHERE uid = ?').run(uid);
        db.prepare('DELETE FROM user_session_state WHERE uid = ?').run(uid);
        db.prepare('DELETE FROM user_preferences WHERE uid = ?').run(uid);
        db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(uid);
      } catch {
        // Ignore cleanup errors
      }
    }
  };

  try {
    // -------------------------------------------------------------------------
    // 1. Setup: Mint active server sessions & admin session for Account A and Account B
    // -------------------------------------------------------------------------
    const issuedA1 = await createOrResumeSessionForUser({
      user: {
        uid: UID_A,
        email: 'accounta@example.com',
        emailVerified: true,
        name: 'Account A',
        avatarUrl: '',
      },
      firebasePayload: { iat: Math.floor(Date.now() / 1000) - 5 },
      mode: 'login',
      deviceLabel: 'Browser A',
      ipAddress: '127.0.0.1',
      userAgent: 'TestAgent/1.0',
    });
    const issuedB1 = await createOrResumeSessionForUser({
      user: {
        uid: UID_B,
        email: 'accountb@example.com',
        emailVerified: true,
        name: 'Account B',
        avatarUrl: '',
      },
      firebasePayload: { iat: Math.floor(Date.now() / 1000) - 5 },
      mode: 'login',
      deviceLabel: 'Browser B',
      ipAddress: '127.0.0.1',
      userAgent: 'TestAgent/1.0',
    });

    assert.equal(issuedA1.sessionVersion, 1);
    assert.equal(issuedB1.sessionVersion, 1);

    // Seed an active admin_session row for Account A to confirm admin revocation
    db.prepare(
      'INSERT INTO admin_sessions (id, user_id, email, token_hash, pin_slot, is_active, created_at, expires_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)'
    ).run(`adm_${UID_A}`, UID_A, 'accounta@example.com', `hash_${UID_A}`, 'slot1', Date.now(), Date.now() + 60_000);

    // Confirm valid session returns 200 on session-status & preferences
    const statusA = await fetch(`${baseUrl}/api/auth/session-status`, {
      headers: { Authorization: `Bearer ${issuedA1.sessionToken}` },
    });
    assert.equal(statusA.status, 200);

    const prefsB = await fetch(`${baseUrl}/api/preferences`, {
      headers: { 'X-Keep-Session': issuedB1.sessionToken, Authorization: `Bearer ${issuedB1.sessionToken}` },
    });
    assert.equal(prefsB.status, 200);

    // -------------------------------------------------------------------------
    // 2. Connect real-time SSE + WebSocket listeners for Account A and Account B
    // -------------------------------------------------------------------------
    let sseReceivedLogoutForA = false;
    const sseAbort = new AbortController();
    const sseReady = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('SSE timeout')), 5000);
      fetch(`${baseUrl}/api/auth/session-stream?sessionToken=${encodeURIComponent(issuedA1.sessionToken)}`, {
        signal: sseAbort.signal,
      })
        .then(async (res) => {
          assert.equal(res.status, 200);
          const reader = res.body!.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            if (buffer.includes('session_revoked') && buffer.includes('GLOBAL_LOGOUT')) {
              sseReceivedLogoutForA = true;
              clearTimeout(timeout);
              resolve();
              return;
            }
          }
        })
        .catch((err) => {
          if (!sseAbort.signal.aborted) reject(err);
        });
    });

    let wsReceivedLogoutForA = false;
    const wsA = new WebSocket(
      `${wsBaseUrl}/ws/auth-session?sessionToken=${encodeURIComponent(issuedA1.sessionToken)}`
    );
    await new Promise<void>((resolve, reject) => {
      wsA.once('open', () => resolve());
      wsA.once('error', reject);
    });
    const wsLogoutPromiseA = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('WS A timeout')), 5000);
      wsA.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg?.type === 'GLOBAL_LOGOUT' && msg?.uid === UID_A) {
          wsReceivedLogoutForA = true;
          clearTimeout(timeout);
          resolve();
        }
      });
    });

    let wsReceivedLogoutForB = false;
    const wsB = new WebSocket(
      `${wsBaseUrl}/ws/auth-session?sessionToken=${encodeURIComponent(issuedB1.sessionToken)}`
    );
    await new Promise<void>((resolve, reject) => {
      wsB.once('open', () => resolve());
      wsB.once('error', reject);
    });
    wsB.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg?.type === 'GLOBAL_LOGOUT') {
        wsReceivedLogoutForB = true;
      }
    });

    // Give SSE stream a brief tick to finish handshake
    await new Promise((r) => setTimeout(r, 80));

    // -------------------------------------------------------------------------
    // 3. Account A executes Global Sign Out (POST /api/auth/logout-all)
    // -------------------------------------------------------------------------
    const logoutResA = await fetch(`${baseUrl}/api/auth/logout-all`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Keep-Session': issuedA1.sessionToken,
      },
      body: JSON.stringify({ reason: 'user_signout' }),
    });
    assert.equal(logoutResA.status, 200);
    const logoutJsonA = (await logoutResA.json()) as any;
    assert.equal(logoutJsonA.ok, true);
    assert.equal(logoutJsonA.revoked, true);
    assert.equal(logoutJsonA.uid, UID_A);
    assert.equal(logoutJsonA.sessionVersion, 2);

    // Wait for real-time SSE + WS revocation pushes on Account A
    await Promise.all([sseReady, wsLogoutPromiseA]);
    assert.equal(sseReceivedLogoutForA, true, 'SSE stream must receive GLOBAL_LOGOUT push immediately');
    assert.equal(wsReceivedLogoutForA, true, 'WebSocket stream must receive GLOBAL_LOGOUT push immediately');
    assert.equal(wsReceivedLogoutForB, false, 'Account B WebSocket must NOT receive Account A logout');

    // Admin session row for Account A must be deactivated
    const adminRow = db.prepare('SELECT is_active FROM admin_sessions WHERE user_id = ?').get(UID_A) as
      | { is_active: number }
      | undefined;
    assert.equal(adminRow?.is_active, 0, 'Admin sessions for Account A must be deactivated on sign-out');

    // -------------------------------------------------------------------------
    // 4. Cached Access Token & Refresh Token & Old Firebase iat Rejection
    // -------------------------------------------------------------------------
    await assert.rejects(
      () => verifyServerSessionToken(issuedA1.sessionToken),
      (err: any) => err?.code === 'SESSION_REVOKED'
    );

    const apiAfterRevokeA = await fetch(`${baseUrl}/api/preferences`, {
      headers: { Authorization: `Bearer ${issuedA1.sessionToken}` },
    });
    assert.equal(apiAfterRevokeA.status, 401);
    const apiErrJson = (await apiAfterRevokeA.json()) as any;
    assert.equal(apiErrJson.code, 'SESSION_REVOKED');

    const statusOfflineReconnectA = await fetch(`${baseUrl}/api/auth/session-status`, {
      headers: { 'X-Keep-Session': issuedA1.sessionToken },
    });
    assert.equal(statusOfflineReconnectA.status, 401);
    assert.equal(((await statusOfflineReconnectA.json()) as any).code, 'SESSION_REVOKED');

    const refreshResA = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: issuedA1.refreshToken }),
    });
    assert.equal(refreshResA.status, 401);
    assert.equal(((await refreshResA.json()) as any).code, 'SESSION_REVOKED');

    // Stale pre-logout Firebase ID token iat must be rejected against user_session_state
    assert.throws(
      () =>
        checkFirebaseTokenAgainstSessionState(UID_A, {
          iat: Math.floor(Date.now() / 1000) - 5,
        }),
      (err: any) => err?.code === 'SESSION_REVOKED'
    );

    // Account B remains 100% unaffected!
    const statusBAfterALogout = await fetch(`${baseUrl}/api/auth/session-status`, {
      headers: { Authorization: `Bearer ${issuedB1.sessionToken}` },
    });
    assert.equal(statusBAfterALogout.status, 200);
    const refreshedB = await refreshServerSession({ refreshToken: issuedB1.refreshToken });
    assert.ok(refreshedB.sessionToken);

    // -------------------------------------------------------------------------
    // 5. Idempotent repeated sign-out calls succeed cleanly
    // -------------------------------------------------------------------------
    const repeatLogout = await fetch(`${baseUrl}/api/auth/logout-all`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Keep-Session': issuedA1.sessionToken,
      },
      body: JSON.stringify({ reason: 'repeated_click' }),
    });
    assert.equal(repeatLogout.status, 200);
    const repeatJson = (await repeatLogout.json()) as any;
    assert.equal(repeatJson.ok, true);
    assert.equal(repeatJson.revoked, true);

    // -------------------------------------------------------------------------
    // 6. Fresh Re-Login mints higher sessionVersion while OLD tokens stay permanently revoked
    // -------------------------------------------------------------------------
    const issuedA2 = await createOrResumeSessionForUser({
      user: {
        uid: UID_A,
        email: 'accounta@example.com',
        emailVerified: true,
        name: 'Account A',
        avatarUrl: '',
      },
      firebasePayload: { iat: Math.floor(Date.now() / 1000) + 5 },
      mode: 'login',
      deviceLabel: 'Browser A Re-Login',
    });
    assert.ok(issuedA2.sessionVersion >= 3);
    const newSessionOk = await fetch(`${baseUrl}/api/auth/session-status`, {
      headers: { Authorization: `Bearer ${issuedA2.sessionToken}` },
    });
    assert.equal(newSessionOk.status, 200);

    // Old JWT issuedA1 from before logout remains permanently rejected even after fresh re-login!
    const oldTokenStillRevoked = await fetch(`${baseUrl}/api/preferences`, {
      headers: { Authorization: `Bearer ${issuedA1.sessionToken}` },
    });
    assert.equal(oldTokenStillRevoked.status, 401);
    assert.equal(((await oldTokenStillRevoked.json()) as any).code, 'SESSION_REVOKED');

    // -------------------------------------------------------------------------
    // 7. Client Per-UID Cache Isolation & BroadcastChannel Cross-Tab Cleanup
    // -------------------------------------------------------------------------
    const memStorage = new MemoryStorage();
    setOfflineSyncStorageAdapter(memStorage);
    (globalThis as any).localStorage = {
      _data: new Map<string, string>(),
      getItem(k: string) {
        return this._data.get(k) ?? null;
      },
      setItem(k: string, v: string) {
        this._data.set(k, v);
      },
      removeItem(k: string) {
        this._data.delete(k);
      },
    };
    saveLocalCachedNotes(UID_A, [
      {
        id: 'n_a',
        userId: UID_A,
        title: 'Secret A',
        content: '',
        color: '#FFFFFF',
        isPinned: false,
        isStarred: false,
        isArchived: false,
        isInTrash: false,
        trashDeletedAt: null,
        labels: [],
        checklist: [],
        imageUris: [],
        drawingUris: [],
        audioUris: [],
        reminderTime: null,
        createdAt: 1,
        updatedAt: 1,
      } as Note,
    ]);
    saveLocalCachedNotes(UID_B, [
      {
        id: 'n_b',
        userId: UID_B,
        title: 'Secret B',
        content: '',
        color: '#FFFFFF',
        isPinned: false,
        isStarred: false,
        isArchived: false,
        isInTrash: false,
        trashDeletedAt: null,
        labels: [],
        checklist: [],
        imageUris: [],
        drawingUris: [],
        audioUris: [],
        reminderTime: null,
        createdAt: 1,
        updatedAt: 1,
      } as Note,
    ]);
    setStoredAuthSession({
      uid: UID_A,
      sessionToken: issuedA2.sessionToken,
      refreshToken: issuedA2.refreshToken,
      sessionId: issuedA2.sessionId,
      sessionVersion: issuedA2.sessionVersion,
      establishedAtMs: Date.now(),
    });
    setStoredAuthSession({
      uid: UID_B,
      sessionToken: refreshedB.sessionToken,
      refreshToken: refreshedB.refreshToken,
      sessionId: refreshedB.sessionId,
      sessionVersion: refreshedB.sessionVersion,
      establishedAtMs: Date.now(),
    });

    broadcastGlobalLogout(UID_A, { reason: 'user_signout', sessionVersion: 4 });
    clearAllUserCaches(UID_A);

    assert.equal(getLocalCachedNotes(UID_A).length, 0, 'UID_A cached notes must be cleared');
    assert.equal(getStoredAuthSession(UID_A), null, 'UID_A stored session must be cleared');
    assert.equal(getLocalCachedNotes(UID_B).length, 1, 'UID_B cached notes must remain untouched');
    assert.ok(getStoredAuthSession(UID_B), 'UID_B stored session must remain intact');

    // Also verify subscribeGlobalLogoutEvents is safe in Node/non-window environments
    const unsubNoop = subscribeGlobalLogoutEvents(UID_A, { onRevoked: () => {} });
    unsubNoop();

    // Direct call revokeAllSessionsForUid cleanup check
    const finalRevokeA = revokeAllSessionsForUid({ uid: UID_A, reason: 'test_complete' });
    assert.equal(finalRevokeA.uid, UID_A);
    assert.ok(finalRevokeA.sessionVersion >= 4);

    sseAbort.abort();
    wsA.close();
    wsB.close();
    console.log(
      'PASS: All Global Authentication & Session Revocation E2E tests passed (SSE push, WS push, HTTP 401 SESSION_REVOKED, refresh token revocation, offline reconnect check, re-login higher version isolation, per-UID isolation, idempotent logout, admin session purge, and cache isolation)!'
    );
  } finally {
    cleanupDbForTestUids();
    try {
      server.closeAllConnections?.();
    } catch {
      // Ignore
    }
    await Promise.race([
      new Promise<void>((resolve) => server.close(() => resolve())),
      new Promise<void>((resolve) => setTimeout(resolve, 1000)),
    ]);
  }
}

runGlobalAuthE2E()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('GLOBAL AUTH TEST FAILURE:', err);
    process.exit(1);
  });
