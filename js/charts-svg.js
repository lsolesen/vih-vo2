import { isMaskOffOrSpikeSample } from "./innocor-parser.js";
function toampNum(v) { if (v === null || v === undefined || v === "") return null; const n = Number(v); return Number.isFinite(n) ? n : null; }
// js/charts-svg.js — Reusable SVG graphs matching your spreadsheet charts (with optional faded previous-test overlays on Lactate+HR and HR+VO2!)

export function svgLactateAndHrChart(steps, unit, lt1, lt2, { width = 580, height = 270, prevTests = [], interactive = false } = {}) {
  const valid = (steps || []).filter((s) => !s.isIncomplete && Number.isFinite(Number(s.intensity)));
  if (!valid.length) return `<p class="help-text">Indtast trin med intensitet for at se kurven.</p>`;

  const prevValidList = (prevTests || [])
    .map((pt) => ({
      ...pt,
      validSteps: (pt.steps || []).filter((s) => !s.isIncomplete && Number.isFinite(Number(s.intensity)))
    }))
    .filter((pt) => pt.validSteps.length > 0);

  const padL = 44, padR = 46, padT = 26, padB = 36;
  const pw = width - padL - padR, ph = height - padT - padB;

  const allStepsForScale = [...valid, ...prevValidList.flatMap((pt) => pt.validSteps)];
  const xs = allStepsForScale.map((s) => Number(s.intensity));
  const minX = Math.min(...xs), maxX = Math.max(...xs), spanX = maxX - minX || 1;

  const lacts = allStepsForScale.map((s) => Number(s.lactate)).filter((v) => Number.isFinite(v));
  const maxLac = Math.ceil(Math.max(6, ...(lacts.length ? lacts : [6])) * 1.12);

  const hrs = allStepsForScale.map((s) => Number(s.hr)).filter((v) => Number(v) && v > 0);
  const minHr = 0;
  const maxHr = Math.max(220, ...(hrs.length ? hrs : [200]));

  const xPos = (v) => padL + ((v - minX) / spanX) * pw;
  const yLac = (v) => padT + ph - (v / maxLac) * ph;
  const yHr = (v) => padT + ph - ((v - minHr) / (maxHr - minHr)) * ph;

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const yy = padT + ph - f * ph;
    const hrLbl = Math.round(minHr + f * (maxHr - minHr));
    const lacLbl = (f * maxLac).toFixed(1);
    return `
      <line x1="${padL}" y1="${yy.toFixed(1)}" x2="${width - padR}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" />
      <text x="${padL - 6}" y="${(yy + 3.5).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#475569">${hrLbl}</text>
      <text x="${width - padR + 6}" y="${(yy + 3.5).toFixed(1)}" text-anchor="start" font-size="9.5" fill="#3b82f6">${lacLbl}</text>
    `;
  }).join("");

  const thBar = (th, lbl, isFaded = false, thKey = "") => {
    if (!th || typeof th.intensity !== "number" || !Number.isFinite(th.intensity)) return "";
    const cx = xPos(th.intensity);
    if (cx < padL - 6 || cx > width - padR + 6) return "";
    if (isFaded) {
      return `
        <rect x="${(cx - 4.5).toFixed(1)}" y="${padT}" width="9" height="${ph}" fill="#cbd5e1" fill-opacity="0.32" />
        <text x="${cx.toFixed(1)}" y="${padT + 21}" text-anchor="middle" font-size="8.5" font-weight="700" fill="#94a3b8">${lbl}</text>
      `;
    }
    if (interactive && thKey) {
      const col = thKey === "lt1" ? "#0284c7" : "#d97706";
      const valTxt = unit === "km/t" ? th.intensity.toFixed(1) : String(Math.round(th.intensity));
      const pillTxt = `${lbl} · ${valTxt}`;
      const pillW = Math.max(46, pillTxt.length * 5.6 + 10);
      const pillX = Math.max(padL, Math.min(width - padR - pillW, cx - pillW / 2));
      return `
        <g class="lt-drag-group" data-th-drag="${thKey}" style="cursor:ew-resize;">
          <rect data-th-drag="${thKey}" x="${(cx - 9).toFixed(1)}" y="${padT}" width="18" height="${ph}" fill="${col}" fill-opacity="0.16" />
          <line data-th-drag="${thKey}" x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${padT + ph}" stroke="${col}" stroke-width="2" stroke-dasharray="4 2" />
          <rect data-th-drag="${thKey}" x="${pillX.toFixed(1)}" y="${(padT - 17).toFixed(1)}" width="${pillW.toFixed(1)}" height="16" rx="5" fill="${col}" />
          <text data-th-drag="${thKey}" x="${(pillX + pillW / 2).toFixed(1)}" y="${(padT - 5.5).toFixed(1)}" text-anchor="middle" font-size="9" font-weight="800" fill="#ffffff" style="pointer-events:none;">${pillTxt}</text>
        </g>
      `;
    }
    return `
      <rect x="${(cx - 7).toFixed(1)}" y="${padT}" width="14" height="${ph}" fill="#94a3b8" fill-opacity="0.34" />
      <text x="${cx.toFixed(1)}" y="${padT + 11}" text-anchor="middle" font-size="9.5" font-weight="800" fill="#1e293b">${lbl}</text>
    `;
  };

  const polyFor = (stepArr, fn, yFn, color, strokeWidth = 2.3, opacity = 1, dash = "") => {
    const pts = stepArr.map((s) => {
      const y = fn(s);
      return typeof y === "number" && Number.isFinite(y) ? `${xPos(Number(s.intensity)).toFixed(1)},${yFn(y).toFixed(1)}` : null;
    }).filter(Boolean);
    return pts.length >= 2
      ? `<polyline fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-opacity="${opacity}" ${dash ? `stroke-dasharray="${dash}"` : ""} style="pointer-events:none;" points="${pts.join(" ")}" />`
      : "";
  };

  const prevOverlaysSvg = prevValidList.map((pt) => {
    const pDots = pt.validSteps.map((s) => {
      const x = xPos(Number(s.intensity));
      const lac = Number(s.lactate);
      const hr = Number(s.hr);
      let out = "";
      if (Number.isFinite(hr) && hr > 0) {
        out += `<rect x="${(x - 2.3).toFixed(1)}" y="${(yHr(hr) - 2.3).toFixed(1)}" width="4.6" height="4.6" fill="#dc2626" fill-opacity="0.32" />`;
      }
      if (Number.isFinite(lac)) {
        out += `<circle cx="${x.toFixed(1)}" cy="${yLac(lac).toFixed(1)}" r="3.2" fill="#3b82f6" fill-opacity="0.35" />`;
      }
      return out;
    }).join("");

    return `
      ${thBar(pt.lt1, "LT1", true)}
      ${thBar(pt.lt2, "LT2", true)}
      ${polyFor(pt.validSteps, (s) => (Number(s.hr) > 0 ? Number(s.hr) : null), yHr, "#dc2626", 1.6, 0.32)}
      ${polyFor(pt.validSteps, (s) => Number(s.lactate), yLac, "#3b82f6", 1.7, 0.35)}
      ${pDots}
    `;
  }).join("");

  const dots = valid.map((s) => {
    const x = xPos(Number(s.intensity));
    const lac = Number(s.lactate);
    const hr = Number(s.hr);
    let out = "";
    if (Number.isFinite(hr) && hr > 0) {
      out += `<rect x="${(x - 3).toFixed(1)}" y="${(yHr(hr) - 3).toFixed(1)}" width="6" height="6" fill="#b91c1c" style="pointer-events:none;" />`;
    }
    if (Number.isFinite(lac)) {
      const yl = yLac(lac);
      out += `<circle cx="${x.toFixed(1)}" cy="${yl.toFixed(1)}" r="4.2" fill="#2563eb" stroke="#fff" stroke-width="1.2" style="pointer-events:none;" />`;
      out += `<text x="${x.toFixed(1)}" y="${(yl - 7).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#1d4ed8" style="pointer-events:none;">${lac.toFixed(1)}</text>`;
    }
    return out;
  }).join("");

  const tickIntensities = Array.from(new Set(allStepsForScale.map((s) => Number(s.intensity)))).sort((a, b) => a - b);
  const xTicks = tickIntensities.map((iv) => {
    const xx = xPos(iv);
    return `
      <line x1="${xx.toFixed(1)}" y1="${padT + ph}" x2="${xx.toFixed(1)}" y2="${padT + ph + 4}" stroke="#64748b" />
      <text x="${xx.toFixed(1)}" y="${height - 10}" text-anchor="middle" font-size="9.5" fill="#334155">${iv.toFixed(1)}</text>
    `;
  }).join("");

  const interactiveAttrs = interactive
    ? `id="lactateHrInteractiveSvg" data-min-x="${minX}" data-max-x="${maxX}" data-pad-l="${padL}" data-pad-r="${padR}" data-pad-t="${padT}" data-plot-h="${ph}" data-width="${width}" style="cursor:crosshair;touch-action:none;"`
    : "";

  return `
    <svg ${interactiveAttrs} viewBox="0 0 ${width} ${height}" class="svg-chart" role="img" aria-label="Puls og laktat i løbet af testen">
      ${interactive ? `<rect data-th-bg="1" x="${padL}" y="${padT}" width="${pw}" height="${ph}" fill="transparent" />` : ""}
      ${gridLines}
      ${prevOverlaysSvg}
      ${polyFor(valid, (s) => (Number(s.hr) > 0 ? Number(s.hr) : null), yHr, "#b91c1c", 2.4, 1)}
      ${polyFor(valid, (s) => Number(s.lactate), yLac, "#2563eb", 2.4, 1)}
      ${dots}
      ${thBar(lt1, "LT1", false, "lt1")}
      ${thBar(lt2, "LT2", false, "lt2")}
      ${interactive ? `<line id="ltChartHoverLine" x1="0" y1="${padT}" x2="0" y2="${padT + ph}" stroke="#475569" stroke-width="1.2" stroke-dasharray="2 2" style="display:none;pointer-events:none;" />` : ""}
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ph}" stroke="#64748b" style="pointer-events:none;" />
      <line x1="${padL}" y1="${padT + ph}" x2="${width - padR}" y2="${padT + ph}" stroke="#64748b" style="pointer-events:none;" />
      <line x1="${width - padR}" y1="${padT}" x2="${width - padR}" y2="${padT + ph}" stroke="#64748b" style="pointer-events:none;" />
      ${xTicks}
      <text x="${padL + pw / 2}" y="${height - 1}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#475569">Intensitet (${unit})</text>
    </svg>`;
}

