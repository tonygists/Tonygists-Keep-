import crypto from 'crypto';

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data).digest();
}

export interface R2S3Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  publicBaseUrl: string;
}

export function getR2S3Config(): R2S3Config | null {
  const accountId = (process.env.R2_ACCOUNT_ID || '').trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim();
  const bucketName = (process.env.R2_BUCKET_NAME || 'tonygists-keep-apk').trim();
  const publicBaseUrl = getR2PublicBaseUrl();

  if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
    return null;
  }
  return { accountId, accessKeyId, secretAccessKey, bucketName, publicBaseUrl };
}

export function isR2S3Configured(): boolean {
  return getR2S3Config() !== null;
}

export function getR2PublicBaseUrl(): string {
  const raw = (process.env.R2_PUBLIC_URL || 'https://download.tonygists.name.ng').trim();
  return raw.replace(/\/+$/, '');
}

export function buildR2PublicUrl(objectKey: string): string {
  const cleanKey = objectKey.replace(/^\/+/, '');
  return `${getR2PublicBaseUrl()}/${cleanKey}`;
}

function encodeR2Path(bucket: string, key: string): string {
  const segments = [bucket, ...key.replace(/^\/+/, '').split('/')].map((seg) =>
    encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  );
  return `/${segments.join('/')}`;
}

async function signedR2Request(params: {
  method: 'PUT' | 'HEAD' | 'GET' | 'DELETE';
  key: string;
  body?: Buffer;
  contentType?: string;
}): Promise<Response> {
  const cfg = getR2S3Config();
  if (!cfg) {
    throw new Error('Cloudflare R2 S3 credentials are not configured.');
  }

  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = encodeR2Path(cfg.bucketName, params.key);
  const endpointUrl = `https://${host}${canonicalUri}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'auto';
  const service = 's3';

  const payloadBuf = params.body || Buffer.alloc(0);
  const payloadHash = sha256Hex(payloadBuf);

  const headerMap: Record<string, string> = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (params.contentType) {
    headerMap['content-type'] = params.contentType;
  }

  const sortedHeaderKeys = Object.keys(headerMap).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headerMap[k]}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalRequest = [
    params.method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const fetchHeaders: Record<string, string> = {
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    Authorization: authorization,
  };
  if (params.contentType) {
    fetchHeaders['Content-Type'] = params.contentType;
  }

  return fetch(endpointUrl, {
    method: params.method,
    headers: fetchHeaders,
    body: params.method === 'PUT' ? new Uint8Array(payloadBuf) : undefined,
  });
}

export async function headR2Object(key: string): Promise<{ exists: boolean; size?: number; contentType?: string }> {
  if (!isR2S3Configured()) {
    return { exists: false };
  }
  const res = await signedR2Request({ method: 'HEAD', key });
  if (res.status === 404) return { exists: false };
  if (!res.ok) {
    throw new Error(`R2 HEAD failed (${res.status}) for ${key}`);
  }
  const len = Number(res.headers.get('content-length') || 0);
  return {
    exists: true,
    size: Number.isFinite(len) ? len : undefined,
    contentType: res.headers.get('content-type') || undefined,
  };
}

export async function putR2ObjectAndVerify(
  key: string,
  body: Buffer,
  contentType: string
): Promise<{ publicUrl: string; size: number }> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const putRes = await signedR2Request({
        method: 'PUT',
        key,
        body,
        contentType,
      });
      if (!putRes.ok) {
        const text = await putRes.text().catch(() => '');
        throw new Error(`R2 PUT failed (${putRes.status}): ${text.slice(0, 200)}`);
      }
      const head = await headR2Object(key);
      if (!head.exists) {
        throw new Error(`R2 upload verification failed: object not found at ${key}`);
      }
      return {
        publicUrl: buildR2PublicUrl(key),
        size: head.size ?? body.byteLength,
      };
    } catch (err: any) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastError || new Error('R2 upload failed');
}

export async function getR2Object(key: string): Promise<{ body: Buffer; contentType: string } | null> {
  if (!isR2S3Configured()) return null;
  const res = await signedR2Request({ method: 'GET', key });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`R2 GET failed (${res.status}) for ${key}`);
  }
  const arr = await res.arrayBuffer();
  return {
    body: Buffer.from(arr),
    contentType: res.headers.get('content-type') || 'application/octet-stream',
  };
}

export async function deleteR2ObjectAndVerify(key: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isR2S3Configured()) return { ok: true };
  try {
    const delRes = await signedR2Request({ method: 'DELETE', key });
    if (!delRes.ok && delRes.status !== 404 && delRes.status !== 204) {
      return { ok: false, error: `R2 DELETE failed (${delRes.status}) for ${key}` };
    }
    const head = await headR2Object(key);
    if (head.exists) {
      return { ok: false, error: `Verification failed: ${key} still exists in R2` };
    }
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || `Failed to delete R2 object ${key}` };
  }
}
