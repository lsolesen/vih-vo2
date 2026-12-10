// js/srm-parser.js — SRM Ergometer (.txt & fritekst) parser og ultra-kompakt watt/kadence/puls-analyse til 5-min All-Out & Peak Power

function parseNum(val) {
  if (val === null || val === undefined || val === "") return null;
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  const s = String(val).trim().replace(",", ".");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseSrmTimeSec(tStr) {
  if (!tStr) return null;
  const s = String(tStr).trim().replace(",", ".");
  const m3 = s.match(/^(\d{1,2}):(\d{2}):(\d{2}(?:\.\d+)?)$/);
  if (m3) {
    return Number(m3[1]) * 3600 + Number(m3[2]) * 60 + Number(m3[3]);
  }
  const m2 = s.match(/^(\d{1,3}):(\d{2}(?:\.\d+)?)$/);
  if (m2) {
    return Number(m2[1]) * 60 + Number(m2[2]);
  }
  return null;
}

function fmtSecMmSs(sec) {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) return "00:00";
  const tot = Math.round(sec);
  const m = Math.floor(tot / 60);
  const s = tot % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function parseSrmText(rawText, fileName = "SRM-data") {
  const lines = String(rawText || "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 4) {
    return { ok: false, error: "For få linjer i SRM-data (forventede SRM-rækker med Watt, Puls, Kadence og Tid)." };
  }

  let recordedDate = "";
  let headerDt = null;
  let note = "";

  const l1Parts = lines[0].split(/\s+/);
  const l2Parts = lines[1]?.split(/\s+/) || [];
  const l3Parts = lines[2]?.split(/\s+/) || [];

  if (
    l2Parts.length >= 3 &&
    /^\d{4}$/.test(l2Parts[0]) &&
    /^\d{1,2}$/.test(l2Parts[1]) &&
    /^\d{1,2}$/.test(l2Parts[2]) &&
    !lines[0].includes(":") &&
    !lines[1].includes(":")
  ) {
    const yr = Number(l2Parts[0]);
    const mo = Number(l2Parts[1]);
    const da = Number(l2Parts[2]);
    if (yr >= 1990 && yr <= 2100 && mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
      recordedDate = `${yr}-${String(mo).padStart(2, "0")}-${String(da).padStart(2, "0")}`;
    }
    if (l3Parts.length >= 2) {
      const candDt = parseNum(l3Parts[1]);
      if (candDt && candDt > 0.05 && candDt <= 10) headerDt = candDt;
      if (l3Parts.length >= 3) {
        note = l3Parts.slice(2).join(" ").replace(/^[\d.,]+\s*km\s*/i, "").trim();
      }
    }
  } else if (l1Parts.length >= 2 && !lines[0].includes(":")) {
    const cDt = parseNum(l1Parts[1]);
    if (cDt && cDt >= 0.1 && cDt <= 5 && /km/i.test(lines[0])) {
      headerDt = cDt;
    }
  }

  const rows = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const tokens = line.includes("\t") || line.includes(";")
      ? line.split(/[\t;]+/).map((t) => t.trim()).filter(Boolean)
      : line.split(/\s+/);

    if (tokens.length < 4) continue;

    let timeCol = -1;
    let secVal = null;
    if (tokens.length >= 5) {
      const s4 = parseSrmTimeSec(tokens[4]);
      if (s4 !== null) {
        timeCol = 4;
        secVal = s4;
      }
    }
    if (timeCol === -1) {
      for (let c = 0; c < Math.min(tokens.length, 7); c++) {
        if (tokens[c].includes(":")) {
          const sv = parseSrmTimeSec(tokens[c]);
          if (sv !== null) {
            timeCol = c;
            secVal = sv;
            break;
          }
        }
      }
    }

    if (timeCol === -1 || secVal === null) continue;

    let watt = null, hr = null, cad = null, speed = null;
    if (timeCol >= 4) {
      watt = parseNum(tokens[0]);
      hr = parseNum(tokens[1]);
      cad = parseNum(tokens[2]);
      speed = parseNum(tokens[3]);
    } else if (timeCol === 0 && tokens.length >= 4) {
      watt = parseNum(tokens[1]);
      hr = parseNum(tokens[2]);
      cad = parseNum(tokens[3]);
    }

    if (watt === null || watt < 0 || watt > 3500) continue;

    rows.push({
      seq: rows.length + 1,
      sec: secVal,
      timeStr: tokens[timeCol],
      watt,
      hr: hr !== null && hr >= 30 && hr <= 240 ? hr : null,
      cad: cad !== null && cad >= 0 && cad <= 260 ? cad : null,
      speed: speed !== null && speed >= 0 && speed <= 130 ? speed : null
    });
  }

  if (rows.length < 6) {
    return {
      ok: false,
      error: "Kunne ikke genkende SRM-datarækker. Kontrollér at filen/teksten indeholder SRM-kolonner (Watt, Puls, Kadence, Fart, Tid)."
    };
  }

  let dt = headerDt;
  if (!dt) {
    const diffs = [];
    for (let i = 1; i < Math.min(rows.length, 120); i++) {
      const d = +(rows[i].sec - rows[i - 1].sec).toFixed(3);
      if (d > 0.05 && d <= 10) diffs.push(d);
    }
    if (diffs.length) {
      diffs.sort((a, b) => a - b);
      dt = diffs[Math.floor(diffs.length / 2)];
    } else {
      dt = 0.5;
    }
  }

  // Clean isolated 1-2 sample HR telemetry spikes (> 18 bpm jump above neighbors, e.g. 163 -> 178 -> 158)
  for (let i = 1; i < rows.length - 1; i++) {
    const curHr = rows[i].hr;
    const pHr = rows[i - 1].hr;
    const nHr = rows[Math.min(rows.length - 1, i + 2)]?.hr ?? rows[i + 1].hr;
    if (curHr !== null && pHr !== null && nHr !== null) {
      const neighborMax = Math.max(pHr, nHr);
      if (curHr - neighborMax >= 14) {
        rows[i].hr = Math.round((pHr + nHr) / 2);
        if (i + 1 < rows.length - 1 && rows[i + 1].hr !== null && rows[i + 1].hr - neighborMax >= 14) {
          rows[i + 1].hr = Math.round((pHr + nHr) / 2);
        }
      }
    }
  }

  const watts = rows.map((r) => r.watt);
  const peakWatt = Math.max(...watts);
  const meanAllWatt = watts.reduce((a, b) => a + b, 0) / watts.length;
  const highSamples = watts.filter((w) => w >= Math.max(120, peakWatt * 0.35)).length;
  const highDutyRatio = highSamples / rows.length;
  const totalDurSec = rows.length * dt;
  const detectedKind = (highDutyRatio >= 0.55 && totalDurSec >= 140 && peakWatt < meanAllWatt * 2.3) ? "allout" : "peak";

  const validHrs = rows.map((r) => r.hr).filter((h) => h !== null);
  const cleanMaxHr = validHrs.length ? Math.round(Math.max(...validHrs)) : null;

  return {
    ok: true,
    fileName,
    recordedDate,
    note,
    sampleIntervalSec: dt,
    totalDurationSec: +totalDurSec.toFixed(1),
    detectedKind,
    cleanMaxHr,
    peakWatt: Math.round(peakWatt),
    rows
  };
}

