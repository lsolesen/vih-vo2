// js/cloud-sync.js — Fast & Visual Firebase Firestore Cloud Sync (v84: Direct zero-iframe boot when auth not required, Persistent IndexedDB cache, Incremental docChanges, Live Server Ping & Telemetry)
const CLOUD_CFG_KEY = "vo2_lab_cloud_config";

const DEFAULT_CLOUD_CFG = {
  enabled: false,
  requireGoogleAuth: false,
  forceLongPolling: false,
  allowedEmails: "",
  workspaceId: "vo2-testcenter-default",
  firebaseConfigRaw: "",
  firebaseConfig: null
};

let cloudCfg = loadCloudConfig();
let fbApp = null;
let fbDb = null;
let fbAuth = null;
let fbCoreModules = null; // firebase-app + firebase-firestore (fast, no auth iframe!)
let fbAuthModule = null;  // firebase-auth (loaded lazily ONLY when requireGoogleAuth is enabled or user signs in!)
let unsubscribeSnapshot = null;
let unsubscribeMetaSnapshot = null;
let unsubscribeAuth = null;
let currentUser = null;
let syncStatus = "local"; // 'local' | 'online' | 'syncing' | 'auth_required' | 'offline' | 'error'
let syncMessage = "Kun lokal lagring (Cloud slået fra)";
let statusListeners = [];
let remoteDataCallback = null;
let remoteMetaCallback = null;
let lastInitParams = null;
let reconnectInFlight = false;
let isApplyingRemote = false;
let hasReceivedInitialServerSnapshot = false;
let hasSyncedRemoteMetaOnce = false;
const pruningGhostIds = new Set();

function isBrowserOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

// Live Connection Telemetry for the Visual Cloud Dashboard
let cloudTelemetry = {
  pingMs: null,
  pingHistory: [],        // last 10 ping measurements in ms
  connectDurationMs: null,
  lastSyncAt: null,
  remoteAthleteCount: null,
  fromLocalCacheFirst: false,
  transportMode: "auto"   // 'auto' | 'long_polling'
};

const recentlyDeletedAthleteIds = new Set();
let persistentDeletedAthleteIds = new Set();
const deletedAthleteTimestamps = new Map(); // athId -> epoch ms when deleted
const deletedTestTimestamps = new Map();    // testId -> epoch ms when deleted

// Debounced write queue + in-flight echo shield
const pendingAthleteMap = new Map();
const inFlightAthleteCounts = new Map(); // athId -> active network write count
const recentLocalWriteUntil = new Map(); // athId -> timestamp ms
let pendingMetaState = null;
let flushTimer = null;

function isAthleteProtectedFromEcho(idStr, incomingUpdatedAt = 0, getCurrentLocalState = null) {
  if (!idStr) return false;
  if (pendingAthleteMap.has(idStr)) return true;
  if ((inFlightAthleteCounts.get(idStr) || 0) > 0) return true;
  const shieldUntil = recentLocalWriteUntil.get(idStr) || 0;
  if (shieldUntil > Date.now()) {
    // Allow through ONLY if a genuinely newer edit came from another device
    if (getCurrentLocalState && incomingUpdatedAt > 0) {
      const locState = getCurrentLocalState();
      const locAth = (locState?.athletes || []).find((a) => String(a.id) === idStr);
      const locTime = Number(locAth?.updatedAt) || 0;
      if (incomingUpdatedAt > locTime) return false;
    }
    return true;
  }
  return false;
}

function recordPingSample(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return;
  const rounded = Math.max(1, Math.round(ms));
  cloudTelemetry.pingMs = rounded;
  cloudTelemetry.pingHistory = [...cloudTelemetry.pingHistory.slice(-9), rounded];
}

export function markAthleteDeleted(athleteId, deletedAtMs = Date.now()) {
  if (!athleteId) return;
  const idStr = String(athleteId);
  recentlyDeletedAthleteIds.add(idStr);
  persistentDeletedAthleteIds.add(idStr);
  deletedAthleteTimestamps.set(idStr, Number(deletedAtMs) || Date.now());
  pendingAthleteMap.delete(idStr);
}

export function unmarkAthleteDeleted(athleteId) {
  if (!athleteId) return;
  const idStr = String(athleteId);
  recentlyDeletedAthleteIds.delete(idStr);
  persistentDeletedAthleteIds.delete(idStr);
  deletedAthleteTimestamps.delete(idStr);
  pruningGhostIds.delete(idStr);
}

export function syncDeletedIdsFromState(stateObj) {
  const list = stateObj?.deletedIds?.athletes;
  if (Array.isArray(list)) {
    persistentDeletedAthleteIds = new Set(list.map((x) => String(x)));
  }
  const tsAth = stateObj?.deletedTimestamps?.athletes;
  if (tsAth && typeof tsAth === "object") {
    for (const [k, v] of Object.entries(tsAth)) {
      if (persistentDeletedAthleteIds.has(String(k)) && Number(v) > 0) {
        deletedAthleteTimestamps.set(String(k), Number(v));
      }
    }
  }
  const tsTests = stateObj?.deletedTimestamps?.tests;
  if (tsTests && typeof tsTests === "object") {
    for (const [k, v] of Object.entries(tsTests)) {
      if (Number(v) > 0) deletedTestTimestamps.set(String(k), Number(v));
    }
  }
}

export function loadCloudConfig() {
  if (typeof window === "undefined" || typeof localStorage === "undefined") {
    return { ...DEFAULT_CLOUD_CFG };
  }
  try {
    const raw = localStorage.getItem(CLOUD_CFG_KEY);
    if (!raw) return { ...DEFAULT_CLOUD_CFG };
    return { ...DEFAULT_CLOUD_CFG, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_CLOUD_CFG };
  }
}

export function saveCloudConfig(nextCfg) {
  cloudCfg = { ...cloudCfg, ...nextCfg };
  localStorage.setItem(CLOUD_CFG_KEY, JSON.stringify(cloudCfg));
  return cloudCfg;
}

export function getCloudState() {
  return {
    config: cloudCfg,
    status: syncStatus,
    message: syncMessage,
    telemetry: {
      ...cloudTelemetry,
      pingHistory: [...cloudTelemetry.pingHistory]
    },
    user: currentUser
      ? { email: currentUser.email, displayName: currentUser.displayName, photoURL: currentUser.photoURL }
      : null
  };
}

export function onCloudStatusChange(fn) {
  statusListeners.push(fn);
}

function emitStatus(status, message) {
  syncStatus = status;
  syncMessage = message;
  const snap = getCloudState();
  for (const fn of statusListeners) {
    try { fn(snap); } catch {}
  }
}

