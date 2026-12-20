import { APP_VERSION as CENTRAL_APP_VERSION } from "./version.js?v=175";
import { unpackSrmRawRows, getSrmRawCount } from "./srm-parser.js?v=175";
import { isIpadHelperMode, initIpadHelperMode, buildFirestoreLiveCaptureRuleSnippet, cleanupExpiredLiveCaptures } from "./ipad-helper.js?v=175";
import { installGlobalFocusGuard } from "./focus-guard.js?v=175";
// js/app.js — Main application controller (v19: Equipment & Tester tracking, Start-Speed Wizard, Deep Single-Test Physiology & Cross-Athlete Lab Analytics)
import { loadState, saveState, initPrimaryStorage, flushPrimaryStorageNow, getStorageStats, onCrossTabStorageUpdate, ensureLabSettings, getSeedState, resetStorageToSeed, clearStorageCompletely, createTestOption, PROTOCOLS_BY_MODALITY, parseAthleteTags, normalizeTagPath, splitTagHierarchy, formatTagDisplayLabel, normalizeSexValue, isExampleAthlete, isArchivedAthlete, areTestsSameProtocolKind, STATIC_DEFAULT_LOGO_CANDIDATES } from "./storage.js?v=175";
import { renderTestsHubPage } from "./views/tests-hub-view.js?v=175";
import { analyzeTest, calcTheoreticalMaxHr, calculateWizardProtocol, speedToPaceMmSs } from "./physiology.js?v=175";
import { renderDataPage } from "./views/data-view.js?v=175";
import { renderAnalysisPage } from "./views/analysis-view.js?v=175";
import { renderZonesPage } from "./views/zones-view.js?v=175";
import { renderOverviewReportPage, buildFeedbackSheetArticleHtml } from "./views/overview-report-view.js?v=175";
import { renderComparePage } from "./views/compare-view.js?v=175";
import { renderUsersPage } from "./views/users-view.js?v=175";
import { renderLabAnalyticsPage } from "./views/lab-analytics-view.js?v=175";
import { initCloudSync, getCloudState, saveCloudConfig, parseFirebaseConfigInput, onCloudStatusChange, pushFullStateToCloud, queueCloudSync, deleteAthleteFromCloud, deleteAthletesBatchFromCloud, unmarkAthleteDeleted, syncDeletedIdsFromState, signInWithGoogle, signOutFromGoogle, stopCloudSync, pingCloudNow, inspectCloudPayloadSizes } from "./cloud-sync.js?v=175";

const TAB_ACTIVE_SEL_KEY = "vo2_tab_active_selection_v1";

