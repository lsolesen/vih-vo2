// js/storage.js — Storage, protocol templates (with explicit isMaxTest flag), and seed data
const STORAGE_KEY = "vo2_lab_state";

export const STATIC_DEFAULT_LOGO_CANDIDATES = [
  "./assets/default-logo.svg",
  "assets/default-logo.svg",
  "/assets/default-logo.svg",
  "default-logo.svg",
  "./default-logo.svg",
  "/default-logo.svg",
  "assets/default-logo.png",
  "./assets/default-logo.png",
  "/assets/default-logo.png",
  "default-logo.png",
  "./default-logo.png",
  "/default-logo.png",
  "assets/logo.svg",
  "assets/logo.png",
  "logo.svg",
  "logo.png"
];

export function normalizeSexValue(rawSex) {
  const s = String(rawSex || "").trim().toLowerCase();
  if (!s) return "";
  if (s === "mand" || s === "m" || s === "male" || s === "herre" || s === "dreng") return "Mand";
  if (s === "kvinde" || s === "k" || s === "female" || s === "f" || s === "dame" || s === "pige") return "Kvinde";
  return "";
}

const SEASON_SLASH_PLACEHOLDER = "\uE000";

// Splits a single tag into hierarchy segments supporting standard `/` as well as `:`, `::` and `>`,
// while preserving season years like `15/16`, `19/20`, `24/25`, `2024/25` and `2025/2026` inside team names!
export function splitTagHierarchy(rawTag) {
  const s = String(rawTag || "").trim();
  if (!s) return [];
  const protectedSeasons = s.replace(
    /((?:19|20)?\d{2})\/((?:19|20)?\d{2})(?![0-9])/g,
    `$1${SEASON_SLASH_PLACEHOLDER}$2`
  );
  return protectedSeasons
    .split(/(?:\/|::|:|>)+/)
    .map((p) => p.replaceAll(SEASON_SLASH_PLACEHOLDER, "/").trim())
    .filter(Boolean);
}

export function normalizeTagPath(rawTag) {
  const parts = splitTagHierarchy(rawTag);
  return parts.length ? parts.join("/") : String(rawTag || "").trim();
}

export function formatTagDisplayLabel(rawTag, { indentChildren = false } = {}) {
  const parts = splitTagHierarchy(rawTag);
  if (!parts.length) return String(rawTag || "").trim();
  if (parts.length === 1) return parts[0];
  const joined = parts.join(" › ");
  return indentChildren ? `${"\u00A0\u00A0".repeat(parts.length - 1)}– ${parts.slice(1).join(" › ")} (${parts[0]})` : joined;
}

export function tagMatchesFilter(tagsList, filterVal) {
  if (!filterVal || filterVal === "all") return true;
  const targetNorm = normalizeTagPath(filterVal).toLowerCase();
  if (!targetNorm) return true;
  const prefix = `${targetNorm}/`;
  return (tagsList || []).some((tg) => {
    const n = normalizeTagPath(tg).toLowerCase();
    return n === targetNorm || n.startsWith(prefix);
  });
}

// Builds a fast, deduplicated hierarchical option list for <select> dropdowns (counts unique owners/items per path & parent prefix)
export function buildHierarchicalTagOptions(tagListsIterable) {
  const exactCounts = new Map();
  const branchCounts = new Map();
  const displayByNorm = new Map();

  for (const tagArr of tagListsIterable || []) {
    const seenInItem = new Set();
    for (const rawTg of tagArr || []) {
      const parts = splitTagHierarchy(rawTg);
      if (!parts.length) continue;
      const norm = parts.join("/").toLowerCase();
      const canonical = parts.join("/");
      if (!displayByNorm.has(norm)) displayByNorm.set(norm, canonical);

      if (!seenInItem.has(norm)) {
        seenInItem.add(norm);
        exactCounts.set(norm, (exactCounts.get(norm) || 0) + 1);
      }

      for (let len = 1; len <= parts.length; len++) {
        const subParts = parts.slice(0, len);
        const subNorm = subParts.join("/").toLowerCase();
        const subCanon = subParts.join("/");
        if (!displayByNorm.has(subNorm)) displayByNorm.set(subNorm, subCanon);
      }
    }
    const seenBranchesInItem = new Set();
    for (const rawTg of tagArr || []) {
      const parts = splitTagHierarchy(rawTg);
      for (let len = 1; len <= parts.length; len++) {
        const subNorm = parts.slice(0, len).join("/").toLowerCase();
        if (!seenBranchesInItem.has(subNorm)) {
          seenBranchesInItem.add(subNorm);
          branchCounts.set(subNorm, (branchCounts.get(subNorm) || 0) + 1);
        }
      }
    }
  }

  const allNorms = Array.from(displayByNorm.keys()).sort((a, b) => {
    const pa = a.split("/");
    const pb = b.split("/");
    const minL = Math.min(pa.length, pb.length);
    for (let i = 0; i < minL; i++) {
      if (pa[i] !== pb[i]) return pa[i].localeCompare(pb[i], "da");
    }
    return pa.length - pb.length;
  });

  return allNorms.map((norm) => {
    const value = displayByNorm.get(norm);
    const parts = splitTagHierarchy(value);
    const depth = Math.max(0, parts.length - 1);
    const totalBranch = branchCounts.get(norm) || 0;
    const exactCount = exactCounts.get(norm) || 0;
    const hasChildren = totalBranch > exactCount;
    const label = depth === 0
      ? parts[0]
      : `${"\u00A0\u00A0".repeat(depth)}– ${parts.slice(depth).join(" › ")}`;
    return {
      value,
      label,
      fullLabel: parts.join(" › "),
      depth,
      count: totalBranch
    };
  });
}

export function parseAthleteTags(profileOrRaw) {
  let raw = "";
  if (typeof profileOrRaw === "string") {
    raw = profileOrRaw;
  } else if (profileOrRaw && typeof profileOrRaw === "object") {
    if (Array.isArray(profileOrRaw.tags) && profileOrRaw.tags.length) {
      raw = profileOrRaw.tags.join(", ");
    } else {
      raw = profileOrRaw.groupTag || "";
    }
  }
  return String(raw || "")
    .split(/[,;]+/)
    .map((t) => normalizeTagPath(t.trim()))
    .filter((t) => Boolean(t) && !t.includes("@")); // Never treat an e-mail address as a tag pill!
}

export const DEFAULT_CATEGORIES = ["Eksempel", "Højskoleelev", "Efterskoleelev", "Ekstern", "Gymnasie"];

export const DEFAULT_LAB_SETTINGS = {
  knownCategories: ["Eksempel", "Højskoleelev", "Efterskoleelev", "Ekstern", "Gymnasie"],
  knownGroups: [],
  branding: {
    showLogoOnReport: true,
    customLogoDataUrl: "",
    orgName: "Vejle Idrætshøjskole"
  },
  defaultGasAnalyzer: "",
  defaultLactateMeter: "",
  lastTester: "",
  knownGasAnalyzers: [],
  knownLactateMeters: [],
  knownTesters: []
};

