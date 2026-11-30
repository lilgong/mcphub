import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { getServerDao } from '../dao/DaoFactory.js';
import { accessWorkspaceRun, WorkspaceError } from '../services/workspaceService.js';
import { canUseWorkspace } from './workspaceController.js';
import { getUserGroupPolicy, userGroupAllows } from '../services/userGroupService.js';
import {
  acquireGithubTask,
  releaseGithubTask,
  githubPoolConfig,
  githubPoolSummary,
  GithubPoolConflict,
  saveGithubPool,
} from '../services/githubPoolService.js';
import { githubThrottleStore } from '../services/githubThrottleStore.js';
import { requestHttpUpstream } from '../services/httpForwardService.js';
import { withToolAudit } from '../services/toolAuditService.js';
import { upstreamCredential } from '../utils/upstreamCredential.js';
import { decodedHttpPreview } from '../utils/httpResponseBody.js';
import type { GithubPoolAccount } from '../types/githubPool.js';

type Caller = Request & {
  user?: { username: string; isAdmin: boolean; credentialEligible?: boolean };
  bearerKey?: { id: string; userGroupId?: string };
};
function failure(res: Response, error: unknown) {
  res
    .status(
      error instanceof WorkspaceError
        ? error.status
        : error instanceof GithubPoolConflict
          ? 409
          : 503,
    )
    .json({
      success: false,
      error:
        error instanceof WorkspaceError || error instanceof GithubPoolConflict
          ? error.message
          : 'GitHub pool operation unavailable',
    });
}
export async function githubPoolManagement(req: Caller, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  if (!req.user?.isAdmin || req.bearerKey || req.user.credentialEligible === false) {
    res.status(403).json({ success: false });
    return;
  }
  try {
    const catalog = String(req.params.catalog);
    if (!/^[a-z][a-z0-9_-]{0,47}$/.test(catalog)) throw new WorkspaceError('Invalid catalog');
    if (req.method === 'GET') {
      if (req.path.endsWith('/tokens')) {
        const pool = await githubPoolConfig(catalog);
        res.json({
          success: true,
          data: {
            revision: pool?.revision,
            tokens: Object.fromEntries(
              (pool?.accounts || []).map((account) => [account.id, account.token]),
            ),
          },
        });
        return;
      }
      res.json({
        success: true,
        data: await githubPoolSummary(catalog),
      });
      return;
    }
    const previous = await githubPoolConfig(catalog);
    const tokens: unknown = req.body?.tokens;
    const notes: unknown = req.body?.notes ?? {};
    const retainIds: unknown = req.body?.retainIds ?? [];
    if (
      !Array.isArray(tokens) ||
      !Array.isArray(retainIds) ||
      tokens.length + retainIds.length > 50 ||
      retainIds.some((id) => typeof id !== 'string' || !/^[0-9]+$/.test(id)) ||
      new Set(retainIds).size !== retainIds.length ||
      (req.body?.enabled !== undefined && typeof req.body.enabled !== 'boolean') ||
      tokens.some((t) => typeof t !== 'string' || !t || /\s/.test(t))
    )
      throw new WorkspaceError('Expected at most 50 GitHub tokens');
    const tokenNotes: unknown = req.body?.tokenNotes ?? tokens.map(() => '');
    if (
      !Array.isArray(tokenNotes) ||
      tokenNotes.length !== tokens.length ||
      tokenNotes.some((note) => typeof note !== 'string' || note.length > 500)
    )
      throw new WorkspaceError('Each new GitHub token note must contain at most 500 characters');
    if (
      !notes ||
      typeof notes !== 'object' ||
      Array.isArray(notes) ||
      Object.entries(notes).some(
        ([id, note]) =>
          !(retainIds as string[]).includes(id) || typeof note !== 'string' || note.length > 500,
      )
    )
      throw new WorkspaceError(
        'Notes must reference retained accounts and contain at most 500 characters',
      );
    const replacements: unknown = req.body?.replacements ?? [];
    if (
      !Array.isArray(replacements) ||
      replacements.length > 50 ||
      replacements.some(
        (entry) =>
          !entry ||
          typeof entry !== 'object' ||
          !(retainIds as string[]).includes(entry.id) ||
          typeof entry.token !== 'string' ||
          !entry.token ||
          /\s/.test(entry.token),
      ) ||
      new Set(replacements.map((entry) => entry.id)).size !== replacements.length
    )
      throw new WorkspaceError('Invalid GitHub token replacements');
    if (req.body.revision !== undefined && req.body.revision !== (previous?.revision ?? null))
      throw new WorkspaceError('GitHub pool changed; refresh before saving', 409);
    const server = `${catalog}::github`;
    const definition = await getServerDao().findById(server);
    if (!definition?.workspaceSchema?.enabled)
      throw new WorkspaceError('GitHub workspace binding unavailable', 409);
    const accounts: GithubPoolAccount[] = (retainIds as string[]).map((id) => {
      const account = previous?.accounts.find((entry) => entry.id === id);
      if (!account) throw new WorkspaceError('Retained GitHub account no longer exists', 409);
      const note = (notes as Record<string, string>)[id];
      return note === undefined ? { ...account } : { ...account, note: note.trim() };
    });
    const changes = [
      ...(tokens as string[]).map((token, index) => ({
        token,
        id: undefined as string | undefined,
        note: (tokenNotes as string[])[index].trim(),
      })),
      ...(replacements as { id: string; token: string }[]).map((entry) => ({
        ...entry,
        note: undefined,
      })),
    ];
    for (const { token, id, note } of changes) {
      const result = await withToolAudit(
        { server, tool: 'GitHub pool identity', username: req.user.username },
        () =>
          requestHttpUpstream(
            {
              ...definition,
              headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
              options: { ...definition.options, timeout: 15000 },
            },
            'https://api.github.com/user',
            'GET',
            undefined,
            {},
            AbortSignal.timeout(15000),
            false,
            1024 * 1024,
            [upstreamCredential(token, 'github_token')],
          ),
      );
      if (result.status !== 200)
        throw new WorkspaceError('GitHub token identity verification failed', 422);
      const value = JSON.parse(
        decodedHttpPreview(result.body, result.headers['content-encoding']).toString(),
      );
      if (!Number.isSafeInteger(value.id) || value.id <= 0 || typeof value.login !== 'string')
        throw new WorkspaceError('Invalid GitHub identity', 422);
      if (id && id !== String(value.id))
        throw new WorkspaceError('Replacement token must belong to the same GitHub account', 422);
      if (!id && accounts.some((a) => a.id === String(value.id)))
        throw new WorkspaceError('Multiple tokens belong to the same GitHub account', 422);
      if (id) {
        const index = accounts.findIndex((account) => account.id === id);
        accounts[index] = { ...accounts[index], login: value.login, token };
      } else
        accounts.push({
          id: String(value.id),
          login: value.login,
          token,
          ...(note ? { note } : {}),
        });
      await githubThrottleStore.saveIdentity(
        createHash('sha256').update(token).digest('hex'),
        String(value.id),
      );
    }
    const enabled = req.body.enabled ?? accounts.length > 0;
    if (enabled && !accounts.length)
      throw new WorkspaceError('Add at least one GitHub account before enabling the pool', 422);
    await saveGithubPool(catalog, accounts, enabled, { revision: previous?.revision });
    res.json({
      success: true,
      data: await githubPoolSummary(catalog),
    });
  } catch (error) {
    failure(res, error);
  }
}
export async function githubTaskLease(req: Caller, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (!req.user || req.get('X-MCPHub-Stage') !== 'prepare')
      throw new WorkspaceError('GitHub lease access denied', 403);
    const task = req.get('X-MCPHub-Task-Id') || '';
    const holder = req.get('X-MCPHub-Github-Lease') || '';
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(task) || !/^[a-f0-9]{32}$/.test(holder))
      throw new WorkspaceError('Invalid GitHub task scope');
    const access = () =>
      accessWorkspaceRun(
        String(req.params.id),
        req.get('X-MCPHub-Run-Token') || '',
        req.bearerKey?.id || `user:${req.user!.username}`,
        (config) => canUseWorkspace(req, config),
      );
    const { run } = await access();
    const server = `${run.catalog}::github`;
    const definition = await getServerDao().findById(server);
    const policy = await getUserGroupPolicy(req.user, req.bearerKey?.id);
    const allowed = definition?.targets?.length
      ? definition.targets.some(
          (t) =>
            t.kind === 'task' && t.enabled !== false && userGroupAllows(policy, server, t.path),
        )
      : userGroupAllows(policy, server);
    if (!allowed || definition?.enabled === false || !definition?.workspaceSchema?.enabled)
      throw new WorkspaceError('GitHub account access denied', 403);
    if (!run.githubPool?.accounts.length) {
      res.json({ success: true, data: { enabled: false } });
      return;
    }
    if (req.method === 'DELETE') {
      await releaseGithubTask(run.id, task, holder, access);
      res.json({ success: true });
      return;
    }
    const lease = await acquireGithubTask(run.githubPool, run.id, task, holder, access);
    if (!lease) {
      res.setHeader('Retry-After', '5');
      res
        .status(409)
        .json({ success: false, error: 'GitHub pool accounts occupied or cooling down' });
      return;
    }
    res.json({
      success: true,
      data: {
        enabled: true,
        id: lease.account.id,
        login: lease.account.login,
        revision: run.githubPool.revision,
      },
    });
  } catch (error) {
    failure(res, error);
  }
}
