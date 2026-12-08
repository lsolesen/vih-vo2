// js/views/overview-view.js — Overblik for aktiv udøver + trin/målinger + valgfri sammenligning med lignende test
import { analyzeTest } from "../physiology.js";
import { extractStepAveragesFromInnocor } from "../innocor-parser.js";

export function renderOverviewPage({ athlete, test, onSave, onRefreshAll }) {
  const container = document.getElementById("overviewContent");
  if (!container || !test) return;

  const analysis = analyzeTest(test);
  const unit = test.modality === "cycling" ? "Watt" : "km/t";
  const allTests = athlete?.tests || [];

  // Find similar tests (same modality & same protocolType, excluding current test)
  const similarTests = allTests.filter(
    (other) => other.id !== test.id && other.modality === test.modality && other.protocolType === test.protocolType
  );

  const selectedRefTest = test.compareWithTestId
    ? allTests.find((t) => t.id === test.compareWithTestId) || null
    : null;
  const refAnalysis = selectedRefTest ? analyzeTest(selectedRefTest) : null;

  const compareControlHtml = similarTests.length > 0
    ? `
      <div class="compare-ref-box mb-16">
        <div>
          <strong>Sammenlign med lignende test (fremgang)</strong>
          <div class="help-text">Slå en tidligere lignende ${test.modality === "cycling" ? "cykeltest" : "løbetest"} til for at se ændring i laktat, puls og VO2 pr. trin.</div>
        </div>
        <div class="btn-group">
          <select id="similarTestSelect" class="select-input select-compact">
            <option value="">-- Ingen sammenligning slået til --</option>
            ${similarTests.map((st) => `<option value="${st.id}" ${test.compareWithTestId === st.id ? "selected" : ""}>${esc(st.label)} (${st.date || "–"})</option>`).join("")}
          </select>
        </div>
      </div>`
    : "";

  const kpiHtml = `
    <div class="grid-4col mb-16">
      <div class="kpi-card">
        <div class="kpi-label">Kondital</div>
        <div class="kpi-value">${analysis.kondital !== null ? `${analysis.kondital.toFixed(1)}` : "–"} <span style="font-size:12px;font-weight:600">ml/kg/min</span></div>
        <div class="kpi-sub">Vægt: ${test.sessionMetrics?.weightKg ?? "–"} kg · VO2: ${analysis.vo2MaxLmin !== null ? `${analysis.vo2MaxLmin.toFixed(2)} L/min` : "–"}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Maxpuls / Toppuls</div>
        <div class="kpi-value">${Math.round(analysis.maxHr)} <span style="font-size:12px;font-weight:600">bpm</span></div>
        <div class="kpi-sub">${analysis.maxHrSource}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Maks. laktat</div>
        <div class="kpi-value">${analysis.peakLactate !== null ? `${analysis.peakLactate.toFixed(1)}` : "–"} <span style="font-size:12px;font-weight:600">mmol/L</span></div>
        <div class="kpi-sub">${analysis.peakWatt ? `Peak: ${analysis.peakWatt} W` : `Zoner: ${analysis.zoneMode === "lactate_thresholds" ? "LT1/LT2" : "HRmax"}`}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Gns. økonomi</div>
        <div class="kpi-value">${analysis.meanEconomy !== null ? analysis.meanEconomy.toFixed(1) : "–"} <span style="font-size:12px;font-weight:600">${test.modality === "cycling" ? "% GE" : "ml/kg/km"}</span></div>
        <div class="kpi-sub">${test.modality === "cycling" ? "Bruttoeffektivitet" : "Løbeøkonomi"}</div>
      </div>
    </div>`;

  const stepsRowsHtml = (analysis.enrichedSteps || []).map((s, idx) => {
    const refStep = refAnalysis?.enrichedSteps?.find((rs) => Math.abs(Number(rs.intensity) - Number(s.intensity)) < 0.05);
    const lacDelta = refStep && Number.isFinite(Number(s.lactate)) && Number.isFinite(Number(refStep.lactate))
      ? Number(s.lactate) - Number(refStep.lactate)
      : null;
    const hrDelta = refStep && Number.isFinite(Number(s.hr)) && Number.isFinite(Number(refStep.hr))
      ? Number(s.hr) - Number(refStep.hr)
      : null;

    return `
      <tr data-sid="${s.id}">
        <td><input type="text" class="cell-input cell-input-wide s-name" value="${esc(s.name || `Trin ${idx + 1}`)}" /></td>
        <td><input type="text" class="cell-input s-start" placeholder="00:00" value="${esc(s.startTime || "")}" /></td>
        <td><input type="text" class="cell-input s-end" placeholder="03:00" value="${esc(s.endTime || "")}" /></td>
        <td><input type="number" step="0.1" class="cell-input s-int" value="${s.intensity ?? ""}" /></td>
        <td><input type="number" step="0.1" class="cell-input s-lac" value="${s.lactate ?? ""}" /></td>
        ${refAnalysis ? `<td class="mono">${lacDelta !== null ? `${lacDelta > 0 ? "+" : ""}${lacDelta.toFixed(1)}` : "–"}</td>` : ""}
        <td><input type="number" step="1" class="cell-input s-hr" value="${s.hr ?? ""}" /></td>
        ${refAnalysis ? `<td class="mono">${hrDelta !== null ? `${hrDelta > 0 ? "+" : ""}${Math.round(hrDelta)}` : "–"}</td>` : ""}
        <td><input type="number" step="0.1" class="cell-input s-inc" value="${s.inclineOrWkg ?? ""}" /></td>
        <td><input type="number" min="1" step="1" class="cell-input s-r1" value="${s.fromRow ?? ""}" /></td>
        <td><input type="number" min="1" step="1" class="cell-input s-r2" value="${s.toRow ?? ""}" /></td>
        <td><input type="number" step="0.001" class="cell-input s-vo2" value="${typeof s.vo2Lmin === "number" ? s.vo2Lmin.toFixed(3) : ""}" /></td>
        <td class="mono">${typeof s.metrics.vo2MlKgMin === "number" ? s.metrics.vo2MlKgMin.toFixed(1) : "–"}</td>
        <td>
          <div class="btn-group">
            <button type="button" class="btn btn-ghost btn-sm s-fetch">Hent</button>
            <button type="button" class="btn btn-ghost btn-sm s-del">✕</button>
          </div>
        </td>
      </tr>`;
  }).join("");

  container.innerHTML = `
    ${compareControlHtml}
    ${kpiHtml}

    <div class="card">
      <div class="card-header">
        <div>
          <h2>${esc(test.label)} — Trin, Tidspunkter &amp; Målinger (${unit})</h2>
          <p class="card-sub">Skriv tidspunkter (<code>mm:ss</code>), intensitet (<code>${unit}</code>), laktat, puls og evt. <code>From row</code> / <code>To row</code> til Innocor.</p>
        </div>
        <div class="btn-group">
          <button type="button" id="ovAddStepBtn" class="btn btn-primary btn-sm">+ Tilføj trin</button>
          <button type="button" id="ovFetchAllBtn" class="btn btn-secondary btn-sm">Hent alle fra Innocor</button>
        </div>
      </div>
      <div class="card-body table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th>Trin</th>
              <th>Start</th>
              <th>Slut</th>
              <th>Intensitet (${unit})</th>
              <th>Laktat</th>
              ${refAnalysis ? `<th>Δ Laktat</th>` : ""}
              <th>Puls (bpm)</th>
              ${refAnalysis ? `<th>Δ Puls</th>` : ""}
              <th>${test.modality === "cycling" ? "W/kg" : "Hældning %"}</th>
              <th>From row</th>
              <th>To row</th>
              <th>VO2 (L/min)</th>
              <th>ml/kg/min</th>
              <th></th>
            </tr>
          </thead>
          <tbody id="ovStepsBody">${stepsRowsHtml}</tbody>
        </table>
      </div>
    </div>
  `;

  const simSel = document.getElementById("similarTestSelect");
  if (simSel) {
    simSel.addEventListener("change", (e) => {
      test.compareWithTestId = e.target.value || null;
      onSave();
      renderOverviewPage({ athlete, test, onSave, onRefreshAll });
    });
  }

  document.getElementById("ovAddStepBtn").addEventListener("click", () => {
    test.steps.push({ id: `s_${Date.now()}`, name: `Trin ${test.steps.length + 1}`, startTime: "", endTime: "", intensity: null, lactate: null, hr: null, inclineOrWkg: 0, fromRow: null, toRow: null, vo2Lmin: null, vco2Lmin: null, veLmin: null, rf: null, rq: null });
    onSave();
    renderOverviewPage({ athlete, test, onSave, onRefreshAll });
  });

  document.getElementById("ovFetchAllBtn").addEventListener("click", () => {
    if (!test.innocor) return alert("Ingen Innocor CSV-fil indlæst på denne test.");
    for (const s of test.steps || []) {
      const ex = extractStepAveragesFromInnocor(test.innocor, s.fromRow, s.toRow);
      if (ex) Object.assign(s, { vo2Lmin: ex.vo2Lmin, vco2Lmin: ex.vco2Lmin, veLmin: ex.veLmin, rf: ex.rf, rq: ex.rq });
    }
    onSave();
    renderOverviewPage({ athlete, test, onSave, onRefreshAll });
  });

  const tbody = document.getElementById("ovStepsBody");
  tbody.querySelectorAll("tr").forEach((tr) => {
    const step = test.steps.find((x) => x.id === tr.dataset.sid);
    if (!step) return;
    const sync = () => {
      step.name = tr.querySelector(".s-name").value;
      step.startTime = tr.querySelector(".s-start").value;
      step.endTime = tr.querySelector(".s-end").value;
      step.intensity = numOrNull(tr.querySelector(".s-int").value);
      step.lactate = numOrNull(tr.querySelector(".s-lac").value);
      step.hr = numOrNull(tr.querySelector(".s-hr").value);
      step.inclineOrWkg = numOrNull(tr.querySelector(".s-inc").value);
      step.fromRow = intOrNull(tr.querySelector(".s-r1").value);
      step.toRow = intOrNull(tr.querySelector(".s-r2").value);
      step.vo2Lmin = numOrNull(tr.querySelector(".s-vo2").value);
      onSave();
    };
    tr.querySelectorAll("input").forEach((i) => i.addEventListener("change", () => { sync(); renderOverviewPage({ athlete, test, onSave, onRefreshAll }); onRefreshAll(); }));
    tr.querySelector(".s-fetch").addEventListener("click", () => {
      sync();
      const ex = extractStepAveragesFromInnocor(test.innocor, step.fromRow, step.toRow);
      if (!ex) return alert("Ingen Innocor-rækker i det valgte interval.");
      Object.assign(step, { vo2Lmin: ex.vo2Lmin, vco2Lmin: ex.vco2Lmin, veLmin: ex.veLmin, rf: ex.rf, rq: ex.rq });
      onSave();
      renderOverviewPage({ athlete, test, onSave, onRefreshAll });
      onRefreshAll();
    });
    tr.querySelector(".s-del").addEventListener("click", () => {
      test.steps = test.steps.filter((x) => x.id !== step.id);
      onSave();
      renderOverviewPage({ athlete, test, onSave, onRefreshAll });
      onRefreshAll();
    });
  });
}

function numOrNull(v) { if (v === "" || v === null || v === undefined) return null; const n = Number(String(v).replace(",", ".")); return Number.isFinite(n) ? n : null; }
function intOrNull(v) { if (v === "" || v === null || v === undefined) return null; const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; }
function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }
