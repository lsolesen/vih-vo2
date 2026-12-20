import test from "node:test";
import assert from "node:assert/strict";
import { getSeedState, splitTagHierarchy, normalizeTagPath, tagMatchesFilter, buildHierarchicalTagOptions } from "../js/storage.js";
import { analyzeTest, analyzeFatigueAndRecovery, speedToPaceMmSs, toFiniteNum, calcTheoreticalMaxHr } from "../js/physiology.js";
import { parseInnocorCsv, autoDetectStepIntervals } from "../js/innocor-parser.js";
import { parseSrmText, packCompactSrmRaw, unpackSrmRawRows } from "../js/srm-parser.js";
import { APP_VERSION } from "../js/version.js";

test("Central version er defineret og følger v175", () => {
  assert.equal(APP_VERSION, "v175");
});

test("Grundlæggende hjælpere: danske kommatal, pace og teoretisk maxpuls", () => {
  assert.equal(toFiniteNum("12,5"), 12.5);
  assert.equal(speedToPaceMmSs(12.0), "05.00");
  assert.equal(speedToPaceMmSs(15.0), "04.00");
  const hrMax = calcTheoreticalMaxHr("2006-06-01", "2026-06-01");
  assert.ok(hrMax >= 193 && hrMax <= 195);
});

test("Eksempel trappetest til max udregner VO2peak, Kondital, O2-puls og zoner uden at mutere data", () => {
  const seed = getSeedState();
  const ath = seed.athletes[0];
  const t = ath.tests[0];
  const snapshotBefore = JSON.stringify(t);

  const res = analyzeTest(t, ath.profile);
  assert.equal(JSON.stringify(t), snapshotBefore, "analyzeTest må aldrig mutere testdata");
  assert.ok(Math.abs(res.kondital - 50.6) < 0.2);
  assert.ok(res.maxO2Pulse > 19 && res.maxO2Pulse < 22);
  assert.equal(Math.round(res.meanEconomy), 203);
  assert.equal(res.zones5.length, 6);
  assert.equal(res.zones3.length, 5);
});

test("Cykeltest med LT2 beregner indendørs og udendørs FTP + zoner uden at mutere data", () => {
  const profile = { name: "Cykelrytter", dob: "2001-03-15", sex: "Mand" };
  const cycTest = {
    id: "t_cyc_lt2",
    modality: "cycling",
    protocolType: "lactate_submax",
    isMaxTest: false,
    outdoorWattOffset: 25,
    date: "2026-10-01",
    sessionMetrics: { weightKg: 76, measuredMaxHr: 194 },
    manualLt1: { enabled: true, intensity: 210, lactate: 1.6, hr: 152 },
    manualLt2: { enabled: true, intensity: 280, lactate: 3.8, hr: 174 },
    steps: [
      { id: "c1", name: "Trin 1", intensity: 180, lactate: 1.1, hr: 138, vo2Lmin: 2.65, vco2Lmin: 2.25, rq: 0.85 },
      { id: "c2", name: "Trin 2", intensity: 220, lactate: 1.8, hr: 156, vo2Lmin: 3.15, vco2Lmin: 2.80, rq: 0.89 },
      { id: "c3", name: "Trin 3", intensity: 260, lactate: 3.1, hr: 169, vo2Lmin: 3.65, vco2Lmin: 3.39, rq: 0.93 }
    ]
  };
  const before = JSON.stringify(cycTest);
  const res = analyzeTest(cycTest, profile);
  assert.equal(JSON.stringify(cycTest), before);
  assert.equal(res.cyclingIndoorFtpWatt, 280);
  assert.equal(res.cyclingOutdoorFtpWatt, 305);
  assert.equal(res.cyclingZonesIndoor.length, 7);
});