export function ensureLabSettings(state) {
  if (!state.labSettings) {
    state.labSettings = { ...DEFAULT_LAB_SETTINGS, knownGasAnalyzers: [], knownLactateMeters: [], knownTesters: [] };
  } else {
    state.labSettings = {
      ...DEFAULT_LAB_SETTINGS,
      ...state.labSettings,
      branding: {
        ...DEFAULT_LAB_SETTINGS.branding,
        ...(state.labSettings.branding || {})
      },
      knownTesters: Array.from(new Set(state.labSettings.knownTesters || [])).map((s) => s.trim()).filter(Boolean)
    };
  }

  // Strictly build knownGasAnalyzers, knownLactateMeters & knownTesters ONLY from values actually used on active tests!
  const activeGasAnalyzers = [];
  const activeLactateMeters = [];
  const activeTesters = [];
  let totalTestsCount = 0;
  if (state.labSettings.defaultGasAnalyzer?.trim()) {
    activeGasAnalyzers.push(state.labSettings.defaultGasAnalyzer.trim());
  }
  if (state.labSettings.defaultLactateMeter?.trim()) {
    activeLactateMeters.push(state.labSettings.defaultLactateMeter.trim());
  }

  for (const ath of state.athletes || []) {
    for (const t of ath.tests || []) {
      totalTestsCount++;
      if (!t.equipment) {
        t.equipment = {
          gasAnalyzer: state.labSettings.defaultGasAnalyzer || "",
          lactateMeter: state.labSettings.defaultLactateMeter || "",
          tester: ""
        };
      }
      const tn = String(t.equipment.tester || "").trim();
      if (tn && !activeTesters.includes(tn)) {
        activeTesters.push(tn);
      }
      const ga = String(t.equipment.gasAnalyzer || "").trim();
      if (ga && !activeGasAnalyzers.includes(ga)) {
        activeGasAnalyzers.push(ga);
      }
      const lm = String(t.equipment.lactateMeter || "").trim();
      if (lm && !activeLactateMeters.includes(lm)) {
        activeLactateMeters.push(lm);
      }
      if (t.templateKey === "run_combined" || t.templateKey === "cycle_combined" || t.protocolType === "combined_submax_max") {
        t.protocolType = "combined_submax_max";
        t.isMaxTest = true;
        ensureMaxPhaseOnTest(t);
      }
      if (t.srmRaw) t.srmRaw = compactSrmRawForStorage(t.srmRaw, 7200);
      if (t.srmPeakRaw) t.srmPeakRaw = compactSrmRawForStorage(t.srmPeakRaw, 7200);
      if (t.maxPhase?.srmRaw) t.maxPhase.srmRaw = compactSrmRawForStorage(t.maxPhase.srmRaw, 7200);
    }
    if (!ath.profile) ath.profile = { name: "Udøver", sex: "Mand", dob: "", email: "", consentAccepted: false, consentAcceptedAt: null, category: "", groupTag: "" };
    const cleanSex = normalizeSexValue(ath.profile.sex);
    if (ath.profile.sex && !cleanSex) {
      ath.profile.sex = "Mand";
    } else if (cleanSex) {
      ath.profile.sex = cleanSex;
    }
    if (ath.profile.email === undefined) ath.profile.email = "";
    if (ath.profile.consentAccepted === undefined) ath.profile.consentAccepted = false;
    if (ath.profile.consentAcceptedAt === undefined) ath.profile.consentAcceptedAt = null;
    if (ath.profile.category === undefined) ath.profile.category = "";
    if (ath.profile.groupTag === undefined) ath.profile.groupTag = "";
    if (ath.profile.archived === undefined) ath.profile.archived = false;
    if (ath.profile.category && !state.labSettings.knownCategories.includes(ath.profile.category.trim())) {
      state.labSettings.knownCategories.push(ath.profile.category.trim());
    }
  }
  state.labSettings.knownGasAnalyzers = activeGasAnalyzers;
  state.labSettings.knownLactateMeters = activeLactateMeters;
  state.labSettings.knownTesters = activeTesters;
  if (totalTestsCount > 0 && state.labSettings.lastTester && !activeTesters.includes(state.labSettings.lastTester.trim())) {
    state.labSettings.lastTester = activeTesters[0] || "";
  }

  const activeAssignedTags = [];
  for (const ath of state.athletes || []) {
    for (const singleTag of parseAthleteTags(ath.profile)) {
      const cleanTag = String(singleTag || "").trim();
      if (cleanTag && !activeAssignedTags.includes(cleanTag)) {
        activeAssignedTags.push(cleanTag);
      }
    }
  }
  state.labSettings.knownCategories = Array.from(new Set([...DEFAULT_CATEGORIES, ...(state.labSettings.knownCategories || [])])).map((s) => s.trim()).filter(Boolean);
  // Strictly ONLY tags currently in active use on at least one athlete!
  state.labSettings.knownGroups = activeAssignedTags;
  if (state.labSettings.showExamples === undefined) {
    state.labSettings.showExamples = true;
  }
  if (!state.trash || typeof state.trash !== "object") {
    state.trash = { athletes: [], tests: [] };
  }
  if (!Array.isArray(state.trash.athletes)) state.trash.athletes = [];
  if (!Array.isArray(state.trash.tests)) state.trash.tests = [];

  if (!state.deletedIds || typeof state.deletedIds !== "object") {
    state.deletedIds = { athletes: [], tests: [] };
  }
  if (!Array.isArray(state.deletedIds.athletes)) state.deletedIds.athletes = [];
  if (!Array.isArray(state.deletedIds.tests)) state.deletedIds.tests = [];

  if (!state.deletedTimestamps || typeof state.deletedTimestamps !== "object") {
    state.deletedTimestamps = { athletes: {}, tests: {} };
  }
  if (!state.deletedTimestamps.athletes || typeof state.deletedTimestamps.athletes !== "object") {
    state.deletedTimestamps.athletes = {};
  }
  if (!state.deletedTimestamps.tests || typeof state.deletedTimestamps.tests !== "object") {
    state.deletedTimestamps.tests = {};
  }
  return state;
}

export function isArchivedAthlete(ath) {
  return Boolean(ath?.profile?.archived);
}

export function isExampleAthlete(ath) {
  if (!ath || typeof ath !== "object") return false;
  const p = ath.profile || {};
  const cat = String(p.category || "").trim().toLowerCase();
  if (cat === "eksempel") return true;
  const tags = parseAthleteTags(p).map((t) => String(t || "").trim().toLowerCase());
  return tags.includes("eksempel");
}



export const PROTOCOLS_BY_MODALITY = {
  running: [
    {
      key: "run_combined",
      label: "Submax + Max-Rampe (Kombineret)",
      protocolType: "combined_submax_max",
      isMaxTest: true,
      desc: "Del 1: Submax trappetest (økonomi, LT1 & LT2) · Pause · Del 2: Max-rampetest for ægte VO2max (virker med både 1 samlet fil eller 2 adskilte filer)."
    },
    {
      key: "run_submax_to_max",
      label: "Trappetest direkte til Max",
      protocolType: "vo2_submax_to_max",
      isMaxTest: true,
      desc: "Kontinuerlig trappetest med 3–4 min trin og laktat hele vejen op til udmattelse uden separat rampetest."
    },
    {
      key: "run_submax_cutoff",
      label: "Submax trappetest (med cutoff)",
      protocolType: "submax_vo2",
      isMaxTest: false,
      desc: "Afbrydes ved LT2/submax. Fokus på løbeøkonomi, tærskler og zoner."
    },
    {
      key: "run_vo2_ramp",
      label: "Maksimal Rampetest (kun VO2max)",
      protocolType: "vo2_max",
      isMaxTest: true,
      desc: "Kontinuerlig rampe med stigende hældning (5–10 min) til udmattelse for præcis VO2max."
    }
  ],
  cycling: [
    {
      key: "cycle_combined",
      label: "Kombineret: Submax → 5 min All-Out → Peak Power",
      protocolType: "combined_submax_max",
      isMaxTest: true,
      desc: "Del 1: Submax watt-trin (laktat uden pauser) · Del 2: 5 min All-Out (VO2max & MAP) · Del 3: Peak Power sprints uden maske (1 eller 2 filer)."
    },
    {
      key: "cycle_submax_step",
      label: "Submax trappetest (med cutoff)",
      protocolType: "submax_vo2",
      isMaxTest: false,
      desc: "Kontinuerlige submaksimale watt-trin uden pauser (laktat tages mens der cykles)."
    },
    {
      key: "cycle_step_to_max",
      label: "Trappetest direkte til Max (Watt)",
      protocolType: "vo2_submax_to_max",
      isMaxTest: true,
      desc: "Kontinuerlige watt-trin uden laktatpauser hele vejen til udmattelse."
    },
    {
      key: "cycle_5min_allout",
      label: "5 min All-Out + Peak Power",
      protocolType: "vo2_max",
      isMaxTest: true,
      desc: "5 minutters maksimal all-out for VO2max samt mulighed for 2 Peak Power sprints uden maske."
    }
  ]
};

export const PROTOCOL_TEMPLATES = Object.fromEntries(
  [...PROTOCOLS_BY_MODALITY.running, ...PROTOCOLS_BY_MODALITY.cycling].map((p) => [p.key, p])
);

export function getCanonicalTestKind(t) {
  if (!t || typeof t !== "object") return "";
  const mod = t.modality === "cycling" ? "cycling" : "running";
  if (t.protocolType === "combined_submax_max" || t.templateKey === "run_combined" || t.templateKey === "cycle_combined") {
    return `${mod}:combined_submax_max`;
  }
  if (t.protocolType === "vo2_max" || t.templateKey === "run_vo2_ramp" || t.templateKey === "cycle_5min_allout") {
    return `${mod}:vo2_max`;
  }
  if (t.isMaxTest === false || t.protocolType === "submax_vo2" || t.templateKey === "run_submax_cutoff" || t.templateKey === "cycle_submax_step") {
    return `${mod}:submax_vo2`;
  }
  return `${mod}:vo2_submax_to_max`;
}

