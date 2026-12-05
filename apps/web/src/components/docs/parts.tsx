import { Fragment, type ReactNode } from 'react';

import { CodeBlock } from '@/components/code-block';

/** Text with `backticks` rendered as inline code. */
export function Inline({ children }: { children: string }) {
  return (
    <>
      {children
        .split('`')
        .map((part, index) =>
          index % 2 === 1 ? (
            <code key={index}>{part}</code>
          ) : (
            <Fragment key={index}>{part}</Fragment>
          )
        )}
    </>
  );
}

const escape = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Shell commands in the site's code block, without highlighting. */
export function Commands({ lines }: { lines: string[] }) {
  const code = lines.join('\n');
  return (
    <CodeBlock
      filename='shell'
      snippet={{ code, html: `<pre><code>${escape(code)}</code></pre>` }}
    />
  );
}

/** A table in the documentation's table style; scrolls inside its own box. */
export function DocTable({
  label,
  head,
  children
}: {
  label: string;
  head: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className='doc-prose'>
      <div className='doc-table' tabIndex={0} role='group' aria-label={label}>
        <table>
          <thead>{head}</thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </div>
  );
}
