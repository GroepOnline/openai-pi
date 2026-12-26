#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function parseSemver(input) {
  if (typeof input !== "string") return null;
  const match = SEMVER_RE.exec(input.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function formatVersion({ major, minor, patch }) {
  return `${major}.${minor}.${patch}`;
}

export function compareSemver(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

/**
 * Resolve the next release tag for a push landing on main.
 *
 * - If HEAD already has a vX.Y.Z tag, return alreadyTagged=true with that tag.
 * - If v<packageVersion> does not exist yet in existingTags, use v<packageVersion>.
 * - Otherwise, bump patch above max(packageVersion, highest existing vX.Y.Z tag)
 *   so every push landing on main still produces a deterministic release.
 */
export function resolveReleaseVersion({
  packageVersion,
  existingTags = [],
  headTags = [],
}) {
  const pkg = parseSemver(packageVersion);
  if (!pkg) {
    throw new Error(`Invalid package.json version: ${String(packageVersion)}`);
  }

  const headSemverTags = headTags
    .map((tag) => ({ tag, parsed: parseSemver(tag) }))
    .filter((entry) => entry.parsed && entry.tag.startsWith("v"))
    .sort((a, b) => compareSemver(b.parsed, a.parsed));

  if (headSemverTags.length > 0) {
    const current = headSemverTags[0];
    return {
      version: formatVersion(current.parsed),
      tag: current.tag,
      autoBumped: false,
      alreadyTagged: true,
    };
  }

  const existingSet = new Set(existingTags);
  const pkgVersionStr = formatVersion(pkg);
  const pkgTag = `v${pkgVersionStr}`;

  if (!existingSet.has(pkgTag)) {
    return {
      version: pkgVersionStr,
      tag: pkgTag,
      autoBumped: false,
      alreadyTagged: false,
    };
  }

  let highest = pkg;
  for (const tag of existingTags) {
    if (!tag.startsWith("v")) continue;
    const parsed = parseSemver(tag);
    if (parsed && compareSemver(parsed, highest) > 0) {
      highest = parsed;
    }
  }

  const next = {
    major: highest.major,
    minor: highest.minor,
    patch: highest.patch + 1,
  };
  const nextVersion = formatVersion(next);
  return {
    version: nextVersion,
    tag: `v${nextVersion}`,
    autoBumped: true,
    alreadyTagged: false,
  };
}

function gitLines(args) {
  const out = execFileSync("git", args, { encoding: "utf8" }).trim();
  return out ? out.split("\n").map((line) => line.trim()).filter(Boolean) : [];
}

function main() {
  const argv = process.argv.slice(2);
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const existingTags = gitLines(["tag", "--list", "v*"]);
  const headTags = gitLines(["tag", "--points-at", "HEAD", "--list", "v*"]);
  const resolved = resolveReleaseVersion({
    packageVersion: pkg.version,
    existingTags,
    headTags,
  });

  if (argv.includes("--github-output") && process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      [
        `version=${resolved.version}`,
        `tag=${resolved.tag}`,
        `auto_bumped=${resolved.autoBumped}`,
        `already_tagged=${resolved.alreadyTagged}`,
      ].join("\n") + "\n",
    );
  }

  console.log(JSON.stringify(resolved));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
