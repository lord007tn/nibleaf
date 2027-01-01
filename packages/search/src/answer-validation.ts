import type { GroundedCitation } from './answer';
import { normalizeArabicSearchText } from './arabic';
import { type SearchChunk, searchChunkSnippet } from './hybrid';

export type CitationPolicy = 'strict' | 'chat';
export type CitedAnswerValidation =
  | { status: 'answered'; answer: string; citations: GroundedCitation[]; droppedParagraphs: number }
  | { status: 'no_answer'; reason: 'unknown_citation' | 'uncited' | 'empty' };

/** Source card for an `S#` id, or undefined when the id names no supplied chunk. */
export const citationFor = (id: string, chunks: SearchChunk[], query: string): GroundedCitation | undefined => {
  const match = id.match(/^S([1-9][0-9]*)$/);
  const chunk = match ? chunks[Number(match[1]) - 1] : undefined;
  if (!chunk) return undefined;
  return {
    id,
    pageId: chunk.pageId,
    title: chunk.title,
    path: chunk.path,
    heading: chunk.heading || undefined,
    ...(chunk.anchor ? { anchor: chunk.anchor } : {}),
    snippet: searchChunkSnippet(chunk, query, 260),
    direction: chunk.direction,
    language: chunk.language,
  };
};

const idsIn = (text: string) => [...text.matchAll(/\[(S[1-9][0-9]*)\]/g)].map((match) => match[1] as string);

const nextFence = (line: string, fence: string, requireBareClose = false) => {
  const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
  if (!marker?.[1]) return fence;
  if (!fence) return marker[1];
  if (requireBareClose && line.slice(marker[0].length).trim()) return fence;
  return marker[1][0] === fence[0] && marker[1].length >= fence.length ? '' : fence;
};

/** Blank lines inside matching Markdown fences do not end a block. */
const markdownBlocks = (text: string): string[] => {
  const blocks: string[] = [];
  let lines: string[] = [];
  let fence = '';
  for (const line of text.split('\n')) {
    fence = nextFence(line, fence);
    if (!line.trim() && !fence) {
      if (lines.length) blocks.push(lines.join('\n').trim());
      lines = [];
    } else lines.push(line);
  }
  if (lines.length) blocks.push(lines.join('\n').trim());
  return blocks.filter(Boolean);
};

/** Collapse whitespace in one tokenization pass, retaining offsets so a
 * supported remainder keeps its original Markdown. Work and storage are linear. */
const refusalText = (text: string) => {
  const parts: string[] = [];
  const offsets: number[] = [];
  for (const word of text.matchAll(/\S+/gu)) {
    if (parts.length) {
      parts.push(' ');
      offsets.push(word.index);
    }
    parts.push(word[0]);
    for (let index = 0; index < word[0].length; index++) offsets.push(word.index + index);
  }
  offsets.push(text.length);
  return { normalized: parts.join(''), offsets };
};

const isCitationGroup = (label: string) => label.split(/[,;،؛]/u).every((id) => /^S\d+$/u.test(id.trim()));

/** Keep whole steps, paragraphs and closed code before a cut. Leave the
 * citation checks (including uncited and unknown claims) to validation. */
export const completeChatPrefix = (text: string): string => {
  const lines = text.split('\n');
  let fence = '';
  let end = 0;
  for (const [index, line] of lines.entries()) {
    const previous = fence;
    fence = nextFence(line, fence, true);
    if (fence) continue;
    const content = line.trimEnd();
    const open = content.lastIndexOf('[');
    const endsWithCitation = open >= 0 && content.endsWith(']') && isCitationGroup(content.slice(open + 1, -1));
    const sentence = /[.!?؟。！？।]$/u.test(content) && !/^\s*\d+\.$/.test(content);
    if (previous || endsWithCitation || sentence) end = index + 1;
  }
  return lines.slice(0, end).join('\n');
};

/** Each bracket range is visited once, including malformed/nested markers. */
const withoutSentenceCitations = (sentence: string) => {
  const parts: string[] = [];
  let cursor = 0;
  while (cursor < sentence.length) {
    const open = sentence.indexOf('[', cursor);
    const close = open < 0 ? -1 : sentence.indexOf(']', open + 1);
    if (close < 0) break;
    const inner = sentence.lastIndexOf('[', close);
    if (isCitationGroup(sentence.slice(inner + 1, close))) parts.push(sentence.slice(cursor, inner));
    else parts.push(sentence.slice(cursor, close + 1));
    cursor = close + 1;
  }
  parts.push(sentence.slice(cursor));
  return parts.join('');
};

/** Match only normalized text. The sentence classes are disjoint, and all
 * refusal patterns are anchored without quantified whitespace groups. */
