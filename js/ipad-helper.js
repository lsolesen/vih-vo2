// js/ipad-helper.js — Isolated QR iPad Helper Mode (#ipad=...) v71
// Includes: zero-flash boot, compact connection icon, toggleable standalone stopwatch with 30s pre-end warning,
// default-closed HR column toggle, instant touch Time Quick-Picker, highlighted Submax incline,
// non-overwriting auto-EndTime, locked Start-Now when filled, and Running Max-Ramp Incline (%) entry mode.
import { generateQrSvg } from "./qr-svg.js";
import { getFirestoreForLiveCapture, getCloudState } from "./cloud-sync.js";
import { findRowRangeByEndTime, extractStepAveragesFromInnocor } from "./innocor-parser.js";
import { findProtocolMeta, parseAthleteTags, DEFAULT_CATEGORIES, DEFAULT_LAB_SETTINGS } from "./storage.js";

const LIVE_COLLECTION = "vo2_live_captures";
const IPAD_BACKUPS_KEY = "vo2_ipad_local_backups_v1";
const HOST_SESSIONS_KEY = "vo2_host_live_sessions_v1";
const PUBLIC_BASE_URL_KEY = "vo2_ipad_public_base_url";
const SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours auto-expiry for temporary cloud docs

let hostUnsubscribeMap = new Map(); // sessionId -> unsubscribe fn
let activeHostModalSessionId = null;
let hostModalStatusCallback = null;

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function numOrNull(v) {
  if (v === "" || v === null || v === undefined) return null;
  const n = Number(String(v).replace(",", ".").trim());
  return Number.isFinite(n) ? n : null;
}

export function parseFlexibleMmSsToSec(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const colonMatch = s.match(/^(\d{1,3})[:.](\d{1,2})$/);
  if (colonMatch) {
    const m = Number(colonMatch[1]);
    const sec = Number(colonMatch[2]);
    if (sec < 60) return m * 60 + sec;
  }
  if (/^\d{3,4}$/.test(s)) {
    const m = Number(s.slice(0, -2));
    const sec = Number(s.slice(-2));
    if (sec < 60) return m * 60 + sec;
  }
  if (/^\d{1,2}$/.test(s)) {
    return Number(s) * 60;
  }
  return null;
}

