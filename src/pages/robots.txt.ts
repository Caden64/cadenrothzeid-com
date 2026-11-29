import type { APIRoute } from 'astro';
import { plainText } from '../lib/public-output';
import { absoluteUrl } from '../lib/site';

export const GET: APIRoute = ({ site }) =>
  plainText(`User-agent: *\nAllow: /\nSitemap: ${absoluteUrl('/sitemap.xml', site!)}\n`);
