// js/cloud-sync.js — Bulletproof Firebase Firestore Cloud Sync (v64: Per-athlete debounced sync, cross-device Recycle Bin & deletedIds metadata, compact Innocor series, leak-free listeners)
const CLOUD_CFG_KEY = "vo2_lab_cloud_config";

const DEFAULT_CLOUD_CFG = {
  enabled: false,
  requireGoogleAuth: false,
  allowedEmails: "",
  workspaceId: "vo2-testcenter-default",
  firebaseConfigRaw: "",
  firebaseConfig: null
};

let cloudCfg = loadCloudConfig();
let fbApp = null;
let fbDb = null;
let fbAuth = null;
let fbModules = null;
let unsubscribeSnapshot = null;
let unsubscribeMetaSnapshot = null;
let unsubscribeAuth = null;
let currentUser = null;
let syncStatus = "local"; // 'local' | 'online' | 'syncing' | 'auth_required' | 'error'
let syncMessage = "Kun lokal lagring (Cloud slået fra)";
let statusListeners = [];
let remoteDataCallback = null;
let remoteMetaCallback = null;
let isApplyingRemote = false;

const recentlyDeletedAthleteIds = new Set();
let persistentDeletedAthleteIds = new Set();

// Debounced write queue so rapid typing doesn't spam Firestore or race with snapshots
const pendingAthleteMap = new Map(); // athleteId -> athlete object
let pendingMetaState = null;
let flushTimer = null;

export function markAthleteDeleted(athleteId) {
  if (!athleteId) return;
  const idStr = String(athleteId);
  recentlyDeletedAthleteIds.add(idStr);
  persistentDeletedAthleteIds.add(idStr);
  pendingAthleteMap.delete(idStr);
}

export function unmarkAthleteDeleted(athleteId) {
  if (!athleteId) return;
  const idStr = String(athleteId);
  recentlyDeletedAthleteIds.delete(idStr);
  persistentDeletedAthleteIds.delete(idStr);
}

export function syncDeletedIdsFromState(stateObj) {
  const list = stateObj?.deletedIds?.athletes;
  if (Array.isArray(list)) {
    persistentDeletedAthleteIds = new Set(list.map((x) => String(x)));
  }
}

export function loadCloudConfig() {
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
  } catch {
    // Fallback: extract key: "value" pairs from JS snippet
  }
  const keys = ["apiKey", "authDomain", "projectId", "storageBucket", "messagingSenderId", "appId", "measurementId"];
  const extracted = {};
  for (const k of keys) {
    const m = txt.match(new RegExp(k + "\\s*[:=]\\s*[\"'`]([^\"'`]+)[\"'`]"));
    if (m) extracted[k] = m[1].trim();
  }
  if (extracted.apiKey && extracted.projectId) return extracted;
  return null;
}

