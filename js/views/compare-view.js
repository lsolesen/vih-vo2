// js/views/compare-view.js — Like-for-Like Protocol Curve Comparison + Bottom Cross-Protocol VO2max & Kondital Section across all Max Tests
import { analyzeTest, toFiniteNum, speedToPaceMmSs } from "../physiology.js?v=175";
import { getCanonicalTestKind } from "../storage.js?v=175";
import { svgCogganProfileCompareChart, svgRiderProfileShiftChart } from "../charts-svg.js?v=175";

const PALETTE = [
  "#0f5c8a", // Primary active test (Deep Ocean Blue)
  "#0d9488", // Comparison 1 (Teal / Emerald)
  "#d97706", // Comparison 2 (Warm Amber)
  "#7c3aed", // Comparison 3 (Royal Purple)
  "#e11d48", // Comparison 4 (Crimson Rose)
  "#475569"  // Comparison 5 (Slate)
];

const uiStateByAthlete = new Map();

function deriveShortTestTag(test, idx) {
  const lbl = String(test?.label || "").trim();
  const numMatch = lbl.match(/#\s*([0-9]+(?:[.,][0-9]+)?)/);
  if (numMatch) return `#${numMatch[1]}`;
  const cleaned = lbl.replace(/\s*[–-]\s*(Cykel|Løb).*$/i, "").trim();
  if (cleaned && cleaned.length <= 10) return cleaned;
  return `#${test?.testNumber || idx + 1}`;
}

function compareTestsByDateAndName(a, b) {
  const da = String(a?.date || "").trim();
  const db = String(b?.date || "").trim();
  if (da && db && da !== db) return da.localeCompare(db);
  if (da && !db) return -1;
  if (!da && db) return 1;
  const la = String(a?.label || "").trim();
  const lb = String(b?.label || "").trim();
  const nameCmp = la.localeCompare(lb, "da", { numeric: true, sensitivity: "base" });
  if (nameCmp !== 0) return nameCmp;
  return (Number(a?.testNumber) || 0) - (Number(b?.testNumber) || 0);
}

function humanProtocolKindLabel(kind, isCycling = false) {
  if (kind.endsWith(":combined_submax_max")) {
    return isCycling ? "Kombineret (Submax + 5 min All-Out)" : "Kombineret (Submax + Max-Rampe)";
  }
  if (kind.endsWith(":vo2_max")) {
    return isCycling ? "5 min All-Out (ren max)" : "Maksimal Rampetest (ren VO2max)";
  }
  if (kind.endsWith(":submax_vo2")) {
    return "Submax trappetest (med cutoff)";
  }
  return "Trappetest direkte til Max";
}

function shortProtocolBadgeLabel(kind, isCycling = false) {
  if (kind.endsWith(":combined_submax_max")) return "Kombineret (VO2max)";
  if (kind.endsWith(":vo2_max")) return isCycling ? "5 min All-Out (VO2max)" : "Max-Rampe (VO2max)";
  if (kind.endsWith(":submax_vo2")) return "Submax trappe";
  return "Trappetest til Max (VO2peak)";
}

function getAthleteCompareUiState(athlete, activeTestId) {
  const aid = athlete?.id || "default";
  const allTests = athlete?.tests || [];
  const activeTest = allTests.find((t) => t.id === activeTestId) || allTests[0];
  const defaultModality = activeTest?.modality || "running";
  const defaultKind = activeTest ? getCanonicalTestKind(activeTest) : `${defaultModality}:vo2_submax_to_max`;

  if (!uiStateByAthlete.has(aid)) {
    const initialSameKind = allTests.filter((t) => getCanonicalTestKind(t) === defaultKind && !t.isInvalidTest);
    uiStateByAthlete.set(aid, {
      modality: defaultModality,
      protocolKind: defaultKind,
      lastActiveTestId: activeTestId,
      selectedTestIds: new Set(initialSameKind.map((t) => t.id)),
      showLactate: true,
      showHr: true,
      showVo2: false,
      showThresholds: true,
      metricChartType: "line" // 'line' | 'bar'
    });
  }

  const st = uiStateByAthlete.get(aid);

  // If user switched activeTest on top tab bar before opening Compare, align modality & protocolKind to that activeTest!
  if (activeTest && st.lastActiveTestId !== activeTestId) {
    st.lastActiveTestId = activeTestId;
    st.modality = activeTest.modality || "running";
    st.protocolKind = getCanonicalTestKind(activeTest);
    st.selectedTestIds = new Set(allTests.filter((t) => getCanonicalTestKind(t) === st.protocolKind && !t.isInvalidTest).map((t) => t.id));
  }

  const sameModTests = allTests.filter((t) => t.modality === st.modality);
  if (!sameModTests.length && allTests.length) {
    st.modality = defaultModality;
  }

  const validModTests = allTests.filter((t) => t.modality === st.modality);
  const availableKinds = Array.from(new Set(validModTests.map((t) => getCanonicalTestKind(t))));

  if (!availableKinds.includes(st.protocolKind)) {
    // Pick the protocol kind with the most tests (so >=2 comparable tests open first if available!), or activeTest's kind
    let bestKind = availableKinds[0] || `${st.modality}:vo2_submax_to_max`;
    let bestCnt = -1;
    for (const k of availableKinds) {
      const cnt = validModTests.filter((t) => getCanonicalTestKind(t) === k).length;
      if (cnt > bestCnt) {
        bestCnt = cnt;
        bestKind = k;
      }
    }
    st.protocolKind = bestKind;
    st.selectedTestIds = new Set(validModTests.filter((t) => getCanonicalTestKind(t) === st.protocolKind && !t.isInvalidTest).map((t) => t.id));
  }

  // Keep selectedTestIds strictly inside the active protocolKind (NEVER mix test types!)
  const sameKindTests = validModTests.filter((t) => getCanonicalTestKind(t) === st.protocolKind);
  for (const id of Array.from(st.selectedTestIds)) {
    if (!sameKindTests.some((t) => t.id === id)) {
      st.selectedTestIds.delete(id);
    }
  }
  if (st.selectedTestIds.size === 0 && sameKindTests.some((t) => !t.isInvalidTest)) {
    for (const t of sameKindTests) {
      if (!t.isInvalidTest) st.selectedTestIds.add(t.id);
    }
  }

  return st;
}

export function renderComparePage({ athlete, activeTestId, onOpenTest }) {
  const container = document.getElementById("compareContent");
  if (!container) return;

  const allTests = athlete?.tests || [];
  if (allTests.length < 2) {
    container.innerHTML = `<div class="card"><div class="card-body">Opret mindst 2 tests for ${esc(athlete?.profile?.name || "udøveren")} for at sammenligne kurver og udvikling.</div></div>`;
    return;
  }

  const ui = getAthleteCompareUiState(athlete, activeTestId);
  const hasRunning = allTests.some((t) => t.modality === "running");
  const hasCycling = allTests.some((t) => t.modality === "cycling");
  const isCycling = ui.modality === "cycling";
  const unit = isCycling ? "Watt" : "km/t";

  const sameModalityTests = allTests.filter((t) => t.modality === ui.modality);

  // Group available protocol kinds within this modality
  const kindCounts = new Map();
  for (const t of sameModalityTests) {
    const k = getCanonicalTestKind(t);
    kindCounts.set(k, (kindCounts.get(k) || 0) + 1);
  }
  const availableKinds = Array.from(kindCounts.keys());

  // Strictly filter top curve & main threshold table to ONLY tests of the exact same protocol kind!
  const comparableTests = sameModalityTests.filter((t) => getCanonicalTestKind(t) === ui.protocolKind).sort(compareTestsByDateAndName);
  const isPureMaxKind = ui.protocolKind.endsWith(":vo2_max");

  let paletteCounter = 1;
  const allAnalyzed = comparableTests.map((t, idx) => {
    const isCurrent = t.id === activeTestId;
    const color = isCurrent ? PALETTE[0] : PALETTE[paletteCounter++ % PALETTE.length];
    return {
      test: t,
      shortTag: deriveShortTestTag(t, idx),
      analysis: analyzeTest(t, athlete?.profile),
      isCurrent,
      isSelected: ui.selectedTestIds.has(t.id),
      color,
      strokeWidth: isCurrent ? 3.0 : 2.1,
      opacity: isCurrent ? 1.0 : 0.84
    };
  });

  const visibleAnalyzed = allAnalyzed.filter((a) => a.isSelected);

  const anyLacData = allAnalyzed.some(({ analysis }) => (analysis.enrichedSteps || []).some((s) => toFiniteNum(s.lactate) !== null));
  if ((!anyLacData || isPureMaxKind) && ui.showLactate && !ui.showVo2) {
    ui.showVo2 = true;
  }

  const modalitySwitcherHtml = hasRunning && hasCycling
    ? `
      <div class="cmp-pills-group">
        <button type="button" class="cmp-layer-chip mod-switch-btn ${ui.modality === "running" ? "active" : ""}" data-mod="running">🏃 Løb</button>
        <button type="button" class="cmp-layer-chip mod-switch-btn ${ui.modality === "cycling" ? "active" : ""}" data-mod="cycling">🚴 Cykel</button>
      </div>`
    : "";

  const protocolKindSwitcherHtml = availableKinds.length > 1
    ? `
      <div class="cmp-kind-bar mb-12 no-print">
        <span class="help-text" style="font-weight:700;">Testtype (blander ikke protokoller på kurven):</span>
        <div class="cmp-pills-group">
          ${availableKinds.map((k) => {
            const cnt = kindCounts.get(k) || 0;
            return `
              <button type="button" class="cmp-kind-pill kind-switch-btn ${ui.protocolKind === k ? "active" : ""}" data-kind="${esc(k)}">
                <span>${esc(humanProtocolKindLabel(k, isCycling))}</span>
                <span class="cmp-kind-cnt">${cnt}</span>
              </button>`;
          }).join("")}
        </div>
      </div>`
    : "";

  const testChipsHtml = allAnalyzed.map((item) => `
    <button
      type="button"
      class="cmp-test-chip ${item.isSelected ? "active" : ""}"
      style="${item.isSelected ? `border-color:${item.color};` : ""}"
      data-toggle-tid="${item.test.id}"
      title="Klik for at slå ${esc(item.test.label)} til/fra på grafen"
    >
      <span class="cmp-color-dot" style="background:${item.color};"></span>
      <span>${esc(item.test.label)}</span>
      <span style="font-weight:500;font-size:11px;color:#64748b;">(${esc(item.test.date || "")})</span>
      ${item.test?.isInvalidTest ? `<span class="badge badge-error" style="font-size:9.5px;padding:1px 6px;" title="Markeret som dårlig test — slået fra som standard">🚫 Dårlig test</span>` : ""}
      ${item.analysis?.stoppedBeforeMax ? `<span class="badge badge-warning" style="font-size:9.5px;padding:1px 6px;" title="Stoppet før max — kurver, tærskler og økonomi sammenlignes, men kondital udregnes ikke">⏹ Før max</span>` : ""}
      ${item.isCurrent ? `<span class="badge badge-success" style="font-size:9.5px;padding:1px 6px;">Aktiv</span>` : ""}
    </button>
  `).join("");

  // ============================================================================
  // BOTTOM SECTION: Cross-Protocol VO2max & Kondital Comparison (when >= 2 max tests exist in this modality!)
  // ============================================================================
  const allMaxTestsInModality = sameModalityTests
    .map((t, idx) => ({
      test: t,
      kind: getCanonicalTestKind(t),
      analysis: analyzeTest(t, athlete?.profile),
      isCurrent: t.id === activeTestId,
      fallbackOrder: idx
    }))
    .filter((x) => Boolean(x.analysis.isMaxTest) && !x.test.isInvalidTest)
    .sort((a, b) => compareTestsByDateAndName(a.test, b.test));

  const bottomMaxComparisonHtml = allMaxTestsInModality.length >= 2
    ? buildCrossMaxVo2ComparisonCardHtml(allMaxTestsInModality, athlete, isCycling)
    : "";

  const riderProfileCompareHtml = isCycling && visibleAnalyzed.length >= 2
    ? buildCyclingRiderProfileCompareCardHtml(visibleAnalyzed, athlete)
    : "";

  const perMetricChartsHtml = visibleAnalyzed.length >= 2
    ? buildPerMetricChartsSectionHtml(visibleAnalyzed, {
        athlete,
        isCycling,
        unit,
        isPureMaxKind,
        chartType: ui.metricChartType === "bar" ? "bar" : "line"
      })
    : "";

  const calibrationReviewHtml = visibleAnalyzed.length >= 2
    ? buildCompareCalibrationReviewCardHtml(visibleAnalyzed, {
        athlete,
        isCycling,
        isPureMaxKind,
        canJumpToTest: typeof onOpenTest === "function"
      })
    : "";

  const singleKindNoticeHtml = allAnalyzed.length < 2
    ? `<div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;padding:8px 12px;margin-bottom:10px;font-size:12px;color:#334155;">
         ℹ️ Der er kun <strong>1 test</strong> af typen <strong>${esc(humanProtocolKindLabel(ui.protocolKind, isCycling))}</strong> (${esc(allAnalyzed[0]?.test?.label || "")}). Kurven herunder blander ikke forskellige testtyper${allMaxTestsInModality.length >= 2 ? " — se den tværgående <strong>VO2max &amp; Kondital-sammenligning</strong> nederst på siden!" : "."}
       </div>`
    : "";

  container.innerHTML = `
    <div class="card mb-16">
      <div class="card-body">
        ${protocolKindSwitcherHtml}
        <div class="cmp-toolbar no-print">
          <div class="cmp-pills-group">
            <span class="help-text" style="font-weight:700;margin-right:4px;">Tests på grafen:</span>
            ${modalitySwitcherHtml}
            ${testChipsHtml}
          </div>

          ${!isPureMaxKind ? `
            <div class="cmp-pills-group">
              <span class="help-text" style="font-weight:700;margin-right:2px;">Kurver:</span>
              <button type="button" class="cmp-layer-chip layer-toggle-btn ${ui.showLactate ? "active" : ""}" data-layer="showLactate" title="Vis/skjul laktatkurver (fuldt optrukne linjer)">
                ● Laktat (mM)
              </button>
              <button type="button" class="cmp-layer-chip layer-toggle-btn ${ui.showHr ? "active" : ""}" data-layer="showHr" title="Vis/skjul pulskurver (stiplede linjer med firkanter)">
                ▪ Puls (bpm)
              </button>
              <button type="button" class="cmp-layer-chip layer-toggle-btn ${ui.showVo2 ? "active" : ""}" data-layer="showVo2" title="Vis/skjul VO2-kurver (prikkede linjer med trekanter)">
                ▲ VO2 (L/min)
              </button>
              <button type="button" class="cmp-layer-chip layer-toggle-btn ${ui.showThresholds ? "active" : ""}" data-layer="showThresholds" title="Vis/skjul LT1 og LT2 markører">
                ┃ LT1 &amp; LT2
              </button>
            </div>
          ` : ""}
        </div>

        ${singleKindNoticeHtml}

        <div class="flex-between mb-8" style="gap:10px;flex-wrap:wrap;">
          <div>
            <h2 class="chart-title" style="font-size:15px;">Samlet sammenligningsgraf — ${esc(athlete?.profile?.name || "Udøver")} · ${esc(humanProtocolKindLabel(ui.protocolKind, isCycling))}</h2>
            <span class="help-text">
              Farven følger testen ·
              ${!isPureMaxKind && ui.showLactate ? "<strong>Fuldt optrukket (●)</strong> = Laktat" : ""}
              ${!isPureMaxKind && ui.showLactate && ui.showHr ? " · " : ""}
              ${ui.showHr ? "<strong>Stiplet (▪)</strong> = Puls" : ""}
              ${((!isPureMaxKind && ui.showLactate) || ui.showHr) && (ui.showVo2 || isPureMaxKind) ? " · " : ""}
              ${ui.showVo2 || isPureMaxKind ? "<strong>Kort-stiplet (▲)</strong> = VO2" : ""}
            </span>
          </div>
          <button type="button" id="cmpPrintPageBtn" class="btn btn-primary btn-xs no-print" title="Udskriv eller gem denne sammenligningsside som PDF">🖨️ Udskriv / Gem PDF</button>
        </div>

        ${buildUnifiedCompareSvg(visibleAnalyzed, {
          unit,
          isPureMaxKind,
          showLactate: !isPureMaxKind && ui.showLactate,
          showHr: ui.showHr,
          showVo2: ui.showVo2 || isPureMaxKind,
          showThresholds: !isPureMaxKind && ui.showThresholds
        })}
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2>Udvikling i nøgletal — ${esc(humanProtocolKindLabel(ui.protocolKind, isCycling))}</h2>
        <span class="help-text">Viser valgte tests af samme testtype (${visibleAnalyzed.length} af ${allAnalyzed.length})</span>
      </div>
      <div class="card-body table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th>Parameter</th>
              ${visibleAnalyzed.map(({ test, color, isCurrent }) => `
                <th>
                  <span style="display:inline-flex;align-items:center;gap:6px;">
                    <span class="cmp-color-dot" style="background:${color};"></span>
                    <span>${esc(test.label)}</span>
                    ${isCurrent ? '<span class="badge badge-success">Aktiv</span>' : ""}
                  </span>
                </th>`).join("")}
            </tr>
          </thead>
          <tbody>
            <tr><td><strong>Dato</strong></td>${visibleAnalyzed.map(({ test }) => `<td>${esc(test.date || "–")}</td>`).join("")}</tr>
            <tr><td><strong>Vægt / Højde</strong></td>${visibleAnalyzed.map(({ test }) => `<td><strong>${test.sessionMetrics?.weightKg ?? "–"} kg</strong> · ${test.sessionMetrics?.heightCm ?? "–"} cm</td>`).join("")}</tr>
            <tr><td><strong>Kondital</strong></td>${visibleAnalyzed.map(({ analysis }, idx) => {
              if (analysis.stoppedBeforeMax) {
                return `<td><span class="badge badge-warning" title="Stoppet før max — kondital beregnes ikke">⏹ Stoppet før max</span></td>`;
              }
              let prevKond = null;
              for (let p = idx - 1; p >= 0; p--) {
                const pa = visibleAnalyzed[p].analysis;
                const pv = pa.kondital ?? pa.deepPhysiology?.projectedKondital ?? null;
                if (typeof pv === "number" && Number.isFinite(pv)) { prevKond = pv; break; }
              }
              const val = analysis.kondital ?? analysis.deepPhysiology?.projectedKondital ?? null;
              return `<td><strong>${analysis.kondital ? `${analysis.kondital.toFixed(1)} ml/kg/min` : (analysis.deepPhysiology?.projectedKondital ? `~${analysis.deepPhysiology.projectedKondital.toFixed(1)} ml/kg/min (est)` : "–")}</strong>${prevKond !== null ? fmtSignedDeltaBadge(val, prevKond, 1, "") : ""}</td>`;
            }).join("")}</tr>
            <tr><td><strong>VO2max (absolut)</strong></td>${visibleAnalyzed.map(({ analysis }, idx) => {
              if (analysis.stoppedBeforeMax) {
                return `<td class="help-text">Stoppet før max</td>`;
              }
              let prevVo2 = null;
              for (let p = idx - 1; p >= 0; p--) {
                const pv = visibleAnalyzed[p].analysis.vo2MaxLmin;
                if (typeof pv === "number" && Number.isFinite(pv)) { prevVo2 = pv; break; }
              }
              return `<td>${analysis.vo2MaxLmin ? `${analysis.vo2MaxLmin.toFixed(2)} L/min` : "–"}${prevVo2 !== null ? fmtSignedDeltaBadge(analysis.vo2MaxLmin, prevVo2, 2, " L") : ""}</td>`;
            }).join("")}</tr>
            ${isPureMaxKind ? `
              <tr><td><strong>Tid til udmattelse</strong></td>${visibleAnalyzed.map(({ test, analysis }, idx) => {
                const durSec = getPureMaxDurationSec(test, analysis);
                let prevDur = null;
                for (let p = idx - 1; p >= 0; p--) {
                  const pd = getPureMaxDurationSec(visibleAnalyzed[p].test, visibleAnalyzed[p].analysis);
                  if (typeof pd === "number" && pd > 0) { prevDur = pd; break; }
                }
                const mmss = durSec ? `${String(Math.floor(durSec / 60)).padStart(2, "0")}:${String(Math.round(durSec % 60)).padStart(2, "0")}` : "–";
                const dSec = (durSec && prevDur) ? Math.round(durSec - prevDur) : null;
                const dBadge = dSec !== null && dSec !== 0
                  ? ` <span class="badge ${dSec > 0 ? "badge-success" : "badge-warning"}" style="font-size:10.5px;">${dSec > 0 ? "+" : ""}${dSec}s</span>`
                  : "";
                return `<td class="mono"><strong>${mmss}</strong>${dBadge}</td>`;
              }).join("")}</tr>
              <tr><td><strong>Max puls</strong></td>${visibleAnalyzed.map(({ test, analysis }) => {
                const hr = analysis.maxHrSource === "Målt maxpuls" ? analysis.maxHr : (test.sessionMetrics?.measuredMaxHr || test.maxData?.hr || null);
                return `<td class="mono">${hr ? `${Math.round(hr)} bpm` : "–"}</td>`;
              }).join("")}</tr>
              <tr><td><strong>Slut-laktat</strong></td>${visibleAnalyzed.map(({ analysis }) => `<td class="mono">${analysis.peakLactate ? `${analysis.peakLactate.toFixed(1)} mmol/L` : "–"}</td>`).join("")}</tr>
            ` : ""}
            ${!isPureMaxKind ? `
              <tr><td><strong>LT1</strong></td>${visibleAnalyzed.map(({ analysis }, idx) => {
                const prevA = idx > 0 ? visibleAnalyzed[idx - 1].analysis : null;
                const wkgStr = isCycling && analysis.powerProfile?.lt1Wkg ? ` (<strong>${analysis.powerProfile.lt1Wkg.toFixed(2)} W/kg</strong>)` : "";
                return `<td>${analysis.lt1?.intensity ? `<strong>${analysis.lt1.intensity.toFixed(isCycling ? 0 : 1)} ${unit}</strong>${wkgStr}${!isCycling ? ` (${speedToPaceMmSs(analysis.lt1.intensity)})` : ""}` : "–"} ${analysis.lt1?.hr ? `· ${Math.round(analysis.lt1.hr)} bpm` : ""}${prevA ? fmtSignedDeltaBadge(analysis.lt1?.intensity, prevA.lt1?.intensity, isCycling ? 0 : 1, ` ${unit}`) : ""}</td>`;
              }).join("")}</tr>
              <tr><td><strong>LT2</strong></td>${visibleAnalyzed.map(({ analysis }, idx) => {
                const prevA = idx > 0 ? visibleAnalyzed[idx - 1].analysis : null;
                const wkgStr = isCycling && analysis.powerProfile?.lt2Wkg ? ` (<strong>${analysis.powerProfile.lt2Wkg.toFixed(2)} W/kg</strong>)` : "";
                return `<td>${analysis.lt2?.intensity ? `<strong>${analysis.lt2.intensity.toFixed(isCycling ? 0 : 1)} ${unit}</strong>${wkgStr}${!isCycling ? ` (${speedToPaceMmSs(analysis.lt2.intensity)})` : ""}` : "–"} ${analysis.lt2?.hr ? `· ${Math.round(analysis.lt2.hr)} bpm` : ""}${prevA ? fmtSignedDeltaBadge(analysis.lt2?.intensity, prevA.lt2?.intensity, isCycling ? 0 : 1, ` ${unit}`) : ""}</td>`;
              }).join("")}</tr>
              <tr><td><strong>Gns. økonomi</strong></td>${visibleAnalyzed.map(({ analysis }) => `<td>${analysis.meanEconomy ? (isCycling ? `${analysis.meanEconomy.toFixed(1)} % GE` : `${Math.round(analysis.meanEconomy)} ml/kg/km`) : "–"}</td>`).join("")}</tr>
            ` : ""}
            ${isCycling ? `
              <tr><td><strong>5 min All-Out (MAP W/kg)</strong></td>${visibleAnalyzed.map(({ analysis }, idx) => {
                const prevPp = idx > 0 ? visibleAnalyzed[idx - 1].analysis.powerProfile : null;
                const pp = analysis.powerProfile;
                return `<td class="mono">${pp?.map5MinWkg ? `<strong>${pp.map5MinWkg.toFixed(2)} W/kg</strong> (${Math.round(pp.map5MinWatt)} W)` : (pp?.map5MinWatt ? `${Math.round(pp.map5MinWatt)} W` : "–")}${prevPp ? fmtSignedDeltaBadge(pp?.map5MinWkg, prevPp?.map5MinWkg, 2, " W/kg") : ""}</td>`;
              }).join("")}</tr>
              <tr><td><strong>Sprint (Gns. &amp; Peak W/kg)</strong></td>${visibleAnalyzed.map(({ analysis }, idx) => {
                const prevPp = idx > 0 ? visibleAnalyzed[idx - 1].analysis.powerProfile : null;
                const pp = analysis.powerProfile;
                const mainWkg = pp?.bestAvgSprintWkg ?? pp?.bestPeakWkg ?? null;
                const mainW = pp?.bestAvgSprintWatt ?? pp?.bestPeakWatt ?? null;
                return `<td class="mono">${mainWkg ? `<strong>${mainWkg.toFixed(2)} W/kg</strong>${mainW ? ` (${Math.round(mainW)} W)` : ""}` : (mainW ? `${Math.round(mainW)} W` : "–")}${prevPp ? fmtSignedDeltaBadge(mainWkg, prevPp?.bestAvgSprintWkg ?? prevPp?.bestPeakWkg, 2, " W/kg") : ""}</td>`;
              }).join("")}</tr>
              <tr><td><strong>LT2 % af 5m MAP &amp; APR</strong></td>${visibleAnalyzed.map(({ analysis }) => {
                const pp = analysis.powerProfile;
                const pctTxt = pp?.lt2PctOfMap ? `LT2 = <strong>${Math.round(pp.lt2PctOfMap)}%</strong>` : "";
                const aprTxt = pp?.aprWkg ? `APR +${pp.aprWkg.toFixed(2)} W/kg` : (pp?.aprWatt ? `APR +${Math.round(pp.aprWatt)} W` : "");
                return `<td class="mono">${[pctTxt, aprTxt].filter(Boolean).join(" · ") || "–"}</td>`;
              }).join("")}</tr>
            ` : ""}
            <tr><td><strong>Udstyr</strong></td>${visibleAnalyzed.map(({ test }) => `<td class="help-text">${esc(test.equipment?.gasAnalyzer || "–")} · ${esc(test.equipment?.lactateMeter || "–")}</td>`).join("")}</tr>
            <tr><td><strong>Tester</strong></td>${visibleAnalyzed.map(({ test }) => `<td class="help-text">${esc(test.equipment?.tester || "–")}</td>`).join("")}</tr>
          </tbody>
        </table>
      </div>
    </div>

    ${isPureMaxKind ? buildPureMaxContinuousOverlayCardHtml(visibleAnalyzed) : ""}
    ${bottomMaxComparisonHtml}
    ${riderProfileCompareHtml}
    ${perMetricChartsHtml}
    ${calibrationReviewHtml}
  `;

  container.querySelectorAll(".cmp-test-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tid = btn.dataset.toggleTid;
      if (ui.selectedTestIds.has(tid)) {
        if (ui.selectedTestIds.size <= 1) return;
        ui.selectedTestIds.delete(tid);
      } else {
        ui.selectedTestIds.add(tid);
      }
      renderComparePage({ athlete, activeTestId, onOpenTest });
    });
  });

  container.querySelectorAll(".kind-switch-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextKind = btn.dataset.kind;
      if (!nextKind || nextKind === ui.protocolKind) return;
      ui.protocolKind = nextKind;
      ui.selectedTestIds = new Set(sameModalityTests.filter((t) => getCanonicalTestKind(t) === nextKind).map((t) => t.id));
      renderComparePage({ athlete, activeTestId, onOpenTest });
    });
  });

  container.querySelectorAll(".layer-toggle-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.layer;
      ui[key] = !ui[key];
      if (!ui.showLactate && !ui.showHr && !ui.showVo2) {
        ui.showLactate = true;
      }
      renderComparePage({ athlete, activeTestId, onOpenTest });
    });
  });

  container.querySelectorAll(".mod-switch-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.modality = btn.dataset.mod;
      const modTests = allTests.filter((t) => t.modality === ui.modality);
      const firstKind = modTests[0] ? getCanonicalTestKind(modTests[0]) : `${ui.modality}:vo2_submax_to_max`;
      ui.protocolKind = firstKind;
      ui.selectedTestIds = new Set(modTests.filter((t) => getCanonicalTestKind(t) === firstKind).map((t) => t.id));
      renderComparePage({ athlete, activeTestId, onOpenTest });
    });
  });

  document.getElementById("cmpPrintPageBtn")?.addEventListener("click", () => {
    window.print();
  });

  container.querySelectorAll(".cmp-mchart-type-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextType = btn.dataset.mchart === "bar" ? "bar" : "line";
      if (ui.metricChartType === nextType) return;
      ui.metricChartType = nextType;
      renderComparePage({ athlete, activeTestId, onOpenTest });
    });
  });

  if (typeof onOpenTest === "function") {
    container.querySelectorAll(".cmp-jump-analysis-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = btn.dataset.tid;
        if (tid) onOpenTest(tid);
      });
    });
  }
}

