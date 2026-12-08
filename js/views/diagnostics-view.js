// js/views/diagnostics-view.js
import { analyzeTest } from "../physiology.js";
import { runDataDiagnostics } from "../diagnostics.js";

export function renderDiagnosticsPage({ test }) {
  const container = document.getElementById("diagnosticsContent") || document.getElementById("diagnosticsPageContent");
  if (!container || !test) return;
  const analysis = analyzeTest(test);
  const checks = runDataDiagnostics(test, analysis);

  container.innerHTML = checks.map((c) => `
    <div class="card mb-12">
      <div class="card-body flex-between">
        <div>
          <h3 style="margin:0 0 4px;font-size:14px;">${esc(c.title)}</h3>
          <p class="help-text no-margin">${esc(c.detail)}</p>
        </div>
        <span class="badge ${c.severity === "ok" ? "badge-success" : c.severity === "error" ? "badge-error" : "badge-warning"}">${c.severity.toUpperCase()}</span>
      </div>
    </div>`).join("");
}

function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"); }
