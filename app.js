/* ============================================================
   AquaSense · app.js
   - ดึงข้อมูลสดจาก Firebase Firestore (REST API) เหมือนเดิม
   - AI Water Advisor: WQI score, trend (linear regression),
     anomaly detection, คำแนะนำตามบริบท
   - กราฟ area แบบ smooth + tooltip โต้ตอบ, sparkline, เกจ WQI
   ============================================================ */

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
let chartGeom = null; // เก็บ geometry ของกราฟไว้ใช้กับ hover
const PAGE_SIZE = 12; // จำนวนแถวต่อหน้าในตาราง
let tablePage = 1;    // หน้าปัจจุบันของตาราง

const els = {
  connectionState: document.getElementById("connectionState"),
  refreshBtn: document.getElementById("refreshBtn"),
  themeToggle: document.getElementById("themeToggle"),
  rangeButtons: document.getElementById("rangeButtons"),
  startInput: document.getElementById("startInput"),
  endInput: document.getElementById("endInput"),
  applyCustomBtn: document.getElementById("applyCustomBtn"),
  ecValue: document.getElementById("ecValue"),
  tdsValue: document.getElementById("tdsValue"),
  ecTrendChip: document.getElementById("ecTrendChip"),
  tdsTrendChip: document.getElementById("tdsTrendChip"),
  ecSpark: document.getElementById("ecSpark"),
  tdsSpark: document.getElementById("tdsSpark"),
  lastUpdate: document.getElementById("lastUpdate"),
  sampleCount: document.getElementById("sampleCount"),
  rangeLabel: document.getElementById("rangeLabel"),
  chart: document.getElementById("qualityChart"),
  chartWrap: document.getElementById("chartWrap"),
  chartTooltip: document.getElementById("chartTooltip"),
  emptyChart: document.getElementById("emptyChart"),
  readingsTable: document.getElementById("readingsTable"),
  pagerInfo: document.getElementById("pagerInfo"),
  pagerPrev: document.getElementById("pagerPrev"),
  pagerNext: document.getElementById("pagerNext"),
  pagerPages: document.getElementById("pagerPages"),
  avgEc: document.getElementById("avgEc"),
  avgTds: document.getElementById("avgTds"),
  downloadBtn: document.getElementById("downloadBtn"),
  // AI advisor
  aiScore: document.getElementById("aiScore"),
  gaugeFill: document.getElementById("gaugeFill"),
  gaugeKnob: document.getElementById("gaugeKnob"),
  aiGrade: document.getElementById("aiGrade"),
  aiHeadline: document.getElementById("aiHeadline"),
  aiTrend: document.getElementById("aiTrend"),
  aiRecommendations: document.getElementById("aiRecommendations"),
  aiUpdated: document.getElementById("aiUpdated"),
};

const COLORS = { ec: "#06b6d4", ecGlow: "rgba(6,182,212,0.25)", tds: "#10b981", tdsGlow: "rgba(16,185,129,0.25)" };

/* ===================== Utils ===================== */
function toLocalInputValue(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}
function formatDate(date) {
  return new Intl.DateTimeFormat("th-TH", { dateStyle: "medium", timeStyle: "medium" }).format(date);
}
function formatTime(date) {
  return new Intl.DateTimeFormat("th-TH", { hour: "2-digit", minute: "2-digit" }).format(date);
}
function fmt(n) { return Number(n).toLocaleString("th-TH"); }

