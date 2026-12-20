#!/bin/sh
# Publish the current package.json version to npm.
#
# Authentication uses the org NPM_TOKEN secret (written into .npmrc as
# NODE_AUTH_TOKEN by setup-node), while id-token: write is kept on the publish
# job so OIDC trusted publishing can take over once configured on npmjs.com.
#
# Idempotent: skips if that version is already on the registry.
# Only an exact npm not-found (E404) is treated as "absent"; other view
# failures (auth, network, 5xx) abort without publishing.
set -eu

PACKAGE="$(node -p "require('./package.json').name")"
VERSION="$(node -p "require('./package.json').version")"
SPEC="${PACKAGE}@${VERSION}"

view_out="$(mktemp)"
view_err="$(mktemp)"
publish_err="$(mktemp)"
trap 'rm -f "$view_out" "$view_err" "$publish_err"' EXIT

set +e
npm view "$SPEC" version >"$view_out" 2>"$view_err"
view_status=$?
set -e

if [ -s "$view_out" ]; then
  echo "${VERSION} is already on npm; skip publish"
else
  if grep -Eqi 'E404|404 Not Found|code E404|is not in this registry' "$view_err" "$view_out"; then
    set +e
    npm publish --ignore-scripts --access public 2>"$publish_err"
    publish_status=$?
    set -e
    cat "$publish_err" >&2
    if [ "$publish_status" -ne 0 ]; then
      if npm view "$SPEC" version 2>/dev/null | grep -q .; then
        echo "${VERSION} appeared on npm during publish; skip"
      elif grep -Eqi 'cannot publish over|previously published' "$publish_err"; then
        echo "${VERSION} is already on npm; skip publish"
      else
        if grep -Eqi 'EOTP' "$publish_err"; then
          echo "npm requires 2FA/OTP for this publish: replace NPM_TOKEN with a granular token that bypasses 2FA or configure OIDC trusted publishing." >&2
        elif grep -Eqi 'E404|404 Not Found|ENEEDAUTH|E401' "$publish_err"; then
          echo "npm rejected the publish as unauthenticated (revoked/read-only NPM_TOKEN or no trusted publisher for ${PACKAGE} in GroepOnline/openai-pi release.yml)." >&2
        fi
        exit "$publish_status"
      fi
    fi
  else
    echo "npm view ${SPEC} failed (status ${view_status}); not publishing." >&2
    cat "$view_err" >&2
    exit "$view_status"
  fi
fi

echo "npm: https://www.npmjs.com/package/${PACKAGE}"
echo "pi.dev: https://pi.dev/packages/${PACKAGE}"
