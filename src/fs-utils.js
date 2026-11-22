import fs from "node:fs/promises";
import path from "node:path";

const EXACT_CACHE_DIRS = new Set([
  "node_modules",
  "target",
  ".venv",
  "dist",
  ".next",
  ".turbo",
]);

/**
 * Check whether a directory name is a recognized heavyweight cache/build directory.
 * @param {string} name
 * @returns {boolean}
 */
export function isCacheDirName(name) {
  return EXACT_CACHE_DIRS.has(name) || name.startsWith(".cache");
}

/**
 * Recursively compute the byte size of a directory without following symlinks.
 * @param {string} dirPath
 * @returns {Promise<number>}
 */
export async function getDirectorySize(dirPath) {
  let total = 0;
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }

  const subdirs = [];
  const files = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      subdirs.push(fullPath);
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }

  if (files.length > 0) {
    const stats = await Promise.all(
      files.map((filePath) => fs.lstat(filePath).catch(() => null))
    );
    for (const stat of stats) {
      if (stat) {
        total += stat.size;
      }
    }
  }

  for (const subdir of subdirs) {
    total += await getDirectorySize(subdir);
  }
  return total;
}

/**
 * Walk a project folder to compute total bytes and discover heavyweight cache/build dirs.
 * Nested cache directories inside an already-matched cache directory are not double-counted.
 * @param {string} projectPath
 * @returns {Promise<{ totalBytes: number, cacheBytes: number, cacheDirs: Array<{ name: string, path: string, relativePath: string, bytes: number }> }>}
 */
export async function measureProjectDir(projectPath) {
  const cacheDirs = [];
  let totalBytes = 0;

  async function walk(currentDir) {
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === ".git") {
          totalBytes += await getDirectorySize(fullPath);
          continue;
        }
        if (isCacheDirName(entry.name)) {
          const bytes = await getDirectorySize(fullPath);
          totalBytes += bytes;
          cacheDirs.push({
            name: entry.name,
            path: fullPath,
            relativePath: path.relative(projectPath, fullPath),
            bytes,
          });
          continue;
        }
        await walk(fullPath);
      } else if (entry.isFile()) {
        try {
          const stat = await fs.lstat(fullPath);
          totalBytes += stat.size;
        } catch {
          // Ignore transient or permission errors on individual files.
        }
      }
    }
  }

  await walk(projectPath);
  const cacheBytes = cacheDirs.reduce((sum, item) => sum + item.bytes, 0);
  return { totalBytes, cacheBytes, cacheDirs };
}

/**
 * Safely remove a directory recursively, ensuring it is strictly inside expectedRoot.
 * @param {string} targetPath
 * @param {string} expectedRoot
 * @returns {Promise<void>}
 */
export async function safeRemoveDir(targetPath, expectedRoot) {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(expectedRoot);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(
      `Refusing to delete "${resolvedTarget}": outside root "${resolvedRoot}".`
    );
  }
  await fs.rm(resolvedTarget, { recursive: true, force: true });
}
