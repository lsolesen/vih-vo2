// js/views/lactate-view.js — Laktatkurve med prik ved ALLE målinger + laktatforslag fra regnearket + zoner
import { analyzeTest } from "../physiology.js";

export function renderLactatePage({ test, onSave }) {
  const container = document.getElementById("lactateContent") || document.getElementById("lactatePageContent");
  if (!container || !test) return;

  const analysis = analyzeTest(test);
  const unit = test.modality === "cycling" ? "Watt" : "km/t";
  const steps = (analysis.enrichedSteps || []).filter((s) => Number.isFinite(Number(s.intensity)));

  const suggestionCards = analysis.suggestions.length
    ? analysis.suggestions.map((sg) => `
        <div class="suggestion-box">
          <strong>${esc(sg.label)}</strong>
          <div class="kpi-value" style="font-size:15px">${sg.intensity.toFixed(2)} ${unit}</div>
          <div class="help-text">Laktat: ${sg.lactate.toFixed(2)} mM · Puls: ${sg.hr ? `${Math.round(sg.hr)} bpm` : "–"}</div>
          <div class="btn-group mt-8">
            <button type="button" class="btn btn-ghost btn-sm apply-sugg-lt1" data-int="${sg.intensity.toFixed(2)}" data-lac="${sg.lactate.toFixed(2)}" data-hr="${sg.hr ? Math.round(sg.hr) : ""}">Sæt LT1</button>
            <button type="button" class="btn btn-ghost btn-sm apply-sugg-lt2" data-int="${sg.intensity.toFixed(2)}" data-lac="${sg.lactate.toFixed(2)}" data-hr="${sg.hr ? Math.round(sg.hr) : ""}">Sæt LT2</button>
          </div>
        </div>`).join("")
    : `<p class="help-text">Indtast laktat og intensitet på mindst 2 trin for at beregne tærselforslag.</p>`;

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
          <h2 class="chart-title">Laktatkurve &amp; Puls (prik ved alle målinger)</h2>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:#dc2626"></span>Laktat (alle målinger)</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#0f5c8a"></span>Puls (alle målinger)</span>
          </div>
        </div>
        ${buildLactateSvgWithAllDots(steps, unit, analysis.lt1, analysis.lt2)}

        <div class="divider"></div>
        <h3>Laktatforslag ud fra kurven (regnearksmetoder)</h3>
        <div class="suggestion-pill-grid mt-8">${suggestionCards}</div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2>Træningszoner</h2>
            <p class="card-sub">
              Aktiv model: <strong>${analysis.zoneMode === "lactate_thresholds" ? "LT1 / LT2 tærskelzoner" : "Maxpuls-zoner (fallback når LT1/LT2 ikke er sat)"}</strong>
            </p>
          </div>
          <span class="badge ${analysis.zoneMode === "lactate_thresholds" ? "badge-success" : "badge-warning"}">
            ${analysis.zoneMode === "lactate_thresholds" ? "LT1/LT2" : "HRmax-fallback"}
          </span>
        </div>
        <div class="card-body">
          <div class="grid-3col mb-12">
            <div class="kpi-card"><div class="kpi-label">LT1</div><div class="kpi-value" style="font-size:15px">${analysis.lt1?.intensity ? `${analysis.lt1.intensity.toFixed(1)} ${unit}` : "Ikke sat"}</div><div class="kpi-sub">${analysis.lt1?.hr ? `${Math.round(analysis.lt1.hr)} bpm` : ""}</div></div>
            <div class="kpi-card"><div class="kpi-label">LT2</div><div class="kpi-value" style="font-size:15px">${analysis.lt2?.intensity ? `${analysis.lt2.intensity.toFixed(1)} ${unit}` : "Ikke sat"}</div><div class="kpi-sub">${analysis.lt2?.hr ? `${Math.round(analysis.lt2.hr)} bpm` : ""}</div></div>
            <div class="kpi-card"><div class="kpi-label">HRmax</div><div class="kpi-value" style="font-size:15px">${Math.round(analysis.maxHr)} bpm</div><div class="kpi-sub">${analysis.maxHrSource}</div></div>
          </div>
          <div class="zone-list">${zoneRows}</div>
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll(".apply-sugg-lt1").forEach((btn) => btn.addEventListener("click", () => {
    test.manualLt1 = { enabled: true, intensity: Number(btn.dataset.int), lactate: Number(btn.dataset.lac), hr: btn.dataset.hr ? Number(btn.dataset.hr) : null };
    onSave();
    renderLactatePage({ test, onSave });
  }));

  container.querySelectorAll(".apply-sugg-lt2").forEach((btn) => btn.addEventListener("click", () => {
    test.manualLt2 = { enabled: true, intensity: Number(btn.dataset.int), lactate: Number(btn.dataset.lac), hr: btn.dataset.hr ? Number(btn.dataset.hr) : null };
    onSave();
    renderLactatePage({ test, onSave });
  }));
}

