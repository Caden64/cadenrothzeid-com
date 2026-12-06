<img src="assets/icon.png" width="64" height="64" alt="">

# caden.rothzeid.com

Caden Rothzeid’s personal portfolio uses Astro. Project posts live in `src/content/projects/` and the build writes the static site to `portfolio/dist/`.

## Local development

Use the Node.js and npm versions specified in `package.json`. Run `npm install` to install dependencies under the project’s three-day release-age policy. Run `npm run dev` and open the local URL printed in the terminal.

Run `npm run build` to generate the static site and `npm run preview` to serve that build locally. Run `npm run check:workers` to dry-run both Worker environments.

Run `npx playwright install chromium` once before running local tests. Both `npm test` (which includes an isolated Markdown/browser integration fixture) and `npm run test:e2e` require this browser. Run `npm run verify` for formatting, type and content checks, unit and browser tests, a rebuild that fails if the committed `portfolio/dist/` is stale, and the Worker dry runs.

Every fixed bug has a [fast-check](https://fast-check.dev/) property test in `tests/bug-regressions.test.mjs`, or in `tests/e2e/bug-regressions.spec.mjs` for bugs that only show in a browser. Each test names the PR or commit that fixed the bug. When you fix a bug, add a property that fails on the old code, not just the one example that exposed it. A failing property prints a seed and counterexample; pass `{ seed, path }` to `fc.assert` to replay it.

## Write a project post

1. Open an existing `.md` file in `src/content/projects/` in your text editor, or create one for a new project.
2. Put the project’s metadata in YAML between the two `---` lines at the top. `title`, `summary`, and `slug` are required. The slug sets the URL and should stay the same when you rename a title.
3. Write the post in Markdown below the closing `---`. Headings created with `##` get linkable anchors. Add a language after the opening triple backticks for code highlighting. Astro omits raw HTML from project posts.
4. Save the file and open `/projects/my-project` on the `npm run dev` server, replacing `my-project` with the slug. Run `npm run build` before committing to refresh the static files used for pull request previews.

```markdown
---
slug: my-project
title: My project
summary: Describe what the project does in one sentence.
tags: [Rust, CLI]
order: 10
draft: true
---

## Overview

Write the post here.
```

Set `draft: true` to preview a post locally while keeping it out of built pages and feeds. Files in `public/` are copied to the build, so keep private draft artwork outside that directory. Remove the field or set it to `false` when the post is ready. Use lower `order` values to list projects earlier. If you change a published slug, add the previous slug to `aliases` to keep its URL working.

Place body images beside the Markdown file and embed them with `![Description](./artwork.png)` or a Markdown image reference pointing to `./artwork.png`. Astro imports these images and excludes draft-only imports from production. An image also embedded in a published post remains public. For download links, put the file in `public/` and link to it with a root-relative path such as `[Download artwork](/images/artwork.png)`. Cover and gallery frontmatter paths under `public/images/` are public regardless of draft status.

For an image reference with a query string or fragment, put the image in `public/` and use a root-relative URL such as `/images/artwork.png?v=1`.

Optional frontmatter includes `star`, `role`, `status`, `date`, `updated`, `url`, `repoUrl`, `demoUrl`, `featured`, and `related`. Add a `star` block with `situation`, `task`, `action`, and `result` strings to render a recruiter-facing STAR summary card above the full write-up. Quote dates in `YYYY`, `YYYY-MM`, or `YYYY-MM-DD` format. `related` and `aliases` accept lists of slugs.

Place artwork in `public/images/` and use `image: images/my-project.webp` for a cover. Add a short description in `imageAlt`. Supply `imageWidth` and `imageHeight` together if you know the dimensions. `gallery` accepts a list of image paths or entries with `image`, `alt`, and optional `caption`, `width`, and `height`.

```yaml
gallery:
  - image: images/my-project-terminal.webp
    alt: Terminal output showing the available commands
    caption: The command help screen.
    width: 1280
    height: 720
```

## Update your profile

Edit `public/profile.json` to update the introduction, GitHub link, email, or other profile fields. Optional fields include `name`, `focus`, `stack`, `availability`, `about`, `now`, `linkedin`, and `resume`. Use a JSON array for `stack`. For a downloadable résumé, put the PDF in `public/` and use its relative filename as `resume`.

The short `about` text appears in the About section of the home page, above Selected Work. The longer About, Stack, and Focus pages at `/about`, `/stack`, and `/focus` come from `about.md`, `stack.md`, and `focus.md` in `src/content/pages/`. Each file needs a `title` and a `summary`, accepts an optional quoted `updated` date, and holds the page body as Markdown. The build fails if one of these files is missing.

To show a photo on the About page and the home page, put the image beside `about.md` and reference it with a relative path. Astro resizes it and converts it to WebP during the build, and `photoAlt` is required whenever `photo` is set.

```yaml
---
title: About
summary: Who I am, what I build, and how I approach security and systems work.
photo: ./photo.jpg
photoAlt: Caden Rothzeid at a Hackers and Hops meetup
---
```

The site uses the profile email for `/.well-known/security.txt`. `npm test` fails once its `Expires` date in `src/pages/.well-known/security.txt.ts` has passed.

## Cloudflare Workers

Production serves `caden.rothzeid.com`. Each open pull request gets its own preview of `portfolio/dist/`.

### Forgejo Actions

Open a pull request from any feature branch. For example, PR #42 gets the branch `previews/pr-42` and a private site at `https://pr-42.previews.rothzeid.com`. Forgejo posts the link on the PR and updates the same comment and preview on each push. PR previews are native previews of `caden-portfolio-production`, not separate Workers. Closing or merging the PR removes that PR preview and its deployments; the shared preview domain and Access policy remain. Reopening it creates them again.

The preview job runs `wrangler preview`, never a production deployment. It attaches `previews.rothzeid.com` as a preview-only domain through the Cloudflare API after protecting `*.previews.rothzeid.com` with the email allowlist. This covers both stable PR links and individual deployment URLs; `workers.dev` URLs remain disabled. Production content, its hostname, and its Access policy are unchanged by PR jobs.

`cloudflare.yml` is the only CI/CD workflow, with one `portfolio` job. Same-repository PRs check out the event's exact head revision, run formatting, type checks, unit tests, a build, content checks, Worker dry runs and browser tests, then deploy the committed `portfolio/dist/` with that revision's deployment tools. Repository writers are trusted to change CI/CD code; this avoids rejecting new asset formats with stale default-branch tools. Stale events skip deployment when the live PR revision or state has changed; that check runs first, so a superseded event exits before checkout, install or tests. The job runs in the digest-pinned `mcr.microsoft.com/playwright` image, which already contains Chromium and its system libraries. Every check that gates deployment lives in `scripts/ci-validate.sh`; see [CI caching](#ci-caching) for how the workflow skips work it has already done. PR closure skips `npm ci` because cleanup only calls the Cloudflare and Forgejo APIs. Reserve the `previews/pr-<number>` branch names for Forgejo.

Fork previews and PR closure use default-branch tools. Fork code and package scripts are never executed: only committed static assets are extracted and validated before deployment. Fork previews do not run the source-code test suite. Closure skips source validation so a broken or deleted feature branch cannot prevent cleanup. The same job handles production and shared-staging pushes after validation.

This workflow replacement takes effect for PR events after it lands on their target branch (normally `main`) because Forgejo loads `pull_request_target` workflows there. Update existing feature branches with this replacement too: Forgejo can still discover the old `pull_request` workflow in an outdated PR head and run it alongside the new pipeline. Apply the replacement to any other long-lived PR target, such as `preview`, before expecting the single-job behavior there. Then push to or reopen an open PR. An old run remains historical; rerunning it does not replace its workflow definition. If branch protection requires the old check names, replace them with `Portfolio CI/CD / portfolio (pull_request_target)` for PRs.

Pushes to `main` deploy production. The existing `preview` branch still deploys to `preview-caden.rothzeid.com` for shared staging.

### CI caching

The workflow avoids repeating work using a unified, HMAC-signed CI state cache managed by `scripts/ci-cache.mjs` and a DAG runner in `scripts/ci-validate.sh`.

- **Per-task incremental validation.** After `scripts/ci-validate.sh` passes, the job saves a signed `~/.cache/portfolio-ci/state.json` (bundled with `.cache/prettier/.prettier-cache`) recording deterministic Git-tree input hashes for the full tree and every individual validation task (`format`, `build`, `types`, `content`, `workers`, `e2e`, and each `tests/*.test.mjs` file), bound to a fingerprint of the container's Node, npm, OS and browsers. Reruns, merges with an unchanged tree, and `preview` → `main` promotions skip validation completely; partial changes (docs, styles, scripts, single tests) rerun only the affected checks. Any new unclassified non-documentation file or newly discovered test file fails closed and invalidates validation.
- **Deployment fingerprinting.** On `push` to `preview` or `main`, the signed state also records a deployment fingerprint covering `portfolio/dist/`, `worker/`, `wrangler.json`, deployment scripts, `package-lock.json`, `PROTECT_PRODUCTION`, and a hash of normalized `ACCESS_ALLOWED_EMAILS`. Normal pushes (`run_attempt == 1`) with an identical fingerprint skip redundant Wrangler deployments (and when validation also skipped, skip restoring `node_modules` altogether). Manual reruns (`run_attempt > 1`) always reconcile Cloudflare. For PR previews, `scripts/pr-worker.mjs` tags deployments with a content fingerprint of staged assets, `_headers`, and `wrangler.json` and skips re-uploading when Cloudflare's live, Access-verified latest deployment already matches.
- **Installed packages.** `node_modules` is restored only when validation or deployment needs it, keyed by lockfile, `package.json`, `.npmrc` and container fingerprint, and saved straight after `npm ci`, before any build or test can write into it. A restore is reused only if npm's record of the installed tree agrees with `package-lock.json`; otherwise the job reinstalls with `npm ci` from the npm download cache.

Trust model: all cache entries are produced from trusted code only. Pushes run the pushed commit, same-repository PRs run their head (repository writers are already trusted with CI and deployment secrets), and fork PRs run only the default branch. Fork PRs never validate, restore, or write the signed state cache. Two measures stop other jobs from forging entries, such as a `pull_request` workflow in a fork, which receives no secrets:

- Every key starts with a namespace derived by HMAC from the `CI_CACHE_SECRET` secret, falling back to `CLOUDFLARE_API_TOKEN`. The namespace is masked in logs, so a job without the secret cannot predict a key to plant an entry under.
- The unified state file is authenticated with HMAC-SHA256 over canonical JSON under the same secret and environment fingerprint. A state file with an invalid signature or mismatched environment is ignored, and the job runs full validation.

`actions/cache` extracts archives with `tar -P`, so a cache entry can write files anywhere in the job container. Like the npm cache before it, this design therefore assumes the runner's cache store accepts entries only from this repository's jobs. Keep `vps-small` dedicated to this repository and check the cache isolation of your Forgejo runner version before adding other repositories or untrusted workflows to it. Whether a marker from a PR run is visible to the following `main` push depends on the runner's cache scoping. Without cross-ref visibility, merges revalidate once and reruns and promotions still hit.

To discard every cache entry, bump `SCHEMA` in `scripts/ci-cache.mjs` or rotate `CI_CACHE_SECRET`. Set that secret to a long random value to rotate it independently of the Cloudflare token. A marker means the tree passed once. Validation does not currently depend on the date; a check that does would rerun only when the tree, image or schema changes.

Deployment stages a temporary copy of the built site and adds headers from trusted deployment code. Private deployments use `Cache-Control: private, no-store`; staging and PR previews also use `X-Robots-Tag: noindex, nofollow`. Public production uses long-lived immutable caching only for fingerprinted Astro assets. Security headers include a content-security policy derived from the generated HTML. These staging files are not committed.

After fetching the PR's Git objects, the deployment script limits extraction and upload to 500 static files, 10 MiB per file, and 64 MiB total. It checks blob metadata before extraction, rejects links and Cloudflare control files, and permits only the exact `.well-known/security.txt` exception among hidden paths.

Before uploading PR assets, the job checks that the stable and deployment URLs require Access sign-in. For a new PR it provisions those URLs using a trusted placeholder. It checks both URLs again after uploading, then updates the preview branch and comment and cleans up legacy resources. If Wrangler fails to report a result, the job checks Cloudflare for the uniquely tagged deployment. If a newly published URL responds successfully to an anonymous request, the job withdraws that native Preview and its deployments after confirming the Preview ID and latest deployment ID. Cloudflare's delete operation cannot make that comparison atomic. Let Forgejo manage `pr-<number>` Previews and inspect the named Preview in the dashboard if the job cannot identify or withdraw a deployment.

Cloudflare requests use bounded retries for rate limits and retry-safe transient failures. Ambiguous server failures on POST are not automatically retried. The repository continues to commit `portfolio/dist/`; changing to an artifact-based pipeline would require a separately validated workflow because Forgejo 15 does not support artifact access across workflow runs.

After this migration reaches the default branch, push to or reopen each open PR to migrate its preview. The job verifies the old custom domain, deletes its attached `caden-portfolio-pr-<number>` Worker, and removes any remaining verified custom domain before removing the old Access application. Closing a PR also runs legacy cleanup. Keep each legacy Worker dedicated to its original PR hostname. The job checks the hostname's zone for ordinary Workers Routes and stops if one uses the legacy Worker. Review any routes in other zones before migration. If the old hostname is already detached and its Worker still exists, the job reports it for manual review and retains its Access application. Cloudflare may need time to provision the wildcard DNS and certificate for the new preview domain. Retry the job if it reports that the URLs are still provisioning.

For the first deployment, enable Actions on the repository and confirm the `vps-small` runner accepts container jobs. In the Cloudflare account that owns the active `rothzeid.com` zone, enable Zero Trust and a login method such as One-time PIN. Then configure **Repository Settings → Actions** in Forgejo.

| Setting                 | Kind     | Value                                                                                                                                                                       |
| ----------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_ACCOUNT_ID` | Variable | ID of the account that owns the Workers and zone                                                                                                                            |
| `CLOUDFLARE_API_TOKEN`  | Secret   | Cloudflare token with the deployment permissions listed below                                                                                                               |
| `ACCESS_ALLOWED_EMAILS` | Secret   | Comma-separated email addresses allowed to sign in                                                                                                                          |
| `PREVIEW_REPO_TOKEN`    | Secret   | For fork PRs on Forgejo 15, use a repository-owner token restricted to this repository with `write:repository` and `write:issue` to publish the preview branch and comment. |
| `PROTECT_PRODUCTION`    | Variable | Optional. Defaults to `true`. Set to `false` for public production.                                                                                                         |

Use these permissions for the deployment token:

- **Workers → Admin** at the Workers product scope so CI can create and remove native PR previews and retire legacy PR Workers. [Workers roles](https://developers.cloudflare.com/workers/authorization/workers/)
- **Account → Access: Apps and Policies → Edit** on the account that owns the site. The deploy script manages the hostname-wide Access applications and their email allowlists. [API token permissions](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)
- **Zone → Workers Routes → Edit** scoped to `rothzeid.com` so CI can manage the custom domains. Cloudflare's API documentation calls this permission `Workers Routes Write`. [Custom domain permissions](https://developers.cloudflare.com/workers/authorization/workers/#routes-and-custom-domains)

Each private deployment configures Access for its hostname (or the shared PR-preview wildcard) before Wrangler uploads the assets and attaches the custom domain. Automatic `workers.dev` and version-preview URLs are disabled. Review any existing DNS records and path-specific Access policies on these hostnames before the first cutover. [Cloudflare Access for Workers](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)

After deploying, visit `/` and `/projects.json` on each hostname in a signed-out browser. Both should require sign-in and load after authentication with an approved address.

To open production later, set `PROTECT_PRODUCTION=false` and rerun the latest successful `main` push workflow. This removes the production Access application. Preview continues to require sign-in.

### PostHog analytics

The public portfolio uses PostHog Cloud US through a first-party proxy at `/e`, so content blockers that match PostHog's domains don't drop events or recordings. `worker/index.js` forwards `/e/static/*` and `/e/array/*` to PostHog's asset host and everything else under `/e` to its ingestion host. It strips cookies and non-PostHog credentials and forwards the visitor IP for geolocation. Wrangler runs that script only for `/e/*` (`assets.run_worker_first`); every other path is served as a static asset. PR previews stay assets-only.

To change projects, update the analytics script's `data-project-token` in `src/layouts/SiteLayout.astro`. Use a public project token. An empty token disables collection. To move to PostHog EU, change the hosts in `worker/index.js` and set `data-ui-host` to `https://eu.posthog.com`.

Analytics loads only on `caden.rothzeid.com`. Local and preview hosts skip collection. Session replay follows the project's **Record user sessions** setting. The portfolio captures pageviews, page leaves, interactions and web vitals, and masks form inputs during replay.

Global Privacy Control and Do Not Track disable collection. Visitors can also opt out through the privacy page; this device preference is stored locally and synchronized across open tabs. The proxy doesn't change these choices: opted-out and privacy-signal visitors still send nothing. The client queues early custom events, but events cannot be guaranteed when a visitor leaves before the SDK loads or blocks analytics.

Project detail views and repository clicks emit `project_viewed` and `project_repo_clicked`, both with `project_slug`. Email link clicks and successful clipboard copies emit `contact_intent` with `method` set to `mailto` or `copy`. After deployment, verify the events and a recording from the production hostname.

Explicit events also cover résumé and social links, tag filtering, filter resets, search use, and previous/next project navigation. Search events contain only bounded query length and result count, never the query text. Tags remain in the URL; free-form search text is stored in the browser history entry, and legacy `?q=` search links are consumed and removed before analytics starts.

The footer's optional portfolio terminal is a local navigation aid with a fixed command list. It does not execute system commands or echo unknown input.
