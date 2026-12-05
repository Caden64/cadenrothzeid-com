import { getCollection, getEntry, type CollectionEntry } from 'astro:content';
import { normalizeProfile, normalizeProjects } from './content.mjs';

export type Profile = ReturnType<typeof normalizeProfile>;
export type Project = ReturnType<typeof normalizeProjects>[number] & {
  entry: CollectionEntry<'projects'>;
};

export async function getSiteContent(): Promise<{ profile: Profile; projects: Project[] }> {
  const [profile, entries] = await Promise.all([
    getEntry('profile', 'site'),
    getCollection('projects'),
  ]);
  if (!profile) throw new Error('The portfolio profile is missing.');
  entries.sort(
    (a, b) =>
      (a.data.order ?? Number.MAX_SAFE_INTEGER) - (b.data.order ?? Number.MAX_SAFE_INTEGER) ||
      a.id.localeCompare(b.id),
  );
  const projects = normalizeProjects(
    entries.map((entry) => ({ ...entry.data, details: entry.body ?? '' })),
  ).map((project, index) => ({ ...project, entry: entries[index] }));
  const slugs = new Set(projects.flatMap((project) => [project.slug, ...project.aliases]));
  for (const project of projects) {
    for (const slug of project.related) {
      if (!slugs.has(slug))
        throw new Error(`Project ${project.slug} links to unknown related project ${slug}.`);
    }
  }
  return { profile: normalizeProfile(profile.data), projects };
}

export type ProfilePageId = 'about' | 'stack' | 'focus';
export const profilePageIds: ProfilePageId[] = ['about', 'stack', 'focus'];

export async function getProfilePage(id: ProfilePageId) {
  return getEntry('pages', id);
}

export async function getProfilePages() {
  const entries = await getCollection('pages');
  return profilePageIds.flatMap((id) => entries.find((entry) => entry.id === id) ?? []);
}

export function publishedProjects(projects: Project[]) {
  return projects.filter((project) => !project.draft);
}

export function absoluteUrl(path: string, site: URL) {
  return new URL(path, site).href;
}

export function formatDate(date: string) {
  const [year, month, day] = date.split('-');
  if (!month) return year;
  return new Intl.DateTimeFormat('en', {
    year: 'numeric',
    month: 'long',
    ...(day ? { day: 'numeric' } : {}),
    timeZone: 'UTC',
  }).format(new Date(`${year}-${month}-${day ?? '01'}T00:00:00Z`));
}

export function relatedProjects(project: Project, all: Project[]) {
  const candidates = all.filter((item) => item.slug !== project.slug && !item.draft);
  const chosen = project.related.flatMap(
    (slug) => candidates.find((item) => item.slug === slug || item.aliases.includes(slug)) ?? [],
  );
  const ranked = candidates
    .flatMap((item) => {
      const shared = item.tags.filter((tag) => project.tags.includes(tag)).length;
      return shared ? [{ item, shared }] : [];
    })
    .sort((a, b) => b.shared - a.shared)
    .map((result) => result.item);
  return [...new Set([...chosen, ...ranked])].slice(0, 3);
}

export function projectSocialImage(slug: string) {
  return `/social/projects/${encodeURIComponent(slug)}.png`;
}
