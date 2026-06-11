const FIRESTORE_PROJECT_ID = "water-171f6";
const FIRESTORE_API_KEY = "AIzaSyC4IqPi5LcQ_PNk5ImjLLiOFvzyEABxFks";
const FIRESTORE_COLLECTION = "readings";

const rangeMap = {
  "15m": { label: "ช่วงเวลา 15 นาทีล่าสุด", ms: 15 * 60 * 1000 },
  "1h": { label: "ช่วงเวลา 1 ชั่วโมงล่าสุด", ms: 60 * 60 * 1000 },
  "6h": { label: "ช่วงเวลา 6 ชั่วโมงล่าสุด", ms: 6 * 60 * 60 * 1000 },
  "24h": { label: "ช่วงเวลา 24 ชั่วโมงล่าสุด", ms: 24 * 60 * 60 * 1000 },
  "7d": { label: "ช่วงเวลา 7 วันล่าสุด", ms: 7 * 24 * 60 * 60 * 1000 },
};

let currentRows = [];
let currentRange = "1h";

const els = {
  connectionState: document.getElementById("connectionState"),
  refreshBtn: document.getElementById("refreshBtn"),
  rangeButtons: document.getElementById("rangeButtons"),
  startInput: document.getElementById("startInput"),
  endInput: document.getElementById("endInput"),
  applyCustomBtn: document.getElementById("applyCustomBtn"),
  qualityStatus: document.getElementById("qualityStatus"),
  qualityMessage: document.getElementById("qualityMessage"),
  ecValue: document.getElementById("ecValue"),
  tdsValue: document.getElementById("tdsValue"),
  lastUpdate: document.getElementById("lastUpdate"),
  sampleCount: document.getElementById("sampleCount"),
  rangeLabel: document.getElementById("rangeLabel"),
  chart: document.getElementById("qualityChart"),
  emptyChart: document.getElementById("emptyChart"),
  readingsTable: document.getElementById("readingsTable"),
  avgEc: document.getElementById("avgEc"),
  avgTds: document.getElementById("avgTds"),
  downloadBtn: document.getElementById("downloadBtn"),
};