export function parseFirebaseConfigInput(rawText) {
  const txt = String(rawText || "").trim();
  if (!txt) return null;
  try {
    const direct = JSON.parse(txt);
    if (direct && direct.apiKey && direct.projectId) return direct;
  } catch {}
  const keys = ["apiKey", "authDomain", "projectId", "storageBucket", "messagingSenderId", "appId", "measurementId"];
  const extracted = {};
  for (const k of keys) {
    const m = txt.match(new RegExp(k + "\\s*[:=]\\s*[\"'`]([^\"'`]+)[\"'`]"));
    if (m) extracted[k] = m[1].trim();
  }
  if (extracted.apiKey && extracted.projectId) return extracted;
  return null;
}

// Fast Core Loader: loads ONLY firebase-app + firebase-firestore (skips 180KB firebase-auth & Google iframe when login is not required!)
async function loadFirebaseCoreSdk() {
  if (fbCoreModules) return fbCoreModules;
  const [appMod, fsMod] = await Promise.all([
    import(/* @vite-ignore */ "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js"),
    import(/* @vite-ignore */ "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js")
  ]);
  fbCoreModules = { ...appMod, ...fsMod };
  return fbCoreModules;
}

async function loadFirebaseFullSdkWithAuth() {
  const core = await loadFirebaseCoreSdk();
  if (!fbAuthModule) {
    fbAuthModule = await import(/* @vite-ignore */ "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js");
  }
  return { ...core, ...fbAuthModule };
}

function isEmailAllowed(email) {
  const listRaw = String(cloudCfg.allowedEmails || "").trim();
  if (!listRaw) return true;
  const allowed = listRaw
    .split(/[,;\n]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (!allowed.length) return true;
  return Boolean(email && allowed.includes(email.trim().toLowerCase()));
}

const initializedFirestoreByApp = new Map();

function getOrInitFirestore(sdk, app, { forceLongPolling = false, usePersistentCache = true } = {}) {
  if (initializedFirestoreByApp.has(app.name)) {
    return initializedFirestoreByApp.get(app.name);
  }
  let dbInstance = null;
  if (typeof sdk.initializeFirestore === "function") {
    const settings = forceLongPolling
      ? { experimentalForceLongPolling: true, useFetchStreams: false }
      : { experimentalAutoDetectLongPolling: true };

    // Enable fast IndexedDB local cache for main workspace app so cold start is near-instant!
    if (usePersistentCache && typeof sdk.persistentLocalCache === "function") {
      try {
        settings.localCache = typeof sdk.persistentMultipleTabManager === "function"
          ? sdk.persistentLocalCache({ tabManager: sdk.persistentMultipleTabManager() })
          : sdk.persistentLocalCache();
      } catch {}
    }

    try {
      dbInstance = sdk.initializeFirestore(app, settings);
    } catch {
      try {
        // Retry without persistent cache if browser is in strict private mode
        const fallbackSettings = forceLongPolling
          ? { experimentalForceLongPolling: true, useFetchStreams: false }
          : { experimentalAutoDetectLongPolling: true };
        dbInstance = sdk.initializeFirestore(app, fallbackSettings);
      } catch {
        dbInstance = sdk.getFirestore(app);
      }
    }
  } else {
    dbInstance = sdk.getFirestore(app);
  }
  initializedFirestoreByApp.set(app.name, dbInstance);
  return dbInstance;
}

function getWorkspaceId() {
  return (cloudCfg.workspaceId || "vo2-testcenter-default").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
}

function canWriteToCloud() {
  if (!cloudCfg.enabled || !fbDb || !fbCoreModules || isApplyingRemote) return false;
  if (cloudCfg.requireGoogleAuth && (!currentUser || !isEmailAllowed(currentUser.email))) return false;
  return true;
}

const rNum = (v, dec = 3) => (typeof v === "number" && Number.isFinite(v) ? +v.toFixed(dec) : null);

function getWattFromEncodedCloudRow(entry) {
  if (typeof entry === "string") {
    const p1 = entry.indexOf("|");
    if (p1 === -1) return 0;
    const p2 = entry.indexOf("|", p1 + 1);
    return Number(p2 === -1 ? entry.slice(p1 + 1) : entry.slice(p1 + 1, p2)) || 0;
  }
  if (Array.isArray(entry)) return Number(entry[1]) || 0;
  return 0;
}

// Guarantee ZERO nested arrays anywhere in any Firestore payload (`setDoc` rejects Array-inside-Array!)
function sanitizeFirestoreValue(val) {
  if (val === undefined) return null;
  if (val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) {
    return val.map((item) => {
      if (Array.isArray(item)) {
        return item.map((sub) => (sub === null || sub === undefined ? "" : String(sub))).join("|");
      }
      return sanitizeFirestoreValue(item);
    });
  }
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (v !== undefined) {
      out[k] = sanitizeFirestoreValue(v);
    }
  }
  return out;
}

function compactSrmRawForCloud(srmRaw, maxRows = 1500) {
  if (!srmRaw || typeof srmRaw !== "object") return null;
  const rowsEncoded = Array.isArray(srmRaw.rowsEncoded)
    ? srmRaw.rowsEncoded
    : (Array.isArray(srmRaw.tuples)
        ? srmRaw.tuples.map((t) => Array.isArray(t) ? `${+(Number(t[0]) || 0).toFixed(2)}|${Math.round(Number(t[1]) || 0)}|${Math.round(Number(t[2]) || 0)}|${Math.round(Number(t[3]) || 0)}|${+(Number(t[4]) || 0).toFixed(1)}` : String(t || ""))
        : null);
  if (!rowsEncoded) return null;

  const base = { ...srmRaw };
  delete base.tuples;

  if (rowsEncoded.length <= maxRows) {
    return { ...base, rowsEncoded };
  }
  const stride = Math.ceil(rowsEncoded.length / maxRows);
  const slim = [];
  for (let i = 0; i < rowsEncoded.length; i += stride) {
    const chunk = rowsEncoded.slice(i, i + stride);
    let best = chunk[0];
    let bestW = getWattFromEncodedCloudRow(best);
    for (let k = 1; k < chunk.length; k++) {
      const cw = getWattFromEncodedCloudRow(chunk[k]);
      if (cw > bestW) {
        best = chunk[k];
        bestW = cw;
      }
    }
    slim.push(best);
  }
  return { ...base, rowsEncoded: slim };
}

