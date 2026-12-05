import type { Highlighted } from '@/lib/highlight';

/**
 * A documentation page compiled at build time from Markdown by the `?doc`
 * import (`vite/docs.ts`): prose as HTML, code as highlighted blocks.
 */
export type DocBlock =
  | { kind: 'prose'; html: string }
  | { kind: 'code'; label: string; snippet: Highlighted };

export type Doc = { blocks: DocBlock[] };
