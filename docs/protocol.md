# LumeVoice protocol

## Browser API

Use the loopback address printed by the server. The browser interface accepts only that origin.

| Endpoint | Request | Response |
| --- | --- | --- |
| `GET /api/status` | Empty | Protocol and flags for conversation, microphone, and speaker |
| `POST /api/chat` | JSON with `message` and optional `history` | JSON with `reply`, `source`, and optional `action` |
| `POST /api/transcribe?language=en` | WebM, Ogg, MP4, or WAV with the appropriate content type | JSON with `text` |
| `POST /api/speak?language=en` | JSON with `message` | 16 kHz mono 16-bit PCM WAV |
| `POST /api/intent` | JSON with `text` and optional `language` (`pt` or `en`, default `pt`) | Pisco intent JSON, as in protocol 3 below |

History contains up to eight objects with `role` set to `user` or `assistant` and string `content`. The built-in timer action is `{"type":"timer","seconds":30}`. Only built-in commands issue actions. Local text commands are available in English and Portuguese.

## Buffered device API

The optional HTTPS gateway uses a separate port. Trust the configured certificate and send `Authorization: Bearer <token>` on every request.

- `GET /v1/status` returns protocol version 1 and whether conversation is enabled.
- `POST /v1/turn?language=en` takes an `audio/wav` body with `Content-Length`. Use 16 kHz mono 16-bit PCM and up to 20 seconds. It returns a canonical 44-byte-header WAV of the same format. Use `X-Lume-Timer-Seconds` on a successful response to start a timer.
- The gateway keeps up to eight recent messages in memory for one device. It uses them for up to ten minutes after the most recent model turn and accepts one voice turn at a time.
- Errors return JSON with an `error` field. An incorrect token yields 401, unsupported input yields 415, silence yields 422, and a busy gateway yields 429.

Speech language codes are `en`, `pt`, `es`, `fr`, `de`, and `it`. Use a multilingual Whisper model and install the Piper voices you need.

## Streaming device API

- `GET /v2/status` returns protocol version 2 and `audio: "pcm_s16le"`.
- `POST /v2/turn?language=en` uses the same upload and token as v1. Once the request is accepted, the gateway sends HTTP 200 and flushes the headers. It then sends an `application/vnd.lumevoice.audio` body until the connection closes.
- Every frame has a one-byte type, a four-byte unsigned little-endian payload length, and that many payload bytes. Transport reads may split or combine frames.

| Type | Payload |
| --- | --- |
| 0 | End of reply, zero bytes |
| 1 | Signed 16-bit little-endian PCM, mono, 16 kHz, positive even length |
| 2 | Four-byte little-endian timer duration in seconds |
| 3 | Processing error, zero bytes |

Before the header is sent, errors use the usual HTTP status and JSON body. After the header is sent, an error frame or a connection close before the end frame means the reply failed or was interrupted. Total audio is capped at 45 seconds per reply. A client can close the connection to cancel the turn. The gateway aborts the active upstream requests and does not save incomplete model replies in conversational context. Timer actions already received remain valid. The ESP32 reference client retries a request through v1 only if the gateway returns HTTP 404 for the v2 endpoint.

## Pisco intent API (protocol 3)

Protocol 3 returns a structured command instead of audio. It uses the same port, TLS certificate, and bearer token as v1 and v2, and needs only Whisper. See [the Pisco guide](pisco.md).

- `GET /v3/status` returns `{"protocol":3,"intents":<contract version>,"model":<bool>}`. `model` is true when the Ollama fallback is configured.
- `POST /v3/intent?language=pt` takes the same `audio/wav` upload as v1 (16 kHz mono 16-bit PCM, up to 20 seconds, `Content-Length` required). Languages are `pt` (default) and `en`.
- `POST /v3/intent-text` takes `application/json` with `text` (up to 2000 characters) and optional `language`. It skips Whisper and is meant for simulators and tests.

A successful response is JSON:

```json
{"protocol":3,"intent":"timer_set","id":3,"arg":300,"text":"Põe um temporizador de cinco minutos","source":"grammar"}
```

`id` is the index of the intent in `intents/pisco_voice.json`; index 0 is `unknown`. `arg` is 0 for intents without an argument, seconds (1 to 7200) for `seconds`, minutes after midnight (0 to 1439) for `minute_of_day`, and 0 to 100 for `percent`. `source` is `grammar`, `model`, or `whisper` (Whisper judged the clip to be non-speech, so the intent is `unknown`). `/v3/intent` adds an optional `confidence` (0 to 1) when Whisper reports segment probabilities. Silence, and transcripts that are only known Whisper hallucinations such as subtitle credits, yield 422, a wrong token 401, unsupported input 415, and a busy gateway 429. Without Piper, `/v1/turn` and `/v2/turn` return 503 while v3 keeps working.