function compactInnocorForCloud(inn, maxRows = 1500) {
  if (!inn) return null;
  const rawSeries = Array.isArray(inn.series) ? inn.series.slice(0, maxRows) : [];
  const compactSeries = rawSeries.map((pt, idx) => {
    const row = {
      seqRow: pt.seqRow ?? idx + 1,
      sec: typeof pt.sec === "number" ? pt.sec : null,
      mmss: pt.mmss || (pt.time ? String(pt.time).slice(-5) : ""),
      time: pt.time || pt.mmss || "",
      vo2Lmin: rNum(pt.vo2Lmin, 3),
      vco2Lmin: rNum(pt.vco2Lmin, 3),
      veLmin: rNum(pt.veLmin, 1),
      rq: rNum(pt.rq, 2),
      hr: typeof pt.hr === "number" && Number.isFinite(pt.hr) ? Math.round(pt.hr) : null,
      rf: rNum(pt.rf, 1)
    };
    if (typeof pt.veVo2 === "number" && Number.isFinite(pt.veVo2)) row.veVo2 = rNum(pt.veVo2, 1);
    if (typeof pt.veVco2 === "number" && Number.isFinite(pt.veVco2)) row.veVco2 = rNum(pt.veVco2, 1);
    if (pt.load !== null && pt.load !== undefined && pt.load !== "") row.load = pt.load;
    return row;
  });

  return {
    fileName: inn.fileName || "",
    seriesLength: inn.seriesLength || rawSeries.length,
    hasHrColumn: Boolean(inn.hasHrColumn),
    meta: inn.meta || {},
    series: compactSeries
  };
}

function serializeAthleteForCloud(ath) {
  const testCount = (ath.tests || []).length;
  const maxRowsPerTest = testCount > 8 ? Math.max(450, Math.floor(9000 / testCount)) : 1500;

  return sanitizeFirestoreValue(JSON.parse(
    JSON.stringify({
      ...ath,
      updatedAt: Number(ath.updatedAt) || Date.now(),
      tests: (ath.tests || []).map((t) => ({
        ...t,
        updatedAt: Number(t.updatedAt) || 0,
        innocor: compactInnocorForCloud(t.innocor, maxRowsPerTest),
        srmRaw: compactSrmRawForCloud(t.srmRaw, maxRowsPerTest),
        srmPeakRaw: compactSrmRawForCloud(t.srmPeakRaw, maxRowsPerTest),
        maxPhase: t.maxPhase
          ? {
              ...t.maxPhase,
              innocor: compactInnocorForCloud(t.maxPhase.innocor, maxRowsPerTest),
              srmRaw: compactSrmRawForCloud(t.maxPhase.srmRaw, maxRowsPerTest)
            }
          : null
      }))
    })
  ));
}

function serializeMetaForCloud(state) {
  const lightTrashAthletes = (state.trash?.athletes || []).slice(0, 40).map((item) => ({
    trashId: item.trashId,
    deletedAt: item.deletedAt,
    athlete: item.athlete
      ? {
          ...item.athlete,
          tests: (item.athlete.tests || []).map((t) => ({
            ...t,
            innocor: compactInnocorForCloud(t.innocor, 300),
            srmRaw: compactSrmRawForCloud(t.srmRaw, 200),
            srmPeakRaw: compactSrmRawForCloud(t.srmPeakRaw, 200),
            maxPhase: t.maxPhase ? { ...t.maxPhase, innocor: compactInnocorForCloud(t.maxPhase.innocor, 200), srmRaw: compactSrmRawForCloud(t.maxPhase.srmRaw, 200) } : null
          }))
        }
      : null
  }));
  const lightTrashTests = (state.trash?.tests || []).slice(0, 60).map((item) => ({
    trashId: item.trashId,
    deletedAt: item.deletedAt,
    athleteId: item.athleteId,
    athleteName: item.athleteName,
    test: item.test
      ? {
          ...item.test,
          innocor: compactInnocorForCloud(item.test.innocor, 300),
          maxPhase: item.test.maxPhase ? { ...item.test.maxPhase, innocor: compactInnocorForCloud(item.test.maxPhase.innocor, 200) } : null
        }
      : null
  }));

  const delAthArr = Array.from(new Set((state.deletedIds?.athletes || []).map(String)));
  const delTestArr = Array.from(new Set((state.deletedIds?.tests || []).map(String)));
  const outAthTs = {};
  const stateAthTs = state.deletedTimestamps?.athletes || {};
  for (const id of delAthArr) {
    const tVal = Number(stateAthTs[id]) || deletedAthleteTimestamps.get(id) || 0;
    if (tVal > 0) outAthTs[id] = tVal;
  }
  const outTestTs = {};
  const stateTestTs = state.deletedTimestamps?.tests || {};
  for (const id of delTestArr) {
    const tVal = Number(stateTestTs[id]) || deletedTestTimestamps.get(id) || 0;
    if (tVal > 0) outTestTs[id] = tVal;
  }

  return sanitizeFirestoreValue(JSON.parse(
    JSON.stringify({
      updatedAt: Date.now(),
      deletedIds: {
        athletes: delAthArr,
        tests: delTestArr
      },
      deletedTimestamps: {
        athletes: outAthTs,
        tests: outTestTs
      },
      trash: {
        athletes: lightTrashAthletes,
        tests: lightTrashTests
      }
    })
  ));
}

function stopSnapshotOnly() {
  hasReceivedInitialServerSnapshot = false;
  hasSyncedRemoteMetaOnce = false;
  if (unsubscribeSnapshot) {
    try { unsubscribeSnapshot(); } catch {}
    unsubscribeSnapshot = null;
  }
  if (unsubscribeMetaSnapshot) {
    try { unsubscribeMetaSnapshot(); } catch {}
    unsubscribeMetaSnapshot = null;
  }
}

function stopAuthListener() {
  if (unsubscribeAuth) {
    try { unsubscribeAuth(); } catch {}
    unsubscribeAuth = null;
  }
}

export function stopCloudSync() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  pendingAthleteMap.clear();
  pendingMetaState = null;
  stopSnapshotOnly();
  stopAuthListener();
  if (!cloudCfg.enabled) {
    cloudTelemetry.pingMs = null;
    emitStatus("local", "Kun lokal lagring (Cloud slået fra)");
  }
}

