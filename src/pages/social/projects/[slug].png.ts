import type { APIRoute, GetStaticPaths } from 'astro';
import { getSiteContent, publishedProjects } from '../../../lib/site';
import { renderSocialImage } from '../../../lib/social-image';

export const getStaticPaths = (async () => {
  const { profile, projects } = await getSiteContent();
  return publishedProjects(projects).map((project) => ({
    params: { slug: project.slug },
    props: { title: project.title, name: profile.name },
  }));
}) satisfies GetStaticPaths;

export const GET: APIRoute = ({ props, site }) =>
  renderSocialImage({ title: props.title, label: props.name, hostname: site!.hostname });
