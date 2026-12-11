import { describe, expect, it } from "vitest";
import { assertAbsoluteHostPath, joinUnderRoot } from "./resolve";

describe("joinUnderRoot", () => {
  it("joins a relative path under the root", () => {
    expect(joinUnderRoot("/home/me/repo", "src/app.ts")).toBe(
      "/home/me/repo/src/app.ts",
    );
  });

  it("keeps dot-segments inside the root", () => {
    expect(joinUnderRoot("/home/me/repo", "src/../lib/a.ts")).toBe(
      "/home/me/repo/lib/a.ts",
    );
  });

  it("resolves the root itself for '.'", () => {
    expect(joinUnderRoot("/home/me/repo", ".")).toBe("/home/me/repo");
  });

  it("refuses absolute paths", () => {
    expect(() => joinUnderRoot("/home/me/repo", "/etc/passwd")).toThrow(
      /relative/i,
    );
  });

  it("refuses escaping paths", () => {
    expect(() => joinUnderRoot("/home/me/repo", "../../etc/passwd")).toThrow(
      /escapes/,
    );
  });

  it("refuses NUL bytes", () => {
    expect(() => joinUnderRoot("/root", "a\0b")).toThrow();
  });
});

describe("assertAbsoluteHostPath", () => {
  it("accepts absolute paths", () => {
    expect(assertAbsoluteHostPath("/var/log/app.log")).toBe("/var/log/app.log");
  });

  it("refuses relative paths", () => {
    expect(() => assertAbsoluteHostPath("var/log")).toThrow(/absolute/i);
  });
});
