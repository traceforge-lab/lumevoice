import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const env = process.env;
// Intent mode (Pisco) needs only Whisper. Ollama is optional there and only classifies commands.
const intentOnly = env.LUME_DEVICE_MODE === 'intent';
if (!env.LUME_WHISPER_BIN || !env.LUME_WHISPER_MODEL || (!intentOnly && !env.LUME_MODEL)) {
  console.error(intentOnly
    ? 'Set LUME_WHISPER_BIN and LUME_WHISPER_MODEL. See docs/pisco.md.'
    : 'Set LUME_WHISPER_BIN, LUME_WHISPER_MODEL, and LUME_MODEL. See docs/local-voice.md.');
  process.exit(2);
}
const useModel = !!env.LUME_MODEL;
const children = [];
const ports = {
  whisper: Number(env.LUME_WHISPER_PORT ?? 8080),
  piper: Number(env.LUME_PIPER_PORT ?? 5000),
  ollama: Number(env.LUME_OLLAMA_PORT ?? 11435),
};
if (Object.values(ports).some(port => !Number.isInteger(port) || port < 1 || port > 65535)) {
  throw new Error('Invalid service port.');
}
const done = new AbortController();
function shutdown(code) {
  if (done.signal.aborted) return;
  process.exitCode = code;
  done.abort();
  for (const child of children) child.kill();
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

function start(name, program, args, extra = {}) {
  const child = spawn(program, args, { env: { ...env, ...extra }, stdio: 'inherit', windowsHide: true });
  children.push(child);
  child.on('error', error => { if (!done.signal.aborted) console.error(`${name}: ${error.message}`); shutdown(1); });
  child.on('exit', code => { if (!done.signal.aborted) {
    console.error(`${name} exited (${code}).`);
    shutdown(code || 1);
  } });
}

async function ready(url) {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.any([done.signal, AbortSignal.timeout(2000)]) });
      if (response.ok) return response;
      await response.body?.cancel();
    } catch (error) { if (done.signal.aborted) throw error; }
    await delay(500, undefined, { signal: done.signal });
  }
  throw new Error(`Timed out waiting for ${url}`);
}

try {
  const voice = env.LUME_PIPER_VOICE ?? 'en_US-lessac-medium';
  const data = env.LUME_PIPER_DATA ?? './models/voices';
  start('Whisper', env.LUME_WHISPER_BIN, [
    '-m', env.LUME_WHISPER_MODEL, '--host', '127.0.0.1', '--port', String(ports.whisper),
    // Commands are short: a wider search mishears fewer of them for about 0.2 s more.
    ...(intentOnly ? ['-bs', '5'] : []),
  ]);
  if (!intentOnly) {
    start('Piper', env.LUME_PYTHON ?? 'python', [
      '-m', 'piper.http_server', '-m', join(data, `${voice}.onnx`),
      '--data-dir', data, '--host', '127.0.0.1', '--port', String(ports.piper),
    ]);
  }
  if (useModel) {
    start('Ollama', env.LUME_OLLAMA_BIN ?? 'ollama', ['serve'], {
      OLLAMA_NO_CLOUD: '1', OLLAMA_HOST: `127.0.0.1:${ports.ollama}`,
    });
  }
  const [, , tags] = await Promise.all([
    ready(`http://127.0.0.1:${ports.whisper}/`),
    intentOnly ? undefined : ready(`http://127.0.0.1:${ports.piper}/info`),
    useModel ? ready(`http://127.0.0.1:${ports.ollama}/api/tags`) : undefined,
  ]);
  if (useModel) {
    const installed = (await tags.json()).models ?? [];
    if (!installed.some(model => model.name === env.LUME_MODEL)) {
      throw new Error(`Download ${env.LUME_MODEL} in Ollama before starting the stack.`);
    }
  }
  start('LumeVoice', process.execPath, ['server.mjs'], {
    LUME_WHISPER_PORT: String(ports.whisper), LUME_PIPER_PORT: intentOnly ? '' : String(ports.piper),
    LUME_OLLAMA_PORT: String(ports.ollama),
  });
} catch (error) {
  if (!done.signal.aborted) console.error(error.message);
  shutdown(1);
}
