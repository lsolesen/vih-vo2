import test from "node:test";
import assert from "node:assert/strict";
import { getSeedState } from "../js/storage.js";
import { analyzeTest, speedToPaceMmSs, toFiniteNum, calcTheoreticalMaxHr } from "../js/physiology.js";
import { parseInnocorCsv, autoDetectStepIntervals } from "../js/innocor-parser.js";
import { parseSrmText, packCompactSrmRaw, unpackSrmRawRows } from "../js/srm-parser.js";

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
  // Zone 2 ligger inden for målt puls (~132-164 bpm) -> interpoleret, mens Zone 5 over målt puls er null ved teoretisk HRmax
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
