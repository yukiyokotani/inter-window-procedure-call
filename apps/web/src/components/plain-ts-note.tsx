import { href, tr } from '@/lib/i18n';

/**
 * One line under a demo's code: the module shown is the one this page runs,
 * it has no framework in it, and where the React hooks are documented.
 */
export function PlainTsNote() {
  return tr(
    <>
      This page runs the module shown here. It uses the core API and no
      framework; the page&apos;s own UI only calls it. For hooks, see{' '}
      <a className='underline underline-offset-4' href={href('/docs/react/')}>
        React
      </a>
      .
    </>,
    <>
      このページは、ここに表示しているモジュールをそのまま実行しています。モジュールはコア
      API だけを使い、フレームワークには依存しません。ページの UI
      はこれを呼び出しているだけです。フックについては
      <a className='underline underline-offset-4' href={href('/docs/react/')}>
        React
      </a>
      を参照してください。
    </>
  );
}
