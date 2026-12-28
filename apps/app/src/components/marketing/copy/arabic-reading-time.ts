import { arabicCount } from './arabic-count';

const MINUTES = { one: 'دقيقة واحدة', two: 'دقيقتان', few: 'دقائق', many: 'دقيقة' };

/** An article's reading time on an Arabic page. */
export const arabicReadingTime = (minutes: number): string => `مدة القراءة: ${arabicCount(minutes, MINUTES)}`;