/* ===================== Firestore (เดิม) ===================== */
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
            { fieldFilter: { field: { fieldPath: "timestamp" }, op: "GREATER_THAN_OR_EQUAL", value: { timestampValue: startDate.toISOString() } } },
            { fieldFilter: { field: { fieldPath: "timestamp" }, op: "LESS_THAN_OR_EQUAL", value: { timestampValue: endDate.toISOString() } } },
          ],
        },
      },
      orderBy: [{ field: { fieldPath: "timestamp" }, direction: "ASCENDING" }],
      limit: 2500,
    },
  };

  let response;
  try {
    response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
  if (!response.ok) throw new Error(`Firestore ${response.status}: ${await response.text()}`);

  const payload = await response.json();
  return payload
    .filter((item) => item.document)
    .map((item) => normalizeDocument(item.document))
    .filter((row) => Number.isFinite(row.ec) && Number.isFinite(row.tds) && row.timestamp instanceof Date)
    .sort((a, b) => a.timestamp - b.timestamp);
}
// ดึงค่าล่าสุดจาก Firebase โดยไม่กรองช่วงเวลา (ใช้เมื่อช่วงที่เลือกไม่มีข้อมูล)
async function fetchLatest(limit = 200) {
  const url = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents:runQuery?key=${FIRESTORE_API_KEY}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);
  const body = {
    structuredQuery: {
      from: [{ collectionId: FIRESTORE_COLLECTION }],
      orderBy: [{ field: { fieldPath: "timestamp" }, direction: "DESCENDING" }],
      limit,
    },
  };
  let response;
  try {
    response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
  if (!response.ok) throw new Error(`Firestore ${response.status}: ${await response.text()}`);
  const payload = await response.json();
  return payload
    .filter((item) => item.document)
    .map((item) => normalizeDocument(item.document))
    .filter((row) => Number.isFinite(row.ec) && Number.isFinite(row.tds) && row.timestamp instanceof Date)
    .sort((a, b) => a.timestamp - b.timestamp); // เรียงเก่า→ใหม่ ให้พร้อมวาดกราฟ
}

function buildDemoData(startDate, endDate) {
  const rows = [];
  const duration = endDate - startDate;
  const pointCount = Math.min(90, Math.max(24, Math.floor(duration / 60000)));
  const step = duration / pointCount;
  for (let i = 0; i <= pointCount; i += 1) {
    const t = new Date(startDate.getTime() + step * i);
    const wave = Math.sin(i / 5) * 22 + Math.cos(i / 9) * 14;
    const drift = (i / pointCount) * 40; // ค่อยๆ ไต่ขึ้นเพื่อโชว์การจับเทรนด์ของ AI
    const ec = Math.round(210 + wave + drift + (i % 7) * 2);
    rows.push({ id: `demo-${i}`, timestamp: t, ec, tds: Math.round(ec * 0.5) });
  }
  return rows;
}

/* ===================== Classification ===================== */
function classify(row) {
  if (!row) return { label: "-", className: "status-normal", short: "-" };
  if (row.tds < 300) return { label: "ดีมาก", className: "status-good", short: "ดีมาก" };
  if (row.tds <= 500) return { label: "ใช้งานได้", className: "status-normal", short: "ปกติ" };
  if (row.tds <= 800) return { label: "ควรตรวจสอบ", className: "status-warn", short: "ตรวจสอบ" };
  return { label: "ผิดปกติ", className: "status-danger", short: "ผิดปกติ" };
}
function average(rows, key) {
  if (!rows.length) return null;
  return Math.round(rows.reduce((sum, row) => sum + row[key], 0) / rows.length);
}

/* ============================================================
   AI WATER ADVISOR ENGINE
   ============================================================ */

// แปลง TDS → WQI (0-100): TDS ต่ำ = คุณภาพดี (บริบทน้ำดื่ม/ระบบกรอง)
function tdsToScore(tds) {
  const pts = [[0, 100], [150, 96], [300, 88], [500, 72], [800, 48], [1200, 22], [2000, 5]];
  if (tds <= pts[0][0]) return 100;
  if (tds >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
    if (tds >= x0 && tds <= x1) return Math.round(y0 + ((tds - x0) / (x1 - x0)) * (y1 - y0));
  }
  return 50;
}

// linear regression หา slope (หน่วย/ชั่วโมง) ของ series
function regressionSlope(rows, key) {
  const n = rows.length;
  if (n < 3) return { slope: 0, perHour: 0 };
  const t0 = rows[0].timestamp.getTime();
  const xs = rows.map((r) => (r.timestamp.getTime() - t0) / 3600000); // ชั่วโมง
  const ys = rows.map((r) => r[key]);
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  const slope = den === 0 ? 0 : num / den;
  return { slope, perHour: slope };
}

// ตรวจ anomaly: ค่าล่าสุดเบี่ยงจาก mean เกิน 2.5*std
function detectAnomaly(rows, key) {
  if (rows.length < 6) return null;
  const ys = rows.map((r) => r[key]);
  const mean = ys.reduce((a, b) => a + b, 0) / ys.length;
  const std = Math.sqrt(ys.reduce((a, b) => a + (b - mean) ** 2, 0) / ys.length);
  if (std < 1) return null;
  const last = ys[ys.length - 1];
  const z = (last - mean) / std;
  if (Math.abs(z) >= 2.5) return { value: last, mean: Math.round(mean), z: z.toFixed(1), dir: z > 0 ? "พุ่งสูง" : "ตกต่ำ" };
  return null;
}

