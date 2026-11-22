import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { cleanCaches, cleanMerged } from "./cleaner.js";
import { formatAge, formatBytes, parseDuration } from "./duration.js";
import { DEFAULT_OLDER_THAN, DEFAULT_ROOT_DIR, scanProjects } from "./scanner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_PATH = path.resolve(__dirname, "..", "package.json");

function getVersion() {
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  return pkg.version;
}

export function getHelpText() {
  return `treesweep - Scan and safely clean stale project caches and merged repos

Usage:
  treesweep scan [rootDir] [options]
  treesweep clean [rootDir] --caches-only [options]
  treesweep clean [rootDir] --merged [options]
  treesweep --help | -h
  treesweep --version | -v

Defaults:
  rootDir       ${DEFAULT_ROOT_DIR} (or current working directory with --here)
  --older-than  ${DEFAULT_OLDER_THAN}

Options:
  --here                  Use current working directory as rootDir
  --older-than <dur>      Age threshold (e.g. 3d, 12h, 30m, 2w)
  --check-prs             Cross-check GitHub PR status via gh CLI (scan)
  --caches-only           Target heavyweight cache/build dirs only (clean)
  --merged                Target repos with merged or closed PRs (clean)
  --apply                 Actually delete targets (default is dry-run)
  --force                 Allow deleting dirty/unpushed/stashed repos (--merged)
  --json                  Output machine-readable JSON
  -h, --help              Show this help message
  -v, --version           Show version number
`;
}

function formatScanReport(result) {
  const lines = [];
  lines.push(`Root: ${result.rootDir}`);
  lines.push(
    `Projects: ${result.summary.projectCount} | Total: ${formatBytes(
      result.summary.totalBytes
    )} | Caches: ${formatBytes(result.summary.cacheBytes)} | Older than threshold: ${
      result.summary.olderCount
    }`
  );
  lines.push("");

  if (result.projects.length === 0) {
    lines.push("No project directories found.");
    return lines.join("\n");
  }

  for (const p of result.projects) {
    const flags = [];
    if (p.git.isGitRepo) {
      if (p.git.isWorktree) flags.push("worktree");
      if (p.git.dirty) flags.push("dirty");
      if (p.git.unpushed) flags.push(`unpushed:${p.git.unpushedCount}`);
      if (p.git.stashes > 0) flags.push(`stash:${p.git.stashes}`);
      if (flags.length === 0) flags.push("clean");
    } else {
      flags.push("no-git");
    }
    if (p.isOlderThanThreshold) {
      flags.push(`stale(${formatAge(p.ageMs)})`);
    } else {
      flags.push(`age(${formatAge(p.ageMs)})`);
    }
    if (p.pr) {
      flags.push(`PR#${p.pr.number}:${p.pr.state}`);
    }

    const cacheNames =
      p.cacheDirs.length > 0
        ? ` | caches: ${p.cacheDirs.map((c) => `${c.relativePath}(${formatBytes(c.bytes)})`).join(", ")}`
        : "";

    lines.push(
      `- ${p.name}: ${formatBytes(p.totalBytes)} (cache ${formatBytes(
        p.cacheBytes
      )}) [${flags.join(", ")}]${cacheNames}`
    );
  }

  return lines.join("\n");
}

function formatCleanCachesReport(result) {
  const lines = [];
  const modeLabel = result.dryRun ? "DRY-RUN" : "APPLIED";
  lines.push(`[${modeLabel}] clean --caches-only in ${result.rootDir}`);
  lines.push(
    `Targets: ${result.targets.length} | Reclaimable: ${formatBytes(
      result.totalReclaimableBytes
    )} | Freed: ${formatBytes(result.freedBytes)}`
  );

  if (result.targets.length === 0) {
    lines.push("No stale cache directories matched.");
    return lines.join("\n");
  }

  lines.push("");
  for (const t of result.targets) {
    lines.push(
      `- [${t.action}] ${t.project}/${t.relativePath} (${formatBytes(
        t.bytes
      )}, age ${formatAge(t.ageMs)})`
    );
  }

  if (result.dryRun) {
    lines.push("");
    lines.push("Re-run with --apply to delete these cache directories.");
  }

  return lines.join("\n");
}

