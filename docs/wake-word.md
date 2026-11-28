# Local wake phrase on ESP32-S3

The reference firmware can listen for a short name you enroll, such as **Pisco**. It extracts acoustic features on the ESP32 and compares them with three local examples. The name and audio heard in standby are not sent to the gateway. Audio captured after a match and confirmation tone is sent over the existing TLS connection.

## Enroll

1. Complete the [ESP32-S3 setup](esp32-s3.md) and verify push-to-talk.
2. Open the serial monitor at 115200 baud with a newline ending. Enter `wake learn`.
3. Hold the button, say **Pisco**, and release. Repeat until the console confirms that it captured three examples. Say the name by itself and use your normal speaking voice.
4. Enter `wake on`. Say **Pisco**, pause, wait for the tone, and then say your request. If no request follows within four seconds, the device returns to standby.

The wake phrase is disabled before enrollment. The button still starts a manual request outside enrollment. A USB serial command changes the wake configuration:

| Command | Effect |
| --- | --- |
| `wake learn` | Pause wake listening and start three local enrollment recordings. |
| `wake on` | Start wake listening using the stored examples. |
| `wake off` | Stop wake listening or cancel enrollment. |
| `wake status` | Show listening, enrollment, and storage state. |
| `wake clear` | Stop listening and delete the stored templates. |

## Verify on your board

This is a personalized acoustic detector. Another person, distance from the microphone, background noise, and similar-sounding words can change its accuracy. The name by itself should produce one tone and no server request. Saying unrelated phrases should produce no tone and no request. After a tone, a request such as **Set a timer for 30 seconds** should produce one gateway request. Repeat these tests with background speech.

The serial monitor shows the distance of each scored clip. The conservative default threshold is `0.52`. Use a lower `LUME_WAKE_MAX_DISTANCE` in `device_config.h` and recompile if similar words trigger it. If your usual pronunciation gets missed, re-enroll with a consistent voice first. A longer phrase, such as “Olá Pisco”, can also be enrolled. This version uses a pause between the name and the command. It does not perform speaker authentication.
