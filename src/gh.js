import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Query GitHub CLI (`gh`) for PR status associated with a repo's current branch.
 * Fails gracefully if `gh` is unavailable, unauthenticated, or no PR exists.
 * @param {string} projectPath
 * @param {string | null} branch
 * @returns {Promise<{
 *   checked: boolean,
 *   pr: { number: number, state: string, title: string, url: string, mergedAt: string | null } | null,
 *   error: string | null
 * }>}
 */
export async function checkPrStatus(projectPath, branch) {
  if (!branch || branch === "HEAD") {
    return { checked: false, pr: null, error: "no branch checked out" };
  }

  try {
    const { stdout } = await execFileAsync(
      "gh",
      [
        "pr",
        "list",
        "--head",
        branch,
        "--state",
        "all",
        "--json",
        "number,state,title,url,mergedAt",
        "--limit",
        "5",
      ],
      {
        cwd: projectPath,
        windowsHide: true,
        timeout: 15000,
        maxBuffer: 1024 * 1024,
      }
    );

    const parsed = JSON.parse(stdout || "[]");
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return { checked: true, pr: null, error: null };
    }

    // Prefer MERGED or OPEN PR if multiple exist for the branch name.
    const pr =
      parsed.find((item) => item.state === "MERGED") ??
      parsed.find((item) => item.state === "OPEN") ??
      parsed[0];

    return {
      checked: true,
      pr: {
        number: pr.number,
        state: pr.state,
        title: pr.title,
        url: pr.url,
        mergedAt: pr.mergedAt ?? null,
      },
      error: null,
    };
  } catch (err) {
    return {
      checked: false,
      pr: null,
      error: err.stderr?.trim() || err.message || "gh lookup failed",
    };
  }
}