export async function parseSrmFile(file) {
  const text = await file.text();
  return parseSrmText(text, file?.name || "SRM-fil.txt");
}

// Compute highest Peak (single sample, e.g. 0.5s) AND highest contiguous rolling window average matching `durationSec`!
export function computeBestRollingSprintWindow(wattsArr, cadsArr, dt = 0.5, durationSec = 6) {
  if (!Array.isArray(wattsArr) || !wattsArr.length) return null;
  const safeDt = Number(dt) > 0 ? Number(dt) : 0.5;
  const targetSec = Math.max(1, Number(durationSec) || 6);
  const winLen = Math.max(1, Math.min(wattsArr.length, Math.round(targetSec / safeDt)));

  const peakWatt = Math.round(Math.max(...wattsArr));
  const validAllCads = Array.isArray(cadsArr) ? cadsArr.filter((c) => typeof c === "number" && c > 15) : [];
  const maxRpm = validAllCads.length ? Math.round(Math.max(...validAllCads)) : null;

  let bestAvgW = -1;
  let bestStart = 0;
  for (let i = 0; i <= wattsArr.length - winLen; i++) {
    let sumW = 0;
    for (let k = 0; k < winLen; k++) sumW += wattsArr[i + k];
    const meanW = sumW / winLen;
    if (meanW > bestAvgW) {
      bestAvgW = meanW;
      bestStart = i;
    }
  }

  let avgRpm = null;
  if (Array.isArray(cadsArr) && cadsArr.length >= bestStart + winLen) {
    const winCads = cadsArr.slice(bestStart, bestStart + winLen).filter((c) => typeof c === "number" && c > 15);
    if (winCads.length) {
      avgRpm = Math.round(winCads.reduce((a, b) => a + b, 0) / winCads.length);
    }
  }

  return {
    peakWatt,
    avgWatt: bestAvgW >= 0 ? Math.round(bestAvgW) : peakWatt,
    windowSec: +(winLen * safeDt).toFixed(1),
    maxRpm,
    avgRpm
  };
}

