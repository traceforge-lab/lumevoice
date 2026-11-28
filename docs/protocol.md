# LumeVoice protocol

## Browser API

Use the loopback address printed by the server. The browser interface accepts only that origin.

| Endpoint | Request | Response |
| --- | --- | --- |
| `GET /api/status` | Empty | Protocol and flags for conversation, microphone, and speaker |
| `POST /api/chat` | JSON with `message` and optional `history` | JSON with `reply`, `source`, and optional `action` |
| `POST /api/transcribe?language=en` | WebM, Ogg, MP4, or WAV with the appropriate content type | JSON with `text` |
| `POST /api/speak?language=en` | JSON with `message` | 16 kHz mono 16-bit PCM WAV |

History contains up to eight objects with `role` set to `user` or `assistant` and string `content`. The built-in timer action is `{"type":"timer","seconds":30}`. Only built-in commands issue actions. Local text commands are available in English and Portuguese.

## Device API

The optional HTTPS gateway uses a separate port. Trust the configured certificate and send `Authorization: Bearer <token>` on every request.

- `GET /v1/status` returns protocol version 1 and whether conversation is enabled.
- `POST /v1/turn?language=en` takes an `audio/wav` body with `Content-Length`. Use 16 kHz mono 16-bit PCM and up to 20 seconds. It returns a canonical 44-byte-header WAV of the same format. Use `X-Lume-Timer-Seconds` on a successful response to start a timer.
- The gateway keeps up to eight recent messages in memory for one device. It uses them for up to ten minutes after the most recent model turn and accepts one voice turn at a time.
- Errors return JSON with an `error` field. An incorrect token yields 401, unsupported input yields 415, silence yields 422, and a busy gateway yields 429.

Speech language codes are `en`, `pt`, `es`, `fr`, `de`, and `it`. Use a multilingual Whisper model and install the Piper voices you need.