export function svgHrAndVo2Chart(steps, unit, hrReg, vo2Reg, { width = 540, height = 240, prevTests = [] } = {}) {
  const valid = (steps || []).filter((s) => !s.isIncomplete && Number.isFinite(Number(s.intensity)));
  if (!valid.length) return `<p class="help-text">Mangler data til HR &amp; VO2-graf.</p>`;

  const prevValidList = (prevTests || [])
    .map((pt) => ({
      ...pt,
      validSteps: (pt.steps || []).filter((s) => !s.isIncomplete && Number.isFinite(Number(s.intensity)))
    }))
    .filter((pt) => pt.validSteps.length > 0);

  const padL = 40, padR = 42, padT = 20, padB = 34;
  const pw = width - padL - padR, ph = height - padT - padB;

  const allStepsForScale = [...valid, ...prevValidList.flatMap((pt) => pt.validSteps)];
  const xs = allStepsForScale.map((s) => Number(s.intensity));
  const minX = Math.min(...xs), maxX = Math.max(...xs), spanX = maxX - minX || 1;

  const maxHr = 215;
  const vo2s = allStepsForScale.map((s) => s.metrics?.vo2Lmin).filter((v) => typeof v === "number");
  const maxVo2 = Math.ceil(Math.max(5, ...(vo2s.length ? vo2s : [5])) * 1.1);

  const xPos = (v) => padL + ((v - minX) / spanX) * pw;
  const yHr = (v) => padT + ph - (v / maxHr) * ph;
  const yVo2 = (v) => padT + ph - (v / maxVo2) * ph;

  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const yy = padT + ph - f * ph;
    return `
      <line x1="${padL}" y1="${yy.toFixed(1)}" x2="${width - padR}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" />
      <text x="${padL - 5}" y="${(yy + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#475569">${Math.round(f * maxHr)}</text>
      <text x="${width - padR + 5}" y="${(yy + 3).toFixed(1)}" text-anchor="start" font-size="9" fill="#2563eb">${(f * maxVo2).toFixed(1)}</text>
    `;
  }).join("");

  const polyFor = (arr, fn, yFn, color, sw = 2.1, op = 1) => {
    const pts = arr.map((s) => {
      const y = fn(s);
      return typeof y === "number" && Number.isFinite(y) ? `${xPos(Number(s.intensity)).toFixed(1)},${yFn(y).toFixed(1)}` : null;
    }).filter(Boolean);
    return pts.length >= 2 ? `<polyline fill="none" stroke="${color}" stroke-width="${sw}" stroke-opacity="${op}" points="${pts.join(" ")}" />` : "";
  };

  const prevSvg = prevValidList.map((pt) => {
    const pMarks = pt.validSteps.map((s) => {
      const x = xPos(Number(s.intensity));
      let out = "";
      if (Number(s.hr) > 0) out += `<rect x="${(x - 2.1).toFixed(1)}" y="${(yHr(Number(s.hr)) - 2.1).toFixed(1)}" width="4.2" height="4.2" fill="#dc2626" fill-opacity="0.32" />`;
      if (typeof s.metrics?.vo2Lmin === "number") out += `<circle cx="${x.toFixed(1)}" cy="${yVo2(s.metrics.vo2Lmin).toFixed(1)}" r="2.8" fill="#3b82f6" fill-opacity="0.35" />`;
      return out;
    }).join("");
    return `
      ${polyFor(pt.validSteps, (s) => (Number(s.hr) > 0 ? Number(s.hr) : null), yHr, "#dc2626", 1.5, 0.32)}
      ${polyFor(pt.validSteps, (s) => s.metrics?.vo2Lmin, yVo2, "#3b82f6", 1.5, 0.35)}
      ${pMarks}
    `;
  }).join("");

  const markers = valid.map((s) => {
    const x = xPos(Number(s.intensity));
    let out = "";
    if (Number(s.hr) > 0) {
      const yh = yHr(Number(s.hr));
      out += `<rect x="${(x - 2.8).toFixed(1)}" y="${(yh - 2.8).toFixed(1)}" width="5.6" height="5.6" fill="#b91c1c" />`;
      out += `<text x="${x.toFixed(1)}" y="${(yh - 6).toFixed(1)}" text-anchor="middle" font-size="8.5" fill="#991b1b">${Math.round(Number(s.hr))}</text>`;
    }
    if (typeof s.metrics?.vo2Lmin === "number") {
      const yv = yVo2(s.metrics.vo2Lmin);
      out += `<circle cx="${x.toFixed(1)}" cy="${yv.toFixed(1)}" r="3.6" fill="#2563eb" />`;
      out += `<text x="${x.toFixed(1)}" y="${(yv + 12).toFixed(1)}" text-anchor="middle" font-size="8.5" fill="#1e40af">${s.metrics.vo2Lmin.toFixed(2)}</text>`;
    }
    return out;
  }).join("");

  const tickIntensities = Array.from(new Set(allStepsForScale.map((s) => Number(s.intensity)))).sort((a, b) => a - b);
  const xTicks = tickIntensities.map((iv) => `<text x="${xPos(iv).toFixed(1)}" y="${height - 8}" text-anchor="middle" font-size="9" fill="#475569">${iv.toFixed(1)}</text>`).join("");

  return `
    <svg viewBox="0 0 ${width} ${height}" class="svg-chart">
      ${grid}
      ${prevSvg}
      <line x1="${padL}" y1="${padT + ph}" x2="${width - padR}" y2="${padT + ph}" stroke="#94a3b8" />
      ${polyFor(valid, (s) => (Number(s.hr) > 0 ? Number(s.hr) : null), yHr, "#b91c1c", 2.2, 1)}
      ${polyFor(valid, (s) => s.metrics?.vo2Lmin, yVo2, "#2563eb", 2.2, 1)}
      ${markers}
      ${xTicks}
    </svg>`;
}

// Smart X-axis resolver: detects whether speed/watt OR incline drives the step progression so constant-speed incline ramps NEVER collapse onto a single X point!
function resolveStepAxisPositions(validSteps, unit, padL, pw) {
  const n = validSteps.length;
  if (!n) return { xAtIdx: () => padL, tickLabels: [], axisTitle: `Intensitet (${unit})`, isInclineDriven: false };

  const ints = validSteps.map((s) => Number(s.intensity) || 0);
  const incs = validSteps.map((s) => Number(s.inclineOrWkg) || 0);
  const intSpan = Math.max(...ints) - Math.min(...ints);
  const incSpan = Math.max(...incs) - Math.min(...incs);

  const isRunning = unit === "km/t";
  const isInclineDriven = isRunning && intSpan < 0.25 && incSpan >= 0.4;
  const isConstantBoth = intSpan < 0.25 && incSpan < 0.25 && n > 1;

  if (isInclineDriven || isConstantBoth) {
    // Spread evenly by stage index if any two stages share the same incline (e.g. Min 0-1 @ 0% and Min 1-2 @ 0%), otherwise by incline!
    const uniqueIncs = new Set(incs.map((v) => v.toFixed(2)));
    const useEvenStageIndex = isConstantBoth || uniqueIncs.size < n;

    const minInc = Math.min(...incs);
    const maxInc = Math.max(...incs);
    const spanInc = maxInc - minInc || 1;

    const xAtIdx = (idx) => {
      if (n === 1) return padL + pw / 2;
      if (useEvenStageIndex) return padL + (idx / (n - 1)) * pw;
      return padL + ((incs[idx] - minInc) / spanInc) * pw;
    };

    const allZeroIntensityAndIncline = Math.max(...ints) === 0 && Math.max(...incs) === 0;
    const tickLabels = validSteps.map((s, idx) => {
      if (allZeroIntensityAndIncline) {
        return { x: xAtIdx(idx), label: s.name || `Min ${idx + 1}'` };
      }
      const inc = incs[idx];
      const incStr = `${inc % 1 === 0 ? inc.toFixed(0) : inc.toFixed(1)}%`;
      return {
        x: xAtIdx(idx),
        label: useEvenStageIndex ? `${incStr} (${idx + 1}')` : incStr
      };
    });

    const baseSpd = ints[0] > 0 ? ` v. ${ints[0].toFixed(1)} km/t` : "";
    return {
      xAtIdx,
      tickLabels,
      axisTitle: isInclineDriven ? `Hældning (%${baseSpd})` : "Trin / Tid",
      isInclineDriven: true
    };
  }

  // Standard speed / watt X-axis
  const minX = Math.min(...ints);
  const maxX = Math.max(...ints);
  const spanX = maxX - minX || 1;
  const xAtIdx = (idx) => (n === 1 ? padL + pw / 2 : padL + ((ints[idx] - minX) / spanX) * pw);
  const tickLabels = validSteps.map((s, idx) => ({
    x: xAtIdx(idx),
    label: unit === "km/t" ? ints[idx].toFixed(1) : `${Math.round(ints[idx])}`
  }));

  return {
    xAtIdx,
    tickLabels,
    axisTitle: `Intensitet (${unit})`,
    isInclineDriven: false
  };
}

