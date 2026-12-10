import { installGlobalFocusGuard, restorePendingFocus } from "../focus-guard.js?v=125";
import { parseAthleteTags, isArchivedAthlete } from "../storage.js?v=125";

// js/views/users-view.js — Streamlined Users & Archive page: Name + Category + Tag on left, ONE compact "X aktive tests ▾" popover button + Archive/Edit/Delete on right
let openTestsMenuUid = null;

export function renderUsersPage({
  state,
  activeAthlete,
  showExamples = true,
  viewArchive = false,
  searchQuery = "",
  categoryFilter = "all",
  groupFilter = "all",
  onToggleArchiveView,
  onSearchChange,
  onFilterBarChange,
  onToggleShowExamples,
  onInlineProfileUpdate,
  onToggleArchiveAthlete,
  onJumpToAthleteTest,
  onSelectUser,
  onOpenCreateModal,
  onOpenEditModal,
  onDeleteUser,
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

  // Strictly ONLY tags actively used on at least one user
  const activeTagsOnly = Array.from(
    new Set(
      allNonExampleFiltered
        .flatMap((a) => parseAthleteTags(a.profile))
        .map((g) => String(g || "").trim())
        .filter((g) => Boolean(g) && !g.includes("@"))
    )
  );

  const q = (searchQuery || "").trim().toLowerCase();
  const filtered = pool.filter((a) => {
    const p = a.profile || {};
    if (categoryFilter !== "all" && (p.category || "") !== categoryFilter) return false;
    if (groupFilter !== "all" && !parseAthleteTags(p).includes(groupFilter)) return false;
    if (q) {
      const hay = `${p.name || ""} ${p.email || ""} ${p.category || ""} ${p.groupTag || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const listHtml = filtered.length
    ? filtered.map((ath) => {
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
                  const ic = t.modality === "cycling" ? "🚴" : "🏃";
                  const lbl = t.label || `Test #${t.testNumber || idx + 1}`;
                  return `
                    <button type="button" class="user-tests-dd-item jump-test-btn" data-uid="${ath.id}" data-tid="${t.id}">
                      <span class="utd-title">${ic} ${esc(lbl)}</span>
                      <span class="utd-date mono">${esc(t.date || "")}</span>
                    </button>`;
                }).join("")}
                <button type="button" class="user-tests-dd-item user-tests-dd-new jump-create-test-btn" data-uid="${ath.id}">
                  <span>+ Opret ny test</span>
                </button>
              </div>
            </div>`;

        return `
          <div class="user-list-item user-list-item-slim ${isSel ? "active-user" : ""} ${isArch ? "is-archived-row" : ""}" data-row-uid="${ath.id}">
            <!-- Left: Name + Category + Tag on ONE horizontal line -->
            <div class="user-row-mainline">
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
    : `<div class="help-text" style="padding:18px 8px;text-align:center;">
         ${viewArchive
           ? "Arkivet er tomt (eller ingen arkiverede udøvere matcher din søgning). Klik <strong>📦 Arkivér</strong> på tidligere udøvere for at rydde op i den øverste skifteboks."
           : "Ingen aktive udøvere matcher dit filter."}
       </div>`;

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 style="margin:0;">${viewArchive ? `📦 Arkiverede udøvere (${filtered.length})` : `Aktive udøvere (${filtered.length})`}</h2>
          <p class="card-sub">
            ${viewArchive
              ? "Arkiverede personer gemmes sikkert, men fylder ikke i den øverste skifteboks under testning."
              : "Klik på test-knappen til højre for at hoppe direkte ind på en test, eller sæt tidligere udøvere i arkiv."}
          </p>
        </div>
        <div class="btn-group" style="align-items:center;">
          <div class="archive-mode-switch" role="group" aria-label="Skift mellem aktive og arkiv">
            <button type="button" class="archive-mode-btn ${!viewArchive ? "active" : ""}" data-arch="0">Aktive (${activePool.length})</button>
            <button type="button" class="archive-mode-btn ${viewArchive ? "active" : ""}" data-arch="1">📦 Arkiv (${archivedPool.length})</button>
          </div>
          <label class="checkbox-inline" style="font-size:12px;font-weight:700;margin:0 4px;" title="Vis eller skjul eksempel-udøvere">
            <input type="checkbox" id="usersShowExamplesToggle" ${showExamples !== false ? "checked" : ""} />
            Vis eksempler
          </label>
          <button type="button" id="openCreateUserModalBtn" class="btn btn-primary btn-sm">+ Ny udøver</button>
          <button type="button" id="closeUsersPageBtn" class="btn btn-ghost btn-sm" title="Luk udøveroversigt" aria-label="Luk">✕</button>
        </div>
      </div>

      <div class="card-body">
        <div class="flex-between mb-12" style="gap:10px;flex-wrap:wrap;">
          <input id="usersPageSearchInput" type="text" class="text-input" style="max-width:280px;" value="${esc(searchQuery)}" placeholder="Søg på navn, kategori eller tag..." />

          <div class="filter-chip-bar">
            <button type="button" class="filter-chip cat-f-chip ${categoryFilter === "all" ? "active" : ""}" data-cat="all">Alle</button>
            ${categories.map((cat) => `<button type="button" class="filter-chip cat-f-chip ${categoryFilter === cat ? "active" : ""}" data-cat="${esc(cat)}">${esc(cat)}</button>`).join("")}

            ${activeTagsOnly.length ? `
              <select id="usersGroupFilterSel" class="inline-cat-select" style="margin-left:4px;" title="Filtrér på aktivt tag">
                <option value="all" ${groupFilter === "all" ? "selected" : ""}>Alle aktive tags (${activeTagsOnly.length})</option>
                ${activeTagsOnly.map((g) => `<option value="${esc(g)}" ${groupFilter === g ? "selected" : ""}>🏷️ ${esc(g)}</option>`).join("")}
              </select>
            ` : ""}
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:6px;">${listHtml}</div>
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

  container.querySelectorAll(".archive-mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      openTestsMenuUid = null;
      if (onToggleArchiveView) onToggleArchiveView(btn.dataset.arch === "1");
    });
  });

  container.querySelectorAll(".cat-f-chip").forEach((btn) => {
    btn.addEventListener("click", () => onFilterBarChange({ category: btn.dataset.cat, group: groupFilter }));
  });

  document.getElementById("usersGroupFilterSel")?.addEventListener("change", (e) => {
    onFilterBarChange({ category: categoryFilter, group: e.target.value });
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
  document.getElementById("closeUsersPageBtn")?.addEventListener("click", onCloseUsersPage);

  container.querySelectorAll(".pick-user-btn").forEach((b) => b.addEventListener("click", () => onSelectUser(b.dataset.uid)));
  container.querySelectorAll(".edit-user-btn").forEach((b) => b.addEventListener("click", () => onOpenEditModal(b.dataset.uid)));
  container.querySelectorAll(".del-user-btn").forEach((b) => b.addEventListener("click", () => {
    if (confirm("Slet denne udøver og alle tilhørende tests?")) onDeleteUser(b.dataset.uid);
  }));

  restorePendingFocus(container);
}

function esc(s) { return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }
