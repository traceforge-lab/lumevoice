import assert from 'node:assert/strict';
import { request } from 'node:https';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDeviceServer } from '../device.mjs';
import { createLume } from '../server.mjs';
import {
  durationSeconds, intents, intentsVersion, parseIntent, resolveIntent, timeOfDay, validateModelAnswer, wordsToDigits,
} from '../intents.mjs';

const contract = JSON.parse(await readFile(new URL('../intents/pisco_voice.json', import.meta.url), 'utf8'));
const sample = { n: 12, h: 7, m: 30 };
const fill = phrase => phrase.replace(/\{(n|h|m)\}/g, (_, key) => String(sample[key]));

test('contract has unique ids, unknown first, and known argument kinds', () => {
  const ids = contract.intents.map(item => item.id);
  assert.equal(ids[0], 'unknown');
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(intents.map(item => item.id), ids);
  assert.equal(intentsVersion, contract.version);
  for (const item of contract.intents) {
    assert.ok(['none', 'seconds', 'minute_of_day', 'percent'].includes(item.arg), item.id);
  }
});

test('every example phrase in the contract maps to its intent', () => {
  let count = 0;
  for (const [index, item] of contract.intents.entries()) {
    for (const language of ['pt', 'en']) {
      for (const phrase of item[language]) {
        const parsed = parseIntent(fill(phrase), language);
        assert.equal(parsed.intent, item.id, `${phrase} -> ${parsed.intent}`);
        assert.equal(parsed.id, index);
        count++;
      }
    }
  }
  assert.ok(count > 90);
});

test('example arguments are computed from the sample numbers', () => {
  const cases = {
    'põe um temporizador de 12 minutos': 720, 'temporizador de 12 segundos': 12, 'avisa-me daqui a 12 minutos': 720,
    'set a timer for 12 minutes': 720, 'acorda-me às 7 horas': 420, 'põe um alarme para as 7 e 30': 450,
    'wake me up at 7': 420, 'volume a 12': 12, 'põe o volume a 12 por cento': 12, 'set volume to 12': 12,
    'modo foco': 1500, 'pomodoro de 12 minutos': 720, 'start a pomodoro': 1500,
    'lembra-me de beber água daqui a 12 minutos': 720, 'remind me in 12 minutes': 720,
  };
  for (const [phrase, arg] of Object.entries(cases)) assert.equal(parseIntent(phrase).arg, arg, phrase);
});

const extra = [
  // Wake name, politeness and word order.
  ['Olá Pisco, põe música', 'music_play'], ['hey pisco what time is it', 'time'], ['Pisco!', 'hello'],
  ['olá pisco', 'hello'], ['hi there', 'hello'], ['Pisco, por favor, podes baixar o volume?', 'volume_down'],
  ['consegues aumentar o volume', 'volume_up'], ['turn the volume up', 'volume_up'], ['fala mais baixo', 'volume_down'],
  // Ambiguity around stop / cancel / pause.
  ['pára', 'stop'], ['pára de cantar', 'stop'], ['stop singing', 'stop'], ['esquece', 'stop'], ['never mind', 'stop'],
  ['pára a música', 'music_pause'], ['pare a música', 'music_pause'], ['stop the music', 'music_pause'],
  ['desliga a música', 'music_pause'], ['pause', 'music_pause'],
  ['cancela o temporizador de 5 minutos', 'timer_cancel'], ['stop the timer', 'timer_cancel'],
  ['desliga o alarme', 'alarm_cancel'], ['turn off the alarm', 'alarm_cancel'], ['não me acordes amanhã', 'alarm_cancel'],
  ['pára o cronómetro', 'stopwatch_stop'], ['stop the stopwatch', 'stopwatch_stop'], ['inicia o cronómetro', 'stopwatch_start'],
  // Negation and yes/no.
  ['não', 'no'], ['Não, obrigado.', 'no'], ['não quero', 'no'], ['nope', 'no'], ['não, põe música', 'music_play'],
  ['sim, põe música', 'music_play'], ['claro', 'yes'], ['está bem', 'yes'], ['yeah', 'yes'],
  ['não está a dar música', 'unknown'], ['não gosto disto', 'unknown'], ["don't play music", 'unknown'],
  ['não faças barulho', 'mute'], ['isso não se faz', 'scold'],
  // Do not disturb, timer query, reminders and the newer intents.
  ['não incomodar', 'dnd_on'], ['liga o não incomodar', 'dnd_on'], ['desliga o não incomodar', 'dnd_off'],
  ['turn off do not disturb', 'dnd_off'], ['quanto falta', 'timer_query'], ['quanto tempo falta?', 'timer_query'],
  ['how much time is left', 'timer_query'], ['lembra-me de ligar à mãe', 'unknown'],
  ['remind me to stretch in half an hour', 'reminder_add'], ['roll the dice', 'dice'], ['atira uma moeda ao ar', 'coin'],
  ['brinca comigo', 'play'], ["let's play some music", 'music_play'], ['onde está o meu telemóvel?', 'find_phone'],
  ['em que dia estamos', 'date'], ['what day is it today', 'date'],
  // Synonyms.
  ['mais claro', 'brightness_up'], ['dim the screen', 'brightness_down'], ['cala-te', 'mute'], ['shut up', 'mute'],
  ['liga o som', 'unmute'], ['sound on', 'unmute'], ['tudo bem?', 'how_are_you'], ['how are you doing', 'how_are_you'],
  ['está a chover?', 'weather'], ['is it going to rain tomorrow', 'weather'], ['como está a bateria', 'battery'],
  ['qual é a bateria', 'battery'], ['boa noite pisco', 'sleep'], ['goodnight', 'sleep'], ['acorda', 'good_morning'],
  ['good morning pisco', 'good_morning'], ['és o melhor', 'love'], ['amo-te', 'love'], ['good job', 'praise'],
  ['que feio', 'scold'], ['conta-me uma piada', 'laugh'], ['canta-me uma canção', 'sing'], ['vamos dançar?', 'dance'],
  ['preciso de me concentrar', 'focus_start'], ['estou ansioso', 'breath_start'], ['toca uma música', 'music_play'],
  ['quero música', 'music_play'], ['skip this song', 'music_next'], ['go back', 'music_previous'],
  ['valeu', 'thanks'], ['muito obrigado', 'thanks'], ['me acorda às 7', 'alarm_set'], ['coloca um timer de 10 minutos', 'timer_set'],
  ['abaixa o volume', 'volume_down'], ['diz-me a hora', 'time'],
];

