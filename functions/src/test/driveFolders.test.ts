// Unit tests (no network):  node --test functions/lib/test/driveFolders.test.js
// Case documents go to OBS/<yyyy>/<mm>/<dd> by the case's Israel-time creation date; research and supplier
// structuring retry once when the tool output is cut at max_tokens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type Anthropic from '@anthropic-ai/sdk';
import { israelDateParts } from '../services/bidNumber.js';
import { createWithRetry } from '../services/aiService.js';

test('the case folder date is the Israel calendar date, zero-padded', () => {
  assert.deepEqual(israelDateParts(Date.UTC(2026, 11, 21, 9, 0)), { yyyy: '2026', mm: '12', dd: '21' });
  // 22:30 UTC on Dec 31 is already Jan 1 in Israel (UTC+2): the new year's folder.
  assert.deepEqual(israelDateParts(Date.UTC(2026, 11, 31, 22, 30)), { yyyy: '2027', mm: '01', dd: '01' });
  assert.deepEqual(israelDateParts(Date.UTC(2027, 2, 5, 12, 0)), { yyyy: '2027', mm: '03', dd: '05' });
  // summer time (UTC+3): 21:30 UTC on Jul 9 is Jul 10 in Israel
  assert.deepEqual(israelDateParts(Date.UTC(2027, 6, 9, 21, 30)), { yyyy: '2027', mm: '07', dd: '10' });
});

const msg = (stop: string) => ({ stop_reason: stop, content: [{ type: 'tool_use', input: { ok: true } }] }) as unknown as Anthropic.Messages.Message;

test('a tool result cut at max_tokens is retried once with a larger budget and a request for brevity', async () => {
  const calls: Anthropic.Messages.MessageCreateParamsNonStreaming[] = [];
  const answers = [msg('max_tokens'), msg('tool_use')];
  const client = { messages: { create: async (b: Anthropic.Messages.MessageCreateParamsNonStreaming) => (calls.push(b), answers.shift()!) } } as unknown as Pick<Anthropic, 'messages'>;
  const out = await createWithRetry(client, { model: 'm', max_tokens: 16000, messages: [{ role: 'user', content: 'x' }] });
  assert.equal(out.stop_reason, 'tool_use');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].max_tokens, 20000, 'doubled, capped below the SDK non-streaming limit');
  assert.match(String(calls[1].system), /concise/);
});

test('a complete tool result is not retried', async () => {
  let n = 0;
  const client = { messages: { create: async () => (n++, msg('tool_use')) } } as unknown as Pick<Anthropic, 'messages'>;
  await createWithRetry(client, { model: 'm', max_tokens: 4000, messages: [{ role: 'user', content: 'x' }] });
  assert.equal(n, 1);
});
