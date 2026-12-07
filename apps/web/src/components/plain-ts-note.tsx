import { Fragment } from 'react';

import { href, tr } from '@/lib/i18n';
import { DOCS, docPath } from '@/site';

const FRAMEWORKS = DOCS.filter((doc) => doc.group === 'frameworks');

/**
 * One line under a demo's code: the module shown is the one this page runs,
 * it has no framework in it, and where each framework's entry point is
 * documented.
 */
export function PlainTsNote() {
  const links = FRAMEWORKS.map((doc, index) => (
    <Fragment key={doc.slug}>
      {index > 0 && tr(', ', '、')}
      <a
        className='underline underline-offset-4'
        href={href(docPath(doc.slug))}
      >
        {doc.title.en}
      </a>
    </Fragment>
  ));
  return tr(
    <>
      This page runs the module shown here. It uses the core API and no
      framework; the page&apos;s own UI only calls it. For the entry point of a
      framework, see {links}.
    </>,
    <>
      このページは、ここに表示しているモジュールをそのまま実行しています。モジュールはコア
      API だけを使い、フレームワークには依存しません。ページの UI
      はこれを呼び出しているだけです。フレームワーク向けのエントリーポイントについては、各ページを参照してください:{' '}
      {links}
    </>
  );
}
