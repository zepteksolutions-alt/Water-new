// Heltec WiFi LoRa 32 V3.2 (ESP32-S3 + SX1262)
// RS485 EC/TDS (0–4400 µS/cm) Modbus RTU @ 9600 bps
// บันทึกข้อมูลลง Firestore (EC & TDS) ทุก 10 วินาที พร้อม Captive Portal Wi-Fi Manager

#include <Arduino.h>
#include <WiFi.h>
#include <DNSServer.h>
#include <WebServer.h>
#include <Preferences.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <time.h>
#include <ModbusMaster.h>

// ===================== Firestore Config =====================
#define FIRESTORE_PROJECT_ID "water-171f6"
#define FIRESTORE_API_KEY    "AIzaSyC4IqPi5LcQ_PNk5ImjLLiOFvzyEABxFks"
#define FIRESTORE_COLLECTION "readings"

// ===================== SoftAP Config =====================
#define AP_SSID "WaterPurify-Setup"
#define AP_PASS "12345678"          // รหัสผ่านเชื่อมต่อ Wi-Fi ของบอร์ด (ขั้นต่ำ 8 ตัวอักษร)

// ===================== User Config =====================
#define DEBUG_VERBOSE   true

// ====== RS485 / Modbus (ตามสเปกเซนเซอร์) ======
#define RS485_RX_PIN 39
#define RS485_TX_PIN 40
#define RS485_DE_PIN -1           // ถ้ามี DE/RE ให้ใส่พิน (เช่น 41)
#define RS485_BAUD   9600
#define SLAVE_ID     1            // เปลี่ยนถ้า Address ไม่ใช่ 0x01

// รีจิสเตอร์ของเซนเซอร์นี้
#define REG_CAL_EC   0x0000       // calibration EC (RO)
#define REG_EC_TDS   0x0001       // EC/TDS (RO)

// รุ่น 0–4400 µS/cm ⇒ raw/10 = EC(µS/cm)
#define EC_DIVISOR   10.0f
// TDS ≈ EC × factor (ทั่วไป 0.5–0.7)
#define TDS_FACTOR   0.5f

// ===================== ส่งทุกกี่มิลลิวินาที =====================
#define SEND_PERIOD_MS 10000UL   // 10 วินาที

// ===================== RS485 / Modbus =====================
HardwareSerial& RS485=Serial2;
ModbusMaster modbus;
static inline void preTx(){  if(RS485_DE_PIN>=0) digitalWrite(RS485_DE_PIN,HIGH); }
static inline void postTx(){ if(RS485_DE_PIN>=0) digitalWrite(RS485_DE_PIN,LOW);  }

// ===================== Timing & State =====================
static uint32_t lastSendMs = 0;
bool wifiConnectRequested = false;
String pendingSSID = "";
String pendingPass = "";

// ===================== Web & DNS Server =====================
const byte DNS_PORT = 53;
DNSServer dnsServer;
WebServer server(80);
Preferences preferences;

// ===================== NTP / Time =====================
const long  GMT_OFFSET_SEC = 7 * 3600;
const int   DST_OFFSET_SEC = 0;
const char* NTP_SERVER     = "pool.ntp.org";

// ===================== NVS Storage Helpers =====================
void saveWifiCredentials(const String& ssid, const String& pass) {
  preferences.begin("wifi-config", false);
  preferences.putString("ssid", ssid);
  preferences.putString("pass", pass);
  preferences.end();
  Serial.println("[Preferences] Credentials saved.");
}

void loadWifiCredentials(String& ssid, String& pass) {
  preferences.begin("wifi-config", true);
  ssid = preferences.getString("ssid", "");
  pass = preferences.getString("pass", "");
  preferences.end();
  Serial.printf("[Preferences] Loaded credentials. SSID: %s\n", ssid.c_str());
}

String iso8601Now() {
  time_t now; time(&now);
  if (now < 1700000000) { // ถ้ายังไม่ได้เวลา
    return String("");
  }
  struct tm timeinfo; gmtime_r(&now, &timeinfo);
  char buf[32];
  strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &timeinfo);
  return String(buf);
}