const withoutRefusal = (text: string): string => {
  const { normalized, offsets } = refusalText(text);
  const sentences = /[^.!?؟]+[.!?؟]*/gu;
  let declined = false;
  for (let match = sentences.exec(normalized); match !== null; match = sentences.exec(normalized)) {
    let end = sentences.lastIndex;
    // Consume trailing citation groups without a repeated whitespace regex.
    while (end < normalized.length) {
      const start = normalized[end] === ' ' ? end + 1 : end;
      if (normalized[start] !== '[') break;
      let close = start + 1;
      while (close < normalized.length && 'S0123456789 ,;،؛'.includes(normalized[close] ?? '')) close++;
      if (normalized[close] !== ']' || !isCitationGroup(normalized.slice(start + 1, close))) break;
      end = close + 1;
    }
    sentences.lastIndex = end;
    const sentence = normalized.slice(match.index, end);
    // Removing a marker can join two normalized spaces; this isolated replace
    // is linear too, without adjacent or nested quantified groups.
    let prose = normalizeArabicSearchText(withoutSentenceCitations(sentence)).replace(/ +/g, ' ').trim().toLowerCase();
    if (prose.startsWith('sorry') || prose.startsWith('عذرا')) {
      let start = prose.startsWith('sorry') ? 5 : 4;
      while (start < prose.length && ' ،,:'.includes(prose[start] ?? '')) start++;
      prose = prose.slice(start);
    }
    const refusal =
      /^(?:I (?:couldn['’]t|could not|can['’]t|cannot) (?:verify|find|answer)\b|(?:The supplied documentation|The documentation|The docs) (?:does not|do not|doesn['’]t|don['’]t) (?:state|mention|cover|describe)\b|لم اجد (?:اجابه|اجابة|معلومات)|لا (?:اجد|يمكنني تاكيد))/iu.test(
        prose,
      );
    if (refusal) {
      const connector = sentence.match(/\b(?:but|however|instead)\b[,،]? ?|لكن[,،]? ?/iu);
      if (connector?.index !== undefined) return text.slice(offsets[match.index + connector.index + connector[0].length]).trim();
      declined = true;
      continue;
    }
    if (declined && /^(?:try (?:another|a different|searching|asking)|contact (?:our )?support|جرب |حاول |تواصل مع الدعم)/iu.test(prose)) continue;
    return text.slice(offsets[match.index]).trim();
  }
  return declined ? '' : text;
};

export const validateCitedAnswer = (answer: string, chunks: SearchChunk[], query: string, policy: CitationPolicy): CitedAnswerValidation => {
  let text = answer.trim();
  if (!text) return { status: 'no_answer', reason: 'empty' };
  text = withoutRefusal(text);
  if (!text) return { status: 'no_answer', reason: 'uncited' };
  if (policy === 'chat')
    text = text.replace(/\[(S\d+(?:\s*[,;،؛]\s*S\d+)+)\]/g, (_, group: string) =>
      group
        .split(/\s*[,;،؛]\s*/)
        .map((id) => `[${id}]`)
        .join(''),
    );
  const known = new Set(chunks.map((_, index) => `S${index + 1}`));
  // Include malformed numeric ids (S0, S01) in the unknown-id guard.
  if ([...text.matchAll(policy === 'chat' ? /\[(S\d+)\]/g : /\[(S[1-9][0-9]*)\]/g)].some((match) => !known.has(match[1] ?? '')))
    return { status: 'no_answer', reason: 'unknown_citation' };
  if (!idsIn(text).length) return { status: 'no_answer', reason: 'uncited' };
  let droppedParagraphs = 0;
  if (policy === 'strict') {
    if (
      text
        .split(/\n\s*\n/)
        .filter((block) => block.trim())
        .some((block) => !idsIn(block).length)
    )
      return { status: 'no_answer', reason: 'uncited' };
  } else {
    const blocks = markdownBlocks(text);
    // Disjoint parts keep this linear on long runs of spaces (CodeQL js/polynomial-redos).
    // A short bold line such as "**From the app:**" is a section label, not a
    // claim; models use it in place of a Markdown heading. A bold sentence (ending
    // in . ! ? or ؟) is still a claim. Bounded, so linear.
    const heading = (block: string) =>
      /^#{1,6}[ \t]+\S[^\n]*$/.test(block) || /^(?:\*\*|__)[^\n*_]{0,79}[^\n*_.!?؟](?:\*\*|__):?$/.test(block.trim());
    const code = (block: string) => /^\s*(`{3,}|~{3,})/.test(block);
    const list = (block: string) => /^\s*(?:[-*+]|\d+[.)])\s/.test(block);
    const substantive = blocks.map((block, index) => {
      if (heading(block) || code(block)) return false;
      const next = blocks[index + 1];
      if (block.length <= 200 && block.endsWith(':') && next && (idsIn(next).length || code(next) || list(next))) return false;
      // Models often cite a list of steps in the sentence right after it
      // ("…up to 500 notes. [S1]"). That adjacent citation covers the list.
      if (list(block) && !idsIn(block).length && next && !heading(next) && idsIn(next).length) return false;
      return true;
    });
    // Uncited substantive blocks are removed, never shown; an uncited opening
    // summary is removed like any other. Removals may account for at most one
    // third of substantive blocks (including cited lists), or the answer is
    // withdrawn.
    const kept = blocks.filter((block, index) => {
      if (substantive[index] && !idsIn(block).length) {
        droppedParagraphs++;
        return false;
      }
      return true;
    });
    if (droppedParagraphs > substantive.filter(Boolean).length / 3) return { status: 'no_answer', reason: 'uncited' };
    while (kept.length && heading(kept.at(-1) ?? '') && !idsIn(kept.at(-1) ?? '').length) kept.pop();
    text = kept.join('\n\n');
  }
  const citations = [...new Set(idsIn(text))].flatMap((id) => citationFor(id, chunks, query) ?? []);
  return { status: 'answered', answer: text, citations, droppedParagraphs };
};