// High-resolution 10-second continuous Maxtest Graph: VO2, VCO2 & R-værdi (RER) with every measurement point + 30s MAX highlight!
export function svgHighResMaxGasChart(test, maxRampAnalysis, { width = 640, height = 285, showHr = false, seriesOverride = null, stageMarkersOverride = null } = {}) {
  const isComb = test?.protocolType === "combined_submax_max" || test?.templateKey === "run_combined" || test?.templateKey === "cycle_combined";
  const useSep = Boolean(isComb && test?.maxPhase?.fileMode === "separate_file" && test?.maxPhase?.innocor?.series?.length);
  let baseSeries = Array.isArray(seriesOverride)
    ? seriesOverride
    : (useSep ? test.maxPhase.innocor.series : (Array.isArray(test?.innocor?.series) ? test.innocor.series : []));
  if (!seriesOverride && isComb && !useSep && baseSeries.length > 15) {
    const mRows = (test?.maxPhase?.steps || []).map((s) => Number(s.fromRow)).filter((r) => Number.isFinite(r) && r > 1);
    const mpFrom = Number(test?.maxPhase?.fromRow) || 0;
    const lastSub = (test?.steps || []).reduce((m, s) => Math.max(m, Number(s.toRow) || 0), 0);
    const cut = mRows.length ? Math.max(1, Math.min(...mRows) - 3) : (mpFrom > 1 ? Math.max(1, mpFrom - 3) : (lastSub > 1 ? lastSub + 2 : 1));
    if (cut > 1) {
      const zoomed = baseSeries.filter((r) => r.seqRow >= cut);
      if (zoomed.length >= 6) baseSeries = zoomed;
    }
  }
  const rawSeries = baseSeries.filter((r, idx) => typeof r.vo2Lmin === "number" && r.vo2Lmin > 0.2 && !isMaskOffOrSpikeSample(r, idx, baseSeries));
  const stages = (maxRampAnalysis?.stages || []).filter((st) => !st.isIncomplete && typeof st.vo2Lmin === "number");

  // Use high-resolution 10s Innocor series whenever available (>= 6 points)
  if (rawSeries.length >= 6) {
    const padL = 44, padR = 44, padT = 22, padB = 38;
    const pw = width - padL - padR, ph = height - padT - padB;
    const n = rawSeries.length;

    const minSeq = rawSeries[0].seqRow;
    const maxSeq = rawSeries[n - 1].seqRow;
    const spanSeq = Math.max(1, maxSeq - minSeq);

    const maxGas = Math.ceil(
      Math.max(4.5, ...rawSeries.flatMap((r) => [r.vo2Lmin || 0, r.vco2Lmin || 0])) * 1.1 * 2
    ) / 2;

    const rqs = rawSeries.map((r) => r.rq).filter((v) => typeof v === "number" && v > 0.5 && v < 1.6);
    const minRq = Math.min(0.75, ...(rqs.length ? rqs : [0.75]));
    const maxRq = Math.max(1.25, ...(rqs.length ? rqs : [1.25]));
    const spanRq = maxRq - minRq || 0.5;

    const xSeq = (seq) => padL + ((seq - minSeq) / spanSeq) * pw;
    const yGas = (v) => padT + ph - (v / maxGas) * ph;
    const yRq = (rq) => padT + ph - ((rq - minRq) / spanRq) * ph;

    const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
      const yy = padT + ph - f * ph;
      const gasVal = (f * maxGas).toFixed(1);
      const rqVal = (minRq + f * spanRq).toFixed(2);
      return `
        <line x1="${padL}" y1="${yy.toFixed(1)}" x2="${width - padR}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" />
        <text x="${padL - 6}" y="${(yy + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#0f5c8a">${gasVal} L</text>
        <text x="${width - padR + 6}" y="${(yy + 3).toFixed(1)}" text-anchor="start" font-size="9" fill="#d97706">${rqVal}</text>
      `;
    }).join("");

    // Horizontal reference line for RER = 1.00 (crossover where VCO2 = VO2)
    const yRq1 = yRq(1.0);
    const rq1Line = yRq1 >= padT && yRq1 <= padT + ph
      ? `<line x1="${padL}" y1="${yRq1.toFixed(1)}" x2="${width - padR}" y2="${yRq1.toFixed(1)}" stroke="#d97706" stroke-width="1" stroke-dasharray="3 3" stroke-opacity="0.55" />`
      : "";

    // Highlight 30s MAX peak window if present
    const mx = test?.maxData;
    let maxBand = "";
    if (mx && Number.isFinite(Number(mx.fromRow)) && Number.isFinite(Number(mx.toRow))) {
      const x1 = Math.max(padL, xSeq(Number(mx.fromRow)));
      const x2 = Math.min(width - padR, xSeq(Number(mx.toRow)));
      const bw = Math.max(6, x2 - x1);
      maxBand = `
        <rect x="${x1.toFixed(1)}" y="${padT}" width="${bw.toFixed(1)}" height="${ph}" fill="#dc2626" fill-opacity="0.14" stroke="#dc2626" stroke-opacity="0.45" stroke-dasharray="3 2" />
        <text x="${(x1 + bw / 2).toFixed(1)}" y="${padT + 11}" text-anchor="middle" font-size="8.5" font-weight="800" fill="#b91c1c">MAX 30s</text>
      `;
    }

    // Subtle vertical stage markers showing incline/speed progression along the timeline!
    const markerSteps = stageMarkersOverride || (isComb && Array.isArray(test?.maxPhase?.steps) && test.maxPhase.steps.length ? test.maxPhase.steps : (test?.steps || []));
    const stageMarkers = markerSteps
      .filter((s) => Number.isFinite(Number(s.fromRow)) && Number.isFinite(Number(s.toRow)))
      .map((s) => {
        const sx = xSeq(Number(s.fromRow));
        if (sx < padL + 12 || sx > width - padR - 12) return "";
        const inc = Number(s.inclineOrWkg) || 0;
        const lbl = test.modality === "running" && inc > 0 ? `${inc}%` : `${s.intensity ?? ""}`;
        return `
          <line x1="${sx.toFixed(1)}" y1="${padT}" x2="${sx.toFixed(1)}" y2="${padT + ph}" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="2 2" />
          <text x="${(sx + 3).toFixed(1)}" y="${padT + ph - 5}" font-size="8" font-weight="700" fill="#64748b">${lbl}</text>
        `;
      }).join("");

    const vo2Pts = rawSeries.map((r) => `${xSeq(r.seqRow).toFixed(1)},${yGas(r.vo2Lmin).toFixed(1)}`).join(" ");
    const vco2Pts = rawSeries.filter((r) => typeof r.vco2Lmin === "number").map((r) => `${xSeq(r.seqRow).toFixed(1)},${yGas(r.vco2Lmin).toFixed(1)}`).join(" ");
    const rqPts = rawSeries.filter((r) => typeof r.rq === "number" && r.rq > 0.5 && r.rq < 1.6).map((r) => `${xSeq(r.seqRow).toFixed(1)},${yRq(r.rq).toFixed(1)}`).join(" ");

    // Individual dots on every 10s measurement so user sees exact breath/mixing-chamber scatter & plateau!
    const dots = rawSeries.map((r) => {
      const xx = xSeq(r.seqRow).toFixed(1);
      let d = `<circle cx="${xx}" cy="${yGas(r.vo2Lmin).toFixed(1)}" r="2.2" fill="#0f5c8a" />`;
      if (typeof r.vco2Lmin === "number") {
        d += `<circle cx="${xx}" cy="${yGas(r.vco2Lmin).toFixed(1)}" r="2.0" fill="#0d9488" />`;
      }
      if (typeof r.rq === "number" && r.rq > 0.5 && r.rq < 1.6) {
        d += `<circle cx="${xx}" cy="${yRq(r.rq).toFixed(1)}" r="1.7" fill="#d97706" fill-opacity="0.85" />`;
      }
      return d;
    }).join("");

    // Time ticks along X-axis
    const tickCount = Math.min(8, n);
    const stepIdx = Math.max(1, Math.floor((n - 1) / Math.max(1, tickCount - 1)));
    const xTicks = [];
    for (let i = 0; i < n; i += stepIdx) {
      const r = rawSeries[i];
      xTicks.push(`<text x="${xSeq(r.seqRow).toFixed(1)}" y="${height - 14}" text-anchor="middle" font-size="9" fill="#334155">${r.mmss}</text>`);
    }

    return `
      <svg viewBox="0 0 ${width} ${height}" class="svg-chart" role="img" aria-label="Detaljeret VO2, VCO2 og R-værdi forløb">
        ${grid}
        ${rq1Line}
        ${maxBand}
        ${stageMarkers}
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ph}" stroke="#64748b" />
        <line x1="${padL}" y1="${padT + ph}" x2="${width - padR}" y2="${padT + ph}" stroke="#64748b" />
        <line x1="${width - padR}" y1="${padT}" x2="${width - padR}" y2="${padT + ph}" stroke="#64748b" />

        ${rqPts ? `<polyline fill="none" stroke="#d97706" stroke-width="1.6" stroke-dasharray="3 2" points="${rqPts}" />` : ""}
        ${vco2Pts ? `<polyline fill="none" stroke="#0d9488" stroke-width="1.9" points="${vco2Pts}" />` : ""}
        <polyline fill="none" stroke="#0f5c8a" stroke-width="2.2" points="${vo2Pts}" />
        ${dots}
        ${xTicks.join("")}
        <text x="${padL + pw / 2}" y="${height - 2}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#475569">Testtid (mm:ss · ${n} målepunkter)</text>
      </svg>`;
  }

  // Fallback when only manual step values exist (no raw 10s Innocor file attached)
  if (stages.length >= 2) {
    const padL = 44, padR = 44, padT = 22, padB = 38;
    const pw = width - padL - padR, ph = height - padT - padB;
    const m = stages.length;
    const maxGas = Math.ceil(Math.max(4.5, ...stages.flatMap((s) => [s.vo2Lmin || 0, s.vco2Lmin || 0])) * 1.12 * 2) / 2;
    const minRq = 0.75, maxRq = 1.25, spanRq = 0.5;
    const xIdx = (i) => padL + (i / Math.max(1, m - 1)) * pw;
    const yGas = (v) => padT + ph - (v / maxGas) * ph;
    const yRq = (rq) => padT + ph - ((rq - minRq) / spanRq) * ph;

    const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
      const yy = padT + ph - f * ph;
      return `
        <line x1="${padL}" y1="${yy.toFixed(1)}" x2="${width - padR}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" />
        <text x="${padL - 6}" y="${(yy + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#0f5c8a">${(f * maxGas).toFixed(1)} L</text>
        <text x="${width - padR + 6}" y="${(yy + 3).toFixed(1)}" text-anchor="start" font-size="9" fill="#d97706">${(minRq + f * spanRq).toFixed(2)}</text>
      `;
    }).join("");

    const vo2Pts = stages.map((s, i) => `${xIdx(i).toFixed(1)},${yGas(s.vo2Lmin).toFixed(1)}`).join(" ");
    const vco2Pts = stages.filter((s) => typeof s.vco2Lmin === "number").map((s, i) => `${xIdx(i).toFixed(1)},${yGas(s.vco2Lmin).toFixed(1)}`).join(" ");
    const rqPts = stages.filter((s) => typeof s.rq === "number").map((s, i) => `${xIdx(i).toFixed(1)},${yRq(s.rq).toFixed(1)}`).join(" ");

    const dots = stages.map((s, i) => {
      const xx = xIdx(i).toFixed(1);
      let out = `<circle cx="${xx}" cy="${yGas(s.vo2Lmin).toFixed(1)}" r="4" fill="#0f5c8a" stroke="#fff" stroke-width="1" />
                 <text x="${xx}" y="${(yGas(s.vo2Lmin) - 7).toFixed(1)}" text-anchor="middle" font-size="8.8" font-weight="800" fill="#0f5c8a">${s.vo2Lmin.toFixed(2)}</text>`;
      if (typeof s.vco2Lmin === "number") out += `<circle cx="${xx}" cy="${yGas(s.vco2Lmin).toFixed(1)}" r="3.4" fill="#0d9488" />`;
      if (typeof s.rq === "number") out += `<circle cx="${xx}" cy="${yRq(s.rq).toFixed(1)}" r="3" fill="#d97706" />`;
      return out;
    }).join("");

    return `
      <svg viewBox="0 0 ${width} ${height}" class="svg-chart">
        ${grid}
        <line x1="${padL}" y1="${padT + ph}" x2="${width - padR}" y2="${padT + ph}" stroke="#64748b" />
        ${rqPts ? `<polyline fill="none" stroke="#d97706" stroke-width="1.8" stroke-dasharray="3 2" points="${rqPts}" />` : ""}
        ${vco2Pts ? `<polyline fill="none" stroke="#0d9488" stroke-width="2.1" points="${vco2Pts}" />` : ""}
        <polyline fill="none" stroke="#0f5c8a" stroke-width="2.5" points="${vo2Pts}" />
        ${dots}
        ${stages.map((s, i) => `<text x="${xIdx(i).toFixed(1)}" y="${height - 14}" text-anchor="middle" font-size="9" fill="#334155">${s.axisLabel}</text>`).join("")}
        <text x="${padL + pw / 2}" y="${height - 2}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#475569">${maxRampAnalysis?.driverLabel || "Belastning"}</text>
      </svg>`;
  }

  return `<p class="help-text">Indlæs Innocor-data eller indtast VO2/VCO2 for at se kurveforløbet.</p>`;
}

