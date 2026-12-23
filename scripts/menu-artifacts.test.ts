import assert from 'node:assert/strict';
import { handleMenuArtifact } from '../src/menu-artifacts.js';
import { planArtifact, planUserLimit } from '../src/plans.js';

for (const [plan, limit] of [['FREE', 1], ['ENTRY', 3], ['PRO', 10], ['ENTERPRISE', 0]] as const) {
  assert.equal(planUserLimit(plan), limit);
  const artifact = planArtifact(plan)!;
  const request = new Request(`https://license.test/license-artifacts/${plan}/${artifact.artifactVersion}.json`);
  const response = await handleMenuArtifact(request, {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), artifact);
  assert.equal((await handleMenuArtifact(new Request(request.url, { method: 'HEAD' }), {})).body, null);
  assert.equal((await handleMenuArtifact(new Request(request.url, { method: 'POST' }), {})).status, 404);
}
assert.equal((await handleMenuArtifact(new Request('https://license.test/license-artifacts/UNKNOWN/1.json'), {})).status, 404);
assert.equal((await handleMenuArtifact(new Request('https://license.test/license-artifacts/PRO/999.json'), {})).status, 404);
const wrongObject = { get: async () => ({ json: async () => ({ plan: 'FREE', capabilities: { dynamicReporting: true } }) }) } as unknown as R2Bucket;
const version = planArtifact('FREE')!.artifactVersion;
assert.equal((await handleMenuArtifact(new Request(`https://license.test/license-artifacts/FREE/${version}.json`), { MENU_ARTIFACTS: wrongObject })).status, 503);
console.log('Cloud license artifact tests passed.');