function toLocalInputValue(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

function formatDate(date) {
  return new Intl.DateTimeFormat("th-TH", {
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(date);
}

function formatTime(date) {
  return new Intl.DateTimeFormat("th-TH", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function getFirestoreValue(value) {
  if (!value) return null;
  if (value.integerValue !== undefined) return Number(value.integerValue);
  if (value.doubleValue !== undefined) return Number(value.doubleValue);
  if (value.timestampValue !== undefined) return new Date(value.timestampValue);
  if (value.stringValue !== undefined) return value.stringValue;
  return null;
}

function normalizeDocument(doc) {
  const fields = doc.fields || {};
  return {
    id: (doc.name || "").split("/").pop(),
    ec: getFirestoreValue(fields.ec),
    tds: getFirestoreValue(fields.tds),
    timestamp: getFirestoreValue(fields.timestamp),
  };
}

async function fetchReadings(startDate, endDate) {
  const url = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents:runQuery?key=${FIRESTORE_API_KEY}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);
  const body = {
    structuredQuery: {
      from: [{ collectionId: FIRESTORE_COLLECTION }],
      where: {
        compositeFilter: {
          op: "AND",
          filters: [
            {
              fieldFilter: {
                field: { fieldPath: "timestamp" },
                op: "GREATER_THAN_OR_EQUAL",
                value: { timestampValue: startDate.toISOString() },
              },
            },
            {
              fieldFilter: {
                field: { fieldPath: "timestamp" },
                op: "LESS_THAN_OR_EQUAL",
                value: { timestampValue: endDate.toISOString() },
              },
            },
          ],
        },
      },
      orderBy: [
        {
          field: { fieldPath: "timestamp" },
          direction: "ASCENDING",
        },
      ],
      limit: 2500,
    },
  };

  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    const message = await response.text();
    throw new Error(`Firestore ${response.status}: ${message}`);
  }

  const payload = await response.json();
  return payload
    .filter((item) => item.document)
    .map((item) => normalizeDocument(item.document))
    .filter((row) => Number.isFinite(row.ec) && Number.isFinite(row.tds) && row.timestamp instanceof Date)
    .sort((a, b) => a.timestamp - b.timestamp);
}

function buildDemoData(startDate, endDate) {
  const rows = [];
  const duration = endDate - startDate;
  const pointCount = Math.min(90, Math.max(18, Math.floor(duration / 60000)));
  const step = duration / pointCount;

  for (let i = 0; i <= pointCount; i += 1) {
    const t = new Date(startDate.getTime() + step * i);
    const wave = Math.sin(i / 5) * 18 + Math.cos(i / 9) * 12;
    const ec = Math.round(185 + wave + (i % 7) * 2);
    rows.push({
      id: `demo-${i}`,
      timestamp: t,
      ec,
      tds: Math.round(ec * 0.5),
    });
  }
  return rows;
}

function classify(row) {
  if (!row) return { label: "-", className: "status-normal", message: "ยังไม่มีข้อมูล", short: "-" };
  if (row.tds < 300) {
    return { label: "ดีมาก", className: "status-good", message: "ค่าของแข็งละลายน้ำต่ำ เหมาะสำหรับการติดตามระบบกรอง", short: "ดีมาก" };
  }
  if (row.tds <= 500) {
    return { label: "ใช้งานได้", className: "status-normal", message: "ค่า TDS อยู่ในช่วงใช้งานทั่วไป ควรติดตามแนวโน้มต่อเนื่อง", short: "ปกติ" };
  }
  if (row.tds <= 800) {
    return { label: "ควรตรวจสอบ", className: "status-warn", message: "ค่า TDS เริ่มสูง ควรตรวจสภาพไส้กรองและแหล่งน้ำ", short: "ตรวจสอบ" };
  }
  return { label: "ผิดปกติ", className: "status-danger", message: "ค่า TDS สูงมาก ควรหยุดใช้งานและตรวจสอบระบบ", short: "ผิดปกติ" };
}

function average(rows, key) {
  if (!rows.length) return null;
  return Math.round(rows.reduce((sum, row) => sum + row[key], 0) / rows.length);
}

function updateSummary(rows, isDemo = false) {
  const latest = rows[rows.length - 1];
  const status = classify(latest);

  els.qualityStatus.textContent = status.label;
  els.qualityMessage.textContent = status.message;
  els.ecValue.textContent = latest ? latest.ec.toLocaleString("th-TH") : "--";
  els.tdsValue.textContent = latest ? latest.tds.toLocaleString("th-TH") : "--";
  els.lastUpdate.textContent = latest ? formatDate(latest.timestamp) : "--";
  els.sampleCount.textContent = `${rows.length.toLocaleString("th-TH")} records${isDemo ? " (demo)" : ""}`;

  const avgEc = average(rows, "ec");
  const avgTds = average(rows, "tds");
  els.avgEc.textContent = avgEc === null ? "--" : `${avgEc.toLocaleString("th-TH")} µS/cm`;
  els.avgTds.textContent = avgTds === null ? "--" : `${avgTds.toLocaleString("th-TH")} ppm`;
}

function renderTable(rows) {
  const latestRows = [...rows].reverse().slice(0, 12);
  els.readingsTable.innerHTML = latestRows
    .map((row) => {
      const status = classify(row);
      return `
        <tr>
          <td>${formatDate(row.timestamp)}</td>
          <td>${row.ec.toLocaleString("th-TH")}</td>
          <td>${row.tds.toLocaleString("th-TH")}</td>
          <td><span class="status-pill ${status.className}">${status.short}</span></td>
        </tr>
      `;
    })
    .join("");
}

function drawChart(rows) {
  const canvas = els.chart;
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  els.emptyChart.classList.toggle("hidden", rows.length > 0);
  if (!rows.length) return;

  const padding = { top: 20, right: 22, bottom: 42, left: 54 };
  const plotW = rect.width - padding.left - padding.right;
  const plotH = rect.height - padding.top - padding.bottom;
  const values = rows.flatMap((row) => [row.ec, row.tds]);
  const minValue = Math.max(0, Math.floor(Math.min(...values) * 0.82));
  const maxValue = Math.ceil(Math.max(...values) * 1.18);
  const startTime = rows[0].timestamp.getTime();
  const endTime = rows[rows.length - 1].timestamp.getTime();
  const timeSpan = Math.max(1, endTime - startTime);

  const x = (row) => padding.left + ((row.timestamp.getTime() - startTime) / timeSpan) * plotW;
  const y = (value) => padding.top + (1 - (value - minValue) / (maxValue - minValue || 1)) * plotH;

  ctx.strokeStyle = "#d7e8eb";
  ctx.lineWidth = 1;
  ctx.fillStyle = "#64818a";
  ctx.font = "12px Segoe UI, sans-serif";

  for (let i = 0; i <= 4; i += 1) {
    const py = padding.top + (plotH / 4) * i;
    const value = Math.round(maxValue - ((maxValue - minValue) / 4) * i);
    ctx.beginPath();
    ctx.moveTo(padding.left, py);
    ctx.lineTo(rect.width - padding.right, py);
    ctx.stroke();
    ctx.fillText(value.toLocaleString("th-TH"), 8, py + 4);
  }

  const tickCount = Math.min(5, rows.length);
  for (let i = 0; i < tickCount; i += 1) {
    const row = rows[Math.floor((rows.length - 1) * (i / Math.max(1, tickCount - 1)))];
    ctx.fillText(formatTime(row.timestamp), x(row) - 18, rect.height - 14);
  }

  function drawLine(key, color) {
    ctx.beginPath();
    rows.forEach((row, index) => {
      const px = x(row);
      const py = y(row[key]);
      if (index === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();

    const last = rows[rows.length - 1];
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x(last), y(last[key]), 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  drawLine("ec", "#21a8d8");
  drawLine("tds", "#23b981");
}

function setConnection(text, isError = false) {
  els.connectionState.textContent = text;
  els.connectionState.classList.toggle("error", isError);
}

function getSelectedWindow() {
  const now = new Date();
  if (currentRange === "custom") {
    const start = new Date(els.startInput.value);
    const end = new Date(els.endInput.value);
    return { start, end, label: "ช่วงเวลาที่เลือกเอง" };
  }
  return {
    start: new Date(now.getTime() - rangeMap[currentRange].ms),
    end: now,
    label: rangeMap[currentRange].label,
  };
}

async function loadDashboard() {
  const { start, end, label } = getSelectedWindow();
  els.rangeLabel.textContent = label;
  setConnection("Loading");

  try {
    currentRows = await fetchReadings(start, end);
    setConnection("Live");
    updateSummary(currentRows);
  } catch (error) {
    console.warn(error);
    currentRows = buildDemoData(start, end);
    setConnection("Demo data", true);
    updateSummary(currentRows, true);
  }

  drawChart(currentRows);
  renderTable(currentRows);
}

function downloadCsv() {
  const header = "timestamp,ec_uS_cm,tds_ppm,status\n";
  const rows = currentRows.map((row) => {
    const status = classify(row).short;
    return `${row.timestamp.toISOString()},${row.ec},${row.tds},${status}`;
  });
  const blob = new Blob([header + rows.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `waterpurify-readings-${Date.now()}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function init() {
  const now = new Date();
  els.endInput.value = toLocalInputValue(now);
  els.startInput.value = toLocalInputValue(new Date(now.getTime() - rangeMap[currentRange].ms));

  els.rangeButtons.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-range]");
    if (!button) return;
    currentRange = button.dataset.range;
    els.rangeButtons.querySelectorAll("button").forEach((item) => item.classList.remove("selected"));
    button.classList.add("selected");
    const selected = rangeMap[currentRange];
    const end = new Date();
    els.endInput.value = toLocalInputValue(end);
    els.startInput.value = toLocalInputValue(new Date(end.getTime() - selected.ms));
    loadDashboard();
  });

  els.applyCustomBtn.addEventListener("click", () => {
    currentRange = "custom";
    els.rangeButtons.querySelectorAll("button").forEach((item) => item.classList.remove("selected"));
    loadDashboard();
  });

  els.refreshBtn.addEventListener("click", loadDashboard);
  els.downloadBtn.addEventListener("click", downloadCsv);
  window.addEventListener("resize", () => drawChart(currentRows));
  loadDashboard();
}

init();
