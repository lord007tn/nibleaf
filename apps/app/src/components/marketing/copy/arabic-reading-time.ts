/** Arabic count phrase after «مدة القراءة:» (nominative): 1 دقيقة واحدة، 2 دقيقتان، 3–10 دقائق، 11+ دقيقة. */
function arabicMinutes(minutes: number): string {
  if (minutes === 1) return 'دقيقة واحدة';
  if (minutes === 2) return 'دقيقتان';
  if (minutes >= 3 && minutes <= 10) return `${minutes} دقائق`;
  return `${minutes} دقيقة`;
}

/** An article's reading time on an Arabic page. */
export const arabicReadingTime = (minutes: number): string => `مدة القراءة: ${arabicMinutes(minutes)}`;