export function areTestsSameProtocolKind(a, b) {
  if (!a || !b) return false;
  if (a.modality !== b.modality) return false;
  return getCanonicalTestKind(a) === getCanonicalTestKind(b);
}

export function findProtocolMeta(modality, key, testOrProtocolType = null) {
  const list = PROTOCOLS_BY_MODALITY[modality] || PROTOCOLS_BY_MODALITY.running;
  const exact = list.find((p) => p.key === key);
  if (exact) return exact;

  // Legacy/imported templateKey aliases
  const keyAliases = {
    cycle_submax_to_max: "cycle_step_to_max",
    cycle_submax: "cycle_submax_step",
    run_submax_to_max: "run_step_to_max",
    run_submax: "run_submax_cutoff"
  };
  if (key && keyAliases[key]) {
    const aliased = list.find((p) => p.key === keyAliases[key]);
    if (aliased) return aliased;
  }

  // Fallback to canonical protocolType (from test object or explicit protocolType string)
  const protoType = typeof testOrProtocolType === "string"
    ? testOrProtocolType
    : (testOrProtocolType && typeof testOrProtocolType === "object"
        ? (getCanonicalTestKind(testOrProtocolType).split(":")[1] || testOrProtocolType.protocolType)
        : null);
  if (protoType) {
    const byProto = list.find((p) => p.protocolType === protoType);
    if (byProto) return byProto;
  }

  return list[0];
}

export function buildDefaultMaxPhase(modality, weightKg = null, wizardConfig = null, existingSteps = []) {
  const isCycling = modality === "cycling";
  const realW = Number(weightKg) > 0 ? Number(weightKg) : null;
  if (isCycling) {
    // 5-min All-Out on Cycling: 5 × 1-minute intervals with EMPTY Watt by default (not a ramp, no guessed Watts!)
    const steps = Array.from({ length: 5 }, (_, idx) => ({
      id: `ms_${Date.now()}_${idx + 1}`,
      name: `Min ${idx}–${idx + 1}`,
      startTime: "",
      endTime: "",
      intensity: null,
      lactate: null,
      hr: null,
      inclineOrWkg: null,
      fromRow: null,
      toRow: null,
      vo2Lmin: null,
      vco2Lmin: null,
      veLmin: null,
      rf: null,
      rq: null,
      cvVo2Pct: null
    }));
    return {
      fileMode: "separate_file",
      innocor: null,
      allOutWatt: null,
      targetAllOutWatt: null,
      allOutDurationSec: 300,
      fromRow: null,
      toRow: null,
      rampStartSpeed: null,
      steps
    };
  } else {
    const lastSubSpd = Number(existingSteps?.[existingSteps.length - 1]?.intensity) || 13.0;
    const rampSpeed = Number(wizardConfig?.rampSpeedKmh) || lastSubSpd;
    const flatMins = Number.isFinite(Number(wizardConfig?.rampFlatMinutes)) ? Math.max(1, Math.round(Number(wizardConfig.rampFlatMinutes))) : 2;
    const firstJump = Number.isFinite(Number(wizardConfig?.rampFirstJumpPct)) ? Number(wizardConfig.rampFirstJumpPct) : 2.0;
    const incStep = Number.isFinite(Number(wizardConfig?.rampInclineStep)) ? Number(wizardConfig.rampInclineStep) : 1.0;
    const steps = Array.from({ length: 7 }, (_, idx) => {
      const incPct = idx < flatMins ? 0 : +(firstJump + (idx - flatMins) * incStep).toFixed(1);
      return {
        id: `ms_${Date.now()}_${idx + 1}`,
        name: `Min ${idx}–${idx + 1}`,
        startTime: `${String(idx).padStart(2, "0")}:00`,
        endTime: `${String(idx + 1).padStart(2, "0")}:00`,
        intensity: rampSpeed,
        lactate: null,
        hr: null,
        inclineOrWkg: incPct,
        fromRow: null,
        toRow: null,
        vo2Lmin: null,
        vco2Lmin: null,
        veLmin: null,
        rf: null,
        rq: null,
        cvVo2Pct: null
      };
    });
    return {
      fileMode: "separate_file",
      innocor: null,
      allOutWatt: null,
      targetAllOutWatt: null,
      allOutDurationSec: null,
      fromRow: null,
      toRow: null,
      rampStartSpeed: rampSpeed,
      steps
    };
  }
}

export function ensureMaxPhaseOnTest(test, wizardConfig = null) {
  if (!test || typeof test !== "object") return test;
  const rawW = Number(test.sessionMetrics?.weightKg);
  const weightKg = Number.isFinite(rawW) && rawW > 0 ? rawW : null;
  if (!test.maxPhase || typeof test.maxPhase !== "object") {
    test.maxPhase = buildDefaultMaxPhase(test.modality, weightKg, wizardConfig, test.steps || []);
  } else {
    if (!test.maxPhase.fileMode) test.maxPhase.fileMode = "separate_file";
    if (!Array.isArray(test.maxPhase.steps)) {
      const def = buildDefaultMaxPhase(test.modality, weightKg, wizardConfig, test.steps || []);
      test.maxPhase.steps = def.steps;
    }
    if (test.modality === "cycling") {
      test.maxPhase.targetAllOutWatt = null;
      for (const ms of test.maxPhase.steps || []) {
        if (!ms.userEnteredIntensity) {
          ms.intensity = null;
          ms.inclineOrWkg = null;
        }
      }
      if ((test.maxPhase.allOutWatt === null || test.maxPhase.allOutWatt === undefined || test.maxPhase.allOutWatt === "") && test.maxData && !test.maxData.userEnteredMaxInt) {
        test.maxData.intensity = null;
      }
    }
  }
  if (!Array.isArray(test.peakPowerAttempts) || test.peakPowerAttempts.length < 2) {
    const ex0 = test.peakPowerAttempts?.[0] || {};
    const ex1 = test.peakPowerAttempts?.[1] || {};
    test.peakPowerAttempts = [
      { label: ex0.label || "Sprint #1 (uden maske)", maxWatt: ex0.maxWatt ?? null, avgWatt: ex0.avgWatt ?? null, durationSec: ex0.durationSec ?? 6 },
      { label: ex1.label || "Sprint #2 (uden maske)", maxWatt: ex1.maxWatt ?? null, avgWatt: ex1.avgWatt ?? null, durationSec: ex1.durationSec ?? 6 }
    ];
  }
  return test;
}

