// Unit tests for long requests (no network):  node --test functions/lib/test/longRequests.test.js
// The service name runs to 500 characters, the request text to BRIEF_MAX_PAGES pages, and long texts are
// chunked / clipped / searched without losing anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BRIEF_MAX_LENGTH,
  BRIEF_MAX_PAGES,
  BRIEF_PAGE_CHARS,
  COMPOSED_BRIEF_MAX,
  DIRECT_PROMPT_MAX,
  BRIEF_INLINE_MAX,
  SERVICE_NAME_MAX,
  agentDetailsSchema,
  assistRequestInput,
  chunkText,
  clipForPrompt,
  composeRequestBrief,
  createBidRequestInput,
  draftBidInput,
  fallbackPublicSummary,
  normalizeForSearch,
  pageCount,
  recommendationsInput,
  requesterDetailsInputSchema,
  researchDraftInput,
  textContains,
  PUBLIC_SUMMARY_MAX,
} from '@obms/shared';

const REQ = { service_name: 'שירותי תמיכה', document_classification: 'בלמ"ס', annual_budget: 900000, contract_years: 3 };
const page = 'שירותי תמיכה טכנית במערכות המידע של הארגון, כולל זמינות של 24 שעות. '.repeat(50).slice(0, BRIEF_PAGE_CHARS);
const pages = (n: number) => page.repeat(Math.ceil(n)).slice(0, Math.round(n * BRIEF_PAGE_CHARS));

test('the request text may run to 200 pages', () => {
  assert.equal(BRIEF_MAX_PAGES, 200);
  assert.equal(BRIEF_MAX_LENGTH, 200 * BRIEF_PAGE_CHARS);
  assert.equal(pageCount(pages(200)), 200);
  assert.ok(createBidRequestInput.safeParse({ brief: pages(200), details: REQ }).success);
  assert.ok(draftBidInput.safeParse({ type: 'service', brief: pages(200) }).success);
});

test('notes and chosen recommendations on top of a full-length request never block saving it (the reported bug)', () => {
  const brief = pages(200);
  const composed = composeRequestBrief(brief, 'ה'.repeat(2000), Array.from({ length: 6 }, (_, i) => `המלצה ${i} `.repeat(30).slice(0, 300)));
  assert.ok(composed.length > BRIEF_MAX_LENGTH, 'the joined text is longer than the description limit');
  assert.ok(composed.length <= COMPOSED_BRIEF_MAX);
  assert.ok(createBidRequestInput.safeParse({ brief: composed, details: REQ }).success);
  assert.equal(createBidRequestInput.safeParse({ brief: 'x'.repeat(COMPOSED_BRIEF_MAX + 1), details: REQ }).success, false);
});

test('the screens that send the request text to the AI accept the full length', () => {
  const brief = pages(200);
  assert.ok(assistRequestInput.safeParse({ mode: 'chat', brief, details: {}, history: [], qualityAsked: 0 }).success);
  assert.ok(researchDraftInput.safeParse({ brief, details: {} }).success);
  assert.ok(recommendationsInput.safeParse({ brief, details: {} }).success);
});

test('the service name runs to 500 characters (chat and form), the other short answers keep their limits', () => {
  assert.equal(SERVICE_NAME_MAX, 500);
  const name500 = 'ש'.repeat(500);
  assert.ok(agentDetailsSchema.safeParse({ service_name: name500 }).success);
  assert.equal(agentDetailsSchema.safeParse({ service_name: name500 + 'x' }).success, false);
  assert.ok(requesterDetailsInputSchema.safeParse({ ...REQ, service_name: name500 }).success);
  assert.equal(requesterDetailsInputSchema.safeParse({ ...REQ, service_name: name500 + 'x' }).success, false);
  assert.equal(requesterDetailsInputSchema.safeParse({ ...REQ, work_hours: 'x'.repeat(201) }).success, false);
  assert.equal(agentDetailsSchema.safeParse({ document_classification: 'x'.repeat(41) }).success, false);
});

test('chunks cover the whole text, in order, near the target size, cut at paragraph breaks', () => {
  const text = Array.from({ length: 400 }, (_, i) => `סעיף ${i}: ${'דרישה '.repeat(40)}`).join('\n\n');
  const chunks = chunkText(text, 10000);
  assert.equal(chunks.join(''), text);
  assert.ok(chunks.length > 1);
  for (const c of chunks.slice(0, -1)) {
    assert.ok(c.length <= 10000 && c.length >= 6000, String(c.length));
    assert.ok(c.endsWith('\n'), 'cut after a line break');
  }
  assert.deepEqual(chunkText('קצר', 10000), ['קצר']);
  assert.deepEqual(chunkText('', 10000), []);
  const noBreaks = 'א'.repeat(25000); // no separator at all: hard cut, still complete
  assert.equal(chunkText(noBreaks, 10000).join(''), noBreaks);
});

test('clipping keeps short texts and says how much of a long one was left out', () => {
  assert.equal(clipForPrompt('abc', 10), 'abc');
  const out = clipForPrompt('x'.repeat(100), 10);
  assert.ok(out.startsWith('x'.repeat(10)));
  assert.ok(out.includes('90'));
  assert.ok(DIRECT_PROMPT_MAX <= BRIEF_INLINE_MAX * 2 && BRIEF_INLINE_MAX < 1_000_000 / 3, 'inline text fits a document');
});

test('a value is found in the text regardless of number formatting and Hebrew points', () => {
  assert.ok(textContains('מסגרת של 1,200,000 ש"ח לשנה', '1200000'));
  assert.ok(textContains('מסגרת של 1200000 ש״ח', '1,200,000'));
  assert.ok(textContains('שֵׁרוּת תמיכה', 'שרות'));
  assert.ok(textContains('Service   Desk', 'service desk'));
  assert.equal(textContains('abc', ''), false);
  assert.equal(normalizeForSearch('  A\n\nB  '), 'a b');
});

test('the public summary fallback is capped like the model summary', () => {
  assert.equal(fallbackPublicSummary(pages(200)).length, PUBLIC_SUMMARY_MAX);
  assert.equal(fallbackPublicSummary('תיאור קצר'), 'תיאור קצר');
});
