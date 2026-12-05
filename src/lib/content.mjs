const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const urlScheme = /^[a-z][a-z0-9+.-]*:/i;
const unsafeUrlCharacter = /[\s\\\u0000-\u001f\u007f]/u;
const hasText = (value) => typeof value === 'string' && Boolean(value.trim());
const text = (value) => (typeof value === 'string' ? value.trim() : '');
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/** @param {unknown} value @returns {string[]} */
const list = (value) => (Array.isArray(value) ? [...new Set(value.map(text).filter(Boolean))] : []);

/**
 * @typedef {{image: string, alt: string, caption?: string, width?: number, height?: number}} GalleryImage
 * @typedef {{situation: string, task: string, action: string, result: string}} StarSummary
 * @typedef {{
 *  slug: string, originalIndex: number, title: string, summary: string,
 *  star?: StarSummary,
 *  details: string | string[], role: string, status: string, date: string, updated: string,
 *  featured: boolean, draft: boolean, tags: string[], aliases: string[], related: string[],
 *  url: string | null, repo: string | null, demo: string | null,
 *  image: string | null, imageAlt: string, imageWidth?: number, imageHeight?: number, gallery: GalleryImage[],
 * }} NormalizedProject
 */

export function isSlug(value) {
  return typeof value === 'string' && value.length <= 100 && slugPattern.test(value);
}

export function slugify(value, fallbackIndex = 0) {
  return (
    String(value ?? '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/\p{Mark}/gu, '')
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 95)
      .replace(/^-|-$/g, '') || `item-${fallbackIndex + 1}`
  );
}