function fmtSignedDeltaBadge(curVal, prevVal, decimals = 1, suffix = "") {
  if (typeof curVal !== "number" || typeof prevVal !== "number" || !Number.isFinite(curVal) || !Number.isFinite(prevVal)) return "";
  const diff = curVal - prevVal;
  if (Math.abs(diff) < 0.005) return `<span class="badge badge-neutral" style="font-size:10px;margin-left:5px;">±0${suffix}</span>`;
  const sign = diff > 0 ? "+" : "";
  const cls = diff > 0 ? "badge-success" : "badge-warning";
  return `<span class="badge ${cls}" style="font-size:10px;margin-left:5px;">${sign}${diff.toFixed(decimals)}${suffix}</span>`;
}

function buildCrossMaxVo2ComparisonCardHtml(maxItems, athlete, isCycling) {
  const kondVals = maxItems.map((x) => x.analysis.kondital).filter((v) => typeof v === "number" && v > 0);
  const vo2Vals = maxItems.map((x) => x.analysis.vo2MaxLmin).filter((v) => typeof v === "number" && v > 0);
  const mapWkgVals = maxItems.map((x) => x.analysis.powerProfile?.map5MinWkg).filter((v) => typeof v === "number" && v > 0);
  const sprintWkgVals = maxItems.map((x) => x.analysis.powerProfile?.bestAvgSprintWkg ?? x.analysis.powerProfile?.bestPeakWkg).filter((v) => typeof v === "number" && v > 0);

  const maxKondScale = Math.max(55, ...(kondVals.length ? kondVals : [55])) * 1.1;
  const maxVo2Scale = Math.max(4.0, ...(vo2Vals.length ? vo2Vals : [4.0])) * 1.1;
  const maxMapWkgScale = Math.max(4.5, ...(mapWkgVals.length ? mapWkgVals : [4.5])) * 1.15;
  const maxSprintWkgScale = Math.max(10.0, ...(sprintWkgVals.length ? sprintWkgVals : [10.0])) * 1.15;

  const hasAnyMapWkg = isCycling && mapWkgVals.length > 0;
  const hasAnySprintWkg = isCycling && sprintWkgVals.length > 0;

  const legendHtml = `
    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:11.5px;font-weight:700;color:#334155;">
      <span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:10px;height:10px;border-radius:3px;background:#0284c7;display:inline-block;"></span>Kondital &amp; VO2max</span>
      ${hasAnyMapWkg ? `<span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:10px;height:10px;border-radius:3px;background:#d97706;display:inline-block;"></span>5m All-Out (W/kg)</span>` : ""}
      ${hasAnySprintWkg ? `<span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:10px;height:10px;border-radius:3px;background:#7c3aed;display:inline-block;"></span>Sprint (W/kg)</span>` : ""}
    </div>`;

  const barsHtml = maxItems.map((item, idx) => {
    const { test, analysis, kind, isCurrent } = item;
    const prev = idx > 0 ? maxItems[idx - 1].analysis : null;
    const kond = analysis.kondital;
    const vo2 = analysis.vo2MaxLmin;
    const pp = analysis.powerProfile;
    const mapWkg = pp?.map5MinWkg ?? null;
    const spWkg = pp?.bestAvgSprintWkg ?? pp?.bestPeakWkg ?? null;
    const lt1Wkg = pp?.lt1Wkg ?? null;
    const lt2Wkg = pp?.lt2Wkg ?? null;
    const lt1MetaTxt = isCycling
      ? (lt1Wkg ? `LT1: <strong>${lt1Wkg.toFixed(2)} W/kg</strong>` : (analysis.lt1?.intensity ? `LT1: <strong>${Math.round(analysis.lt1.intensity)} W</strong>` : ""))
      : (analysis.lt1?.intensity ? `LT1: <strong>${analysis.lt1.intensity.toFixed(1)} km/t</strong>` : "");
    const lt2MetaTxt = isCycling
      ? (lt2Wkg ? `LT2: <strong>${lt2Wkg.toFixed(2)} W/kg</strong>` : (analysis.lt2?.intensity ? `LT2: <strong>${Math.round(analysis.lt2.intensity)} W</strong>` : ""))
      : (analysis.lt2?.intensity ? `LT2: <strong>${analysis.lt2.intensity.toFixed(1)} km/t</strong>` : "");
    const ltMetaJoined = [lt1MetaTxt, lt2MetaTxt ? `${lt2MetaTxt}${pp?.lt2PctOfMap ? ` (${Math.round(pp.lt2PctOfMap)}% MAP)` : ""}` : ""].filter(Boolean).join(" · ");

    const kondPct = kond
      ? Math.max(10, Math.min(100, (kond / maxKondScale) * 100))
      : (vo2 ? Math.max(10, Math.min(100, (vo2 / maxVo2Scale) * 100)) : 8);

    const mapBarPct = mapWkg ? Math.max(10, Math.min(100, (mapWkg / maxMapWkgScale) * 100)) : 0;
    const spBarPct = spWkg ? Math.max(10, Math.min(100, (spWkg / maxSprintWkgScale) * 100)) : 0;

    return `
      <div class="cmp-max-bar-row ${isCurrent ? "is-current" : ""}">
        <div class="cmp-max-bar-meta">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <strong>${esc(test.label || `Test ${idx + 1}`)}</strong>
            ${isCurrent ? '<span class="badge badge-success" style="font-size:9.5px;padding:1px 6px;">Aktiv</span>' : ""}
            <span class="cmp-kind-tag">${esc(shortProtocolBadgeLabel(kind, isCycling))}</span>
          </div>
          <div class="help-text mono" style="font-size:11px;">
            ${esc(test.date || "–")} · Vægt: ${test.sessionMetrics?.weightKg ?? "–"} kg
          </div>
          ${ltMetaJoined ? `<div class="help-text mono" style="font-size:11px;color:#334155;">${ltMetaJoined}</div>` : ""}
        </div>

        <div class="cmp-max-bar-track-wrap">
          <div class="cmp-max-bar-track" title="Kondital / VO2max">
            <div class="cmp-max-bar-fill" style="width:${kondPct.toFixed(1)}%;"></div>
          </div>
          ${hasAnyMapWkg ? `
            <div class="cmp-max-bar-track" style="height:10px;background:#fef3c7;" title="5 min All-Out W/kg">
              <div class="cmp-max-bar-fill" style="width:${mapBarPct.toFixed(1)}%;background:#d97706;"></div>
            </div>` : ""}
          ${hasAnySprintWkg ? `
            <div class="cmp-max-bar-track" style="height:10px;background:#f3e8ff;" title="Sprint W/kg">
              <div class="cmp-max-bar-fill" style="width:${spBarPct.toFixed(1)}%;background:#7c3aed;"></div>
            </div>` : ""}
        </div>

        <div class="cmp-max-bar-val mono">
          <div>
            <strong>${kond ? `${kond.toFixed(1)} ml/kg/min` : (vo2 ? `${vo2.toFixed(2)} L/min` : "–")}</strong>
            ${prev ? fmtSignedDeltaBadge(kond, prev.kondital, 1, "") : ""}
          </div>
          ${vo2 ? `<div class="help-text" style="font-size:11.5px;color:#0f5c8a;"><strong>VO2max: ${vo2.toFixed(2)} L/min</strong>${prev ? fmtSignedDeltaBadge(vo2, prev.vo2MaxLmin, 2, " L") : ""}</div>` : ""}
          ${hasAnyMapWkg ? `<div class="help-text" style="font-size:11px;color:#b45309;">${mapWkg ? `5m All-Out: <strong>${mapWkg.toFixed(2)} W/kg</strong> (${Math.round(pp.map5MinWatt)} W)${prev?.powerProfile?.map5MinWkg ? fmtSignedDeltaBadge(mapWkg, prev.powerProfile.map5MinWkg, 2, " W/kg") : ""}` : "5m All-Out: –"}</div>` : ""}
          ${hasAnySprintWkg ? `<div class="help-text" style="font-size:11px;color:#6b21a8;">${spWkg ? `Sprint: <strong>${spWkg.toFixed(2)} W/kg</strong> (${Math.round(pp.bestAvgSprintWatt || pp.bestPeakWatt)} W)${prev ? fmtSignedDeltaBadge(spWkg, prev.powerProfile?.bestAvgSprintWkg ?? prev.powerProfile?.bestPeakWkg, 2, " W/kg") : ""}` : "Sprint: –"}</div>` : ""}
        </div>
      </div>`;
  }).join("");

  return `
    <div class="card mt-16">
      <div class="card-header" style="flex-wrap:wrap;gap:10px;">
        <div>
          <h2>Visuel test-til-test udvikling — VO2max, Kondital${isCycling ? " &amp; W/kg Effekt" : ""}</h2>
          <p class="card-sub">Sammenligner på tværs af alle max-tests for ${esc(athlete?.profile?.name || "udøveren")} sorteret kronologisk — med udvikling (Δ) fra forrige test.</p>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          ${legendHtml}
          <span class="badge badge-neutral">${maxItems.length} max-tests</span>
        </div>
      </div>
      <div class="card-body">
        <div class="cmp-max-bars-list">
          ${barsHtml}
        </div>
      </div>
    </div>`;
}

function buildUnifiedCompareSvg(analyzedList, { unit, isPureMaxKind = false, showLactate, showHr, showVo2, showThresholds }) {
  if (!analyzedList.length) {
    return `<p class="help-text">Vælg mindst én test ovenfor for at vise grafen.</p>`;
  }

  const w = 1020, h = 415;
  const padL = 54, padR = 62, padT = isPureMaxKind ? 32 : 62, padB = 42;
  const pw = w - padL - padR, ph = h - padT - padB;

  // Support both intensity-driven curves (trappetest) AND minute/incline-driven curves (pure max ramp / 5-min all-out)!
  const allStepsRaw = analyzedList.flatMap(({ analysis }) =>
    (analysis.enrichedSteps || []).filter((s) => !s.isIncomplete && (toFiniteNum(s.intensity) !== null || typeof s.metrics?.vo2Lmin === "number"))
  );
  if (!allStepsRaw.length) {
    return `<p class="help-text">De valgte tests mangler trindata til sammenligningsgrafen.</p>`;
  }

  const rawInts = allStepsRaw.map((s) => toFiniteNum(s.intensity)).filter((v) => v !== null);
  const intSpan = rawInts.length >= 2 ? Math.max(...rawInts) - Math.min(...rawInts) : 0;
  const useStageIndexX = isPureMaxKind || intSpan < 0.25;

  let minX = 0, maxX = 1, spanX = 1;
  if (useStageIndexX) {
    const maxLen = Math.max(2, ...analyzedList.map(({ analysis }) => (analysis.enrichedSteps || []).filter((s) => !s.isIncomplete).length));
    minX = 1;
    maxX = maxLen;
    spanX = Math.max(1, maxX - minX);
  } else {
    minX = Math.min(...rawInts);
    maxX = Math.max(...rawInts);
    spanX = maxX - minX || 1;
  }

  const xOfStep = (s, idx) => {
    if (useStageIndexX) return padL + (((idx + 1) - minX) / spanX) * pw;
    const iv = toFiniteNum(s.intensity);
    return iv !== null ? padL + ((iv - minX) / spanX) * pw : padL;
  };
  const xPos = (x) => padL + ((x - minX) / spanX) * pw;

  const allLacs = allStepsRaw.map((s) => toFiniteNum(s.lactate)).filter((v) => v !== null);
  const maxLac = Math.ceil(Math.max(6, ...(allLacs.length ? allLacs : [6])) * 1.14);

  const allVo2s = allStepsRaw.map((s) => s.metrics?.vo2Lmin).filter((v) => typeof v === "number" && v > 0);
  const maxVo2 = Math.ceil(Math.max(4, ...(allVo2s.length ? allVo2s : [4.5])) * 1.12 * 2) / 2;

  const allHrs = allStepsRaw.map((s) => toFiniteNum(s.hr)).filter((v) => v !== null && v > 40);
  const minHr = allHrs.length ? Math.floor(Math.max(50, Math.min(...allHrs) - 12) / 5) * 5 : 100;
  const maxHr = allHrs.length ? Math.ceil((Math.max(...allHrs) + 8) / 5) * 5 : 205;
  const spanHr = Math.max(20, maxHr - minHr);

  const yLac = (v) => padT + ph - (v / maxLac) * ph;
  const yVo2 = (v) => padT + ph - (v / maxVo2) * ph;
  const yHr = (v) => padT + ph - ((v - minHr) / spanHr) * ph;

  const leftMode = showLactate ? "lac" : "vo2";
  const rightMode = showHr ? "hr" : (showVo2 && showLactate ? "vo2" : null);

  const gridSvg = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const yy = padT + ph - f * ph;
    const leftTxt = leftMode === "lac" ? `${(f * maxLac).toFixed(1)} mM` : `${(f * maxVo2).toFixed(1)} L`;
    const rightTxt = rightMode === "hr"
      ? `${Math.round(minHr + f * spanHr)} bpm`
      : rightMode === "vo2"
      ? `${(f * maxVo2).toFixed(1)} L`
      : "";
    return `
      <line x1="${padL}" y1="${yy.toFixed(1)}" x2="${w - padR}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" />
      <text x="${padL - 7}" y="${(yy + 3.5).toFixed(1)}" text-anchor="end" font-size="10" font-weight="600" fill="#334155">${leftTxt}</text>
      ${rightTxt ? `<text x="${w - padR + 7}" y="${(yy + 3.5).toFixed(1)}" text-anchor="start" font-size="10" font-weight="600" fill="#475569">${rightTxt}</text>` : ""}
    `;
  }).join("");

  let xTicksSvg = "";
  if (useStageIndexX) {
    const countTicks = Math.round(maxX);
    xTicksSvg = Array.from({ length: countTicks }, (_, idx) => {
      const xx = padL + ((idx) / Math.max(1, countTicks - 1)) * pw;
      return `
        <line x1="${xx.toFixed(1)}" y1="${padT + ph}" x2="${xx.toFixed(1)}" y2="${padT + ph + 5}" stroke="#64748b" />
        <text x="${xx.toFixed(1)}" y="${h - 18}" text-anchor="middle" font-size="10" font-weight="600" fill="#334155">Min ${idx + 1}'</text>
      `;
    }).join("");
  } else {
    const uniqueTicks = Array.from(new Set(rawInts.map((x) => +x.toFixed(1)))).sort((a, b) => a - b);
    xTicksSvg = uniqueTicks.map((iv) => {
      const xx = xPos(iv);
      return `
        <line x1="${xx.toFixed(1)}" y1="${padT + ph}" x2="${xx.toFixed(1)}" y2="${padT + ph + 5}" stroke="#64748b" />
        <text x="${xx.toFixed(1)}" y="${h - 18}" text-anchor="middle" font-size="10" font-weight="600" fill="#334155">${unit === "km/t" ? iv.toFixed(1) : Math.round(iv)}</text>
      `;
    }).join("");
  }

  let thresholdsSvg = "";
  if (showThresholds && !useStageIndexX) {
    const rawMarkers = [];
    analyzedList.forEach((item) => {
      const { analysis, color, isCurrent, shortTag } = item;
      if (analysis.lt1?.intensity) {
        rawMarkers.push({
          kind: "LT1",
          intensity: analysis.lt1.intensity,
          hr: analysis.lt1.hr,
          baseX: xPos(analysis.lt1.intensity),
          color,
          isCurrent,
          shortTag,
          dash: "5 3"
        });
      }
      if (analysis.lt2?.intensity) {
        rawMarkers.push({
          kind: "LT2",
          intensity: analysis.lt2.intensity,
          hr: analysis.lt2.hr,
          baseX: xPos(analysis.lt2.intensity),
          color,
          isCurrent,
          shortTag,
          dash: ""
        });
      }
    });

    rawMarkers.sort((a, b) => a.baseX - b.baseX || Number(b.isCurrent) - Number(a.isCurrent));
    const lineClusters = [];
    for (const mk of rawMarkers) {
      if (mk.baseX < padL - 4 || mk.baseX > w - padR + 4) continue;
      const lastCluster = lineClusters[lineClusters.length - 1];
      if (lastCluster && Math.abs(mk.baseX - lastCluster.centerX) <= 8) {
        lastCluster.items.push(mk);
      } else {
        lineClusters.push({ centerX: mk.baseX, items: [mk] });
      }
    }

    for (const cl of lineClusters) {
      const cnt = cl.items.length;
      cl.items.forEach((mk, idx) => {
        const offsetPx = cnt > 1 ? (idx - (cnt - 1) / 2) * 4.5 : 0;
        mk.drawX = Math.max(padL, Math.min(w - padR, mk.baseX + offsetPx));
      });
    }

    const validMarkers = lineClusters.flatMap((c) => c.items);
    validMarkers.sort((a, b) => a.drawX - b.drawX);
    const laneRightEdges = [];

    for (const mk of validMarkers) {
      const valStr = unit === "km/t" ? mk.intensity.toFixed(1) : Math.round(mk.intensity);
      mk.badgeText = `${mk.kind} ${mk.shortTag}: ${valStr}${mk.hr ? ` (${Math.round(mk.hr)})` : ""}`;
      mk.badgeWidth = Math.max(66, mk.badgeText.length * 5.5 + 12);
      const leftEdge = mk.drawX - mk.badgeWidth / 2;
      const rightEdge = mk.drawX + mk.badgeWidth / 2;

      let chosenLane = 0;
      while (chosenLane < 3 && laneRightEdges[chosenLane] !== undefined && leftEdge < laneRightEdges[chosenLane] + 6) {
        chosenLane++;
      }
      mk.lane = chosenLane;
      laneRightEdges[chosenLane] = rightEdge;
    }

    thresholdsSvg = validMarkers.map((mk) => {
      const sw = mk.isCurrent ? 2.2 : 1.6;
      const op = mk.isCurrent ? 0.85 : 0.65;
      const badgeY = padT - 18 - (mk.lane % 3) * 18;
      const bx = Math.max(4, Math.min(w - mk.badgeWidth - 4, mk.drawX - mk.badgeWidth / 2));

      return `
        <g class="cmp-th-marker">
          <line x1="${mk.drawX.toFixed(1)}" y1="${(badgeY + 14).toFixed(1)}" x2="${mk.drawX.toFixed(1)}" y2="${(padT + ph).toFixed(1)}"
                stroke="${mk.color}" stroke-width="${sw}" stroke-opacity="${op}" ${mk.dash ? `stroke-dasharray="${mk.dash}"` : ""} />
          <rect x="${bx.toFixed(1)}" y="${badgeY.toFixed(1)}" width="${mk.badgeWidth.toFixed(1)}" height="15" rx="4"
                fill="${mk.isCurrent ? mk.color : "#ffffff"}" stroke="${mk.color}" stroke-width="1.4" />
          <text x="${(bx + mk.badgeWidth / 2).toFixed(1)}" y="${(badgeY + 10.6).toFixed(1)}"
                text-anchor="middle" font-size="8.8" font-weight="800" fill="${mk.isCurrent ? "#ffffff" : mk.color}">
            ${esc(mk.badgeText)}
          </text>
        </g>`;
    }).join("");
  }

  const ordered = [...analyzedList].sort((a, b) => Number(a.isCurrent) - Number(b.isCurrent));

  const curvesSvg = ordered.map(({ analysis, color, strokeWidth, opacity, isCurrent }) => {
    const steps = (analysis.enrichedSteps || []).filter((s) => !s.isIncomplete && (useStageIndexX || toFiniteNum(s.intensity) !== null));
    let out = "";

    if (showVo2) {
      const vo2Pts = steps
        .map((s, idx) => ({ x: xOfStep(s, idx), val: s.metrics?.vo2Lmin }))
        .filter((p) => typeof p.val === "number" && p.val > 0)
        .map((p) => ({ ...p, y: yVo2(p.val) }));
      if (vo2Pts.length >= 2) {
        out += `<polyline fill="none" stroke="${color}" stroke-width="${(strokeWidth - 0.3).toFixed(1)}" stroke-opacity="${opacity}" stroke-dasharray="${isPureMaxKind ? "" : "2.5 3"}" points="${vo2Pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}" />`;
      }
      out += vo2Pts.map((p) => {
        const sz = isCurrent ? 4.4 : 3.5;
        const tri = `${p.x.toFixed(1)},${(p.y - sz).toFixed(1)} ${(p.x - sz).toFixed(1)},${(p.y + sz * 0.8).toFixed(1)} ${(p.x + sz).toFixed(1)},${(p.y + sz * 0.8).toFixed(1)}`;
        return `<polygon points="${tri}" fill="${color}" fill-opacity="${opacity}" stroke="#fff" stroke-width="0.9"><title>VO2: ${p.val.toFixed(2)} L/min</title></polygon>`;
      }).join("");
    }

    if (showHr) {
      const hrPts = steps
        .map((s, idx) => ({ x: xOfStep(s, idx), hr: toFiniteNum(s.hr) }))
        .filter((p) => p.hr !== null && p.hr > 40)
        .map((p) => ({ ...p, y: yHr(p.hr) }));
      if (hrPts.length >= 2) {
        out += `<polyline fill="none" stroke="${color}" stroke-width="${(strokeWidth - 0.4).toFixed(1)}" stroke-opacity="${(opacity * 0.88).toFixed(2)}" stroke-dasharray="6 4" points="${hrPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}" />`;
      }
      out += hrPts.map((p) => {
        const half = isCurrent ? 3.3 : 2.6;
        return `<rect x="${(p.x - half).toFixed(1)}" y="${(p.y - half).toFixed(1)}" width="${(half * 2).toFixed(1)}" height="${(half * 2).toFixed(1)}" fill="${color}" fill-opacity="${opacity}" stroke="#fff" stroke-width="0.9"><title>Puls: ${Math.round(p.hr)} bpm</title></rect>`;
      }).join("");
    }

    if (showLactate) {
      const lacPts = steps
        .map((s, idx) => ({ x: xOfStep(s, idx), lac: toFiniteNum(s.lactate) }))
        .filter((p) => p.lac !== null)
        .map((p) => ({ ...p, y: yLac(p.lac) }));
      if (lacPts.length >= 2) {
        out += `<polyline fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-opacity="${opacity}" points="${lacPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}" />`;
      }
      out += lacPts.map((p) => `
        <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${isCurrent ? 4.6 : 3.6}" fill="${color}" fill-opacity="${opacity}" stroke="#fff" stroke-width="1.2">
          <title>Laktat: ${p.lac.toFixed(1)} mmol/L</title>
        </circle>
        ${isCurrent ? `<text x="${p.x.toFixed(1)}" y="${(p.y - 8).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="800" fill="${color}">${p.lac.toFixed(1)}</text>` : ""}
      `).join("");
    }

    return out;
  }).join("");

  return `
    <svg viewBox="0 0 ${w} ${h}" class="svg-chart" role="img" aria-label="Samlet sammenligningsgraf">
      ${gridSvg}
      ${thresholdsSvg}
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ph}" stroke="#64748b" />
      <line x1="${padL}" y1="${padT + ph}" x2="${w - padR}" y2="${padT + ph}" stroke="#64748b" />
      ${rightMode ? `<line x1="${w - padR}" y1="${padT}" x2="${w - padR}" y2="${padT + ph}" stroke="#64748b" />` : ""}
      ${curvesSvg}
      ${xTicksSvg}
      <text x="${padL + pw / 2}" y="${h - 3}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#475569">${useStageIndexX ? "Minut / Trin i maxtest" : `Intensitet (${esc(unit)})`}</text>
    </svg>`;
}

function svgSingleMetricTrendChart(points, opts = {}) {
  const color = opts.color || "#0284c7";
  const decimals = typeof opts.decimals === "number" ? opts.decimals : 1;
  const unitSuffix = opts.unitSuffix || "";
  const chartType = opts.chartType === "bar" ? "bar" : "line";
  const width = opts.width || 460;
  const height = opts.height || 185;

  const validPts = points.filter((p) => typeof p.val === "number" && Number.isFinite(p.val));
  if (validPts.length < 2) {
    return `<div class="help-text" style="padding:18px 8px;text-align:center;">For få målinger på dette nøgletal til at tegne udviklingsgraf.</div>`;
  }

  const vals = validPts.map((p) => p.val);
  const rawMin = Math.min(...vals);
  const rawMax = Math.max(...vals);
  const span = Math.max(rawMax - rawMin, Math.max(0.5, rawMax * 0.12));
  const yMin = chartType === "bar" ? Math.max(0, rawMin - span * 0.45) : Math.max(0, rawMin - span * 0.25);
  const yMax = rawMax + span * 0.24;
  const ySpan = Math.max(0.1, yMax - yMin);

  const padL = 42, padR = 20, padT = 24, padB = 42;
  const pw = width - padL - padR;
  const ph = height - padT - padB;
  const n = points.length;

  const xOf = (idx) => (n === 1 ? padL + pw / 2 : padL + (idx / (n - 1)) * pw);
  const barSlotW = pw / Math.max(1, n);
  const xCenterBar = (idx) => padL + (idx + 0.5) * barSlotW;
  const yOf = (v) => padT + ph - ((v - yMin) / ySpan) * ph;

  const yTicks = [yMin, yMin + ySpan * 0.5, yMax];
  const gridSvg = yTicks.map((t) => {
    const yy = yOf(t).toFixed(1);
    return `
      <line x1="${padL}" y1="${yy}" x2="${width - padR}" y2="${yy}" stroke="#e2e8f0" stroke-dasharray="3 3" />
      <text x="${padL - 6}" y="${(Number(yy) + 3.2).toFixed(1)}" text-anchor="end" font-size="9.2" fill="#64748b">${t.toFixed(decimals > 1 ? 1 : decimals)}</text>`;
  }).join("");

  let seriesSvg = "";
  if (chartType === "bar") {
    const bw = Math.max(18, Math.min(44, barSlotW * 0.54));
    seriesSvg = points.map((p, idx) => {
      const cx = xCenterBar(idx);
      if (typeof p.val !== "number" || !Number.isFinite(p.val)) {
        return `<text x="${cx.toFixed(1)}" y="${(padT + ph - 6).toFixed(1)}" text-anchor="middle" font-size="9.5" fill="#94a3b8">–</text>`;
      }
      const yy = yOf(p.val);
      const bh = Math.max(4, padT + ph - yy);
      const fillOp = p.isCurrent ? "1" : "0.78";
      const calRingColor = p.calFlag === "error" ? "#dc2626" : p.calFlag === "warning" ? "#d97706" : null;
      return `
        <g>
          <rect x="${(cx - bw / 2).toFixed(1)}" y="${yy.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="5" fill="${color}" fill-opacity="${fillOp}" stroke="${calRingColor || (p.isCurrent ? "#0f1d2d" : "none")}" stroke-width="${calRingColor ? "2.0" : (p.isCurrent ? "1.3" : "0")}" ${calRingColor ? 'stroke-dasharray="3 2"' : ""}>
            <title>${esc(p.label)} (${esc(p.date || "")}): ${p.val.toFixed(decimals)}${esc(unitSuffix)}${p.sub ? ` · ${esc(p.sub)}` : ""}${p.calNote ? ` · ⚠️ ${esc(p.calNote)}` : ""}</title>
          </rect>
          <text x="${cx.toFixed(1)}" y="${(yy - 5).toFixed(1)}" text-anchor="middle" font-size="10.2" font-weight="800" fill="${calRingColor || "#0f1d2d"}">${p.val.toFixed(decimals)}${calRingColor ? "⚠" : ""}</text>
        </g>`;
    }).join("");
  } else {
    const plotted = points
      .map((p, idx) => ({ ...p, x: xOf(idx), y: typeof p.val === "number" && Number.isFinite(p.val) ? yOf(p.val) : null }))
      .filter((p) => p.y !== null);

    const linePtsStr = plotted.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    const areaPtsStr = `${plotted[0].x.toFixed(1)},${(padT + ph).toFixed(1)} ${linePtsStr} ${plotted[plotted.length - 1].x.toFixed(1)},${(padT + ph).toFixed(1)}`;

    seriesSvg = `
      <polygon points="${areaPtsStr}" fill="${color}" fill-opacity="0.10" />
      <polyline fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" points="${linePtsStr}" />
      ${plotted.map((p) => {
        const calRingColor = p.calFlag === "error" ? "#dc2626" : p.calFlag === "warning" ? "#d97706" : null;
        return `
        <g>
          ${calRingColor ? `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="8.0" fill="none" stroke="${calRingColor}" stroke-width="1.6" stroke-dasharray="2.5 2" />` : ""}
          <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${p.isCurrent ? "5.2" : "4.2"}" fill="${color}" stroke="#ffffff" stroke-width="1.6">
            <title>${esc(p.label)} (${esc(p.date || "")}): ${p.val.toFixed(decimals)}${esc(unitSuffix)}${p.sub ? ` · ${esc(p.sub)}` : ""}${p.calNote ? ` · ⚠️ ${esc(p.calNote)}` : ""}</title>
          </circle>
          <text x="${p.x.toFixed(1)}" y="${(p.y - (calRingColor ? 10.5 : 8.5)).toFixed(1)}" text-anchor="middle" font-size="10.2" font-weight="800" fill="#0f1d2d">${p.val.toFixed(decimals)}</text>
        </g>`;
      }).join("")}`;
  }

  const xLabelsSvg = points.map((p, idx) => {
    const cx = chartType === "bar" ? xCenterBar(idx) : xOf(idx);
    const shortName = String(p.label || "").replace(/\s*[–-]\s*(Cykel|Løb).*$/i, "").trim() || `#${idx + 1}`;
    const shortDate = p.date ? String(p.date).slice(2) : "";
    return `
      <g>
        <text x="${cx.toFixed(1)}" y="${(padT + ph + 15).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="${p.isCurrent ? "800" : "700"}" fill="${p.isCurrent ? "#0f1d2d" : "#475569"}">${esc(shortName)}</text>
        ${shortDate ? `<text x="${cx.toFixed(1)}" y="${(padT + ph + 27).toFixed(1)}" text-anchor="middle" font-size="8.4" fill="#94a3b8">${esc(shortDate)}</text>` : ""}
      </g>`;
  }).join("");

  return `
    <svg viewBox="0 0 ${width} ${height}" class="svg-chart" role="img" aria-label="Udvikling i nøgletal">
      ${gridSvg}
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ph}" stroke="#cbd5e1" />
      <line x1="${padL}" y1="${padT + ph}" x2="${width - padR}" y2="${padT + ph}" stroke="#cbd5e1" />
      ${seriesSvg}
      ${xLabelsSvg}
    </svg>`;
}

