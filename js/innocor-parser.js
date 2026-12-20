// js/innocor-parser.js — Selvkalibrerende 2D-parser til Google Sheets (Ctrl+V), rå Innocor .xls/.xlsx & CSV + forbedret trin-detektor + tabel-import af gamle tests

export function parseDkFloat(val) {
  if (val === undefined || val === null) return null;
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  let cleaned = String(val).trim().replace(/^"+|"+$/g, "").replace(/\s+/g, "").replace(/%$/, "");
  if (!cleaned || cleaned === "-" || cleaned === "---" || cleaned === "#N/A" || cleaned === "NONE") return null;

  const lastComma = cleaned.lastIndexOf(",");
  const lastDot = cleaned.lastIndexOf(".");
  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    else cleaned = cleaned.replace(/,/g, "");
  } else if (lastComma !== -1) {
    cleaned = cleaned.replace(",", ".");
  }

  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function formatSecondsToHhMmSs(totalSec) {
  const secRound = Math.max(0, Math.round(totalSec));
  const h = Math.floor(secRound / 3600);
  const m = Math.floor((secRound % 3600) / 60);
  const s = secRound % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function normalizeTimeCell(val, allowDotMmSs = false) {
  if (val === undefined || val === null || val === "") return null;

  if (val instanceof Date && !isNaN(val.getTime())) {
    return formatSecondsToHhMmSs(val.getHours() * 3600 + val.getMinutes() * 60 + val.getSeconds());
  }

  if (typeof val === "number" && Number.isFinite(val)) {
    if (val >= 0 && val < 1.5) {
      const totalSec = Math.round(val * 86400);
      if (totalSec >= 0 && totalSec <= 86400) return formatSecondsToHhMmSs(totalSec);
    }
    return null;
  }

  const str = String(val)
    .trim()
    .replace(/^"+|"+$/g, "")
    .replace(/\s*(?:min\.?|mins|sek\.?|sec\.?|s)$/i, "")
    .trim();
  if (!str) return null;

  const m3 = str.match(/^(\d{1,2})[:.](\d{2})[:.](\d{2})(?:[.,]\d+)?$/);
  if (m3) {
    const hh = parseInt(m3[1], 10), mm = parseInt(m3[2], 10), ss = parseInt(m3[3], 10);
    if (mm < 60 && ss < 60) return formatSecondsToHhMmSs(hh * 3600 + mm * 60 + ss);
  }

  const m2 = str.match(/^(\d{1,3}):(\d{2})(?:[.,]\d+)?$/);
  if (m2) {
    const mins = parseInt(m2[1], 10), secs = parseInt(m2[2], 10);
    if (secs < 60) return formatSecondsToHhMmSs(mins * 60 + secs);
  }

  if (allowDotMmSs) {
    const m2Dot = str.match(/^(\d{1,2})\.(\d{2})$/);
    if (m2Dot && parseInt(m2Dot[2], 10) < 60) {
      return formatSecondsToHhMmSs(parseInt(m2Dot[1], 10) * 60 + parseInt(m2Dot[2], 10));
    }
  }

  return null;
}

function normalizeDateValue(val) {
  if (!val && val !== 0) return "";
  if (val instanceof Date && !isNaN(val.getTime())) return val.toISOString().slice(0, 10);
  const numVal = typeof val === "number" ? val : (typeof val === "string" && /^\d{5}(?:[.,]\d+)?$/.test(val.trim()) ? parseDkFloat(val) : null);
  if (numVal !== null && numVal > 15000 && numVal < 65000) {
    const utcDays = Math.floor(numVal - 25569);
    const d = new Date(utcDays * 86400 * 1000);
    if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  const s = String(val).trim().replace(/^"+|"+$/g, "");
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  return s;
}

export function splitDelimitedLine(line, delimiter = ",") {
  if (delimiter === "\t") {
    return line.split("\t").map((c) => c.trim().replace(/^"+|"+$/g, ""));
  }
  const res = [];
  let cur = "", inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQ = !inQ;
    else if (ch === delimiter && !inQ) { res.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  res.push(cur.trim());
  return res;
}

export function detectDelimiter(lines) {
  const checkLines = lines.slice(0, 400).filter((l) => l.trim().length > 0);
  let linesWithTabs = 0, maxTabs = 0, semis = 0, commas = 0, maxCommasPerLine = 0;
  for (const l of checkLines) {
    const t = (l.match(/\t/g) || []).length;
    if (t > 0) linesWithTabs++;
    if (t > maxTabs) maxTabs = t;
    const s = (l.match(/;/g) || []).length;
    semis += s;
    const c = (l.match(/,/g) || []).length;
    commas += c;
    if (c > maxCommasPerLine) maxCommasPerLine = c;
  }
  // ANY tab present in Excel / Google Sheets copy means columns are tab-separated (commas are Danish decimals!)
  if (maxTabs >= 1 || linesWithTabs >= 1) return "\t";
  if (semis > 0 && semis >= checkLines.length - 1) return ";";

  // CRITICAL FIX: A single column of Danish decimal numbers like "2,6", "3,0", "4,5", "13,9"
  // has maxCommasPerLine === 1 and looks like `digits,digits`! NEVER split that on ","!
  const allLookLikeSingleDanishNumber =
    maxCommasPerLine <= 1 &&
    checkLines.every((l) => /^-?\d+(?:[.,]\d+)?$/.test(l.trim().replace(/^"+|"+$/g, "")));
  if (allLookLikeSingleDanishNumber) return "\t";

  return ",";
}

export function timeToSeconds(tStr) {
  if (!tStr) return null;
  const parts = String(tStr).trim().replace(/\./g, ":").split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return null;
}

export function secondsToMmSs(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "";
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

const KNOWN_META_KEYS = new Set([
  "Efternavn", "Fornavn", "Køn", "Alder", "Højde (cm)", "Vægt (kg)", "Født",
  "Test dato", "Test tid", "Test Type", "Test varighed", "HR kilde", "Ergometer",
  "Barometrisk tryk (mmHg)", "Omgivelsestemperatur (°C)", "Omgivelsernes relative luftfugtighed (%)",
  "Flowmåler temperatur (°C)", "Flowmålers relative fugtighed (%)",
  "STPD", "BTPS Insp", "BTPS Eksp", "HR maks",
  "Date", "Time", "Samples", "Signals"
]);

function parseBbbSubjectHeaderLine(lineStr) {
  // Matches e.g. "VIH E24. Jonas, Thomsen, Jonas", "VIH25.William, VIH, William", or "Thomsen, Jonas"
  const s = String(lineStr || "").trim();
  if (!s || s.length > 90 || /\d{1,2}:\d{2}/.test(s) || /^(samples|signals|date|time)\b/i.test(s)) return null;

  let groupTag = "";
  let rest = s;
  const grpMatch = s.match(/^([A-ZÆØÅ]{2,6}(?:\s*[EFV])?\s*\d{2,4})[.:\s-]+(.*)$/i);
  if (grpMatch) {
    groupTag = grpMatch[1].trim();
    rest = grpMatch[2].trim();
  }

  const parts = rest.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3) {
    // e.g. "Jonas, Thomsen, Jonas" -> Efternavn = parts[1], Fornavn = parts[2]
    // If parts[1] is just the school code (e.g. "VIH" in "VIH25.William, VIH, William"), omit fake surname
    const rawLast = /^VIH$/i.test(parts[1]) ? "" : parts[1];
    return { fornavn: parts[2], efternavn: rawLast, groupTag };
  }
  if (parts.length === 2) {
    // e.g. "Thomsen, Jonas" -> Efternavn = parts[0], Fornavn = parts[1]
    return { fornavn: parts[1], efternavn: parts[0], groupTag };
  }
  if (groupTag && rest) {
    return { fornavn: rest, efternavn: "", groupTag };
  }
  return null;
}

// Ensures a single Innocor series has a strictly continuous timeline clock even if two exports (Del 1 + Del 2) were pasted below each other in one sheet with a clock reset (00:21:31 -> 00:00:10)
export function ensureMonotonicInnocorTimeline(innocor) {
  const series = innocor?.series;
  if (!Array.isArray(series) || series.length < 10) return innocor;

  let hasClockReset = false;
  for (let i = 1; i < series.length; i++) {
    const sp = series[i - 1]?.sec;
    const sc = series[i]?.sec;
    if (typeof sp === "number" && typeof sc === "number" && sp >= 180 && sp - sc >= 40) {
      hasClockReset = true;
      break;
    }
  }
  if (!hasClockReset) return innocor;

  let offsetSec = 0;
  let prevRawSec = null;
  let prevEffectiveSec = 0;

  for (let i = 0; i < series.length; i++) {
    const pt = series[i];
    const rawSec = typeof pt.rawSec === "number" ? pt.rawSec : (typeof pt.sec === "number" ? pt.sec : timeToSeconds(pt.rawTime || pt.time));
    if (typeof rawSec !== "number" || !Number.isFinite(rawSec)) continue;

    if (prevRawSec !== null && prevEffectiveSec >= 180 && prevRawSec - rawSec >= 40) {
      offsetSec = Math.ceil((prevEffectiveSec + 50) / 60) * 60;
    }

    if (pt.rawTime === undefined && pt.time) pt.rawTime = pt.time;
    if (pt.rawSec === undefined) pt.rawSec = rawSec;

    const effSec = rawSec + offsetSec;
    pt.sec = effSec;
    pt.mmss = secondsToMmSs(effSec);
    if (offsetSec > 0) {
      pt.time = formatSecondsToHhMmSs(effSec);
    }

    prevRawSec = rawSec;
    prevEffectiveSec = effSec;
  }

  innocor.hadConcatenatedClockReset = true;
  return innocor;
}

export function parseInnocorRows(rows, fileName = "innocor-data", extraMetaRows = []) {
  const metaMap = {};
  let bbbSubject = null;
  let isLegacyBbbFormat = false;

  const scanRowForMeta = (r, rowIdx = 99) => {
    if (!Array.isArray(r)) return;
    const nonEmpty = r.map((x) => String(x ?? "").trim().replace(/^"+|"+$/g, "")).filter(Boolean);
    if (!nonEmpty.length) return;

    // Check first 3 lines for BBBtable subject line ("VIH E24. Jonas, Thomsen, Jonas" or "VIH25.William, VIH, William")
    if (rowIdx <= 3 && !bbbSubject && nonEmpty.length <= 3) {
      const joined = nonEmpty.join(", ");
      if (joined.includes(",") || /^VIH\s*\d|^VIH\s+/i.test(joined)) {
        const cand = parseBbbSubjectHeaderLine(joined);
        if (cand) bbbSubject = cand;
      }
    }

    // Handle single-cell space-separated metadata like "Date 09-02-2025", "Test dato: 09-02-2025" or "Samples 138"
    if (nonEmpty.length === 1) {
      const mKv = nonEmpty[0].match(/^(Date|Dato|Test\s*dato|Time|Test\s*tid|Samples|Signals)[:\s]+(.+)$/i);
      if (mKv) {
        const rawK = mKv[1].trim().toLowerCase().replace(/\s+/g, " ");
        const kNorm = (rawK === "dato" || rawK === "date")
          ? "Date"
          : rawK === "test dato"
          ? "Test dato"
          : rawK === "test tid"
          ? "Test tid"
          : rawK.charAt(0).toUpperCase() + rawK.slice(1);
        if (metaMap[kNorm] === undefined) metaMap[kNorm] = mKv[2].trim();
        if (kNorm === "Samples" || kNorm === "Signals") isLegacyBbbFormat = true;
      }
    }

    for (let c = 0; c < Math.min(r.length - 1, 16); c++) {
      const rawKey = String(r[c] ?? "").trim().replace(/^"+|"+$/g, "").replace(/:$/, "").trim();
      if (!rawKey) continue;
      const lowKey = rawKey.toLowerCase();
      const key = lowKey === "date" || lowKey === "dato"
        ? "Date"
        : lowKey === "test dato"
        ? "Test dato"
        : lowKey === "time"
        ? "Time"
        : lowKey === "test tid"
        ? "Test tid"
        : lowKey === "samples"
        ? "Samples"
        : lowKey === "signals"
        ? "Signals"
        : rawKey;

      // Avoid overwriting metaMap["Time"] with the table header row ("Time | Load | HR...")
      if (key === "Time" && r.some((cell) => /^(vo2|vco2|resp\.freq\.|load)$/i.test(String(cell ?? "").trim()))) {
        continue;
      }
      if (KNOWN_META_KEYS.has(key) && metaMap[key] === undefined) {
        // Look in the next non-empty cell (handles cases with an extra empty tab/column between label and value!)
        let val = null;
        for (let nxt = c + 1; nxt <= Math.min(r.length - 1, c + 3); nxt++) {
          const candVal = r[nxt];
          if (candVal !== undefined && candVal !== null && String(candVal).trim() !== "") {
            val = candVal;
            break;
          }
        }
        if (val !== null) {
          metaMap[key] = val;
          if (key === "Samples" || key === "Signals") isLegacyBbbFormat = true;
        }
      }
    }
  };

  extraMetaRows.forEach((r, idx) => scanRowForMeta(r, idx));
  rows.forEach((r, idx) => scanRowForMeta(r, idx));

  // 2) Detect header row anywhere in the 2D grid (handles Innocor .xls/.csv AND legacy BBBtable!)
  let headerIdx = -1;
  let colMap = {
    time: -1, load: -1, rf: -1, vt: -1, ve: -1, vo2Ml: -1, vco2Ml: -1, rq: -1,
    veVo2: -1, veVco2: -1, vo2Kg: -1, hr: -1, eeMin: -1, fatPct: -1, choPct: -1
  };

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!Array.isArray(r) || r.length < 5) continue;

    let hasVo2 = false, hasVeOrVco2 = false;
    for (let c = 0; c < r.length; c++) {
      const h = String(r[c] ?? "").trim().replace(/^"+|"+$/g, "").toLowerCase();
      if (h === "vo2" || h === "v'o2" || h.startsWith("vo2/ml") || h === "vo2 (ml/min)" || h === "vo2 (l/min)") hasVo2 = true;
      if (h === "vco2" || h === "v'co2" || h.startsWith("vco2/") || h === "ve" || h === "v'e" || h.startsWith("ve/l") || h === "rq" || h === "r" || h.startsWith("rq/")) hasVeOrVco2 = true;
    }

    if (hasVo2 && hasVeOrVco2) {
      headerIdx = i;
      for (let c = 0; c < r.length; c++) {
        const h = String(r[c] ?? "").trim().replace(/^"+|"+$/g, "").toLowerCase();
        if (!h) continue;
        if (colMap.time === -1 && (h === "t" || h.startsWith("t/s") || h === "tid" || h === "time")) colMap.time = c;
        else if (colMap.load === -1 && (h === "load" || h === "belastning" || h === "watt" || h === "speed")) colMap.load = c;
        else if (colMap.rf === -1 && (h === "rf" || h.startsWith("rf/") || h.startsWith("resp.freq") || h === "bf" || h === "fr")) {
          colMap.rf = c;
          if (h.startsWith("resp.freq")) isLegacyBbbFormat = true;
        }
        else if (colMap.vt === -1 && (h === "vt" || h.startsWith("vt/"))) colMap.vt = c;
        else if (colMap.ve === -1 && (h === "ve" || h === "v'e" || h.startsWith("ve/l") || h === "ve (l/min)")) colMap.ve = c;
        else if (colMap.vo2Ml === -1 && (h === "vo2" || h === "v'o2" || h.startsWith("vo2/ml") || h === "vo2 (ml/min)" || h === "vo2 (l/min)")) colMap.vo2Ml = c;
        else if (colMap.vco2Ml === -1 && (h === "vco2" || h === "v'co2" || h.startsWith("vco2/ml") || h === "vco2 (ml/min)" || h === "vco2 (l/min)")) colMap.vco2Ml = c;
        else if (colMap.rq === -1 && (h === "rq" || h === "r" || h.startsWith("rq/") || h === "rer" || h === "r-værdi")) colMap.rq = c;
        else if (colMap.veVo2 === -1 && h.startsWith("ve/vo2")) colMap.veVo2 = c;
        else if (colMap.veVco2 === -1 && h.startsWith("ve/vco2")) colMap.veVco2 = c;
        else if (colMap.vo2Kg === -1 && h.startsWith("vo2/kg") && !h.includes("norm")) colMap.vo2Kg = c;
        else if (colMap.hr === -1 && (h === "hr" || h.startsWith("hr/") || h === "puls" || h.startsWith("puls/") || h === "hf")) colMap.hr = c;
        else if (colMap.eeMin === -1 && (h === "eem" || h.startsWith("eem/"))) colMap.eeMin = c;
        else if (colMap.fatPct === -1 && (h.includes("% fedt") || h === "fedt%" || h === "fat%")) colMap.fatPct = c;
        else if (colMap.choPct === -1 && h.startsWith("cho%")) colMap.choPct = c;
      }
      if (colMap.time === -1 && colMap.vo2Ml >= 4) {
        colMap.time = colMap.vo2Ml - 4;
      }
      break;
    }
  }

  // 3) Auto-discovery fallback if header row wasn't copied
  if (colMap.time === -1 || colMap.vo2Ml === -1) {
    const colTimeHits = new Map();
    for (let i = 0; i < Math.min(rows.length, 2600); i++) {
      const r = rows[i];
      if (!Array.isArray(r) || r.length < 7) continue;
      for (let c = 0; c <= Math.min(r.length - 7, 20); c++) {
        if (normalizeTimeCell(r[c], false)) {
          const v4 = parseDkFloat(r[c + 4]);
          const v5 = parseDkFloat(r[c + 5]);
          const v6 = parseDkFloat(r[c + 6]);
          if (v4 !== null && v5 !== null && v6 !== null && v4 > 0 && v6 >= 0.45 && v6 <= 1.8) {
            colTimeHits.set(c, (colTimeHits.get(c) || 0) + 1);
          }
        }
      }
    }
    let bestCol = -1, bestHits = 0;
    for (const [c, hits] of colTimeHits.entries()) {
      if (hits > bestHits) { bestHits = hits; bestCol = c; }
    }
    if (bestCol >= 0 && bestHits >= 3) {
      colMap = {
        time: bestCol, load: -1, rf: bestCol + 1, vt: bestCol + 2, ve: bestCol + 3,
        vo2Ml: bestCol + 4, vco2Ml: bestCol + 5, rq: bestCol + 6,
        veVo2: bestCol + 7, veVco2: bestCol + 8, vo2Kg: bestCol + 9,
        hr: bestCol + 11, eeMin: bestCol + 27, fatPct: bestCol + 34, choPct: bestCol + 35
      };
    }
  }

  const timeSeries = [];
  const impliedWeights = [];

  if (colMap.time >= 0 && colMap.vo2Ml >= 0) {
    for (let i = 0; i < rows.length; i++) {
      if (i <= headerIdx && headerIdx >= 0) continue;
      let r = rows[i];
      if (!Array.isArray(r)) continue;

      // Special space-collapsed recovery for BBBtable if user copied plain text where empty Load & HR tabs collapsed!
      // Header has 12 cols (Time, Load, HR, Resp.Freq., Ve, VCO2, VO2, R, VO2/kg, Vt, FO2et, FCO2et),
      // while data row without Load & HR has 10 tokens: [Time, Resp.Freq., Ve, VCO2, VO2, R, VO2/kg, Vt, FO2et, FCO2et]
      if (isLegacyBbbFormat && r.length >= 10 && r.length < 12 && colMap.vo2Ml === 6 && colMap.rf === 3) {
        const missing = 12 - r.length;
        if (missing === 2) {
          r = [r[0], "", "", ...r.slice(1)];
        } else if (missing === 1) {
          r = [r[0], "", ...r.slice(1)];
        }
      }

      if (r.length <= colMap.vo2Ml) continue;

      const tClean = normalizeTimeCell(r[colMap.time], headerIdx >= 0);
      if (!tClean) continue;

      const vo2Raw = parseDkFloat(r[colMap.vo2Ml]);
      const vco2Raw = colMap.vco2Ml >= 0 && colMap.vco2Ml < r.length ? parseDkFloat(r[colMap.vco2Ml]) : null;
      if (vo2Raw === null && vco2Raw === null) continue;

      const vo2Lmin = vo2Raw !== null ? (vo2Raw > 25 ? vo2Raw / 1000 : vo2Raw) : null;
      const vco2Lmin = vco2Raw !== null ? (vco2Raw > 25 ? vco2Raw / 1000 : vco2Raw) : null;
      const ve = colMap.ve >= 0 && colMap.ve < r.length ? parseDkFloat(r[colMap.ve]) : null;
      const rf = colMap.rf >= 0 && colMap.rf < r.length ? parseDkFloat(r[colMap.rf]) : null;
      const vt = colMap.vt >= 0 && colMap.vt < r.length ? parseDkFloat(r[colMap.vt]) : null;
      const rq = colMap.rq >= 0 && colMap.rq < r.length ? parseDkFloat(r[colMap.rq]) : (vo2Lmin && vco2Lmin ? vco2Lmin / vo2Lmin : null);
      const veVo2 = colMap.veVo2 >= 0 && colMap.veVo2 < r.length ? parseDkFloat(r[colMap.veVo2]) : (ve && vo2Lmin ? ve / vo2Lmin : null);
      const veVco2 = colMap.veVco2 >= 0 && colMap.veVco2 < r.length ? parseDkFloat(r[colMap.veVco2]) : (ve && vco2Lmin ? ve / vco2Lmin : null);
      const vo2KgVal = colMap.vo2Kg >= 0 && colMap.vo2Kg < r.length ? parseDkFloat(r[colMap.vo2Kg]) : null;
      const loadVal = colMap.load >= 0 && colMap.load < r.length ? parseDkFloat(r[colMap.load]) : null;

      if (vo2Lmin && vo2Lmin > 1.2 && vo2KgVal && vo2KgVal > 12) {
        const wCand = (vo2Lmin * 1000) / vo2KgVal;
        if (wCand >= 35 && wCand <= 165) impliedWeights.push(wCand);
      }

      let hr = null;
      if (colMap.hr >= 0 && colMap.hr < r.length) {
        if (headerIdx >= 0 || r.length >= colMap.time + 15) {
          const candHr = parseDkFloat(r[colMap.hr]);
          if (candHr !== null && candHr >= 30 && candHr <= 240) hr = candHr;
        }
      }

      const eeMin = colMap.eeMin >= 0 && colMap.eeMin < r.length ? parseDkFloat(r[colMap.eeMin]) : null;
      const fatPct = colMap.fatPct >= 0 && colMap.fatPct < r.length ? parseDkFloat(r[colMap.fatPct]) : null;
      const choPct = colMap.choPct >= 0 && colMap.choPct < r.length ? parseDkFloat(r[colMap.choPct]) : null;
      const sec = timeToSeconds(tClean);

      if (sec === 0 && !vo2Lmin && !ve) continue;

      timeSeries.push({
        seqRow: timeSeries.length + 1,
        csvLine: i + 1,
        time: tClean,
        mmss: sec !== null ? secondsToMmSs(sec) : tClean.slice(3),
        sec,
        load: loadVal,
        rf,
        vt,
        veLmin: ve,
        vo2Lmin,
        vco2Lmin,
        rq,
        veVo2,
        veVco2,
        hr,
        eeMin,
        fatPct,
        choPct
      });
    }
  }

  const strMeta = (k) => (metaMap[k] !== undefined && metaMap[k] !== null ? String(metaMap[k]).trim().replace(/^"+|"+$/g, "") : "");

  // Calculate implied body weight from VO2 & VO2/kg if explicit weight wasn't in metadata (e.g. BBBtable!)
  let explicitWeight = parseDkFloat(metaMap["Vægt (kg)"]);
  if (!explicitWeight && impliedWeights.length >= 5) {
    const sortedW = [...impliedWeights].sort((a, b) => a - b);
    explicitWeight = +sortedW[Math.floor(sortedW.length / 2)].toFixed(1);
  }

  const builtInnocor = {
    fileName,
    importedAt: new Date().toISOString(),
    isLegacyBbbFormat,
    seriesLength: timeSeries.length,
    hasHrColumn: timeSeries.some((x) => x.hr !== null),
    meta: {
      testDato: normalizeDateValue(metaMap["Test dato"] || metaMap["Date"]),
      testTid: normalizeTimeCell(metaMap["Test tid"] || metaMap["Time"], false) || strMeta("Test tid") || strMeta("Time"),
      testType: strMeta("Test Type"),
      ergometer: strMeta("Ergometer"),
      varighed: normalizeTimeCell(metaMap["Test varighed"], false) || strMeta("Test varighed"),
      hrKilde: strMeta("HR kilde"),
      hrMaksMeta: parseDkFloat(metaMap["HR maks"]),
      barometriskTryk: parseDkFloat(metaMap["Barometrisk tryk (mmHg)"]),
      omgivelsesTemp: parseDkFloat(metaMap["Omgivelsestemperatur (°C)"]),
      omgivelsesFugt: parseDkFloat(metaMap["Omgivelsernes relative luftfugtighed (%)"]),
      stpd: parseDkFloat(metaMap["STPD"]),
      btpsInsp: parseDkFloat(metaMap["BTPS Insp"]),
      btpsEksp: parseDkFloat(metaMap["BTPS Eksp"]),
      fornavn: strMeta("Fornavn") || bbbSubject?.fornavn || "",
      efternavn: strMeta("Efternavn") || bbbSubject?.efternavn || "",
      groupTag: bbbSubject?.groupTag || "",
      kon: (() => { const v = String(strMeta("Køn") || "").trim().toLowerCase(); if (["mand","m","male","dreng","herre"].includes(v)) return "Mand"; if (["kvinde","k","female","f","pige","dame"].includes(v)) return "Kvinde"; return ""; })(),
      alder: parseDkFloat(metaMap["Alder"]),
      hojdeCm: parseDkFloat(metaMap["Højde (cm)"]),
      vaegtKg: explicitWeight,
      fodt: normalizeDateValue(metaMap["Født"])
    },
    series: timeSeries
  };
  return ensureMonotonicInnocorTimeline(builtInnocor);
}

function extractTextFromGoogleKixBinary(rawStr) {
  // If user dragged a local/exported Google Docs Kix binary file (like BBBtable_... from Google Drive), extract clean lines!
  if (!rawStr.includes("application/vnd.google-apps.kix") && !/Time\tLoad\tHR\tResp\.Freq\./i.test(rawStr)) {
    return rawStr;
  }
  const out = [];
  const patterns = /([A-ZÆØÅ]{2,6}(?:\s*[EFV])?\s*\d{2,4}\.[^\n\r"\\\x00-\x1f]+|Samples\t\d+|Signals\t\d+|Date\t[\d./-]+|Time\t[\d:]+|Time\tLoad\tHR[^\n\r"\\\x00-\x08\x0b-\x1f]+|\d{1,3}:\d{2}\s*min\t[^\n\r"\\\x00-\x08\x0b-\x1f]+)/g;
  let m;
  while ((m = patterns.exec(rawStr)) !== null) {
    out.push(m[1].trim());
  }
  return out.length >= 10 ? out.join("\n") : rawStr;
}

function splitSpaceSeparatedBbbLines(lines) {
  // Handles BBBtable pasted from Google Docs / PDF where tabs were turned into spaces!
  return lines.map((line) => {
    const s = line.trim();
    if (/^Time\s+Load\s+HR\s+Resp\.Freq\./i.test(s)) {
      return ["Time", "Load", "HR", "Resp.Freq.", "Ve", "VCO2", "VO2", "R", "VO2/kg", "Vt", "FO2et", "FCO2et"];
    }
    const mRow = s.match(/^(\d{1,3}:\d{2}(?:\s*min\.?)?)\s+(.+)$/i);
    if (mRow) {
      const tokens = mRow[2].trim().split(/\s+/);
      if (tokens.length >= 8) {
        return [mRow[1].trim(), ...tokens];
      }
    }
    const mMeta = s.match(/^(Samples|Signals|Date|Time)\s+(.+)$/i);
    if (mMeta) return [mMeta[1], mMeta[2].trim()];
    return [s];
  });
}

export function parseInnocorCsv(text, fileName = "innocor.csv") {
  let cleanText = extractTextFromGoogleKixBinary(String(text || "").replace(/^\uFEFF/, ""));
  if (cleanText.includes("<Workbook") || cleanText.includes("<table") || cleanText.includes("<tr")) {
    const domRows = extractRowsFromXmlOrHtmlXls(cleanText);
    if (domRows.length > 5) {
      const parsedDom = parseInnocorRows(domRows, fileName);
      if (parsedDom.seriesLength > 0) return parsedDom;
    }
  }
  const lines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const delim = detectDelimiter(lines);
  const rows = lines.map((l) => splitDelimitedLine(l, delim));
  const primaryParsed = parseInnocorRows(rows, fileName);
  if (primaryParsed.seriesLength > 0) return primaryParsed;

  // Fallback: check for space-separated BBBtable paste (from Google Docs / Word / PDF)
  if (lines.some((l) => /Resp\.Freq\./i.test(l) || /^\d{1,3}:\d{2}\s*min\s+\d/i.test(l.trim()))) {
    const spaceRows = splitSpaceSeparatedBbbLines(lines);
    const spaceParsed = parseInnocorRows(spaceRows, fileName);
    if (spaceParsed.seriesLength > 0) return spaceParsed;
  }

  return primaryParsed;
}

function extractRowsFromXmlOrHtmlXls(xmlOrHtml) {
  try {
    const doc = new DOMParser().parseFromString(xmlOrHtml, "text/html");
    const trs = Array.from(doc.querySelectorAll("tr, row"));
    if (!trs.length) return [];
    return trs.map((tr) => Array.from(tr.querySelectorAll("td, th, cell, data")).map((c) => c.textContent.trim()));
  } catch {
    return [];
  }
}

export async function parseInnocorFile(file) {
  const name = file?.name || "innocor";
  const lower = name.toLowerCase();

  if (lower.endsWith(".gsheet")) {
    throw new Error(
      "En .gsheet-fil på computeren er kun et link til Google Drev. Åbn arket i Google Sheets, tryk Ctrl+A og Ctrl+C på 'Data'-fanen, og klik på 'Indsæt fra Google Sheets (Ctrl+V)'."
    );
  }

  const isExcel = lower.endsWith(".xls") || lower.endsWith(".xlsx") || lower.endsWith(".xlsm") || lower.endsWith(".ods");
  if (isExcel) {
    const buf = await file.arrayBuffer();
    if (typeof window !== "undefined" && !window.XLSX && typeof document !== "undefined") {
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        const txtOffline = new TextDecoder("utf-8").decode(buf);
        const parsedOffline = parseInnocorCsv(txtOffline, name);
        if (parsedOffline.seriesLength > 0) return parsedOffline;
        throw new Error(
          "Excel-import (.xlsx / .xls) kræver internetforbindelse for at hente Excel-læseren. Tilslut internet, eller brug CSV / 'Indsæt rådata (Ctrl+V)', som fungerer offline."
        );
      }
      try {
        await new Promise((resolve, reject) => {
          const sc = document.createElement("script");
          sc.src = "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js";
          sc.onload = resolve;
          sc.onerror = reject;
          document.head.appendChild(sc);
        });
      } catch {}
    }
    if (typeof window !== "undefined" && window.XLSX) {
      const wb = window.XLSX.read(buf, { type: "array", cellDates: false, raw: true });
      const sheetNames = wb.SheetNames || [];
      let bestParsed = null;
      const allMetaRows = [];

      for (const sn of sheetNames) {
        const ws = wb.Sheets[sn];
        const rowsRaw = window.XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "" });
        allMetaRows.push(...rowsRaw.slice(0, 60));
      }

      for (const sn of sheetNames) {
        const ws = wb.Sheets[sn];
        const rowsRaw = window.XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "" });
        const cand = parseInnocorRows(rowsRaw, `${name} [${sn}]`, allMetaRows);
        if (!bestParsed || cand.seriesLength > bestParsed.seriesLength) {
          bestParsed = cand;
        }
        if (cand.seriesLength === 0) {
          const rowsFmt = window.XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: "" });
          const candFmt = parseInnocorRows(rowsFmt, `${name} [${sn}]`, allMetaRows);
          if (candFmt.seriesLength > (bestParsed?.seriesLength || 0)) bestParsed = candFmt;
        }
      }

      if (bestParsed && bestParsed.seriesLength > 0) return bestParsed;
    } else {
      const txt = new TextDecoder("utf-8").decode(buf);
      const parsed = parseInnocorCsv(txt, name);
      if (parsed.seriesLength > 0) return parsed;
      throw new Error(
        "Excel-import (.xlsx / .xls) kræver internetforbindelse for at hente Excel-læseren. Tilslut internet, eller brug CSV / 'Indsæt rådata (Ctrl+V)', som fungerer offline."
      );
    }
  }

  const text = await file.text();
  return parseInnocorCsv(text, name);
}

