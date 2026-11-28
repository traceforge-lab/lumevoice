<!-- traceforge:header:start -->
<p align="center"><img src=".github/assets/banner.svg" alt="LumeVoice: A self-hosted voice assistant for your computer and ESP32 projects. No API keys, no subscriptions, runs offline." width="100%"></p>

<p align="center">
  <a href="https://github.com/traceforge-lab/lumevoice/actions/workflows/ci.yml"><img src="https://github.com/traceforge-lab/lumevoice/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white" alt="Node.js 22+">
  <img src="https://img.shields.io/badge/hardware-ESP32--S3-E7352C?logo=espressif&logoColor=white" alt="hardware: ESP32-S3">
</p>

<p align="center"><a href="#start-with-text">Start with text</a> · <a href="#add-voice-or-a-device">Add voice or a device</a> · <a href="#privacy-and-current-limits">Privacy and current limits</a> · <a href="#support">Support</a></p>
<!-- traceforge:header:end -->

LumeVoice is a self-hosted voice assistant for your computer and ESP32 projects. It runs speech recognition, conversation, and speech synthesis on a computer you control. The software needs no API keys or subscriptions. Downloaded models can run offline.

## At a glance

| Capability | Current scope |
| --- | --- |
| Local commands | Timer and time queries in English and Portuguese |
| Conversation | Optional local Ollama model |
| Speech input | Push-to-talk with a local Whisper server |
| Playback | Piper or an installed browser system voice |
| Connected devices | TLS gateway, progressive replies, and optional voice interruption on ESP32-S3 |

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

<!-- traceforge:footer:start -->

## Project layout

| Path | Contents |
| --- | --- |
| [`.github/`](.github) | CI workflows, issue and pull request templates |
| [`docs/`](docs) | Guides, README figures and the script that rebuilds them |
| [`firmware/`](firmware) | Device firmware |
| [`scripts/`](scripts) | Helper scripts |
| [`test/`](test) | Test suite |
| [`web/`](web) | Browser interface |
| [`device-stream.mjs`](device-stream.mjs) | Streaming replies to devices |
| [`device.mjs`](device.mjs) | Device gateway for ESP32 clients |
| [`package.json`](package.json) | Node.js package metadata |
| [`server.mjs`](server.mjs) | Core server: commands, conversation and speech pipeline |

## Support

Questions, bugs and ideas are welcome in English or Portuguese.

- 🐞 [Report a bug or request a feature](https://github.com/traceforge-lab/lumevoice/issues/new/choose)
- 🤝 [Contributing guide](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md)
- 🔒 [Security policy](SECURITY.md). Report vulnerabilities privately; never in a public issue.

## More from TraceForge Lab

| Project | What it does |
| --- | --- |
| [**ProofGate**](https://github.com/traceforge-lab/proof-gate) | Stops Claude Code from claiming tests pass or a bug is fixed unless a check ran after the last edit and succeeded. |
| [**VerifyStamp**](https://github.com/traceforge-lab/verify-stamp) | Shows which verification results still apply to the code in your Git worktree, and marks the rest stale. |
| [**SourceLedger**](https://github.com/traceforge-lab/source-ledger) | Keeps each claim tied to its source file, page and excerpt, and lists the claims to review when a source changes. |
| [**ThreadRelay**](https://github.com/traceforge-lab/threadrelay) | Recover past project decisions in Claude Code from the conversations you choose, with sources. Local-only. |
| [**KeyboardRoutes**](https://github.com/traceforge-lab/keyboard-routes) | Replays keyboard-only routes through menus, dialogs and forms, and keeps the focus trail that reproduces each regression. |

→ [All TraceForge Lab projects](https://github.com/traceforge-lab)

## License

Released under the [MIT](LICENSE) license. Model weights and speech engines have their own licenses.

---

<p align="center"><sub>Maintained by <a href="https://github.com/traceforge-lab">TraceForge Lab</a> · LumeVoice</sub></p>
<!-- traceforge:footer:end -->
