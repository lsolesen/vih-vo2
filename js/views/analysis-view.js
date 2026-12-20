import { areTestsSameProtocolKind } from "../storage.js?v=175";
import { installGlobalFocusGuard, restorePendingFocus } from "../focus-guard.js?v=175";
// js/views/analysis-view.js — Tab 2: Visual curves, quick calculation table (NO 2/4 mM), manual LT1/LT2, supporting threshold graphs & protocol-aware diagnostics
import { analyzeTest, analyzeFatigueAndRecovery, toFiniteNum } from "../physiology.js?v=175";
import { svgLactateAndHrChart, svgHrAndVo2Chart, svgWassermanChart, svgFatChoAreaChart, svgVentilationRfChart, svgMaxTestMultiDevelopmentChart, svgHighResMaxGasChart, svgCyclingPowerProfileChart, buildCogganBenchmarkCardHtml, buildTaylorTrafficLightsHtml } from "../charts-svg.js?v=175";

let activeCombinedAnalysisSubTab = "submax";
let visualThresholdClickTarget = null; // null | "lt1" | "lt2"
import { buildAnomalyAlertsHtml, bindAnomalyAlertEvents } from "../anomaly-banner.js?v=175";

export function renderAnalysisPage({ athlete, test, onSave }) {
  installGlobalFocusGuard();
  const container = document.getElementById("analysisContent");
  if (!container) return;
  if (!test) { container.innerHTML = `<div class="card"><div class="card-body"><p class="help-text">Opret en test først for at se kurver og tærskelanalyse.</p></div></div>`; return; }

  const analysis = analyzeTest(test, athlete?.profile);
  const unit = test.modality === "cycling" ? "Watt" : "km/t";
  const steps = analysis.enrichedSteps || [];

  // Build intelligent graph & data analysis helper text
  const baselineTest = (athlete?.tests || []).find((t) => t.id === test.compareWithTestId && areTestsSameProtocolKind(t, test)) || [...(athlete?.tests || [])].reverse().find((t) => t.id !== test.id && areTestsSameProtocolKind(t, test)) || null;
  const fatigueReport = analyzeFatigueAndRecovery(test, analysis, baselineTest, athlete?.profile);
  const insights = buildGraphAndProtocolInsights(test, analysis, unit);

  const rerender = () => {
    onSave();
    renderAnalysisPage({ athlete, test, onSave });
  };

  if (analysis.isPureMaxTest) {
    renderPureMaxAnalysisPage(container, test, analysis, insights, fatigueReport, unit, rerender);
    return;
  }

  const isCycling = test.modality === "cycling";
  if (analysis.stoppedBeforeMax && activeCombinedAnalysisSubTab === "max") {
    activeCombinedAnalysisSubTab = "submax";
  }
  const combinedSubTabsBarHtml = analysis.isCombinedTest && !analysis.stoppedBeforeMax
    ? `
      <div class="analysis-subtabs-bar">
        <button type="button" class="analysis-subtab-btn ${activeCombinedAnalysisSubTab === "submax" ? "active" : ""}" data-csub="submax">
          <span>📈 1. Submax &amp; Tærskler (LT1 / LT2)</span>
        </button>
        <button type="button" class="analysis-subtab-btn ${activeCombinedAnalysisSubTab === "max" ? "active" : ""}" data-csub="max">
          <span>🔥 2. ${isCycling ? "5 min All-Out &amp; VO2max" : "Max-Rampe &amp; VO2max"}</span>
        </button>
        <button type="button" class="analysis-subtab-btn ${activeCombinedAnalysisSubTab === "profile" ? "active" : ""}" data-csub="profile">
          <span>⚡ 3. ${isCycling ? "Peak Power &amp; Samlet Effektprofil" : "Samlet Kapacitets- &amp; Løbeprofil"}</span>
        </button>
      </div>`
    : "";

  if (analysis.isCombinedTest && !analysis.stoppedBeforeMax && activeCombinedAnalysisSubTab === "max") {
    renderCombinedMaxSubTab(container, test, analysis, insights, fatigueReport, unit, combinedSubTabsBarHtml, rerender);
    return;
  }
  if (analysis.isCombinedTest && !analysis.stoppedBeforeMax && activeCombinedAnalysisSubTab === "profile") {
    renderCombinedProfileSubTab(container, athlete, test, analysis, insights, fatigueReport, unit, combinedSubTabsBarHtml, rerender);
    return;
  }

  const calcRowsHtml = analysis.calcTable.map((r) => `
    <tr style="${!r.available ? "opacity:0.55;" : ""}">
      <td><strong>${esc(r.label)}</strong></td>
      <td class="mono"><strong>${r.available && r.intensity !== null ? `${r.intensity.toFixed(1)} ${unit}` : (r.note || "–")}</strong></td>
      <td class="mono">${r.available && r.hr !== null ? `${Math.round(r.hr)} bpm` : "–"}</td>
      <td class="mono">${r.available && r.lactate !== null ? `${r.lactate.toFixed(1)} mM` : "–"}</td>
    </tr>
  `).join("");

  const lacNotice = analysis.dataDiagnostics?.lactateBaselineNotice;
  const lacNoticeHtml = lacNotice
    ? `<div class="lac-baseline-notice ${lacNotice.severity === "warn" ? "warn" : "info"}">
         <strong>${lacNotice.severity === "warn" ? "⚠️ " : "ℹ️ "}${esc(lacNotice.title)}:</strong> ${esc(lacNotice.detail)}
       </div>`
    : "";

  container.innerHTML = `
    ${buildAnalysisInvalidTestBarHtml(test)}
    ${combinedSubTabsBarHtml}
    ${buildAnomalyAlertsHtml(test, analysis)}
    ${buildTopAnalysisWarningsHtml(insights, analysis, fatigueReport)}
    <div class="analysis-top-grid mb-16">
      <!-- Left: Main Lactate & HR Curve with interactive visual LT1 & LT2 placement & dragging -->
      <div class="chart-card">
        <div class="chart-header" style="align-items:flex-start;gap:10px;flex-wrap:wrap;">
          <div>
            <h2 class="chart-title">Puls og laktat i løbet af testen</h2>
            <span id="ltVisualGuideHint" class="help-text">
              ${visualThresholdClickTarget === "lt1"
                ? `<strong style="color:#0284c7;">🎯 Klik på kurven herunder for at placere LT1</strong> (eller træk direkte i søjlen)`
                : visualThresholdClickTarget === "lt2"
                ? `<strong style="color:#d97706;">🎯 Klik på kurven herunder for at placere LT2</strong> (eller træk direkte i søjlen)`
                : `Træk direkte i <strong>LT1</strong> / <strong>LT2</strong> på grafen — eller vælg <em>Sæt på graf</em> til højre og klik på kurven.`}
            </span>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-left:auto;">
            <div class="lt-visual-pick-bar" role="group" aria-label="Placér tærskel visuelt på grafen">
              <button type="button" class="lt-vis-btn is-lt1 ${visualThresholdClickTarget === "lt1" ? "active" : ""}" data-vis-th="lt1" title="Klik her og derefter på grafen for at placere LT1">
                🎯 Sæt LT1 på graf
              </button>
              <button type="button" class="lt-vis-btn is-lt2 ${visualThresholdClickTarget === "lt2" ? "active" : ""}" data-vis-th="lt2" title="Klik her og derefter på grafen for at placere LT2">
                🎯 Sæt LT2 på graf
              </button>
            </div>
            <div class="chart-legend">
              <span class="legend-item"><span class="legend-swatch" style="background:#2563eb"></span>Laktat</span>
              <span class="legend-item"><span class="legend-swatch" style="background:#b91c1c"></span>Puls</span>
            </div>
          </div>
        </div>

        <div id="ltVisualChartWrap" class="lt-visual-chart-wrap">
          ${svgLactateAndHrChart(steps, unit, analysis.lt1, analysis.lt2, { width: 620, height: 295, interactive: true })}
        </div>

        <div class="coach-insight-box mt-12">
          <strong>Hjælp til tolkning af graferne:</strong>
          <ul style="margin:5px 0 0;padding-left:18px;">
            ${insights.graphBullets.map((b) => `<li>${b}</li>`).join("")}
          </ul>
        </div>
      </div>

      <!-- Right: Visual guidance + Quick Calculation Table + Direct Maxtest/ModDmax switch + LT1 & LT2 inputs -->
      <div class="card">
        <div class="card-header" style="flex-wrap:wrap;gap:8px;">
          <div>
            <h2 style="margin:0;">Fastlæggelse af LT1 &amp; LT2</h2>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${analysis.isCombinedTest ? `
              <span class="badge badge-neutral">${isCycling ? "Kombineret (Del 1: Submax)" : "Kombineret (Del 1: Submax trappe)"}</span>
            ` : `
              <div class="maxtest-inline-switch" role="group" aria-label="Skift mellem Submax og Maxtest" title="Markér om trappetesten er Submax eller Maxtest">
                <button type="button" class="maxtest-sw-btn ${!test.isMaxTest ? "active" : ""}" data-set-max="0">Submax</button>
                <button type="button" class="maxtest-sw-btn ${test.isMaxTest ? "active is-max" : ""}" data-set-max="1">Maxtest</button>
              </div>
            `}
            ${analysis.isPlannedMaxTest && !analysis.isPureMaxTest ? `
              <label class="stopped-before-max-pill is-compact ${test.stoppedBeforeMax ? "is-active" : ""}" title="Beholder testtypen til sammenligning af alt før stoppet — men udregner hverken VO2peak, kondital eller ModDmax">
                <input type="checkbox" id="avStoppedBeforeMax" ${test.stoppedBeforeMax ? "checked" : ""} />
                <span>⏹ Stoppet før max – udregn ikke kondital</span>
              </label>
            ` : ""}
            <label class="invalid-test-toggle-pill ${test.isInvalidTest ? "is-active" : ""}" title="Markér hele testen som dårlig/ugyldig — fjerner fejlmeldinger og udelader testen fra al statistik, Tværanalyse og Outliers">
              <input type="checkbox" class="js-av-invalid-chk" ${test.isInvalidTest ? "checked" : ""} />
              <span>🚫 Dårlig test</span>
            </label>
          </div>
        </div>
        <div class="card-body">
          <div style="background:#f0f7fc;border-left:4px solid #0f5c8a;border-radius:6px;padding:9px 12px;margin-bottom:12px;font-size:12.3px;color:#0f1d2d;line-height:1.45;">
            Lav først en visuel vurdering af laktatkurven. <strong>LT1</strong> er første gang, der observeres en stigning på laktatkurven. <strong>LT2</strong> er et markant knæk på kurven. Du kan både <strong>klikke/trække på grafen</strong> og skrive tallet direkte nedenfor.
          </div>
          ${lacNoticeHtml}

          <table class="data-table mb-12">
            <thead>
              <tr>
                <th>Vejledende beregning</th>
                <th>Intensitet (${unit})</th>
                <th>Puls</th>
                <th>Laktat</th>
              </tr>
            </thead>
            <tbody>${calcRowsHtml}</tbody>
          </table>

          <div class="divider"></div>
          <div class="mb-8">
            <h3 style="font-size:13px;margin:0;">Fastsat LT1 &amp; LT2 (skriv ${unit} eller sæt på grafen)</h3>
          </div>

          <div class="grid-2col">
            <div class="lt-entry-box is-lt1-box">
              <div class="flex-between mb-8">
                <strong>LT1 (Aerob tærskel)</strong>
                <span class="badge ${analysis.lt1 ? "badge-success" : "badge-neutral"}">${esc(analysis.lt1?.source || "Ikke sat")}</span>
              </div>
              <div class="lt-entry-row">
                <div class="compact-field lt-int-field">
                  <label for="manLt1Int" class="unit-nowrap">Intensitet (${unit})</label>
                  <input id="manLt1Int" type="text" inputmode="decimal" class="compact-input" style="width:100%;font-size:14px;font-weight:700;" placeholder="${unit}" value="${test.manualLt1?.enabled && test.manualLt1?.intensity !== null && test.manualLt1?.intensity !== undefined ? test.manualLt1.intensity : ""}" />
                </div>
                <div class="lt-derived-metrics">
                  <div><span class="help-text">Puls:</span><br/><strong>${analysis.lt1?.hr ? `${Math.round(analysis.lt1.hr)} bpm` : "–"}</strong></div>
                  <div><span class="help-text">Laktat:</span><br/><strong>${analysis.lt1?.lactate !== null && analysis.lt1?.lactate !== undefined ? `${Number(analysis.lt1.lactate).toFixed(1)} mM` : "–"}</strong></div>
                  <div><span class="help-text">VO2:</span><br/><strong>${analysis.lt1?.vo2 ? `${analysis.lt1.vo2.toFixed(2)} L` : "–"}</strong></div>
                </div>
              </div>
              ${buildLtExtraMetaLineHtml(analysis.lt1, "lt1")}
            </div>

            <div class="lt-entry-box is-lt2-box">
              <div class="flex-between mb-8">
                <strong>LT2 (Anaerob tærskel)</strong>
                <span class="badge ${analysis.lt2 ? "badge-warning" : "badge-neutral"}">${esc(analysis.lt2?.source || "Ikke sat")}</span>
              </div>
              <div class="lt-entry-row">
                <div class="compact-field lt-int-field">
                  <label for="manLt2Int" class="unit-nowrap">Intensitet (${unit})</label>
                  <input id="manLt2Int" type="text" inputmode="decimal" class="compact-input" style="width:100%;font-size:14px;font-weight:700;" placeholder="${unit}" value="${test.manualLt2?.enabled && test.manualLt2?.intensity !== null && test.manualLt2?.intensity !== undefined ? test.manualLt2.intensity : ""}" />
                </div>
                <div class="lt-derived-metrics">
                  <div><span class="help-text">Puls:</span><br/><strong>${analysis.lt2?.hr ? `${Math.round(analysis.lt2.hr)} bpm` : "–"}</strong></div>
                  <div><span class="help-text">Laktat:</span><br/><strong>${analysis.lt2?.lactate !== null && analysis.lt2?.lactate !== undefined ? `${Number(analysis.lt2.lactate).toFixed(1)} mM` : "–"}</strong></div>
                  <div><span class="help-text">VO2:</span><br/><strong>${analysis.lt2?.vo2 ? `${analysis.lt2.vo2.toFixed(2)} L` : "–"}</strong></div>
                </div>
              </div>
              ${buildLtExtraMetaLineHtml(analysis.lt2, "lt2")}
            </div>
          </div>
          ${buildThresholdSanityBoxHtml(analysis.thresholdSanityCheck)}
        </div>
      </div>
    </div>

    <!-- Supporting Physiological Graphs to Confirm LT1 & LT2 (Wasserman, Fat/CHO, HR & VO2, Ventilation/Rf) -->
    <div class="grid-2col mb-16">
      <div class="chart-card">
        <div class="chart-header">
          <h3 class="chart-title">VT1 &amp; VT2 — Wasserman (VE/VO2, VE/VCO2 &amp; RQ)</h3>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:#2563eb"></span>VE/VO2</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#dc2626"></span>VE/VCO2</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#16a34a"></span>RQ</span>
          </div>
        </div>
        ${svgWassermanChart(steps, unit)}
      </div>

      <div class="chart-card">
        <div class="chart-header">
          <h3 class="chart-title">Distribution af fedt og kulhydrat (kcal/min)</h3>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:#2563eb"></span>Fedt (bund)</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#dc2626"></span>+ CHO (stablet total)</span>
          </div>
        </div>
        ${svgFatChoAreaChart(steps, unit)}
      </div>

      <div class="chart-card">
        <div class="chart-header">
          <h3 class="chart-title">Heart Rate &amp; VO2 uptake</h3>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:#b91c1c"></span>Puls (bpm)</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#2563eb"></span>VO2 (L/min)</span>
          </div>
        </div>
        ${svgHrAndVo2Chart(steps, unit, analysis.hrReg, analysis.vo2Reg)}
        <div class="coach-insight-box mt-8" style="font-size:11.8px;padding:8px 11px;">
          <strong>Lineær regression (forventet lineær sammenhæng):</strong>
          <ul style="margin:4px 0 0;padding-left:16px;">
            <li><strong>VO2:</strong> ${analysis.vo2Reg ? `R² = <strong>${analysis.vo2Reg.r2.toFixed(3)}</strong> · hældning <strong>${analysis.vo2Reg.slope.toFixed(2)} L/min pr. ${unit}</strong> (${analysis.vo2Reg.r2 >= 0.95 ? "flot lineær stigning som forventet" : (analysis.vo2Reg.r2 >= 0.90 ? "acceptabel lineær sammenhæng" : "afviger fra ren linje — tjek plateau eller trin-tider")})` : "ikke nok målepunkter"}</li>
            <li><strong>Puls:</strong> ${analysis.hrReg ? `R² = <strong>${analysis.hrReg.r2.toFixed(3)}</strong> · hældning <strong>${analysis.hrReg.slope.toFixed(1)} bpm pr. ${unit}</strong> (${analysis.hrReg.r2 >= 0.94 ? "flot lineær pulsrespons som forventet" : (analysis.hrReg.r2 >= 0.88 ? "moderat linearitet" : "afviger fra lineær stigning — tjek evt. pulsudfald eller drift")})` : "ikke nok målepunkter"}</li>
          </ul>
        </div>
      </div>

      <div class="chart-card">
        <div class="chart-header">
          <h3 class="chart-title">Ventilation (VE) &amp; Respirationsfrekvens (Rf)</h3>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:#b91c1c"></span>VE (L/min)</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#2563eb"></span>Rf (1/min)</span>
          </div>
        </div>
        ${svgVentilationRfChart(steps, unit)}
      </div>
    </div>

    <!-- Deep Single-Test Physiology & Race/Performance Profile -->
    ${buildDeepPhysiologyCardHtml(test, analysis, unit)}

    ${fatigueReport.hasSignals ? `
    <div class="card mb-16" style="border-color:${fatigueReport.hasWarnings ? "#f4b178" : "#bae6fd"};">
      <div class="card-header" style="background:${fatigueReport.hasWarnings ? "#fff9f2" : "#f0f7fc"};">
        <div>
          <h2>${fatigueReport.hasWarnings ? "Restitutions- &amp; Kontekstmarkører" : "Fysiologisk kontekst &amp; udviklingsnoter"} ${fatigueReport.baselineLabel ? `(sml. med ${esc(fatigueReport.baselineLabel)})` : ""}</h2>
          <p class="card-sub">${fatigueReport.hasWarnings ? "Tager højde for tidsafstand mellem tests, alder/vækst, vægtudvikling og substratskift." : "Neutrale kontekstnoter om vækst, kropssammensætning eller substratskift over længere tid (ikke træthedsadvarsler)."}</p>
        </div>
        <span class="badge ${fatigueReport.hasWarnings ? "badge-warning" : "badge-neutral"}">${fatigueReport.findings.length} ${fatigueReport.findings.length > 1 ? "noter" : "note"}</span>
      </div>
      <div class="card-body grid-2col">
        ${fatigueReport.findings.map((f) => {
          const isWarn = f.severity === "warning" || f.severity === "error";
          return `
          <div style="background:${isWarn ? "#fffdf9" : "#f8fbff"};border:1px solid ${isWarn ? "#f3d5b5" : "#cbd5e1"};border-left:4px solid ${isWarn ? "#d97706" : "#0284c7"};border-radius:8px;padding:10px 12px;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="badge ${isWarn ? "badge-warning" : "badge-neutral"}" style="font-size:10px;padding:1px 6px;">${esc(f.badge || (isWarn ? "Obs" : "Info"))}</span>
              <strong>${esc(f.title)}</strong>
            </div>
            <div class="help-text mt-4">${esc(f.detail)}</div>
          </div>`;
        }).join("")}
      </div>
    </div>
    ` : ""}

    ${analysis.isMaxStepTest && analysis.taylorCriteria ? `
      <div class="mb-16">
        ${buildTaylorTrafficLightsHtml(analysis.taylorCriteria, { compact: false, title: "Taylors & ACSM VO2max-kriterier (opnået max på trappetesten)" })}
      </div>
    ` : ""}

    <!-- Protocol-aware Data Quality & Steady-State / VO2max Criteria Checks right on this page -->
    <div class="card">
      <div class="card-header">
        <div>
          <h2>Data-analyse &amp; Kvalitetstjek (${analysis.stoppedBeforeMax ? "Stoppet før max — kun submax-trin vurderes" : (analysis.isMaxTest ? (test.protocolType === "vo2_max" ? "Maksimal Rampetest / All-Out" : "Trappetest til Max") : "Submax Trappetest")})</h2>
          <p class="card-sub">Automatisk kontrol af steady-state (CV% VO2), linearitet, dataplauibilitet og VO2max-kriterier.</p>
        </div>
      </div>
      <div class="card-body grid-2col">
        ${insights.checks.map((c) => `
          <div style="border:1px solid var(--border-color);border-radius:8px;padding:10px 12px;display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
            <div>
              <strong>${esc(c.title)}</strong>
              <div class="help-text mt-4">${esc(c.detail)}</div>
            </div>
            <span class="badge ${c.severity === "ok" ? "badge-success" : c.severity === "error" ? "badge-error" : "badge-warning"}">${c.badge}</span>
          </div>
        `).join("")}
      </div>
    </div>
  `;

  bindAnomalyAlertEvents(container, { test, analysis, onSaveAndRerender: rerender });
  bindInvalidTestToggleEvents(container, test, rerender);
  container.querySelectorAll(".analysis-subtab-btn").forEach((b) => b.addEventListener("click", () => { activeCombinedAnalysisSubTab = b.dataset.csub; rerender(); }));

  // Direct Submax vs Maxtest (ModDmax) switcher right inside Fastlæggelse af LT1 & LT2!
  container.querySelectorAll(".maxtest-sw-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const wantMax = btn.dataset.setMax === "1";
      if (Boolean(test.isMaxTest) === wantMax && !test.stoppedBeforeMax) return;
      test.isMaxTest = wantMax;
      if (!wantMax) {
        test.stoppedBeforeMax = false;
        test.protocolType = "submax_vo2";
        test.templateKey = isCycling ? "cycle_submax_step" : "run_submax_cutoff";
      } else {
        test.protocolType = "vo2_submax_to_max";
        test.templateKey = isCycling ? "cycle_step_to_max" : "run_submax_to_max";
      }
      rerender();
    });
  });

  document.getElementById("avStoppedBeforeMax")?.addEventListener("change", (e) => {
    test.stoppedBeforeMax = Boolean(e.target.checked);
    rerender();
  });

  document.getElementById("swapLt1Lt2QuickBtn")?.addEventListener("click", () => {
    const v1 = test.manualLt1?.intensity;
    const v2 = test.manualLt2?.intensity;
    if (v1 !== undefined && v2 !== undefined) {
      test.manualLt1 = { ...(test.manualLt1 || {}), enabled: true, intensity: v2, methodLabel: "Byttet om" };
      test.manualLt2 = { ...(test.manualLt2 || {}), enabled: true, intensity: v1, methodLabel: "Byttet om" };
      rerender();
    }
  });

  // Toggle visual click-to-place LT1 / LT2 buttons
  container.querySelectorAll(".lt-vis-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.visTh;
      visualThresholdClickTarget = visualThresholdClickTarget === target ? null : target;
      rerender();
    });
  });

  // Interactive Drag & Click-to-Place LT1 / LT2 directly on the Lactate & HR SVG Chart!
  (() => {
    const wrap = document.getElementById("ltVisualChartWrap");
    if (!wrap) return;

    const roundIntensityForModality = (rawVal) => {
      return isCycling ? Math.round(rawVal) : +(Math.round(rawVal * 10) / 10).toFixed(1);
    };

    const clientXToIntensity = (svgEl, clientX) => {
      const rect = svgEl.getBoundingClientRect();
      const padL = Number(svgEl.dataset.padL);
      const padR = Number(svgEl.dataset.padR);
      const vbW = Number(svgEl.dataset.width);
      const minX = Number(svgEl.dataset.minX);
      const maxX = Number(svgEl.dataset.maxX);
      const spanX = (maxX - minX) || 1;
      const relX = ((clientX - rect.left) / Math.max(1, rect.width)) * vbW;
      const pw = Math.max(1, vbW - padL - padR);
      const clampedX = Math.max(padL, Math.min(vbW - padR, relX));
      const val = minX + ((clampedX - padL) / pw) * spanX;
      return {
        intensity: roundIntensityForModality(val),
        relX,
        inPlot: relX >= padL - 6 && relX <= vbW - padR + 6
      };
    };

    const applyThresholdIntensity = (which, val, label = "Sat på graf") => {
      if (which === "lt1") {
        test.manualLt1 = { enabled: true, intensity: val, methodLabel: label, hr: null, lactate: null };
      } else {
        test.manualLt2 = { enabled: true, intensity: val, methodLabel: label, hr: null, lactate: null };
      }
    };

    let dragTh = null; // null | { which: 'lt1' | 'lt2', moved: false }

    wrap.addEventListener("pointerdown", (e) => {
      const svgEl = document.getElementById("lactateHrInteractiveSvg");
      if (!svgEl) return;
      const dragKey = e.target?.dataset?.thDrag;
      const { intensity, inPlot } = clientXToIntensity(svgEl, e.clientX);

      if (dragKey === "lt1" || dragKey === "lt2") {
        e.preventDefault();
        try { wrap.setPointerCapture(e.pointerId); } catch {}
        dragTh = { which: dragKey, pointerId: e.pointerId, moved: false };
        return;
      }

      if (!inPlot) return;

      // Direct click on graph background:
      // 1) If user toggled "🎯 Sæt LT1 på graf" or "🎯 Sæt LT2 på graf", place that threshold!
      // 2) Otherwise, if LT1 isn't set yet, place LT1; else if LT2 isn't set yet, place LT2!
      let targetWhich = visualThresholdClickTarget;
      if (!targetWhich) {
        if (!test.manualLt1?.enabled) targetWhich = "lt1";
        else if (!test.manualLt2?.enabled) targetWhich = "lt2";
      }

      if (targetWhich) {
        e.preventDefault();
        applyThresholdIntensity(targetWhich, intensity, "Sat på graf");
        // Auto-advance convenience: after placing LT1 via button, if LT2 is still unset, offer LT2 next, otherwise exit placement mode
        if (visualThresholdClickTarget === "lt1" && !test.manualLt2?.enabled) {
          visualThresholdClickTarget = "lt2";
        } else {
          visualThresholdClickTarget = null;
        }
        rerender();
      }
    });

    wrap.addEventListener("pointermove", (e) => {
      const svgEl = document.getElementById("lactateHrInteractiveSvg");
      if (!svgEl) return;
      const { intensity, relX, inPlot } = clientXToIntensity(svgEl, e.clientX);

      if (!dragTh) {
        const hl = document.getElementById("ltChartHoverLine");
        if (hl) {
          if (inPlot && (visualThresholdClickTarget || !test.manualLt1?.enabled || !test.manualLt2?.enabled)) {
            hl.setAttribute("x1", relX.toFixed(1));
            hl.setAttribute("x2", relX.toFixed(1));
            hl.style.display = "block";
          } else {
            hl.style.display = "none";
          }
        }
        return;
      }

      dragTh.moved = true;
      applyThresholdIntensity(dragTh.which, intensity, "Sat på graf");
      const inp = document.getElementById(dragTh.which === "lt1" ? "manLt1Int" : "manLt2Int");
      if (inp) inp.value = String(intensity);
      const liveLt1 = dragTh.which === "lt1" ? { intensity } : analysis.lt1;
      const liveLt2 = dragTh.which === "lt2" ? { intensity } : analysis.lt2;
      wrap.innerHTML = svgLactateAndHrChart(steps, unit, liveLt1, liveLt2, { width: 620, height: 295, interactive: true });
    });

    const endDrag = () => {
      if (!dragTh) return;
      const wasMoved = dragTh.moved;
      dragTh = null;
      if (wasMoved) {
        visualThresholdClickTarget = null;
        rerender();
      }
    };
    wrap.addEventListener("pointerup", endDrag);
    wrap.addEventListener("pointercancel", () => { dragTh = null; });
    wrap.addEventListener("pointerleave", () => {
      if (!dragTh) {
        const hl = document.getElementById("ltChartHoverLine");
        if (hl) hl.style.display = "none";
      }
    });
  })();

  document.getElementById("manLt1Int")?.addEventListener("change", (e) => {
    const i = numOrNull(e.target.value);
    const valid = i !== null && i > 0;
    test.manualLt1 = { enabled: valid, intensity: valid ? i : null, methodLabel: "Manuelt sat", hr: null, lactate: null };
    rerender();
  });

  document.getElementById("manLt2Int")?.addEventListener("change", (e) => {
    const i = numOrNull(e.target.value);
    const valid = i !== null && i > 0;
    test.manualLt2 = { enabled: valid, intensity: valid ? i : null, methodLabel: "Manuelt sat", hr: null, lactate: null };
    rerender();
  });

  restorePendingFocus(container);
}

