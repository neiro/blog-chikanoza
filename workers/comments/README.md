# Comments service

The website stays static. This Worker serves `/api/comments/v1/*` on the public host and a separate Access-protected administration host. The frontend is disabled until `PUBLIC_COMMENTS_ENABLED=true` is set for the Astro build.

## Local verification

Run from the repository root with the Node.js version in `.node-version`:

```sh
npm ci
npm run build
npm run comments:test
npm run check
```

The integration tests use a real local D1/workerd runtime. Siteverify, Access keys and AI inference are controlled fixtures. They do not validate your real account or translation quality.

For a local UI, run `npm run comments:migrate:local`, copy `.dev.vars.example` to `workers/comments/.dev.vars`, and configure test Turnstile keys. Start `npm run comments:dev`. Configure the site's development proxy to forward `/api/comments/v1` to port 8787 while preserving the configured public Origin. Do not disable JWT checks to make the admin UI work locally. Use the fixture-signed integration tests for administrative actions.

## Production setup

1. Sign in with `npx wrangler login`. Confirm the intended account with `npx wrangler whoami`.
2. Create separate production and preview D1 databases. Replace the two zero-placeholder IDs in `wrangler.jsonc`. Do not use the same database in both environments.
3. Create a Turnstile widget restricted to the public hostname. Set its public site key as `PUBLIC_TURNSTILE_SITE_KEY` for Astro. Set `TURNSTILE_SECRET` using Wrangler secrets for the selected environment.
4. Set a random `RATE_SECRET` of at least 32 characters. It protects both rate keys and session-specific CSRF tokens. Set `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `ADMIN_EMAIL` privately using Wrangler secrets. Do not put real secrets in examples, commits or frontend environment variables.
5. Protect the entire admin hostname with an Access application restricted to the owner's email. The approved address was supplied in the task, but is not embedded in source code. Protect scripts, styles and `/api/*`, not just the root page.
6. Verify the existing site's deployment before attaching the Worker route. Assign only `chikanoza.com/api/comments/v1/*` and the separate administrative hostname. Do not replace the static site's routes. Keep workers.dev and preview URLs disabled.
7. Apply migrations to the explicitly selected database. Build the site to update `posts.generated.json`, then deploy the Worker with writes and translation disabled. A missing manifest post fails closed.
8. Export and restore a backup into an empty isolated preview database. Confirm row counts and statuses. Record the private backup directory, access permissions, seven-day retention procedure and daily operator schedule. Reapply deletions from the private deletion ledger after any restore. Production is not ready without this evidence.
9. Configure the available Cloudflare edge rate controls before allowing writes. The Worker quotas are exact after requests reach D1, but do not prevent a distributed attacker from consuming read/request allowances. Do not enable a paid plan as a shortcut.
10. Set `PUBLIC_COMMENTS_ENABLED=true` for the website build. Enable `COMMENTS_WRITES_ENABLED=true` in the Worker only after a real Turnstile test. A moderator must accept and then hide a harmless test comment.

## Translation

Keep `COMMENTS_TRANSLATION_ENABLED=false` initially. To use Workers AI, add an AI binding named `AI` for the selected environment after verifying free-tier availability. Check the current `@cf/meta/m2m100-1.2b` language parameters. Evaluate the 12-line quality fixture in `tests/comments/translation-quality.json` with the owner before enabling the flag. Fixture tests validate caching and failure behavior, not linguistic quality. No fallback provider or paid upgrade is automatic.

## Backups and removal requests

`node scripts/comments/backup.mjs <existing-private-directory> --retain-week` exports production using your authenticated account. Run daily in a private directory outside the repository. Restrict access to the owner. After a successful export, the flag removes matching SQL exports older than seven days for that environment only. Omit the flag to keep all exports. Add `--preview` for preview. No backup target is selected by default.

`node scripts/comments/restore.mjs <backup.sql> --isolated-preview` imports into the configured preview database only. The target must be empty and isolated. Production restore requires a separate reviewed procedure and a fresh export. The restore command does not silently drop tables or replace the active production binding.

For a deletion request, verify the comment ID with the owner. Record its UUID and deletion time in a private deletion ledger outside the repository. Run a parameterized operator action, or a reviewed SQL DELETE matching that one ID, against the explicitly selected database. Foreign-key cascades delete translations, submission keys and moderation events. Never paste comment bodies into shell commands. After restoration, reapply all ledger IDs before exposing the service. Backups expire after seven days, according to the operator's schedule.

## Rollback

Set `COMMENTS_WRITES_ENABLED=false` to stop submissions. Set `COMMENTS_TRANSLATION_ENABLED=false` to stop new inference. Existing approved comments and cached translations remain readable. Set `PUBLIC_COMMENTS_ENABLED=false` and rebuild to remove the block. Revert Worker code separately, without dropping the D1 database. Store an export before any schema change.

## Known deployment prerequisites

Cloudflare CLI was not authenticated during implementation. Real database IDs, Turnstile keys, Access application, private backup target, edge rate controls and AI quality approval require account-side setup. Placeholders intentionally keep deployment incomplete and writes closed. Do not describe dry-run or local tests as a live release.
