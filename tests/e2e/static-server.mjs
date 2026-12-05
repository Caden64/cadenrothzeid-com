// A minimal static server for the end-to-end tests. It serves portfolio/dist with the same
// routing `astro preview` uses for `trailingSlash: 'never'` and `build.format: 'file'`
// (`/` -> index.html, `/page` -> page.html, `/page/` -> 404, missing -> 404.html with a 404),
// but starts in milliseconds instead of booting Vite and caches served files in memory.
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../../portfolio/dist', import.meta.url)));
const port = Number(process.argv[2] ?? 4322);
const types = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml',
};

const files = new Map();
const routes = new Map();

function file(path) {
  const full = resolve(join(root, path));
  if (full !== root && !full.startsWith(root + sep)) return Promise.resolve(undefined);
  if (!files.has(full)) {
    files.set(
      full,
      stat(full)
        .then(async (info) =>
          info.isFile()
            ? {
                content: await readFile(full),
                type: types[extname(full)] ?? 'application/octet-stream',
              }
            : undefined,
        )
        .catch(() => undefined),
    );
  }
  return files.get(full);
}

async function locate(pathname) {
  if (pathname === '/') return file('index.html');
  if (pathname.endsWith('/')) return;
  return (await file(pathname)) ?? (await file(`${pathname}.html`));
}

async function resolveRoute(pathname) {
  let status = 200;
  let found = await locate(pathname);
  if (!found) {
    status = 404;
    found = await file('404.html');
  }
  const entry = found ? { status, ...found } : { status: 404 };
  if (status === 200 || routes.size < 256) routes.set(pathname, entry);
  return entry;
}

createServer(async (request, response) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  } catch {
    response.writeHead(400).end();
    return;
  }
  const entry = routes.get(pathname) ?? (await resolveRoute(pathname));
  if (!entry.content) {
    response.writeHead(404).end();
    return;
  }
  const headers = {
    'Content-Type': entry.type,
    'Content-Length': entry.content.length,
  };
  if (entry.status === 200 && entry.type !== 'text/html') {
    headers['Cache-Control'] = 'public, max-age=3600';
  }
  response.writeHead(entry.status, headers);
  if (request.method === 'HEAD') response.end();
  else response.end(entry.content);
}).listen(port, '127.0.0.1', () => {
  console.log(`Serving ${root} at http://127.0.0.1:${port}`);
});
