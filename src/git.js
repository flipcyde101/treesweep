import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Run a git command inside a directory and return trimmed stdout or null on failure.
 * @param {string} cwd
 * @param {string[]} args
 * @returns {Promise<{ ok: boolean, stdout: string, stderr: string }>}
 */
async function runGit(cwd, args) {
  try {
    const { stdout, stderr } = await execFileAsync("git", args, {
      cwd,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { ok: true, stdout: stdout ?? "", stderr: stderr ?? "" };
  } catch (err) {
    return {
      ok: false,
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? err.message ?? "",
    };
  }
}

/**
 * Inspect git safety metadata for a project folder.
 * Only treats the folder as a git repository if it has its own `.git` entry
 * (directory for normal repos, file for linked worktrees).
 * @param {string} projectPath
 * @returns {Promise<{
 *   isGitRepo: boolean,
 *   isWorktree: boolean,
 *   branch: string | null,
 *   dirty: boolean,
 *   unpushed: boolean,
 *   unpushedCount: number,
 *   stashes: number,
 *   hasRemote: boolean,
 *   isSafeToDelete: boolean,
 *   safetyReasons: string[]
 * }>}
 */
export async function inspectGitSafety(projectPath) {
  let dotGitStat = null;
  try {
    dotGitStat = await fs.lstat(path.join(projectPath, ".git"));
  } catch {
    return {
      isGitRepo: false,
      isWorktree: false,
      branch: null,
      dirty: false,
      unpushed: false,
      unpushedCount: 0,
      stashes: 0,
      hasRemote: false,
      isSafeToDelete: false,
      safetyReasons: ["not a git repository"],
    };
  }

  const isWorktree = dotGitStat.isFile();

  const [statusRes, branchRes, stashRes, remoteRes, upstreamRes, headRes] =
    await Promise.all([
      runGit(projectPath, ["status", "--porcelain"]),
      runGit(projectPath, ["symbolic-ref", "--short", "HEAD"]),
      runGit(projectPath, ["stash", "list"]),
      runGit(projectPath, ["remote"]),
      runGit(projectPath, [
        "rev-parse",
        "--abbrev-ref",
        "--symbolic-full-name",
        "@{u}",
      ]),
      runGit(projectPath, ["rev-parse", "--verify", "HEAD"]),
    ]);

  let branch = branchRes.ok ? branchRes.stdout.trim() : null;
  if (!branch) {
    const revRes = await runGit(projectPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
    branch = revRes.ok ? revRes.stdout.trim() : null;
  }

  const dirty = statusRes.ok ? statusRes.stdout.trim().length > 0 : false;
  const stashes = stashRes.ok
    ? stashRes.stdout
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0).length
    : 0;
  const hasRemote = remoteRes.ok ? remoteRes.stdout.trim().length > 0 : false;

  let unpushedCount = 0;
  if (headRes.ok) {
    if (upstreamRes.ok) {
      const aheadRes = await runGit(projectPath, [
        "rev-list",
        "--count",
        "@{u}..HEAD",
      ]);
      if (aheadRes.ok) {
        unpushedCount = Number.parseInt(aheadRes.stdout.trim(), 10) || 0;
      }
    } else {
      const localOnlyRes = await runGit(projectPath, [
        "rev-list",
        "--count",
        "HEAD",
        "--not",
        "--remotes",
      ]);
      if (localOnlyRes.ok) {
        unpushedCount = Number.parseInt(localOnlyRes.stdout.trim(), 10) || 0;
      }
    }
  }

  const unpushed = unpushedCount > 0;
  const safetyReasons = [];
  if (dirty) safetyReasons.push("dirty working tree");
  if (unpushed) safetyReasons.push(`${unpushedCount} unpushed commit(s)`);
  if (stashes > 0) safetyReasons.push(`${stashes} stash(es)`);

  return {
    isGitRepo: true,
    isWorktree,
    branch,
    dirty,
    unpushed,
    unpushedCount,
    stashes,
    hasRemote,
    isSafeToDelete: safetyReasons.length === 0,
    safetyReasons,
  };
}