// Smart importer for pasting Excel / old spreadsheet columns or tables with explicit mode & Danish decimal safety!
export function parsePastedStepsFromOldSheet(rawText, existingSteps = [], modality = "running", weightKg = null, pasteMode = "auto") {
  const lines = String(rawText || "").replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (!lines.length) return null;

  // Explicit single-column modes: parse one Danish number per line (even if user separated with spaces)
  if (pasteMode === "lactate_only" || pasteMode === "intensity_only" || pasteMode === "hr_only") {
    const nums = [];
    for (const l of lines) {
      // Skip obvious header text like "Laktat" or "Intensitet"
      const val = parseDkFloat(l.split(/\t|;/)[0]);
      if (val !== null) nums.push(val);
    }
    if (!nums.length) return null;
    return {
      mode: "single_column",
      targetField: pasteMode === "intensity_only" ? "intensity" : (pasteMode === "hr_only" ? "hr" : "lactate"),
      values: nums
    };
  }

  const delim = detectDelimiter(lines);
  const rows = lines.map((l) => splitDelimitedLine(l, delim));

  // Explicit 2-column or 3-column modes from Excel
  if (pasteMode === "int_and_lac" || pasteMode === "int_lac_hr") {
    const stepsOut = [];
    for (const r of rows) {
      const nonEmp = r.filter((c) => c !== "");
      if (nonEmp.length < 2) continue;
      const vInt = parseDkFloat(nonEmp[0]);
      const vLac = parseDkFloat(nonEmp[1]);
      const vHr = pasteMode === "int_lac_hr" && nonEmp.length >= 3 ? parseDkFloat(nonEmp[2]) : null;
      if (vInt === null && vLac === null) continue; // skip header row
      stepsOut.push({
        name: "",
        endTime: "",
        intensity: vInt,
        lactate: vLac,
        hr: vHr,
        inclineOrWkg: modality === "cycling" && vInt && weightKg ? +(vInt / weightKg).toFixed(2) : null,
        veLmin: null,
        vco2Lmin: null,
        vo2Lmin: null,
        rq: null
      });
    }
    return stepsOut.length ? { mode: "table", steps: stepsOut, maxData: null } : null;
  }

  // AUTO MODE:
  const maxCols = Math.max(...rows.map((r) => r.filter((c) => c !== "").length));
  if (maxCols === 1) {
    // Check if first row says "Intensitet" or "km/t" or "Watt"
    const h0 = (rows[0][0] || "").toLowerCase();
    const inferredField = h0.includes("intensitet") || h0.includes("km/t") || h0.includes("watt") ? "intensity" : "lactate";
    const nums = rows.map((r) => parseDkFloat(r.find((c) => c !== ""))).filter((n) => n !== null);
    if (!nums.length) return null;
    return { mode: "single_column", targetField: inferredField, values: nums };
  }

  let startRow = 0;
  let map = null;
  let headerRowIdx = -1;
  for (let hIdx = 0; hIdx < Math.min(4, rows.length); hIdx++) {
    const rLow = rows[hIdx].map((c) => c.toLowerCase());
    if (rLow.some((h) => h.includes("intensitet") || h.includes("hastighed") || h.includes("laktat")) &&
        rLow.some((h) => h.includes("puls") || h.includes("vo2") || h === "ve")) {
      headerRowIdx = hIdx;
      break;
    }
  }
  if (headerRowIdx === -1) {
    const r0 = rows[0].map((c) => c.toLowerCase());
    if (r0.some((h) => h.includes("intensitet") || h.includes("hastighed") || h.includes("laktat") || h.includes("puls") || h.includes("trin"))) {
      headerRowIdx = 0;
    }
  }
  if (headerRowIdx >= 0) {
    const firstRowLow = rows[headerRowIdx].map((c) => c.toLowerCase());
    startRow = headerRowIdx + 1;
    startRow = 1;
    map = { name: -1, endTime: -1, intensity: -1, lactate: -1, hr: -1, incline: -1, ve: -1, vco2: -1, vo2: -1, rq: -1 };
    firstRowLow.forEach((h, idx) => {
      if (h === "trin" || h.includes("interval")) map.name = idx;
      else if (h.includes("sluttid")) map.endTime = idx;
      else if (h.includes("intensitet") || h.includes("hastighed") || h === "km/t" || h === "watt") map.intensity = idx;
      else if (h.includes("laktat")) map.lactate = idx;
      else if (h.includes("puls") || h === "hr") map.hr = idx;
      else if (h.includes("hældning")) map.incline = idx;
      else if (h.startsWith("ve ") || h === "ve" || h.includes("ve (")) map.ve = idx;
      else if (h.startsWith("vco2")) map.vco2 = idx;
      else if (h.startsWith("vo2")) map.vo2 = idx;
      else if (h.includes("r-værdi") || h === "rq") map.rq = idx;
    });
  }

  const parsedSteps = [];
  let maxRowExtracted = null;

  for (let i = startRow; i < rows.length; i++) {
    const r = rows[i];
    if (!r.length) continue;
    const c0 = (r[0] || "").trim();
    if (/^(hvile|opvarmning|baseline|\*|lt1|lt2)/i.test(c0)) continue;
    const isMaxSummaryRow = /^maksimal|^maxdata|^max$/i.test(c0);

    let step = { name: "", endTime: "", intensity: null, lactate: null, hr: null, inclineOrWkg: null, veLmin: null, vco2Lmin: null, vo2Lmin: null, rq: null };

    if (map) {
      if (map.name >= 0) step.name = r[map.name] || "";
      if (map.endTime >= 0) step.endTime = r[map.endTime] || "";
      if (map.intensity >= 0) step.intensity = parseDkFloat(r[map.intensity]);
      if (map.lactate >= 0) step.lactate = parseDkFloat(r[map.lactate]);
      if (map.hr >= 0) step.hr = parseDkFloat(r[map.hr]);
      if (map.incline >= 0) step.inclineOrWkg = parseDkFloat(r[map.incline]);
      if (map.ve >= 0) step.veLmin = parseDkFloat(r[map.ve]);
      if (map.vco2 >= 0) step.vco2Lmin = parseDkFloat(r[map.vco2]);
      if (map.vo2 >= 0) step.vo2Lmin = parseDkFloat(r[map.vo2]);
      if (map.rq >= 0) step.rq = parseDkFloat(r[map.rq]);
    } else {
      const firstIsLabel = c0 && parseDkFloat(c0) === null && !normalizeTimeCell(c0, false);
      const offset = firstIsLabel ? 1 : 0;
      if (firstIsLabel) step.name = c0;

      if (normalizeTimeCell(r[offset], false) || (r[offset] === "" && normalizeTimeCell(r[offset + 1], false))) {
        const tEnd = normalizeTimeCell(r[offset + 1], false) || normalizeTimeCell(r[offset], false);
        step.endTime = tEnd ? secondsToMmSs(timeToSeconds(tEnd)) : "";
        const base = normalizeTimeCell(r[offset + 1], false) ? offset + 2 : offset + 1;
        step.intensity = parseDkFloat(r[base]);
        step.lactate = parseDkFloat(r[base + 1]);
        step.hr = parseDkFloat(r[base + 2]);
        step.inclineOrWkg = parseDkFloat(r[base + 3]);
        if (r.length >= 20 && parseDkFloat(r[18]) !== null) {
          step.veLmin = parseDkFloat(r[16]);
          step.vco2Lmin = parseDkFloat(r[17]);
          step.vo2Lmin = parseDkFloat(r[18]);
          step.rq = parseDkFloat(r[19]);
        } else if (r.length >= base + 8) {
          step.veLmin = parseDkFloat(r[base + 4]);
          step.vco2Lmin = parseDkFloat(r[base + 5]);
          step.vo2Lmin = parseDkFloat(r[base + 6]);
          step.rq = parseDkFloat(r[base + 7]);
        }
      } else {
        // Check if first data column (after optional step label) is a time value like "3:20" or "03:20" or "03:20 min"!
        const tCol1 = normalizeTimeCell(r[offset], true);
        const col1Val = parseDkFloat(r[offset]);
        const col2Val = parseDkFloat(r[offset + 1]);
        const col3Val = parseDkFloat(r[offset + 2]);
        const col4Val = parseDkFloat(r[offset + 3]);

        // 4-column pattern `[Sluttid, Intensitet, Laktat, Puls]` (e.g. "3:20\t10,0\t1,4\t139")
        if (tCol1 !== null && col1Val === null && col2Val !== null) {
          const sec1 = timeToSeconds(tCol1);
          step.endTime = sec1 !== null ? secondsToMmSs(sec1) : String(r[offset]).trim();
          step.intensity = col2Val;
          step.lactate = col3Val;
          step.hr = col4Val;
        } else {
          step.intensity = col1Val;
          step.lactate = col2Val;
          if (r.length > offset + 2) step.hr = col3Val;
          if (r.length > offset + 5) {
            step.veLmin = parseDkFloat(r[offset + 3]);
            step.vco2Lmin = parseDkFloat(r[offset + 4]);
            step.vo2Lmin = parseDkFloat(r[offset + 5]);
            step.rq = parseDkFloat(r[offset + 6]);
          }
        }
      }
    }

    if (step.vo2Lmin !== null && step.vo2Lmin > 25) step.vo2Lmin /= 1000;
    if (step.vco2Lmin !== null && step.vco2Lmin > 25) step.vco2Lmin /= 1000;

    const hasData = step.intensity !== null || step.lactate !== null || step.hr !== null || step.vo2Lmin !== null;
    if (!hasData) continue;

    if (isMaxSummaryRow) {
      maxRowExtracted = step;
    } else {
      if (modality === "cycling" && step.intensity && weightKg) {
        step.inclineOrWkg = +(step.intensity / weightKg).toFixed(2);
      }
      parsedSteps.push(step);
    }
  }

  if (modality === "running" && parsedSteps.length > 0) {
    const nonZeroIncs = parsedSteps.map((s) => s.inclineOrWkg).filter((v) => typeof v === "number" && v > 0);
    if (nonZeroIncs.length > 0 && nonZeroIncs.every((v) => v <= 0.25)) {
      for (const s of parsedSteps) {
        if (typeof s.inclineOrWkg === "number" && s.inclineOrWkg > 0) {
          s.inclineOrWkg = +(s.inclineOrWkg * 100).toFixed(1);
        }
      }
    }
  }
  if (!parsedSteps.length && !maxRowExtracted) return null;
  return { mode: "table", steps: parsedSteps, maxData: maxRowExtracted };
}

