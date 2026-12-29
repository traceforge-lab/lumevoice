import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createDeviceServer } from './device.mjs';
import { intentLanguages, parseIntent, resolveIntent, speechConfidence } from './intents.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
]);
const audioTypes = new Set(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav']);
const languages = new Set(['en', 'pt', 'es', 'fr', 'de', 'it']);
const limit = 4 * 1024 * 1024;

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function localURL(port, path) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid service port.');
  return new URL(path, `http://127.0.0.1:${port}`);
}

function withTimeout(signal, milliseconds) {
  const timeout = AbortSignal.timeout(milliseconds);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function localFetch(url, body, signal) {
  try {
    const response = await fetch(url, {
      method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body),
      headers: body instanceof FormData ? undefined : { 'Content-Type': 'application/json' },
      redirect: 'error', signal: withTimeout(signal, 90_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  } catch {
    throw new RequestError(502, 'The local speech or model service did not answer. Check that it is running.');
  }
}

async function localRequest(url, body, signal) {
  return (await localFetch(url, body, signal)).json();
}

export function ollama(model, port = 11434) {
  if (!/^[a-zA-Z0-9][\w./:-]{0,100}$/.test(model) || /cloud/i.test(model)) {
    throw new Error('Select a downloaded Ollama model.');
  }
  const endpoint = localURL(port, '/api/chat');
  const payload = (messages, stream) => ({
      model, stream, think: false, options: { num_predict: 256 },
      messages: [{
        role: 'system',
        content: 'You are LumeVoice, a concise voice assistant. Reply in the user’s language. Say when you are unsure. You cannot access devices, tools, or the internet.',
      }, ...messages],
  });
  const ask = async (messages, signal) => {
    const result = await localRequest(endpoint, payload(messages, false), signal);
    const answer = result.message?.content;
    if (typeof answer !== 'string' || !answer.trim()) {
      throw new RequestError(502, 'The local model returned an empty answer.');
    }
    return answer.trim().slice(0, 4000);
  };
  // Constrained JSON answer for intent classification. It does not use the chat persona.
  ask.json = async (messages, { format = 'json', signal } = {}) => {
    const result = await localRequest(endpoint, {
      model, stream: false, think: false, format, options: { temperature: 0, num_predict: 64 }, messages,
    }, signal);
    const content = result.message?.content;
    if (typeof content !== 'string') throw new RequestError(502, 'The local model returned an empty answer.');
    return content.slice(0, 2000);
  };
  ask.stream = async function* (messages, signal) {
    const response = await localFetch(endpoint, payload(messages, true), signal);
    const decoder = new TextDecoder();
    let pending = '';
    let complete = false;
    for await (const bytes of response.body) {
      pending += decoder.decode(bytes, { stream: true });
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end).trim();
        pending = pending.slice(end + 1);
        if (!line) continue;
        const event = JSON.parse(line);
        if (event.error) throw new RequestError(502, 'The local model reported a streaming error.');
        if (typeof event.message?.content === 'string') yield event.message.content;
        if (event.done) complete = true;
      }
      if (pending.length > 64_000) throw new RequestError(502, 'The local model returned an oversized event.');
      if (complete) return;
    }
    throw new RequestError(502, 'The local model stream closed before it finished.');
  };
  return ask;
}

function toWav(bytes, ffmpeg, seconds = 20, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'pipe',
      '-i', 'pipe:0', '-t', String(seconds), '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le',
      '-f', 's16le', 'pipe:1',
    ], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, timeout: 12_000, signal });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stdin.on('error', () => {});
    child.on('error', () => reject(new RequestError(503, 'FFmpeg could not start.')));
    child.on('close', (code) => {
      if (code !== 0 || !chunks.length) {
        reject(new RequestError(422, 'Unable to decode the recording.'));
        return;
      }
      const pcm = Buffer.concat(chunks);
      const header = Buffer.from('524946460000000057415645666d74201000000001000100803e0000007d0000020010006461746100000000', 'hex');
      header.writeUInt32LE(pcm.length + 36, 4);
      header.writeUInt32LE(pcm.length, 40);
      resolve(Buffer.concat([header, pcm]));
    });
    child.stdin.end(bytes);
  });
}

/**
 * whisper.cpp server client. Chat callers get the transcript string. With { prompt } (Pisco intent
 * mode) the request is biased toward command words, decoded greedily, and the result is
 * { text, confidence?, noSpeech? } read from verbose_json segments when Whisper provides them.
 */