export function createTestOption(modality, tplKey, testNumber = 1, baseMetrics = {}, wizardConfig = null, labSettings = null) {
  const tpl = findProtocolMeta(modality, tplKey);
  const isCycling = modality === "cycling";
  const isCombined = tpl.protocolType === "combined_submax_max";
  const rawW = baseMetrics.weightKg !== null && baseMetrics.weightKg !== undefined && baseMetrics.weightKg !== "" ? Number(baseMetrics.weightKg) : NaN;
  const rawH = baseMetrics.heightCm !== null && baseMetrics.heightCm !== undefined && baseMetrics.heightCm !== "" ? Number(baseMetrics.heightCm) : NaN;
  const weightKg = Number.isFinite(rawW) && rawW > 0 ? rawW : null;
  const heightCm = Number.isFinite(rawH) && rawH > 0 ? rawH : null;
  const calcW = weightKg || 75; // internal protocol Watt guess ONLY, never stored as athlete's weight!
  const lab = labSettings || DEFAULT_LAB_SETTINGS;

  let steps = [];
  if (tpl.key === "cycle_5min_allout") {
    steps = Array.from({ length: 5 }, (_, idx) => ({
      id: `s_${Date.now()}_${idx + 1}`,
      name: `Min ${idx}–${idx + 1}`,
      startTime: "",
      endTime: "",
      intensity: null,
      lactate: null,
      hr: null,
      inclineOrWkg: null,
      fromRow: null,
      toRow: null,
      vo2Lmin: null,
      vco2Lmin: null,
      veLmin: null,
      rf: null,
      rq: null,
      cvVo2Pct: null
    }));
  } else if (!isCycling && tpl.protocolType === "vo2_max") {
    const baseSpeed = Number(wizardConfig?.startIntensity) || 13.5;
    const flatMins = Number.isFinite(Number(wizardConfig?.rampFlatMinutes)) ? Math.max(1, Math.round(Number(wizardConfig.rampFlatMinutes))) : 2;
    const firstJump = Number.isFinite(Number(wizardConfig?.rampFirstJumpPct)) ? Number(wizardConfig.rampFirstJumpPct) : 2.0;
    const incStep = Number.isFinite(Number(wizardConfig?.rampInclineStep)) ? Number(wizardConfig.rampInclineStep) : 1.0;
    const count = Number(wizardConfig?.stepCount) || 8;

    steps = Array.from({ length: count }, (_, idx) => {
      let incPct = idx >= flatMins ? +(firstJump + (idx - flatMins) * incStep).toFixed(1) : 0;
      return {
        id: `s_${Date.now()}_${idx + 1}`,
        name: `Min ${idx}–${idx + 1}`,
        startTime: `${String(idx).padStart(2, "0")}:00`,
        endTime: `${String(idx + 1).padStart(2, "0")}:00`,
        intensity: baseSpeed,
        lactate: null,
        hr: null,
        inclineOrWkg: incPct,
        fromRow: idx * 6 + 1,
        toRow: (idx + 1) * 6,
        vo2Lmin: null,
        vco2Lmin: null,
        veLmin: null,
        rf: null,
        rq: null,
        cvVo2Pct: null
      };
    });
  } else {
    const defaultCount = isCombined ? 5 : (tpl.isMaxTest ? 6 : 5);
    const count = Number(wizardConfig?.stepCount) || defaultCount;
    const startVal = Number(wizardConfig?.startIntensity) || (isCycling ? 150 : 10);
    const incVal = Number(wizardConfig?.increment) || (isCycling ? 30 : 1.0);
    const fixedInc = isCycling ? 0 : (Number.isFinite(Number(wizardConfig?.fixedInclinePct)) ? Number(wizardConfig.fixedInclinePct) : 1.0);
    const stepDurMin = Number.isFinite(Number(wizardConfig?.stepDurationMin))
      ? Number(wizardConfig.stepDurationMin)
      : (isCycling ? (tpl.protocolType === "vo2_submax_to_max" ? 3 : 4) : (isCombined ? 4 : (tpl.protocolType === "vo2_submax_to_max" ? 3 : 4)));

    steps = Array.from({ length: count }, (_, idx) => {
      const val = +(startVal + idx * incVal).toFixed(1);
      const cycEndMin = (idx + 1) * stepDurMin;
      const wholeMin = Math.floor(cycEndMin);
      const remSec = Math.round((cycEndMin - wholeMin) * 60);
      const defaultEndStr = isCycling ? `${String(wholeMin).padStart(2, "0")}:${String(remSec).padStart(2, "0")}` : "";
      const prevMin = idx * stepDurMin;
      const pWhole = Math.floor(prevMin);
      const pSec = Math.round((prevMin - pWhole) * 60);
      const defaultStartStr = isCycling ? `${String(pWhole).padStart(2, "0")}:${String(pSec).padStart(2, "0")}` : "";

      return {
        id: `s_${Date.now()}_${idx + 1}`,
        name: `Interval ${idx + 1}`,
        startTime: defaultStartStr,
        endTime: defaultEndStr,
        intensity: val,
        lactate: null,
        hr: null,
        inclineOrWkg: isCycling ? (weightKg ? +(val / weightKg).toFixed(2) : null) : fixedInc,
        fromRow: null,
        toRow: null,
        vo2Lmin: null,
        vco2Lmin: null,
        veLmin: null,
        rf: null,
        rq: null,
        cvVo2Pct: null
      };
    });
  }

  const defaultStepDur = Number.isFinite(Number(wizardConfig?.stepDurationMin))
    ? Number(wizardConfig.stepDurationMin)
    : (isCycling ? (tpl.protocolType === "vo2_submax_to_max" ? 3 : 4) : (isCombined ? 4 : (tpl.protocolType === "vo2_submax_to_max" ? 3 : (tpl.protocolType === "submax_vo2" ? 5 : 4))));
  const defaultLacSec = isCycling ? 0 : (Number.isFinite(Number(wizardConfig?.lactateSampleSec)) ? Number(wizardConfig.lactateSampleSec) : 30);

  return {
    id: `test_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    updatedAt: Date.now(),
    testNumber,
    templateKey: tpl.key,
    label: `Test #${testNumber} – ${isCycling ? "Cykel" : "Løb"}${isCombined ? " (Kombineret)" : ""}`,
    date: new Date().toISOString().slice(0, 10),
    dateManuallyEdited: false,
    time: new Date().toTimeString().slice(0, 8),
    protocolType: tpl.protocolType,
    isMaxTest: tpl.isMaxTest,
    stoppedBeforeMax: false,
    isInvalidTest: false,
    modality,
    compareWithTestId: null,
    reportCompareEnabled: true,
    fixedInclinePct: isCycling ? 0 : (Number.isFinite(Number(wizardConfig?.fixedInclinePct)) ? Number(wizardConfig.fixedInclinePct) : 1.0),
    equipment: {
      gasAnalyzer: lab.defaultGasAnalyzer || lab.knownGasAnalyzers?.[0] || "",
      lactateMeter: lab.defaultLactateMeter || lab.knownLactateMeters?.[0] || "",
      tester: lab.lastTester || ""
    },
    sessionMetrics: {
      weightKg,
      heightCm,
      measuredMaxHr: baseMetrics.measuredMaxHr ?? null,
      estMaxHr: baseMetrics.estMaxHr ?? 193,
      borgPeak: null
    },
    maxData: {
      intensity: null,
      lactate: null,
      hr: null,
      fromRow: null,
      toRow: null,
      vo2Lmin: null,
      vco2Lmin: null,
      veLmin: null,
      rq: null
    },
    maxPhase: isCombined ? buildDefaultMaxPhase(modality, weightKg, wizardConfig, steps) : null,
    peakPowerAttempts: [
      { label: "Sprint #1 (uden maske)", maxWatt: null, avgWatt: null, durationSec: 6 },
      { label: "Sprint #2 (uden maske)", maxWatt: null, avgWatt: null, durationSec: 6 }
    ],
    environment: {
      barometricPressureMmHg: 760,
      ambientTempC: 21,
      ambientHumidityPct: 60,
      stpd: null,
      btpsEksp: null,
      hrSource: ""
    },
    stepDurationMin: defaultStepDur,
    lactateSampleSec: defaultLacSec,
    manualLt1: { enabled: false, intensity: null, lactate: null, hr: null },
    manualLt2: { enabled: false, intensity: null, lactate: null, hr: null },
    coachFeedback: "",
    notes: "",
    innocor: null,
    steps
  };
}

