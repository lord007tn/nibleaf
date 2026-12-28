/** An Arabic noun after a number: `one` and `two` replace the number, `few` follows 3–10 and the same range of every later hundred, `many` the rest. */
interface CountedNoun {
  one: string;
  two: string;
  few: string;
  many: string;
}

/** An Arabic count phrase (nominative): نجمة واحدة، نجمتان، 3 نجوم، 11 نجمة، 103 نجوم. */
export function arabicCount(count: number, noun: CountedNoun): string {
  if (count === 1) return noun.one;
  if (count === 2) return noun.two;
  const mod100 = count % 100;
  return `${count.toLocaleString('en-US')} ${mod100 >= 3 && mod100 <= 10 ? noun.few : noun.many}`;
}
