import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Marked, type Token, type Tokens } from 'marked';
import type { Plugin } from 'vite';

import type { Doc, DocBlock } from '../src/lib/doc';
import { DOCS, docPath, localize, type Lang } from '../src/site';
import { highlightCode } from './highlight';
import { versions } from './versions';

/** Fence languages a page may use directly. TypeScript is not among them. */
const FENCES: Record<string, { lang: string; label: string }> = {
  sh: { lang: 'shellscript', label: 'shell' },
  text: { lang: 'text', label: 'text' }
};

const EXAMPLE = /^<!--\s*example:\s*([\w.-]+)\s*-->\s*$/;

const slugify = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/<[^>]+>/g, '')
    .replaceAll(/[^\w]+/g, '-')
    .replaceAll(/^-|-$/g, '');

function markdown(lang: Lang) {
  return new Marked({
    renderer: {
      // `## Title {#id}` sets the anchor; without it the id is the title's slug.
      heading({ tokens, depth }) {
        let html = this.parser.parseInline(tokens);
        const explicit = /\s*\{#([\w-]+)\}\s*$/.exec(html);
        if (explicit) html = html.slice(0, explicit.index);
        const id = explicit?.[1] ?? slugify(html);
        return `<h${depth} id="${id}">${html}</h${depth}>\n`;
      },
      // `doc:errors#anchor` links to another page in the same language.
      link({ href, tokens }) {
        const text = this.parser.parseInline(tokens);
        const doc = /^doc:([\w-]*)(#[\w-]+)?$/.exec(href);
        if (doc) {
          const slug = doc[1] === 'getting-started' ? '' : (doc[1] ?? '');
          if (!DOCS.some((page) => page.slug === slug)) {
            throw new Error(`Unknown documentation page in link: ${href}`);
          }
          return `<a href="${localize(docPath(slug), lang)}${doc[2] ?? ''}">${text}</a>`;
        }
        if (/^https?:/.test(href)) {
          return `<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`;
        }
        return `<a href="${href}">${text}</a>`;
      },
      // Wide tables scroll inside their own box instead of the page.
      table(token: Tokens.Table) {
        const row = (cells: Tokens.TableCell[], tag: 'th' | 'td') =>
          `<tr>${cells
            .map(
              (cell) =>
                `<${tag}>${this.parser.parseInline(cell.tokens)}</${tag}>`
            )
            .join('')}</tr>`;
        return `<div class="doc-table" tabindex="0" role="group" aria-label="${
          lang === 'ja' ? '表' : 'Table'
        }"><table><thead>${row(token.header, 'th')}</thead><tbody>${token.rows
          .map((cells) => row(cells, 'td'))
          .join('')}</tbody></table></div>\n`;
      }
    }
  });
}

/**
 * `import doc from './errors.en.md?doc'` compiles a documentation page.
 *
 * Code never comes from the Markdown itself: `<!-- example: modes.ts -->` on
 * its own line inserts `packages/iwpc/examples/modes.ts`, which is type-checked
 * with the library and, where the package README shows it too, compared with
 * the README by the library's tests. Fences are for shell commands and plain
 * text only; a `ts` fence fails the build.
 *
 * Framework versions come from the library's `package.json` (see
 * `versions.ts`), and the build fails if the entry table of the package
 * README states different ones.
 */
export function docs(examples: string): Plugin {
  const query = /\.(en|ja)\.md\?doc$/;
  const packageRoot = join(examples, '..');
  const framework = versions(packageRoot);
  return {
    name: 'iwpc:docs',
    enforce: 'pre',
    async buildStart() {
      const readme = join(packageRoot, 'README.md');
      this.addWatchFile(readme);
      const text = await readFile(readme, 'utf8');
      for (const name of framework.frameworks) {
        const line = framework.readmeLine(name);
        const row = text
          .split('\n')
          .find((row) => row.startsWith(`| \`@silurus/iwpc/${name}\``));
        if (row === undefined || !row.includes(line)) {
          throw new Error(
            `iwpc:docs: the entry table of packages/iwpc/README.md must say "${line}" in the row of @silurus/iwpc/${name} (from package.json)`
          );
        }
      }
    },
    async load(id) {
      const match = query.exec(id);
      if (!match) return null;
      const file = id.slice(0, -'?doc'.length);
      this.addWatchFile(file);
      const marked = markdown(match[1] as Lang);
      const lang = match[1] as Lang;
      const tokens = marked.lexer(
        framework.fill(await readFile(file, 'utf8'), lang, file)
      );

      const blocks: DocBlock[] = [];
      let prose: Token[] = [];
      const flush = () => {
        if (prose.some((token) => token.type !== 'space')) {
          const html = marked.parser(
            Object.assign(prose, { links: tokens.links })
          );
          blocks.push({ kind: 'prose', html });
        }
        prose = [];
      };

      for (const token of tokens) {
        const example =
          token.type === 'html' ? EXAMPLE.exec(token.raw.trim()) : null;
        if (example?.[1] !== undefined) {
          flush();
          const name = example[1];
          const source = join(examples, name);
          this.addWatchFile(source);
          const code = (await readFile(source, 'utf8')).trimEnd();
          const snippet = await highlightCode(
            code,
            name.endsWith('.tsx') ? 'tsx' : 'ts'
          );
          blocks.push({ kind: 'code', label: name, snippet });
        } else if (token.type === 'code') {
          flush();
          const fence = FENCES[(token as Tokens.Code).lang ?? ''];
          if (fence === undefined) {
            throw new Error(
              `${file}: only sh and text fences are allowed; put TypeScript in packages/iwpc/examples and include it with <!-- example: name -->`
            );
          }
          const snippet = await highlightCode(
            (token as Tokens.Code).text,
            fence.lang
          );
          blocks.push({ kind: 'code', label: fence.label, snippet });
        } else {
          prose.push(token);
        }
      }
      flush();

      const slug = /([\w-]+)\.(?:en|ja)\.md$/.exec(file)?.[1] ?? '';
      const label = framework.label(slug);
      const doc: Doc = label === undefined ? { blocks } : { blocks, label };
      return `export default ${JSON.stringify(doc)};`;
    }
  };
}
