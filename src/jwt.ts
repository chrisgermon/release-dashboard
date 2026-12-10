import { createPrivateKey, sign } from "node:crypto";

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

export function signJwt(
  payload: Record<string, unknown>,
  pem: string,
  alg: "ES256" | "RS256",
  headerExtra: Record<string, string> = {},
): string {
  const header = { alg, typ: "JWT", ...headerExtra };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const key = createPrivateKey(pem);
  const signature =
    alg === "ES256"
      ? sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" })
      : sign("sha256", Buffer.from(input), key);
  return `${input}.${b64url(signature)}`;
}