function gradeFromScore(score) {
  if (score >= 85) return { key: "good", label: "คุณภาพดีเยี่ยม" };
  if (score >= 70) return { key: "normal", label: "ใช้งานได้ดี" };
  if (score >= 45) return { key: "warn", label: "ควรเฝ้าระวัง" };
  return { key: "danger", label: "ต้องตรวจสอบด่วน" };
}

function analyzeWater(rows) {
  if (!rows.length) return null;
  const latest = rows[rows.length - 1];
  const score = tdsToScore(latest.tds);
  const grade = gradeFromScore(score);

  // เทรนด์จาก TDS — เชื่อถือได้ต่อเมื่อมีจุดพอและช่วงเวลายาวพอ (กันการ extrapolate เพี้ยน)
  const reg = regressionSlope(rows, "tds");
  const spanHr = Math.max(0.001, (latest.timestamp - rows[0].timestamp) / 3600000);
  const reliable = rows.length >= 5 && spanHr >= 0.1; // อย่างน้อย 5 จุด และช่วง ≥ 6 นาที
  const totalChange = reg.perHour * spanHr; // การเปลี่ยนแปลงรวมจริงในช่วง (ไม่ extrapolate)
  const base = average(rows, "tds") || latest.tds || 1;
  const pct = (totalChange / base) * 100;
  let dir = "flat";
  if (reliable && reg.perHour > 1.5 && Math.abs(pct) > 3) dir = "up";
  else if (reliable && reg.perHour < -1.5 && Math.abs(pct) > 3) dir = "down";

  const anomaly = detectAnomaly(rows, "tds");

  // headline
  const cls = classify(latest);
  let headline;
  if (!reliable) headline = `ค่า TDS ล่าสุด ${fmt(latest.tds)} ppm · คุณภาพน้ำระดับ “${cls.label}” — ข้อมูลในช่วงนี้ยังน้อย ยังประเมินแนวโน้มไม่ได้`;
  else if (dir === "up") headline = `ค่า TDS อยู่ที่ ${fmt(latest.tds)} ppm และมีแนวโน้ม “สูงขึ้น” ราว ${Math.abs(reg.perHour).toFixed(1)} ppm/ชม. — คุณภาพน้ำอยู่ระดับ “${cls.label}”`;
  else if (dir === "down") headline = `ค่า TDS อยู่ที่ ${fmt(latest.tds)} ppm และกำลัง “ลดลง” ราว ${Math.abs(reg.perHour).toFixed(1)} ppm/ชม. — แนวโน้มดีขึ้น ระดับ “${cls.label}”`;
  else headline = `ค่า TDS ทรงตัวที่ ${fmt(latest.tds)} ppm คุณภาพน้ำอยู่ระดับ “${cls.label}” ในช่วงเวลานี้`;

  // trend object
  const trend = {
    dir,
    text: !reliable ? "ข้อมูลไม่พอประเมินแนวโน้ม (ต้องการ ≥ 5 จุด ในช่วง ≥ 6 นาที)"
        : dir === "up" ? `แนวโน้มสูงขึ้น +${Math.abs(pct).toFixed(1)}% ในช่วงที่เลือก`
        : dir === "down" ? `แนวโน้มลดลง −${Math.abs(pct).toFixed(1)}% ในช่วงที่เลือก`
        : "แนวโน้มทรงตัว ไม่มีการเปลี่ยนแปลงมีนัยสำคัญ",
    perHour: reliable ? reg.perHour : 0,
  };

  // พยากรณ์: อีกกี่ชั่วโมงจะข้ามเกณฑ์ถัดไป
  let forecast = null;
  const nextThreshold = latest.tds < 300 ? 300 : latest.tds <= 500 ? 500 : latest.tds <= 800 ? 800 : null;
  if (dir === "up" && nextThreshold && reg.perHour > 0.5) {
    const hrs = (nextThreshold - latest.tds) / reg.perHour;
    if (hrs > 0 && hrs < 240) forecast = { threshold: nextThreshold, hours: hrs };
  }

  /* ----- สร้างคำแนะนำตามบริบท ----- */
  const recos = [];
  if (anomaly) recos.push({ type: "alert", text: `ตรวจพบค่าผิดปกติ: TDS ${anomaly.dir}ถึง ${fmt(anomaly.value)} ppm (เบี่ยงจากค่าเฉลี่ย ${fmt(anomaly.mean)} ppm) — ตรวจสอบเซนเซอร์/การปนเปื้อนเฉียบพลัน` });

  if (latest.tds < 50) {
    recos.push({ type: "watch", text: "ค่า TDS ต่ำมาก น้ำเกือบบริสุทธิ์ (เช่นน้ำ RO) — หากใช้ดื่ม ควรพิจารณาเติมแร่ธาตุ (remineralize)" });
  } else if (latest.tds < 300) {
    recos.push({ type: "tip", text: "คุณภาพน้ำดีมาก ไส้กรองทำงานปกติ — บำรุงรักษาตามรอบและบันทึกค่าอ้างอิงไว้เปรียบเทียบ" });
  } else if (latest.tds <= 500) {
    recos.push({ type: "tip", text: "ค่าอยู่ในเกณฑ์ใช้งานได้ — ติดตามแนวโน้มต่อเนื่อง หากค่อยๆ สูงขึ้นอาจเริ่มเป็นสัญญาณไส้กรองเสื่อม" });
  } else if (latest.tds <= 800) {
    recos.push({ type: "watch", text: "ค่า TDS เริ่มสูง — ตรวจสภาพไส้กรอง/เมมเบรน RO และล้าง pre-filter ตะกอนและคาร์บอน" });
  } else {
    recos.push({ type: "alert", text: "ค่า TDS สูงผิดปกติ — แนะนำหยุดใช้น้ำเพื่อบริโภคชั่วคราว และเปลี่ยนเมมเบรน RO / ตรวจแหล่งน้ำต้นทาง" });
  }

  if (dir === "up") recos.push({ type: "watch", text: `แนวโน้มสูงขึ้นต่อเนื่อง ${reg.perHour.toFixed(1)} ppm/ชม. — เฝ้าระวังและเตรียมแผนเปลี่ยนไส้กรองก่อนถึงเกณฑ์ถัดไป` });
  if (forecast) recos.push({ type: "watch", text: `หากแนวโน้มคงเดิม คาด TDS จะแตะ ${fmt(forecast.threshold)} ppm ภายในประมาณ ${forecast.hours < 1 ? Math.round(forecast.hours * 60) + " นาที" : forecast.hours.toFixed(1) + " ชั่วโมง"}` });
  if (dir === "down") recos.push({ type: "tip", text: "แนวโน้มดีขึ้น — การบำรุงรักษาหรือการเปลี่ยนไส้กรองล่าสุดได้ผล ติดตามให้คงที่ต่อไป" });

  // ความสม่ำเสมอของข้อมูล
  if (rows.length < 5) recos.push({ type: "watch", text: "ข้อมูลในช่วงนี้ยังน้อย ผลวิเคราะห์อาจคลาดเคลื่อน — ลองขยายช่วงเวลาเพื่อความแม่นยำ" });

  return { score, grade, headline, trend, recos: recos.slice(0, 5), latest, anomaly };
}