// ===================== Captive Portal HTML Page =====================
const char responsePortal[] PROGMEM = R"===(
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>WaterPurify WiFi Config</title>
    <style>
        :root {
            --bg-color: #0b0f19;
            --card-bg: rgba(255, 255, 255, 0.05);
            --border-color: rgba(255, 255, 255, 0.1);
            --text-color: #f3f4f6;
            --text-muted: #9ca3af;
            --primary: #3b82f6;
            --primary-hover: #2563eb;
            --success: #10b981;
            --warning: #f59e0b;
        }
        * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
        }
        body {
            background: radial-gradient(circle at top right, #1e1b4b, var(--bg-color));
            color: var(--text-color);
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 20px;
        }
        .container {
            width: 100%;
            max-width: 450px;
            background: var(--card-bg);
            border: 1px solid var(--border-color);
            backdrop-filter: blur(16px);
            -webkit-backdrop-filter: blur(16px);
            border-radius: 20px;
            padding: 30px;
            box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
        }
        .header {
            text-align: center;
            margin-bottom: 25px;
        }
        .header h1 {
            font-size: 1.5rem;
            margin-bottom: 8px;
            background: linear-gradient(135deg, #60a5fa, #34d399);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
        }
        .header p {
            font-size: 0.875rem;
            color: var(--text-muted);
        }
        .status-card {
            background: rgba(255, 255, 255, 0.02);
            border: 1px solid var(--border-color);
            border-radius: 12px;
            padding: 15px;
            margin-bottom: 20px;
        }
        .status-row {
            display: flex;
            justify-content: space-between;
            margin-bottom: 8px;
            font-size: 0.875rem;
        }
        .status-row:last-child {
            margin-bottom: 0;
        }
        .status-label {
            color: var(--text-muted);
        }
        .status-val {
            font-weight: 500;
        }
        .badge {
            padding: 2px 8px;
            border-radius: 9999px;
            font-size: 0.75rem;
            font-weight: 600;
        }
        .badge.connected {
            background: rgba(16, 185, 129, 0.2);
            color: #34d399;
        }
        .badge.disconnected {
            background: rgba(239, 68, 68, 0.2);
            color: #f87171;
        }
        .form-group {
            margin-bottom: 20px;
            position: relative;
        }
        .form-group label {
            display: block;
            font-size: 0.875rem;
            margin-bottom: 8px;
            color: var(--text-muted);
        }
        .form-control {
            width: 100%;
            background: rgba(0, 0, 0, 0.2);
            border: 1px solid var(--border-color);
            border-radius: 10px;
            padding: 12px 16px;
            color: #fff;
            font-size: 0.95rem;
            outline: none;
            transition: border-color 0.2s, box-shadow 0.2s;
        }
        .form-control:focus {
            border-color: var(--primary);
            box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.25);
        }
        .toggle-btn {
            position: absolute;
            right: 12px;
            top: 38px;
            background: none;
            border: none;
            color: var(--text-muted);
            cursor: pointer;
            outline: none;
        }
        .btn {
            width: 100%;
            background: var(--primary);
            color: #fff;
            border: none;
            border-radius: 10px;
            padding: 14px;
            font-size: 1rem;
            font-weight: 600;
            cursor: pointer;
            transition: background 0.2s, transform 0.1s;
        }
        .btn:hover {
            background: var(--primary-hover);
        }
        .btn:active {
            transform: scale(0.98);
        }
        .scan-container {
            margin-bottom: 20px;
        }
        .scan-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 10px;
        }
        .scan-title {
            font-size: 0.875rem;
            color: var(--text-muted);
        }
        .scan-btn {
            background: none;
            border: none;
            color: var(--primary);
            font-size: 0.825rem;
            cursor: pointer;
            display: flex;
            align-items: center;
            gap: 4px;
        }
        .scan-btn svg {
            animation: none;
        }
        .scan-btn.scanning svg {
            animation: spin 1s linear infinite;
        }
        @keyframes spin {
            100% { transform: rotate(360deg); }
        }
        .wifi-list {
            max-height: 150px;
            overflow-y: auto;
            border: 1px solid var(--border-color);
            background: rgba(0, 0, 0, 0.2);
            border-radius: 10px;
            margin-top: 8px;
        }
        .wifi-item {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 12px 16px;
            cursor: pointer;
            border-bottom: 1px solid rgba(255, 255, 255, 0.05);
            font-size: 0.875rem;
            transition: background 0.15s;
        }
        .wifi-item:last-child {
            border-bottom: none;
        }
        .wifi-item:hover {
            background: rgba(255, 255, 255, 0.05);
        }
        .wifi-name {
            display: flex;
            align-items: center;
            gap: 8px;
        }
        .wifi-signal {
            display: flex;
            align-items: center;
            color: var(--text-muted);
        }
        .status-msg {
            margin-top: 15px;
            padding: 12px;
            border-radius: 10px;
            font-size: 0.875rem;
            text-align: center;
            display: none;
        }
        .status-msg.success {
            display: block;
            background: rgba(16, 185, 129, 0.15);
            border: 1px solid rgba(16, 185, 129, 0.3);
            color: #34d399;
        }
        .status-msg.error {
            display: block;
            background: rgba(239, 68, 68, 0.15);
            border: 1px solid rgba(239, 68, 68, 0.3);
            color: #f87171;
        }
        .status-msg.info {
            display: block;
            background: rgba(59, 130, 246, 0.15);
            border: 1px solid rgba(59, 130, 246, 0.3);
            color: #60a5fa;
        }
        ::-webkit-scrollbar {
            width: 6px;
        }
        ::-webkit-scrollbar-track {
            background: transparent;
        }
        ::-webkit-scrollbar-thumb {
            background: rgba(255, 255, 255, 0.1);
            border-radius: 10px;
        }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <h1>WaterPurify WiFi Setup</h1>
            <p>Configure wireless connection for water quality monitor</p>
        </div>

        <div class="status-card">
            <div class="status-row">
                <span class="status-label">Status</span>
                <span class="status-val" id="wifi-status"><span class="badge disconnected">Disconnected</span></span>
            </div>
            <div class="status-row">
                <span class="status-label">SSID</span>
                <span class="status-val" id="connected-ssid">-</span>
            </div>
            <div class="status-row">
                <span class="status-label">IP Address</span>
                <span class="status-val" id="local-ip">-</span>
            </div>
        </div>

        <div class="scan-container">
            <div class="scan-header">
                <span class="scan-title">Select Nearby Wi-Fi</span>
                <button class="scan-btn" id="scan-trigger">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>
                    Scan
                </button>
            </div>
            <div class="wifi-list" id="wifi-list">
                <div style="padding: 16px; text-align: center; color: var(--text-muted); font-size: 0.875rem;">Click scan to find networks...</div>
            </div>
        </div>

        <form id="wifi-form">
            <div class="form-group">
                <label for="ssid">Wi-Fi Name (SSID)</label>
                <input type="text" id="ssid" class="form-control" placeholder="Enter SSID" required>
            </div>
            <div class="form-group">
                <label for="password">Password</label>
                <input type="password" id="password" class="form-control" placeholder="Enter Password">
                <button type="button" class="toggle-btn" id="toggle-pw">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                </button>
            </div>
            <button type="submit" class="btn">Connect Device</button>
        </form>

        <div class="status-msg" id="msg-box"></div>
    </div>

    <script>
        const scanBtn = document.getElementById('scan-trigger');
        const wifiList = document.getElementById('wifi-list');
        const ssidInput = document.getElementById('ssid');
        const passwordInput = document.getElementById('password');
        const togglePw = document.getElementById('toggle-pw');
        const wifiForm = document.getElementById('wifi-form');
        const msgBox = document.getElementById('msg-box');
        
        // Status elements
        const wifiStatus = document.getElementById('wifi-status');
        const connectedSsid = document.getElementById('connected-ssid');
        const localIp = document.getElementById('local-ip');

        // Toggle password visibility
        togglePw.addEventListener('click', () => {
            const type = passwordInput.getAttribute('type') === 'password' ? 'text' : 'password';
            passwordInput.setAttribute('type', type);
        });

        // Show status message
        function showMsg(text, type) {
            msgBox.textContent = text;
            msgBox.className = 'status-msg ' + type;
        }

        // Fetch connection status
        function updateStatus() {
            fetch('/status')
                .then(r => r.json())
                .then(data => {
                    if (data.connected) {
                        wifiStatus.innerHTML = '<span class="badge connected">Connected</span>';
                        connectedSsid.textContent = data.ssid;
                        localIp.textContent = data.ip;
                    } else {
                        wifiStatus.innerHTML = '<span class="badge disconnected">Disconnected</span>';
                        connectedSsid.textContent = '-';
                        localIp.textContent = '-';
                    }
                })
                .catch(err => console.error('Error fetching status:', err));
        }

        // Scan WiFi networks
        function scanWifi() {
            scanBtn.classList.add('scanning');
            scanBtn.disabled = true;
            wifiList.innerHTML = '<div style="padding: 16px; text-align: center; color: var(--text-muted); font-size: 0.875rem;">Scanning networks...</div>';
            
            fetch('/scan')
                .then(r => r.json())
                .then(networks => {
                    scanBtn.classList.remove('scanning');
                    scanBtn.disabled = false;
                    
                    if (networks.length === 0) {
                        wifiList.innerHTML = '<div style="padding: 16px; text-align: center; color: var(--text-muted); font-size: 0.875rem;">No networks found</div>';
                        return;
                    }

                    wifiList.innerHTML = '';
                    networks.forEach(net => {
                        const div = document.createElement('div');
                        div.className = 'wifi-item';
                        div.innerHTML = `
                            <span class="wifi-name">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12.55a11 11 0 0 1 14.08 0M1.42 9a16 16 0 0 1 21.16 0M8.53 16.11a6 6 0 0 1 6.95 0M12 20h.01"/></svg>
                                <strong>${net.ssid}</strong>
                            </span>
                            <span class="wifi-signal">
                                ${net.rssi} dBm
                                ${net.secure ? '<svg style="margin-left: 6px; color: var(--text-muted);" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>' : ''}
                            </span>
                        `;
                        div.addEventListener('click', () => {
                            ssidInput.value = net.ssid;
                            passwordInput.focus();
                        });
                        wifiList.appendChild(div);
                    });
                })
                .catch(err => {
                    scanBtn.classList.remove('scanning');
                    scanBtn.disabled = false;
                    wifiList.innerHTML = '<div style="padding: 16px; text-align: center; color: #f87171; font-size: 0.875rem;">Scan failed</div>';
                });
        }

        scanBtn.addEventListener('click', scanWifi);

        // Submit form
        wifiForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const ssid = ssidInput.value;
            const pass = passwordInput.value;
            
            showMsg('Sending credentials to device...', 'info');
            
            const params = new URLSearchParams();
            params.append('ssid', ssid);
            params.append('pass', pass);
            
            fetch('/save', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                body: params
            })
            .then(r => r.json())
            .then(res => {
                if (res.status === 'ok') {
                    showMsg('Credentials saved! Board is attempting to connect...', 'info');
                    
                    // Poll status
                    let attempts = 0;
                    const interval = setInterval(() => {
                        attempts++;
                        fetch('/status')
                            .then(r => r.json())
                            .then(data => {
                                if (data.connected) {
                                    clearInterval(interval);
                                    showMsg('Successfully connected to Wi-Fi!', 'success');
                                    updateStatus();
                                } else if (attempts > 15) {
                                    clearInterval(interval);
                                    showMsg('Connection timeout. Please verify password and try again.', 'error');
                                    updateStatus();
                                }
                            })
                            .catch(() => {
                                // Ignore network errors during connection switch
                            });
                    }, 1000);
                } else {
                    showMsg('Failed to save credentials: ' + res.message, 'error');
                }
            })
            .catch(err => {
                showMsg('Error sending request. Check connection to board.', 'error');
            });
        });

        // Init
        updateStatus();
        setTimeout(scanWifi, 500);
    </script>
