import { installGlobalFocusGuard, restorePendingFocus } from "../focus-guard.js?v=174";
import { parseAthleteTags, isArchivedAthlete, buildHierarchicalTagOptions, tagMatchesFilter } from "../storage.js?v=174";

// js/views/users-view.js — Sticky Unified Filter Deck (matching Tværanalyse & Tests) + Streamlined Users & Archive page
let openTestsMenuUid = null;
let selectedUserIds = new Set();
const USERS_PAGE_CHUNK = 100;
let usersVisibleLimit = USERS_PAGE_CHUNK;
let lastUsersFilterSig = "";

export function renderUsersPage({
  state,
  activeAthlete,
  showExamples = true,
  viewArchive = false,
  searchQuery = "",
  sexFilter = "all",
  categoryFilter = "all",
  groupFilter = "all",
  onToggleArchiveView,
  onSearchChange,
  onFilterBarChange,
  onToggleShowExamples,
  onInlineProfileUpdate,
  onToggleArchiveAthlete,
  onJumpToAthleteTest,
  onOpenMoveTestModal,
  onSelectUser,
  onOpenCreateModal,
  onOpenEditModal,
  onDeleteUser,
  onBulkDeleteUsers,
  onOpenTagManager,
  onCloseUsersPage
}) {
  installGlobalFocusGuard();
  const container = document.getElementById("usersPageContent");
  if (!container) return;

  const allNonExampleFiltered = state.athletes || [];
  const activePool = allNonExampleFiltered.filter((a) => !isArchivedAthlete(a));
  const archivedPool = allNonExampleFiltered.filter((a) => isArchivedAthlete(a));
  const pool = viewArchive ? archivedPool : activePool;

  const categories = state.labSettings?.knownCategories || ["Højskoleelev", "Efterskoleelev", "Ekstern", "Gymnasie"];

  // Strictly ONLY tags actively used on at least one user, built into a fast nested hierarchy (`/` standard + `:`, `::`, `>`)
  const tagOptions = buildHierarchicalTagOptions(allNonExampleFiltered.map((a) => parseAthleteTags(a.profile)));
  const activeTagsOnly = tagOptions.map((o) => o.value);
  const effectiveGroupFilter = (groupFilter !== "all" && !activeTagsOnly.includes(groupFilter)) ? "all" : groupFilter;

  const q = (searchQuery || "").trim().toLowerCase();
  const filtered = pool.filter((a) => {
    const p = a.profile || {};
    const sex = p.sex === "Kvinde" ? "Kvinde" : "Mand";
    if (sexFilter !== "all" && sex !== sexFilter) return false;
    if (categoryFilter !== "all") {
      if (categoryFilter === "__none__") {
        if (p.category) return false;
      } else if ((p.category || "") !== categoryFilter) {
        return false;
      }
    }
    if (!tagMatchesFilter(parseAthleteTags(p), effectiveGroupFilter)) return false;
    if (q) {
      const hay = `${p.name || ""} ${p.email || ""} ${p.category || ""} ${p.groupTag || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const filterSig = `${viewArchive ? 1 : 0}|${q}|${sexFilter}|${categoryFilter}|${effectiveGroupFilter}`;
  if (filterSig !== lastUsersFilterSig) {
    lastUsersFilterSig = filterSig;
    usersVisibleLimit = USERS_PAGE_CHUNK;
  }
  const renderedRows = filtered.slice(0, usersVisibleLimit);
  const remainingCount = Math.max(0, filtered.length - renderedRows.length);

  // Keep selection strictly scoped to currently visible (filtered) users so hidden users can never be accidentally trashed
  const visibleIdSet = new Set(filtered.map((a) => a.id));
  for (const id of Array.from(selectedUserIds)) {
    if (!visibleIdSet.has(id)) selectedUserIds.delete(id);
  }
  const selectedCount = selectedUserIds.size;
  const allVisibleSelected = filtered.length > 0 && selectedCount === filtered.length;
  const someVisibleSelected = selectedCount > 0 && selectedCount < filtered.length;

    // Update Topbar title & count pill (right next to VO2 + "+ Ny udøver" button!)
  const topNameEl = document.querySelector("#topbarHubTitleBox .tht-name");
  if (topNameEl) {
    topNameEl.textContent = viewArchive ? "📦 Arkiv · Udøvere" : "👤 Udøvere";
  }
  const topCountEl = document.getElementById("topbarHubCountPill");
  if (topCountEl) {
    topCountEl.textContent = filtered.length !== pool.length
      ? `${filtered.length} af ${pool.length}`
      : `${filtered.length} ${viewArchive ? "arkiverede" : (filtered.length === 1 ? "aktiv" : "aktive")}`;
    topCountEl.classList.remove("hidden");
  }

  const listHtml = renderedRows.length
    ? renderedRows.map((ath) => {
        const isSel = ath.id === activeAthlete?.id;
        const p = ath.profile || {};
        const isArch = isArchivedAthlete(ath);
        const tests = Array.isArray(ath.tests) ? ath.tests : [];
        const testCount = tests.length;
        const countLabel = testCount === 1 ? "1 aktiv test" : `${testCount} aktive tests`;
        const isMenuOpen = openTestsMenuUid === ath.id && testCount > 0;

        // Sort tests newest date first inside dropdown so latest test is right at the top
        const sortedTests = [...tests].sort((a, b) => {
          const da = String(a?.date || "").trim();
          const db = String(b?.date || "").trim();
          if (da && db && da !== db) return db.localeCompare(da);
          return (Number(b?.testNumber) || 0) - (Number(a?.testNumber) || 0);
        });

        const testDropdownHtml = testCount === 0
          ? `<button type="button" class="btn btn-ghost btn-xs jump-create-test-btn" data-uid="${ath.id}" title="Opret første test på ${esc(p.name || "udøver")}">+ Opret test</button>`
          : `
            <div class="user-tests-dd-wrap" data-dd-uid="${ath.id}">
              <button
                type="button"
                class="user-tests-count-btn toggle-tests-dd-btn ${isMenuOpen ? "is-open" : ""}"
                data-uid="${ath.id}"
                aria-expanded="${isMenuOpen ? "true" : "false"}"
              >
                <span>${esc(countLabel)}</span>
                <span class="dd-caret">▾</span>
              </button>
              <div class="user-tests-dd-menu ${isMenuOpen ? "" : "hidden"}" role="menu">
                ${sortedTests.map((t, idx) => {
                  const ic = t.isInvalidTest ? "🚫" : (t.modality === "cycling" ? "🚴" : "🏃");
                  const lbl = t.label || `Test #${t.testNumber || idx + 1}`;
                  return `
                    <div class="user-tests-dd-row">
                      <button type="button" class="user-tests-dd-item jump-test-btn" data-uid="${ath.id}" data-tid="${t.id}">
                        <span class="utd-title" style="${t.isInvalidTest ? "opacity:0.55;text-decoration:line-through;" : ""}">${ic} ${esc(lbl)}</span>
                        <span class="utd-date mono">${esc(t.date || "")}</span>
                      </button>
                      <button type="button" class="user-tests-dd-move move-test-btn" data-uid="${ath.id}" data-tid="${t.id}" title="Flyt test til anden eller ny udøver" aria-label="Flyt test">↗</button>
                    </div>`;
                }).join("")}
                <button type="button" class="user-tests-dd-item user-tests-dd-new jump-create-test-btn" data-uid="${ath.id}">
                  <span>+ Opret ny test</span>
                </button>
              </div>
            </div>`;

        const isChecked = selectedUserIds.has(ath.id);
        return `
          <div class="user-list-item user-list-item-slim ${isSel ? "active-user" : ""} ${isArch ? "is-archived-row" : ""} ${isChecked ? "is-selected-row" : ""}" data-row-uid="${ath.id}">
            <!-- Left: Checkbox + Name + Category + Tag on ONE horizontal line -->
            <div class="user-row-mainline">
              <input
                type="checkbox"
                class="user-row-chk"
                data-uid="${ath.id}"
                ${isChecked ? "checked" : ""}
                aria-label="Vælg ${esc(p.name || "udøver")}"
                title="Vælg ${esc(p.name || "udøver")}"
              />
              <button type="button" class="user-name-link pick-user-btn" data-uid="${ath.id}" title="Åbn ${esc(p.name || "udøver")}">
                ${esc(p.name || "Udøver")}
              </button>

              <select class="inline-cat-select row-cat-sel" data-uid="${ath.id}" title="Tildel kategori">
                <option value="" ${!p.category ? "selected" : ""}>+ Kategori</option>
                ${categories.map((cat) => `<option value="${esc(cat)}" ${p.category === cat ? "selected" : ""}>${esc(cat)}</option>`).join("")}
              </select>

              <input
                type="text"
                list="knownGroupsList"
                class="inline-tag-input row-tag-inp"
                data-uid="${ath.id}"
                placeholder="+ Tag"
                value="${esc(parseAthleteTags(p).join(", "))}"
                title="Vælg aktivt tag eller skriv nyt tag"
              />

              ${p.consentAccepted ? `<span class="badge badge-success" style="font-size:10.5px;padding:2px 6px;" title="Samtykke givet">✓ Samtykke</span>` : ""}
              ${isArch ? `<span class="badge badge-neutral" style="font-size:10.5px;">📦 Arkiveret</span>` : ""}
            </div>

            <!-- Right: ONE compact "X aktive tests ▾" dropdown button + Archive + Edit + Delete -->
            <div class="user-row-actions">
              ${testDropdownHtml}
              <button
                type="button"
                class="btn btn-ghost btn-xs archive-user-btn"
                data-uid="${ath.id}"
                title="${isArch ? "Hent tilbage fra arkiv til aktiv udøverliste og øverste skifteboks" : "Sæt i arkiv (skjules fra den øverste skifteboks og den aktive liste, men alle data bevares)"}"
              >${isArch ? "↩ Aktivér" : "📦 Arkivér"}</button>
              <button type="button" class="btn btn-ghost btn-xs edit-user-btn" data-uid="${ath.id}">Ret</button>
              <button type="button" class="btn btn-danger btn-xs del-user-btn" data-uid="${ath.id}">Slet</button>
            </div>
          </div>`;
      }).join("")
    : `<div class="help-text" style="padding:22px 10px;text-align:center;">
         ${viewArchive
           ? "Arkivet er tomt (eller ingen arkiverede udøvere matcher dit filter). Klik <strong>📦 Arkivér</strong> på tidligere udøvere for at rydde op i den øverste skifteboks."
           : "Ingen aktive udøvere matcher de valgte filtre."}
       </div>`;

  const hasAnyFilterActive = Boolean(
    q ||
    sexFilter !== "all" ||
    categoryFilter !== "all" ||
    effectiveGroupFilter !== "all"
  );
  const hasUnassignedCat = pool.some((a) => !a.profile?.category);

  container.innerHTML = `
    <!-- Single-Row Sticky Unified Filter Bar (matches Tværanalyse, Udstyrsvurdering & Tests!) -->
    <div class="sticky-hub-deck mb-12">
      <div class="hub-filter-bar-card">
        <div class="hub-filter-row">
          <input
            id="usersPageSearchInput"
            type="text"
            class="compact-input hub-search-inp"
            value="${esc(searchQuery)}"
            placeholder="Søg på navn, kategori, tag..."
            aria-label="Søg i udøveroversigt"
          />

          <div class="filter-chip-bar" role="group" aria-label="Skift mellem aktive og arkiverede udøvere">
            <button type="button" class="filter-chip archive-mode-chip ${!viewArchive ? "active" : ""}" data-arch="0">Aktive (${activePool.length})</button>
            <button type="button" class="filter-chip archive-mode-chip ${viewArchive ? "active" : ""}" data-arch="1">📦 Arkiv (${archivedPool.length})</button>
          </div>

          <select id="usersSexFilterSel" class="compact-input hub-sel-xs" title="Filtrér på køn">
            <option value="all" ${sexFilter === "all" ? "selected" : ""}>Køn: Alle</option>
            <option value="Mand" ${sexFilter === "Mand" ? "selected" : ""}>♂ Mand</option>
            <option value="Kvinde" ${sexFilter === "Kvinde" ? "selected" : ""}>♀ Kvinde</option>
          </select>

          <select id="usersCatFilterSel" class="compact-input hub-sel-sm" title="Filtrér på kategori">
            <option value="all" ${categoryFilter === "all" ? "selected" : ""}>Alle kategorier</option>
            ${categories.map((cat) => `<option value="${esc(cat)}" ${categoryFilter === cat ? "selected" : ""}>${esc(cat)}</option>`).join("")}
            ${hasUnassignedCat ? `<option value="__none__" ${categoryFilter === "__none__" ? "selected" : ""}>Uden kategori</option>` : ""}
          </select>

          <select id="usersGroupFilterSel" class="compact-input hub-sel-sm" title="Filtrér på aktivt tag (inkl. under-tags)">
            <option value="all" ${effectiveGroupFilter === "all" ? "selected" : ""}>🏷️ Alle tags</option>
            ${tagOptions.map((o) => `<option value="${esc(o.value)}" ${effectiveGroupFilter === o.value ? "selected" : ""}>${esc(o.label)}</option>`).join("")}
          </select>
          <button type="button" id="usersManageTagsBtn" class="btn btn-secondary btn-xs" title="Saml, omdøb og nest eksisterende tags under overgrupper">🏷️ Saml tags</button>

          <div class="hub-filter-right">
            <label class="hub-arch-chk" title="Vis eller skjul eksempel-udøvere">
              <input type="checkbox" id="usersShowExamplesToggle" ${showExamples !== false ? "checked" : ""} />
              <span>Eksempler</span>
            </label>
            ${hasAnyFilterActive ? `<button type="button" id="usersResetFiltersBtn" class="btn btn-ghost btn-xs" title="Nulstil søgning og filtre">↺ Nulstil</button>` : ""}
            <button type="button" id="closeUsersPageBtn" class="btn btn-ghost btn-xs hub-close-x" title="Luk udøveroversigt" aria-label="Luk">✕</button>
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-body">
        ${filtered.length > 0 ? `
        <div class="users-bulk-bar">
          <div class="users-bulk-left">
            <label class="users-bulk-select-all" title="Vælg eller fravælg alle synlige udøvere i det aktuelle filter">
              <input type="checkbox" id="usersSelectAllVisibleChk" ${allVisibleSelected ? "checked" : ""} />
              <span>Vælg alle synlige (${filtered.length})</span>
            </label>
            ${selectedCount > 0 ? `
              <span class="badge badge-neutral" style="font-size:11.5px;">${selectedCount} valgt</span>
              <button type="button" id="usersClearSelectionBtn" class="btn btn-ghost btn-xs">Ryd valg</button>
            ` : ""}
          </div>
          <div class="users-bulk-right">
            ${selectedCount > 0 ? `
              <button type="button" id="usersBulkTrashBtn" class="btn btn-danger btn-xs" title="Flyt alle valgte udøvere og deres tests til papirkurven">
                🗑️ Flyt valgte til papirkurv (${selectedCount})
              </button>
            ` : ""}
          </div>
        </div>` : ""}
        <div style="display:flex;flex-direction:column;gap:6px;">${listHtml}</div>
        ${remainingCount > 0 ? `
          <div style="display:flex;justify-content:center;align-items:center;gap:10px;padding:12px 0 4px;">
            <span class="help-text">Viser ${renderedRows.length} af ${filtered.length} udøvere (alle ${filtered.length} kan stadig vælges samlet øverst)</span>
            <button type="button" id="usersShowMoreBtn" class="btn btn-secondary btn-xs">Vis ${Math.min(USERS_PAGE_CHUNK, remainingCount)} flere</button>
          </div>
        ` : ""}
      </div>
    </div>
  `;

  // Close open tests dropdown when clicking anywhere outside `.user-tests-dd-wrap`
  if (!window.__vo2UserTestsDdDocBound) {
    window.__vo2UserTestsDdDocBound = true;
    document.addEventListener("click", (ev) => {
      if (!openTestsMenuUid) return;
      if (ev.target?.closest?.(".user-tests-dd-wrap")) return;
      openTestsMenuUid = null;
      document.querySelectorAll(".user-tests-dd-menu").forEach((m) => m.classList.add("hidden"));
      document.querySelectorAll(".toggle-tests-dd-btn").forEach((b) => b.classList.remove("is-open"));
    });
  }

  container.querySelectorAll(".toggle-tests-dd-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const uid = btn.dataset.uid;
      const wrap = btn.closest(".user-tests-dd-wrap");
      const menu = wrap?.querySelector(".user-tests-dd-menu");
      const willOpen = openTestsMenuUid !== uid || menu?.classList.contains("hidden");

      // Close all others first
      document.querySelectorAll(".user-tests-dd-menu").forEach((m) => m.classList.add("hidden"));
      document.querySelectorAll(".toggle-tests-dd-btn").forEach((b) => b.classList.remove("is-open"));

      if (willOpen && menu) {
        openTestsMenuUid = uid;
        menu.classList.remove("hidden");
        btn.classList.add("is-open");
      } else {
        openTestsMenuUid = null;
      }
    });
  });

  const sInp = document.getElementById("usersPageSearchInput");
  sInp?.addEventListener("input", (e) => {
    const pos = e.target.selectionStart;
    onSearchChange(e.target.value, pos);
  });

  container.querySelectorAll(".archive-mode-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      openTestsMenuUid = null;
      if (onToggleArchiveView) onToggleArchiveView(btn.dataset.arch === "1");
    });
  });

  document.getElementById("usersSexFilterSel")?.addEventListener("change", (e) => {
    onFilterBarChange({ sex: e.target.value, category: categoryFilter, group: effectiveGroupFilter });
  });

  document.getElementById("usersCatFilterSel")?.addEventListener("change", (e) => {
    onFilterBarChange({ sex: sexFilter, category: e.target.value, group: effectiveGroupFilter });
  });

  document.getElementById("usersGroupFilterSel")?.addEventListener("change", (e) => {
    onFilterBarChange({ sex: sexFilter, category: categoryFilter, group: e.target.value });
  });

  document.getElementById("usersManageTagsBtn")?.addEventListener("click", () => {
    if (onOpenTagManager) onOpenTagManager();
  });

  document.getElementById("usersResetFiltersBtn")?.addEventListener("click", () => {
    onSearchChange("", 0);
    onFilterBarChange({ sex: "all", category: "all", group: "all" });
  });

  container.querySelectorAll(".row-cat-sel").forEach((sel) => {
    sel.addEventListener("change", () => {
      onInlineProfileUpdate(sel.dataset.uid, { category: sel.value });
    });
  });

  container.querySelectorAll(".row-tag-inp").forEach((inp) => {
    inp.addEventListener("change", () => {
      onInlineProfileUpdate(inp.dataset.uid, { groupTag: inp.value.trim() });
    });
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        inp.blur();
      }
    });
  });

  container.querySelectorAll(".archive-user-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      openTestsMenuUid = null;
      if (onToggleArchiveAthlete) onToggleArchiveAthlete(btn.dataset.uid);
    });
  });

  container.querySelectorAll(".jump-test-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      openTestsMenuUid = null;
      if (onJumpToAthleteTest) onJumpToAthleteTest(btn.dataset.uid, btn.dataset.tid);
    });
  });
  container.querySelectorAll(".move-test-btn").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openTestsMenuUid = null;
      document.querySelectorAll(".user-tests-dd-menu").forEach((m) => m.classList.add("hidden"));
      document.querySelectorAll(".toggle-tests-dd-btn").forEach((b) => b.classList.remove("is-open"));
      if (onOpenMoveTestModal) onOpenMoveTestModal(btn.dataset.uid, btn.dataset.tid);
    });
  });

  container.querySelectorAll(".jump-create-test-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      openTestsMenuUid = null;
      if (onJumpToAthleteTest) onJumpToAthleteTest(btn.dataset.uid, null, true);
    });
  });

  document.getElementById("usersShowExamplesToggle")?.addEventListener("change", (e) => {
    if (typeof onToggleShowExamples === "function") onToggleShowExamples(Boolean(e.target.checked));
  });
  document.getElementById("openCreateUserModalBtn")?.addEventListener("click", onOpenCreateModal);
  document.getElementById("usersShowMoreBtn")?.addEventListener("click", () => {
    usersVisibleLimit += USERS_PAGE_CHUNK;
    renderUsersPage({
      state, activeAthlete, showExamples, viewArchive, searchQuery,
      sexFilter, categoryFilter, groupFilter,
      onToggleArchiveView, onSearchChange, onFilterBarChange, onToggleShowExamples,
      onInlineProfileUpdate, onToggleArchiveAthlete, onJumpToAthleteTest, onOpenMoveTestModal,
      onSelectUser, onOpenCreateModal, onOpenEditModal, onDeleteUser, onBulkDeleteUsers, onCloseUsersPage
    });
  });
  document.getElementById("closeUsersPageBtn")?.addEventListener("click", onCloseUsersPage);

  container.querySelectorAll(".pick-user-btn").forEach((b) => b.addEventListener("click", () => onSelectUser(b.dataset.uid)));
  container.querySelectorAll(".edit-user-btn").forEach((b) => b.addEventListener("click", () => onOpenEditModal(b.dataset.uid)));
  const selectAllChk = document.getElementById("usersSelectAllVisibleChk");
  if (selectAllChk) {
    selectAllChk.indeterminate = someVisibleSelected;
    selectAllChk.addEventListener("change", (e) => {
      if (e.target.checked) {
        filtered.forEach((a) => selectedUserIds.add(a.id));
      } else {
        selectedUserIds.clear();
      }
      renderUsersPage({
        state, activeAthlete, showExamples, viewArchive, searchQuery,
        sexFilter, categoryFilter, groupFilter,
        onToggleArchiveView, onSearchChange, onFilterBarChange, onToggleShowExamples,
        onInlineProfileUpdate, onToggleArchiveAthlete, onJumpToAthleteTest, onOpenMoveTestModal,
        onSelectUser, onOpenCreateModal, onOpenEditModal, onDeleteUser, onBulkDeleteUsers, onCloseUsersPage
      });
    });
  }

  document.getElementById("usersClearSelectionBtn")?.addEventListener("click", () => {
    selectedUserIds.clear();
    renderUsersPage({
      state, activeAthlete, showExamples, viewArchive, searchQuery,
      sexFilter, categoryFilter, groupFilter,
      onToggleArchiveView, onSearchChange, onFilterBarChange, onToggleShowExamples,
      onInlineProfileUpdate, onToggleArchiveAthlete, onJumpToAthleteTest, onOpenMoveTestModal,
      onSelectUser, onOpenCreateModal, onOpenEditModal, onDeleteUser, onBulkDeleteUsers, onCloseUsersPage
    });
  });

  container.querySelectorAll(".user-row-chk").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      const uid = chk.dataset.uid;
      if (e.target.checked) selectedUserIds.add(uid);
      else selectedUserIds.delete(uid);
      renderUsersPage({
        state, activeAthlete, showExamples, viewArchive, searchQuery,
        sexFilter, categoryFilter, groupFilter,
        onToggleArchiveView, onSearchChange, onFilterBarChange, onToggleShowExamples,
        onInlineProfileUpdate, onToggleArchiveAthlete, onJumpToAthleteTest, onOpenMoveTestModal,
        onSelectUser, onOpenCreateModal, onOpenEditModal, onDeleteUser, onBulkDeleteUsers, onCloseUsersPage
      });
    });
  });

  document.getElementById("usersBulkTrashBtn")?.addEventListener("click", () => {
    const ids = Array.from(selectedUserIds);
    if (!ids.length) return;
    const label = ids.length === 1 ? "1 udøver" : `${ids.length} udøvere`;
    if (confirm(`Flyt ${label} og alle tilhørende tests til papirkurven?`)) {
      selectedUserIds.clear();
      if (typeof onBulkDeleteUsers === "function") {
        onBulkDeleteUsers(ids);
      } else if (typeof onDeleteUser === "function") {
        ids.forEach((id) => onDeleteUser(id));
      }
    }
  });

  container.querySelectorAll(".del-user-btn").forEach((b) => b.addEventListener("click", () => {
    if (confirm("Slet denne udøver og alle tilhørende tests?")) {
      selectedUserIds.delete(b.dataset.uid);
      onDeleteUser(b.dataset.uid);
    }
  }));

  restorePendingFocus(container);
}

function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }
