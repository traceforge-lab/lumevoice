import assert from 'node:assert/strict';
import { request } from 'node:https';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDeviceServer } from '../device.mjs';
import { measureTurn } from '../scripts/benchmark-turn.mjs';

const openssl = process.env.TEST_OPENSSL || 'openssl';
const haveOpenSSL = spawnSync(openssl, ['version'], { stdio: 'ignore' }).status === 0;
const token = 'a'.repeat(64);

function openTurn(port, ca, authorization, text, version = 'v1') {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1', port, ca, path: `/${version}/turn?language=en`, method: 'POST',
      headers: {
        Authorization: authorization, 'Content-Type': 'audio/wav', 'Content-Length': Buffer.byteLength(text),
      },
    }, res => resolve(res));
    req.on('error', reject);
    req.end(text);
  });
}

async function post(port, ca, authorization, text) {
  const res = await openTurn(port, ca, authorization, text);
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  return { status: res.statusCode, headers: res.headers, data: Buffer.concat(chunks) };
}

async function gateway(t, options) {
  const directory = await mkdtemp(join(tmpdir(), 'lumevoice-device-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const result = spawnSync(openssl, [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=lumevoice-test', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', 'key.pem', '-out', 'cert.pem',
  ], { cwd: directory, env: { ...process.env, MSYS2_ARG_CONV_EXCL: '*' }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const cert = await readFile(join(directory, 'cert.pem'));
  const server = createDeviceServer({
    cert, key: await readFile(join(directory, 'key.pem')), token,
    ...options,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { port: server.address().port, cert };
}

const tls = { skip: !haveOpenSSL && 'OpenSSL is required to generate a temporary test certificate' };

test('device gateway authenticates TLS turns and preserves only model conversation', tls, async (t) => {
  const calls = [];
  const { port, cert } = await gateway(t, {
    transcribe: async (bytes) => bytes.toString(),
    ask: async (messages) => { calls.push(messages); return 'Hello.'; },
    speak: async (text) => Buffer.from(text),
  });
  await assert.rejects(post(port, undefined, `Bearer ${token}`, 'Hello'));
  assert.equal((await post(port, cert, 'Bearer wrong', 'Hello')).status, 401);
  const timer = await post(port, cert, `Bearer ${token}`, 'Set a timer for 30 seconds');
  assert.equal(timer.status, 200);
  assert.equal(timer.headers['x-lume-timer-seconds'], '30');
  assert.equal(timer.headers['content-type'], 'audio/wav');
  assert.equal(calls.length, 0);
  await post(port, cert, `Bearer ${token}`, 'Hello');
  const response = await post(port, cert, `Bearer ${token}`, 'Did I just say hello?');
  assert.equal(response.data.toString(), 'Hello.');
  assert.equal(response.headers['x-lume-timer-seconds'], undefined);
  assert.deepEqual(calls[1].map(item => item.content), ['Hello', 'Hello.', 'Did I just say hello?']);
});

function wave() {
  const sample = Buffer.alloc(46);
  sample.write('RIFF');
  sample.writeUInt32LE(2, 40);
  return sample;
}

test('streaming device receives audio before the model finishes its reply', tls, async (t) => {
  let release;
  const continueModel = new Promise(resolve => { release = resolve; });
  const ask = async () => { throw new Error('Buffered adapter must not run'); };
  ask.stream = async function* () {
    yield 'This is the first spoken sentence.';
    await continueModel;
    yield ' This is the second spoken sentence.';
  };
  const spoken = [];
  const { port, cert } = await gateway(t, {
    ask, transcribe: async () => 'Tell me a story', speak: async phrase => { spoken.push(phrase); return wave(); },
  });
  const response = await openTurn(port, cert, `Bearer ${token}`, 'sample', 'v2');
  const timer = setTimeout(() => { release(); response.destroy(); }, 2000);
  try {
    assert.equal(response.headers['content-type'], 'application/vnd.lumevoice.audio');
    assert.equal(response.headers['transfer-encoding'], undefined);
    const iterator = response[Symbol.asyncIterator]();
    let first = Buffer.alloc(0);
    while (first.length < 7) {
      const { value } = await iterator.next();
      assert.ok(value);
      first = Buffer.concat([first, value]);
    }
    assert.deepEqual(first, Buffer.from([1, 2, 0, 0, 0, 0, 0]));
    assert.deepEqual(spoken, ['This is the first spoken sentence.']);
    release();
    const tail = [];
    for await (const bytes of iterator) tail.push(bytes);
    assert.deepEqual(Buffer.concat(tail), Buffer.from([1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  } finally {
    clearTimeout(timer);
    release();
    response.destroy();
  }
});

test('disconnecting before the first audio cancels transcription and frees the gateway', tls, async (t) => {
  let stopped;
  const aborted = new Promise(resolve => { stopped = resolve; });
  const { port, cert } = await gateway(t, {
    transcribe: async (bytes, lang, signal) => {
      if (bytes.toString() !== 'blocked') return 'Set a timer for 10 seconds';
      await once(signal, 'abort', { signal }).catch(() => {});
      stopped();
      signal.throwIfAborted();
    },
    speak: async () => wave(),
  });
  const response = await openTurn(port, cert, `Bearer ${token}`, 'blocked', 'v2');
  response.destroy();
  await Promise.race([
    aborted,
    new Promise((_, reject) => setTimeout(reject, 1500, new Error('No upstream cancellation')).unref()),
  ]);
  const next = await openTurn(port, cert, `Bearer ${token}`, 'next', 'v2');
  const chunks = [];
  for await (const chunk of next) chunks.push(chunk);
  assert.equal(next.statusCode, 200);
  assert.deepEqual(Buffer.concat(chunks), Buffer.from([2,4,0,0,0,10,0,0,0,1,2,0,0,0,0,0,0,0,0,0,0]));
});

test('benchmark measures a complete stream without counting a timer as audio', tls, async (t) => {
  const { port, cert } = await gateway(t, {
    transcribe: async () => 'Set a timer for 10 seconds',
    speak: async () => wave(),
  });
  const sample = {
    gateway: `https://127.0.0.1:${port}`, cert, token, recording: Buffer.from('sample'), language: 'en',
  };
  for (const version of ['v1', 'v2']) {
    const report = await measureTurn({ ...sample, version });
    assert.equal(report.audioBytes, 2);
    assert.ok(report.totalMs >= report.firstAudioMs && report.firstAudioMs >= report.headersMs);
  }
});