test("Submax med cutoff uden LT1/LT2 interpolerer hastigheder inden for målt pulsområde", () => {
  const profile = { name: "Submax Løber", dob: "2000-05-01", sex: "Mand" };
  const submaxTest = {
    id: "t_sub_interp",
    modality: "running",
    protocolType: "lactate_submax",
    isMaxTest: false,
    date: "2026-10-01",
    sessionMetrics: { weightKg: 74 },
    steps: [
      { id: "s1", name: "Trin 1", intensity: 10, lactate: 1.1, hr: 132, vo2Lmin: 2.40, vco2Lmin: 2.04, rq: 0.85 },
      { id: "s2", name: "Trin 2", intensity: 11.5, lactate: 1.4, hr: 148, vo2Lmin: 2.75, vco2Lmin: 2.42, rq: 0.88 },
      { id: "s3", name: "Trin 3", intensity: 13, lactate: 2.3, hr: 164, vo2Lmin: 3.12, vco2Lmin: 2.84, rq: 0.91 }
    ]
  };
  const res = analyzeTest(submaxTest, profile);
  assert.equal(res.zoneMode, "hr_max_fallback");
  assert.equal(res.zoneInterpolationMeta.hasInterpolatedIntensities, true);
  assert.ok(res.zones5[1].isInterpolated === true && res.zones5[1].intFrom > 8);
  assert.equal(res.zones5[4].intFrom, null);
});

test("Intelligent RQ-tjek skelner mellem reel høj start-RQ og kalibreringsfejl (RQ >= 1.00)", () => {
  const baseProfile = { name: "Testløber", dob: "2002-01-01", sex: "Mand" };
  const validHighCarbSubmax = {
    id: "t_rq_ok",
    modality: "running",
    protocolType: "lactate_submax",
    isMaxTest: false,
    date: "2026-10-01",
    sessionMetrics: { weightKg: 72 },
    steps: [
      { id: "s1", name: "Trin 1", intensity: 14, lactate: 0.9, hr: 147, vo2Lmin: 2.51, vco2Lmin: 2.36, rq: 0.94 },
      { id: "s2", name: "Trin 2", intensity: 16, lactate: 1.1, hr: 159, vo2Lmin: 3.10, vco2Lmin: 2.95, rq: 0.95 },
      { id: "s3", name: "Trin 3", intensity: 18, lactate: 1.5, hr: 172, vo2Lmin: 3.65, vco2Lmin: 3.50, rq: 0.96 },
      { id: "s4", name: "Trin 4", intensity: 19, lactate: 3.8, hr: 179, vo2Lmin: 4.00, vco2Lmin: 3.88, rq: 0.97 }
    ]
  };
  const resOk = analyzeTest(validHighCarbSubmax, baseProfile);
  assert.equal(resOk.dataDiagnostics.rqAnomaly.hasAnomaly, false);
  assert.ok(resOk.deepPhysiology.submaxRqObservation !== null);

  const brokenCalSubmax = {
    ...validHighCarbSubmax,
    id: "t_rq_bad",
    steps: validHighCarbSubmax.steps.map((s) => ({ ...s, vco2Lmin: s.vo2Lmin * 1.08, rq: 1.08 }))
  };
  const resBad = analyzeTest(brokenCalSubmax, baseProfile);
  assert.equal(resBad.dataDiagnostics.rqAnomaly.hasAnomaly, true);
  assert.equal(resBad.dataDiagnostics.rqAnomaly.severity, "error");
});

test("Innocor & SRM parsere bevarer rådata og stopper plateau før pausefald", () => {
  const rows = ["t/s;VO2/mL/min;VCO2/mL/min;VE/L/min;HR/bpm"];
  for (let sec = 10; sec <= 180; sec += 10) rows.push(`${sec};2500;2200;62;155`);
  rows.push("190;2350;2120;58;150");
  for (let sec = 200; sec <= 240; sec += 10) rows.push(`${sec};1050;980;28;120`);
  for (let sec = 250; sec <= 420; sec += 10) rows.push(`${sec};2900;2650;74;168`);

  const parsed = parseInnocorCsv(rows.join("\n"), "test.csv");
  assert.ok(parsed.seriesLength >= 40);
  const steps = autoDetectStepIntervals(parsed);
  assert.equal(steps.length, 2);
  assert.equal(steps[0].endTime, "03:00");

  const srmTxt = [
    "SRMfile 10.0 km",
    "2026 10 01",
    "1 1.0 10.0 km Test",
    "250 150 90 32.5 00:01:00",
    "255 152 91 32.8 00:01:01",
    "260 153 92 33.0 00:01:02",
    "265 154 92 33.1 00:01:03"
  ].join("\n");
  const srmParsed = parseSrmText(srmTxt);
  assert.equal(srmParsed.ok, true);
  const packed = packCompactSrmRaw(srmParsed);
  const unpacked = unpackSrmRawRows(packed);
  assert.equal(unpacked.length, 4);
  assert.equal(unpacked[0].watt, 250);
});

