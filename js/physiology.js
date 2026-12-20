export function toFiniteNum(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim().replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

// js/physiology.js — Exact spreadsheet calculations: Bsln+0.5/1.0/1.5/2.0, cubic ModDmax (only on max), Fat/CHO kcal & g/min, Wasserman/ExCO2, 5-zone & 3-zone models

export function calcAgeYears(dobStr, refDateStr) {
  if (!dobStr) return null;
  const dob = new Date(dobStr);
  const ref = refDateStr ? new Date(refDateStr) : new Date();
  if (isNaN(dob.getTime()) || isNaN(ref.getTime())) return null;
  const diffMs = ref.getTime() - dob.getTime();
  return diffMs > 0 ? diffMs / (365.2425 * 24 * 3600 * 1000) : null;
}

// Tanaka theoretical max HR: 208 - 0.7 * age (matches Mingus 20.99 yr -> 193.3 bpm in your spreadsheet!)
export function calcTheoreticalMaxHr(dobStr, testDateStr) {
  const age = calcAgeYears(dobStr, testDateStr);
  if (age === null) return null;
  return +(208 - 0.7 * age).toFixed(1);
}

export function speedToPaceMmSs(kmh) {
  if (!Number.isFinite(kmh) || kmh <= 0) return "–";
  const totalSec = Math.round((60 / kmh) * 60);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}.${String(s).padStart(2, "0")}`;
}

export function linearRegression(points) {
  const valid = points.filter((p) => typeof p.x === "number" && Number.isFinite(p.x) && typeof p.y === "number" && Number.isFinite(p.y));
  if (valid.length < 2) return null;
  const n = valid.length;
  const sumX = valid.reduce((s, p) => s + p.x, 0);
  const sumY = valid.reduce((s, p) => s + p.y, 0);
  const sumXY = valid.reduce((s, p) => s + p.x * p.y, 0);
  const sumXX = valid.reduce((s, p) => s + p.x * p.x, 0);
  const denom = n * sumXX - sumX * sumX;
  if (Math.abs(denom) < 1e-12) return null;
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  const meanY = sumY / n;
  let ssTot = 0, ssRes = 0;
  for (const p of valid) {
    const pred = slope * p.x + intercept;
    ssTot += (p.y - meanY) ** 2;
    ssRes += (p.y - pred) ** 2;
  }
  const r2 = ssTot > 0 ? Math.max(0, 1 - ssRes / ssTot) : 1;
  return { slope, intercept, r2, n };
}

// Fit 3rd-degree polynomial y = a*x^3 + b*x^2 + c*x + d via normal equations (Gaussian elimination)
function fitCubicPolynomial(xs, ys) {
  const n = xs.length;
  if (n < 4) return null;
  const deg = 3;
  const m = deg + 1;
  const A = Array.from({ length: m }, () => Array(m + 1).fill(0));
  for (let r = 0; r < m; r++) {
    for (let c = 0; c < m; c++) {
      const pow = 2 * deg - r - c;
      A[r][c] = xs.reduce((s, x) => s + Math.pow(x, pow), 0);
    }
    const yPow = deg - r;
    A[r][m] = xs.reduce((s, x, idx) => s + ys[idx] * Math.pow(x, yPow), 0);
  }
  // Gaussian elimination with partial pivoting
  for (let i = 0; i < m; i++) {
    let maxRow = i;
    for (let k = i + 1; k < m; k++) {
      if (Math.abs(A[k][i]) > Math.abs(A[maxRow][i])) maxRow = k;
    }
    [A[i], A[maxRow]] = [A[maxRow], A[i]];
    if (Math.abs(A[i][i]) < 1e-12) return null;
    for (let k = i + 1; k < m; k++) {
      const f = A[k][i] / A[i][i];
      for (let j = i; j <= m; j++) A[k][j] -= f * A[i][j];
    }
  }
  const coeffs = Array(m).fill(0);
  for (let i = m - 1; i >= 0; i--) {
    let sum = A[i][m];
    for (let j = i + 1; j < m; j++) sum -= A[i][j] * coeffs[j];
    coeffs[i] = sum / A[i][i];
  }
  return coeffs; // [a, b, c, d]
}

// Exact Bishop (1998) Modified Dmax matching spreadsheet (13.662 km/t on Mingus Test 1!)
function calculateCubicModDmax(pts) {
  if (pts.length < 4) return null;
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.lac);
  const coeffs = fitCubicPolynomial(xs, ys);
  if (!coeffs) return null;
  const [a, b, c, d] = coeffs;

  // Point preceding the first lactate increase >= 0.4 mmol/L
  let startIdx = 0;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].lac - pts[i - 1].lac >= 0.4) {
      startIdx = i - 1;
      break;
    }
  }
  const x1 = xs[startIdx], y1 = ys[startIdx];
  const x2 = xs[xs.length - 1], y2 = ys[ys.length - 1];
  if (x2 <= x1) return null;

  const slope = (y2 - y1) / (x2 - x1);
  // Solve 3*a*x^2 + 2*b*x + (c - slope) = 0
  const A = 3 * a, B = 2 * b, C = c - slope;
  let bestX = null;
  if (Math.abs(A) < 1e-12) {
    if (Math.abs(B) > 1e-12) {
      const root = -C / B;
      if (root >= x1 && root <= x2) bestX = root;
    }
  } else {
    const disc = B * B - 4 * A * C;
    if (disc >= 0) {
      const r1 = (-B + Math.sqrt(disc)) / (2 * A);
      const r2 = (-B - Math.sqrt(disc)) / (2 * A);
      const cands = [r1, r2].filter((r) => r >= x1 && r <= x2);
      // Pick the root where line is ABOVE the curve (y_line - y_poly > 0) with maximum positive distance
      let maxDiff = -Infinity;
      for (const r of cands) {
        const yPoly = ((a * r + b) * r + c) * r + d;
        const yLine = y1 + slope * (r - x1);
        const diff = yLine - yPoly;
        if (diff > maxDiff) {
          maxDiff = diff;
          bestX = r;
        }
      }
    }
  }

  if (bestX === null) return null;
  const lacAtBest = ((a * bestX + b) * bestX + c) * bestX + d;
  return { intensity: bestX, lactate: Math.max(0, lacAtBest) };
}

function interpolateXAtLactate(pts, targetLac) {
  let minIdx = 0;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].lac <= pts[minIdx].lac) minIdx = i;
  }
  for (let i = minIdx; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (a.lac <= targetLac && b.lac >= targetLac) {
      const dLac = b.lac - a.lac;
      if (Math.abs(dLac) < 1e-9) return a.x;
      return a.x + ((targetLac - a.lac) / dLac) * (b.x - a.x);
    }
  }
  return null;
}

export function interpolateLactateAtIntensity(steps, targetX) {
  if (!Number.isFinite(targetX)) return null;
  const pts = (steps || [])
    .filter((s) => toFiniteNum(s.intensity) !== null && toFiniteNum(s.lactate) !== null)
    .map((s) => ({ x: Number(s.intensity), lac: Number(s.lactate) }))
    .sort((a, b) => a.x - b.x);
  if (!pts.length) return null;
  if (pts.length === 1) return Math.abs(pts[0].x - targetX) < 0.01 ? pts[0].lac : null;
  if (targetX <= pts[0].x) return pts[0].lac;
  if (targetX >= pts[pts.length - 1].x) return pts[pts.length - 1].lac;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (targetX >= a.x && targetX <= b.x) {
      const dx = b.x - a.x;
      if (Math.abs(dx) < 1e-9) return a.lac;
      return a.lac + ((targetX - a.x) / dx) * (b.lac - a.lac);
    }
  }
  return null;
}

// Lactate calculation table: Bsln+0.5, Bsln+1.0, Bsln+1.5, Bsln+2.0 — and ModDmax ONLY when it is a max step test!
export function computeLactateCalculationsTable(steps, hrReg, vo2Reg, showModDmax) {
  const pts = steps
    .filter((s) => toFiniteNum(s.intensity) !== null && toFiniteNum(s.lactate) !== null)
    .map((s) => ({ x: Number(s.intensity), lac: Number(s.lactate), hr: Number(s.hr) }))
    .sort((a, b) => a.x - b.x);

  if (pts.length < 2) return [];

  const earlySlice = pts.slice(0, Math.min(3, pts.length));
  const earlyMin = Math.min(...earlySlice.map((p) => p.lac));
  const overallMin = Math.min(...pts.map((p) => p.lac));
  const bsln = overallMin < earlyMin ? overallMin : earlyMin;
  // Pick the LAST point at the baseline minimum before lactate starts climbing (e.g. 11.0 km/t @ 2.8 mM after 10.0 km/t @ 2.9 mM!)
  let bslnIdx = 0;
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].lac <= bsln + 0.001) bslnIdx = i;
  }
  const bslnPt = pts[bslnIdx];
  const hrAt = (x) => (hrReg && typeof x === "number" ? hrReg.slope * x + hrReg.intercept : null);
  const vo2At = (x) => (vo2Reg && typeof x === "number" ? vo2Reg.slope * x + vo2Reg.intercept : null);

  const bslnRow = {
    id: "bsln_base",
    label: "Bsln (Bundpunkt)",
    role: "bsln",
    available: Boolean(bslnPt),
    intensity: bslnPt ? bslnPt.x : null,
    lactate: bslnPt ? bslnPt.lac : null,
    hr: bslnPt ? (Number.isFinite(bslnPt.hr) && bslnPt.hr > 0 ? bslnPt.hr : hrAt(bslnPt.x)) : null,
    vo2: bslnPt ? vo2At(bslnPt.x) : null
  };

  const rows = [
    { id: "bsln_05", label: "Bsln + 0.5 (LT1)", offset: 0.5, role: "lt1" },
    { id: "bsln_10", label: "Bsln + 1.0", offset: 1.0, role: "lt1_alt" },
    { id: "bsln_15", label: "Bsln + 1.5 (LT2)", offset: 1.5, role: "lt2" },
    { id: "bsln_20", label: "Bsln + 2.0", offset: 2.0, role: "lt2_alt" }
  ].map((item) => {
    const target = bsln + item.offset;
    const xVal = interpolateXAtLactate(pts, target);
    return {
      id: item.id,
      label: item.label,
      role: item.role,
      available: xVal !== null,
      intensity: xVal,
      lactate: xVal !== null ? target : null,
      hr: xVal !== null ? hrAt(xVal) : null,
      vo2: xVal !== null ? vo2At(xVal) : null
    };
  });

  if (showModDmax) {
    const mod = calculateCubicModDmax(pts);
    if (mod) {
      rows.push({
        id: "mod_dmax",
        label: "ModDmax",
        role: "lt2",
        available: true,
        intensity: mod.intensity,
        lactate: mod.lactate,
        hr: hrAt(mod.intensity),
        vo2: vo2At(mod.intensity)
      });
    }
  }

  return [bslnRow, ...rows];
}

function computeStepPlateauStatus(step, rawSeries, isPureMaxTest) {
  const f = Number(step.fromRow);
  const t = Number(step.toRow);
  const cv = typeof step.cvVo2Pct === "number" ? step.cvVo2Pct : null;
  if (isPureMaxTest) {
    return { durationSec: Number.isFinite(f) && Number.isFinite(t) && t >= f ? (t - f + 1) * 10 : null, isSteadyPlateau: false, vo2DriftMl: null };
  }

  let sampleCount = Number.isFinite(f) && Number.isFinite(t) && t >= f ? (t - f + 1) : 0;
  let durationSec = sampleCount > 0 ? sampleCount * 10 : null;
  let vo2DriftMl = typeof step.vo2DriftMl === "number" ? step.vo2DriftMl : null;

  if (rawSeries.length > 0 && sampleCount > 0) {
    const slice = rawSeries.filter((r) => r.seqRow >= f && r.seqRow <= t);
    if (slice.length > 0) {
      sampleCount = slice.length;
      const s0 = slice[0].sec, s1 = slice[slice.length - 1].sec;
      durationSec = Number.isFinite(s0) && Number.isFinite(s1) && s1 >= s0 ? (s1 - s0) + 10 : slice.length * 10;
      const vo2s = slice.map((x) => x.vo2Lmin).filter((v) => typeof v === "number" && v > 0);
      const half = Math.floor(vo2s.length / 2);
      if (half >= 2) {
        const m1 = vo2s.slice(0, half).reduce((a, b) => a + b, 0) / half;
        const m2 = vo2s.slice(-half).reduce((a, b) => a + b, 0) / half;
        vo2DriftMl = (m2 - m1) * 1000;
      }
    }
  }

  // Steady-state plateau on submax / long intervals: >= 50s (>= 5 samples), CV% <= 5.0%, and |drift| <= 135 mL/min
  const isSteadyPlateau = Boolean(
    sampleCount >= 5 &&
    (durationSec === null || durationSec >= 45) &&
    cv !== null &&
    cv <= 5.0 &&
    (vo2DriftMl === null || Math.abs(vo2DriftMl) <= 135)
  );

  return { sampleCount, durationSec, vo2DriftMl, isSteadyPlateau };
}

function detectStepIncompleteStatus(step, idx, allSteps, isMaxTest) {
  if (step.isIncomplete === true) return { isIncomplete: true, reason: "Markeret ufuldstændigt" };
  if (step.isIncomplete === false) return { isIncomplete: false, reason: "" };

  const isLast = idx === allSteps.length - 1;
  if (!isLast || allSteps.length < 3) return { isIncomplete: false, reason: "" };

  const r1 = Number(step.fromRow);
  const r2 = Number(step.toRow);
  const hasRows = Number.isFinite(r1) && Number.isFinite(r2) && r2 >= r1;
  const sampleCnt = hasRows ? (r2 - r1 + 1) : null;

  const prevVo2 = allSteps[idx - 1]?.vo2Lmin;
  const curVo2 = step.vo2Lmin;
  const vo2DidNotRise = typeof prevVo2 === "number" && typeof curVo2 === "number" && curVo2 < prevVo2 + 0.05;

  if (isMaxTest && sampleCnt !== null && sampleCnt <= 4 && vo2DidNotRise) {
    return { isIncomplete: true, reason: `Kort sluttrin (${sampleCnt * 10}s) før VO2 nåede op` };
  }
  return { isIncomplete: false, reason: "" };
}

function detectStepGasAnomaly(vo2Lmin, vco2Lmin, rq, stepIndex = 0, allSteps = []) {
  const reasons = [];
  if (typeof vo2Lmin === "number" && Number.isFinite(vo2Lmin) && vo2Lmin < 0.25) {
    reasons.push(`VO2 for lav (${vo2Lmin.toFixed(2)} L/min)`);
  }
  if (typeof vco2Lmin === "number" && Number.isFinite(vco2Lmin) && vco2Lmin < 0.05) {
    reasons.push(`VCO2 for lav (${vco2Lmin.toFixed(2)} L/min)`);
  }
  if (typeof rq === "number" && Number.isFinite(rq) && (rq < 0.65 || rq > 1.30)) {
    reasons.push(`RQ uden for interval (${rq.toFixed(2)})`);
  }
  if (typeof vo2Lmin === "number" && Number.isFinite(vo2Lmin) && vo2Lmin >= 0.25 && Array.isArray(allSteps) && allSteps.length >= 3) {
    const prevVo2 = Number(allSteps[Math.max(0, stepIndex - 1)]?.vo2Lmin);
    const nextVo2 = Number(allSteps[Math.min(allSteps.length - 1, stepIndex + 1)]?.vo2Lmin);
    if (stepIndex > 0 && Number.isFinite(prevVo2) && prevVo2 > 0.8 && vo2Lmin < prevVo2 * 0.45) {
      reasons.push(`Kraftigt fald i VO2 (${vo2Lmin.toFixed(2)} L/min vs ${prevVo2.toFixed(2)} L/min)`);
    } else if (stepIndex === 0 && Number.isFinite(nextVo2) && nextVo2 > 1.0 && vo2Lmin < nextVo2 * 0.35) {
      reasons.push(`Urealistisk lav VO2 på 1. trin (${vo2Lmin.toFixed(2)} L/min)`);
    }
  }
  return {
    hasGasAnomaly: reasons.length > 0,
    gasAnomalyReason: reasons.join(" · ")
  };
}

function enrichStepArray(stepsArr, rawSeries, test, weightKg, isPureMaxPhase = false) {
  return (stepsArr || []).map((s, idx) => {
    const intensity = Number(s.intensity);
    const vo2Lmin = typeof s.vo2Lmin === "number" && Number.isFinite(s.vo2Lmin) ? s.vo2Lmin : null;
    const vco2Lmin = typeof s.vco2Lmin === "number" && Number.isFinite(s.vco2Lmin) ? s.vco2Lmin : null;
    const veLmin = typeof s.veLmin === "number" && Number.isFinite(s.veLmin) ? s.veLmin : null;
    const rf = typeof s.rf === "number" && Number.isFinite(s.rf) ? s.rf : null;
    const rq = (s.rqManual && typeof s.rq === "number" && Number.isFinite(s.rq)) ? s.rq : (vo2Lmin && vco2Lmin && vo2Lmin > 0 ? vco2Lmin / vo2Lmin : (typeof s.rq === "number" ? s.rq : null));
    const gasAnom = detectStepGasAnomaly(vo2Lmin, vco2Lmin, rq, idx, stepsArr);
    const hasGasAnomaly = gasAnom.hasGasAnomaly;
    const gasAnomalyReason = gasAnom.gasAnomalyReason;
    const badVo2 = Boolean((typeof vo2Lmin === "number" && Number.isFinite(vo2Lmin) && vo2Lmin < 0.25) || (hasGasAnomaly && typeof vo2Lmin === "number" && Number.isFinite(vo2Lmin) && vo2Lmin < 0.5));
    const badVco2 = Boolean((typeof vco2Lmin === "number" && Number.isFinite(vco2Lmin) && vco2Lmin < 0.05) || (hasGasAnomaly && typeof vco2Lmin === "number" && Number.isFinite(vco2Lmin) && vco2Lmin < 0.25));
    const badRq = Boolean(typeof rq === "number" && Number.isFinite(rq) && (rq < 0.65 || rq > 1.30));

    const vo2MlKgMin = vo2Lmin !== null && weightKg > 0 ? (vo2Lmin * 1000) / weightKg : null;
    const incInfo = detectStepIncompleteStatus(s, idx, stepsArr, isPureMaxPhase);
    const stepExcludedFromEconomy = Boolean(incInfo.isIncomplete || hasGasAnomaly);

    let economyValue = null;
    let economyExcludedReason = null;
    if (!stepExcludedFromEconomy && intensity > 0 && !isPureMaxPhase) {
      if (badRq) {
        economyExcludedReason = "Ugyldig RQ";
      } else if (typeof rq === "number" && Number.isFinite(rq) && rq > 1.00) {
        economyExcludedReason = "RQ > 1,00 (anaerobt bidrag)";
      } else if (test.modality === "running") {
        if (vo2MlKgMin !== null) economyValue = vo2MlKgMin * (60 / intensity);
      } else if (vo2Lmin !== null) {
        const kcalM = vco2Lmin !== null ? (3.869 * vo2Lmin + 1.195 * vco2Lmin) : (vo2Lmin * 4.9);
        if (kcalM > 0) economyValue = ((intensity * 0.014333) / kcalM) * 100;
      }
    }

    let kcalMin = null, fatKcalMin = null, choKcalMin = null, fatGMin = null, choGMin = null, veVo2 = null, veVco2 = null, exCo2 = null;
    if (vo2Lmin !== null && rq !== null) {
      const vco2Est = vco2Lmin !== null ? vco2Lmin : vo2Lmin * rq;
      kcalMin = 3.869 * vo2Lmin + 1.195 * vco2Est;
      const fatShare = Math.max(0, Math.min(1, (1.0 - rq) / 0.3));
      const choShare = 1.0 - fatShare;
      fatKcalMin = kcalMin * fatShare;
      choKcalMin = kcalMin * choShare;
      fatGMin = fatKcalMin / 9.4;
      choGMin = choKcalMin / 4.2;
      if (veLmin !== null && vo2Lmin > 0) veVo2 = veLmin / vo2Lmin;
      if (veLmin !== null && vco2Est > 0) veVco2 = veLmin / vco2Est;
      if (vco2Est > 0 && vo2Lmin > 0) exCo2 = (vco2Est * vco2Est) / vo2Lmin - vco2Est;
    }

    return {
      ...s,
      isIncomplete: incInfo.isIncomplete,
      incompleteReason: incInfo.reason,
      hasGasAnomaly,
      gasAnomalyReason,
      badVo2,
      badVco2,
      badRq,
      metrics: {
        vo2Lmin,
        vco2Lmin,
        veLmin,
        rf,
        vtL: veLmin !== null && rf !== null && rf > 0 ? veLmin / rf : null,
        o2Pulse: vo2Lmin !== null && Number(s.hr) > 30 ? (vo2Lmin * 1000) / Number(s.hr) : null,
        caloricCostKcalKgKm: test.modality === "running" && !isPureMaxPhase && kcalMin !== null && weightKg > 0 && intensity > 0 ? (kcalMin / weightKg) * (60 / intensity) : null,
        vo2MlKgMin,
        rq,
        hasGasAnomaly,
        gasAnomalyReason,
        badVo2,
        badVco2,
        badRq,
        economyValue,
        economyExcludedReason,
        kcalMin,
        fatKcalMin,
        choKcalMin,
        fatGMin,
        choGMin,
        veVo2,
        veVco2,
        exCo2,
        cvVo2Pct: typeof s.cvVo2Pct === "number" ? s.cvVo2Pct : null,
        ...computeStepPlateauStatus(s, rawSeries, isPureMaxPhase)
      }
    };
  });
}

const COGGAN_TIER_LABELS = ["Motionist", "Klub", "Licens", "Konkurrence", "Elite / Top"];

function calcAgeYearsOnDate(dobStr, refDateStr) {
  if (!dobStr) return null;
  const dob = new Date(dobStr);
  if (Number.isNaN(dob.getTime())) return null;
  const ref = refDateStr ? new Date(refDateStr) : new Date();
  const base = Number.isNaN(ref.getTime()) ? new Date() : ref;
  let age = base.getFullYear() - dob.getFullYear();
  const mDiff = base.getMonth() - dob.getMonth();
  if (mDiff < 0 || (mDiff === 0 && base.getDate() < dob.getDate())) age--;
  return age >= 5 && age <= 110 ? age : null;
}

function classifyCogganMetric(wkg, watt, cuts, minVal, maxVal) {
  if (typeof wkg !== "number" || !Number.isFinite(wkg) || wkg <= 0) return null;
  const [c1, c2, c3, c4] = cuts;
  let tierIdx = 0;
  let score = 1.0;
  if (wkg < c1) {
    tierIdx = 0;
    score = 1.0 + Math.max(0, (wkg - minVal) / Math.max(0.1, c1 - minVal)) * 0.99;
  } else if (wkg < c2) {
    tierIdx = 1;
    score = 2.0 + ((wkg - c1) / Math.max(0.1, c2 - c1)) * 0.99;
  } else if (wkg < c3) {
    tierIdx = 2;
    score = 3.0 + ((wkg - c2) / Math.max(0.1, c3 - c2)) * 0.99;
  } else if (wkg < c4) {
    tierIdx = 3;
    score = 4.0 + ((wkg - c3) / Math.max(0.1, c4 - c3)) * 0.99;
  } else {
    tierIdx = 4;
    score = 5.0 + Math.min(0.65, ((wkg - c4) / Math.max(0.1, maxVal - c4)) * 0.65);
  }
  const pctPos = Math.max(4, Math.min(96, ((score - 1.0) / 4.5) * 100));
  return {
    wkg: +wkg.toFixed(2),
    watt: watt ? Math.round(watt) : null,
    tierIdx,
    tierLabel: COGGAN_TIER_LABELS[tierIdx],
    score: +score.toFixed(2),
    pctPos: +pctPos.toFixed(1),
    cuts: cuts.map((v) => +v.toFixed(1))
  };
}

function buildCogganProfile({ isFemale, age, sprintWkg, sprintWatt, mapWkg, mapWatt, ftpWkg, ftpWatt }) {
  const isYouth15To17 = typeof age === "number" && age >= 15 && age <= 17;
  const isJuniorUnder15 = typeof age === "number" && age < 15;
  const aeroScale = isJuniorUnder15 ? 0.85 : (isYouth15To17 ? 0.90 : 1.0);
  const sprintScale = isJuniorUnder15 ? 0.82 : (isYouth15To17 ? 0.88 : 1.0);

  const baseMale = {
    sprint: { cuts: [11.0, 14.0, 16.5, 19.0], min: 7.5, max: 22.5 },
    map5:   { cuts: [3.4, 4.2, 5.0, 5.8],     min: 2.2, max: 7.0 },
    ftp:    { cuts: [2.8, 3.5, 4.2, 5.0],     min: 1.8, max: 6.0 }
  };
  const baseFemale = {
    sprint: { cuts: [9.5, 11.8, 13.8, 15.8],  min: 6.5, max: 18.5 },
    map5:   { cuts: [2.9, 3.6, 4.3, 5.0],     min: 1.9, max: 6.0 },
    ftp:    { cuts: [2.4, 3.0, 3.6, 4.3],     min: 1.5, max: 5.2 }
  };
  const base = isFemale ? baseFemale : baseMale;
  const scaleArr = (arr, f) => arr.map((v) => +(v * f).toFixed(2));

  const sprint = classifyCogganMetric(
    sprintWkg, sprintWatt,
    scaleArr(base.sprint.cuts, sprintScale),
    base.sprint.min * sprintScale,
    base.sprint.max * sprintScale
  );
  const map5 = classifyCogganMetric(
    mapWkg, mapWatt,
    scaleArr(base.map5.cuts, aeroScale),
    base.map5.min * aeroScale,
    base.map5.max * aeroScale
  );
  const ftp = classifyCogganMetric(
    ftpWkg, ftpWatt,
    scaleArr(base.ftp.cuts, aeroScale),
    base.ftp.min * aeroScale,
    base.ftp.max * aeroScale
  );

  const sexTxt = isFemale ? "Kvinde" : "Mand";
  const basisLabel = isYouth15To17
    ? `${sexTxt} · ${age} år (15–17 år ungeskala)`
    : isJuniorUnder15
    ? `${sexTxt} · ${age} år (ungdomsskala)`
    : `${sexTxt} · Coggan W/kg`;

  return {
    basisLabel,
    isFemale,
    isYouth: isYouth15To17 || isJuniorUnder15,
    age,
    tierLabels: COGGAN_TIER_LABELS,
    sprint,
    map5,
    ftp
  };
}

function computeCyclingPowerProfile({ test, athleteProfile = {}, weightKg, lt1, lt2, allOut5MinWatt, peakStepWatt }) {
  if (test.modality !== "cycling") return null;
  const attempts = Array.isArray(test.peakPowerAttempts) ? test.peakPowerAttempts : [];
  let bestPeakWatt = null, bestAvgSprintWatt = null, bestDurationSec = null, bestMaxRpm = null, bestAvgRpm = null;
  for (const att of attempts) {
    const mw = toFiniteNum(att?.maxWatt);
    const aw = toFiniteNum(att?.avgWatt);
    const mrpm = toFiniteNum(att?.maxRpm);
    const arpm = toFiniteNum(att?.avgRpm);
    if (mw !== null && mw > 0 && (bestPeakWatt === null || mw > bestPeakWatt)) {
      bestPeakWatt = mw;
      if (aw && aw > 0) bestAvgSprintWatt = aw;
      bestDurationSec = toFiniteNum(att?.durationSec) || 6;
      if (mrpm && mrpm > 0) bestMaxRpm = Math.round(mrpm);
      if (arpm && arpm > 0) bestAvgRpm = Math.round(arpm);
    } else if (aw !== null && aw > 0 && (bestAvgSprintWatt === null || aw > bestAvgSprintWatt)) {
      bestAvgSprintWatt = aw;
    }
    if (mrpm && mrpm > 0 && (bestMaxRpm === null || mrpm > bestMaxRpm) && !bestPeakWatt) {
      bestMaxRpm = Math.round(mrpm);
    }
  }

  const lt1W = lt1?.intensity && lt1.intensity > 0 ? lt1.intensity : null;
  const lt2W = lt2?.intensity && lt2.intensity > 0 ? lt2.intensity : null;
  const is5MinMap = Boolean(allOut5MinWatt && allOut5MinWatt > 0);
  const mapW = is5MinMap ? allOut5MinWatt : (peakStepWatt && peakStepWatt > 0 ? peakStepWatt : null);
  const mapLabel = is5MinMap ? "5-min MAP" : "Max-effekt (MAP)";

  const sprintRefWatt = bestAvgSprintWatt || bestPeakWatt || null;
  const aprWatt = bestPeakWatt && mapW && bestPeakWatt > mapW ? bestPeakWatt - mapW : null;
  const mapToLt2Pct = mapW && lt2W ? (mapW / lt2W) * 100 : null;
  const lt2PctOfMap = mapW && lt2W ? (lt2W / mapW) * 100 : null;
  const peakToLt2Ratio = bestPeakWatt && lt2W ? bestPeakWatt / lt2W : null;
  const sprintToLt2Ratio = sprintRefWatt && lt2W ? sprintRefWatt / lt2W : null;
  const sprintToMapRatio = sprintRefWatt && mapW ? sprintRefWatt / mapW : null;
  const peakToMapRatio = bestPeakWatt && mapW ? bestPeakWatt / mapW : null;

  let riderType = null, riderTypeShort = null, riderAdvice = null;
  if (lt2PctOfMap !== null && sprintRefWatt) {
    if (lt2PctOfMap >= 84 && (sprintToLt2Ratio === null || sprintToLt2Ratio < 3.2)) {
      riderType = "Diesel / Udholdenheds- & Enkeltstartsprofil";
      riderTypeShort = "Diesel / Enkeltstart";
      riderAdvice = `Høj fraktionel tærskel (LT2 = ${lt2PctOfMap.toFixed(0)}% af ${mapLabel}). Stærk evne til at holde høj watt over lang tid; loftet løftes bedst med VO2max-intervaller og anaerob kapacitet.`;
    } else if ((sprintToLt2Ratio && sprintToLt2Ratio >= 3.6) || (peakToLt2Ratio && peakToLt2Ratio >= 4.0) || lt2PctOfMap <= 77) {
      riderType = "Eksplosiv Puncheur / Sprinter-profil";
      riderTypeShort = "Puncheur / Sprinter";
      if (lt2PctOfMap <= 78) {
        riderAdvice = `Stor anaerob reserve (${aprWatt ? `+${Math.round(aprWatt)} W over MAP` : "høj Peak Power"}) og bredt spænd fra LT2 til ${mapLabel} (${lt2PctOfMap.toFixed(0)}%). Stort potentiale i submaksimalt tærskel- og Zone 2-arbejde for at løfte FTP/LT2 op mod loftet.`;
      } else {
        riderAdvice = `Stor anaerob reserve (${aprWatt ? `+${Math.round(aprWatt)} W over MAP` : "høj Peak Power"}) kombineret med en solid tærskeludnyttelse (LT2 = ${lt2PctOfMap.toFixed(0)}% af ${mapLabel}). Det videre løft ligger primært i at hæve det aerobe loft (MAP/VO2max).`;
      }
    } else {
      riderType = "Allround Cykelprofil";
      riderTypeShort = "Allround";
      riderAdvice = `Harmonisk balance mellem aerob tærskel (LT2 = ${lt2PctOfMap.toFixed(0)}% af ${mapLabel}), VO2max-effekt og eksplosiv sprint.`;
    }
  } else if (lt2PctOfMap !== null) {
    riderType = lt2PctOfMap >= 84 ? "Diesel / Høj tærskeludnyttelse" : (lt2PctOfMap <= 77 ? "Højt VO2max-loft ift. LT2" : "Harmonisk tærskel/MAP-profil");
    riderTypeShort = lt2PctOfMap >= 84 ? "Diesel / Udholdenhed" : (lt2PctOfMap <= 77 ? "VO2max-domineret" : "Allround");
    riderAdvice = `LT2 udgør ${lt2PctOfMap.toFixed(0)}% af ${mapLabel} (normalområde 78–85%).`;
  } else if (sprintToMapRatio !== null) {
    if (sprintToMapRatio >= 3.3 || (peakToMapRatio && peakToMapRatio >= 3.7)) {
      riderType = "Eksplosiv Puncheur / Sprinter-profil";
      riderTypeShort = "Puncheur / Sprinter";
      riderAdvice = `Meget høj sprinteffekt ift. aerob max-effekt (${sprintToMapRatio.toFixed(1)}× MAP${aprWatt ? ` · APR +${Math.round(aprWatt)} W` : ""}). Profilen er eksplosivt domineret med primært udviklingspotentiale i det aerobe loft (MAP/VO2max).`;
    } else if (sprintToMapRatio <= 2.35) {
      riderType = "Diesel / Udholdenheds- & Enkeltstartsprofil";
      riderTypeShort = "Diesel / Enkeltstart";
      riderAdvice = `Høj aerob max-effekt i forhold til sprint (${sprintToMapRatio.toFixed(1)}× MAP). Typisk udholdenheds- og temporytterprofil med styrke i den aerobe motor.`;
    } else {
      riderType = "Allround Cykelprofil";
      riderTypeShort = "Allround";
      riderAdvice = `God balance mellem aerob max-effekt og sprintkapacitet (${sprintToMapRatio.toFixed(1)}× MAP${aprWatt ? ` · APR +${Math.round(aprWatt)} W` : ""}).`;
    }
  }

  const lt1Wkg = lt1W && weightKg > 0 ? lt1W / weightKg : null;
  const lt2Wkg = lt2W && weightKg > 0 ? lt2W / weightKg : null;
  const map5MinWkg = mapW && weightKg > 0 ? mapW / weightKg : null;
  const bestPeakWkg = bestPeakWatt && weightKg > 0 ? bestPeakWatt / weightKg : null;
  const bestAvgSprintWkg = bestAvgSprintWatt && weightKg > 0 ? bestAvgSprintWatt / weightKg : null;
  const sprintRefWkg = bestAvgSprintWkg || bestPeakWkg || null;

  const isFemale = String(athleteProfile?.sex || "").trim().toLowerCase().startsWith("k");
  const age = calcAgeYearsOnDate(athleteProfile?.dob, test?.date);
  const cogganProfile = buildCogganProfile({
    isFemale,
    age,
    sprintWkg: sprintRefWkg,
    sprintWatt: sprintRefWatt,
    mapWkg: map5MinWkg,
    mapWatt: mapW,
    ftpWkg: lt2Wkg,
    ftpWatt: lt2W
  });

  return {
    lt1Watt: lt1W, lt1Wkg,
    lt2Watt: lt2W, lt2Wkg,
    is5MinMap, map5MinWatt: mapW, map5MinWkg,
    bestPeakWatt, bestPeakWkg,
    bestAvgSprintWatt, bestAvgSprintWkg,
    bestDurationSec, bestMaxRpm, bestAvgRpm,
    aprWatt, aprWkg: aprWatt && weightKg > 0 ? aprWatt / weightKg : null,
    mapToLt2Pct, lt2PctOfMap, peakToLt2Ratio, sprintToLt2Ratio,
    riderType, riderTypeShort, riderAdvice,
    cogganProfile
  };
}

function evaluateThresholdSanityCheck({
  test,
  enrichedSteps,
  lt1,
  lt2,
  bslnLacRef,
  maxHr,
  hasReliableMaxHr,
  vt1Hint,
  vt2Hint
}) {
  if (!lt1 && !lt2) return null;
  const isCycling = test.modality === "cycling";
  const unit = isCycling ? "W" : "km/t";
  const stepTol = isCycling ? 15 : 0.6;

  const lacPts = (enrichedSteps || [])
    .filter((s) => Number.isFinite(Number(s.intensity)) && toFiniteNum(s.lactate) !== null && toFiniteNum(s.lactate) > 0)
    .map((s) => ({ x: Number(s.intensity), lac: toFiniteNum(s.lactate), name: s.name || "" }))
    .sort((a, b) => a.x - b.x);

  // Detect mid-test sweat spikes: a point `i` where a LATER point `j > i` drops by >= 0.7 mM!
  const sweatSpikePoints = [];
  for (let i = 0; i < lacPts.length - 1; i++) {
    const laterMin = Math.min(...lacPts.slice(i + 1).map((p) => p.lac));
    if (lacPts[i].lac - laterMin >= 0.7) {
      sweatSpikePoints.push({ ...lacPts[i], laterMin });
    }
  }

  // Clean curve (excluding obvious early sweat spikes that fell back down >= 0.7 mM later)
  const cleanPts = lacPts.filter((p) => !sweatSpikePoints.some((sp) => sp.x === p.x));
  const cleanBsln = cleanPts.length ? Math.min(...cleanPts.map((p) => p.lac)) : bslnLacRef;
  const cleanBslnIdx = cleanPts.findIndex((p) => p.lac === cleanBsln);

  const items = []; // { level: 'error' | 'warn' | 'ok', target: 'both' | 'lt1' | 'lt2', title, detail, canSwap?: boolean }

  // 1) CRITICAL: Inverted or equal LT1 & LT2 (`LT1 >= LT2`)
  if (lt1 && lt2 && lt1.intensity >= lt2.intensity) {
    items.push({
      level: "error",
      target: "both",
      canSwap: lt1.intensity > lt2.intensity,
      title: lt1.intensity > lt2.intensity
        ? `LT1 (${lt1.intensity} ${unit}) står højere end LT2 (${lt2.intensity} ${unit})`
        : `LT1 og LT2 er sat til samme værdi (${lt1.intensity} ${unit})`,
      detail: lt1.intensity > lt2.intensity
        ? "De to tærskler er sandsynligvis byttet rundt ved indtastning eller klik på grafen."
        : "LT1 (første stigning fra bundlinjen) skal ligge lavere end LT2 (det eksponentielle knæk)."
    });
    return { overall: "error", bsln: cleanBsln, items };
  }

  // 2) Check LT1 sanity
  if (lt1) {
    const lt1Warnings = [];
    // Did LT1 land right on an early sweat-contaminated point?
    const nearSpike1 = sweatSpikePoints.find((sp) => sp.x > (lacPts[0]?.x ?? -1) && Math.abs(sp.x - lt1.intensity) <= stepTol);
    if (nearSpike1) {
      lt1Warnings.push(`sat tæt på et sandsynligt sved-hop ved ${nearSpike1.x} ${unit} (${nearSpike1.lac.toFixed(1)} mM, hvor laktat senere falder til ${nearSpike1.laterMin.toFixed(1)} mM)`);
    }

    const dBsln1 = lt1.lactate !== null && cleanBsln !== null ? +(lt1.lactate - cleanBsln).toFixed(2) : null;
    if (!nearSpike1 && dBsln1 !== null && dBsln1 >= 1.15) {
      lt1Warnings.push(`ligger allerede +${dBsln1.toFixed(1)} mM over bundlinjen (Bsln ${cleanBsln.toFixed(1)} mM) — første laktatstigning er sandsynligvis sket tidligere`);
    }

    if (hasReliableMaxHr && lt1.pctMaxHr !== null && lt1.pctMaxHr >= 88) {
      lt1Warnings.push(`pulsen er allerede ${lt1.pctMaxHr}% af maxpuls (${Math.round(lt1.hr)} bpm), hvilket er højt for aerob tærskel (typisk ~73–84%)`);
    }
    if (typeof lt1.rq === "number" && lt1.rq >= 0.96) {
      lt1Warnings.push(`RQ er allerede ${lt1.rq.toFixed(2)} ved LT1 (højt kulhydratforbrug for Zone 1/2-grænsen)`);
    }

    if (lt1Warnings.length > 0) {
      items.push({
        level: "warn",
        target: "lt1",
        title: `Tjek LT1 (${lt1.intensity} ${unit}): ${lt1Warnings[0]}`,
        detail: lt1Warnings.length > 1 ? `Derudover: ${lt1Warnings.slice(1).join(" · ")}.` : "Dobbelttjek mod bundlinjen på laktatkurven og VE/VO2-minimum på Wasserman-grafen."
      });
    }
  }

  // 3) Check LT2 sanity (purely relative to Bsln + curve dynamics + %HRmax + RQ/VT2 — ZERO fixed 4 mM rule!)
  if (lt2) {
    const lt2Warnings = [];
    const dBsln2 = lt2.lactate !== null && cleanBsln !== null ? +(lt2.lactate - cleanBsln).toFixed(2) : null;

    // Check if an exponential jump (>= +1.7 mM on a single step to >= Bsln + 2.1 mM) ALREADY happened BEFORE the chosen LT2!
    let preJumpMsg = "";
    if (cleanPts.length >= 4 && cleanBslnIdx >= 0) {
      for (let k = Math.max(0, cleanBslnIdx); k < cleanPts.length - 1; k++) {
        const pA = cleanPts[k], pB = cleanPts[k + 1];
        const stepRise = +(pB.lac - pA.lac).toFixed(2);
        const overBaseB = +(pB.lac - cleanBsln).toFixed(2);
        // If `pB` is at or below `lt2.intensity` AND already jumped steeply (`>= 1.7 mM` in one step to `>= Bsln + 2.2 mM`) AND `lt2.intensity` is near/above `pB.x`:
        if (pB.x <= lt2.intensity + (isCycling ? 3 : 0.15) && stepRise >= 1.75 && overBaseB >= 2.25) {
          // Verify that the NEXT step continues climbing steeply (not a spike)
          const nextContinues = k + 2 >= cleanPts.length || cleanPts[k + 2].lac >= pB.lac + 0.8;
          if (nextContinues) {
            preJumpMsg = `kurven er allerede knækket stejlt fra ${pA.x} → ${pB.x} ${unit} (+${stepRise.toFixed(1)} mM op til Bsln + ${overBaseB.toFixed(1)} mM)`;
            break;
          }
        }
      }
    }

    if (preJumpMsg) {
      lt2Warnings.push(`${preJumpMsg} — LT2 ligger muligvis ~${isCycling ? "15–25 W" : "0,5–1,0 km/t"} for højt`);
    } else if (dBsln2 !== null && dBsln2 >= 3.0) {
      lt2Warnings.push(`ligger meget højt på kurvens stejle del (+${dBsln2.toFixed(1)} mM over Bsln ${cleanBsln.toFixed(1)} mM)`);
    } else if (dBsln2 !== null && dBsln2 < 0.75 && cleanPts.length >= 4) {
      const maxCleanRise = Math.max(...cleanPts.map((p) => p.lac)) - cleanBsln;
      if (maxCleanRise >= 2.0) {
        lt2Warnings.push(`ligger kun +${dBsln2.toFixed(1)} mM over bundlinjen — tjek om selve kurveknækket først ligger lidt højere`);
      }
    }

    // Check if LT2 is placed 1 full step BEFORE the actual knee (next step rises <= 0.40 mM while step after jumps >= 1.4 mM)
    if (cleanPts.length >= 4) {
      for (let k = 0; k < cleanPts.length - 2; k++) {
        if (Math.abs(cleanPts[k].x - lt2.intensity) <= (isCycling ? 4 : 0.15)) {
          const dNext = +(cleanPts[k + 1].lac - cleanPts[k].lac).toFixed(2);
          const dAfter = +(cleanPts[k + 2].lac - cleanPts[k + 1].lac).toFixed(2);
          if (dNext >= -0.1 && dNext <= 0.40 && dAfter >= 1.40) {
            lt2Warnings.push(`fra ${cleanPts[k].x} → ${cleanPts[k + 1].x} ${unit} stiger laktat kun +${dNext.toFixed(1)} mM, mens det markante knæk (+${dAfter.toFixed(1)} mM) først sker efter ${cleanPts[k + 1].x} ${unit}`);
          }
        }
      }
    }

    // Physiological cross-check 1: % of HRmax (only when maxHr comes from actual measured/observed max effort!)
    if (hasReliableMaxHr && lt2.pctMaxHr !== null) {
      if (lt2.pctMaxHr >= 94) {
        lt2Warnings.push(`pulsen er ${lt2.pctMaxHr}% af maxpuls (${Math.round(lt2.hr)} bpm) — de fleste ligger på 87–92% ved LT2 (≥94% tyder ofte på et halvt til helt trin over tærskel)`);
      } else if (lt2.pctMaxHr <= 80) {
        lt2Warnings.push(`pulsen er kun ${lt2.pctMaxHr}% af maxpuls (${Math.round(lt2.hr)} bpm), hvilket er usædvanligt lavt for LT2`);
      }
    }

    // Physiological cross-check 2: RQ (respiratory compensation check — never complains if VE/VCO2 breaks later than LT2, since RCP naturally occurs at or slightly after LT2!)
    if (typeof lt2.rq === "number" && lt2.rq >= 1.03) {
      lt2Warnings.push(`RQ er allerede ${lt2.rq.toFixed(2)} (VCO2 overstiger tydeligt VO2 — ofte tegn på at LT2 er sat lidt højt)`);
    }

    if (lt2Warnings.length > 0) {
      items.push({
        level: "warn",
        target: "lt2",
        title: `Tjek LT2 (${lt2.intensity} ${unit}): ${lt2Warnings[0]}`,
        detail: lt2Warnings.length > 1 ? `Derudover: ${lt2Warnings.slice(1).join(" · ")}.` : (hasReliableMaxHr ? "Sammenhold laktatkurvens knæk med % af maxpuls (typisk 87–92%) og Wasserman-grafen." : "Sammenhold laktatkurvens knæk (Bsln + Δ) med Wasserman-grafen.")
      });
    }
  }

  // 4) Narrow gap check between LT1 and LT2
  if (lt1 && lt2 && items.length === 0) {
    const gap = lt2.intensity - lt1.intensity;
    if ((isCycling && gap < 20) || (!isCycling && gap < 0.8)) {
      items.push({
        level: "warn",
        target: "both",
        title: `Meget smalt spænd mellem LT1 og LT2 (${gap.toFixed(isCycling ? 0 : 1)} ${unit})`,
        detail: "Zone 2 bliver meget smal — tjek om LT1 er sat lidt højt eller LT2 lidt lavt."
      });
    }
  }

  // If zero warnings and at least LT2 (or both) is set, return a calm green confirmation summary!
  if (items.length === 0) {
    const summaryParts = [];
    if (lt1) {
      const p1 = [`${lt1.intensity} ${unit}`];
      if (lt1.deltaBsln !== null) p1.push(`Bsln + ${lt1.deltaBsln.toFixed(1)} mM`);
      if (hasReliableMaxHr && lt1.pctMaxHr) p1.push(`${lt1.pctMaxHr}% HRmax`);
      summaryParts.push(`LT1 (${p1.join(" · ")})`);
    }
    if (lt2) {
      const p2 = [`${lt2.intensity} ${unit}`];
      if (lt2.deltaBsln !== null) p2.push(`Bsln + ${lt2.deltaBsln.toFixed(1)} mM`);
      if (hasReliableMaxHr && lt2.pctMaxHr) p2.push(`${lt2.pctMaxHr}% HRmax`);
      if (typeof lt2.rq === "number") p2.push(`RQ ${lt2.rq.toFixed(2)}`);
      summaryParts.push(`LT2 (${p2.join(" · ")})`);
    }
    return {
      overall: "ok",
      bsln: cleanBsln,
      okSummary: `Fysiologisk krydstjek OK: ${summaryParts.join("  |  ")}`,
      items: []
    };
  }

  return {
    overall: items.some((x) => x.level === "error") ? "error" : "warn",
    bsln: cleanBsln,
    items
  };
}

const _analyzeTestCache = new WeakMap();

function _srmPackSig(pack) {
  if (!pack || typeof pack !== "object") return "0";
  if (Array.isArray(pack)) return `arr:${pack.length}`;
  const enc = Array.isArray(pack.rowsEncoded) ? pack.rowsEncoded : (Array.isArray(pack.tuples) ? pack.tuples : []);
  return `${pack.fileName || ""}:${pack.origCount || 0}:${pack.dt || ""}:${enc.length}:${enc[0] || ""}:${enc[enc.length - 1] || ""}`;
}

function _buildAnalyzeTestFingerprint(test, prof) {
  const sm = test.sessionMetrics || {};
  const m1 = test.manualLt1 || {};
  const m2 = test.manualLt2 || {};
  const mx = test.maxData || {};
  const mp = test.maxPhase || null;
  const inn = test.innocor || null;
  const sArr = Array.isArray(inn?.series) ? inn.series : null;
  const steps = Array.isArray(test.steps) ? test.steps : [];
  let stSig = String(steps.length);
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    stSig += `|${s.intensity ?? ""},${s.lactate ?? ""},${s.hr ?? ""},${s.inclineOrWkg ?? ""},${s.cadence ?? ""},${s.isIncomplete ?? ""},${s.rqManual ? 1 : 0},${s.fromRow ?? ""},${s.toRow ?? ""},${s.vo2Lmin ?? ""},${s.vco2Lmin ?? ""},${s.veLmin ?? ""},${s.rq ?? ""},${s.rf ?? ""}`;
  }
  const mpSteps = mp && Array.isArray(mp.steps) ? mp.steps : null;
  let mpSig = mp ? `${mp.fileMode || ""}|${mp.allOutWatt ?? ""}|${mp.fromRow ?? ""}|${mp.toRow ?? ""}|${mp.innocor?.series?.length || 0}|${_srmPackSig(mp.srmRaw)}` : "";
  if (mpSteps && mpSteps.length) {
    mpSig += `|${mpSteps.length}`;
    for (let i = 0; i < mpSteps.length; i++) {
      const s = mpSteps[i];
      mpSig += `:${s.intensity ?? ""},${s.lactate ?? ""},${s.hr ?? ""},${s.inclineOrWkg ?? ""},${s.cadence ?? ""},${s.isIncomplete ?? ""},${s.fromRow ?? ""},${s.toRow ?? ""},${s.vo2Lmin ?? ""},${s.vco2Lmin ?? ""},${s.veLmin ?? ""},${s.rq ?? ""},${s.rf ?? ""}`;
    }
  }
  const pp = Array.isArray(test.peakPowerAttempts) ? test.peakPowerAttempts : null;
  let ppSig = pp ? String(pp.length) : "0";
  if (pp && pp.length) {
    for (let i = 0; i < pp.length; i++) ppSig += `,${pp[i]?.maxWatt ?? ""}/${pp[i]?.avgWatt ?? ""}/${pp[i]?.durationSec ?? ""}`;
  }
  const sFirst = sArr && sArr.length ? `${sArr[0]?.seqRow ?? ""}:${sArr[0]?.vo2Lmin ?? ""}` : "";
  const sLast = sArr && sArr.length ? `${sArr[sArr.length - 1]?.seqRow ?? ""}:${sArr[sArr.length - 1]?.vo2Lmin ?? ""}` : "";
  return [
    test.modality || "",
    test.protocolType || "",
    test.templateKey || "",
    test.isMaxTest ?? "",
    test.stoppedBeforeMax ? 1 : 0,
    test.isInvalidTest ? 1 : 0,
    test.fixedInclinePct ?? "",
    test.outdoorWattOffset ?? "",
    test.zoneMode || "",
    test.stepDurationMin ?? "",
    test.lactateSampleSec ?? "",
    sm.weightKg ?? "",
    sm.heightCm ?? "",
    sm.measuredMaxHr ?? "",
    sm.estMaxHr ?? "",
    sm.borgPeak ?? "",
    prof?.dob || "",
    prof?.sex || "",
    m1.enabled ? 1 : 0, m1.intensity ?? "", m1.lactate ?? "", m1.hr ?? "",
    m2.enabled ? 1 : 0, m2.intensity ?? "", m2.lactate ?? "", m2.hr ?? "",
    mx.intensity ?? "", mx.lactate ?? "", mx.hr ?? "", mx.fromRow ?? "", mx.toRow ?? "", mx.vo2Lmin ?? "", mx.vco2Lmin ?? "", mx.veLmin ?? "", mx.rq ?? "",
    mx.lactateCleared ? 1 : 0, mx.intensityCleared ? 1 : 0, mx.hrCleared ? 1 : 0, mx.vo2Cleared ? 1 : 0, mx.vco2Cleared ? 1 : 0,
    sArr ? sArr.length : 0, inn?.importedAt || "", sFirst, sLast,
    _srmPackSig(test.srmRaw), _srmPackSig(test.srmPeakRaw),
    stSig, mpSig, ppSig
  ].join(";");
}

export function analyzeTest(test, athleteProfile = {}) {
  if (!test || typeof test !== "object") return analyzeTestUncached(test || {}, athleteProfile);
  const fp = _buildAnalyzeTestFingerprint(test, athleteProfile);
  const cached = _analyzeTestCache.get(test);
  if (cached && cached.fp === fp) return cached.result;
  const result = analyzeTestUncached(test, athleteProfile);
  _analyzeTestCache.set(test, { fp, result });
  return result;
}

function analyzeTestUncached(test, athleteProfile = {}) {
  const rawWeightKg = Number(test.sessionMetrics?.weightKg);
  const weightKg = Number.isFinite(rawWeightKg) && rawWeightKg > 0 ? rawWeightKg : null;
  const isCombinedTest = Boolean(
    test.protocolType === "combined_submax_max" ||
    test.templateKey === "run_combined" ||
    test.templateKey === "cycle_combined"
  );
  const isPureMaxTest = !isCombinedTest && test.protocolType === "vo2_max";
  const isPlannedMaxTest = isCombinedTest || isPureMaxTest
    ? true
    : (test.isMaxTest !== undefined ? Boolean(test.isMaxTest) : (test.protocolType !== "submax_vo2" && test.protocolType !== "peak_watt"));
  const stoppedBeforeMax = Boolean(isPlannedMaxTest && !isPureMaxTest && test.stoppedBeforeMax);
  const isMaxTest = isPlannedMaxTest && !stoppedBeforeMax;
  const steps = Array.isArray(test.steps) ? test.steps : [];
  const rawSeries = Array.isArray(test.innocor?.series) ? test.innocor.series : [];

  const enrichedSteps = enrichStepArray(steps, rawSeries, test, weightKg, isPureMaxTest);

  const useSeparateMaxFile = Boolean(
    isCombinedTest &&
    test.maxPhase?.fileMode === "separate_file" &&
    Array.isArray(test.maxPhase?.innocor?.series) &&
    test.maxPhase.innocor.series.length > 0
  );
  const maxInnocor = useSeparateMaxFile ? test.maxPhase.innocor : test.innocor;
  const maxFullSeries = Array.isArray(maxInnocor?.series) ? maxInnocor.series : [];
  const rawMaxSteps = isCombinedTest && Array.isArray(test.maxPhase?.steps) ? test.maxPhase.steps : [];
  const enrichedMaxSteps = isCombinedTest ? enrichStepArray(rawMaxSteps, maxFullSeries, test, weightKg, true) : [];

  let maxPhaseSeries = maxFullSeries;
  if (isCombinedTest && !useSeparateMaxFile && maxFullSeries.length > 0) {
    const maxStepRows = enrichedMaxSteps.map((s) => Number(s.fromRow)).filter((r) => Number.isFinite(r) && r > 1);
    const mpFrom = Number(test.maxPhase?.fromRow) || 0;
    const mxFrom = Number(test.maxData?.fromRow) || 0;
    const lastSubTo = enrichedSteps.reduce((m, s) => Math.max(m, Number(s.toRow) || 0), 0);
    let cutRow = 1;
    if (maxStepRows.length > 0) cutRow = Math.max(1, Math.min(...maxStepRows) - 3);
    else if (mpFrom > 1) cutRow = Math.max(1, mpFrom - 3);
    else if (lastSubTo > 1 && mxFrom > lastSubTo) cutRow = lastSubTo + 2;
    if (cutRow > 1) {
      const sliced = maxFullSeries.filter((pt) => pt.seqRow >= cutRow);
      if (sliced.length >= 5) maxPhaseSeries = sliced;
    }
  }

  const allHrRegPts = enrichedSteps
    .map((s) => ({ x: toFiniteNum(s.intensity), y: toFiniteNum(s.hr), inc: Boolean(s.isIncomplete) }))
    .filter((p) => p.x !== null && p.x > 0 && p.y !== null && p.y > 40);
  const cleanHrRegPts = allHrRegPts.filter((p) => !p.inc);
  const hrRegPts = cleanHrRegPts.length >= 2 ? cleanHrRegPts : allHrRegPts;
  const hrReg = linearRegression(hrRegPts);
  const minMeasuredHr = hrRegPts.length ? Math.min(...hrRegPts.map((p) => p.y)) : null;
  const maxMeasuredHr = hrRegPts.length ? Math.max(...hrRegPts.map((p) => p.y)) : null;
  const vo2Reg = linearRegression(
    enrichedSteps
      .filter((s) => Number.isFinite(Number(s.intensity)) && typeof s.metrics.vo2Lmin === "number" && !s.metrics.hasGasAnomaly && !s.isIncomplete)
      .map((s) => ({ x: Number(s.intensity), y: s.metrics.vo2Lmin }))
  );

  const subStepVo2s = enrichedSteps.filter((s) => !s.metrics.hasGasAnomaly).map((s) => s.metrics.vo2Lmin).filter((v) => typeof v === "number");
  const maxPhaseStepVo2s = enrichedMaxSteps.filter((s) => !s.metrics.hasGasAnomaly).map((s) => s.metrics.vo2Lmin).filter((v) => typeof v === "number");
  const allRelevantVo2s = isCombinedTest && maxPhaseStepVo2s.length ? maxPhaseStepVo2s : subStepVo2s;
  const peakMaxPhaseVo2 = maxPhaseStepVo2s.length ? Math.max(...maxPhaseStepVo2s) : null;
  const peakStepVo2 = [...subStepVo2s, ...maxPhaseStepVo2s].length ? Math.max(...subStepVo2s, ...maxPhaseStepVo2s) : null;
  const maxRowVo2 = typeof test.maxData?.vo2Lmin === "number" && test.maxData.vo2Lmin > 0 ? test.maxData.vo2Lmin : null;
  const rawVo2PeakLmin = isCombinedTest ? (maxRowVo2 || peakMaxPhaseVo2 || peakStepVo2) : (maxRowVo2 || peakStepVo2);
  // Strictly do NOT compute VO2max / VO2peak or Kondital on Pure Submax OR when "Stoppet før max – udregn ikke kondital" is checked!
  const vo2MaxLmin = isMaxTest ? rawVo2PeakLmin : null;
  const kondital = isMaxTest && vo2MaxLmin !== null && weightKg > 0 ? (vo2MaxLmin * 1000) / weightKg : null;

  let vo2DiffLastTwoMl = null;
  if (allRelevantVo2s.length >= 2) {
    vo2DiffLastTwoMl = (allRelevantVo2s[allRelevantVo2s.length - 1] - allRelevantVo2s[allRelevantVo2s.length - 2]) * 1000;
  }

  const theoMaxHr = calcTheoreticalMaxHr(athleteProfile?.dob, test.date) || Number(test.sessionMetrics?.estMaxHr) || 193;
  const stepHrs = [...enrichedSteps, ...enrichedMaxSteps].map((s) => toFiniteNum(s.hr)).filter((v) => v !== null && v > 0);
  const peakStepHr = stepHrs.length ? Math.max(...stepHrs) : null;
  const maxDataHr = toFiniteNum(test.maxData?.hr);
  const explicitSessionMaxHr = toFiniteNum(test.sessionMetrics?.measuredMaxHr);
  const highestObservedHrInTest = Math.max(maxDataHr || 0, peakStepHr || 0) || null;
  const bestObservedMaxHr = isMaxTest ? highestObservedHrInTest : (maxDataHr || null);
  const rawMeasMaxHr = explicitSessionMaxHr || bestObservedMaxHr;
  const measMaxHr = rawMeasMaxHr
    ? Math.max(rawMeasMaxHr, highestObservedHrInTest || 0)
    : null;
  const maxHr = Math.max(measMaxHr || theoMaxHr, highestObservedHrInTest || 0);
  const maxHrSource = measMaxHr ? "Målt maxpuls" : "Teoretisk maxpuls";

  const submaxLacts = enrichedSteps.map((s) => toFiniteNum(s.lactate)).filter((v) => v !== null);
  const maxPhaseLacts = enrichedMaxSteps.map((s) => toFiniteNum(s.lactate)).filter((v) => v !== null);
  const maxLacOverride = test.maxData?.lactateCleared ? null : toFiniteNum(test.maxData?.lactate);
  // On ALL Combined tests (running & cycling), peakLactate under Maximal Results strictly uses the Maxtest lactate (Del 2), NEVER submax steps!
  const peakLactate = isCombinedTest
    ? (maxLacOverride ?? (maxPhaseLacts.length ? Math.max(...maxPhaseLacts) : null))
    : (Math.max(maxLacOverride || 0, ...(submaxLacts.length ? submaxLacts : [0])) || null);

  const subRqs = enrichedSteps.map((s) => s.metrics.rq).filter((v) => typeof v === "number");
  const maxRqs = enrichedMaxSteps.map((s) => s.metrics.rq).filter((v) => typeof v === "number");
  const maxRowVco2 = typeof test.maxData?.vco2Lmin === "number" && test.maxData.vco2Lmin > 0 ? test.maxData.vco2Lmin : null;
  const computedMaxRowRq = maxRowVo2 && maxRowVco2 ? maxRowVco2 / maxRowVo2 : null;
  const maxDataRq = computedMaxRowRq || Number(test.maxData?.rq) || 0;
  const peakRq = isCombinedTest && (maxDataRq > 0 || maxRqs.length)
    ? (Math.max(maxDataRq, ...(maxRqs.length ? maxRqs : [0])) || null)
    : (Math.max(maxDataRq, ...subRqs, ...maxRqs) || null);

  const subVes = enrichedSteps.map((s) => s.metrics.veLmin).filter((v) => typeof v === "number");
  const maxVes = enrichedMaxSteps.map((s) => s.metrics.veLmin).filter((v) => typeof v === "number");
  const maxDataVe = Number(test.maxData?.veLmin) || 0;
  const peakVe = isCombinedTest && (maxDataVe > 0 || maxVes.length)
    ? (Math.max(maxDataVe, ...(maxVes.length ? maxVes : [0])) || null)
    : (Math.max(maxDataVe, ...subVes, ...maxVes) || null);
  const peakVeVo2 = vo2MaxLmin && peakVe ? peakVe / vo2MaxLmin : null;

  const validEconSteps = enrichedSteps.filter(
    (s) => !s.isIncomplete && !s.metrics.hasGasAnomaly && typeof s.metrics.economyValue === "number" && Number.isFinite(s.metrics.economyValue)
  );
  let meanEconomySteps = validEconSteps;
  if (test.modality === "cycling" && validEconSteps.length > 0) {
    // Exclude light warm-up steps relative to rider size/capacity (resting VO2 drags GE% down at very low relative load)
    const peakSubW = enrichedSteps.reduce((m, s) => Math.max(m, toFiniteNum(s.intensity) || 0), 0);
    const minRelWatt = weightKg > 25
      ? weightKg * 1.8
      : (peakSubW > 0 ? peakSubW * 0.50 : 100);
    const relSteps = validEconSteps.filter((s) => (toFiniteNum(s.intensity) || 0) >= minRelWatt);
    if (relSteps.length > 0) meanEconomySteps = relSteps;
  }
  const economies = meanEconomySteps.map((s) => s.metrics.economyValue);
  const meanEconomy = economies.length ? economies.reduce((a, b) => a + b, 0) / economies.length : null;

  const maxStepIncline = test.modality === "running"
    ? (isCombinedTest
        ? enrichedMaxSteps.reduce((m, s) => Math.max(m, Number(s.inclineOrWkg) || 0), 0)
        : enrichedSteps.reduce((m, s) => Math.max(m, Number(s.inclineOrWkg) || 0), Number(test.fixedInclinePct) || 0))
    : 0;
  const submaxStepIncline = test.modality === "running"
    ? enrichedSteps.reduce((m, s) => Math.max(m, Number(s.inclineOrWkg) || 0), Number(test.fixedInclinePct) || 0)
    : 0;

  const isMaxStepTest = Boolean(isMaxTest && !isPureMaxTest && !isCombinedTest && test.protocolType !== "peak_watt");
  const submaxPeakLac = enrichedSteps.reduce((m, s) => Math.max(m, toFiniteNum(s.lactate) || 0), 0);
  const showModDmaxInTable = !stoppedBeforeMax && (isMaxStepTest || (isCombinedTest && submaxPeakLac >= 6.0));
  const calcTable = isPureMaxTest ? [] : computeLactateCalculationsTable(enrichedSteps, hrReg, vo2Reg, showModDmaxInTable);

  const hrAtInt = (x) => (hrReg && typeof x === "number" && Number.isFinite(x) ? hrReg.slope * x + hrReg.intercept : null);
  const vo2AtInt = (x) => (vo2Reg && typeof x === "number" && Number.isFinite(x) ? vo2Reg.slope * x + vo2Reg.intercept : null);
  const lacAtInt = (x) => interpolateLactateAtIntensity(enrichedSteps, x);
  const rqAtInt = (x) => {
    const pts = (enrichedSteps || [])
      .filter((s) => !s.isIncomplete && !s.metrics?.hasGasAnomaly && Number.isFinite(Number(s.intensity)) && typeof s.metrics?.rq === "number")
      .map((s) => ({ x: Number(s.intensity), rq: s.metrics.rq }))
      .sort((a, b) => a.x - b.x);
    if (!pts.length || typeof x !== "number" || !Number.isFinite(x)) return null;
    if (pts.length === 1 || x <= pts[0].x) return pts[0].rq;
    if (x >= pts[pts.length - 1].x) return pts[pts.length - 1].rq;
    for (let i = 0; i < pts.length - 1; i++) {
      if (x >= pts[i].x && x <= pts[i + 1].x) {
        const dx = pts[i + 1].x - pts[i].x;
        return dx <= 0 ? pts[i].rq : pts[i].rq + ((x - pts[i].x) / dx) * (pts[i + 1].rq - pts[i].rq);
      }
    }
    return null;
  };

  const validLacValues = enrichedSteps.map((s) => toFiniteNum(s.lactate)).filter((v) => v !== null && v > 0);
  const bslnLacRef = validLacValues.length ? Math.min(...validLacValues) : null;

  // LT1 and LT2 are NEVER auto-filled or overwritten by Bsln/ModDmax — ONLY set when manually entered by the tester!
  let lt1 = null, lt2 = null;
  if (!isPureMaxTest) {
    const m1Raw = test.manualLt1?.intensity;
    const m1HasVal = m1Raw !== null && m1Raw !== undefined && String(m1Raw).trim() !== "" && Number.isFinite(Number(m1Raw)) && Number(m1Raw) > 0;
    if (test.manualLt1?.enabled && m1HasVal) {
      const inten = Number(m1Raw);
      const hrVal = hrAtInt(inten) ?? toFiniteNum(test.manualLt1.hr);
      const lacVal = lacAtInt(inten) ?? toFiniteNum(test.manualLt1.lactate);
      lt1 = {
        source: test.manualLt1.methodLabel || "Manuelt sat",
        intensity: inten,
        lactate: lacVal,
        deltaBsln: lacVal !== null && bslnLacRef !== null ? +(lacVal - bslnLacRef).toFixed(2) : null,
        hr: hrVal,
        pctMaxHr: isMaxTest && hrVal && maxHr > 80 ? Math.round((hrVal / maxHr) * 100) : null,
        rq: rqAtInt(inten),
        vo2: vo2AtInt(inten)
      };
    }

    const m2Raw = test.manualLt2?.intensity;
    const m2HasVal = m2Raw !== null && m2Raw !== undefined && String(m2Raw).trim() !== "" && Number.isFinite(Number(m2Raw)) && Number(m2Raw) > 0;
    if (test.manualLt2?.enabled && m2HasVal) {
      const inten = Number(m2Raw);
      const hrVal = hrAtInt(inten) ?? toFiniteNum(test.manualLt2.hr);
      const lacVal = lacAtInt(inten) ?? toFiniteNum(test.manualLt2.lactate);
      lt2 = {
        source: test.manualLt2.methodLabel || "Manuelt sat",
        intensity: inten,
        lactate: lacVal,
        deltaBsln: lacVal !== null && bslnLacRef !== null ? +(lacVal - bslnLacRef).toFixed(2) : null,
        hr: hrVal,
        pctMaxHr: isMaxTest && hrVal && maxHr > 80 ? Math.round((hrVal / maxHr) * 100) : null,
        rq: rqAtInt(inten),
        vo2: vo2AtInt(inten)
      };
    }
  }

  const fatSteps = enrichedSteps.filter((s) => Number.isFinite(Number(s.intensity)) && typeof s.metrics.fatGMin === "number");
  let fatMaxStep = null;
  if (!isPureMaxTest && fatSteps.length > 0) {
    let bestIdx = 0;
    for (let i = 1; i < fatSteps.length; i++) {
      if (fatSteps[i].metrics.fatGMin > fatSteps[bestIdx].metrics.fatGMin) bestIdx = i;
    }
    const s0 = fatSteps[0];
    const bestFs = fatSteps[bestIdx];
    const startHrPct = s0.hr && maxHr ? (Number(s0.hr) / maxHr) * 100 : null;
    const alreadyPastFatMax =
      bestIdx === 0 &&
      fatSteps.length >= 2 &&
      fatSteps[1].metrics.fatGMin < s0.metrics.fatGMin &&
      ((s0.metrics.rq !== null && s0.metrics.rq >= 0.89) || (startHrPct !== null && startHrPct >= 78));

    fatMaxStep = {
      intensity: Number(bestFs.intensity),
      fatGMin: bestFs.metrics.fatGMin,
      hr: Number(bestFs.hr) || null,
      alreadyAboveAtStart: alreadyPastFatMax,
      startRq: s0.metrics.rq,
      startHrPct,
      metrics: bestFs.metrics
    };
  }

  let vt1Hint = null, vt2Hint = null;
  const ventSteps = enrichedSteps.filter((s) => Number.isFinite(Number(s.intensity)) && typeof s.metrics.veVo2 === "number");
  if (!isPureMaxTest && ventSteps.length >= 3) {
    const v0 = ventSteps[0], v1 = ventSteps[1];
    const startHrPct = isMaxTest && v0.hr && maxHr ? (Number(v0.hr) / maxHr) * 100 : null;
    let minVeVo2Idx = 0;
    for (let i = 1; i < ventSteps.length - 1; i++) {
      if (ventSteps[i].metrics.veVo2 <= ventSteps[minVeVo2Idx].metrics.veVo2) minVeVo2Idx = i;
    }
    const risingFromFirstStep = minVeVo2Idx === 0 && (v1.metrics.veVo2 - v0.metrics.veVo2 > 0.8);
    const startedAboveVt1 = risingFromFirstStep && ((v0.metrics.rq !== null && v0.metrics.rq >= 0.89) || (startHrPct !== null && startHrPct >= 78));
    if (startedAboveVt1) {
      vt1Hint = { startedAboveVt1: true, startIntensity: Number(v0.intensity), startRq: v0.metrics.rq, startHr: Number(v0.hr) || null, startHrPct };
    } else {
      let breakIdx = minVeVo2Idx;
      if (minVeVo2Idx === 0 && ventSteps.length >= 4) {
        for (let i = 1; i < ventSteps.length - 1; i++) {
          const sPrev = (ventSteps[i].metrics.veVo2 - ventSteps[i - 1].metrics.veVo2) / Math.max(0.1, Number(ventSteps[i].intensity) - Number(ventSteps[i - 1].intensity));
          const sNext = (ventSteps[i + 1].metrics.veVo2 - ventSteps[i].metrics.veVo2) / Math.max(0.1, Number(ventSteps[i + 1].intensity) - Number(ventSteps[i].intensity));
          if (sNext > sPrev + 0.8) { breakIdx = i; break; }
        }
      }
      vt1Hint = { startedAboveVt1: false, intensity: Number(ventSteps[breakIdx].intensity), veVo2: ventSteps[breakIdx].metrics.veVo2, hr: Number(ventSteps[breakIdx].hr) || null };
    }

    const vco2Steps = ventSteps.filter((s) => typeof s.metrics.veVco2 === "number");
    if (vco2Steps.length >= 4) {
      let bestK = -1, bestSse = Infinity;
      for (let k = 1; k < vco2Steps.length - 1; k++) {
        // Never pick a step as VT2/RCP onset if blood lactate on that step is ALREADY blown past LT2 (> Bsln + 3.5 mM or > 6.8 mM)!
        const stepLac = toFiniteNum(vco2Steps[k].lactate);
        if (stepLac !== null && bslnLacRef !== null && (stepLac - bslnLacRef > 3.5 || stepLac > 6.8)) {
          continue;
        }
        const leftPts = vco2Steps.slice(0, k + 1).map((s) => ({ x: Number(s.intensity), y: s.metrics.veVco2 }));
        const rightPts = vco2Steps.slice(k).map((s) => ({ x: Number(s.intensity), y: s.metrics.veVco2 }));
        const regL = linearRegression(leftPts), regR = linearRegression(rightPts);
        const rqAtK = vco2Steps[k].metrics.rq ?? 0;
        if (regL && regR && regR.slope > regL.slope + 0.45 && regR.slope > 0.35 && rqAtK >= 0.90) {
          const sseL = leftPts.reduce((acc, p) => acc + (p.y - (regL.slope * p.x + regL.intercept)) ** 2, 0);
          const sseR = rightPts.reduce((acc, p) => acc + (p.y - (regR.slope * p.x + regR.intercept)) ** 2, 0);
          if (sseL + sseR < bestSse) { bestSse = sseL + sseR; bestK = k; }
        }
      }
      if (bestK > 0) {
        const st = vco2Steps[bestK], stNext = vco2Steps[bestK + 1];
        vt2Hint = { intensity: Number(st.intensity), veVco2: st.metrics.veVco2, nextVeVco2: stNext?.metrics.veVco2 ?? null, rq: st.metrics.rq, hr: Number(st.hr) || null };
      }
    }
  }

  const subInts = enrichedSteps.map((s) => Number(s.intensity)).filter((v) => Number.isFinite(v) && v > 0);
  const maxStepInts = enrichedMaxSteps
    .filter((s) => test.modality !== "cycling" || Boolean(s.userEnteredIntensity))
    .map((s) => Number(s.intensity))
    .filter((v) => Number.isFinite(v) && v > 0);
  const userPure5mStepInts = test.templateKey === "cycle_5min_allout"
    ? enrichedSteps.filter((s) => Boolean(s.userEnteredIntensity)).map((s) => Number(s.intensity)).filter((v) => Number.isFinite(v) && v > 0)
    : [];
  const explicit5MinWatt = test.modality === "cycling"
    ? (
        (!test.maxPhase?.allOutWattCleared ? toFiniteNum(test.maxPhase?.allOutWatt) : null) ??
        (test.templateKey === "cycle_5min_allout"
          ? ((!test.maxData?.intensityCleared ? toFiniteNum(test.maxData?.intensity) : null) ??
             (userPure5mStepInts.length ? userPure5mStepInts.reduce((a, b) => a + b, 0) / userPure5mStepInts.length : null))
          : null)
      )
    : null;
  const explicitCombPeakRowW = (isCombinedTest && test.modality === "cycling" && test.maxData?.userEnteredMaxInt && !test.maxData?.intensityCleared)
    ? toFiniteNum(test.maxData?.intensity)
    : null;
  const allOut5MinWatt = test.modality === "cycling"
    ? (
        explicit5MinWatt ??
        (isCombinedTest && maxStepInts.length ? maxStepInts.reduce((a, b) => a + b, 0) / maxStepInts.length : null) ??
        explicitCombPeakRowW ??
        (!isCombinedTest && !test.maxData?.intensityCleared ? toFiniteNum(test.maxData?.intensity) : null)
      )
    : null;

  let allOutAvgVo2Lmin = null;
  if (test.modality === "cycling" && (isCombinedTest || test.templateKey === "cycle_5min_allout")) {
    const fRow = Number(test.maxPhase?.fromRow), tRow = Number(test.maxPhase?.toRow);
    if (Number.isFinite(fRow) && Number.isFinite(tRow) && tRow >= fRow && maxFullSeries.length) {
      const sl = maxFullSeries.filter((r) => r.seqRow >= fRow && r.seqRow <= tRow && typeof r.vo2Lmin === "number" && r.vo2Lmin > 0.3);
      if (sl.length >= 3) allOutAvgVo2Lmin = sl.reduce((a, b) => a + b.vo2Lmin, 0) / sl.length;
    } else if (maxPhaseStepVo2s.length >= 2) {
      allOutAvgVo2Lmin = maxPhaseStepVo2s.reduce((a, b) => a + b, 0) / maxPhaseStepVo2s.length;
    }
  }

  const peakSubmaxIntensity = subInts.length ? Math.max(...subInts) : null;
  const peakMaxPhaseIntensity = maxStepInts.length ? Math.max(...maxStepInts) : null;
  const cleanMaxDataInt = (!test.maxData?.intensityCleared && (test.modality !== "cycling" || !isCombinedTest || test.maxData?.userEnteredMaxInt))
    ? toFiniteNum(test.maxData?.intensity)
    : null;
  const peakIntensity = test.modality === "cycling"
    ? (allOut5MinWatt || cleanMaxDataInt || peakMaxPhaseIntensity || peakSubmaxIntensity)
    : (cleanMaxDataInt || peakMaxPhaseIntensity || peakSubmaxIntensity);
  const peakWatt = test.modality === "cycling" ? peakIntensity : null;

  const hasKnownMeasuredMaxHr = Boolean(Number(test.sessionMetrics?.measuredMaxHr) > 100);
  const submaxExtrapolation = (!isMaxTest && !stoppedBeforeMax)
    ? evaluateSubmaxExtrapolation({ test, enrichedSteps, weightKg, maxHr, hasKnownMeasuredMaxHr, lt2 })
    : null;

  let estVvo2Max = null, estVvo2MaxSource = null;
  if (isPureMaxTest) {
    estVvo2Max = test.modality === "cycling" ? allOut5MinWatt : null;
    estVvo2MaxSource = estVvo2Max ? "5 min All-Out (MAP)" : null;
  } else if (isMaxTest) {
    if (test.modality === "cycling" && allOut5MinWatt) {
      estVvo2Max = allOut5MinWatt;
      estVvo2MaxSource = "5 min All-Out (MAP)";
    } else if (vo2MaxLmin && vo2Reg && vo2Reg.slope > 1e-4 && vo2Reg.r2 >= 0.85 && submaxStepIncline <= 2.0) {
      const cand = (vo2MaxLmin - vo2Reg.intercept) / vo2Reg.slope;
      if (cand > 5 && cand < (test.modality === "cycling" ? 800 : 28)) {
        estVvo2Max = cand;
        estVvo2MaxSource = isCombinedTest ? "Målt VO2max (rampe) + flad løbeøkonomi" : "Målt VO2max + økonomi";
      }
    } else if (isCombinedTest && test.modality === "running" && kondital && meanEconomy && meanEconomy > 130 && submaxStepIncline <= 2.0) {
      const cand = (kondital / meanEconomy) * 60;
      if (cand > 7 && cand < 27) {
        estVvo2Max = cand;
        estVvo2MaxSource = "Kondital (rampe) / Gns. løbeøkonomi";
      }
    }
  } else if (submaxExtrapolation?.isValid) {
    estVvo2Max = submaxExtrapolation.extrapolatedVvo2Max;
    estVvo2MaxSource = submaxExtrapolation.confidenceLabel;
  }

  const stepsForMaxAnalysis = isCombinedTest ? (enrichedMaxSteps.length ? enrichedMaxSteps : enrichedSteps) : enrichedSteps;
  const seriesForMaxAnalysis = isCombinedTest ? maxPhaseSeries : rawSeries;

  const maxRampAnalysis = isMaxTest
    ? analyzeMaxProgressionAndPlateau({ test, enrichedSteps: stepsForMaxAnalysis, rawSeries: seriesForMaxAnalysis, weightKg, vo2MaxLmin, kondital, maxHr, theoMaxHr, peakRq, peakVeVo2, peakLactate })
    : null;

  const taylorCriteria = isMaxTest
    ? computeTaylorMaxCriteria({ isMaxTest, isMaxStepTest, maxRampAnalysis, vo2DiffLastTwoMl, weightKg, peakRq, maxHr, theoMaxHr, hasMeasuredHr: Boolean(measMaxHr), peakVeVo2, peakLactate, borgPeak: test.sessionMetrics?.borgPeak })
    : null;

  const hasLtThresholds = !isPureMaxTest && Boolean(lt2 && lt2.hr && (lt2.intensity || hrReg));
  const zoneMode = isPureMaxTest ? "hr_max_only" : (hasLtThresholds ? "lactate_thresholds" : "hr_max_fallback");
  const hideSpeedAndPaceInZones = isPureMaxTest;
  const zoneCeilingIntensity = isCombinedTest && test.modality === "running"
    ? (estVvo2Max || (lt2?.intensity ? lt2.intensity * 1.16 : peakSubmaxIntensity))
    : peakIntensity;

  const outdoorWattOffset = test.modality === "cycling"
    ? (Number.isFinite(Number(test.outdoorWattOffset)) ? Math.round(Number(test.outdoorWattOffset)) : 20)
    : 0;

  const hasKnownMaxHr = Boolean(measMaxHr);
  const {
    zones5, zones3, cyclingZonesIndoor, cyclingZonesOutdoor,
    cyclingIndoorFtpWatt, cyclingOutdoorFtpWatt, cyclingRefLt2Hr,
    zoneInterpolationMeta
  } = buildZoneModels({
    zoneMode, hideSpeedAndPace: hideSpeedAndPaceInZones, modality: test.modality,
    maxHr, hasKnownMaxHr, minMeasuredHr, maxMeasuredHr,
    peakIntensity: zoneCeilingIntensity, lt1, lt2, hrReg, outdoorWattOffset
  });

  const deepPhysiology = computeDeepSingleTestInsights({
    test, isMaxTest, isPureMaxTest, isCombinedTest, weightKg, maxHr, vo2MaxLmin, kondital,
    meanEconomy: isPureMaxTest && maxStepIncline > 0.5 ? null : meanEconomy,
    enrichedSteps, enrichedMaxSteps, lt1, lt2, hrReg, vo2Reg, submaxExtrapolation
  });

  const powerProfile = computeCyclingPowerProfile({
    test, athleteProfile, weightKg, lt1, lt2, allOut5MinWatt, peakStepWatt: peakSubmaxIntensity
  });

  const srmAoObj = test.modality === "cycling" ? (isCombinedTest ? test.maxPhase?.srmAllOut : test.srmAllOut) : null;
  const aoStepCads = (isCombinedTest ? enrichedMaxSteps : enrichedSteps).map((s) => toFiniteNum(s.cadence)).filter((v) => v !== null && v > 10);
  const aoAvgCad = toFiniteNum(srmAoObj?.avgCadence) ?? (aoStepCads.length ? Math.round(aoStepCads.reduce((a, b) => a + b, 0) / aoStepCads.length) : null);
  const aoMaxCad = toFiniteNum(srmAoObj?.maxCadence) ?? (aoStepCads.length ? Math.round(Math.max(...aoStepCads)) : null);

  const allOut5MinSummary = test.modality === "cycling" && (isCombinedTest || test.templateKey === "cycle_5min_allout")
    ? {
        avgWatt: allOut5MinWatt,
        wKg: allOut5MinWatt && weightKg > 0 ? allOut5MinWatt / weightKg : null,
        avgVo2Lmin: allOutAvgVo2Lmin,
        pctOfVo2Max: allOutAvgVo2Lmin && vo2MaxLmin ? (allOutAvgVo2Lmin / vo2MaxLmin) * 100 : null,
        durationSec: Number(srmAoObj?.durationSec) || Number(test.maxPhase?.allOutDurationSec) || 300,
        avgCadence: aoAvgCad,
        maxCadence: aoMaxCad,
        peak05sWatt: toFiniteNum(srmAoObj?.peakWatt)
      }
    : null;

  const isInvalidTest = Boolean(test.isInvalidTest);
  const rawDiagnostics = detectDataAnomaliesAndBaseline({
    test, enrichedSteps, rawSeries, isMaxTest, isPureMaxTest, isMaxStepTest, weightKg, submaxStepIncline, meanEconomy, vo2MaxLmin, kondital,
    maxHr, measMaxHr, explicitSessionMaxHr, maxDataHr, peakStepHr, theoMaxHr, peakRq, peakLactate
  });
  const dataDiagnostics = isInvalidTest
    ? {
        hasAnyAlert: false,
        hrAnomaly: { hasAnomaly: false, flaggedStepIds: [], flagMaxHr: false },
        rqAnomaly: { hasAnomaly: false, flaggedStepIds: [] },
        calibrationAnomaly: { hasAnomaly: false, metrics: rawDiagnostics.calibrationAnomaly?.metrics || null, checklist: [] },
        lactateBaselineNotice: null
      }
    : rawDiagnostics;

  const hasReliableMaxHr = Boolean(isMaxTest && (explicitSessionMaxHr || bestObservedMaxHr));
  const thresholdSanityCheck = !isPureMaxTest && !isInvalidTest
    ? evaluateThresholdSanityCheck({
        test,
        enrichedSteps,
        lt1,
        lt2,
        bslnLacRef,
        maxHr,
        hasReliableMaxHr,
        vt1Hint,
        vt2Hint
      })
    : null;

  return {
    thresholdSanityCheck,
    dataDiagnostics, deepPhysiology, powerProfile, allOut5MinSummary, submaxExtrapolation,
    maxRampAnalysis, taylorCriteria, isInvalidTest, isMaxTest, isPlannedMaxTest, stoppedBeforeMax, isPureMaxTest, isCombinedTest, isMaxStepTest,
    useSeparateMaxFile, maxInnocor, maxPhaseSeries, enrichedMaxSteps,
    hideSpeedAndPaceInZones, maxStepIncline, submaxStepIncline, weightKg, theoMaxHr,
    enrichedSteps, vo2MaxLmin, kondital, estVvo2Max, estVvo2MaxSource, vo2DiffLastTwoMl,
    maxHr, maxHrSource, peakLactate, peakRq, peakVe, peakVeVo2, peakIntensity, peakSubmaxIntensity,
    maxO2Pulse: (vo2MaxLmin && maxHr > 30) ? (vo2MaxLmin * 1000) / maxHr : (deepPhysiology?.o2PulseSummary?.peakMlBeat || null),
    peakWatt, allOut5MinWatt, meanEconomy: isPureMaxTest && maxStepIncline > 0.5 ? null : meanEconomy,
    fatMaxStep, vt1Hint, vt2Hint, hrReg, vo2Reg, calcTable, lt1, lt2, zoneMode, zones5, zones3, zones: zones5,
    outdoorWattOffset, cyclingZonesIndoor, cyclingZonesOutdoor, cyclingIndoorFtpWatt, cyclingOutdoorFtpWatt, cyclingRefLt2Hr,
    hasKnownMaxHr, zoneInterpolationMeta
  };
}

function buildCyclingCoggan7Zones(refLt2Hr, refFtpWatt) {
  const hasHr = typeof refLt2Hr === "number" && Number.isFinite(refLt2Hr) && refLt2Hr > 40;
  const hasWatt = typeof refFtpWatt === "number" && Number.isFinite(refFtpWatt) && refFtpWatt > 10;

  const cogganDefs = [
    { cls: "zone-tr-1", zone: "1. Restitution", hrPctFrom: "50%", hrPctTo: "68%", hf1: 0.50, hf2: 0.68, wPctFrom: "40%", wPctTo: "55%", wf1: 0.40, wf2: 0.55, rpe: "1-2", hrBased: true, color: "#8ab8e6" },
    { cls: "zone-tr-2", zone: "2. Udholdenhed", hrPctFrom: "68%", hrPctTo: "83%", hf1: 0.68, hf2: 0.83, wPctFrom: "55%", wPctTo: "75%", wf1: 0.55, wf2: 0.75, rpe: "2-3", hrBased: true, color: "#a4d49c" },
    { cls: "zone-tr-3", zone: "3. Tempo", hrPctFrom: "83%", hrPctTo: "94%", hf1: 0.83, hf2: 0.94, wPctFrom: "75%", wPctTo: "90%", wf1: 0.75, wf2: 0.90, rpe: "4-5", hrBased: true, color: "#f6dc86" },
    { cls: "zone-tr-4", zone: "4. Tærskel", hrPctFrom: "94%", hrPctTo: "105%", hf1: 0.94, hf2: 1.05, wPctFrom: "90%", wPctTo: "105%", wf1: 0.90, wf2: 1.05, rpe: "7-8", hrBased: true, color: "#f4b178" },
    { cls: "zone-tr-5", zone: "5. VO2max", hrPctFrom: "105%", hrPctTo: "max", hf1: 1.05, hf2: null, wPctFrom: "105%", wPctTo: "120%", wf1: 1.05, wf2: 1.20, rpe: "9-10", hrBased: true, color: "#e27878" },
    { cls: "zone-tr-6", zone: "6. Anaerob kapacitet", hrPctFrom: "–", hrPctTo: "–", hf1: null, hf2: null, wPctFrom: "120%", wPctTo: "150%", wf1: 1.20, wf2: 1.50, rpe: "9-10", hrBased: false, color: "#b983b5" },
    { cls: "zone-tr-7", zone: "7. Neuromuskulær power", hrPctFrom: "–", hrPctTo: "–", hf1: null, hf2: null, wPctFrom: "150%", wPctTo: "max", wf1: 1.50, wf2: null, rpe: "9-10", hrBased: false, color: "#9b95c9" }
  ];

  return cogganDefs.map((d) => {
    const hrFrom = d.hrBased && hasHr ? Math.round(refLt2Hr * d.hf1) : null;
    const hrTo = d.hrBased && hasHr ? (d.hf2 !== null ? Math.round(refLt2Hr * d.hf2) : "max") : null;
    const intFrom = hasWatt ? Math.round(refFtpWatt * d.wf1) : null;
    const intTo = hasWatt ? (d.wf2 !== null ? Math.round(refFtpWatt * d.wf2) : "max") : null;

    return {
      cls: d.cls,
      zone: d.zone,
      hrBased: d.hrBased,
      fromPct: d.hrPctFrom,
      toPct: d.hrPctTo,
      hrFrom,
      hrTo,
      hrRange: d.hrBased ? (hrFrom !== null ? `${hrFrom}–${hrTo}` : "–") : "Ikke pulsbaseret",
      wPctFrom: d.wPctFrom,
      wPctTo: d.wPctTo,
      intFrom,
      intTo,
      rpe: d.rpe,
      color: d.color
    };
  });
}

function buildZoneModels({
  zoneMode, hideSpeedAndPace = false, modality, maxHr,
  hasKnownMaxHr = false, minMeasuredHr = null, maxMeasuredHr = null,
  peakIntensity, lt1, lt2, hrReg, outdoorWattOffset = 20
}) {
  const isRunning = modality === "running";
  const unit = isRunning ? "km/t" : "W";
  const hasValidHrSlope = Boolean(hrReg && typeof hrReg.slope === "number" && hrReg.slope > 0.05);
  const allowUpperExtrap = Boolean(hasKnownMaxHr);
  const upperHrLimit = typeof maxMeasuredHr === "number" ? maxMeasuredHr + 8 : null;

  const intFromHr = (hr, { allowExtrapolate = true } = {}) => {
    if (hideSpeedAndPace || !hasValidHrSlope || !Number.isFinite(hr)) return null;
    if (!allowExtrapolate && upperHrLimit !== null && hr > upperHrLimit) return null;
    const v = (hr - hrReg.intercept) / hrReg.slope;
    const minValid = isRunning ? 3.0 : 25;
    const maxValid = isRunning ? 28.0 : 750;
    return v >= minValid && v <= maxValid ? v : null;
  };

  let cyclingRefLt2Hr = null;
  let cyclingIndoorFtpWatt = null;
  let cyclingOutdoorFtpWatt = null;
  let cyclingZonesIndoor = [];
  let cyclingZonesOutdoor = [];
  let hasInterpolatedIntensities = false;

  if (!isRunning) {
    const offW = Number(outdoorWattOffset) || 0;
    if (zoneMode === "lactate_thresholds") {
      cyclingRefLt2Hr = lt2?.hr || (maxHr ? maxHr * 0.88 : null);
      const rawInW = lt2?.intensity || (lt2?.hr ? intFromHr(lt2.hr, { allowExtrapolate: true }) : null);
      cyclingIndoorFtpWatt = typeof rawInW === "number" && Number.isFinite(rawInW) && rawInW > 10 ? rawInW : null;
      cyclingOutdoorFtpWatt = cyclingIndoorFtpWatt !== null ? Math.max(10, cyclingIndoorFtpWatt + offW) : null;
      cyclingZonesIndoor = buildCyclingCoggan7Zones(cyclingRefLt2Hr, cyclingIndoorFtpWatt);
      cyclingZonesOutdoor = buildCyclingCoggan7Zones(cyclingRefLt2Hr, cyclingOutdoorFtpWatt);
    } else {
      cyclingRefLt2Hr = maxHr ? maxHr * 0.88 : null;
      if (allowUpperExtrap && !hideSpeedAndPace && cyclingRefLt2Hr) {
        // Known/measured HRmax: estimate ~FTP at 88% HRmax via HR–Watt regression and populate all 7 Coggan zones with ~
        const estFtpW = intFromHr(cyclingRefLt2Hr, { allowExtrapolate: true });
        cyclingIndoorFtpWatt = typeof estFtpW === "number" && Number.isFinite(estFtpW) && estFtpW > 25 ? estFtpW : null;
        cyclingOutdoorFtpWatt = cyclingIndoorFtpWatt !== null ? Math.max(25, cyclingIndoorFtpWatt + offW) : null;
        cyclingZonesIndoor = buildCyclingCoggan7Zones(cyclingRefLt2Hr, cyclingIndoorFtpWatt).map((z) => ({
          ...z,
          isInterpolated: z.intFrom !== null
        }));
        cyclingZonesOutdoor = buildCyclingCoggan7Zones(cyclingRefLt2Hr, cyclingOutdoorFtpWatt).map((z) => ({
          ...z,
          isInterpolated: z.intFrom !== null
        }));
        if (cyclingIndoorFtpWatt !== null) hasInterpolatedIntensities = true;
      } else {
        // Theoretical HRmax only: interpolate indoor/outdoor Watt ONLY for HR-based zones within measured submax HR range
        const baseZones = buildCyclingCoggan7Zones(cyclingRefLt2Hr, null);
        cyclingZonesIndoor = baseZones.map((z) => {
          if (!z.hrBased || typeof z.hrFrom !== "number" || typeof z.hrTo !== "number") return z;
          const w1 = intFromHr(z.hrFrom, { allowExtrapolate: false });
          const w2 = intFromHr(z.hrTo, { allowExtrapolate: false });
          if (w1 !== null && w2 !== null && w2 > w1) {
            hasInterpolatedIntensities = true;
            return { ...z, intFrom: Math.round(w1), intTo: Math.round(w2), isInterpolated: true };
          }
          return z;
        });
        cyclingZonesOutdoor = cyclingZonesIndoor.map((z) => {
          if (z.isInterpolated && typeof z.intFrom === "number" && typeof z.intTo === "number") {
            return {
              ...z,
              intFrom: Math.max(10, Math.round(z.intFrom + offW)),
              intTo: Math.max(10, Math.round(z.intTo + offW))
            };
          }
          return z;
        });
      }
    }
  }

  if (zoneMode === "lactate_thresholds" && lt2?.hr) {
    const refHr = lt2.hr;
    const refInt = lt2.intensity || intFromHr(refHr);
    const maxInt = peakIntensity || (refInt ? refInt * 1.22 : null);

    // 5-zone model anchored on LT2 (% of LT2: 50-75%, 75-85%, 85-95%, 95-102%, 102%-max + Zone 6 Speed endurance)
    const defs5 = [
      { cls: "zone-tr-1", zone: "1. Restitution", fromPct: "50%", toPct: "75%", f1: 0.50, f2: 0.75, rpe: "1-2", color: "#8ab8e6" },
      { cls: "zone-tr-2", zone: "2. Udholdenhed", fromPct: "75%", toPct: "85%", f1: 0.75, f2: 0.85, rpe: "2-3", color: "#a4d49c" },
      { cls: "zone-tr-3", zone: "3. Tempo", fromPct: "85%", toPct: "95%", f1: 0.85, f2: 0.95, rpe: "4-5", color: "#f6dc86" },
      { cls: "zone-tr-4", zone: "4. Tærskel", fromPct: "95%", toPct: "102%", f1: 0.95, f2: 1.02, rpe: "7-8", color: "#f4b178" },
      { cls: "zone-tr-5", zone: "5. VO2max", fromPct: "102%", toPct: "max", f1: 1.02, f2: null, rpe: "9-10", color: "#e27878" }
    ];

    const zones5 = defs5.map((d) => {
      const hr1 = Math.round(refHr * d.f1);
      const hr2 = d.f2 ? Math.round(refHr * d.f2) : Math.round(Math.max(maxHr, refHr * 1.06));
      const i1 = refInt ? refInt * d.f1 : intFromHr(hr1);
      const i2 = d.f2 ? (refInt ? refInt * d.f2 : intFromHr(hr2)) : maxInt;
      return {
        cls: d.cls,
        zone: d.zone,
        fromPct: d.fromPct,
        toPct: d.toPct,
        hrFrom: hr1,
        hrTo: hr2,
        hrRange: `${hr1}–${hr2} bpm`,
        intFrom: i1,
        intTo: i2,
        intensityRange: i1 && i2 ? `${i1.toFixed(1)}–${i2.toFixed(1)} ${unit}` : "–",
        paceFrom: isRunning && i1 ? speedToPaceMmSs(i1) : "–",
        paceTo: isRunning && i2 ? speedToPaceMmSs(i2) : "–",
        rpe: d.rpe,
        color: d.color
      };
    });

    zones5.push({
      cls: "zone-tr-6",
      zone: "6. Hurtigheds-udholdenhed",
      fromPct: "",
      toPct: "",
      hrFrom: null,
      hrTo: null,
      hrRange: "Ikke pulsbaseret",
      intFrom: maxInt,
      intTo: null,
      intensityRange: maxInt ? `> ${maxInt.toFixed(1)} ${unit}` : "Sprint / Maks",
      paceFrom: isRunning && maxInt ? `> ${speedToPaceMmSs(maxInt)}` : "–",
      paceTo: "",
      rpe: "9-10",
      color: "#b983b5"
    });

    // 3-zone polarized/Seiler model anchored on LT1 and LT2
    const lt1Hr = lt1?.hr ? Math.round(lt1.hr) : Math.round(refHr * 0.88);
    const lt1Int = lt1?.intensity || (refInt ? refInt * 0.82 : intFromHr(lt1Hr));
    const lt2HrRound = Math.round(refHr);
    const maxHrRound = Math.round(Math.max(maxHr, lt2HrRound + 5));
    const lowHr = Math.round(refHr * 0.50);
    const lowInt = refInt ? refInt * 0.50 : intFromHr(lowHr);

    const zones3 = [
      {
        type: "zone", cls: "zone-tr-2", zone: "1. Let", fromPct: "50%", toPct: `${Math.round((lt1Hr / maxHrRound) * 100)}%`,
        hrFrom: lowHr, hrTo: lt1Hr, intFrom: lowInt, intTo: lt1Int,
        paceFrom: isRunning && lowInt ? speedToPaceMmSs(lowInt) : "–",
        paceTo: isRunning && lt1Int ? speedToPaceMmSs(lt1Int) : "–",
        rpe: "2-4"
      },
      {
        type: "marker", cls: "zone-tr-marker", zone: "LT1",
        hrFrom: lt1Hr, intFrom: lt1Int, paceFrom: isRunning && lt1Int ? speedToPaceMmSs(lt1Int) : "–"
      },
      {
        type: "zone", cls: "zone-tr-3", zone: "2. Moderat", fromPct: `${Math.round((lt1Hr / maxHrRound) * 100)}%`, toPct: `${Math.round((lt2HrRound / maxHrRound) * 100)}%`,
        hrFrom: lt1Hr, hrTo: lt2HrRound, intFrom: lt1Int, intTo: refInt,
        paceFrom: isRunning && lt1Int ? speedToPaceMmSs(lt1Int) : "–",
        paceTo: isRunning && refInt ? speedToPaceMmSs(refInt) : "–",
        rpe: "5-7"
      },
      {
        type: "marker", cls: "zone-tr-marker", zone: "LT2",
        hrFrom: lt2HrRound, intFrom: refInt, paceFrom: isRunning && refInt ? speedToPaceMmSs(refInt) : "–"
      },
      {
        type: "zone", cls: "zone-tr-5", zone: "3. Hårdt", fromPct: `${Math.round((lt2HrRound / maxHrRound) * 100)}%`, toPct: "100%",
        hrFrom: lt2HrRound, hrTo: maxHrRound, intFrom: refInt, intTo: maxInt,
        paceFrom: isRunning && refInt ? speedToPaceMmSs(refInt) : "–",
        paceTo: isRunning && maxInt ? speedToPaceMmSs(maxInt) : "–",
        rpe: "8-10"
      }
    ];

    return { zones5, zones3, cyclingZonesIndoor, cyclingZonesOutdoor, cyclingIndoorFtpWatt, cyclingOutdoorFtpWatt, cyclingRefLt2Hr, zoneInterpolationMeta: { hasInterpolatedIntensities: false, allowUpperExtrap, hasKnownMaxHr, minMeasuredHr, maxMeasuredHr } };
  }

  // Fallback: % of HRmax when LT1/LT2 not set
  const hrDefs = [
    { cls: "zone-tr-1", zone: "1. Restitution", fromPct: "55%", toPct: "68%", f1: 0.55, f2: 0.68, rpe: "1-2", color: "#8ab8e6" },
    { cls: "zone-tr-2", zone: "2. Udholdenhed", fromPct: "68%", toPct: "78%", f1: 0.68, f2: 0.78, rpe: "2-3", color: "#a4d49c" },
    { cls: "zone-tr-3", zone: "3. Tempo", fromPct: "78%", toPct: "85%", f1: 0.78, f2: 0.85, rpe: "4-5", color: "#f6dc86" },
    { cls: "zone-tr-4", zone: "4. Tærskel", fromPct: "85%", toPct: "92%", f1: 0.85, f2: 0.92, rpe: "7-8", color: "#f4b178" },
    { cls: "zone-tr-5", zone: "5. VO2max", fromPct: "92%", toPct: "100%", f1: 0.92, f2: 1.00, rpe: "9-10", color: "#e27878" }
  ];

  const buildFallbackRow = (hr1, hr2) => {
    const rawI1 = intFromHr(hr1, { allowExtrapolate: allowUpperExtrap });
    const rawI2 = intFromHr(hr2, { allowExtrapolate: allowUpperExtrap });
    const hasPair = rawI1 !== null && rawI2 !== null && rawI2 > rawI1;
    if (hasPair) hasInterpolatedIntensities = true;
    const i1 = hasPair ? rawI1 : null;
    const i2 = hasPair ? rawI2 : null;
    return {
      intFrom: i1,
      intTo: i2,
      isInterpolated: hasPair,
      intensityRange: hasPair ? `~${i1.toFixed(1)}–~${i2.toFixed(1)} ${unit}` : "–",
      paceFrom: isRunning && hasPair ? speedToPaceMmSs(i1) : "–",
      paceTo: isRunning && hasPair ? speedToPaceMmSs(i2) : "–"
    };
  };

  const zones5 = hrDefs.map((d) => {
    const hr1 = Math.round(maxHr * d.f1);
    const hr2 = Math.round(maxHr * d.f2);
    const interp = buildFallbackRow(hr1, hr2);
    return {
      cls: d.cls,
      zone: d.zone,
      fromPct: d.fromPct,
      toPct: d.toPct,
      hrFrom: hr1,
      hrTo: hr2,
      hrRange: `${hr1}–${hr2} bpm`,
      ...interp,
      rpe: d.rpe,
      color: d.color
    };
  });

  const defs3Fb = [
    { cls: "zone-tr-2", zone: "1. Let", fromPct: "55%", toPct: "78%", f1: 0.55, f2: 0.78, rpe: "2-4" },
    { cls: "zone-tr-3", zone: "2. Moderat", fromPct: "78%", toPct: "88%", f1: 0.78, f2: 0.88, rpe: "5-7" },
    { cls: "zone-tr-5", zone: "3. Hårdt", fromPct: "88%", toPct: "100%", f1: 0.88, f2: 1.00, rpe: "8-10" }
  ];
  const zones3 = defs3Fb.map((d) => {
    const hr1 = Math.round(maxHr * d.f1);
    const hr2 = Math.round(maxHr * d.f2);
    const interp = buildFallbackRow(hr1, hr2);
    return {
      type: "zone",
      cls: d.cls,
      zone: d.zone,
      fromPct: d.fromPct,
      toPct: d.toPct,
      hrFrom: hr1,
      hrTo: hr2,
      ...interp,
      rpe: d.rpe
    };
  });

  return {
    zones5, zones3, cyclingZonesIndoor, cyclingZonesOutdoor,
    cyclingIndoorFtpWatt, cyclingOutdoorFtpWatt, cyclingRefLt2Hr,
    zoneInterpolationMeta: {
      hasInterpolatedIntensities,
      allowUpperExtrap,
      hasKnownMaxHr,
      minMeasuredHr,
      maxMeasuredHr
    }
  };
}


// Detect residual fatigue, post-race muscular stress, or hydration/weight shifts (comparing against baseline test + internal step physiology)
export function analyzeFatigueAndRecovery(test, analysis, baselineTest = null, athleteProfile = {}) {
  const findings = [];
  const steps = analysis.enrichedSteps || [];
  if (steps.length < 2) return { hasSignals: false, hasWarnings: false, daysBetween: null, findings: [] };

  const isCycling = test.modality === "cycling";
  const unit = isCycling ? "W" : "km/t";
  const loadWord = isCycling ? "watt-trin" : "hastigheder";
  const baseAn = baselineTest ? analyzeTest(baselineTest, athleteProfile) : null;

  // Calculate calendar days between baselineTest and current test
  let daysBetween = null;
  if (test?.date && baselineTest?.date) {
    const dCur = new Date(test.date);
    const dPrev = new Date(baselineTest.date);
    if (!Number.isNaN(dCur.getTime()) && !Number.isNaN(dPrev.getTime())) {
      daysBetween = Math.round((dCur.getTime() - dPrev.getTime()) / 86400000);
    }
  }
  const isShortInterval = daysBetween !== null && daysBetween >= 0 && daysBetween <= 21;
  const isLongInterval = daysBetween !== null && daysBetween > 21;

  // 1. Compare matched submaximal steps against previous test of same modality
  if (baseAn && (baseAn.enrichedSteps || []).length >= 2) {
    const matched = [];
    for (const cur of steps) {
      const cInt = Number(cur.intensity);
      if (!Number.isFinite(cInt)) continue;
      const prev = baseAn.enrichedSteps.find((p) => Math.abs(Number(p.intensity) - cInt) < 0.05);
      if (prev) matched.push({ intensity: cInt, cur, prev });
    }

    if (matched.length >= 2) {
      // A) Acute early submaximal HR elevation (ONLY meaningful on submax/step tests with short retest intervals <= 21 days)
      if (isShortInterval && !analysis.isPureMaxTest && !baseAn.isPureMaxTest) {
        const lowSteps = matched.slice(0, Math.min(3, Math.ceil(matched.length / 2)));
        const highSteps = matched.slice(-2);
        const lowHrDiffs = lowSteps
          .filter((m) => Number(m.cur.hr) > 0 && Number(m.prev.hr) > 0)
          .map((m) => Number(m.cur.hr) - Number(m.prev.hr));
        const highHrDiffs = highSteps
          .filter((m) => Number(m.cur.hr) > 0 && Number(m.prev.hr) > 0)
          .map((m) => Number(m.cur.hr) - Number(m.prev.hr));

        if (lowHrDiffs.length > 0 && highHrDiffs.length > 0) {
          const meanLowHrDelta = lowHrDiffs.reduce((a, b) => a + b, 0) / lowHrDiffs.length;
          const meanHighHrDelta = highHrDiffs.reduce((a, b) => a + b, 0) / highHrDiffs.length;
          if (meanLowHrDelta >= 2.5 && meanLowHrDelta - meanHighHrDelta >= 2.0) {
            findings.push({
              type: "fatigue_hr",
              severity: "warning",
              badge: "Resttræthed",
              title: "Forhøjet submaksimal puls på de første trin",
              detail: `Pulsen ligger +${meanLowHrDelta.toFixed(1)} bpm højere på de lave trin (${lowSteps.map((m) => m.intensity + " " + unit).join("–")}) ift. ${baselineTest.label} (${daysBetween} dage siden), men flader ud mod toppen (Δ ${meanHighHrDelta >= 0 ? "+" : ""}${meanHighHrDelta.toFixed(1)} bpm). Typisk tegn på resttræthed, væsketab eller forhøjet sympatisk respons efter hård belastning.`
            });
          }
        }
      }

      // B) Acute first-step Running Economy impairment (ONLY meaningful on submax/step tests <= 21 days)
      if (isShortInterval && !isCycling && !analysis.isPureMaxTest && !baseAn.isPureMaxTest) {
        const firstMatch = matched[0];
        const curEcon1 = firstMatch.cur.metrics.economyValue;
        const prevEcon1 = firstMatch.prev.metrics.economyValue;
        if (typeof curEcon1 === "number" && typeof prevEcon1 === "number") {
          const econDelta = curEcon1 - prevEcon1;
          if (econDelta >= 4.0) {
            findings.push({
              type: "fatigue_economy",
              severity: "warning",
              badge: "Muskulær træthed",
              title: "Dårligere løbeøkonomi ved opstart (muskulær træthed)",
              detail: `Ved ${firstMatch.intensity} km/t koster det ${curEcon1.toFixed(0)} ml/kg/km mod ${prevEcon1.toFixed(0)} ml/kg/km for ${daysBetween} dage siden (+${econDelta.toFixed(1)} ml/kg/km højere iltkrav). Ses ofte 1–4 dage efter langvarigt løb eller hård excentrisk belastning.`
            });
          }
        }
      }

      // C) Upward RQ shift across submaximal steps (only meaningful on submax/step tests, not pure VO2max ramps)
      const subRqDiffs = (analysis.isPureMaxTest || baseAn.isPureMaxTest) ? [] : matched
        .slice(0, Math.max(2, matched.length - 1))
        .filter((m) => typeof m.cur.metrics.rq === "number" && typeof m.prev.metrics.rq === "number")
        .map((m) => m.cur.metrics.rq - m.prev.metrics.rq);
      if (subRqDiffs.length >= 2) {
        const meanRqDelta = subRqDiffs.reduce((a, b) => a + b, 0) / subRqDiffs.length;
        if (isShortInterval && meanRqDelta >= 0.05) {
          findings.push({
            type: "fatigue_rq",
            severity: "warning",
            badge: "Substrat / RQ",
            title: "Markant højere RQ på submaksimale trin (tidligere kulhydrat-dominans)",
            detail: `RQ ligger i snit +${meanRqDelta.toFixed(2)} højere på samme ${loadWord} ift. ${baselineTest.label} (${daysBetween} dage siden). En stigning på ≥ 0,05 peger typisk på høj kulhydrat-tilgængelighed (måltid/opfyldning før test) eller akut metabolisk stress/resttræthed.`
          });
        } else if (!isShortInterval && meanRqDelta >= 0.06) {
          findings.push({
            type: "substrate_shift",
            severity: "info",
            badge: "Substrat-skift",
            title: "Skift mod højere kulhydratforbrænding (højere submax RQ)",
            detail: `RQ ligger i snit +${meanRqDelta.toFixed(2)} højere på samme ${loadWord} ift. ${baselineTest.label}${daysBetween !== null ? ` (${daysBetween} dage siden)` : ""}. Over længere tid skyldes dette typisk kost/kulhydratindtag inden testen, ændret træningsfase eller forskel i gasanalysator-kalibrering — ikke akut træthed.`
          });
        }
      }

      // D) Body weight increase masking absolute VO2max gains:
      // ONLY relevant when kondital actually stagnated or dropped (<= +0.5 ml/kg/min) despite rising absolute VO2max!
      const curW = Number(test.sessionMetrics?.weightKg);
      const prevW = Number(baselineTest.sessionMetrics?.weightKg);
      if (Number.isFinite(curW) && Number.isFinite(prevW) && (curW - prevW) >= 1.8) {
        const wDiff = curW - prevW;
        const absVo2Delta = analysis.vo2MaxLmin && baseAn.vo2MaxLmin ? analysis.vo2MaxLmin - baseAn.vo2MaxLmin : null;
        const kondDelta = analysis.kondital && baseAn.kondital ? analysis.kondital - baseAn.kondital : null;
        const kondStagnatedOrDropped = kondDelta !== null && kondDelta <= 0.5;

        if (absVo2Delta !== null && absVo2Delta > 0.04 && kondStagnatedOrDropped) {
          if (isShortInterval) {
            findings.push({
              type: "weight_masking",
              severity: "warning",
              badge: "Vægt / Væske",
              title: `Kortvarig vægtstigning (+${wDiff.toFixed(1)} kg) skjuler fremgang i absolut VO2max`,
              detail: `Absolut VO2max er steget med +${(absVo2Delta * 1000).toFixed(0)} mL/min (${baseAn.vo2MaxLmin.toFixed(2)} → ${analysis.vo2MaxLmin.toFixed(2)} L/min), mens konditallet ændrer sig med ${kondDelta >= 0 ? "+" : ""}${kondDelta.toFixed(1)} ml/kg/min pga. +${wDiff.toFixed(1)} kg over ${daysBetween} dage. Over få dage/uger skyldes dette ofte væskeretention eller glykogen-opfyldning.`
            });
          } else {
            const age = calcAgeYearsOnDate(athleteProfile?.dob, test?.date);
            const curH = Number(test.sessionMetrics?.heightCm);
            const prevH = Number(baselineTest.sessionMetrics?.heightCm);
            const heightGainCm = Number.isFinite(curH) && Number.isFinite(prevH) ? curH - prevH : 0;
            const isGrowing = (typeof age === "number" && age < 20) || heightGainCm >= 0.5;
            const reasonTxt = isGrowing
              ? `Hos unge i voksealderen${heightGainCm >= 0.5 ? ` (+${heightGainCm.toFixed(1)} cm i højde)` : ""} skyldes dette helt naturligt fysisk vækst og øget muskelmasse.`
              : `Over en længere træningsperiode skyldes dette typisk øget muskelmasse (f.eks. fra styrketræning) eller ændret kropssammensætning — ikke træthed.`;

            findings.push({
              type: "weight_growth_context",
              severity: "info",
              badge: isGrowing ? "Vækst / Vægt" : "Kropsvægt",
              title: `Vægtstigning (+${wDiff.toFixed(1)} kg) dæmper udslag i kondital trods højere VO2max`,
              detail: `Absolut VO2max er steget med +${(absVo2Delta * 1000).toFixed(0)} mL/min (${baseAn.vo2MaxLmin.toFixed(2)} → ${analysis.vo2MaxLmin.toFixed(2)} L/min), mens konditallet kun ændrer sig med ${kondDelta >= 0 ? "+" : ""}${kondDelta.toFixed(1)} ml/kg/min. ${reasonTxt}`
            });
          }
        }
      }
    }
  }

  // 2. Standalone single-test warning on step/submax tests: Very high starting RQ (>= 0.92) + high starting %HRmax (>= 82%)
  // (Skipped on pure max ramp tests where athletes intentionally start directly after warm-up at 80–85% HRmax to reach VO2max in 6–10 min!)
  const s0 = steps[0];
  if (!analysis.isPureMaxTest && s0 && typeof s0.metrics.rq === "number" && Number(s0.hr) > 0 && analysis.maxHr) {
    const hrPct0 = (Number(s0.hr) / analysis.maxHr) * 100;
    const hasWarnAlready = findings.some((f) => f.severity === "warning" || f.severity === "error");
    if (s0.metrics.rq >= 0.92 && hrPct0 >= 82 && !hasWarnAlready) {
      findings.push({
        type: "high_start_load",
        severity: "warning",
        badge: "Høj startbelastning",
        title: "Høj fysiologisk belastning allerede fra første trin",
        detail: `Første trin (${s0.intensity} ${unit}) starter ved ${Math.round(hrPct0)}% af maxpuls (${Math.round(Number(s0.hr))} bpm) med RQ ${s0.metrics.rq.toFixed(2)}. Skyldes typisk høj startbelastning ift. LT1, manglende opvarmning/restitution på dagen eller nyligt kulhydratindtag.`
      });
    }
  }

  const hasWarnings = findings.some((f) => f.severity === "warning" || f.severity === "error");

  return {
    hasSignals: findings.length > 0,
    hasWarnings,
    daysBetween,
    baselineLabel: baselineTest?.label || null,
    findings
  };
}

function formatDurationHhMmSs(totalMinutes) {
  if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) return "–";
  const totalSec = Math.round(totalMinutes * 60);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

// Scientifically rigorous Submax -> VO2max & vVO2max extrapolation (Billat & Koralsztein 1996; Daniels VDOT; Åstrand/ACSM)
export function evaluateSubmaxExtrapolation({ test, enrichedSteps, weightKg, maxHr, hasKnownMeasuredMaxHr, lt2 }) {
  const isRunning = test.modality === "running";
  const unit = isRunning ? "km/t" : "W";

  // Use submaximal steady-state steps (exclude non-steady respiratory compensation steps with RER > 1.03)
  const validSteps = (enrichedSteps || []).filter(
    (s) =>
      Number.isFinite(Number(s.intensity)) &&
      Number(s.intensity) > 0 &&
      Number.isFinite(Number(s.hr)) &&
      Number(s.hr) >= 95 &&
      typeof s.metrics.vo2Lmin === "number" &&
      s.metrics.vo2Lmin > 0.5 &&
      (s.metrics.rq === null || s.metrics.rq <= 1.04)
  );

  if (validSteps.length < 3) {
    return {
      isValid: false,
      reason: `Kræver mindst 3 steady-state submax-trin med både hastighed/${unit}, puls og VO2 (har ${validSteps.length}).`
    };
  }

  const hrs = validSteps.map((s) => Number(s.hr));
  const minSubHr = Math.min(...hrs);
  const maxSubHr = Math.max(...hrs);
  const hrSpan = maxSubHr - minSubHr;
  const peakHrPct = maxHr > 0 ? (maxSubHr / maxHr) * 100 : 0;

  if (peakHrPct < 81.5) {
    return {
      isValid: false,
      reason: `Testen blev afbrudt ved ${Math.round(maxSubHr)} bpm (${peakHrPct.toFixed(0)}% af HRmax). Videnskabelig lineær ekstrapolation til vVO2max kræver målinger op til mindst 82% af HRmax.`
    };
  }

  if (hrSpan < 15) {
    return {
      isValid: false,
      reason: `For lille pulsspænd mellem første og sidste trin (Δ ${Math.round(hrSpan)} bpm; kræver ≥ 15 bpm for stabil hældning).`
    };
  }

  // Gate 1: HR -> VO2 linearity (Åstrand/Swain relationship)
  const hrToVo2 = linearRegression(validSteps.map((s) => ({ x: Number(s.hr), y: s.metrics.vo2Lmin })));
  // Gate 2: Speed/Watt -> VO2 linearity (Billat/Daniels oxygen cost economy line)
  const intToVo2 = linearRegression(validSteps.map((s) => ({ x: Number(s.intensity), y: s.metrics.vo2Lmin })));

  if (!hrToVo2 || hrToVo2.slope <= 0.005 || hrToVo2.r2 < 0.93) {
    return {
      isValid: false,
      reason: `Puls–VO2 sammenhængen er ikke tilstrækkeligt lineær til sikker ekstrapolation (R² = ${hrToVo2 ? hrToVo2.r2.toFixed(2) : "–"}, kræver R² ≥ 0,93).`
    };
  }

  if (!intToVo2 || intToVo2.slope <= 1e-4 || intToVo2.r2 < 0.93) {
    return {
      isValid: false,
      reason: `Intensitet–VO2 (økonomi-linjen) er ikke tilstrækkeligt lineær (R² = ${intToVo2 ? intToVo2.r2.toFixed(2) : "–"}, kræver R² ≥ 0,93).`
    };
  }

  const extrapolatedVo2MaxLmin = hrToVo2.slope * maxHr + hrToVo2.intercept;
  const extrapolatedKondital = weightKg > 0 ? (extrapolatedVo2MaxLmin * 1000) / weightKg : null;
  // Billat & Koralsztein (1996): vVO2max = minimal velocity eliciting VO2max on the submaximal O2-cost regression line
  const extrapolatedVvo2Max = (extrapolatedVo2MaxLmin - intToVo2.intercept) / intToVo2.slope;

  const maxSubInt = Math.max(...validSteps.map((s) => Number(s.intensity)));
  if (
    !Number.isFinite(extrapolatedVvo2Max) ||
    extrapolatedVvo2Max <= maxSubInt * 0.98 ||
    extrapolatedVvo2Max > maxSubInt * 1.42 ||
    (extrapolatedKondital !== null && (extrapolatedKondital < 22 || extrapolatedKondital > 92))
  ) {
    return {
      isValid: false,
      reason: "Ekstrapoleret vVO2max falder uden for fysiologisk plausibelt område ift. målte submax-trin."
    };
  }

  if (lt2?.intensity && (extrapolatedVvo2Max < lt2.intensity * 1.03 || extrapolatedVvo2Max > lt2.intensity * 1.32)) {
    return {
      isValid: false,
      reason: `Ekstrapoleret vVO2max (${extrapolatedVvo2Max.toFixed(1)} ${unit}) afviger urealistisk fra målt LT2 (${lt2.intensity.toFixed(1)} ${unit}).`
    };
  }

  return {
    isValid: true,
    hasKnownMeasuredMaxHr,
    confidence: hasKnownMeasuredMaxHr ? "high" : "moderate",
    confidenceLabel: hasKnownMeasuredMaxHr
      ? "Ekstrapoleret (kendt maxpuls)"
      : "Vejledende (teor. maxpuls ±10 bpm)",
    extrapolatedVo2MaxLmin,
    extrapolatedKondital,
    extrapolatedVvo2Max,
    hrVo2R2: hrToVo2.r2,
    intVo2R2: intToVo2.r2,
    peakHrPct,
    note: hasKnownMeasuredMaxHr
      ? `Baseret på ${validSteps.length} steady-state trin op til ${peakHrPct.toFixed(0)}% af kendt maxpuls (HR–VO2 R²=${hrToVo2.r2.toFixed(2)}, Økonomi R²=${intToVo2.r2.toFixed(2)}; Billat & Daniels metode).`
      : `Baseret på ${validSteps.length} steady-state trin op til ${peakHrPct.toFixed(0)}% af aldersestimeret maxpuls (R²=${hrToVo2.r2.toFixed(2)}). Bemærk: Teoretisk maxpuls har SD ≈ ±10 bpm (~±${isRunning ? "0,9 km/t" : "18 W"}).`
  };
}

// Smart Maxtest / Ramp Progression & VO2-Plateau Analyzer (detects speed vs incline progression automatically!)
export function analyzeMaxProgressionAndPlateau({
  test,
  enrichedSteps,
  rawSeries,
  weightKg,
  vo2MaxLmin,
  kondital,
  maxHr,
  theoMaxHr,
  peakRq,
  peakVeVo2,
  peakLactate
}) {
  const isRunning = test.modality === "running";
  const unit = isRunning ? "km/t" : "W";
  const isCyclingAllOut = !isRunning && (test.protocolType === "combined_submax_max" || test.templateKey === "cycle_combined" || test.templateKey === "cycle_5min_allout" || test.protocolType === "vo2_max");
  const overallAllOutW = !isRunning ? (toFiniteNum(test.maxPhase?.allOutWatt) || toFiniteNum(test.maxData?.intensity)) : null;

  const valid = (enrichedSteps || []).filter(
    (s) =>
      !s.isIncomplete &&
      (toFiniteNum(s.intensity) !== null ||
        (isRunning && toFiniteNum(s.inclineOrWkg) !== null) ||
        typeof s.metrics?.vo2Lmin === "number" ||
        Number(s.hr) > 0)
  );

  const speeds = valid.map((s) => toFiniteNum(s.intensity)).filter((v) => v !== null && v > 0);
  const inclines = valid.map((s) => Number(s.inclineOrWkg) || 0);

  const speedSpan = speeds.length >= 2 ? Math.max(...speeds) - Math.min(...speeds) : 0;
  const inclineSpan = isRunning && inclines.length >= 2 ? Math.max(...inclines) - Math.min(...inclines) : 0;

  // Determine what drives the workload progression!
  let driver = "speed"; // 'incline' | 'speed' | 'combined' | 'allout_time'
  let driverLabel = isRunning ? "Hastigheds-stigning (km/t)" : "Effekt-stigning (Watt)";
  if (isCyclingAllOut && (speeds.length < 2 || speedSpan < 5)) {
    driver = "allout_time";
    driverLabel = overallAllOutW ? `5 min All-Out (${Math.round(overallAllOutW)} W gns.)` : "5 min All-Out (1-minuts forløb)";
  } else if (isRunning && inclineSpan >= 0.5 && speedSpan < 0.3) {
    driver = "incline";
    driverLabel = `Hældnings-rampe (% stigning v. fast ${speeds[0]?.toFixed(1) || ""} km/t)`;
  } else if (isRunning && inclineSpan >= 0.5 && speedSpan >= 0.3) {
    driver = "combined";
    driverLabel = "Kombineret hastigheds- og hældningsstigning";
  }

  // Build stage progression descriptors with theoretical ACSM O2 demand (mL/kg/min & L/min)
  const stages = valid.map((s, idx) => {
    const rawInt = toFiniteNum(s.intensity);
    const spd = rawInt ?? (isCyclingAllOut && overallAllOutW ? overallAllOutW : 0);
    const inc = isRunning ? (Number(s.inclineOrWkg) || 0) : 0;
    let acsmMlKgMin = null;
    if (isRunning && spd > 0) {
      const vMmin = (spd * 1000) / 60;
      acsmMlKgMin = 0.2 * vMmin + 0.9 * vMmin * (inc / 100) + 3.5;
    } else if (!isRunning && spd > 0 && weightKg > 0) {
      acsmMlKgMin = (10.8 * spd) / weightKg + 7.0;
    }
    const acsmLmin = acsmMlKgMin !== null && weightKg > 0 ? (acsmMlKgMin * weightKg) / 1000 : null;

    let stageAxisLabel = "";
    if (driver === "allout_time") {
      stageAxisLabel = rawInt ? `${idx + 1}' (${Math.round(rawInt)}W)` : `Min ${idx + 1}'`;
    } else if (driver === "incline") {
      stageAxisLabel = `${inc.toFixed(inc % 1 === 0 ? 0 : 1)}% (${idx + 1}')`;
    } else if (driver === "combined") {
      stageAxisLabel = `${spd.toFixed(1)}/${inc.toFixed(0)}%`;
    } else {
      stageAxisLabel = isRunning ? `${spd.toFixed(1)}` : (rawInt ? `${Math.round(rawInt)}` : `Min ${idx + 1}'`);
    }

    let fullIntLbl = "All-Out";
    if (isRunning) {
      fullIntLbl = (inc > 0 || driver !== "speed") ? `${spd.toFixed(1)} km/t · ${inc.toFixed(inc % 1 === 0 ? 0 : 1)}%` : `${spd} ${unit}`;
    } else if (rawInt !== null) {
      fullIntLbl = `${Math.round(rawInt)} W`;
    } else if (overallAllOutW) {
      fullIntLbl = `All-Out (~${Math.round(overallAllOutW)} W gns)`;
    }

    return {
      index: idx + 1,
      isIncomplete: Boolean(s.isIncomplete),
      name: s.name || `Min ${idx}–${idx + 1}`,
      axisLabel: stageAxisLabel,
      fullIntensityLabel: toFiniteNum(s.cadence) ? `${fullIntLbl} · ${Math.round(Number(s.cadence))} rpm` : fullIntLbl,
      cadence: toFiniteNum(s.cadence),
      speed: spd,
      incline: inc,
      vo2Lmin: s.metrics.vo2Lmin,
      vco2Lmin: s.metrics.vco2Lmin,
      veLmin: s.metrics.veLmin,
      hr: Number(s.hr) || null,
      rq: s.metrics.rq,
      o2Pulse: s.metrics.o2Pulse,
      acsmLmin
    };
  });

  // Analyze VO2 flattening / plateau at the top of the test
  const vo2Stages = stages.filter((st) => typeof st.vo2Lmin === "number" && st.vo2Lmin > 0);
  let plateauStatus = "insufficient"; // 'plateau' | 'flattening' | 'linear_peak' | 'insufficient'
  let plateauTitle = "Afventer VO2-målinger";
  let plateauDetail = "Indlæs Innocor-fil eller indtast VO2 på trinnene for at analysere VO2-udfladning.";
  let lastDeltaMl = null;
  let expectedLastDeltaMl = null;

  if (vo2Stages.length >= 3) {
    const last = vo2Stages[vo2Stages.length - 1];
    const prev = vo2Stages[vo2Stages.length - 2];
    const prev2 = vo2Stages[vo2Stages.length - 3];

    lastDeltaMl = (last.vo2Lmin - prev.vo2Lmin) * 1000;
    const prevDeltaMl = (prev.vo2Lmin - prev2.vo2Lmin) * 1000;
    expectedLastDeltaMl =
      last.acsmLmin !== null && prev.acsmLmin !== null && last.acsmLmin > prev.acsmLmin
        ? (last.acsmLmin - prev.acsmLmin) * 1000
        : (prevDeltaMl > 80 ? prevDeltaMl : 160);

    // Taylor criterion (< 150 mL/min or < 2.1 mL/kg/min) OR < 50% of theoretical ACSM O2 cost increase of final grade/speed step!
    const taylorCutoffMl = weightKg > 0 ? Math.min(155, 2.1 * weightKg) : 150;
    const ratioToExpected = expectedLastDeltaMl > 40 ? lastDeltaMl / expectedLastDeltaMl : 1;

    if (lastDeltaMl <= Math.min(taylorCutoffMl, expectedLastDeltaMl * 0.55) || lastDeltaMl <= 85) {
      plateauStatus = "plateau";
      plateauTitle = "Tydeligt VO2-plateau opnået (ægte VO2max)";
      plateauDetail = `På sidste belastningsøgning (${prev.fullIntensityLabel} → ${last.fullIntensityLabel}) steg VO2 kun med ${lastDeltaMl >= 0 ? "+" : ""}${Math.round(lastDeltaMl)} mL/min (mod forventet mekanisk merkrav på ~+${Math.round(expectedLastDeltaMl)} mL/min og +${Math.round(prevDeltaMl)} mL/min på forrige trin). Iltoptagelsen er fladet reelt ud trods øget arbejde.`;
    } else if (ratioToExpected < 0.78 || (prevDeltaMl > 140 && lastDeltaMl < prevDeltaMl * 0.65)) {
      plateauStatus = "flattening";
      plateauTitle = "Begyndende udfladning i VO2 mod udmattelse";
      plateauDetail = `VO2-stigningen aftog på sluttrinnet (${prev.fullIntensityLabel} → ${last.fullIntensityLabel}: +${Math.round(lastDeltaMl)} mL/min mod +${Math.round(prevDeltaMl)} mL/min på trinnet før; teoretisk merkrav ~+${Math.round(expectedLastDeltaMl)} mL/min). Tæt på centralt loft.`;
    } else {
      plateauStatus = "linear_peak";
      plateauTitle = "Ingen udfladning før stop (VO2peak — tjek sekundære max-kriterier)";
      plateauDetail = `VO2 steg stadig med +${Math.round(lastDeltaMl)} mL/min på sidste trin (${prev.fullIntensityLabel} → ${last.fullIntensityLabel}, forventet krav ~+${Math.round(expectedLastDeltaMl)} mL/min). Da ~30–40% af løbere stopper uden fladt plateau, afgøres testen af sekundære max-kriterier (RER ≥ 1,10, slut-laktat ≥ 8 mM, VE/VO2 ≥ 30, puls nær max).`;
    }
  } else if (rawSeries.length >= 12) {
    // Fallback: analyze raw 10-sec Innocor curve right around peak if fewer than 3 table steps exist
    let pkIdx = 0;
    for (let i = 1; i < rawSeries.length; i++) {
      if ((rawSeries[i].vo2Lmin || 0) >= (rawSeries[pkIdx].vo2Lmin || 0)) pkIdx = i;
    }
    if (pkIdx >= 8) {
      const top3 = rawSeries.slice(Math.max(0, pkIdx - 2), pkIdx + 1).map((x) => x.vo2Lmin || 0);
      const prev3 = rawSeries.slice(Math.max(0, pkIdx - 5), Math.max(1, pkIdx - 2)).map((x) => x.vo2Lmin || 0);
      const mTop = top3.reduce((a, b) => a + b, 0) / top3.length;
      const mPrev = prev3.reduce((a, b) => a + b, 0) / prev3.length;
      lastDeltaMl = (mTop - mPrev) * 1000;
      plateauStatus = lastDeltaMl <= 95 ? "plateau" : "linear_peak";
      plateauTitle = lastDeltaMl <= 95 ? "VO2 flader ud de sidste 60 sek før stop" : "VO2 stiger helt frem til afbrydelse (VO2peak)";
      plateauDetail = `Sidste 30 sek før peak ift. 30 sek forinden: +${Math.round(lastDeltaMl)} mL/min på rå 10-sekunders målinger.`;
    }
  }

  return {
    driver,
    driverLabel,
    speedSpan,
    inclineSpan,
    stages,
    plateauStatus,
    plateauTitle,
    plateauDetail,
    lastDeltaMl,
    expectedLastDeltaMl
  };
}