function buildCyclingRiderProfileCompareCardHtml(visibleAnalyzed, athlete) {
  const hasCogganData = visibleAnalyzed.filter((x) => {
    const cp = x.analysis?.powerProfile?.cogganProfile;
    return cp && ((cp.sprint ? 1 : 0) + (cp.map5 ? 1 : 0) + (cp.ftp ? 1 : 0) >= 2);
  }).length >= 2;
  if (!hasCogganData) return "";

  const latestBasis = visibleAnalyzed[visibleAnalyzed.length - 1]?.analysis?.powerProfile?.cogganProfile?.basisLabel || "Coggan W/kg";
  const journeyChips = visibleAnalyzed
    .filter((x) => x.analysis?.powerProfile?.riderTypeShort)
    .map((x) => `
      <span class="cmp-rp-step-chip" style="border-color:${x.color};">
        <span class="cmp-color-dot" style="background:${x.color};"></span>
        <strong>${esc(String(x.test.label || "").replace(/\s*[–-]\s*Cykel.*$/i, ""))}:</strong>
        <span>${esc(x.analysis.powerProfile.riderTypeShort)}</span>
      </span>`)
    .join(`<span class="help-text" style="font-weight:800;">→</span>`);

  return `
    <div class="card mt-16">
      <div class="card-header" style="flex-wrap:wrap;gap:10px;">
        <div>
          <h2>🚴 Rytterprofil &amp; Coggan W/kg-udvikling fra test til test</h2>
          <p class="card-sub">Viser hvordan styrkeprofilen på tværs af Sprint, 5 min MAP og LT2 flytter sig for ${esc(athlete?.profile?.name || "rytteren")} — og om rytteren bevæger sig mod en anden ryttertype.</p>
        </div>
        <span class="badge badge-neutral">${esc(latestBasis)}</span>
      </div>
      <div class="card-body">
        ${journeyChips ? `<div class="cmp-rp-journey-strip mb-12">${journeyChips}</div>` : ""}
        <div class="grid-2col" style="gap:14px;">
          <div class="cmp-metric-chart-card">
            <div class="flex-between mb-6" style="gap:6px;flex-wrap:wrap;">
              <strong style="font-size:13px;color:#0f1d2d;">Coggan-profilkurve (6s Sprint → 5m MAP → LT2)</strong>
              <span class="help-text" style="font-size:10.5px;">Hældningen viser profiltypen</span>
            </div>
            ${svgCogganProfileCompareChart(visibleAnalyzed, { width: 500, height: 235 })}
          </div>
          <div class="cmp-metric-chart-card">
            <div class="flex-between mb-6" style="gap:6px;flex-wrap:wrap;">
              <strong style="font-size:13px;color:#0f1d2d;">Rytterprofil-rejse (Udholdenhed vs. Eksplosivitet)</strong>
              <span class="help-text" style="font-size:10.5px;">Pile følger kronologisk udvikling</span>
            </div>
            ${svgRiderProfileShiftChart(visibleAnalyzed, { width: 500, height: 235 })}
          </div>
        </div>
      </div>
    </div>`;
}

