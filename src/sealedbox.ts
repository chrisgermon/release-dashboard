// libsodium crypto_box_seal, which GitHub requires for Actions secrets
// (https://docs.github.com/rest/guides/encrypting-secrets-for-the-rest-api).
// Node has X25519 but not XSalsa20-Poly1305 or BLAKE2b with a 24 byte output,
// so those are written out here to keep the dashboard free of runtime
// dependencies. Checked against PyNaCl's SealedBox in test/sealedbox.test.ts.
import { createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, type KeyObject } from "node:crypto";

const SIGMA = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]; // "expand 32-byte k"

const rotl = (x: number, n: number) => (x << n) | (x >>> (32 - n));

function le32(b: Uint8Array, i: number): number {
  return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
}

function salsaRounds(x: Uint32Array): void {
  for (let i = 0; i < 20; i += 2) {
    x[4] ^= rotl(x[0] + x[12], 7); x[8] ^= rotl(x[4] + x[0], 9); x[12] ^= rotl(x[8] + x[4], 13); x[0] ^= rotl(x[12] + x[8], 18);
    x[9] ^= rotl(x[5] + x[1], 7); x[13] ^= rotl(x[9] + x[5], 9); x[1] ^= rotl(x[13] + x[9], 13); x[5] ^= rotl(x[1] + x[13], 18);
    x[14] ^= rotl(x[10] + x[6], 7); x[2] ^= rotl(x[14] + x[10], 9); x[6] ^= rotl(x[2] + x[14], 13); x[10] ^= rotl(x[6] + x[2], 18);
    x[3] ^= rotl(x[15] + x[11], 7); x[7] ^= rotl(x[3] + x[15], 9); x[11] ^= rotl(x[7] + x[3], 13); x[15] ^= rotl(x[11] + x[7], 18);
    x[1] ^= rotl(x[0] + x[3], 7); x[2] ^= rotl(x[1] + x[0], 9); x[3] ^= rotl(x[2] + x[1], 13); x[0] ^= rotl(x[3] + x[2], 18);
    x[6] ^= rotl(x[5] + x[4], 7); x[7] ^= rotl(x[6] + x[5], 9); x[4] ^= rotl(x[7] + x[6], 13); x[5] ^= rotl(x[4] + x[7], 18);
    x[11] ^= rotl(x[10] + x[9], 7); x[8] ^= rotl(x[11] + x[10], 9); x[9] ^= rotl(x[8] + x[11], 13); x[10] ^= rotl(x[9] + x[8], 18);
    x[12] ^= rotl(x[15] + x[14], 7); x[13] ^= rotl(x[12] + x[15], 9); x[14] ^= rotl(x[13] + x[12], 13); x[15] ^= rotl(x[14] + x[13], 18);
  }
}

/** Salsa20 input block: constants, 32 byte key, 16 byte input (nonce + counter). */
function block(key: Uint8Array, input: Uint8Array): Uint32Array {
  const s = new Uint32Array(16);
  s[0] = SIGMA[0]; s[5] = SIGMA[1]; s[10] = SIGMA[2]; s[15] = SIGMA[3];
  for (let i = 0; i < 4; i++) {
    s[1 + i] = le32(key, i * 4);
    s[11 + i] = le32(key, 16 + i * 4);
    s[6 + i] = le32(input, i * 4);
  }
  return s;
}

export function hsalsa20(key: Uint8Array, input16: Uint8Array): Uint8Array {
  const x = block(key, input16);
  salsaRounds(x);
  const out = new Uint8Array(32);
  const view = new DataView(out.buffer);
  [0, 5, 10, 15, 6, 7, 8, 9].forEach((w, i) => view.setUint32(i * 4, x[w], true));
  return out;
}

function xsalsa20Stream(key: Uint8Array, nonce: Uint8Array, length: number): Uint8Array {
  const subkey = hsalsa20(key, nonce.subarray(0, 16));
  const out = new Uint8Array(length);
  const input = new Uint8Array(16);
  input.set(nonce.subarray(16, 24), 0);
  for (let offset = 0, counter = 0; offset < length; offset += 64, counter++) {
    new DataView(input.buffer).setUint32(8, counter, true); // 64-bit counter; high word stays 0
    const s = block(subkey, input);
    const x = s.slice();
    salsaRounds(x);
    const bytes = new Uint8Array(64);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < 16; i++) view.setUint32(i * 4, (x[i] + s[i]) >>> 0, true);
    out.set(bytes.subarray(0, Math.min(64, length - offset)), offset);
  }
  return out;
}

function leBig(b: Uint8Array): bigint {
  let n = 0n;
  for (let i = b.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(b[i]);
  return n;
}

export function poly1305(message: Uint8Array, key: Uint8Array): Uint8Array {
  const p = (1n << 130n) - 5n;
  const r = leBig(key.subarray(0, 16)) & 0x0ffffffc0ffffffc0ffffffc0fffffffn;
  const s = leBig(key.subarray(16, 32));
  let acc = 0n;
  for (let i = 0; i < message.length; i += 16) {
    const chunk = message.subarray(i, i + 16);
    acc = ((acc + leBig(chunk) + (1n << BigInt(8 * chunk.length))) * r) % p;
  }
  acc = (acc + s) & ((1n << 128n) - 1n);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) { out[i] = Number(acc & 0xffn); acc >>= 8n; }
  return out;
}

