import crypto from 'node:crypto';
import { D1Database } from './storage/d1.database.js';
import type { LicenseRow } from './storage/d1.database.js';

interface AuthorizationDependencies {
  publicKey: string;
  findLicense: (code: string) => Promise<LicenseRow | null>;
  now?: () => number;
}

export class UpdateAuthorizationError extends Error {
  constructor(readonly status: 401 | 403) { super('Update authorization required'); }
}

export class UpdateAuthorizationUnavailableError extends Error {
  constructor(
    readonly code: 'UPDATE_LICENSE_KEY_MISSING' | 'UPDATE_LICENSE_LOOKUP_FAILED' | 'UPDATE_LICENSE_RECORD_INVALID',
    readonly databaseCode?: string,
  ) { super('Update authorization service unavailable'); }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const object = value as Record<string, unknown>;
  return '{' + Object.keys(object).sort().map(key => JSON.stringify(key) + ':' + canonical(object[key])).join(',') + '}';
}

// Verifies the existing cloud-signed lease, never a desktop-shared secret.
// Both manifest and download requests must pass live subscription/device checks.
export async function authorizeUpdateRequest(request: Request, dependencies: AuthorizationDependencies): Promise<void> {
  const header = request.headers.get('authorization') || '';
  if (!/^Bearer [A-Za-z0-9_-]+$/.test(header) || header.length > 16384) throw new UpdateAuthorizationError(401);
  let lease: Record<string, unknown>;
  let signature: string;
  try {
    const envelope: unknown = JSON.parse(Buffer.from(header.slice(7), 'base64url').toString('utf8'));
    if (!record(envelope) || !record(envelope.lease) || typeof envelope.signature !== 'string') throw new Error('Invalid envelope');
    lease = envelope.lease;
    signature = envelope.signature;
    if (['licenseCode', 'subscriptionId', 'deviceId', 'issuedAt', 'leaseValidUntil'].some(key => typeof lease[key] !== 'string' || !lease[key])) throw new Error('Invalid lease');
    const signatureBytes = Buffer.from(signature, 'base64');
    if (signatureBytes.length !== 64 || !crypto.verify(null, Buffer.from(canonical(lease)), dependencies.publicKey.replace(/\\n/g, '\n'), signatureBytes)) throw new Error('Invalid signature');
  } catch { throw new UpdateAuthorizationError(401); }
  const now = dependencies.now?.() ?? Date.now();
  const issued = Date.parse(String(lease.issuedAt));
  const expires = Date.parse(String(lease.leaseValidUntil));
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || issued > now + 300000 || expires <= now || expires <= issued) throw new UpdateAuthorizationError(403);
  if (lease.subscriptionValidUntil !== null && lease.subscriptionValidUntil !== undefined) {
    const subscriptionExpiry = Date.parse(String(lease.subscriptionValidUntil));
    if (!Number.isFinite(subscriptionExpiry) || subscriptionExpiry <= now) throw new UpdateAuthorizationError(403);
  }
  let license: LicenseRow | null;
  try { license = await dependencies.findLicense(String(lease.licenseCode)); }
  catch (error: unknown) {
    const databaseCode = record(error) && typeof error.code === 'string' && /^P\d{4}$/.test(error.code) ? error.code : undefined;
    throw new UpdateAuthorizationUnavailableError('UPDATE_LICENSE_LOOKUP_FAILED', databaseCode);
  }
  if (!license || !license.IS_ACTIVE || license.LICENSE_ID !== lease.subscriptionId) throw new UpdateAuthorizationError(403);
  let details: unknown;
  try { details = typeof license.LICENSE_JSON === 'string' ? JSON.parse(license.LICENSE_JSON) : license.LICENSE_JSON; }
  catch { throw new UpdateAuthorizationUnavailableError('UPDATE_LICENSE_RECORD_INVALID'); }
  if (!record(details) || details.status !== 'ACTIVE' || details.activatedMachineId !== lease.deviceId) throw new UpdateAuthorizationError(403);
  if (details.expiredDate !== null && details.expiredDate !== undefined) {
    const expiry = Date.parse(String(details.expiredDate));
    if (!Number.isFinite(expiry) || expiry <= now) throw new UpdateAuthorizationError(403);
  }
}

export async function authorizeWorkerUpdate(request: Request): Promise<void> {
  // No fallback key generation: fail closed if server verification is unconfigured.
  const publicKey = process.env.LICENSE_PUBLIC_KEY;
  if (!publicKey) throw new UpdateAuthorizationUnavailableError('UPDATE_LICENSE_KEY_MISSING');
  await authorizeUpdateRequest(request, { publicKey, findLicense: code => D1Database.findLicenseByCode(code) });
}
