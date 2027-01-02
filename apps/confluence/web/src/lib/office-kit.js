/* Office-style ribbon, File page and menus. No dependencies. */
/* Vendored from the rsl-office-style-shell skill ("Kit: script") for rsL Confluence Terminal v2.12 (WP53). Copied as it
   stands, except the changes recorded in docs/adr/0032-office-shell.md, each marked "ADR-0032 (x)":
   (a) slots: commands { id, slot: true } and the tab-row slot hold app-owned nodes that survive render(), pop-ups and
       focus; clicks/focus inside app popovers and dialogs count as inside the shell; Tab no longer closes a pop-up;
       arrows are left to inputs; api.slot(id) returns a slot node;
   (b) ids: testid / ariaLabel → data-testid / aria-label on the button; a pop-up copy keeps the aria-label but never the test id;
   (c) Esc: a key another layer handled, or any open dialog, is left alone;
   (d) mount guard: a second mount() returns the first shell (React StrictMode runs effects twice). */
(function () {
  'use strict';
  const ICON = { // own 24-unit line icons; add the app's own through options.icons
    down: 'M6 9l6 6 6-6', back: 'M20 12H5M11 5l-7 7 7 7', more: 'M5 12h.01M12 12h.01M19 12h.01', info: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 11v6M12 7.5h.01',
    new: 'M6 3h8l4 4v14H6zM14 3v4h4M12 11v6M9 14h6', open: 'M3 6h6l2 2h10v11H3zM3 11h18', save: 'M4 4h13l3 3v13H4zM8 4v5h7V4M8 20v-6h8v6', import: 'M12 3v11M8 10l4 4 4-4M4 17v4h16v-4', export: 'M12 14V3M8 7l4-4 4 4M4 17v4h16v-4',
    copy: 'M8 8h12v13H8zM4 16V3h12', add: 'M12 5v14M5 12h14', print: 'M7 8V3h10v5M7 17H4V8h16v9h-3M7 14h10v7H7z', report: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6', check: 'M4 4h16v16H4zM8 12l3 3 5-6', table: 'M3 4h18v16H3zM3 9h18M9 9v11', theme: 'M12 4a8 8 0 100 16zM12 4a8 8 0 010 16', settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 4.5v5h4v-5zM6 14.5v5h4v-5z', guide: 'M12 6c-2-2-5-2-9-2v14c4 0 7 0 9 2 2-2 5-2 9-2V4c-4 0-7 0-9 2zM12 6v14'
  };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  const icon = n => `<svg class="o-i" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICON[n] || ICON.info}"/></svg>`;
  // ADR-0032 (a): app layers that count as inside the shell (a popover portalled to <body>, Radix poppers, dialogs, listboxes).
  const INSIDE = '[data-ct-popover],[data-radix-popper-content-wrapper],[role=dialog],[role=listbox]';

  function mount(o) {
    const prev = document.getElementById('office') && document.getElementById('office')._oShell; if (prev) return prev; // ADR-0032 (d)
    Object.assign(ICON, o.icons);
    const T = o.t || (s => s), KEY = o.storageKey || 'office-shell', $ = id => document.getElementById(id), office = $('office'), narrow = () => innerWidth <= 860;
    // ADR-0032 (f): on a phone the always-shown ribbon folds like "Show tabs only" (a tab tap drops it over the page); the stored choice is kept.
    const mode = () => (narrow() && cfg.mode === 'full' ? 'tabs' : cfg.mode);
    const layer = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'oMenu', hidden: true }));
    const file = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'oFile', hidden: true }));
    const cmds = {}; o.tabs.forEach(t => t.groups.forEach(g => g.cmds.forEach(c => { cmds[c.id] = c; })));
    let cfg = { mode: 'full', line: 'classic' }, tab = o.tabs[0].id, fly = false, opener = null, page = null, backTo = null, lastTab = 0;
    try { const s = JSON.parse(localStorage.getItem(KEY)) || {}; if (['full', 'tabs', 'auto'].includes(s.mode)) cfg.mode = s.mode; if (s.line === 'single') cfg.line = s.line; } catch (e) { /* storage blocked: defaults for this visit */ }
    const setMode = p => { Object.assign(cfg, p); try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) { /* not kept */ } fly = false; closeMenu(); render(); };

    /* ---------- slots (ADR-0032 a) ---------- */
    const slots = {}; let popIdx = null, pointerInside = false, downAt = 0; // slot id → the one node the app renders into; the open pop-up group's index
    const slotPh = id => `<div class="o-slot" data-slot="${esc(id)}"></div>`;
    for (const t of o.tabs) for (const g of t.groups) for (const c of g.cmds) if (c.slot) slots[c.id] = Object.assign(document.createElement('div'), { className: 'o-slot' });
    if (o.tabsSlot) slots[o.tabsSlot] = Object.assign(document.createElement('div'), { className: 'o-slot' });
    Object.keys(slots).forEach(id => { slots[id].dataset.slot = id; });
    // Put each slot node into its placeholder inside `root`, unless the node sits in the open pop-up (#oMenu).
    const place = root => root.querySelectorAll('[data-slot]').forEach(ph => { const n = slots[ph.dataset.slot]; if (n && n !== ph && !layer.contains(n)) ph.replaceWith(n); });

    /* ---------- ribbon ---------- */
    const cmd = (c, copy) => { if (c.slot) return slotPh(c.id); const off = c.enabled && !c.enabled(), on = c.active && !off && c.active(); return `<button type="button" class="o-c${c.big ? ' big' : ''}${on ? ' on' : ''}" data-cmd="${esc(c.id)}"${!copy && c.testid ? ` data-testid="${esc(c.testid)}"` : ''}${c.ariaLabel ? ` aria-label="${esc(c.ariaLabel)}"` : ''} title="${esc(T(c.label))}${off && c.why ? ' · ' + esc(T(c.why)) : ''}"${off ? ' disabled' : ''}${c.active ? ` aria-pressed="${!!on}"` : ''}${c.menu ? ' aria-haspopup="menu" aria-expanded="false"' : ''}>${icon(c.icon)}<span>${esc(T(c.label))}${c.menu ? icon('down') : ''}</span></button>`; }; // ADR-0032 (a, b)
    const group = (g, i, copy) => `<div class="o-g L" data-g="${i}" role="group" aria-label="${esc(T(g.label))}"><div class="o-gc">${g.cmds.map(c => cmd(c, copy)).join('')}</div><button type="button" class="o-gp" data-pop="${i}" aria-haspopup="true" aria-expanded="false">${icon(g.icon || g.cmds[0].icon)}<span>${esc(T(g.label))}</span></button><div class="o-gl" aria-hidden="true">${esc(T(g.label))}</div></div>`; // ADR-0032 (b)
    const cur = () => o.tabs.find(t => t.id === tab);
    function render() {
      const a = document.activeElement, inSlot = a && a.closest && a.closest('[data-slot]') && !layer.contains(a) ? a : null; // ADR-0032 (a): a focused slot control is put back below
      const sel = inSlot && typeof inSlot.selectionStart === 'number' ? [inSlot.selectionStart, inSlot.selectionEnd] : null;
      const keep = !inSlot && a && office.contains(a) ? (a.dataset.cmd ? `[data-cmd="${CSS.escape(a.dataset.cmd)}"]` : a.dataset.tab ? `[data-tab="${CSS.escape(a.dataset.tab)}"]` : a.id ? '#' + CSS.escape(a.id) : '[data-opts]') : null;
      const open = mode() === 'full' || fly, opts = `<button type="button" class="o-x" data-opts aria-haspopup="menu" aria-expanded="false" title="${esc(T('Ribbon display options'))} (Ctrl+F1)" aria-label="${esc(T('Ribbon display options'))}">${icon('down')}</button>`;
      office.className = `${mode()} ${narrow() ? 'single' : cfg.line}${fly ? ' fly' : ''}`;
      $('oRibbon').innerHTML = `<div class="o-tabs"><button type="button" class="o-file" id="oFileTab">${esc(T('File'))}</button><div class="o-tl" role="tablist" aria-label="${esc(T('Ribbon'))}">${o.tabs.map(t => `<button type="button" role="tab" id="oTab-${esc(t.id)}" data-tab="${esc(t.id)}" aria-controls="oBody" aria-selected="${t.id === tab && open}" tabindex="${t.id === tab ? 0 : -1}">${esc(T(t.label))}</button>`).join('')}</div>${o.tabsSlot ? slotPh(o.tabsSlot) : ''}${open ? '' : opts}</div><div class="o-rb" id="oBody" role="tabpanel" aria-labelledby="oTab-${esc(tab)}"${open ? '' : ' hidden'}><div class="o-groups">${cur().groups.map((g, i) => group(g, i, false)).join('')}</div>${open ? opts : ''}</div>`; // ADR-0032 (a, b)
      place($('oRibbon')); // ADR-0032 (a)
      const rv = office.querySelector('[data-reveal]'); rv.title = T('Show the ribbon'); rv.setAttribute('aria-label', rv.title); if (typeof o.titleHtml === 'function') office.querySelector('.o-title').innerHTML = o.titleHtml();
      fit();
      if (inSlot) { if (document.activeElement !== inSlot && inSlot.isConnected) { inSlot.focus({ preventScroll: true }); if (sel) try { inSlot.setSelectionRange(sel[0], sel[1]); } catch (e) { /* no caret on this control */ } } return; } // ADR-0032 (a)
      if (!keep) return; const b = office.querySelector(keep); if (b) b.focus({ preventScroll: true });
      const n = document.activeElement; if (!office.contains(n) || !n.offsetParent) { const f = $('oTab-' + tab); (f.offsetParent ? f : rv).focus({ preventScroll: true }); } // the command went away or switched itself off
    }
    /* Office scaling: last group first, one size at a time (Large, Medium, Small, Pop-up), until all fits. Phones skip the icon-only size, as they have no hover text. */
    function fit() {
      const box = office.querySelector('.o-groups'); if (!box || !box.clientWidth) return;
      const gs = [...box.children].reverse(), over = () => box.scrollWidth > box.clientWidth + 1; gs.forEach(g => { g.className = 'o-g L'; });
      for (const size of narrow() ? ['P'] : office.classList.contains('single') ? ['S', 'P'] : ['M', 'S', 'P']) for (const g of gs) { if (!over()) return; if (size !== 'P' && g.querySelectorAll('.o-c').length < 2) continue; g.className = 'o-g ' + size; }
      box.style.overflowX = over() ? 'auto' : ''; // very narrow: scroll, so no command is lost
    }

    /* ---------- menus ---------- */
    function closeMenu(focus) {
      if (layer.hidden) return false; layer.hidden = true;
      const moved = [...layer.querySelectorAll('[data-slot]')].filter(n => slots[n.dataset.slot] === n); // ADR-0032 (a): slot nodes go back to the ribbon
      moved.forEach(n => { const ph = office.querySelector(`#oBody [data-slot="${CSS.escape(n.dataset.slot)}"]`); if (ph && ph !== n) ph.replaceWith(n); else n.remove(); });
      layer.innerHTML = ''; layer.onclick = null; if (moved.length) fit();
      if (opener && !opener.isConnected) opener = (popIdx !== null ? office.querySelector(`#oBody [data-pop="${popIdx}"]`) : opener.dataset.cmd ? office.querySelector(`[data-cmd="${CSS.escape(opener.dataset.cmd)}"]`) : opener.hasAttribute('data-opts') ? office.querySelector('[data-opts]') : null) || opener; popIdx = null; // ADR-0032 (a): a render() while open replaced the opener
      if (opener) { opener.setAttribute('aria-expanded', 'false'); if (focus && opener.isConnected) opener.focus(); } opener = null; return true;
    }
    function openAt(a, html, role) {
      if (layer.contains(a) && opener) a = opener; // a menu opened from a pop-up group hangs under the group button
      closeMenu(); layer.innerHTML = html; layer.setAttribute('role', role); layer.hidden = false; opener = a; a.setAttribute('aria-expanded', 'true');
      layer.querySelectorAll('[data-slot]').forEach(ph => { const n = slots[ph.dataset.slot]; if (!n || n === ph) return; const e = document.createElement('div'); e.className = 'o-slot'; e.dataset.slot = ph.dataset.slot; n.replaceWith(e); ph.replaceWith(n); }); // ADR-0032 (a): an empty placeholder keeps the node's place
      const r = a.getBoundingClientRect(), w = layer.offsetWidth, h = layer.offsetHeight, rtl = getComputedStyle(a).direction === 'rtl';
      layer.style.left = Math.max(6, Math.min(rtl ? r.right - w : r.left, innerWidth - w - 6)) + 'px'; layer.style.top = Math.max(6, r.bottom + h + 6 > innerHeight && r.top > h ? r.top - h - 2 : Math.min(r.bottom + 2, innerHeight - h - 6)) + 'px';
      const f = layer.querySelector('[aria-checked=true]') || layer.querySelector('button:not(:disabled)'); if (f) f.focus({ preventScroll: true });
    }
    /** items: '-' for a line, or { label, sub, checked, disabled, run } */
    function menu(a, items) {
      openAt(a, items.map((x, i) => x === '-' ? '<hr>' : `<button type="button" class="o-m" role="${x.checked === undefined ? 'menuitem' : 'menuitemradio'}"${x.checked === undefined ? '' : ` aria-checked="${!!x.checked}"`} data-n="${i}"${x.disabled ? ' disabled' : ''}><i aria-hidden="true">${x.checked ? '✓' : ''}</i><span><b>${esc(T(x.label))}</b>${x.sub ? `<small class="o-cap">${esc(T(x.sub))}</small>` : ''}</span></button>`).join(''), 'menu');
      layer.onclick = e => { const b = e.target.closest('[data-n]'); if (!b) return; e.stopPropagation(); closeMenu(true); dismiss(); items[+b.dataset.n].run(); render(); };
    }
    const modeItems = () => [['Always show ribbon', 'full'], ['Show tabs only', 'tabs'], ['Full-screen mode', 'auto']].filter(([, m]) => !(narrow() && m === 'full')).map(([label, m]) => ({ label, checked: mode() === m, run: () => setMode({ mode: m }) })).concat(narrow() ? [] : ['-', ...[['Classic ribbon', 'classic'], ['Single line ribbon', 'single']].map(([label, line]) => ({ label, checked: cfg.line === line, run: () => setMode({ line }) }))]);
    const dismiss = () => { if (fly) { fly = false; render(); } };

    /* ---------- File page ---------- */
    const firstPage = () => o.filePages.find(x => x.render);
    const rest = () => [...document.body.children].filter(x => x !== file && x !== layer && x.tagName !== 'SCRIPT');
    function openFile(id) {
      if (!id) { if (!page) return; page = null; file.hidden = true; file.innerHTML = ''; rest().forEach(x => { x.inert = false; }); const b = backTo && backTo.isConnected ? backTo : $('oFileTab'); if (b) b.focus(); return; }
      if (!page) { closeMenu(); dismiss(); const a = document.activeElement; backTo = a && a !== document.body ? a : null; rest().forEach(x => { x.inert = true; }); }
      const p = o.filePages.find(x => x.id === id && x.render) || firstPage(); page = p.id; file.hidden = false;
      file.innerHTML = `<nav class="o-fn" aria-label="${esc(T('File'))}"><button type="button" class="o-back" data-file="" title="${esc(T('Back'))}" aria-label="${esc(T('Back'))}">${icon('back')}</button>${o.filePages.map(x => `<button type="button" class="${x.end ? 'end' : ''}" data-file="${esc(x.id)}" title="${esc(T(x.label))}"${x === p ? ' aria-current="page"' : ''}>${icon(x.icon)}<span>${esc(T(x.label))}</span></button>`).join('')}</nav><div class="o-fc"><h1>${esc(T(p.label))}</h1><div id="oFileBody"></div></div>`;
      p.render($('oFileBody')); file.querySelector('[aria-current]').focus({ preventScroll: true });
    }

    /* ---------- events ---------- */
    office.innerHTML = `<button type="button" class="o-reveal" data-reveal>${icon('more')}</button><div class="o-in"><header class="o-title">${typeof o.titleHtml === 'string' ? o.titleHtml : ''}</header><div id="oRibbon"></div></div>`;
    document.addEventListener('click', e => {
      const q = s => e.target.closest(s), toggle = (b, f) => (opener === b ? closeMenu() : f()); let b;
      if (q(INSIDE)) return; // ADR-0032 (a): app popovers and dialogs are inside the shell
      if (!q('#office,#oMenu,#oFile')) { closeMenu(); dismiss(); return; }
      if (q('[data-slot]')) { if (!q('#oMenu')) closeMenu(); return; } // ADR-0032 (a): app content in a slot is the app's
      if ((b = q('[data-tab]'))) {
        const same = b.dataset.tab === tab, now = Date.now(), twice = same && now - lastTab < 450; lastTab = twice ? 0 : now; closeMenu(); tab = b.dataset.tab;
        if (twice && !narrow()) setMode({ mode: cfg.mode === 'full' ? 'tabs' : 'full' }); else { if (mode() !== 'full') fly = !(fly && same && mode() === 'tabs'); render(); }
        $('oTab-' + tab).focus(); return;
      }
      if (q('#oFileTab')) return openFile(firstPage().id);
      if ((b = q('[data-file]'))) { const p = o.filePages.find(x => x.id === b.dataset.file); if (p && p.run) { openFile(); p.run(); render(); } else openFile(b.dataset.file); return; }
      if (q('[data-reveal]')) { fly = true; render(); $('oTab-' + tab).focus(); return; }
      if ((b = q('[data-opts]'))) return toggle(b, () => menu(b, modeItems()));
      if ((b = q('[data-pop]'))) return toggle(b, () => { openAt(b, group(cur().groups[+b.dataset.pop], +b.dataset.pop, true), 'group'); popIdx = +b.dataset.pop; }); // ADR-0032 (a, b)
      if ((b = q('[data-cmd]'))) { const c = cmds[b.dataset.cmd]; if (c.menu) return toggle(b, () => menu(b, c.menu())); closeMenu(true); dismiss(); c.run(); render(); return; }
      if (!q('#oMenu')) closeMenu();
    });
    // ADR-0032 (a): focus leaving the pop-up for somewhere outside the shell's layers closes it (Tab no longer does).
    document.addEventListener('pointerdown', e => { downAt = Date.now(); pointerInside = !!(e.target.closest && e.target.closest('#oMenu,' + INSIDE)); }, true);
    layer.addEventListener('focusout', e => {
      const t = e.relatedTarget; if (layer.hidden || !e.target.isConnected || !layer.contains(e.target)) return;
      if (t ? layer.contains(t) || (t.closest && t.closest(INSIDE)) : pointerInside) return;
      if (t && t.closest && t.closest('#office') && Date.now() - downAt < 1000) return; // a click on the ribbon: the click listener decides
      closeMenu();
    });
    document.addEventListener('keydown', e => {
      if (e.defaultPrevented || document.querySelector('dialog[open],[role=dialog][data-state=open],[role=alertdialog]')) return; // ADR-0032 (c): a dialog handles its own keys
      if (e.key === 'F1' && e.ctrlKey) { e.preventDefault(); if (!page) setMode({ mode: cfg.mode === 'full' ? 'tabs' : 'full' }); return; }
      if (e.key === 'Escape') { if (!closeMenu(true)) { if (page) openFile(); else dismiss(); } return; }
      if (e.key === 'Tab') return; // ADR-0032 (a): focusout closes the pop-up when focus leaves it
      const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key], a = document.activeElement; if (!d || !a) return;
      if (a.matches('input,textarea,select,[contenteditable]') || a.closest('[data-slot]')) return; // ADR-0032 (a): arrows belong to the field
      if (!layer.hidden && layer.contains(a)) { e.preventDefault(); const l = [...layer.querySelectorAll('button:not(:disabled)')].filter(x => x.offsetParent); l[(l.indexOf(a) + d + l.length) % l.length].focus(); return; }
      if (a.dataset.tab && office.contains(a)) {
        e.preventDefault(); if (e.key === 'ArrowDown') { const f = [...office.querySelectorAll('#oBody button:not(:disabled)')].find(x => x.offsetParent); if (f) f.focus(); return; } if (e.key === 'ArrowUp') return;
        const ids = o.tabs.map(t => t.id), s = getComputedStyle(a).direction === 'rtl' ? -d : d; tab = ids[(ids.indexOf(tab) + s + ids.length) % ids.length]; render(); $('oTab-' + tab).focus();
      }
    });
    let w = innerWidth; addEventListener('resize', () => { if (innerWidth !== w) { w = innerWidth; closeMenu(); render(); } });
    render(); if (document.fonts) document.fonts.ready.then(fit);
    const api = { refresh: render, showTab: id => { tab = id; render(); }, openFile, menu, icon, setMode, slot: id => slots[id] || office.querySelector(`.o-title [data-slot="${CSS.escape(id)}"]`) }; // ADR-0032 (a): slot(id)
    office._oShell = api; return api; // ADR-0032 (d)
  }
  window.OfficeShell = { mount, esc };
})();
