import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { firebaseAuth } from './firebase';

export const KEEP_SCOPES = [
  'https://www.googleapis.com/auth/keep',
  'https://www.googleapis.com/auth/keep.readonly',
];

/**
 * In-memory-only Google Keep OAuth access token cache.
 * Per security guidelines, OAuth access tokens are NEVER persisted in localStorage or sessionStorage.
 */
let cachedKeepAccessToken: string | null = null;
let cachedKeepEmail: string | null = null;

export function getInMemoryKeepToken(): string | null {
  return cachedKeepAccessToken;
}

export function getInMemoryKeepEmail(): string | null {
  return cachedKeepEmail;
}

export function setInMemoryKeepToken(token: string | null, email?: string | null): void {
  cachedKeepAccessToken = token ? token.trim() : null;
  if (email !== undefined) {
    cachedKeepEmail = email;
  }
}

export function clearInMemoryKeepToken(): void {
  cachedKeepAccessToken = null;
  cachedKeepEmail = null;
}

/**
 * Initiates client-side Google Workspace OAuth consent requesting Google Keep API scopes.
 * Does NOT use server-side redirect flows or stored OAuth client secrets.
 */
export async function requestGoogleKeepAccess(): Promise<{
  accessToken: string;
  email: string;
}> {
  const provider = new GoogleAuthProvider();
  provider.addScope('https://www.googleapis.com/auth/keep');
  provider.addScope('https://www.googleapis.com/auth/keep.readonly');
  provider.setCustomParameters({
    prompt: 'consent select_account',
    include_granted_scopes: 'true',
  });

  const result = await signInWithPopup(firebaseAuth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken || '';
  const email = result.user.email || '';

  if (!accessToken) {
    throw new Error('Google did not return an OAuth access token for this session.');
  }

  cachedKeepAccessToken = accessToken;
  cachedKeepEmail = email;

  return { accessToken, email };
}
