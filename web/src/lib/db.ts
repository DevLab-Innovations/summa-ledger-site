/**
 * Neon Postgres client with Drizzle ORM.
 *
 * Uses the @neondatabase/serverless driver which is optimised for Vercel
 * serverless functions (connection pooling via HTTP, no persistent TCP socket).
 */

import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import * as schema from "./schema";

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL environment variable is not set. " +
      "Add it to your .env.local (see .env.example)."
  );
}

// Next.js caches fetch() results, and this driver runs every query through
// fetch(). Without no-store, a revoked or expired share could keep loading.
const sql = neon(process.env.DATABASE_URL, {
  fetchOptions: { cache: "no-store" },
});

export const db = drizzle(sql, { schema });