const MASK64 = (1n << 64n) - 1n;
const IV = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
];
const SIGMA_B = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4], [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13], [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11], [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5], [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];
const rotr64 = (x: bigint, n: bigint) => ((x >> n) | (x << (64n - n))) & MASK64;

/** Unkeyed BLAKE2b with a chosen output length (1 to 64 bytes). */
export function blake2b(input: Uint8Array, outLen: number): Uint8Array {
  const h = IV.slice();
  h[0] ^= 0x01010000n ^ BigInt(outLen);
  const blocks = Math.max(1, Math.ceil(input.length / 128));
  for (let b = 0; b < blocks; b++) {
    const chunk = new Uint8Array(128);
    chunk.set(input.subarray(b * 128, b * 128 + 128));
    const last = b === blocks - 1;
    const counter = BigInt(last ? input.length : (b + 1) * 128);
    const m = Array.from({ length: 16 }, (_, i) => leBig(chunk.subarray(i * 8, i * 8 + 8)));
    const v = [...h, ...IV];
    v[12] ^= counter & MASK64;
    v[13] ^= counter >> 64n;
    if (last) v[14] ^= MASK64;
    const g = (a: number, bb: number, c: number, d: number, x: bigint, y: bigint) => {
      v[a] = (v[a] + v[bb] + x) & MASK64; v[d] = rotr64(v[d] ^ v[a], 32n);
      v[c] = (v[c] + v[d]) & MASK64; v[bb] = rotr64(v[bb] ^ v[c], 24n);
      v[a] = (v[a] + v[bb] + y) & MASK64; v[d] = rotr64(v[d] ^ v[a], 16n);
      v[c] = (v[c] + v[d]) & MASK64; v[bb] = rotr64(v[bb] ^ v[c], 63n);
    };
    for (let r = 0; r < 12; r++) {
      const s = SIGMA_B[r % 10];
      g(0, 4, 8, 12, m[s[0]], m[s[1]]); g(1, 5, 9, 13, m[s[2]], m[s[3]]);
      g(2, 6, 10, 14, m[s[4]], m[s[5]]); g(3, 7, 11, 15, m[s[6]], m[s[7]]);
      g(0, 5, 10, 15, m[s[8]], m[s[9]]); g(1, 6, 11, 12, m[s[10]], m[s[11]]);
      g(2, 7, 8, 13, m[s[12]], m[s[13]]); g(3, 4, 9, 14, m[s[14]], m[s[15]]);
    }
    for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
  }
  const out = new Uint8Array(64);
  h.forEach((word, i) => { let w = word; for (let j = 0; j < 8; j++) { out[i * 8 + j] = Number(w & 0xffn); w >>= 8n; } });
  return out.slice(0, outLen);
}

const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");

function x25519Public(raw: Uint8Array): KeyObject {
  return createPublicKey({ key: { kty: "OKP", crv: "X25519", x: b64url(raw) }, format: "jwk" });
}

/** For tests: seal with a fixed ephemeral key pair. */
export function sealWith(message: Uint8Array, recipientPublic: Uint8Array, ephemeralSecret: Uint8Array): Uint8Array {
  if (recipientPublic.length !== 32) throw new Error("Public key must be 32 bytes");
  // PKCS#8 wrapper for a raw X25519 private key.
  const der = Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), ephemeralSecret]);
  const priv = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  const epk = Buffer.from(createPublicKey(priv).export({ format: "jwk" }).x as string, "base64url");
  const shared = diffieHellman({ privateKey: priv, publicKey: x25519Public(recipientPublic) });
  const key = hsalsa20(shared, new Uint8Array(16));
  const nonce = blake2b(Buffer.concat([epk, recipientPublic]), 24);
  const stream = xsalsa20Stream(key, nonce, 32 + message.length);
  const cipher = new Uint8Array(message.length);
  for (let i = 0; i < message.length; i++) cipher[i] = message[i] ^ stream[32 + i];
  const tag = poly1305(cipher, stream.subarray(0, 32));
  return Buffer.concat([epk, tag, cipher]);
}

/** crypto_box_seal: anonymous encryption to a Curve25519 public key. */
export function seal(message: Uint8Array, recipientPublic: Uint8Array): Uint8Array {
  const { privateKey } = generateKeyPairSync("x25519");
  const d = Buffer.from(privateKey.export({ format: "jwk" }).d as string, "base64url");
  return sealWith(message, recipientPublic, d);
}

/** crypto_box_seal_open, used by the tests to check a round trip. Returns null when the tag is wrong. */
export function sealOpen(sealed: Uint8Array, recipientSecret: Uint8Array): Uint8Array | null {
  const der = Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), recipientSecret]);
  const priv = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  const rpk = Buffer.from(createPublicKey(priv).export({ format: "jwk" }).x as string, "base64url");
  const epk = sealed.subarray(0, 32);
  const tag = sealed.subarray(32, 48);
  const cipher = sealed.subarray(48);
  const key = hsalsa20(diffieHellman({ privateKey: priv, publicKey: x25519Public(epk) }), new Uint8Array(16));
  const stream = xsalsa20Stream(key, blake2b(Buffer.concat([epk, rpk]), 24), 32 + cipher.length);
  if (!Buffer.from(poly1305(cipher, stream.subarray(0, 32))).equals(Buffer.from(tag))) return null;
  return cipher.map((c, i) => c ^ stream[32 + i]);
}