test("Ren Max-rampetest med kombineret hastighed og hældning bedømmes via Taylor-plateau uden falske submax-advarsler", () => {
  const profile = { name: "Malte Rampe", dob: "2004-01-30", sex: "Mand" };
  const rampTest = {
    id: "t_pure_max_ramp",
    modality: "running",
    protocolType: "vo2_max",
    templateKey: "run_vo2_ramp",
    isMaxTest: true,
    date: "2026-03-18",
    sessionMetrics: { weightKg: 83, heightCm: 183, measuredMaxHr: 191, estMaxHr: 192.5 },
    maxData: { intensity: 14.5, lactate: 15.3, hr: 191, vo2Lmin: 5.304, vco2Lmin: 6.210, veLmin: 185.4, rq: 1.17 },
    steps: [
      { id: "m1", name: "Min 0–1", intensity: 13.5, inclineOrWkg: 0, hr: 146, fromRow: 1, toRow: 6, vo2Lmin: 1.90, vco2Lmin: 1.35, veLmin: 49, rf: 39, rq: 0.71 },
      { id: "m2", name: "Min 1–2", intensity: 13.5, inclineOrWkg: 0, hr: 162, fromRow: 7, toRow: 12, vo2Lmin: 3.40, vco2Lmin: 2.58, veLmin: 76, rf: 40, rq: 0.76 },
      { id: "m3", name: "Min 2–3", intensity: 13.5, inclineOrWkg: 1, hr: 171, fromRow: 13, toRow: 18, vo2Lmin: 3.77, vco2Lmin: 3.28, veLmin: 94, rf: 42, rq: 0.87 },
      { id: "m4", name: "Min 3–4", intensity: 14.0, inclineOrWkg: 2, hr: 177, fromRow: 19, toRow: 24, vo2Lmin: 4.32, vco2Lmin: 4.02, veLmin: 111, rf: 40, rq: 0.93 },
      { id: "m5", name: "Min 4–5", intensity: 14.0, inclineOrWkg: 3, hr: 182, fromRow: 25, toRow: 30, vo2Lmin: 4.59, vco2Lmin: 4.59, veLmin: 129, rf: 45, rq: 1.00 },
      { id: "m6", name: "Min 5–6", intensity: 14.5, inclineOrWkg: 4, hr: 186, fromRow: 31, toRow: 36, vo2Lmin: 4.98, vco2Lmin: 5.28, veLmin: 149, rf: 49, rq: 1.06 },
      { id: "m7", name: "Min 6–7", intensity: 14.5, inclineOrWkg: 5, hr: 189, fromRow: 37, toRow: 42, vo2Lmin: 5.25, vco2Lmin: 5.83, veLmin: 169, rf: 53, rq: 1.11 },
      { id: "m8", name: "Min 7–8", intensity: 14.5, inclineOrWkg: 6, hr: 191, fromRow: 43, toRow: 48, vo2Lmin: 5.30, vco2Lmin: 6.20, veLmin: 185, rf: 57, rq: 1.17 }
    ]
  };

  const res = analyzeTest(rampTest, profile);
  assert.equal(res.isPureMaxTest, true);
  assert.equal(res.maxRampAnalysis.driver, "combined");
  assert.equal(res.maxRampAnalysis.plateauStatus, "plateau");
  assert.equal(res.taylorCriteria.overallState, "green");

  const fat = analyzeFatigueAndRecovery(rampTest, res, null, profile);
  assert.equal(fat.hasWarnings, false);
});

