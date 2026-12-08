// js/views/athletes-view.js — Udøvere startside + hurtig test-oprettelse via knapper
import { PROTOCOL_TEMPLATES } from "../storage.js";
import { analyzeTest } from "../physiology.js";

export function renderAthletesPage({ state, activeAthlete, activeTest, onSelectAthlete, onCreateAthlete, onCreateTestFromTemplate, onOpenTestSetup }) {
  const container = document.getElementById("athletesPageContent");
  const tests = (activeAthlete?.tests || []).slice(0, 3);

  const athleteCards = state.athletes.map((ath) => {
    const isSel = ath.id === activeAthlete?.id;
    const p = ath.profile || {};
    return `
      <div class="athlete-row-card ${isSel ? "selected" : ""}">
        <div>
          <strong>${esc(p.name || "Udøver")}</strong>
          <div class="help-text">
            Køn: ${esc(p.sex || "–")} · Alder/Født: ${esc(p.dob || "–")} · Basisvægt: ${p.weightKg ?? "–"} kg · Højde: ${p.heightCm ?? "–"} cm · ${(ath.tests || []).length}/3 tests
          </div>
        </div>
        <button type="button" class="btn ${isSel ? "btn-primary" : "btn-secondary"} btn-sm sel-ath-btn" data-ath-id="${ath.id}">
          ${isSel ? "Aktiv udøver" : "Vælg person"}
        </button>
      </div>`;
  }).join("");

  const templateButtons = Object.values(PROTOCOL_TEMPLATES).map((tpl) => `
    <button type="button" class="protocol-card-btn create-tpl-btn" data-tpl="${tpl.id}" ${tests.length >= 3 ? "disabled" : ""}>
      <strong>+ ${esc(tpl.label)}</strong>
      <span>${esc(tpl.desc)}</span>
    </button>`).join("");

  const testListHtml = tests.map((t, i) => {
    const an = analyzeTest(t);
    return `
      <div class="athlete-row-card ${t.id === activeTest?.id ? "selected" : ""}">
        <div>
          <strong>${esc(t.label || `Test ${i + 1}`)}</strong>
          <div class="help-text">
            Dato: ${esc(t.date || "–")} · Vægt ved test: <strong>${t.sessionMetrics?.weightKg ?? "–"} kg</strong> · Højde: <strong>${t.sessionMetrics?.heightCm ?? "–"} cm</strong> · Kondital: ${an.kondital !== null ? `${an.kondital.toFixed(1)} ml/kg/min` : "–"}
          </div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm open-test-btn" data-test-id="${t.id}">Åbn test</button>
      </div>`;
  }).join("");

  container.innerHTML = `
    <div class="grid-2col">
      <div class="card">
        <div class="card-header">
          <div>
            <h2>Udøvere (Startoversigt)</h2>
            <p class="card-sub">Klik på en person for at åbne deres tests, eller opret en ny udøver.</p>
          </div>
          <span class="badge badge-neutral">${state.athletes.length} udøvere</span>
        </div>
        <div class="card-body">
          <div style="display:flex;flex-direction:column;gap:8px;">${athleteCards}</div>

          <div class="divider"></div>
          <h3>Opret ny udøver</h3>
          <div class="form-grid">
            <div class="form-field">
              <label for="quickAthName">Navn</label>
              <input id="quickAthName" type="text" class="text-input" placeholder="f.eks. Freja" />
            </div>
            <div class="form-field">
              <label for="quickAthSex">Køn</label>
              <select id="quickAthSex" class="select-input">
                <option value="Mand">Mand</option>
                <option value="Kvinde">Kvinde</option>
              </select>
            </div>
            <div class="form-field">
              <label for="quickAthWeight">Startvægt (kg)</label>
              <input id="quickAthWeight" type="number" step="0.1" class="text-input" value="72" />
            </div>
            <div class="form-field">
              <label for="quickAthHeight">Højde (cm)</label>
              <input id="quickAthHeight" type="number" step="0.5" class="text-input" value="176" />
            </div>
            <div class="form-field span-2">
              <button type="button" id="quickCreateAthBtn" class="btn btn-primary btn-sm">+ Opret udøver</button>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2>Ny test for ${esc(activeAthlete?.profile?.name || "valgt person")} (${tests.length}/3)</h2>
            <p class="card-sub">Vælg testtype med en knap — løb og cykel (submax, 5 min all-out &amp; peak watt uden maske).</p>
          </div>
        </div>
        <div class="card-body">
          <div class="protocol-btn-grid">${templateButtons}</div>

          <div class="divider"></div>
          <h3>Oprettede tests for denne person (maks. 3 til sammenligning)</h3>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">${testListHtml}</div>
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll(".sel-ath-btn").forEach((b) => b.addEventListener("click", () => onSelectAthlete(b.dataset.athId)));
  container.querySelectorAll(".create-tpl-btn").forEach((b) => b.addEventListener("click", () => onCreateTestFromTemplate(b.dataset.tpl)));
  container.querySelectorAll(".open-test-btn").forEach((b) => b.addEventListener("click", () => onOpenTestSetup(b.dataset.testId)));

  document.getElementById("quickCreateAthBtn").addEventListener("click", () => {
    const name = document.getElementById("quickAthName").value.trim() || `Udøver ${state.athletes.length + 1}`;
    const sex = document.getElementById("quickAthSex").value;
    const weightKg = Number(document.getElementById("quickAthWeight").value) || 72;
    const heightCm = Number(document.getElementById("quickAthHeight").value) || 176;
    onCreateAthlete({ name, sex, weightKg, heightCm, estMaxHr: 192, measuredMaxHr: null });
  });
}

function esc(s) {
  return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
