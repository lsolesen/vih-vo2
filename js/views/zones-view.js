// js/views/zones-view.js — Tab 3: Running (5-zone & 3-zone) and Cycling (Andrew Coggan 7-zone Indendørs & Udendørs with adjustable Watt offset)
import { analyzeTest } from "../physiology.js?v=174";

export function renderZonesPage({ athlete, test, onSave }) {
  const container = document.getElementById("zonesContent");
  if (!container) return;
  if (!test) {
    container.innerHTML = `<div class="card"><div class="card-body"><p class="help-text">Opret en test først for at se træningszoner.</p></div></div>`;
    return;
  }

  const analysis = analyzeTest(test, athlete?.profile);
  const isRunning = test.modality === "running";
  const unit = isRunning ? "km/t" : "Watt";
  const offsetW = analysis.outdoorWattOffset ?? 20;

  const subDesc = analysis.isPureMaxTest && isRunning
    ? `Maxpuls-baserede zoner ud fra målt/kendt maxpuls (${Math.round(analysis.maxHr)} bpm). Hastigheder og pace vises ikke på en ren max-rampetest, da flad vVO2max og laktattærskler ikke er målt.`
    : analysis.zoneMode === "lactate_thresholds"
    ? `Fastsatte laktattærskler (LT1: ${analysis.lt1?.hr ? Math.round(analysis.lt1.hr) + " bpm" : "–"}${analysis.lt1?.intensity ? ` · ${isRunning ? analysis.lt1.intensity.toFixed(1) : Math.round(analysis.lt1.intensity)} ${unit}` : ""} · LT2: ${analysis.lt2?.hr ? Math.round(analysis.lt2.hr) + " bpm" : "–"}${analysis.lt2?.intensity ? ` · ${isRunning ? analysis.lt2.intensity.toFixed(1) : Math.round(analysis.lt2.intensity)} ${unit}` : ""})`
    : `Maxpuls-fallback (${Math.round(analysis.maxHr)} bpm — sæt LT1/LT2 på Analyse-fanen for tærskel- og wattzoner)`;

  const cyclingStepperHtml = !isRunning
    ? `
      <div class="outdoor-watt-control-box" title="Indstil hvor mange watt højere udendørs zoner skal ligge ift. indendørs LT2/FTP (standard: +20 W)">
        <span class="outdoor-watt-lbl">🚴 Udendørs korrektion:</span>
        <div class="outdoor-watt-stepper">
          <button type="button" id="outdoorWattMinusBtn" class="ow-step-btn" aria-label="Træk 5 watt fra">−</button>
          <div class="ow-step-input-wrap">
            <input id="outdoorWattOffsetInput" type="number" step="1" class="ow-step-input" value="${offsetW}" aria-label="Udendørs watt-korrektion" />
            <span class="ow-step-unit">W</span>
          </div>
          <button type="button" id="outdoorWattPlusBtn" class="ow-step-btn" aria-label="Læg 5 watt til">+</button>
        </div>
      </div>`
    : "";

  container.innerHTML = `
    <div class="card mb-16">
      <div class="card-header" style="flex-wrap:wrap;gap:12px;">
        <div>
          <h2>${isRunning ? "Træningszoner — 5-zone &amp; 3-zone model (Løb)" : "Træningszoner — 7-zone (Coggan) &amp; 3-zone model (Cykling)"}</h2>
          <p class="card-sub">Beregnet ud fra: <strong>${subDesc}</strong></p>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          ${cyclingStepperHtml}
          <span class="badge ${analysis.zoneMode === "lactate_thresholds" ? "badge-success" : "badge-warning"}">
            ${analysis.zoneMode === "lactate_thresholds" ? "Tærskelbaseret (LT2)" : "Maxpuls-baseret"}
          </span>
        </div>
      </div>
      <div class="card-body">
        ${buildZonesTablesHtml(analysis, isRunning, unit, { includeCycling3Zone: true })}
      </div>
    </div>
  `;

  if (!isRunning) {
    const applyOffset = (nextVal, rerender = true) => {
      const clamped = Math.max(-150, Math.min(200, Math.round(Number(nextVal) || 0)));
      test.outdoorWattOffset = clamped;
      if (onSave) onSave();
      if (rerender) renderZonesPage({ athlete, test, onSave });
    };

    document.getElementById("outdoorWattMinusBtn")?.addEventListener("click", () => {
      const cur = Number.isFinite(Number(test.outdoorWattOffset)) ? Number(test.outdoorWattOffset) : 20;
      applyOffset(cur - 5, true);
    });

    document.getElementById("outdoorWattPlusBtn")?.addEventListener("click", () => {
      const cur = Number.isFinite(Number(test.outdoorWattOffset)) ? Number(test.outdoorWattOffset) : 20;
      applyOffset(cur + 5, true);
    });

    document.getElementById("outdoorWattOffsetInput")?.addEventListener("change", (e) => {
      const raw = e.target.value.trim();
      applyOffset(raw === "" ? 0 : Number(raw), true);
    });
  }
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

function buildCyclingCogganRowsHtml(zoneRows = [], hideWatt = false) {
  return zoneRows.map((z) => {
    const hrPctCell = z.hrBased ? fmtArrowPair(z.fromPct, z.toPct) : "–";
    const hrValCell = z.hrBased && z.hrFrom !== null
      ? fmtArrowPair(z.hrFrom, z.hrTo, { bold: true })
      : `<span class="zone-range-single"><strong>${esc(z.hrBased ? "–" : "Ikke pulsbaseret")}</strong></span>`;

    const wPctCell = fmtArrowPair(z.wPctFrom, z.wPctTo);
    const wValCell = !hideWatt && z.intFrom !== null
      ? fmtArrowPair(z.intFrom, z.intTo, { bold: true })
      : "–";

    return `
      <tr class="${z.cls}">
        <td><strong>${esc(z.zone)}</strong></td>
        <td class="mono">${hrPctCell}</td>
        <td class="mono">${hrValCell}</td>
        <td class="mono">${wPctCell}</td>
        <td class="mono">${wValCell}</td>
        <td><strong>${esc(z.rpe)}</strong></td>
      </tr>`;
  }).join("");
}

export function buildZonesTablesHtml(analysis, isRunning, unit, { includeCycling3Zone = false } = {}) {
  const hideSpeed = Boolean(analysis.hideSpeedAndPaceInZones);
  const isHrMaxBased = analysis.zoneMode !== "lactate_thresholds";
  const hrMaxNote = isHrMaxBased
    ? ` — Baseret på Maxpuls: ${Math.round(analysis.maxHr)} slag/min (${esc(analysis.maxHrSource || "Maxpuls")})`
    : "";

  // ============================================================================
  // CYCLING: Unified 7-Zone Model Table (Andrew Coggan — Indendørs & Udendørs side by side)
  // ============================================================================
  if (!isRunning) {
    const offsetW = Number.isFinite(Number(analysis.outdoorWattOffset)) ? Math.round(Number(analysis.outdoorWattOffset)) : 20;
    const signStr = offsetW > 0 ? `+${offsetW}` : `${offsetW}`;
    const inFtp = analysis.cyclingIndoorFtpWatt ? Math.round(analysis.cyclingIndoorFtpWatt) : null;
    const outFtp = analysis.cyclingOutdoorFtpWatt ? Math.round(analysis.cyclingOutdoorFtpWatt) : null;
    const indoorRows = analysis.cyclingZonesIndoor || [];
    const outdoorRows = analysis.cyclingZonesOutdoor || [];

    const zMeta = analysis.zoneInterpolationMeta || {};
    const hasInterpCyc = Boolean(isHrMaxBased && zMeta.hasInterpolatedIntensities);
    const measSpanTxtCyc = (typeof zMeta.minMeasuredHr === "number" && typeof zMeta.maxMeasuredHr === "number")
      ? `${Math.round(zMeta.minMeasuredHr)}–${Math.round(zMeta.maxMeasuredHr)} bpm`
      : "";
    const ltBasisNoteCyc = !isHrMaxBased
      ? `<div class="zone-basis-bar" style="background:#f8fafc;border:1px solid #cbd5e1;border-bottom:none;padding:6px 10px;font-size:11.2px;color:#334155;">
           <strong>Zonernes grundlag:</strong> Beregnet ud fra <strong>LT2</strong> (${analysis.lt2?.hr ? `${Math.round(analysis.lt2.hr)} bpm` : "–"}${inFtp ? ` · Indendørs: <strong>${inFtp} W</strong>` : ""}${outFtp ? ` · Udendørs (${signStr} W): <strong>${outFtp} W</strong>` : ""}).
         </div>`
      : hasInterpCyc
        ? `<div class="zones-note-banner" style="background:#fffbeb;border:1px solid #fde68a;border-bottom:none;padding:6px 10px;font-size:11.2px;color:#92400e;">
             <strong>Interpolerede watt-zoner (~):</strong> LT2 er ikke fastsat — zoner bygger på ${zMeta.hasKnownMaxHr ? `<strong>kendt/målt maxpuls (${Math.round(analysis.maxHr)} bpm)</strong> og interpoleret/ekstrapoleret watt fra puls–watt-kurven (inkl. højere zoner)` : `<strong>teoretisk maxpuls (${Math.round(analysis.maxHr)} bpm)</strong> med <strong>interpolerede watt (~)</strong> kun inden for det målte pulsområde (${measSpanTxtCyc}) — højere zoner udelades`}. Sæt LT2 på Analyse-fanen for præcise zoner.
           </div>`
        : `<div class="zones-note-banner" style="background:#fffbeb;border:1px solid #fde68a;border-bottom:none;padding:6px 10px;font-size:11.2px;color:#92400e;">
             <strong>Bemærk:</strong> LT2 er ikke fastsat endnu — pulszoner er estimeret ud fra ${esc(analysis.maxHrSource || "maxpuls").toLowerCase()} (${Math.round(analysis.maxHr)} bpm). Sæt LT2 på Analyse-fanen for præcise watt- og pulszoner.
           </div>`;

    const fmtMaybeTilde = (v, isInterp) => {
      if (v === null || v === undefined || v === "" || v === "–") return "";
      if (String(v).toLowerCase() === "max") return "max";
      return isInterp ? `~${v}` : String(v);
    };

    const unifiedRowsHtml = indoorRows.map((z, idx) => {
      const oz = outdoorRows[idx] || {};
      const hrPctCell = z.hrBased ? fmtArrowPair(z.fromPct, z.toPct) : "–";
      const hrValCell = z.hrBased && z.hrFrom !== null
        ? fmtArrowPair(z.hrFrom, z.hrTo, { bold: true })
        : `<span class="zone-range-single"><strong>${esc(z.hrBased ? "–" : "Ikke pulsbaseret")}</strong></span>`;

      const wPctCell = fmtArrowPair(z.wPctFrom, z.wPctTo);
      const isIntInterp = Boolean(z.isInterpolated);
      const inWattCell = !hideSpeed && z.intFrom !== null
        ? fmtArrowPair(fmtMaybeTilde(z.intFrom, isIntInterp), fmtMaybeTilde(z.intTo, isIntInterp), { bold: true })
        : "–";
      const outWattCell = !hideSpeed && oz.intFrom !== null
        ? fmtArrowPair(fmtMaybeTilde(oz.intFrom, isIntInterp), fmtMaybeTilde(oz.intTo, isIntInterp), { bold: true })
        : "–";

      return `
        <tr class="${z.cls}">
          <td><strong>${esc(z.zone)}</strong></td>
          <td class="mono">${hrPctCell}</td>
          <td class="mono">${hrValCell}</td>
          <td class="mono">${wPctCell}</td>
          <td class="mono">${inWattCell}</td>
          <td class="mono">${outWattCell}</td>
          <td><strong>${esc(z.rpe)}</strong></td>
        </tr>`;
    }).join("");

    return `
      ${ltBasisNoteCyc}
      <div class="rep-section-bar rep-section-bar-split" style="margin-top:0;border-radius:0;">
        <span>Vejledende træningszoner — 7-zone model (Andrew Coggan)</span>
        <span class="rep-bar-corr-tag">Udendørs korrektion: ${esc(signStr)} W</span>
      </div>
      <div class="table-responsive ${includeCycling3Zone ? "mb-16" : ""}">
        <table class="data-table zone-model-table">
          <thead>
            <tr>
              <th>Zone</th>
              <th>% Puls</th>
              <th>Puls (slag/min) ♥</th>
              <th>% Effekt</th>
              <th>Indendørs (${hasInterpCyc ? "~Watt" : "Watt"})</th>
              <th>Udendørs (${hasInterpCyc ? `~${esc(signStr)} W` : `${esc(signStr)} W`})</th>
              <th>RPE (1-10)</th>
            </tr>
          </thead>
          <tbody>${unifiedRowsHtml}</tbody>
        </table>
      </div>
      ${includeCycling3Zone ? (() => {
        const rows3Cyc = (analysis.zones3 || []).map((z) => {
          const pctCell = z.fromPct || z.toPct ? fmtArrowPair(z.fromPct, z.toPct) : "–";
          const hrCell = fmtArrowPair(z.hrFrom, z.hrTo, { bold: true });
          const hasInt = typeof z.intFrom === "number" && Number.isFinite(z.intFrom);
          const hasIntTo = typeof z.intTo === "number" && Number.isFinite(z.intTo);
          const isZ3Interp = Boolean(z.isInterpolated);
          const inWattCell = !hideSpeed && hasInt
            ? fmtArrowPair(fmtMaybeTilde(Math.round(z.intFrom), isZ3Interp), hasIntTo ? fmtMaybeTilde(Math.round(z.intTo), isZ3Interp) : null, { bold: true })
            : "–";
          const outWattCell = !hideSpeed && hasInt
            ? fmtArrowPair(fmtMaybeTilde(Math.round(z.intFrom + offsetW), isZ3Interp), hasIntTo ? fmtMaybeTilde(Math.round(z.intTo + offsetW), isZ3Interp) : null, { bold: true })
            : "–";
          return `
            <tr class="${z.cls}">
              <td><strong>${esc(z.zone)}</strong></td>
              <td class="mono">${pctCell}</td>
              <td class="mono">${hrCell}</td>
              <td class="mono">${inWattCell}</td>
              <td class="mono">${outWattCell}</td>
              <td><strong>${esc(z.rpe)}</strong></td>
            </tr>`;
        }).join("");
        return `
          <div class="rep-section-bar rep-section-bar-split">
            <span>Vejledende træningszoner — 3-zone model (Polariseret / Seiler)</span>
            <span class="rep-bar-corr-tag">Udendørs korrektion: ${esc(signStr)} W</span>
          </div>
          <div class="table-responsive">
            <table class="data-table zone-model-table">
              <thead>
                <tr>
                  <th>Zone</th>
                  <th>% Interval</th>
                  <th>Puls (slag/min) ♥</th>
                  <th>Indendørs (${hasInterpCyc ? "~Watt" : "Watt"})</th>
                  <th>Udendørs (${hasInterpCyc ? `~${esc(signStr)} W` : `${esc(signStr)} W`})</th>
                  <th>RPE (1-10)</th>
                </tr>
              </thead>
              <tbody>${rows3Cyc}</tbody>
            </table>
          </div>`;
      })() : ""}
    `;
  }

  // ============================================================================
  // RUNNING: 5-Zone & 3-Zone Models
  // ============================================================================
  const zMetaRun = analysis.zoneInterpolationMeta || {};
  const hasInterpRun = Boolean(isHrMaxBased && zMetaRun.hasInterpolatedIntensities);
  const measSpanTxtRun = (typeof zMetaRun.minMeasuredHr === "number" && typeof zMetaRun.maxMeasuredHr === "number")
    ? `${Math.round(zMetaRun.minMeasuredHr)}–${Math.round(zMetaRun.maxMeasuredHr)} bpm`
    : "";

  const fmtIntVal = (v, isInterp = false) => {
    if (typeof v !== "number" || !Number.isFinite(v)) return "";
    const txt = isRunning ? v.toFixed(1) : String(Math.round(v));
    return isInterp ? `~${txt}` : txt;
  };
  const fmtPaceVal = (p, isInterp = false) => {
    if (!p || p === "–") return "–";
    return isInterp ? `~${p}` : p;
  };

  const rows5 = analysis.zones5
    .filter((z) => !(hideSpeed && z.hrFrom === null))
    .map((z) => {
      const pctCell = z.fromPct || z.toPct ? fmtArrowPair(z.fromPct, z.toPct) : "–";
      const hrCell = z.hrFrom !== null && z.hrFrom !== undefined
        ? fmtArrowPair(z.hrFrom, z.hrTo, { bold: true })
        : `<span class="zone-range-single"><strong>${esc(z.hrRange || "Ikke pulsbaseret")}</strong></span>`;

      const isZInterp = Boolean(z.isInterpolated);
      let intCell = "–";
      if (z.intFrom) {
        if (z.hrFrom === null && !z.intTo) {
          intCell = `<span class="zone-range-single"><strong>&gt; ${esc(fmtIntVal(z.intFrom, isZInterp))}</strong></span>`;
        } else {
          intCell = fmtArrowPair(fmtIntVal(z.intFrom, isZInterp), fmtIntVal(z.intTo, isZInterp), { bold: true });
        }
      }

      const paceRawFrom = String(z.paceFrom || "").replace(/^>\s*/, "< ");
      const paceCell = z.hrFrom === null && !z.paceTo
        ? `<span class="zone-range-single">${esc(paceRawFrom || "–")}</span>`
        : fmtArrowPair(fmtPaceVal(z.paceFrom, isZInterp), fmtPaceVal(z.paceTo, isZInterp));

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
    const isZInterp = Boolean(z.isInterpolated);
    const pctCell = z.fromPct || z.toPct ? fmtArrowPair(z.fromPct, z.toPct) : "–";
    const hrCell = fmtArrowPair(z.hrFrom, z.hrTo, { bold: true });
    const intCell = z.intFrom ? fmtArrowPair(fmtIntVal(z.intFrom, isZInterp), fmtIntVal(z.intTo, isZInterp), { bold: true }) : "–";
    const paceCell = fmtArrowPair(fmtPaceVal(z.paceFrom, isZInterp), fmtPaceVal(z.paceTo, isZInterp));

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
    ? `<div class="zone-basis-bar" style="background:#f8fafc;border:1px solid #cbd5e1;border-bottom:none;padding:5px 10px;font-size:11px;color:#334155;">
         <strong>Zonernes grundlag:</strong> Beregnet ud fra de målte laktattærskler <strong>LT1</strong> (${analysis.lt1?.hr ? `${Math.round(analysis.lt1.hr)} bpm` : "–"}${analysis.lt1?.intensity ? ` · ${analysis.lt1.intensity.toFixed(1)} ${unit}` : ""}) og <strong>LT2</strong> (${analysis.lt2?.hr ? `${Math.round(analysis.lt2.hr)} bpm` : "–"}${analysis.lt2?.intensity ? ` · ${analysis.lt2.intensity.toFixed(1)} ${unit}` : ""}).
       </div>`
    : hasInterpRun
      ? `<div class="zones-note-banner" style="background:#fffbeb;border:1px solid #fde68a;border-bottom:none;padding:5px 10px;font-size:11px;color:#92400e;">
           <strong>Interpolerede hastigheder (~):</strong> LT1/LT2 er ikke fastsat — zoner bygger på ${zMetaRun.hasKnownMaxHr ? `<strong>kendt/målt maxpuls (${Math.round(analysis.maxHr)} bpm)</strong> med interpolerede/ekstrapolerede hastigheder fra puls–hastighedskurven (inkl. højere trin)` : `<strong>teoretisk maxpuls (${Math.round(analysis.maxHr)} bpm)</strong> med <strong>interpolerede hastigheder (~)</strong> kun inden for det målte pulsområde (${measSpanTxtRun}) — højere zoner udelades`}. Sæt LT1/LT2 eller indtast kendt maxpuls for fulde zoner.
         </div>`
      : "";

  const intColHdr = hasInterpRun ? `Intensitet (~${unit})` : `Intensitet (${unit})`;
  const paceColHdr = hasInterpRun ? `Pace (~min/km) 🏃` : `Pace (min/km) 🏃`;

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
            ${!hideSpeed ? `<th>${intColHdr}</th>` : ""}
            ${!hideSpeed && isRunning ? `<th>${paceColHdr}</th>` : ""}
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
            ${!hideSpeed ? `<th>${intColHdr}</th>` : ""}
            ${!hideSpeed && isRunning ? `<th>${paceColHdr}</th>` : ""}
            <th>RPE (1-10)</th>
          </tr>
        </thead>
        <tbody>${rows3}</tbody>
      </table>
    </div>
  `;
}

function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }
