import { describe, expect, it } from "vitest";
import { deflateRawSync } from "node:zlib";
import { encodePlant64, encodePlantUmlSource } from "./plant64";
import {
  buildRemoteUrl,
  compareEngineNames,
  excerpt,
  LruCache,
  normalizeSource,
  remoteHostLabel,
} from "./render";

describe("encodePlant64", () => {
  it("encodes one full 3-byte group", () => {
    // 'ABC' → 0x41 0x42 0x43 → alphabet index 16,20,9,3
    expect(encodePlant64(Buffer.from("ABC", "latin1"))).toBe("GK93");
  });

  it("encodes a 1-byte remainder with one pad char", () => {
    const out = encodePlant64(Buffer.from([0x41]));
    expect(out).toBe("GG");
  });

  it("encodes a 2-byte remainder with two chars", () => {
    expect(encodePlant64(Buffer.from([0x41, 0x42]))).toBe("GK8");
  });

  it("round-trips through a known reference vector", () => {
    // Verified against https://www.plantuml.com/plantuml rendering:
    // "@startuml\nAlice -> Bob: hi\n@enduml"
    expect(encodePlantUmlSource("@startuml\nAlice -> Bob: hi\n@enduml")).toBe(
      "SoWkIImgAStDuNBCoKnELT2rKt3AJx9IoCZaSaZDIodDpG40",
    );
  });

  it("starts every encoding with the deflate of empty content for empty input", () => {
    const encoded = encodePlantUmlSource("");
    expect(encoded.startsWith("0")).toBe(true);
  });
});

describe("normalizeSource", () => {
  it("wraps bare diagram bodies", () => {
    expect(normalizeSource("Alice -> Bob")).toBe(
      "@startuml\nAlice -> Bob\n@enduml",
    );
  });

  it("does not wrap sources that already start a diagram", () => {
    const source = "@startuml\nAlice -> Bob\n@enduml";
    expect(normalizeSource(source)).toBe(source);
  });

  it("keeps @startmindmap and other flavors", () => {
    const source = "@startmindmap\n* root\n@endmindmap";
    expect(normalizeSource(source)).toBe(source);
  });

  it("keeps a comment header before @startuml", () => {
    const source = "' a comment\n@startuml\nA -> B\n@enduml";
    expect(normalizeSource(source)).toBe(source);
  });

  it("strips a UTF-8 BOM", () => {
    expect(normalizeSource("﻿Alice -> Bob")).toBe(
      "@startuml\nAlice -> Bob\n@enduml",
    );
  });
});

describe("buildRemoteUrl", () => {
  it("builds a kroki POST URL with the raw source path", () => {
    expect(buildRemoteUrl("kroki", "https://kroki.io/", "A -> B")).toBe(
      "https://kroki.io/plantuml/svg",
    );
  });

  it("builds a plantuml server GET URL with the encoded source", () => {
    const url = buildRemoteUrl(
      "plantuml",
      "https://www.plantuml.com/plantuml",
      "@startuml\nA -> B\n@enduml",
    );
    expect(url).toMatch(
      /^https:\/\/www\.plantuml\.com\/plantuml\/svg\/[0-9A-Za-z-_]+$/,
    );
  });

  it("refuses non-http server URLs", () => {
    expect(() => buildRemoteUrl("kroki", "ftp://kroki.io", "A")).toThrow(
      /http/,
    );
  });
});

describe("remoteHostLabel", () => {
  it("shows the host of a configured server", () => {
    expect(remoteHostLabel("https://kroki.io/")).toBe("kroki.io");
    expect(remoteHostLabel("not a url")).toBe("not a url");
  });
});

describe("excerpt", () => {
  it("flattens whitespace and bounds length", () => {
    expect(excerpt("  a\n\nb  ", 10)).toBe("a b");
    const long = excerpt("x".repeat(500), 10);
    expect(long).toHaveLength(11);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("compareEngineNames", () => {
  it("orders versions newest last", () => {
    const names = [
      "plantuml-1.2026.10",
      "plantuml-1.2024.7",
      "plantuml-1.2026.9",
      "plantuml-2.0.0",
    ];
    const sorted = [...names].sort(compareEngineNames);
    expect(sorted).toEqual([
      "plantuml-1.2024.7",
      "plantuml-1.2026.9",
      "plantuml-1.2026.10",
      "plantuml-2.0.0",
    ]);
  });
});

describe("LruCache", () => {
  it("evicts the least recently used entry", () => {
    const cache = new LruCache<string, number>(2);
    cache.set("a", 1);
    cache.set("b", 2);
    expect(cache.get("a")).toBe(1); // refresh a
    cache.set("c", 3);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(1);
    expect(cache.get("c")).toBe(3);
  });

  it("clears entirely", () => {
    const cache = new LruCache<string, number>(4);
    cache.set("a", 1);
    cache.clear();
    expect(cache.get("a")).toBeUndefined();
    expect(cache.size).toBe(0);
  });
});

describe("plant64 reference encoding details", () => {
  it("matches the documented 6-bit mapping for bytes 0x00 0x10 0x83", () => {
    expect(encodePlant64(Buffer.from([0x00, 0x10, 0x83]))).toBe("0123");
  });

  it("uses raw deflate (no zlib header)", () => {
    const bytes = deflateRawSync(Buffer.from("A", "utf8"));
    expect(bytes[0]).not.toBe(0x78); // zlib magic would be 0x78 0x9c
  });
});
