import { openHostIpadQrModal, ensureHostLiveCaptureSync } from "../ipad-helper.js?v=139";
import { installGlobalFocusGuard, restorePendingFocus, captureCurrentFocusBeforeRender } from "../focus-guard.js?v=139";
// js/views/data-view.js — Tab 1: Compact session strip, Innocor upload (updates athlete profile & theoretical HRmax), interactive timeline + step & max table
import { parseInnocorCsv, parseInnocorFile, ensureMonotonicInnocorTimeline, parsePastedStepsFromOldSheet, autoDetectStepIntervals, autoSliceContinuousStepIntervals, autoSliceContinuousRampIntervals, detectPauseSplitInSingleInnocor, extractStepAveragesFromInnocor, findRowRangeByEndTime, findPeakVo2Window } from "../innocor-parser.js?v=139";
import { ensureMaxPhaseOnTest } from "../storage.js?v=139";
import { parseSrmText, parseSrmFile, analyzeSrmAllOut, analyzeSrmPeakSprints, computeBestRollingSprintWindow, svgSrmAllOutSparkline, packCompactSrmRaw, getSrmRawCount, encodeSrmTupleString, decodeSrmTupleEntry } from "../srm-parser.js?v=139";
import { analyzeTest, calcTheoreticalMaxHr } from "../physiology.js?v=139";
import { svgInnocorTimeline } from "../charts-svg.js?v=139";
import { buildAnomalyAlertsHtml, bindAnomalyAlertEvents } from "../anomaly-banner.js?v=139";

let showExtraStepTableCols = false;

function formatDobShortDk(rawDob) {
  const iso = toIsoDateInputValue(rawDob);
  const s = iso || String(rawDob || "").trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : s;
}

