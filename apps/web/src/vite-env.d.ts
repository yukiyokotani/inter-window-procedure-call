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
