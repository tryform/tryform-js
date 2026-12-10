# Releasing

`tryform` is published to npm from GitHub Actions (`.github/workflows/release.yml`) with
[npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers): no long-lived `NPM_TOKEN`, and every
version carries a provenance attestation linking it to the commit and workflow that built it.

## One-time setup

1. **Repository.** Push this repo to `github.com/tryform/tryform-js` with `main` as the default branch.
   Protect `main` and require the CI workflow to pass.
2. **GitHub environment.** In the repo's *Settings → Environments*, create an environment named `npm`
   (the release job uses it). Optionally require a reviewer, and limit it to tags matching `v*`.
3. **npm package.** Trusted Publishing is configured on an existing package, so the very first version
   (`0.1.0`) has to exist before it can be linked. Either:
   - publish `0.1.0` once by hand from a clean checkout of the tagged commit
     (`npm ci && npm run check && npm publish --access public`, signed in as a `tryform` npm owner with
     2FA), or
   - if npm lets you add a trusted publisher to the reserved name first, do that and skip the manual
     publish.
4. **Link the trusted publisher.** On npmjs.com open *tryform → Settings → Trusted Publisher*, choose
   **GitHub Actions** and enter:
   - Organization or user: `tryform`
   - Repository: `tryform-js`
   - Workflow filename: `release.yml`
   - Environment: `npm`
5. **Lock it down.** In the same settings page, set *Publishing access* to require 2FA and disallow
   tokens, so only the workflow can publish.

## Each release

1. Make sure `main` is green.
2. Update `CHANGELOG.md` (move items under a new version heading with today's date).
3. Bump the version without creating a tag yet:
   ```sh
   npm version 0.2.0 --no-git-tag-version
   npm run check
   git commit -am "chore: release v0.2.0"
   ```
4. Tag and push:
   ```sh
   git tag v0.2.0
   git push origin main v0.2.0
   ```
5. The release workflow checks the tag matches `package.json`, runs typecheck, tests, build, the dist
   smoke test and `publint`, then runs `npm publish --provenance --access public`.
6. Confirm the new version on [npmjs.com/package/tryform](https://www.npmjs.com/package/tryform) shows
   the provenance badge, then draft GitHub release notes from the changelog.

## Checklist before `v0.1.0`

- [ ] `npm run check` passes locally (typecheck, build, tests, dist smoke test, publint, `npm pack --dry-run`).
- [ ] `npm pack --dry-run` lists only `dist/`, `README.md`, `LICENSE` and `package.json`.
- [ ] `package.json` has no `dependencies`; `zod` is an optional peer dependency.
- [ ] CI is green on Node 18, 20 and 22.
- [ ] The `npm` environment and the trusted publisher are set up as above.