function buildPerMetricChartsSectionHtml(visibleAnalyzed, opts = {}) {
  const { athlete, isCycling, unit, isPureMaxKind } = opts;
  const chartType = opts.chartType === "bar" ? "bar" : "line";

  const metricDefs = [
    {
      title: "Kondital",
      vo2Sensitive: true,
      unitSuffix: " ml/kg/min",
      decimals: 1,
      color: "#0284c7",
      getVal: ({ analysis }) => analysis.kondital ?? analysis.deepPhysiology?.projectedKondital ?? null,
      getSub: ({ analysis }) => analysis.vo2MaxLmin ? `VO2max ${analysis.vo2MaxLmin.toFixed(2)} L/min` : ""
    },
    {
      title: "VO2max (absolut)",
      vo2Sensitive: true,
      unitSuffix: " L/min",
      decimals: 2,
      color: "#0f5c8a",
      getVal: ({ analysis }) => analysis.vo2MaxLmin ?? null,
      getSub: ({ analysis }) => analysis.kondital ? `${analysis.kondital.toFixed(1)} ml/kg/min` : ""
    }
  ];

  if (!isPureMaxKind) {
    metricDefs.push(
      {
        title: isCycling ? "LT1 (Aerob tærskel · W/kg)" : `LT1 (Aerob tærskel · ${unit})`,
        unitSuffix: isCycling ? " W/kg" : ` ${unit}`,
        decimals: isCycling ? 2 : 1,
        color: "#0284c7",
        getVal: ({ analysis }) => isCycling ? (analysis.powerProfile?.lt1Wkg ?? null) : (analysis.lt1?.intensity ?? null),
        getSub: ({ analysis }) => isCycling && analysis.lt1?.intensity ? `${Math.round(analysis.lt1.intensity)} W` : (analysis.lt1?.hr ? `${Math.round(analysis.lt1.hr)} bpm` : "")
      },
      {
        title: isCycling ? "LT2 (~FTP · W/kg)" : `LT2 (Anaerob tærskel · ${unit})`,
        unitSuffix: isCycling ? " W/kg" : ` ${unit}`,
        decimals: isCycling ? 2 : 1,
        color: "#059669",
        getVal: ({ analysis }) => isCycling ? (analysis.powerProfile?.lt2Wkg ?? null) : (analysis.lt2?.intensity ?? null),
        getSub: ({ analysis }) => isCycling && analysis.lt2?.intensity ? `${Math.round(analysis.lt2.intensity)} W` : (analysis.lt2?.hr ? `${Math.round(analysis.lt2.hr)} bpm` : "")
      }
    );
  }

  if (isCycling) {
    metricDefs.push(
      {
        title: "5 min All-Out (MAP · W/kg)",
        unitSuffix: " W/kg",
        decimals: 2,
        color: "#d97706",
        getVal: ({ analysis }) => analysis.powerProfile?.map5MinWkg ?? null,
        getSub: ({ analysis }) => analysis.powerProfile?.map5MinWatt ? `${Math.round(analysis.powerProfile.map5MinWatt)} W` : ""
      },
      {
        title: "Bedste Sprint (W/kg)",
        unitSuffix: " W/kg",
        decimals: 2,
        color: "#7c3aed",
        getVal: ({ analysis }) => analysis.powerProfile?.bestAvgSprintWkg ?? analysis.powerProfile?.bestPeakWkg ?? null,
        getSub: ({ analysis }) => {
          const w = analysis.powerProfile?.bestAvgSprintWatt ?? analysis.powerProfile?.bestPeakWatt;
          return w ? `${Math.round(w)} W` : "";
        }
      }
    );
  }

  if (!isPureMaxKind) {
    metricDefs.push({
      title: isCycling ? "Bruttoeffektivitet (GE %)" : "Gns. Løbeøkonomi (ml/kg/km)",
      vo2Sensitive: true,
      unitSuffix: isCycling ? " %" : " ml/kg/km",
      decimals: isCycling ? 1 : 0,
      color: "#0d9488",
      lowerIsBetter: !isCycling,
      getVal: ({ analysis }) => analysis.meanEconomy ?? null,
      getSub: () => ""
    });
  }

  const cardsHtml = metricDefs.map((def) => {
    const pts = visibleAnalyzed.map((item) => {
      const diag = item.analysis?.dataDiagnostics || {};
      const cal = diag.calibrationAnomaly;
      const rqErr = diag.rqAnomaly?.hasAnomaly && diag.rqAnomaly.severity === "error";
      let calFlag = null;
      let calNote = "";
      if (def.vo2Sensitive) {
        if (cal?.hasAnomaly) {
          calFlag = cal.severity === "error" ? "error" : "warning";
          calNote = cal.title || "Mulig kalibreringsforskydning";
        } else if (rqErr) {
          calFlag = "error";
          calNote = "Rød RQ-fejl på maxtest (mulig maskelækage / CO2-fejl)";
        }
      }
      return {
        label: item.test.label,
        date: item.test.date,
        isCurrent: item.isCurrent,
        val: def.getVal(item),
        sub: def.getSub(item),
        calFlag,
        calNote
      };
    });
    const valid = pts.filter((p) => typeof p.val === "number" && Number.isFinite(p.val));
    if (valid.length < 2) return "";

    const firstVal = valid[0].val;
    const lastVal = valid[valid.length - 1].val;
    const diff = lastVal - firstVal;
    const isGood = def.lowerIsBetter ? diff < 0 : diff > 0;
    const diffBadge = Math.abs(diff) < 0.005
      ? `<span class="badge badge-neutral">±0${esc(def.unitSuffix)}</span>`
      : `<span class="badge ${isGood ? "badge-success" : "badge-warning"}">${diff > 0 ? "+" : ""}${diff.toFixed(def.decimals)}${esc(def.unitSuffix)}</span>`;

    return `
      <div class="cmp-metric-chart-card">
        <div class="flex-between mb-6" style="gap:8px;flex-wrap:wrap;">
          <strong style="font-size:13px;color:#0f1d2d;">${esc(def.title)}</strong>
          <div style="display:inline-flex;align-items:center;gap:6px;">
            <span class="help-text" style="font-size:10.5px;">Samlet Δ:</span>
            ${diffBadge}
          </div>
        </div>
        ${svgSingleMetricTrendChart(pts, {
          color: def.color,
          decimals: def.decimals,
          unitSuffix: def.unitSuffix,
          chartType,
          width: 460,
          height: 185
        })}
      </div>`;
  }).filter(Boolean).join("");

  if (!cardsHtml) return "";

  const calFlagCnt = visibleAnalyzed.filter((x) => {
    const d = x.analysis?.dataDiagnostics;
    return Boolean(d?.calibrationAnomaly?.hasAnomaly || (d?.rqAnomaly?.hasAnomaly && d.rqAnomaly.severity === "error"));
  }).length;
  const distinctGasSet = new Set(visibleAnalyzed.map((x) => String(x.test?.equipment?.gasAnalyzer || "").trim()).filter(Boolean));
  const jumpCalBadgeHtml = calFlagCnt > 0
    ? `<a href="#cmpCalibrationReviewCard" class="badge badge-warning no-print" style="text-decoration:none;cursor:pointer;" title="Hop ned til kalibrerings- og udstyrsgennemgangen">🔬 ${calFlagCnt} ${calFlagCnt === 1 ? "test" : "tests"} med kalibrerings-obs ↓</a>`
    : distinctGasSet.size >= 2
    ? `<a href="#cmpCalibrationReviewCard" class="badge badge-warning no-print" style="text-decoration:none;cursor:pointer;" title="Hop ned til kalibrerings- og udstyrsgennemgangen">🔬 Maskinskift mellem tests ↓</a>`
    : `<a href="#cmpCalibrationReviewCard" class="badge badge-success no-print" style="text-decoration:none;cursor:pointer;" title="Hop ned til kalibrerings- og udstyrsgennemgangen">🔬 Kalibreringstjek ↓</a>`;

  return `
    <div class="card mt-16">
      <div class="card-header" style="flex-wrap:wrap;gap:10px;">
        <div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <h2>Udvikling pr. nøgletal — ${esc(athlete?.profile?.name || "Udøver")}</h2>
            ${jumpCalBadgeHtml}
          </div>
          <p class="card-sub">Én dedikeret graf pr. nøgletal på tværs af de valgte tests (sorteret kronologisk fra ældste til nyeste).${
            visibleAnalyzed.some((x) => x.analysis?.dataDiagnostics?.calibrationAnomaly?.hasAnomaly || (x.analysis?.dataDiagnostics?.rqAnomaly?.hasAnomaly && x.analysis.dataDiagnostics.rqAnomaly.severity === "error"))
              ? ' <span style="color:#b45309;font-weight:700;">Stiplet ring omkring datapunkt = mulig kalibrerings-/RQ-forskydning (se gennemgang herunder).</span>'
              : ""
          }</p>
        </div>
        <div class="cmp-pills-group no-print" role="group" aria-label="Vælg graftype for nøgletal">
          <button type="button" class="cmp-layer-chip cmp-mchart-type-btn ${chartType === "line" ? "active" : ""}" data-mchart="line">📈 Linjediagram</button>
          <button type="button" class="cmp-layer-chip cmp-mchart-type-btn ${chartType === "bar" ? "active" : ""}" data-mchart="bar">📊 Søjlediagram</button>
        </div>
      </div>
      <div class="card-body">
        <div class="cmp-metric-charts-grid">
          ${cardsHtml}
        </div>
      </div>
    </div>`;
}