function bindInvalidTestToggleEvents(container, test, rerender) {
  container.querySelectorAll(".js-av-invalid-chk").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      test.isInvalidTest = Boolean(e.target.checked);
      if (rerender) rerender();
    });
  });
  container.querySelectorAll(".js-av-toggle-invalid-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      test.isInvalidTest = false;
      if (rerender) rerender();
    });
  });
}

function buildLtExtraMetaLineHtml(th, kind = "lt1") {
  if (!th) return "";
  const chips = [];
  if (th.deltaBsln !== null && th.deltaBsln !== undefined) {
    const warnDelta = (kind === "lt2" && th.deltaBsln >= 3.0) || (kind === "lt1" && th.deltaBsln >= 1.15);
    chips.push(`<span class="lt-sub-pill ${warnDelta ? "is-warn" : ""}">Bsln ${th.deltaBsln >= 0 ? "+" : ""}${th.deltaBsln.toFixed(1)} mM</span>`);
  }
  if (th.pctMaxHr) {
    const warnHr = (kind === "lt2" && th.pctMaxHr >= 94) || (kind === "lt1" && th.pctMaxHr >= 88);
    chips.push(`<span class="lt-sub-pill ${warnHr ? "is-warn" : ""}">${th.pctMaxHr}% HRmax</span>`);
  }
  if (typeof th.rq === "number") {
    const warnRq = (kind === "lt2" && th.rq >= 1.03) || (kind === "lt1" && th.rq >= 0.96);
    chips.push(`<span class="lt-sub-pill ${warnRq ? "is-warn" : ""}">RQ ${th.rq.toFixed(2)}</span>`);
  }
  if (!chips.length) return "";
  return `<div class="lt-extra-meta-row">${chips.join("")}</div>`;
}