// Upgraded interval detector combining VO2 drop + HR pause drop (>= 10 bpm) + final step capture!
export function detectPauseSplitInSingleInnocor(innocor) {
  const series = innocor?.series || [];
  if (series.length < 24) {
    return { splitFound: false, submaxEndRow: series.length, maxStartRow: 1, maxEndRow: series.length };
  }

  const cleanVo2 = (idx) => {
    const pt = series[idx];
    if (!pt || isMaskOffOrSpikeSample(pt, idx, series)) return 0;
    return typeof pt.vo2Lmin === "number" && Number.isFinite(pt.vo2Lmin) ? pt.vo2Lmin : 0;
  };

  // 1) Explicit Clock Gap >= 50s OR Clock Reset (`sPrev - sCur >= 40`, e.g. 00:21:31 -> 00:00:10 when Del 2 Max is appended below Del 1 Submax in the same sheet!)
  for (let i = 18; i < series.length - 8; i++) {
    const sPrev = series[i - 1]?.sec;
    const sCur = series[i]?.sec;
    const isForwardGap = typeof sPrev === "number" && typeof sCur === "number" && (sCur - sPrev >= 50);
    const isClockReset = typeof sPrev === "number" && typeof sCur === "number" && sPrev >= 180 && (sPrev - sCur >= 40);
    if (isForwardGap || isClockReset) {
      let subPrePeak = 0;
      for (let k = 0; k < i; k++) subPrePeak = Math.max(subPrePeak, cleanVo2(k));
      let maxPostPeak = 0;
      for (let k = i; k < series.length; k++) maxPostPeak = Math.max(maxPostPeak, cleanVo2(k));

      if (subPrePeak > 1.1 && maxPostPeak > 1.3) {
        let subEndIdx = i - 1;
        while (subEndIdx > 6 && cleanVo2(subEndIdx) < subPrePeak * 0.72) subEndIdx--;
        return {
          splitFound: true,
          reason: "clock_gap",
          submaxEndRow: series[subEndIdx].seqRow,
          pauseStartRow: series[subEndIdx].seqRow,
          pauseEndRow: series[i].seqRow,
          maxStartRow: series[i].seqRow,
          maxEndRow: series[series.length - 1].seqRow
        };
      }
    }
  }

  // 2) Rest / Mask-Off Valley (continuous 10s timestamps where VO2 drops to rest or 0/null for >= 50s and then climbs back up to max!)
  const minSubIdx = Math.min(30, Math.floor(series.length * 0.28));
  const maxSearchEnd = series.length - 8;
  let bestValley = null;
  let i = minSubIdx;

  while (i < maxSearchEnd) {
    let prePeak = 0;
    for (let k = Math.max(0, i - 42); k < i; k++) prePeak = Math.max(prePeak, cleanVo2(k));
    const restThresh = Math.min(1.45, Math.max(0.85, prePeak * 0.48));

    if (prePeak >= 1.35 && cleanVo2(i) <= restThresh) {
      let j = i;
      while (j < series.length - 5 && cleanVo2(j) <= restThresh * 1.15) j++;
      const valleyLen = j - i;
      const valleyDurSec =
        typeof series[i]?.sec === "number" && typeof series[Math.max(i, j - 1)]?.sec === "number"
          ? series[Math.max(i, j - 1)].sec - series[i].sec + 10
          : valleyLen * 10;

      let postPeak = 0;
      for (let k = j; k < series.length; k++) postPeak = Math.max(postPeak, cleanVo2(k));

      if ((valleyLen >= 5 || valleyDurSec >= 50) && postPeak >= Math.min(2.0, prePeak * 0.78)) {
        const score = Math.max(valleyLen * 10, valleyDurSec) * 10 + postPeak * 60;
        if (!bestValley || score > bestValley.score) {
          let subEndIdx = i - 1;
          while (subEndIdx > 6 && cleanVo2(subEndIdx) < prePeak * 0.72) subEndIdx--;
          bestValley = {
            score,
            submaxEndRow: series[subEndIdx].seqRow,
            pauseStartRow: series[i].seqRow,
            pauseEndRow: series[Math.max(i, j - 1)].seqRow,
            // Pass start of post-pause window; autoSliceContinuousRampIntervals will skip mask-fitting & light spin!
            maxStartRow: series[Math.max(subEndIdx + 2, j - 2)].seqRow,
            maxEndRow: series[series.length - 1].seqRow
          };
        }
      }
      i = Math.max(i + 1, j);
    } else {
      i++;
    }
  }

  if (bestValley) return { splitFound: true, reason: "rest_valley", ...bestValley };
  return { splitFound: false, submaxEndRow: series[series.length - 1].seqRow, maxStartRow: 1, maxEndRow: series[series.length - 1].seqRow };
}

