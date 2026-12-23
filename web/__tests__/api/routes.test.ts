/**
 * Share link API: create, add receipt photos, open, revoke, expire.
 *
 * Runs the real route handlers and the real migrations against an in-memory
 * Postgres (PGlite).
 */

import { randomBytes } from "crypto";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { NextRequest } from "next/server";
import * as schema from "../../src/lib/schema";
import { MAX_ENCRYPTED_LENGTH } from "../../src/lib/shareRequests";
import { MAX_BYTES_PER_DAY, MAX_LINKS_PER_DAY, networkOf } from "../../src/lib/shareLimits";

const pg = new PGlite();

jest.mock("@/src/lib/db", () => ({
  get db() {
    return mockDb;
  },
}));
// nanoid ships ES modules only, which Jest can't load here.
jest.mock("nanoid", () => ({
  nanoid: (size: number) => randomBytes(size).toString("base64url").slice(0, size),
}));
const mockDb = drizzle(pg as never, { schema });

import { POST as createShare } from "../../app/api/shares/route";
import { GET as getShare, DELETE as revokeShare } from "../../app/api/shares/[id]/route";
import { POST as addReceipt } from "../../app/api/shares/[id]/receipts/route";
import { GET as getReceipt } from "../../app/api/shares/[id]/receipts/[receiptId]/route";
import { GET as deleteExpired } from "../../app/api/cron/delete-expired-shares/route";

const RECEIPT_ID = "abcDEF_-12345678";
const PHOTO = Buffer.from([0xff, 0x00, 0xfb, 0xef, 0xbe, 0x80, 0x0a]);

let ip = "203.0.113.7";