function buildThresholdSanityBoxHtml(sc) {
  if (!sc) return "";
  if (sc.overall === "ok") {
    return `
      <div class="lt-sanity-strip is-ok mt-10">
        <span>✅ <strong>${esc(sc.okSummary)}</strong></span>
      </div>`;
  }
  const isErr = sc.overall === "error";
  return `
    <div class="lt-sanity-strip ${isErr ? "is-error" : "is-warn"} mt-10">
      <div style="display:flex;flex-direction:column;gap:6px;flex:1;">
        ${sc.items.map((it) => `
          <div class="lt-sanity-item">
            <div class="flex-between" style="gap:8px;flex-wrap:wrap;">
              <strong>${it.level === "error" ? "🚨" : "💡"} ${esc(it.title)}</strong>
              ${it.canSwap ? `<button type="button" id="swapLt1Lt2QuickBtn" class="btn btn-primary btn-xs">⇄ Byt om på LT1 &amp; LT2</button>` : ""}
            </div>
            <div class="lt-sanity-detail">${esc(it.detail)}</div>
          </div>
        `).join("")}
      </div>
    </div>`;
}

function buildAnalysisInvalidTestBarHtml(test) {
  if (test?.isInvalidTest) {
    return `
      <div class="invalid-test-banner mb-12 no-print">
        <div>
          <strong>🚫 Markeret som dårlig / ugyldig test:</strong>
          <span>Udeladt fra al Tværanalyse, Udstyrsvurdering / Outliers, Sammenligning og fejlmeldinger.</span>
        </div>
        <button type="button" class="btn btn-secondary btn-xs js-av-toggle-invalid-btn">Gendan som gyldig test</button>
      </div>`;
  }
  return "";
}