export function autoSliceContinuousStepIntervals(innocor, stepDurationMin = 4, rangeOpts = {}) {
  const fullSeries = innocor?.series || [];
  const minSeq = Number(rangeOpts.minSeqRow) || 1;
  const maxSeq = Number(rangeOpts.maxSeqRow) || Infinity;
  const series = fullSeries.filter((s) => s.seqRow >= minSeq && s.seqRow <= maxSeq);
  if (series.length < 8) return [];

  const loads = series.map((s) => (typeof s.load === "number" && Number.isFinite(s.load) ? s.load : parseDkFloat(s.load)));
  const validLoads = loads.filter((v) => typeof v === "number" && v >= 35);
  if (validLoads.length >= 12 && Math.max(...validLoads) - Math.min(...validLoads) >= 35) {
    const blocks = [];
    let bStart = 0;
    while (bStart < series.length) {
      const w0 = loads[bStart];
      if (typeof w0 !== "number" || w0 < 35) { bStart++; continue; }
      let bEnd = bStart;
      while (bEnd + 1 < series.length && typeof loads[bEnd + 1] === "number" && Math.abs(loads[bEnd + 1] - w0) <= 10) bEnd++;
      if (bEnd - bStart + 1 >= 6) {
        const endSeq = series[bEnd].seqRow;
        const startSeq = Math.max(series[bStart].seqRow, endSeq - 5);
        const meanLoad = Math.round(loads.slice(bStart, bEnd + 1).reduce((a, b) => a + b, 0) / (bEnd - bStart + 1));
        const ex = extractStepAveragesFromInnocor(innocor, startSeq, endSeq);
        blocks.push({
          stepIndex: blocks.length + 1,
          detectedWatt: meanLoad,
          fromRow: startSeq,
          toRow: endSeq,
          startTime: series[bStart].mmss || ex?.fromMmSs || "",
          endTime: series[bEnd].mmss || ex?.toMmSs || "",
          ...ex
        });
      }
      bStart = bEnd + 1;
    }
    if (blocks.length >= 2) return blocks;
  }

  // Never allow continuous submax step slicing to cross a restarted clock (e.g. 00:21:31 -> 00:00:10 appended in same sheet)
  let clockResetCutoffIdx = series.length - 1;
  for (let k = 12; k < series.length; k++) {
    const sp = series[k - 1]?.sec, sc = series[k]?.sec;
    if (typeof sp === "number" && typeof sc === "number" && sp >= 180 && sp - sc >= 40) {
      clockResetCutoffIdx = k - 1;
      break;
    }
  }

  // Find true protocol start WITHOUT a 20–30s VO2-kinetics lag!
  // If recording began right with exercise near 00:00 (first sample <= 40s and VO2 reaches >= 0.65 L/min within first 4 samples without a preceding long rest period),
  // anchor protocol clock origin directly to 00:00 so 3/4/5-min intervals land on exact protocol boundaries (03:00, 06:00... / 04:00, 08:00...) instead of +20-30s into the next step!
  let startIdx = 0;
  const firstSampleSec = typeof series[0]?.sec === "number" ? series[0].sec : null;
  const earlyMaxVo2 = Math.max(...series.slice(0, Math.min(5, series.length)).map((s) => s.vo2Lmin || 0));
  const earlyMinVo2 = Math.min(...series.slice(0, Math.min(3, series.length)).map((s) => s.vo2Lmin || 0).filter((v) => v > 0.05));

  let protocolOriginSec = null;
  if (minSeq <= 1 && firstSampleSec !== null && firstSampleSec <= 40 && earlyMaxVo2 >= 0.70 && earlyMinVo2 >= 0.32) {
    startIdx = 0;
    protocolOriginSec = 0;
  } else {
    // Walk to first active exercise VO2, then walk BACKWARD 2–3 samples (20–30s) down the initial VO2 kinetics ramp to true mechanical onset!
    while (startIdx < clockResetCutoffIdx - 6 && (series[startIdx].vo2Lmin || 0) < 0.85) startIdx++;
    let onsetIdx = startIdx;
    while (onsetIdx > 0 && startIdx - onsetIdx < 3) {
      const prevV = series[onsetIdx - 1]?.vo2Lmin || 0;
      const curV = series[onsetIdx]?.vo2Lmin || 0;
      if (prevV <= 0.22 || (prevV < 0.48 && curV - prevV < 0.12)) break;
      onsetIdx--;
    }
    startIdx = onsetIdx;
    protocolOriginSec = typeof series[startIdx]?.sec === "number" ? Math.max(0, series[startIdx].sec - 10) : null;
  }

  let peakVo2 = 0, peakRelIdx = startIdx;
  for (let i = startIdx; i <= clockResetCutoffIdx; i++) {
    if (!isMaskOffOrSpikeSample(series[i], i, series) && (series[i].vo2Lmin || 0) >= peakVo2) {
      peakVo2 = series[i].vo2Lmin || 0;
      peakRelIdx = i;
    }
  }
  let endWorkIdx = clockResetCutoffIdx;
  while (endWorkIdx > peakRelIdx && (series[endWorkIdx].vo2Lmin || 0) < peakVo2 * 0.75) endWorkIdx--;
  // Also trim 1–2 trailing roll-off samples at the very end if VO2 is already plunging into cooldown
  while (
    endWorkIdx > startIdx + 5 &&
    ((series[endWorkIdx - 1]?.vo2Lmin || 0) - (series[endWorkIdx]?.vo2Lmin || 0) >= 0.18)
  ) {
    endWorkIdx--;
  }

  const durSec = Math.max(60, Math.round((Number(stepDurationMin) || 4) * 60));
  const samplesPerStep = Math.max(6, Math.round(durSec / 10));
  const results = [];

  let curStart = startIdx, stepNum = 1;
  while (curStart <= endWorkIdx && results.length < 12) {
    let curEnd = curStart;
    if (protocolOriginSec !== null && typeof series[curStart].sec === "number") {
      const targetEndSec = protocolOriginSec + stepNum * durSec;
      while (
        curEnd + 1 <= endWorkIdx &&
        typeof series[curEnd + 1].sec === "number" &&
        series[curEnd + 1].sec >= (series[curEnd].sec ?? 0) - 5 &&
        series[curEnd + 1].sec <= targetEndSec + 2
      ) {
        curEnd++;
      }
    } else {
      curEnd = Math.min(endWorkIdx, curStart + samplesPerStep - 1);
    }

    const blockLen = curEnd - curStart + 1;
    if (blockLen < Math.min(5, Math.floor(samplesPerStep * 0.45))) break;

    const endSeq = series[curEnd].seqRow;
    const steadyWindowSamples = Math.min(6, blockLen);
    const startSeq = Math.max(series[curStart].seqRow, endSeq - (steadyWindowSamples - 1));
    const ex = extractStepAveragesFromInnocor(innocor, startSeq, endSeq);

    results.push({
      stepIndex: stepNum,
      fromRow: startSeq,
      toRow: endSeq,
      startTime: series[curStart].mmss || ex?.fromMmSs || "",
      endTime: series[curEnd].mmss || ex?.toMmSs || "",
      ...ex
    });

    curStart = curEnd + 1;
    stepNum++;
  }
  return results;
}

