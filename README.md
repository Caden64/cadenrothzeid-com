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

## Hosting

Deploy `portfolio/dist/` to your static web host. The editor runs locally and lives outside the published directory.

### PostHog analytics

The public portfolio uses PostHog Cloud US. To change projects, update the analytics script's `data-project-token` and `data-api-host` in `portfolio/dist/index.html`. Use a public project token. An empty token disables collection.

Analytics loads only on `caden.rothzeid.com`. Local and preview hosts skip collection. Session replay follows the project's **Record user sessions** setting. The portfolio captures pageviews, page leaves, interactions and web vitals, and masks form inputs during replay.

Project detail views and repository clicks emit `project_viewed` and `project_repo_clicked`, both with `project_slug`. Email link clicks and successful clipboard copies emit `contact_intent` with `method` set to `mailto` or `copy`. After deployment, verify the events and a recording from the production hostname.
