// Pure helpers for the PlantUML render pipeline: source normalization,
// remote URL construction, output bounding, engine-name sorting, and a
// tiny LRU cache. Everything here is trivially unit-testable.
import { encodePlantUmlSource } from "./plant64";

export type RemoteKind = "kroki" | "plantuml";

/** Strip a UTF-8 BOM and wrap bare diagram bodies in @startuml…@enduml. */
export function normalizeSource(source: string): string {
  const text = source.replace(/^﻿/, "");
  if (/(^|\n)\s*@start[a-z]*/i.test(text)) {
    return text;
  }
  return `@startuml\n${text}\n@enduml`;
}

/** Base URL cleanup shared by both remote kinds: trim, strip slashes, require http(s). */
export function normalizeRemoteBase(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`The rendering server URL must be http(s), got ${parsed.protocol}//`);
  }
  // URL normalizes a bare origin to "https://host/" — drop that trailing
  // slash so appended paths never double up.
  return parsed.href.replace(/\/+$/, "");
}

/** The request URL for one remote render. */
export function buildRemoteUrl(
  kind: RemoteKind,
  baseUrl: string,
  source: string,
): string {
  const base = normalizeRemoteBase(baseUrl);
  if (kind === "kroki") {
    return `${base}/plantuml/svg`;
  }
  return `${base}/svg/${encodePlantUmlSource(source)}`;
}

/** Host name of a rendering server, for display. */
export function remoteHostLabel(baseUrl: string): string {
  try {
    return new URL(baseUrl.trim()).host;
  } catch {
    return baseUrl.trim();
  }
}

/** A bounded, single-line-friendly excerpt of an error body. */
export function excerpt(text: string, limit = 400): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit)}…`;
}

/**
 * Compare `plantuml-1.2026.10` style engine directory names so the newest
 * locally installed engine wins. Numeric segments compare as numbers; a
 * missing segment counts as 0; anything else compares as strings.
 */
export function compareEngineNames(a: string, b: string): number {
  const versionOf = (name: string) =>
    name.replace(/^plantuml-/i, "").split(/[.]/);
  const left = versionOf(a);
  const right = versionOf(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const l = left[i] ?? "0";
    const r = right[i] ?? "0";
    const ln = Number(l);
    const rn = Number(r);
    const cmp =
      Number.isFinite(ln) && Number.isFinite(rn)
        ? ln - rn
        : l.localeCompare(r);
    if (cmp !== 0) return cmp;
  }
  return 0;
}

/** A size-capped LRU cache for rendered diagrams, keyed by the caller. */
export class LruCache<Key, Value> {
  readonly #capacity: number;
  readonly #entries = new Map<Key, Value>();

  constructor(capacity: number) {
    this.#capacity = Math.max(1, capacity);
  }

  get(key: Key): Value | undefined {
    const value = this.#entries.get(key);
    if (value !== undefined) {
      this.#entries.delete(key);
      this.#entries.set(key, value);
    }
    return value;
  }

  set(key: Key, value: Value): void {
    if (this.#entries.has(key)) {
      this.#entries.delete(key);
    }
    this.#entries.set(key, value);
    while (this.#entries.size > this.#capacity) {
      const oldest = this.#entries.keys().next();
      if (oldest.done === true) break;
      this.#entries.delete(oldest.value);
    }
  }

  clear(): void {
    this.#entries.clear();
  }

  get size(): number {
    return this.#entries.size;
  }
}
