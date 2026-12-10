// js/views/lab-analytics-view.js — Cross-athlete & cross-test Lab Analytics with Top-Measurements Leaderboards on Core Metrics, Scatterplots, Progress & Equipment check
import { analyzeTest, speedToPaceMmSs } from "../physiology.js";
import { parseAthleteTags } from "../storage.js";

export function renderLabAnalyticsPage({ state, filters = {}, onFilterChange, onOpenAthleteTest, onCloseLabPage }) {
  const container = document.getElementById("labPageContent");
  if (!container) return;

  const modFilter = filters.modality || "running";
  const sexFilter = filters.sex || "all";
  const meterFilter = filters.lactateMeter || "all";
  const machineFilter = filters.gasAnalyzer || "all";
  const testerFilter = filters.tester || "all";
  const categoryFilter = filters.category || "all";
  const groupFilter = filters.groupTag || "all";
  const bestPerPersonOnly = filters.bestPerPerson !== false; // default true: show each person's best measurement in top lists
  const tableSortBy = filters.sortBy || "kondital"; // 'kondital' | 'vo2max' | 'lt2' | 'lt1' | 'economy' | 'date'

  const allRecords = [];
  const metersSet = new Set();
  const machinesSet = new Set();
  const testersSet = new Set();
  const categoriesSet = new Set(state.labSettings?.knownCategories || []);
  const groupsSet = new Set();

  for (const ath of state.athletes || []) {
    const prof = ath.profile || {};
    if (prof.category) categoriesSet.add(prof.category);
    const pTags = parseAthleteTags(prof);
    for (const tg of pTags) groupsSet.add(tg);
    for (const t of ath.tests || []) {
      const eq = t.equipment || {};
      if (eq.lactateMeter) metersSet.add(eq.lactateMeter);
      if (eq.gasAnalyzer) machinesSet.add(eq.gasAnalyzer);
      if (eq.tester) testersSet.add(eq.tester);

      const an = analyzeTest(t, prof);
      const effVo2Max = an.vo2MaxLmin || an.deepPhysiology?.projectedVo2MaxLmin || null;
      const effKondital = an.kondital || an.deepPhysiology?.projectedKondital || null;
      const rawW = Number(t.sessionMetrics?.weightKg);
      const weightKg = Number.isFinite(rawW) && rawW > 0 ? rawW : null;
      const lt1Int = an.lt1?.intensity || null;
      const lt2Int = an.lt2?.intensity || null;
      const ftpWkg = t.modality === "cycling" && lt2Int && weightKg > 0 ? lt2Int / weightKg : null;

      // Peak Watt without mask (if recorded on cycling test)
      const peakSprintW = t.modality === "cycling"
        ? Math.max(
            0,
            ...(Array.isArray(t.peakPowerAttempts) ? t.peakPowerAttempts.map((a) => Number(a.maxWatt) || 0) : []),
            Number(an.peakWatt) || 0
          ) || null
        : null;

      const hasAnyData = effKondital || effVo2Max || lt2Int || lt1Int || an.meanEconomy || peakSprintW;
      if (!hasAnyData) continue;

      allRecords.push({
        athleteId: ath.id,
        athleteName: prof.name || "Udøver",
        sex: prof.sex || "Mand",
        category: prof.category || "",
        groupTag: parseAthleteTags(prof).join(", "),
        tagsList: parseAthleteTags(prof),
        weightKg,
        test: t,
        analysis: an,
        effVo2Max,
        effKondital,
        isProjected: !an.kondital && Boolean(an.deepPhysiology?.projectedKondital),
        lt1Int,
        lt2Int,
        ftpWkg,
        peakSprintW,
        economy: an.meanEconomy || null,
        caloricEcon: an.deepPhysiology?.caloricEconomy?.meanKcalKgKm || null,
        minLac: (an.enrichedSteps || []).reduce((m, s) => (Number.isFinite(Number(s.lactate)) && Number(s.lactate) < m ? Number(s.lactate) : m), Infinity),
        peakLac: an.peakLactate,
        gasAnalyzer: eq.gasAnalyzer || "Ikke angivet",
        lactateMeter: eq.lactateMeter || "Ikke angivet",
        tester: eq.tester || "Ikke angivet"
      });
    }
  }

  const filtered = allRecords.filter((r) => {
    if (r.test.modality !== modFilter) return false;
    if (sexFilter !== "all" && r.sex !== sexFilter) return false;
    if (meterFilter !== "all" && r.lactateMeter !== meterFilter) return false;
    if (machineFilter !== "all" && r.gasAnalyzer !== machineFilter) return false;
    if (testerFilter !== "all" && r.tester !== testerFilter) return false;
    if (categoryFilter !== "all" && r.category !== categoryFilter) return false;
    if (groupFilter !== "all" && !(r.tagsList || []).includes(groupFilter)) return false;
    return true;
  });

  const isCycling = modFilter === "cycling";
  const unit = isCycling ? "W" : "km/t";
  const econUnit = isCycling ? "% GE" : "ml/kg/km";

  const meanOf = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
  const kondVals = filtered.map((r) => r.effKondital).filter((v) => typeof v === "number");
  const vo2Vals = filtered.map((r) => r.effVo2Max).filter((v) => typeof v === "number");
  const lt2Vals = filtered.map((r) => r.lt2Int).filter((v) => typeof v === "number");
  const econVals = filtered.map((r) => r.economy).filter((v) => typeof v === "number");

  const avgKond = meanOf(kondVals);
  const avgVo2 = meanOf(vo2Vals);
  const avgLt2 = meanOf(lt2Vals);
  const avgEcon = meanOf(econVals);

  // Helper to build Top-N leaderboard for a specific metric (deduplicating per athlete when bestPerPersonOnly === true)
  const getTopRecords = (valExtractor, higherIsBetter = true, limit = 6) => {
    const valid = filtered
      .map((r) => ({ r, val: valExtractor(r) }))
      .filter((x) => typeof x.val === "number" && Number.isFinite(x.val) && x.val > 0);

    valid.sort((a, b) => (higherIsBetter ? b.val - a.val : a.val - b.val));

    if (!bestPerPersonOnly) return valid.slice(0, limit);

    const seenAthletes = new Set();
    const deduped = [];
    for (const item of valid) {
      if (!seenAthletes.has(item.r.athleteId)) {
        seenAthletes.add(item.r.athleteId);
        deduped.push(item);
        if (deduped.length >= limit) break;
      }
    }
    return deduped;
  };

  // Build core metric leaderboards tailored to Running vs. Cycling!
  const leaderboardDefs = isCycling
    ? [
        {
          title: "Højeste Kondital",
          unitLbl: "ml/kg/min",
          items: getTopRecords((r) => r.effKondital, true),
          fmt: (val, r) => `${val.toFixed(1)}${r.isProjected ? "*" : ""}`
        },
        {
          title: "Højeste VO2max",
          unitLbl: "L O2/min",
          items: getTopRecords((r) => r.effVo2Max, true),
          fmt: (val, r) => `${val.toFixed(2)} L${r.isProjected ? "*" : ""}`
        },
        {
          title: "Højeste FTP / LT2 (Watt)",
          unitLbl: "Watt",
          items: getTopRecords((r) => r.lt2Int, true),
          fmt: (val) => `${Math.round(val)} W`
        },
        {
          title: "Højeste FTP / kg",
          unitLbl: "W/kg",
          items: getTopRecords((r) => r.ftpWkg, true),
          fmt: (val) => `${val.toFixed(2)} W/kg`
        },
        {
          title: "Højeste LT1",
          unitLbl: "Watt",
          items: getTopRecords((r) => r.lt1Int, true),
          fmt: (val) => `${Math.round(val)} W`
        }
      ]
    : [
        {
          title: "Højeste Kondital",
          unitLbl: "ml/kg/min",
          items: getTopRecords((r) => r.effKondital, true),
          fmt: (val, r) => `${val.toFixed(1)}${r.isProjected ? "*" : ""}`
        },
        {
          title: "Højeste VO2max",
          unitLbl: "L O2/min",
          items: getTopRecords((r) => r.effVo2Max, true),
          fmt: (val, r) => `${val.toFixed(2)} L${r.isProjected ? "*" : ""}`
        },
        {
          title: "Højeste LT2 (Tærskel)",
          unitLbl: "km/t · pace",
          items: getTopRecords((r) => r.lt2Int, true),
          fmt: (val) => `${val.toFixed(1)} (${speedToPaceMmSs(val)})`
        },
        {
          title: "Højeste LT1 (Aerob)",
          unitLbl: "km/t · pace",
          items: getTopRecords((r) => r.lt1Int, true),
          fmt: (val) => `${val.toFixed(1)} (${speedToPaceMmSs(val)})`
        },
        {
          title: "Bedste Løbeøkonomi",
          unitLbl: "lavest ml/kg/km",
          items: getTopRecords((r) => r.economy, false),
          fmt: (val) => `${Math.round(val)} ml`
        }
      ];

  const leaderboardsHtml = leaderboardDefs.map((lb) => `
    <div class="toplist-card">
      <div class="toplist-header">
        <span class="toplist-title">${esc(lb.title)}</span>
        <span class="toplist-unit">${esc(lb.unitLbl)}</span>
      </div>
      <div class="toplist-rows">
        ${lb.items.length
          ? lb.items.map(({ r, val }, idx) => `
              <div class="toplist-row jump-test-btn" data-aid="${r.athleteId}" data-tid="${r.test.id}" title="Klik for at åbne ${esc(r.athleteName)} (${esc(r.test.date || "")})">
                <div style="display:flex;align-items:center;gap:7px;min-width:0;">
                  <span class="toplist-rank ${idx === 0 ? "r1" : idx === 1 ? "r2" : idx === 2 ? "r3" : ""}">${idx + 1}</span>
                  <div style="min-width:0;">
                    <div class="toplist-name">${esc(r.athleteName)}</div>
                    <div class="help-text" style="font-size:10px;">${esc(r.test.date || "")}${r.groupTag ? ` · ${esc(r.groupTag)}` : ""}</div>
                  </div>
                </div>
                <span class="toplist-val">${esc(lb.fmt(val, r))}</span>
              </div>`).join("")
          : `<span class="help-text">Ingen målinger endnu</span>`}
      </div>
    </div>
  `).join("");

  // Longitudinal improvement across athletes with >= 2 matching filtered tests
  const byAthleteFiltered = new Map();
  for (const r of filtered) {
    if (!byAthleteFiltered.has(r.athleteId)) byAthleteFiltered.set(r.athleteId, []);
    byAthleteFiltered.get(r.athleteId).push(r);
  }
  const progressRows = [];
  for (const [aid, recs] of byAthleteFiltered.entries()) {
    if (recs.length < 2) continue;
    const ordered = [...recs].sort((a, b) => String(a.test.date || "").localeCompare(String(b.test.date || "")));
    const firstR = ordered[0];
    const lastR = ordered[ordered.length - 1];
    progressRows.push({
      athleteId: aid,
      lastTestId: lastR.test.id,
      name: lastR.athleteName,
      span: `${firstR.test.date || "#1"} → ${lastR.test.date || "#" + ordered.length} (${ordered.length} tests)`,
      k1: firstR.effKondital, k2: lastR.effKondital,
      dKond: firstR.effKondital && lastR.effKondital ? lastR.effKondital - firstR.effKondital : null,
      v1: firstR.effVo2Max, v2: lastR.effVo2Max,
      dVo2: firstR.effVo2Max && lastR.effVo2Max ? lastR.effVo2Max - firstR.effVo2Max : null,
      l1: firstR.lt2Int, l2: lastR.lt2Int,
      dLt2: firstR.lt2Int && lastR.lt2Int ? lastR.lt2Int - firstR.lt2Int : null,
      e1: firstR.economy, e2: lastR.economy,
      dEcon: firstR.economy && lastR.economy ? lastR.economy - firstR.economy : null
    });
  }
  progressRows.sort((a, b) => (b.dKond ?? -99) - (a.dKond ?? -99));

  // Equipment & Tester Comparison breakdown
  const equipGroups = new Map();
  for (const r of filtered) {
    const key = `${r.gasAnalyzer} · ${r.lactateMeter}`;
    if (!equipGroups.has(key)) equipGroups.set(key, []);
    equipGroups.get(key).push(r);
  }
  const equipRowsHtml = Array.from(equipGroups.entries()).map(([eqName, recs]) => {
    const minLacs = recs.map((x) => x.minLac).filter((v) => Number.isFinite(v) && v < 50);
    const maxLacs = recs.map((x) => x.peakLac).filter((v) => typeof v === "number");
    const konds = recs.map((x) => x.effKondital).filter((v) => typeof v === "number");
    const econs = recs.map((x) => x.economy).filter((v) => typeof v === "number");
    return `
      <tr>
        <td><strong>${esc(eqName)}</strong></td>
        <td>${recs.length}</td>
        <td class="mono">${minLacs.length ? meanOf(minLacs).toFixed(2) + " mM" : "–"}</td>
        <td class="mono">${maxLacs.length ? meanOf(maxLacs).toFixed(1) + " mM" : "–"}</td>
        <td class="mono">${konds.length ? meanOf(konds).toFixed(1) + " ml/kg/min" : "–"}</td>
        <td class="mono">${econs.length ? meanOf(econs).toFixed(0) + " " + econUnit : "–"}</td>
      </tr>`;
  }).join("");

  // Sort complete table by chosen metric!
  const sortedRecords = [...filtered].sort((a, b) => {
    if (tableSortBy === "vo2max") return (b.effVo2Max ?? -1) - (a.effVo2Max ?? -1);
    if (tableSortBy === "lt2") return (b.lt2Int ?? -1) - (a.lt2Int ?? -1);
    if (tableSortBy === "lt1") return (b.lt1Int ?? -1) - (a.lt1Int ?? -1);
    if (tableSortBy === "wkg") return (b.ftpWkg ?? -1) - (a.ftpWkg ?? -1);
    if (tableSortBy === "economy") {
      if (isCycling) return (b.economy ?? -1) - (a.economy ?? -1);
      return (a.economy ?? 9999) - (b.economy ?? 9999);
    }
    if (tableSortBy === "date") return String(b.test.date || "").localeCompare(String(a.test.date || ""));
    return (b.effKondital ?? -1) - (a.effKondital ?? -1); // default: highest Kondital first
  });

  container.innerHTML = `
    <div class="card mb-16">
      <div class="card-header">
        <div>
          <h2>📊 Tværgående Laboratorie- &amp; Holdanalyse</h2>
          <p class="card-sub">Top-målinger på kernemetrics, normtal, scatterplots, træningsfremgang og udstyrstjek ud fra din aktuelle filtrering.</p>
        </div>
        <button type="button" id="closeLabPageBtn" class="btn btn-ghost btn-sm" title="Luk tværanalyse">✕</button>
      </div>
      <div class="card-body">
        <!-- Filter Bar -->
        <div class="field-group-row mb-16" style="background:#f8fafc;padding:10px 12px;border-radius:8px;border:1px solid var(--border-color);">
          <div class="compact-field">
            <label for="labModSelect">Disciplin</label>
            <select id="labModSelect" class="compact-input compact-input-med">
              <option value="running" ${modFilter === "running" ? "selected" : ""}>🏃 Løb (km/t)</option>
              <option value="cycling" ${modFilter === "cycling" ? "selected" : ""}>🚴 Cykling (Watt)</option>
            </select>
          </div>
          <div class="compact-field">
            <label for="labSexSelect">Køn</label>
            <select id="labSexSelect" class="compact-input">
              <option value="all" ${sexFilter === "all" ? "selected" : ""}>Alle</option>
              <option value="Mand" ${sexFilter === "Mand" ? "selected" : ""}>Mand</option>
              <option value="Kvinde" ${sexFilter === "Kvinde" ? "selected" : ""}>Kvinde</option>
            </select>
          </div>
          <div class="compact-field">
            <label for="labCatSelect">Kategori</label>
            <select id="labCatSelect" class="compact-input compact-input-med">
              <option value="all">Alle kategorier</option>
              ${Array.from(categoriesSet).filter(Boolean).map((c) => `<option value="${esc(c)}" ${categoryFilter === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
            </select>
          </div>
          <div class="compact-field">
            <label for="labGroupSelect">Gruppe / Tag</label>
            <select id="labGroupSelect" class="compact-input compact-input-med">
              <option value="all">Alle grupper/tags</option>
              ${Array.from(groupsSet).filter(Boolean).map((g) => `<option value="${esc(g)}" ${groupFilter === g ? "selected" : ""}>🏷️ ${esc(g)}</option>`).join("")}
            </select>
          </div>
          <div class="compact-field">
            <label for="labMachineSelect">Iltmaskine</label>
            <select id="labMachineSelect" class="compact-input compact-input-med">
              <option value="all">Alle maskiner</option>
              ${Array.from(machinesSet).map((m) => `<option value="${esc(m)}" ${machineFilter === m ? "selected" : ""}>${esc(m)}</option>`).join("")}
            </select>
          </div>
          <div class="compact-field">
            <label for="labMeterSelect">Laktatmåler</label>
            <select id="labMeterSelect" class="compact-input compact-input-med">
              <option value="all">Alle laktatmålere</option>
              ${Array.from(metersSet).map((m) => `<option value="${esc(m)}" ${meterFilter === m ? "selected" : ""}>${esc(m)}</option>`).join("")}
            </select>
          </div>
          <div class="compact-field">
            <label for="labTesterSelect">Tester</label>
            <select id="labTesterSelect" class="compact-input compact-input-med">
              <option value="all">Alle testere</option>
              ${Array.from(testersSet).map((t) => `<option value="${esc(t)}" ${testerFilter === t ? "selected" : ""}>${esc(t)}</option>`).join("")}
            </select>
          </div>
        </div>

        ${Array.from(groupsSet).filter(Boolean).length ? `
          <div class="filter-chip-bar mb-12" style="align-items:center;">
            <span class="help-text" style="font-weight:700;margin-right:4px;">Klik tag:</span>
            <button type="button" class="filter-chip lab-tag-chip ${groupFilter === "all" ? "active" : ""}" data-tag="all">Alle tags</button>
            ${Array.from(groupsSet).filter(Boolean).map((g) => `
              <button type="button" class="filter-chip lab-tag-chip ${groupFilter === g ? "active" : ""}" data-tag="${esc(g)}">🏷️ ${esc(g)}</button>
            `).join("")}
          </div>
        ` : ""}

        <!-- Cohort KPI Summary -->
        <div class="grid-4col mb-16">
          <div class="field-group-box">
            <div class="field-group-title">Filtrerede tests</div>
            <div style="font-size:20px;font-weight:800;">${filtered.length} tests</div>
            <div class="help-text">${new Set(filtered.map((r) => r.athleteId)).size} unikke udøvere</div>
          </div>
          <div class="field-group-box">
            <div class="field-group-title">Gns. Kondital &amp; VO2max</div>
            <div style="font-size:20px;font-weight:800;color:#0f5c8a;">${avgKond ? avgKond.toFixed(1) + " ml/kg/min" : "–"}</div>
            <div class="help-text">VO2max snit: ${avgVo2 ? avgVo2.toFixed(2) + " L/min" : "–"} · Top: ${kondVals.length ? Math.max(...kondVals).toFixed(1) : "–"}</div>
          </div>
          <div class="field-group-box">
            <div class="field-group-title">Gns. ${isCycling ? "FTP / LT2" : "LT2-hastighed"}</div>
            <div style="font-size:20px;font-weight:800;color:#137a6e;">${avgLt2 ? (isCycling ? Math.round(avgLt2) : avgLt2.toFixed(1)) + " " + unit : "–"}</div>
            <div class="help-text">${lt2Vals.length ? `Top: ${isCycling ? Math.round(Math.max(...lt2Vals)) : Math.max(...lt2Vals).toFixed(1)} ${unit}` : "Ingen LT2 sat"}</div>
          </div>
          <div class="field-group-box">
            <div class="field-group-title">Gns. ${isCycling ? "Effektivitet" : "Løbeøkonomi"}</div>
            <div style="font-size:20px;font-weight:800;">${avgEcon ? (isCycling ? avgEcon.toFixed(1) : Math.round(avgEcon)) + " " + econUnit : "–"}</div>
            <div class="help-text">${econVals.length ? `Bedst: ${isCycling ? Math.max(...econVals).toFixed(1) : Math.round(Math.min(...econVals))} ${econUnit}` : "–"}</div>
          </div>
        </div>

        <!-- TOP MEASUREMENTS / CORE METRICS LEADERBOARDS -->
        <div class="flex-between mb-8">
          <h3 style="font-size:14.5px;margin:0;">🏆 Højeste målinger på kernemetrics (med aktuel filtrering)</h3>
          <label class="toggle-pill-label" title="Vis kun hver persons bedste måling i toplisterne, så samme udøver ikke fylder flere pladser">
            <input type="checkbox" id="labBestPerPersonToggle" ${bestPerPersonOnly ? "checked" : ""} />
            <span>Kun bedste pr. person</span>
          </label>
        </div>
        <div class="toplist-grid mb-16">
          ${leaderboardsHtml}
        </div>

        <!-- Two Cross-Test Scatterplots -->
        <div class="grid-2col mb-16">
          <div class="chart-card">
            <div class="chart-header">
              <h3 class="chart-title">Kondital (ml/kg/min) vs. ${isCycling ? "FTP / LT2 (W)" : "LT2 (km/t)"}</h3>
              <span class="help-text">Over linjen = høj tærskel trods moderat kondital (stærk økonomi / udnyttelse)</span>
            </div>
            ${buildCohortScatterSvg(filtered, {
              xFn: (r) => r.effKondital,
              yFn: (r) => r.lt2Int,
              xLabel: "Kondital (ml/kg/min)",
              yLabel: `LT2 (${unit})`,
              color: "#0f5c8a"
            })}
          </div>

          <div class="chart-card">
            <div class="chart-header">
              <h3 class="chart-title">${isCycling ? "Bruttoeffektivitet (% GE)" : "Løbeøkonomi (ml/kg/km)"} vs. LT2 (${unit})</h3>
              <span class="help-text">${isCycling ? "Højere GE% giver mere watt pr. liter O2" : "Lavere ml/kg/km = mere økonomisk løbestil"}</span>
            </div>
            ${buildCohortScatterSvg(filtered, {
              xFn: (r) => r.economy,
              yFn: (r) => r.lt2Int,
              xLabel: econUnit,
              yLabel: `LT2 (${unit})`,
              color: "#137a6e"
            })}
          </div>
        </div>

        <!-- Longitudinal Progress Table -->
        ${progressRows.length > 0 ? `
          <h3 style="font-size:14px;margin:0 0 8px;">📈 Træningsfremgang (Udøvere med ≥ 2 filtrerede tests)</h3>
          <div class="table-responsive mb-16">
            <table class="data-table">
              <thead>
                <tr><th>Udøver</th><th>Forløb</th><th>Kondital (Før → Nu)</th><th>VO2max (L/min)</th><th>LT2 (${unit})</th><th>Økonomi (${econUnit})</th><th></th></tr>
              </thead>
              <tbody>
                ${progressRows.map((p) => `
                  <tr>
                    <td><strong>${esc(p.name)}</strong></td>
                    <td class="help-text">${esc(p.span)}</td>
                    <td class="mono">${p.k1 ? p.k1.toFixed(1) : "–"} → <strong>${p.k2 ? p.k2.toFixed(1) : "–"}</strong> ${p.dKond !== null ? `<span class="badge ${p.dKond >= 0 ? "badge-success" : "badge-warning"}">${p.dKond >= 0 ? "+" : ""}${p.dKond.toFixed(1)}</span>` : ""}</td>
                    <td class="mono">${p.v1 ? p.v1.toFixed(2) : "–"} → <strong>${p.v2 ? p.v2.toFixed(2) : "–"}</strong> ${p.dVo2 !== null ? `<span class="badge ${p.dVo2 >= 0 ? "badge-success" : "badge-warning"}">${p.dVo2 >= 0 ? "+" : ""}${p.dVo2.toFixed(2)}</span>` : ""}</td>
                    <td class="mono">${p.l1 ? p.l1.toFixed(1) : "–"} → <strong>${p.l2 ? p.l2.toFixed(1) : "–"}</strong> ${p.dLt2 !== null ? `<span class="badge ${p.dLt2 >= 0 ? "badge-success" : "badge-warning"}">${p.dLt2 >= 0 ? "+" : ""}${p.dLt2.toFixed(1)}</span>` : ""}</td>
                    <td class="mono">${p.e1 ? Math.round(p.e1) : "–"} → <strong>${p.e2 ? Math.round(p.e2) : "–"}</strong> ${p.dEcon !== null ? `<span class="badge ${(!isCycling ? p.dEcon <= 0 : p.dEcon >= 0) ? "badge-success" : "badge-neutral"}">${p.dEcon >= 0 ? "+" : ""}${p.dEcon.toFixed(1)}</span>` : ""}</td>
                    <td><button type="button" class="btn btn-ghost btn-xs jump-test-btn" data-aid="${p.athleteId}" data-tid="${p.lastTestId}">Åbn</button></td>
                  </tr>`).join("")}
              </tbody>
            </table>
          </div>
        ` : ""}

        <!-- Complete Ranked Test List with 1-click Sort Buttons across all core metrics -->
        <div class="flex-between mb-8">
          <h3 style="font-size:14px;margin:0;">Alle filtrerede tests (${sortedRecords.length})</h3>
          <div class="sort-pill-bar">
            <span class="help-text">Sortér efter:</span>
            ${[
              { key: "kondital", lbl: "Kondital" },
              { key: "vo2max", lbl: "VO2max (L)" },
              { key: "lt2", lbl: isCycling ? "FTP / LT2 (W)" : "LT2 (km/t)" },
              ...(isCycling ? [{ key: "wkg", lbl: "FTP W/kg" }] : []),
              { key: "lt1", lbl: "LT1" },
              { key: "economy", lbl: isCycling ? "GE %" : "Økonomi" },
              { key: "date", lbl: "Dato" }
            ].map((s) => `<button type="button" class="filter-chip sort-metric-btn ${tableSortBy === s.key ? "active" : ""}" data-sort="${s.key}">${esc(s.lbl)}</button>`).join("")}
          </div>
        </div>
        <div class="table-responsive mb-16">
          <table class="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Udøver</th>
                <th>Dato &amp; Test</th>
                <th>Kondital</th>
                <th>VO2max</th>
                <th>LT1</th>
                <th>${isCycling ? "FTP / LT2" : "LT2"}</th>
                <th>${isCycling ? "W/kg (FTP)" : "Pace (LT2)"}</th>
                <th>Økonomi</th>
                <th>Udstyr &amp; Tester</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${sortedRecords.map((r, idx) => `
                <tr>
                  <td class="mono help-text">${idx + 1}</td>
                  <td><strong>${esc(r.athleteName)}</strong>${r.category ? ` <span class="badge badge-neutral">${esc(r.category)}</span>` : ""}${(r.tagsList || []).map((tg) => ` <span class="badge badge-tag-pill">🏷️ ${esc(tg)}</span>`).join("")}</td>
                  <td>${esc(r.test.date || "–")} · <span class="help-text">${esc(r.test.label)}</span></td>
                  <td class="mono"><strong>${r.effKondital ? r.effKondital.toFixed(1) : "–"}</strong>${r.isProjected ? ' <span class="help-text" title="Estimeret fra submax">(est)</span>' : ""}</td>
                  <td class="mono"><strong>${r.effVo2Max ? r.effVo2Max.toFixed(2) + " L" : "–"}</strong></td>
                  <td class="mono">${r.lt1Int ? (isCycling ? Math.round(r.lt1Int) : r.lt1Int.toFixed(1)) + " " + unit : "–"}</td>
                  <td class="mono"><strong>${r.lt2Int ? (isCycling ? Math.round(r.lt2Int) : r.lt2Int.toFixed(1)) + " " + unit : "–"}</strong></td>
                  <td class="mono">${isCycling ? (r.ftpWkg ? r.ftpWkg.toFixed(2) + " W/kg" : "–") : (r.lt2Int ? speedToPaceMmSs(r.lt2Int) + " /km" : "–")}</td>
                  <td class="mono">${r.economy ? (isCycling ? r.economy.toFixed(1) : Math.round(r.economy)) + " " + econUnit : "–"}</td>
                  <td class="help-text">${esc(r.gasAnalyzer)} · ${esc(r.lactateMeter)}${r.tester && r.tester !== "Ikke angivet" ? ` · 👤 ${esc(r.tester)}` : ""}</td>
                  <td><button type="button" class="btn btn-secondary btn-xs jump-test-btn" data-aid="${r.athleteId}" data-tid="${r.test.id}">Åbn</button></td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>

        <!-- Equipment Bias / Calibration Overview -->
        <h3 style="font-size:14px;margin:0 0 8px;">🔬 Udstyrs- &amp; Måler-sammenligning (for det aktuelle filter)</h3>
        <div class="table-responsive">
          <table class="data-table">
            <thead>
              <tr><th>Udstyrskombination (Maskine · Laktatmåler)</th><th>Antal tests</th><th>Gns. bund-laktat</th><th>Gns. top-laktat</th><th>Gns. Kondital</th><th>Gns. Økonomi</th></tr>
            </thead>
            <tbody>${equipRowsHtml || `<tr><td colspan="6" class="help-text">Ingen data endnu.</td></tr>`}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  document.getElementById("closeLabPageBtn")?.addEventListener("click", onCloseLabPage);

  const emitFilter = (extra = {}) => {
    onFilterChange({
      modality: document.getElementById("labModSelect")?.value || "running",
      sex: document.getElementById("labSexSelect")?.value || "all",
      gasAnalyzer: document.getElementById("labMachineSelect")?.value || "all",
      lactateMeter: document.getElementById("labMeterSelect")?.value || "all",
      tester: document.getElementById("labTesterSelect")?.value || "all",
      category: document.getElementById("labCatSelect")?.value || "all",
      groupTag: document.getElementById("labGroupSelect")?.value || "all",
      bestPerPerson: document.getElementById("labBestPerPersonToggle")?.checked ?? true,
      sortBy: tableSortBy,
      ...extra
    });
  };

  ["labModSelect", "labSexSelect", "labCatSelect", "labGroupSelect", "labMachineSelect", "labMeterSelect", "labTesterSelect", "labBestPerPersonToggle"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", () => emitFilter());
  });

  container.querySelectorAll(".lab-tag-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const clicked = chip.dataset.tag || "all";
      const nextTag = clicked === "all" ? "all" : (groupFilter === clicked ? "all" : clicked);
      onFilterChange({ ...filters, groupTag: nextTag });
    });
  });

  container.querySelectorAll(".sort-metric-btn").forEach((btn) => {
    btn.addEventListener("click", () => emitFilter({ sortBy: btn.dataset.sort }));
  });

  container.querySelectorAll(".jump-test-btn").forEach((btn) => {
    btn.addEventListener("click", () => onOpenAthleteTest(btn.dataset.aid, btn.dataset.tid));
  });
}

function buildCohortScatterSvg(records, { xFn, yFn, xLabel, yLabel, color }) {
  const pts = records
    .map((r) => ({ x: xFn(r), y: yFn(r), label: `${r.athleteName} (${r.test.date?.slice(5) || ""})` }))
    .filter((p) => typeof p.x === "number" && Number.isFinite(p.x) && typeof p.y === "number" && Number.isFinite(p.y));

  if (pts.length < 2) {
    return `<p class="help-text" style="padding:18px 4px;">Kræver mindst 2 tests med både ${esc(xLabel)} og ${esc(yLabel)} for at tegne scatterplot.</p>`;
  }

  const w = 520, h = 230, padL = 44, padR = 20, padT = 18, padB = 34;
  const pw = w - padL - padR, ph = h - padT - padB;
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const minX = Math.min(...xs) * 0.96, maxX = Math.max(...xs) * 1.04;
  const minY = Math.min(...ys) * 0.95, maxY = Math.max(...ys) * 1.05;
  const spanX = maxX - minX || 1, spanY = maxY - minY || 1;

  const xPos = (v) => padL + ((v - minX) / spanX) * pw;
  const yPos = (v) => padT + ph - ((v - minY) / spanY) * ph;

  const n = pts.length;
  const sx = xs.reduce((a, b) => a + b, 0), sy = ys.reduce((a, b) => a + b, 0);
  const sxy = pts.reduce((a, p) => a + p.x * p.y, 0), sxx = xs.reduce((a, x) => a + x * x, 0);
  const denom = n * sxx - sx * sx;
  let trendSvg = "";
  if (Math.abs(denom) > 1e-9) {
    const slope = (n * sxy - sx * sy) / denom;
    const inter = (sy - slope * sx) / n;
    const xA = Math.min(...xs), xB = Math.max(...xs);
    trendSvg = `<line x1="${xPos(xA).toFixed(1)}" y1="${yPos(slope * xA + inter).toFixed(1)}" x2="${xPos(xB).toFixed(1)}" y2="${yPos(slope * xB + inter).toFixed(1)}" stroke="${color}" stroke-width="1.5" stroke-dasharray="4 3" opacity="0.55" />`;
  }

  const grid = [0, 0.5, 1].map((f) => {
    const yy = padT + ph - f * ph;
    const xx = padL + f * pw;
    return `
      <line x1="${padL}" y1="${yy.toFixed(1)}" x2="${w - padR}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" />
      <text x="${padL - 5}" y="${(yy + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#475569">${(minY + f * spanY).toFixed(1)}</text>
      <text x="${xx.toFixed(1)}" y="${h - 10}" text-anchor="middle" font-size="9" fill="#475569">${(minX + f * spanX).toFixed(1)}</text>
    `;
  }).join("");

  const dots = pts.map((p) => {
    const cx = xPos(p.x), cy = yPos(p.y);
    return `
      <g>
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.5" fill="${color}" fill-opacity="0.82" stroke="#fff" stroke-width="1.2">
          <title>${esc(p.label)}: ${p.x.toFixed(1)} / ${p.y.toFixed(1)}</title>
        </circle>
        <text x="${cx.toFixed(1)}" y="${(cy - 6.5).toFixed(1)}" text-anchor="middle" font-size="8.5" fill="#334155">${esc(p.label)}</text>
      </g>`;
  }).join("");

  return `
    <svg viewBox="0 0 ${w} ${h}" class="svg-chart">
      ${grid}
      <line x1="${padL}" y1="${padT + ph}" x2="${w - padR}" y2="${padT + ph}" stroke="#94a3b8" />
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ph}" stroke="#94a3b8" />
      ${trendSvg}
      ${dots}
      <text x="${padL + pw / 2}" y="${h - 1}" text-anchor="middle" font-size="9" font-weight="600" fill="#475569">${esc(xLabel)}</text>
    </svg>`;
}

function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }
