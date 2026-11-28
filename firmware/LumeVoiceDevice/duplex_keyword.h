#pragma once

#include "wake_session.h"

namespace wake {
inline bool duplexEnabled(Mode mode, bool trained, bool enabled) {
  return mode == Mode::live && trained && enabled;
}

class DuplexKeyword {
 public:
  explicit DuplexKeyword(int16_t *clip) : clip_(clip) {}

  size_t push(const int16_t *frame) {
    constexpr size_t tailFrames = 10;
    const float level = rms(frame);
    const bool active = level >= std::max(80.0f, 3.0f * noise_);
    if (discard_) {
      quiet_ = active ? 0 : quiet_ + 1;
      if (quiet_ == tailFrames) { discard_ = false; quiet_ = 0; }
      return 0;
    }
    if (!frames_ && !active) {
      lead_.push(frame);
      noise_ = 0.97f * noise_ + 0.03f * level;
      return 0;
    }
    if (!frames_) frames_ = lead_.take(clip_);
    std::copy_n(frame, kFrameSamples, clip_ + frames_++ * kFrameSamples);
    active_ += active;
    quiet_ = active ? 0 : quiet_ + 1;
    if (quiet_ == tailFrames) {
      const size_t samples = active_ >= 4 ? (frames_ - quiet_) * kFrameSamples : 0;
      frames_ = quiet_ = active_ = 0;
      return samples;
    }
    if (frames_ == capacity) {
      frames_ = quiet_ = active_ = 0;
      discard_ = true;
    }
    return 0;
  }

  static constexpr size_t capacity = kMaxFrames + kLeadInFrames + 10;

 private:
  int16_t *clip_;
  LeadIn lead_;
  float noise_ = 45;
  size_t frames_ = 0;
  size_t quiet_ = 0;
  size_t active_ = 0;
  bool discard_ = false;
};
}  // namespace wake
