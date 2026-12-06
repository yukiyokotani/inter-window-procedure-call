import { ReturnValueParentBody } from '@/components/return-value-parent';
import { tr } from '@/lib/i18n';
import { mount } from '@/mount';
import CHILD_SNIPPET from '@/snippets/dialog/child.ts?highlight';
import CONTRACT from '@/snippets/dialog/contract.ts?highlight';
import PARENT_SNIPPET from '@/snippets/dialog/parent.ts?highlight';

function Page() {
  return (
    <ReturnValueParentBody
      noopener={false}
      session='MessagePort'
      childRoute='./child/'
      contractSnippet={CONTRACT}
      parentSnippet={PARENT_SNIPPET}
      childSnippet={CHILD_SNIPPET}
      intro={tr(
        <>
          A call that returns a value, over a{' '}
          <strong className='font-semibold text-foreground'>
            dedicated MessagePort
          </strong>
          . The calls are the same as in the BroadcastChannel demo. The
          difference is that the popup is opened without{' '}
          <code className='font-mono'>noopener</code>, so it keeps{' '}
          <code className='font-mono'>window.opener</code> and may share the
          parent&apos;s event loop.
          <br />
          Use this mode for the simplest setup, or when the popup is
          cross-origin. Use the <code className='font-mono'>noopener</code> mode
          when the popup must keep responding while the parent is busy.
        </>,
        <>
          <strong className='font-semibold text-foreground'>
            専用の MessagePort
          </strong>
          を使った、値を返す呼び出しです。呼び出しのコードは BroadcastChannel
          版のデモと同じです。違いは、ポップアップを{' '}
          <code className='font-mono'>noopener</code> なしで開くので{' '}
          <code className='font-mono'>window.opener</code>{' '}
          が残り、親とイベントループを共有する場合があることです。
          <br />
          構成を最も単純にしたいときや、ポップアップがクロスオリジンのときは、このモードを使います。親が処理中でもポップアップを応答させたいときは、
          <code className='font-mono'>noopener</code> のモードを使います。
        </>
      )}
    />
  );
}

mount(<Page />);
