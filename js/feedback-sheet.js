// js/feedback-sheet.js — Udøver-feedbackark med resultater og zoner
import { analyzeTest } from "./physiology.js";

export function renderFeedbackSheet(container, test, athleteProfile = {}, commentOverride = "") {
  if (!test) return;
  const analysis = analyzeTest(test);
  const unit = test.modality === "cycling" ? "Watt" : "km/t";
  const comment = commentOverride !== "" ? commentOverride : (test.coachFeedback || "");
  const name = athleteProfile?.name || "Udøver";
  const weight = test.sessionMetrics?.weightKg ?? athleteProfile?.weightKg ?? "–";

  container.innerHTML = `
    <article id="printableFeedbackSheet" class="feedback-sheet">
      <header class="fb-header">
        <div>
          <h2 class="fb-title">Feedbackark: ${esc(name)}</h2>
          <p class="no-margin" style="color:#475569;font-size:13px;">${esc(test.label || "")} · Dato: ${esc(test.date || "–")}</p>
        </div>
        <div style="text-align:right;font-size:12px;color:#475569;">
          <div><strong>Vægt ved test:</strong> ${weight} kg</div>
          <div><strong>Zonemodel:</strong> ${analysis.zoneMode === "lactate_thresholds" ? "LT1/LT2" : "Maxpuls"}</div>
        </div>
      </header>

      <div class="fb-summary-grid">
        <div class="fb-stat-box"><div class="fb-stat-label">Kondital</div><div class="fb-stat-val">${analysis.kondital !== null ? `${analysis.kondital.toFixed(1)} ml/kg/min` : "–"}</div></div>
        <div class="fb-stat-box"><div class="fb-stat-label">VO2max</div><div class="fb-stat-val">${analysis.vo2MaxLmin !== null ? `${analysis.vo2MaxLmin.toFixed(2)} L/min` : "–"}</div></div>
        <div class="fb-stat-box"><div class="fb-stat-label">Maxpuls</div><div class="fb-stat-val">${Math.round(analysis.maxHr)} bpm</div></div>
        <div class="fb-stat-box"><div class="fb-stat-label">Maks. laktat / Peak W</div><div class="fb-stat-val" style="font-size:15px">${analysis.peakLactate !== null ? `${analysis.peakLactate.toFixed(1)} mM` : "–"}${analysis.peakWatt ? ` · ${analysis.peakWatt} W` : ""}</div></div>
      </div>

      <h3 class="fb-section-title">Træningszoner</h3>
      <table class="data-table">
        <thead><tr><th>Zone</th><th>Beskrivelse</th><th>Puls</th><th>Intensitet</th></tr></thead>
        <tbody>${analysis.zones.map((z) => `<tr><td><strong>${z.zone}</strong></td><td>${esc(z.name)}</td><td><strong>${z.hrRange}</strong></td><td>${z.intensityRange || "–"}</td></tr>`).join("")}</tbody>
      </table>

      <h3 class="fb-section-title">Trinresultater (${unit})</h3>
      <table class="data-table">
        <thead><tr><th>Trin</th><th>Tid</th><th>Intensitet</th><th>Laktat</th><th>Puls</th><th>VO2 (L/min)</th><th>ml/kg/min</th></tr></thead>
        <tbody>${(analysis.enrichedSteps || []).map((s) => `
          <tr>
            <td>${esc(s.name || "")}</td>
            <td>${esc(s.endTime || s.startTime || "–")}</td>
            <td><strong>${s.intensity ?? "–"}</strong> ${s.intensity !== null && s.intensity !== undefined ? unit : ""}</td>
            <td>${s.lactate ?? "–"}</td>
            <td>${s.hr ?? "–"}</td>
            <td>${typeof s.metrics.vo2Lmin === "number" ? s.metrics.vo2Lmin.toFixed(2) : "–"}</td>
            <td>${typeof s.metrics.vo2MlKgMin === "number" ? s.metrics.vo2MlKgMin.toFixed(1) : "–"}</td>
          </tr>`).join("")}</tbody>
      </table>

      <div class="fb-coach-box">
        <strong>Trænerkommentar:</strong><br/>
        ${comment ? esc(comment).replaceAll("\n", "<br/>") : "<em>Ingen kommentar tilføjet.</em>"}
      </div>

      <footer class="fb-footer">
        <span>VO2 &amp; Laktat Test-Lab</span>
        <span>${new Date().toLocaleDateString("da-DK")}</span>
      </footer>
    </article>`;
}

function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"); }