test('extra Portuguese and English phrasings', () => {
  assert.ok(extra.length >= 40);
  for (const [phrase, intent] of extra) assert.equal(parseIntent(phrase).intent, intent, phrase);
});

test('number words in Portuguese and English', () => {
  assert.equal(wordsToDigits('vinte e cinco minutos'), '25 minutos');
  assert.equal(wordsToDigits('cento e vinte segundos'), '120 segundos');
  assert.equal(wordsToDigits('twenty five seconds'), '25 seconds');
  assert.equal(wordsToDigits('one hundred and five'), '105');
  assert.equal(wordsToDigits('sete e vinte'), '7 e 20');
  assert.equal(wordsToDigits('dez e dez'), '10 e 10');
  const seconds = {
    'põe um temporizador de vinte e cinco minutos': 1500, 'meia hora': 1800, 'um minuto e meio': 90,
    'daqui a um quarto de hora avisa-me': 900, 'temporizador de três quartos de hora': 2700,
    'duas horas': 7200, 'timer de uma hora e meia': 5400, 'set a timer for an hour and a half': 5400,
    'set a timer for ninety seconds': 90, 'timer for half a minute': 30, 'avisa-me em 1 minuto e 30 segundos': 90,
    'cinco minutos': 300, 'temporizador de 5': 300, 'timer 0 seconds': 1, 'timer for 5 hours': 7200,
    'timer de 1,5 minutos': 90, 'modo foco de cinquenta minutos': 3000, 'focus for 45 minutes': 2700,
  };
  for (const [phrase, arg] of Object.entries(seconds)) {
    const parsed = parseIntent(phrase);
    assert.ok(['timer_set', 'focus_start'].includes(parsed.intent), phrase);
    assert.equal(parsed.arg, arg, phrase);
  }
  assert.equal(durationSeconds('nada aqui'), undefined);
  assert.equal(parseIntent('volume a cinquenta').arg, 50);
  assert.equal(parseIntent('põe o volume a 80%').arg, 80);
  assert.equal(parseIntent('volume no máximo').arg, 100);
  assert.equal(parseIntent('volume a 250').arg, 100);
  assert.equal(parseIntent('baixa o volume para 20').intent, 'volume_set');
});

