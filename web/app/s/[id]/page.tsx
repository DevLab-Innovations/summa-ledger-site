/**
 * /s/[id] — Accountant Share Viewer
 *
 * Architecture:
 *   - This file is a Next.js 14 Server Component (RSC). It runs on the server
 *     at request time to check that the share exists and hasn't expired.
 *
 *   - The actual expense data is encrypted. Decryption happens ONLY in the
 *     browser via the Web Crypto API, using the AES key from the URL fragment
 *     (#k=...). The fragment is never sent to the server.
 *
 *   - <ShareViewer> is a Client Component (marked "use client") that handles
 *     all interactive behaviour: key extraction, decryption, rendering,
 *     export, and receipt lightbox.
 */

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/src/lib/db";
import { shareLinks } from "@/src/lib/schema";
import ShareViewer from "./ShareViewer";

type Props = {
  params: { id: string };
};

// ---------------------------------------------------------------------------
// generateMetadata — server-side head tags
// ---------------------------------------------------------------------------

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const share = await fetchShareMeta(params.id);

  if (!share) {
    return {
      title: "Share Not Found — Summa Ledger",
    };
  }

  // The label is encrypted with the report, so the server can't put it here.
  const title = "Shared Expenses — Summa Ledger";

  return {
    title,
    description:
      "A secure, read-only expense report shared via Summa Ledger. " +
      "Decrypt and view expenses directly in your browser.",
    openGraph: {
      title,
      description: "View shared expense report from Summa Ledger.",
      siteName: "Summa Ledger",
    },
    robots: {
      // Do not index share pages — they contain encrypted personal data links.
      index: false,
      follow: false,
    },
  };
}

// ---------------------------------------------------------------------------
// Page component (Server Component)
// ---------------------------------------------------------------------------

export default async function SharePage({ params }: Props) {
  const share = await fetchShareMeta(params.id);

  if (!share) {
    notFound();
  }

  const isExpired = new Date(share.expiresAt) < new Date();

  if (isExpired) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
        <div className="max-w-md w-full bg-white rounded-2xl shadow-sm border border-gray-200 p-8 text-center">
          <div className="text-5xl mb-4">🔒</div>
          <h1 className="text-xl font-semibold text-gray-900 mb-2">
            This link has expired
          </h1>
          <p className="text-gray-500 text-sm">
            The person who shared this report has either revoked access or the
            link has passed its expiry date. Ask them to generate a new link.
          </p>
          <p className="mt-6 text-xs text-gray-400">
            Shared via{" "}
            <a
              href={process.env.NEXT_PUBLIC_BASE_URL ?? "https://summaledgerapp.com"}
              className="text-primary-500 hover:underline"
            >
              Summa Ledger
            </a>
          </p>
        </div>
      </main>
    );
  }

  // Pass the share ID and expiry to the client component.
  // The encrypted snapshot itself is fetched by the client via GET /api/shares/[id]
  // so we never hydrate the raw ciphertext into the HTML.
  return (
    <ShareViewer
      shareId={params.id}
      expiresAt={share.expiresAt.toISOString()}
    />
  );
}

// ---------------------------------------------------------------------------
// Data fetching helper
// ---------------------------------------------------------------------------

async function fetchShareMeta(id: string) {
  // Basic ID format guard before hitting the database.
  if (!/^[A-Za-z0-9_-]{8,32}$/.test(id)) {
    return null;
  }

  try {
    const rows = await db
      .select({
        id: shareLinks.id,
        expiresAt: shareLinks.expiresAt,
        revoked: shareLinks.revoked,
      })
      .from(shareLinks)
      .where(eq(shareLinks.id, id))
      .limit(1);

    const row = rows[0];
    if (!row || row.revoked) {
      return null;
    }
    return row;
  } catch (err) {
    console.error(`[SharePage] Failed to fetch share metadata for ${id}:`, err);
    return null;
  }
}
