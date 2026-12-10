// js/srm-parser.js — SRM Ergometer (.txt & fritekst) parser til både separate filer (0,5s/1s) OG samlede hel-sessions filer (f.eks. 10s med opvarmning + submax + 5m All-Out + Peak sprints i samme fil!)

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

export function fmtSrmSecMmSs(sec, showTenths = false) {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) return "00:00";
  if (showTenths && Math.abs(sec - Math.round(sec)) >= 0.05) {
    const m = Math.floor(sec / 60);
    const rem = sec - m * 60;
    const sWhole = Math.floor(rem);
    const tenths = Math.round((rem - sWhole) * 10);
    return `${String(m).padStart(2, "0")}:${String(sWhole).padStart(2, "0")}.${tenths}`;
  }
  const tot = Math.round(sec);
  const m = Math.floor(tot / 60);
  const s = tot % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// Firestore-safe compact 1D string array (`rowsEncoded: ["sec|watt|hr|cad|speed", ...]`)
// Avoids Firestore's "Nested arrays are not supported" error while keeping 1 hour of SRM data under ~7 KB!
export function encodeSrmTupleString(sec, watt, hr, cad, speed) {
  const s = +(Number(sec) || 0).toFixed(2);
  const w = Math.round(Number(watt) || 0);
  const h = typeof hr === "number" && hr >= 30 ? Math.round(hr) : 0;
  const c = typeof cad === "number" && cad >= 0 ? Math.round(cad) : 0;
  const v = typeof speed === "number" && speed >= 0 ? +Number(speed).toFixed(1) : 0;
  return `${s}|${w}|${h}|${c}|${v}`;
}

export function decodeSrmTupleEntry(entry) {
  if (Array.isArray(entry)) {
    return [
      Number(entry[0]) || 0,
      Number(entry[1]) || 0,
      Number(entry[2]) || 0,
      Number(entry[3]) || 0,
      Number(entry[4]) || 0
    ];
  }
  if (typeof entry === "string") {
    const p = entry.split("|");
    return [
      Number(p[0]) || 0,
      Number(p[1]) || 0,
      Number(p[2]) || 0,
      Number(p[3]) || 0,
      Number(p[4]) || 0
    ];
  }
  return [0, 0, 0, 0, 0];
}

export function getSrmRawCount(rawPack) {
  if (!rawPack || typeof rawPack !== "object") return 0;
  if (Array.isArray(rawPack.rowsEncoded)) return rawPack.rowsEncoded.length;
  if (Array.isArray(rawPack.tuples)) return rawPack.tuples.length;
  return 0;
}

export function normalizeSrmRawPackNoNestedArrays(rawPack) {
  if (!rawPack || typeof rawPack !== "object") return null;
  if (Array.isArray(rawPack.rowsEncoded)) {
    if ("tuples" in rawPack) {
      const clean = { ...rawPack };
      delete clean.tuples;
      return clean;
    }
    return rawPack;
  }
  if (Array.isArray(rawPack.tuples)) {
    const clean = {
      ...rawPack,
      rowsEncoded: rawPack.tuples.map((t) =>
        Array.isArray(t) ? encodeSrmTupleString(t[0], t[1], t[2], t[3], t[4]) : String(t || "")
      )
    };
    delete clean.tuples;
    return clean;
  }
  return rawPack;
}

export function packCompactSrmRaw(parsed, maxRows = 1500) {
  if (!parsed?.rows?.length) return null;
  const srcRows = parsed.rows;
  let chosen = srcRows;

  if (srcRows.length > maxRows && maxRows > 60) {
    const stride = Math.ceil(srcRows.length / maxRows);
    const picked = [];
    for (let i = 0; i < srcRows.length; i += stride) {
      const chunk = srcRows.slice(i, i + stride);
      let best = chunk[0];
      for (let k = 1; k < chunk.length; k++) {
        if ((chunk[k].watt || 0) > (best.watt || 0)) best = chunk[k];
      }
      picked.push(best);
    }
    chosen = picked;
  }

  return {
    fileName: parsed.fileName || "SRM-data.txt",
    recordedDate: parsed.recordedDate || "",
    note: parsed.note || "",
    dt: parsed.sampleIntervalSec || 0.5,
    origCount: srcRows.length,
    totalDurationSec: parsed.totalDurationSec || +(srcRows.length * (parsed.sampleIntervalSec || 0.5)).toFixed(1),
    detectedKind: parsed.detectedKind || "allout",
    hasHrColumn: srcRows.some((r) => typeof r.hr === "number" && r.hr > 30),
    rowsEncoded: chosen.map((r) => encodeSrmTupleString(r.sec, r.watt, r.hr, r.cad, r.speed))
  };
}

