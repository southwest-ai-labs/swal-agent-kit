// @swal/agent-kit/mcp — MCP over HTTP revision 2026-07-28 negotiation + legacy (2025-11-25 / 2025-06-18) fallback

export const MCP_MODERN_VERSION = '2026-07-28';
export const MCP_LEGACY_VERSIONS = ['2025-11-25', '2025-06-18'] as const;
export const MCP_DEFAULT_TOOLS_TTL_MS = 5 * 60_000;

const META_PREFIX = 'io.modelcontextprotocol/';
const VERSION_KEY = `${META_PREFIX}protocolVersion`;

export const MCP_RPC_ERROR = {
  parse: -32700,
  invalidRequest: -32600,
  notFound: -32601,
  invalidParams: -32602,
  headerMismatch: -32020,
  unsupportedVersion: -32022,
} as const;

export interface McpRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export type McpProtocolEra =
  | { era: 'modern' | 'legacy' }
  | { era: 'error'; status: number; code: number; message: string; data?: unknown };

export interface McpToolCatalogEntry {
  mcpName: string;
  title: string;
  risk: string;
  requiredScopes?: readonly string[];
  destructiveHint?: boolean;
  openWorldHint?: boolean;
}

export interface ListedMcpTool {
  name: string;
  [key: string]: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates and narrows an untrusted JSON payload into a JSON-RPC 2.0 request object.
 */
export function readRpc(raw: unknown): McpRpcRequest | null {
  if (!isPlainObject(raw) || raw.jsonrpc !== '2.0' || typeof raw.method !== 'string') return null;
  if (raw.id !== undefined && raw.id !== null && typeof raw.id !== 'string' && typeof raw.id !== 'number') {
    return null;
  }
  if (raw.params !== undefined && !isPlainObject(raw.params)) return null;
  return {
    jsonrpc: '2.0',
    ...(raw.id !== undefined ? { id: raw.id } : {}),
    method: raw.method,
    ...(raw.params !== undefined ? { params: raw.params } : {}),
  };
}

/** Decodes RFC-style `=?base64?...?=` UTF-8 header values; returns `null` if malformed. */
function decodeHeaderValue(raw: string | null): string | null {
  const encoded = /^=\?base64\?(.*)\?=$/.exec(raw ?? '')?.[1];
  if (encoded === undefined) return raw;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(
      Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)),
    );
  } catch {
    return null;
  }
}

/**
 * Negotiates MCP HTTP revision (`2026-07-28` vs legacy) and enforces header/body parity.
 */
export function readEra(headers: Headers, rpc: McpRpcRequest): McpProtocolEra {
  const meta = isPlainObject(rpc.params?._meta) ? rpc.params._meta : {};
  const declared = meta[VERSION_KEY];
  const header = headers.get('mcp-protocol-version');
  const legacyHeader =
    header === null || (MCP_LEGACY_VERSIONS as readonly string[]).includes(header);

  if (declared === undefined && legacyHeader && rpc.method !== 'server/discover') {
    return { era: 'legacy' };
  }

  const mismatch = (message: string): McpProtocolEra => ({
    era: 'error',
    status: 400,
    code: MCP_RPC_ERROR.headerMismatch,
    message,
  });

  if (header === null) return mismatch('Falta la cabecera MCP-Protocol-Version.');
  if (typeof declared !== 'string') return mismatch(`Falta ${VERSION_KEY} en params._meta.`);
  if (header !== declared) return mismatch('MCP-Protocol-Version no coincide con params._meta.');
  if (declared !== MCP_MODERN_VERSION) {
    return {
      era: 'error',
      status: 400,
      code: MCP_RPC_ERROR.unsupportedVersion,
      message: 'Unsupported protocol version',
      data: {
        supported: [MCP_MODERN_VERSION, ...MCP_LEGACY_VERSIONS],
        requested: declared,
      },
    };
  }
  if (decodeHeaderValue(headers.get('mcp-method')) !== rpc.method) {
    return mismatch('Mcp-Method no coincide con el método.');
  }
  if (rpc.method === 'tools/call' && decodeHeaderValue(headers.get('mcp-name')) !== rpc.params?.name) {
    return mismatch('Mcp-Name no coincide con params.name.');
  }
  if (!isPlainObject(meta[`${META_PREFIX}clientCapabilities`])) {
    return {
      era: 'error',
      status: 400,
      code: MCP_RPC_ERROR.invalidParams,
      message: `Falta ${META_PREFIX}clientCapabilities en params._meta.`,
    };
  }
  return { era: 'modern' };
}

/**
 * Rejects cross-origin browser requests while allowing CLI/agent clients without an `Origin` header.
 */
export function originAllowed(request: Request): boolean {
  const origin = request.headers.get('origin');
  return origin === null || origin === new URL(request.url).origin;
}

export interface DiscoverResultOptions {
  server: { name: string; version: string };
  instructions: string;
  ttlMs?: number;
  cacheScope?: 'private' | 'public';
}

export function buildDiscoverResult(options: DiscoverResultOptions) {
  return {
    resultType: 'complete' as const,
    supportedVersions: [MCP_MODERN_VERSION, ...MCP_LEGACY_VERSIONS],
    capabilities: { tools: {} },
    instructions: options.instructions,
    ttlMs: options.ttlMs ?? MCP_DEFAULT_TOOLS_TTL_MS,
    cacheScope: options.cacheScope ?? 'private',
    _meta: { [`${META_PREFIX}serverInfo`]: options.server },
  };
}

/**
 * Attaches deterministic titles and MCP annotations, sorted by tool name for stable client caching.
 */
export function describeMcpTools<T extends ListedMcpTool>(
  tools: readonly T[],
  catalog: readonly McpToolCatalogEntry[],
) {
  return tools
    .map((tool) => {
      const def = catalog.find((entry) => entry.mcpName === tool.name);
      const readOnly = def?.risk === 'read';
      const title = def?.title ?? tool.name;
      return {
        ...tool,
        title,
        annotations: {
          title,
          readOnlyHint: readOnly,
          destructiveHint: def?.destructiveHint ?? false,
          idempotentHint: readOnly,
          openWorldHint: def?.openWorldHint ?? false,
        },
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Wraps a standard MCP result object into the revision 2026-07-28 envelope.
 */
export function toModernMcpResult(
  method: string,
  result: Record<string, unknown>,
  options: { ttlMs?: number; cacheScope?: 'private' | 'public' } = {},
): Record<string, unknown> {
  if (method === 'tools/list') {
    return {
      resultType: 'complete',
      ...result,
      ttlMs: options.ttlMs ?? MCP_DEFAULT_TOOLS_TTL_MS,
      cacheScope: options.cacheScope ?? 'private',
    };
  }
  const { content, structuredContent, isError } = result;
  return {
    resultType: 'complete',
    content,
    ...(structuredContent === undefined ? {} : { structuredContent }),
    isError: isError === true,
  };
}

export function getRequiredScopesForTool(
  toolName: unknown,
  catalog: readonly McpToolCatalogEntry[],
): readonly string[] {
  return catalog.find((entry) => entry.mcpName === toolName)?.requiredScopes ?? [];
}
