import assert from 'node:assert/strict';
import { request } from 'node:https';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDeviceServer } from '../device.mjs';
import { createLume, firstUnderstood, parakeet, whisper } from '../server.mjs';
import {
  correctWords, durationSeconds, intentPrompt, intents, intentsVersion, parseIntent, resolveIntent, speechConfidence,
  stripHallucinations, timeOfDay, validateModelAnswer, wordsToDigits,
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
  ['olá pisco', 'hello'], ['hi there', 'hello'], ['E aí, Pisco', 'hello'], ['Pisco, por favor, podes baixar o volume?', 'volume_down'],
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
  ['está a chover?', 'weather'], ['is it going to rain tomorrow', 'rain_query'], ['como está a bateria', 'battery'],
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

const newer = [
  ['pedra, papel, tesoura!', 'rps'], ['jogamos pedra papel tesoura?', 'rps'], ['rock, paper, scissors', 'rps'],
  ['luz de presença', 'night_light_on'], ['acende a luz de noite', 'night_light_on'], ['liga a luz noturna', 'night_light_on'],
  ['apaga a luz', 'night_light_off'], ['desliga a luz de presença', 'night_light_off'], ['turn off the light', 'night_light_off'],
  ['avisa-me a cada hora', 'hourly_chime_on'], ['dá um bip de hora em hora', 'hourly_chime_on'], ['chime every hour', 'hourly_chime_on'],
  ['pára os avisos de hora', 'hourly_chime_off'], ['desliga os avisos de hora', 'hourly_chime_off'],
  ['resumo do dia', 'briefing'], ['o que tenho hoje?', 'briefing'], ["what's on today", 'briefing'], ['qual é a minha agenda', 'briefing'],
  ['o que sabes fazer?', 'help'], ['ajuda', 'help'], ['o que você sabe fazer', 'help'], ['what can you do', 'help'],
  ['repete', 'repeat'], ['outra vez', 'repeat'], ['de novo', 'repeat'], ['repete isso, por favor', 'repeat'], ['again', 'repeat'],
  ['adeus', 'goodbye'], ['até logo', 'goodbye'], ['xau', 'goodbye'], ['tchau tchau', 'goodbye'], ['até à próxima', 'goodbye'], ['bye', 'goodbye'],
  ['espirra', 'sneeze'], ['faz atchim', 'sneeze'], ['arrota', 'burp'], ['dá um arroto', 'burp'], ['burp', 'burp'],
  ['pisca o olho', 'wink'], ['Pisca o olho.', 'wink'], ['Pisco, pisca o olho', 'wink'], ['faz uma piscadela', 'wink'], ['pisque o olho', 'wink'],
];

test('newer intents: games, night light, hourly chime, briefing, help, repeat, goodbye and the silly ones', () => {
  for (const [phrase, intent] of newer) assert.equal(parseIntent(phrase).intent, intent, phrase);
  const guesses = {
    'é o 7': 7, 'é o sete': 7, 'É o 12.': 12, 'Será o 42?': 42, 'is it 7': 7, 'is it seven': 7, 'talvez seja o cem': 100,
    'adivinha um número': 0, 'guess a number': 0, 'vamos jogar ao adivinha o número': 0,
  };
  for (const [phrase, arg] of Object.entries(guesses)) {
    const parsed = parseIntent(phrase);
    assert.deepEqual([parsed.intent, parsed.id, parsed.arg], ['guess_number', 52, arg], phrase);
  }
  assert.equal(parseIntent('é o 250').intent, 'unknown');
});

test('Whisper-style transcripts: wake variants, casing, punctuation, fillers, repeats and trailing thanks', () => {
  const cases = [
    ['Pisco, põe música...', 'music_play'], ['Disco, põe música.', 'music_play'], ['Pisca, que horas são?', 'time'],
    ['Fisco, mais alto.', 'volume_up'], ['Pesco, pára.', 'stop'], ['Olá Disco, que dia é hoje?', 'date'],
    ['PÕE UM TEMPORIZADOR DE 5 MINUTOS.', 'timer_set'], ['Põe um temporizador de 5 minutos. Obrigado.', 'timer_set'],
    ['Pára. Obrigado.', 'stop'], ['Sim. Obrigado.', 'yes'], ['Muito obrigado.', 'thanks'], ['Obrigado.', 'thanks'],
    ['Não, obrigado.', 'no'], ['põe põe música', 'music_play'], ['hum, põe música', 'music_play'],
    ['eh... que horas são', 'time'], ['então, aumenta aí o volume', 'volume_up'], ['tá bem', 'yes'],
    ['Me acorda às 7h', 'alarm_set'], ['Liga o cronômetro', 'stopwatch_start'], ['night', 'sleep'],
    // One-letter mistakes on longer words.
    ['Põe um temporisador de 5 minutos', 'timer_set'], ['para o cronómetru', 'stopwatch_stop'], ['aumenta o volumi', 'volume_up'],
    ['dansa', 'dance'], ['desliga o despertado', 'alarm_cancel'], ['quanta bataria tens', 'battery'],
    // Wake variants only count at the start, and a negation never starts an action.
    ['o disco está riscado', 'unknown'], ['não ponhas música', 'unknown'], ['Pisco, não ponhas música.', 'unknown'],
    ['eu não quero música', 'unknown'], ["don't set a timer", 'unknown'], ['não dances', 'unknown'],
    ['nunca mais cantes', 'unknown'], ['Pisco, não acendas a luz', 'unknown'],
    ['Legendas pela comunidade Amara.org', 'unknown'], ['obrigado por assistir', 'unknown'],
  ];
  for (const [phrase, intent] of cases) assert.equal(parseIntent(phrase).intent, intent, phrase);
  const args = {
    'Põe um temporizador de 5 minutos. Obrigado.': 300, 'Põe um alarme pra 7h30.': 450, 'Acorda-me às 7.30': 450,
    'Acorda-me às 7:30.': 450, 'Põe um temporisador de cinco minutos': 300, 'timer de 5 min': 300, 'é o 7, obrigado': 7,
  };
  for (const [phrase, arg] of Object.entries(args)) assert.equal(parseIntent(phrase).arg, arg, phrase);
  assert.equal(correctWords('temporisador de 5 minutos'), 'temporizador de 5 minutos');
  assert.equal(correctWords('carta jantar pasta'), 'carta jantar pasta');
});

const unrelated = [
  'o gato subiu ao telhado', 'amanhã vou ao mercado comprar pão', 'a reunião correu bem', 'o meu carro está avariado',
  'gosto muito de futebol', 'a sopa está quente', 'ontem choveu imenso no porto', 'the cat sat on the mat',
  'I am going to the store', 'my brother lives in London', 'this is a test sentence', 'qual é a capital de França',
  'quanto custa um bilhete de comboio', 'a pasta está em cima da mesa', 'o livro é muito interessante', 'vou fazer o jantar',
  'ele trabalha no hospital', 'a minha irmã é professora', 'comprei uma camisola azul', 'o autocarro está atrasado',
  'she plays the piano', 'we had pizza for dinner', 'the river is very long', 'where is the train station',
  'abre a janela', 'o cão ladrou a noite toda', 'escreve uma carta à avó', 'a praia estava cheia',
  'paguei a conta do restaurante', 'a festa foi divertida', 'preciso de comprar sapatos', 'o computador é lento',
  'olha o passarinho no jardim', 'disco voador', 'pasta de dentes', 'a casa é grande', 'o vinho é tinto',
  'Pisco, o meu primo chega na sexta', 'a cozinha precisa de ser pintada', 'the dog is sleeping on the sofa'.replace('sleeping', 'lying'),
];

test('unrelated sentences stay unknown', () => {
  assert.ok(unrelated.length >= 30);
  for (const phrase of unrelated) assert.equal(parseIntent(phrase).intent, 'unknown', phrase);
});

test('Whisper hallucinations, prompts and confidence', () => {
  for (const noise of [
    'Legendas pela comunidade Amara.org', 'Obrigado por assistir!', 'Subtitles by the Amara.org community', '♪ ♪',
    '[Música]', '(risos)', 'Thanks for watching!', '...', '[BLANK_AUDIO]', 'Legendas por Adriana Zanotto',
  ]) assert.equal(stripHallucinations(noise), '', noise);
  assert.equal(stripHallucinations('Põe música. Legendas pela comunidade Amara.org'), 'Põe música.');
  assert.equal(stripHallucinations('Obrigado.'), 'Obrigado.');
  assert.match(intentPrompt('pt'), /Que horas são\?.*Aumenta o volume\./);
  assert.match(intentPrompt('en'), /^Pisco, timer, alarm/);
  assert.ok(intentPrompt('pt').length < 500); // whisper() cuts the prompt there
  assert.equal(speechConfidence(undefined), undefined);
  assert.equal(speechConfidence([{ text: 'olá' }]), undefined);
  assert.deepEqual(speechConfidence([{ text: 'põe música', avg_logprob: -0.1, no_speech_prob: 0.02 }]),
    { confidence: 0.9, noSpeech: 0.02 });
  assert.deepEqual(speechConfidence([{ text: 'x', no_speech_prob: 0.9 }]), { noSpeech: 0.9 });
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

test('intent gateway drops Whisper hallucinations and reports confidence', tls, async (t) => {
  const heard = [];
  const replies = {
    noise: 'Legendas pela comunidade Amara.org', music: { text: ' ♪ ♪ ' },
    timer: { text: 'Pisco, põe um temporizador de 5 minutos. Obrigado.', confidence: 0.87, noSpeech: 0.03 },
    silent: { text: 'Põe música.', confidence: 0.2, noSpeech: 0.91 }, bare: { text: 'Disco, mais alto.' },
  };
  const { port, cert } = await gateway(t, {
    transcribe: async (bytes, language, signal, options) => { heard.push([language, options]); return replies[bytes.toString()]; },
    classify: async () => '{"intent":"dance","arg":null}',
  });
  const audio = data => call(port, cert, { path: '/v3/intent?language=pt', type: 'audio/wav', data });
  assert.equal((await audio('noise')).status, 422);
  assert.equal((await audio('music')).status, 422);
  assert.deepEqual(heard[0], ['pt', { prompt: intentPrompt('pt') }]);
  const timer = await audio('timer');
  assert.deepEqual(timer.json, {
    protocol: 3, intent: 'timer_set', id: 3, arg: 300, text: 'Pisco, põe um temporizador de 5 minutos. Obrigado.',
    source: 'grammar', confidence: 0.87,
  });
  // Whisper says the clip was most likely not speech: unknown, and the model is not asked.
  assert.deepEqual((await audio('silent')).json, {
    protocol: 3, intent: 'unknown', id: 0, arg: 0, text: 'Põe música.', source: 'whisper', confidence: 0.2,
  });
  const bare = (await audio('bare')).json;
  assert.deepEqual([bare.intent, 'confidence' in bare], ['volume_up', false]);
});

// Hands the recording through unchanged, so POSIX machines (CI) need no FFmpeg.
async function passthroughFfmpeg(t) {
  const directory = await mkdtemp(join(tmpdir(), 'lumevoice-whisper-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const ffmpeg = join(directory, 'ffmpeg');
  await writeFile(ffmpeg, '#!/bin/sh\ncat\n');
  await chmod(ffmpeg, 0o755);
  return ffmpeg;
}

test('whisper client biases intent requests and keeps chat requests unchanged', { skip: process.platform === 'win32' && 'needs a POSIX shell' }, async (t) => {
  const ffmpeg = await passthroughFfmpeg(t);
  const forms = [];
  let reply = {};
  const server = createServer(async (req, res) => {
    const form = await new Request('http://x', { method: 'POST', headers: req.headers, body: req, duplex: 'half' }).formData();
    forms.push(Object.fromEntries([...form].filter(([key]) => key !== 'file')));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(reply));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const transcribe = whisper(server.address().port, ffmpeg);

  reply = { text: ' Olá, tudo bem? ' };
  assert.equal(await transcribe(Buffer.from('pcm'), 'pt'), 'Olá, tudo bem?');
  assert.deepEqual(forms.at(-1), { language: 'pt', response_format: 'json' });

  reply = {
    task: 'transcribe', language: 'portuguese', duration: 2, text: ' Põe música.',
    segments: [{ id: 0, text: ' Põe música.', temperature: 0, avg_logprob: -0.2231, no_speech_prob: 0.01 }],
  };
  assert.deepEqual(await transcribe(Buffer.from('pcm'), 'pt', undefined, { prompt: intentPrompt('pt') }),
    { text: 'Põe música.', confidence: 0.8, noSpeech: 0.01 });
  assert.deepEqual(forms.at(-1), {
    language: 'pt', response_format: 'verbose_json', prompt: intentPrompt('pt'), temperature: '0', no_speech_thold: '0.6',
    audio_ctx: '384',
  });
  // Older servers answer plain JSON even when verbose_json is asked for.
  reply = { text: 'Volume up' };
  assert.deepEqual(await transcribe(Buffer.from('pcm'), 'en', undefined, { prompt: intentPrompt('en') }), { text: 'Volume up' });
});

test('a misheard command matches the phrase that sounds closest', () => {
  assert.equal(parseIntent('Voltatrás.').intent, 'music_previous');
  assert.equal(parseIntent('Bonoite.').intent, 'sleep');
});

test('ordinary speech does not sound like a command', () => {
  for (const text of ['O jantar está quase pronto.', 'A minha irmã chega na sexta-feira.', 'Este computador está muito lento.']) {
    assert.equal(parseIntent(text).intent, 'unknown', text);
  }
});

test('talk that only mentions a command word stays unknown', () => {
  for (const text of [
    'Viste o jogo do Benfica ontem?', 'Esqueci-me das chaves em cima da mesa.', 'O meu filho anda na dança.',
    'Comprei um telemóvel novo.', 'Na próxima semana vou de férias.', 'Os dados do cliente estão errados.',
    'A bateria do carro morreu.', 'Ela dança muito bem.', 'O prédio é mais alto que o outro.', 'Para a semana vou ao médico.',
    'Deixa o saco à porta.', 'Cheguei tarde ao trabalho.', 'A que horas é a reunião?', 'Como está a tua mãe?', 'Vamos jantar.',
    'Papel e caneta.', 'Salta à corda.', 'Desligou a luz?', 'Desligaste o alarme?', 'Vai no cronómetro.', 'Cancela a reunião.', 'Gosto de ouvir música.',
  ]) assert.equal(parseIntent(text).intent, 'unknown', text);
});

test('everyday Portuguese phrasings of the commands', () => {
  const cases = {
    night_light_off: ['apagas a luz?', 'apaga-me lá a luz', 'apague a luz'], night_light_on: ['acendes a luz?', 'liga-me a luz'],
    volume_up: ['aumenta um bocado o som', 'mais volume', 'não te oiço'], volume_down: ['baixa lá o som', 'reduz o volume', 'menos som'],
    brightness_up: ['aumento o brilho', 'aumenta a luminosidade'], brightness_down: ['desce o brilho', 'brilho no mínimo'],
    unmute: ['tira o modo silêncio', 'podes falar'], mute: ['chega de barulho'], sing: ['canto para mim'],
    music_play: ['quero ouvir música', 'põe a música dos Xutos e Pontapés'], music_pause: ['põe a música em pausa', 'acaba com a música'],
    music_next: ['põe a próxima música', 'troca de música', 'muda a música'], music_previous: ['toca a música anterior'],
    find_phone: ['não encontro o meu telemóvel', 'viste o meu telemóvel?'], stopwatch_stop: ['termina o cronómetro'],
    timer_cancel: ['acaba com o temporizador'], timer_query: ['quanto falta para acabar', 'quantos minutos faltam'],
    dnd_on: ['deixa-me em paz'], home: ['já voltei'], away: ['tenho de sair'], help: ['para que serves?'],
    goodbye: ['até segunda'], date: ['a quantos estamos?'], briefing: ['que compromissos tenho hoje?'], praise: ['portaste-te bem'],
    thanks: ['obrigado pela ajuda'], no: ['claro que não'], yes: ['acho que sim'], rain_query: ['vai haver chuva?'],
    weather: ['como está o tempo em Vila Real?'], stop: ['esquece isso'],
  };
  for (const [intent, phrases] of Object.entries(cases)) {
    for (const phrase of phrases) assert.equal(parseIntent(phrase).intent, intent, phrase);
  }
  const args = {
    'quero acordar às sete e meia': ['alarm_set', 450], 'põe o despertador para azoito da manhã': ['alarm_set', 480],
    'acorda-me às 6 e 1/4': ['alarm_set', 375], 'temporizador de 1/2 hora': ['timer_set', 1800],
    'marca cinco minutos': ['timer_set', 300], 'lembrando daqui a 5 minutos': ['reminder_add', 300],
    'lembre-me daqui a cinco minutos': ['reminder_add', 300], 'som a cinquenta por cento': ['volume_set', 50],
    'volume a meio': ['volume_set', 50], 'acho que é o sete': ['guess_number', 7],
  };
  for (const [phrase, expected] of Object.entries(args)) {
    const { intent, arg } = parseIntent(phrase);
    assert.deepEqual([intent, arg], expected, phrase);
  }
  // A percentage of something else is not the volume.
  assert.notEqual(parseIntent('brilho a 50%').intent, 'volume_set');
  for (const phrase of ['não apagues a luz', 'não lances os dados', 'não aumentes o volume', 'eu não perdi o telemóvel']) {
    assert.equal(parseIntent(phrase).intent, 'unknown', phrase);
  }
});

test('indirect Portuguese requests keep their intent', () => {
  for (const [phrase, intent, arg = 0] of [
    ['já podes parar o cronómetro', 'stopwatch_stop'], ['já podes desligar a luz de presença', 'night_light_off'],
    ['já não preciso do temporizador', 'timer_cancel'], ['quanto tempo é que ainda falta', 'timer_query'],
    ['preciso que me acordes às sete', 'alarm_set', 420], ['passa para a música seguinte', 'music_next'],
    ['não gosto desta, põe outra música', 'music_next'], ['quantos dias é que faltam para as férias', 'countdown'],
  ]) {
    const parsed = parseIntent(phrase);
    assert.deepEqual([parsed.intent, parsed.arg], [intent, arg], phrase);
  }
  for (const phrase of ['não gosto desta música', 'já podes imaginar o que aconteceu', 'para a música que estava a dar']) {
    assert.notEqual(parseIntent(phrase).intent, 'music_next', phrase);
  }
});

test('Parakeet answers understood commands and Whisper covers the rest', async (t) => {
  const ffmpeg = process.platform === 'win32' ? 'ffmpeg' : await passthroughFfmpeg(t);
  const wav = Buffer.alloc(44 + 3200);
  Buffer.from('524946460000000057415645666d74201000000001000100803e0000007d0000020010006461746100000000', 'hex').copy(wav);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(3200, 40);
  const cli = (text, code = 0) => parakeet(process.execPath,
    ['-e', `process.stdin.resume().on('end', () => { console.log(${JSON.stringify(text)}); process.exitCode = ${code}; })`], ffmpeg);
  const calls = [];
  const slow = async (bytes, language, signal, options) => { calls.push(options); return { text: 'liga a luz' }; };
  const intentMode = { prompt: 'x' };
  const good = firstUnderstood(cli('Que horas são?'), slow);
  assert.deepEqual(await good(wav, 'pt', undefined, intentMode), { text: 'Que horas são?' });
  assert.deepEqual(await good(wav, 'pt', undefined, intentMode), { text: 'Que horas são?' }, 'the process is replaced');
  assert.equal(calls.length, 0);
  assert.deepEqual(await good(wav, 'pt'), { text: 'liga a luz' }, 'chat keeps using Whisper');
  assert.deepEqual(await firstUnderstood(cli('Лига луш'), slow)(wav, 'pt', undefined, intentMode), { text: 'liga a luz' });
  assert.deepEqual(await firstUnderstood(cli('Que horas são?', 1), slow)(wav, 'pt', undefined, intentMode), { text: 'liga a luz' });
  assert.deepEqual(await firstUnderstood(parakeet('no-such-parakeet', [], ffmpeg), slow)(wav, 'pt', undefined, intentMode), { text: 'liga a luz' });
});

test('a remark next to a request does not hide it, and two remarks are not a request', () => {
  for (const [phrase, intent, arg = 0] of [
    ['Não vejo nada. Põe o ecrã mais claro.', 'brightness_up'], ['Quase não se ouve, aumenta aí o som', 'volume_up'],
    ['a sala está muito calada, mete música', 'music_play'], ['Acorda mais seis e um quarto.', 'alarm_set', 375],
    ['Quero um temporizador de hora e maia.', 'timer_set', 5400],
  ]) {
    const parsed = parseIntent(phrase);
    assert.deepEqual([parsed.intent, parsed.arg, parsed.text], [intent, arg, phrase], phrase);
  }
  for (const phrase of [
    'Com tanta chuva, o jogo foi adiado.', 'Esqueci-me do código do alarme do escritório.',
    'Não ponhas música, estou ao telefone.', 'O médico disse para dormir mais horas.',
  ]) assert.equal(parseIntent(phrase).intent, 'unknown', phrase);
});