</body>
</html>
)===";

// ===================== Web Server Handlers =====================
void handlePortal() {
  server.sendHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  server.sendHeader("Pragma", "no-cache");
  server.sendHeader("Expires", "-1");
  server.send_P(200, "text/html", responsePortal);
}

void handleScan() {
  Serial.println("[WiFi] Scanning local networks...");
  int n = WiFi.scanNetworks();
  Serial.printf("[WiFi] Scan complete. Found %d networks.\n", n);
  
  String json = "[";
  for (int i = 0; i < n; ++i) {
    if (i > 0) json += ",";
    json += "{\"ssid\":\"" + WiFi.SSID(i) + "\",";
    json += "\"rssi\":" + String(WiFi.RSSI(i)) + ",";
    json += "\"secure\":" + String(WiFi.encryptionType(i) != WIFI_AUTH_OPEN ? "true" : "false") + "}";
  }
  json += "]";
  WiFi.scanDelete();
  
  server.sendHeader("Content-Type", "application/json");
  server.send(200, "application/json", json);
}

void handleStatus() {
  String json = "{";
  json += "\"connected\":" + String(WiFi.status() == WL_CONNECTED ? "true" : "false") + ",";
  json += "\"ssid\":\"" + (WiFi.status() == WL_CONNECTED ? WiFi.SSID() : "") + "\",";
  json += "\"ip\":\"" + (WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString() : "") + "\"";
  json += "}";
  server.sendHeader("Content-Type", "application/json");
  server.send(200, "application/json", json);
}

