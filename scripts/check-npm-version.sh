#!/usr/bin/env bash
# Usage: check-npm-version.sh <tag>
# Fails if the tag does not match package.json. Otherwise reports published=true|false.
# Any registry answer other than 200 or 404 is an error, never "not published".
set -euo pipefail

tag="${1:?usage: check-npm-version.sh <tag>}"
name="$(node -p "require('./package.json').name")"
version="$(node -p "require('./package.json').version")"

if [ "$tag" != "v$version" ]; then
  echo "Tag $tag does not match package.json version $version" >&2
  exit 1
fi

registry="${NPM_REGISTRY:-https://registry.npmjs.org}"
status="$(curl -sS -o /dev/null -w '%{http_code}' --retry 3 "$registry/${name/\//%2f}/$version")"

case "$status" in
  200) published=true; echo "$name@$version is already published: skipping npm publish" ;;
  404) published=false; echo "$name@$version is not published yet" ;;
  *) echo "Unexpected registry status $status for $name@$version" >&2; exit 1 ;;
esac

echo "published=$published" >> "${GITHUB_OUTPUT:-/dev/stdout}"
