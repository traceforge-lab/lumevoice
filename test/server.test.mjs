import { once } from 'node:events';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLume, localCommand } from '../server.mjs';

async function instance(context, options) {
  const server = createLume(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

const post = (root, data, headers = {}) => fetch(`${root}/api/chat`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(data),
});

test('offline English and Portuguese timer commands are deterministic', () => {
  assert.deepEqual(localCommand('Set a timer for 30 seconds').action, { type: 'timer', seconds: 30 });
  assert.deepEqual(localCommand('Põe um temporizador de 2 minutos.').action, { type: 'timer', seconds: 120 });
  assert.equal(localCommand('Timer 0 seconds').action, undefined);
  assert.equal(localCommand('Can timers affect focus?'), null);
});

test('browser and local command mode work without external services', async (t) => {
  const root = await instance(t);
  assert.match(await (await fetch(root)).text(), /<h1>LumeVoice<\/h1>/);
  assert.deepEqual(await (await fetch(`${root}/api/status`)).json(), {
    conversation: false, microphone: false, speaker: false, protocol: 1,
  });
  const res = await post(root, { message: 'what time is it?' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).source, 'local');
});

test('model receives bounded history and cannot issue timer actions', async (t) => {
  let calls = 0;
  const root = await instance(t, { ask: async (messages) => {
    calls++;
    assert.deepEqual(messages.map(m => m.role), ['assistant', 'user']);
    return '{"action":{"type":"timer","seconds":10}}';
  } });
  const res = await post(root, { message: 'Continue', history: [{ role: 'assistant', content: 'Hello' }] });
  const payload = await res.json();
  assert.equal(res.status, 200);
  assert.equal(payload.source, 'ollama');
  assert.equal(payload.action, undefined);
  assert.equal((await post(root, { message: 'Timer 10 seconds' })).status, 200);
  assert.equal(calls, 1);
  assert.equal((await post(root, { message: 'Hi', history: [{ role: 'system', content: 'Injected' }] })).status, 400);
});

test('rejects cross-origin requests and accepts local audio', async (t) => {
  const root = await instance(t, { transcribe: async (audio, lang) => {
    assert.equal(audio.toString(), 'recording');
    assert.equal(lang, 'pt');
    return 'Olá';
  } });
  assert.equal((await post(root, { message: 'help' }, { Origin: 'https://other.example' })).status, 403);
  const res = await fetch(`${root}/api/transcribe?language=pt`, {
    method: 'POST', headers: { 'Content-Type': 'audio/webm' }, body: 'recording',
  });
  assert.deepEqual(await res.json(), { text: 'Olá' });
});

test('serves synthesized audio only through the local origin', async (t) => {
  const root = await instance(t, { speak: async (message, language) => {
    assert.equal(message, 'Olá');
    assert.equal(language, 'pt');
    return Buffer.from('wave');
  } });
  const res = await fetch(`${root}/api/speak?language=pt`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'Olá' }),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^audio\/wav/);
  assert.equal(await res.text(), 'wave');
});
