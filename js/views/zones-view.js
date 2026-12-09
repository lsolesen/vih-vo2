// js/views/zones-view.js — Tab 3: Colorful 5-zone and 3-zone training tables with clear united range arrows (fra → til)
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

function fmtArrowPair(fromTxt, toTxt, { bold = false } = {}) {
  const f = String(fromTxt ?? "").trim();
  const t = String(toTxt ?? "").trim();
  if ((!f || f === "–") && (!t || t === "–")) return "–";
  if (!t || t === "–") {
    return bold ? `<span class="zone-range-single"><strong>${esc(f)}</strong></span>` : `<span class="zone-range-single">${esc(f)}</span>`;
  }
  const fHtml = bold ? `<strong>${esc(f)}</strong>` : esc(f);
  const tHtml = bold ? `<strong>${esc(t)}</strong>` : esc(t);
  return `<span class="zone-range-pair">${fHtml}<span class="zone-range-arrow" aria-hidden="true">→</span>${tHtml}</span>`;
}

export function buildZonesTablesHtml(analysis, isRunning, unit) {
  const hideSpeed = Boolean(analysis.hideSpeedAndPaceInZones);
  const isHrMaxBased = analysis.zoneMode !== "lactate_thresholds";
  const hrMaxNote = isHrMaxBased
    ? ` — Baseret på Maxpuls: ${Math.round(analysis.maxHr)} slag/min (${esc(analysis.maxHrSource || "Maxpuls")})`
    : "";

  const fmtIntVal = (v) => {
    if (typeof v !== "number" || !Number.isFinite(v)) return "";
    return isRunning ? v.toFixed(1) : String(Math.round(v));
  };

  const rows5 = analysis.zones5
    .filter((z) => !(hideSpeed && z.hrFrom === null))
    .map((z) => {
      const pctCell = z.fromPct || z.toPct ? fmtArrowPair(z.fromPct, z.toPct) : "–";
      const hrCell = z.hrFrom !== null && z.hrFrom !== undefined
        ? fmtArrowPair(z.hrFrom, z.hrTo, { bold: true })
        : `<span class="zone-range-single"><strong>${esc(z.hrRange || "Ikke pulsbaseret")}</strong></span>`;

      let intCell = "–";
      if (z.intFrom) {
        if (z.hrFrom === null && !z.intTo) {
          intCell = `<span class="zone-range-single"><strong>&gt; ${esc(fmtIntVal(z.intFrom))}</strong></span>`;
        } else {
          intCell = fmtArrowPair(fmtIntVal(z.intFrom), fmtIntVal(z.intTo), { bold: true });
        }
      }

      const paceRawFrom = String(z.paceFrom || "").replace(/^>\s*/, "< ");
      const paceCell = z.hrFrom === null && !z.paceTo
        ? `<span class="zone-range-single">${esc(paceRawFrom || "–")}</span>`
        : fmtArrowPair(z.paceFrom, z.paceTo);

      return `
        <tr class="${z.cls}">
          <td><strong>${esc(z.zone)}</strong></td>
          <td class="mono">${pctCell}</td>
          <td class="mono">${hrCell}</td>
          ${!hideSpeed ? `
            <td class="mono">${intCell}</td>
            ${isRunning ? `<td class="mono">${paceCell}</td>` : ""}
          ` : ""}
          <td><strong>${esc(z.rpe)}</strong></td>
        </tr>
      `;
    }).join("");

  const rows3 = analysis.zones3.map((z) => {
    if (z.type === "marker") {
      return `
        <tr class="${z.cls}">
          <td><strong>${esc(z.zone)}-skillelinje</strong></td>
          <td class="mono">Tærskel</td>
          <td class="mono"><strong>${z.hrFrom ?? "–"}</strong></td>
          ${!hideSpeed ? `
            <td class="mono"><strong>${z.intFrom ? esc(fmtIntVal(z.intFrom)) : "–"}</strong></td>
            ${isRunning ? `<td class="mono">${esc(z.paceFrom || "–")}</td>` : ""}
          ` : ""}
          <td>–</td>
        </tr>`;
    }
    const pctCell = z.fromPct || z.toPct ? fmtArrowPair(z.fromPct, z.toPct) : "–";
    const hrCell = fmtArrowPair(z.hrFrom, z.hrTo, { bold: true });
    const intCell = z.intFrom ? fmtArrowPair(fmtIntVal(z.intFrom), fmtIntVal(z.intTo), { bold: true }) : "–";
    const paceCell = fmtArrowPair(z.paceFrom, z.paceTo);

    return `
      <tr class="${z.cls}">
        <td><strong>${esc(z.zone)}</strong></td>
        <td class="mono">${pctCell}</td>
        <td class="mono">${hrCell}</td>
        ${!hideSpeed ? `
          <td class="mono">${intCell}</td>
          ${isRunning ? `<td class="mono">${paceCell}</td>` : ""}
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
      <table class="data-table zone-model-table">
        <thead>
          <tr>
            <th>Zone</th>
            <th>% Interval</th>
            <th>Puls (slag/min) ♥</th>
            ${!hideSpeed ? `<th>Intensitet (${unit})</th>` : ""}
            ${!hideSpeed && isRunning ? `<th>Pace (min/km) 🏃</th>` : ""}
            <th>RPE (1-10)</th>
          </tr>
        </thead>
        <tbody>${rows5}</tbody>
      </table>
    </div>

    <div class="rep-section-bar">Vejledende træningszoner for 3-zone model${hrMaxNote}</div>
    <div class="table-responsive">
      <table class="data-table zone-model-table">
        <thead>
          <tr>
            <th>Zone</th>
            <th>% Interval</th>
            <th>Puls (slag/min) ♥</th>
            ${!hideSpeed ? `<th>Intensitet (${unit})</th>` : ""}
            ${!hideSpeed && isRunning ? `<th>Pace (min/km) 🏃</th>` : ""}
            <th>RPE (1-10)</th>
          </tr>
        </thead>
        <tbody>${rows3}</tbody>
      </table>
    </div>
  `;
}

function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"); }
