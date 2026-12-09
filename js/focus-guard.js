// js/focus-guard.js — Seamless Tab / Shift+Tab & Single-Click Focus Preservation across DOM re-renders
let pendingNav = null; // { type: 'tab' | 'pointer', targetDesc, sourceDesc, tabDelta, timestamp, shouldClickButton }
let listenersInstalled = false;

function isFocusableField(el) {
  if (!el || el.disabled || el.type === "hidden") return false;
  const tag = (el.tagName || "").toUpperCase();
  if (tag !== "INPUT" && tag !== "SELECT" && tag !== "TEXTAREA") return false;
  if (el.offsetParent === null) return false; // hidden via display:none
  return true;
}

function getAllFocusableFields(root) {
  if (!root) return [];
  return Array.from(root.querySelectorAll("input, select, textarea")).filter(isFocusableField);
}

export function describeElement(el, root) {
  if (!el || !root || !root.contains(el)) return null;
  if (el.id) {
    return { kind: "id", id: el.id };
  }

  // Row inside Data Step table (`tr[data-sid]`)
  const stepTr = el.closest("tr[data-sid]");
  if (stepTr) {
    const cls = Array.from(el.classList).find((c) => c.startsWith("s-"));
    if (cls) return { kind: "step-cell", sid: stepTr.dataset.sid, cls };
  }

  // Row inside Combined Max-Phase Step table (`tr[data-msid]`)
  const maxStepTr = el.closest("tr[data-msid]");
  if (maxStepTr) {
    const cls = Array.from(el.classList).find((c) => c.startsWith("ms-"));
    if (cls) return { kind: "maxstep-cell", msid: maxStepTr.dataset.msid, cls };
  }

  // Peak Watt inputs (`data-pwi`)
  if (el.dataset?.pwi !== undefined) {
    const cls = Array.from(el.classList).find((c) => c.startsWith("pw-"));
    if (cls) return { kind: "pwi", pwi: el.dataset.pwi, cls };
  }

  // Users view inline row controls (`data-uid`)
  if (el.dataset?.uid) {
    const cls = Array.from(el.classList).find((c) => c.startsWith("row-") || c.endsWith("-btn"));
    if (cls) return { kind: "uid-ctrl", uid: el.dataset.uid, cls };
  }

  // Action buttons (e.g. tester chips, file-mode buttons, pick-lt1/lt2, etc.)
  if (el.tagName === "BUTTON") {
    if (el.dataset?.tester) return { kind: "btn-data", attr: "data-tester", val: el.dataset.tester };
    if (el.dataset?.fmode) return { kind: "btn-data", attr: "data-fmode", val: el.dataset.fmode };
    if (el.dataset?.csub) return { kind: "btn-data", attr: "data-csub", val: el.dataset.csub };
    if (el.dataset?.int && el.classList.contains("pick-lt1")) return { kind: "btn-lt", cls: "pick-lt1", int: el.dataset.int };
    if (el.dataset?.int && el.classList.contains("pick-lt2")) return { kind: "btn-lt", cls: "pick-lt2", int: el.dataset.int };
    const stepRowBtn = el.closest("tr[data-sid]");
    if (stepRowBtn) {
      const bCls = Array.from(el.classList).find((c) => c.startsWith("s-"));
      if (bCls) return { kind: "step-btn", sid: stepRowBtn.dataset.sid, cls: bCls };
    }
    const maxRowBtn = el.closest("tr[data-msid]");
    if (maxRowBtn) {
      const bCls = Array.from(el.classList).find((c) => c.startsWith("ms-"));
      if (bCls) return { kind: "maxstep-btn", msid: maxRowBtn.dataset.msid, cls: bCls };
    }
  }

  // Fallback by index among focusable fields in root
  const list = getAllFocusableFields(root);
  const idx = list.indexOf(el);
  if (idx >= 0) return { kind: "index", idx };
  return null;
}

export function resolveDescriptor(desc, root) {
  if (!desc || !root) return null;
  if (desc.kind === "id") return root.querySelector(`#${CSS.escape(desc.id)}`) || document.getElementById(desc.id);
  if (desc.kind === "step-cell") return root.querySelector(`tr[data-sid="${CSS.escape(desc.sid)}"] .${CSS.escape(desc.cls)}`);
  if (desc.kind === "maxstep-cell") return root.querySelector(`tr[data-msid="${CSS.escape(desc.msid)}"] .${CSS.escape(desc.cls)}`);
  if (desc.kind === "pwi") return root.querySelector(`.${CSS.escape(desc.cls)}[data-pwi="${CSS.escape(desc.pwi)}"]`);
  if (desc.kind === "uid-ctrl") return root.querySelector(`.${CSS.escape(desc.cls)}[data-uid="${CSS.escape(desc.uid)}"]`);
  if (desc.kind === "btn-data") return root.querySelector(`button[${desc.attr}="${CSS.escape(desc.val)}"]`);
  if (desc.kind === "btn-lt") return root.querySelector(`button.${CSS.escape(desc.cls)}[data-int="${CSS.escape(desc.int)}"]`);
  if (desc.kind === "step-btn") return root.querySelector(`tr[data-sid="${CSS.escape(desc.sid)}"] button.${CSS.escape(desc.cls)}`);
  if (desc.kind === "maxstep-btn") return root.querySelector(`tr[data-msid="${CSS.escape(desc.msid)}"] button.${CSS.escape(desc.cls)}`);
  if (desc.kind === "index") {
    const list = getAllFocusableFields(root);
    return list[desc.idx] || null;
  }
  return null;
}

