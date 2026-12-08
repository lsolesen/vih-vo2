// js/views/compare-view.js — Unified 1-Chart Multi-Test Comparison with clickable test toggles, metric layer toggles & collision-free LT1/LT2 markers
import { analyzeTest, toFiniteNum, speedToPaceMmSs } from "../physiology.js";

const PALETTE = [
  "#0f5c8a", // Primary active test (Deep Ocean Blue)
  "#0d9488", // Comparison 1 (Teal / Emerald)
  "#d97706", // Comparison 2 (Warm Amber)
  "#7c3aed", // Comparison 3 (Royal Purple)
  "#e11d48", // Comparison 4 (Crimson Rose)
  "#475569"  // Comparison 5 (Slate)
];

// Persist UI toggle state per athlete during session so toggling feels snappy and natural
const uiStateByAthlete = new Map();

function getAthleteCompareUiState(athlete, activeTestId) {
  const aid = athlete?.id || "default";
  const allTests = athlete?.tests || [];
  const activeTest = allTests.find((t) => t.id === activeTestId) || allTests[0];
  const defaultModality = activeTest?.modality || "running";

  if (!uiStateByAthlete.has(aid)) {
    uiStateByAthlete.set(aid, {
      modality: defaultModality,
      selectedTestIds: new Set(allTests.filter((t) => t.modality === defaultModality).map((t) => t.id)),
      showLactate: true,
      showHr: true,
      showVo2: false,
      showThresholds: true
    });
  }

  const st = uiStateByAthlete.get(aid);
  // Ensure any newly created test of the same modality or activeTest is included cleanly
  const sameModTests = allTests.filter((t) => t.modality === st.modality);
  if (!sameModTests.length && allTests.length) {
    st.modality = defaultModality;
  }
  // Remove deleted test IDs
  for (const id of Array.from(st.selectedTestIds)) {
    if (!allTests.some((t) => t.id === id && t.modality === st.modality)) {
      st.selectedTestIds.delete(id);
    }
  }
  // Ensure at least active test is selected if nothing is selected
  if (st.selectedTestIds.size === 0) {
    for (const t of allTests.filter((x) => x.modality === st.modality)) {
      st.selectedTestIds.add(t.id);
    }
  }
  return st;
}