function renderAdvisor(rows, isDemo) {
  const a = analyzeWater(rows);
  if (!a) return;

  // gauge
  const circ = 251.3; // ความยาวครึ่งวงกลม r=80
  els.gaugeFill.style.strokeDashoffset = String(circ - (circ * a.score) / 100);
  const angle = Math.PI * (1 - a.score / 100); // 180° → 0°
  const kx = 100 + 80 * Math.cos(angle);
  const ky = 110 - 80 * Math.sin(angle);
  els.gaugeKnob.setAttribute("cx", kx.toFixed(1));
  els.gaugeKnob.setAttribute("cy", ky.toFixed(1));
  animateNumber(els.aiScore, a.score);

  els.aiGrade.textContent = a.grade.label;
  els.aiGrade.className = `ai-grade ${a.grade.key}`;
  els.aiHeadline.textContent = a.headline;

  // trend
  const icon = a.trend.dir === "up" ? "↑" : a.trend.dir === "down" ? "↓" : "→";
  els.aiTrend.className = `ai-trend ${a.trend.dir}`;
  els.aiTrend.innerHTML = `<span class="trend-ico">${icon}</span><div><b>เทรนด์ TDS</b> <span>${a.trend.text}</span></div>`;

  // recommendations
  els.aiRecommendations.innerHTML = a.recos
    .map((r) => `<li class="${r.type}">${r.text}</li>`)
    .join("");

  els.aiUpdated.textContent = `${isDemo ? "Demo · " : ""}อัปเดต ${formatTime(a.latest.timestamp)} · จาก ${fmt(rows.length)} จุดข้อมูล`;
}