function loadTabActiveSelection() {
  try {
    const raw = sessionStorage.getItem(TAB_ACTIVE_SEL_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveTabActiveSelection(athleteId, testId) {
  try {
    sessionStorage.setItem(TAB_ACTIVE_SEL_KEY, JSON.stringify({
      athleteId: athleteId || "",
      testId: testId || ""
    }));
  } catch {}
}

let state = ensureLabSettings(loadState());
(() => {
  const tabSel = loadTabActiveSelection();
  if (tabSel?.athleteId && (state.athletes || []).some((a) => a.id === tabSel.athleteId)) {
    state.activeAthleteId = tabSel.athleteId;
    const ath = state.athletes.find((a) => a.id === tabSel.athleteId);
    if (tabSel.testId && ath?.tests?.some((t) => t.id === tabSel.testId)) {
      state.activeTestId = tabSel.testId;
    } else if (ath?.tests?.length) {
      state.activeTestId = ath.tests[0].id;
    }
  }
  // Note: Do NOT overwrite sessionStorage here — IndexedDB (initPrimaryStorage) has not loaded yet!
})();

let detectedStaticLogo = null; // { src: dataUrl, rawPath: '/assets/default-logo.svg', path: ... }
let staticLogoProbeFinished = false;

function stripEmailsFromText(str) {
  return String(str || "")
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function getEffectiveReportLogo() {
  const br = state.labSettings?.branding || {};
  if (br.customLogoDataUrl && br.customLogoDataUrl.startsWith("data:image/")) {
    return { src: br.customLogoDataUrl, fallbackUrl: detectedStaticLogo?.rawPath || "./assets/default-logo.svg", sourceLabel: "Uploadet i indstillinger" };
  }
  if (detectedStaticLogo?.src) {
    return { src: detectedStaticLogo.src, fallbackUrl: detectedStaticLogo.rawPath, sourceLabel: `Standardfil (${detectedStaticLogo.path})` };
  }
  if (!staticLogoProbeFinished) {
    // Immediate relative URL while async probe is still running (works on both root & GitHub Pages subpaths)
    return { src: "./assets/default-logo.svg", fallbackUrl: "assets/default-logo.svg", sourceLabel: "Indlæser standardfil..." };
  }
  return { src: "", fallbackUrl: "", sourceLabel: "Ingen standardfil fundet i assets/" };
}

// Normalize any SVG so it ALWAYS renders with proper intrinsic width/height and XML namespaces inside <img> & <canvas>!
function normalizeSvgForImg(rawSvgText) {
  let svg = String(rawSvgText || "").replace(/^\uFEFF/, "").trim();
  const svgStart = svg.search(/<svg[\s>]/i);
  if (svgStart === -1) return svg;
  // Strip any <!DOCTYPE svg ...> before <svg> that can block strict <img> data-URI rendering
  svg = svg.slice(svgStart);

  const openTagMatch = svg.match(/^<svg\b[^>]*>/i);
  if (!openTagMatch) return svg;
  let openTag = openTagMatch[0];

  // 1. Ensure xmlns="http://www.w3.org/2000/svg"
  if (!/\bxmlns\s*=/i.test(openTag)) {
    openTag = openTag.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  // 2. Ensure xmlns:xlink if xlink:href is used
  if (/xlink:/i.test(svg) && !/\bxmlns:xlink\s*=/i.test(openTag)) {
    openTag = openTag.replace(/^<svg\b/i, '<svg xmlns:xlink="http://www.w3.org/1999/xlink"');
  }

  // 3. Extract viewBox aspect ratio and inject explicit numeric pixel width & height if missing or %-based!
  const vbMatch = openTag.match(/\bviewBox\s*=\s*["']\s*([-+\d.eE]+)[\s,]+([-+\d.eE]+)[\s,]+([-+\d.eE]+)[\s,]+([-+\d.eE]+)\s*["']/i);
  const wMatch = openTag.match(/\bwidth\s*=\s*["']([^"']+)["']/i);
  const hMatch = openTag.match(/\bheight\s*=\s*["']([^"']+)["']/i);

  const hasPurePixelW = wMatch && /^\s*\d+(?:\.\d+)?(?:px)?\s*$/i.test(wMatch[1]) && parseFloat(wMatch[1]) > 1;
  const hasPurePixelH = hMatch && /^\s*\d+(?:\.\d+)?(?:px)?\s*$/i.test(hMatch[1]) && parseFloat(hMatch[1]) > 1;

  if (!hasPurePixelW || !hasPurePixelH) {
    let targetW = 360;
    let targetH = 120;
    if (vbMatch) {
      const vbW = parseFloat(vbMatch[3]);
      const vbH = parseFloat(vbMatch[4]);
      if (vbW > 0 && vbH > 0) {
        targetH = 120;
        targetW = Math.max(24, Math.round(120 * (vbW / vbH)));
      }
    }
    // Remove any %-based or unit-based width/height on root <svg> and set explicit pixel dimensions
    openTag = openTag
      .replace(/\s+width\s*=\s*["'][^"']*["']/i, "")
      .replace(/\s+height\s*=\s*["'][^"']*["']/i, "")
      .replace(/^<svg\b/i, `<svg width="${targetW}" height="${targetH}"`);
  }

  return openTag + svg.slice(openTagMatch[0].length);
}

function utf8SvgToDataUrl(svgText) {
  const normalized = normalizeSvgForImg(svgText);
  const bytes = new TextEncoder().encode(normalized);
  let bin = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return "data:image/svg+xml;base64," + btoa(bin);
}

// Downscale oversized raster images (PNG/JPG/WebP) to max 640x220 px while keeping vector SVGs untouched!
function downscaleImageToDataUrl(imgSourceUrl, maxW = 640, maxH = 220) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      let w = img.naturalWidth || img.width || 360;
      let h = img.naturalHeight || img.height || 130;
      const ratio = Math.min(1, maxW / w, maxH / h);
      w = Math.max(1, Math.round(w * ratio));
      h = Math.max(1, Math.round(h * ratio));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = () => reject(new Error("Kunne ikke indlæse billedet"));
    img.src = imgSourceUrl;
  });
}

async function probeStaticDefaultLogo() {
  // Scrub out legacy v28 placeholder SVG or invalid non-image string if it ever ended up in customLogoDataUrl
  if (state.labSettings?.branding) {
    const curCustom = state.labSettings.branding.customLogoDataUrl || "";
    if (
      curCustom.includes("PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzNDAgMTIwIg") ||
      (curCustom && !curCustom.startsWith("data:image/"))
    ) {
      state.labSettings.branding.customLogoDataUrl = "";
      saveTabActiveSelection(state.activeAthleteId, state.activeTestId);
  saveState(state);
    }
    if (state.labSettings.branding.showLogoOnReport === undefined) {
      state.labSettings.branding.showLogoOnReport = true;
    }
  }

  for (const candidatePath of STATIC_DEFAULT_LOGO_CANDIDATES) {
    try {
      const bustUrl = `${candidatePath}${candidatePath.includes("?") ? "&" : "?"}t=${Date.now()}`;
      const res = await fetch(bustUrl, { method: "GET", cache: "no-store" });
      if (!res.ok) continue;

      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (ct.includes("text/html")) continue;

      const blob = await res.blob();
      if (blob.size < 30) continue;

      // Read first 512 bytes as text to distinguish HTML SPA fallback vs true SVG XML vs raster PNG/JPG
      const headText = await blob.slice(0, 512).text();
      if (/<!doctype\s+html/i.test(headText) || /<html[\s>]/i.test(headText)) continue;

      const fullTextIfSvg = (candidatePath.toLowerCase().endsWith(".svg") || ct.includes("svg") || /<svg[\s>]/i.test(headText))
        ? await blob.text()
        : "";

      if (fullTextIfSvg && /<svg[\s>]/i.test(fullTextIfSvg)) {
        detectedStaticLogo = {
          src: utf8SvgToDataUrl(fullTextIfSvg),
          rawPath: candidatePath,
          path: candidatePath
        };
        break;
      }

      // Raster image (or a PNG/JPG that was saved with .svg extension!)
      const objUrl = URL.createObjectURL(blob);
      try {
        const scaled = await downscaleImageToDataUrl(objUrl, 640, 220);
        detectedStaticLogo = {
          src: scaled,
          rawPath: candidatePath,
          path: candidatePath
        };
        break;
      } catch {
        // Not a decodable raster image either, try next candidate
      } finally {
        URL.revokeObjectURL(objUrl);
      }
    } catch {
      // Try next candidate
    }
  }

  staticLogoProbeFinished = true;
  refreshBrandingSettingsPreview();
  if (activeSubTab === "overview" && !usersPageOpen && !testsHubPageOpen && !labPageOpen) {
    renderActivePanel();
  }
}

const LAST_SUBTAB_KEY = "vo2_lab_last_subtab";
let activeSubTab = (() => {
  try {
    const saved = localStorage.getItem(LAST_SUBTAB_KEY);
    return ["data", "analysis", "zones", "overview", "compare"].includes(saved) ? saved : "data";
  } catch {
    return "data";
  }
})(); // 'data' | 'analysis' | 'zones' | 'overview' | 'compare'
const LAST_PAGE_VIEW_KEY = "vo2_lab_last_page_view";
let usersPageOpen = (() => {
  try { return localStorage.getItem(LAST_PAGE_VIEW_KEY) === "users"; } catch { return false; }
})();
let testsHubPageOpen = (() => {
  try { return localStorage.getItem(LAST_PAGE_VIEW_KEY) === "tests_hub"; } catch { return false; }
})();
const initialSavedPageView = (() => {
  try { return localStorage.getItem(LAST_PAGE_VIEW_KEY) || ""; } catch { return ""; }
})();
let labPageOpen = initialSavedPageView === "lab" || initialSavedPageView === "lab_equipment";

let isRestoringPopState = false;

function buildCurrentNavSnapshot() {
  const isEq = labPageOpen && labFilters?.subTab === "equipment";
  const page = usersPageOpen ? "users" : testsHubPageOpen ? "tests_hub" : isEq ? "lab_equipment" : labPageOpen ? "lab" : "workspace";
  return {
    vo2Nav: true,
    page,
    subTab: activeSubTab || "data",
    athleteId: state.activeAthleteId || "",
    testId: state.activeTestId || "",
    usersArchive: Boolean(usersArchiveViewOpen)
  };
}

function isSameNavSnapshot(a, b) {
  if (!a || !b) return false;
  return (
    a.page === b.page &&
    a.subTab === b.subTab &&
    a.athleteId === b.athleteId &&
    a.testId === b.testId &&
    Boolean(a.usersArchive) === Boolean(b.usersArchive)
  );
}

function pushBrowserNavHistory(replace = false) {
  if (isRestoringPopState || isIpadHelperMode()) return;
  try {
    const snap = buildCurrentNavSnapshot();
    if (!replace && isSameNavSnapshot(window.history.state, snap)) return;
    if (replace) window.history.replaceState(snap, "");
    else window.history.pushState(snap, "");
  } catch {}
}

function installBrowserBackNavigation() {
  if (isIpadHelperMode()) return;
  pushBrowserNavHistory(true);

  window.addEventListener("popstate", (ev) => {
    if (isIpadHelperMode()) return;

    // Close any open modal overlay cleanly if one was open
    document.querySelectorAll(".modal-backdrop:not(.hidden)").forEach((m) => m.classList.add("hidden"));

    const snap = ev.state;
    if (!snap || !snap.vo2Nav) return;

    isRestoringPopState = true;
    try {
      if (snap.athleteId && (state.athletes || []).some((a) => a.id === snap.athleteId)) {
        state.activeAthleteId = snap.athleteId;
      }
      const ath = getActiveAthlete();
      if (snap.testId && ath?.tests?.some((t) => t.id === snap.testId)) {
        state.activeTestId = snap.testId;
      } else if (ath) {
        state.activeTestId = ath.tests?.[0]?.id || "";
      }

      usersPageOpen = snap.page === "users";
      testsHubPageOpen = snap.page === "tests_hub";
      labPageOpen = snap.page === "lab" || snap.page === "lab_equipment";
      if (snap.page === "lab_equipment") labFilters = { ...labFilters, subTab: "equipment" };
      else if (snap.page === "lab") labFilters = { ...labFilters, subTab: "cohort" };
      usersArchiveViewOpen = Boolean(snap.usersArchive);
      activeSubTab = snap.subTab || "data";

      saveLastPageView();
      persist(true);
      syncNavigationVisibility();
      renderHeaderAndTabs();

      document.querySelectorAll(".sub-nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.subtab === activeSubTab));
      document.getElementById("compareModeTabBtn")?.classList.toggle("active", activeSubTab === "compare");
      document.querySelectorAll(".sub-panel").forEach((p) => p.classList.toggle("active", p.id === `subtab-${activeSubTab}`));

      if (usersPageOpen) renderUsersViewNow();
      else if (testsHubPageOpen) renderTestsHubNow();
      else if (labPageOpen) renderLabPageNow();
      else renderActivePanel();
    } finally {
      isRestoringPopState = false;
    }
  });
}

let labFilters = {
  search: "",
  modality: "running",
  sex: "all",
  category: "all",
  groupTag: "all",
  gasAnalyzer: "all",
  lactateMeter: "all",
  tester: "all",
  includeArchived: false,
  outlierFlags: null,
  showInvalidDrawer: false,
  subTab: initialSavedPageView === "lab_equipment" ? "equipment" : "cohort"
};

function saveLastPageView() {
  try {
    if (usersPageOpen) localStorage.setItem(LAST_PAGE_VIEW_KEY, "users");
    else if (testsHubPageOpen) localStorage.setItem(LAST_PAGE_VIEW_KEY, "tests_hub");
    else if (labPageOpen) localStorage.setItem(LAST_PAGE_VIEW_KEY, labFilters?.subTab === "equipment" ? "lab_equipment" : "lab");
    else localStorage.setItem(LAST_PAGE_VIEW_KEY, "workspace");
  } catch {}
  pushBrowserNavHistory();
}
let testsHubFilters = { search: "", modality: "all", sex: "all", category: "all", groupTag: "all", gasAnalyzer: "all", lactateMeter: "all", tester: "all", includeArchived: false };
let usersArchiveViewOpen = false;
let usersSearchFilter = "";
let usersSexFilter = "all";
let usersCategoryFilter = "all";
let usersGroupFilter = "all";
let editingUserId = null;

// Wizard state inside #newTestModal (supports 3-10 km race distance + Standard Max-Ramp Protocol!)
let modalModality = "running";
let modalSelectedTplKey = "run_submax_to_max";
let wizardState = {
  raceDistKm: 5,
  raceMin: 22,
  raceSec: 0,
  knownLt2Kmh: null,
  cyclingWkg: 3.0,
  startIntensity: 10.0,
  increment: 1.0,
  stepCount: 7,
  fixedInclinePct: 1.0,
  stepDurationMin: 3,
  lactateSampleSec: 30,
  rampSpeedKmh: 13.5,
  allOutTargetWatt: 300,
  rampFlatMinutes: 2,
  rampFirstJumpPct: 2.0,
  rampInclineStep: 1.0,
  showCalcTool: false,
  telemetry: null
};

function getVisibleAthletes() {
  const showEx = state.labSettings?.showExamples !== false;
  const list = state.athletes || [];
  return showEx ? list : list.filter((a) => !isExampleAthlete(a));
}

function getActiveSelectAthletes() {
  return getVisibleAthletes().filter((a) => !isArchivedAthlete(a));
}

function ensureExamplesPresentInState() {
  ensureLabSettings(state);
  syncDeletedIdsFromState(state);
  // Only add example athletes if `showExamples` is enabled AND state has no athletes yet AND they were not explicitly deleted
  if (state.labSettings?.showExamples === false) return;
  if ((state.athletes || []).length > 0) return;

  const deletedSet = new Set((state.deletedIds?.athletes || []).map((x) => String(x)));
  const seed = getSeedState();
  let added = false;
  for (const exAth of seed.athletes || []) {
    if (deletedSet.has(String(exAth.id))) continue;
    const exists = (state.athletes || []).some(
      (a) => a.id === exAth.id || (a.profile?.name || "").trim().toLowerCase() === (exAth.profile?.name || "").trim().toLowerCase()
    );
    if (!exists) {
      state.athletes.push(exAth);
      added = true;
    }
  }
  if (added) {
    saveState(state);
  }
}

const getActiveAthlete = () => {
  const vis = getVisibleAthletes();
  const explicit = vis.find((a) => a.id === state.activeAthleteId);
  if (explicit) return explicit;
  const activeOnly = vis.filter((a) => !isArchivedAthlete(a));
  return activeOnly[0] || vis[0] || state.athletes[0];
};
const getActiveTest = () => {
  const ath = getActiveAthlete();
  if (!ath || !Array.isArray(ath.tests) || ath.tests.length === 0) return null;
  return ath.tests.find((t) => t.id === state.activeTestId) || ath.tests[0];
};

function persist(options = false) {
  // Backward-compatible signature: persist(true) === skipCloudPush, or persist({ skipCloud, typing, athleteIds, testId, syncMeta, pushAll })
  const opts = typeof options === "boolean" ? { skipCloud: options } : (options || {});
  ensureLabSettings(state);
  syncDeletedIdsFromState(state);

  const now = Date.now();
  const activeAth = getActiveAthlete();
  const activeT = getActiveTest();
  if (activeAth && activeT && state.activeTestId !== activeT.id) {
    state.activeTestId = activeT.id;
  }
  saveTabActiveSelection(state.activeAthleteId, state.activeTestId);

  const targetAthIds = Array.isArray(opts.athleteIds)
    ? opts.athleteIds
    : (opts.skipCloud || opts.pushAll || opts.noTouchActive ? [] : [activeAth?.id].filter(Boolean));

  const touchedAthletes = [];
  for (const aid of targetAthIds) {
    const ath = (state.athletes || []).find((a) => a.id === aid);
    if (ath) {
      ath.updatedAt = now;
      const tidToTouch = opts.testId !== undefined ? opts.testId : (aid === activeAth?.id ? (activeT?.id || state.activeTestId) : null);
      if (tidToTouch) {
        const tObj = (ath.tests || []).find((t) => t.id === tidToTouch);
        if (tObj) tObj.updatedAt = now;
      }
      touchedAthletes.push(ath);
    }
  }

  if (opts.pushAll) {
    for (const a of state.athletes || []) {
      if (!a.updatedAt) a.updatedAt = now;
      for (const t of a.tests || []) {
        if (!t.updatedAt) t.updatedAt = Number(a.updatedAt) || now;
      }
    }
    saveState(state, { fullSync: true });
  } else if (opts.syncMeta) {
    // Metadata, trash or athlete deletion: only write targeted athletes + prune deleted keys (no 650-test rewrite!)
    saveState(state, {
      athleteIds: touchedAthletes.map((a) => a.id),
      fullSync: Boolean(opts.fullSync),
      pruneDeleted: true
    });
  } else if (opts.skipCloud) {
    // Fast navigation / local active-selection save (e.g. persist(true)): meta-only unless athleteIds were explicitly passed
    saveState(state, {
      athleteIds: touchedAthletes.map((a) => a.id),
      fullSync: false
    });
  } else {
    saveState(state, {
      athleteIds: touchedAthletes.map((a) => a.id),
      fullSync: false
    });
  }

  if (!opts.typing) {
    refreshAutocompleteDatalists();
    updateTrashCountBadge();
    refreshLocalBackupReminderUi();
  }

  if (!opts.skipCloud) {
    if (opts.pushAll) {
      pushFullStateToCloud(state);
    } else if (touchedAthletes.length > 0 || opts.syncMeta) {
      queueCloudSync({
        athletes: touchedAthletes,
        syncMeta: Boolean(opts.syncMeta),
        state,
        // While typing inside an input, wait 1800ms after the LAST keystroke before sending to Cloud; when field is committed (blur/change), sync in 380ms!
        delayMs: opts.typing ? 1800 : 380
      });
    }
  }
}

function getActiveAssignedTags() {
  const tags = [];
  for (const ath of state.athletes || []) {
    for (const singleTag of parseAthleteTags(ath.profile)) {
      const clean = String(singleTag || "").trim();
      if (clean && !tags.includes(clean)) tags.push(clean);
    }
  }
  return tags;
}

function refreshAutocompleteDatalists() {
  const lab = state.labSettings || {};
  const fillList = (id, items) => {
    const el = document.getElementById(id);
    if (!el) return;
    const list = items || [];
    const sig = list.join("\u0001");
    if (el._lastSig === sig) return;
    el._lastSig = sig;
    el.innerHTML = list.map((v) => `<option value="${esc(v)}"></option>`).join("");
  };
  fillList("knownTestersList", lab.knownTesters);
  fillList("knownMachinesList", lab.knownGasAnalyzers);
  fillList("knownMetersList", lab.knownLactateMeters);
  const activeTags = getActiveAssignedTags().filter((s) => Boolean(s) && !s.includes("@"));
  lab.knownGroups = activeTags;
  fillList("knownGroupsList", activeTags);
}

function updateLabEquipmentFromTest(updates = {}, pinAsDefault = false) {
  if (!state.labSettings) ensureLabSettings(state);
  const lab = state.labSettings;
  if (updates.tester !== undefined) {
    const tName = updates.tester.trim();
    lab.lastTester = tName;
    if (tName && !lab.knownTesters.includes(tName)) lab.knownTesters.push(tName);
  }
  if (updates.gasAnalyzer !== undefined) {
    const ga = updates.gasAnalyzer.trim();
    if (ga && !lab.knownGasAnalyzers.includes(ga)) lab.knownGasAnalyzers.push(ga);
    if (pinAsDefault) lab.defaultGasAnalyzer = ga;
  }
  if (updates.lactateMeter !== undefined) {
    const lm = updates.lactateMeter.trim();
    if (lm && !lab.knownLactateMeters.includes(lm)) lab.knownLactateMeters.push(lm);
    if (pinAsDefault) lab.defaultLactateMeter = lm;
  }
  persist();
}

function commitActiveWorkspaceInput() {
  const el = document.activeElement;
  if (!el || el === document.body) return;
  const tag = (el.tagName || "").toUpperCase();
  if ((tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") && document.getElementById("workspaceMain")?.contains(el)) {
    try { el.blur(); } catch {}
  }
}

function selectAthleteById(athId) {
  commitActiveWorkspaceInput();
  const chosen = state.athletes.find((a) => a.id === athId);
  if (!chosen) return;
  state.activeAthleteId = chosen.id;
  state.activeTestId = chosen.tests?.[0]?.id || "";
  persist(true);
  pushBrowserNavHistory();
  syncNavigationVisibility();
  if (usersPageOpen) {
    renderUsersViewNow();
  } else if (testsHubPageOpen) {
    renderTestsHubNow();
  } else if (labPageOpen) {
    renderLabPageNow();
  } else {
    renderHeaderAndTabs();
    renderActivePanel();
  }
}

function quickCreateAthleteAndOpenModal(rawName) {
  const name = rawName.trim();
  if (!name) return;
  const id = `ath_${Date.now()}`;
  state.athletes.push({ id, profile: { name, sex: "Mand", dob: "" }, tests: [] });
  state.activeAthleteId = id;
  state.activeTestId = "";
  persist();
  setSubTab("data");
  renderHeaderAndTabs();
  openNewTestModal();
}

function getAthleteLatestActivityScore(ath) {
  let bestTestDateMs = 0;
  let bestTestUpdMs = 0;
  for (const t of ath?.tests || []) {
    const dStr = String(t?.date || "").slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
      const ms = Date.parse(`${dStr}T12:00:00Z`);
      if (ms > bestTestDateMs) bestTestDateMs = ms;
    }
    const u = Number(t?.updatedAt) || 0;
    if (u > bestTestUpdMs) bestTestUpdMs = u;
  }
  const athUpd = Number(ath?.updatedAt) || 0;
  // Prioritize actual latest test date / test activity, with athlete updatedAt as tie-breaker
  return Math.max(bestTestDateMs, bestTestUpdMs, athUpd);
}

function getAthleteLatestTestDateStr(ath) {
  let best = "";
  for (const t of ath?.tests || []) {
    const d = String(t?.date || "").slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d > best) best = d;
  }
  return best;
}

const TOPBAR_RECENT_ATHLETES_LIMIT = 20;
const TOPBAR_SEARCH_RESULTS_LIMIT = 50;

function bindAthleteDropdownDelegationOnce(menu) {
  if (!menu || menu._delegatedBound) return;
  menu._delegatedBound = true;
  menu.addEventListener("click", (e) => {
    const createBtn = e.target.closest(".athlete-dd-create");
    if (createBtn) {
      const n = createBtn.dataset.createName;
      menu.classList.add("hidden");
      if (n) quickCreateAthleteAndOpenModal(n);
      else openUserFormModal(null);
      return;
    }
    const optBtn = e.target.closest(".athlete-dd-option[data-uid]");
    if (optBtn && optBtn.dataset.uid) {
      selectAthleteById(optBtn.dataset.uid);
      menu.classList.add("hidden");
    }
  });
}

function renderAthleteDropdownMenu(filterText = "") {
  const menu = document.getElementById("athleteDropdownMenu");
  if (!menu) return;
  bindAthleteDropdownDelegationOnce(menu);

  const raw = filterText.trim();
  const q = raw.toLowerCase();
  const allActive = getActiveSelectAthletes();

  let matches;
  if (!q) {
    matches = [...allActive].sort((a, b) => {
      if (a.id === state.activeAthleteId) return -1;
      if (b.id === state.activeAthleteId) return 1;
      const diff = getAthleteLatestActivityScore(b) - getAthleteLatestActivityScore(a);
      if (diff !== 0) return diff;
      return String(a.profile?.name || "").localeCompare(String(b.profile?.name || ""), "da");
    });
  } else {
    matches = allActive
      .filter((a) => {
        const p = a.profile || {};
        return `${p.name || ""} ${p.category || ""} ${p.groupTag || ""}`.toLowerCase().includes(q);
      })
      .sort((a, b) => {
        const aStarts = String(a.profile?.name || "").toLowerCase().startsWith(q) ? 1 : 0;
        const bStarts = String(b.profile?.name || "").toLowerCase().startsWith(q) ? 1 : 0;
        if (bStarts !== aStarts) return bStarts - aStarts;
        return getAthleteLatestActivityScore(b) - getAthleteLatestActivityScore(a);
      });
  }

  const maxShow = q ? TOPBAR_SEARCH_RESULTS_LIMIT : TOPBAR_RECENT_ATHLETES_LIMIT;
  const shown = matches.slice(0, maxShow);
  const hiddenCount = Math.max(0, matches.length - shown.length);
  const exactExists = (state.athletes || []).some((a) => (a.profile?.name || "").toLowerCase() === q);

  let html = shown.map((a, idx) => {
    const isAct = a.id === state.activeAthleteId;
    const isKb = q && idx === 0;
    const latestDate = getAthleteLatestTestDateStr(a);
    const tCount = (a.tests || []).length;
    const badgeLabel = latestDate ? `${tCount} test · ${latestDate}` : `${tCount} test`;
    return `<button type="button" class="athlete-dd-option ${isAct ? "active" : ""} ${isKb ? "is-kb-focus" : ""}" data-uid="${esc(a.id)}">
      <span>${esc(stripEmailsFromText(a.profile?.name) || "Udøver")}</span>
      <span class="badge badge-neutral">${esc(badgeLabel)}</span>
    </button>`;
  }).join("");

  if (hiddenCount > 0) {
    const hintMsg = q
      ? `Viser top ${shown.length} af ${matches.length} træffere — skriv mere for at indsnævre`
      : `Viser ${shown.length} senest testede af ${matches.length} aktive — skriv for at søge i alle`;
    html += `<div class="help-text" style="padding:6px 12px;font-size:11px;border-top:1px solid #e2e8f0;background:#f8fafc;color:#475569;">${esc(hintMsg)}</div>`;
  }

  const focusCreateByDefault = Boolean(q && shown.length === 0);
  if (raw.length >= 2 && !exactExists) {
    html += `<button type="button" class="athlete-dd-option athlete-dd-create ${focusCreateByDefault ? "is-kb-focus" : ""}" data-create-name="${esc(raw)}">
      <span>+ Opret ny udøver "${esc(raw)}"</span>
    </button>`;
  } else {
    html += `<button type="button" class="athlete-dd-option athlete-dd-create ${focusCreateByDefault ? "is-kb-focus" : ""}" data-open-create-modal="1">
      <span>+ Tilføj ny udøver...</span>
    </button>`;
  }

  menu.innerHTML = html;
  menu._kbIdx = q ? 0 : -1;
}

function syncNavigationVisibility() {
  const hidePersonNav = usersPageOpen || testsHubPageOpen || labPageOpen;
  document.getElementById("usersPageSection")?.classList.toggle("hidden", !usersPageOpen);
  document.getElementById("testsHubPageSection")?.classList.toggle("hidden", !testsHubPageOpen);
  document.getElementById("labPageSection")?.classList.toggle("hidden", !labPageOpen);
  document.getElementById("workspaceMain")?.classList.toggle("hidden", hidePersonNav);
  document.getElementById("testTabBar")?.classList.toggle("hidden", hidePersonNav);
  document.getElementById("subNavBar")?.classList.toggle("hidden", hidePersonNav || !getActiveTest());
  document.getElementById("athleteSearchBox")?.classList.toggle("hidden", hidePersonNav);
  document.getElementById("editActiveAthleteBtn")?.classList.toggle("hidden", hidePersonNav);
  document.getElementById("athleteHeaderMeta")?.classList.toggle("hidden", hidePersonNav);

  const uBtn = document.getElementById("openUsersPageBtn");
  if (uBtn) {
    uBtn.classList.toggle("btn-primary", usersPageOpen);
    uBtn.classList.toggle("btn-secondary", !usersPageOpen);
  }
  const tBtn = document.getElementById("openTestsHubBtn");
  if (tBtn) {
    tBtn.classList.toggle("btn-primary", testsHubPageOpen);
    tBtn.classList.toggle("btn-secondary", !testsHubPageOpen);
  }
  const isLabCohort = Boolean(labPageOpen && labFilters?.subTab !== "equipment");
  const isLabEquip = Boolean(labPageOpen && labFilters?.subTab === "equipment");

  const lBtn = document.getElementById("openLabPageBtn");
  if (lBtn) {
    lBtn.classList.toggle("btn-primary", isLabCohort);
    lBtn.classList.toggle("btn-secondary", !isLabCohort);
  }
  const eqBtn = document.getElementById("openEquipQcPageBtn");
  if (eqBtn) {
    eqBtn.classList.toggle("btn-primary", isLabEquip);
    eqBtn.classList.toggle("btn-secondary", !isLabEquip);
  }

  // Show active page title on the left of the topbar (next to VO2) whenever a hub page is open!
  const hubTitleEl = document.getElementById("topbarHubTitleBox");
  if (hubTitleEl) {
    hubTitleEl.classList.toggle("hidden", !hidePersonNav);
    if (hidePersonNav) {
      const titleLabel = isLabEquip
        ? "🔬 Udstyrsvurdering"
        : isLabCohort
        ? "📊 Tværanalyse"
        : testsHubPageOpen
        ? "📋 Tests"
        : "👤 Udøvere";
      const createUserBtnHtml = usersPageOpen
        ? `<button type="button" id="topbarQuickNewUserBtn" class="btn btn-primary btn-xs tht-new-user-btn" title="Opret ny udøver">+ Ny udøver</button>`
        : "";
      hubTitleEl.innerHTML = `<span class="tht-name">${titleLabel}</span><span id="topbarHubCountPill" class="tht-count hidden"></span>${createUserBtnHtml}`;
      document.getElementById("topbarQuickNewUserBtn")?.addEventListener("click", () => openUserFormModal(null));
    }
  }

  // Enable sticky topbar + sticky filter docking on Tværanalyse, Udstyrsvurdering, Tests AND Udøvere pages!
  const isStickyHub = Boolean(labPageOpen || testsHubPageOpen || usersPageOpen);
  const shellEl = document.querySelector(".app-shell");
  if (shellEl) {
    shellEl.classList.toggle("is-sticky-hub-mode", isStickyHub);
    if (isStickyHub) {
      requestAnimationFrame(() => {
        const tb = document.querySelector(".topbar");
        if (tb) {
          shellEl.style.setProperty("--sticky-topbar-offset", `${Math.ceil(tb.getBoundingClientRect().height) + 10}px`);
        }
      });
    }
  }
}

const SUBNAV_TAB_LABELS = {
  data: { ico: "📊", label: "Data" },
  analysis: { ico: "📈", label: "Analyse" },
  zones: { ico: "🎯", label: "Træningszoner" },
  overview: { ico: "📄", label: "Testrapport" }
};

function ensureSubNavMenuLabels() {
  document.querySelectorAll("#subNavBar .sub-nav-btn").forEach((btn) => {
    const meta = SUBNAV_TAB_LABELS[btn.dataset.subtab];
    if (!meta) return;
    const expectedHtml = `<span class="snav-ico" aria-hidden="true">${meta.ico}</span><span>${meta.label}</span>`;
    if (btn.innerHTML.trim() !== expectedHtml) {
      btn.innerHTML = expectedHtml;
    }
  });
}

function setSubTab(subName) {
  commitActiveWorkspaceInput();
  ensureSubNavMenuLabels();
  usersPageOpen = false;
  testsHubPageOpen = false;
  labPageOpen = false;
  saveLastPageView();
  activeSubTab = subName;
  if (["data", "analysis", "zones", "overview"].includes(subName)) {
    try { localStorage.setItem(LAST_SUBTAB_KEY, subName); } catch {}
  }
  syncNavigationVisibility();

  document.querySelectorAll(".sub-nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.subtab === subName));
  document.getElementById("compareModeTabBtn")?.classList.toggle("active", subName === "compare");
  document.querySelectorAll(".sub-panel").forEach((p) => p.classList.toggle("active", p.id === `subtab-${subName}`));

  renderActivePanel();
}

function openUserFormModal(targetUserId = null) {
  editingUserId = targetUserId;
  const modal = document.getElementById("userFormModal");
  const titleEl = document.getElementById("userFormModalTitle");
  const nameInp = document.getElementById("ufNameInput");
  const sexInp = document.getElementById("ufSexInput");
  const dobInp = document.getElementById("ufDobInput");
  const catSel = document.getElementById("ufCategorySelect");
  const grpInp = document.getElementById("ufGroupTagInput");
  const emailInp = document.getElementById("ufEmailInput");
  const consentChk = document.getElementById("ufConsentCheckbox");
  const archChk = document.getElementById("ufArchivedCheckbox");
  if (!modal || !nameInp) return;

  if (catSel) {
    const cats = state.labSettings?.knownCategories || ["Højskoleelev", "Efterskoleelev", "Ekstern", "Gymnasie"];
    catSel.innerHTML = `<option value="">Ingen kategori</option>` + cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  }

  if (targetUserId) {
    const ath = state.athletes.find((a) => a.id === targetUserId);
    const p = ath?.profile || {};
    const cleanTags = parseAthleteTags(p).join(", ");
    if (titleEl) titleEl.textContent = `Ret udøver — ${p.name || ""}`;
    nameInp.value = p.name || "";
    if (sexInp) sexInp.value = p.sex || "Mand";
    if (dobInp) dobInp.value = p.dob || "";
    if (catSel) catSel.value = p.category || "";
    if (grpInp) grpInp.value = cleanTags;
    if (emailInp) emailInp.value = p.email || "";
    if (consentChk) consentChk.checked = Boolean(p.consentAccepted);
    if (archChk) archChk.checked = Boolean(p.archived);
    document.getElementById("exportSingleUserJsonBtn")?.classList.remove("hidden");
  } else {
    document.getElementById("exportSingleUserJsonBtn")?.classList.add("hidden");
    if (titleEl) titleEl.textContent = "Opret ny udøver";
    nameInp.value = "";
    if (sexInp) sexInp.value = "Mand";
    if (dobInp) dobInp.value = "";
    if (catSel) catSel.value = "";
    if (grpInp) grpInp.value = "";
    if (emailInp) emailInp.value = "";
    if (consentChk) consentChk.checked = false;
    if (archChk) archChk.checked = false;
  }

  modal.classList.remove("hidden");
  setTimeout(() => nameInp.focus(), 40);
}


let moveTestCtx = { sourceUid: null, tid: null };

function normalizeAthleteTestsAfterMove(ath) {
  if (!ath || !Array.isArray(ath.tests)) return;
  ath.tests.sort((a, b) => {
    const da = String(a?.date || "");
    const db = String(b?.date || "");
    if (da && db && da !== db) return da.localeCompare(db);
    return (Number(a?.testNumber) || 0) - (Number(b?.testNumber) || 0);
  });
  const validIds = new Set(ath.tests.map((t) => t.id));
  let prevId = null;
  ath.tests.forEach((t, idx) => {
    t.testNumber = idx + 1;
    if (t.compareWithTestId && !validIds.has(t.compareWithTestId)) {
      t.compareWithTestId = prevId;
    }
    prevId = t.id;
  });
  ath.updatedAt = Date.now();
}

function populateMoveTestExistingSelect(sourceUid, query = "") {
  const sel = document.getElementById("mtExistingSelect");
  if (!sel) return;
  const q = String(query || "").trim().toLowerCase();
  const candidates = (state.athletes || [])
    .filter((a) => a.id !== sourceUid)
    .filter((a) => {
      if (!q) return true;
      const hay = `${a.profile?.name || ""} ${a.profile?.category || ""} ${a.profile?.groupTag || ""}`.toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => {
      if (!q) {
        const diff = getAthleteLatestActivityScore(b) - getAthleteLatestActivityScore(a);
        if (diff !== 0) return diff;
      }
      return String(a.profile?.name || "").localeCompare(String(b.profile?.name || ""), "da");
    });

  const MAX_MOVE_OPTS = 60;
  const shown = candidates.slice(0, MAX_MOVE_OPTS);
  const moreCount = Math.max(0, candidates.length - shown.length);

  if (!shown.length) {
    sel.innerHTML = `<option value="">Ingen matchende udøvere</option>`;
    return;
  }

  let optsHtml = shown
    .map((a) => {
      const tags = parseAthleteTags(a.profile).join(", ");
      const meta = [a.profile?.category, tags].filter(Boolean).join(" · ");
      const label = meta ? `${a.profile?.name || "Udøver"} (${meta})` : (a.profile?.name || "Udøver");
      return `<option value="${esc(a.id)}">${esc(label)}</option>`;
    })
    .join("");

  if (moreCount > 0) {
    optsHtml += `<option value="" disabled>— +${moreCount} flere udøvere (brug søgefeltet ovenfor) —</option>`;
  }
  sel.innerHTML = optsHtml;
}

function openMoveTestModal(sourceUid, tid) {
  const sourceAth = (state.athletes || []).find((a) => a.id === sourceUid);
  const test = sourceAth?.tests?.find((t) => t.id === tid);
  if (!sourceAth || !test) return;

  moveTestCtx = { sourceUid, tid };
  const modal = document.getElementById("moveTestModal");
  if (!modal) return;

  const summary = document.getElementById("moveTestSummary");
  if (summary) {
    const tLabel = test.label || `Test #${test.testNumber || 1}`;
    summary.textContent = `Flytter "${tLabel}" (${test.date || "uden dato"}) fra ${sourceAth.profile?.name || "udøver"}.`;
  }

  const modeNew = document.getElementById("moveTestModeNew");
  const modeEx = document.getElementById("moveTestModeExisting");
  if (modeNew) modeNew.checked = true;
  if (modeEx) modeEx.checked = false;
  document.getElementById("moveTestNewWrap")?.classList.remove("hidden");
  document.getElementById("moveTestExistingWrap")?.classList.add("hidden");

  const nameIn = document.getElementById("mtNewNameInput");
  const sexIn = document.getElementById("mtNewSexInput");
  const dobIn = document.getElementById("mtNewDobInput");
  const catIn = document.getElementById("mtNewCategorySelect");
  const tagsIn = document.getElementById("mtNewTagsInput");
  const searchIn = document.getElementById("mtExistingSearchInput");

  if (nameIn) nameIn.value = `${sourceAth.profile?.name || "Udøver"} (ny)`;
  if (sexIn) sexIn.value = sourceAth.profile?.sex === "Kvinde" ? "Kvinde" : "Mand";
  if (dobIn) dobIn.value = "";
  if (catIn) catIn.value = sourceAth.profile?.category || "";
  if (tagsIn) tagsIn.value = "";
  if (searchIn) searchIn.value = "";

  populateMoveTestExistingSelect(sourceUid, "");
  modal.classList.remove("hidden");
  nameIn?.focus();
  nameIn?.select();
}

function closeMoveTestModal() {
  document.getElementById("moveTestModal")?.classList.add("hidden");
  moveTestCtx = { sourceUid: null, tid: null };
}

function bindMoveTestModalOnce() {
  if (window.__vo2MoveTestModalBound) return;
  window.__vo2MoveTestModalBound = true;

  const modal = document.getElementById("moveTestModal");
  if (!modal) return;

  const syncMode = () => {
    const isExisting = Boolean(document.getElementById("moveTestModeExisting")?.checked);
    document.getElementById("moveTestNewWrap")?.classList.toggle("hidden", isExisting);
    document.getElementById("moveTestExistingWrap")?.classList.toggle("hidden", !isExisting);
  };

  document.getElementById("moveTestModeNew")?.addEventListener("change", syncMode);
  document.getElementById("moveTestModeExisting")?.addEventListener("change", syncMode);
  document.getElementById("mtExistingSearchInput")?.addEventListener("input", (e) => {
    populateMoveTestExistingSelect(moveTestCtx.sourceUid, e.target.value);
  });
  document.getElementById("closeMoveTestModalBtn")?.addEventListener("click", closeMoveTestModal);
  document.getElementById("cancelMoveTestBtn")?.addEventListener("click", closeMoveTestModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeMoveTestModal();
  });

  document.getElementById("confirmMoveTestBtn")?.addEventListener("click", () => {
    const { sourceUid, tid } = moveTestCtx;
    const sourceAth = (state.athletes || []).find((a) => a.id === sourceUid);
    if (!sourceAth) return closeMoveTestModal();
    const tIdx = (sourceAth.tests || []).findIndex((t) => t.id === tid);
    if (tIdx < 0) return closeMoveTestModal();

    const isExisting = Boolean(document.getElementById("moveTestModeExisting")?.checked);
    let targetAth = null;

    if (isExisting) {
      const targetId = document.getElementById("mtExistingSelect")?.value || "";
      targetAth = (state.athletes || []).find((a) => a.id === targetId && a.id !== sourceUid);
      if (!targetAth) {
        showLabNotice("Vælg en modtager-udøver.", "warn");
        return;
      }
    } else {
      const newName = String(document.getElementById("mtNewNameInput")?.value || "").trim();
      if (!newName) {
        showLabNotice("Indtast et navn til den nye udøver.", "warn");
        return;
      }
      const newSex = document.getElementById("mtNewSexInput")?.value === "Kvinde" ? "Kvinde" : "Mand";
      const newDob = String(document.getElementById("mtNewDobInput")?.value || "").trim();
      const newCat = String(document.getElementById("mtNewCategorySelect")?.value || "").trim();
      const rawTags = String(document.getElementById("mtNewTagsInput")?.value || "").trim();
      const parsedTags = rawTags ? rawTags.split(",").map((s) => s.trim()).filter(Boolean) : [];
      const newId = `ath_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      targetAth = {
        id: newId,
        updatedAt: Date.now(),
        profile: {
          name: newName,
          dob: newDob,
          sex: newSex,
          email: "",
          consentAccepted: false,
          consentAcceptedAt: null,
          category: newCat,
          groupTag: parsedTags.join(", "),
          tags: parsedTags,
          archived: false
        },
        tests: []
      };
      state.athletes.push(targetAth);
    }

    const [movedTest] = sourceAth.tests.splice(tIdx, 1);
    const oldTestId = String(movedTest.id || tid || "").trim();
    const clonedTest = JSON.parse(JSON.stringify(movedTest));
    clonedTest.id = `test_mv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    clonedTest.compareWithTestId = null;
    clonedTest.updatedAt = Date.now();
    targetAth.tests.push(clonedTest);

    // Mark the old test ID as deleted so Cloud Sync / realtime merge never resurrects it on sourceAth
    ensureLabSettings(state);
    if (oldTestId && !state.deletedIds.tests.includes(oldTestId)) {
      state.deletedIds.tests.push(oldTestId);
    }

    normalizeAthleteTestsAfterMove(sourceAth);
    normalizeAthleteTestsAfterMove(targetAth);

    if (state.activeAthleteId === sourceUid && state.activeTestId === tid) {
      state.activeTestId = sourceAth.tests[0]?.id || "";
    }

    persist({ athleteIds: [sourceAth.id, targetAth.id], syncMeta: true });
    closeMoveTestModal();
    refreshAutocompleteDatalists();
    renderHeaderAndTabs();
    if (usersPageOpen) renderUsersViewNow();
  });
}


let tagMgrBound = false;

function renameOrNestTagsAcrossAthletes(renameMap) {
  if (!renameMap || renameMap.size === 0) return 0;
  const touchedIds = [];
  const now = Date.now();
  for (const ath of state.athletes || []) {
    const curTags = parseAthleteTags(ath.profile);
    if (!curTags.length) continue;
    let changed = false;
    const nextTags = [];
    for (const tg of curTags) {
      const mapped = renameMap.has(tg) ? renameMap.get(tg) : tg;
      const clean = normalizeTagPath(mapped);
      if (clean !== tg) changed = true;
      if (clean && !nextTags.includes(clean)) nextTags.push(clean);
    }
    if (changed) {
      if (!ath.profile) ath.profile = {};
      ath.profile.tags = nextTags;
      ath.profile.groupTag = nextTags.join(", ");
      ath.updatedAt = now;
      touchedIds.push(ath.id);
    }
  }
  if (touchedIds.length > 0) {
    ensureLabSettings(state);
    persist({ athleteIds: touchedIds, testId: null });
    refreshAutocompleteDatalists();
    renderHeaderAndTabs();
    if (usersPageOpen) renderUsersViewNow();
    else if (testsHubPageOpen) renderTestsHubNow();
    else if (labPageOpen) renderLabPageNow();
  }
  return touchedIds.length;
}

function renderTagManagerList() {
  const box = document.getElementById("tagManagerListBox");
  if (!box) return;
  const tagCounts = new Map();
  for (const ath of state.athletes || []) {
    for (const tg of parseAthleteTags(ath.profile)) {
      tagCounts.set(tg, (tagCounts.get(tg) || 0) + 1);
    }
  }
  const tags = Array.from(tagCounts.keys()).sort((a, b) => a.localeCompare(b, "da"));
  if (!tags.length) {
    box.innerHTML = `<p class="help-text" style="padding:12px 4px;">Ingen aktive tags fundet endnu.</p>`;
    return;
  }
  box.innerHTML = tags.map((tg, idx) => `
    <div style="display:flex;align-items:center;gap:8px;padding:6px 10px;border:1px solid #e2e8f0;border-radius:7px;background:#fff;">
      <input type="checkbox" class="tm-tag-chk" data-tag="${esc(tg)}" id="tmChk_${idx}" />
      <input type="text" class="text-input tm-rename-inp" data-orig="${esc(tg)}" value="${esc(tg)}" style="flex:1;height:30px;font-size:12.5px;" />
      <span class="help-text" style="white-space:nowrap;font-size:11px;">${tagCounts.get(tg)} udøv.</span>
      <button type="button" class="btn btn-secondary btn-xs tm-save-one-btn" data-orig="${esc(tg)}">Gem</button>
      <button type="button" class="btn btn-ghost btn-xs tm-remove-one-btn" data-orig="${esc(tg)}" style="color:#b91c1c;" title="Fjern dette tag fra alle ${tagCounts.get(tg)} tilknyttede udøvere">Fjern</button>
    </div>
  `).join("");
}

function openTagManagerModal() {
  const modal = document.getElementById("tagManagerModal");
  if (!modal) return;
  if (!tagMgrBound) {
    tagMgrBound = true;
    const closeM = () => modal.classList.add("hidden");
    document.getElementById("closeTagManagerModalBtn")?.addEventListener("click", closeM);
    document.getElementById("doneTagManagerModalBtn")?.addEventListener("click", closeM);
    modal.addEventListener("click", (e) => { if (e.target === modal) closeM(); });

    document.getElementById("tagMgrNestSelectedBtn")?.addEventListener("click", () => {
      const parentRaw = String(document.getElementById("tagMgrParentInput")?.value || "").trim();
      const parentClean = normalizeTagPath(parentRaw);
      if (!parentClean) {
        showLabNotice("Skriv navnet på overgruppen først (f.eks. VIES Atletik).", "warn");
        return;
      }
      const checked = Array.from(modal.querySelectorAll(".tm-tag-chk:checked")).map((el) => el.dataset.tag).filter(Boolean);
      if (!checked.length) {
        showLabNotice("Markér mindst ét tag i listen nedenfor.", "warn");
        return;
      }
      const renameMap = new Map();
      for (const orig of checked) {
        if (orig.toLowerCase() === parentClean.toLowerCase()) continue; // Aldrig nest overgruppen ind under sig selv!
        const parts = splitTagHierarchy(orig);
        const leaf = parts.length ? parts[parts.length - 1] : orig;
        if (leaf.toLowerCase() === parentClean.toLowerCase()) continue;
        const target = orig.toLowerCase().startsWith(parentClean.toLowerCase() + "/") ? orig : `${parentClean}/${leaf}`;
        if (target !== orig) renameMap.set(orig, target);
      }
      const n = renameOrNestTagsAcrossAthletes(renameMap);
      renderTagManagerList();
      showLabNotice(n > 0 ? `Opdaterede tags på ${n} udøver(e) under "${parentClean}".` : "Ingen ændringer nødvendige (overgruppen springes automatisk over).", "info");
    });

    const listBox = document.getElementById("tagManagerListBox");
    listBox?.addEventListener("click", (e) => {
      const rmBtn = e.target.closest(".tm-remove-one-btn");
      if (rmBtn) {
        const orig = rmBtn.dataset.orig;
        if (!orig) return;
        if (!confirm(`Fjern tagget "${orig}" fra alle udøvere, der har det? (Udøverne og deres tests slettes ikke).`)) return;
        const n = renameOrNestTagsAcrossAthletes(new Map([[orig, ""]]));
        renderTagManagerList();
        showLabNotice(`Fjernede "${orig}" fra ${n} udøver(e).`, "info");
        return;
      }
      const btn = e.target.closest(".tm-save-one-btn");
      if (!btn) return;
      const row = btn.closest("div");
      const inp = row?.querySelector(".tm-rename-inp");
      const orig = btn.dataset.orig;
      const nextVal = normalizeTagPath(String(inp?.value || "").trim());
      if (!orig) return;
      if (!nextVal) {
        showLabNotice('Brug "Fjern"-knappen til højre, hvis du vil slette tagget helt.', "warn");
        if (inp) inp.value = orig;
        return;
      }
      if (nextVal === orig) return;
      const n = renameOrNestTagsAcrossAthletes(new Map([[orig, nextVal]]));
      renderTagManagerList();
      showLabNotice(`Omdøbte "${orig}" → "${nextVal}" på ${n} udøver(e).`, "info");
    });

    listBox?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.classList?.contains("tm-rename-inp")) {
        e.preventDefault();
        e.target.closest("div")?.querySelector(".tm-save-one-btn")?.click();
      }
    });
  }
  const pInp = document.getElementById("tagMgrParentInput");
  if (pInp) pInp.value = "";
  renderTagManagerList();
  modal.classList.remove("hidden");
}


const LS_LAST_LOCAL_BACKUP_KEY = "vo2_last_local_backup_v1";

function countTotalActiveTestsInState() {
  let cnt = 0;
  for (const a of state.athletes || []) {
    if (!isExampleAthlete(a)) cnt += (a.tests || []).length;
  }
  return cnt;
}

function recordLocalBackupCompleted() {
  try {
    localStorage.setItem(LS_LAST_LOCAL_BACKUP_KEY, JSON.stringify({
      exportedAtMs: Date.now(),
      testCount: countTotalActiveTestsInState()
    }));
  } catch {}
  refreshLocalBackupReminderUi();
}

function refreshLocalBackupReminderUi() {
  const box = document.getElementById("localBackupReminderBox");
  const topBtn = document.getElementById("openCloudModalBtn");
  const curTests = countTotalActiveTestsInState();
  let info = null;
  try {
    info = JSON.parse(localStorage.getItem(LS_LAST_LOCAL_BACKUP_KEY) || "null");
  } catch {}

  if (!info || !Number(info.exportedAtMs)) {
    const needsFirst = curTests >= 15;
    topBtn?.classList.toggle("has-backup-reminder", needsFirst);
    if (box) {
      if (curTests > 0) {
        box.className = `lac-baseline-notice ${needsFirst ? "warn" : "ok"} mb-12`;
        box.innerHTML = needsFirst
          ? `<strong>💾 Påmindelse om lokal backup:</strong> Der ligger <strong>${curTests} tests</strong> i databasen, og der er endnu ikke downloadet en lokal JSON-backup på denne computer.`
          : `<strong>💾 Lokal backup-status:</strong> Der ligger ${curTests} tests lokalt. Download gerne en JSON-backup med jævne mellemrum.`;
        box.classList.remove("hidden");
      } else {
        box.classList.add("hidden");
      }
    }
    return;
  }

  const daysAgo = Math.max(0, Math.floor((Date.now() - Number(info.exportedAtMs)) / 86400000));
  const newTestsSince = Math.max(0, curTests - (Number(info.testCount) || 0));
  const due = daysAgo >= 14 || newTestsSince >= 15;
  topBtn?.classList.toggle("has-backup-reminder", due);

  if (box) {
    const dateStr = new Date(Number(info.exportedAtMs)).toISOString().slice(0, 10);
    box.className = `lac-baseline-notice ${due ? "warn" : "ok"} mb-12`;
    box.innerHTML = due
      ? `<strong>💾 Påmindelse om lokal JSON-backup:</strong> Sidste lokale backup på denne enhed var <strong>${dateStr}</strong> (${daysAgo} dage siden${newTestsSince > 0 ? `, +${newTestsSince} nye tests siden da` : ""}). Klik <em>Download JSON</em> nedenfor for en frisk sikkerhedskopi.`
      : `<strong>✓ Lokal JSON-backup opdateret:</strong> Sidst downloadet <strong>${dateStr}</strong>${newTestsSince > 0 ? ` (+${newTestsSince} nye tests siden da)` : ""}.`;
    box.classList.remove("hidden");
  }
}

function refreshCloudDefaultWsWarning() {
  const warnBox = document.getElementById("cloudDefaultWsWarningBox");
  if (!warnBox) return;
  const enabled = Boolean(document.getElementById("cloudEnableToggle")?.checked);
  const reqAuth = Boolean(document.getElementById("cloudRequireAuthToggle")?.checked);
  const wsId = String(document.getElementById("cloudWorkspaceInput")?.value || "vo2-testcenter-default").trim();
  const showWarn = enabled && !reqAuth && (!wsId || wsId === "vo2-testcenter-default");
  warnBox.classList.toggle("hidden", !showWarn);
}

function mergeTwoAthletesById(id1, id2) {
  const a1 = (state.athletes || []).find((a) => a.id === id1);
  const a2 = (state.athletes || []).find((a) => a.id === id2);
  if (!a1 || !a2 || a1.id === a2.id) return false;

  // Choose the athlete with more tests / DOB filled as default primary
  const scoreAth = (a) => ((a.tests || []).length * 10) + (a.profile?.dob ? 5 : 0) + (a.profile?.category ? 2 : 0);
  const [primary, secondary] = scoreAth(a2) > scoreAth(a1) ? [a2, a1] : [a1, a2];
  const p1 = primary.profile || {};
  const p2 = secondary.profile || {};

  const msg =
    `Vil du flette disse 2 udøvere sammen?\n\n` +
    `Hovedprofil (bevares): ${p1.name || "Udøver"} (${(primary.tests || []).length} tests)\n` +
    `Flettes ind & lægges i papirkurv: ${p2.name || "Udøver"} (${(secondary.tests || []).length} tests)\n\n` +
    `Alle ${(primary.tests || []).length + (secondary.tests || []).length} tests og samtlige rådata bevares 100% urørt på "${p1.name || "Udøver"}".`;
  if (!confirm(msg)) return false;

  const mergedTags = Array.from(new Set([...parseAthleteTags(p1), ...parseAthleteTags(p2)]));
  primary.profile = {
    ...p2,
    ...p1,
    name: p1.name || p2.name || "Udøver",
    dob: p1.dob || p2.dob || "",
    sex: p1.sex || p2.sex || "Mand",
    category: p1.category || p2.category || "",
    email: p1.email || p2.email || "",
    consentAccepted: Boolean(p1.consentAccepted || p2.consentAccepted),
    consentAcceptedAt: p1.consentAcceptedAt || p2.consentAcceptedAt || null,
    archived: Boolean(p1.archived && p2.archived),
    tags: mergedTags,
    groupTag: mergedTags.join(", ")
  };

  if (!Array.isArray(primary.tests)) primary.tests = [];
  const existingTestIds = new Set(primary.tests.map((t) => String(t.id)));
  const nowMs = Date.now();
  for (const st of secondary.tests || []) {
    const cloned = JSON.parse(JSON.stringify(st));
    if (!cloned.id || existingTestIds.has(String(cloned.id))) {
      cloned.id = `test_mrg_${nowMs}_${Math.random().toString(36).slice(2, 6)}`;
    }
    cloned.updatedAt = nowMs;
    existingTestIds.add(String(cloned.id));
    primary.tests.push(cloned);
  }
  normalizeAthleteTestsAfterMove(primary);

  // Move secondary athlete cleanly into local trash + mark deleted in Cloud
  ensureLabSettings(state);
  if (!state.deletedIds.athletes.includes(secondary.id)) {
    state.deletedIds.athletes.push(secondary.id);
  }
  state.deletedTimestamps.athletes[String(secondary.id)] = nowMs;
  state.trash.athletes.unshift({
    trashId: `tr_a_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
    deletedAt: new Date(nowMs).toISOString(),
    athlete: JSON.parse(JSON.stringify(secondary))
  });
  state.athletes = (state.athletes || []).filter((a) => a.id !== secondary.id);
  if (state.activeAthleteId === secondary.id) {
    state.activeAthleteId = primary.id;
    state.activeTestId = primary.tests[0]?.id || "";
  }

  deleteAthleteFromCloud(secondary.id, state, nowMs);
  persist({ athleteIds: [primary.id], testId: null, syncMeta: true });
  refreshAutocompleteDatalists();
  renderHeaderAndTabs();
  if (usersPageOpen) renderUsersViewNow();
  showLabNotice(`Flettede "${p2.name || "udøver"}" ind i "${primary.profile.name}" (${primary.tests.length} tests samlet).`, "info");
  return true;
}

function batchPrintCohortReports(records = []) {
  if (!records.length) return;
  let printBox = document.getElementById("batchPrintContainer");
  if (!printBox) {
    printBox = document.createElement("div");
    printBox.id = "batchPrintContainer";
    document.body.appendChild(printBox);
  }
  const effLogo = getEffectiveReportLogo();
  const showLogo = state.labSettings?.branding?.showLogoOnReport !== false;

  const pagesHtml = [];
  for (const r of records) {
    const ath = (state.athletes || []).find((a) => a.id === r.athleteId);
    if (!ath || !r.test) continue;
    const { articleHtml } = buildFeedbackSheetArticleHtml({
      athlete: ath,
      test: r.test,
      logoSrc: effLogo.src,
      logoFallbackUrl: effLogo.fallbackUrl,
      showLogo,
      articleId: ""
    });
    pagesHtml.push(`<div class="batch-print-page">${articleHtml}</div>`);
  }
  if (!pagesHtml.length) return;

  printBox.innerHTML = pagesHtml.join("");
  document.body.classList.add("is-batch-printing");

  const cleanup = () => {
    document.body.classList.remove("is-batch-printing");
    if (printBox) printBox.innerHTML = "";
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  setTimeout(() => {
    window.print();
  }, 60);
}

function renderUsersViewNow(caretPos = null) {
  bindMoveTestModalOnce();
  renderUsersPage({
    state: { ...state, athletes: getVisibleAthletes() },
    activeAthlete: getActiveAthlete(),
    showExamples: state.labSettings?.showExamples !== false,
    viewArchive: usersArchiveViewOpen,
    searchQuery: usersSearchFilter,
    sexFilter: usersSexFilter,
    categoryFilter: usersCategoryFilter,
    groupFilter: usersGroupFilter,
    onToggleArchiveView: (showArch) => {
      usersArchiveViewOpen = Boolean(showArch);
      pushBrowserNavHistory();
      renderUsersViewNow();
    },
    onSearchChange: (q, pos) => {
      usersSearchFilter = q;
      renderUsersViewNow(pos);
    },
    onFilterBarChange: ({ sex, category, group }) => {
      if (sex !== undefined) usersSexFilter = sex;
      if (category !== undefined) usersCategoryFilter = category;
      if (group !== undefined) usersGroupFilter = group;
      renderUsersViewNow();
    },
    onToggleShowExamples: (checked) => {
      ensureLabSettings(state);
      state.labSettings.showExamples = Boolean(checked);
      persist();
      const actSel = getActiveSelectAthletes();
      if (actSel.length && !getVisibleAthletes().some((a) => a.id === state.activeAthleteId)) {
        state.activeAthleteId = actSel[0].id;
        state.activeTestId = actSel[0].tests?.[0]?.id || "";
        persist();
      }
      renderHeaderAndTabs();
      renderUsersViewNow();
    },
    onInlineProfileUpdate: (uid, partialProfile) => {
      const target = state.athletes.find((a) => a.id === uid);
      if (!target) return;
      if (partialProfile.groupTag !== undefined) {
        const cleanArr = parseAthleteTags(partialProfile.groupTag);
        partialProfile.groupTag = cleanArr.join(", ");
        partialProfile.tags = cleanArr;
      }
      target.profile = { ...(target.profile || {}), ...partialProfile };
      ensureLabSettings(state);
      // If active group filter was referencing a tag that no longer exists anywhere, reset filter to "all"
      if (usersGroupFilter !== "all" && !(state.labSettings.knownGroups || []).some((g) => g === usersGroupFilter || String(g).startsWith(usersGroupFilter + "/"))) {
        usersGroupFilter = "all";
      }
      persist({ athleteIds: [target.id], testId: null });
      refreshAutocompleteDatalists();
      renderHeaderAndTabs();
      renderUsersViewNow();
    },
    onToggleArchiveAthlete: (uid) => {
      const target = state.athletes.find((a) => a.id === uid);
      if (!target) return;
      if (!target.profile) target.profile = {};
      const nextArchived = !target.profile.archived;
      target.profile.archived = nextArchived;
      // If we just archived the currently selected topbar athlete, switch activeAthleteId to the first non-archived athlete so topbar stays clean!
      if (nextArchived && state.activeAthleteId === uid) {
        const nextActive = getActiveSelectAthletes()[0];
        if (nextActive) {
          state.activeAthleteId = nextActive.id;
          state.activeTestId = nextActive.tests?.[0]?.id || "";
        }
      }
      persist({ athleteIds: [target.id], testId: null });
      renderHeaderAndTabs();
      renderUsersViewNow();
    },
    onOpenMoveTestModal: (uid, tid) => openMoveTestModal(uid, tid),
    onJumpToAthleteTest: (uid, tid = null, openCreateModal = false) => {
      const chosen = state.athletes.find((a) => a.id === uid);
      if (!chosen) return;
      state.activeAthleteId = chosen.id;
      state.activeTestId = tid || chosen.tests?.[0]?.id || "";
      usersPageOpen = false;
      testsHubPageOpen = false;
      labPageOpen = false;
      persist(true);
      setSubTab("data");
      renderHeaderAndTabs();
      if (openCreateModal) openNewTestModal();
    },
    onSelectUser: (uid) => {
      selectAthleteById(uid);
      toggleUsersPage(false);
    },
    onOpenCreateModal: () => openUserFormModal(null),
    onOpenEditModal: (uid) => openUserFormModal(uid),
    onDeleteUser: (uid) => {
      ensureLabSettings(state);
      const delNowMs = Date.now();
      const targetAth = (state.athletes || []).find((a) => a.id === uid);
      if (targetAth) {
        if (!state.deletedIds.athletes.includes(targetAth.id)) state.deletedIds.athletes.push(targetAth.id);
        state.deletedTimestamps.athletes[String(targetAth.id)] = delNowMs;
        state.trash.athletes.unshift({
          trashId: `tr_a_${delNowMs}_${Math.random().toString(36).slice(2, 6)}`,
          deletedAt: new Date(delNowMs).toISOString(),
          athlete: JSON.parse(JSON.stringify(targetAth))
        });
      }
      const remaining = (state.athletes || []).filter((a) => a.id !== uid);
      let createdFreshId = null;
      if (remaining.length > 0) {
        state.athletes = remaining;
        if (state.activeAthleteId === uid) {
          const actList = getActiveSelectAthletes();
          const nextAth = actList[0] || getVisibleAthletes()[0] || remaining[0];
          state.activeAthleteId = nextAth.id;
          state.activeTestId = nextAth.tests?.[0]?.id || "";
        }
      } else {
        const freshId = `ath_${Date.now()}`;
        createdFreshId = freshId;
        const freshTest = createTestOption("running", "run_submax_to_max", 1, { weightKg: null, heightCm: null }, null, state.labSettings);
        state.athletes = [{ id: freshId, updatedAt: Date.now(), profile: { name: "Ny udøver", dob: "", sex: "Mand", category: "", groupTag: "" }, tests: [freshTest] }];
        state.activeAthleteId = freshId;
        state.activeTestId = freshTest.id;
      }
      deleteAthleteFromCloud(uid, state, delNowMs);
      persist({ athleteIds: createdFreshId ? [createdFreshId] : [], syncMeta: true });
      refreshAutocompleteDatalists();
      renderHeaderAndTabs();
      renderUsersViewNow();
    },
    onBulkDeleteUsers: (uids = []) => {
      const idList = Array.from(new Set((uids || []).filter(Boolean)));
      if (!idList.length) return;
      const idSet = new Set(idList);
      ensureLabSettings(state);
      const delNowMs = Date.now();
      const nowIso = new Date(delNowMs).toISOString();
      idList.forEach((uid) => {
        const targetAth = (state.athletes || []).find((a) => a.id === uid);
        if (targetAth) {
          if (!state.deletedIds.athletes.includes(targetAth.id)) state.deletedIds.athletes.push(targetAth.id);
          state.deletedTimestamps.athletes[String(targetAth.id)] = delNowMs;
          state.trash.athletes.unshift({
            trashId: `tr_a_${delNowMs}_${Math.random().toString(36).slice(2, 6)}`,
            deletedAt: nowIso,
            athlete: JSON.parse(JSON.stringify(targetAth))
          });
        }
      });
      const remaining = (state.athletes || []).filter((a) => !idSet.has(a.id));
      let createdFreshId = null;
      if (remaining.length > 0) {
        state.athletes = remaining;
        if (idSet.has(state.activeAthleteId)) {
          const actList = getActiveSelectAthletes();
          const nextAth = actList[0] || getVisibleAthletes()[0] || remaining[0];
          state.activeAthleteId = nextAth.id;
          state.activeTestId = nextAth.tests?.[0]?.id || "";
        }
      } else {
        const freshId = `ath_${Date.now()}`;
        createdFreshId = freshId;
        const freshTest = createTestOption("running", "run_submax_to_max", 1, { weightKg: null, heightCm: null }, null, state.labSettings);
        state.athletes = [{ id: freshId, updatedAt: Date.now(), profile: { name: "Ny udøver", dob: "", sex: "Mand", category: "", groupTag: "" }, tests: [freshTest] }];
        state.activeAthleteId = freshId;
        state.activeTestId = freshTest.id;
      }
      deleteAthletesBatchFromCloud(idList, state, delNowMs);
      persist({ athleteIds: createdFreshId ? [createdFreshId] : [], syncMeta: true });
      refreshAutocompleteDatalists();
      renderHeaderAndTabs();
      renderUsersViewNow();
    },
    onMergeTwoUsers: (id1, id2) => mergeTwoAthletesById(id1, id2),
    onOpenTagManager: () => openTagManagerModal(),
    onCloseUsersPage: () => toggleUsersPage(false)
  });

  if (caretPos !== null) {
    const inp = document.getElementById("usersPageSearchInput");
    if (inp) { inp.focus(); inp.setSelectionRange(caretPos, caretPos); }
  }
}

function toggleUsersPage(forceOpen = null) {
  commitActiveWorkspaceInput();
  usersPageOpen = forceOpen !== null ? forceOpen : !usersPageOpen;
  if (usersPageOpen) {
    testsHubPageOpen = false;
    labPageOpen = false;
  }
  saveLastPageView();
  syncNavigationVisibility();
  if (usersPageOpen) renderUsersViewNow();
  else {
    renderHeaderAndTabs();
    renderActivePanel();
  }
}

function toggleTestInvalidById(athId, testId, forceVal = null) {
  const targetAth = (state.athletes || []).find((a) => String(a.id) === String(athId));
  const targetTest = (targetAth?.tests || []).find((t) => String(t.id) === String(testId));
  if (!targetAth || !targetTest) return;
  targetTest.isInvalidTest = forceVal !== null ? Boolean(forceVal) : !Boolean(targetTest.isInvalidTest);
  persist({ athleteIds: [targetAth.id], testId: targetTest.id });
  renderHeaderAndTabs();
  if (labPageOpen) renderLabPageNow();
  else if (testsHubPageOpen) renderTestsHubNow();
  else if (usersPageOpen) renderUsersViewNow();
  else renderActivePanel();
}

function renderTestsHubNow(caretPos = null) {
  renderTestsHubPage({
    state: { ...state, athletes: getVisibleAthletes() },
    filters: testsHubFilters,
    onToggleInvalidTest: toggleTestInvalidById,
    onBatchPrintReports: (records) => batchPrintCohortReports(records),
    onFilterChange: (nextFilters, pos = null) => {
      testsHubFilters = nextFilters;
      renderTestsHubNow(pos);
    },
    onAssignTesterToTest: (athId, testId, testerName) => {
      const targetAth = (state.athletes || []).find((a) => a.id === athId);
      const targetTest = (targetAth?.tests || []).find((t) => t.id === testId);
      const cleanName = String(testerName || "").trim();
      if (!targetAth || !targetTest || !cleanName) return;
      if (!targetTest.equipment) targetTest.equipment = {};
      targetTest.equipment.tester = cleanName;
      ensureLabSettings(state);
      state.labSettings.lastTester = cleanName;
      if (!state.labSettings.knownTesters.includes(cleanName)) {
        state.labSettings.knownTesters.push(cleanName);
      }
      persist({ athleteIds: [targetAth.id], testId: targetTest.id });
      renderTestsHubNow();
    },
    onOpenTestAtSubTab: (athId, testId, subTab = "data") => {
      state.activeAthleteId = athId;
      state.activeTestId = testId;
      usersPageOpen = false;
      testsHubPageOpen = false;
      labPageOpen = false;
      persist(true);
      setSubTab(subTab);
      renderHeaderAndTabs();
      window.scrollTo({ top: 0, behavior: "instant" });
    },
    onCloseTestsHub: () => toggleTestsHubPage(false)
  });

  if (caretPos !== null) {
    const inp = document.getElementById("thubSearchInput");
    if (inp) { inp.focus(); inp.setSelectionRange(caretPos, caretPos); }
  }
}

function toggleTestsHubPage(forceOpen = null) {
  commitActiveWorkspaceInput();
  testsHubPageOpen = forceOpen !== null ? forceOpen : !testsHubPageOpen;
  if (testsHubPageOpen) {
    usersPageOpen = false;
    labPageOpen = false;
  }
  saveLastPageView();
  syncNavigationVisibility();
  if (testsHubPageOpen) renderTestsHubNow();
  else {
    renderHeaderAndTabs();
    renderActivePanel();
  }
}

function renderLabPageNow(caretPos = null) {
  renderLabAnalyticsPage({
    state: { ...state, athletes: getVisibleAthletes() },
    filters: labFilters,
    onFilterChange: (nextF, pos = null) => {
      labFilters = nextF;
      renderLabPageNow(pos);
    },
    onToggleInvalidTest: toggleTestInvalidById,
    onOpenAthleteTest: (athId, testId) => {
      state.activeAthleteId = athId;
      state.activeTestId = testId;
      labPageOpen = false;
      testsHubPageOpen = false;
      usersPageOpen = false;
      persist(true);
      setSubTab("analysis");
      renderHeaderAndTabs();
      window.scrollTo({ top: 0, behavior: "instant" });
    },
    onCloseLabPage: () => toggleLabPage(false)
  });

  if (caretPos !== null) {
    const inp = document.getElementById("labSearchInput");
    if (inp) { inp.focus(); inp.setSelectionRange(caretPos, caretPos); }
  }
}

function toggleLabPage(forceOpen = null, targetSubTab = "cohort") {
  commitActiveWorkspaceInput();
  const currentSub = labFilters?.subTab === "equipment" ? "equipment" : "cohort";
  if (forceOpen === false) {
    labPageOpen = false;
  } else if (forceOpen === true) {
    labPageOpen = true;
    labFilters = { ...labFilters, subTab: targetSubTab };
  } else {
    // Clicking the ALREADY active topbar mode closes back to athlete workspace; clicking the other mode switches immediately!
    if (labPageOpen && currentSub === targetSubTab) {
      labPageOpen = false;
    } else {
      labPageOpen = true;
      labFilters = { ...labFilters, subTab: targetSubTab };
    }
  }
  if (labPageOpen) {
    usersPageOpen = false;
    testsHubPageOpen = false;
  }
  saveLastPageView();
  syncNavigationVisibility();
  if (labPageOpen) renderLabPageNow();
  else {
    renderHeaderAndTabs();
    renderActivePanel();
  }
}

function compareTestNameAndDate(a, b) {
  const nameA = String(a?.label || "").trim();
  const nameB = String(b?.label || "").trim();
  const byName = nameA.localeCompare(nameB, "da", { sensitivity: "base", numeric: true });
  if (byName !== 0) return byName;

  const dateA = String(a?.date || "").trim();
  const dateB = String(b?.date || "").trim();
  if (dateA && dateB && dateA !== dateB) return dateA.localeCompare(dateB);
  if (dateA && !dateB) return -1;
  if (!dateA && dateB) return 1;

  return (Number(a?.testNumber) || 0) - (Number(b?.testNumber) || 0);
}

function renderHeaderAndTabs() {
  const ath = getActiveAthlete();
  if (!ath) return;
  const test = getActiveTest();

  const searchInp = document.getElementById("athleteSearchInput");
  if (searchInp && document.activeElement !== searchInp) {
    searchInp.value = stripEmailsFromText(ath.profile?.name) || "Udøver";
  }

  const metaEl = document.getElementById("athleteHeaderMeta");
  if (metaEl) {
    const cat = ath.profile?.category && !String(ath.profile.category).includes("@") ? ath.profile.category : "";
    const tagList = parseAthleteTags(ath.profile);
    const isArch = isArchivedAthlete(ath);

    // Clean topbar: ONLY Category + Active Tag pills (Sex & DOB live neatly inside the Testperson box under each test; no Theoretical MaxHR!)
    metaEl.innerHTML = `
      ${isArch ? `<span class="badge badge-neutral header-quick-edit-pill" title="Arkiveret udøver (klik for at redigere)">📦 Arkiveret</span>` : ""}
      ${cat ? `<span class="badge badge-cat-pill header-quick-edit-pill" title="Kategori (klik for at redigere)">${esc(cat)}</span>` : ""}
      ${tagList.map((tg) => `<span class="badge badge-tag-pill header-quick-edit-pill" title="Tag: ${esc(tg)} (klik for at redigere)">🏷️ ${esc(formatTagDisplayLabel(tg))}</span>`).join("")}
    `;

    metaEl.querySelectorAll(".header-quick-edit-pill").forEach((pill) => {
      pill.addEventListener("click", () => openUserFormModal(ath.id));
    });
  }

  const tests = [...(ath.tests || [])].sort(compareTestNameAndDate);
  const tabsEl = document.getElementById("testTabsList");
  if (tabsEl) {
    tabsEl.innerHTML = tests.length
      ? tests.map((t, idx) => {
          const isSel = t.id === test?.id && activeSubTab !== "compare";
          const icon = t.isInvalidTest ? "🚫" : (t.modality === "cycling" ? "🚴" : "🏃");
          return `
            <div class="tab-pill ${isSel ? "active" : ""} ${t.isInvalidTest ? "is-invalid-test" : ""}" data-tid="${t.id}" title="${t.isInvalidTest ? "Markeret som dårlig/ugyldig test (udeladt fra statistik & fejlmeldinger)" : ""}">
              <span class="pill-select">${icon} ${esc(t.label || `Test #${idx + 1}`)}</span>
              <button type="button" class="pill-del" data-del="${t.id}" title="Slet denne test">×</button>
            </div>`;
        }).join("")
      : `<span class="help-text" style="padding:2px 6px;">Ingen tests endnu — klik <strong>+</strong> for at oprette</span>`;

    tabsEl.querySelectorAll(".pill-select").forEach((el) => {
      el.addEventListener("click", () => {
        state.activeTestId = el.parentElement.dataset.tid;
        persist(true);
        setSubTab(activeSubTab === "compare" ? "data" : activeSubTab);
        pushBrowserNavHistory();
        renderHeaderAndTabs();
      });
    });

    tabsEl.querySelectorAll(".pill-del").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const delId = btn.dataset.del;
        const delTest = ath.tests.find((x) => x.id === delId);
        if (!confirm(`Flyt "${delTest?.label || "denne test"}" til papirkurven?`)) return;
        ensureLabSettings(state);
        if (delTest) {
          if (!state.deletedIds.tests.includes(delTest.id)) state.deletedIds.tests.push(delTest.id);
          state.trash.tests.unshift({
            trashId: `tr_t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            deletedAt: new Date().toISOString(),
            athleteId: ath.id,
            athleteName: ath.profile?.name || "Udøver",
            test: JSON.parse(JSON.stringify(delTest))
          });
        }
        ath.tests = ath.tests.filter((x) => x.id !== delId);
        if (state.activeTestId === delId) {
          state.activeTestId = ath.tests[0]?.id || "";
        }
        persist({ athleteIds: [ath.id], testId: null, syncMeta: true });
        if (!ath.tests.length && activeSubTab !== "data") {
          activeSubTab = "data";
        }
        syncNavigationVisibility();
        renderHeaderAndTabs();
        renderActivePanel();
      });
    });
  }

  const cmpBtn = document.getElementById("compareModeTabBtn");
  if (cmpBtn) cmpBtn.classList.toggle("hidden", tests.length < 2);
  syncNavigationVisibility();
}

