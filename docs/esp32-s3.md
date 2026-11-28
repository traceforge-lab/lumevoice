# ESP32-S3 reference device

The reference sketch records up to six seconds from an I²S microphone while a button is held. It sends the clip to the LumeVoice gateway on the local network and plays the reply through an I²S amplifier. Timer actions run on the device. The sketch compiles with Arduino-ESP32 4.0.0. Physical audio and network bring-up still need to be tested on the board.

## Reference parts

- ESP32-S3 DevKit with octal PSRAM, such as an N16R8 board.
- INMP441 I²S microphone, MAX98357A I²S amplifier breakout, and suitable speaker.
- Momentary button and optional recording LED with a series resistor.

Use a common ground. Power the INMP441 at 3.3 V. Confirm the amplifier module's supply and speaker connections in the [breakout guide](https://www.adafruit.com/product/3006) before applying power. A bridged speaker connects across the two output terminals. Start at a low listening level.

| ESP32-S3 | Connection |
| --- | --- |
| GPIO14 | Microphone SCK and amplifier BCLK |
| GPIO15 | Microphone WS and amplifier LRCLK |
| GPIO16 | Microphone SD |
| GPIO17 | Amplifier DIN |
| GPIO2 | Button to ground |
| GPIO4 | Optional recording LED through a resistor |
| GND | Common ground and microphone left-channel select |

Check GPIO availability for your board. Pin assignments are in the [configuration example](../firmware/LumeVoiceDevice/device_config.example.h).

## Start the device gateway

Follow the [local voice setup](local-voice.md). Choose the computer's LAN address and create a certificate for that address.

```sh
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -keyout lume-key.pem -out lume-cert.pem -subj "/CN=192.168.1.10" -addext "subjectAltName=IP:192.168.1.10"
openssl rand -hex 32
```

On Git Bash, set `MSYS2_ARG_CONV_EXCL='*'` for the OpenSSL command if it rewrites the subject. Keep the private key and token local. Use the public certificate as the board's trust anchor.

Set these environment variables before starting LumeVoice:

| Variable | Value |
| --- | --- |
| `LUME_DEVICE_HOST` | The computer's specific LAN IP, such as `192.168.1.10` |
| `LUME_DEVICE_PORT` | Optional port, default `8788` |
| `LUME_DEVICE_CERT` | Path to `lume-cert.pem` |
| `LUME_DEVICE_KEY` | Path to `lume-key.pem` |
| `LUME_DEVICE_TOKEN` | The generated 64-character hex token |

Keep the gateway on a trusted LAN and allow inbound access from the board. Model services and the browser console stay on loopback. Use one token for one trusted device.

## Build and flash

1. Copy `firmware/LumeVoiceDevice/device_config.example.h` to `firmware/LumeVoiceDevice/device_config.h`. Set Wi-Fi, the gateway URL, token, language, and public certificate. Set `NTP_SERVER` to a reachable time server. A LAN NTP server lets the board validate TLS without internet access.
2. In Arduino IDE, install **esp32 by Espressif 4.0.0**, select **ESP32S3 Dev Module**, and enable **OPI PSRAM** and USB CDC on boot. Match the board's flash size.
3. Compile and upload. This CLI board string is for N16R8.

```sh
arduino-cli compile --fqbn "esp32:esp32:esp32s3:FlashSize=16M,PSRAM=opi,CDCOnBoot=cdc" firmware/LumeVoiceDevice
```

Open the serial monitor at 115200 baud. Hold the button and say **Set a timer for 30 seconds**, then release. Check the recording LED, reply playback, and timer tone. If the device waits for network time, check NTP. For a gateway error, check the IP, the certificate, the token, and the model services.

Once push-to-talk works, follow the [wake phrase guide](wake-word.md) to activate the device by name.

## Interrupt a spoken reply

Press the button briefly after the recording has uploaded. With a 0.4 gateway, the device can interrupt the turn while waiting for the first audio or while listening to a reply. It closes the stream and prints `Reply stopped` on the serial console. Release the button before starting another request. A timer already accepted by the device keeps running.

With an older gateway, the device falls back to the buffered API, where interruption is available during playback. The microphone stays paused throughout the reply.

This interaction was inspired by the [Xiaozhi ESP32 button and conversation states](https://github.com/78/xiaozhi-esp32/blob/main/main/application.cc).
