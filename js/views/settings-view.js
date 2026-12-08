// js/views/settings-view.js — Testopsætning, testdagens kropsdata (vægt/højde) & manuelle tærskler
import { parseInnocorCsv } from "../innocor-parser.js";

export function renderSettingsPage({ test, onSave, onRefreshAll }) {
  const container = document.getElementById("settingsContent");
  if (!container || !test) return;

  const isCycling = test.modality === "cycling";
  const unit = isCycling ? "Watt" : "km/t";
  const sm = test.sessionMetrics || {};

  container.innerHTML = `
    <div class="grid-2col">
      <div class="card">
        <div class="card-header"><h2>Testopsætning &amp; Protokol</h2></div>
        <div class="card-body form-grid">
          <div class="form-field">
            <label for="cfgLabel">Testnavn / Etiket</label>
            <input id="cfgLabel" type="text" class="text-input" value="${esc(test.label || "")}" />
          </div>
          <div class="form-field">
            <label for="cfgDate">Testdato</label>
            <input id="cfgDate" type="date" class="text-input" value="${esc(test.date || "")}" />
          </div>
          <div class="form-field">
            <label for="cfgModality">Modalitet</label>
            <select id="cfgModality" class="select-input">
              <option value="running" ${test.modality === "running" ? "selected" : ""}>Løb (km/t)</option>
              <option value="cycling" ${test.modality === "cycling" ? "selected" : ""}>Cykling (Watt)</option>
            </select>
          </div>
          <div class="form-field">
            <label for="cfgProtocol">Testtype</label>
            <select id="cfgProtocol" class="select-input">
              <option value="vo2_submax_to_max" ${test.protocolType === "vo2_submax_to_max" ? "selected" : ""}>Submax til Max</option>
              <option value="submax_vo2" ${test.protocolType === "submax_vo2" ? "selected" : ""}>Submax VO2 / Trappetest</option>
              <option value="vo2_max" ${test.protocolType === "vo2_max" ? "selected" : ""}>VO2max / 5 min All-Out</option>
              <option value="peak_watt" ${test.protocolType === "peak_watt" ? "selected" : ""}>Peak Watt (uden maske)</option>
            </select>
          </div>
          <div class="form-field span-2">
            <label class="btn btn-secondary btn-sm" style="align-self:flex-start;">
              Importér Innocor CSV-fil
              <input id="cfgInnocorInput" type="file" accept=".csv,.txt" hidden />
            </label>
            <span class="help-text mt-8">${test.innocor ? `Aktiv fil: <code>${esc(test.innocor.fileName)}</code> (${test.innocor.seriesLength} rækker)` : "Ingen Innocor CSV-fil indlæst."}</span>
          </div>
          <div class="form-field span-2">
            <label for="cfgNotes">Testnoter</label>
            <textarea id="cfgNotes" rows="2" class="text-input">${esc(test.notes || "")}</textarea>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2>Kropsdata på testdagen &amp; Tærskler</h2>
            <p class="card-sub">Vægt og højde kan ændres pr. test, så kondital og økonomi følger testdagens vægt.</p>
          </div>
        </div>
        <div class="card-body form-grid">
          <div class="form-field">
            <label for="cfgWeight">Vægt ved denne test (kg)</label>
            <input id="cfgWeight" type="number" step="0.1" class="text-input" value="${sm.weightKg ?? ""}" />
          </div>
          <div class="form-field">
            <label for="cfgHeight">Højde ved denne test (cm)</label>
            <input id="cfgHeight" type="number" step="0.5" class="text-input" value="${sm.heightCm ?? ""}" />
          </div>
          <div class="form-field">
            <label for="cfgMeasHr">Målt maxpuls (bpm)</label>
            <input id="cfgMeasHr" type="number" step="1" class="text-input" value="${sm.measuredMaxHr ?? ""}" />
          </div>
          <div class="form-field">
            <label for="cfgEstHr">Estimeret maxpuls (bpm)</label>
            <input id="cfgEstHr" type="number" step="0.1" class="text-input" value="${sm.estMaxHr ?? ""}" />
          </div>

          <div class="form-field">
            <label><input type="checkbox" id="cfgLt1En" ${test.manualLt1?.enabled ? "checked" : ""} /> Manuel LT1 (${unit} / mM / bpm)</label>
            <div class="btn-group mt-8">
              <input id="cfgLt1Int" type="number" step="0.1" class="text-input" placeholder="${unit}" value="${test.manualLt1?.intensity ?? ""}" />
              <input id="cfgLt1Lac" type="number" step="0.1" class="text-input" placeholder="mM" value="${test.manualLt1?.lactate ?? ""}" />
              <input id="cfgLt1Hr" type="number" step="1" class="text-input" placeholder="bpm" value="${test.manualLt1?.hr ?? ""}" />
            </div>
          </div>

          <div class="form-field">
            <label><input type="checkbox" id="cfgLt2En" ${test.manualLt2?.enabled ? "checked" : ""} /> Manuel LT2 (${unit} / mM / bpm)</label>
            <div class="btn-group mt-8">
              <input id="cfgLt2Int" type="number" step="0.1" class="text-input" placeholder="${unit}" value="${test.manualLt2?.intensity ?? ""}" />
              <input id="cfgLt2Lac" type="number" step="0.1" class="text-input" placeholder="mM" value="${test.manualLt2?.lactate ?? ""}" />
              <input id="cfgLt2Hr" type="number" step="1" class="text-input" placeholder="bpm" value="${test.manualLt2?.hr ?? ""}" />
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  const bind = (id, fn) => document.getElementById(id).addEventListener("change", (e) => {
    fn(e.target.value, e.target.checked);
    onSave();
    onRefreshAll();
  });

  bind("cfgLabel", (v) => { test.label = v; });
  bind("cfgDate", (v) => { test.date = v; });
  bind("cfgModality", (v) => { test.modality = v; });
  bind("cfgProtocol", (v) => { test.protocolType = v; });
  bind("cfgNotes", (v) => { test.notes = v; });
  bind("cfgWeight", (v) => { test.sessionMetrics.weightKg = numOrNull(v); });
  bind("cfgHeight", (v) => { test.sessionMetrics.heightCm = numOrNull(v); });
  bind("cfgMeasHr", (v) => { test.sessionMetrics.measuredMaxHr = numOrNull(v); });
  bind("cfgEstHr", (v) => { test.sessionMetrics.estMaxHr = numOrNull(v); });
  bind("cfgLt1En", (_, c) => { test.manualLt1.enabled = c; });
  bind("cfgLt1Int", (v) => { test.manualLt1.intensity = numOrNull(v); });
  bind("cfgLt1Lac", (v) => { test.manualLt1.lactate = numOrNull(v); });
  bind("cfgLt1Hr", (v) => { test.manualLt1.hr = numOrNull(v); });
  bind("cfgLt2En", (_, c) => { test.manualLt2.enabled = c; });
  bind("cfgLt2Int", (v) => { test.manualLt2.intensity = numOrNull(v); });
  bind("cfgLt2Lac", (v) => { test.manualLt2.lactate = numOrNull(v); });
  bind("cfgLt2Hr", (v) => { test.manualLt2.hr = numOrNull(v); });

  document.getElementById("cfgInnocorInput").addEventListener("change", (e) => {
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
}

function numOrNull(v) { if (v === "" || v === null || v === undefined) return null; const n = Number(String(v).replace(",", ".")); return Number.isFinite(n) ? n : null; }
function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }
