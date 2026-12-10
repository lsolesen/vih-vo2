// js/anomaly-banner.js — Prominent Data Anomaly Warnings (HR & Max-RQ) with instant inline Quick-Edit / Repair on both Data & Analysis tabs
import { toFiniteNum } from "./physiology.js?v=125";
import { extractStepAveragesFromInnocor, findRowRangeByEndTime } from "./innocor-parser.js?v=125";

export function buildAnomalyAlertsHtml(test, analysis) {
  const diag = analysis?.dataDiagnostics;
  if (!diag || (!diag.hrAnomaly?.hasAnomaly && !diag.rqAnomaly?.hasAnomaly && !diag.calibrationAnomaly?.hasAnomaly)) return "";

  const isRunning = test.modality === "running";
  const unit = isRunning ? "km/t" : "W";
  const steps = analysis.enrichedSteps || [];
  const sm = test.sessionMetrics || {};
  const mx = test.maxData || {};

  let html = `<div class="anomaly-alert-stack no-print">`;

  // 1) HEART RATE ANOMALY BANNER + INLINE REPAIR DRAWER
  if (diag.hrAnomaly?.hasAnomaly) {
    const ha = diag.hrAnomaly;
    const flaggedSet = new Set(ha.flaggedStepIds || []);
    const curMeasMax = toFiniteNum(sm.measuredMaxHr) ?? toFiniteNum(mx.hr) ?? "";

    const stepInputsHtml = steps.map((s, idx) => {
      const isBad = flaggedSet.has(s.id);
      const inc = isRunning ? (toFiniteNum(s.inclineOrWkg) ?? 0) : 0;
      const loadLbl = isRunning && inc > 0
        ? `${s.intensity ?? "–"}·${inc}%`
        : `${s.intensity ?? "–"} ${unit}`;
      return `
        <div class="anomaly-step-box ${isBad ? "is-flagged" : ""}">
          <label>${esc(s.name || `T${idx + 1}`)} (${esc(loadLbl)})</label>
          <input type="number" step="1" class="qf-step-hr" data-sid="${s.id}" placeholder="bpm" value="${toFiniteNum(s.hr) ?? ""}" />
        </div>`;
    }).join("");

    html += `
      <div class="anomaly-banner ${ha.severity === "error" ? "anomaly-error" : ""}" id="hrAnomalyCard">
        <div class="anomaly-banner-head">
          <div style="flex:1;min-width:240px;">
            <div class="anomaly-banner-title">⚠️ ${esc(ha.title)}</div>
            <div class="anomaly-banner-desc">${esc(ha.summary)}</div>
          </div>
          <div class="btn-group">
            ${test.innocor?.series?.some((r) => typeof r.hr === "number" && r.hr > 30) ? `
              <button type="button" class="btn btn-secondary btn-xs" id="reloadHrFromInnocorQuickBtn" title="Genberegn trinnenes puls direkte fra Innocor-rækkerne (Fra # – Til #)">↻ Hent puls fra Innocor</button>
            ` : ""}
            <button type="button" class="btn btn-primary btn-xs" id="toggleHrQuickFixBtn">✏️ Ret / indtast nye pulsværdier</button>
            ${flaggedSet.size > 0 || ha.flagMaxHr ? `
              <button type="button" class="btn btn-ghost btn-xs" id="clearBadHrQuickBtn" title="Sletter kun de fejlbehæftede pulstal, så de ikke forvrænger grafer og zoner">🗑️ Ryd fejl-puls</button>
            ` : ""}
          </div>
        </div>

        <div id="hrQuickFixDrawer" class="anomaly-fix-drawer hidden">
          <div class="flex-between" style="gap:10px;flex-wrap:wrap;">
            <span class="help-text" style="color:#0f1d2d;">
              <strong>Hurtig rettelse:</strong> Tast pulsen fra udøverens ur nedenfor (røde felter = mistænkelige målinger), eller sæt en hel række ind (f.eks. <code>154, 166, 171, 178, 185, 191, 198</code>).
            </span>
            <div class="btn-group">
              <button type="button" class="btn btn-secondary btn-xs" id="interpolateBadHrBtn" title="Udfylder de røde udfalds-trin lineært op mod den indtastede Målt Maxpuls">🪄 Estimér udfald lineært til Maxpuls</button>
            </div>
          </div>

          <div class="anomaly-step-grid">
            ${stepInputsHtml}
            <div class="anomaly-step-box ${ha.flagMaxHr ? "is-flagged" : ""}" style="border-width:1.5px;">
              <label><strong>Målt Maxpuls (ur)</strong></label>
              <input type="number" step="1" id="qfMaxHrInput" placeholder="f.eks. 201" value="${curMeasMax}" />
            </div>
          </div>

          <div class="flex-between mt-12" style="gap:10px;flex-wrap:wrap;">
            <input
              type="text"
              id="qfPasteHrLineInput"
              class="text-input"
              style="max-width:360px;padding:5px 9px;font-size:12px;"
              placeholder="Hurtig-indsæt pulsrække her (f.eks. 154 166 171 178 185)..."
            />
            <div class="btn-group">
              <button type="button" class="btn btn-ghost btn-xs" id="cancelHrQuickFixBtn">Luk</button>
              <button type="button" class="btn btn-primary btn-sm" id="saveHrQuickFixBtn">Gem nye pulsværdier</button>
            </div>
          </div>
        </div>
      </div>`;
  }

  // 2) MAX-TEST RQ ANOMALY BANNER + INLINE REPAIR DRAWER
  if (diag.rqAnomaly?.hasAnomaly) {
    const ra = diag.rqAnomaly;
    const rqFlaggedSet = new Set(ra.flaggedStepIds || []);

    const rqInputsHtml = steps.map((s, idx) => {
      const isBad = rqFlaggedSet.has(s.id);
      const rqVal = typeof s.metrics?.rq === "number" ? s.metrics.rq.toFixed(2) : "";
      return `
        <div class="anomaly-step-box ${isBad ? "is-flagged" : ""}">
          <label>${esc(s.name || `T${idx + 1}`)}</label>
          <input type="number" step="0.01" class="qf-step-rq" data-sid="${s.id}" placeholder="0.85–1.20" value="${rqVal}" />
        </div>`;
    }).join("");

    html += `
      <div class="anomaly-banner ${ra.severity === "error" ? "anomaly-error" : ""}" id="rqAnomalyCard">
        <div class="anomaly-banner-head">
          <div style="flex:1;min-width:240px;">
            <div class="anomaly-banner-title">⚠️ ${esc(ra.title)}</div>
            <div class="anomaly-banner-desc">${esc(ra.summary)}</div>
          </div>
          <div class="btn-group">
            <button type="button" class="btn btn-secondary btn-xs" id="toggleRqQuickFixBtn">✏️ Ret R-værdier / Max RQ</button>
          </div>
        </div>

        <div id="rqQuickFixDrawer" class="anomaly-fix-drawer hidden">
          <div class="help-text" style="color:#0f1d2d;">
            <strong>Juster R-værdier (RER):</strong> Hvis en måling ramte en pause eller du har aflæst korrigeret R-værdi, kan du rette trinnenes RQ eller Max RQ her.
          </div>
          <div class="anomaly-step-grid">
            ${rqInputsHtml}
            <div class="anomaly-step-box is-flagged" style="border-width:1.5px;">
              <label><strong>Max R-værdi (RQ)</strong></label>
              <input type="number" step="0.01" id="qfMaxRqInput" placeholder="f.eks. 1.14" value="${typeof analysis.peakRq === "number" ? analysis.peakRq.toFixed(2) : ""}" />
            </div>
          </div>
          <div class="flex-end mt-12">
            <button type="button" class="btn btn-ghost btn-xs" id="cancelRqQuickFixBtn">Luk</button>
            <button type="button" class="btn btn-primary btn-sm" id="saveRqQuickFixBtn">Gem R-værdier</button>
          </div>
        </div>
      </div>`;
  }

  // 3) EQUIPMENT / CALIBRATION DRIFT BANNER (ΔVO2/ΔWatt, Aerobic GE%, ACSM Offset)
  if (diag.calibrationAnomaly?.hasAnomaly) {
    const ca = diag.calibrationAnomaly;
    const cm = ca.metrics || {};
    const metricPills = [
      cm.slopeMlPerW !== null && cm.slopeMlPerW !== undefined
        ? `<span class="badge ${ca.severity === "error" ? "badge-error" : "badge-warning"} mono">ΔVO2/ΔW: ${cm.slopeMlPerW.toFixed(1)} mL/W${cm.slopeR2 ? ` (R² ${cm.slopeR2.toFixed(3)})` : ""}</span>`
        : "",
      cm.aeroGePct !== null && cm.aeroGePct !== undefined
        ? `<span class="badge ${ca.severity === "error" ? "badge-error" : "badge-warning"} mono">Aerob GE: ${cm.aeroGePct.toFixed(1)}%</span>`
        : "",
      cm.runEconMlKgKm !== null && cm.runEconMlKgKm !== undefined
        ? `<span class="badge ${ca.severity === "error" ? "badge-error" : "badge-warning"} mono">Løbeøkonomi: ${cm.runEconMlKgKm} ml/kg/km</span>`
        : "",
      cm.acsmDevPct !== null && cm.acsmDevPct !== undefined
        ? `<span class="badge ${ca.severity === "error" ? "badge-error" : "badge-warning"} mono">ACSM: ${cm.acsmDevPct > 0 ? "+" : ""}${cm.acsmDevPct}%</span>`
        : ""
    ].filter(Boolean).join(" ");

    html += `
      <div class="anomaly-banner ${ca.severity === "error" ? "anomaly-error" : ""}" id="calAnomalyCard">
        <div class="anomaly-banner-head">
          <div style="flex:1;min-width:240px;">
            <div class="anomaly-banner-title">🔬 ${esc(ca.title)}</div>
            <div class="anomaly-banner-desc">${esc(ca.summary)}</div>
            ${metricPills ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">${metricPills}</div>` : ""}
          </div>
          <div class="btn-group">
            <button type="button" class="btn btn-secondary btn-xs" id="toggleCalChecklistBtn">🛠️ Tjekliste til lab</button>
          </div>
        </div>

        <div id="calChecklistDrawer" class="anomaly-fix-drawer hidden">
          <strong style="font-size:12px;color:#0f1d2d;">Anbefalet kalibrerings- og fejlsøgningstjek:</strong>
          <ul style="margin:6px 0 4px;padding-left:18px;font-size:12px;color:#334155;line-height:1.5;">
            ${(ca.checklist || []).map((item) => `<li>${esc(item)}</li>`).join("")}
          </ul>
          <div class="help-text" style="margin-top:4px;">
            ${isRunning
              ? `Reference (løb ved 1% hældning): Normal løbeøkonomi ligger typisk på <strong>185–225 ml/kg/km</strong> (værdier ≥ 238 ml/kg/km tyder på enten tung løbestil eller VO2-/vægt-afvigelse).`
              : `Reference (cykling): Normalt <strong>9,5–11,5 mL O2/min pr. Watt</strong> og <strong>19,5–24,0% aerob bruttoeffektivitet</strong> (over 100 W, RQ ≤ 1,00).`}
          </div>
        </div>
      </div>`;
  }

  html += `</div>`;
  return html;
}

export function bindAnomalyAlertEvents(container, { test, analysis, onSaveAndRerender }) {
  if (!container || !test) return;
  const diag = analysis?.dataDiagnostics;
  if (!diag) return;

  // --- HR QUICK FIX BINDINGS ---
  const hrDrawer = container.querySelector("#hrQuickFixDrawer");
  container.querySelector("#toggleHrQuickFixBtn")?.addEventListener("click", () => {
    hrDrawer?.classList.toggle("hidden");
    const firstFlagged = hrDrawer?.querySelector(".is-flagged input") || hrDrawer?.querySelector("input");
    if (firstFlagged && !hrDrawer.classList.contains("hidden")) firstFlagged.focus();
  });
  container.querySelector("#cancelHrQuickFixBtn")?.addEventListener("click", () => hrDrawer?.classList.add("hidden"));

  // Quick-paste list of HR numbers into step inputs
  container.querySelector("#qfPasteHrLineInput")?.addEventListener("input", (e) => {
    const nums = String(e.target.value || "")
      .split(/[\s,;\t]+/)
      .map((x) => Number(x.replace(",", ".")))
      .filter((n) => Number.isFinite(n) && n >= 40 && n <= 240);
    if (!nums.length) return;
    const stepInps = Array.from(container.querySelectorAll(".qf-step-hr"));
    nums.forEach((val, idx) => {
      if (stepInps[idx]) stepInps[idx].value = Math.round(val);
    });
    // If one extra number was pasted beyond steps count, put it in MaxHR!
    const maxInp = container.querySelector("#qfMaxHrInput");
    if (nums.length > stepInps.length && maxInp) {
      maxInp.value = Math.round(Math.max(...nums));
    }
  });

  // Linearly interpolate flagged/dropped steps up toward Målt Maxpuls
  container.querySelector("#interpolateBadHrBtn")?.addEventListener("click", () => {
    const stepInps = Array.from(container.querySelectorAll(".qf-step-hr"));
    if (!stepInps.length) return;
    const maxInp = container.querySelector("#qfMaxHrInput");
    let targetMax = toFiniteNum(maxInp?.value) || Math.round(analysis.theoMaxHr || 195);
    if (maxInp && !toFiniteNum(maxInp.value)) {
      maxInp.value = targetMax;
    }

    const flaggedSet = new Set(diag.hrAnomaly?.flaggedStepIds || []);
    // Find last non-flagged anchor step before the first flagged step
    let anchorIdx = -1;
    let anchorHr = null;
    for (let i = 0; i < stepInps.length; i++) {
      const sid = stepInps[i].dataset.sid;
      const val = toFiniteNum(stepInps[i].value);
      if (!flaggedSet.has(sid) && val !== null && val >= 90) {
        anchorIdx = i;
        anchorHr = val;
      } else if (flaggedSet.has(sid)) {
        break;
      }
    }

    if (anchorIdx === -1 || anchorHr === null) {
      anchorIdx = 0;
      anchorHr = Math.round(targetMax * 0.76);
      stepInps[0].value = anchorHr;
    }

    const endStepTarget = Math.max(anchorHr + 2, targetMax - 2);
    const spanSteps = Math.max(1, (stepInps.length - 1) - anchorIdx);
    for (let i = anchorIdx + 1; i < stepInps.length; i++) {
      const frac = (i - anchorIdx) / spanSteps;
      stepInps[i].value = Math.round(anchorHr + frac * (endStepTarget - anchorHr));
    }
  });

  // 1-click refresh of all step HRs directly from Innocor rows
  container.querySelector("#reloadHrFromInnocorQuickBtn")?.addEventListener("click", () => {
    if (!test.innocor?.series?.length) return;
    for (const st of test.steps || []) {
      if ((!st.fromRow || !st.toRow) && st.endTime) {
        const rr = findRowRangeByEndTime(test.innocor, st.endTime, 6);
        if (rr) { st.fromRow = rr.fromRow; st.toRow = rr.toRow; }
      }
      if (st.fromRow && st.toRow) {
        const ex = extractStepAveragesFromInnocor(test.innocor, st.fromRow, st.toRow);
        if (ex && ex.hrAvg) {
          st.hr = ex.hrAvg;
          st.userManualHr = false;
        }
      }
    }
    onSaveAndRerender();
  });

  // Clear only the faulty HR numbers
  container.querySelector("#clearBadHrQuickBtn")?.addEventListener("click", () => {
    const flaggedSet = new Set(diag.hrAnomaly?.flaggedStepIds || []);
    for (const st of test.steps || []) {
      if (flaggedSet.has(st.id)) st.hr = null;
    }
    if (diag.hrAnomaly?.flagMaxHr && test.maxData) {
      test.maxData.hr = null;
    }
    onSaveAndRerender();
  });

  // Save edited HR values
  container.querySelector("#saveHrQuickFixBtn")?.addEventListener("click", () => {
    container.querySelectorAll(".qf-step-hr").forEach((inp) => {
      const st = (test.steps || []).find((s) => s.id === inp.dataset.sid);
      if (st) st.hr = toFiniteNum(inp.value);
    });
    const newMaxHr = toFiniteNum(container.querySelector("#qfMaxHrInput")?.value);
    if (!test.sessionMetrics) test.sessionMetrics = {};
    if (newMaxHr !== null) {
      test.sessionMetrics.measuredMaxHr = newMaxHr;
      if (test.maxData) test.maxData.hr = newMaxHr;
    }
    onSaveAndRerender();
  });

  // --- CALIBRATION CHECKLIST DRAWER ---
  const calDrawer = container.querySelector("#calChecklistDrawer");
  container.querySelector("#toggleCalChecklistBtn")?.addEventListener("click", () => {
    calDrawer?.classList.toggle("hidden");
  });

  // --- RQ QUICK FIX BINDINGS ---
  const rqDrawer = container.querySelector("#rqQuickFixDrawer");
  container.querySelector("#toggleRqQuickFixBtn")?.addEventListener("click", () => {
    rqDrawer?.classList.toggle("hidden");
  });
  container.querySelector("#cancelRqQuickFixBtn")?.addEventListener("click", () => rqDrawer?.classList.add("hidden"));

  container.querySelector("#saveRqQuickFixBtn")?.addEventListener("click", () => {
    container.querySelectorAll(".qf-step-rq").forEach((inp) => {
      const st = (test.steps || []).find((s) => s.id === inp.dataset.sid);
      const val = toFiniteNum(inp.value);
      if (st && val !== null && val > 0.5 && val < 1.8) {
        st.rq = val;
        st.rqManual = true;
        if (typeof st.vo2Lmin === "number" && st.vo2Lmin > 0) {
          st.vco2Lmin = +(st.vo2Lmin * val).toFixed(3);
        }
      }
    });
    const newMaxRq = toFiniteNum(container.querySelector("#qfMaxRqInput")?.value);
    if (newMaxRq !== null && newMaxRq > 0.5 && newMaxRq < 1.8) {
      if (!test.maxData) test.maxData = {};
      test.maxData.rq = newMaxRq;
      if (typeof test.maxData.vo2Lmin === "number" && test.maxData.vo2Lmin > 0) {
        test.maxData.vco2Lmin = +(test.maxData.vo2Lmin * newMaxRq).toFixed(3);
      }
    }
    onSaveAndRerender();
  });
}

function esc(s) {
  return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