function toIsoDateInputValue(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  // Already valid YYYY-MM-DD?
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const yr = m[1], p2 = Number(m[2]), p3 = Number(m[3]);
    if (p2 >= 1 && p2 <= 12 && p3 >= 1 && p3 <= 31) return `${yr}-${m[2]}-${m[3]}`;
    // Fix swapped YYYY-DD-MM (e.g. "2025-24-09" -> "2025-09-24")
    if (p2 > 12 && p2 <= 31 && p3 >= 1 && p3 <= 12) return `${yr}-${m[3].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
    return "";
  }
  // DD-MM-YYYY or DD/MM/YYYY
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (m) {
    const d = Number(m[1]), mo = Number(m[2]), yr = m[3];
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${yr}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
  }
  return "";
}

export function renderDataPage({ athlete, test, labSettings, onUpdateLabEquipment, onSave, onRefreshHeader, onOpenRawInnocor, onOpenNewTestModal, onOpenCloudSettings, resolveLiveTarget, onLiveTargetUpdated }) {
  installGlobalFocusGuard();
  const container = document.getElementById("dataContent");
  if (!container) return;

  // Empty state if user deleted all tests on this athlete
  if (!test) {
    container.innerHTML = `
      <div class="card" style="max-width:560px;margin:24px auto;text-align:center;">
        <div class="card-body" style="padding:28px 24px;">
          <h2 style="margin-bottom:6px;">Ingen tests oprettet på ${esc(athlete?.profile?.name || "udøveren")}</h2>
          <p class="help-text mb-16">Klik nedenfor for at oprette en ny løbe- eller cykeltest.</p>
          <button type="button" id="emptyCreateTestBtn" class="btn btn-primary">+ Opret ny test</button>
        </div>
      </div>`;
    document.getElementById("emptyCreateTestBtn")?.addEventListener("click", () => onOpenNewTestModal && onOpenNewTestModal());
    return;
  }

  const isCycling = test.modality === "cycling";
  const unit = isCycling ? "Watt" : "km/t";
  const sm = test.sessionMetrics || {};
  const prof = athlete?.profile || {};
  const theoHr = calcTheoreticalMaxHr(prof.dob, test.date) || sm.estMaxHr || 193;
  const isCombined = Boolean(test.protocolType === "combined_submax_max" || test.templateKey === "run_combined" || test.templateKey === "cycle_combined");
  if (isCombined) ensureMaxPhaseOnTest(test);
  if (test.innocor?.series?.length) {
    ensureMonotonicInnocorTimeline(test.innocor);
  }
  // In 1-file Combined mode, always keep mapped Del 2 step start/end times locked to the exact timestamps on the main timeline!
  if (
    isCombined &&
    test.maxPhase?.fileMode !== "separate_file" &&
    test.innocor?.series?.length &&
    Array.isArray(test.maxPhase?.steps)
  ) {
    for (const ms of test.maxPhase.steps) {
      if (Number(ms?.fromRow) >= 1 && Number(ms?.toRow) >= Number(ms.fromRow)) {
        const ptFrom = test.innocor.series.find((p) => p.seqRow === Number(ms.fromRow));
        const ptTo = test.innocor.series.find((p) => p.seqRow === Number(ms.toRow));
        if (ptFrom?.mmss) ms.startTime = ptFrom.mmss;
        if (ptTo?.mmss) ms.endTime = ptTo.mmss;
      }
    }
  }
  const analysis = analyzeTest(test, prof);
  const inn = test.innocor;
  const mx = test.maxData || {};
  const mp = test.maxPhase || {};
  const isSeparateMaxFile = Boolean(isCombined && mp.fileMode === "separate_file");
  const maxInn = isSeparateMaxFile ? mp.innocor : inn;
  const hasInnocorSeries = Boolean(inn?.series?.length);
  const hasMaxPhaseSeries = Boolean(mp.innocor?.series?.length);

  // Per-row incline column is ONLY shown on Cycling (W/kg) or Running Ramp tests (protocolType === "vo2_max").
  // On running submax & step tests, incline is set ONCE in Testindstillinger (`fixedInclinePct`)!
  const isPureMax = Boolean(analysis.isPureMaxTest);
  const showExtraCols = Boolean(showExtraStepTableCols);
  // Hide per-row Hæld % on running submax / fixed-incline step tests (only show on pure running max-ramp, or when extra cols are toggled on for cycling W/kg!)
  const showPerRowInclineCol = Boolean((!isCycling && isPureMax) || (isCycling && showExtraCols));
  const showStandaloneCycCadCol = Boolean(isCycling && isPureMax && !isCombined);
  const showPerStepLactateCol = !isPureMax;
  const showPlateauCol = Boolean(!isPureMax || showExtraCols);

  // Top upload dropzone ONLY shown BEFORE importing Innocor! Once imported, import/change & raw-data buttons live neatly inside the graph header!
  const uploadBannerHtml = !hasInnocorSeries
    ? `
      <div id="innocorDropZone" class="innocor-upload-bar mb-12" title="Træk en Innocor .xls, .xlsx eller .csv fil herind, eller brug knapperne">
        <div>
          <strong>Importér Innocor-data (.xls, .xlsx, .csv eller Google Sheets) til denne ${isCycling ? "cykeltest 🚴" : "løbetest 🏃"}</strong>
          <div class="help-text">
            Upload rå Innocor <code>.xls</code> / <code>.xlsx</code> / <code>.csv</code> (træk-og-slip virker også), eller indsæt Data-fanen fra Google Sheets med Ctrl+C → Ctrl+V.
          </div>
        </div>
        <div class="btn-group">
          <label class="btn btn-primary btn-sm" style="cursor:pointer;">
            Upload fil (Innocor / BBBtable)
            <input id="dataTabInnocorInput" type="file" accept="*/*" hidden />
          </label>
          <button type="button" id="openPasteSheetBtn" class="btn btn-secondary btn-sm">
            Indsæt rådata / BBBtable (Ctrl+V)
          </button>
        </div>
      </div>`
    : "";

  const timelineHtml = hasInnocorSeries
    ? `
      <div id="innocorDropZone" class="card mb-12">
        <div class="card-header">
          <div>
            <h2>Innocor-tidslinje (${inn.series.length} målinger · <code>${esc(inn.fileName)}</code>)</h2>
            <p class="card-sub">
              Træk i <strong>T1, T2…</strong> eller <strong style="color:#b91c1c;">MAX</strong> for at skubbe vinduet (tabellen følger automatisk med). Træk i kanterne for at ændre bredden, eller klik på et tomt sted for nyt trin.
            </p>
          </div>
          <div class="btn-group">
            <button type="button" id="autoDetectStepsBtn" class="btn btn-accent btn-xs">${isPureMax ? "Auto-opdel 1-min rampe" : (isCombined && !isSeparateMaxFile ? "Auto-opdel Submax + Max (1 fil)" : (isCycling ? "Auto-opdel trin (uden pause)" : "Auto-find trin"))}</button>
            <button type="button" id="autoPeakVo2Btn" class="btn btn-secondary btn-xs">Auto-find 30s Max</button>
            <input id="dataTabInnocorInput" type="file" accept="*/*" hidden />
            <button type="button" id="viewRawInnocorBtn" class="btn btn-secondary btn-xs" title="Se, eksportér, skift eller nulstil rådata">📋 Rådata (${inn.series.length})</button>
          </div>
        </div>
        <div class="card-body">
          <div id="tlLiveGuideBar" style="background:#f1f5f9;border:1px solid #cbd5e1;border-radius:6px;padding:6px 10px;margin-bottom:8px;font-size:12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
            <span id="tlGuideText">💡 <strong>Guide:</strong> Peg på kurven for at aflæse tid, VO2 og puls. Træk i et trin eller <strong>MAX</strong> for at finjustere.</span>
            <span id="tlGuideReadout" class="mono" style="font-weight:700;color:#0f5c8a;"></span>
          </div>
          <div id="tlSvgContainer">
            ${svgInnocorTimeline(inn, analysis.enrichedSteps, (!analysis.isMaxTest || (isCombined && isSeparateMaxFile)) ? null : test.maxData, { isPureMaxTest: isPureMax, modality: test.modality, maxPhaseSteps: isCombined && !isSeparateMaxFile && analysis.isMaxTest ? (analysis.enrichedMaxSteps || []) : [] })}
          </div>
        </div>
      </div>`
    : "";

  // Compact Max-detection KPI strip on completed Max tests
  const maxDetectCardsHtml = analysis.isMaxTest
    ? `
      <div class="max-detect-strip mb-12">
        <div class="max-kpi-mini">
          <span class="mk-lbl">Detekteret VO2max</span>
          <span class="mk-val">${analysis.vo2MaxLmin ? `${analysis.vo2MaxLmin.toFixed(2)} L/min` : "–"}</span>
          <span class="mk-sub">${test.maxData?.fromRow ? `Række #${test.maxData.fromRow}–${test.maxData.toRow}` : "Højeste trin/30s"}</span>
        </div>
        <div class="max-kpi-mini">
          <span class="mk-lbl">Kondital</span>
          <span class="mk-val" style="color:#0f5c8a;">${analysis.kondital ? `${analysis.kondital.toFixed(1)} ml/kg/min` : "–"}</span>
          <span class="mk-sub">Vægt: ${sm.weightKg ?? "–"} kg</span>
        </div>
        <div class="max-kpi-mini">
          <span class="mk-lbl">Højeste målte puls</span>
          <span class="mk-val">${Math.round(analysis.maxHr)} bpm</span>
          <span class="mk-sub">${esc(analysis.maxHrSource)}</span>
        </div>
        <div class="max-kpi-mini">
          <span class="mk-lbl">Max R-værdi / Laktat</span>
          <span class="mk-val">${analysis.peakRq ? analysis.peakRq.toFixed(2) : "–"} ${analysis.peakLactate ? `· ${analysis.peakLactate.toFixed(1)} mM` : ""}</span>
          <span class="mk-sub">VE: ${analysis.peakVe ? `${Math.round(analysis.peakVe)} L/min` : "–"}</span>
        </div>
        <div class="compact-field">
          <label for="cmpMeasHr">Målt Maxpuls (bpm)</label>
          <input id="cmpMeasHr" type="number" step="1" class="compact-input" style="width:90px;" placeholder="bpm" value="${sm.measuredMaxHr ?? ""}" />
        </div>
        ${isPureMax ? `
        <div class="compact-field">
          <label for="mxLacTop">Slut-laktat (mM)</label>
          <input id="mxLacTop" type="text" inputmode="decimal" class="compact-input" style="width:84px;" placeholder="mmol/L" value="${mx.lactate ?? ""}" title="Afsluttende kapillær laktatprøve straks ved stop" />
        </div>
        ` : ""}
        <div class="compact-field">
          <label for="cmpBorg">Borg RPE (6–20)</label>
          <input id="cmpBorg" type="number" min="6" max="20" step="1" class="compact-input" style="width:74px;" placeholder="6-20" value="${sm.borgPeak ?? ""}" />
        </div>
      </div>`
    : "";

  const flaggedHrIds = new Set(analysis.dataDiagnostics?.hrAnomaly?.flaggedStepIds || []);
  const flaggedRqIds = new Set(analysis.dataDiagnostics?.rqAnomaly?.flaggedStepIds || []);
  const stepRowsHtml = (analysis.enrichedSteps || []).map((s, idx) => {
    const isHrBad = flaggedHrIds.has(s.id);
    const isRqBad = flaggedRqIds.has(s.id);
    const m = s.metrics;
    const nonPlatReason = !m.isSteadyPlateau && typeof m.cvVo2Pct === "number"
      ? (m.cvVo2Pct > 5.0
          ? `CV% over 5% (${m.cvVo2Pct.toFixed(1)}%)`
          : (m.sampleCount && m.sampleCount < 5
              ? `Kun ${m.sampleCount} målepunkter (${m.durationSec || m.sampleCount * 10}s — kræver min. 50s for plateau)`
              : (typeof m.vo2DriftMl === "number" && Math.abs(m.vo2DriftMl) > 135
                  ? `VO2 ændrer sig ${m.vo2DriftMl > 0 ? "+" : ""}${Math.round(m.vo2DriftMl)} mL/min i vinduet (grænse ±135 mL)`
                  : "Variation i VO2")))
      : "";
    const cvBadge = typeof m.cvVo2Pct === "number"
      ? `${m.isSteadyPlateau ? `<span class="plateau-pill" title="Reelt steady-state VO2-plateau (${m.durationSec || 60}s · CV ${m.cvVo2Pct.toFixed(1)}%)">✓ Plateau (${m.cvVo2Pct.toFixed(1)}%)</span>` : `<span class="badge ${m.cvVo2Pct <= 5 ? "badge-success" : "badge-warning"}" title="${esc(nonPlatReason)}">${m.cvVo2Pct.toFixed(1)}%</span>`}`
      : "–";
    return `
      <tr data-sid="${s.id}">
        <td>
          <div style="display:flex;align-items:center;gap:5px;">
            <input type="text" class="cell-input cell-input-wide s-name ${s.isIncomplete ? "cell-input-incomplete" : ""}" value="${esc(s.name || `Interval ${idx + 1}`)}" />
            ${s.isIncomplete ? `<span class="incomplete-step-badge" title="Trin ikke gennemført / VO2 ikke medregnet">⚠ Ufuldstændig</span>` : ""}
          </div>
        </td>
        <td><input type="text" class="cell-input s-end" placeholder="03:00" title="${s.startTime ? `Starttid: ${esc(s.startTime)} · ` : ""}Skriv sluttid (mm:ss) — henter automatisk 60s fra Innocor!" value="${esc(s.endTime || "")}" /></td>
        <td><input type="text" inputmode="decimal" class="cell-input s-int" placeholder="${unit}" value="${s.intensity ?? ""}" /></td>
        ${showStandaloneCycCadCol ? `<td><input type="text" inputmode="numeric" class="cell-input cell-input-xs s-cad" placeholder="rpm" value="${s.cadence ?? ""}" /></td>` : ""}
        ${showPerStepLactateCol ? `<td><input type="text" inputmode="decimal" class="cell-input s-lac" placeholder="mmol/L" value="${s.lactate ?? ""}" /></td>` : ""}
        <td><input type="text" inputmode="numeric" class="cell-input s-hr ${isHrBad ? "cell-input-anomaly" : ""}" title="${isHrBad ? "⚠️ Pulsen afviger fra protokollen/VO2 (muligt udfald)" : ""}" placeholder="bpm" value="${s.hr ?? ""}" /></td>
        ${showPerRowInclineCol ? `<td><input type="text" inputmode="decimal" class="cell-input cell-input-xs s-inc" value="${s.inclineOrWkg ?? 0}" /></td>` : ""}
        ${showExtraCols ? `<td><input type="number" min="1" step="1" class="cell-input cell-input-xs s-r1" value="${s.fromRow ?? ""}" /></td>` : ""}
        ${showExtraCols ? `<td><input type="number" min="1" step="1" class="cell-input cell-input-xs s-r2" value="${s.toRow ?? ""}" /></td>` : ""}
        <td><div style="display:inline-flex;align-items:center;gap:4px;"><input type="text" inputmode="decimal" class="cell-input s-vo2 ${m.badVo2 ? "cell-input-incomplete" : ""}" placeholder="L/min" title="${m.badVo2 ? esc(m.gasAnomalyReason || "⚠") : "VO2 (L/min)"}" value="${typeof s.vo2Lmin === "number" ? s.vo2Lmin.toFixed(2) : ""}" />${m.badVo2 ? `<span class="rq-cell-anomaly" title="${esc(m.gasAnomalyReason || "⚠")}">⚠</span>` : ""}</div></td>
        <td><div style="display:inline-flex;align-items:center;gap:4px;"><input type="text" inputmode="decimal" class="cell-input s-vco2 ${m.badVco2 ? "cell-input-incomplete" : ""}" placeholder="L/min" title="${m.badVco2 ? esc(m.gasAnomalyReason || "⚠") : "VCO2 (L/min) — R-værdi beregnes automatisk"}" value="${typeof s.vco2Lmin === "number" ? s.vco2Lmin.toFixed(2) : ""}" />${m.badVco2 ? `<span class="rq-cell-anomaly" title="${esc(m.gasAnomalyReason || "⚠")}">⚠</span>` : ""}</div></td>
        ${showExtraCols ? `<td><input type="text" inputmode="decimal" class="cell-input cell-input-xs s-ve" placeholder="L/min" value="${typeof s.veLmin === "number" ? s.veLmin.toFixed(1) : ""}" /></td>` : ""}
        <td class="mono s-rq-cell">${typeof m.rq === "number" ? (isRqBad ? `<span class="rq-cell-anomaly" title="⚠️ Uventet fald i RQ">${m.rq.toFixed(2)}</span>` : m.rq.toFixed(2)) : "–"}</td>
        ${showPlateauCol ? `<td class="s-cv-cell">${cvBadge}</td>` : ""}
        ${showExtraCols ? `<td class="mono s-econ-cell" title="${m.hasGasAnomaly ? `Udeladt fra økonomi pga. dårlig gasmåling (${esc(m.gasAnomalyReason)})` : ""}">${typeof m.economyValue === "number" ? (isCycling ? m.economyValue.toFixed(1) : m.economyValue.toFixed(0)) : "–"}</td>` : ""}
        <td>
          <div class="btn-group">
            <button type="button" class="btn btn-ghost btn-xs s-fetch" title="Genberegn fra Innocor rækker">↻</button>
            <button type="button" class="btn btn-ghost btn-xs s-inc-btn" title="${s.isIncomplete ? "Fjern markering som ufuldstændig" : "Markér som ufuldstændigt trin (udelader VO2)"}">${s.isIncomplete ? "✓" : "⚠"}</button>
            <button type="button" class="btn btn-ghost btn-xs s-del" title="Slet trin">✕</button>
          </div>
        </td>
      </tr>`;
  }).join("");


  const maxPhaseRowsHtml = isCombined
    ? (analysis.enrichedMaxSteps || []).map((ms, idx) => `
      <tr data-msid="${ms.id}">
        <td><input type="text" class="cell-input cell-input-wide ms-name" value="${esc(ms.name || `Min ${idx}–${idx + 1}`)}" /></td>
        <td><input type="text" class="cell-input ms-end" placeholder="${isSeparateMaxFile ? `0${idx + 1}:00` : "mm:ss"}" value="${esc(ms.endTime || "")}" /></td>
        <td><input type="text" inputmode="decimal" class="cell-input ms-int" placeholder="${isCycling ? "Valgfri W" : unit}" value="${(isCycling && !ms.userEnteredIntensity) ? "" : (ms.intensity ?? "")}" /></td>
        ${isCycling
          ? `<td class="mono ms-wkg-cell">${ms.userEnteredIntensity && typeof ms.intensity === "number" && ms.intensity > 0 && sm.weightKg ? (ms.intensity / sm.weightKg).toFixed(2) : "–"}</td>
             <td><input type="text" inputmode="numeric" class="cell-input cell-input-xs ms-cad" placeholder="rpm" title="Gennemsnitlig kadence (RPM) i dette minut" value="${ms.cadence ?? ""}" /></td>`
          : `<td><input type="text" inputmode="decimal" class="cell-input cell-input-xs ms-inc" value="${ms.inclineOrWkg ?? 0}" /></td>`
        }
        <td><input type="text" inputmode="numeric" class="cell-input ms-hr" placeholder="bpm" value="${ms.hr ?? ""}" /></td>
        ${showExtraCols ? `<td><input type="number" min="1" step="1" class="cell-input cell-input-xs ms-r1" value="${ms.fromRow ?? ""}" /></td>` : ""}
        ${showExtraCols ? `<td><input type="number" min="1" step="1" class="cell-input cell-input-xs ms-r2" value="${ms.toRow ?? ""}" /></td>` : ""}
        <td><input type="text" inputmode="decimal" class="cell-input ms-vo2" placeholder="L/min" value="${typeof ms.vo2Lmin === "number" ? ms.vo2Lmin.toFixed(2) : ""}" /></td>
        <td><input type="text" inputmode="decimal" class="cell-input ms-vco2" placeholder="L/min" title="VCO2 (L/min) — R-værdi beregnes automatisk" value="${typeof ms.vco2Lmin === "number" ? ms.vco2Lmin.toFixed(2) : ""}" /></td>
        ${showExtraCols ? `<td class="mono ms-ve-cell">${typeof ms.metrics?.veLmin === "number" ? ms.metrics.veLmin.toFixed(1) : "–"}</td>` : ""}
        <td class="mono ms-rq-cell">${typeof ms.metrics?.rq === "number" ? ms.metrics.rq.toFixed(2) : "–"}</td>
        <td>
          <div class="btn-group">
            <button type="button" class="btn btn-ghost btn-xs ms-fetch" title="Hent fra Innocor rækker">↻</button>
            <button type="button" class="btn btn-ghost btn-xs ms-del" title="Fjern minut-række">✕</button>
          </div>
        </td>
      </tr>`).join("")
    : "";

  const activeSrmAllOut = isCycling ? (isCombined ? mp.srmAllOut : test.srmAllOut) : null;
  const activeSrmAoRaw = isCycling ? (isCombined ? (mp.srmRaw || test.srmRaw) : test.srmRaw) : null;
  const srmAoRowCount = getSrmRawCount(activeSrmAoRaw) || activeSrmAllOut?.sampleCount || 0;

  const srmAllOutBarHtml = isCycling && (isCombined || isPureMax)
    ? (activeSrmAllOut
        ? `
          <div id="srmAllOutDropZone" class="srm-import-strip is-loaded mb-12" title="Træk en ny SRM .txt-fil herind for at udskifte">
            <div class="srm-strip-left">
              ${svgSrmAllOutSparkline(activeSrmAllOut, { width: 148, height: 32 })}
              <div>
                <div class="srm-strip-title">
                  <span>⚡ SRM All-Out: <code>${esc(activeSrmAllOut.fileName || "SRM-data")}</code></span>
                  <span class="srm-metric-pill is-watt">Gns: <strong>${activeSrmAllOut.avgWatt} W</strong></span>
                  <span class="srm-metric-pill">${(activeSrmAllOut.sampleIntervalSec || 0.5) >= 5 ? `${activeSrmAllOut.sampleIntervalSec}s` : "0,5s"} Peak: <strong>${activeSrmAllOut.peakWatt} W</strong></span>
                  ${activeSrmAllOut.avgCadence ? `<span class="srm-metric-pill is-rpm">🔄 <strong>${activeSrmAllOut.avgCadence} RPM</strong>${activeSrmAllOut.maxCadence ? ` (max ${activeSrmAllOut.maxCadence})` : ""}</span>` : ""}
                  ${activeSrmAllOut.maxHr ? `<span class="srm-metric-pill is-hr">❤️ Max: <strong>${activeSrmAllOut.maxHr} bpm</strong></span>` : ""}
                </div>
                <div class="help-text">${activeSrmAllOut.isFromCombinedFile ? `Udtrukket fra samlet SRM-fil (${esc(activeSrmAllOut.startTimeStr)}–${esc(activeSrmAllOut.endTimeStr)} · ${activeSrmAllOut.durationSec}s)` : `Varighed: ${activeSrmAllOut.durationSec}s`} · 1-minuts pacing og RPM overført til tabellen.</div>
              </div>
            </div>
            <div class="btn-group">
              <input id="srmAllOutFileInput" type="file" accept=".txt,.csv,.tsv,*/*" hidden />
              <button type="button" id="viewRawSrmAllOutBtn" class="btn btn-secondary btn-xs" title="Se, eksportér, skift eller nulstil SRM-rådata">📋 SRM Rådata${srmAoRowCount ? ` (${srmAoRowCount})` : ""}</button>
            </div>
          </div>`
        : `
          <div id="srmAllOutDropZone" class="srm-import-strip mb-12" title="Træk SRM .txt-filen herind (virker også med en samlet fil for hele testen!), eller brug knapperne">
            <div>
              <strong style="font-size:12.5px;color:#78350f;">⚡ SRM Cykeldata (5 min All-Out eller samlet SRM-fil):</strong>
              <span class="help-text" style="color:#92400e;">Upload SRM <code>.txt</code>-fil eller indsæt fritekst — genkender også en samlet fil med både submax, All-Out og Peak sprints!</span>
            </div>
            <div class="btn-group">
              <label class="btn btn-secondary btn-xs" style="cursor:pointer;border-color:#f59e0b;background:#fff;">
                📂 Upload SRM (.txt)
                <input id="srmAllOutFileInput" type="file" accept=".txt,.csv,.tsv,*/*" hidden />
              </label>
              <button type="button" id="openPasteSrmAllOutBtn" class="btn btn-ghost btn-xs" style="border:1px solid #fcd34d;background:#fff;">📋 Indsæt SRM-tekst</button>
            </div>
          </div>`)
    : "";

  const combinedMaxModuleHtml = isCombined
    ? (test.stoppedBeforeMax
        ? `<div class="card mt-12" style="border:1.5px dashed #f59e0b;background:#fffbeb;">
             <div class="card-body flex-between" style="padding:10px 14px;gap:10px;flex-wrap:wrap;">
               <div style="font-size:12.5px;color:#78350f;">
                 <strong>⏹ Stoppet før max:</strong> Del 2 (${isCycling ? "5 min All-Out" : "Max-Rampe"}) og beregning af kondital / VO2max er sprunget over på denne test, mens hele Del 1 (Submax) stadig sammenlignes med andre kombinerede tests.
               </div>
               <label class="stopped-before-max-pill is-compact is-active">
                 <input type="checkbox" class="js-stopped-before-max-chk" checked />
                 <span>⏹ Stoppet før max – udregn ikke kondital</span>
               </label>
             </div>
           </div>`
        : `
      <div class="combined-module-card mod-max mt-12">
        <div class="card-header" style="background:#fffafa;flex-wrap:wrap;gap:10px;">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:3px;">
              <span class="phase-step-pill p2">Del 2 · Maksimal Test</span>
              <h2 style="margin:0;">${isCycling ? "5 min All-Out (VO2max &amp; MAP)" : "Maksimal Rampetest (VO2max med hældning)"}</h2>
            </div>
            <p class="card-sub">
              ${isSeparateMaxFile
                ? "Bruger separat Innocor-fil #2 kun til max-delen (submax-økonomi i Del 1 påvirkes ikke)."
                : "Bruger samme lange Innocor-fil som Del 1 (efter hvilepausen). Du kan skifte til 2 filer til højre."}
            </p>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <div class="file-mode-switch" role="group" aria-label="Innocor fil-tilstand">
              <button type="button" class="file-mode-btn ${!isSeparateMaxFile ? "active" : ""}" data-fmode="same_file">🔗 1 samlet fil (efter pause)</button>
              <button type="button" class="file-mode-btn ${isSeparateMaxFile ? "active" : ""}" data-fmode="separate_file">📂 2 adskilte filer (Fil #2)</button>
            </div>
          </div>
        </div>

        <div class="card-body">
          ${isSeparateMaxFile && !hasMaxPhaseSeries ? `
            <div id="maxPhaseDropZone" class="innocor-upload-bar mb-12" style="background:#fff5f5;border-color:#fca5a5;">
              <div>
                <strong>Upload Innocor-fil #2 til ${isCycling ? "5 min All-Out 🚴" : "Max-Rampen 🏃"}</strong>
                <div class="help-text">Træk fil #2 (.xls / .xlsx / .csv) herind, eller indsæt rådata fra Google Sheets (Ctrl+V).</div>
              </div>
              <div class="btn-group">
                <label class="btn btn-primary btn-sm" style="cursor:pointer;">
                  Upload Fil #2
                  <input id="maxPhaseInnocorInput" type="file" accept="*/*" hidden />
                </label>
                <button type="button" id="openPasteMaxSheetBtn" class="btn btn-secondary btn-sm">Indsæt rådata #2 (Ctrl+V)</button>
              </div>
            </div>
          ` : ""}

          ${isSeparateMaxFile && hasMaxPhaseSeries ? `
            <div id="maxPhaseDropZone" class="card mb-12" style="border-color:#fecaca;box-shadow:none;">
              <div class="card-header" style="padding:10px 14px;background:#fff5f5;">
                <div>
                  <h3 style="font-size:13.5px;margin:0;">Tidslinje Fil #2 — Max-optagelse (${mp.innocor.series.length} målinger · <code>${esc(mp.innocor.fileName)}</code>)</h3>
                  <span class="help-text">Træk i <strong>M1, M2…</strong> eller <strong style="color:#b91c1c;">MAX</strong> (30s peak) på grafen.</span>
                </div>
                <div class="btn-group">
                  <button type="button" id="autoSliceMaxPhaseBtn" class="btn btn-accent btn-xs">${isCycling ? "Auto-opdel 5 min (1-min splits)" : "Auto-opdel 1-min rampe"}</button>
                  <button type="button" id="autoPeakMaxPhaseBtn" class="btn btn-secondary btn-xs">Auto-find 30s Max</button>
                  <input id="maxPhaseInnocorInput" type="file" accept="*/*" hidden />
                  <button type="button" id="viewRawMaxInnocorBtn" class="btn btn-secondary btn-xs" title="Se, eksportér, skift eller nulstil rådata for Fil #2">📋 Rådata #2 (${mp.innocor.series.length})</button>
                </div>
              </div>
              <div class="card-body" style="padding:10px 14px;">
                <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:5px 10px;margin-bottom:6px;font-size:11.8px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;">
                  <span id="tlMaxGuideText">🔥 Peg eller træk i minut-blokkene og <strong>MAX</strong>-vinduet på Fil #2.</span>
                  <span id="tlMaxGuideReadout" class="mono" style="font-weight:700;color:#b91c1c;"></span>
                </div>
                <div id="tlMaxSvgContainer">
                  ${svgInnocorTimeline(mp.innocor, analysis.enrichedMaxSteps || [], test.maxData, {
                    isPureMaxTest: true,
                    modality: test.modality,
                    svgId: "innocorMaxTimelineSvg",
                    hoverLineId: "tlMaxHoverLine",
                    stepKindPrefix: "maxstep"
                  })}
                </div>
              </div>
            </div>
          ` : ""}

          ${!isSeparateMaxFile && hasInnocorSeries ? `
            <div class="flex-between mb-12" style="background:#fff8f8;border:1px solid #fecaca;border-radius:8px;padding:8px 12px;flex-wrap:wrap;gap:8px;">
              <div style="font-size:12.2px;">
                <strong>1-fil tilstand:</strong> Max-trinnene (<strong style="color:#be123c;">M1, M2…</strong>) og <strong style="color:#b91c1c;">MAX</strong> vises til højre efter pausen på hoved-tidslinjen øverst.
              </div>
              <div class="btn-group">
                <button type="button" id="autoSplitSingleFileBtn" class="btn btn-accent btn-xs">⚡ Auto-find Max-del efter pause</button>
                <button type="button" id="autoPeakMaxPhaseBtn" class="btn btn-secondary btn-xs">Auto-find 30s Max efter pause</button>
              </div>
            </div>
          ` : ""}

          ${isCycling ? `
            ${srmAllOutBarHtml}
            <div class="compact-meta-strip mb-12" style="background:#fffbeb;border-color:#fde68a;box-shadow:none;">
              <div class="compact-field">
                <label for="mpAllOutWatt"><strong>5 min All-Out Gns. Effekt (Watt)</strong></label>
                <input id="mpAllOutWatt" type="text" inputmode="decimal" class="compact-input" style="width:128px;font-weight:800;border-color:#d97706;" placeholder="Skriv 5-min gns. W" value="${mp.allOutWatt ?? ""}" title="Skriv rytterens samlede gennemsnitswatt for de 5 min her — minut-watt i tabellen herunder er valgfri og kan bare stå tomme" />
              </div>
              <div class="compact-field">
                <label>W/kg (5 min MAP)</label>
                <span id="mpAllOutWkgReadout" class="mono" style="padding:5px 0;font-weight:800;color:#b45309;font-size:14px;">${analysis.allOut5MinWatt && sm.weightKg ? `${(analysis.allOut5MinWatt / sm.weightKg).toFixed(2)} W/kg` : "–"}</span>
              </div>
              <div class="compact-field">
                <label for="mxLacCombined">Slut-laktat efter 5 min (mM)</label>
                <input id="mxLacCombined" type="text" inputmode="decimal" class="compact-input" style="width:105px;" placeholder="mmol/L" value="${mx.lactate ?? ""}" />
              </div>
              <div class="compact-field">
                <label for="mxMeasHrCombined">Målt Maxpuls (bpm)</label>
                <input id="mxMeasHrCombined" type="text" inputmode="numeric" class="compact-input" style="width:98px;" placeholder="f.eks. 198" value="${sm.measuredMaxHr ?? ""}" title="Indtast målt maxpuls på maxtesten (synkroniseret med Målt Maxpuls øverst)" />
              </div>
            </div>
          ` : `
            <div class="flex-between mb-8" style="flex-wrap:wrap;gap:8px;">
              <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                <div class="compact-field" style="flex-direction:row;align-items:center;gap:6px;">
                  <label for="mpRampSpeed" style="margin:0;">Fast rampefart (km/t):</label>
                  <input id="mpRampSpeed" type="text" inputmode="decimal" class="compact-input" style="width:76px;font-weight:700;" value="${mp.rampStartSpeed ?? mp.steps?.[0]?.intensity ?? ""}" />
                </div>
                <div class="compact-field" style="flex-direction:row;align-items:center;gap:6px;">
                  <label for="mxLacCombined" style="margin:0;">Slut-laktat efter rampe (mM):</label>
                  <input id="mxLacCombined" type="text" inputmode="decimal" class="compact-input" style="width:76px;" placeholder="mmol/L" value="${mx.lactate ?? ""}" />
                </div>
                <div class="compact-field" style="flex-direction:row;align-items:center;gap:6px;">
                  <label for="mxMeasHrCombined" style="margin:0;">Målt Maxpuls (bpm):</label>
                  <input id="mxMeasHrCombined" type="text" inputmode="numeric" class="compact-input" style="width:76px;" placeholder="bpm" value="${sm.measuredMaxHr ?? ""}" />
                </div>
              </div>
              <button type="button" id="addMaxPhaseStepBtn" class="btn btn-secondary btn-xs">+ Tilføj minut-trin</button>
            </div>
          `}

          <div class="table-responsive">
            <table class="data-table data-table-dark">
              <thead>
                <tr>
                  <th>${isCycling ? "All-Out Minut" : "Rampe-minut"}</th>
                  <th>Sluttid</th>
                  <th>${isCycling ? "Effekt (Watt)" : "Fart (km/t)"}</th>
                  <th>${isCycling ? "W/kg" : "Hæld %"}</th>
                  ${isCycling ? `<th>RPM</th>` : ""}
                  <th>Puls (bpm)</th>
                  ${showExtraCols ? `<th>Fra #</th><th>Til #</th>` : ""}
                  <th>VO2 (L)</th>
                  <th>VCO2 (L)</th>
                  ${showExtraCols ? `<th>VE (L)</th>` : ""}
                  <th>R-værdi</th>
                  <th>${isCycling ? `<button type="button" id="addMaxPhaseStepBtn" class="btn btn-ghost btn-xs" style="color:#fff;">+ Min</button>` : ""}</th>
                </tr>
              </thead>
              <tbody id="maxPhaseStepsBody">${maxPhaseRowsHtml}</tbody>
              <tfoot>
                <tr style="background:#fff1f2;border-top:2px solid #991b1b;">
                  <td><strong style="color:#991b1b;">🔥 30s Peak VO2max</strong></td>
                  <td class="help-text">Højeste 3 målinger</td>
                  <td><input id="mxInt" type="text" inputmode="decimal" class="cell-input" placeholder="${isCycling ? (mp.allOutWatt ? `${mp.allOutWatt} W` : "Valgfri W") : unit}" value="${isCycling ? (mx.userEnteredMaxInt && mx.intensity !== null && mx.intensity !== undefined ? mx.intensity : "") : (mx.intensity ?? "")}" /></td>
                  <td id="mxPeakWkgCell" class="mono">${isCycling && ((mx.userEnteredMaxInt ? mx.intensity : null) || mp.allOutWatt) && sm.weightKg ? ((((mx.userEnteredMaxInt ? mx.intensity : null) || mp.allOutWatt) / sm.weightKg).toFixed(2)) : "Peak"}</td>
                  ${isCycling ? `<td class="mono" title="Gns. / max kadence på 5 min All-Out">${mp.srmAllOut?.avgCadence ? `${mp.srmAllOut.avgCadence}` : "–"}</td>` : ""}
                  <td><input id="mxHr" type="text" inputmode="numeric" class="cell-input" placeholder="bpm" value="${mx.hr ?? ""}" /></td>
                  ${showExtraCols ? `<td><input id="mxR1" type="number" step="1" class="cell-input cell-input-xs" value="${mx.fromRow ?? ""}" /></td><td><input id="mxR2" type="number" step="1" class="cell-input cell-input-xs" value="${mx.toRow ?? ""}" /></td>` : ""}
                  <td><input id="mxVo2" type="text" inputmode="decimal" class="cell-input" style="font-weight:800;" placeholder="L/min" value="${typeof mx.vo2Lmin === "number" ? mx.vo2Lmin.toFixed(2) : ""}" /></td>
                  <td><input id="mxVco2" type="text" inputmode="decimal" class="cell-input" placeholder="L/min" title="VCO2 (L/min) — R-værdi beregnes automatisk" value="${typeof mx.vco2Lmin === "number" ? mx.vco2Lmin.toFixed(2) : ""}" /></td>
                  ${showExtraCols ? `<td><input id="mxVe" type="text" inputmode="decimal" class="cell-input cell-input-xs" placeholder="L/min" value="${typeof mx.veLmin === "number" ? mx.veLmin.toFixed(1) : ""}" /></td>` : ""}
                  <td id="mxRqCell" class="mono">${typeof mx.rq === "number" ? mx.rq.toFixed(2) : "–"}</td>
                  <td style="white-space:nowrap;">
                    <div style="display:flex;align-items:center;justify-content:flex-end;gap:6px;">
                      ${showExtraCols ? `<button type="button" id="fetchMaxRowBtn" class="btn btn-ghost btn-xs">Hent #</button>` : ""}
                      <label class="stopped-before-max-pill is-compact" title="Stoppet før max — udregn ikke kondital/VO2max, men behold Del 1 Submax i samme protokolgruppe ved sammenligning">
                        <input type="checkbox" class="js-stopped-before-max-chk" ${test.stoppedBeforeMax ? "checked" : ""} />
                        <span>⏹ Stoppet før max – udregn ikke kondital</span>
                      </label>
                    </div>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      </div>`)
    : "";

  const peakWattHtml = isCycling
    ? `
      <div id="peakWattDropZone" class="${isCombined ? "combined-module-card mod-peak" : "card"} mt-12" title="Du kan også trække SRM Peak .txt-filen direkte ind på dette kort">
        <div class="card-header" style="${isCombined ? "background:#faf5ff;" : ""}flex-wrap:wrap;gap:10px;">
          <div>
            ${isCombined ? `<span class="phase-step-pill p3" style="margin-bottom:3px;">Del 3 · Neuromuskulær Effekt</span>` : ""}
            <h2 style="margin:0;">Peak Power / Sprint uden maske 🚴</h2>
            <p class="card-sub">Registrér 1–2 eksplosive sprints uden maske — eller importér SRM Peak-fil / tekst (højeste sammenhængende Gns. Watt + 0,5s Peak Watt &amp; RPM).</p>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${(analysis.powerProfile?.bestAvgSprintWatt || analysis.powerProfile?.bestPeakWatt) ? `
              <span class="badge badge-neutral" style="background:#f3e8ff;color:#581c87;border-color:#d8b4fe;font-size:12px;">
                ${analysis.powerProfile.bestAvgSprintWatt ? `Bedste ${analysis.powerProfile.bestDurationSec || 6}s Gns: <strong>${Math.round(analysis.powerProfile.bestAvgSprintWatt)} W</strong> (${analysis.powerProfile.bestAvgSprintWkg ? analysis.powerProfile.bestAvgSprintWkg.toFixed(2) + " W/kg" : "–"}) · ` : ""}Peak (${(test.srmPeakSummary?.sampleIntervalSec || 0.5) >= 1 ? `${test.srmPeakSummary.sampleIntervalSec}s` : "0,5s"}): <strong>${analysis.powerProfile.bestPeakWatt ? Math.round(analysis.powerProfile.bestPeakWatt) + " W" : "–"}</strong>${analysis.powerProfile.bestPeakWkg ? ` (${analysis.powerProfile.bestPeakWkg.toFixed(2)} W/kg)` : ""}${analysis.powerProfile.bestMaxRpm ? ` · ${analysis.powerProfile.bestMaxRpm} RPM` : ""}${analysis.powerProfile.aprWatt ? ` · <span title="Anaerob Effektreserve (APR) = Peak Sprint Watt minus 5-min All-Out MAP Watt." style="text-decoration:underline dotted;cursor:help;">APR: +${Math.round(analysis.powerProfile.aprWatt)} W</span>` : ""}
              </span>` : ""}
            <div class="btn-group">
              <input id="srmPeakFileInput" type="file" accept=".txt,.csv,.tsv,*/*" multiple hidden />
              ${test.srmPeakSummary
                ? `<button type="button" id="viewRawSrmPeakBtn" class="btn btn-secondary btn-xs" style="border-color:#d8b4fe;background:#fff;color:#6b21a8;" title="Se, eksportér, skift eller nulstil SRM-rådata for Peak Power">📋 SRM Rådata${(getSrmRawCount(test.srmPeakRaw) || getSrmRawCount(test.srmRaw) || getSrmRawCount(mp.srmRaw)) ? ` (${getSrmRawCount(test.srmPeakRaw) || getSrmRawCount(test.srmRaw) || getSrmRawCount(mp.srmRaw)})` : ""}</button>`
                : `
                  <label class="btn btn-secondary btn-xs" style="cursor:pointer;border-color:#d8b4fe;background:#fff;color:#6b21a8;" onclick="document.getElementById('srmPeakFileInput')?.click(); return false;">
                    📂 Upload SRM Peak (.txt)
                  </label>
                  <button type="button" id="openPasteSrmPeakBtn" class="btn btn-ghost btn-xs" style="border:1px solid #e9d5ff;background:#fff;color:#6b21a8;">📋 Indsæt SRM-tekst</button>
                `
              }
            </div>
          </div>
        </div>
        <div class="card-body">
          ${(() => {
            const detectedSprintDt = Number(
              test.srmPeakSummary?.sampleIntervalSec ??
              test.peakPowerAttempts?.find((a) => a?.srmBurst?.dt)?.srmBurst?.dt ??
              0
            );
            const isCoarseSprintDt = detectedSprintDt > 1.0;
            const dtDisplay = detectedSprintDt > 0 ? `${String(detectedSprintDt).replace(".", ",")} sek` : "0,5 sek";
            return `
              ${test.srmPeakSummary ? `
                <div class="srm-peak-loaded-bar mb-10">
                  <span>⚡ <strong>SRM Peak:</strong> <code>${esc(test.srmPeakSummary.fileName || "SRM Peak")}</code> · ${test.srmPeakSummary.detectedSprintsCount || 1} spurt(er) fundet (${esc(dtDisplay)} opløsning)${test.srmPeakSummary.maxHr ? ` · SRM Maxpuls: <strong>${test.srmPeakSummary.maxHr} bpm</strong>` : ""}</span>
                  <span class="help-text">Ændrer du <strong>Sek</strong> herunder, genberegnes <strong>Gns. Watt</strong>, <strong>Gns. W/kg</strong> og <strong>Gns. RPM</strong> automatisk!</span>
                </div>
              ` : ""}
              ${isCoarseSprintDt ? `
                <div class="srm-coarse-sprint-warning mb-10" role="alert">
                  <div class="scsw-icon">⚠️</div>
                  <div class="scsw-body">
                    <strong>Lav tidsopløsning på sprintdata (${esc(dtDisplay)} interval i SRM-filen)</strong>
                    <div>En kort eksplosiv spurt udjævnes kraftigt ved måleintervaller over 1 sekund, så både Peak Watt og 6-sekunders Gns. Watt undervurderes. <strong>Anbefaling:</strong> Optag sprint-/peak-testen separat på SRM med <strong>0,5 sekunders opløsning</strong> (eller højst 1,0 sek) for valide sprintdata.</div>
                  </div>
                </div>
              ` : ""}
            `;
          })()}
          <div class="grid-2col">
            ${[0, 1].map((i) => {
              const att = test.peakPowerAttempts?.[i] || { label: `Sprint #${i + 1}`, maxWatt: null, avgWatt: null, durationSec: 6, maxRpm: null, avgRpm: null };
              const durVal = att.durationSec ?? 6;
              return `
                <div class="sprint-attempt-card">
                  <div class="sprint-card-head">
                    <span class="sprint-card-title">Sprint #${i + 1}</span>
                    ${att.srmBurst?.startTime ? `<span class="sprint-time-chip mono">@${esc(att.srmBurst.startTime)}</span>` : ""}
                  </div>

                  <div class="sprint-fields-grid">
                    <div class="compact-field is-primary-sprint-metric">
                      <label title="Højeste sammenhængende gennemsnitseffekt over antal sekunder i Sek-feltet">Gns. Watt (${durVal}s)</label>
                      <input type="text" inputmode="numeric" class="compact-input pw-avg pw-avg-hero" data-pwi="${i}" placeholder="f.eks. 770" value="${att.avgWatt ?? ""}" />
                    </div>

                    <div class="compact-field">
                      <label>Sek</label>
                      <input type="number" step="1" min="1" max="60" class="compact-input pw-dur" data-pwi="${i}" value="${durVal}" />
                    </div>

                    <div class="compact-field">
                      <label title="Højeste enkeltmåling i spurten">Peak (${(att.srmBurst?.dt || test.srmPeakSummary?.sampleIntervalSec || 0.5) >= 1 ? `${att.srmBurst?.dt || test.srmPeakSummary?.sampleIntervalSec}s` : "0,5s"})</label>
                      <input type="text" inputmode="numeric" class="compact-input pw-max" style="font-weight:700;" data-pwi="${i}" placeholder="f.eks. 810" value="${att.maxWatt ?? ""}" />
                    </div>

                    <div class="compact-field">
                      <label title="Gennemsnitlig kadence i det bedste ${durVal}s vindue">Gns. RPM (${durVal}s)</label>
                      <input type="text" inputmode="numeric" class="compact-input pw-avg-rpm" data-pwi="${i}" placeholder="RPM" value="${att.avgRpm ?? ""}" />
                    </div>

                    <div class="compact-field">
                      <label title="Højeste kadence (RPM) under spurten">Max RPM</label>
                      <input type="text" inputmode="numeric" class="compact-input pw-rpm" data-pwi="${i}" placeholder="RPM" value="${att.maxRpm ?? ""}" />
                    </div>

                    <div class="compact-field">
                      <label>Gns. W/kg</label>
                      <div class="sprint-stat-readout is-hero mono pw-avg-wkg-readout" data-pwi="${i}">${att.avgWatt && sm.weightKg ? (att.avgWatt / sm.weightKg).toFixed(2) : "–"}</div>
                    </div>

                    <div class="compact-field">
                      <label>Peak W/kg</label>
                      <div class="sprint-stat-readout mono pw-wkg-readout" data-pwi="${i}">${att.maxWatt && sm.weightKg ? (att.maxWatt / sm.weightKg).toFixed(2) : "–"}</div>
                    </div>
                  </div>
                </div>`;
            }).join("")}
          </div>
        </div>
      </div>`
    : "";

  const invalidBannerHtml = test.isInvalidTest
    ? `
      <div class="invalid-test-banner mb-12">
        <div>
          <strong>🚫 Markeret som dårlig / ugyldig test:</strong>
          <span>Testen beholdes som historik på udøveren, men tæller <strong>ikke</strong> med i Tværanalyse, Udstyrsvurdering, Sammenligning eller fejlmeldinger.</span>
        </div>
        <button type="button" id="dvUnmarkInvalidTestBtn" class="btn btn-secondary btn-xs">Gendan som gyldig test</button>
      </div>`
    : "";

  container.innerHTML = `
    ${invalidBannerHtml}
    <!-- Three clean, compact field-group columns (max 2 rows each): 1. Testindstillinger | 2. Testperson | 3. Udstyr & Tester -->
    <div class="data-meta-groups mb-12">
      <!-- Column 1: Testindstillinger -->
      <div class="field-group-box">
        <div class="field-group-title" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <span>⚙️ Testindstillinger</span>
          <label class="invalid-test-toggle-pill ${test.isInvalidTest ? "is-active" : ""}" title="Markér hele testen som dårlig/ugyldig, hvis målingerne er ubrugelige — udelades fra al tværanalyse, sammenligning, statistik og fejlmeldinger">
            <input type="checkbox" class="js-invalid-test-chk" ${test.isInvalidTest ? "checked" : ""} />
            <span>🚫 Dårlig test</span>
          </label>
        </div>
        <div class="field-group-row mb-8">
          <div class="compact-field" style="flex:1;min-width:140px;">
            <label for="cmpLabel">Testnavn</label>
            <input id="cmpLabel" type="text" class="compact-input" style="width:100%;" value="${esc(test.label || "")}" />
          </div>
          <div class="compact-field">
            <label for="cmpDate">Dato</label>
            <input id="cmpDate" type="date" class="compact-input compact-input-med" value="${esc(toIsoDateInputValue(test.date))}" />
          </div>
        </div>
        <div class="field-group-row">
          <div class="compact-field">
            <label for="cmpModality">Modalitet</label>
            <select id="cmpModality" class="compact-input" style="width:124px;">
              <option value="running" ${!isCycling ? "selected" : ""}>🏃 Løb (km/t)</option>
              <option value="cycling" ${isCycling ? "selected" : ""}>🚴 Cykel (Watt)</option>
            </select>
          </div>
          <div class="compact-field" style="flex:1;min-width:155px;">
            <label for="cmpIsMax">Testtype</label>
            <select id="cmpIsMax" class="compact-input" style="width:100%;">
              <option value="combined" ${isCombined ? "selected" : ""}>${isCycling ? "Kombineret (Submax → 5m → Peak)" : "Kombineret (Submax + Rampe)"}</option>
              <option value="max_step" ${!isCombined && test.isMaxTest && test.protocolType !== "vo2_max" ? "selected" : ""}>Trappetest direkte til Max</option>
              <option value="submax_cutoff" ${!isCombined && !test.isMaxTest ? "selected" : ""}>Submax med cutoff</option>
              <option value="max_ramp" ${!isCombined && test.isMaxTest && test.protocolType === "vo2_max" ? "selected" : ""}>${isCycling ? "5 min All-Out + Peak" : "Kun Max-Rampe"}</option>
            </select>
          </div>
          ${!isCycling && test.protocolType !== "vo2_max" ? `
            <div class="compact-field">
              <label for="cmpFixedIncline">Hældning (%)</label>
              <input id="cmpFixedIncline" type="text" inputmode="decimal" class="compact-input" style="width:64px;" value="${test.fixedInclinePct ?? 0}" title="Fast båndhældning på submax-trin (%)" />
            </div>
          ` : ""}
          ${isCycling && test.protocolType !== "vo2_max" ? `
            <div class="compact-field">
              <label for="cmpStepDurMin">Trintid (min)</label>
              <input id="cmpStepDurMin" type="text" inputmode="decimal" class="compact-input" style="width:68px;" value="${test.stepDurationMin ?? 4}" title="Varighed pr. watt-trin uden laktatpause (bruges til auto-opdeling)" />
            </div>
          ` : ""}
        </div>

      </div>

      <!-- Column 2: Testperson (Vægt & Højde øverst · Køn & Fødselsdato lækkert nedenunder; redigérbar dato hvis tom!) -->
      <div class="field-group-box">
        <div class="field-group-title">
          <span>👤 Testperson</span>
        </div>
        <div class="field-group-row mb-8">
          <div class="compact-field" style="flex:1;min-width:78px;">
            <label for="cmpWeight">Vægt (kg)</label>
            <input id="cmpWeight" type="text" inputmode="decimal" class="compact-input" style="width:100%;" placeholder="kg" value="${sm.weightKg ?? ""}" />
          </div>
          <div class="compact-field" style="flex:1;min-width:78px;">
            <label for="cmpHeight">Højde (cm)</label>
            <input id="cmpHeight" type="text" inputmode="decimal" class="compact-input" style="width:100%;" placeholder="cm" value="${sm.heightCm ?? ""}" />
          </div>
          ${!analysis.isMaxTest ? `
            <div class="compact-field" style="flex:1;min-width:86px;">
              <label for="cmpMeasHr">Kendt HRmax</label>
              <input id="cmpMeasHr" type="number" step="1" class="compact-input" style="width:100%;" placeholder="bpm" value="${sm.measuredMaxHr ?? ""}" />
            </div>
          ` : ""}
        </div>

        <!-- Clean Profile Sub-Row underneath: Køn & Fødselsdato (editable date input right away when empty!) -->
        <div class="tp-under-row">
          <div class="tp-under-item">
            <span class="tp-under-lbl">Køn</span>
            <select id="cmpSexInline" class="tp-sex-select" title="Skift køn på udøveren">
              <option value="Mand" ${prof.sex !== "Kvinde" ? "selected" : ""}>♂ Mand</option>
              <option value="Kvinde" ${prof.sex === "Kvinde" ? "selected" : ""}>♀ Kvinde</option>
            </select>
          </div>

          <div class="tp-under-item" style="flex:1;min-width:136px;">
            <span class="tp-under-lbl">Fødselsdato</span>
            ${prof.dob && !test._editingDobInline ? `
              <div class="tp-dob-filled">
                <span class="mono">🎂 ${esc(formatDobShortDk(prof.dob))}</span>
                <button type="button" id="cmpEditDobToggleBtn" class="tp-dob-edit-btn" title="Ret fødselsdato">✎</button>
              </div>
            ` : `
              <input
                id="cmpDob"
                type="date"
                class="compact-input tp-dob-input"
                value="${esc(toIsoDateInputValue(prof.dob))}"
                title="Indtast udøverens fødselsdato"
              />
            `}
          </div>
        </div>
      </div>

      <!-- Column 3: Udstyr & Tester (all 3 use unified searchable dropdowns showing ALL previously used machines, meters & testers!) -->
      <div class="field-group-box">
        <div class="field-group-title" style="justify-content:space-between;">
          <span>🔬 Udstyr &amp; Tester</span>
          <button type="button" id="pinDefaultEquipBtn" class="btn btn-ghost btn-xs" style="padding:1px 6px;font-size:10.5px;text-transform:none;" title="Gem iltmaskine og laktatmåler som standard for nye tests">★ Sæt som standard</button>
        </div>
        <div class="field-group-row mb-8">
          <div class="compact-field" style="flex:1;min-width:112px;">
            <label for="cmpGasAnalyzer">Iltmaskine</label>
            <div class="equip-combo-wrap" id="gasComboWrap">
              <input id="cmpGasAnalyzer" type="text" autocomplete="off" class="compact-input tester-combo-input" placeholder="Søg eller tilføj iltmaskine..." value="${esc(test.equipment?.gasAnalyzer ?? labSettings?.defaultGasAnalyzer ?? "")}" />
              <button type="button" class="tester-combo-chevron" data-combo-toggle="gas" aria-label="Vis alle iltmaskiner" title="Vis alle iltmaskiner">▾</button>
              <div id="gasComboMenu" class="tester-combo-menu hidden" role="listbox"></div>
            </div>
          </div>
          <div class="compact-field" style="flex:1;min-width:118px;">
            <label for="cmpLactateMeter">Laktatmåler</label>
            <div class="equip-combo-wrap" id="meterComboWrap">
              <input id="cmpLactateMeter" type="text" autocomplete="off" class="compact-input tester-combo-input" placeholder="Søg eller tilføj laktatmåler..." value="${esc(test.equipment?.lactateMeter ?? labSettings?.defaultLactateMeter ?? "")}" />
              <button type="button" class="tester-combo-chevron" data-combo-toggle="meter" aria-label="Vis alle laktatmålere" title="Vis alle laktatmålere">▾</button>
              <div id="meterComboMenu" class="tester-combo-menu hidden" role="listbox"></div>
            </div>
          </div>
        </div>
        <div class="field-group-row">
          <div class="compact-field" style="flex:1;width:100%;">
            <label for="cmpTester">Tester</label>
            <div class="equip-combo-wrap tester-combo-wrap" id="testerComboWrap">
              <input
                id="cmpTester"
                type="text"
                autocomplete="off"
                class="compact-input tester-combo-input"
                placeholder="Vælg eller tilføj tester..."
                value="${esc(test.equipment?.tester ?? labSettings?.lastTester ?? "")}"
              />
              <button type="button" id="testerComboToggleBtn" class="tester-combo-chevron" aria-label="Åbn liste over testere" title="Vælg eller tilføj tester">▾</button>
              <div id="testerComboMenu" class="tester-combo-menu hidden" role="listbox"></div>
            </div>
          </div>
        </div>
      </div>
    </div>

    ${uploadBannerHtml}
    ${timelineHtml}
    ${maxDetectCardsHtml}

    ${buildAnomalyAlertsHtml(test, analysis)}

    <!-- Step & Paper Lactate Entry Table -->
    <div class="${isCombined ? "combined-module-card mod-submax" : "card"}">
      <div class="card-header step-card-header-stacked">
        <div class="step-card-toprow">
          <div style="min-width:0;flex:1;">
            ${isCombined ? `<span class="phase-step-pill p1" style="margin-bottom:3px;">Del 1 · Submaksimal Trappetest${isCycling ? " (uden laktatpauser)" : ""}</span>` : ""}
            <h2 style="margin:0;">${isCombined ? `Submaksimale trin (${unit}, Laktat &amp; ${isCycling ? "GE %" : "Løbeøkonomi"})` : `Trin &amp; Papirnotater (${unit} &amp; Laktat${!isCycling && test.protocolType !== "vo2_max" && test.fixedInclinePct ? ` · ${test.fixedInclinePct}% hældning` : ""})`}</h2>
            <p class="card-sub">${isCycling ? "Kontinuerlige watt-trin uden laktatpauser — sidste 60 sekunders steady-state VO2/puls udtrækkes automatisk ved hvert trins sluttid." : "Tast hastighed/watt og dine laktatmålinger fra papiret. Skriver du sluttid (<code>mm:ss</code>) eller rækker, udtrækkes sidste minuts VO2, VCO2, VE, RQ og puls automatisk."}</p>
          </div>
          <button type="button" id="openIpadQrBtn" class="btn btn-secondary btn-xs ipad-host-qr-btn ipad-corner-btn ${test.liveCaptureSession?.status === "open" ? (test.liveCaptureSession?.ipadConnected ? "is-connected" : "is-waiting") : ""}" title="${test.liveCaptureSession?.status === "open" ? (test.liveCaptureSession?.ipadConnected ? "iPad forbundet live — klik for QR / Lås / Slet" : "QR-session klar — venter på scanning") : "Åbn QR-kode til Hjælper-iPad"}">
            <span class="ipad-host-dot"></span>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM19 14h2v2h-2zM14 19h2v2h-2zM18 18h3v3h-3z"/></svg>
            <span>iPad QR</span>
          </button>
        </div>

        <div class="step-card-toolbar">
          <div class="btn-group">
            <button type="button" id="addStepBtn" class="btn btn-primary btn-sm">+ Tilføj trin</button>
            <button type="button" id="pasteOldStepsBtn" class="btn btn-accent btn-sm" title="Indsæt laktat eller trindata fra Excel">Indsæt laktat / trin fra Excel</button>
            <button type="button" id="recalcInnocorStepsBtn" class="btn btn-secondary btn-sm">Opdater fra Innocor</button>
            <button type="button" id="markLastIncompleteBtn" class="btn btn-ghost btn-xs" title="Markér sidste trin som ufuldstændigt (nulstiller VO2 på trinnet, hvis VO2 ikke nåede at komme med)">⚠ Sidste trin ufuldst.</button>
          </div>
          <button type="button" id="toggleExtraStepColsBtn" class="btn ${showExtraCols ? "btn-primary" : "btn-ghost"} btn-xs step-cols-right-btn" title="Vis eller skjul ekstra kolonner (Række #, VE, Økonomi/GE%)">
            ${showExtraCols ? "▾ Skjul ekstra kolonner" : "▸ Flere kolonner (VE, Økon., #)"}
          </button>
        </div>
      </div>
      <div class="card-body table-responsive">
        ${!isCombined && isCycling && isPureMax ? srmAllOutBarHtml : ""}
        <table class="data-table data-table-dark">
          <thead>
            <tr>
              <th>Trin</th>
              <th>Sluttid (mm:ss)</th>
              <th>Intensitet (${unit})</th>
              ${showStandaloneCycCadCol ? `<th>RPM</th>` : ""}
              ${showPerStepLactateCol ? `<th>Laktat (mM)</th>` : ""}
              <th>Puls (bpm)</th>
              ${showPerRowInclineCol ? `<th>${isCycling ? "W/kg" : "Hæld %"}</th>` : ""}
              ${showExtraCols ? `<th>Fra #</th><th>Til #</th>` : ""}
              <th>VO2 (L)</th>
              <th>VCO2 (L)</th>
              ${showExtraCols ? `<th>VE (L)</th>` : ""}
              <th>R-værdi</th>
              ${showPlateauCol ? `<th>${!isPureMax ? "Plateau / CV%" : "CV% VO2"}</th>` : ""}
              ${showExtraCols ? `<th>${isCycling ? "GE %" : "Økon."}</th>` : ""}
              <th></th>
            </tr>
          </thead>
          <tbody id="dataStepsBody">${stepRowsHtml}</tbody>
          ${analysis.isPlannedMaxTest && !isCombined ? (() => {
            const trailingSpan = 1 + (showPlateauCol ? 1 : 0) + (showExtraCols ? 1 : 0);
            const middleSpan = 5
              + (showStandaloneCycCadCol ? 1 : 0)
              + (showPerStepLactateCol ? 1 : 0)
              + (showPerRowInclineCol ? 1 : 0)
              + (showExtraCols ? 3 : 0);
            if (analysis.stoppedBeforeMax) {
              return `
                <tfoot>
                  <tr style="background:#fffbeb;border-top:2px solid #f59e0b;">
                    <td><strong style="color:#92400e;">⏹ Maksimal (30s peak)</strong></td>
                    <td colspan="${middleSpan}" style="font-size:12px;color:#78350f;">
                      <strong>Stoppet før max</strong> — VO2peak, kondital og ModDmax udregnes ikke (alle trin før stoppet sammenlignes fortsat).
                    </td>
                    <td colspan="${trailingSpan}" style="text-align:right;white-space:nowrap;">
                      <label class="stopped-before-max-pill is-compact is-active" title="Fjern flueben for at genaktivere beregning af VO2peak og kondital">
                        <input type="checkbox" class="js-stopped-before-max-chk" checked />
                        <span>⏹ Stoppet før max – udregn ikke kondital</span>
                      </label>
                    </td>
                  </tr>
                </tfoot>`;
            }
            return `
              <tfoot>
                <tr style="background:#f8fafc;border-top:2px solid #0f1d2d;">
                  <td><strong>${isPureMax ? "Maksimal / Slutnotering" : "Maksimal (30s peak)"}</strong></td>
                  <td class="help-text">${isPureMax ? "Ved afbrydelse" : "Højeste 3 målinger"}</td>
                  <td><input id="mxInt" type="text" inputmode="decimal" class="cell-input" placeholder="${unit}" value="${mx.intensity ?? ""}" /></td>
                  ${showStandaloneCycCadCol ? `<td class="mono">${test.srmAllOut?.avgCadence ? `${test.srmAllOut.avgCadence}` : "–"}</td>` : ""}
                  ${showPerStepLactateCol ? `<td><input id="mxLac" type="text" inputmode="decimal" class="cell-input" placeholder="mmol/L" value="${mx.lactate ?? ""}" /></td>` : ""}
                  <td><input id="mxHr" type="text" inputmode="numeric" class="cell-input ${analysis.dataDiagnostics?.hrAnomaly?.flagMaxHr ? "cell-input-anomaly" : ""}" placeholder="bpm" value="${mx.hr ?? ""}" /></td>
                  ${showPerRowInclineCol ? `<td>${isPureMax ? `<span class="help-text">Slut</span>` : "–"}</td>` : ""}
                  ${showExtraCols ? `<td><input id="mxR1" type="number" step="1" class="cell-input cell-input-xs" value="${mx.fromRow ?? ""}" /></td><td><input id="mxR2" type="number" step="1" class="cell-input cell-input-xs" value="${mx.toRow ?? ""}" /></td>` : ""}
                  <td><input id="mxVo2" type="text" inputmode="decimal" class="cell-input" placeholder="L/min" value="${typeof mx.vo2Lmin === "number" ? mx.vo2Lmin.toFixed(2) : ""}" /></td>
                  <td><input id="mxVco2" type="text" inputmode="decimal" class="cell-input" placeholder="L/min" title="VCO2 (L/min) — R-værdi beregnes automatisk" value="${typeof mx.vco2Lmin === "number" ? mx.vco2Lmin.toFixed(2) : ""}" /></td>
                  ${showExtraCols ? `<td><input id="mxVe" type="text" inputmode="decimal" class="cell-input cell-input-xs" placeholder="L/min" value="${typeof mx.veLmin === "number" ? mx.veLmin.toFixed(1) : ""}" /></td>` : ""}
                  <td id="mxRqCell" class="mono">${typeof mx.rq === "number" ? mx.rq.toFixed(2) : "–"}</td>
                  <td colspan="${trailingSpan}" style="white-space:nowrap;">
                    <div style="display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;">
                      ${showExtraCols ? `<button type="button" id="fetchMaxRowBtn" class="btn btn-ghost btn-xs">Hent max fra #</button>` : ""}
                      ${!isPureMax ? `
                        <label class="stopped-before-max-pill is-compact" title="Markér hvis testen blev stoppet før max — beholder protokollen til sammenligning af alt før stoppet, men udregner ikke kondital/VO2peak">
                          <input type="checkbox" class="js-stopped-before-max-chk" ${test.stoppedBeforeMax ? "checked" : ""} />
                          <span>⏹ Stoppet før max – udregn ikke kondital</span>
                        </label>
                      ` : ""}
                    </div>
                  </td>
                </tr>
              </tfoot>`;
          })() : ""}
        </table>

        <div class="flex-between mt-12" style="gap:12px;">
          <div style="flex:1;">
            <label class="help-text"><strong>Testnoter / Kommentar</strong></label>
            <input id="cmpNotes" type="text" class="text-input mt-4" placeholder="Noter om opvarmning, ufuldstændige trin, dagsform..." value="${esc(test.notes || "")}" />
          </div>
          ${!analysis.isMaxTest ? `
            <div class="compact-field">
              <label for="cmpBorg">Slut Borg RPE (6–20)</label>
              <input id="cmpBorg" type="number" min="6" max="20" step="1" class="compact-input" style="width:86px;" placeholder="6-20" value="${sm.borgPeak ?? ""}" />
            </div>
          ` : ""}
        </div>
      </div>
    </div>

    ${combinedMaxModuleHtml}
    ${peakWattHtml}
  `;

  let liveKeystrokeSaveTimer = null;
  let deferredRenderTimer = null;

  // True when user is mid-typing a decimal separator (e.g. "4," or "15." or "-"): wait for next digit or blur!
  const isMidDecimalTyping = (rawStr) => {
    const s = String(rawStr ?? "").trim();
    return s === "-" || s === "+" || /[.,]$/.test(s);
  };

  // Quiet save while actively typing inside an input: saves immediately to localStorage (with fresh timestamp),
  // NEVER touches the DOM, and waits 1.8s of typing silence before syncing to Cloud!
  const queueQuietLiveSave = () => {
    if (liveKeystrokeSaveTimer) clearTimeout(liveKeystrokeSaveTimer);
    liveKeystrokeSaveTimer = setTimeout(() => {
      liveKeystrokeSaveTimer = null;
      onSave({ typing: true });
    }, 220);
  };

  // Immediate save + synchronous render (for button clicks, file uploads, protocol switches)
  const saveAndRender = () => {
    if (liveKeystrokeSaveTimer) { clearTimeout(liveKeystrokeSaveTimer); liveKeystrokeSaveTimer = null; }
    if (deferredRenderTimer) { clearTimeout(deferredRenderTimer); deferredRenderTimer = null; }
    onSave();
    onRefreshHeader();
    renderDataPage({ athlete, test, labSettings, onUpdateLabEquipment, onSave, onRefreshHeader, onOpenRawInnocor, onOpenNewTestModal, onOpenCloudSettings, resolveLiveTarget, onLiveTargetUpdated });
  };

  // Field commit save + next-tick render (for input "change" / blur events):
  // Saves data synchronously right away, then lets the browser finish moving focus to whichever next input/button the user clicked BEFORE rebuilding the DOM!
  const commitFieldAndRender = () => {
    if (liveKeystrokeSaveTimer) { clearTimeout(liveKeystrokeSaveTimer); liveKeystrokeSaveTimer = null; }
    onSave();
    onRefreshHeader();
    if (deferredRenderTimer) clearTimeout(deferredRenderTimer);
    deferredRenderTimer = setTimeout(() => {
      deferredRenderTimer = null;
      const subDataPanel = document.getElementById("subtab-data");
      if (subDataPanel && subDataPanel.classList.contains("hidden")) return;
      captureCurrentFocusBeforeRender(container);
      renderDataPage({ athlete, test, labSettings, onUpdateLabEquipment, onSave, onRefreshHeader, onOpenRawInnocor, onOpenNewTestModal, onOpenCloudSettings, resolveLiveTarget, onLiveTargetUpdated });
    }, 0);
  };

  const notifyOwnerUpdated = () => {
    if (onLiveTargetUpdated && athlete?.id && test?.id) {
      onLiveTargetUpdated(athlete.id, test.id);
    } else {
      saveAndRender();
    }
  };
  ensureHostLiveCaptureSync({
    athlete,
    test,
    resolveLiveTarget,
    onLiveTargetUpdated: onLiveTargetUpdated || (() => saveAndRender())
  });
  document.getElementById("openIpadQrBtn")?.addEventListener("click", () => {
    openHostIpadQrModal({
      test,
      athlete,
      labSettings,
      resolveLiveTarget,
      onLiveTargetUpdated: onLiveTargetUpdated || (() => saveAndRender()),
      onTestUpdated: notifyOwnerUpdated,
      onOpenCloudSettings
    });
  });

  bindAnomalyAlertEvents(container, { test, analysis, onSaveAndRerender: saveAndRender });

  document.getElementById("cmpLabel")?.addEventListener("input", (e) => { test.label = e.target.value; queueQuietLiveSave(); });
  document.getElementById("cmpLabel")?.addEventListener("change", (e) => { test.label = e.target.value; commitFieldAndRender(); });
  // Smooth Date Editing: HTML5 <input type="date"> fires "change" after typing the very first segment (day/year digit)!
  // Save quietly in memory while typing, and only re-render DOM once the user blurs or presses Enter!
  (() => {
    const dateInp = document.getElementById("cmpDate");
    if (!dateInp) return;
    let initialDate = test.date || "";
    const quietUpdateDate = () => {
      const val = dateInp.value;
      if (!val) return;
      const yr = Number(val.slice(0, 4));
      if (yr >= 1900 && yr <= 2100) {
        if (val !== initialDate) test.dateManuallyEdited = true;
        test.date = val;
        if (prof.dob) {
          const th = calcTheoreticalMaxHr(prof.dob, test.date);
          if (th) test.sessionMetrics.estMaxHr = th;
        }
        queueQuietLiveSave();
      }
    };
    dateInp.addEventListener("input", quietUpdateDate);
    dateInp.addEventListener("change", quietUpdateDate);
    dateInp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        dateInp.blur();
      }
    });
    dateInp.addEventListener("blur", () => {
      const val = dateInp.value;
      if (val) test.date = val;
      if (prof.dob && test.date) {
        const th = calcTheoreticalMaxHr(prof.dob, test.date);
        if (th) test.sessionMetrics.estMaxHr = th;
      }
      if ((test.date || "") !== initialDate) {
        test.dateManuallyEdited = true;
        saveAndRender();
      }
    });
  })();
  document.getElementById("cmpModality")?.addEventListener("change", (e) => { test.modality = e.target.value; saveAndRender(); });
  document.getElementById("cmpIsMax")?.addEventListener("change", (e) => {
    const v = e.target.value;
    if (v === "combined") {
      test.isMaxTest = true;
      test.protocolType = "combined_submax_max";
      test.templateKey = test.modality === "cycling" ? "cycle_combined" : "run_combined";
      ensureMaxPhaseOnTest(test);
      if (test.innocor?.series?.length && test.maxPhase.fileMode !== "separate_file" && !(test.maxPhase.steps || []).some((s) => Number(s.fromRow) > 0)) {
        detectAndApplyMaxPhaseAfterPauseOnly(false);
      }
    } else if (v === "submax_cutoff") {
      test.isMaxTest = false;
      test.stoppedBeforeMax = false;
      test.protocolType = "submax_vo2";
      test.templateKey = test.modality === "cycling" ? "cycle_submax_step" : "run_submax_cutoff";
    } else if (v === "max_ramp") {
      test.isMaxTest = true;
      test.stoppedBeforeMax = false;
      test.protocolType = "vo2_max";
      test.templateKey = test.modality === "cycling" ? "cycle_5min_allout" : "run_vo2_ramp";
    } else {
      test.isMaxTest = true;
      test.protocolType = "vo2_submax_to_max";
      test.templateKey = test.modality === "cycling" ? "cycle_step_to_max" : "run_submax_to_max";
    }
    saveAndRender();
  });
  container.querySelectorAll(".js-stopped-before-max-chk").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      test.stoppedBeforeMax = Boolean(e.target.checked);
      saveAndRender();
    });
  });
  container.querySelectorAll(".js-invalid-test-chk").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      test.isInvalidTest = Boolean(e.target.checked);
      notifyOwnerUpdated();
    });
  });
  document.getElementById("dvUnmarkInvalidTestBtn")?.addEventListener("click", () => {
    test.isInvalidTest = false;
    notifyOwnerUpdated();
  });
  document.getElementById("cmpStepDurMin")?.addEventListener("change", (e) => {
    test.stepDurationMin = Math.max(1, numOrNull(e.target.value) || 4);
    commitFieldAndRender();
  });
  document.getElementById("cmpFixedIncline")?.addEventListener("change", (e) => {
    const incVal = numOrNull(e.target.value) ?? 0;
    test.fixedInclinePct = incVal;
    for (const st of test.steps || []) st.inclineOrWkg = incVal;
    commitFieldAndRender();
  });
  document.getElementById("cmpWeight")?.addEventListener("change", (e) => { test.sessionMetrics.weightKg = numOrNull(e.target.value); commitFieldAndRender(); });
  document.getElementById("cmpHeight")?.addEventListener("change", (e) => { test.sessionMetrics.heightCm = numOrNull(e.target.value); commitFieldAndRender(); });
  document.getElementById("cmpSexInline")?.addEventListener("change", (e) => {
    if (athlete) {
      if (!athlete.profile) athlete.profile = {};
      athlete.profile.sex = e.target.value;
    }
    saveAndRender();
  });

  document.getElementById("cmpEditDobToggleBtn")?.addEventListener("click", () => {
    test._editingDobInline = true;
    renderDataPage({ athlete, test, labSettings, onUpdateLabEquipment, onSave, onRefreshHeader, onOpenRawInnocor, onOpenNewTestModal, onOpenCloudSettings, resolveLiveTarget, onLiveTargetUpdated });
    setTimeout(() => document.getElementById("cmpDob")?.focus(), 20);
  });

  (() => {
    const dobInp = document.getElementById("cmpDob");
    if (!dobInp) return;
    let initialDob = athlete?.profile?.dob || "";
    const quietUpdateDob = () => {
      const val = dobInp.value;
      if (!val || !athlete) return;
      const yr = Number(val.slice(0, 4));
      if (yr >= 1900 && yr <= 2100) {
        if (!athlete.profile) athlete.profile = {};
        athlete.profile.dob = val;
        const th = calcTheoreticalMaxHr(val, test.date);
        if (th) test.sessionMetrics.estMaxHr = th;
        queueQuietLiveSave();
      }
    };
    dobInp.addEventListener("input", quietUpdateDob);
    dobInp.addEventListener("change", quietUpdateDob);
    dobInp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        dobInp.blur();
      }
    });
    dobInp.addEventListener("blur", () => {
      const val = dobInp.value;
      const wasInlineEdit = Boolean(test._editingDobInline);
      delete test._editingDobInline;
      if (athlete && val) {
        const yr = Number(val.slice(0, 4));
        if (yr >= 1900 && yr <= 2100) {
          if (!athlete.profile) athlete.profile = {};
          athlete.profile.dob = val;
          const th = calcTheoreticalMaxHr(val, test.date);
          if (th) test.sessionMetrics.estMaxHr = th;
        }
      } else if (athlete && val === "" && initialDob) {
        athlete.profile.dob = "";
      }
      if ((athlete?.profile?.dob || "") !== initialDob) {
        saveAndRender();
      } else if (wasInlineEdit) {
        renderDataPage({ athlete, test, labSettings, onUpdateLabEquipment, onSave, onRefreshHeader, onOpenRawInnocor, onOpenNewTestModal, onOpenCloudSettings, resolveLiveTarget, onLiveTargetUpdated });
      }
    });
  })();

  document.getElementById("cmpEstHr")?.addEventListener("change", (e) => { test.sessionMetrics.estMaxHr = numOrNull(e.target.value); commitFieldAndRender(); });
  document.getElementById("cmpMeasHr")?.addEventListener("change", (e) => { test.sessionMetrics.measuredMaxHr = numOrNull(e.target.value); commitFieldAndRender(); });
  document.getElementById("cmpBorg")?.addEventListener("change", (e) => { test.sessionMetrics.borgPeak = numOrNull(e.target.value); commitFieldAndRender(); });
  document.getElementById("cmpNotes")?.addEventListener("change", (e) => { test.notes = e.target.value; onSave(); });
  if (!test.equipment) {
    test.equipment = {
      gasAnalyzer: labSettings?.defaultGasAnalyzer || "",
      lactateMeter: labSettings?.defaultLactateMeter || "",
      tester: labSettings?.lastTester || ""
    };
  }

  document.getElementById("toggleExtraStepColsBtn")?.addEventListener("click", () => {
    showExtraStepTableCols = !showExtraStepTableCols;
    renderDataPage({ athlete, test, labSettings, onUpdateLabEquipment, onSave, onRefreshHeader, onOpenRawInnocor, onOpenNewTestModal, onOpenCloudSettings, resolveLiveTarget, onLiveTargetUpdated });
  });

  // Unified Searchable Dropdown Combo for Iltmaskine, Laktatmåler & Tester (always shows ALL used items across tests, even when field already has a value!)
  const bindEquipOrTesterCombo = ({ wrapId, inputId, menuId, icon, itemNoun, getKnownItems, getCurrentValue, onCommit }) => {
    const wrap = document.getElementById(wrapId);
    const inp = document.getElementById(inputId);
    const menu = document.getElementById(menuId);
    const toggleBtn = wrap?.querySelector(".tester-combo-chevron");
    if (!wrap || !inp || !menu) return;

    let isPickingFromMenu = false;

    const closeAllOtherComboMenus = () => {
      container.querySelectorAll(".tester-combo-menu").forEach((m) => {
        if (m !== menu) m.classList.add("hidden");
      });
    };

    const commitVal = (rawVal) => {
      const clean = String(rawVal ?? "").trim();
      menu.classList.add("hidden");
      inp.value = clean;
      onCommit(clean);
    };

    const renderMenu = (filterQuery = "") => {
      const known = Array.from(new Set((getKnownItems() || []).map((s) => String(s || "").trim()).filter(Boolean)));
      const curActive = String(getCurrentValue() || "").trim();
      if (curActive && !known.includes(curActive)) known.unshift(curActive);

      const q = String(filterQuery || "").trim();
      const qLow = q.toLowerCase();
      const matches = qLow ? known.filter((name) => name.toLowerCase().includes(qLow)) : known;
      const exactExists = qLow ? known.some((name) => name.toLowerCase() === qLow) : true;

      let html = matches.map((name) => {
        const isAct = name === curActive;
        return `
          <button type="button" class="tester-combo-option ${isAct ? "is-active" : ""}" data-pick-val="${esc(name)}">
            <span>${icon} ${esc(name)}</span>
            ${isAct ? `<span class="tester-act-check">✓</span>` : ""}
          </button>`;
      }).join("");

      if (q && !exactExists) {
        html += `
          <button type="button" class="tester-combo-option is-add-new" data-pick-val="${esc(q)}">
            <span>+ Tilføj <strong>"${esc(q)}"</strong> som ${itemNoun}</span>
          </button>`;
      } else if (!q && !known.length) {
        html = `<div class="tester-combo-empty">Skriv navn for at tilføje ${itemNoun}...</div>`;
      } else if (!q && known.length) {
        html += `
          <button type="button" class="tester-combo-option is-prompt-new" data-clear-for-new="1">
            <span>+ Tilføj ny ${itemNoun}...</span>
          </button>`;
      }

      menu.innerHTML = html;

      menu.querySelectorAll("[data-pick-val]").forEach((optBtn) => {
        optBtn.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          isPickingFromMenu = true;
          commitVal(optBtn.dataset.pickVal);
          setTimeout(() => { isPickingFromMenu = false; }, 80);
        });
        optBtn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          if (!menu.classList.contains("hidden")) {
            commitVal(optBtn.dataset.pickVal);
          }
        });
      });

      menu.querySelector("[data-clear-for-new]")?.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        isPickingFromMenu = true;
        inp.value = "";
        inp.placeholder = `Skriv ny ${itemNoun} og tryk Enter...`;
        inp.focus();
        renderMenu("");
        setTimeout(() => { isPickingFromMenu = false; }, 80);
      });
    };

    inp.addEventListener("focus", () => {
      closeAllOtherComboMenus();
      // Pass "" on initial focus so ALL known testers/machines/meters are shown even when an item is already selected!
      renderMenu("");
      menu.classList.remove("hidden");
    });

    inp.addEventListener("click", () => {
      if (menu.classList.contains("hidden")) {
        closeAllOtherComboMenus();
        renderMenu("");
        menu.classList.remove("hidden");
      }
    });

    inp.addEventListener("input", () => {
      renderMenu(inp.value);
      menu.classList.remove("hidden");
    });

    inp.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        commitVal(inp.value);
      } else if (ev.key === "Escape") {
        menu.classList.add("hidden");
        inp.value = getCurrentValue() || "";
        inp.blur();
      }
    });

    inp.addEventListener("blur", () => {
      setTimeout(() => {
        if (isPickingFromMenu) return;
        menu.classList.add("hidden");
        const typed = inp.value.trim();
        const prev = String(getCurrentValue() || "").trim();
        if (typed !== prev) {
          commitVal(typed);
        }
      }, 150);
    });

    toggleBtn?.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (menu.classList.contains("hidden")) {
        closeAllOtherComboMenus();
        renderMenu("");
        menu.classList.remove("hidden");
        inp.focus();
        inp.select();
      } else {
        menu.classList.add("hidden");
      }
    });
  };

  bindEquipOrTesterCombo({
    wrapId: "gasComboWrap",
    inputId: "cmpGasAnalyzer",
    menuId: "gasComboMenu",
    icon: "🔬",
    itemNoun: "iltmaskine",
    getKnownItems: () => labSettings?.knownGasAnalyzers || [],
    getCurrentValue: () => test.equipment?.gasAnalyzer ?? "",
    onCommit: (val) => {
      test.equipment.gasAnalyzer = val;
      if (onUpdateLabEquipment) onUpdateLabEquipment({ gasAnalyzer: val }, false);
      saveAndRender();
    }
  });

  bindEquipOrTesterCombo({
    wrapId: "meterComboWrap",
    inputId: "cmpLactateMeter",
    menuId: "meterComboMenu",
    icon: "🩸",
    itemNoun: "laktatmåler",
    getKnownItems: () => labSettings?.knownLactateMeters || [],
    getCurrentValue: () => test.equipment?.lactateMeter ?? "",
    onCommit: (val) => {
      test.equipment.lactateMeter = val;
      if (onUpdateLabEquipment) onUpdateLabEquipment({ lactateMeter: val }, false);
      saveAndRender();
    }
  });

  bindEquipOrTesterCombo({
    wrapId: "testerComboWrap",
    inputId: "cmpTester",
    menuId: "testerComboMenu",
    icon: "👤",
    itemNoun: "tester",
    getKnownItems: () => labSettings?.knownTesters || [],
    getCurrentValue: () => test.equipment?.tester ?? "",
    onCommit: (val) => {
      test.equipment.tester = val;
      if (onUpdateLabEquipment) onUpdateLabEquipment({ tester: val }, false);
      saveAndRender();
    }
  });

  document.getElementById("pinDefaultEquipBtn")?.addEventListener("click", () => {
    const ga = document.getElementById("cmpGasAnalyzer")?.value.trim() || "";
    const lm = document.getElementById("cmpLactateMeter")?.value.trim() || "";
    test.equipment.gasAnalyzer = ga;
    test.equipment.lactateMeter = lm;
    if (onUpdateLabEquipment) onUpdateLabEquipment({ gasAnalyzer: ga, lactateMeter: lm }, true);
    onSave();
    alert(`Standardudstyr for nye tests er nu sat til: ${ga} + ${lm}`);
  });


  // Shared helper applying parsed Innocor data (from .xls, .xlsx, .csv, or Google Sheets paste)
  // Helper: map existing user/iPad-entered step timestamps onto a newly imported Innocor series WITHOUT replacing steps or overwriting timestamps!
  // Safety helper: NEVER drop trailing steps that already have Lactate or HR recorded when auto-detect finds fewer pauses!
  const preserveTrailingMeasuredSteps = (mappedAutoSteps, oldSteps = []) => {
    if (!Array.isArray(oldSteps) || oldSteps.length <= mappedAutoSteps.length) return mappedAutoSteps;
    const rescued = [...mappedAutoSteps];
    for (let k = mappedAutoSteps.length; k < oldSteps.length; k++) {
      const prev = oldSteps[k];
      if (prev && ((prev.lactate !== null && prev.lactate !== undefined) || (prev.hr !== null && prev.hr !== undefined) || prev.timeEnteredByUser)) {
        rescued.push({ ...prev });
      }
    }
    return rescued;
  };

  const mapExistingTimedStepsToInnocor = (stepsList, innObj, stepDurMinFallback = 3, rangeOpts = {}) => {
    if (!Array.isArray(stepsList) || !innObj?.series?.length) return false;
    let mappedCount = 0;
    const durSec = Math.max(60, Math.round((Number(stepDurMinFallback) || 3) * 60));

    const parseMmSsLocal = (raw) => {
      const m = String(raw || "").trim().match(/^(\d{1,3})[:.](\d{2})$/);
      return m ? Number(m[1]) * 60 + Number(m[2]) : null;
    };
    const fmtMmSsLocal = (sec) => {
      const s = Math.max(0, Math.round(sec));
      return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    };

    for (const st of stepsList) {
      if (!st || st.isIncomplete) continue;
      let targetEnd = String(st.endTime || "").trim();
      const targetStart = String(st.startTime || "").trim();
      if (!targetEnd && targetStart) {
        const sSec = parseMmSsLocal(targetStart);
        if (sSec !== null) {
          targetEnd = fmtMmSsLocal(sSec + durSec);
          st.endTime = targetEnd;
        }
      }
      if (!targetEnd) continue;

      const sSec = parseMmSsLocal(targetStart);
      const eSec = parseMmSsLocal(targetEnd);
      const stepWindowSamples = (sSec !== null && eSec !== null && eSec > sSec)
        ? Math.max(2, Math.min(6, Math.floor((eSec - sSec) / 10)))
        : 6;

      const rr = findRowRangeByEndTime(innObj, targetEnd, stepWindowSamples, rangeOpts);
      if (rr) {
        st.fromRow = rr.fromRow;
        st.toRow = rr.toRow;
        const ex = extractStepAveragesFromInnocor(innObj, rr.fromRow, rr.toRow);
        if (ex) {
          st.vo2Lmin = ex.vo2Lmin;
          st.vco2Lmin = ex.vco2Lmin;
          st.veLmin = ex.veLmin;
          st.rf = ex.rf;
          st.rq = ex.rq;
          st.cvVo2Pct = ex.cvVo2Pct;
          if (ex.hrAvg && (!st.hr || !st.userManualHr)) st.hr = ex.hrAvg;
          mappedCount++;
        }
      }
    }
    return mappedCount > 0;
  };

  const hasUserEnteredStepTimings = (stepsList, isSubmaxOrStepRunning = false) => {
    if (!Array.isArray(stepsList) || !stepsList.length) return false;
    return stepsList.some((s) => {
      const hasT = Boolean(String(s?.endTime || "").trim() || String(s?.startTime || "").trim());
      if (!hasT) return false;
      // On running submax / step-to-max, timestamps start completely blank, so ANY timestamp was entered by user or iPad!
      if (isSubmaxOrStepRunning) return true;
      // On cycling / max-ramp (where template pre-fills 00:00->04:00), preserve if flagged from iPad / manual edit OR if lactate/HR was entered alongside it!
      return Boolean(s.timeEnteredByUser || s.fromIpad || s.lactate !== null || s.hr !== null);
    });
  };

  const applyParsedInnocor = (parsed) => {
    if (!parsed || !parsed.seriesLength) {
      alert("Ingen tidsserierækker (t/s, VO2/mL/min) blev fundet. Tjek at du har valgt en Innocor-fil eller kopieret selve 'Data'-fanen fra Google Sheets.");
      return;
    }
    test.innocor = parsed;
    const m = parsed.meta || {};
    if (m.testDato) {
      const parsedIsoDate = toIsoDateInputValue(m.testDato);
      if (parsedIsoDate && (!test.date || !test.dateManuallyEdited)) {
        test.date = parsedIsoDate;
      }
    }
    if (m.testTid && (!test.time || !test.dateManuallyEdited)) {
      test.time = m.testTid;
    }

    // ONLY populate weight & height from Innocor if they are NOT already entered on the test!
    const hasExistingWeight = Number(test.sessionMetrics?.weightKg) > 0;
    const hasExistingHeight = Number(test.sessionMetrics?.heightCm) > 0;
    if (m.vaegtKg && !hasExistingWeight) {
      test.sessionMetrics.weightKg = m.vaegtKg;
    }
    if (m.hojdeCm && !hasExistingHeight) {
      test.sessionMetrics.heightCm = m.hojdeCm;
    }
    // Refresh W/kg on cycling steps if weight just arrived from Innocor
    if (test.modality === "cycling" && Number(test.sessionMetrics?.weightKg) > 0) {
      const wNow = Number(test.sessionMetrics.weightKg);
      for (const s of test.steps || []) {
        if (Number(s.intensity) > 0) s.inclineOrWkg = +(Number(s.intensity) / wNow).toFixed(2);
      }
      for (const ms of test.maxPhase?.steps || []) {
        if (Number(ms.intensity) > 0) ms.inclineOrWkg = +(Number(ms.intensity) / wNow).toFixed(2);
      }
    }

    if (athlete) {
      if (m.fodt && !athlete.profile?.dob) athlete.profile.dob = m.fodt;
      if (m.kon && !athlete.profile?.sex) athlete.profile.sex = m.kon;
      if (m.groupTag && !athlete.profile?.groupTag) {
        athlete.profile.groupTag = m.groupTag;
        athlete.profile.tags = [m.groupTag];
      }
    }
    if (parsed.isLegacyBbbFormat) {
      if (!test.equipment) test.equipment = {};
      if (!test.equipment.gasAnalyzer || test.equipment.gasAnalyzer === "Innocor") {
        test.equipment.gasAnalyzer = "Oxigraf / BBB (gammel maskine)";
      }
    }
    const dobToUse = athlete?.profile?.dob || m.fodt;
    if (dobToUse) {
      const th = calcTheoreticalMaxHr(dobToUse, test.date);
      if (th) test.sessionMetrics.estMaxHr = th;
    }
    test.environment = {
      barometricPressureMmHg: m.barometriskTryk ?? test.environment?.barometricPressureMmHg,
      ambientTempC: m.omgivelsesTemp ?? test.environment?.ambientTempC,
      ambientHumidityPct: m.omgivelsesFugt ?? test.environment?.ambientHumidityPct,
      stpd: m.stpd ?? test.environment?.stpd,
      btpsEksp: m.btpsEksp ?? test.environment?.btpsEksp,
      hrSource: m.hrKilde || test.environment?.hrSource || ""
    };

    const isRunningStepProtocol = test.modality === "running" && test.protocolType !== "vo2_max";
    const preserveMainTimings = hasUserEnteredStepTimings(test.steps, isRunningStepProtocol);

    const populateCombinedFromSingleFile = (innObj) => {
      ensureMaxPhaseOnTest(test);
      const sp = detectPauseSplitInSingleInnocor(innObj);
      const subRange = sp.splitFound ? { minSeqRow: 1, maxSeqRow: sp.submaxEndRow } : {};

      if (preserveMainTimings) {
        // Keep exact user / iPad intervals & timestamps and extract 60s Innocor VO2 at those endTimes!
        mapExistingTimedStepsToInnocor(test.steps, innObj, test.stepDurationMin || (test.modality === "cycling" ? 4 : 3));
      } else {
        const autoSub = test.modality === "cycling"
          ? autoSliceContinuousStepIntervals(innObj, test.stepDurationMin || 4, subRange)
          : autoDetectStepIntervals(innObj, subRange);

        if (autoSub.length >= 2) {
          const _oldSteps = test.steps || [];
          test.steps = preserveTrailingMeasuredSteps(autoSub.map((as, idx) => {
            const prev = test.steps?.[idx];
            const inten = as.detectedWatt ?? prev?.intensity ?? null;
            return {
              id: prev?.id || `s_${Date.now()}_${idx}`,
              name: prev?.name || `Interval ${idx + 1}`,
              startTime: as.fromMmSs,
              endTime: as.toMmSs,
              intensity: inten,
              lactate: prev?.lactate ?? null,
              hr: as.hrAvg ?? prev?.hr ?? null,
              inclineOrWkg: test.modality === "cycling" && test.sessionMetrics.weightKg && inten ? +(inten / test.sessionMetrics.weightKg).toFixed(2) : (prev?.inclineOrWkg ?? test.fixedInclinePct ?? 0),
              fromRow: as.fromRow,
              toRow: as.toRow,
              vo2Lmin: as.vo2Lmin,
              vco2Lmin: as.vco2Lmin,
              veLmin: as.veLmin,
              rf: as.rf,
              rq: as.rq,
              cvVo2Pct: as.cvVo2Pct
            };
          }), _oldSteps);
        }
      }

      if (test.maxPhase.fileMode !== "separate_file") {
        const lastSubRow = (test.steps || []).reduce((mxR, s) => Math.max(mxR, Number(s.toRow) || 0), 0);
        const maxStart = sp.splitFound
          ? Math.max(sp.maxStartRow, lastSubRow > 1 ? lastSubRow + 2 : 1)
          : (lastSubRow > 1 ? lastSubRow + 3 : 1);
        const maxEnd = innObj.series[innObj.series.length - 1].seqRow;
        const maxStartPt = innObj.series.find((p) => p.seqRow >= maxStart);
        const minValidTimelineSec = (maxStartPt?.sec ?? 0) - 35;

        // Only keep existing Del 2 endTimes in 1-file mode if the user/iPad explicitly entered them AND they lie on the post-pause timeline!
        const preserveMaxPhaseTimings = (test.maxPhase.steps || []).some((ms) => Boolean(ms?.timeEnteredByUser || ms?.fromIpad)) &&
          (test.maxPhase.steps || []).some((ms) => {
            const m = String(ms?.endTime || "").trim().match(/^(\d{1,3})[:.](\d{2})$/);
            if (!m) return false;
            const sec = Number(m[1]) * 60 + Number(m[2]);
            return sec >= Math.max(60, minValidTimelineSec);
          });

        if (preserveMaxPhaseTimings) {
          mapExistingTimedStepsToInnocor(test.maxPhase.steps, innObj, 1, maxStart > 1 ? { minSeqRow: maxStart } : {});
          for (const ms of test.maxPhase.steps || []) {
            if (ms.fromRow && ms.toRow) {
              const exM = extractStepAveragesFromInnocor(innObj, ms.fromRow, ms.toRow);
              if (exM?.fromMmSs) ms.startTime = exM.fromMmSs;
              if (exM?.toMmSs) ms.endTime = exM.toMmSs;
            }
          }
        } else if (sp.splitFound || (lastSubRow > 1 && maxEnd - maxStart >= 10)) {
          const isCyc = test.modality === "cycling";
          const maxRange = {
            minSeqRow: maxStart,
            maxSeqRow: maxEnd,
            maxMinutes: isCyc ? 5 : 12,
            isAllOut5Min: isCyc
          };
          const rampSlices = autoSliceContinuousRampIntervals(innObj, maxRange);
          if (rampSlices.length >= 1) {
            const defSpd = !isCyc ? (test.maxPhase.rampStartSpeed ?? test.steps?.[test.steps.length - 1]?.intensity ?? 13.0) : null;
            test.maxPhase.fromRow = rampSlices[0].fromRow;
            test.maxPhase.toRow = rampSlices[rampSlices.length - 1].toRow;
            test.maxPhase.steps = rampSlices.map((rs, idx) => {
              const prevM = test.maxPhase.steps?.[idx];
              const inten = isCyc
                ? (prevM?.userEnteredIntensity ? prevM.intensity : null)
                : (prevM?.intensity ?? defSpd);
              return {
                id: prevM?.id || `ms_${Date.now()}_${idx}`,
                name: rs.name,
                startTime: rs.fromMmSs,
                endTime: rs.toMmSs,
                intensity: inten,
                userEnteredIntensity: Boolean(isCyc && prevM?.userEnteredIntensity && inten !== null),
                cadence: prevM?.cadence ?? null,
                lactate: null,
                hr: rs.hrAvg ?? prevM?.hr ?? null,
                inclineOrWkg: isCyc
                  ? (test.sessionMetrics.weightKg && inten ? +(inten / test.sessionMetrics.weightKg).toFixed(2) : null)
                  : (prevM?.inclineOrWkg ?? rs.defaultIncline),
                fromRow: rs.fromRow,
                toRow: rs.toRow,
                vo2Lmin: rs.vo2Lmin,
                vco2Lmin: rs.vco2Lmin,
                veLmin: rs.veLmin,
                rf: rs.rf,
                rq: rs.rq,
                cvVo2Pct: rs.cvVo2Pct
              };
            });
          }
        }

        if (maxEnd > maxStart) {
          const pk = findPeakVo2Window(innObj, 3, maxStart > 1 ? { minSeqRow: maxStart, maxSeqRow: maxEnd } : {});
          if (pk) {
            test.maxData = {
              ...test.maxData,
              fromRow: pk.fromRow,
              toRow: pk.toRow,
              vo2Lmin: pk.vo2Lmin,
              vco2Lmin: pk.vco2Lmin,
              veLmin: pk.veLmin,
              rq: pk.peakSeriesRq || pk.rq,
              hr: pk.peakSeriesHr || pk.hrAvg || test.maxData?.hr || null
            };
            if (pk.peakSeriesHr && !test.sessionMetrics.measuredMaxHr) test.sessionMetrics.measuredMaxHr = pk.peakSeriesHr;
          }
        }
      }
      return sp;
    };

    if (isCombined) {
      populateCombinedFromSingleFile(parsed);
    } else if (preserveMainTimings) {
      // User / iPad already entered timestamps -> keep their exact steps & timestamps and extract Innocor values at those times!
      const fallbackDur = test.protocolType === "vo2_max" && test.modality === "running"
        ? 1
        : (test.stepDurationMin || (test.modality === "cycling" ? 4 : 3));
      mapExistingTimedStepsToInnocor(test.steps, parsed, fallbackDur);
    } else if (test.protocolType === "vo2_max") {
      const isCyc = test.modality === "cycling";
      const rampSlices = autoSliceContinuousRampIntervals(parsed, { isAllOut5Min: isCyc, maxMinutes: isCyc ? 5 : 12 });
      if (rampSlices.length >= 1) {
        const baseSpd = isCyc ? null : (test.steps?.[0]?.intensity ?? 13.5);
        test.steps = rampSlices.map((rs, idx) => {
          const prev = test.steps?.[idx];
          const inten = isCyc ? (prev?.userEnteredIntensity ? prev.intensity : null) : (prev?.intensity ?? baseSpd);
          const incOrWkg = test.modality === "cycling"
            ? (test.sessionMetrics.weightKg && inten ? +(inten / test.sessionMetrics.weightKg).toFixed(2) : null)
            : (prev?.inclineOrWkg !== undefined && prev?.inclineOrWkg !== null ? prev.inclineOrWkg : rs.defaultIncline);
          return {
            id: prev?.id || `s_${Date.now()}_${idx}`,
            name: rs.name,
            startTime: rs.fromMmSs,
            endTime: rs.toMmSs,
            intensity: inten,
            lactate: null,
            hr: rs.hrAvg ?? prev?.hr ?? null,
            inclineOrWkg: incOrWkg,
            fromRow: rs.fromRow,
            toRow: rs.toRow,
            vo2Lmin: rs.vo2Lmin,
            vco2Lmin: rs.vco2Lmin,
            veLmin: rs.veLmin,
            rf: rs.rf,
            rq: rs.rq,
            cvVo2Pct: rs.cvVo2Pct
          };
        });
      }
    } else {
      const autoSteps = test.modality === "cycling"
        ? autoSliceContinuousStepIntervals(parsed, test.stepDurationMin || 4)
        : autoDetectStepIntervals(parsed);
      if (autoSteps.length >= 2) {
        const _oldSteps = test.steps || [];
        test.steps = preserveTrailingMeasuredSteps(autoSteps.map((as, idx) => {
          const prev = test.steps?.[idx];
          const inten = as.detectedWatt ?? prev?.intensity ?? null;
          return {
            id: prev?.id || `s_${Date.now()}_${idx}`,
            name: prev?.name || `Interval ${idx + 1}`,
            startTime: as.fromMmSs,
            endTime: as.toMmSs,
            intensity: inten,
            lactate: prev?.lactate ?? null,
            hr: as.hrAvg ?? prev?.hr ?? null,
            inclineOrWkg: test.modality === "cycling" && test.sessionMetrics.weightKg && inten ? +(inten / test.sessionMetrics.weightKg).toFixed(2) : (prev?.inclineOrWkg ?? test.fixedInclinePct ?? 0),
            fromRow: as.fromRow,
            toRow: as.toRow,
            vo2Lmin: as.vo2Lmin,
            vco2Lmin: as.vco2Lmin,
            veLmin: as.veLmin,
            rf: as.rf,
            rq: as.rq,
            cvVo2Pct: as.cvVo2Pct
          };
        }), _oldSteps);
      }
    }

    if (!isCombined || !isSeparateMaxFile) {
      if (!isCombined || !test.maxData?.vo2Lmin) {
        const pk = findPeakVo2Window(parsed, 3);
        if (pk) {
          test.maxData = {
            ...test.maxData,
            fromRow: pk.fromRow,
            toRow: pk.toRow,
            vo2Lmin: pk.vo2Lmin,
            vco2Lmin: pk.vco2Lmin,
            veLmin: pk.veLmin,
            rq: pk.peakSeriesRq || pk.rq,
            hr: pk.peakSeriesHr || pk.hrAvg || test.maxData?.hr || null
          };
          if (pk.peakSeriesHr && !test.sessionMetrics.measuredMaxHr && test.isMaxTest && !test.stoppedBeforeMax) {
            test.sessionMetrics.measuredMaxHr = pk.peakSeriesHr;
          }
        }
      }
    }

    saveAndRender();
  };

  const handleUploadedFile = async (file) => {
    if (!file) return;
    try {
      const parsed = await parseInnocorFile(file);
      applyParsedInnocor(parsed);
    } catch (err) {
      alert(err.message || "Kunne ikke læse filen.");
    }
  };

  document.getElementById("dataTabInnocorInput")?.addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    if (f) handleUploadedFile(f);
    e.target.value = "";
  });

  // Drag & Drop support on the upload bar
  const dropZone = document.getElementById("innocorDropZone");
  dropZone?.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.style.borderColor = "#0f5c8a";
  });
  dropZone?.addEventListener("dragleave", () => {
    dropZone.style.borderColor = "";
  });
  dropZone?.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.style.borderColor = "";
    const f = e.dataTransfer?.files?.[0];
    if (f) handleUploadedFile(f);
  });

  // Google Sheets Ctrl+V modal trigger (callable both from initial upload bar and from inside Raw Data modal!)
  const openMainPasteSheetDialog = () => {
    const modal = document.getElementById("pasteSheetModal");
    const ta = document.getElementById("pasteSheetTextarea");
    if (ta) ta.value = "";
    modal?.classList.remove("hidden");
    setTimeout(() => ta?.focus(), 40);

    const applyBtn = document.getElementById("applyPasteSheetBtn");
    const closeBtn = document.getElementById("closePasteSheetModalBtn");
    if (closeBtn) closeBtn.onclick = () => modal?.classList.add("hidden");
    if (applyBtn) {
      applyBtn.onclick = () => {
        const raw = ta?.value || "";
        if (!raw.trim()) return alert("Feltet er tomt — tryk Ctrl+V efter at have kopieret Data-fanen fra Google Sheets.");
        const parsed = parseInnocorCsv(raw, "Google Sheet (udklipsholder)");
        if (parsed.seriesLength > 0) modal?.classList.add("hidden");
        applyParsedInnocor(parsed);
      };
    }
    if (ta) {
      ta.onpaste = (ev) => {
        // Prefer plain TSV text, or HTML table fallback if plain text is empty
        const htmlClip = ev.clipboardData?.getData("text/html") || "";
        setTimeout(() => {
          const raw = ta.value || htmlClip || "";
          if (raw.trim().length > 20) {
            const parsed = parseInnocorCsv(raw, "Google Sheet (udklipsholder)");
            if (parsed.seriesLength > 0) {
              modal?.classList.add("hidden");
              applyParsedInnocor(parsed);
            }
          }
        }, 50);
      };
    }
  };
  document.getElementById("openPasteSheetBtn")?.addEventListener("click", openMainPasteSheetDialog);

  // Reset / Delete main Innocor raw data safely (ALWAYS preserves athlete's step speeds/watts and lactate!)
  const resetMainRawInnocorData = (clearExtractedStepGas = true) => {
    test.innocor = null;
    if (clearExtractedStepGas) {
      for (const st of test.steps || []) {
        st.fromRow = null;
        st.toRow = null;
        st.vo2Lmin = null;
        st.vco2Lmin = null;
        st.veLmin = null;
        st.rf = null;
        st.rq = null;
        st.cvVo2Pct = null;
        if (!st.userManualHr) st.hr = null;
      }
      if (!isCombined || !isSeparateMaxFile) {
        if (test.maxData) {
          test.maxData.fromRow = null;
          test.maxData.toRow = null;
          test.maxData.vo2Lmin = null;
          test.maxData.vco2Lmin = null;
          test.maxData.veLmin = null;
          test.maxData.rq = null;
        }
        if (isCombined && Array.isArray(test.maxPhase?.steps)) {
          test.maxPhase.fromRow = null;
          test.maxPhase.toRow = null;
          for (const ms of test.maxPhase.steps) {
            ms.fromRow = null;
            ms.toRow = null;
            ms.vo2Lmin = null;
            ms.vco2Lmin = null;
            ms.veLmin = null;
            ms.rf = null;
            ms.rq = null;
            ms.cvVo2Pct = null;
            ms.hr = null;
          }
        }
      }
    }
    saveAndRender();
  };

  // Capture & preserve any typed Watt, Slut-laktat, and Maxpuls from the DOM before running any Auto-find on Max-delen!
  const flushVisibleMaxInputsToState = () => {
    const mpWEl = document.getElementById("mpAllOutWatt");
    if (mpWEl && test.maxPhase) {
      const w = numOrNull(mpWEl.value);
      if (w !== null && w > 0) {
        test.maxPhase.allOutWatt = w;
        test.maxPhase.allOutWattCleared = false;
      }
    }
    if (!test.maxData) test.maxData = {};
    const lacEl = document.getElementById("mxLacCombined") || document.getElementById("mxLac") || document.getElementById("mxLacTop");
    if (lacEl) {
      const lv = numOrNull(lacEl.value);
      if (lv !== null) {
        test.maxData.lactate = lv;
        test.maxData.lactateCleared = false;
      }
    }
    const mxVo2El = document.getElementById("mxVo2");
    if (mxVo2El) {
      const vv = numOrNull(mxVo2El.value);
      if (vv !== null) {
        test.maxData.vo2Lmin = vv;
        test.maxData.vo2Cleared = false;
      }
    }
    const mxVco2El = document.getElementById("mxVco2");
    if (mxVco2El) {
      const cv = numOrNull(mxVco2El.value);
      if (cv !== null) {
        test.maxData.vco2Lmin = cv;
        test.maxData.vco2Cleared = false;
      }
    }
    if (test.maxData.vo2Lmin > 0 && test.maxData.vco2Lmin > 0) {
      test.maxData.rq = +(test.maxData.vco2Lmin / test.maxData.vo2Lmin).toFixed(3);
    }
    const mxHrEl = document.getElementById("mxHr");
    if (mxHrEl) {
      const hv = numOrNull(mxHrEl.value);
      if (hv !== null) {
        test.maxData.hr = hv;
        test.maxData.hrCleared = false;
      }
    }
    const mHrCombEl = document.getElementById("mxMeasHrCombined");
    const mHrTopEl = document.getElementById("cmpMeasHr");
    const hrTyped = numOrNull(mHrCombEl?.value) ?? numOrNull(mHrTopEl?.value);
    if (hrTyped !== null && hrTyped > 0) {
      test.sessionMetrics.measuredMaxHr = Math.round(hrTyped);
    }
    document.getElementById("maxPhaseStepsBody")?.querySelectorAll("tr").forEach((tr) => {
      const ms = test.maxPhase?.steps?.find((x) => x.id === tr.dataset.msid);
      if (!ms) return;
      const intEl = tr.querySelector(".ms-int");
      if (intEl) {
        const iv = numOrNull(intEl.value);
        if (iv !== null && iv > 0) {
          ms.intensity = iv;
          ms.userEnteredIntensity = true;
          ms.intensityCleared = false;
        }
      }
      const mVo2El = tr.querySelector(".ms-vo2");
      if (mVo2El) {
        const mv = numOrNull(mVo2El.value);
        if (mv !== null) { ms.vo2Lmin = mv; ms.vo2Cleared = false; }
      }
      const mVco2El = tr.querySelector(".ms-vco2");
      if (mVco2El) {
        const mc = numOrNull(mVco2El.value);
        if (mc !== null) ms.vco2Lmin = mc;
      }
      if (ms.vo2Lmin > 0 && ms.vco2Lmin > 0) ms.rq = +(ms.vco2Lmin / ms.vo2Lmin).toFixed(3);
      const mHrEl = tr.querySelector(".ms-hr");
      if (mHrEl) {
        const mh = numOrNull(mHrEl.value);
        if (mh !== null) { ms.hr = mh; ms.hrCleared = false; }
      }
      const mCadEl = tr.querySelector(".ms-cad");
      if (mCadEl) {
        const mcVal = intOrNull(mCadEl.value);
        if (mcVal !== null) { ms.cadence = mcVal; ms.cadenceCleared = false; }
      }
    });
  };

  // Isolated Del 2 Max-only finder after pause: NEVER touches or modifies Del 1 Submax (`test.steps`)!
  const detectAndApplyMaxPhaseAfterPauseOnly = (shouldSaveAndRender = true) => {
    flushVisibleMaxInputsToState();
    const savedAllOutWatt = test.maxPhase?.allOutWatt ?? null;
    const savedMaxLac = test.maxData?.lactate ?? null;
    if (!test.innocor?.series?.length) {
      if (shouldSaveAndRender) alert("Upload først en Innocor-fil.");
      return false;
    }
    ensureMaxPhaseOnTest(test);
    if (test.maxPhase.fileMode === "separate_file") return false;

    const sp = detectPauseSplitInSingleInnocor(test.innocor);
    const lastSubToRow = (test.steps || [])
      .filter((s) => !s.isIncomplete)
      .reduce((mxR, s) => Math.max(mxR, Number(s.toRow) || 0), 0);

    // Strictly search AFTER existing submax steps if they have row ranges, AND after detected pause!
    let maxStart = 1;
    if (lastSubToRow > 1 && sp.splitFound) {
      maxStart = Math.max(lastSubToRow + 2, sp.maxStartRow);
    } else if (lastSubToRow > 1) {
      maxStart = lastSubToRow + 3;
    } else if (sp.splitFound) {
      maxStart = sp.maxStartRow;
    }

    const maxEnd = test.innocor.series[test.innocor.series.length - 1].seqRow;
    if (maxEnd - maxStart < 5) {
      if (shouldSaveAndRender) {
        alert("Kunne ikke finde nok målinger efter submax/pausen til Max-delen. Tjek at hele optagelsen er med i filen.");
      }
      return false;
    }

    const rampSlices = autoSliceContinuousRampIntervals(test.innocor, {
      minSeqRow: maxStart,
      maxSeqRow: maxEnd,
      maxMinutes: isCycling ? 5 : 12,
      isAllOut5Min: isCycling
    });

    if (rampSlices.length >= 1) {
      const defSpd = !isCycling ? (test.maxPhase.rampStartSpeed ?? test.steps?.[test.steps.length - 1]?.intensity ?? 13.0) : null;
      test.maxPhase.fromRow = rampSlices[0].fromRow;
      test.maxPhase.toRow = rampSlices[rampSlices.length - 1].toRow;
      test.maxPhase.steps = rampSlices.map((rs, idx) => {
        const prevM = test.maxPhase.steps?.[idx];
        const inten = isCycling
          ? (prevM?.userEnteredIntensity ? prevM.intensity : null)
          : (prevM?.intensity ?? defSpd);
        return {
          id: prevM?.id || `ms_${Date.now()}_${idx}`,
          name: rs.name,
          startTime: rs.fromMmSs,
          endTime: rs.toMmSs,
          intensity: inten,
          userEnteredIntensity: Boolean(isCycling && prevM?.userEnteredIntensity && inten !== null),
          cadence: prevM?.cadence ?? null,
          lactate: null,
          hr: rs.hrAvg ?? prevM?.hr ?? null,
          inclineOrWkg: isCycling
            ? (sm.weightKg && inten ? +(inten / sm.weightKg).toFixed(2) : null)
            : (prevM?.inclineOrWkg ?? rs.defaultIncline),
          fromRow: rs.fromRow,
          toRow: rs.toRow,
          vo2Lmin: rs.vo2Lmin,
          vco2Lmin: rs.vco2Lmin,
          veLmin: rs.veLmin,
          rf: rs.rf,
          rq: rs.rq,
          cvVo2Pct: rs.cvVo2Pct
        };
      });
    }

    const pk = findPeakVo2Window(test.innocor, 3, { minSeqRow: maxStart, maxSeqRow: maxEnd });
    if (pk) {
      test.maxData = {
        ...test.maxData,
        fromRow: pk.fromRow,
        toRow: pk.toRow,
        vo2Lmin: pk.vo2Lmin,
        vco2Lmin: pk.vco2Lmin,
        veLmin: pk.veLmin,
        rq: pk.peakSeriesRq || pk.rq,
        hr: pk.peakSeriesHr || pk.hrAvg || test.maxData?.hr || null
      };
      if (pk.peakSeriesHr && (!test.sessionMetrics.measuredMaxHr || pk.peakSeriesHr > test.sessionMetrics.measuredMaxHr)) {
        test.sessionMetrics.measuredMaxHr = pk.peakSeriesHr;
      }
    }

    if (savedAllOutWatt !== null && test.maxPhase) {
      test.maxPhase.allOutWatt = savedAllOutWatt;
      test.maxPhase.allOutWattCleared = false;
    }
    if (savedMaxLac !== null) {
      if (!test.maxData) test.maxData = {};
      test.maxData.lactate = savedMaxLac;
      test.maxData.lactateCleared = false;
    }
    if (shouldSaveAndRender) saveAndRender();
    return true;
  };

  // Full 1-file auto-splitter (ONLY called by top timeline button "Auto-opdel Submax + Max (1 fil)")
  const runCombinedSingleFileSplit = () => {
    if (!test.innocor?.series?.length) return alert("Upload først en Innocor-fil.");
    ensureMaxPhaseOnTest(test);
    const sp = detectPauseSplitInSingleInnocor(test.innocor);
    const subRange = sp.splitFound ? { minSeqRow: 1, maxSeqRow: sp.submaxEndRow } : {};
    const autoSub = isCycling
      ? autoSliceContinuousStepIntervals(test.innocor, test.stepDurationMin || 4, subRange)
      : autoDetectStepIntervals(test.innocor, subRange);
    if (autoSub.length >= 1) {
      const _oldSteps = test.steps || [];
      test.steps = preserveTrailingMeasuredSteps(autoSub.map((as, idx) => {
        const prev = test.steps?.[idx];
        const inten = as.detectedWatt ?? prev?.intensity ?? null;
        return {
          id: prev?.id || `s_${Date.now()}_${idx}`,
          name: `Interval ${idx + 1}`,
          startTime: as.fromMmSs,
          endTime: as.toMmSs,
          intensity: inten,
          lactate: prev?.lactate ?? null,
          hr: as.hrAvg ?? prev?.hr ?? null,
          inclineOrWkg: isCycling && sm.weightKg && inten ? +(inten / sm.weightKg).toFixed(2) : (prev?.inclineOrWkg ?? test.fixedInclinePct ?? 0),
          fromRow: as.fromRow,
          toRow: as.toRow,
          vo2Lmin: as.vo2Lmin,
          vco2Lmin: as.vco2Lmin,
          veLmin: as.veLmin,
          rf: as.rf,
          rq: as.rq,
          cvVo2Pct: as.cvVo2Pct
        };
      }), _oldSteps);
    }
    detectAndApplyMaxPhaseAfterPauseOnly(false);
    saveAndRender();
  };

  const runFullAutoDetectFromInnocor = () => {
    if (!test.innocor) return;
    if (isCombined && !isSeparateMaxFile) {
      runCombinedSingleFileSplit();
      return;
    }
    if (test.protocolType === "vo2_max") {
      const rampSlices = autoSliceContinuousRampIntervals(test.innocor, { isAllOut5Min: isCycling, maxMinutes: isCycling ? 5 : 12 });
      if (!rampSlices.length) return alert("For få målinger i Innocor-serien til automatisk minut-opdeling.");
      const baseSpd = isCycling ? null : (test.steps?.[0]?.intensity ?? 13.5);
      test.steps = rampSlices.map((rs, idx) => {
        const prev = test.steps?.[idx];
        const inten = isCycling ? (prev?.userEnteredIntensity ? prev.intensity : null) : (prev?.intensity ?? baseSpd);
        return {
          id: prev?.id || `s_${Date.now()}_${idx}`,
          name: rs.name,
          startTime: rs.fromMmSs,
          endTime: rs.toMmSs,
          intensity: inten,
          userEnteredIntensity: Boolean(isCycling && prev?.userEnteredIntensity && inten !== null),
          cadence: prev?.cadence ?? null,
          lactate: null,
          hr: rs.hrAvg ?? prev?.hr ?? null,
          inclineOrWkg: isCycling ? (sm.weightKg && inten ? +(inten / sm.weightKg).toFixed(2) : null) : rs.defaultIncline,
          fromRow: rs.fromRow,
          toRow: rs.toRow,
          vo2Lmin: rs.vo2Lmin,
          vco2Lmin: rs.vco2Lmin,
          veLmin: rs.veLmin,
          rf: rs.rf,
          rq: rs.rq,
          cvVo2Pct: rs.cvVo2Pct
        };
      });
      saveAndRender();
      return;
    }

    const autoSteps = isCycling
      ? autoSliceContinuousStepIntervals(test.innocor, test.stepDurationMin || 4)
      : autoDetectStepIntervals(test.innocor);
    if (!autoSteps.length) {
      return alert(isCycling
        ? "Kunne ikke opdele kontinuerlige cykeltrin automatisk — tjek Trintid (min) øverst eller indtast sluttider."
        : "Kunne ikke finde tydelige laktatpauser automatisk — klik i stedet på grafen eller indtast sluttider.");
    }
    const _oldStepsAuto = test.steps || [];
    test.steps = preserveTrailingMeasuredSteps(autoSteps.map((as, idx) => {
      const prev = test.steps?.[idx];
      const inten = as.detectedWatt ?? prev?.intensity ?? null;
      return {
        id: prev?.id || `s_${Date.now()}_${idx}`,
        name: `Interval ${idx + 1}`,
        startTime: as.fromMmSs,
        endTime: as.toMmSs,
        intensity: inten,
        lactate: prev?.lactate ?? null,
        hr: as.hrAvg ?? prev?.hr ?? null,
        inclineOrWkg: isCycling && sm.weightKg && inten ? +(inten / sm.weightKg).toFixed(2) : (prev?.inclineOrWkg ?? test.fixedInclinePct ?? 0),
        fromRow: as.fromRow,
        toRow: as.toRow,
        vo2Lmin: as.vo2Lmin,
        vco2Lmin: as.vco2Lmin,
        veLmin: as.veLmin,
        rf: as.rf,
        rq: as.rq,
        cvVo2Pct: as.cvVo2Pct
      };
    }), _oldStepsAuto);
    saveAndRender();
  };

  document.getElementById("autoDetectStepsBtn")?.addEventListener("click", runFullAutoDetectFromInnocor);

  document.getElementById("autoPeakVo2Btn")?.addEventListener("click", () => {
    flushVisibleMaxInputsToState();
    if (!test.innocor) return;
    const lastSubRow = isCombined && !isSeparateMaxFile
      ? (test.steps || []).reduce((m, s) => Math.max(m, Number(s.toRow) || 0), 0)
      : 0;
    const pk = findPeakVo2Window(test.innocor, 3, lastSubRow > 1 ? { minSeqRow: lastSubRow + 2 } : {});
    if (!pk) return;
    const lastStep = !isCombined ? test.steps?.[test.steps.length - 1] : null;
    test.maxData = {
      ...test.maxData,
      intensity: isCombined
        ? (isCycling ? (test.maxData?.userEnteredMaxInt ? test.maxData.intensity : null) : (test.maxData?.intensity ?? null))
        : (test.maxData?.intensity || (isCycling ? null : lastStep?.intensity) || null),
      lactate: isCombined
        ? (test.maxData?.lactate ?? null)
        : (test.maxData?.lactate || lastStep?.lactate || null),
      hr: pk.peakSeriesHr || pk.hrAvg || test.maxData?.hr || lastStep?.hr || null,
      fromRow: pk.fromRow,
      toRow: pk.toRow,
      vo2Lmin: pk.vo2Lmin,
      vco2Lmin: pk.vco2Lmin,
      veLmin: pk.veLmin,
      rq: pk.peakSeriesRq || pk.rq
    };
    saveAndRender();
  });

  // Interactive Timeline: Drag & Drop + Edge Resize for Steps & MAX + Hover Guide + Chronological Click-to-Insert (no invented speeds!)
  const bindTimelineInteractions = () => {
    const tlContainer = document.getElementById("tlSvgContainer");
    const guideText = document.getElementById("tlGuideText");
    const guideReadout = document.getElementById("tlGuideReadout");
    if (!tlContainer || !test.innocor?.series?.length) return;

    const series = test.innocor.series;
    const totalRows = series.length;

    const clientXToSeq = (svgEl, clientX) => {
      const rect = svgEl.getBoundingClientRect();
      const padL = Number(svgEl.dataset.padL);
      const padR = Number(svgEl.dataset.padR);
      const vbWidth = Number(svgEl.dataset.width);
      const relX = ((clientX - rect.left) / Math.max(1, rect.width)) * vbWidth;
      const pw = vbWidth - padL - padR;
      const clampedX = Math.max(padL, Math.min(vbWidth - padR, relX));
      const seq = Math.round(1 + ((clampedX - padL) / Math.max(1, pw)) * (totalRows - 1));
      return { seq: Math.max(1, Math.min(totalRows, seq)), relX, inPlot: relX >= padL && relX <= vbWidth - padR };
    };

    const syncStepDomRowLive = (step, isMaxPhaseStep = false) => {
      if (isMaxPhaseStep) {
        const mTr = document.querySelector(`#maxPhaseStepsBody tr[data-msid="${step.id}"]`);
        if (!mTr) return;
        const mEnd = mTr.querySelector(".ms-end");
        const mHr = mTr.querySelector(".ms-hr");
        const mR1 = mTr.querySelector(".ms-r1");
        const mR2 = mTr.querySelector(".ms-r2");
        const mVo2 = mTr.querySelector(".ms-vo2");
        const mVco2Inp = mTr.querySelector(".ms-vco2");
        const mVe = mTr.querySelector(".ms-ve-cell");
        const mRq = mTr.querySelector(".ms-rq-cell");
        if (mEnd) mEnd.value = step.endTime || "";
        if (mR1) mR1.value = step.fromRow ?? "";
        if (mR2) mR2.value = step.toRow ?? "";
        if (mHr && step.hr) mHr.value = step.hr;
        if (mVo2 && typeof step.vo2Lmin === "number") mVo2.value = step.vo2Lmin.toFixed(2);
        if (mVco2Inp && typeof step.vco2Lmin === "number") mVco2Inp.value = step.vco2Lmin.toFixed(2);
        if (mVe) mVe.textContent = typeof step.veLmin === "number" ? step.veLmin.toFixed(1) : "–";
        if (mRq) mRq.textContent = typeof step.rq === "number" ? step.rq.toFixed(2) : "–";
        return;
      }
      const tr = document.querySelector(`#dataStepsBody tr[data-sid="${step.id}"]`);
      if (!tr) return;
      const endInp = tr.querySelector(".s-end");
      const hrInp = tr.querySelector(".s-hr");
      const r1Inp = tr.querySelector(".s-r1");
      const r2Inp = tr.querySelector(".s-r2");
      const vo2Inp = tr.querySelector(".s-vo2");
      const veInp = tr.querySelector(".s-ve");
      const vco2Inp = tr.querySelector(".s-vco2");
      const rqCell = tr.querySelector(".s-rq-cell");
      const cvCell = tr.querySelector(".s-cv-cell");
      const econCell = tr.querySelector(".s-econ-cell");

      if (endInp) endInp.value = step.endTime || "";
      if (r1Inp) r1Inp.value = step.fromRow ?? "";
      if (r2Inp) r2Inp.value = step.toRow ?? "";
      if (hrInp && step.hr) hrInp.value = step.hr;
      if (vo2Inp && typeof step.vo2Lmin === "number") vo2Inp.value = step.vo2Lmin.toFixed(2);
      if (veInp && typeof step.veLmin === "number") veInp.value = step.veLmin.toFixed(1);
      if (vco2Inp && typeof step.vco2Lmin === "number") vco2Inp.value = step.vco2Lmin.toFixed(2);
      if (rqCell) rqCell.textContent = typeof step.rq === "number" ? step.rq.toFixed(2) : "–";
      if (cvCell) {
        const cnt = (Number(step.toRow) || 0) - (Number(step.fromRow) || 0) + 1;
        const isPlat = !isPureMax && cnt >= 6 && typeof step.cvVo2Pct === "number" && step.cvVo2Pct <= 5.0;
        cvCell.innerHTML = typeof step.cvVo2Pct === "number"
          ? (isPlat ? `<span class="plateau-pill">✓ Plateau (${step.cvVo2Pct.toFixed(1)}%)</span>` : `<span class="badge ${step.cvVo2Pct <= 5 ? "badge-success" : "badge-warning"}">${step.cvVo2Pct.toFixed(1)}%</span>`)
          : "–";
      }
      if (econCell) {
        const wKg = Number(sm.weightKg) > 0 ? Number(sm.weightKg) : null;
        const inten = Number(step.intensity);
        if (!isCycling && typeof step.vo2Lmin === "number" && inten > 0 && wKg > 0) {
          const econ = ((step.vo2Lmin * 1000) / wKg) * (60 / inten);
          econCell.textContent = econ.toFixed(0);
        }
      }
    };

    const syncMaxDomRowLive = (mxObj) => {
      const r1Inp = document.getElementById("mxR1");
      const r2Inp = document.getElementById("mxR2");
      const vo2Inp = document.getElementById("mxVo2");
      const veInp = document.getElementById("mxVe");
      const hrInp = document.getElementById("mxHr");
      const vco2Inp = document.getElementById("mxVco2");
      const rqCell = document.getElementById("mxRqCell");
      if (r1Inp) r1Inp.value = mxObj.fromRow ?? "";
      if (r2Inp) r2Inp.value = mxObj.toRow ?? "";
      if (vo2Inp && typeof mxObj.vo2Lmin === "number") vo2Inp.value = mxObj.vo2Lmin.toFixed(2);
      if (veInp && typeof mxObj.veLmin === "number") veInp.value = mxObj.veLmin.toFixed(1);
      if (hrInp && mxObj.hr) hrInp.value = mxObj.hr;
      if (vco2Inp && typeof mxObj.vco2Lmin === "number") vco2Inp.value = mxObj.vco2Lmin.toFixed(2);
      if (rqCell) rqCell.textContent = typeof mxObj.rq === "number" ? mxObj.rq.toFixed(2) : "–";
    };

    let dragState = null;

    tlContainer.addEventListener("pointerdown", (e) => {
      const svgEl = document.getElementById("innocorTimelineSvg");
      if (!svgEl) return;
      const kind = e.target.dataset?.dragKind;
      if (!kind) return;

      const { seq, inPlot } = clientXToSeq(svgEl, e.clientX);

      if (kind === "bg") {
        if (!inPlot) return;
        // Track potential click on empty background to insert a new step in chronological order
        dragState = { kind: "bg-click", startClientX: e.clientX, startSeq: seq, moved: false };
        return;
      }

      e.preventDefault();
      try { tlContainer.setPointerCapture(e.pointerId); } catch {}

      if (kind.startsWith("step-")) {
        const stepId = e.target.dataset.stepId;
        const step = test.steps.find((s) => s.id === stepId);
        if (!step) return;
        dragState = {
          kind,
          step,
          pointerId: e.pointerId,
          startSeq: seq,
          origFrom: Number(step.fromRow) || seq,
          origTo: Number(step.toRow) || seq,
          moved: false
        };
      } else if (kind.startsWith("maxstep-") && test.maxPhase?.steps) {
        const stepId = e.target.dataset.stepId;
        const step = test.maxPhase.steps.find((s) => s.id === stepId);
        if (!step) return;
        dragState = { kind, step, isMaxPhaseStep: true, pointerId: e.pointerId, startSeq: seq, origFrom: Number(step.fromRow) || seq, origTo: Number(step.toRow) || seq, moved: false };
      } else if (kind.startsWith("max-")) {
        if (!test.maxData) test.maxData = {};
        dragState = {
          kind,
          pointerId: e.pointerId,
          startSeq: seq,
          origFrom: Number(test.maxData.fromRow) || seq,
          origTo: Number(test.maxData.toRow) || seq,
          moved: false
        };
      }
    });

    tlContainer.addEventListener("pointermove", (e) => {
      const svgEl = document.getElementById("innocorTimelineSvg");
      if (!svgEl) return;
      const { seq, relX, inPlot } = clientXToSeq(svgEl, e.clientX);

      // Update hover crosshair when not dragging
      if (!dragState) {
        const hoverLine = document.getElementById("tlHoverLine");
        if (hoverLine) {
          if (inPlot) {
            hoverLine.setAttribute("x1", relX.toFixed(1));
            hoverLine.setAttribute("x2", relX.toFixed(1));
            hoverLine.style.display = "block";
          } else {
            hoverLine.style.display = "none";
          }
        }
        if (inPlot && guideReadout) {
          const pt = series[seq - 1];
          if (pt) {
            guideReadout.textContent = `Tid ${pt.mmss} (#${pt.seqRow}) · VO2: ${pt.vo2Lmin ? pt.vo2Lmin.toFixed(2) + " L/min" : "–"}${pt.hr ? " · Puls: " + Math.round(pt.hr) + " bpm" : ""}`;
          }
        }
        return;
      }

      if (dragState.kind === "bg-click") {
        if (Math.abs(e.clientX - dragState.startClientX) > 6) dragState.moved = true;
        return;
      }

      const delta = seq - dragState.startSeq;
      if (delta !== 0) dragState.moved = true;

      if (dragState.kind.startsWith("step-") || dragState.kind.startsWith("maxstep-")) {
        const st = dragState.step;
        const winLen = Math.max(1, dragState.origTo - dragState.origFrom);
        let newFrom = dragState.origFrom;
        let newTo = dragState.origTo;

        if (dragState.kind.endsWith("-move")) {
          newFrom = Math.max(1, Math.min(totalRows - winLen, dragState.origFrom + delta));
          newTo = newFrom + winLen;
        } else if (dragState.kind.endsWith("-left")) {
          newFrom = Math.max(1, Math.min(dragState.origTo - 1, dragState.origFrom + delta));
        } else if (dragState.kind.endsWith("-right")) {
          newTo = Math.min(totalRows, Math.max(dragState.origFrom + 1, dragState.origTo + delta));
        }

        const ex = extractStepAveragesFromInnocor(test.innocor, newFrom, newTo);
        if (ex) {
          st.fromRow = newFrom;
          st.toRow = newTo;
          st.startTime = ex.fromMmSs;
          st.endTime = ex.toMmSs;
          st.vo2Lmin = ex.vo2Lmin;
          st.vco2Lmin = ex.vco2Lmin;
          st.veLmin = ex.veLmin;
          st.rf = ex.rf;
          st.rq = ex.rq;
          st.cvVo2Pct = ex.cvVo2Pct;
          if (ex.hrAvg) st.hr = ex.hrAvg;

          // Re-render SVG + update table row live!
          tlContainer.innerHTML = svgInnocorTimeline(test.innocor, test.steps, (!analysis.isMaxTest || (isCombined && isSeparateMaxFile)) ? null : test.maxData, { isPureMaxTest: isPureMax, modality: test.modality, maxPhaseSteps: isCombined && !isSeparateMaxFile && analysis.isMaxTest ? (test.maxPhase?.steps || []) : [] });
          syncStepDomRowLive(st, Boolean(dragState.isMaxPhaseStep));

          if (guideText && guideReadout) {
            const cvOk = typeof ex.cvVo2Pct === "number" && ex.cvVo2Pct <= 5.0;
            const durSec = ex.sampleCount * 10;
            guideText.innerHTML = cvOk
              ? `✅ <strong>${esc(st.name)} (${durSec}s før pause):</strong> Godt steady-state plateau (CV ${ex.cvVo2Pct.toFixed(1)}% ≤ 5%).`
              : `⚠️ <strong>${esc(st.name)} (${durSec}s):</strong> Høj variation i VO2 (CV ${ex.cvVo2Pct ? ex.cvVo2Pct.toFixed(1) : "–"}% > 5%) — skub vinduet lidt væk fra pause/opstart.`;
            guideReadout.textContent = `${ex.fromMmSs}–${ex.toMmSs} (#${newFrom}–${newTo}) · VO2: ${ex.vo2Lmin ? ex.vo2Lmin.toFixed(2) + " L" : "–"}${ex.hrAvg ? " · Puls: " + ex.hrAvg + " bpm" : ""}`;
          }
        }
      } else if (dragState.kind.startsWith("max-")) {
        const winLen = Math.max(1, dragState.origTo - dragState.origFrom);
        let newFrom = dragState.origFrom;
        let newTo = dragState.origTo;

        if (dragState.kind === "max-move") {
          newFrom = Math.max(1, Math.min(totalRows - winLen, dragState.origFrom + delta));
          newTo = newFrom + winLen;
        } else if (dragState.kind === "max-left") {
          newFrom = Math.max(1, Math.min(dragState.origTo - 1, dragState.origFrom + delta));
        } else if (dragState.kind === "max-right") {
          newTo = Math.min(totalRows, Math.max(dragState.origFrom + 1, dragState.origTo + delta));
        }

        const ex = extractStepAveragesFromInnocor(test.innocor, newFrom, newTo);
        if (ex) {
          test.maxData = {
            ...test.maxData,
            fromRow: newFrom,
            toRow: newTo,
            vo2Lmin: ex.vo2Lmin,
            vco2Lmin: ex.vco2Lmin,
            veLmin: ex.veLmin,
            rq: ex.rq,
            hr: ex.hrAvg || test.maxData?.hr || null
          };
          tlContainer.innerHTML = svgInnocorTimeline(test.innocor, test.steps, (!analysis.isMaxTest || (isCombined && isSeparateMaxFile)) ? null : test.maxData, { isPureMaxTest: isPureMax, modality: test.modality, maxPhaseSteps: isCombined && !isSeparateMaxFile && analysis.isMaxTest ? (test.maxPhase?.steps || []) : [] });
          syncMaxDomRowLive(test.maxData);

          if (guideText && guideReadout) {
            const durSec = ex.sampleCount * 10;
            const wKg = Number(sm.weightKg) > 0 ? Number(sm.weightKg) : null;
            const kond = ex.vo2Lmin && wKg ? ((ex.vo2Lmin * 1000) / wKg).toFixed(1) : "–";
            guideText.innerHTML = `🔥 <strong>MAX-vindue (${durSec}s):</strong> Skub hen på kurvens højeste top (typisk 3 målinger = 30 sek).`;
            guideReadout.textContent = `${ex.fromMmSs}–${ex.toMmSs} (#${newFrom}–${newTo}) · VO2max: ${ex.vo2Lmin ? ex.vo2Lmin.toFixed(2) + " L/min" : "–"} (${kond} ml/kg/min)`;
          }
        }
      }
    });

    const finishPointer = (e) => {
      if (!dragState) return;
      const st = dragState;
      dragState = null;

      if (st.kind === "bg-click" && !st.moved) {
        // Insert new 60-sec step at clickedSeq IN CHRONOLOGICAL ORDER, with BLANK intensity (never invent fake speeds!)
        const toSeq = st.startSeq;
        const fromSeq = Math.max(1, toSeq - 5);
        const ex = extractStepAveragesFromInnocor(test.innocor, fromSeq, toSeq);
        if (!ex) return;

        const newId = `s_${Date.now()}`;
        const newStep = {
          id: newId,
          name: "Interval",
          startTime: ex.fromMmSs,
          endTime: ex.toMmSs,
          intensity: null, // User enters actual speed/watt — no made-up numbers!
          lactate: null,
          hr: ex.hrAvg,
          inclineOrWkg: 0,
          fromRow: fromSeq,
          toRow: toSeq,
          vo2Lmin: ex.vo2Lmin,
          vco2Lmin: ex.vco2Lmin,
          veLmin: ex.veLmin,
          rf: ex.rf,
          rq: ex.rq,
          cvVo2Pct: ex.cvVo2Pct
        };

        test.steps.push(newStep);
        // Sort steps chronologically by fromRow (keeping any unmapped manual rows in relative order at end)
        test.steps.sort((a, b) => {
          const ra = Number(a.fromRow) || 999999;
          const rb = Number(b.fromRow) || 999999;
          return ra - rb;
        });
        // Renumber generic "Interval" / "Interval X" names cleanly in chronological order
        test.steps.forEach((s, idx) => {
          if (!s.name || /^Interval(\s+\d+)?$/i.test(s.name.trim())) {
            s.name = `Interval ${idx + 1}`;
          }
        });

        onSave();
        onRefreshHeader();
        renderDataPage({ athlete, test, labSettings, onUpdateLabEquipment, onSave, onRefreshHeader, onOpenRawInnocor, onOpenNewTestModal, onOpenCloudSettings, resolveLiveTarget, onLiveTargetUpdated });

        // Focus & highlight the blank intensity input on the newly inserted step so user is guided right to typing km/t or Watt!
        setTimeout(() => {
          const tr = document.querySelector(`#dataStepsBody tr[data-sid="${newId}"]`);
          const intInp = tr?.querySelector(".s-int");
          if (intInp) {
            intInp.focus();
            intInp.style.outline = "2px solid #0f5c8a";
            intInp.style.backgroundColor = "#eef7ff";
          }
          const gTxt = document.getElementById("tlGuideText");
          if (gTxt) {
            gTxt.innerHTML = `✨ <strong>Nyt trin indsat kronologisk (${ex.fromMmSs}–${ex.toMmSs}):</strong> Indtast nu hastighed/watt i det markerede felt nedenfor (træk i boksen for at finjustere).`;
          }
        }, 30);
        return;
      }

      if (st.moved) {
        // Keep chronological order if user dragged a step past another step!
        if (st.kind.startsWith("step-")) {
          test.steps.sort((a, b) => (Number(a.fromRow) || 999999) - (Number(b.fromRow) || 999999));
          test.steps.forEach((s, idx) => {
            if (!s.name || /^Interval(\s+\d+)?$/i.test(s.name.trim())) {
              s.name = `Interval ${idx + 1}`;
            }
          });
        }
        saveAndRender();
      }
    };

    tlContainer.addEventListener("pointerup", finishPointer);
    tlContainer.addEventListener("pointercancel", () => { dragState = null; });
    tlContainer.addEventListener("pointerleave", () => {
      if (!dragState) {
        const hoverLine = document.getElementById("tlHoverLine");
        if (hoverLine) hoverLine.style.display = "none";
      }
    });
  };

  bindTimelineInteractions();

  const openMainRawModalWithActions = () => {
    if (!onOpenRawInnocor || !test.innocor) return;
    onOpenRawInnocor({
      innocor: test.innocor,
      slotLabel: isCombined && !isSeparateMaxFile ? "Samlet Innocor-fil (Del 1 + Del 2)" : "Innocor-tidsserie",
      athleteName: prof.name || "udoever",
      testDate: test.date || "",
      testLabel: test.label || "test",
      onTriggerFileReplace: () => document.getElementById("dataTabInnocorInput")?.click(),
      onOpenPasteReplace: () => openMainPasteSheetDialog(),
      onResetRawData: (clearGas) => resetMainRawInnocorData(clearGas),
      onDeleteSingleRows: (seqRowsToRemove) => {
        if (!test.innocor?.series?.length || !seqRowsToRemove?.size) return;
        const kept = test.innocor.series
          .filter((r) => !seqRowsToRemove.has(r.seqRow))
          .map((r, i) => ({ ...r, seqRow: i + 1 }));
        test.innocor.series = kept;
        test.innocor.seriesLength = kept.length;
        saveAndRender();
        if (kept.length > 0) openMainRawModalWithActions();
      }
    });
  };
  document.getElementById("viewRawInnocorBtn")?.addEventListener("click", openMainRawModalWithActions);
  document.getElementById("topRawBtn")?.addEventListener("click", openMainRawModalWithActions);

  const applyParsedStepsResult = (res, fallbackTargetField = "lactate", startRowIdx = 0) => {
    if (!res) return false;

    if (res.mode === "single_column") {
      const fieldToSet = res.targetField || fallbackTargetField;
      res.values.forEach((val, offset) => {
        const idx = startRowIdx + offset;
        if (!test.steps[idx]) {
          test.steps.push({
            id: `s_${Date.now()}_${idx}`,
            name: `Interval ${idx + 1}`,
            startTime: "",
            endTime: "",
            intensity: null,
            lactate: null,
            hr: null,
            inclineOrWkg: 0,
            fromRow: null,
            toRow: null,
            vo2Lmin: null,
            vco2Lmin: null,
            veLmin: null,
            rf: null,
            rq: null,
            cvVo2Pct: null
          });
        }
        test.steps[idx][fieldToSet] = val;
        if (fieldToSet === "intensity" && isCycling && val && sm.weightKg) {
          test.steps[idx].inclineOrWkg = +(val / sm.weightKg).toFixed(2);
        }
      });
    } else if (res.mode === "table") {
      // Merge into existing steps WITHOUT wiping out Innocor row ranges / VO2 / HR unless new values were provided!
      const maxLen = Math.max(res.steps.length, test.steps?.length || 0);
      const merged = [];
      for (let idx = 0; idx < maxLen; idx++) {
        const ps = res.steps[idx];
        const prev = test.steps?.[idx];
        if (!ps && prev) {
          merged.push(prev);
          continue;
        }
        const pastedEnd = (ps.endTime && String(ps.endTime).trim()) ? String(ps.endTime).trim() : "";
        let nextFromRow = pastedEnd ? null : (prev?.fromRow ?? null);
        let nextToRow = pastedEnd ? null : (prev?.toRow ?? null);
        let nextStartTime = prev?.startTime || "";
        let nextVo2 = ps.vo2Lmin ?? prev?.vo2Lmin ?? null;
        let nextVco2 = ps.vco2Lmin ?? prev?.vco2Lmin ?? null;
        let nextVe = ps.veLmin ?? prev?.veLmin ?? null;
        let nextRf = prev?.rf ?? null;
        let nextRq = ps.rq ?? prev?.rq ?? null;
        let nextCv = prev?.cvVo2Pct ?? null;
        let nextHr = ps.hr ?? (prev?.userManualHr ? prev.hr : null) ?? null;

        if (pastedEnd && test.innocor?.series?.length && !prev?.isIncomplete) {
          const rr = findRowRangeByEndTime(test.innocor, pastedEnd, 6);
          if (rr) {
            nextFromRow = rr.fromRow;
            nextToRow = rr.toRow;
            const ex = extractStepAveragesFromInnocor(test.innocor, rr.fromRow, rr.toRow);
            if (ex) {
              nextStartTime = ex.fromMmSs || nextStartTime;
              nextVo2 = ex.vo2Lmin ?? nextVo2;
              nextVco2 = ex.vco2Lmin ?? nextVco2;
              nextVe = ex.veLmin ?? nextVe;
              nextRf = ex.rf ?? nextRf;
              nextRq = ex.rq ?? nextRq;
              nextCv = ex.cvVo2Pct ?? nextCv;
              if (nextHr === null && ex.hrAvg) nextHr = ex.hrAvg;
            }
          }
        }

        merged.push({
          id: prev?.id || `s_${Date.now()}_${idx}`,
          name: ps.name || prev?.name || `Interval ${idx + 1}`,
          startTime: nextStartTime,
          endTime: pastedEnd || (prev?.endTime || ""),
          intensity: ps.intensity ?? prev?.intensity ?? null,
          lactate: ps.lactate ?? prev?.lactate ?? null,
          hr: nextHr,
          inclineOrWkg: ps.inclineOrWkg ?? prev?.inclineOrWkg ?? 0,
          fromRow: nextFromRow,
          toRow: nextToRow,
          vo2Lmin: nextVo2,
          vco2Lmin: nextVco2,
          veLmin: nextVe,
          rf: nextRf,
          rq: nextRq,
          cvVo2Pct: nextCv
        });
      }
      test.steps = merged;
      if (res.maxData) {
        test.maxData = { ...test.maxData, ...Object.fromEntries(Object.entries(res.maxData).filter(([k, v]) => v !== null && k !== "name")) };
      }
    }
    saveAndRender();
    return true;
  };

  // Open explicit modal with empty textarea & live preview (never read clipboard silently behind user's back!)
  document.getElementById("pasteOldStepsBtn")?.addEventListener("click", () => {
    const modal = document.getElementById("pasteStepsModal");
    const ta = document.getElementById("pasteStepsTextarea");
    const modeSel = document.getElementById("pasteStepsModeSelect");
    const previewBox = document.getElementById("pasteStepsPreviewBox");
    const confirmBtn = document.getElementById("confirmPasteStepsBtn");
    const closeBtn = document.getElementById("closePasteStepsModalBtn");
    const cancelBtn = document.getElementById("cancelPasteStepsBtn");

    if (!modal || !ta) return;
    ta.value = "";
    if (modeSel) modeSel.value = "auto";
    if (previewBox) {
      previewBox.innerHTML = `<span class="help-text">Sæt dine kopierede tal ind i tekstboksen ovenfor (<code>Ctrl+V</code>) — så ser du her præcis, hvordan de bliver sat ind, før du trykker Gem.</span>`;
    }
    modal.classList.remove("hidden");
    setTimeout(() => ta.focus(), 40);

    const updatePreview = () => {
      if (!previewBox) return;
      const raw = ta.value || "";
      if (!raw.trim()) {
        previewBox.innerHTML = `<span class="help-text">Sæt dine kopierede tal ind i tekstboksen ovenfor (<code>Ctrl+V</code>).</span>`;
        return;
      }
      const chosenMode = modeSel?.value || "auto";
      const res = parsePastedStepsFromOldSheet(raw, test.steps, test.modality, sm.weightKg || null, chosenMode);
      if (!res) {
        previewBox.innerHTML = `<span style="color:#b91c1c;font-weight:600;">Kunne ikke finde gyldige tal i det indsatte.</span>`;
        return;
      }

      if (res.mode === "single_column") {
        const colLbl = res.targetField === "intensity" ? `Intensitet (${unit})` : "Laktat (mmol/L)";
        const keepNote = res.targetField === "intensity" ? "bevarer dine laktat-, puls- og VO2-tal" : "bevarer dine intensitets-, puls- og VO2-tal";
        previewBox.innerHTML = `
          <div style="margin-bottom:6px;color:#0f5c8a;"><strong>Forhåndsvisning:</strong> Opdaterer <strong>${res.values.length} trin</strong> i kolonnen <strong>${colLbl}</strong> (${keepNote}):</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${res.values.map((v, i) => `<span class="badge badge-neutral">Trin ${i + 1}: <strong>${v}</strong></span>`).join("")}
          </div>
        `;
      } else {
        previewBox.innerHTML = `
          <div style="margin-bottom:6px;color:#0f5c8a;"><strong>Forhåndsvisning (${res.steps.length} trin fundet — eksisterende Innocor-VO2/rækker bevares):</strong></div>
          <div class="table-responsive" style="max-height:160px;">
            <table class="data-table">
              <thead><tr><th>Trin</th><th>Sluttid</th><th>Intensitet (${unit})</th>${showPerStepLactateCol ? `<th>Laktat (mM)</th>` : ""}<th>Puls</th><th>VO2</th></tr></thead>
              <tbody>
                ${res.steps.map((s, i) => {
                  const prev = test.steps?.[i];
                  const shownEnd = s.endTime || prev?.endTime || "–";
                  return `<tr>
                    <td>${esc(s.name || prev?.name || `Interval ${i + 1}`)}</td>
                    <td class="mono"><strong>${esc(shownEnd)}</strong></td>
                    <td><strong>${s.intensity ?? prev?.intensity ?? "–"}</strong></td>
                    <td><strong>${s.lactate ?? prev?.lactate ?? "–"}</strong></td>
                    <td>${s.hr ?? prev?.hr ?? "–"}</td>
                    <td>${s.vo2Lmin ? s.vo2Lmin.toFixed(2) : (prev?.vo2Lmin ? prev.vo2Lmin.toFixed(2) + " (bevares)" : "–")}</td>
                  </tr>`;
                }).join("")}
              </tbody>
            </table>
          </div>
        `;
      }
    };

    ta.oninput = updatePreview;
    if (modeSel) modeSel.onchange = updatePreview;

    const closeModal = () => modal.classList.add("hidden");
    if (closeBtn) closeBtn.onclick = closeModal;
    if (cancelBtn) cancelBtn.onclick = closeModal;

    if (confirmBtn) {
      confirmBtn.onclick = () => {
        const raw = ta.value || "";
        if (!raw.trim()) return alert("Sæt først tallene ind i tekstboksen med Ctrl+V.");
        const chosenMode = modeSel?.value || "auto";
        const res = parsePastedStepsFromOldSheet(raw, test.steps, test.modality, sm.weightKg || null, chosenMode);
        if (!res) return alert("Kunne ikke genkende tal i det indsatte.");
        modal.classList.add("hidden");
        applyParsedStepsResult(res, "lactate", 0);
      };
    }
  });

  // Direct Ctrl+V inside any cell of the step table (e.g. clicking row 1 Lactate input and pressing Ctrl+V with a column of numbers from Excel!)
  document.getElementById("dataStepsBody")?.addEventListener("paste", (e) => {
    const clip = e.clipboardData?.getData("text/plain") || "";
    if (!clip.includes("\n") && !clip.includes("\t")) return;
    e.preventDefault();
    const tr = e.target.closest("tr");
    const allTrs = Array.from(document.querySelectorAll("#dataStepsBody tr"));
    const rowIdx = Math.max(0, allTrs.indexOf(tr));
    const cls = e.target.className || "";
    const forcedMode = cls.includes("s-int") ? "intensity_only" : cls.includes("s-hr") ? (clip.includes("\t") ? "auto" : "hr_only") : cls.includes("s-lac") ? (clip.includes("\t") ? "auto" : "lactate_only") : "auto";
    const field = cls.includes("s-int") ? "intensity" : cls.includes("s-hr") ? "hr" : cls.includes("s-vo2") ? "vo2Lmin" : "lactate";
    const res = parsePastedStepsFromOldSheet(clip, test.steps, test.modality, sm.weightKg || null, forcedMode);
    if (!res) return alert("Kunne ikke genkende trindata i udklipsholderen.");
    applyParsedStepsResult(res, field, rowIdx);
  });

  document.getElementById("markLastIncompleteBtn")?.addEventListener("click", () => {
    if (!test.steps?.length) return;
    const last = test.steps[test.steps.length - 1];
    const nextInc = !last.isIncomplete;
    last.isIncomplete = nextInc;
    if (nextInc) {
      last.vo2Lmin = null;
      last.vco2Lmin = null;
      last.veLmin = null;
      last.rq = null;
      last.rf = null;
      last.cvVo2Pct = null;
      last.fromRow = null;
      last.toRow = null;
    }
    saveAndRender();
  });

  document.getElementById("addStepBtn")?.addEventListener("click", () => {
    const nextIdx = (test.steps?.length || 0) + 1;
    test.steps.push({
      id: `s_${Date.now()}`,
      name: `Interval ${nextIdx}`,
      startTime: "",
      endTime: "",
      intensity: null,
      lactate: null,
      hr: null,
      inclineOrWkg: isCycling ? 0 : (test.fixedInclinePct ?? 0),
      fromRow: null,
      toRow: null,
      vo2Lmin: null,
      vco2Lmin: null,
      veLmin: null,
      rf: null,
      rq: null,
      cvVo2Pct: null
    });
    saveAndRender();
  });

  const executeRecalcUsingExistingTimings = () => {
    if (!test.innocor?.series?.length) return;
    for (const s of test.steps || []) {
      if (s.isIncomplete) continue;
      if (s.endTime && (s.timeEnteredByUser || !s.fromRow || !s.toRow)) {
        const rr = findRowRangeByEndTime(test.innocor, s.endTime, 6);
        if (rr) { s.fromRow = rr.fromRow; s.toRow = rr.toRow; }
      }
      const ex = extractStepAveragesFromInnocor(test.innocor, s.fromRow, s.toRow);
      if (ex) {
        s.startTime = ex.fromMmSs;
        if (!s.timeEnteredByUser || !s.endTime) s.endTime = ex.toMmSs;
        s.vo2Lmin = ex.vo2Lmin;
        s.vco2Lmin = ex.vco2Lmin;
        s.veLmin = ex.veLmin;
        s.rf = ex.rf;
        s.rq = ex.rq;
        s.cvVo2Pct = ex.cvVo2Pct;
        if (ex.hrAvg) {
          s.hr = ex.hrAvg;
          s.userManualHr = false;
        }
      }
    }
    if (isCombined && Array.isArray(test.maxPhase?.steps)) {
      const targetMaxInn = isSeparateMaxFile ? test.maxPhase.innocor : test.innocor;
      if (targetMaxInn?.series?.length) {
        const lastSub = !isSeparateMaxFile ? (test.steps || []).reduce((m, s) => Math.max(m, Number(s.toRow) || 0), 0) : 0;
        for (const ms of test.maxPhase.steps) {
          if ((!ms.fromRow || !ms.toRow) && ms.endTime) {
            const rrM = findRowRangeByEndTime(targetMaxInn, ms.endTime, 6, lastSub > 1 ? { minSeqRow: lastSub + 1 } : {});
            if (rrM) { ms.fromRow = rrM.fromRow; ms.toRow = rrM.toRow; }
          }
          if (ms.fromRow && ms.toRow) {
            const exM = extractStepAveragesFromInnocor(targetMaxInn, ms.fromRow, ms.toRow);
            if (exM) {
              ms.startTime = exM.fromMmSs;
              ms.endTime = exM.toMmSs;
              ms.vo2Lmin = exM.vo2Lmin;
              ms.vco2Lmin = exM.vco2Lmin;
              ms.veLmin = exM.veLmin;
              ms.rf = exM.rf;
              ms.rq = exM.rq;
              ms.cvVo2Pct = exM.cvVo2Pct;
              if (exM.hrAvg) ms.hr = exM.hrAvg;
            }
          }
        }
      }
    }
    saveAndRender();
  };

  document.getElementById("recalcInnocorStepsBtn")?.addEventListener("click", () => {
    if (!test.innocor?.series?.length) return alert("Upload først en Innocor-fil med tidsserie.");

    const hasExistingStepTimes = (test.steps || []).some(
      (s) => !s.isIncomplete && (Boolean(String(s?.endTime || "").trim()) || (Number(s?.fromRow) > 0 && Number(s?.toRow) > 0))
    );

    if (!hasExistingStepTimes) {
      runFullAutoDetectFromInnocor();
      return;
    }

    const choiceModal = document.getElementById("recalcInnocorChoiceModal");
    if (!choiceModal) {
      executeRecalcUsingExistingTimings();
      return;
    }

    choiceModal.classList.remove("hidden");
    const closeChoice = () => choiceModal.classList.add("hidden");

    const closeX = document.getElementById("closeRecalcChoiceModalX");
    const cancelB = document.getElementById("cancelRecalcChoiceBtn");
    const useExistB = document.getElementById("recalcUseExistingTimesBtn");
    const autoAgainB = document.getElementById("recalcAutoDetectAgainBtn");

    if (closeX) closeX.onclick = closeChoice;
    if (cancelB) cancelB.onclick = closeChoice;
    if (useExistB) {
      useExistB.onclick = () => {
        closeChoice();
        executeRecalcUsingExistingTimings();
      };
    }
    if (autoAgainB) {
      autoAgainB.onclick = () => {
        closeChoice();
        runFullAutoDetectFromInnocor();
      };
    }
  });

  // Bind step table inputs
  const tbody = document.getElementById("dataStepsBody");
  tbody?.querySelectorAll("tr").forEach((tr) => {
    const step = test.steps.find((x) => x.id === tr.dataset.sid);
    if (!step) return;

    const syncRow = (autoLookupTime = false) => {
      step.name = tr.querySelector(".s-name").value;
      step.endTime = tr.querySelector(".s-end").value;
      step.intensity = numOrNull(tr.querySelector(".s-int").value);
      const lacEl = tr.querySelector(".s-lac");
      if (lacEl) {
        const nextLac = numOrNull(lacEl.value);
        step.lactateCleared = (nextLac === null && step.lactate !== null);
        step.lactate = nextLac;
      }
      const nextHr = numOrNull(tr.querySelector(".s-hr").value);
      step.hrCleared = (nextHr === null && step.hr !== null);
      step.hr = nextHr;
      const sCadEl = tr.querySelector(".s-cad");
      if (sCadEl) {
        const nextCad = intOrNull(sCadEl.value);
        step.cadenceCleared = (nextCad === null);
        step.cadence = nextCad;
      }
      const incEl = tr.querySelector(".s-inc");
      if (incEl) step.inclineOrWkg = numOrNull(incEl.value);
      else if (!isCycling && !isPureMax) step.inclineOrWkg = test.fixedInclinePct ?? 0;
      const r1El = tr.querySelector(".s-r1");
      if (r1El) step.fromRow = intOrNull(r1El.value);
      const r2El = tr.querySelector(".s-r2");
      if (r2El) step.toRow = intOrNull(r2El.value);
      step.vo2Lmin = numOrNull(tr.querySelector(".s-vo2")?.value);
      const vco2El = tr.querySelector(".s-vco2");
      if (vco2El) step.vco2Lmin = numOrNull(vco2El.value);
      if (typeof step.vo2Lmin === "number" && step.vo2Lmin > 0 && typeof step.vco2Lmin === "number" && step.vco2Lmin > 0) {
        step.rq = +(step.vco2Lmin / step.vo2Lmin).toFixed(3);
        step.rqManual = false;
      } else if (vco2El && step.vco2Lmin === null) {
        step.rq = null;
        step.rqManual = false;
      }
      const veEl = tr.querySelector(".s-ve");
      if (veEl) step.veLmin = numOrNull(veEl.value);

      if (isCycling && step.intensity && sm.weightKg) {
        step.inclineOrWkg = +(step.intensity / sm.weightKg).toFixed(2);
      }

      if (autoLookupTime && test.innocor?.series?.length && step.endTime) {
        const typedEnd = String(step.endTime).trim();
        const rr = findRowRangeByEndTime(test.innocor, typedEnd, 6);
        if (rr) {
          step.fromRow = rr.fromRow;
          step.toRow = rr.toRow;
          const ex = extractStepAveragesFromInnocor(test.innocor, rr.fromRow, rr.toRow);
          if (ex) {
            step.startTime = ex.fromMmSs;
            step.endTime = typedEnd;
            step.vo2Lmin = ex.vo2Lmin;
            step.vco2Lmin = ex.vco2Lmin;
            step.veLmin = ex.veLmin;
            step.rf = ex.rf;
            step.rq = ex.rq;
            step.cvVo2Pct = ex.cvVo2Pct;
            if (ex.hrAvg) {
              step.hr = ex.hrAvg;
              step.userManualHr = false;
            }
          }
        }
      }
      commitFieldAndRender();
    };

    tr.querySelector(".s-end")?.addEventListener("change", () => { step.timeEnteredByUser = Boolean(String(tr.querySelector(".s-end").value || "").trim()); syncRow(true); });
    tr.querySelectorAll("input:not(.s-end)").forEach((inp) => inp.addEventListener("change", (ev) => {
      const cls = ev.target?.className || "";
      if (cls.includes("s-hr")) {
        step.userManualHr = Boolean(String(ev.target.value || "").trim());
        syncRow(false);
        return;
      }
      if ((cls.includes("s-r1") || cls.includes("s-r2")) && test.innocor?.series?.length) {
        const nr1 = intOrNull(tr.querySelector(".s-r1")?.value);
        const nr2 = intOrNull(tr.querySelector(".s-r2")?.value);
        if (nr1 && nr2 && nr2 >= nr1) {
          const ex = extractStepAveragesFromInnocor(test.innocor, nr1, nr2);
          if (ex) {
            step.fromRow = nr1;
            step.toRow = nr2;
            step.startTime = ex.fromMmSs;
            step.endTime = ex.toMmSs;
            step.vo2Lmin = ex.vo2Lmin;
            step.vco2Lmin = ex.vco2Lmin;
            step.veLmin = ex.veLmin;
            step.rf = ex.rf;
            step.rq = ex.rq;
            step.cvVo2Pct = ex.cvVo2Pct;
            if (ex.hrAvg) {
              step.hr = ex.hrAvg;
              step.userManualHr = false;
              const hrInpEl = tr.querySelector(".s-hr");
              if (hrInpEl) hrInpEl.value = String(ex.hrAvg);
            }
            saveAndRender();
            return;
          }
        }
      }
      syncRow(false);
    }));

    tr.querySelector(".s-lac")?.addEventListener("input", (e) => {
      if (isMidDecimalTyping(e.target.value)) return;
      const v = numOrNull(e.target.value);
      step.lactateCleared = (v === null && step.lactate !== null);
      step.lactate = v;
      queueQuietLiveSave();
    });
    tr.querySelector(".s-int")?.addEventListener("input", (e) => {
      if (isMidDecimalTyping(e.target.value)) return;
      const v = numOrNull(e.target.value);
      step.intensity = v;
      if (isCycling && v && sm.weightKg) step.inclineOrWkg = +(v / sm.weightKg).toFixed(2);
      queueQuietLiveSave();
    });
    tr.querySelector(".s-hr")?.addEventListener("input", (e) => {
      if (isMidDecimalTyping(e.target.value)) return;
      const v = numOrNull(e.target.value);
      step.hrCleared = (v === null && step.hr !== null);
      step.hr = v;
      queueQuietLiveSave();
    });
    const liveUpdateStepGasAndRq = (e) => {
      if (e && isMidDecimalTyping(e.target?.value)) return;
      const vo2Raw = tr.querySelector(".s-vo2")?.value;
      const vco2Raw = tr.querySelector(".s-vco2")?.value;
      if (!isMidDecimalTyping(vo2Raw)) {
        const vo2V = numOrNull(vo2Raw);
        step.vo2Lmin = vo2V;
        step.vo2Cleared = (vo2V === null);
      }
      if (!isMidDecimalTyping(vco2Raw)) {
        const vco2V = numOrNull(vco2Raw);
        step.vco2Lmin = vco2V;
        step.vco2Cleared = (vco2V === null);
      }
      if (step.vo2Lmin && step.vo2Lmin > 0 && step.vco2Lmin && step.vco2Lmin > 0) {
        step.rq = +(step.vco2Lmin / step.vo2Lmin).toFixed(3);
        step.rqManual = false;
      } else if (step.vco2Lmin === null) {
        step.rq = null;
        step.rqManual = false;
      }
      const rqCell = tr.querySelector(".s-rq-cell");
      if (rqCell) rqCell.textContent = typeof step.rq === "number" ? step.rq.toFixed(2) : "–";
      queueQuietLiveSave();
    };
    tr.querySelector(".s-vo2")?.addEventListener("input", liveUpdateStepGasAndRq);
    tr.querySelector(".s-vco2")?.addEventListener("input", liveUpdateStepGasAndRq);

    tr.querySelector(".s-fetch")?.addEventListener("click", () => {
      syncRow(false);
      if (!test.innocor?.series?.length) return alert("Ingen Innocor tidsserie på denne test.");
      const ex = extractStepAveragesFromInnocor(test.innocor, step.fromRow, step.toRow);
      if (!ex) return alert("Angiv gyldige Fra # og Til # rækker (eller skriv sluttid mm:ss).");
      Object.assign(step, {
        startTime: ex.fromMmSs,
        endTime: ex.toMmSs,
        vo2Lmin: ex.vo2Lmin,
        vco2Lmin: ex.vco2Lmin,
        veLmin: ex.veLmin,
        rf: ex.rf,
        rq: ex.rq,
        cvVo2Pct: ex.cvVo2Pct,
        hr: ex.hrAvg || step.hr
      });
      saveAndRender();
    });

    const toggleStepIncomplete = (st) => {
      if (!st) return;
      const nextInc = !st.isIncomplete;
      st.isIncomplete = nextInc;
      if (nextInc) {
        st.vo2Lmin = null;
        st.vco2Lmin = null;
        st.veLmin = null;
        st.rq = null;
        st.rf = null;
        st.cvVo2Pct = null;
        st.fromRow = null;
        st.toRow = null;
      } else if (st.endTime && test.innocor?.series?.length) {
        const rng = findRowRangeByEndTime(test.innocor, st.endTime, 6);
        if (rng) {
          st.fromRow = rng.fromRow;
          st.toRow = rng.toRow;
          const ex = extractStepAveragesFromInnocor(test.innocor, rng.fromRow, rng.toRow);
          if (ex) {
            st.vo2Lmin = ex.vo2Lmin;
            st.vco2Lmin = ex.vco2Lmin;
            st.veLmin = ex.veLmin;
            st.rf = ex.rf;
            st.rq = ex.rq;
            st.cvVo2Pct = ex.cvVo2Pct;
          }
        }
      }
    };

    tr.querySelector(".s-inc-btn")?.addEventListener("click", () => {
      toggleStepIncomplete(step);
      saveAndRender();
    });

    tr.querySelector(".s-del")?.addEventListener("click", () => {
      test.steps = test.steps.filter((x) => x.id !== step.id);
      saveAndRender();
    });
  });

  // Max row bindings (supports both standard max row and combined Del 2 max row)
  const syncMax = () => {
    const lacInp = document.getElementById("mxLacCombined") || document.getElementById("mxLac") || document.getElementById("mxLacTop");
    const mxIntEl = document.getElementById("mxInt");
    const mxHrEl = document.getElementById("mxHr");
    const mxVo2El = document.getElementById("mxVo2");
    const mxVco2El = document.getElementById("mxVco2");
    const r1El = document.getElementById("mxR1");
    const r2El = document.getElementById("mxR2");
    const veEl = document.getElementById("mxVe");

    const nextInt = mxIntEl ? numOrNull(mxIntEl.value) : (test.maxData?.intensity ?? null);
    const nextLac = lacInp ? numOrNull(lacInp.value) : (test.maxData?.lactate ?? null);
    const nextHr = mxHrEl ? numOrNull(mxHrEl.value) : (test.maxData?.hr ?? null);
    const nextVo2 = mxVo2El ? numOrNull(mxVo2El.value) : (test.maxData?.vo2Lmin ?? null);
    const nextVco2 = mxVco2El ? numOrNull(mxVco2El.value) : (test.maxData?.vco2Lmin ?? null);
    const autoRq = (nextVo2 && nextVo2 > 0 && nextVco2 && nextVco2 > 0)
      ? +(nextVco2 / nextVo2).toFixed(3)
      : (mxVco2El && nextVco2 === null ? null : (test.maxData?.rq ?? null));

    test.maxData = {
      ...test.maxData,
      intensity: nextInt,
      userEnteredMaxInt: mxIntEl ? (nextInt !== null) : Boolean(test.maxData?.userEnteredMaxInt),
      intensityCleared: mxIntEl ? (nextInt === null) : Boolean(test.maxData?.intensityCleared),
      lactate: nextLac,
      lactateCleared: lacInp ? (nextLac === null) : Boolean(test.maxData?.lactateCleared),
      hr: nextHr,
      hrCleared: mxHrEl ? (nextHr === null) : Boolean(test.maxData?.hrCleared),
      fromRow: r1El ? intOrNull(r1El.value) : (test.maxData?.fromRow ?? null),
      toRow: r2El ? intOrNull(r2El.value) : (test.maxData?.toRow ?? null),
      vo2Lmin: nextVo2,
      vo2Cleared: mxVo2El ? (nextVo2 === null) : Boolean(test.maxData?.vo2Cleared),
      vco2Lmin: nextVco2,
      vco2Cleared: mxVco2El ? (nextVco2 === null) : Boolean(test.maxData?.vco2Cleared),
      rq: autoRq,
      veLmin: veEl ? numOrNull(veEl.value) : (test.maxData?.veLmin ?? null)
    };
    commitFieldAndRender();
  };
  ["mxLac", "mxLacTop", "mxLacCombined"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", (e) => {
      if (isMidDecimalTyping(e.target.value)) return;
      if (!test.maxData) test.maxData = {};
      const v = numOrNull(e.target.value);
      test.maxData.lactate = v;
      test.maxData.lactateCleared = (v === null);
      queueQuietLiveSave();
    });
  });
  ["mxInt", "mxHr", "mxVo2", "mxVco2", "mxVe"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", (e) => {
      if (isMidDecimalTyping(e.target.value)) return;
      if (!test.maxData) test.maxData = {};
      const v = numOrNull(e.target.value);
      if (id === "mxInt") {
        test.maxData.intensity = v;
        test.maxData.userEnteredMaxInt = (v !== null);
        test.maxData.intensityCleared = (v === null);
      } else if (id === "mxHr") {
        test.maxData.hr = v;
        test.maxData.hrCleared = (v === null);
      } else if (id === "mxVe") {
        test.maxData.veLmin = v;
      } else if (id === "mxVo2" || id === "mxVco2") {
        if (id === "mxVo2") {
          test.maxData.vo2Lmin = v;
          test.maxData.vo2Cleared = (v === null);
        } else {
          test.maxData.vco2Lmin = v;
          test.maxData.vco2Cleared = (v === null);
        }
        const curVo2 = test.maxData.vo2Lmin;
        const curVco2 = test.maxData.vco2Lmin;
        if (curVo2 && curVo2 > 0 && curVco2 && curVco2 > 0) {
          test.maxData.rq = +(curVco2 / curVo2).toFixed(3);
        } else if (curVco2 === null) {
          test.maxData.rq = null;
        }
        const mxRqEl = document.getElementById("mxRqCell");
        if (mxRqEl) mxRqEl.textContent = typeof test.maxData.rq === "number" ? test.maxData.rq.toFixed(2) : "–";
      }
      queueQuietLiveSave();
    });
  });

  // Bind Målt Maxpuls field inside Combined Del 2 header strip (synced 1-to-1 with top Målt Maxpuls!)
  document.getElementById("mxMeasHrCombined")?.addEventListener("input", (e) => {
    if (isMidDecimalTyping(e.target.value)) return;
    const v = intOrNull(e.target.value);
    test.sessionMetrics.measuredMaxHr = v;
    const topHr = document.getElementById("cmpMeasHr");
    if (topHr) topHr.value = v ?? "";
    queueQuietLiveSave();
  });
  document.getElementById("mxMeasHrCombined")?.addEventListener("change", (e) => {
    test.sessionMetrics.measuredMaxHr = intOrNull(e.target.value);
    commitFieldAndRender();
  });
  ["cmpWeight", "cmpHeight", "cmpMeasHr", "cmpBorg", "cmpNotes"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", (e) => {
      if (id !== "cmpNotes" && isMidDecimalTyping(e.target.value)) return;
      if (id === "cmpWeight") test.sessionMetrics.weightKg = numOrNull(e.target.value);
      else if (id === "cmpHeight") test.sessionMetrics.heightCm = numOrNull(e.target.value);
      else if (id === "cmpMeasHr") test.sessionMetrics.measuredMaxHr = numOrNull(e.target.value);
      else if (id === "cmpBorg") test.sessionMetrics.borgPeak = numOrNull(e.target.value);
      else if (id === "cmpNotes") test.notes = e.target.value;
      queueQuietLiveSave();
    });
  });
  ["mxInt", "mxLac", "mxLacTop", "mxLacCombined", "mxHr", "mxR1", "mxR2", "mxVo2", "mxVco2", "mxVe"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", syncMax);
  });

  document.getElementById("fetchMaxRowBtn")?.addEventListener("click", () => {
    const r1 = intOrNull(document.getElementById("mxR1")?.value);
    const r2 = intOrNull(document.getElementById("mxR2")?.value);
    const ex = extractStepAveragesFromInnocor(maxInn, r1, r2);
    if (!ex) return alert("Angiv gyldige Fra # og Til # for max-målingen.");
    test.maxData = {
      ...test.maxData,
      fromRow: r1,
      toRow: r2,
      vo2Lmin: ex.vo2Lmin,
      vco2Lmin: ex.vco2Lmin,
      veLmin: ex.veLmin,
      rq: ex.rq,
      hr: ex.hrAvg || test.maxData?.hr
    };
    saveAndRender();
  });

  if (isCombined) {
    container.querySelectorAll(".file-mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        ensureMaxPhaseOnTest(test);
        const nextMode = btn.dataset.fmode;
        if (test.maxPhase.fileMode === nextMode) return;
        test.maxPhase.fileMode = nextMode;
        saveAndRender();
      });
    });

    document.getElementById("autoSplitSingleFileBtn")?.addEventListener("click", () => detectAndApplyMaxPhaseAfterPauseOnly(true));

    const sliceMaxFromTargetInnocor = (targetInn, rangeOpts = {}) => {
      flushVisibleMaxInputsToState();
      const savedAllOutWatt = test.maxPhase?.allOutWatt ?? null;
      const savedMaxLac = test.maxData?.lactate ?? null;
      if (!targetInn?.series?.length) return;
      ensureMaxPhaseOnTest(test);
      const slices = autoSliceContinuousRampIntervals(targetInn, {
        ...rangeOpts,
        maxMinutes: isCycling ? 5 : 12,
        isAllOut5Min: isCycling
      });
      if (slices.length >= 1) {
        const defSpd = !isCycling ? (test.maxPhase.rampStartSpeed ?? test.steps?.[test.steps.length - 1]?.intensity ?? 13.0) : null;
        test.maxPhase.fromRow = slices[0].fromRow;
        test.maxPhase.toRow = slices[slices.length - 1].toRow;
        test.maxPhase.steps = slices.map((rs, idx) => {
          const prevM = test.maxPhase.steps?.[idx];
          const inten = isCycling
            ? (prevM?.userEnteredIntensity ? prevM.intensity : null)
            : (prevM?.intensity ?? defSpd);
          return {
            id: prevM?.id || `ms_${Date.now()}_${idx}`,
            name: rs.name,
            startTime: rs.fromMmSs,
            endTime: rs.toMmSs,
            intensity: inten,
            userEnteredIntensity: Boolean(isCycling && prevM?.userEnteredIntensity && inten !== null),
            cadence: prevM?.cadence ?? null,
            lactate: null,
            hr: rs.hrAvg ?? prevM?.hr ?? null,
            inclineOrWkg: isCycling ? (sm.weightKg && inten ? +(inten / sm.weightKg).toFixed(2) : null) : (prevM?.inclineOrWkg ?? rs.defaultIncline),
            fromRow: rs.fromRow,
            toRow: rs.toRow,
            vo2Lmin: rs.vo2Lmin,
            vco2Lmin: rs.vco2Lmin,
            veLmin: rs.veLmin,
            rf: rs.rf,
            rq: rs.rq,
            cvVo2Pct: rs.cvVo2Pct
          };
        });
      }
      const pk = findPeakVo2Window(targetInn, 3, rangeOpts);
      if (pk) {
        test.maxData = {
          ...test.maxData,
          fromRow: pk.fromRow,
          toRow: pk.toRow,
          vo2Lmin: pk.vo2Lmin,
          vco2Lmin: pk.vco2Lmin,
          veLmin: pk.veLmin,
          rq: pk.peakSeriesRq || pk.rq,
          hr: pk.peakSeriesHr || pk.hrAvg || test.maxData?.hr || null
        };
        if (pk.peakSeriesHr && (!test.sessionMetrics.measuredMaxHr || pk.peakSeriesHr > test.sessionMetrics.measuredMaxHr)) {
          test.sessionMetrics.measuredMaxHr = pk.peakSeriesHr;
        }
      }
      if (savedAllOutWatt !== null && test.maxPhase) {
        test.maxPhase.allOutWatt = savedAllOutWatt;
        test.maxPhase.allOutWattCleared = false;
      }
      if (savedMaxLac !== null) {
        if (!test.maxData) test.maxData = {};
        test.maxData.lactate = savedMaxLac;
        test.maxData.lactateCleared = false;
      }
    };

    const applyParsedSecondInnocor = (parsed2) => {
      document.getElementById("rawInnocorModal")?.classList.add("hidden");
      if (!parsed2?.seriesLength) return alert("Ingen tidsserierækker fundet i Fil #2.");
      ensureMaxPhaseOnTest(test);
      const m2 = parsed2.meta || {};
      if (m2.testDato && (!test.date || !test.dateManuallyEdited)) {
        const parsedIso2 = toIsoDateInputValue(m2.testDato);
        if (parsedIso2) test.date = parsedIso2;
      }
      if (m2.vaegtKg && !(Number(test.sessionMetrics?.weightKg) > 0)) test.sessionMetrics.weightKg = m2.vaegtKg;
      if (m2.hojdeCm && !(Number(test.sessionMetrics?.heightCm) > 0)) test.sessionMetrics.heightCm = m2.hojdeCm;
      test.maxPhase.fileMode = "separate_file";
      test.maxPhase.innocor = parsed2;
      if (hasUserEnteredStepTimings(test.maxPhase.steps, false)) {
        mapExistingTimedStepsToInnocor(test.maxPhase.steps, parsed2, 1);
        const pk = findPeakVo2Window(parsed2, 3);
        if (pk) {
          test.maxData = { ...test.maxData, fromRow: pk.fromRow, toRow: pk.toRow, vo2Lmin: pk.vo2Lmin, vco2Lmin: pk.vco2Lmin, veLmin: pk.veLmin, rq: pk.peakSeriesRq || pk.rq, hr: pk.peakSeriesHr || pk.hrAvg || test.maxData?.hr || null };
          if (pk.peakSeriesHr && (!test.sessionMetrics.measuredMaxHr || pk.peakSeriesHr > test.sessionMetrics.measuredMaxHr)) {
            test.sessionMetrics.measuredMaxHr = pk.peakSeriesHr;
          }
        }
      } else {
        sliceMaxFromTargetInnocor(parsed2);
      }
      saveAndRender();
    };

    document.getElementById("maxPhaseInnocorInput")?.addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      e.target.value = "";
      if (!f) return;
      try {
        const parsed2 = await parseInnocorFile(f);
        applyParsedSecondInnocor(parsed2);
      } catch (err) {
        alert(err.message || "Kunne ikke læse Fil #2.");
      }
    });

    const maxDrop = document.getElementById("maxPhaseDropZone");
    maxDrop?.addEventListener("dragover", (e) => { e.preventDefault(); maxDrop.style.borderColor = "#b91c1c"; });
    maxDrop?.addEventListener("dragleave", () => { maxDrop.style.borderColor = ""; });
    maxDrop?.addEventListener("drop", async (e) => {
      e.preventDefault();
      maxDrop.style.borderColor = "";
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      try {
        const parsed2 = await parseInnocorFile(f);
        applyParsedSecondInnocor(parsed2);
      } catch (err) {
        alert(err.message || "Kunne ikke læse Fil #2.");
      }
    });

    const openMaxPasteSheetDialog = () => {
      const modal = document.getElementById("pasteSheetModal");
      const ta = document.getElementById("pasteSheetTextarea");
      if (ta) ta.value = "";
      modal?.classList.remove("hidden");
      setTimeout(() => ta?.focus(), 40);
      const applyBtn = document.getElementById("applyPasteSheetBtn");
      const closeBtn = document.getElementById("closePasteSheetModalBtn");
      if (closeBtn) closeBtn.onclick = () => modal?.classList.add("hidden");
      if (applyBtn) {
        applyBtn.onclick = () => {
          const raw = ta?.value || "";
          if (!raw.trim()) return alert("Feltet er tomt.");
          const parsed2 = parseInnocorCsv(raw, "Fil #2 (Google Sheets)");
          if (parsed2.seriesLength > 0) modal?.classList.add("hidden");
          applyParsedSecondInnocor(parsed2);
        };
      }
      if (ta) {
        ta.onpaste = () => {
          setTimeout(() => {
            const raw = ta.value || "";
            if (raw.trim().length > 20) {
              const parsed2 = parseInnocorCsv(raw, "Fil #2 (Google Sheets)");
              if (parsed2.seriesLength > 0) {
                modal?.classList.add("hidden");
                applyParsedSecondInnocor(parsed2);
              }
            }
          }, 50);
        };
      }
    };
    document.getElementById("openPasteMaxSheetBtn")?.addEventListener("click", openMaxPasteSheetDialog);

    const resetSecondRawInnocorData = (clearExtractedGas = true) => {
      if (!test.maxPhase) return;
      test.maxPhase.innocor = null;
      if (clearExtractedGas) {
        test.maxPhase.fromRow = null;
        test.maxPhase.toRow = null;
        for (const ms of test.maxPhase.steps || []) {
          ms.fromRow = null;
          ms.toRow = null;
          ms.vo2Lmin = null;
          ms.vco2Lmin = null;
          ms.veLmin = null;
          ms.rf = null;
          ms.rq = null;
          ms.cvVo2Pct = null;
          ms.hr = null;
        }
        if (test.maxData) {
          test.maxData.fromRow = null;
          test.maxData.toRow = null;
          test.maxData.vo2Lmin = null;
          test.maxData.vco2Lmin = null;
          test.maxData.veLmin = null;
          test.maxData.rq = null;
        }
      }
      saveAndRender();
    };

    const openSecondRawModalWithActions = () => {
      if (!onOpenRawInnocor || !test.maxPhase?.innocor) return;
      onOpenRawInnocor({
        innocor: test.maxPhase.innocor,
        slotLabel: "Fil #2 — Max-optagelse (Del 2)",
        athleteName: prof.name || "udoever",
        testDate: test.date || "",
        testLabel: `${test.label || "test"}-fil2`,
        onTriggerFileReplace: () => document.getElementById("maxPhaseInnocorInput")?.click(),
        onOpenPasteReplace: () => openMaxPasteSheetDialog(),
        onResetRawData: (clearGas) => resetSecondRawInnocorData(clearGas)
      });
    };

    document.getElementById("viewRawMaxInnocorBtn")?.addEventListener("click", openSecondRawModalWithActions);

    document.getElementById("autoSliceMaxPhaseBtn")?.addEventListener("click", () => {
      if (!test.maxPhase?.innocor) return;
      sliceMaxFromTargetInnocor(test.maxPhase.innocor);
      saveAndRender();
    });

    document.getElementById("autoPeakMaxPhaseBtn")?.addEventListener("click", () => {
      flushVisibleMaxInputsToState();
      if (isSeparateMaxFile) {
        if (!test.maxPhase?.innocor) return;
        const pk = findPeakVo2Window(test.maxPhase.innocor, 3);
        if (pk) {
          test.maxData = { ...test.maxData, fromRow: pk.fromRow, toRow: pk.toRow, vo2Lmin: pk.vo2Lmin, vco2Lmin: pk.vco2Lmin, veLmin: pk.veLmin, rq: pk.peakSeriesRq || pk.rq, hr: pk.peakSeriesHr || pk.hrAvg || test.maxData?.hr || null };
          saveAndRender();
        }
      } else if (test.innocor) {
        const lastSub = (test.steps || []).reduce((m, s) => Math.max(m, Number(s.toRow) || 0), 0);
        const pk = findPeakVo2Window(test.innocor, 3, lastSub > 1 ? { minSeqRow: lastSub + 2 } : {});
        if (pk) {
          test.maxData = { ...test.maxData, fromRow: pk.fromRow, toRow: pk.toRow, vo2Lmin: pk.vo2Lmin, vco2Lmin: pk.vco2Lmin, veLmin: pk.veLmin, rq: pk.peakSeriesRq || pk.rq, hr: pk.peakSeriesHr || pk.hrAvg || test.maxData?.hr || null };
          saveAndRender();
        }
      }
    });

    const applyAllOutWattVal = (rawVal) => {
      const w = numOrNull(rawVal);
      const validW = w !== null && w > 0 ? w : null;
      test.maxPhase.allOutWatt = validW;
      test.maxPhase.allOutWattCleared = (validW === null);
      test.maxPhase.targetAllOutWatt = null;
      if (!test.maxData) test.maxData = {};
      if (!test.maxData.userEnteredMaxInt) {
        test.maxData.intensity = null;
        test.maxData.intensityCleared = true;
      }
      return validW;
    };

    document.getElementById("mpAllOutWatt")?.addEventListener("input", (e) => {
      if (isMidDecimalTyping(e.target.value)) return;
      const validW = applyAllOutWattVal(e.target.value);
      const wkgEl = document.getElementById("mpAllOutWkgReadout");
      const curW = numOrNull(document.getElementById("cmpWeight")?.value) ?? sm.weightKg;
      if (wkgEl) {
        wkgEl.textContent = (validW !== null && curW > 0) ? `${(validW / curW).toFixed(2)} W/kg` : "–";
      }
      const mxIntEl = document.getElementById("mxInt");
      if (mxIntEl && !test.maxData?.userEnteredMaxInt) {
        mxIntEl.placeholder = validW ? `${validW} W` : "Valgfri W";
      }
      const mxPeakWkg = document.getElementById("mxPeakWkgCell");
      if (mxPeakWkg) {
        const effPeakW = (test.maxData?.userEnteredMaxInt ? test.maxData.intensity : null) || validW;
        mxPeakWkg.textContent = (effPeakW && curW > 0) ? (effPeakW / curW).toFixed(2) : "Peak";
      }
      queueQuietLiveSave();
    });
    document.getElementById("mpAllOutWatt")?.addEventListener("change", (e) => {
      applyAllOutWattVal(e.target.value);
      commitFieldAndRender();
    });

    document.getElementById("mpRampSpeed")?.addEventListener("change", (e) => {
      const spd = numOrNull(e.target.value);
      test.maxPhase.rampStartSpeed = spd;
      if (spd) {
        for (const ms of test.maxPhase.steps || []) ms.intensity = spd;
      }
      commitFieldAndRender();
    });

    document.getElementById("addMaxPhaseStepBtn")?.addEventListener("click", () => {
      ensureMaxPhaseOnTest(test);
      const idx = test.maxPhase.steps.length;
      const defInt = isCycling ? null : (test.maxPhase.rampStartSpeed ?? test.steps?.[test.steps.length - 1]?.intensity ?? 13.0);
      const defInc = isCycling ? null : Math.max(0, idx - 1);
      test.maxPhase.steps.push({
        id: `ms_${Date.now()}`,
        name: `Min ${idx}–${idx + 1}`,
        startTime: "",
        endTime: "",
        intensity: defInt,
        lactate: null,
        hr: null,
        inclineOrWkg: defInc,
        fromRow: null,
        toRow: null,
        vo2Lmin: null,
        vco2Lmin: null,
        veLmin: null,
        rf: null,
        rq: null,
        cvVo2Pct: null
      });
      saveAndRender();
    });

    document.getElementById("maxPhaseStepsBody")?.querySelectorAll("tr").forEach((tr) => {
      const ms = test.maxPhase?.steps?.find((x) => x.id === tr.dataset.msid);
      if (!ms) return;
      const syncMaxPhaseRow = (autoLookup = false) => {
        ms.name = tr.querySelector(".ms-name").value;
        const nextEnd = tr.querySelector(".ms-end").value;
        ms.endCleared = (!String(nextEnd || "").trim());
        ms.endTime = nextEnd;

        const nextInt = numOrNull(tr.querySelector(".ms-int").value);
        const validInt = nextInt !== null && nextInt > 0 ? nextInt : null;
        ms.intensity = validInt;
        ms.userEnteredIntensity = Boolean(validInt !== null);
        ms.intensityCleared = (validInt === null);

        const incEl = tr.querySelector(".ms-inc");
        ms.inclineOrWkg = isCycling
          ? (validInt && sm.weightKg ? +(validInt / sm.weightKg).toFixed(2) : null)
          : (incEl ? (numOrNull(incEl.value) ?? 0) : (ms.inclineOrWkg ?? 0));

        const nextHr = numOrNull(tr.querySelector(".ms-hr").value);
        ms.hrCleared = (nextHr === null);
        ms.hr = nextHr;
        const msCadEl = tr.querySelector(".ms-cad");
        if (msCadEl) {
          const nextCad = intOrNull(msCadEl.value);
          ms.cadenceCleared = (nextCad === null);
          ms.cadence = nextCad;
        }

        const mr1El = tr.querySelector(".ms-r1");
        if (mr1El) ms.fromRow = intOrNull(mr1El.value);
        const mr2El = tr.querySelector(".ms-r2");
        if (mr2El) ms.toRow = intOrNull(mr2El.value);

        const nextVo2 = numOrNull(tr.querySelector(".ms-vo2")?.value);
        ms.vo2Cleared = (nextVo2 === null);
        ms.vo2Lmin = nextVo2;
        const msVco2El = tr.querySelector(".ms-vco2");
        if (msVco2El) {
          ms.vco2Lmin = numOrNull(msVco2El.value);
          ms.vco2Cleared = (ms.vco2Lmin === null);
          if (ms.vo2Lmin && ms.vo2Lmin > 0 && ms.vco2Lmin && ms.vco2Lmin > 0) {
            ms.rq = +(ms.vco2Lmin / ms.vo2Lmin).toFixed(3);
          } else if (ms.vco2Lmin === null) {
            ms.rq = null;
          }
        }

        if (autoLookup && maxInn?.series?.length && ms.endTime) {
          const lastSub = !isSeparateMaxFile ? (test.steps || []).reduce((m, s) => Math.max(m, Number(s.toRow) || 0), 0) : 0;
          const rr = findRowRangeByEndTime(maxInn, ms.endTime, 6, lastSub > 1 ? { minSeqRow: lastSub + 1 } : {});
          if (rr) {
            ms.fromRow = rr.fromRow;
            ms.toRow = rr.toRow;
            const ex = extractStepAveragesFromInnocor(maxInn, rr.fromRow, rr.toRow);
            if (ex) {
              ms.startTime = ex.fromMmSs;
              ms.endTime = ex.toMmSs;
              ms.vo2Lmin = ex.vo2Lmin;
              ms.vo2Cleared = false;
              ms.vco2Lmin = ex.vco2Lmin;
              ms.veLmin = ex.veLmin;
              ms.rf = ex.rf;
              ms.rq = ex.rq;
              ms.cvVo2Pct = ex.cvVo2Pct;
              if (ex.hrAvg) {
                ms.hr = ex.hrAvg;
                ms.hrCleared = false;
              }
            }
          }
        }
        commitFieldAndRender();
      };
      tr.querySelector(".ms-end")?.addEventListener("change", () => { ms.timeEnteredByUser = Boolean(String(tr.querySelector(".ms-end").value || "").trim()); syncMaxPhaseRow(true); });
      tr.querySelectorAll("input:not(.ms-end)").forEach((inp) => inp.addEventListener("change", () => syncMaxPhaseRow(false)));

      tr.querySelector(".ms-int")?.addEventListener("input", (e) => {
        if (isMidDecimalTyping(e.target.value)) return;
        const rawV = numOrNull(e.target.value);
        const validV = rawV !== null && rawV > 0 ? rawV : null;
        ms.intensity = validV;
        ms.userEnteredIntensity = Boolean(validV !== null);
        ms.intensityCleared = (validV === null);
        ms.inclineOrWkg = isCycling ? (validV && sm.weightKg ? +(validV / sm.weightKg).toFixed(2) : null) : ms.inclineOrWkg;
        const wkgCell = tr.querySelector(".ms-wkg-cell");
        if (wkgCell) {
          wkgCell.textContent = (validV && sm.weightKg) ? (validV / sm.weightKg).toFixed(2) : "–";
        }
        queueQuietLiveSave();
      });
      tr.querySelector(".ms-hr")?.addEventListener("input", (e) => {
        if (isMidDecimalTyping(e.target.value)) return;
        const v = numOrNull(e.target.value);
        ms.hrCleared = (v === null);
        ms.hr = v;
        queueQuietLiveSave();
      });
      tr.querySelector(".ms-cad")?.addEventListener("input", (e) => {
        if (isMidDecimalTyping(e.target.value)) return;
        const v = intOrNull(e.target.value);
        ms.cadenceCleared = (v === null);
        ms.cadence = v;
        queueQuietLiveSave();
      });
      const liveUpdateMaxStepGasAndRq = (e) => {
        if (e && isMidDecimalTyping(e.target?.value)) return;
        const vo2Raw = tr.querySelector(".ms-vo2")?.value;
        const vco2Raw = tr.querySelector(".ms-vco2")?.value;
        if (!isMidDecimalTyping(vo2Raw)) {
          const vo2V = numOrNull(vo2Raw);
          ms.vo2Cleared = (vo2V === null);
          ms.vo2Lmin = vo2V;
        }
        if (!isMidDecimalTyping(vco2Raw)) {
          const vco2V = numOrNull(vco2Raw);
          ms.vco2Cleared = (vco2V === null);
          ms.vco2Lmin = vco2V;
        }
        if (ms.vo2Lmin && ms.vo2Lmin > 0 && ms.vco2Lmin && ms.vco2Lmin > 0) {
          ms.rq = +(ms.vco2Lmin / ms.vo2Lmin).toFixed(3);
        } else if (ms.vco2Lmin === null) {
          ms.rq = null;
        }
        const rqCell = tr.querySelector(".ms-rq-cell");
        if (rqCell) rqCell.textContent = typeof ms.rq === "number" ? ms.rq.toFixed(2) : "–";
        queueQuietLiveSave();
      };
      tr.querySelector(".ms-vo2")?.addEventListener("input", liveUpdateMaxStepGasAndRq);
      tr.querySelector(".ms-vco2")?.addEventListener("input", liveUpdateMaxStepGasAndRq);
      tr.querySelector(".ms-fetch")?.addEventListener("click", () => {
        syncMaxPhaseRow(false);
        const ex = extractStepAveragesFromInnocor(maxInn, ms.fromRow, ms.toRow);
        if (!ex) return alert("Angiv gyldige Fra # og Til # rækker.");
        Object.assign(ms, { startTime: ex.fromMmSs, endTime: ex.toMmSs, vo2Lmin: ex.vo2Lmin, vco2Lmin: ex.vco2Lmin, veLmin: ex.veLmin, rf: ex.rf, rq: ex.rq, cvVo2Pct: ex.cvVo2Pct, hr: ex.hrAvg || ms.hr });
        saveAndRender();
      });
      tr.querySelector(".ms-del")?.addEventListener("click", () => {
        test.maxPhase.steps = test.maxPhase.steps.filter((x) => x.id !== ms.id);
        saveAndRender();
      });
    });

    const tlMaxBox = document.getElementById("tlMaxSvgContainer");
    if (tlMaxBox && isSeparateMaxFile && test.maxPhase?.innocor?.series?.length) {
      const mSeries = test.maxPhase.innocor.series;
      const mTotal = mSeries.length;
      const gReadout = document.getElementById("tlMaxGuideReadout");
      let mDrag = null;

      const xToSeq2 = (svgEl, clientX) => {
        const rect = svgEl.getBoundingClientRect();
        const padL = Number(svgEl.dataset.padL), padR = Number(svgEl.dataset.padR), vbW = Number(svgEl.dataset.width);
        const relX = ((clientX - rect.left) / Math.max(1, rect.width)) * vbW;
        const clampedX = Math.max(padL, Math.min(vbW - padR, relX));
        const seq = Math.round(1 + ((clampedX - padL) / Math.max(1, vbW - padL - padR)) * (mTotal - 1));
        return { seq: Math.max(1, Math.min(mTotal, seq)), relX, inPlot: relX >= padL && relX <= vbW - padR };
      };

      tlMaxBox.addEventListener("pointerdown", (e) => {
        const svgEl = document.getElementById("innocorMaxTimelineSvg");
        if (!svgEl) return;
        const kind = e.target.dataset?.dragKind;
        if (!kind || kind === "bg") return;
        e.preventDefault();
        try { tlMaxBox.setPointerCapture(e.pointerId); } catch {}
        const { seq } = xToSeq2(svgEl, e.clientX);
        if (kind.startsWith("maxstep-")) {
          const st = test.maxPhase.steps.find((s) => s.id === e.target.dataset.stepId);
          if (!st) return;
          mDrag = { kind, step: st, startSeq: seq, origFrom: Number(st.fromRow) || seq, origTo: Number(st.toRow) || seq, moved: false };
        } else if (kind.startsWith("max-")) {
          mDrag = { kind, startSeq: seq, origFrom: Number(test.maxData?.fromRow) || seq, origTo: Number(test.maxData?.toRow) || seq, moved: false };
        }
      });

      tlMaxBox.addEventListener("pointermove", (e) => {
        const svgEl = document.getElementById("innocorMaxTimelineSvg");
        if (!svgEl) return;
        const { seq, relX, inPlot } = xToSeq2(svgEl, e.clientX);
        if (!mDrag) {
          const hl = document.getElementById("tlMaxHoverLine");
          if (hl) {
            hl.style.display = inPlot ? "block" : "none";
            if (inPlot) { hl.setAttribute("x1", relX.toFixed(1)); hl.setAttribute("x2", relX.toFixed(1)); }
          }
          if (inPlot && gReadout && mSeries[seq - 1]) {
            const pt = mSeries[seq - 1];
            gReadout.textContent = `Tid ${pt.mmss} (#${pt.seqRow}) · VO2: ${pt.vo2Lmin ? pt.vo2Lmin.toFixed(2) + " L/min" : "–"}${pt.hr ? " · Puls: " + Math.round(pt.hr) + " bpm" : ""}`;
          }
          return;
        }
        const delta = seq - mDrag.startSeq;
        if (delta !== 0) mDrag.moved = true;
        const winLen = Math.max(1, mDrag.origTo - mDrag.origFrom);
        let nf = mDrag.origFrom, nt = mDrag.origTo;
        if (mDrag.kind.endsWith("-move")) { nf = Math.max(1, Math.min(mTotal - winLen, mDrag.origFrom + delta)); nt = nf + winLen; }
        else if (mDrag.kind.endsWith("-left")) { nf = Math.max(1, Math.min(mDrag.origTo - 1, mDrag.origFrom + delta)); }
        else if (mDrag.kind.endsWith("-right")) { nt = Math.min(mTotal, Math.max(mDrag.origFrom + 1, mDrag.origTo + delta)); }

        const ex = extractStepAveragesFromInnocor(test.maxPhase.innocor, nf, nt);
        if (ex) {
          if (mDrag.kind.startsWith("maxstep-")) {
            Object.assign(mDrag.step, { fromRow: nf, toRow: nt, startTime: ex.fromMmSs, endTime: ex.toMmSs, vo2Lmin: ex.vo2Lmin, vco2Lmin: ex.vco2Lmin, veLmin: ex.veLmin, rf: ex.rf, rq: ex.rq, cvVo2Pct: ex.cvVo2Pct, hr: ex.hrAvg || mDrag.step.hr });
          } else {
            test.maxData = { ...test.maxData, fromRow: nf, toRow: nt, vo2Lmin: ex.vo2Lmin, vco2Lmin: ex.vco2Lmin, veLmin: ex.veLmin, rq: ex.rq, hr: ex.hrAvg || test.maxData?.hr || null };
          }
          tlMaxBox.innerHTML = svgInnocorTimeline(test.maxPhase.innocor, test.maxPhase.steps, test.maxData, {
            isPureMaxTest: true, modality: test.modality, svgId: "innocorMaxTimelineSvg", hoverLineId: "tlMaxHoverLine", stepKindPrefix: "maxstep"
          });
        }
      });

      tlMaxBox.addEventListener("pointerup", () => {
        if (mDrag?.moved) { mDrag = null; saveAndRender(); }
        mDrag = null;
      });
      tlMaxBox.addEventListener("pointercancel", () => { mDrag = null; });
    }
  }

  container.querySelectorAll(".pw-max, .pw-avg, .pw-dur, .pw-rpm, .pw-avg-rpm").forEach((inp) => {
    const isDurField = inp.classList.contains("pw-dur");
    const syncPwRow = (commit = false) => {
      if (!commit && isMidDecimalTyping(inp.value)) return;
      const i = Number(inp.dataset.pwi);
      if (!Array.isArray(test.peakPowerAttempts)) test.peakPowerAttempts = [{}, {}];
      if (!test.peakPowerAttempts[i]) test.peakPowerAttempts[i] = { label: `Sprint #${i + 1}`, durationSec: 6 };
      const att = test.peakPowerAttempts[i];
      const maxEl = container.querySelector(`.pw-max[data-pwi="${i}"]`);
      const avgEl = container.querySelector(`.pw-avg[data-pwi="${i}"]`);
      const durEl = container.querySelector(`.pw-dur[data-pwi="${i}"]`);
      const rpmEl = container.querySelector(`.pw-rpm[data-pwi="${i}"]`);
      const avgRpmEl = container.querySelector(`.pw-avg-rpm[data-pwi="${i}"]`);

      const nextDur = Math.max(1, numOrNull(durEl?.value) ?? 6);
      att.durationSec = nextDur;
      att.maxWatt = numOrNull(maxEl?.value);
      att.maxRpm = intOrNull(rpmEl?.value);

      if (isDurField && Array.isArray(att.srmBurst?.watts) && att.srmBurst.watts.length >= 2) {
        const winStats = computeBestRollingSprintWindow(att.srmBurst.watts, att.srmBurst.cads, att.srmBurst.dt || 0.5, nextDur);
        if (winStats) {
          att.avgWatt = winStats.avgWatt;
          att.avgRpm = winStats.avgRpm;
          if (avgEl) avgEl.value = winStats.avgWatt ?? "";
          if (avgRpmEl) avgRpmEl.value = winStats.avgRpm ?? "";
        }
      } else {
        att.avgWatt = numOrNull(avgEl?.value);
        att.avgRpm = intOrNull(avgRpmEl?.value);
      }

      const curW = numOrNull(document.getElementById("cmpWeight")?.value) ?? sm.weightKg;
      const avgWkgEl = container.querySelector(`.pw-avg-wkg-readout[data-pwi="${i}"]`);
      if (avgWkgEl) {
        avgWkgEl.textContent = (att.avgWatt && curW > 0) ? (att.avgWatt / curW).toFixed(2) : "–";
      }
      const wkgEl = container.querySelector(`.pw-wkg-readout[data-pwi="${i}"]`);
      if (wkgEl) {
        wkgEl.textContent = (att.maxWatt && curW > 0) ? (att.maxWatt / curW).toFixed(2) : "–";
      }

      if (commit) commitFieldAndRender();
      else queueQuietLiveSave();
    };
    inp.addEventListener("input", () => syncPwRow(false));
    inp.addEventListener("change", () => syncPwRow(true));
  });

  if (isCycling) {
    const parseMmSsToSecLocal = (s) => {
      if (!s) return null;
      const p = String(s).split(":").map(Number);
      if (p.some((x) => !Number.isFinite(x))) return null;
      return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + (p[1] || 0);
    };

    const populateAllOutFieldsFromAnalysis = (aoRes, rawPack) => {
      if (!aoRes) return false;
      const curMeasHr = numOrNull(test.sessionMetrics?.measuredMaxHr) || 0;
      if (aoRes.maxHr && aoRes.maxHr > curMeasHr) {
        test.sessionMetrics.measuredMaxHr = aoRes.maxHr;
      }

      const curWeight = numOrNull(test.sessionMetrics?.weightKg);

      if (isCombined) {
        ensureMaxPhaseOnTest(test);
        test.maxPhase.srmAllOut = aoRes;
        if (rawPack) test.maxPhase.srmRaw = rawPack;
        test.maxPhase.allOutWatt = aoRes.avgWatt;
        test.maxPhase.allOutWattCleared = false;
        test.maxPhase.allOutDurationSec = Math.round(aoRes.durationSec) || 300;

        const existingSteps = Array.isArray(test.maxPhase.steps) ? test.maxPhase.steps : [];
        const splitCount = Math.min(5, Math.max(aoRes.minuteSplits.length, existingSteps.length || 5));
        const mergedMinSteps = [];

        for (let idx = 0; idx < splitCount; idx++) {
          const sp = aoRes.minuteSplits[idx];
          const prev = existingSteps[idx];
          if (!sp && !prev) continue;
          if (!sp && prev && !prev.vo2Lmin && !prev.userEnteredIntensity) continue;

          const minW = sp ? sp.avgWatt : (prev?.userEnteredIntensity ? prev.intensity : null);
          const hasInnocorRow = Boolean(Number(prev?.fromRow) > 0 && Number(prev?.toRow) > 0);
          const nextHr = (hasInnocorRow && prev?.hr) ? prev.hr : (prev?.hr || sp?.avgHr || null);

          mergedMinSteps.push({
            id: prev?.id || `ms_${Date.now()}_${idx + 1}`,
            name: prev?.name || sp?.label || `Min ${idx}–${idx + 1}`,
            startTime: prev?.startTime || (isSeparateMaxFile || !hasInnocorSeries ? (sp?.startTimeStr || `${String(idx).padStart(2, "0")}:00`) : ""),
            endTime: prev?.endTime || (isSeparateMaxFile || !hasInnocorSeries ? (sp?.endTimeStr || `${String(idx + 1).padStart(2, "0")}:00`) : ""),
            intensity: minW,
            userEnteredIntensity: Boolean(minW !== null),
            intensityCleared: false,
            cadence: sp?.avgCadence ?? prev?.cadence ?? null,
            lactate: prev?.lactate ?? null,
            hr: nextHr,
            inclineOrWkg: curWeight && minW ? +(minW / curWeight).toFixed(2) : null,
            fromRow: prev?.fromRow ?? null,
            toRow: prev?.toRow ?? null,
            vo2Lmin: prev?.vo2Lmin ?? null,
            vco2Lmin: prev?.vco2Lmin ?? null,
            veLmin: prev?.veLmin ?? null,
            rf: prev?.rf ?? null,
            rq: prev?.rq ?? null,
            cvVo2Pct: prev?.cvVo2Pct ?? null
          });
        }
        if (mergedMinSteps.length) {
          test.maxPhase.steps = mergedMinSteps;
        }
      } else {
        test.srmAllOut = aoRes;
        if (rawPack) test.srmRaw = rawPack;
        if (!test.maxData) test.maxData = {};
        test.maxData.intensity = aoRes.avgWatt;
        test.maxData.userEnteredMaxInt = true;
        test.maxData.intensityCleared = false;

        const existingSteps = Array.isArray(test.steps) ? test.steps : [];
        const splitCount = Math.min(5, Math.max(aoRes.minuteSplits.length, existingSteps.length || 5));
        const mergedSteps = [];
        for (let idx = 0; idx < splitCount; idx++) {
          const sp = aoRes.minuteSplits[idx];
          const prev = existingSteps[idx];
          if (!sp && !prev) continue;
          if (!sp && prev && !prev.vo2Lmin && !prev.userEnteredIntensity) continue;

          const minW = sp ? sp.avgWatt : (prev?.userEnteredIntensity ? prev.intensity : null);
          const hasInnocorRow = Boolean(Number(prev?.fromRow) > 0 && Number(prev?.toRow) > 0);
          const nextHr = (hasInnocorRow && prev?.hr) ? prev.hr : (prev?.hr || sp?.avgHr || null);

          mergedSteps.push({
            id: prev?.id || `s_${Date.now()}_${idx + 1}`,
            name: prev?.name || sp?.label || `Min ${idx}–${idx + 1}`,
            startTime: prev?.startTime || (!hasInnocorSeries ? (sp?.startTimeStr || `${String(idx).padStart(2, "0")}:00`) : ""),
            endTime: prev?.endTime || (!hasInnocorSeries ? (sp?.endTimeStr || `${String(idx + 1).padStart(2, "0")}:00`) : ""),
            intensity: minW,
            userEnteredIntensity: Boolean(minW !== null),
            cadence: sp?.avgCadence ?? prev?.cadence ?? null,
            lactate: prev?.lactate ?? null,
            hr: nextHr,
            inclineOrWkg: curWeight && minW ? +(minW / curWeight).toFixed(2) : null,
            fromRow: prev?.fromRow ?? null,
            toRow: prev?.toRow ?? null,
            vo2Lmin: prev?.vo2Lmin ?? null,
            vco2Lmin: prev?.vco2Lmin ?? null,
            veLmin: prev?.veLmin ?? null,
            rf: prev?.rf ?? null,
            rq: prev?.rq ?? null,
            cvVo2Pct: prev?.cvVo2Pct ?? null
          });
        }
        if (mergedSteps.length) {
          test.steps = mergedSteps;
        }
      }
      return true;
    };

    const populatePeakSprintsFromAnalysis = (peakRes, rawPack) => {
      if (!peakRes || !peakRes.sprints?.length) return false;
      if (!Array.isArray(test.peakPowerAttempts) || test.peakPowerAttempts.length < 2) {
        test.peakPowerAttempts = [
          { label: "Sprint #1 (uden maske)", maxWatt: null, avgWatt: null, durationSec: 6, maxRpm: null, avgRpm: null },
          { label: "Sprint #2 (uden maske)", maxWatt: null, avgWatt: null, durationSec: 6, maxRpm: null, avgRpm: null }
        ];
      }
      const durs = [
        Number(test.peakPowerAttempts[0]?.durationSec) || 6,
        Number(test.peakPowerAttempts[1]?.durationSec) || 6
      ];

      if (peakRes.sprints.length >= 2) {
        peakRes.sprints.slice(0, 2).forEach((sp, idx) => {
          test.peakPowerAttempts[idx] = {
            ...test.peakPowerAttempts[idx],
            maxWatt: sp.maxWatt,
            avgWatt: sp.avgWatt,
            durationSec: durs[idx],
            maxRpm: sp.maxRpm,
            avgRpm: sp.avgRpm,
            srmBurst: sp.srmBurst
          };
        });
      } else {
        const sp = peakRes.sprints[0];
        const targetIdx = (test.peakPowerAttempts[0]?.maxWatt && !test.peakPowerAttempts[1]?.maxWatt) ? 1 : 0;
        const recalc = computeBestRollingSprintWindow(sp.srmBurst.watts, sp.srmBurst.cads, sp.srmBurst.dt, durs[targetIdx]);
        test.peakPowerAttempts[targetIdx] = {
          ...test.peakPowerAttempts[targetIdx],
          maxWatt: recalc.peakWatt,
          avgWatt: recalc.avgWatt,
          durationSec: durs[targetIdx],
          maxRpm: recalc.maxRpm,
          avgRpm: recalc.avgRpm,
          srmBurst: sp.srmBurst
        };
      }

      test.srmPeakSummary = peakRes.summary;
      if (rawPack) test.srmPeakRaw = rawPack;

      const curMeasHr = numOrNull(test.sessionMetrics?.measuredMaxHr) || 0;
      if (peakRes.summary?.maxHr && peakRes.summary.maxHr > curMeasHr) {
        test.sessionMetrics.measuredMaxHr = peakRes.summary.maxHr;
      }
      return true;
    };

    const applySrmAllOutParsed = (parsed) => {
      document.getElementById("rawInnocorModal")?.classList.add("hidden");
      if (!parsed?.ok) return alert(parsed?.error || "Kunne ikke læse SRM-filen.");
      flushVisibleMaxInputsToState();

      const rawPack = packCompactSrmRaw(parsed);

      // Whole-session Combined SRM file (contains BOTH 5-min All-Out AND Peak Sprints in one recording, like `_050626.txt`!):
      // Extract BOTH automatically in one go!
      if (parsed.detectedKind === "combined") {
        const aoRes = analyzeSrmAllOut(parsed);
        const durs = [
          Number(test.peakPowerAttempts?.[0]?.durationSec) || 6,
          Number(test.peakPowerAttempts?.[1]?.durationSec) || 6
        ];
        const peakRes = analyzeSrmPeakSprints(parsed, durs);
        if (aoRes) populateAllOutFieldsFromAnalysis(aoRes, rawPack);
        if (peakRes?.sprints?.length) populatePeakSprintsFromAnalysis(peakRes, rawPack);
        saveAndRender();
        return;
      }

      if (parsed.detectedKind === "peak" && parsed.rows.length > 10) {
        const proceed = confirm(
          `Denne SRM-fil ligner en ren Peak/Sprint-optagelse (peak ${parsed.peakWatt} W med hvilerul imellem).\n\n` +
          `Klik OK hvis du alligevel vil indlæse den på 5-min All-Out — eller klik Annullér for i stedet at overføre den til Del 3 (Peak Power)!`
        );
        if (!proceed) {
          applySrmPeakParsedList([parsed]);
          return;
        }
      }

      const aoRes = analyzeSrmAllOut(parsed);
      if (!aoRes) return alert("Kunne ikke beregne 5-min All-Out fra SRM-data.");
      populateAllOutFieldsFromAnalysis(aoRes, rawPack);
      saveAndRender();
    };

    const applySrmPeakParsedList = (parsedList) => {
      document.getElementById("rawInnocorModal")?.classList.add("hidden");
      const validParsed = (parsedList || []).filter((p) => p?.ok);
      if (!validParsed.length) {
        const firstErr = parsedList?.[0]?.error;
        return alert(firstErr || "Kunne ikke læse SRM Peak-data.");
      }

      flushVisibleMaxInputsToState();

      // Whole-session Combined SRM file dropped onto Del 3 Peak Power: extract Peak Sprints AND also populate 5-min All-Out if empty (or on Combined/PureMax)!
      if (validParsed.length === 1 && validParsed[0].detectedKind === "combined") {
        const p0 = validParsed[0];
        const rawPack = packCompactSrmRaw(p0);
        const durs = [
          Number(test.peakPowerAttempts?.[0]?.durationSec) || 6,
          Number(test.peakPowerAttempts?.[1]?.durationSec) || 6
        ];
        const peakRes = analyzeSrmPeakSprints(p0, durs);
        const aoRes = analyzeSrmAllOut(p0);
        if (peakRes?.sprints?.length) populatePeakSprintsFromAnalysis(peakRes, rawPack);
        if (aoRes && (isCombined || isPureMax)) {
          populateAllOutFieldsFromAnalysis(aoRes, rawPack);
        }
        saveAndRender();
        return;
      }

      if (validParsed.length === 1 && validParsed[0].detectedKind === "allout" && (isCombined || isPureMax)) {
        const move = confirm(
          `Denne SRM-fil ligner en kontinuerlig 5-min All-Out optagelse (${validParsed[0].totalDurationSec}s).\n\n` +
          `Klik OK for at indlæse den på 5-min All-Out i stedet — eller Annullér for at beholde den på Peak Power.`
        );
        if (move) {
          applySrmAllOutParsed(validParsed[0]);
          return;
        }
      }

      if (!Array.isArray(test.peakPowerAttempts) || test.peakPowerAttempts.length < 2) {
        test.peakPowerAttempts = [
          { label: "Sprint #1 (uden maske)", maxWatt: null, avgWatt: null, durationSec: 6, maxRpm: null, avgRpm: null },
          { label: "Sprint #2 (uden maske)", maxWatt: null, avgWatt: null, durationSec: 6, maxRpm: null, avgRpm: null }
        ];
      }

      const durs = [
        Number(test.peakPowerAttempts[0]?.durationSec) || 6,
        Number(test.peakPowerAttempts[1]?.durationSec) || 6
      ];

      if (validParsed.length >= 2) {
        let highestSrmHr = 0;
        const combinedRowsEncoded = [];
        let timeOffset = 0;
        validParsed.slice(0, 2).forEach((p, idx) => {
          const res = analyzeSrmPeakSprints(p, [durs[idx], durs[idx]]);
          if (res?.summary?.maxHr > highestSrmHr) highestSrmHr = res.summary.maxHr;
          const bestSp = res?.sprints?.sort((a, b) => b.maxWatt - a.maxWatt)?.[0];
          if (bestSp) {
            test.peakPowerAttempts[idx] = {
              ...test.peakPowerAttempts[idx],
              maxWatt: bestSp.maxWatt,
              avgWatt: bestSp.avgWatt,
              durationSec: durs[idx],
              maxRpm: bestSp.maxRpm,
              avgRpm: bestSp.avgRpm,
              srmBurst: bestSp.srmBurst
            };
          }
          const pk = packCompactSrmRaw(p, 750);
          if (pk?.rowsEncoded?.length) {
            for (const entry of pk.rowsEncoded) {
              const t = decodeSrmTupleEntry(entry);
              combinedRowsEncoded.push(encodeSrmTupleString(t[0] + timeOffset, t[1], t[2], t[3], t[4]));
            }
            timeOffset += (p.totalDurationSec || 0) + 10;
          }
        });
        const namesJoined = validParsed.slice(0, 2).map((p) => p.fileName).join(" + ");
        test.srmPeakSummary = {
          fileName: namesJoined,
          importedAt: new Date().toISOString(),
          sampleIntervalSec: validParsed[0].sampleIntervalSec || 0.5,
          detectedSprintsCount: 2,
          maxHr: highestSrmHr || null
        };
        test.srmPeakRaw = {
          fileName: namesJoined,
          dt: validParsed[0].sampleIntervalSec || 0.5,
          origCount: combinedRowsEncoded.length,
          totalDurationSec: timeOffset,
          hasHrColumn: highestSrmHr > 0,
          rowsEncoded: combinedRowsEncoded
        };
        const curMeasHr = numOrNull(test.sessionMetrics?.measuredMaxHr) || 0;
        if (highestSrmHr > curMeasHr) test.sessionMetrics.measuredMaxHr = highestSrmHr;
      } else {
        const rawPack = packCompactSrmRaw(validParsed[0]);
        const res = analyzeSrmPeakSprints(validParsed[0], durs);
        if (!res || !res.sprints.length) return alert("Ingen spurter fundet i SRM-filen.");
        populatePeakSprintsFromAnalysis(res, rawPack);
      }

      saveAndRender();
    };

    const resetSrmAllOutData = (clearExtractedWatts = true) => {
      if (isCombined && test.maxPhase) {
        delete test.maxPhase.srmAllOut;
        delete test.maxPhase.srmRaw;
        if (clearExtractedWatts) {
          test.maxPhase.allOutWatt = null;
          test.maxPhase.allOutWattCleared = true;
          for (const ms of test.maxPhase.steps || []) {
            ms.intensity = null;
            ms.userEnteredIntensity = false;
            ms.intensityCleared = true;
            ms.inclineOrWkg = null;
            ms.cadence = null;
          }
        }
      } else {
        delete test.srmAllOut;
        delete test.srmRaw;
        if (clearExtractedWatts) {
          if (test.maxData) {
            test.maxData.intensity = null;
            test.maxData.userEnteredMaxInt = false;
            test.maxData.intensityCleared = true;
          }
          for (const st of test.steps || []) {
            st.intensity = null;
            st.userEnteredIntensity = false;
            st.inclineOrWkg = null;
            st.cadence = null;
          }
        }
      }
      saveAndRender();
    };

    const resetSrmPeakData = (clearExtractedWatts = true) => {
      delete test.srmPeakSummary;
      delete test.srmPeakRaw;
      if (Array.isArray(test.peakPowerAttempts)) {
        for (const att of test.peakPowerAttempts) {
          if (!att) continue;
          delete att.srmBurst;
          if (clearExtractedWatts) {
            att.maxWatt = null;
            att.avgWatt = null;
            att.maxRpm = null;
            att.avgRpm = null;
          }
        }
      }
      saveAndRender();
    };

    const openSrmRawModalForSlot = (slot = "allout") => {
      if (!onOpenRawInnocor) return;
      const aoObj = isCombined ? test.maxPhase?.srmAllOut : test.srmAllOut;
      let rawPack = slot === "peak"
        ? (test.srmPeakRaw || test.maxPhase?.srmRaw || test.srmRaw)
        : (isCombined ? (test.maxPhase?.srmRaw || test.srmPeakRaw) : (test.srmRaw || test.srmPeakRaw));

      // Fallback synthesized rawPack if test was imported in v98/v99 before srmRaw was stored!
      if (!rawPack) {
        if (slot === "peak" && Array.isArray(test.peakPowerAttempts)) {
          const synthRows = [];
          let tOff = 0;
          for (const att of test.peakPowerAttempts) {
            const b = att?.srmBurst;
            if (b?.watts?.length) {
              const dt = b.dt || 0.5;
              b.watts.forEach((w, idx) => {
                synthRows.push(encodeSrmTupleString(tOff + idx * dt, w, 0, b.cads?.[idx] || 0, 0));
              });
              tOff += b.watts.length * dt + 15;
            }
          }
          if (synthRows.length) {
            rawPack = {
              fileName: test.srmPeakSummary?.fileName || "SRM Peak",
              dt: test.srmPeakSummary?.sampleIntervalSec || 0.5,
              origCount: synthRows.length,
              totalDurationSec: tOff,
              hasHrColumn: false,
              rowsEncoded: synthRows
            };
          }
        } else if (aoObj?.sparkWatts?.length) {
          const synthRows = aoObj.sparkWatts.map((w, idx) => encodeSrmTupleString(idx * 5, w, 0, aoObj.avgCadence || 0, 0));
          rawPack = {
            fileName: aoObj.fileName || "SRM All-Out",
            dt: 5,
            origCount: aoObj.sampleCount || synthRows.length,
            totalDurationSec: aoObj.durationSec || synthRows.length * 5,
            hasHrColumn: false,
            rowsEncoded: synthRows
          };
        }
      }
      if (!rawPack) return;

      const sprintTimes = (test.peakPowerAttempts || [])
        .map((a) => a?.srmBurst?.startTime)
        .filter(Boolean);

      onOpenRawInnocor({
        rawKind: "srm",
        srmRaw: rawPack,
        slotLabel: slot === "peak" ? "SRM Rådata — Peak Power / Sprint" : "SRM Rådata — 5 min All-Out",
        athleteName: prof.name || "udoever",
        testDate: test.date || "",
        testLabel: slot === "peak" ? `${test.label || "test"}-peak` : `${test.label || "test"}-allout`,
        allOutStartSec: parseMmSsToSecLocal(aoObj?.startTimeStr),
        allOutEndSec: parseMmSsToSecLocal(aoObj?.endTimeStr),
        sprintStartTimes: sprintTimes,
        clearValuesCheckboxLabel: slot === "peak"
          ? "Ryd samtidig de overførte Peak Watt-, Gns. Watt- og RPM-tal fra Sprint #1 & #2"
          : "Ryd samtidig de overførte SRM Watt- og RPM-tal fra 5 min All-Out",
        onTriggerFileReplace: () => document.getElementById(slot === "peak" ? "srmPeakFileInput" : "srmAllOutFileInput")?.click(),
        onOpenPasteReplace: () => openPasteSrmModal(slot),
        onResetRawData: (clearVals) => {
          if (slot === "peak") resetSrmPeakData(clearVals);
          else resetSrmAllOutData(clearVals);
        }
      });
    };

    const openPasteSrmModal = (targetMode = "allout") => {
      const modal = document.getElementById("pasteSrmModal");
      const titleEl = document.getElementById("pasteSrmModalTitle");
      const ta = document.getElementById("pasteSrmTextarea");
      const prevBox = document.getElementById("pasteSrmPreviewBox");
      const confirmBtn = document.getElementById("confirmPasteSrmBtn");
      const cancelBtn = document.getElementById("cancelPasteSrmBtn");
      const closeBtn = document.getElementById("closePasteSrmModalBtn");
      if (!modal || !ta) return;

      if (titleEl) {
        titleEl.textContent = targetMode === "peak"
          ? "⚡ Indsæt SRM-tekst (Peak Power eller samlet SRM-fil)"
          : "⚡ Indsæt SRM-tekst (5 min All-Out eller samlet SRM-fil)";
      }
      ta.value = "";
      if (prevBox) {
        prevBox.innerHTML = `<span class="help-text">Sæt SRM-data ind ovenfor (<code>Ctrl+V</code>) for straks at se beregnet Watt, Kadence (RPM) og evt. både All-Out + Sprints ved samlet fil.</span>`;
      }
      modal.classList.remove("hidden");
      setTimeout(() => ta.focus(), 35);

      const closeModal = () => modal.classList.add("hidden");
      if (closeBtn) closeBtn.onclick = closeModal;
      if (cancelBtn) cancelBtn.onclick = closeModal;

      const updatePreview = () => {
        const raw = ta.value || "";
        if (!raw.trim()) {
          if (prevBox) prevBox.innerHTML = `<span class="help-text">Sæt SRM-data ind ovenfor (<code>Ctrl+V</code>)...</span>`;
          return null;
        }
        const parsed = parseSrmText(raw, targetMode === "peak" ? "SRM Peak (udklipsholder)" : "SRM All-Out (udklipsholder)");
        if (!parsed.ok) {
          if (prevBox) prevBox.innerHTML = `<span style="color:#b91c1c;font-weight:700;">⚠️ ${esc(parsed.error)}</span>`;
          return null;
        }
        const d0 = Number(test.peakPowerAttempts?.[0]?.durationSec) || 6;
        const d1 = Number(test.peakPowerAttempts?.[1]?.durationSec) || 6;

        if (parsed.detectedKind === "combined") {
          const ao = analyzeSrmAllOut(parsed);
          const pk = analyzeSrmPeakSprints(parsed, [d0, d1]);
          if (prevBox) {
            prevBox.innerHTML = `
              <div style="color:#0f1d2d;">
                <strong>✅ Samlet SRM-session genkendt (${Math.round(parsed.totalDurationSec / 60)} min · ${parsed.sampleIntervalSec}s interval) — overfører både All-Out og Peak Sprints:</strong>
                <div class="mt-4 mono" style="font-size:12px;">
                  ${ao ? `<div>• <strong>5 min All-Out (${esc(ao.startTimeStr)}–${esc(ao.endTimeStr)}):</strong> Gns. <strong>${ao.avgWatt} W</strong> (Peak ${ao.peakWatt} W)${ao.avgCadence ? ` · ${ao.avgCadence} RPM` : ""}</div>
                  <div style="padding-left:12px;color:#475569;">Pacing: ${ao.minuteSplits.map((m) => `${m.label}: <strong>${m.avgWatt}W</strong>`).join(" · ")}</div>` : ""}
                  ${pk?.sprints?.length ? pk.sprints.map((sp, idx) => `<div class="mt-4">• <strong>Sprint #${idx + 1} (@${esc(sp.startTimeStr)}):</strong> Peak = <strong>${sp.maxWatt} W</strong> · Gns = <strong>${sp.avgWatt} W</strong>${sp.maxRpm ? ` · ${sp.maxRpm} RPM` : ""}</div>`).join("") : ""}
                  ${parsed.sampleIntervalSec > 1.0 && pk?.sprints?.length ? `<div class="mt-8" style="color:#9a3412;background:#fff7ed;border:1px solid #fdba74;border-radius:6px;padding:6px 8px;font-family:var(--font-sans);">⚠️ <strong>OBS (${String(parsed.sampleIntervalSec).replace(".", ",")}s opløsning):</strong> Måleinterval over 1 sek udjævner korte spurter kraftigt — optag helst Peak Sprint med <strong>0,5 sek</strong> opløsning på SRM for bedre sprintdata.</div>` : ""}
                </div>
              </div>`;
          }
        } else if (targetMode === "peak") {
          const res = analyzeSrmPeakSprints(parsed, [d0, d1]);
          if (prevBox && res) {
            prevBox.innerHTML = `
              <div style="color:#0f1d2d;">
                <strong>✅ Fandt ${res.sprints.length} spurt(er) (${parsed.sampleIntervalSec}s opløsning):</strong>
                <div class="mt-4 mono" style="font-size:12px;">
                  ${res.sprints.map((sp, idx) => `<div>• <strong>Sprint #${idx + 1}</strong> (@${esc(sp.startTimeStr)}): Peak = <strong>${sp.maxWatt} W</strong> · Bedste ${sp.durationSec}s gns = <strong>${sp.avgWatt} W</strong>${sp.maxRpm ? ` · Max <strong>${sp.maxRpm} RPM</strong> (${sp.durationSec}s: ${sp.avgRpm || "–"} RPM)` : ""}</div>`).join("")}
                  ${res.summary.maxHr ? `<div class="mt-4">❤️ Højeste puls i filen: <strong>${res.summary.maxHr} bpm</strong></div>` : ""}
                  ${parsed.sampleIntervalSec > 1.0 ? `<div class="mt-8" style="color:#9a3412;background:#fff7ed;border:1px solid #fdba74;border-radius:6px;padding:6px 8px;font-family:var(--font-sans);">⚠️ <strong>OBS (${String(parsed.sampleIntervalSec).replace(".", ",")}s opløsning):</strong> Måleinterval over 1 sek udjævner korte spurter kraftigt — optag helst Peak Sprint med <strong>0,5 sek</strong> opløsning på SRM for bedre sprintdata.</div>` : ""}
                </div>
              </div>`;
          }
        } else {
          const ao = analyzeSrmAllOut(parsed);
          if (prevBox && ao) {
            prevBox.innerHTML = `
              <div style="color:#0f1d2d;">
                <strong>✅ SRM All-Out klar (${ao.durationSec}s aktivt arbejde):</strong>
                <div class="mt-4 mono" style="font-size:12px;">
                  <div>• 5-min Gns. Effekt: <strong>${ao.avgWatt} W</strong> (Peak: ${ao.peakWatt} W)${ao.avgCadence ? ` · Kadence: <strong>${ao.avgCadence} RPM</strong> (max ${ao.maxCadence} RPM)` : ""}${ao.maxHr ? ` · Maxpuls: <strong>${ao.maxHr} bpm</strong>` : ""}</div>
                  <div class="mt-4">• Minut-pacing: ${ao.minuteSplits.map((m) => `${m.label}: <strong>${m.avgWatt}W</strong>${m.avgCadence ? ` (${m.avgCadence}rpm)` : ""}`).join(" · ")}</div>
                </div>
              </div>`;
          }
        }
        return parsed;
      };

      ta.oninput = updatePreview;
      if (confirmBtn) {
        confirmBtn.onclick = () => {
          const parsed = updatePreview();
          if (!parsed) return alert("Indsæt gyldige SRM-data i tekstfeltet først.");
          closeModal();
          if (targetMode === "peak") applySrmPeakParsedList([parsed]);
          else applySrmAllOutParsed(parsed);
        };
      }
    };

    document.getElementById("srmAllOutFileInput")?.addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      e.target.value = "";
      if (!f) return;
      try {
        const parsed = await parseSrmFile(f);
        applySrmAllOutParsed(parsed);
      } catch (err) {
        alert(err.message || "Kunne ikke læse SRM-filen.");
      }
    });

    const srmAoDrop = document.getElementById("srmAllOutDropZone");
    srmAoDrop?.addEventListener("dragover", (e) => { e.preventDefault(); srmAoDrop.style.borderColor = "#d97706"; });
    srmAoDrop?.addEventListener("dragleave", () => { srmAoDrop.style.borderColor = ""; });
    srmAoDrop?.addEventListener("drop", async (e) => {
      e.preventDefault();
      srmAoDrop.style.borderColor = "";
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      try {
        const parsed = await parseSrmFile(f);
        applySrmAllOutParsed(parsed);
      } catch (err) {
        alert(err.message || "Kunne ikke læse SRM-filen.");
      }
    });

    document.getElementById("openPasteSrmAllOutBtn")?.addEventListener("click", () => openPasteSrmModal("allout"));
    document.getElementById("viewRawSrmAllOutBtn")?.addEventListener("click", () => openSrmRawModalForSlot("allout"));

    document.getElementById("srmPeakFileInput")?.addEventListener("change", async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = "";
      if (!files.length) return;
      try {
        const parsedList = await Promise.all(files.map((f) => parseSrmFile(f)));
        applySrmPeakParsedList(parsedList);
      } catch (err) {
        alert(err.message || "Kunne ikke læse SRM Peak-filen.");
      }
    });

    const peakDrop = document.getElementById("peakWattDropZone");
    peakDrop?.addEventListener("dragover", (e) => { e.preventDefault(); peakDrop.style.borderColor = "#9333ea"; });
    peakDrop?.addEventListener("dragleave", () => { peakDrop.style.borderColor = ""; });
    peakDrop?.addEventListener("drop", async (e) => {
      e.preventDefault();
      peakDrop.style.borderColor = "";
      const files = Array.from(e.dataTransfer?.files || []);
      if (!files.length) return;
      try {
        const parsedList = await Promise.all(files.map((f) => parseSrmFile(f)));
        applySrmPeakParsedList(parsedList);
      } catch (err) {
        alert(err.message || "Kunne ikke læse SRM Peak-filen.");
      }
    });

    document.getElementById("openPasteSrmPeakBtn")?.addEventListener("click", () => openPasteSrmModal("peak"));
    document.getElementById("viewRawSrmPeakBtn")?.addEventListener("click", () => openSrmRawModalForSlot("peak"));
  }

  restorePendingFocus(container);
}

function numOrNull(v) { if (v === "" || v === null || v === undefined) return null; const n = Number(String(v).replace(",", ".")); return Number.isFinite(n) ? n : null; }
function intOrNull(v) { const n = numOrNull(v); return n !== null ? Math.round(n) : null; }
function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }
