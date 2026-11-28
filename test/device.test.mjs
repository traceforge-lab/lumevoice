import assert from 'node:assert/strict';
import { request } from 'node:https';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDeviceServer } from '../device.mjs';

const openssl = process.env.TEST_OPENSSL || 'openssl';
const haveOpenSSL = spawnSync(openssl, ['version'], { stdio: 'ignore' }).status === 0;
const token = 'a'.repeat(64);

function post(port, ca, authorization, text) {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1', port, ca, path: '/v1/turn?language=en', method: 'POST',
      headers: {
        Authorization: authorization, 'Content-Type': 'audio/wav', 'Content-Length': Buffer.byteLength(text),
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(text);
  });
}

test('device gateway authenticates TLS turns and preserves only model conversation', {
  skip: !haveOpenSSL && 'OpenSSL is required to generate a temporary test certificate',
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'lumevoice-device-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const result = spawnSync(openssl, [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=lumevoice-test', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', 'key.pem', '-out', 'cert.pem',
  ], { cwd: directory, env: { ...process.env, MSYS2_ARG_CONV_EXCL: '*' }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const cert = await readFile(join(directory, 'cert.pem'));
  const calls = [];
  const server = createDeviceServer({
    cert, key: await readFile(join(directory, 'key.pem')), token,
    transcribe: async (bytes) => bytes.toString(),
    ask: async (messages) => { calls.push(messages); return 'Hello.'; },
    speak: async (text) => Buffer.from(text),
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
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
