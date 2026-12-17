# Pisco intent mode

Pisco is a desk robot bird built on an ESP32-S3. It understands spoken commands but never speaks: it answers with beeps and facial expressions. In this mode LumeVoice is Pisco's ears. It transcribes a short request and returns one structured command. It does not synthesize speech.

## How a request flows

1. Pisco hears its wake phrase on the device and plays a confirmation tone.
2. Pisco records the request and sends it to `POST /v3/intent` over TLS.
3. Whisper transcribes the clip. A deterministic grammar maps the text to one intent from `intents/pisco_voice.json`.
4. If the grammar does not understand the text and a local Ollama model is configured, the model picks one intent from the same closed list.
5. The gateway returns JSON such as `{"intent":"timer_set","id":3,"arg":300}`. Pisco plays the intent's sound and expression and runs the action.

## The command contract

`intents/pisco_voice.json` is a verbatim copy of `Pisco/shared/pisco_voice.json`, the shared source of truth for the firmware, the simulator, and this gateway. The position of an intent in the `intents` list is its numeric id on the device. New intents are only appended. Index 0 is always `unknown`. A test checks that ids are unique and that index 0 is `unknown`.

Each intent has an argument kind:

| Kind | Meaning | Range |
| --- | --- | --- |
| `none` | No argument, `arg` is 0 | 0 |
| `seconds` | Timer, reminder, or focus length | 1 to 7200, clamped |
| `minute_of_day` | Alarm time after midnight | 0 to 1439 |
| `percent` | Volume | 0 to 100, clamped |

## The grammar

`intents.mjs` exports `parseIntent(text, language)`. It understands European and Brazilian Portuguese and English:

- It ignores case, accents, and punctuation, a leading wake name (“Pisco,”, “olá Pisco”, “hey Pisco”) and polite fillers (“por favor”, “podes”, “consegues”, “can you”).
- It reads number words and digits: “vinte e cinco”, “meia hora”, “um minuto e meio”, “quarto de hora”, “an hour and a half”, “1,5 minutos”.
- It reads clock times: “às sete e meia”, “às 7:30”, “7h30”, “meia-noite”, “meio-dia”, “oito menos um quarto”, “quarter to eight”, and periods such as “da tarde”, “da noite”, “am”, and “pm”.
- `focus_start` defaults to 1500 seconds when no length is given. A timer number without a unit counts as minutes.
- Specific commands win over general ones: “pára a música” is `music_pause`, “cancela o temporizador” is `timer_cancel`, “pára o cronómetro” is `stopwatch_stop`, and “desliga o não incomodar” is `dnd_off`. A bare “pára” or “cancela” is `stop`.
- “Não” alone is `no`. Other negative sentences such as “não está a dar música” become `unknown` instead of triggering an action.

## Optional model fallback

When `LUME_MODEL` names an installed Ollama model, unknown commands are sent to it with a JSON schema that lists only the contract ids. The answer is validated strictly: an id outside the list, a missing or out-of-range argument, or anything that is not JSON becomes `unknown`. The model cannot invent actions. If the model is offline, the gateway answers `unknown` from the grammar.

## Setup with Whisper only

Follow [the local voice guide](local-voice.md) to install whisper.cpp and a multilingual model. Piper is not needed. Ollama is optional. Create the certificate and token as in the [ESP32 guide](esp32-s3.md), then start the stack:

```sh
export LUME_WHISPER_BIN=/path/to/whisper-server
export LUME_WHISPER_MODEL=/path/to/ggml-base.bin
export LUME_DEVICE_MODE=intent
export LUME_DEVICE_HOST=192.168.1.10
export LUME_DEVICE_TOKEN=$(openssl rand -hex 32)
export LUME_DEVICE_CERT=lume-cert.pem LUME_DEVICE_KEY=lume-key.pem
# Optional fallback classifier
export LUME_MODEL=qwen3.5:4b
npm run start:voice
```

With `LUME_DEVICE_MODE=intent` the launcher does not start Piper and the gateway disables the spoken `/v1` and `/v2` turns. Without the variable, a gateway that has no Piper still starts; v1 and v2 return 503 and v3 works.

To try commands without a device, call the loopback API:

```sh
curl -s http://127.0.0.1:8787/api/intent -H 'Content-Type: application/json' \
  -d '{"text":"acorda-me às sete e meia","language":"pt"}'
```

The Pisco simulator can use `POST /v3/intent-text` on the device gateway with the same JSON body. See [the protocol](protocol.md#pisco-intent-api-protocol-3).

## Privacy

Only audio recorded after the on-device wake phrase leaves Pisco, over TLS to a gateway you run. LumeVoice processes the clip in memory and stores no audio, transcript, or intent. Whisper and Ollama run on loopback and keep their own logs according to their settings.

## Limits

- The grammar covers the phrasings in the contract and many variants, but not every way of speaking. The model fallback helps with the rest.
- Volume numbers are read as percentages, so “volume a 5” means 5%.
- Reminder text (for example “beber água”) is not returned; only the delay is.
- Alarm times have no date. “Amanhã” is ignored.
