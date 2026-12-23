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

function request(method: string, body?: unknown, token?: string): NextRequest {
  return new NextRequest("https://summaledgerapp.com/api/shares", {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: token ? { Authorization: `Bearer ${token}` } : {},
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
  await pg.exec("delete from share_links");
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
