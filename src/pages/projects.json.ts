import type { APIRoute } from 'astro';
import { getSiteContent, publishedProjects } from '../lib/site';

export const GET: APIRoute = async () => {
  const { projects } = await getSiteContent();
  const published = publishedProjects(projects);
  const publishedSlugs = new Set(
    published.flatMap((project) => [project.slug, ...project.aliases]),
  );

  return Response.json(
    published.map((project) => ({
      slug: project.slug,
      title: project.title,
      summary: project.summary,
      star: project.star,
      details: project.details,
      tags: project.tags,
      url: project.url ?? project.repo ?? project.demo ?? undefined,
      repoUrl: project.repo ?? undefined,
      demoUrl: project.demo ?? undefined,
      image: project.image ?? undefined,
      imageAlt: project.imageAlt || undefined,
      imageWidth: project.imageWidth,
      imageHeight: project.imageHeight,
      role: project.role || undefined,
      status: project.status || undefined,
      date: project.date || undefined,
      updated: project.updated || undefined,
      featured: project.featured || undefined,
      aliases: project.aliases.length ? project.aliases : undefined,
      related: project.related.filter((slug) => publishedSlugs.has(slug)),
      gallery: project.gallery.length ? project.gallery : undefined,
    })),
  );
};