const MIN_AUDIO_CTX = 384; // 7.7 s; with 256 more commands were misheard
export function whisper(port, ffmpeg = 'ffmpeg') {
  const endpoint = localURL(port, '/inference');
  return async (bytes, language, signal, options = {}) => {
    const wave = await toWav(bytes, ffmpeg, 20, signal);
    const form = new FormData();
    form.set('file', new Blob([wave], { type: 'audio/wav' }), 'speech.wav');
    form.set('language', language);
    const detailed = typeof options.prompt === 'string';
    if (detailed) {
      form.set('response_format', 'verbose_json');
      form.set('prompt', options.prompt.slice(0, 500));
      form.set('temperature', '0');
      form.set('no_speech_thold', String(options.noSpeechThreshold ?? 0.6));
      // Whisper always encodes 30 s (1500 frames, 50 per second). Commands are short: encode the
      // recording plus a margin, which cuts most of the latency.
      const seconds = (wave.length - 44) / 32_000;
      form.set('audio_ctx', String(Math.min(1500, Math.max(MIN_AUDIO_CTX, Math.ceil(seconds * 50) + 128))));
    } else {
      form.set('response_format', 'json');
    }
    const result = await localRequest(endpoint, form, signal);
    const text = typeof result?.text === 'string' ? result.text.trim().slice(0, 2000) : '';
    if (!detailed) return text;
    return { text, ...speechConfidence(result?.segments) };
  };
}

/**
 * parakeet-cli client. The CLI has no server and handles one stdin recording per run, so a process
 * waits with the model loaded and is replaced after each use. Audio never touches the disk.
 */
export function parakeet(program, args, ffmpeg = 'ffmpeg') {
  const load = () => {
    const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const chunks = [];
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.stdin.on('error', () => {});
    child.text = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', code => code === 0
        ? resolve(Buffer.concat(chunks).toString('utf8').trim().slice(0, 2000))
        : reject(new Error(`Parakeet exited (${code}).`)));
    });
    child.text.catch(() => {}); // reported by the request that uses it
    // While it only waits it must not keep Node running; it exits when its stdin closes.
    for (const handle of [child, child.stdin, child.stdout]) handle.unref();
    return child;
  };
  let waiting = load();
  return async (bytes, signal) => {
    const wave = await toWav(bytes, ffmpeg, 20, signal);
    const child = waiting ?? load();
    waiting = undefined;
    for (const handle of [child, child.stdin, child.stdout]) handle.ref();
    const limit = withTimeout(signal, 8_000);
    const stop = () => child.kill();
    limit.addEventListener('abort', stop, { once: true });
    if (limit.aborted) stop();
    child.stdin.end(wave);
    try { return await child.text; } finally {
      limit.removeEventListener('abort', stop);
      waiting ??= load();
    }
  };
}

/**
 * Pisco intent mode: Parakeet hears European Portuguese sentences better and faster, Whisper hears
 * very short commands better. Whisper runs only when Parakeet's text is not a command.
 */
export function firstUnderstood(quick, fallback) {
  return async (bytes, language, signal, options = {}) => {
    if (typeof options.prompt === 'string') {
      try {
        const text = await quick(bytes, signal);
        if (parseIntent(text, language).intent !== 'unknown') return { text };
      } catch (error) {
        signal?.throwIfAborted();
        console.error(`Parakeet: ${error.message} Using Whisper.`);
      }
    }
    return fallback(bytes, language, signal, options);
  };
}

export function piper(port, voices = {}, ffmpeg = 'ffmpeg') {
  const endpoint = localURL(port, '/synthesize');
  return async (text, language, signal) => {
    let audio;
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text.slice(0, 800), voice: voices[language] }),
        redirect: 'error', signal: withTimeout(signal, 30_000),
      });
      if (!response.ok || !response.body) throw new Error('Piper did not return audio.');
      let size = 0;
      const chunks = [];
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) throw new Error('Audio response is too large.');
        chunks.push(chunk);
      }
      audio = Buffer.concat(chunks);
    } catch {
      throw new RequestError(502, 'The local Piper service did not return speech.');
    }
    return toWav(audio, ffmpeg, 45, signal);
  };
}

