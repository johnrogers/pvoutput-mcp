import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Meta } from '../store/meta.js';

export const SETUP_COMMAND = 'npx pvoutput-mcp setup';

export function dataResult(data: unknown, meta: Meta): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify({ data, meta }) }] };
}

export function errorResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}
