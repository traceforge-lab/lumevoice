# Local wake phrase on ESP32-S3

The reference firmware can listen for a short name you enroll, such as **Pisco**. It extracts acoustic features on the ESP32 and compares them with three local examples. The name and audio heard in standby are not sent to the gateway. Audio captured after a match and confirmation tone is sent over the existing TLS connection.

## Enroll

1. Complete the [ESP32-S3 setup](esp32-s3.md) and verify push-to-talk.
2. Open the serial monitor at 115200 baud with a newline ending. Enter `wake learn`.
3. Hold the button, say **Pisco**, and release. Repeat until the console confirms that it captured three examples. Say the name by itself and use your normal speaking voice.
4. Enter `wake test` and do the checks below. Then enter `wake on` for normal use. Say **Pisco**, pause, wait for the tone, and give your request. If no request follows within four seconds, the device returns to standby.

The wake phrase is disabled before enrollment. The button still starts a manual request outside enrollment. A USB serial command changes the wake configuration:

| Command | Effect |
| --- | --- |
| `wake learn` | Pause wake listening and start three local enrollment recordings. |
| `wake test` | Listen for the enrolled phrase, print scores, and play a tone for a match. The gateway receives no audio, even if the button is pressed. |
| `wake on` | Start wake listening using the stored examples. |
| `wake off` | Stop wake listening or cancel enrollment. |
| `wake status` | Show the mode, enrollment, threshold, and matched and ignored clips. |
| `wake threshold 0.48` | Change the matching threshold and save it for the next boot. Use a decimal point. |
| `wake barge on` / `wake barge off` | Enable or disable listening for the wake phrase during replies with [local echo cancellation](esp32-s3.md#interrupt-by-voice). Requires `wake on` to take effect. |
| `wake clear` | Stop listening and delete the stored templates. |

## Verify on your board

This is a personalized acoustic detector. Another person, distance from the microphone, background noise, and similar-sounding words can change its accuracy. In `wake test`, try the name ten times from where you normally sit. Then try unrelated phrases and similar words such as “risco” or “pista”. Matches produce a tone. After adjusting the threshold, check both types of phrases again. Enter `wake status` to see the counts for clips that reached the classifier. Silence and clips rejected before scoring do not count. Before entering live mode, you can keep the gateway stopped throughout this test.

The conservative default threshold is `0.52`. Lower the threshold if similar words trigger it. If your usual pronunciation gets missed, re-enroll with a consistent voice first. You can also enroll a longer phrase, such as “Olá Pisco”. Entering test mode turns off automatic wake listening at the next boot until you run `wake on` again. The detector does not authenticate speakers.

After switching to `wake on`, check that the name by itself produces one tone and no server request. After the tone, a request such as **Set a timer for 30 seconds** should produce one gateway request.
