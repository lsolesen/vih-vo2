// js/cloud-sync.js — Firebase Firestore Cloud Sync + Optional Google Sign-In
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
let unsubscribeAuth = null;
let currentUser = null;
let syncStatus = "local"; // 'local' | 'online' | 'syncing' | 'auth_required' | 'error'
let syncMessage = "Kun lokal lagring (Cloud slået fra)";
let statusListeners = [];
let remoteDataCallback = null;
let isApplyingRemote = false;
const recentlyDeletedAthleteIds = new Set();
let persistentDeletedAthleteIds = new Set();

export function markAthleteDeleted(athleteId) {
  if (!athleteId) return;
  recentlyDeletedAthleteIds.add(String(athleteId));
  persistentDeletedAthleteIds.add(String(athleteId));
}

export function unmarkAthleteDeleted(athleteId) {
  if (!athleteId) return;
  recentlyDeletedAthleteIds.delete(String(athleteId));
  persistentDeletedAthleteIds.delete(String(athleteId));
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

// Parse either JSON or raw JS snippet copied directly from Firebase Console (`const firebaseConfig = { apiKey: "...", ... };`)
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
  if (!listRaw) return true; // If no whitelist entered, any Google login allowed by Firestore rules is ok
  const allowed = listRaw
    .split(/[,;\n]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (!allowed.length) return true;
  return Boolean(email && allowed.includes(email.trim().toLowerCase()));
}

export async function initCloudSync({ onRemoteStateMerge, getCurrentLocalState, testConnection = false }) {
  remoteDataCallback = onRemoteStateMerge;

  if (!window.__vo2CloudNetListenersBound) {
    window.__vo2CloudNetListenersBound = true;
    window.addEventListener("online", () => {
      if (cloudCfg.enabled && fbDb) {
        if (!cloudCfg.requireGoogleAuth || currentUser) {
          emitStatus("online", "Online & synkroniseret med Firebase Cloud");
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
    fbDb = sdk.getFirestore(fbApp);
    fbAuth = sdk.getAuth(fbApp);

    // Wait for initial auth state before deciding whether connection succeeded
    let resolveFirstAuth = null;
    const firstAuthPromise = new Promise((resolve) => {
      resolveFirstAuth = resolve;
    });

    stopSnapshotOnly();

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

function stopSnapshotOnly() {
  if (unsubscribeSnapshot) {
    try { unsubscribeSnapshot(); } catch {}
    unsubscribeSnapshot = null;
  }
}

export function stopCloudSync() {
  stopSnapshotOnly();
  if (!cloudCfg.enabled) {
    emitStatus("local", "Kun lokal lagring (Cloud slået fra)");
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
      fbDb = sdk.getFirestore(fbApp);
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

  const wsId = (cloudCfg.workspaceId || "vo2-testcenter-default").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
  const colRef = sdk.collection(fbDb, "vo2_workspaces", wsId, "athletes");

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
        // First time connecting an empty cloud workspace -> upload current local athletes automatically!
        const localState = getCurrentLocalState();
        if (localState?.athletes?.length) {
          pushFullStateToCloud(localState);
        }
      }

      emitStatus(navigator.onLine ? "online" : "error", navigator.onLine ? "Online & synkroniseret med Firebase Cloud" : "Offline — venter på netværk");
    },
    (err) => {
      console.error("Firestore snapshot fejl:", err);
      emitStatus("error", `Adgang afvist eller netværksfejl: ${err.code || err.message}`);
    }
  );
}

// Push all athletes (compact, up to 1500 rows per Innocor series) to Firestore
export async function pushFullStateToCloud(state) {
  if (!cloudCfg.enabled || !fbDb || !fbModules || isApplyingRemote) return false;
  if (cloudCfg.requireGoogleAuth && (!currentUser || !isEmailAllowed(currentUser.email))) return false;

  try {
    emitStatus("syncing", "Synkroniserer ændringer til skyen...");
    const wsId = (cloudCfg.workspaceId || "vo2-testcenter-default").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    const sdk = fbModules;

    syncDeletedIdsFromState(state);
    const activeAthletesToPush = (state.athletes || []).filter(
      (ath) => ath?.id && !persistentDeletedAthleteIds.has(String(ath.id))
    );
    const writes = activeAthletesToPush.map((ath) => {
      const cleanAth = JSON.parse(
        JSON.stringify({
          ...ath,
          updatedAt: Date.now(),
          tests: (ath.tests || []).map((t) => ({
            ...t,
            innocor: t.innocor
              ? {
                  fileName: t.innocor.fileName || "",
                  seriesLength: t.innocor.seriesLength || 0,
                  hasHrColumn: Boolean(t.innocor.hasHrColumn),
                  meta: t.innocor.meta || {},
                  series: Array.isArray(t.innocor.series) ? t.innocor.series.slice(0, 1500) : []
                }
              : null
          }))
        })
      );
      const docRef = sdk.doc(fbDb, "vo2_workspaces", wsId, "athletes", ath.id);
      return sdk.setDoc(docRef, cleanAth, { merge: true });
    });

    await Promise.all(writes);
    emitStatus("online", "Online & synkroniseret med Firebase Cloud");
    return true;
  } catch (err) {
    console.error("Kunne ikke gemme til Firestore:", err);
    emitStatus("error", `Kunne ikke gemme til skyen: ${err.code || err.message}`);
    return false;
  }
}

export async function deleteAthleteFromCloud(athleteId) {
  if (!athleteId) return false;
  markAthleteDeleted(athleteId);
  if (!cloudCfg.enabled || !fbDb || !fbModules) return false;
  if (cloudCfg.requireGoogleAuth && (!currentUser || !isEmailAllowed(currentUser.email))) return false;
  try {
    const wsId = (cloudCfg.workspaceId || "vo2-testcenter-default").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    await fbModules.deleteDoc(fbModules.doc(fbDb, "vo2_workspaces", wsId, "athletes", athleteId));
    return true;
  } catch (err) {
    console.warn("Kunne ikke slette udøver i skyen:", err);
    return false;
  }
}
