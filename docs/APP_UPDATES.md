# Private GitHub update gateway

The Worker exposes authenticated update routes after desktop POS login:

- `GET /updates/latest.json` reads `updates/latest.json` from the configured private
  repo/ref using the GitHub Contents API. It preserves versions/signatures and
  rewrites asset URLs to this Worker's download route.
- `GET /updates/download/:tag/:filename` serves only Windows `.exe` assets listed
  in that manifest, from published, non-prerelease GitHub Releases. It streams
  bytes through the Worker without buffering the installer. GitHub credentials
  are not sent to the CDN redirect or to the desktop client.

Both routes require `Authorization: Bearer <base64url lease envelope>` containing
the existing cloud-signed license lease and signature. The Worker verifies Ed25519,
lease expiry and subscription expiry, then reads the current D1 license to enforce
active status, subscription ID and matching activated device. A copied URL alone
does not authorize access. Credential holders must treat this bearer as a secret;
the credential is not proof of physical device possession. The lease is never put
in download URLs or forwarded to GitHub/CDN. Existing D1 schema is unchanged.

The desktop gets its credential from `GET /api/license/update-authorization` only
after POS authentication (existing AuthGuard). The local service verifies its
stored lease/device and returns the signed envelope with expiry; it refreshes an
expired FREE offline lease through the existing cloud gateway when needed. No
GitHub credential is returned. FE holds the credential in memory and supplies it
to Tauri for checking and again for download, never storing it in localStorage.
Anonymous devices cannot check or download, and revoked/expired/rebound licenses
are denied on each new request. Downloads already in progress are not recalled.

## Configuration and rollout

1. Create a fine-grained GitHub token with **Contents: Read-only** for
   `Namo-pos/product-fe`. Complete organization approval if required.
2. From `POS-License`, set the Worker Secret interactively:
   `npx wrangler secret put GITHUB_UPDATE_TOKEN`. Never put the token in D1,
   `wrangler.json`, source, desktop packages, URLs, or chat.
3. Keep `UPDATE_GITHUB_REPOSITORY` and `UPDATE_GITHUB_REF` in `wrangler.json`.
   The manifest path is fixed to `updates/latest.json`.
4. Upload installer/signature/checksum assets to the private GitHub Release first.
   Publish it (not a draft/prerelease). Commit the manifest to `main` afterward.
   Use a `windows-x86_64` platform with the `.exe.sig` contents in `signature`
   and the standard GitHub Release `browser_download_url` in `url`.
5. Build/check the Worker, review its changes, and deploy with the existing Worker
   workflow. Existing `LICENSE_PUBLIC_KEY` Worker Secret must match the server's
   signing key. Test that anonymous manifest AND download requests return 401;
   valid licensed credentials work; revoked, expired and rebound devices return
   403. Compare a complete authenticated download with the local SHA-256. A missing
   GitHub secret returns 503 after authorization; GitHub/manifest failures return
   controlled 502 errors. Do not log credentials or upstream bodies.
6. Rebuild the 0.1.0 test baseline with endpoint
   `https://license.namo-tunnel.site/updates/latest.json` and the same signing
   public key as 0.1.1. Install the baseline manually on a test machine with dummy
   data. Keep the gateway endpoint on the 0.1.1 branch too, rebuilding that package
   for continued updates after this first test. Old installers still pointing at
   raw GitHub cannot discover the gateway automatically.
7. Publish the 0.1.1 manifest only when ready to test. Fully exit/reopen the 0.1.0
   app, sign in to POS on an activated device, accept the update, and verify 0.1.1
   startup/login and data retention. Rebuild BOTH versions with the authenticated
   client AND bundled backend endpoint; changing the endpoint URL alone is insufficient.

No shared gateway/GitHub secret is shipped on customer devices. Replacing the GitHub token does
not rotate Tauri signing keys. Preserve `.agent/signing/namo-updater.key` across
all versions. Keep an asset in the current manifest while clients download it;
unlisted assets are rejected even if an older check previously discovered them.

## Local validation

`node --import tsx --test scripts/updates.test.ts scripts/update-authorization.test.ts`
exercises authorization with generated test keys and the gateway with mocked
GitHub fetches. `npx tsc --noEmit` checks types and `npm run build:worker` bundles
it. These do not prove live GitHub authorization, Worker secret installation,
download throughput, or a native desktop upgrade.
