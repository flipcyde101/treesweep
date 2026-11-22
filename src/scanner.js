import fs from "node:fs/promises";
import path from "node:path";
import { parseDuration } from "./duration.js";
import { measureProjectDir } from "./fs-utils.js";
import { checkPrStatus } from "./gh.js";
import { inspectGitSafety } from "./git.js";

export const DEFAULT_ROOT_DIR = "D:\\Codex\\Projects";
export const DEFAULT_OLDER_THAN = "3d";

/**
 * Scan top-level project directories inside rootDir for disk usage, cache dirs,
 * git safety status, and optional GitHub PR status.
 * @param {{
 *   rootDir?: string,
 *   olderThanMs?: number,
 *   checkPrs?: boolean,
 *   prChecker?: typeof checkPrStatus,
 *   nowMs?: number
 * }} [options]
 */
export async function scanProjects(options = {}) {
  const rootDir = path.resolve(options.rootDir ?? DEFAULT_ROOT_DIR);
  const olderThanMs = options.olderThanMs ?? parseDuration(DEFAULT_OLDER_THAN);
  const checkPrs = Boolean(options.checkPrs);
  const prChecker = options.prChecker ?? checkPrStatus;
  const nowMs = options.nowMs ?? Date.now();

  let entries;
  try {
    entries = await fs.readdir(rootDir, { withFileTypes: true });
  } catch (err) {
    throw new Error(`Unable to read root directory "${rootDir}": ${err.message}`);
  }

  const projectDirs = entries.filter(
    (entry) => entry.isDirectory() && !entry.name.startsWith(".")
  );

  const concurrency = Math.max(1, Math.min(8, options.concurrency ?? 6));
  const projects = new Array(projectDirs.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const idx = nextIndex++;
      if (idx >= projectDirs.length) {
        return;
      }
      const entry = projectDirs[idx];
      const projectPath = path.join(rootDir, entry.name);
      const [stat, disk, git] = await Promise.all([
        fs.stat(projectPath),
        measureProjectDir(projectPath),
        inspectGitSafety(projectPath),
      ]);

      const ageMs = Math.max(0, nowMs - stat.mtimeMs);
      const isOlderThanThreshold = ageMs >= olderThanMs;

      let prResult = { checked: false, pr: null, error: null };
      if (checkPrs && git.isGitRepo && git.hasRemote) {
        prResult = await prChecker(projectPath, git.branch);
      }

      projects[idx] = {
        name: entry.name,
        path: projectPath,
        mtimeMs: stat.mtimeMs,
        lastModified: new Date(stat.mtimeMs).toISOString(),
        ageMs,
        isOlderThanThreshold,
        totalBytes: disk.totalBytes,
        cacheBytes: disk.cacheBytes,
        cacheDirs: disk.cacheDirs,
        git,
        pr: prResult.pr,
        prChecked: prResult.checked,
        prError: prResult.error,
      };
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, projectDirs.length) }, () => worker()));

  projects.sort((a, b) => b.totalBytes - a.totalBytes || a.name.localeCompare(b.name));

  const summary = {
    projectCount: projects.length,
    totalBytes: projects.reduce((sum, p) => sum + p.totalBytes, 0),
    cacheBytes: projects.reduce((sum, p) => sum + p.cacheBytes, 0),
    olderCount: projects.filter((p) => p.isOlderThanThreshold).length,
    dirtyCount: projects.filter((p) => p.git.dirty).length,
    unpushedCount: projects.filter((p) => p.git.unpushed).length,
    worktreeCount: projects.filter((p) => p.git.isWorktree).length,
  };

  return {
    rootDir,
    scannedAt: new Date(nowMs).toISOString(),
    olderThanMs,
    summary,
    projects,
  };
}