function buildTopAnalysisWarningsHtml(insights, analysis, fatigueReport) {
  if (analysis?.isInvalidTest) return "";
  const items = [];

  for (const c of (insights?.checks || [])) {
    if (c.inTopBanner) continue; // Already shown in dedicated interactive top banner above
    if (c.severity === "error" || c.severity === "warning") {
      items.push({
        severity: c.severity,
        badge: c.badge,
        title: c.title,
        detail: c.detail
      });
    }
  }

  if (fatigueReport?.hasSignals && Array.isArray(fatigueReport.findings)) {
    for (const f of fatigueReport.findings) {
      if (f.severity !== "warning" && f.severity !== "error") continue;
      items.push({
        severity: f.severity,
        badge: f.badge || "Resttræthed",
        title: f.title,
        detail: f.detail
      });
    }
  }

  if (!items.length) return "";

  const hasErr = items.some((i) => i.severity === "error");
  return `
    <div class="analysis-top-warnings-box ${hasErr ? "has-error" : ""} mb-12 no-print" role="alert">
      <div class="analysis-top-warnings-head">
        <strong>⚠️ Øvrige kvalitets- &amp; analyseadvarsler (${items.length})</strong>
        <span class="help-text">Samlet overblik i toppen — ${analysis?.isPureMaxTest ? "tjek inden tolkning af VO2max og zoner" : "tjek inden tolkning af tærskler og zoner"}</span>
      </div>
      <div class="analysis-top-warnings-list">
        ${items.map((it) => `
          <div class="analysis-top-warn-item ${it.severity === "error" ? "is-error" : ""}">
            <span class="badge ${it.severity === "error" ? "badge-error" : "badge-warning"}" style="flex-shrink:0;">${esc(it.badge)}</span>
            <div style="font-size:12px;line-height:1.4;color:#0f1d2d;">
              <strong>${esc(it.title)}:</strong> <span style="color:#334155;">${esc(it.detail)}</span>
            </div>
          </div>`).join("")}
      </div>
    </div>`;
}

function buildGraphAndProtocolInsights(test, analysis, unit) {
  const graphBullets = [];
  const checks = [];
  const steps = analysis.enrichedSteps || [];

  // Smart Graph reading guidance (handles high starting intensity honestly & uses piecewise knee for VT2!)
  if (analysis.vt1Hint) {
    if (analysis.vt1Hint.startedAboveVt1) {
      const hrTxt = analysis.vt1Hint.startHr ? ` · puls ${Math.round(analysis.vt1Hint.startHr)}${analysis.vt1Hint.startHrPct ? ` (${Math.round(analysis.vt1Hint.startHrPct)}% af max)` : ""}` : "";
      const rqTxt = analysis.vt1Hint.startRq ? ` · RQ ${analysis.vt1Hint.startRq.toFixed(2)}` : "";
      graphBullets.push(`<strong>Wasserman VT1:</strong> Starthastigheden (<strong>${analysis.vt1Hint.startIntensity.toFixed(1)} ${unit}</strong>${hrTxt}${rqTxt}) ligger sandsynligvis allerede på eller over VT1, da <code>VE/VO2</code> stiger direkte fra første trin uden fladt bundplateau.`);
    } else {
      graphBullets.push(`<strong>Wasserman VT1:</strong> <code>VE/VO2</code> har lavpunkt/knæk omkring <strong>${analysis.vt1Hint.intensity.toFixed(1)} ${unit}</strong> (${analysis.vt1Hint.veVo2.toFixed(1)}), før VE/VCO2 for alvor stiger — støtter placering af LT1.`);
    }
  }
  if (analysis.vt2Hint) {
    const jumpTxt = analysis.vt2Hint.nextVeVco2 ? ` (hopper fra ${analysis.vt2Hint.veVco2.toFixed(1)} → ${analysis.vt2Hint.nextVeVco2.toFixed(1)})` : "";
    const hr2Txt = analysis.vt2Hint.hr ? ` ved ~${Math.round(analysis.vt2Hint.hr)} bpm` : "";
    graphBullets.push(`<strong>Wasserman VT2 (RCP):</strong> Tydeligt opadgående knæk i <code>VE/VCO2</code> ved <strong>${analysis.vt2Hint.intensity.toFixed(1)} ${unit}</strong>${hr2Txt}${jumpTxt}, hvor respiratorisk kompensation sætter ind omkring LT2.`);
  } else if ((analysis.enrichedSteps || []).some((s) => typeof s.metrics.veVco2 === "number")) {
    graphBullets.push(`<strong>Wasserman VT2 (RCP):</strong> <code>VE/VCO2</code> stiger jævnt uden et skarpt eksponentielt knækpunkt — brug laktatkurven og <code>VE/VO2</code>-krydsningen (hvor RQ ≈ 1,00) til at fastlægge LT2.`);
  }
  if (analysis.fatMaxStep) {
    const fmRate = analysis.fatMaxStep.fatGMin ?? analysis.fatMaxStep.metrics?.fatGMin;
    const fmInt = Number(analysis.fatMaxStep.intensity);
    if (typeof fmRate === "number" && Number.isFinite(fmRate) && Number.isFinite(fmInt)) {
      if (analysis.fatMaxStep.alreadyAboveAtStart) {
        graphBullets.push(`<strong>Substrat &amp; FatMax:</strong> Højeste målte fedtforbrænding ses på første trin (<strong>${fmInt.toFixed(1)} ${unit}</strong>: ${fmRate.toFixed(2)} g/min) og falder herfra — udøverens sande FatMax ligger sandsynligvis <em>under</em> starthastigheden.`);
      } else {
        graphBullets.push(`<strong>Substrat &amp; FatMax:</strong> Højeste målte fedtforbrænding ligger ved <strong>${fmInt.toFixed(1)} ${unit}</strong> (${fmRate.toFixed(2)} g/min). Fedtforbrændingen går mod 0, når RQ krydser 1,00.`);
      }
    }
  }
  if (analysis.lt1?.intensity && analysis.lt2?.intensity && analysis.peakIntensity) {
    const lt1PctVo2 = analysis.lt1.vo2 && analysis.vo2MaxLmin ? Math.round((analysis.lt1.vo2 / analysis.vo2MaxLmin) * 100) : null;
    const lt2PctVo2 = analysis.lt2.vo2 && analysis.vo2MaxLmin ? Math.round((analysis.lt2.vo2 / analysis.vo2MaxLmin) * 100) : null;
    if (lt1PctVo2 && lt2PctVo2) {
      graphBullets.push(`<strong>Fraktionel udnyttelse:</strong> LT1 ligger på <strong>${lt1PctVo2}%</strong> af VO2max (Couzens anbefaler ≥60% for stærk aerob base) og LT2 på <strong>${lt2PctVo2}%</strong> af VO2max.`);
    }
  }
  if (!graphBullets.length) {
    graphBullets.push("Indtast intensitet, laktat og/eller Innocor-data på trinnene for at få automatisk graf-fortolkning til LT1 og LT2.");
  }

  // 1. Steady-state check for step tests vs Ramp checks
  if (test.protocolType !== "vo2_max") {
    const cvSteps = steps.filter((s) => typeof s.metrics.cvVo2Pct === "number");
    if (cvSteps.length > 0) {
      const unstable = cvSteps.filter((s) => s.metrics.cvVo2Pct > 5.0);
      checks.push({
        severity: unstable.length === 0 ? "ok" : "warning",
        badge: unstable.length === 0 ? "Steady State OK" : `${unstable.length} trin > 5% CV`,
        title: "Steady-state tjek på trin (CV% VO2 < 5%)",
        detail: unstable.length === 0
          ? `Alle ${cvSteps.length} Innocor-trin har CV% ≤ 5% i sidste minut — god steady-state kvalitet.`
          : `Trin med høj variation: ${unstable.map((u) => `${u.name} (${u.metrics.cvVo2Pct.toFixed(1)}%)`).join(", ")}. Tjek om tidsintervallet rammer opstart eller pause.`
      });
    } else {
      checks.push({
        severity: "warning",
        badge: "Mangler rækker",
        title: "Steady-state CV% ikke beregnet",
        detail: "Upload Innocor CSV på Data-fanen for at tjekke om hvert trin opnår steady state (<5% variation i sidste minut)."
      });
    }
  }

  // 2. Step-test linearity vs. Pure Max-Ramp gradual build-up checks
  if (!analysis.isPureMaxTest) {
    if (analysis.vo2Reg) {
      checks.push({
        severity: analysis.vo2Reg.r2 >= 0.93 ? "ok" : "warning",
        badge: `R² = ${analysis.vo2Reg.r2.toFixed(3)}`,
        title: "VO2 vs. intensitet linearitet",
        detail: analysis.vo2Reg.r2 >= 0.93
          ? `Flot lineær sammenhæng (hældning ${analysis.vo2Reg.slope.toFixed(2)} L/min pr. ${unit}). Afvigelse i toppen kan skyldes VO2-plateau.`
          : `Lavere R² (${analysis.vo2Reg.r2.toFixed(3)}). Tjek om trinnene var lange nok til steady-state eller om masken lækkede.`
      });
    }
    if (analysis.hrReg) {
      checks.push({
        severity: analysis.hrReg.r2 >= 0.92 ? "ok" : "warning",
        badge: `R² = ${analysis.hrReg.r2.toFixed(3)}`,
        title: "Puls vs. intensitet linearitet",
        detail: `Lineær stigning på ${analysis.hrReg.slope.toFixed(1)} bpm pr. ${unit}.`
      });
    }
  } else if (test.modality === "running") {
    // Dedicated Running Max-Ramp check: verify gradual aerobic build-up duration & mid-ramp continuity (no steady-state required!)
    const rawS = Array.isArray(test.innocor?.series) ? test.innocor.series : [];
    const stages = analysis.maxRampAnalysis?.stages || [];
    let activeDurSec = null;
    if (rawS.length >= 4) {
      const peakVo2 = rawS.reduce((m, r) => Math.max(m, Number(r.vo2Lmin) || 0), 0);
      const activePts = rawS.filter((r) => (Number(r.vo2Lmin) || 0) >= Math.max(1.0, peakVo2 * 0.30));
      if (activePts.length >= 2) {
        const s0 = Number(activePts[0].sec);
        const s1 = Number(activePts[activePts.length - 1].sec);
        if (Number.isFinite(s0) && Number.isFinite(s1) && s1 >= s0) {
          activeDurSec = (s1 - s0) + 10;
        }
      }
    }
    if (activeDurSec === null && stages.length >= 2) {
      activeDurSec = stages.length * 60;
    }

    if (activeDurSec !== null && activeDurSec > 0 && activeDurSec < 240) {
      const minsTxt = (activeDurSec / 60).toFixed(1).replace(".", ",");
      checks.push({
        severity: "warning",
        badge: `${minsTxt} min rampe`,
        title: "Meget kort rampetid (< 4 min)",
        detail: `Aktiv arbejdstid er ca. ${minsTxt} min (ideelt 6–12 min på en max-rampe). En for stejl/hurtig start kan give lokal muskulær udmattelse, før kredsløbet når sand VO2max — kontrollér Taylors kriterier nedenfor.`
      });
    } else if (activeDurSec !== null && activeDurSec > 900) {
      const minsTxt = (activeDurSec / 60).toFixed(1).replace(".", ",");
      checks.push({
        severity: "warning",
        badge: `${minsTxt} min rampe`,
        title: "Lang rampetid (> 15 min)",
        detail: `Aktiv arbejdstid er ca. ${minsTxt} min (ideelt 6–12 min for en dedikeret VO2max-rampe). Overvej en lidt højere starthastighed næste gang.`
      });
    }

    // Check for unexpected mid-ramp VO2 drop (> 350 mL/min BEFORE the final stage, which can indicate mask leak or brief stop)
    const vo2Stages = stages.filter((st) => typeof st.vo2Lmin === "number" && st.vo2Lmin > 0);
    for (let i = 1; i < vo2Stages.length - 1; i++) {
      const dropMl = Math.round((vo2Stages[i].vo2Lmin - vo2Stages[i - 1].vo2Lmin) * 1000);
      if (dropMl <= -350) {
        checks.push({
          severity: "warning",
          badge: `${dropMl} mL dyk`,
          title: "Uventet VO2-dyk midt i rampen",
          detail: `VO2 faldt med ${dropMl} mL/min fra ${vo2Stages[i - 1].name} til ${vo2Stages[i].name} midt under opbygningen — tjek råkurven for kortvarig maskelækage, host eller skift i åndedrætsmønster.`
        });
        break;
      }
    }
  }

  const diag = analysis.dataDiagnostics;

  // 3. Lactate curve monotonicity — distinguishes step 1→2 warm-up/start drop from mid/late-test sweat/measurement drops
  if (!analysis.isPureMaxTest) {
    const lacSteps = steps.filter((s) => toFiniteNum(s.lactate) !== null);
    if (lacSteps.length >= 2) {
      const l0 = toFiniteNum(lacSteps[0].lactate);
      const l1 = toFiniteNum(lacSteps[1].lactate);
      const hasInitialStepDrop = (l1 - l0) < -0.6;
      const laterDrops = [];
      for (let i = 2; i < lacSteps.length; i++) {
        const prevLac = toFiniteNum(lacSteps[i - 1].lactate);
        const curLac = toFiniteNum(lacSteps[i].lactate);
        if (curLac - prevLac < -0.6) {
          laterDrops.push(`${lacSteps[i - 1].intensity ?? lacSteps[i - 1].name} → ${lacSteps[i].intensity ?? lacSteps[i].name} ${unit} (${prevLac.toFixed(1)} → ${curLac.toFixed(1)} mM)`);
        }
      }

      if (laterDrops.length > 0) {
        checks.push({
          severity: "warning",
          badge: "Tjek måling",
          title: "Laktatmålingernes konsistens",
          detail: `Laktat falder med >0,6 mmol/L senere i testen (${laterDrops.join(", ")}) — tjek for sved i bloddråben, manglende aftørring eller fejlnotering.`
        });
      } else if (hasInitialStepDrop && diag?.lactateBaselineNotice?.status !== "elevated_initial_drop") {
        checks.push({
          severity: "warning",
          badge: "Opvarmning / 1. trin",
          title: "Markant laktatfald fra 1. til 2. trin",
          detail: `Laktat falder fra ${l0.toFixed(1)} til ${l1.toFixed(1)} mmol/L (${(l1 - l0).toFixed(1)} mM) fra 1. til 2. trin. Det skyldes ofte for kort eller manglende rolig opvarmning (eller for hård opvarmning lige inden start), men tjek også for sved i 1. bloddråbe eller fejlnotering.`
        });
      } else if (!hasInitialStepDrop) {
        checks.push({
          severity: "ok",
          badge: "Kurve OK",
          title: "Laktatmålingernes konsistens",
          detail: `${lacSteps.length} laktatmålinger forløber konsistent fra ${l0.toFixed(1)} til ${analysis.peakLactate?.toFixed(1)} mmol/L.`
        });
      }
    }
  }

  if (analysis.thresholdSanityCheck?.overall === "error") {
    for (const it of analysis.thresholdSanityCheck.items) {
      checks.unshift({
        severity: "error",
        badge: "LT1 / LT2 byttet",
        title: it.title,
        detail: it.detail
      });
    }
  }
  if (diag?.lactateBaselineNotice?.status === "missing_flat_start") {
    checks.unshift({
      severity: "warning",
      badge: "Mangler flad start",
      title: diag.lactateBaselineNotice.title,
      detail: diag.lactateBaselineNotice.detail
    });
  } else if (diag?.lactateBaselineNotice?.status === "elevated_initial_drop") {
    checks.unshift({
      severity: "warning",
      badge: "Opvarmning / 1. trin",
      title: diag.lactateBaselineNotice.title,
      detail: diag.lactateBaselineNotice.detail
    });
  } else if (diag?.lactateBaselineNotice?.status === "initial_dip_confirmed") {
    checks.push({
      severity: "ok",
      badge: "Bundniveau OK",
      title: diag.lactateBaselineNotice.title,
      detail: diag.lactateBaselineNotice.detail
    });
  }
  if (diag?.hrAnomaly?.hasAnomaly) {
    checks.unshift({
      severity: "error",
      badge: "Puls-fejl",
      title: diag.hrAnomaly.title,
      detail: diag.hrAnomaly.summary,
      inTopBanner: true
    });
  }
  if (diag?.rqAnomaly?.hasAnomaly) {
    checks.unshift({
      severity: diag.rqAnomaly.severity === "error" ? "error" : "warning",
      badge: "Tjek RQ",
      title: diag.rqAnomaly.title,
      detail: diag.rqAnomaly.summary,
      inTopBanner: true
    });
  }
  if (diag?.calibrationAnomaly?.hasAnomaly) {
    checks.unshift({
      severity: diag.calibrationAnomaly.severity === "error" ? "error" : "warning",
      badge: "Kalibrering",
      title: diag.calibrationAnomaly.title,
      detail: diag.calibrationAnomaly.summary,
      inTopBanner: true
    });
  }

  return { graphBullets, checks };
}