export function autoDetectStepIntervals(innocor, rangeOpts = {}) {
  const fullSeries = innocor?.series || [];
  const minSeq = Number(rangeOpts.minSeqRow) || 1;
  const maxSeq = Number(rangeOpts.maxSeqRow) || Infinity;
  const series = fullSeries.filter((s) => s.seqRow >= minSeq && s.seqRow <= maxSeq);
  if (series.length < 10) return [];

  const vo2s = series.map((s, idx) => (isMaskOffOrSpikeSample(s, idx, series) ? 0 : (s.vo2Lmin || 0) * 1000));
  const hrs = series.map((s) => (typeof s.hr === "number" && s.hr > 35 && s.hr < 235 ? s.hr : null));
  const n = vo2s.length;

  const medianNum = (arr) => {
    const c = arr.filter((v) => typeof v === "number" && Number.isFinite(v) && v > 0).sort((a, b) => a - b);
    if (!c.length) return null;
    const m = Math.floor(c.length / 2);
    return c.length % 2 === 1 ? c[m] : (c[m - 1] + c[m]) / 2;
  };

  // Robust steady-state plateau level: ignores single-breath spikes (top 1) AND ignores early roll-off samples!
  const upperPlateauRef = (arr) => {
    const c = arr.filter((v) => typeof v === "number" && v > 400).sort((a, b) => b - a);
    if (!c.length) return 0;
    if (c.length >= 6) return (c[1] + c[2] + c[3]) / 3;
    if (c.length >= 3) return c[1];
    return c[0];
  };

  // Bounded plateau-end backtracker:
  // When `dipIdx` hits the pause drop, the runner physically stepped off the belt 1 to 3 samples (10–30s) earlier.
  // Strict hard floor (`dipIdx - 4`) guarantees it can NEVER walk backward across the step into an earlier pause!
  const backtrackToTruePlateauEnd = (dipIdx, prevEndIdx) => {
    const hardFloor = Math.max(4, prevEndIdx >= 0 ? prevEndIdx + 10 : 4, dipIdx - 4);
    const steadyVo2Slice = vo2s.slice(Math.max(0, dipIdx - 8), Math.max(1, dipIdx - 1));
    const platVo2 = upperPlateauRef(steadyVo2Slice);

    const steadyHrSlice = hrs.slice(Math.max(0, dipIdx - 7), Math.max(1, dipIdx - 2)).filter((v) => v !== null);
    const platHr = medianNum(steadyHrSlice);

    let endIdx = dipIdx - 1;
    while (endIdx > hardFloor) {
      const vc = vo2s[endIdx];
      const vp = vo2s[endIdx - 1];
      const vn = endIdx + 1 < n ? vo2s[endIdx + 1] : 0;
      const hc = hrs[endIdx];

      // 1) Already dropped below 95% of the step's robust plateau reference (avoids trailing into pause roll-off)
      const belowPlateau = platVo2 > 1000 && vc < platVo2 * 0.95;

      // 2) HR has already dropped >= 4 bpm below the end-of-step median HR AND is actively falling
      const hrDropping =
        platHr !== null &&
        hc !== null &&
        platHr - hc >= 4 &&
        (hrs[endIdx - 1] === null || hc < hrs[endIdx - 1]);

      // 3) Percentage-based Monotonic Washout Cliff Guard (works equally well for 50 kg and 95 kg athletes!):
      //    `vp -> vc -> vn` is continuously rolling downward into the pause valley (>= 2.5% then >= 4.5% of plateau)
      const dropPrevPct = platVo2 > 0 ? (vp - vc) / platVo2 : 0;
      const dropNextPct = platVo2 > 0 ? (vc - vn) / platVo2 : 0;
      const onWashoutSlope =
        platVo2 > 1000 &&
        ((dropPrevPct >= 0.025 && dropNextPct >= 0.045 && vc < platVo2 * 0.985) ||
         (dropNextPct >= 0.08 && vc < platVo2 * 0.975));

      if (belowPlateau || hrDropping || onWashoutSlope) {
        endIdx--;
      } else {
        break;
      }
    }

    return endIdx;
  };

  const detectedLocalEnds = [];
  let inDip = false;
  let currentDipRefVo2 = 0;

  for (let i = 7; i < n; i++) {
    const winVo2 = vo2s.slice(Math.max(0, i - 8), i);
    const platRef = upperPlateauRef(winVo2);
    const winHr = hrs.slice(Math.max(0, i - 8), Math.max(1, i - 1)).filter((v) => v !== null);
    const prevHrPeak = winHr.length ? Math.max(...winHr) : null;

    if (!inDip) {
      if (platRef <= 1350) continue;
      const vCur = vo2s[i];
      const vNxt = i + 1 < n ? vo2s[i + 1] : vCur;
      const hCur = hrs[i];

      // Ignore 1-sample breath-by-breath dips that immediately bounce back to >= 92% of plateau on the next 10s sample!
      if (i + 1 < n && vNxt >= platRef * 0.92) continue;

      const hrDropOk = prevHrPeak !== null && hCur !== null && prevHrPeak - hCur >= 8;
      const vo2DropWithHr = vCur < platRef * 0.85 && hrDropOk;
      const deepPauseDrop = vCur < platRef * 0.78 && vNxt < platRef * 0.88;
      const twoSampleValley = i + 1 < n && vCur < platRef * 0.84 && vNxt < platRef * 0.84;

      if (vo2DropWithHr || deepPauseDrop || twoSampleValley) {
        const prevEnd = detectedLocalEnds.length ? detectedLocalEnds[detectedLocalEnds.length - 1] : -1;
        const endIdx = backtrackToTruePlateauEnd(i, prevEnd);
        if (!detectedLocalEnds.length || endIdx - detectedLocalEnds[detectedLocalEnds.length - 1] >= 11) {
          detectedLocalEnds.push(endIdx);
          inDip = true;
          currentDipRefVo2 = platRef;
        }
      }
    } else if (vo2s[i] >= Math.max(1350, currentDipRefVo2 * 0.88)) {
      inDip = false;
    }
  }

  // Final step capture (after last pause, before end-of-test cooldown)
  const lastEnd = detectedLocalEnds.length ? detectedLocalEnds[detectedLocalEnds.length - 1] : 0;
  if (n - lastEnd >= 11) {
    const tailSlice = vo2s.slice(lastEnd + 4);
    const tailPlat = upperPlateauRef(tailSlice);
    if (tailPlat > 1450) {
      let bestWIdx = lastEnd + 4;
      let bestWSum = -1;
      for (let j = lastEnd + 4; j <= n - 3; j++) {
        const s3 = vo2s[j] + vo2s[j + 1] + vo2s[j + 2];
        if (s3 >= bestWSum) {
          bestWSum = s3;
          bestWIdx = j + 2;
        }
      }

      let finalEnd = bestWIdx;
      const tailPeakV = Math.max(...vo2s.slice(Math.max(0, bestWIdx - 2), bestWIdx + 1));
      while (finalEnd + 1 < n) {
        const k = finalEnd + 1;
        if (vo2s[k] < tailPlat * 0.95 || vo2s[k] < tailPeakV * 0.93) break;
        if (hrs[k] !== null && hrs[finalEnd] !== null && hrs[finalEnd] - hrs[k] >= 4) break;
        if (k + 1 < n && tailPlat > 0) {
          const dPrev = (vo2s[finalEnd] - vo2s[k]) / tailPlat;
          const dNext = (vo2s[k] - vo2s[k + 1]) / tailPlat;
          if ((dPrev >= 0.025 && dNext >= 0.045) || dNext >= 0.08) break;
        }
        finalEnd++;
      }

      if (finalEnd > lastEnd + 9 && finalEnd + 1 < n && tailPlat > 0) {
        const dPrevEnd = (vo2s[finalEnd - 1] - vo2s[finalEnd]) / tailPlat;
        const dNextEnd = (vo2s[finalEnd] - vo2s[finalEnd + 1]) / tailPlat;
        if ((dPrevEnd >= 0.025 && dNextEnd >= 0.045) || vo2s[finalEnd] < tailPlat * 0.95) {
          finalEnd--;
        }
      }

      if (finalEnd - lastEnd >= 9) {
        detectedLocalEnds.push(finalEnd);
      }
    }
  }

  let filteredEnds = detectedLocalEnds;
  if (detectedLocalEnds.length >= 6) {
    let lastLongStandingBreakAfterBlock = -1;
    for (let b = 0; b < Math.min(3, detectedLocalEnds.length - 4); b++) {
      const pauseStartIdx = detectedLocalEnds[b] + 1;
      const nextBlockEndIdx = detectedLocalEnds[b + 1];
      const betweenSlice = vo2s.slice(pauseStartIdx, Math.max(pauseStartIdx + 1, nextBlockEndIdx - 5));
      const lowRestSamples = betweenSlice.filter((v) => v > 0 && v < 900).length;
      if (lowRestSamples >= 6) lastLongStandingBreakAfterBlock = b;
    }
    if (lastLongStandingBreakAfterBlock >= 0 && detectedLocalEnds.length - (lastLongStandingBreakAfterBlock + 1) >= 4) {
      filteredEnds = detectedLocalEnds.slice(lastLongStandingBreakAfterBlock + 1);
    }
  }

  return filteredEnds.map((endLocalIdx, idx) => {
    const endSeq = series[endLocalIdx].seqRow;
    const startSeq = Math.max(series[0].seqRow, endSeq - 5);
    const ex = extractStepAveragesFromInnocor(innocor, startSeq, endSeq);
    return { stepIndex: idx + 1, fromRow: startSeq, toRow: endSeq, startTime: ex?.fromMmSs || "", endTime: ex?.toMmSs || "", ...ex };
  });
}