test("Nested tags understøtter / som standard samt :, :: og > og matcher over- og undergrupper", () => {
  assert.deepEqual(splitTagHierarchy("VIES Atletik/Atletik 19-20"), ["VIES Atletik", "Atletik 19-20"]);
  assert.equal(normalizeTagPath("VIH Løbepakken: Løbepakken E25"), "VIH Løbepakken/Løbepakken E25");
  assert.equal(normalizeTagPath("Test & Træning :: Test & Træning F26"), "Test & Træning/Test & Træning F26");
  assert.equal(normalizeTagPath("VIES Atletik > Atletik 24-25"), "VIES Atletik/Atletik 24-25");

  const athleteTags = ["VIES Atletik/Atletik 19-20", "Test & Træning/Test & Træning F26"];
  assert.equal(tagMatchesFilter(athleteTags, "VIES Atletik"), true);
  assert.equal(tagMatchesFilter(athleteTags, "VIES Atletik/Atletik 19-20"), true);
  assert.equal(tagMatchesFilter(athleteTags, "VIES Atletik > Atletik 19-20"), true);
  assert.equal(tagMatchesFilter(athleteTags, "VIES Atletik/Atletik 24-25"), false);

  const opts = buildHierarchicalTagOptions([
    ["VIES Atletik/Atletik 19-20"],
    ["VIES Atletik/Atletik 24-25"],
    ["Test & Træning/Test & Træning F26"]
  ]);
  const viesOpt = opts.find((o) => o.value === "VIES Atletik");
  assert.ok(viesOpt && viesOpt.count === 2);
});

test("Sæson-årstal med skråstreg (19/20, 24/25, 2025/26) bevares intakte i nested tags", () => {
  assert.deepEqual(splitTagHierarchy("VIES Atletik/Atletik 19/20"), ["VIES Atletik", "Atletik 19/20"]);
  assert.deepEqual(splitTagHierarchy("Atletik 24/25"), ["Atletik 24/25"]);
  assert.deepEqual(splitTagHierarchy("VIH Løbepakken: Løb 2025/2026"), ["VIH Løbepakken", "Løb 2025/2026"]);
  assert.equal(normalizeTagPath("VIES Atletik > Atletik 19/20"), "VIES Atletik/Atletik 19/20");
  assert.equal(tagMatchesFilter(["VIES Atletik/Atletik 19/20"], "VIES Atletik"), true);
});

test("analyzeTest-cache opfanger ændringer i maxPhase.allOutWatt og pakkede SRM-objekter", () => {
  const prof = { name: "Rytter", dob: "2003-04-10", sex: "Mand" };
  const cycComb = {
    id: "t_cache_srm",
    modality: "cycling",
    protocolType: "combined_submax_max",
    templateKey: "cycle_combined",
    isMaxTest: true,
    date: "2026-03-18",
    sessionMetrics: { weightKg: 75, measuredMaxHr: 195 },
    maxData: { vo2Lmin: 4.8, vco2Lmin: 5.3, veLmin: 165, rq: 1.10, hr: 195 },
    maxPhase: { fileMode: "single_file", allOutWatt: 360, steps: [] },
    steps: [
      { id: "s1", name: "Trin 1", intensity: 200, lactate: 1.4, hr: 145, vo2Lmin: 2.8, vco2Lmin: 2.4, rq: 0.86 },
      { id: "s2", name: "Trin 2", intensity: 240, lactate: 2.2, hr: 160, vo2Lmin: 3.3, vco2Lmin: 2.95, rq: 0.89 },
      { id: "s3", name: "Trin 3", intensity: 280, lactate: 4.1, hr: 175, vo2Lmin: 3.8, vco2Lmin: 3.55, rq: 0.93 }
    ]
  };
  const r1 = analyzeTest(cycComb, prof);
  assert.equal(r1.allOut5MinWatt, 360);
  cycComb.maxPhase.allOutWatt = 385;
  const r2 = analyzeTest(cycComb, prof);
  assert.equal(r2.allOut5MinWatt, 385);
});
