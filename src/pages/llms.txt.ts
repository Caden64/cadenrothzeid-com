import type { APIRoute } from 'astro';
import { projectHref } from '../lib/content.mjs';
import { markdownText, plainText } from '../lib/public-output';
import { absoluteUrl, getSiteContent, publishedProjects } from '../lib/site';

export const GET: APIRoute = async ({ site }) => {
  const { profile, projects } = await getSiteContent();
  const lines = [`# ${markdownText(profile.name)}`, ''];
  if (profile.intro) lines.push(`> ${markdownText(profile.intro)}`, '');
  lines.push('## Projects', '');
  for (const project of publishedProjects(projects)) {
    const url = absoluteUrl(projectHref(project.slug), site!);
    lines.push(`- [${markdownText(project.title)}](${url}): ${markdownText(project.summary)}`);
  }
  lines.push('', '## Optional', '', `- [Portfolio](${absoluteUrl('/', site!)})`, '');
  return plainText(lines.join('\n'));
};
