#include <Arduino.h>
#include <cmath>
#include <WiFi.h>
#include <ESPmDNS.h>
#include <mdns.h>
#include <Wire.h>
#include <WebServer.h>
#ifdef PLATFORMIO
#include <OneWire.h>
#include <DallasTemperature.h>
#include <Adafruit_SSD1306.h>
#include "../firmware/include/settings.h"
#else
#include "src/drivers/OneWire.h"
#include "src/drivers/DallasTemperature.h"
#include "src/drivers/Adafruit_SSD1306.h"
#include "wifi_local.h"
#include "hardware.h"
#endif

OneWire oneWire(PROBE_PIN);
DallasTemperature probes(&oneWire);
DeviceAddress probeAddress;
Adafruit_SSD1306 oled(OLED_WIDTH, OLED_HEIGHT, &Wire, -1);
WiFiServer server(STREAM_PORT);
WebServer browserServer(43822);
constexpr unsigned HISTORY_SIZE = 32;
struct Reading {
  uint32_t seq, at;
  float value;
};
Reading readings[HISTORY_SIZE];
unsigned readingCount = 0, nextReading = 0;
WiFiClient clients[3];
String nodeId, bootId;
uint32_t sequence = 0, cycleStarted = 0, conversionStarted = 0, lastMdnsAttempt = 0,
         lastWifiAttempt = 0;
bool converting = false, haveProbe = false, screenReady = false;
bool serving = false, advertising = false;
float latest = NAN;
const char* statusText = "Starting";

void drawScreen() {
  if (!screenReady) return;
  oled.clearDisplay();
  oled.setCursor(0, 0);
  oled.setTextSize(1);
  oled.print("NODE ");
  oled.println(nodeId.substring(7));
  oled.setTextSize(2);
  oled.setCursor(0, 15);
  if (std::isfinite(latest)) {
    oled.print(latest, 2);
    oled.print(" C");
  } else
    oled.print("-- C");
  oled.setTextSize(1);
  oled.setCursor(0, 39);
  oled.println(statusText);
  if (WiFi.status() == WL_CONNECTED)
    oled.print(WiFi.localIP());
  else
    oled.print(*WIFI_SSID ? "Wi-Fi connecting..." : "Set Wi-Fi in config");
  oled.display();
}


void browserHeaders() {
  const String origin = browserServer.header("Origin");
  if (origin == "null" || origin == "https://phy.yachiyo.email" ||
      origin == "http://127.0.0.1:3001" || origin == "http://localhost:3001") {
    browserServer.sendHeader("Access-Control-Allow-Origin", origin);
  }
  browserServer.sendHeader("Vary", "Origin");
  browserServer.sendHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  browserServer.sendHeader("Access-Control-Allow-Private-Network", "true");
  browserServer.sendHeader("Cache-Control", "no-store");
}

void browserSamples() {
  browserHeaders();
  uint32_t after = strtoul(browserServer.arg("after").c_str(), nullptr, 10);
  bool continuation = browserServer.arg("boot") == bootId && browserServer.hasArg("after");
  String body;
  body.reserve(1400);
  body = "{\"v\":1,\"device\":\"" + nodeId + "\",\"boot\":\"" + bootId + "\",\"ip\":\"" +
         WiFi.localIP().toString() + "\",\"samples\":[";
  unsigned count = continuation ? readingCount : min(readingCount, 1U);
  bool comma = false;
  const uint32_t now = millis();
  for (unsigned i = 0; i < count; ++i) {
    const Reading& r = readings[(nextReading + HISTORY_SIZE - count + i) % HISTORY_SIZE];
    if (continuation && r.seq <= after) continue;
    if (comma) body += ',';
    body += "[" + String(r.seq) + "," + String(now - r.at) + "," +
            (std::isfinite(r.value) ? String(r.value, 4) : String("null")) + "]";
    comma = true;
  }
  body += "]}";
  browserServer.send(200, "application/json", body);
}

