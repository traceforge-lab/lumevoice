#pragma once

#include <cstdint>

class ReplyControl {
 public:
  bool interrupted(bool pressed, uint32_t now) {
    if (!pressed) {
      pressed_ = false;
      return false;
    }
    if (!pressed_) {
      pressed_ = true;
      pressedAt_ = now;
    }
    return now - pressedAt_ >= 25;
  }

 private:
  bool pressed_ = false;
  uint32_t pressedAt_ = 0;
};