test('alarm times become minutes of the day', () => {
  const alarms = {
    'acorda-me às sete e meia': 450, 'acorda-me às 7:30': 450, 'alarme para as 7h30': 450,
    'acorda-me à meia-noite': 0, 'alarme ao meio-dia e meia': 750, 'acorda-me às dez da noite': 1320,
    'acorda-me às sete e meia da tarde': 1170, 'põe um alarme para amanhã às seis e quinze': 375,
    'acorda-me às oito menos um quarto': 465, 'um quarto para as oito acorda-me': 465,
    'wake me up at 6:45 am': 405, 'alarm for 7 pm': 1140, 'set an alarm for quarter to eight': 465,
    'wake me at seven thirty': 450, 'set an alarm for half past six': 390, 'alarm at 12 am': 0,
    'acorda-me às duas da tarde': 840, 'alarme às 23 horas e 15 minutos': 1395, 'acorda-me às 9 da manhã': 540,
  };
  for (const [phrase, minute] of Object.entries(alarms)) {
    const parsed = parseIntent(phrase);
    assert.equal(parsed.intent, 'alarm_set', phrase);
    assert.equal(parsed.arg, minute, phrase);
  }
  assert.equal(timeOfDay('sem horas'), undefined);
  assert.equal(parseIntent('acorda-me').intent, 'unknown');
  assert.equal(parseIntent('acorda-me às 25').intent, 'unknown');
});

test('result shape and unknown input', () => {
  assert.deepEqual(parseIntent('põe um temporizador de 5 minutos', 'pt'),
    { intent: 'timer_set', id: 3, arg: 300, text: 'põe um temporizador de 5 minutos' });
  assert.deepEqual(parseIntent('qual é a capital de França?'),
    { intent: 'unknown', id: 0, arg: 0, text: 'qual é a capital de França?' });
  assert.equal(parseIntent('').intent, 'unknown');
});

test('model fallback is limited to the closed intent list and argument ranges', async () => {
  const calls = [];
  const fake = answer => async (messages, options) => { calls.push({ messages, options }); return answer; };
  // The grammar wins and the model is never asked.
  assert.equal((await resolveIntent({ text: 'pára', classify: fake('{"intent":"dance","arg":null}') })).source, 'grammar');
  assert.equal(calls.length, 0);
  const valid = await resolveIntent({ text: 'apetece-me abanar o capacete', classify: fake('{"intent":"dance","arg":null}') });
  assert.deepEqual(valid, { intent: 'dance', id: 21, arg: 0, text: 'apetece-me abanar o capacete', source: 'model' });
  assert.equal(calls[0].options.format.properties.intent.enum.length, contract.intents.length);
  assert.match(calls[0].messages[0].content, /reminder_add/);
  assert.match(calls[0].messages[1].content, /abanar o capacete/);
  const timer = await resolveIntent({ text: 'xpto', classify: fake('{"intent":"timer_set","arg":600}') });
  assert.deepEqual([timer.intent, timer.arg], ['timer_set', 600]);
  for (const bad of [
    '{"intent":"open_door","arg":null}', '{"intent":"timer_set","arg":99999}', '{"intent":"timer_set","arg":null}',
    '{"intent":"volume_set","arg":-5}', '{"intent":"alarm_set","arg":1440}', '{"intent":"timer_set","arg":1.5}',
    'sure, I set a timer', '[]', 'null', '{"intent":"__proto__","arg":null}', '{"intent":"constructor"}',
  ]) {
    const parsed = await resolveIntent({ text: 'xpto', classify: fake(bad) });
    assert.deepEqual([parsed.intent, parsed.id, parsed.arg, parsed.source], ['unknown', 0, 0, 'model'], bad);
  }
  const failing = await resolveIntent({ text: 'xpto', classify: async () => { throw new Error('offline'); } });
  assert.deepEqual([failing.intent, failing.source], ['unknown', 'grammar']);
  assert.equal(validateModelAnswer({ intent: 'focus_start', arg: null }, 'x').arg, 1500);
});