void handleSave() {
  String ssid = server.arg("ssid");
  String pass = server.arg("pass");
  
  Serial.printf("[WiFi] Received new credentials. SSID: %s\n", ssid.c_str());
  
  saveWifiCredentials(ssid, pass);
  
  pendingSSID = ssid;
  pendingPass = pass;
  wifiConnectRequested = true;
  
  server.sendHeader("Content-Type", "application/json");
  server.send(200, "application/json", "{\"status\":\"ok\"}");
}

void handleNotFound() {
  String host = "";
  if (server.hasHeader("Host")) {
    host = server.header("Host");
  }
  
  // If the host is not the ESP32 IP, it means a device is checking internet connection
  if (host != "192.168.4.1" && host != "192.168.4.1:80") {
    Serial.printf("[Captive] Redirecting host '%s' to setup portal\n", host.c_str());
    server.sendHeader("Location", "http://192.168.4.1/", true);
    server.send(302, "text/plain", "");
  } else {
    server.send(404, "text/plain", "Not Found");
  }
}

void handleConnectionRequests() {
  if (wifiConnectRequested) {
    wifiConnectRequested = false;
    Serial.printf("[WiFi] Attempting to connect to SSID: %s...\n", pendingSSID.c_str());
    WiFi.begin(pendingSSID.c_str(), pendingPass.c_str());
  }
}

