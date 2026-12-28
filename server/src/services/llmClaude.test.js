import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { llmChat, llmConfigured, modelForJob, readAnthropicReply } from './llm.js';

const KEYS = [
  'LOCAL_LLM_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL',
  'ANTHROPIC_MODEL_BULK', 'ANTHROPIC_MODEL_CHAT', 'OPENAI_API_KEY',
];
const before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const realFetch = global.fetch;

function only(env) {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
}

afterEach(() => {
  global.fetch = realFetch;
  for (const k of KEYS) {
    if (before[k] === undefined) delete process.env[k];
    else process.env[k] = before[k];
  }
});

const text = (t) => ({ type: 'text', text: t });
const thinking = { type: 'thinking', thinking: '', signature: 's' };

describe('readAnthropicReply', () => {
  // The bug this replaced: content[0].text is undefined whenever the model
  // thought first, and a good answer was logged as "unavailable".
  it('finds the answer behind a thinking block', () => {
    const r = readAnthropicReply({ stop_reason: 'end_turn', content: [thinking, text('Buy')] });
    assert.deepEqual(r, { ok: true, content: 'Buy' });
  });

  it('unwraps fenced JSON when JSON was asked for', () => {
    const r = readAnthropicReply(
      { stop_reason: 'end_turn', content: [text('```json\n{"a":1}\n```')] },
      { jsonMode: true }
    );
    assert.deepEqual(JSON.parse(r.content), { a: 1 });
  });

  it('treats a refusal as a failure, not an empty clean result', () => {
    assert.equal(readAnthropicReply({ stop_reason: 'refusal', content: [] }).ok, false);
  });

  it('treats a cut-off JSON answer as a failure', () => {
    const cut = { stop_reason: 'max_tokens', content: [text('{"a":')] };
    assert.equal(readAnthropicReply(cut, { jsonMode: true }).ok, false);
    assert.equal(readAnthropicReply(cut).ok, true);
  });
});

describe('modelForJob', () => {
  it('gives compliance the best model and bulk sorting the cheap one', () => {
    only({});
    assert.equal(modelForJob('screen'), 'claude-opus-5-6');
    assert.equal(modelForJob(), 'claude-opus-5-6');
    assert.equal(modelForJob('rank'), 'claude-haiku-5-5');
  });

  it('lets one job be moved without touching the rest', () => {
    only({ ANTHROPIC_MODEL_CHAT: 'claude-sonnet-5-6' });
    assert.equal(modelForJob('chat'), 'claude-sonnet-5-6');
    assert.equal(modelForJob('screen'), 'claude-opus-5-6');
  });
});

describe('llmChat on Claude', () => {
  it('sends effort and never temperature, which current models reject', async () => {
    only({ ANTHROPIC_API_KEY: 'test-key' });
    let sent;
    global.fetch = async (url, init) => {
      sent = { url, body: JSON.parse(init.body) };
      return { ok: true, json: async () => ({ stop_reason: 'end_turn', content: [thinking, text('ok')] }) };
    };
    const out = await llmChat({
      job: 'screen', temperature: 0,
      messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }],
    });
    assert.equal(out, 'ok');
    assert.equal(sent.url, 'https://api.anthropic.com/v1/messages');
    assert.equal('temperature' in sent.body, false);
    assert.deepEqual(sent.body.output_config, { effort: 'medium' });
    assert.equal(sent.body.system, 's');
  });

  it('ignores a leftover OpenAI key', async () => {
    only({ OPENAI_API_KEY: 'old' });
    global.fetch = async () => { throw new Error('nothing should be called'); };
    assert.equal(llmConfigured(), false);
    assert.equal(await llmChat({ messages: [{ role: 'user', content: 'u' }] }), null);
  });
});