// Reusable HTML builder for Taylor / ACSM VO2max Traffic-Light Panel
export function buildTaylorTrafficLightsHtml(taylorCriteria, { compact = false, title = "Taylors & ACSM VO2max-kriterier" } = {}) {
  if (!taylorCriteria || !Array.isArray(taylorCriteria.items)) return "";

  const badgeCls =
    taylorCriteria.overallState === "green"
      ? "badge-success"
      : taylorCriteria.overallState === "red"
      ? "badge-error"
      : "badge-warning";

  const itemsHtml = taylorCriteria.items
    .map((it) => {
      const stateCls =
        it.state === "green"
          ? "tl-green"
          : it.state === "yellow"
          ? "tl-yellow"
          : it.state === "red"
          ? "tl-red"
          : "";
      return `
        <div class="taylor-light-item ${stateCls}">
          <span class="taylor-bulb" aria-hidden="true"></span>
          <div style="min-width:0;">
            <div class="taylor-txt-title">${it.title}</div>
            <div class="taylor-txt-val">${it.valueText}</div>
          </div>
        </div>`;
    })
    .join("");

  if (compact) {
    return `
      <div style="border:1px solid #cbd5e1;border-top:none;padding:8px;background:#ffffff;">
        <div class="flex-between mb-8">
          <span style="font-size:11px;font-weight:700;color:#334155;">Status:</span>
          <span class="badge ${badgeCls}">${taylorCriteria.overallLabel}</span>
        </div>
        <div class="taylor-grid-compact">${itemsHtml}</div>
      </div>`;
  }

  return `
    <div class="taylor-traffic-card">
      <div class="taylor-header">
        <div>
          <h2 style="font-size:14.5px;font-weight:800;margin:0;">🚦 ${title}</h2>
          <span class="help-text">Grøn = opfyldt · Gul = tæt på / grænseværdi · Rød = ikke opfyldt</span>
        </div>
        <span class="badge ${badgeCls}">${taylorCriteria.overallLabel}</span>
      </div>
      <div class="taylor-grid">${itemsHtml}</div>
    </div>`;
}


