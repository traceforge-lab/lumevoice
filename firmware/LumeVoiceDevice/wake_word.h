#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>

namespace wake {
constexpr size_t kFrameSamples = 320;  // 20 ms at 16 kHz.
constexpr size_t kMinFrames = 9;
constexpr size_t kMaxFrames = 75;
constexpr size_t kSteps = 24;
constexpr size_t kBands = 12;
constexpr size_t kExamples = 3;
constexpr float kDefaultMaxDistance = 0.52f;

struct Signature {
  float bands[kSteps][kBands];
};

inline float rms(const int16_t *samples) {
  float squared = 0;
  for (size_t i = 0; i < kFrameSamples; ++i) {
    const float value = samples[i];
    squared += value * value;
  }
  return sqrtf(squared / kFrameSamples);
}

// Represent the clip as an ordered sequence of spectral shapes. Trim silence
// first and normalize duration and overall level before comparing examples.
inline bool makeSignature(const int16_t *samples, size_t count, Signature &result) {
  const size_t frames = count / kFrameSamples;
  float peak = 0;
  for (size_t frame = 0; frame < frames; ++frame) {
    peak = std::max(peak, rms(samples + frame * kFrameSamples));
  }
  if (peak < 65) return false;
  const float floor = std::max(55.0f, peak * 0.05f);
  size_t first = 0, end = frames;
  while (first < end && rms(samples + first * kFrameSamples) < floor) ++first;
  while (first < end && rms(samples + (end - 1) * kFrameSamples) < floor) --end;
  const size_t spoken = end - first;
  if (spoken < kMinFrames || spoken > kMaxFrames) return false;

  // Frequency ranges cover both vowel formants and high-frequency consonants.
  constexpr float centers[kBands] = {
    250, 400, 550, 750, 1000, 1250, 1550, 1900, 2350, 2850, 3600, 4850
  };
  constexpr float tau = 6.28318530718f;
  float window[kFrameSamples];
  for (size_t i = 0; i < kFrameSamples; ++i) {
    window[i] = 0.5f - 0.5f * cosf(tau * i / (kFrameSamples - 1));
  }
  for (size_t step = 0; step < kSteps; ++step) {
    const size_t frame = first + (step * (spoken - 1) + kSteps / 2) / (kSteps - 1);
    const int16_t *chunk = samples + frame * kFrameSamples;
    float shaped[kFrameSamples];
    shaped[0] = 0;
    for (size_t n = 1; n < kFrameSamples; ++n) {
      shaped[n] = (chunk[n] - 0.95f * chunk[n - 1]) * window[n];
    }
    float mean = 0;
    for (size_t band = 0; band < kBands; ++band) {
      float power = 0;
      // Average nearby bins so pitch changes do not dominate the score.
      for (int offset = -2; offset <= 2; ++offset) {
        const float hz = centers[band] + offset * (45.0f + centers[band] * 0.045f);
        const float coefficient = 2 * cosf(tau * hz / 16000);
        float previous = 0, older = 0;
        for (float value : shaped) {
          const float next = value + coefficient * previous - older;
          older = previous;
          previous = next;
        }
        power += std::max(0.0f, older * older + previous * previous - coefficient * older * previous);
      }
      // A relative floor also suppresses irrelevant variations in quiet bands.
      const float value = logf(1 + power / (peak * peak * 1.5f));
      result.bands[step][band] = value;
      mean += value;
    }
    mean /= kBands;
    for (float &value : result.bands[step]) value -= mean;
  }
  return true;
}

inline float distance(const Signature &a, const Signature &b) {
  // Allow a small timing drift while keeping the ordering of the sounds.
  float previous[kSteps + 1], next[kSteps + 1];
  std::fill_n(previous, kSteps + 1, 1000000.0f);
  previous[0] = 0;
  for (size_t i = 1; i <= kSteps; ++i) {
    std::fill_n(next, kSteps + 1, 1000000.0f);
    const size_t drift = i <= kSteps / 4 ? 1 : 3;
    const size_t low = i > drift ? i - drift : 1;
    const size_t high = std::min(kSteps, i + drift);
    for (size_t j = low; j <= high; ++j) {
      float difference = 0;
      for (size_t band = 0; band < kBands; ++band) {
        difference += fabsf(a.bands[i - 1][band] - b.bands[j - 1][band]);
      }
      // Keep the initial sound distinct when two words share the same ending.
      const float weight = i <= kSteps / 4 ? 3.0f : 1.0f;
      next[j] = weight * difference / kBands +
        std::min(previous[j - 1], std::min(previous[j] + 0.15f, next[j - 1] + 0.15f));
    }
    std::copy_n(next, kSteps + 1, previous);
  }
  return previous[kSteps] / (kSteps + 2 * (kSteps / 4));
}

inline float matchScore(const Signature &clip, const Signature (&templates)[kExamples]) {
  float scores[kExamples];
  for (size_t i = 0; i < kExamples; ++i) scores[i] = distance(clip, templates[i]);
  std::sort(scores, scores + kExamples);
  return scores[1];  // Require agreement with at least two recordings.
}
}  // namespace wake
