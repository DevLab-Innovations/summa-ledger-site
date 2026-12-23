/**
 * Browser-side decryption for share links (Web Crypto).
 *
 * The key comes from the URL fragment and never leaves the browser. Anything
 * encrypted by the iOS app is AES-256-GCM: ciphertext || 16-byte tag.
 */

import type { ShareReceipt, ShareSnapshot } from '../types/share';

/** Image types a receipt can have. Anything else is not shown. */
const IMAGE_TYPES = ['image/jpeg', 'image/webp', 'image/png', 'image/heic'];

export async function importShareKey(keyB64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', base64ToBytes(keyB64), { name: 'AES-GCM' }, false, [
    'decrypt',
  ]);
}

export async function decryptSnapshot(
  key: CryptoKey,
  encryptedSnapshot: string,
  iv: string
): Promise<ShareSnapshot> {
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(iv) },
    key,
    base64ToBytes(encryptedSnapshot)
  );
  return JSON.parse(new TextDecoder().decode(plaintext)) as ShareSnapshot;
}

export async function decryptReceipt(
  key: CryptoKey,
  receipt: ShareReceipt,
  ciphertext: ArrayBuffer
): Promise<Blob> {
  if (!IMAGE_TYPES.includes(receipt.mimeType)) {
    throw new Error(`Unsupported receipt type: ${receipt.mimeType}`);
  }
  const image = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(receipt.iv) },
    key,
    ciphertext
  );
  return new Blob([image], { type: receipt.mimeType });
}

/** Decodes base64 or base64url, with or without padding. */
export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