function request(method: string, body?: unknown, token?: string): NextRequest {
  return new NextRequest("https://summaledgerapp.com/api/shares", {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "x-real-ip": ip, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
}

async function create(extra: object = {}) {
  const res = await createShare(
    request("POST", { encryptedSnapshot: "c25hcC1zaG90_-", iv: "aXY", expiresIn: "7d", ...extra })
  );
  expect(res.status).toBe(201);
  return (await res.json()) as { shareId: string; revokeToken: string; expiresAt: string };
}

function upload(shareId: string, token: string, receiptId = RECEIPT_ID, image = PHOTO) {
  // base64url, as the server must accept both alphabets.
  const body = { receiptId, encryptedImage: image.toString("base64url") };
  return addReceipt(request("POST", body, token), { params: { id: shareId } });
}

const open = (id: string) => getShare(request("GET"), { params: { id } });
const openReceipt = (id: string, receiptId = RECEIPT_ID) =>
  getReceipt(request("GET"), { params: { id, receiptId } });
const count = async (table: string) =>
  (await pg.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0].n;

beforeAll(async () => {
  const folder = join(__dirname, "../../drizzle");
  // Twice, because the production build repeats every migration.
  for (let run = 0; run < 2; run++) {
    for (const file of readdirSync(folder).sort()) {
      await pg.exec(readFileSync(join(folder, file), "utf8"));
    }
  }
});

beforeEach(async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  await pg.exec("delete from share_links; delete from share_usage");
  ip = "203.0.113.7";
});

afterAll(() => pg.close());

it("creates a share and returns the encrypted snapshot unchanged", async () => {
  const { shareId, expiresAt } = await create();
  const days = (new Date(expiresAt).getTime() - Date.now()) / 86_400_000;
  expect(days).toBeCloseTo(7, 2);

  const res = await open(shareId);
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({
    encryptedSnapshot: "c25hcC1zaG90_-",
    iv: "aXY",
    expiresAt,
    viewCount: 1,
  });
});

it("never stores readable details, even if a client sends them", async () => {
  await create({ label: "Q1 for Jane CPA", dateRangeStart: "2026-01-01", receiptUrls: { 1: "x" } });
  const { rows } = await pg.query("select * from share_links");
  expect(rows[0]).toMatchObject({ label: null, receipt_urls: null });
  expect(JSON.stringify(rows)).not.toMatch(/Jane|2026-01-01/);
});

it.each([
  ["no snapshot", { encryptedSnapshot: undefined }],
  ["a snapshot that isn't base64", { encryptedSnapshot: "{}" }],
  ["no iv", { iv: "" }],
  ["the old expiresAt field instead of expiresIn", { expiresIn: undefined, expiresAt: "2027" }],
])("rejects a request with %s", async (_name, change) => {
  const body = { encryptedSnapshot: "c25hcA", iv: "aXY", expiresIn: "7d", ...change };
  expect((await createShare(request("POST", body))).status).toBe(400);
});

it("rejects a snapshot over the size limit", async () => {
  const body = { encryptedSnapshot: "a".repeat(MAX_ENCRYPTED_LENGTH + 1), iv: "aXY", expiresIn: "7d" };
  expect((await createShare(request("POST", body))).status).toBe(413);
});

it("stores a receipt photo and returns the same bytes", async () => {
  const { shareId, revokeToken } = await create();
  expect((await upload(shareId, revokeToken)).status).toBe(201);
  // A retry of the same photo succeeds without storing it twice.
  expect((await upload(shareId, revokeToken)).status).toBe(201);
  expect(await count("share_receipts")).toBe(1);

  const res = await openReceipt(shareId);
  expect(res.status).toBe(200);
  expect(Buffer.from(await res.arrayBuffer())).toEqual(PHOTO);
  expect((await openReceipt(shareId, "another-receipt")).status).toBe(404);
});

it("only lets the sharer add photos", async () => {
  const { shareId } = await create();
  expect((await upload(shareId, "wrong-token")).status).toBe(404);
  const noToken = await addReceipt(request("POST", {}), { params: { id: shareId } });
  expect(noToken.status).toBe(401);
  expect(await count("share_receipts")).toBe(0);
});

it("rejects malformed photo uploads and IDs", async () => {
  const { shareId, revokeToken } = await create();
  const send = async (body: unknown, id = shareId) =>
    (await addReceipt(request("POST", body, revokeToken), { params: { id } })).status;
  const encryptedImage = "aW1n";

  expect(await send([])).toBe(400);
  expect(await send({ receiptId: "../../etc", encryptedImage })).toBe(400);
  expect(await send({ receiptId: RECEIPT_ID, encryptedImage: "not base64!" })).toBe(400);
  expect(await send({ receiptId: RECEIPT_ID, encryptedImage }, "bad id")).toBe(400);
  expect(
    await send({ receiptId: RECEIPT_ID, encryptedImage: "a".repeat(MAX_ENCRYPTED_LENGTH + 1) })
  ).toBe(413);
  expect((await open("bad id")).status).toBe(400);
  expect((await openReceipt(shareId, "bad id")).status).toBe(400);
});

it("limits the number of photos per share", async () => {
  const { shareId, revokeToken } = await create();
  await pg.query(
    `insert into share_receipts (share_id, id, data)
     select $1, 'receipt-' || n, '\\x00' from generate_series(1, 300) n`,
    [shareId]
  );
  expect((await upload(shareId, revokeToken)).status).toBe(413);
  // Retrying a photo that is already stored still succeeds.
  expect((await upload(shareId, revokeToken, "receipt-300")).status).toBe(201);
});

it("revoking deletes the share and its photos", async () => {
  const { shareId, revokeToken } = await create();
  await upload(shareId, revokeToken);

  const revoke = (token?: string) =>
    revokeShare(request("DELETE", undefined, token), { params: { id: shareId } });
  expect((await revoke()).status).toBe(401);
  expect((await revoke("wrong-token")).status).toBe(404);
  expect((await open(shareId)).status).toBe(200);

  expect((await revoke(revokeToken)).status).toBe(204);
  expect((await open(shareId)).status).toBe(404);
  expect((await openReceipt(shareId)).status).toBe(404);
  expect(await count("share_links")).toBe(0);
  expect(await count("share_receipts")).toBe(0);
});

it("closes expired shares at once and the daily cleanup deletes them", async () => {
  const active = await create();
  const expired = await create();
  await upload(expired.shareId, expired.revokeToken);
  await pg.query("update share_links set expires_at = now() - interval '1 minute' where id = $1", [
    expired.shareId,
  ]);

  expect((await open(expired.shareId)).status).toBe(404);
  expect((await openReceipt(expired.shareId)).status).toBe(404);
  expect((await upload(expired.shareId, expired.revokeToken, "another-photo")).status).toBe(404);

  expect((await deleteExpired()).status).toBe(200);
  expect(await count("share_receipts")).toBe(0);
  expect(await count("share_links")).toBe(1);
  expect((await open(active.shareId)).status).toBe(200);
});

describe("limits on creating shares", () => {
  const body = { encryptedSnapshot: "c25hcA", iv: "aXY", expiresIn: "7d" };
  const createStatus = async () => (await createShare(request("POST", body))).status;

  it("stops one network after the daily number of links, and no other", async () => {
    const { shareId, revokeToken } = await create();
    await pg.query("update share_usage set links = $1", [MAX_LINKS_PER_DAY - 1]);
    expect(await createStatus()).toBe(201);
    expect(await createStatus()).toBe(429);
    expect(await count("share_links")).toBe(2);

    // Links that exist still open and can be revoked.
    expect((await open(shareId)).status).toBe(200);
    const revoked = await revokeShare(request("DELETE", undefined, revokeToken), {
      params: { id: shareId },
    });
    expect(revoked.status).toBe(204);

    ip = "203.0.113.8";
    expect(await createStatus()).toBe(201);
  });

  it("counts parallel requests", async () => {
    await create();
    await pg.query("update share_usage set links = $1", [MAX_LINKS_PER_DAY - 2]);
    const statuses = await Promise.all(Array.from({ length: 5 }, createStatus));
    expect(statuses.filter((status) => status === 201)).toHaveLength(2);
  });

  it("limits uploaded data per day, including receipt photos", async () => {
    const { shareId, revokeToken } = await create();
    await pg.query("update share_usage set bytes = $1", [MAX_BYTES_PER_DAY - PHOTO.length]);
    expect((await upload(shareId, revokeToken)).status).toBe(201);
    expect((await upload(shareId, revokeToken, "another-photo")).status).toBe(429);
    expect(await count("share_receipts")).toBe(1);
  });

  it("refuses new shares when the database is almost full", async () => {
    process.env.MAX_DATABASE_MB = "1";
    try {
      expect(await createStatus()).toBe(507);
    } finally {
      delete process.env.MAX_DATABASE_MB;
    }
    expect(await createStatus()).toBe(201);
  });

  it("stores no network address, and the daily cleanup clears old counts", async () => {
    await create();
    const { rows } = await pg.query<{ client: string }>("select * from share_usage");
    expect(rows[0].client).toMatch(/^[0-9a-f]{64}$/);

    await deleteExpired();
    expect(await count("share_usage")).toBe(1);
    await pg.exec("update share_usage set created_at = now() - interval '25 hours'");
    await deleteExpired();
    expect(await count("share_usage")).toBe(0);
  });

  it("treats an IPv6 /64 as one network", () => {
    expect(networkOf("2001:db8:0:1::5")).toBe("2001:db8:0:1");
    expect(networkOf("2001:0db8:0000:0001:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:0:1");
    expect(networkOf("2001:db8::1")).toBe("2001:db8:0:0");
    expect(networkOf("::1")).toBe("0:0:0:0");
    expect(networkOf("203.0.113.7")).toBe("203.0.113.7");
  });
});
