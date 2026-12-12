import { areTestsSameProtocolKind } from "../storage.js?v=142";
// js/views/overview-report-view.js — Tab 4: Clean Overview & Athlete Feedback Report (Photo / PNG / PDF)
import { analyzeTest, calcTheoreticalMaxHr } from "../physiology.js?v=142";
import { svgLactateAndHrChart, svgFatChoAreaChart, svgHrAndVo2Chart, buildTaylorTrafficLightsHtml, svgHighResMaxGasChart, svgCyclingPowerProfileChart } from "../charts-svg.js?v=142";
import { buildZonesTablesHtml } from "./zones-view.js?v=142";
import { buildAnomalyAlertsHtml, bindAnomalyAlertEvents } from "../anomaly-banner.js?v=142";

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

function buildKonditalOwnAgeCompactHtml(kondital, prof, testDate, { basedOnVo2Peak = false } = {}) {
  const { row, age, sexNoun } = getAthleteAgeGroupRow(prof, testDate);
  const hasKond = typeof kondital === "number" && Number.isFinite(kondital) && kondital > 0;
  const val = hasKond ? +kondital.toFixed(1) : (row.cuts[2] + 2);
  const info = classifyKonditalBand(val, row.cuts);
  const [a, b, c, d] = row.cuts;
  const bandTexts = [`< ${a}`, `${a}–${b}`, `${b + 1}–${c}`, `${c + 1}–${d}`, `> ${d}`];

  return `
    <div class="rep-section-bar" style="margin-top:0;">Kondital · Alder ${esc(row.ageGroup)} år (${esc(sexNoun)})</div>
    <div class="kond-compact-box">
      <div class="flex-between" style="gap:6px;">
        <span class="badge ${info.idx >= 3 ? "badge-success" : info.idx === 2 ? "badge-warning" : "badge-neutral"}">${esc(info.label)}</span>
        <strong class="unit-nowrap" style="font-size:11px;">${hasKond ? `${val.toFixed(1)} mL/kg/min` : "–"}${age !== null ? ` · ${age} år` : ""}</strong>
      </div>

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

export function renderOverviewReportPage({ athlete, test, logoSrc = "", logoFallbackUrl = "", showLogo = true, onSave }) {
  const container = document.getElementById("overviewContent");
  if (!container) return;
  if (!test) {
    container.innerHTML = `<div class="card"><div class="card-body"><p class="help-text">Ingen aktiv test valgt.</p></div></div>`;
    return;
  }

  const prof = athlete?.profile || {};
  const analysis = analyzeTest(test, prof);
  const isRunning = test.modality === "running";
  const unit = isRunning ? "km/t" : "Watt";
  const steps = analysis.enrichedSteps || [];

  const otherSameModTests = (athlete?.tests || []).filter((t) => t.id !== test.id && !t.isInvalidTest && areTestsSameProtocolKind(t, test));
  const compareEnabled = Boolean(test.reportCompareEnabled) && otherSameModTests.length > 0;

  const defaultRef = otherSameModTests[otherSameModTests.length - 1] || null;
  const refTest = compareEnabled
    ? (otherSameModTests.find((t) => t.id === test.compareWithTestId) || defaultRef)
    : null;
  const refAn = refTest ? analyzeTest(refTest, prof) : null;

  const chartPrevTests = refTest && refAn
    ? [{ label: refTest.date || refTest.label || "Sml.", steps: refAn.enrichedSteps, lt1: refAn.lt1, lt2: refAn.lt2 }]
    : [];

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
        <td>${Number.isFinite(Number(s.intensity)) ? Number(s.intensity).toFixed(1) : "–"}</td>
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

  const refBestSprintAtt = (() => {
    if (!refTest) return null;
    const valid = (refTest.peakPowerAttempts || []).filter((a) => a && (Number(a.avgWatt) > 0 || Number(a.maxWatt) > 0));
    if (!valid.length) return null;
    return [...valid].sort((a, b) => (Number(b.avgWatt) || Number(b.maxWatt) || 0) - (Number(a.avgWatt) || Number(a.maxWatt) || 0))[0];
  })();

  const hasRefPowerCols = Boolean(refAn && (refAn.allOut5MinWatt || refBestSprintAtt));
  const peakPowerSummary = !isRunning && (Boolean(bestSprintAtt) || (isCombined && analysis.allOut5MinWatt))
    ? (() => {
        const wKgCur = analysis.weightKg > 0 ? analysis.weightKg : null;
        const wKgRef = refAn?.weightKg > 0 ? refAn.weightKg : null;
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
                  ${hasRefPowerCols ? `<th class="unit-nowrap">${esc(refTest?.date || refTest?.label || "Sml.")}</th>` : ""}
                </tr>
              </thead>
              <tbody>
                ${isCombined && analysis.allOut5MinWatt ? `
                  <tr style="background:#fffbeb;">
                    <td><strong>5 min All-Out</strong></td>
                    <td class="unit-nowrap"><strong>${Math.round(analysis.allOut5MinWatt)} W</strong></td>
                    <td class="unit-nowrap"><strong>${fmtWkg(analysis.allOut5MinWatt, wKgCur)}</strong></td>
                    <td class="unit-nowrap">${analysis.allOut5MinSummary?.avgCadence ? Math.round(analysis.allOut5MinSummary.avgCadence) : "–"}</td>
                    ${hasRefPowerCols ? `<td class="unit-nowrap" style="font-size:10px;color:#475569;">${refAn?.allOut5MinWatt ? `${Math.round(refAn.allOut5MinWatt)} W (${fmtWkg(refAn.allOut5MinWatt, wKgRef)})` : "–"}</td>` : ""}
                  </tr>` : ""}
                ${bestSprintAtt?.avgWatt ? `
                  <tr>
                    <td><strong>Bedste sprint (${durS}s)</strong></td>
                    <td class="unit-nowrap"><strong>${Math.round(bestSprintAtt.avgWatt)} W</strong></td>
                    <td class="unit-nowrap"><strong>${fmtWkg(bestSprintAtt.avgWatt, wKgCur)}</strong></td>
                    <td class="unit-nowrap">${bestSprintAtt.avgRpm ? Math.round(bestSprintAtt.avgRpm) : (bestSprintAtt.maxRpm ? Math.round(bestSprintAtt.maxRpm) : "–")}</td>
                    ${hasRefPowerCols ? `<td class="unit-nowrap" style="font-size:10px;color:#475569;">${refBestSprintAtt?.avgWatt ? `${Math.round(refBestSprintAtt.avgWatt)} W (${fmtWkg(refBestSprintAtt.avgWatt, wKgRef)})` : "–"}</td>` : ""}
                  </tr>` : ""}
                ${(hasDistinctPeak || (bestSprintAtt?.maxWatt && !bestSprintAtt?.avgWatt)) ? `
                  <tr>
                    <td><strong>Peak (${(bestSprintAtt.srmBurst?.dt || test.srmPeakSummary?.sampleIntervalSec || 0.5) >= 1 ? `${bestSprintAtt.srmBurst?.dt || test.srmPeakSummary?.sampleIntervalSec}s` : "0,5s"})</strong></td>
                    <td class="unit-nowrap"><strong>${Math.round(bestSprintAtt.maxWatt)} W</strong></td>
                    <td class="unit-nowrap">${fmtWkg(bestSprintAtt.maxWatt, wKgCur)}</td>
                    <td class="unit-nowrap">${bestSprintAtt.maxRpm ? Math.round(bestSprintAtt.maxRpm) : "–"}</td>
                    ${hasRefPowerCols ? `<td class="unit-nowrap" style="font-size:10px;color:#475569;">${refBestSprintAtt?.maxWatt ? `${Math.round(refBestSprintAtt.maxWatt)} W` : "–"}</td>` : ""}
                  </tr>` : ""}
                ${analysis.powerProfile?.aprWatt ? `
                  <tr>
                    <td>Anaerob reserve</td>
                    <td class="unit-nowrap">+${Math.round(analysis.powerProfile.aprWatt)} W</td>
                    <td class="unit-nowrap">${analysis.powerProfile.aprWkg ? `+${analysis.powerProfile.aprWkg.toFixed(2)}` : "–"}</td>
                    <td>–</td>
                    ${hasRefPowerCols ? `<td class="unit-nowrap" style="font-size:10px;color:#475569;">${refAn?.powerProfile?.aprWatt ? `+${Math.round(refAn.powerProfile.aprWatt)} W` : "–"}</td>` : ""}
                  </tr>` : ""}
              </tbody>
            </table>
          </div>`;
      })()
    : "";


  const colDateLbl = refTest?.date || refTest?.label || "Sml.";
  const hwText = `${test.sessionMetrics?.heightCm ?? "–"} cm<span class="rep-hw-sep">·</span>${test.sessionMetrics?.weightKg ?? "–"} kg`;

  let leftResultsHtml = "";
  let rightContentHtml = "";

  if (isPureMax) {
    leftResultsHtml = `
      ${buildCompareHeaderBarHtml("Maksimale resultater", refTest)}
      <table class="rep-kv-table">
        ${refAn ? `<thead><tr><th>Parameter</th><th>Denne test</th><th class="unit-nowrap">${esc(colDateLbl)} (Δ)</th></tr></thead>` : ""}
        <tbody>
          <tr style="background:#f0f7fc;">
            <td><strong>VO2max</strong></td>
            <td class="unit-nowrap"><strong>${analysis.vo2MaxLmin ? `${analysis.vo2MaxLmin.toFixed(2)} L/min` : "–"}</strong></td>
            ${refAn ? `<td class="unit-nowrap">${refAn.vo2MaxLmin ? `${refAn.vo2MaxLmin.toFixed(2)}` : "–"} ${fmtDelta(analysis.vo2MaxLmin, refAn.vo2MaxLmin, 2)}</td>` : ""}
          </tr>
          <tr style="background:#f0fdfa;">
            <td><strong>Kondital</strong></td>
            <td class="unit-nowrap"><strong>${analysis.kondital ? `${analysis.kondital.toFixed(1)} mL/kg/min` : "–"}</strong></td>
            ${refAn ? `<td class="unit-nowrap">${refAn.kondital ? `${refAn.kondital.toFixed(1)}` : "–"} ${fmtDelta(analysis.kondital, refAn.kondital, 1)}</td>` : ""}
          </tr>
          <tr style="background:#fff5f5;">
            <td><strong>Max puls</strong></td>
            <td class="unit-nowrap"><strong>${Math.round(analysis.maxHr)} slag/min</strong></td>
            ${refAn ? `<td class="unit-nowrap">${Math.round(refAn.maxHr)} bpm</td>` : ""}
          </tr>
          <tr>
            <td>Max ventilation (VE)</td>
            <td class="unit-nowrap">${analysis.peakVe ? `${Math.round(analysis.peakVe)} L/min` : "–"}</td>
            ${refAn ? `<td class="unit-nowrap">${refAn.peakVe ? `${Math.round(refAn.peakVe)} L/min` : "–"}</td>` : ""}
          </tr>
          <tr>
            <td>VE/VO2 ved max</td>
            <td>${analysis.peakVeVo2 ? analysis.peakVeVo2.toFixed(1) : "–"}</td>
            ${refAn ? `<td class="unit-nowrap">${refAn.peakVeVo2 ? refAn.peakVeVo2.toFixed(1) : "–"}</td>` : ""}
          </tr>
          <tr>
            <td class="unit-nowrap">Max R-værdi</td>
            <td>${analysis.peakRq ? analysis.peakRq.toFixed(2) : "–"}</td>
            ${refAn ? `<td class="unit-nowrap">${refAn.peakRq ? refAn.peakRq.toFixed(2) : "–"}</td>` : ""}
          </tr>
          <tr>
            <td>Slut-laktat</td>
            <td class="unit-nowrap">${analysis.peakLactate ? `${analysis.peakLactate.toFixed(1)} mmol/L` : "–"}</td>
            ${refAn ? `<td class="unit-nowrap">${refAn.peakLactate ? `${refAn.peakLactate.toFixed(1)} mM` : "–"}</td>` : ""}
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
        ${buildCompareHeaderBarHtml(stepMaxTitle, !isSubmaxCutoff ? refTest : null)}
        <table class="rep-kv-table">
          ${refAn && !isSubmaxCutoff ? `<thead><tr><th>Parameter</th><th>Denne test</th><th class="unit-nowrap">${esc(colDateLbl)} (Δ)</th></tr></thead>` : ""}
          <tbody>
            <tr style="background:#f0f7fc;">
              <td><strong>${analysis.isMaxStepTest ? "VO2peak (*)" : (isSubmaxCutoff ? "Est. VO2max" : "VO2max")}</strong></td>
              <td class="unit-nowrap"><strong>${dispVo2Max ? `${isSubmaxCutoff ? "~" : ""}${dispVo2Max.toFixed(2)} L/min` : "–"}</strong></td>
              ${refAn && !isSubmaxCutoff ? `<td class="unit-nowrap">${refAn.vo2MaxLmin ? `${refAn.vo2MaxLmin.toFixed(2)}` : "–"} ${fmtDelta(dispVo2Max, refAn.vo2MaxLmin, 2)}</td>` : ""}
            </tr>
            <tr style="background:#f0fdfa;">
              <td><strong>${isSubmaxCutoff ? "Est. Kondital" : (analysis.isMaxStepTest ? "Kondital (*)" : "Kondital")}</strong></td>
              <td class="unit-nowrap"><strong>${dispKond ? `${isSubmaxCutoff ? "~" : ""}${dispKond.toFixed(1)} mL/kg/min` : "–"}</strong></td>
              ${refAn && !isSubmaxCutoff ? `<td class="unit-nowrap">${refAn.kondital ? `${refAn.kondital.toFixed(1)}` : "–"} ${fmtDelta(dispKond, refAn.kondital, 1)}</td>` : ""}
            </tr>
            ${dispVvo2 ? `
            <tr>
              <td>Est. ${isRunning ? "vVO2max" : "wVO2max"}</td>
              <td class="unit-nowrap"><strong>${isSubmaxCutoff ? "~" : ""}${dispVvo2.toFixed(1)} ${unit}</strong></td>
              ${refAn && !isSubmaxCutoff ? `<td class="unit-nowrap">${refAn.estVvo2Max ? `${refAn.estVvo2Max.toFixed(1)}` : "–"} ${fmtDelta(dispVvo2, refAn.estVvo2Max, 1)}</td>` : ""}
            </tr>` : ""}
            <tr style="background:#fff5f5;">
              <td><strong>${isSubmaxCutoff ? `Anvendt HRmax (${esc(analysis.maxHrSource)})` : "Højeste puls"}</strong></td>
              <td class="unit-nowrap"><strong>${Math.round(analysis.maxHr)} slag/min</strong></td>
              ${refAn && !isSubmaxCutoff ? `<td>${Math.round(refAn.maxHr)} bpm</td>` : ""}
            </tr>
            ${!isSubmaxCutoff ? `
            <tr>
              <td>Max ventilation</td>
              <td class="unit-nowrap">${analysis.peakVe ? `${Math.round(analysis.peakVe)} L/min` : "–"}</td>
              ${refAn ? `<td class="unit-nowrap">${refAn.peakVe ? `${Math.round(refAn.peakVe)} L/min` : "–"}</td>` : ""}
            </tr>
            <tr>
              <td class="unit-nowrap">Max R-værdi</td>
              <td>${analysis.peakRq ? analysis.peakRq.toFixed(2) : "–"}</td>
              ${refAn ? `<td class="unit-nowrap">${refAn.peakRq ? refAn.peakRq.toFixed(2) : "–"}</td>` : ""}
            </tr>
            <tr>
              <td>Max laktat</td>
              <td class="unit-nowrap">${analysis.peakLactate ? `${analysis.peakLactate.toFixed(1)} mmol/L` : "–"}</td>
              ${refAn ? `<td class="unit-nowrap">${refAn.peakLactate ? `${refAn.peakLactate.toFixed(1)} mM` : "–"}</td>` : ""}
            </tr>` : ""}
          </tbody>
        </table>
        ${analysis.isMaxStepTest ? `
          <div class="vo2peak-step-note">
            <strong>VO2peak:</strong> På en trappetest er dette VO2peak — det kommer tæt på, men bør bekræftes med en dedikeret VO2max-test.
          </div>` : ""}`
      : "";

    const econLbl = isRunning ? "Gennemsnitlig løbeøkonomi" : "Gennemsnitlig effektivitet";
    const econValTxt = analysis.meanEconomy
      ? (isRunning ? `${Math.round(analysis.meanEconomy)} ml/kg/km` : `${analysis.meanEconomy.toFixed(1)} % GE`)
      : "–";
    const refEconTxt = refAn?.meanEconomy
      ? (isRunning ? `${Math.round(refAn.meanEconomy)}` : `${refAn.meanEconomy.toFixed(1)}`)
      : null;

    leftResultsHtml = `
      ${maxBoxHtml}
      ${buildCompareHeaderBarHtml("Submaksimale resultater", refTest)}
      <table class="rep-kv-table">
        <thead>
          <tr>
            <th>Tærskel</th>
            <th>Intensitet (${unit})</th>
            <th>Puls</th>
            <th>VO2 (L)</th>
            ${refAn ? `<th class="unit-nowrap">${esc(colDateLbl)}</th>` : ""}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td><strong>LT1</strong></td>
            <td class="unit-nowrap"><strong>${analysis.lt1?.intensity ? analysis.lt1.intensity.toFixed(isRunning ? 1 : 0) : "–"}</strong></td>
            <td>${analysis.lt1?.hr ? Math.round(analysis.lt1.hr) : "–"}</td>
            <td>${analysis.lt1?.vo2 ? analysis.lt1.vo2.toFixed(1) : "–"}</td>
            ${refAn ? `<td class="unit-nowrap" style="font-size:10.5px;color:#475569;">${refAn.lt1?.intensity ? `${refAn.lt1.intensity.toFixed(isRunning ? 1 : 0)} ${unit}` : "–"}</td>` : ""}
          </tr>
          <tr>
            <td><strong>LT2</strong></td>
            <td class="unit-nowrap"><strong>${analysis.lt2?.intensity ? analysis.lt2.intensity.toFixed(isRunning ? 1 : 0) : "–"}</strong></td>
            <td>${analysis.lt2?.hr ? Math.round(analysis.lt2.hr) : "–"}</td>
            <td>${analysis.lt2?.vo2 ? analysis.lt2.vo2.toFixed(1) : "–"}</td>
            ${refAn ? `<td class="unit-nowrap" style="font-size:10.5px;color:#475569;">${refAn.lt2?.intensity ? `${refAn.lt2.intensity.toFixed(isRunning ? 1 : 0)} ${unit}` : "–"}</td>` : ""}
          </tr>
          ${!isSubmaxCutoff ? `
          <tr>
            <td><strong>Max</strong></td>
            <td class="unit-nowrap">${analysis.peakIntensity ? analysis.peakIntensity.toFixed(isRunning ? 1 : 0) : "–"}</td>
            <td><strong>${Math.round(analysis.maxHr)}</strong></td>
            <td>${analysis.vo2MaxLmin ? analysis.vo2MaxLmin.toFixed(1) : "–"}</td>
            ${refAn ? `<td class="unit-nowrap" style="font-size:10.5px;color:#475569;">${refAn.peakIntensity ? `${refAn.peakIntensity.toFixed(isRunning ? 1 : 0)} ${unit}` : "–"}</td>` : ""}
          </tr>` : ""}
          <tr>
            <td colspan="2" class="unit-nowrap"><strong>${esc(econLbl)}</strong></td>
            <td colspan="2" class="unit-nowrap" style="text-align:right;"><strong>${esc(econValTxt)}</strong></td>
            ${refAn ? `<td class="unit-nowrap" style="font-size:10.5px;color:#475569;">${refEconTxt ? `${esc(refEconTxt)} ${isRunning ? "ml/kg/km" : "% GE"}` : "–"}</td>` : ""}
          </tr>
        </tbody>
      </table>
      ${!isSubmaxCutoff ? (() => {
        const showMapPctCol = Boolean(!isRunning && isCombined && analysis.allOut5MinWatt);
        const lt1PctMap = showMapPctCol && analysis.lt1?.intensity ? `${Math.round((analysis.lt1.intensity / analysis.allOut5MinWatt) * 100)}%` : "–";
        const lt2PctMap = showMapPctCol && analysis.lt2?.intensity ? `${Math.round((analysis.lt2.intensity / analysis.allOut5MinWatt) * 100)}%` : "–";

        const refLt1Hr = refAn?.lt1?.hr && refAn?.maxHr ? `${Math.round((refAn.lt1.hr / refAn.maxHr) * 100)}%` : null;
        const refLt1Vo2 = refAn?.lt1?.vo2 && refAn?.vo2MaxLmin ? `${Math.round((refAn.lt1.vo2 / refAn.vo2MaxLmin) * 100)}%` : null;
        const refLt1Map = showMapPctCol && refAn?.lt1?.intensity && refAn?.allOut5MinWatt ? `${Math.round((refAn.lt1.intensity / refAn.allOut5MinWatt) * 100)}%` : null;

        const refLt2Hr = refAn?.lt2?.hr && refAn?.maxHr ? `${Math.round((refAn.lt2.hr / refAn.maxHr) * 100)}%` : null;
        const refLt2Vo2 = refAn?.lt2?.vo2 && refAn?.vo2MaxLmin ? `${Math.round((refAn.lt2.vo2 / refAn.vo2MaxLmin) * 100)}%` : null;
        const refLt2Map = showMapPctCol && refAn?.lt2?.intensity && refAn?.allOut5MinWatt ? `${Math.round((refAn.lt2.intensity / refAn.allOut5MinWatt) * 100)}%` : null;

        const fmtRefFrac = (rHr, rVo2, rMap) => {
          const parts = [rHr || "–", rVo2 || "–"];
          if (showMapPctCol) parts.push(rMap || "–");
          return parts.every((x) => x === "–") ? "–" : parts.join(" / ");
        };

        return `
          <div style="margin-top:8px;">
            <div class="rep-section-bar" style="margin-top:0;">Fraktionel udnyttelse (% af max)</div>
            <table class="rep-kv-table">
              <thead>
                <tr>
                  <th>Tærskel</th>
                  <th>% Puls</th>
                  <th>% VO2</th>
                  ${showMapPctCol ? `<th>% 5m MAP</th>` : ""}
                  ${refAn ? `<th class="unit-nowrap">${esc(colDateLbl)}</th>` : ""}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><strong>LT1</strong></td>
                  <td>${lt1PctHr}</td>
                  <td>${lt1PctVo2}</td>
                  ${showMapPctCol ? `<td>${lt1PctMap}</td>` : ""}
                  ${refAn ? `<td class="unit-nowrap" style="font-size:10px;color:#475569;">${fmtRefFrac(refLt1Hr, refLt1Vo2, refLt1Map)}</td>` : ""}
                </tr>
                <tr>
                  <td><strong>LT2</strong></td>
                  <td><strong>${lt2PctHr}</strong></td>
                  <td><strong>${lt2PctVo2}</strong></td>
                  ${showMapPctCol ? `<td><strong>${lt2PctMap}</strong></td>` : ""}
                  ${refAn ? `<td class="unit-nowrap" style="font-size:10px;color:#475569;">${fmtRefFrac(refLt2Hr, refLt2Vo2, refLt2Map)}</td>` : ""}
                </tr>
              </tbody>
            </table>
          </div>`;
      })() : ""}
      ${peakPowerSummary}
    `;

    const stepHeroHighlight = ((analysis.isMaxStepTest || isCombined) && !analysis.stoppedBeforeMax)
      ? `
        <div class="rep-hero-kpis" style="grid-template-columns: repeat(2, minmax(0, 1fr));margin-bottom:8px;">
          <div class="rep-hero-kpi kpi-kond">
            <div class="rep-hero-kpi-lbl">${isCombined ? "Kondital (VO2max)" : "Kondital (*)"}</div>
            <div class="rep-hero-kpi-val" style="color:#059669;">${dispKond ? `${dispKond.toFixed(1)} mL/kg/min` : "–"}</div>
            <div class="rep-hero-kpi-sub">Vægt: ${analysis.weightKg ? `${analysis.weightKg} kg` : "–"}</div>
          </div>
          <div class="rep-hero-kpi kpi-hr">
            <div class="rep-hero-kpi-lbl">Højeste puls</div>
            <div class="rep-hero-kpi-val" style="color:#dc2626;">${Math.round(analysis.maxHr)} slag/min</div>
            <div class="rep-hero-kpi-sub">${esc(analysis.maxHrSource)}</div>
          </div>
        </div>`
      : "";

    const stepCriteriaAndNormRow = ((analysis.isMaxStepTest || isCombined) && !analysis.stoppedBeforeMax)
      ? `
        <div class="step-criteria-and-norm-row">
          ${buildCompactCriteriaColumnHtml(analysis.taylorCriteria)}
          <div class="kond-panel-equal">
            ${buildKonditalOwnAgeCompactHtml(dispKond, prof, test.date, { basedOnVo2Peak: analysis.isMaxStepTest && !isCombined })}
          </div>
        </div>`
      : "";

    rightContentHtml = `
      ${stepHeroHighlight}
      <div class="chart-card" style="box-shadow:none;">
        <div class="chart-header">
          <h3 class="chart-title">Puls og laktat i løbet af testen</h3>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:#2563eb"></span>Laktat</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#b91c1c"></span>Puls</span>
            ${refAn ? `<span class="legend-item" style="opacity:0.7;"><span class="legend-swatch" style="background:#3b82f6"></span>Sml.: ${esc(colDateLbl)}</span>` : ""}
          </div>
        </div>
        ${svgLactateAndHrChart(steps, unit, analysis.lt1, analysis.lt2, { width: 580, height: 265, prevTests: chartPrevTests })}
      </div>
      ${stepCriteriaAndNormRow}
    `;
  }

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
          ${otherSameModTests.length > 0 ? `
            <label class="toggle-pill-label" title="Sammenligner kun med tests af samme testtype/protokol">
              <input type="checkbox" id="repToggleCompare" ${compareEnabled ? "checked" : ""} />
              <span>Sammenlign med tilsvarende test${compareEnabled && otherSameModTests.length === 1 && refTest ? `: ${esc(refTest.label)}${refTest.date ? ` (${esc(refTest.date)})` : ""}` : ""}</span>
            </label>
            ${compareEnabled && otherSameModTests.length > 1 ? `
              <select id="repCompareSelect" class="select-input" style="width:auto;padding:4px 8px;font-size:12px;" title="Kun tests med samme testprotokol vises her">
                ${otherSameModTests.map((st) => `<option value="${st.id}" ${(refTest?.id === st.id) ? "selected" : ""}>${esc(st.label)} (${esc(st.date || "")})</option>`).join("")}
              </select>
            ` : ""}
          ` : ""}
          <button type="button" id="repDownloadPngBtn" class="btn btn-secondary btn-sm">Download PNG</button>
          <button type="button" id="repPrintPdfBtn" class="btn btn-primary btn-sm">Gem som PDF / Udskriv</button>
        </div>
      </div>
      <div style="padding:0 16px 12px;">
        <label class="help-text"><strong>Trænerkommentar på feedbackarket</strong></label>
        <textarea id="repCoachComment" rows="2" class="text-input mt-4" placeholder="Skriv kommentar og træningsanbefaling til udøveren...">${esc(test.coachFeedback || "")}</textarea>
      </div>
    </div>

    <!-- Printable / Photo-ready Report Sheet -->
    <article id="printableFeedbackSheet" class="report-sheet ${isCombined ? "is-combined-report" : ""}">
      <header id="repHeader" class="rep-top ${String(test.coachFeedback || "").trim() ? "" : "no-comment"}" style="${!showLogo || !logoSrc ? "grid-template-columns: 1fr;" : ""}">
        <div>
          <h1 class="rep-main-title">${esc(buildReportMainTitle(test, prof, isRunning))}</h1>
          <div class="rep-meta-pairs">
            <span><strong>Dato:</strong></span><span>${esc(test.date || "–")}</span>
            <span><strong>Højde / Vægt:</strong></span><span class="rep-hw-inline">${hwText}</span>
            <span><strong>Protokol:</strong></span><span>${analysis.stoppedBeforeMax ? (isCombined ? "Kombineret (Stoppet før max)" : "Submax → Max (Stoppet før max)") : (isCombined ? (isRunning ? "Kombineret (Submax + Max-Rampe)" : "Kombineret (Submax → 5 min All-Out → Peak Power)") : (isPureMax ? "Maksimal Rampetest" : (analysis.isMaxTest ? "Submax → Max" : "Submax trappetest")))}${isRunning && !isPureMax && test.fixedInclinePct ? ` (${test.fixedInclinePct}% submax hældning)` : ""}</span>
          </div>
        </div>
        <div id="repCommentBlock" class="${String(test.coachFeedback || "").trim() ? "" : "hidden"}">
          <div class="help-text" style="font-weight:700;margin-bottom:3px;">Kommentar &amp; Fokus:</div>
          <div id="repRenderedComment" class="rep-comment-box">${String(test.coachFeedback || "").trim() ? esc(test.coachFeedback).replaceAll("\n", "<br/>") : ""}</div>
        </div>
        ${showLogo && logoSrc ? `
          <div class="rep-logo-box">
            <img id="repBrandLogoImg" src="${esc(logoSrc)}" data-fallback="${esc(logoFallbackUrl)}" alt="Logo" class="rep-brand-logo" />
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

      <!-- Middle Grid: Left = Summary boxes | Right = Protocol & Kondital overview -->
      <div class="rep-mid-grid">
        <div>
          ${leftResultsHtml}
        </div>
        <div>
          ${rightContentHtml}
        </div>
      </div>

      <!-- Bottom Charts ONLY on step/submax tests (hidden on Pure VO2max test!) -->
      ${!isPureMax ? `
        <div class="rep-charts-2col mb-12">
          <div class="chart-card" style="box-shadow:none;">
            <div class="chart-header">
              <h3 class="chart-title">Distribution fedt og kulhydrat (kcal/min)</h3>
              <div class="chart-legend">
                <span class="legend-item"><span class="legend-swatch" style="background:#2563eb"></span>Fedt</span>
                <span class="legend-item"><span class="legend-swatch" style="background:#dc2626"></span>+ CHO (stablet)</span>
              </div>
            </div>
            ${svgFatChoAreaChart(steps, unit, { width: 500, height: 215 })}
          </div>

          <div class="chart-card" style="box-shadow:none;">
            ${isCombined && !isRunning ? (() => {
              const pp = analysis.powerProfile;
              const cp = pp?.cogganProfile;
              const chipItems = [
                cp?.ftp ? `LT2: <strong>${esc(cp.ftp.tierLabel)}</strong>` : "",
                cp?.map5 ? `5m MAP: <strong>${esc(cp.map5.tierLabel)}</strong>` : "",
                cp?.sprint ? `Sprint: <strong>${esc(cp.sprint.tierLabel)}</strong>` : ""
              ].filter(Boolean);
              return `
                <div class="chart-header" style="gap:6px;flex-wrap:wrap;">
                  <h3 class="chart-title">Effektprofil (W/kg): LT1 → LT2 → 5m All-Out → Sprint</h3>
                  ${pp?.riderTypeShort ? `<span class="badge badge-primary" style="font-size:10px;padding:1px 7px;">🚴 ${esc(pp.riderTypeShort)}</span>` : ""}
                </div>
                ${svgCyclingPowerProfileChart(pp, analysis.weightKg, { width: 500, height: 192 })}
                ${(pp?.riderType || chipItems.length) ? `
                  <div class="rep-rider-type-strip">
                    ${pp?.riderType ? `<div style="font-size:10.5px;color:#0f1d2d;line-height:1.35;"><strong>${esc(pp.riderType)}:</strong> ${esc(pp.riderAdvice || "")}</div>` : ""}
                    ${chipItems.length ? `<div style="font-size:10px;color:#475569;margin-top:3px;"><strong>Coggan (${esc(cp.basisLabel)}):</strong> ${chipItems.join(" · ")}</div>` : ""}
                  </div>` : ""}`;
            })() : `
              <div class="chart-header">
                <h3 class="chart-title">Heart Rate &amp; VO2 uptake during test</h3>
                <div class="chart-legend">
                  <span class="legend-item"><span class="legend-swatch" style="background:#2563eb"></span>VO2</span>
                  <span class="legend-item"><span class="legend-swatch" style="background:#b91c1c"></span>Puls</span>
                  ${refAn ? `<span class="legend-item" style="opacity:0.7;"><span class="legend-swatch" style="background:#64748b"></span>Sml.: ${esc(colDateLbl)}</span>` : ""}
                </div>
              </div>
              ${svgHrAndVo2Chart(steps, unit, analysis.hrReg, analysis.vo2Reg, { width: 500, height: 215, prevTests: chartPrevTests })}
            `}
          </div>
        </div>
      ` : ""}

      <!-- Colorful 5-zone and 3-zone training tables -->
      ${buildZonesTablesHtml(analysis, isRunning, unit)}
    </article>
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

  document.getElementById("repToggleCompare")?.addEventListener("change", (e) => {
    test.reportCompareEnabled = e.target.checked;
    onSave();
    renderOverviewReportPage({ athlete, test, logoSrc, logoFallbackUrl, showLogo, onSave });
  });

  document.getElementById("repCompareSelect")?.addEventListener("change", (e) => {
    test.compareWithTestId = e.target.value || null;
    test.reportCompareEnabled = true;
    onSave();
    renderOverviewReportPage({ athlete, test, logoSrc, logoFallbackUrl, showLogo, onSave });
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
      // Method 1 (Primary): html2canvas — renders DOM + inline SVG charts pixel-accurately without SVG foreignObject SecurityError!
      let h2c = window.html2canvas;
      if (typeof h2c !== "function") {
        try {
          await new Promise((resolve, reject) => {
            const sc = document.createElement("script");
            sc.src = "https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js";
            sc.onload = resolve;
            sc.onerror = reject;
            document.head.appendChild(sc);
          });
          h2c = window.html2canvas;
        } catch {}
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
  const numMatch = lbl.match(/#\s*([0-9]+(?:[.,][0-9]+)?)/);
  if (numMatch) {
    return `${prefix} #${numMatch[1]} – ${athName}`;
  }
  if (lbl && !/^test\s*$/i.test(lbl)) {
    return `${lbl.toUpperCase()} – ${athName}`;
  }
  return `${prefix} #${test?.testNumber || 1} – ${athName}`;
}

function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }
