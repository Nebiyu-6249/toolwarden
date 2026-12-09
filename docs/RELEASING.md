# Releasing

Releases after 0.1.0 go through `.github/workflows/release.yml`. Pushing a version tag builds, tests and packs the package once, then stages that exact tarball on npm with `npm stage publish`. The workflow authenticates with npm trusted publishing (OIDC), so there is no npm token anywhere. A staged version is not installable until the owner approves it with 2FA.

## How the workflow works

**Job `build`** (no `id-token` permission):

1. Checks out the tagged commit and fails unless the tag equals `v` plus the `package.json` version and the commit is on `main`.
2. Runs `npm ci --ignore-scripts`, lint, typecheck, tests with coverage, build and the package checks (publint and attw).
3. Runs `npm pack`, records the tarball's SHA-256 and uploads the tarball as an artifact.

**Job `stage`** (needs `build`, runs in the GitHub environment `npm-release`, has `id-token: write`):

1. Sets up Node 26 with the npm registry URL. It never checks out the repository and never installs dependencies.
2. Fails unless npm is 11.15.0 or later and Node is 22.14.0 or later, the minimums for staged publishing.
3. Downloads the tarball and fails unless its SHA-256 matches the one recorded by `build`.
4. Runs `npm stage publish ./release/<tarball> --access public --tag <tag>`. The tag is `latest`, or `next` for a prerelease version such as `0.2.0-beta.1`. Lifecycle scripts do not run for a tarball, and the step also sets `ignore-scripts`.

npm generates provenance automatically for trusted publishing from a public repository, so the workflow does not pass `--provenance`. Neither job uses dependency caching, because CI caches are not signed and cache poisoning has been used in real npm attacks.

`npm stage publish` takes the same `<package-spec>` argument as `npm publish`, which accepts a tarball path. The npm documentation does not say this for `stage` explicitly. It was confirmed in the npm CLI source (11.20.0), where `npm stage publish` is a subclass of `npm publish` and packs the given spec. When the spec is a tarball, no lifecycle scripts run.

## One-time setup

1. **GitHub environment.** The environment `npm-release` has the owner as its only required reviewer, allows deployments only from tags matching `v*.*.*`, and does not let administrators bypass the review. A pushed tag therefore waits for the owner's approval before anything reaches npm. Without this environment, GitHub would create it on the first run with no protection.

2. **Trusted publisher.** Configure it once, on npmjs.com or with the CLI. Both need 2FA on your account.

   - On npmjs.com: open the package settings for `toolwarden` and add a trusted publisher. Choose GitHub Actions, then set the owner to `Nebiyu-6249`, the repository to `toolwarden`, the workflow file name to `release.yml` and the environment to `npm-release`. Under the allowed actions, allow `npm stage publish` only. Do not allow `npm publish` or `npm dist-tag`.
   - With the CLI (npm 11.15.0 or later):

     ```sh
     npm trust github toolwarden --file release.yml --repo Nebiyu-6249/toolwarden --env npm-release --allow-stage-publish
     ```

   npm does not validate this configuration when you save it. Mistakes show up as an authentication error in the `stage` job. A new trusted publisher must complete its first successful publish within 2 days, or it expires and must be created again.

3. **Lock down token publishing (recommended).** After the first staged release succeeds, set the package's publishing access on npmjs.com to "Require two-factor authentication and disallow tokens".

## Each release

1. **Bump the version and the changelog.** On `main`, move the entries under `## [Unreleased]` in `CHANGELOG.md` to a new `## [x.y.z] - YYYY-MM-DD` section, update the compare links at the bottom, and set the version:

   ```sh
   npm version x.y.z --no-git-tag-version
   ```

   While the version is 0.x, a breaking change bumps the minor version and anything else bumps the patch version. Commit with `chore(release): x.y.z` and push `main`. Wait for CI to pass.

2. **Tag and push.**

   ```sh
   git tag -a vx.y.z -m "vx.y.z"
   git push origin vx.y.z
   ```

   The release workflow starts. If the `npm-release` environment has a required reviewer, approve the `stage` job in the Actions tab.

3. **Approve the staged version with 2FA.** The `stage` job log ends with a line like `+ toolwarden@x.y.z (staged with id <id>)`. Approve it on npmjs.com in the package's Staged Packages tab, or with the CLI:

   ```sh
   npm stage list toolwarden
   npm stage approve <id>
   ```

   To discard it instead, use `npm stage reject <id>`. The dist-tag cannot be changed after staging; reject and tag again to change it.

4. **Check.**

   ```sh
   npm view toolwarden version
   ```

   The package page on npmjs.com shows the provenance badge for the new version.

## If something fails

- **Tag does not match `package.json`:** delete the tag locally and on GitHub (`git tag -d vx.y.z` and `git push origin :refs/tags/vx.y.z`), fix the version on `main`, then tag again.
- **Authentication error in `stage`:** check that the trusted publisher's owner, repository, workflow file name and environment match exactly, and that `repository.url` in `package.json` points at the same repository.
- **A bad version went live:** npm does not allow republishing a version number. Publish a fixed patch version, and deprecate the bad one if needed.
