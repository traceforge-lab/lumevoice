import { createServer } from 'node:https';
import { timingSafeEqual } from 'node:crypto';
import { answer, body, RequestError } from './server.mjs';

const languages = new Set(['en', 'pt', 'es', 'fr', 'de', 'it']);

export function createDeviceServer({ cert, key, token, ask, transcribe, speak }) {
  if (!/^[a-fA-F0-9]{64}$/.test(token ?? '')) throw new Error('Device mode requires a 32-byte hex token.');
  const authorization = Buffer.from(`Bearer ${token}`);
  if (!transcribe || !speak) throw new Error('Device mode requires transcription and speech synthesis.');
  let busy = false;
  let history = [];
  let lastTurn = 0;
  return createServer({ cert, key, minVersion: 'TLSv1.2', requestTimeout: 15_000 }, async (req, res) => {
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
      if (req.method !== 'POST' || url.pathname !== '/v1/turn') throw new RequestError(404, 'Not found.');
      const language = url.searchParams.get('language') ?? 'en';
      if (req.headers['content-type'] !== 'audio/wav' || !languages.has(language)) {
        throw new RequestError(415, 'Expected audio/wav and a supported language.');
      }
      if (busy) throw new RequestError(429, 'The device is processing another turn.');
      busy = true;
      try {
        const message = await transcribe(await body(req, 640_044), language);
        if (!message) throw new RequestError(422, 'No speech was detected.');
        const context = Date.now() - lastTurn < 600_000 ? history : [];
        const result = await answer({ message, history: context, ask });
        const audio = await speak(result.reply, language);
        if (result.source === 'ollama') {
          history = [...context, { role: 'user', content: message }, { role: 'assistant', content: result.reply }].slice(-8);
          lastTurn = Date.now();
        }
        const headers = result.action?.type === 'timer' ? { 'X-Lume-Timer-Seconds': result.action.seconds } : {};
        return send(200, audio, 'audio/wav', headers);
      } finally { busy = false; }
    } catch (error) {
      if (!res.destroyed) return send(error.status || 500, JSON.stringify({
        error: error.status ? error.message : 'Device turn failed.',
      }), 'application/json');
    }
  });
}
