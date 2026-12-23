import { planArtifact } from './plans.js';

export interface MenuArtifactEnvironment {
  MENU_ARTIFACTS?: R2Bucket;
}

// Manifests contain public product configuration, never credentials or customer data.
// The application still chooses the plan from its verified lease, never this URL.
export async function handleMenuArtifact(request: Request, env: MenuArtifactEnvironment): Promise<Response> {
  const match = /^\/license-artifacts\/([A-Z]+)\/([0-9.-]+)\.json$/.exec(new URL(request.url).pathname);
  if (!match || !['GET', 'HEAD'].includes(request.method)) return new Response('Not found', { status: 404 });
  const artifact = planArtifact(match[1]);
  if (!artifact || artifact.artifactVersion !== match[2]) return new Response('Not found', { status: 404 });
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' };
  if (env.MENU_ARTIFACTS) {
    const object = await env.MENU_ARTIFACTS.get(`menus/${artifact.artifactVersion}/${artifact.plan.toLowerCase()}.json`);
    if (object) {
      // Only publish the exact manifest validated and shipped with this release.
      const candidate: unknown = await object.json();
      if (JSON.stringify(candidate) !== JSON.stringify(artifact)) return new Response('Artifact version mismatch', { status: 503 });
    }
  }
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(artifact), { headers });
}
