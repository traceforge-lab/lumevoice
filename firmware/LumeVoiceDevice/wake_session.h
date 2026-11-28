#pragma once

#include "wake_word.h"

namespace wake {
enum class Mode { off, test, live };
constexpr size_t kLeadInFrames = 4;  // 80 ms of audio immediately before speech.

inline bool canSend(Mode mode) {
  // In off mode the physical push-to-talk button remains available.
  return mode != Mode::test;
}

class LeadIn {
 public:
  void reset() { next_ = 0; count_ = 0; }

  void push(const int16_t *samples) {
    std::copy_n(samples, kFrameSamples, frames_[next_]);
    next_ = (next_ + 1) % kLeadInFrames;
    count_ = std::min(count_ + 1, kLeadInFrames);
  }

  size_t take(int16_t *output) {
    const size_t first = (next_ + kLeadInFrames - count_) % kLeadInFrames;
    for (size_t i = 0; i < count_; ++i) {
      std::copy_n(frames_[(first + i) % kLeadInFrames], kFrameSamples, output + i * kFrameSamples);
    }
    const size_t copied = count_;
    reset();
    return copied;
  }

 private:
  int16_t frames_[kLeadInFrames][kFrameSamples];
  size_t next_ = 0;
  size_t count_ = 0;
};
}  // namespace wake
