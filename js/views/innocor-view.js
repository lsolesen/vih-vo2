// js/views/innocor-view.js — Side til visning af alle importerede Innocor-data
export function renderInnocorPage({ test }) {
  const container = document.getElementById("innocorContent") || document.getElementById("innocorPageContent");
  if (!container || !test) return;

  if (!test.innocor) {
    container.innerHTML = `
      <div class="card">
        <div class="card-header"><h2>Innocor-data</h2></div>
        <div class="card-body">
          <p class="help-text">Der er ikke importeret en Innocor CSV-fil på denne test endnu. Gå til <strong>1. Testopsætning &amp; Trin</strong> for at indlæse en Innocor-fil.</p>
        </div>
      </div>`;
    return;
  }

  const m = test.innocor.meta || {};
  const series = Array.isArray(test.innocor.series) ? test.innocor.series : [];

  container.innerHTML = `
    <div class="card mb-16">
      <div class="card-header">
        <div>
          <h2>Importeret Innocor-fil: <code>${esc(test.innocor.fileName)}</code></h2>
          <p class="card-sub">Alle udtrukne metadata, miljøfaktorer og tidsserierækker.</p>
        </div>
        <span class="badge badge-success">${test.innocor.seriesLength || series.length} rækker</span>
      </div>
      <div class="card-body grid-4col">
        <div class="kpi-card"><div class="kpi-label">Testdato &amp; Tid</div><div class="kpi-value" style="font-size:15px">${esc(m.testDato || "–")}</div><div class="kpi-sub">${esc(m.testTid || "")}</div></div>
        <div class="kpi-card"><div class="kpi-label">HR-kilde</div><div class="kpi-value" style="font-size:15px">${esc(m.hrKilde || "–")}</div><div class="kpi-sub">Barometrisk: ${m.barometriskTryk ?? "–"} mmHg</div></div>
        <div class="kpi-card"><div class="kpi-label">Omgivelser</div><div class="kpi-value" style="font-size:15px">${m.omgivelsesTemp ?? "–"} °C · ${m.omgivelsesFugt ?? "–"}%</div><div class="kpi-sub">Flow: ${m.flowTemp ?? "–"} °C</div></div>
        <div class="kpi-card"><div class="kpi-label">STPD / BTPS</div><div class="kpi-value" style="font-size:15px">${m.stpd ?? "–"}</div><div class="kpi-sub">BTPS Eksp: ${m.btpsEksp ?? "–"}</div></div>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h2>Innocor Tidsserie-rækker (SeqRow til From row / To row)</h2></div>
      <div class="card-body table-responsive">
        <table class="data-table">
          <thead>
            <tr><th>SeqRow</th><th>CSV-linje</th><th>Tid</th><th>VO2 (L/min)</th><th>VCO2 (L/min)</th><th>VE (L/min)</th><th>Rf</th><th>RQ</th></tr>
          </thead>
          <tbody>
            ${series.length
              ? series.map((row) => `
                  <tr>
                    <td class="mono"><strong>${row.seqRow}</strong></td>
                    <td class="mono">${row.csvLine ?? "–"}</td>
                    <td class="mono">${esc(row.time)}</td>
                    <td class="mono">${typeof row.vo2Lmin === "number" ? row.vo2Lmin.toFixed(3) : "–"}</td>
                    <td class="mono">${typeof row.vco2Lmin === "number" ? row.vco2Lmin.toFixed(3) : "–"}</td>
                    <td class="mono">${typeof row.veLmin === "number" ? row.veLmin.toFixed(1) : "–"}</td>
                    <td class="mono">${typeof row.rf === "number" ? row.rf.toFixed(1) : "–"}</td>
                    <td class="mono">${typeof row.rq === "number" ? row.rq.toFixed(2) : "–"}</td>
                  </tr>`).join("")
              : `<tr><td colspan="8" class="help-text">Metadata er gemt; genindlæs CSV-filen under Testopsætning hvis du vil se alle enkelt-rækker på ny.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"); }