// Measure true network round-trip latency (ms) directly against the Firestore server (bypasses local cache via getDocFromServer!)
export async function pingCloudNow() {
  if (!cloudCfg.enabled || !cloudCfg.firebaseConfig?.apiKey) {
    return { ok: false, pingMs: null, message: "Cloud er ikke slået til." };
  }
  if (isBrowserOffline()) {
    const msg = "Offline — gemmer lokalt og synkroniserer automatisk ved netværk";
    emitStatus("offline", msg);
    return { ok: false, pingMs: null, offline: true, message: msg };
  }
  try {
    const sdk = await loadFirebaseCoreSdk();
    if (!fbDb) {
      const existingApps = sdk.getApps ? sdk.getApps() : [];
      const modeSuffix = cloudCfg.forceLongPolling ? "_lp" : "_auto";
      const appName = `vo2lab_${cloudCfg.firebaseConfig.projectId}${modeSuffix}`;
      fbApp = existingApps.find((a) => a.name === appName) || sdk.initializeApp(cloudCfg.firebaseConfig, appName);
      fbDb = getOrInitFirestore(sdk, fbApp, { forceLongPolling: Boolean(cloudCfg.forceLongPolling), usePersistentCache: true });
    }
    const wsId = getWorkspaceId();
    const metaRef = sdk.doc(fbDb, "vo2_workspaces", wsId, "meta", "sync_state");
    const t0 = performance.now();
    if (typeof sdk.getDocFromServer === "function") {
      await sdk.getDocFromServer(metaRef);
    } else {
      await sdk.getDoc(metaRef);
    }
    const elapsed = Math.max(1, Math.round(performance.now() - t0));
    recordPingSample(elapsed);
    cloudTelemetry.lastSyncAt = Date.now();
    emitStatus("online", "Online & synkroniseret med Firebase Cloud");
    return { ok: true, pingMs: elapsed };
  } catch (err) {
    console.warn("Cloud ping fejl:", err);
    const msg = `Ping fejlede: ${err.code || err.message || "Ingen forbindelse"}`;
    emitStatus("error", msg);
    return { ok: false, pingMs: null, message: msg };
  }
}

export async function initCloudSync({ onRemoteStateMerge, onRemoteMetaMerge, getCurrentLocalState, testConnection = false }) {
  remoteDataCallback = onRemoteStateMerge;
  if (onRemoteMetaMerge) remoteMetaCallback = onRemoteMetaMerge;
  lastInitParams = { onRemoteStateMerge, onRemoteMetaMerge, getCurrentLocalState };

  if (!window.__vo2CloudNetListenersBound) {
    window.__vo2CloudNetListenersBound = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && pendingAthleteMap.size > 0 && !isBrowserOffline()) {
        flushCloudQueueNow();
      }
    });
    window.addEventListener("pagehide", () => {
      if (pendingAthleteMap.size > 0 && !isBrowserOffline()) flushCloudQueueNow();
    });
    window.addEventListener("beforeunload", () => {
      if (pendingAthleteMap.size > 0 && !isBrowserOffline()) flushCloudQueueNow();
    });
    window.addEventListener("online", async () => {
      if (!cloudCfg.enabled || !cloudCfg.firebaseConfig?.apiKey) return;
      if (fbDb) {
        if (!cloudCfg.requireGoogleAuth || currentUser) {
          emitStatus("syncing", "Netværk tilbage — henter sletninger og synkroniserer...");
          if (fbCoreModules) {
            await prefetchRemoteMetaBeforeWrites(fbCoreModules, lastInitParams?.getCurrentLocalState || null);
          }
          await flushCloudQueueNow();
          if (syncStatus !== "error") {
            emitStatus("online", "Online & synkroniseret med Firebase Cloud");
          }
        }
        return;
      }
      // App was opened offline so Firebase SDK was never loaded yet — auto-connect and sync now!
      if (lastInitParams && !reconnectInFlight) {
        reconnectInFlight = true;
        try {
          emitStatus("syncing", "Netværk tilbage — forbinder til Firebase Cloud...");
          const res = await initCloudSync({ ...lastInitParams, testConnection: false });
          if (res?.ok && canWriteToCloud()) {
            if (pendingAthleteMap.size > 0 || pendingMetaState) {
              await flushCloudQueueNow();
            } else if (lastInitParams.getCurrentLocalState) {
              await pushFullStateToCloud(lastInitParams.getCurrentLocalState());
            }
          }
        } finally {
          reconnectInFlight = false;
        }
      }
    });
    window.addEventListener("offline", () => {
      if (cloudCfg.enabled) {
        emitStatus("offline", "Offline — gemmer lokalt og synkroniserer automatisk ved netværk");
      }
    });
  }

  if (!cloudCfg.enabled || !cloudCfg.firebaseConfig?.apiKey) {
    stopCloudSync();
    return { ok: !cloudCfg.enabled, message: syncMessage };
  }

  // Graceful offline boot: skip remote Firebase SDK import until browser comes back online
  if (isBrowserOffline()) {
    const msg = "Offline — gemmer lokalt og synkroniserer automatisk når nettet er tilbage";
    emitStatus("offline", msg);
    return { ok: true, offline: true, message: msg };
  }

  const bootStartMs = performance.now();
  cloudTelemetry.transportMode = cloudCfg.forceLongPolling ? "long_polling" : "auto";

  try {
    emitStatus("syncing", "Forbinder til Firebase Cloud...");
    stopSnapshotOnly();
    stopAuthListener();

    // FAST PATH (No Google Auth required): Skip firebase-auth.js & Google auth iframe completely — connects 3-5x faster!
    if (!cloudCfg.requireGoogleAuth) {
      const sdk = await loadFirebaseCoreSdk();
      const existingApps = sdk.getApps ? sdk.getApps() : [];
      const modeSuffix = cloudCfg.forceLongPolling ? "_lp" : "_auto";
      const appName = `vo2lab_${cloudCfg.firebaseConfig.projectId}${modeSuffix}`;
      fbApp = existingApps.find((a) => a.name === appName) || sdk.initializeApp(cloudCfg.firebaseConfig, appName);
      fbDb = getOrInitFirestore(sdk, fbApp, {
        forceLongPolling: Boolean(cloudCfg.forceLongPolling),
        usePersistentCache: true
      });

      if (getCurrentLocalState) {
        syncDeletedIdsFromState(getCurrentLocalState());
      }
      await prefetchRemoteMetaBeforeWrites(sdk, getCurrentLocalState);

      const firstSnapPromise = startRealtimeListener(sdk, getCurrentLocalState, bootStartMs);

      if (testConnection && getCurrentLocalState) {
        const pushed = await pushFullStateToCloud(getCurrentLocalState());
        await pingCloudNow();
        return { ok: pushed && syncStatus !== "error", message: syncMessage };
      }

      // Wait up to 3.5s for first snapshot or return non-blocking
      await Promise.race([
        firstSnapPromise,
        new Promise((res) => setTimeout(res, 3500))
      ]);
      return { ok: syncStatus !== "error", message: syncMessage };
    }

    // AUTH PATH (Only when requireGoogleAuth === true)
    const sdk = await loadFirebaseFullSdkWithAuth();
    const existingApps = sdk.getApps ? sdk.getApps() : [];
    const modeSuffix = cloudCfg.forceLongPolling ? "_lp" : "_auto";
    const appName = `vo2lab_${cloudCfg.firebaseConfig.projectId}${modeSuffix}`;
    fbApp = existingApps.find((a) => a.name === appName) || sdk.initializeApp(cloudCfg.firebaseConfig, appName);
    fbDb = getOrInitFirestore(sdk, fbApp, {
      forceLongPolling: Boolean(cloudCfg.forceLongPolling),
      usePersistentCache: true
    });
    fbAuth = sdk.getAuth(fbApp);

    let resolveFirstAuth = null;
    const firstAuthPromise = new Promise((resolve) => {
      resolveFirstAuth = resolve;
    });

    unsubscribeAuth = sdk.onAuthStateChanged(fbAuth, async (user) => {
      currentUser = user || null;
      if (!currentUser) {
        stopSnapshotOnly();
        emitStatus("auth_required", "Cloud aktiv — log ind med Google for at synkronisere");
        if (resolveFirstAuth) {
          resolveFirstAuth({ ok: false, message: syncMessage });
          resolveFirstAuth = null;
        }
        return;
      }
      if (!isEmailAllowed(currentUser.email)) {
        stopSnapshotOnly();
        emitStatus("error", `E-mail (${currentUser.email}) står ikke på listen over tilladte e-mails`);
        if (resolveFirstAuth) {
          resolveFirstAuth({ ok: false, message: syncMessage });
          resolveFirstAuth = null;
        }
        return;
      }

      if (getCurrentLocalState) {
        syncDeletedIdsFromState(getCurrentLocalState());
      }
      await prefetchRemoteMetaBeforeWrites(sdk, getCurrentLocalState);
      await startRealtimeListener(sdk, getCurrentLocalState, bootStartMs);

      if (testConnection && getCurrentLocalState) {
        const pushed = await pushFullStateToCloud(getCurrentLocalState());
        await pingCloudNow();
        if (resolveFirstAuth) {
          resolveFirstAuth({ ok: pushed && syncStatus !== "error", message: syncMessage });
          resolveFirstAuth = null;
        }
      } else if (resolveFirstAuth) {
        resolveFirstAuth({ ok: syncStatus !== "error", message: syncMessage });
        resolveFirstAuth = null;
      }
    });

    const outcome = await Promise.race([
      firstAuthPromise,
      new Promise((resolve) => setTimeout(() => resolve({ ok: syncStatus !== "error", message: syncMessage }), 6000))
    ]);
    return outcome;
  } catch (err) {
    const rawMsg = String(err?.message || "");
    const looksLikeOffline = isBrowserOffline() || /failed to fetch|networkerror|load failed|imported module/i.test(rawMsg);
    if (looksLikeOffline) {
      const offMsg = "Offline — gemmer lokalt og synkroniserer automatisk når nettet er tilbage";
      emitStatus("offline", offMsg);
      return { ok: false, offline: true, message: offMsg };
    }
    console.error("Firebase init fejl:", err);
    const errMsg = `Firebase-fejl: ${err.code || err.message || "Tjek konfiguration"}`;
    emitStatus("error", errMsg);
    return { ok: false, message: errMsg };
  }
}

