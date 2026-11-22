const UNIT_MS = {
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
  w: 7 * 24 * 60 * 60 * 1000,
};

/**
 * Parse a duration string like "3d", "12h", "30m", "10s", or "2w" into milliseconds.
 * @param {string} value
 * @returns {number}
 */
export function parseDuration(value) {
  if (typeof value !== "string") {
    throw new Error(`Invalid duration: expected string, got ${typeof value}`);
  }
  const trimmed = value.trim().toLowerCase();
  const match = /^(\d+(?:\.\d+)?)(s|m|h|d|w)$/.exec(trimmed);
  if (!match) {
    throw new Error(
      `Invalid duration "${value}". Expected format like 3d, 12h, 30m, 10s, or 2w.`
    );
  }
  const amount = Number(match[1]);
  const unit = match[2];
  return Math.round(amount * UNIT_MS[unit]);
}

/**
 * Format a byte count into a human-readable string.
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const formatted = idx === 0 ? String(Math.round(value)) : value.toFixed(1);
  return `${formatted} ${units[idx]}`;
}

/**
 * Format an age in milliseconds into a compact string like "5d" or "3h".
 * @param {number} ms
 * @returns {string}
 */
export function formatAge(ms) {
  if (!Number.isFinite(ms) || ms < 0) {
    return "0s";
  }
  if (ms < UNIT_MS.m) {
    return `${Math.floor(ms / UNIT_MS.s)}s`;
  }
  if (ms < UNIT_MS.h) {
    return `${Math.floor(ms / UNIT_MS.m)}m`;
  }
  if (ms < UNIT_MS.d) {
    return `${Math.floor(ms / UNIT_MS.h)}h`;
  }
  return `${Math.floor(ms / UNIT_MS.d)}d`;
}
