// js/views/zones-view.js — Tab 3: Colorful 5-zone and 3-zone training tables (HRmax-only without speeds on pure max ramp tests; full speed/pace/watt on threshold/submax tests)
import { analyzeTest } from "../physiology.js";

export function renderZonesPage({ athlete, test }) {
  const container = document.getElementById("zonesContent");
  if (!container) return;
  if (!test) {
    container.innerHTML = `<div class="card"><div class="card-body"><p class="help-text">Opret en test først for at se træningszoner.</p></div></div>`;
    return;
  }

  const analysis = analyzeTest(test, athlete?.profile);
  const isRunning = test.modality === "running";
  const unit = isRunning ? "km/t" : "Watt";

  const subDesc = analysis.isPureMaxTest
    ? `Maxpuls-baserede zoner ud fra målt/kendt maxpuls (${Math.round(analysis.maxHr)} bpm). Hastigheder og pace vises ikke på en ren max-rampetest, da flad vVO2max og laktattærskler ikke er målt.`
    : analysis.zoneMode === "lactate_thresholds"
    ? `Fastsatte laktattærskler (LT1: ${analysis.lt1?.hr ? Math.round(analysis.lt1.hr) + " bpm" : "–"} · LT2: ${analysis.lt2?.hr ? Math.round(analysis.lt2.hr) + " bpm" : "–"})`
    : `Maxpuls-fallback (${Math.round(analysis.maxHr)} bpm — sæt LT1/LT2 på forrige fane for tærskelzoner)`;

  container.innerHTML = `
    <div class="card mb-16">
      <div class="card-header">
        <div>
          <h2>Træningszoner — 5-zone &amp; 3-zone model (${isRunning ? "Løb" : "Cykling"})</h2>
          <p class="card-sub">Beregnet ud fra: <strong>${subDesc}</strong></p>
        </div>
        <span class="badge ${analysis.zoneMode === "lactate_thresholds" ? "badge-success" : "badge-warning"}">
          ${analysis.zoneMode === "lactate_thresholds" ? "Tærskelbaseret (LT1/LT2)" : "Maxpuls-baseret"}
        </span>
      </div>
      <div class="card-body">
        ${buildZonesTablesHtml(analysis, isRunning, unit)}
      </div>
    </div>
  `;
}

export function buildZonesTablesHtml(analysis, isRunning, unit) {
  const hideSpeed = Boolean(analysis.hideSpeedAndPaceInZones);
  const isHrMaxBased = analysis.zoneMode !== "lactate_thresholds";
  const hrMaxNote = isHrMaxBased
    ? ` — Baseret på Maxpuls: ${Math.round(analysis.maxHr)} slag/min (${esc(analysis.maxHrSource || "Maxpuls")})`
    : "";


  const rows5 = analysis.zones5
    .filter((z) => !(hideSpeed && z.hrFrom === null))
    .map((z) => `
      <tr class="${z.cls}">
        <td><strong>${esc(z.zone)}</strong></td>
        <td>${esc(z.fromPct)}</td>
        <td>${esc(z.toPct)}</td>
        <td><strong>${z.hrFrom ?? z.hrRange}</strong></td>
        <td><strong>${z.hrTo ?? ""}</strong></td>
        ${!hideSpeed ? `
          <td>${z.intFrom ? (z.hrFrom === null ? `> ${z.intFrom.toFixed(1)}` : z.intFrom.toFixed(1)) : "–"}</td>
          <td>${z.intTo ? z.intTo.toFixed(1) : ""}</td>
          ${isRunning ? `<td>${esc(z.paceFrom)}</td><td>${esc(z.paceTo)}</td>` : ""}
        ` : ""}
        <td><strong>${esc(z.rpe)}</strong></td>
      </tr>
    `).join("");

  const rows3 = analysis.zones3.map((z) => {
    if (z.type === "marker") {
      return `
        <tr class="${z.cls}">
          <td>${esc(z.zone)}</td>
          <td></td>
          <td></td>
          <td>${z.hrFrom ?? "–"}</td>
          <td></td>
          ${!hideSpeed ? `
            <td>${z.intFrom ? z.intFrom.toFixed(1) : "–"}</td>
            <td></td>
            ${isRunning ? `<td>${esc(z.paceFrom)}</td><td></td>` : ""}
          ` : ""}
          <td></td>
        </tr>`;
    }
    return `
      <tr class="${z.cls}">
        <td><strong>${esc(z.zone)}</strong></td>
        <td>${esc(z.fromPct)}</td>
        <td>${esc(z.toPct)}</td>
        <td><strong>${z.hrFrom ?? "–"}</strong></td>
        <td><strong>${z.hrTo ?? ""}</strong></td>
        ${!hideSpeed ? `
          <td>${z.intFrom ? z.intFrom.toFixed(1) : "–"}</td>
          <td>${z.intTo ? z.intTo.toFixed(1) : ""}</td>
          ${isRunning ? `<td>${esc(z.paceFrom)}</td><td>${esc(z.paceTo)}</td>` : ""}
        ` : ""}
        <td><strong>${esc(z.rpe)}</strong></td>
      </tr>`;
  }).join("");

  const ltBasisNote = !isHrMaxBased
    ? `<div style="background:#f8fafc;border:1px solid #cbd5e1;border-bottom:none;padding:5px 10px;font-size:11px;color:#334155;">
         <strong>Zonernes grundlag:</strong> Beregnet ud fra de målte laktattærskler <strong>LT1</strong> (${analysis.lt1?.hr ? `${Math.round(analysis.lt1.hr)} bpm` : "–"}${analysis.lt1?.intensity ? ` · ${analysis.lt1.intensity.toFixed(1)} ${unit}` : ""}) og <strong>LT2</strong> (${analysis.lt2?.hr ? `${Math.round(analysis.lt2.hr)} bpm` : "–"}${analysis.lt2?.intensity ? ` · ${analysis.lt2.intensity.toFixed(1)} ${unit}` : ""}).
       </div>`
    : "";

  return `
    ${ltBasisNote}
    <div class="rep-section-bar" style="${ltBasisNote ? "margin-top:0;border-radius:0;" : "margin-top:0;"}">Vejledende træningszoner for 5-zone model${hrMaxNote}</div>
    <div class="table-responsive mb-16">
      <table class="data-table">
        <thead>
          <tr>
            <th>Zone</th>
            <th>Fra</th>
            <th>Til</th>
            <th colspan="2">Puls (slag/min) ♥</th>
            ${!hideSpeed ? `<th colspan="2">Intensitet (${unit})</th>` : ""}
            ${!hideSpeed && isRunning ? `<th colspan="2">Pace (min/km) 🏃</th>` : ""}
            <th>RPE (1-10)</th>
          </tr>
        </thead>
        <tbody>${rows5}</tbody>
      </table>
    </div>

    <div class="rep-section-bar">Vejledende træningszoner for 3-zone model${hrMaxNote}</div>
    <div class="table-responsive">
      <table class="data-table">
        <thead>
          <tr>
            <th>Zone</th>
            <th>Fra</th>
            <th>Til</th>
            <th colspan="2">Puls (slag/min) ♥</th>
            ${!hideSpeed ? `<th colspan="2">Intensitet (${unit})</th>` : ""}
            ${!hideSpeed && isRunning ? `<th colspan="2">Pace (min/km) 🏃</th>` : ""}
            <th>RPE (1-10)</th>
          </tr>
        </thead>
        <tbody>${rows3}</tbody>
      </table>
    </div>
  `;
}

function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"); }
