// js/views/comparison-view.js — Sammenligning af 1–3 tests med grafer og tabel
import { analyzeTest } from "../physiology.js";

const COLORS = ["#0f5c8a", "#147a6e", "#d97706"];

export function renderComparisonPage({ athlete, activeTestId }) {
  const container = document.getElementById("comparisonPageContent");
  const tests = (athlete?.tests || []).slice(0, 3);
  if (!tests.length) {
    container.innerHTML = `<div class="card"><div class="card-body">Ingen tests at sammenligne.</div></div>`;
    return;
  }

  const analyzed = tests.map((t, idx) => ({ test: t, analysis: analyzeTest(t), color: COLORS[idx % COLORS.length] }));

  container.innerHTML = `
    <div class="grid-2col mb-16">
      <div class="chart-card">
        <div class="chart-header">
          <h2 class="chart-title">Laktatkurver på tværs af tests (1–3)</h2>
          <div class="chart-legend">
            ${analyzed.map(({ test, color }) => `<span class="legend-item"><span class="legend-swatch" style="background:${color}"></span>${esc(test.label || `Test ${test.testNumber}`)}</span>`).join("")}
          </div>
        </div>
        ${buildCompareSvg(analyzed, (s) => Number(s.lactate), "mmol/L")}
      </div>

      <div class="chart-card">
        <div class="chart-header">
          <h2 class="chart-title">VO2 (L/min) på tværs af tests (1–3)</h2>
          <div class="chart-legend">
            ${analyzed.map(({ test, color }) => `<span class="legend-item"><span class="legend-swatch" style="background:${color}"></span>${esc(test.label || `Test ${test.testNumber}`)}</span>`).join("")}
          </div>
        </div>
        ${buildCompareSvg(analyzed, (s) => typeof s.metrics.vo2Lmin === "number" ? s.metrics.vo2Lmin : null, "L/min")}
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h2>Nøgletal &amp; kropsvægt pr. test</h2></div>
      <div class="card-body table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th>Nøgletal</th>
              ${analyzed.map(({ test }) => `<th>${esc(test.label || `Test ${test.testNumber}`)} ${test.id === activeTestId ? '<span class="badge badge-success">Aktiv</span>' : ""}</th>`).join("")}
            </tr>
          </thead>
          <tbody>
            <tr><td><strong>Dato</strong></td>${analyzed.map(({ test }) => `<td>${esc(test.date || "–")}</td>`).join("")}</tr>
            <tr><td><strong>Vægt ved test</strong></td>${analyzed.map(({ test }) => `<td><strong>${test.sessionMetrics?.weightKg ?? "–"} kg</strong></td>`).join("")}</tr>
            <tr><td><strong>Kondital</strong></td>${analyzed.map(({ analysis }) => `<td><strong>${analysis.kondital !== null ? `${analysis.kondital.toFixed(1)} ml/kg/min` : "–"}</strong></td>`).join("")}</tr>
            <tr><td><strong>VO2max</strong></td>${analyzed.map(({ analysis }) => `<td>${analysis.vo2MaxLmin !== null ? `${analysis.vo2MaxLmin.toFixed(2)} L/min` : "–"}</td>`).join("")}</tr>
            <tr><td><strong>Maks. laktat</strong></td>${analyzed.map(({ analysis }) => `<td>${analysis.peakLactate !== null ? `${analysis.peakLactate.toFixed(1)} mmol/L` : "–"}</td>`).join("")}</tr>
            <tr><td><strong>Peak Watt</strong></td>${analyzed.map(({ analysis }) => `<td>${analysis.peakWatt !== null ? `${analysis.peakWatt} W` : "–"}</td>`).join("")}</tr>
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function buildCompareSvg(analyzed, valFn, yLabel) {
  const allPts = analyzed.flatMap(({ analysis }) =>
    (analysis.enrichedSteps || [])
      .filter((s) => Number.isFinite(Number(s.intensity)))
      .map((s) => ({ x: Number(s.intensity), y: valFn(s) }))
      .filter((p) => typeof p.y === "number" && Number.isFinite(p.y))
  );

  if (!allPts.length) return `<p class="help-text">Ingen målepunkter til grafen endnu.</p>`;

  const w = 600, h = 270, padL = 46, padR = 20, padT = 18, padB = 36;
  const pw = w - padL - padR, ph = h - padT - padB;
  const minX = Math.min(...allPts.map((p) => p.x));
  const maxX = Math.max(...allPts.map((p) => p.x));
  const spanX = maxX - minX || 1;
  const maxY = Math.max(...allPts.map((p) => p.y)) * 1.12 || 1;

  const xPos = (x) => padL + ((x - minX) / spanX) * pw;
  const yPos = (y) => padT + ph - (y / maxY) * ph;

  const seriesSvg = analyzed.map(({ analysis, color }) => {
    const pts = (analysis.enrichedSteps || [])
      .filter((s) => Number.isFinite(Number(s.intensity)))
      .map((s) => {
        const y = valFn(s);
        return typeof y === "number" && Number.isFinite(y) ? { x: Number(s.intensity), y } : null;
      })
      .filter(Boolean);
    if (!pts.length) return "";
    const poly = pts.length >= 2
      ? `<polyline fill="none" stroke="${color}" stroke-width="2.5" points="${pts.map((p) => `${xPos(p.x).toFixed(1)},${yPos(p.y).toFixed(1)}`).join(" ")}" />`
      : "";
    const dots = pts.map((p) => `<circle cx="${xPos(p.x).toFixed(1)}" cy="${yPos(p.y).toFixed(1)}" r="4.5" fill="${color}" />`).join("");
    return poly + dots;
  }).join("");

  return `
    <svg viewBox="0 0 ${w} ${h}" class="svg-chart">
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ph}" stroke="#cbd5e1" />
      <line x1="${padL}" y1="${padT + ph}" x2="${w - padR}" y2="${padT + ph}" stroke="#cbd5e1" />
      <text x="${padL - 6}" y="${padT + 10}" text-anchor="end" font-size="10" fill="#475569">${maxY.toFixed(1)} ${yLabel}</text>
      <text x="${padL - 6}" y="${padT + ph}" text-anchor="end" font-size="10" fill="#475569">0</text>
      ${seriesSvg}
    </svg>`;
}

function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"); }
