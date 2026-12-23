import { handleMenuArtifact } from './menu-artifacts.js';
import { handleAsNodeRequest } from 'cloudflare:node';
import { app } from './app.js';
import { withWorkerDatabase } from './storage/prisma.client.js';
import { handleUpdateRequest } from './updates.js';
import { authorizeWorkerUpdate } from './update-authorization.js';

const port = 4000;
app.listen(port);

export default {
  fetch(request: Request, env: Env & { MENU_ARTIFACTS?: R2Bucket }): Promise<Response> {
    if (new URL(request.url).pathname.startsWith('/license-artifacts/')) return handleMenuArtifact(request, env);
    if (new URL(request.url).pathname.startsWith('/updates/')) {
      return withWorkerDatabase(env.DB, () => handleUpdateRequest(request, {
        token: process.env.GITHUB_UPDATE_TOKEN,
        repository: env.UPDATE_GITHUB_REPOSITORY,
        ref: env.UPDATE_GITHUB_REF,
        authorize: authorizeWorkerUpdate,
      }));
    }
    return withWorkerDatabase(env.DB, () => handleAsNodeRequest(port, request));
  },
} satisfies ExportedHandler<Env>;
