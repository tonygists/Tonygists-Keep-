import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const SECRET_FILE = path.join(DATA_DIR, '.server-secrets.json');

interface ServerSecrets {
  mediaSigningKey: string;
  sessionSecret?: string;
}

function loadOrCreateSecrets(): { mediaSigningKey: string } {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  let fileSecrets: Partial<ServerSecrets> = {};
  if (fs.existsSync(SECRET_FILE)) {
    try {
      fileSecrets = JSON.parse(fs.readFileSync(SECRET_FILE, 'utf8'));
    } catch {
      fileSecrets = {};
    }
  }

  const mediaSigningKey =
    fileSecrets.mediaSigningKey ||
    fileSecrets.sessionSecret ||
    crypto.randomBytes(32).toString('hex');

  if (!fileSecrets.mediaSigningKey) {
    try {
      fs.writeFileSync(
        SECRET_FILE,
        JSON.stringify({ mediaSigningKey }, null, 2),
        { mode: 0o600 }
      );
    } catch {
      // Ignore write failures on read-only filesystems
    }
  }

  return { mediaSigningKey };
}

const SECRETS = loadOrCreateSecrets();

export function generateToken(bytes = 24): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function signMediaKey(uid: string, mediaFilename: string): string {
  return crypto
    .createHmac('sha256', SECRETS.mediaSigningKey)
    .update(`${uid}/${mediaFilename}`)
    .digest('base64url');
}

export function verifyMediaSignature(
  uid: string,
  mediaFilename: string,
  sig: string | undefined
): boolean {
  if (!sig || typeof sig !== 'string') return false;
  const expected = signMediaKey(uid, mediaFilename);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
