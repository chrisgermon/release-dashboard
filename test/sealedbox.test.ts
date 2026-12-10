import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";

import { blake2b, seal, sealOpen, sealWith } from "../src/sealedbox.ts";

// Produced with PyNaCl (libsodium): crypto_box with nonce blake2b(epk || pk, 24),
// and each one opened with nacl.public.SealedBox before being recorded here.
const VECTORS = [
  {
    "pk": "b8b71d01b5d008fc3917992c17fe529c1582fb060b8c8241b233bcf07ce1e86d",
    "sk": "49eb188ecfaf2e60bc6c5fe02affdf63d18b272528dd75a5d291add961c94a3b",
    "eph": "8304c72b8ec493a5e025047422580482493c3b0c2047f087a2208af39a4736fa",
    "msg": "",
    "sealed": "3b2cb93c5207e6d337d9d9be6afd63b19334341fded50f6318d5668791d1245e3126565bba6c5cc3970e79d3058f08d5"
  },
  {
    "pk": "21414e21d1782a30e65831ae806fec3781f6e542b353a205e6a1a049cebe9519",
    "sk": "0c027634b7805e2c38bffff5f824b2ef22b2c0a615d1720b50dc96085003be2c",
    "eph": "e6246f12167bbe7cc666ad5cd26aa18a43193b0ffa6bf561d95fc6032cf6ba09",
    "msg": "b1d02e110d6661ddb97452b8269a9fdc",
    "sealed": "0c88583ae7cdfe6ef6667aca5daac275271d14fa9b784a9e4961a12d2f244b30244a84592f598df6f26181d0e5b36eece576e8f75ee62f2453e1b915342d49b2"
  },
  {
    "pk": "1a2c279219751c57905514d715d4f16c510a2f7733792f3ff71b7ca99cdcdd10",
    "sk": "a29e25e0addbc487d8866a716a81f2926d752ddb2294617c177bbefc30867cda",
    "eph": "542e9cc1b1be60dd0705c4212962f035f8b8d069e7faeebbb7b73f015197fcaa",
    "msg": "139e2891ba3c4fcb5373d942ecc7fbd06913931655a579bc01946758ea5cb1a31e22f672094911b5c747ffb5e09d3a587edc7cef6947828b17d019bceaedfe4fcd5555281faff3958906776ddf9f24e55b7c14ba7aedd96a258173f212afba310f1e88f127810af2e87b10f33d2c995905ee31675f112d1e9228517924d98407ee9fbc8b5f445ff9d50bf0982a308ba1d9060bc0bb4f2a0b8926fc649205143eba7b9874b498c3b6a313df5e4c9adeba5ebdc25f0427e795213877c63b14c8391a2e39e5c87fab97",
    "sealed": "a32a118cb761c3c1dd929a5fe50e5de9d0e7c3e677680c08f3120dd96211386b1e3ecf4c03a1215314a4b75d4b43e00cbd9fc41170821c041d1ba7243bb8b5bf3a1f1d0a287a4531e4370ee281c9e69f1305acb52df9f52a8b2cdabe9d655bd957f6bbe236f99c2b78719f800c40b40f3e2afbbe2d3b51589106c17e2185cc0752b5755a37f64b5472fb82bfe1edcd0c2b0280d0b81cb1f1a3627defbfd6b79db8abf48a0789aa30429e01d690cbf158b28950d0469b6e192a3b83760f1dbcaee97cfae3fc9f4535c86d65d9a5229e88b0e383e52e9640646faa93c799110b745e74d629793dde8653b47e20eb9c238148eebe1f8d0213c6"
  }
];

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const raw = (h: string) => Buffer.from(h, "hex");

test("sealed boxes match libsodium byte for byte", () => {
  for (const v of VECTORS) assert.equal(hex(sealWith(raw(v.msg), raw(v.pk), raw(v.eph))), v.sealed, `message of ${v.msg.length / 2} bytes`);
});

test("libsodium's sealed boxes open, and tampering is caught", () => {
  for (const v of VECTORS) assert.equal(hex(sealOpen(raw(v.sealed), raw(v.sk)) ?? new Uint8Array()), v.msg);
  const bad = raw(VECTORS[1].sealed);
  bad[bad.length - 1] ^= 1;
  assert.equal(sealOpen(bad, raw(VECTORS[1].sk)), null);
});

test("seal uses a fresh ephemeral key and round trips", () => {
  const { privateKey, publicKey } = generateKeyPairSync("x25519");
  const pk = Buffer.from(publicKey.export({ format: "jwk" }).x as string, "base64url");
  const sk = Buffer.from(privateKey.export({ format: "jwk" }).d as string, "base64url");
  const a = seal(Buffer.from("sk-or-v1-example"), pk);
  const b = seal(Buffer.from("sk-or-v1-example"), pk);
  assert.notEqual(hex(a), hex(b));
  assert.equal(Buffer.from(sealOpen(a, sk)!).toString(), "sk-or-v1-example");
});

test("blake2b matches the RFC 7693 test vector", () => {
  // BLAKE2b-512("abc")
  assert.equal(hex(blake2b(Buffer.from("abc"), 64)),
    "ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d17d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923");
});
