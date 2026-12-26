import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseSemver, compareSemver, resolveReleaseVersion } from "../scripts/resolve-release-version.mjs";
import { verifyPackageManifest } from "../scripts/verify-pack.mjs";

test("parseSemver and compareSemver handle v-prefixed and bare semver strings", () => {
  assert.deepEqual(parseSemver("0.8.0"), { major: 0, minor: 8, patch: 0 });
  assert.deepEqual(parseSemver("v1.2.10"), { major: 1, minor: 2, patch: 10 });
  assert.equal(parseSemver("v1.2.0-beta.1"), null);
  assert.equal(parseSemver("latest"), null);
  assert.ok(compareSemver(parseSemver("0.8.1"), parseSemver("0.8.0")) > 0);
  assert.ok(compareSemver(parseSemver("1.0.0"), parseSemver("0.9.9")) > 0);
  assert.equal(compareSemver(parseSemver("0.8.0"), parseSemver("v0.8.0")), 0);
});

test("resolveReleaseVersion uses package.json version when untagged", () => {
  const result = resolveReleaseVersion({
    packageVersion: "0.8.0",
    existingTags: ["v0.1.0", "v0.5.0", "v0.7.0"],
    headTags: [],
  });
  assert.deepEqual(result, {
    version: "0.8.0",
    tag: "v0.8.0",
    autoBumped: false,
    alreadyTagged: false,
  });
});

test("resolveReleaseVersion auto-bumps patch when package.json version is already tagged", () => {
  const result = resolveReleaseVersion({
    packageVersion: "0.8.0",
    existingTags: ["v0.7.0", "v0.8.0"],
    headTags: [],
  });
  assert.deepEqual(result, {
    version: "0.8.1",
    tag: "v0.8.1",
    autoBumped: true,
    alreadyTagged: false,
  });
});

test("resolveReleaseVersion bumps above highest existing tag when tags are ahead of package.json", () => {
  const result = resolveReleaseVersion({
    packageVersion: "0.8.0",
    existingTags: ["v0.8.0", "v0.8.1", "v0.8.4", "notes"],
    headTags: [],
  });
  assert.deepEqual(result, {
    version: "0.8.5",
    tag: "v0.8.5",
    autoBumped: true,
    alreadyTagged: false,
  });
});

test("resolveReleaseVersion is idempotent when HEAD already carries a vX.Y.Z tag", () => {
  const result = resolveReleaseVersion({
    packageVersion: "0.8.0",
    existingTags: ["v0.7.0", "v0.8.0"],
    headTags: ["v0.8.0"],
  });
  assert.deepEqual(result, {
    version: "0.8.0",
    tag: "v0.8.0",
    autoBumped: false,
    alreadyTagged: true,
  });
});

test("resolveReleaseVersion rejects invalid package.json versions", () => {
  assert.throws(
    () => resolveReleaseVersion({ packageVersion: "0.8.0-rc1", existingTags: [] }),
    /Invalid package\.json version/,
  );
});

test("verifyPackageManifest validates live package.json exports and published files", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const summary = verifyPackageManifest(pkg);
  assert.equal(summary.name, "@groeponline/openai-pi");
  assert.ok(summary.exports >= 5);
  assert.ok(summary.files >= 5);
});
