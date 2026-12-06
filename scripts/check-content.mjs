import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import worker from '../wrangler.json' with { type: 'json' };
import { normalizeProfile, normalizeProjects } from '../src/lib/content.mjs';
import { htmlElements, inspectAssets } from './deployment-assets.mjs';

const site = `https://${worker.env.production.routes[0].pattern}`;

async function loadJson(directory, name) {
  try {
    return JSON.parse(await readFile(join(directory, name), 'utf8'));
  } catch (error) {
    throw new Error(`${name}: ${error.message}`, { cause: error });
  }
}

function checkLink(files, href, page) {
  const url = new URL(href, new URL(page, site));
  if (url.origin !== site) return;
  const path = decodeURIComponent(url.pathname).replace(/^\//, '').replace(/\/$/, '');
  const alternatives = path ? [path, `${path}.html`, `${path}/index.html`] : ['index.html'];
  if (!alternatives.some((asset) => files.has(asset))) {
    throw new Error(`${page} references a missing or incorrectly named local file: ${href}`);
  }
}

export function checkHtml(files, source, page) {
  for (const { tagName, attrs } of htmlElements(source)) {
    const attributes = new Map(attrs.map(({ name, value }) => [name, value]));
    // #18: without credentials the manifest request carries no Access cookie and is redirected.
    if (
      tagName === 'link' &&
      attributes.get('rel')?.split(/\s+/).includes('manifest') &&
      attributes.get('crossorigin') !== 'use-credentials'
    ) {
      throw new Error(`${page} links the web manifest without crossorigin="use-credentials".`);
    }
    const href = attributes.get('href');
    const src = attributes.get('src');
    if (href && (tagName === 'link' || tagName === 'a')) checkLink(files, href, page);
    if (src) checkLink(files, src, page);
    if (attributes.get('property') === 'og:image' && attributes.has('content')) {
      checkLink(files, attributes.get('content'), page);
    }
    const srcset = attributes.get('srcset');
    if (srcset && !srcset.startsWith('data:')) {
      for (const candidate of srcset.split(',')) {
        const url = candidate.trim().split(/\s+/, 1)[0];
        if (url) checkLink(files, url, page);
      }
    }
  }
}

export async function checkContent(directory, publicDirectory) {
  const inventory = await inspectAssets(directory);
  const files = new Set(inventory.map((asset) => asset.path));
  for (const path of [
    '404.html',
    'project.html',
    'robots.txt',
    'sitemap.xml',
    'rss.xml',
    'llms.txt',
    'llms-full.txt',
    '.well-known/security.txt',
  ]) {
    if (!files.has(path)) throw new Error(`Expected ${path} in the static build.`);
  }
  const [rawProjects, rawProfile, llmsText] = await Promise.all([
    loadJson(directory, 'projects.json'),
    loadJson(directory, 'profile.json'),
    readFile(join(directory, 'llms.txt'), 'utf8'),
  ]);
  const projects = normalizeProjects(rawProjects);
  const profile = normalizeProfile(rawProfile);
  if (profile.resume?.startsWith('/')) checkLink(files, profile.resume, 'profile.json');
  for (const match of llmsText.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
    checkLink(files, match[1], '/llms.txt');
  }
  for (const project of projects) {
    if (project.draft) throw new Error(`Unexpected draft in projects.json: ${project.slug}`);
    checkLink(files, `/projects/${project.slug}`, 'projects.json');
    checkLink(files, `/projects/${project.slug}.md`, 'projects.json');
    for (const img of [project.image, ...project.gallery.map((item) => item.image)]) {
      if (img?.startsWith('/')) checkLink(files, img, 'projects.json');
    }
  }
  for (const path of files) {
    if (path.endsWith('.html')) {
      const page = `/${path}`.replace(/\/index\.html$/, '/');
      checkHtml(files, await readFile(join(directory, path), 'utf8'), page);
    }
  }
  try {
    await lstat(join(publicDirectory, '_astro'));
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('Astro generates /_astro. Move public/_astro assets to another directory.');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const directory = fileURLToPath(new URL('../portfolio/dist', import.meta.url));
    const publicDirectory = fileURLToPath(new URL('../public', import.meta.url));
    await checkContent(directory, publicDirectory);
    console.log('Portfolio output and referenced local files are valid.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