export function svgFatChoAreaChart(steps, unit, { width = 540, height = 240 } = {}) {
  const valid = (steps || []).filter(
    (s) =>
      !s.isIncomplete &&
      (Number.isFinite(Number(s.intensity)) || Number.isFinite(Number(s.inclineOrWkg))) &&
      typeof s.metrics?.choKcalMin === "number" &&
      typeof s.metrics?.fatKcalMin === "number"
  );
  if (valid.length < 2) return `<p class="help-text">Kræver VO2 &amp; RQ på mindst 2 trin for fedt/kulhydrat-graf.</p>`;

  const padL = 40, padR = 18, padT = 24, padB = 38;
  const pw = width - padL - padR, ph = height - padT - padB;
  const axis = resolveStepAxisPositions(valid, unit, padL, pw);

  const totals = valid.map((s) => (s.metrics.fatKcalMin || 0) + (s.metrics.choKcalMin || 0));
  const maxKcal = Math.ceil(Math.max(16, ...totals) * 1.15);
  const yPos = (v) => padT + ph - (Math.max(0, v) / maxKcal) * ph;

  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const yy = padT + ph - f * ph;
    return `
      <line x1="${padL}" y1="${yy.toFixed(1)}" x2="${width - padR}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" />
      <text x="${padL - 5}" y="${(yy + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#475569">${Math.round(f * maxKcal)}</text>
    `;
  }).join("");

  // Bottom layer: 0 -> Fat (kcal/min)
  const fatTopPts = valid.map((s, idx) => `${axis.xAtIdx(idx).toFixed(1)},${yPos(s.metrics.fatKcalMin || 0).toFixed(1)}`);
  // Top stacked layer: Fat -> Fat + CHO (Total kcal/min)
  const totalTopPts = valid.map((s, idx) => `${axis.xAtIdx(idx).toFixed(1)},${yPos(totals[idx]).toFixed(1)}`);
  const fatTopReversed = [...fatTopPts].reverse();

  const baseL = `${axis.xAtIdx(0).toFixed(1)},${(padT + ph).toFixed(1)}`;
  const baseR = `${axis.xAtIdx(valid.length - 1).toFixed(1)},${(padT + ph).toFixed(1)}`;

  // 1) Detect FatMax marker (only when meaningful: peak fat >= 1.5 kcal/min ~ 0.16 g/min, and NOT already steeply past FatMax at step 1 with RQ >= 0.90)
  let fatMaxIdx = 0;
  for (let i = 1; i < valid.length; i++) {
    if ((valid[i].metrics.fatKcalMin || 0) > (valid[fatMaxIdx].metrics.fatKcalMin || 0)) {
      fatMaxIdx = i;
    }
  }
  const fmStep = valid[fatMaxIdx];
  const fmFatKcal = fmStep?.metrics?.fatKcalMin || 0;
  const fmFatG = fmStep?.metrics?.fatGMin ?? (fmFatKcal / 9.4);
  const startedAlreadyAboveFatMax =
    fatMaxIdx === 0 &&
    valid.length >= 2 &&
    (valid[1].metrics.fatKcalMin || 0) < fmFatKcal &&
    (valid[0].metrics.rq ?? 0) >= 0.89;

  let fatMaxSvg = "";
  let fatMaxX = null;
  if (fmFatKcal >= 1.5 && !startedAlreadyAboveFatMax) {
    const fx = axis.xAtIdx(fatMaxIdx);
    const fy = yPos(fmFatKcal);
    fatMaxX = fx;
    const fmIntTxt = Number.isFinite(Number(fmStep.intensity))
      ? `${Number(fmStep.intensity).toFixed(unit === "km/t" ? 1 : 0)} ${unit}`
      : "";
    const pillLbl = `FatMax ${fmIntTxt ? `${fmIntTxt} ` : ""}(${fmFatG.toFixed(2)} g/m)`;
    const pwEst = Math.max(76, pillLbl.length * 4.9 + 10);
    const px = Math.max(padL + 2, Math.min(width - padR - pwEst - 2, fx - pwEst / 2));
    fatMaxSvg = `
      <line x1="${fx.toFixed(1)}" y1="${(padT + 14).toFixed(1)}" x2="${fx.toFixed(1)}" y2="${(padT + ph).toFixed(1)}" stroke="#1d4ed8" stroke-width="1.3" stroke-dasharray="3 2" stroke-opacity="0.8" />
      <circle cx="${fx.toFixed(1)}" cy="${fy.toFixed(1)}" r="4.2" fill="#ffffff" stroke="#1d4ed8" stroke-width="2.2" />
      <rect x="${px.toFixed(1)}" y="${(padT - 1).toFixed(1)}" width="${pwEst.toFixed(1)}" height="14.5" rx="4" fill="#eff6ff" stroke="#93c5fd" stroke-width="1" />
      <text x="${(px + pwEst / 2).toFixed(1)}" y="${(padT + 9.5).toFixed(1)}" text-anchor="middle" font-size="8.2" font-weight="800" fill="#1e40af">${pillLbl}</text>
    `;
  }

  // 2) Detect Crossover Point (where CHO kcal/min overtakes Fat kcal/min, i.e. 50% Fat / 50% CHO!)
  // Only shown if step 0 starts with Fat >= CHO and a later step crosses to CHO > Fat!
  let crossoverSvg = "";
  for (let i = 0; i < valid.length - 1; i++) {
    const d0 = (valid[i].metrics.fatKcalMin || 0) - (valid[i].metrics.choKcalMin || 0);
    const d1 = (valid[i + 1].metrics.fatKcalMin || 0) - (valid[i + 1].metrics.choKcalMin || 0);
    if (d0 >= 0 && d1 < 0) {
      const frac = d0 / Math.max(1e-6, d0 - d1);
      const x0 = axis.xAtIdx(i), x1 = axis.xAtIdx(i + 1);
      const cx = x0 + frac * (x1 - x0);
      const fatAtCross = (valid[i].metrics.fatKcalMin || 0) + frac * ((valid[i + 1].metrics.fatKcalMin || 0) - (valid[i].metrics.fatKcalMin || 0));
      const cy = yPos(fatAtCross); // Exactly 50% of total height at the crossover point!
      const i0 = Number(valid[i].intensity), i1 = Number(valid[i + 1].intensity);
      const crossInt = Number.isFinite(i0) && Number.isFinite(i1) ? i0 + frac * (i1 - i0) : null;
      const crossLbl = crossInt !== null
        ? `Crossover ${crossInt.toFixed(unit === "km/t" ? 1 : 0)} ${unit}`
        : "Crossover 50/50";
      const cwEst = Math.max(72, crossLbl.length * 5.0 + 10);
      let cpx = Math.max(padL + 2, Math.min(width - padR - cwEst - 2, cx - cwEst / 2));
      // Stagger label vertically if close to FatMax pill so pills never collide!
      const collideY = fatMaxX !== null && Math.abs(cx - fatMaxX) < 88 ? 16 : 0;
      crossoverSvg = `
        <line x1="${cx.toFixed(1)}" y1="${(padT + 14 + collideY).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${(padT + ph).toFixed(1)}" stroke="#7c2d12" stroke-width="1.3" stroke-dasharray="2 2" stroke-opacity="0.75" />
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.2" fill="#fbbf24" stroke="#92400e" stroke-width="2" />
        <rect x="${cpx.toFixed(1)}" y="${(padT - 1 + collideY).toFixed(1)}" width="${cwEst.toFixed(1)}" height="14.5" rx="4" fill="#fffbeb" stroke="#fcd34d" stroke-width="1" />
        <text x="${(cpx + cwEst / 2).toFixed(1)}" y="${(padT + 9.5 + collideY).toFixed(1)}" text-anchor="middle" font-size="8.2" font-weight="800" fill="#92400e">${crossLbl}</text>
      `;
      break;
    }
  }

  const dots = valid.map((s, idx) => {
    const xx = axis.xAtIdx(idx).toFixed(1);
    return `
      <circle cx="${xx}" cy="${yPos(totals[idx]).toFixed(1)}" r="2.8" fill="#b91c1c" />
      <circle cx="${xx}" cy="${yPos(s.metrics.fatKcalMin || 0).toFixed(1)}" r="2.8" fill="#1d4ed8" />
    `;
  }).join("");

  const xTicks = axis.tickLabels.map((t) => `<text x="${t.x.toFixed(1)}" y="${height - 14}" text-anchor="middle" font-size="9" fill="#475569">${t.label}</text>`).join("");

  return `
    <svg viewBox="0 0 ${width} ${height}" class="svg-chart">
      ${grid}
      <!-- Bottom area: Fedt (0 -> Fat kcal/min) -->
      <polygon points="${baseL} ${fatTopPts.join(" ")} ${baseR}" fill="#2563eb" fill-opacity="0.30" />
      <!-- Top stacked area: CHO (Fat -> Fat + CHO = Total kcal/min) -->
      <polygon points="${fatTopPts[0]} ${totalTopPts.join(" ")} ${fatTopReversed.join(" ")}" fill="#dc2626" fill-opacity="0.26" />

      <polyline fill="none" stroke="#2563eb" stroke-width="2.1" points="${fatTopPts.join(" ")}" />
      <polyline fill="none" stroke="#b91c1c" stroke-width="2.2" points="${totalTopPts.join(" ")}" />
      ${dots}
      ${fatMaxSvg}
      ${crossoverSvg}
      <line x1="${padL}" y1="${padT + ph}" x2="${width - padR}" y2="${padT + ph}" stroke="#64748b" />
      ${xTicks}
      <text x="${padL + pw / 2}" y="${height - 2}" text-anchor="middle" font-size="9" font-weight="600" fill="#64748b">${axis.axisTitle}</text>
    </svg>`;
}

