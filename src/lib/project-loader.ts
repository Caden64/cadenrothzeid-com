import { glob as matchFiles, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { glob, type Loader } from 'astro/loaders';
import { parseFrontmatter } from 'astro/markdown';

const base = './src/content/projects';
const pattern = '**/*.md';
const projectId = (entry: string) => entry.slice(0, -'.md'.length);

export function projectLoader(): Loader {
  const development = glob({ base, pattern, generateId: ({ entry }) => projectId(entry) });

  return {
    name: 'portfolio-projects',
    async load(context) {
      if (context.watcher) return development.load(context);

      const { config, store, parseData, renderMarkdown } = context;
      const root = fileURLToPath(config.root);
      const directory = join(root, base);
      store.clear();

      for await (const entry of matchFiles(pattern, { cwd: directory, withFileTypes: true })) {
        if (entry.isDirectory()) continue;
        const sourcePath = join(entry.parentPath, entry.name);
        const filePath = relative(root, sourcePath).split(sep).join('/');
        const id = projectId(relative(directory, sourcePath).split(sep).join('/'));
        const source = await readFile(sourcePath, 'utf8');
        let markdown;
        try {
          markdown = parseFrontmatter(source);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`${filePath}: ${message}`, { cause: error });
        }
        const data = await parseData({ id, data: markdown.frontmatter, filePath: sourcePath });

        if (data.draft === true) {
          // Keep metadata for slug and related-project validation without loading draft artwork.
          store.set({ id, data, filePath });
          continue;
        }

        const rendered = await renderMarkdown(source, { fileURL: pathToFileURL(sourcePath) });
        store.set({
          id,
          data,
          filePath,
          body: markdown.content.trim(),
          rendered,
          assetImports: rendered.metadata?.imagePaths,
        });
      }
    },
  };
}
