// js/lactate-zones.js — Lactate curve SVG & training zones
import { analyzeTest } from "./physiology.js";

export function renderLactateZonesTab(container, test) {
  const analysis = analyzeTest(test);
  const unit = test.modality === "cycling" ? "Watt" : "km/t";
  const steps = (analysis.enrichedSteps || []).filter((s) => Number.isFinite(Number(s.intensity)));
  const zoneRows = analysis.zones.map((z) => `
    <div class="zone-row">
      <div><strong>${z.zone}</strong><br/><span class="help-text">${z.name}</span></div>
      <div class="zone-bar-track"><div class="zone-bar-fill" style="width:${z.pct}%;background:${z.color};"></div></div>
      <div style="text-align:right"><strong>${z.hrRange}</strong><br/><span class="help-text">${z.intensityRange || "–"}</span></div>
    </div>`).join("");

  container.innerHTML = `
    <div class="grid-2col">
      <div class="chart-card">
        <div class="chart-header">
          <h2 class="chart-title">Laktat &amp; Puls over intensitet (${unit})</h2>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:#dc2626"></span>Laktat</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#0f5c8a"></span>Puls</span>
          </div>
        </div>
        ${buildSvg(steps, unit)}
      </div>
      <div class="card">
        <div class="card-header">
          <div>
            <h2>Træningszoner</h2>
            <p class="card-sub">${analysis.zoneMode === "lactate_thresholds" ? "Baseret på LT1 & LT2" : "Maxpuls-zoner (fallback)"}</p>
          </div>
          <span class="badge ${analysis.zoneMode === "lactate_thresholds" ? "badge-success" : "badge-warning"}">${analysis.zoneMode === "lactate_thresholds" ? "LT1/LT2" : "HRmax"}</span>
        </div>
        <div class="card-body"><div class="zone-list">${zoneRows}</div></div>
      </div>
    </div>`;
}

function buildSvg(steps, unit) {
  if (!steps.length) return `<p class="help-text">Ingen trin med intensitet.</p>`;
  const w = 620, h = 300, padL = 44, padR = 50, padT = 18, padB = 38;
  const pw = w - padL - padR, ph = h - padT - padB;
  const xs = steps.map((s) => Number(s.intensity));
  const minX = Math.min(...xs), maxX = Math.max(...xs), spanX = maxX - minX || 1;
  const lacts = steps.map((s) => Number(s.lactate)).filter((v) => Number.isFinite(v));
  const maxLac = Math.max(6, ...(lacts.length ? lacts : [6])) * 1.1;
  const hrs = steps.map((s) => Number(s.hr)).filter((v) => Number.isFinite(v) && v > 0);
  const minHr = Math.max(60, Math.min(...(hrs.length ? hrs : [100])) - 10);
  const maxHr = Math.max(180, ...(hrs.length ? hrs : [200])) + 5;
  const xPos = (v) => padL + ((v - minX) / spanX) * pw;
  const yLac = (v) => padT + ph - (v / maxLac) * ph;
  const yHr = (v) => padT + ph - ((v - minHr) / Math.max(1, maxHr - minHr)) * ph;

  const line = (ext, yFn, color) => {
    const pts = steps.map((s) => {
      const y = ext(s);
      return typeof y === "number" && Number.isFinite(y) ? `${xPos(Number(s.intensity)).toFixed(1)},${yFn(y).toFixed(1)}` : null;
    }).filter(Boolean);
    return pts.length >= 2 ? `<polyline fill="none" stroke="${color}" stroke-width="2.5" points="${pts.join(" ")}" />` : "";
  };

  return `<svg viewBox="0 0 ${w} ${h}" class="svg-chart">
    <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ph}" stroke="#cbd5e1" />
    <line x1="${padL}" y1="${padT + ph}" x2="${w - padR}" y2="${padT + ph}" stroke="#cbd5e1" />
    <text x="${padL - 6}" y="${padT + 10}" text-anchor="end" font-size="10" fill="#dc2626">${maxLac.toFixed(1)} mM</text>
    <text x="${w - padR + 6}" y="${padT + 10}" text-anchor="start" font-size="10" fill="#0f5c8a">${Math.round(maxHr)} bpm</text>
    ${line((s) => Number(s.hr), yHr, "#0f5c8a")}
    ${line((s) => Number(s.lactate), yLac, "#dc2626")}
    ${steps.map((s) => `<text x="${xPos(Number(s.intensity)).toFixed(1)}" y="${h - 10}" text-anchor="middle" font-size="10" fill="#475569">${Number(s.intensity)} ${unit}</text>`).join("")}
  </svg>`;
}
