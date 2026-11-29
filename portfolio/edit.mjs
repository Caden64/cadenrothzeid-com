import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = dirname(fileURLToPath(import.meta.url));
const publicDirectory = await realpath(resolve(directory, 'dist'));
const catalog = resolve(publicDirectory, 'projects.json');
const host = '127.0.0.1';
const port = Number(process.env.PORT ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid PORT.');

const maxBytes = 2 * 1024 * 1024;
const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.avif': 'image/avif', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.pdf': 'application/pdf', '.ico': 'image/x-icon'
};
const etag = data => '"' + createHash('sha256').update(data).digest('hex') + '"';
const fail = (status, message) => Object.assign(new Error(message), { status });

function safeLink(value, localAllowed) {
  if (typeof value !== 'string' || value !== value.trim() || /[\s\\\x00-\x1f\x7f]/u.test(value)) return false;
  if (localAllowed && !/^([a-z][\w+.-]*:|\/\/)/i.test(value)) {
    return !value.split(/[/?#]/).includes('..');
  }
  try {
    const link = new URL(value);
    return ['http:', 'https:'].includes(link.protocol) && !link.username && !link.password;
  } catch {
    return false;
  }
}

function validate(projects) {
  if (!Array.isArray(projects)) throw fail(422, 'Projects must be a list.');
  projects.forEach((p, index) => {
    const invalid = (message) => fail(422, 'Project ' + (index + 1) + ' ' + message);
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw invalid('must be an object.');
    if (typeof p.title !== 'string' || !p.title.trim()) throw invalid('needs a title.');
    if (typeof p.summary !== 'string' || !p.summary.trim()) throw invalid('needs a summary.');
    for (const key of ['role', 'details']) {
      if (p[key] !== undefined && typeof p[key] !== 'string') throw invalid('has invalid ' + key + '.');
    }
    if (p.tags !== undefined && (!Array.isArray(p.tags) || p.tags.some(tag => typeof tag !== 'string' || !tag.trim()))) {
      throw invalid('needs a list of nonempty text tags.');
    }
    if (p.url !== undefined && p.url !== '' && !safeLink(p.url, false)) throw invalid('needs a valid HTTP or HTTPS project URL.');
    if (p.image !== undefined && p.image !== '' && !safeLink(p.image, true)) throw invalid('needs an image URL or a path inside dist.');
  });
}

async function receiveProjects(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw fail(413, 'The project collection is too large.');
    chunks.push(chunk);
  }
  let projects;
  try {
    projects = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw fail(400, 'Request body must be JSON.');
  }
  validate(projects);
  return projects;
}

function writeProjects(projects, version) {
  // Keep the revision check and atomic replacement in one event-loop turn.
  if (etag(readFileSync(catalog)) !== version) {
    throw fail(409, 'Another edit was saved. Copy your changes and reload to use the latest version.');
  }
  const data = JSON.stringify(projects, null, 2) + '\n';
  const temp = catalog + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, data, { flag: 'wx' });
    renameSync(temp, catalog);
  } finally {
    rmSync(temp, { force: true });
  }
  return etag(data);
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  try {
    const authority = host + ':' + server.address().port;
    if (req.headers.host !== authority) throw fail(403, 'Use the local editor address printed in your terminal.');
    const origin = 'http://' + authority;
    const pathname = new URL(req.url, origin).pathname;
    if (pathname === '/api/projects') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (req.method === 'GET') {
        const data = readFileSync(catalog);
        res.setHeader('ETag', etag(data));
        return res.end(data);
      }
      if (req.method !== 'PUT') throw fail(405, 'Unsupported method.');
      if (req.headers.origin !== origin) throw fail(403, 'Save from the local editor.');
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw fail(415, 'Send JSON to save.');
      if (!req.headers['if-match']) throw fail(428, 'Load the collection before saving.');
      const revision = writeProjects(await receiveProjects(req), req.headers['if-match']);
      res.setHeader('ETag', revision);
      return res.end('{}');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw fail(405, 'Unsupported method.');
    let file;
    if (pathname === '/edit' || pathname === '/edit/') {
      file = resolve(directory, 'editor.html');
    } else {
      const decoded = decodeURIComponent(pathname);
      file = await realpath(resolve(publicDirectory, '.' + (decoded === '/' ? '/index.html' : decoded)));
      const rel = relative(publicDirectory, file);
      if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) throw fail(404, 'File not found.');
    }
    const bytes = await readFile(file);
    res.setHeader('Content-Type', mimeTypes[extname(file).toLowerCase()] || 'application/octet-stream');
    res.end(req.method === 'HEAD' ? undefined : bytes);
  } catch (error) {
    const missing = ['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code);
    res.statusCode = error.status || (missing ? 404 : error instanceof URIError ? 400 : 500);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: error.status ? error.message : missing ? 'File not found.' : 'Could not complete this request.' }));
  }
});
server.listen(port, host, () => console.log('Project editor: http://' + host + ':' + server.address().port + '/edit'));