export async function signInWithGoogle() {
  if (isBrowserOffline()) {
    alert("Google-login kræver internetforbindelse. Du kan fortsætte med at bruge appen offline — dine ændringer gemmes lokalt.");
    return;
  }
  try {
    const sdk = await loadFirebaseFullSdkWithAuth();
    if (!fbAuth) {
      if (!cloudCfg.firebaseConfig?.apiKey) throw new Error("Gem først din Firebase-konfiguration.");
      const modeSuffix = cloudCfg.forceLongPolling ? "_lp" : "_auto";
      const appName = `vo2lab_${cloudCfg.firebaseConfig.projectId}${modeSuffix}`;
      const existingApps = sdk.getApps ? sdk.getApps() : [];
      fbApp = existingApps.find((a) => a.name === appName) || sdk.initializeApp(cloudCfg.firebaseConfig, appName);
      fbAuth = sdk.getAuth(fbApp);
      fbDb = getOrInitFirestore(sdk, fbApp, { forceLongPolling: Boolean(cloudCfg.forceLongPolling), usePersistentCache: true });
    }
    const provider = new sdk.GoogleAuthProvider();
    await sdk.signInWithPopup(fbAuth, provider);
  } catch (err) {
    alert("Google-login fejlede: " + (err.message || err));
  }
}

export async function signOutFromGoogle() {
  try {
    const sdk = await loadFirebaseFullSdkWithAuth();
    if (fbAuth && sdk?.signOut) {
      await sdk.signOut(fbAuth);
      currentUser = null;
      if (cloudCfg.requireGoogleAuth) {
        stopSnapshotOnly();
        emitStatus("auth_required", "Logget ud — log ind med Google for at synkronisere");
      } else {
        emitStatus("online", "Online (uden krav om login)");
      }
    }
  } catch (err) {
    console.warn("Signout fejl:", err);
  }
}

// Pull remote `meta/sync_state` FIRST before any startup/reconnect push so an older or long-offline PC
// absorbs cloud deletions before it is allowed to push its local athletes!
async function prefetchRemoteMetaBeforeWrites(sdk, getCurrentLocalState) {
  if (!fbDb || !cloudCfg.enabled || isBrowserOffline()) return;
  try {
    const wsId = getWorkspaceId();
    const metaRef = sdk.doc(fbDb, "vo2_workspaces", wsId, "meta", "sync_state");
    const snap = typeof sdk.getDocFromServer === "function"
      ? await sdk.getDocFromServer(metaRef).catch(() => sdk.getDoc(metaRef))
      : await sdk.getDoc(metaRef);
    if (snap && snap.exists()) {
      const metaData = snap.data();
      if (metaData && remoteMetaCallback) {
        isApplyingRemote = true;
        try {
          remoteMetaCallback(metaData);
        } finally {
          isApplyingRemote = false;
        }
      }
      if (getCurrentLocalState) {
        syncDeletedIdsFromState(getCurrentLocalState());
        for (const delId of persistentDeletedAthleteIds) {
          pendingAthleteMap.delete(String(delId));
        }
      }
    }
    hasSyncedRemoteMetaOnce = true;
  } catch (err) {
    console.warn("Kunne ikke forhåndslæse meta/sync_state:", err);
  }
}

