/**
 * FRIDAY · runtime product version.
 *
 * Canonical identity lives in config/friday-version.json (extraResources when
 * packaged). package.json `version` is the npm/electron-builder SemVer encoding
 * and must not be shown to the owner when it differs from the public version.
 *
 * Never falls back to 0.0.0. If the canonical file cannot be read, this module
 * throws so a release cannot silently advertise the wrong number.
 */
const fs = require("node:fs");
const path = require("node:path");
// The release engine is a 150 KB script: it is read the first time an identity is asked for, not when this file loads.
const engine = () => require("./release-engine-loader.cjs").releaseEngine();
const resourcePaths = require("./resource-paths.cjs");

function packagedCanonical() {
  try {
    const file = resourcePaths.resolveConfigFile("friday-version.json");
    if (!file) return null;
    return engine().identityFromCanonical(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

function identity() {
  const packaged = packagedCanonical();
  if (packaged) return packaged;
  const fromRepo = engine().readCanonicalIdentity();
  if (fromRepo) return fromRepo;
  throw new Error(
    "ERROR: Unable to resolve canonical FRIDAY version (config/friday-version.json).",
  );
}

function displayVersion() {
  return identity().releaseVersion;
}

function npmVersion() {
  return identity().npmVersion;
}

module.exports = {
  identity,
  displayVersion,
  npmVersion,
};