export function svgWassermanChart(steps, unit, { width = 540, height = 235 } = {}) {
  const valid = (steps || []).filter((s) => !s.isIncomplete && (toampNum(s.intensity) !== null || toampNum(s.inclineOrWkg) !== null || typeof s.metrics?.vo2Lmin === "number") && typeof s.metrics?.veVo2 === "number");
  if (valid.length < 2) return `<p class="help-text">Kræver VE, VO2 &amp; VCO2 på mindst 2 trin for Wasserman VT1/VT2-graf.</p>`;

  const padL = 40, padR = 38, padT = 18, padB = 38;
  const pw = width - padL - padR, ph = height - padT - padB;
  const axis = resolveStepAxisPositions(valid, unit, padL, pw);

  const allVals = valid.flatMap((s) => [s.metrics.veVo2, s.metrics.veVco2]).filter((v) => typeof v === "number");
  const minY = Math.max(15, Math.floor(Math.min(...allVals) - 2));
  const maxY = Math.ceil(Math.max(...allVals) + 3);
  const spanY = maxY - minY || 1;

  const yPos = (v) => padT + ph - ((v - minY) / spanY) * ph;
  const yRq = (rq) => padT + ph - ((rq - 0.7) / 0.55) * ph;

  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const yy = padT + ph - f * ph;
    return `
      <line x1="${padL}" y1="${yy.toFixed(1)}" x2="${width - padR}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" />
      <text x="${padL - 5}" y="${(yy + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#475569">${(minY + f * spanY).toFixed(0)}</text>
      <text x="${width - padR + 5}" y="${(yy + 3).toFixed(1)}" text-anchor="start" font-size="9" fill="#15803d">${(0.7 + f * 0.55).toFixed(2)}</text>
    `;
  }).join("");

  const veVo2Pts = valid.map((s, idx) => `${axis.xAtIdx(idx).toFixed(1)},${yPos(s.metrics.veVo2).toFixed(1)}`);
  const veVco2Pts = valid.map((s, idx) => (typeof s.metrics.veVco2 === "number" ? `${axis.xAtIdx(idx).toFixed(1)},${yPos(s.metrics.veVco2).toFixed(1)}` : null)).filter(Boolean);
  const rqPts = valid.map((s, idx) => (typeof s.metrics.rq === "number" ? `${axis.xAtIdx(idx).toFixed(1)},${yRq(s.metrics.rq).toFixed(1)}` : null)).filter(Boolean);

  const dots = valid.map((s, idx) => {
    const xx = axis.xAtIdx(idx);
    let out = `<circle cx="${xx.toFixed(1)}" cy="${yPos(s.metrics.veVo2).toFixed(1)}" r="3.5" fill="#2563eb" />`;
    if (typeof s.metrics.veVco2 === "number") out += `<circle cx="${xx.toFixed(1)}" cy="${yPos(s.metrics.veVco2).toFixed(1)}" r="3.5" fill="#dc2626" />`;
    if (typeof s.metrics.rq === "number") out += `<circle cx="${xx.toFixed(1)}" cy="${yRq(s.metrics.rq).toFixed(1)}" r="3" fill="#16a34a" />`;
    return out;
  }).join("");

  const xTicks = axis.tickLabels.map((t) => `<text x="${t.x.toFixed(1)}" y="${height - 14}" text-anchor="middle" font-size="9" fill="#475569">${t.label}</text>`).join("");

  return `
    <svg viewBox="0 0 ${width} ${height}" class="svg-chart">
      ${grid}
      <polyline fill="none" stroke="#2563eb" stroke-width="2.1" points="${veVo2Pts.join(" ")}" />
      ${veVco2Pts.length >= 2 ? `<polyline fill="none" stroke="#dc2626" stroke-width="2.1" points="${veVco2Pts.join(" ")}" />` : ""}
      ${rqPts.length >= 2 ? `<polyline fill="none" stroke="#16a34a" stroke-width="1.7" stroke-dasharray="3 2" points="${rqPts.join(" ")}" />` : ""}
      ${dots}
      <line x1="${padL}" y1="${padT + ph}" x2="${width - padR}" y2="${padT + ph}" stroke="#64748b" />
      ${xTicks}
      <text x="${padL + pw / 2}" y="${height - 2}" text-anchor="middle" font-size="9" font-weight="600" fill="#64748b">${axis.axisTitle}</text>
    </svg>`;
}

export function svgVentilationRfChart(steps, unit, { width = 540, height = 235 } = {}) {
  const valid = (steps || []).filter((s) => !s.isIncomplete && (toampNum(s.intensity) !== null || toampNum(s.inclineOrWkg) !== null || typeof s.metrics?.vo2Lmin === "number") && typeof s.metrics?.veLmin === "number");
  if (valid.length < 2) return `<p class="help-text">Kræver VE &amp; Rf på mindst 2 trin.</p>`;

  const padL = 40, padR = 34, padT = 18, padB = 38;
  const pw = width - padL - padR, ph = height - padT - padB;
  const axis = resolveStepAxisPositions(valid, unit, padL, pw);

  const maxVe = Math.ceil(Math.max(120, ...valid.map((s) => s.metrics.veLmin || 0)) * 1.1);
  const maxRf = Math.ceil(Math.max(60, ...valid.map((s) => s.metrics.rf || 0)) * 1.1);

  const yVe = (v) => padT + ph - (v / maxVe) * ph;
  const yRf = (v) => padT + ph - (v / maxRf) * ph;

  const vePts = valid.map((s, idx) => `${axis.xAtIdx(idx).toFixed(1)},${yVe(s.metrics.veLmin).toFixed(1)}`);
  const rfPts = valid.map((s, idx) => (typeof s.metrics.rf === "number" ? `${axis.xAtIdx(idx).toFixed(1)},${yRf(s.metrics.rf).toFixed(1)}` : null)).filter(Boolean);

  const grid = [0, 0.5, 1].map((f) => {
    const yy = padT + ph - f * ph;
    return `
      <line x1="${padL}" y1="${yy.toFixed(1)}" x2="${width - padR}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" />
      <text x="${padL - 5}" y="${(yy + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#b91c1c">${Math.round(f * maxVe)}</text>
      <text x="${width - padR + 5}" y="${(yy + 3).toFixed(1)}" text-anchor="start" font-size="9" fill="#2563eb">${Math.round(f * maxRf)}</text>
    `;
  }).join("");

  const xTicks = axis.tickLabels.map((t) => `<text x="${t.x.toFixed(1)}" y="${height - 14}" text-anchor="middle" font-size="9" fill="#475569">${t.label}</text>`).join("");

  return `
    <svg viewBox="0 0 ${width} ${height}" class="svg-chart">
      ${grid}
      <polyline fill="none" stroke="#b91c1c" stroke-width="2.2" points="${vePts.join(" ")}" />
      ${rfPts.length >= 2 ? `<polyline fill="none" stroke="#2563eb" stroke-width="2" points="${rfPts.join(" ")}" />` : ""}
      ${valid.map((s, idx) => `<circle cx="${axis.xAtIdx(idx).toFixed(1)}" cy="${yVe(s.metrics.veLmin).toFixed(1)}" r="3.4" fill="#b91c1c" />`).join("")}
      <line x1="${padL}" y1="${padT + ph}" x2="${width - padR}" y2="${padT + ph}" stroke="#64748b" />
      ${xTicks}
      <text x="${padL + pw / 2}" y="${height - 2}" text-anchor="middle" font-size="9" font-weight="600" fill="#64748b">${axis.axisTitle}</text>
    </svg>`;
}

export function svgMaxTestMultiDevelopmentChart(maxRampAnalysis, { width = 620, height = 290 } = {}) {
  const stages = (maxRampAnalysis?.stages || []).filter((st) => !st.isIncomplete && (typeof st.vo2Lmin === "number" || st.hr));
  if (stages.length < 2) {
    return `<p class="help-text">Indlæs Innocor-data eller indtast mindst 2 trin med VO2/puls for at se udviklingsgrafen.</p>`;
  }

  const padL = 44, padR = 46, padT = 24, padB = 42;
  const pw = width - padL - padR, ph = height - padT - padB;
  const n = stages.length;

  const vo2Vals = stages.flatMap((s) => [s.vo2Lmin, s.vco2Lmin, s.acsmLmin]).filter((v) => typeof v === "number" && v > 0);
  const maxVo2 = Math.ceil(Math.max(4.5, ...(vo2Vals.length ? vo2Vals : [4.5])) * 1.12 * 2) / 2;

  const hrVeVals = stages.flatMap((s) => [s.hr, s.veLmin]).filter((v) => typeof v === "number" && v > 0);
  const maxRight = Math.ceil(Math.max(210, ...(hrVeVals.length ? hrVeVals : [210])) * 1.05 / 10) * 10;

  const xIdx = (i) => padL + (i / Math.max(1, n - 1)) * pw;
  const yLeft = (v) => padT + ph - (v / maxVo2) * ph;
  const yRight = (v) => padT + ph - (v / maxRight) * ph;

  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const yy = padT + ph - f * ph;
    return `
      <line x1="${padL}" y1="${yy.toFixed(1)}" x2="${width - padR}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" />
      <text x="${padL - 6}" y="${(yy + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#0f5c8a">${(f * maxVo2).toFixed(1)} L</text>
      <text x="${width - padR + 6}" y="${(yy + 3).toFixed(1)}" text-anchor="start" font-size="9.5" fill="#b91c1c">${Math.round(f * maxRight)}</text>
    `;
  }).join("");

  const makeLine = (valFn, yFn, color, sw = 2.3, dash = "") => {
    const pts = stages
      .map((s, i) => {
        const v = valFn(s);
        return typeof v === "number" && Number.isFinite(v) && v > 0 ? `${xIdx(i).toFixed(1)},${yFn(v).toFixed(1)}` : null;
      })
      .filter(Boolean);
    return pts.length >= 2
      ? `<polyline fill="none" stroke="${color}" stroke-width="${sw}" ${dash ? `stroke-dasharray="${dash}"` : ""} points="${pts.join(" ")}" />`
      : "";
  };

  const dots = stages.map((s, i) => {
    const xx = xIdx(i);
    let out = "";
    if (typeof s.vo2Lmin === "number" && s.vo2Lmin > 0) {
      const yv = yLeft(s.vo2Lmin);
      out += `<circle cx="${xx.toFixed(1)}" cy="${yv.toFixed(1)}" r="4.2" fill="#0f5c8a" stroke="#fff" stroke-width="1.2" />`;
      out += `<text x="${xx.toFixed(1)}" y="${(yv - 7).toFixed(1)}" text-anchor="middle" font-size="9" font-weight="800" fill="#0f5c8a">${s.vo2Lmin.toFixed(2)}</text>`;
    }
    if (typeof s.vco2Lmin === "number" && s.vco2Lmin > 0) {
      out += `<circle cx="${xx.toFixed(1)}" cy="${yLeft(s.vco2Lmin).toFixed(1)}" r="3.2" fill="#0d9488" />`;
    }
    if (typeof s.hr === "number" && s.hr > 0) {
      const yh = yRight(s.hr);
      out += `<rect x="${(xx - 2.8).toFixed(1)}" y="${(yh - 2.8).toFixed(1)}" width="5.6" height="5.6" fill="#b91c1c" />`;
    }
    if (typeof s.veLmin === "number" && s.veLmin > 0) {
      out += `<circle cx="${xx.toFixed(1)}" cy="${yRight(s.veLmin).toFixed(1)}" r="3" fill="#7c3aed" />`;
    }
    return out;
  }).join("");

  const xTicks = stages.map((s, i) => {
    const xx = xIdx(i);
    return `
      <line x1="${xx.toFixed(1)}" y1="${padT + ph}" x2="${xx.toFixed(1)}" y2="${padT + ph + 4}" stroke="#64748b" />
      <text x="${xx.toFixed(1)}" y="${height - 15}" text-anchor="middle" font-size="9.2" font-weight="600" fill="#334155">${s.axisLabel}</text>
    `;
  }).join("");

  return `
    <svg viewBox="0 0 ${width} ${height}" class="svg-chart" role="img" aria-label="Udvikling under maxtest">
      ${grid}
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ph}" stroke="#64748b" />
      <line x1="${padL}" y1="${padT + ph}" x2="${width - padR}" y2="${padT + ph}" stroke="#64748b" />
      <line x1="${width - padR}" y1="${padT}" x2="${width - padR}" y2="${padT + ph}" stroke="#64748b" />

      <!-- ACSM Theoretical O2 Demand reference line (helps visualize VO2 leveling off!) -->
      ${makeLine((s) => s.acsmLmin, yLeft, "#94a3b8", 1.6, "3 3")}
      <!-- VE (L/min) -->
      ${makeLine((s) => s.veLmin, yRight, "#7c3aed", 1.8)}
      <!-- HR (bpm) -->
      ${makeLine((s) => s.hr, yRight, "#b91c1c", 2.1)}
      <!-- VCO2 (L/min) -->
      ${makeLine((s) => s.vco2Lmin, yLeft, "#0d9488", 2.0, "5 3")}
      <!-- VO2 (L/min) -->
      ${makeLine((s) => s.vo2Lmin, yLeft, "#0f5c8a", 2.7)}

      ${dots}
      ${xTicks}
      <text x="${padL + pw / 2}" y="${height - 2}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#475569">${maxRampAnalysis.driverLabel}</text>
    </svg>`;
}