export function unpackSrmRawRows(rawPack) {
  if (!rawPack || typeof rawPack !== "object") return [];
  const list = Array.isArray(rawPack.rowsEncoded)
    ? rawPack.rowsEncoded
    : (Array.isArray(rawPack.tuples) ? rawPack.tuples : []);
  if (!list.length) return [];
  const showTenths = (Number(rawPack.dt) || 1) < 1;
  return list.map((entry, i) => {
    const t = decodeSrmTupleEntry(entry);
    return {
      seq: i + 1,
      sec: t[0],
      timeStr: fmtSrmSecMmSs(t[0], showTenths),
      watt: t[1],
      hr: t[2] >= 30 ? t[2] : null,
      cad: t[3] > 0 ? t[3] : 0,
      speed: t[4]
    };
  });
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
      if (candDt && candDt > 0.05 && candDt <= 30) headerDt = candDt;
      if (l3Parts.length >= 3) {
        note = l3Parts.slice(2).join(" ").replace(/^[\d.,]+\s*km\s*/i, "").trim();
      }
    }
  } else if (l1Parts.length >= 2 && !lines[0].includes(":")) {
    const cDt = parseNum(l1Parts[1]);
    if (cDt && cDt >= 0.1 && cDt <= 30 && /km/i.test(lines[0])) {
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

  if (rows.length < 4) {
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
      if (d > 0.05 && d <= 30) diffs.push(d);
    }
    if (diffs.length) {
      diffs.sort((a, b) => a - b);
      dt = diffs[Math.floor(diffs.length / 2)];
    } else {
      dt = 0.5;
    }
  }

  // Clean isolated 1-2 sample HR telemetry spikes (> 14 bpm jump above immediate neighbors)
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
  const totalDurSec = rows.length * dt;

  // Best 300s (5-min) rolling mean across the entire file
  const win300 = Math.max(3, Math.min(rows.length, Math.round(300 / dt)));
  let best300Mean = 0;
  let best300Start = 0;
  for (let i = 0; i <= rows.length - win300; i++) {
    let s = 0;
    for (let k = 0; k < win300; k++) s += watts[i + k];
    if (s / win300 > best300Mean) {
      best300Mean = s / win300;
      best300Start = i;
    }
  }

  // Detect whether this is a full COMBINED session recording (e.g. 40–70 min with Warmup + Submax + Pause + 5-min All-Out + Peak Sprints in one file!)
  const isLongMultiPhaseSession = totalDurSec >= 720; // >= 12 minutes
  const hasStrong5MinBlock = totalDurSec >= 140 && best300Mean >= 85;
  const hasHigherSprintSpikesOutside5Min = watts.some(
    (w, idx) => (idx < best300Start - Math.round(20 / dt) || idx > best300Start + win300 + Math.round(15 / dt)) &&
      w >= Math.max(180, best300Mean * 1.38)
  );

  let detectedKind = "peak";
  if (isLongMultiPhaseSession && hasStrong5MinBlock && hasHigherSprintSpikesOutside5Min) {
    detectedKind = "combined";
  } else if (isLongMultiPhaseSession && hasStrong5MinBlock) {
    detectedKind = "allout";
  } else {
    const highSamples = watts.filter((w) => w >= Math.max(110, peakWatt * 0.35)).length;
    const highDutyRatio = highSamples / rows.length;
    detectedKind = (highDutyRatio >= 0.55 && totalDurSec >= 140 && peakWatt < meanAllWatt * 2.3) ? "allout" : "peak";
  }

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
    best300Mean: +best300Mean.toFixed(1),
    best300Start,
    cleanMaxHr,
    peakWatt: Math.round(peakWatt),
    rows
  };
}

