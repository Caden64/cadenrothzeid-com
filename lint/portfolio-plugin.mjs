// Loads every rule in lint/rules/; each file's name is its rule id (portfolio/<file name>).
import { readdirSync } from 'node:fs';

const directory = new URL('./rules/', import.meta.url);
const files = readdirSync(directory)
  .filter((name) => name.endsWith('.mjs'))
  .sort();
const rules = Object.fromEntries(
  await Promise.all(
    files.map(async (name) => [
      name.slice(0, -'.mjs'.length),
      (await import(new URL(name, directory).href)).default,
    ]),
  ),
);

export default { meta: { name: 'portfolio' }, rules };
