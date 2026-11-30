/** Added transports must not impose a smaller body budget than native STDIO/HTTP. */
export const TOOL_REQUEST_BODY_LIMIT = Infinity;
// The MCP SDK accepts only positive finite numbers for its transport adapter.
export const MCP_ADAPTER_BODY_LIMIT = Number.MAX_SAFE_INTEGER;

export function isToolRequestPath(path: string, basePath: string): boolean {
  const route = basePath && path.startsWith(basePath + '/') ? path.slice(basePath.length) : path;
  return (
    /^\/mcp(?:\/|$)/.test(route) ||
    /^\/[^/]+\/mcp(?:\/|$)/.test(route) ||
    /^\/(?:[^/]+\/)?messages\/?$/.test(route) ||
    /^\/gateway\/v1\/tasks\/[^/]+\/(?:list-tools|call-tool)\/?$/.test(route)
  );
}
