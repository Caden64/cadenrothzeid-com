import type { APIRoute } from 'astro';
import { projectHref } from '../lib/content.mjs';
import { xml } from '../lib/public-output';
import { absoluteUrl, getSiteContent, publishedProjects } from '../lib/site';

export const GET: APIRoute = async ({ site }) => {
  const { profile, projects } = await getSiteContent();
  const sorted = publishedProjects(projects).sort((a, b) => b.date.localeCompare(a.date));
  const items = sorted.map((project) => {
    const url = xml(absoluteUrl(projectHref(project.slug), site!));
    const pubDate = /^\d{4}-\d{2}-\d{2}$/.test(project.date)
      ? `<pubDate>${new Date(`${project.date}T00:00:00Z`).toUTCString()}</pubDate>`
      : '';
    return `    <item><title>${xml(project.title)}</title><link>${url}</link><guid isPermaLink="true">${url}</guid><description>${xml(project.summary)}</description>${pubDate}</item>`;
  });
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${xml(profile.name)} — Projects</title>
    <link>${xml(absoluteUrl('/', site!))}</link>
    <description>${xml(profile.intro || `Projects by ${profile.name}.`)}</description>
    <atom:link href="${xml(absoluteUrl('/rss.xml', site!))}" rel="self" type="application/rss+xml" />
${items.join('\n')}
  </channel>
</rss>
`,
    { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } },
  );
};