function buildRawInnocorCsvString(inn, { delimiter = ";", decimalComma = true } = {}) {
  const series = inn?.series || [];
  const fmtN = (v, dec = 3) => {
    if (typeof v !== "number" || !Number.isFinite(v)) return "";
    const s = v.toFixed(dec);
    return decimalComma ? s.replace(".", ",") : s;
  };
  const headers = ["Række", "Tid", "Sekunder", "VO2 (L/min)", "VCO2 (L/min)", "VE (L/min)", "R-værdi (RQ)", "Puls (bpm)", "VE/VO2", "VE/VCO2", "Rf (1/min)"];
  const lines = [headers.join(delimiter)];
  for (const r of series) {
    lines.push([
      r.seqRow ?? "",
      r.time || r.mmss || "",
      r.sec ?? "",
      fmtN(r.vo2Lmin, 3),
      fmtN(r.vco2Lmin, 3),
      fmtN(r.veLmin, 1),
      fmtN(r.rq, 2),
      typeof r.hr === "number" && Number.isFinite(r.hr) ? Math.round(r.hr) : "",
      fmtN(r.veVo2, 1),
      fmtN(r.veVco2, 1),
      fmtN(r.rf, 1)
    ].join(delimiter));
  }
  return lines.join("\r\n");
}

function buildRawSrmCsvString(srmRows, { delimiter = ";", decimalComma = true } = {}) {
  const fmtN = (v, dec = 1) => {
    if (typeof v !== "number" || !Number.isFinite(v)) return "";
    const s = v.toFixed(dec);
    return decimalComma ? s.replace(".", ",") : s;
  };
  const headers = ["Række", "Tid", "Sekunder", "Effekt (Watt)", "Kadence (RPM)", "Puls (bpm)", "Fart (km/t)"];
  const lines = [headers.join(delimiter)];
  for (const r of srmRows || []) {
    lines.push([
      r.seq ?? "",
      r.timeStr || "",
      fmtN(r.sec, (r.sec % 1 !== 0) ? 1 : 0),
      typeof r.watt === "number" ? Math.round(r.watt) : "",
      typeof r.cad === "number" ? Math.round(r.cad) : "",
      typeof r.hr === "number" && r.hr >= 30 ? Math.round(r.hr) : "",
      fmtN(r.speed, 1)
    ].join(delimiter));
  }
  return lines.join("\r\n");
}

