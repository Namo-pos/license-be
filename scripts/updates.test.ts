import test from 'node:test';
import assert from 'node:assert/strict';
import { handleUpdateRequest } from '../src/updates.js';
import { UpdateAuthorizationUnavailableError } from '../src/update-authorization.js';

const settings = { token: 'private-test-token', repository: 'Namo-pos/product-fe', ref: 'main', authorize: async (_request: Request) => {} };
const name = 'NAMO-POS-0.1.1-windows-x64-setup.exe';
const manifest = {
  version: '0.1.1', notes: 'Update', platforms: { 'windows-x86_64': {
    signature: 'test-signature', url: `https://github.com/Namo-pos/product-fe/releases/download/v0.1.1/${name}`,
  } },
};
const request = (path: string) => new Request('https://license.namo-tunnel.site' + path);

test('rewrites only download URLs, preserving version and signature without exposing credentials', async () => {
  const fetcher: typeof fetch = async (input, init) => {
    assert.match(String(input), /api.github.com\/repos\/Namo-pos\/product-fe\/contents\/updates\/latest.json\?ref=main$/);
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer private-test-token');
    assert.equal(init?.redirect, 'manual');
    return Response.json(manifest);
  };
  const response = await handleUpdateRequest(request('/updates/latest.json'), settings, fetcher);
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.equal(body.includes(settings.token), false);
  assert.deepEqual(JSON.parse(body), { ...manifest, platforms: { 'windows-x86_64': {
    signature: 'test-signature', url: `https://license.namo-tunnel.site/updates/download/v0.1.1/${name}`,
  } } });
});

test('streams the published installer and strips auth on the GitHub CDN redirect', async () => {
  const calls: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input); calls.push(url);
    assert.equal(init?.redirect, 'manual');
    if (url.includes('/contents/')) return Response.json(manifest);
    if (url.includes('/releases/tags/')) return Response.json({ draft: false, prerelease: false, assets: [{ id: 123, name, state: 'uploaded' }] });
    if (url.endsWith('/releases/assets/123')) {
      assert.equal(new Headers(init?.headers).get('accept'), 'application/octet-stream');
      assert.equal(init?.redirect, 'manual');
      return new Response(null, { status: 302, headers: { Location: 'https://release-assets.githubusercontent.com/test?signature=temporary' } });
    }
    assert.equal(new Headers(init?.headers).has('authorization'), false);
    return new Response('installer-bytes', { headers: { 'Content-Length': '15' } });
  };
  const response = await handleUpdateRequest(request(`/updates/download/v0.1.1/${name}`), settings, fetcher);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-length'), '15');
  assert.equal(response.headers.has('location'), false);
  assert.equal(await response.text(), 'installer-bytes');
  assert.equal(calls.length, 4);
});

test('missing secret and upstream authentication failures return controlled errors', async () => {
  const unavailable = await handleUpdateRequest(request('/updates/latest.json'), { ...settings, token: undefined }, async () => assert.fail('unexpected fetch'));
  assert.equal(unavailable.status, 503);
  const forbidden = await handleUpdateRequest(request('/updates/latest.json'), settings, async () => new Response('sensitive-upstream-error', { status: 401 }));
  assert.equal(forbidden.status, 502);
  assert.equal((await forbidden.text()).includes('sensitive-upstream-error'), false);
});

test('rejects arbitrary repo assets, oversized metadata, and unlisted downloads', async () => {
  const bad = structuredClone(manifest);
  bad.platforms['windows-x86_64'].url = 'https://evil.example/private.exe';
  assert.equal((await handleUpdateRequest(request('/updates/latest.json'), settings, async () => Response.json(bad))).status, 502);
  assert.equal((await handleUpdateRequest(request('/updates/latest.json'), settings, async () => new Response('x'.repeat(262145)))).status, 502);
  let calls = 0;
  const unknown = await handleUpdateRequest(request('/updates/download/v0.1.1/source.zip'), settings, async () => { calls++; return Response.json(manifest); });
  assert.equal(unknown.status, 404);
  assert.equal(calls, 1);
});

test('rejects redirects to untrusted hosts without following them', async () => {
  let calls = 0;
  const fetcher: typeof fetch = async (_input, _init) => {
    calls++;
    if (calls === 1) return Response.json(manifest);
    if (calls === 2) return Response.json({ draft: false, prerelease: false, assets: [{ id: 123, name, state: 'uploaded' }] });
    if (calls === 3) return new Response(null, { status: 302, headers: { Location: 'https://evil.example/leak' } });
    return assert.fail('untrusted redirect followed');
  };
  assert.equal((await handleUpdateRequest(request(`/updates/download/v0.1.1/${name}`), settings, fetcher)).status, 502);
  assert.equal(calls, 3);
});

test('reports license database failures without accessing GitHub or leaking database errors', async () => {
  const response = await handleUpdateRequest(request('/updates/latest.json'), {
    ...settings, authorize: async () => { throw new UpdateAuthorizationUnavailableError('UPDATE_LICENSE_LOOKUP_FAILED', 'P2021'); },
  }, async () => assert.fail('unexpected GitHub fetch'));
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: 'Update authorization service unavailable', code: 'UPDATE_LICENSE_LOOKUP_FAILED', stage: 'authorization', databaseCode: 'P2021' });
});

test('distinguishes GitHub HTTP, JSON and network failures using fixed safe codes', async () => {
  const cases: { fetcher: typeof fetch; code: string }[] = [
    { fetcher: async () => new Response('private upstream body', { status: 404 }), code: 'UPDATE_GITHUB_HTTP_404' },
    { fetcher: async () => new Response('invalid json with secret-sentinel'), code: 'UPDATE_GITHUB_JSON_INVALID' },
    { fetcher: async () => { throw new TypeError('secret-sentinel'); }, code: 'UPDATE_UPSTREAM_NETWORK_OR_RUNTIME' },
  ];
  for (const scenario of cases) {
    const response = await handleUpdateRequest(request('/updates/latest.json'), settings, scenario.fetcher);
    assert.equal(response.status, 502);
    const text = await response.text();
    const body = JSON.parse(text);
    assert.equal(body.code, scenario.code);
    assert.equal(body.stage, 'github_manifest');
    assert.equal(text.includes('secret-sentinel'), false);
    assert.equal(text.includes('private upstream body'), false);
  }
});

test('accepts UTF-8 BOM in a source manifest', async () => {
  const response = await handleUpdateRequest(request('/updates/latest.json'), settings, async () => new Response('\uFEFF' + JSON.stringify(manifest)));
  assert.equal(response.status, 200);
});

test('rejects a manifest redirect without following it or exposing its destination', async () => {
  let calls = 0;
  const response = await handleUpdateRequest(request('/updates/latest.json'), settings, async (_input, init) => {
    calls++;
    assert.equal(init?.redirect, 'manual');
    return new Response(null, { status: 302, headers: { Location: 'https://private.example/secret' } });
  });
  assert.equal(calls, 1);
  assert.equal(response.status, 502);
  const body = await response.text();
  assert.equal(JSON.parse(body).code, 'UPDATE_GITHUB_HTTP_302');
  assert.equal(body.includes('private.example'), false);
});
