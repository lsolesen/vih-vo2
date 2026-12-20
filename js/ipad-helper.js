// js/ipad-helper.js — Isolated QR iPad Helper Mode (#ipad=...) v71
// Includes: zero-flash boot, compact connection icon, toggleable standalone stopwatch with 30s pre-end warning,
// default-closed HR column toggle, instant touch Time Quick-Picker, highlighted Submax incline,
// non-overwriting auto-EndTime, locked Start-Now when filled, and Running Max-Ramp Incline (%) entry mode.
import { generateQrSvg } from "./qr-svg.js?v=175";
import { formatTagDisplayLabel } from "./storage.js?v=175";
import { getFirestoreForLiveCapture, getCloudState } from "./cloud-sync.js?v=175";
import { findRowRangeByEndTime, extractStepAveragesFromInnocor } from "./innocor-parser.js?v=175";
import { findProtocolMeta, parseAthleteTags, DEFAULT_CATEGORIES, DEFAULT_LAB_SETTINGS } from "./storage.js?v=175";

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

function normalizeDobToIso(rawDob) {
  const s = String(rawDob || "").trim();
  if (!s) return "";
  const isoM = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoM) {
    return `${isoM[1]}-${isoM[2].padStart(2, "0")}-${isoM[3].padStart(2, "0")}`;
  }
  const dkM = s.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{4})$/);
  if (dkM) {
    return `${dkM[3]}-${dkM[2].padStart(2, "0")}-${dkM[1].padStart(2, "0")}`;
  }
  return s;
}