export function secToMmSs(totalSec) {
  if (typeof totalSec !== "number" || !Number.isFinite(totalSec) || totalSec < 0) return "";
  const rounded = Math.round(totalSec);
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function randomSessionId() {
  const chars = "abcdefghijkmnpqrstuvwxyz23456789";
  const arr = new Uint8Array(24);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < 24; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  return "cap_" + Array.from(arr, (b) => chars[b % chars.length]).join("");
}

// ==============================================================================
// URL HASH DETECTION FOR IPAD HELPER MODE
// ==============================================================================
export function parseIpadHash(hashStr = window.location.hash) {
  const h = String(hashStr || "").replace(/^#/, "");
  if (!h.startsWith("ipad=")) return null;
  const params = new URLSearchParams(h);
  const sessionId = (params.get("ipad") || "").trim();
  const projectId = (params.get("p") || "").trim();
  const apiKey = (params.get("k") || "").trim();
  if (!sessionId || !projectId || !apiKey) return null;
  return { sessionId, projectId, apiKey };
}

export function isIpadHelperMode() {
  return Boolean(parseIpadHash());
}

export function buildFirestoreLiveCaptureRuleSnippet(hostAuthExpr = "true") {
  return `    match /${LIVE_COLLECTION}/{sessionId} {
      allow list: if false;
      allow get: if true;
      allow create, delete: if ${hostAuthExpr};
      allow update: if ${hostAuthExpr}
        || (resource.data.status == "open" && request.resource.data.status in ["open", "locked"])
        || (resource.data.status == "wiped" && request.resource.data.status == "wiped");
    }`;
}

// ==============================================================================
// HOST PC SIDE: CREATE / SYNC / LOCK / FORCE-WIPE LIVE CAPTURE
// ==============================================================================
function loadHostSessionsLog() {
  try {
    const raw = localStorage.getItem(HOST_SESSIONS_KEY);
    return Array.isArray(JSON.parse(raw)) ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveHostSessionsLog(list) {
  try {
    localStorage.setItem(HOST_SESSIONS_KEY, JSON.stringify(list.slice(-60)));
  } catch {}
}

function trackHostSession(sessionId, expiresAt) {
  const list = loadHostSessionsLog().filter((x) => x.sessionId !== sessionId);
  list.push({ sessionId, expiresAt });
  saveHostSessionsLog(list);
}

export async function cleanupExpiredLiveCaptures() {
  const list = loadHostSessionsLog();
  if (!list.length) return;
  const now = Date.now();
  const expired = list.filter((x) => (Number(x.expiresAt) || 0) < now);
  if (!expired.length) return;

  const { sdk, db } = await getFirestoreForLiveCapture();
  if (!sdk || !db) return;

  const remaining = list.filter((x) => (Number(x.expiresAt) || 0) >= now);
  for (const item of expired) {
    try {
      const ref = sdk.doc(db, LIVE_COLLECTION, item.sessionId);
      const snap = await sdk.getDoc(ref);
      if (snap.exists()) {
        const d = snap.data();
        if (d?.status === "wiped" && !d?.wipedAck && now < (Number(d.wipedAt) || 0) + 7 * 86400000) {
          remaining.push(item);
          continue;
        }
        await sdk.deleteDoc(ref);
      }
    } catch {}
  }
  saveHostSessionsLog(remaining);
}

function formatDobDanish(rawDob) {
  const s = String(rawDob || "").trim();
  if (!s) return "";
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return s;
}

function buildProtocolInfoForIpad(test, steps, maxPhaseSteps) {
  const isCycling = test.modality === "cycling";
  const tpl = findProtocolMeta(test.modality, test.templateKey);
  const isPureMax = test.protocolType === "vo2_max";
  const isPureRunningMax = !isCycling && isPureMax;
  const isCombined = Boolean(
    test.protocolType === "combined_submax_max" ||
    test.templateKey === "run_combined" ||
    test.templateKey === "cycle_combined"
  );
  const unit = isCycling ? "W" : "km/t";
  const protocolLabel = tpl?.label || (isCombined ? "Kombineret Submax + Max" : isPureMax ? "Maksimal Rampetest (VO2max)" : test.isMaxTest ? "Trappetest til Max" : "Submax trappetest");

  let stepTrackSummary = "";
  if (isPureRunningMax) {
    const spd = steps[0]?.intensity ? `${steps[0].intensity} km/t` : "Fast fart";
    const incList = steps.slice(0, 8).map((s, i) => `${i}–${i + 1}': ${s.inclinePct ?? 0}%`).join(" → ");
    stepTrackSummary = `Fast ${spd} · Hældningsrampe uden pauser (${incList}${steps.length > 8 ? " …" : ""})`;
  } else {
    const durMin = Number(test.stepDurationMin) || (isCycling ? 4 : 3);
    const pauseTxt = isCycling ? "ingen laktatpauser" : `${Number(test.lactateSampleSec) ?? 30}s laktatpause`;
    const incTxt = !isCycling ? ` · ${Number(test.fixedInclinePct) || 0}% båndhældning` : "";
    const vals = steps.slice(0, 8).map((s) => (s.intensity !== null && s.intensity !== undefined ? `${s.intensity}` : "?")).join(" → ");
    stepTrackSummary = `${steps.length} × ${durMin} min trin (${vals ? `${vals} ${unit}` : unit}) · ${pauseTxt}${incTxt}`;
    if (isCombined && !isCycling && maxPhaseSteps.length) {
      const rSpd = maxPhaseSteps[0]?.intensity ? `${maxPhaseSteps[0].intensity} km/t` : "fast fart";
      stepTrackSummary += `  |  Del 2 Max-Rampe: ${rSpd} + stigende % hældning/min`;
    } else if (isCombined && isCycling) {
      stepTrackSummary += `  |  Del 2: 5 min All-Out + Del 3: Peak Power`;
    }
  }

  return { protocolLabel, protocolSummary: stepTrackSummary };
}

function buildSkeletonFromTest(test, athlete, labSettings = null) {
  const isCycling = test.modality === "cycling";
  const isPureMax = test.protocolType === "vo2_max";
  const isPureRunningMax = !isCycling && isPureMax;
  const isCombined = Boolean(
    test.protocolType === "combined_submax_max" ||
    test.templateKey === "run_combined" ||
    test.templateKey === "cycle_combined"
  );

  const stepDurMin = isPureRunningMax
    ? 1
    : (Number(test.stepDurationMin) || (isCycling ? 4 : 3));
  const stepDurSec = Math.round(stepDurMin * 60);
  const lacPauseSec = isCycling || isPureRunningMax ? 0 : (Number(test.lactateSampleSec) ?? 30);
  const fixedInclinePct = isCycling ? 0 : (numOrNull(test.fixedInclinePct) ?? 0);
  const stepsSrc = Array.isArray(test.steps) ? test.steps : [];

  let incrementGuess = isCycling ? 30 : (isPureRunningMax ? 0 : 1.0);
  if (stepsSrc.length >= 2) {
    const d = Number(stepsSrc[1].intensity) - Number(stepsSrc[0].intensity);
    if (Number.isFinite(d) && d > 0) incrementGuess = +d.toFixed(1);
  }

  const steps = stepsSrc.map((s, idx) => {
    let startT = String(s.startTime || "").trim();
    let endT = String(s.endTime || "").trim();
    // Pre-fill continuous intervals on BOTH Cycling AND Running Max-Ramp (no pauses!)
    if ((isCycling || isPureRunningMax) && !startT && !endT) {
      startT = secToMmSs(idx * stepDurSec);
      endT = secToMmSs((idx + 1) * stepDurSec);
    }
    return {
      id: s.id || `s_${idx + 1}`,
      name: s.name || (isPureRunningMax ? `Min ${idx}–${idx + 1}` : `Interval ${idx + 1}`),
      intensity: numOrNull(s.intensity),
      inclinePct: !isCycling ? (numOrNull(s.inclineOrWkg) ?? (isPureRunningMax ? 0 : fixedInclinePct)) : null,
      startTime: startT,
      endTime: endT,
      lactate: isPureRunningMax ? null : numOrNull(s.lactate),
      hr: numOrNull(s.hr)
    };
  });

  const maxPhaseStepsSrc = isCombined && !isCycling && Array.isArray(test.maxPhase?.steps) ? test.maxPhase.steps : [];
  const maxPhaseSteps = maxPhaseStepsSrc.map((ms, idx) => {
    let mStart = String(ms.startTime || "").trim();
    let mEnd = String(ms.endTime || "").trim();
    if (!mStart && !mEnd) {
      mStart = secToMmSs(idx * 60);
      mEnd = secToMmSs((idx + 1) * 60);
    }
    return {
      id: ms.id || `ms_${idx + 1}`,
      name: ms.name || `Min ${idx}–${idx + 1}`,
      intensity: numOrNull(ms.intensity) ?? numOrNull(test.maxPhase?.rampStartSpeed),
      inclinePct: numOrNull(ms.inclineOrWkg) ?? (idx < 2 ? 0 : idx - 1),
      startTime: mStart,
      endTime: mEnd,
      lactate: null,
      hr: numOrNull(ms.hr)
    };
  });

  const fullName = String(athlete?.profile?.name || "").replace(/\S+@\S+\.\S+/g, "").trim();
  const testDateStr = String(test.date || "").trim();
  const safeTitle = fullName
    ? `${fullName} · ${test.label || (isCycling ? "Cykeltest" : "Løbetest")}`
    : (test.label || (isCycling ? "Cykeltest" : "Løbetest"));

  const protoInfo = buildProtocolInfoForIpad(test, steps, maxPhaseSteps);
  const prof = athlete?.profile || {};
  const sm = test.sessionMetrics || {};
  const existingTags = parseAthleteTags(prof);
  const rawCats = Array.isArray(labSettings?.knownCategories) && labSettings.knownCategories.length
    ? labSettings.knownCategories
    : DEFAULT_CATEGORIES;
  const knownCategories = Array.from(new Set(rawCats.map((c) => String(c || "").trim()).filter(Boolean)))
    .filter((c) => c.toLowerCase() !== "eksempel" || prof.category === c);
  if (prof.category && !knownCategories.includes(prof.category)) {
    knownCategories.unshift(prof.category);
  }

  // Strictly ONLY active tags currently assigned to users (labSettings.knownGroups is synced strictly to activeAssignedTags)
  const knownGroups = Array.from(new Set([
    ...(labSettings?.knownGroups || []),
    ...existingTags
  ])).map((g) => String(g || "").trim()).filter((g) => Boolean(g) && !g.includes("@"));

  const cleanEmail = String(prof.email || "").trim();
  const athleteInfo = {
    consentAccepted: Boolean(prof.consentAccepted),
    consentAcceptedAt: prof.consentAcceptedAt || null,
    email: cleanEmail,
    initialEmailPrefilled: Boolean(cleanEmail),
    category: String(prof.category || "").trim(),
    selectedTag: existingTags[0] || "",
    extraTags: existingTags.slice(1),
    activeHeightCm: numOrNull(sm.heightCm),
    activeWeightKg: numOrNull(sm.weightKg),
    activeDob: String(prof.dob || "").trim(),
    userEditedOnIpad: false
  };

  return {
    ownerAthleteId: String(athlete?.id || ""),
    ownerTestId: String(test.id || ""),
    title: safeTitle,
    fullName,
    testDate: testDateStr,
    athleteInfo,
    knownCategories,
    knownGroups,
    protocolLabel: protoInfo.protocolLabel,
    protocolSummary: protoInfo.protocolSummary,
    modality: test.modality || "running",
    protocolType: test.protocolType || "vo2_submax_to_max",
    isPureMax,
    isPureRunningMax,
    unit: isCycling ? "Watt" : "km/t",
    fixedInclinePct,
    inclineEditedOnIpad: false,
    isCombined,
    isMaxTest: Boolean(test.isMaxTest),
    stepDurationSec: stepDurSec,
    lactateSampleSec: lacPauseSec,
    incrementGuess,
    steps,
    maxPhaseSteps,
    maxSummary: {
      endLactate: numOrNull(test.maxData?.lactate),
      measuredMaxHr: numOrNull(test.sessionMetrics?.measuredMaxHr),
      borgPeak: numOrNull(test.sessionMetrics?.borgPeak),
      allOutWatt: isCycling ? numOrNull(test.maxPhase?.allOutWatt ?? test.maxData?.intensity) : null
    },
    peakPowerAttempts: isCycling
      ? [0, 1].map((i) => ({
          maxWatt: numOrNull(test.peakPowerAttempts?.[i]?.maxWatt),
          avgWatt: numOrNull(test.peakPowerAttempts?.[i]?.avgWatt),
          durationSec: numOrNull(test.peakPowerAttempts?.[i]?.durationSec) ?? 6
        }))
      : []
  };
}

function syncStepArrayFromRemote(localArr, remoteArr, { isCycling, isInclineEditable, wKg, fixedInclinePct, targetInnocor, minSeqRow = 1 }) {
  let changed = false;
  remoteArr.forEach((rs, idx) => {
    // Match strictly by step ID first, or only append a genuinely new iPad-added step (`s_ipad_...` / `ms_ipad_...`)
    let localStep = localArr.find((s) => s.id === rs.id);
    if (!localStep && idx < localArr.length && String(rs.id || "").startsWith("s_") && !String(rs.id || "").includes("ipad")) {
      localStep = localArr[idx];
    }
    if (!localStep) {
      if (!String(rs.id || "").includes("ipad") && idx >= localArr.length) {
        // Create new step added from iPad
      }
      const initInc = !isCycling
        ? (numOrNull(rs.inclinePct) ?? fixedInclinePct ?? 0)
        : (rs.intensity && wKg ? +(Number(rs.intensity) / wKg).toFixed(2) : 0);
      localStep = {
        id: rs.id || `s_${Date.now()}_${idx}`,
        name: rs.name || `Interval ${idx + 1}`,
        startTime: "",
        endTime: "",
        intensity: numOrNull(rs.intensity),
        lactate: null,
        hr: null,
        inclineOrWkg: initInc,
        fromRow: null,
        toRow: null,
        vo2Lmin: null,
        vco2Lmin: null,
        veLmin: null,
        rf: null,
        rq: null,
        cvVo2Pct: null
      };
      localArr.push(localStep);
      changed = true;
    }

    const nextStart = String(rs.startTime || "").trim();
    const nextEnd = String(rs.endTime || "").trim();
    const nextInt = numOrNull(rs.intensity);
    const nextInc = !isCycling ? numOrNull(rs.inclinePct) : null;
    const nextLac = numOrNull(rs.lactate);
    const nextHr = numOrNull(rs.hr);

    // NEVER overwrite a non-empty host startTime with an empty string unless explicitly cleared on iPad (`rs.startCleared`)!
    if (rs.timeEnteredByUser && !localStep.timeEnteredByUser) {
      localStep.timeEnteredByUser = true;
      localStep.fromIpad = true;
      changed = true;
    }
    if (nextStart && localStep.startTime !== nextStart) {
      localStep.startTime = nextStart;
      localStep.timeEnteredByUser = true;
      localStep.fromIpad = true;
      changed = true;
    } else if (!nextStart && rs.startCleared && localStep.startTime) {
      localStep.startTime = "";
      changed = true;
    }

    if (nextInt !== null && localStep.intensity !== nextInt) {
      localStep.intensity = nextInt;
      if (isCycling && wKg > 0) localStep.inclineOrWkg = +(nextInt / wKg).toFixed(2);
      changed = true;
    }
    if (!isCycling && isInclineEditable && nextInc !== null && localStep.inclineOrWkg !== nextInc) {
      localStep.inclineOrWkg = nextInc;
      changed = true;
    }
    if (nextLac !== null && localStep.lactate !== nextLac) {
      localStep.lactate = nextLac;
      changed = true;
    }
    if (nextHr !== null && localStep.hr !== nextHr) {
      localStep.hr = nextHr;
      changed = true;
    }
    if (nextEnd && localStep.endTime !== nextEnd) {
      localStep.endTime = nextEnd;
      localStep.timeEnteredByUser = true;
      localStep.fromIpad = true;
      if (targetInnocor?.series?.length && !localStep.isIncomplete) {
        const rr = findRowRangeByEndTime(targetInnocor, nextEnd, 6, minSeqRow > 1 ? { minSeqRow } : {});
        if (rr) {
          localStep.fromRow = rr.fromRow;
          localStep.toRow = rr.toRow;
          const ex = extractStepAveragesFromInnocor(targetInnocor, rr.fromRow, rr.toRow);
          if (ex) {
            localStep.vo2Lmin = ex.vo2Lmin;
            localStep.vco2Lmin = ex.vco2Lmin;
            localStep.veLmin = ex.veLmin;
            localStep.rf = ex.rf;
            localStep.rq = ex.rq;
            localStep.cvVo2Pct = ex.cvVo2Pct;
            if (!localStep.hr && ex.hrAvg) localStep.hr = ex.hrAvg;
          }
        }
      }
      changed = true;
    } else if (!nextEnd && rs.endCleared && localStep.endTime) {
      localStep.endTime = "";
      changed = true;
    }
  });
  return changed;
}

function applyRemoteCaptureToHostTest(test, capData, targetAthlete = null) {
  if (!test || !capData) return false;
  if (capData.ownerTestId && String(capData.ownerTestId) !== String(test.id)) {
    return false;
  }
  if (targetAthlete && capData.ownerAthleteId && String(capData.ownerAthleteId) !== String(targetAthlete.id)) {
    return false;
  }

  let changed = false;
  const isCycling = test.modality === "cycling";
  const isPureRunningMax = !isCycling && test.protocolType === "vo2_max";
  const rawWKg = Number(test.sessionMetrics?.weightKg);
  const wKg = Number.isFinite(rawWKg) && rawWKg > 0 ? rawWKg : null;

  // Sync Athlete Consent, Email, Category & Predefined Tag entered on iPad back to Host Athlete Profile!
  const ai = capData.athleteInfo;
  if (targetAthlete && ai && typeof ai === "object" && (capData.ipadConnectedAt || capData.hasIpadEdits || ai.userEditedOnIpad)) {
    if (!targetAthlete.profile) {
      targetAthlete.profile = { name: "Udøver", sex: "Mand", dob: "", email: "", consentAccepted: false, consentAcceptedAt: null, category: "", groupTag: "" };
    }
    const tp = targetAthlete.profile;
    if (ai.consentAccepted === true && !tp.consentAccepted) {
      tp.consentAccepted = true;
      tp.consentAcceptedAt = ai.consentAcceptedAt || new Date().toISOString();
      changed = true;
    }
    if (ai.userEditedOnIpad) {
      const nextEmail = String(ai.email || "").trim();
      if (nextEmail && tp.email !== nextEmail) {
        tp.email = nextEmail;
        changed = true;
      }
      if (ai.category !== undefined) {
        const nextCat = String(ai.category || "").trim();
        if ((tp.category || "") !== nextCat) {
          tp.category = nextCat;
          changed = true;
        }
      }
      if (ai.selectedTag !== undefined) {
        const chosenTag = String(ai.selectedTag || "").trim();
        const extra = Array.isArray(ai.extraTags) ? ai.extraTags.map((x) => String(x || "").trim()).filter(Boolean) : [];
        const combinedTags = Array.from(new Set([chosenTag, ...extra].filter((t) => Boolean(t) && !t.includes("@"))));
        const nextGroupTag = combinedTags.join(", ");
        if ((tp.groupTag || "") !== nextGroupTag) {
          tp.groupTag = nextGroupTag;
          tp.tags = combinedTags;
          changed = true;
        }
      }
    }
  }

  // Only sync overall `fixedInclinePct` if it was explicitly edited on the iPad!
  const remoteFixedInc = !isCycling && capData.inclineEditedOnIpad ? numOrNull(capData.fixedInclinePct) : null;
  if (!isCycling && test.protocolType !== "vo2_max" && remoteFixedInc !== null && test.fixedInclinePct !== remoteFixedInc) {
    test.fixedInclinePct = remoteFixedInc;
    for (const st of test.steps || []) {
      st.inclineOrWkg = remoteFixedInc;
    }
    changed = true;
  }

  // Only apply data if the iPad actually connected or edited something (never echo initial skeleton back onto host!)
  if (!capData.ipadConnectedAt && !capData.hasIpadEdits) {
    return changed;
  }

  if (Array.isArray(capData.steps)) {
    if (!Array.isArray(test.steps)) test.steps = [];
    if (syncStepArrayFromRemote(test.steps, capData.steps, {
      isCycling,
      isInclineEditable: Boolean(isPureRunningMax || capData.inclineEditedOnIpad),
      wKg,
      fixedInclinePct: test.fixedInclinePct ?? 0,
      targetInnocor: test.innocor
    })) {
      changed = true;
    }
  }

  if (!isCycling && Array.isArray(capData.maxPhaseSteps) && capData.maxPhaseSteps.length > 0 && test.maxPhase) {
    if (!Array.isArray(test.maxPhase.steps)) test.maxPhase.steps = [];
    const useSep = test.maxPhase.fileMode === "separate_file" && test.maxPhase.innocor?.series?.length;
    const targetInn = useSep ? test.maxPhase.innocor : test.innocor;
    const lastSubRow = !useSep ? (test.steps || []).reduce((m, s) => Math.max(m, Number(s.toRow) || 0), 0) : 0;
    if (syncStepArrayFromRemote(test.maxPhase.steps, capData.maxPhaseSteps, {
      isCycling: false,
      isInclineEditable: true,
      wKg,
      fixedInclinePct: 0,
      targetInnocor: targetInn,
      minSeqRow: lastSubRow > 1 ? lastSubRow + 1 : 1
    })) {
      changed = true;
    }
  }

  const ms = capData.maxSummary || {};
  if (!test.maxData) test.maxData = {};
  if (!test.sessionMetrics) test.sessionMetrics = {};

  const endLac = numOrNull(ms.endLactate);
  if (endLac !== null && test.maxData.lactate !== endLac) {
    test.maxData.lactate = endLac;
    changed = true;
  }
  const mHr = numOrNull(ms.measuredMaxHr);
  if (mHr !== null && test.sessionMetrics.measuredMaxHr !== mHr) {
    test.sessionMetrics.measuredMaxHr = mHr;
    changed = true;
  }
  const borg = numOrNull(ms.borgPeak);
  if (borg !== null && test.sessionMetrics.borgPeak !== borg) {
    test.sessionMetrics.borgPeak = borg;
    changed = true;
  }
  const aoW = numOrNull(ms.allOutWatt);
  if (isCycling && aoW !== null) {
    if (test.maxPhase && test.maxPhase.allOutWatt !== aoW) {
      test.maxPhase.allOutWatt = aoW;
      test.maxData.intensity = aoW;
      changed = true;
    } else if (!test.maxPhase && test.maxData.intensity !== aoW) {
      test.maxData.intensity = aoW;
      changed = true;
    }
  }

  if (isCycling && Array.isArray(capData.peakPowerAttempts)) {
    if (!Array.isArray(test.peakPowerAttempts)) test.peakPowerAttempts = [{}, {}];
    capData.peakPowerAttempts.forEach((pa, i) => {
      if (!pa) return;
      if (!test.peakPowerAttempts[i]) test.peakPowerAttempts[i] = { label: `Sprint #${i + 1}`, durationSec: 6 };
      const mw = numOrNull(pa.maxWatt);
      const aw = numOrNull(pa.avgWatt);
      const ds = numOrNull(pa.durationSec);
      if (mw !== null && test.peakPowerAttempts[i].maxWatt !== mw) {
        test.peakPowerAttempts[i].maxWatt = mw;
        changed = true;
      }
      if (aw !== null && test.peakPowerAttempts[i].avgWatt !== aw) {
        test.peakPowerAttempts[i].avgWatt = aw;
        changed = true;
      }
      if (ds !== null && test.peakPowerAttempts[i].durationSec !== ds) {
        test.peakPowerAttempts[i].durationSec = ds;
        changed = true;
      }
    });
  }

  return changed;
}

// Live Host Listener Registry: always resolves target `{ athlete, test }` dynamically by ID so stale closures can NEVER overwrite another athlete!
const hostCallbackRegistry = new Map(); // sessionId -> { ownerAthleteId, ownerTestId, resolveLiveTarget, onLiveTargetUpdated, fallbackTest }

export async function ensureHostLiveCaptureSync({ athlete, test, resolveLiveTarget, onLiveTargetUpdated }) {
  const sess = test?.liveCaptureSession;
  if (!sess?.sessionId || sess.status !== "open") return;

  const sessionId = sess.sessionId;
  const ownerAthleteId = String(sess.ownerAthleteId || athlete?.id || "");
  const ownerTestId = String(sess.ownerTestId || test.id || "");
  sess.ownerAthleteId = ownerAthleteId;
  sess.ownerTestId = ownerTestId;

  // Always update registry with latest resolver & callback (fixes the stale closure bug completely!)
  hostCallbackRegistry.set(sessionId, {
    ownerAthleteId,
    ownerTestId,
    resolveLiveTarget,
    onLiveTargetUpdated,
    fallbackAthlete: athlete || null,
    fallbackTest: test
  });

  if (hostUnsubscribeMap.has(sessionId)) return;

  const { sdk, db } = await getFirestoreForLiveCapture();
  if (!sdk || !db) return;

  const docRef = sdk.doc(db, LIVE_COLLECTION, sessionId);
  const unsub = sdk.onSnapshot(
    docRef,
    async (snap) => {
      const reg = hostCallbackRegistry.get(sessionId);
      const resolved = reg?.resolveLiveTarget ? reg.resolveLiveTarget(reg.ownerAthleteId, reg.ownerTestId) : null;
      const targetTest = resolved?.test || reg?.fallbackTest;
      const targetAthlete = resolved?.athlete || reg?.fallbackAthlete || null;

      // If target test was deleted or no longer owns this open session, detach listener immediately!
      if (!targetTest || targetTest.liveCaptureSession?.sessionId !== sessionId) {
        unsub();
        hostUnsubscribeMap.delete(sessionId);
        hostCallbackRegistry.delete(sessionId);
        return;
      }

      if (!snap.exists()) return;
      const data = snap.data();
      if (!data) return;

      if (data.status === "wiped") {
        targetTest.liveCaptureSession.status = "wiped";
        if (data.wipedAck) {
          try { await sdk.deleteDoc(docRef); } catch {}
          unsub();
          hostUnsubscribeMap.delete(sessionId);
          hostCallbackRegistry.delete(sessionId);
        }
        if (activeHostModalSessionId === sessionId && hostModalStatusCallback) {
          hostModalStatusCallback(data);
        }
        if (reg?.onLiveTargetUpdated) reg.onLiveTargetUpdated(reg.ownerAthleteId, reg.ownerTestId);
        return;
      }

      const prevConn = Boolean(targetTest.liveCaptureSession.ipadConnected);
      const nextConn = Boolean(data.ipadConnectedAt);
      const changed = applyRemoteCaptureToHostTest(targetTest, data, targetAthlete);
      targetTest.liveCaptureSession.lastSyncAt = data.updatedAt || Date.now();
      targetTest.liveCaptureSession.ipadConnected = nextConn;

      if (data.status === "locked") {
        targetTest.liveCaptureSession.status = "locked";
        // Strip temporary sensitive test numbers from cloud & permanently unsubscribe!
        try {
          await sdk.setDoc(docRef, {
            sessionId,
            status: "locked",
            title: data.title || "Afsluttet test",
            lockedAt: Date.now(),
            expiresAt: Date.now() + 3600 * 1000
          });
        } catch {}
        unsub();
        hostUnsubscribeMap.delete(sessionId);
        hostCallbackRegistry.delete(sessionId);
      }

      if (activeHostModalSessionId === sessionId && hostModalStatusCallback) {
        hostModalStatusCallback(data);
      }
      if (changed || data.status === "locked" || prevConn !== nextConn) {
        if (reg?.onLiveTargetUpdated) reg.onLiveTargetUpdated(reg.ownerAthleteId, reg.ownerTestId);
      }
    },
    (err) => {
      console.warn("Live capture listener fejl:", err);
    }
  );

  hostUnsubscribeMap.set(sessionId, unsub);
}

function getEffectiveBaseUrl() {
  const isLocal = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  const saved = (localStorage.getItem(PUBLIC_BASE_URL_KEY) || "").trim();
  if (isLocal && saved) return saved.replace(/#.*$/, "").replace(/\?.*$/, "");
  return `${location.origin}${location.pathname}`;
}

function buildIpadQrUrl(baseUrl, sessionId, config) {
  const cleanBase = String(baseUrl || `${location.origin}${location.pathname}`).trim().replace(/#.*$/, "");
  const hash = `ipad=${encodeURIComponent(sessionId)}&p=${encodeURIComponent(config.projectId)}&k=${encodeURIComponent(config.apiKey)}`;
  return `${cleanBase}#${hash}`;
}

export async function openHostIpadQrModal({ test, athlete, labSettings = null, resolveLiveTarget, onLiveTargetUpdated, onTestUpdated, onOpenCloudSettings }) {
  if (!test) return;

  let modal = document.getElementById("ipadQrHostModal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "ipadQrHostModal";
    modal.className = "modal-backdrop hidden";
    document.body.appendChild(modal);
  }

  const cloudSnap = getCloudState();
  const fbCfg = cloudSnap?.config?.firebaseConfig;
  if (!fbCfg?.apiKey || !fbCfg?.projectId) {
    modal.innerHTML = `
      <div class="modal-card" style="max-width:460px;">
        <div class="modal-header">
          <h3>📱 iPad QR-Hjælper kræver Firebase Cloud</h3>
          <button type="button" id="closeIpadQrModalX" class="btn btn-ghost btn-xs">✕</button>
        </div>
        <div class="modal-body">
          <p style="font-size:13px;line-height:1.5;margin-bottom:14px;">
            For at iPad'en kan sende tider, laktat og puls live til denne computer uden kabel, skal din Firebase-konfiguration (<code>apiKey</code> og <code>projectId</code>) være lagt ind under Cloud-indstillinger.
          </p>
          <div class="flex-between">
            <button type="button" id="cancelIpadQrBtn" class="btn btn-ghost btn-sm">Luk</button>
            <button type="button" id="goCloudFromQrBtn" class="btn btn-primary btn-sm">Åbn Cloud-indstillinger</button>
          </div>
        </div>
      </div>`;
    modal.classList.remove("hidden");
    modal.querySelector("#closeIpadQrModalX")?.addEventListener("click", () => modal.classList.add("hidden"));
    modal.querySelector("#cancelIpadQrBtn")?.addEventListener("click", () => modal.classList.add("hidden"));
    modal.querySelector("#goCloudFromQrBtn")?.addEventListener("click", () => {
      modal.classList.add("hidden");
      if (onOpenCloudSettings) onOpenCloudSettings();
    });
    return;
  }

  modal.innerHTML = `
    <div class="modal-card" style="max-width:500px;">
      <div class="modal-header">
        <h3>📱 Opretter midlertidig iPad QR-session...</h3>
        <button type="button" id="closeIpadQrModalX" class="btn btn-ghost btn-xs">✕</button>
      </div>
      <div class="modal-body" style="text-align:center;padding:24px;">
        <p class="help-text">Forbinder til midlertidig Cloud Storage...</p>
      </div>
    </div>`;
  modal.classList.remove("hidden");
  modal.querySelector("#closeIpadQrModalX")?.addEventListener("click", () => {
    activeHostModalSessionId = null;
    hostModalStatusCallback = null;
    modal.classList.add("hidden");
  });

  const { sdk, db, config } = await getFirestoreForLiveCapture();
  if (!sdk || !db) {
    modal.querySelector(".modal-body").innerHTML = `<p style="color:#b91c1c;">Kunne ikke initialisere Firestore.</p>`;
    return;
  }

  const now = Date.now();
  // Only reuse existing open session if it belongs to THIS exact test (`ownerTestId === test.id`)!
  const sessBelongsToThisTest = !test.liveCaptureSession?.ownerTestId || String(test.liveCaptureSession.ownerTestId) === String(test.id);
  let sessionId = sessBelongsToThisTest && test.liveCaptureSession?.status === "open" && (Number(test.liveCaptureSession?.expiresAt) || 0) > now
    ? test.liveCaptureSession.sessionId
    : null;

  const skeleton = buildSkeletonFromTest(test, athlete, labSettings);
  const expiresAt = now + SESSION_TTL_MS;

  try {
    if (!sessionId) {
      sessionId = randomSessionId();
      const docRef = sdk.doc(db, LIVE_COLLECTION, sessionId);
      await sdk.setDoc(docRef, {
        sessionId,
        status: "open",
        createdAt: now,
        updatedAt: now,
        expiresAt,
        ipadConnectedAt: null,
        hasIpadEdits: false,
        ...skeleton
      });
      test.liveCaptureSession = {
        sessionId,
        ownerAthleteId: String(athlete?.id || ""),
        ownerTestId: String(test.id || ""),
        status: "open",
        createdAt: now,
        expiresAt,
        ipadConnected: false
      };
      trackHostSession(sessionId, expiresAt);
      if (onTestUpdated) onTestUpdated();
    } else {
      const docRef = sdk.doc(db, LIVE_COLLECTION, sessionId);
      const snap = await sdk.getDoc(docRef);
      const existingData = snap.exists() ? snap.data() : null;
      if (!existingData || existingData.status !== "open" || (existingData.ownerTestId && String(existingData.ownerTestId) !== String(test.id))) {
        sessionId = randomSessionId();
        const newRef = sdk.doc(db, LIVE_COLLECTION, sessionId);
        await sdk.setDoc(newRef, {
          sessionId,
          status: "open",
          createdAt: now,
          updatedAt: now,
          expiresAt,
          ipadConnectedAt: null,
          hasIpadEdits: false,
          ...skeleton
        });
        test.liveCaptureSession = {
          sessionId,
          ownerAthleteId: String(athlete?.id || ""),
          ownerTestId: String(test.id || ""),
          status: "open",
          createdAt: now,
          expiresAt,
          ipadConnected: false
        };
        trackHostSession(sessionId, expiresAt);
        if (onTestUpdated) onTestUpdated();
      } else {
        try {
          applyRemoteCaptureToHostTest(test, existingData, athlete);
          const refreshedSkeleton = buildSkeletonFromTest(test, athlete, labSettings);
          const mergedAthleteInfo = existingData.athleteInfo && typeof existingData.athleteInfo === "object"
            ? {
                ...refreshedSkeleton.athleteInfo,
                ...existingData.athleteInfo,
                activeHeightCm: refreshedSkeleton.athleteInfo.activeHeightCm,
                activeWeightKg: refreshedSkeleton.athleteInfo.activeWeightKg,
                activeDob: refreshedSkeleton.athleteInfo.activeDob
              }
            : refreshedSkeleton.athleteInfo;
          await sdk.updateDoc(docRef, {
            title: refreshedSkeleton.title,
            fullName: refreshedSkeleton.fullName,
            testDate: refreshedSkeleton.testDate,
            knownCategories: refreshedSkeleton.knownCategories,
            knownGroups: refreshedSkeleton.knownGroups,
            athleteInfo: mergedAthleteInfo,
            protocolLabel: skeleton.protocolLabel,
            protocolSummary: skeleton.protocolSummary,
            fixedInclinePct: numOrNull(test.fixedInclinePct) ?? skeleton.fixedInclinePct,
            protocolType: skeleton.protocolType,
            isPureMax: skeleton.isPureMax,
            isPureRunningMax: skeleton.isPureRunningMax,
            isCombined: skeleton.isCombined,
            stepDurationSec: skeleton.stepDurationSec,
            lactateSampleSec: skeleton.lactateSampleSec
          });
        } catch {}
      }
    }
  } catch (err) {
    const reqAuth = Boolean(cloudSnap?.config?.requireGoogleAuth);
    const emails = String(cloudSnap?.config?.allowedEmails || "")
      .split(/[,;\n]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
    const wsId = (cloudSnap?.config?.workspaceId || "vo2-testcenter-default").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    const hostAuthExpr = reqAuth && emails.length
      ? `request.auth != null && request.auth.token.email in [${emails.map((e) => `"${e}"`).join(", ")}]`
      : reqAuth ? "request.auth != null" : "true";
    const fullRules = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /vo2_workspaces/${wsId}/{document=**} {
      allow read, write: if ${hostAuthExpr};
    }
${buildFirestoreLiveCaptureRuleSnippet(hostAuthExpr)}
  }
}`;
    modal.innerHTML = `
      <div class="modal-card" style="max-width:540px;">
        <div class="modal-header">
          <h3>🔒 Opdatér Firestore-regler til iPad QR</h3>
          <button type="button" id="closeIpadQrErrX" class="btn btn-ghost btn-xs">✕</button>
        </div>
        <div class="modal-body">
          <div class="lac-baseline-notice warn mb-12">
            <strong>Firestore afviste adgang til <code>${LIVE_COLLECTION}</code> (${esc(err.code || err.message)}).</strong><br/>
            Kopiér de opdaterede sikkerhedsregler nedenfor ind i <strong>Firebase Console → Firestore Database → Rules</strong> og tryk <em>Publish</em> (kun nødvendigt én gang).
          </div>
          <pre id="qrModalRulesBox" class="mono-textarea mb-12" style="font-size:11px;background:#f8fafc;padding:10px;border-radius:6px;overflow:auto;max-height:220px;">${esc(fullRules)}</pre>
          <div class="flex-between">
            <button type="button" id="copyQrRulesBtn" class="btn btn-secondary btn-sm">📋 Kopiér regler</button>
            <button type="button" id="closeIpadQrErrBtn" class="btn btn-primary btn-sm">Luk</button>
          </div>
        </div>
      </div>`;
    modal.querySelector("#closeIpadQrErrX")?.addEventListener("click", () => modal.classList.add("hidden"));
    modal.querySelector("#closeIpadQrErrBtn")?.addEventListener("click", () => modal.classList.add("hidden"));
    modal.querySelector("#copyQrRulesBtn")?.addEventListener("click", () => {
      navigator.clipboard?.writeText(fullRules);
      alert("Firestore-regler kopieret til udklipsholder!");
    });
    return;
  }

  await ensureHostLiveCaptureSync({ athlete, test, resolveLiveTarget, onLiveTargetUpdated });

  activeHostModalSessionId = sessionId;
  const isLocalhost = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  let currentBaseUrl = getEffectiveBaseUrl();

  const renderModalContent = (latestData = null) => {
    const qrUrl = buildIpadQrUrl(currentBaseUrl, sessionId, config);
    const svgHtml = generateQrSvg(qrUrl, { pixelSize: 232, quietZone: 3 });
    const connected = Boolean(latestData?.ipadConnectedAt || test.liveCaptureSession?.ipadConnected);
    const statusStr = latestData?.status || test.liveCaptureSession?.status || "open";

    modal.innerHTML = `
      <div class="modal-card" style="max-width:500px;">
        <div class="modal-header">
          <div>
            <h3 style="margin:0;">📱 Scan QR med Hjælper-iPad</h3>
            <span class="help-text">${esc(skeleton.title)} · ${esc(skeleton.protocolLabel)}</span>
          </div>
          <button type="button" id="closeIpadQrModalX" class="btn btn-ghost btn-xs">✕</button>
        </div>
        <div class="modal-body">
          <div id="ipadHostLiveBadge" style="text-align:center;margin-bottom:10px;">
            <span class="cloud-status-pill ${statusStr !== "open" ? "st-error" : connected ? "st-online" : ""}">
              ${statusStr === "locked" ? "🔒 Session låst (ingen aktiv forbindelse)" : statusStr === "wiped" ? "🗑️ Slettet centralt" : connected ? "🟢 iPad forbundet — synkroniserer live" : "🟠 Klar — scan QR-koden med iPad-kameraet"}
            </span>
          </div>

          <div id="ipadQrSvgBox" style="padding:10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;margin-bottom:12px;">
            ${svgHtml}
            <div style="text-align:center;margin-top:8px;display:flex;justify-content:center;gap:8px;flex-wrap:wrap;">
              <button type="button" id="copyIpadLinkBtn" class="btn btn-ghost btn-xs">📋 Kopiér direkte link</button>
              <a href="${esc(qrUrl)}" target="_blank" rel="noopener" class="btn btn-ghost btn-xs" style="text-decoration:none;">↗ Test i ny fane</a>
            </div>
          </div>

          ${isLocalhost ? `
            <div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;padding:8px 10px;margin-bottom:12px;font-size:11.8px;">
              <strong>⚠️ Du kører på <code>localhost</code>:</strong> En fysisk iPad kan ikke åbne <code>localhost</code> på din PC. Indsæt din online side-adresse (eller PC'ens Wi-Fi IP) herunder — så opdateres QR-koden straks:
              <input id="customPublicBaseUrlInp" type="url" class="text-input mt-4" style="font-size:12px;padding:5px 8px;" placeholder="https://dit-testlab.web.app/" value="${esc(currentBaseUrl)}" />
            </div>
          ` : ""}

          <div style="background:#f1f5f9;border-radius:8px;padding:9px 11px;font-size:11.8px;color:#334155;line-height:1.45;margin-bottom:14px;">
            <strong>Sikkerhed &amp; Lukning:</strong> Sessionen er låst til <em>${esc(skeleton.title)}</em>. Når du eller iPad'en trykker <strong>Afslut &amp; Lås</strong>, afbrydes netværksforbindelsen helt på begge enheder.
          </div>

          <div class="ipad-qr-footer-bar">
            <button type="button" id="toggleForceWipeDrawerBtn" class="ipad-wipe-trigger-link" title="Åbn mulighed for central tvungen sletning af både Sky og lokal iPad-backup">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
              <span>Tving sletning…</span>
            </button>

            <div class="btn-group">
              <button type="button" id="lockIpadSessionBtn" class="btn btn-secondary btn-sm" title="Lukker for redigering på iPad, afbryder lytning og rydder skyen">
                🔒 Afslut &amp; Lås iPad
              </button>
              <button type="button" id="keepOpenCloseModalBtn" class="btn btn-primary btn-sm">Fortsæt i baggrunden</button>
            </div>
          </div>

          <div id="forceWipeConfirmCard" class="ipad-wipe-confirm-card hidden">
            <div class="ipad-wipe-confirm-text">
              <strong>⚠️ Central fjernsletning (Kill-Switch)</strong>
              <span>Fjerner straks det midlertidige dokument i skyen <em>og</em> sletter den lokale sikkerhedskopi på iPad'en.</span>
            </div>
            <div class="btn-group" style="justify-content:flex-end;">
              <button type="button" id="cancelForceWipeBtn" class="btn btn-ghost btn-xs">Annullér</button>
              <button type="button" id="forceWipeIpadBtn" class="btn btn-danger btn-xs" style="font-weight:800;">🗑️ Bekræft sletning (Sky + iPad)</button>
            </div>
          </div>
        </div>
      </div>`;

    const closeModal = () => {
      activeHostModalSessionId = null;
      hostModalStatusCallback = null;
      modal.classList.add("hidden");
    };
    modal.querySelector("#closeIpadQrModalX")?.addEventListener("click", closeModal);
    modal.querySelector("#keepOpenCloseModalBtn")?.addEventListener("click", closeModal);

    modal.querySelector("#copyIpadLinkBtn")?.addEventListener("click", () => {
      const latestUrl = buildIpadQrUrl(currentBaseUrl, sessionId, config);
      navigator.clipboard?.writeText(latestUrl);
      const b = modal.querySelector("#copyIpadLinkBtn");
      if (b) b.textContent = "✅ Link kopieret!";
    });

    modal.querySelector("#customPublicBaseUrlInp")?.addEventListener("input", (e) => {
      currentBaseUrl = e.target.value.trim() || `${location.origin}${location.pathname}`;
      localStorage.setItem(PUBLIC_BASE_URL_KEY, currentBaseUrl);
      const nextUrl = buildIpadQrUrl(currentBaseUrl, sessionId, config);
      const box = modal.querySelector("#ipadQrSvgBox");
      if (box) {
        box.innerHTML = `
          ${generateQrSvg(nextUrl, { pixelSize: 232, quietZone: 3 })}
          <div style="text-align:center;margin-top:8px;display:flex;justify-content:center;gap:8px;flex-wrap:wrap;">
            <button type="button" id="copyIpadLinkBtn" class="btn btn-ghost btn-xs">📋 Kopiér direkte link</button>
            <a href="${esc(nextUrl)}" target="_blank" rel="noopener" class="btn btn-ghost btn-xs" style="text-decoration:none;">↗ Test i ny fane</a>
          </div>`;
      }
    });

    modal.querySelector("#lockIpadSessionBtn")?.addEventListener("click", async () => {
      try {
        const ref = sdk.doc(db, LIVE_COLLECTION, sessionId);
        const snap = await sdk.getDoc(ref);
        if (snap.exists()) {
          applyRemoteCaptureToHostTest(test, snap.data(), athlete);
        }
        await sdk.setDoc(ref, {
          sessionId,
          status: "locked",
          title: skeleton.title,
          lockedAt: Date.now(),
          expiresAt: Date.now() + 3600 * 1000
        });
        test.liveCaptureSession.status = "locked";
        const unsub = hostUnsubscribeMap.get(sessionId);
        if (unsub) { unsub(); hostUnsubscribeMap.delete(sessionId); }
        hostCallbackRegistry.delete(sessionId);
        if (onTestUpdated) onTestUpdated();
        closeModal();
      } catch (err) {
        alert("Kunne ikke låse session: " + (err.message || err));
      }
    });

    modal.querySelector("#toggleForceWipeDrawerBtn")?.addEventListener("click", () => {
      modal.querySelector("#forceWipeConfirmCard")?.classList.toggle("hidden");
    });
    modal.querySelector("#cancelForceWipeBtn")?.addEventListener("click", () => {
      modal.querySelector("#forceWipeConfirmCard")?.classList.add("hidden");
    });

    modal.querySelector("#forceWipeIpadBtn")?.addEventListener("click", async () => {
      try {
        const ref = sdk.doc(db, LIVE_COLLECTION, sessionId);
        await sdk.setDoc(ref, {
          sessionId,
          status: "wiped",
          wipedAt: Date.now(),
          wipedAck: false,
          athleteInfo: null,
          steps: [],
          maxPhaseSteps: [],
          maxSummary: null,
          peakPowerAttempts: [],
          expiresAt: Date.now() + 7 * 86400000
        });
        test.liveCaptureSession.status = "wiped";
        if (onTestUpdated) onTestUpdated();
        closeModal();
      } catch (err) {
        alert("Kunne ikke tvinge sletning: " + (err.message || err));
      }
    });
  };

  hostModalStatusCallback = (liveDoc) => {
    const badgeBox = document.getElementById("ipadHostLiveBadge");
    if (!badgeBox) return;
    const st = liveDoc?.status || "open";
    const conn = Boolean(liveDoc?.ipadConnectedAt);
    badgeBox.innerHTML = `
      <span class="cloud-status-pill ${st !== "open" ? "st-error" : conn ? "st-online" : ""}">
        ${st === "locked" ? "🔒 Session afsluttet & låst" : st === "wiped" ? "🗑️ Slettet centralt" : conn ? "🟢 iPad forbundet — synkroniserer live" : "🟠 Klar — scan QR-koden med iPad-kameraet"}
      </span>`;
  };

  renderModalContent();
}

// ==============================================================================
// STANDALONE IPAD HELPER INTERFACE (#ipad=...)
// ==============================================================================
function loadIpadLocalBackups() {
  try {
    const raw = localStorage.getItem(IPAD_BACKUPS_KEY);
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveIpadLocalBackups(mapObj) {
  try {
    localStorage.setItem(IPAD_BACKUPS_KEY, JSON.stringify(mapObj));
  } catch {}
}

function upsertSingleIpadBackup(sessionId, payload, connectionMeta) {
  if (!sessionId || !payload || payload.status === "wiped") return;
  const all = loadIpadLocalBackups();
  all[sessionId] = {
    sessionId,
    savedAt: Date.now(),
    projectId: connectionMeta?.projectId || "",
    apiKey: connectionMeta?.apiKey || "",
    title: payload.title || "Test",
    fullName: payload.fullName || "",
    testDate: payload.testDate || "",
    protocolLabel: payload.protocolLabel || "",
    protocolSummary: payload.protocolSummary || "",
    inclineEditedOnIpad: Boolean(payload.inclineEditedOnIpad),
    modality: payload.modality || "running",
    protocolType: payload.protocolType || "vo2_submax_to_max",
    isPureMax: Boolean(payload.isPureMax),
    isPureRunningMax: Boolean(payload.isPureRunningMax),
    isCombined: Boolean(payload.isCombined),
    fixedInclinePct: payload.fixedInclinePct ?? 0,
    stepDurationSec: payload.stepDurationSec || 180,
    lactateSampleSec: payload.lactateSampleSec ?? 30,
    unit: payload.unit || "km/t",
    status: payload.status || "open",
    athleteInfo: payload.athleteInfo || null,
    knownCategories: payload.knownCategories || [],
    knownGroups: payload.knownGroups || [],
    steps: payload.steps || [],
    maxPhaseSteps: payload.maxPhaseSteps || [],
    maxSummary: payload.maxSummary || {},
    peakPowerAttempts: payload.peakPowerAttempts || []
  };
  saveIpadLocalBackups(all);
}

function removeSingleIpadBackup(sessionId) {
  const all = loadIpadLocalBackups();
  if (all[sessionId]) {
    delete all[sessionId];
    saveIpadLocalBackups(all);
    return true;
  }
  return false;
}

function formatBackupAsTabSeparatedText(b) {
  const unit = b.unit || (b.modality === "cycling" ? "Watt" : "km/t");
  const isRamp = Boolean(b.isPureRunningMax);
  const lines = [`${b.title} (${new Date(b.savedAt).toLocaleString("da-DK")})`];
  lines.push(["Trin", "Starttid", "Sluttid", `Intensitet (${unit})`, isRamp ? "Hældning (%)" : "Laktat (mM)", "Puls (bpm)"].join("\t"));
  for (const s of b.steps || []) {
    lines.push([
      s.name || "",
      s.startTime || "",
      s.endTime || "",
      s.intensity ?? "",
      isRamp ? (s.inclinePct ?? 0) : (s.lactate ?? ""),
      s.hr ?? ""
    ].join("\t"));
  }
  if (Array.isArray(b.maxPhaseSteps) && b.maxPhaseSteps.some((s) => s.startTime || s.endTime || s.inclinePct !== null)) {
    lines.push("--- Del 2: Max-Rampe ---");
    for (const ms of b.maxPhaseSteps) {
      lines.push([ms.name || "", ms.startTime || "", ms.endTime || "", ms.intensity ?? "", `${ms.inclinePct ?? 0}%`, ms.hr ?? ""].join("\t"));
    }
  }
  const ms = b.maxSummary || {};
  if (ms.endLactate || ms.measuredMaxHr || ms.borgPeak || ms.allOutWatt) {
    lines.push(`Slut/Max\tSlut-laktat: ${ms.endLactate ?? "–"} mM\tMaxpuls: ${ms.measuredMaxHr ?? "–"} bpm\tBorg: ${ms.borgPeak ?? "–"}${ms.allOutWatt ? `\t5m All-Out: ${ms.allOutWatt} W` : ""}`);
  }
  if (Array.isArray(b.peakPowerAttempts) && b.peakPowerAttempts.some((p) => p?.maxWatt)) {
    b.peakPowerAttempts.forEach((p, idx) => {
      if (p?.maxWatt) lines.push(`Sprint #${idx + 1}\tPeak: ${p.maxWatt} W\tGns: ${p.avgWatt ?? "–"} W\t${p.durationSec ?? 6}s`);
    });
  }
  return lines.join("\n");
}

async function sweepWipedBackupsOnIpad(currentParams) {
  const all = loadIpadLocalBackups();
  const entries = Object.values(all);
  if (!entries.length) return;

  for (const item of entries) {
    const pid = item.projectId || currentParams?.projectId;
    const key = item.apiKey || currentParams?.apiKey;
    if (!pid || !key) continue;
    try {
      const { sdk, db } = await getFirestoreForLiveCapture({ projectId: pid, apiKey: key });
      if (!sdk || !db) continue;
      const ref = sdk.doc(db, LIVE_COLLECTION, item.sessionId);
      const snap = await sdk.getDoc(ref);
      if (snap.exists() && snap.data()?.status === "wiped") {
        removeSingleIpadBackup(item.sessionId);
        try {
          await sdk.updateDoc(ref, { wipedAck: true, wipedAckAt: Date.now() });
        } catch {}
      }
    } catch {}
  }
}

export async function initIpadHelperMode() {
  const params = parseIpadHash();
  if (!params) return false;

  // Ensure zero-flash class is active immediately
  document.documentElement.classList.add("is-ipad-mode");
  document.querySelector(".app-shell")?.classList.add("hidden");
  document.querySelectorAll(".modal-backdrop:not(.ipad-allowed-modal)").forEach((m) => m.classList.add("hidden"));

  let rootEl = document.getElementById("ipadHelperRoot");
  if (!rootEl) {
    rootEl = document.createElement("div");
    rootEl.id = "ipadHelperRoot";
    rootEl.className = "ipad-helper-shell";
    document.body.appendChild(rootEl);
  }

  rootEl.innerHTML = `
    <div style="max-width:520px;margin:40px auto;padding:20px;text-align:center;">
      <div class="brand-mark" style="margin:0 auto 12px;width:44px;height:44px;font-size:15px;">VO2</div>
      <h2 style="margin-bottom:6px;font-size:17px;">Forbinder Hjælper-iPad...</h2>
      <p class="help-text">Henter aktiv testprotokol</p>
    </div>`;

  sweepWipedBackupsOnIpad(params);

  let sdk = null;
  let db = null;
  let docRef = null;
  let sessionState = null;
  let syncBadgeState = "connecting"; // 'online' | 'saving' | 'offline' | 'locked' | 'wiped'
  let backupsDrawerOpen = false;
  let pushTimer = null;
  let isApplyingSnap = false;

  // UI toggles on iPad:
  // 1) Standalone Clock widget visible (`showClockWidget` — default true, can be toggled away)
  // 2) Puls column visible (`showHrCol` — default FALSE / closed!)
  // 3) On Combined Running tests: active phase tab (`activePhaseTab`: "submax" | "max_ramp")
  const uiPrefsKey = `vo2_ipad_uiprefs_${params.sessionId}`;
  let uiPrefs = (() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(uiPrefsKey));
      return {
        showUserPanel: saved?.showUserPanel !== undefined ? Boolean(saved.showUserPanel) : true,
        unlockEmailEdit: Boolean(saved?.unlockEmailEdit),
        showClockWidget: saved?.showClockWidget !== undefined ? Boolean(saved.showClockWidget) : true,
        showHrCol: saved?.showHrCol !== undefined ? Boolean(saved.showHrCol) : false,
        activePhaseTab: saved?.activePhaseTab === "max_ramp" ? "max_ramp" : "submax"
      };
    } catch {
      return { showUserPanel: true, unlockEmailEdit: false, showClockWidget: true, showHrCol: false, activePhaseTab: "submax" };
    }
  })();
  const saveUiPrefs = () => {
    try { sessionStorage.setItem(uiPrefsKey, JSON.stringify(uiPrefs)); } catch {}
  };

  // Built-in Stopwatch state
  const timerKey = `vo2_ipad_timer_${params.sessionId}`;
  let timerState = (() => {
    try {
      return JSON.parse(sessionStorage.getItem(timerKey)) || { running: false, startedAtMs: 0, elapsedMs: 0 };
    } catch {
      return { running: false, startedAtMs: 0, elapsedMs: 0 };
    }
  })();
  const saveTimer = () => {
    try { sessionStorage.setItem(timerKey, JSON.stringify(timerState)); } catch {}
  };
  const getTimerElapsedSec = () => {
    const ms = timerState.elapsedMs + (timerState.running ? Date.now() - timerState.startedAtMs : 0);
    return Math.max(0, Math.floor(ms / 1000));
  };

  function getActiveStepsArray() {
    if (!sessionState) return [];
    if (sessionState.isCombined && sessionState.modality !== "cycling" && uiPrefs.activePhaseTab === "max_ramp") {
      if (!Array.isArray(sessionState.maxPhaseSteps)) sessionState.maxPhaseSteps = [];
      return sessionState.maxPhaseSteps;
    }
    if (!Array.isArray(sessionState.steps)) sessionState.steps = [];
    return sessionState.steps;
  }

  function isCurrentlyInclineRampMode() {
    if (!sessionState || sessionState.modality === "cycling") return false;
    if (sessionState.isPureRunningMax || sessionState.protocolType === "vo2_max") return true;
    if (sessionState.isCombined && uiPrefs.activePhaseTab === "max_ramp") return true;
    return false;
  }

  function getActiveStepDurationSec() {
    if (isCurrentlyInclineRampMode() && sessionState?.isCombined) return 60;
    return Number(sessionState?.stepDurationSec) || (sessionState?.modality === "cycling" ? 240 : 180);
  }

  let ipadClockIntervalId = null;
  let ipadUnsubscribeSnapshot = null;

  function shutdownIpadLiveConnections(stopRunningClock = true) {
    if (pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
    if (ipadUnsubscribeSnapshot) {
      try { ipadUnsubscribeSnapshot(); } catch {}
      ipadUnsubscribeSnapshot = null;
    }
    if (stopRunningClock && timerState.running) {
      timerState.elapsedMs += Date.now() - timerState.startedAtMs;
      timerState.running = false;
      saveTimer();
    }
    if (ipadClockIntervalId) {
      clearInterval(ipadClockIntervalId);
      ipadClockIntervalId = null;
    }
  }

  // Compute live step progression state for the Guided Assistant Bar & Stopwatch!
  function computeLiveGuideProgression(elapsed) {
    const steps = getActiveStepsArray();
    const n = steps.length;
    const isCycling = sessionState?.modality === "cycling";
    const isRamp = isCurrentlyInclineRampMode();
    const unit = sessionState?.unit || (isCycling ? "Watt" : "km/t");
    const durSec = getActiveStepDurationSec();
    const pauseSec = isRamp ? 0 : (Number(sessionState?.lactateSampleSec) || 0);
    const incGuess = isRamp ? 0 : (Number(sessionState?.incrementGuess) || (isCycling ? 30 : 1.0));

    const fmtPct = (v) => {
      const num = Number(v) || 0;
      return `${num.toFixed(num % 1 === 0 ? 0 : 1)} %`;
    };

    const fmtCurrentStep = (stObj) => {
      if (!stObj) return "–";
      const val = stObj.intensity;
      const base = val !== null && val !== undefined && val !== "" ? `${val} ${unit}` : `– ${unit}`;
      if (isRamp) {
        return `${base} · ${fmtPct(stObj.inclinePct)} hældning`;
      }
      return base;
    };

    // Format NEXT step specifically around Hældningsskift when in Max-Ramp mode!
    const buildNextStepDisplay = (curSt, nxtSt, nxtIndex) => {
      if (!nxtSt) {
        const last = steps[n - 1];
        if (isRamp) {
          const curInc = Number(last?.inclinePct) || 0;
          const nxtInc = +(curInc + 1.0).toFixed(1);
          return {
            kicker: "⛰️ EFTER DETTE TRIN (HÆLDNINGSSKIFT)",
            main: `${fmtPct(nxtInc)} hældning`,
            sub: `(+1 % · fast ${last?.intensity ?? "–"} ${unit})`,
            shortTarget: `${fmtPct(nxtInc)} hældning`
          };
        }
        const nxtVal = last?.intensity !== null && last?.intensity !== undefined
          ? `${+(Number(last.intensity) + incGuess).toFixed(1)} ${unit}`
          : "Ekstra trin";
        return {
          kicker: "EFTER DETTE TRIN",
          main: nxtVal,
          sub: "Sidste planlagte trin",
          shortTarget: nxtVal
        };
      }

      if (isRamp) {
        const curInc = Number(curSt?.inclinePct) || 0;
        const nxtInc = Number(nxtSt?.inclinePct) || 0;
        const dInc = +(nxtInc - curInc).toFixed(1);
        const curSpd = numOrNull(curSt?.intensity);
        const nxtSpd = numOrNull(nxtSt?.intensity);
        const spdChanged = curSpd !== null && nxtSpd !== null && Math.abs(nxtSpd - curSpd) >= 0.1;

        const kicker = dInc > 0
          ? "⛰️ NÆSTE TRIN (SKIFT HÆLDNING OP TIL)"
          : dInc < 0
          ? "⛰️ NÆSTE TRIN (SÆNK HÆLDNING TIL)"
          : "⛰️ NÆSTE TRIN (FAST HÆLDNING)";
        const main = spdChanged
          ? `${nxtSpd} ${unit} · ${fmtPct(nxtInc)}`
          : `${fmtPct(nxtInc)} hældning`;
        const deltaTxt = dInc > 0 ? `+${dInc % 1 === 0 ? dInc.toFixed(0) : dInc.toFixed(1)}%` : dInc < 0 ? `${dInc}%` : "uændret";
        const sub = `${nxtSt.name || `Min ${nxtIndex + 1}`} (${deltaTxt}${nxtSpd ? ` · ${nxtSpd} ${unit}` : ""})`;
        return { kicker, main, sub, shortTarget: `${fmtPct(nxtInc)} hældning` };
      }

      const main = nxtSt.intensity !== null && nxtSt.intensity !== undefined ? `${nxtSt.intensity} ${unit}` : `– ${unit}`;
      return {
        kicker: "NÆSTE TRIN (SÆT OP TIL)",
        main,
        sub: nxtSt.name || `Trin ${nxtIndex + 1}`,
        shortTarget: main
      };
    };

    if (n === 0) {
      return {
        mode: "empty",
        curIdx: -1,
        nextIdx: null,
        remSec: null,
        pctDone: 0,
        isWarn30: false,
        curKicker: "INGEN TRIN",
        curMain: "Tilføj et trin for at starte",
        curTimeBadge: "–",
        nextKicker: "NÆSTE TRIN",
        nextMain: isRamp ? "0 % hældning" : `Nyt trin (${unit})`,
        nextSub: "Klik + Ekstra trin",
        nextShortTarget: "",
        actionKey: "add_first",
        actionKind: "add_and_start",
        actionTargetIdx: 0,
        actionBtnClass: "guide-action-btn is-start",
        actionLabel: "+ Opret & Start Trin 1 Nu"
      };
    }

    const clockActive = Boolean(timerState.running || elapsed > 0);

    if (clockActive) {
      for (let i = 0; i < n; i++) {
        const st = steps[i];
        const sSec = parseFlexibleMmSsToSec(st.startTime);
        let eSec = parseFlexibleMmSsToSec(st.endTime);
        if (sSec !== null && eSec === null) eSec = sSec + durSec;

        if (sSec !== null && eSec !== null && eSec > sSec && elapsed >= sSec && elapsed < eSec) {
          const remSec = eSec - elapsed;
          const span = Math.max(1, eSec - sSec);
          const pctDone = Math.min(100, Math.max(0, ((elapsed - sSec) / span) * 100));
          const isWarn30 = timerState.running && remSec <= 30;
          const nxt = i + 1 < n ? steps[i + 1] : null;
          const nxtInfo = buildNextStepDisplay(st, nxt, i + 1);

          return {
            mode: "in_step",
            curIdx: i,
            nextIdx: nxt ? i + 1 : null,
            remSec,
            pctDone,
            isWarn30,
            curKicker: `AKTUELT · ${(st.name || `Trin ${i + 1}`).toUpperCase()}`,
            curMain: fmtCurrentStep(st),
            curTimeBadge: isWarn30 ? `⚠️ ${secToMmSs(remSec)} tilbage` : `${secToMmSs(remSec)} tilbage`,
            nextKicker: nxtInfo.kicker,
            nextMain: nxtInfo.main,
            nextSub: nxtInfo.sub,
            nextShortTarget: nxtInfo.shortTarget,
            actionKey: nxt && (isCycling || isRamp)
              ? `next_cont_${i + 1}`
              : `end_cur_${i}`,
            actionKind: nxt && (isCycling || isRamp)
              ? "start_step_now"
              : "end_step_now",
            actionTargetIdx: nxt && (isCycling || isRamp) ? i + 1 : i,
            actionBtnClass: "guide-action-btn is-end",
            actionLabel: nxt && isRamp
              ? `⛰️ Skift til ${fmtPct(nxt.inclinePct)} Nu`
              : nxt && isCycling
              ? `▶ Skift til ${nxt.name || `Trin ${i + 2}`} Nu`
              : `⏹ Slut ${st.name || `Trin ${i + 1}`} Nu`
          };
        }
      }

      let lastStartedIdx = -1;
      let lastEndSec = 0;
      for (let i = 0; i < n; i++) {
        const sSec = parseFlexibleMmSsToSec(steps[i].startTime);
        if (sSec !== null && sSec <= elapsed) {
          lastStartedIdx = i;
          lastEndSec = parseFlexibleMmSsToSec(steps[i].endTime) ?? (sSec + durSec);
        }
      }

      if (lastStartedIdx >= 0 && elapsed >= lastEndSec) {
        const finishedStep = steps[lastStartedIdx];
        const pauseElapsed = elapsed - lastEndSec;
        const candNextIdx = lastStartedIdx + 1;

        if (candNextIdx < n) {
          const nxt = steps[candNextIdx];
          const nxtInfo = buildNextStepDisplay(finishedStep, nxt, candNextIdx);
          return {
            mode: "in_pause",
            curIdx: candNextIdx,
            prevFinishedIdx: lastStartedIdx,
            nextIdx: candNextIdx,
            remSec: 0,
            pauseElapsed,
            pctDone: 100,
            isWarn30: false,
            curKicker: isRamp
              ? `⛰️ SKIFT HÆLDNING EFTER ${(finishedStep.name || `Min ${lastStartedIdx + 1}`).toUpperCase()}`
              : `⏸ PAUSE EFTER ${(finishedStep.name || `Trin ${lastStartedIdx + 1}`).toUpperCase()}`,
            curMain: `${fmtCurrentStep(finishedStep)} færdig`,
            curTimeBadge: pauseSec > 0 ? `Pause: ${pauseElapsed}s / ${pauseSec}s` : `Færdig (+${pauseElapsed}s)`,
            nextKicker: isRamp ? "⚡ SÆT HÆLDNING OP TIL" : "⚡ SÆT OP TIL NÆSTE TRIN",
            nextMain: nxtInfo.main,
            nextSub: nxtInfo.sub,
            nextShortTarget: nxtInfo.shortTarget,
            actionKey: `start_next_${candNextIdx}`,
            actionKind: "start_step_now",
            actionTargetIdx: candNextIdx,
            actionBtnClass: "guide-action-btn is-start-pulse",
            actionLabel: `▶ Start ${nxt.name || `Trin ${candNextIdx + 1}`} Nu (${nxtInfo.main})`
          };
        } else {
          const nxtInfo = buildNextStepDisplay(finishedStep, null, n);
          return {
            mode: "all_planned_done",
            curIdx: lastStartedIdx,
            nextIdx: null,
            remSec: 0,
            pauseElapsed,
            pctDone: 100,
            isWarn30: false,
            curKicker: `✓ ${(finishedStep.name || `Trin ${lastStartedIdx + 1}`).toUpperCase()} GENNEMFØRT`,
            curMain: fmtCurrentStep(finishedStep),
            curTimeBadge: `+${pauseElapsed}s efter slut`,
            nextKicker: isRamp ? "FORTSÆTTER RAMPEN (+1% HÆLDNING)?" : "FORTSÆTTER UDØVEREN?",
            nextMain: nxtInfo.main,
            nextSub: "Tilføjer & starter nyt trin",
            nextShortTarget: nxtInfo.shortTarget,
            actionKey: `add_extra_after_${n}`,
            actionKind: "add_and_start",
            actionTargetIdx: n,
            actionBtnClass: "guide-action-btn is-start",
            actionLabel: `+ Start ${isRamp ? `Min ${n}–${n + 1}` : `Trin ${n + 1}`} Nu (${nxtInfo.main})`
          };
        }
      }
    }

    // Before clock starts: pick first unstarted / unfinished step
    let readyIdx = 0;
    if (!isCycling && !isRamp) {
      const firstNoStart = steps.findIndex((s) => !String(s.startTime || "").trim());
      if (firstNoStart >= 0) readyIdx = firstNoStart;
      else {
        const firstNoLac = steps.findIndex((s) => s.lactate === null);
        readyIdx = firstNoLac >= 0 ? firstNoLac : 0;
      }
    } else if (isRamp) {
      readyIdx = 0;
    } else {
      const firstNoLac = steps.findIndex((s) => s.lactate === null);
      readyIdx = firstNoLac >= 0 ? firstNoLac : 0;
    }

    const curSt = steps[readyIdx];
    const nxtSt = readyIdx + 1 < n ? steps[readyIdx + 1] : null;
    const nxtInfo = buildNextStepDisplay(curSt, nxtSt, readyIdx + 1);
    const hasCurStart = Boolean(String(curSt?.startTime || "").trim());
    const startContinuousClock = (isCycling || isRamp) && !timerState.running && elapsed === 0;

    return {
      mode: "ready",
      curIdx: readyIdx,
      nextIdx: nxtSt ? readyIdx + 1 : null,
      remSec: durSec,
      pctDone: 0,
      isWarn30: false,
      curKicker: `${hasCurStart && !isCycling && !isRamp ? "VALGT" : "KLAR TIL START"} · ${(curSt?.name || `Trin ${readyIdx + 1}`).toUpperCase()}`,
      curMain: fmtCurrentStep(curSt),
      curTimeBadge: `Varighed ${secToMmSs(durSec)}`,
      nextKicker: nxtInfo.kicker,
      nextMain: nxtInfo.main,
      nextSub: nxtInfo.sub,
      nextShortTarget: nxtInfo.shortTarget,
      actionKey: startContinuousClock
        ? "start_cont_clock_0"
        : (!hasCurStart ? `start_ready_${readyIdx}` : `end_ready_${readyIdx}`),
      actionKind: startContinuousClock
        ? "start_clock_and_first"
        : (!hasCurStart ? "start_step_now" : "end_step_now"),
      actionTargetIdx: readyIdx,
      actionBtnClass: !hasCurStart || startContinuousClock
        ? "guide-action-btn is-start"
        : "guide-action-btn is-end",
      actionLabel: startContinuousClock
        ? `▶ Start ${isRamp ? "rampe" : "test"} & ur Nu (${fmtCurrentStep(curSt)})`
        : (!hasCurStart
            ? `▶ Start ${curSt?.name || `Trin ${readyIdx + 1}`} Nu (${fmtCurrentStep(curSt)})`
            : `⏹ Slut ${curSt?.name || `Trin ${readyIdx + 1}`} Nu`)
    };
  }

  function updateLiveClockAndAlertDom() {
    if (!sessionState || sessionState.status === "wiped" || sessionState.status === "locked") return;
    const elapsed = getTimerElapsedSec();
    const mmss = secToMmSs(elapsed) || "00:00";

    const disp = document.getElementById("ipadLiveClockDisplay");
    if (disp) disp.textContent = mmss;

    const miniClock = document.getElementById("ipadTopbarMiniClock");
    if (miniClock) miniClock.textContent = timerState.running ? mmss : "Ur";

    const prog = computeLiveGuideProgression(elapsed);
    const isRamp = isCurrentlyInclineRampMode();

    const widget = document.getElementById("ipadStandaloneClockCard");
    const alertBox = document.getElementById("ipadClockCountdownStatus");
    if (widget && alertBox) {
      if (!timerState.running) {
        widget.classList.remove("is-warning-30s", "is-alert-due");
        const idleHtml = `<span class="ipad-clock-idle-hint">Start uret samtidig med testen (eller tryk <strong>Start Nu</strong> i guiden herunder)</span>`;
        if (alertBox._lastHtml !== idleHtml) { alertBox.innerHTML = idleHtml; alertBox._lastHtml = idleHtml; }
      } else if (prog.mode === "in_step") {
        const steps = getActiveStepsArray();
        const stepLabel = esc(steps[prog.curIdx]?.name || `Trin ${prog.curIdx + 1}`);
        if (prog.isWarn30) {
          widget.classList.add("is-warning-30s");
          widget.classList.remove("is-alert-due");
          const actionHint = isRamp
            ? `Gør klar til hældningsskift → <strong>${esc(prog.nextShortTarget || "næste %")}</strong>!`
            : "Gør klar til laktatprøve / test!";
          const wHtml = `<span class="ipad-clock-warn-pill">⚠️ <strong>${prog.remSec}s tilbage</strong> af ${stepLabel} — ${actionHint}</span>`;
          if (alertBox._lastHtml !== wHtml) { alertBox.innerHTML = wHtml; alertBox._lastHtml = wHtml; }
        } else {
          widget.classList.remove("is-warning-30s", "is-alert-due");
          const aHtml = `<span class="ipad-clock-active-pill">▶ Aktivt: <strong>${stepLabel}</strong> · Resttid: <strong>${secToMmSs(prog.remSec)}</strong></span>`;
          if (alertBox._lastHtml !== aHtml) { alertBox.innerHTML = aHtml; alertBox._lastHtml = aHtml; }
        }
      } else if (prog.mode === "in_pause" && prog.pauseElapsed <= 12) {
        widget.classList.remove("is-warning-30s");
        widget.classList.add("is-alert-due");
        const steps = getActiveStepsArray();
        const prevLbl = esc(steps[prog.prevFinishedIdx]?.name || "Interval");
        const dHtml = `<span class="ipad-clock-due-pill">🔔 <strong>${prevLbl} udløbet!</strong> ${isRamp ? `Skift hældning til ${esc(prog.nextShortTarget)}` : "Tag laktat & sæt båndet op"}</span>`;
        if (alertBox._lastHtml !== dHtml) { alertBox.innerHTML = dHtml; alertBox._lastHtml = dHtml; }
      } else {
        widget.classList.remove("is-warning-30s", "is-alert-due");
        const rHtml = `<span class="ipad-clock-idle-hint">Ur kører (${mmss})</span>`;
        if (alertBox._lastHtml !== rHtml) { alertBox.innerHTML = rHtml; alertBox._lastHtml = rHtml; }
      }
    }

    const guideBar = document.getElementById("ipadLiveGuideBar");
    if (guideBar) {
      guideBar.classList.toggle("is-warn-30s", Boolean(prog.isWarn30));
      guideBar.classList.toggle("is-pause-ready", prog.mode === "in_pause");

      const curSlot = document.getElementById("ipadGuideCurrentSlot");
      if (curSlot) {
        const curHtml = `
          <div class="guide-kicker">${esc(prog.curKicker)}</div>
          <div class="guide-cur-row">
            <span class="guide-big-val">${esc(prog.curMain)}</span>
            <span class="guide-rem-pill ${prog.isWarn30 ? "is-warn" : prog.mode === "in_pause" ? "is-pause" : ""}">${esc(prog.curTimeBadge)}</span>
          </div>
          <div class="guide-prog-track"><div class="guide-prog-fill ${prog.isWarn30 ? "is-warn" : ""}" style="width:${prog.pctDone.toFixed(1)}%;"></div></div>
        `;
        if (curSlot._lastHtml !== curHtml) {
          curSlot.innerHTML = curHtml;
          curSlot._lastHtml = curHtml;
        }
      }

      const nextSlot = document.getElementById("ipadGuideNextSlot");
      if (nextSlot) {
        const nextHtml = `
          <div class="guide-kicker ${prog.mode === "in_pause" || isRamp ? "is-highlight" : ""}">${esc(prog.nextKicker)}</div>
          <div class="guide-next-row">
            <span class="guide-next-val">${esc(prog.nextMain)}</span>
            <span class="guide-next-sub">${esc(prog.nextSub)}</span>
          </div>
        `;
        if (nextSlot._lastHtml !== nextHtml) {
          nextSlot.innerHTML = nextHtml;
          nextSlot._lastHtml = nextHtml;
        }
      }

      if (isRamp) {
        const rampIncInp = document.getElementById("ipadGuideRampInclineInp");
        const activeSteps = getActiveStepsArray();
        const refIdx = prog.curIdx >= 0 && prog.curIdx < activeSteps.length ? prog.curIdx : 0;
        if (rampIncInp && document.activeElement !== rampIncInp && activeSteps[refIdx]) {
          rampIncInp.dataset.targetIdx = String(refIdx);
          const v = String(activeSteps[refIdx].inclinePct ?? 0);
          if (rampIncInp.value !== v) rampIncInp.value = v;
        }
      }

      const actSlot = document.getElementById("ipadGuideActionSlot");
      if (actSlot && sessionState.status !== "locked") {
        const fullKey = `${prog.actionKey}|${prog.actionLabel}`;
        if (actSlot.dataset.actionKey !== fullKey) {
          actSlot.dataset.actionKey = fullKey;
          actSlot.innerHTML = `
            <button
              type="button"
              id="ipadGuidePrimaryActionBtn"
              class="${prog.actionBtnClass}"
              data-akind="${prog.actionKind}"
              data-aidx="${prog.actionTargetIdx}"
            >${esc(prog.actionLabel)}</button>
          `;
          actSlot.querySelector("#ipadGuidePrimaryActionBtn")?.addEventListener("click", (ev) => {
            const btn = ev.currentTarget;
            handleGuidePrimaryAction(btn.dataset.akind, Number(btn.dataset.aidx));
          });
        }
      }
    }
  }

  function handleGuidePrimaryAction(actionKind, targetIdx) {
    if (!sessionState || sessionState.status === "locked") return;
    const steps = getActiveStepsArray();
    const isRamp = isCurrentlyInclineRampMode();

    if ((actionKind === "start_step_now" || actionKind === "start_clock_and_first" || actionKind === "add_and_start") && !timerState.running && timerState.elapsedMs === 0) {
      timerState.startedAtMs = Date.now();
      timerState.running = true;
      saveTimer();
    }

    const nowMmSs = secToMmSs(getTimerElapsedSec()) || "00:00";

    if (actionKind === "start_clock_and_first") {
      if (steps[0]) {
        // On continuous Cycling or Running Max-Ramp starting at 00:00, shift whole continuous schedule cleanly from nowMmSs
        steps[0].endTime = "";
        applyStartTimeSmart(0, nowMmSs);
      }
      queuePushToCloud();
      renderIpadScreen();
      return;
    }

    if (actionKind === "start_step_now") {
      if (steps[targetIdx]) {
        if (targetIdx > 0 && steps[targetIdx - 1]) {
          if (!String(steps[targetIdx - 1].endTime || "").trim() || isRamp || sessionState.modality === "cycling") {
            steps[targetIdx - 1].endTime = nowMmSs;
          }
        }
        if (isRamp || sessionState.modality === "cycling") {
          steps[targetIdx].endTime = ""; // allow continuous cascade from exact switch timestamp!
        }
        applyStartTimeSmart(targetIdx, nowMmSs);
        queuePushToCloud();
        renderIpadScreen();
      }
      return;
    }

    if (actionKind === "end_step_now") {
      if (steps[targetIdx]) {
        steps[targetIdx].endTime = nowMmSs;
        steps[targetIdx].timeEnteredByUser = true;
        steps[targetIdx].manualTouched = true;
        queuePushToCloud();
        renderIpadScreen();
      }
      return;
    }

    if (actionKind === "add_and_start") {
      const nextNum = steps.length + 1;
      const last = steps[steps.length - 1];
      const inc = isRamp ? 0 : (Number(sessionState.incrementGuess) || (sessionState.modality === "cycling" ? 30 : 1.0));
      const nextInt = last?.intensity !== null && last?.intensity !== undefined
        ? +(Number(last.intensity) + inc).toFixed(1)
        : (sessionState.modality === "cycling" ? 150 : 10);
      const nextIncline = isRamp
        ? Math.max(0, +((Number(last?.inclinePct) || 0) + 1.0).toFixed(1))
        : (Number(sessionState.fixedInclinePct) || 0);
      const durSec = getActiveStepDurationSec();
      const nowSec = parseFlexibleMmSsToSec(nowMmSs) || 0;

      steps.push({
        id: `${isRamp ? "ms" : "s"}_ipad_${Date.now()}_${nextNum}`,
        name: isRamp ? `Min ${nextNum - 1}–${nextNum}` : `Interval ${nextNum}`,
        intensity: nextInt,
        inclinePct: sessionState.modality !== "cycling" ? nextIncline : null,
        startTime: secToMmSs(nowSec),
        endTime: secToMmSs(nowSec + durSec),
        lactate: null,
        hr: null
      });
      queuePushToCloud();
      renderIpadScreen();
    }
  }

  ipadClockIntervalId = setInterval(updateLiveClockAndAlertDom, 250);

  // Load cached backup first if offline
  const existingBackups = loadIpadLocalBackups();
  if (existingBackups[params.sessionId]) {
    sessionState = JSON.parse(JSON.stringify(existingBackups[params.sessionId]));
  }

  try {
    const conn = await getFirestoreForLiveCapture({ projectId: params.projectId, apiKey: params.apiKey });
    sdk = conn.sdk;
    db = conn.db;
    docRef = sdk.doc(db, LIVE_COLLECTION, params.sessionId);
  } catch (err) {
    console.warn("Kunne ikke nå Firestore fra iPad:", err);
  }

  const queuePushToCloud = (immediate = false) => {
    if (!sessionState || sessionState.status === "wiped") return;
    sessionState.updatedAt = Date.now();
    sessionState.hasIpadEdits = true;
    upsertSingleIpadBackup(params.sessionId, sessionState, params);

    if (!docRef || !sdk) {
      syncBadgeState = "offline";
      updateTopStatusIconOnly();
      return;
    }

    const doWrite = async () => {
      if (!docRef || isApplyingSnap || sessionState.status === "wiped") return;
      try {
        syncBadgeState = "saving";
        updateTopStatusIconOnly();
        await sdk.updateDoc(docRef, {
          status: sessionState.status === "locked" ? "locked" : "open",
          updatedAt: Date.now(),
          ipadConnectedAt: sessionState.ipadConnectedAt || Date.now(),
          hasIpadEdits: true,
          inclineEditedOnIpad: Boolean(sessionState.inclineEditedOnIpad),
          fixedInclinePct: numOrNull(sessionState.fixedInclinePct) ?? 0,
          athleteInfo: sessionState.athleteInfo || null,
          steps: sessionState.steps || [],
          maxPhaseSteps: sessionState.maxPhaseSteps || [],
          maxSummary: sessionState.maxSummary || {},
          peakPowerAttempts: sessionState.peakPowerAttempts || []
        });
        syncBadgeState = sessionState.status === "locked" ? "locked" : "online";
        updateTopStatusIconOnly();
      } catch (err) {
        console.warn("iPad push fejl:", err);
        syncBadgeState = navigator.onLine ? (sessionState.status === "locked" ? "locked" : "offline") : "offline";
        updateTopStatusIconOnly();
      }
    };

    if (pushTimer) clearTimeout(pushTimer);
    if (immediate) doWrite();
    else pushTimer = setTimeout(doWrite, 220);
  };

  function updateTopStatusIconOnly() {
    const badge = document.getElementById("ipadSyncStatusPill");
    const bCnt = document.getElementById("ipadBackupsCountSpan");
    if (bCnt) bCnt.textContent = String(Object.keys(loadIpadLocalBackups()).length);
    if (!badge) return;

    const states = {
      connecting: { cls: "st-syncing", title: "Forbinder til PC...", icon: `<span class="sync-dot"></span>` },
      saving: { cls: "st-syncing", title: "Synkroniserer ændring...", icon: `<span class="sync-dot"></span>` },
      online: {
        cls: "st-online",
        title: "Forbundet & synkroniseret med PC",
        icon: `<span class="sync-dot"></span><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>`
      },
      offline: {
        cls: "st-offline",
        title: "Offline — gemmer sikkert lokalt på iPad",
        icon: `<span class="sync-dot"></span><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><line x1="1" y1="1" x2="23" y2="23"/><path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55"/><path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>`
      },
      locked: { cls: "st-locked", title: "Afsluttet & låst", icon: `🔒` },
      wiped: { cls: "st-offline", title: "Slettet centralt", icon: `🗑️` }
    };
    const info = states[syncBadgeState] || states.online;
    badge.className = `ipad-sync-icon-badge ${info.cls}`;
    badge.title = info.title;
    badge.setAttribute("aria-label", info.title);
    badge.innerHTML = info.icon;
  }

  // Non-overwriting StartTime -> EndTime helper!
  // ONLY auto-fills EndTime (`StartTime + stepDuration`) when EndTime is currently EMPTY!
  function applyStartTimeSmart(stepIdx, rawStartVal) {
    const arr = getActiveStepsArray();
    const st = arr[stepIdx];
    if (!st) return;

    const cleanRaw = String(rawStartVal ?? "").trim();
    if (!cleanRaw) {
      st.startTime = "";
      st.startCleared = true;
      return;
    }

    const parsedSec = parseFlexibleMmSsToSec(cleanRaw);
    const durSec = getActiveStepDurationSec();

    if (parsedSec === null) {
      st.startTime = cleanRaw;
      return;
    }

    st.startTime = secToMmSs(parsedSec);
    const currentEnd = String(st.endTime || "").trim();

    // ONLY auto-fill Sluttid when Sluttid is EMPTY — never overwrite an already-entered Sluttid!
    if (!currentEnd) {
      st.endTime = secToMmSs(parsedSec + durSec);
    }

    st.startCleared = false;
    // On continuous protocols without pauses (Cycling OR Running Max-Ramp), cascade untouched subsequent steps!
    if (sessionState.modality === "cycling" || isCurrentlyInclineRampMode()) {
      let prevEndSec = parseFlexibleMmSsToSec(st.endTime) ?? (parsedSec + durSec);
      for (let k = stepIdx + 1; k < arr.length; k++) {
        const nxt = arr[k];
        if (nxt.manualTouched) break;
        nxt.startTime = secToMmSs(prevEndSec);
        nxt.endTime = secToMmSs(prevEndSec + durSec);
        prevEndSec += durSec;
      }
    }
  }

  // ============================================================================
  // FAST TOUCH TIME QUICK-PICKER MODAL (2 taps: Minute -> Second, or 1-tap preset!)
  // ============================================================================
  function openTouchTimePicker({ stepIdx, field }) {
    const arr = getActiveStepsArray();
    const st = arr[stepIdx];
    if (!st || sessionState?.status === "locked") return;

    const isStart = field === "startTime";
    const durSec = getActiveStepDurationSec();
    const durMinTxt = (durSec / 60).toFixed(durSec % 60 === 0 ? 0 : 1);
    const pauseSec = isCurrentlyInclineRampMode() ? 0 : (Number(sessionState.lactateSampleSec) || 0);

    const currentRaw = String(st[field] || "").trim();
    const currentSec = parseFlexibleMmSsToSec(currentRaw);

    // Smart baseline minute/second when opening picker on an empty field
    let defaultBaseSec = 0;
    if (currentSec !== null) {
      defaultBaseSec = currentSec;
    } else if (isStart) {
      const prevEnd = stepIdx > 0 ? parseFlexibleMmSsToSec(arr[stepIdx - 1]?.endTime) : null;
      if (prevEnd !== null) defaultBaseSec = prevEnd + pauseSec;
      else if (timerState.running || timerState.elapsedMs > 0) defaultBaseSec = getTimerElapsedSec();
    } else {
      const ownStart = parseFlexibleMmSsToSec(st.startTime);
      if (ownStart !== null) defaultBaseSec = ownStart + durSec;
      else if (timerState.running || timerState.elapsedMs > 0) defaultBaseSec = getTimerElapsedSec();
    }

    let selMin = Math.min(59, Math.max(0, Math.floor(defaultBaseSec / 60)));
    let selSec = Math.min(59, Math.max(0, defaultBaseSec % 60));
    let minBankOffset = selMin >= 24 ? 24 : 0; // 0..23 or 24..47

    let pickerModal = document.getElementById("ipadTimePickerModal");
    if (!pickerModal) {
      pickerModal = document.createElement("div");
      pickerModal.id = "ipadTimePickerModal";
      pickerModal.className = "modal-backdrop ipad-allowed-modal hidden";
      document.body.appendChild(pickerModal);
    }

    const commitChosenSec = (secOrEmpty) => {
      if (secOrEmpty === null) {
        st[field] = "";
        if (isStart) st.startCleared = true;
        else { st.endCleared = true; st.manualTouched = false; }
      } else {
        const formatted = secToMmSs(Math.max(0, secOrEmpty));
        if (isStart) {
          applyStartTimeSmart(stepIdx, formatted);
        } else {
          st.endTime = formatted;
          st.timeEnteredByUser = true;
          st.manualTouched = true;
        }
      }
      pickerModal.classList.add("hidden");
      queuePushToCloud();
      renderIpadScreen();
    };

    const buildPresets = () => {
      const presets = [];
      if (isStart) {
        if (!currentRaw) {
          const nowS = getTimerElapsedSec();
          presets.push({ label: `⏱ Ur nu (${secToMmSs(nowS)})`, sec: nowS, accent: true });
        }
        if (stepIdx === 0) {
          presets.push({ label: "00:00", sec: 0 });
          presets.push({ label: "00:30", sec: 30 });
          presets.push({ label: "01:00", sec: 60 });
        } else {
          const prevEnd = parseFlexibleMmSsToSec(arr[stepIdx - 1]?.endTime);
          if (prevEnd !== null) {
            if (pauseSec > 0) {
              presets.push({ label: `+${pauseSec}s pause → ${secToMmSs(prevEnd + pauseSec)}`, sec: prevEnd + pauseSec, accent: true });
            } else {
              presets.push({ label: `Direkte → ${secToMmSs(prevEnd)}`, sec: prevEnd, accent: true });
            }
            presets.push({ label: `+45s → ${secToMmSs(prevEnd + 45)}`, sec: prevEnd + 45 });
            presets.push({ label: `+60s → ${secToMmSs(prevEnd + 60)}`, sec: prevEnd + 60 });
          }
        }
      } else {
        const ownStart = parseFlexibleMmSsToSec(st.startTime);
        if (ownStart !== null) {
          presets.push({ label: `+${durMinTxt}m → ${secToMmSs(ownStart + durSec)}`, sec: ownStart + durSec, accent: true });
        }
        const nowS = getTimerElapsedSec();
        if (timerState.running || timerState.elapsedMs > 0) {
          presets.push({ label: `⏱ Ur nu (${secToMmSs(nowS)})`, sec: nowS });
        }
        if (currentSec !== null) {
          presets.push({ label: `-15s (${secToMmSs(Math.max(0, currentSec - 15))})`, sec: Math.max(0, currentSec - 15) });
          presets.push({ label: `+15s (${secToMmSs(currentSec + 15)})`, sec: currentSec + 15 });
        }
      }
      return presets;
    };

    const renderPickerDom = () => {
      const previewStr = secToMmSs(selMin * 60 + selSec);
      const presets = buildPresets();
      const mins = Array.from({ length: 24 }, (_, i) => minBankOffset + i);
      const secs = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];

      pickerModal.innerHTML = `
        <div class="modal-card ipad-tp-card" role="dialog" aria-modal="true">
          <div class="ipad-tp-header">
            <div>
              <span class="ipad-tp-sub">${esc(st.name || `Trin ${stepIdx + 1}`)}</span>
              <h3 class="ipad-tp-title">${isStart ? "Vælg Starttid" : "Vælg Sluttid"}</h3>
            </div>
            <div class="ipad-tp-preview">${previewStr}</div>
            <div class="btn-group">
              <button type="button" id="tpManualKeyboardBtn" class="btn btn-ghost btn-xs" title="Indtast med tastatur">⌨️ Tast</button>
              <button type="button" id="tpCloseX" class="btn btn-ghost btn-xs">✕</button>
            </div>
          </div>

          <div class="ipad-tp-body">
            ${presets.length ? `
              <div class="ipad-tp-presets">
                ${presets.map((p, i) => `
                  <button type="button" class="ipad-tp-preset-btn ${p.accent ? "is-accent" : ""}" data-psec="${p.sec}">${esc(p.label)}</button>
                `).join("")}
              </div>
            ` : ""}

            <div class="ipad-tp-section-head">
              <span>Minutter</span>
              <button type="button" id="tpToggleMinBankBtn" class="btn btn-ghost btn-xs" style="padding:1px 7px;font-size:11px;">
                ${minBankOffset === 0 ? "Vis 24–47 min →" : "← Vis 00–23 min"}
              </button>
            </div>
            <div class="ipad-tp-min-grid">
              ${mins.map((m) => `
                <button type="button" class="ipad-tp-num-btn ${m === selMin ? "active" : ""}" data-min="${m}">${String(m).padStart(2, "0")}</button>
              `).join("")}
            </div>

            <div class="ipad-tp-section-head" style="margin-top:10px;">
              <span>Sekunder</span>
              <div style="display:flex;gap:4px;">
                <button type="button" id="tpSecMinus1" class="btn btn-ghost btn-xs" style="padding:1px 8px;">-1s</button>
                <button type="button" id="tpSecPlus1" class="btn btn-ghost btn-xs" style="padding:1px 8px;">+1s</button>
              </div>
            </div>
            <div class="ipad-tp-sec-grid">
              ${secs.map((s) => `
                <button type="button" class="ipad-tp-num-btn ${s === selSec ? "active" : ""}" data-sec="${s}">:${String(s).padStart(2, "0")}</button>
              `).join("")}
            </div>
          </div>

          <div class="ipad-tp-footer">
            <button type="button" id="tpClearBtn" class="btn btn-ghost btn-sm" style="color:#b91c1c;">Ryd tid</button>
            <div class="btn-group">
              <button type="button" id="tpCancelBtn" class="btn btn-secondary btn-sm">Annullér</button>
              <button type="button" id="tpConfirmBtn" class="btn btn-primary btn-sm" style="padding:7px 18px;font-weight:800;">✓ Sæt ${previewStr}</button>
            </div>
          </div>
        </div>`;

      pickerModal.querySelector("#tpCloseX")?.addEventListener("click", () => pickerModal.classList.add("hidden"));
      pickerModal.querySelector("#tpCancelBtn")?.addEventListener("click", () => pickerModal.classList.add("hidden"));
      pickerModal.querySelector("#tpClearBtn")?.addEventListener("click", () => commitChosenSec(null));
      pickerModal.querySelector("#tpConfirmBtn")?.addEventListener("click", () => commitChosenSec(selMin * 60 + selSec));

      pickerModal.querySelectorAll(".ipad-tp-preset-btn").forEach((b) => {
        b.addEventListener("click", () => commitChosenSec(Number(b.dataset.psec)));
      });

      pickerModal.querySelector("#tpToggleMinBankBtn")?.addEventListener("click", () => {
        minBankOffset = minBankOffset === 0 ? 24 : 0;
        renderPickerDom();
      });

      pickerModal.querySelectorAll("[data-min]").forEach((b) => {
        b.addEventListener("click", () => {
          selMin = Number(b.dataset.min);
          renderPickerDom();
        });
      });

      // Tapping a 5-second button selects it immediately; double-quick workflow!
      pickerModal.querySelectorAll("[data-sec]").forEach((b) => {
        b.addEventListener("click", () => {
          selSec = Number(b.dataset.sec);
          renderPickerDom();
        });
      });

      pickerModal.querySelector("#tpSecMinus1")?.addEventListener("click", () => {
        const tot = Math.max(0, selMin * 60 + selSec - 1);
        selMin = Math.floor(tot / 60);
        selSec = tot % 60;
        renderPickerDom();
      });
      pickerModal.querySelector("#tpSecPlus1")?.addEventListener("click", () => {
        const tot = selMin * 60 + selSec + 1;
        selMin = Math.floor(tot / 60);
        selSec = tot % 60;
        renderPickerDom();
      });

      pickerModal.querySelector("#tpManualKeyboardBtn")?.addEventListener("click", () => {
        pickerModal.classList.add("hidden");
        const typed = prompt(`${isStart ? "Starttid" : "Sluttid"} for ${st.name} (mm:ss):`, currentRaw || previewStr);
        if (typed !== null) {
          if (!typed.trim()) commitChosenSec(null);
          else {
            const p = parseFlexibleMmSsToSec(typed);
            if (p !== null) commitChosenSec(p);
          }
        }
      });
    };

    pickerModal.onclick = (e) => {
      if (e.target === pickerModal) pickerModal.classList.add("hidden");
    };

    renderPickerDom();
    pickerModal.classList.remove("hidden");
  }

  function ensureSessionAthleteInfo() {
    if (!sessionState.athleteInfo || typeof sessionState.athleteInfo !== "object") {
      sessionState.athleteInfo = {
        consentAccepted: false,
        consentAcceptedAt: null,
        email: "",
        initialEmailPrefilled: false,
        category: "",
        selectedTag: "",
        extraTags: [],
        activeHeightCm: null,
        activeWeightKg: null,
        activeDob: "",
        userEditedOnIpad: false
      };
    }
    return sessionState.athleteInfo;
  }

  function renderUserConsentAndProfileHtml(isLocked) {
    const ai = ensureSessionAthleteInfo();
    const consented = Boolean(ai.consentAccepted);
    // Always force panel visible if consent has NOT been accepted yet!
    if (consented && !uiPrefs.showUserPanel) return "";

    const cats = Array.isArray(sessionState.knownCategories) && sessionState.knownCategories.length
      ? sessionState.knownCategories
      : ["Højskoleelev", "Efterskoleelev", "Ekstern", "Gymnasie"];
    const groups = Array.isArray(sessionState.knownGroups) ? sessionState.knownGroups : [];
    const allCatOptions = ai.category && !cats.includes(ai.category) ? [ai.category, ...cats] : cats;
    const allTagOptions = ai.selectedTag && !groups.includes(ai.selectedTag) ? [ai.selectedTag, ...groups] : groups;

    const fieldsDisabled = Boolean(isLocked || !consented);
    const hasHeight = typeof ai.activeHeightCm === "number" && ai.activeHeightCm > 0;
    const hasWeight = typeof ai.activeWeightKg === "number" && ai.activeWeightKg > 0;
    const hasDob = Boolean(String(ai.activeDob || "").trim());

    const showReadonlyEmailChip = Boolean(ai.initialEmailPrefilled && ai.email && !uiPrefs.unlockEmailEdit);

    return `
      <div class="ipad-user-card ${!consented ? "needs-consent" : "is-consented"} mb-8">
        <!-- Step 1: Samtykke (Consent Banner / Status) -->
        ${!consented ? `
          <div class="ipad-consent-banner">
            <div class="ipad-consent-text">
              <strong>🛡️ Samtykke før start:</strong> Jeg giver samtykke til, at mine testdata gemmes <strong>lokalt og i skyen</strong> til fysiologisk <strong>analyse</strong> samt <strong>sammenligning</strong>.
            </div>
            ${!isLocked ? `
              <button type="button" id="ipadAcceptConsentBtn" class="ipad-consent-ok-btn">
                ✓ OK — Giv samtykke
              </button>
            ` : `<span class="badge badge-neutral">Ikke bekræftet</span>`}
          </div>
        ` : ""}

        <!-- Step 2: E-mail, Kategori, Tag & Active Højde / Vægt / Fødselsdato -->
        <div class="ipad-user-grid ${!consented ? "is-gated" : ""}">
          ${consented ? `
            <div class="ipad-consent-done-pill" title="Samtykke givet til analyse, sammenligning samt lokal og cloud-lagring">
              <span>✓ Samtykke OK</span>
            </div>
          ` : ""}

          <!-- E-mail field (displays existing e-mail, or allows filling it in if empty / unlocked) -->
          <div class="ipad-user-field ipad-uf-email">
            <label for="ipadUserEmailInp">E-mail</label>
            ${showReadonlyEmailChip ? `
              <div class="ipad-email-display">
                <span class="ipad-email-txt" title="${esc(ai.email)}">✉️ ${esc(ai.email)}</span>
                ${!fieldsDisabled ? `<button type="button" id="ipadUnlockEmailBtn" class="ipad-mini-edit-btn" title="Ret e-mail">Ret</button>` : ""}
              </div>
            ` : `
              <input
                id="ipadUserEmailInp"
                type="email"
                inputmode="email"
                autocomplete="email"
                class="ipad-user-input"
                ${fieldsDisabled ? "disabled" : ""}
                placeholder="${!consented ? "Klik OK til samtykke først..." : "Indtast e-mail..."}"
                value="${esc(ai.email || "")}"
              />
            `}
          </div>

          <!-- Kategori dropdown (from predefined list) -->
          <div class="ipad-user-field">
            <label for="ipadUserCategorySel">Kategori</label>
            <select id="ipadUserCategorySel" class="ipad-user-select" ${fieldsDisabled ? "disabled" : ""}>
              <option value="" ${!ai.category ? "selected" : ""}>Vælg kategori...</option>
              ${allCatOptions.map((c) => `<option value="${esc(c)}" ${ai.category === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
            </select>
          </div>

          <!-- Tag / Gruppe dropdown (from predefined list) -->
          <div class="ipad-user-field">
            <label for="ipadUserTagSel">Tag / Gruppe</label>
            <select id="ipadUserTagSel" class="ipad-user-select" ${fieldsDisabled ? "disabled" : ""}>
              <option value="" ${!ai.selectedTag ? "selected" : ""}>${allTagOptions.length ? "Vælg tag..." : "Ingen faste tags endnu"}</option>
              ${allTagOptions.map((g) => `<option value="${esc(g)}" ${ai.selectedTag === g ? "selected" : ""}>🏷️ ${esc(g)}</option>`).join("")}
            </select>
          </div>

          <!-- Active Højde, Vægt & Fødselsdato — ONLY shown for values that have actually been entered! -->
          ${(hasHeight || hasWeight || hasDob) ? `
            <div class="ipad-active-bio-strip" aria-label="Registreret højde, vægt og fødselsdato">
              ${hasHeight ? `<span class="ipad-bio-pill is-active">📏 Højde: <strong>${ai.activeHeightCm} cm</strong></span>` : ""}
              ${hasWeight ? `<span class="ipad-bio-pill is-active">⚖️ Vægt: <strong>${ai.activeWeightKg} kg</strong></span>` : ""}
              ${hasDob ? `<span class="ipad-bio-pill is-active">🎂 Født: <strong>${esc(formatDobDanish(ai.activeDob))}</strong></span>` : ""}
            </div>
          ` : ""}

          ${consented ? `
            <button type="button" id="ipadCollapseUserPanelBtn" class="ipad-user-collapse-btn" title="Skjul brugeroplysninger (kan åbnes igen på 👤 Bruger i topbaren)">▴</button>
          ` : ""}
        </div>
      </div>`;
  }

  function renderBackupsDrawerHtml() {
    if (!backupsDrawerOpen) return "";
    const backups = Object.values(loadIpadLocalBackups()).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    return `
      <div class="card mb-8" style="border:2px solid #0f5c8a;background:#f8fafc;">
        <div class="card-header" style="background:#e0f2fe;padding:9px 14px;">
          <div>
            <h3 style="margin:0;font-size:14.5px;">📂 Lokale sikkerhedskopier på denne iPad (${backups.length})</h3>
            <span class="help-text">Gemmes automatisk ved hvert tryk. Kan kopieres eller slettes herfra.</span>
          </div>
          <div class="btn-group">
            ${backups.length > 0 ? `<button type="button" id="ipadClearAllBackupsBtn" class="btn btn-danger btn-xs">🗑️ Slet alle på iPad</button>` : ""}
            <button type="button" id="ipadCloseBackupsDrawerBtn" class="btn btn-secondary btn-xs">Luk</button>
          </div>
        </div>
        <div class="card-body" style="padding:10px 14px;">
          ${backups.length === 0 ? `<p class="help-text" style="margin:0;">Ingen lokale backups gemt på denne iPad.</p>` : `
            <div style="display:flex;flex-direction:column;gap:7px;">
              ${backups.map((b) => {
                const filledSteps = (b.steps || []).filter((s) => s.lactate !== null || s.hr !== null || s.endTime).length;
                return `
                  <div style="background:#ffffff;border:1px solid #cbd5e1;border-radius:8px;padding:8px 12px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                    <div>
                      <strong>${esc(b.title)}</strong>
                      <span class="badge ${b.status === "locked" ? "badge-neutral" : "badge-success"}" style="margin-left:6px;">${b.status === "locked" ? "Låst" : "Aktiv"}</span>
                      <div class="help-text">${new Date(b.savedAt).toLocaleString("da-DK")} · ${filledSteps}/${(b.steps || []).length} trin registreret</div>
                    </div>
                    <div class="btn-group">
                      <button type="button" class="btn btn-secondary btn-xs ipad-copy-bkp" data-bsid="${esc(b.sessionId)}">📋 Kopiér data</button>
                      <button type="button" class="btn btn-danger btn-xs ipad-del-bkp" data-bsid="${esc(b.sessionId)}">🗑️ Slet</button>
                    </div>
                  </div>`;
              }).join("")}
            </div>
          `}
        </div>
      </div>`;
  }

  function renderIpadScreen() {
    const bCount = Object.keys(loadIpadLocalBackups()).length;

    if (!sessionState || sessionState.status === "wiped") {
      rootEl.innerHTML = `
        <div class="ipad-container">
          <div class="ipad-topbar">
            <div style="display:flex;align-items:center;gap:10px;">
              <div class="brand-mark">VO2</div>
              <strong>iPad Hjælper</strong>
            </div>
            <button type="button" id="ipadToggleBackupsBtn" class="btn btn-secondary btn-sm">📂 Backups (<span id="ipadBackupsCountSpan">${bCount}</span>)</button>
          </div>
          ${renderBackupsDrawerHtml()}
          <div class="card" style="text-align:center;padding:28px 20px;">
            <h2 style="margin-bottom:8px;">${sessionState?.status === "wiped" ? "🗑️ Testdata er slettet centralt" : "Session ikke fundet eller udløbet"}</h2>
            <p class="help-text">
              ${sessionState?.status === "wiped"
                ? "Hovedcomputeren har tvunget sletning af denne session, og den lokale kopi på iPad'en er fjernet."
                : "Scan en frisk QR-kode fra Data-siden på hovedcomputeren for at starte indtastning."}
            </p>
          </div>
        </div>`;
      bindBackupDrawerEvents();
      return;
    }

    const isLocked = sessionState.status === "locked";
    const isCycling = sessionState.modality === "cycling";
    const isInclineRampMode = isCurrentlyInclineRampMode();
    const showHr = Boolean(uiPrefs.showHrCol);
    const showClock = !isLocked && Boolean(uiPrefs.showClockWidget);

    const unit = sessionState.unit || (isCycling ? "Watt" : "km/t");
    const activeDurSec = getActiveStepDurationSec();
    const durMinTxt = (activeDurSec / 60).toFixed(activeDurSec % 60 === 0 ? 0 : 1);
    const pauseSec = isInclineRampMode ? 0 : (Number(sessionState.lactateSampleSec) || 0);
    const fixedIncline = Number(sessionState.fixedInclinePct) || 0;

    const activeSteps = getActiveStepsArray();

    // First slot of the Guide Bar: Editable Overall Submax Hældning (Running Submax), Step Hældning (Max-Ramp), or Protocol Info (Cycling)
    let guideInclineSlotHtml = "";
    if (!isCycling && !isInclineRampMode) {
      guideInclineSlotHtml = `
        <div class="guide-incline-box">
          <div class="guide-kicker">📐 HÆLDNING (SUBMAX)</div>
          <div class="guide-incline-controls">
            ${!isLocked ? `<button type="button" id="ipadFixedIncMinusBtn" class="guide-inc-btn" title="-0,5% hældning">−</button>` : ""}
            <div class="guide-inc-input-wrap">
              <input id="ipadFixedInclineInp" type="text" inputmode="decimal" class="guide-inc-input" ${isLocked ? "disabled" : ""} value="${fixedIncline}" aria-label="Overordnet hældning i procent" />
              <span class="guide-inc-pct">%</span>
            </div>
            ${!isLocked ? `<button type="button" id="ipadFixedIncPlusBtn" class="guide-inc-btn" title="+0,5% hældning">+</button>` : ""}
          </div>
        </div>`;
    } else if (!isCycling && isInclineRampMode) {
      const firstInc = activeSteps[0]?.inclinePct ?? 0;
      guideInclineSlotHtml = `
        <div class="guide-incline-box is-ramp">
          <div class="guide-kicker">⛰️ TRIN-HÆLDNING</div>
          <div class="guide-incline-controls">
            ${!isLocked ? `<button type="button" id="ipadRampIncMinusBtn" class="guide-inc-btn" title="-0,5% på aktuelt trin">−</button>` : ""}
            <div class="guide-inc-input-wrap">
              <input id="ipadGuideRampInclineInp" data-target-idx="0" type="text" inputmode="decimal" class="guide-inc-input" ${isLocked ? "disabled" : ""} value="${firstInc}" aria-label="Aktuel trinhældning i procent" />
              <span class="guide-inc-pct">%</span>
            </div>
            ${!isLocked ? `<button type="button" id="ipadRampIncPlusBtn" class="guide-inc-btn" title="+1,0% på aktuelt trin">+1</button>` : ""}
          </div>
        </div>`;
    } else {
      guideInclineSlotHtml = `
        <div class="guide-incline-box is-cycling">
          <div class="guide-kicker">🚴 CYKEL-PROTOKOL</div>
          <div style="font-size:14.5px;font-weight:900;color:#0f1d2d;margin-top:4px;">${durMinTxt} min / trin</div>
          <div style="font-size:11px;color:#64748b;font-weight:700;">Uden laktatpauser</div>
        </div>`;
    }

    const rowsHtml = activeSteps.map((st, idx) => {
      const hasStartEntered = Boolean(String(st.startTime || "").trim());
      const hasEndEntered = Boolean(String(st.endTime || "").trim());

      let suggestedStartMmSs = "";
      if (!isCycling && idx > 0 && !hasStartEntered) {
        const prevEndSec = parseFlexibleMmSsToSec(activeSteps[idx - 1]?.endTime);
        if (prevEndSec !== null) {
          suggestedStartMmSs = secToMmSs(prevEndSec + pauseSec);
        }
      }

      let optionalAutoEndSuggestion = "";
      if (hasStartEntered && hasEndEntered) {
        const sSec = parseFlexibleMmSsToSec(st.startTime);
        const eSec = parseFlexibleMmSsToSec(st.endTime);
        if (sSec !== null && eSec !== null && Math.abs((sSec + activeDurSec) - eSec) >= 5) {
          optionalAutoEndSuggestion = secToMmSs(sSec + activeDurSec);
        }
      }

      const isRowFilled = isInclineRampMode
        ? Boolean(hasStartEntered || hasEndEntered)
        : Boolean(st.lactate !== null || (showHr && st.hr !== null));

      return `
        <div class="ipad-step-row ${isLocked ? "is-locked" : ""} ${isRowFilled ? "is-filled" : ""}" data-idx="${idx}">
          <!-- Col 1: Step Badge & Base Speed/Watt -->
          <div class="ipad-col-step">
            <span class="ipad-step-badge">${esc(st.name || `Interval ${idx + 1}`)}</span>
            <div class="ipad-int-wrap">
              <input type="text" inputmode="decimal" class="ipad-input ipad-int-inp" data-idx="${idx}" ${isLocked ? "disabled" : ""} placeholder="${unit}" value="${st.intensity ?? ""}" />
              <span class="ipad-unit-lbl">${esc(unit)}</span>
            </div>
          </div>

          <!-- Cols 2..N: Starttid, Sluttid, Laktat (OR Hældning % on Max Running), and optional Puls -->
          <div class="ipad-fields-grid ${showHr ? "has-hr" : "no-hr"}">
            <div class="ipad-field-box">
              <span class="ipad-mob-lbl">Starttid</span>
              <div class="ipad-input-group">
                <button type="button" class="ipad-time-trigger ${hasStartEntered ? "has-val" : ""}" data-tfield="startTime" data-idx="${idx}" ${isLocked ? "disabled" : ""}>
                  ${hasStartEntered ? esc(st.startTime) : `<span class="tp-placeholder">${isCycling ? "00:00" : "Vælg mm:ss"}</span>`}
                </button>
                ${!isLocked ? `
                  ${suggestedStartMmSs ? `<button type="button" class="ipad-inline-btn ipad-inline-sug ipad-use-sug" data-idx="${idx}" data-sug="${suggestedStartMmSs}" title="Brug foreslået starttid">${suggestedStartMmSs}</button>` : ""}
                  <button type="button" class="ipad-inline-btn ipad-now-start ${hasStartEntered ? "is-disabled" : ""}" data-idx="${idx}" ${hasStartEntered ? 'disabled title="Starttid er sat (klik på tiden for at rette eller rydde)"' : 'title="Sæt starttid til uret nu"'}>${hasStartEntered ? "🔒" : "Nu"}</button>
                ` : ""}
              </div>
            </div>

            <div class="ipad-field-box">
              <span class="ipad-mob-lbl">Sluttid (+${durMinTxt}m)</span>
              <div class="ipad-input-group">
                <button type="button" class="ipad-time-trigger ${hasEndEntered ? "has-val" : ""}" data-tfield="endTime" data-idx="${idx}" ${isLocked ? "disabled" : ""}>
                  ${hasEndEntered ? esc(st.endTime) : `<span class="tp-placeholder">+${durMinTxt}m auto</span>`}
                </button>
                ${!isLocked ? `
                  ${optionalAutoEndSuggestion ? `<button type="button" class="ipad-inline-btn ipad-inline-sug ipad-use-end-sug" data-idx="${idx}" data-sug="${optionalAutoEndSuggestion}" title="Opdatér sluttid til Start + ${durMinTxt} min">↻ ${optionalAutoEndSuggestion}</button>` : ""}
                  <button type="button" class="ipad-inline-btn ipad-now-end" data-idx="${idx}" title="Sæt sluttid til uret nu">Nu</button>
                ` : ""}
              </div>
            </div>

            ${isInclineRampMode ? `
              <div class="ipad-field-box">
                <span class="ipad-mob-lbl">Hældning (%)</span>
                <div class="ipad-input-group">
                  ${!isLocked ? `<button type="button" class="ipad-inline-btn ipad-inc-step" data-idx="${idx}" data-delta="-0.5" title="-0,5% hældning">−</button>` : ""}
                  <input type="text" inputmode="decimal" class="ipad-input ipad-input-incline ipad-inc-inp" data-idx="${idx}" ${isLocked ? "disabled" : ""} placeholder="%" value="${st.inclinePct ?? 0}" />
                  <span class="ipad-pct-suffix">%</span>
                  ${!isLocked ? `<button type="button" class="ipad-inline-btn ipad-inc-step" data-idx="${idx}" data-delta="1" title="+1,0% hældning">+1</button>` : ""}
                </div>
              </div>
            ` : `
              <div class="ipad-field-box">
                <span class="ipad-mob-lbl">Laktat (mM)</span>
                <input type="text" inputmode="decimal" class="ipad-input ipad-input-highlight ipad-lac-inp" data-idx="${idx}" ${isLocked ? "disabled" : ""} placeholder="mmol/L" value="${st.lactate ?? ""}" />
              </div>
            `}

            ${showHr ? `
              <div class="ipad-field-box">
                <span class="ipad-mob-lbl">Puls (bpm)</span>
                <input type="text" inputmode="numeric" class="ipad-input ipad-hr-inp" data-idx="${idx}" ${isLocked ? "disabled" : ""} placeholder="bpm" value="${st.hr ?? ""}" />
              </div>
            ` : ""}
          </div>
        </div>`;
    }).join("");

    const ms = sessionState.maxSummary || {};
    const pps = sessionState.peakPowerAttempts || [{ maxWatt: null, avgWatt: null, durationSec: 6 }, { maxWatt: null, avgWatt: null, durationSec: 6 }];

    rootEl.innerHTML = `
      <div class="ipad-container">
        <!-- Sleek Topbar: Compact Sync Icon + Test Title + Clock & HR Toggles -->
        <div class="ipad-unified-bar mb-8">
          <div class="ipad-unified-left">
            <span id="ipadSyncStatusPill" class="ipad-sync-icon-badge" role="status"></span>
            <div>
              <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                <h1 style="font-size:15.5px;margin:0;color:#ffffff;">${esc(sessionState.title)}</h1>
                ${sessionState.testDate ? `<span class="ipad-date-badge" title="Fastsat testdato">📅 ${esc(formatDobDanish(sessionState.testDate))}</span>` : ""}
                <span class="ipad-proto-name-badge">📋 ${esc(sessionState.protocolLabel || (isInclineRampMode ? "Maksimal Rampetest (VO2max)" : isCycling ? "Cykeltest" : "Løbetest"))}</span>
                <span class="ipad-proto-pill">${isCycling ? `🚴 ${durMinTxt}m trin` : isInclineRampMode ? `⛰️ 1m rampe · stigende %` : `🏃 ${durMinTxt}m trin${pauseSec ? ` · ${pauseSec}s pause` : ""}`}</span>
              </div>
              ${sessionState.protocolSummary ? `<div class="ipad-proto-subline">${esc(sessionState.protocolSummary)}</div>` : ""}
            </div>
          </div>

          <div class="ipad-unified-right">
            <button type="button" id="ipadToggleUserPanelBtn" class="ipad-top-toggle ${(!sessionState.athleteInfo?.consentAccepted || uiPrefs.showUserPanel) ? "active" : ""}" title="Vis/skjul samtykke og brugeroplysninger">
              👤 ${sessionState.athleteInfo?.consentAccepted ? "✓ Bruger" : "! Samtykke"}
            </button>
            ${!isLocked ? `
              <button type="button" id="ipadToggleClockWidgetBtn" class="ipad-top-toggle ${showClock ? "active" : ""} ${timerState.running ? "is-running" : ""}" title="Vis/skjul stopur">
                ⏱ <span id="ipadTopbarMiniClock">${timerState.running ? (secToMmSs(getTimerElapsedSec()) || "00:00") : "Ur"}</span>
              </button>
            ` : ""}
            <button type="button" id="ipadToggleHrColBtn" class="ipad-top-toggle ${showHr ? "active" : ""}" title="Vis/skjul indtastning af puls på trinnene">
              ❤️ Puls
            </button>
            <button type="button" id="ipadToggleBackupsBtn" class="ipad-top-toggle ${backupsDrawerOpen ? "active" : ""}" title="Lokale sikkerhedskopier på denne iPad">
              📂 <span id="ipadBackupsCountSpan">${bCount}</span>
            </button>
            ${!isLocked ? `
              <button type="button" id="ipadFinishAndLockBtn" class="btn btn-accent btn-xs" style="padding:6px 11px;font-weight:800;">
                🔒 Afslut
              </button>
            ` : ""}
          </div>
        </div>

        ${renderUserConsentAndProfileHtml(isLocked)}
        ${renderBackupsDrawerHtml()}

        <!-- Standalone Toggleable Stopwatch Widget (visible by default, shifts color 30s before interval ends!) -->
        ${showClock ? `
          <div id="ipadStandaloneClockCard" class="ipad-clock-widget mb-8">
            <div class="ipad-clock-left">
              <span id="ipadLiveClockDisplay" class="ipad-clock-digits">${secToMmSs(getTimerElapsedSec()) || "00:00"}</span>
              <div class="btn-group">
                <button type="button" id="ipadTimerToggleBtn" class="btn ${timerState.running ? "btn-secondary" : "btn-accent"} btn-xs" style="padding:6px 12px;font-size:13px;font-weight:800;">
                  ${timerState.running ? "⏸ Pause" : (timerState.elapsedMs > 0 ? "▶ Fortsæt" : "▶ Start ur")}
                </button>
                <button type="button" id="ipadTimerMinus5Btn" class="btn btn-ghost btn-xs ipad-clock-adj">-5s</button>
                <button type="button" id="ipadTimerPlus5Btn" class="btn btn-ghost btn-xs ipad-clock-adj">+5s</button>
                <button type="button" id="ipadTimerResetBtn" class="btn btn-ghost btn-xs ipad-clock-reset" title="Nulstil ur">↺</button>
              </div>
            </div>
            <div id="ipadClockCountdownStatus" class="ipad-clock-center"></div>
            <button type="button" id="ipadHideClockBtn" class="ipad-clock-close" title="Skjul stopur (kan vises igen på ⏱ Ur øverst)">✕</button>
          </div>
        ` : ""}

        <!-- Combined Running Phase Switcher (Del 1 Submax vs. Del 2 Max-Rampe med Hældning %) -->
        ${sessionState.isCombined && !isCycling ? `
          <div class="ipad-phase-tabs mb-8">
            <button type="button" class="ipad-phase-tab ${uiPrefs.activePhaseTab !== "max_ramp" ? "active" : ""}" data-phasetab="submax">
              1. Submax trappetest (Laktat · ${fixedIncline}% hældning)
            </button>
            <button type="button" class="ipad-phase-tab ${uiPrefs.activePhaseTab === "max_ramp" ? "active" : ""}" data-phasetab="max_ramp">
              2. Max-Rampe (Skriv Hældning % · kun Slut-laktat)
            </button>
          </div>
        ` : ""}

        ${!isLocked ? `
          <div id="ipadLiveGuideBar" class="ipad-guide-bar mb-8">
            ${guideInclineSlotHtml}
            <div id="ipadGuideCurrentSlot" class="guide-current-box"></div>
            <div id="ipadGuideNextSlot" class="guide-next-box"></div>
            <div id="ipadGuideActionSlot" class="guide-action-box"></div>
          </div>
        ` : ""}

        ${isLocked ? `
          <div class="lac-baseline-notice info mb-8" style="font-size:13px;">
            <strong>🔒 Testen er afsluttet — forbindelse lukket.</strong> iPad'en lytter og sender ikke længere data. En lokal sikkerhedskopi ligger gemt under <em>📂 Backups</em>.
          </div>
        ` : ""}

        <!-- Crisp Full-Width Interval Table (freely editable underneath!) -->
        <div class="ipad-table-card mb-8">
          <div class="ipad-col-headers ${showHr ? "has-hr" : "no-hr"}">
            <div>${isInclineRampMode ? `Minut &amp; Fart (${esc(unit)})` : `Trin &amp; ${esc(unit)}`}</div>
            <div>Starttid (mm:ss)</div>
            <div>Sluttid (+${durMinTxt}m auto)</div>
            <div>${isInclineRampMode ? "Hældning (%)" : "Laktat (mmol/L)"}</div>
            ${showHr ? `<div>Puls (bpm)</div>` : ""}
          </div>
          <div id="ipadStepsList">
            ${rowsHtml}
          </div>
          ${!isLocked ? `
            <div class="ipad-table-footer">
              <button type="button" id="ipadAddStepBtn" class="btn btn-ghost btn-xs" style="font-weight:800;color:#0f5c8a;">
                + Tilføj ${isInclineRampMode ? "ekstra minut-trin (%)" : `ekstra trin (${esc(unit)})`}
              </button>
              <span class="help-text">${isInclineRampMode ? "Kun Slut-laktat måles efter stop nederst" : `Brug Start-knappen i guiden ovenfor — eller redigér frit i tabellen`}</span>
            </div>
          ` : ""}
        </div>

        <!-- Compact Bottom Strip: Slut-laktat, Maxpuls, Borg & Cycling Peak Power -->
        <div class="ipad-bottom-card">
          <div class="ipad-summary-strip">
            <div class="ipad-sum-title">🏁 Slut / Max</div>
            <div class="ipad-sum-field">
              <label for="ipadEndLacInp"><strong>Slut-laktat (mM)</strong></label>
              <input id="ipadEndLacInp" type="text" inputmode="decimal" class="ipad-input ${isInclineRampMode ? "ipad-input-highlight" : ""}" ${isLocked ? "disabled" : ""} placeholder="mmol/L" value="${ms.endLactate ?? ""}" />
            </div>
            <div class="ipad-sum-field">
              <label for="ipadMaxHrInp">Maxpuls (bpm)</label>
              <input id="ipadMaxHrInp" type="text" inputmode="numeric" class="ipad-input" ${isLocked ? "disabled" : ""} placeholder="bpm" value="${ms.measuredMaxHr ?? ""}" />
            </div>
            <div class="ipad-sum-field">
              <label for="ipadBorgInp">Borg (6–20)</label>
              <input id="ipadBorgInp" type="text" inputmode="numeric" class="ipad-input" ${isLocked ? "disabled" : ""} placeholder="6-20" value="${ms.borgPeak ?? ""}" />
            </div>
            ${isCycling ? `
              <div class="ipad-sum-field">
                <label for="ipadAllOutWInp">5m All-Out (W)</label>
                <input id="ipadAllOutWInp" type="text" inputmode="numeric" class="ipad-input" ${isLocked ? "disabled" : ""} placeholder="Watt" value="${ms.allOutWatt ?? ""}" />
              </div>
            ` : ""}
          </div>

          ${isCycling ? `
            <div class="ipad-peak-strip">
              <div class="ipad-sum-title" style="color:#6b21a8;">⚡ Peak Power</div>
              ${[0, 1].map((i) => {
                const p = pps[i] || { maxWatt: null, avgWatt: null, durationSec: 6 };
                return `
                  <div class="ipad-sprint-group">
                    <span class="ipad-sprint-lbl">#${i + 1}</span>
                    <input type="text" inputmode="numeric" class="ipad-input ipad-pw-max" data-pwi="${i}" ${isLocked ? "disabled" : ""} placeholder="Peak W" value="${p.maxWatt ?? ""}" />
                    <input type="text" inputmode="numeric" class="ipad-input ipad-pw-avg" data-pwi="${i}" ${isLocked ? "disabled" : ""} placeholder="Gns W" value="${p.avgWatt ?? ""}" />
                    <input type="text" inputmode="numeric" class="ipad-input ipad-pw-dur" style="width:52px;flex:0 0 52px;" data-pwi="${i}" ${isLocked ? "disabled" : ""} title="Sekunder" value="${p.durationSec ?? 6}" />
                  </div>`;
              }).join("")}
            </div>
          ` : ""}
        </div>
      </div>`;

    updateTopStatusIconOnly();
    updateLiveClockAndAlertDom();
    bindTopToggleAndDrawerEvents();
    if (!isLocked) bindEditableIpadEvents();
  }

  function bindTopToggleAndDrawerEvents() {
    document.getElementById("ipadToggleUserPanelBtn")?.addEventListener("click", () => {
      if (!sessionState?.athleteInfo?.consentAccepted) {
        uiPrefs.showUserPanel = true;
      } else {
        uiPrefs.showUserPanel = !uiPrefs.showUserPanel;
      }
      saveUiPrefs();
      renderIpadScreen();
    });
    document.getElementById("ipadCollapseUserPanelBtn")?.addEventListener("click", () => {
      uiPrefs.showUserPanel = false;
      saveUiPrefs();
      renderIpadScreen();
    });
    document.getElementById("ipadToggleClockWidgetBtn")?.addEventListener("click", () => {
      uiPrefs.showClockWidget = !uiPrefs.showClockWidget;
      saveUiPrefs();
      renderIpadScreen();
    });
    document.getElementById("ipadHideClockBtn")?.addEventListener("click", () => {
      uiPrefs.showClockWidget = false;
      saveUiPrefs();
      renderIpadScreen();
    });
    document.getElementById("ipadToggleHrColBtn")?.addEventListener("click", () => {
      uiPrefs.showHrCol = !uiPrefs.showHrCol;
      saveUiPrefs();
      renderIpadScreen();
    });
    rootEl.querySelectorAll(".ipad-phase-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        uiPrefs.activePhaseTab = btn.dataset.phasetab === "max_ramp" ? "max_ramp" : "submax";
        saveUiPrefs();
        renderIpadScreen();
      });
    });

    bindBackupDrawerEvents();
  }

  function bindBackupDrawerEvents() {
    document.getElementById("ipadToggleBackupsBtn")?.addEventListener("click", () => {
      backupsDrawerOpen = !backupsDrawerOpen;
      renderIpadScreen();
    });
    document.getElementById("ipadCloseBackupsDrawerBtn")?.addEventListener("click", () => {
      backupsDrawerOpen = false;
      renderIpadScreen();
    });
    document.getElementById("ipadClearAllBackupsBtn")?.addEventListener("click", () => {
      if (!confirm("Slet ALLE lokale sikkerhedskopier på denne iPad permanent?")) return;
      saveIpadLocalBackups({});
      renderIpadScreen();
    });
    rootEl.querySelectorAll(".ipad-copy-bkp").forEach((btn) => {
      btn.addEventListener("click", () => {
        const b = loadIpadLocalBackups()[btn.dataset.bsid];
        if (!b) return;
        const txt = formatBackupAsTabSeparatedText(b);
        navigator.clipboard?.writeText(txt);
        btn.textContent = "✅ Kopieret!";
      });
    });
    rootEl.querySelectorAll(".ipad-del-bkp").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!confirm("Slet denne lokale backup fra iPad'en?")) return;
        removeSingleIpadBackup(btn.dataset.bsid);
        renderIpadScreen();
      });
    });
  }

  function bindEditableIpadEvents() {
    const activeSteps = getActiveStepsArray();
    const ai = ensureSessionAthleteInfo();

    // User Consent & Profile controls right under topbar
    document.getElementById("ipadAcceptConsentBtn")?.addEventListener("click", () => {
      ai.consentAccepted = true;
      ai.consentAcceptedAt = new Date().toISOString();
      ai.userEditedOnIpad = true;
      queuePushToCloud(true);
      renderIpadScreen();
    });

    document.getElementById("ipadUnlockEmailBtn")?.addEventListener("click", () => {
      uiPrefs.unlockEmailEdit = true;
      saveUiPrefs();
      renderIpadScreen();
      setTimeout(() => document.getElementById("ipadUserEmailInp")?.focus(), 20);
    });

    document.getElementById("ipadUserEmailInp")?.addEventListener("input", (e) => {
      ai.email = e.target.value.trim();
      ai.userEditedOnIpad = true;
      queuePushToCloud();
    });

    document.getElementById("ipadUserCategorySel")?.addEventListener("change", (e) => {
      ai.category = e.target.value;
      ai.userEditedOnIpad = true;
      queuePushToCloud();
      renderIpadScreen();
    });

    document.getElementById("ipadUserTagSel")?.addEventListener("change", (e) => {
      ai.selectedTag = e.target.value;
      ai.userEditedOnIpad = true;
      queuePushToCloud();
      renderIpadScreen();
    });

    // Overall Submax Fixed Incline controls in Guide Bar (syncs to Host PC!)
    const applyNewFixedIncline = (nextVal, shouldRerender = true) => {
      const clean = Math.max(0, +(Number(nextVal) || 0).toFixed(1));
      sessionState.fixedInclinePct = clean;
      sessionState.inclineEditedOnIpad = true;
      for (const s of sessionState.steps || []) {
        s.inclinePct = clean;
      }
      queuePushToCloud();
      if (shouldRerender) renderIpadScreen();
    };
    document.getElementById("ipadFixedInclineInp")?.addEventListener("input", (e) => {
      const parsed = numOrNull(e.target.value);
      if (parsed !== null && parsed >= 0) {
        applyNewFixedIncline(parsed, false);
      }
    });
    document.getElementById("ipadFixedInclineInp")?.addEventListener("change", (e) => {
      const parsed = numOrNull(e.target.value);
      applyNewFixedIncline(parsed !== null ? parsed : 0, true);
    });
    document.getElementById("ipadFixedIncMinusBtn")?.addEventListener("click", () => {
      applyNewFixedIncline((Number(sessionState.fixedInclinePct) || 0) - 0.5, true);
    });
    document.getElementById("ipadFixedIncPlusBtn")?.addEventListener("click", () => {
      applyNewFixedIncline((Number(sessionState.fixedInclinePct) || 0) + 0.5, true);
    });

    // Active step Ramp Incline quick controls in Guide Bar (when in Max-Ramp mode)
    document.getElementById("ipadGuideRampInclineInp")?.addEventListener("change", (e) => {
      const tIdx = Number(e.target.dataset.targetIdx) || 0;
      const parsed = numOrNull(e.target.value);
      if (activeSteps[tIdx] && parsed !== null) {
        activeSteps[tIdx].inclinePct = Math.max(0, +parsed.toFixed(1));
        queuePushToCloud();
        renderIpadScreen();
      }
    });
    document.getElementById("ipadRampIncMinusBtn")?.addEventListener("click", () => {
      const inp = document.getElementById("ipadGuideRampInclineInp");
      const tIdx = Number(inp?.dataset?.targetIdx) || 0;
      if (activeSteps[tIdx]) {
        activeSteps[tIdx].inclinePct = Math.max(0, +((Number(activeSteps[tIdx].inclinePct) || 0) - 0.5).toFixed(1));
        queuePushToCloud();
        renderIpadScreen();
      }
    });
    document.getElementById("ipadRampIncPlusBtn")?.addEventListener("click", () => {
      const inp = document.getElementById("ipadGuideRampInclineInp");
      const tIdx = Number(inp?.dataset?.targetIdx) || 0;
      if (activeSteps[tIdx]) {
        activeSteps[tIdx].inclinePct = Math.max(0, +((Number(activeSteps[tIdx].inclinePct) || 0) + 1.0).toFixed(1));
        queuePushToCloud();
        renderIpadScreen();
      }
    });

    // Stopwatch controls
    document.getElementById("ipadTimerToggleBtn")?.addEventListener("click", () => {
      if (timerState.running) {
        timerState.elapsedMs += Date.now() - timerState.startedAtMs;
        timerState.running = false;
      } else {
        timerState.startedAtMs = Date.now();
        timerState.running = true;
      }
      saveTimer();
      renderIpadScreen();
    });
    document.getElementById("ipadTimerMinus5Btn")?.addEventListener("click", () => {
      if (timerState.running) timerState.startedAtMs = Math.min(Date.now(), timerState.startedAtMs + 5000);
      else timerState.elapsedMs = Math.max(0, timerState.elapsedMs - 5000);
      saveTimer();
      updateLiveClockAndAlertDom();
    });
    document.getElementById("ipadTimerPlus5Btn")?.addEventListener("click", () => {
      if (timerState.running) timerState.startedAtMs -= 5000;
      else timerState.elapsedMs += 5000;
      saveTimer();
      updateLiveClockAndAlertDom();
    });
    document.getElementById("ipadTimerResetBtn")?.addEventListener("click", () => {
      if ((timerState.elapsedMs > 0 || timerState.running) && !confirm("Nulstil stopuret til 00:00?")) return;
      timerState = { running: false, startedAtMs: 0, elapsedMs: 0 };
      saveTimer();
      renderIpadScreen();
    });

    // Touch Time Trigger buttons -> open instant Touch Time Quick-Picker!
    rootEl.querySelectorAll(".ipad-time-trigger").forEach((btn) => {
      btn.addEventListener("click", () => {
        openTouchTimePicker({
          stepIdx: Number(btn.dataset.idx),
          field: btn.dataset.tfield
        });
      });
    });

    // 1-click "Nu" on Starttid (only fires when Starttid is empty / unlocked!)
    rootEl.querySelectorAll(".ipad-now-start").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        const idx = Number(btn.dataset.idx);
        if (String(activeSteps[idx]?.startTime || "").trim()) return;
        applyStartTimeSmart(idx, secToMmSs(getTimerElapsedSec()) || "00:00");
        queuePushToCloud();
        renderIpadScreen();
      });
    });

    // Suggested Starttid chip
    rootEl.querySelectorAll(".ipad-use-sug").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.idx);
        applyStartTimeSmart(idx, btn.dataset.sug);
        queuePushToCloud();
        renderIpadScreen();
      });
    });

    // Optional manual EndTime update suggestion chip (`↻ 06:30`)
    rootEl.querySelectorAll(".ipad-use-end-sug").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.idx);
        if (activeSteps[idx]) {
          activeSteps[idx].endTime = btn.dataset.sug;
          queuePushToCloud();
          renderIpadScreen();
        }
      });
    });

    // 1-click "Nu" on Sluttid
    rootEl.querySelectorAll(".ipad-now-end").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.idx);
        const st = activeSteps[idx];
        if (!st) return;
        st.endTime = secToMmSs(getTimerElapsedSec()) || "00:00";
        st.timeEnteredByUser = true;
        st.manualTouched = true;
        queuePushToCloud();
        renderIpadScreen();
      });
    });

    // Intensity (km/t or Watt)
    rootEl.querySelectorAll(".ipad-int-inp").forEach((inp) => {
      inp.addEventListener("input", () => {
        const idx = Number(inp.dataset.idx);
        if (activeSteps[idx]) {
          activeSteps[idx].intensity = numOrNull(inp.value);
          queuePushToCloud();
        }
      });
    });

    // Running Max-Ramp Incline (%) input & quick ± buttons
    rootEl.querySelectorAll(".ipad-inc-inp").forEach((inp) => {
      inp.addEventListener("input", () => {
        const idx = Number(inp.dataset.idx);
        if (activeSteps[idx]) {
          activeSteps[idx].inclinePct = numOrNull(inp.value);
          queuePushToCloud();
        }
      });
    });
    rootEl.querySelectorAll(".ipad-inc-step").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.idx);
        const delta = Number(btn.dataset.delta) || 0;
        if (activeSteps[idx]) {
          const cur = Number(activeSteps[idx].inclinePct) || 0;
          activeSteps[idx].inclinePct = Math.max(0, +(cur + delta).toFixed(1));
          queuePushToCloud();
          renderIpadScreen();
        }
      });
    });

    // Lactate & HR inputs
    rootEl.querySelectorAll(".ipad-lac-inp").forEach((inp) => {
      inp.addEventListener("input", () => {
        const idx = Number(inp.dataset.idx);
        if (activeSteps[idx]) {
          activeSteps[idx].lactate = numOrNull(inp.value);
          queuePushToCloud();
        }
      });
    });

    rootEl.querySelectorAll(".ipad-hr-inp").forEach((inp) => {
      inp.addEventListener("input", () => {
        const idx = Number(inp.dataset.idx);
        if (activeSteps[idx]) {
          activeSteps[idx].hr = numOrNull(inp.value);
          queuePushToCloud();
        }
      });
    });

    // Add extra step button
    document.getElementById("ipadAddStepBtn")?.addEventListener("click", () => {
      const steps = getActiveStepsArray();
      const nextNum = steps.length + 1;
      const last = steps[steps.length - 1];
      const isRamp = isCurrentlyInclineRampMode();
      const inc = isRamp ? 0 : (Number(sessionState.incrementGuess) || (sessionState.modality === "cycling" ? 30 : 1.0));
      const nextInt = last?.intensity !== null && last?.intensity !== undefined
        ? +(Number(last.intensity) + inc).toFixed(1)
        : null;
      const nextIncline = isRamp
        ? Math.max(0, +((Number(last?.inclinePct) || 0) + 1.0).toFixed(1))
        : (Number(sessionState.fixedInclinePct) || 0);
      const durSec = getActiveStepDurationSec();

      let startT = "";
      let endT = "";
      if ((sessionState.modality === "cycling" || isRamp) && last?.endTime) {
        const prevEnd = parseFlexibleMmSsToSec(last.endTime);
        if (prevEnd !== null) {
          startT = secToMmSs(prevEnd);
          endT = secToMmSs(prevEnd + durSec);
        }
      }
      steps.push({
        id: `${isRamp ? "ms" : "s"}_ipad_${Date.now()}_${nextNum}`,
        name: isRamp ? `Min ${nextNum - 1}–${nextNum}` : `Interval ${nextNum}`,
        intensity: nextInt,
        inclinePct: sessionState.modality !== "cycling" ? nextIncline : null,
        startTime: startT,
        endTime: endT,
        lactate: null,
        hr: null
      });
      queuePushToCloud();
      renderIpadScreen();
    });

    // End / Max summary inputs
    const bindSummaryField = (id, key) => {
      document.getElementById(id)?.addEventListener("input", (e) => {
        if (!sessionState.maxSummary) sessionState.maxSummary = {};
        sessionState.maxSummary[key] = numOrNull(e.target.value);
        queuePushToCloud();
      });
    };
    bindSummaryField("ipadEndLacInp", "endLactate");
    bindSummaryField("ipadMaxHrInp", "measuredMaxHr");
    bindSummaryField("ipadBorgInp", "borgPeak");
    bindSummaryField("ipadAllOutWInp", "allOutWatt");

    // Peak power inputs
    rootEl.querySelectorAll(".ipad-pw-max, .ipad-pw-avg, .ipad-pw-dur").forEach((inp) => {
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.pwi);
        if (!Array.isArray(sessionState.peakPowerAttempts)) sessionState.peakPowerAttempts = [{}, {}];
        if (!sessionState.peakPowerAttempts[i]) sessionState.peakPowerAttempts[i] = { durationSec: 6 };
        const mxEl = rootEl.querySelector(`.ipad-pw-max[data-pwi="${i}"]`);
        const avEl = rootEl.querySelector(`.ipad-pw-avg[data-pwi="${i}"]`);
        const duEl = rootEl.querySelector(`.ipad-pw-dur[data-pwi="${i}"]`);
        sessionState.peakPowerAttempts[i].maxWatt = numOrNull(mxEl?.value);
        sessionState.peakPowerAttempts[i].avgWatt = numOrNull(avEl?.value);
        sessionState.peakPowerAttempts[i].durationSec = numOrNull(duEl?.value) ?? 6;
        queuePushToCloud();
      });
    });

    // Finish & Lock button — sends final state once, then permanently shuts down Firestore listener & stopwatch!
    document.getElementById("ipadFinishAndLockBtn")?.addEventListener("click", async () => {
      if (!confirm("Afslut testen? Dine indtastninger gemmes som sikkerhed på iPad'en og overføres til PC, hvorefter forbindelsen lukkes helt.")) return;
      if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
      sessionState.status = "locked";
      sessionState.hasIpadEdits = true;
      syncBadgeState = "locked";
      upsertSingleIpadBackup(params.sessionId, sessionState, params);

      if (docRef && sdk) {
        try {
          await sdk.updateDoc(docRef, {
            status: "locked",
            hasIpadEdits: true,
            inclineEditedOnIpad: Boolean(sessionState.inclineEditedOnIpad),
            fixedInclinePct: numOrNull(sessionState.fixedInclinePct) ?? 0,
            updatedAt: Date.now(),
            ipadConnectedAt: sessionState.ipadConnectedAt || Date.now(),
            steps: sessionState.steps || [],
            maxPhaseSteps: sessionState.maxPhaseSteps || [],
            maxSummary: sessionState.maxSummary || {},
            peakPowerAttempts: sessionState.peakPowerAttempts || []
          });
        } catch (err) {
          console.warn("Kunne ikke sende slut-lås til skyen:", err);
        }
      }
      shutdownIpadLiveConnections(true);
      renderIpadScreen();
    });
  }

  // If cached backup is already locked, render immediately WITHOUT opening any live listener or polling!
  if (sessionState && sessionState.status === "locked") {
    syncBadgeState = "locked";
    shutdownIpadLiveConnections(true);
    renderIpadScreen();
    return true;
  }

  // Subscribe live to Firestore document ONLY while session is open
  if (docRef && sdk) {
    ipadUnsubscribeSnapshot = sdk.onSnapshot(
      docRef,
      async (snap) => {
        if (!snap.exists()) {
          if (!sessionState) renderIpadScreen();
          return;
        }
        const remote = snap.data();
        if (!remote) return;

        if (remote.status === "wiped") {
          removeSingleIpadBackup(params.sessionId);
          sessionState = { status: "wiped" };
          syncBadgeState = "wiped";
          try {
            await sdk.updateDoc(docRef, { wipedAck: true, wipedAckAt: Date.now() });
          } catch {}
          shutdownIpadLiveConnections(true);
          renderIpadScreen();
          return;
        }

        if (remote.status === "locked") {
          if (!sessionState) {
            sessionState = { ...remote, status: "locked" };
          } else {
            sessionState.status = "locked";
          }
          syncBadgeState = "locked";
          upsertSingleIpadBackup(params.sessionId, sessionState, params);
          shutdownIpadLiveConnections(true);
          renderIpadScreen();
          return;
        }

        const pickerOpen = !document.getElementById("ipadTimePickerModal")?.classList.contains("hidden");
        const isTypingOnIpad = Boolean(
          pickerOpen ||
          (document.activeElement && rootEl.contains(document.activeElement) && (document.activeElement.tagName === "INPUT" || document.activeElement.tagName === "SELECT"))
        );

        if (!sessionState) {
          sessionState = {
            ...remote,
            ipadConnectedAt: remote.ipadConnectedAt || Date.now()
          };
          syncBadgeState = "online";
          upsertSingleIpadBackup(params.sessionId, sessionState, params);
          if (!remote.ipadConnectedAt) {
            try { await sdk.updateDoc(docRef, { ipadConnectedAt: Date.now() }); } catch {}
          }
          renderIpadScreen();
        } else {
          syncBadgeState = "online";
          if (remote.isPureRunningMax !== undefined) sessionState.isPureRunningMax = remote.isPureRunningMax;
          if (remote.title) sessionState.title = remote.title;
          if (remote.fullName !== undefined) sessionState.fullName = remote.fullName;
          if (remote.testDate !== undefined) sessionState.testDate = remote.testDate;
          if (remote.protocolLabel) sessionState.protocolLabel = remote.protocolLabel;
          if (remote.protocolSummary) sessionState.protocolSummary = remote.protocolSummary;
          if (Array.isArray(remote.knownCategories)) sessionState.knownCategories = remote.knownCategories;
          if (Array.isArray(remote.knownGroups)) sessionState.knownGroups = remote.knownGroups;
          if (remote.athleteInfo && sessionState.athleteInfo) {
            if ("activeHeightCm" in remote.athleteInfo) sessionState.athleteInfo.activeHeightCm = remote.athleteInfo.activeHeightCm;
            if ("activeWeightKg" in remote.athleteInfo) sessionState.athleteInfo.activeWeightKg = remote.athleteInfo.activeWeightKg;
            if ("activeDob" in remote.athleteInfo) sessionState.athleteInfo.activeDob = remote.athleteInfo.activeDob;
          }

          if (!isTypingOnIpad && (remote.updatedAt || 0) > (sessionState.updatedAt || 0)) {
            isApplyingSnap = true;
            sessionState = { ...sessionState, ...remote };
            upsertSingleIpadBackup(params.sessionId, sessionState, params);
            renderIpadScreen();
            isApplyingSnap = false;
          } else {
            updateTopStatusIconOnly();
          }
        }
      },
      (err) => {
        console.warn("iPad snapshot fejl:", err);
        syncBadgeState = "offline";
        if (sessionState) renderIpadScreen();
        else {
          rootEl.innerHTML = `<div class="ipad-container"><div class="card" style="padding:24px;text-align:center;"><h3>Kunne ikke hente QR-session</h3><p class="help-text">${esc(err.code || err.message)}</p></div></div>`;
        }
      }
    );
  } else {
    syncBadgeState = "offline";
    renderIpadScreen();
  }

  window.addEventListener("online", () => {
    if (!sessionState || sessionState.status === "locked" || sessionState.status === "wiped") return;
    sweepWipedBackupsOnIpad(params);
    if (sessionState.status === "open") queuePushToCloud(true);
  });

  return true;
}
