import { areTestsSameProtocolKind } from "../storage.js?v=175";
// js/views/overview-report-view.js — Tab 4: Clean Overview & Athlete Feedback Report (Photo / PNG / PDF)
import { analyzeTest, calcTheoreticalMaxHr, speedToPaceMmSs } from "../physiology.js?v=175";
import { svgLactateAndHrChart, svgFatChoAreaChart, svgHrAndVo2Chart, buildTaylorTrafficLightsHtml, svgHighResMaxGasChart, svgCyclingPowerProfileChart } from "../charts-svg.js?v=175";
import { buildZonesTablesHtml } from "./zones-view.js?v=175";
import { buildAnomalyAlertsHtml, bindAnomalyAlertEvents } from "../anomaly-banner.js?v=175";

const KOND_NORMS_MALE = [
  { ageGroup: "5-14", minAge: 5, maxAge: 14, cuts: [38, 43, 51, 56] },
  { ageGroup: "15-19", minAge: 15, maxAge: 19, cuts: [43, 48, 56, 61] },
  { ageGroup: "20-29", minAge: 20, maxAge: 29, cuts: [38, 43, 51, 56] },
  { ageGroup: "30-39", minAge: 30, maxAge: 39, cuts: [34, 39, 47, 51] },
  { ageGroup: "40-49", minAge: 40, maxAge: 49, cuts: [30, 35, 43, 47] },
  { ageGroup: "50-59", minAge: 50, maxAge: 59, cuts: [25, 31, 39, 43] },
  { ageGroup: "60-69", minAge: 60, maxAge: 69, cuts: [21, 26, 35, 39] },
  { ageGroup: "70+", minAge: 70, maxAge: 120, cuts: [19, 24, 32, 37] }
];

const KOND_NORMS_FEMALE = [
  { ageGroup: "5-14", minAge: 5, maxAge: 14, cuts: [34, 39, 47, 51] },
  { ageGroup: "15-19", minAge: 15, maxAge: 19, cuts: [28, 34, 43, 48] },
  { ageGroup: "20-29", minAge: 20, maxAge: 29, cuts: [28, 34, 43, 48] },
  { ageGroup: "30-39", minAge: 30, maxAge: 39, cuts: [27, 33, 41, 47] },
  { ageGroup: "40-49", minAge: 40, maxAge: 49, cuts: [25, 31, 40, 45] },
  { ageGroup: "50-64", minAge: 50, maxAge: 64, cuts: [21, 28, 36, 41] },
  { ageGroup: "65+", minAge: 65, maxAge: 120, cuts: [19, 26, 34, 39] }
];

const KOND_LABELS = ["Meget lavt", "Lavt", "Middel", "Højt", "Meget højt"];

function calcAgeYears(dobStr, refDateStr) {
  if (!dobStr) return null;
  const dob = new Date(dobStr);
  if (isNaN(dob.getTime())) return null;
  const ref = refDateStr ? new Date(refDateStr) : new Date();
  const base = isNaN(ref.getTime()) ? new Date() : ref;
  let age = base.getFullYear() - dob.getFullYear();
  const mDiff = base.getMonth() - dob.getMonth();
  if (mDiff < 0 || (mDiff === 0 && base.getDate() < dob.getDate())) age--;
  return age >= 3 && age <= 110 ? age : null;
}

function getAthleteAgeGroupRow(prof, testDate) {
  const isFemale = String(prof?.sex || "").trim().toLowerCase().startsWith("k");
  const norms = isFemale ? KOND_NORMS_FEMALE : KOND_NORMS_MALE;
  const sexNoun = isFemale ? "kvinde" : "mand";
  const age = calcAgeYears(prof?.dob, testDate);
  const idx = age !== null ? norms.findIndex((r) => age >= r.minAge && age <= r.maxAge) : 2;
  const row = norms[idx >= 0 ? idx : 2];
  return { row, age, sexNoun };
}

function classifyKonditalBand(kond, cuts) {
  const [c1, c2, c3, c4] = cuts;
  let idx = 0;
  if (kond < c1) idx = 0;
  else if (kond <= c2) idx = 1;
  else if (kond <= c3) idx = 2;
  else if (kond <= c4) idx = 3;
  else idx = 4;

  const scaleMin = Math.max(10, c1 - 10);
  const scaleMax = Math.max(scaleMin + 20, c4 + 12);
  const pctPos = Math.max(4, Math.min(96, ((kond - scaleMin) / (scaleMax - scaleMin)) * 100));
  return { idx, label: KOND_LABELS[idx], pctPos };
}

function buildKonditalOwnAgeCompactHtml(kondital, prof, testDate, { basedOnVo2Peak = false, weightKg = null, showHeroVal = false } = {}) {
  const { row, age, sexNoun } = getAthleteAgeGroupRow(prof, testDate);
  const hasKond = typeof kondital === "number" && Number.isFinite(kondital) && kondital > 0;
  const val = hasKond ? +kondital.toFixed(1) : (row.cuts[2] + 2);
  const info = classifyKonditalBand(val, row.cuts);
  const [a, b, c, d] = row.cuts;
  const bandTexts = [`< ${a}`, `${a}–${b}`, `${b + 1}–${c}`, `${c + 1}–${d}`, `> ${d}`];
  const metaParts = [];
  if (typeof weightKg === "number" && Number.isFinite(weightKg) && weightKg > 0) metaParts.push(`Vægt: ${weightKg} kg`);
  if (age !== null) metaParts.push(`${age} år`);

  return `
    <div class="rep-section-bar" style="margin-top:0;">Kondital${basedOnVo2Peak ? " (*)" : ""} · Alder ${esc(row.ageGroup)} år (${esc(sexNoun)})</div>
    <div class="kond-compact-box">
      ${showHeroVal ? `
        <div class="kond-merged-top">
          <div>
            <div class="kond-merged-val">${hasKond ? `${val.toFixed(1)} mL/kg/min` : "–"}</div>
            ${metaParts.length ? `<div class="kond-merged-sub">${esc(metaParts.join(" · "))}</div>` : ""}
          </div>
          <span class="badge ${info.idx >= 3 ? "badge-success" : info.idx === 2 ? "badge-warning" : "badge-neutral"}" style="font-size:11px;padding:3px 9px;">${esc(info.label)}</span>
        </div>
      ` : `
        <div class="flex-between" style="gap:6px;">
          <span class="badge ${info.idx >= 3 ? "badge-success" : info.idx === 2 ? "badge-warning" : "badge-neutral"}">${esc(info.label)}</span>
          <strong class="unit-nowrap" style="font-size:11px;">${hasKond ? `${val.toFixed(1)} mL/kg/min` : "–"}${age !== null ? ` · ${age} år` : ""}</strong>
        </div>
      `}

      <div class="kond-gauge-wrap" aria-hidden="true">
        <div class="kond-gauge-pin" style="left:${info.pctPos.toFixed(1)}%;">
          <span class="kond-gauge-pin-tag">${hasKond ? val.toFixed(1) : "–"}</span>
          <span class="kond-gauge-pin-stem"></span>
        </div>
        <div class="kond-gauge-track">
          <div class="kond-seg-1"></div>
          <div class="kond-seg-2"></div>
          <div class="kond-seg-3"></div>
          <div class="kond-seg-4"></div>
          <div class="kond-seg-5"></div>
        </div>
      </div>

      <div class="kond-band-strip">
        ${KOND_LABELS.map((lbl, i) => `
          <div class="kond-band-cell ${i === info.idx ? "is-hit" : ""}">
            <div>${esc(lbl)}</div>
            <div class="mono">${esc(bandTexts[i])}</div>
          </div>
        `).join("")}
      </div>
      ${basedOnVo2Peak ? `<div class="kond-peak-subnote">Vurderingen er baseret på <strong>VO2peak</strong> fra trappetesten.</div>` : ""}
    </div>`;
}

function shortCriteriaLabel(title) {
  const t = String(title || "").toLowerCase();
  if (t.includes("plateau")) return "VO2 Plateau";
  if (t.includes("r-værdi") || t.includes("rq") || t.includes("rer")) return "Max R-værdi";
  if (t.includes("maxpuls")) return "Maxpuls";
  if (t.includes("hyperventil")) return "Hyperventilering";
  if (t.includes("laktat")) return "Slutlaktat";
  if (t.includes("borg")) return "Borg RPE";
  return title;
}

function buildCompactCriteriaColumnHtml(taylorCriteria) {
  if (!taylorCriteria || !Array.isArray(taylorCriteria.items)) return "";
  const badgeCls =
    taylorCriteria.overallState === "green"
      ? "badge-success"
      : taylorCriteria.overallState === "red"
      ? "badge-error"
      : "badge-warning";

  return `
    <div class="tl-slim-card">
      <div class="rep-section-bar" style="margin-top:0;display:flex;justify-content:space-between;align-items:center;">
        <span>Max-kriterier</span>
        <span class="badge ${badgeCls}">${esc(taylorCriteria.overallLabel)}</span>
      </div>
      <div class="tl-slim-list">
        ${taylorCriteria.items.map((it) => {
          const stCls = it.state === "green" ? "tl-green" : it.state === "yellow" ? "tl-yellow" : it.state === "red" ? "tl-red" : "";
          return `
            <div class="tl-slim-row ${stCls}">
              <span style="display:inline-flex;align-items:center;gap:5px;font-weight:700;color:#0f1d2d;white-space:nowrap;">
                <span class="taylor-bulb" aria-hidden="true"></span>
                ${esc(shortCriteriaLabel(it.title))}
              </span>
              <span class="mono" style="font-size:10px;color:#334155;white-space:nowrap;">${esc(it.valueText)}</span>
            </div>`;
        }).join("")}
      </div>
    </div>`;
}

