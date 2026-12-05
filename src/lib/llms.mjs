import { projectHref, projectMarkdownHref } from './content.mjs';

/**
 * @typedef {ReturnType<import('./content.mjs').normalizeProfile>} NormalizedProfile
 * @typedef {import('./content.mjs').NormalizedProject} NormalizedProject
 */

/** @param {string} value */
export function markdownText(value) {
  return value.replace(/\s+/g, ' ').replace(/[\\`*_{}\[\]()<>!#]/g, '\\$&');
}

/**
 * @param {string} path
 * @param {URL | string} site
 */
function resolveUrl(path, site) {
  return new URL(path, site).href;
}

/** @param {string} address */
function mailtoUrl(address) {
  return `mailto:${encodeURIComponent(address).replace('%40', '@')}`;
}

/** @param {string} value */
function singleLine(value) {
  return value.replace(/\s+/g, ' ').trim();
}

/** @param {string} value */
function sentence(value) {
  return /[.!?]$/.test(value) ? value : `${value}.`;
}

/** @param {NormalizedProfile} profile */
function profileOverviewLines(profile) {
  const lines = [`# ${markdownText(profile.name)}`, ''];
  if (profile.intro) lines.push(`> ${markdownText(profile.intro)}`, '');

  const facts = [];
  if (profile.focus) facts.push(`Focus: ${sentence(markdownText(profile.focus))}`);
  if (profile.stack.length) {
    facts.push(`Stack: ${sentence(profile.stack.map(markdownText).join(', '))}`);
  }
  if (facts.length) lines.push(facts.join(' '), '');

  for (const [label, value] of [
    ['About', profile.about],
    ['Now', profile.now],
    ['Availability', profile.availability],
  ]) {
    if (value) lines.push(`${label}: ${markdownText(value)}`, '');
  }

  return lines;
}

/**
 * @param {NormalizedProfile} profile
 * @param {URL | string} site
 */
function contactLinkLines(profile, site) {
  const links = [];
  if (profile.github) {
    links.push(`- [GitHub](${profile.github}): Source code and repositories`);
  }
  if (profile.linkedin) {
    links.push(`- [LinkedIn](${profile.linkedin}): Professional profile`);
  }
  if (profile.resume) {
    links.push(`- [Resume](${resolveUrl(profile.resume, site)}): Downloadable resume`);
  }
  if (profile.email) {
    links.push(`- [Email](${mailtoUrl(profile.email)}): ${markdownText(profile.email)}`);
  }
  return links;
}

/**
 * @param {NormalizedProject} project
 * @param {URL | string} site
 */
export function formatProjectMarkdown(project, site) {
  const lines = [`# ${markdownText(project.title)}`, ''];
  if (project.summary) lines.push(`> ${markdownText(project.summary)}`, '');

  const metadata = [`- URL: ${resolveUrl(projectHref(project.slug), site)}`];
  if (project.role) metadata.push(`- Role: ${markdownText(project.role)}`);
  if (project.status) metadata.push(`- Status: ${markdownText(project.status)}`);
  if (project.date) metadata.push(`- Published: ${project.date}`);
  if (project.updated) metadata.push(`- Updated: ${project.updated}`);
  if (project.tags.length) {
    metadata.push(`- Tags: ${project.tags.map(markdownText).join(', ')}`);
  }
  if (project.demo) metadata.push(`- Live demo: ${project.demo}`);
  if (project.repo) metadata.push(`- Repository: ${project.repo}`);
  if (project.url && project.url !== project.repo && project.url !== project.demo) {
    metadata.push(`- Project URL: ${project.url}`);
  }
  lines.push(...metadata, '');

  if (project.star) {
    lines.push(
      '## STAR Summary',
      '',
      `- **Situation:** ${singleLine(project.star.situation)}`,
      `- **Task:** ${singleLine(project.star.task)}`,
      `- **Action:** ${singleLine(project.star.action)}`,
      `- **Result:** ${singleLine(project.star.result)}`,
      '',
    );
  }

  const body = (
    Array.isArray(project.details) ? project.details.join('\n\n') : String(project.details || '')
  )
    .replace(/\r\n?/g, '\n')
    .trim();
  if (body) lines.push(body, '');

  return lines.join('\n');
}

/**
 * @param {{ profile: NormalizedProfile, projects: NormalizedProject[], site: URL | string }} input
 */
export function formatLlmsTxt({ profile, projects, site }) {
  const published = projects.filter((project) => !project.draft);
  const lines = [...profileOverviewLines(profile)];

  if (published.length) {
    lines.push('## Projects', '');
    for (const project of published) {
      const mdUrl = resolveUrl(projectMarkdownHref(project.slug), site);
      const htmlUrl = resolveUrl(projectHref(project.slug), site);
      const summary = sentence(markdownText(project.summary));
      lines.push(`- [${markdownText(project.title)}](${mdUrl}): ${summary} HTML: ${htmlUrl}`);
    }
    lines.push('');
  }

  lines.push(
    '## Machine-Readable Endpoints',
    '',
    `- [Full Portfolio Markdown](${resolveUrl('/llms-full.txt', site)}): Complete plain-text export of the profile and all published project write-ups`,
    `- [Projects JSON](${resolveUrl('/projects.json', site)}): Structured JSON catalog of published projects, metadata, STAR summaries, and Markdown bodies`,
    `- [Profile JSON](${resolveUrl('/profile.json', site)}): Structured JSON profile metadata and contact links`,
    `- [RSS Feed](${resolveUrl('/rss.xml', site)}): RSS 2.0 feed of published project posts`,
    `- [XML Sitemap](${resolveUrl('/sitemap.xml', site)}): Sitemap of public HTML pages`,
    '',
  );

  const contacts = contactLinkLines(profile, site);
  if (contacts.length) {
    lines.push('## Contact', '', ...contacts, '');
  }

  lines.push(
    '## Optional',
    '',
    `- [Portfolio](${resolveUrl('/', site)}): Main portfolio homepage (HTML)`,
    `- [Privacy](${resolveUrl('/privacy', site)}): Analytics and privacy notice`,
  );
  if (profile.email) {
    lines.push(
      `- [Security](${resolveUrl('/.well-known/security.txt', site)}): Security contact information (RFC 9116)`,
    );
  }
  lines.push('');

  return lines.join('\n');
}

/**
 * @param {{ profile: NormalizedProfile, projects: NormalizedProject[], site: URL | string }} input
 */
export function formatLlmsFullTxt({ profile, projects, site }) {
  const published = projects.filter((project) => !project.draft);
  const lines = [...profileOverviewLines(profile)];

  const contacts = contactLinkLines(profile, site);
  if (contacts.length) {
    lines.push('## Contact', '', ...contacts, '');
  }

  lines.push(
    '## Machine-Readable Endpoints',
    '',
    `- [LLMs Index](${resolveUrl('/llms.txt', site)}): Concise index of portfolio pages and endpoints`,
    `- [Projects JSON](${resolveUrl('/projects.json', site)}): Structured JSON catalog of published projects, metadata, STAR summaries, and Markdown bodies`,
    `- [Profile JSON](${resolveUrl('/profile.json', site)}): Structured JSON profile metadata and contact links`,
    `- [RSS Feed](${resolveUrl('/rss.xml', site)}): RSS 2.0 feed of published project posts`,
    `- [XML Sitemap](${resolveUrl('/sitemap.xml', site)}): Sitemap of public HTML pages`,
    '',
  );

  for (const project of published) {
    lines.push('---', '', formatProjectMarkdown(project, site).trimEnd(), '');
  }

  return lines.join('\n');
}
