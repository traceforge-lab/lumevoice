#include "../firmware/LumeVoiceDevice/wake_word.h"

#include <cassert>
#include <vector>

std::vector<int16_t> phrase(int segmentFrames, const float (&tones)[3], float gain) {
  constexpr size_t frame = wake::kFrameSamples;
  std::vector<int16_t> result((segmentFrames * 3 + 6) * frame);
  for (size_t i = 0; i < size_t(segmentFrames * 3) * frame; ++i) {
    const float hz = tones[i / (segmentFrames * frame)];
    result[i + 3 * frame] = int16_t(gain * sinf(6.2831853f * hz * i / 16000));
  }
  return result;
}

wake::Signature signature(const std::vector<int16_t> &audio) {
  wake::Signature result;
  assert(wake::makeSignature(audio.data(), audio.size(), result));
  return result;
}

int main() {
  const float enrolled[] = {400, 1550, 750};
  const float wrongOrder[] = {750, 1550, 400};
  const float unrelated[] = {1900, 2850, 2350};
  const auto first = signature(phrase(10, enrolled, 1800));
  const auto second = signature(phrase(11, enrolled, 1200));
  const auto variation = signature(phrase(12, enrolled, 2400));
  const auto reverse = signature(phrase(10, wrongOrder, 1800));
  const auto negative = signature(phrase(10, unrelated, 1800));
  const wake::Signature profile[] = {first, second, reverse};
  const float good = wake::matchScore(variation, profile);
  assert(wake::distance(first, first) == 0);
  assert(good < wake::kDefaultMaxDistance);
  assert(wake::matchScore(reverse, profile) > wake::kDefaultMaxDistance);
  assert(wake::matchScore(negative, profile) > wake::kDefaultMaxDistance);
  const auto longPhrase = phrase(30, enrolled, 1000);
  const std::vector<int16_t> silence(wake::kFrameSamples * 30);
  const auto tooShort = phrase(2, enrolled, 1000);
  wake::Signature unused;
  assert(!wake::makeSignature(longPhrase.data(), longPhrase.size(), unused));
  assert(!wake::makeSignature(silence.data(), silence.size(), unused));
  assert(!wake::makeSignature(tooShort.data(), tooShort.size(), unused));
}
