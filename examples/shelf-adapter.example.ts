/**
 * Example consumer showing how Shelf adopts @swal/agent-kit in < 60 lines:
 * one ActionRegistry powers UI, WebGPU CapabilityRouter and remote/local MCP.
 */
import { ActionRegistry, MemoryAgentStorage } from '../src/index';

export interface ShelfCtx {
  books: Map<string, { id: string; title: string; author: string }>;
}

export function createShelfAgentRegistry() {
  const registry = new ActionRegistry<ShelfCtx>('shelf', new MemoryAgentStorage());

  registry.register<{ query?: string }, Array<{ id: string; title: string; author: string }>>({
    id: 'shelf.books.search',
    mcpName: 'shelf_books_search',
    version: '1.0.0',
    title: 'Search local Shelf library',
    description: 'Searches books stored locally in Shelf.',
    risk: 'read',
    requiredScopes: ['shelf:books:read'],
    reversible: false,
    requiresHumanApprovalByDefault: false,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { query: { type: 'string', maxLength: 80 } },
    },
    validate(raw) {
      const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      return { ok: true, value: { query: typeof o.query === 'string' ? o.query : undefined } };
    },
    execute(input, ctx) {
      const q = input.query?.toLowerCase() ?? '';
      const hits = Array.from(ctx.books.values()).filter((b) =>
        `${b.title} ${b.author}`.toLowerCase().includes(q),
      );
      return { output: hits, entityIds: hits.map((b) => b.id), summary: `Found ${hits.length} books` };
    },
  });

  return registry;
}