function animateNumber(el, target) {
  // เขียนค่าจริงทันที กันกรณี requestAnimationFrame ถูกหยุด (แท็บพื้นหลัง/ลดการเคลื่อนไหว)
  el.textContent = Math.round(target);
  el.dataset.val = String(target);
  if (document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const start = 0;
  const dur = 700, t0 = performance.now();
  function step(now) {
    const p = Math.min(1, (now - t0) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = Math.round(start + (target - start) * eased);
    if (p < 1) requestAnimationFrame(step);
    else el.dataset.val = String(target);
  }
  requestAnimationFrame(step);
}

/* ===================== Summary + Trend chips ===================== */
function trendChip(rows, key, el) {
  if (rows.length < 4) { el.textContent = "—"; el.className = "metric-chip"; return; }
  const reg = regressionSlope(rows, key);
  const base = average(rows, key) || 1;
  const spanHr = Math.max(0.001, (rows[rows.length - 1].timestamp - rows[0].timestamp) / 3600000);
  const pct = (reg.perHour * spanHr / base) * 100;
  if (Math.abs(pct) < 2) { el.textContent = "ทรงตัว"; el.className = "metric-chip flat"; }
  else if (pct > 0) { el.textContent = `▲ ${Math.abs(pct).toFixed(1)}%`; el.className = "metric-chip up"; }
  else { el.textContent = `▼ ${Math.abs(pct).toFixed(1)}%`; el.className = "metric-chip down"; }
}

function updateSummary(rows, isDemo = false) {
  const latest = rows[rows.length - 1];
  els.ecValue.textContent = latest ? fmt(latest.ec) : "--";
  els.tdsValue.textContent = latest ? fmt(latest.tds) : "--";
  els.lastUpdate.textContent = latest ? formatDate(latest.timestamp) : "--";
  els.sampleCount.textContent = `${fmt(rows.length)} records${isDemo ? " (demo)" : ""}`;

  const avgEc = average(rows, "ec");
  const avgTds = average(rows, "tds");
  els.avgEc.textContent = avgEc === null ? "--" : `${fmt(avgEc)}`;
  els.avgTds.textContent = avgTds === null ? "--" : `${fmt(avgTds)}`;

  trendChip(rows, "ec", els.ecTrendChip);
  trendChip(rows, "tds", els.tdsTrendChip);

  drawSpark(els.ecSpark, rows, "ec", COLORS.ec);
  drawSpark(els.tdsSpark, rows, "tds", COLORS.tds);

  renderAdvisor(rows, isDemo);
}

/* ===================== Table + Pagination ===================== */
let tableRowsCache = []; // ข้อมูลเรียงใหม่→เก่า สำหรับแบ่งหน้า

function renderTable(rows, resetPage = true) {
  tableRowsCache = [...rows].reverse(); // ใหม่สุดอยู่บน
  if (resetPage) tablePage = 1;
  renderTablePage();
}

function renderTablePage() {
  const total = tableRowsCache.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (tablePage > totalPages) tablePage = totalPages;
  if (tablePage < 1) tablePage = 1;

  const startIdx = (tablePage - 1) * PAGE_SIZE;
  const pageRows = tableRowsCache.slice(startIdx, startIdx + PAGE_SIZE);

  els.readingsTable.innerHTML = pageRows
    .map((row) => {
      const status = classify(row);
      return `<tr><td>${formatDate(row.timestamp)}</td><td>${fmt(row.ec)}</td><td>${fmt(row.tds)}</td><td><span class="status-pill ${status.className}">${status.short}</span></td></tr>`;
    })
    .join("");

  // อัปเดตตัวควบคุมหน้า
  els.pagerPages.textContent = `${tablePage} / ${totalPages}`;
  els.pagerInfo.textContent = total === 0
    ? "ไม่มีข้อมูล"
    : `แสดง ${fmt(startIdx + 1)}–${fmt(startIdx + pageRows.length)} จาก ${fmt(total)} รายการ`;
  els.pagerPrev.disabled = tablePage <= 1;
  els.pagerNext.disabled = tablePage >= totalPages;
}

function changePage(delta) {
  tablePage += delta;
  renderTablePage();
}

/* ===================== Sparkline ===================== */
function drawSpark(canvas, rows, key, color) {
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = rect.width || 240, h = rect.height || 48;
  canvas.width = w * dpr; canvas.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (rows.length < 2) return;

  const data = rows.slice(-40).map((r) => r[key]);
  const min = Math.min(...data), max = Math.max(...data);
  const pad = 4;
  const x = (i) => pad + (i / (data.length - 1)) * (w - pad * 2);
  const y = (v) => h - pad - ((v - min) / (max - min || 1)) * (h - pad * 2);

  const pts = data.map((v, i) => [x(i), y(v)]);
  // area
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, color + "55");
  grad.addColorStop(1, color + "00");
  ctx.beginPath();
  strokeSmooth(ctx, pts);
  ctx.lineTo(pts[pts.length - 1][0], h); ctx.lineTo(pts[0][0], h); ctx.closePath();
  ctx.fillStyle = grad; ctx.fill();
  // line
  ctx.beginPath(); strokeSmooth(ctx, pts);
  ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.stroke();
  // last dot
  ctx.beginPath(); ctx.arc(pts[pts.length - 1][0], pts[pts.length - 1][1], 2.6, 0, Math.PI * 2);
  ctx.fillStyle = color; ctx.fill();
}

// วาดเส้นโค้ง smooth ผ่านชุดจุด (Catmull-Rom → Bezier)
function strokeSmooth(ctx, pts) {
  if (pts.length < 2) return;
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    ctx.bezierCurveTo(c1x, c1y, c2x, c2y, p2[0], p2[1]);
  }
}

