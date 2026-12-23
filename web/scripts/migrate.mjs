/**
 * Applies drizzle/*.sql to the database at DATABASE_URL.
 *
 * Runs before each production build on Vercel (see "vercel-build" in
 * package.json). Preview builds use the same database, so they skip it: an
 * unmerged branch must not change production. Run it by hand with
 * `npm run db:migrate`.
 *
 * Every migration runs every time, so each must be safe to repeat
 * (CREATE ... IF NOT EXISTS).
 */

import { readdir, readFile } from 'node:fs/promises';
import { neon } from '@neondatabase/serverless';

if (process.env.VERCEL && process.env.VERCEL_ENV !== 'production') {
  console.log('[migrate] Skipped: not a production build.');
  process.exit(0);
}
if (!process.env.DATABASE_URL) {
  throw new Error('[migrate] DATABASE_URL is not set.');
}

const sql = neon(process.env.DATABASE_URL);
const folder = new URL('../drizzle/', import.meta.url);
const files = (await readdir(folder)).filter((name) => name.endsWith('.sql')).sort();

for (const file of files) {
  const text = (await readFile(new URL(file, folder), 'utf8')).replace(/--.*$/gm, '');
  // Neon's HTTP driver runs one statement per request.
  for (const statement of text.split(';').map((s) => s.trim()).filter(Boolean)) {
    await sql(statement);
  }
  console.log(`[migrate] ${file} applied`);
}