function numOrNull(v) { if (v === "" || v === null || v === undefined) return null; const n = Number(String(v).replace(",", ".")); return Number.isFinite(n) ? n : null; }
function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }

function buildDeepPhysiologyCardHtml(test, analysis, unit) {
  const dp = analysis.deepPhysiology;
  if (!dp) return "";

  const cards = [];

  // 1) Submax cutoff status & scientifically gated vVO2max / Kondital extrapolation
  if (analysis.stoppedBeforeMax) {
    cards.push({
      title: "Stoppet før max — kondital beregnes ikke",
      val: "Kun submaksimale data bruges",
      detail: "VO2peak, kondital og ModDmax er slået fra, så et afbrudt max-forsøg ikke giver misvisende tal — men testprotokollen er bevaret, så laktat, puls, økonomi og LT1/LT2 før stoppet sammenlignes direkte med tilsvarende tests."
    });
  } else if (!analysis.isMaxTest) {
    const ext = analysis.submaxExtrapolation;
    if (ext?.isValid) {
      cards.push({
        title: `Ekstrapoleret vVO2max & Kondital (${ext.confidenceLabel})`,
        val: `${ext.extrapolatedVvo2Max.toFixed(1)} ${unit} · ~${ext.extrapolatedKondital.toFixed(1)} ml/kg/min`,
        detail: `${ext.note} ${dp.submaxCutoffReachedLt2 ? "✅ LT2 blev nået før cutoff." : ""}`
      });
    } else {
      cards.push({
        title: "vVO2max ekstrapoleres ikke (videnskabeligt kvalitetstjek)",
        val: "Kun målte zoner vises",
        detail: `${ext?.reason || "Opfylder ikke krav til lineær submax-ekstrapolation."} Oversigtsarket viser derfor kun de valide tærskler og zoner.`
      });
    }
  } else if (dp.rampInclineSummary) {
    // Running Ramp Incline Equivalence
    const ri = dp.rampInclineSummary;
    cards.push({
      title: "Rampetest — Ækvivalent Flad Fart (ACSM)",
      val: `${ri.eqFlatKmh.toFixed(1)} km/t fladt`,
      detail: `Slutbelastning ${ri.peakSpeedKmh.toFixed(1)} km/t @ ${ri.peakInclinePct.toFixed(1)}% hældning svarer metabolisk til ~${ri.eqFlatKmh.toFixed(1)} km/t på flad vej (ACSM-krav ~${ri.acsmPredKondital.toFixed(1)} ml/kg/min).`
    });
  }

  // 2) True Caloric Running Economy (kcal/kg/km)
  if (dp.caloricEconomy) {
    const ce = dp.caloricEconomy;
    cards.push({
      title: "Kalorisk Løbeøkonomi (uafhængig af RQ)",
      val: `${ce.meanKcalKgKm.toFixed(2)} kcal/kg/km`,
      detail: `Vurdering: ${ce.rating}. Modsat ml O2/kg/km påvirkes kcal/kg/km ikke kunstigt, når kroppen skifter fra fedt til kulhydrat${Math.abs(ce.driftPct) >= 2 ? ` (drift undervejs: ${ce.driftPct > 0 ? "+" : ""}${ce.driftPct.toFixed(1)}%)` : ""}.`
    });
  }

  // 3) O2-Pulse (Stroke Volume response)
  if (dp.o2PulseSummary) {
    cards.push({
      title: "O2-puls & Slagvolumen-respons",
      val: `${dp.o2PulseSummary.peakMlBeat.toFixed(1)} mL O2/slag`,
      detail: dp.o2PulseSummary.note
    });
  }

  // 4) Breathing Mechanics (Tidal Volume vs. Frequency)
  if (dp.breathingSummary) {
    cards.push({
      title: "Åndedrætsmønster (Dybde VT vs. Frekvens Rf)",
      val: `${dp.breathingSummary.peakVtL.toFixed(2)} L · ${Math.round(dp.breathingSummary.peakRf)} /min`,
      detail: dp.breathingSummary.note
    });
  }

  // 5) Threshold Gap (LT1 / LT2 ratio)
  if (dp.thresholdGapInfo) {
    cards.push({
      title: "Tærskelprofil (LT1 ift. LT2)",
      val: `LT1 = ${dp.thresholdGapInfo.ratioPct.toFixed(0)}% af LT2`,
      detail: dp.thresholdGapInfo.interpretation
    });
  }

  // 6) Soft physiological observation (NO flag): relatively high RQ at low submax lactate
  if (dp.submaxRqObservation) {
    const obs = dp.submaxRqObservation;
    cards.push({
      title: "Substratvalg · Relativt høj RQ ved lav laktat",
      val: `Gns. RQ ${obs.meanRq.toFixed(2)} (${obs.stepCount} trin ≤ 1,5 mM)`,
      detail: obs.note
    });
  }

  if (!cards.length && !dp.predictions) return "";

  const predHtml = dp.predictions
    ? `
      <div class="mt-12" style="background:#f0f7fc;border:1px solid #bcd8ec;border-radius:8px;padding:10px 12px;">
        <div class="flex-between mb-8">
          <strong style="color:#0f5c8a;">🏁 Estimeret Præstationsprofil (ud fra LT2, økonomi &amp; kapacitet)</strong>
          <span class="help-text">Forudsætter specifik distancetræning og friskhed på dagen</span>
        </div>
        <div class="grid-3col">
          ${dp.predictions.items.map((it) => `
            <div style="background:#fff;border:1px solid #d8e6f2;border-radius:6px;padding:8px 10px;">
              <div class="help-text" style="font-weight:700;">${esc(it.label)}</div>
              <div style="font-size:16px;font-weight:800;color:#0f1d2d;">${esc(it.time)}</div>
              <div class="help-text">${esc(it.pace)} · ${esc(it.speed)}</div>
            </div>`).join("")}
        </div>
      </div>`
    : "";

  return `
    <div class="card mb-16">
      <div class="card-header">
        <div>
          <h2>Udvidet Fysiologisk Profil &amp; Præstationsestimater</h2>
          <p class="card-sub">Dybdeanalyse af slagvolumen (O2-puls), åndedrætsmekanik, substrat-korrigeret økonomi, tærskelspænd og forventede tider/watt.</p>
        </div>
        ${test.equipment?.gasAnalyzer || test.equipment?.lactateMeter ? `
          <span class="badge badge-neutral">${esc(test.equipment?.gasAnalyzer || "Innocor")} · ${esc(test.equipment?.lactateMeter || "Lactate Pro 2")}${test.equipment?.tester ? ` · 👤 ${esc(test.equipment.tester)}` : ""}</span>
        ` : ""}
      </div>
      <div class="card-body">
        <div class="grid-2col">
          ${cards.map((c) => `
            <div style="border:1px solid var(--border-color);border-radius:8px;padding:10px 12px;background:#fafbfd;">
              <div class="flex-between">
                <strong style="font-size:12.5px;color:#334155;">${esc(c.title)}</strong>
                <span class="mono" style="font-weight:800;color:#0f5c8a;font-size:13.5px;">${esc(c.val)}</span>
              </div>
              <div class="help-text mt-4">${esc(c.detail)}</div>
            </div>
          `).join("")}
        </div>
        ${predHtml}
      </div>
    </div>
  `;
}