// Automatically delete ghost athlete documents from Firestore if their ID is in persistentDeletedAthleteIds
async function pruneGhostAthletesFromCloud(sdk, ghostIds = []) {
  if (!fbDb || !sdk || !canWriteToCloud() || isBrowserOffline()) return 0;
  const uniqueIds = Array.from(new Set((ghostIds || []).map(String).filter((id) => id && !pruningGhostIds.has(id))));
  if (!uniqueIds.length) return 0;

  uniqueIds.forEach((id) => pruningGhostIds.add(id));
  const wsId = getWorkspaceId();
  let deletedCount = 0;

  try {
    const CHUNK = 350; // Firestore writeBatch limit is 500 ops
    for (let i = 0; i < uniqueIds.length; i += CHUNK) {
      const slice = uniqueIds.slice(i, i + CHUNK);
      if (typeof sdk.writeBatch === "function") {
        const batch = sdk.writeBatch(fbDb);
        for (const id of slice) {
          // Double-check it wasn't just unmarked/restored
          if (!persistentDeletedAthleteIds.has(id)) continue;
          batch.delete(sdk.doc(fbDb, "vo2_workspaces", wsId, "athletes", id));
          deletedCount++;
        }
        await batch.commit();
      } else {
        await Promise.all(
          slice
            .filter((id) => persistentDeletedAthleteIds.has(id))
            .map((id) => sdk.deleteDoc(sdk.doc(fbDb, "vo2_workspaces", wsId, "athletes", id)))
        );
        deletedCount += slice.length;
      }
    }
  } catch (err) {
    console.warn("Kunne ikke fjerne spøgelses-dokumenter i Firestore:", err);
  } finally {
    uniqueIds.forEach((id) => pruningGhostIds.delete(id));
  }
  return deletedCount;
}

function startRealtimeListener(sdk, getCurrentLocalState, bootStartMs = performance.now()) {
  stopSnapshotOnly();
  if (!fbDb || !cloudCfg.enabled) return Promise.resolve();

  const wsId = getWorkspaceId();
  const metaRef = sdk.doc(fbDb, "vo2_workspaces", wsId, "meta", "sync_state");
  const colRef = sdk.collection(fbDb, "vo2_workspaces", wsId, "athletes");

  let resolveFirstSnap = null;
  const firstSnapPromise = new Promise((res) => {
    resolveFirstSnap = res;
  });

  unsubscribeMetaSnapshot = sdk.onSnapshot(
    metaRef,
    (docSnap) => {
      if (!docSnap.exists()) return;
      hasSyncedRemoteMetaOnce = true;
      const metaData = docSnap.data();
      if (metaData && remoteMetaCallback) {
        isApplyingRemote = true;
        try {
          remoteMetaCallback(metaData);
        } finally {
          isApplyingRemote = false;
        }
      }
      if (getCurrentLocalState) {
        syncDeletedIdsFromState(getCurrentLocalState());
        for (const delId of persistentDeletedAthleteIds) {
          pendingAthleteMap.delete(String(delId));
        }
      }
    },
    (err) => {
      console.warn("Firestore meta-snapshot advarsel:", err);
    }
  );

  // Use includeMetadataChanges so we know when instant IndexedDB cache vs live server responds!
  unsubscribeSnapshot = sdk.onSnapshot(
    colRef,
    { includeMetadataChanges: true },
    (snapshot) => {
      const fromCache = Boolean(snapshot.metadata?.fromCache);

      if (!fromCache && !hasReceivedInitialServerSnapshot) {
        hasReceivedInitialServerSnapshot = true;
        const connectElapsed = Math.max(1, Math.round(performance.now() - bootStartMs));
        cloudTelemetry.connectDurationMs = connectElapsed;
        cloudTelemetry.lastSyncAt = Date.now();
        // Keep ping manual-only so Firestore is only pinged when clicking Test Ping
      } else if (!fromCache) {
        cloudTelemetry.lastSyncAt = Date.now();
      } else if (!hasReceivedInitialServerSnapshot) {
        cloudTelemetry.fromLocalCacheFirst = true;
      }

      // Incremental optimization: after initial full merge, only merge modified/added docs (`docChanges()`) instead of re-diffing all athletes!
      const docsToMerge = [];
      const ghostDocIdsToPurge = [];
      let ghostCountInSnapshot = 0;

      // Count & collect any ghost documents sitting in Firestore whose ID is already in persistentDeletedAthleteIds
      snapshot.forEach((docSnap) => {
        const docId = String(docSnap.id || docSnap.data()?.id || "");
        if (docId && (persistentDeletedAthleteIds.has(docId) || recentlyDeletedAthleteIds.has(docId))) {
          ghostCountInSnapshot++;
          if (!fromCache && hasSyncedRemoteMetaOnce && !docSnap.metadata?.hasPendingWrites) {
            const data = docSnap.data();
            const docUpd = Number(data?.updatedAt) || 0;
            const delAt = deletedAthleteTimestamps.get(docId) || 0;
            // Allow genuine re-import/restore from another updated client if its updatedAt is strictly newer than our deletion timestamp!
            if (delAt > 0 && docUpd > delAt + 1500) {
              unmarkAthleteDeleted(docId);
            } else {
              ghostDocIdsToPurge.push(docSnap.id);
            }
          }
        }
      });

      cloudTelemetry.remoteAthleteCount = Math.max(0, snapshot.size - ghostCountInSnapshot);

      if (ghostDocIdsToPurge.length > 0) {
        pruneGhostAthletesFromCloud(sdk, ghostDocIdsToPurge);
      }

      const changes = typeof snapshot.docChanges === "function" ? snapshot.docChanges() : null;
      const useIncremental = hasReceivedInitialServerSnapshot && changes && changes.length > 0 && changes.length < snapshot.size;

      if (useIncremental) {
        for (const ch of changes) {
          if (ch.type === "added" || ch.type === "modified") {
            if (ch.doc.metadata?.hasPendingWrites) continue;
            const data = ch.doc.data();
            const idStr = String(data?.id || ch.doc.id || "");
            const incTime = Number(data?.updatedAt) || 0;
            if (
              data &&
              idStr &&
              !isAthleteProtectedFromEcho(idStr, incTime, getCurrentLocalState) &&
              !recentlyDeletedAthleteIds.has(idStr) &&
              !persistentDeletedAthleteIds.has(idStr)
            ) {
              docsToMerge.push(data);
            }
          }
        }
      } else {
        snapshot.forEach((docSnap) => {
          if (docSnap.metadata?.hasPendingWrites) return;
          const data = docSnap.data();
          const idStr = String(data?.id || docSnap.id || "");
          const incTime = Number(data?.updatedAt) || 0;
          if (
            data &&
            idStr &&
            !isAthleteProtectedFromEcho(idStr, incTime, getCurrentLocalState) &&
            !recentlyDeletedAthleteIds.has(idStr) &&
            !persistentDeletedAthleteIds.has(idStr)
          ) {
            docsToMerge.push(data);
          }
        });
      }

      if (docsToMerge.length > 0 && remoteDataCallback) {
        isApplyingRemote = true;
        try {
          remoteDataCallback(docsToMerge);
        } finally {
          isApplyingRemote = false;
        }
      } else if (!fromCache && snapshot.size === 0 && getCurrentLocalState) {
        const localState = getCurrentLocalState();
        const nonDeletedLocal = (localState?.athletes || []).filter(
          (a) => a?.id && !persistentDeletedAthleteIds.has(String(a.id))
        );
        if (nonDeletedLocal.length > 0) {
          pushFullStateToCloud(localState);
        }
      }

      if (!navigator.onLine) {
        emitStatus("offline", "Offline — viser lokal cache og synkroniserer automatisk ved netværk");
      } else if (fromCache && !hasReceivedInitialServerSnapshot) {
        emitStatus("syncing", "Indlæst lynhurtigt fra lokal cache — verificerer med skyen...");
      } else {
        emitStatus("online", "Online & synkroniseret med Firebase Cloud");
      }

      if (resolveFirstSnap && (!fromCache || snapshot.size > 0)) {
        resolveFirstSnap();
        resolveFirstSnap = null;
      }
    },
    (err) => {
      console.error("Firestore snapshot fejl:", err);
      const code = String(err?.code || "");
      const msg = String(err?.message || "");
      if (code === "not-found" || msg.includes("404") || msg.includes("not exist")) {
        emitStatus("error", "Firestore-databasen blev ikke fundet (404) — tjek projectId og at 'Firestore Database' (default) er oprettet i Firebase Console.");
      } else {
        emitStatus("error", `Adgang afvist eller netværksfejl: ${code || msg}`);
      }
      if (resolveFirstSnap) {
        resolveFirstSnap();
        resolveFirstSnap = null;
      }
    }
  );

  return firstSnapPromise;
}

