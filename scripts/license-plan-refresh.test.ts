import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { LicenseService } from '../src/services/license.service.js';
import { D1Database, type LicenseRow } from '../src/storage/d1.database.js';

// All storage calls are stubbed; no environment/database connection is used.
const keys = generateKeyPairSync('ed25519');
process.env.LICENSE_PRIVATE_KEY = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
process.env.LICENSE_PUBLIC_KEY = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const record: LicenseRow = {
  LICENSE_ID: 'stable-subscription', LICENSE_CODE: 'NOMA-FREE-AAAA-BBBB-CCCC', PLAN_TYPE: 'PRO', IS_ACTIVE: true,
  LICENSE_JSON: { plan: 'PRO', maxUsers: 10, cloudflareIncluded: true, startDate: null,
    expiredDate: '2020-01-01T00:00:00Z', status: 'ACTIVE', activatedMachineId: 'desktop',
    features: { tunnel: true, maxUsers: 10 }, createdAt: '2020-01-01T00:00:00Z' },
};
const originals = { ...D1Database };
try {
  D1Database.findLicenseById = async id => { assert.equal(id, 'stable-subscription'); return record; };
  D1Database.findLicenseByCode = async () => { throw new Error('Must resolve stable subscription ID'); };
  D1Database.findUserByLicenseId = async () => ({ USER_ID: 'owner', USERNAME: 'owner', PASSWORD: '', MASTER_KEY: '', LICENSE_ID: record.LICENSE_ID, ROLE: 'ADMIN' });
  D1Database.updateLicense = async () => { throw new Error('FREE must ignore the former paid expiry'); };
  const free = await LicenseService.refreshLease({ licenseCode: 'NOMA-PRO-AAAA-BBBB-CCCC', deviceId: 'desktop', subscriptionId: record.LICENSE_ID });
  assert.equal(free.lease.plan, 'FREE');
  assert.equal(free.lease.maxUsers, 1);
  assert.equal(free.lease.subscriptionValidUntil, null);
  assert.equal(free.lease.licenseCode, record.LICENSE_CODE);
  assert.equal(free.lease.subscriptionId, record.LICENSE_ID);
  assert.ok(free.signature);
  await assert.rejects(() => LicenseService.refreshLease({ licenseCode: 'NOMA-PRO-DDDD-BBBB-CCCC', deviceId: 'desktop', subscriptionId: record.LICENSE_ID }), /identity/);
  await assert.rejects(() => LicenseService.refreshLease({ licenseCode: 'NOMA-PRO-AAAA-BBBB-CCCC', deviceId: 'different-device', subscriptionId: record.LICENSE_ID }), /Device mismatch/);
  record.LICENSE_CODE = 'NOMA-ENTRY-AAAA-BBBB-CCCC';
  if (typeof record.LICENSE_JSON === 'string') throw new Error('Unexpected fixture');
  record.LICENSE_JSON.expiredDate = '2099-01-01T00:00:00Z';
  const entry = await LicenseService.refreshLease({ licenseCode: free.lease.licenseCode, deviceId: 'desktop', subscriptionId: record.LICENSE_ID });
  assert.equal(entry.lease.plan, 'ENTRY');
  assert.equal(entry.lease.maxUsers, 3);
  record.LICENSE_JSON.status = 'REVOKED';
  await assert.rejects(() => LicenseService.refreshLease({ licenseCode: entry.lease.licenseCode, deviceId: 'desktop', subscriptionId: record.LICENSE_ID }), /revoked/);
  console.log('License prefix refresh tests passed (storage mocked, no remote writes).');
} finally {
  Object.assign(D1Database, originals);
  delete process.env.LICENSE_PRIVATE_KEY;
  delete process.env.LICENSE_PUBLIC_KEY;
}
