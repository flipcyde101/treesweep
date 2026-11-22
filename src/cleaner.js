import { parseDuration } from "./duration.js";
import { safeRemoveDir } from "./fs-utils.js";
import { checkPrStatus } from "./gh.js";
import { DEFAULT_OLDER_THAN, DEFAULT_ROOT_DIR, scanProjects } from "./scanner.js";

/**
 * Clean heavyweight cache/build directories inside untouched project folders
 * older than the specified threshold. Dry-run by default unless apply=true.
 * @param {{
 *   rootDir?: string,
 *   olderThanMs?: number,
 *   apply?: boolean,
 *   nowMs?: number
 * }} [options]
 */
export async function cleanCaches(options = {}) {
  const rootDir = options.rootDir ?? DEFAULT_ROOT_DIR;
  const olderThanMs = options.olderThanMs ?? parseDuration(DEFAULT_OLDER_THAN);
  const apply = Boolean(options.apply);
  const nowMs = options.nowMs ?? Date.now();

  const scan = await scanProjects({
    rootDir,
    olderThanMs,
    checkPrs: false,
    nowMs,
  });

  const targets = [];
  const errors = [];
  let totalReclaimableBytes = 0;
  let freedBytes = 0;

  for (const project of scan.projects) {
    if (!project.isOlderThanThreshold || project.cacheDirs.length === 0) {
      continue;
    }

    for (const cacheDir of project.cacheDirs) {
      totalReclaimableBytes += cacheDir.bytes;
      const item = {
        project: project.name,
        projectPath: project.path,
        cacheName: cacheDir.name,
        relativePath: cacheDir.relativePath,
        path: cacheDir.path,
        bytes: cacheDir.bytes,
        ageMs: project.ageMs,
        deleted: false,
        action: apply ? "deleted" : "would-delete",
      };

      if (apply) {
        try {
          await safeRemoveDir(cacheDir.path, project.path);
          item.deleted = true;
          freedBytes += cacheDir.bytes;
        } catch (err) {
          item.action = "error";
          errors.push({ path: cacheDir.path, message: err.message });
        }
      }

      targets.push(item);
    }
  }

  return {
    mode: "caches-only",
    rootDir: scan.rootDir,
    dryRun: !apply,
    applied: apply,
    olderThanMs,
    totalReclaimableBytes,
    freedBytes,
    targets,
    errors,
  };
}

/**
 * Clean repositories whose associated GitHub PR is MERGED or CLOSED.
 * Dry-run by default unless apply=true.
 * Refuses to delete any repo with dirty files, stashes, or unpushed commits unless force=true.
 * @param {{
 *   rootDir?: string,
 *   apply?: boolean,
 *   force?: boolean,
 *   prChecker?: typeof checkPrStatus,
 *   nowMs?: number
 * }} [options]
 */
export async function cleanMerged(options = {}) {
  const rootDir = options.rootDir ?? DEFAULT_ROOT_DIR;
  const apply = Boolean(options.apply);
  const force = Boolean(options.force);
  const prChecker = options.prChecker ?? checkPrStatus;
  const nowMs = options.nowMs ?? Date.now();

  const scan = await scanProjects({
    rootDir,
    olderThanMs: 0,
    checkPrs: true,
    prChecker,
    nowMs,
  });

  const candidates = [];
  const skippedUnsafe = [];
  const deletedRepos = [];
  const errors = [];
  let totalReclaimableBytes = 0;
  let freedBytes = 0;

  for (const project of scan.projects) {
    if (!project.git.isGitRepo || !project.pr) {
      continue;
    }

    const prState = String(project.pr.state || "").toUpperCase();
    if (prState !== "MERGED" && prState !== "CLOSED") {
      continue;
    }

    const isSafe = project.git.isSafeToDelete;
    const item = {
      project: project.name,
      path: project.path,
      branch: project.git.branch,
      prNumber: project.pr.number,
      prState,
      prUrl: project.pr.url,
      bytes: project.totalBytes,
      isSafe,
      safetyReasons: project.git.safetyReasons,
      deleted: false,
      action: "would-delete",
    };

    if (!isSafe && !force) {
      item.action = "skipped-unsafe";
      skippedUnsafe.push(item);
      candidates.push(item);
      continue;
    }

    totalReclaimableBytes += project.totalBytes;

    if (apply) {
      try {
        await safeRemoveDir(project.path, scan.rootDir);
        item.deleted = true;
        item.action = "deleted";
        freedBytes += project.totalBytes;
        deletedRepos.push(item);
      } catch (err) {
        item.action = "error";
        errors.push({ path: project.path, message: err.message });
      }
    }

    candidates.push(item);
  }

  return {
    mode: "merged",
    rootDir: scan.rootDir,
    dryRun: !apply,
    applied: apply,
    force,
    totalReclaimableBytes,
    freedBytes,
    candidates,
    skippedUnsafe,
    deletedRepos,
    errors,
  };
}
