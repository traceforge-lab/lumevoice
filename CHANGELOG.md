# Changelog

## Unreleased

- Add optional Parakeet recognition for Pisco intents (`LUME_PARAKEET_BIN`, `LUME_PARAKEET_MODEL`). Whisper runs only when Parakeet's text is not a command.
- Encode only the recording plus a margin in Pisco intent mode instead of Whisper's fixed 30 s window.
- Accept a request next to a remark (“não vejo nada, põe o ecrã mais claro”) when it is the only specific command in the sentence, and undo two Lisbon mishearings (“maia” for “meia”, “acorda mais” for “acorda-me às”).
- Start Whisper with a beam of 5 in intent mode, which mishears fewer free-form commands.
- Prompt Whisper with whole Portuguese commands, and match unrecognised transcripts to the argument-free command that sounds closest.
- Leave ordinary Portuguese talk that only mentions a command word (“viste o jogo do Benfica ontem”) as `unknown`, and accept more everyday phrasings, polite verb forms (“apagas a luz?”), and joined sounds (“para azoito”).
- Accept “já podes…”, “já não preciso do temporizador”, “quanto tempo é que falta”, “preciso que me acordes às…”, “põe outra música” after a complaint, and stop reading “passa para a música seguinte” as pause.

## 0.6.0

- Add a Pisco intent mode: the gateway understands speech and returns one structured command from `intents/pisco_voice.json` instead of speaking. Pisco answers with beeps and expressions.
- Add a deterministic Portuguese (pt-PT and pt-BR) and English grammar with number words, durations, and clock times.
- Add an optional Ollama fallback that can only pick an intent from the closed list, with strict argument validation.
- Add device protocol 3 (`/v3/intent`, `/v3/intent-text`, `/v3/status`) and the loopback `/api/intent` endpoint.
- Extend the contract to 59 intents: rock, paper, scissors, night light, hourly chime, daily briefing, number guessing (`arg` is the guess), help, repeat, goodbye, sneeze, burp, and wink.
- Make the grammar robust to Whisper output: wake name variants at the start (Pisca, Disco, Fisco, Pesco), fillers, repeated words, a hallucinated trailing “Obrigado.”, “às 7.30”, pt-BR “pra”, and one-letter mistakes in longer command words. Negative sentences such as “não ponhas música” are `unknown`.
- Bias Whisper toward Pisco's vocabulary on `/v3/intent` with a short prompt and greedy decoding, drop known hallucinations (“Legendas pela comunidade Amara.org”, “♪”) as silence, and return an optional `confidence`. Clips that Whisper marks as non-speech return `unknown`. Chat endpoints are unchanged.
- Allow the device gateway to run with Whisper only. Without Piper, `/v1` and `/v2` turns return 503. Set `LUME_DEVICE_MODE=intent` for the launcher to skip Piper.

## 0.5.0

- Add optional full-duplex audio on the ESP32-S3 during replies, using the ESP-SR echo canceller and a digital reference of the speaker signal.
- Allow the local wake phrase to interrupt spoken replies and open a fresh request after the existing tone.
- Keep microphone audio local during playback. Button interruption is available if voice interruption is disabled or the echo canceller cannot start.

## 0.4.0

- Start speaking on ESP32 while Ollama is still generating later parts of the reply. Piper synthesizes the reply in short phrases.
- Open the response stream immediately after upload, so the device can interrupt the turn while waiting for recognition, generation, or speech synthesis.
- Keep the buffered device API for existing clients and add a repeatable time-to-first-audio benchmark.

## 0.3.2

- Press the ESP32 button during a spoken reply to stop playback. A new recording needs a separate press.
- Check for interruption while reading the audio response, including during network stalls.

## 0.3.1

- Keep 80 ms of microphone audio in RAM before speech begins to preserve soft initial sounds.
- Add `wake test` to check wake matches locally without sending any audio, including manual button recordings.
- Add local match counts and an adjustable threshold on the USB serial console.

## 0.3.0

- Add optional on-device activation with a personally enrolled phrase, such as “Pisco”.
- Store acoustic templates in ESP32 flash. Keep wake samples local and send only the request recorded after the confirmation tone.
- Add enrollment, status, disable, and deletion commands on the USB serial console.
- Add host tests for wake phrase score, silence, and unrelated acoustic patterns.

## 0.2.0

- Add local Piper speech synthesis and a launcher for Whisper, Ollama, and Piper.
- Add an opt-in TLS gateway and a reference ESP32-S3 sketch with push-to-talk, spoken playback, and an on-device timer.
- Add device protocol and setup documentation plus tests for authenticated turns, model and action separation, and browser audio responses.

## 0.1.0

- Add the browser console, offline commands, optional local Ollama chat, and Whisper transcription.