function computeDeepSingleTestInsights({
  test,
  isMaxTest,
  isPureMaxTest,
  isCombinedTest = false,
  weightKg,
  maxHr,
  vo2MaxLmin,
  kondital,
  meanEconomy,
  enrichedSteps,
  enrichedMaxSteps = [],
  lt1,
  lt2,
  hrReg,
  vo2Reg,
  submaxExtrapolation
}) {
  const isRunning = test.modality === "running";
  const unit = isRunning ? "km/t" : "W";

  const projectedVo2MaxLmin = submaxExtrapolation?.isValid ? submaxExtrapolation.extrapolatedVo2MaxLmin : null;
  const projectedKondital = submaxExtrapolation?.isValid ? submaxExtrapolation.extrapolatedKondital : null;

  const peakStepLac = enrichedSteps.reduce((m, s) => { const lv = toFiniteNum(s.lactate); return lv !== null && lv > m ? lv : m; }, 0) || null;
  const peakStepRq = enrichedSteps.reduce((m, s) => (typeof s.metrics.rq === "number" && s.metrics.rq > m ? s.metrics.rq : m), 0) || null;
  const submaxCutoffReachedLt2 = Boolean(
    !isMaxTest && ((peakStepLac !== null && peakStepLac >= 3.5) || (peakStepRq !== null && peakStepRq >= 0.98) || (lt2 && lt2.intensity))
  );

  // O2-Pulse (Stroke volume proxy: mL O2 / beat)
  const o2Steps = enrichedSteps.filter((s) => typeof s.metrics.o2Pulse === "number");
  let o2PulseSummary = null;
  if (o2Steps.length >= 2) {
    const peakO2P = Math.max(...o2Steps.map((s) => s.metrics.o2Pulse));
    const firstO2P = o2Steps[0].metrics.o2Pulse;
    const lastO2P = o2Steps[o2Steps.length - 1].metrics.o2Pulse;
    const prevO2P = o2Steps[o2Steps.length - 2].metrics.o2Pulse;
    const flattenedAtTop = o2Steps.length >= 3 && (lastO2P - prevO2P <= 0.15);
    o2PulseSummary = {
      peakMlBeat: peakO2P,
      firstMlBeat: firstO2P,
      lastMlBeat: lastO2P,
      flattenedAtTop,
      note: flattenedAtTop
        ? `Toppede på ${peakO2P.toFixed(1)} mL/slag og fladede ud på sluttrinnet (slagvolumen har nået sit loft).`
        : `Steg hele vejen fra ${firstO2P.toFixed(1)} til ${peakO2P.toFixed(1)} mL/slag uden tidligt slagvolumen-loft.`
    };
  }

  // Breathing Mechanics (Tidal Volume VT vs. Respiratory Frequency Rf)
  const ventMechSteps = enrichedSteps.filter((s) => typeof s.metrics.vtL === "number" && typeof s.metrics.rf === "number");
  let breathingSummary = null;
  if (ventMechSteps.length >= 2) {
    const peakVt = Math.max(...ventMechSteps.map((s) => s.metrics.vtL));
    const peakRf = Math.max(...ventMechSteps.map((s) => s.metrics.rf));
    const peakVtStep = ventMechSteps.find((s) => s.metrics.vtL === peakVt);
    breathingSummary = {
      peakVtL: peakVt,
      peakRf,
      peakVtIntensity: peakVtStep ? Number(peakVtStep.intensity) : null,
      highTachypnea: peakRf >= 58,
      note: `Maks. dybde (VT): ${peakVt.toFixed(2)} L/åndedrag · Maks. frekvens (Rf): ${Math.round(peakRf)} /min${peakRf >= 58 ? " (høj frekvens-kompensation i toppen)" : ""}.`
    };
  }

  // True Caloric Running Economy (kcal/kg/km) — ONLY on flat/fixed-low-incline running steps (<= 1.5% incline)!
  const calSteps = enrichedSteps.filter(
    (s) => typeof s.metrics.caloricCostKcalKgKm === "number" && (Number(s.inclineOrWkg) || 0) <= 1.5
  );
  let caloricEconomy = null;
  if (isRunning && !isPureMaxTest && calSteps.length > 0) {
    const subCal = calSteps.filter((s) => (s.metrics.rq ?? 0.9) <= 0.98);
    const useArr = subCal.length ? subCal : calSteps;
    const meanKcalKgKm = useArr.reduce((a, b) => a + b.metrics.caloricCostKcalKgKm, 0) / useArr.length;
    const rating = meanKcalKgKm < 0.98 ? "Meget høj / Elite" : meanKcalKgKm < 1.08 ? "God / Veltrænet" : meanKcalKgKm < 1.18 ? "Middel" : "Højt energiforbrug (teknik/styrke-potentiale)";
    const driftPct = useArr.length >= 3
      ? ((useArr[useArr.length - 1].metrics.caloricCostKcalKgKm - useArr[0].metrics.caloricCostKcalKgKm) / useArr[0].metrics.caloricCostKcalKgKm) * 100
      : 0;
    caloricEconomy = { meanKcalKgKm, rating, driftPct };
  }

  // Running Ramp Incline Analysis (ACSM flat speed equivalence when incline > 0.5%)
  let rampInclineSummary = null;
  const inclineSourceSteps = isCombinedTest && enrichedMaxSteps.length ? enrichedMaxSteps : enrichedSteps;
  const maxInclineStep = isRunning
    ? inclineSourceSteps.reduce((best, s) => ((Number(s.inclineOrWkg) || 0) > (Number(best?.inclineOrWkg) || 0) ? s : best), null)
    : null;
  if (isRunning && maxInclineStep && Number(maxInclineStep.inclineOrWkg) > 0.5 && Number(maxInclineStep.intensity) > 0) {
    const vMmin = (Number(maxInclineStep.intensity) * 1000) / 60;
    const gradeFrac = Number(maxInclineStep.inclineOrWkg) / 100;
    const eqFlatKmh = Number(maxInclineStep.intensity) * (1 + 4.5 * gradeFrac);
    rampInclineSummary = {
      peakSpeedKmh: Number(maxInclineStep.intensity),
      peakInclinePct: Number(maxInclineStep.inclineOrWkg),
      eqFlatKmh,
      acsmPredKondital: 0.2 * vMmin + 0.9 * vMmin * gradeFrac + 3.5
    };
  }

  // Performance / Race Predictions — SKIPPED on pure Max-Ramp tests because running economy & LT2 on flat ground were not measured!
  let predictions = null;
  const effKondital = kondital || projectedKondital;
  if (!isPureMaxTest) {
    if (isRunning) {
      let lt2Speed = lt2?.intensity || null;
      if (!lt2Speed && effKondital && meanEconomy) {
        lt2Speed = ((effKondital * 0.83) / meanEconomy) * 60;
      }
      if (lt2Speed && lt2Speed > 6) {
        const v5k = lt2Speed * 1.055;
        const v10k = lt2Speed * 1.012;
        const vHm = lt2Speed * 0.962;
        predictions = {
          modality: "running",
          anchorSpeed: lt2Speed,
          items: [
            { label: "5 km estimat", time: formatDurationHhMmSs((5 / v5k) * 60), pace: `${speedToPaceMmSs(v5k)} /km`, speed: `${v5k.toFixed(1)} km/t` },
            { label: "10 km estimat", time: formatDurationHhMmSs((10 / v10k) * 60), pace: `${speedToPaceMmSs(v10k)} /km`, speed: `${v10k.toFixed(1)} km/t` },
            { label: "Halvmaraton", time: formatDurationHhMmSs((21.0975 / vHm) * 60), pace: `${speedToPaceMmSs(vHm)} /km`, speed: `${vHm.toFixed(1)} km/t` }
          ]
        };
      }
    } else {
      const ftpEst = lt2?.intensity || (effKondital && weightKg ? ((effKondital * weightKg) / 1000 - 0.45) * 75 * 0.82 : null);
      if (ftpEst && ftpEst > 50) {
        const ftpWkg = weightKg > 0 ? ftpEst / weightKg : null;
        predictions = {
          modality: "cycling",
          items: [
            { label: "Est. FTP (~LT2)", time: `${Math.round(ftpEst)} W`, pace: ftpWkg ? `${ftpWkg.toFixed(2)} W/kg` : "–", speed: "60 min tærskel" },
            { label: "Sweet Spot (88–94%)", time: `${Math.round(ftpEst * 0.88)}–${Math.round(ftpEst * 0.94)} W`, pace: ftpWkg ? `${(ftpWkg * 0.91).toFixed(2)} W/kg` : "–", speed: "Udholdenhed / Tempo" },
            { label: "5-min MAP mål", time: `${Math.round(ftpEst * 1.22)} W`, pace: ftpWkg ? `${(ftpWkg * 1.22).toFixed(2)} W/kg` : "–", speed: "VO2max-intervaller" }
          ]
        };
      }
    }
  }

  let thresholdGapInfo = null;
  if (!isPureMaxTest && lt1?.intensity && lt2?.intensity && lt2.intensity > lt1.intensity) {
    const ratioPct = (lt1.intensity / lt2.intensity) * 100;
    thresholdGapInfo = {
      ratioPct,
      span: lt2.intensity - lt1.intensity,
      interpretation:
        ratioPct >= 84
          ? `Tæt kobling mellem LT1 og LT2 (${ratioPct.toFixed(0)}%) — stærk aerob udholdenhedsbase ("diesel-profil"). Fokus på VO2max/LT2-løft for at flytte loftet.`
          : ratioPct <= 77
          ? `Bredt spænd mellem LT1 og LT2 (${ratioPct.toFixed(0)}%) — stort potentiale i mere rolig Zone 2-mængde for at skubbe LT1 tættere op mod LT2.`
          : `Harmonisk spænd mellem LT1 og LT2 (${ratioPct.toFixed(0)}%).`
    };
  }

  // Soft observation (NO anomaly flag): relatively high RQ on low-lactate submax steps
  let submaxRqObservation = null;
  if (!isPureMaxTest) {
    const lowLacRqSteps = enrichedSteps.filter((s) => {
      if (s.isIncomplete || s.metrics?.hasGasAnomaly) return false;
      const lac = toFiniteNum(s.lactate);
      const rq = s.metrics?.rq;
      return lac !== null && lac <= 1.5 && typeof rq === "number" && rq > 0.5 && rq < 1.00;
    });
    if (lowLacRqSteps.length >= 2) {
      const rqs = lowLacRqSteps.map((s) => s.metrics.rq);
      const meanLowLacRq = rqs.reduce((a, b) => a + b, 0) / rqs.length;
      const highCount = rqs.filter((r) => r >= 0.91).length;
      if (meanLowLacRq >= 0.91 && highCount >= 2) {
        const minRq = Math.min(...rqs);
        const maxRq = Math.max(...rqs);
        const rangeTxt = minRq.toFixed(2) === maxRq.toFixed(2)
          ? minRq.toFixed(2)
          : `${minRq.toFixed(2)}–${maxRq.toFixed(2)}`;
        const note = isRunning
          ? `Relativt høj kulhydratandel på de lette løbetrin (RQ ${rangeTxt} ved laktat ≤ 1,5 mmol/L). Det er ikke nødvendigvis en målefejl, men skyldes ofte: (1) kulhydratrigt måltid eller energidrik 1–3 timer før testen (insulinsvar dæmper fedtforbrændingen midlertidigt), (2) mellemdistance-/baneløberprofil eller yngre udøver med højere andel hurtige fibre, eller (3) en lille positiv drift på CO2-sensoren (+0,04–0,05), hvis flere udøvere samme testdag starter tilsvarende højt.`
          : `Relativt høj kulhydratandel på de lette watt-trin (RQ ${rangeTxt} ved laktat ≤ 1,5 mmol/L). Det er ikke nødvendigvis en målefejl, men skyldes ofte: (1) kulhydratindtag 1–3 timer før testen (insulinsvar dæmper fedtforbrændingen midlertidigt), (2) eksplosiv sprinter-/puncheur- eller banerytterprofil med større andel hurtige muskelfibre, (3) let forhøjet startwatt ift. rolig Zone 2, eller (4) en lille positiv drift på CO2-sensoren, hvis flere udøvere samme testdag ligger tilsvarende højt.`;
        submaxRqObservation = {
          meanRq: meanLowLacRq,
          minRq,
          maxRq,
          stepCount: lowLacRqSteps.length,
          note
        };
      }
    }
  }

  return {
    projectedVo2MaxLmin,
    projectedKondital,
    submaxCutoffReachedLt2,
    o2PulseSummary,
    breathingSummary,
    submaxRqObservation,
    caloricEconomy,
    rampInclineSummary,
    predictions,
    thresholdGapInfo
  };
}

