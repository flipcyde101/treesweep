# treesweep

Scan and safely clean stale project caches, git worktrees, and merged repositories. Zero runtime dependencies, built for Node 24 ESM.

## Usage

```bash
# Scan D:\Codex\Projects (default) for disk usage, caches, and git safety
treesweep scan

# Scan current working directory with custom age threshold and PR checks
treesweep scan --here --older-than 7d --check-prs

# Dry-run: list reclaimable cache/build dirs in projects older than 3d
treesweep clean --caches-only --older-than 3d

# Actually delete stale cache/build dirs
treesweep clean --caches-only --older-than 3d --apply

# Dry-run: list repos with merged/closed PRs (requires gh CLI)
treesweep clean --merged

# Delete merged/closed PR repos (skips dirty, stashed, or unpushed unless --force)
treesweep clean --merged --apply
```

## Features

- **Zero runtime dependencies**: uses `node:fs`, `git`, `gh`, and `node:test`.
- **Dry-run by default**: `clean` never deletes anything without `--apply`.
- **Git safety guardrails**: detects dirty working trees, unpushed commits, stashes, and linked git worktrees. Refuses to delete unsafe repos under `--merged` unless `--force` is passed.
- **Heavyweight cache detection**: identifies `node_modules`, `target`, `.venv`, `dist`, `.next`, `.turbo`, and `.cache*` directories without double-counting nested caches.
- **Machine-readable output**: pass `--json` to any `scan` or `clean` command.

## Testing

```bash
node --test
```

## License

MIT
