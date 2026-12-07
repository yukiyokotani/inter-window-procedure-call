/// <reference types="vite/client" />

declare module '*?highlight' {
  import type { Highlighted } from '@/lib/highlight';

  const highlighted: Highlighted;
  export default highlighted;
}

declare module '*?highlight&lang=ts' {
  import type { Highlighted } from '@/lib/highlight';

  const highlighted: Highlighted;
  export default highlighted;
}

declare module '*.md?doc' {
  import type { Doc } from '@/lib/doc';

  const doc: Doc;
  export default doc;
}

declare module 'virtual:iwpc-spec' {
  import type { SpecData } from '@/lib/spec';

  const spec: SpecData;
  export default spec;
}