export function getSeedState() {
  const runner1Profile = {
    name: "Eksempel: Trappetest til Max",
    dob: "2005-12-09",
    sex: "Mand",
    category: "Eksempel",
    groupTag: "Eksempel"
  };

  const r1Test1 = {
    id: "test_eksempel_trappe_1",
    testNumber: 1,
    templateKey: "run_submax_to_max",
    label: "Trappetest til Max #1 (Eksempel)",
    date: "2026-09-03",
    time: "09:13:58",
    protocolType: "vo2_submax_to_max",
    isMaxTest: true,
    modality: "running",
    compareWithTestId: null,
    reportCompareEnabled: false,
    fixedInclinePct: 0,
    sessionMetrics: { weightKg: 80, heightCm: 188, measuredMaxHr: 198, estMaxHr: 193.3, borgPeak: 19 },
    maxData: { intensity: 16.0, lactate: 13.0, hr: 198, fromRow: 145, toRow: 147, vo2Lmin: 4.04933, vco2Lmin: 4.18, veLmin: 148.5, rq: 1.03 },
    peakPowerAttempts: [],
    environment: { barometricPressureMmHg: 752, ambientTempC: 21, ambientHumidityPct: 70, stpd: 0.8169, btpsEksp: 1.1052, hrSource: "Polar H10 (Eksempel)" },
    manualLt1: { enabled: true, intensity: 10.0, lactate: 2.2, hr: 166 },
    manualLt2: { enabled: true, intensity: 12.5, lactate: 3.9, hr: 180 },
    coachFeedback: "Eksempel på trappetest til max med laktat og VO2peak (50,6 ml/kg/min). Bruges til at vise tærskler, zoner og VO2peak-noten.",
    notes: "Eksempeldata: Submax → Max trappetest på løbebånd.",
    innocor: null,
    steps: [
      { id: "ex1_s1", name: "Interval 1", startTime: "02:10", endTime: "03:00", intensity: 10, lactate: 2.2, hr: 163, inclineOrWkg: 0, fromRow: 16, toRow: 21, vo2Lmin: 2.70878, vco2Lmin: 2.38677, veLmin: 59.0667, rf: 34.25, rq: 0.881667, cvVo2Pct: 3.27 },
      { id: "ex1_s2", name: "Interval 2", startTime: "05:40", endTime: "06:30", intensity: 11, lactate: 2.4, hr: 171, inclineOrWkg: 0, fromRow: 37, toRow: 42, vo2Lmin: 2.99479, vco2Lmin: 2.68108, veLmin: 66.9833, rf: 29.95, rq: 0.895, cvVo2Pct: 1.32 },
      { id: "ex1_s3", name: "Interval 3", startTime: "09:10", endTime: "10:00", intensity: 12, lactate: 3.2, hr: 179, inclineOrWkg: 0, fromRow: 58, toRow: 63, vo2Lmin: 3.29041, vco2Lmin: 3.08513, veLmin: 77.9, rf: 29.4333, rq: 0.938333, cvVo2Pct: 3.44 },
      { id: "ex1_s4", name: "Interval 4", startTime: "13:10", endTime: "14:00", intensity: 13, lactate: 4.9, hr: 186, inclineOrWkg: 0, fromRow: 82, toRow: 87, vo2Lmin: 3.50453, vco2Lmin: 3.32974, veLmin: 93.3333, rf: 30.9167, rq: 0.95, cvVo2Pct: 2.23 },
      { id: "ex1_s5", name: "Interval 5", startTime: "16:41", endTime: "17:31", intensity: 14, lactate: 6.3, hr: 190, inclineOrWkg: 0, fromRow: 103, toRow: 108, vo2Lmin: 3.70054, vco2Lmin: 3.60311, veLmin: 111.55, rf: 39.3167, rq: 0.973333, cvVo2Pct: 1.51 },
      { id: "ex1_s6", name: "Interval 6", startTime: "20:11", endTime: "21:01", intensity: 15, lactate: 9.5, hr: 192, inclineOrWkg: 0, fromRow: 124, toRow: 129, vo2Lmin: 3.91248, vco2Lmin: 3.9787, veLmin: 132.467, rf: 46.1167, rq: 1.015, cvVo2Pct: 1.33 },
      { id: "ex1_s7", name: "Interval 7", startTime: "23:11", endTime: "24:01", intensity: 16, lactate: 13.0, hr: 196, inclineOrWkg: 0, fromRow: 142, toRow: 147, vo2Lmin: 4.03714, vco2Lmin: 4.12652, veLmin: 147.55, rf: 56.9333, rq: 1.02, cvVo2Pct: 0.49 }
    ]
  };

  const runner2Profile = {
    name: "Eksempel: Maksimal Rampetest",
    dob: "2004-11-19",
    sex: "Mand",
    category: "Eksempel",
    groupTag: "Eksempel"
  };

  const r2Test1 = {
    id: "test_eksempel_rampe_1",
    testNumber: 1,
    templateKey: "run_vo2_ramp",
    label: "Rampetest VO2max #1 (Eksempel)",
    date: "2026-12-07",
    time: "14:55:44",
    protocolType: "vo2_max",
    isMaxTest: true,
    modality: "running",
    compareWithTestId: null,
    reportCompareEnabled: false,
    fixedInclinePct: 0,
    sessionMetrics: { weightKg: 75, heightCm: 178, measuredMaxHr: 196, estMaxHr: 192.6, borgPeak: 19 },
    maxData: { intensity: 13.5, lactate: null, hr: 196, fromRow: 37, toRow: 42, vo2Lmin: 4.38, vco2Lmin: 4.92, veLmin: 173.8, rq: 1.12 },
    peakPowerAttempts: [],
    environment: { barometricPressureMmHg: 769, ambientTempC: 19, ambientHumidityPct: 65, stpd: 0.8366, btpsEksp: 1.1175, hrSource: "Polar H10 (Eksempel)" },
    manualLt1: { enabled: false, intensity: null, lactate: null, hr: null },
    manualLt2: { enabled: false, intensity: null, lactate: null, hr: null },
    coachFeedback: "Eksempel på dedikeret maksimal rampetest for VO2max og kondital (58,4 ml/kg/min) med stigende hældning.",
    notes: "Eksempeldata: Maksimal rampetest (VO2max).",
    innocor: null,
    steps: [
      { id: "ex2_s1", name: "Min 0–1", startTime: "00:00", endTime: "01:00", intensity: 13.5, lactate: null, hr: 162, inclineOrWkg: 0, fromRow: 1, toRow: 6, vo2Lmin: 3.12, vco2Lmin: 2.78, veLmin: 84.0, rf: 38, rq: 0.89, cvVo2Pct: 2.4 },
      { id: "ex2_s2", name: "Min 1–2", startTime: "01:00", endTime: "02:00", intensity: 13.5, lactate: null, hr: 172, inclineOrWkg: 0, fromRow: 7, toRow: 12, vo2Lmin: 3.48, vco2Lmin: 3.24, veLmin: 99.5, rf: 42, rq: 0.93, cvVo2Pct: 2.1 },
      { id: "ex2_s3", name: "Min 2–3", startTime: "02:00", endTime: "03:00", intensity: 13.5, lactate: null, hr: 180, inclineOrWkg: 2, fromRow: 13, toRow: 18, vo2Lmin: 3.79, vco2Lmin: 3.68, veLmin: 118.0, rf: 47, rq: 0.97, cvVo2Pct: 1.9 },
      { id: "ex2_s4", name: "Min 3–4", startTime: "03:00", endTime: "04:00", intensity: 13.5, lactate: null, hr: 186, inclineOrWkg: 3, fromRow: 19, toRow: 24, vo2Lmin: 4.05, vco2Lmin: 4.12, veLmin: 136.5, rf: 53, rq: 1.02, cvVo2Pct: 1.7 },
      { id: "ex2_s5", name: "Min 4–5", startTime: "04:00", endTime: "05:00", intensity: 13.5, lactate: null, hr: 191, inclineOrWkg: 4, fromRow: 25, toRow: 30, vo2Lmin: 4.24, vco2Lmin: 4.52, veLmin: 154.0, rf: 60, rq: 1.07, cvVo2Pct: 1.5 },
      { id: "ex2_s6", name: "Min 5–6", startTime: "05:00", endTime: "06:00", intensity: 13.5, lactate: null, hr: 195, inclineOrWkg: 5, fromRow: 31, toRow: 36, vo2Lmin: 4.35, vco2Lmin: 4.79, veLmin: 166.5, rf: 66, rq: 1.10, cvVo2Pct: 1.2 },
      { id: "ex2_s7", name: "Min 6–7", startTime: "06:00", endTime: "07:00", intensity: 13.5, lactate: null, hr: 196, inclineOrWkg: 6, fromRow: 37, toRow: 42, vo2Lmin: 4.38, vco2Lmin: 4.92, veLmin: 173.8, rf: 71, rq: 1.12, cvVo2Pct: 0.9 }
    ]
  };

  return {
    activeAthleteId: "ath_eksempel_trappe",
    activeTestId: r1Test1.id,
    athletes: [
      { id: "ath_eksempel_trappe", profile: runner1Profile, tests: [r1Test1] },
      { id: "ath_eksempel_rampe", profile: runner2Profile, tests: [r2Test1] }
    ]
  };
}

const LEGACY_KEYS = [
  "vo2_lab_v15_state",
  "vo2_lab_v14_state",
  "vo2_lab_v13_state",
  "vo2_lab_v12_state",
  "vo2_lab_v4_state",
  "vo2_lab_v2_state",
  "vo2_lab_v1_state"
];

const LS_LIGHT_META_KEY = "vo2_lab_ls_meta_v1";
const IDB_NAME = "vo2_lab_idb";
const IDB_VERSION = 1;
const STORE_ATHLETES = "athletes";
const STORE_META = "meta";
const META_RECORD_KEY = "app_meta";

