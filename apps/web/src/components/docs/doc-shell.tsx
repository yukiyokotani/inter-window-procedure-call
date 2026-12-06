import { ArrowLeft, ArrowRight, ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';

import { CodeBlock } from '@/components/code-block';
import { PageBackground, SiteFooter, SiteNav } from '@/components/site-chrome';
import { Badge } from '@/components/ui/badge';
import type { Doc } from '@/lib/doc';
import { href, text, tr } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { DOC_GROUPS, DOCS, docPath, type DocGroup, type DocPage } from '@/site';

const GROUPS = Object.keys(DOC_GROUPS) as DocGroup[];

function page(slug: string): DocPage {
  const found = DOCS.find((doc) => doc.slug === slug);
  if (found === undefined) throw new Error(`Unknown docs page: ${slug}`);
  return found;
}

/** The list of documentation pages, grouped; the current one is marked. */
function PageList({ current }: { current: string }) {
  return (
    <div className='flex flex-col gap-5'>
      {GROUPS.map((group) => (
        <div key={group} className='flex flex-col gap-2'>
          <span className='px-3 font-mono text-xs uppercase tracking-widest text-muted-foreground'>
            {text(DOC_GROUPS[group])}
          </span>
          <ul className='flex flex-col gap-0.5'>
            {DOCS.filter((doc) => doc.group === group).map((doc) => {
              const active = doc.slug === current;
              return (
                <li key={doc.slug}>
                  <a
                    href={href(docPath(doc.slug))}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'block rounded-md px-3 py-1.5 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                      active
                        ? 'bg-accent font-medium text-foreground'
                        : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
                    )}
                  >
                    {text(doc.title)}
                  </a>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

function Pager({ current }: { current: string }) {
  const index = DOCS.findIndex((doc) => doc.slug === current);
  const previous = DOCS[index - 1];
  const next = DOCS[index + 1];
  const link =
    'group flex flex-col gap-1 rounded-lg border border-border bg-card/40 px-4 py-3 outline-none backdrop-blur-sm transition-colors hover:bg-card/70 focus-visible:ring-2 focus-visible:ring-ring';
  const label =
    'flex items-center gap-1.5 font-mono text-xs uppercase tracking-widest text-muted-foreground';
  return (
    <nav
      aria-label={tr('Previous and next page', '前後のページ')}
      className='grid grid-cols-1 gap-3 sm:grid-cols-2'
    >
      {previous !== undefined && (
        <a href={href(docPath(previous.slug))} className={link}>
          <span className={label}>
            <ArrowLeft className='size-3.5 transition-transform group-hover:-translate-x-0.5' />
            {tr('Previous', '前へ')}
          </span>
          <span className='text-sm font-medium'>{text(previous.title)}</span>
        </a>
      )}
      {next !== undefined && (
        <a
          href={href(docPath(next.slug))}
          className={cn(link, 'sm:col-start-2 sm:items-end sm:text-right')}
        >
          <span className={label}>
            {tr('Next', '次へ')}
            <ArrowRight className='size-3.5 transition-transform group-hover:translate-x-0.5' />
          </span>
          <span className='text-sm font-medium'>{text(next.title)}</span>
        </a>
      )}
    </nav>
  );
}

/**
 * The frame of a documentation page: the site nav, the list of pages (a
 * sidebar from `lg`, a disclosure above the content below it), the content
 * column and the previous/next links.
 */
export function DocShell({
  slug,
  label,
  children
}: {
  slug: string;
  /** Supported versions, shown beside the title of a framework page. */
  label?: string | undefined;
  children: ReactNode;
}) {
  const doc = page(slug);
  return (
    <PageBackground className='flex max-w-5xl flex-col gap-10 px-6 py-10 sm:py-16'>
      <header>
        <SiteNav />
      </header>
      <div className='flex flex-col gap-8 lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-12'>
        <details className='group rounded-lg border border-border bg-card/40 backdrop-blur-sm lg:hidden'>
          <summary className='flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-4 py-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden'>
            <span className='flex min-w-0 items-baseline gap-3'>
              <span className='font-mono text-xs uppercase tracking-widest text-muted-foreground'>
                {tr('Docs', 'ドキュメント')}
              </span>
              <span className='truncate'>{text(doc.title)}</span>
            </span>
            <ChevronDown className='size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180' />
          </summary>
          <nav
            aria-label={tr('Documentation pages', 'ドキュメントのページ一覧')}
            className='border-t border-border px-1 py-4'
          >
            <PageList current={slug} />
          </nav>
        </details>
        <aside className='hidden lg:block'>
          <nav
            aria-label={tr('Documentation pages', 'ドキュメントのページ一覧')}
            className='sticky top-10 -ml-3'
          >
            <PageList current={slug} />
          </nav>
        </aside>
        <main className='flex min-w-0 flex-col gap-10'>
          <article className='flex flex-col gap-6'>
            <header className='flex flex-col gap-3'>
              <span className='font-mono text-xs uppercase tracking-widest text-muted-foreground'>
                {text(DOC_GROUPS[doc.group])}
              </span>
              <div className='flex flex-wrap items-center gap-x-3 gap-y-2'>
                <h1 className='text-3xl font-semibold tracking-tight sm:text-4xl'>
                  {text(doc.title)}
                </h1>
                {label !== undefined && (
                  <Badge variant='secondary' className='whitespace-nowrap'>
                    <span className='sr-only'>
                      {tr('Supported versions: ', '対応バージョン: ')}
                    </span>
                    {label}
                  </Badge>
                )}
              </div>
              <p className='text-base leading-relaxed text-muted-foreground'>
                {text(doc.description)}
              </p>
            </header>
            {children}
          </article>
          <Pager current={slug} />
        </main>
      </div>
      <SiteFooter />
    </PageBackground>
  );
}

/** A Markdown page compiled by the `?doc` import. */
export function DocBody({ doc }: { doc: Doc }) {
  return (
    <>
      {doc.blocks.map((block, index) =>
        block.kind === 'prose' ? (
          <div
            key={index}
            className='doc-prose'
            // Build-time output of the site's own Markdown, never user input.
            dangerouslySetInnerHTML={{ __html: block.html }}
          />
        ) : (
          <CodeBlock
            key={index}
            snippet={block.snippet}
            filename={block.label}
          />
        )
      )}
    </>
  );
}
