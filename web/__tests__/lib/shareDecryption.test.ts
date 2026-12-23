import { createCipheriv, randomBytes } from "crypto";
import {
  base64ToBytes,
  decryptReceipt,
  decryptSnapshot,
  importShareKey,
} from "../../src/lib/shareDecryption";

const rawKey = randomBytes(32);
const iv = randomBytes(12);

/** Encrypts like the iOS app: ciphertext followed by the 16-byte tag. */
function encrypt(data: Buffer): Buffer {
  const cipher = createCipheriv("aes-256-gcm", rawKey, iv);
  return Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
}

it("decrypts a snapshot", async () => {
  const key = await importShareKey(rawKey.toString("base64url"));
  const encrypted = encrypt(Buffer.from(JSON.stringify({ label: "Café – Q1" })));
  const snapshot = await decryptSnapshot(
    key,
    encrypted.toString("base64url"),
    iv.toString("base64url")
  );
  expect(snapshot.label).toBe("Café – Q1");
});

it("fails with the wrong key", async () => {
  const wrongKey = await importShareKey(randomBytes(32).toString("base64url"));
  const encrypted = encrypt(Buffer.from("{}")).toString("base64");
  await expect(decryptSnapshot(wrongKey, encrypted, iv.toString("base64"))).rejects.toThrow();
});

it("decrypts a receipt photo and refuses anything that isn't an image", async () => {
  const key = await importShareKey(rawKey.toString("base64url"));
  const photo = Buffer.from([0xff, 0xd8, 0x00]);
  const ciphertext = new Uint8Array(encrypt(photo)).buffer;
  const receipt = { id: "receipt-1", iv: iv.toString("base64url"), mimeType: "image/webp" };

  const blob = await decryptReceipt(key, receipt, ciphertext);
  expect(blob.type).toBe("image/webp");
  expect(Buffer.from(await blob.arrayBuffer())).toEqual(photo);
  await expect(
    decryptReceipt(key, { ...receipt, mimeType: "text/html" }, ciphertext)
  ).rejects.toThrow("Unsupported");
});

it("decodes base64 and base64url, with and without padding", () => {
  for (const text of ["-_8=", "-_8", "+/8="]) {
    expect(Array.from(base64ToBytes(text))).toEqual([0xfb, 0xff]);
  }
});