function openRawInnocorModal(arg = null) {
  const test = getActiveTest();
  const ath = getActiveAthlete();
  const isSrmMode = Boolean(arg && typeof arg === "object" && arg.rawKind === "srm");

  const modal = document.getElementById("rawInnocorModal");
  const titleEl = document.getElementById("rawInnocorModalTitle");
  const body = document.getElementById("rawInnocorModalBody");
  if (!modal || !body) return;

  // ============================================================================
  // SRM RAW DATA MODAL (Same toolbar, Export CSV, Copy TSV & Reset Raw Data UX as Innocor!)
  // ============================================================================
  if (isSrmMode) {
    const srmPack = arg.srmRaw;
    if (!srmPack) return;
    const srmRows = unpackSrmRawRows(srmPack);
    if (titleEl) titleEl.textContent = arg.slotLabel || "Rå SRM-cykeldata";

    const aoFromSec = typeof arg.allOutStartSec === "number" ? arg.allOutStartSec : null;
    const aoToSec = typeof arg.allOutEndSec === "number" ? arg.allOutEndSec : null;
    const sprintTimesSet = new Set(arg.sprintStartTimes || []);
    const dtTxt = `${srmPack.dt || 0.5}s`;
    const downsampledNote = srmPack.origCount && srmPack.origCount > srmRows.length
      ? ` (komprimeret fra ${srmPack.origCount} rækker)`
      : "";

    body.innerHTML = `
      <div class="raw-modal-toolbar mb-12">
        <div class="raw-modal-meta">
          <div><strong>SRM-fil / kilde:</strong> <code>${esc(srmPack.fileName || "SRM-data")}</code>${srmPack.note ? ` · <span class="help-text">${esc(srmPack.note)}</span>` : ""}</div>
          <div class="help-text">${srmRows.length} målinger (${esc(dtTxt)} interval)${downsampledNote} · Varighed: ${Math.round(srmPack.totalDurationSec || 0)}s${srmPack.hasHrColumn ? " · Inkl. puls" : " · Uden puls"}</div>
        </div>

        <div class="raw-modal-actions">
          ${arg.onTriggerFileReplace ? `
            <button type="button" id="rawModalReplaceFileBtn" class="btn btn-secondary btn-xs" title="Upload en anden SRM .txt-fil">
              📂 Skift SRM-fil
            </button>
          ` : ""}
          ${arg.onOpenPasteReplace ? `
            <button type="button" id="rawModalPasteSheetBtn" class="btn btn-secondary btn-xs" title="Indsæt ny SRM-tekst fra udklipsholder (Ctrl+V)">
              📋 Indsæt SRM-tekst (Ctrl+V)
            </button>
          ` : ""}
          <button type="button" id="rawModalCopyTsvBtn" class="btn btn-ghost btn-xs" title="Kopiér SRM-rådata til udklipsholder (klar til Excel eller Google Sheets)">
            📄 Kopiér
          </button>
          <button type="button" id="rawModalExportCsvBtn" class="btn btn-primary btn-xs" title="Download SRM-rådata som semikolon-separeret CSV til dansk Excel">
            ⬇️ Eksportér CSV
          </button>
          ${arg.onResetRawData ? `
            <button type="button" id="rawModalToggleResetBtn" class="btn btn-danger btn-xs" title="Fjern og nulstil disse SRM-rådata">
              🗑️ Nulstil SRM-data
            </button>
          ` : ""}
        </div>
      </div>

      <div id="rawModalResetConfirmBox" class="raw-reset-confirm-box hidden mb-12">
        <div class="flex-between" style="gap:12px;flex-wrap:wrap;">
          <div>
            <strong style="color:#991b1b;">⚠️ Nulstil og slet indlæste SRM-rådata?</strong>
            <div class="help-text" style="color:#7f1d1d;margin-top:2px;">
              Dine submax-laktatmålinger og Innocor VO2-data berøres ikke.
            </div>
            <label class="checkbox-inline mt-8" style="font-size:12px;font-weight:600;color:#0f1d2d;">
              <input type="checkbox" id="rawModalClearStepGasChk" checked />
              <span>${esc(arg.clearValuesCheckboxLabel || "Ryd samtidig de overførte SRM Watt- og RPM-tal fra felterne")}</span>
            </label>
          </div>
          <div class="btn-group">
            <button type="button" id="rawModalCancelResetBtn" class="btn btn-ghost btn-xs">Annullér</button>
            <button type="button" id="rawModalConfirmResetBtn" class="btn btn-danger btn-sm">🗑️ Slet SRM-data nu</button>
          </div>
        </div>
      </div>

      <div class="table-responsive" style="max-height:58vh;border:1px solid var(--border-color);border-radius:8px;">
        <table class="data-table">
          <thead>
            <tr><th>#</th><th>Tid</th><th>Effekt (Watt)</th><th>Kadence (RPM)</th><th>Puls (bpm)</th><th>Fart (km/t)</th><th>Fase</th></tr>
          </thead>
          <tbody id="rawSrmModalTbody"></tbody>
        </table>
      </div>
      <div id="rawSrmModalPager" class="flex-between mt-8 hidden" style="gap:8px;flex-wrap:wrap;"></div>
    `;

    let srmVisibleLimit = 300;
    const renderSrmRowHtml = (r) => {
      const inAllOut = aoFromSec !== null && aoToSec !== null && r.sec >= aoFromSec - 0.1 && r.sec <= aoToSec + 0.1;
      const isSprintHit = sprintTimesSet.has(r.timeStr);
      const rowBg = isSprintHit ? "background:#faf5ff;" : (inAllOut ? "background:#fffbeb;" : "");
      const phasePill = isSprintHit
        ? `<span class="badge badge-neutral" style="background:#f3e8ff;color:#6b21a8;border-color:#d8b4fe;font-size:10px;">⚡ Peak Sprint</span>`
        : (inAllOut ? `<span class="badge badge-warning" style="font-size:10px;">🔥 5m All-Out</span>` : "");
      return `
        <tr style="${rowBg}">
          <td class="mono"><strong>${r.seq}</strong></td>
          <td class="mono">${esc(r.timeStr)}</td>
          <td class="mono"><strong>${r.watt} W</strong></td>
          <td class="mono">${r.cad > 0 ? `${r.cad} rpm` : "–"}</td>
          <td class="mono">${r.hr ?? "–"}</td>
          <td class="mono">${typeof r.speed === "number" ? r.speed.toFixed(1) : "–"}</td>
          <td>${phasePill}</td>
        </tr>`;
    };
    const updateSrmTableDom = () => {
      const tb = document.getElementById("rawSrmModalTbody");
      const pg = document.getElementById("rawSrmModalPager");
      if (!tb) return;
      const slice = srmRows.slice(0, srmVisibleLimit);
      tb.innerHTML = slice.map(renderSrmRowHtml).join("");
      if (pg) {
        const rem = srmRows.length - slice.length;
        if (rem > 0) {
          pg.classList.remove("hidden");
          pg.innerHTML = `
            <span class="help-text">Viser ${slice.length} af ${srmRows.length} målinger (CSV-eksport og Kopiér tager altid alle ${srmRows.length} rækker med)</span>
            <div class="btn-group">
              <button type="button" id="rawSrmMoreBtn" class="btn btn-secondary btn-xs">Vis ${Math.min(500, rem)} flere</button>
              <button type="button" id="rawSrmAllBtn" class="btn btn-ghost btn-xs">Vis alle (${srmRows.length})</button>
            </div>`;
          document.getElementById("rawSrmMoreBtn")?.addEventListener("click", () => { srmVisibleLimit += 500; updateSrmTableDom(); });
          document.getElementById("rawSrmAllBtn")?.addEventListener("click", () => { srmVisibleLimit = srmRows.length; updateSrmTableDom(); });
        } else {
          pg.classList.add("hidden");
          pg.innerHTML = "";
        }
      }
    };
    updateSrmTableDom();

    modal.classList.remove("hidden");

    document.getElementById("rawModalReplaceFileBtn")?.addEventListener("click", () => {
      if (arg.onTriggerFileReplace) arg.onTriggerFileReplace();
    });
    document.getElementById("rawModalPasteSheetBtn")?.addEventListener("click", () => {
      modal.classList.add("hidden");
      if (arg.onOpenPasteReplace) arg.onOpenPasteReplace();
    });
    document.getElementById("rawModalCopyTsvBtn")?.addEventListener("click", async () => {
      const tsv = buildRawSrmCsvString(srmRows, { delimiter: "\t", decimalComma: true });
      try {
        await navigator.clipboard.writeText(tsv);
        const btn = document.getElementById("rawModalCopyTsvBtn");
        if (btn) {
          const orig = btn.textContent;
          btn.textContent = "✓ Kopieret!";
          setTimeout(() => { btn.textContent = orig; }, 1800);
        }
      } catch {
        showLabNotice("Kunne ikke kopiere automatisk — brug Eksportér CSV i stedet.", "warn");
      }
    });
    document.getElementById("rawModalExportCsvBtn")?.addEventListener("click", () => {
      const csvContent = "\uFEFF" + buildRawSrmCsvString(srmRows, { delimiter: ";", decimalComma: true });
      const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const aName = String(arg.athleteName || ath?.profile?.name || "udoever").toLowerCase().replace(/[^a-z0-9æøå]+/gi, "-").replace(/^-|-$/g, "");
      const tLbl = String(arg.testLabel || test?.label || "srm").toLowerCase().replace(/[^a-z0-9æøå]+/gi, "-").replace(/^-|-$/g, "");
      const dStr = arg.testDate || test?.date || new Date().toISOString().slice(0, 10);
      const a = document.createElement("a");
      a.href = url;
      a.download = `srm-raadata-${aName}-${tLbl}-${dStr}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    });

    const confirmBox = document.getElementById("rawModalResetConfirmBox");
    document.getElementById("rawModalToggleResetBtn")?.addEventListener("click", () => confirmBox?.classList.toggle("hidden"));
    document.getElementById("rawModalCancelResetBtn")?.addEventListener("click", () => confirmBox?.classList.add("hidden"));
    document.getElementById("rawModalConfirmResetBtn")?.addEventListener("click", () => {
      const clearVals = Boolean(document.getElementById("rawModalClearStepGasChk")?.checked);
      modal.classList.add("hidden");
      if (arg.onResetRawData) arg.onResetRawData(clearVals);
    });
    return;
  }

  // ============================================================================
  // INNOCOR RAW DATA MODAL
  // ============================================================================
  const isContextObj = arg && typeof arg === "object" && !Array.isArray(arg.series) && ("innocor" in arg || "onResetRawData" in arg);
  const inn = isContextObj
    ? arg.innocor
    : ((arg && Array.isArray(arg.series)) ? arg : test?.innocor);
  if (!inn) return;

  const slotLabel = (isContextObj && arg.slotLabel) || "Rå Innocor-tidsserie";
  if (titleEl) titleEl.textContent = slotLabel;

  const series = inn.series || [];
  const hasActions = Boolean(isContextObj && (arg.onTriggerFileReplace || arg.onOpenPasteReplace || arg.onResetRawData));

  body.innerHTML = `
    <div class="raw-modal-toolbar mb-12">
      <div class="raw-modal-meta">
        <div><strong>Fil / kilde:</strong> <code>${esc(inn.fileName || "Indlæst tidsserie")}</code></div>
        <div class="help-text">${series.length} målinger (10-sek intervaller)${inn.hasHrColumn ? " · Inkl. pulskolonne" : " · Uden pulskolonne"}</div>
      </div>

      <div class="raw-modal-actions">
        ${hasActions && arg.onTriggerFileReplace ? `
          <button type="button" id="rawModalReplaceFileBtn" class="btn btn-secondary btn-xs" title="Upload en anden Innocor / Excel / CSV fil">
            📂 Skift fil
          </button>
        ` : ""}
        ${hasActions && arg.onOpenPasteReplace ? `
          <button type="button" id="rawModalPasteSheetBtn" class="btn btn-secondary btn-xs" title="Kopiér og indsæt nye rådata fra Google Sheets eller Excel (Ctrl+V)">
            📋 Indsæt rådata (Ctrl+V)
          </button>
        ` : ""}
        <button type="button" id="rawModalCopyTsvBtn" class="btn btn-ghost btn-xs" title="Kopiér rådata til udklipsholder (klar til Ctrl+V i Excel eller Google Sheets)">
          📄 Kopiér
        </button>
        <button type="button" id="rawModalExportCsvBtn" class="btn btn-primary btn-xs" title="Download rådata som CSV-fil (semikolon-separeret til dansk Excel)">
          ⬇️ Eksportér CSV
        </button>
        ${hasActions && arg.onResetRawData ? `
          <button type="button" id="rawModalToggleResetBtn" class="btn btn-danger btn-xs" title="Fjern og nulstil de indlæste rådata på denne test">
            🗑️ Nulstil rådata
          </button>
        ` : ""}
      </div>
    </div>

    <div id="rawModalResetConfirmBox" class="raw-reset-confirm-box hidden mb-12">
      <div class="flex-between" style="gap:12px;flex-wrap:wrap;">
        <div>
          <strong style="color:#991b1b;">⚠️ Nulstil og slet indlæste rådata fra denne test?</strong>
          <div class="help-text" style="color:#7f1d1d;margin-top:2px;">
            Dine indtastede <strong>laktatmålinger</strong> og <strong>hastigheder / watt</strong> på trinnene bevares altid.
          </div>
          <label class="checkbox-inline mt-8" style="font-size:12px;font-weight:600;color:#0f1d2d;">
            <input type="checkbox" id="rawModalClearStepGasChk" checked />
            <span>Ryd samtidig de udtrukne gas- og rækketal (VO2, VCO2, VE, R-værdi og Fra#/Til#) fra trintabellen</span>
          </label>
        </div>
        <div class="btn-group">
          <button type="button" id="rawModalCancelResetBtn" class="btn btn-ghost btn-xs">Annullér</button>
          <button type="button" id="rawModalConfirmResetBtn" class="btn btn-danger btn-sm">🗑️ Slet rådata nu</button>
        </div>
      </div>
    </div>

    <div class="table-responsive" style="max-height:58vh;border:1px solid var(--border-color);border-radius:8px;">
      <table class="data-table">
        <thead>
          <tr><th>#</th><th>Tid</th><th>VO2 (L/min)</th><th>VCO2 (L/min)</th><th>VE (L/min)</th><th>R-værdi</th><th>Puls</th><th>VE/VO2</th><th>VE/VCO2</th><th>Rf</th></tr>
        </thead>
        <tbody id="rawInnocorModalTbody"></tbody>
      </table>
    </div>
    <div id="rawInnocorModalPager" class="flex-between mt-8 hidden" style="gap:8px;flex-wrap:wrap;"></div>
  `;

  let innVisibleLimit = 300;
  const renderInnRowHtml = (r) => `
    <tr>
      <td class="mono"><strong>${r.seqRow}</strong></td>
      <td class="mono">${esc(r.time)}</td>
      <td class="mono">${typeof r.vo2Lmin === "number" ? r.vo2Lmin.toFixed(3) : "–"}</td>
      <td class="mono">${typeof r.vco2Lmin === "number" ? r.vco2Lmin.toFixed(3) : "–"}</td>
      <td class="mono">${typeof r.veLmin === "number" ? r.veLmin.toFixed(1) : "–"}</td>
      <td class="mono">${typeof r.rq === "number" ? r.rq.toFixed(2) : "–"}</td>
      <td class="mono">${r.hr ?? "–"}</td>
      <td class="mono">${typeof r.veVo2 === "number" ? r.veVo2.toFixed(1) : "–"}</td>
      <td class="mono">${typeof r.veVco2 === "number" ? r.veVco2.toFixed(1) : "–"}</td>
      <td class="mono">${typeof r.rf === "number" ? r.rf.toFixed(1) : "–"}</td>
    </tr>`;
  const updateInnTableDom = () => {
    const tb = document.getElementById("rawInnocorModalTbody");
    const pg = document.getElementById("rawInnocorModalPager");
    if (!tb) return;
    const slice = series.slice(0, innVisibleLimit);
    tb.innerHTML = slice.map(renderInnRowHtml).join("");
    if (pg) {
      const rem = series.length - slice.length;
      if (rem > 0) {
        pg.classList.remove("hidden");
        pg.innerHTML = `
          <span class="help-text">Viser ${slice.length} af ${series.length} rækker (CSV-eksport og Kopiér tager altid alle ${series.length} rækker med)</span>
          <div class="btn-group">
            <button type="button" id="rawInnMoreBtn" class="btn btn-secondary btn-xs">Vis ${Math.min(500, rem)} flere</button>
            <button type="button" id="rawInnAllBtn" class="btn btn-ghost btn-xs">Vis alle (${series.length})</button>
          </div>`;
        document.getElementById("rawInnMoreBtn")?.addEventListener("click", () => { innVisibleLimit += 500; updateInnTableDom(); });
        document.getElementById("rawInnAllBtn")?.addEventListener("click", () => { innVisibleLimit = series.length; updateInnTableDom(); });
      } else {
        pg.classList.add("hidden");
        pg.innerHTML = "";
      }
    }
  };
  updateInnTableDom();

  modal.classList.remove("hidden");

  document.getElementById("rawModalReplaceFileBtn")?.addEventListener("click", () => {
    if (isContextObj && arg.onTriggerFileReplace) {
      arg.onTriggerFileReplace();
    }
  });

  document.getElementById("rawModalPasteSheetBtn")?.addEventListener("click", () => {
    modal.classList.add("hidden");
    if (isContextObj && arg.onOpenPasteReplace) {
      arg.onOpenPasteReplace();
    }
  });

  document.getElementById("rawModalCopyTsvBtn")?.addEventListener("click", async () => {
    const tsv = buildRawInnocorCsvString(inn, { delimiter: "\t", decimalComma: true });
    try {
      await navigator.clipboard.writeText(tsv);
      const btn = document.getElementById("rawModalCopyTsvBtn");
      if (btn) {
        const orig = btn.textContent;
        btn.textContent = "✓ Kopieret!";
        setTimeout(() => { btn.textContent = orig; }, 1800);
      }
    } catch {
      alert("Kunne ikke kopiere automatisk — brug Eksportér CSV i stedet.");
    }
  });

  document.getElementById("rawModalExportCsvBtn")?.addEventListener("click", () => {
    const csvContent = "\uFEFF" + buildRawInnocorCsvString(inn, { delimiter: ";", decimalComma: true });
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const aName = String((isContextObj && arg.athleteName) || ath?.profile?.name || "udoever")
      .toLowerCase()
      .replace(/[^a-z0-9æøå]+/gi, "-")
      .replace(/^-|-$/g, "");
    const tLbl = String((isContextObj && arg.testLabel) || test?.label || "test")
      .toLowerCase()
      .replace(/[^a-z0-9æøå]+/gi, "-")
      .replace(/^-|-$/g, "");
    const dStr = (isContextObj && arg.testDate) || test?.date || new Date().toISOString().slice(0, 10);
    const a = document.createElement("a");
    a.href = url;
    a.download = `raadata-${aName}-${tLbl}-${dStr}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  });

  const confirmBox = document.getElementById("rawModalResetConfirmBox");
  document.getElementById("rawModalToggleResetBtn")?.addEventListener("click", () => {
    confirmBox?.classList.toggle("hidden");
  });
  document.getElementById("rawModalCancelResetBtn")?.addEventListener("click", () => {
    confirmBox?.classList.add("hidden");
  });
  document.getElementById("rawModalConfirmResetBtn")?.addEventListener("click", () => {
    const clearGas = Boolean(document.getElementById("rawModalClearStepGasChk")?.checked);
    modal.classList.add("hidden");
    if (isContextObj && arg.onResetRawData) {
      arg.onResetRawData(clearGas);
    }
  });
}

function resolveLiveTargetByIds(ownerAthleteId, ownerTestId) {
  if (!ownerAthleteId || !ownerTestId) return null;
  const ath = (state.athletes || []).find((a) => String(a.id) === String(ownerAthleteId));
  if (!ath || !Array.isArray(ath.tests)) return null;
  const tst = ath.tests.find((t) => String(t.id) === String(ownerTestId));
  if (!tst) return null;
  return { athlete: ath, test: tst };
}

function handleLiveTargetUpdated(ownerAthleteId, ownerTestId) {
  if (!ownerAthleteId || !ownerTestId) return;
  persist({ athleteIds: [ownerAthleteId], testId: ownerTestId });
  const curAth = getActiveAthlete();
  const curTest = getActiveTest();
  if (!usersPageOpen && !testsHubPageOpen && !labPageOpen && curAth?.id === ownerAthleteId && curTest?.id === ownerTestId) {
    renderHeaderAndTabs();
    if (activeSubTab === "data" && !isUserActivelyTypingInWorkspace()) {
      renderActivePanel();
    }
  }
}

function renderActivePanel() {
  if (usersPageOpen || testsHubPageOpen || labPageOpen) return;
  const ath = getActiveAthlete();
  const test = getActiveTest();

  if (activeSubTab === "data") {
    renderDataPage({
      athlete: ath,
      test,
      labSettings: state.labSettings,
      onUpdateLabEquipment: updateLabEquipmentFromTest,
      onSave: persist,
      onRefreshHeader: renderHeaderAndTabs,
      onOpenRawInnocor: openRawInnocorModal,
      onOpenNewTestModal: () => openNewTestModal(),
      onOpenCloudSettings: () => openCloudSettingsModal("cloud"),
      resolveLiveTarget: resolveLiveTargetByIds,
      onLiveTargetUpdated: handleLiveTargetUpdated
    });
  } else if (activeSubTab === "analysis") {
    renderAnalysisPage({ athlete: ath, test, onSave: () => { persist(); renderHeaderAndTabs(); } });
  } else if (activeSubTab === "zones") {
    renderZonesPage({ athlete: ath, test, onSave: persist });
  } else if (activeSubTab === "overview") {
    const effLogo = getEffectiveReportLogo();
    const showLogo = state.labSettings?.branding?.showLogoOnReport !== false;
    renderOverviewReportPage({ athlete: ath, test, logoSrc: effLogo.src, logoFallbackUrl: effLogo.fallbackUrl, showLogo, onSave: persist });
  } else if (activeSubTab === "compare") {
    renderComparePage({
      athlete: ath,
      activeTestId: test?.id,
      onOpenTest: (tid) => {
        if (!tid) return;
        state.activeTestId = tid;
        persist(true);
        setSubTab("analysis");
        renderHeaderAndTabs();
      }
    });
  }
}

// ==============================================================================
// NEW TEST MODAL + SLEEK 3–10 KM START-SPEED & PROTOCOL TELEMETRY WIDGET
// ==============================================================================
function openNewTestModal() {
  const ath = getActiveAthlete();
  const currTest = getActiveTest();
  modalModality = "cycling";
  const choices = PROTOCOLS_BY_MODALITY[modalModality] || [];
  modalSelectedTplKey = choices.find((c) => c.key === "cycle_combined")?.key || choices[0]?.key || "cycle_combined";

  wizardState.showCalcTool = false;
  wizardState.knownLt2Kmh = null;
  const prevRun = [...(ath?.tests || [])].reverse().find((t) => t.modality === "running");
  if (prevRun) {
    const an = analyzeTest(prevRun, ath?.profile);
    if (an.lt2?.intensity && an.lt2.intensity > 6) {
      wizardState.knownLt2Kmh = +an.lt2.intensity.toFixed(1);
      const est5kMin = (5 / (an.lt2.intensity * 1.055)) * 60;
      wizardState.raceDistKm = 5;
      wizardState.raceMin = Math.floor(est5kMin);
      wizardState.raceSec = Math.round((est5kMin % 1) * 60);
    }
  }

  recalcWizardDefaultsFromFitness();
  renderNewTestModalContent();
  document.getElementById("newTestModal")?.classList.remove("hidden");
}

function scaleRaceTimeWhenDistanceChanges(oldDist, newDist) {
  if (!oldDist || !newDist || oldDist === newDist) return;
  const oldMin = Math.max(4, (Number(wizardState.raceMin) || 20) + (Number(wizardState.raceSec) || 0) / 60);
  const scaledMin = oldMin * Math.pow(newDist / oldDist, 1.06);
  wizardState.raceDistKm = newDist;
  wizardState.raceMin = Math.floor(scaledMin);
  wizardState.raceSec = Math.round(((scaledMin % 1) * 60) / 5) * 5;
  if (wizardState.raceSec >= 60) {
    wizardState.raceMin += 1;
    wizardState.raceSec = 0;
  }
}

function recalcWizardDefaultsFromFitness(ignoreKnownLt2 = false) {
  const ath = getActiveAthlete();
  const lastW = ath?.tests?.[ath.tests.length - 1]?.sessionMetrics?.weightKg || 75;
  const rec = calculateWizardProtocol({
    modality: modalModality,
    tplKey: modalSelectedTplKey,
    raceDistKm: wizardState.raceDistKm,
    raceMin: wizardState.raceMin,
    raceSec: wizardState.raceSec,
    knownLt2Kmh: ignoreKnownLt2 ? null : wizardState.knownLt2Kmh,
    weightKg: lastW,
    cyclingFtpOrLevelWkg: wizardState.cyclingWkg
  });
  wizardState.startIntensity = rec.startIntensity;
  wizardState.increment = rec.increment;
  wizardState.stepCount = rec.stepCount;
  if (rec.fixedInclinePct !== undefined) wizardState.fixedInclinePct = rec.fixedInclinePct;
  if (rec.rampSpeedKmh !== undefined) wizardState.rampSpeedKmh = rec.rampSpeedKmh;
  if (rec.allOutTargetWatt !== undefined) wizardState.allOutTargetWatt = rec.allOutTargetWatt;
  if (rec.rampFlatMinutes !== undefined) wizardState.rampFlatMinutes = rec.rampFlatMinutes;
  if (rec.rampFirstJumpPct !== undefined) wizardState.rampFirstJumpPct = rec.rampFirstJumpPct;
  if (rec.rampInclineStep !== undefined) wizardState.rampInclineStep = rec.rampInclineStep;
  const tplMeta = PROTOCOLS_BY_MODALITY[modalModality]?.find((p) => p.key === modalSelectedTplKey);
  if (modalModality === "cycling") {
    wizardState.lactateSampleSec = 0;
    wizardState.stepDurationMin = tplMeta?.protocolType === "vo2_submax_to_max" ? 3 : 4;
  } else if (tplMeta?.protocolType === "vo2_submax_to_max") {
    wizardState.stepDurationMin = 3;
    wizardState.lactateSampleSec = 30;
  } else if (tplMeta?.protocolType === "submax_vo2") {
    wizardState.stepDurationMin = 5;
    wizardState.lactateSampleSec = 30;
  } else {
    wizardState.stepDurationMin = 4;
    wizardState.lactateSampleSec = 30;
  }
  wizardState.telemetry = rec;
}

function getProtocolVisualMeta(p) {
  if (p.protocolType === "combined_submax_max") {
    return {
      tag: "Kombineret",
      tagCls: "proto-tag-combined",
      svg: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M2 19h4v-4h4v-4h3"/><path d="M14 17l7-11"/><path d="M17 6h4v4"/></svg>`
    };
  }
  if (p.protocolType === "vo2_max") {
    return {
      tag: p.key === "cycle_5min_allout" ? "All-Out" : "Rampe",
      tagCls: "proto-tag-ramp",
      svg: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 19L20 6"/><path d="M15 6h5v5"/><path d="M3 19h18"/></svg>`
    };
  }
  if (p.protocolType === "submax_vo2") {
    return {
      tag: "Submax trappe",
      tagCls: "proto-tag-submax",
      svg: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 19h5v-4h5v-4h5"/><line x1="20" y1="6" x2="20" y2="19" stroke-dasharray="2.5 2.5"/></svg>`
    };
  }
  return {
    tag: "Trappe → Max",
    tagCls: "proto-tag-stepmax",
    svg: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 19h4v-3.5h4V12h4V8.5h4V5"/><circle cx="19" cy="5" r="1.6" fill="currentColor"/></svg>`
  };
}

function renderNewTestModalContent() {
  document.getElementById("modalModRunningBtn")?.classList.toggle("active", modalModality === "running");
  document.getElementById("modalModCyclingBtn")?.classList.toggle("active", modalModality === "cycling");

  const choices = PROTOCOLS_BY_MODALITY[modalModality] || [];
  if (!choices.some((c) => c.key === modalSelectedTplKey)) {
    modalSelectedTplKey = choices[0]?.key;
    recalcWizardDefaultsFromFitness();
  }

  const box = document.getElementById("modalProtocolChoices");
  if (!box) return;
  box.className = "protocol-choice-grid protocol-choice-grid-2x2 mt-4";
  box.innerHTML = choices.map((p) => {
    const isSel = p.key === modalSelectedTplKey;
    const vis = getProtocolVisualMeta(p);
    return `
      <button type="button" class="protocol-choice-btn ${isSel ? "is-selected" : ""}" data-tpl="${p.key}">
        <div class="proto-card-top">
          <span class="proto-icon-box ${vis.tagCls}" aria-hidden="true">${vis.svg}</span>
          <div class="proto-title-wrap">
            <strong class="proto-card-title">${esc(p.label)}</strong>
          </div>
          <span class="proto-type-pill ${vis.tagCls}">${esc(vis.tag)}</span>
        </div>
        <span class="proto-card-desc">${esc(p.desc)}</span>
      </button>`;
  }).join("");

  box.querySelectorAll(".protocol-choice-btn").forEach((b) => {
    b.addEventListener("click", () => {
      modalSelectedTplKey = b.dataset.tpl;
      recalcWizardDefaultsFromFitness();
      renderNewTestModalContent();
    });
  });

  renderWizardInputs();
}

function renderWizardInputs() {
  const area = document.getElementById("wizardInputsArea");
  const sumEl = document.getElementById("wizardSummaryText");
  if (!area) return;

  const isRunning = modalModality === "running";
  const isRamp = modalSelectedTplKey === "run_vo2_ramp";
  const is5MinAllOut = modalSelectedTplKey === "cycle_5min_allout";
  const isCombined = modalSelectedTplKey === "run_combined" || modalSelectedTplKey === "cycle_combined";
  const showCalc = Boolean(wizardState.showCalcTool);
  const unit = isRunning ? "km/t" : "W";
  const d = Number(wizardState.raceDistKm) || 5;

  const timingNote = isRunning
    ? (!isRamp ? `Trintid: ${wizardState.stepDurationMin} min · Laktatpause: ${wizardState.lactateSampleSec} sek` : "Kontinuerlig 1-minuts hældningsrampe")
    : (!is5MinAllOut ? `Trintid: ${wizardState.stepDurationMin} min · Laktat uden pause` : "5 min maksimal All-Out + Peak Power");

  area.innerHTML = `
    <div class="sw-top-row">
      <div class="sw-title">
        <span>⚡ 3. Trin- &amp; Protokolopsætning</span>
        <span class="help-text" style="color:#94a3b8;font-weight:500;margin-left:6px;">${timingNote}</span>
      </div>
      <button type="button" id="wizToggleCalcBtn" class="sw-calc-toggle-btn ${showCalc ? "active" : ""}" title="Åbn/luk udregner til startfart eller watt ud fra løbetid / niveau">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="8" y1="6" x2="16" y2="6"/><line x1="8" y1="10" x2="8.01" y2="10"/><line x1="12" y1="10" x2="12.01" y2="10"/><line x1="16" y1="10" x2="16.01" y2="10"/><line x1="8" y1="14" x2="8.01" y2="14"/><line x1="12" y1="14" x2="12.01" y2="14"/><line x1="16" y1="14" x2="16.01" y2="14"/><line x1="8" y1="18" x2="12" y2="18"/><line x1="16" y1="18" x2="16.01" y2="18"/></svg>
        <span>${showCalc ? "Skjul hastighedsudregner" : "Hastighedsudregner"}</span>
      </button>
    </div>

    <div class="sw-fieldsets-stack">
      <fieldset class="sw-fieldset">
        <div class="sw-controls-grid">
          <div class="sw-field">
            <label for="wizStartInt">${isRamp ? `Rampefart (${unit})` : is5MinAllOut ? `5-min sigte (${unit})` : `Start-trin (${unit})`}</label>
            <input id="wizStartInt" type="number" step="0.5" class="sw-input sw-input-accent" style="width:78px;" value="${wizardState.startIntensity}" />
          </div>
          ${!isRamp && !is5MinAllOut ? `
            <div class="sw-field">
              <label for="wizInc">+ Pr. trin (${unit})</label>
              <input id="wizInc" type="number" step="0.5" class="sw-input" style="width:68px;" value="${wizardState.increment}" />
            </div>` : ""}
          ${isRamp ? `
            <div class="sw-field"><label for="wizRampFlatMins">Fladt 0% (min)</label><input id="wizRampFlatMins" type="number" min="1" max="5" step="1" class="sw-input" style="width:64px;" value="${wizardState.rampFlatMinutes}" /></div>
            <div class="sw-field"><label for="wizRampFirstJump">1. hop (%)</label><input id="wizRampFirstJump" type="number" step="0.5" class="sw-input" style="width:62px;" value="${wizardState.rampFirstJumpPct}" /></div>
            <div class="sw-field"><label for="wizRampStepInc">+ Hæld/min (%)</label><input id="wizRampStepInc" type="number" step="0.5" class="sw-input" style="width:68px;" value="${wizardState.rampInclineStep}" /></div>
          ` : (isRunning ? `
            <div class="sw-field"><label for="wizFixedInc">Submax hæld (%)</label><input id="wizFixedInc" type="number" step="0.5" class="sw-input" style="width:66px;" value="${wizardState.fixedInclinePct}" /></div>` : "")}
          ${!is5MinAllOut ? `
            <div class="sw-field"><label for="wizStepsCount">${isCombined ? "Submax trin" : "Antal trin"}</label><input id="wizStepsCount" type="number" min="1" max="12" step="1" class="sw-input" style="width:60px;" value="${wizardState.stepCount}" /></div>` : ""}
          ${!isRamp && !is5MinAllOut ? `
            <div class="sw-field"><label for="wizStepDurMin">Trintid (min)</label><input id="wizStepDurMin" type="number" min="1" max="15" step="0.5" class="sw-input" style="width:64px;" value="${wizardState.stepDurationMin}" /></div>` : ""}
          ${isRunning && !isRamp ? `
            <div class="sw-field"><label for="wizLacSec">Laktatpause (s)</label><input id="wizLacSec" type="number" min="0" max="120" step="5" class="sw-input" style="width:68px;" value="${wizardState.lactateSampleSec}" /></div>` : ""}
          ${isCombined && isRunning ? `
            <div class="sw-field"><label for="wizRampSpeed">Del 2 Rampefart (km/t)</label><input id="wizRampSpeed" type="number" step="0.5" class="sw-input sw-input-accent" style="width:86px;" value="${wizardState.rampSpeedKmh}" /></div>` : ""}
          ${isCombined && !isRunning ? `
            <div class="sw-field"><label for="wizAllOutW">Del 2: 5-min sigte (W)</label><input id="wizAllOutW" type="number" step="5" class="sw-input sw-input-accent" style="width:88px;" value="${wizardState.allOutTargetWatt}" /></div>` : ""}
        </div>
      </fieldset>

      ${showCalc ? `
        <fieldset class="sw-fieldset sw-calc-drawer">
          <legend class="sw-fieldset-legend">
            <span>🧮 Udregn startforslag ud fra distance / niveau</span>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${isRunning ? `<div class="sw-dist-pills" role="group">${[3, 5, 10].map((km) => `<button type="button" class="sw-dist-pill ${d === km ? "active" : ""}" data-km="${km}">${km} km</button>`).join("")}</div>` : ""}
              <button type="button" id="wizApplySuggestedBtn" class="sw-apply-btn">↑ Brug forslag på trin</button>
            </div>
          </legend>
          <div class="sw-controls-grid">
            ${isRunning ? `
              <div class="sw-field"><label for="wizDistKm">Distance (km)</label><input id="wizDistKm" type="number" min="1.5" max="21.1" step="0.5" class="sw-input" style="width:64px;" value="${wizardState.raceDistKm}" /></div>
              <div class="sw-field">
                <label>Tid på ${wizardState.raceDistKm} km (min : sek)</label>
                <div style="display:flex;gap:4px;align-items:center;">
                  <input id="wizRaceMin" type="number" min="5" max="120" step="1" class="sw-input" style="width:58px;" value="${wizardState.raceMin}" />
                  <span style="font-weight:800;color:#94a3b8;">:</span>
                  <input id="wizRaceSec" type="number" min="0" max="59" step="5" class="sw-input" style="width:58px;" value="${String(wizardState.raceSec).padStart(2, "0")}" />
                </div>
              </div>` : `
              <div class="sw-field"><label for="wizWkg">Skønnet niveau (FTP W/kg)</label><input id="wizWkg" type="number" min="1.5" max="6.5" step="0.1" class="sw-input" style="width:76px;" value="${wizardState.cyclingWkg}" /></div>`}
          </div>
        </fieldset>
      ` : ""}
    </div>`;

  const updateSummaryPreview = () => {
    if (!sumEl) return;
    const tel = wizardState.telemetry || {};
    const telemetryChips = showCalc && isRunning && tel.raceSpeedKmh
      ? `<div class="sw-telemetry-strip">
          <span class="sw-metric-chip">Forslag start: <strong>${Number(tel.startIntensity || wizardState.startIntensity).toFixed(1)} ${unit}</strong></span>
          <span class="sw-metric-chip">${tel.raceDistKm}k tempo: <strong>${tel.racePace} /km</strong> (${tel.raceSpeedKmh.toFixed(1)} km/t)</span>
          ${tel.raceDistKm !== 5 ? `<span class="sw-metric-chip">Ækv. 5k: <strong>${tel.eq5kTime}</strong> (${tel.v5k.toFixed(1)} km/t)</span>` : ""}
          <span class="sw-metric-chip">Est. LT1: <strong>~${tel.estLt1.toFixed(1)} km/t</strong></span>
          <span class="sw-metric-chip">Est. LT2: <strong>~${tel.estLt2.toFixed(1)} km/t</strong> (${speedToPaceMmSs(tel.estLt2)})</span>
        </div>`
      : (showCalc && !isRunning && tel.estFtp ? `<div class="sw-telemetry-strip">
          <span class="sw-metric-chip">Est. FTP: <strong>~${Math.round(tel.estFtp)} W</strong> (${wizardState.cyclingWkg.toFixed(1)} W/kg)</span>
          ${isCombined || is5MinAllOut ? `<span class="sw-metric-chip">Est. 5-min MAP: <strong>~${Math.round(wizardState.allOutTargetWatt)} W</strong></span>` : ""}
        </div>` : "");

    const stagePills = [];
    const cnt = is5MinAllOut ? 1 : Math.max(1, Math.min(12, Number(wizardState.stepCount) || 5));
    const flatM = Math.max(1, Math.round(Number(wizardState.rampFlatMinutes) || 2));
    for (let i = 0; i < cnt; i++) {
      if (isRamp) {
        const incPct = i < flatM ? 0 : +(Number(wizardState.rampFirstJumpPct) + (i - flatM) * Number(wizardState.rampInclineStep)).toFixed(1);
        stagePills.push(`<span class="sw-stage-pill">${i}–${i + 1}' <span>${wizardState.startIntensity} · ${incPct}%</span></span>`);
      } else if (is5MinAllOut) {
        stagePills.push(`<span class="sw-stage-pill">5 min All-Out: <span>5 × 1 min intervaller</span></span>`);
      } else {
        const val = +(Number(wizardState.startIntensity) + i * Number(wizardState.increment)).toFixed(1);
        const paceHint = isRunning && val > 0 ? ` (${speedToPaceMmSs(val)})` : "";
        stagePills.push(`<span class="sw-stage-pill">T${i + 1}: <span>${val} ${unit}</span>${paceHint}</span>`);
      }
    }
    if (isCombined && isRunning) stagePills.push(`<span class="sw-stage-pill" style="border-color:#f87171;color:#fecaca;">Pause → Max-Rampe: <span>${wizardState.rampSpeedKmh} km/t + stigning</span></span>`);
    else if (isCombined && !isRunning) {
      stagePills.push(`<span class="sw-stage-pill" style="border-color:#fb923c;color:#fed7aa;">Del 2: <span>5 min All-Out (5 × 1 min)</span></span>`);
      stagePills.push(`<span class="sw-stage-pill" style="border-color:#c084fc;color:#e9d5ff;">Del 3: <span>Peak Power sprints</span></span>`);
    }
    sumEl.innerHTML = `${telemetryChips}<div class="sw-stage-track">${stagePills.join("")}</div>`;
  };

  updateSummaryPreview();

  document.getElementById("wizToggleCalcBtn")?.addEventListener("click", () => {
    wizardState.showCalcTool = !wizardState.showCalcTool;
    renderWizardInputs();
  });

  document.getElementById("wizApplySuggestedBtn")?.addEventListener("click", () => { recalcWizardDefaultsFromFitness(true); renderWizardInputs(); });
  area.querySelectorAll(".sw-dist-pill").forEach((pill) => {
    pill.addEventListener("click", () => { scaleRaceTimeWhenDistanceChanges(wizardState.raceDistKm, Number(pill.dataset.km)); recalcWizardDefaultsFromFitness(true); renderWizardInputs(); });
  });
  document.getElementById("wizDistKm")?.addEventListener("change", (e) => {
    scaleRaceTimeWhenDistanceChanges(wizardState.raceDistKm, Math.max(1.5, Math.min(21.1, Number(e.target.value) || 5)));
    recalcWizardDefaultsFromFitness(true); renderWizardInputs();
  });

  const onFitnessChange = () => {
    if (isRunning) {
      wizardState.raceMin = Number(document.getElementById("wizRaceMin")?.value) || 0;
      wizardState.raceSec = Number(document.getElementById("wizRaceSec")?.value) || 0;
    } else {
      wizardState.cyclingWkg = Number(document.getElementById("wizWkg")?.value) || 3.0;
    }
    recalcWizardDefaultsFromFitness(true);
    renderWizardInputs();
  };
  ["wizRaceMin", "wizRaceSec", "wizWkg"].forEach((id) => document.getElementById(id)?.addEventListener("change", onFitnessChange));

  const onManualProtocolTweak = () => {
    wizardState.startIntensity = Number(document.getElementById("wizStartInt")?.value) || wizardState.startIntensity;
    const incEl = document.getElementById("wizInc"); if (incEl) wizardState.increment = Number(incEl.value) || 0;
    const fIncEl = document.getElementById("wizFixedInc"); if (fIncEl) wizardState.fixedInclinePct = Number(fIncEl.value) || 0;
    const rFlat = document.getElementById("wizRampFlatMins"); if (rFlat) wizardState.rampFlatMinutes = Math.max(1, Math.round(Number(rFlat.value) || 2));
    const rJump = document.getElementById("wizRampFirstJump"); if (rJump) wizardState.rampFirstJumpPct = Number(rJump.value) || 2.0;
    const rStep = document.getElementById("wizRampStepInc"); if (rStep) wizardState.rampInclineStep = Number(rStep.value) || 1.0;
    const cntEl = document.getElementById("wizStepsCount"); if (cntEl) wizardState.stepCount = Math.max(1, Math.min(12, Number(cntEl.value) || 5));
    const durEl = document.getElementById("wizStepDurMin"); if (durEl) wizardState.stepDurationMin = Math.max(1, Number(durEl.value) || 4);
    const lacEl = document.getElementById("wizLacSec"); if (lacEl) wizardState.lactateSampleSec = Math.max(0, Number(lacEl.value) || 0);
    const rsEl = document.getElementById("wizRampSpeed"); if (rsEl) wizardState.rampSpeedKmh = Number(rsEl.value) || wizardState.rampSpeedKmh;
    const aoEl = document.getElementById("wizAllOutW"); if (aoEl) wizardState.allOutTargetWatt = Number(aoEl.value) || wizardState.allOutTargetWatt;
    updateSummaryPreview();
  };
  ["wizStartInt", "wizInc", "wizFixedInc", "wizRampFlatMins", "wizRampFirstJump", "wizRampStepInc", "wizStepsCount", "wizStepDurMin", "wizLacSec", "wizRampSpeed", "wizAllOutW"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", onManualProtocolTweak);
  });
}

function confirmCreateTestFromModal() {
  const ath = getActiveAthlete();
  if (!ath) return;
  const lastT = ath.tests?.[ath.tests.length - 1];
  const prevMetrics = lastT?.sessionMetrics || { weightKg: null, heightCm: null };
  const nextNum = (ath.tests || []).length + 1;
  const nt = createTestOption(modalModality, modalSelectedTplKey, nextNum, prevMetrics, wizardState, state.labSettings);
  const prevSameKind = [...(ath.tests || [])].reverse().find((t) => areTestsSameProtocolKind(t, nt));
  if (prevSameKind) {
    nt.compareWithTestId = prevSameKind.id;
    nt.reportCompareEnabled = true;
  }
  if (!Array.isArray(ath.tests)) ath.tests = [];
  ath.tests.push(nt);
  state.activeTestId = nt.id;
  persist();
  document.getElementById("newTestModal")?.classList.add("hidden");
  setSubTab("data");
  renderHeaderAndTabs();
}


// ==============================================================================
// CLOUD SYNC UI & REALTIME MERGE
// ==============================================================================
function formatTimeHhMmSs(ts) {
  if (!ts) return "–";
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "–";
  return d.toLocaleTimeString("da-DK", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function updateCloudConfigParsedBadge(rawInputText = null) {
  const pill = document.getElementById("cloudConfigParsedPill");
  if (!pill) return;
  const raw = rawInputText !== null
    ? rawInputText
    : (document.getElementById("cloudFirebaseConfigInput")?.value ?? getCloudState()?.config?.firebaseConfigRaw ?? "");
  const parsed = parseFirebaseConfigInput(raw) || (rawInputText === null ? getCloudState()?.config?.firebaseConfig : null);
  if (parsed?.projectId) {
    pill.className = "badge badge-success";
    pill.textContent = `✓ ${parsed.projectId}`;
  } else {
    pill.className = "badge badge-warning";
    pill.textContent = "Mangler konfiguration";
  }
}

function updateCloudUiIndicator(cloudSnap) {
  const dot = document.getElementById("cloudStatusDot");
  const btn = document.getElementById("openCloudModalBtn");
  const banner = document.getElementById("cloudModalStatusBanner");
  const signedInTxt = document.getElementById("cloudAuthUserText");
  const loginBtn = document.getElementById("cloudGoogleSignInBtn");
  const logoutBtn = document.getElementById("cloudGoogleSignOutBtn");

  const st = cloudSnap.status || "local";
  const isErr = st === "error";
  const isOffline = st === "offline";
  const isOn = st === "online";
  const isSync = st === "syncing" || st === "auth_required";
  const cleanMsg = stripEmailsFromText(cloudSnap.message);

  if (dot) {
    dot.className = "cloud-status-dot";
    if (isOn) dot.classList.add("online");
    else if (isOffline) dot.classList.add("offline");
    else if (isSync) dot.classList.add("syncing");
    else if (isErr) dot.classList.add("error");
  }
  if (btn) {
    btn.title = `${cleanMsg} — Klik for Generelle indstillinger (Cloud & Logo)`;
    btn.classList.toggle("is-online", isOn);
    btn.classList.toggle("is-offline", isOffline);
    btn.classList.toggle("is-error", isErr);
  }
  if (banner) {
    const icon = isOn ? "🟢" : isOffline ? "🟡" : isErr ? "🔴" : st === "local" ? "⚪" : "🟠";
    const pingSuffix = isOn && cloudSnap.telemetry?.pingMs ? ` · ${cloudSnap.telemetry.pingMs} ms` : "";
    banner.className = `cloud-status-pill ${isOn ? "st-online" : isOffline ? "st-offline" : isErr ? "st-error" : "st-local"}`;
    banner.textContent = `${icon} ${cleanMsg}${pingSuffix}`;
  }
  if (signedInTxt) {
    signedInTxt.textContent = cloudSnap.user?.email
      ? `Logget ind som: ${cloudSnap.user.email}`
      : "Ikke logget ind med Google endnu";
  }
  if (loginBtn && logoutBtn) {
    loginBtn.classList.toggle("hidden", Boolean(cloudSnap.user));
    logoutBtn.classList.toggle("hidden", !cloudSnap.user);
  }

  // Update Visual Cloud Dashboard inside #settingsTabCloud
  const hero = document.getElementById("cloudVisualHero");
  if (hero) {
    hero.className = `cloud-hero-card mb-12 ${isOn ? "is-online" : isOffline ? "is-offline" : isErr ? "is-error" : isSync ? "is-syncing" : "is-local"}`;
    const headline = document.getElementById("cloudHeroHeadline");
    const subtext = document.getElementById("cloudHeroSubtext");
    const projBadge = document.getElementById("cloudHeroProjectBadge");
    const pingValEl = document.getElementById("cloudTelePingVal");
    const pingQualEl = document.getElementById("cloudTelePingQuality");
    const sparkEl = document.getElementById("cloudPingSparkBars");
    const docsValEl = document.getElementById("cloudTeleDocsVal");
    const wsSubEl = document.getElementById("cloudTeleWorkspaceSub");
    const lastSyncEl = document.getElementById("cloudTeleLastSyncVal");
    const connSpdEl = document.getElementById("cloudTeleConnectSpeedSub");
    const transValEl = document.getElementById("cloudTeleTransportVal");
    const transSubEl = document.getElementById("cloudTeleTransportSub");

    const cfg = cloudSnap.config || {};
    const tel = cloudSnap.telemetry || {};
    const projId = cfg.firebaseConfig?.projectId || "";

    if (headline) {
      headline.textContent = isOn
        ? "Forbundet til Firebase Cloud"
        : isOffline
        ? "Offline-tilstand (gemmer lokalt)"
        : isErr
        ? "Forbindelsesfejl"
        : st === "auth_required"
        ? "Afventer Google-login"
        : st === "syncing"
        ? "Synkroniserer med skyen..."
        : "Kun lokal lagring";
    }
    if (subtext) {
      subtext.textContent = cleanMsg;
    }
    if (projBadge) {
      if (projId && cfg.enabled) {
        projBadge.textContent = projId;
        projBadge.classList.remove("hidden");
      } else {
        projBadge.classList.add("hidden");
      }
    }

    // Tile 1: Ping + quality pill + mini latency sparkbars
    const pMs = tel.pingMs;
    if (pingValEl) {
      pingValEl.textContent = typeof pMs === "number" && cfg.enabled ? `${pMs} ms` : (cfg.enabled ? "Klar" : "–");
    }
    if (pingQualEl) {
      if (typeof pMs === "number" && cfg.enabled) {
        if (pMs <= 140) {
          pingQualEl.className = "cloud-ping-quality q-fast";
          pingQualEl.textContent = "Lynhurtig";
        } else if (pMs <= 350) {
          pingQualEl.className = "cloud-ping-quality q-good";
          pingQualEl.textContent = "Stabil";
        } else {
          pingQualEl.className = "cloud-ping-quality q-slow";
          pingQualEl.textContent = "Høj svartid";
        }
      } else {
        pingQualEl.className = "cloud-ping-quality";
        pingQualEl.textContent = cfg.enabled ? "Klik Test Ping" : "";
      }
    }
    if (sparkEl) {
      const hist = Array.isArray(tel.pingHistory) && tel.pingHistory.length ? tel.pingHistory : [];
      if (!hist.length || !cfg.enabled) {
        sparkEl.innerHTML = Array.from({ length: 8 }, () => `<span class="c-spark-bar is-idle" style="height:28%;"></span>`).join("");
      } else {
        const padded = [...Array(Math.max(0, 8 - hist.length)).fill(null), ...hist.slice(-8)];
        sparkEl.innerHTML = padded.map((val) => {
          if (val === null) return `<span class="c-spark-bar is-idle" style="height:24%;"></span>`;
          // Visual height: faster ping = taller green signal bar, or proportional latency bar with clear color!
          const pct = Math.max(25, Math.min(100, Math.round(100 - Math.min(500, val) * 0.13)));
          const colCls = val <= 160 ? "is-fast" : val <= 360 ? "is-med" : "is-slow";
          return `<span class="c-spark-bar ${colCls}" style="height:${pct}%;" title="${val} ms"></span>`;
        }).join("");
      }
    }

    // Tile 2: Remote athlete count & Workspace ID
    if (docsValEl) {
      docsValEl.textContent = typeof tel.remoteAthleteCount === "number" && cfg.enabled
        ? `${tel.remoteAthleteCount} udøvere`
        : "–";
    }
    if (wsSubEl) {
      wsSubEl.textContent = cfg.enabled ? `Lab: ${cfg.workspaceId || "vo2-testcenter-default"}` : "Slået fra";
    }

    // Tile 3: Last synced timestamp & initial connect speed
    if (lastSyncEl) {
      lastSyncEl.textContent = tel.lastSyncAt && cfg.enabled ? formatTimeHhMmSs(tel.lastSyncAt) : "–";
    }
    if (connSpdEl) {
      if (cfg.enabled && tel.connectDurationMs) {
        connSpdEl.textContent = `Opstart: ${(tel.connectDurationMs / 1000).toFixed(2)}s${tel.fromLocalCacheFirst ? " (lyn-cache)" : ""}`;
      } else {
        connSpdEl.textContent = cfg.enabled ? "Live lytter aktiv" : "Kun lokal IndexedDB";
      }
    }

    // Tile 4: Transport mode
    const isForcedLp = Boolean(cfg.forceLongPolling);
    if (transValEl) {
      transValEl.textContent = isForcedLp ? "Long-Polling" : "Hurtig Auto";
    }
    if (transSubEl) {
      transSubEl.textContent = isForcedLp ? "Firewall-sikret HTTP" : "WebChannel + Lokal Cache";
    }
  }

  updateCloudConfigParsedBadge();
}

function updateFirestoreRulesPreview() {
  const pre = document.getElementById("cloudRulesPreview");
  if (!pre) return;
  const reqAuth = document.getElementById("cloudRequireAuthToggle")?.checked;
  const emailsRaw = document.getElementById("cloudAllowedEmailsInput")?.value || "";
  const emails = emailsRaw.split(/[,;\n]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
  const wsId = (document.getElementById("cloudWorkspaceInput")?.value || "vo2-testcenter-default").trim().replace(/[^a-zA-Z0-9_-]/g, "_");

  const hostAuthExpr = reqAuth && emails.length > 0
    ? `request.auth != null && request.auth.token.email in [${emails.map((e) => `"${e}"`).join(", ")}]`
    : reqAuth
    ? "request.auth != null"
    : "true";

  pre.textContent = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /vo2_workspaces/${wsId}/{document=**} {
      allow read, write: if ${hostAuthExpr};
    }
${buildFirestoreLiveCaptureRuleSnippet(hostAuthExpr)}
  }
}`;
}

function updateTrashCountBadge() {
  ensureLabSettings(state);
  const total = (state.trash?.athletes?.length || 0) + (state.trash?.tests?.length || 0);
  const b = document.getElementById("settingsTrashCountBadge");
  if (b) {
    b.textContent = String(total);
    b.className = `badge ${total > 0 ? "badge-warning" : "badge-neutral"}`;
  }
}

function renderTrashTabContent() {
  ensureLabSettings(state);
  updateTrashCountBadge();
  const box = document.getElementById("trashListContainer");
  if (!box) return;

  const trashedAthletes = state.trash.athletes || [];
  const trashedTests = state.trash.tests || [];

  if (!trashedAthletes.length && !trashedTests.length) {
    box.innerHTML = `<p class="help-text">Papirkurven er tom.</p>`;
    return;
  }

  const trashLimit = box._showAllTrash ? Infinity : 50;
  const shownAth = trashedAthletes.slice(0, trashLimit);
  const shownTests = trashedTests.slice(0, trashLimit);
  const hiddenTrashTotal = (trashedAthletes.length - shownAth.length) + (trashedTests.length - shownTests.length);

  const athHtml = trashedAthletes.length
    ? `
      <div class="mb-12">
        <strong style="display:block;margin-bottom:6px;">Slettede brugere (${trashedAthletes.length})</strong>
        <div style="display:flex;flex-direction:column;gap:6px;">
          ${shownAth.map((item) => {
            const pName = item.athlete?.profile?.name || "Udøver";
            const tCnt = (item.athlete?.tests || []).length;
            return `
              <div class="user-list-item">
                <div>
                  <strong>${esc(pName)}</strong>
                  <span class="help-text"> · ${tCnt} test(s) · Slettet ${esc(String(item.deletedAt || "").slice(0, 10))}</span>
                </div>
                <div class="btn-group">
                  <button type="button" class="btn btn-primary btn-sm restore-trash-ath-btn" data-tid="${esc(item.trashId)}">Gendan</button>
                  <button type="button" class="btn btn-danger btn-sm purge-trash-ath-btn" data-tid="${esc(item.trashId)}">Slet helt</button>
                </div>
              </div>`;
          }).join("")}
        </div>
      </div>`
    : "";

  const testHtml = trashedTests.length
    ? `
      <div>
        <strong style="display:block;margin-bottom:6px;">Slettede tests (${trashedTests.length})</strong>
        <div style="display:flex;flex-direction:column;gap:6px;">
          ${shownTests.map((item) => {
            const tLbl = item.test?.label || "Test";
            const tDate = item.test?.date || "";
            return `
              <div class="user-list-item">
                <div>
                  <strong>${esc(tLbl)}</strong>
                  <span class="help-text"> · Udøver: ${esc(item.athleteName || "Udøver")}${tDate ? ` · ${esc(tDate)}` : ""}</span>
                </div>
                <div class="btn-group">
                  <button type="button" class="btn btn-primary btn-sm restore-trash-test-btn" data-tid="${esc(item.trashId)}">Gendan</button>
                  <button type="button" class="btn btn-danger btn-sm purge-trash-test-btn" data-tid="${esc(item.trashId)}">Slet helt</button>
                </div>
              </div>`;
          }).join("")}
        </div>
      </div>`
    : "";

  const moreTrashHtml = hiddenTrashTotal > 0
    ? `<div class="mt-8"><button type="button" id="trashShowAllItemsBtn" class="btn btn-secondary btn-xs">Vis resterende ${hiddenTrashTotal} elementer i papirkurven</button></div>`
    : "";

  box.innerHTML = athHtml + testHtml + moreTrashHtml;
  document.getElementById("trashShowAllItemsBtn")?.addEventListener("click", () => {
    box._showAllTrash = true;
    renderTrashTabContent();
  });

  if (!box._trashDelegatedBound) {
    box._trashDelegatedBound = true;
    box.addEventListener("click", (e) => {
      const rAthBtn = e.target.closest(".restore-trash-ath-btn");
      if (rAthBtn) {
        const idx = state.trash.athletes.findIndex((x) => x.trashId === rAthBtn.dataset.tid);
        if (idx === -1) return;
        const [restoredEntry] = state.trash.athletes.splice(idx, 1);
        const athObj = restoredEntry.athlete;
        if (athObj?.id) {
          unmarkAthleteDeleted(athObj.id);
          state.deletedIds.athletes = (state.deletedIds.athletes || []).filter((id) => String(id) !== String(athObj.id));
          if (state.deletedTimestamps?.athletes) delete state.deletedTimestamps.athletes[String(athObj.id)];
          const existingIdx = state.athletes.findIndex((a) => a.id === athObj.id);
          if (existingIdx >= 0) state.athletes[existingIdx] = athObj;
          else state.athletes.push(athObj);
          athObj.updatedAt = Date.now();
          state.activeAthleteId = athObj.id;
          state.activeTestId = athObj.tests?.[0]?.id || "";
        }
        persist({ athleteIds: athObj?.id ? [athObj.id] : [], testId: null, syncMeta: true });
        refreshAutocompleteDatalists();
        renderHeaderAndTabs();
        renderTrashTabContent();
        if (usersPageOpen) renderUsersViewNow();
        return;
      }

      const pAthBtn = e.target.closest(".purge-trash-ath-btn");
      if (pAthBtn) {
        const idx = state.trash.athletes.findIndex((x) => x.trashId === pAthBtn.dataset.tid);
        if (idx === -1) return;
        if (!confirm("Slet denne bruger permanent? Det kan ikke fortrydes.")) return;
        state.trash.athletes.splice(idx, 1);
        persist({ athleteIds: [], syncMeta: true });
        renderTrashTabContent();
        return;
      }

      const rTestBtn = e.target.closest(".restore-trash-test-btn");
      if (rTestBtn) {
        const idx = state.trash.tests.findIndex((x) => x.trashId === rTestBtn.dataset.tid);
        if (idx === -1) return;
        const [restoredEntry] = state.trash.tests.splice(idx, 1);
        const tObj = restoredEntry.test;
        if (tObj) {
          if (tObj.id) {
            state.deletedIds.tests = (state.deletedIds.tests || []).filter((id) => String(id) !== String(tObj.id));
            if (state.deletedTimestamps?.tests) delete state.deletedTimestamps.tests[String(tObj.id)];
          }
          const targetAth = state.athletes.find((a) => a.id === restoredEntry.athleteId) || getActiveAthlete();
          if (targetAth) {
            if (!Array.isArray(targetAth.tests)) targetAth.tests = [];
            tObj.updatedAt = Date.now();
            if (!targetAth.tests.some((x) => x.id === tObj.id)) targetAth.tests.push(tObj);
            state.activeAthleteId = targetAth.id;
            state.activeTestId = tObj.id;
          }
        }
        persist({ athleteIds: [state.activeAthleteId].filter(Boolean), testId: tObj?.id || null, syncMeta: true });
        renderHeaderAndTabs();
        renderTrashTabContent();
        if (usersPageOpen) renderUsersViewNow();
        return;
      }

      const pTestBtn = e.target.closest(".purge-trash-test-btn");
      if (pTestBtn) {
        const idx = state.trash.tests.findIndex((x) => x.trashId === pTestBtn.dataset.tid);
        if (idx === -1) return;
        if (!confirm("Slet denne test permanent? Det kan ikke fortrydes.")) return;
        state.trash.tests.splice(idx, 1);
        persist({ athleteIds: [], syncMeta: true });
        renderTrashTabContent();
      }
    });
  }
}


async function refreshStorageStatsBanner() {
  const el = document.getElementById("idbStorageStatsBadge");
  if (!el) return;
  try {
    const st = await getStorageStats();
    const totalTests = (state.athletes || []).reduce((sum, a) => sum + ((a.tests || []).length), 0);
    const fmtMb = (bytes) => (typeof bytes === "number" && bytes >= 0 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : null);
    const usedTxt = fmtMb(st.usageBytes);
    const quotaTxt = st.quotaBytes ? (st.quotaBytes >= 1024 ** 3 ? `${(st.quotaBytes / (1024 ** 3)).toFixed(1)} GB` : fmtMb(st.quotaBytes)) : null;
    const capPart = usedTxt && quotaTxt ? ` · Brugt: ${usedTxt} af ${quotaTxt}` : (usedTxt ? ` · Brugt: ${usedTxt}` : "");

    const cloudEnabled = Boolean(getCloudState()?.config?.enabled);
    const cloudCheck = cloudEnabled ? inspectCloudPayloadSizes(state) : { level: "ok", warnings: [], largestAthlete: null };
    const allWarnings = [...(st.health?.warnings || []), ...(cloudCheck.warnings || [])];
    const isCrit = st.health?.level === "critical" || cloudCheck.level === "critical";
    const isWarn = !isCrit && (st.health?.level === "warning" || cloudCheck.level === "warning");

    const maxCloudPart = cloudEnabled && cloudCheck.largestAthlete
      ? ` · Største Cloud-dok: ${(cloudCheck.largestAthlete.bytes / 1024).toFixed(0)} KB / 1024 KB`
      : "";

    const icon = isCrit ? "🔴" : isWarn ? "🟡" : "🟢";
    const pillCls = isCrit ? "st-error" : isWarn ? "st-offline" : "st-online";
    el.className = `cloud-status-pill ${pillCls} mb-8`;
    const warnSuffix = allWarnings.length ? ` — ⚠ ${allWarnings[0]}` : "";
    el.textContent = `${icon} Primært lager: ${st.engine} (${(state.athletes || []).length} udøvere · ${totalTests} tests${capPart}${maxCloudPart})${warnSuffix}`;
    el.title = allWarnings.length ? allWarnings.join("\n") : "Lagerkapacitet er sund";
  } catch {
    el.className = "cloud-status-pill st-online mb-8";
    el.textContent = "🟢 Primært lager: IndexedDB";
  }
}

function switchGeneralSettingsTab(tabName) {
  const validTab = ["backup", "branding", "cloud", "trash"].includes(tabName) ? tabName : "branding";
  document.querySelectorAll(".settings-tab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.settab === validTab);
  });
  document.getElementById("settingsTabBackup")?.classList.toggle("hidden", validTab !== "backup");
  document.getElementById("settingsTabBranding")?.classList.toggle("hidden", validTab !== "branding");
  document.getElementById("settingsTabCloud")?.classList.toggle("hidden", validTab !== "cloud");
  document.getElementById("settingsTabTrash")?.classList.toggle("hidden", validTab !== "trash");

  if (validTab === "backup") {
    const rawDetails = document.getElementById("rawJsonTransferDetails");
    const jsonAreaEl = document.getElementById("jsonTransferArea");
    if (rawDetails && !rawDetails.open && jsonAreaEl) {
      jsonAreaEl.value = "";
    }
    refreshStorageStatsBanner();
    refreshLocalBackupReminderUi();
  } else if (validTab === "cloud") {
    refreshCloudDefaultWsWarning();
    // Instantaneous UI update — Firestore ping ONLY runs when user explicitly clicks "⚡ Test Ping"!
    updateCloudUiIndicator(getCloudState());
  } else if (validTab === "trash") {
    renderTrashTabContent();
  }
}

function refreshBrandingSettingsPreview() {
  const br = state.labSettings?.branding || {};
  const eff = getEffectiveReportLogo();
  const prevImg = document.getElementById("brandLogoPreviewImg");
  const emptyHint = document.getElementById("brandLogoEmptyHint");
  const badge = document.getElementById("brandLogoSourceBadge");
  const showToggle = document.getElementById("brandShowLogoToggle");
  if (prevImg) {
    if (eff.src) {
      prevImg.src = eff.src;
      prevImg.classList.remove("hidden");
      prevImg.style.opacity = br.showLogoOnReport === false ? "0.35" : "1";
    } else {
      prevImg.removeAttribute("src");
      prevImg.classList.add("hidden");
    }
  }
  if (emptyHint) {
    emptyHint.classList.toggle("hidden", Boolean(eff.src));
  }
  if (badge) badge.textContent = eff.sourceLabel;
  if (showToggle) showToggle.checked = br.showLogoOnReport !== false;
  const exToggle = document.getElementById("settingsShowExamplesToggle");
  if (exToggle) exToggle.checked = state.labSettings?.showExamples !== false;
}

function openCloudSettingsModal(defaultTab = null) {
  const cloudSnap = getCloudState();
  const isFirestoreWorking = Boolean(cloudSnap?.config?.enabled) && cloudSnap?.status === "online";
  const resolvedTab = defaultTab || (isFirestoreWorking ? "backup" : "branding");
  const snap = getCloudState();
  const cfg = snap.config;
  const modal = document.getElementById("cloudSettingsModal");
  if (!modal) return;

  refreshBrandingSettingsPreview();
  switchGeneralSettingsTab(resolvedTab);
  updateTrashCountBadge();

  const enToggle = document.getElementById("cloudEnableToggle");
  const lpToggle = document.getElementById("cloudForceLongPollingToggle");
  const reqToggle = document.getElementById("cloudRequireAuthToggle");
  const wsInp = document.getElementById("cloudWorkspaceInput");
  const emailsInp = document.getElementById("cloudAllowedEmailsInput");
  const fbInp = document.getElementById("cloudFirebaseConfigInput");
  const authBox = document.getElementById("cloudAuthBox");
  const cfgDetails = document.getElementById("cloudConfigDetailsBox");

  if (enToggle) enToggle.checked = Boolean(cfg.enabled);
  if (lpToggle) lpToggle.checked = Boolean(cfg.forceLongPolling);
  if (reqToggle) reqToggle.checked = Boolean(cfg.requireGoogleAuth);
  if (wsInp) wsInp.value = cfg.workspaceId || "vo2-testcenter-default";
  if (emailsInp) emailsInp.value = cfg.allowedEmails || "";
  if (fbInp) fbInp.value = cfg.firebaseConfigRaw || (cfg.firebaseConfig ? JSON.stringify(cfg.firebaseConfig, null, 2) : "");
  if (authBox) authBox.classList.toggle("hidden", !cfg.requireGoogleAuth);
  if (cfgDetails) {
    // Collapse raw config code block automatically once valid config is saved so UI stays super sleek!
    cfgDetails.open = !Boolean(cfg.firebaseConfig?.projectId);
  }

  updateCloudUiIndicator(snap);
  updateFirestoreRulesPreview();
  refreshCloudDefaultWsWarning();
  refreshLocalBackupReminderUi();
  modal.classList.remove("hidden");
}

function isUserActivelyTypingInWorkspace() {
  const el = document.activeElement;
  if (!el || el === document.body) return false;
  const tag = (el.tagName || "").toUpperCase();
  if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") return false;
  return Boolean(document.getElementById("workspaceMain")?.contains(el));
}

function isUserInteractingWithUsersPage() {
  const el = document.activeElement;
  if (!el || el === document.body) return false;
  const tag = (el.tagName || "").toUpperCase();
  if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") return false;
  return Boolean(document.getElementById("usersPageSection")?.contains(el));
}

function stripTimestampsForComparison(ath) {
  if (!ath) return "";
  const copy = {
    ...ath,
    updatedAt: 0,
    tests: (ath.tests || []).map((t) => ({ ...t, updatedAt: 0 }))
  };
  return JSON.stringify(copy);
}

function mergeStepsPreservingMeasurements(primarySteps = [], secondarySteps = [], { primaryIsNewer = false, isMaxPhase = false, isCycling = false } = {}) {
  if (!Array.isArray(primarySteps) || !primarySteps.length) {
    return primaryIsNewer ? [] : (Array.isArray(secondarySteps) ? secondarySteps : []);
  }
  if (!Array.isArray(secondarySteps) || !secondarySteps.length) {
    return primarySteps;
  }

  const usedSecIds = new Set();
  const merged = primarySteps.map((ps, idx) => {
    let sec = ps?.id ? secondarySteps.find((s) => s?.id === ps.id) : null;
    if (!sec && secondarySteps[idx]) {
      const pInt = Number(ps?.intensity);
      const sInt = Number(secondarySteps[idx]?.intensity);
      if (!Number.isFinite(pInt) || !Number.isFinite(sInt) || Math.abs(pInt - sInt) < 0.01) {
        sec = secondarySteps[idx];
      }
    }
    if (!sec) return ps;
    if (sec.id) usedSecIds.add(sec.id);

    const out = { ...ps };
    if (isMaxPhase && isCycling && !out.userEnteredIntensity) {
      out.intensity = null;
      out.inclineOrWkg = null;
    }

    if ((out.lactate === null || out.lactate === undefined) && sec.lactate !== null && sec.lactate !== undefined && !out.lactateCleared && !primaryIsNewer) {
      out.lactate = sec.lactate;
    }
    if ((out.hr === null || out.hr === undefined) && sec.hr !== null && sec.hr !== undefined && !out.hrCleared && !primaryIsNewer) {
      out.hr = sec.hr;
    }
    if ((out.cadence === null || out.cadence === undefined) && sec.cadence !== null && sec.cadence !== undefined && !out.cadenceCleared && !primaryIsNewer) {
      out.cadence = sec.cadence;
    }
    if (isMaxPhase && isCycling && !primaryIsNewer && !out.userEnteredIntensity && sec.userEnteredIntensity && sec.intensity) {
      out.intensity = sec.intensity;
      out.userEnteredIntensity = true;
      out.inclineOrWkg = sec.inclineOrWkg ?? out.inclineOrWkg;
    }
    if (!out.endTime && sec.endTime && !out.endCleared && !primaryIsNewer) out.endTime = sec.endTime;
    if (!out.startTime && sec.startTime && !out.startCleared && !primaryIsNewer) out.startTime = sec.startTime;
    if ((out.vo2Lmin === null || out.vo2Lmin === undefined) && typeof sec.vo2Lmin === "number" && !out.vo2Cleared && !primaryIsNewer) {
      out.fromRow = out.fromRow ?? sec.fromRow;
      out.toRow = out.toRow ?? sec.toRow;
      out.vo2Lmin = sec.vo2Lmin;
      out.veLmin = out.veLmin ?? sec.veLmin;
      out.rf = out.rf ?? sec.rf;
      out.cvVo2Pct = out.cvVo2Pct ?? sec.cvVo2Pct;
    }
    if ((out.vco2Lmin === null || out.vco2Lmin === undefined) && typeof sec.vco2Lmin === "number" && !out.vco2Cleared && !primaryIsNewer) {
      out.vco2Lmin = sec.vco2Lmin;
    }
    if ((out.rq === null || out.rq === undefined) && typeof out.vo2Lmin === "number" && out.vo2Lmin > 0 && typeof out.vco2Lmin === "number" && out.vco2Lmin > 0) {
      out.rq = +(out.vco2Lmin / out.vo2Lmin).toFixed(3);
    } else if ((out.rq === null || out.rq === undefined) && typeof sec.rq === "number" && !primaryIsNewer) {
      out.rq = sec.rq;
    }
    return out;
  });

  if (!primaryIsNewer && secondarySteps.length > primarySteps.length) {
    for (let k = primarySteps.length; k < secondarySteps.length; k++) {
      const extra = secondarySteps[k];
      if (extra && (!extra.id || !usedSecIds.has(extra.id)) && extra.lactate !== null && extra.lactate !== undefined) {
        merged.push({ ...extra });
      }
    }
  }
  return merged;
}

function countRecordedLactates(t) {
  if (!t) return 0;
  const stepLacs = (t.steps || []).filter((s) => typeof s?.lactate === "number" && Number.isFinite(s.lactate)).length;
  const maxLac = typeof t.maxData?.lactate === "number" && Number.isFinite(t.maxData.lactate) ? 1 : 0;
  return stepLacs + maxLac;
}

function mergeTestListsSmart(localTests = [], remoteTests = [], deletedTestIdsSet = new Set()) {
  const byId = new Map();
  for (const lt of localTests || []) {
    if (!lt?.id || deletedTestIdsSet.has(String(lt.id))) continue;
    byId.set(String(lt.id), lt);
  }
  for (const rt of remoteTests || []) {
    if (!rt?.id || deletedTestIdsSet.has(String(rt.id))) continue;
    const key = String(rt.id);
    const existing = byId.get(key);
    if (!existing) {
      byId.set(key, rt);
    } else {
      const localSeriesLen = existing.innocor?.series?.length || 0;
      const remoteSeriesLen = rt.innocor?.series?.length || 0;
      const bestInnocor = localSeriesLen >= remoteSeriesLen ? (existing.innocor || rt.innocor || null) : (rt.innocor || existing.innocor || null);
      const locMpLen = existing.maxPhase?.innocor?.series?.length || 0;
      const remMpLen = rt.maxPhase?.innocor?.series?.length || 0;
      const bestMpInnocor = locMpLen >= remMpLen ? (existing.maxPhase?.innocor || rt.maxPhase?.innocor || null) : (rt.maxPhase?.innocor || existing.maxPhase?.innocor || null);

      const lTime = Number(existing.updatedAt) || 0;
      const rTime = Number(rt.updatedAt) || 0;
      const lLacCnt = countRecordedLactates(existing);
      const rLacCnt = countRecordedLactates(rt);

      const remoteWins =
        rTime > lTime ||
        (rTime === lTime && (rLacCnt > lLacCnt || (rLacCnt === lLacCnt && remoteSeriesLen > localSeriesLen)));

      const primary = remoteWins ? rt : existing;
      const secondary = remoteWins ? existing : rt;
      const primaryIsStrictlyNewer = (remoteWins ? rTime > lTime : lTime > rTime);
      const isCyc = (primary.modality || secondary.modality) === "cycling";

      const pMx = primary.maxData || {};
      const sMx = secondary.maxData || {};
      const resolvedMaxLac = (pMx.lactateCleared || primaryIsStrictlyNewer)
        ? (pMx.lactate ?? null)
        : (pMx.lactate ?? (sMx.lactateCleared ? null : sMx.lactate) ?? null);
      const resolvedMaxInt = (pMx.intensityCleared || primaryIsStrictlyNewer)
        ? (pMx.intensity ?? null)
        : (pMx.intensity ?? (sMx.intensityCleared ? null : sMx.intensity) ?? null);
      const resolvedMaxHr = (pMx.hrCleared || primaryIsStrictlyNewer)
        ? (pMx.hr ?? null)
        : (pMx.hr ?? (sMx.hrCleared ? null : sMx.hr) ?? null);
      const resolvedMaxVo2 = (pMx.vo2Cleared || primaryIsStrictlyNewer)
        ? (pMx.vo2Lmin ?? null)
        : (pMx.vo2Lmin ?? (sMx.vo2Cleared ? null : sMx.vo2Lmin) ?? null);
      const resolvedMaxVco2 = (pMx.vco2Cleared || primaryIsStrictlyNewer)
        ? (pMx.vco2Lmin ?? null)
        : (pMx.vco2Lmin ?? (sMx.vco2Cleared ? null : sMx.vco2Lmin) ?? null);
      const resolvedMaxVe = primaryIsStrictlyNewer
        ? (pMx.veLmin ?? null)
        : (pMx.veLmin ?? sMx.veLmin ?? null);
      const resolvedMaxRq = (typeof resolvedMaxVo2 === "number" && resolvedMaxVo2 > 0 && typeof resolvedMaxVco2 === "number" && resolvedMaxVco2 > 0)
        ? +(resolvedMaxVco2 / resolvedMaxVo2).toFixed(3)
        : (primaryIsStrictlyNewer ? (pMx.rq ?? null) : (pMx.rq ?? sMx.rq ?? null));

      const winner = {
        ...secondary,
        ...primary,
        steps: mergeStepsPreservingMeasurements(primary.steps, secondary.steps, { primaryIsNewer: primaryIsStrictlyNewer, isMaxPhase: false, isCycling: isCyc }),
        sessionMetrics: {
          ...(secondary.sessionMetrics || {}),
          ...(primary.sessionMetrics || {}),
          weightKg: primaryIsStrictlyNewer ? (primary.sessionMetrics?.weightKg ?? null) : (primary.sessionMetrics?.weightKg ?? secondary.sessionMetrics?.weightKg ?? null),
          heightCm: primaryIsStrictlyNewer ? (primary.sessionMetrics?.heightCm ?? null) : (primary.sessionMetrics?.heightCm ?? secondary.sessionMetrics?.heightCm ?? null),
          measuredMaxHr: primaryIsStrictlyNewer ? (primary.sessionMetrics?.measuredMaxHr ?? null) : (primary.sessionMetrics?.measuredMaxHr ?? secondary.sessionMetrics?.measuredMaxHr ?? null),
          borgPeak: primaryIsStrictlyNewer ? (primary.sessionMetrics?.borgPeak ?? null) : (primary.sessionMetrics?.borgPeak ?? secondary.sessionMetrics?.borgPeak ?? null)
        },
        maxData: {
          ...sMx,
          ...pMx,
          lactate: resolvedMaxLac,
          intensity: resolvedMaxInt,
          hr: resolvedMaxHr,
          vo2Lmin: resolvedMaxVo2,
          vco2Lmin: resolvedMaxVco2,
          veLmin: resolvedMaxVe,
          rq: resolvedMaxRq
        },
        manualLt1: primaryIsStrictlyNewer ? (primary.manualLt1 || { enabled: false }) : (primary.manualLt1?.enabled ? primary.manualLt1 : (secondary.manualLt1?.enabled ? secondary.manualLt1 : (primary.manualLt1 || secondary.manualLt1))),
        manualLt2: primaryIsStrictlyNewer ? (primary.manualLt2 || { enabled: false }) : (primary.manualLt2?.enabled ? primary.manualLt2 : (secondary.manualLt2?.enabled ? secondary.manualLt2 : (primary.manualLt2 || secondary.manualLt2))),
        coachFeedback: primaryIsStrictlyNewer ? (primary.coachFeedback ?? "") : (String(primary.coachFeedback || "").trim() ? primary.coachFeedback : (secondary.coachFeedback || ""))
      };

      if (winner.maxPhase || bestMpInnocor) {
        const pMp = primary.maxPhase || {};
        const sMp = secondary.maxPhase || {};
        const resolvedAllOutWatt = (pMp.allOutWattCleared || primaryIsStrictlyNewer)
          ? (pMp.allOutWatt ?? null)
          : (pMp.allOutWatt ?? (sMp.allOutWattCleared ? null : sMp.allOutWatt) ?? null);
        const locSrmLen = getSrmRawCount(pMp.srmRaw);
        const secSrmLen = getSrmRawCount(sMp.srmRaw);
        const bestMpSrmRaw = primaryIsStrictlyNewer
          ? (pMp.srmRaw ?? null)
          : (locSrmLen >= secSrmLen ? (pMp.srmRaw || sMp.srmRaw || null) : (sMp.srmRaw || pMp.srmRaw || null));
        winner.maxPhase = {
          ...sMp,
          ...pMp,
          allOutWatt: resolvedAllOutWatt,
          srmAllOut: primaryIsStrictlyNewer ? (pMp.srmAllOut ?? null) : (pMp.srmAllOut || sMp.srmAllOut || null),
          srmRaw: bestMpSrmRaw,
          targetAllOutWatt: isCyc ? null : (pMp.targetAllOutWatt ?? null),
          steps: mergeStepsPreservingMeasurements(pMp.steps, sMp.steps, { primaryIsNewer: primaryIsStrictlyNewer, isMaxPhase: true, isCycling: isCyc }),
          innocor: bestMpInnocor
        };
      }
      winner.updatedAt = Math.max(lTime, rTime);
      winner.innocor = bestInnocor;
      byId.set(key, winner);
    }
  }
  return Array.from(byId.values());
}

function mergeRemoteMetaIntoState(remoteMeta) {
  if (!remoteMeta || typeof remoteMeta !== "object") return;
  ensureLabSettings(state);

  let changed = false;

  // 1. Merge Recycle Bin (Papirkurv) entries from other devices without losing richer local Innocor series
  const rTrashAthletes = Array.isArray(remoteMeta.trash?.athletes) ? remoteMeta.trash.athletes : [];
  const rTrashTests = Array.isArray(remoteMeta.trash?.tests) ? remoteMeta.trash.tests : [];

  const localTrashAthIds = new Set((state.trash.athletes || []).map((x) => x.trashId));
  for (const item of rTrashAthletes) {
    if (item?.trashId && !localTrashAthIds.has(item.trashId)) {
      // Only add to trash if this athlete wasn't already restored more recently locally
      const aid = String(item.athlete?.id || "");
      const localActive = state.athletes.find((a) => String(a.id) === aid);
      const delTime = Date.parse(item.deletedAt || "") || 0;
      if (localActive && (Number(localActive.updatedAt) || 0) > delTime) continue;

      state.trash.athletes.push(item);
      localTrashAthIds.add(item.trashId);
      changed = true;
    }
  }

  const localTrashTestIds = new Set((state.trash.tests || []).map((x) => x.trashId));
  for (const item of rTrashTests) {
    if (item?.trashId && !localTrashTestIds.has(item.trashId)) {
      const tid = String(item.test?.id || "");
      const owner = state.athletes.find((a) => String(a.id) === String(item.athleteId || ""));
      const localActiveT = owner?.tests?.find((t) => String(t.id) === tid);
      const delTime = Date.parse(item.deletedAt || "") || 0;
      if (localActiveT && (Number(localActiveT.updatedAt) || 0) > delTime) continue;

      state.trash.tests.push(item);
      localTrashTestIds.add(item.trashId);
      changed = true;
    }
  }

  // 2. Sync deletedIds & deletedTimestamps across devices (respecting any local item restored/re-imported after deletion, even if Trash was emptied!)
  const remoteDelAth = Array.isArray(remoteMeta.deletedIds?.athletes) ? remoteMeta.deletedIds.athletes.map(String) : [];
  const remoteDelTests = Array.isArray(remoteMeta.deletedIds?.tests) ? remoteMeta.deletedIds.tests.map(String) : [];
  const remoteAthTs = remoteMeta.deletedTimestamps?.athletes || {};
  const remoteTestTs = remoteMeta.deletedTimestamps?.tests || {};
  let localRestoredOverridesRemote = false;

  const curDelAthSet = new Set((state.deletedIds.athletes || []).map(String));
  for (const dId of remoteDelAth) {
    if (!curDelAthSet.has(dId)) {
      const localActive = state.athletes.find((a) => String(a.id) === dId);
      const matchingTrash =
        state.trash.athletes.find((tr) => String(tr.athlete?.id) === dId) ||
        rTrashAthletes.find((tr) => String(tr.athlete?.id) === dId);
      const delTime = Number(remoteAthTs[dId]) || Date.parse(matchingTrash?.deletedAt || "") || 0;
      const locUpd = Number(localActive?.updatedAt) || 0;
      if (localActive && delTime > 0 && locUpd > delTime) {
        // Locally restored / JSON-reimported more recently than the deletion timestamp!
        unmarkAthleteDeleted(dId);
        localRestoredOverridesRemote = true;
        continue;
      }
      curDelAthSet.add(dId);
      if (delTime > 0) state.deletedTimestamps.athletes[dId] = delTime;
      changed = true;
    } else if (Number(remoteAthTs[dId]) > 0 && !state.deletedTimestamps.athletes[dId]) {
      state.deletedTimestamps.athletes[dId] = Number(remoteAthTs[dId]);
    }
  }
  state.deletedIds.athletes = Array.from(curDelAthSet);

  const curDelTestSet = new Set((state.deletedIds.tests || []).map(String));
  for (const tId of remoteDelTests) {
    if (!curDelTestSet.has(tId)) {
      const delTime = Number(remoteTestTs[tId]) || 0;
      let locTestUpd = 0;
      for (const a of state.athletes) {
        const foundT = (a.tests || []).find((t) => String(t.id) === tId);
        if (foundT) { locTestUpd = Number(foundT.updatedAt) || Number(a.updatedAt) || 0; break; }
      }
      if (locTestUpd > 0 && delTime > 0 && locTestUpd > delTime) {
        localRestoredOverridesRemote = true;
        continue;
      }
      curDelTestSet.add(tId);
      if (delTime > 0) state.deletedTimestamps.tests[tId] = delTime;
      changed = true;
    }
  }
  state.deletedIds.tests = Array.from(curDelTestSet);

  if (localRestoredOverridesRemote) {
    queueCloudSync({ syncMeta: true, state, delayMs: 250 });
  }

  // 3. Remove any active local athletes or tests that are now marked deleted
  const beforeAthLen = state.athletes.length;
  state.athletes = state.athletes.filter((a) => !curDelAthSet.has(String(a.id)));
  if (state.athletes.length !== beforeAthLen) changed = true;

  for (const ath of state.athletes) {
    const beforeTLen = (ath.tests || []).length;
    if (beforeTLen > 0) {
      ath.tests = ath.tests.filter((t) => !curDelTestSet.has(String(t.id)));
      if (ath.tests.length !== beforeTLen) changed = true;
    }
  }

  if (state.athletes.length === 0) {
    const freshId = `ath_${Date.now()}`;
    const freshTest = createTestOption("running", "run_submax_to_max", 1, { weightKg: null, heightCm: null }, null, state.labSettings);
    state.athletes = [{ id: freshId, updatedAt: Date.now(), profile: { name: "Ny udøver", dob: "", sex: "Mand", category: "", groupTag: "" }, tests: [freshTest] }];
    state.activeAthleteId = freshId;
    state.activeTestId = freshTest.id;
    changed = true;
  }

  if (changed) {
    const activeAth = getActiveAthlete();
    if (activeAth) {
      state.activeAthleteId = activeAth.id;
      if (!activeAth.tests?.some((t) => t.id === state.activeTestId)) {
        state.activeTestId = activeAth.tests?.[0]?.id || "";
      }
    }
    persist(true);
    renderHeaderAndTabs();
    const trashTabOpen = !document.getElementById("settingsTabTrash")?.classList.contains("hidden");
    if (trashTabOpen) renderTrashTabContent();
    if (usersPageOpen) {
      if (!isUserInteractingWithUsersPage()) renderUsersViewNow();
    } else if (testsHubPageOpen) renderTestsHubNow();
    else if (labPageOpen) renderLabPageNow();
    else if (!isUserActivelyTypingInWorkspace()) renderActivePanel();
  }
}

function mergeRemoteAthletesIntoState(remoteAthletes) {
  ensureLabSettings(state);
  syncDeletedIdsFromState(state);
  let changed = false;
  let activeAthleteContentChanged = false;
  const currentActiveAthId = String(getActiveAthlete()?.id || "");

  const trashedIds = new Set((state.trash?.athletes || []).map((tr) => String(tr.athlete?.id || "")).filter(Boolean));
  const deletedAthIds = new Set((state.deletedIds?.athletes || []).map((id) => String(id)));
  const deletedTestIds = new Set((state.deletedIds?.tests || []).map((id) => String(id)));

  for (const rAth of remoteAthletes) {
    const rId = String(rAth?.id || "");
    if (!rId || trashedIds.has(rId) || deletedAthIds.has(rId)) continue;

    const cleanRemoteTests = (rAth.tests || []).filter((t) => !deletedTestIds.has(String(t?.id || "")));
    const localIdx = state.athletes.findIndex((a) => String(a.id) === rId);

    if (localIdx === -1) {
      state.athletes.push({
        ...rAth,
        updatedAt: Number(rAth.updatedAt) || 0,
        tests: cleanRemoteTests
      });
      changed = true;
    } else {
      const localAth = state.athletes[localIdx];
      const mergedTests = mergeTestListsSmart(localAth.tests || [], cleanRemoteTests, deletedTestIds);
      const rTime = Number(rAth.updatedAt) || 0;
      const lTime = Number(localAth.updatedAt) || 0;
      const mergedProfile = rTime > lTime
        ? { ...(localAth.profile || {}), ...(rAth.profile || {}) }
        : { ...(rAth.profile || {}), ...(localAth.profile || {}) };

      const nextAth = {
        ...localAth,
        ...rAth,
        profile: mergedProfile,
        tests: mergedTests,
        updatedAt: Math.max(lTime, rTime)
      };

      if (stripTimestampsForComparison(localAth) !== stripTimestampsForComparison(nextAth)) {
        state.athletes[localIdx] = nextAth;
        changed = true;
        if (rId === currentActiveAthId) activeAthleteContentChanged = true;
      } else if (nextAth.updatedAt > lTime) {
        // Quietly sync timestamp without triggering a DOM rebuild
        localAth.updatedAt = nextAth.updatedAt;
        saveState(state);
      }
    }
  }

  if (changed) {
    const activeAth = getActiveAthlete();
    if (activeAth && !activeAth.tests?.some((t) => t.id === state.activeTestId)) {
      state.activeTestId = activeAth.tests?.[0]?.id || "";
    }
    persist(true); // save locally without echoing right back to cloud
    renderHeaderAndTabs();
    if (usersPageOpen) {
      if (!isUserInteractingWithUsersPage()) renderUsersViewNow();
    } else if (testsHubPageOpen) {
      renderTestsHubNow();
    } else if (labPageOpen) {
      renderLabPageNow();
    } else if (activeAthleteContentChanged && !isUserActivelyTypingInWorkspace()) {
      renderActivePanel();
    }
  }
}

function bindEvents() {
  // Multi-Window / Multi-Tab Sync on the SAME computer:
  // Absorbs edits made in another browser window/tab without changing THIS window's active athlete or test!
  onCrossTabStorageUpdate((incoming) => {
    if (!incoming || !Array.isArray(incoming.athletes)) return;
    const myActiveAthId = state.activeAthleteId;
    const myActiveTestId = state.activeTestId;
    if (incoming.labSettings) {
      state.labSettings = { ...state.labSettings, ...incoming.labSettings };
    }
    mergeRemoteAthletesIntoState(incoming.athletes);
    // Strictly keep this window's own selected athlete & test!
    if (myActiveAthId && state.athletes.some((a) => a.id === myActiveAthId)) {
      state.activeAthleteId = myActiveAthId;
      const myAth = state.athletes.find((a) => a.id === myActiveAthId);
      if (myActiveTestId && myAth?.tests?.some((t) => t.id === myActiveTestId)) {
        state.activeTestId = myActiveTestId;
      }
    }
    saveTabActiveSelection(state.activeAthleteId, state.activeTestId);
    renderHeaderAndTabs();
  });

  const searchInp = document.getElementById("athleteSearchInput");
  const ddMenu = document.getElementById("athleteDropdownMenu");
  const ddBtn = document.getElementById("athleteDropdownToggleBtn");

  searchInp?.addEventListener("focus", () => {
    searchInp.select();
    renderAthleteDropdownMenu("");
    ddMenu?.classList.remove("hidden");
  });

  searchInp?.addEventListener("input", (e) => {
    renderAthleteDropdownMenu(e.target.value);
    ddMenu?.classList.remove("hidden");
  });

  searchInp?.addEventListener("keydown", (e) => {
    const opts = ddMenu ? Array.from(ddMenu.querySelectorAll(".athlete-dd-option")) : [];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (ddMenu?.classList.contains("hidden")) {
        renderAthleteDropdownMenu(searchInp.value);
        ddMenu.classList.remove("hidden");
      }
      const curOpts = ddMenu ? Array.from(ddMenu.querySelectorAll(".athlete-dd-option")) : [];
      if (!curOpts.length) return;
      let idx = typeof ddMenu._kbIdx === "number" ? ddMenu._kbIdx : -1;
      idx = e.key === "ArrowDown" ? (idx + 1) % curOpts.length : (idx <= 0 ? curOpts.length - 1 : idx - 1);
      ddMenu._kbIdx = idx;
      curOpts.forEach((btn, i) => btn.classList.toggle("is-kb-focus", i === idx));
      curOpts[idx]?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      ddMenu?.classList.add("hidden");
      const ath = getActiveAthlete();
      if (ath) searchInp.value = stripEmailsFromText(ath.profile?.name) || "Udøver";
      searchInp.blur();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const focusedBtn = ddMenu && !ddMenu.classList.contains("hidden")
        ? (opts[ddMenu._kbIdx] || ddMenu.querySelector(".athlete-dd-option.is-kb-focus") || ddMenu.querySelector(".athlete-dd-option[data-uid]"))
        : null;
      if (focusedBtn) {
        ddMenu?.classList.add("hidden");
        searchInp.blur();
        focusedBtn.click();
        return;
      }
      const val = searchInp.value.trim();
      if (!val) return;
      const existing = state.athletes.find((a) => (a.profile?.name || "").toLowerCase() === val.toLowerCase());
      ddMenu?.classList.add("hidden");
      searchInp.blur();
      if (existing) selectAthleteById(existing.id);
      else quickCreateAthleteAndOpenModal(val);
    }
  });

  ddBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    const isHidden = ddMenu?.classList.contains("hidden");
    if (isHidden) {
      renderAthleteDropdownMenu("");
      ddMenu?.classList.remove("hidden");
    } else {
      ddMenu?.classList.add("hidden");
    }
  });

  document.addEventListener("click", (e) => {
    if (!document.getElementById("athleteSearchBox")?.contains(e.target)) {
      ddMenu?.classList.add("hidden");
      const ath = getActiveAthlete();
      if (searchInp && ath && document.activeElement !== searchInp) {
        searchInp.value = stripEmailsFromText(ath.profile?.name) || "Udøver";
      }
    }
  });

  document.getElementById("editActiveAthleteBtn")?.addEventListener("click", () => {
    const ath = getActiveAthlete();
    if (ath) openUserFormModal(ath.id);
  });
  document.getElementById("openUsersPageBtn")?.addEventListener("click", () => toggleUsersPage());
  document.getElementById("openTestsHubBtn")?.addEventListener("click", () => toggleTestsHubPage());
  // Cloud Sync circular icon & settings modal
  document.getElementById("openCloudModalBtn")?.addEventListener("click", () => openCloudSettingsModal());

  document.querySelectorAll(".settings-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchGeneralSettingsTab(btn.dataset.settab));
  });

  document.getElementById("brandShowLogoToggle")?.addEventListener("change", (e) => {
    if (!state.labSettings.branding) state.labSettings.branding = {};
    state.labSettings.branding.showLogoOnReport = e.target.checked;
    persist();
    refreshBrandingSettingsPreview();
    if (activeSubTab === "overview") renderActivePanel();
  });

  document.getElementById("settingsShowExamplesToggle")?.addEventListener("change", (e) => {
    ensureLabSettings(state);
    state.labSettings.showExamples = Boolean(e.target.checked);
    persist();
    const vis = getVisibleAthletes();
    if (vis.length && !vis.some((a) => a.id === state.activeAthleteId)) {
      state.activeAthleteId = vis[0].id;
      state.activeTestId = vis[0].tests?.[0]?.id || "";
      persist();
    }
    renderHeaderAndTabs();
    if (usersPageOpen) renderUsersViewNow();
    else if (testsHubPageOpen) renderTestsHubNow();
    else if (labPageOpen) renderLabPageNow();
    else renderActivePanel();
  });

  document.getElementById("brandLogoFileInput")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      let finalDataUrl = "";
      if (file.type.includes("svg") || file.name.toLowerCase().endsWith(".svg")) {
        const svgText = await file.text();
        if (!/<svg[\s>]/i.test(svgText)) throw new Error("Ugyldig SVG-fil");
        finalDataUrl = utf8SvgToDataUrl(svgText);
      } else {
        const objUrl = URL.createObjectURL(file);
        try {
          finalDataUrl = await downscaleImageToDataUrl(objUrl, 640, 220);
        } finally {
          URL.revokeObjectURL(objUrl);
        }
      }
      if (!state.labSettings.branding) state.labSettings.branding = {};
      state.labSettings.branding.customLogoDataUrl = finalDataUrl;
      state.labSettings.branding.showLogoOnReport = true;
      persist();
      refreshBrandingSettingsPreview();
      if (activeSubTab === "overview") renderActivePanel();
    } catch (err) {
      showLabNotice("Kunne ikke indlæse logo-filen: " + (err.message || err), "error");
    } finally {
      e.target.value = "";
    }
  });

  document.getElementById("brandResetDefaultLogoBtn")?.addEventListener("click", async () => {
    await probeStaticDefaultLogo();
    if (!state.labSettings.branding) state.labSettings.branding = {};
    state.labSettings.branding.customLogoDataUrl = "";
    state.labSettings.branding.showLogoOnReport = true;
    persist();
    refreshBrandingSettingsPreview();
    if (activeSubTab === "overview") renderActivePanel();
  });

  document.getElementById("closeBrandingTabBtn")?.addEventListener("click", () => {
    document.getElementById("cloudSettingsModal")?.classList.add("hidden");
  });
  const closeCloudM = () => document.getElementById("cloudSettingsModal")?.classList.add("hidden");
  document.getElementById("closeCloudModalBtn")?.addEventListener("click", closeCloudM);
  document.getElementById("cancelCloudModalBtn")?.addEventListener("click", closeCloudM);

  document.getElementById("cloudEnableToggle")?.addEventListener("change", refreshCloudDefaultWsWarning);
  document.getElementById("cloudRequireAuthToggle")?.addEventListener("change", (e) => {
    document.getElementById("cloudAuthBox")?.classList.toggle("hidden", !e.target.checked);
    updateFirestoreRulesPreview();
    refreshCloudDefaultWsWarning();
  });
  document.getElementById("cloudAllowedEmailsInput")?.addEventListener("input", updateFirestoreRulesPreview);
  document.getElementById("cloudWorkspaceInput")?.addEventListener("input", () => {
    updateFirestoreRulesPreview();
    refreshCloudDefaultWsWarning();
  });

  document.getElementById("cloudGoogleSignInBtn")?.addEventListener("click", async () => {
    // Save current typed config before triggering Google login popup
    const rawFb = document.getElementById("cloudFirebaseConfigInput")?.value || "";
    const parsedFb = parseFirebaseConfigInput(rawFb);
    if (!parsedFb) { showLabNotice("Indsæt først din Firebase Konfiguration (apiKey, projectId osv.) nedenfor.", "warn"); return; }
    saveCloudConfig({
      enabled: document.getElementById("cloudEnableToggle")?.checked ?? true,
      requireGoogleAuth: document.getElementById("cloudRequireAuthToggle")?.checked ?? true,
      workspaceId: document.getElementById("cloudWorkspaceInput")?.value.trim() || "vo2-testcenter-default",
      allowedEmails: document.getElementById("cloudAllowedEmailsInput")?.value.trim() || "",
      firebaseConfigRaw: rawFb,
      firebaseConfig: parsedFb
    });
    await signInWithGoogle();
  });

  document.getElementById("cloudGoogleSignOutBtn")?.addEventListener("click", () => signOutFromGoogle());

  document.getElementById("cloudFirebaseConfigInput")?.addEventListener("input", (e) => {
    updateCloudConfigParsedBadge(e.target.value);
  });

  document.getElementById("copyCloudRulesQuickBtn")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const txt = document.getElementById("cloudRulesPreview")?.textContent || "";
    if (txt) {
      navigator.clipboard?.writeText(txt);
      const b = document.getElementById("copyCloudRulesQuickBtn");
      if (b) {
        b.textContent = "✓ Kopieret";
        setTimeout(() => { b.textContent = "📋 Kopiér"; }, 1800);
      }
    }
  });

  document.getElementById("cloudPingNowBtn")?.addEventListener("click", async () => {
    const btn = document.getElementById("cloudPingNowBtn");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "⚡ Pinger...";
    }
    const res = await pingCloudNow();
    if (btn) {
      btn.disabled = false;
      btn.textContent = res.ok && res.pingMs ? `⚡ ${res.pingMs} ms` : "⚡ Test Ping";
      setTimeout(() => { if (btn) btn.textContent = "⚡ Test Ping"; }, 2200);
    }
  });

  document.getElementById("saveCloudConfigBtn")?.addEventListener("click", async () => {
    const saveBtn = document.getElementById("saveCloudConfigBtn");
    const enabled = Boolean(document.getElementById("cloudEnableToggle")?.checked);
    const forceLongPolling = Boolean(document.getElementById("cloudForceLongPollingToggle")?.checked);
    const requireGoogleAuth = Boolean(document.getElementById("cloudRequireAuthToggle")?.checked);
    const workspaceId = document.getElementById("cloudWorkspaceInput")?.value.trim() || "vo2-testcenter-default";
    const allowedEmails = document.getElementById("cloudAllowedEmailsInput")?.value.trim() || "";
    const rawFb = document.getElementById("cloudFirebaseConfigInput")?.value || "";
    const parsedFb = parseFirebaseConfigInput(rawFb);

    if (enabled && !parsedFb) {
      const cfgDetails = document.getElementById("cloudConfigDetailsBox");
      if (cfgDetails) cfgDetails.open = true;
      updateCloudUiIndicator({
        ...getCloudState(),
        status: "error",
        message: "Kunne ikke læse Firebase Konfigurationen — tjek at apiKey og projectId er med."
      });
      document.getElementById("cloudFirebaseConfigInput")?.focus();
      return;
    }

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = "Forbinder...";
    }

    saveCloudConfig({
      enabled,
      forceLongPolling,
      requireGoogleAuth,
      workspaceId,
      allowedEmails,
      firebaseConfigRaw: rawFb,
      firebaseConfig: parsedFb
    });

    try {
      if (enabled) {
        const connRes = await initCloudSync({
          onRemoteStateMerge: mergeRemoteAthletesIntoState,
          onRemoteMetaMerge: mergeRemoteMetaIntoState,
          getCurrentLocalState: () => state,
          testConnection: true
        });
        const latest = getCloudState();
        if (!connRes?.ok || latest.status === "error") {
          updateCloudUiIndicator({
            ...latest,
            status: "error",
            message: latest.message || connRes?.message || "Kunne ikke oprette forbindelse til Firebase Cloud"
          });
          return;
        }
      } else {
        stopCloudSync();
      }
      closeCloudM();
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = "Gem & Forbind";
      }
    }
  });

  document.getElementById("cloudPushNowBtn")?.addEventListener("click", async () => {
    const pushBtn = document.getElementById("cloudPushNowBtn");
    if (pushBtn) {
      pushBtn.disabled = true;
      pushBtn.textContent = "🔄 Synkroniserer...";
    }
    const ok = await pushFullStateToCloud(state);
    if (pushBtn) {
      pushBtn.disabled = false;
      pushBtn.textContent = ok ? "✓ Synkroniseret!" : "⚠️ Fejl";
      setTimeout(() => { if (pushBtn) pushBtn.textContent = "🔄 Synkronisér nu"; }, 2200);
    }
    if (!ok) showLabNotice("Kunne ikke skubbe data endnu — tjek at Cloud er slået til og forbundet.", "warn");
  });

  document.getElementById("openLabPageBtn")?.addEventListener("click", () => toggleLabPage(null, "cohort"));
  document.getElementById("openEquipQcPageBtn")?.addEventListener("click", () => toggleLabPage(null, "equipment"));
  document.getElementById("brandHomeBtn")?.addEventListener("click", () => {
    if (usersPageOpen || testsHubPageOpen || labPageOpen) {
      usersPageOpen = false;
      testsHubPageOpen = false;
      labPageOpen = false;
      saveLastPageView();
      syncNavigationVisibility();
      renderHeaderAndTabs();
      renderActivePanel();
    }
  });
  document.getElementById("closeRawInnocorModalBtn")?.addEventListener("click", () => document.getElementById("rawInnocorModal")?.classList.add("hidden"));

  // User Create/Edit Modal events
  const closeUfModal = () => document.getElementById("userFormModal")?.classList.add("hidden");
  document.getElementById("closeUserFormModalBtn")?.addEventListener("click", closeUfModal);
  document.getElementById("cancelUserFormBtn")?.addEventListener("click", closeUfModal);
  document.getElementById("saveUserFormBtn")?.addEventListener("click", () => {
    const name = document.getElementById("ufNameInput")?.value.trim();
    const sex = document.getElementById("ufSexInput")?.value || "Mand";
    const dob = document.getElementById("ufDobInput")?.value || "";
    const category = document.getElementById("ufCategorySelect")?.value || "";
    const rawGroupTag = document.getElementById("ufGroupTagInput")?.value.trim() || "";
    const email = (document.getElementById("ufEmailInput")?.value || "").trim();
    const consentAccepted = Boolean(document.getElementById("ufConsentCheckbox")?.checked);
    const archived = Boolean(document.getElementById("ufArchivedCheckbox")?.checked);
    const cleanTagsArr = parseAthleteTags(rawGroupTag);
    const groupTag = cleanTagsArr.join(", ");
    if (!name) { showLabNotice("Indtast udøverens navn.", "warn"); return; }

    if (editingUserId) {
      const ath = state.athletes.find((a) => a.id === editingUserId);
      if (ath) {
        const prevConsentAt = ath.profile?.consentAcceptedAt || null;
        const consentAcceptedAt = consentAccepted ? (prevConsentAt || new Date().toISOString()) : null;
        ath.profile = { ...(ath.profile || {}), name: stripEmailsFromText(name) || name, sex, dob, email, consentAccepted, consentAcceptedAt, archived, category, groupTag, tags: cleanTagsArr };
        // Update theoretical max HR on tests if DOB was updated
        if (dob) {
          for (const t of ath.tests || []) {
            const th = calcTheoreticalMaxHr(dob, t.date);
            if (th && t.sessionMetrics) t.sessionMetrics.estMaxHr = th;
          }
        }
      }
      persist({ athleteIds: editingUserId ? [editingUserId] : [], testId: null });
      closeUfModal();
      renderHeaderAndTabs();
      if (usersPageOpen) renderUsersViewNow();
      else if (labPageOpen) renderLabPageNow();
      else renderActivePanel();
    } else {
      const id = `ath_${Date.now()}`;
      state.athletes.push({ id, updatedAt: Date.now(), profile: { name: stripEmailsFromText(name) || name, sex, dob, email, consentAccepted, consentAcceptedAt: consentAccepted ? new Date().toISOString() : null, archived, category, groupTag, tags: cleanTagsArr }, tests: [] });
      state.activeAthleteId = id;
      state.activeTestId = "";
      persist({ athleteIds: [id], testId: null });
      closeUfModal();
      toggleUsersPage(false);
      openNewTestModal();
    }
  });

  document.querySelectorAll(".sub-nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      setSubTab(btn.dataset.subtab);
      renderHeaderAndTabs();
    });
  });

  document.getElementById("compareModeTabBtn")?.addEventListener("click", () => {
    setSubTab("compare");
    renderHeaderAndTabs();
  });

  document.getElementById("openNewTestModalBtn")?.addEventListener("click", () => openNewTestModal());
  document.getElementById("closeNewTestModalBtn")?.addEventListener("click", () => document.getElementById("newTestModal")?.classList.add("hidden"));
  document.getElementById("cancelNewTestWizardBtn")?.addEventListener("click", () => document.getElementById("newTestModal")?.classList.add("hidden"));
  document.getElementById("confirmCreateTestBtn")?.addEventListener("click", confirmCreateTestFromModal);

  document.getElementById("modalModRunningBtn")?.addEventListener("click", () => {
    modalModality = "running";
    modalSelectedTplKey = PROTOCOLS_BY_MODALITY.running[0].key;
    recalcWizardDefaultsFromFitness();
    renderNewTestModalContent();
  });
  document.getElementById("modalModCyclingBtn")?.addEventListener("click", () => {
    modalModality = "cycling";
    modalSelectedTplKey = PROTOCOLS_BY_MODALITY.cycling[0].key;
    recalcWizardDefaultsFromFitness();
    renderNewTestModalContent();
  });

  // Backup & Data tab listeners
  const VO2_BACKUP_APP_ID = "vo2-laktat-test-lab";
  const VO2_BACKUP_SCHEMA_VERSION = 1;

  const buildExportJsonString = () => JSON.stringify({
    appId: VO2_BACKUP_APP_ID,
    schemaVersion: VO2_BACKUP_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    ...state
  }, null, 2);

  const validateVo2BackupJson = (inc) => {
    if (!inc || typeof inc !== "object" || Array.isArray(inc)) {
      return { ok: false, reason: "Filen er ikke et gyldigt JSON-backupobjekt." };
    }

    // 1. Strict appId check
    const rawAppId = inc.appId || inc.app || inc.appName || inc.sourceApp || "";
    if (!inc.appId) {
      return {
        ok: false,
        reason: rawAppId
          ? `Filen tilhører en anden app ("${String(rawAppId)}"), ikke "${VO2_BACKUP_APP_ID}".`
          : `Filen mangler "appId": "${VO2_BACKUP_APP_ID}" i roden.`
      };
    }
    if (String(inc.appId).trim() !== VO2_BACKUP_APP_ID) {
      return {
        ok: false,
        reason: `Forkert appId ("${String(inc.appId)}"). Forventede "${VO2_BACKUP_APP_ID}".`
      };
    }

    // 2. Strict schemaVersion check
    const ver = Number(inc.schemaVersion);
    if (!Number.isInteger(ver) || ver < 1) {
      return {
        ok: false,
        reason: `Filen mangler et gyldigt "schemaVersion" (forventede 1..${VO2_BACKUP_SCHEMA_VERSION}).`
      };
    }
    if (ver > VO2_BACKUP_SCHEMA_VERSION) {
      return {
        ok: false,
        reason: `Filens schemaVersion (${ver}) er nyere end denne version af appen understøtter (max ${VO2_BACKUP_SCHEMA_VERSION}). Opdatér appen først.`
      };
    }

    // 3. Basic sanity check on athletes array & summary counts for confirmation dialog
    if (!Array.isArray(inc.athletes)) {
      return { ok: false, reason: "Filen mangler 'athletes'-listen." };
    }

    let totalTests = 0;
    let runCount = 0;
    let cycCount = 0;
    const sampleNames = [];

    for (const a of inc.athletes) {
      if (!a || typeof a !== "object") continue;
      const nm = String(a.profile?.name || "").trim();
      if (nm && sampleNames.length < 5) sampleNames.push(nm);
      if (Array.isArray(a.tests)) {
        for (const t of a.tests) {
          if (!t || typeof t !== "object") continue;
          totalTests++;
          if (t.modality === "running") runCount++;
          else if (t.modality === "cycling") cycCount++;
        }
      }
    }

    return {
      ok: true,
      schemaVersion: ver,
      athleteCount: inc.athletes.length,
      testCount: totalTests,
      runCount,
      cycCount,
      sampleNames
    };
  };

  const getJsonArea = () => document.getElementById("jsonTransferArea");
  document.getElementById("closeBackupTabBtn")?.addEventListener("click", () => {
    document.getElementById("cloudSettingsModal")?.classList.add("hidden");
  });
  document.getElementById("exportJsonBtn")?.addEventListener("click", () => {
    const s = buildExportJsonString();
    const ja = getJsonArea();
    if (ja) ja.value = s;
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([s], { type: "application/json" })); a.download = `vo2-lab-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click();
    recordLocalBackupCompleted();
  });

  document.getElementById("exportSingleUserJsonBtn")?.addEventListener("click", () => {
    if (!editingUserId) return;
    const ath = (state.athletes || []).find((a) => a.id === editingUserId);
    if (!ath) return;
    const singlePayload = JSON.stringify({
      appId: VO2_BACKUP_APP_ID,
      schemaVersion: VO2_BACKUP_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      singleAthleteExport: true,
      activeAthleteId: ath.id,
      activeTestId: ath.tests?.[0]?.id || "",
      athletes: [ath]
    }, null, 2);
    const slug = String(ath.profile?.name || "udoever").toLowerCase().replace(/[^a-z0-9æøå]+/gi, "-").replace(/^-|-$/g, "");
    const a = document.createElement("a");
    const url = URL.createObjectURL(new Blob([singlePayload], { type: "application/json" }));
    a.href = url;
    a.download = `vo2-udoever-${slug || "profil"}-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1800);
    showLabNotice(`Eksporterede JSON for ${ath.profile?.name || "udøver"} (${(ath.tests || []).length} tests inkl. rådata).`, "info");
  });
  document.getElementById("rawJsonTransferDetails")?.addEventListener("toggle", (e) => {
    if (e.target.open) {
      const ja = getJsonArea();
      if (ja && !ja.value) ja.value = buildExportJsonString();
    }
  });

  document.getElementById("copyJsonBtn")?.addEventListener("click", async () => {
    const rawStr = buildExportJsonString();
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(rawStr);
    } else {
      const ja = getJsonArea();
      if (ja) { ja.value = rawStr; ja.select(); document.execCommand("copy"); }
    }
    const b = document.getElementById("copyJsonBtn");
    if (b) {
      const prev = b.textContent;
      b.textContent = "✓ JSON kopieret!";
      setTimeout(() => { b.textContent = prev; }, 1800);
    }
  });
  const importJson = (raw, sourceLabel = "") => {
    try {
      const inc = JSON.parse(raw);
      const check = validateVo2BackupJson(inc);
      if (!check.ok) {
        { showLabNotice(`Import afvist: ${check.reason}`, "error"); return; }
      }

      const isMerge = Boolean(document.getElementById("mergeImportCheckbox")?.checked);
      const modeTxt = isMerge
        ? "FLET med eksisterende udøvere"
        : "OVERSKRIV lokale data (erstatter nuværende liste lokalt)";
      const namesPreview = check.sampleNames.length
        ? check.sampleNames.join(", ") + (check.athleteCount > check.sampleNames.length ? " ..." : "")
        : "(ingen navne)";
      const sizeWarn = check.athleteCount >= 50
        ? `\n⚠️ BEMÆRK: Filen indeholder ${check.athleteCount} udøvere — dobbelttjek at det er den rigtige fil!\n`
        : "";

      const confirmMsg =
        `Vil du importere denne JSON-fil?\n\n` +
        (sourceLabel ? `Fil: ${sourceLabel}\n` : "") +
        `App: ${VO2_BACKUP_APP_ID} (schemaVersion ${check.schemaVersion})\n` +
        `Indhold: ${check.athleteCount} udøvere · ${check.testCount} tests (${check.runCount} løb, ${check.cycCount} cykel)\n` +
        `Eksempler: ${namesPreview}\n` +
        `Handling: ${modeTxt}\n` +
        sizeWarn;

      if (!confirm(confirmMsg)) return;

      let restoredAthleteCount = 0;
      let restoredTestCount = 0;

      if (isMerge) {
        ensureLabSettings(state);
        const importedAthleteIds = new Set(
          inc.athletes.map((a) => String(a?.id || "").trim()).filter(Boolean)
        );
        const importedTestIds = new Set();
        for (const ia of inc.athletes) {
          if (Array.isArray(ia?.tests)) {
            for (const t of ia.tests) {
              const tid = String(t?.id || "").trim();
              if (tid) importedTestIds.add(tid);
            }
          }
        }

        const prevDeletedAthletes = Array.isArray(state.deletedIds?.athletes)
          ? state.deletedIds.athletes.map(String)
          : [];
        const prevDeletedTests = Array.isArray(state.deletedIds?.tests)
          ? state.deletedIds.tests.map(String)
          : [];

        const matchingDeletedAthletes = inc.athletes.filter((ia) => {
          const aid = String(ia?.id || "").trim();
          const inDeleted = aid && prevDeletedAthletes.includes(aid);
          const inTrash = aid && (state.trash?.athletes || []).some((tr) => String(tr?.athlete?.id || "").trim() === aid);
          return inDeleted || inTrash;
        });

        let restoreDeletedOnImport = true;
        if (matchingDeletedAthletes.length > 0) {
          const names = matchingDeletedAthletes
            .map((ia) => String(ia?.profile?.name || ia?.id || "Ukendt").trim())
            .filter(Boolean);
          restoreDeletedOnImport = confirm(
            `Filen indeholder ${matchingDeletedAthletes.length} udøver(e), som tidligere er slettet:\n` +
            `• ${names.join(", ")}\n\n` +
            `Vil du gendanne og importere dem?`
          );
        }

        const restoredAthIdSet = new Set();
        if (restoreDeletedOnImport) {
          for (const id of prevDeletedAthletes) {
            if (importedAthleteIds.has(id)) restoredAthIdSet.add(id);
          }
          const nextDelAth = prevDeletedAthletes.filter((id) => !importedAthleteIds.has(id));
          restoredAthleteCount = prevDeletedAthletes.length - nextDelAth.length;
          state.deletedIds.athletes = nextDelAth;

          const nextDelTests = prevDeletedTests.filter((id) => !importedTestIds.has(id));
          restoredTestCount = prevDeletedTests.length - nextDelTests.length;
          state.deletedIds.tests = nextDelTests;

          if (state.deletedTimestamps?.athletes) {
            for (const aid of importedAthleteIds) delete state.deletedTimestamps.athletes[aid];
          }
          if (state.deletedTimestamps?.tests) {
            for (const tid of importedTestIds) delete state.deletedTimestamps.tests[tid];
          }

          if (Array.isArray(state.trash?.athletes) && state.trash.athletes.length > 0) {
            state.trash.athletes = state.trash.athletes.filter(
              (tr) => !importedAthleteIds.has(String(tr?.athlete?.id || "").trim())
            );
          }
          if (Array.isArray(state.trash?.tests) && state.trash.tests.length > 0) {
            state.trash.tests = state.trash.tests.filter(
              (tr) => !importedTestIds.has(String(tr?.test?.id || "").trim())
            );
          }

          for (const aid of importedAthleteIds) {
            try {
              unmarkAthleteDeleted(aid);
            } catch (_) {}
          }
        }

        const deletedAthSetAfter = new Set((state.deletedIds?.athletes || []).map(String));

        for (const ia of inc.athletes) {
          const iaId = String(ia?.id || "").trim();
          if (!restoreDeletedOnImport && iaId && deletedAthSetAfter.has(iaId)) {
            continue;
          }
          const iaName = String(ia.profile?.name || "").trim().toLowerCase();
          const iaDob = String(ia.profile?.dob || "").trim();
          const hasFullName = (n) => n.split(/\s+/).filter(Boolean).length >= 2;
          const isRealDob = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !d.endsWith("-01-01");
          const canMatchByIdentity = hasFullName(iaName) && isRealDob(iaDob);
          const ex = state.athletes.find((a) => {
            if (iaId && a.id === iaId) return true;
            if (!canMatchByIdentity) return false;
            const exName = String(a.profile?.name || "").trim().toLowerCase();
            const exDob = String(a.profile?.dob || "").trim();
            return exName === iaName && isRealDob(exDob) && exDob === iaDob;
          });
          if (ex) {
            if (ia.profile) {
              const mergedTags = Array.from(new Set([...parseAthleteTags(ex.profile), ...parseAthleteTags(ia.profile)]));
              ex.profile = {
                ...ia.profile,
                ...ex.profile,
                dob: ex.profile?.dob || ia.profile?.dob || "",
                category: ex.profile?.category || ia.profile?.category || "",
                groupTag: mergedTags.join(", "),
                tags: mergedTags
              };
            }
            ex.tests = mergeTestListsSmart(ex.tests || [], ia.tests || [], new Set());
            ex.updatedAt = Date.now();
          } else {
            // Give freshly re-imported / restored athletes a current timestamp so they decisively win over older cloud tombstones!
            const freshTs = Date.now();
            const bumpedTests = Array.isArray(ia.tests)
              ? ia.tests.map((t) => ({ ...t, updatedAt: Math.max(Number(t?.updatedAt) || 0, freshTs) }))
              : [];
            state.athletes.push({
              ...ia,
              tests: bumpedTests,
              updatedAt: restoredAthIdSet.has(iaId) ? freshTs : Math.max(Number(ia.updatedAt) || 0, freshTs)
            });
          }
        }
        ensureLabSettings(state);
      } else {
        const nowTs = Date.now();
        const activeImportIds = new Set(inc.athletes.map((a) => String(a?.id || "").trim()).filter(Boolean));
        const activeImportTestIds = new Set();
        const cleanedAthletes = inc.athletes.map((ia) => {
          const ts = Math.max(Number(ia?.updatedAt) || 0, nowTs);
          const tests = Array.isArray(ia?.tests)
            ? ia.tests.map((t) => {
                if (t?.id) activeImportTestIds.add(String(t.id));
                return { ...t, updatedAt: Math.max(Number(t?.updatedAt) || 0, nowTs) };
              })
            : [];
          return { ...ia, tests, updatedAt: ts };
        });
        for (const aid of activeImportIds) {
          try { unmarkAthleteDeleted(aid); } catch (_) {}
        }
        const cleanDelAth = (inc.deletedIds?.athletes || []).map(String).filter((id) => !activeImportIds.has(id));
        const cleanDelTests = (inc.deletedIds?.tests || []).map(String).filter((id) => !activeImportTestIds.has(id));
        state = ensureLabSettings({
          activeAthleteId: inc.activeAthleteId || cleanedAthletes[0]?.id || "",
          activeTestId: inc.activeTestId || cleanedAthletes[0]?.tests?.[0]?.id || "",
          labSettings: inc.labSettings,
          trash: inc.trash,
          deletedIds: { athletes: cleanDelAth, tests: cleanDelTests },
          deletedTimestamps: inc.deletedTimestamps,
          athletes: cleanedAthletes
        });
      }
      persist({ pushAll: true });
      const ja = getJsonArea();
      if (ja && document.getElementById("rawJsonTransferDetails")?.open) {
        ja.value = buildExportJsonString();
      }
      refreshAutocompleteDatalists();
      updateTrashCountBadge();
      refreshStorageStatsBanner();
      renderHeaderAndTabs();
      if (usersPageOpen) renderUsersViewNow();
      else if (testsHubPageOpen) renderTestsHubNow();
      else if (labPageOpen) renderLabPageNow();
      else renderActivePanel();
      const restoredNote = restoredAthleteCount > 0 || restoredTestCount > 0
        ? ` (heraf ${restoredAthleteCount} tidligere slettet udøver${restoredAthleteCount === 1 ? "" : "e"} og ${restoredTestCount} test${restoredTestCount === 1 ? "" : "s"} gendannet)`
        : "";
      showLabNotice(`Data indlæst i IndexedDB (${check.athleteCount} udøvere · ${check.testCount} tests)${restoredNote}.`, "info");
    } catch (err) { showLabNotice("JSON-fejl: " + err.message, "error"); }
  };
  document.getElementById("importJsonFileInput")?.addEventListener("change", (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    const r = new FileReader(); r.onload = () => importJson(String(r.result || ""), f.name); r.readAsText(f, "utf-8"); e.target.value = "";
  });
  document.getElementById("applyPastedJsonBtn")?.addEventListener("click", () => {
    const ja = getJsonArea();
    if (ja) importJson(ja.value, "Indsat rå JSON");
  });
  document.getElementById("loadSampleDataBtn")?.addEventListener("click", () => {
    state = resetStorageToSeed();
    persist({ pushAll: true });
    const ja = getJsonArea();
    if (ja) ja.value = buildExportJsonString();
    refreshAutocompleteDatalists(); updateTrashCountBadge(); renderHeaderAndTabs(); renderActivePanel();
  });
  document.getElementById("resetAllStorageBtn")?.addEventListener("click", () => {
    if (confirm("Nulstil al lokal data?")) {
      state = clearStorageCompletely();
      persist({ pushAll: true });
      const ja = getJsonArea();
      if (ja) ja.value = buildExportJsonString();
      refreshAutocompleteDatalists(); updateTrashCountBadge(); renderHeaderAndTabs(); renderActivePanel();
    }
  });
  document.getElementById("emptyTrashBtn")?.addEventListener("click", () => {
    ensureLabSettings(state);
    const total = (state.trash.athletes?.length || 0) + (state.trash.tests?.length || 0);
    if (!total) return;
    if (confirm(`Slet alle ${total} elementer i papirkurven permanent? Det kan ikke fortrydes.`)) {
      state.trash = { athletes: [], tests: [] };
      persist({ athleteIds: [], syncMeta: true });
      renderTrashTabContent();
    }
  });
}

function showLabNotice(message, tone = "info") {
  const text = String(message || "").trim();
  if (!text) return;
  if (typeof document === "undefined" || !document.body) {
    console.info(`[${tone}] ${text}`);
    return;
  }
  let el = document.getElementById("labStatusToast");
  if (!el) {
    el = document.createElement("div");
    el.id = "labStatusToast";
    el.className = "no-print";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.style.cssText = [
      "position:fixed",
      "bottom:18px",
      "right:18px",
      "z-index:9999",
      "max-width:380px",
      "padding:10px 14px",
      "border-radius:8px",
      "font-size:12.5px",
      "font-weight:600",
      "line-height:1.4",
      "box-shadow:0 8px 24px rgba(15,29,45,0.18)",
      "border:1px solid #cbd5e1",
      "background:#ffffff",
      "color:#0f1d2d",
      "transition:opacity 0.2s ease"
    ].join(";");
    document.body.appendChild(el);
  }
  if (tone === "error") {
    el.style.background = "#fef2f2";
    el.style.borderColor = "#fca5a5";
    el.style.color = "#991b1b";
  } else if (tone === "warn") {
    el.style.background = "#fffbeb";
    el.style.borderColor = "#fcd34d";
    el.style.color = "#92400e";
  } else {
    el.style.background = "#f0fdf4";
    el.style.borderColor = "#86efac";
    el.style.color = "#166534";
  }
  el.textContent = text;
  el.style.opacity = "1";
  el.classList.remove("hidden");
  clearTimeout(showLabNotice._timer);
  showLabNotice._timer = setTimeout(() => {
    if (el) el.style.opacity = "0";
    setTimeout(() => {
      if (el && el.style.opacity === "0") el.classList.add("hidden");
    }, 220);
  }, 3600);
}

function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }

const APP_BUILD_VERSION = CENTRAL_APP_VERSION;
const LS_LATEST_SEEN_VERSION_KEY = "vo2_latest_seen_app_version";
let activeSwRegistration = null;

async function applyCleanAppReload(reg = activeSwRegistration) {
  try {
    commitActiveWorkspaceInput();
    saveTabActiveSelection(state.activeAthleteId, state.activeTestId);
    saveState(state, { fullSync: true });
    await flushPrimaryStorageNow();
  } catch {}
  try {
    if (reg?.waiting) {
      reg.waiting.postMessage({ type: "SKIP_WAITING" });
    }
    if ("caches" in window) {
      const keys = await caches.keys();
      // Purge older versioned caches before reload so fresh JS modules are guaranteed
      await Promise.all(
        keys
          .filter((k) => k.startsWith("vo2-test-lab-"))
          .map((k) => caches.delete(k))
      );
    }
  } catch {}
  setTimeout(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("_upd", String(Date.now()).slice(-6));
    window.location.replace(url.toString());
  }, 140);
}

function cleanUpdateQueryParamFromUrl() {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has("_upd")) {
      url.searchParams.delete("_upd");
      window.history.replaceState(window.history.state, "", url.pathname + (url.search || "") + (url.hash || ""));
    }
  } catch {}
}

function showPwaUpdateBanner(reg = null, detectedVersion = "") {
  if (reg) activeSwRegistration = reg;
  const verSuffix = detectedVersion && detectedVersion !== APP_BUILD_VERSION ? ` (${esc(detectedVersion)})` : "";
  const existing = document.getElementById("pwaUpdateToastBanner");
  if (existing) {
    const txtEl = existing.querySelector(".pwa-upd-text");
    if (txtEl && verSuffix) {
      txtEl.innerHTML = `<strong>Ny version klar${verSuffix}</strong> – klik for at opdatere`;
    }
    return;
  }

  const bar = document.createElement("div");
  bar.id = "pwaUpdateToastBanner";
  bar.className = "pwa-update-banner no-print";
  bar.setAttribute("role", "status");
  bar.setAttribute("aria-live", "polite");
  bar.innerHTML = `
    <div class="pwa-upd-content">
      <span class="pwa-upd-dot" aria-hidden="true"></span>
      <span class="pwa-upd-text"><strong>Ny version klar${verSuffix}</strong> – klik for at opdatere</span>
    </div>
    <div class="pwa-upd-actions">
      <button type="button" id="pwaApplyUpdateNowBtn" class="pwa-upd-btn">🔄 Opdatér nu</button>
      <button type="button" id="pwaDismissUpdateBtn" class="pwa-upd-close" title="Skjul påmindelse" aria-label="Luk">✕</button>
    </div>
  `;
  document.body.appendChild(bar);

  document.getElementById("pwaApplyUpdateNowBtn")?.addEventListener("click", () => {
    const btn = document.getElementById("pwaApplyUpdateNowBtn");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Opdaterer...";
    }
    applyCleanAppReload(reg || activeSwRegistration);
  });

  document.getElementById("pwaDismissUpdateBtn")?.addEventListener("click", () => {
    bar.remove();
  });
}

async function probeServerSwVersion() {
  if (!navigator.onLine) return null;
  if (!(location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) return null;
  try {
    const resp = await fetch(`./sw.js?_vcheck=${Date.now()}`, { cache: "no-store" });
    if (!resp.ok) return null;
    const txt = await resp.text();
    const m = txt.match(/APP_VERSION\s*=\s*["']([^"']+)["']/) || txt.match(/vo2-test-lab-(v\d+)/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function parseVersionNumber(vStr) {
  const m = String(vStr || "").match(/(\d+)/);
  return m ? Number(m[1]) : 0;
}

function setupPwaAutoUpdateNotifier() {
  cleanUpdateQueryParamFromUrl();
  const verBadge = document.getElementById("appBuildVersionBadge");
  if (verBadge) verBadge.textContent = APP_BUILD_VERSION;

  try {
    const prevSeen = localStorage.getItem(LS_LATEST_SEEN_VERSION_KEY);
    if (!prevSeen || parseVersionNumber(APP_BUILD_VERSION) >= parseVersionNumber(prevSeen)) {
      localStorage.setItem(LS_LATEST_SEEN_VERSION_KEY, APP_BUILD_VERSION);
    }
  } catch {}

  // Manual "🔄 Opdatér app" button inside ⚙️ Generelle indstillinger
  document.getElementById("manualCheckAppUpdateBtn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const origTxt = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Tjekker...";
    try {
      if (activeSwRegistration) {
        await activeSwRegistration.update().catch(() => {});
      }
      const remoteVer = await probeServerSwVersion();
      if (remoteVer && remoteVer !== APP_BUILD_VERSION) {
        showPwaUpdateBanner(activeSwRegistration, remoteVer);
        btn.textContent = `Opdaterer til ${remoteVer}...`;
        await applyCleanAppReload(activeSwRegistration);
        return;
      }
      // Even if version number matches, allow user to force-refresh cached files cleanly if they want
      if (confirm(`Denne skærm kører allerede nyeste fundne version (${APP_BUILD_VERSION}).\n\nVil du alligevel genindlæse appen helt frisk fra serveren (dine data bevares)?`)) {
        await applyCleanAppReload(activeSwRegistration);
        return;
      }
    } finally {
      btn.disabled = false;
      btn.textContent = origTxt;
    }
  });

  // Cross-monitor instant notification when another tab on the same PC loads a newer version!
  window.addEventListener("storage", (ev) => {
    if (ev.key === LS_LATEST_SEEN_VERSION_KEY && ev.newValue) {
      if (parseVersionNumber(ev.newValue) > parseVersionNumber(APP_BUILD_VERSION)) {
        if (activeSwRegistration) activeSwRegistration.update().catch(() => {});
        showPwaUpdateBanner(activeSwRegistration, ev.newValue);
      }
    }
  });

  if (!("serviceWorker" in navigator)) return;
  if (!(location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) return;

  const startSwLifecycle = async () => {
    try {
      const hadControllerAtBoot = Boolean(navigator.serviceWorker.controller);
      let reg = null;

      const triggerBanner = (registration, ver = "") => {
        showPwaUpdateBanner(registration || reg, ver);
      };

      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (hadControllerAtBoot) {
          triggerBanner(reg);
        }
      });

      navigator.serviceWorker.addEventListener("message", (ev) => {
        if (ev.data?.type === "SW_ACTIVATED" && ev.data.version && ev.data.version !== APP_BUILD_VERSION) {
          triggerBanner(reg, ev.data.version);
        }
      });

      reg = await navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" });
      activeSwRegistration = reg;

      if (reg.waiting && hadControllerAtBoot) {
        triggerBanner(reg);
      }

      reg.addEventListener("updatefound", () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener("statechange", () => {
          if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
            triggerBanner(reg);
          }
        });
      });

      let checkInFlight = false;
      const checkForUpdateNow = async () => {
        if (checkInFlight || !navigator.onLine) return;
        checkInFlight = true;
        try {
          if (reg) await reg.update().catch(() => {});
          const serverVer = await probeServerSwVersion();
          if (serverVer && parseVersionNumber(serverVer) > parseVersionNumber(APP_BUILD_VERSION)) {
            try { localStorage.setItem(LS_LATEST_SEEN_VERSION_KEY, serverVer); } catch {}
            triggerBanner(reg, serverVer);
          }
        } finally {
          checkInFlight = false;
        }
      };

      // Check ONLY once shortly after startup, via manual "🔄 Opdatér app" button, and quietly once every 60 minutes (no focus/tab-switch spam!)
      setTimeout(checkForUpdateNow, 2500);
      setInterval(() => {
        if (document.visibilityState === "visible") {
          checkForUpdateNow();
        }
      }, 60 * 60 * 1000);
    } catch (err) {
      console.warn("Service worker kunne ikke registreres:", err);
    }
  };

  // Fix race condition: if window 'load' already fired before ES modules finished evaluating, run immediately!
  if (document.readyState === "complete") {
    startSwLifecycle();
  } else {
    window.addEventListener("load", startSwLifecycle, { once: true });
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  setupPwaAutoUpdateNotifier();

  if (isIpadHelperMode()) {
    initIpadHelperMode();
    return;
  }
  window.addEventListener("hashchange", () => {
    if (isIpadHelperMode()) initIpadHelperMode();
  });

  // Boot primary state from IndexedDB (seamlessly migrates & frees legacy localStorage on first run!)
  state = ensureLabSettings(await initPrimaryStorage());
  const tabSel = loadTabActiveSelection();
  if (tabSel?.athleteId && (state.athletes || []).some((a) => a.id === tabSel.athleteId)) {
    state.activeAthleteId = tabSel.athleteId;
    const ath = state.athletes.find((a) => a.id === tabSel.athleteId);
    if (tabSel.testId && ath?.tests?.some((t) => t.id === tabSel.testId)) {
      state.activeTestId = tabSel.testId;
    } else if (ath?.tests?.length) {
      state.activeTestId = ath.tests[0].id;
    }
  } else {
    saveTabActiveSelection(state.activeAthleteId, state.activeTestId);
  }

  installGlobalFocusGuard();
  installBrowserBackNavigation();
  onCloudStatusChange(updateCloudUiIndicator);
  updateCloudUiIndicator(getCloudState());
  ensureExamplesPresentInState();
  probeStaticDefaultLogo();
  refreshAutocompleteDatalists();
  bindEvents();
  ensureSubNavMenuLabels();
  syncNavigationVisibility();
  renderHeaderAndTabs();
  document.querySelectorAll(".sub-nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.subtab === activeSubTab));
  document.getElementById("compareModeTabBtn")?.classList.toggle("active", activeSubTab === "compare");
  document.querySelectorAll(".sub-panel").forEach((p) => p.classList.toggle("active", p.id === `subtab-${activeSubTab}`));
  if (usersPageOpen) renderUsersViewNow();
  else if (testsHubPageOpen) renderTestsHubNow();
  else if (labPageOpen) renderLabPageNow();
  else renderActivePanel();
  initCloudSync({
    onRemoteStateMerge: mergeRemoteAthletesIntoState,
    onRemoteMetaMerge: mergeRemoteMetaIntoState,
    getCurrentLocalState: () => state
  }).then(() => {
    cleanupExpiredLiveCaptures();
  });
});