function findManagedContainer(el) {
  if (!el || typeof el.closest !== "function") return null;
  return el.closest("#dataContent, #analysisContent, #usersPageContent");
}

export function installGlobalFocusGuard() {
  if (listenersInstalled || typeof document === "undefined") return;
  listenersInstalled = true;

  // 1) Capture Tab / Shift+Tab BEFORE blur/change fires!
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Tab") return;
      const active = document.activeElement;
      const root = findManagedContainer(active);
      if (!root) return;

      const fields = getAllFocusableFields(root);
      const curIdx = fields.indexOf(active);
      if (curIdx === -1) return;

      const delta = e.shiftKey ? -1 : 1;
      const nextEl = fields[curIdx + delta] || null;
      pendingNav = {
        type: "tab",
        rootId: root.id,
        sourceDesc: describeElement(active, root),
        targetDesc: nextEl ? describeElement(nextEl, root) : null,
        tabDelta: delta,
        timestamp: Date.now()
      };
    },
    true
  );

  // 2) Capture pointerdown (mousedown / touch) on target field or button BEFORE active input blurs and re-renders DOM!
  document.addEventListener(
    "pointerdown",
    (e) => {
      const active = document.activeElement;
      const activeRoot = findManagedContainer(active);
      if (!activeRoot || !isFocusableField(active)) return;

      if (e.target?.closest?.(".equip-combo-wrap, .tester-combo-wrap, .thub-tester-dd-wrap, .lt-visual-chart-wrap")) return;
      const clickedCtrl = e.target?.closest?.("input, select, textarea, button, label");
      if (!clickedCtrl || clickedCtrl === active) return;

      const targetRoot = findManagedContainer(clickedCtrl);
      if (!targetRoot || targetRoot !== activeRoot) return;

      const isBtn = clickedCtrl.tagName === "BUTTON";
      pendingNav = {
        type: "pointer",
        rootId: activeRoot.id,
        sourceDesc: describeElement(active, activeRoot),
        targetDesc: describeElement(clickedCtrl, activeRoot),
        shouldClickButton: isBtn,
        timestamp: Date.now()
      };
    },
    true
  );
}

export function restorePendingFocus(container) {
  if (!pendingNav || !container) return;
  const nav = pendingNav;
  pendingNav = null;

  // Expire stale nav events older than 800ms
  if (Date.now() - nav.timestamp > 800) return;
  if (nav.rootId && container.id && nav.rootId !== container.id) return;

  let targetEl = resolveDescriptor(nav.targetDesc, container);

  // If Tab target shifted slightly (e.g. a dynamic field appeared/disappeared), compute relative to sourceDesc
  if (!targetEl && nav.type === "tab" && nav.sourceDesc) {
    const srcEl = resolveDescriptor(nav.sourceDesc, container);
    if (srcEl) {
      const fields = getAllFocusableFields(container);
      const sIdx = fields.indexOf(srcEl);
      if (sIdx >= 0) targetEl = fields[sIdx + (nav.tabDelta || 1)] || null;
    }
  }

  if (!targetEl) return;

  if (nav.type === "pointer" && nav.shouldClickButton && targetEl.tagName === "BUTTON") {
    // Re-render swallowed mouseup->click on the button; fire it cleanly once after render settles!
    setTimeout(() => {
      try { targetEl.click(); } catch {}
    }, 0);
    return;
  }

  try {
    targetEl.focus({ preventScroll: true });
    if (nav.type === "tab" && typeof targetEl.select === "function" && targetEl.tagName === "INPUT") {
      targetEl.select();
    } else if (nav.type === "pointer" && targetEl.tagName === "INPUT") {
      // Place caret at end for text inputs so user can immediately type without a second click
      const t = (targetEl.type || "").toLowerCase();
      if (t === "text" || t === "search") {
        const len = targetEl.value?.length || 0;
        try { targetEl.setSelectionRange(len, len); } catch {}
      }
    }
  } catch {}
}
