#pragma once

inline constexpr char WIFI_SSID[] = "YOUR_WIFI";
inline constexpr char WIFI_PASSWORD[] = "YOUR_PASSWORD";
inline constexpr char GATEWAY_URL[] = "https://192.168.1.10:8788";
inline constexpr char DEVICE_TOKEN[] = "REPLACE_WITH_64_HEX_CHARACTERS";
inline constexpr char LANGUAGE[] = "en";
inline constexpr char NTP_SERVER[] = "192.168.1.1";
inline constexpr char GATEWAY_CA[] = R"PEM(
PASTE_GATEWAY_CERTIFICATE_HERE
)PEM";

inline constexpr int BUTTON_PIN = 2;
inline constexpr int RECORD_LED_PIN = 4;
inline constexpr int I2S_BCLK_PIN = 14;
inline constexpr int I2S_WS_PIN = 15;
inline constexpr int MIC_DATA_PIN = 16;
inline constexpr int AMP_DATA_PIN = 17;

// A lower distance is stricter. See docs/wake-word.md for board calibration.
// #define LUME_WAKE_MAX_DISTANCE 0.52f
