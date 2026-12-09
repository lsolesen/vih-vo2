// js/ipad-helper.js — Isolated QR iPad Helper Mode (#ipad=...) + Host Live Capture Controller & Temporary Cloud Storage
import { generateQrSvg } from "./qr-svg.js";
import { getFirestoreForLiveCapture, getCloudState } from "./cloud-sync.js";
import { findRowRangeByEndTime, extractStepAveragesFromInnocor } from "./innocor-parser.js";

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

// Parse flexible mm:ss / m.ss / digits (e.g. "330" -> 210s -> "03:30", "4" -> 240s -> "04:00", "03:15" -> 195s)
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
        // Keep unacknowledged "wiped" tombstone up to 7 days so sleeping iPad still gets wiped when opened!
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

function buildSkeletonFromTest(test, athlete) {
  const isCycling = test.modality === "cycling";
  const stepDurMin = Number(test.stepDurationMin) || (isCycling ? 4 : 3);
  const stepDurSec = Math.round(stepDurMin * 60);
  const lacPauseSec = isCycling ? 0 : (Number(test.lactateSampleSec) ?? 30);
  const stepsSrc = Array.isArray(test.steps) ? test.steps : [];

  let incrementGuess = isCycling ? 30 : 1.0;
  if (stepsSrc.length >= 2) {
    const d = Number(stepsSrc[1].intensity) - Number(stepsSrc[0].intensity);
    if (Number.isFinite(d) && d > 0) incrementGuess = +d.toFixed(1);
  }

  const steps = stepsSrc.map((s, idx) => {
    let startT = String(s.startTime || "").trim();
    let endT = String(s.endTime || "").trim();
    // Pre-fill continuous cycling intervals if empty!
    if (isCycling && !startT && !endT) {
      startT = secToMmSs(idx * stepDurSec);
      endT = secToMmSs((idx + 1) * stepDurSec);
    }
    return {
      id: s.id || `s_${idx + 1}`,
      name: s.name || `Interval ${idx + 1}`,
      intensity: numOrNull(s.intensity),
      startTime: startT,
      endTime: endT,
      lactate: numOrNull(s.lactate),
      hr: numOrNull(s.hr),
      manualEndLocked: false
    };
  });

  // Short privacy-friendly first name + test label (no DOB, no email, no full profile)
  const firstName = String(athlete?.profile?.name || "").trim().split(/\s+/)[0] || "";
  const safeTitle = firstName
    ? `${firstName} · ${test.label || (isCycling ? "Cykeltest" : "Løbetest")}`
    : (test.label || (isCycling ? "Cykeltest" : "Løbetest"));

  const isCombined = Boolean(
    test.protocolType === "combined_submax_max" ||
    test.templateKey === "run_combined" ||
    test.templateKey === "cycle_combined"
  );

  return {
    title: safeTitle,
    modality: test.modality || "running",
    unit: isCycling ? "Watt" : "km/t",
    isCombined,
    isMaxTest: Boolean(test.isMaxTest),
    stepDurationSec: stepDurSec,
    lactateSampleSec: lacPauseSec,
    incrementGuess,
    steps,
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

function applyRemoteCaptureToHostTest(test, capData) {
  if (!test || !capData || !Array.isArray(capData.steps)) return false;
  let changed = false;
  const isCycling = test.modality === "cycling";
  const wKg = Number(test.sessionMetrics?.weightKg) || 75;

  if (!Array.isArray(test.steps)) test.steps = [];

  capData.steps.forEach((rs, idx) => {
    let localStep = test.steps.find((s) => s.id === rs.id) || test.steps[idx];
    if (!localStep) {
      localStep = {
        id: rs.id || `s_${Date.now()}_${idx}`,
        name: rs.name || `Interval ${idx + 1}`,
        startTime: "",
        endTime: "",
        intensity: numOrNull(rs.intensity),
        lactate: null,
        hr: null,
        inclineOrWkg: isCycling && rs.intensity && wKg ? +(Number(rs.intensity) / wKg).toFixed(2) : (test.fixedInclinePct ?? 0),
        fromRow: null,
        toRow: null,
        vo2Lmin: null,
        vco2Lmin: null,
        veLmin: null,
        rf: null,
        rq: null,
        cvVo2Pct: null
      };
      test.steps.push(localStep);
      changed = true;
    }

    const nextStart = String(rs.startTime || "").trim();
    const nextEnd = String(rs.endTime || "").trim();
    const nextInt = numOrNull(rs.intensity);
    const nextLac = numOrNull(rs.lactate);
    const nextHr = numOrNull(rs.hr);

    if (nextStart && localStep.startTime !== nextStart) {
      localStep.startTime = nextStart;
      changed = true;
    }
    if (nextInt !== null && localStep.intensity !== nextInt) {
      localStep.intensity = nextInt;
      if (isCycling && wKg > 0) localStep.inclineOrWkg = +(nextInt / wKg).toFixed(2);
      changed = true;
    }
    if (localStep.lactate !== nextLac && (nextLac !== null || localStep.lactate !== null)) {
      if (nextLac !== null) {
        localStep.lactate = nextLac;
        changed = true;
      }
    }
    if (nextHr !== null && localStep.hr !== nextHr) {
      localStep.hr = nextHr;
      changed = true;
    }
    if (nextEnd && localStep.endTime !== nextEnd) {
      localStep.endTime = nextEnd;
      // Auto-lookup 60s VO2 from Innocor if loaded on Host PC!
      if (test.innocor?.series?.length && !localStep.isIncomplete) {
        const rr = findRowRangeByEndTime(test.innocor, nextEnd, 6);
        if (rr) {
          localStep.fromRow = rr.fromRow;
          localStep.toRow = rr.toRow;
          const ex = extractStepAveragesFromInnocor(test.innocor, rr.fromRow, rr.toRow);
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
    }
  });

  // Sync optional Max / End summary fields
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

  // Sync Cycling Peak Power attempts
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

export async function ensureHostLiveCaptureSync({ test, onTestUpdated }) {
  const sess = test?.liveCaptureSession;
  if (!sess?.sessionId || sess.status !== "open") return;
  if (hostUnsubscribeMap.has(sess.sessionId)) return;

  const { sdk, db } = await getFirestoreForLiveCapture();
  if (!sdk || !db) return;

  const docRef = sdk.doc(db, LIVE_COLLECTION, sess.sessionId);
  const unsub = sdk.onSnapshot(
    docRef,
    async (snap) => {
      if (!snap.exists()) return;
      const data = snap.data();
      if (!data) return;

      if (data.status === "wiped") {
        test.liveCaptureSession.status = "wiped";
        if (data.wipedAck) {
          try { await sdk.deleteDoc(docRef); } catch {}
          unsub();
          hostUnsubscribeMap.delete(sess.sessionId);
        }
        if (activeHostModalSessionId === sess.sessionId && hostModalStatusCallback) {
          hostModalStatusCallback(data);
        }
        if (onTestUpdated) onTestUpdated();
        return;
      }

      const changed = applyRemoteCaptureToHostTest(test, data);
      test.liveCaptureSession.lastSyncAt = data.updatedAt || Date.now();
      test.liveCaptureSession.ipadConnected = Boolean(data.ipadConnectedAt);

      if (data.status === "locked") {
        test.liveCaptureSession.status = "locked";
        // Strip temporary sensitive test numbers from cloud once locked & synced to Host PC!
        try {
          await sdk.setDoc(docRef, {
            sessionId: sess.sessionId,
            status: "locked",
            title: data.title || "Afsluttet test",
            lockedAt: Date.now(),
            expiresAt: Date.now() + 3600 * 1000
          });
        } catch {}
        unsub();
        hostUnsubscribeMap.delete(sess.sessionId);
      }

      if (activeHostModalSessionId === sess.sessionId && hostModalStatusCallback) {
        hostModalStatusCallback(data);
      }
      if (changed || data.status === "locked") {
        if (onTestUpdated) onTestUpdated();
      }
    },
    (err) => {
      console.warn("Live capture listener fejl:", err);
    }
  );

  hostUnsubscribeMap.set(sess.sessionId, unsub);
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

export async function openHostIpadQrModal({ test, athlete, onTestUpdated, onOpenCloudSettings }) {
  if (!test) return;

  // Ensure modal DOM container exists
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

  // Reuse active open session if not expired, otherwise create a fresh 24-char session!
  const now = Date.now();
  let sessionId = test.liveCaptureSession?.status === "open" && (Number(test.liveCaptureSession?.expiresAt) || 0) > now
    ? test.liveCaptureSession.sessionId
    : null;

  const skeleton = buildSkeletonFromTest(test, athlete);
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
        ...skeleton
      });
      test.liveCaptureSession = {
        sessionId,
        status: "open",
        createdAt: now,
        expiresAt,
        ipadConnected: false
      };
      trackHostSession(sessionId, expiresAt);
      if (onTestUpdated) onTestUpdated();
    } else {
      // Ensure doc still exists & is open; if missing, recreate it cleanly
      const docRef = sdk.doc(db, LIVE_COLLECTION, sessionId);
      const snap = await sdk.getDoc(docRef);
      if (!snap.exists() || snap.data()?.status !== "open") {
        sessionId = randomSessionId();
        const newRef = sdk.doc(db, LIVE_COLLECTION, sessionId);
        await sdk.setDoc(newRef, {
          sessionId,
          status: "open",
          createdAt: now,
          updatedAt: now,
          expiresAt,
          ipadConnectedAt: null,
          ...skeleton
        });
        test.liveCaptureSession = { sessionId, status: "open", createdAt: now, expiresAt, ipadConnected: false };
        trackHostSession(sessionId, expiresAt);
        if (onTestUpdated) onTestUpdated();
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

  await ensureHostLiveCaptureSync({ test, onTestUpdated });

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
            <span class="help-text">${esc(skeleton.title)} · Kun tider, laktat &amp; puls</span>
          </div>
          <button type="button" id="closeIpadQrModalX" class="btn btn-ghost btn-xs">✕</button>
        </div>
        <div class="modal-body">
          <div id="ipadHostLiveBadge" style="text-align:center;margin-bottom:10px;">
            <span class="cloud-status-pill ${statusStr !== "open" ? "st-error" : connected ? "st-online" : ""}">
              ${statusStr === "locked" ? "🔒 Session låst" : statusStr === "wiped" ? "🗑️ Slettet centralt" : connected ? "🟢 iPad forbundet — synkroniserer live" : "🟠 Klar — scan QR-koden med iPad-kameraet"}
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
            <strong>Sikkerhed &amp; Midlertidig Cloud:</strong> iPad'en har <em>ingen</em> adgang til udøverlisten. Du kan lukke dette vindue og arbejde videre — tallene tikker automatisk ind i tabellen.
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;border-top:1px solid #e2e8f0;padding-top:12px;">
            <button type="button" id="forceWipeIpadBtn" class="btn btn-danger btn-xs" title="Sletter midlertidige skydata OG tvinger iPad'en til at slette sin lokale backup">
              🗑️ Tving sletning (Sky + iPad)
            </button>
            <div class="btn-group">
              <button type="button" id="lockIpadSessionBtn" class="btn btn-secondary btn-sm" title="Lukker for redigering på iPad og rydder skyen, men lader lokal backup blive på iPad">
                🔒 Afslut &amp; Lås iPad
              </button>
              <button type="button" id="keepOpenCloseModalBtn" class="btn btn-primary btn-sm">Fortsæt i baggrunden</button>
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
          applyRemoteCaptureToHostTest(test, snap.data());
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
        if (onTestUpdated) onTestUpdated();
        closeModal();
      } catch (err) {
        alert("Kunne ikke låse session: " + (err.message || err));
      }
    });

    modal.querySelector("#forceWipeIpadBtn")?.addEventListener("click", async () => {
      if (!confirm("Tving sletning af denne iPad-session? Dette fjerner alle midlertidige skydata OG sletter automatisk den lokale backup på iPad'en.")) return;
      try {
        const ref = sdk.doc(db, LIVE_COLLECTION, sessionId);
        await sdk.setDoc(ref, {
          sessionId,
          status: "wiped",
          wipedAt: Date.now(),
          wipedAck: false,
          steps: [],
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
    modality: payload.modality || "running",
    unit: payload.unit || "km/t",
    status: payload.status || "open",
    steps: payload.steps || [],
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
  const lines = [`${b.title} (${new Date(b.savedAt).toLocaleString("da-DK")})`];
  lines.push(["Trin", "Starttid", "Sluttid", `Intensitet (${unit})`, "Laktat (mM)", "Puls (bpm)"].join("\t"));
  for (const s of b.steps || []) {
    lines.push([
      s.name || "",
      s.startTime || "",
      s.endTime || "",
      s.intensity ?? "",
      s.lactate ?? "",
      s.hr ?? ""
    ].join("\t"));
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

  // Hide entire main app shell so athlete list / workspace is completely inaccessible
  document.querySelector(".app-shell")?.classList.add("hidden");
  document.querySelectorAll(".modal-backdrop").forEach((m) => m.classList.add("hidden"));

  let rootEl = document.getElementById("ipadHelperRoot");
  if (!rootEl) {
    rootEl = document.createElement("div");
    rootEl.id = "ipadHelperRoot";
    rootEl.className = "ipad-helper-shell";
    document.body.appendChild(rootEl);
  }

  rootEl.innerHTML = `
    <div style="max-width:760px;margin:32px auto;padding:20px;text-align:center;">
      <div class="brand-mark" style="margin:0 auto 12px;width:48px;height:48px;font-size:16px;">VO2</div>
      <h2 style="margin-bottom:6px;">Forbinder Hjælper-iPad...</h2>
      <p class="help-text">Henter aktiv testprotokol fra hovedcomputeren</p>
    </div>`;

  // Sweep any previously stored backups on this iPad for central force-wipe tombstones
  sweepWipedBackupsOnIpad(params);

  let sdk = null;
  let db = null;
  let docRef = null;
  let sessionState = null;
  let syncBadgeState = "connecting"; // 'online' | 'saving' | 'offline' | 'locked' | 'wiped'
  let backupsDrawerOpen = false;
  let pushTimer = null;
  let isApplyingSnap = false;

  // Built-in Stopwatch state (persisted per sessionId in sessionStorage so refresh doesn't lose running clock!)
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

  setInterval(() => {
    const disp = document.getElementById("ipadLiveClockDisplay");
    if (disp) disp.textContent = secToMmSs(getTimerElapsedSec()) || "00:00";
  }, 250);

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
    upsertSingleIpadBackup(params.sessionId, sessionState, params);

    if (!docRef || !sdk) {
      syncBadgeState = "offline";
      updateTopStatusPillOnly();
      return;
    }

    const doWrite = async () => {
      if (!docRef || isApplyingSnap || sessionState.status === "wiped") return;
      try {
        syncBadgeState = "saving";
        updateTopStatusPillOnly();
        await sdk.updateDoc(docRef, {
          status: sessionState.status === "locked" ? "locked" : "open",
          updatedAt: Date.now(),
          ipadConnectedAt: sessionState.ipadConnectedAt || Date.now(),
          steps: sessionState.steps,
          maxSummary: sessionState.maxSummary,
          peakPowerAttempts: sessionState.peakPowerAttempts
        });
        syncBadgeState = sessionState.status === "locked" ? "locked" : "online";
        updateTopStatusPillOnly();
      } catch (err) {
        console.warn("iPad push fejl:", err);
        syncBadgeState = navigator.onLine ? (sessionState.status === "locked" ? "locked" : "offline") : "offline";
        updateTopStatusPillOnly();
      }
    };

    if (pushTimer) clearTimeout(pushTimer);
    if (immediate) doWrite();
    else pushTimer = setTimeout(doWrite, 220);
  };

  function updateTopStatusPillOnly() {
    const pill = document.getElementById("ipadSyncStatusPill");
    const bCnt = document.getElementById("ipadBackupsCountSpan");
    if (bCnt) bCnt.textContent = String(Object.keys(loadIpadLocalBackups()).length);
    if (!pill) return;
    const map = {
      connecting: ["", "🟠 Forbinder..."],
      saving: ["", "🟠 Synkroniserer..."],
      online: ["st-online", "🟢 Synkroniseret til PC"],
      offline: ["st-error", "🟠 Gemt lokalt på iPad (offline)"],
      locked: ["", "🔒 Afsluttet & Låst"],
      wiped: ["st-error", "🗑️ Slettet centralt"]
    };
    const [cls, txt] = map[syncBadgeState] || map.online;
    pill.className = `cloud-status-pill ${cls}`;
    pill.textContent = txt;
  }

  // Intelligent StartTime -> EndTime & Cycling Cascade helper
  function applyStartTimeWithAutoEnd(stepIdx, rawStartVal) {
    const st = sessionState?.steps?.[stepIdx];
    if (!st) return;
    const parsedSec = parseFlexibleMmSsToSec(rawStartVal);
    const durSec = Number(sessionState.stepDurationSec) || (sessionState.modality === "cycling" ? 240 : 180);

    if (parsedSec === null) {
      st.startTime = String(rawStartVal || "").trim();
      return;
    }

    st.startTime = secToMmSs(parsedSec);
    if (!st.manualEndLocked) {
      st.endTime = secToMmSs(parsedSec + durSec);
    }

    // On cycling (no pauses!), shifting Starttid on step `stepIdx` shifts subsequent unlocked steps continuously!
    if (sessionState.modality === "cycling") {
      let prevEndSec = parseFlexibleMmSsToSec(st.endTime) ?? (parsedSec + durSec);
      for (let k = stepIdx + 1; k < sessionState.steps.length; k++) {
        const nxt = sessionState.steps[k];
        if (nxt.manualEndLocked) break;
        nxt.startTime = secToMmSs(prevEndSec);
        nxt.endTime = secToMmSs(prevEndSec + durSec);
        prevEndSec += durSec;
      }
    }
  }

  function renderBackupsDrawerHtml() {
    if (!backupsDrawerOpen) return "";
    const backups = Object.values(loadIpadLocalBackups()).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    return `
      <div class="card mb-12" style="border:2px solid #0f5c8a;background:#f8fafc;">
        <div class="card-header" style="background:#e0f2fe;">
          <div>
            <h3 style="margin:0;font-size:15px;">📂 Lokale sikkerhedskopier på denne iPad (${backups.length})</h3>
            <span class="help-text">Gemmes automatisk ved hvert tastetryk. Kan kopieres eller slettes herfra.</span>
          </div>
          <div class="btn-group">
            ${backups.length > 0 ? `<button type="button" id="ipadClearAllBackupsBtn" class="btn btn-danger btn-xs">🗑️ Slet alle på iPad</button>` : ""}
            <button type="button" id="ipadCloseBackupsDrawerBtn" class="btn btn-secondary btn-xs">Luk</button>
          </div>
        </div>
        <div class="card-body">
          ${backups.length === 0 ? `<p class="help-text" style="margin:0;">Ingen lokale backups gemt på denne iPad.</p>` : `
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${backups.map((b) => {
                const filledSteps = (b.steps || []).filter((s) => s.lactate !== null || s.hr !== null || s.endTime).length;
                return `
                  <div style="background:#ffffff;border:1px solid #cbd5e1;border-radius:8px;padding:10px 12px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                    <div>
                      <strong>${esc(b.title)}</strong>
                      <span class="badge ${b.status === "locked" ? "badge-neutral" : "badge-success"}" style="margin-left:6px;">${b.status === "locked" ? "Låst" : "Aktiv"}</span>
                      <div class="help-text">${new Date(b.savedAt).toLocaleString("da-DK")} · ${filledSteps}/${(b.steps || []).length} trin udfyldt</div>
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
    const unit = sessionState.unit || (isCycling ? "Watt" : "km/t");
    const durMinTxt = ((Number(sessionState.stepDurationSec) || 180) / 60).toFixed((Number(sessionState.stepDurationSec) || 180) % 60 === 0 ? 0 : 1);
    const pauseSec = Number(sessionState.lactateSampleSec) || 0;

    const rowsHtml = (sessionState.steps || []).map((st, idx) => {
      let suggestedStartMmSs = "";
      if (!isCycling && idx > 0 && !st.startTime) {
        const prevEndSec = parseFlexibleMmSsToSec(sessionState.steps[idx - 1]?.endTime);
        if (prevEndSec !== null) {
          suggestedStartMmSs = secToMmSs(prevEndSec + pauseSec);
        }
      }
      const isRowFilled = Boolean(st.lactate !== null || st.hr !== null);

      return `
        <div class="ipad-step-row ${isLocked ? "is-locked" : ""} ${isRowFilled ? "is-filled" : ""}" data-idx="${idx}">
          <!-- Col 1: Step Badge & Intensity -->
          <div class="ipad-col-step">
            <span class="ipad-step-badge">${esc(st.name || `Interval ${idx + 1}`)}</span>
            <div class="ipad-int-wrap">
              <input type="text" inputmode="decimal" class="ipad-input ipad-int-inp" data-idx="${idx}" ${isLocked ? "disabled" : ""} placeholder="${unit}" value="${st.intensity ?? ""}" />
              <span class="ipad-unit-lbl">${esc(unit)}</span>
            </div>
          </div>

          <!-- Cols 2..5: Starttid, Sluttid, Laktat, Puls -->
          <div class="ipad-fields-grid">
            <div class="ipad-field-box">
              <span class="ipad-mob-lbl">Starttid</span>
              <div class="ipad-input-group">
                <input type="text" inputmode="numeric" class="ipad-input ipad-start-inp" data-idx="${idx}" ${isLocked ? "disabled" : ""} placeholder="${isCycling ? "00:00" : "mm:ss"}" value="${esc(st.startTime || "")}" />
                ${!isLocked ? `
                  ${suggestedStartMmSs ? `<button type="button" class="ipad-inline-btn ipad-inline-sug ipad-use-sug" data-idx="${idx}" data-sug="${suggestedStartMmSs}" title="Foreslået starttid efter ${pauseSec}s pause">${suggestedStartMmSs}</button>` : ""}
                  <button type="button" class="ipad-inline-btn ipad-now-start" data-idx="${idx}" title="Sæt starttid til stopuret nu">Nu</button>
                ` : ""}
              </div>
            </div>

            <div class="ipad-field-box">
              <span class="ipad-mob-lbl">Sluttid (${st.manualEndLocked ? "manuel" : `+${durMinTxt}m`})</span>
              <div class="ipad-input-group">
                <input type="text" inputmode="numeric" class="ipad-input ipad-end-inp" data-idx="${idx}" ${isLocked ? "disabled" : ""} placeholder="mm:ss" value="${esc(st.endTime || "")}" />
                ${!isLocked ? `<button type="button" class="ipad-inline-btn ipad-now-end" data-idx="${idx}" title="Sæt sluttid til stopuret nu">Nu</button>` : ""}
              </div>
            </div>

            <div class="ipad-field-box">
              <span class="ipad-mob-lbl">Laktat (mM)</span>
              <input type="text" inputmode="decimal" class="ipad-input ipad-input-highlight ipad-lac-inp" data-idx="${idx}" ${isLocked ? "disabled" : ""} placeholder="mmol/L" value="${st.lactate ?? ""}" />
            </div>

            <div class="ipad-field-box">
              <span class="ipad-mob-lbl">Puls (bpm)</span>
              <input type="text" inputmode="numeric" class="ipad-input ipad-hr-inp" data-idx="${idx}" ${isLocked ? "disabled" : ""} placeholder="bpm" value="${st.hr ?? ""}" />
            </div>
          </div>
        </div>`;
    }).join("");

    const ms = sessionState.maxSummary || {};
    const pps = sessionState.peakPowerAttempts || [{ maxWatt: null, avgWatt: null, durationSec: 6 }, { maxWatt: null, avgWatt: null, durationSec: 6 }];

    rootEl.innerHTML = `
      <div class="ipad-container">
        <!-- Unified Compact Topbar + Stopwatch -->
        <div class="ipad-unified-bar mb-8">
          <div class="ipad-unified-left">
            <div class="brand-mark" style="width:32px;height:32px;font-size:12px;">VO2</div>
            <div>
              <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                <h1 style="font-size:16px;margin:0;color:#ffffff;">${esc(sessionState.title)}</h1>
                <span class="ipad-proto-pill">${isCycling ? `🚴 ${durMinTxt}m trin (forudfyldt)` : `🏃 ${durMinTxt}m trin (+${pauseSec}s pause)`}</span>
                <span id="ipadSyncStatusPill" class="cloud-status-pill" style="margin-top:0;"></span>
              </div>
            </div>
          </div>

          ${!isLocked ? `
            <div class="ipad-unified-clock">
              <span id="ipadLiveClockDisplay" class="ipad-clock-digits">${secToMmSs(getTimerElapsedSec()) || "00:00"}</span>
              <div class="btn-group">
                <button type="button" id="ipadTimerToggleBtn" class="btn ${timerState.running ? "btn-secondary" : "btn-accent"} btn-xs" style="padding:5px 10px;font-size:12.5px;">
                  ${timerState.running ? "⏸ Pause" : (timerState.elapsedMs > 0 ? "▶ Fortsæt" : "▶ Start ur")}
                </button>
                <button type="button" id="ipadTimerMinus5Btn" class="btn btn-ghost btn-xs" style="color:#e2e8f0;border-color:#475569;">-5s</button>
                <button type="button" id="ipadTimerPlus5Btn" class="btn btn-ghost btn-xs" style="color:#e2e8f0;border-color:#475569;">+5s</button>
                <button type="button" id="ipadTimerResetBtn" class="btn btn-ghost btn-xs" style="color:#fca5a5;border-color:#475569;">↺</button>
              </div>
            </div>
          ` : ""}

          <div class="ipad-unified-right">
            <button type="button" id="ipadToggleBackupsBtn" class="btn btn-secondary btn-xs" style="padding:6px 10px;">
              📂 Backups (<span id="ipadBackupsCountSpan">${bCount}</span>)
            </button>
            ${!isLocked ? `
              <button type="button" id="ipadFinishAndLockBtn" class="btn btn-accent btn-xs" style="padding:6px 12px;">
                🔒 Afslut &amp; Lås
              </button>
            ` : ""}
          </div>
        </div>

        ${renderBackupsDrawerHtml()}

        ${isLocked ? `
          <div class="lac-baseline-notice info mb-8" style="font-size:13px;">
            <strong>🔒 Testen er afsluttet og låst for redigering.</strong> Data er overført til hovedcomputeren og ligger gemt som sikkerhedskopi under <em>Backups</em> på denne iPad.
          </div>
        ` : ""}

        <!-- Crisp Table Card fitting all 6–8 intervals on one iPad Landscape screen -->
        <div class="ipad-table-card mb-8">
          <div class="ipad-col-headers">
            <div>Trin &amp; ${esc(unit)}</div>
            <div>Starttid (mm:ss)</div>
            <div>Sluttid (+${durMinTxt}m auto)</div>
            <div>Laktat (mmol/L)</div>
            <div>Puls (bpm)</div>
          </div>
          <div id="ipadStepsList">
            ${rowsHtml}
          </div>
          ${!isLocked ? `
            <div class="ipad-table-footer">
              <button type="button" id="ipadAddStepBtn" class="btn btn-ghost btn-xs" style="font-weight:700;color:#0f5c8a;">
                + Tilføj ekstra trin (${esc(unit)})
              </button>
              <span class="help-text">Tip: Starttid udregner automatisk Sluttid (+${durMinTxt} min)</span>
            </div>
          ` : ""}
        </div>

        <!-- Compact Bottom Strip: Slut/Max & Cycling Peak Power -->
        <div class="ipad-bottom-card">
          <div class="ipad-summary-strip">
            <div class="ipad-sum-title">🏁 Slut / Max</div>
            <div class="ipad-sum-field">
              <label for="ipadEndLacInp">Slut-laktat (mM)</label>
              <input id="ipadEndLacInp" type="text" inputmode="decimal" class="ipad-input" ${isLocked ? "disabled" : ""} placeholder="mM" value="${ms.endLactate ?? ""}" />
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

    updateTopStatusPillOnly();
    bindBackupDrawerEvents();
    if (!isLocked) bindEditableIpadEvents();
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
    // Timer buttons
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
    });
    document.getElementById("ipadTimerPlus5Btn")?.addEventListener("click", () => {
      if (timerState.running) timerState.startedAtMs -= 5000;
      else timerState.elapsedMs += 5000;
      saveTimer();
    });
    document.getElementById("ipadTimerResetBtn")?.addEventListener("click", () => {
      if ((timerState.elapsedMs > 0 || timerState.running) && !confirm("Nulstil stopuret til 00:00?")) return;
      timerState = { running: false, startedAtMs: 0, elapsedMs: 0 };
      saveTimer();
      renderIpadScreen();
    });

    // 1-click "Nu" & Suggested StartTime chips
    rootEl.querySelectorAll(".ipad-now-start").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.idx);
        applyStartTimeWithAutoEnd(idx, secToMmSs(getTimerElapsedSec()) || "00:00");
        queuePushToCloud();
        renderIpadScreen();
      });
    });
    rootEl.querySelectorAll(".ipad-use-sug").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.idx);
        applyStartTimeWithAutoEnd(idx, btn.dataset.sug);
        queuePushToCloud();
        renderIpadScreen();
      });
    });
    rootEl.querySelectorAll(".ipad-now-end").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.idx);
        const st = sessionState.steps[idx];
        if (!st) return;
        st.endTime = secToMmSs(getTimerElapsedSec()) || "00:00";
        st.manualEndLocked = true;
        queuePushToCloud();
        renderIpadScreen();
      });
    });

    // Step inputs: StartTime (auto-calculates EndTime on change!), EndTime, Intensity, Lactate, HR
    rootEl.querySelectorAll(".ipad-start-inp").forEach((inp) => {
      inp.addEventListener("change", () => {
        const idx = Number(inp.dataset.idx);
        applyStartTimeWithAutoEnd(idx, inp.value);
        queuePushToCloud();
        renderIpadScreen();
      });
    });

    rootEl.querySelectorAll(".ipad-end-inp").forEach((inp) => {
      inp.addEventListener("change", () => {
        const idx = Number(inp.dataset.idx);
        const st = sessionState.steps[idx];
        if (!st) return;
        const sec = parseFlexibleMmSsToSec(inp.value);
        st.endTime = sec !== null ? secToMmSs(sec) : inp.value.trim();
        st.manualEndLocked = Boolean(st.endTime);
        queuePushToCloud();
        renderIpadScreen();
      });
    });

    rootEl.querySelectorAll(".ipad-int-inp").forEach((inp) => {
      inp.addEventListener("input", () => {
        const idx = Number(inp.dataset.idx);
        if (sessionState.steps[idx]) {
          sessionState.steps[idx].intensity = numOrNull(inp.value);
          queuePushToCloud();
        }
      });
    });

    rootEl.querySelectorAll(".ipad-lac-inp").forEach((inp) => {
      inp.addEventListener("input", () => {
        const idx = Number(inp.dataset.idx);
        if (sessionState.steps[idx]) {
          sessionState.steps[idx].lactate = numOrNull(inp.value);
          queuePushToCloud();
        }
      });
    });

    rootEl.querySelectorAll(".ipad-hr-inp").forEach((inp) => {
      inp.addEventListener("input", () => {
        const idx = Number(inp.dataset.idx);
        if (sessionState.steps[idx]) {
          sessionState.steps[idx].hr = numOrNull(inp.value);
          queuePushToCloud();
        }
      });
    });

    // Add extra step button
    document.getElementById("ipadAddStepBtn")?.addEventListener("click", () => {
      const steps = sessionState.steps || [];
      const nextNum = steps.length + 1;
      const last = steps[steps.length - 1];
      const inc = Number(sessionState.incrementGuess) || (sessionState.modality === "cycling" ? 30 : 1.0);
      const nextInt = last?.intensity ? +(Number(last.intensity) + inc).toFixed(1) : null;
      const durSec = Number(sessionState.stepDurationSec) || 180;
      let startT = "";
      let endT = "";
      if (sessionState.modality === "cycling" && last?.endTime) {
        const prevEnd = parseFlexibleMmSsToSec(last.endTime);
        if (prevEnd !== null) {
          startT = secToMmSs(prevEnd);
          endT = secToMmSs(prevEnd + durSec);
        }
      }
      steps.push({
        id: `s_ipad_${Date.now()}_${nextNum}`,
        name: `Interval ${nextNum}`,
        intensity: nextInt,
        startTime: startT,
        endTime: endT,
        lactate: null,
        hr: null,
        manualEndLocked: false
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

    // Finish & Lock button
    document.getElementById("ipadFinishAndLockBtn")?.addEventListener("click", () => {
      if (!confirm("Afslut testen? Dine indtastninger gemmes som sikkerhed på iPad'en og synkroniseres til PC, hvorefter redigering låses.")) return;
      sessionState.status = "locked";
      syncBadgeState = "locked";
      upsertSingleIpadBackup(params.sessionId, sessionState, params);
      queuePushToCloud(true);
      renderIpadScreen();
    });
  }

  // Subscribe live to Firestore document
  if (docRef && sdk) {
    sdk.onSnapshot(
      docRef,
      async (snap) => {
        if (!snap.exists()) {
          if (!sessionState) renderIpadScreen();
          return;
        }
        const remote = snap.data();
        if (!remote) return;

        // Central Kill-Switch ("wiped"): purge local backup immediately!
        if (remote.status === "wiped") {
          removeSingleIpadBackup(params.sessionId);
          sessionState = { status: "wiped" };
          syncBadgeState = "wiped";
          try {
            await sdk.updateDoc(docRef, { wipedAck: true, wipedAckAt: Date.now() });
          } catch {}
          renderIpadScreen();
          return;
        }

        // First load or remote lock from Host PC
        const isTypingOnIpad = Boolean(
          document.activeElement &&
          rootEl.contains(document.activeElement) &&
          document.activeElement.tagName === "INPUT"
        );

        if (!sessionState) {
          sessionState = {
            ...remote,
            ipadConnectedAt: remote.ipadConnectedAt || Date.now()
          };
          syncBadgeState = remote.status === "locked" ? "locked" : "online";
          upsertSingleIpadBackup(params.sessionId, sessionState, params);
          // Mark iPad connected so Host QR modal turns green immediately!
          if (remote.status === "open" && !remote.ipadConnectedAt) {
            try { await sdk.updateDoc(docRef, { ipadConnectedAt: Date.now() }); } catch {}
          }
          renderIpadScreen();
        } else if (remote.status === "locked" && sessionState.status !== "locked") {
          sessionState.status = "locked";
          syncBadgeState = "locked";
          upsertSingleIpadBackup(params.sessionId, sessionState, params);
          renderIpadScreen();
        } else {
          syncBadgeState = sessionState.status === "locked" ? "locked" : "online";
          if (!isTypingOnIpad && (remote.updatedAt || 0) > (sessionState.updatedAt || 0)) {
            isApplyingSnap = true;
            sessionState = { ...sessionState, ...remote };
            upsertSingleIpadBackup(params.sessionId, sessionState, params);
            renderIpadScreen();
            isApplyingSnap = false;
          } else {
            updateTopStatusPillOnly();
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
    sweepWipedBackupsOnIpad(params);
    if (sessionState && sessionState.status === "open") queuePushToCloud(true);
  });

  return true;
}
