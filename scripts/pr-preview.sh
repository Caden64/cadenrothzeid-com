#!/usr/bin/env bash
set -euo pipefail

: "${FORGEJO_SERVER_URL:?}" "${FORGEJO_REPOSITORY:?}" "${FORGEJO_TOKEN:?}"
[[ ${PR_NUMBER:-} =~ ^[1-9][0-9]*$ ]] || { echo "Invalid PR number" >&2; exit 1; }
branch="previews/pr-$PR_NUMBER"
ref="refs/heads/$branch"
repository="${FORGEJO_SERVER_URL%/}/$FORGEJO_REPOSITORY"
repo_token=$FORGEJO_TOKEN
fork_token=${PREVIEW_REPO_TOKEN:-}
git_user=x-access-token
# Only Git and the Forgejo API client receive a repository credential.
unset FORGEJO_TOKEN GITHUB_TOKEN PREVIEW_REPO_TOKEN
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT

# Scope credentials to this repository and keep them out of git's arguments and config files.
remote_git() {
  PREVIEW_GIT_AUTH="Authorization: Basic $(printf '%s:%s' "$git_user" "$repo_token" | base64 -w0)" \
    git --config-env="http.$remote.extraheader=PREVIEW_GIT_AUTH" "$@"
}

preview_api() {
  PREVIEW_API_TOKEN="$repo_token" PREVIEW_API_USER="$git_user" node --input-type=module - "$@" <<'JS'
const [operation, sha] = process.argv.slice(2);
const { FORGEJO_SERVER_URL, FORGEJO_REPOSITORY, PREVIEW_API_TOKEN, PREVIEW_API_USER, PR_NUMBER } = process.env;
const base = `${FORGEJO_SERVER_URL.replace(/\/$/, "")}/api/v1/repos/${FORGEJO_REPOSITORY}`;
async function request(path, method = "GET", body) {
  const response = await fetch(base + path, {
    method, redirect: "error", signal: AbortSignal.timeout(30000),
    headers: { Authorization: `token ${PREVIEW_API_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Forgejo ${method} ${path} returned ${response.status}`);
  return response.json();
}
if (operation === "state") {
  const pr = await request(`/pulls/${PR_NUMBER}`);
  if (!["open", "closed"].includes(pr.state) || (pr.state === "open" && !/^[a-f0-9]{40}([a-f0-9]{24})?$/.test(pr.head?.sha))) {
    throw new Error("Unexpected pull request state or head revision.");
  }
  const branch = `previews/pr-${PR_NUMBER}`;
  const fork = pr.head?.repo?.id !== pr.base.repo.id;
  const collision = pr.base.ref === branch || (!fork && pr.head.ref === branch);
  console.log(pr.state, pr.head?.sha || "-", collision ? "reserved" : "available", fork ? "fork" : "local");
} else {
  const marker = "<!-- forgejo-portfolio-pr-preview -->";
  const url = `https://pr-${PR_NUMBER}.previews.rothzeid.com`;
  const body = marker + "\n" + (operation === "closed"
    ? "The Cloudflare preview was removed when this pull request closed."
    : `[Open the Cloudflare preview](${url}) for commit \`${sha.slice(0, 12)}\`.`);
  const path = `/issues/${PR_NUMBER}/comments`;
  const authors = ["forgejo-actions", "gitea-actions"];
  if (PREVIEW_API_USER !== "x-access-token") authors.push(PREVIEW_API_USER.toLowerCase());
  for (let page = 1; ; page++) {
    const comments = await request(`${path}?limit=50&page=${page}`);
    const existing = comments.find(c => authors.includes(c.user?.login?.toLowerCase()) && c.body?.startsWith(marker));
    if (existing) {
      if (body !== existing.body) await request(`/issues/comments/${existing.id}`, "PATCH", { body });
      break;
    }
    if (comments.length === 0) {
      if (operation !== "closed") await request(path, "POST", { body });
      break;
    }
  }
}
JS
}

# A delayed event or rerun reconciles the live PR, even after a close or reopen.
initial=$(preview_api state)
read -r state head availability source <<< "$initial"
if [[ $source == fork ]]; then
  : "${fork_token:?Set the PREVIEW_REPO_TOKEN secret for fork previews.}"
  git_user=${FORGEJO_REPOSITORY%%/*}
  repo_token=$fork_token
fi
unset fork_token
owner="Cloudflare preview for $FORGEJO_REPOSITORY#$PR_NUMBER"
bot_email=forgejo-actions@localhost
remote="$repository.git"
advertised=$(remote_git ls-remote --refs "$remote" "$ref")
old=${advertised%%$'\t'*}
if [[ $availability == available && -n $old ]]; then
  remote_git fetch --quiet --no-tags --depth=1 "$remote" "$ref"
  [[ $(git rev-parse FETCH_HEAD) == "$old" ]] || { echo "Preview branch changed during fetch" >&2; exit 1; }
  if [[ $(git show -s --format=%s "$old") != "$owner" || $(git show -s --format=%ae "$old") != "$bot_email" ]]; then
    availability=reserved
  fi
fi
if [[ $availability == reserved ]]; then
  echo "Leaving existing PR base, source, or independently owned branch $branch in place."
fi

if [[ $state == closed ]]; then
  node scripts/pr-worker.mjs delete "$PR_NUMBER"
  if [[ $availability == available && -n $old ]]; then
    remote_git push --force-with-lease="$ref:$old" "$remote" ":$ref"
  fi
else
  # The base repository provides this ref for same-repository and fork pull requests.
  remote_git fetch --quiet --no-tags --depth=1 "$remote" "refs/pull/$PR_NUMBER/head"
  [[ $(git rev-parse FETCH_HEAD) == "$head" ]] || { echo "Pull request head changed during fetch" >&2; exit 1; }
  tree=$(git rev-parse --verify "$head:portfolio/dist")
  [[ $(git cat-file -t "$tree") == tree ]]
  mkdir "$scratch/assets"
  git ls-tree -rz "$tree" > "$scratch/entries"
  # Read blobs directly. PR-controlled symlinks, submodules, filters and archive
  # attributes must never redirect reads outside the static assets directory.
  while IFS= read -r -d '' entry; do
    metadata=${entry%%$'\t'*}
    path=${entry#*$'\t'}
    read -r mode type oid <<< "$metadata"
    if [[ $type != blob || ( $mode != 100644 && $mode != 100755 ) || /$path/ == */../* || /$path/ == */./* || /$path/ == *//* ]]; then
      echo "The preview directory must contain only regular files with relative paths." >&2
      exit 1
    fi
    if [[ $path == */* ]]; then mkdir -p -- "$scratch/assets/${path%/*}"; fi
    git cat-file blob "$oid" > "$scratch/assets/$path"
  done < "$scratch/entries"
  [[ -f $scratch/assets/index.html ]] || { echo "Missing portfolio/dist/index.html" >&2; exit 1; }
  if [[ $availability == available ]]; then
    dist=$(printf '040000 tree %s\tdist\n' "$tree" | git mktree)
    snapshot=$(printf '040000 tree %s\tportfolio\n' "$dist" | git mktree)
    message=$(printf '%s\n\nSource: %s' "$owner" "$head")
    if [[ -z $old || $(git show -s --format=%B "$old") != "$message" || $(git rev-parse "$old^{tree}") != "$snapshot" ]]; then
      parents=()
      if [[ -n $old ]]; then parents=(-p "$old"); fi
      commit=$(git -c user.name=forgejo-actions -c user.email="$bot_email" commit-tree "$snapshot" "${parents[@]}" -m "$message")
      remote_git push --force-with-lease="$ref:$old" "$remote" "$commit:$ref"
    fi
  fi
  node scripts/pr-worker.mjs deploy "$PR_NUMBER" "$scratch/assets"
fi

if [[ $(preview_api state) == "$initial" ]]; then
  preview_api "$state" "$head"
else
  echo "The PR changed during deployment. The newer event will update its preview."
fi
