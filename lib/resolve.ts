// Pure path helpers for resolving a file opener's `{ path, source }` pair
// into the absolute read target the BB files API expects. Shared by
// server.ts and the tests; the SDK-dependent parts live in server.ts.
import { posix } from "node:path";

/**
 * Join a relative worktree/storage path under an absolute root, refusing
 * absolute or escaping paths. The file opener supplies worktree-relative
 * paths, but they are frontend input and are treated as untrusted.
 */
export function joinUnderRoot(root: string, relative: string): string {
  if (relative.includes("\0")) {
    throw new Error("The file path contains a NUL byte.");
  }
  if (relative.startsWith("/")) {
    throw new Error("Expected a relative workspace path, got an absolute one.");
  }
  const rootNormalized = posix.normalize(root);
  const rootPrefix = root.endsWith("/") ? rootNormalized : `${rootNormalized}/`;
  const joined = posix.normalize(posix.join(rootPrefix, relative));
  if (joined !== rootNormalized && !joined.startsWith(rootPrefix)) {
    throw new Error("The file path escapes its workspace root.");
  }
  return joined;
}

/** Host-kind files open by absolute path; anything else is refused. */
export function assertAbsoluteHostPath(path: string): string {
  if (path.startsWith("/") && !path.includes("\0")) {
    return path;
  }
  throw new Error("Host file paths must be absolute.");
}