// ===================== Firestore POST =====================
bool firebasePostJSON(const String& jsonPayload) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[WiFi] Not connected, skipped Firestore upload.");
    return false;
  }

  WiFiClientSecure client;
  client.setInsecure(); // Bypass certificate validation

  String url = "https://firestore.googleapis.com/v1/projects/" + String(FIRESTORE_PROJECT_ID) + "/databases/(default)/documents/" + String(FIRESTORE_COLLECTION) + "?key=" + String(FIRESTORE_API_KEY);

  HTTPClient http;
  if (!http.begin(client, url)) {
    Serial.println("[HTTP] begin() failed");
    return false;
  }
  http.addHeader("Content-Type", "application/json");

  int code = http.POST((uint8_t*)jsonPayload.c_str(), jsonPayload.length());
  if (code > 0) {
    if (code == HTTP_CODE_OK || code == HTTP_CODE_CREATED) {
      String resp = http.getString();
      if (DEBUG_VERBOSE) {
        Serial.print("[Firestore] Success: ");
        Serial.println(resp);
      }
      http.end();
      return true;
    } else {
      Serial.printf("[Firestore] Upload failed with code %d\n", code);
      Serial.println(http.getString());
    }
  } else {
    Serial.printf("[HTTP] POST failed, error: %s\n", http.errorToString(code).c_str());
  }
  http.end();
  return false;
}

