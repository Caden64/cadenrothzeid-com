<img src="assets/icon.svg" width="64" height="64" alt="">

# caden.rothzeid.com

Caden Rothzeid’s personal portfolio. The public site is in `portfolio/dist`.

## Add your first project

1. On Windows, double-click `Edit portfolio.cmd`. On any platform with Node.js 22 or newer, you can also run `node portfolio/edit.mjs` from this directory.
2. Open the editor address printed in the terminal (normally `http://127.0.0.1:4173/edit`).
3. Choose **Add project**, enter a title and short summary, and save. You can include your role, technical details, tags, an image, and a link to the work.
4. Choose **Preview portfolio** to see the result. Saving writes to `portfolio/dist/projects.json`. Deploy the updated `portfolio/dist/` directory to your own host when ready.

To use your own project artwork, place the image in `portfolio/dist/images/` and enter its relative path, such as `images/my-project.webp`, in the editor.

## Update your profile

Edit `portfolio/dist/profile.json` to change the introduction, GitHub link, or email. Optional `linkedin` and `resume` fields accept links. For a downloadable résumé, put the PDF in `portfolio/dist/` and use its relative filename.

## Cloudflare Workers

Production serves `caden.rothzeid.com`. Each open pull request gets its own preview of `portfolio/dist/`. The editor stays local.

### Local development

With Node.js 22.12 or newer, run `npm install`, then `npm run dev` to serve the portfolio locally. Run `npm run check:workers` to dry-run both environments. Git ignores `package-lock.json`, and CI installs the Wrangler version pinned in `package.json`.

### Forgejo Actions

Open a pull request from any feature branch. For example, PR #42 gets the branch `previews/pr-42` and a private site at `https://pr-42-preview.rothzeid.com`. Forgejo posts the link on the PR and updates the same comment and preview on each push. Closing or merging the PR removes its preview resources. Reopening it creates them again.

The runner uses deployment code from the default branch and publishes only the PR's committed static files from `portfolio/dist/`. Reserve the `previews/pr-<number>` branch names for Forgejo. Pull requests also run the Access tests and Worker dry runs.

Pushes to `main` deploy production. The existing `preview` branch still deploys to `preview-caden.rothzeid.com` for shared staging.

For the first deployment, enable Actions on the repository and confirm the `vps-small` runner accepts container jobs. In the Cloudflare account that owns the active `rothzeid.com` zone, enable Zero Trust and a login method such as One-time PIN. Then configure **Repository Settings → Actions** in Forgejo.

| Setting | Kind | Value |
| --- | --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Variable | ID of the account that owns the Workers and zone |
| `CLOUDFLARE_API_TOKEN` | Secret | Cloudflare token with the deployment permissions listed below |
| `ACCESS_ALLOWED_EMAILS` | Secret | Comma-separated email addresses allowed to sign in |
| `PREVIEW_REPO_TOKEN` | Secret | For fork PRs on Forgejo 15, use a repository-owner token restricted to this repository with `write:repository` and `write:issue` to publish the preview branch and comment. |
| `PROTECT_PRODUCTION` | Variable | Optional. Defaults to `true`. Set to `false` for public production. |

Use these permissions for the deployment token:

- **Workers → Admin** at the Workers product scope so CI can create and remove each PR's Worker. [Workers roles](https://developers.cloudflare.com/workers/authorization/workers/)
- **Account → Access: Apps and Policies → Edit** on the account that owns the site. The deploy script manages the hostname-wide Access applications and their email allowlists. [API token permissions](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)
- **Zone → Workers Routes → Edit** scoped to `rothzeid.com` so CI can manage the custom domains. Cloudflare's API documentation calls this permission `Workers Routes Write`. [Custom domain permissions](https://developers.cloudflare.com/workers/authorization/workers/#routes-and-custom-domains)

Each private deployment configures Access for the entire hostname before Wrangler uploads the assets and attaches the custom domain. Automatic `workers.dev` and version-preview URLs are disabled. Review any existing DNS records and path-specific Access policies on these hostnames before the first cutover. [Cloudflare Access for Workers](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)

After deploying, visit `/` and `/projects.json` on each hostname in a signed-out browser. Both should require sign-in and load after authentication with an approved address.

To open production later, set `PROTECT_PRODUCTION=false` and rerun the latest successful `main` push workflow. This removes the production Access application. Preview continues to require sign-in.

### PostHog analytics

The public portfolio uses PostHog Cloud US. To change projects, update the analytics script's `data-project-token` and `data-api-host` in `portfolio/dist/index.html`. Use a public project token. An empty token disables collection.

Analytics loads only on `caden.rothzeid.com`. Local and preview hosts skip collection. Session replay follows the project's **Record user sessions** setting. The portfolio captures pageviews, page leaves, interactions and web vitals, and masks form inputs during replay.

Project detail views and repository clicks emit `project_viewed` and `project_repo_clicked`, both with `project_slug`. Email link clicks and successful clipboard copies emit `contact_intent` with `method` set to `mailto` or `copy`. After deployment, verify the events and a recording from the production hostname.