async function loadFirebaseSdk() {
  if (fbModules) return fbModules;
  const [appMod, fsMod, authMod] = await Promise.all([
    import(/* @vite-ignore */ "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js"),
    import(/* @vite-ignore */ "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js"),
    import(/* @vite-ignore */ "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js")
  ]);
  fbModules = { ...appMod, ...fsMod, ...authMod };
  return fbModules;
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

function getOrInitFirestore(sdk, app) {
  if (initializedFirestoreByApp.has(app.name)) {
    return initializedFirestoreByApp.get(app.name);
  }
  let dbInstance = null;
  if (typeof sdk.initializeFirestore === "function") {
    try {
      dbInstance = sdk.initializeFirestore(app, {
        experimentalForceLongPolling: true,
        useFetchStreams: false
      });
    } catch {
      dbInstance = sdk.getFirestore(app);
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
  if (!cloudCfg.enabled || !fbDb || !fbModules || isApplyingRemote) return false;
  if (cloudCfg.requireGoogleAuth && (!currentUser || !isEmailAllowed(currentUser.email))) return false;
  return true;
}

const rNum = (v, dec = 3) => (typeof v === "number" && Number.isFinite(v) ? +v.toFixed(dec) : null);

// Compact Innocor time series so even athletes with 8-12 full CPET tests stay comfortably under Firestore's 1 MiB document limit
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
  // Automatically scale series cap if an athlete has very many tests so doc never exceeds 900 KB
  const testCount = (ath.tests || []).length;
  const maxRowsPerTest = testCount > 8 ? Math.max(450, Math.floor(9000 / testCount)) : 1500;

  return JSON.parse(
    JSON.stringify({
      ...ath,
      updatedAt: Number(ath.updatedAt) || Date.now(),
      tests: (ath.tests || []).map((t) => ({
        ...t,
        updatedAt: Number(t.updatedAt) || Number(ath.updatedAt) || 0,
        innocor: compactInnocorForCloud(t.innocor, maxRowsPerTest),
        maxPhase: t.maxPhase ? { ...t.maxPhase, innocor: compactInnocorForCloud(t.maxPhase.innocor, maxRowsPerTest) } : null
      }))
    })
  );
}

function serializeMetaForCloud(state) {
  // Keep Recycle Bin (Papirkurv) + deletedIds synced across devices (strip heavy raw series inside trash meta so meta doc stays tiny)
  const lightTrashAthletes = (state.trash?.athletes || []).slice(0, 40).map((item) => ({
    trashId: item.trashId,
    deletedAt: item.deletedAt,
    athlete: item.athlete
      ? {
          ...item.athlete,
          tests: (item.athlete.tests || []).map((t) => ({
            ...t,
            innocor: compactInnocorForCloud(t.innocor, 300),
            maxPhase: t.maxPhase ? { ...t.maxPhase, innocor: compactInnocorForCloud(t.maxPhase.innocor, 200) } : null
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

  return JSON.parse(
    JSON.stringify({
      updatedAt: Date.now(),
      deletedIds: {
        athletes: Array.from(new Set((state.deletedIds?.athletes || []).map(String))),
        tests: Array.from(new Set((state.deletedIds?.tests || []).map(String)))
      },
      trash: {
        athletes: lightTrashAthletes,
        tests: lightTrashTests
      }
    })
  );
}

function stopSnapshotOnly() {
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
    emitStatus("local", "Kun lokal lagring (Cloud slået fra)");
  }
}

export async function initCloudSync({ onRemoteStateMerge, onRemoteMetaMerge, getCurrentLocalState, testConnection = false }) {
  remoteDataCallback = onRemoteStateMerge;
  if (onRemoteMetaMerge) remoteMetaCallback = onRemoteMetaMerge;

  if (!window.__vo2CloudNetListenersBound) {
    window.__vo2CloudNetListenersBound = true;
    window.addEventListener("online", () => {
      if (cloudCfg.enabled && fbDb) {
        if (!cloudCfg.requireGoogleAuth || currentUser) {
          emitStatus("online", "Online & synkroniseret med Firebase Cloud");
          flushCloudQueueNow();
        }
      }
    });
    window.addEventListener("offline", () => {
      if (cloudCfg.enabled) {
        emitStatus("error", "Ingen netværksforbindelse — gemmer lokalt indtil nettet er tilbage");
      }
    });
  }

  if (!cloudCfg.enabled || !cloudCfg.firebaseConfig?.apiKey) {
    stopCloudSync();
    return { ok: !cloudCfg.enabled, message: syncMessage };
  }

  try {
    emitStatus("syncing", "Forbinder til Firebase Cloud...");
    const sdk = await loadFirebaseSdk();

    const existingApps = sdk.getApps ? sdk.getApps() : [];
    const appName = `vo2lab_${cloudCfg.firebaseConfig.projectId}`;
    fbApp = existingApps.find((a) => a.name === appName) || sdk.initializeApp(cloudCfg.firebaseConfig, appName);
    fbDb = getOrInitFirestore(sdk, fbApp);
    fbAuth = sdk.getAuth(fbApp);

    let resolveFirstAuth = null;
    const firstAuthPromise = new Promise((resolve) => {
      resolveFirstAuth = resolve;
    });

    // Always clean up any previous listeners before registering new ones!
    stopSnapshotOnly();
    stopAuthListener();

    unsubscribeAuth = sdk.onAuthStateChanged(fbAuth, async (user) => {
      currentUser = user || null;
      if (cloudCfg.requireGoogleAuth) {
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
      }

      if (getCurrentLocalState) {
        syncDeletedIdsFromState(getCurrentLocalState());
      }
      startRealtimeListener(sdk, getCurrentLocalState);

      if (testConnection && getCurrentLocalState) {
        const pushed = await pushFullStateToCloud(getCurrentLocalState());
        if (resolveFirstAuth) {
          resolveFirstAuth({
            ok: pushed && syncStatus !== "error",
            message: syncMessage
          });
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
    console.error("Firebase init fejl:", err);
    const errMsg = `Firebase-fejl: ${err.code || err.message || "Tjek konfiguration"}`;
    emitStatus("error", errMsg);
    return { ok: false, message: errMsg };
  }
}

export async function signInWithGoogle() {
  try {
    const sdk = await loadFirebaseSdk();
    if (!fbAuth) {
      if (!cloudCfg.firebaseConfig?.apiKey) throw new Error("Gem først din Firebase-konfiguration.");
      const appName = `vo2lab_${cloudCfg.firebaseConfig.projectId}`;
      const existingApps = sdk.getApps ? sdk.getApps() : [];
      fbApp = existingApps.find((a) => a.name === appName) || sdk.initializeApp(cloudCfg.firebaseConfig, appName);
      fbAuth = sdk.getAuth(fbApp);
      fbDb = getOrInitFirestore(sdk, fbApp);
    }
    const provider = new sdk.GoogleAuthProvider();
    await sdk.signInWithPopup(fbAuth, provider);
  } catch (err) {
    alert("Google-login fejlede: " + (err.message || err));
  }
}

export async function signOutFromGoogle() {
  try {
    if (fbAuth && fbModules?.signOut) {
      await fbModules.signOut(fbAuth);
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

function startRealtimeListener(sdk, getCurrentLocalState) {
  stopSnapshotOnly();
  if (!fbDb || !cloudCfg.enabled) return;

  const wsId = getWorkspaceId();
  const metaRef = sdk.doc(fbDb, "vo2_workspaces", wsId, "meta", "sync_state");
  const colRef = sdk.collection(fbDb, "vo2_workspaces", wsId, "athletes");

  // 1. Listen to shared workspace deletedIds & Recycle Bin metadata first
  unsubscribeMetaSnapshot = sdk.onSnapshot(
    metaRef,
    (docSnap) => {
      if (!docSnap.exists()) return;
      const metaData = docSnap.data();
      if (metaData && remoteMetaCallback) {
        isApplyingRemote = true;
        try {
          remoteMetaCallback(metaData);
        } finally {
          isApplyingRemote = false;
        }
      }
    },
    (err) => {
      console.warn("Firestore meta-snapshot advarsel:", err);
    }
  );

  // 2. Listen to athletes collection
  unsubscribeSnapshot = sdk.onSnapshot(
    colRef,
    (snapshot) => {
      const remoteAthletes = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        const idStr = String(data?.id || "");
        if (data && idStr && !recentlyDeletedAthleteIds.has(idStr) && !persistentDeletedAthleteIds.has(idStr)) {
          remoteAthletes.push(data);
        }
      });

      if (remoteAthletes.length > 0 && remoteDataCallback) {
        isApplyingRemote = true;
        try {
          remoteDataCallback(remoteAthletes);
        } finally {
          isApplyingRemote = false;
        }
      } else if (remoteAthletes.length === 0 && getCurrentLocalState) {
        const localState = getCurrentLocalState();
        const nonDeletedLocal = (localState?.athletes || []).filter(
          (a) => a?.id && !persistentDeletedAthleteIds.has(String(a.id))
        );
        if (nonDeletedLocal.length > 0) {
          pushFullStateToCloud(localState);
        }
      }

      emitStatus(navigator.onLine ? "online" : "error", navigator.onLine ? "Online & synkroniseret med Firebase Cloud" : "Offline — venter på netværk");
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
    }
  );
}

// Debounced targeted sync: only pushes the modified athlete(s) and/or trash metadata after 450 ms of quiet!
export function queueCloudSync({ athletes = [], syncMeta = false, state = null } = {}) {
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

  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushCloudQueueNow();
  }, 450);
}

export async function flushCloudQueueNow() {
  if (!canWriteToCloud()) return false;
  if (pendingAthleteMap.size === 0 && !pendingMetaState) return true;

  const athletesToPush = Array.from(pendingAthleteMap.values());
  const metaStateToPush = pendingMetaState;
  pendingAthleteMap.clear();
  pendingMetaState = null;

  try {
    emitStatus("syncing", "Synkroniserer ændringer til skyen...");
    const wsId = getWorkspaceId();
    const sdk = fbModules;
    const writes = [];

    for (const ath of athletesToPush) {
      if (!ath?.id || persistentDeletedAthleteIds.has(String(ath.id))) continue;
      const cleanAth = serializeAthleteForCloud(ath);
      const docRef = sdk.doc(fbDb, "vo2_workspaces", wsId, "athletes", String(ath.id));
      writes.push(sdk.setDoc(docRef, cleanAth));
    }

    if (metaStateToPush) {
      const metaRef = sdk.doc(fbDb, "vo2_workspaces", wsId, "meta", "sync_state");
      writes.push(sdk.setDoc(metaRef, serializeMetaForCloud(metaStateToPush), { merge: true }));
    }

    await Promise.all(writes);
    emitStatus("online", "Online & synkroniseret med Firebase Cloud");
    return true;
  } catch (err) {
    console.error("Fejl under målrettet Firestore-synk:", err);
    emitStatus("error", `Kunne ikke gemme til skyen: ${err.code || err.message}`);
    return false;
  }
}

// Full workspace push (used ONLY on initial workspace setup, JSON import, or explicit "Synkronisér nu" click — preserves existing updatedAt!)
export async function pushFullStateToCloud(state) {
  if (!canWriteToCloud()) return false;

  try {
    emitStatus("syncing", "Synkroniserer hele databasen til skyen...");
    const wsId = getWorkspaceId();
    const sdk = fbModules;

    syncDeletedIdsFromState(state);
    const activeAthletesToPush = (state.athletes || []).filter(
      (ath) => ath?.id && !persistentDeletedAthleteIds.has(String(ath.id))
    );

    const writes = activeAthletesToPush.map((ath) => {
      const cleanAth = serializeAthleteForCloud(ath);
      const docRef = sdk.doc(fbDb, "vo2_workspaces", wsId, "athletes", String(ath.id));
      return sdk.setDoc(docRef, cleanAth);
    });

    const metaRef = sdk.doc(fbDb, "vo2_workspaces", wsId, "meta", "sync_state");
    writes.push(sdk.setDoc(metaRef, serializeMetaForCloud(state), { merge: true }));

    await Promise.all(writes);
    emitStatus("online", "Online & synkroniseret med Firebase Cloud");
    return true;
  } catch (err) {
    console.error("Kunne ikke gemme til Firestore:", err);
    emitStatus("error", `Kunne ikke gemme til skyen: ${err.code || err.message}`);
    return false;
  }
}

export async function deleteAthleteFromCloud(athleteId, stateForMeta = null) {
  if (!athleteId) return false;
  markAthleteDeleted(athleteId);
  if (stateForMeta) {
    queueCloudSync({ syncMeta: true, state: stateForMeta });
  }
  if (!cloudCfg.enabled || !fbDb || !fbModules) return false;
  if (cloudCfg.requireGoogleAuth && (!currentUser || !isEmailAllowed(currentUser.email))) return false;
  try {
    const wsId = getWorkspaceId();
    await fbModules.deleteDoc(fbModules.doc(fbDb, "vo2_workspaces", wsId, "athletes", String(athleteId)));
    return true;
  } catch (err) {
    console.warn("Kunne ikke slette udøver i skyen:", err);
    return false;
  }
}


export async function getFirestoreForLiveCapture(customConfig = null) {
  const sdk = await loadFirebaseSdk();
  if (customConfig && customConfig.apiKey && customConfig.projectId) {
    const appName = `vo2ipad_${customConfig.projectId}`;
    const existingApps = sdk.getApps ? sdk.getApps() : [];
    const app = existingApps.find((a) => a.name === appName) || sdk.initializeApp(customConfig, appName);
    const db = getOrInitFirestore(sdk, app);
    return { sdk, db, config: customConfig };
  }
  const cfg = cloudCfg?.firebaseConfig;
  if (!cfg?.apiKey || !cfg?.projectId) {
    return { sdk: null, db: null, config: null };
  }
  if (!fbApp || !fbDb) {
    const appName = `vo2lab_${cfg.projectId}`;
    const existingApps = sdk.getApps ? sdk.getApps() : [];
    fbApp = existingApps.find((a) => a.name === appName) || sdk.initializeApp(cfg, appName);
    fbDb = getOrInitFirestore(sdk, fbApp);
    fbAuth = sdk.getAuth(fbApp);
  }
  return { sdk, db: fbDb, config: cfg };
}