function renderPureMaxAnalysisPage(container, test, analysis, insights, fatigueReport, unit, rerender) {
  const mr = analysis.maxRampAnalysis || {};
  const rawCount = Array.isArray(test?.innocor?.series) ? test.innocor.series.length : 0;

  const stageRowsHtml = (mr.stages || []).map((st, i) => {
    const prev = i > 0 ? mr.stages[i - 1] : null;
    const dVo2 = prev && typeof st.vo2Lmin === "number" && typeof prev.vo2Lmin === "number"
      ? Math.round((st.vo2Lmin - prev.vo2Lmin) * 1000)
      : null;
    return `
      <tr>
        <td><strong>${esc(st.name)}</strong></td>
        <td class="mono">${esc(st.fullIntensityLabel)}</td>
        <td class="mono"><strong>${typeof st.vo2Lmin === "number" ? st.vo2Lmin.toFixed(2) + " L" : "–"}</strong></td>
        <td class="mono">${dVo2 !== null ? `${dVo2 >= 0 ? "+" : ""}${dVo2} mL` : "–"}</td>
        <td class="mono">${st.hr ? Math.round(st.hr) + " bpm" : "–"}</td>
        <td class="mono">${typeof st.rq === "number" ? st.rq.toFixed(2) : "–"}</td>
      </tr>`;
  }).join("");

  container.innerHTML = `
    ${buildAnalysisInvalidTestBarHtml(test)}
    ${buildAnomalyAlertsHtml(test, analysis)}
    ${buildTopAnalysisWarningsHtml(insights, analysis, fatigueReport)}
    <!-- TOP ROW ON PURE MAXTEST: High-Res VO2/VCO2/R continuous curve + Taylor Traffic-Light Lyskryds -->
    <div class="analysis-top-grid mb-16">
      <div class="chart-card">
        <div class="chart-header">
          <div>
            <h2 class="chart-title">Detaljeret VO2, VCO2 &amp; R-værdi forløb${rawCount ? ` (${rawCount} målepunkter)` : ""}</h2>
            <span class="help-text">Viser hele kurveforløbet, RER = 1,00 krydsning (VCO2 overhaler VO2) samt 30s MAX-vinduet.</span>
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <div class="chart-legend">
              <span class="legend-item"><span class="legend-swatch" style="background:#0f5c8a"></span>VO2 (L/min)</span>
              <span class="legend-item"><span class="legend-swatch" style="background:#0d9488"></span>VCO2 (L/min)</span>
              <span class="legend-item"><span class="legend-swatch" style="background:#d97706"></span>R-værdi (RER)</span>
            </div>
            <label class="invalid-test-toggle-pill ${test.isInvalidTest ? "is-active" : ""} no-print" title="Markér hele testen som dårlig/ugyldig — fjerner fejlmeldinger og udelader testen fra al statistik, Tværanalyse og Outliers">
              <input type="checkbox" class="js-av-invalid-chk" ${test.isInvalidTest ? "checked" : ""} />
              <span>🚫 Dårlig test</span>
            </label>
          </div>
        </div>
        ${svgHighResMaxGasChart(test, mr, { width: 640, height: 300 })}

        <div style="background:${mr.plateauStatus === "plateau" ? "#ecfdf5" : "#f8fafc"};border-left:4px solid ${mr.plateauStatus === "plateau" ? "#16a34a" : "#0f5c8a"};border-radius:6px;padding:9px 12px;margin-top:10px;font-size:12px;line-height:1.45;">
          <strong>${esc(mr.plateauTitle || "")}:</strong> ${esc(mr.plateauDetail || "")}
        </div>
      </div>

      <div>
        ${buildTaylorTrafficLightsHtml(analysis.taylorCriteria, { compact: false, title: "Taylors & ACSM Max-kriterier" })}

        <div class="card mt-12">
          <div class="card-header" style="padding:10px 14px;">
            <h3 style="font-size:13px;margin:0;">Trin-udvikling (${esc(mr.driverLabel || "")})</h3>
          </div>
          <div class="card-body" style="padding:10px 14px;">
            <div class="table-responsive" style="max-height:190px;">
              <table class="data-table">
                <thead>
                  <tr><th>Trin</th><th>Belastning</th><th>VO2</th><th>Δ VO2</th><th>Puls</th><th>RQ</th></tr>
                </thead>
                <tbody>${stageRowsHtml || `<tr><td colspan="6" class="help-text">Ingen trin registreret endnu.</td></tr>`}</tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>

    ${buildDeepPhysiologyCardHtml(test, analysis, unit)}

    <!-- Supporting Ramp Graphs (Stage progression + Smart-Axis Ventilatory Equivalents & VE/Rf) -->
    <div class="grid-3col mb-16">
      <div class="chart-card">
        <div class="chart-header">
          <h3 class="chart-title">Trin-gennemsnit vs. ACSM O2-krav</h3>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:#0f5c8a"></span>VO2</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#94a3b8"></span>Teor. krav</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#b91c1c"></span>Puls</span>
          </div>
        </div>
        ${svgMaxTestMultiDevelopmentChart(mr, { width: 520, height: 245 })}
      </div>

      <div class="chart-card">
        <div class="chart-header">
          <h3 class="chart-title">Ventilatoriske ækvivalenter (VE/VO2 &amp; VE/VCO2)</h3>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:#2563eb"></span>VE/VO2</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#dc2626"></span>VE/VCO2</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#16a34a"></span>RQ</span>
          </div>
        </div>
        ${svgWassermanChart(analysis.enrichedSteps || [], unit, { width: 520, height: 245 })}
      </div>

      <div class="chart-card">
        <div class="chart-header">
          <h3 class="chart-title">Ventilation (VE) &amp; Frekvens (Rf)</h3>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:#b91c1c"></span>VE (L/min)</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#2563eb"></span>Rf (1/min)</span>
          </div>
        </div>
        ${svgVentilationRfChart(analysis.enrichedSteps || [], unit, { width: 520, height: 245 })}
      </div>
    </div>
  `;

  if (rerender) {
    bindAnomalyAlertEvents(container, { test, analysis, onSaveAndRerender: rerender });
  bindInvalidTestToggleEvents(container, test, rerender);
  }
}


function bindCombinedSubTabClicks(container, rerender) {
  container.querySelectorAll(".analysis-subtab-btn").forEach((b) => {
    b.addEventListener("click", () => {
      activeCombinedAnalysisSubTab = b.dataset.csub;
      rerender();
    });
  });
}

