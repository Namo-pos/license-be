import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { authorizeUpdateRequest, UpdateAuthorizationError, UpdateAuthorizationUnavailableError } from '../src/update-authorization.js';
import { handleUpdateRequest } from '../src/updates.js';
import type { LicenseRow } from '../src/storage/d1.database.js';

const keys = crypto.generateKeyPairSync('ed25519');
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const now = Date.parse('2026-12-14T10:00:00Z');
const lease = {
  accountId: 'account', subscriptionId: 'subscription', licenseCode: 'LICENSE', deviceId: 'desktop',
  issuedAt: new Date(now - 1000).toISOString(), leaseValidUntil: new Date(now + 3600000).toISOString(), subscriptionValidUntil: null,
};
const row: LicenseRow = {
  LICENSE_ID: 'subscription', LICENSE_CODE: 'LICENSE', PLAN_TYPE: 'FREE', IS_ACTIVE: true,
  LICENSE_JSON: JSON.stringify({ status: 'ACTIVE', activatedMachineId: 'desktop', expiredDate: null }),
};
function token(payload = lease): string {
  const canonical = '{' + Object.keys(payload).sort().map(key => JSON.stringify(key) + ':' + JSON.stringify(payload[key as keyof typeof payload])).join(',') + '}';
  const signature = crypto.sign(null, Buffer.from(canonical), keys.privateKey).toString('base64');
  return Buffer.from(JSON.stringify({ lease: payload, signature })).toString('base64url');
}
const request = (credential?: string, path = '/updates/latest.json') => new Request('https://license.namo-tunnel.site' + path, { headers: credential ? { Authorization: 'Bearer ' + credential } : {} });
const deps = (license: LicenseRow | null = row) => ({ publicKey, now: () => now, findLicense: async () => license });

test('active cloud-signed license is accepted for manifest and direct download', async () => {
  await authorizeUpdateRequest(request(token()), deps());
  await authorizeUpdateRequest(request(token(), '/updates/download/v0.1.1/installer.exe'), deps());
});

test('anonymous, malformed, forged, and tampered credentials are rejected before license lookup', async () => {
  let queries = 0;
  const dependencies = { ...deps(), findLicense: async () => { queries++; return row; } };
  const envelope = JSON.parse(Buffer.from(token(), 'base64url').toString());
  envelope.lease.deviceId = 'other-device';
  for (const credential of [undefined, 'not-json', Buffer.from(JSON.stringify(envelope)).toString('base64url')]) {
    await assert.rejects(authorizeUpdateRequest(request(credential), dependencies), error => error instanceof UpdateAuthorizationError && error.status === 401);
  }
  assert.equal(queries, 0);
});

test('expired/future leases, revoked subscriptions, missing licenses and changed device bindings fail closed', async () => {
  for (const payload of [
    { ...lease, leaseValidUntil: new Date(now).toISOString() },
    { ...lease, issuedAt: new Date(now + 600000).toISOString() },
    { ...lease, leaseValidUntil: 'invalid' },
  ]) await assert.rejects(authorizeUpdateRequest(request(token(payload)), deps()), UpdateAuthorizationError);
  for (const license of [null, { ...row, IS_ACTIVE: false }, { ...row, LICENSE_ID: 'other' },
    { ...row, LICENSE_JSON: JSON.stringify({ status: 'REVOKED', activatedMachineId: 'desktop' }) },
    { ...row, LICENSE_JSON: JSON.stringify({ status: 'ACTIVE', activatedMachineId: 'other' }) },
    { ...row, LICENSE_JSON: JSON.stringify({ status: 'ACTIVE', activatedMachineId: 'desktop', expiredDate: new Date(now).toISOString() }) },
  ]) await assert.rejects(authorizeUpdateRequest(request(token()), deps(license)), UpdateAuthorizationError);
});

test('gateway checks authorization before GitHub calls on both routes; URLs alone grant no access', async () => {
  const settings = { token: 'github-secret', repository: 'Namo-pos/product-fe', ref: 'main', authorize: (req: Request) => authorizeUpdateRequest(req, deps()) };
  for (const path of ['/updates/latest.json', '/updates/download/v0.1.1/installer.exe']) {
    const response = await handleUpdateRequest(request(undefined, path), settings, async () => assert.fail('GitHub called for anonymous user'));
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.text()).includes('github-secret'), false);
  }
  const revoked = { ...settings, authorize: (req: Request) => authorizeUpdateRequest(req, deps({ ...row, IS_ACTIVE: false })) };
  assert.equal((await handleUpdateRequest(request(token()), revoked, async () => assert.fail('GitHub called for revoked license'))).status, 403);
});

test('database and corrupt record failures are distinguishable and do not disclose secrets', async () => {
  const dependencies = { ...deps(), findLicense: async () => { throw Object.assign(new Error('secret-sentinel'), { code: 'P2021' }); } };
  await assert.rejects(authorizeUpdateRequest(request(token()), dependencies), error =>
    error instanceof UpdateAuthorizationUnavailableError && error.code === 'UPDATE_LICENSE_LOOKUP_FAILED' && error.databaseCode === 'P2021' && !error.message.includes('secret-sentinel'));
  await assert.rejects(authorizeUpdateRequest(request(token()), deps({ ...row, LICENSE_JSON: 'invalid secret-sentinel' })), error =>
    error instanceof UpdateAuthorizationUnavailableError && error.code === 'UPDATE_LICENSE_RECORD_INVALID' && !error.message.includes('secret-sentinel'));
});
