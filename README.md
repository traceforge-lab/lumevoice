# LumeVoice

LumeVoice is a self-hosted voice assistant for your computer and ESP32 projects. It runs speech recognition, conversation, and speech synthesis on a computer you control. The software needs no API keys or subscriptions. Downloaded models can run offline.

## At a glance

| Capability | Current scope |
| --- | --- |
| Local commands | Timer and time queries in English and Portuguese |
| Conversation | Optional local Ollama model |
| Speech input | Push-to-talk with a local Whisper server |
| Playback | Piper or an installed browser system voice |
| Connected devices | TLS gateway, progressive replies, and optional voice interruption on ESP32-S3 |
| Pisco intent mode | Speech to one of 46 structured commands for the Pisco desk robot, no speech synthesis |

```mermaid
flowchart LR
  Browser --> Core[LumeVoice]
  Device[ESP32-S3] -->|HTTPS| Gateway[Device gateway]
  Gateway --> Core
  Core --> Commands[Built-in commands]
  Core --> Whisper[Whisper speech recognition]
  Core --> Ollama[Ollama conversation]
  Core --> Piper[Piper speech synthesis]
```

## Start with text

Install Node.js 22 or later.

```sh
git clone https://github.com/traceforge-lab/lumevoice.git
cd lumevoice
npm start
```

Open [127.0.0.1:8787](http://127.0.0.1:8787) and try **Set a timer for 30 seconds** or **What time is it?** You can also use **Põe um temporizador de 2 minutos** and **Que horas são?** Text commands need only Node.js. The browser timer runs while the tab is open.

## Add voice or a device

- [Set up the local voice stack](docs/local-voice.md) for Whisper, Ollama, Piper, and browser playback.
- [Build the ESP32-S3 reference device](docs/esp32-s3.md) for push-to-talk recording and spoken replies over a trusted local network.
- [Enroll a local wake phrase](docs/wake-word.md), such as “Pisco”, using your own voice.
- [Run the Pisco intent mode](docs/pisco.md), where LumeVoice is the ears of a robot that answers with beeps.
- [Integrate a client](docs/protocol.md) using the browser or device API.
- [Measure turn latency](docs/benchmark.md) in your own setup.

The language model handles conversation. A separate command parser handles the built-in timer and clock requests when the model is disabled. Only the command parser can issue an action.

## Privacy and current limits

The browser interface binds to loopback. Recording starts when you press Record. Audio is processed in memory and LumeVoice keeps no conversation on disk. The optional device gateway uses TLS and a token for one trusted device. The independent voice and model services have their own logging and retention settings.

The reference device streams reply audio after recording a request. Its optional, personalized wake phrase can also interrupt a reply with on-device echo cancellation. The microphone and speaker can operate together on the device. Requests still use separate turns on the gateway. The wake phrase and voice interruption start disabled. ESP32 audio and echo cancellation still need physical hardware validation.

## Test

```sh
npm test
```

Use OpenSSL for the TLS gateway test. Set `TEST_OPENSSL` to the executable path if it is not on PATH. See the [change log](CHANGELOG.md) for release notes.

The LumeVoice source is [MIT licensed](LICENSE). Model weights and speech engines have their own licenses.
