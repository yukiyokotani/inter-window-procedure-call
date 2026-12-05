import { ReturnValueParentBody } from '@/components/return-value-parent';
import { tr } from '@/lib/i18n';
import { mount } from '@/mount';
import CHILD_SNIPPET from '@/snippets/dialog/child.tsx?highlight';
import CONTRACT from '@/snippets/dialog/contract.ts?highlight';
import PARENT_SNIPPET from '@/snippets/dialog/parent.broadcast.tsx?highlight';

function Page() {
  return (
    <ReturnValueParentBody
      noopener
      session='BroadcastChannel'
      childRoute='./child/'
      contractSnippet={CONTRACT}
      parentSnippet={PARENT_SNIPPET}
      childSnippet={CHILD_SNIPPET}
      intro={tr(
        <>
          The same call that returns a value, but the popup opens with{' '}
          <code className='font-mono'>noopener</code>: it has no reference to
          the parent and talks over its own{' '}
          <strong className='font-semibold text-foreground'>
            BroadcastChannel session
          </strong>{' '}
          (same origin only). It usually runs on its own event loop, so a
          long-running task in the parent does not freeze the dialog.
        </>,
        <>
          同じく値を返す呼び出しですが、ポップアップを{' '}
          <code className='font-mono'>noopener</code>{' '}
          で開きます。ポップアップは親への参照を持たず、専用の
          <strong className='font-semibold text-foreground'>
            BroadcastChannel セッション
          </strong>
          （同一オリジンのみ）で通信します。多くの場合イベントループが別になるので、親で時間のかかる処理が動いていても、ダイアログは固まりません。
        </>
      )}
    />
  );
}

mount(<Page />);