// Interactive Innocor time-series chart with full Intensity+Incline labels, contiguous ramp columns & green Plateau pills on submax intervals!
export function svgInnocorTimeline(innocor, steps = [], maxData = null, options = {}) {
  const series = innocor?.series || [];
  if (series.length < 3) return "";

  const isPureMaxTest = Boolean(options.isPureMaxTest);
  const isRunning = options.modality !== "cycling";
  const svgId = options.svgId || "innocorTimelineSvg";
  const hoverLineId = options.hoverLineId || "tlHoverLine";
  const stepKindPrefix = options.stepKindPrefix || "step";
  const extraMaxPhaseSteps = Array.isArray(options.maxPhaseSteps) ? options.maxPhaseSteps : [];

  const width = 1060, height = 232;
  const padL = 46, padR = 46, padT = 28, padB = 30;
  const pw = width - padL - padR, ph = height - padT - padB;
  const n = series.length;

  const spikeIdxSet = new Set();
  series.forEach((pt, idx) => {
    if (isMaskOffOrSpikeSample(pt, idx, series)) spikeIdxSet.add(idx);
  });
  const cleanVo2Vals = series
    .filter((pt, idx) => !spikeIdxSet.has(idx) && typeof pt.vo2Lmin === "number" && pt.vo2Lmin > 0)
    .map((pt) => pt.vo2Lmin);
  const maxVo2 = Math.max(4, ...(cleanVo2Vals.length ? cleanVo2Vals : [5])) * 1.1;
  const maxHr = Math.max(205, ...series.map((s) => (s.hr && s.hr < 240 ? s.hr : 0)));

  const xSeq = (seq) => padL + ((seq - 1) / Math.max(1, n - 1)) * pw;
  const rowStepPx = pw / Math.max(1, n - 1);
  const yVo2 = (v) => padT + ph - (Math.min(maxVo2, Math.max(0, v)) / maxVo2) * ph;
  const yHr = (v) => padT + ph - (Math.min(maxHr, Math.max(0, v)) / maxHr) * ph;

  // Omit extreme mask-off spike points from the main VO2 polyline and mark them subtly at the top border instead!
  const vo2Pts = series
    .filter((s, idx) => typeof s.vo2Lmin === "number" && !spikeIdxSet.has(idx))
    .map((s) => `${xSeq(s.seqRow).toFixed(1)},${yVo2(s.vo2Lmin).toFixed(1)}`)
    .join(" ");
  const spikeMarkersSvg = series
    .map((s, idx) => (spikeIdxSet.has(idx) && (s.vo2Lmin || 0) > maxVo2 * 0.85
      ? `<circle cx="${xSeq(s.seqRow).toFixed(1)}" cy="${(padT + 4).toFixed(1)}" r="3" fill="#f59e0b" stroke="#92400e" stroke-width="1"><title>Ignoreret maske-spike (#${s.seqRow}: ${s.vo2Lmin?.toFixed(1)} L/min)</title></circle>`
      : ""))
    .join("");
  const hrPts = series.filter((s) => typeof s.hr === "number" && s.hr > 0).map((s) => `${xSeq(s.seqRow).toFixed(1)},${yHr(s.hr).toFixed(1)}`).join(" ");

  const renderStepBoxGroup = (stepList, prefix, isMaxStyle) => {
    const hasAnyIncline = isRunning && (stepList || []).some((s) => (Number(s.inclineOrWkg) || 0) > 0);
    return (stepList || [])
      .map((s, idx) => ({ s, idx }))
      .filter(({ s }) => !s.isIncomplete && Number.isFinite(Number(s.fromRow)) && Number.isFinite(Number(s.toRow)) && Number(s.fromRow) >= 1 && Number(s.toRow) >= 1)
      .map(({ s, idx }) => {
        const r1 = Math.max(1, Math.min(n, Number(s.fromRow)));
        const r2 = Math.max(r1, Math.min(n, Number(s.toRow)));
        const x1 = Math.max(padL, xSeq(r1) - rowStepPx * 0.42);
        const x2 = Math.min(width - padR, xSeq(r2) + rowStepPx * 0.42);
        const w = Math.max(8, x2 - x1);
        const cx = x1 + w / 2;

        const sampleCnt = r2 - r1 + 1;
        const isGoodCv = typeof s.cvVo2Pct === "number" ? s.cvVo2Pct <= 5.0 : true;
        const isSteadyPlateau = !isMaxStyle && !isPureMaxTest && Boolean(s.metrics?.isSteadyPlateau ?? (sampleCnt >= 6 && typeof s.cvVo2Pct === "number" && s.cvVo2Pct <= 5.0));
        const isStepIncomplete = Boolean(s.isIncomplete);

        const strokeCol = isMaxStyle ? "#be123c" : (isStepIncomplete ? "#d97706" : (isPureMaxTest ? "#0f5c8a" : (isSteadyPlateau ? "#15803d" : (isGoodCv ? "#0f5c8a" : "#d97706"))));
        const fillCol = isMaxStyle ? "#e11d48" : (isStepIncomplete ? "#f59e0b" : (isPureMaxTest ? "#0f5c8a" : (isSteadyPlateau ? "#16a34a" : (isGoodCv ? "#0f5c8a" : "#f59e0b"))));

        const hasSpd = s.intensity !== null && s.intensity !== undefined && s.intensity !== "";
        const incVal = Number(s.inclineOrWkg) || 0;
        const tagLetter = isMaxStyle ? "M" : "T";
        let badgeTxt = `${tagLetter}${idx + 1}`;
        if (hasSpd && isRunning && (hasAnyIncline || isPureMaxTest || isMaxStyle)) badgeTxt = `${s.intensity} · ${incVal}%`;
        else if (hasSpd) badgeTxt = `${tagLetter}${idx + 1} · ${s.intensity}`;
        else if (isRunning && (hasAnyIncline || isPureMaxTest || isMaxStyle)) badgeTxt = `${tagLetter}${idx + 1} · ${incVal}%`;

        const pillW = Math.max(44, Math.min(w - 2 > 46 ? 68 : 58, badgeTxt.length * 5.6 + 10));
        const staggerY = (isPureMaxTest || isMaxStyle) && w < 52 && idx % 2 === 1 ? -11 : 0;

        const plateauPillSvg = isStepIncomplete
          ? `<rect x="${(cx - 33).toFixed(1)}" y="${(padT + ph - 17).toFixed(1)}" width="66" height="14" rx="7" fill="#fef3c7" stroke="#d97706" stroke-width="1.1" style="pointer-events:none;" /><text x="${cx.toFixed(1)}" y="${(padT + ph - 7).toFixed(1)}" text-anchor="middle" font-size="7.8" font-weight="800" fill="#92400e" style="pointer-events:none;">⚠ Ufuldstændig</text>`
          : isSteadyPlateau
          ? `<rect x="${(cx - 24).toFixed(1)}" y="${(padT + ph - 17).toFixed(1)}" width="48" height="14" rx="7" fill="#dcfce7" stroke="#16a34a" stroke-width="1" style="pointer-events:none;" /><text x="${cx.toFixed(1)}" y="${(padT + ph - 7).toFixed(1)}" text-anchor="middle" font-size="8" font-weight="800" fill="#166534" style="pointer-events:none;">✓ Plateau</text>`
          : "";

        return `
          <g class="tl-step-group" data-step-id="${s.id}">
            <rect data-drag-kind="${prefix}-move" data-step-id="${s.id}" x="${x1.toFixed(1)}" y="${padT}" width="${w.toFixed(1)}" height="${ph}" fill="${fillCol}" fill-opacity="${isMaxStyle ? "0.13" : "0.15"}" stroke="${strokeCol}" stroke-width="1.4" ${isStepIncomplete ? 'stroke-dasharray="4 2"' : ''} stroke-opacity="0.82" style="cursor:grab;" />
            <rect data-drag-kind="${prefix}-move" data-step-id="${s.id}" x="${(cx - pillW / 2).toFixed(1)}" y="${(padT - 15 + staggerY).toFixed(1)}" width="${pillW.toFixed(1)}" height="14.5" rx="4" fill="${strokeCol}" style="cursor:grab;" />
            <text data-drag-kind="${prefix}-move" data-step-id="${s.id}" x="${cx.toFixed(1)}" y="${(padT - 4.5 + staggerY).toFixed(1)}" text-anchor="middle" font-size="8.4" font-weight="700" fill="#ffffff" style="cursor:grab;pointer-events:none;">${badgeTxt}</text>
            ${plateauPillSvg}
            <rect data-drag-kind="${prefix}-left" data-step-id="${s.id}" x="${(x1 - 3.5).toFixed(1)}" y="${padT}" width="7" height="${ph}" fill="transparent" style="cursor:ew-resize;" />
            <rect data-drag-kind="${prefix}-right" data-step-id="${s.id}" x="${(x1 + w - 3.5).toFixed(1)}" y="${padT}" width="7" height="${ph}" fill="transparent" style="cursor:ew-resize;" />
          </g>`;
      }).join("");
  };

  const stepBoxes = renderStepBoxGroup(steps, stepKindPrefix, stepKindPrefix === "maxstep");
  const extraMaxBoxes = extraMaxPhaseSteps.length ? renderStepBoxGroup(extraMaxPhaseSteps, "maxstep", true) : "";

  const maxBox = maxData && Number.isFinite(Number(maxData.fromRow)) && Number.isFinite(Number(maxData.toRow))
    ? (() => {
        const r1 = Math.max(1, Math.min(n, Number(maxData.fromRow)));
        const r2 = Math.max(r1, Math.min(n, Number(maxData.toRow)));
        const x1 = Math.max(padL, xSeq(r1) - rowStepPx * 0.35);
        const x2 = Math.min(width - padR, xSeq(r2) + rowStepPx * 0.35);
        const w = Math.max(8, x2 - x1);
        const cx = x1 + w / 2;
        return `
          <g class="tl-max-group">
            <rect data-drag-kind="max-move" x="${x1.toFixed(1)}" y="${padT}" width="${w.toFixed(1)}" height="${ph}" fill="#dc2626" fill-opacity="0.24" stroke="#b91c1c" stroke-width="1.8" stroke-dasharray="3 2" style="cursor:grab;" />
            <rect data-drag-kind="max-move" x="${(cx - 19).toFixed(1)}" y="${padT + 4}" width="38" height="14" rx="3" fill="#b91c1c" style="cursor:grab;" />
            <text x="${cx.toFixed(1)}" y="${padT + 14}" text-anchor="middle" font-size="8.5" font-weight="800" fill="#ffffff" style="pointer-events:none;">MAX</text>
            <rect data-drag-kind="max-left" x="${(x1 - 4).toFixed(1)}" y="${padT}" width="8" height="${ph}" fill="transparent" style="cursor:ew-resize;" />
            <rect data-drag-kind="max-right" x="${(x1 + w - 4).toFixed(1)}" y="${padT}" width="8" height="${ph}" fill="transparent" style="cursor:ew-resize;" />
          </g>`;
      })()
    : "";

  const ticks = [];
  const stepTick = Math.max(6, Math.round(n / 10));
  for (let i = 0; i < n; i += stepTick) {
    const s = series[i];
    ticks.push(`<text x="${xSeq(s.seqRow).toFixed(1)}" y="${height - 8}" text-anchor="middle" font-size="9" fill="#475569">${s.mmss} (#${s.seqRow})</text>`);
  }

  return `
    <svg id="${svgId}" data-total-rows="${n}" data-pad-l="${padL}" data-pad-r="${padR}" data-pad-t="${padT}" data-plot-h="${ph}" data-width="${width}" viewBox="0 0 ${width} ${height}" class="svg-chart timeline-chart-wrap">
      <rect data-drag-kind="bg" x="${padL}" y="${padT}" width="${pw}" height="${ph}" fill="#f8fafc" />
      <line x1="${padL}" y1="${padT}" x2="${width - padR}" y2="${padT}" stroke="#e2e8f0" />
      <line x1="${padL}" y1="${padT + ph / 2}" x2="${width - padR}" y2="${padT + ph / 2}" stroke="#e2e8f0" />
      <line x1="${padL}" y1="${padT + ph}" x2="${width - padR}" y2="${padT + ph}" stroke="#94a3b8" />
      <polyline fill="none" stroke="#0f5c8a" stroke-width="2" style="pointer-events:none;" points="${vo2Pts}" />
      ${spikeMarkersSvg}
      ${hrPts ? `<polyline fill="none" stroke="#dc2626" stroke-width="1.5" stroke-opacity="0.82" style="pointer-events:none;" points="${hrPts}" />` : ""}
      ${stepBoxes}
      ${extraMaxBoxes}
      ${maxBox}
      <line id="${hoverLineId}" x1="0" y1="${padT}" x2="0" y2="${padT + ph}" stroke="#334155" stroke-width="1" stroke-dasharray="2 2" style="display:none;pointer-events:none;" />
      <text x="${padL - 5}" y="${padT + 8}" text-anchor="end" font-size="9" fill="#0f5c8a">${maxVo2.toFixed(1)} L</text>
      <text x="${padL - 5}" y="${padT + ph}" text-anchor="end" font-size="9" fill="#0f5c8a">0</text>
      ${hrPts ? `<text x="${width - padR + 5}" y="${padT + 8}" text-anchor="start" font-size="9" fill="#dc2626">${maxHr} bpm</text>` : ""}
      ${ticks.join("")}
    </svg>`;
}

