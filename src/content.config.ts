import { defineCollection } from 'astro:content';
import { file, glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { externalHref, imageHref, isDate, isSlug } from './lib/content.mjs';
import { projectLoader } from './lib/project-loader';

const text = z.string().trim();
const slug = text.refine(isSlug, 'Use lowercase letters and numbers separated by hyphens.');
const date = text.refine(isDate, 'Use a quoted date in YYYY, YYYY-MM, or YYYY-MM-DD format.');
const link = text.refine((value) => Boolean(externalHref(value)), 'Use an HTTP or HTTPS URL.');
const image = text.refine(
  (value) => Boolean(imageHref(value)),
  'Use an image path or an HTTP or HTTPS URL.',
);
const dimension = z.number().int().positive().optional();

const galleryImage = z
  .strictObject({
    image,
    alt: text.optional(),
    caption: text.optional(),
    width: dimension,
    height: dimension,
  })
  .refine((item) => Boolean(item.width) === Boolean(item.height), {
    message: 'Specify both the gallery image width and height.',
    path: ['width'],
  });

const starSummary = z.strictObject({
  situation: text.min(1),
  task: text.min(1),
  action: text.min(1),
  result: text.min(1),
});

const projects = defineCollection({
  loader: projectLoader(),
  schema: z
    .strictObject({
      slug,
      title: text.min(1),
      summary: text.min(1),
      star: starSummary.optional(),
      role: text.optional(),
      status: text.optional(),
      date: date.optional(),
      updated: date.optional(),
      tags: z.array(text.min(1)).default([]),
      url: link.optional(),
      repoUrl: link.optional(),
      demoUrl: link.optional(),
      image: image.optional(),
      imageAlt: text.optional(),
      imageWidth: dimension,
      imageHeight: dimension,
      gallery: z.array(z.union([image, galleryImage])).optional(),
      featured: z.boolean().default(false),
      draft: z.boolean().default(false),
      related: z.array(slug).optional(),
      aliases: z.array(slug).optional(),
      order: z.number().int().nonnegative().optional(),
    })
    .refine((item) => Boolean(item.imageWidth) === Boolean(item.imageHeight), {
      message: 'Specify both the cover image width and height.',
      path: ['imageWidth'],
    }),
});

const profile = defineCollection({
  loader: file('public/profile.json', { parser: (source) => ({ site: JSON.parse(source) }) }),
});

// Long-form profile pages: about.md, stack.md and focus.md in src/content/pages/ render at
// /about, /stack and /focus. Put a photo beside the file and reference it as ./photo.jpg.
const pages = defineCollection({
  loader: glob({ base: './src/content/pages', pattern: '*.md' }),
  schema: ({ image }) =>
    z
      .strictObject({
        title: text.min(1),
        summary: text.min(1),
        photo: image().optional(),
        photoAlt: text.optional(),
        updated: date.optional(),
      })
      .refine((item) => !item.photo || Boolean(item.photoAlt), {
        message: 'Describe the photo in photoAlt.',
        path: ['photoAlt'],
      }),
});

export const collections = { projects, profile, pages };
