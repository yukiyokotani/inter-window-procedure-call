import en from '@/docs/content/getting-started.en.md?doc';
import ja from '@/docs/content/getting-started.ja.md?doc';
import { mountDoc } from '@/docs/mount';

mountDoc('', { en, ja });