/* ===================== Main Chart ===================== */
function drawChart(rows, hoverIndex = null) {
  const canvas = els.chart;
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const W = rect.width, H = rect.height;
  canvas.width = W * dpr; canvas.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  els.emptyChart.classList.toggle("hidden", rows.length > 0);
  if (!rows.length) { chartGeom = null; return; }

  const css = getComputedStyle(document.body);
  const gridLine = css.getPropertyValue("--grid-line").trim() || "rgba(0,0,0,0.08)";
  const muted = css.getPropertyValue("--faint").trim() || "#8da3ba";

  const pad = { top: 22, right: 20, bottom: 40, left: 52 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const values = rows.flatMap((r) => [r.ec, r.tds]);
  const minV = Math.max(0, Math.floor(Math.min(...values) * 0.82));
  const maxV = Math.ceil(Math.max(...values) * 1.16) || 1;
  const t0 = rows[0].timestamp.getTime();
  const t1 = rows[rows.length - 1].timestamp.getTime();
  const span = Math.max(1, t1 - t0);

  const X = (r) => pad.left + ((r.timestamp.getTime() - t0) / span) * plotW;
  const Y = (v) => pad.top + (1 - (v - minV) / (maxV - minV || 1)) * plotH;

  // grid + y labels
  ctx.strokeStyle = gridLine; ctx.fillStyle = muted; ctx.lineWidth = 1;
  ctx.font = "12px Inter, Sarabun, sans-serif"; ctx.textBaseline = "middle";
  for (let i = 0; i <= 4; i++) {
    const py = pad.top + (plotH / 4) * i;
    const val = Math.round(maxV - ((maxV - minV) / 4) * i);
    ctx.beginPath(); ctx.moveTo(pad.left, py); ctx.lineTo(W - pad.right, py); ctx.stroke();
    ctx.textAlign = "right"; ctx.fillText(fmt(val), pad.left - 10, py);
  }
  // x labels
  ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
  const ticks = Math.min(6, rows.length);
  for (let i = 0; i < ticks; i++) {
    const r = rows[Math.floor((rows.length - 1) * (i / Math.max(1, ticks - 1)))];
    ctx.fillText(formatTime(r.timestamp), X(r), H - 14);
  }

  // วาดเส้น+area แบบ smooth
  function series(key, color, glow) {
    const pts = rows.map((r) => [X(r), Y(r[key])]);
    // area fill
    const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
    grad.addColorStop(0, glow);
    grad.addColorStop(1, color + "00");
    ctx.beginPath(); strokeSmooth(ctx, pts);
    ctx.lineTo(pts[pts.length - 1][0], pad.top + plotH);
    ctx.lineTo(pts[0][0], pad.top + plotH); ctx.closePath();
    ctx.fillStyle = grad; ctx.fill();
    // line (glow เฉพาะชุดข้อมูลไม่ใหญ่ เพื่อประสิทธิภาพ)
    ctx.save();
    if (rows.length <= 400) { ctx.shadowColor = color; ctx.shadowBlur = 8; }
    ctx.beginPath(); strokeSmooth(ctx, pts);
    ctx.strokeStyle = color; ctx.lineWidth = 2.6; ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.stroke();
    ctx.restore();
    // last point
    const last = pts[pts.length - 1];
    ctx.beginPath(); ctx.arc(last[0], last[1], 4, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
    ctx.beginPath(); ctx.arc(last[0], last[1], 7, 0, Math.PI * 2); ctx.strokeStyle = glow; ctx.lineWidth = 3; ctx.stroke();
    return pts;
  }
  const ecPts = series("ec", COLORS.ec, COLORS.ecGlow);
  const tdsPts = series("tds", COLORS.tds, COLORS.tdsGlow);

  // hover crosshair + markers
  if (hoverIndex !== null && rows[hoverIndex]) {
    const hx = ecPts[hoverIndex][0];
    ctx.save();
    ctx.strokeStyle = muted; ctx.globalAlpha = 0.5; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(hx, pad.top); ctx.lineTo(hx, pad.top + plotH); ctx.stroke();
    ctx.restore();
    [[ecPts[hoverIndex], COLORS.ec], [tdsPts[hoverIndex], COLORS.tds]].forEach(([p, c]) => {
      ctx.beginPath(); ctx.arc(p[0], p[1], 5, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill();
      ctx.beginPath(); ctx.arc(p[0], p[1], 5, 0, Math.PI * 2); ctx.strokeStyle = c; ctx.lineWidth = 3; ctx.stroke();
    });
  }

  chartGeom = { rows, xOf: (i) => ecPts[i][0], pad, plotW, plotH, W, H };
}

/* hover interaction — coalesce กับ rAF และ redraw เฉพาะเมื่อจุดเปลี่ยน */
let hoverIndex = null, hoverRAF = 0, pendingMX = 0;
function onChartMove(e) {
  if (!chartGeom || !chartGeom.rows.length) return;
  const rect = els.chart.getBoundingClientRect();
  pendingMX = e.clientX - rect.left;
  if (hoverRAF) return;
  hoverRAF = requestAnimationFrame(() => {
    hoverRAF = 0;
    if (!chartGeom || !chartGeom.rows.length) return;
    // หา index ที่ใกล้ที่สุด
    let best = 0, bestD = Infinity;
    for (let i = 0; i < chartGeom.rows.length; i++) {
      const d = Math.abs(chartGeom.xOf(i) - pendingMX);
      if (d < bestD) { bestD = d; best = i; }
    }
    const row = chartGeom.rows[best];
    const cls = classify(row);
    const tip = els.chartTooltip;
    const px = chartGeom.xOf(best);
    // ย้าย tooltip ทุกครั้ง แต่ redraw canvas เฉพาะเมื่อจุดเปลี่ยน
    if (best !== hoverIndex) {
      hoverIndex = best;
      drawChart(currentRows, best);
      tip.innerHTML = `<div class="tt-time">${formatDate(row.timestamp)}</div>
        <div class="tt-row"><i style="background:${COLORS.ec}"></i>EC <b>${fmt(row.ec)}</b> µS/cm</div>
        <div class="tt-row"><i style="background:${COLORS.tds}"></i>TDS <b>${fmt(row.tds)}</b> ppm · ${cls.short}</div>`;
    }
    tip.classList.add("show");
    tip.style.left = `${Math.min(Math.max(px, 70), chartGeom.W - 70)}px`;
    tip.style.top = `${chartGeom.pad.top + 6}px`;
  });
}
function onChartLeave() {
  els.chartTooltip.classList.remove("show");
  hoverIndex = null;
  drawChart(currentRows, null);
}

/* ===================== Connection state ===================== */
function setConnection(text, mode = "loading") {
  els.connectionState.innerHTML = `<i class="pulse"></i>${text}`;
  els.connectionState.className = "live-indicator" + (mode === "error" ? " error" : mode === "loading" ? " loading" : "");
}

/* ===================== Load ===================== */
function getSelectedWindow() {
  const now = new Date();
  if (currentRange === "custom") {
    return { start: new Date(els.startInput.value), end: new Date(els.endInput.value), label: "ช่วงเวลาที่เลือกเอง" };
  }
  return { start: new Date(now.getTime() - rangeMap[currentRange].ms), end: now, label: rangeMap[currentRange].label };
}

async function loadDashboard(resetTablePage = true) {
  const { start, end, label } = getSelectedWindow();
  els.rangeLabel.textContent = label;
  setConnection("Loading", "loading");
  try {
    let rows = await fetchReadings(start, end);
    if (rows.length) {
      // มีข้อมูลในช่วงที่เลือก
      currentRows = rows;
      setConnection("Live", "live");
      els.rangeLabel.textContent = label;
      updateSummary(currentRows, false);
    } else {
      // ช่วงที่เลือกว่าง → ดึงค่าล่าสุดจาก Firebase มาแสดงแทน
      const latest = await fetchLatest(200);
      if (latest.length) {
        currentRows = latest;
        setConnection("Live", "live");
        const newest = latest[latest.length - 1].timestamp;
        els.rangeLabel.textContent = `ไม่มีข้อมูลในช่วงที่เลือก · แสดง ${fmt(latest.length)} ค่าล่าสุดจาก Firebase (ถึง ${formatDate(newest)})`;
        updateSummary(currentRows, false);
      } else {
        // ไม่มีข้อมูลเลยใน collection → ใช้ demo
        currentRows = buildDemoData(start, end);
        setConnection("Demo data", "error");
        updateSummary(currentRows, true);
      }
    }
  } catch (error) {
    console.warn(error);
    currentRows = buildDemoData(start, end);
    setConnection("Demo data", "error");
    updateSummary(currentRows, true);
  }
  drawChart(currentRows);
  renderTable(currentRows, resetTablePage);
}

/* ===================== CSV ===================== */
function downloadCsv() {
  const header = "timestamp,ec_uS_cm,tds_ppm,status\n";
  const rows = currentRows.map((row) => `${row.timestamp.toISOString()},${row.ec},${row.tds},${classify(row).short}`);
  const blob = new Blob([header + rows.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = `aquasense-readings-${new Date().toISOString().slice(0, 19)}.csv`;
  link.click(); URL.revokeObjectURL(url);
}

/* ===================== Theme ===================== */
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  try { localStorage.setItem("aqua-theme", theme); } catch (e) {}
  // redraw canvas สีปรับตามธีม
  drawChart(currentRows);
  drawSpark(els.ecSpark, currentRows, "ec", COLORS.ec);
  drawSpark(els.tdsSpark, currentRows, "tds", COLORS.tds);
}

/* ===================== Init ===================== */
function init() {
  let saved = "light";
  try { saved = localStorage.getItem("aqua-theme") || (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"); } catch (e) {}
  document.documentElement.setAttribute("data-theme", saved);

  const now = new Date();
  els.endInput.value = toLocalInputValue(now);
  els.startInput.value = toLocalInputValue(new Date(now.getTime() - rangeMap[currentRange].ms));

  els.rangeButtons.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-range]");
    if (!button) return;
    currentRange = button.dataset.range;
    els.rangeButtons.querySelectorAll("button").forEach((b) => b.classList.remove("selected"));
    button.classList.add("selected");
    const selected = rangeMap[currentRange];
    const end = new Date();
    els.endInput.value = toLocalInputValue(end);
    els.startInput.value = toLocalInputValue(new Date(end.getTime() - selected.ms));
    loadDashboard();
  });

  els.applyCustomBtn.addEventListener("click", () => {
    currentRange = "custom";
    els.rangeButtons.querySelectorAll("button").forEach((b) => b.classList.remove("selected"));
    loadDashboard();
  });

  els.refreshBtn.addEventListener("click", loadDashboard);
  els.downloadBtn.addEventListener("click", downloadCsv);
  els.pagerPrev.addEventListener("click", () => changePage(-1));
  els.pagerNext.addEventListener("click", () => changePage(1));
  els.themeToggle.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
  });

  els.chart.addEventListener("mousemove", onChartMove);
  els.chart.addEventListener("mouseleave", onChartLeave);

  let rAF;
  window.addEventListener("resize", () => {
    cancelAnimationFrame(rAF);
    rAF = requestAnimationFrame(() => {
      drawChart(currentRows);
      drawSpark(els.ecSpark, currentRows, "ec", COLORS.ec);
      drawSpark(els.tdsSpark, currentRows, "tds", COLORS.tds);
    });
  });

  loadDashboard();
  // auto-refresh ทุก 30 วินาที (เหมือน live dashboard) — คงหน้าตารางที่ผู้ใช้ดูอยู่
  setInterval(() => { if (currentRange !== "custom") loadDashboard(false); }, 30000);
}

init();
