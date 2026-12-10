// js/views/tests-hub-view.js — Simple, fast Recent Tests list: Search by name + Filter by tester + Inline Assign Tester when missing + Newest tests on top
import { parseAthleteTags, isArchivedAthlete, findProtocolMeta } from "../storage.js?v=125";

let openAssignTesterKey = null; // `${athleteId}__${testId}`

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
  onOpenTestAtSubTab,
  onCloseTestsHub
}) {
  const container = document.getElementById("testsHubPageContent");
  if (!container) return;

  const q = String(filters.search || "").trim().toLowerCase();
  const testerFilter = filters.tester || "all";
  const includeArchived = Boolean(filters.includeArchived);

  const athletesPool = (state.athletes || []).filter((a) => includeArchived || !isArchivedAthlete(a));

  const allEntries = [];
  const testerCounts = new Map();
  let unassignedTesterCount = 0;

  for (const ath of athletesPool) {
    const prof = ath.profile || {};
    const tags = parseAthleteTags(prof);
    const isArch = isArchivedAthlete(ath);

    for (const t of ath.tests || []) {
      const tester = String(t.equipment?.tester || "").trim();
      if (tester) testerCounts.set(tester, (testerCounts.get(tester) || 0) + 1);
      else unassignedTesterCount++;

      const tpl = findProtocolMeta(t.modality, t.templateKey);
      allEntries.push({
        athleteId: ath.id,
        athleteName: prof.name || "Udøver",
        category: prof.category || "",
        tags,
        isArch,
        test: t,
        testId: t.id,
        date: String(t.date || "").trim(),
        updatedAt: Number(t.updatedAt) || Number(ath.updatedAt) || 0,
        modality: t.modality || "running",
        protocolLabel: tpl?.label || t.label || "Test",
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

  // Strictly only testers actually present on >= 1 test in the pool!
  const activeTesterNames = Array.from(testerCounts.keys());
  const knownTesters = activeTesterNames;
  const effectiveTesterFilter = (testerFilter !== "all" && testerFilter !== "__none__" && !testerCounts.has(testerFilter))
    ? "all"
    : testerFilter;

  const filtered = allEntries.filter((e) => {
    if (effectiveTesterFilter !== "all") {
      if (effectiveTesterFilter === "__none__") {
        if (e.tester) return false;
      } else if (e.tester !== effectiveTesterFilter) {
        return false;
      }
    }
    if (q) {
      const hay = `${e.athleteName} ${e.test.label || ""} ${e.protocolLabel} ${e.category} ${e.tags.join(" ")} ${e.tester} ${e.date}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const rowsHtml = filtered.length
    ? filtered.map((e) => {
        const isCyc = e.modality === "cycling";
        const ic = isCyc ? "🚴" : "🏃";
        const rowKey = `${e.athleteId}__${e.testId}`;
        const isAssignOpen = openAssignTesterKey === rowKey;

        const testerColHtml = e.tester
          ? `<span class="badge badge-neutral">👤 ${esc(e.tester)}</span>`
          : `
            <div class="thub-tester-dd-wrap" data-tkey="${esc(rowKey)}">
              <button type="button" class="thub-add-tester-btn" data-tkey="${esc(rowKey)}" title="Tilknyt tester direkte">
                + Tilføj tester ▾
              </button>
              <div class="thub-tester-popover ${isAssignOpen ? "" : "hidden"}">
                ${knownTesters.map((tName) => `
                  <button type="button" class="tester-combo-option thub-assign-tester-opt" data-uid="${esc(e.athleteId)}" data-tid="${esc(e.testId)}" data-tname="${esc(tName)}">
                    <span>👤 ${esc(tName)}</span>
                  </button>
                `).join("")}
                <div class="thub-new-tester-row">
                  <input type="text" class="compact-input thub-new-tester-inp" data-uid="${esc(e.athleteId)}" data-tid="${esc(e.testId)}" placeholder="Ny tester..." />
                  <button type="button" class="btn btn-primary btn-xs thub-save-new-tester-btn" data-uid="${esc(e.athleteId)}" data-tid="${esc(e.testId)}">Gem</button>
                </div>
              </div>
            </div>`;

        return `
          <div class="tests-hub-row tests-hub-row-simple">
            <div class="thub-col-date mono">
              <strong>${esc(formatIsoDateDk(e.date))}</strong>
            </div>

            <div class="thub-col-who">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <button type="button" class="user-name-link thub-go-btn" data-uid="${e.athleteId}" data-tid="${e.testId}" data-sub="data" style="min-width:0;">
                  ${esc(e.athleteName)}
                </button>
                <span class="thub-test-pill">${ic} ${esc(e.test.label || "Test")}</span>
                <span class="help-text">${esc(e.protocolLabel)}</span>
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
            </div>
          </div>`;
      }).join("")
    : `<div class="help-text" style="padding:22px 10px;text-align:center;">Ingen tests fundet.</div>`;

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 style="margin:0;">📋 Tests (${filtered.length})</h2>
          <p class="card-sub">Nyeste tests øverst — søg på udøverens navn eller filtrér på tester.</p>
        </div>
        <div class="btn-group" style="align-items:center;">
          <label class="checkbox-inline" style="font-size:12px;font-weight:700;margin-right:6px;">
            <input type="checkbox" id="thubIncludeArchivedChk" ${includeArchived ? "checked" : ""} />
            Vis også arkiverede
          </label>
          <button type="button" id="closeTestsHubBtn" class="btn btn-ghost btn-sm" title="Luk testoversigt">✕</button>
        </div>
      </div>

      <div class="card-body">
        <div class="flex-between mb-12" style="gap:10px;flex-wrap:wrap;">
          <input id="thubSearchInput" type="text" class="text-input" style="max-width:290px;" value="${esc(filters.search || "")}" placeholder="Søg på navn..." />

          <div class="filter-chip-bar">
            <button type="button" class="filter-chip thub-tester-chip ${effectiveTesterFilter === "all" ? "active" : ""}" data-tester="all">Alle testere (${allEntries.length})</button>
            ${knownTesters.map((tName) => {
              const cnt = testerCounts.get(tName) || 0;
              return `<button type="button" class="filter-chip thub-tester-chip ${effectiveTesterFilter === tName ? "active" : ""}" data-tester="${esc(tName)}">👤 ${esc(tName)} (${cnt})</button>`;
            }).join("")}
            ${unassignedTesterCount > 0 ? `<button type="button" class="filter-chip thub-tester-chip ${effectiveTesterFilter === "__none__" ? "active" : ""}" data-tester="__none__">Uden tester (${unassignedTesterCount})</button>` : ""}
          </div>
        </div>

        <div class="thub-list">
          ${rowsHtml}
        </div>
      </div>
    </div>
  `;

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
    if (onFilterChange) onFilterChange({ ...filters, ...patch }, caretPos);
  };

  const sInp = document.getElementById("thubSearchInput");
  sInp?.addEventListener("input", (e) => {
    emitFilter({ search: e.target.value }, e.target.selectionStart);
  });

  document.getElementById("thubIncludeArchivedChk")?.addEventListener("change", (e) => {
    emitFilter({ includeArchived: Boolean(e.target.checked) });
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

  container.querySelectorAll(".thub-go-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      openAssignTesterKey = null;
      if (onOpenTestAtSubTab) {
        onOpenTestAtSubTab(btn.dataset.uid, btn.dataset.tid, btn.dataset.sub || "data");
      }
    });
  });
}