void networkTick() {
  if (WiFi.status() != WL_CONNECTED) {
    if (*WIFI_SSID && millis() - lastWifiAttempt >= 15000) {
      lastWifiAttempt = millis();
      WiFi.reconnect();
    }
    if (serving) {
      for (auto& client : clients) client.stop();
      if (advertising) MDNS.end();
      browserServer.stop();
      server.end();
      serving = advertising = false;
    }
    return;
  }
  if (!serving) {
    browserServer.begin();
    server.begin();
    server.setNoDelay(true);
    serving = true;
    lastMdnsAttempt = millis() - 5000;
  }
  if (!advertising && millis() - lastMdnsAttempt >= 5000) {
    lastMdnsAttempt = millis();
    if (MDNS.begin("thermonode")) {
      static char versionKey[] = "version";
      static char versionValue[] = "1";
      mdns_txt_item_t version = {versionKey, versionValue};
      advertising =
          mdns_service_add(nodeId.c_str(), "_thermonode", "_tcp", STREAM_PORT, &version, 1) == ESP_OK;
      if (advertising) {
        Serial.printf("Node %s at %s\n", nodeId.c_str(), WiFi.localIP().toString().c_str());
      } else {
        MDNS.end();
      }
    }
  }
  browserServer.handleClient();
  if (!server.hasClient()) return;
  WiFiClient incoming = server.available();
  for (auto& client : clients) {
    if (client && client.connected()) continue;
    client.stop();
    client = incoming;
    client.setNoDelay(true);
    client.printf("{\"type\":\"hello\",\"v\":1,\"device\":\"%s\",\"boot\":\"%s\"}\n",
                  nodeId.c_str(), bootId.c_str());
    return;
  }
  incoming.stop();
}

void publish(float value, const char* fault) {
  ++sequence;
  readings[nextReading] = {sequence, millis(), value};
  nextReading = (nextReading + 1) % HISTORY_SIZE;
  if (readingCount < HISTORY_SIZE) ++readingCount;
  latest = value;
  statusText = fault ? "Check DS18B20" : "DS18B20   12-bit";
  char reading[32], line[160];
  if (std::isfinite(value))
    snprintf(reading, sizeof(reading), "%.4f", value);
  else
    strcpy(reading, "null");
  snprintf(line, sizeof(line), "{\"type\":\"sample\",\"seq\":%lu,\"c\":%s,\"fault\":%s}\n",
           (unsigned long)sequence, reading, fault ? "\"probe_error\"" : "null");
  for (auto& client : clients) {
    if (client && client.connected()) client.print(line);
  }
  drawScreen();
}

void sampleTick() {
  if (converting) {
    if (millis() - conversionStarted < CONVERSION_MS) return;
    converting = false;
    float value = probes.getTempC(probeAddress);
    if (!std::isfinite(value) || value < -55 || value > 125) {
      haveProbe = false;
      publish(NAN, "probe_error");
    } else
      publish(value, nullptr);
    return;
  }
  if (millis() - cycleStarted < SAMPLE_MS) return;
  cycleStarted = millis();
  if (!haveProbe) {
    probes.begin();
    haveProbe = probes.getAddress(probeAddress, 0) && probeAddress[0] == 0x28;
    if (haveProbe) probes.setResolution(probeAddress, 12);
  }
  if (!haveProbe || !probes.requestTemperaturesByAddress(probeAddress)) {
    haveProbe = false;
    publish(NAN, "probe_error");
    return;
  }
  conversionStarted = millis();
  converting = true;
}

void setup() {
  const char* requestHeaders[] = {"Origin"};
  browserServer.collectHeaders(requestHeaders, 1);
  Serial.begin(115200);
  browserServer.on("/thermonode/v1/samples", HTTP_GET, browserSamples);
  browserServer.on("/thermonode/v1/samples", HTTP_OPTIONS, []() {
    browserHeaders();
    browserServer.send(204, "text/plain", "");
  });
  Wire.begin(OLED_SDA, OLED_SCL);
  Wire.beginTransmission(OLED_ADDRESS);
  if (Wire.endTransmission() == 0)
    screenReady = oled.begin(SSD1306_SWITCHCAPVCC, OLED_ADDRESS, false, false);
  oled.setTextColor(SSD1306_WHITE);
  probes.setWaitForConversion(false);
  WiFi.mode(WIFI_STA);
  nodeId = "thermo-" + WiFi.macAddress();
  nodeId.replace(":", "");
  nodeId.toLowerCase();
  char nonce[17];
  snprintf(nonce, sizeof(nonce), "%08lx%08lx", (unsigned long)esp_random(),
           (unsigned long)esp_random());
  bootId = nonce;
  WiFi.setHostname(nodeId.c_str());
  WiFi.setAutoReconnect(true);
  if (*WIFI_SSID) WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  cycleStarted = millis() - SAMPLE_MS;
  drawScreen();
}

void loop() {
  networkTick();
  sampleTick();
  delay(2);
}
