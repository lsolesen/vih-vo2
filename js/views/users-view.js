import { installGlobalFocusGuard, restorePendingFocus } from "../focus-guard.js?v=175";
import { parseAthleteTags, isArchivedAthlete, buildHierarchicalTagOptions, tagMatchesFilter } from "../storage.js?v=175";

// js/views/users-view.js — Sticky Unified Filter Deck (matching Tværanalyse & Tests) + Streamlined Users & Archive page
let openTestsMenuUid = null;
let selectedUserIds = new Set();
const USERS_PAGE_CHUNK = 100;
let usersVisibleLimit = USERS_PAGE_CHUNK;
let lastUsersFilterSig = "";

export function renderUsersPage(pageArgs);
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
      renderUsersPage(pageArgs);
    });
  }

  document.getElementById("usersClearSelectionBtn")?.addEventListener("click", () => {
    selectedUserIds.clear();
    renderUsersPage(pageArgs);
  });

  container.querySelectorAll(".user-row-chk").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      const uid = chk.dataset.uid;
      if (e.target.checked) selectedUserIds.add(uid);
      else selectedUserIds.delete(uid);
      renderUsersPage(pageArgs);
    });
  });

  document.getElementById("usersMergeTwoBtn")?.addEventListener("click", () => {
    const ids = Array.from(selectedUserIds);
    if (ids.length !== 2 || typeof onMergeTwoUsers !== "function") return;
    const mergedOk = onMergeTwoUsers(ids[0], ids[1]);
    if (mergedOk) selectedUserIds.clear();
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
