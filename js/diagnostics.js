// js/diagnostics.js
export function runDataDiagnostics(test, analysis) {
  const checks = [];
  const steps = analysis.enrichedSteps || [];

  if (steps.length < 2 && test.protocolType !== "vo2_max") {
    checks.push({ severity: "error", title: "For få trin", detail: "Tilføj mindst 2 trin for fuld analyse." });
  } else if (steps.length >= 2 && test.protocolType !== "peak_watt") {
    const nonInc = steps.slice(1).some((s, i) => Number(s.intensity) <= Number(steps[i].intensity));
    checks.push({
      severity: nonInc ? "warning" : "ok",
      title: nonInc ? "Ikke-stigende intensitet mellem trin" : "Jævn intensitetsprogression",
      detail: nonInc ? "Et trin har lavere eller samme intensitet som forrige trin." : `Alle ${steps.length} trin stiger i intensitet.`
    });
  }

  const lacSteps = steps.filter((s) => Number.isFinite(Number(s.lactate)));
  if (lacSteps.length >= 2) {
    const drop = lacSteps.slice(1).some((s, i) => Number(s.lactate) - Number(lacSteps[i].lactate) < -1.0);
    checks.push({
      severity: drop ? "warning" : "ok",
      title: drop ? "Markant laktatfald (> 1,0 mmol/L)" : "Laktatkurve uden uforklarlige fald",
      detail: drop ? "Laktat faldt betydeligt — kontrollér for sved eller forsinket måling." : `Maks. laktat: ${analysis.peakLactate?.toFixed(1)} mmol/L.`
    });
  }

  if (analysis.hrReg) {
    checks.push({ severity: analysis.hrReg.r2 < 0.85 ? "warning" : "ok", title: "Puls vs. intensitet (linearitet)", detail: `R² = ${analysis.hrReg.r2.toFixed(3)} (${analysis.hrReg.slope.toFixed(2)} slag/enhed).` });
  }
  if (analysis.vo2Reg) {
    checks.push({ severity: analysis.vo2Reg.r2 < 0.85 ? "warning" : "ok", title: "VO2 vs. intensitet (linearitet)", detail: `R² = ${analysis.vo2Reg.r2.toFixed(3)} (${analysis.vo2Reg.slope.toFixed(3)} L/min/enhed).` });
  }

  checks.push({
    severity: analysis.zoneMode === "hr_max_fallback" ? "warning" : "ok",
    title: analysis.zoneMode === "hr_max_fallback" ? "Maxpuls-zoner (fallback) anvendt" : "Tærskelzoner (LT1/LT2) anvendt",
    detail: analysis.zoneMode === "hr_max_fallback"
      ? "Der er ikke sat LT1/LT2 eller der er < 3 laktatmålinger — zoner følger maxpuls."
      : "Zoner er fastsat ud fra registrerede/foreslåede tærskelværdier."
  });

  return checks;
}