// Upgraded 3–10 km Race-Time & Cycling W/kg Protocol Wizard + Standard Running Max-Ramp Protocol!
export function calculateWizardProtocol({
  modality = "running",
  tplKey = "run_combined",
  raceDistKm = 5,
  raceMin = 22,
  raceSec = 0,
  knownLt2Kmh = null,
  weightKg = 75,
  cyclingFtpOrLevelWkg = 3.0
}) {
  if (modality === "running") {
    const dist = Math.max(1.5, Math.min(21.1, Number(raceDistKm) || 5));
    const totalMin = Math.max(4, (Number(raceMin) || 22) + (Number(raceSec) || 0) / 60);
    const raceSpeedKmh = dist / (totalMin / 60);
    const racePace = speedToPaceMmSs(raceSpeedKmh);
    const eq5kMin = totalMin * Math.pow(5.0 / dist, 1.06);
    const v5k = 5.0 / (eq5kMin / 60);
    const eq3kMin = totalMin * Math.pow(3.0 / dist, 1.06);
    const estVvo2Max = 3.0 / (eq3kMin / 60);
    const estLt2 = knownLt2Kmh && knownLt2Kmh > 6 ? knownLt2Kmh : Math.max(6.5, v5k - 1.0);
    const estLt1 = estLt2 * 0.82;
    const rampSpeed = Math.max(7.5, Math.round(estLt2 * 2) / 2);

    if (tplKey === "run_vo2_ramp") {
      return {
        raceDistKm: dist, raceSpeedKmh, racePace, eq5kTime: formatDurationHhMmSs(eq5kMin),
        v5k, estLt1, estLt2, estVvo2Max, startIntensity: rampSpeed, rampSpeedKmh: rampSpeed,
        increment: 0, stepCount: 8, fixedInclinePct: 0, rampFlatMinutes: 2, rampFirstJumpPct: 2.0, rampInclineStep: 1.0,
        summary: `Standard Max-Rampe: Fast fart ${rampSpeed.toFixed(1)} km/t (${speedToPaceMmSs(rampSpeed)} /km ≈ LT2) · Min 0–2: 0% → Min 2–3: 2% → derefter +1% hældning/min til udmattelse.`
      };
    }

    const isCombined = tplKey === "run_combined";
    const isSubmax = tplKey === "run_submax_cutoff";
    const increment = 1.0;
    const rawStart = Math.max(6.0, Math.round((estLt2 - 3.0) * 2) / 2);
    const stepCount = isCombined || isSubmax ? 5 : 7;
    const endSpeed = rawStart + (stepCount - 1) * increment;
    return {
      raceDistKm: dist, raceSpeedKmh, racePace, eq5kTime: formatDurationHhMmSs(eq5kMin),
      v5k, estLt1, estLt2, estVvo2Max, startIntensity: rawStart, rampSpeedKmh: rampSpeed,
      increment, stepCount, fixedInclinePct: 1.0, rampFlatMinutes: 2, rampFirstJumpPct: 2.0, rampInclineStep: 1.0,
      summary: isCombined
        ? `Del 1 Submax: ${rawStart.toFixed(1)} → ${endSpeed.toFixed(1)} km/t (${stepCount} trin) · Pause · Del 2 Max-Rampe: Fast ${rampSpeed.toFixed(1)} km/t med +1% stigning/min.`
        : `Start ved ${rawStart.toFixed(1)} km/t (${speedToPaceMmSs(rawStart)} /km) · +${increment.toFixed(1)} km/t pr. trin (${stepCount} trin → ${endSpeed.toFixed(1)} km/t) fanger bundniveau før LT1 (~${estLt1.toFixed(1)} km/t).`
    };
  } else {
    const wkg = Math.max(1.5, Number(cyclingFtpOrLevelWkg) || 3.0);
    const estFtp = wkg * (Number(weightKg) || 75);
    const target5m = Math.round((estFtp * 1.20) / 5) * 5;
    if (tplKey === "cycle_5min_allout") {
      return {
        estFtp, startIntensity: target5m, allOutTargetWatt: target5m, increment: 0, stepCount: 1, fixedInclinePct: 0,
        summary: `Est. FTP ~${Math.round(estFtp)} W (${wkg.toFixed(1)} W/kg) → Sigte-effekt for 5 min All-Out: ~${target5m} W + Peak Power.`
      };
    }
    const isCombined = tplKey === "cycle_combined";
    const isSubmax = tplKey === "cycle_submax_step";
    const inc = estFtp >= 280 ? 30 : 25;
    const startW = Math.max(75, Math.round((estFtp * 0.55) / 10) * 10);
    const stepCount = isCombined || isSubmax ? 5 : 7;
    const endW = startW + (stepCount - 1) * inc;
    return {
      estFtp, startIntensity: startW, allOutTargetWatt: target5m, increment: inc, stepCount, fixedInclinePct: 0,
      summary: isCombined
        ? `Del 1 Submax (uden pause): ${startW} → ${endW} W (${stepCount} trin) · Del 2 (5 min All-Out): sigte ~${target5m} W · Del 3: Peak Power sprint.`
        : `Est. FTP ~${Math.round(estFtp)} W → Kontinuerlige trin (uden laktatpause) fra ${startW} W (+${inc} W pr. trin, ${stepCount} trin → ${endW} W).`
    };
  }
}

