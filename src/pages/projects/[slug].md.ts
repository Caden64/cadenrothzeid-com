import type { APIRoute, GetStaticPaths } from 'astro';
import { formatProjectMarkdown } from '../../lib/llms.mjs';
import { markdown } from '../../lib/public-output';
import { getSiteContent, publishedProjects, type Project } from '../../lib/site';

export const getStaticPaths = (async () => {
  const { projects } = await getSiteContent();
  return publishedProjects(projects).map((project) => ({
    params: { slug: project.slug },
    props: { project },
  }));
}) satisfies GetStaticPaths;

export const GET: APIRoute = ({ props, site }) =>
  markdown(formatProjectMarkdown((props as { project: Project }).project, site!));