export function findRowRangeByEndTime(innocor, endTimeStr, windowSamples = 6, rangeOpts = {}) {
  const fullSeries = innocor?.series || [];
  const minSeq = Number(rangeOpts.minSeqRow) || 1;
  const maxSeq = Number(rangeOpts.maxSeqRow) || Infinity;
  const series = fullSeries.filter((s) => s.seqRow >= minSeq && s.seqRow <= maxSeq);
  if (!series.length) return null;
  const targetSec = timeToSeconds(endTimeStr);
  if (targetSec === null) return null;

  // If searching from start of file (minSeq <= 1), stop before any appended clock-reset recording so e.g. "03:00" matches Del 1 (#18) and never Del 2 (#147)!
  let searchLimit = series.length;
  if (minSeq <= 1) {
    for (let k = 18; k < series.length; k++) {
      const sp = series[k - 1]?.sec, sc = series[k]?.sec;
      if (typeof sp === "number" && typeof sc === "number" && sp >= 180 && sp - sc >= 40) {
        searchLimit = k;
        break;
      }
    }
  }

  let bestIdx = -1, bestDiff = Infinity;
  for (let i = 0; i < searchLimit; i++) {
    if (series[i].sec !== null) {
      const d = Math.abs(series[i].sec - targetSec);
      if (d < bestDiff) { bestDiff = d; bestIdx = i; }
    }
  }
  if (bestIdx < 0 || bestDiff > 35) return null;
  const toRow = series[bestIdx].seqRow;
  return { fromRow: Math.max(minSeq, toRow - (windowSamples - 1)), toRow };
}

