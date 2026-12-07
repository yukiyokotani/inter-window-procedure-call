import spec from 'virtual:iwpc-spec';

import { lang, tr } from '@/lib/i18n';

const count = new Intl.NumberFormat(lang === 'ja' ? 'ja-JP' : 'en-US');

/** The model check in four numbers, all read from the spec at build time. */
export function SpecFacts({ columns = 4 }: { columns?: 2 | 4 }) {
  // Both models: the connection (`Iwpc.tla`) and the window tree.
  const configs = [...spec.configs, ...spec.tree.configs];
  const largest = Math.max(...configs.map((config) => config.states ?? 0));
  const facts = [
    {
      value: count.format(spec.properties.length + spec.tree.properties.length),
      label: tr('properties checked', '検査している性質')
    },
    {
      value: count.format(configs.length),
      label: tr(
        'configurations on every pull request',
        'プルリクエストごとに検査する構成'
      )
    },
    {
      value: count.format(spec.mutants.length + spec.tree.mutants.length),
      label: tr(
        'mutants that must be caught',
        '検出しなければならないミュータント'
      )
    },
    {
      value: count.format(largest),
      label: tr(
        'distinct states in the largest configuration',
        '最大の構成で探索する状態数'
      )
    }
  ];
  return (
    <dl
      className={
        'grid grid-cols-2 content-start gap-3' +
        (columns === 4 ? ' sm:grid-cols-4' : '')
      }
    >
      {facts.map((fact) => (
        <div
          key={fact.label}
          className='flex flex-col-reverse justify-end gap-1 rounded-lg border border-border bg-card/40 p-4 backdrop-blur-sm'
        >
          <dt className='text-xs leading-relaxed text-muted-foreground'>
            {fact.label}
          </dt>
          <dd className='font-mono text-2xl font-semibold tabular-nums'>
            {fact.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
