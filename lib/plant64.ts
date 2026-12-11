// PlantUML server URL encoding: raw-deflate the source, then map the bytes
// onto PlantUML's custom base64 alphabet (`0-9A-Za-z-_`), producing the
// `<url>/svg/<encoded>` path segment plantuml.com-style servers accept.
import { deflateRawSync } from "node:zlib";

const PLANT64_ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";

/** Encode raw bytes with PlantUML's 6-bit alphabet (RFC-4648-like). */
export function encodePlant64(bytes: Buffer): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    out += PLANT64_ALPHABET[b0 >> 2];
    out += PLANT64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    if (i + 1 < bytes.length) {
      out += PLANT64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)];
    }
    if (i + 2 < bytes.length) {
      out += PLANT64_ALPHABET[b2 & 0x3f];
    }
  }
  return out;
}

/** Encode diagram source for a plantuml.com-style `GET <base>/svg/<encoded>`. */
export function encodePlantUmlSource(source: string): string {
  return encodePlant64(deflateRawSync(Buffer.from(source, "utf8")));
}
