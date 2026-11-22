import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatAge, formatBytes, parseDuration } from "../src/duration.js";

describe("duration and formatting utilities", () => {
  it("parses valid duration strings", () => {
    assert.equal(parseDuration("0s"), 0);
    assert.equal(parseDuration("10s"), 10_000);
    assert.equal(parseDuration("5m"), 5 * 60_000);
    assert.equal(parseDuration("2h"), 2 * 3_600_000);
    assert.equal(parseDuration("3d"), 3 * 86_400_000);
    assert.equal(parseDuration("1w"), 7 * 86_400_000);
    assert.equal(parseDuration(" 1.5d "), 1.5 * 86_400_000);
  });

  it("throws on invalid duration strings", () => {
    assert.throws(() => parseDuration("3"), /Invalid duration/);
    assert.throws(() => parseDuration("abc"), /Invalid duration/);
    assert.throws(() => parseDuration("-1d"), /Invalid duration/);
    assert.throws(() => parseDuration(123), /expected string/);
  });

  it("formats bytes cleanly", () => {
    assert.equal(formatBytes(0), "0 B");
    assert.equal(formatBytes(512), "512 B");
    assert.equal(formatBytes(1024), "1.0 KB");
    assert.equal(formatBytes(1024 * 1024 * 2.5), "2.5 MB");
  });

  it("formats ages cleanly", () => {
    assert.equal(formatAge(5000), "5s");
    assert.equal(formatAge(120_000), "2m");
    assert.equal(formatAge(3 * 3_600_000), "3h");
    assert.equal(formatAge(4 * 86_400_000), "4d");
  });
});