export function localCommand(message, now = new Date()) {
  const clean = message.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[.!?]+$/, '').trim();
  if (/^(?:help|ajuda)$/.test(clean)) {
    return { reply: 'Try “set a timer for 30 seconds” or “what time is it?”', source: 'local' };
  }
  if (/^(?:what time is it|que horas sao)$/.test(clean)) {
    const pt = clean.startsWith('que');
    const time = now.toLocaleTimeString(pt ? 'pt-PT' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
    return { reply: pt ? `São ${time}.` : `It’s ${time}.`, source: 'local' };
  }
  const timer = /^(?:set (?:a )?timer for|timer|temporizador(?: de)?|poe um temporizador de) (\d{1,4}) (seconds?|minutes?|segundos?|minutos?)$/.exec(clean);
  if (!timer) return null;
  const [, amount, unit] = timer;
  const seconds = Number(amount) * (unit.startsWith('minut') ? 60 : 1);
  if (seconds < 1 || seconds > 7200) {
    return { reply: 'Choose a duration between 1 second and 2 hours.', source: 'local' };
  }
  const pt = /^(?:temporizador|poe)/.test(clean);
  return {
    reply: pt ? `Temporizador de ${amount} ${unit} iniciado.` : `Timer set for ${amount} ${unit}.`,
    source: 'local', action: { type: 'timer', seconds },
  };
}

