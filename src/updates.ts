import { UpdateAuthorizationError, UpdateAuthorizationUnavailableError } from './update-authorization.js';

// Private distribution gateway. GitHub credentials never leave this Worker.
export interface UpdateSettings {
  token: string | undefined;
  repository: string;
  ref: string;
  authorize: (request: Request) => Promise<void>;
}

type Fetcher = typeof fetch;
interface AssetReference { tag: string; name: string }
interface Platform extends AssetReference { signature: string }
interface Manifest { version: string; notes?: string; pub_date?: string; platforms: Record<string, Platform> }

class UpdateError extends Error {
  constructor(readonly status: number, message: string, readonly code = 'UPDATE_GATEWAY_ERROR') { super(message); }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assetReference(value: unknown, repository: string): AssetReference {
  if (typeof value !== 'string') throw new UpdateError(502, 'Invalid update asset');
  let url: URL;
  try { url = new URL(value); } catch { throw new UpdateError(502, 'Invalid update asset', 'UPDATE_ASSET_URL_INVALID'); }
  const prefix = `/${repository}/releases/download/`;
  if (url.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash || !url.pathname.startsWith(prefix)) {
    throw new UpdateError(502, 'Invalid update asset');
  }
  const parts = url.pathname.slice(prefix.length).split('/').map(decodeURIComponent);
  if (parts.length !== 2 || parts.some(part => !part || /[/\\\x00-\x1f]/.test(part)) || !parts[1].endsWith('.exe')) {
    throw new UpdateError(502, 'Invalid update asset');
  }
  return { tag: parts[0], name: parts[1] };
}

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new UpdateError(502, 'Update source unavailable', `UPDATE_GITHUB_HTTP_${response.status}`);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 262144) { await reader.cancel(); throw new UpdateError(502, 'Update metadata too large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes).replace(/^\uFEFF/, '')); }
  catch { throw new UpdateError(502, 'Invalid update manifest', 'UPDATE_GITHUB_JSON_INVALID'); }
}

function githubHeaders(settings: UpdateSettings, accept = 'application/vnd.github+json'): Headers {
  return new Headers({ Authorization: `Bearer ${settings.token}`, Accept: accept, 'User-Agent': 'NAMO-Updater', 'X-GitHub-Api-Version': '2022-11-28' });
}

async function loadManifest(settings: UpdateSettings, fetcher: Fetcher): Promise<Manifest> {
  if (!settings.token?.trim()) throw new UpdateError(503, 'Update service is not configured');
  if (!/^[\w.-]+\/[\w.-]+$/.test(settings.repository)) throw new UpdateError(503, 'Update service is not configured');
  const url = new URL(`https://api.github.com/repos/${settings.repository}/contents/updates/latest.json`);
  url.searchParams.set('ref', settings.ref);
  const raw = await boundedJson(await fetcher(url, {
    // Manual mode works with the pinned Worker compatibility date. boundedJson
    // rejects redirects without forwarding credentials to another destination.
    headers: githubHeaders(settings, 'application/vnd.github.raw+json'), redirect: 'manual', signal: AbortSignal.timeout(10000),
  }));
  if (!record(raw) || typeof raw.version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(raw.version) || !record(raw.platforms)) {
    throw new UpdateError(502, 'Invalid update manifest');
  }
  const platforms: Record<string, Platform> = {};
  for (const [target, platform] of Object.entries(raw.platforms)) {
    if (!/^windows-(x86_64|aarch64|i686)$/.test(target) || !record(platform) || typeof platform.signature !== 'string' || !platform.signature.trim()) {
      throw new UpdateError(502, 'Invalid update platform');
    }
    platforms[target] = { ...assetReference(platform.url, settings.repository), signature: platform.signature };
  }
  return {
    version: raw.version, platforms,
    ...(typeof raw.notes === 'string' ? { notes: raw.notes } : {}),
    ...(typeof raw.pub_date === 'string' ? { pub_date: raw.pub_date } : {}),
  };
}

async function download(asset: AssetReference, settings: UpdateSettings, fetcher: Fetcher): Promise<Response> {
  const release = await boundedJson(await fetcher(`https://api.github.com/repos/${settings.repository}/releases/tags/${encodeURIComponent(asset.tag)}`, {
    headers: githubHeaders(settings), redirect: 'manual', signal: AbortSignal.timeout(10000),
  }));
  if (!record(release) || release.draft !== false || release.prerelease !== false || !Array.isArray(release.assets)) throw new UpdateError(502, 'Update release unavailable');
  const entry: unknown = release.assets.find((item: unknown) => record(item) && item.name === asset.name && item.state === 'uploaded');
  if (!record(entry) || typeof entry.id !== 'number' || !Number.isSafeInteger(entry.id) || entry.id <= 0) throw new UpdateError(502, 'Update installer unavailable');
  let upstream = await fetcher(`https://api.github.com/repos/${settings.repository}/releases/assets/${entry.id}`, {
    headers: githubHeaders(settings, 'application/octet-stream'), redirect: 'manual',
  });
  if (upstream.status === 302) {
    const location = upstream.headers.get('location');
    await upstream.body?.cancel();
    if (!location) throw new UpdateError(502, 'Update download unavailable');
    const url = new URL(location);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname)) {
      throw new UpdateError(502, 'Invalid update redirect');
    }
    // Never forward GitHub credentials to a redirected host or expose signed URLs.
    upstream = await fetcher(url, { redirect: 'manual' });
  }
  if (upstream.status !== 200 || !upstream.body) { await upstream.body?.cancel(); throw new UpdateError(502, 'Update download unavailable'); }
  const headers = new Headers({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  const length = upstream.headers.get('content-length');
  if (length && /^\d+$/.test(length)) headers.set('Content-Length', length);
  return new Response(upstream.body, { headers });
}

export async function handleUpdateRequest(request: Request, settings: UpdateSettings, fetcher: Fetcher = fetch): Promise<Response> {
  let stage = 'authorization';
  try {
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
    const url = new URL(request.url);
    if (url.pathname !== '/updates/latest.json' && !url.pathname.startsWith('/updates/download/')) return new Response(null, { status: 404 });
    await settings.authorize(request);
    stage = 'github_manifest';
    const manifest = await loadManifest(settings, fetcher);
    if (url.pathname === '/updates/latest.json') {
      const platforms = Object.fromEntries(Object.entries(manifest.platforms).map(([target, asset]) => [target, {
        signature: asset.signature,
        url: `${url.origin}/updates/download/${encodeURIComponent(asset.tag)}/${encodeURIComponent(asset.name)}`,
      }]));
      return Response.json({ ...manifest, platforms }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const asset = Object.values(manifest.platforms).find(item => url.pathname === `/updates/download/${encodeURIComponent(item.tag)}/${encodeURIComponent(item.name)}`);
    if (!asset) return new Response(null, { status: 404 });
    stage = 'github_download';
    return await download(asset, settings, fetcher);
  } catch (error: unknown) {
    const status = error instanceof UpdateAuthorizationError ? error.status : error instanceof UpdateAuthorizationUnavailableError && error.code === 'UPDATE_LICENSE_KEY_MISSING' ? 503 : error instanceof UpdateError ? error.status : 502;
    const code = error instanceof UpdateAuthorizationError ? 'UPDATE_AUTHORIZATION_DENIED' :
      error instanceof UpdateAuthorizationUnavailableError || error instanceof UpdateError ? error.code :
      error instanceof Error && /timeout|abort/i.test(error.name) ? 'UPDATE_UPSTREAM_TIMEOUT' :
      error instanceof TypeError ? 'UPDATE_UPSTREAM_NETWORK_OR_RUNTIME' : 'UPDATE_INTERNAL_ERROR';
    const databaseCode = error instanceof UpdateAuthorizationUnavailableError ? error.databaseCode : undefined;
    console.warn(JSON.stringify({ event: 'update_gateway_failed', status, stage, code, databaseCode }));
    return Response.json({ error: error instanceof UpdateAuthorizationError ? 'Update authorization required' : error instanceof UpdateAuthorizationUnavailableError ? error.message : error instanceof UpdateError ? error.message : 'Update service unavailable', code, stage, ...(databaseCode ? { databaseCode } : {}) }, { status, headers: { 'Cache-Control': 'no-store', ...(status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}) } });
  }
}
