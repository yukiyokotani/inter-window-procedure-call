import { DocBody, DocShell } from '@/components/docs/doc-shell';
import type { Doc } from '@/lib/doc';
import { lang } from '@/lib/i18n';
import { mount } from '@/mount';
import type { Lang } from '@/site';

/** Mounts a Markdown documentation page in the page's language. */
export function mountDoc(slug: string, content: Record<Lang, Doc>) {
  mount(
    <DocShell slug={slug} label={content[lang].label}>
      <DocBody doc={content[lang]} />
    </DocShell>
  );
}