// ===================== Sensor Reading =====================
bool readECTDS(uint16_t &ec_uS_cm, uint16_t &tds_ppm, uint16_t &calEC_uS_cm){
  uint8_t r = modbus.readHoldingRegisters(REG_CAL_EC, 2);
  if(r == modbus.ku8MBSuccess){
    uint16_t calRaw = modbus.getResponseBuffer(0);
    uint16_t ecRaw  = modbus.getResponseBuffer(1);

    float ec  = (float)ecRaw / EC_DIVISOR;  // 0–4400 ⇒ หาร 10
    float cal = (float)calRaw/ EC_DIVISOR;

    if(ec < 0) ec = 0; if(ec > 65535) ec = 65535;
    if(cal< 0) cal= 0; if(cal> 65535) cal= 65535;

    float tds = ec * TDS_FACTOR;            // ppm
    if(tds < 0) tds = 0; if(tds > 65535) tds = 65535;

    ec_uS_cm    = (uint16_t)lroundf(ec);
    tds_ppm     = (uint16_t)lroundf(tds);
    calEC_uS_cm = (uint16_t)lroundf(cal);

    if(DEBUG_VERBOSE){
      Serial.printf("[MODBUS] calRaw=%u ecRaw=%u → cal=%.1f µS/cm, EC=%.1f µS/cm, TDS=%.1f ppm\n",
        calRaw, ecRaw, cal, ec, tds);
    }
    return true;
  }
  if(DEBUG_VERBOSE) Serial.printf("[MODBUS] read fail, code=%u\n", r);
  return false;
}

// ===================== Measure & Send =====================
static uint16_t lastEC=0, lastTDS=0, lastCal=0; // cache

void measureAndSend() {
  uint16_t ec_uS=0, tds_ppm=0, calEC=0;
  bool ok = readECTDS(ec_uS, tds_ppm, calEC);
  if(ok){ 
    lastEC=ec_uS; 
    lastTDS=tds_ppm;
    lastCal=calEC;
  } else { 
    Serial.println("[modbus] read failed → use last cached values");
  }

  String ts = iso8601Now();
  if (ts.length() == 0) {
    Serial.printf("[%lu ms] EC=%u µS/cm  TDS=%u ppm  Calibration=%u µS/cm  [Waiting for NTP time sync...]\n", 
                  millis(), lastEC, lastTDS, lastCal);
    return; // Don't upload if time is not synced yet (important for Firestore timestamp)
  }

  Serial.printf("[%lu ms] EC=%u µS/cm  TDS=%u ppm  Calibration=%u µS/cm  ts=%s\n", 
                millis(), lastEC, lastTDS, lastCal, ts.c_str());

  // JSON payload สำหรับ Firestore REST API (แบบ Structured Document)
  String json = "{\"fields\":{"
                "\"ec\":{\"integerValue\":\"" + String(lastEC) + "\"},"
                "\"tds\":{\"integerValue\":\"" + String(lastTDS) + "\"},"
                "\"timestamp\":{\"timestampValue\":\"" + ts + "\"}"
                "}}";

  // ส่งขึ้น Firestore
  bool sent = firebasePostJSON(json);
  Serial.println(sent ? "[firestore] POST success" : "[firestore] POST failed");
}

