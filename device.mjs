import { createServer } from 'node:https';
import { timingSafeEqual } from 'node:crypto';
import { answer, body, intentInput, localCommand, RequestError } from './server.mjs';
import {
  intentLanguages, intentPrompt, intentsVersion, parseIntent, resolveIntent, stripHallucinations,
} from './intents.mjs';

// Mean Whisper no_speech_prob at or above this means the clip was not speech: answer unknown.
const NO_SPEECH = 0.6;
import { Frame, speechPhrases, streamPcm, writeFrame } from './device-stream.mjs';

const languages = new Set(['en', 'pt', 'es', 'fr', 'de', 'it']);

export function createDeviceServer({ cert, key, token, ask, transcribe, speak, classify = ask?.json }) {
  if (!/^[a-fA-F0-9]{64}$/.test(token ?? '')) throw new Error('Device mode requires a 32-byte hex token.');
  const authorization = Buffer.from(`Bearer ${token}`);
  if (!transcribe) throw new Error('Device mode requires transcription.');
  let busy = false;
  let history = [];
  let lastTurn = 0;
  return createServer({ cert, key, minVersion: 'TLSv1.2', requestTimeout: 15_000 }, async (req, res) => {
    const controller = new AbortController();
    const { signal } = controller;
    res.once('close', () => { if (!res.writableFinished) controller.abort(); });
    const send = (code, content, type, extra = {}) => {
      res.writeHead(code, {
        'Content-Type': type, 'Content-Length': Buffer.byteLength(content),
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra,
      });
      res.end(content);
    };
    try {
      const supplied = Buffer.from(req.headers.authorization ?? '');
      if (supplied.length !== authorization.length || !timingSafeEqual(supplied, authorization)) {
        throw new RequestError(401, 'Device token required.');
      }
      const url = new URL(req.url, 'https://device.invalid');
      if (req.method === 'GET' && url.pathname === '/v1/status') {
        return send(200, JSON.stringify({ protocol: 1, conversation: !!ask }), 'application/json');
      }
      if (req.method === 'GET' && url.pathname === '/v2/status') {
        return send(200, JSON.stringify({ protocol: 2, conversation: !!ask, audio: 'pcm_s16le' }), 'application/json');
      }
      if (req.method === 'GET' && url.pathname === '/v3/status') {
        return send(200, JSON.stringify({ protocol: 3, intents: intentsVersion, model: !!classify }), 'application/json');
      }
      if (req.method === 'POST' && (url.pathname === '/v3/intent' || url.pathname === '/v3/intent-text')) {
        const spoken = url.pathname === '/v3/intent';
        let text;
        let language;
        if (spoken) {
          language = url.searchParams.get('language') ?? 'pt';
          if (req.headers['content-type'] !== 'audio/wav' || !intentLanguages.has(language)) {
            throw new RequestError(415, 'Expected audio/wav and a supported intent language.');
          }
        } else if (req.headers['content-type'] !== 'application/json') {
          throw new RequestError(415, 'Expected JSON.');
        }
        if (busy) throw new RequestError(429, 'The device is processing another turn.');
        busy = true;
        try {
          let heard = {};
          if (spoken) {
            const recording = await body(req, 640_044);
            signal.throwIfAborted();
            const transcript = await transcribe(recording, language, signal, { prompt: intentPrompt(language) });
            signal.throwIfAborted();
            heard = typeof transcript === 'string' ? { text: transcript } : (transcript ?? {});
            text = stripHallucinations(heard.text);
            if (!text) throw new RequestError(422, 'No speech was detected.');
          } else {
            ({ text, language } = intentInput(await body(req, 4 * 1024)));
          }
          const confidence = Number.isFinite(heard.confidence) ? { confidence: heard.confidence } : {};
          if (Number.isFinite(heard.noSpeech) && heard.noSpeech >= NO_SPEECH) {
            const unknown = { ...parseIntent('', language), text, source: 'whisper' };
            return send(200, JSON.stringify({ protocol: 3, ...unknown, ...confidence }), 'application/json');
          }
          const intent = await resolveIntent({ text, language, classify, signal });
          signal.throwIfAborted();
          return send(200, JSON.stringify({ protocol: 3, ...intent, ...confidence }), 'application/json');
        } finally { busy = false; }
      }
      const streaming = url.pathname === '/v2/turn';
      if (req.method !== 'POST' || (!streaming && url.pathname !== '/v1/turn')) {
        throw new RequestError(404, 'Not found.');
      }
      if (!speak) throw new RequestError(503, 'Spoken replies are off on this gateway. Use /v3/intent.');
      const language = url.searchParams.get('language') ?? 'en';
      if (req.headers['content-type'] !== 'audio/wav' || !languages.has(language)) {
        throw new RequestError(415, 'Expected audio/wav and a supported language.');
      }
      if (busy) throw new RequestError(429, 'The device is processing another turn.');
      busy = true;
      try {
        const recording = await body(req, 640_044);
        signal.throwIfAborted();
        if (streaming) {
          res.useChunkedEncodingByDefault = false;
          res.writeHead(200, {
            'Content-Type': 'application/vnd.lumevoice.audio',
            'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Connection: 'close',
          });
          res.flushHeaders();
        }
        const message = await transcribe(recording, language, signal);
        signal.throwIfAborted();
        if (!message) throw new RequestError(422, 'No speech was detected.');
        const context = Date.now() - lastTurn < 600_000 ? history : [];
        let reply;
        let fromModel;
        if (streaming) {
          const fixed = localCommand(message);
          fromModel = !fixed && !!ask;
          let phrases;
          if (fromModel && ask.stream) {
            phrases = speechPhrases(ask.stream([...context, { role: 'user', content: message }], signal));
          } else {
            const result = fixed ?? await answer({ message, history: context, ask, signal });
            if (result.action?.type === 'timer') {
              const seconds = Buffer.alloc(4);
              seconds.writeUInt32LE(result.action.seconds);
              await writeFrame(res, Frame.timer, seconds, signal);
            }
            phrases = [result.reply];
          }
          reply = await streamPcm(res, phrases, text => speak(text, language, signal), signal);
          res.end();
        } else {
          const result = await answer({ message, history: context, ask, signal });
          const audio = await speak(result.reply, language, signal);
          signal.throwIfAborted();
          reply = result.reply;
          fromModel = result.source === 'ollama';
          const headers = result.action?.type === 'timer' ? { 'X-Lume-Timer-Seconds': result.action.seconds } : {};
          send(200, audio, 'audio/wav', headers);
        }
        if (fromModel) {
          history = [...context, { role: 'user', content: message }, { role: 'assistant', content: reply }].slice(-8);
          lastTurn = Date.now();
        }
      } finally { busy = false; }
    } catch (error) {
      if (res.destroyed || signal.aborted) return;
      if (res.headersSent) {
        try { await writeFrame(res, Frame.error, undefined, signal); }
        catch { return; }
        res.end();
        return;
      }
      return send(error.status || 500, JSON.stringify({
        error: error.status ? error.message : 'Device turn failed.',
      }), 'application/json');
    }
  });
}
