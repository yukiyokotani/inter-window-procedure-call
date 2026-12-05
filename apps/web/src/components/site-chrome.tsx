import { BookOpen, Languages } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { alternate, href, tr } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { REPO_URL } from '@/site';

/** The page background every page of the site shares. */
export function PageBackground({
  className,
  children
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className='relative min-h-screen overflow-hidden'>
      <div className='absolute inset-0 bg-grid opacity-30' />
      <div className='absolute inset-0 bg-radial-fade' />
      <div className={cn('relative mx-auto', className)}>{children}</div>
    </div>
  );
}

/** Switches to the same page in the other language. */
export function LanguageSwitch({ className }: { className?: string }) {
  const other = alternate();
  return (
    <Button asChild variant='ghost' size='sm' className={className}>
      <a href={other.href} lang={other.lang} hrefLang={other.lang}>
        <Languages className='size-4' />
        {other.label}
      </a>
    </Button>
  );
}

export function SiteNav() {
  return (
    <nav
      aria-label={tr('Site', 'サイト')}
      className='flex items-center justify-between gap-2'
    >
      <a
        href={href('/')}
        className='flex items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring'
      >
        <span className='flex size-7 items-center justify-center rounded-md border border-border bg-card font-mono text-[11px] font-semibold tracking-widest text-foreground/80'>
          IW
        </span>
        {/* Below `sm` the three links need the room; the mark stays. */}
        <span className='sr-only font-mono text-sm text-muted-foreground sm:not-sr-only'>
          @silurus/iwpc
        </span>
      </a>
      <div className='flex items-center sm:gap-1'>
        <Button asChild variant='ghost' size='sm'>
          <a href={href('/docs/')}>
            <BookOpen className='size-4' />
            {tr('Docs', 'ドキュメント')}
          </a>
        </Button>
        <Button asChild variant='ghost' size='sm'>
          <a
            href={REPO_URL}
            target='_blank'
            rel='noopener noreferrer'
            aria-label='GitHub'
          >
            <GithubMark />
            <span className='hidden sm:inline'>GitHub</span>
          </a>
        </Button>
        <LanguageSwitch />
      </div>
    </nav>
  );
}

export function SiteFooter() {
  return (
    <footer className='flex flex-col items-center gap-2 border-t border-border pt-8 text-center text-xs text-balance wrap-phrase text-muted-foreground'>
      <span>
        {tr(
          <>
            MIT licensed. v1 is a rewrite without backward compatibility; see{' '}
            <a
              className='underline underline-offset-4'
              href={href('/docs/migration/')}
            >
              Migrating from 0.x
            </a>
            .
          </>,
          <>
            MIT ライセンス。v1 は後方互換性のない書き直しです。
            <a
              className='underline underline-offset-4'
              href={href('/docs/migration/')}
            >
              0.x からの移行
            </a>
            を参照してください。
          </>
        )}
      </span>
      <span>
        {tr(
          'Built with Vite, React, Tailwind CSS, and shadcn/ui.',
          'Vite、React、Tailwind CSS、shadcn/ui で作成しています。'
        )}
      </span>
    </footer>
  );
}

function GithubMark() {
  return (
    <svg
      viewBox='0 0 16 16'
      fill='currentColor'
      aria-hidden='true'
      className='size-4'
    >
      <path d='M8 0C3.58 0 0 3.58 0 8a8 8 0 0 0 5.47 7.59c.4.07.55-.17.55-.38v-1.32c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.72 1.23 1.88.88 2.34.67.07-.52.28-.88.5-1.08-1.78-.2-3.65-.89-3.65-3.96 0-.87.31-1.59.83-2.15-.08-.21-.36-1.03.08-2.15 0 0 .67-.22 2.2.82a7.66 7.66 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.12.16 1.94.08 2.15.52.56.83 1.28.83 2.15 0 3.08-1.87 3.76-3.65 3.95.29.25.55.74.55 1.5v2.22c0 .21.15.46.55.38A8 8 0 0 0 16 8c0-4.42-3.58-8-8-8z' />
    </svg>
  );
}
