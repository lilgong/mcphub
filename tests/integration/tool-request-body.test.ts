import express from 'express';
import request from 'supertest';
import { toWebRequest } from '@modelcontextprotocol/node';
import { initMiddlewares } from '../../src/middlewares/index.js';
import { MCP_ADAPTER_BODY_LIMIT } from '../../src/utils/toolRequestBody.js';

jest.mock('../../src/config/index.js', () => ({ __esModule: true, default: { basePath: '/hub' } }));
jest.mock('../../src/dao/index.js', () => ({
  getSystemConfigDao: () => ({ get: async () => ({ routing: { jsonBodyLimit: '1mb' } }) }),
}));
jest.mock('../../src/utils/systemConfigCache.js', () => ({
  getCachedSystemConfig: () => ({ routing: { jsonBodyLimit: '1mb' } }),
}));
jest.mock('../../src/services/betterAuthConfig.js', () => ({
  getBetterAuthRuntimeConfig: async () => ({ basePath: '/better-auth' }),
  isApiAuthExemptPath: () => false,
}));
jest.mock('../../src/middlewares/auth.js', () => ({
  auth: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../src/middlewares/userContext.js', () => ({
  userContextMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../src/middlewares/i18n.js', () => ({
  i18nMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../src/utils/rateLimit.js', () => ({
  apiAuthGateRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

const app = express();
initMiddlewares(app);
app.post('*', (req, res) => res.json({ length: req.body?.params?.arguments?.text?.length }));
const payload = {
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: 'echo', arguments: { text: 'x'.repeat(5 * 1024 * 1024) } },
};

test.each([
  '/hub/mcp/atlas/echo',
  '/hub/lny/mcp/echo',
  '/hub/messages',
  '/hub/lny/messages',
  '/hub/gateway/v1/tasks/task-id/call-tool',
])('forwards parameters larger than both old limits intact through %s', async (path) => {
  const result = await request(app).post(path).send(payload).expect(200);
  expect(result.body.length).toBe(5 * 1024 * 1024);
});

test('ordinary configuration APIs retain their independent JSON budget', async () => {
  const response = await request(app).post('/hub/api/servers').send(payload);
  expect(response.status).not.toBe(200);
  expect(response.body.length).toBeUndefined();
});

test('the real MCP Node adapter accepts an unparsed request above its default 4 MiB cap', async () => {
  const sdkApp = express();
  sdkApp.post('/mcp', async (req, res, next) => {
    try {
      const incoming = await toWebRequest(req, undefined, {
        maxRequestBodySize: MCP_ADAPTER_BODY_LIMIT,
      });
      const body = await incoming.json();
      res.json({ length: body.params.arguments.text.length });
    } catch (error) {
      next(error);
    }
  });
  const result = await request(sdkApp).post('/mcp').send(payload).expect(200);
  expect(result.body.length).toBe(5 * 1024 * 1024);
});
