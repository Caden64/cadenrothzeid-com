const cache = new Map();
const registrations = new WeakMap();

function resolveSiteUrl(path) {
  return new URL(path, location.origin).href;
}

function projectUrl(slug) {
  return resolveSiteUrl(`/projects/${encodeURIComponent(slug)}`);
}

function loadJson(path) {
  let pending = cache.get(path);
  if (!pending) {
    pending = fetch(path, { headers: { accept: 'application/json' } })
      .then((response) => {
        if (!response.ok) throw new Error(`Failed to load ${path} (${response.status}).`);
        return response.json();
      })
      .catch((error) => {
        cache.delete(path);
        throw error;
      });
    cache.set(path, pending);
  }
  return pending;
}

async function runSafe(action) {
  try {
    return await action();
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export const portfolioTools = [
  {
    name: 'get_profile',
    description:
      "Returns Caden Rothzeid's portfolio profile, summary, focus, stack, contact details, and links.",
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    execute: () =>
      runSafe(async () => {
        const profile = await loadJson('/profile.json');
        const contact = {};
        if (profile.email) contact.email = profile.email;
        const links = { portfolio: resolveSiteUrl('/') };
        if (profile.github) links.github = profile.github;
        if (profile.linkedin) links.linkedin = profile.linkedin;
        if (profile.resume) links.resume = resolveSiteUrl(profile.resume);
        const result = {
          name: profile.name || 'Caden Rothzeid',
          summary: profile.intro || '',
        };
        if (profile.focus) result.focus = profile.focus;
        if (Array.isArray(profile.stack) && profile.stack.length) result.stack = profile.stack;
        if (profile.about) result.about = profile.about;
        if (profile.now) result.now = profile.now;
        if (profile.availability) result.availability = profile.availability;
        if (Object.keys(contact).length) result.contact = contact;
        result.links = links;
        return result;
      }),
  },
  {
    name: 'list_projects',
    description:
      "Lists published projects in Caden Rothzeid's portfolio with each project's slug, title, summary, URL, and tags.",
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    execute: () =>
      runSafe(async () => {
        const projects = await loadJson('/projects.json');
        return {
          projects: projects.map((project) => {
            const item = {
              slug: project.slug,
              title: project.title,
              summary: project.summary,
              url: projectUrl(project.slug),
            };
            if (Array.isArray(project.tags) && project.tags.length) item.tags = project.tags;
            if (project.repoUrl) item.repoUrl = project.repoUrl;
            if (project.demoUrl) item.demoUrl = project.demoUrl;
            if (project.url && project.url !== project.repoUrl && project.url !== project.demoUrl) {
              item.externalUrl = project.url;
            }
            return item;
          }),
        };
      }),
  },
  {
    name: 'get_project',
    description:
      'Returns full details, STAR summary, tags, and links for a single portfolio project by slug.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: {
          type: 'string',
          description: 'Project slug from list_projects (for example, "hnh-microlab").',
        },
      },
      required: ['slug'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    execute: (input) =>
      runSafe(async () => {
        const slug = typeof input?.slug === 'string' ? input.slug.trim() : '';
        if (!slug) {
          return { error: 'Project slug is required. Call list_projects to see available slugs.' };
        }
        const projects = await loadJson('/projects.json');
        const project = projects.find(
          (entry) => entry.slug === slug || entry.aliases?.includes(slug),
        );
        if (!project) {
          const available = projects.map((entry) => entry.slug).join(', ');
          return {
            error: `Unknown project slug "${slug}". Available projects: ${available}.`,
          };
        }
        const result = { ...project, url: projectUrl(project.slug) };
        if (project.url && project.url !== project.repoUrl && project.url !== project.demoUrl) {
          result.externalUrl = project.url;
        }
        return result;
      }),
  },
];

export function registerPortfolioTools() {
  const context = globalThis.document?.modelContext;
  if (typeof context?.registerTool !== 'function') return () => {};
  const existing = registrations.get(context);
  if (existing) return existing;

  const controller = new AbortController();
  const unregister = () => {
    if (registrations.get(context) === unregister) registrations.delete(context);
    controller.abort();
  };
  registrations.set(context, unregister);

  for (const tool of portfolioTools) {
    try {
      Promise.resolve(context.registerTool(tool, { signal: controller.signal })).catch(() => {});
    } catch {
      // Ignore registration failures from unsupported or duplicate WebMCP contexts.
    }
  }
  return unregister;
}
