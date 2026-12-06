#!/usr/bin/env bash
# Usage: check-release-tag.sh <tag> <package.json>
#
# Succeeds, printing `ref=refs/tags/<tag>` (a line for $GITHUB_OUTPUT), when
# <tag> is `vX.Y.Z` (with an optional `-prerelease` part) and X.Y.Z is the
# `version` of <package.json>. Fails with a message otherwise.
set -euo pipefail

tag="${1:?usage: check-release-tag.sh <tag> <package.json>}"
package="${2:?usage: check-release-tag.sh <tag> <package.json>}"

if [[ ! "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "'$tag' is not a release tag (expected vX.Y.Z)" >&2
  exit 1
fi

version=$(node -p "require(require('node:path').resolve(process.argv[1])).version" "$package")
if [ "${tag#v}" != "$version" ]; then
  echo "Tag $tag does not match the package version $version" >&2
  exit 1
fi

echo "ref=refs/tags/$tag"
