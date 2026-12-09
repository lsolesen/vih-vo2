import { installGlobalFocusGuard, restorePendingFocus } from "../focus-guard.js";
import { parseAthleteTags, normalizeSexValue } from "../storage.js";

// js/views/users-view.js — Clean dedicated Users page with inline Category & Group/Tag assignment + Category, Group & Tester filters
export function renderUsersPage({
  state,
  activeAthlete,
  showExamples = true,
  searchQuery = "",
  categoryFilter = "all",
  groupFilter = "all",
  testerFilter = "all",
  onSearchChange,
  onFilterBarChange,
  onToggleShowExamples,
  onInlineProfileUpdate,
  onSelectUser,
  onOpenCreateModal,
  onOpenEditModal,
  onDeleteUser,
  onCloseUsersPage
}) {
  installGlobalFocusGuard();
  const container = document.getElementById("usersPageContent");
  if (!container) return;

  const categories = state.labSettings?.knownCategories || ["Højskoleelev", "Efterskoleelev", "Ekstern", "Gymnasie"];
  const allGroups = Array.from(
    new Set(
      (state.athletes || [])
        .flatMap((a) => parseAthleteTags(a.profile))
        .map((g) => String(g || "").trim())
        .filter((g) => Boolean(g) && !g.includes("@"))
    )
  );

  const allTesters = Array.from(
    new Set([
      ...(state.labSettings?.knownTesters || []).map((t) => String(t || "").trim()).filter(Boolean),
      ...(state.athletes || []).flatMap((a) =>
        (a.tests || []).map((t) => String(t.equipment?.tester || "").trim()).filter(Boolean)
      )
    ])
  );
  const hasAnyUnassignedTest = (state.athletes || []).some(
    (a) => !(a.tests || []).length || (a.tests || []).some((t) => !String(t.equipment?.tester || "").trim())
  );

  const getAthleteTesters = (ath) =>
    Array.from(
      new Set((ath.tests || []).map((t) => String(t.equipment?.tester || "").trim()).filter(Boolean))
    );

  const q = (searchQuery || "").trim().toLowerCase();
  const filtered = (state.athletes || []).filter((a) => {
    const p = a.profile || {};
    const athTesters = getAthleteTesters(a);

    if (categoryFilter !== "all" && (p.category || "") !== categoryFilter) return false;
    if (groupFilter !== "all" && !parseAthleteTags(p).includes(groupFilter)) return false;

    if (testerFilter !== "all") {
      if (testerFilter === "__none__") {
        const hasUntestedOrBlank = !(a.tests || []).length || (a.tests || []).some((t) => !String(t.equipment?.tester || "").trim());
        if (!hasUntestedOrBlank) return false;
      } else if (!athTesters.includes(testerFilter)) {
        return false;
      }
    }

    if (q) {
      const hay = `${p.name || ""} ${p.email || ""} ${p.category || ""} ${p.groupTag || ""} ${athTesters.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const listHtml = filtered.length
    ? filtered.map((ath) => {
        const isSel = ath.id === activeAthlete?.id;
        const p = ath.profile || {};
        const sexClean = normalizeSexValue(p.sex) || "–";
        const lastTest = ath.tests?.[ath.tests.length - 1];
        const lastMetrics = lastTest?.sessionMetrics
          ? ` · Seneste måling: ${lastTest.sessionMetrics.weightKg ?? "–"} kg / ${lastTest.sessionMetrics.heightCm ?? "–"} cm`
          : "";
        const athTesters = getAthleteTesters(ath);
        const testersNote = athTesters.length ? ` · Tester: ${athTesters.join(", ")}` : "";

        const testCount = (ath.tests || []).length;
        const testBadgeText = testCount === 1 ? "1 aktiv test" : `${testCount} aktive tests`;

        return `
          <div class="user-list-item ${isSel ? "active-user" : ""}" data-row-uid="${ath.id}">
            <div style="flex:1;min-width:240px;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <strong style="font-size:14.5px;">${esc(p.name || "Udøver")}</strong>
                <span class="badge ${testCount > 0 ? "badge-success" : "badge-neutral"}">${esc(testBadgeText)}</span>
                ${p.consentAccepted ? `<span class="badge badge-success" title="Samtykke givet${p.consentAcceptedAt ? ` (${esc(String(p.consentAcceptedAt).slice(0, 10))})` : ""}">✓ Samtykke</span>` : ""}
                <span class="help-text">${esc(sexClean)} · Født: ${esc(p.dob || "–")}${p.email ? ` · ✉️ ${esc(p.email)}` : ""}${lastMetrics}${esc(testersNote)}</span>
              </div>
              <div class="user-inline-tags">
                <select class="inline-cat-select row-cat-sel" data-uid="${ath.id}" title="Tildel kategori direkte">
                  <option value="" ${!p.category ? "selected" : ""}>+ Vælg kategori</option>
                  ${categories.map((cat) => `<option value="${esc(cat)}" ${p.category === cat ? "selected" : ""}>${esc(cat)}</option>`).join("")}
                </select>
                <input
                  type="text"
                  list="knownGroupsList"
                  class="inline-tag-input row-tag-inp"
                  data-uid="${ath.id}"
                  placeholder="+ Tags (adskil med komma)"
                  value="${esc(parseAthleteTags(p).join(", "))}"
                  title="Skriv eller vælg gruppe/tag (tryk Enter eller klik ud for at gemme)"
                />
              </div>
            </div>
            <div class="btn-group">
              <button type="button" class="btn ${isSel ? "btn-primary" : "btn-secondary"} btn-sm pick-user-btn" data-uid="${ath.id}">${isSel ? "Valgt" : "Vælg"}</button>
              <button type="button" class="btn btn-ghost btn-sm edit-user-btn" data-uid="${ath.id}">Ret</button>
              <button type="button" class="btn btn-danger btn-sm del-user-btn" data-uid="${ath.id}">Slet</button>
            </div>
          </div>`;
      }).join("")
    : `<p class="help-text">Ingen udøvere matcher dit filter.</p>`;

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2>Udøvere (${filtered.length} af ${state.athletes.length})</h2>
          <p class="card-sub">Giv udøvere <strong>Kategori</strong> (f.eks. Højskoleelev, Efterskoleelev, Ekstern, Gymnasie) og <strong>Gruppe/Tag</strong> (f.eks. Løbepakke E2026) direkte på rækken.</p>
        </div>
        <div class="btn-group" style="align-items:center;">
          <label class="checkbox-inline" style="font-size:12px;font-weight:700;margin-right:4px;" title="Vis eller skjul udøvere med kategori/tag Eksempel">
            <input type="checkbox" id="usersShowExamplesToggle" ${showExamples !== false ? "checked" : ""} />
            Vis eksempler
          </label>
          <button type="button" id="openCreateUserModalBtn" class="btn btn-primary btn-sm">+ Ny udøver</button>
          <button type="button" id="closeUsersPageBtn" class="btn btn-ghost btn-sm" title="Luk udøveroversigt" aria-label="Luk">✕</button>
        </div>
      </div>
      <div class="card-body">
        <div class="flex-between mb-12" style="gap:10px;flex-wrap:wrap;">
          <input id="usersPageSearchInput" type="text" class="text-input" style="max-width:300px;" value="${esc(searchQuery)}" placeholder="Søg på navn, kategori, tag eller tester..." />

          <div class="filter-chip-bar">
            <button type="button" class="filter-chip cat-f-chip ${categoryFilter === "all" ? "active" : ""}" data-cat="all">Alle</button>
            ${categories.map((cat) => `<button type="button" class="filter-chip cat-f-chip ${categoryFilter === cat ? "active" : ""}" data-cat="${esc(cat)}">${esc(cat)}</button>`).join("")}

            ${allGroups.length ? `
              <select id="usersGroupFilterSel" class="inline-cat-select" style="margin-left:4px;" title="Filtrér på gruppe / tag">
                <option value="all" ${groupFilter === "all" ? "selected" : ""}>Alle grupper/tags</option>
                ${allGroups.map((g) => `<option value="${esc(g)}" ${groupFilter === g ? "selected" : ""}>🏷️ ${esc(g)}</option>`).join("")}
              </select>
            ` : ""}

            <select id="usersTesterFilterSel" class="inline-cat-select" style="margin-left:2px;" title="Filtrér på hvem der har testet udøveren">
              <option value="all" ${testerFilter === "all" ? "selected" : ""}>Alle testere</option>
              ${allTesters.map((tName) => `<option value="${esc(tName)}" ${testerFilter === tName ? "selected" : ""}>👤 ${esc(tName)}</option>`).join("")}
              ${hasAnyUnassignedTest ? `<option value="__none__" ${testerFilter === "__none__" ? "selected" : ""}>Uden angivet tester</option>` : ""}
            </select>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:8px;">${listHtml}</div>
      </div>
    </div>
  `;

  const sInp = document.getElementById("usersPageSearchInput");
  sInp?.addEventListener("input", (e) => {
    const pos = e.target.selectionStart;
    onSearchChange(e.target.value, pos);
  });

  container.querySelectorAll(".cat-f-chip").forEach((btn) => {
    btn.addEventListener("click", () => onFilterBarChange({ category: btn.dataset.cat, group: groupFilter, tester: testerFilter }));
  });

  document.getElementById("usersGroupFilterSel")?.addEventListener("change", (e) => {
    onFilterBarChange({ category: categoryFilter, group: e.target.value, tester: testerFilter });
  });

  document.getElementById("usersTesterFilterSel")?.addEventListener("change", (e) => {
    onFilterBarChange({ category: categoryFilter, group: groupFilter, tester: e.target.value });
  });

  // Inline 1-click Category & Group/Tag updates directly on each athlete row!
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
