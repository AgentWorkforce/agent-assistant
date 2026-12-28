import { describe, expect, it } from 'vitest';

import { GITHUB_PATH_ROOT, githubPullRequestPath, githubRepoPrefix } from './vfs-paths.js';

describe('vfs paths', () => {
  it('builds GitHub paths with encoded segments', () => {
    expect(GITHUB_PATH_ROOT).toBe('/github');
    expect(githubRepoPrefix('acme', 'a/b c')).toBe('/github/repos/acme/a%2Fb%20c');
    expect(githubPullRequestPath('acme', 'app', '42')).toBe('/github/repos/acme/app/pulls/42/meta.json');
  });
});
