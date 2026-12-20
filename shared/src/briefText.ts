// Long request texts (up to BRIEF_MAX_PAGES pages): how they are stored and how they reach the AI.
// Pure helpers, shared by the server and the tests.

/** Up to this length the whole text stays on the Firestore document; longer texts live in Storage. */
export const BRIEF_INLINE_MAX = 60000;
/** The start of a long text kept on the document for lists and previews. */
export const BRIEF_EXCERPT_MAX = 5000;
/** Up to this length a prompt gets the whole text (~35k tokens); longer texts reach the AI as a digest. */
export const DIRECT_PROMPT_MAX = 60000;
/** Target size of one digest chunk (characters). */
export const DIGEST_CHUNK_CHARS = 40000;
/** Longest digest (it must fit a prompt next to everything else, and one Firestore document). */
export const DIGEST_MAX = 40000;

/** The text cut to `max` characters, with a note saying how much was left out. */
export function clipForPrompt(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  return `${head}\n\n[… ${text.length - max} תווים נוספים הושמטו]`;
}

/**
 * The text split into chunks of about `size` characters, cutting at a paragraph break (or a line, or a
 * space) near the boundary so a sentence is not split in the middle. Concatenated, the chunks are the text.
 */
export function chunkText(text: string, size = DIGEST_CHUNK_CHARS): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text.length - i <= size) {
      out.push(text.slice(i));
      break;
    }
    const window = text.slice(i, i + size);
    const floor = Math.floor(size * 0.6); // never cut a chunk much shorter than the target
    let cut = window.lastIndexOf('\n\n');
    if (cut < floor) cut = window.lastIndexOf('\n');
    if (cut < floor) cut = window.lastIndexOf(' ');
    if (cut < floor) cut = size;
    else cut += 1; // keep the separator at the end of this chunk
    out.push(text.slice(i, i + cut));
    i += cut;
  }
  return out;
}

/**
 * A form of the text for finding a value in it regardless of formatting: Hebrew points (niqqud) and
 * cantillation removed, thousands separators dropped from numbers, quotes unified, whitespace collapsed,
 * lower-cased.
 */
export function normalizeForSearch(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[֑-ׇ]/g, '')
    .replace(/(\d)[,٬’'](?=\d{3}\b)/g, '$1')
    .replace(/["״“”]/g, '"')
    .replace(/['׳‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Whether `value` appears in `text`, ignoring formatting (see normalizeForSearch). */
export function textContains(text: string, value: string): boolean {
  const v = normalizeForSearch(value);
  return v.length > 0 && normalizeForSearch(text).includes(v);
}