const TAB_INSTANCE_ID = `tab_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const idbBroadcast = typeof window !== "undefined" && typeof BroadcastChannel !== "undefined"
  ? new BroadcastChannel("vo2_lab_idb_sync_v1")
  : null;

let idbPromise = null;
let idbAvailable = typeof indexedDB !== "undefined";
let writeQueueChain = Promise.resolve();
let crossTabListeners = [];

export function onCrossTabStorageUpdate(fn) {
  if (typeof fn === "function") crossTabListeners.push(fn);
}

if (idbBroadcast) {
  idbBroadcast.addEventListener("message", async (ev) => {
    const msg = ev?.data;
    if (!msg || msg.senderId === TAB_INSTANCE_ID || msg.type !== "IDB_UPDATED") return;
    try {
      const snap = await readFullStateFromIdb();
      if (snap && Array.isArray(snap.athletes)) {
        for (const fn of crossTabListeners) {
          try { fn(snap, msg); } catch {}
        }
      }
    } catch {}
  });
}

function openVo2Idb() {
  if (!idbAvailable) return Promise.resolve(null);
  if (idbPromise) return idbPromise;

  idbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_ATHLETES)) {
          db.createObjectStore(STORE_ATHLETES, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "key" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          idbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        console.warn("IndexedDB kunne ikke åbnes — falder tilbage til localStorage:", req.error);
        idbAvailable = false;
        idbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        console.warn("IndexedDB er midlertidigt blokeret af en anden fane.");
      };
    } catch (err) {
      console.warn("IndexedDB ikke tilgængelig:", err);
      idbAvailable = false;
      idbPromise = null;
      resolve(null);
    }
  });

  return idbPromise;
}

async function readFullStateFromIdb() {
  const db = await openVo2Idb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction([STORE_ATHLETES, STORE_META], "readonly");
      const athReq = tx.objectStore(STORE_ATHLETES).getAll();
      const metaReq = tx.objectStore(STORE_META).get(META_RECORD_KEY);

      tx.oncomplete = () => {
        const athletes = Array.isArray(athReq.result) ? athReq.result : [];
        const meta = metaReq.result || null;
        if (!meta && athletes.length === 0) {
          resolve(null);
          return;
        }
        let orderedAthletes = athletes;
        if (Array.isArray(meta?.athleteOrder) && meta.athleteOrder.length > 0) {
          const orderMap = new Map(meta.athleteOrder.map((id, idx) => [String(id), idx]));
          orderedAthletes = [...athletes].sort((a, b) => {
            const ia = orderMap.has(String(a.id)) ? orderMap.get(String(a.id)) : 999999;
            const ib = orderMap.has(String(b.id)) ? orderMap.get(String(b.id)) : 999999;
            return ia - ib;
          });
        }
        resolve(
          ensureLabSettings({
            activeAthleteId: meta?.activeAthleteId || orderedAthletes[0]?.id || "",
            activeTestId: meta?.activeTestId || orderedAthletes[0]?.tests?.[0]?.id || "",
            labSettings: meta?.labSettings || undefined,
            trash: meta?.trash || { athletes: [], tests: [] },
            deletedIds: meta?.deletedIds || { athletes: [], tests: [] },
            deletedTimestamps: meta?.deletedTimestamps || { athletes: {}, tests: {} },
            athletes: orderedAthletes
          })
        );
      };
      tx.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readLegacyLocalStorageState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.athletes) && parsed.athletes.length > 0) {
        return ensureLabSettings(parsed);
      }
    }

    let mergedAthletes = [];
    let bestMeta = null;

    for (const oldKey of LEGACY_KEYS) {
      const oldRaw = localStorage.getItem(oldKey);
      if (!oldRaw) continue;
      try {
        const parsedOld = JSON.parse(oldRaw);
        if (parsedOld && Array.isArray(parsedOld.athletes) && parsedOld.athletes.length > 0) {
          if (!bestMeta) bestMeta = parsedOld;
          for (const ath of parsedOld.athletes) {
            const athName = (ath.profile?.name || ath.name || "").trim();
            const existing = mergedAthletes.find(
              (a) => a.id === ath.id || (athName && (a.profile?.name || "").toLowerCase() === athName.toLowerCase())
            );
            const normProfile = ath.profile || {
              name: ath.name || "Udøver",
              dob: ath.tests?.[0]?.athlete?.dob || "",
              sex: ath.tests?.[0]?.athlete?.sex || "Mand"
            };
            if (!existing) {
              mergedAthletes.push({ ...ath, profile: normProfile, tests: [...(ath.tests || [])] });
            } else {
              for (const oldTest of ath.tests || []) {
                const matchIdx = existing.tests.findIndex(
                  (t) => t.id === oldTest.id || (t.label === oldTest.label && t.date === oldTest.date)
                );
                if (matchIdx === -1) {
                  existing.tests.push(oldTest);
                } else if (!existing.tests[matchIdx].innocor?.series?.length && oldTest.innocor?.series?.length) {
                  existing.tests[matchIdx] = oldTest;
                }
              }
            }
          }
        }
      } catch {}
    }

    if (mergedAthletes.length > 0) {
      const activeAth = mergedAthletes.find((a) => a.id === bestMeta?.activeAthleteId) || mergedAthletes[0];
      const activeT = activeAth.tests?.find((t) => t.id === bestMeta?.activeTestId) || activeAth.tests?.[0];
      return ensureLabSettings({
        activeAthleteId: activeAth.id,
        activeTestId: activeT?.id || "",
        athletes: mergedAthletes
      });
    }
  } catch {}
  return null;
}

function mergeMigratedStates(idbState, lsState) {
  if (!idbState && !lsState) return ensureLabSettings(getSeedState());
  if (!idbState) return ensureLabSettings(lsState);
  if (!lsState) return ensureLabSettings(idbState);

  const deletedAthSet = new Set([
    ...(idbState.deletedIds?.athletes || []).map(String),
    ...(lsState.deletedIds?.athletes || []).map(String)
  ]);
  const deletedTestSet = new Set([
    ...(idbState.deletedIds?.tests || []).map(String),
    ...(lsState.deletedIds?.tests || []).map(String)
  ]);

  const byId = new Map();
  for (const a of idbState.athletes || []) {
    if (a?.id && !deletedAthSet.has(String(a.id))) byId.set(String(a.id), a);
  }

  for (const la of lsState.athletes || []) {
    if (!la?.id || deletedAthSet.has(String(la.id))) continue;
    const key = String(la.id);
    const ex = byId.get(key);
    if (!ex) {
      byId.set(key, la);
    } else {
      const testMap = new Map((ex.tests || []).map((t) => [String(t.id), t]));
      for (const lt of la.tests || []) {
        if (!lt?.id || deletedTestSet.has(String(lt.id))) continue;
        const curT = testMap.get(String(lt.id));
        if (!curT) {
          testMap.set(String(lt.id), lt);
        } else {
          const curLen = curT.innocor?.series?.length || 0;
          const legLen = lt.innocor?.series?.length || 0;
          const winner = (Number(lt.updatedAt) || 0) > (Number(curT.updatedAt) || 0) ? { ...curT, ...lt } : { ...lt, ...curT };
          if (legLen > curLen) winner.innocor = lt.innocor;
          testMap.set(String(lt.id), winner);
        }
      }
      const exTime = Number(ex.updatedAt) || 0;
      const laTime = Number(la.updatedAt) || 0;
      byId.set(key, {
        ...(laTime > exTime ? { ...ex, ...la } : { ...la, ...ex }),
        tests: Array.from(testMap.values()),
        updatedAt: Math.max(exTime, laTime)
      });
    }
  }

  const mergedTrashAthMap = new Map();
  for (const tr of [...(idbState.trash?.athletes || []), ...(lsState.trash?.athletes || [])]) {
    if (tr?.trashId && !mergedTrashAthMap.has(tr.trashId)) mergedTrashAthMap.set(tr.trashId, tr);
  }
  const mergedTrashTestMap = new Map();
  for (const tr of [...(idbState.trash?.tests || []), ...(lsState.trash?.tests || [])]) {
    if (tr?.trashId && !mergedTrashTestMap.has(tr.trashId)) mergedTrashTestMap.set(tr.trashId, tr);
  }

  return ensureLabSettings({
    ...lsState,
    ...idbState,
    labSettings: { ...(lsState.labSettings || {}), ...(idbState.labSettings || {}) },
    trash: {
      athletes: Array.from(mergedTrashAthMap.values()),
      tests: Array.from(mergedTrashTestMap.values())
    },
    deletedIds: {
      athletes: Array.from(deletedAthSet),
      tests: Array.from(deletedTestSet)
    },
    athletes: Array.from(byId.values())
  });
}

// Synchronous boot fallback while ES modules evaluate before async initPrimaryStorage resolves
export function loadState() {
  const legacy = readLegacyLocalStorageState();
  if (legacy) return legacy;
  try {
    const rawMeta = localStorage.getItem(LS_LIGHT_META_KEY);
    if (rawMeta) {
      const meta = JSON.parse(rawMeta);
      const seed = ensureLabSettings(getSeedState());
      if (meta?.labSettings) seed.labSettings = { ...seed.labSettings, ...meta.labSettings };
      return seed;
    }
  } catch {}
  return ensureLabSettings(getSeedState());
}

// Primary async IndexedDB initializer + automatic one-time migration from localStorage
export async function initPrimaryStorage() {
  try {
    if (navigator.storage?.persist) {
      navigator.storage.persist().catch(() => {});
    }
  } catch {}

  const db = await openVo2Idb();
  const legacyLsState = readLegacyLocalStorageState();

  if (!db) {
    return legacyLsState || ensureLabSettings(getSeedState());
  }

  const idbState = await readFullStateFromIdb();

  if (legacyLsState) {
    const merged = mergeMigratedStates(idbState, legacyLsState);
    const ok = await writeStateToIdb(merged, { fullSync: true, broadcast: false });
    if (ok) {
      // Free the 5 MB localStorage quota once safely committed to IndexedDB!
      try {
        localStorage.removeItem(STORAGE_KEY);
        for (const k of LEGACY_KEYS) localStorage.removeItem(k);
      } catch {}
    }
    return merged;
  }

  if (idbState && Array.isArray(idbState.athletes) && idbState.athletes.length > 0) {
    return idbState;
  }

  const freshSeed = ensureLabSettings(getSeedState());
  await writeStateToIdb(freshSeed, { fullSync: true, broadcast: false });
  return freshSeed;
}

function getWattFromEncodedRow(entry) {
  if (typeof entry === "string") {
    const p1 = entry.indexOf("|");
    if (p1 === -1) return 0;
    const p2 = entry.indexOf("|", p1 + 1);
    return Number(p2 === -1 ? entry.slice(p1 + 1) : entry.slice(p1 + 1, p2)) || 0;
  }
  if (Array.isArray(entry)) return Number(entry[1]) || 0;
  return 0;
}

function compactSrmRawForStorage(srmRaw, maxRows = 7200) {
  if (!srmRaw || typeof srmRaw !== "object") return null;
  const rowsEncoded = Array.isArray(srmRaw.rowsEncoded)
    ? srmRaw.rowsEncoded
    : (Array.isArray(srmRaw.tuples)
        ? srmRaw.tuples.map((t) =>
            Array.isArray(t)
              ? `${+(Number(t[0]) || 0).toFixed(2)}|${Math.round(Number(t[1]) || 0)}|${Math.round(Number(t[2]) || 0)}|${Math.round(Number(t[3]) || 0)}|${+(Number(t[4]) || 0).toFixed(1)}`
              : String(t || "")
          )
        : null);
  if (!rowsEncoded) return null;

  const base = { ...srmRaw };
  delete base.tuples;

  if (maxRows <= 0) return { ...base, rowsEncoded: [] };
  if (rowsEncoded.length <= maxRows) return { ...base, rowsEncoded };

  const stride = Math.ceil(rowsEncoded.length / maxRows);
  const slim = [];
  for (let i = 0; i < rowsEncoded.length; i += stride) {
    const chunk = rowsEncoded.slice(i, i + stride);
    let best = chunk[0];
    let bestW = getWattFromEncodedRow(best);
    for (let k = 1; k < chunk.length; k++) {
      const cw = getWattFromEncodedRow(chunk[k]);
      if (cw > bestW) {
        best = chunk[k];
        bestW = cw;
      }
    }
    slim.push(best);
  }
  return { ...base, rowsEncoded: slim };
}

function normalizeInnocorForIdb(inn, maxRows = 25000) {
  if (!inn) return null;
  const rN = (v, d = 3) => (typeof v === "number" && Number.isFinite(v) ? +v.toFixed(d) : null);
  const rawSeries = Array.isArray(inn.series) ? inn.series.slice(0, maxRows) : [];
  return {
    fileName: inn.fileName || "",
    importedAt: inn.importedAt || "",
    isLegacyBbbFormat: Boolean(inn.isLegacyBbbFormat),
    hadConcatenatedClockReset: Boolean(inn.hadConcatenatedClockReset),
    seriesLength: inn.seriesLength || rawSeries.length,
    hasHrColumn: Boolean(inn.hasHrColumn),
    meta: inn.meta || {},
    series: rawSeries.map((pt, idx) => {
      const row = {
        seqRow: pt.seqRow ?? idx + 1,
        sec: typeof pt.sec === "number" ? pt.sec : null,
        mmss: pt.mmss || (pt.time ? String(pt.time).slice(-5) : ""),
        time: pt.time || pt.mmss || "",
        vo2Lmin: rN(pt.vo2Lmin, 3),
        vco2Lmin: rN(pt.vco2Lmin, 3),
        veLmin: rN(pt.veLmin, 1),
        rq: rN(pt.rq, 3),
        hr: typeof pt.hr === "number" && Number.isFinite(pt.hr) ? Math.round(pt.hr) : null,
        rf: rN(pt.rf, 1)
      };
      if (typeof pt.vt === "number" && Number.isFinite(pt.vt)) row.vt = rN(pt.vt, 3);
      if (typeof pt.veVo2 === "number" && Number.isFinite(pt.veVo2)) row.veVo2 = rN(pt.veVo2, 1);
      if (typeof pt.veVco2 === "number" && Number.isFinite(pt.veVco2)) row.veVco2 = rN(pt.veVco2, 1);
      if (typeof pt.eeMin === "number" && Number.isFinite(pt.eeMin)) row.eeMin = rN(pt.eeMin, 2);
      if (typeof pt.fatPct === "number" && Number.isFinite(pt.fatPct)) row.fatPct = rN(pt.fatPct, 1);
      if (typeof pt.choPct === "number" && Number.isFinite(pt.choPct)) row.choPct = rN(pt.choPct, 1);
      if (pt.load !== null && pt.load !== undefined && pt.load !== "") row.load = pt.load;
      return row;
    })
  };
}

function prepareAthleteForIdb(ath) {
  return {
    ...ath,
    tests: (ath.tests || []).map((t) => ({
      ...t,
      innocor: normalizeInnocorForIdb(t.innocor, 25000),
      srmRaw: compactSrmRawForStorage(t.srmRaw, 7200),
      srmPeakRaw: compactSrmRawForStorage(t.srmPeakRaw, 7200),
      maxPhase: t.maxPhase
        ? {
            ...t.maxPhase,
            innocor: normalizeInnocorForIdb(t.maxPhase.innocor, 25000),
            srmRaw: compactSrmRawForStorage(t.maxPhase.srmRaw, 7200)
          }
        : null
    }))
  };
}

function saveLightweightMetaToLocalStorage(state) {
  try {
    const lightBranding = { ...(state.labSettings?.branding || {}) };
    delete lightBranding.customLogoDataUrl;
    localStorage.setItem(
      LS_LIGHT_META_KEY,
      JSON.stringify({
        migratedToIdb: true,
        updatedAt: Date.now(),
        activeAthleteId: state.activeAthleteId || "",
        activeTestId: state.activeTestId || "",
        labSettings: { ...(state.labSettings || {}), branding: lightBranding }
      })
    );
  } catch {}
}

function safeClone(val) {
  try {
    return typeof structuredClone === "function" ? structuredClone(val) : JSON.parse(JSON.stringify(val));
  } catch {
    return JSON.parse(JSON.stringify(val));
  }
}

async function writeStateToIdb(stateSnapshot, { athleteIds = null, fullSync = true, pruneDeleted = false, broadcast = true } = {}) {
  const db = await openVo2Idb();
  if (!db) {
    // Emergency fallback ONLY if IndexedDB is completely blocked by browser policy
    try {
      if (fullSync) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(stateSnapshot));
      } else {
        saveLightweightMetaToLocalStorage(stateSnapshot);
      }
      return true;
    } catch (err) {
      console.error("Fallback localStorage fejl:", err);
      return false;
    }
  }

  return new Promise((resolve) => {
    try {
      const hasAthWrites = fullSync || pruneDeleted || (Array.isArray(athleteIds) && athleteIds.length > 0);
      const stores = hasAthWrites ? [STORE_ATHLETES, STORE_META] : [STORE_META];
      const tx = db.transaction(stores, "readwrite");
      const athStore = hasAthWrites ? tx.objectStore(STORE_ATHLETES) : null;
      const metaStore = tx.objectStore(STORE_META);

      const allAthletes = stateSnapshot.athletes || [];
      const orderIds = Array.isArray(stateSnapshot.athleteOrder)
        ? stateSnapshot.athleteOrder.map((id) => String(id))
        : allAthletes.map((a) => String(a.id));
      const activeIdsSet = new Set(orderIds);

      if (athStore) {
        if (fullSync || !Array.isArray(athleteIds)) {
          const keysReq = athStore.getAllKeys();
          keysReq.onsuccess = () => {
            for (const existingKey of keysReq.result || []) {
              if (!activeIdsSet.has(String(existingKey))) {
                athStore.delete(existingKey);
              }
            }
          };
          for (const ath of allAthletes) {
            if (ath?.id) athStore.put(prepareAthleteForIdb(ath));
          }
        } else {
          if (pruneDeleted) {
            const keysReq = athStore.getAllKeys();
            keysReq.onsuccess = () => {
              for (const existingKey of keysReq.result || []) {
                if (!activeIdsSet.has(String(existingKey))) {
                  athStore.delete(existingKey);
                }
              }
            };
          }
          for (const targetId of athleteIds) {
            const found = allAthletes.find((a) => String(a.id) === String(targetId));
            if (found?.id) {
              athStore.put(prepareAthleteForIdb(found));
            } else if (targetId) {
              athStore.delete(String(targetId));
            }
          }
        }
      }

      metaStore.put({
        key: META_RECORD_KEY,
        updatedAt: Date.now(),
        activeAthleteId: stateSnapshot.activeAthleteId || "",
        activeTestId: stateSnapshot.activeTestId || "",
        athleteOrder: orderIds,
        labSettings: stateSnapshot.labSettings || DEFAULT_LAB_SETTINGS,
        trash: stateSnapshot.trash || { athletes: [], tests: [] },
        deletedIds: stateSnapshot.deletedIds || { athletes: [], tests: [] },
        deletedTimestamps: stateSnapshot.deletedTimestamps || { athletes: {}, tests: {} }
      });

      tx.oncomplete = () => {
        saveLightweightMetaToLocalStorage(stateSnapshot);
        if (broadcast && idbBroadcast) {
          try {
            idbBroadcast.postMessage({
              type: "IDB_UPDATED",
              senderId: TAB_INSTANCE_ID,
              athleteIds: Array.isArray(athleteIds) ? athleteIds : null,
              updatedAt: Date.now()
            });
          } catch {}
        }
        resolve(true);
      };
      tx.onerror = () => {
        console.error("IndexedDB skrivefejl:", tx.error);
        resolve(false);
      };
    } catch (err) {
      console.error("IndexedDB transaktionsfejl:", err);
      resolve(false);
    }
  });
}

export function saveState(state, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const targetedIds = Array.isArray(opts.athleteIds) ? [...opts.athleteIds] : null;
  const isFull = opts.fullSync !== undefined ? Boolean(opts.fullSync) : !targetedIds;
  const pruneDeleted = Boolean(opts.pruneDeleted);

  let cloned;
  if (isFull) {
    cloned = safeClone(state);
  } else {
    // Fast targeted clone: ONLY clone the changed athletes + lightweight meta (avoids cloning 650+ tests on every click/keystroke!)
    const targetSet = new Set((targetedIds || []).map((id) => String(id)));
    const allAthletes = state.athletes || [];
    const subsetAthletes = targetSet.size > 0
      ? allAthletes.filter((a) => targetSet.has(String(a?.id))).map((a) => safeClone(a))
      : [];
    cloned = {
      activeAthleteId: state.activeAthleteId || "",
      activeTestId: state.activeTestId || "",
      athleteOrder: allAthletes.map((a) => String(a?.id || "")).filter(Boolean),
      labSettings: safeClone(state.labSettings || DEFAULT_LAB_SETTINGS),
      trash: safeClone(state.trash || { athletes: [], tests: [] }),
      deletedIds: safeClone(state.deletedIds || { athletes: [], tests: [] }),
      deletedTimestamps: safeClone(state.deletedTimestamps || { athletes: {}, tests: {} }),
      athletes: subsetAthletes
    };
  }

  writeQueueChain = writeQueueChain
    .then(() => writeStateToIdb(cloned, {
      athleteIds: targetedIds,
      fullSync: isFull,
      pruneDeleted,
      broadcast: opts.broadcast !== false
    }))
    .catch((err) => {
      console.error("IndexedDB kø-fejl:", err);
      return false;
    });

  return true;
}

export async function flushPrimaryStorageNow() {
  try {
    await writeQueueChain;
  } catch {}
}

export function estimateLocalStorageBytes() {
  if (typeof window === "undefined" || typeof localStorage === "undefined") return null;
  try {
    let totalChars = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || "";
      const v = localStorage.getItem(k) || "";
      totalChars += k.length + v.length;
    }
    // UTF-16 code units in browser localStorage (~2 bytes per char)
    return totalChars * 2;
  } catch {
    return null;
  }
}

export function evaluateStorageHealth({
  usageBytes = null,
  quotaBytes = null,
  localStorageBytes = null,
  localStorageQuotaBytes = 5 * 1024 * 1024,
  warnRatio = 0.75,
  criticalRatio = 0.90
} = {}) {
  const warnings = [];
  let level = "ok"; // 'ok' | 'warning' | 'critical'

  const bump = (next) => {
    if (next === "critical" || (next === "warning" && level === "ok")) level = next;
  };

  const quotaRatio =
    typeof usageBytes === "number" && typeof quotaBytes === "number" && quotaBytes > 0
      ? usageBytes / quotaBytes
      : null;

  if (quotaRatio !== null) {
    if (quotaRatio >= criticalRatio) {
      bump("critical");
      warnings.push(`Browserlager er næsten fyldt (${(quotaRatio * 100).toFixed(1)}%). Eksportér en JSON-backup.`);
    } else if (quotaRatio >= warnRatio) {
      bump("warning");
      warnings.push(`Browserlager nærmer sig grænsen (${(quotaRatio * 100).toFixed(1)}%).`);
    }
  }

  const lsRatio =
    typeof localStorageBytes === "number" && localStorageQuotaBytes > 0
      ? localStorageBytes / localStorageQuotaBytes
      : null;

  if (lsRatio !== null) {
    if (lsRatio >= criticalRatio) {
      bump("critical");
      warnings.push(`localStorage er næsten fyldt (${(lsRatio * 100).toFixed(1)}% af ~5 MB).`);
    } else if (lsRatio >= warnRatio) {
      bump("warning");
      warnings.push(`localStorage er over ${(warnRatio * 100).toFixed(0)}% fyldt (${(lsRatio * 100).toFixed(1)}%).`);
    }
  }

  return { level, quotaRatio, localStorageRatio: lsRatio, warnings };
}

export async function getStorageStats() {
  let usageBytes = null;
  let quotaBytes = null;
  let persisted = false;
  try {
    if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      usageBytes = est.usage ?? null;
      quotaBytes = est.quota ?? null;
    }
    if (typeof navigator !== "undefined" && navigator.storage?.persisted) {
      persisted = await navigator.storage.persisted();
    }
  } catch {}
  const localStorageBytes = estimateLocalStorageBytes();
  const health = evaluateStorageHealth({ usageBytes, quotaBytes, localStorageBytes });
  return {
    engine: idbAvailable ? "IndexedDB" : "localStorage (fallback)",
    usageBytes,
    quotaBytes,
    localStorageBytes,
    persisted,
    health
  };
}

export function resetStorageToSeed() {
  const s = ensureLabSettings({
    ...getSeedState(),
    trash: { athletes: [], tests: [] },
    deletedIds: { athletes: [], tests: [] }
  });
  saveState(s, { fullSync: true });
  return s;
}

export function clearStorageCompletely() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LS_LIGHT_META_KEY);
    for (const k of LEGACY_KEYS) localStorage.removeItem(k);
  } catch {}
  const id = `ath_${Date.now()}`;
  const t = createTestOption("running", "run_submax_to_max", 1, {});
  const empty = ensureLabSettings({
    activeAthleteId: id,
    activeTestId: t.id,
    trash: { athletes: [], tests: [] },
    deletedIds: { athletes: [], tests: [] },
    athletes: [{ id, profile: { name: "Ny udøver", dob: "", sex: "Mand" }, tests: [t] }]
  });
  saveState(empty, { fullSync: true });
  return empty;
}
