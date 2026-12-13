import { decode, encode } from "@msgpack/msgpack";
import { createHash } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";

/** codec 0 = raw MessagePack, codec 1 = deflate(MessagePack). Stored in the `codec` columns. */
export const CODEC_RAW = 0;
export const CODEC_DEFLATE = 1;

const DEFLATE_MIN_BYTES = 256;
const MAX_INFLATED_BYTES = 1 << 20; // guards against decompression bombs

export function pack(value: unknown): { data: Buffer; codec: number } {
  const raw = Buffer.from(encode(value));
  if (raw.length >= DEFLATE_MIN_BYTES) {
    const compressed = deflateSync(raw, { level: 9 });
    if (compressed.length < raw.length) return { data: compressed, codec: CODEC_DEFLATE };
  }
  return { data: raw, codec: CODEC_RAW };
}

export function unpack<T>(data: Buffer, codec: number): T {
  const raw = codec === CODEC_DEFLATE ? inflateSync(data, { maxOutputLength: MAX_INFLATED_BYTES }) : data;
  return decode(raw) as T;
}

/** PostgREST represents bytea as a "\\x<hex>" string in JSON. */
export function toBytea(buf: Buffer): string {
  return "\\x" + buf.toString("hex");
}

export function fromBytea(value: unknown): Buffer {
  if (typeof value !== "string" || !value.startsWith("\\x")) throw new Error("Unexpected bytea value");
  return Buffer.from(value.slice(2), "hex");
}

/** 16-byte hash of a normalized fact. Equal facts (ignoring case and punctuation) collide on purpose. */
export function factHash(text: string): Buffer {
  const normalized = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return createHash("sha256").update(normalized).digest().subarray(0, 16);
}
