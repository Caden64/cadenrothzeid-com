import type { APIRoute } from 'astro';
import { formatLlmsFullTxt } from '../lib/llms.mjs';
import { plainText } from '../lib/public-output';
import { getSiteContent, publishedProjects } from '../lib/site';

export const GET: APIRoute = async ({ site }) => {
  const { profile, projects } = await getSiteContent();
  return plainText(
    formatLlmsFullTxt({ profile, projects: publishedProjects(projects), site: site! }),
  );
};
