// js/views/setup-view.js — Adskilt Testopsætning + Udøverens måledata pr. test + Trin
import { analyzeTest } from "../physiology.js";
import { parseInnocorCsv, extractStepAveragesFromInnocor } from "../innocor-parser.js";

export function renderSetupPage({ test, onSave, onRefreshAll }) {
  const container = document.getElementById("setupPageContent");
  if (!test) return;

  const isCycling = test.modality === "cycling";
  const unit = isCycling ? "Watt" : "km/t";
  const sm = test.sessionMetrics || {};
  const analysis = analyzeTest(test);

  container.innerHTML = `
    <div class="grid-2col">
      <!-- Sektion A: Testopsætning -->
      <div class="card">
        <div class="card-header">
          <div>
            <h2>Testopsætning (Protokol, Dato &amp; Enhed)</h2>
            <p class="card-sub">Adskilt fra udøverens kropsvægt/højde på testdagen.</p>
          </div>
          <span class="badge badge-neutral">${isCycling ? "Cykling" : "Løb"}</span>
        </div>
        <div class="card-body form-grid">
          <div class="form-field">
            <label for="setupLabel">Testnavn / Etiket</label>
            <input id="setupLabel" type="text" class="text-input" value="${esc(test.label || "")}" />
          </div>
          <div class="form-field">
            <label for="setupDate">Testdato</label>
            <input id="setupDate" type="date" class="text-input" value="${esc(test.date || "")}" />
          </div>
          <div class="form-field">
            <label for="setupProtocol">Testtype / Protokol</label>
            <select id="setupProtocol" class="select-input">
              <option value="vo2_submax_to_max" ${test.protocolType === "vo2_submax_to_max" ? "selected" : ""}>Submax til Max</option>
              <option value="submax_vo2" ${test.protocolType === "submax_vo2" ? "selected" : ""}>Submax VO2 / Trappetest</option>
              <option value="vo2_max" ${test.protocolType === "vo2_max" ? "selected" : ""}>VO2max / 5 min All-Out</option>
              <option value="peak_watt" ${test.protocolType === "peak_watt" ? "selected" : ""}>Peak Watt (uden maske)</option>
            </select>
          </div>
          <div class="form-field">
            <label for="setupModality">Modalitet (Løb km/t eller Cykel Watt)</label>
            <select id="setupModality" class="select-input">
              <option value="running" ${test.modality === "running" ? "selected" : ""}>Løb (km/t &amp; hældning %)</option>
              <option value="cycling" ${test.modality === "cycling" ? "selected" : ""}>Cykling (Watt &amp; W/kg)</option>
            </select>
          </div>
        </div>
      </div>

      <!-- Sektion B: Udøverdata for denne test (vægt & højde kan skifte pr. gang) -->
      <div class="card">
        <div class="card-header">
          <div>
            <h2>Udøverdata på testdagen</h2>
            <p class="card-sub">Vægt og højde gemmes pr. test, så ændringer fra gang til gang bevares.</p>
          </div>
          <span class="badge badge-success">Pr. test</span>
        </div>
        <div class="card-body form-grid">
          <div class="form-field">
            <label for="smWeight">Kropsvægt ved denne test (kg)</label>
            <input id="smWeight" type="number" step="0.1" class="text-input" value="${sm.weightKg ?? ""}" />
          </div>
          <div class="form-field">
            <label for="smHeight">Højde ved denne test (cm)</label>
            <input id="smHeight" type="number" step="0.5" class="text-input" value="${sm.heightCm ?? ""}" />
          </div>
          <div class="form-field">
            <label for="smMeasuredMaxHr">Målt maxpuls (bpm)</label>
            <input id="smMeasuredMaxHr" type="number" step="1" class="text-input" value="${sm.measuredMaxHr ?? ""}" placeholder="Valgfri" />
          </div>
          <div class="form-field">
            <label for="smEstMaxHr">Estimeret maxpuls (bpm)</label>
            <input id="smEstMaxHr" type="number" step="0.1" class="text-input" value="${sm.estMaxHr ?? ""}" />
          </div>
          <div class="form-field span-2">
            <label class="btn btn-secondary btn-sm" style="align-self:flex-start;">
              Importér Innocor CSV til denne test
              <input id="setupInnocorFile" type="file" accept=".csv,.txt" hidden />
            </label>
            <span class="help-text mt-8">${test.innocor ? `Indlæst: <code>${esc(test.innocor.fileName)}</code> (${test.innocor.seriesLength} tidsrækker)` : "Ingen Innocor CSV indlæst endnu."}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- Trin- & intervalskema -->
    <div class="card mt-16">
      <div class="card-header">
        <div>
          <h2>Trin, Tidspunkter &amp; Innocor-rækker (${unit})</h2>
          <p class="card-sub">Skriv tidspunkter (<code>mm:ss</code>), intensitet (<code>${unit}</code>), laktat, puls og evt. <code>From row</code> / <code>To row</code>.</p>
        </div>
        <div class="btn-group">
          <button type="button" id="setupAddStepBtn" class="btn btn-primary btn-sm">+ Tilføj trin</button>
          <button type="button" id="setupFetchAllBtn" class="btn btn-secondary btn-sm">Hent alle fra Innocor</button>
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
              <th>Puls (bpm)</th>
              <th>${isCycling ? "W/kg" : "Hældning %"}</th>
              <th>From row</th>
              <th>To row</th>
              <th>VO2 (L/min)</th>
              <th>ml/kg/min</th>
              <th>RQ</th>
              <th></th>
            </tr>
          </thead>
          <tbody id="setupStepsBody"></tbody>
        </table>
      </div>
      <div class="card-footer">
        <label for="setupNotes"><strong>Noter</strong></label>
        <input id="setupNotes" type="text" class="text-input mt-8" value="${esc(test.notes || "")}" />
      </div>
    </div>
  `;

  const bindVal = (id, fn) => document.getElementById(id).addEventListener("change", (e) => {
    fn(e.target.value);
    onSave();
    onRefreshAll();
  });

  bindVal("setupLabel", (v) => { test.label = v; });
  bindVal("setupDate", (v) => { test.date = v; });
  bindVal("setupProtocol", (v) => { test.protocolType = v; });
  bindVal("setupModality", (v) => { test.modality = v; });
  bindVal("smWeight", (v) => { test.sessionMetrics.weightKg = numOrNull(v); });
  bindVal("smHeight", (v) => { test.sessionMetrics.heightCm = numOrNull(v); });
  bindVal("smMeasuredMaxHr", (v) => { test.sessionMetrics.measuredMaxHr = numOrNull(v); });
  bindVal("smEstMaxHr", (v) => { test.sessionMetrics.estMaxHr = numOrNull(v); });
  bindVal("setupNotes", (v) => { test.notes = v; });

  document.getElementById("setupInnocorFile").addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      test.innocor = parseInnocorCsv(String(r.result || ""), f.name);
      onSave();
      onRefreshAll();
    };
    r.readAsText(f, "utf-8");
    e.target.value = "";
  });

  document.getElementById("setupAddStepBtn").addEventListener("click", () => {
    test.steps.push({ id: `s_${Date.now()}`, name: `Trin ${test.steps.length + 1}`, startTime: "", endTime: "", intensity: null, lactate: null, hr: null, inclineOrWkg: 0, fromRow: null, toRow: null, vo2Lmin: null, vco2Lmin: null, veLmin: null, rf: null, rq: null });
    onSave();
    renderSetupPage({ test, onSave, onRefreshAll });
  });

  document.getElementById("setupFetchAllBtn").addEventListener("click", () => {
    if (!test.innocor) return alert("Indlæs først en Innocor CSV-fil.");
    for (const s of test.steps || []) {
      const ex = extractStepAveragesFromInnocor(test.innocor, s.fromRow, s.toRow);
      if (ex) Object.assign(s, { vo2Lmin: ex.vo2Lmin, vco2Lmin: ex.vco2Lmin, veLmin: ex.veLmin, rf: ex.rf, rq: ex.rq });
    }
    onSave();
    renderSetupPage({ test, onSave, onRefreshAll });
  });

  const tbody = document.getElementById("setupStepsBody");
  tbody.innerHTML = (analysis.enrichedSteps || []).map((s, idx) => `
    <tr data-sid="${s.id}">
      <td><input type="text" class="cell-input cell-input-wide s-name" value="${esc(s.name || `Trin ${idx + 1}`)}" /></td>
      <td><input type="text" class="cell-input s-start" value="${esc(s.startTime || "")}" /></td>
      <td><input type="text" class="cell-input s-end" value="${esc(s.endTime || "")}" /></td>
      <td><input type="number" step="0.1" class="cell-input s-int" value="${s.intensity ?? ""}" /></td>
      <td><input type="number" step="0.1" class="cell-input s-lac" value="${s.lactate ?? ""}" /></td>
      <td><input type="number" step="1" class="cell-input s-hr" value="${s.hr ?? ""}" /></td>
      <td><input type="number" step="0.1" class="cell-input s-inc" value="${s.inclineOrWkg ?? ""}" /></td>
      <td><input type="number" min="1" step="1" class="cell-input s-r1" value="${s.fromRow ?? ""}" /></td>
      <td><input type="number" min="1" step="1" class="cell-input s-r2" value="${s.toRow ?? ""}" /></td>
      <td><input type="number" step="0.001" class="cell-input s-vo2" value="${typeof s.vo2Lmin === "number" ? s.vo2Lmin.toFixed(3) : ""}" /></td>
      <td class="mono">${typeof s.metrics.vo2MlKgMin === "number" ? s.metrics.vo2MlKgMin.toFixed(1) : "–"}</td>
      <td class="mono">${typeof s.metrics.rq === "number" ? s.metrics.rq.toFixed(2) : "–"}</td>
      <td>
        <div class="btn-group">
          <button type="button" class="btn btn-ghost btn-sm s-fetch">Hent</button>
          <button type="button" class="btn btn-ghost btn-sm s-del">✕</button>
        </div>
      </td>
    </tr>`).join("");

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
    tr.querySelectorAll("input").forEach((i) => i.addEventListener("change", () => { sync(); renderSetupPage({ test, onSave, onRefreshAll }); }));
    tr.querySelector(".s-fetch").addEventListener("click", () => {
      sync();
      const ex = extractStepAveragesFromInnocor(test.innocor, step.fromRow, step.toRow);
      if (!ex) return alert("Ingen Innocor-rækker i det valgte interval.");
      Object.assign(step, { vo2Lmin: ex.vo2Lmin, vco2Lmin: ex.vco2Lmin, veLmin: ex.veLmin, rf: ex.rf, rq: ex.rq });
      onSave();
      renderSetupPage({ test, onSave, onRefreshAll });
    });
    tr.querySelector(".s-del").addEventListener("click", () => {
      test.steps = test.steps.filter((x) => x.id !== step.id);
      onSave();
      renderSetupPage({ test, onSave, onRefreshAll });
    });
  });
}

function numOrNull(v) { if (v === "" || v === null || v === undefined) return null; const n = Number(String(v).replace(",", ".")); return Number.isFinite(n) ? n : null; }
function intOrNull(v) { if (v === "" || v === null || v === undefined) return null; const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; }
function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }
