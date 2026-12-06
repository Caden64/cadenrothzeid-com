import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeProfile, normalizeProjects, projectMarkdownHref } from '../src/lib/content.mjs';
import { formatLlmsFullTxt, formatLlmsTxt, formatProjectMarkdown } from '../src/lib/llms.mjs';

const site = new URL('https://caden.rothzeid.com');

test('projectMarkdownHref builds encoded markdown paths', () => {
  assert.equal(projectMarkdownHref('hnh-microlab'), '/projects/hnh-microlab.md');
  assert.equal(projectMarkdownHref('def-con-34-nixos'), '/projects/def-con-34-nixos.md');
});

test('formatLlmsTxt follows llmstxt.org structure with endpoints, profile links, and .md project links', () => {
  const profile = normalizeProfile({
    name: 'Caden Rothzeid',
    intro: 'Systems and security developer.',
    focus: 'Cybersecurity & systems',
    stack: ['Rust', 'Go', 'Python'],
    about: 'Builds reproducible tools.',
    now: 'Working on labs.',
    availability: 'Open to inquiries.',
    github: 'https://github.com/Caden64',
    linkedin: 'https://www.linkedin.com/in/caden-example',
    resume: '/resume.pdf',
    email: 'contact@cadenrothzeid.com',
  });
  const projects = normalizeProjects([
    {
      slug: 'alpha-tool',
      title: 'Alpha [Tool]',
      summary: 'A fast CLI without trailing punctuation',
      tags: ['Rust'],
      details: '## Details\n\nAlpha body.',
    },
    {
      slug: 'secret-draft',
      title: 'Secret Draft',
      summary: 'Should never appear.',
      draft: true,
      details: 'Draft body.',
    },
  ]);

  const output = formatLlmsTxt({ profile, projects, site });

  assert.match(output, /^# Caden Rothzeid\n\n> Systems and security developer\.\n\n/);
  assert.ok(output.includes('Focus: Cybersecurity & systems. Stack: Rust, Go, Python.'));
  assert.ok(output.includes('About: Builds reproducible tools.'));
  assert.ok(output.includes('Now: Working on labs.'));
  assert.ok(output.includes('Availability: Open to inquiries.'));
  assert.ok(
    output.includes(
      '- [Alpha \\[Tool\\]](https://caden.rothzeid.com/projects/alpha-tool.md): A fast CLI without trailing punctuation. HTML: https://caden.rothzeid.com/projects/alpha-tool',
    ),
  );
  assert.ok(
    output.includes('- [Full Portfolio Markdown](https://caden.rothzeid.com/llms-full.txt):'),
  );
  assert.ok(output.includes('- [Projects JSON](https://caden.rothzeid.com/projects.json):'));
  assert.ok(output.includes('- [Profile JSON](https://caden.rothzeid.com/profile.json):'));
  assert.ok(output.includes('- [RSS Feed](https://caden.rothzeid.com/rss.xml):'));
  assert.ok(output.includes('- [XML Sitemap](https://caden.rothzeid.com/sitemap.xml):'));
  assert.ok(output.includes('- [GitHub](https://github.com/Caden64):'));
  assert.ok(output.includes('- [LinkedIn](https://www.linkedin.com/in/caden-example):'));
  assert.ok(output.includes('- [Resume](https://caden.rothzeid.com/resume.pdf):'));
  assert.ok(
    output.includes('- [Email](mailto:contact@cadenrothzeid.com): contact@cadenrothzeid.com'),
  );
  assert.ok(output.includes('- [Portfolio](https://caden.rothzeid.com/):'));
  assert.ok(output.includes('- [Privacy](https://caden.rothzeid.com/privacy):'));
  assert.ok(output.includes('- [Security](https://caden.rothzeid.com/.well-known/security.txt):'));
  assert.ok(!output.includes('secret-draft'));
  assert.ok(!output.includes('Secret Draft'));
  assert.ok(output.endsWith('\n'));
});

test('formatLlmsTxt omits empty optional sections when profile contact and projects are absent', () => {
  const profile = normalizeProfile({ name: 'Minimal Portfolio' });
  const output = formatLlmsTxt({ profile, projects: [], site });

  assert.match(output, /^# Minimal Portfolio\n\n## Machine-Readable Endpoints\n/);
  assert.ok(!output.includes('## Projects'));
  assert.ok(!output.includes('## Contact'));
  assert.ok(!output.includes('security.txt'));
  assert.ok(output.includes('## Optional'));
});

test('formatProjectMarkdown outputs title, metadata, STAR summary, and normalized markdown body', () => {
  const [project] = normalizeProjects([
    {
      slug: 'sample-project',
      title: 'Sample Project',
      summary: 'Concise summary.',
      role: 'Author',
      status: 'Active',
      date: '2026-01-15',
      updated: '2026-02-01',
      tags: ['Rust', 'Linux'],
      demoUrl: 'https://demo.example.com',
      repoUrl: 'https://github.com/Caden64/sample',
      url: 'https://sample.example.com',
      star: {
        situation: 'Needed a sandbox.',
        task: 'Build it reproducibly.',
        action: 'Automated with declarative configs (Nix + Ansible).',
        result: 'Ran cleanly in production.',
      },
      details: '## Overview\r\n\r\nFirst paragraph.\r\n\r\n- Item one\r\n- Item two\r\n',
    },
  ]);

  const markdown = formatProjectMarkdown(project, site);

  assert.equal(
    markdown,
    [
      '# Sample Project',
      '',
      '> Concise summary.',
      '',
      '- URL: https://caden.rothzeid.com/projects/sample-project',
      '- Role: Author',
      '- Status: Active',
      '- Published: 2026-01-15',
      '- Updated: 2026-02-01',
      '- Tags: Rust, Linux',
      '- Live demo: https://demo.example.com/',
      '- Repository: https://github.com/Caden64/sample',
      '- Project URL: https://sample.example.com/',
      '',
      '## STAR Summary',
      '',
      '- **Situation:** Needed a sandbox.',
      '- **Task:** Build it reproducibly.',
      '- **Action:** Automated with declarative configs (Nix + Ansible).',
      '- **Result:** Ran cleanly in production.',
      '',
      '## Overview',
      '',
      'First paragraph.',
      '',
      '- Item one',
      '- Item two',
      '',
    ].join('\n'),
  );
  assert.ok(!markdown.includes('\r'));
});

test('formatProjectMarkdown avoids duplicating URL when project url matches repo', () => {
  const [project] = normalizeProjects([
    {
      slug: 'repo-only',
      title: 'Repo Only',
      summary: 'Only has a GitHub URL.',
      url: 'https://github.com/Caden64/repo-only',
      details: 'Body text.',
    },
  ]);

  const markdown = formatProjectMarkdown(project, site);
  assert.ok(markdown.includes('- Repository: https://github.com/Caden64/repo-only'));
  assert.ok(!markdown.includes('- Project URL:'));
  assert.ok(!markdown.includes('## STAR Summary'));
});

test('formatLlmsFullTxt concatenates published projects and omits drafts', () => {
  const profile = normalizeProfile({
    name: 'Caden Rothzeid',
    intro: 'Developer.',
    github: 'https://github.com/Caden64',
    email: 'contact@cadenrothzeid.com',
  });
  const projects = normalizeProjects([
    {
      slug: 'first',
      title: 'First Project',
      summary: 'First summary.',
      details: '## First section\n\nFirst body.',
    },
    {
      slug: 'draft-one',
      title: 'Draft One',
      summary: 'Hidden.',
      draft: true,
      details: 'Hidden body.',
    },
    {
      slug: 'second',
      title: 'Second Project',
      summary: 'Second summary.',
      details: '## Second section\n\nSecond body.',
    },
  ]);

  const output = formatLlmsFullTxt({ profile, projects, site });

  assert.match(output, /^# Caden Rothzeid\n\n> Developer\.\n/);
  assert.ok(output.includes('- [LLMs Index](https://caden.rothzeid.com/llms.txt):'));
  assert.ok(output.includes('---\n\n# First Project\n'));
  assert.ok(output.includes('## First section\n\nFirst body.'));
  assert.ok(output.includes('---\n\n# Second Project\n'));
  assert.ok(output.includes('## Second section\n\nSecond body.'));
  assert.ok(!output.includes('Draft One'));
  assert.ok(!output.includes('Hidden body.'));
  assert.ok(output.endsWith('\n'));
});