export async function parseSrmFile(file) {
  // Decode UTF-8 strictly first; if file contains Windows-1252 bytes (such as `21°C` in classic SRM software!), fall back cleanly to windows-1252!
  const buf = await file.arrayBuffer();
  let text = "";
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    text = new TextDecoder("windows-1252").decode(buf);
  }
  return parseSrmText(text, file?.name || "SRM-fil.txt");
}

// Compute highest Peak (single sample) AND highest contiguous rolling window average matching `durationSec`!
export function computeBestRollingSprintWindow(wattsArr, cadsArr, dt = 0.5, durationSec = 6) {
  if (!Array.isArray(wattsArr) || !wattsArr.length) return null;
  const safeDt = Number(dt) > 0 ? Number(dt) : 0.5;
  const targetSec = Math.max(1, Number(durationSec) || 6);
  // Note: when dt = 10s and targetSec = 6s, Math.max(1, Math.round(6 / 10)) = 1 sample (the 10s bin containing the sprint)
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

// Analyze SRM recording for 5-min All-Out — works seamlessly on BOTH a standalone 5-min file AND a 60-minute whole-session file!
export function analyzeSrmAllOut(parsed) {
  if (!parsed?.ok || !parsed.rows?.length) return null;
  const rows = parsed.rows;
  const dt = parsed.sampleIntervalSec || 0.5;
  const target300Samples = Math.max(5, Math.round(300 / dt));

  let firstActiveIdx = 0;
  let lastActiveIdx = rows.length - 1;

  if (rows.length > target300Samples + Math.max(3, Math.round(25 / dt))) {
    // Whole-session / extended recording (e.g. `_050626.txt` with Warmup + Submax + Pause + 5m All-Out + Peak Sprints!):
    // Exclude isolated short sprint spikes (< 40s) from skewing the 5-minute window search by finding the highest sustained 5-minute block where >= 80% of samples are active aerobic work (>= 55% of block mean)!
    let bestSustainedScore = -1;
    let bestStart = 0;

    for (let i = 0; i <= rows.length - target300Samples; i++) {
      let sumW = 0;
      for (let k = 0; k < target300Samples; k++) sumW += rows[i + k].watt;
      const meanW = sumW / target300Samples;
      if (meanW < 70) continue;

      let activeCount = 0;
      const floorW = meanW * 0.55;
      for (let k = 0; k < target300Samples; k++) {
        if (rows[i + k].watt >= floorW) activeCount++;
      }
      const consistency = activeCount / target300Samples;
      // Reject blocks that are mostly rest + 1 short 560W sprint! Require >= 82% active samples in the 5-min block.
      if (consistency < 0.82) continue;

      // Prefer post-pause 5-min All-Out block when power is highest
      const score = meanW * (0.85 + 0.15 * consistency);
      if (score > bestSustainedScore) {
        bestSustainedScore = score;
        bestStart = i;
      }
    }

    if (bestSustainedScore < 0) {
      // Fallback to raw best 300s block
      bestStart = parsed.best300Start || 0;
    }
    firstActiveIdx = bestStart;
    lastActiveIdx = Math.min(rows.length - 1, bestStart + target300Samples - 1);
  } else {
    // Standalone ~5-min All-Out file: trim leading/trailing 0-watt / rest samples
    const win30 = Math.max(2, Math.min(rows.length, Math.round(30 / dt)));
    let best30Mean = 0;
    for (let i = 0; i <= rows.length - win30; i++) {
      let s = 0;
      for (let k = 0; k < win30; k++) s += rows[i + k].watt;
      if (s / win30 > best30Mean) best30Mean = s / win30;
    }
    const activeCutoff = Math.max(70, best30Mean * 0.35);
    while (firstActiveIdx < rows.length - 4 && rows[firstActiveIdx].watt < activeCutoff) firstActiveIdx++;
    while (lastActiveIdx > firstActiveIdx + 4 && rows[lastActiveIdx].watt < activeCutoff) lastActiveIdx--;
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
  const maxHr = actHrs.length ? Math.round(Math.max(...actHrs)) : (parsed.cleanMaxHr || null);
  const avgHr = actHrs.length ? Math.round(actHrs.reduce((a, b) => a + b, 0) / actHrs.length) : null;

  // Build 5 clean 1-minute splits (`Min 0–1` .. `Min 4–5`) evenly across `activeRows`!
  const numMins = Math.max(1, Math.min(5, Math.round(activeDurSec / 60) || 5));
  const minuteSplits = [];
  for (let m = 0; m < numMins; m++) {
    const s0 = Math.round((m * activeRows.length) / numMins);
    const s1 = m === numMins - 1 ? activeRows.length : Math.round(((m + 1) * activeRows.length) / numMins);
    const mRows = activeRows.slice(s0, Math.max(s0 + 1, s1));
    if (!mRows.length) continue;

    const mMeanW = mRows.reduce((a, r) => a + r.watt, 0) / mRows.length;
    const mPeakW = Math.round(Math.max(...mRows.map((r) => r.watt)));
    const mCads = mRows.map((r) => r.cad).filter((c) => c !== null && c > 15);
    const mHrs = mRows.map((r) => r.hr).filter((h) => h !== null && h >= 40);
    minuteSplits.push({
      minIndex: m + 1,
      label: `Min ${m}–${m + 1}`,
      startTimeStr: fmtSrmSecMmSs(mRows[0].sec),
      endTimeStr: fmtSrmSecMmSs(mRows[mRows.length - 1].sec),
      avgWatt: Math.round(mMeanW),
      peakWatt: mPeakW,
      avgCadence: mCads.length ? Math.round(mCads.reduce((a, b) => a + b, 0) / mCads.length) : null,
      maxCadence: mCads.length ? Math.round(Math.max(...mCads)) : null,
      avgHr: mHrs.length ? Math.round(mHrs.reduce((a, b) => a + b, 0) / mHrs.length) : null,
      maxHr: mHrs.length ? Math.round(Math.max(...mHrs)) : null
    });
  }

  // Downsample active 5-min window to ~60 points for compact pacing sparkline
  const bucketSamples = Math.max(1, Math.round(activeRows.length / 60));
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
    startTimeStr: fmtSrmSecMmSs(activeRows[0].sec),
    endTimeStr: fmtSrmSecMmSs(activeRows[activeRows.length - 1].sec),
    fromSeq: activeRows[0].seq,
    toSeq: activeRows[activeRows.length - 1].seq,
    isFromCombinedFile: parsed.detectedKind === "combined" || parsed.totalDurationSec >= 720,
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

// Analyze SRM recording for Peak Power / Explosive Sprints — handles BOTH 0.5s sprint files AND 10s whole-session files!
export function analyzeSrmPeakSprints(parsed, targetDurationsSec = [6, 6]) {
  if (!parsed?.ok || !parsed.rows?.length) return null;
  const rows = parsed.rows;
  const dt = parsed.sampleIntervalSec || 0.5;
  const globalPeak = Math.max(...rows.map((r) => r.watt));
  if (globalPeak < 80) return null;

  const isLongSession = (rows.length * dt) >= 720;
  const ref5MinMean = parsed.best300Mean || 0;

  // Critical fix for coarse sampling (e.g. dt = 10s in `_050626.txt`):
  // At 10s sampling, a 6-second sprint is 1 sample (`562 W`), whereas at 0.5s sampling it's >= 3 samples!
  const minSprintSamples = dt >= 2.0 ? 1 : Math.max(2, Math.round(1.5 / dt));
  const bridgeSamples = dt >= 5.0 ? 0 : Math.max(1, Math.round(1.0 / dt));

  const entryThresh = isLongSession && ref5MinMean > 80
    ? Math.max(130, ref5MinMean * 1.25, globalPeak * 0.35)
    : Math.max(100, Math.min(180, globalPeak * 0.20));

  const minBurstPeak = isLongSession && ref5MinMean > 80
    ? Math.max(160, ref5MinMean * 1.35, globalPeak * 0.45)
    : Math.max(150, globalPeak * 0.45);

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
      const burstDurSec = slice.length * dt;
      // Ignore long aerobic intervals (> 65s) in combined files unless they contain a true sprint spike above the All-Out level
      const isAerobicBlock = isLongSession && burstDurSec > 65 && bPeak < Math.max(ref5MinMean * 1.45, globalPeak * 0.75);
      if (slice.length >= minSprintSamples && bPeak >= minBurstPeak && !isAerobicBlock) {
        rawBursts.push({ startIdx: i, endIdx: j, slice, peakWatt: bPeak });
      }
      i = j + 1;
    } else {
      i++;
    }
  }

  if (!rawBursts.length && !isLongSession) {
    rawBursts.push({ startIdx: 0, endIdx: rows.length - 1, slice: rows, peakWatt: globalPeak });
  }
  if (!rawBursts.length) return null;

  const chosen = [...rawBursts]
    .sort((a, b) => b.peakWatt - a.peakWatt)
    .slice(0, 2)
    .sort((a, b) => a.startIdx - b.startIdx);

  const sprints = chosen.map((b, idx) => {
    let sl = b.slice;
    const maxBurstSamples = Math.max(3, Math.round(30 / dt));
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
      startTimeStr: fmtSrmSecMmSs(sl[0].sec),
      endTimeStr: fmtSrmSecMmSs(sl[sl.length - 1].sec),
      burstDurationSec: +(sl.length * dt).toFixed(1),
      durationSec: durTarget,
      maxWatt: winStats.peakWatt,
      avgWatt: winStats.avgWatt,
      maxRpm: winStats.maxRpm,
      avgRpm: winStats.avgRpm,
      isCoarseSample: dt >= 5,
      srmBurst: {
        dt,
        startTime: fmtSrmSecMmSs(sl[0].sec),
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
      isFromCombinedFile: isLongSession,
      maxHr: parsed.cleanMaxHr || null
    },
    sprints
  };
}

// Analyze optional Submax steps inside a whole-session SRM recording (e.g. 4 × 5 min steps before the first rest pause)
export function extractSrmSubmaxStepsFromCombined(parsed, targetSteps = [], allOutSummary = null) {
  if (!parsed?.ok || !parsed.rows?.length || !Array.isArray(targetSteps) || !targetSteps.length) return [];
  const rows = parsed.rows;
  const dt = parsed.sampleIntervalSec || 10;
  // Submax precedes the 5-min All-Out pause
  const cutoffSeq = allOutSummary?.fromSeq ? allOutSummary.fromSeq - Math.max(2, Math.round(60 / dt)) : rows.length;
  const preRows = rows.filter((r) => r.seq < cutoffSeq);
  if (preRows.length < 10) return [];

  // Match by step endTime if entered on test.steps!
  const matched = [];
  for (let idx = 0; idx < targetSteps.length; idx++) {
    const st = targetSteps[idx];
    const m = String(st?.endTime || "").trim().match(/^(\d{1,3})[:.](\d{2})$/);
    if (!m) continue;
    const endSec = Number(m[1]) * 60 + Number(m[2]);
    const winRows = preRows.filter((r) => r.sec >= endSec - 60 && r.sec <= endSec + 5 && r.watt >= 45);
    if (winRows.length >= 2) {
      const wAvg = Math.round(winRows.reduce((a, r) => a + r.watt, 0) / winRows.length);
      const cVals = winRows.map((r) => r.cad).filter((c) => c !== null && c > 20);
      matched.push({
        stepIdx: idx,
        avgWatt: wAvg,
        avgCadence: cVals.length ? Math.round(cVals.reduce((a, b) => a + b, 0) / cVals.length) : null
      });
    }
  }
  return matched;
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
