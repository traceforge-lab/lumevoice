# Local voice setup

The browser records a short clip, Whisper transcribes it, and LumeVoice either handles a built-in command or passes the text to Ollama. Piper produces spoken replies. All four services can run on the same computer.

## Install and download

1. Install Node.js 22 or later, [FFmpeg](https://ffmpeg.org/download.html), [Ollama](https://ollama.com/download), and Python 3.10 or later. Keep FFmpeg and Ollama on PATH.
2. Obtain [whisper.cpp](https://github.com/ggml-org/whisper.cpp) with `whisper-server` and a [multilingual model](https://github.com/ggml-org/whisper.cpp/blob/master/models/README.md), such as `ggml-base.bin`. Use the `.exe` on Windows.
3. Run `ollama pull qwen3.5:4b`, or choose another local model. Confirm that it appears in `ollama list`.
4. Run `python -m venv .venv` from the repository root. Use `.venv/bin/python` on Linux and macOS or `..venvScriptspython.exe` on Windows for the commands below.

```sh
.venv/bin/python -m pip install "piper-tts[http]==1.8.0"
.venv/bin/python -m piper.download_voices en_US-lessac-medium --data-dir models/voices
```

For European Portuguese, download the ONNX file and the JSON configuration from the [Piper Tugão voice directory](https://huggingface.co/rhasspy/piper-voices/tree/main/pt/pt_PT/tug%C3%A3o/medium). Save them under `models/voices` as `pt_PT-tugao-medium.onnx` and `pt_PT-tugao-medium.onnx.json`. Set `LUME_PIPER_VOICES` to `{"pt":"pt_PT-tugao-medium"}`. Other languages can be mapped to installed voices the same way. Languages without a mapping use Piper's default voice.

## Run the stack

The launcher starts Whisper, Piper, an isolated Ollama server with cloud features disabled, and LumeVoice. It checks that your model is already installed. Press Ctrl+C to stop the stack.

PowerShell:

```powershell
$env:LUME_WHISPER_BIN = 'C:\path\to\whisper-server.exe'
$env:LUME_WHISPER_MODEL = 'C:\path\to\ggml-base.bin'
$env:LUME_PYTHON = '.\.venv\Scripts\python.exe'
$env:LUME_MODEL = 'qwen3.5:4b'
# Optional European Portuguese voice
$env:LUME_PIPER_VOICES = '{"pt":"pt_PT-tugao-medium"}'
npm.cmd run start:voice
```

Bash:

```sh
export LUME_WHISPER_BIN=/path/to/whisper-server
export LUME_WHISPER_MODEL=/path/to/ggml-base.bin
export LUME_PYTHON=.venv/bin/python
export LUME_MODEL=qwen3.5:4b
npm run start:voice
```

Open [127.0.0.1:8787](http://127.0.0.1:8787), choose a language, and enable **Read replies aloud**. Press **Record**, allow microphone access, and speak. Press **Stop recording**, review the transcript, and send it. The clip stops automatically after 15 seconds. **Send recordings automatically** skips transcript review when enabled.

Model size and latency depend on your computer. Whisper tiny or base is a reasonable starting point for a CPU. The browser can use an installed system voice if Piper is not configured.

## Run services yourself

Use `npm start` with the variables below if you already run the engines. Keep them on loopback and enable [Ollama local-only mode](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features).

| Variable | Purpose |
| --- | --- |
| `LUME_PORT` | Browser port, default 8787 |
| `LUME_MODEL` | Exact installed Ollama model. Omit to use built-in commands alone. |
| `LUME_OLLAMA_PORT` | Local port. Defaults to 11434 with `npm start` or 11435 with the launcher. |
| `LUME_WHISPER_PORT` | whisper.cpp port. Launcher default 8080. |
| `LUME_PIPER_PORT` | Piper HTTP port. Launcher default 5000. |
| `LUME_PIPER_VOICES` | JSON object mapping languages to installed Piper voice names. |
| `LUME_PIPER_DATA` | Launcher voice directory, default `models/voices`. |
| `LUME_PIPER_VOICE` | Default launcher voice, `en_US-lessac-medium`. |

To troubleshoot, check the Piper server's `/info` endpoint and run `ollama list`. For device connectivity, follow the [ESP32 guide](esp32-s3.md).