function buildCompareCalibrationReviewCardHtml(visibleAnalyzed, { athlete, isCycling, isPureMaxKind, canJumpToTest = false } = {}) {
  if (!Array.isArray(visibleAnalyzed) || visibleAnalyzed.length < 2) return "";

  const meanNum = (arr) => {
    const c = (arr || []).filter((v) => typeof v === "number" && Number.isFinite(v));
    return c.length ? c.reduce((a, b) => a + b, 0) / c.length : null;
  };

  // Inspect each test
  const rows = visibleAnalyzed.map((item) => {
    const { test, analysis, color, isCurrent } = item;
    const diag = analysis?.dataDiagnostics || {};
    const cal = diag.calibrationAnomaly || {};
    const cm = cal.metrics || {};
    const rqErr = Boolean(diag.rqAnomaly?.hasAnomaly && diag.rqAnomaly.severity === "error");
    const hrErr = Boolean(diag.hrAnomaly?.hasAnomaly);

    const gas = String(test.equipment?.gasAnalyzer || "").trim() || "Ikke angivet";
    const meter = String(test.equipment?.lactateMeter || "").trim() || "Ikke angivet";
    const tester = String(test.equipment?.tester || "").trim() || "";

    const econ = typeof cm.aeroGePct === "number"
      ? cm.aeroGePct
      : (typeof cm.runEconMlKgKm === "number" ? cm.runEconMlKgKm : (typeof analysis?.meanEconomy === "number" ? analysis.meanEconomy : null));
    const slope = typeof cm.slopeMlPerW === "number" ? cm.slopeMlPerW : null;
    const slopeR2 = typeof cm.slopeR2 === "number" ? cm.slopeR2 : null;
    const acsmDev = typeof cm.acsmDevPct === "number" ? cm.acsmDevPct : null;

    let statusSeverity = "ok"; // 'ok' | 'warning' | 'error'
    let statusBadge = "Normal kalibrering";
    const notes = [];

    if (cal.hasAnomaly) {
      statusSeverity = cal.severity === "error" ? "error" : "warning";
      if (isCycling) {
        statusBadge = cal.direction === "low_vo2_or_high_watt" ? "Lav VO2 / høj Watt" : "Høj VO2 / lav Watt";
        notes.push(
          cal.direction === "low_vo2_or_high_watt"
            ? "Lavt målt O2-krav pr. Watt — mulig maskelækage eller for højt viste watt på ergometer."
            : "Høj ΔVO2/ΔW og/eller lav GE% — ergometeret kan vise for lave watt, eller iltmaskinen måler VO2/flow til den høje side."
        );
      } else {
        statusBadge = cal.direction === "low_vo2_or_high_watt" ? "Lavt O2-krav" : "Høj løbeøkon. / VO2";
        notes.push(
          cal.direction === "low_vo2_or_high_watt"
            ? "Usædvanligt lavt VO2-krav — tjek masketæthed, indtastet vægt eller båndhastighed."
            : "Meget højt iltkrav pr. km/t — hvis VO2 er overvurderet (eller vægt tastet for lavt), trækkes konditallet kunstigt op."
        );
      }
    }

    if (rqErr) {
      statusSeverity = "error";
      if (!cal.hasAnomaly) statusBadge = "Rød RQ-fejl";
      const prq = typeof analysis?.peakRq === "number" ? analysis.peakRq.toFixed(2) : "lav";
      notes.push(`Rød RQ-advarsel på maxdelen (top-RQ ${prq}) — tjek for utæt maske, CO2-sensor eller tidligt stop.`);
    }

    if (hrErr) {
      if (statusSeverity === "ok") {
        statusSeverity = "warning";
        statusBadge = "Puls-udfald";
      }
      notes.push("Puls-anomali registreret på testen (påvirker kun puls/puls-zoner, ikke VO2 eller watt/fart).");
    }

    if (!notes.length) {
      notes.push(
        isPureMaxKind
          ? "Ingen RQ- eller puls-anomalier registreret på maxtesten."
          : (isCycling
              ? "GE% og VO2/Watt-forhold ligger inden for forventet fysiologisk normalområde."
              : "Løbeøkonomi og iltkrav pr. km/t ligger inden for forventet normalområde.")
      );
    }

    return {
      test,
      analysis,
      color,
      isCurrent,
      gas,
      meter,
      tester,
      econ,
      slope,
      slopeR2,
      acsmDev,
      calHasAnomaly: Boolean(cal.hasAnomaly),
      rqErr,
      hrErr,
      statusSeverity,
      statusBadge,
      noteText: notes.join(" ")
    };
  });

  // Synthesize cross-test comparability insights
  const insights = [];
  const distinctGas = Array.from(new Set(rows.map((r) => r.gas).filter((g) => g !== "Ikke angivet")));
  const distinctMeters = Array.from(new Set(rows.map((r) => r.meter).filter((m) => m !== "Ikke angivet")));

  // 1) Gas analyzer switch across the compared tests
  if (distinctGas.length >= 2) {
    const perGasSummary = distinctGas.map((g) => {
      const gRows = rows.filter((r) => r.gas === g);
      const mEcon = meanNum(gRows.map((r) => r.econ));
      const econPart = mEcon !== null
        ? (isCycling ? ` (gns. ${mEcon.toFixed(1)}% GE)` : ` (gns. ${Math.round(mEcon)} ml/kg/km)`)
        : "";
      return `<strong>${esc(g)}</strong>: ${gRows.length} ${gRows.length === 1 ? "test" : "tests"}${econPart}`;
    }).join(" vs. ");

    insights.push({
      severity: "warning",
      title: "Skift af iltmaskine på tværs af de sammenlignede tests",
      detail: `Testsene er kørt på forskellige gasanalysatorer (${perGasSummary}). Et maskinskift giver ofte et systematisk niveauskift i både VO2max/kondital og beregnet ${isCycling ? "bruttoeffektivitet (GE%)" : "løbeøkonomi"} — sammenlign derfor også selve præstationstallene (${isCycling ? "LT1/LT2-watt og 5 min All-Out watt" : "LT1/LT2-hastighed i km/t"}) direkte.`
    });
  }

  // 2) Lactate meter switch
  if (!isPureMaxKind && distinctMeters.length >= 2) {
    insights.push({
      severity: "info",
      title: "Skift af laktatmåler mellem tests",
      detail: `Der er brugt forskellige laktatmålere (${distinctMeters.map((m) => `<strong>${esc(m)}</strong>`).join(" vs. ")}). Forskellige håndholdte målere kan ligge ~0,3–0,6 mmol/L forskudt i absolut niveau, så kurvens knæk og stigning over testens egen bundlinje (visuel LT1/LT2 og Bsln + Δ) altid bør vægtes frem for rå laktatniveauer.`
    });
  }

  // 3) Large economy / slope shift across this athlete's tests
  const validEcons = rows.map((r) => r.econ).filter((v) => typeof v === "number" && Number.isFinite(v));
  if (validEcons.length >= 2) {
    const minE = Math.min(...validEcons);
    const maxE = Math.max(...validEcons);
    const spanE = maxE - minE;

    if (isCycling && spanE >= 1.6) {
      const flaggedNames = rows.filter((r) => r.calHasAnomaly).map((r) => r.test.label);
      insights.push({
        severity: flaggedNames.length ? "warning" : "info",
        title: `Stor spredning i bruttoeffektivitet mellem tests (${minE.toFixed(1)}% – ${maxE.toFixed(1)}% GE, spænd ${spanE.toFixed(1)} %-point)`,
        detail: `Hos samme rytter ændrer reel mekanisk GE% sig normalt kun ~0,5–1,2 %-point over en sæson. Et udsving på ${spanE.toFixed(1)} %-point${flaggedNames.length ? ` (kalibreringsflag på ${flaggedNames.join(", ")})` : ""} tyder på kalibreringsforskydning i ergometerets watt eller gasanalysatorens VO2-flow — på tests med lav GE% / høj ΔVO2/ΔW vil VO2max og kondital fremstå relativt højere ift. trådte watt.`
      });
    } else if (!isCycling && spanE >= 15) {
      const flaggedNames = rows.filter((r) => r.calHasAnomaly).map((r) => r.test.label);
      insights.push({
        severity: flaggedNames.length ? "warning" : "info",
        title: `Stor variation i målt løbeøkonomi (${Math.round(minE)} – ${Math.round(maxE)} ml/kg/km, spænd ${Math.round(spanE)} ml/kg/km)`,
        detail: `Et udsving på ${Math.round(spanE)} ml/kg/km mellem tests${flaggedNames.length ? ` (flag på ${flaggedNames.join(", ")})` : ""} kan enten afspejle reel teknisk/muskulær ændring, ændret sko/hældning eller en VO2-kalibreringsforskydning. Husk at en for højt målt VO2 både giver dårligere (højere) løbeøkonomi-tal og et kunstigt højt kondital, mens LT2-farten på båndet er upåvirket af iltmaskinen.`
      });
    }
  }

  // 4) Flagged tests without large span (e.g. ALL cycling tests equally shifted on an uncalibrated SRM ergometer!)
  const calFlaggedCount = rows.filter((r) => r.calHasAnomaly).length;
  if (calFlaggedCount > 0 && !insights.some((i) => i.title.startsWith("Stor "))) {
    if (calFlaggedCount === rows.length && isCycling) {
      const avgSlope = meanNum(rows.map((r) => r.slope));
      insights.push({
        severity: "warning",
        title: `Ensartet kalibreringsforskydning på tværs af alle ${rows.length} cykeltests`,
        detail: `Samtlige valgte tests viser forhøjet VO2/Watt-forhold${avgSlope ? ` (gns. ΔVO2/ΔW ${avgSlope.toFixed(1)} mL/W)` : ""}. Hvis alle tests er kørt på samme ukalibrerede cykelergometer (med ensartet watt-offset), er den indbyrdes udvikling fra test til test stadig brugbar — men de absolutte watt/GE%-tal ligger forskudt ift. landevejen.`
      });
    } else {
      const fNames = rows.filter((r) => r.calHasAnomaly).map((r) => r.test.label).join(", ");
      insights.push({
        severity: "warning",
        title: `Kalibrerings- eller økonomi-afvigelse på ${calFlaggedCount} af ${rows.length} tests`,
        detail: `Vær ekstra opmærksom ved tolkning af VO2max, kondital og økonomi på: ${fNames} (markeret med stiplet ring på nøgletalsgraferne ovenfor).`
      });
    }
  }

  const anyErr = rows.some((r) => r.statusSeverity === "error");
  const anyWarn = rows.some((r) => r.statusSeverity === "warning") || insights.some((i) => i.severity === "warning");

  const headerBadge = anyErr
    ? `<span class="badge badge-error">🚨 ${calFlaggedCount + rows.filter((r) => r.rqErr && !r.calHasAnomaly).length} med kalibrerings-/RQ-fejl</span>`
    : anyWarn
    ? `<span class="badge badge-warning">⚠️ Vær obs på udstyr / kalibrering</span>`
    : `<span class="badge badge-success">✅ Ensartet kalibrering på alle ${rows.length} tests</span>`;

  const insightsHtml = insights.length
    ? `<div class="cmp-cal-insights-stack mb-12">
        ${insights.map((ins) => `
          <div class="cmp-cal-insight-item ${ins.severity === "warning" ? "is-warn" : "is-info"}">
            <strong>${ins.severity === "warning" ? "⚠️ " : "ℹ️ "}${ins.title}:</strong>
            <span>${ins.detail}</span>
          </div>`).join("")}
       </div>`
    : `<div class="cmp-cal-insight-item is-ok mb-12">
         <strong>✅ Ingen tegn på kalibreringsdrift eller udstyrsskift:</strong>
         <span>Alle ${rows.length} valgte tests for ${esc(athlete?.profile?.name || "udøveren")} har konsistent udstyr og realistiske fysiologiske kontrolmål — udviklingen på graferne ovenfor kan tolkes direkte.</span>
       </div>`;

  const tableRowsHtml = rows.map((r) => {
    const bCls = r.statusSeverity === "error" ? "badge-error" : r.statusSeverity === "warning" ? "badge-warning" : "badge-success";
    const econTxt = typeof r.econ === "number"
      ? (isCycling ? `${r.econ.toFixed(1)} % GE` : `${Math.round(r.econ)} ml/kg/km`)
      : "–";
    const slopeOrMetaTxt = isCycling
      ? (r.slope !== null ? `${r.slope.toFixed(1)} mL/W${r.slopeR2 !== null ? ` (R² ${r.slopeR2.toFixed(2)})` : ""}` : "–")
      : `${r.test.sessionMetrics?.weightKg ?? "–"} kg${typeof r.analysis?.submaxStepIncline === "number" ? ` · ${r.analysis.submaxStepIncline}%` : ""}`;
    const acsmTxt = r.acsmDev !== null ? `${r.acsmDev > 0 ? "+" : ""}${Math.round(r.acsmDev)}%` : "–";

    return `
      <tr>
        <td>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="cmp-color-dot" style="background:${r.color};"></span>
            <strong>${esc(r.test.label || "Test")}</strong>
            ${r.isCurrent ? `<span class="badge badge-success" style="font-size:9px;padding:1px 5px;">Aktiv</span>` : ""}
          </div>
          <div class="help-text mono" style="font-size:10.5px;">${esc(r.test.date || "–")}</div>
        </td>
        <td class="help-text" style="font-size:11.5px;">
          <div><strong>${esc(r.gas)}</strong></div>
          <div>${esc(r.meter)}${r.tester ? ` · ${esc(r.tester)}` : ""}</div>
        </td>
        <td class="mono"><strong>${econTxt}</strong></td>
        <td class="mono">${slopeOrMetaTxt}</td>
        <td class="mono">${acsmTxt}</td>
        <td>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <span class="badge ${bCls}">${esc(r.statusBadge)}</span>
            ${canJumpToTest ? `<button type="button" class="btn btn-ghost btn-xs cmp-jump-analysis-btn no-print" data-tid="${esc(r.test.id)}" title="Åbn denne test på Analyse-fanen">Åbn i Analyse ↗</button>` : ""}
          </div>
          <div class="help-text mt-4" style="font-size:11px;line-height:1.35;color:#334155;">${esc(r.noteText)}</div>
        </td>
      </tr>`;
  }).join("");

  return `
    <div id="cmpCalibrationReviewCard" class="card mt-16">
      <div class="card-header" style="flex-wrap:wrap;gap:10px;">
        <div>
          <h2>🔬 Kalibrerings- &amp; Sammenligningsvurdering på tværs af tests</h2>
          <p class="card-sub">Gennemgår automatisk de valgte tests for udstyrsskift, VO2/Watt-hældning, økonomi og ACSM-afvigelse, så du kan se om udsving på graferne skyldes fysiologi eller kalibrering.</p>
        </div>
        ${headerBadge}
      </div>
      <div class="card-body">
        ${insightsHtml}
        <div class="table-responsive">
          <table class="data-table">
            <thead>
              <tr>
                <th>Test &amp; Dato</th>
                <th>Udstyr (Ilt · Laktat)</th>
                <th>${isCycling ? "Aerob / Gns. GE %" : "Løbeøkonomi"}</th>
                <th>${isCycling ? "ΔVO2/ΔWatt (normal 9,5–11,5)" : "Vægt &amp; Hældning"}</th>
                <th>ACSM-afv.</th>
                <th>Kalibreringsvurdering &amp; betydning for graferne</th>
              </tr>
            </thead>
            <tbody>
              ${tableRowsHtml}
            </tbody>
          </table>
        </div>
      </div>
    </div>`;
}

