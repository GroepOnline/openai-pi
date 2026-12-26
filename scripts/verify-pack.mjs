#!/usr/bin/env node
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function verifyPackageManifest(pkg, fileExists = existsSync) {
  assert.equal(typeof pkg.name, "string", "package.json name must be a string");
  assert.match(pkg.name, /^@[a-z0-9-]+\/[a-z0-9-]+$/, `scoped package name expected, got ${pkg.name}`);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/, `semver version expected, got ${pkg.version}`);
  assert.equal(pkg.type, "module", "package.json type must be module");
  assert.equal(pkg.publishConfig?.access, "public", "publishConfig.access must be public");
  assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0, "package.json files must be a non-empty array");

  for (const entry of pkg.files) {
    const clean = entry.replace(/\/$/, "");
    assert.ok(fileExists(clean), `published file entry missing on disk: ${entry}`);
  }

  assert.ok(pkg.exports && typeof pkg.exports === "object", "package.json must define explicit exports");
  for (const [subpath, target] of Object.entries(pkg.exports)) {
    assert.equal(typeof target, "string", `export target for ${subpath} must be a string`);
    const clean = target.replace(/^\.\//, "");
    assert.ok(fileExists(clean), `export target missing on disk: ${subpath} -> ${target}`);
  }

  const piExtensions = pkg.pi?.extensions ?? [];
  assert.ok(Array.isArray(piExtensions) && piExtensions.length > 0, "pi.extensions must list at least one entry point");
  for (const ext of piExtensions) {
    const clean = ext.replace(/^\.\//, "");
    assert.ok(fileExists(clean), `pi extension entry missing on disk: ${ext}`);
  }

  return {
    name: pkg.name,
    version: pkg.version,
    files: pkg.files.length,
    exports: Object.keys(pkg.exports).length,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    const summary = verifyPackageManifest(pkg);
    console.log(`Package manifest OK: ${summary.name}@${summary.version} (${summary.files} files, ${summary.exports} exports)`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
