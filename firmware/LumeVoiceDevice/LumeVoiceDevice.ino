#include <Arduino.h>
#include <ESP_I2S.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <Preferences.h>
#include <esp_heap_caps.h>
#include <time.h>
#include <cstdlib>
#include <cstring>
#include "wake_word.h"
#include "wake_session.h"
#include "reply_control.h"
#include "duplex_audio.h"

#if __has_include("device_config.h")
#include "device_config.h"
#else
#include "device_config.example.h"
#endif

#ifndef LUME_WAKE_MAX_DISTANCE
#define LUME_WAKE_MAX_DISTANCE wake::kDefaultMaxDistance
#endif

namespace {
enum class Playback { complete, interrupted, voice, failed };
constexpr uint32_t sampleRate = 16000;
constexpr size_t headerBytes = 44;
constexpr size_t maxSamples = 6 * sampleRate;
constexpr size_t framesPerBlock = 256;
constexpr int32_t outputScale = 8192;
constexpr int32_t timerVolume = 1 << 24;
I2SClass i2s;
DuplexAudio duplex;
uint8_t *recording;
uint32_t timerDue;
bool timerActive;
bool audioRunning;
bool consumeReplyButton;
bool bargeIn;
bool triedDuplex;
wake::Mode wakeMode;
wake::LeadIn leadIn;
uint32_t wakeMatches;
uint32_t wakeRejections;
float wakeThreshold = LUME_WAKE_MAX_DISTANCE;
bool trained;
bool learning;
size_t learningCount;
size_t quietAfterLongSpeech;
bool waitingForQuiet;
float wakeNoise = 45;
constexpr uint32_t wakeFormat = 1;
struct WakeProfile {
  uint32_t format;
  wake::Signature examples[wake::kExamples];
};
WakeProfile profile;
WakeProfile pendingProfile;

bool startAudio() {
  if (audioRunning) return true;
  i2s.setPins(I2S_BCLK_PIN, I2S_WS_PIN, AMP_DATA_PIN, MIC_DATA_PIN);
  i2s.setTimeout(300);
  audioRunning = i2s.begin(I2S_MODE_STD, sampleRate, I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_STEREO);
  return audioRunning;
}

void stopAudio() {
  leadIn.reset();
  if (!audioRunning) return;
  i2s.end();
  audioRunning = false;
}

void put32(uint8_t *target, uint32_t value) {
  for (int i = 0; i < 4; ++i) target[i] = static_cast<uint8_t>(value >> (8 * i));
}

uint32_t get32(const uint8_t *source) {
  return uint32_t(source[0]) | (uint32_t(source[1]) << 8) |
         (uint32_t(source[2]) << 16) | (uint32_t(source[3]) << 24);
}

size_t packWav(size_t samples) {
  const uint8_t header[headerBytes] = {
    'R','I','F','F',0,0,0,0,'W','A','V','E','f','m','t',' ',16,0,0,0,1,0,1,0,
    0x80,0x3e,0,0,0,0x7d,0,0,2,0,16,0,'d','a','t','a',0,0,0,0
  };
  memcpy(recording, header, headerBytes);
  put32(recording + 4, 36 + samples * 2);
  put32(recording + 40, samples * 2);
  return headerBytes + samples * 2;
}

size_t capture() {
  stopAudio();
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
  stopAudio();
  if (samples < sampleRate / 5) return 0;
  return packWav(samples);
}

bool replyInterrupted(ReplyControl &control) {
  return control.interrupted(digitalRead(BUTTON_PIN) == LOW, millis());
}

Playback checkReply(ReplyControl &control) {
  if (replyInterrupted(control)) return Playback::interrupted;
  if (duplex.running()) {
    if (duplex.detected()) return Playback::voice;
    if (duplex.failed()) return Playback::failed;
  }
  return Playback::complete;
}

Playback readReply(NetworkClient &stream, uint8_t *output, size_t count, ReplyControl &control, uint32_t stallTimeout) {
  uint32_t lastData = millis();
  while (count) {
    const Playback state = checkReply(control);
    if (state != Playback::complete) return state;
    const int available = stream.available();
    if (available > 0) {
      const int received = stream.read(output, std::min(count, size_t(available)));
      if (received > 0) {
        output += received;
        count -= received;
        lastData = millis();
        continue;
      }
    } else if (!stream.connected()) {
      return Playback::failed;
    }
    if (millis() - lastData >= stallTimeout) return Playback::failed;
    delay(2);
  }
  return Playback::complete;
}

Playback playPcm(NetworkClient &stream, uint32_t remaining, ReplyControl &control) {
  if (!startAudio()) return Playback::failed;
  if (!triedDuplex && wake::duplexEnabled(wakeMode, trained, bargeIn)) {
    triedDuplex = true;
    if (!duplex.begin(i2s, profile.examples, wakeThreshold, outputScale)) {
      Serial.println("Echo canceller unavailable; button interruption remains active.");
    }
  }
  int16_t pcm[framesPerBlock];
  int32_t stereo[framesPerBlock * 2];
  while (remaining) {
    const size_t block = min<size_t>(remaining, sizeof(pcm));
    const Playback result = readReply(stream, reinterpret_cast<uint8_t *>(pcm), block, control, 5000);
    if (result != Playback::complete) return result;
    if (duplex.running()) {
      const auto *bytes = reinterpret_cast<const uint8_t *>(pcm);
      size_t written = 0;
      while (written < block) {
        const Playback state = checkReply(control);
        if (state != Playback::complete) return state;
        written += duplex.enqueue(bytes + written, block - written);
      }
    } else {
      for (size_t i = 0; i < block / 2; ++i) {
        stereo[i * 2] = stereo[i * 2 + 1] = int32_t(pcm[i]) * outputScale;
      }
      if (i2s.write(stereo, block * 4) != block * 4) return Playback::failed;
    }
    remaining -= block;
  }
  return Playback::complete;
}

Playback finishPlayback(Playback result, ReplyControl &control) {
  if (duplex.running()) {
    if (result == Playback::complete) {
      duplex.finish();
      while (!duplex.done() && result == Playback::complete) {
        result = checkReply(control);
        delay(2);
      }
      if (result == Playback::complete) result = checkReply(control);
    }
    duplex.stop();
  } else if (result == Playback::complete && audioRunning) {
    const uint32_t finish = millis();
    while (millis() - finish < 100) {
      if (replyInterrupted(control)) {
        result = Playback::interrupted;
        break;
      }
      delay(2);
    }
  }
  stopAudio();
  return result;
}

Playback playWav(HTTPClient &http) {
  const int size = http.getSize();
  if (size <= int(headerBytes) || size > 1'440'044) return Playback::failed;
  auto &stream = http.getStream();
  ReplyControl control;
  uint8_t wav[headerBytes];
  const Playback result = readReply(stream, wav, sizeof(wav), control, 5000);
  if (result != Playback::complete) return result;
  const uint32_t bytes = get32(wav + 40);
  if (memcmp(wav, "RIFF", 4) || memcmp(wav + 8, "WAVEfmt ", 8) ||
      get32(wav + 16) != 16 || get32(wav + 20) != 0x00010001 ||
      get32(wav + 24) != sampleRate || wav[34] != 16 || wav[35] ||
      memcmp(wav + 36, "data", 4) || bytes % 2 || bytes != uint32_t(size - headerBytes)) return Playback::failed;
  return finishPlayback(playPcm(stream, bytes, control), control);
}

void setTimer(uint32_t seconds) {
  if (seconds >= 1 && seconds <= 7200) {
    timerDue = millis() + seconds * 1000;
    timerActive = true;
  }
}

Playback playStream(HTTPClient &http) {
  if (http.header("Content-Type") != "application/vnd.lumevoice.audio") return Playback::failed;
  auto &stream = http.getStream();
  ReplyControl control;
  Playback result;
  uint32_t budget = 1'440'000;
  bool timerReceived = false;
  for (;;) {
    uint8_t header[5];
    result = readReply(stream, header, sizeof(header), control, 90000);
    if (result != Playback::complete) break;
    const uint32_t bytes = get32(header + 1);
    if (header[0] == 0 && bytes == 0 && budget < 1'440'000) break;
    if (header[0] == 2 && bytes == 4 && !timerReceived) {
      uint8_t payload[4];
      result = readReply(stream, payload, sizeof(payload), control, 5000);
      if (result != Playback::complete) break;
      setTimer(get32(payload));
      timerReceived = true;
      continue;
    }
    if (header[0] != 1 || bytes == 0 || bytes % 2 || bytes > budget) {
      result = Playback::failed;
      break;
    }
    result = playPcm(stream, bytes, control);
    if (result != Playback::complete) break;
    budget -= bytes;
  }
  return finishPlayback(result, control);
}

void playTone(uint32_t blocks) {
  stopAudio();
  if (!startAudio()) return;
  int32_t block[framesPerBlock * 2];
  for (size_t frame = 0; frame < framesPerBlock; ++frame) {
    block[frame * 2] = block[frame * 2 + 1] = (frame % 16 < 8) ? timerVolume : -timerVolume;
  }
  for (uint32_t n = 0; n < blocks; ++n) i2s.write(block, sizeof(block));
  delay(100);
  stopAudio();
}

int postTurn(HTTPClient &http, WiFiClientSecure &client, size_t size, const char *version) {
  const String url = String(GATEWAY_URL) + version + "/turn?language=" + LANGUAGE;
  if (!http.begin(client, url)) return -1;
  http.setConnectTimeout(5000);
  http.setTimeout(60000);
  http.useHTTP10(true);
  const char *headers[] = {"Content-Type", "X-Lume-Timer-Seconds"};
  http.collectHeaders(headers, 2);
  http.addHeader("Authorization", String("Bearer ") + DEVICE_TOKEN);
  http.addHeader("Content-Type", "audio/wav");
  return http.POST(recording, size);
}

Playback exchangeTurn(size_t size) {
  if (!wake::canSend(wakeMode)) {
    Serial.println("Wake test mode: audio was not sent.");
    return Playback::failed;
  }
  if (!WiFi.isConnected() || time(nullptr) < 1'700'000'000) {
    Serial.println("Waiting for Wi-Fi and network time.");
    return Playback::failed;
  }
  WiFiClientSecure client;
  client.setCACert(GATEWAY_CA);
  HTTPClient http;
  triedDuplex = false;
  bool streaming = true;
  int result = postTurn(http, client, size, "/v2");
  if (result == HTTP_CODE_NOT_FOUND) {
    http.end();
    streaming = false;
    result = postTurn(http, client, size, "/v1");
  }
  Playback outcome = Playback::failed;
  if (result == HTTP_CODE_OK) {
    if (!streaming) setTimer(http.header("X-Lume-Timer-Seconds").toInt());
    outcome = streaming ? playStream(http) : playWav(http);
    if (outcome == Playback::interrupted) {
      consumeReplyButton = true;
      Serial.println("Reply stopped. Release the button before recording again.");
    } else if (outcome == Playback::failed) {
      Serial.println("Playback failed.");
    }
  } else {
    Serial.printf("Gateway request failed (%d).\n", result);
  }
  http.end();
  client.stop();
  return outcome;
}

bool readWakeFrame(int16_t *frame) {
  int32_t stereo[wake::kFrameSamples * 2];
  if (i2s.readBytes(reinterpret_cast<char *>(stereo), sizeof(stereo)) != sizeof(stereo)) {
    stopAudio();
    return false;
  }
  for (size_t i = 0; i < wake::kFrameSamples; ++i) frame[i] = static_cast<int16_t>(stereo[i * 2] >> 16);
  return true;
}

// Keep a short lead-in before the first active frame so soft initial sounds
// survive the level threshold. The name and command use separate recordings.
size_t collectSpeech(uint32_t waitMs, size_t maxFrames, size_t quietFrames, bool listeningForName) {
  if (!startAudio()) return 0;
  int16_t frame[wake::kFrameSamples];
  auto *output = reinterpret_cast<int16_t *>(recording + headerBytes);
  const uint32_t start = millis();
  size_t frames = 0, quiet = 0, activeFrames = 0;
  do {
    if (digitalRead(BUTTON_PIN) == LOW || !readWakeFrame(frame)) return 0;
    const float level = wake::rms(frame);
    const bool active = level >= std::max(65.0f, wakeNoise * 2.8f);
    if (active) ++activeFrames;
    if (!frames && !active) {
      leadIn.push(frame);
      wakeNoise = 0.97f * wakeNoise + 0.03f * level;
      continue;
    }
    if (!frames) frames = leadIn.take(output);
    std::copy_n(frame, wake::kFrameSamples, output + frames * wake::kFrameSamples);
    ++frames;
    quiet = active ? 0 : quiet + 1;
    if (quiet >= quietFrames) return activeFrames >= 4 ? (frames - quiet) * wake::kFrameSamples : 0;
    if (frames == maxFrames) {
      // Reject a long phrase instead of testing just its first word.
      if (listeningForName) {
        waitingForQuiet = true;
        quietAfterLongSpeech = 0;
        return 0;
      }
      return frames * wake::kFrameSamples;
    }
  } while (frames || millis() - start < waitMs);
  return 0;
}

void listenForName() {
  if (waitingForQuiet) {
    int16_t frame[wake::kFrameSamples];
    if (startAudio() && readWakeFrame(frame)) {
      quietAfterLongSpeech = wake::rms(frame) < std::max(65.0f, wakeNoise * 2.8f) ? quietAfterLongSpeech + 1 : 0;
      if (quietAfterLongSpeech >= 12) waitingForQuiet = false;
    }
    return;
  }
  const size_t samples = collectSpeech(0, wake::kMaxFrames + wake::kLeadInFrames + 12, 12, true);
  if (!samples) return;
  wake::Signature candidate;
  auto *pcm = reinterpret_cast<int16_t *>(recording + headerBytes);
  if (!wake::makeSignature(pcm, samples, candidate)) return;
  const float score = wake::matchScore(candidate, profile.examples);
  if (!(score <= wakeThreshold)) {
    ++wakeRejections;
    if (wakeMode == wake::Mode::test) Serial.printf("Ignored (distance %.2f, threshold %.2f).\n", score, wakeThreshold);
    return;
  }
  ++wakeMatches;
  if (wakeMode == wake::Mode::test) {
    Serial.printf("Wake matched (distance %.2f). No audio sent.\n", score);
    playTone(5);
    return;
  }
  sendTurn(captureWakeRequest());
}

size_t captureWakeRequest() {
  Serial.println("Wake detected. Speak after the tone.");
  playTone(5);
  digitalWrite(RECORD_LED_PIN, HIGH);
  const size_t command = collectSpeech(4000, maxSamples / wake::kFrameSamples, 32, false);
  digitalWrite(RECORD_LED_PIN, LOW);
  stopAudio();
  return command ? packWav(command) : 0;
}

void sendTurn(size_t size) {
  while (size && exchangeTurn(size) == Playback::voice) {
    Serial.println("Wake phrase interrupted the reply.");
    ++wakeMatches;
    size = captureWakeRequest();
  }
}

void readProfile() {
  Preferences prefs;
  if (!prefs.begin("lume-wake", true)) return;
  trained = prefs.getBytes("profile", &profile, sizeof(profile)) == sizeof(profile) && profile.format == wakeFormat;
  wakeMode = trained && prefs.getBool("enabled", false) ? wake::Mode::live : wake::Mode::off;
  bargeIn = prefs.getBool("barge", false);
  const float savedThreshold = prefs.getFloat("threshold", LUME_WAKE_MAX_DISTANCE);
  if (savedThreshold >= 0.15f && savedThreshold <= 1.50f) wakeThreshold = savedThreshold;
  prefs.end();
}

void setBargeIn(bool enabled) {
  Preferences prefs;
  bool saved = false;
  if (prefs.begin("lume-wake", false)) {
    saved = prefs.putBool("barge", enabled) == sizeof(bool);
    prefs.end();
  }
  bargeIn = enabled;
  Serial.printf("Voice interruption %s%s.\n", enabled ? "on" : "off",
                saved ? "" : " (this session only)");
}

void setWake(wake::Mode mode) {
  Preferences prefs;
  bool saved = false;
  if (prefs.begin("lume-wake", false)) {
    saved = prefs.putBool("enabled", mode == wake::Mode::live) == sizeof(bool);
    prefs.end();
  }
  if (!saved) Serial.println("Could not save wake mode for the next boot.");
  wakeMode = mode;
  waitingForQuiet = false;
  stopAudio();
  if (mode == wake::Mode::test) {
    wakeMatches = wakeRejections = 0;
    Serial.println("Wake test mode: speak the name or another phrase. No audio is sent.");
  } else {
    Serial.println(mode == wake::Mode::live ? "Wake listening enabled." : "Wake listening disabled.");
  }
}

void setThreshold(const char *argument) {
  char *end;
  const float value = strtof(argument, &end);
  if (end == argument || *end || !(value >= 0.15f && value <= 1.50f)) {
    Serial.println("Use a number between 0.15 and 1.50, for example: wake threshold 0.48");
    return;
  }
  Preferences prefs;
  bool saved = false;
  if (prefs.begin("lume-wake", false)) {
    saved = prefs.putFloat("threshold", value) == sizeof(float);
    prefs.end();
  }
  wakeThreshold = value;
  Serial.printf("Wake threshold: %.2f%s\n", wakeThreshold, saved ? "" : " (this session only)");
}

void enrollSample() {
  const size_t waveBytes = capture();
  auto *pcm = reinterpret_cast<int16_t *>(recording + headerBytes);
  if (waveBytes <= headerBytes ||
      !wake::makeSignature(pcm, (waveBytes - headerBytes) / 2, pendingProfile.examples[learningCount])) {
    Serial.println("Sample too short, too long or too quiet. Try again.");
    return;
  }
  if (++learningCount < wake::kExamples) {
    Serial.printf("Saved sample %u of %u. Repeat the same name.\n", unsigned(learningCount), unsigned(wake::kExamples));
    return;
  }
  learningCount = 0;
  learning = false;
  pendingProfile.format = wakeFormat;
  Preferences prefs;
  if (!prefs.begin("lume-wake", false)) {
    Serial.println("Could not open wake storage.");
    return;
  }
  const bool saved = prefs.putBytes("profile", &pendingProfile, sizeof(pendingProfile)) == sizeof(pendingProfile);
  prefs.end();
  if (!saved) {
    Serial.println("Could not save wake examples.");
    return;
  }
  profile = pendingProfile;
  trained = true;
  Serial.println("Wake examples saved. Type wake on to start listening.");
}

void serialControls() {
  static char line[24];
  static size_t length;
  static bool overflow;
  while (Serial.available()) {
    const char ch = static_cast<char>(Serial.read());
    if (ch == '\r') continue;
    if (ch != '\n') {
      if (length < sizeof(line) - 1) line[length++] = ch;
      else overflow = true;
      continue;
    }
    line[length] = 0;
    length = 0;
    if (overflow) {
      overflow = false;
      Serial.println("Wake command too long.");
      continue;
    }
    if (strcmp(line, "wake learn") == 0) {
      setWake(wake::Mode::off);
      learning = true;
      learningCount = 0;
      Serial.println("Hold the button, say just the name, and release. Repeat three times.");
    } else if (strcmp(line, "wake on") == 0) {
      if (trained && !learning) setWake(wake::Mode::live);
      else Serial.println("Complete wake learn first.");
    } else if (strcmp(line, "wake test") == 0) {
      if (trained && !learning) setWake(wake::Mode::test);
      else Serial.println("Complete wake learn first.");
    } else if (strcmp(line, "wake off") == 0) {
      learning = false;
      setWake(wake::Mode::off);
    } else if (strcmp(line, "wake barge on") == 0) {
      setBargeIn(true);
    } else if (strcmp(line, "wake barge off") == 0) {
      setBargeIn(false);
    } else if (strcmp(line, "wake clear") == 0) {
      learning = false;
      setWake(wake::Mode::off);
      Preferences prefs;
      if (prefs.begin("lume-wake", false)) {
        const bool removed = !prefs.isKey("profile") || prefs.remove("profile");
        prefs.end();
        if (removed) {
          trained = false;
          profile = {};
          pendingProfile = {};
          Serial.println("Wake examples deleted.");
        } else {
          Serial.println("Could not delete wake examples.");
        }
      } else {
        Serial.println("Could not open wake storage.");
      }
    } else if (strncmp(line, "wake threshold ", 15) == 0) {
      setThreshold(line + 15);
    } else if (strcmp(line, "wake status") == 0) {
      const char *mode = wakeMode == wake::Mode::test ? "test" : wakeMode == wake::Mode::live ? "on" : "off";
      Serial.printf("Wake: %s; examples: %s; enrollment: %s; threshold: %.2f; barge: %s; matched: %lu; ignored: %lu\n",
                    mode, trained ? "saved" : "empty", learning ? "active" : "off",
                    wakeThreshold, bargeIn ? "on" : "off",
                    static_cast<unsigned long>(wakeMatches), static_cast<unsigned long>(wakeRejections));
    } else {
      Serial.println("Commands: wake learn, wake test, wake on, wake off, wake status, wake threshold, wake clear, wake barge on/off");
    }
  }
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
  readProfile();
  Serial.println("Hold the button to record. Release to send.");
  Serial.println("Use wake learn to enroll a local wake phrase.");
}

void loop() {
  if (!recording) { delay(20); return; }
  serialControls();
  if (timerActive && static_cast<int32_t>(millis() - timerDue) >= 0) {
    timerActive = false;
    playTone(12);
  }
  if (consumeReplyButton) {
    if (digitalRead(BUTTON_PIN) == LOW) { delay(20); return; }
    consumeReplyButton = false;
  }
  if (recording && digitalRead(BUTTON_PIN) == LOW) {
    delay(25);
    if (digitalRead(BUTTON_PIN) == LOW) {
      if (learning) enrollSample();
      else if (wake::canSend(wakeMode)) {
        const size_t size = capture();
        while (digitalRead(BUTTON_PIN) == LOW) delay(25);
        if (size) sendTurn(size);
      } else Serial.println("Wake test mode: manual recording is paused.");
      if (!consumeReplyButton) {
        while (digitalRead(BUTTON_PIN) == LOW) delay(25);
      }
    }
  } else if (wakeMode != wake::Mode::off) {
    listenForName();
  }
  if (!audioRunning) delay(20);
}
