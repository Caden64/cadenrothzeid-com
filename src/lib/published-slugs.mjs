const unquote = (value) => value.trim().replace(/^['"]|['"]$/g, '');

function field(front, name) {
  return front.match(new RegExp(`^${name}:[ \\t]*(.*)$`, 'm'))?.[1]?.trim() ?? '';
}

export function projectIdentity(markdown) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown)?.[1] ?? '';
  const inline = field(front, 'aliases');
  let aliases = [];
  if (inline.startsWith('[')) {
    aliases = inline
      .replace(/^\[|\]$/g, '')
      .split(',')
      .map(unquote)
      .filter(Boolean);
  } else {
    const block = front.match(/^aliases:[ \t]*\n((?:[ \t]+-[ \t]+.*\n?)*)/m)?.[1] ?? '';
    aliases = [...block.matchAll(/^[ \t]+-[ \t]+(.*)$/gm)].map((match) => unquote(match[1]));
  }
  return { slug: unquote(field(front, 'slug')), draft: field(front, 'draft') === 'true', aliases };
}

export function publishedSlugGaps(projects, registry) {
  const reachable = new Set();
  const published = [];
  for (const project of projects) {
    if (project.draft || !project.slug) continue;
    published.push(project.slug);
    reachable.add(project.slug);
    for (const alias of project.aliases) reachable.add(alias);
  }
  return {
    missing: registry.filter((slug) => !reachable.has(slug)),
    unregistered: published.filter((slug) => !registry.includes(slug)),
  };
}