// Analyze SRM recording for 5-min All-Out (returns ultra-compact ~900-byte summary + 5 × 1-min splits + 5s sparkline)
export function analyzeSrmAllOut(parsed) {
  if (!parsed?.ok || !parsed.rows?.length) return null;
  const rows = parsed.rows;
  const dt = parsed.sampleIntervalSec || 0.5;

  const win30 = Math.max(2, Math.min(rows.length, Math.round(30 / dt)));
  let best30Mean = 0;
  for (let i = 0; i <= rows.length - win30; i++) {
    let s = 0;
    for (let k = 0; k < win30; k++) s += rows[i + k].watt;
    if (s / win30 > best30Mean) best30Mean = s / win30;
  }

  const activeCutoff = Math.max(70, best30Mean * 0.35);
  let firstActiveIdx = 0;
  while (firstActiveIdx < rows.length - 4 && rows[firstActiveIdx].watt < activeCutoff) firstActiveIdx++;

  let lastActiveIdx = rows.length - 1;
  while (lastActiveIdx > firstActiveIdx + 4 && rows[lastActiveIdx].watt < activeCutoff) lastActiveIdx--;

  const target300Samples = Math.round(300 / dt);
  if (lastActiveIdx - firstActiveIdx + 1 > target300Samples + Math.round(14 / dt)) {
    let bestSum = -1, bestIdx = firstActiveIdx;
    for (let i = firstActiveIdx; i <= lastActiveIdx - target300Samples + 1; i++) {
      let s = 0;
      for (let k = 0; k < target300Samples; k++) s += rows[i + k].watt;
      if (s > bestSum) { bestSum = s; bestIdx = i; }
    }
    firstActiveIdx = bestIdx;
    lastActiveIdx = bestIdx + target300Samples - 1;
  }

  const activeRows = rows.slice(firstActiveIdx, lastActiveIdx + 1);
  if (!activeRows.length) return null;

  const activeDurSec = +(activeRows.length * dt).toFixed(1);
  const meanW = activeRows.reduce((a, r) => a + r.watt, 0) / activeRows.length;
  const peakW = Math.round(Math.max(...activeRows.map((r) => r.watt)));

  const actCads = activeRows.map((r) => r.cad).filter((c) => c !== null && c > 15);
  const avgCadence = actCads.length ? Math.round(actCads.reduce((a, b) => a + b, 0) / actCads.length) : null;
  const maxCadence = actCads.length ? Math.round(Math.max(...actCads)) : null;

  const actHrs = activeRows.map((r) => r.hr).filter((h) => h !== null && h >= 40);
  const maxHr = parsed.cleanMaxHr || (actHrs.length ? Math.round(Math.max(...actHrs)) : null);
  const avgHr = actHrs.length ? Math.round(actHrs.reduce((a, b) => a + b, 0) / actHrs.length) : null;

  const baseSec = rows[firstActiveIdx].sec <= 2.5 ? 0 : rows[firstActiveIdx].sec - dt;
  const numMins = Math.max(1, Math.min(6, Math.round(activeDurSec / 60) || 5));
  const minuteSplits = [];

  for (let m = 0; m < numMins; m++) {
    const t0 = baseSec + m * 60;
    const t1 = m === numMins - 1 ? Infinity : baseSec + (m + 1) * 60 + 0.001;
    const mRows = activeRows.filter((r) => r.sec > t0 + 0.001 && r.sec <= t1);
    if (!mRows.length) continue;
    const mMeanW = mRows.reduce((a, r) => a + r.watt, 0) / mRows.length;
    const mPeakW = Math.round(Math.max(...mRows.map((r) => r.watt)));
    const mCads = mRows.map((r) => r.cad).filter((c) => c !== null && c > 15);
    const mHrs = mRows.map((r) => r.hr).filter((h) => h !== null && h >= 40);
    minuteSplits.push({
      minIndex: m + 1,
      label: `Min ${m}–${m + 1}`,
      avgWatt: Math.round(mMeanW),
      peakWatt: mPeakW,
      avgCadence: mCads.length ? Math.round(mCads.reduce((a, b) => a + b, 0) / mCads.length) : null,
      maxCadence: mCads.length ? Math.round(Math.max(...mCads)) : null,
      avgHr: mHrs.length ? Math.round(mHrs.reduce((a, b) => a + b, 0) / mHrs.length) : null,
      maxHr: mHrs.length ? Math.round(Math.max(...mHrs)) : null
    });
  }

  const bucketSamples = Math.max(1, Math.round(5 / dt));
  const sparkWatts = [];
  for (let i = 0; i < activeRows.length; i += bucketSamples) {
    const chunk = activeRows.slice(i, i + bucketSamples);
    sparkWatts.push(Math.round(chunk.reduce((a, r) => a + r.watt, 0) / chunk.length));
  }

  return {
    fileName: parsed.fileName || "SRM All-Out",
    recordedDate: parsed.recordedDate || "",
    note: parsed.note || "",
    importedAt: new Date().toISOString(),
    sampleIntervalSec: dt,
    sampleCount: activeRows.length,
    durationSec: activeDurSec,
    startTimeStr: fmtSecMmSs(activeRows[0].sec),
    endTimeStr: fmtSecMmSs(activeRows[activeRows.length - 1].sec),
    avgWatt: Math.round(meanW),
    avgWattExact: +meanW.toFixed(1),
    peakWatt: peakW,
    maxHr,
    avgHr,
    avgCadence,
    maxCadence,
    minuteSplits,
    sparkWatts
  };
}