export function computeTaylorMaxCriteria({
  isMaxTest,
  isMaxStepTest = false,
  maxRampAnalysis,
  vo2DiffLastTwoMl,
  weightKg,
  peakRq,
  maxHr,
  theoMaxHr,
  hasMeasuredHr,
  peakVeVo2,
  peakLactate,
  borgPeak
}) {
  if (!isMaxTest) return null;

  const items = [];
  const taylorCutoffMl = Math.min(155, +(2.1 * (weightKg || 75)).toFixed(0));

  // 1. Taylor VO2-plateau (Primært kriterium)
  const ps = maxRampAnalysis?.plateauStatus;
  const dMl = maxRampAnalysis?.lastDeltaMl ?? vo2DiffLastTwoMl;
  let platState = "gray";
  let platVal = "Mangler ≥3 VO2-trin";
  if (ps === "plateau" || (dMl !== null && dMl <= taylorCutoffMl)) {
    platState = "green";
    platVal = dMl !== null ? `Δ ${dMl >= 0 ? "+" : ""}${Math.round(dMl)} mL (≤${taylorCutoffMl})` : "Plateau opnået";
  } else if (ps === "flattening") {
    platState = "yellow";
    platVal = dMl !== null ? `Δ +${Math.round(dMl)} mL (flader ud)` : "Begyndende udfladning";
  } else if (dMl !== null) {
    platState = "red";
    platVal = `Δ +${Math.round(dMl)} mL (stiger endnu)`;
  }
  items.push({
    id: "plateau",
    title: "Taylor VO2-plateau",
    state: platState,
    valueText: platVal,
    targetText: `ΔVO2 ≤ ${taylorCutoffMl} mL/min`
  });

  // 2. RER / R-værdi — protocol-aware:
  // On long Submax→Max step tests (e.g. Ineos), RQ ≥ 1.05 is green, 1.00–1.04 yellow, < 1.00 red.
  // On dedicated/combined max tests, classic ≥ 1.10 green, 1.05–1.09 yellow, < 1.05 red.
  let rqState = "gray";
  if (typeof peakRq === "number" && peakRq > 0) {
    if (isMaxStepTest) {
      rqState = peakRq >= 1.05 ? "green" : peakRq >= 1.00 ? "yellow" : "red";
    } else {
      rqState = peakRq >= 1.10 ? "green" : peakRq >= 1.05 ? "yellow" : "red";
    }
  }
  const rqTargetTxt = isMaxStepTest ? "≥ 1,05 (>1,00)" : "≥ 1,10";
  const rqValTxt = peakRq
    ? (isMaxStepTest
        ? `${peakRq.toFixed(2)} (${peakRq >= 1.05 ? "≥ 1,05 trappetest" : peakRq >= 1.00 ? "1,00–1,04 · trappetest" : "under 1,00"})`
        : `${peakRq.toFixed(2)} (krav ≥ 1,10)`)
    : "Ikke målt";
  items.push({
    id: "rer",
    title: "Max R-værdi (RER)",
    state: rqState,
    valueText: rqValTxt,
    targetText: rqTargetTxt
  });

  // 3. Maxpuls ift. teoretisk max (≥ teor - 10 grøn, teor - 15..11 gul, < teor - 15 rød)
  let hrState = "gray";
  let hrValTxt = "Ingen pulsmåling";
  if (hasMeasuredHr && maxHr > 0 && theoMaxHr > 0) {
    const diff = maxHr - theoMaxHr;
    hrState = diff >= -10 ? "green" : diff >= -15 ? "yellow" : "red";
    hrValTxt = `${Math.round(maxHr)} bpm (${diff >= 0 ? "+" : ""}${Math.round(diff)} ift. teor. ${Math.round(theoMaxHr)})`;
  }
  items.push({
    id: "hr",
    title: "Maxpuls vs. teoretisk",
    state: hrState,
    valueText: hrValTxt,
    targetText: "Inden for -10 bpm"
  });

  // 4. Ventilatorisk respons VE/VO2 (≥ 30 grøn, 27–29.9 gul, < 27 rød)
  let veState = "gray";
  if (typeof peakVeVo2 === "number" && peakVeVo2 > 0) {
    veState = peakVeVo2 >= 30 ? "green" : peakVeVo2 >= 27 ? "yellow" : "red";
  }
  items.push({
    id: "vevo2",
    title: "Hyperventilation (VE/VO2)",
    state: veState,
    valueText: peakVeVo2 ? `${peakVeVo2.toFixed(1)} (krav ≥ 30)` : "Ikke målt",
    targetText: "≥ 30"
  });

  // 5. Slut- / Max-laktat (≥ 8.0 mM grøn, 6.0–7.9 gul, < 6.0 rød, grå hvis ikke taget)
  let lacState = "gray";
  const cleanLac = toFiniteNum(peakLactate);
  if (cleanLac !== null && cleanLac > 0) {
    lacState = cleanLac >= 8.0 ? "green" : cleanLac >= 6.0 ? "yellow" : "red";
  }
  items.push({
    id: "lactate",
    title: "Max / Slut-laktat",
    state: lacState,
    valueText: cleanLac !== null && cleanLac > 0 ? `${cleanLac.toFixed(1)} mM (krav ≥ 8,0)` : "Ikke målt",
    targetText: "≥ 8,0 mmol/L"
  });

  // Optional 6. Borg RPE if entered
  const cleanBorg = toFiniteNum(borgPeak);
  if (cleanBorg !== null && cleanBorg > 0) {
    items.push({
      id: "borg",
      title: "Borg RPE",
      state: cleanBorg >= 18 ? "green" : cleanBorg >= 17 ? "yellow" : "red",
      valueText: `${cleanBorg} / 20 (krav ≥ 18)`,
      targetText: "≥ 18"
    });
  }

  const greenCount = items.filter((i) => i.state === "green").length;
  const evaluatedCount = items.filter((i) => i.state !== "gray").length;
  const primaryGreen = platState === "green";

  let overallState = "yellow";
  let overallLabel = "Delvist opfyldt (VO2peak)";
  if (primaryGreen || greenCount >= 3) {
    overallState = "green";
    overallLabel = primaryGreen ? "Bekræftet VO2max (Taylor-plateau)" : `Bekræftet VO2max (${greenCount}/${evaluatedCount} kriterier)`;
  } else if (evaluatedCount >= 3 && greenCount <= 1) {
    overallState = "red";
    overallLabel = `Submaksimal / Usikker (${greenCount}/${evaluatedCount} kriterier)`;
  }

  return {
    overallState,
    overallLabel,
    greenCount,
    evaluatedCount,
    items
  };
}

