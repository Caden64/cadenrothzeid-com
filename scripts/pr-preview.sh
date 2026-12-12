#!/usr/bin/env bash
set -euo pipefail

: "${GITHUB_SERVER_URL:?}" "${GITHUB_REPOSITORY:?}" "${GITHUB_TOKEN:?}"
[[ ${PR_NUMBER:-} =~ ^[1-9][0-9]*$ ]] || { echo "Invalid PR number" >&2; exit 1; }
branch="previews/pr-$PR_NUMBER"
ref="refs/heads/$branch"
repository="${GITHUB_SERVER_URL%/}/$GITHUB_REPOSITORY"
repo_token=$GITHUB_TOKEN
fork_token=${PREVIEW_REPO_TOKEN:-}
git_user=x-access-token
# Only Git and the GitHub API client receive a repository credential.
unset GITHUB_TOKEN PREVIEW_REPO_TOKEN
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT

# Scope credentials to this repository and keep them out of git's arguments and config files.
remote_git() {
  PREVIEW_GIT_AUTH="Authorization: Basic $(printf '%s:%s' "$git_user" "$repo_token" | base64 -w0)" \
    git --config-env="http.$remote.extraheader=PREVIEW_GIT_AUTH" "$@"
}

preview_api() {
  PREVIEW_API_TOKEN="$repo_token" PREVIEW_API_USER="$git_user" node --input-type=module - "$@" <<'JS'
import { requestJson } from "./scripts/deployment-api.mjs";

const [operation, sha] = process.argv.slice(2);
const { GITHUB_API_URL, GITHUB_REPOSITORY, PREVIEW_API_TOKEN, PREVIEW_API_USER, PR_NUMBER } = process.env;
const api = (GITHUB_API_URL || "https://api.github.com").replace(/\/$/, "");
const base = `${api}/repos/${GITHUB_REPOSITORY}`;
function request(path, method = "GET", body) {
  return requestJson(base + path, {
    method,
    headers: {
      Authorization: `Bearer ${PREVIEW_API_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  }, { service: "GitHub", path });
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
    : operation === "fork"
    ? "Pull requests from forks get no Cloudflare preview: CI builds the site and never runs fork code."
    : `[Open the Cloudflare preview](${url}) for commit \`${sha.slice(0, 12)}\`.`);
  const path = `/issues/${PR_NUMBER}/comments`;
  // Keep the old bot logins so a comment written before the GitHub Actions move is updated in place.
  const authors = ["github-actions[bot]", "github-actions", "forgejo-actions", "gitea-actions"];
  if (PREVIEW_API_USER !== "x-access-token") authors.push(PREVIEW_API_USER.toLowerCase());
  for (let page = 1; ; page++) {
    if (page > 100) throw new Error("Preview comment search exceeded 100 pages.");
    const comments = await request(`${path}?per_page=50&page=${page}`);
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
if [[ $state == open && -n ${EXPECTED_PR_HEAD:-} && $head != "$EXPECTED_PR_HEAD" ]] ||
   [[ -n ${EXPECTED_PR_STATE:-} && $state != "$EXPECTED_PR_STATE" ]]; then
  echo "The PR changed since this run was queued. Its newer event will reconcile the preview."
  exit 0
fi
if [[ $source == fork ]]; then
  : "${fork_token:?Set the PREVIEW_REPO_TOKEN secret for fork previews.}"
  git_user=${GITHUB_REPOSITORY%%/*}
  repo_token=$fork_token
fi
unset fork_token
owner="Cloudflare preview for $GITHUB_REPOSITORY#$PR_NUMBER"
# Existing preview commits use this author. A new email would look like someone else's branch.
bot_email=forgejo-actions@localhost
remote="$repository.git"

inspect_preview_branch() {
  local advertised old="" branch_availability=$availability
  if [[ $branch_availability == available ]]; then
    advertised=$(remote_git ls-remote --refs "$remote" "$ref")
    old=${advertised%%$'\t'*}
    if [[ -n $old ]]; then
      remote_git fetch --quiet --no-tags --depth=1 "$remote" "$ref"
      [[ $(git rev-parse FETCH_HEAD) == "$old" ]] || { echo "Preview branch changed during fetch" >&2; exit 1; }
      if [[ $(git show -s --format=%s "$old") != "$owner" || $(git show -s --format=%ae "$old") != "$bot_email" ]]; then
        branch_availability=reserved
      fi
    fi
  fi
  printf '%s\t%s\n' "$branch_availability" "$old" > "$scratch/branch-info"
}

if [[ $state == closed ]]; then
  delete_status=0
  branch_status=0
  inspect_preview_branch &
  branch_pid=$!
  node scripts/pr-worker.mjs delete "$PR_NUMBER" || delete_status=$?
  wait "$branch_pid" || branch_status=$?
  (( delete_status == 0 )) || exit "$delete_status"
  (( branch_status == 0 )) || exit "$branch_status"
  IFS=$'\t' read -r availability old < "$scratch/branch-info"
  if [[ $availability == reserved ]]; then
    echo "Leaving existing PR base, source, or independently owned branch $branch in place."
  elif [[ $availability == available && -n $old ]]; then
    remote_git push --force-with-lease="$ref:$old" "$remote" ":$ref"
  fi
  current=$(preview_api state)
  if [[ $current == "$initial" ]]; then
    preview_api "$state" "$head"
  else
    echo "The PR changed during deployment. The newer event will update its preview."
  fi
elif [[ $source == fork ]]; then
  # portfolio/dist is not committed, and building fork code with deployment secrets is unsafe.
  preview_api fork "$head"
else
  # The workflow built portfolio/dist from this exact checkout. Record it in a throwaway index
  # so the deployment and the preview branch use the same Git tree. `git add` fails if the
  # build is missing.
  GIT_INDEX_FILE="$scratch/index" git add --force -- portfolio/dist
  snapshot=$(GIT_INDEX_FILE="$scratch/index" git write-tree)
  tree=$(git rev-parse --verify "$snapshot:portfolio/dist")
  [[ $(git cat-file -t "$tree") == tree ]]
  # Overlap preview-branch inspection with single-copy tree extraction and Cloudflare deploy.
  deploy_status=0
  branch_status=0
  inspect_preview_branch &
  branch_pid=$!
  node scripts/pr-worker.mjs deploy-tree "$PR_NUMBER" "$tree" || deploy_status=$?
  wait "$branch_pid" || branch_status=$?
  (( deploy_status == 0 )) || exit "$deploy_status"
  (( branch_status == 0 )) || exit "$branch_status"
  IFS=$'\t' read -r availability old < "$scratch/branch-info"
  if [[ $availability == reserved ]]; then
    echo "Leaving existing PR base, source, or independently owned branch $branch in place."
  fi
  current=$(preview_api state)
  if [[ $current == "$initial" ]]; then
    push_pid=""
    if [[ $availability == available ]]; then
      message=$(printf '%s\n\nSource: %s' "$owner" "$head")
      if [[ -z $old || $(git show -s --format=%B "$old") != "$message" || $(git rev-parse "$old^{tree}") != "$snapshot" ]]; then
        parents=()
        if [[ -n $old ]]; then parents=(-p "$old"); fi
        commit=$(git -c user.name=forgejo-actions -c user.email="$bot_email" commit-tree "$snapshot" "${parents[@]}" -m "$message")
        remote_git push --force-with-lease="$ref:$old" "$remote" "$commit:$ref" &
        push_pid=$!
      fi
    fi
    comment_status=0
    push_status=0
    preview_api "$state" "$head" || comment_status=$?
    if [[ -n $push_pid ]]; then
      wait "$push_pid" || push_status=$?
    fi
    (( push_status == 0 )) || exit "$push_status"
    (( comment_status == 0 )) || exit "$comment_status"
  else
    echo "The PR changed during deployment. The newer event will update its preview."
  fi
fi