function buildLactateSvgWithAllDots(steps, unit, lt1, lt2) {
  if (!steps.length) return `<p class="help-text">Ingen trin med intensitet endnu.</p>`;
  const w = 640, h = 320, padL = 46, padR = 54, padT = 22, padB = 40;
  const pw = w - padL - padR, ph = h - padT - padB;

  const xs = steps.map((s) => Number(s.intensity));
  const minX = Math.min(...xs), maxX = Math.max(...xs), spanX = maxX - minX || 1;
  const lacts = steps.map((s) => Number(s.lactate)).filter((v) => Number.isFinite(v));
  const maxLac = Math.max(6, ...(lacts.length ? lacts : [6])) * 1.12;
  const hrs = steps.map((s) => Number(s.hr)).filter((v) => Number.isFinite(v) && v > 0);
  const minHr = Math.max(60, Math.min(...(hrs.length ? hrs : [100])) - 10);
  const maxHr = Math.max(180, ...(hrs.length ? hrs : [200])) + 5;

  const xPos = (v) => padL + ((v - minX) / spanX) * pw;
  const yLac = (v) => padT + ph - (v / maxLac) * ph;
  const yHr = (v) => padT + ph - ((v - minHr) / Math.max(1, maxHr - minHr)) * ph;

  const poly = (fn, yFn, color) => {
    const pts = steps.map((s) => {
      const y = fn(s);
      return typeof y === "number" && Number.isFinite(y) ? `${xPos(Number(s.intensity)).toFixed(1)},${yFn(y).toFixed(1)}` : null;
    }).filter(Boolean);
    return pts.length >= 2 ? `<polyline fill="none" stroke="${color}" stroke-width="2.5" points="${pts.join(" ")}" />` : "";
  };

  // Explicit dot + value label on EVERY measurement point
  const dots = steps.map((s) => {
    const x = xPos(Number(s.intensity));
    const lac = Number(s.lactate);
    const hr = Number(s.hr);
    const out = [];
    if (Number.isFinite(lac)) {
      const yl = yLac(lac);
      out.push(`<circle cx="${x.toFixed(1)}" cy="${yl.toFixed(1)}" r="5" fill="#dc2626" stroke="#fff" stroke-width="1.5" />`);
      out.push(`<text x="${x.toFixed(1)}" y="${(yl - 8).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" fill="#dc2626">${lac.toFixed(1)}</text>`);
    }
    if (Number.isFinite(hr) && hr > 0) {
      const yh = yHr(hr);
      out.push(`<circle cx="${x.toFixed(1)}" cy="${yh.toFixed(1)}" r="4.5" fill="#0f5c8a" stroke="#fff" stroke-width="1.2" />`);
    }
    return out.join("");
  }).join("");

  const markerLine = (th, label, color) => {
    if (!th || typeof th.intensity !== "number" || !Number.isFinite(th.intensity)) return "";
    const mx = xPos(th.intensity);
    if (mx < padL || mx > w - padR) return "";
    return `<line x1="${mx.toFixed(1)}" y1="${padT}" x2="${mx.toFixed(1)}" y2="${padT + ph}" stroke="${color}" stroke-dasharray="4 3" stroke-width="1.5" />
            <text x="${mx.toFixed(1)}" y="${padT - 6}" text-anchor="middle" font-size="10" font-weight="700" fill="${color}">${label}</text>`;
  };

  return `
    <svg viewBox="0 0 ${w} ${h}" class="svg-chart">
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ph}" stroke="#cbd5e1" />
      <line x1="${padL}" y1="${padT + ph}" x2="${w - padR}" y2="${padT + ph}" stroke="#cbd5e1" />
      <text x="${padL - 6}" y="${padT + 10}" text-anchor="end" font-size="10" fill="#dc2626">${maxLac.toFixed(1)} mM</text>
      <text x="${w - padR + 6}" y="${padT + 10}" text-anchor="start" font-size="10" fill="#0f5c8a">${Math.round(maxHr)} bpm</text>
      ${markerLine(lt1, "LT1", "#147a6e")}
      ${markerLine(lt2, "LT2", "#d97706")}
      ${poly((s) => Number(s.hr), yHr, "#0f5c8a")}
      ${poly((s) => Number(s.lactate), yLac, "#dc2626")}
      ${dots}
      ${steps.map((s) => `<text x="${xPos(Number(s.intensity)).toFixed(1)}" y="${h - 10}" text-anchor="middle" font-size="10" fill="#475569">${Number(s.intensity)} ${unit}</text>`).join("")}
    </svg>`;
}

function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"); }
