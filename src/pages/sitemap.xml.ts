import type { APIRoute } from 'astro';
import { projectHref } from '../lib/content.mjs';
import { xml } from '../lib/public-output';
import { absoluteUrl, getProfilePages, getSiteContent, publishedProjects } from '../lib/site';

export const GET: APIRoute = async ({ site }) => {
  const [{ projects }, pages] = await Promise.all([getSiteContent(), getProfilePages()]);
  const entries = [
    { path: '/', updated: '' },
    ...pages.map((page) => ({ path: `/${page.id}`, updated: page.data.updated ?? '' })),
    { path: '/privacy', updated: '' },
    ...publishedProjects(projects).map((project) => ({
      path: projectHref(project.slug),
      updated: project.updated,
    })),
  ];
  const urls = entries.map(({ path, updated }) => {
    const lastmod = /^\d{4}-\d{2}-\d{2}$/.test(updated) ? `<lastmod>${xml(updated)}</lastmod>` : '';
    return `  <url><loc>${xml(absoluteUrl(path, site!))}</loc>${lastmod}</url>`;
  });
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`,
    {
      headers: { 'Content-Type': 'application/xml; charset=utf-8' },
    },
  );
};
