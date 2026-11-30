import { supportsGithubPool } from '../../src/utils/githubPoolCapability.js';
import type { WorkspaceCredentialSchema } from '../../src/types/workspace.js';

const schema: WorkspaceCredentialSchema = {
  enabled: true,
  values: [{ name: 'github_token' }],
  http: [
    {
      id: 'api',
      url: 'https://api.github.com',
      credential: { value: 'github_token', header: 'Authorization' },
    },
  ],
};

test('only task-adapted GitHub registrations expose pool controls', () => {
  expect(supportsGithubPool('toolathlon::github', schema)).toBe(true);
  expect(supportsGithubPool('another-benchmark::github', schema)).toBe(true);
  expect(supportsGithubPool('atlas::github')).toBe(false);
  expect(supportsGithubPool('atlas::github', { ...schema, connection: true })).toBe(false);
  expect(supportsGithubPool('toolathlon::github', { ...schema, enabled: false })).toBe(false);
  expect(supportsGithubPool('toolathlon::github', { enabled: true, values: schema.values })).toBe(
    false,
  );
  expect(supportsGithubPool('toolathlon::maps', schema)).toBe(false);
  expect(supportsGithubPool('github', schema)).toBe(false);
});
