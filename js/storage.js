// js/storage.js — Storage, protocol templates (with explicit isMaxTest flag), and seed data
const STORAGE_KEY = "vo2_lab_state";

export const STATIC_DEFAULT_LOGO_CANDIDATES = [
  "/assets/default-logo.svg",
  "assets/default-logo.svg",
  "./assets/default-logo.svg",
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
    .map((t) => t.trim())
    .filter((t) => Boolean(t) && !t.includes("@")); // Never treat an e-mail address as a tag pill!
}

export const DEFAULT_CATEGORIES = ["Højskoleelev", "Efterskoleelev", "Ekstern", "Gymnasie"];

export const DEFAULT_LAB_SETTINGS = {
  knownCategories: ["Højskoleelev", "Efterskoleelev", "Ekstern", "Gymnasie"],
  knownGroups: ["Løbepakke E2026"],
  branding: {
    showLogoOnReport: true,
    customLogoDataUrl: "",
    orgName: "Vejle Idrætshøjskole"
  },
  defaultGasAnalyzer: "Innocor",
  defaultLactateMeter: "Lactate Pro 2",
  lastTester: "",
  knownGasAnalyzers: ["Innocor", "Cosmed", " Oxycon / Jaeger", "Kun laktat (uden maske)"],
  knownLactateMeters: ["Lactate Pro 2", "Lactate Scout 4", "Biosen C-Line", "Lactate Plus", " Ingen laktatmåling"],
  knownTesters: []
};

export function ensureLabSettings(state) {
  if (!state.labSettings) {
    state.labSettings = { ...DEFAULT_LAB_SETTINGS, knownTesters: [] };
  } else {
    state.labSettings = {
      ...DEFAULT_LAB_SETTINGS,
      ...state.labSettings,
      branding: {
        ...DEFAULT_LAB_SETTINGS.branding,
        ...(state.labSettings.branding || {})
      },
      knownGasAnalyzers: Array.from(new Set([...DEFAULT_LAB_SETTINGS.knownGasAnalyzers, ...(state.labSettings.knownGasAnalyzers || [])])).map((s) => s.trim()).filter(Boolean),
      knownLactateMeters: Array.from(new Set([...DEFAULT_LAB_SETTINGS.knownLactateMeters, ...(state.labSettings.knownLactateMeters || [])])).map((s) => s.trim()).filter(Boolean),
      knownTesters: Array.from(new Set(state.labSettings.knownTesters || [])).map((s) => s.trim()).filter(Boolean)
    };
  }
  // Harvest any testers / meters / machines already entered on tests
  for (const ath of state.athletes || []) {
    for (const t of ath.tests || []) {
      if (!t.equipment) {
        t.equipment = {
          gasAnalyzer: state.labSettings.defaultGasAnalyzer,
          lactateMeter: state.labSettings.defaultLactateMeter,
          tester: state.labSettings.lastTester || ""
        };
      }
      if (t.equipment.tester && !state.labSettings.knownTesters.includes(t.equipment.tester.trim())) {
        state.labSettings.knownTesters.push(t.equipment.tester.trim());
      }
      if (t.equipment.gasAnalyzer && !state.labSettings.knownGasAnalyzers.includes(t.equipment.gasAnalyzer.trim())) {
        state.labSettings.knownGasAnalyzers.push(t.equipment.gasAnalyzer.trim());
      }
      if (t.equipment.lactateMeter && !state.labSettings.knownLactateMeters.includes(t.equipment.lactateMeter.trim())) {
        state.labSettings.knownLactateMeters.push(t.equipment.lactateMeter.trim());
      }
    }
    if (!ath.profile) ath.profile = { name: "Udøver", sex: "Mand", dob: "", category: "", groupTag: "" };
    const cleanSex = normalizeSexValue(ath.profile.sex);
    if (ath.profile.sex && !cleanSex) {
      ath.profile.sex = "Mand";
    } else if (cleanSex) {
      ath.profile.sex = cleanSex;
    }
    if (ath.profile.category === undefined) ath.profile.category = "";
    if (ath.profile.groupTag === undefined) ath.profile.groupTag = "";
    if (ath.profile.category && !state.labSettings.knownCategories.includes(ath.profile.category.trim())) {
      state.labSettings.knownCategories.push(ath.profile.category.trim());
    }
    for (const singleTag of parseAthleteTags(ath.profile)) {
      if (!state.labSettings.knownGroups.includes(singleTag)) {
        state.labSettings.knownGroups.push(singleTag);
      }
    }
  }
  state.labSettings.knownCategories = Array.from(new Set([...DEFAULT_CATEGORIES, ...(state.labSettings.knownCategories || [])])).map((s) => s.trim()).filter(Boolean);
  state.labSettings.knownGroups = Array.from(new Set(["Løbepakke E2026", ...(state.labSettings.knownGroups || [])])).map((s) => s.trim()).filter(Boolean);
  return state;
}