function renderCombinedMaxSubTab(container, test, analysis, insights, fatigueReport, unit, subTabsBarHtml, rerender) {
  const isCycling = test.modality === "cycling";
  const mr = analysis.maxRampAnalysis || {};
  const rawCount = Array.isArray(analysis.maxPhaseSeries) ? analysis.maxPhaseSeries.length : 0;
  const ao = analysis.allOut5MinSummary;

  const stageRowsHtml = (mr.stages || []).map((st, i) => {
    const prev = i > 0 ? mr.stages[i - 1] : null;
    const dVo2 = prev && typeof st.vo2Lmin === "number" && typeof prev.vo2Lmin === "number"
      ? Math.round((st.vo2Lmin - prev.vo2Lmin) * 1000)
      : null;
    return `
      <tr>
        <td><strong>${esc(st.name)}</strong></td>
        <td class="mono">${esc(st.fullIntensityLabel)}</td>
        <td class="mono"><strong>${typeof st.vo2Lmin === "number" ? st.vo2Lmin.toFixed(2) + " L" : "–"}</strong></td>
        <td class="mono">${dVo2 !== null ? `${dVo2 >= 0 ? "+" : ""}${dVo2} mL` : "–"}</td>
        <td class="mono">${st.hr ? Math.round(st.hr) + " bpm" : "–"}</td>
        <td class="mono">${typeof st.rq === "number" ? st.rq.toFixed(2) : "–"}</td>
      </tr>`;
  }).join("");

  container.innerHTML = `
    ${buildAnalysisInvalidTestBarHtml(test)}
    ${subTabsBarHtml}
    ${buildAnomalyAlertsHtml(test, analysis)}
    ${buildTopAnalysisWarningsHtml(insights, analysis, fatigueReport)}

    <div class="max-detect-strip mb-12">
      <div class="max-kpi-mini">
        <span class="mk-lbl">Målt VO2max</span>
        <span class="mk-val">${analysis.vo2MaxLmin ? `${analysis.vo2MaxLmin.toFixed(2)} L/min` : "–"}</span>
        <span class="mk-sub">${analysis.useSeparateMaxFile ? "Fra separat Fil #2" : "Fra Max-del efter pause"}</span>
      </div>
      <div class="max-kpi-mini">
        <span class="mk-lbl">Kondital</span>
        <span class="mk-val" style="color:#0f5c8a;">${analysis.kondital ? `${analysis.kondital.toFixed(1)} ml/kg/min` : "–"}</span>
        <span class="mk-sub">Vægt: ${analysis.weightKg ? `${analysis.weightKg} kg` : "Ikke sat"}</span>
      </div>
      <div class="max-kpi-mini">
        <span class="mk-lbl">Maxpuls</span>
        <span class="mk-val" style="color:#b91c1c;">${Math.round(analysis.maxHr)} bpm</span>
        <span class="mk-sub">${esc(analysis.maxHrSource)}</span>
      </div>
      <div class="max-kpi-box">
        <span class="mk-lbl">Max O2-puls</span>
        <span class="mk-val">${analysis.maxO2Pulse ? `${analysis.maxO2Pulse.toFixed(1)} mL/slag` : "–"}</span>
      </div>
      ${isCycling ? `
        <div class="max-kpi-mini">
          <span class="mk-lbl">5 min All-Out (MAP)</span>
          <span class="mk-val" style="color:#b45309;">${ao?.avgWatt ? `${Math.round(ao.avgWatt)} W` : "–"}</span>
          <span class="mk-sub">${ao?.wKg ? `${ao.wKg.toFixed(2)} W/kg` : "Indtast på Data-fanen"}${ao?.avgCadence ? ` · ${Math.round(ao.avgCadence)} RPM` : ""}</span>
        </div>` : `
        <div class="max-kpi-mini">
          <span class="mk-lbl">Est. flad vVO2max</span>
          <span class="mk-val" style="color:#059669;">${analysis.estVvo2Max ? `${analysis.estVvo2Max.toFixed(1)} km/t` : "–"}</span>
          <span class="mk-sub">VO2max + flad økonomi</span>
        </div>`}
      <div class="max-kpi-mini">
        <span class="mk-lbl">Max R-værdi &amp; Laktat</span>
        <span class="mk-val">${analysis.peakRq ? analysis.peakRq.toFixed(2) : "–"}${analysis.peakLactate ? ` · ${analysis.peakLactate.toFixed(1)} mM` : ""}</span>
        <span class="mk-sub">VE: ${analysis.peakVe ? `${Math.round(analysis.peakVe)} L/min` : "–"}</span>
      </div>
    </div>

    <div class="analysis-top-grid mb-16">
      <div class="chart-card">
        <div class="chart-header">
          <div>
            <h2 class="chart-title">VO2, VCO2 &amp; R-værdi under ${isCycling ? "5 min All-Out" : "Max-Rampen"}${rawCount ? ` (${rawCount} målepunkter)` : ""}</h2>
            <span class="help-text">Zoomet ind på selve max-delen, inkl. RER = 1,00 krydsning og 30s MAX-vindue.</span>
          </div>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:#0f5c8a"></span>VO2 (L/min)</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#0d9488"></span>VCO2 (L/min)</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#d97706"></span>R-værdi</span>
          </div>
        </div>
        ${svgHighResMaxGasChart(test, mr, { width: 640, height: 295, seriesOverride: analysis.maxPhaseSeries, stageMarkersOverride: analysis.enrichedMaxSteps })}
        <div style="background:${mr.plateauStatus === "plateau" ? "#ecfdf5" : "#f8fafc"};border-left:4px solid ${mr.plateauStatus === "plateau" ? "#16a34a" : "#0f5c8a"};border-radius:6px;padding:9px 12px;margin-top:10px;font-size:12px;line-height:1.45;">
          <strong>${esc(mr.plateauTitle || "")}:</strong> ${esc(mr.plateauDetail || "")}
        </div>
      </div>

      <div>
        ${buildTaylorTrafficLightsHtml(analysis.taylorCriteria, { compact: false, title: "Taylors & ACSM VO2max-kriterier (Del 2 Max)" })}
        <div class="card mt-12">
          <div class="card-header" style="padding:10px 14px;">
            <h3 style="font-size:13px;margin:0;">Minut-udvikling i Max-delen (${esc(mr.driverLabel || "")})</h3>
          </div>
          <div class="card-body" style="padding:10px 14px;">
            <div class="table-responsive" style="max-height:200px;">
              <table class="data-table">
                <thead><tr><th>Minut</th><th>Belastning</th><th>VO2</th><th>Δ VO2</th><th>Puls</th><th>RQ</th></tr></thead>
                <tbody>${stageRowsHtml || `<tr><td colspan="6" class="help-text">Ingen minut-trin registreret i Del 2 endnu.</td></tr>`}</tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="grid-2col mb-16">
      <div class="chart-card">
        <div class="chart-header">
          <div>
            <h3 class="chart-title">Substratfordeling: Fedt &amp; Kulhydrat (CHO kcal/min)</h3>
            <span class="help-text">Viser energibidrag fra fedt og kulhydrat (CHO) på tværs af trin og intensitet.</span>
          </div>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:#2563eb"></span>Fedt</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#dc2626"></span>+ CHO</span>
          </div>
        </div>
        ${svgFatChoAreaChart(analysis.enrichedSteps || [], unit, { width: 540, height: 245 })}
      </div>
      <div class="chart-card">
        <div class="chart-header">
          <h3 class="chart-title">Minut-gennemsnit vs. teoretisk ACSM O2-krav</h3>
        </div>
        ${svgMaxTestMultiDevelopmentChart(mr, { width: 540, height: 245 })}
      </div>
    </div>
  `;

  bindCombinedSubTabClicks(container, rerender);
  bindAnomalyAlertEvents(container, { test, analysis, onSaveAndRerender: rerender });
  bindInvalidTestToggleEvents(container, test, rerender);
}

function calcAthleteAgeForProfile(prof, testDate) {
  if (!prof?.dob) return null;
  const dob = new Date(prof.dob);
  if (Number.isNaN(dob.getTime())) return null;
  const ref = testDate ? new Date(testDate) : new Date();
  const base = Number.isNaN(ref.getTime()) ? new Date() : ref;
  let age = base.getFullYear() - dob.getFullYear();
  const mDiff = base.getMonth() - dob.getMonth();
  if (mDiff < 0 || (mDiff === 0 && base.getDate() < dob.getDate())) age--;
  return age >= 5 && age <= 110 ? age : null;
}

function getCyclingWkgTierHint(wkg, isFemale, age) {
  if (typeof wkg !== "number" || !Number.isFinite(wkg) || wkg <= 0) return "";
  const youthAdj = typeof age === "number" && age >= 15 && age <= 17 ? 0.90 : 1.0;
  const cuts = isFemale
    ? [2.4 * youthAdj, 3.0 * youthAdj, 3.6 * youthAdj, 4.3 * youthAdj]
    : [2.8 * youthAdj, 3.5 * youthAdj, 4.2 * youthAdj, 5.0 * youthAdj];
  if (wkg < cuts[0]) return "Motionist / Basis";
  if (wkg < cuts[1]) return "Veltrænet klub";
  if (wkg < cuts[2]) return "Stærkt licensniveau";
  if (wkg < cuts[3]) return "Højt konkurrenceniveau";
  return "Elite / Topniveau";
}

