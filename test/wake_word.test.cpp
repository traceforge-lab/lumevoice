#include "../firmware/LumeVoiceDevice/wake_word.h"
#include "../firmware/LumeVoiceDevice/wake_session.h"
#include "../firmware/LumeVoiceDevice/duplex_keyword.h"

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

  wake::LeadIn lead;
  int16_t chunk[wake::kFrameSamples];
  int16_t result[wake::kLeadInFrames * wake::kFrameSamples];
  assert(lead.take(result) == 0);
  std::fill_n(chunk, wake::kFrameSamples, 7);
  lead.push(chunk);
  assert(lead.take(result) == 1 && result[0] == 7);
  for (int16_t i = 1; i <= 7; ++i) {
    std::fill_n(chunk, wake::kFrameSamples, i);
    lead.push(chunk);
  }
  assert(lead.take(result) == wake::kLeadInFrames);
  for (size_t i = 0; i < wake::kLeadInFrames; ++i) {
    assert(result[i * wake::kFrameSamples] == 4 + int(i));
    assert(result[(i + 1) * wake::kFrameSamples - 1] == 4 + int(i));
  }
  lead.push(chunk);
  lead.reset();
  assert(lead.take(result) == 0);
  assert(!wake::canSend(wake::Mode::test));
  assert(wake::canSend(wake::Mode::live));
  assert(wake::canSend(wake::Mode::off));

  assert(wake::duplexEnabled(wake::Mode::live, true, true));
  assert(!wake::duplexEnabled(wake::Mode::test, true, true));
  assert(!wake::duplexEnabled(wake::Mode::off, true, true));
  assert(!wake::duplexEnabled(wake::Mode::live, false, true));
  assert(!wake::duplexEnabled(wake::Mode::live, true, false));

  std::vector<int16_t> clip(wake::DuplexKeyword::capacity * wake::kFrameSamples);
  wake::DuplexKeyword detector(clip.data());
  auto feed = [&detector](const std::vector<int16_t> &source) {
    size_t samples = 0;
    for (size_t i = 0; i < source.size(); i += wake::kFrameSamples) {
      const size_t ready = detector.push(source.data() + i);
      if (ready) { assert(!samples); samples = ready; }
    }
    return samples;
  };
  assert(!feed(silence));
  assert(!feed(longPhrase));
  assert(!feed(silence));  // Re-arm only after a quiet gap.
  auto candidate = phrase(11, enrolled, 1900);
  candidate.resize(candidate.size() + 12 * wake::kFrameSamples);
  const size_t ready = feed(candidate);
  assert(ready > 0);
  assert(wake::makeSignature(clip.data(), ready, unused));
  assert(wake::matchScore(unused, profile) < wake::kDefaultMaxDistance);
}
