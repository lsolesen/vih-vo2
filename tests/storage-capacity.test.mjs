import test from "node:test";
import assert from "node:assert/strict";
import { getSeedState, evaluateStorageHealth } from "../js/storage.js";
import { inspectCloudPayloadSizes, FIRESTORE_MAX_DOC_BYTES } from "../js/cloud-sync.js";

test("Lager-kapacitetstjek flagger advarsel ved >= 75% og kritisk ved >= 90%", () => {
  const ok = evaluateStorageHealth({
    usageBytes: 50 * 1024 * 1024,
    quotaBytes: 1024 * 1024 * 1024,
    localStorageBytes: 200 * 1024
  });
  assert.equal(ok.level, "ok");
  assert.equal(ok.warnings.length, 0);

  const warn = evaluateStorageHealth({
    usageBytes: 800 * 1024 * 1024,
    quotaBytes: 1000 * 1024 * 1024
  });
  assert.equal(warn.level, "warning");
  assert.ok(warn.warnings.length >= 1);

  const crit = evaluateStorageHealth({
    localStorageBytes: Math.round(4.7 * 1024 * 1024),
    localStorageQuotaBytes: 5 * 1024 * 1024
  });
  assert.equal(crit.level, "critical");
});

test("Cloud 1 MB-dokumenttjek måler størrelse uden at mutere data og advarer nær 1 MiB", () => {
  const state = getSeedState();
  const frozenBefore = JSON.stringify(state);

  const cleanCheck = inspectCloudPayloadSizes(state);
  assert.equal(cleanCheck.level, "ok");
  assert.equal(JSON.stringify(state), frozenBefore, "inspectCloudPayloadSizes må aldrig ændre på state");

  const bigSeries = Array.from({ length: 450 }, (_, i) => ({
    seqRow: i + 1,
    sec: (i + 1) * 10,
    mmss: "01:00",
    vo2Lmin: 3.456,
    vco2Lmin: 3.214,
    veLmin: 88.4,
    rq: 0.93,
    hr: 168,
    rf: 34.2
  }));
  const heavyTests = Array.from({ length: 32 }, (_, idx) => ({
    ...state.athletes[0].tests[0],
    id: `heavy_t_${idx}`,
    notes: "X".repeat(4000),
    innocor: { fileName: "big.csv", seriesLength: bigSeries.length, series: bigSeries }
  }));

  const heavyState = {
    ...state,
    athletes: [{ id: "ath_heavy", profile: { name: "Stor Historik Atlet" }, tests: heavyTests }]
  };
  const heavyBefore = JSON.stringify(heavyState);
  const heavyCheck = inspectCloudPayloadSizes(heavyState);

  assert.equal(JSON.stringify(heavyState), heavyBefore, "Tunge data må heller aldrig muteres under måling");
  assert.ok(heavyCheck.largestAthlete.bytes > FIRESTORE_MAX_DOC_BYTES * 0.75);
  assert.ok(heavyCheck.level === "warning" || heavyCheck.level === "critical");
  assert.ok(heavyCheck.warnings.some((w) => w.includes("Stor Historik Atlet")));
});
