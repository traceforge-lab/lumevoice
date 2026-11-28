# LumeVoice

LumeVoice is a self-hosted voice assistant for desktops and future connected devices. It runs with local speech and language models, keeps chat history in the browser tab, and has no API keys or subscriptions. You can try its text commands with Node.js alone.

## At a glance

| Capability | Current scope |
|---|---|
| Local commands | Browser timer and time queries |
| Conversation | Optional local Ollama model |
| Speech input | Optional local Whisper server |
| Playback | Browser-reported local system voice |
| Connected devices | Future work |

```mermaid
flowchart LR
 A[Browser] --> B[LumeVoice local service]
 B --> C[Built-in commands]
 B --> D[Optional Ollama]
 B --> E[Optional Whisper]
```

**Privacy boundary:** keep services on loopback and enable Ollama local-only mode. No latency or recognition-accuracy benchmark is documented here.

## Get started

Use Node.js 22 or later. From this directory, run:

```sh
npm start
```

Open [127.0.0.1:8787](http://127.0.0.1:8787) and type **set a timer for 30 seconds** or **what time is it?** The timer runs in the open tab and resets when the tab closes. Keep this service bound to loopback.

## Enable local conversation

Install [Ollama](https://ollama.com/download) and download a local model of your choice. The examples use `qwen3.5:4b`. Run Ollama in [local-only mode](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features) with `OLLAMA_NO_CLOUD=1`. Confirm that the model appears in `ollama list`.

PowerShell:

```powershell
$env:LUME_MODEL = 'qwen3.5:4b'
npm.cmd start
```

Bash:

```sh
LUME_MODEL=qwen3.5:4b npm start
```

LumeVoice calls Ollama on port 11434. Set `LUME_OLLAMA_PORT` if your local Ollama server uses another port. Conversation depends on the computer's memory and the chosen model. Model downloads need internet access. Inference can run offline once the models are installed.

## Enable speech input and playback

1. Install [FFmpeg](https://ffmpeg.org/download.html) and put it on PATH. Build or install [whisper.cpp](https://github.com/ggml-org/whisper.cpp) with its server and download a multilingual model, such as `ggml-base.bin`.
2. Start the server with `whisper-server -m models/ggml-base.bin --host 127.0.0.1 --port 8080`.
3. Start LumeVoice with `LUME_WHISPER_PORT=8080` in its environment. In PowerShell, use `$env:LUME_WHISPER_PORT = '8080'` before `npm.cmd start`.
4. Choose your language, press **Record**, speak, and stop. Review the transcript before sending it.
5. Enable **Read replies aloud** to use a matching system voice that the browser identifies as local. Install a voice for your chosen language if playback is unavailable.

Recordings are capped at 15 seconds in the browser. The server converts the recording in memory and forwards it to Whisper on the same computer. Recordings and conversations are not written to disk by LumeVoice. Closing or clearing the tab discards its chat history.

## Build on it

The browser and other local clients can use this versioned interface:

| Endpoint | Contract |
| --- | --- |
| `GET /api/status` | Returns `protocol`, `conversation` and `microphone`. |
| `POST /api/chat` | Send JSON with `message` and optional `history` of up to eight previous messages with `role` and `content`. Receives `reply` and `source`. |
| `POST /api/transcribe?language=en` | Send a WebM, Ogg, MP4 or WAV recording with its audio content type. Receives `text`. |

A local timer command also returns a structured action, such as `{"type":"timer","seconds":30}`. Only the built-in command parser issues actions. Model responses are displayed and can be read aloud.

The first release uses short, manually started recordings. It currently supplies a browser client. ESP32 transport, wake words, streaming speech and automatic turn-taking are future work.

## Test

```sh
npm test
```

MIT licensed. Speech engines and model weights have their own licenses.
