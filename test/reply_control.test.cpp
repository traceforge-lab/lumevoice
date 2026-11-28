#include "../firmware/LumeVoiceDevice/reply_control.h"

#include <cassert>
#include <cstdint>

int main() {
  ReplyControl control;
  assert(!control.interrupted(false, 100));
  assert(!control.interrupted(true, 110));
  assert(!control.interrupted(true, 134));
  assert(!control.interrupted(false, 135));
  assert(!control.interrupted(true, 140));
  assert(!control.interrupted(true, 164));
  assert(control.interrupted(true, 165));
  assert(!control.interrupted(false, 166));
  assert(!control.interrupted(true, UINT32_MAX - 9));
  assert(!control.interrupted(true, 14));
  assert(control.interrupted(true, 15));
}
