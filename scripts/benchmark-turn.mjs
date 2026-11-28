import { request } from 'node:https';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

export async function measureTurn({ gateway, recording, cert, token, version, language }) {
  if (!['v1', 'v2'].includes(version)) throw new Error('Choose v1 or v2.');
  const endpoint = new URL(`/${version}/turn?language=${encodeURIComponent(language)}`, gateway);
  if (endpoint.protocol !== 'https:') throw new Error('An HTTPS gateway URL is required.');
  const start = performance.now();
  const response = await new Promise((resolve, reject) => {
    const call = request(endpoint, {
      method: 'POST', ca: cert, signal: AbortSignal.timeout(180_000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'audio/wav', 'Content-Length': recording.length },
    }, resolve);
    call.on('error', reject);
    call.end(recording);
  });
  const headersMs = Math.round(performance.now() - start);
  if (response.statusCode !== 200) {
    response.resume();
    throw new Error(`Gateway returned HTTP ${response.statusCode}.`);
  }
  let bytes = 0, firstAudioMs, buffered = Buffer.alloc(0), finished = false;
  let kind = -1, remaining = 0;
  for await (const chunk of response) {
    if (version === 'v1') {
      bytes += chunk.length;
      if (bytes > 44 && firstAudioMs === undefined) firstAudioMs = Math.round(performance.now() - start);
      continue;
    }
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length) {
      if (!remaining) {
        if (finished) throw new Error('Unexpected bytes after the stream end.');
        if (buffered.length < 5) break;
        kind = buffered[0];
        remaining = buffered.readUInt32LE(1);
        buffered = buffered.subarray(5);
        if (kind === 3) throw new Error('The gateway returned a streaming error.');
        if (kind === 0 && remaining === 0) { finished = true; continue; }
        if (kind !== 1 && kind !== 2 || remaining < 1 || remaining > 1_440_000 ||
            kind === 1 && remaining % 2 || kind === 2 && remaining !== 4) {
          throw new Error('Invalid streaming frame.');
        }
      }
      const consumed = Math.min(buffered.length, remaining);
      if (kind === 1 && consumed) {
        if (firstAudioMs === undefined) firstAudioMs = Math.round(performance.now() - start);
        bytes += consumed;
      }
      buffered = buffered.subarray(consumed);
      remaining -= consumed;
    }
  }
  if (firstAudioMs === undefined || (version === 'v2' && !finished)) throw new Error('Incomplete audio response.');
  return {
    version, headersMs, firstAudioMs, totalMs: Math.round(performance.now() - start),
    audioBytes: version === 'v1' ? bytes - 44 : bytes,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [gateway, file, certificate, version = 'v2', language = 'en'] = process.argv.slice(2);
  const token = process.env.LUME_DEVICE_TOKEN;
  if (!gateway || !file || !certificate || !token) {
    console.error('Usage: node scripts/benchmark-turn.mjs HTTPS_URL SAMPLE.wav CA.pem [v1|v2] [language]');
    console.error('Set LUME_DEVICE_TOKEN in the environment.');
    process.exitCode = 2;
  } else {
    try {
      console.log(JSON.stringify(await measureTurn({
        gateway, recording: await readFile(file), cert: await readFile(certificate), token, version, language,
      }), null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