// Analyze SRM recording for Peak Power / Explosive Sprints (returns top 1–2 chronological sprint bursts + ultra-compact burst arrays)
export function analyzeSrmPeakSprints(parsed, targetDurationsSec = [6, 6]) {
  if (!parsed?.ok || !parsed.rows?.length) return null;
  const rows = parsed.rows;
  const dt = parsed.sampleIntervalSec || 0.5;
  const globalPeak = Math.max(...rows.map((r) => r.watt));
  if (globalPeak < 80) return null;

  const entryThresh = Math.max(100, Math.min(180, globalPeak * 0.20));
  const bridgeSamples = Math.max(1, Math.round(1.0 / dt));
  const minSprintSamples = Math.max(2, Math.round(1.5 / dt));

  const rawBursts = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i].watt >= entryThresh) {
      let j = i;
      while (j + 1 < rows.length) {
        let nextHit = -1;
        for (let b = 1; b <= bridgeSamples + 1 && j + b < rows.length; b++) {
          if (rows[j + b].watt >= entryThresh) {
            nextHit = j + b;
            break;
          }
        }
        if (nextHit !== -1) j = nextHit;
        else break;
      }
      const slice = rows.slice(i, j + 1);
      const bPeak = Math.max(...slice.map((r) => r.watt));
      if (slice.length >= minSprintSamples && bPeak >= Math.max(150, globalPeak * 0.45)) {
        rawBursts.push({ startIdx: i, endIdx: j, slice, peakWatt: bPeak });
      }
      i = j + 1;
    } else {
      i++;
    }
  }

  if (!rawBursts.length) {
    rawBursts.push({ startIdx: 0, endIdx: rows.length - 1, slice: rows, peakWatt: globalPeak });
  }

  const chosen = [...rawBursts]
    .sort((a, b) => b.peakWatt - a.peakWatt)
    .slice(0, 2)
    .sort((a, b) => a.startIdx - b.startIdx);

  const sprints = chosen.map((b, idx) => {
    let sl = b.slice;
    const maxBurstSamples = Math.round(30 / dt);
    if (sl.length > maxBurstSamples) {
      let pkRel = 0;
      for (let k = 1; k < sl.length; k++) {
        if (sl[k].watt > sl[pkRel].watt) pkRel = k;
      }
      const half = Math.floor(maxBurstSamples / 2);
      const s0 = Math.max(0, Math.min(sl.length - maxBurstSamples, pkRel - half));
      sl = sl.slice(s0, s0 + maxBurstSamples);
    }

    const watts = sl.map((r) => Math.round(r.watt));
    const cads = sl.map((r) => (r.cad !== null ? Math.round(r.cad) : 0));
    const durTarget = Number(targetDurationsSec?.[idx]) || 6;
    const winStats = computeBestRollingSprintWindow(watts, cads, dt, durTarget);

    return {
      sprintNumber: idx + 1,
      startTimeStr: fmtSecMmSs(sl[0].sec),
      endTimeStr: fmtSecMmSs(sl[sl.length - 1].sec),
      burstDurationSec: +(sl.length * dt).toFixed(1),
      durationSec: durTarget,
      maxWatt: winStats.peakWatt,
      avgWatt: winStats.avgWatt,
      maxRpm: winStats.maxRpm,
      avgRpm: winStats.avgRpm,
      srmBurst: {
        dt,
        startTime: fmtSecMmSs(sl[0].sec),
        watts,
        cads
      }
    };
  });

  return {
    summary: {
      fileName: parsed.fileName || "SRM Peak",
      recordedDate: parsed.recordedDate || "",
      note: parsed.note || "",
      importedAt: new Date().toISOString(),
      sampleIntervalSec: dt,
      totalDurationSec: parsed.totalDurationSec,
      detectedSprintsCount: rawBursts.length,
      maxHr: parsed.cleanMaxHr || null
    },
    sprints
  };
}

