#include "duplex_audio.h"

#include <esp_heap_caps.h>

bool DuplexAudio::begin(I2SClass &i2s, const wake::Signature (&examples)[wake::kExamples],
                        float threshold, int32_t gain) {
  stop_ = inputEnded_ = done_ = detected_ = failed_ = false;
  i2s_ = &i2s;
  examples_ = &examples;
  threshold_ = threshold;
  gain_ = gain;
  aec_ = aec_create(16000, 4, 1, AEC_MODE_FD_LOW_COST);
  const int chunks = aec_ ? aec_get_chunksize(aec_) : 0;
  if (chunks < 16 || chunks > 1024 || chunks % 8) { release(); return false; }
  frame_ = static_cast<size_t>(chunks);
  samples_ = static_cast<int16_t *>(heap_caps_aligned_alloc(16, frame_ * 3 * sizeof(int16_t),
                                                          MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
  stereo_ = static_cast<int32_t *>(heap_caps_malloc(frame_ * 2 * sizeof(int32_t), MALLOC_CAP_8BIT));
  clip_ = static_cast<int16_t *>(heap_caps_malloc(wake::DuplexKeyword::capacity * wake::kFrameSamples *
                                                  sizeof(int16_t), MALLOC_CAP_SPIRAM));
  queue_ = xStreamBufferCreate(8192, 1);
  exited_ = xSemaphoreCreateBinary();
  if (!samples_ || !stereo_ || !clip_ || !queue_ || !exited_ ||
      xTaskCreate(task, "lume-audio", 10240, this, 4, nullptr) != pdPASS) {
    release();
    return false;
  }
  return true;
}

size_t DuplexAudio::enqueue(const uint8_t *bytes, size_t size) {
  return xStreamBufferSend(queue_, bytes, size, pdMS_TO_TICKS(5));
}

void DuplexAudio::task(void *self) {
  auto &duplex = *static_cast<DuplexAudio *>(self);
  duplex.run();
  duplex.done_ = true;
  xSemaphoreGive(duplex.exited_);
  vTaskDelete(nullptr);
}

void DuplexAudio::run() {
  int16_t *mic = samples_;
  int16_t *reference = samples_ + frame_;
  int16_t *clean = samples_ + frame_ * 2;
  const size_t pcmBytes = frame_ * sizeof(int16_t);
  const size_t stereoBytes = frame_ * 2 * sizeof(int32_t);
  int16_t analysis[wake::kFrameSamples];
  size_t fill = 0, emptyFrames = 0, warmup = 0;
  wake::DuplexKeyword keyword(clip_);

  while (!stop_) {
    const size_t received = xStreamBufferReceive(queue_, reference, pcmBytes, 0);
    if (received % sizeof(int16_t)) { failed_ = true; return; }
    if (inputEnded_ && !received) {
      // Drain samples already queued in the I2S DMA buffers.
      if (++emptyFrames * frame_ >= 2400) return;
    } else {
      emptyFrames = 0;
    }
    std::fill(reference + received / sizeof(int16_t), reference + frame_, 0);
    for (size_t i = 0; i < frame_; ++i) {
      const int32_t value = int32_t(reference[i]) * gain_;
      stereo_[i * 2] = stereo_[i * 2 + 1] = value;
      reference[i] = static_cast<int16_t>(value >> 16);
    }
    size_t written = 0, captured = 0;
    if (i2s_channel_write(i2s_->txChan(), stereo_, stereoBytes, &written, 120) != ESP_OK ||
        written != stereoBytes ||
        i2s_channel_read(i2s_->rxChan(), stereo_, stereoBytes, &captured, 120) != ESP_OK ||
        captured != stereoBytes) {
      failed_ = true;
      return;
    }
    for (size_t i = 0; i < frame_; ++i) mic[i] = static_cast<int16_t>(stereo_[i * 2] >> 16);
    aec_process(aec_, mic, reference, clean);
    if (warmup < 3200) { warmup += frame_; continue; }
    for (size_t i = 0; i < frame_; ++i) {
      analysis[fill++] = clean[i];
      if (fill < wake::kFrameSamples) continue;
      fill = 0;
      const size_t count = keyword.push(analysis);
      if (count) {
        wake::Signature signature;
        if (wake::makeSignature(clip_, count, signature) &&
            wake::matchScore(signature, *examples_) <= threshold_) {
          detected_ = true;
          return;
        }
      }
    }
  }
}

void DuplexAudio::stop() {
  if (!running()) return;
  stop_ = true;
  xSemaphoreTake(exited_, portMAX_DELAY);
  release();
}

void DuplexAudio::release() {
  if (aec_) aec_destroy(aec_);
  heap_caps_free(samples_);
  heap_caps_free(stereo_);
  heap_caps_free(clip_);
  if (queue_) vStreamBufferDelete(queue_);
  if (exited_) vSemaphoreDelete(exited_);
  aec_ = nullptr;
  samples_ = nullptr;
  stereo_ = nullptr;
  clip_ = nullptr;
  queue_ = nullptr;
  exited_ = nullptr;
}
