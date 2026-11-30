import type { WorkspaceCredentialSchema } from '../types/workspace.js';
import { splitServerKey } from './catalog.js';

/** Task-pool clients require the declared GitHub HTTP credential gateway. */
export function supportsGithubPool(name: string, schema?: WorkspaceCredentialSchema): boolean {
  const identity = splitServerKey(name);
  return (
    !!identity.catalog &&
    identity.name === 'github' &&
    schema?.enabled === true &&
    schema.connection !== true &&
    !!schema.http?.some((binding) => {
      try {
        return (
          binding.id === 'api' &&
          new URL(binding.url).hostname === 'api.github.com' &&
          binding.credential.value === 'github_token'
        );
      } catch {
        return false;
      }
    })
  );
}
