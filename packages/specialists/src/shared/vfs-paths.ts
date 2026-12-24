/**
 * VFS path helpers for the GitHub layout the specialists read.
 *
 * They match `@relayfile/adapter-github/path-mapper` 0.1.20. They are kept here
 * because installing the adapter for these few pure functions also installs its
 * SDK and platform binaries.
 */

export const GITHUB_PATH_ROOT = '/github';

export function githubRepoPrefix(owner: string, repo: string): string {
  return `${GITHUB_PATH_ROOT}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

export function githubPullRequestPath(owner: string, repo: string, number: string): string {
  return `${githubRepoPrefix(owner, repo)}/pulls/${number.trim()}/meta.json`;
}