export function renderComparePage({ athlete, activeTestId }) {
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
  const comparableTests = allTests.filter((t) => t.modality === ui.modality);

  const isCycling = ui.modality === "cycling";
  const unit = isCycling ? "Watt" : "km/t";

  // Assign stable distinct colors: activeTest gets PALETTE[0], others get PALETTE[1..] in chronological/tab order
  let paletteCounter = 1;
  const allAnalyzed = comparableTests.map((t, idx) => {
    const isCurrent = t.id === activeTestId;
    const color = isCurrent ? PALETTE[0] : PALETTE[paletteCounter++ % PALETTE.length];
    return {
      test: t,
      shortTag: `#${t.testNumber || idx + 1}`,
      analysis: analyzeTest(t, athlete?.profile),
      isCurrent,
      isSelected: ui.selectedTestIds.has(t.id),
      color,
      strokeWidth: isCurrent ? 3.0 : 2.1,
      opacity: isCurrent ? 1.0 : 0.82
    };
  });

  const visibleAnalyzed = allAnalyzed.filter((a) => a.isSelected);

  // Check if any visible test actually has Lactate / HR / VO2 data
  const anyLacData = allAnalyzed.some(({ analysis }) => (analysis.enrichedSteps || []).some((s) => toFiniteNum(s.lactate) !== null));
  if (!anyLacData && ui.showLactate && !ui.showVo2) {
    ui.showVo2 = true; // Auto-enable VO2 if comparing pure max/VO2 tests without step lactate!
  }

  const modalitySwitcherHtml = hasRunning && hasCycling
    ? `
      <div class="cmp-pills-group">
        <button type="button" class="cmp-layer-chip mod-switch-btn ${ui.modality === "running" ? "active" : ""}" data-mod="running">🏃 Løb</button>
        <button type="button" class="cmp-layer-chip mod-switch-btn ${ui.modality === "cycling" ? "active" : ""}" data-mod="cycling">🚴 Cykel</button>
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
      ${item.isCurrent ? `<span class="badge badge-success" style="font-size:9.5px;padding:1px 6px;">Aktiv</span>` : ""}
    </button>
  `).join("");

  container.innerHTML = `
    <div class="card mb-16">
      <div class="card-body">
        <div class="cmp-toolbar">
          <div class="cmp-pills-group">
            <span class="help-text" style="font-weight:700;margin-right:4px;">Tests på grafen:</span>
            ${modalitySwitcherHtml}
            ${testChipsHtml}
          </div>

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
        </div>

        <div class="flex-between mb-8">
          <div>
            <h2 class="chart-title" style="font-size:15px;">Samlet sammenligningsgraf — ${esc(athlete?.profile?.name || "Udøver")} (${unit})</h2>
            <span class="help-text">
              Farven følger testen ·
              ${ui.showLactate ? "<strong>Fuldt optrukket (●)</strong> = Laktat" : ""}
              ${ui.showLactate && ui.showHr ? " · " : ""}
              ${ui.showHr ? "<strong>Stiplet (▪)</strong> = Puls" : ""}
              ${(ui.showLactate || ui.showHr) && ui.showVo2 ? " · " : ""}
              ${ui.showVo2 ? "<strong>Kort-stiplet (▲)</strong> = VO2" : ""}
            </span>
          </div>
        </div>

        ${buildUnifiedCompareSvg(visibleAnalyzed, {
          unit,
          showLactate: ui.showLactate,
          showHr: ui.showHr,
          showVo2: ui.showVo2,
          showThresholds: ui.showThresholds
        })}
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2>Udvikling i nøgletal for ${esc(athlete?.profile?.name || "udøver")}</h2>
        <span class="help-text">Viser valgte tests (${visibleAnalyzed.length} af ${allAnalyzed.length})</span>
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
            <tr><td><strong>Kondital</strong></td>${visibleAnalyzed.map(({ analysis }) => `<td><strong>${analysis.kondital ? `${analysis.kondital.toFixed(1)} ml/kg/min` : (analysis.deepPhysiology?.projectedKondital ? `~${analysis.deepPhysiology.projectedKondital.toFixed(1)} ml/kg/min (est)` : "–")}</strong></td>`).join("")}</tr>
            <tr><td><strong>VO2max (absolut)</strong></td>${visibleAnalyzed.map(({ analysis }) => `<td>${analysis.vo2MaxLmin ? `${analysis.vo2MaxLmin.toFixed(2)} L/min` : "–"}</td>`).join("")}</tr>
            <tr><td><strong>LT1</strong></td>${visibleAnalyzed.map(({ analysis }) => `<td>${analysis.lt1?.intensity ? `<strong>${analysis.lt1.intensity.toFixed(1)} ${unit}</strong>${!isCycling ? ` (${speedToPaceMmSs(analysis.lt1.intensity)})` : ""}` : "–"} ${analysis.lt1?.hr ? `· ${Math.round(analysis.lt1.hr)} bpm` : ""}</td>`).join("")}</tr>
            <tr><td><strong>LT2</strong></td>${visibleAnalyzed.map(({ analysis }) => `<td>${analysis.lt2?.intensity ? `<strong>${analysis.lt2.intensity.toFixed(1)} ${unit}</strong>${!isCycling ? ` (${speedToPaceMmSs(analysis.lt2.intensity)})` : ""}` : "–"} ${analysis.lt2?.hr ? `· ${Math.round(analysis.lt2.hr)} bpm` : ""}</td>`).join("")}</tr>
            <tr><td><strong>Gns. økonomi</strong></td>${visibleAnalyzed.map(({ analysis }) => `<td>${analysis.meanEconomy ? (isCycling ? `${analysis.meanEconomy.toFixed(1)} % GE` : `${Math.round(analysis.meanEconomy)} ml/kg/km`) : "–"}</td>`).join("")}</tr>
            <tr><td><strong>Udstyr / Tester</strong></td>${visibleAnalyzed.map(({ test }) => `<td class="help-text">${esc(test.equipment?.gasAnalyzer || "Innocor")} · ${esc(test.equipment?.lactateMeter || "Lactate Pro 2")}${test.equipment?.tester ? ` · ${esc(test.equipment.tester)}` : ""}</td>`).join("")}</tr>
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelectorAll(".cmp-test-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tid = btn.dataset.toggleTid;
      if (ui.selectedTestIds.has(tid)) {
        if (ui.selectedTestIds.size <= 1) return; // Keep at least 1 test visible
        ui.selectedTestIds.delete(tid);
      } else {
        ui.selectedTestIds.add(tid);
      }
      renderComparePage({ athlete, activeTestId });
    });
  });

  container.querySelectorAll(".layer-toggle-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.layer;
      ui[key] = !ui[key];
      if (!ui.showLactate && !ui.showHr && !ui.showVo2) {
        ui.showLactate = true; // Ensure at least one curve metric stays active
      }
      renderComparePage({ athlete, activeTestId });
    });
  });

  container.querySelectorAll(".mod-switch-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.modality = btn.dataset.mod;
      ui.selectedTestIds = new Set(allTests.filter((t) => t.modality === ui.modality).map((t) => t.id));
      renderComparePage({ athlete, activeTestId });
    });
  });
}

function buildUnifiedCompareSvg(analyzedList, { unit, showLactate, showHr, showVo2, showThresholds }) {
  if (!analyzedList.length) {
    return `<p class="help-text">Vælg mindst én test ovenfor for at vise grafen.</p>`;
  }

  // Reserve generous top header zone (`padT = 62`) so stacked LT1/LT2 badges NEVER overlap or collide with curves!
  const w = 1020, h = 415;
  const padL = 54, padR = 62, padT = 62, padB = 42;
  const pw = w - padL - padR, ph = h - padT - padB;

  const allSteps = analyzedList.flatMap(({ analysis }) =>
    (analysis.enrichedSteps || []).filter((s) => !s.isIncomplete && toFiniteNum(s.intensity) !== null)
  );
  if (!allSteps.length) {
    return `<p class="help-text">De valgte tests mangler trin med intensitet (${esc(unit)}).</p>`;
  }

  const allXs = allSteps.map((s) => Number(s.intensity));
  const minX = Math.min(...allXs);
  const maxX = Math.max(...allXs);
  const spanX = maxX - minX || 1;

  const allLacs = allSteps.map((s) => toFiniteNum(s.lactate)).filter((v) => v !== null);
  const maxLac = Math.ceil(Math.max(6, ...(allLacs.length ? allLacs : [6])) * 1.14);

  const allVo2s = allSteps.map((s) => s.metrics?.vo2Lmin).filter((v) => typeof v === "number" && v > 0);
  const maxVo2 = Math.ceil(Math.max(4, ...(allVo2s.length ? allVo2s : [4.5])) * 1.12 * 2) / 2;

  const allHrs = allSteps.map((s) => toFiniteNum(s.hr)).filter((v) => v !== null && v > 40);
  const minHr = allHrs.length ? Math.floor(Math.max(50, Math.min(...allHrs) - 12) / 5) * 5 : 100;
  const maxHr = allHrs.length ? Math.ceil((Math.max(...allHrs) + 8) / 5) * 5 : 205;
  const spanHr = Math.max(20, maxHr - minHr);

  const xPos = (x) => padL + ((x - minX) / spanX) * pw;
  const yLac = (v) => padT + ph - (v / maxLac) * ph;
  const yVo2 = (v) => padT + ph - (v / maxVo2) * ph;
  const yHr = (v) => padT + ph - ((v - minHr) / spanHr) * ph;

  // Grid & Axis labels (Left axis = Lactate mmol/L or VO2 L/min; Right axis = Puls bpm or VO2 L/min)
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

  // Unique sorted X ticks across all visible steps
  const uniqueTicks = Array.from(new Set(allXs.map((x) => +x.toFixed(1)))).sort((a, b) => a - b);
  const xTicksSvg = uniqueTicks.map((iv) => {
    const xx = xPos(iv);
    return `
      <line x1="${xx.toFixed(1)}" y1="${padT + ph}" x2="${xx.toFixed(1)}" y2="${padT + ph + 5}" stroke="#64748b" />
      <text x="${xx.toFixed(1)}" y="${h - 18}" text-anchor="middle" font-size="10" font-weight="600" fill="#334155">${unit === "km/t" ? iv.toFixed(1) : Math.round(iv)}</text>
    `;
  }).join("");

  // ============================================================================
  // COLLISION-FREE LT1 & LT2 MARKERS (Separates overlapping lines & stacks badges!)
  // ============================================================================
  let thresholdsSvg = "";
  if (showThresholds) {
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
          dash: "" // Solid crisp vertical line for LT2, dashed for LT1
        });
      }
    });

    // 1) Group markers that land at nearly the exact same X coordinate (within 8 px)
    //    and give them slight horizontal line offsets (-3px, +3px, etc.) so overlapping lines sit side-by-side!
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

    // 2) Stack top callout pills into vertical lanes (Lane 0, Lane 1, Lane 2) whenever two pills are within 74 px horizontally!
    const validMarkers = lineClusters.flatMap((c) => c.items);
    // Place active test in bottom lane (closest to chart) for immediate visual anchoring
    validMarkers.sort((a, b) => a.drawX - b.drawX);
    const laneRightEdges = []; // tracks rightmost pixel occupied in each vertical lane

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
      // Lane 0 sits right above plot (`padT - 18`), Lane 1 above that (`padT - 36`), Lane 2 (`padT - 54`)
      const badgeY = padT - 18 - (mk.lane % 3) * 18;
      const bx = Math.max(4, Math.min(w - mk.badgeWidth - 4, mk.drawX - mk.badgeWidth / 2));

      return `
        <g class="cmp-th-marker">
          <!-- Connector stem from badge down to top of plot -->
          <line x1="${mk.drawX.toFixed(1)}" y1="${(badgeY + 14).toFixed(1)}" x2="${mk.drawX.toFixed(1)}" y2="${(padT + ph).toFixed(1)}"
                stroke="${mk.color}" stroke-width="${sw}" stroke-opacity="${op}" ${mk.dash ? `stroke-dasharray="${mk.dash}"` : ""} />
          <!-- Color-coded pill badge showing Test # + Threshold + Speed/Watt (& HR) -->
          <rect x="${bx.toFixed(1)}" y="${badgeY.toFixed(1)}" width="${mk.badgeWidth.toFixed(1)}" height="15" rx="4"
                fill="${mk.isCurrent ? mk.color : "#ffffff"}" stroke="${mk.color}" stroke-width="1.4" />
          <text x="${(bx + mk.badgeWidth / 2).toFixed(1)}" y="${(badgeY + 10.6).toFixed(1)}"
                text-anchor="middle" font-size="8.8" font-weight="800" fill="${mk.isCurrent ? "#ffffff" : mk.color}">
            ${esc(mk.badgeText)}
          </text>
        </g>`;
    }).join("");
  }

  // ============================================================================
  // PLOT CURVES (Draw comparison tests first, Active test last on top!)
  // ============================================================================
  const ordered = [...analyzedList].sort((a, b) => Number(a.isCurrent) - Number(b.isCurrent));

  const curvesSvg = ordered.map(({ analysis, color, strokeWidth, opacity, isCurrent }) => {
    const steps = (analysis.enrichedSteps || []).filter((s) => !s.isIncomplete && toFiniteNum(s.intensity) !== null);
    let out = "";

    // 1. VO2 Curve (Short-dotted line + triangle markers)
    if (showVo2) {
      const vo2Pts = steps
        .filter((s) => typeof s.metrics?.vo2Lmin === "number" && s.metrics.vo2Lmin > 0)
        .map((s) => ({ x: xPos(Number(s.intensity)), y: yVo2(s.metrics.vo2Lmin), val: s.metrics.vo2Lmin }));
      if (vo2Pts.length >= 2) {
        out += `<polyline fill="none" stroke="${color}" stroke-width="${(strokeWidth - 0.3).toFixed(1)}" stroke-opacity="${opacity}" stroke-dasharray="2.5 3" points="${vo2Pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}" />`;
      }
      out += vo2Pts.map((p) => {
        const sz = isCurrent ? 4.4 : 3.5;
        const tri = `${p.x.toFixed(1)},${(p.y - sz).toFixed(1)} ${(p.x - sz).toFixed(1)},${(p.y + sz * 0.8).toFixed(1)} ${(p.x + sz).toFixed(1)},${(p.y + sz * 0.8).toFixed(1)}`;
        return `<polygon points="${tri}" fill="${color}" fill-opacity="${opacity}" stroke="#fff" stroke-width="0.9"><title>VO2: ${p.val.toFixed(2)} L/min</title></polygon>`;
      }).join("");
    }

    // 2. Heart Rate Curve (Dashed line + square markers)
    if (showHr) {
      const hrPts = steps
        .map((s) => ({ x: xPos(Number(s.intensity)), hr: toFiniteNum(s.hr) }))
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

    // 3. Lactate Curve (Solid bold line + circle markers + value labels on active test)
    if (showLactate) {
      const lacPts = steps
        .map((s) => ({ x: xPos(Number(s.intensity)), lac: toFiniteNum(s.lactate) }))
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
      <text x="${padL + pw / 2}" y="${h - 3}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#475569">Intensitet (${esc(unit)})</text>
    </svg>`;
}

function esc(s) {
  return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