function renderCombinedProfileSubTab(container, athlete, test, analysis, insights, fatigueReport, unit, subTabsBarHtml, rerender) {
  const isCycling = test.modality === "cycling";
  const pp = analysis.powerProfile;
  const ao = analysis.allOut5MinSummary;
  const prof = athlete?.profile || {};
  const isFemale = String(prof.sex || "").trim().toLowerCase().startsWith("k");
  const age = calcAthleteAgeForProfile(prof, test.date);
  const isYouth15To17 = typeof age === "number" && age >= 15 && age <= 17;

  const lt1PctVo2 = analysis.lt1?.vo2 && analysis.vo2MaxLmin ? Math.round((analysis.lt1.vo2 / analysis.vo2MaxLmin) * 100) : null;
  const lt2PctVo2 = analysis.lt2?.vo2 && analysis.vo2MaxLmin ? Math.round((analysis.lt2.vo2 / analysis.vo2MaxLmin) * 100) : null;
  const lt1PctHr = analysis.lt1?.hr && analysis.maxHr ? Math.round((analysis.lt1.hr / analysis.maxHr) * 100) : null;
  const lt2PctHr = analysis.lt2?.hr && analysis.maxHr ? Math.round((analysis.lt2.hr / analysis.maxHr) * 100) : null;

  const ftpTier = isCycling ? getCyclingWkgTierHint(pp?.lt2Wkg, isFemale, age) : "";
  const mapTier = isCycling ? getCyclingWkgTierHint(pp?.map5MinWkg ? pp.map5MinWkg * 0.80 : null, isFemale, age) : "";
  const refBasisTxt = isFemale
    ? (isYouth15To17 ? `Kvinde · ${age} år (15–17 år ungeskala)` : "Kvinde · Voksen/senior pejlemærke")
    : (isYouth15To17 ? `Mand · ${age} år (15–17 år ungeskala)` : "Mand · Voksen/senior pejlemærke");

  const cycWkgStripHtml = isCycling
    ? `
      <div class="grid-2col mb-12" style="gap:8px;">
        <div class="field-group-box" style="background:#fafbfd;">
          <div class="help-text" style="font-weight:800;text-transform:uppercase;">6s Sprint · Gns. &amp; Peak W/kg</div>
          <div style="font-size:16px;font-weight:900;color:#6b21a8;margin-top:2px;">
            ${pp?.bestAvgSprintWkg ? `${pp.bestAvgSprintWkg.toFixed(2)} W/kg` : (pp?.bestPeakWkg ? `${pp.bestPeakWkg.toFixed(2)} W/kg` : "–")}
            ${pp?.bestAvgSprintWatt ? `<span class="help-text mono" style="font-size:11.5px;">(${Math.round(pp.bestAvgSprintWatt)} W · ${pp.bestDurationSec || 6}s)</span>` : ""}
          </div>
          <div class="help-text mono" style="margin-top:2px;">
            ${pp?.bestPeakWkg ? `Peak 0,5s: ${pp.bestPeakWkg.toFixed(2)} W/kg (${Math.round(pp.bestPeakWatt)} W)` : "Ingen sprint registreret"}
          </div>
        </div>

        <div class="field-group-box" style="background:#fffbeb;border-color:#fde68a;">
          <div class="help-text" style="font-weight:800;text-transform:uppercase;color:#92400e;">5 min All-Out (MAP) · W/kg</div>
          <div style="font-size:16px;font-weight:900;color:#b45309;margin-top:2px;">
            ${pp?.map5MinWkg ? `${pp.map5MinWkg.toFixed(2)} W/kg` : "–"}
            ${pp?.map5MinWatt ? `<span class="help-text mono" style="font-size:11.5px;">(${Math.round(pp.map5MinWatt)} W)</span>` : ""}
          </div>
          <div class="help-text mono" style="margin-top:2px;">
            ${pp?.lt2PctOfMap ? `LT2 udgør ${Math.round(pp.lt2PctOfMap)}% af 5m MAP` : "Sæt LT2 for udnyttelses-%"}
          </div>
        </div>

        <div class="field-group-box" style="background:#f0fdf4;border-color:#bbf7d0;">
          <div class="help-text" style="font-weight:800;text-transform:uppercase;color:#166534;">LT2 (~FTP) · W/kg</div>
          <div style="font-size:16px;font-weight:900;color:#15803d;margin-top:2px;">
            ${pp?.lt2Wkg ? `${pp.lt2Wkg.toFixed(2)} W/kg` : "–"}
            ${pp?.lt2Watt ? `<span class="help-text mono" style="font-size:11.5px;">(${Math.round(pp.lt2Watt)} W)</span>` : ""}
          </div>
          <div class="help-text" style="margin-top:2px;">
            ${ftpTier ? `Pejlemærke (${esc(refBasisTxt)}): <strong>${esc(ftpTier)}</strong>` : (mapTier ? `Est. fra 5m MAP (${esc(refBasisTxt)}): ${esc(mapTier)}` : "Sæt LT2 & vægt for W/kg")}
          </div>
        </div>

        <div class="field-group-box" style="background:#f0f9ff;border-color:#bae6fd;">
          <div class="help-text" style="font-weight:800;text-transform:uppercase;color:#0369a1;">LT1 Base &amp; Anaerob Reserve</div>
          <div style="font-size:15px;font-weight:900;color:#0f5c8a;margin-top:2px;">
            LT1: ${pp?.lt1Wkg ? `${pp.lt1Wkg.toFixed(2)} W/kg` : (pp?.lt1Watt ? `${Math.round(pp.lt1Watt)} W` : "–")}
          </div>
          <div class="help-text mono" style="margin-top:2px;">
            ${pp?.aprWatt ? `APR: +${Math.round(pp.aprWatt)} W${pp.aprWkg ? ` (+${pp.aprWkg.toFixed(2)} W/kg)` : ""}` : (pp?.lt1Watt && pp?.lt2Watt ? `LT1/LT2: ${Math.round((pp.lt1Watt / pp.lt2Watt) * 100)}%` : "–")}
          </div>
        </div>
      </div>`
    : "";

  container.innerHTML = `
    ${subTabsBarHtml}
    ${buildAnomalyAlertsHtml(test, analysis)}
    ${buildTopAnalysisWarningsHtml(insights, analysis, fatigueReport)}
    <div class="grid-2col mb-16">
      <div class="card">
        <div class="card-header">
          <div>
            <h2>${isCycling ? "⚡ Cykel Effektprofil (W/kg · Submax → 5m All-Out → Peak)" : "🏃 Kobling: Submax Økonomi + Ægte VO2max"}</h2>
            <p class="card-sub">${isCycling ? "Sammenhæng mellem LT1, LT2 (~FTP), 5-min All-Out (MAP) og eksplosiv Sprint i W/kg og absolutte watt." : "Ægte fraktionel udnyttelse beregnet på tværs af flad trappetest og maksimal rampetest."}</p>
          </div>
          ${isCycling ? `<span class="badge badge-neutral">${esc(refBasisTxt)}</span>` : ""}
        </div>
        <div class="card-body">
          ${isCycling ? `
            ${cycWkgStripHtml}
            ${svgCyclingPowerProfileChart(pp, analysis.weightKg, { width: 560, height: 215 })}
            ${pp?.cogganProfile ? `<div class="mt-12">${buildCogganBenchmarkCardHtml(pp, { compact: false })}</div>` : (pp?.riderType ? `
              <div class="coach-insight-box mt-12">
                <strong>Rytterprofil: ${esc(pp.riderType)}</strong>
                <div class="mt-4">${esc(pp.riderAdvice || "")}</div>
              </div>` : "")}
          ` : `
            <div class="util-gauge-row">
              <div class="flex-between" style="font-size:12.5px;">
                <strong>LT1 Fraktionel udnyttelse (${analysis.lt1?.intensity ? `${analysis.lt1.intensity.toFixed(1)} km/t` : "–"})</strong>
                <span class="mono"><strong>${lt1PctVo2 ? `${lt1PctVo2}% af VO2max` : "–"}</strong> ${lt1PctHr ? `(${lt1PctHr}% HRmax)` : ""}</span>
              </div>
              <div class="util-gauge-track"><div class="util-gauge-fill" style="width:${Math.min(100, lt1PctVo2 || 0)}%;background:#0284c7;"></div></div>
            </div>
            <div class="util-gauge-row">
              <div class="flex-between" style="font-size:12.5px;">
                <strong>LT2 Fraktionel udnyttelse (${analysis.lt2?.intensity ? `${analysis.lt2.intensity.toFixed(1)} km/t` : "–"})</strong>
                <span class="mono"><strong>${lt2PctVo2 ? `${lt2PctVo2}% af VO2max` : "–"}</strong> ${lt2PctHr ? `(${lt2PctHr}% HRmax)` : ""}</span>
              </div>
              <div class="util-gauge-track"><div class="util-gauge-fill" style="width:${Math.min(100, lt2PctVo2 || 0)}%;background:#059669;"></div></div>
            </div>
            <div class="grid-2col mt-12">
              <div class="field-group-box">
                <div class="field-group-title">Flad Løbeøkonomi (Del 1)</div>
                <div style="font-size:19px;font-weight:800;color:#0f5c8a;">${analysis.meanEconomy ? `${Math.round(analysis.meanEconomy)} ml/kg/km` : "–"}</div>
                <div class="help-text">Målt på fast ${analysis.submaxStepIncline}% hældning</div>
              </div>
              <div class="field-group-box">
                <div class="field-group-title">Est. Flad vVO2max (Del 1 + 2)</div>
                <div style="font-size:19px;font-weight:800;color:#059669;">${analysis.estVvo2Max ? `${analysis.estVvo2Max.toFixed(1)} km/t` : "–"}</div>
                <div class="help-text">${esc(analysis.estVvo2MaxSource || "Kræver VO2 på submax + max")}</div>
              </div>
            </div>
          `}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2>Nøgletal på tværs af hele testsessionen</h2>
        </div>
        <div class="card-body">
          <table class="data-table">
            <thead><tr><th>Del / Parameter</th><th>Værdi</th><th>Relativt / W/kg / %</th></tr></thead>
            <tbody>
              <tr><td><strong>Del 1 · LT1 (Aerob tærskel)</strong></td><td class="mono"><strong>${analysis.lt1?.intensity ? `${analysis.lt1.intensity.toFixed(isCycling ? 0 : 1)} ${unit}` : "–"}</strong> ${analysis.lt1?.hr ? `· ${Math.round(analysis.lt1.hr)} bpm` : ""}</td><td class="mono">${pp?.lt1Wkg ? `<strong>${pp.lt1Wkg.toFixed(2)} W/kg</strong>` : (lt1PctVo2 ? `${lt1PctVo2}% VO2max` : "–")}</td></tr>
              <tr><td><strong>Del 1 · LT2 (Anaerob tærskel)</strong></td><td class="mono"><strong>${analysis.lt2?.intensity ? `${analysis.lt2.intensity.toFixed(isCycling ? 0 : 1)} ${unit}` : "–"}</strong> ${analysis.lt2?.hr ? `· ${Math.round(analysis.lt2.hr)} bpm` : ""}</td><td class="mono">${pp?.lt2Wkg ? `<strong>${pp.lt2Wkg.toFixed(2)} W/kg</strong>` : (lt2PctVo2 ? `${lt2PctVo2}% VO2max` : "–")}${pp?.lt2PctOfMap ? ` (${Math.round(pp.lt2PctOfMap)}% af MAP)` : ""}</td></tr>
              <tr><td><strong>Del 1 · ${isCycling ? "Bruttoeffektivitet (GE%)" : "Gns. Løbeøkonomi"}</strong></td><td class="mono"><strong>${analysis.meanEconomy ? (isCycling ? `${analysis.meanEconomy.toFixed(1)} %` : `${Math.round(analysis.meanEconomy)} ml/kg/km`) : "–"}</strong></td><td class="mono">${(analysis.fatMaxStep && typeof (analysis.fatMaxStep.fatGMin ?? analysis.fatMaxStep.metrics?.fatGMin) === "number") ? `FatMax: ${(analysis.fatMaxStep.fatGMin ?? analysis.fatMaxStep.metrics.fatGMin).toFixed(2)} g/min @ ${analysis.fatMaxStep.intensity} ${unit}` : "–"}</td></tr>
              <tr><td><strong>Del 2 · Målt VO2max &amp; Kondital</strong></td><td class="mono"><strong>${analysis.vo2MaxLmin ? `${analysis.vo2MaxLmin.toFixed(2)} L/min` : "–"}</strong></td><td class="mono"><strong>${analysis.kondital ? `${analysis.kondital.toFixed(1)} ml/kg/min` : "–"}</strong></td></tr>
              ${isCycling ? `
                <tr><td><strong>Del 2 · 5 min All-Out (MAP)</strong></td><td class="mono"><strong>${pp?.map5MinWatt ? `${Math.round(pp.map5MinWatt)} W` : "–"}</strong>${ao?.avgCadence ? ` · ${Math.round(ao.avgCadence)} RPM` : ""}</td><td class="mono">${pp?.map5MinWkg ? `<strong>${pp.map5MinWkg.toFixed(2)} W/kg</strong>` : "–"}${pp?.lt2PctOfMap ? ` (LT2 = ${Math.round(pp.lt2PctOfMap)}%)` : ""}</td></tr>
                <tr><td><strong>Del 3 · Eksplosiv Sprint (uden maske)</strong></td><td class="mono">${pp?.bestAvgSprintWatt ? `<strong>${pp.bestDurationSec || 6}s gns: ${Math.round(pp.bestAvgSprintWatt)} W</strong> · ` : ""}Peak: <strong>${pp?.bestPeakWatt ? `${Math.round(pp.bestPeakWatt)} W` : "–"}</strong>${pp?.bestMaxRpm ? ` · ${pp.bestAvgRpm ? `${pp.bestAvgRpm}/` : ""}${pp.bestMaxRpm} RPM` : ""}</td><td class="mono">${pp?.bestAvgSprintWkg ? `<strong>${pp.bestAvgSprintWkg.toFixed(2)} W/kg</strong> (${pp.bestDurationSec || 6}s)` : ""}${pp?.bestAvgSprintWkg && pp?.bestPeakWkg ? " · " : ""}${pp?.bestPeakWkg ? `${pp.bestPeakWkg.toFixed(2)} W/kg (peak)` : (!pp?.bestAvgSprintWkg ? "–" : "")}</td></tr>
                ${pp?.aprWatt ? `<tr><td><strong>Anaerob Power Reserve (APR)</strong></td><td class="mono">+${Math.round(pp.aprWatt)} W over 5-min MAP</td><td class="mono">${pp.aprWkg ? `<strong>+${pp.aprWkg.toFixed(2)} W/kg</strong>` : "–"}</td></tr>` : ""}
              ` : `
                <tr><td><strong>Del 2 · Top på Max-Rampe</strong></td><td class="mono">${analysis.deepPhysiology?.rampInclineSummary ? `${analysis.deepPhysiology.rampInclineSummary.peakSpeedKmh.toFixed(1)} km/t @ ${analysis.deepPhysiology.rampInclineSummary.peakInclinePct}%` : "–"}</td><td class="mono">${analysis.maxHr ? `Maxpuls: ${Math.round(analysis.maxHr)} bpm` : "–"}</td></tr>
              `}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    ${buildDeepPhysiologyCardHtml(test, analysis, unit)}
  `;

  bindCombinedSubTabClicks(container, rerender);
  bindAnomalyAlertEvents(container, { test, analysis, onSaveAndRerender: rerender });
  bindInvalidTestToggleEvents(container, test, rerender);
}
