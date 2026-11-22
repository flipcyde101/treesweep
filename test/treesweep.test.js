import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, it } from "node:test";
import { promisify } from "node:util";
import { runCli } from "../src/cli.js";
import { parseDuration } from "../src/duration.js";

// Re-import library functions directly from src/index.js for API tests.
import {
  cleanCaches as libCleanCaches,
  cleanMerged as libCleanMerged,
  scanProjects as libScanProjects,
} from "../src/index.js";

const execFileAsync = promisify(execFile);

async function git(cwd, args) {
  await execFileAsync("git", args, { cwd, windowsHide: true });
}

async function configureGitUser(cwd) {
  await git(cwd, ["config", "user.name", "TreeSweep Test"]);
  await git(cwd, ["config", "user.email", "test@treesweep.local"]);
}

async function writeSizedFile(filePath, sizeBytes) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, Buffer.alloc(sizeBytes, "a"));
}

async function exists(targetPath) {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch {
    return false;
  }
}

describe("treesweep integration", () => {
  let tempBase;
  let rootDir;
  let bareRemote;

  beforeEach(async () => {
    tempBase = await fs.mkdtemp(path.join(os.tmpdir(), "treesweep-test-"));
    rootDir = path.join(tempBase, "projects");
    bareRemote = path.join(tempBase, "origin.git");
    await fs.mkdir(rootDir, { recursive: true });

    // Create bare remote with an initial commit via a seed clone.
    await git(tempBase, ["init", "--bare", "origin.git"]);
    const seedDir = path.join(tempBase, "seed");
    await git(tempBase, ["clone", bareRemote, "seed"]);
    await configureGitUser(seedDir);
    await fs.writeFile(path.join(seedDir, "README.md"), "# seed\n");
    await git(seedDir, ["add", "."]);
    await git(seedDir, ["commit", "-m", "initial commit"]);
    await git(seedDir, ["push", "-u", "origin", "HEAD"]);
  });

  afterEach(async () => {
    if (tempBase) {
      await fs.rm(tempBase, { recursive: true, force: true });
    }
  });

  async function cloneProject(name) {
    await git(rootDir, ["clone", bareRemote, name]);
    const dir = path.join(rootDir, name);
    await configureGitUser(dir);
    return dir;
  }

  it("scans repos, detects caches, git safety flags, and worktrees", async () => {
    const cleanDir = await cloneProject("clean-app");
    await fs.writeFile(path.join(cleanDir, ".gitignore"), "node_modules/\n.cache-test/\n");
    await writeSizedFile(path.join(cleanDir, "src", "index.js"), 100);
    await git(cleanDir, ["add", ".gitignore", "src/index.js"]);
    await git(cleanDir, ["commit", "-m", "add app and gitignore"]);
    await git(cleanDir, ["push"]);
    await writeSizedFile(path.join(cleanDir, "node_modules", "pkg", "index.js"), 2048);
    await writeSizedFile(path.join(cleanDir, ".cache-test", "data.bin"), 1024);

    const dirtyDir = await cloneProject("dirty-app");
    await fs.writeFile(path.join(dirtyDir, "untracked.txt"), "dirty\n");

    const unpushedDir = await cloneProject("unpushed-app");
    await fs.writeFile(path.join(unpushedDir, "feature.txt"), "work\n");
    await git(unpushedDir, ["add", "feature.txt"]);
    await git(unpushedDir, ["commit", "-m", "local unpushed commit"]);

    const stashedDir = await cloneProject("stashed-app");
    await fs.writeFile(path.join(stashedDir, "README.md"), "modified\n");
    await git(stashedDir, ["stash", "push", "-m", "wip"]);

    // Create a linked worktree inside rootDir.
    await git(cleanDir, ["worktree", "add", path.join(rootDir, "wt-branch"), "-b", "wt-branch"]);

    const nowMs = Date.now() + parseDuration("5d");
    const scan = await libScanProjects({
      rootDir,
      olderThanMs: parseDuration("3d"),
      nowMs,
    });

    assert.equal(scan.summary.projectCount, 5);
    assert.equal(scan.summary.dirtyCount, 1);
    assert.equal(scan.summary.unpushedCount, 1);
    assert.equal(scan.summary.worktreeCount, 1);

    const byName = new Map(scan.projects.map((p) => [p.name, p]));

    const cleanProj = byName.get("clean-app");
    assert.equal(cleanProj.git.dirty, false);
    assert.equal(cleanProj.git.unpushed, false);
    assert.equal(cleanProj.git.stashes, 0);
    assert.equal(cleanProj.git.isWorktree, false);
    assert.equal(cleanProj.cacheBytes, 3072);
    assert.deepEqual(
      cleanProj.cacheDirs.map((c) => c.name).sort(),
      [".cache-test", "node_modules"]
    );

    const dirtyProj = byName.get("dirty-app");
    assert.equal(dirtyProj.git.dirty, true);
    assert.equal(dirtyProj.git.isSafeToDelete, false);

    const unpushedProj = byName.get("unpushed-app");
    assert.equal(unpushedProj.git.unpushed, true);
    assert.equal(unpushedProj.git.unpushedCount, 1);
    assert.equal(unpushedProj.git.isSafeToDelete, false);

    const stashedProj = byName.get("stashed-app");
    assert.equal(stashedProj.git.stashes, 1);
    assert.equal(stashedProj.git.isSafeToDelete, false);

    const wtProj = byName.get("wt-branch");
    assert.equal(wtProj.git.isWorktree, true);
  });

  it("clean --caches-only is dry-run by default and deletes only with --apply", async () => {
    const staleDir = await cloneProject("stale-app");
    await writeSizedFile(path.join(staleDir, "src", "app.js"), 128);
    await writeSizedFile(path.join(staleDir, "node_modules", "dep", "a.js"), 4096);
    await writeSizedFile(path.join(staleDir, ".cache-test", "b.bin"), 1024);

    const freshDir = await cloneProject("fresh-app");
    await writeSizedFile(path.join(freshDir, "node_modules", "dep", "a.js"), 4096);

    // Set staleDir mtime to 5 days ago, freshDir to now.
    const nowMs = Date.now();
    const fiveDaysAgo = new Date(nowMs - parseDuration("5d"));
    await fs.utimes(staleDir, fiveDaysAgo, fiveDaysAgo);

    // Dry-run first.
    const dryRun = await libCleanCaches({
      rootDir,
      olderThanMs: parseDuration("3d"),
      apply: false,
      nowMs,
    });

    assert.equal(dryRun.dryRun, true);
    assert.equal(dryRun.targets.length, 2);
    assert.equal(dryRun.totalReclaimableBytes, 5120);
    assert.equal(dryRun.freedBytes, 0);
    assert.equal(await exists(path.join(staleDir, "node_modules")), true);
    assert.equal(await exists(path.join(staleDir, ".cache-test")), true);
    assert.equal(await exists(path.join(freshDir, "node_modules")), true);

    // Apply deletion.
    const applied = await libCleanCaches({
      rootDir,
      olderThanMs: parseDuration("3d"),
      apply: true,
      nowMs,
    });

    assert.equal(applied.dryRun, false);
    assert.equal(applied.freedBytes, 5120);
    assert.equal(await exists(path.join(staleDir, "node_modules")), false);
    assert.equal(await exists(path.join(staleDir, ".cache-test")), false);
    assert.equal(await exists(path.join(staleDir, "src", "app.js")), true);
    assert.equal(await exists(path.join(freshDir, "node_modules")), true);
  });

  it("clean --merged enforces dry-run and --force guardrails", async () => {
    const cleanDir = await cloneProject("merged-clean");
    const dirtyDir = await cloneProject("merged-dirty");
    await fs.writeFile(path.join(dirtyDir, "scratch.txt"), "unsaved\n");

    const unpushedDir = await cloneProject("merged-unpushed");
    await fs.writeFile(path.join(unpushedDir, "local.txt"), "local\n");
    await git(unpushedDir, ["add", "local.txt"]);
    await git(unpushedDir, ["commit", "-m", "unpushed"]);

    const openDir = await cloneProject("open-pr");

    const prMap = {
      "merged-clean": { number: 10, state: "MERGED", title: "Done", url: "https://example.com/10", mergedAt: "2026-01-01T00:00:00Z" },
      "merged-dirty": { number: 11, state: "MERGED", title: "Dirty", url: "https://example.com/11", mergedAt: "2026-01-01T00:00:00Z" },
      "merged-unpushed": { number: 12, state: "CLOSED", title: "Closed", url: "https://example.com/12", mergedAt: null },
      "open-pr": { number: 13, state: "OPEN", title: "Active", url: "https://example.com/13", mergedAt: null },
    };

    const mockPrChecker = async (projectPath) => {
      const name = path.basename(projectPath);
      return { checked: true, pr: prMap[name] ?? null, error: null };
    };

    // Dry-run: nothing deleted.
    const dry = await libCleanMerged({
      rootDir,
      apply: false,
      force: false,
      prChecker: mockPrChecker,
    });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.candidates.length, 3);
    assert.equal(dry.skippedUnsafe.length, 2);
    assert.equal(dry.deletedRepos.length, 0);
    assert.equal(await exists(cleanDir), true);
    assert.equal(await exists(dirtyDir), true);
    assert.equal(await exists(unpushedDir), true);
    assert.equal(await exists(openDir), true);

    // Apply without --force: deletes only merged-clean.
    const appliedSafe = await libCleanMerged({
      rootDir,
      apply: true,
      force: false,
      prChecker: mockPrChecker,
    });
    assert.equal(appliedSafe.deletedRepos.length, 1);
    assert.equal(appliedSafe.skippedUnsafe.length, 2);
    assert.equal(await exists(cleanDir), false);
    assert.equal(await exists(dirtyDir), true);
    assert.equal(await exists(unpushedDir), true);
    assert.equal(await exists(openDir), true);

    // Apply with --force: deletes remaining unsafe merged/closed repos.
    const appliedForce = await libCleanMerged({
      rootDir,
      apply: true,
      force: true,
      prChecker: mockPrChecker,
    });
    assert.equal(appliedForce.deletedRepos.length, 2);
    assert.equal(await exists(dirtyDir), false);
    assert.equal(await exists(unpushedDir), false);
    assert.equal(await exists(openDir), true);
  });

  it("CLI supports --help, --version, scan --json, and rejects invalid clean flags", async () => {
    const captureIo = () => {
      let out = "";
      let err = "";
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      stdout.on("data", (chunk) => {
        out += chunk.toString();
      });
      stderr.on("data", (chunk) => {
        err += chunk.toString();
      });
      return {
        io: { stdout, stderr, cwd: rootDir },
        getOut: () => out,
        getErr: () => err,
      };
    };

    const helpCap = captureIo();
    assert.equal(await runCli(["--help"], helpCap.io), 0);
    assert.match(helpCap.getOut(), /treesweep scan/);

    const verCap = captureIo();
    assert.equal(await runCli(["--version"], verCap.io), 0);
    assert.match(verCap.getOut().trim(), /^\d+\.\d+\.\d+$/);

    await cloneProject("cli-app");
    const scanCap = captureIo();
    assert.equal(await runCli(["scan", rootDir, "--json"], scanCap.io), 0);
    const parsed = JSON.parse(scanCap.getOut());
    assert.equal(parsed.summary.projectCount, 1);

    const badCleanCap = captureIo();
    assert.equal(await runCli(["clean", rootDir], badCleanCap.io), 1);
    assert.match(badCleanCap.getErr(), /Specify exactly one/);
  });

  it("contains zero em dashes (U+2014) across repository files", async () => {
    const repoRoot = path.resolve(import.meta.dirname, "..");
    const filesToCheck = [
      "package.json",
      "README.md",
      "bin/treesweep.js",
      "src/index.js",
      "src/cli.js",
      "src/duration.js",
      "src/fs-utils.js",
      "src/git.js",
      "src/gh.js",
      "src/scanner.js",
      "src/cleaner.js",
      "test/duration.test.js",
      "test/treesweep.test.js",
    ];

    for (const rel of filesToCheck) {
      const content = await fs.readFile(path.join(repoRoot, rel), "utf8");
      assert.equal(
        content.includes("\u2014"),
        false,
        `Found U+2014 em dash in ${rel}`
      );
    }
  });
});