export function extractStepAveragesFromInnocor(innocor, fromRow, toRow) {
  if (!innocor || !Array.isArray(innocor.series) || !innocor.series.length) return null;
  const f = Number(fromRow), t = Number(toRow);
  if (!Number.isFinite(f) || !Number.isFinite(t) || f < 1 || t < f) return null;
  const slice = innocor.series.filter((item) => item.seqRow >= f && item.seqRow <= t);
  if (!slice.length) return null;

  const avg = (k) => {
    const vals = slice.map((x) => x[k]).filter((v) => typeof v === "number" && Number.isFinite(v));
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };

  const vo2Vals = slice.map((x) => x.vo2Lmin).filter((v) => typeof v === "number" && Number.isFinite(v) && v > 0);
  let cvVo2Pct = null, vo2DriftMl = null;
  if (vo2Vals.length >= 2) {
    const mean = vo2Vals.reduce((a, b) => a + b, 0) / vo2Vals.length;
    const variance = vo2Vals.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (vo2Vals.length - 1);
    cvVo2Pct = (Math.sqrt(variance) / mean) * 100;
    const half = Math.floor(vo2Vals.length / 2);
    if (half >= 2) {
      const firstHalfMean = vo2Vals.slice(0, half).reduce((a, b) => a + b, 0) / half;
      const secondHalfMean = vo2Vals.slice(-half).reduce((a, b) => a + b, 0) / half;
      vo2DriftMl = (secondHalfMean - firstHalfMean) * 1000;
    }
  }

  const firstSec = slice[0].sec, lastSec = slice[slice.length - 1].sec;
  const durationSec = Number.isFinite(firstSec) && Number.isFinite(lastSec) && lastSec >= firstSec ? (lastSec - firstSec) + 10 : slice.length * 10;
  const isSteadyPlateau = Boolean(slice.length >= 5 && durationSec >= 45 && cvVo2Pct !== null && cvVo2Pct <= 5.0 && (vo2DriftMl === null || Math.abs(vo2DriftMl) <= 135));
  const hrVals = slice.map((x) => x.hr).filter((v) => typeof v === "number" && Number.isFinite(v) && v > 0);
  const hrAvg = hrVals.length ? Math.round(hrVals.reduce((a, b) => a + b, 0) / hrVals.length) : null;

  return {
    sampleCount: slice.length,
    durationSec,
    fromTime: slice[0].time,
    toTime: slice[slice.length - 1].time,
    fromMmSs: slice[0].mmss,
    toMmSs: slice[slice.length - 1].mmss,
    vo2Lmin: avg("vo2Lmin"),
    vco2Lmin: avg("vco2Lmin"),
    veLmin: avg("veLmin"),
    rf: avg("rf"),
    rq: avg("rq"),
    hrAvg,
    cvVo2Pct,
    vo2DriftMl,
    isSteadyPlateau
  };
}

// Smart 1-minute slicer for Running Max-Ramp AND Cycling 5-min All-Out!
// Never starts prematurely when the athlete puts the mask back on (0.9–1.4 L/min resting/light spin) — finds true All-Out / Ramp exercise onset!
export function autoSliceContinuousRampIntervals(innocor, rangeOpts = {}) {
  const fullSeries = innocor?.series || [];
  const minSeq = Number(rangeOpts.minSeqRow) || 1;
  const maxSeq = Number(rangeOpts.maxSeqRow) || Infinity;
  const isAllOut5Min = Boolean(rangeOpts.isAllOut5Min);
  const series = fullSeries.filter((s) => s.seqRow >= minSeq && s.seqRow <= maxSeq);
  if (series.length < 5) return [];

  const cleanV = (idx) => {
    const pt = series[idx];
    if (!pt || isMaskOffOrSpikeSample(pt, idx, series)) return 0;
    return typeof pt.vo2Lmin === "number" && Number.isFinite(pt.vo2Lmin) ? pt.vo2Lmin : 0;
  };

  // 1) Locate true physiological VO2 peak in this window (ignoring mask-off spikes!)
  let peakIdx = 0;
  let peakVo2 = 0;
  for (let i = 0; i < series.length; i++) {
    const v = cleanV(i);
    if (v >= peakVo2) {
      peakVo2 = v;
      peakIdx = i;
    }
  }
  if (peakVo2 <= 0.5) return [];

  // 2) Locate exact end of active maximal effort (`endWorkIdx`) right at the top plateau — NEVER stepping into the post-test VO2/HR drop!
  let peakLocalHr = 0;
  for (let h = Math.max(0, peakIdx - 3); h <= Math.min(series.length - 1, peakIdx + 2); h++) {
    const hrVal = series[h]?.hr;
    if (typeof hrVal === "number" && hrVal > peakLocalHr && hrVal < 235) peakLocalHr = hrVal;
  }

  let endWorkIdx = peakIdx;
  while (endWorkIdx + 1 < series.length) {
    const k = endWorkIdx + 1;
    // Stop immediately if mask-off / sensor spike occurs
    if (isMaskOffOrSpikeSample(series[k], k, series)) break;

    const curV = cleanV(endWorkIdx);
    const nxtV = cleanV(k);

    // Must remain on genuine VO2max plateau (>= 93% of peakVo2, not 85% halfway down recovery!)
    if (nxtV < peakVo2 * 0.93) break;

    // Stop if Heart Rate has already started dropping (>= 3 bpm below peak HR)
    const nxtHr = series[k]?.hr;
    if (peakLocalHr > 0 && typeof nxtHr === "number" && nxtHr > 40 && (peakLocalHr - nxtHr >= 3)) {
      break;
    }

    // Lookahead Cliff Guard: if VO2 is already bending downward at `k` AND `k + 1` plunges into cooldown (< 88% of peak, > 0.28 L/min drop, or mask-off spike),
    // then `k` is already the first post-stop washout sample — stop at `endWorkIdx`!
    const hasNextAfter = k + 1 < series.length;
    const nextAfterIsSpike = hasNextAfter && isMaskOffOrSpikeSample(series[k + 1], k + 1, series);
    const after1V = hasNextAfter ? cleanV(k + 1) : 0;
    const isRollingIntoCliff =
      (curV - nxtV >= 0.08) &&
      (!hasNextAfter || nextAfterIsSpike || after1V < peakVo2 * 0.88 || (nxtV - after1V >= 0.28));

    if (isRollingIntoCliff) break;

    endWorkIdx++;
  }

  // 3) Locate TRUE exercise surge onset (`surgeOnsetIdx`), skipping mask-fitting & light resting spin!
  // During mask-fitting / sitting / light spin after pause, VO2 typically hovers around 0.4–1.45 L/min (< 36% of peakVo2).
  // Once the All-Out or Max-Ramp actually begins, VO2 surges steeply past ~45% of peakVo2!
  const activeThreshold = Math.max(1.55, peakVo2 * 0.44);
  const lowRestCeiling = Math.max(1.38, peakVo2 * 0.34);

  let firstActiveIdx = 0;
  while (firstActiveIdx < peakIdx && cleanV(firstActiveIdx) < activeThreshold) {
    firstActiveIdx++;
  }

  // Walk backward from `firstActiveIdx` down the steep climb until VO2 hits the flat pre-start baseline (max 2-3 samples = ~15-20s transit delay)
  let surgeOnsetIdx = firstActiveIdx;
  while (surgeOnsetIdx > 0 && (firstActiveIdx - surgeOnsetIdx) < 3) {
    const prevVal = cleanV(surgeOnsetIdx - 1);
    const curVal = cleanV(surgeOnsetIdx);
    // Stop walking back if previous sample was flat or below resting ceiling
    if (prevVal <= 0.25 || (prevVal < lowRestCeiling && curVal - prevVal < 0.22)) {
      break;
    }
    surgeOnsetIdx--;
  }

  let startIdx = surgeOnsetIdx;

  // 4) Special precision lock for Cycling 5-min All-Out (`isAllOut5Min = true`):
  // The protocol is fixed at 5 minutes (300s = 5 × 60s ending at `endWorkIdx`).
  // Check 300s before `endWorkIdx`: if the rider rode a full ~5-min effort (so 300s back aligns near `surgeOnsetIdx` without sitting in dead rest),
  // anchor exact 5 × 1-minute intervals (`Min 0–1` .. `Min 4–5`)!
  if (isAllOut5Min) {
    const endSec = series[endWorkIdx]?.sec;
    let back5MinIdx = Math.max(0, endWorkIdx - 29); // 30 samples of 10s = 300s
    if (typeof endSec === "number") {
      const targetStartSec = endSec - 290; // inclusive 30 samples: [t, t+290] = 300s
      let bestD = Infinity;
      for (let k = 0; k <= endWorkIdx; k++) {
        if (typeof series[k]?.sec === "number") {
          const d = Math.abs(series[k].sec - targetStartSec);
          if (d < bestD) { bestD = d; back5MinIdx = k; }
        }
      }
    }
    // Check if samples right after `back5MinIdx` are dead rest (meaning athlete stopped early, e.g. 3.5 min all-out)
    const earlyCheckEnd = Math.min(endWorkIdx, back5MinIdx + 4);
    const earlySliceMaxVo2 = Math.max(...Array.from({ length: earlyCheckEnd - back5MinIdx + 1 }, (_, o) => cleanV(back5MinIdx + o)));
    const back5IsDeadRest = (surgeOnsetIdx - back5MinIdx >= 5) && earlySliceMaxVo2 < lowRestCeiling;

    if (!back5IsDeadRest) {
      startIdx = back5MinIdx;
    }

    // Build up to 5 clean 1-minute intervals (`Min 0–1` .. `Min 4–5`) from `startIdx` to `endWorkIdx`
    const totalSpanSamples = endWorkIdx - startIdx + 1;
    const numMins = Math.max(1, Math.min(5, Math.round(totalSpanSamples / 6)));
    const slices5 = [];
    for (let m = 0; m < numMins; m++) {
      const bStart = startIdx + Math.round((m * totalSpanSamples) / numMins);
      const bEnd = m === numMins - 1
        ? endWorkIdx
        : Math.max(bStart, startIdx + Math.round(((m + 1) * totalSpanSamples) / numMins) - 1);
      if (bStart > endWorkIdx) break;
      const fromSeq = series[bStart].seqRow;
      const toSeq = series[Math.min(endWorkIdx, bEnd)].seqRow;
      const ex = extractStepAveragesFromInnocor(innocor, fromSeq, toSeq);
      slices5.push({
        stepIndex: m + 1,
        name: `Min ${m}–${m + 1}`,
        defaultIncline: 0,
        fromRow: fromSeq,
        toRow: toSeq,
        startTime: ex?.fromMmSs || "",
        endTime: ex?.toMmSs || "",
        ...ex
      });
    }
    return slices5;
  }

  // Standard Running Max-Ramp (1-minute contiguous slices from `startIdx` to `endWorkIdx`)
  const maxSlices = Number(rangeOpts.maxMinutes) || 12;
  const slices = [];
  let cur = startIdx, minNum = 1;
  while (cur <= endWorkIdx && slices.length < maxSlices) {
    if (endWorkIdx - cur + 1 < 3 && slices.length > 0) break;
    let blockEnd = Math.min(endWorkIdx, cur + 5);
    if (typeof series[cur]?.sec === "number") {
      const targetBlockEndSec = series[cur].sec + 50;
      let bIdx = cur;
      while (bIdx + 1 <= endWorkIdx && typeof series[bIdx + 1]?.sec === "number" && series[bIdx + 1].sec <= targetBlockEndSec + 4) {
        bIdx++;
      }
      if (bIdx >= cur + 2) blockEnd = bIdx;
    }
    const fromSeq = series[cur].seqRow;
    const toSeq = series[blockEnd].seqRow;
    const ex = extractStepAveragesFromInnocor(innocor, fromSeq, toSeq);
    const stdIncline = minNum <= 2 ? 0 : minNum - 1;
    slices.push({
      stepIndex: minNum,
      name: `Min ${minNum - 1}–${minNum}`,
      defaultIncline: stdIncline,
      fromRow: fromSeq,
      toRow: toSeq,
      startTime: ex?.fromMmSs || "",
      endTime: ex?.toMmSs || "",
      ...ex
    });
    cur = blockEnd + 1;
    minNum++;
  }
  return slices;
}