function esc(s) {
  return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}


function getPureMaxDurationSec(test, analysis) {
  const sArr = Array.isArray(test?.innocor?.series) ? test.innocor.series : [];
  if (sArr.length >= 3) {
    let peakIdx = 0;
    for (let i = 1; i < sArr.length; i++) {
      if ((Number(sArr[i].vo2Lmin) || 0) >= (Number(sArr[peakIdx].vo2Lmin) || 0)) peakIdx = i;
    }
    let endIdx = peakIdx;
    const peakV = Number(sArr[peakIdx]?.vo2Lmin) || 0;
    while (endIdx + 1 < sArr.length && (Number(sArr[endIdx + 1]?.vo2Lmin) || 0) >= peakV * 0.88) {
      endIdx++;
    }
    const sec = Number(sArr[endIdx]?.sec);
    if (Number.isFinite(sec) && sec > 0) return sec;
  }
  const stCount = (analysis?.enrichedSteps || []).filter((s) => !s.isIncomplete).length;
  return stCount > 0 ? stCount * 60 : null;
}

function buildPureMaxContinuousOverlayCardHtml(analyzedList) {
  const withSeries = (analyzedList || []).filter(({ test }) => Array.isArray(test?.innocor?.series) && test.innocor.series.length >= 5);
  if (withSeries.length < 2) return "";

  const w = 1020, h = 320;
  const padL = 54, padR = 58, padT = 26, padB = 40;
  const pw = w - padL - padR, ph = h - padT - padB;

  const seriesData = withSeries.map((item) => {
    const raw = item.test.innocor.series.filter((pt) => Number.isFinite(Number(pt.sec)) && typeof pt.vo2Lmin === "number" && pt.vo2Lmin > 0.2);
    const durSec = getPureMaxDurationSec(item.test, item.analysis) || (raw[raw.length - 1]?.sec ?? 60);
    // Clip post-exhaustion washout tail (> durSec + 20s) so exhaustion cutoff is crisp
    const activePts = raw.filter((pt) => Number(pt.sec) <= durSec + 20);
    return { ...item, pts: activePts.length >= 3 ? activePts : raw, durSec };
  });

  const maxSec = Math.max(120, ...seriesData.flatMap((d) => d.pts.map((p) => Number(p.sec) || 0)));
  const allVo2 = seriesData.flatMap((d) => d.pts.map((p) => Number(p.vo2Lmin) || 0));
  const maxVo2 = Math.ceil(Math.max(3.5, ...allVo2) * 1.1 * 2) / 2;
  const allHr = seriesData.flatMap((d) => d.pts.map((p) => Number(p.hr) || 0).filter((v) => v > 50));
  const minHr = allHr.length ? Math.floor(Math.max(70, Math.min(...allHr) - 10) / 10) * 10 : 100;
  const maxHr = allHr.length ? Math.ceil((Math.max(...allHr) + 6) / 5) * 5 : 205;
  const spanHr = Math.max(25, maxHr - minHr);

  const xSec = (s) => padL + (Math.max(0, s) / maxSec) * pw;
  const yVo2 = (v) => padT + ph - (v / maxVo2) * ph;
  const yHr = (hr) => padT + ph - ((hr - minHr) / spanHr) * ph;

  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const yy = padT + ph - f * ph;
    return `
      <line x1="${padL}" y1="${yy.toFixed(1)}" x2="${w - padR}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" />
      <text x="${padL - 7}" y="${(yy + 3.5).toFixed(1)}" text-anchor="end" font-size="9.5" font-weight="600" fill="#0f5c8a">${(f * maxVo2).toFixed(1)} L</text>
      ${allHr.length ? `<text x="${w - padR + 7}" y="${(yy + 3.5).toFixed(1)}" text-anchor="start" font-size="9.5" font-weight="600" fill="#64748b">${Math.round(minHr + f * spanHr)} bpm</text>` : ""}
    `;
  }).join("");

  const xTicks = [];
  const stepSec = maxSec > 720 ? 120 : 60;
  for (let s = 0; s <= maxSec; s += stepSec) {
    const xx = xSec(s);
    const lbl = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    xTicks.push(`
      <line x1="${xx.toFixed(1)}" y1="${padT + ph}" x2="${xx.toFixed(1)}" y2="${padT + ph + 4}" stroke="#64748b" />
      <text x="${xx.toFixed(1)}" y="${h - 15}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#334155">${lbl}</text>
    `);
  }

  const curvesSvg = seriesData.map(({ test, color, pts, durSec }) => {
    const vo2Poly = pts.map((p) => `${xSec(p.sec).toFixed(1)},${yVo2(p.vo2Lmin).toFixed(1)}`).join(" ");
    const hrPts = pts.filter((p) => Number(p.hr) > 50);
    const hrPoly = hrPts.length >= 3 ? hrPts.map((p) => `${xSec(p.sec).toFixed(1)},${yHr(p.hr).toFixed(1)}`).join(" ") : "";
    const peakPt = pts.reduce((best, p) => (p.vo2Lmin > (best?.vo2Lmin || 0) ? p : best), pts[0]);
    const mmss = `${String(Math.floor(durSec / 60)).padStart(2, "0")}:${String(Math.round(durSec % 60)).padStart(2, "0")}`;
    return `
      ${hrPoly ? `<polyline fill="none" stroke="${color}" stroke-width="1.6" stroke-opacity="0.55" stroke-dasharray="4 3" points="${hrPoly}" />` : ""}
      <polyline fill="none" stroke="${color}" stroke-width="2.5" points="${vo2Poly}" />
      ${peakPt ? `<circle cx="${xSec(peakPt.sec).toFixed(1)}" cy="${yVo2(peakPt.vo2Lmin).toFixed(1)}" r="4.2" fill="${color}" stroke="#fff" stroke-width="1.3" />` : ""}
      <line x1="${xSec(durSec).toFixed(1)}" y1="${padT}" x2="${xSec(durSec).toFixed(1)}" y2="${padT + ph}" stroke="${color}" stroke-width="1.2" stroke-opacity="0.4" stroke-dasharray="2 3" />
      <text x="${xSec(durSec).toFixed(1)}" y="${padT + 11}" text-anchor="middle" font-size="8.8" font-weight="800" fill="${color}">${esc(test.date || test.label || "")} (${mmss})</text>
    `;
  }).join("");

  return `
    <div class="card mt-16">
      <div class="card-header">
        <div>
          <h2>10-sekunders opbygnings-overlay (Start vs. Slut over testtid)</h2>
          <span class="help-text">Fuldt optrukket = <strong>VO2 (L/min)</strong> · Stiplet = <strong>Puls (bpm)</strong> · Lodret markør = <strong>Tid til udmattelse</strong></span>
        </div>
      </div>
      <div class="card-body">
        <svg viewBox="0 0 ${w} ${h}" class="svg-chart" role="img" aria-label="10-sekunders VO2 og puls sammenligning over testtid">
          ${grid}
          <line x1="${padL}" y1="${padT + ph}" x2="${w - padR}" y2="${padT + ph}" stroke="#64748b" />
          ${curvesSvg}
          ${xTicks.join("")}
          <text x="${padL + pw / 2}" y="${h - 2}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#475569">Testtid (mm:ss)</text>
        </svg>
      </div>
    </div>`;
}
