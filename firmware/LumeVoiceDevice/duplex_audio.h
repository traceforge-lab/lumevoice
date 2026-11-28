#pragma once

#include <ESP_I2S.h>
#include <atomic>
#include <esp_aec.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/stream_buffer.h>
#include "duplex_keyword.h"

class DuplexAudio {
 public:
  bool begin(I2SClass &i2s, const wake::Signature (&examples)[wake::kExamples],
             float threshold, int32_t gain);
  size_t enqueue(const uint8_t *bytes, size_t size);
  void finish() { inputEnded_ = true; }
  bool running() const { return queue_ != nullptr; }
  bool done() const { return done_; }
  bool detected() const { return detected_; }
  bool failed() const { return failed_; }
  void stop();

 private:
  static void task(void *self);
  void run();
  void release();

  I2SClass *i2s_ = nullptr;
  const wake::Signature (*examples_)[wake::kExamples] = nullptr;
  aec_handle_t *aec_ = nullptr;
  int16_t *samples_ = nullptr;
  int16_t *clip_ = nullptr;
  int32_t *stereo_ = nullptr;
  StreamBufferHandle_t queue_ = nullptr;
  SemaphoreHandle_t exited_ = nullptr;
  size_t frame_ = 0;
  float threshold_ = 0;
  int32_t gain_ = 0;
  std::atomic<bool> stop_{false}, inputEnded_{false}, done_{false}, detected_{false}, failed_{false};
};
