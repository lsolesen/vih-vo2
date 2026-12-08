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
  // Matches e.g. "VIH E24. Jonas, Thomsen, Jonas" or "Thomsen, Jonas"
  const s = String(lineStr || "").trim();
  if (!s || s.length > 90 || /\d{1,2}:\d{2}/.test(s) || /^(samples|signals|date|time)\b/i.test(s)) return null;

  let groupTag = "";
  let rest = s;
  const grpMatch = s.match(/^([A-ZÆØÅ]{2,6}\s+[EFV]\d{2,4})[.:\s-]+(.*)$/i);
  if (grpMatch) {
    groupTag = grpMatch[1].trim();
    rest = grpMatch[2].trim();
  }

  const parts = rest.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3) {
    // e.g. "Jonas, Thomsen, Jonas" -> Efternavn = parts[1], Fornavn = parts[2]
    return { fornavn: parts[2], efternavn: parts[1], groupTag };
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

export function parseInnocorRows(rows, fileName = "innocor-data", extraMetaRows = []) {
  const metaMap = {};
  let bbbSubject = null;
  let isLegacyBbbFormat = false;

  const scanRowForMeta = (r, rowIdx = 99) => {
    if (!Array.isArray(r)) return;
    const nonEmpty = r.map((x) => String(x ?? "").trim().replace(/^"+|"+$/g, "")).filter(Boolean);
    if (!nonEmpty.length) return;

    // Check first 3 lines for BBBtable subject line ("VIH E24. Jonas, Thomsen, Jonas")
    if (rowIdx <= 3 && !bbbSubject && nonEmpty.length <= 3) {
      const joined = nonEmpty.join(", ");
      if (joined.includes(",") || /^VIH\s+/i.test(joined)) {
        const cand = parseBbbSubjectHeaderLine(joined);
        if (cand) bbbSubject = cand;
      }
    }

    // Handle single-cell space-separated BBBtable metadata like "Date 11-09-2024" or "Samples 228"
    if (nonEmpty.length === 1) {
      const mKv = nonEmpty[0].match(/^(Date|Time|Samples|Signals)\s+(.+)$/i);
      if (mKv) {
        const kNorm = mKv[1].charAt(0).toUpperCase() + mKv[1].slice(1).toLowerCase();
        if (metaMap[kNorm] === undefined) metaMap[kNorm] = mKv[2].trim();
        if (kNorm === "Samples" || kNorm === "Signals") isLegacyBbbFormat = true;
      }
    }

    for (let c = 0; c < Math.min(r.length - 1, 16); c++) {
      const key = String(r[c] ?? "").trim().replace(/^"+|"+$/g, "");
      if (!key) continue;
      // Avoid overwriting metaMap["Time"] with the table header row ("Time | Load | HR...")
      if (key === "Time" && r.some((cell) => /^(vo2|vco2|resp\.freq\.|load)$/i.test(String(cell ?? "").trim()))) {
        continue;
      }
      if (KNOWN_META_KEYS.has(key) && metaMap[key] === undefined) {
        const val = r[c + 1];
        if (val !== undefined && val !== null && String(val).trim() !== "") {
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

  return {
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
}

function extractTextFromGoogleKixBinary(rawStr) {
  // If user dragged a local/exported Google Docs Kix binary file (like BBBtable_... from Google Drive), extract clean lines!
  if (!rawStr.includes("application/vnd.google-apps.kix") && !/Time\tLoad\tHR\tResp\.Freq\./i.test(rawStr)) {
    return rawStr;
  }
  const out = [];
  const patterns = /([A-ZÆØÅ]{2,6}\s+[EFV]\d{2,4}\.[^\n\r"\\\x00-\x1f]+|Samples\t\d+|Signals\t\d+|Date\t[\d./-]+|Time\t[\d:]+|Time\tLoad\tHR[^\n\r"\\\x00-\x08\x0b-\x1f]+|\d{1,3}:\d{2}\s*min\t[^\n\r"\\\x00-\x08\x0b-\x1f]+)/g;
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
    }
  }

  const text = await file.text();
  return parseInnocorCsv(text, name);
}

// Smart importer for pasting Excel / old spreadsheet columns or tables with explicit mode & Danish decimal safety!
export function parsePastedStepsFromOldSheet(rawText, existingSteps = [], modality = "running", weightKg = 75, pasteMode = "auto") {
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
export function autoDetectStepIntervals(innocor) {
  const series = innocor?.series || [];
  if (series.length < 10) return [];

  const vo2s = series.map((s) => (s.vo2Lmin || 0) * 1000);
  const hrs = series.map((s) => (typeof s.hr === "number" ? s.hr : null));
  const n = vo2s.length;
  const detectedEnds = [];
  let inDip = false;

  for (let i = 5; i < n; i++) {
    const winVo2 = vo2s.slice(Math.max(0, i - 7), i);
    const prevPeak = Math.max(...winVo2);
    const winHr = hrs.slice(Math.max(0, i - 7), i).filter((v) => v !== null);
    const prevHrPeak = winHr.length ? Math.max(...winHr) : null;

    const vo2DropMod = prevPeak > 1600 && vo2s[i] < prevPeak * 0.84;
    const hrDrop = prevHrPeak !== null && hrs[i] !== null && (prevHrPeak - hrs[i] >= 10);
    const deepVo2Drop = prevPeak > 1600 && vo2s[i] < prevPeak * 0.79;

    if (!inDip && ((vo2DropMod && hrDrop) || deepVo2Drop)) {
      let endIdx = i - 1;
      while (
        endIdx > 2 &&
        (vo2s[endIdx] < prevPeak * 0.91 ||
          (prevHrPeak !== null && hrs[endIdx] !== null && prevHrPeak - hrs[endIdx] >= 6))
      ) {
        endIdx--;
      }
      const seqEnd = endIdx + 1;
      if (!detectedEnds.length || seqEnd - detectedEnds[detectedEnds.length - 1] >= 12) {
        detectedEnds.push(seqEnd);
      }
      inDip = true;
    } else if (inDip && vo2s[i] > prevPeak * 0.91) {
      inDip = false;
    }
  }

  // Capture final completed step at the end of the file if cooldown was cut short
  const lastEnd = detectedEnds.length ? detectedEnds[detectedEnds.length - 1] : 0;
  if (n - lastEnd >= 14) {
    let bestRel = 0;
    for (let j = 1; j < n - lastEnd; j++) {
      if (vo2s[lastEnd + j] > vo2s[lastEnd + bestRel]) bestRel = j;
    }
    const candSeq = lastEnd + bestRel + 1;
    if (vo2s[lastEnd + bestRel] > 1800 && candSeq - lastEnd >= 12) {
      detectedEnds.push(candSeq);
    }
  }

  // Smart Warmup Filter: In old BBBtable / protocol recordings where warmup + standing briefing (e.g. >70s rest with VO2 < 0.90 L/min)
  // was recorded in the same file before >= 4 progressive test intervals, automatically skip the warmup blocks before the standing rest!
  let filteredEnds = detectedEnds;
  if (detectedEnds.length >= 6) {
    let lastLongStandingBreakAfterBlock = -1;
    for (let b = 0; b < Math.min(3, detectedEnds.length - 4); b++) {
      const pauseStartIdx = detectedEnds[b]; // 0-based index right after block end
      const nextBlockEndIdx = detectedEnds[b + 1] - 1;
      const betweenSlice = vo2s.slice(pauseStartIdx, Math.max(pauseStartIdx + 1, nextBlockEndIdx - 5));
      const lowRestSamples = betweenSlice.filter((v) => v > 0 && v < 900).length;
      if (lowRestSamples >= 6) { // >= 60 seconds of standing rest (< 0.90 L/min)
        lastLongStandingBreakAfterBlock = b;
      }
    }
    if (lastLongStandingBreakAfterBlock >= 0 && detectedEnds.length - (lastLongStandingBreakAfterBlock + 1) >= 4) {
      filteredEnds = detectedEnds.slice(lastLongStandingBreakAfterBlock + 1);
    }
  }

  return filteredEnds.map((endSeq, idx) => {
    const startSeq = Math.max(1, endSeq - 5);
    const ex = extractStepAveragesFromInnocor(innocor, startSeq, endSeq);
    return {
      stepIndex: idx + 1,
      fromRow: startSeq,
      toRow: endSeq,
      startTime: ex?.fromMmSs || "",
      endTime: ex?.toMmSs || "",
      ...ex
    };
  });
}

export function findRowRangeByEndTime(innocor, endTimeStr, windowSamples = 6) {
  const series = innocor?.series || [];
  if (!series.length) return null;
  const targetSec = timeToSeconds(endTimeStr);
  if (targetSec === null) return null;

  let bestIdx = -1, bestDiff = Infinity;
  for (let i = 0; i < series.length; i++) {
    if (series[i].sec !== null) {
      const d = Math.abs(series[i].sec - targetSec);
      if (d < bestDiff) { bestDiff = d; bestIdx = i; }
    }
  }
  if (bestIdx < 0 || bestDiff > 35) return null;
  const toRow = series[bestIdx].seqRow;
  return { fromRow: Math.max(1, toRow - (windowSamples - 1)), toRow };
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
  let cvVo2Pct = null;
  let vo2DriftMl = null;
  if (vo2Vals.length >= 2) {
    const mean = vo2Vals.reduce((a, b) => a + b, 0) / vo2Vals.length;
    const variance = vo2Vals.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (vo2Vals.length - 1);
    cvVo2Pct = (Math.sqrt(variance) / mean) * 100;

    // Compare first half vs second half of the window to verify absence of steep upward VO2 drift
    const half = Math.floor(vo2Vals.length / 2);
    if (half >= 2) {
      const firstHalfMean = vo2Vals.slice(0, half).reduce((a, b) => a + b, 0) / half;
      const secondHalfMean = vo2Vals.slice(-half).reduce((a, b) => a + b, 0) / half;
      vo2DriftMl = (secondHalfMean - firstHalfMean) * 1000;
    }
  }

  const firstSec = slice[0].sec;
  const lastSec = slice[slice.length - 1].sec;
  const durationSec = Number.isFinite(firstSec) && Number.isFinite(lastSec) && lastSec >= firstSec
    ? (lastSec - firstSec) + 10
    : slice.length * 10;

  // True steady-state plateau: at least 60s (>= 6 x 10s samples), CV% <= 5.0%, and |drift| <= 135 mL/min
  const isSteadyPlateau = Boolean(
    slice.length >= 6 &&
    durationSec >= 55 &&
    cvVo2Pct !== null &&
    cvVo2Pct <= 5.0 &&
    (vo2DriftMl === null || Math.abs(vo2DriftMl) <= 135)
  );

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

// Continuous 1-minute slicer for Max-Ramp tests (no pauses -> tight contiguous columns side-by-side!)
export function autoSliceContinuousRampIntervals(innocor) {
  const series = innocor?.series || [];
  if (series.length < 6) return [];

  // Find active work start (skip any sitting rest < 1.0 L/min at very start) and stop right at peak/exhaustion before cooldown drop
  let startIdx = 0;
  while (startIdx < series.length - 6 && (series[startIdx].vo2Lmin || 0) < 0.95) {
    startIdx++;
  }

  let peakIdx = startIdx;
  for (let i = startIdx; i < series.length; i++) {
    if ((series[i].vo2Lmin || 0) >= (series[peakIdx].vo2Lmin || 0)) {
      peakIdx = i;
    }
  }
  // Include up to exhaustion point (before VO2 drops below 86% of peak during recovery)
  let endWorkIdx = peakIdx;
  const peakVo2 = series[peakIdx].vo2Lmin || 0;
  while (endWorkIdx + 1 < series.length && (series[endWorkIdx + 1].vo2Lmin || 0) >= peakVo2 * 0.88) {
    endWorkIdx++;
  }

  const slices = [];
  let cur = startIdx;
  let minNum = 1;
  while (cur <= endWorkIdx) {
    const remaining = endWorkIdx - cur + 1;
    if (remaining < 3 && slices.length > 0) {
      // Merge trailing 10-20s into final stage or stop cleanly
      break;
    }
    const blockEnd = Math.min(endWorkIdx, cur + 5); // 6 samples = 60s contiguous block!
    const fromSeq = series[cur].seqRow;
    const toSeq = series[blockEnd].seqRow;
    const ex = extractStepAveragesFromInnocor(innocor, fromSeq, toSeq);
    // Standard running ramp incline: Min 1 (0-1'): 0%, Min 2 (1-2'): 0%, Min 3 (2-3'): 2%, Min 4 (3-4'): 3%, Min 5+: +1%/min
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

export function findPeakVo2Window(innocor, count = 3) {
  const series = innocor?.series || [];
  if (series.length < count) return null;
  let bestAvg = -1, bestStart = 0;
  for (let i = 0; i <= series.length - count; i++) {
    const sub = series.slice(i, i + count);
    if (sub.every((s) => typeof s.vo2Lmin === "number" && s.vo2Lmin > 0)) {
      const mean = sub.reduce((a, b) => a + b.vo2Lmin, 0) / count;
      if (mean > bestAvg) { bestAvg = mean; bestStart = i; }
    }
  }
  if (bestAvg < 0) return null;
  const fromRow = series[bestStart].seqRow;
  const toRow = series[bestStart + count - 1].seqRow;
  const maxHrInSeries = series.reduce((m, s) => (s.hr && s.hr > m ? s.hr : m), 0) || null;
  const maxRqInSeries = series.reduce((m, s) => (s.rq && s.rq < 1.45 && s.rq > m ? s.rq : m), 0) || null;
  return {
    fromRow,
    toRow,
    ...extractStepAveragesFromInnocor(innocor, fromRow, toRow),
    peakSeriesHr: maxHrInSeries,
    peakSeriesRq: maxRqInSeries
  };
}
