// js/views/lab-analytics-view.js — Cross-athlete & cross-test Lab Analytics with Top-Measurements Leaderboards on Core Metrics, Scatterplots, Progress & Equipment check
import { analyzeTest, speedToPaceMmSs } from "../physiology.js?v=175";
import { parseAthleteTags, isArchivedAthlete, buildHierarchicalTagOptions, tagMatchesFilter, formatTagDisplayLabel } from "../storage.js?v=175";

let _labSearchDebounceTimer = null;

export function renderLabAnalyticsPage({ state, filters = {}, onFilterChange, onToggleInvalidTest, onOpenAthleteTest, onCloseLabPage }) {
  const container = document.getElementById("labPageContent");
  if (!container) return;

  const searchQ = String(filters.search || "").trim().toLowerCase();
  const modFilter = filters.modality || "running";
  const sexFilter = filters.sex || "all";
  const rawMeterFilter = filters.lactateMeter || "all";
  const rawMachineFilter = filters.gasAnalyzer || "all";
  const rawTesterFilter = filters.tester || "all";
  const rawCategoryFilter = filters.category || "all";
  const rawGroupFilter = filters.groupTag || "all";
  const includeArchived = Boolean(filters.includeArchived);
  const bestPerPersonOnly = filters.bestPerPerson !== false; // default true: show each person's best measurement in top lists
  const tableSortBy = filters.sortBy || "kondital"; // 'kondital' | 'vo2max' | 'lt2' | 'lt1' | 'economy' | 'date'
  const labSubTab = filters.subTab === "equipment" ? "equipment" : "cohort";
  const cohortView = filters.cohortView === "charts" ? "charts" : "overview"; // 'overview' | 'charts'
  const chartCohortMetric = filters.chartCohortMetric || "kondital"; // 'kondital' | 'lt2' | 'economy'
  const chartProgMetric = filters.chartProgMetric || "dLt2"; // 'dLt2' | 'dKond' | 'dEcon'
  const chartSexMetric = filters.chartSexMetric || "economy"; // 'economy' | 'kondital' | 'lt2' | 'lt2PctVo2'
  const showInvalidDrawer = Boolean(filters.showInvalidDrawer);
  const eqEconView = filters.eqEconView === "machine" ? "machine" : "date"; // 'date' (default) | 'machine'
  const tableLimit = Number(filters.tableLimit) > 0 ? Number(filters.tableLimit) : 100;
  const outlierLimit = Number(filters.outlierLimit) > 0 ? Number(filters.outlierLimit) : 100;

  // Active outlier flag pills (null = all enabled by default; array of enabled keys when user toggles pills on/off!)
  const ALL_OUTLIER_FLAG_KEYS = ["calibration", "economy", "lac_hop", "hr", "rq"];
  const activeOutlierFlags = Array.isArray(filters.outlierFlags)
    ? filters.outlierFlags
    : ALL_OUTLIER_FLAG_KEYS;

  const allRecords = [];
  const invalidTestsInModality = [];
  const metersSet = new Set();
  const machinesSet = new Set();
  const testersSet = new Set();
  const categoriesSet = new Set();
  const groupsSet = new Set();
  const archivedCount = (state.athletes || []).filter((a) => isArchivedAthlete(a)).length;
  let runCountAll = 0;
  let cycCountAll = 0;

  const hasRawTestData = (t) => {
    if ((t.steps || []).some((s) => Number(s?.intensity) > 0 || Number(s?.vo2Lmin) > 0 || Number(s?.lactate) > 0)) return true;
    if (Number(t.maxData?.vo2Lmin) > 0 || Number(t.maxData?.intensity) > 0) return true;
    if ((t.maxPhase?.steps || []).length > 0) return true;
    if ((t.peakPowerAttempts || []).some((p) => Number(p?.maxWatt) > 0)) return true;
    return false;
  };

  for (const ath of state.athletes || []) {
    if (!includeArchived && isArchivedAthlete(ath)) continue;
    const prof = ath.profile || {};
    const pTags = parseAthleteTags(prof);
    for (const t of ath.tests || []) {
      const eq = t.equipment || {};
      if (t.isInvalidTest) {
        if (t.modality === modFilter) {
          invalidTestsInModality.push({
            athleteId: ath.id,
            athleteName: prof.name || "Udøver",
            test: t,
            gasAnalyzer: String(eq.gasAnalyzer || "").trim() || "Ikke angivet",
            lactateMeter: String(eq.lactateMeter || "").trim() || "Ikke angivet",
            tester: String(eq.tester || "").trim() || "Ikke angivet"
          });
        }
        continue; // Strictly excluded from ALL statistics, leaderboards, scatterplots, QC & outliers!
      }

      // Fast modality skip: only run analyzeTest() on the currently selected discipline!
      if (t.modality !== modFilter) {
        if (hasRawTestData(t)) {
          if (t.modality === "running") runCountAll++;
          else if (t.modality === "cycling") cycCountAll++;
        }
        continue;
      }

      const cleanGas = String(eq.gasAnalyzer || "").trim();
      const cleanMeter = String(eq.lactateMeter || "").trim();
      const cleanTester = String(eq.tester || "").trim();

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

      // Only populate filter options from valid tests in the currently selected discipline!
      if (t.modality === modFilter) {
        if (cleanMeter) metersSet.add(cleanMeter);
        if (cleanGas) machinesSet.add(cleanGas);
        if (cleanTester) testersSet.add(cleanTester);
        if (prof.category && String(prof.category).trim()) categoriesSet.add(String(prof.category).trim());
        for (const tg of pTags) {
          if (tg) groupsSet.add(tg);
        }
      }

      allRecords.push({
        athleteId: ath.id,
        athleteName: prof.name || "Udøver",
        sex: prof.sex || "Mand",
        category: prof.category ? String(prof.category).trim() : "",
        groupTag: pTags.join(", "),
        tagsList: pTags,
        weightKg,
        test: t,
        analysis: an,
        effVo2Max,
        effKondital,
        isProjected: !an.kondital && Boolean(an.deepPhysiology?.projectedKondital),
        lt1Int,
        lt2Int,
        lt2PctVo2: an.lt2?.vo2 && effVo2Max ? (an.lt2.vo2 / effVo2Max) * 100 : null,
        ftpWkg,
        peakSprintW,
        economy: an.meanEconomy || null,
        caloricEcon: an.deepPhysiology?.caloricEconomy?.meanKcalKgKm || null,
        minLac: (an.enrichedSteps || []).reduce((m, s) => (Number.isFinite(Number(s.lactate)) && Number(s.lactate) < m ? Number(s.lactate) : m), Infinity),
        peakLac: an.peakLactate,
        gasAnalyzer: cleanGas || "Ikke angivet",
        lactateMeter: cleanMeter || "Ikke angivet",
        tester: cleanTester || "Ikke angivet"
      });
    }
  }

  const meterFilter = rawMeterFilter !== "all" && !metersSet.has(rawMeterFilter) ? "all" : rawMeterFilter;
  const machineFilter = rawMachineFilter !== "all" && !machinesSet.has(rawMachineFilter) ? "all" : rawMachineFilter;
  const testerFilter = rawTesterFilter !== "all" && !testersSet.has(rawTesterFilter) ? "all" : rawTesterFilter;
  const categoryFilter = rawCategoryFilter !== "all" && !categoriesSet.has(rawCategoryFilter) ? "all" : rawCategoryFilter;
  const labTagOptions = buildHierarchicalTagOptions(allRecords.map((r) => r.tagsList || []));
  const validLabGroupValues = new Set(labTagOptions.map((o) => o.value));
  const groupFilter = rawGroupFilter !== "all" && !validLabGroupValues.has(rawGroupFilter) ? "all" : rawGroupFilter;

  if (modFilter === "running") runCountAll = allRecords.length;
  else if (modFilter === "cycling") cycCountAll = allRecords.length;

  const filtered = allRecords.filter((r) => {
    if (r.test.modality !== modFilter) return false;
    if (sexFilter !== "all" && r.sex !== sexFilter) return false;
    if (meterFilter !== "all" && r.lactateMeter !== meterFilter) return false;
    if (machineFilter !== "all" && r.gasAnalyzer !== machineFilter) return false;
    if (testerFilter !== "all" && r.tester !== testerFilter) return false;
    if (categoryFilter !== "all" && r.category !== categoryFilter) return false;
    if (!tagMatchesFilter(r.tagsList || [], groupFilter)) return false;
    if (searchQ) {
      const hay = `${r.athleteName} ${r.test.label || ""} ${r.category} ${(r.tagsList || []).join(" ")} ${r.gasAnalyzer} ${r.lactateMeter} ${r.tester} ${r.test.date || ""}`.toLowerCase();
      if (!hay.includes(searchQ)) return false;
    }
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

  // Build core metric leaderboards tailored to Running vs. Cycling (natural physiological order: LT1 -> LT2!)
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
          title: "Højeste LT1 (Aerob)",
          unitLbl: "Watt",
          items: getTopRecords((r) => r.lt1Int, true),
          fmt: (val) => `${Math.round(val)} W`
        },
        {
          title: "Højeste FTP / LT2",
          unitLbl: "Watt",
          items: getTopRecords((r) => r.lt2Int, true),
          fmt: (val) => `${Math.round(val)} W`
        },
        {
          title: "Højeste FTP / kg",
          unitLbl: "W/kg",
          items: getTopRecords((r) => r.ftpWkg, true),
          fmt: (val) => `${val.toFixed(2)} W/kg`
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
          title: "Højeste LT1 (Aerob)",
          unitLbl: "km/t",
          items: getTopRecords((r) => r.lt1Int, true),
          fmt: (val) => `${val.toFixed(1)}`,
          subFmt: (val) => `${speedToPaceMmSs(val)}/km`
        },
        {
          title: "Højeste LT2 (Tærskel)",
          unitLbl: "km/t",
          items: getTopRecords((r) => r.lt2Int, true),
          fmt: (val) => `${val.toFixed(1)}`,
          subFmt: (val) => `${speedToPaceMmSs(val)}/km`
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
              <div class="toplist-row jump-test-btn" data-aid="${r.athleteId}" data-tid="${r.test.id}" title="Klik for at åbne ${esc(r.athleteName)} (${esc(r.test.date || "")})${lb.subFmt ? ` · Pace ${lb.subFmt(val)}` : ""}">
                <div style="display:flex;align-items:center;gap:7px;min-width:0;flex:1;">
                  <span class="toplist-rank ${idx === 0 ? "r1" : idx === 1 ? "r2" : idx === 2 ? "r3" : ""}">${idx + 1}</span>
                  <div style="min-width:0;flex:1;">
                    <div class="toplist-name">${esc(r.athleteName)}</div>
                    <div class="help-text" style="font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(r.test.date || "")}${r.groupTag ? ` · ${esc(r.groupTag)}` : ""}</div>
                  </div>
                </div>
                <div class="toplist-val-stack">
                  <span class="toplist-val">${esc(lb.fmt(val, r))}</span>
                  ${lb.subFmt ? `<span class="toplist-subval">${esc(lb.subFmt(val))}</span>` : ""}
                </div>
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
    const ordered = [...recs].sort((a, b) => {
      const dc = String(a.test.date || "").localeCompare(String(b.test.date || ""));
      return dc !== 0 ? dc : (Number(a.test.testNumber) || 0) - (Number(b.test.testNumber) || 0);
    });
    const firstR = ordered[0];
    const lastR = ordered[ordered.length - 1];
    progressRows.push({
      athleteId: aid,
      lastTestId: lastR.test.id,
      name: lastR.athleteName,
      sex: lastR.sex,
      groupTag: lastR.groupTag,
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

  const hasLabActiveFilters = Boolean(
    searchQ ||
    sexFilter !== "all" ||
    categoryFilter !== "all" ||
    groupFilter !== "all" ||
    machineFilter !== "all" ||
    meterFilter !== "all" ||
    testerFilter !== "all"
  );

  container.innerHTML = `
    <!-- Single-Row Sticky Unified Filter Bar (docks cleanly below sticky topbar!) -->
    <div class="sticky-hub-deck mb-12">
      <div class="hub-filter-bar-card">
        <div class="hub-filter-row">
          <input
            id="labSearchInput"
            type="text"
            class="compact-input hub-search-inp"
            value="${esc(filters.search || "")}"
            placeholder="Søg udøver, test, tag..."
            aria-label="Søg i tværanalyse"
          />

          <div class="filter-chip-bar" role="group" aria-label="Vælg disciplin">
            <button type="button" class="filter-chip lab-mod-chip ${modFilter === "running" ? "active" : ""}" data-mod="running">🏃 Løb (${runCountAll})</button>
            <button type="button" class="filter-chip lab-mod-chip ${modFilter === "cycling" ? "active" : ""}" data-mod="cycling">🚴 Cykel (${cycCountAll})</button>
          </div>

          <select id="labSexSelect" class="compact-input hub-sel-xs" title="Filtrér på køn">
            <option value="all" ${sexFilter === "all" ? "selected" : ""}>Køn: Alle</option>
            <option value="Mand" ${sexFilter === "Mand" ? "selected" : ""}>♂ Mand</option>
            <option value="Kvinde" ${sexFilter === "Kvinde" ? "selected" : ""}>♀ Kvinde</option>
          </select>

          <select id="labCatSelect" class="compact-input hub-sel-sm" title="Filtrér på kategori">
            <option value="all">Alle kategorier</option>
            ${Array.from(categoriesSet).filter(Boolean).map((c) => `<option value="${esc(c)}" ${categoryFilter === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
          </select>

          <select id="labGroupSelect" class="compact-input hub-sel-sm" title="Filtrér på tag / gruppe (inkl. under-tags)">
            <option value="all">🏷️ Alle tags</option>
            ${labTagOptions.map((o) => `<option value="${esc(o.value)}" ${groupFilter === o.value ? "selected" : ""}>${esc(o.label)}</option>`).join("")}
          </select>

          <select id="labMachineSelect" class="compact-input hub-sel-sm" title="Filtrér på iltmaskine">
            <option value="all">🫁 Alle iltmaskiner</option>
            ${Array.from(machinesSet).map((m) => `<option value="${esc(m)}" ${machineFilter === m ? "selected" : ""}>🫁 ${esc(m)}</option>`).join("")}
          </select>

          <select id="labMeterSelect" class="compact-input hub-sel-sm" title="Filtrér på laktatmåler">
            <option value="all">🩸 Alle laktatmålere</option>
            ${Array.from(metersSet).map((m) => `<option value="${esc(m)}" ${meterFilter === m ? "selected" : ""}>🩸 ${esc(m)}</option>`).join("")}
          </select>

          <select id="labTesterSelect" class="compact-input hub-sel-sm" title="Filtrér på tester">
            <option value="all">👤 Alle testere</option>
            ${Array.from(testersSet).map((t) => `<option value="${esc(t)}" ${testerFilter === t ? "selected" : ""}>👤 ${esc(t)}</option>`).join("")}
          </select>

          <div class="hub-filter-right">
            ${archivedCount > 0 ? `
              <label class="hub-arch-chk" title="Inkludér arkiverede udøvere">
                <input type="checkbox" id="labIncludeArchivedToggle" ${includeArchived ? "checked" : ""} />
                <span>Arkiv (${archivedCount})</span>
              </label>` : ""}
            ${invalidTestsInModality.length > 0 ? `
              <button type="button" id="labToggleInvalidDrawerBtn" class="invalid-excluded-count-pill ${showInvalidDrawer ? "active" : ""}" title="Vis/administrér tests markeret som dårlige">
                🚫 ${invalidTestsInModality.length} udeladt ${showInvalidDrawer ? "▴" : "▾"}
              </button>` : ""}
            ${hasLabActiveFilters ? `<button type="button" id="labResetFiltersBtn" class="btn btn-ghost btn-xs" title="Nulstil søgning og filtre">↺ Nulstil</button>` : ""}
            <button type="button" id="closeLabPageBtn" class="btn btn-ghost btn-xs hub-close-x" title="Luk og gå tilbage til udøver">✕</button>
          </div>
        </div>
      </div>
    </div>

    ${showInvalidDrawer && invalidTestsInModality.length > 0 ? `
      <div class="invalid-drawer-card mb-12">
        <div class="flex-between mb-6" style="gap:8px;flex-wrap:wrap;">
          <strong style="font-size:12.5px;color:#7f1d1d;">🚫 Udeladte dårlige tests i ${isCycling ? "Cykling" : "Løb"} (${invalidTestsInModality.length}) — tæller ikke med i statistik, grafer eller outliers</strong>
        </div>
        <div style="display:flex;flex-direction:column;gap:5px;">
          ${invalidTestsInModality.map((it) => `
            <div class="invalid-drawer-row">
              <div style="font-size:12px;">
                <strong>${esc(it.athleteName)}</strong> · <span style="color:#0f5c8a;font-weight:600;">${esc(it.test.label || "Test")}</span>
                <span class="help-text mono">(${esc(it.test.date || "–")}) · ${esc(it.gasAnalyzer)} · ${esc(it.tester)}</span>
              </div>
              <div class="btn-group">
                <button type="button" class="btn btn-ghost btn-xs jump-test-btn" data-aid="${esc(it.athleteId)}" data-tid="${esc(it.test.id)}">Åbn test</button>
                ${typeof onToggleInvalidTest === "function" ? `<button type="button" class="btn btn-secondary btn-xs lab-restore-invalid-btn" data-aid="${esc(it.athleteId)}" data-tid="${esc(it.test.id)}">↺ Gendan som gyldig</button>` : ""}
              </div>
            </div>
          `).join("")}
        </div>
      </div>
    ` : ""}

    <div class="card mb-16">
      <div class="card-body">
        ${labSubTab === "equipment" ? buildEquipmentQcViewHtml(filtered, { isCycling, modFilter, eqEconView, outlierLimit, activeOutlierFlags, canToggleInvalid: typeof onToggleInvalidTest === "function" }) : `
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

        <!-- Inner Sub-Tab Switcher inside Tværanalyse -->
        <div class="lab-cohort-subnav-bar mb-16">
          <div class="lab-cohort-tabs" role="tablist" aria-label="Vælg visning i Tværanalyse">
            <button type="button" class="lab-cohort-tab-btn ${cohortView === "overview" ? "active" : ""}" data-cview="overview">
              🏆 Toplister, Fremgang &amp; Tabel
            </button>
            <button type="button" class="lab-cohort-tab-btn ${cohortView === "charts" ? "active" : ""}" data-cview="charts">
              📊 Visuelle Grafer &amp; Indsigter
            </button>
          </div>
          <label class="toggle-pill-label" title="Brug kun hver persons bedste test i toplister og tværsnits-grafer, så udøvere med 2-5 tests ikke tæller flere gange">
            <input type="checkbox" id="labBestPerPersonToggle" ${bestPerPersonOnly ? "checked" : ""} />
            <span>Kun bedste pr. person</span>
          </label>
        </div>

        ${cohortView === "charts" ? buildCohortVisualInsightsHtml(filtered, progressRows, {
          isCycling,
          unit,
          econUnit,
          bestPerPersonOnly,
          chartCohortMetric,
          chartProgMetric,
          chartSexMetric
        }) : `
        <!-- TOP MEASUREMENTS / CORE METRICS LEADERBOARDS -->
        <div class="flex-between mb-8">
          <h3 style="font-size:14.5px;margin:0;">🏆 Højeste målinger på kernemetrics (med aktuel filtrering)</h3>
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

        <!-- Complete Ranked Test List with 1-click Sort Buttons + Batch CSV / Print Actions -->
        <div class="flex-between mb-8" style="gap:8px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <h3 style="font-size:14px;margin:0;">Alle filtrerede tests (${sortedRecords.length})</h3>
            ${sortedRecords.length > 0 ? `
              <button type="button" id="labExportCohortCsvBtn" class="btn btn-secondary btn-xs no-print" title="Download de ${sortedRecords.length} filtrerede tests som semikolon-separeret CSV klar til dansk Excel">⬇️ Eksportér CSV (Excel)</button>
              <button type="button" id="labBatchPrintReportsBtn" class="btn btn-secondary btn-xs no-print" title="Udskriv eller gem samlet PDF med feedbackark for alle ${sortedRecords.length} tests i det aktuelle filter">🖨️ Udskriv feedbackark (${sortedRecords.length})</button>
            ` : ""}
          </div>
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
              ${sortedRecords.slice(0, tableLimit).map((r, idx) => `
                <tr>
                  <td class="mono help-text">${idx + 1}</td>
                  <td><strong>${esc(r.athleteName)}</strong>${r.category ? ` <span class="badge badge-neutral">${esc(r.category)}</span>` : ""}${(r.tagsList || []).map((tg) => ` <span class="badge badge-tag-pill" title="${esc(tg)}">🏷️ ${esc(formatTagDisplayLabel(tg))}</span>`).join("")}</td>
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
          ${sortedRecords.length > tableLimit ? `
            <div style="display:flex;align-items:center;justify-content:center;gap:10px;padding:12px 8px;">
              <span class="help-text">Viser ${tableLimit} af ${sortedRecords.length} tests</span>
              <button type="button" class="btn btn-secondary btn-xs" id="labTableShowMoreBtn">Vis 100 flere</button>
              <button type="button" class="btn btn-ghost btn-xs" id="labTableShowAllBtn">Vis alle (${sortedRecords.length})</button>
            </div>
          ` : ""}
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
        `}
        `}
      </div>
    </div>
  `;

  const topCountEl = document.getElementById("topbarHubCountPill");
  if (topCountEl) {
    topCountEl.textContent = `${filtered.length} ${filtered.length === 1 ? "test" : "tests"}`;
    topCountEl.classList.remove("hidden");
  }

  document.getElementById("closeLabPageBtn")?.addEventListener("click", onCloseLabPage);

  const emitFilter = (extra = {}, caretPos = null) => {
    onFilterChange({
      search: document.getElementById("labSearchInput")?.value ?? (filters.search || ""),
      modality: modFilter,
      sex: document.getElementById("labSexSelect")?.value || "all",
      gasAnalyzer: document.getElementById("labMachineSelect")?.value || "all",
      lactateMeter: document.getElementById("labMeterSelect")?.value || "all",
      tester: document.getElementById("labTesterSelect")?.value || "all",
      category: document.getElementById("labCatSelect")?.value || "all",
      groupTag: document.getElementById("labGroupSelect")?.value || "all",
      includeArchived: document.getElementById("labIncludeArchivedToggle")?.checked ?? includeArchived,
      bestPerPerson: document.getElementById("labBestPerPersonToggle")?.checked ?? bestPerPersonOnly,
      sortBy: tableSortBy,
      subTab: labSubTab,
      cohortView,
      chartCohortMetric,
      chartProgMetric,
      chartSexMetric,
      outlierFlags: activeOutlierFlags,
      showInvalidDrawer,
      eqEconView,
      tableLimit: 100,
      outlierLimit: 100,
      ...extra
    }, caretPos);
  };

  document.getElementById("labSearchInput")?.addEventListener("input", (e) => {
    const val = e.target.value;
    const pos = e.target.selectionStart;
    if (_labSearchDebounceTimer) clearTimeout(_labSearchDebounceTimer);
    _labSearchDebounceTimer = setTimeout(() => {
      _labSearchDebounceTimer = null;
      emitFilter({ search: val }, pos);
    }, 150);
  });

  document.getElementById("labExportCohortCsvBtn")?.addEventListener("click", () => {
    if (!sortedRecords.length) return;
    const fmtDk = (val, dec = 1) => (typeof val === "number" && Number.isFinite(val) ? val.toFixed(dec).replace(".", ",") : "");
    const csvEsc = (v) => {
      const s = String(v ?? "").replace(/\r?\n/g, " ").trim();
      return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const headers = isCycling
      ? ["Nr", "Udøver", "Køn", "Kategori", "Tags", "Dato", "Test", "Vægt (kg)", "Kondital (mL/kg/min)", "Estimeret", "VO2max (L/min)", "Maxpuls (bpm)", "Slut-laktat (mM)", "LT1 (W)", "FTP / LT2 (W)", "FTP (W/kg)", "Peak Sprint (W)", "GE (%)", "Iltmaskine", "Laktatmåler", "Tester"]
      : ["Nr", "Udøver", "Køn", "Kategori", "Tags", "Dato", "Test", "Vægt (kg)", "Kondital (mL/kg/min)", "Estimeret", "VO2max (L/min)", "Maxpuls (bpm)", "Slut-laktat (mM)", "LT1 (km/t)", "LT2 (km/t)", "LT2 Pace (min/km)", "Løbeøkonomi (mL/kg/km)", "Kalorisk økonomi (kcal/kg/km)", "Iltmaskine", "Laktatmåler", "Tester"];
    const lines = [headers.map(csvEsc).join(";")];
    sortedRecords.forEach((r, idx) => {
      const maxHrVal = r.analysis?.maxHrSource === "Målt maxpuls" ? r.analysis.maxHr : (r.test?.sessionMetrics?.measuredMaxHr || null);
      const tagStr = (r.tagsList || []).map((t) => formatTagDisplayLabel(t)).join(", ");
      const row = isCycling
        ? [
            idx + 1, r.athleteName, r.sex, r.category, tagStr, r.test.date || "", r.test.label || "",
            fmtDk(r.weightKg, 1), fmtDk(r.effKondital, 1), r.isProjected ? "Ja" : "Nej", fmtDk(r.effVo2Max, 2),
            maxHrVal ? Math.round(maxHrVal) : "", fmtDk(r.peakLac, 1),
            r.lt1Int ? Math.round(r.lt1Int) : "", r.lt2Int ? Math.round(r.lt2Int) : "", fmtDk(r.ftpWkg, 2),
            r.peakSprintW ? Math.round(r.peakSprintW) : "", fmtDk(r.economy, 1),
            r.gasAnalyzer, r.lactateMeter, r.tester
          ]
        : [
            idx + 1, r.athleteName, r.sex, r.category, tagStr, r.test.date || "", r.test.label || "",
            fmtDk(r.weightKg, 1), fmtDk(r.effKondital, 1), r.isProjected ? "Ja" : "Nej", fmtDk(r.effVo2Max, 2),
            maxHrVal ? Math.round(maxHrVal) : "", fmtDk(r.peakLac, 1),
            fmtDk(r.lt1Int, 1), fmtDk(r.lt2Int, 1), r.lt2Int ? speedToPaceMmSs(r.lt2Int) : "",
            r.economy ? Math.round(r.economy) : "", fmtDk(r.caloricEcon, 2),
            r.gasAnalyzer, r.lactateMeter, r.tester
          ];
      lines.push(row.map(csvEsc).join(";"));
    });
    const csvContent = "\uFEFF" + lines.join("\r\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const tagSlug = groupFilter !== "all" ? groupFilter.toLowerCase().replace(/[^a-z0-9æøå]+/gi, "-").replace(/^-|-$/g, "") : modFilter;
    const a = document.createElement("a");
    a.href = url;
    a.download = `vo2-hold-eksport-${tagSlug || "alle"}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1800);
  });

  document.getElementById("labBatchPrintReportsBtn")?.addEventListener("click", () => {
    if (!sortedRecords.length || typeof onBatchPrintReports !== "function") return;
    if (sortedRecords.length > 40 && !confirm(`Du er ved at klargøre ${sortedRecords.length} feedbackark til samlet udskrift / PDF. Fortsæt?`)) {
      return;
    }
    onBatchPrintReports(sortedRecords);
  });

  document.getElementById("labTableShowMoreBtn")?.addEventListener("click", () => {
    emitFilter({ tableLimit: tableLimit + 100 });
  });
  document.getElementById("labTableShowAllBtn")?.addEventListener("click", () => {
    emitFilter({ tableLimit: sortedRecords.length });
  });
  document.getElementById("labOutlierShowMoreBtn")?.addEventListener("click", () => {
    emitFilter({ outlierLimit: outlierLimit + 100 });
  });
  document.getElementById("labOutlierShowAllBtn")?.addEventListener("click", () => {
    emitFilter({ outlierLimit: 99999 });
  });
  container.querySelectorAll(".eq-econ-view-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextV = btn.dataset.eqview === "machine" ? "machine" : "date";
      if (nextV !== eqEconView) emitFilter({ eqEconView: nextV, outlierLimit });
    });
  });

  container.querySelectorAll(".lab-mod-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const nextMod = chip.dataset.mod === "cycling" ? "cycling" : "running";
      if (nextMod === modFilter) return;
      emitFilter({ modality: nextMod });
    });
  });

  document.getElementById("labResetFiltersBtn")?.addEventListener("click", () => {
    emitFilter({
      search: "",
      sex: "all",
      category: "all",
      groupTag: "all",
      gasAnalyzer: "all",
      lactateMeter: "all",
      tester: "all"
    });
  });

  ["labSexSelect", "labCatSelect", "labGroupSelect", "labMachineSelect", "labMeterSelect", "labTesterSelect", "labBestPerPersonToggle", "labIncludeArchivedToggle"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", () => emitFilter());
  });

  container.querySelectorAll(".lab-tag-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const clicked = chip.dataset.tag || "all";
      const nextTag = clicked === "all" ? "all" : (groupFilter === clicked ? "all" : clicked);
      onFilterChange({ ...filters, groupTag: nextTag });
    });
  });

  container.querySelectorAll(".lab-subtab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextTab = btn.dataset.labtab === "equipment" ? "equipment" : "cohort";
      if (nextTab === labSubTab) return;
      emitFilter({ subTab: nextTab });
    });
  });

  container.querySelectorAll(".sort-metric-btn").forEach((btn) => {
    btn.addEventListener("click", () => emitFilter({ sortBy: btn.dataset.sort }));
  });

  container.querySelectorAll(".lab-cohort-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const v = btn.dataset.cview === "charts" ? "charts" : "overview";
      if (v !== cohortView) emitFilter({ cohortView: v });
    });
  });

  container.querySelectorAll(".lab-chart-metric-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.ctarget;
      const val = btn.dataset.cval;
      if (target && val) emitFilter({ [target]: val });
    });
  });

  document.getElementById("labToggleInvalidDrawerBtn")?.addEventListener("click", () => {
    emitFilter({ showInvalidDrawer: !showInvalidDrawer });
  });

  if (typeof onToggleInvalidTest === "function") {
    container.querySelectorAll(".lab-restore-invalid-btn").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        onToggleInvalidTest(btn.dataset.aid, btn.dataset.tid, false);
      });
    });
    container.querySelectorAll(".lab-mark-invalid-btn").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        onToggleInvalidTest(btn.dataset.aid, btn.dataset.tid, true);
      });
    });
  }

  container.querySelectorAll(".outlier-flag-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      const fk = pill.dataset.fkey;
      if (fk === "all") {
        emitFilter({ outlierFlags: ALL_OUTLIER_FLAG_KEYS });
        return;
      }
      // If all 5 were active and user clicks one specific pill, solo-focus that pill first?
      // Wait: user asked "filtrere på fejlmeddelelserne, så man kan slå dem til og fra med en lille pill"!
      // Let's support true toggle ON/OFF per pill (with an "Alle" reset pill alongside)!
      const setNow = new Set(activeOutlierFlags);
      if (setNow.has(fk)) {
        setNow.delete(fk);
      } else {
        setNow.add(fk);
      }
      emitFilter({ outlierFlags: Array.from(setNow) });
    });
  });

  // Floating instant hover tooltip & click-to-open on Scatterplot dots (event-delegated: 4 listeners per chart instead of 4 * N!)
  container.querySelectorAll(".cohort-scatter-wrap").forEach((wrap) => {
    const tip = wrap.querySelector(".scatter-hover-tooltip");
    let activeDot = null;
    wrap.addEventListener("pointerover", (e) => {
      const dot = e.target.closest?.(".scatter-dot-hit");
      if (!dot || !tip) return;
      if (dot !== activeDot) {
        activeDot = dot;
        tip.innerHTML = `<strong>${esc(dot.dataset.name || "")}</strong><div class="mono" style="font-size:10.5px;opacity:0.92;">${esc(dot.dataset.sub || "")}</div>`;
      }
      tip.classList.remove("hidden");
    });
    wrap.addEventListener("pointermove", (e) => {
      if (!tip || !activeDot || tip.classList.contains("hidden")) return;
      const dot = e.target.closest?.(".scatter-dot-hit");
      if (!dot) {
        activeDot = null;
        tip.classList.add("hidden");
        return;
      }
      const rect = wrap.getBoundingClientRect();
      const x = Math.min(rect.width - 150, Math.max(8, e.clientX - rect.left + 12));
      const y = Math.max(6, e.clientY - rect.top - 42);
      tip.style.left = `${x}px`;
      tip.style.top = `${y}px`;
    });
    wrap.addEventListener("pointerleave", () => {
      activeDot = null;
      tip?.classList.add("hidden");
    });
    wrap.addEventListener("click", (e) => {
      const dot = e.target.closest?.(".scatter-dot-hit");
      if (dot?.dataset.aid && dot?.dataset.tid) {
        onOpenAthleteTest(dot.dataset.aid, dot.dataset.tid);
      }
    });
  });

  container._onOpenAthleteTest = onOpenAthleteTest;
  if (!container._jumpDelegatedBound) {
    container._jumpDelegatedBound = true;
    container.addEventListener("click", (e) => {
      const btn = e.target.closest?.(".jump-test-btn");
      if (btn && container.contains(btn) && typeof container._onOpenAthleteTest === "function") {
        container._onOpenAthleteTest(btn.dataset.aid, btn.dataset.tid);
      }
    });
  }
}

function buildCohortScatterSvg(records, { xFn, yFn, xLabel, yLabel, color }) {
  const pts = records
    .map((r) => ({
      x: xFn(r),
      y: yFn(r),
      athleteId: r.athleteId,
      testId: r.test.id,
      name: `${r.athleteName}${r.test.date ? ` (${r.test.date})` : ""}`,
      sub: `${xLabel.split(" ")[0]}: ${typeof xFn(r) === "number" ? xFn(r).toFixed(1) : "–"} · ${yLabel}: ${typeof yFn(r) === "number" ? yFn(r).toFixed(1) : "–"}`
    }))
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
    trendSvg = `<line x1="${xPos(xA).toFixed(1)}" y1="${yPos(slope * xA + inter).toFixed(1)}" x2="${xPos(xB).toFixed(1)}" y2="${yPos(slope * xB + inter).toFixed(1)}" stroke="${color}" stroke-width="1.6" stroke-dasharray="4 3" opacity="0.55" />`;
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

  // Clean dots ONLY (no permanent text clutter!) — hover reveals crisp tooltip & click opens test!
  const dots = pts.map((p) => {
    const cx = xPos(p.x), cy = yPos(p.y);
    return `
      <g class="scatter-dot-hit" data-aid="${esc(p.athleteId)}" data-tid="${esc(p.testId)}" data-name="${esc(p.name)}" data-sub="${esc(p.sub)}" style="cursor:pointer;">
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10" fill="transparent" />
        <circle class="scatter-dot-vis" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.8" fill="${color}" fill-opacity="0.84" stroke="#ffffff" stroke-width="1.4">
          <title>${esc(p.name)} — ${esc(p.sub)}</title>
        </circle>
      </g>`;
  }).join("");

  return `
    <div class="cohort-scatter-wrap" style="position:relative;">
      <svg viewBox="0 0 ${w} ${h}" class="svg-chart">
        ${grid}
        <line x1="${padL}" y1="${padT + ph}" x2="${w - padR}" y2="${padT + ph}" stroke="#94a3b8" />
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ph}" stroke="#94a3b8" />
        ${trendSvg}
        ${dots}
        <text x="${padL + pw / 2}" y="${h - 1}" text-anchor="middle" font-size="9" font-weight="600" fill="#475569">${esc(xLabel)}</text>
      </svg>
      <div class="scatter-hover-tooltip hidden" role="tooltip"></div>
    </div>`;
}

function medianNum(arr) {
  const clean = (arr || []).filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (!clean.length) return null;
  const m = Math.floor(clean.length / 2);
  return clean.length % 2 === 1 ? clean[m] : (clean[m - 1] + clean[m]) / 2;
}

function computeLactateStepStats(analysis) {
  const steps = (analysis?.enrichedSteps || []).filter(
    (s) => Number.isFinite(Number(s.lactate)) && Number(s.lactate) > 0
  );
  if (!steps.length) {
    return { firstLac: null, minLac: null, peakLac: analysis?.peakLactate ?? null, hasMidDrop: false, hasHighBase: false };
  }
  const lacs = steps.map((s) => Number(s.lactate));
  const firstLac = lacs[0];
  const minLac = Math.min(...lacs);
  let hasMidDrop = false;
  for (let i = 2; i < lacs.length; i++) {
    if (lacs[i] - lacs[i - 1] < -0.6) {
      hasMidDrop = true;
      break;
    }
  }
  const hasHighBase = !analysis?.isPureMaxTest && steps.length >= 3 && minLac > 2.9;
  return {
    firstLac,
    minLac,
    peakLac: analysis?.peakLactate ?? Math.max(...lacs),
    hasMidDrop,
    hasHighBase
  };
}

function computeSteadyStateHighCv(analysis) {
  if (analysis?.isPureMaxTest) return false;
  const steps = analysis?.enrichedSteps || [];
  return steps.some((s) => !s.isIncomplete && typeof s.vo2CvPct === "number" && s.vo2CvPct > 5.0);
}

function buildEquipmentEconomyTimelineSvg(qcRecords, { isCycling, eqEconView = "date" }) {
  const ptsRaw = qcRecords
    .filter((r) => typeof r.economy === "number" && Number.isFinite(r.economy))
    .map((r) => {
      const dStr = String(r.test?.date || "").trim();
      const ts = /^\d{4}-\d{2}-\d{2}/.test(dStr) ? Date.parse(dStr.slice(0, 10) + "T12:00:00Z") : NaN;
      const calAnom = Boolean(r.analysis?.dataDiagnostics?.calibrationAnomaly?.hasAnomaly);
      const econWarn = isCycling
        ? (r.economy < 18.8 || r.economy > 25.5)
        : (r.economy < 170 || r.economy > 238);
      return {
        r,
        econ: r.economy,
        dateStr: dStr || "Ukendt dato",
        ts: Number.isFinite(ts) ? ts : null,
        machine: r.gasAnalyzer || "Ikke angivet",
        isFlagged: calAnom || econWarn
      };
    });

  if (ptsRaw.length === 0) {
    return `<div class="help-text" style="padding:14px 4px;">Ingen tests i det aktuelle filter har registreret ${isCycling ? "bruttoeffektivitet (% GE)" : "løbeøkonomi (ml/kg/km)"}.</div>`;
  }

  // Sort strictly chronologically by date (undated at the very end)
  ptsRaw.sort((a, b) => {
    if (a.ts !== null && b.ts !== null) return a.ts - b.ts;
    if (a.ts !== null) return -1;
    if (b.ts !== null) return 1;
    return String(a.r.athleteName || "").localeCompare(String(b.r.athleteName || ""), "da");
  });

  // Machine color palette (distinct, clean, high-contrast)
  const PALETTE = ["#0f5c8a", "#137a6e", "#d97706", "#7c3aed", "#0284c7", "#059669", "#c026d3", "#475569"];
  const machines = Array.from(new Set(ptsRaw.map((p) => p.machine)));
  const machineColor = new Map();
  machines.forEach((m, idx) => machineColor.set(m, PALETTE[idx % PALETTE.length]));

  const W = 860, H = 310;
  const padL = 56, padR = 24, padT = 22, padB = 46;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  // Normal reference & warning bands
  const normLo = isCycling ? 19.5 : 185;
  const normHi = isCycling ? 24.0 : 220;
  const warnLo = isCycling ? 18.8 : 170;
  const warnHi = isCycling ? 25.5 : 238;

  const econVals = ptsRaw.map((p) => p.econ);
  const rawMinY = Math.min(...econVals, warnLo);
  const rawMaxY = Math.max(...econVals, warnHi);
  const ySpan = Math.max(isCycling ? 4 : 30, rawMaxY - rawMinY);
  const minY = isCycling ? Math.max(8, Math.floor(rawMinY - ySpan * 0.08)) : Math.max(100, Math.floor((rawMinY - ySpan * 0.08) / 5) * 5);
  const maxY = isCycling ? Math.ceil(rawMaxY + ySpan * 0.08) : Math.ceil((rawMaxY + ySpan * 0.08) / 5) * 5;
  const sy = (v) => padT + plotH - ((v - minY) / Math.max(1e-6, maxY - minY)) * plotH;

  // Y gridlines (5 ticks)
  const yTicks = [];
  for (let i = 0; i <= 4; i++) {
    const v = minY + (i / 4) * (maxY - minY);
    yTicks.push(v);
  }
  const yGridHtml = yTicks.map((v) => {
    const py = sy(v);
    const lbl = isCycling ? `${v.toFixed(1)}%` : `${Math.round(v)}`;
    return `
      <line x1="${padL}" y1="${py.toFixed(1)}" x2="${W - padR}" y2="${py.toFixed(1)}" stroke="#e2e8f0" stroke-width="1" />
      <text x="${padL - 8}" y="${(py + 3.5).toFixed(1)}" text-anchor="end" font-size="10.5" fill="#64748b" class="mono">${lbl}</text>`;
  }).join("");

  // Normal shaded band & warning dashed lines
  const yNormTop = sy(Math.min(maxY, normHi));
  const yNormBot = sy(Math.max(minY, normLo));
  const yWarnHi = sy(warnHi);
  const yWarnLo = sy(warnLo);
  const refBandHtml = `
    <rect x="${padL}" y="${yNormTop.toFixed(1)}" width="${plotW}" height="${Math.max(1, yNormBot - yNormTop).toFixed(1)}" fill="rgba(16, 185, 129, 0.11)" />
    <text x="${W - padR - 4}" y="${(yNormTop + 12).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#047857" font-weight="600">Normalområde (${isCycling ? "19,5–24,0% GE" : "185–220 ml/kg/km"})</text>
    ${warnHi <= maxY ? `<line x1="${padL}" y1="${yWarnHi.toFixed(1)}" x2="${W - padR}" y2="${yWarnHi.toFixed(1)}" stroke="#ef4444" stroke-width="1" stroke-dasharray="4 4" opacity="0.7" />` : ""}
    ${warnLo >= minY ? `<line x1="${padL}" y1="${yWarnLo.toFixed(1)}" x2="${W - padR}" y2="${yWarnLo.toFixed(1)}" stroke="#ef4444" stroke-width="1" stroke-dasharray="4 4" opacity="0.7" />` : ""}
  `;

  const MONTHS_DK = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
  const fmtTickDate = (ts) => {
    const d = new Date(ts);
    return `${MONTHS_DK[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}`;
  };

  let xAxisHtml = "";
  let trendHtml = "";
  let dotsHtml = "";

  if (eqEconView === "machine") {
    // Grouped by gasAnalyzer, sorted chronologically within each machine lane
    const laneW = plotW / Math.max(1, machines.length);
    const laneBg = machines.map((m, i) => {
      const x0 = padL + i * laneW;
      const mPts = ptsRaw.filter((p) => p.machine === m);
      const med = medianNum(mPts.map((p) => p.econ));
      const medLine = med !== null
        ? `<line x1="${(x0 + 10).toFixed(1)}" y1="${sy(med).toFixed(1)}" x2="${(x0 + laneW - 10).toFixed(1)}" y2="${sy(med).toFixed(1)}" stroke="${machineColor.get(m)}" stroke-width="2.2" stroke-dasharray="5 3" opacity="0.9" />`
        : "";
      const shortLbl = m.length > 22 ? m.slice(0, 20) + "…" : m;
      return `
        ${i > 0 ? `<line x1="${x0.toFixed(1)}" y1="${padT}" x2="${x0.toFixed(1)}" y2="${padT + plotH}" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="3 3" />` : ""}
        ${medLine}
        <text x="${(x0 + laneW / 2).toFixed(1)}" y="${H - 22}" text-anchor="middle" font-size="10.5" font-weight="700" fill="${machineColor.get(m)}">${esc(shortLbl)}</text>
        <text x="${(x0 + laneW / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="9.5" fill="#64748b">n=${mPts.length}${med !== null ? ` · med ${isCycling ? med.toFixed(1) + "%" : Math.round(med)}` : ""}</text>
      `;
    }).join("");
    xAxisHtml = laneBg;

    const dotParts = [];
    machines.forEach((m, i) => {
      const mPts = ptsRaw.filter((p) => p.machine === m);
      const x0 = padL + i * laneW + 14;
      const spanW = Math.max(8, laneW - 28);
      mPts.forEach((p, idx) => {
        const frac = mPts.length > 1 ? idx / (mPts.length - 1) : 0.5;
        const px = x0 + frac * spanW;
        const py = sy(p.econ);
        const col = machineColor.get(p.machine);
        const valStr = isCycling ? `${p.econ.toFixed(1)} % GE` : `${Math.round(p.econ)} ml/kg/km`;
        const slopeTxt = isCycling && typeof p.r.slopeMlPerW === "number" ? ` · Δ${p.r.slopeMlPerW.toFixed(1)} mL/W` : "";
        const sub = `${p.dateStr} · ${valStr}${slopeTxt} · ${p.machine}${p.r.tester && p.r.tester !== "Ikke angivet" ? ` · ${p.r.tester}` : ""}${p.isFlagged ? " · ⚠️ Flag" : ""}`;
        dotParts.push(
          `${p.isFlagged ? `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="6.8" fill="none" stroke="#dc2626" stroke-width="1.6" opacity="0.9" />` : ""}` +
          `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${p.isFlagged ? "4.3" : "3.7"}" fill="${col}" fill-opacity="0.82" stroke="#ffffff" stroke-width="0.9" class="scatter-dot-hit" style="cursor:pointer;" data-aid="${esc(p.r.athleteId)}" data-tid="${esc(p.r.test.id)}" data-name="${esc(p.r.athleteName)}" data-sub="${esc(sub)}" />`
        );
      });
    });
    dotsHtml = dotParts.join("");
  } else {
    // Chronological Date X-axis (default!)
    const dated = ptsRaw.filter((p) => p.ts !== null);
    const undated = ptsRaw.filter((p) => p.ts === null);
    const minTs = dated.length ? dated[0].ts : Date.now() - 86400000;
    const maxTs = dated.length ? dated[dated.length - 1].ts : Date.now();
    const tsRange = Math.max(86400000 * 7, maxTs - minTs);
    const datePlotW = undated.length ? plotW - 44 : plotW;
    const sx = (ts) => padL + ((ts - minTs) / tsRange) * datePlotW;

    // 6 evenly spaced date ticks
    const tickCount = Math.min(7, Math.max(2, dated.length > 1 ? 6 : 2));
    const xTicks = [];
    for (let i = 0; i < tickCount; i++) {
      const tVal = minTs + (i / Math.max(1, tickCount - 1)) * tsRange;
      const px = sx(tVal);
      xTicks.push(`
        <line x1="${px.toFixed(1)}" y1="${padT}" x2="${px.toFixed(1)}" y2="${padT + plotH}" stroke="#f1f5f9" stroke-width="1" />
        <text x="${px.toFixed(1)}" y="${H - 22}" text-anchor="middle" font-size="10.5" fill="#64748b" class="mono">${esc(fmtTickDate(tVal))}</text>
      `);
    }
    if (undated.length) {
      const ux = padL + datePlotW + 22;
      xTicks.push(`
        <line x1="${(padL + datePlotW + 6).toFixed(1)}" y1="${padT}" x2="${(padL + datePlotW + 6).toFixed(1)}" y2="${padT + plotH}" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="3 3" />
        <text x="${ux.toFixed(1)}" y="${H - 22}" text-anchor="middle" font-size="9.5" fill="#94a3b8">U. dato</text>
      `);
    }
    xAxisHtml = xTicks.join("") + `<text x="${(padL + plotW / 2).toFixed(1)}" y="${H - 5}" text-anchor="middle" font-size="10.5" fill="#475569" font-weight="600">Testdato (sorteret kronologisk)</text>`;

    // Monthly median trend line across dated points
    const byMonth = new Map();
    for (const p of dated) {
      const ym = p.dateStr.slice(0, 7);
      if (!byMonth.has(ym)) byMonth.set(ym, { tsList: [], econs: [] });
      byMonth.get(ym).tsList.push(p.ts);
      byMonth.get(ym).econs.push(p.econ);
    }
    const monthTrendPts = Array.from(byMonth.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([, obj]) => ({
        x: sx(medianNum(obj.tsList)),
        y: sy(medianNum(obj.econs))
      }));
    if (monthTrendPts.length >= 2) {
      const dAttr = monthTrendPts.map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
      trendHtml = `<path d="${dAttr}" fill="none" stroke="#0f172a" stroke-width="1.8" stroke-dasharray="5 3" opacity="0.55" />`;
    }

    // Small deterministic jitter for tests on the exact same date so overlapping dots stay clickable
    const dateCounter = new Map();
    const dotParts = [];
    for (const p of ptsRaw) {
      const cnt = dateCounter.get(p.dateStr) || 0;
      dateCounter.set(p.dateStr, cnt + 1);
      const jitterX = cnt === 0 ? 0 : (((cnt % 2 === 1 ? 1 : -1) * Math.min(6, Math.ceil(cnt / 2) * 1.8)));
      const px = p.ts !== null
        ? Math.min(padL + datePlotW, Math.max(padL, sx(p.ts) + jitterX))
        : (padL + datePlotW + 22 + jitterX);
      const py = sy(p.econ);
      const col = machineColor.get(p.machine);
      const valStr = isCycling ? `${p.econ.toFixed(1)} % GE` : `${Math.round(p.econ)} ml/kg/km`;
      const slopeTxt = isCycling && typeof p.r.slopeMlPerW === "number" ? ` · Δ${p.r.slopeMlPerW.toFixed(1)} mL/W` : "";
        const sub = `${p.dateStr} · ${valStr}${slopeTxt} · ${p.machine}${p.r.tester && p.r.tester !== "Ikke angivet" ? ` · ${p.r.tester}` : ""}${p.isFlagged ? " · ⚠️ Flag" : ""}`;
      dotParts.push(
        `${p.isFlagged ? `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="6.8" fill="none" stroke="#dc2626" stroke-width="1.6" opacity="0.9" />` : ""}` +
        `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${p.isFlagged ? "4.3" : "3.6"}" fill="${col}" fill-opacity="0.82" stroke="#ffffff" stroke-width="0.85" class="scatter-dot-hit" style="cursor:pointer;" data-aid="${esc(p.r.athleteId)}" data-tid="${esc(p.r.test.id)}" data-name="${esc(p.r.athleteName)}" data-sub="${esc(sub)}" />`
      );
    }
    dotsHtml = dotParts.join("");
  }

  const flaggedTotal = ptsRaw.filter((p) => p.isFlagged).length;
  const legendHtml = `
    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:8px;font-size:11.5px;color:#334155;">
      ${machines.map((m) => `
        <span style="display:inline-flex;align-items:center;gap:5px;">
          <span style="width:10px;height:10px;border-radius:50%;background:${machineColor.get(m)};display:inline-block;"></span>
          <span>${esc(m)}</span>
        </span>`).join("")}
      ${flaggedTotal > 0 ? `
        <span style="display:inline-flex;align-items:center;gap:5px;color:#b91c1c;font-weight:600;">
          <span style="width:11px;height:11px;border-radius:50%;border:2px solid #dc2626;display:inline-block;"></span>
          <span>Flagget / outlier (${flaggedTotal})</span>
        </span>` : ""}
      ${eqEconView === "date" ? `
        <span style="display:inline-flex;align-items:center;gap:5px;color:#475569;">
          <span style="width:16px;border-top:2px dashed #0f172a;opacity:0.6;display:inline-block;"></span>
          <span>Månedlig median-trend</span>
        </span>` : ""}
    </div>`;

  return `
    <div class="cohort-scatter-wrap" style="position:relative;">
      <svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block;max-height:330px;overflow:visible;" role="img" aria-label="Bevægelsesøkonomi for alle filtrerede tests">
        ${yGridHtml}
        ${refBandHtml}
        ${xAxisHtml}
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#94a3b8" stroke-width="1.2" />
        <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="#94a3b8" stroke-width="1.2" />
        <text x="14" y="${(padT + plotH / 2).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="600" fill="#475569" transform="rotate(-90 14 ${(padT + plotH / 2).toFixed(1)})">${isCycling ? "Bruttoeffektivitet (% GE)" : "Løbeøkonomi (ml/kg/km)"}</text>
        ${trendHtml}
        ${dotsHtml}
      </svg>
      <div class="scatter-hover-tooltip hidden"></div>
    </div>
    ${legendHtml}`;
}

function buildEquipmentQcViewHtml(filtered, { isCycling, modFilter = "running", eqEconView = "date", outlierLimit = 100, activeOutlierFlags = ["calibration", "economy", "lac_hop", "hr", "rq"], canToggleInvalid = false }) {
  if (!filtered.length) {
    return `<div class="help-text" style="padding:18px 8px;">Ingen tests matcher den aktuelle filtrering.</div>`;
  }

  // Enrich records with per-test QC diagnostics (lactate drops, steady-state CV, clean metrics)
  const qcRecords = filtered.map((r) => {
    const lacStats = computeLactateStepStats(r.analysis);
    const hasHighCv = computeSteadyStateHighCv(r.analysis);
    const cm = r.analysis?.dataDiagnostics?.calibrationAnomaly?.metrics || {};
    return {
      ...r,
      lacStats,
      hasHighCv,
      slopeMlPerW: typeof cm.slopeMlPerW === "number" ? cm.slopeMlPerW : null,
      acsmDevPct: typeof cm.acsmDevPct === "number" ? cm.acsmDevPct : null
    };
  });

  // --------------------------------------------------------------------------
  // 1. GAS ANALYZER & ERGOMETER / TREADMILL CARDS
  // --------------------------------------------------------------------------
  const byMachine = new Map();
  for (const r of qcRecords) {
    const key = r.gasAnalyzer || "Ikke angivet";
    if (!byMachine.has(key)) byMachine.set(key, []);
    byMachine.get(key).push(r);
  }

  const machineCardsHtml = Array.from(byMachine.entries()).map(([machine, recs]) => {
    const econs = recs.map((r) => r.economy).filter((v) => typeof v === "number" && Number.isFinite(v));
    const medEcon = medianNum(econs);
    const slopes = recs.map((r) => r.slopeMlPerW).filter((v) => typeof v === "number");
    const medSlope = medianNum(slopes);
    const acsmDevs = recs.map((r) => r.acsmDevPct).filter((v) => typeof v === "number");
    const medAcsm = medianNum(acsmDevs);
    const calWarnCount = recs.filter((r) => r.analysis?.dataDiagnostics?.calibrationAnomaly?.hasAnomaly).length;
    const rqWarnCount = recs.filter((r) => r.analysis?.dataDiagnostics?.rqAnomaly?.hasAnomaly && r.analysis.dataDiagnostics.rqAnomaly.severity === "error").length;

    let statusCls = "badge-success";
    let statusLbl = "Realistisk niveau";
    if (isCycling) {
      if ((medEcon !== null && (medEcon < 18.8 || medEcon > 25.5)) || calWarnCount >= Math.max(2, Math.ceil(recs.length * 0.4))) {
        statusCls = "badge-error";
        statusLbl = "Systematisk afvigelse — tjek udstyr";
      } else if (medEcon !== null && (medEcon < 19.5 || medEcon > 24.5)) {
        statusCls = "badge-warning";
        statusLbl = "Grænseområde — hold øje";
      }
    } else {
      if ((medEcon !== null && (medEcon < 170 || medEcon > 238)) || calWarnCount >= Math.max(2, Math.ceil(recs.length * 0.4))) {
        statusCls = "badge-error";
        statusLbl = "Systematisk afvigelse — tjek udstyr";
      } else if (medEcon !== null && (medEcon < 180 || medEcon > 225)) {
        statusCls = "badge-warning";
        statusLbl = "Grænseområde — hold øje";
      }
    }

    const econTxt = medEcon !== null
      ? (isCycling ? `${medEcon.toFixed(1)} % GE` : `${Math.round(medEcon)} ml/kg/km`)
      : "–";
    const refTxt = isCycling ? "Normalt: 19,5–24,0 % GE · 9,5–11,5 mL/W" : "Normalt: 185–220 ml/kg/km";

    return `
      <div class="qc-machine-card">
        <div class="flex-between mb-6" style="gap:8px;flex-wrap:wrap;">
          <strong style="font-size:14px;color:#0f1d2d;">🫁 ${esc(machine)}</strong>
          <span class="badge ${statusCls}">${esc(statusLbl)}</span>
        </div>
        <div class="help-text mb-8">${recs.length} ${recs.length === 1 ? "test" : "tests"} · ${refTxt}</div>
        <div class="qc-mini-kpis">
          <div>
            <div class="help-text" style="font-size:10.5px;">${isCycling ? "Median GE %" : "Median Løbeøkonomi"}</div>
            <strong class="mono" style="font-size:15px;">${econTxt}</strong>
          </div>
          ${isCycling ? `
            <div>
              <div class="help-text" style="font-size:10.5px;" title="Median stigning i iltoptagelse pr. watt (normalt 9,5–11,5 mL/W)">Median ΔVO2/ΔW</div>
              <strong class="mono" style="font-size:15px;">${medSlope !== null ? `${medSlope.toFixed(1)} mL/W` : "–"}</strong>
            </div>` : ""}
          ${medAcsm !== null ? `
            <div>
              <div class="help-text" style="font-size:10.5px;" title="Median afvigelse mod forventet ACSM O2-krav på tværs af alle ${acsmDevs.length} tests på maskinen">Median ACSM-afv. (alle)</div>
              <strong class="mono" style="font-size:15px;">${medAcsm > 0 ? "+" : ""}${Math.round(medAcsm)}%</strong>
            </div>` : ""}
          <div>
            <div class="help-text" style="font-size:10.5px;">Kalibrerings-flag</div>
            <strong class="mono" style="font-size:15px;color:${calWarnCount > 0 ? "#dc2626" : "#059669"};">${calWarnCount} / ${recs.length}</strong>
          </div>
          <div>
            <div class="help-text" style="font-size:10.5px;">Røde RQ-fejl</div>
            <strong class="mono" style="font-size:15px;color:${rqWarnCount > 0 ? "#d97706" : "#059669"};">${rqWarnCount} / ${recs.length}</strong>
          </div>
        </div>
      </div>`;
  }).join("");

  // --------------------------------------------------------------------------
  // 2. LACTATE METER ASSESSMENT (Lactate Pro 2 vs. Lactate Scout 4 etc.)
  // --------------------------------------------------------------------------
  const byMeter = new Map();
  for (const r of qcRecords) {
    const key = r.lactateMeter || "Ikke angivet";
    if (!byMeter.has(key)) byMeter.set(key, []);
    byMeter.get(key).push(r);
  }

  const meterCardsHtml = Array.from(byMeter.entries()).map(([meter, recs]) => {
    const baseLacs = recs.map((r) => r.lacStats.minLac).filter((v) => typeof v === "number" && v < 25);
    const peakLacs = recs.map((r) => r.lacStats.peakLac).filter((v) => typeof v === "number" && v > 0);
    const lt2Lacs = recs.map((r) => r.analysis?.lt2?.lactate).filter((v) => typeof v === "number" && v > 0);
    const midDropCnt = recs.filter((r) => r.lacStats.hasMidDrop).length;
    const highBaseCnt = recs.filter((r) => r.lacStats.hasHighBase).length;

    const medBase = medianNum(baseLacs);
    const medPeak = medianNum(peakLacs);
    const medLt2Lac = medianNum(lt2Lacs);
    const dropRate = recs.length ? midDropCnt / recs.length : 0;

    let mStatusCls = "badge-success";
    let mStatusLbl = "Stabil målekvalitet";
    if (!baseLacs.length && !peakLacs.length) {
      mStatusCls = "badge-neutral";
      mStatusLbl = "Ingen laktatdata";
    } else if ((medBase !== null && medBase > 2.4) || dropRate >= 0.25) {
      mStatusCls = "badge-warning";
      mStatusLbl = medBase !== null && medBase > 2.4 ? "Højt bundniveau — tjek strips/aftørring" : "Hyppige laktat-hop (tjek sved/prøvetagning)";
    } else if (medBase !== null && medBase < 0.7) {
      mStatusCls = "badge-warning";
      mStatusLbl = "Lavt bundniveau (<0,7 mM)";
    }

    return `
      <div class="qc-machine-card">
        <div class="flex-between mb-6" style="gap:8px;flex-wrap:wrap;">
          <strong style="font-size:14px;color:#0f1d2d;">🩸 ${esc(meter)}</strong>
          <span class="badge ${mStatusCls}">${esc(mStatusLbl)}</span>
        </div>
        <div class="help-text mb-8">${recs.length} ${recs.length === 1 ? "test" : "tests"} · Typisk hvile-/bundniveau (Bsln): 0,8–2,0 mmol/L · Tærskler vurderes relativt til Bsln & kurveknæk</div>
        <div class="qc-mini-kpis">
          <div>
            <div class="help-text" style="font-size:10.5px;">Median Bund-laktat</div>
            <strong class="mono" style="font-size:15px;">${medBase !== null ? `${medBase.toFixed(1)} mM` : "–"}</strong>
          </div>
          <div>
            <div class="help-text" style="font-size:10.5px;">Median LT2-laktat</div>
            <strong class="mono" style="font-size:15px;">${medLt2Lac !== null ? `${medLt2Lac.toFixed(1)} mM` : "–"}</strong>
          </div>
          <div>
            <div class="help-text" style="font-size:10.5px;">Median Max-laktat</div>
            <strong class="mono" style="font-size:15px;">${medPeak !== null ? `${medPeak.toFixed(1)} mM` : "–"}</strong>
          </div>
          <div>
            <div class="help-text" style="font-size:10.5px;" title="Tests hvor laktat falder >0,6 mmol/L midt/sent i testen (typisk sved i dråben eller fejlnotering)">Sved / Laktat-hop</div>
            <strong class="mono" style="font-size:15px;color:${midDropCnt > 0 ? "#d97706" : "#059669"};">${midDropCnt} / ${recs.length}</strong>
          </div>
          <div>
            <div class="help-text" style="font-size:10.5px;" title="Tests hvor laveste laktat på trappetesten ligger >2,9 mmol/L">Høj bund (&gt;2,9 mM)</div>
            <strong class="mono" style="font-size:15px;color:${highBaseCnt > 0 ? "#d97706" : "#059669"};">${highBaseCnt} / ${recs.length}</strong>
          </div>
        </div>
      </div>`;
  }).join("");

  // --------------------------------------------------------------------------
  // 3. TESTER QC BREAKDOWN (Who calibrates / fits mask / takes blood drops?)
  // --------------------------------------------------------------------------
  const byTester = new Map();
  for (const r of qcRecords) {
    const key = r.tester || "Ikke angivet";
    if (!byTester.has(key)) byTester.set(key, []);
    byTester.get(key).push(r);
  }

  const testerRowsHtml = Array.from(byTester.entries())
    .sort((a, b) => b[1].length - a[1].length)
    .map(([testerName, recs]) => {
      const n = recs.length;
      const medEcon = medianNum(recs.map((r) => r.economy));
      const medAcsm = medianNum(recs.map((r) => r.acsmDevPct));
      const medSlope = medianNum(recs.map((r) => r.slopeMlPerW));
      const calCnt = recs.filter((r) => r.analysis?.dataDiagnostics?.calibrationAnomaly?.hasAnomaly).length;
      const rqErrCnt = recs.filter((r) => r.analysis?.dataDiagnostics?.rqAnomaly?.hasAnomaly && r.analysis.dataDiagnostics.rqAnomaly.severity === "error").length;
      const lacHopCnt = recs.filter((r) => r.lacStats.hasMidDrop).length;
      const hrErrCnt = recs.filter((r) => r.analysis?.dataDiagnostics?.hrAnomaly?.hasAnomaly).length;
      const cvWarnCnt = recs.filter((r) => r.hasHighCv).length;

      const machinesUsed = Array.from(new Set(recs.map((r) => r.gasAnalyzer))).join(", ");
      const econStr = medEcon !== null
        ? (isCycling ? `${medEcon.toFixed(1)} % GE${medSlope !== null ? ` (${medSlope.toFixed(1)} mL/W)` : ""}` : `${Math.round(medEcon)} ml/kg/km`)
        : "–";
      const acsmStr = medAcsm !== null ? `${medAcsm > 0 ? "+" : ""}${Math.round(medAcsm)}%` : "–";

      const fmtCntBadge = (cnt, warnAt = 1, isErr = false) => {
        if (cnt === 0) return `<span class="badge badge-success">0</span>`;
        const pct = Math.round((cnt / n) * 100);
        const cls = isErr && cnt >= warnAt ? "badge-error" : "badge-warning";
        return `<span class="badge ${cls}">${cnt} (${pct}%)</span>`;
      };

      return `
        <tr>
          <td>
            <strong>🧑‍🔬 ${esc(testerName)}</strong>
            <div class="help-text" style="font-size:10.5px;">${esc(machinesUsed)}</div>
          </td>
          <td class="mono"><strong>${n}</strong></td>
          <td class="mono"><strong>${econStr}</strong></td>
          <td class="mono">${acsmStr}</td>
          <td class="mono">${fmtCntBadge(calCnt, 2, true)}</td>
          <td class="mono">${fmtCntBadge(rqErrCnt, 1, true)}</td>
          <td class="mono">${fmtCntBadge(lacHopCnt, 1, false)}</td>
          <td class="mono">${fmtCntBadge(hrErrCnt, 1, false)}</td>
          <td class="mono">${fmtCntBadge(cvWarnCnt, 2, false)}</td>
        </tr>`;
    }).join("");

  // --------------------------------------------------------------------------
  // 4. MONTHLY DRIFT TABLE
  // --------------------------------------------------------------------------
  const byMonth = new Map();
  for (const r of qcRecords) {
    const ym = String(r.test.date || "").slice(0, 7) || "Ukendt";
    if (!byMonth.has(ym)) byMonth.set(ym, []);
    byMonth.get(ym).push(r);
  }
  const monthRowsHtml = Array.from(byMonth.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([ym, recs]) => {
      const medEcon = medianNum(recs.map((r) => r.economy));
      const medSlope = medianNum(recs.map((r) => r.slopeMlPerW));
      const medAcsm = medianNum(recs.map((r) => r.acsmDevPct));
      const calCnt = recs.filter((r) => r.analysis?.dataDiagnostics?.calibrationAnomaly?.hasAnomaly).length;
      const machines = Array.from(new Set(recs.map((r) => r.gasAnalyzer))).join(", ");
      const econStr = medEcon !== null ? (isCycling ? `${medEcon.toFixed(1)} % GE` : `${Math.round(medEcon)} ml/kg/km`) : "–";
      const acsmStr = medAcsm !== null ? `${medAcsm > 0 ? "+" : ""}${Math.round(medAcsm)}%` : "–";
      return `
        <tr>
          <td class="mono"><strong>${esc(ym)}</strong></td>
          <td class="help-text">${esc(machines)}</td>
          <td class="mono">${recs.length}</td>
          <td class="mono"><strong>${econStr}</strong></td>
          ${isCycling ? `<td class="mono">${medSlope !== null ? `${medSlope.toFixed(1)} mL/W` : "–"}</td>` : ""}
          <td class="mono">${acsmStr}</td>
          <td class="mono">${calCnt > 0 ? `<span class="badge badge-error">${calCnt} advarsler</span>` : `<span class="badge badge-success">OK</span>`}</td>
        </tr>`;
    }).join("");

  // --------------------------------------------------------------------------
  // 5. OUTLIERS & FLAGGED TESTS LIST (with toggleable error-type filter pills + 1-click Mark Bad Test!)
  // --------------------------------------------------------------------------
  const activeFlagSet = new Set(activeOutlierFlags || []);
  const flagTypeCounts = { calibration: 0, economy: 0, lac_hop: 0, hr: 0, rq: 0 };

  const allFlaggedRows = qcRecords
    .map((r) => {
      const diag = r.analysis?.dataDiagnostics || {};
      const flags = [];
      if (diag.calibrationAnomaly?.hasAnomaly) {
        flags.push({
          key: "calibration",
          cls: diag.calibrationAnomaly.severity === "error" ? "badge-error" : "badge-warning",
          txt: isCycling ? "Kalibrering" : (r.economy >= 238 ? "Høj løbeøkon. / VO2" : "Kalibrering")
        });
      }
      if (diag.hrAnomaly?.hasAnomaly) {
        flags.push({ key: "hr", cls: "badge-error", txt: "Puls-udfald" });
      }
      if (diag.rqAnomaly?.hasAnomaly && diag.rqAnomaly.severity === "error") {
        const prq = r.analysis?.peakRq;
        flags.push({ key: "rq", cls: "badge-error", txt: typeof prq === "number" ? `RQ ${prq.toFixed(2)}` : "RQ-fejl" });
      }
      if (r.lacStats.hasMidDrop) {
        flags.push({ key: "lac_hop", cls: "badge-warning", txt: "Laktat-hop" });
      }
      if (typeof r.economy === "number") {
        if (isCycling && (r.economy < 18.8 || r.economy > 25.5)) {
          flags.push({ key: "economy", cls: r.economy < 17.8 ? "badge-error" : "badge-warning", txt: `GE ${r.economy.toFixed(1)}%` });
        }
        if (!isCycling && (r.economy < 168 || r.economy >= 238)) {
          flags.push({ key: "economy", cls: (r.economy >= 252 || r.economy <= 158) ? "badge-error" : "badge-warning", txt: `Økon. ${Math.round(r.economy)}` });
        }
      }
      for (const f of flags) {
        if (flagTypeCounts[f.key] !== undefined) flagTypeCounts[f.key]++;
      }
      return { r, flags };
    })
    .filter((x) => x.flags.length > 0)
    .sort((a, b) => b.flags.length - a.flags.length || String(b.r.test.date || "").localeCompare(String(a.r.test.date || "")));

  const pillDefs = [
    { key: "calibration", label: "Kalibrering", cnt: flagTypeCounts.calibration },
    { key: "economy", label: isCycling ? "GE%-afvigelse" : "Økon.-outlier", cnt: flagTypeCounts.economy },
    { key: "lac_hop", label: "Laktat-hop", cnt: flagTypeCounts.lac_hop },
    { key: "hr", label: "Puls-udfald", cnt: flagTypeCounts.hr },
    { key: "rq", label: "RQ-fejl", cnt: flagTypeCounts.rq }
  ];
  const allPillsEnabled = pillDefs.every((p) => activeFlagSet.has(p.key));

  const visibleFlaggedRows = allFlaggedRows.filter(({ flags }) => flags.some((f) => activeFlagSet.has(f.key)));

  const outlierFilterPillsHtml = `
    <div class="outlier-pill-filter-bar" role="group" aria-label="Slå fejlmeddelelser til og fra">
      <span class="help-text" style="font-weight:700;margin-right:2px;">Vis fejltyper:</span>
      <button type="button" class="outlier-flag-pill is-all-pill ${allPillsEnabled ? "active" : ""}" data-fkey="all" title="Slå alle fejltyper til">
        Alle (${allFlaggedRows.length})
      </button>
      ${pillDefs.map((p) => {
        const isOn = activeFlagSet.has(p.key);
        return `
          <button type="button" class="outlier-flag-pill ${isOn ? "active" : "is-muted"}" data-fkey="${p.key}" title="Klik for at slå '${esc(p.label)}' ${isOn ? "fra" : "til"} i tabellen">
            <span class="ofp-check">${isOn ? "✓" : "+"}</span>
            <span>${esc(p.label)}</span>
            <span class="ofp-cnt">${p.cnt}</span>
          </button>`;
      }).join("")}
    </div>`;

  const flaggedHtml = visibleFlaggedRows.length
    ? visibleFlaggedRows.slice(0, outlierLimit).map(({ r, flags }) => `
        <tr class="jump-test-btn" data-aid="${r.athleteId}" data-tid="${r.test.id}" style="cursor:pointer;" title="Klik for at åbne ${esc(r.athleteName)} — ${esc(r.test.label || "Test")}">
          <td><strong>${esc(r.athleteName)}</strong></td>
          <td><span style="font-weight:600;color:#0f5c8a;">${esc(r.test.label || `Test #${r.test.testNumber || 1}`)}</span></td>
          <td class="mono">${esc(r.test.date || "–")}</td>
          <td class="help-text">${esc(r.gasAnalyzer)} · ${esc(r.lactateMeter)}</td>
          <td class="help-text">${esc(r.tester)}</td>
          <td class="mono">${typeof r.economy === "number" ? (isCycling ? `${r.economy.toFixed(1)} % GE` : `${Math.round(r.economy)} ml/kg/km`) : "–"}</td>
          <td>${flags.map((f) => `<span class="badge ${f.cls}" style="margin-right:4px;${!activeFlagSet.has(f.key) ? "opacity:0.42;" : ""}">${esc(f.txt)}</span>`).join("")}</td>
          ${canToggleInvalid ? `
            <td style="text-align:right;white-space:nowrap;">
              <button type="button" class="btn btn-ghost btn-xs lab-mark-invalid-btn" data-aid="${esc(r.athleteId)}" data-tid="${esc(r.test.id)}" title="Markér hele testen som dårlig/ugyldig, så den fjernes fra statistik, grafer og fejlmeldinger">🚫 Dårlig test</button>
            </td>` : ""}
        </tr>`).join("")
    : `<tr><td colspan="${canToggleInvalid ? 8 : 7}" class="help-text">${allFlaggedRows.length > 0 ? "Ingen outliers matcher de valgte fejltype-pills ovenfor (klik 'Alle' for at vise alle)." : "✅ Ingen udstyrs- eller kvalitets-outliers fundet i den aktuelle filtrering."}</td></tr>`;

  return `
    <div class="mb-6"><strong style="font-size:13px;color:#334155;text-transform:uppercase;letter-spacing:0.03em;">1. Iltmaskiner &amp; Ergometer / Løbebånd</strong></div>
    <div class="grid-2col mb-16" style="gap:12px;">
      ${machineCardsHtml}
    </div>

    <div class="mb-6"><strong style="font-size:13px;color:#334155;text-transform:uppercase;letter-spacing:0.03em;">2. Laktatmålere &amp; Prøvetagningskvalitet</strong></div>
    <div class="grid-2col mb-16" style="gap:12px;">
      ${meterCardsHtml}
    </div>

    ${(modFilter === "running" || modFilter === "cycling") ? `
    <div class="card mb-16">
      <div class="card-header" style="gap:10px;flex-wrap:wrap;">
        <div>
          <h3>📈 3. Bevægelsesøkonomi — Alle tests (${isCycling ? "Cykling · % GE" : "Løb · ml/kg/km"})</h3>
          <p class="card-sub">Alle filtrerede tests sorteret efter dato — afslører straks kalibreringsdrift, udstyrsudfald og outliers. Hold musen over et punkt for detaljer, eller klik for at åbne testen.</p>
        </div>
        <div class="sort-pill-bar">
          <button type="button" class="filter-chip eq-econ-view-btn ${eqEconView === "date" ? "active" : ""}" data-eqview="date">📅 Sorteret efter dato</button>
          <button type="button" class="filter-chip eq-econ-view-btn ${eqEconView === "machine" ? "active" : ""}" data-eqview="machine">🫁 Pr. iltmaskine</button>
        </div>
      </div>
      <div class="card-body">
        ${buildEquipmentEconomyTimelineSvg(qcRecords, { isCycling, eqEconView })}
      </div>
    </div>` : ""}

    <div class="card mb-16">
      <div class="card-header">
        <div>
          <h3>🧑‍🔬 4. Tester-overblik — Kalibrering, Masketæthed &amp; Prøvetagning</h3>
          <p class="card-sub">Afslører hurtigt om afvigelser skyldes selve maskinen/cyklen på tværs af alle testere — eller én bestemt testers kalibreringsrutine, masketilpasning eller laktatprøver.</p>
        </div>
      </div>
      <div class="card-body table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th>Tester ( &amp; benyttede maskiner)</th>
              <th>Tests</th>
              <th>${isCycling ? "Median GE % (ΔVO2/ΔW)" : "Median Løbeøkonomi"}</th>
              <th>Median ACSM-afv.</th>
              <th title="Tests med kalibrerings- eller økonomi-advarsel">Kalibrerings-flag</th>
              <th title="Røde RQ-fejl (utæt maske, CO2-fejl eller manglende RQ-stigning)">Røde RQ-fejl</th>
              <th title="Laktatfald >0,6 mmol/L midt/sent i testen (typisk sved i bloddråben)">Laktat-hop (sved)</th>
              <th title="Pulsbælte-udfald på trin eller max">Puls-udfald</th>
              <th title="Trin med VO2-variation CV > 5% i sidste minut">CV &gt; 5%</th>
            </tr>
          </thead>
          <tbody>${testerRowsHtml}</tbody>
        </table>
      </div>
    </div>

    <div class="card mb-16">
      <div class="card-header" style="flex-direction:column;align-items:stretch;gap:10px;">
        <div class="flex-between" style="gap:10px;flex-wrap:wrap;">
          <div>
            <h3>⚠️ 5. Outliers &amp; tests med kvalitets- eller kalibreringsflag (${visibleFlaggedRows.length}${visibleFlaggedRows.length !== allFlaggedRows.length ? ` af ${allFlaggedRows.length}` : ""})</h3>
            <p class="card-sub">Slå fejltyper til og fra på pills herunder — klik på en række for at åbne testen, eller markér ubrugelige målinger som <strong>🚫 Dårlig test</strong>.</p>
          </div>
        </div>
        ${outlierFilterPillsHtml}
      </div>
      <div class="card-body table-responsive">
        <table class="data-table">
          <thead>
            <tr><th>Udøver</th><th>Testnavn</th><th>Dato</th><th>Udstyr (Ilt · Laktat)</th><th>Tester</th><th>${isCycling ? "Gns. GE %" : "Løbeøkonomi"}</th><th>Flag / Bemærkninger</th>${canToggleInvalid ? `<th></th>` : ""}</tr>
          </thead>
          <tbody>${flaggedHtml}</tbody>
        </table>
        ${visibleFlaggedRows.length > outlierLimit ? `
          <div style="display:flex;align-items:center;justify-content:center;gap:10px;padding:12px 8px;">
            <span class="help-text">Viser ${outlierLimit} af ${visibleFlaggedRows.length} flaggede tests</span>
            <button type="button" class="btn btn-secondary btn-xs" id="labOutlierShowMoreBtn">Vis 100 flere</button>
            <button type="button" class="btn btn-ghost btn-xs" id="labOutlierShowAllBtn">Vis alle (${visibleFlaggedRows.length})</button>
          </div>
        ` : ""}
      </div>
    </div>

    <div class="card mb-16">
      <div class="card-header">
        <div>
          <h3>📅 6. Månedlig drift-oversigt (${isCycling ? "Median GE %" : "Median Løbeøkonomi"})</h3>
          <p class="card-sub">Giver hurtigt overblik over om maskinen eller ergometeret driver over tid.</p>
        </div>
      </div>
      <div class="card-body table-responsive">
        <table class="data-table">
          <thead>
            <tr><th>Måned</th><th>Iltmaskiner</th><th>Antal tests</th><th>${isCycling ? "Median GE %" : "Median Løbeøkonomi"}</th>${isCycling ? `<th>Median ΔVO2/ΔW</th>` : ""}<th>Median ACSM-afv.</th><th>Kalibrering</th></tr>
          </thead>
          <tbody>${monthRowsHtml}</tbody>
        </table>
      </div>
    </div>
  `;
}

function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }


// ============================================================================
// v142: Interactive 4-Panel Visual Insights Tab inside Tværanalyse
// ============================================================================
function deduplicateBestPerAthlete(records, metricExtractor, higherIsBetter = true) {
  const valid = records.filter((r) => {
    const v = metricExtractor(r);
    return typeof v === "number" && Number.isFinite(v) && v > 0;
  });
  valid.sort((a, b) => {
    const va = metricExtractor(a), vb = metricExtractor(b);
    return higherIsBetter ? vb - va : va - vb;
  });
  const seen = new Set();
  const out = [];
  for (const r of valid) {
    if (!seen.has(r.athleteId)) {
      seen.add(r.athleteId);
      out.push(r);
    }
  }
  return out;
}

function calcQuartiles(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const q = (p) => {
    const pos = (s.length - 1) * p;
    const base = Math.floor(pos);
    const rest = pos - base;
    return s[base + 1] !== undefined ? s[base] + rest * (s[base + 1] - s[base]) : s[base];
  };
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  return {
    n: s.length,
    min: s[0],
    q1: q(0.25),
    median: q(0.50),
    q3: q(0.75),
    max: s[s.length - 1],
    mean
  };
}

function deterministicJitter(strKey, maxOffsetPx = 18) {
  let h = 2166136261;
  const s = String(strKey || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const norm = ((h >>> 0) % 1000) / 999; // 0..1
  return (norm * 2 - 1) * maxOffsetPx;
}

function buildCohortVisualInsightsHtml(filtered, progressRows, {
  isCycling,
  unit,
  econUnit,
  bestPerPersonOnly,
  chartCohortMetric,
  chartProgMetric,
  chartSexMetric
}) {
  if (!filtered.length) {
    return `<p class="help-text" style="padding:16px 4px;">Ingen tests matcher det aktuelle filter.</p>`;
  }

  // Base cross-sectional dataset (respects "Kun bedste pr. person" so multi-test athletes don't skew distributions!)
  const baseScatterRecs = bestPerPersonOnly
    ? deduplicateBestPerAthlete(filtered, (r) => r.effKondital || r.lt2Int || 0, true)
    : filtered;

  // 1) Scatterplot: Kondital vs. LT2 colored by Sex + Pearson r + Trendline
  const scatterHtml = buildSexColoredScatterSvg(baseScatterRecs, {
    xFn: (r) => r.effKondital,
    yFn: (r) => r.lt2Int,
    xLabel: "Kondital (ml O₂/kg/min)",
    yLabel: isCycling ? "FTP / LT2 (W)" : "LT2-hastighed (km/t)",
    unit
  });

  // 2) Tag / Hold Boxplot + Stripplot
  const cohMetricDefs = {
    kondital: {
      label: "Kondital",
      yAxis: "Kondital (ml O₂/kg/min)",
      fn: (r) => r.effKondital,
      higherIsBetter: true,
      fmt: (v) => `${v.toFixed(1)} ml/kg/min`
    },
    lt2: {
      label: isCycling ? "FTP / LT2" : "LT2",
      yAxis: isCycling ? "FTP / LT2 (W)" : "LT2-hastighed (km/t)",
      fn: (r) => r.lt2Int,
      higherIsBetter: true,
      fmt: (v) => `${isCycling ? Math.round(v) : v.toFixed(1)} ${unit}`
    },
    economy: {
      label: isCycling ? "GE %" : "Økonomi",
      yAxis: isCycling ? "Bruttoeffektivitet (% GE)" : "Løbeøkonomi (ml O₂/kg/km)",
      fn: (r) => r.economy,
      higherIsBetter: isCycling,
      fmt: (v) => `${isCycling ? v.toFixed(1) : Math.round(v)} ${econUnit}`
    }
  };
  const activeCohDef = cohMetricDefs[chartCohortMetric] || cohMetricDefs.kondital;
  const cohBaseRecs = bestPerPersonOnly
    ? deduplicateBestPerAthlete(filtered, activeCohDef.fn, activeCohDef.higherIsBetter)
    : filtered;

  // Group by tag (or category if tags aren't used, e.g. cycling)
  const tagMap = new Map();
  for (const r of cohBaseRecs) {
    const val = activeCohDef.fn(r);
    if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) continue;
    const tags = (r.tagsList || []).filter(Boolean);
    const keys = tags.length ? tags : [r.category || "Uden tag"];
    for (const k of keys) {
      if (!tagMap.has(k)) tagMap.set(k, []);
      tagMap.get(k).push({ r, val });
    }
  }
  const sortedTagGroups = Array.from(tagMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0], "da", { numeric: true }))
    .slice(0, 7);

  const cohortBoxSvg = buildGroupBoxplotSvg(sortedTagGroups, {
    yLabel: activeCohDef.yAxis,
    fmtVal: activeCohDef.fmt,
    colorMode: "sex"
  });

  // 3) Training Progression Horizontal Bar Chart (Test #1 -> Test #2)
  const progMetricDefs = {
    dLt2: {
      label: isCycling ? "Δ FTP / LT2" : "Δ LT2 (km/t)",
      xLabel: `Ændring i LT2 (${unit})`,
      fn: (p) => p.dLt2,
      goodSign: 1,
      fmt: (v) => `${v >= 0 ? "+" : ""}${isCycling ? Math.round(v) : v.toFixed(2)} ${unit}`,
      subFn: (p) => `${p.l1 !== null ? (isCycling ? Math.round(p.l1) : p.l1.toFixed(1)) : "–"} → ${p.l2 !== null ? (isCycling ? Math.round(p.l2) : p.l2.toFixed(1)) : "–"} ${unit} (${p.span})`
    },
    dKond: {
      label: "Δ Kondital",
      xLabel: "Ændring i Kondital (ml/kg/min)",
      fn: (p) => p.dKond,
      goodSign: 1,
      fmt: (v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)} ml`,
      subFn: (p) => `${p.k1 ? p.k1.toFixed(1) : "–"} → ${p.k2 ? p.k2.toFixed(1) : "–"} ml/kg/min (${p.span})`
    },
    dEcon: {
      label: isCycling ? "Δ GE %" : "Δ Økonomi",
      xLabel: isCycling ? "Ændring i GE (%)" : "Ændring i Løbeøkonomi (ml/kg/km — negativ er forbedring)",
      fn: (p) => p.dEcon,
      goodSign: isCycling ? 1 : -1,
      fmt: (v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)} ${isCycling ? "%" : "ml"}`,
      subFn: (p) => `${p.e1 ? (isCycling ? p.e1.toFixed(1) : Math.round(p.e1)) : "–"} → ${p.e2 ? (isCycling ? p.e2.toFixed(1) : Math.round(p.e2)) : "–"} ${econUnit} (${p.span})`
    }
  };
  const activeProgDef = progMetricDefs[chartProgMetric] || progMetricDefs.dLt2;
  const progBarSvg = buildProgressionBarSvg(progressRows, activeProgDef);

  // 4) Sex Distribution Boxplot + Stripplot
  const sexMetricDefs = {
    economy: {
      label: isCycling ? "GE %" : "Økonomi",
      yAxis: isCycling ? "Bruttoeffektivitet (% GE)" : "Løbeøkonomi (ml O₂/kg/km — lavere er bedre)",
      fn: (r) => (!isCycling && r.economy && r.economy > 265 ? null : r.economy), // exclude extreme calibration artifacts >265 from scale, or show cleanly
      higherIsBetter: isCycling,
      refLine: !isCycling ? { val: 200, label: "200 ml/kg/km ref." } : { val: 20.5, label: "20,5% GE ref." },
      fmt: (v) => `${isCycling ? v.toFixed(1) : Math.round(v)} ${econUnit}`
    },
    kondital: {
      label: "Kondital",
      yAxis: "Kondital (ml O₂/kg/min)",
      fn: (r) => r.effKondital,
      higherIsBetter: true,
      refLine: null,
      fmt: (v) => `${v.toFixed(1)} ml/kg/min`
    },
    lt2: {
      label: isCycling ? "FTP / LT2" : "LT2",
      yAxis: isCycling ? "FTP / LT2 (W)" : "LT2-hastighed (km/t)",
      fn: (r) => r.lt2Int,
      higherIsBetter: true,
      refLine: null,
      fmt: (v) => `${isCycling ? Math.round(v) : v.toFixed(1)} ${unit}`
    },
    lt2PctVo2: {
      label: "LT2 % af VO2max",
      yAxis: "Fraktionel udnyttelse ved LT2 (% af VO₂max)",
      fn: (r) => (r.lt2PctVo2 && r.lt2PctVo2 >= 50 && r.lt2PctVo2 <= 99 ? r.lt2PctVo2 : null),
      higherIsBetter: true,
      refLine: { val: 83, label: "83% ref." },
      fmt: (v) => `${v.toFixed(1)}% af VO₂max`
    }
  };
  const activeSexDef = sexMetricDefs[chartSexMetric] || sexMetricDefs.economy;
  const sexBaseRecs = bestPerPersonOnly
    ? deduplicateBestPerAthlete(filtered, activeSexDef.fn, activeSexDef.higherIsBetter)
    : filtered;

  const sexGroups = ["Kvinde", "Mand"]
    .map((sx) => [
      sx === "Kvinde" ? "♀ Kvinder" : "♂ Mænd",
      sexBaseRecs
        .map((r) => ({ r, val: activeSexDef.fn(r) }))
        .filter((x) => x.r.sex === sx && typeof x.val === "number" && Number.isFinite(x.val) && x.val > 0)
    ])
    .filter(([, arr]) => arr.length > 0);

  const sexBoxSvg = buildGroupBoxplotSvg(sexGroups, {
    yLabel: activeSexDef.yAxis,
    fmtVal: activeSexDef.fmt,
    refLine: activeSexDef.refLine,
    colorMode: "sex"
  });

  return `
    <div class="grid-2col mb-16">
      <!-- Panel 1: Kondital vs LT2 Scatterplot colored by Sex -->
      <div class="chart-card">
        <div class="chart-header" style="flex-wrap:wrap;gap:6px;">
          <div>
            <h3 class="chart-title">1. Kondital vs. ${isCycling ? "FTP / LT2 (W)" : "Anaerob tærskel (LT2)"}</h3>
            <div class="help-text">Over tendenslinjen = høj tærskel ift. kondital (stærk økonomi &amp; udnyttelse) · Klik på en prik for at åbne testen</div>
          </div>
        </div>
        ${scatterHtml}
      </div>

      <!-- Panel 2: Cohort / Tag Boxplot Comparison -->
      <div class="chart-card">
        <div class="chart-header" style="flex-wrap:wrap;gap:6px;">
          <div>
            <h3 class="chart-title">2. Sammenligning på tværs af hold / tags</h3>
            <div class="help-text">Median, kvartilboks (IQR) og hver enkelt udøver farvet efter køn</div>
          </div>
          <div class="filter-chip-bar">
            ${Object.entries(cohMetricDefs).map(([k, d]) => `
              <button type="button" class="filter-chip lab-chart-metric-pill ${chartCohortMetric === k ? "active" : ""}" data-ctarget="chartCohortMetric" data-cval="${k}">${esc(d.label)}</button>
            `).join("")}
          </div>
        </div>
        ${cohortBoxSvg}
      </div>

      <!-- Panel 3: Semester / Training Progression Bar Chart -->
      <div class="chart-card">
        <div class="chart-header" style="flex-wrap:wrap;gap:6px;">
          <div>
            <h3 class="chart-title">3. Træningsfremgang (Første → Seneste test, n=${progressRows.length})</h3>
            <div class="help-text">Grøn = fremgang · Stiplet blå linje = gennemsnitlig ændring · Klik på en bjælke for at åbne udøveren</div>
          </div>
          <div class="filter-chip-bar">
            ${Object.entries(progMetricDefs).map(([k, d]) => `
              <button type="button" class="filter-chip lab-chart-metric-pill ${chartProgMetric === k ? "active" : ""}" data-ctarget="chartProgMetric" data-cval="${k}">${esc(d.label)}</button>
            `).join("")}
          </div>
        </div>
        ${progBarSvg}
      </div>

      <!-- Panel 4: Sex Distribution Boxplot -->
      <div class="chart-card">
        <div class="chart-header" style="flex-wrap:wrap;gap:6px;">
          <div>
            <h3 class="chart-title">4. Fordeling pr. køn (${esc(activeSexDef.label)})</h3>
            <div class="help-text">Median, spredning og individuelle målinger for kvinder og mænd</div>
          </div>
          <div class="filter-chip-bar">
            ${Object.entries(sexMetricDefs).map(([k, d]) => `
              <button type="button" class="filter-chip lab-chart-metric-pill ${chartSexMetric === k ? "active" : ""}" data-ctarget="chartSexMetric" data-cval="${k}">${esc(d.label)}</button>
            `).join("")}
          </div>
        </div>
        ${sexBoxSvg}
      </div>
    </div>
  `;
}

function buildSexColoredScatterSvg(records, { xFn, yFn, xLabel, yLabel, unit }) {
  const pts = records
    .map((r) => {
      const x = xFn(r), y = yFn(r);
      return {
        x,
        y,
        sex: r.sex || "Mand",
        athleteId: r.athleteId,
        testId: r.test.id,
        name: `${r.athleteName}${r.groupTag ? ` · ${r.groupTag}` : ""}`,
        sub: `Kondital: ${typeof x === "number" ? x.toFixed(1) : "–"} · LT2: ${typeof y === "number" ? (unit === "W" ? Math.round(y) : y.toFixed(1)) : "–"} ${unit}${r.economy ? ` · Økon: ${Math.round(r.economy)}` : ""}`
      };
    })
    .filter((p) => typeof p.x === "number" && Number.isFinite(p.x) && typeof p.y === "number" && Number.isFinite(p.y));

  if (pts.length < 2) {
    return `<p class="help-text" style="padding:18px 4px;">Kræver mindst 2 tests med både kondital og LT2 for at tegne grafen.</p>`;
  }

  const w = 540, h = 275, padL = 48, padR = 20, padT = 28, padB = 38;
  const pw = w - padL - padR, ph = h - padT - padB;
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const minX = Math.min(...xs) * 0.95, maxX = Math.max(...xs) * 1.04;
  const minY = Math.min(...ys) * 0.94, maxY = Math.max(...ys) * 1.05;
  const spanX = maxX - minX || 1, spanY = maxY - minY || 1;

  const xPos = (v) => padL + ((v - minX) / spanX) * pw;
  const yPos = (v) => padT + ph - ((v - minY) / spanY) * ph;

  // Linear regression + Pearson r
  const n = pts.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx2 = 0, dy2 = 0;
  for (const p of pts) {
    num += (p.x - mx) * (p.y - my);
    dx2 += (p.x - mx) ** 2;
    dy2 += (p.y - my) ** 2;
  }
  const rVal = dx2 > 0 && dy2 > 0 ? num / Math.sqrt(dx2 * dy2) : null;
  let trendSvg = "";
  if (dx2 > 1e-9) {
    const slope = num / dx2;
    const inter = my - slope * mx;
    const xA = Math.min(...xs), xB = Math.max(...xs);
    trendSvg = `<line x1="${xPos(xA).toFixed(1)}" y1="${yPos(slope * xA + inter).toFixed(1)}" x2="${xPos(xB).toFixed(1)}" y2="${yPos(slope * xB + inter).toFixed(1)}" stroke="#475569" stroke-width="1.7" stroke-dasharray="5 3" opacity="0.75" />`;
  }

  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const yy = padT + ph - f * ph;
    const xx = padL + f * pw;
    return `
      <line x1="${padL}" y1="${yy.toFixed(1)}" x2="${w - padR}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" />
      <text x="${padL - 6}" y="${(yy + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#475569">${(minY + f * spanY).toFixed(unit === "W" ? 0 : 1)}</text>
      <text x="${xx.toFixed(1)}" y="${h - 14}" text-anchor="middle" font-size="9.5" fill="#475569">${(minX + f * spanX).toFixed(0)}</text>
    `;
  }).join("");

  const fCount = pts.filter((p) => p.sex === "Kvinde").length;
  const mCount = pts.length - fCount;

  const dots = pts.map((p) => {
    const cx = xPos(p.x), cy = yPos(p.y);
    const col = p.sex === "Kvinde" ? "#e11d48" : "#0284c7";
    return `
      <g class="scatter-dot-hit" data-aid="${esc(p.athleteId)}" data-tid="${esc(p.testId)}" data-name="${esc(p.name)}" data-sub="${esc(p.sub)}" style="cursor:pointer;">
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10" fill="transparent" />
        <circle class="scatter-dot-vis" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5.1" fill="${col}" fill-opacity="0.86" stroke="#ffffff" stroke-width="1.4" />
      </g>`;
  }).join("");

  return `
    <div class="cohort-scatter-wrap" style="position:relative;">
      <svg viewBox="0 0 ${w} ${h}" class="svg-chart">
        ${grid}
        <line x1="${padL}" y1="${padT + ph}" x2="${w - padR}" y2="${padT + ph}" stroke="#94a3b8" />
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ph}" stroke="#94a3b8" />
        ${trendSvg}
        ${dots}
        <!-- Inline Legend Top-Left -->
        <g transform="translate(${padL + 8}, ${padT - 16})">
          <circle cx="5" cy="0" r="4.5" fill="#e11d48" />
          <text x="14" y="3.5" font-size="9.5" font-weight="700" fill="#334155">Kvinde (n=${fCount})</text>
          <circle cx="96" cy="0" r="4.5" fill="#0284c7" />
          <text x="105" y="3.5" font-size="9.5" font-weight="700" fill="#334155">Mand (n=${mCount})</text>
          ${rVal !== null ? `<text x="188" y="3.5" font-size="9.5" font-weight="700" fill="#475569">· Tendens (r = ${rVal.toFixed(2)})</text>` : ""}
        </g>
        <text x="${padL + pw / 2}" y="${h - 2}" text-anchor="middle" font-size="10" font-weight="600" fill="#334155">${esc(xLabel)}</text>
      </svg>
      <div class="scatter-hover-tooltip hidden"></div>
    </div>
  `;
}

function buildGroupBoxplotSvg(groupsEntries, { yLabel, fmtVal, refLine = null }) {
  const nonEmpty = groupsEntries.filter(([, arr]) => arr && arr.length > 0);
  if (!nonEmpty.length) {
    return `<p class="help-text" style="padding:18px 4px;">Ingen målinger tilgængelige for valgt parameter.</p>`;
  }

  const allVals = nonEmpty.flatMap(([, arr]) => arr.map((x) => x.val));
  if (refLine && typeof refLine.val === "number") allVals.push(refLine.val);

  const w = 540, h = 275, padL = 48, padR = 18, padT = 24, padB = 42;
  const pw = w - padL - padR, ph = h - padT - padB;
  const rawMin = Math.min(...allVals), rawMax = Math.max(...allVals);
  const padSpan = (rawMax - rawMin || 4) * 0.10;
  const minY = rawMin - padSpan, maxY = rawMax + padSpan;
  const spanY = maxY - minY || 1;
  const yPos = (v) => padT + ph - ((v - minY) / spanY) * ph;

  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const yy = padT + ph - f * ph;
    const val = minY + f * spanY;
    return `
      <line x1="${padL}" y1="${yy.toFixed(1)}" x2="${w - padR}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" />
      <text x="${padL - 6}" y="${(yy + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#475569">${val >= 100 ? Math.round(val) : val.toFixed(1)}</text>
    `;
  }).join("");

  const refSvg = refLine && typeof refLine.val === "number"
    ? `
      <line x1="${padL}" y1="${yPos(refLine.val).toFixed(1)}" x2="${w - padR}" y2="${yPos(refLine.val).toFixed(1)}" stroke="#64748b" stroke-width="1.3" stroke-dasharray="3 3" />
      <text x="${w - padR - 4}" y="${(yPos(refLine.val) - 4).toFixed(1)}" text-anchor="end" font-size="9" font-weight="600" fill="#475569">${esc(refLine.label)}</text>
    `
    : "";

  const colW = pw / nonEmpty.length;
  const boxHalfW = Math.min(34, Math.max(14, colW * 0.26));
  const paletteBoxes = ["#6366f1", "#0284c7", "#0d9488", "#d97706", "#7c3aed", "#2563eb", "#059669"];

  const colsSvg = nonEmpty.map(([grpName, items], idx) => {
    const cx = padL + colW * (idx + 0.5);
    const stats = calcQuartiles(items.map((x) => x.val));
    const bCol = grpName.includes("Kvinde") ? "#e11d48" : grpName.includes("Mænd") ? "#0284c7" : paletteBoxes[idx % paletteBoxes.length];
    const yMin = yPos(stats.min), yMax = yPos(stats.max);
    const yQ1 = yPos(stats.q1), yQ3 = yPos(stats.q3), yMed = yPos(stats.median);
    const shortLbl = grpName.replace(/^Løbepakken\s+/i, "");

    const boxPart = items.length >= 2 ? `
      <line x1="${cx.toFixed(1)}" y1="${yMax.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yQ3.toFixed(1)}" stroke="#475569" stroke-width="1.3" />
      <line x1="${cx.toFixed(1)}" y1="${yQ1.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yMin.toFixed(1)}" stroke="#475569" stroke-width="1.3" />
      <line x1="${(cx - boxHalfW * 0.55).toFixed(1)}" y1="${yMax.toFixed(1)}" x2="${(cx + boxHalfW * 0.55).toFixed(1)}" y2="${yMax.toFixed(1)}" stroke="#475569" stroke-width="1.3" />
      <line x1="${(cx - boxHalfW * 0.55).toFixed(1)}" y1="${yMin.toFixed(1)}" x2="${(cx + boxHalfW * 0.55).toFixed(1)}" y2="${yMin.toFixed(1)}" stroke="#475569" stroke-width="1.3" />
      <rect x="${(cx - boxHalfW).toFixed(1)}" y="${yQ3.toFixed(1)}" width="${(boxHalfW * 2).toFixed(1)}" height="${Math.max(1.5, yQ1 - yQ3).toFixed(1)}" fill="${bCol}" fill-opacity="0.18" stroke="${bCol}" stroke-width="1.4" rx="3" />
      <line x1="${(cx - boxHalfW).toFixed(1)}" y1="${yMed.toFixed(1)}" x2="${(cx + boxHalfW).toFixed(1)}" y2="${yMed.toFixed(1)}" stroke="#0f172a" stroke-width="2.1" />
    ` : "";

    const dotsPart = items.map(({ r, val }) => {
      const jit = deterministicJitter(`${r.athleteId}_${r.test.id}`, Math.min(18, boxHalfW * 0.68));
      const dx = cx + jit;
      const dy = yPos(val);
      const dotCol = r.sex === "Kvinde" ? "#e11d48" : "#0284c7";
      const subTxt = `${fmtVal(val)} · Median i gruppe: ${fmtVal(stats.median)}${r.test.date ? ` (${r.test.date})` : ""}`;
      return `
        <g class="scatter-dot-hit" data-aid="${esc(r.athleteId)}" data-tid="${esc(r.test.id)}" data-name="${esc(r.athleteName)} (${esc(shortLbl)})" data-sub="${esc(subTxt)}" style="cursor:pointer;">
          <circle cx="${dx.toFixed(1)}" cy="${dy.toFixed(1)}" r="9" fill="transparent" />
          <circle class="scatter-dot-vis" cx="${dx.toFixed(1)}" cy="${dy.toFixed(1)}" r="4.6" fill="${dotCol}" fill-opacity="0.88" stroke="#ffffff" stroke-width="1.3" />
        </g>`;
    }).join("");

    return `
      ${boxPart}
      ${dotsPart}
      <text x="${cx.toFixed(1)}" y="${h - 20}" text-anchor="middle" font-size="10" font-weight="700" fill="#1e293b">${esc(shortLbl.length > 16 ? shortLbl.slice(0, 15) + "…" : shortLbl)}</text>
      <text x="${cx.toFixed(1)}" y="${h - 7}" text-anchor="middle" font-size="9" fill="#64748b">n=${items.length} · med ${stats.median >= 100 ? Math.round(stats.median) : stats.median.toFixed(1)}</text>
    `;
  }).join("");

  return `
    <div class="cohort-scatter-wrap" style="position:relative;">
      <svg viewBox="0 0 ${w} ${h}" class="svg-chart">
        ${grid}
        <line x1="${padL}" y1="${padT + ph}" x2="${w - padR}" y2="${padT + ph}" stroke="#94a3b8" />
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ph}" stroke="#94a3b8" />
        ${refSvg}
        ${colsSvg}
        <g transform="translate(${padL + 8}, ${padT - 9})">
          <circle cx="4" cy="0" r="4" fill="#e11d48" />
          <text x="12" y="3.2" font-size="9" font-weight="700" fill="#475569">Kvinde</text>
          <circle cx="62" cy="0" r="4" fill="#0284c7" />
          <text x="70" y="3.2" font-size="9" font-weight="700" fill="#475569">Mand</text>
          <text x="112" y="3.2" font-size="9" fill="#64748b">· Sort streg i boks = Median (${esc(yLabel)})</text>
        </g>
      </svg>
      <div class="scatter-hover-tooltip hidden"></div>
    </div>
  `;
}

function buildProgressionBarSvg(progressRows, progDef) {
  const valid = progressRows
    .map((p) => ({ p, val: progDef.fn(p) }))
    .filter((x) => typeof x.val === "number" && Number.isFinite(x.val));

  if (!valid.length) {
    return `<p class="help-text" style="padding:18px 4px;">Kræver udøvere med mindst 2 filtrerede tests med målt værdi på begge tests.</p>`;
  }

  // Sort so best improvements are at the top!
  valid.sort((a, b) => (progDef.goodSign > 0 ? b.val - a.val : a.val - b.val));

  const meanVal = valid.reduce((s, x) => s + x.val, 0) / valid.length;
  const rowH = 17.5;
  const padL = 122, padR = 56, padT = 26, padB = 28;
  const w = 540;
  const ph = Math.max(120, valid.length * rowH);
  const h = padT + ph + padB;
  const pw = w - padL - padR;

  const vals = valid.map((x) => x.val);
  const minV = Math.min(0, ...vals, meanVal) * 1.12;
  const maxV = Math.max(0, ...vals, meanVal) * 1.12;
  const spanV = (maxV - minV) || 1;
  const xPos = (v) => padL + ((v - minV) / spanV) * pw;
  const zeroX = xPos(0);
  const meanX = xPos(meanVal);

  const barsSvg = valid.map(({ p, val }, idx) => {
    const y = padT + idx * rowH + 2;
    const bh = rowH - 4.5;
    const isGood = progDef.goodSign > 0 ? val > 0.001 : val < -0.001;
    const isZero = Math.abs(val) <= 0.001;
    const col = isZero ? "#94a3b8" : isGood ? "#16a34a" : "#dc2626";
    const xEnd = xPos(val);
    const bx = Math.min(zeroX, xEnd);
    const bw = Math.max(2.5, Math.abs(xEnd - zeroX));
    const shortName = p.name.length > 18 ? p.name.slice(0, 17) + "…" : p.name;
    const valTxt = isZero ? "0" : progDef.fmt(val);
    const lblX = val >= 0 ? xEnd + 5 : xEnd - 5;
    const lblAnchor = val >= 0 ? "start" : "end";

    return `
      <g class="scatter-dot-hit" data-aid="${esc(p.athleteId)}" data-tid="${esc(p.lastTestId)}" data-name="${esc(p.name)}" data-sub="${esc(progDef.subFn(p))} · Ændring: ${esc(progDef.fmt(val))}" style="cursor:pointer;">
        <rect x="4" y="${(y - 1.5).toFixed(1)}" width="${w - 8}" height="${rowH}" fill="transparent" />
        <text x="${padL - 7}" y="${(y + bh * 0.78).toFixed(1)}" text-anchor="end" font-size="9.5" font-weight="600" fill="#1e293b">${esc(shortName)}</text>
        <rect x="${bx.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="${col}" fill-opacity="0.86" rx="2.5" />
        <text x="${lblX.toFixed(1)}" y="${(y + bh * 0.78).toFixed(1)}" text-anchor="${lblAnchor}" font-size="9" font-weight="700" fill="${col}">${esc(valTxt)}</text>
      </g>
    `;
  }).join("");

  return `
    <div class="cohort-scatter-wrap prog-chart-scroll-wrap" style="position:relative;max-height:310px;overflow-y:auto;">
      <svg viewBox="0 0 ${w} ${h}" class="svg-chart" style="min-height:${Math.min(275, h)}px;">
        <line x1="${zeroX.toFixed(1)}" y1="${padT - 4}" x2="${zeroX.toFixed(1)}" y2="${padT + ph}" stroke="#0f172a" stroke-width="1.2" />
        <line x1="${meanX.toFixed(1)}" y1="${padT - 4}" x2="${meanX.toFixed(1)}" y2="${padT + ph}" stroke="#0284c7" stroke-width="1.5" stroke-dasharray="4 3" />
        <text x="${padL}" y="15" font-size="9.5" font-weight="700" fill="#0284c7">Gns. ændring: ${esc(progDef.fmt(meanVal))} (n=${valid.length})</text>
        ${barsSvg}
        <text x="${padL + pw / 2}" y="${h - 6}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#475569">${esc(progDef.xLabel)}</text>
      </svg>
      <div class="scatter-hover-tooltip hidden"></div>
    </div>
  `;
}
