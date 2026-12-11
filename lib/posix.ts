// Tiny POSIX path helpers that stay frontend-safe (no node:path in the
// app bundle). Paths arriving here are server-resolved absolute paths.
export const posix = {
  dirname(path: string): string {
    if (path === "" || path === "/") return "/";
    const withoutTrailing = path.endsWith("/") ? path.slice(0, -1) : path;
    const index = withoutTrailing.lastIndexOf("/");
    if (index < 0) return ".";
    if (index === 0) return "/";
    return withoutTrailing.slice(0, index);
  },
};