// Detect mask-removal or mixing-chamber artifact spikes (e.g. VO2 jumping to 10–26 L/min when mask is taken off at end of test!)
export function isMaskOffOrSpikeSample(pt, idx, series) {
  if (!pt || typeof pt.vo2Lmin !== "number" || !Number.isFinite(pt.vo2Lmin)) return false;
  const v = pt.vo2Lmin;
  // 1) Absolute human physiological ceiling (> 8.8 L/min is impossible human VO2; mask-off spikes often hit 9–30 L/min)
  if (v > 8.8) return true;
  if (v <= 0.08) return true;

  // 2) Contextual sudden single-sample spike (e.g. recovery had dropped to ~1.2 L/min and suddenly jumps > 2.2x in 10s, or isolated 1-2 sample tower)
  const prev1 = idx > 0 ? series[idx - 1]?.vo2Lmin : null;
  const prev2 = idx > 1 ? series[idx - 2]?.vo2Lmin : null;
  const next1 = idx + 1 < series.length ? series[idx + 1]?.vo2Lmin : null;
  const localNeighbors = [prev2, prev1, next1].filter((x) => typeof x === "number" && x > 0.15 && x <= 8.5);

  if (localNeighbors.length >= 1) {
    const neighborMed = localNeighbors.sort((a, b) => a - b)[Math.floor(localNeighbors.length / 2)];
    // Sudden jump of > +1.6 L/min AND > 1.85x neighbor (classic mask-off air-flush spike during cooldown)
    if (v - neighborMed > 1.6 && v > neighborMed * 1.85) return true;
  }

  // 3) Implausible gas ratio / extreme RQ artifact during mask detachment
  if (typeof pt.rq === "number" && (pt.rq < 0.45 || pt.rq > 1.85) && v > 3.0) return true;
  if (typeof pt.veLmin === "number" && pt.veLmin > 0 && v > 2.5 && (pt.veLmin / v < 11 || pt.veLmin / v > 95)) return true;

  return false;
}

export function findPeakVo2Window(innocor, count = 3, rangeOpts = {}) {
  const fullSeries = innocor?.series || [];
  const minSeq = Number(rangeOpts.minSeqRow) || 1;
  const maxSeq = Number(rangeOpts.maxSeqRow) || Infinity;
  const series = fullSeries.filter((s) => s.seqRow >= minSeq && s.seqRow <= maxSeq);
  if (series.length < count) return null;

  // Flag mask-off / sensor spike samples across the full series so VO2max NEVER lands on a mask-removal spike!
  const spikeSeqSet = new Set();
  fullSeries.forEach((pt, idx) => {
    if (isMaskOffOrSpikeSample(pt, idx, fullSeries)) spikeSeqSet.add(pt.seqRow);
  });

  // Also detect if exercise clearly ended earlier (sustained >=30s recovery drop below 55% of physiological peak) so post-test mask-off noise is ignored
  const cleanPhysVo2s = series.filter((s) => !spikeSeqSet.has(s.seqRow) && typeof s.vo2Lmin === "number" && s.vo2Lmin > 0).map((s) => s.vo2Lmin);
  const physPeak = cleanPhysVo2s.length ? Math.max(...cleanPhysVo2s) : 0;

  let effectiveEndIdx = series.length - 1;
  if (physPeak > 1.5 && series.length >= 12) {
    // Find last index where at least 2 consecutive clean samples are >= 72% of physPeak (active heavy exercise before cooldown/mask-off)
    for (let i = series.length - 2; i >= 2; i--) {
      const a = series[i], b = series[i + 1];
      if (!spikeSeqSet.has(a.seqRow) && !spikeSeqSet.has(b.seqRow) && (a.vo2Lmin || 0) >= physPeak * 0.72 && (b.vo2Lmin || 0) >= physPeak * 0.68) {
        effectiveEndIdx = Math.min(series.length - 1, i + 2);
        break;
      }
    }
  }

  let bestAvg = -1, bestStart = 0;
  for (let i = 0; i <= effectiveEndIdx - count + 1; i++) {
    const sub = series.slice(i, i + count);
    if (
      sub.every(
        (s) =>
          typeof s.vo2Lmin === "number" &&
          s.vo2Lmin > 0 &&
          !spikeSeqSet.has(s.seqRow)
      )
    ) {
      // Check window internal consistency (reject window if max - min > 1.45 L/min, which indicates an edge spike)
      const vals = sub.map((s) => s.vo2Lmin);
      if (Math.max(...vals) - Math.min(...vals) > 1.45) continue;
      const mean = vals.reduce((a, b) => a + b, 0) / count;
      if (mean > bestAvg) { bestAvg = mean; bestStart = i; }
    }
  }

  // Fallback if every window was rejected
  if (bestAvg < 0) {
    for (let i = 0; i <= series.length - count; i++) {
      const sub = series.slice(i, i + count);
      if (sub.every((s) => typeof s.vo2Lmin === "number" && s.vo2Lmin > 0 && s.vo2Lmin <= 8.8)) {
        const mean = sub.reduce((a, b) => a + b.vo2Lmin, 0) / count;
        if (mean > bestAvg) { bestAvg = mean; bestStart = i; }
      }
    }
  }
  if (bestAvg < 0) return null;

  const activeSlice = series.slice(0, effectiveEndIdx + 1).filter((s) => !spikeSeqSet.has(s.seqRow));
  const fromRow = series[bestStart].seqRow;
  const toRow = series[bestStart + count - 1].seqRow;
  const maxHrInSeries = activeSlice.reduce((m, s) => (s.hr && s.hr < 235 && s.hr > m ? s.hr : m), 0) || null;
  const maxRqInSeries = activeSlice.reduce((m, s) => (s.rq && s.rq < 1.45 && s.rq > m ? s.rq : m), 0) || null;
  return {
    fromRow,
    toRow,
    ...extractStepAveragesFromInnocor(innocor, fromRow, toRow),
    peakSeriesHr: maxHrInSeries,
    peakSeriesRq: maxRqInSeries
  };
}