function formatCleanMergedReport(result) {
  const lines = [];
  const modeLabel = result.dryRun ? "DRY-RUN" : "APPLIED";
  lines.push(`[${modeLabel}] clean --merged in ${result.rootDir}`);
  lines.push(
    `Candidates: ${result.candidates.length} | Skipped unsafe: ${
      result.skippedUnsafe.length
    } | Reclaimable: ${formatBytes(
      result.totalReclaimableBytes
    )} | Freed: ${formatBytes(result.freedBytes)}`
  );

  if (result.candidates.length === 0) {
    lines.push("No merged or closed PR repositories matched.");
    return lines.join("\n");
  }

  lines.push("");
  for (const c of result.candidates) {
    const reasonText =
      c.safetyReasons.length > 0 ? ` (${c.safetyReasons.join(", ")})` : "";
    lines.push(
      `- [${c.action}] ${c.project} (PR #${c.prNumber} ${c.prState}, ${formatBytes(
        c.bytes
      )})${reasonText}`
    );
  }

  if (result.skippedUnsafe.length > 0 && !result.force) {
    lines.push("");
    lines.push(
      "Some repositories were skipped due to local changes. Pass --force to override."
    );
  }
  if (result.dryRun && result.candidates.some((c) => c.action === "would-delete")) {
    lines.push("Re-run with --apply to delete eligible repositories.");
  }

  return lines.join("\n");
}

/**
 * Execute the CLI with an argument array and return an exit code.
 * @param {string[]} argv
 * @param {{ stdout?: NodeJS.WritableStream, stderr?: NodeJS.WritableStream, cwd?: string }} [io]
 * @returns {Promise<number>}
 */
export async function runCli(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const cwd = io.cwd ?? process.cwd();

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
        here: { type: "boolean", default: false },
        "older-than": { type: "string" },
        json: { type: "boolean", default: false },
        "check-prs": { type: "boolean", default: false },
        "caches-only": { type: "boolean", default: false },
        merged: { type: "boolean", default: false },
        apply: { type: "boolean", default: false },
        force: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    stderr.write(`Error: ${err.message}\n`);
    return 1;
  }

  const { values, positionals } = parsed;

  if (values.help) {
    stdout.write(getHelpText());
    return 0;
  }

  if (values.version) {
    stdout.write(`${getVersion()}\n`);
    return 0;
  }

  const command = positionals[0];
  if (!command) {
    stdout.write(getHelpText());
    return 0;
  }

  const rootDir = positionals[1]
    ? path.resolve(cwd, positionals[1])
    : values.here
      ? cwd
      : DEFAULT_ROOT_DIR;

  if (command === "scan") {
    let olderThanMs;
    try {
      olderThanMs = parseDuration(values["older-than"] ?? DEFAULT_OLDER_THAN);
    } catch (err) {
      stderr.write(`Error: ${err.message}\n`);
      return 1;
    }

    try {
      const result = await scanProjects({
        rootDir,
        olderThanMs,
        checkPrs: values["check-prs"],
      });
      stdout.write(
        values.json
          ? `${JSON.stringify(result, null, 2)}\n`
          : `${formatScanReport(result)}\n`
      );
      return 0;
    } catch (err) {
      stderr.write(`Error: ${err.message}\n`);
      return 1;
    }
  }

  if (command === "clean") {
    const cachesOnly = Boolean(values["caches-only"]);
    const merged = Boolean(values.merged);

    if (cachesOnly === merged) {
      stderr.write(
        "Error: Specify exactly one of --caches-only or --merged for clean.\n"
      );
      return 1;
    }

    if (cachesOnly) {
      let olderThanMs;
      try {
        olderThanMs = parseDuration(values["older-than"] ?? DEFAULT_OLDER_THAN);
      } catch (err) {
        stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      try {
        const result = await cleanCaches({
          rootDir,
          olderThanMs,
          apply: values.apply,
        });
        stdout.write(
          values.json
            ? `${JSON.stringify(result, null, 2)}\n`
            : `${formatCleanCachesReport(result)}\n`
        );
        return result.errors.length > 0 ? 1 : 0;
      } catch (err) {
        stderr.write(`Error: ${err.message}\n`);
        return 1;
      }
    }

    if (merged) {
      try {
        const result = await cleanMerged({
          rootDir,
          apply: values.apply,
          force: values.force,
        });
        stdout.write(
          values.json
            ? `${JSON.stringify(result, null, 2)}\n`
            : `${formatCleanMergedReport(result)}\n`
        );
        return result.errors.length > 0 ? 1 : 0;
      } catch (err) {
        stderr.write(`Error: ${err.message}\n`);
        return 1;
      }
    }
  }

  stderr.write(`Error: Unknown command "${command}". Run treesweep --help.\n`);
  return 1;
}