export function svgCyclingPowerProfileChart(powerProfile, weightKg = 75, { width = 580, height = 225 } = {}) {
  if (!powerProfile) return `<p class="help-text">Indtast tærskler, 5-min All-Out og/eller Peak Power for at se effektpyramiden.</p>`;
  const bars = [
    { label: "LT1 (Aerob base)", sub: "Udholdenhed", watt: powerProfile.lt1Watt, wkg: powerProfile.lt1Wkg, color: "#0284c7" },
    { label: "LT2 (~FTP / Tærskel)", sub: "60 min kapacitet", watt: powerProfile.lt2Watt, wkg: powerProfile.lt2Wkg, color: "#059669" },
    { label: "5 min All-Out (MAP)", sub: "VO2max-effekt", watt: powerProfile.map5MinWatt, wkg: powerProfile.map5MinWkg, color: "#d97706" },
    { label: "Peak Power (Sprint)", sub: "Neuromuskulær max", watt: powerProfile.bestPeakWatt, wkg: powerProfile.bestPeakWkg, color: "#7c3aed" }
  ].filter((b) => typeof b.watt === "number" && b.watt > 0);
  if (!bars.length) return `<p class="help-text">Indtast watt-værdier på submax, 5-min All-Out eller Peak Power for at vise effektprofilen.</p>`;

  const maxW = Math.max(400, ...bars.map((b) => b.watt)) * 1.18;
  const padL = 152, padR = 115, padT = 16, padB = 16;
  const pw = width - padL - padR;
  const rowH = Math.min(46, (height - padT - padB) / Math.max(1, bars.length));

  const rowsSvg = bars.map((b, i) => {
    const y = padT + i * rowH;
    const barH = Math.max(20, rowH - 12);
    const bw = Math.max(8, (b.watt / maxW) * pw);
    const wkgTxt = b.wkg ? ` (${b.wkg.toFixed(2)} W/kg)` : (weightKg > 0 ? ` (${(b.watt / weightKg).toFixed(2)} W/kg)` : "");
    return `
      <g>
        <text x="${padL - 10}" y="${(y + barH / 2 + 1).toFixed(1)}" text-anchor="end" font-size="11" font-weight="800" fill="#0f1d2d">${b.label}</text>
        <text x="${padL - 10}" y="${(y + barH / 2 + 12).toFixed(1)}" text-anchor="end" font-size="9" fill="#64748b">${b.sub}</text>
        <rect x="${padL}" y="${y.toFixed(1)}" width="${pw}" height="${barH.toFixed(1)}" rx="6" fill="#f1f5f9" />
        <rect x="${padL}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${barH.toFixed(1)}" rx="6" fill="${b.color}" />
        <text x="${(padL + bw + 8).toFixed(1)}" y="${(y + barH / 2 + 4).toFixed(1)}" font-size="11.5" font-weight="800" fill="#0f1d2d">${Math.round(b.watt)} W<tspan font-size="10" font-weight="600" fill="#475569">${wkgTxt}</tspan></text>
      </g>`;
  }).join("");

  return `<svg viewBox="0 0 ${width} ${height}" class="svg-chart" role="img" aria-label="Cykel Effektprofil">${rowsSvg}</svg>`;
}