export const PROTOCOLS_BY_MODALITY = {
  running: [
    { key: "run_submax_to_max", label: "Trappetest til Max (Submax → Max)", protocolType: "vo2_submax_to_max", isMaxTest: true, desc: "Trin på 3–4 min med laktat hele vejen op til udmattelse/max." },
    { key: "run_submax_cutoff", label: "Submax trappetest (med cutoff)", protocolType: "submax_vo2", isMaxTest: false, desc: "Afbrydes ved LT2/submax. Fokus på løbeøkonomi, tærskler og zoner." },
    { key: "run_vo2_ramp", label: "Maksimal Rampetest (VO2max)", protocolType: "vo2_max", isMaxTest: true, desc: "Kontinuerlig rampe med stigende hældning (5–10 min) til udmattelse for præcis VO2max." },
    { key: "run_combined", label: "Kombineret test (Submax + Rampe)", protocolType: "vo2_submax_to_max", isMaxTest: true, desc: "Først submax trappetest til LT2, pause og afsluttende rampetest for VO2max." }
  ],
  cycling: [
    { key: "cycle_submax_step", label: "Submax trappetest (med cutoff)", protocolType: "submax_vo2", isMaxTest: false, desc: "Submaksimale watt-trin med laktat og VO2." },
    { key: "cycle_step_to_max", label: "Trappetest til Max (Watt)", protocolType: "vo2_submax_to_max", isMaxTest: true, desc: "Trappetest med laktat og ilt hele vejen til udmattelse." },
    { key: "cycle_5min_allout", label: "5 min All-Out + Peak Watt", protocolType: "vo2_max", isMaxTest: true, desc: "5 minutters maksimal all-out for VO2max samt mulighed for 2 peak watt tests uden maske." }
  ]
};

export const PROTOCOL_TEMPLATES = Object.fromEntries(
  [...PROTOCOLS_BY_MODALITY.running, ...PROTOCOLS_BY_MODALITY.cycling].map((p) => [p.key, p])
);

export function findProtocolMeta(modality, key) {
  const list = PROTOCOLS_BY_MODALITY[modality] || PROTOCOLS_BY_MODALITY.running;
  return list.find((p) => p.key === key) || list[0];
}

