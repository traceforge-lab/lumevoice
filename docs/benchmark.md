# Device turn benchmark

The benchmark reports the time from sending a WAV request to receiving HTTP headers, the first audio bytes, and the end of the response. This measures the device gateway path, including local transcription, generation, and synthesis. It does not measure when sound becomes audible on the ESP32.

Configure an HTTPS device gateway and set `LUME_DEVICE_TOKEN` in the shell. Use the same recording and gateway certificate for both modes. For example, record yourself asking for a short story in several sentences.

```sh
node scripts/benchmark-turn.mjs https://192.168.1.10:8788 story.wav lume-cert.pem v1 en
node scripts/benchmark-turn.mjs https://192.168.1.10:8788 story.wav lume-cert.pem v2 en
```

`firstAudioMs` ignores control frames such as timer actions. `totalMs` includes the full synthesized response. Different sentence boundaries, model output lengths, and audio durations can affect the result. Warm the models, alternate run order, and record multiple runs. Use a fresh gateway conversation between trials or explicitly record that history was reused.

## Development measurement

On one Windows development machine, using loopback TLS, Whisper tiny, Ollama `qwen3.5:4b`, and Piper `en_US-lessac-medium`, the same English recording was submitted to fresh gateway sessions with warm engines. The recording asked for a short story. The order was v1, v2, v2, v1.

| Gateway | Time to first audio |
| --- | --- |
| v1, buffered | 12,695 ms and 11,949 ms |
| v2, progressive | 3,156 ms and 3,677 ms |

These are smoke-test results from two trials per mode. The model generated different reply lengths. The results compare the two LumeVoice protocols on this machine and exclude playback on the physical ESP32.

## Comparing with another assistant

Use the same device, audio samples, local model resources, and network conditions for both projects. Report the median and 95th percentile for time to first audible sample. Track false wake activations per hour and missed wake phrases separately. Measure interruption delay on the device, compare recognition accuracy for the same speakers, and record the steps required to provision each device. LumeVoice and Xiaozhi have different audio transports and no controlled head-to-head results are available in this repository.
