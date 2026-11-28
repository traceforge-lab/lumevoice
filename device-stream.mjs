import { once } from 'node:events';

export const Frame = Object.freeze({ end: 0, audio: 1, timer: 2, error: 3 });
const maxAudio = 45 * 16000 * 2;

export async function writeFrame(response, type, payload, signal) {
  signal.throwIfAborted();
  const header = Buffer.alloc(5);
  header[0] = type;
  header.writeUInt32LE(payload?.length ?? 0, 1);
  if (!response.write(payload ? Buffer.concat([header, payload]) : header)) {
    await once(response, 'drain', { signal });
  }
}

export async function* speechPhrases(deltas) {
  let buffer = '';
  let count = 0;
  for await (const delta of deltas) {
    const part = delta.slice(0, 800 - count);
    count += part.length;
    buffer += part;
    while (buffer) {
      const sentence = /[.!?](?:\s|$)/g;
      let end;
      for (const match of buffer.matchAll(sentence)) {
        if (match.index >= 23) { end = match.index + 1; break; }
      }
      if ((!end || end > 180) && buffer.length >= 180) {
        const space = buffer.lastIndexOf(' ', 160);
        end = space >= 40 ? space : 160;
      }
      if (!end) break;
      const phrase = buffer.slice(0, end).trim();
      buffer = buffer.slice(end).trimStart();
      if (phrase) yield phrase;
    }
    if (count >= 800) break;
  }
  if (buffer.trim()) yield buffer.trim();
}

export async function streamPcm(response, phrases, synthesize, signal) {
  const spoken = [];
  let remaining = maxAudio;
  for await (const phrase of phrases) {
    signal.throwIfAborted();
    const wav = await synthesize(phrase);
    // The Piper adapter produces a canonical 44-byte WAV header followed by PCM.
    if (!Buffer.isBuffer(wav) || wav.length <= 44 || wav.length % 2 ||
        wav.toString('ascii', 0, 4) !== 'RIFF' || wav.readUInt32LE(40) !== wav.length - 44) {
      throw new Error('Invalid synthesized WAV.');
    }
    const pcm = wav.subarray(44, 44 + remaining);
    await writeFrame(response, Frame.audio, pcm, signal);
    spoken.push(phrase);
    remaining -= pcm.length;
    if (!remaining) break;
  }
  if (!spoken.length) throw new Error('No speech was produced.');
  await writeFrame(response, Frame.end, undefined, signal);
  return spoken.join(' ');
}