function buildCompareHeaderBarHtml(mainTitle, refTest) {
  if (!refTest) {
    return `<div class="rep-section-bar" style="margin-top:0;">${esc(mainTitle)}</div>`;
  }
  const refLine = `${refTest.label || "Test"}${refTest.date ? ` (${refTest.date})` : ""}`;
  return `
    <div class="rep-section-bar" style="margin-top:0;">
      <div>${esc(mainTitle)}</div>
      <div style="font-size:10.5px;font-weight:600;opacity:0.88;margin-top:1px;">Sammenlignet med: ${esc(refLine)}</div>
    </div>`;
}

export function buildFeedbackSheetArticleHtml({
  athlete,
  test,
  logoSrc = "",
  logoFallbackUrl = "",
  showLogo = true,
  articleId = "printableFeedbackSheet"
}) {
  const prof = athlete?.profile || {};
  const analysis = analyzeTest(test, prof);
  const isRunning = test.modality === "running";
  const unit = isRunning ? "km/t" : "Watt";
  const steps = analysis.enrichedSteps || [];

  const sortTestsChrono = (a, b) => {
    const da = String(a?.date || "").trim();
    const db = String(b?.date || "").trim();
    if (da && db && da !== db) return da.localeCompare(db);
    if (da && !db) return -1;
    if (!da && db) return 1;
    return (Number(a?.testNumber) || 0) - (Number(b?.testNumber) || 0);
  };

  // Show ALL valid tests of the same modality so the user can freely pick any tests for chart + comparison table
  const otherSameModTests = (athlete?.tests || [])
    .filter((t) => t.id !== test.id && !t.isInvalidTest && t.modality === test.modality)
    .sort(sortTestsChrono);

  const validOtherIds = new Set(otherSameModTests.map((t) => t.id));
  let selectedCompareIds = [];
  if (Array.isArray(test.reportCompareTestIds)) {
    selectedCompareIds = test.reportCompareTestIds.filter((id) => validOtherIds.has(id));
  } else if (test.reportCompareEnabled !== false && otherSameModTests.length > 0) {
    // Smart default before user customizes: prefer prior same-protocol tests (up to 2 most recent) or compareWithTestId
    const sameProto = otherSameModTests.filter((t) => areTestsSameProtocolKind(t, test));
    const pool = sameProto.length > 0 ? sameProto : otherSameModTests;
    const priorPool = test.date ? pool.filter((t) => !t.date || t.date <= test.date) : pool;
    const pickFrom = priorPool.length > 0 ? priorPool : pool;
    if (pickFrom.length > 0) {
      selectedCompareIds = pickFrom.slice(-2).map((t) => t.id);
    }
    if (test.compareWithTestId && validOtherIds.has(test.compareWithTestId) && !selectedCompareIds.includes(test.compareWithTestId)) {
      selectedCompareIds.push(test.compareWithTestId);
    }
  }

  const selectedCompareSet = new Set(selectedCompareIds);
  const selectedCompareTests = otherSameModTests.filter((t) => selectedCompareSet.has(t.id));
  const selectedCompareEntries = selectedCompareTests.map((t) => ({
    test: t,
    analysis: analyzeTest(t, prof)
  }));
  const deltaBasis = test.reportDeltaBasis === "prev" ? "prev" : "first";

  const chartPrevTests = selectedCompareEntries.map(({ test: ct, analysis: ca }) => ({
    label: ct.date || ct.label || "Sml.",
    steps: ca.enrichedSteps,
    lt1: ca.lt1,
    lt2: ca.lt2
  }));

  const lt1PctHr = analysis.lt1?.hr && analysis.maxHr ? `${Math.round((analysis.lt1.hr / analysis.maxHr) * 100)}%` : "–";
  const lt2PctHr = analysis.lt2?.hr && analysis.maxHr ? `${Math.round((analysis.lt2.hr / analysis.maxHr) * 100)}%` : "–";
  const lt1PctVo2 = analysis.lt1?.vo2 && analysis.vo2MaxLmin ? `${Math.round((analysis.lt1.vo2 / analysis.vo2MaxLmin) * 100)}%` : "–";
  const lt2PctVo2 = analysis.lt2?.vo2 && analysis.vo2MaxLmin ? `${Math.round((analysis.lt2.vo2 / analysis.vo2MaxLmin) * 100)}%` : "–";

  const isPureMax = Boolean(analysis.isPureMaxTest);
  const isSubmaxCutoff = !analysis.isMaxTest;
  const subExt = analysis.submaxExtrapolation;

  const stepTableRows = steps.map((s) => {
    const m = s.metrics;
    return `
      <tr>
        <td><strong>${esc(s.name)}</strong>${s.isIncomplete ? ` <span class="incomplete-step-badge">⚠ Ufuldstændig</span>` : ""}</td>
        <td>${Number.isFinite(Number(s.intensity)) ? (isRunning ? Number(s.intensity).toFixed(1) : Math.round(Number(s.intensity))) : "–"}</td>
        ${isPureMax && isRunning ? `<td>${Number(s.inclineOrWkg ?? 0).toFixed(1)}%</td>` : ""}
        ${!isPureMax ? `<td>${Number.isFinite(Number(s.lactate)) ? Number(s.lactate).toFixed(1) : "–"}</td>` : ""}
        <td>${Number.isFinite(Number(s.hr)) ? Math.round(Number(s.hr)) : "–"}</td>
        <td>${typeof m.veLmin === "number" ? Math.round(m.veLmin) : "–"}</td>
        <td>${typeof m.vco2Lmin === "number" ? m.vco2Lmin.toFixed(2) : "–"}</td>
        <td>${typeof m.vo2Lmin === "number" ? m.vo2Lmin.toFixed(2) : "–"}</td>
        <td>${typeof m.rq === "number" ? m.rq.toFixed(2) : "–"}</td>
        ${!(isPureMax && isRunning) ? `<td>${typeof m.economyValue === "number" ? (isRunning ? Math.round(m.economyValue) : m.economyValue.toFixed(1)) : "–"}</td>` : ""}
        <td>${typeof m.kcalMin === "number" ? m.kcalMin.toFixed(1) : "–"}</td>
        <td>${typeof m.fatKcalMin === "number" ? m.fatKcalMin.toFixed(1) : "–"}</td>
        <td>${typeof m.choKcalMin === "number" ? m.choKcalMin.toFixed(1) : "–"}</td>
      </tr>`;
  }).join("");

  const isCombined = Boolean(analysis.isCombinedTest);
  const mx = test.maxData || {};
  const maxRowLabel = isCombined
    ? (isRunning
        ? `Maksimal (Rampe${analysis.maxStepIncline ? ` · ${analysis.maxStepIncline.toFixed(0)}%` : ""})`
        : "5 min All-Out (VO2max)")
    : "Maksimal";
  const maxRowIntDisplay = isCombined && !isRunning
    ? (analysis.allOut5MinWatt ? `${Math.round(analysis.allOut5MinWatt)}` : "–")
    : (analysis.peakIntensity ? (isRunning ? analysis.peakIntensity.toFixed(1) : `${Math.round(analysis.peakIntensity)}`) : "–");
  const maxRowHtml = (mx.vo2Lmin || analysis.vo2MaxLmin) && analysis.isMaxTest
    ? `
      <tr style="background:#eef2f7;font-weight:700;border-top:2px solid #0f1d2d;">
        <td>${esc(maxRowLabel)}</td>
        <td>${maxRowIntDisplay}</td>
        ${isPureMax && isRunning ? `<td>${analysis.maxStepIncline ? analysis.maxStepIncline.toFixed(1) + "%" : "–"}</td>` : ""}
        ${!isPureMax ? `<td>${analysis.peakLactate ? analysis.peakLactate.toFixed(1) : "–"}</td>` : ""}
        <td>${Math.round(analysis.maxHr)}</td>
        <td>${analysis.peakVe ? Math.round(analysis.peakVe) : "–"}</td>
        <td>${mx.vco2Lmin ? mx.vco2Lmin.toFixed(2) : "–"}</td>
        <td>${analysis.vo2MaxLmin ? analysis.vo2MaxLmin.toFixed(2) : "–"}</td>
        <td>${analysis.peakRq ? analysis.peakRq.toFixed(2) : "–"}</td>
        ${!(isPureMax && isRunning) ? `<td>–</td>` : ""}
        <td>–</td>
        <td>–</td>
        <td>–</td>
      </tr>`
    : "";

  const fmtDelta = (curVal, otherVal, dec = 1, suffix = "") => {
    if (typeof curVal !== "number" || typeof otherVal !== "number" || !Number.isFinite(curVal) || !Number.isFinite(otherVal)) return "";
    const diff = curVal - otherVal;
    const sign = diff > 0 ? "+" : "";
    return `<span style="font-size:10px;color:#475569;font-weight:600;white-space:nowrap;">(${sign}${diff.toFixed(dec)}${suffix})</span>`;
  };

  const bestSprintAtt = (() => {
    const valid = (test.peakPowerAttempts || []).filter((a) => a && (Number(a.avgWatt) > 0 || Number(a.maxWatt) > 0));
    if (!valid.length) return null;
    return [...valid].sort((a, b) => (Number(b.avgWatt) || Number(b.maxWatt) || 0) - (Number(a.avgWatt) || Number(a.maxWatt) || 0))[0];
  })();

  const peakPowerSummary = !isRunning && (Boolean(bestSprintAtt) || (isCombined && analysis.allOut5MinWatt))
    ? (() => {
        const wKgCur = analysis.weightKg > 0 ? analysis.weightKg : null;
        const durS = bestSprintAtt?.durationSec || 6;
        const hasDistinctPeak = Boolean(
          bestSprintAtt?.maxWatt &&
          bestSprintAtt?.avgWatt &&
          Math.round(bestSprintAtt.maxWatt) !== Math.round(bestSprintAtt.avgWatt)
        );
        const fmtWkg = (w, kg) => (typeof w === "number" && w > 0 && kg ? (w / kg).toFixed(2) : "–");

        return `
          <div style="margin-top:8px;">
            <div class="rep-section-bar" style="margin-top:0;">${isCombined ? "5 min All-Out &amp; Bedste Sprint" : "Bedste Peak Sprint (uden maske)"}</div>
            <table class="rep-kv-table">
              <thead>
                <tr>
                  <th>Effektprofil</th>
                  <th>Watt</th>
                  <th>W/kg</th>
                  <th>RPM</th>
                </tr>
              </thead>
              <tbody>
                ${isCombined && analysis.allOut5MinWatt ? `
                  <tr style="background:#fffbeb;">
                    <td><strong>5 min All-Out</strong></td>
                    <td class="unit-nowrap"><strong>${Math.round(analysis.allOut5MinWatt)} W</strong></td>
                    <td class="unit-nowrap"><strong>${fmtWkg(analysis.allOut5MinWatt, wKgCur)}</strong></td>
                    <td class="unit-nowrap">${analysis.allOut5MinSummary?.avgCadence ? Math.round(analysis.allOut5MinSummary.avgCadence) : "–"}</td>
                  </tr>` : ""}
                ${bestSprintAtt?.avgWatt ? `
                  <tr>
                    <td><strong>Bedste sprint (${durS}s)</strong></td>
                    <td class="unit-nowrap"><strong>${Math.round(bestSprintAtt.avgWatt)} W</strong></td>
                    <td class="unit-nowrap"><strong>${fmtWkg(bestSprintAtt.avgWatt, wKgCur)}</strong></td>
                    <td class="unit-nowrap">${bestSprintAtt.avgRpm ? Math.round(bestSprintAtt.avgRpm) : (bestSprintAtt.maxRpm ? Math.round(bestSprintAtt.maxRpm) : "–")}</td>
                  </tr>` : ""}
                ${(hasDistinctPeak || (bestSprintAtt?.maxWatt && !bestSprintAtt?.avgWatt)) ? `
                  <tr>
                    <td><strong>Peak (${(bestSprintAtt.srmBurst?.dt || test.srmPeakSummary?.sampleIntervalSec || 0.5) >= 1 ? `${bestSprintAtt.srmBurst?.dt || test.srmPeakSummary?.sampleIntervalSec}s` : "0,5s"})</strong></td>
                    <td class="unit-nowrap"><strong>${Math.round(bestSprintAtt.maxWatt)} W</strong></td>
                    <td class="unit-nowrap">${fmtWkg(bestSprintAtt.maxWatt, wKgCur)}</td>
                    <td class="unit-nowrap">${bestSprintAtt.maxRpm ? Math.round(bestSprintAtt.maxRpm) : "–"}</td>
                  </tr>` : ""}
                ${analysis.powerProfile?.aprWatt ? `
                  <tr>
                    <td>Anaerob reserve</td>
                    <td class="unit-nowrap">+${Math.round(analysis.powerProfile.aprWatt)} W</td>
                    <td class="unit-nowrap">${analysis.powerProfile.aprWkg ? `+${analysis.powerProfile.aprWkg.toFixed(2)}` : "–"}</td>
                    <td>–</td>
                  </tr>` : ""}
              </tbody>
            </table>
          </div>`;
      })()
    : "";
  const hwText = `${test.sessionMetrics?.heightCm ?? "–"} cm<span class="rep-hw-sep">·</span>${test.sessionMetrics?.weightKg ?? "–"} kg`;
  const ageAtTest = calcAgeYears(prof?.dob, test.date);
  const dateAgeText = `${esc(test.date || "–")}${ageAtTest !== null ? `<span class="rep-hw-sep">·</span>${ageAtTest} år` : ""}`;

  let leftResultsHtml = "";
  let rightContentHtml = "";
  let midBottomRowHtml = "";

  if (isPureMax) {
    leftResultsHtml = `
      <div class="rep-section-bar" style="margin-top:0;">Maksimale resultater</div>
      <table class="rep-kv-table">
        <tbody>
          <tr style="background:#f0f7fc;">
            <td><strong>VO2max</strong></td>
            <td class="unit-nowrap"><strong>${analysis.vo2MaxLmin ? `${analysis.vo2MaxLmin.toFixed(2)} L/min` : "–"}</strong></td>
          </tr>
          <tr style="background:#f0fdfa;">
            <td><strong>Kondital</strong></td>
            <td class="unit-nowrap"><strong>${analysis.kondital ? `${analysis.kondital.toFixed(1)} mL/kg/min` : "–"}</strong></td>
          </tr>
          <tr style="background:#fff5f5;">
            <td><strong>Max puls</strong></td>
            <td class="unit-nowrap"><strong>${Math.round(analysis.maxHr)} slag/min</strong></td>
          </tr>
          <tr>
            <td>Max ventilation (VE)</td>
            <td class="unit-nowrap">${analysis.peakVe ? `${Math.round(analysis.peakVe)} L/min` : "–"}</td>
          </tr>
          <tr>
            <td>VE/VO2 ved max</td>
            <td>${analysis.peakVeVo2 ? analysis.peakVeVo2.toFixed(1) : "–"}</td>
          </tr>
          <tr>
            <td class="unit-nowrap">Max R-værdi</td>
            <td>${analysis.peakRq ? analysis.peakRq.toFixed(2) : "–"}</td>
          </tr>
          <tr>
            <td>Slut-laktat</td>
            <td class="unit-nowrap">${analysis.peakLactate ? `${analysis.peakLactate.toFixed(1)} mmol/L` : "–"}</td>
          </tr>
        </tbody>
      </table>
      <div class="rep-section-bar">🚦 Taylors &amp; ACSM VO2max-kriterier</div>
      ${buildTaylorTrafficLightsHtml(analysis.taylorCriteria, { compact: true })}
      ${peakPowerSummary}
    `;

    const theoHr = calcTheoreticalMaxHr(prof.dob, test.date) || analysis.theoMaxHr || 193;
    const hrDiff = Math.round(analysis.maxHr - theoHr);

    rightContentHtml = `
      <div class="rep-hero-kpis">
        <div class="rep-hero-kpi">
          <div class="rep-hero-kpi-lbl">VO2max</div>
          <div class="rep-hero-kpi-val" style="color:#0284c7;">${analysis.vo2MaxLmin ? `${analysis.vo2MaxLmin.toFixed(2)} L/min` : "–"}</div>
          <div class="rep-hero-kpi-sub">Maksimal iltoptagelse</div>
        </div>
        <div class="rep-hero-kpi kpi-kond">
          <div class="rep-hero-kpi-lbl">Kondital</div>
          <div class="rep-hero-kpi-val" style="color:#059669;">${analysis.kondital ? `${analysis.kondital.toFixed(1)} mL/kg/min` : "–"}</div>
          <div class="rep-hero-kpi-sub">Vægt: ${analysis.weightKg ? `${analysis.weightKg} kg` : "–"}</div>
        </div>
        <div class="rep-hero-kpi kpi-hr">
          <div class="rep-hero-kpi-lbl">Maxpuls</div>
          <div class="rep-hero-kpi-val" style="color:#dc2626;">${Math.round(analysis.maxHr)} slag/min</div>
          <div class="rep-hero-kpi-sub">${hrDiff >= 0 ? "+" : ""}${hrDiff} ift. teor. ${Math.round(theoHr)}</div>
        </div>
      </div>

      ${buildKonditalOwnAgeCompactHtml(analysis.kondital, prof, test.date)}

      <div class="chart-card mt-12" style="box-shadow:none;">
        <div class="chart-header">
          <h3 class="chart-title">Detaljeret forløb: VO2, VCO2 &amp; R-værdi${test.innocor?.series?.length ? ` (${test.innocor.series.length} målinger)` : ""}</h3>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:#0f5c8a"></span>VO2 (L/min)</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#0d9488"></span>VCO2 (L/min)</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#d97706"></span>R-værdi (RER)</span>
          </div>
        </div>
        ${svgHighResMaxGasChart(test, analysis.maxRampAnalysis, { width: 580, height: 265 })}
      </div>
    `;
  } else {
    const showMaxBox = analysis.isMaxTest || Boolean(subExt?.isValid);
    const dispVo2Max = analysis.isMaxTest ? analysis.vo2MaxLmin : subExt?.extrapolatedVo2MaxLmin;
    const dispKond = analysis.isMaxTest ? analysis.kondital : subExt?.extrapolatedKondital;
    const dispVvo2 = analysis.estVvo2Max;
    const stepMaxTitle = analysis.isMaxStepTest ? "VO2peak & Max-resultater" : (isSubmaxCutoff ? (subExt?.confidenceLabel ? `Ekstrapoleret kapacitet (${esc(subExt?.confidenceLabel)})` : "Ekstrapoleret kapacitet") : "Maksimale resultater");

    const maxBoxHtml = showMaxBox
      ? `
        <div class="rep-section-bar" style="margin-top:10px;">${esc(stepMaxTitle)}</div>
        <table class="rep-kv-table">
          <tbody>
            <tr style="background:#f0f7fc;">
              <td><strong>${analysis.isMaxStepTest ? "VO2peak (*)" : (isSubmaxCutoff ? "Est. VO2max" : "VO2max")}</strong></td>
              <td class="unit-nowrap"><strong>${dispVo2Max ? `${isSubmaxCutoff ? "~" : ""}${dispVo2Max.toFixed(2)} L/min` : "–"}</strong></td>
            </tr>
            <tr style="background:#f0fdfa;">
              <td><strong>${isSubmaxCutoff ? "Est. Kondital" : (analysis.isMaxStepTest ? "Kondital (*)" : "Kondital")}</strong></td>
              <td class="unit-nowrap"><strong>${dispKond ? `${isSubmaxCutoff ? "~" : ""}${dispKond.toFixed(1)} mL/kg/min` : "–"}</strong></td>
            </tr>
            ${dispVvo2 ? `
            <tr>
              <td>Est. ${isRunning ? "vVO2max" : "wVO2max"}</td>
              <td class="unit-nowrap">
                <strong>${isSubmaxCutoff ? "~" : ""}${isRunning ? dispVvo2.toFixed(1) : Math.round(dispVvo2)} ${unit}</strong>
                ${isRunning ? `<div class="rep-sub-meta">${esc(speedToPaceMmSs(dispVvo2))} /km</div>` : ""}
              </td>
            </tr>` : ""}
            <tr style="background:#fff5f5;">
              <td><strong>${isSubmaxCutoff ? `Anvendt HRmax (${esc(analysis.maxHrSource)})` : "Højeste puls"}</strong></td>
              <td class="unit-nowrap"><strong>${Math.round(analysis.maxHr)} slag/min</strong></td>
            </tr>
            ${!isSubmaxCutoff ? `
            <tr>
              <td>Max O2-puls</td>
              <td class="unit-nowrap">${analysis.maxO2Pulse ? `${analysis.maxO2Pulse.toFixed(1)} mL/slag` : "–"}</td>
            </tr>
            <tr>
              <td>Max ventilation</td>
              <td class="unit-nowrap">${analysis.peakVe ? `${Math.round(analysis.peakVe)} L/min` : "–"}</td>
            </tr>
            <tr>
              <td class="unit-nowrap">Max R-værdi</td>
              <td>${analysis.peakRq ? analysis.peakRq.toFixed(2) : "–"}</td>
            </tr>
            <tr>
              <td>Max laktat</td>
              <td class="unit-nowrap">${analysis.peakLactate ? `${analysis.peakLactate.toFixed(1)} mmol/L` : "–"}</td>
            </tr>` : ""}
          </tbody>
        </table>
        ${analysis.isMaxStepTest ? `
          <div class="vo2peak-step-note">
            <strong>VO2peak:</strong> På en trappetest er dette VO2peak — det kommer tæt på, men bør bekræftes med en dedikeret VO2max-test.
          </div>` : ""}`
      : "";

    const econLbl = isRunning ? "Gns. løbeøkonomi" : "Gns. effektivitet";
    const econValTxt = analysis.meanEconomy
      ? (isRunning ? `${Math.round(analysis.meanEconomy)} ml/kg/km` : `${analysis.meanEconomy.toFixed(1)} % GE`)
      : "–";

    const hasMaxHrForFrac = Boolean(!isSubmaxCutoff && analysis.maxHr > 0);
    const hasMaxVo2ForFrac = Boolean(!isSubmaxCutoff && analysis.vo2MaxLmin > 0);
    const showMapPct = Boolean(!isSubmaxCutoff && !isRunning && isCombined && analysis.allOut5MinWatt > 0);

    const fmtIntWithMap = (intVal) => {
      if (!intVal) return "–";
      const base = isRunning ? intVal.toFixed(1) : String(Math.round(intVal));
      const mapSuffix = showMapPct ? ` <span class="rep-sub-pct">(${Math.round((intVal / analysis.allOut5MinWatt) * 100)}%)</span>` : "";
      let subLine = "";
      if (isRunning) {
        subLine = `<div class="rep-sub-meta">${esc(speedToPaceMmSs(intVal))} /km</div>`;
      } else if (analysis.weightKg > 0) {
        subLine = `<div class="rep-sub-meta">${(intVal / analysis.weightKg).toFixed(2)} W/kg</div>`;
      }
      return `<strong>${base}</strong>${mapSuffix}${subLine}`;
    };
    const fmtHrWithPct = (hrVal) => {
      if (!hrVal) return "–";
      const base = Math.round(hrVal);
      if (hasMaxHrForFrac) {
        const pct = Math.round((hrVal / analysis.maxHr) * 100);
        return `${base} <span class="rep-sub-pct">(${pct}%)</span>`;
      }
      return `${base}`;
    };
    const fmtVo2WithPct = (vo2Val) => {
      if (!vo2Val) return "–";
      const base = vo2Val.toFixed(1);
      if (hasMaxVo2ForFrac) {
        const pct = Math.round((vo2Val / analysis.vo2MaxLmin) * 100);
        return `${base} <span class="rep-sub-pct">(${pct}%)</span>`;
      }
      return `${base}`;
    };

    const showStepMaxExtras = Boolean((analysis.isMaxStepTest || isCombined) && !analysis.stoppedBeforeMax);

    leftResultsHtml = `
      <div class="rep-section-bar" style="margin-top:0;">Submaksimale resultater</div>
      <table class="rep-kv-table">
        <thead>
          <tr>
            <th>Tærskel</th>
            <th>${showMapPct ? `Watt (% 5m)` : `Intensitet (${unit})`}</th>
            <th>${hasMaxHrForFrac ? "Puls (% max)" : "Puls"}</th>
            <th>${hasMaxVo2ForFrac ? "VO2 (% max)" : "VO2 (L)"}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td><strong>LT1</strong></td>
            <td class="unit-nowrap">${fmtIntWithMap(analysis.lt1?.intensity)}</td>
            <td class="unit-nowrap">${fmtHrWithPct(analysis.lt1?.hr)}</td>
            <td class="unit-nowrap">${fmtVo2WithPct(analysis.lt1?.vo2)}</td>
          </tr>
          <tr>
            <td><strong>LT2</strong></td>
            <td class="unit-nowrap">${fmtIntWithMap(analysis.lt2?.intensity)}</td>
            <td class="unit-nowrap"><strong>${fmtHrWithPct(analysis.lt2?.hr)}</strong></td>
            <td class="unit-nowrap"><strong>${fmtVo2WithPct(analysis.lt2?.vo2)}</strong></td>
          </tr>
          <tr>
            <td colspan="2" class="unit-nowrap"><strong>${esc(econLbl)}</strong></td>
            <td colspan="2" class="unit-nowrap" style="text-align:right;"><strong>${esc(econValTxt)}</strong></td>
          </tr>
        </tbody>
      </table>
      ${maxBoxHtml}
    `;

    // Build compact cycling sprint/power items (placed as 3rd column next to Kondital when max-extras row is shown)
    const sprintPowerItems = !isRunning && (Boolean(bestSprintAtt) || (isCombined && analysis.allOut5MinWatt))
      ? (() => {
          const wKgCur = analysis.weightKg > 0 ? analysis.weightKg : null;
          const fmtWkg = (w) => (typeof w === "number" && w > 0 && wKgCur ? `${(w / wKgCur).toFixed(2)} W/kg` : "");
          const durS = bestSprintAtt?.durationSec || 6;
          const hasDistinctPeak = Boolean(
            bestSprintAtt?.maxWatt &&
            bestSprintAtt?.avgWatt &&
            Math.round(bestSprintAtt.maxWatt) !== Math.round(bestSprintAtt.avgWatt)
          );
          const items = [];
          if (isCombined && analysis.allOut5MinWatt) {
            const rpm = analysis.allOut5MinSummary?.avgCadence ? ` · ${Math.round(analysis.allOut5MinSummary.avgCadence)} rpm` : "";
            items.push({ lbl: "5 min All-Out", val: `${Math.round(analysis.allOut5MinWatt)} W`, sub: `${fmtWkg(analysis.allOut5MinWatt)}${rpm}`, accent: "#d97706" });
          }
          if (bestSprintAtt?.avgWatt) {
            const rpm = bestSprintAtt.avgRpm ? ` · ${Math.round(bestSprintAtt.avgRpm)} rpm` : (bestSprintAtt.maxRpm ? ` · ${Math.round(bestSprintAtt.maxRpm)} rpm` : "");
            items.push({ lbl: `Sprint (${durS}s)`, val: `${Math.round(bestSprintAtt.avgWatt)} W`, sub: `${fmtWkg(bestSprintAtt.avgWatt)}${rpm}`, accent: "#7c3aed" });
          }
          if (hasDistinctPeak || (bestSprintAtt?.maxWatt && !bestSprintAtt?.avgWatt)) {
            const dtLbl = (bestSprintAtt.srmBurst?.dt || test.srmPeakSummary?.sampleIntervalSec || 0.5) >= 1
              ? `${bestSprintAtt.srmBurst?.dt || test.srmPeakSummary?.sampleIntervalSec}s`
              : "0,5s";
            const rpm = bestSprintAtt.maxRpm ? ` · ${Math.round(bestSprintAtt.maxRpm)} rpm` : "";
            items.push({ lbl: `Peak (${dtLbl})`, val: `${Math.round(bestSprintAtt.maxWatt)} W`, sub: `${fmtWkg(bestSprintAtt.maxWatt)}${rpm}`, accent: "#dc2626" });
          }
          if (items.length < 3 && analysis.powerProfile?.aprWatt) {
            const aprWkg = analysis.powerProfile.aprWkg ? `+${analysis.powerProfile.aprWkg.toFixed(2)} W/kg` : "";
            items.push({ lbl: "Anaerob reserve", val: `+${Math.round(analysis.powerProfile.aprWatt)} W`, sub: aprWkg, accent: "#059669" });
          }
          return items.slice(0, 3);
        })()
      : [];

    rightContentHtml = `
      <div class="chart-card rep-mid-chart-card" style="box-shadow:none;">
        <div class="chart-header">
          <h3 class="chart-title">Puls og laktat i løbet af testen</h3>
          <div class="chart-legend" style="flex-wrap:wrap;gap:8px;">
            <span class="legend-item"><span class="legend-swatch" style="background:#2563eb"></span>Laktat</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#b91c1c"></span>Puls</span>
            ${chartPrevTests.map((pt, idx) => {
              const rankFromNewest = chartPrevTests.length - 1 - idx;
              const borderStyle = rankFromNewest === 0 ? "solid" : (rankFromNewest === 1 ? "dashed" : "dotted");
              return `<span class="legend-item" style="opacity:0.78;"><span style="display:inline-block;width:14px;border-top:2px ${borderStyle} #3b82f6;vertical-align:middle;margin-right:3px;"></span>${esc(pt.label)}</span>`;
            }).join("")}
          </div>
        </div>
        ${svgLactateAndHrChart(steps, unit, analysis.lt1, analysis.lt2, { width: 680, height: showStepMaxExtras ? 275 : 245, prevTests: chartPrevTests })}
      </div>
    `;

    const sprintColHtml = sprintPowerItems.length > 0
      ? `
        <div class="rep-bottom-sprint-col">
          <div class="rep-section-bar" style="margin-top:0;">${isCombined && analysis.allOut5MinWatt ? "5m &amp; Sprint" : "Peak Sprint"}</div>
          <div class="rep-sprint-stack">
            ${sprintPowerItems.map((it) => `
              <div class="rep-sprint-card" style="border-left-color:${it.accent};">
                <div class="rep-sprint-card-lbl">${esc(it.lbl)}</div>
                <div class="rep-sprint-card-val mono">${esc(it.val)}</div>
                ${it.sub ? `<div class="rep-sprint-card-sub mono">${esc(it.sub)}</div>` : ""}
              </div>`).join("")}
          </div>
        </div>`
      : "";

    midBottomRowHtml = showStepMaxExtras
      ? `
        <div class="rep-mid-bottom-row ${sprintPowerItems.length > 0 ? "has-sprint-col" : ""}">
          <div class="rep-bottom-criteria-col">
            ${analysis.taylorCriteria ? buildCompactCriteriaColumnHtml(analysis.taylorCriteria) : ""}
          </div>
          <div class="kond-panel-equal">
            ${buildKonditalOwnAgeCompactHtml(dispKond, prof, test.date, { basedOnVo2Peak: analysis.isMaxStepTest && !isCombined, weightKg: analysis.weightKg, showHeroVal: true })}
          </div>
          ${sprintColHtml}
        </div>`
      : (sprintPowerItems.length > 0
        ? `
          <div class="rep-power-strip">
            <div class="rep-power-strip-title">
              <span>${isCombined ? "Effektprofil (5m All-Out &amp; Sprint)" : "Bedste Peak Sprint (uden maske)"}</span>
              ${analysis.powerProfile?.riderTypeShort ? `<span class="rep-rider-pill">🚴 ${esc(analysis.powerProfile.riderTypeShort)}</span>` : ""}
            </div>
            <div class="rep-power-strip-grid">
              ${sprintPowerItems.map((it) => `
                <div class="rep-power-strip-item" style="border-left-color:${it.accent};">
                  <div class="rep-power-strip-lbl">${esc(it.lbl)}</div>
                  <div class="rep-power-strip-val mono">${esc(it.val)}</div>
                  ${it.sub ? `<div class="rep-power-strip-sub mono">${esc(it.sub)}</div>` : ""}
                </div>`).join("")}
            </div>
          </div>`
        : "");
  }

  const showCyclingProfileCard = Boolean(
    !isPureMax &&
    !isRunning &&
    (isCombined || (analysis.isMaxStepTest && (analysis.powerProfile?.riderType || analysis.powerProfile?.bestPeakWatt || analysis.powerProfile?.bestAvgSprintWatt)))
  );

  // Variant B: Full-width "Udvikling over tid" comparison table (shown when >= 1 comparison test is selected)
  const progressionTableHtml = selectedCompareEntries.length > 0 ? (() => {
    const allEntries = [
      ...selectedCompareEntries.map((e) => ({ ...e, isCurrent: false })),
      { test, analysis, isCurrent: true }
    ].sort((a, b) => sortTestsChrono(a.test, b.test));

    const getMetrics = (tObj, anObj) => {
      const wKg = Number(tObj.sessionMetrics?.weightKg);
      const weight = Number.isFinite(wKg) && wKg > 0 ? wKg : null;
      const vo2 = anObj.vo2MaxLmin || anObj.submaxExtrapolation?.extrapolatedVo2MaxLmin || null;
      const kond = anObj.kondital || anObj.submaxExtrapolation?.extrapolatedKondital || null;
      const lt1 = anObj.lt1?.intensity || null;
      const lt2 = anObj.lt2?.intensity || null;
      const econ = typeof anObj.meanEconomy === "number" && Number.isFinite(anObj.meanEconomy) ? anObj.meanEconomy : null;
      const maxInt = (!isRunning && anObj.isCombinedTest && anObj.allOut5MinWatt)
        ? anObj.allOut5MinWatt
        : (anObj.peakIntensity || null);

      let sprint6 = null;
      let peakSprint = null;
      if (!isRunning) {
        const validAtts = (tObj.peakPowerAttempts || []).filter((a) => a && (Number(a.avgWatt) > 0 || Number(a.maxWatt) > 0));
        if (validAtts.length) {
          const bestAtt = [...validAtts].sort((a, b) => (Number(b.avgWatt) || Number(b.maxWatt) || 0) - (Number(a.avgWatt) || Number(a.maxWatt) || 0))[0];
          const avgW = Number(bestAtt?.avgWatt);
          const maxW = Number(bestAtt?.maxWatt);
          if (Number.isFinite(avgW) && avgW > 0) sprint6 = avgW;
          if (Number.isFinite(maxW) && maxW > 0) peakSprint = maxW;
        }
        if (peakSprint === null && typeof anObj.peakWatt === "number" && Number.isFinite(anObj.peakWatt) && anObj.peakWatt > 0) {
          peakSprint = anObj.peakWatt;
        }
      }
      return { weight, vo2, kond, lt1, lt2, econ, maxInt, sprint6, peakSprint };
    };

    const entriesWithMetrics = allEntries.map((e) => ({ ...e, m: getMetrics(e.test, e.analysis) }));
    const showSprint6Col = !isRunning && entriesWithMetrics.some((e) => typeof e.m.sprint6 === "number" && e.m.sprint6 > 0);
    const showPeakSprintCol = !isRunning && entriesWithMetrics.some((e) => typeof e.m.peakSprint === "number" && e.m.peakSprint > 0);

    const curEntry = entriesWithMetrics.find((e) => e.isCurrent);
    const curM = curEntry ? curEntry.m : getMetrics(test, analysis);
    const curIdx = entriesWithMetrics.findIndex((e) => e.isCurrent);
    const firstOther = entriesWithMetrics.find((e) => !e.isCurrent) || null;
    const prevOther = curIdx > 0 ? entriesWithMetrics[curIdx - 1] : firstOther;
    const baseEntry = deltaBasis === "prev" && prevOther ? prevOther : (firstOther || prevOther);
    const baseM = baseEntry ? baseEntry.m : null;
    const baseDateLbl = baseEntry?.test?.date || baseEntry?.test?.label || "";

    const fmtVal = (v, dec, suf = "") => (typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(dec)}${suf}` : "–");
    const fmtDeltaCell = (curV, refV, dec, suf = "", { higherIsBetter = true, neutral = false } = {}) => {
      if (typeof curV !== "number" || typeof refV !== "number" || !Number.isFinite(curV) || !Number.isFinite(refV)) return `<span class="rep-delta-neu">–</span>`;
      const d = curV - refV;
      if (Math.abs(d) < Math.pow(10, -dec) * 0.5) return `<span class="rep-delta-neu">0${suf}</span>`;
      const sign = d > 0 ? "+" : "";
      const cls = neutral ? "rep-delta-neu" : ((higherIsBetter ? d > 0 : d < 0) ? "rep-delta-pos" : "rep-delta-neg");
      return `<span class="${cls}">${sign}${d.toFixed(dec)}${suf}</span>`;
    };

    const intDec = isRunning ? 1 : 0;
    const intSuf = isRunning ? " km/t" : " W";
    const econDec = isRunning ? 0 : 1;
    const econSuf = isRunning ? " ml/kg/km" : " %";

    return `
      <div class="rep-prog-section">
        <div class="rep-section-bar" style="margin-top:0;display:flex;justify-content:space-between;align-items:center;">
          <span>Udvikling over tid (${entriesWithMetrics.length} tests)</span>
          <span style="font-size:10.5px;font-weight:600;opacity:0.88;">Δ målt ift. ${deltaBasis === "prev" ? "forrige" : "første"} valgte (${esc(baseDateLbl)})</span>
        </div>
        <div class="table-responsive">
          <table class="rep-prog-table">
            <thead>
              <tr>
                <th>Dato / Test</th>
                <th>Vægt</th>
                <th>VO2max</th>
                <th>Kondital</th>
                <th>LT1</th>
                <th>LT2</th>
                <th>${isRunning ? "Løbeøkonomi" : "Effektivitet"}</th>
                <th>${isRunning ? "Max hast." : "Max / 5m"}</th>
                ${showSprint6Col ? `<th>6s Sprint</th>` : ""}
                ${showPeakSprintCol ? `<th>Peak sprint</th>` : ""}
              </tr>
            </thead>
            <tbody>
              ${entriesWithMetrics.map((e) => {
                const m = e.m;
                const rowTitle = e.test.date ? `${e.test.date}` : (e.test.label || "Test");
                const subLbl = e.test.date && e.test.label ? ` <span style="font-weight:400;color:#64748b;font-size:10.2px;">· ${esc(e.test.label.replace(/\s*\(\d{4}-\d{2}-\d{2}\)\s*$/, ""))}</span>` : "";
                return `
                  <tr class="${e.isCurrent ? "is-current-row" : ""}">
                    <td><span class="mono">${esc(rowTitle)}</span>${subLbl}${e.isCurrent ? `<span class="rep-now-tag">nu</span>` : ""}</td>
                    <td class="mono">${fmtVal(m.weight, 1, " kg")}</td>
                    <td class="mono">${fmtVal(m.vo2, 2, " L")}</td>
                    <td class="mono">${fmtVal(m.kond, 1)}</td>
                    <td class="mono">${fmtVal(m.lt1, intDec, intSuf)}${!isRunning && m.lt1 && m.weight ? ` <span class="rep-sub-pct">(${(m.lt1 / m.weight).toFixed(2)})</span>` : ""}</td>
                    <td class="mono">${fmtVal(m.lt2, intDec, intSuf)}${!isRunning && m.lt2 && m.weight ? ` <span class="rep-sub-pct">(${(m.lt2 / m.weight).toFixed(2)})</span>` : ""}</td>
                    <td class="mono">${fmtVal(m.econ, econDec, econSuf)}</td>
                    <td class="mono">${fmtVal(m.maxInt, intDec, intSuf)}</td>
                    ${showSprint6Col ? `<td class="mono">${fmtVal(m.sprint6, 0, " W")}</td>` : ""}
                    ${showPeakSprintCol ? `<td class="mono">${fmtVal(m.peakSprint, 0, " W")}</td>` : ""}
                  </tr>`;
              }).join("")}
              ${baseM ? `
                <tr class="is-delta-row">
                  <td>Ændring (Δ ift. ${deltaBasis === "prev" ? "forrige" : "første"})</td>
                  <td class="mono">${fmtDeltaCell(curM.weight, baseM.weight, 1, " kg", { neutral: true })}</td>
                  <td class="mono">${fmtDeltaCell(curM.vo2, baseM.vo2, 2, " L")}</td>
                  <td class="mono">${fmtDeltaCell(curM.kond, baseM.kond, 1)}</td>
                  <td class="mono">${fmtDeltaCell(curM.lt1, baseM.lt1, intDec, intSuf)}</td>
                  <td class="mono">${fmtDeltaCell(curM.lt2, baseM.lt2, intDec, intSuf)}</td>
                  <td class="mono">${fmtDeltaCell(curM.econ, baseM.econ, econDec, econSuf, { higherIsBetter: !isRunning })}</td>
                  <td class="mono">${fmtDeltaCell(curM.maxInt, baseM.maxInt, intDec, intSuf)}</td>
                  ${showSprint6Col ? `<td class="mono">${fmtDeltaCell(curM.sprint6, baseM.sprint6, 0, " W")}</td>` : ""}
                  ${showPeakSprintCol ? `<td class="mono">${fmtDeltaCell(curM.peakSprint, baseM.peakSprint, 0, " W")}</td>` : ""}
                </tr>` : ""}
            </tbody>
          </table>
        </div>
      </div>`;
  })() : "";

  const isMainInteractive = articleId === "printableFeedbackSheet";
  const articleAttrId = articleId ? `id="${esc(articleId)}"` : "";
  const headerAttrId = isMainInteractive ? `id="repHeader"` : "";
  const commentBlockAttrId = isMainInteractive ? `id="repCommentBlock"` : "";
  const commentBoxAttrId = isMainInteractive ? `id="repRenderedComment"` : "";
  const logoImgAttrId = isMainInteractive ? `id="repBrandLogoImg"` : "";

  const articleHtml = `
    <article ${articleAttrId} class="report-sheet ${isCombined ? "is-combined-report" : ""}">
      <header ${headerAttrId} class="rep-top ${String(test.coachFeedback || "").trim() ? "" : "no-comment"}" style="${!showLogo || !logoSrc ? "grid-template-columns: 1fr;" : ""}">
        <div>
          <h1 class="rep-main-title">${esc(buildReportMainTitle(test, prof, isRunning))}</h1>
          <div class="rep-meta-pairs">
            <span><strong>Testdato / alder:</strong></span><span class="rep-hw-inline">${dateAgeText}</span>
            <span><strong>Højde / Vægt:</strong></span><span class="rep-hw-inline">${hwText}</span>
            <span><strong>Protokol:</strong></span><span>${analysis.stoppedBeforeMax ? (isCombined ? "Kombineret (Stoppet før max)" : "Submax → Max (Stoppet før max)") : (isCombined ? (isRunning ? "Kombineret (Submax + Max-Rampe)" : "Kombineret (Submax → 5 min All-Out → Peak Power)") : (isPureMax ? "Maksimal Rampetest" : (analysis.isMaxTest ? "Submax → Max" : "Submax trappetest")))}${isRunning && !isPureMax && test.fixedInclinePct ? ` (${test.fixedInclinePct}% submax hældning)` : ""}</span>
          </div>
        </div>
        <div ${commentBlockAttrId} class="${String(test.coachFeedback || "").trim() ? "" : "hidden"}">
          <div class="help-text" style="font-weight:700;margin-bottom:3px;">Kommentar &amp; Fokus:</div>
          <div ${commentBoxAttrId} class="rep-comment-box">${String(test.coachFeedback || "").trim() ? esc(test.coachFeedback).replaceAll("\n", "<br/>") : ""}</div>
        </div>
        ${showLogo && logoSrc ? `
          <div class="rep-logo-box">
            <img ${logoImgAttrId} src="${esc(logoSrc)}" data-fallback="${esc(logoFallbackUrl)}" alt="Logo" class="rep-brand-logo" />
          </div>
        ` : ""}
      </header>

      <!-- Full Step Data Table -->
      <div class="rep-section-bar" style="margin-top:0;">Testdata – ${esc(test.label || "")}</div>
      <div class="table-responsive">
        <table class="data-table" style="border:1px solid #cbd5e1;">
          <thead>
            <tr>
              <th>Trin</th>
              <th>Intensitet<br/>(${unit})</th>
              ${isPureMax && isRunning ? `<th>Hældning<br/>(%)</th>` : ""}
              ${!isPureMax ? `<th>Laktat<br/>(mmol/L)</th>` : ""}
              <th>Puls<br/>(slag/min)</th>
              <th>VE<br/>(L/min)</th>
              <th>VCO2<br/>(L/min)</th>
              <th>VO2<br/>(L/min)</th>
              <th>R-værdi</th>
              ${!(isPureMax && isRunning) ? `<th>${isRunning ? "Løbeøkonomi<br/>ml/kg/km" : "Bruttoeff.<br/>GE %"}</th>` : ""}
              <th>Energi<br/>kcal/min</th>
              <th>Fedt<br/>kcal/min</th>
              <th>CHO<br/>kcal/min</th>
            </tr>
          </thead>
          <tbody>
            ${stepTableRows}
            ${maxRowHtml}
          </tbody>
        </table>
      </div>

      <!-- Middle Grid: Left = Summary boxes | Right = Lactate/HR chart -->
      <div class="rep-mid-grid">
        <div class="rep-mid-left-col">
          ${leftResultsHtml}
        </div>
        <div class="rep-mid-right-col">
          ${rightContentHtml}
        </div>
      </div>
      ${midBottomRowHtml}

      <!-- Bottom Charts ONLY on step/submax tests (hidden on Pure VO2max test!) -->
      ${!isPureMax ? `
        <div class="rep-charts-2col mb-12">
          <div class="chart-card rep-fat-cho-card" style="box-shadow:none;">
            <div class="chart-header">
              <h3 class="chart-title">Distribution fedt og kulhydrat (kcal/min)</h3>
              <div class="chart-legend">
                <span class="legend-item"><span class="legend-swatch" style="background:#2563eb"></span>Fedt</span>
                <span class="legend-item"><span class="legend-swatch" style="background:#dc2626"></span>+ CHO (stablet)</span>
              </div>
            </div>
            ${(() => {
              const choPts = (steps || [])
                .filter((s) => !s.isIncomplete && !s.metrics?.hasGasAnomaly && Number.isFinite(Number(s.intensity)) && typeof s.metrics?.choGMin === "number" && Number.isFinite(s.metrics.choGMin))
                .map((s) => ({ x: Number(s.intensity), y: s.metrics.choGMin }))
                .sort((a, b) => a.x - b.x);

              const interpChoGPerHr = (targetInt) => {
                if (!targetInt || !Number.isFinite(targetInt) || choPts.length < 2) return null;
                const minX = choPts[0].x;
                const maxX = choPts[choPts.length - 1].x;
                const avgStep = (maxX - minX) / Math.max(1, choPts.length - 1);
                if (targetInt < minX - avgStep * 0.6 || targetInt > maxX + avgStep * 0.6) return null;
                let gMin = null;
                if (targetInt <= minX) {
                  const p0 = choPts[0], p1 = choPts[1];
                  const t = p1.x !== p0.x ? (targetInt - p0.x) / (p1.x - p0.x) : 0;
                  gMin = p0.y + t * (p1.y - p0.y);
                } else if (targetInt >= maxX) {
                  const p0 = choPts[choPts.length - 2], p1 = choPts[choPts.length - 1];
                  const t = p1.x !== p0.x ? (targetInt - p0.x) / (p1.x - p0.x) : 0;
                  gMin = p0.y + t * (p1.y - p0.y);
                } else {
                  for (let i = 0; i < choPts.length - 1; i++) {
                    const p0 = choPts[i], p1 = choPts[i + 1];
                    if (targetInt >= p0.x && targetInt <= p1.x) {
                      const t = p1.x !== p0.x ? (targetInt - p0.x) / (p1.x - p0.x) : 0;
                      gMin = p0.y + t * (p1.y - p0.y);
                      break;
                    }
                  }
                }
                if (gMin === null || !Number.isFinite(gMin)) return null;
                return Math.max(0, Math.round(gMin * 60));
              };

              const fuelParts = [];
              const fm = analysis.fatMaxStep;
              if (fm && typeof fm.fatGMin === "number" && fm.fatGMin > 0.01 && Number.isFinite(fm.intensity)) {
                const fmIntTxt = isRunning ? `${fm.intensity.toFixed(1)} km/t` : `${Math.round(fm.intensity)} W`;
                const fmPrefix = fm.alreadyAboveAtStart ? "≤" : "";
                fuelParts.push(`<span><strong>FatMax:</strong> ${fmPrefix}${fmIntTxt} (${fm.fatGMin.toFixed(2)} g/min)</span>`);
              }
              const choLt1 = interpChoGPerHr(analysis.lt1?.intensity);
              if (choLt1 !== null) {
                fuelParts.push(`<span><strong>CHO ved LT1:</strong> ${choLt1} g/t</span>`);
              }
              const choLt2 = interpChoGPerHr(analysis.lt2?.intensity);
              if (choLt2 !== null) {
                fuelParts.push(`<span><strong>CHO ved LT2:</strong> ${choLt2} g/t</span>`);
              }
              const chartH = fuelParts.length > 0
                ? (showCyclingProfileCard ? 215 : 196)
                : (showCyclingProfileCard ? 235 : 215);
              return `
                ${svgFatChoAreaChart(steps, unit, { width: 500, height: chartH })}
                ${fuelParts.length > 0 ? `<div class="rep-fat-cho-summary">${fuelParts.join(`<span class="rep-fuel-sep">·</span>`)}</div>` : ""}
              `;
            })()}
          </div>

          <div class="chart-card rep-right-bottom-card" style="box-shadow:none;">
            ${showCyclingProfileCard ? (() => {
              const pp = analysis.powerProfile;
              const cp = pp?.cogganProfile;
              return `
                <div class="chart-header" style="gap:6px;flex-wrap:wrap;">
                  <div style="display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;">
                    <h3 class="chart-title">Effektprofil (W/kg)</h3>
                    ${cp?.basisLabel ? `<span style="font-size:10px;color:#64748b;font-weight:600;">Coggan: ${esc(cp.basisLabel)}</span>` : ""}
                  </div>
                  ${pp?.riderTypeShort ? `<span class="badge badge-primary" style="font-size:10px;padding:1px 7px;">🚴 ${esc(pp.riderTypeShort)}</span>` : ""}
                </div>
                ${svgCyclingPowerProfileChart(pp, analysis.weightKg, { width: 500, height: 180 })}
                ${pp?.riderType ? `
                  <div class="rep-rider-type-strip">
                    <div style="font-size:10.3px;color:#0f1d2d;line-height:1.32;"><strong>${esc(pp.riderType)}:</strong> ${esc(pp.riderAdvice || "")}</div>
                  </div>` : ""}`;
            })() : `
              <div class="chart-header">
                <h3 class="chart-title">Heart Rate &amp; VO2 uptake during test</h3>
                <div class="chart-legend">
                  <span class="legend-item"><span class="legend-swatch" style="background:#2563eb"></span>VO2</span>
                  <span class="legend-item"><span class="legend-swatch" style="background:#b91c1c"></span>Puls</span>
                  ${chartPrevTests.length ? `<span class="legend-item" style="opacity:0.7;"><span class="legend-swatch" style="background:#64748b"></span>Sml.: ${esc(chartPrevTests.map((p) => p.label).join(", "))}</span>` : ""}
                </div>
              </div>
              ${svgHrAndVo2Chart(steps, unit, analysis.hrReg, analysis.vo2Reg, { width: 500, height: 215, prevTests: chartPrevTests })}
            `}
          </div>
        </div>
      ` : ""}

      <!-- Colorful 5-zone / 7-zone / 3-zone training tables -->
      ${buildZonesTablesHtml(analysis, isRunning, unit)}

      <!-- Variant B: Full-width multi-test progression table at the very bottom -->
      ${progressionTableHtml}
    </article>`;

  return {
    articleHtml,
    prof,
    analysis,
    otherSameModTests,
    validOtherIds,
    selectedCompareTests,
    selectedCompareSet,
    deltaBasis
  };
}

export function renderOverviewReportPage({ athlete, test, logoSrc = "", logoFallbackUrl = "", showLogo = true, onSave }) {
  const container = document.getElementById("overviewContent");
  if (!container) return;
  if (!test) {
    container.innerHTML = `<div class="card"><div class="card-body"><p class="help-text">Ingen aktiv test valgt.</p></div></div>`;
    return;
  }

  const {
    articleHtml,
    prof,
    analysis,
    otherSameModTests,
    validOtherIds,
    selectedCompareTests,
    selectedCompareSet,
    deltaBasis
  } = buildFeedbackSheetArticleHtml({ athlete, test, logoSrc, logoFallbackUrl, showLogo, articleId: "printableFeedbackSheet" });

  container.innerHTML = `
    ${buildAnomalyAlertsHtml(test, analysis)}
    <!-- Toolbar (hidden when printing / saving PDF) -->
    <div class="card mb-12 no-print">
      <div class="card-body flex-between">
        <div>
          <strong>Feedbackark &amp; Tilbagemelding til udøver</strong>
          <div class="help-text">Klar til skærmfoto, PNG-download eller A4 PDF-print.</div>
        </div>
        <div class="btn-group">
          <button type="button" id="repDownloadPngBtn" class="btn btn-secondary btn-sm">Download PNG</button>
          <button type="button" id="repPrintPdfBtn" class="btn btn-primary btn-sm">Gem som PDF / Udskriv</button>
        </div>
      </div>
      ${otherSameModTests.length > 0 ? `
        <div class="rep-compare-picker-bar" role="group" aria-label="Vælg tests til graf og sammenligningstabel">
          <span class="help-text" style="font-weight:700;margin-right:2px;">Sammenlign i graf &amp; oversigt:</span>
          <button type="button" class="rep-cmp-pill is-util ${selectedCompareTests.length === 0 ? "active" : ""}" id="repCmpNoneBtn">Ingen</button>
          ${otherSameModTests.length > 1 ? `<button type="button" class="rep-cmp-pill is-util" id="repCmpAllBtn">${otherSameModTests.length <= 5 ? `Alle (${otherSameModTests.length})` : "Seneste 5"}</button>` : ""}
          ${otherSameModTests.map((st) => {
            const isSel = selectedCompareSet.has(st.id);
            const shortLbl = st.date ? `${st.date}${st.testNumber ? ` (#${st.testNumber})` : ""}` : (st.label || "Test");
            return `<button type="button" class="rep-cmp-pill rep-cmp-test-pill ${isSel ? "active" : ""}" data-cid="${esc(st.id)}" title="${esc(st.label || "Test")}${st.date ? ` (${esc(st.date)})` : ""}">${isSel ? "✓ " : "+ "}${esc(shortLbl)}</button>`;
          }).join("")}
          ${selectedCompareTests.length >= 2 ? `
            <span style="margin-left:auto;display:inline-flex;align-items:center;gap:4px;">
              <span class="help-text" style="font-size:11px;">Δ ift.:</span>
              <button type="button" class="rep-cmp-pill is-util rep-delta-basis-btn ${deltaBasis === "first" ? "active" : ""}" data-basis="first">Første</button>
              <button type="button" class="rep-cmp-pill is-util rep-delta-basis-btn ${deltaBasis === "prev" ? "active" : ""}" data-basis="prev">Forrige</button>
            </span>
          ` : ""}
        </div>
      ` : ""}
      <div style="padding:10px 16px 12px;">
        <label class="help-text"><strong>Trænerkommentar på feedbackarket</strong></label>
        <textarea id="repCoachComment" rows="2" class="text-input mt-4" placeholder="Skriv kommentar og træningsanbefaling til udøveren...">${esc(test.coachFeedback || "")}</textarea>
      </div>
    </div>

    <!-- Printable / Photo-ready Report Sheet -->
    ${articleHtml}
  `;

  const logoImgEl = document.getElementById("repBrandLogoImg");
  if (logoImgEl) {
    logoImgEl.addEventListener("error", () => {
      const fb = logoImgEl.dataset.fallback;
      if (fb && logoImgEl.getAttribute("src") !== fb) {
        logoImgEl.setAttribute("src", fb);
      } else {
        logoImgEl.closest(".rep-logo-box")?.classList.add("hidden");
      }
    });
  }

  bindAnomalyAlertEvents(container, {
    test,
    analysis,
    onSaveAndRerender: () => {
      onSave();
      renderOverviewReportPage({ athlete, test, logoSrc, logoFallbackUrl, showLogo, onSave });
    }
  });

  const applyCompareSelection = (nextIds) => {
    const clean = Array.from(new Set(nextIds)).filter((id) => validOtherIds.has(id));
    test.reportCompareTestIds = clean;
    test.reportCompareEnabled = clean.length > 0;
    test.compareWithTestId = clean.length > 0 ? clean[clean.length - 1] : null;
    onSave();
    renderOverviewReportPage({ athlete, test, logoSrc, logoFallbackUrl, showLogo, onSave });
  };

  document.getElementById("repCmpNoneBtn")?.addEventListener("click", () => {
    applyCompareSelection([]);
  });

  document.getElementById("repCmpAllBtn")?.addEventListener("click", () => {
    const targetIds = otherSameModTests.slice(-5).map((t) => t.id);
    applyCompareSelection(targetIds);
  });

  container.querySelectorAll(".rep-cmp-test-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cid = btn.dataset.cid;
      if (!cid) return;
      const next = new Set(selectedCompareIds);
      if (next.has(cid)) next.delete(cid);
      else next.add(cid);
      applyCompareSelection(Array.from(next));
    });
  });

  container.querySelectorAll(".rep-delta-basis-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const b = btn.dataset.basis === "prev" ? "prev" : "first";
      if (b === deltaBasis) return;
      test.reportDeltaBasis = b;
      onSave();
      renderOverviewReportPage({ athlete, test, logoSrc, logoFallbackUrl, showLogo, onSave });
    });
  });

  document.getElementById("repCoachComment")?.addEventListener("change", (e) => {
    test.coachFeedback = e.target.value;
    onSave();
  });
  document.getElementById("repCoachComment")?.addEventListener("input", (e) => {
    test.coachFeedback = e.target.value;
    onSave({ typing: true });
    const trimmed = String(e.target.value || "").trim();
    const block = document.getElementById("repCommentBlock");
    const box = document.getElementById("repRenderedComment");
    const hdr = document.getElementById("repHeader");
    if (hdr) hdr.classList.toggle("no-comment", !trimmed);
    if (block) block.classList.toggle("hidden", !trimmed);
    if (box) box.innerHTML = trimmed ? esc(e.target.value).replaceAll("\n", "<br/>") : "";
  });

  document.getElementById("repPrintPdfBtn")?.addEventListener("click", () => window.print());

  document.getElementById("repDownloadPngBtn")?.addEventListener("click", async () => {
    const btn = document.getElementById("repDownloadPngBtn");
    const el = document.getElementById("printableFeedbackSheet");
    if (!el) return;

    const origBtnHtml = btn ? btn.innerHTML : "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Genererer PNG...";
    }

    const fileName = `feedback-${(prof.name || "udoever").toLowerCase().replace(/[^a-z0-9æøå]+/gi, "-").replace(/^-|-$/g, "")}-${test.date || "test"}.png`;

    const triggerBlobDownload = (blob) => {
      const a = document.createElement("a");
      const dlUrl = URL.createObjectURL(blob);
      a.href = dlUrl;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(dlUrl), 1800);
      if (btn) {
        btn.disabled = false;
        btn.textContent = "✓ PNG downloadet";
        setTimeout(() => { if (btn) btn.innerHTML = origBtnHtml; }, 2200);
      }
    };

    // Helper: convert any visible <img> (e.g. SVG/PNG logo) to an inline data: URL so canvas is NEVER tainted!
    const inlineImagesAsDataUrls = async (rootNode, sourceNode) => {
      const origImgs = Array.from(sourceNode.querySelectorAll("img"));
      const cloneImgs = Array.from(rootNode.querySelectorAll("img"));
      for (let i = 0; i < origImgs.length; i++) {
        const srcImg = origImgs[i];
        const dstImg = cloneImgs[i];
        if (!dstImg) continue;
        if (!srcImg.src || srcImg.closest(".hidden")) {
          dstImg.remove();
          continue;
        }
        if (srcImg.src.startsWith("data:")) {
          dstImg.setAttribute("src", srcImg.src);
          continue;
        }
        try {
          const resp = await fetch(srcImg.src);
          if (resp.ok) {
            const b = await resp.blob();
            const dataUrl = await new Promise((res, rej) => {
              const r = new FileReader();
              r.onload = () => res(r.result);
              r.onerror = rej;
              r.readAsDataURL(b);
            });
            dstImg.setAttribute("src", String(dataUrl));
            continue;
          }
        } catch {}
        if (srcImg.complete && srcImg.naturalWidth > 0) {
          try {
            const tmpC = document.createElement("canvas");
            tmpC.width = srcImg.naturalWidth * 2;
            tmpC.height = srcImg.naturalHeight * 2;
            const tmpCtx = tmpC.getContext("2d");
            tmpCtx.drawImage(srcImg, 0, 0, tmpC.width, tmpC.height);
            dstImg.setAttribute("src", tmpC.toDataURL("image/png"));
            continue;
          } catch {}
        }
        // If an external image cannot be inlined without tainting canvas, remove only that img in the export clone
        dstImg.remove();
      }
    };

    try {
      // Method 1 (Primary): html2canvas — warns clearly when offline and library is not cached yet
      let h2c = window.html2canvas;
      if (typeof h2c !== "function") {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          if (btn) { btn.disabled = false; btn.innerHTML = origBtnHtml; }
          alert("Download PNG kræver internetforbindelse for at hente billedbiblioteket. Tilslut internet, eller brug 'Gem som PDF / Udskriv', som fungerer offline.");
          return;
        }
        try {
          await new Promise((resolve, reject) => {
            const sc = document.createElement("script");
            sc.src = "https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js";
            sc.onload = resolve;
            sc.onerror = reject;
            document.head.appendChild(sc);
          });
          h2c = window.html2canvas;
        } catch {
          if (btn) { btn.disabled = false; btn.innerHTML = origBtnHtml; }
          alert("Download PNG kræver internetforbindelse (kunne ikke hente billedbiblioteket). Brug 'Gem som PDF / Udskriv' i stedet.");
          return;
        }
      }

      if (typeof h2c === "function") {
        // Pre-give explicit pixel width/height to inline SVGs during capture so html2canvas renders every chart crisply
        const liveSvgs = Array.from(el.querySelectorAll("svg"));
        const svgPrevAttrs = liveSvgs.map((svg) => {
          const r = svg.getBoundingClientRect();
          const prevW = svg.getAttribute("width");
          const prevH = svg.getAttribute("height");
          if (r.width > 0 && r.height > 0) {
            svg.setAttribute("width", String(Math.round(r.width)));
            svg.setAttribute("height", String(Math.round(r.height)));
          }
          return { svg, prevW, prevH };
        });

        let renderedCanvas = null;
        try {
          renderedCanvas = await h2c(el, {
            scale: 2,
            backgroundColor: "#ffffff",
            useCORS: true,
            allowTaint: false,
            logging: false,
            windowWidth: Math.max(1160, document.documentElement.clientWidth || 1160),
            ignoreElements: (node) => node.classList?.contains("no-print")
          });
        } finally {
          for (const { svg, prevW, prevH } of svgPrevAttrs) {
            if (prevW === null) svg.removeAttribute("width"); else svg.setAttribute("width", prevW);
            if (prevH === null) svg.removeAttribute("height"); else svg.setAttribute("height", prevH);
          }
        }

        if (renderedCanvas) {
          const blob = await new Promise((res) => renderedCanvas.toBlob(res, "image/png"));
          if (blob && blob.size > 1000) {
            triggerBlobDownload(blob);
            return;
          }
        }
      }

      // Method 2 (Offline Fallback): XML-safe SVG foreignObject with guaranteed data-URL inlined images & CDATA CSS
      const rect = el.getBoundingClientRect();
      const w = Math.max(820, Math.ceil(rect.width || 1100));
      const h = Math.max(600, Math.ceil(el.scrollHeight || 1380));

      const clone = el.cloneNode(true);
      clone.querySelectorAll(".no-print, .rep-range-interactive").forEach((n) => n.remove());
      await inlineImagesAsDataUrls(clone, el);

      const cssRulesText = Array.from(document.styleSheets)
        .map((ss) => {
          try {
            return Array.from(ss.cssRules || []).map((r) => r.cssText).join("\n");
          } catch {
            return "";
          }
        })
        .join("\n");

      clone.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
      const serializedClone = new XMLSerializer().serializeToString(clone);
      const safeCss = cssRulesText.replace(/<\/style/gi, "<\\/style");

      const svgStr = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
        <style><![CDATA[${safeCss}]]></style>
        <foreignObject x="0" y="0" width="${w}" height="${h}">
          <div xmlns="http://www.w3.org/1999/xhtml" style="width:${w}px;background:#ffffff;color:#0f1d2d;">${serializedClone}</div>
        </foreignObject>
      </svg>`;

      const svgDataUrl = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svgStr);
      const canvas = document.createElement("canvas");
      canvas.width = w * 2;
      canvas.height = h * 2;
      const ctx = canvas.getContext("2d");
      ctx.scale(2, 2);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);

      await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          try {
            ctx.drawImage(img, 0, 0, w, h);
            resolve();
          } catch (e) {
            reject(e);
          }
        };
        img.onerror = reject;
        img.src = svgDataUrl;
      });

      const fallbackBlob = await new Promise((res) => canvas.toBlob(res, "image/png"));
      if (fallbackBlob && fallbackBlob.size > 1000) {
        triggerBlobDownload(fallbackBlob);
      } else {
        throw new Error("Tom PNG-blob");
      }
    } catch (err) {
      console.warn("PNG eksport fejl:", err);
      if (btn) { btn.disabled = false; btn.innerHTML = origBtnHtml; }
      alert("Kunne ikke generere PNG automatisk (" + (err?.message || "browser-begrænsning") + ") — brug 'Gem som PDF / Udskriv'.");
    }
  });
}

function buildReportMainTitle(test, prof, isRunning) {
  const athName = String(prof?.name || "UDØVER").trim();
  const prefix = isRunning ? "LØBETEST" : "CYKELTEST";
  const lbl = String(test?.label || "").trim();
  if (lbl) {
    return `${lbl} – ${athName}`;
  }
  return `${prefix} #${test?.testNumber || 1} – ${athName}`;
}

function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }
