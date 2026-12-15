// js/views/tests-hub-view.js — Sticky Unified Filter Deck (matching Tværanalyse) + Fast Recent Tests Overview + Inline Assign Tester
import { parseAthleteTags, isArchivedAthlete, findProtocolMeta, buildHierarchicalTagOptions, tagMatchesFilter } from "../storage.js?v=174";

let openAssignTesterKey = null;
let _thubSearchDebounceTimer = null; // `${athleteId}__${testId}`

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatIsoDateDk(rawDate) {
  const s = String(rawDate || "").trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : (s || "Ingen dato");
}

export function renderTestsHubPage({
  state,
  filters = {},
  onFilterChange,
  onAssignTesterToTest,
  onToggleInvalidTest,
  onOpenTestAtSubTab,
  onCloseTestsHub
}) {
  const container = document.getElementById("testsHubPageContent");
  if (!container) return;

  const q = String(filters.search || "").trim().toLowerCase();
  const rawModFilter = filters.modality || "all";
  const sexFilter = filters.sex || "all";
  const rawCategoryFilter = filters.category || "all";
  const rawGroupFilter = filters.groupTag || "all";
  const rawGasFilter = filters.gasAnalyzer || "all";
  const rawMeterFilter = filters.lactateMeter || "all";
  const testerFilter = filters.tester || "all";
  const includeArchived = Boolean(filters.includeArchived);

  const archivedCount = (state.athletes || []).filter((a) => isArchivedAthlete(a)).length;
  const athletesPool = (state.athletes || []).filter((a) => includeArchived || !isArchivedAthlete(a));

  const allEntries = [];
  const allKnownTesterSet = new Set();
  const gasMachinesSet = new Set();
  const lactateMetersSet = new Set();
  const categoriesSet = new Set();
  const groupsSet = new Set();
  let runTotal = 0;
  let cycTotal = 0;

  for (const ath of athletesPool) {
    const prof = ath.profile || {};
    const tags = parseAthleteTags(prof);
    const isArch = isArchivedAthlete(ath);
    const cat = String(prof.category || "").trim();
    const sex = prof.sex === "Kvinde" ? "Kvinde" : "Mand";

    for (const t of ath.tests || []) {
      const tester = String(t.equipment?.tester || "").trim();
      const gasAnalyzer = String(t.equipment?.gasAnalyzer || "").trim();
      const lactateMeter = String(t.equipment?.lactateMeter || "").trim();
      const mod = t.modality === "cycling" ? "cycling" : "running";

      if (mod === "cycling") cycTotal++;
      else runTotal++;

      if (tester) allKnownTesterSet.add(tester);
      if (gasAnalyzer) gasMachinesSet.add(gasAnalyzer);
      if (lactateMeter) lactateMetersSet.add(lactateMeter);
      if (cat) categoriesSet.add(cat);
      for (const tg of tags) {
        if (tg) groupsSet.add(tg);
      }

      const tpl = findProtocolMeta(mod, t.templateKey, t);
      allEntries.push({
        athleteId: ath.id,
        athleteName: prof.name || "Udøver",
        sex,
        category: cat,
        tags,
        isArch,
        test: t,
        testId: t.id,
        isInvalid: Boolean(t.isInvalidTest),
        date: String(t.date || "").trim(),
        updatedAt: Number(t.updatedAt) || Number(ath.updatedAt) || 0,
        modality: mod,
        protocolLabel: tpl?.label || t.label || "Test",
        gasAnalyzer,
        lactateMeter,
        tester
      });
    }
  }

  // Sort strictly newest test first
  allEntries.sort((a, b) => {
    if (a.date && b.date && a.date !== b.date) return b.date.localeCompare(a.date);
    if (a.date && !b.date) return -1;
    if (!a.date && b.date) return 1;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });

  const thTagOptions = buildHierarchicalTagOptions(allEntries.map((e) => e.tags));
  const validThGroupValues = new Set(thTagOptions.map((o) => o.value));
  const modFilter = (rawModFilter === "running" || rawModFilter === "cycling") ? rawModFilter : "all";
  const categoryFilter = (rawCategoryFilter !== "all" && !categoriesSet.has(rawCategoryFilter)) ? "all" : rawCategoryFilter;
  const groupFilter = (rawGroupFilter !== "all" && !validThGroupValues.has(rawGroupFilter)) ? "all" : rawGroupFilter;
  const gasFilter = (rawGasFilter !== "all" && rawGasFilter !== "__none__" && !gasMachinesSet.has(rawGasFilter)) ? "all" : rawGasFilter;
  const meterFilter = (rawMeterFilter !== "all" && rawMeterFilter !== "__none__" && !lactateMetersSet.has(rawMeterFilter)) ? "all" : rawMeterFilter;

  // Apply non-tester filters first so Tester chip counts & Tester dropdown reflect the active filter context!
  const afterBaseFilters = allEntries.filter((e) => {
    if (modFilter !== "all" && e.modality !== modFilter) return false;
    if (sexFilter !== "all" && e.sex !== sexFilter) return false;
    if (categoryFilter !== "all" && e.category !== categoryFilter) return false;
    if (!tagMatchesFilter(e.tags, groupFilter)) return false;
    if (gasFilter !== "all") {
      if (gasFilter === "__none__") { if (e.gasAnalyzer) return false; }
      else if (e.gasAnalyzer !== gasFilter) return false;
    }
    if (meterFilter !== "all") {
      if (meterFilter === "__none__") { if (e.lactateMeter) return false; }
      else if (e.lactateMeter !== meterFilter) return false;
    }
    return true;
  });

  const testerCounts = new Map();
  let unassignedTesterCount = 0;
  for (const e of afterBaseFilters) {
    if (e.tester) testerCounts.set(e.tester, (testerCounts.get(e.tester) || 0) + 1);
    else unassignedTesterCount++;
  }

  const activeTesterChips = Array.from(testerCounts.keys());
  const allAssignableTesters = Array.from(allKnownTesterSet);
  const effectiveTesterFilter = (testerFilter !== "all" && testerFilter !== "__none__" && !allKnownTesterSet.has(testerFilter))
    ? "all"
    : testerFilter;

  const filtered = afterBaseFilters.filter((e) => {
    if (effectiveTesterFilter !== "all") {
      if (effectiveTesterFilter === "__none__") {
        if (e.tester) return false;
      } else if (e.tester !== effectiveTesterFilter) {
        return false;
      }
    }
    if (q) {
      const hay = `${e.athleteName} ${e.test.label || ""} ${e.protocolLabel} ${e.category} ${e.tags.join(" ")} ${e.tester} ${e.gasAnalyzer} ${e.lactateMeter} ${e.date}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const thubLimit = Number(filters.limit) > 0 ? Number(filters.limit) : 100;
  const visibleFiltered = filtered.slice(0, thubLimit);

  const buildPopoverInnerHtml = (aid, tid) => `
    ${allAssignableTesters.map((tName) => `
      <button type="button" class="tester-combo-option thub-assign-tester-opt" data-uid="${esc(aid)}" data-tid="${esc(tid)}" data-tname="${esc(tName)}">
        <span>👤 ${esc(tName)}</span>
      </button>
    `).join("")}
    <div class="thub-new-tester-row">
      <input type="text" class="compact-input thub-new-tester-inp" data-uid="${esc(aid)}" data-tid="${esc(tid)}" placeholder="Ny tester..." />
      <button type="button" class="btn btn-primary btn-xs thub-save-new-tester-btn" data-uid="${esc(aid)}" data-tid="${esc(tid)}">Gem</button>
    </div>`;

  const rowsHtml = visibleFiltered.length
    ? visibleFiltered.map((e) => {
        const isCyc = e.modality === "cycling";
        const ic = e.isInvalid ? "🚫" : (isCyc ? "🚴" : "🏃");
        const rowKey = `${e.athleteId}__${e.testId}`;
        const isAssignOpen = openAssignTesterKey === rowKey;
        const equipSummary = [e.gasAnalyzer, e.lactateMeter].filter(Boolean).join(" · ");

        const testerColHtml = e.tester
          ? `<span class="badge badge-neutral">👤 ${esc(e.tester)}</span>`
          : `
            <div class="thub-tester-dd-wrap" data-tkey="${esc(rowKey)}" data-uid="${esc(e.athleteId)}" data-tid="${esc(e.testId)}">
              <button type="button" class="thub-add-tester-btn" data-tkey="${esc(rowKey)}" title="Tilknyt tester direkte">
                + Tilføj tester ▾
              </button>
              <div class="thub-tester-popover ${isAssignOpen ? "" : "hidden"}">
                ${isAssignOpen ? buildPopoverInnerHtml(e.athleteId, e.testId) : ""}
              </div>
            </div>`;

        return `
          <div class="tests-hub-row tests-hub-row-simple ${e.isInvalid ? "is-invalid-row" : ""}">
            <div class="thub-col-date mono">
              <strong>${esc(formatIsoDateDk(e.date))}</strong>
            </div>

            <div class="thub-col-who">
              <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                <button type="button" class="user-name-link thub-go-btn" data-uid="${e.athleteId}" data-tid="${e.testId}" data-sub="data" style="min-width:0;">
                  ${esc(e.athleteName)}
                </button>
                <span class="thub-test-pill" style="${e.isInvalid ? "text-decoration:line-through;opacity:0.75;" : ""}">${ic} ${esc(e.test.label || "Test")}</span>
                ${e.isInvalid ? `<span class="badge badge-error" title="Udeladt fra al statistik & fejlmeldinger">🚫 Dårlig test</span>` : ""}
                <span class="help-text">${esc(e.protocolLabel)}</span>
                ${equipSummary ? `<span class="badge badge-neutral" style="font-size:10.5px;background:#f1f5f9;color:#475569;">🫁 ${esc(equipSummary)}</span>` : ""}
                ${e.category ? `<span class="badge badge-cat-pill" style="font-size:10.5px;">${esc(e.category)}</span>` : ""}
                ${e.tags.map((tg) => `<span class="badge badge-tag-pill" style="font-size:10.5px;">🏷️ ${esc(tg)}</span>`).join("")}
                ${e.isArch ? `<span class="badge badge-neutral" style="font-size:10px;">📦 Arkiv</span>` : ""}
              </div>
            </div>

            <div class="thub-col-tester">
              ${testerColHtml}
            </div>

            <div class="thub-col-actions">
              <button type="button" class="btn btn-secondary btn-xs thub-go-btn" data-uid="${e.athleteId}" data-tid="${e.testId}" data-sub="data">Åbn test</button>
              <button type="button" class="btn btn-ghost btn-xs thub-go-btn" data-uid="${e.athleteId}" data-tid="${e.testId}" data-sub="overview">Testrapport</button>
              ${typeof onToggleInvalidTest === "function" ? `
                <button type="button" class="btn btn-ghost btn-xs thub-toggle-invalid-btn" data-uid="${esc(e.athleteId)}" data-tid="${esc(e.testId)}" title="${e.isInvalid ? "Gendan som gyldig test" : "Markér hele testen som dårlig/ugyldig (udelader fra statistik & fejlmeldinger)"}">
                  ${e.isInvalid ? "↺ Gendan" : "🚫"}
                </button>` : ""}
            </div>
          </div>`;
      }).join("")
    : `<div class="help-text" style="padding:22px 10px;text-align:center;">Ingen tests matcher de valgte filtre.</div>`;

  const hasAnyFilterActive = Boolean(
    modFilter !== "all" ||
    sexFilter !== "all" ||
    categoryFilter !== "all" ||
    groupFilter !== "all" ||
    gasFilter !== "all" ||
    meterFilter !== "all" ||
    effectiveTesterFilter !== "all" ||
    q
  );

  container.innerHTML = `
    <!-- Sticky Unified Filter Deck (matches Tværanalyse & docks right below sticky topbar!) -->
    <div class="sticky-hub-deck mb-12">
      <div class="hub-filter-bar-card">
        <div class="hub-filter-row">
          <input
            id="thubSearchInput"
            type="text"
            class="compact-input hub-search-inp"
            value="${esc(filters.search || "")}"
            placeholder="Søg udøver, test, tag..."
            aria-label="Søg i testoversigt"
          />

          <div class="filter-chip-bar" role="group" aria-label="Filtrér på disciplin">
            <button type="button" class="filter-chip thub-mod-chip ${modFilter === "all" ? "active" : ""}" data-mod="all">Alle (${allEntries.length})</button>
            <button type="button" class="filter-chip thub-mod-chip ${modFilter === "running" ? "active" : ""}" data-mod="running">🏃 Løb (${runTotal})</button>
            <button type="button" class="filter-chip thub-mod-chip ${modFilter === "cycling" ? "active" : ""}" data-mod="cycling">🚴 Cykel (${cycTotal})</button>
          </div>

          <select id="thubSexSelect" class="compact-input hub-sel-xs" title="Filtrér på køn">
            <option value="all" ${sexFilter === "all" ? "selected" : ""}>Køn: Alle</option>
            <option value="Mand" ${sexFilter === "Mand" ? "selected" : ""}>♂ Mand</option>
            <option value="Kvinde" ${sexFilter === "Kvinde" ? "selected" : ""}>♀ Kvinde</option>
          </select>

          <select id="thubCatSelect" class="compact-input hub-sel-sm" title="Filtrér på kategori">
            <option value="all">Alle kategorier</option>
            ${Array.from(categoriesSet).map((c) => `<option value="${esc(c)}" ${categoryFilter === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
          </select>

          <select id="thubGroupSelect" class="compact-input hub-sel-sm" title="Filtrér på tag / gruppe (inkl. under-tags)">
            <option value="all">🏷️ Alle tags</option>
            ${thTagOptions.map((o) => `<option value="${esc(o.value)}" ${groupFilter === o.value ? "selected" : ""}>${esc(o.label)}</option>`).join("")}
          </select>

          <select id="thubGasSelect" class="compact-input hub-sel-sm" title="Filtrér på iltmaskine">
            <option value="all" ${gasFilter === "all" ? "selected" : ""}>🫁 Alle iltmaskiner</option>
            ${Array.from(gasMachinesSet).map((g) => `<option value="${esc(g)}" ${gasFilter === g ? "selected" : ""}>🫁 ${esc(g)}</option>`).join("")}
            ${allEntries.some((e) => !e.gasAnalyzer) ? `<option value="__none__" ${gasFilter === "__none__" ? "selected" : ""}>Uden iltmaskine</option>` : ""}
          </select>

          <select id="thubMeterSelect" class="compact-input hub-sel-sm" title="Filtrér på laktatmåler">
            <option value="all" ${meterFilter === "all" ? "selected" : ""}>🩸 Alle laktatmålere</option>
            ${Array.from(lactateMetersSet).map((m) => `<option value="${esc(m)}" ${meterFilter === m ? "selected" : ""}>🩸 ${esc(m)}</option>`).join("")}
            ${allEntries.some((e) => !e.lactateMeter) ? `<option value="__none__" ${meterFilter === "__none__" ? "selected" : ""}>Uden laktatmåler</option>` : ""}
          </select>

          <select id="thubTesterSelect" class="compact-input hub-sel-sm" title="Filtrér på tester">
            <option value="all" ${effectiveTesterFilter === "all" ? "selected" : ""}>👤 Alle testere (${afterBaseFilters.length})</option>
            ${activeTesterChips.map((t) => `<option value="${esc(t)}" ${effectiveTesterFilter === t ? "selected" : ""}>👤 ${esc(t)} (${testerCounts.get(t) || 0})</option>`).join("")}
            ${unassignedTesterCount > 0 ? `<option value="__none__" ${effectiveTesterFilter === "__none__" ? "selected" : ""}>Uden tester (${unassignedTesterCount})</option>` : ""}
          </select>

          <div class="hub-filter-right">
            ${archivedCount > 0 || includeArchived ? `
              <label class="hub-arch-chk" title="Inkludér arkiverede udøvere">
                <input type="checkbox" id="thubIncludeArchivedChk" ${includeArchived ? "checked" : ""} />
                <span>Arkiv${archivedCount > 0 ? ` (${archivedCount})` : ""}</span>
              </label>` : ""}
            ${hasAnyFilterActive ? `<button type="button" id="thubResetFiltersBtn" class="btn btn-ghost btn-xs" title="Nulstil søgning og filtre">↺ Nulstil</button>` : ""}
            <button type="button" id="closeTestsHubBtn" class="btn btn-ghost btn-xs hub-close-x" title="Luk testoversigt">✕</button>
          </div>
        </div>


      </div>
    </div>

    <div class="card">
      <div class="card-body">
        <div class="thub-list">
          ${rowsHtml}
        </div>
        ${filtered.length > thubLimit ? `
          <div style="display:flex;align-items:center;justify-content:center;gap:10px;padding:12px 8px;border-top:1px solid #e2e8f0;">
            <span class="help-text">Viser ${thubLimit} af ${filtered.length} tests</span>
            <button type="button" class="btn btn-secondary btn-xs" id="thubShowMoreBtn">Vis 100 flere</button>
            <button type="button" class="btn btn-ghost btn-xs" id="thubShowAllBtn">Vis alle (${filtered.length})</button>
          </div>
        ` : ""}
      </div>
    </div>
  `;

  const topCountEl = document.getElementById("topbarHubCountPill");
  if (topCountEl) {
    topCountEl.textContent = filtered.length !== allEntries.length
      ? `${filtered.length} af ${allEntries.length} tests`
      : `${filtered.length} ${filtered.length === 1 ? "test" : "tests"}`;
    topCountEl.classList.remove("hidden");
  }

  if (!window.__vo2TestsHubDocClickBound) {
    window.__vo2TestsHubDocClickBound = true;
    document.addEventListener("click", (ev) => {
      if (!openAssignTesterKey) return;
      if (ev.target?.closest?.(".thub-tester-dd-wrap")) return;
      openAssignTesterKey = null;
      document.querySelectorAll(".thub-tester-popover").forEach((p) => p.classList.add("hidden"));
    });
  }

  container.querySelectorAll(".thub-add-tester-btn").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const key = btn.dataset.tkey;
      const wrap = btn.closest(".thub-tester-dd-wrap");
      const pop = wrap?.querySelector(".thub-tester-popover");
      const willOpen = openAssignTesterKey !== key || pop?.classList.contains("hidden");
      document.querySelectorAll(".thub-tester-popover").forEach((p) => p.classList.add("hidden"));
      if (willOpen && pop) {
        openAssignTesterKey = key;
        if (!pop.dataset.hydrated) {
          pop.innerHTML = buildPopoverInnerHtml(wrap?.dataset.uid || "", wrap?.dataset.tid || "");
          pop.dataset.hydrated = "1";
          pop.querySelectorAll(".thub-assign-tester-opt").forEach((opt) => {
            opt.addEventListener("click", (ev2) => {
              ev2.stopPropagation();
              openAssignTesterKey = null;
              if (onAssignTesterToTest) onAssignTesterToTest(opt.dataset.uid, opt.dataset.tid, opt.dataset.tname);
            });
          });
          const saveBtn = pop.querySelector(".thub-save-new-tester-btn");
          const inp = pop.querySelector(".thub-new-tester-inp");
          saveBtn?.addEventListener("click", (ev2) => {
            ev2.stopPropagation();
            const val = String(inp?.value || "").trim();
            if (!val) return;
            openAssignTesterKey = null;
            if (onAssignTesterToTest) onAssignTesterToTest(saveBtn.dataset.uid, saveBtn.dataset.tid, val);
          });
          inp?.addEventListener("keydown", (ev2) => {
            if (ev2.key === "Enter") {
              ev2.preventDefault();
              const val = String(inp.value || "").trim();
              if (!val) return;
              openAssignTesterKey = null;
              if (onAssignTesterToTest) onAssignTesterToTest(inp.dataset.uid, inp.dataset.tid, val);
            } else if (ev2.key === "Escape") {
              openAssignTesterKey = null;
              pop.classList.add("hidden");
            }
          });
        }
        pop.classList.remove("hidden");
        setTimeout(() => pop.querySelector(".thub-new-tester-inp")?.focus(), 20);
      } else {
        openAssignTesterKey = null;
      }
    });
  });

  container.querySelectorAll(".thub-assign-tester-opt").forEach((opt) => {
    opt.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openAssignTesterKey = null;
      if (onAssignTesterToTest) {
        onAssignTesterToTest(opt.dataset.uid, opt.dataset.tid, opt.dataset.tname);
      }
    });
  });

  container.querySelectorAll(".thub-save-new-tester-btn").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const wrap = btn.closest(".thub-new-tester-row");
      const inp = wrap?.querySelector(".thub-new-tester-inp");
      const val = String(inp?.value || "").trim();
      if (!val) return;
      openAssignTesterKey = null;
      if (onAssignTesterToTest) {
        onAssignTesterToTest(btn.dataset.uid, btn.dataset.tid, val);
      }
    });
  });

  container.querySelectorAll(".thub-new-tester-inp").forEach((inp) => {
    inp.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        const val = String(inp.value || "").trim();
        if (!val) return;
        openAssignTesterKey = null;
        if (onAssignTesterToTest) {
          onAssignTesterToTest(inp.dataset.uid, inp.dataset.tid, val);
        }
      } else if (ev.key === "Escape") {
        openAssignTesterKey = null;
        inp.closest(".thub-tester-popover")?.classList.add("hidden");
      }
    });
  });

  const emitFilter = (patch, caretPos = null) => {
    if (onFilterChange) onFilterChange({ ...filters, limit: 100, ...patch }, caretPos);
  };

  document.getElementById("thubSearchInput")?.addEventListener("input", (e) => {
    const val = e.target.value;
    const pos = e.target.selectionStart;
    if (_thubSearchDebounceTimer) clearTimeout(_thubSearchDebounceTimer);
    _thubSearchDebounceTimer = setTimeout(() => {
      _thubSearchDebounceTimer = null;
      emitFilter({ search: val }, pos);
    }, 150);
  });

  document.getElementById("thubShowMoreBtn")?.addEventListener("click", () => {
    emitFilter({ limit: thubLimit + 100 });
  });
  document.getElementById("thubShowAllBtn")?.addEventListener("click", () => {
    emitFilter({ limit: filtered.length });
  });

  document.getElementById("thubIncludeArchivedChk")?.addEventListener("change", (e) => {
    emitFilter({ includeArchived: Boolean(e.target.checked) });
  });

  document.getElementById("thubSexSelect")?.addEventListener("change", (e) => {
    emitFilter({ sex: e.target.value });
  });

  document.getElementById("thubCatSelect")?.addEventListener("change", (e) => {
    emitFilter({ category: e.target.value });
  });

  document.getElementById("thubGroupSelect")?.addEventListener("change", (e) => {
    emitFilter({ groupTag: e.target.value });
  });

  document.getElementById("thubGasSelect")?.addEventListener("change", (e) => {
    emitFilter({ gasAnalyzer: e.target.value });
  });

  document.getElementById("thubMeterSelect")?.addEventListener("change", (e) => {
    emitFilter({ lactateMeter: e.target.value });
  });

  document.getElementById("thubTesterSelect")?.addEventListener("change", (e) => {
    emitFilter({ tester: e.target.value });
  });

  document.getElementById("thubResetFiltersBtn")?.addEventListener("click", () => {
    emitFilter({
      search: "",
      modality: "all",
      sex: "all",
      category: "all",
      groupTag: "all",
      gasAnalyzer: "all",
      lactateMeter: "all",
      tester: "all"
    });
  });

  container.querySelectorAll(".thub-mod-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      openAssignTesterKey = null;
      emitFilter({ modality: chip.dataset.mod });
    });
  });

  document.getElementById("closeTestsHubBtn")?.addEventListener("click", () => {
    if (onCloseTestsHub) onCloseTestsHub();
  });

  container.querySelectorAll(".thub-tester-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      openAssignTesterKey = null;
      emitFilter({ tester: chip.dataset.tester });
    });
  });

  if (typeof onToggleInvalidTest === "function") {
    container.querySelectorAll(".thub-toggle-invalid-btn").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        onToggleInvalidTest(btn.dataset.uid, btn.dataset.tid);
      });
    });
  }

  container.querySelectorAll(".thub-go-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      openAssignTesterKey = null;
      if (onOpenTestAtSubTab) {
        onOpenTestAtSubTab(btn.dataset.uid, btn.dataset.tid, btn.dataset.sub || "data");
      }
    });
  });
}
