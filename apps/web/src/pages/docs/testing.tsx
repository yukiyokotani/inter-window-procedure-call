import en from '@/docs/content/testing.en.md?doc';
import ja from '@/docs/content/testing.ja.md?doc';
import { mountDoc } from '@/docs/mount';

mountDoc('testing', { en, ja });