export function queueCloudSync({ athletes = [], syncMeta = false, state = null, delayMs = 380 } = {}) {
  if (!cloudCfg.enabled || isApplyingRemote) return;
  if (state) syncDeletedIdsFromState(state);

  for (const ath of athletes) {
    if (ath?.id && !persistentDeletedAthleteIds.has(String(ath.id))) {
      pendingAthleteMap.set(String(ath.id), ath);
    }
  }
  if (syncMeta && state) {
    pendingMetaState = state;
  }

  const waitMs = Math.max(80, Number(delayMs) || 380);
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushCloudQueueNow();
  }, waitMs);
}

export async function flushCloudQueueNow() {
  if (isBrowserOffline()) {
    if (cloudCfg.enabled) {
      emitStatus("offline", "Offline — ændringer gemt lokalt og synkroniseres ved netværk");
    }
    return false;
  }
  if (!canWriteToCloud()) return false;
  if (pendingAthleteMap.size === 0 && !pendingMetaState) return true;

  const athletesToPush = Array.from(pendingAthleteMap.values());
  const metaStateToPush = pendingMetaState;
  pendingAthleteMap.clear();
  pendingMetaState = null;

  const pushedIds = [];
  for (const ath of athletesToPush) {
    if (!ath?.id || persistentDeletedAthleteIds.has(String(ath.id))) continue;
    const idStr = String(ath.id);
    pushedIds.push(idStr);
    inFlightAthleteCounts.set(idStr, (inFlightAthleteCounts.get(idStr) || 0) + 1);
    recentLocalWriteUntil.set(idStr, Date.now() + 2200);
  }

  try {
    emitStatus("syncing", "Synkroniserer ændringer til skyen...");
    const wsId = getWorkspaceId();
    const sdk = fbCoreModules;
    const writes = [];
    const t0 = performance.now();

    for (const ath of athletesToPush) {
      if (!ath?.id || persistentDeletedAthleteIds.has(String(ath.id))) continue;
      const cleanAth = serializeAthleteForCloud(ath);
      const docRef = sdk.doc(fbDb, "vo2_workspaces", wsId, "athletes", String(ath.id));
      writes.push(sdk.setDoc(docRef, cleanAth));
    }

    if (metaStateToPush) {
      const metaRef = sdk.doc(fbDb, "vo2_workspaces", wsId, "meta", "sync_state");
      writes.push(sdk.setDoc(metaRef, serializeMetaForCloud(metaStateToPush)));
    }

    await Promise.all(writes);
    const doneNow = Date.now();
    for (const idStr of pushedIds) {
      recentLocalWriteUntil.set(idStr, doneNow + 1800);
    }
    recordPingSample(performance.now() - t0);
    cloudTelemetry.lastSyncAt = doneNow;
    emitStatus("online", "Online & synkroniseret med Firebase Cloud");
    return true;
  } catch (err) {
    // Re-queue any athlete that wasn't already overwritten by a newer edit so transient Wi-Fi drops never lose data!
    for (const ath of athletesToPush) {
      const idStr = String(ath?.id || "");
      if (idStr && !pendingAthleteMap.has(idStr) && !persistentDeletedAthleteIds.has(idStr)) {
        pendingAthleteMap.set(idStr, ath);
      }
    }
    if (metaStateToPush && !pendingMetaState) pendingMetaState = metaStateToPush;
    console.error("Fejl under målrettet Firestore-synk:", err);
    emitStatus("error", `Kunne ikke gemme til skyen: ${err.code || err.message}`);
    return false;
  } finally {
    for (const idStr of pushedIds) {
      const rem = (inFlightAthleteCounts.get(idStr) || 1) - 1;
      if (rem <= 0) inFlightAthleteCounts.delete(idStr);
      else inFlightAthleteCounts.set(idStr, rem);
    }
  }
}

