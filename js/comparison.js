// js/comparison.js — Side-by-side comparison of 1–3 tests
import { analyzeTest } from "./physiology.js";

export function renderComparisonTab(container, athlete, activeTestId) {
  const tests = (athlete?.tests || []).slice(0, 3);
  if (!tests.length) {
    container.innerHTML = `<div class="card"><div class="card-body">Ingen tests fundet.</div></div>`;
    return;
  }
  const analyzed = tests.map((t) => ({ test: t, analysis: analyzeTest(t) }));
  const headerCols = analyzed.map(({ test }) => `<th>${escapeHtml(test.label || `Test ${test.testNumber}`)}<br/><span class="badge ${test.id === activeTestId ? "badge-success" : "badge-neutral"}">${test.date || ""}</span></th>`).join("");
  const kpiCards = analyzed.map(({ test, analysis }) => `
    <div class="kpi-card">
      <div class="kpi-label">${escapeHtml(test.label || `Test ${test.testNumber}`)}</div>
      <div class="kpi-value">${analysis.kondital !== null ? `${analysis.kondital.toFixed(1)} <span style="font-size:12px;font-weight:600">ml/kg/min</span>` : "–"}</div>
      <div class="kpi-sub">VO2max: ${analysis.vo2MaxLmin !== null ? `${analysis.vo2MaxLmin.toFixed(2)} L/min` : "–"} · HRmax: ${Math.round(analysis.maxHr)} bpm</div>
    </div>`).join("");

  const rows = [
    ["Modalitet", analyzed.map(({ test }) => (test.modality === "cycling" ? "Cykling (Watt)" : "Løb (km/t)"))],
    ["Vægt", analyzed.map(({ test }) => (test.athlete?.weightKg ? `${test.athlete.weightKg} kg` : "–"))],
    ["Kondital", analyzed.map(({ analysis }) => (analysis.kondital !== null ? `${analysis.kondital.toFixed(1)} ml/kg/min` : "–"))],
    ["VO2 (top)", analyzed.map(({ analysis }) => (analysis.vo2MaxLmin !== null ? `${analysis.vo2MaxLmin.toFixed(2)} L/min` : "–"))],
    ["Maxpuls", analyzed.map(({ analysis }) => `${Math.round(analysis.maxHr)} bpm`)],
    ["Maks. laktat", analyzed.map(({ analysis }) => (analysis.peakLactate !== null ? `${analysis.peakLactate.toFixed(1)} mmol/L` : "–"))],
    ["LT1", analyzed.map(({ analysis, test }) => fmtTh(analysis.lt1, test.modality))],
    ["LT2", analyzed.map(({ analysis, test }) => fmtTh(analysis.lt2, test.modality))]
  ];

  container.innerHTML = `
    <div class="kpi-grid mb-16">${kpiCards}</div>
    <div class="card">
      <div class="card-header"><h2>Sammenligning af ${tests.length} test${tests.length > 1 ? "s" : ""} — ${escapeHtml(athlete.name)}</h2></div>
      <div class="card-body table-responsive">
        <table class="data-table">
          <thead><tr><th>Nøgletal</th>${headerCols}</tr></thead>
          <tbody>${rows.map(([lbl, vals]) => `<tr><td><strong>${lbl}</strong></td>${vals.map((v) => `<td>${v}</td>`).join("")}</tr>`).join("")}</tbody>
        </table>
      </div>
    </div>`;
}

function fmtTh(th, mod) {
  if (!th) return "Ikke sat";
  const u = mod === "cycling" ? "W" : "km/t";
  const p = [];
  if (typeof th.intensity === "number") p.push(`${th.intensity.toFixed(1)} ${u}`);
  if (typeof th.hr === "number") p.push(`${Math.round(th.hr)} bpm`);
  return p.length ? p.join(" / ") : "Ikke sat";
}

function escapeHtml(s) {
  return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