export async function body(req, allowed) {
  if (req.headers['transfer-encoding']) throw new RequestError(411, 'Content-Length is required.');
  const length = Number(req.headers['content-length']);
  if (!Number.isInteger(length) || length < 1) throw new RequestError(400, 'Request body is empty.');
  if (length > allowed) throw new RequestError(413, 'Request body is too large.');
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export async function answer({ message, history = [], ask, signal }) {
  const action = localCommand(message);
  if (action) return action;
  if (!ask) return {
    source: 'local',
    reply: 'Local conversation is off. You can still set a timer, ask the time, or type “help”.',
  };
  return {
    reply: await ask([...history, { role: 'user', content: message }], signal),
    source: 'ollama',
  };
}

export function intentInput(bytes) {
  let data;
  try { data = JSON.parse(bytes.toString('utf8')); }
  catch { throw new RequestError(400, 'Invalid JSON.'); }
  const text = typeof data?.text === 'string' ? data.text.trim() : '';
  const language = data?.language ?? 'pt';
  if (!text || text.length > 2000) throw new RequestError(400, 'Expected text with up to 2000 characters.');
  if (!intentLanguages.has(language)) throw new RequestError(415, 'Unsupported intent language.');
  return { text, language };
}

function chatInput(bytes) {
  let data;
  try { data = JSON.parse(bytes.toString('utf8')); }
  catch { throw new RequestError(400, 'Invalid JSON.'); }
  const message = typeof data?.message === 'string' ? data.message.trim() : '';
  const history = data?.history ?? [];
  if (!message || message.length > 2000 || !Array.isArray(history) || history.length > 8 ||
      !history.every(item => ['user', 'assistant'].includes(item?.role) &&
        typeof item.content === 'string' && item.content.length <= 4000)) {
    throw new RequestError(400, 'Invalid message or conversation history.');
  }
  return { message, history: history.map(({ role, content }) => ({ role, content })) };
}

export function createLume({ ask, transcribe, speak, classify = ask?.json } = {}) {
  let audioBusy = false;
  let chatBusy = false;
  let speechBusy = false;
  const server = createServer({ requestTimeout: 15_000 }, async (req, res) => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const send = (status, payload, type = 'application/json') => {
      res.writeHead(status, {
        'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'",
        'Permissions-Policy': 'microphone=(self), camera=()',
      });
      res.end(type === 'application/json' ? JSON.stringify(payload) : payload);
    };
    try {
      if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) {
        throw new RequestError(403, 'Open LumeVoice at its 127.0.0.1 address.');
      }
      const url = new URL(req.url, origin);
      const path = url.pathname;
      const asset = assets.get(path);
      if (req.method === 'GET' && asset) {
        const [file, type] = asset;
        return send(200, await readFile(new URL(`./web/${file}`, import.meta.url)), type);
      }
      if (req.method === 'GET' && path === '/api/status') {
        return send(200, { conversation: !!ask, microphone: !!transcribe, speaker: !!speak, protocol: 1 });
      }
      if (req.method === 'POST' && path === '/api/chat') {
        if (req.headers['content-type'] !== 'application/json') throw new RequestError(415, 'Expected JSON.');
        const { message, history } = chatInput(await body(req, 64 * 1024));
        const action = localCommand(message);
        if (action) return send(200, action);
        if (chatBusy) throw new RequestError(429, 'One conversation request is already running.');
        chatBusy = true;
        try {
          return send(200, await answer({ message, history, ask }));
        } finally { chatBusy = false; }
      }
      if (req.method === 'POST' && path === '/api/intent') {
        if (req.headers['content-type'] !== 'application/json') throw new RequestError(415, 'Expected JSON.');
        const { text, language } = intentInput(await body(req, 4 * 1024));
        return send(200, { protocol: 3, ...await resolveIntent({ text, language, classify }) });
      }
      if (req.method === 'POST' && path === '/api/speak') {
        if (!speak) throw new RequestError(503, 'Local Piper synthesis is off.');
        if (speechBusy) throw new RequestError(429, 'Speech synthesis is already running.');
        if (req.headers['content-type'] !== 'application/json') throw new RequestError(415, 'Expected JSON.');
        const { message } = chatInput(await body(req, 12 * 1024));
        const lang = url.searchParams.get('language') ?? 'en';
        if (!languages.has(lang)) throw new RequestError(415, 'Unsupported speech language.');
        if (speechBusy) throw new RequestError(429, 'Speech synthesis is already running.');
        speechBusy = true;
        try {
          return send(200, await speak(message, lang), 'audio/wav');
        } finally { speechBusy = false; }
      }
      if (req.method === 'POST' && path === '/api/transcribe') {
        if (!transcribe) throw new RequestError(503, 'Local microphone transcription is off.');
        if (audioBusy) throw new RequestError(429, 'One recording is already being transcribed.');
        const type = req.headers['content-type']?.split(';')[0];
        const lang = url.searchParams.get('language') ?? 'en';
        if (!audioTypes.has(type) || !languages.has(lang)) throw new RequestError(415, 'Unsupported audio format or language.');
        audioBusy = true;
        try {
          const text = await transcribe(await body(req, limit), lang);
          return send(200, { text });
        } finally { audioBusy = false; }
      }
      return send(404, { error: 'Not found.' });
    } catch (error) {
      if (!res.destroyed) return send(error.status || 500, { error: error.status ? error.message : 'Local server error.' });
    }
  });
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const {
    LUME_PORT, LUME_MODEL, LUME_OLLAMA_PORT, LUME_WHISPER_PORT, LUME_PIPER_PORT,
    LUME_PIPER_VOICES, LUME_DEVICE_HOST, LUME_DEVICE_PORT, LUME_DEVICE_TOKEN,
    LUME_DEVICE_CERT, LUME_DEVICE_KEY, LUME_DEVICE_MODE, LUME_PARAKEET_BIN, LUME_PARAKEET_MODEL,
  } = process.env;
  const intentOnly = LUME_DEVICE_MODE === 'intent';
  if (LUME_DEVICE_MODE && !['intent', 'full'].includes(LUME_DEVICE_MODE)) {
    throw new Error('LUME_DEVICE_MODE must be "intent" or "full".');
  }
  const ask = LUME_MODEL ? ollama(LUME_MODEL, Number(LUME_OLLAMA_PORT ?? 11434)) : undefined;
  let transcribe = LUME_WHISPER_PORT ? whisper(Number(LUME_WHISPER_PORT)) : undefined;
  if (transcribe && LUME_PARAKEET_BIN && LUME_PARAKEET_MODEL) {
    transcribe = firstUnderstood(parakeet(LUME_PARAKEET_BIN, ['-m', LUME_PARAKEET_MODEL, '-np', '-']), transcribe);
  }
  const speak = LUME_PIPER_PORT ? piper(Number(LUME_PIPER_PORT), JSON.parse(LUME_PIPER_VOICES ?? '{}')) : undefined;
  const port = Number(LUME_PORT ?? 8787);
  let gateway;
  if (LUME_DEVICE_HOST) {
    if (!LUME_DEVICE_CERT || !LUME_DEVICE_KEY || !transcribe) {
      throw new Error('Device mode requires a TLS certificate and key and Whisper.');
    }
    if (!intentOnly && !speak) {
      console.warn('Piper is not configured: spoken device turns (v1, v2) are off; Pisco intents (v3) work.');
    }
    gateway = createDeviceServer({
      cert: await readFile(LUME_DEVICE_CERT), key: await readFile(LUME_DEVICE_KEY),
      token: LUME_DEVICE_TOKEN, ask, transcribe, speak: intentOnly ? undefined : speak,
    });
  }
  createLume({ ask, transcribe, speak }).listen(port, '127.0.0.1', () => {
    console.log(`LumeVoice is listening on http://127.0.0.1:${port}`);
  });
  if (gateway) {
    const devicePort = Number(LUME_DEVICE_PORT ?? 8788);
    gateway.listen(devicePort, LUME_DEVICE_HOST, () => {
      console.log(`LumeVoice device gateway is listening on https://${LUME_DEVICE_HOST}:${devicePort}`);
    });
  }
}