export function svgSrmAllOutSparkline(srmSummary, { width = 148, height = 32 } = {}) {
  const pts = srmSummary?.sparkWatts;
  if (!Array.isArray(pts) || pts.length < 3) return "";
  const minW = Math.min(...pts) * 0.9;
  const maxW = Math.max(...pts) * 1.05;
  const span = Math.max(20, maxW - minW);
  const pad = 3;
  const pw = width - pad * 2;
  const ph = height - pad * 2;

  const coords = pts.map((w, i) => {
    const x = pad + (i / (pts.length - 1)) * pw;
    const y = pad + ph - ((w - minW) / span) * ph;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const avgY = srmSummary.avgWatt
    ? (pad + ph - ((srmSummary.avgWatt - minW) / span) * ph).toFixed(1)
    : null;

  return `
    <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" style="display:block;flex:0 0 auto;background:#fff;border:1px solid #fde68a;border-radius:6px;">
      ${avgY !== null ? `<line x1="${pad}" y1="${avgY}" x2="${width - pad}" y2="${avgY}" stroke="#f59e0b" stroke-width="1" stroke-dasharray="2 2" />` : ""}
      <polyline fill="none" stroke="#b45309" stroke-width="1.8" stroke-linejoin="round" points="${coords.join(" ")}" />
    </svg>`;
}