export function externalHref(value, assumeHttps = false) {
  let href = text(value);
  if (!href || unsafeUrlCharacter.test(href)) return null;
  if (assumeHttps && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#].*)?$/i.test(href))
    href = `https://${href}`;
  if (!/^https?:\/\//i.test(href)) return null;
  try {
    const url = new URL(href);
    return url.username || url.password ? null : url.href;
  } catch {
    return null;
  }
}

export function publicPath(value) {
  const href = text(value);
  if (!href || unsafeUrlCharacter.test(href) || href.startsWith('//') || urlScheme.test(href))
    return null;
  const pathname = href.split(/[?#]/, 1)[0];
  if (!pathname) return null;
  try {
    for (const segment of pathname.split('/')) {
      const decoded = decodeURIComponent(segment);
      if (decoded === '..' || /[\\/\u0000-\u001f\u007f]/u.test(decoded)) return null;
    }
    const url = new URL(href.replace(/^\.\//, ''), 'https://portfolio.invalid');
    if (url.origin !== 'https://portfolio.invalid' || url.pathname.startsWith('//')) return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

export function imageHref(value) {
  return externalHref(value) ?? publicPath(value);
}

export function emailAddress(value) {
  const address = text(value).replace(/^mailto:/i, '');
  return /^[^\s<>@?#%:]+@[^\s<>@?#%:]+\.[^\s<>@?#%:]+$/u.test(address) ? address : null;
}

export function sanitizeHref(value) {
  const href = text(value);
  if (!href || unsafeUrlCharacter.test(href)) return null;
  if (href.startsWith('#')) return href;
  if (/^mailto:/i.test(href)) {
    const address = emailAddress(href);
    return address ? `mailto:${address}` : null;
  }
  return externalHref(href) ?? publicPath(href);
}

export function projectHref(slug) {
  return `/projects/${encodeURIComponent(slug)}`;
}

export function projectMarkdownHref(slug) {
  return `/projects/${encodeURIComponent(slug)}.md`;
}

function sourceProjects(raw) {
  return Array.isArray(raw) ? raw : isRecord(raw) ? raw.projects : undefined;
}

export function projectSlugs(raw) {
  const projects = sourceProjects(raw);
  const used = new Set(
    projects.flatMap((project) => [project?.slug, ...list(project?.aliases)]).filter(isSlug),
  );
  return projects.map((project, index) => {
    if (isSlug(project?.slug)) return project.slug;
    const base = slugify(project?.title, index);
    let slug = base;
    let suffix = index + 1;
    while (used.has(slug)) slug = `${base}-${suffix++}`;
    used.add(slug);
    return slug;
  });
}

export function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(value)) return false;
  const [year, month = '01', day = '01'] = value.split('-');
  if (year === '0000') return false;
  const iso = `${year}-${month}-${day}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(iso);
}

function validateFields(item, keys, label) {
  for (const key of keys) {
    if (item[key] !== undefined && typeof item[key] !== 'string')
      throw new Error(`${label} has invalid ${key} text.`);
  }
}

function validateLinks(item, keys, parser, label) {
  for (const key of keys) {
    const value = item[key];
    if (value !== undefined && (typeof value !== 'string' || (value && !parser(value)))) {
      throw new Error(`${label} has an invalid ${key} link.`);
    }
  }
}

function validateDimensions(width, height, label) {
  if (width === undefined && height === undefined) return;
  if (![width, height].every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw new Error(`${label} needs positive integer width and height.`);
  }
}

function validateList(value, predicate, label) {
  if (value !== undefined && (!Array.isArray(value) || !value.every(predicate))) {
    throw new Error(`${label} needs a list of valid entries.`);
  }
}

export function validateProjects(raw) {
  const projects = sourceProjects(raw);
  if (!Array.isArray(projects)) throw new Error('Projects must be a list.');
  const used = new Set();
  projects.forEach((project, index) => {
    const label = `Project ${index + 1}`;
    if (!isRecord(project)) throw new Error(`${label} must be an object.`);
    if (!hasText(project.title)) throw new Error(`${label} needs a title.`);
    if (!hasText(project.summary)) throw new Error(`${label} needs a summary.`);
    if (project.star !== undefined) {
      if (!isRecord(project.star)) throw new Error(`${label} star summary must be an object.`);
      const starKeys = ['situation', 'task', 'action', 'result'];
      for (const key of Object.keys(project.star)) {
        if (!starKeys.includes(key))
          throw new Error(`${label} star summary has unexpected field ${key}.`);
      }
      for (const key of starKeys) {
        if (!hasText(project.star[key]))
          throw new Error(`${label} star summary needs ${key} text.`);
      }
    }
    validateFields(project, ['role', 'status', 'imageAlt'], label);
    validateList(project.tags, hasText, `${label} tags`);
    validateList(project.aliases, isSlug, `${label} aliases`);
    validateList(project.related, isSlug, `${label} related projects`);
    if (project.slug !== undefined && !isSlug(project.slug))
      throw new Error(`${label} needs a lowercase slug separated with hyphens.`);
    for (const slug of [project.slug, ...(project.aliases ?? [])].filter(Boolean)) {
      if (used.has(slug)) throw new Error(`${label} uses a duplicate slug or alias: ${slug}.`);
      used.add(slug);
    }
    if (
      project.details !== undefined &&
      typeof project.details !== 'string' &&
      !(
        Array.isArray(project.details) &&
        project.details.every((value) => typeof value === 'string')
      )
    ) {
      throw new Error(`${label} needs post text or a list of text items.`);
    }
    for (const key of ['featured', 'draft']) {
      if (project[key] !== undefined && typeof project[key] !== 'boolean')
        throw new Error(`${label} has an invalid ${key} setting.`);
    }
    for (const key of ['date', 'updated']) {
      if (project[key] !== undefined && project[key] !== '' && !isDate(project[key]))
        throw new Error(`${label} needs a valid ${key} in YYYY, YYYY-MM, or YYYY-MM-DD format.`);
    }
    validateLinks(
      project,
      ['url', 'repoUrl', 'demoUrl', 'repo', 'demo'],
      (value) => externalHref(value),
      label,
    );
    validateLinks(project, ['image'], imageHref, label);
    validateDimensions(project.imageWidth, project.imageHeight, `${label} cover image`);
    validateList(
      project.gallery,
      (item) =>
        typeof item === 'string'
          ? Boolean(imageHref(item))
          : isRecord(item) && Boolean(imageHref(item.image)),
      `${label} gallery`,
    );
    for (const item of project.gallery ?? []) {
      if (!isRecord(item)) continue;
      validateFields(item, ['alt', 'caption'], `${label} gallery image`);
      validateDimensions(item.width, item.height, `${label} gallery image`);
    }
  });
  return raw;
}

export function validateProfile(profile) {
  if (!isRecord(profile)) throw new Error('Profile must be an object.');
  validateFields(profile, ['name', 'intro', 'focus', 'about', 'now', 'availability'], 'Profile');
  validateList(profile.stack, hasText, 'Profile stack');
  validateLinks(profile, ['email'], emailAddress, 'Profile');
  validateLinks(profile, ['github', 'linkedin'], (value) => externalHref(value, true), 'Profile');
  validateLinks(profile, ['resume'], imageHref, 'Profile');
  return profile;
}

export function normalizeProfile(raw) {
  const profile = validateProfile(raw);
  return {
    name: text(profile.name) || 'Caden Rothzeid',
    intro: text(profile.intro),
    focus: text(profile.focus),
    stack: list(profile.stack),
    about: text(profile.about),
    now: text(profile.now),
    availability: text(profile.availability),
    email: emailAddress(profile.email),
    github: externalHref(profile.github, true),
    linkedin: externalHref(profile.linkedin, true),
    resume: imageHref(profile.resume),
  };
}

/** @returns {NormalizedProject[]} */
export function normalizeProjects(raw) {
  const projects = sourceProjects(validateProjects(raw));
  const slugs = projectSlugs(projects);
  return projects.map((project, originalIndex) => {
    const image = imageHref(project.image);
    const url = externalHref(project.url);
    const repo =
      externalHref(project.repoUrl || project.repo) ??
      (url && /^(www\.)?github\.com$/.test(new URL(url).hostname) ? url : null);
    return {
      slug: slugs[originalIndex],
      originalIndex,
      title: text(project.title),
      summary: text(project.summary),
      star: isRecord(project.star)
        ? {
            situation: text(project.star.situation),
            task: text(project.star.task),
            action: text(project.star.action),
            result: text(project.star.result),
          }
        : undefined,
      details: Array.isArray(project.details)
        ? project.details.map(text).filter(Boolean)
        : text(project.details),
      role: text(project.role),
      status: text(project.status),
      date: text(project.date),
      updated: text(project.updated),
      featured: project.featured === true,
      draft: project.draft === true,
      tags: list(project.tags),
      aliases: list(project.aliases),
      related: list(project.related),
      url,
      repo,
      demo: externalHref(project.demoUrl || project.demo),
      image,
      imageAlt: text(project.imageAlt),
      imageWidth: project.imageWidth,
      imageHeight: project.imageHeight,
      gallery: (project.gallery ?? []).map((item) =>
        typeof item === 'string'
          ? { image: imageHref(item), alt: '' }
          : {
              image: imageHref(item.image),
              alt: text(item.alt),
              caption: text(item.caption),
              width: item.width,
              height: item.height,
            },
      ),
    };
  });
}