export function evaluateLiveSubmaxLt2Guide(steps, { isCycling = false, isCombined = false, isSubmaxToMax = false } = {}) {
  const validPts = (Array.isArray(steps) ? steps : [])
    .map((s, idx) => ({
      idx,
      name: s?.name || `Trin ${idx + 1}`,
      intensity: numOrNull(s?.intensity),
      lac: numOrNull(s?.lactate)
    }))
    .filter((p) => typeof p.lac === "number" && p.lac > 0.2 && p.lac < 30);

  const n = validPts.length;
  const unit = isCycling ? "W" : "km/t";

  if (n === 0) {
    return {
      state: "idle",
      dotLabel: "Klar",
      badge: "0 / min. 5 trin",
      title: "LT2-guide klar — vurderer ud fra individuel Bsln + stigning og kurveknæk",
      detail: "Sigt efter mindst 5 trin på en normal kurve (flad bundlinje Bsln → Bsln + 0,5 → Bsln + 1,5 → tydeligt knæk over Bsln + 2,0 mM).",
      trail: [],
      bsln: null
    };
  }

  const lacs = validPts.map((p) => p.lac);
  const bsln = Math.min(...lacs);
  const lastLac = lacs[n - 1];
  const trail = validPts.map((p) => ({
    label: p.intensity !== null ? `${p.intensity} ${unit}` : `#${p.idx + 1}`,
    lac: p.lac
  }));

  // --- 1 STEP MEASURED ---
  if (n === 1) {
    if (lastLac >= 3.6) {
      return {
        state: "orange",
        dotLabel: "Høj start",
        badge: `1. trin: ${lastLac.toFixed(1)} mM`,
        title: `Meget høj laktat allerede på 1. trin (${lastLac.toFixed(1)} mmol/L) — tjek dråbe eller skru helt ned`,
        detail: isCycling
          ? "Tør sved af og tag evt. en kontroldråbe. Er tallet reelt, fanges bundlinjen (Bsln) ikke her: skru ned til 80–100 W helt let rul i 6–8 min (aktiv udrensning), slet 1. trin og start lavere."
          : "Tør sved af og tag evt. en kontroldråbe. Er tallet reelt, fanges bundlinjen (Bsln) ikke her: skru ned til helt let lunt/gang i 6–8 min (aktiv udrensning), slet 1. trin og start lavere.",
        trail,
        bsln
      };
    }
    if (lastLac >= 2.9) {
      return {
        state: "yellow",
        dotLabel: "Obs start",
        badge: `1. trin: ${lastLac.toFixed(1)} mM`,
        title: `Forhøjet startlaktat (${lastLac.toFixed(1)} mmol/L) — se om den falder på 2. trin eller sænk belastningen`,
        detail: isCycling
          ? "Kan skyldes opvarmningslaktat (falder ofte ned på Bsln på 2. trin). Virker wattene allerede tunge, kan du skrue 40–50 W ned nu, køre 5–6 min roligt for at etablere bundlinjen og slette 1. trin."
          : "Kan skyldes opvarmningslaktat (falder ofte ned på Bsln på 2. trin). Virker farten allerede for høj, kan du skrue ~2,0 km/t ned nu, løbe 5–6 min roligt for at etablere bundlinjen og slette 1. trin.",
        trail,
        bsln
      };
    }
    return {
      state: "idle",
      dotLabel: "Bund OK",
      badge: `1 / min. 5 trin · Bsln ${bsln.toFixed(1)} mM`,
      title: `Rolig 1. måling (${lastLac.toFixed(1)} mmol/L) — foreløbig Bsln = ${bsln.toFixed(1)} mM`,
      detail: "Fortsæt planlagt opbygning. Sigt efter mindst 5 målinger, så både flad Bsln og det eksponentielle knæk fanges.",
      trail,
      bsln
    };
  }

  const prevLac = lacs[n - 2];
  const dLast = +(lastLac - prevLac).toFixed(2);
  const dPrev = n >= 3 ? +(prevLac - lacs[n - 3]).toFixed(2) : 0;
  const riseOverBsln = +(lastLac - bsln).toFixed(2);
  const hasFlatStart = +(lacs[1] - lacs[0]).toFixed(2) <= 0.35 && bsln <= 2.9;

  // --- SWEAT / SINGLE-DROP SPIKE GUARD (any step n >= 2) ---
  // Protects against a sudden huge jump directly from a flat baseline without any preceding rise!
  if (dLast >= 2.1 && +(prevLac - bsln).toFixed(2) <= 0.45 && (n === 2 || dPrev <= 0.30)) {
    return {
      state: "orange",
      dotLabel: "Tjek dråbe",
      badge: `Pludseligt hop +${dLast.toFixed(1)} mM`,
      title: `Direkte spring fra bundlinje (${prevLac.toFixed(1)} → ${lastLac.toFixed(1)} mM) — tjek for sved før stop`,
      detail: "Et stort hop direkte fra flad Bsln uden mellemtrin skyldes ofte sved i bloddråben. Tag en kontroldråbe (eller 1 trin mere) før du afbryder testen.",
      trail,
      bsln
    };
  }

  // --- 2 STEPS MEASURED ---
  if (n === 2) {
    const l0 = lacs[0];
    const l1 = lacs[1];
    // Steep immediate climb from an already elevated first step -> missing true Bsln!
    if (l0 >= 2.5 && dLast >= 0.8) {
      return {
        state: "orange",
        dotLabel: "For høj start",
        badge: `Ingen bund (${l0.toFixed(1)} → ${l1.toFixed(1)} mM)`,
        title: "Stiger stejlt allerede fra 1. til 2. trin uden bundlinje — kræver 6–8 min aktiv udrensning",
        detail: isCycling
          ? "Den sande Bsln er ikke fanget. Skru ned til 80–100 W helt let rul i 6–8 min så laktaten udrenses aktivt, slet trinnene og genstart lavere."
          : "Den sande Bsln er ikke fanget. Skru ned til helt let lunt/gang i 6–8 min så laktaten udrenses aktivt, slet trinnene og genstart lavere.",
        trail,
        bsln
      };
    }
    if (dLast >= 0.45 && (l0 >= 2.1 || dLast >= 0.70)) {
      return {
        state: "orange",
        dotLabel: "Mangler flad bund",
        badge: `Stiger direkte (+${dLast.toFixed(1)} mM)`,
        title: `Laktat stiger direkte fra 1. til 2. trin (${l0.toFixed(1)} → ${l1.toFixed(1)} mM) — flad Bsln mangler`,
        detail: isCycling
          ? "Red bundlinjen uden pause: Skru 40–60 W ned med det samme, kør 5–6 min på det lavere trin så laktaten falder til en stabil Bsln, slet de første 2 trin og byg op derfra."
          : "Red bundlinjen uden pause: Skru 2,0–2,5 km/t ned med det samme, løb 5–6 min roligt så laktaten falder til en stabil Bsln, slet de første 2 trin og byg op derfra.",
        trail,
        bsln
      };
    }
    if (bsln > 2.9) {
      return {
        state: "yellow",
        dotLabel: "Høj Bsln",
        badge: `2 / min. 5 trin · Bsln ${bsln.toFixed(1)} mM`,
        title: dLast < -0.2
          ? `Opvarmningslaktat falder (${l0.toFixed(1)} → ${l1.toFixed(1)} mM) — afvent om den flader ud lavere`
          : `Flad men relativt høj bundlinje (${l0.toFixed(1)} → ${l1.toFixed(1)} mM)`,
        detail: "Fortsæt 3. trin — falder den yderligere, bliver det nye lavpunkt automatisk testens Bsln.",
        trail,
        bsln
      };
    }
    return {
      state: "idle",
      dotLabel: "Bund OK",
      badge: `2 / min. 5 trin · Bsln ${bsln.toFixed(1)} mM`,
      title: dLast <= -0.15
        ? `Opvarmningslaktat udrenses (${l0.toFixed(1)} → ${l1.toFixed(1)} mM) — Bsln bekræftet (${bsln.toFixed(1)} mM)`
        : `Flad bundlinje bekræftet (${l0.toFixed(1)} → ${l1.toFixed(1)} mM · Bsln ${bsln.toFixed(1)} mM)`,
      detail: "Mindst 3 trin endnu for at tegne hele kurveforløbet forbi Bsln + 1,5 / + 2,0 mM.",
      trail,
      bsln
    };
  }

  // --- 3+ STEPS MEASURED ---
  // Unexpected mid/late drop check
  if (dLast <= -0.45 && +(prevLac - bsln).toFixed(2) >= 1.0) {
    return {
      state: "yellow",
      dotLabel: "Fald på trin",
      badge: `${n} trin · Fald ${dLast.toFixed(1)} mM`,
      title: `Laktat faldt på seneste trin (${prevLac.toFixed(1)} → ${lastLac.toFixed(1)} mmol/L)`,
      detail: "Forrige måling kan have haft lidt sved i dråben. Fortsæt trappetesten, så kurvens reelle knæk over Bsln bekræftes.",
      trail,
      bsln
    };
  }

  // STRICT GREEN: Purely relative to Bsln + curve dynamics (ZERO fixed 2.0/4.0 mM threshold cutoffs!)
  // Requires:
  // 1) >= 5 points on the curve
  // 2) Relative rise >= +2.0 mmol/L above Bsln (`riseOverBsln >= 2.0`)
  // 3) Two consecutive rising steps (`dPrev >= 0.25` and `dLast >= 0.85`)
  // 4) Clear exponential knee / acceleration (`dLast >= dPrev + 0.20`, OR steep sustained climb, OR >= +2.6 mM above Bsln)
  const hasTwoStepClimb = dPrev >= 0.25 && dLast >= 0.85;
  const hasExponentialKnee =
    dLast >= +(dPrev + 0.20).toFixed(2) ||
    (dLast >= 1.25 && dPrev >= 0.60) ||
    (riseOverBsln >= 2.6 && dLast >= 0.75);

  if (n >= 5 && riseOverBsln >= 2.0 && hasTwoStepClimb && hasExponentialKnee) {
    let actionDetail = "";
    if (isCombined) {
      actionDetail = `Komplet kurve (${n} trin · Bsln ${bsln.toFixed(1)} + ${riseOverBsln.toFixed(1)} mM, seneste hop +${dLast.toFixed(1)} mM). Stop submax-delen nu, så benene spares til Del 2 (Max)!`;
    } else if (isSubmaxToMax) {
      actionDetail = `Tærskelkurven er sikkert i hus (${n} trin · Bsln ${bsln.toFixed(1)} + ${riseOverBsln.toFixed(1)} mM). Fortsæt trappetesten mod VO2max/udmattelse (husk slut-laktat).`;
    } else if (n === 5 && riseOverBsln < 2.5) {
      actionDetail = `Kurven er nået +${riseOverBsln.toFixed(1)} mM over Bsln (${bsln.toFixed(1)} mM) med tydeligt knæk (+${dLast.toFixed(1)} mM). Du kan stoppe nu — eller tage 1 ekstra trin for en endnu tydeligere eksponentiel hale på ren submax.`;
    } else {
      actionDetail = `Komplet kurve med ${n} punkter, +${riseOverBsln.toFixed(1)} mM over Bsln (${bsln.toFixed(1)} mM) og tydeligt eksponentielt knæk (+${dLast.toFixed(1)} mM). Klar til at afslutte submax.`;
    }
    return {
      state: "green",
      dotLabel: "Over LT2 ✓",
      badge: `✓ Bsln + ${riseOverBsln.toFixed(1)} mM · ${n} trin`,
      title: `LT2 er sikkert passeret (+${riseOverBsln.toFixed(1)} mM over Bsln) — kurven er komplet`,
      detail: actionDetail,
      trail,
      bsln
    };
  }

  // ESCAPE HATCH when < 5 steps (n === 3 or 4):
  // Triggered ONLY by unmistakable steep multi-step accumulation (`riseOverBsln >= 2.2` + two consecutive steep jumps, OR uncaptured baseline with steep accelerating climb `dPrev >= 0.8` & `dLast >= 1.3`)
  const clearlyPastOnShortCurve =
    n < 5 &&
    ((riseOverBsln >= 2.2 && dPrev >= 0.45 && dLast >= 1.05) ||
     (!hasFlatStart && riseOverBsln >= 1.9 && dPrev >= 0.75 && dLast >= 1.25));

  if (clearlyPastOnShortCurve) {
    const shortDetail = isCombined
      ? `Kun ${n} trin, men laktat er allerede +${riseOverBsln.toFixed(1)} mM over laveste måling med stejl acceleration (+${dPrev.toFixed(1)} → +${dLast.toFixed(1)} mM). Flere trin genskaber ikke bundlinjen og trætter kun benene før Del 2 (Max) — stop submax her.`
      : isSubmaxToMax
      ? `Stejl eksponentiel stigning (+${riseOverBsln.toFixed(1)} mM over laveste punkt på ${n} trin). Fortsæt direkte mod VO2max/udmattelse.`
      : `Stejl eksponentiel stigning (+${riseOverBsln.toFixed(1)} mM over laveste punkt, seneste hop +${dLast.toFixed(1)} mM), men kun ${n} punkter pga. høj start/store spring. Flere trin i toppen genskaber ikke bundlinjen — stop her.`;
    return {
      state: "orange",
      dotLabel: "Over LT2 (kort)",
      badge: `Bsln + ${riseOverBsln.toFixed(1)} mM · kun ${n} trin`,
      title: `Tydeligt over LT2 trods få målinger (${n} trin · +${riseOverBsln.toFixed(1)} mM over bund)`,
      detail: shortDetail,
      trail,
      bsln
    };
  }

  // YELLOW: Approaching or around LT2 (`Bsln + 1.1` to `+2.0 mM`, or already `>= Bsln + 2.0` without exponential confirmation / <5 points)
  const isAroundLt2Zone =
    riseOverBsln >= 1.10 ||
    (riseOverBsln >= 0.85 && dLast >= 0.45 && dLast > +(dPrev + 0.15).toFixed(2));

  if (isAroundLt2Zone) {
    const missingFor5 = Math.max(1, 5 - n);
    return {
      state: "yellow",
      dotLabel: "Omkring LT2",
      badge: `${n} trin · Bsln + ${riseOverBsln.toFixed(1)} mM`,
      title: n < 5
        ? `Omkring LT2 (Bsln + ${riseOverBsln.toFixed(1)} mM) — tag mindst ${missingFor5} trin mere for komplet kurve`
        : `Omkring LT2 (Bsln + ${riseOverBsln.toFixed(1)} mM) — tag 1 bekræftende trin mere så vi er ≥ +2,0 mM med knæk`,
      detail: `Bundlinje Bsln = ${bsln.toFixed(1)} mM · aktuel stigning +${riseOverBsln.toFixed(1)} mM (seneste hop +${dLast.toFixed(1)} mM). Stop ikke endnu — kurven skal tydeligt forbi Bsln + 2,0 mM med eksponentiel hale.`,
      trail,
      bsln
    };
  }

  // IDLE / BUILDING CURVE (`< Bsln + 1.1 mM`)
  return {
    state: "idle",
    dotLabel: n < 5 ? `${n}/5 trin` : "Under LT2",
    badge: `${n} trin · Bsln + ${riseOverBsln.toFixed(1)} mM`,
    title: riseOverBsln >= 0.45
      ? `Mellem LT1 og LT2 (Bsln + ${riseOverBsln.toFixed(1)} mM) — fortsæt trappetesten`
      : `Stabil aerob bundlinje (Bsln = ${bsln.toFixed(1)} mM) — fortsæt trappetesten`,
    detail: n < 5
      ? `Mangler mindst ${5 - n} trin for minimum 5 punkter — fortsæt op forbi Bsln + 2,0 mM.`
      : `Lang, rolig bundlinje (${n} punkter) — fortsæt indtil kurven knækker tydeligt op forbi Bsln + 2,0 mM.`,
    trail,
    bsln
  };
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
  const initH = numOrNull(sm.heightCm);
  const initW = numOrNull(sm.weightKg);
  const initDob = normalizeDobToIso(prof.dob);
  const athleteInfo = {
    consentAccepted: Boolean(prof.consentAccepted),
    consentAcceptedAt: prof.consentAcceptedAt || null,
    email: cleanEmail,
    initialEmailPrefilled: Boolean(cleanEmail),
    category: String(prof.category || "").trim(),
    selectedTag: existingTags[0] || "",
    extraTags: existingTags.slice(1),
    activeHeightCm: initH,
    activeWeightKg: initW,
    activeDob: initDob,
    initialHeightPrefilled: Boolean(initH && initH > 0),
    initialWeightPrefilled: Boolean(initW && initW > 0),
    initialDobPrefilled: Boolean(initDob),
    userEditedOnIpad: false,
    bioEditedOnIpad: false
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
      allOutWatt: isCycling ? numOrNull(test.maxPhase?.allOutWatt) : null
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
  let wKg = Number.isFinite(rawWKg) && rawWKg > 0 ? rawWKg : null;

  // Sync Athlete Consent, Email, Category, Tag AND missing/edited DOB, Height & Weight entered on iPad back to Host!
  const ai = capData.athleteInfo;
  if (ai && typeof ai === "object" && (capData.ipadConnectedAt || capData.hasIpadEdits || ai.userEditedOnIpad || ai.bioEditedOnIpad)) {
    if (targetAthlete) {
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
      if (ai.bioEditedOnIpad || ai.userEditedOnIpad) {
        const nextDob = normalizeDobToIso(ai.activeDob);
        if (nextDob && /^\d{4}-\d{2}-\d{2}$/.test(nextDob) && tp.dob !== nextDob) {
          tp.dob = nextDob;
          changed = true;
        }
      }
    }

    if (ai.bioEditedOnIpad || ai.userEditedOnIpad) {
      if (!test.sessionMetrics) test.sessionMetrics = {};
      const nextH = numOrNull(ai.activeHeightCm);
      if (nextH !== null && nextH >= 80 && nextH <= 250 && test.sessionMetrics.heightCm !== nextH) {
        test.sessionMetrics.heightCm = nextH;
        changed = true;
      }
      const nextW = numOrNull(ai.activeWeightKg);
      if (nextW !== null && nextW >= 18 && nextW <= 260 && test.sessionMetrics.weightKg !== nextW) {
        test.sessionMetrics.weightKg = nextW;
        wKg = nextW;
        if (isCycling && Array.isArray(test.steps)) {
          for (const st of test.steps) {
            const stInt = numOrNull(st.intensity);
            if (stInt !== null && stInt > 0) {
              st.inclineOrWkg = +(stInt / nextW).toFixed(2);
            }
          }
        }
        changed = true;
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
  const ipadIsNewer = (Number(capData.updatedAt) || 0) > (Number(test.updatedAt) || 0);
  if (isCycling && aoW !== null) {
    if (test.maxPhase && (!test.maxPhase.allOutWattCleared || ipadIsNewer) && test.maxPhase.allOutWatt !== aoW) {
      test.maxPhase.allOutWatt = aoW;
      test.maxPhase.allOutWattCleared = false;
      changed = true;
    } else if (!test.maxPhase && (!test.maxData?.intensityCleared || ipadIsNewer) && test.maxData.intensity !== aoW) {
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
                activeHeightCm: refreshedSkeleton.athleteInfo.activeHeightCm ?? existingData.athleteInfo.activeHeightCm ?? null,
                activeWeightKg: refreshedSkeleton.athleteInfo.activeWeightKg ?? existingData.athleteInfo.activeWeightKg ?? null,
                activeDob: refreshedSkeleton.athleteInfo.activeDob || existingData.athleteInfo.activeDob || ""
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
  const ai = b.athleteInfo || {};
  const bioParts = [];
  if (ai.activeWeightKg) bioParts.push(`Vægt: ${ai.activeWeightKg} kg`);
  if (ai.activeHeightCm) bioParts.push(`Højde: ${ai.activeHeightCm} cm`);
  if (ai.activeDob) bioParts.push(`Fødselsdato: ${formatDobDanish(ai.activeDob)}`);
  if (bioParts.length) lines.push(bioParts.join(" · "));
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
  let lockedModalMinimized = false;
  let lockedModalTab = "results"; // 'results' | 'archive'
  let pushTimer = null;
  let isApplyingSnap = false;

  // UI toggles & active interval selection on iPad:
  // - `showUserPanel`: Consent & athlete profile box (closable via ✕, reopened via 👤 Bruger)
  // - `showProtocolCard`: Protocol info & submax incline box (closable via ✕, reopened via 📋 Protokol)
  // - `showClockWidget`: Stopwatch widget with Machine Sync (closable via ✕, reopened via ⏱ Ur)
  // - `showHrCol`: Puls column toggle right on the Interval Table header (default false)
  // - `activeStepIdxSubmax` / `activeStepIdxRamp`: Currently active interval row (highlighted yellow; selected automatically when tapping Starttid!)
  const uiPrefsKey = `vo2_ipad_uiprefs_${params.sessionId}`;
  let uiPrefs = (() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(uiPrefsKey));
      return {
        showUserPanel: saved?.showUserPanel !== undefined ? Boolean(saved.showUserPanel) : true,
        unlockEmailEdit: Boolean(saved?.unlockEmailEdit),
        unlockBioEdit: Boolean(saved?.unlockBioEdit),
        showProtocolCard: saved?.showProtocolCard !== undefined ? Boolean(saved.showProtocolCard) : true,
        showClockWidget: saved?.showClockWidget !== undefined ? Boolean(saved.showClockWidget) : true,
        showLt2Guide: saved?.showLt2Guide !== undefined ? Boolean(saved.showLt2Guide) : true,
        showHrCol: saved?.showHrCol !== undefined ? Boolean(saved.showHrCol) : false,
        activePhaseTab: saved?.activePhaseTab === "max_ramp" ? "max_ramp" : "submax",
        activeStepIdxSubmax: Number.isInteger(saved?.activeStepIdxSubmax) ? saved.activeStepIdxSubmax : 0,
        activeStepIdxRamp: Number.isInteger(saved?.activeStepIdxRamp) ? saved.activeStepIdxRamp : 0
      };
    } catch {
      return {
        showUserPanel: true,
        unlockEmailEdit: false,
        unlockBioEdit: false,
        showProtocolCard: true,
        showClockWidget: true,
        showLt2Guide: true,
        showHrCol: false,
        activePhaseTab: "submax",
        activeStepIdxSubmax: 0,
        activeStepIdxRamp: 0
      };
    }
  })();
  const saveUiPrefs = () => {
    try { sessionStorage.setItem(uiPrefsKey, JSON.stringify(uiPrefs)); } catch {}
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

  function getActiveStepIdx() {
    const steps = getActiveStepsArray();
    const raw = (sessionState?.isCombined && sessionState?.modality !== "cycling" && uiPrefs.activePhaseTab === "max_ramp")
      ? uiPrefs.activeStepIdxRamp
      : uiPrefs.activeStepIdxSubmax;
    if (!steps.length) return -1;
    return Math.max(0, Math.min(steps.length - 1, Number.isInteger(raw) ? raw : 0));
  }

  function setActiveStepIdx(idx) {
    const clean = Math.max(0, Number(idx) || 0);
    if (sessionState?.isCombined && sessionState?.modality !== "cycling" && uiPrefs.activePhaseTab === "max_ramp") {
      uiPrefs.activeStepIdxRamp = clean;
    } else {
      uiPrefs.activeStepIdxSubmax = clean;
    }
    saveUiPrefs();
  }

  function applyRowHighlightDomInPlace() {
    const steps = getActiveStepsArray();
    const curIdx = getActiveStepIdx();
    const isRamp = isCurrentlyInclineRampMode();
    const isLocked = sessionState?.status === "locked";

    rootEl.querySelectorAll(".ipad-step-row").forEach((rowEl) => {
      const rIdx = Number(rowEl.dataset.idx);
      const st = steps[rIdx];
      if (!st) return;

      const hasStart = Boolean(String(st.startTime || "").trim());
      const hasEnd = Boolean(String(st.endTime || "").trim());
      const hasLac = st.lactate !== null && st.lactate !== undefined && st.lactate !== "";

      // On submax / lactate protocols, a row is completed (green) ONLY once Lactate is entered!
      // Auto-filling Sluttid does NOT mark the row as completed!
      const isCompleted = isRamp
        ? Boolean(rIdx < curIdx && (hasStart || hasEnd))
        : Boolean(hasLac);

      const isCurrent = !isLocked && rIdx === curIdx && !isCompleted;

      rowEl.classList.toggle("is-current", isCurrent);
      rowEl.classList.toggle("is-filled", isCompleted);

      const curTag = rowEl.querySelector(".ipad-cur-step-tag");
      if (curTag) {
        curTag.classList.toggle("hidden", !isCurrent);
      }
    });
  }

  function isSubmaxLactateGuideApplicable() {
    if (!sessionState || sessionState.status === "locked" || sessionState.status === "wiped") return false;
    if (sessionState.isPureMax || sessionState.isPureRunningMax || sessionState.protocolType === "vo2_max") return false;
    if (isCurrentlyInclineRampMode()) return false;
    return true;
  }

  function computeCurrentLt2Eval() {
    const isCycling = sessionState?.modality === "cycling";
    const isCombined = Boolean(sessionState?.isCombined);
    const isSubmaxToMax = Boolean(!isCombined && sessionState?.isMaxTest && !sessionState?.isPureMax);
    return evaluateLiveSubmaxLt2Guide(sessionState?.steps || [], {
      isCycling,
      isCombined,
      isSubmaxToMax
    });
  }

  function buildLt2TrafficLightInnerHtml(ev) {
    const lightState = ev.state; // 'idle' | 'yellow' | 'orange' | 'green'
    const isRedAmber = lightState === "orange";
    const isYellow = lightState === "yellow";
    const isGreen = lightState === "green";

    const trailHtml = ev.trail.length
      ? `<div class="ipad-lt2-trail" aria-label="Indtastede laktatpunkter">
          ${ev.trail.map((pt, i) => `
            <span class="ipad-lt2-pt ${i === ev.trail.length - 1 ? "is-latest" : ""}" title="${esc(pt.label)}">${pt.lac.toFixed(1)}</span>
          `).join(`<span class="ipad-lt2-arr">→</span>`)}
          <span class="ipad-lt2-unit">mM</span>
         </div>`
      : "";

    return `
      <div class="ipad-lt2-lamp-housing" aria-hidden="true">
        <span class="ipad-lt2-bulb bulb-amber ${isRedAmber ? "is-lit" : ""}"></span>
        <span class="ipad-lt2-bulb bulb-yellow ${isYellow ? "is-lit" : ""}"></span>
        <span class="ipad-lt2-bulb bulb-green ${isGreen ? "is-lit" : ""}"></span>
      </div>
      <div class="ipad-lt2-main">
        <div class="ipad-lt2-head-row">
          <span class="ipad-lt2-badge st-${esc(lightState)}">${esc(ev.badge)}</span>
          <strong class="ipad-lt2-title">${esc(ev.title)}</strong>
          ${trailHtml}
        </div>
        <div class="ipad-lt2-detail">${esc(ev.detail)}</div>
      </div>
      ${sessionState?.isCombined && sessionState?.modality !== "cycling" && uiPrefs.activePhaseTab !== "max_ramp" && (isGreen || (isRedAmber && ev.dotLabel.startsWith("Over LT2"))) ? `
        <button type="button" id="ipadJumpToMaxRampBtn" class="btn btn-primary btn-xs ipad-lt2-jump-max-btn" title="Skift direkte til Del 2: VO2max-Rampe (uret kører videre)">
          ⛰️ Del 2: VO2max-Rampe →
        </button>
      ` : ""}
      <button type="button" id="ipadHideLt2GuideBtn" class="ipad-lt2-close-btn" title="Skjul LT2-guide (kan slås til igen på 🚦 LT2-guide i topbaren)" aria-label="Skjul LT2-guide">✕</button>
    `;
  }

  function updateLt2TrafficLightDomInPlace() {
    if (!isSubmaxLactateGuideApplicable()) return;
    const ev = computeCurrentLt2Eval();

    const topDot = document.getElementById("ipadTopbarLt2Dot");
    if (topDot) {
      topDot.className = `ipad-lt2-top-dot st-${ev.state}`;
    }

    const barEl = document.getElementById("ipadLt2StickyBar");
    if (!barEl) return;
    barEl.className = `ipad-lt2-sticky-bar st-${ev.state}`;
    barEl.innerHTML = buildLt2TrafficLightInnerHtml(ev);
    barEl.querySelector("#ipadHideLt2GuideBtn")?.addEventListener("click", () => {
      uiPrefs.showLt2Guide = false;
      saveUiPrefs();
      renderIpadScreen();
    });
    barEl.querySelector("#ipadJumpToMaxRampBtn")?.addEventListener("click", () => {
      uiPrefs.activePhaseTab = "max_ramp";
      saveUiPrefs();
      renderIpadScreen();
    });
  }

  // ============================================================================
  // SCREEN WAKE LOCK (Keeps iPad screen awake throughout active testing!)
  // ============================================================================
  let wakeLockSentinel = null;
  let wakeLockActive = false;

  function updateWakeLockBadgeDom() {
    const el = document.getElementById("ipadWakeLockBadge");
    if (!el) return;
    el.classList.toggle("is-on", wakeLockActive);
    el.title = wakeLockActive
      ? "Skærmlås forhindret (Wake Lock aktiv — skærmen slukker ikke under testen)"
      : "Tryk på skærmen for at holde skærmen vågen";
  }

  async function requestIpadWakeLock() {
    if (!("wakeLock" in navigator)) return;
    if (sessionState?.status === "locked" || sessionState?.status === "wiped") return;
    if (document.visibilityState !== "visible") return;
    if (wakeLockSentinel && !wakeLockSentinel.released) {
      wakeLockActive = true;
      updateWakeLockBadgeDom();
      return;
    }
    try {
      wakeLockSentinel = await navigator.wakeLock.request("screen");
      wakeLockActive = true;
      updateWakeLockBadgeDom();
      wakeLockSentinel.addEventListener("release", () => {
        wakeLockActive = false;
        updateWakeLockBadgeDom();
      });
    } catch {
      wakeLockActive = false;
      updateWakeLockBadgeDom();
    }
  }

  async function releaseIpadWakeLock() {
    if (wakeLockSentinel) {
      try { await wakeLockSentinel.release(); } catch {}
      wakeLockSentinel = null;
    }
    wakeLockActive = false;
    updateWakeLockBadgeDom();
  }

  requestIpadWakeLock();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      requestIpadWakeLock();
    }
  });
  rootEl.addEventListener("pointerdown", () => {
    if (!wakeLockActive) requestIpadWakeLock();
  }, { passive: true });

  // ============================================================================
  // BUILT-IN STOPWATCH WITH FULL MACHINE CLOCK SYNC
  // ============================================================================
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
  const setTimerExactSeconds = (targetSec, forceRun = null) => {
    const cleanSec = Math.max(0, Math.round(Number(targetSec) || 0));
    const shouldRun = forceRun !== null ? Boolean(forceRun) : Boolean(timerState.running);
    timerState.elapsedMs = cleanSec * 1000;
    timerState.startedAtMs = Date.now();
    timerState.running = shouldRun;
    saveTimer();
  };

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
    releaseIpadWakeLock();
  }

  // Calm, non-intrusive stopwatch + Big-Number Overview Bar anchored strictly to the user-selected yellow interval (`getActiveStepIdx()`)
  function updateLiveClockAndAlertDom() {
    if (!sessionState || sessionState.status === "wiped" || sessionState.status === "locked") return;
    const elapsed = getTimerElapsedSec();
    const mmss = secToMmSs(elapsed) || "00:00";

    const disp = document.getElementById("ipadLiveClockDisplay");
    if (disp) disp.textContent = mmss;

    const miniClock = document.getElementById("ipadTopbarMiniClock");
    if (miniClock) miniClock.textContent = (timerState.running || elapsed > 0) ? mmss : "Ur";

    const steps = getActiveStepsArray();
    const curIdx = getActiveStepIdx();
    const curStep = curIdx >= 0 && curIdx < steps.length ? steps[curIdx] : null;
    const nxtStep = curIdx >= 0 && curIdx + 1 < steps.length ? steps[curIdx + 1] : null;
    const isCycling = sessionState.modality === "cycling";
    const isRamp = isCurrentlyInclineRampMode();
    const unit = sessionState.unit || (isCycling ? "Watt" : "km/t");
    const durSec = getActiveStepDurationSec();

    const fmtPct = (v) => {
      const num = Number(v) || 0;
      return `${num.toFixed(num % 1 === 0 ? 0 : 1)} %`;
    };
    const fmtStepMain = (stObj) => {
      if (!stObj) return "–";
      const val = stObj.intensity;
      const base = val !== null && val !== undefined && val !== "" ? `${val} ${unit}` : `– ${unit}`;
      return isRamp ? `${base} · ${fmtPct(stObj.inclinePct)}` : base;
    };

    const sSec = curStep ? parseFlexibleMmSsToSec(curStep.startTime) : null;
    const eSec = curStep ? parseFlexibleMmSsToSec(curStep.endTime) : null;
    const stepLbl = esc(curStep?.name || `Interval ${curIdx + 1}`);
    const loadTxt = curStep?.intensity !== null && curStep?.intensity !== undefined && curStep?.intensity !== ""
      ? `${esc(curStep.intensity)} ${esc(unit)}${isRamp ? ` · ${Number(curStep.inclinePct) || 0}%` : ""}`
      : "";

    const isInTimedWindow = Boolean(timerState.running && sSec !== null && eSec !== null && eSec > sSec && elapsed >= sSec && elapsed < eSec);
    const remSec = isInTimedWindow ? (eSec - elapsed) : null;
    const isWarn30 = Boolean(isInTimedWindow && remSec <= 30);
    const isJustFinished = Boolean(timerState.running && sSec !== null && eSec !== null && elapsed >= eSec);
    const pauseElapsed = isJustFinished ? (elapsed - eSec) : 0;

    // 1) Update Stopwatch Card if visible
    const widget = document.getElementById("ipadStandaloneClockCard");
    const alertBox = document.getElementById("ipadClockCountdownStatus");
    if (widget && alertBox) {
      if (!timerState.running && elapsed === 0) {
        widget.classList.remove("is-warning-30s", "is-alert-due");
        const idleHtml = `<span class="ipad-clock-idle-hint">Start uret med maskinen — eller brug <strong>🔄 Synk med maskine</strong> når det passer</span>`;
        if (alertBox._lastHtml !== idleHtml) { alertBox.innerHTML = idleHtml; alertBox._lastHtml = idleHtml; }
      } else if (isInTimedWindow) {
        if (isWarn30) {
          widget.classList.add("is-warning-30s");
          widget.classList.remove("is-alert-due");
          const wHtml = `<span class="ipad-clock-warn-pill">⚠️ <strong>${remSec}s tilbage</strong> af ${stepLbl}${loadTxt ? ` (${loadTxt})` : ""}</span>`;
          if (alertBox._lastHtml !== wHtml) { alertBox.innerHTML = wHtml; alertBox._lastHtml = wHtml; }
        } else {
          widget.classList.remove("is-warning-30s", "is-alert-due");
          const aHtml = `<span class="ipad-clock-active-pill">▶ Aktuelt: <strong>${stepLbl}</strong>${loadTxt ? ` (${loadTxt})` : ""} · Resttid: <strong>${secToMmSs(remSec)}</strong></span>`;
          if (alertBox._lastHtml !== aHtml) { alertBox.innerHTML = aHtml; alertBox._lastHtml = aHtml; }
        }
      } else if (isJustFinished && pauseElapsed <= 12) {
        widget.classList.remove("is-warning-30s");
        widget.classList.add("is-alert-due");
        const dHtml = `<span class="ipad-clock-due-pill">🔔 <strong>${stepLbl}</strong> sluttid (${esc(curStep.endTime)}) nået — vælg Starttid på næste trin, når det starter</span>`;
        if (alertBox._lastHtml !== dHtml) { alertBox.innerHTML = dHtml; alertBox._lastHtml = dHtml; }
      } else {
        widget.classList.remove("is-warning-30s", "is-alert-due");
        const stateTxt = timerState.running ? "Ur kører" : "Ur sat på pause";
        const rHtml = `<span class="ipad-clock-idle-hint">${curStep ? `▶ Aktuelt valg: <strong>${stepLbl}</strong>${loadTxt ? ` (${loadTxt})` : ""} · ` : ""}${stateTxt}</span>`;
        if (alertBox._lastHtml !== rHtml) { alertBox.innerHTML = rHtml; alertBox._lastHtml = rHtml; }
      }
    }

    // 2) Update Big-Number Live Overview Bar (`#ipadLiveGuideBar`) right above the table!
    const guideBar = document.getElementById("ipadLiveGuideBar");
    if (guideBar) {
      guideBar.classList.toggle("is-warn-30s", isWarn30);
      guideBar.classList.toggle("is-pause-ready", isJustFinished);

      const curSlot = document.getElementById("ipadGuideCurrentSlot");
      if (curSlot) {
        let pctDone = 0;
        let timePillTxt = `Varighed ${secToMmSs(durSec)}`;
        if (isInTimedWindow) {
          pctDone = Math.min(100, Math.max(0, ((elapsed - sSec) / Math.max(1, eSec - sSec)) * 100));
          timePillTxt = isWarn30 ? `⚠️ ${secToMmSs(remSec)} tilbage` : `${secToMmSs(remSec)} tilbage`;
        } else if (isJustFinished) {
          pctDone = 100;
          timePillTxt = `Slut (${curStep.endTime} · +${pauseElapsed}s)`;
        } else if (curStep?.startTime && curStep?.endTime) {
          timePillTxt = `${curStep.startTime} → ${curStep.endTime}`;
        }

        const curKickerTxt = curStep
          ? `AKTUELT · ${(curStep.name || `Trin ${curIdx + 1}`).toUpperCase()}`
          : "INGEN TRIN";

        const curHtml = `
          <div class="guide-kicker">${esc(curKickerTxt)}</div>
          <div class="guide-cur-row">
            <span class="guide-big-val">${esc(fmtStepMain(curStep))}</span>
            <span class="guide-rem-pill ${isWarn30 ? "is-warn" : isJustFinished ? "is-pause" : ""}">${esc(timePillTxt)}</span>
          </div>
          <div class="guide-prog-track"><div class="guide-prog-fill ${isWarn30 ? "is-warn" : ""}" style="width:${pctDone.toFixed(1)}%;"></div></div>
        `;
        if (curSlot._lastHtml !== curHtml) {
          curSlot.innerHTML = curHtml;
          curSlot._lastHtml = curHtml;
        }
      }

      const nextSlot = document.getElementById("ipadGuideNextSlot");
      if (nextSlot) {
        let nextKicker = "NÆSTE TRIN (SÆT OP TIL)";
        let nextMain = "–";
        let nextSub = "";

        if (nxtStep) {
          if (isRamp) {
            const curInc = Number(curStep?.inclinePct) || 0;
            const nxtInc = Number(nxtStep?.inclinePct) || 0;
            const dInc = +(nxtInc - curInc).toFixed(1);
            nextKicker = dInc > 0 ? "⛰️ NÆSTE TRIN (HÆLDNING OP TIL)" : "⛰️ NÆSTE TRIN (HÆLDNING)";
            nextMain = `${fmtPct(nxtInc)} hældning`;
            nextSub = `${nxtStep.name || `Min ${curIdx + 2}`}${nxtStep.intensity ? ` · ${nxtStep.intensity} ${unit}` : ""}`;
          } else {
            nextMain = nxtStep.intensity !== null && nxtStep.intensity !== undefined && nxtStep.intensity !== ""
              ? `${nxtStep.intensity} ${unit}`
              : `– ${unit}`;
            nextSub = nxtStep.name || `Interval ${curIdx + 2}`;
          }
        } else if (curStep) {
          const incGuess = isRamp ? 0 : (Number(sessionState.incrementGuess) || (isCycling ? 30 : 1.0));
          nextKicker = "EFTER DETTE TRIN";
          if (isRamp) {
            nextMain = `${fmtPct((Number(curStep.inclinePct) || 0) + 1)} hældning`;
            nextSub = "Sidste planlagte minut (+ Ekstra ved fortsat løb)";
          } else {
            nextMain = curStep.intensity !== null && curStep.intensity !== undefined && curStep.intensity !== ""
              ? `${+(Number(curStep.intensity) + incGuess).toFixed(1)} ${unit}`
              : "Sidste planlagte trin";
            nextSub = "Sidste planlagte trin";
          }
        }

        const nextHtml = `
          <div class="guide-kicker ${isJustFinished || isRamp ? "is-highlight" : ""}">${esc(nextKicker)}</div>
          <div class="guide-next-row">
            <span class="guide-next-val">${esc(nextMain)}</span>
            <span class="guide-next-sub">${esc(nextSub)}</span>
          </div>
        `;
        if (nextSlot._lastHtml !== nextHtml) {
          nextSlot.innerHTML = nextHtml;
          nextSlot._lastHtml = nextHtml;
        }
      }

      if (isRamp) {
        const rampIncInp = document.getElementById("ipadGuideRampInclineInp");
        if (rampIncInp && document.activeElement !== rampIncInp && curStep) {
          rampIncInp.dataset.targetIdx = String(curIdx);
          const v = String(curStep.inclinePct ?? 0);
          if (rampIncInp.value !== v) rampIncInp.value = v;
        }
      }
    }
  }

  ipadClockIntervalId = setInterval(updateLiveClockAndAlertDom, 250);

  // ============================================================================
  // MACHINE CLOCK SYNC MODAL ("🔄 Synk med maskine")
  // ============================================================================
  function openMachineClockSyncModal() {
    if (sessionState?.status === "locked") return;

    const curElapsed = getTimerElapsedSec();
    // Default target: round up to next clean 10-second Innocor tick so user can watch Innocor hit that tick and tap "Synk & Kør Nu"!
    const next10Sec = Math.ceil((curElapsed + 5) / 10) * 10;
    let selMin = Math.min(59, Math.max(0, Math.floor(next10Sec / 60)));
    let selSec = Math.min(59, Math.max(0, next10Sec % 60));
    let minBankOffset = selMin >= 24 ? 24 : 0;

    let syncModal = document.getElementById("ipadMachineSyncModal");
    if (!syncModal) {
      syncModal = document.createElement("div");
      syncModal.id = "ipadMachineSyncModal";
      syncModal.className = "modal-backdrop ipad-allowed-modal hidden";
      document.body.appendChild(syncModal);
    }

    const applySyncAndClose = (targetSec, forceRun) => {
      setTimerExactSeconds(targetSec, forceRun);
      syncModal.classList.add("hidden");
      renderIpadScreen();
    };

    const renderSyncDom = () => {
      const targetSec = selMin * 60 + selSec;
      const previewStr = secToMmSs(targetSec);
      const mins = Array.from({ length: 24 }, (_, i) => minBankOffset + i);
      const secs = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];

      const liveNow = getTimerElapsedSec();
      const up10 = Math.ceil((liveNow + 4) / 10) * 10;
      const up20 = up10 + 10;
      const quickSecs = Array.from(new Set([up10, up20, 30, 60, 90, 120, 180, 240, 300])).filter((s) => s >= 0 && s <= 3540).slice(0, 7);

      syncModal.innerHTML = `
        <div class="modal-card ipad-tp-card" role="dialog" aria-modal="true">
          <div class="ipad-tp-header">
            <div>
              <span class="ipad-tp-sub">SYNKRONISÉR STOPUR MED MASKINE</span>
              <h3 class="ipad-tp-title">Vælg tidspunkt på Innocor / løbebånd</h3>
            </div>
            <div class="ipad-tp-preview">${previewStr}</div>
            <div class="btn-group">
              <button type="button" id="msManualTypeBtn" class="btn btn-ghost btn-xs" title="Indtast med tastatur">⌨️ Tast</button>
              <button type="button" id="msCloseX" class="btn btn-ghost btn-xs">✕</button>
            </div>
          </div>

          <div class="ipad-tp-body">
            <div class="help-text mb-8" style="font-size:12px;">
              💡 Vælg et kommende tidspunkt på maskinen (f.eks. <strong>${secToMmSs(up10)}</strong>) og tryk <strong>▶ Synk &amp; Kør Nu</strong> i dét sekund maskinen rammer tiden.
            </div>

            <div class="ipad-tp-presets">
              ${quickSecs.map((qs) => `
                <button type="button" class="ipad-tp-preset-btn ${qs === targetSec ? "is-accent" : ""}" data-qsec="${qs}">${secToMmSs(qs)}</button>
              `).join("")}
            </div>

            <div class="ipad-tp-section-head">
              <span>Minutter</span>
              <button type="button" id="msToggleMinBankBtn" class="btn btn-ghost btn-xs" style="padding:1px 7px;font-size:11px;">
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
                <button type="button" id="msSecMinus1" class="btn btn-ghost btn-xs" style="padding:1px 8px;">-1s</button>
                <button type="button" id="msSecPlus1" class="btn btn-ghost btn-xs" style="padding:1px 8px;">+1s</button>
              </div>
            </div>
            <div class="ipad-tp-sec-grid">
              ${secs.map((s) => `
                <button type="button" class="ipad-tp-num-btn ${s === selSec ? "active" : ""}" data-sec="${s}">:${String(s).padStart(2, "0")}</button>
              `).join("")}
            </div>
          </div>

          <div class="ipad-tp-footer" style="flex-wrap:wrap;gap:8px;">
            <button type="button" id="msCancelBtn" class="btn btn-ghost btn-sm">Annullér</button>
            <div class="btn-group">
              <button type="button" id="msSetKeepStateBtn" class="btn btn-secondary btn-sm">✓ Sæt ${previewStr}</button>
              <button type="button" id="msSyncAndRunNowBtn" class="btn btn-accent btn-sm" style="padding:7px 15px;font-weight:800;">▶ Synk til ${previewStr} &amp; Kør Nu</button>
            </div>
          </div>
        </div>`;

      syncModal.querySelector("#msCloseX")?.addEventListener("click", () => syncModal.classList.add("hidden"));
      syncModal.querySelector("#msCancelBtn")?.addEventListener("click", () => syncModal.classList.add("hidden"));
      syncModal.querySelector("#msSetKeepStateBtn")?.addEventListener("click", () => applySyncAndClose(targetSec, null));
      syncModal.querySelector("#msSyncAndRunNowBtn")?.addEventListener("click", () => applySyncAndClose(targetSec, true));

      syncModal.querySelectorAll("[data-qsec]").forEach((b) => {
        b.addEventListener("click", () => {
          const qs = Number(b.dataset.qsec);
          selMin = Math.floor(qs / 60);
          selSec = qs % 60;
          minBankOffset = selMin >= 24 ? 24 : 0;
          renderSyncDom();
        });
      });

      syncModal.querySelector("#msToggleMinBankBtn")?.addEventListener("click", () => {
        minBankOffset = minBankOffset === 0 ? 24 : 0;
        renderSyncDom();
      });

      syncModal.querySelectorAll("[data-min]").forEach((b) => {
        b.addEventListener("click", () => {
          selMin = Number(b.dataset.min);
          renderSyncDom();
        });
      });

      syncModal.querySelectorAll("[data-sec]").forEach((b) => {
        b.addEventListener("click", () => {
          selSec = Number(b.dataset.sec);
          renderSyncDom();
        });
      });

      syncModal.querySelector("#msSecMinus1")?.addEventListener("click", () => {
        const tot = Math.max(0, selMin * 60 + selSec - 1);
        selMin = Math.floor(tot / 60);
        selSec = tot % 60;
        renderSyncDom();
      });
      syncModal.querySelector("#msSecPlus1")?.addEventListener("click", () => {
        const tot = selMin * 60 + selSec + 1;
        selMin = Math.floor(tot / 60);
        selSec = tot % 60;
        renderSyncDom();
      });

      syncModal.querySelector("#msManualTypeBtn")?.addEventListener("click", () => {
        const typed = prompt("Indtast maskinens tid (mm:ss):", previewStr);
        if (typed !== null && typed.trim()) {
          const p = parseFlexibleMmSsToSec(typed.trim());
          if (p !== null) {
            applySyncAndClose(p, true);
          }
        }
      });
    };

    syncModal.onclick = (e) => {
      if (e.target === syncModal) syncModal.classList.add("hidden");
    };

    renderSyncDom();
    syncModal.classList.remove("hidden");
  }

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

  // Smart StartTime -> EndTime helper!
  // Auto-calculates Sluttid = Starttid + stepDuration whenever Sluttid wasn't manually locked (`!st.manualTouched`),
  // AND selects `stepIdx` as the current active interval (yellow highlight)!
  function applyStartTimeSmart(stepIdx, rawStartVal) {
    const arr = getActiveStepsArray();
    const st = arr[stepIdx];
    if (!st) return;

    setActiveStepIdx(stepIdx);

    const cleanRaw = String(rawStartVal ?? "").trim();
    if (!cleanRaw) {
      st.startTime = "";
      st.startCleared = true;
      if (!st.manualTouched) {
        st.endTime = "";
      }
      return;
    }

    const parsedSec = parseFlexibleMmSsToSec(cleanRaw);
    const durSec = getActiveStepDurationSec();

    if (parsedSec === null) {
      st.startTime = cleanRaw;
      return;
    }

    st.startTime = secToMmSs(parsedSec);

    // Auto-fill / shift Sluttid (`Starttid + varighed`) unless user explicitly manually edited Sluttid!
    if (!st.manualTouched || !String(st.endTime || "").trim()) {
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
    if (isStart) {
      // Tapping Starttid immediately selects this interval as the current active interval!
      setActiveStepIdx(stepIdx);
      applyRowHighlightDomInPlace();
      updateLiveClockAndAlertDom();
    }

    const durSec = getActiveStepDurationSec();
    const durMinTxt = (durSec / 60).toFixed(durSec % 60 === 0 ? 0 : 1);
    const pauseSec = isCurrentlyInclineRampMode() ? 0 : (Number(sessionState.lactateSampleSec) || 0);

    const currentRaw = String(st[field] || "").trim();
    const currentSec = parseFlexibleMmSsToSec(currentRaw);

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
    let minBankOffset = selMin >= 24 ? 24 : 0;

    let pickerModal = document.getElementById("ipadTimePickerModal");
    if (!pickerModal) {
      pickerModal = document.createElement("div");
      pickerModal.id = "ipadTimePickerModal";
      pickerModal.className = "modal-backdrop ipad-allowed-modal hidden";
      document.body.appendChild(pickerModal);
    }

    const commitChosenSec = (secOrEmpty) => {
      if (secOrEmpty === null) {
        if (isStart) {
          applyStartTimeSmart(stepIdx, "");
        } else {
          st.endTime = "";
          st.endCleared = true;
          st.manualTouched = false;
        }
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
      const clockIsActive = Boolean(timerState.running || timerState.elapsedMs > 0);
      if (isStart) {
        if (clockIsActive) {
          const nowS = getTimerElapsedSec();
          presets.push({ label: `⏱ Ur nu (${secToMmSs(nowS)})`, sec: nowS, accent: true });
        }
        if (stepIdx === 0) {
          presets.push({ label: "00:00", sec: 0, accent: !clockIsActive });
          presets.push({ label: "00:30", sec: 30 });
          presets.push({ label: "01:00", sec: 60 });
        } else {
          const prevEnd = parseFlexibleMmSsToSec(arr[stepIdx - 1]?.endTime);
          if (prevEnd !== null) {
            if (pauseSec > 0) {
              presets.push({ label: `+${pauseSec}s pause → ${secToMmSs(prevEnd + pauseSec)}`, sec: prevEnd + pauseSec, accent: !clockIsActive });
            } else {
              presets.push({ label: `Direkte → ${secToMmSs(prevEnd)}`, sec: prevEnd, accent: !clockIsActive });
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
        if (clockIsActive) {
          const nowS = getTimerElapsedSec();
          presets.push({ label: `⏹ Afbryd ved ur nu (${secToMmSs(nowS)})`, sec: nowS });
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
              <span class="ipad-tp-sub">${esc(st.name || `Trin ${stepIdx + 1}`)}${isStart ? " · AKTUELT TRIN" : ""}</span>
              <h3 class="ipad-tp-title">${isStart ? "Vælg Starttid (sætter sluttid automatisk)" : "Vælg / ret Sluttid"}</h3>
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
                ${presets.map((p) => `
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
        initialHeightPrefilled: false,
        initialWeightPrefilled: false,
        initialDobPrefilled: false,
        userEditedOnIpad: false,
        bioEditedOnIpad: false
      };
    } else {
      const a = sessionState.athleteInfo;
      if (a.initialHeightPrefilled === undefined) a.initialHeightPrefilled = Boolean(typeof a.activeHeightCm === "number" && a.activeHeightCm > 0);
      if (a.initialWeightPrefilled === undefined) a.initialWeightPrefilled = Boolean(typeof a.activeWeightKg === "number" && a.activeWeightKg > 0);
      if (a.initialDobPrefilled === undefined) a.initialDobPrefilled = Boolean(String(a.activeDob || "").trim());
    }
    return sessionState.athleteInfo;
  }

  // ============================================================================
  // 1) USER CONSENT & PROFILE CARD — Fixed, non-shifting layout + editable missing DOB / Height / Weight!
  // ============================================================================
  function renderUserConsentAndProfileHtml(isLocked) {
    if (!uiPrefs.showUserPanel) return "";
    const ai = ensureSessionAthleteInfo();
    const consented = Boolean(ai.consentAccepted);

    const cats = Array.isArray(sessionState.knownCategories) && sessionState.knownCategories.length
      ? sessionState.knownCategories
      : ["Højskoleelev", "Efterskoleelev", "Ekstern", "Gymnasie"];
    const groups = Array.isArray(sessionState.knownGroups) ? sessionState.knownGroups : [];
    const allCatOptions = ai.category && !cats.includes(ai.category) ? [ai.category, ...cats] : cats;
    const allTagOptions = ai.selectedTag && !groups.includes(ai.selectedTag) ? [ai.selectedTag, ...groups] : groups;

    const hasHeight = typeof ai.activeHeightCm === "number" && ai.activeHeightCm > 0;
    const hasWeight = typeof ai.activeWeightKg === "number" && ai.activeWeightKg > 0;
    const isoDob = normalizeDobToIso(ai.activeDob);
    const hasDob = Boolean(isoDob);

    const showReadonlyEmailChip = Boolean(ai.initialEmailPrefilled && ai.email && !uiPrefs.unlockEmailEdit);
    const showWeightInput = !isLocked && (!ai.initialWeightPrefilled || uiPrefs.unlockBioEdit);
    const showHeightInput = !isLocked && (!ai.initialHeightPrefilled || uiPrefs.unlockBioEdit);
    const showDobInput = !isLocked && (!ai.initialDobPrefilled || uiPrefs.unlockBioEdit);

    const readonlyBioPills = [];
    if (!showWeightInput && hasWeight) {
      readonlyBioPills.push(`<span class="ipad-bio-pill is-active">⚖️ Vægt: <strong>${ai.activeWeightKg} kg</strong></span>`);
    }
    if (!showHeightInput && hasHeight) {
      readonlyBioPills.push(`<span class="ipad-bio-pill is-active">📏 Højde: <strong>${ai.activeHeightCm} cm</strong></span>`);
    }
    if (!showDobInput && hasDob) {
      readonlyBioPills.push(`<span class="ipad-bio-pill is-active">🎂 Født: <strong>${esc(formatDobDanish(isoDob))}</strong></span>`);
    }

    return `
      <div id="ipadUserConsentCard" class="ipad-user-card ipad-closable-card ${consented ? "is-consented" : "needs-consent"} mb-8">
        <button type="button" id="ipadHideUserPanelBtn" class="ipad-corner-close-x" title="Skjul brugerboks (kan vises igen på 👤 Bruger i topbaren)" aria-label="Luk">✕</button>

        <!-- Row 1: Fixed Consent Row — NEVER disappears or shifts layout; button only changes color! -->
        <div class="ipad-consent-banner ipad-consent-fixed-row">
          <div class="ipad-consent-text">
            <strong>🛡️ Samtykke:</strong> Jeg giver samtykke til, at mine testdata gemmes <strong>lokalt og i skyen</strong> til fysiologisk <strong>analyse</strong> samt <strong>sammenligning</strong>.
          </div>
          <button
            type="button"
            id="ipadAcceptConsentBtn"
            class="ipad-consent-state-btn ${consented ? "is-accepted" : "is-pending"}"
            ${isLocked ? "disabled" : ""}
          >${consented ? "✓ Samtykke givet" : "OK — Giv samtykke"}</button>
        </div>

        <!-- Row 2: Fixed Profile Fields + Missing/Editable Bio Inputs (Weight, Height, DOB) -->
        <div class="ipad-user-grid">
          <div class="ipad-user-field ipad-uf-email">
            <label for="ipadUserEmailInp">E-mail</label>
            ${showReadonlyEmailChip ? `
              <div class="ipad-email-display">
                <span class="ipad-email-txt" title="${esc(ai.email)}">✉️ ${esc(ai.email)}</span>
                ${!isLocked ? `<button type="button" id="ipadUnlockEmailBtn" class="ipad-mini-edit-btn" title="Ret e-mail">Ret</button>` : ""}
              </div>
            ` : `
              <input
                id="ipadUserEmailInp"
                type="email"
                inputmode="email"
                autocomplete="email"
                class="ipad-user-input"
                ${isLocked ? "disabled" : ""}
                placeholder="Indtast e-mail..."
                value="${esc(ai.email || "")}"
              />
            `}
          </div>

          <div class="ipad-user-field">
            <label for="ipadUserCategorySel">Kategori</label>
            <select id="ipadUserCategorySel" class="ipad-user-select" ${isLocked ? "disabled" : ""}>
              <option value="" ${!ai.category ? "selected" : ""}>Vælg kategori...</option>
              ${allCatOptions.map((c) => `<option value="${esc(c)}" ${ai.category === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
            </select>
          </div>

          <div class="ipad-user-field">
            <label for="ipadUserTagSel">Tag / Gruppe</label>
            <select id="ipadUserTagSel" class="ipad-user-select" ${isLocked ? "disabled" : ""}>
              <option value="" ${!ai.selectedTag ? "selected" : ""}>${allTagOptions.length ? "Vælg tag..." : "Ingen faste tags endnu"}</option>
              ${allTagOptions.map((g) => `<option value="${esc(g)}" ${ai.selectedTag === g ? "selected" : ""}>🏷️ ${esc(formatTagDisplayLabel(g))}</option>`).join("")}
            </select>
          </div>

          ${showWeightInput ? `
            <div class="ipad-user-field ipad-uf-bio-num ${!hasWeight ? "is-missing-bio" : ""}">
              <label for="ipadUserWeightInp">⚖️ Vægt (kg)</label>
              <input
                id="ipadUserWeightInp"
                type="text"
                inputmode="decimal"
                class="ipad-user-input"
                placeholder="f.eks. 72,5"
                value="${ai.activeWeightKg ?? ""}"
              />
            </div>
          ` : ""}

          ${showHeightInput ? `
            <div class="ipad-user-field ipad-uf-bio-num ${!hasHeight ? "is-missing-bio" : ""}">
              <label for="ipadUserHeightInp">📏 Højde (cm)</label>
              <input
                id="ipadUserHeightInp"
                type="text"
                inputmode="decimal"
                class="ipad-user-input"
                placeholder="f.eks. 180"
                value="${ai.activeHeightCm ?? ""}"
              />
            </div>
          ` : ""}

          ${showDobInput ? `
            <div class="ipad-user-field ipad-uf-bio-dob ${!hasDob ? "is-missing-bio" : ""}">
              <label for="ipadUserDobInp">🎂 Fødselsdato</label>
              <input
                id="ipadUserDobInp"
                type="date"
                class="ipad-user-input"
                value="${esc(/^\d{4}-\d{2}-\d{2}$/.test(isoDob) ? isoDob : "")}"
              />
            </div>
          ` : ""}

          ${readonlyBioPills.length ? `
            <div class="ipad-active-bio-strip" aria-label="Registreret højde, vægt og fødselsdato">
              ${readonlyBioPills.join("")}
              ${!isLocked ? `<button type="button" id="ipadUnlockBioBtn" class="ipad-mini-edit-btn" style="height:34px;padding:0 9px;" title="Ret vægt, højde eller fødselsdato">Ret</button>` : ""}
            </div>
          ` : ""}
        </div>
      </div>`;
  }

  // ============================================================================
  // 2) TOGGLEABLE PROTOCOL INFO CARD — Same toggle & ✕ corner close as Stopwatch!
  // ============================================================================
  function renderProtocolInfoCardHtml(isLocked, { isCycling, isInclineRampMode, durMinTxt, pauseSec, fixedIncline }) {
    if (!uiPrefs.showProtocolCard) return "";
    const protoTitle = sessionState.protocolLabel || (isInclineRampMode ? "Maksimal Rampetest (VO2max)" : isCycling ? "Cykeltest" : "Løbetest");
    const chipTxt = isCycling
      ? `🚴 ${durMinTxt} min trin · uden pause`
      : isInclineRampMode
      ? `⛰️ 1 min rampe · stigende % hældning`
      : `🏃 ${durMinTxt} min trin${pauseSec ? ` · ${pauseSec}s laktatpause` : ""} · ${fixedIncline}% båndhældning`;

    return `
      <div id="ipadProtocolInfoCard" class="ipad-proto-card ipad-closable-card mb-8">
        <button type="button" id="ipadHideProtocolCardBtn" class="ipad-corner-close-x" title="Skjul protokoloplysninger (kan vises igen på 📋 Protokol i topbaren)" aria-label="Luk">✕</button>

        <div class="ipad-proto-card-inner">
          <div class="ipad-proto-card-main">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <strong style="font-size:13.5px;color:#0f1d2d;">📋 ${esc(protoTitle)}</strong>
              <span class="ipad-proto-light-pill">${esc(chipTxt)}</span>
            </div>
            ${sessionState.protocolSummary ? `<div class="ipad-proto-card-sub">${esc(sessionState.protocolSummary)}</div>` : ""}
          </div>
        </div>
      </div>`;
  }

  function renderBackupsDrawerHtml() {
    if (!backupsDrawerOpen) return "";
    const backups = Object.values(loadIpadLocalBackups()).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    return `
      <div class="card ipad-closable-card mb-8" style="border:2px solid #0f5c8a;background:#f8fafc;padding-right:4px;">
        <button type="button" id="ipadCloseBackupsDrawerBtn" class="ipad-corner-close-x" title="Skjul sikkerhedskopier" aria-label="Luk">✕</button>
        <div class="card-header" style="background:#e0f2fe;padding:9px 38px 9px 14px;">
          <div>
            <h3 style="margin:0;font-size:14.5px;">📂 Lokale sikkerhedskopier på denne iPad (${backups.length})</h3>
            <span class="help-text">Gemmes automatisk ved hvert tryk. Kan kopieres eller slettes herfra.</span>
          </div>
          ${backups.length > 0 ? `<button type="button" id="ipadClearAllBackupsBtn" class="btn btn-danger btn-xs">🗑️ Slet alle på iPad</button>` : ""}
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

  function renderLockedFullModalHtml() {
    if (!sessionState || sessionState.status !== "locked" || lockedModalMinimized) return "";

    const isCycling = sessionState.modality === "cycling";
    const isPureRamp = Boolean(sessionState.isPureRunningMax || sessionState.protocolType === "vo2_max");
    const unit = sessionState.unit || (isCycling ? "Watt" : "km/t");
    const steps = Array.isArray(sessionState.steps) ? sessionState.steps : [];
    const maxPhaseSteps = Array.isArray(sessionState.maxPhaseSteps) ? sessionState.maxPhaseSteps : [];
    const ms = sessionState.maxSummary || {};
    const pps = (sessionState.peakPowerAttempts || []).filter((p) => p && (p.maxWatt || p.avgWatt));
    const backups = Object.values(loadIpadLocalBackups()).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));

    const recordedMainSteps = steps.filter(
      (s) => s && (s.lactate !== null || s.hr !== null || String(s.startTime || "").trim() || String(s.endTime || "").trim())
    );
    const stepsToDisplay = recordedMainSteps.length > 0 ? recordedMainSteps : steps;
    const anyHrInMain = stepsToDisplay.some((s) => s?.hr !== null && s?.hr !== undefined && s?.hr !== "");

    const kpiBadges = [];
    if (ms.endLactate !== null && ms.endLactate !== undefined && ms.endLactate !== "") {
      kpiBadges.push(`<div class="ilk-kpi"><span class="ilk-lbl">Slut-laktat</span><strong class="ilk-val">${ms.endLactate} mmol/L</strong></div>`);
    }
    if (ms.measuredMaxHr) {
      kpiBadges.push(`<div class="ilk-kpi"><span class="ilk-lbl">Maxpuls</span><strong class="ilk-val">${ms.measuredMaxHr} bpm</strong></div>`);
    }
    if (ms.borgPeak) {
      kpiBadges.push(`<div class="ilk-kpi"><span class="ilk-lbl">Borg RPE</span><strong class="ilk-val">${ms.borgPeak}</strong></div>`);
    }
    if (isCycling && ms.allOutWatt) {
      kpiBadges.push(`<div class="ilk-kpi"><span class="ilk-lbl">5 min All-Out</span><strong class="ilk-val">${ms.allOutWatt} W</strong></div>`);
    }
    if (isCycling && pps.length) {
      pps.forEach((p, idx) => {
        const txt = p.avgWatt
          ? `${p.durationSec || 6}s: ${p.avgWatt} W${p.maxWatt ? ` (peak ${p.maxWatt} W)` : ""}`
          : `${p.maxWatt} W`;
        kpiBadges.push(`<div class="ilk-kpi is-purple"><span class="ilk-lbl">Sprint #${idx + 1}</span><strong class="ilk-val">${esc(txt)}</strong></div>`);
      });
    }

    const stepRowsTableHtml = stepsToDisplay.map((st, idx) => {
      const tSpan = (st.startTime || st.endTime) ? `${st.startTime || "–"} → ${st.endTime || "–"}` : "–";
      const valCol = isPureRamp
        ? `${Number(st.inclinePct) || 0} %`
        : (st.lactate !== null && st.lactate !== undefined && st.lactate !== "" ? `<strong>${st.lactate} mM</strong>` : "–");
      return `
        <tr>
          <td><strong>${esc(st.name || `Interval ${idx + 1}`)}</strong></td>
          <td class="mono">${st.intensity !== null && st.intensity !== undefined && st.intensity !== "" ? `${esc(st.intensity)} ${esc(unit)}` : "–"}</td>
          <td class="mono">${esc(tSpan)}</td>
          <td class="mono">${valCol}</td>
          ${anyHrInMain ? `<td class="mono">${st.hr ?? "–"}</td>` : ""}
        </tr>`;
    }).join("");

    const recordedRamp2 = maxPhaseSteps.filter((s) => s && (String(s.startTime || "").trim() || String(s.endTime || "").trim() || s.hr !== null));
    const ramp2Html = (!isCycling && sessionState.isCombined && recordedRamp2.length > 0)
      ? `
        <div style="margin-top:12px;">
          <div style="font-size:12px;font-weight:800;color:#991b1b;margin-bottom:4px;text-transform:uppercase;">Del 2 · Max-Rampe (${recordedRamp2.length} min)</div>
          <div class="table-responsive">
            <table class="data-table">
              <thead><tr><th>Minut</th><th>Fart</th><th>Tid</th><th>Hældning</th></tr></thead>
              <tbody>
                ${recordedRamp2.map((msRow, i) => `
                  <tr>
                    <td><strong>${esc(msRow.name || `Min ${i}–${i + 1}`)}</strong></td>
                    <td class="mono">${msRow.intensity ? `${esc(msRow.intensity)} km/t` : "–"}</td>
                    <td class="mono">${esc(`${msRow.startTime || "–"} → ${msRow.endTime || "–"}`)}</td>
                    <td class="mono"><strong>${Number(msRow.inclinePct) || 0} %</strong></td>
                  </tr>`).join("")}
              </tbody>
            </table>
          </div>
        </div>`
      : "";

    const resultsBodyHtml = `
      ${kpiBadges.length ? `<div class="ilk-kpi-grid mb-12">${kpiBadges.join("")}</div>` : ""}
      <div class="table-responsive" style="max-height:44vh;border:1px solid #cbd5e1;border-radius:9px;">
        <table class="data-table">
          <thead>
            <tr>
              <th>Trin</th>
              <th>Intensitet</th>
              <th>Tid (start → slut)</th>
              <th>${isPureRamp ? "Hældning" : "Laktat"}</th>
              ${anyHrInMain ? `<th>Puls</th>` : ""}
            </tr>
          </thead>
          <tbody>
            ${stepRowsTableHtml || `<tr><td colspan="5" class="help-text">Ingen trindata registreret på denne session.</td></tr>`}
          </tbody>
        </table>
      </div>
      ${ramp2Html}
    `;

    const archiveBodyHtml = backups.length === 0
      ? `<div style="padding:24px;text-align:center;" class="help-text">Ingen lokale sikkerhedskopier gemt i iPad-arkivet endnu.</div>`
      : `
        <div class="flex-between mb-8" style="flex-wrap:wrap;gap:8px;">
          <span class="help-text">Alle tests på denne iPad gemmes lokalt som sikkerhedskopi og kan kopieres som tekst.</span>
          <button type="button" id="ipadModalClearAllBackupsBtn" class="btn btn-danger btn-xs">🗑️ Slet hele arkivet (${backups.length})</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;max-height:50vh;overflow-y:auto;padding-right:2px;">
          ${backups.map((b) => {
            const isThisSession = b.sessionId === params.sessionId;
            const filledSteps = (b.steps || []).filter((s) => s.lactate !== null || s.hr !== null || s.endTime).length;
            return `
              <div class="ilk-archive-item ${isThisSession ? "is-current-bkp" : ""}">
                <div>
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <strong>${esc(b.title || "Test")}</strong>
                    ${isThisSession ? `<span class="badge badge-success">Seneste test</span>` : ""}
                    <span class="badge ${b.status === "locked" ? "badge-neutral" : "badge-warning"}">${b.status === "locked" ? "🔒 Lukket" : "Aktiv"}</span>
                  </div>
                  <div class="help-text" style="margin-top:2px;">
                    Gemt: ${new Date(b.savedAt).toLocaleString("da-DK")} · ${filledSteps}/${(b.steps || []).length} trin${b.maxSummary?.endLactate ? ` · Slut-laktat: ${b.maxSummary.endLactate} mM` : ""}
                  </div>
                </div>
                <div class="btn-group">
                  <button type="button" class="btn btn-secondary btn-xs ipad-copy-bkp" data-bsid="${esc(b.sessionId)}">📋 Kopiér data</button>
                  <button type="button" class="btn btn-danger btn-xs ipad-del-bkp" data-bsid="${esc(b.sessionId)}">🗑️ Slet</button>
                </div>
              </div>`;
          }).join("")}
        </div>`;

    return `
      <div id="ipadLockedOverlayModal" class="ipad-locked-backdrop" role="dialog" aria-modal="true" aria-labelledby="ipadLockedModalTitle">
        <div class="ipad-locked-modal-card">
          <div class="ipad-locked-banner-head">
            <div class="ilk-head-left">
              <div class="ilk-lock-shield" aria-hidden="true">🔒</div>
              <div>
                <div class="ilk-status-pill">FORBINDELSEN TIL PC ER LUKKET · INGEN LIVE-SYNK</div>
                <h2 id="ipadLockedModalTitle" class="ilk-main-title">${esc(sessionState.title || "Test afsluttet")}</h2>
                <div class="ilk-sub">Alle indtastede tal er overført og gemt i iPad'ens lokale arkiv.${sessionState.testDate ? ` · Dato: ${esc(formatDobDanish(sessionState.testDate))}` : ""}</div>
              </div>
            </div>
            <button type="button" id="ipadMinimizeLockedModalBtn" class="btn btn-ghost btn-xs ilk-peek-btn" title="Se det låste indtastningsskema i baggrunden">
              👁️ Se skema bagved
            </button>
          </div>

          <div class="ilk-nav-bar">
            <div class="ilk-tabs">
              <button type="button" class="ilk-tab-btn ${lockedModalTab !== "archive" ? "active" : ""}" data-lktab="results">
                📊 Resultater fra seneste test
              </button>
              <button type="button" class="ilk-tab-btn ${lockedModalTab === "archive" ? "active" : ""}" data-lktab="archive">
                📂 Arkiv på denne iPad (${backups.length})
              </button>
            </div>
            <button type="button" id="ipadCopyLatestLockedTestBtn" class="btn btn-secondary btn-xs">
              📋 Kopiér seneste test
            </button>
          </div>

          <div class="ilk-modal-body">
            ${lockedModalTab === "archive" ? archiveBodyHtml : resultsBodyHtml}
          </div>

          <div class="ilk-modal-footer">
            <span class="help-text">💡 Scan en ny QR-kode fra hovedcomputeren, når næste udøver skal testes.</span>
            <div class="btn-group">
              ${lockedModalTab !== "archive" ? `
                <button type="button" id="ipadJumpToArchiveBtn" class="btn btn-primary btn-sm">📂 Åbn lokalt arkiv (${backups.length})</button>
              ` : `
                <button type="button" id="ipadBackToResultsBtn" class="btn btn-secondary btn-sm">← Tilbage til testresultater</button>
              `}
            </div>
          </div>
        </div>
      </div>
    `;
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
    const showProto = Boolean(uiPrefs.showProtocolCard);
    const clockIsActive = Boolean(timerState.running || timerState.elapsedMs > 0);

    const unit = sessionState.unit || (isCycling ? "Watt" : "km/t");
    const activeDurSec = getActiveStepDurationSec();
    const durMinTxt = (activeDurSec / 60).toFixed(activeDurSec % 60 === 0 ? 0 : 1);
    const pauseSec = isInclineRampMode ? 0 : (Number(sessionState.lactateSampleSec) || 0);
    const fixedIncline = Number(sessionState.fixedInclinePct) || 0;

    const activeSteps = getActiveStepsArray();
    const curActiveIdx = getActiveStepIdx();

    const rowsHtml = activeSteps.map((st, idx) => {
      const hasStartEntered = Boolean(String(st.startTime || "").trim());
      const hasEndEntered = Boolean(String(st.endTime || "").trim());
      const hasLacEntered = st.lactate !== null && st.lactate !== undefined && st.lactate !== "";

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

      // Completed (green): ONLY when lactate is entered on submax/lactate tests!
      // Current (yellow): when idx === curActiveIdx (selected via tapping Starttid) and not yet completed!
      const isRowCompleted = isInclineRampMode
        ? Boolean(idx < curActiveIdx && (hasStartEntered || hasEndEntered))
        : Boolean(hasLacEntered);
      const isRowCurrent = !isLocked && idx === curActiveIdx && !isRowCompleted;

      return `
        <div class="ipad-step-row ${isLocked ? "is-locked" : ""} ${isRowCurrent ? "is-current" : ""} ${isRowCompleted ? "is-filled" : ""}" data-idx="${idx}">
          <!-- Col 1: Step Badge (clickable to highlight) & Base Speed/Watt -->
          <div class="ipad-col-step">
            <button type="button" class="ipad-step-select-btn" data-idx="${idx}" ${isLocked ? "disabled" : ""} title="Klik for at markere som aktuelt interval">
              <span class="ipad-step-badge">${esc(st.name || `Interval ${idx + 1}`)}</span>
              <span class="ipad-cur-step-tag ${isRowCurrent ? "" : "hidden"}">▶ Aktuelt</span>
            </button>
            <div class="ipad-int-wrap">
              <input type="text" inputmode="decimal" class="ipad-input ipad-int-inp" data-idx="${idx}" ${isLocked ? "disabled" : ""} placeholder="${unit}" value="${st.intensity ?? ""}" />
              <span class="ipad-unit-lbl">${esc(unit)}</span>
            </div>
          </div>

          <!-- Cols 2..N: Starttid (tapping selects as current interval!), Sluttid, Laktat / Hældning %, and optional Puls -->
          <div class="ipad-fields-grid ${showHr ? "has-hr" : "no-hr"}">
            <div class="ipad-field-box">
              <span class="ipad-mob-lbl">Starttid</span>
              <div class="ipad-input-group">
                <button type="button" class="ipad-time-trigger ${hasStartEntered ? "has-val" : ""}" data-tfield="startTime" data-idx="${idx}" ${isLocked ? "disabled" : ""} title="Klik for at vælge Starttid og sætte som aktuelt interval">
                  ${hasStartEntered ? esc(st.startTime) : `<span class="tp-placeholder">${isCycling ? "00:00" : "Vælg start"}</span>`}
                </button>
                ${!isLocked ? `
                  ${suggestedStartMmSs ? `<button type="button" class="ipad-inline-btn ipad-inline-sug ipad-use-sug" data-idx="${idx}" data-sug="${suggestedStartMmSs}" title="Sæt starttid til ${suggestedStartMmSs} og vælg interval">${suggestedStartMmSs}</button>` : ""}
                  ${clockIsActive && (!hasStartEntered || (isInclineRampMode && idx === 0 && st.startTime === "00:00" && !st.timeEnteredByUser && getTimerElapsedSec() >= 30)) ? `<button type="button" class="ipad-inline-btn ipad-now-start" data-idx="${idx}" title="Sæt starttid til stopuret nu og forskyd 1-minuts trin">Nu</button>` : ""}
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
                  ${clockIsActive ? `<button type="button" class="ipad-inline-btn ipad-now-end" data-idx="${idx}" title="Afbryd / sæt sluttid til stopuret nu">Nu</button>` : ""}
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
    const consented = Boolean(sessionState.athleteInfo?.consentAccepted);

    rootEl.innerHTML = `
      <div class="ipad-container">
        <!-- Clean, Airy Topbar: Only Title + Date + WakeLock on left; Panel Toggles on right -->
        <div class="ipad-unified-bar mb-8">
          <div class="ipad-unified-left">
            <span id="ipadSyncStatusPill" class="ipad-sync-icon-badge" role="status"></span>
            <h1 style="font-size:15.5px;margin:0;color:#ffffff;">${esc(sessionState.title)}</h1>
            ${sessionState.testDate ? `<span class="ipad-date-badge" title="Fastsat testdato">📅 ${esc(formatDobDanish(sessionState.testDate))}</span>` : ""}
            ${!isLocked && "wakeLock" in navigator ? `
              <span id="ipadWakeLockBadge" class="ipad-wakelock-pill ${wakeLockActive ? "is-on" : ""}" title="${wakeLockActive ? "Skærmlås forhindret (Wake Lock aktiv)" : "Tryk på skærmen for at holde skærmen vågen"}">☀</span>
            ` : ""}
          </div>

          <div class="ipad-unified-right">
            <button type="button" id="ipadToggleUserPanelBtn" class="ipad-top-toggle ${uiPrefs.showUserPanel ? "active" : ""} ${!consented ? "needs-attention" : ""}" title="Vis/skjul samtykke og brugeroplysninger">
              👤 ${consented ? "Bruger" : "! Samtykke"}
            </button>
            <button type="button" id="ipadToggleProtoCardBtn" class="ipad-top-toggle ${showProto ? "active" : ""}" title="Vis/skjul protokoloplysninger og båndhældning">
              📋 Protokol
            </button>
            ${!isLocked ? `
              <button type="button" id="ipadToggleClockWidgetBtn" class="ipad-top-toggle ${showClock ? "active" : ""} ${timerState.running ? "is-running" : ""}" title="Vis/skjul stopur">
                ⏱ <span id="ipadTopbarMiniClock">${clockIsActive ? (secToMmSs(getTimerElapsedSec()) || "00:00") : "Ur"}</span>
              </button>
            ` : ""}
            ${isSubmaxLactateGuideApplicable() ? `
              <button type="button" id="ipadToggleLt2GuideBtn" class="ipad-top-toggle ${uiPrefs.showLt2Guide ? "active" : ""}" title="Vis/skjul LT2- og kurve-trafiklys i bunden af skærmen">
                <span id="ipadTopbarLt2Dot" class="ipad-lt2-top-dot st-${computeCurrentLt2Eval().state}"></span> LT2-guide
              </button>
            ` : ""}
            <button type="button" id="ipadToggleBackupsBtn" class="ipad-top-toggle ${backupsDrawerOpen ? "active" : ""}" title="Lokale sikkerhedskopier på denne iPad">
              📂 <span id="ipadBackupsCountSpan">${bCount}</span>
            </button>
            ${!isLocked ? `
              <button type="button" id="ipadFinishAndLockBtn" class="btn btn-accent btn-xs" style="padding:6px 11px;font-weight:800;">
                🔒 Afslut
              </button>
            ` : `
              <button type="button" id="ipadReopenLockedModalBtn" class="btn btn-danger btn-xs" style="padding:6px 11px;font-weight:800;">
                🔒 Forbindelse lukket (Vis oversigt)
              </button>
            `}
          </div>
        </div>

        ${renderUserConsentAndProfileHtml(isLocked)}
        ${renderProtocolInfoCardHtml(isLocked, { isCycling, isInclineRampMode, durMinTxt, pauseSec, fixedIncline })}
        ${renderBackupsDrawerHtml()}

        <!-- Combined Running Phase Switcher ABOVE Stopwatch (Del 1 Submax vs. Del 2 VO2max-Rampe — Stopwatch runs seamlessly across both!) -->
        ${sessionState.isCombined && !isCycling ? (() => {
          const subDoneCnt = (sessionState.steps || []).filter((s) => s && s.lactate !== null && s.lactate !== undefined && s.lactate !== "").length;
          const subTotCnt = (sessionState.steps || []).length;
          const rampStepsArr = sessionState.maxPhaseSteps || [];
          const rampSpd = rampStepsArr[0]?.intensity ? `${rampStepsArr[0].intensity} km/t` : "Fast fart";
          const isSubActive = uiPrefs.activePhaseTab !== "max_ramp";
          return `
            <div class="ipad-phase-tabs-card mb-8" role="tablist" aria-label="Skift mellem Submax og VO2max-Rampe">
              <button type="button" role="tab" aria-selected="${isSubActive}" class="ipad-phase-tab is-submax-tab ${isSubActive ? "active" : ""}" data-phasetab="submax">
                <span class="ipt-icon" aria-hidden="true">🩸</span>
                <span class="ipt-text">
                  <span class="ipt-kicker">DEL 1 · SUBMAX TRAPPETEST</span>
                  <span class="ipt-main">Laktat &amp; Tærskler (${fixedIncline}% hældning)</span>
                </span>
                <span class="ipt-pill">${subDoneCnt}/${subTotCnt} trin</span>
              </button>
              <button type="button" role="tab" aria-selected="${!isSubActive}" class="ipad-phase-tab is-max-tab ${!isSubActive ? "active" : ""}" data-phasetab="max_ramp">
                <span class="ipt-icon" aria-hidden="true">⛰️</span>
                <span class="ipt-text">
                  <span class="ipt-kicker">DEL 2 · VO2MAX-RAMPE</span>
                  <span class="ipt-main">${esc(rampSpd)} + stigende % · Slut-laktat</span>
                </span>
                <span class="ipt-pill">${rampStepsArr.length} min</span>
              </button>
            </div>
          `;
        })() : ""}

        <!-- Toggleable Stopwatch Widget (placed below Phase Switcher so it visibly governs whichever phase is active!) -->
        ${showClock ? `
          <div id="ipadStandaloneClockCard" class="ipad-clock-widget ipad-closable-card mb-8">
            <div class="ipad-clock-left">
              <span id="ipadLiveClockDisplay" class="ipad-clock-digits">${secToMmSs(getTimerElapsedSec()) || "00:00"}</span>
              <div class="btn-group" style="flex-wrap:wrap;">
                <button type="button" id="ipadTimerToggleBtn" class="btn ${timerState.running ? "btn-secondary" : "btn-accent"} btn-xs" style="padding:6px 12px;font-size:13px;font-weight:800;">
                  ${timerState.running ? "⏸ Pause" : (timerState.elapsedMs > 0 ? "▶ Fortsæt" : "▶ Start ur")}
                </button>
                <button type="button" id="ipadTimerMinus5Btn" class="btn btn-ghost btn-xs ipad-clock-adj">-5s</button>
                <button type="button" id="ipadTimerPlus5Btn" class="btn btn-ghost btn-xs ipad-clock-adj">+5s</button>
                <button type="button" id="ipadTimerSyncMachineBtn" class="btn btn-ghost btn-xs ipad-clock-sync-btn" title="Synkronisér stopuret præcist med tiden på Innocor / løbebånd">
                  🔄 Synk med maskine
                </button>
                ${sessionState.isCombined && !isCycling && uiPrefs.activePhaseTab === "max_ramp" && clockIsActive ? `
                  <button type="button" id="ipadStampRampStartNowBtn" class="btn btn-accent btn-xs" style="font-weight:800;" title="Sætter Min 0–1 Starttid til stopuret nu og forskyder alle 1-minuts trin automatisk">
                    ⛰️ Start Rampe nu (${secToMmSs(getTimerElapsedSec())})
                  </button>
                ` : ""}
                <button type="button" id="ipadTimerResetBtn" class="btn btn-ghost btn-xs ipad-clock-reset" title="Nulstil ur til 00:00">↺</button>
              </div>
            </div>
            <div id="ipadClockCountdownStatus" class="ipad-clock-center" style="padding-right:26px;"></div>
            <button type="button" id="ipadHideClockBtn" class="ipad-clock-close ipad-corner-close-dark" title="Skjul stopur (kan vises igen på ⏱ Ur øverst)" aria-label="Luk">✕</button>
          </div>
        ` : ""}

        <!-- Big-Number Overview Bar right under Stopwatch & over Interval Table (1. Hældning | 2. Aktuelt interval | 3. Næste interval — NO Start button!) -->
        ${!isLocked ? `
          <div id="ipadLiveGuideBar" class="ipad-guide-bar ipad-guide-bar-3col mb-8">
            ${!isCycling && !isInclineRampMode ? `
              <div class="guide-incline-box">
                <div class="guide-kicker">📐 HÆLDNING (SUBMAX)</div>
                <div class="guide-incline-controls">
                  <button type="button" id="ipadFixedIncMinusBtn" class="guide-inc-btn" title="-0,5% hældning">−</button>
                  <div class="guide-inc-input-wrap">
                    <input id="ipadFixedInclineInp" type="text" inputmode="decimal" class="guide-inc-input" value="${fixedIncline}" aria-label="Overordnet hældning i procent" />
                    <span class="guide-inc-pct">%</span>
                  </div>
                  <button type="button" id="ipadFixedIncPlusBtn" class="guide-inc-btn" title="+0,5% hældning">+</button>
                </div>
              </div>
            ` : (!isCycling && isInclineRampMode ? `
              <div class="guide-incline-box is-ramp">
                <div class="guide-kicker">⛰️ TRIN-HÆLDNING</div>
                <div class="guide-incline-controls">
                  <button type="button" id="ipadRampIncMinusBtn" class="guide-inc-btn" title="-0,5% på aktuelt trin">−</button>
                  <div class="guide-inc-input-wrap">
                    <input id="ipadGuideRampInclineInp" data-target-idx="${Math.max(0, curActiveIdx)}" type="text" inputmode="decimal" class="guide-inc-input" value="${activeSteps[Math.max(0, curActiveIdx)]?.inclinePct ?? 0}" aria-label="Aktuel trinhældning i procent" />
                    <span class="guide-inc-pct">%</span>
                  </div>
                  <button type="button" id="ipadRampIncPlusBtn" class="guide-inc-btn" title="+1,0% på aktuelt trin">+1</button>
                </div>
              </div>
            ` : `
              <div class="guide-incline-box is-cycling">
                <div class="guide-kicker">🚴 CYKEL-PROTOKOL</div>
                <div style="font-size:15.5px;font-weight:900;color:#0f1d2d;margin-top:3px;">${durMinTxt} min / trin</div>
                <div style="font-size:11px;color:#64748b;font-weight:700;">Uden laktatpauser</div>
              </div>
            `)}
            <div id="ipadGuideCurrentSlot" class="guide-current-box"></div>
            <div id="ipadGuideNextSlot" class="guide-next-box"></div>
          </div>
        ` : ""}

        ${isLocked ? `
          <div class="ipad-locked-inline-strip mb-8">
            <div><strong>🔒 FORBINDELSEN ER LUKKET</strong> — Testen er afsluttet, og iPad'en sender ikke længere data til PC.</div>
            <button type="button" id="ipadReopenLockedModalInlineBtn" class="btn btn-primary btn-xs">📊 Vis afslutnings-modal &amp; arkiv</button>
          </div>
        ` : ""}

        <!-- Crisp Full-Width Interval Table (Starttid selects yellow active row; Lactate turns row green; ❤️ Puls toggle right at the table!) -->
        <div class="ipad-table-card mb-8">
          <div class="ipad-table-topbar">
            <div class="ipad-table-topbar-left">
              <strong>${isInclineRampMode ? "⛰️ Rampe-intervaller" : "⏱ Intervaller &amp; Laktat"}</strong>
              <span class="ipad-table-legend-chip is-cur-key">Gul = Aktuelt trin</span>
              ${!isInclineRampMode ? `<span class="ipad-table-legend-chip is-done-key">Grøn = Laktat tastet</span>` : ""}

            </div>
            <button type="button" id="ipadToggleHrColBtn" class="ipad-table-hr-toggle ${showHr ? "active" : ""}" title="Slå pulskolonne til og fra i tabellen">
              ❤️ Puls ${showHr ? "til" : "fra"}
            </button>
          </div>

          <div class="ipad-col-headers ${showHr ? "has-hr" : "no-hr"}">
            <div>${isInclineRampMode ? `Minut &amp; Fart (${esc(unit)})` : `Trin &amp; ${esc(unit)}`}</div>
            <div>Starttid (vælger aktuelt trin)</div>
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
              <span class="help-text">${isInclineRampMode ? "Klik på Starttid for at vælge aktuelt minut — kun Slut-laktat måles nederst" : "Klik på Starttid for at vælge aktuelt interval (gul) — rækken bliver grøn når laktat indtastes"}</span>
            </div>
          ` : ""}
        </div>

        <!-- Phase-Aware Bottom Summary Card: makes ownership 100% clear & shows Maxpuls ONLY when ❤️ Puls is toggled ON (or already entered) -->
        ${(() => {
          const isCombRunOnSubmax = Boolean(sessionState.isCombined && !isCycling && uiPrefs.activePhaseTab !== "max_ramp");
          const hasAnyEndData = Boolean(
            (ms.endLactate !== null && ms.endLactate !== undefined && ms.endLactate !== "") ||
            (ms.measuredMaxHr !== null && ms.measuredMaxHr !== undefined && ms.measuredMaxHr !== "") ||
            (ms.borgPeak !== null && ms.borgPeak !== undefined && ms.borgPeak !== "")
          );
          const showEndHrField = Boolean(showHr || (ms.measuredMaxHr !== null && ms.measuredMaxHr !== undefined && ms.measuredMaxHr !== ""));

          if (isCombRunOnSubmax && !hasAnyEndData) {
            return `
              <div class="ipad-bottom-card ipad-bottom-phase-hint">
                <div class="flex-between" style="gap:10px;flex-wrap:wrap;">
                  <div style="font-size:12.5px;color:#334155;">
                    <strong>⛰️ Del 2 · VO2max-Rampe:</strong> Slut-laktat, Borg${showHr ? " og Maxpuls" : ""} hører til <strong>VO2max-rampen</strong> og udfyldes på fane 2 (uret kører bare videre, når I skifter).
                  </div>
                  <button type="button" id="ipadBottomSwitchToRampBtn" class="btn btn-secondary btn-xs" style="font-weight:800;">
                    ⛰️ Åbn Del 2: VO2max-Rampe →
                  </button>
                </div>
              </div>`;
          }

          const sumTitleHtml = sessionState.isCombined && !isCycling
            ? `<div class="ipad-sum-title is-max-phase">⛰️ Slut · Del 2 (Max-Rampe)</div>`
            : sessionState.isCombined && isCycling
            ? `<div class="ipad-sum-title is-max-phase">🏁 Del 2 · 5 min All-Out (Max)</div>`
            : isInclineRampMode
            ? `<div class="ipad-sum-title is-max-phase">⛰️ Slut · VO2max-Rampe</div>`
            : sessionState.isMaxTest
            ? `<div class="ipad-sum-title is-max-phase">🏁 Slut · Max-afslutning</div>`
            : `<div class="ipad-sum-title">🏁 Afslutning (Submax)</div>`;

          return `
            <div class="ipad-bottom-card ${sessionState.isMaxTest || sessionState.isCombined || isInclineRampMode ? "is-max-card" : ""}">
              <div class="ipad-summary-strip">
                ${sumTitleHtml}
                <div class="ipad-sum-field">
                  <label for="ipadEndLacInp"><strong>Slut-laktat (mM)</strong></label>
                  <input id="ipadEndLacInp" type="text" inputmode="decimal" class="ipad-input ${isInclineRampMode || sessionState.isCombined ? "ipad-input-highlight" : ""}" ${isLocked ? "disabled" : ""} placeholder="mmol/L" value="${ms.endLactate ?? ""}" />
                </div>
                ${showEndHrField ? `
                  <div class="ipad-sum-field">
                    <label for="ipadMaxHrInp">${sessionState.isMaxTest || sessionState.isCombined || isInclineRampMode ? "Maxpuls (bpm)" : "Slutpuls (bpm)"}</label>
                    <input id="ipadMaxHrInp" type="text" inputmode="numeric" class="ipad-input" ${isLocked ? "disabled" : ""} placeholder="bpm" value="${ms.measuredMaxHr ?? ""}" />
                  </div>
                ` : ""}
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
                  <div class="ipad-sum-title" style="color:#6b21a8;">⚡ Del 3 · Peak Power</div>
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
            </div>`;
        })()}

        ${isSubmaxLactateGuideApplicable() && uiPrefs.showLt2Guide ? (() => {
          const lt2Ev = computeCurrentLt2Eval();
          return `<div id="ipadLt2StickyBar" class="ipad-lt2-sticky-bar st-${esc(lt2Ev.state)}" role="status" aria-live="polite">${buildLt2TrafficLightInnerHtml(lt2Ev)}</div>`;
        })() : ""}

        ${renderLockedFullModalHtml()}
      </div>`;

    updateTopStatusIconOnly();
    updateWakeLockBadgeDom();
    updateLiveClockAndAlertDom();
    bindTopToggleAndDrawerEvents();
    if (!isLocked) bindEditableIpadEvents();
  }

  function bindTopToggleAndDrawerEvents() {
    document.getElementById("ipadToggleUserPanelBtn")?.addEventListener("click", () => {
      uiPrefs.showUserPanel = !uiPrefs.showUserPanel;
      saveUiPrefs();
      renderIpadScreen();
    });
    document.getElementById("ipadHideUserPanelBtn")?.addEventListener("click", () => {
      uiPrefs.showUserPanel = false;
      saveUiPrefs();
      renderIpadScreen();
    });

    document.getElementById("ipadToggleProtoCardBtn")?.addEventListener("click", () => {
      uiPrefs.showProtocolCard = !uiPrefs.showProtocolCard;
      saveUiPrefs();
      renderIpadScreen();
    });

    document.getElementById("ipadHideProtocolCardBtn")?.addEventListener("click", () => {
      uiPrefs.showProtocolCard = false;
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

    document.getElementById("ipadToggleLt2GuideBtn")?.addEventListener("click", () => {
      uiPrefs.showLt2Guide = !uiPrefs.showLt2Guide;
      saveUiPrefs();
      renderIpadScreen();
    });
    document.getElementById("ipadHideLt2GuideBtn")?.addEventListener("click", () => {
      uiPrefs.showLt2Guide = false;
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

    document.getElementById("ipadBottomSwitchToRampBtn")?.addEventListener("click", () => {
      uiPrefs.activePhaseTab = "max_ramp";
      saveUiPrefs();
      renderIpadScreen();
    });

    document.getElementById("ipadJumpToMaxRampBtn")?.addEventListener("click", () => {
      uiPrefs.activePhaseTab = "max_ramp";
      saveUiPrefs();
      renderIpadScreen();
    });

    bindBackupDrawerEvents();
  }

  function bindBackupDrawerEvents() {
    document.getElementById("ipadToggleBackupsBtn")?.addEventListener("click", () => {
      if (sessionState?.status === "locked") {
        lockedModalMinimized = false;
        lockedModalTab = "archive";
      } else {
        backupsDrawerOpen = !backupsDrawerOpen;
      }
      renderIpadScreen();
    });
    document.getElementById("ipadMinimizeLockedModalBtn")?.addEventListener("click", () => {
      lockedModalMinimized = true;
      renderIpadScreen();
    });
    document.getElementById("ipadReopenLockedModalBtn")?.addEventListener("click", () => {
      lockedModalMinimized = false;
      renderIpadScreen();
    });
    document.getElementById("ipadReopenLockedModalInlineBtn")?.addEventListener("click", () => {
      lockedModalMinimized = false;
      renderIpadScreen();
    });
    document.getElementById("ipadJumpToArchiveBtn")?.addEventListener("click", () => {
      lockedModalTab = "archive";
      renderIpadScreen();
    });
    document.getElementById("ipadBackToResultsBtn")?.addEventListener("click", () => {
      lockedModalTab = "results";
      renderIpadScreen();
    });
    rootEl.querySelectorAll(".ilk-tab-btn").forEach((b) => {
      b.addEventListener("click", () => {
        lockedModalTab = b.dataset.lktab === "archive" ? "archive" : "results";
        renderIpadScreen();
      });
    });
    document.getElementById("ipadCopyLatestLockedTestBtn")?.addEventListener("click", (ev) => {
      const b = loadIpadLocalBackups()[params.sessionId] || sessionState;
      if (!b) return;
      const txt = formatBackupAsTabSeparatedText(b);
      navigator.clipboard?.writeText(txt);
      ev.currentTarget.textContent = "✅ Kopieret!";
    });
    document.getElementById("ipadModalClearAllBackupsBtn")?.addEventListener("click", () => {
      if (!confirm("Slet ALLE lokale sikkerhedskopier i iPad-arkivet permanent?")) return;
      saveIpadLocalBackups({});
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

    // Consent button: ONLY shifts button & card border color in-place — ZERO layout shift!
    document.getElementById("ipadAcceptConsentBtn")?.addEventListener("click", (e) => {
      const btn = e.currentTarget;
      if (ai.consentAccepted) {
        if (!confirm("Samtykke er allerede registreret. Vil du fjerne markeringen af samtykke?")) return;
        ai.consentAccepted = false;
        ai.consentAcceptedAt = null;
      } else {
        ai.consentAccepted = true;
        ai.consentAcceptedAt = new Date().toISOString();
      }
      ai.userEditedOnIpad = true;

      // Update button, card accent border & topbar toggle in-place without moving a single pixel!
      btn.classList.toggle("is-accepted", ai.consentAccepted);
      btn.classList.toggle("is-pending", !ai.consentAccepted);
      btn.textContent = ai.consentAccepted ? "✓ Samtykke givet" : "OK — Giv samtykke";

      const card = document.getElementById("ipadUserConsentCard");
      if (card) {
        card.classList.toggle("is-consented", ai.consentAccepted);
        card.classList.toggle("needs-consent", !ai.consentAccepted);
      }
      const topUsrBtn = document.getElementById("ipadToggleUserPanelBtn");
      if (topUsrBtn) {
        topUsrBtn.classList.toggle("needs-attention", !ai.consentAccepted);
        topUsrBtn.innerHTML = `👤 ${ai.consentAccepted ? "Bruger" : "! Samtykke"}`;
      }
      queuePushToCloud(true);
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

    document.getElementById("ipadUnlockBioBtn")?.addEventListener("click", () => {
      uiPrefs.unlockBioEdit = true;
      saveUiPrefs();
      renderIpadScreen();
    });

    document.getElementById("ipadUserWeightInp")?.addEventListener("input", (e) => {
      ai.activeWeightKg = numOrNull(e.target.value);
      ai.bioEditedOnIpad = true;
      ai.userEditedOnIpad = true;
      queuePushToCloud();
    });

    document.getElementById("ipadUserHeightInp")?.addEventListener("input", (e) => {
      ai.activeHeightCm = numOrNull(e.target.value);
      ai.bioEditedOnIpad = true;
      ai.userEditedOnIpad = true;
      queuePushToCloud();
    });

    document.getElementById("ipadUserDobInp")?.addEventListener("change", (e) => {
      ai.activeDob = normalizeDobToIso(e.target.value);
      ai.bioEditedOnIpad = true;
      ai.userEditedOnIpad = true;
      queuePushToCloud();
    });

    // Overall Submax Fixed Incline controls inside Protocol Info Card (syncs to Host PC!)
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

    // Stopwatch controls + Machine Sync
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
    document.getElementById("ipadTimerSyncMachineBtn")?.addEventListener("click", () => {
      openMachineClockSyncModal();
    });
    document.getElementById("ipadStampRampStartNowBtn")?.addEventListener("click", () => {
      const nowMmSs = secToMmSs(getTimerElapsedSec()) || "00:00";
      const rampArr = getActiveStepsArray();
      if (rampArr[0]) {
        rampArr[0].timeEnteredByUser = true;
      }
      applyStartTimeSmart(0, nowMmSs);
      queuePushToCloud();
      renderIpadScreen();
    });
    document.getElementById("ipadTimerResetBtn")?.addEventListener("click", () => {
      if ((timerState.elapsedMs > 0 || timerState.running) && !confirm("Nulstil stopuret til 00:00?")) return;
      timerState = { running: false, startedAtMs: 0, elapsedMs: 0 };
      saveTimer();
      renderIpadScreen();
    });

    // Tapping interval name badge selects that row as the current active interval (yellow)
    rootEl.querySelectorAll(".ipad-step-select-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        setActiveStepIdx(Number(btn.dataset.idx));
        applyRowHighlightDomInPlace();
        updateLiveClockAndAlertDom();
      });
    });

    // Touch Time Trigger buttons -> open Touch Time Quick-Picker (and Starttid automatically selects current interval!)
    rootEl.querySelectorAll(".ipad-time-trigger").forEach((btn) => {
      btn.addEventListener("click", () => {
        openTouchTimePicker({
          stepIdx: Number(btn.dataset.idx),
          field: btn.dataset.tfield
        });
      });
    });

    // 1-click "Nu" on Starttid (sets Starttid + auto Sluttid + selects row as current active interval!)
    rootEl.querySelectorAll(".ipad-now-start").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.idx);
        if (activeSteps[idx]) activeSteps[idx].timeEnteredByUser = true;
        applyStartTimeSmart(idx, secToMmSs(getTimerElapsedSec()) || "00:00");
        queuePushToCloud();
        renderIpadScreen();
      });
    });

    // Suggested Starttid chip (sets Starttid + auto Sluttid + selects row as current active interval!)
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

    // 1-click "Nu" on Sluttid (for early stop / aborting interval at current stopwatch time)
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
          updateLt2TrafficLightDomInPlace();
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

    // Lactate & HR inputs — updates green completed row highlight AND sticky LT2 traffic-light live without closing the iPad keyboard!
    rootEl.querySelectorAll(".ipad-lac-inp").forEach((inp) => {
      inp.addEventListener("input", () => {
        const idx = Number(inp.dataset.idx);
        if (activeSteps[idx]) {
          activeSteps[idx].lactate = numOrNull(inp.value);
          applyRowHighlightDomInPlace();
          updateLt2TrafficLightDomInPlace();
          const subTabPill = rootEl.querySelector(".ipad-phase-tab.is-submax-tab .ipt-pill");
          if (subTabPill && Array.isArray(sessionState.steps)) {
            const doneCnt = sessionState.steps.filter((s) => s && s.lactate !== null && s.lactate !== undefined && s.lactate !== "").length;
            subTabPill.textContent = `${doneCnt}/${sessionState.steps.length} trin`;
          }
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

    // Finish & Lock button — sends final state once, then permanently shuts down Firestore listener, stopwatch & Wake Lock!
    document.getElementById("ipadFinishAndLockBtn")?.addEventListener("click", async () => {
      if (!confirm("Afslut testen? Dine indtastninger gemmes som sikkerhed på iPad'en og overføres til PC, hvorefter forbindelsen lukkes helt.")) return;
      if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
      sessionState.status = "locked";
      lockedModalMinimized = false;
      lockedModalTab = "results";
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
            athleteInfo: sessionState.athleteInfo || null,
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

  if (sessionState && sessionState.status === "locked") {
    syncBadgeState = "locked";
    shutdownIpadLiveConnections(true);
    renderIpadScreen();
    return true;
  }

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
          lockedModalMinimized = false;
          syncBadgeState = "locked";
          upsertSingleIpadBackup(params.sessionId, sessionState, params);
          shutdownIpadLiveConnections(true);
          renderIpadScreen();
          return;
        }

        const pickerOpen =
          !document.getElementById("ipadTimePickerModal")?.classList.contains("hidden") &&
          Boolean(document.getElementById("ipadTimePickerModal"));
        const syncOpen =
          !document.getElementById("ipadMachineSyncModal")?.classList.contains("hidden") &&
          Boolean(document.getElementById("ipadMachineSyncModal"));
        const isTypingOnIpad = Boolean(
          pickerOpen ||
          syncOpen ||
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
          if (!isTypingOnIpad && remote.athleteInfo && sessionState.athleteInfo && (!sessionState.athleteInfo.bioEditedOnIpad || (remote.updatedAt || 0) > (sessionState.updatedAt || 0))) {
            if ("activeHeightCm" in remote.athleteInfo && remote.athleteInfo.activeHeightCm !== null) sessionState.athleteInfo.activeHeightCm = remote.athleteInfo.activeHeightCm;
            if ("activeWeightKg" in remote.athleteInfo && remote.athleteInfo.activeWeightKg !== null) sessionState.athleteInfo.activeWeightKg = remote.athleteInfo.activeWeightKg;
            if ("activeDob" in remote.athleteInfo && remote.athleteInfo.activeDob) sessionState.athleteInfo.activeDob = remote.athleteInfo.activeDob;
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