export function createTestOption(modality, tplKey, testNumber = 1, baseMetrics = {}, wizardConfig = null, labSettings = null) {
  const tpl = findProtocolMeta(modality, tplKey);
  const isCycling = modality === "cycling";
  const weightKg = Number(baseMetrics.weightKg) || 75;
  const heightCm = Number(baseMetrics.heightCm) || 178;
  const lab = labSettings || DEFAULT_LAB_SETTINGS;

  let steps = [];
  if (tpl.key === "cycle_5min_allout") {
    const startW = Number(wizardConfig?.startIntensity) || Math.round(weightKg * 4.0);
    steps = [{
      id: `s_${Date.now()}_1`,
      name: "5 min All-Out",
      startTime: "00:00",
      endTime: "05:00",
      intensity: startW,
      lactate: null,
      hr: null,
      inclineOrWkg: +(startW / weightKg).toFixed(2),
      fromRow: null,
      toRow: null,
      vo2Lmin: null,
      vco2Lmin: null,
      veLmin: null,
      rf: null,
      rq: null,
      cvVo2Pct: null
    }];
  } else if (!isCycling && tpl.protocolType === "vo2_max") {
    // Standard Running Max-Ramp Protocol:
    // Min 0–2: Fast startfart (~LT2 eller 5k-fart minus 1 km/t) @ 0% hældning
    // Min 2–3: Første hældningsstigning (+2% -> 2%)
    // Min 3+: Kontinuerlig rampe (+1% hvert minut -> 3%, 4%, 5%, 6%, 7%...)
    const baseSpeed = Number(wizardConfig?.startIntensity) || 13.5;
    const flatMins = Number.isFinite(Number(wizardConfig?.rampFlatMinutes)) ? Math.max(1, Math.round(Number(wizardConfig.rampFlatMinutes))) : 2;
    const firstJump = Number.isFinite(Number(wizardConfig?.rampFirstJumpPct)) ? Number(wizardConfig.rampFirstJumpPct) : 2.0;
    const incStep = Number.isFinite(Number(wizardConfig?.rampInclineStep)) ? Number(wizardConfig.rampInclineStep) : 1.0;
    const count = Number(wizardConfig?.stepCount) || 8;

    steps = Array.from({ length: count }, (_, idx) => {
      let incPct = 0;
      if (idx >= flatMins) {
        incPct = +(firstJump + (idx - flatMins) * incStep).toFixed(1);
      }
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
    // Step tests (Running km/t or Cycling Watt — submax cutoff or INEOS submax -> max)
    const count = Number(wizardConfig?.stepCount) || (tpl.isMaxTest ? 6 : 5);
    const startVal = Number(wizardConfig?.startIntensity) || (isCycling ? 150 : 10);
    const incVal = Number(wizardConfig?.increment) || (isCycling ? 30 : 1.0);
    const fixedInc = Number.isFinite(Number(wizardConfig?.fixedInclinePct)) ? Number(wizardConfig.fixedInclinePct) : 0;

    steps = Array.from({ length: count }, (_, idx) => {
      const val = +(startVal + idx * incVal).toFixed(1);
      return {
        id: `s_${Date.now()}_${idx + 1}`,
        name: `Interval ${idx + 1}`,
        startTime: "",
        endTime: "",
        intensity: val,
        lactate: null,
        hr: null,
        inclineOrWkg: isCycling ? +(val / weightKg).toFixed(2) : fixedInc,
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

  return {
    id: `test_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    testNumber,
    templateKey: tpl.key,
    label: `Test #${testNumber} – ${isCycling ? "Cykel" : "Løb"}`,
    date: new Date().toISOString().slice(0, 10),
    time: new Date().toTimeString().slice(0, 8),
    protocolType: tpl.protocolType,
    isMaxTest: tpl.isMaxTest,
    modality,
    compareWithTestId: null,
    reportCompareEnabled: true,
    fixedInclinePct: Number.isFinite(Number(wizardConfig?.fixedInclinePct)) ? Number(wizardConfig.fixedInclinePct) : 0,
    equipment: {
      gasAnalyzer: lab.defaultGasAnalyzer || "Innocor",
      lactateMeter: lab.defaultLactateMeter || "Lactate Pro 2",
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
    peakPowerAttempts: [
      { label: "Peak Watt #1 (uden maske)", maxWatt: null, avgWatt: null, durationSec: 10 },
      { label: "Peak Watt #2 (uden maske)", maxWatt: null, avgWatt: null, durationSec: 10 }
    ],
    environment: {
      barometricPressureMmHg: 760,
      ambientTempC: 21,
      ambientHumidityPct: 60,
      stpd: null,
      btpsEksp: null,
      hrSource: ""
    },
    manualLt1: { enabled: false, intensity: null, lactate: null, hr: null },
    manualLt2: { enabled: false, intensity: null, lactate: null, hr: null },
    coachFeedback: "",
    notes: "",
    innocor: null,
    steps
  };
}

export function getSeedState() {
  const profile = { name: "Mingus", dob: "2005-12-09", sex: "Mand", category: "Højskoleelev", groupTag: "Løbepakke E2026" };

  const t1 = {
    id: "test_mingus_1",
    testNumber: 1,
    templateKey: "run_submax_to_max",
    label: "Løbetest #1 (03-09-2026)",
    date: "2026-09-03",
    time: "09:13:58",
    protocolType: "vo2_submax_to_max",
    isMaxTest: true,
    modality: "running",
    compareWithTestId: null,
    reportCompareEnabled: true,
    fixedInclinePct: 0,
    sessionMetrics: { weightKg: 80, heightCm: 188, measuredMaxHr: 198, estMaxHr: 193.3, borgPeak: 19 },
    maxData: { intensity: 16.0, lactate: 13.0, hr: 198, fromRow: 145, toRow: 147, vo2Lmin: 4.04933, vco2Lmin: 4.18, veLmin: 148.5, rq: 1.03 },
    peakPowerAttempts: [],
    environment: { barometricPressureMmHg: 752, ambientTempC: 21, ambientHumidityPct: 70, stpd: 0.8169, btpsEksp: 1.1052, hrSource: "Polar H10 829FD829" },
    manualLt1: { enabled: true, intensity: 10.0, lactate: 2.2, hr: 166 },
    manualLt2: { enabled: true, intensity: 12.5, lactate: 3.9, hr: 180 },
    coachFeedback: "Flot gennemført trappetest til max. Gennemsnitlig løbeøkonomi på 200 ml/kg/km og VO2max på 4,05 L/min (kondital 50,6 ml/kg/min). Prioritér rolige pas i Zone 1–2 under 166 bpm for at løfte basen ved LT1, suppleret med kontrollerede tærskelintervaller omkring 12,0–12,8 km/t.",
    notes: "0% hældning på bånd. Laktat målt i 30-45 sek pause mellem hvert trin.",
    innocor: {
      fileName: "VO2-test_Mingus_Innocor_Test_1.csv",
      seriesLength: 168,
      hasHrColumn: false,
      meta: { testDato: "2026-09-03", hrKilde: "Polar H10 829FD829", barometriskTryk: 752, omgivelsesTemp: 21, omgivelsesFugt: 70, stpd: 0.8169, btpsEksp: 1.1052, fornavn: "Mingus", efternavn: "VIH", kon: "Mand", hojdeCm: 188, vaegtKg: 80, fodt: "2005-12-09" },
      series: []
    },
    steps: [
      { id: "s1", name: "Interval 1", startTime: "02:10", endTime: "03:00", intensity: 10, lactate: 2.2, hr: 163, inclineOrWkg: 0, fromRow: 16, toRow: 21, vo2Lmin: 2.70878, vco2Lmin: 2.38677, veLmin: 59.0667, rf: 34.25, rq: 0.881667, cvVo2Pct: 3.27 },
      { id: "s2", name: "Interval 2", startTime: "05:40", endTime: "06:30", intensity: 11, lactate: 2.4, hr: 171, inclineOrWkg: 0, fromRow: 37, toRow: 42, vo2Lmin: 2.99479, vco2Lmin: 2.68108, veLmin: 66.9833, rf: 29.95, rq: 0.895, cvVo2Pct: 1.32 },
      { id: "s3", name: "Interval 3", startTime: "09:10", endTime: "10:00", intensity: 12, lactate: 3.2, hr: 179, inclineOrWkg: 0, fromRow: 58, toRow: 63, vo2Lmin: 3.29041, vco2Lmin: 3.08513, veLmin: 77.9, rf: 29.4333, rq: 0.938333, cvVo2Pct: 3.44 },
      { id: "s4", name: "Interval 4", startTime: "13:10", endTime: "14:00", intensity: 13, lactate: 4.9, hr: 186, inclineOrWkg: 0, fromRow: 82, toRow: 87, vo2Lmin: 3.50453, vco2Lmin: 3.32974, veLmin: 93.3333, rf: 30.9167, rq: 0.95, cvVo2Pct: 2.23 },
      { id: "s5", name: "Interval 5", startTime: "16:41", endTime: "17:31", intensity: 14, lactate: 6.3, hr: 190, inclineOrWkg: 0, fromRow: 103, toRow: 108, vo2Lmin: 3.70054, vco2Lmin: 3.60311, veLmin: 111.55, rf: 39.3167, rq: 0.973333, cvVo2Pct: 1.51 },
      { id: "s6", name: "Interval 6", startTime: "20:11", endTime: "21:01", intensity: 15, lactate: 9.5, hr: 192, inclineOrWkg: 0, fromRow: 124, toRow: 129, vo2Lmin: 3.91248, vco2Lmin: 3.9787, veLmin: 132.467, rf: 46.1167, rq: 1.015, cvVo2Pct: 1.33 },
      { id: "s7", name: "Interval 7", startTime: "23:11", endTime: "24:01", intensity: 16, lactate: 13.0, hr: 196, inclineOrWkg: 0, fromRow: 142, toRow: 147, vo2Lmin: 4.03714, vco2Lmin: 4.12652, veLmin: 147.55, rf: 56.9333, rq: 1.02, cvVo2Pct: 0.49 }
    ]
  };

  const t2 = {
    id: "test_mingus_2",
    testNumber: 2,
    templateKey: "run_submax_to_max",
    label: "Løbetest #2 (07-12-2026)",
    date: "2026-12-07",
    time: "13:54:36",
    protocolType: "vo2_submax_to_max",
    isMaxTest: true,
    modality: "running",
    compareWithTestId: "test_mingus_1",
    sessionMetrics: { weightKg: 82, heightCm: 189, measuredMaxHr: 196, estMaxHr: 193.3, borgPeak: 19 },
    maxData: { intensity: 17.0, lactate: 12.6, hr: 196, fromRow: 175, toRow: 177, vo2Lmin: 4.59, vco2Lmin: 4.84, veLmin: 177.1, rq: 1.06 },
    peakPowerAttempts: [],
    environment: { barometricPressureMmHg: 770, ambientTempC: 21, ambientHumidityPct: 89, stpd: 0.8378, btpsEksp: 1.0988, hrSource: "Polar H10 02D62E29" },
    manualLt1: { enabled: true, intensity: 11.2, lactate: 2.1, hr: 161 },
    manualLt2: { enabled: true, intensity: 14.0, lactate: 3.9, hr: 181 },
    coachFeedback: "Markant fremgang siden september! Selvom kropsvægten er steget til 82 kg (+1 cm højde), er absolut VO2max løftet fra 4,05 til 4,59 L/min (kondital 56,0 ml/kg/min), og pulsen ligger 10–14 slag lavere ved 10–14 km/t.",
    notes: "CPET MIX test 07-12-2026. Tydelige steady-state plateauer på alle 8 trin.",
    innocor: null,
    steps: [
      { id: "t2s1", name: "Interval 1", startTime: "02:20", endTime: "03:10", intensity: 10, lactate: 1.6, hr: 154, inclineOrWkg: 0, fromRow: 14, toRow: 19, vo2Lmin: 2.90, vco2Lmin: 2.65, veLmin: 68.4, rf: 29.3, rq: 0.91, cvVo2Pct: 1.54 },
      { id: "t2s2", name: "Interval 2", startTime: "06:20", endTime: "07:10", intensity: 11, lactate: 1.9, hr: 157, inclineOrWkg: 0, fromRow: 38, toRow: 43, vo2Lmin: 3.10, vco2Lmin: 2.81, veLmin: 72.8, rf: 26.8, rq: 0.91, cvVo2Pct: 2.74 },
      { id: "t2s3", name: "Interval 3", startTime: "10:10", endTime: "11:00", intensity: 12, lactate: 2.3, hr: 166, inclineOrWkg: 0, fromRow: 61, toRow: 66, vo2Lmin: 3.45, vco2Lmin: 3.23, veLmin: 82.5, rf: 28.5, rq: 0.94, cvVo2Pct: 4.19 },
      { id: "t2s4", name: "Interval 4", startTime: "14:30", endTime: "15:20", intensity: 13, lactate: 3.0, hr: 174, inclineOrWkg: 0, fromRow: 87, toRow: 92, vo2Lmin: 3.78, vco2Lmin: 3.60, veLmin: 95.8, rf: 32.4, rq: 0.95, cvVo2Pct: 3.36 },
      { id: "t2s5", name: "Interval 5", startTime: "18:21", endTime: "19:11", intensity: 14, lactate: 4.0, hr: 181, inclineOrWkg: 0, fromRow: 110, toRow: 115, vo2Lmin: 4.13, vco2Lmin: 4.08, veLmin: 121.2, rf: 41.0, rq: 0.99, cvVo2Pct: 1.71 },
      { id: "t2s6", name: "Interval 6", startTime: "21:51", endTime: "22:41", intensity: 15, lactate: 5.8, hr: 186, inclineOrWkg: 0, fromRow: 131, toRow: 136, vo2Lmin: 4.24, vco2Lmin: 4.19, veLmin: 132.5, rf: 46.2, rq: 0.99, cvVo2Pct: 3.03 },
      { id: "t2s7", name: "Interval 7", startTime: "25:21", endTime: "26:11", intensity: 16, lactate: 8.6, hr: 192, inclineOrWkg: 0, fromRow: 152, toRow: 157, vo2Lmin: 4.39, vco2Lmin: 4.52, veLmin: 156.4, rf: 54.0, rq: 1.03, cvVo2Pct: 2.44 },
      { id: "t2s8", name: "Interval 8", startTime: "28:51", endTime: "29:41", intensity: 17, lactate: 12.6, hr: 195, inclineOrWkg: 0, fromRow: 173, toRow: 178, vo2Lmin: 4.59, vco2Lmin: 4.83, veLmin: 177.1, rf: 63.8, rq: 1.05, cvVo2Pct: 1.36 }
    ]
  };

  const emilProfile = { name: "Emil Bak", dob: "2004-11-19", sex: "Mand", category: "Højskoleelev", groupTag: "Løbepakke E2026" };
  const emilT1 = {
    id: "test_emil_1",
    testNumber: 1,
    templateKey: "run_submax_to_max",
    label: "Løbetest #1 (02-09-2026)",
    date: "2026-09-02",
    time: "13:35:03",
    protocolType: "vo2_submax_to_max",
    isMaxTest: true,
    modality: "running",
    compareWithTestId: null,
    reportCompareEnabled: true,
    fixedInclinePct: 0,
    sessionMetrics: { weightKg: 72, heightCm: 174, measuredMaxHr: 196, estMaxHr: 192.7, borgPeak: null },
    maxData: { intensity: 15.0, lactate: null, hr: 196, fromRow: 118, toRow: 120, vo2Lmin: 3.898, vco2Lmin: 4.10, veLmin: 165.0, rq: 1.08 },
    peakPowerAttempts: [],
    environment: { barometricPressureMmHg: 756, ambientTempC: 20, ambientHumidityPct: 75, stpd: 0.8215, btpsEksp: 1.1085, hrSource: "Polar H10 02D62E29" },
    manualLt1: { enabled: false, intensity: null, lactate: null, hr: null },
    manualLt2: { enabled: false, intensity: null, lactate: null, hr: null },
    coachFeedback: "Baseline efterårstest (72 kg). Kondital 54,1 ml/kg/min.",
    notes: "CPET MIX 02-09-2026.",
    innocor: null,
    steps: [
      { id: "e1s1", name: "Interval 1", startTime: "02:10", endTime: "03:00", intensity: 10, lactate: null, hr: 158, inclineOrWkg: 0, fromRow: 13, toRow: 18, vo2Lmin: 2.636, vco2Lmin: 2.370, veLmin: 79.5, rf: 46.7, rq: 0.90, cvVo2Pct: 3.6 },
      { id: "e1s2", name: "Interval 2", startTime: "05:40", endTime: "06:30", intensity: 11, lactate: null, hr: 165, inclineOrWkg: 0, fromRow: 34, toRow: 39, vo2Lmin: 2.896, vco2Lmin: 2.714, veLmin: 95.6, rf: 46.9, rq: 0.94, cvVo2Pct: 4.5 },
      { id: "e1s3", name: "Interval 3", startTime: "09:20", endTime: "10:10", intensity: 12, lactate: null, hr: 175, inclineOrWkg: 0, fromRow: 56, toRow: 61, vo2Lmin: 3.200, vco2Lmin: 3.073, veLmin: 111.1, rf: 74.2, rq: 0.96, cvVo2Pct: 2.2 },
      { id: "e1s4", name: "Interval 4", startTime: "12:50", endTime: "13:40", intensity: 13, lactate: null, hr: 183, inclineOrWkg: 0, fromRow: 77, toRow: 82, vo2Lmin: 3.454, vco2Lmin: 3.420, veLmin: 129.0, rf: 57.0, rq: 0.99, cvVo2Pct: 3.0 },
      { id: "e1s5", name: "Interval 5", startTime: "16:20", endTime: "17:11", intensity: 14, lactate: null, hr: 189, inclineOrWkg: 0, fromRow: 98, toRow: 103, vo2Lmin: 3.684, vco2Lmin: 3.837, veLmin: 148.9, rf: 59.5, rq: 1.04, cvVo2Pct: 2.5 },
      { id: "e1s6", name: "Interval 6", startTime: "19:51", endTime: "20:41", intensity: 15, lactate: null, hr: 195, inclineOrWkg: 0, fromRow: 119, toRow: 124, vo2Lmin: 3.838, vco2Lmin: 4.093, veLmin: 165.2, rf: 72.5, rq: 1.07, cvVo2Pct: 3.2 }
    ]
  };
  const emilT2 = {
    id: "test_emil_2",
    testNumber: 2,
    templateKey: "run_submax_to_max",
    label: "Løbetest #2 (07-12-2026)",
    date: "2026-12-07",
    time: "14:55:44",
    protocolType: "vo2_submax_to_max",
    isMaxTest: true,
    modality: "running",
    compareWithTestId: "test_emil_1",
    sessionMetrics: { weightKg: 75, heightCm: 174, measuredMaxHr: 196, estMaxHr: 192.6, borgPeak: null },
    maxData: { intensity: 15.0, lactate: null, hr: 196, fromRow: 123, toRow: 125, vo2Lmin: 3.983, vco2Lmin: 4.31, veLmin: 173.8, rq: 1.09 },
    peakPowerAttempts: [],
    environment: { barometricPressureMmHg: 769, ambientTempC: 17, ambientHumidityPct: 98, stpd: 0.8366, btpsEksp: 1.1175, hrSource: "Polar H10 02D62E29" },
    manualLt1: { enabled: false, intensity: null, lactate: null, hr: null },
    manualLt2: { enabled: false, intensity: null, lactate: null, hr: null },
    coachFeedback: "Testet 2 dage efter halvmaraton (75 kg). Højere absolut VO2max (3,98 L/min), men tydelige træthedsmarkører ved lave hastigheder.",
    notes: "Løbet halvmaraton 2 dage før testen.",
    innocor: null,
    steps: [
      { id: "e2s1", name: "Interval 1", startTime: "02:10", endTime: "03:00", intensity: 10, lactate: null, hr: 160, inclineOrWkg: 0, fromRow: 13, toRow: 18, vo2Lmin: 2.806, vco2Lmin: 2.554, veLmin: 83.5, rf: 40.4, rq: 0.91, cvVo2Pct: 3.5 },
      { id: "e2s2", name: "Interval 2", startTime: "05:50", endTime: "06:40", intensity: 11, lactate: null, hr: 169, inclineOrWkg: 0, fromRow: 35, toRow: 40, vo2Lmin: 3.022, vco2Lmin: 2.902, veLmin: 97.8, rf: 47.8, rq: 0.96, cvVo2Pct: 3.3 },
      { id: "e2s3", name: "Interval 3", startTime: "09:20", endTime: "10:10", intensity: 12, lactate: null, hr: 178, inclineOrWkg: 0, fromRow: 56, toRow: 61, vo2Lmin: 3.315, vco2Lmin: 3.304, veLmin: 113.5, rf: 49.9, rq: 1.00, cvVo2Pct: 1.6 },
      { id: "e2s4", name: "Interval 4", startTime: "12:50", endTime: "13:40", intensity: 13, lactate: null, hr: 183, inclineOrWkg: 0, fromRow: 77, toRow: 82, vo2Lmin: 3.568, vco2Lmin: 3.596, veLmin: 126.4, rf: 55.5, rq: 1.01, cvVo2Pct: 1.9 },
      { id: "e2s5", name: "Interval 5", startTime: "16:41", endTime: "17:31", intensity: 14, lactate: null, hr: 190, inclineOrWkg: 0, fromRow: 100, toRow: 105, vo2Lmin: 3.779, vco2Lmin: 3.988, veLmin: 153.0, rf: 65.0, rq: 1.06, cvVo2Pct: 2.0 },
      { id: "e2s6", name: "Interval 6", startTime: "20:01", endTime: "20:51", intensity: 15, lactate: null, hr: 196, inclineOrWkg: 0, fromRow: 120, toRow: 125, vo2Lmin: 3.980, vco2Lmin: 4.299, veLmin: 173.8, rf: 74.6, rq: 1.08, cvVo2Pct: 2.3 }
    ]
  };

  return {
    activeAthleteId: "ath_mingus",
    activeTestId: t1.id,
    athletes: [
      { id: "ath_mingus", profile, tests: [t1, t2] },
      { id: "ath_emil", profile: emilProfile, tests: [emilT1, emilT2] }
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

export function loadState() {
  try {
    let raw = localStorage.getItem(STORAGE_KEY);

    // If permanent key isn't populated yet, recover user's existing data from previous versions!
    if (!raw) {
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
                // Merge tests that aren't already present, preferring tests that HAVE innocor.series!
                for (const oldTest of ath.tests || []) {
                  const matchIdx = existing.tests.findIndex((t) => t.id === oldTest.id || (t.label === oldTest.label && t.date === oldTest.date));
                  if (matchIdx === -1) {
                    existing.tests.push(oldTest);
                  } else if (!existing.tests[matchIdx].innocor?.series?.length && oldTest.innocor?.series?.length) {
                    existing.tests[matchIdx] = oldTest;
                  }
                }
              }
            }
          }
        } catch {
          // ignore malformed legacy entry
        }
      }

      if (mergedAthletes.length > 0) {
        // Also ensure seed Emil Bak is added ONLY if user doesn't already have Emil
        const seed = getSeedState();
        for (const seedAth of seed.athletes) {
          const exists = mergedAthletes.some(
            (a) => a.id === seedAth.id || (a.profile?.name || "").toLowerCase().includes("emil")
          );
          if (!exists && seedAth.id === "ath_emil") {
            mergedAthletes.push(seedAth);
          }
        }

        const activeAth = mergedAthletes.find((a) => a.id === bestMeta?.activeAthleteId) || mergedAthletes[0];
        const activeT = activeAth.tests?.find((t) => t.id === bestMeta?.activeTestId) || activeAth.tests?.[0];
        const migrated = {
          activeAthleteId: activeAth.id,
          activeTestId: activeT?.id || "",
          athletes: mergedAthletes
        };
        ensureLabSettings(migrated);
        saveState(migrated);
        return migrated;
      }

      const s = ensureLabSettings(getSeedState());
      saveState(s);
      return s;
    }

    const p = JSON.parse(raw);
    if (!p || !Array.isArray(p.athletes) || !p.athletes.length) return ensureLabSettings(getSeedState());
    return ensureLabSettings(p);
  } catch {
    return getSeedState();
  }
}

export function saveState(state) {
  try {
    const compact = {
      ...state,
      athletes: state.athletes.map((a) => ({
        ...a,
        tests: (a.tests || []).map((t) => ({
          ...t,
          innocor: t.innocor
            ? {
                fileName: t.innocor.fileName,
                seriesLength: t.innocor.seriesLength,
                hasHrColumn: t.innocor.hasHrColumn,
                meta: t.innocor.meta,
                // Store up to 1500 rows (>4 hours of 10-sec Innocor measurements) so full test series is always kept!
                series: Array.isArray(t.innocor.series) ? t.innocor.series.slice(0, 1500) : []
              }
            : null
        }))
      }))
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(compact));
    return true;
  } catch (err) {
    console.warn("Kunne ikke gemme i localStorage (muligvis fuldt):", err);
    return false;
  }
}

export function resetStorageToSeed() {
  const s = getSeedState();
  saveState(s);
  return s;
}

export function clearStorageCompletely() {
  localStorage.removeItem(STORAGE_KEY);
  for (const k of LEGACY_KEYS) localStorage.removeItem(k);
  const id = `ath_${Date.now()}`;
  const t = createTestOption("running", "run_submax_to_max", 1, { weightKg: 75, heightCm: 178, estMaxHr: 192 });
  const empty = { activeAthleteId: id, activeTestId: t.id, athletes: [{ id, profile: { name: "Ny udøver", dob: "", sex: "Mand" }, tests: [t] }] };
  saveState(empty);
  return empty;
}