test('loopback browser API classifies text', async (t) => {
  const server = createLume({ classify: async () => '{"intent":"laugh","arg":null}' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}`;
  const call = data => fetch(`${root}/api/intent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const response = await call({ text: 'Põe um alarme para as 7 e 30', language: 'pt' });
  assert.deepEqual(await response.json(), {
    protocol: 3, intent: 'alarm_set', id: 5, arg: 450, text: 'Põe um alarme para as 7 e 30', source: 'grammar',
  });
  assert.equal((await (await call({ text: 'blorp', language: 'en' })).json()).source, 'model');
  assert.equal((await call({ text: 'olá', language: 'xx' })).status, 415);
  assert.equal((await call({ language: 'pt' })).status, 400);
});

// ---------------------------------------------------------------- gateway v3

const openssl = process.env.TEST_OPENSSL || 'openssl';
const haveOpenSSL = spawnSync(openssl, ['version'], { stdio: 'ignore' }).status === 0;
const tls = { skip: !haveOpenSSL && 'OpenSSL is required to generate a temporary test certificate' };
const token = 'b'.repeat(64);

async function gateway(t, options) {
  const directory = await mkdtemp(join(tmpdir(), 'lumevoice-intent-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const made = spawnSync(openssl, [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=lumevoice-test', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', 'key.pem', '-out', 'cert.pem',
  ], { cwd: directory, env: { ...process.env, MSYS2_ARG_CONV_EXCL: '*' }, encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const cert = await readFile(join(directory, 'cert.pem'));
  const server = createDeviceServer({ cert, key: await readFile(join(directory, 'key.pem')), token, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { port: server.address().port, cert };
}

function call(port, ca, { path, method = 'POST', type, data = '', authorization = `Bearer ${token}` }) {
  return new Promise((resolve, reject) => {
    const headers = { Authorization: authorization };
    if (method === 'POST') Object.assign(headers, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(data) });
    const req = request({ hostname: '127.0.0.1', port, ca, path, method, headers }, async res => {
      const chunks = [];
      for await (const chunk of res) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString();
      resolve({ status: res.statusCode, type: res.headers['content-type'], json: text ? JSON.parse(text) : undefined });
    });
    req.on('error', reject);
    req.end(method === 'POST' ? data : undefined);
  });
}

test('intent gateway runs with Whisper only and returns structured commands', tls, async (t) => {
  const { port, cert } = await gateway(t, {
    transcribe: async (bytes, language) => { assert.equal(language, 'pt'); return bytes.toString().trim(); },
  });
  const audio = (data, path = '/v3/intent?language=pt') => call(port, cert, { path, type: 'audio/wav', data });
  assert.deepEqual((await call(port, cert, { path: '/v3/status', method: 'GET' })).json,
    { protocol: 3, intents: contract.version, model: false });
  assert.equal((await call(port, cert, { path: '/v3/status', method: 'GET', authorization: 'Bearer nope' })).status, 401);
  const timer = await audio('Pisco, avisa-me daqui a vinte minutos');
  assert.equal(timer.status, 200);
  assert.deepEqual(timer.json, {
    protocol: 3, intent: 'timer_set', id: 3, arg: 1200, text: 'Pisco, avisa-me daqui a vinte minutos', source: 'grammar',
  });
  assert.equal((await audio('  ')).status, 422);
  assert.equal((await audio('olá', '/v3/intent?language=de')).status, 415);
  assert.equal((await call(port, cert, { path: '/v3/intent', type: 'audio/webm', data: 'x' })).status, 415);
  // Spoken replies need Piper; without it v1 and v2 are unavailable.
  assert.equal((await call(port, cert, { path: '/v1/turn?language=pt', type: 'audio/wav', data: 'olá' })).status, 503);
  assert.equal((await call(port, cert, { path: '/v2/turn?language=pt', type: 'audio/wav', data: 'olá' })).status, 503);
  const text = await call(port, cert, {
    path: '/v3/intent-text', type: 'application/json', data: JSON.stringify({ text: 'desliga o não incomodar', language: 'pt' }),
  });
  assert.deepEqual([text.json.intent, text.json.id, text.json.source], ['dnd_off', 44, 'grammar']);
  assert.equal((await call(port, cert, { path: '/v3/intent-text', type: 'application/json', data: '{' })).status, 400);
});

test('intent gateway uses the model only for unknown commands', tls, async (t) => {
  let asked = 0;
  const { port, cert } = await gateway(t, {
    transcribe: async bytes => bytes.toString(),
    classify: async () => { asked++; return '{"intent":"battery","arg":null}'; },
  });
  assert.equal((await call(port, cert, { path: '/v3/status', method: 'GET' })).json.model, true);
  const known = await call(port, cert, { path: '/v3/intent?language=en', type: 'audio/wav', data: 'volume up' });
  assert.deepEqual([known.json.intent, known.json.source, asked], ['volume_up', 'grammar', 0]);
  const unknown = await call(port, cert, { path: '/v3/intent?language=en', type: 'audio/wav', data: 'are you hungry for juice' });
  assert.deepEqual([unknown.json.intent, unknown.json.id, unknown.json.source, asked], ['battery', 30, 'model', 1]);
});