// ==============================================================================
// DATA ANOMALY DETECTOR (HR vs. Protocol, Max-Test RQ Trajectory & Submax Lactate Baseline)
// ==============================================================================
export function detectDataAnomaliesAndBaseline({
  test,
  enrichedSteps,
  rawSeries,
  isMaxTest,
  isPureMaxTest,
  isMaxStepTest = false,
  weightKg,
  submaxStepIncline,
  meanEconomy = null,
  vo2MaxLmin,
  kondital,
  maxHr,
  measMaxHr,
  explicitSessionMaxHr,
  maxDataHr,
  peakStepHr,
  theoMaxHr,
  peakRq,
  peakLactate
}) {
  const isRunning = test.modality === "running";
  const unit = isRunning ? "km/t" : "W";
  const steps = enrichedSteps || [];

  // ----------------------------------------------------------------------------
  // 1. HEART RATE vs. PROTOCOL & VO2 ANOMALY CHECK
  // ----------------------------------------------------------------------------
  const flaggedHrStepIds = new Set();
  const hrIssues = [];
  let dropDetected = false;
  let lowAtHighVo2Detected = false;
  let outOfBoundsDetected = false;
  let runningPeakHr = 0;
  let runningPeakStepName = "";

  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    const hr = toFiniteNum(s.hr);
    if (hr === null) continue;

    if (hr < 45 || hr > 235) {
      flaggedHrStepIds.add(s.id);
      outOfBoundsDetected = true;
      continue;
    }

    if (i > 0) {
      const prev = steps[i - 1];
      const prevHr = toFiniteNum(prev.hr);
      const curSpd = toFiniteNum(s.intensity) ?? 0;
      const prevSpd = toFiniteNum(prev.intensity) ?? 0;
      const curInc = isRunning ? (toFiniteNum(s.inclineOrWkg) ?? 0) : 0;
      const prevInc = isRunning ? (toFiniteNum(prev.inclineOrWkg) ?? 0) : 0;
      const curVo2 = s.metrics?.vo2Lmin ?? 0;
      const prevVo2 = prev.metrics?.vo2Lmin ?? 0;

      const workloadIncreased =
        curSpd > prevSpd + (isRunning ? 0.2 : 5) ||
        (isRunning && curSpd >= prevSpd - 0.1 && curInc > prevInc + 0.3) ||
        curVo2 > prevVo2 + 0.12;

      // Flag if HR drops >= 5 bpm wrt previous step OR >= 8 bpm wrt earlier peak while workload/VO2 rises!
      if (workloadIncreased && prevHr !== null && hr <= prevHr - 5) {
        flaggedHrStepIds.add(s.id);
        dropDetected = true;
      } else if (workloadIncreased && runningPeakHr > 0 && hr <= runningPeakHr - 8) {
        flaggedHrStepIds.add(s.id);
        dropDetected = true;
      }
    }

    // Check physiologically implausible low HR at high metabolic output (>= 78% VO2max or RQ >= 1.02)
    const stepVo2 = s.metrics?.vo2Lmin;
    const stepRq = s.metrics?.rq;
    const highMetabolicLoad =
      (vo2MaxLmin && typeof stepVo2 === "number" && stepVo2 >= vo2MaxLmin * 0.78 && stepVo2 >= 2.2) ||
      (typeof stepRq === "number" && stepRq >= 1.02 && typeof stepVo2 === "number" && stepVo2 >= 2.0);
    if (highMetabolicLoad && theoMaxHr > 140 && hr < theoMaxHr * 0.75) {
      flaggedHrStepIds.add(s.id);
      lowAtHighVo2Detected = true;
    }

    if (!flaggedHrStepIds.has(s.id) && hr > runningPeakHr) {
      runningPeakHr = hr;
      runningPeakStepName = s.name || `Trin ${i + 1}`;
    }
  }

  // Check if Max-row HR or overall Max HR on a max test is obviously broken
  let flagMaxHr = false;
  const highMaxEffortEvidence =
    (typeof peakRq === "number" && peakRq >= 1.04) ||
    (typeof peakLactate === "number" && peakLactate >= 6.5) ||
    (typeof kondital === "number" && kondital >= 42);

  if (isMaxTest && maxDataHr !== null && peakStepHr !== null && maxDataHr <= peakStepHr - 8) {
    flagMaxHr = true;
  }
  if (isMaxTest && highMaxEffortEvidence && measMaxHr !== null && theoMaxHr > 150 && measMaxHr < theoMaxHr - 20) {
    flagMaxHr = true;
  }
  // Also check if all step HRs are missing on a test that has VO2 steps and no measuredMaxHr
  const stepsWithVo2 = steps.filter((s) => typeof s.metrics?.vo2Lmin === "number" && s.metrics.vo2Lmin > 0);
  const stepsWithHr = steps.filter((s) => toFiniteNum(s.hr) !== null && toFiniteNum(s.hr) > 0);
  const completelyMissingHr = stepsWithVo2.length >= 3 && stepsWithHr.length === 0;

  if (dropDetected) {
    const badNames = steps.filter((s) => flaggedHrStepIds.has(s.id)).map((s) => `${s.name} (${Math.round(Number(s.hr))} bpm)`);
    hrIssues.push(`Pulsen falder under stigende belastning/VO2 på ${badNames.join(", ")}${runningPeakStepName ? ` efter at have været oppe på ${Math.round(runningPeakHr)} bpm (${runningPeakStepName})` : ""}.`);
  } else if (lowAtHighVo2Detected) {
    const badNames = steps.filter((s) => flaggedHrStepIds.has(s.id)).map((s) => `${s.name} (${Math.round(Number(s.hr))} bpm)`);
    hrIssues.push(`Usandsynligt lav puls ved høj iltoptagelse/RER på ${badNames.join(", ")}.`);
  }
  if (outOfBoundsDetected) {
    hrIssues.push("En eller flere pulsmålinger ligger uden for fysiologisk område (<45 eller >235 bpm).");
  }
  if (flagMaxHr) {
    if (explicitSessionMaxHr === null) {
      const shownBadMax = maxDataHr !== null && peakStepHr !== null && maxDataHr < peakStepHr ? `${Math.round(maxDataHr)} bpm i Max-rækken (top på trin: ${Math.round(peakStepHr)} bpm)` : `${Math.round(measMaxHr || 0)} bpm`;
      hrIssues.push(`Registreret maxpuls (${shownBadMax}) ligger langt under forventet niveau (~${Math.round(theoMaxHr)} bpm) trods høj metabolisk belastning.`);
    } else if (maxDataHr !== null && maxDataHr < explicitSessionMaxHr - 15) {
      // User already entered explicitSessionMaxHr (e.g. 201), but step/maxData row still has sensor dropout
      if (!dropDetected && !lowAtHighVo2Detected) {
        hrIssues.push(`Innocor Max-rækken viser ${Math.round(maxDataHr)} bpm (mens Målt Maxpuls er sat til ${Math.round(explicitSessionMaxHr)} bpm).`);
      }
    }
  }
  if (completelyMissingHr) {
    hrIssues.push("Ingen pulsmålinger er registreret på trinnene (pulsbælte ikke forbundet). Du kan indtaste aflæste pulstal fra ur nedenfor.");
  }

  // Only trigger hrAnomaly if there are unresolved step issues, missing HR, or un-overridden bad maxHr
  const hasUnresolvedMaxHrOnly = flagMaxHr && explicitSessionMaxHr !== null && explicitSessionMaxHr >= theoMaxHr - 18 && flaggedHrStepIds.size === 0;
  const hasHrAnomaly = !hasUnresolvedMaxHrOnly && (flaggedHrStepIds.size > 0 || flagMaxHr || completelyMissingHr);

  const hrAnomaly = {
    hasAnomaly: hasHrAnomaly,
    severity: (dropDetected || lowAtHighVo2Detected || (flagMaxHr && !explicitSessionMaxHr)) ? "error" : "warning",
    flaggedStepIds: Array.from(flaggedHrStepIds),
    flagMaxHr: flagMaxHr && (!explicitSessionMaxHr || explicitSessionMaxHr < theoMaxHr - 18),
    completelyMissingHr,
    title: completelyMissingHr
      ? "Ingen pulsmålinger på trinnene"
      : "Åbenlys fejl i pulsmåling ift. protokollen (muligt udfald på pulsbælte)",
    summary: hrIssues.join(" ")
  };

  // ----------------------------------------------------------------------------
  // 2. INTELLIGENT RQ (RER) CHECK — ONLY FLAGS GENUINE MEASUREMENT / CALIBRATION ERRORS
  // ----------------------------------------------------------------------------
  let rqAnomaly = { hasAnomaly: false, severity: "warning", flaggedStepIds: [], title: "", summary: "" };
  {
    const rqSteps = !isPureMaxTest
      ? steps.filter((s) => !s.isIncomplete && typeof s.metrics?.rq === "number" && s.metrics.rq > 0.4)
      : [];
    const rqFlaggedIds = new Set();
    const submaxMsgs = [];
    const maxMsgs = [];
    let rqSeverity = "warning";

    // A) SUBMAX RQ CHECKS — only flag clear sensor/calibration errors or mask leaks
    if (rqSteps.length >= 2) {
      const firstRq = rqSteps[0].metrics.rq;
      const lastRq = rqSteps[rqSteps.length - 1].metrics.rq;
      const allAboveOne = rqSteps.every((s) => s.metrics.rq >= 1.00);
      const totalRise = lastRq - firstRq;

      // A1) RQ >= 1.00 throughout the entire submax test (or already >= 1.00 on step 1)
      if (allAboveOne) {
        rqSeverity = "error";
        rqSteps.forEach((s) => rqFlaggedIds.add(s.id));
        submaxMsgs.push(
          `Submax: R-værdien ligger ≥ 1,00 på samtlige ${rqSteps.length} submax-trin (${firstRq.toFixed(2)} → ${lastRq.toFixed(2)}). Det tyder på gas-/CO2-kalibreringsfejl på udstyret eller at startbelastningen er sat alt for højt.`
        );
      } else if (firstRq >= 1.00) {
        rqSeverity = "error";
        rqFlaggedIds.add(rqSteps[0].id);
        submaxMsgs.push(
          `Submax: Allerede første trin (${rqSteps[0].name}) har RQ ${firstRq.toFixed(2)} (≥ 1,00). Tyder på for høj startbelastning, hyperventilering i masken eller kalibreringsfejl.`
        );
      }

      // A2) Strictly flat or falling RQ across >= 3 submax steps (totalRise <= 0.00)
      if (rqSteps.length >= 3 && !allAboveOne) {
        if (totalRise <= 0.00) {
          rqSeverity = "error";
          submaxMsgs.push(
            `Submax: RQ stiger slet ikke eller falder gennem submax-trinnene (${firstRq.toFixed(2)} → ${lastRq.toFixed(2)}, Δ ${totalRise >= 0 ? "+" : ""}${totalRise.toFixed(2)}). Tyder på gassensor-/kalibreringsfejl eller maskelækage.`
          );
        }

        // Check genuine unexpected drops in RQ (>= 0.05) on the upper half of submax steps
        const startCheckIdx = Math.max(1, Math.floor(rqSteps.length / 2));
        const dropSteps = [];
        for (let i = startCheckIdx; i < rqSteps.length; i++) {
          const prevRq = rqSteps[i - 1].metrics.rq;
          const curRq = rqSteps[i].metrics.rq;
          if (curRq <= prevRq - 0.05) {
            rqFlaggedIds.add(rqSteps[i].id);
            dropSteps.push(`${rqSteps[i].name} (RQ ${curRq.toFixed(2)})`);
          }
        }
        if (dropSteps.length > 0) {
          rqSeverity = "error";
          submaxMsgs.push(
            `Submax: RQ falder markant på højere belastning (${dropSteps.join(", ")}). Tjek om tidsintervallet rammer en pause eller om masken lækkede.`
          );
        }
      }
    }

    // B) MAX-TEST PEAK RQ CHECK — only flag clearly too-low peak RQ (borderline 1.00–1.04 is handled in Taylor criteria)
    if (isMaxTest && typeof peakRq === "number" && peakRq > 0) {
      if (isMaxStepTest) {
        if (peakRq < 1.00) {
          rqSeverity = "error";
          maxMsgs.push(`Max-del: Højeste R-værdi (RQ) når kun ${peakRq.toFixed(2)} på submax→max trappetesten (bør nå over 1,00). Tyder på utæt maske, CO2-kalibreringsfejl eller stop før udtrætning.`);
        }
      } else {
        if (peakRq < 1.05) {
          rqSeverity = "error";
          maxMsgs.push(`Max-del: Højeste R-værdi (RQ) når kun ${peakRq.toFixed(2)} på maxtesten (forventet ≥ 1,10). Tyder på utæt maske, CO2-kalibreringsfejl eller stop før udtrætning.`);
        }
      }
    }

    const allRqMsgs = [...submaxMsgs, ...maxMsgs];
    if (allRqMsgs.length > 0) {
      let rqTitle = "RQ (R-værdi) udvikler sig ikke som forventet";
      if (submaxMsgs.length > 0 && maxMsgs.length > 0) {
        rqTitle = "RQ-anomali på både submax- og max-delen";
      } else if (submaxMsgs.length > 0) {
        rqTitle = "Submax RQ-anomali — tyder på kalibreringsfejl eller for høj startbelastning";
      } else {
        rqTitle = "Max-test RQ (R-værdi) når ikke forventet max-niveau";
      }
      rqAnomaly = {
        hasAnomaly: true,
        severity: rqSeverity,
        flaggedStepIds: Array.from(rqFlaggedIds),
        title: rqTitle,
        summary: allRqMsgs.join(" ")
      };
    }
  }

  // ----------------------------------------------------------------------------
  // 3. SUBMAX / STEP-TEST LACTATE BASELINE NOTICE (when lactate curve is substantial!)
  // ----------------------------------------------------------------------------
  let lactateBaselineNotice = null;
  if (!isPureMaxTest) {
    const lacPts = steps
      .filter((s) => toFiniteNum(s.intensity) !== null && toFiniteNum(s.lactate) !== null)
      .map((s) => ({ id: s.id, name: s.name, x: toFiniteNum(s.intensity), lac: toFiniteNum(s.lactate) }))
      .sort((a, b) => a.x - b.x);

    if (lacPts.length >= 3) {
      const lacs = lacPts.map((p) => p.lac);
      const minLac = Math.min(...lacs);
      const maxLac = Math.max(...lacs);
      const totalSpan = maxLac - minLac;

      // Only evaluate when the lactate curve itself is substantial ("når laktatkurven er betydelig")
      const isSubstantialCurve = totalSpan >= 0.85 || maxLac >= 2.7;
      if (isSubstantialCurve) {
        const l0 = lacPts[0].lac;
        const l1 = lacPts[1].lac;
        const d01 = +(l1 - l0).toFixed(2);

        // Flat baseline is confirmed IF:
        // (a) curve forms a genuine flat initial shelf (-0.15 < d01 <= 0.35 at normal baseline l0 <= 2.4, OR tight shelf d01 <= 0.30 up to l0 <= 2.9 — e.g. 2.6 -> 2.8 mM — OR very flat d01 <= 0.25 up to l0 <= 3.1 when followed by a large >= 3.0 mM exponential span), OR
        // (b) moderate initial dip down to a realistic aerobic baseline (d01 <= -0.15, drop <= 1.2 mM, minLac <= 2.9 mM)
        const rawInitialDip = d01 <= -0.15 && minLac < maxLac - 0.5;
        const initialDropMag = +(l0 - l1).toFixed(2);
        const hasCleanInitialDip = rawInitialDip && initialDropMag <= 1.2 && minLac <= 2.9;
        const hasElevatedInitialDrop = rawInitialDip && !hasCleanInitialDip;
        const hasFlatStart =
          d01 > -0.15 &&
          ((d01 <= 0.40 && l0 <= 2.2) ||
           (d01 <= 0.30 && l0 <= 2.9) ||
           (d01 <= 0.25 && l0 <= 3.1 && totalSpan >= 3.0));

        if (!hasFlatStart && !hasCleanInitialDip && !hasElevatedInitialDrop) {
          lactateBaselineNotice = {
            status: "missing_flat_start",
            severity: "warn",
            title: "Ingen flad laktatkurve i starten af testen",
            detail:
              d01 > 0.30
                ? `Laktat stiger direkte fra 1. til 2. trin (${l0.toFixed(1)} → ${l1.toFixed(1)} mmol/L, +${d01.toFixed(1)} mM ved ${lacPts[0].x}–${lacPts[1].x} ${unit}) uden et indledende fladt plateau eller fald. Da det sande bundniveau under LT1 sandsynligvis ikke er fanget, kan Bsln-beregninger (+0,5 / +1,5 mM) overestimere tærsklerne — støt dig ekstra til visuel aflæsning og ventilatoriske kurver.`
                : `Laktat starter allerede meget højt på 1. trin (${l0.toFixed(1)} → ${l1.toFixed(1)} mmol/L ved ${lacPts[0].x} ${unit}) uden at falde ned på et roligt bundniveau først. Startbelastningen har sandsynligvis ligget over LT1, så Bsln-beregninger bør tolkes med forsigtighed.`
          };
        } else if (hasElevatedInitialDrop) {
          lactateBaselineNotice = {
            status: "elevated_initial_drop",
            severity: "warn",
            title: "Høj startlaktat og markant fald fra 1. til 2. trin",
            detail:
              minLac > 2.9
                ? `Laktat starter højt på 1. trin (${l0.toFixed(1)} mmol/L) og falder til ${minLac.toFixed(1)} mmol/L, men bundniveauet ligger stadig højt (${minLac.toFixed(1)} mM). Det peger typisk på for kort eller for hård opvarmning inden testen (eller sved/målefejl i 1. bloddråbe). Overvej længere rolig opvarmning næste gang og støt dig ekstra til visuel aflæsning.`
                : `Laktat falder markant fra 1. til 2. trin (${l0.toFixed(1)} → ${l1.toFixed(1)} mmol/L, bundpunkt ${minLac.toFixed(1)} mM). Et fald på over 1,2 mmol/L skyldes ofte for kort eller for intens opvarmning lige før testen — eller sved i 1. bloddråbe.`
          };
        } else if (hasCleanInitialDip) {
          lactateBaselineNotice = {
            status: "initial_dip_confirmed",
            severity: "info",
            title: "Fladt bundniveau bekræftet via indledende laktatfald",
            detail: `Laktat starter lidt højere på 1. trin (${l0.toFixed(1)} mmol/L) og falder til ${minLac.toFixed(1)} mmol/L, før kurven knækker opad. Dette viser netto-udrensning af opvarmningslaktat og bekræfter, at et reelt bundniveau under LT1 er fanget (Bsln = ${minLac.toFixed(1)} mM).`
          };
        }
      }
    }
  }

  // ----------------------------------------------------------------------------
  // 4. MULTI-SIGNAL EQUIPMENT / CALIBRATION CHECK (ΔVO2/ΔWatt, Aerobic GE% & ACSM Offset)
  // ----------------------------------------------------------------------------
  let calibrationAnomaly = {
    hasAnomaly: false,
    severity: "warning",
    direction: null, // "high_vo2_or_low_watt" | "low_vo2_or_high_watt"
    title: "",
    summary: "",
    metrics: null,
    checklist: []
  };

  const medianOf = (arr) => {
    if (!arr.length) return null;
    const s = [...arr].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  if (!isPureMaxTest && test.modality === "cycling") {
    // Only use clean, completed steps without existing gas anomalies
    const cleanCycSteps = steps.filter(
      (s) =>
        !s.isIncomplete &&
        !s.metrics?.hasGasAnomaly &&
        toFiniteNum(s.intensity) !== null &&
        toFiniteNum(s.intensity) >= 60 &&
        typeof s.metrics?.vo2Lmin === "number" &&
        s.metrics.vo2Lmin > 0.4
    );

    // Prefer pure aerobic steady-state steps (RQ <= 1.03) so slow-component / hyperventilation never skews slope or GE%
    const aeroSteps = cleanCycSteps.filter((s) => typeof s.metrics?.rq !== "number" || s.metrics.rq <= 1.03);
    const regSteps = aeroSteps.length >= 3 ? aeroSteps : (aeroSteps.length >= 2 ? aeroSteps : cleanCycSteps);

    if (regSteps.length >= 2) {
      const watts = regSteps.map((s) => toFiniteNum(s.intensity));
      const wSpan = Math.max(...watts) - Math.min(...watts);

      if (wSpan >= 30) {
        // 1) OLS regression: VO2 (mL/min) vs. Watt -> slope in mL O2/min/W + R²
        const pts = regSteps.map((s) => ({ x: toFiniteNum(s.intensity), y: s.metrics.vo2Lmin * 1000 }));
        const reg = linearRegression(pts);
        const slopeMlPerW = reg ? reg.slope : null;
        const slopeR2 = reg ? reg.r2 : null;

        // 2) Aerobic GE% on relative load (>= 1.8 W/kg or >= 100 W) & RQ <= 1.00
        const minRelW = typeof weightKg === "number" && weightKg > 25 ? weightKg * 1.8 : 100;
        const geStepsRel = cleanCycSteps.filter(
          (s) =>
            toFiniteNum(s.intensity) >= minRelW &&
            (typeof s.metrics?.rq !== "number" || s.metrics.rq <= 1.00) &&
            typeof s.metrics?.economyValue === "number" &&
            Number.isFinite(s.metrics.economyValue)
        );
        const geSteps = geStepsRel.length >= 1
          ? geStepsRel
          : cleanCycSteps.filter(
              (s) =>
                (typeof s.metrics?.rq !== "number" || s.metrics.rq <= 1.00) &&
                typeof s.metrics?.economyValue === "number" &&
                Number.isFinite(s.metrics.economyValue)
            );
        const aeroGePct = geSteps.length >= 1
          ? geSteps.reduce((acc, s) => acc + s.metrics.economyValue, 0) / geSteps.length
          : null;

        // 3) Median % deviation from ACSM cycling equation: VO2 (mL/min) = 10.8 * W + 7 * weightKg
        const refKg = typeof weightKg === "number" && weightKg > 25 ? weightKg : 70;
        const acsmSteps = cleanCycSteps.filter(
          (s) => toFiniteNum(s.intensity) >= 100 && (typeof s.metrics?.rq !== "number" || s.metrics.rq <= 1.03)
        );
        const acsmDevs = acsmSteps.map((s) => {
          const w = toFiniteNum(s.intensity);
          const expectedMl = 10.8 * w + 7.0 * refKg;
          const actualMl = s.metrics.vo2Lmin * 1000;
          return ((actualMl - expectedMl) / expectedMl) * 100;
        });
        const acsmDevPct = acsmDevs.length >= 2 ? medianOf(acsmDevs) : null;

        // Always store clean baseline metrics so Lab QC computes true medians across ALL tests (not just outliers!)
        calibrationAnomaly.metrics = {
          slopeMlPerW: slopeMlPerW !== null ? +slopeMlPerW.toFixed(1) : null,
          slopeR2: slopeR2 !== null ? +slopeR2.toFixed(3) : null,
          aeroGePct: aeroGePct !== null ? +aeroGePct.toFixed(1) : null,
          runEconMlKgKm: null,
          acsmDevPct: acsmDevPct !== null ? +acsmDevPct.toFixed(0) : null,
          stepCount: regSteps.length
        };

        // Score directional signals (requires multi-signal confirmation OR an extreme single value -> zero false positives)
        let highSignals = 0;
        let lowSignals = 0;
        let extremeHigh = false;
        let extremeLow = false;
        const findings = [];

        if (regSteps.length >= 3 && wSpan >= 60 && slopeMlPerW !== null && slopeR2 !== null && slopeR2 >= 0.94) {
          if (slopeMlPerW >= 12.2) {
            highSignals++;
            if (slopeMlPerW >= 13.0) extremeHigh = true;
            findings.push(`ΔVO2/ΔWatt = ${slopeMlPerW.toFixed(1)} mL/W (normalt 9,5–11,5 mL/W · R² ${slopeR2.toFixed(3)})`);
          } else if (slopeMlPerW <= 8.6) {
            lowSignals++;
            if (slopeMlPerW <= 7.8) extremeLow = true;
            findings.push(`ΔVO2/ΔWatt = ${slopeMlPerW.toFixed(1)} mL/W (normalt 9,5–11,5 mL/W · R² ${slopeR2.toFixed(3)})`);
          }
        }

        if (aeroGePct !== null) {
          if (aeroGePct < 18.8) {
            highSignals++;
            if (aeroGePct < 17.8) extremeHigh = true;
            findings.push(`Aerob GE = ${aeroGePct.toFixed(1)}% (typisk 19,5–24,0% over 100 W)`);
          } else if (aeroGePct > 25.5) {
            lowSignals++;
            if (aeroGePct > 27.0) extremeLow = true;
            findings.push(`Aerob GE = ${aeroGePct.toFixed(1)}% (usædvanligt højt >25,5%)`);
          }
        }

        if (acsmDevPct !== null) {
          if (acsmDevPct >= 13.0) {
            highSignals++;
            if (acsmDevPct >= 18.0) extremeHigh = true;
            findings.push(`VO2 ligger ${acsmDevPct >= 0 ? "+" : ""}${acsmDevPct.toFixed(0)}% over forventet ACSM O2-krav`);
          } else if (acsmDevPct <= -13.0) {
            lowSignals++;
            if (acsmDevPct <= -18.0) extremeLow = true;
            findings.push(`VO2 ligger ${acsmDevPct.toFixed(0)}% under forventet ACSM O2-krav`);
          }
        }

        if ((highSignals >= 2 || extremeHigh) && lowSignals === 0) {
          const isErr = highSignals >= 2 || extremeHigh;
          const approxPct = acsmDevPct !== null ? Math.round(Math.abs(acsmDevPct)) : (slopeMlPerW ? Math.round(((slopeMlPerW - 10.8) / 10.8) * 100) : null);
          calibrationAnomaly = {
            hasAnomaly: true,
            severity: isErr ? "error" : "warning",
            direction: "high_vo2_or_low_watt",
            title: "Mistanke om kalibreringsforskydning (høj VO2/Watt & lav GE%)",
            summary: `Flere uafhængige kontrolmål peger på, at enten gasanalysatoren måler for højt på flow/VO2, eller ergometeret viser for lave watt${approxPct ? ` (ca. ${approxPct}% forskydning)` : ""}: ${findings.join(" · ")}.`,
            metrics: {
              slopeMlPerW: slopeMlPerW !== null ? +slopeMlPerW.toFixed(1) : null,
              slopeR2: slopeR2 !== null ? +slopeR2.toFixed(3) : null,
              aeroGePct: aeroGePct !== null ? +aeroGePct.toFixed(1) : null,
              acsmDevPct: acsmDevPct !== null ? +acsmDevPct.toFixed(0) : null,
              stepCount: regSteps.length
            },
            checklist: [
              "Tjek ergometerets watt mod et sæt kendte wattpedaler eller anden wattmåler (2 min @ 200 W).",
              "Udfør 3-liters sprøjtekalibrering (flow/volumen) og O2/CO2-gaskalibrering på gasanalysatoren.",
              "Kontrollér om den rigtige flow-sensor, slangelængde og filteropsætning er valgt i softwaren.",
              "Husk at sammenligning på tværs af to forskellige gasanalysatorer (f.eks. Oxigraf vs. Innocor) kan give et fast niveauskift."
            ]
          };
        } else if ((lowSignals >= 2 || extremeLow) && highSignals === 0) {
          const isErr = lowSignals >= 2 || extremeLow;
          const approxPct = acsmDevPct !== null ? Math.round(Math.abs(acsmDevPct)) : (slopeMlPerW ? Math.round(((10.8 - slopeMlPerW) / 10.8) * 100) : null);
          calibrationAnomaly = {
            hasAnomaly: true,
            severity: isErr ? "error" : "warning",
            direction: "low_vo2_or_high_watt",
            title: "Mistanke om kalibreringsforskydning eller maskelækage (lav VO2/Watt)",
            summary: `Flere uafhængige kontrolmål peger på, at enten gasanalysatoren måler for lavt (f.eks. utæt maske/flow-drift), eller ergometeret viser for høje watt${approxPct ? ` (ca. ${approxPct}% forskydning)` : ""}: ${findings.join(" · ")}.`,
            metrics: {
              slopeMlPerW: slopeMlPerW !== null ? +slopeMlPerW.toFixed(1) : null,
              slopeR2: slopeR2 !== null ? +slopeR2.toFixed(3) : null,
              aeroGePct: aeroGePct !== null ? +aeroGePct.toFixed(1) : null,
              acsmDevPct: acsmDevPct !== null ? +acsmDevPct.toFixed(0) : null,
              stepCount: regSteps.length
            },
            checklist: [
              "Kontrollér masketæthed omkring næse og hage samt sampling-slangen for knæk/utæthed.",
              "Tjek ergometerets watt mod kendte wattpedaler (2 min @ 200 W).",
              "Udfør 3-liters sprøjtekalibrering og O2/CO2-kalibrering på gasanalysatoren."
            ]
          };
        } else if (highSignals === 1 && slopeMlPerW !== null && slopeMlPerW >= 12.2 && slopeR2 >= 0.96) {
          calibrationAnomaly = {
            hasAnomaly: true,
            severity: "warning",
            direction: "high_vo2_or_low_watt",
            title: "Stejl VO2-hældning pr. Watt (tjek udstyrskalibrering)",
            summary: `${findings.join(" · ")}. En stejl hældning over 12,2 mL/W ved høj linearitet tyder ofte på flow-/watt-kalibreringsdrift.`,
            metrics: {
              slopeMlPerW: +slopeMlPerW.toFixed(1),
              slopeR2: +slopeR2.toFixed(3),
              aeroGePct: aeroGePct !== null ? +aeroGePct.toFixed(1) : null,
              acsmDevPct: acsmDevPct !== null ? +acsmDevPct.toFixed(0) : null,
              stepCount: regSteps.length
            },
            checklist: [
              "Tjek ergometerets watt mod kendte wattpedaler ved 200 W.",
              "Tjek 3-liters sprøjtekalibrering og O2-sensor på gasanalysatoren."
            ]
          };
        }
      }
    }
  } else if (!isPureMaxTest && test.modality === "running" && typeof weightKg === "number" && weightKg > 25) {
    // Running Economy & ACSM O2-cost sanity check (flags unusually high/low ml/kg/km or systematic VO2 offset)
    const cleanRunSteps = steps.filter(
      (s) =>
        !s.isIncomplete &&
        !s.metrics?.hasGasAnomaly &&
        toFiniteNum(s.intensity) !== null &&
        toFiniteNum(s.intensity) >= 7.0 &&
        typeof s.metrics?.vo2MlKgMin === "number" &&
        s.metrics.vo2MlKgMin > 15 &&
        (typeof s.metrics?.rq !== "number" || s.metrics.rq <= 1.03)
    );
    const incPct = typeof submaxStepIncline === "number" ? submaxStepIncline : 1;
    const grade = incPct / 100;
    // Extra O2 cost above 1% incline is ~9 ml/kg/km per 1% grade
    const extraGradeAllowance = Math.max(0, incPct - 1.0) * 9.0;
    const highEconWarn = 238 + extraGradeAllowance;
    const highEconErr = 252 + extraGradeAllowance;
    const lowEconWarn = 168;
    const lowEconErr = 158;

    // Prefer aerobic steady-state running economy (>= 7.5 km/t, RQ <= 1.02)
    const aeroEconSteps = cleanRunSteps.filter(
      (s) =>
        toFiniteNum(s.intensity) >= 7.5 &&
        (typeof s.metrics?.rq !== "number" || s.metrics.rq <= 1.02) &&
        typeof s.metrics?.economyValue === "number" &&
        Number.isFinite(s.metrics.economyValue)
    );
    const aeroRunEcon = aeroEconSteps.length >= 2
      ? aeroEconSteps.reduce((acc, s) => acc + s.metrics.economyValue, 0) / aeroEconSteps.length
      : (typeof meanEconomy === "number" && Number.isFinite(meanEconomy) ? meanEconomy : null);

    let medDev = null;
    if (cleanRunSteps.length >= 2) {
      const runDevs = cleanRunSteps.map((s) => {
        const vMmin = (toFiniteNum(s.intensity) * 1000) / 60;
        const expVo2 = 0.2 * vMmin + 0.9 * vMmin * grade + 3.5;
        return ((s.metrics.vo2MlKgMin - expVo2) / expVo2) * 100;
      });
      medDev = medianOf(runDevs);
    }

    // Always store clean baseline metrics so Lab QC computes true medians across ALL tests (not just outliers!)
    calibrationAnomaly.metrics = {
      slopeMlPerW: null,
      slopeR2: null,
      aeroGePct: null,
      runEconMlKgKm: aeroRunEcon !== null ? Math.round(aeroRunEcon) : null,
      acsmDevPct: medDev !== null ? +medDev.toFixed(0) : null,
      stepCount: Math.max(cleanRunSteps.length, aeroEconSteps.length)
    };

    const isNormalRunEcon = aeroRunEcon !== null && aeroRunEcon >= 176 && aeroRunEcon <= 230 + extraGradeAllowance;
    const isHighEcon = aeroRunEcon !== null && aeroRunEcon >= highEconWarn;
    const isLowEcon = aeroRunEcon !== null && aeroRunEcon <= lowEconWarn;
    const isHighAcsm = medDev !== null && (isNormalRunEcon ? medDev >= 24.0 : medDev >= 18.0);
    const isLowAcsm = medDev !== null && (isNormalRunEcon ? medDev <= -24.0 : medDev <= -18.0);

    if (isHighEcon || isHighAcsm || isLowEcon || isLowAcsm) {
      const isHigh = isHighEcon || isHighAcsm;
      const isSevere =
        (aeroRunEcon !== null && (aeroRunEcon >= highEconErr || aeroRunEcon <= lowEconErr)) ||
        (medDev !== null && Math.abs(medDev) >= 23.0) ||
        (isHighEcon && isHighAcsm) ||
        (isLowEcon && isLowAcsm);

      const parts = [];
      if (aeroRunEcon !== null) {
        parts.push(`Løbeøkonomi = ${Math.round(aeroRunEcon)} ml/kg/km (normalt ~185–225 ml/kg/km ved ${incPct.toFixed(1)}% hældning)`);
      }
      if (medDev !== null) {
        parts.push(`VO2 afviger ${medDev > 0 ? "+" : ""}${medDev.toFixed(0)}% ift. ACSM-løbekrav`);
      }

      calibrationAnomaly = {
        hasAnomaly: true,
        severity: isSevere ? "error" : "warning",
        direction: isHigh ? "high_vo2_or_low_watt" : "low_vo2_or_high_watt",
        title: isHigh
          ? "Meget høj løbeøkonomi / VO2 pr. km/t (tjek VO2-overvurdering, vægt eller hældning)"
          : "Usædvanligt lavt VO2-krav pr. km/t (tjek maskelækage, vægt eller båndhastighed)",
        summary: `${parts.join(" · ")}. ${
          isHigh
            ? "Hvis gasanalysatoren måler VO2/flow for højt (eller vægten står for lavt), bliver både konditallet overvurderet og løbeøkonomien kunstigt høj (dårlig)."
            : "Et usædvanligt lavt iltkrav skyldes ofte utæt maske, for højt indtastet vægt eller løbebåndskalibrering."
        }`,
        metrics: {
          slopeMlPerW: null,
          slopeR2: null,
          aeroGePct: null,
          runEconMlKgKm: aeroRunEcon !== null ? Math.round(aeroRunEcon) : null,
          acsmDevPct: medDev !== null ? +medDev.toFixed(0) : null,
          stepCount: Math.max(cleanRunSteps.length, aeroEconSteps.length)
        },
        checklist: isHigh
          ? [
              "Tjek om vægten (kg) i testen er tastet for lavt, eller om løbebåndets reelle hældning (%) var højere end angivet.",
              "Tjek 3-liters sprøjtekalibrering (flow/volumen) og O2-gaskalibrering — overvurderet VO2 løfter konditallet og giver kunstigt dårlig løbeøkonomi.",
              "Vurdér om løberen reelt har en meget tung/uøkonomisk løbestil eller løb anspændt med masken på."
            ]
          : [
              "Kontrollér masken for utæthed omkring næse og kinder (lækage trækker både VO2 og ml/kg/km kunstigt ned).",
              "Tjek om vægten (kg) er tastet for højt, eller om løbebåndets hastighed viser mere end båndet reelt kører.",
              "Udfør 3-liters sprøjtekalibrering og O2/CO2-kalibrering på gasanalysatoren."
            ]
      };
    }
  }

  return {
    hasAnyAlert: hrAnomaly.hasAnomaly || rqAnomaly.hasAnomaly || calibrationAnomaly.hasAnomaly,
    hrAnomaly,
    rqAnomaly,
    calibrationAnomaly,
    lactateBaselineNotice
  };
}