export async function pushFullStateToCloud(state) {
  if (isBrowserOffline()) {
    if (cloudCfg.enabled) {
      emitStatus("offline", "Offline — ændringer gemt lokalt og synkroniseres ved netværk");
    }
    return false;
  }
  if (!canWriteToCloud()) return false;

  try {
    emitStatus("syncing", "Synkroniserer hele databasen til skyen...");
    const wsId = getWorkspaceId();
    const sdk = fbCoreModules;
    const t0 = performance.now();

    if (!hasSyncedRemoteMetaOnce) {
      await prefetchRemoteMetaBeforeWrites(sdk, () => state);
    }
    syncDeletedIdsFromState(state);
    const activeAthletesToPush = (state.athletes || []).filter(
      (ath) => ath?.id && !persistentDeletedAthleteIds.has(String(ath.id))
    );

    const metaRef = sdk.doc(fbDb, "vo2_workspaces", wsId, "meta", "sync_state");
    await sdk.setDoc(metaRef, serializeMetaForCloud(state));

    // Push active athletes in safe chunks of 250 so 350+ athletes never overwhelm browser connections
    const WRITE_CHUNK = 250;
    for (let i = 0; i < activeAthletesToPush.length; i += WRITE_CHUNK) {
      const slice = activeAthletesToPush.slice(i, i + WRITE_CHUNK);
      await Promise.all(
        slice.map((ath) => {
          const cleanAth = serializeAthleteForCloud(ath);
          const docRef = sdk.doc(fbDb, "vo2_workspaces", wsId, "athletes", String(ath.id));
          return sdk.setDoc(docRef, cleanAth);
        })
      );
    }
    recordPingSample(performance.now() - t0);
    cloudTelemetry.lastSyncAt = Date.now();
    cloudTelemetry.remoteAthleteCount = activeAthletesToPush.length;
    emitStatus("online", "Online & synkroniseret med Firebase Cloud");
    return true;
  } catch (err) {
    console.error("Kunne ikke gemme til Firestore:", err);
    emitStatus("error", `Kunne ikke gemme til skyen: ${err.code || err.message}`);
    return false;
  }
}

export async function deleteAthletesBatchFromCloud(athleteIds = [], stateForMeta = null, deletedAtMs = Date.now()) {
  const ids = Array.from(new Set((athleteIds || []).filter(Boolean).map(String)));
  if (!ids.length) return false;
  for (const id of ids) {
    markAthleteDeleted(id, deletedAtMs);
  }
  if (stateForMeta) {
    queueCloudSync({ syncMeta: true, state: stateForMeta, delayMs: 120 });
  }
  if (!cloudCfg.enabled || !fbDb || !fbCoreModules || isBrowserOffline()) return false;
  if (cloudCfg.requireGoogleAuth && (!currentUser || !isEmailAllowed(currentUser.email))) return false;
  try {
    const pruned = await pruneGhostAthletesFromCloud(fbCoreModules, ids);
    return pruned > 0;
  } catch (err) {
    console.warn("Kunne ikke batch-slette udøvere i skyen:", err);
    return false;
  }
}

export async function deleteAthleteFromCloud(athleteId, stateForMeta = null, deletedAtMs = Date.now()) {
  if (!athleteId) return false;
  return deleteAthletesBatchFromCloud([athleteId], stateForMeta, deletedAtMs);
}

export async function getFirestoreForLiveCapture(customConfig = null) {
  const sdk = await loadFirebaseCoreSdk();
  if (customConfig && customConfig.apiKey && customConfig.projectId) {
    const appName = `vo2ipad_${customConfig.projectId}`;
    const existingApps = sdk.getApps ? sdk.getApps() : [];
    const app = existingApps.find((a) => a.name === appName) || sdk.initializeApp(customConfig, appName);
    const db = getOrInitFirestore(sdk, app, { forceLongPolling: false, usePersistentCache: false });
    return { sdk, db, config: customConfig };
  }
  const cfg = cloudCfg?.firebaseConfig;
  if (!cfg?.apiKey || !cfg?.projectId) {
    return { sdk: null, db: null, config: null };
  }
  if (!fbApp || !fbDb) {
    const modeSuffix = cloudCfg.forceLongPolling ? "_lp" : "_auto";
    const appName = `vo2lab_${cfg.projectId}${modeSuffix}`;
    const existingApps = sdk.getApps ? sdk.getApps() : [];
    fbApp = existingApps.find((a) => a.name === appName) || sdk.initializeApp(cfg, appName);
    fbDb = getOrInitFirestore(sdk, fbApp, { forceLongPolling: Boolean(cloudCfg.forceLongPolling), usePersistentCache: true });
  }
  return { sdk, db: fbDb, config: cfg };
}

export const FIRESTORE_MAX_DOC_BYTES = 1048576; // 1 MiB Firestore document limit

// Read-only capacity check: measures serialized cloud document sizes WITHOUT modifying state or data
export function inspectCloudPayloadSizes(state, { warnRatio = 0.75, criticalRatio = 0.90 } = {}) {
  const enc = new TextEncoder();
  const byteLen = (obj) => enc.encode(JSON.stringify(obj)).length;
  const warnings = [];
  let level = "ok";
  const bump = (next) => {
    if (next === "critical" || (next === "warning" && level === "ok")) level = next;
  };

  const athleteDocs = (state?.athletes || []).map((ath) => {
    const bytes = byteLen(serializeAthleteForCloud(ath));
    const ratio = bytes / FIRESTORE_MAX_DOC_BYTES;
    const name = ath?.profile?.name || ath?.id || "Udøver";
    if (ratio >= criticalRatio) {
      bump("critical");
      warnings.push(`${name}: Cloud-dokument er på ${(bytes / 1024).toFixed(0)} KB (${(ratio * 100).toFixed(0)}% af 1 MB Firestore-loft).`);
    } else if (ratio >= warnRatio) {
      bump("warning");
      warnings.push(`${name}: Cloud-dokument nærmer sig 1 MB-loftet (${(bytes / 1024).toFixed(0)} KB · ${(ratio * 100).toFixed(0)}%).`);
    }
    return { id: ath?.id, name, bytes, ratio };
  });

  const metaBytes = state ? byteLen(serializeMetaForCloud(state)) : 0;
  const metaRatio = metaBytes / FIRESTORE_MAX_DOC_BYTES;
  if (metaRatio >= criticalRatio) {
    bump("critical");
    warnings.push(`Papirkurv/metadata fylder ${(metaBytes / 1024).toFixed(0)} KB (${(metaRatio * 100).toFixed(0)}% af 1 MB). Tøm papirkurven snart.`);
  } else if (metaRatio >= warnRatio) {
    bump("warning");
    warnings.push(`Papirkurv/metadata nærmer sig 1 MB (${(metaBytes / 1024).toFixed(0)} KB).`);
  }

  const largestAthlete = athleteDocs.reduce((best, cur) => (!best || cur.bytes > best.bytes ? cur : best), null);
  return { level, largestAthlete, metaBytes, metaRatio, athleteDocs, warnings };
}
