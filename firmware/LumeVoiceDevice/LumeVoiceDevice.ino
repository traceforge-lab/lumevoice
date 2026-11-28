#include <Arduino.h>
#include <ESP_I2S.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_heap_caps.h>
#include <time.h>
#include <cstring>

#if __has_include("device_config.h")
#include "device_config.h"
#else
#include "device_config.example.h"
#endif

namespace {
constexpr uint32_t sampleRate = 16000;
constexpr size_t headerBytes = 44;
constexpr size_t maxSamples = 6 * sampleRate;
constexpr size_t framesPerBlock = 256;
constexpr int32_t outputScale = 8192;
constexpr int32_t timerVolume = 1 << 24;
I2SClass i2s;
uint8_t *recording;
uint32_t timerDue;
bool timerActive;

bool startAudio() {
  i2s.setPins(I2S_BCLK_PIN, I2S_WS_PIN, AMP_DATA_PIN, MIC_DATA_PIN);
  i2s.setTimeout(300);
  return i2s.begin(I2S_MODE_STD, sampleRate, I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_STEREO);
}

void put32(uint8_t *target, uint32_t value) {
  for (int i = 0; i < 4; ++i) target[i] = static_cast<uint8_t>(value >> (8 * i));
}

uint32_t get32(const uint8_t *source) {
  return uint32_t(source[0]) | (uint32_t(source[1]) << 8) |
         (uint32_t(source[2]) << 16) | (uint32_t(source[3]) << 24);
}

size_t capture() {
  if (!startAudio()) return 0;
  digitalWrite(RECORD_LED_PIN, HIGH);
  int32_t stereo[framesPerBlock * 2];
  auto *pcm = reinterpret_cast<int16_t *>(recording + headerBytes);
  size_t samples = 0;
  while (digitalRead(BUTTON_PIN) == LOW && samples < maxSamples) {
    const size_t bytes = i2s.readBytes(reinterpret_cast<char *>(stereo), sizeof(stereo));
    const size_t frames = bytes / (2 * sizeof(int32_t));
    if (frames == 0) break;
    for (size_t i = 0; i < frames && samples < maxSamples; ++i) {
      pcm[samples++] = static_cast<int16_t>(stereo[i * 2] >> 16);
    }
  }
  digitalWrite(RECORD_LED_PIN, LOW);
  i2s.end();
  if (samples < sampleRate / 5) return 0;
  const uint8_t header[headerBytes] = {
    'R','I','F','F',0,0,0,0,'W','A','V','E','f','m','t',' ',16,0,0,0,1,0,1,0,
    0x80,0x3e,0,0,0,0x7d,0,0,2,0,16,0,'d','a','t','a',0,0,0,0
  };
  memcpy(recording, header, headerBytes);
  put32(recording + 4, 36 + samples * 2);
  put32(recording + 40, samples * 2);
  return headerBytes + samples * 2;
}

bool play(HTTPClient &http) {
  const int size = http.getSize();
  if (size <= int(headerBytes) || size > 1'440'044) return false;
  auto &stream = http.getStream();
  stream.setTimeout(5000);
  uint8_t wav[headerBytes];
  if (stream.readBytes(wav, sizeof(wav)) != sizeof(wav)) return false;
  const uint32_t bytes = get32(wav + 40);
  if (memcmp(wav, "RIFF", 4) || memcmp(wav + 8, "WAVEfmt ", 8) ||
      get32(wav + 16) != 16 || get32(wav + 20) != 0x00010001 ||
      get32(wav + 24) != sampleRate || wav[34] != 16 || wav[35] ||
      memcmp(wav + 36, "data", 4) || bytes % 2 || bytes != uint32_t(size - headerBytes)) return false;
  if (!startAudio()) return false;
  int16_t pcm[framesPerBlock];
  int32_t stereo[framesPerBlock * 2];
  uint32_t remaining = bytes;
  while (remaining) {
    const size_t block = min<size_t>(remaining, sizeof(pcm));
    if (stream.readBytes(reinterpret_cast<uint8_t *>(pcm), block) != block) break;
    for (size_t i = 0; i < block / 2; ++i) {
      stereo[i * 2] = stereo[i * 2 + 1] = int32_t(pcm[i]) * outputScale;
    }
    if (i2s.write(stereo, block * 4) != block * 4) break;
    remaining -= block;
  }
  delay(100);
  i2s.end();
  return remaining == 0;
}

void ringTimer() {
  if (!startAudio()) return;
  int32_t block[framesPerBlock * 2];
  for (size_t frame = 0; frame < framesPerBlock; ++frame) {
    block[frame * 2] = block[frame * 2 + 1] = (frame % 16 < 8) ? timerVolume : -timerVolume;
  }
  for (int n = 0; n < 12; ++n) i2s.write(block, sizeof(block));
  delay(100);
  i2s.end();
}

void sendTurn(size_t size) {
  if (!WiFi.isConnected() || time(nullptr) < 1'700'000'000) {
    Serial.println("Waiting for Wi-Fi and network time.");
    return;
  }
  WiFiClientSecure client;
  client.setCACert(GATEWAY_CA);
  HTTPClient http;
  http.setConnectTimeout(5000);
  http.setTimeout(60000);
  http.useHTTP10(true);
  if (!http.begin(client, String(GATEWAY_URL) + "/v1/turn?language=" + LANGUAGE)) return;
  const char *headers[] = {"X-Lume-Timer-Seconds"};
  http.collectHeaders(headers, 1);
  http.addHeader("Authorization", String("Bearer ") + DEVICE_TOKEN);
  http.addHeader("Content-Type", "audio/wav");
  const int result = http.POST(recording, size);
  if (result == HTTP_CODE_OK) {
    const long seconds = http.header("X-Lume-Timer-Seconds").toInt();
    if (seconds >= 1 && seconds <= 7200) {
      timerDue = millis() + uint32_t(seconds) * 1000;
      timerActive = true;
    }
    if (!play(http)) Serial.println("Playback failed.");
  } else {
    Serial.printf("Gateway request failed (%d).\n", result);
  }
  http.end();
}
}  // namespace

void setup() {
  Serial.begin(115200);
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  pinMode(RECORD_LED_PIN, OUTPUT);
  digitalWrite(RECORD_LED_PIN, LOW);
  recording = static_cast<uint8_t *>(heap_caps_malloc(headerBytes + maxSamples * 2, MALLOC_CAP_SPIRAM));
  if (!recording) {
    Serial.println("Enable PSRAM before using this sketch.");
    return;
  }
  if (strlen(DEVICE_TOKEN) != 64) {
    Serial.println("Copy device_config.example.h to device_config.h and configure the device.");
    recording = nullptr;
    return;
  }
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  configTime(0, 0, NTP_SERVER);
  Serial.println("Hold the button to record. Release to send.");
}

void loop() {
  if (timerActive && static_cast<int32_t>(millis() - timerDue) >= 0) {
    timerActive = false;
    ringTimer();
  }
  if (recording && digitalRead(BUTTON_PIN) == LOW) {
    delay(25);
    if (digitalRead(BUTTON_PIN) == LOW) {
      const size_t size = capture();
      if (size) sendTurn(size);
      while (digitalRead(BUTTON_PIN) == LOW) delay(25);
    }
  }
  delay(20);
}