// ===================== Main Setup & Loop =====================
void setup(){
  Serial.begin(115200); 
  delay(500);
  Serial.println("\nWater Quality Monitor → Firestore (ESP32-S3)");
  Serial.println("===========================================");

  // Initialize NVS Preferences
  preferences.begin("wifi-config", false);
  String savedSSID = "";
  String savedPass = "";
  loadWifiCredentials(savedSSID, savedPass);

  // Set WiFi mode to AP + STA (แชร์ WiFi ตลอดเวลาเพื่อให้เข้ามาแก้ไขได้)
  WiFi.mode(WIFI_AP_STA);
  
  // Configure SoftAP
  IPAddress apIP(192, 168, 4, 1);
  IPAddress netMsk(255, 255, 255, 0);
  WiFi.softAPConfig(apIP, apIP, netMsk);
  WiFi.softAP(AP_SSID, AP_PASS); // Setup network with password
  Serial.printf("[WiFi] SoftAP started. SSID: %s, Pass: %s, Setup IP: %s\n", AP_SSID, AP_PASS, WiFi.softAPIP().toString().c_str());

  // Start DNS Server (สำหรับ Redirect เข้า Captive Portal)
  dnsServer.start(DNS_PORT, "*", apIP);
  Serial.println("[DNS] Intercepting DNS queries...");

  // Register Web Server Header
  const char* headerKeys[] = {"Host"};
  server.collectHeaders(headerKeys, 1);

  // Register Web Server Routes
  server.on("/", HTTP_GET, handlePortal);
  server.on("/scan", HTTP_GET, handleScan);
  server.on("/status", HTTP_GET, handleStatus);
  server.on("/save", HTTP_POST, handleSave);
  server.onNotFound(handleNotFound);
  server.begin();
  Serial.println("[HTTP] Web server started.");

  // Start connecting to saved STA WiFi if available (แบบ Non-blocking)
  if (savedSSID.length() > 0) {
    Serial.printf("[WiFi] Connecting to %s...\n", savedSSID.c_str());
    WiFi.begin(savedSSID.c_str(), savedPass.c_str());
  } else {
    Serial.println("[WiFi] No saved WiFi credentials. Waiting for setup.");
  }

  // NTP / Time
  configTime(GMT_OFFSET_SEC, DST_OFFSET_SEC, NTP_SERVER);

  // RS485 init
  RS485.begin(RS485_BAUD, SERIAL_8N1, RS485_RX_PIN, RS485_TX_PIN);
  if(RS485_DE_PIN>=0){
    pinMode(RS485_DE_PIN, OUTPUT);
    digitalWrite(RS485_DE_PIN, LOW);
    modbus.preTransmission(preTx);
    modbus.postTransmission(postTx);
  }
  modbus.begin(SLAVE_ID, RS485);

  lastSendMs = millis();
  Serial.println("Setup complete. Processing loops...");
}

void loop(){
  // DNS & HTTP client loops
  dnsServer.processNextRequest();
  server.handleClient();

  // Non-blocking connection triggers
  handleConnectionRequests();

  // Periodically read sensor & upload
  if (WiFi.status() == WL_CONNECTED) {
    if ((uint32_t)(millis() - lastSendMs) >= SEND_PERIOD_MS){
      measureAndSend();
      lastSendMs = millis();
    }
  } else {
    // If offline, still measure and display locally
    if ((uint32_t)(millis() - lastSendMs) >= SEND_PERIOD_MS){
      uint16_t ec_uS=0, tds_ppm=0, calEC=0;
      bool ok = readECTDS(ec_uS, tds_ppm, calEC);
      if(ok){ 
        lastEC=ec_uS; 
        lastTDS=tds_ppm;
        lastCal=calEC;
      }
      Serial.printf("[%lu ms] (OFFLINE) EC=%u µS/cm  TDS=%u ppm  Calibration=%u µS/cm\n", 
                    millis(), lastEC, lastTDS, lastCal);
      lastSendMs = millis();
    }
  }
  
  delay(5); // Yield to system threads
}
