#!/bin/sh
# Re-resolve the pinned Python packages of every service to the newest
# versions pyproject.toml allows, and rewrite services/<svc>/constraints.txt.
#
# Nothing is deployed and no image is rebuilt: this only changes the files.
# Afterwards: read `git diff`, run `make test`, build, and deploy on purpose.
#
# Each service is resolved inside the base image its own Dockerfile names, so
# the pins are right for the Python and the platform the service runs on.
#
# The two other pins are changed by hand, in the files themselves:
#   - the base images: the `FROM <image>:<version>@sha256:<digest>` line of
#     each services/*/Dockerfile. Find a tag's digest with
#       docker buildx imagetools inspect <image>:<version>
#   - the images compose pulls: deploy/docker-compose.yml, each with a comment
#     saying whether it is pinned and why.
set -eu
cd "$(dirname "$0")/.."

for svc in bot guardian token-minter; do
  dir="services/$svc"
  base=$(sed -n 's/^FROM //p' "$dir/Dockerfile" | head -n 1)
  name=$(sed -n 's/^name = "\(.*\)"$/\1/p' "$dir/pyproject.toml" | head -n 1)
  header=$(grep '^#' "$dir/constraints.txt")
  echo "resolving $svc ($name) in $base" >&2
  # The source is mounted read-only and copied, so the build leaves nothing
  # behind in the repository.
  pins=$(docker run --rm -v "$PWD/$dir":/src:ro "$base" sh -c '
    cp -r /src /tmp/project &&
    pip install --quiet --no-cache-dir --root-user-action=ignore /tmp/project >&2 &&
    pip freeze --exclude "$1"' sh "$name" | sort -f)
  [ -n "$pins" ] || { echo "no packages resolved for $svc; file left unchanged" >&2; exit 1; }
  printf '%s\n%s\n' "$header" "$pins" > "$dir/constraints.txt"
done
echo "done — review with: git diff -- 'services/*/constraints.txt'" >&2
