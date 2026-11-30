import { DatabaseRecoveringError } from '../db/connection.js';
import express, { Request, Response, NextFunction } from 'express';
import { auth } from './auth.js';
import { userContextMiddleware } from './userContext.js';
import { i18nMiddleware } from './i18n.js';
import config from '../config/index.js';
import { getSystemConfigDao } from '../dao/index.js';
import { getBetterAuthRuntimeConfig, isApiAuthExemptPath } from '../services/betterAuthConfig.js';
import { getCachedSystemConfig } from '../utils/systemConfigCache.js';
import { resolveJsonBodyLimit } from '../utils/bearerAuth.js';
import { apiAuthGateRateLimiter } from '../utils/rateLimit.js';
import { logger } from '../utils/logger.js';
import { isToolRequestPath, TOOL_REQUEST_BODY_LIMIT } from '../utils/toolRequestBody.js';

export const errorHandler = (
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void => {
  logger.error('Unhandled error:', err);
  res.status(err instanceof DatabaseRecoveringError ? 503 : 500).json({
    success: false,
    message: err instanceof DatabaseRecoveringError ? err.message : 'Internal server error',
  });
};

export const initMiddlewares = (app: express.Application): void => {
  // Apply i18n middleware first to detect language for all requests
  app.use(i18nMiddleware);

  // Serve static files from the dynamically determined frontend path
  // Note: Static files will be handled by the server directly, not here

  app.use(async (req, res, next) => {
    // Only apply JSON parsing for API and auth routes, not for SSE or message endpoints
    // TODO exclude sse responses by mcp endpoint
    try {
      const basePath = config.basePath;
      // Read system config from the in-memory cache (hydrated at startup and
      // refreshed on dashboard saves) instead of querying the database on
      // every request. This keeps the hot path usable when the DB pool is
      // degraded or exhausted (#1205); fall back to the DAO only when the
      // cache is empty.
      const systemConfig = getCachedSystemConfig() ?? (await getSystemConfigDao().get());
      const betterAuthConfig = await getBetterAuthRuntimeConfig(systemConfig);
      const betterAuthPath = `${basePath}${betterAuthConfig.basePath}`;
      const toolRequest = isToolRequestPath(req.path, basePath);

      if (
        toolRequest ||
        (!req.path.startsWith(`${basePath}/http/`) &&
          !/\/api\/workspace-runs\/[^/]+\/http\//.test(req.path) &&
          !req.path.startsWith(betterAuthPath) &&
          req.path !== `${basePath}/sse` &&
          !req.path.startsWith(`${basePath}/sse/`) &&
          req.path !== `${basePath}/messages` &&
          !req.path.match(
            new RegExp(`^${basePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[^/]+/messages$`),
          ) &&
          !req.path.match(
            new RegExp(`^${basePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[^/]+/sse(/.*)?$`),
          ))
      ) {
        const credentialUpload =
          /\/api\/(workspace-credentials\/|workspace-runs\/[^/]+\/files$|servers\/[^/]+\/accounts\/)/.test(
            req.path,
          );
        const jsonBodyLimit = toolRequest
          ? TOOL_REQUEST_BODY_LIMIT
          : credentialUpload
            ? '9mb'
            : resolveJsonBodyLimit(systemConfig);
        express.json({ limit: jsonBodyLimit })(req, res, next);
        return;
      }

      next();
    } catch (error) {
      next(error as Error);
    }
  });

  // Rate-limit the shared /api authorization gate BEFORE the auth check runs.
  // Failed-auth requests answer 401 without ever reaching the authenticated
  // sub-router's limiter, so without this gate the auth check itself would be
  // uncapped and brute-forceable (CodeQL js/missing-rate-limiting). Public auth
  // routes (login, register, better-auth) are skipped here - they carry their
  // own limiters - so they do not consume the shared authenticated-route budget.
  app.use(`${config.basePath}/api`, apiAuthGateRateLimiter);

  // Protect API routes with authentication middleware, but exclude auth endpoints
  app.use(`${config.basePath}/api`, async (req, res, next) => {
    try {
      // Route exemptions must reflect the current shared authentication policy.
      const betterAuthConfig = await getBetterAuthRuntimeConfig();

      // Skip authentication for login endpoint
      if (isApiAuthExemptPath(req.path, betterAuthConfig)) {
        next();
        return;
      }

      // Apply authentication middleware first
      auth(req, res, (err) => {
        if (err) {
          next(err);
        } else {
          // Apply user context middleware after successful authentication
          userContextMiddleware(req, res, next);
        }
      });
    } catch (error) {
      next(error as Error);
    }
  });

  app.use(errorHandler);
};
