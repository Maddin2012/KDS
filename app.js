/* KDS Serviceliste – Krandienst Schulz
   Vorlagen (Hauptgruppen + Prüfpunkte) liegen zentral und werden nur von Admins geändert.
   Das laufende Protokoll (Eingaben, Haken, Bemerkungen) liegt auf dem jeweiligen Gerät,
   bis es mit „Protokoll abschließen“ ins gemeinsame Archiv wandert. */

import {
  CATEGORIES, MONTEURE, ADMINS, isAdmin, monteurLabel, defaultTemplate, newId, todayIso,
  emptyDraft, migrateOldData, storeFromMap, TEXT_FIX_VERSION, fixTemplateTexts,
  legacyFleet, VEHICLE_FIELDS, vehicleLabel, FLEET_GROUPS, parseFleetRows, parseDueRows, parseArticleSpeech
} from './data.js';
import { createLocalStore } from './store-local.js';

const HEADER_FIELDS = ['fId', 'fKm', 'fOw', 'fUw', 'fDate'];
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function lsGet(k, fb) { try { const v = localStorage.getItem(k); return v == null ? fb : v; } catch (e) { return fb; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* voll/gesperrt */ } }
function lsJson(k, fb) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? fb : v; } catch (e) { return fb; } }

/* ---------- Zustand ---------- */
const S = {
  store: null,
  me: lsGet('kds_me', ''),
  cat: CATEGORIES.includes(lsGet('kds_cat', '')) ? lsGet('kds_cat', '') : 'Kran',
  view: 'home',             // home (Logo beim Öffnen) | list | archive | protocol | …
  edit: false,              // Vorlage bearbeiten (nur Admin)
  templates: {},            // zentral gespeicherte Vorlagen
  editTpl: null,            // Arbeitskopie im Bearbeitungsmodus
  protocols: [],
  openId: null,
  renderDeferred: false,
  protoEdit: false,         // abgeschlossenes Protokoll wird von Admin bearbeitet
  vehicles: [],             // Fuhrpark
  articles: [],             // Lager
  openArticleId: null,
  selVeh: null,             // im Fuhrpark markiertes Fahrzeug
  ordersFilter: '',
  openVehId: null,          // geöffnete Fahrzeugakte
  fleetMarked: new Set(),   // im Fuhrpark markierte Fahrzeuge (zum Drucken)
  todos: [], todoFilter: 'offen', todoQ: '', todoEditId: null, pruefSkip: [], todoTab: lsGet('kds_todo_tab', 'todos') === 'pruef' ? 'pruef' : 'todos', pruefOff: 0, pruefOver: lsGet('kds_pruef_over', '') === '1',
  running: [],              // laufende Servicelisten aller Geräte (Live-Übersicht)
  liveId: null,             // in der Live-Ansicht geöffnete fremde Liste
  akteTab: 'historie',
  akte: {}, akteNotes: [], akteFiles: [],         // Werkstattaufträge: '' alle | offen | arbeit | fertig (Auswahl in der Seitenleiste)
  fleetEdit: false,         // Fuhrpark-Blatt im Bearbeitungsmodus (Stift)
  fePending: {},            // noch nicht gespeicherte Eingaben im Blatt: { vid: { feld: wert } }
  expandedArt: null,
  artEdit: null,
  artDirty: false,
  bookings: [],
  lagerCfg: {},
  orders: [],               // Werkstattaufträge
  openOrderId: null,
  orderEdit: null,          // Arbeitskopie des geöffneten Auftrags
  orderDirty: false,
  claim: null,              // Admin-Nachweis dieses Geräts (nur mit richtiger PIN)
  pinFlags: {},             // für welche Admin-Kürzel eine PIN festgelegt ist
  gesperrt: [],             // von Admins gesperrte Nutzer-Kürzel
  memberList: []            // Geräte der Werkstatt mit ihrem Kürzel (für „Nutzer sperren“)
};

/* Admin-Rechte nur mit gültigem PIN-Nachweis – nicht schon durch das Kürzel */
const amAdmin = () => isAdmin(S.me) && !!S.claim && S.claim.monteur === S.me;

/* Die Datenbank hat einen Admin-Vorgang abgelehnt – meist weil die PIN inzwischen
   (auf einem anderen Gerät) geändert oder zurückgesetzt wurde. Admin-Rechte hier aufheben. */
function adminRejected() {
  S.claim = null;
  if (S.edit) { S.edit = false; S.editTpl = null; }
  S.protoEdit = false;
  render();
  showToast(`PIN wurde geändert – bitte als ${S.me} neu anmelden (Nutzer → ${S.me})`);
}

const tplFor = (cat) => (S.templates[cat] && Array.isArray(S.templates[cat].groups)) ? S.templates[cat] : defaultTemplate(cat);
const draftKey = (cat) => 'kds_draft_' + cat;
function loadDraft(cat) {
  const d = lsJson(draftKey(cat), null);
  if (!d) return emptyDraft();
  const e = emptyDraft();
  return { ...e, ...d, header: { ...e.header, ...(d.header || {}) } };
}
let draft = loadDraft(S.cat);
function saveDraft() {
  lsSet(draftKey(S.cat), JSON.stringify(draft));
  if (typeof scheduleSvcSync !== 'function') return;
  if (draft.header && draft.header.orderId) scheduleSvcSync();     // Liste gehört zu einem Auftrag → dort speichern
  else scheduleRunningPublish();                                   // freie Liste → für die Live-Übersicht veröffentlichen
}

/* ---------- Kleine Helfer: Toast & Bestätigung ---------- */
function showToast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => t.classList.remove('show'), 2600);
}

function confirmModal(message, confirmLabel, danger = true) {
  return new Promise((resolve) => {
    const ov = $('confirm-modal-overlay'), yes = $('confirm-modal-yes'), no = $('confirm-modal-no');
    $('confirm-modal-message').textContent = message;
    $('confirm-modal-body').innerHTML = '';
    yes.textContent = confirmLabel || 'Bestätigen';
    yes.classList.toggle('btn-danger', danger);
    ov.classList.add('show');
    const done = (r) => {
      ov.classList.remove('show');
      yes.removeEventListener('click', y); no.removeEventListener('click', n);
      ov.removeEventListener('mousedown', o); document.removeEventListener('keydown', k);
      resolve(r);
    };
    const y = () => done(true), n = () => done(false);
    const o = (e) => { if (e.target === ov) done(false); };
    const k = (e) => { if (e.key === 'Escape') done(false); if (e.key === 'Enter') done(true); };
    yes.addEventListener('click', y); no.addEventListener('click', n);
    ov.addEventListener('mousedown', o); document.addEventListener('keydown', k);
  });
}

/* Excel-Leser (SheetJS) erst bei Bedarf laden */
let xlsxPromise = null;
function loadXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return xlsxPromise || (xlsxPromise = new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = 'vendor/xlsx/xlsx.full.min.js';
    s.onload = () => res(window.XLSX); s.onerror = () => { xlsxPromise = null; rej(new Error('Excel-Leser konnte nicht geladen werden (Internet?).')); };
    document.head.appendChild(s);
  }));
}

/* Eingabe-Dialog (Ersatz für window.prompt – funktioniert auch als installierte App) */
function promptModal(message, okLabel, { value = '', type = 'text', inputmode = '', wide = false, selectTo = null } = {}) {
  return new Promise((resolve) => {
    const ov = $('confirm-modal-overlay'), yes = $('confirm-modal-yes'), no = $('confirm-modal-no'), box = ov.querySelector('.confirm-box');
    $('confirm-modal-message').textContent = message;
    // wide: breites Fenster mit mehrzeiligem Feld, damit lange Texte (z. B. Dateinamen) ganz zu sehen sind
    $('confirm-modal-body').innerHTML = wide ? '<textarea id="pm-input" class="pm-input pm-wide" rows="2" autocomplete="off" spellcheck="false"></textarea>'
      : `<input id="pm-input" class="pm-input" type="${type}" ${inputmode ? `inputmode="${inputmode}"` : ''} autocomplete="off">`;
    box.classList.toggle('cb-wide', !!wide);
    $('pm-input').value = value;
    if (wide) autoSize($('pm-input'));
    yes.textContent = okLabel || 'OK'; yes.classList.remove('btn-danger');
    ov.classList.add('show');
    setTimeout(() => { const i = $('pm-input'); i.focus(); if (selectTo != null) i.setSelectionRange(0, selectTo); else i.select(); }, 30);
    const onIn = () => { if (wide) autoSize($('pm-input')); };
    $('pm-input').addEventListener('input', onIn);
    const done = (r) => {
      ov.classList.remove('show'); $('confirm-modal-body').innerHTML = ''; box.classList.remove('cb-wide');
      yes.removeEventListener('click', y); no.removeEventListener('click', n); ov.removeEventListener('mousedown', o); document.removeEventListener('keydown', k);
      resolve(r);
    };
    const y = () => done($('pm-input').value), n = () => done(null);
    const o = (e) => { if (e.target === ov) done(null); };
    const k = (e) => { if (e.key === 'Escape') done(null); if (e.key === 'Enter') { e.preventDefault(); done($('pm-input').value.replace(/\s*\n\s*/g, ' ')); } };
    yes.addEventListener('click', y); no.addEventListener('click', n); ov.addEventListener('mousedown', o); document.addEventListener('keydown', k);
  });
}

/* =====================================================================
   Darstellung
   ===================================================================== */
/* Hauptgruppen der Seitenleiste: auf-/zuklappbar, Zustand je Gerät gemerkt.
   Die Gruppe der gerade geöffneten Seite ist immer aufgeklappt. */
/* Gruppen der geöffneten Seite (äußere zuerst) – diese bleiben immer aufgeklappt */
const activeGroups = () => (S.view === 'stock' || S.view === 'article' || S.view === 'reorder') ? ['lager']
  : (S.view === 'list' || S.view === 'archive' || S.view === 'protocol' || S.view === 'live' || S.view === 'liveview') ? ['orders', 'service']
  : (S.view === 'orders' || S.view === 'order') ? ['orders']
  : [];
const TOP_GROUPS = ['orders', 'lager'];   // Hauptmenüs der Seitenleiste – immer nur eines offen
const viewGroup = () => activeGroups().slice(-1)[0] || '';
function navClosed() { return lsJson('kds_nav_closed', {}) || {}; }
/* Startseite: alle Gruppen zu, nur die Hauptkategorien (Werkstatt, Lager) sichtbar */
function collapseAllNav() {
  const c = {}; document.querySelectorAll('.nav-group[data-group]').forEach(g => { c[g.dataset.group] = true; });
  lsSet('kds_nav_closed', JSON.stringify(c));
}
let lastNavPage = '';
function renderNavGroups() {
  const active = activeGroups();
  // Neue Seite geöffnet → deren Gruppen aufklappen; danach darf man sie wieder zuklappen
  const page = S.view + '|' + S.cat;
  if (page !== lastNavPage) {
    lastNavPage = page;
    const c = navClosed(); let changed = false;
    active.forEach(k => { if (c[k]) { delete c[k]; changed = true; } });
    // andere Hauptgruppen zuklappen, damit immer nur ein Hauptmenü offen ist
    TOP_GROUPS.forEach(k => { if (!active.includes(k) && !c[k]) { c[k] = true; changed = true; } });
    if (changed) lsSet('kds_nav_closed', JSON.stringify(c));
  }
  const closed = navClosed();
  document.querySelectorAll('.nav-group').forEach(g => {
    const k = g.dataset.group, isClosed = !!closed[k];
    g.classList.toggle('closed', isClosed);
    g.classList.toggle('has-active', active.includes(k));
    g.querySelector('.nav-group-h').setAttribute('aria-expanded', String(!isClosed));
  });
}

/* To-Do-Liste nur für SE/KÖ: Abo erst als Admin starten, beim Wechsel auf einen Mitarbeiter beenden */
let todoUnsub = null, todoRetry = null, skipUnsub = null, skipRetry = null;
function ensureTodoSub() {
  if (!S.store) return;
  if (amAdmin() && !todoUnsub) {
    todoUnsub = S.store.onTodos((l) => { S.todos = l; S.todoError = false; if (S.view === 'todo') { if (S.todoTab === 'pruef') { const tc = document.querySelector('#td-tabs [data-tab="todos"] span'); if (tc) tc.textContent = l.filter(t => !t.done).length; } else renderTodoList(); } if (S.view === 'vehicle') renderAkteTodos(); },
      (err) => { S.todoError = err && err.code === 'permission-denied' ? 'rules' : 'other'; if (S.view === 'todo') renderTodoList();
        todoUnsub = null; clearTimeout(todoRetry); todoRetry = setTimeout(ensureTodoSub, 8000); }) || (() => {});   // z. B. Admin-Recht noch nicht angekommen
  } else if (!amAdmin() && todoUnsub) { todoUnsub(); todoUnsub = null; S.todos = []; }
  // abgehakte Prüfungen (ebenfalls nur SE/KÖ)
  if (amAdmin() && !skipUnsub && S.store.onPruefSkip) {
    skipUnsub = S.store.onPruefSkip((l) => { S.pruefSkip = l; if (S.view === 'todo' && S.todoTab === 'pruef' && $('setup').classList.contains('hidden')) renderTodos(); },
      () => { skipUnsub = null; clearTimeout(skipRetry); skipRetry = setTimeout(ensureTodoSub, 8000); }) || (() => {});
  } else if (!amAdmin() && skipUnsub) { skipUnsub(); skipUnsub = null; S.pruefSkip = []; }
}
function renderNav() {
  renderNavGroups();
  ensureTodoSub();
  $('nav-todo').classList.toggle('hidden', !amAdmin());
  const nav = $('nav-cats');
  nav.querySelectorAll('.nav-item').forEach(n => n.remove());
  CATEGORIES.forEach(cat => {
    const el = document.createElement('div');
    el.className = 'nav-item' + (S.view === 'list' && S.cat === cat ? ' active' : '');
    el.textContent = cat;
    el.dataset.cat = cat;
    nav.appendChild(el);
  });
  $('nav-archive').classList.toggle('active', S.view === 'archive' || S.view === 'protocol');
  $('nav-live').classList.toggle('active', S.view === 'live' || S.view === 'liveview');
  $('nav-fleet').classList.toggle('active', S.view === 'fleet' || S.view === 'vehicle');
  $('nav-todo').classList.toggle('active', S.view === 'todo');
  document.querySelectorAll('#nav-orders .nav-item[data-ostatus]').forEach(n => n.classList.toggle('active',
    (S.view === 'orders' || S.view === 'order') && (n.dataset.ostatus || '') === S.ordersFilter));
  $('orders-count').textContent = S.orders.filter(o => o.status !== 'fertig').length;
  $('nav-stock').classList.toggle('active', S.view === 'stock' || S.view === 'article');
  $('nav-reorder').classList.toggle('active', S.view === 'reorder');
  $('nav-reorder').classList.toggle('hidden', !amAdmin());
  $('stock-count').textContent = S.articles.length;
  const low = S.articles.filter(x => artStatus(x) !== 'ok').length;
  $('reorder-count').textContent = low;
  $('reorder-count').classList.toggle('count-warn', low > 0);
  $('arch-count').textContent = S.protocols.length;
  $('fleet-count').textContent = S.vehicles.length;

  const meBtn = $('btn-me');
  $('me-label').innerHTML = S.me ? esc(S.me) + (amAdmin() ? '<span class="admin-tag">Admin</span>' : '') : 'Auswählen …';
  meBtn.dataset.who = S.me ? monteurLabel(S.me) : '';
  meBtn.title = [meBtn.dataset.who, meBtn.dataset.status].filter(Boolean).join(' · ');

}

function renderChrome() {
  const mode = S.view === 'list' ? (S.edit ? 'edit' : 'list') : (S.view === 'protocol' && S.protoEdit ? 'protoedit' : S.view);
  const admin = amAdmin();
  document.querySelectorAll('#hero-actions [data-show]').forEach(b => {
    const tokens = b.dataset.show.split(' ');
    const show = tokens.includes(mode) && (!tokens.includes('admin') || admin);
    b.classList.toggle('hidden', !show);
  });

  let title;
  if (mode === 'home') title = 'Startseite';
  else if (mode === 'stats') title = 'Statistik Aufträge';
  else if (mode === 'lstats') title = 'Statistik Lager';
  else if (mode === 'todo') title = 'To-Do-Liste';
  else if (mode === 'live') title = 'Laufende Servicelisten';
  else if (mode === 'liveview') { const r = S.running.find(x => x.id === S.liveId); title = 'Live: ' + (r ? r.cat + ' ' + ((r.draft && r.draft.header && r.draft.header.fId) || '') : 'Serviceliste'); }
  else if (mode === 'archive') title = 'Archiv';
  else if (mode === 'fleet') title = 'Fuhrpark';
  else if (mode === 'vehicle') { const v = S.vehicles.find(x => x.id === S.openVehId); title = 'Fahrzeugakte ' + (v ? (v.code || v.typ || '') : ''); }
  else if (mode === 'orders') title = 'Werkstattaufträge' + (S.ordersFilter ? ' · ' + ORDER_STATUS[S.ordersFilter] : '');
  else if (mode === 'order') title = 'Auftrag ' + ((S.orderEdit && S.orderEdit.nr) || '');
  else if (mode === 'stock') title = 'Lager';
  else if (mode === 'article') title = (S.artEdit && S.artEdit.name) || 'Artikel';
  else if (mode === 'reorder') title = 'Bestellvorschläge';
  else if (mode === 'protocol' || mode === 'protoedit') {
    const p = S.protocols.find(x => x.id === S.openId);
    title = 'Protokoll ' + (p ? p.category : '');
  } else title = (S.edit ? 'Vorlage ' : 'Serviceliste ') + S.cat;
  $('main-title').textContent = title;
  $('hero-badge').innerHTML = mode === 'order' && S.orderEdit ? statusBadge(S.orderEdit.status) : '';
  $('sidebar-sub').textContent = mode === 'home' ? 'Betriebsportal' : (mode === 'stats' || mode === 'lstats') ? 'Statistik' : mode === 'todo' ? 'To-Do-Liste' : (mode === 'live' || mode === 'liveview') ? 'Laufende Listen' : (mode === 'stock' || mode === 'article' || mode === 'reorder') ? 'Lager' : (mode === 'orders' || mode === 'order') ? 'Werkstattaufträge' : (mode === 'fleet' || mode === 'vehicle') ? 'Fuhrpark' : (mode === 'archive' || mode === 'protocol' || mode === 'protoedit') ? 'Archiv' : 'Serviceliste ' + S.cat;
  document.title = title + ' · Krandienst Schulz';

  $('view-home').classList.toggle('hidden', S.view !== 'home');
  document.body.classList.toggle('is-home', S.view === 'home');
  $('view-list').classList.toggle('hidden', S.view !== 'list');
  $('view-archive').classList.toggle('hidden', S.view !== 'archive');
  $('view-live').classList.toggle('hidden', S.view !== 'live' && S.view !== 'liveview');
  $('view-stats').classList.toggle('hidden', S.view !== 'stats');
  $('view-lstats').classList.toggle('hidden', S.view !== 'lstats');
  $('view-todo').classList.toggle('hidden', S.view !== 'todo');
  $('view-protocol').classList.toggle('hidden', S.view !== 'protocol');
  $('view-fleet').classList.toggle('hidden', S.view !== 'fleet');
  $('view-vehicle').classList.toggle('hidden', S.view !== 'vehicle');
  $('view-orders').classList.toggle('hidden', S.view !== 'orders');
  $('view-order').classList.toggle('hidden', S.view !== 'order');
  $('view-stock').classList.toggle('hidden', S.view !== 'stock');
  $('view-article').classList.toggle('hidden', S.view !== 'article');
  $('view-reorder').classList.toggle('hidden', S.view !== 'reorder');
  $('cards').classList.toggle('hidden', ['home', 'stats', 'lstats', 'todo', 'live', 'liveview', 'archive', 'edit', 'fleet', 'vehicle', 'orders', 'order', 'stock', 'article', 'reorder'].includes(mode));
  $('edit-banner').classList.toggle('hidden', mode !== 'edit');
  renderOrderLink();
  const cp = document.querySelector('#hero-actions [data-act="close-protocol"]');
  if (cp) cp.textContent = (mode === 'list' && draft.header && draft.header.orderId) ? '✓ Zum Auftrag hinzufügen' : 'Protokoll abschließen';
  $('edit-tools').classList.toggle('hidden', mode !== 'edit');
  $('monteure-box').classList.toggle('hidden', mode === 'edit');

  const readOnly = mode === 'protocol';   // beim Bearbeiten (protoedit) sind die Kopffelder frei
  HEADER_FIELDS.forEach(id => { $(id).readOnly = readOnly; });
  $('cards').classList.toggle('ro', readOnly);
  renderNav();
}

/* ---------- Ausfüllen ---------- */
function renderFill() {
  const container = $('groups-container');
  const tpl = tplFor(S.cat);
  let html = '';
  tpl.groups.forEach(g => {
    const gOff = !!draft.off[g.id];
    let rows = '';
    g.items.forEach(it => {
      const off = !!draft.off[it.id];
      const st = draft.status[it.id] || {};
      rows += `
        <tr data-iid="${esc(it.id)}" class="${off ? 'is-disabled' : ''}">
          <td class="center no-print"><input type="checkbox" class="chk-row-active" ${off ? '' : 'checked'} aria-label="Prüfpunkt aktiv"></td>
          <td class="item-text">${esc(it.text)}</td>
          <td contenteditable="true" class="editable-cell note">${esc(draft.notes[it.id] || '')}</td>
          <td class="center"><input type="checkbox" class="chk-status" data-k="io" ${st.io ? 'checked' : ''} aria-label="i.O."></td>
          <td class="center"><input type="checkbox" class="chk-status" data-k="nio" ${st.nio ? 'checked' : ''} aria-label="n.i.O."></td>
          <td class="center"><input type="checkbox" class="chk-status" data-k="beh" ${st.beh ? 'checked' : ''} aria-label="behoben"></td>
        </tr>`;
    });
    html += `
      <div class="box ${gOff ? 'is-disabled' : ''}" data-gid="${esc(g.id)}">
        <div class="sec-title">
          <div class="title-left">
            <input type="checkbox" class="chk-group-active no-print" ${gOff ? '' : 'checked'} title="Hauptgruppe aktivieren/deaktivieren">
            <span class="readonly-title">${esc(g.title)}</span>
          </div>
        </div>
        <table class="service-table st-fill">
          <thead><tr>
            <th class="col-toggle no-print" title="Zeile aktivieren/deaktivieren">Aktiv</th>
            <th class="col-desc">Prüfpunkt / Arbeitsschritt</th>
            <th class="col-note">Bemerkung / Zusatz</th>
            <th class="col-status">i.O.${allIoBox()}</th><th class="col-status">n.i.O.</th><th class="col-status">behoben</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  });
  container.innerHTML = html || '<div class="empty-note">Diese Vorlage ist noch leer.</div>';
  container.querySelectorAll('.box').forEach(syncAllIo);
}
/* Sammel-Haken „alle i.O.“ im Kopf jeder Hauptgruppe */
const allIoBox = () => `<label class="chk-all-wrap no-print" title="Alle Prüfpunkte dieser Gruppe auf i.O. setzen"><input type="checkbox" class="chk-all-io" aria-label="Ganze Gruppe i.O."></label>`;
function syncAllIo(box) {
  const all = box && box.querySelector('.chk-all-io'); if (!all) return;
  const rows = [...box.querySelectorAll('tbody tr')].filter(tr => !tr.classList.contains('is-disabled'));
  // „fertig“ = jeder aktive Punkt ist bewertet (i.O. oder n.i.O.); halb gefüllt, wenn erst ein Teil bewertet ist
  const on = (tr, k) => { const c = tr.querySelector(`.chk-status[data-k="${k}"]`); return !!(c && c.checked); };
  const n = rows.filter(tr => on(tr, 'io') || on(tr, 'nio')).length, io = rows.filter(tr => on(tr, 'io')).length;
  all.checked = rows.length > 0 && n === rows.length && io > 0; all.indeterminate = n > 0 && !all.checked;
}
/* Ganze Gruppe i.O. setzen bzw. wieder leeren – n.i.O.-Punkte bleiben unangetastet (kein Mangel geht verloren) */
function setGroupIo(all, onRow) {
  const box = all.closest('.box'), on = all.checked; let skipped = 0;
  box.querySelectorAll('tbody tr').forEach(tr => {
    if (tr.classList.contains('is-disabled')) return;
    const io = tr.querySelector('.chk-status[data-k="io"]'), nio = tr.querySelector('.chk-status[data-k="nio"]'); if (!io) return;
    if (on) { if (nio && nio.checked) { skipped++; return; } if (io.checked) return; io.checked = true; }
    else { if (!io.checked) return; io.checked = false; }
    applyStatusLogic(io); if (onRow) onRow(io);
  });
  syncAllIo(box);
  if (skipped) showToast(`${skipped} Punkt${skipped === 1 ? '' : 'e'} mit n.i.O. bleib${skipped === 1 ? 't' : 'en'} unverändert`);
}

function applyHeader(h) {
  HEADER_FIELDS.forEach(id => { $(id).value = (h && h[id]) || ''; });
  markEmptyDate();
  renderVehInfo(h || {});
}

/* Kennzeichen / Werk-Nr. unter „ID / Fahrzeug“ (aus dem Fuhrpark oder im Protokoll gespeichert) */
function renderVehInfo(h) {
  const parts = [h.kz, h.werk ? 'Werk-Nr. ' + h.werk : ''].filter(Boolean);
  $('veh-info').textContent = parts.join(' · ');
}
function fillVehicleList() {
  $('veh-list').innerHTML = sortVehicles(S.vehicles).map(v =>
    `<option value="${esc(vehicleLabel(v))}">${esc([v.kz, v.werk].filter(Boolean).join(' · '))}</option>`).join('');
}
/* Eingabe im Feld „ID / Fahrzeug“ mit dem Fuhrpark abgleichen */
function matchVehicle(value) {
  const val = String(value || '').trim().toLowerCase();
  if (!val) return null;
  return S.vehicles.find(v => vehicleLabel(v).toLowerCase() === val)
    || S.vehicles.find(v => v.code && v.code.toLowerCase() === val)
    || S.vehicles.find(v => v.kz && v.kz.toLowerCase() === val) || null;
}
function syncHeaderVehicle() {
  const v = matchVehicle(draft.header.fId);
  if (v) { draft.header.vehId = v.id; draft.header.kz = v.kz || ''; draft.header.werk = v.werk || ''; draft.header.typ = v.typ || ''; }
  else { delete draft.header.vehId; delete draft.header.kz; delete draft.header.werk; delete draft.header.typ; }
  renderVehInfo(draft.header);
}

/* =====================================================================
   Lager / Warenwirtschaft
   ===================================================================== */
const EINHEITEN = ['Stk.', 'L', 'kg', 'm', 'Dose', 'Fass', 'Set', 'Karton', 'Paar', 'Rolle'];
const DEFAULT_KATS = ['Filter', 'Gase', 'Lampen', 'Öl', 'PSA', 'Schmierstoffe', 'Spraydosen', 'Verbrauchsmaterial'];
const DEFAULT_ORTE = ['Hauptlager', 'Werkstatt', 'Ersatzteillager'];
const ART_FIELDS = ['sku', 'barcode', 'name', 'kat', 'einheit', 'gebinde', 'lagerort', 'minBestand', 'preis', 'notes', 'suppliers'];
const deSort = (x, y) => String(x).localeCompare(String(y), 'de', { sensitivity: 'base', numeric: true });
const kategorien = () => [...new Set([...DEFAULT_KATS, ...(S.lagerCfg.kategorien || []), ...S.articles.map(x => x.kat).filter(Boolean)])].sort(deSort);
const lagerorte = () => { const aus = S.lagerCfg.lagerorteAus || [];
  return [...new Set([...DEFAULT_ORTE.filter(o => !aus.includes(o)), ...(S.lagerCfg.lagerorte || []), ...S.articles.map(x => x.lagerort).filter(Boolean)])].sort(deSort); };
const fmtNum = (n) => (Math.round(num(n) * 1000) / 1000).toLocaleString('de-DE', { maximumFractionDigits: 3 });
const fmtEuro = (n) => num(n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
/* Ampel: leer (≤ 0) · niedrig (≤ Mindestbestand) · ok */
function artStatus(x) { const b = num(x.bestand), m = num(x.minBestand); return b <= 0 ? 'leer' : (b <= m ? 'niedrig' : 'ok'); }
const ART_ST = { leer: ['bad', 'leer'], niedrig: ['pend', 'nachbestellen'], ok: ['ok', 'OK'] };
const artBadge = (x) => { const [c, t] = ART_ST[artStatus(x)]; return `<span class="badge ${c}">${t}</span>`; };
function normalizeArticle(x) {
  const d = { id: x.id, bestand: num(x.bestand), bestandVon: x.bestandVon || '' };
  ART_FIELDS.forEach(f => { d[f] = x[f] !== undefined ? x[f] : ''; });
  d.einheit = d.einheit || 'Stk.'; d.kat = d.kat || 'Verbrauchsmaterial'; d.lagerort = d.lagerort || DEFAULT_ORTE[0];
  d.suppliers = Array.isArray(x.suppliers) ? x.suppliers.map(s => ({ name: s.name || '', bestellNr: s.bestellNr || '', gebinde: s.gebinde || '', preis: s.preis ?? '' })) : [];
  return d;
}
/* Empfohlene Bestellmenge: auf das Doppelte des Mindestbestands auffüllen (mind. 1) */
const recQty = (x) => Math.max(1, num(x.minBestand) * 2 - num(x.bestand));

function renderStock() {
  // Filter-Auswahl befüllen (Auswahl behalten)
  const fill = (id, list, all, extra = '') => { const sel = $(id), cur = sel.value;
    sel.innerHTML = `<option value="">${all}</option>` + list.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('') + extra;
    sel.value = list.includes(cur) ? cur : ''; };
  // alle bekannten Lagerorte (auch neu angelegte ohne Artikel); Admins können hier einen neuen anlegen
  fill('stock-ort', lagerorte(), 'Alle Lagerorte', amAdmin() ? '<option value="__neu__">+ Neuer Lagerort …</option><option value="__edit__">⚙ Lagerorte verwalten …</option>' : '');
  fill('stock-kat', kategorien(), 'Alle Kategorien', amAdmin() ? '<option value="__neu__">+ Neue Kategorie …</option>' : '');
  if (S.lagerError) {
    $('stock-summary').innerHTML = '';
    $('stock-list').innerHTML = `<div class="empty-note">${S.lagerError === 'rules'
      ? '<b>Lager noch nicht freigeschaltet.</b><br>Die Firebase-Regeln werden beim nächsten Update eingespielt.'
      : 'Das Lager konnte nicht geladen werden. Bitte später erneut versuchen.'}</div>`;
    return;
  }
  const q = $('stock-search').value.trim().toLowerCase(), ort = $('stock-ort').value, kat = $('stock-kat').value;
  const list = S.articles
    .filter(x => (!ort || x.lagerort === ort) && (!kat || x.kat === kat))
    .filter(x => !q || [x.sku, x.barcode, x.name, x.kat, x.lagerort, x.gebinde, x.notes, ...(x.suppliers || []).flatMap(s => [s.name, s.bestellNr])].join(' ').toLowerCase().includes(q))
    .sort((x, y) => deSort(x.name || '', y.name || ''));
  // Auswertung (nur Admins): folgt Lagerort- und Kategorie-Filter, „Alle“ = gesamtes Lager
  const scope = S.articles.filter(x => (!ort || x.lagerort === ort) && (!kat || x.kat === kat));
  const total = scope.reduce((s, x) => s + num(x.bestand) * num(x.preis), 0);
  const leer = scope.filter(x => artStatus(x) === 'leer').length, low = scope.filter(x => artStatus(x) === 'niedrig').length;
  const where = [ort || 'Gesamtes Lager', kat].filter(Boolean).join(' · ');
  $('stock-summary').innerHTML = amAdmin() && S.articles.length ? `<div class="fleet-summary">
      <span class="badge cat">${esc(where)}: ${scope.length} Artikel · Lagerwert ${esc(fmtEuro(total))}</span>
      ${leer ? `<span class="badge bad">${leer} leer</span>` : ''}${low ? `<span class="badge pend">${low} nachbestellen</span>` : ''}
      ${scope.length && !leer && !low ? '<span class="badge ok">Alle Bestände ausreichend</span>' : ''}
    </div>` : '';
  if (!S.articles.length) {
    $('stock-list').innerHTML = `<div class="empty-note">Noch keine Artikel im Lager.<br>${amAdmin() ? 'Über „+ Artikel“ den ersten anlegen.' : 'Artikel legen die Admins (SE, KÖ) an.'}</div>`;
    return;
  }
  if (!list.length) { $('stock-list').innerHTML = '<div class="empty-note">Kein Artikel zu dieser Auswahl.</div>'; return; }
  // offenes Buchungsfeld: Eingaben und Fokus über das Neuzeichnen retten
  const keep = { qty: $('qd-qty') ? $('qd-qty').value : '', note: $('qd-note') ? $('qd-note').value : '', focus: document.activeElement && document.activeElement.id };
  if (S.expandedArt && !list.some(x => x.id === S.expandedArt)) collapseArt();
  $('stock-list').innerHTML = list.map(x => `
    <div class="art-item${S.expandedArt === x.id ? ' open' : ''}">
    <button class="arch-row art-row" data-aid="${esc(x.id)}" type="button" aria-expanded="${S.expandedArt === x.id}">
      <span class="arch-main">
        <span class="veh">${esc(x.name || 'Ohne Bezeichnung')}</span>
        <span class="meta" style="display:block">${x.sku ? `<span class="mono">${esc(x.sku)}</span> · ` : ''}${esc([x.kat, x.lagerort, x.gebinde].filter(Boolean).join(' · '))}</span>
      </span>
      <span class="badges"><span class="art-qty">${esc(fmtNum(x.bestand))} ${esc(x.einheit || '')}</span>${artBadge(x)}</span>
    </button>${S.expandedArt === x.id ? quickBookHtml(x) : ''}</div>`).join('');
  if ($('qd-qty')) {
    $('qd-qty').value = keep.qty; $('qd-note').value = keep.note;
    if (keep.focus === 'qd-qty' || keep.focus === 'qd-note') $(keep.focus).focus();
    renderQuickHist();
  }
}
/* Schnellbuchung direkt in der Liste (für alle); Admins kommen von hier zu den Stammdaten */
function quickBookHtml(x) {
  return `<div class="art-drop">
      <div class="book-row qd-row">
        <input id="qd-qty" class="o-field-in" inputmode="decimal" placeholder="Menge (${esc(x.einheit || 'Stk.')})" autocomplete="off">
        <input id="qd-note" class="o-field-in" placeholder="Verwendungszweck / Auftrag-Nr. …" autocomplete="off">
        <button class="btn-sec btn-in" data-act="qbook-in" type="button">+ Zulauf</button>
        <button class="btn-sec btn-danger" data-act="qbook-out" type="button">− Entnahme</button>
      </div>
      <div id="qd-hist" class="qd-hist"></div>
      ${amAdmin() ? `<div class="qd-admin"><button class="btn-sec" data-act="open-article" data-aid="${esc(x.id)}" type="button">✎ Stammdaten &amp; Inventur</button></div>` : ''}
    </div>`;
}
function renderQuickHist() {
  const box = $('qd-hist'); if (!box) return;
  const x = S.articles.find(y => y.id === S.expandedArt); if (!x) return;
  box.innerHTML = S.bookings.length ? '<span class="qd-label">Letzte Buchungen</span>' + S.bookings.slice(0, 3).map(b => {
    const m = num(b.menge), sign = b.typ === 'Zulauf' ? '+' : b.typ === 'Entnahme' ? '−' : (m >= 0 ? '+' : '−');
    return `<div class="qd-h h-${esc(b.typ)}"><span>${esc(new Date(b.ts || 0).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }))}</span>
      <b class="mono">${sign}${esc(fmtNum(Math.abs(m)))} ${esc(x.einheit || '')}</b><span class="qd-g">${esc(b.grund || b.typ)}</span><span>${esc(b.von || '')}</span></div>`;
  }).join('') : '<span class="qd-label">Noch keine Buchungen</span>';
}
function toggleArt(id) {
  if (S.expandedArt === id) { collapseArt(); }
  else { S.expandedArt = id; subscribeBookings(id); }
  renderStock();
  if (S.expandedArt) { const q = $('qd-qty'); if (q) { q.closest('.art-item').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); if (window.innerWidth > 940) q.focus(); } }
}
function collapseArt() { S.expandedArt = null; if (S.view !== 'article') closeArticleSubs(); }

/* ---------- Barcode-Scanner (Kamera) ----------
   Android/Chromebook: eingebauter BarcodeDetector. iPhone u. a.: ZXing (vendor/zxing, erst bei Bedarf geladen). */
const SCAN_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'codabar', 'qr_code', 'data_matrix'];
let zxingPromise = null;
function loadZXing() {
  if (window.ZXing) return Promise.resolve(window.ZXing);
  return zxingPromise || (zxingPromise = new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = 'vendor/zxing/zxing.min.js';
    s.onload = () => res(window.ZXing); s.onerror = () => { zxingPromise = null; rej(new Error('Scanner konnte nicht geladen werden')); };
    document.head.appendChild(s);
  }));
}
async function makeDetector() {
  if ('BarcodeDetector' in window) {
    try {
      const sup = await window.BarcodeDetector.getSupportedFormats();
      const f = SCAN_FORMATS.filter(x => sup.includes(x));
      if (f.length) { const d = new window.BarcodeDetector({ formats: f }); return async (v) => { const r = await d.detect(v); return r[0] ? r[0].rawValue : null; }; }
    } catch (e) { /* weiter mit ZXing */ }
  }
  const Z = await loadZXing();
  const F = Z.BarcodeFormat, hints = new Map();
  hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.CODE_93, F.ITF, F.CODABAR, F.QR_CODE, F.DATA_MATRIX]);
  hints.set(Z.DecodeHintType.TRY_HARDER, true);
  const reader = new Z.MultiFormatReader(); reader.setHints(hints);
  const c = document.createElement('canvas'), ctx = c.getContext('2d', { willReadFrequently: true });
  return async (v) => {
    const w = v.videoWidth, h = v.videoHeight; if (!w || !h) return null;
    const k = Math.min(1, 960 / w); c.width = Math.round(w * k); c.height = Math.round(h * k);
    ctx.drawImage(v, 0, 0, c.width, c.height);
    try { return reader.decode(new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(c)))).getText(); }
    catch (e) { return null; } finally { reader.reset(); }
  };
}
let scanCleanup = null;
function closeScanner(val) { if (scanCleanup) scanCleanup(val === undefined ? null : val); }
/* Öffnet die Kamera; liefert den gelesenen Code oder null (abgebrochen). Code kann auch eingetippt werden. */
function scanBarcode(title) {
  return new Promise((resolve) => {
    const ov = $('scan-ov');
    ov.innerHTML = `<div class="scan-card">
      <div class="scan-head"><b>${esc(title || 'Barcode scannen')}</b><button type="button" class="scan-x" data-scan="cancel" aria-label="Schließen">✕</button></div>
      <div class="scan-box"><video id="scan-video" playsinline muted autoplay></video><div class="scan-frame"></div><div class="scan-msg" id="scan-msg">Kamera wird gestartet …</div></div>
      <form class="scan-manual" id="scan-form"><input id="scan-input" placeholder="oder Code eintippen" autocomplete="off" inputmode="text"><button class="btn-sec" type="submit">OK</button></form>
    </div>`;
    ov.classList.remove('hidden');
    let stream = null, stopped = false;
    const finish = (val) => {
      if (stopped) return; stopped = true; scanCleanup = null;
      if (stream) stream.getTracks().forEach(t => t.stop());
      ov.classList.add('hidden'); ov.innerHTML = ''; ov.onclick = null; ov.onsubmit = null; document.removeEventListener('keydown', onKey, true);
      resolve(val ? String(val).trim() : null);
    };
    scanCleanup = finish;
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); finish(null); } };
    document.addEventListener('keydown', onKey, true);
    ov.onclick = (e) => { if (e.target.closest('[data-scan="cancel"]') || e.target === ov) finish(null); };
    ov.onsubmit = (e) => { e.preventDefault(); const v = $('scan-input').value.trim(); if (v) finish(v); };
    (async () => {
      const video = $('scan-video'), msg = $('scan-msg');
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('nocam');
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        if (stopped) { stream.getTracks().forEach(t => t.stop()); return; }
        video.srcObject = stream; await video.play().catch(() => {});
        const detect = await makeDetector();
        msg.textContent = 'Barcode in den Rahmen halten';
        const loop = async () => {
          if (stopped) return;
          let val = null; try { val = await detect(video); } catch (e) { /* nächster Versuch */ }
          if (val) { if (navigator.vibrate) navigator.vibrate(60); finish(val); return; }
          setTimeout(loop, 180);
        };
        loop();
      } catch (e) {
        msg.textContent = e && e.name === 'NotAllowedError' ? 'Kamera nicht erlaubt – in den Einstellungen des Geräts freigeben oder Code eintippen.' : 'Keine Kamera verfügbar – Code bitte eintippen.';
        msg.classList.add('err'); const i = $('scan-input'); if (i) i.focus();
      }
    })();
  });
}
const normCode = (s) => String(s || '').trim().toLowerCase();
const findArticleByCode = (code) => { const c = normCode(code); if (!c) return null;
  if (c.startsWith('kds:')) { const id = String(code).trim().slice(4); const x = S.articles.find(a => a.id === id); if (x) return x; }   // eigenes QR-Etikett
  return S.articles.find(a => normCode(a.barcode) === c) || S.articles.find(a => normCode(a.sku) === c) || null; };

/* ---------- QR-Etiketten zum Ausdrucken ----------
   Inhalt: vorhandener Barcode des Artikels, sonst „KDS:<Kennung>“ – beides findet der Scanner. */
const LABEL_FORMATS = {
  a4_3x8: { name: 'A4-Bogen 3 × 8 (70 × 37 mm)', cols: 3, rows: 8, w: 70, h: 37, page: 'A4', padTop: 0.5 },
  a4_2x5: { name: 'A4-Bogen 2 × 5, groß (105 × 57 mm)', cols: 2, rows: 5, w: 105, h: 57, page: 'A4', padTop: 6 },
  roll_62x29: { name: 'Etikettendrucker 62 × 29 mm (einzeln)', cols: 1, rows: 1, w: 62, h: 29, page: '62mm 29mm', padTop: 0 },
};
let qrPromise = null;
function loadQR() {
  if (window.qrcode) return Promise.resolve(window.qrcode);
  return qrPromise || (qrPromise = new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = 'vendor/qrcode/qrcode.js';
    s.onload = () => res(window.qrcode); s.onerror = () => { qrPromise = null; rej(new Error('QR-Erzeugung konnte nicht geladen werden')); };
    document.head.appendChild(s);
  }));
}
const labelCode = (a) => a.barcode ? String(a.barcode).trim() : 'KDS:' + a.id;
function qrSvg(text) {
  const q = window.qrcode(0, 'M'); q.addData(text); q.make();
  return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
}
function openLabelDialog(preIds) {
  const ov = $('setup');
  const sel = new Set(preIds || []);
  let fmt = lsGet('kds_label_fmt', 'a4_3x8'); if (!LABEL_FORMATS[fmt]) fmt = 'a4_3x8';
  const arts = () => S.articles.slice().sort((x, y) => deSort(x.name || '', y.name || ''));
  const drawList = () => {
    const q = ($('lb-q') ? $('lb-q').value : '').trim().toLowerCase();
    $('lb-list').innerHTML = arts().filter(a => !q || [a.sku, a.name, a.kat, a.lagerort].join(' ').toLowerCase().includes(q)).map(a => `
      <label class="lb-item"><input type="checkbox" value="${esc(a.id)}" ${sel.has(a.id) ? 'checked' : ''}>
        <span><b>${esc(a.name)}</b><small>${esc([a.sku, a.lagerort, a.barcode ? 'Code ' + a.barcode : 'neuer QR-Code'].filter(Boolean).join(' · '))}</small></span></label>`).join('')
      || '<p class="proto-meta">Kein Artikel gefunden.</p>';
    sum();
  };
  const sum = () => {
    const f = LABEL_FORMATS[$('lb-fmt').value], n = sel.size * Math.max(1, +$('lb-copies').value || 1), per = f.cols * f.rows;
    const off = f.cols * f.rows > 1 ? Math.max(0, (+$('lb-start').value || 1) - 1) : 0;
    $('lb-sum').textContent = n ? `${n} Etikett${n === 1 ? '' : 'en'}${per > 1 ? ` auf ${Math.ceil((n + off) / per)} Bogen` : ''}` : 'Noch kein Artikel gewählt';
    $('lb-start-wrap').style.display = per > 1 ? '' : 'none';
  };
  ov.innerHTML = `<div class="setup-card lb-card">${cardHead}<h3>🏷 QR-Etiketten drucken</h3>
    <p>Für Regal, Kiste oder Gebinde. Gescannt öffnet das Etikett direkt den Artikel zum Buchen.</p>
    <div class="lb-opts">
      <div class="field"><label for="lb-fmt">Format</label><select id="lb-fmt">${Object.entries(LABEL_FORMATS).map(([k, f]) => `<option value="${k}" ${k === fmt ? 'selected' : ''}>${f.name}</option>`).join('')}</select></div>
      <div class="field"><label for="lb-copies">Anzahl je Artikel</label><input id="lb-copies" type="number" min="1" max="50" value="1" inputmode="numeric"></div>
      <div class="field" id="lb-start-wrap"><label for="lb-start">Beginnen bei Etikett Nr.</label><input id="lb-start" type="number" min="1" value="1" inputmode="numeric"></div>
    </div>
    <div class="field bc-wrap"><input id="lb-q" placeholder="Artikel suchen …" autocomplete="off"><button class="btn-sec" type="button" data-l="all">Alle</button><button class="btn-sec" type="button" data-l="none">Keine</button></div>
    <div id="lb-list" class="osp-list lb-list"></div>
    <p class="proto-meta" id="lb-sum"></p>
    <button class="btn-big" type="button" data-l="print">Drucken</button>
    <div class="setup-back"><button class="link-btn" data-n="close" type="button">Abbrechen</button></div></div>`;
  ov.classList.remove('hidden'); drawList();
  const close = () => { ov.classList.add('hidden'); ov.onclick = null; ov.oninput = null; ov.onchange = null; };
  ov.oninput = (e) => { if (e.target.id === 'lb-q') drawList(); else sum(); };
  ov.onchange = (e) => {
    if (e.target.matches('.lb-item input')) { e.target.checked ? sel.add(e.target.value) : sel.delete(e.target.value); sum(); }
    if (e.target.id === 'lb-fmt') { lsSet('kds_label_fmt', e.target.value); sum(); }
  };
  ov.onclick = async (e) => {
    if (e.target.closest('[data-n="close"]')) { close(); return; }
    const l = e.target.closest('[data-l]'); if (!l) return;
    if (l.dataset.l === 'all') { $('lb-list').querySelectorAll('.lb-item input').forEach(i => { i.checked = true; sel.add(i.value); }); sum(); }
    if (l.dataset.l === 'none') { sel.clear(); $('lb-list').querySelectorAll('.lb-item input').forEach(i => { i.checked = false; }); sum(); }
    if (l.dataset.l === 'print') {
      if (!sel.size) { showToast('Bitte mindestens einen Artikel wählen'); return; }
      const f = $('lb-fmt').value, copies = Math.min(50, Math.max(1, +$('lb-copies').value || 1)), start = Math.max(1, +$('lb-start').value || 1);
      close();
      try { await printLabels(arts().filter(a => sel.has(a.id)), f, copies, start); } catch (err) { showToast(err.message || 'Drucken fehlgeschlagen'); }
    }
  };
}
async function printLabels(list, fmtKey, copies, start) {
  await loadQR();
  const f = LABEL_FORMATS[fmtKey], per = f.cols * f.rows;
  const cells = []; for (let i = 0; i < (per > 1 ? start - 1 : 0); i++) cells.push(null);
  list.forEach(a => { for (let i = 0; i < copies; i++) cells.push(a); });
  const pages = []; for (let i = 0; i < cells.length; i += per) pages.push(cells.slice(i, i + per));
  const big = f.h >= 50;
  const cell = (a) => a ? `<div class="lbl${big ? ' big' : ''}" style="width:${f.w}mm;height:${f.h}mm">
      <div class="lbl-qr">${qrSvg(labelCode(a))}</div>
      <div class="lbl-t"><b>${esc(a.name || '')}</b>
        ${a.sku ? `<span class="lbl-sku">${esc(a.sku)}</span>` : ''}
        <span>${esc([a.lagerort, a.gebinde].filter(Boolean).join(' · '))}</span>
        <small>${esc(labelCode(a).startsWith('KDS:') ? 'Krandienst Schulz' : labelCode(a))}</small></div></div>`
    : `<div class="lbl empty" style="width:${f.w}mm;height:${f.h}mm"></div>`;
  $('label-sheet').innerHTML = pages.map(p => `<div class="lbl-page" style="grid-template-columns:repeat(${f.cols}, ${f.w}mm);padding-top:${f.padTop}mm">${p.map(cell).join('')}</div>`).join('');
  let st = $('label-page-style'); if (!st) { st = document.createElement('style'); st.id = 'label-page-style'; document.head.appendChild(st); }
  st.textContent = `@media print { @page { size: ${f.page}; margin: 0 } }`;
  document.body.classList.add('print-labels');
  const done = () => { document.body.classList.remove('print-labels'); st.textContent = ''; window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  await new Promise(r => setTimeout(r, 60));
  try { window.print(); } catch (e) { done(); throw new Error('Drucken wird von diesem Browser nicht unterstützt'); }
  setTimeout(() => { if (!window.matchMedia('print').matches) done(); }, 1500);
}
/* Artikelliste: scannen → Buchungsfeld des Artikels aufklappen; unbekannt → (Admins) zuordnen oder neu anlegen */
async function scanInStock() {
  const code = await scanBarcode('Artikel scannen'); if (!code) return;
  const x = findArticleByCode(code);
  if (x) { showArticleInStock(x.id); showToast(`${x.name} – Menge eingeben und buchen`); return; }
  if (!amAdmin()) { showToast(`Code ${code} ist keinem Artikel zugeordnet – SE oder KÖ können ihn zuordnen`); return; }
  assignCodeDialog(code);
}
function showArticleInStock(id) {
  $('stock-search').value = ''; $('stock-ort').value = ''; $('stock-kat').value = '';
  if (S.view !== 'stock') { S.view = 'stock'; render(); }
  S.expandedArt = id; subscribeBookings(id); renderStock();
  const it = document.querySelector(`.art-row[data-aid="${CSS.escape(id)}"]`);
  if (it) it.closest('.art-item').scrollIntoView({ block: 'center', behavior: 'smooth' });
  const q = $('qd-qty'); if (q) setTimeout(() => q.focus(), 250);
}
function assignCodeDialog(code) {
  const ov = $('setup');
  const draw = (q = '') => {
    const list = S.articles.filter(a => !q || [a.sku, a.name, a.kat].join(' ').toLowerCase().includes(q.toLowerCase())).sort((x, y) => deSort(x.name || '', y.name || '')).slice(0, 60);
    $('ac-list').innerHTML = list.map(a => `<button type="button" class="osp-item" data-aid="${esc(a.id)}"><span><b>${esc(a.name)}</b><small>${esc([a.sku, a.barcode ? 'hat schon Code ' + a.barcode : ''].filter(Boolean).join(' · '))}</small></span></button>`).join('') || '<p class="proto-meta">Kein Artikel gefunden.</p>';
  };
  ov.innerHTML = `<div class="setup-card osp-card">${cardHead}<h3>Unbekannter Code</h3>
    <p><b class="mono">${esc(code)}</b> ist noch keinem Artikel zugeordnet. Einem vorhandenen Artikel zuordnen oder einen neuen anlegen.</p>
    <button class="btn-big" type="button" data-n="new">+ Neuer Artikel mit diesem Code</button>
    <div class="field" style="margin-top:12px"><input id="ac-q" placeholder="Vorhandenen Artikel suchen …" autocomplete="off"></div>
    <div id="ac-list" class="osp-list"></div>
    <div class="setup-back"><button class="link-btn" data-n="close" type="button">Abbrechen</button></div></div>`;
  ov.classList.remove('hidden'); draw();
  const close = () => { ov.classList.add('hidden'); ov.onclick = null; ov.oninput = null; };
  ov.oninput = (e) => { if (e.target.id === 'ac-q') draw(e.target.value.trim()); };
  ov.onclick = async (e) => {
    if (e.target.closest('[data-n="close"]')) { close(); return; }
    if (e.target.closest('[data-n="new"]')) { close(); await newArticle(code); return; }
    const it = e.target.closest('.osp-item'); if (!it) return;
    const a = S.articles.find(x => x.id === it.dataset.aid); if (!a) return;
    if (a.barcode && a.barcode !== code && !(await confirmModal(`„${a.name}“ hat schon den Code ${a.barcode}. Durch ${code} ersetzen?`, 'Ersetzen', false))) return;
    close();
    a.barcode = code;
    S.store.saveArticle(a.id, { barcode: code }, S.me, false).catch(err => { if (err && err.code === 'permission-denied') adminRejected(); });
    showArticleInStock(a.id); showToast(`Code ${code} → ${a.name} gespeichert`);
  };
}

/* ---------- Lagerorte verwalten (Admins): umbenennen, löschen (Artikel werden umgelagert) ---------- */
async function saveOrteCfg(add, remove) {
  const list = (S.lagerCfg.lagerorte || []).filter(o => o !== remove);
  if (add && !list.includes(add)) list.push(add);
  const aus = new Set(S.lagerCfg.lagerorteAus || []);
  if (remove && DEFAULT_ORTE.includes(remove)) aus.add(remove);
  if (add) aus.delete(add);
  const cfg = { lagerorte: list, lagerorteAus: [...aus] };
  S.lagerCfg = { ...S.lagerCfg, ...cfg };
  await S.store.saveLagerCfg(cfg);
}
async function moveArticlesOrt(from, to) {
  const arts = S.articles.filter(a => a.lagerort === from);
  for (const a of arts) { a.lagerort = to; await S.store.saveArticle(a.id, { lagerort: to }, S.me, false); }
  return arts.length;
}
function manageLagerorte() {
  const ov = $('setup');
  let ctx = null;   // { mode: 'del'|'ren', ort }
  const draw = () => {
    const orte = lagerorte(), cnt = (o) => S.articles.filter(a => a.lagerort === o).length;
    if (!ctx) {
      ov.innerHTML = `<div class="setup-card">${cardHead}<h3>Lagerorte verwalten</h3>
        <p>Umbenennen oder löschen. Liegen dort noch Artikel, werden sie in einen anderen Lagerort umgelagert.</p>
        <div class="set-list">${orte.map(o => `<div class="lo-row"><span><b>${esc(o)}</b><small>${cnt(o)} Artikel</small></span>
          <button class="btn-sec" type="button" data-lo="ren" data-o="${esc(o)}">Umbenennen</button>
          <button class="btn-sec btn-danger" type="button" data-lo="del" data-o="${esc(o)}" ${orte.length < 2 ? 'disabled' : ''}>Löschen</button></div>`).join('')}</div>
        <button class="btn-big" type="button" data-lo="add" style="margin-top:12px">+ Neuer Lagerort</button>
        <div class="setup-err" id="lo-err"></div>
        <div class="setup-back"><button class="link-btn" data-n="close" type="button">Fertig</button></div></div>`;
      return;
    }
    const o = ctx.ort, n = cnt(o), others = orte.filter(x => x !== o);
    ov.innerHTML = `<div class="setup-card">${cardHead}<h3>${ctx.mode === 'del' ? `„${esc(o)}“ löschen` : `„${esc(o)}“ umbenennen`}</h3>
      ${ctx.mode === 'ren' ? `<div class="field"><label for="lo-name">Neuer Name</label><input id="lo-name" value="${esc(o)}" autocomplete="off"></div>`
        : n ? `<p>Hier ${n === 1 ? 'liegt' : 'liegen'} noch <b>${n} Artikel</b>. Wohin ${n === 1 ? 'soll er' : 'sollen sie'} umgelagert werden?</p>
          <div class="field"><label for="lo-to">Neuer Lagerort</label><select id="lo-to">${others.map(x => `<option value="${esc(x)}">${esc(x)}</option>`).join('')}</select></div>`
        : '<p>Hier liegen keine Artikel. Der Lagerort verschwindet aus allen Auswahllisten.</p>'}
      <div class="setup-err" id="lo-err"></div>
      <button class="btn-big ${ctx.mode === 'del' ? 'btn-danger-big' : ''}" type="button" data-lo="ok">${ctx.mode === 'del' ? 'Löschen' : 'Umbenennen'}</button>
      <div class="setup-back"><button class="link-btn" data-lo="back" type="button">← Zurück</button></div></div>`;
    const i = $('lo-name'); if (i) { i.focus(); i.select(); }
  };
  ov.classList.remove('hidden'); draw();
  const close = () => { ov.classList.add('hidden'); ov.onclick = null; renderStock(); };
  ov.onclick = async (e) => {
    if (e.target.closest('[data-n="close"]')) { close(); return; }
    const b = e.target.closest('[data-lo]'); if (!b) return;
    const act = b.dataset.lo;
    if (act === 'back') { ctx = null; draw(); return; }
    if (act === 'del' || act === 'ren') { ctx = { mode: act, ort: b.dataset.o }; draw(); return; }
    if (act === 'add') {
      const v = ((await promptModal('Name des neuen Lagerorts:', 'Hinzufügen')) || '').trim(); if (!v) return;
      if (lagerorte().some(o => o.toLowerCase() === v.toLowerCase())) { showToast(`Lagerort „${v}“ gibt es schon`); return; }
      try { await saveOrteCfg(v, null); showToast(`Lagerort „${v}“ angelegt`); } catch (err) { showToast('Speichern fehlgeschlagen'); }
      draw(); return;
    }
    if (act === 'ok') {
      const o = ctx.ort; b.disabled = true;
      try {
        if (ctx.mode === 'ren') {
          const v = $('lo-name').value.trim();
          if (!v || v === o) { ctx = null; draw(); return; }
          if (lagerorte().some(x => x !== o && x.toLowerCase() === v.toLowerCase())) { $('lo-err').textContent = 'Diesen Lagerort gibt es schon – dann lieber „Löschen“ und umlagern.'; b.disabled = false; return; }
          await saveOrteCfg(v, o); const n = await moveArticlesOrt(o, v);
          showToast(`„${o}“ heißt jetzt „${v}“${n ? ` (${n} Artikel)` : ''}`);
        } else {
          const to = $('lo-to') ? $('lo-to').value : null;
          const n = to ? await moveArticlesOrt(o, to) : 0;
          await saveOrteCfg(null, o);
          showToast(`Lagerort „${o}“ gelöscht${n ? ` – ${n} Artikel nach „${to}“ umgelagert` : ''}`);
        }
        if ($('stock-ort').value === o) $('stock-ort').value = '';
        ctx = null; draw();
      } catch (err) { b.disabled = false; $('lo-err').textContent = err && err.code === 'permission-denied' ? 'Keine Berechtigung – bitte als Admin anmelden.' : 'Das hat nicht geklappt.'; }
    }
  };
}

/* ---------- Ein Artikel ---------- */
let unsubBookings = null;
let unsubArtImg = null;
function closeArticleSubs() { if (unsubBookings) { unsubBookings(); unsubBookings = null; } if (unsubArtImg) { unsubArtImg(); unsubArtImg = null; S.artImages = []; S.artImagesFor = null; } S.openArticleId = S.view === 'article' ? S.openArticleId : null; }
function subscribeBookings(aid) {
  if (unsubBookings) unsubBookings();
  if (unsubArtImg) unsubArtImg();
  S.artImages = []; S.artImagesFor = aid;
  unsubArtImg = S.store.onArtImages ? S.store.onArtImages(aid, (l) => { if (S.artImagesFor !== aid) return; S.artImages = l; if (S.view === 'article' && S.openArticleId === aid) renderArtImages(); }) : null;
  S.bookings = [];
  unsubBookings = S.store.onBookings(aid, (list) => { S.bookings = list; if (S.view === 'article' && S.openArticleId === aid) renderHistory(); if (S.view === 'stock' && S.expandedArt === aid) renderQuickHist(); });
}
function openArticle(id) {
  const x = S.articles.find(y => y.id === id);
  if (!x) return;
  flushArtSave();
  S.openArticleId = id; S.artEdit = normalizeArticle(x); S.artDirty = false;
  subscribeBookings(id);
  S.view = 'article'; render(); window.scrollTo(0, 0);
}
/* ---------- Diktieren (Spracherkennung des Browsers, Deutsch) ---------- */
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;
/* Startet die Spracherkennung; onText(endgültig, vorläufig), onState('start'|'end'|'error', grund). Rückgabe: stop() */
function startDictation(onText, onState) {
  const r = new SpeechRec();
  r.lang = 'de-DE'; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
  let fin = '';
  r.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript.trim();
      if (!t) continue;
      if (e.results[i].isFinal) fin = (fin ? fin + ' ' : '') + t; else interim += (interim ? ' ' : '') + t;
    }
    onText(fin, interim);
  };
  r.onerror = (e) => onState('error', e.error);
  r.onend = () => onState('end');
  try { r.start(); onState('start'); } catch (e) { onState('error', 'start'); }
  return () => { try { r.stop(); } catch (e) { /* schon beendet */ } };
}
const dictErr = (why) => why === 'not-allowed' || why === 'service-not-allowed' ? 'Mikrofon nicht erlaubt – in den Einstellungen des Geräts freigeben.'
  : why === 'no-speech' ? 'Nichts verstanden – bitte nochmal.' : why === 'network' ? 'Spracherkennung braucht Internet.' : 'Diktieren hat nicht geklappt.';

/* Neuer Artikel: diktieren oder tippen – die Felder werden aus dem Satz erkannt */
const katOptions = (extra) => [...new Set([...kategorien(), ...(extra ? [extra] : [])])].sort(deSort).map(k => `<option value="${esc(k)}">${esc(k)}</option>`).join('')
  + (amAdmin() ? '<option value="__neu__">+ Neue Kategorie …</option>' : '');
async function newArticle(barcode = '') {
  if (!amAdmin()) return;
  const ov = $('setup');
  const F = [['name', 'Bezeichnung *'], ['sku', 'Art.-Nr.'], ['barcode', 'Barcode / EAN'], ['kat', 'Kategorie'], ['lagerort', 'Lagerort'],
    ['einheit', 'Einheit'], ['gebinde', 'Gebinde'], ['minBestand', 'Mindestbestand'], ['preis', 'Einzelpreis (€)'], ['lieferant', 'Lieferant']];
  const touched = new Set();
  ov.innerHTML = `<div class="setup-card dk-card">${cardHead}<h3>Neuer Artikel</h3>
    ${SpeechRec ? `<button class="mic-big" type="button" data-d="mic" id="dk-mic"><span class="mic-ico">🎤</span><span id="dk-mic-l">Sprechen</span></button>`
      : '<p class="dk-hint">Tipp: Über die <b>Mikrofon-Taste der Tastatur</b> lässt sich in das Feld unten diktieren.</p>'}
    <p class="dk-hint">Zum Beispiel: <i>„Bremsenreiniger 500 ml, Artikelnummer BR 500, Kategorie Spraydosen, Lagerort Werkstatt, Einheit Dose, Mindestbestand 6, Preis 3,50, Lieferant Würth“</i></p>
    <textarea id="dk-text" rows="3" placeholder="Hier erscheint das Gesprochene – oder einfach tippen"></textarea>
    <div class="dk-status" id="dk-status"></div>
    <div class="dk-grid">${F.map(([k, l]) => `<div class="field${k === 'name' ? ' dk-wide' : ''}"><label for="dk-${k}">${l}</label>${k === 'einheit'
      ? `<select id="dk-${k}" data-k="${k}">${EINHEITEN.map(u => `<option>${u}</option>`).join('')}</select>`
      : k === 'lagerort' ? `<select id="dk-${k}" data-k="${k}">${lagerorte().map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join('')}</select>`
      : k === 'kat' ? `<select id="dk-${k}" data-k="${k}">${katOptions()}</select>`
      : `<input id="dk-${k}" data-k="${k}" autocomplete="off" ${['minBestand', 'preis', 'barcode'].includes(k) ? 'inputmode="decimal"' : ''}>`}</div>`).join('')}</div>
    <div class="setup-err" id="dk-err"></div>
    <button class="btn-big" type="button" data-d="save">Artikel anlegen</button>
    <div class="setup-back"><button class="link-btn" data-n="close" type="button">Abbrechen</button></div></div>`;
  ov.classList.remove('hidden');
  $('dk-barcode').value = barcode || ''; $('dk-einheit').value = 'Stk.'; $('dk-kat').value = 'Verbrauchsmaterial';
  $('dk-lagerort').value = lagerorte().includes(DEFAULT_ORTE[0]) ? DEFAULT_ORTE[0] : (lagerorte()[0] || '');
  if (barcode) touched.add('barcode');
  const apply = () => {
    const p = parseArticleSpeech($('dk-text').value, { orte: lagerorte(), kats: kategorien() });
    $('dk-status').textContent = p.lagerortRaw && !touched.has('lagerort') ? `Lagerort „${p.lagerortRaw}“ gibt es nicht – bitte unten auswählen.` : '';
    F.forEach(([k]) => { if (touched.has(k) || p[k] === undefined || p[k] === '') return;
      const el = $('dk-' + k); if (k === 'einheit' && !EINHEITEN.includes(p[k])) return;
      if (k === 'kat' && ![...el.options].some(o => o.value === p[k])) el.innerHTML = katOptions(p[k]);   // gesprochene neue Kategorie anbieten
      if (k === 'lagerort' && !lagerorte().includes(p[k])) return; el.value = typeof p[k] === 'number' ? String(p[k]).replace('.', ',') : p[k]; el.classList.add('dk-filled'); });
  };
  let stop = null;
  const setMic = (on) => { const b = $('dk-mic'); if (!b) return; b.classList.toggle('on', on); $('dk-mic-l').textContent = on ? 'Zuhören … (antippen zum Beenden)' : 'Sprechen'; };
  const close = () => { if (stop) stop(); ov.classList.add('hidden'); ov.onclick = null; ov.oninput = null; ov.onchange = null; };
  ov.oninput = (e) => { if (e.target.id === 'dk-text') apply(); else if (e.target.dataset.k) { touched.add(e.target.dataset.k); e.target.classList.remove('dk-filled'); } };
  ov.onchange = async (e) => {
    if (e.target.dataset.k) touched.add(e.target.dataset.k);
    if (e.target.id === 'dk-kat' && e.target.value === '__neu__') {
      const sel = e.target; sel.value = 'Verbrauchsmaterial';
      const v = await addKategorie();
      sel.innerHTML = katOptions(v || ''); sel.value = v || (kategorien().includes('Verbrauchsmaterial') ? 'Verbrauchsmaterial' : sel.options[0].value);
    }
  };
  ov.onclick = async (e) => {
    if (e.target.closest('[data-n="close"]')) { close(); return; }
    if (e.target.closest('[data-d="mic"]')) {
      if (stop) { stop(); return; }
      const base = $('dk-text').value.trim();
      stop = startDictation((fin, interim) => { $('dk-text').value = [base, fin, interim].filter(Boolean).join(' '); apply(); },
        (st, why) => {
          if (st === 'start') { setMic(true); $('dk-status').textContent = ''; }
          if (st === 'error') $('dk-status').textContent = dictErr(why);
          if (st === 'end' || st === 'error') { stop = null; setMic(false); }
        });
      return;
    }
    if (e.target.closest('[data-d="save"]')) {
      const v = (k) => $('dk-' + k).value.trim();
      if (!v('name')) { $('dk-err').textContent = 'Bitte eine Bezeichnung angeben.'; $('dk-name').focus(); return; }
      if (stop) stop();
      const id = S.store.newArticleId();
      const d = { sku: v('sku'), barcode: v('barcode').replace(/\s/g, ''), name: v('name'), kat: v('kat') || 'Verbrauchsmaterial', einheit: v('einheit') || 'Stk.',
        gebinde: v('gebinde'), lagerort: v('lagerort') || DEFAULT_ORTE[0], minBestand: num(v('minBestand')), preis: num(v('preis')), notes: '',
        suppliers: v('lieferant') ? [{ name: v('lieferant'), bestellNr: v('sku'), gebinde: v('gebinde'), preis: num(v('preis')) }] : [] };
      // neue Kategorie / neuer Lagerort gleich in die Auswahl übernehmen
      const cfg = {};
      if (!kategorien().includes(d.kat)) cfg.kategorien = [...new Set([...(S.lagerCfg.kategorien || []), d.kat])];
      if (Object.keys(cfg).length) { S.lagerCfg = { ...S.lagerCfg, ...cfg }; S.store.saveLagerCfg(cfg).catch(() => {}); }
      close();
      try {
        S.store.saveArticle(id, d, S.me, true).catch(err => { if (err && err.code === 'permission-denied') adminRejected(); });
        S.articles.push({ ...d, id, bestand: 0 });
        openArticle(id);
        showToast('Artikel angelegt – Bestand über „+ Zulauf“ einbuchen');
      } catch (err) { showToast('Artikel konnte nicht angelegt werden'); }
    }
  };
  setTimeout(() => { const b = $('dk-mic'); (b || $('dk-text')).focus(); }, 40);
}
/* 🎤 an einzelnen Feldern (Stammdaten): Gesprochenes wird angehängt */
let fieldDictStop = null;
function dictateIntoField(btn) {
  if (fieldDictStop) { fieldDictStop(); return; }
  const el = $('view-article').querySelector(`[data-af="${btn.dataset.target}"]`); if (!el || el.disabled) return;
  const base = el.value.trim();
  fieldDictStop = startDictation((fin, interim) => {
    el.value = [base, fin, interim].filter(Boolean).join(btn.dataset.target === 'notes' ? ' ' : ' ');
    onArticleInput(el, 'input');
  }, (st, why) => {
    if (st === 'start') btn.classList.add('on');
    if (st === 'error') showToast(dictErr(why));
    if (st === 'end' || st === 'error') { fieldDictStop = null; btn.classList.remove('on'); }
  });
}

function renderArticle() {
  const x = S.artEdit;
  if (!x) { S.view = 'stock'; render(); return; }
  const live = S.articles.find(y => y.id === x.id) || x;
  const admin = amAdmin(), dis = admin ? '' : 'disabled';
  const optList = (list, cur, addLabel) => [...new Set([...list, cur].filter(Boolean))].sort(deSort)
    .map(v => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(v)}</option>`).join('') + (admin ? `<option value="__neu__">${addLabel}</option>` : '');
  $('view-article').innerHTML = `
    <div class="proto-banner no-print">
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <button class="btn-sec" data-act="back-stock">← Alle Artikel</button>
        <span class="o-saved" id="a-saved"></span>
        <button class="btn-sec" data-act="label-one" type="button">🏷 QR-Etikett</button>
      </div>
      <div class="actions">${admin ? '<button class="btn-sec btn-danger" data-act="delete-article">🗑️ Löschen</button>' : ''}</div>
    </div>

    <div class="art-cards" id="a-cards"></div>

    <div class="box no-print">
      <div class="sec-title"><div class="title-left"><span>Buchen</span></div></div>
      <div class="book-row">
        <input id="bk-qty" class="o-field-in" inputmode="decimal" placeholder="Menge (${esc(x.einheit)})" autocomplete="off">
        <input id="bk-note" class="o-field-in" placeholder="Grund / Auftrag-Nr. …" autocomplete="off">
        <button class="btn-sec btn-in" data-act="book-in" type="button">+ Zulauf</button>
        <button class="btn-sec btn-danger" data-act="book-out" type="button">− Entnahme</button>
        ${admin ? '<button class="btn-sec" data-act="book-fix" type="button" title="Bestand nach Inventur festlegen">Inventur</button>' : ''}
      </div>
      <p class="proto-meta" style="margin:8px 0 0">Gebucht wird als <b>${esc(S.me || '?')}</b>. Buchen braucht Internet.${live.bestandVon ? ' Letzte Buchung von ' + esc(live.bestandVon) + '.' : ''}</p>
    </div>

    <div class="box">
      <div class="sec-title"><div class="title-left"><span>Stammdaten</span></div></div>
      ${admin ? '' : '<p class="o-locked no-print">Stammdaten ändern nur die Admins (SE, KÖ).</p>'}
      <div class="art-grid">
        <div class="o-field"><label>Art.-Nr.</label><input data-af="sku" value="${esc(x.sku)}" ${dis} placeholder="z. B. HLP-46"></div>
        <div class="o-field"><label>Barcode / EAN</label><div class="bc-wrap"><input data-af="barcode" id="art-barcode" value="${esc(x.barcode || '')}" ${dis} placeholder="scannen oder eintippen" inputmode="numeric">
          ${admin ? '<button class="scan-btn sm no-print" data-act="scan-art-barcode" type="button" title="Barcode scannen">📷</button>' : ''}</div></div>
        <div class="o-field art-wide"><label>Bezeichnung</label><div class="bc-wrap"><input data-af="name" value="${esc(x.name)}" ${dis}>${admin && SpeechRec ? '<button class="scan-btn sm mic-btn no-print" data-act="dictate-field" data-target="name" type="button" title="Diktieren">🎤</button>' : ''}</div></div>
        <div class="o-field"><label>Kategorie</label><select data-af="kat" ${dis}>${optList(kategorien(), x.kat, '+ Neue Kategorie …')}</select></div>
        <div class="o-field"><label>Lagerort</label><select data-af="lagerort" ${dis}>${optList(lagerorte(), x.lagerort, '+ Neuer Lagerort …')}</select></div>
        <div class="o-field"><label>Einheit</label><select data-af="einheit" ${dis}>${[...new Set([...EINHEITEN, x.einheit])].map(v => `<option ${v === x.einheit ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div>
        <div class="o-field"><label>Gebinde / Verpackung</label><input data-af="gebinde" value="${esc(x.gebinde)}" ${dis} placeholder="z. B. 20-L-Kanister"></div>
        <div class="o-field"><label>Mindestbestand</label><input data-af="minBestand" inputmode="decimal" value="${esc(String(x.minBestand).replace('.', ','))}" ${dis}></div>
        <div class="o-field"><label>Einzelpreis (€)</label><input data-af="preis" inputmode="decimal" value="${esc(String(x.preis).replace('.', ','))}" ${dis}></div>
      </div>
    </div>

    <div class="box">
      <div class="sec-title"><div class="title-left"><span>Lieferanten &amp; Bezugsquellen</span></div>
        ${admin ? '<button class="btn-sec no-print" data-act="add-supplier" type="button">+ Lieferant</button>' : ''}</div>
      ${x.suppliers.length ? `<table class="service-table sup-table">
        <thead><tr><th>Lieferant</th><th>Bestell-Nr.</th><th>Gebinde</th><th>Preis (€)</th>${admin ? '<th class="no-print"></th>' : ''}</tr></thead>
        <tbody>${x.suppliers.map((s, i) => `<tr>
          <td data-l="Lieferant"><input data-sf="name" data-idx="${i}" value="${esc(s.name)}" ${dis}></td>
          <td data-l="Bestell-Nr."><input data-sf="bestellNr" data-idx="${i}" value="${esc(s.bestellNr)}" ${dis}></td>
          <td data-l="Gebinde"><input data-sf="gebinde" data-idx="${i}" value="${esc(s.gebinde)}" ${dis}></td>
          <td data-l="Preis"><input data-sf="preis" data-idx="${i}" inputmode="decimal" value="${esc(String(s.preis).replace('.', ','))}" ${dis}></td>
          ${admin ? `<td class="no-print"><button class="btn-del-row" data-act="del-supplier" data-idx="${i}" title="Entfernen">✕</button></td>` : ''}
        </tr>`).join('')}</tbody></table>` : '<p class="proto-meta">Keine Lieferanten hinterlegt.</p>'}
    </div>

    <div class="box">
      <div class="sec-title"><div class="title-left"><span>Bemerkungen / Hinweise</span></div>${admin && SpeechRec ? '<button class="scan-btn sm mic-btn no-print" data-act="dictate-field" data-target="notes" type="button" title="Diktieren">🎤</button>' : ''}</div>
      <textarea class="o-ta o-notes" data-af="notes" rows="3" ${dis} placeholder="Spezifikation, Freigaben, Ersatz-Teilenummern …">${esc(x.notes)}</textarea>
      <div class="art-imgs" id="art-imgs"></div>
      ${admin ? `<div class="art-img-btns no-print">
        <label class="btn-sec art-img-btn">📷 Foto aufnehmen<input type="file" accept="image/*" capture="environment" class="art-img-in" hidden></label>
        <label class="btn-sec art-img-btn">🖼 Bild auswählen<input type="file" accept="image/*" multiple class="art-img-in" hidden></label>
        <span class="proto-meta" id="art-img-up"></span></div>` : ''}
    </div>

    <div class="box">
      <div class="sec-title"><div class="title-left"><span>Preisentwicklung</span></div></div>
      <div id="a-prices"></div>
    </div>

    <div class="box">
      <div class="sec-title"><div class="title-left"><span>Historie</span></div></div>
      <div id="a-history"></div>
    </div>`;
  renderArtCards();
  renderArtImages();
  renderPriceHist();
  renderHistory();
  renderChrome();
  $('view-article').querySelectorAll('.o-ta').forEach(autoSize);
}
/* Bestand, Ampel und Werte – wird bei jeder Buchung aktualisiert, ohne Eingaben zu stören */
function renderArtCards() {
  const box = $('a-cards'), x = S.artEdit; if (!box || !x) return;
  const live = S.articles.find(y => y.id === x.id) || x, st = artStatus({ bestand: live.bestand, minBestand: x.minBestand });
  box.innerHTML = `
      <div class="art-card st-${st}"><label>Bestand</label><b>${esc(fmtNum(live.bestand))}</b><span>${esc(x.einheit)}</span>${artBadge({ bestand: live.bestand, minBestand: x.minBestand })}</div>
      <div class="art-card"><label>Mindestbestand</label><b>${esc(fmtNum(x.minBestand))}</b><span>${esc(x.einheit)}</span></div>
      <div class="art-card"><label>Einzelpreis</label><b>${esc(fmtEuro(x.preis))}</b><span>je ${esc(x.einheit)}</span></div>
      <div class="art-card"><label>Gesamtwert</label><b>${esc(fmtEuro(num(live.bestand) * num(x.preis)))}</b><span>&nbsp;</span></div>`;
}
/* Preis-Historie: jede Änderung des Einzelpreises (alt → neu, wann, wer) */
function renderPriceHist() {
  const box = $('a-prices'), x = S.artEdit; if (!box || !x) return;
  const live = S.articles.find(y => y.id === x.id) || {}, h = Array.isArray(live.preisHistorie) ? live.preisHistorie : [];
  const cur = num(live.preis), unit = esc(x.einheit || 'Stk.');
  if (!h.length) { box.innerHTML = `<p class="proto-meta">Aktueller Preis ${esc(fmtEuro(cur))} je ${unit}. Noch keine Preisänderung erfasst – ab jetzt wird jede Änderung hier festgehalten.</p>`; return; }
  const pct = (e) => e.alt ? ((e.preis - e.alt) / e.alt * 100) : null;
  const first = h.find(e => e.alt) || h[0], start = first.alt || first.preis, total = start ? (cur - start) / start * 100 : null;
  // kleiner Verlauf als Linie (Startpreis + jede Änderung)
  const pts = [...(h[0].alt ? [{ ts: h[0].ts - 1, p: h[0].alt }] : []), ...h.map(e => ({ ts: e.ts, p: e.preis }))].filter(q => q.p > 0);
  let chart = '';
  if (pts.length >= 2) {
    const W = 600, H = 120, P = 8, min = Math.min(...pts.map(q => q.p)), max = Math.max(...pts.map(q => q.p)), rng = max - min || 1;
    const X = (i) => P + i * (W - 2 * P) / (pts.length - 1), Y = (p) => H - P - (p - min) / rng * (H - 2 * P);
    const line = pts.map((q, i) => (i ? 'H' + X(i).toFixed(1) + 'V' : 'M' + X(i).toFixed(1) + ',') + Y(q.p).toFixed(1)).join('');
    // Punkte als runde Linienenden – bleiben rund, auch wenn die Grafik in die Breite gezogen wird
    chart = `<div class="ph-wrap"><svg class="ph-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Preisverlauf"><path d="${line}" fill="none" stroke="var(--orange)" stroke-width="2.5" vector-effect="non-scaling-stroke"/>
      ${pts.map((q, i) => `<path d="M${X(i).toFixed(1)},${Y(q.p).toFixed(1)}h0" stroke="var(--orange)" stroke-width="9" stroke-linecap="round" vector-effect="non-scaling-stroke"><title>${esc(fmtEuro(q.p))}</title></path>`).join('')}</svg>
      <span class="ph-max">${esc(fmtEuro(max))}</span><span class="ph-min">${esc(fmtEuro(min))}</span></div>`;
  }
  const sign = (v, f) => (v > 0 ? '+' : v < 0 ? '−' : '±') + f(Math.abs(v));
  box.innerHTML = `<div class="ph-sum"><span>Aktuell <b>${esc(fmtEuro(cur))}</b> je ${unit}</span>
      ${total !== null && h.some(e => e.alt) ? `<span class="ph-tot ${total > 0 ? 'up' : total < 0 ? 'down' : ''}">seit ${esc(new Date(first.ts).toLocaleDateString('de-DE'))}: ${esc(sign(total, v => v.toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' %'))}</span>` : ''}
      <span class="proto-meta">${h.length} Änderung${h.length === 1 ? '' : 'en'}</span></div>
    ${chart}
    <table class="service-table ph-table"><thead><tr><th>Datum</th><th>Alter Preis</th><th>Neuer Preis</th><th>Änderung</th><th>Wer</th></tr></thead>
    <tbody>${h.slice().reverse().map(e => { const d = e.preis - (e.alt || 0), p = pct(e);
      return `<tr><td data-l="Datum">${esc(new Date(e.ts).toLocaleDateString('de-DE'))}</td>
        <td data-l="Alter Preis" class="mono">${e.alt ? esc(fmtEuro(e.alt)) : '—'}</td>
        <td data-l="Neuer Preis" class="mono"><b>${esc(fmtEuro(e.preis))}</b></td>
        <td data-l="Änderung" class="mono ${!e.alt ? '' : d > 0 ? 'ph-up' : d < 0 ? 'ph-down' : ''}">${e.alt ? esc(sign(d, fmtEuro)) + (p !== null ? ` (${esc(sign(p, v => v.toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' %'))})` : '') : 'erstmals festgelegt'}</td>
        <td data-l="Wer">${esc(e.von || '')}</td></tr>`; }).join('')}</tbody></table>`;
}
/* Fotos im Bereich „Bemerkungen / Hinweise“ (z. B. Typenschild) */
function renderArtImages() {
  const box = $('art-imgs'); if (!box) return;
  const l = S.artImages || [];
  box.innerHTML = l.map(b => `<button type="button" class="art-img" data-act="art-img-view" data-id="${esc(b.id)}" title="${esc(b.name || 'Foto')} – vergrößern">
      <img src="${esc(b.thumb || b.data)}" alt="${esc(b.name || 'Foto')}" loading="lazy">${b._pending ? '<span class="art-img-p">…</span>' : ''}</button>`).join('');
  box.classList.toggle('hidden', !l.length);
}
async function uploadArtImages(files) {
  const aid = S.openArticleId; if (!aid || !amAdmin()) return;
  const up = (t) => { const el = $('art-img-up'); if (el) el.textContent = t; };
  let n = 0;
  for (const file of files) {
    try {
      if (!file.type.startsWith('image/')) throw new Error(`„${file.name}“ ist kein Bild`);
      up('Foto wird gespeichert …');
      const im = await loadImg(file);
      // Typenschild soll lesbar bleiben: möglichst groß, aber unter der Dokumentgrenze (~1 MB)
      let data = '';
      for (const [max, q] of [[2200, 0.85], [1800, 0.82], [1500, 0.78], [1200, 0.72], [1000, 0.65]]) { data = scaleImg(im, max, q); if (data.length < 950000) break; }
      if (data.length >= 950000) throw new Error('Foto ist zu groß');
      await S.store.addArtImage(aid, { data, thumb: scaleImg(im, 360, 0.7), name: (file.name || 'Foto').replace(/\.[^.]+$/, '').slice(0, 80) || 'Foto',
        von: S.me || '', uid: S.store.uid || '', ts: Date.now() });
      n++;
    } catch (e) { if (e && e.code === 'permission-denied') { adminRejected(); break; } showToast((e && e.message) || 'Foto konnte nicht gespeichert werden'); }
  }
  up(''); if (n) showToast(n === 1 ? 'Foto gespeichert' : n + ' Fotos gespeichert');
}
function viewArtImage(bid) {
  const b = (S.artImages || []).find(x => x.id === bid), aid = S.openArticleId; if (!b) return;
  const ov = $('setup'), x = S.artEdit || {};
  const fname = ((x.name || 'Artikel') + ' ' + (b.name || 'Foto')).replace(/[^\w\-äöüÄÖÜß ]+/g, '').trim().replace(/\s+/g, '_') + '.jpg';
  ov.innerHTML = `<div class="setup-card ak-lb"><img src="${esc(b.data)}" alt="${esc(b.name || 'Foto')}">
    <p class="proto-meta" style="text-align:center;margin:8px 0 0">${esc(b.von || '')}${b.ts ? ' · ' + esc(tdTs(b.ts)) : ''}</p>
    <div class="setup-back" style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><a class="link-btn" href="${esc(b.data)}" download="${esc(fname)}">Herunterladen</a>
      ${amAdmin() ? '<button class="link-btn" data-v="del" type="button" style="color:#b42318">Foto löschen</button>' : ''}
      <button class="link-btn" data-v="close" type="button">Schließen</button></div></div>`;
  ov.classList.remove('hidden');
  const close = () => { ov.classList.add('hidden'); ov.onclick = null; };
  ov.onclick = async (e) => {
    if (e.target === ov || e.target.closest('[data-v="close"]')) { close(); return; }
    if (e.target.closest('[data-v="del"]')) {
      close();
      if (!(await confirmModal('Dieses Foto wirklich löschen?', 'Löschen'))) return;
      try { await S.store.deleteArtImage(aid, bid); showToast('Foto gelöscht'); }
      catch (err) { if (err && err.code === 'permission-denied') adminRejected(); else showToast('Löschen fehlgeschlagen'); }
    }
  };
}
function renderHistory() {
  const box = $('a-history'); if (!box) return;
  const x = S.artEdit;
  if (!S.bookings.length) { box.innerHTML = '<p class="proto-meta">Noch keine Buchungen.</p>'; return; }
  box.innerHTML = `<table class="service-table hist-table">
    <thead><tr><th>Datum</th><th>Art</th><th>Menge</th><th>Bestand danach</th><th>Grund</th><th>Wer</th></tr></thead>
    <tbody>${S.bookings.map(b => {
      const d = new Date(b.ts || 0), m = num(b.menge);
      const sign = b.typ === 'Zulauf' ? '+' : b.typ === 'Entnahme' ? '−' : (m >= 0 ? '+' : '−');
      return `<tr class="h-${esc(b.typ)}">
        <td data-l="Datum">${esc(d.toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }))}</td>
        <td data-l="Art">${esc(b.typ)}</td>
        <td data-l="Menge" class="mono">${sign}${esc(fmtNum(Math.abs(m)))} ${esc(x ? x.einheit : '')}</td>
        <td data-l="Bestand" class="mono">${esc(fmtNum(b.bestandNachher))}</td>
        <td data-l="Grund">${esc(b.grund || '')}</td>
        <td data-l="Wer">${esc(b.von || '')}</td></tr>`;
    }).join('')}</tbody></table>`;
}

async function onArticleInput(t, type) {
  const x = S.artEdit;
  if (!amAdmin()) return;
  if (t.dataset.af) {
    const f = t.dataset.af;
    if ((f === 'kat' || f === 'lagerort') && t.value === '__neu__') {
      if (type !== 'change') return;
      const label = f === 'kat' ? 'Name der neuen Kategorie:' : 'Name des neuen Lagerorts:';
      const v = ((await promptModal(label, 'Hinzufügen')) || '').trim();
      if (!v) { t.value = x[f]; return; }
      const key = f === 'kat' ? 'kategorien' : 'lagerorte';
      const list = [...new Set([...(S.lagerCfg[key] || []), v])];
      S.lagerCfg = { ...S.lagerCfg, [key]: list };
      S.store.saveLagerCfg({ [key]: list }).catch(() => {});
      x[f] = v; renderArticle(); queueArtSave(); return;
    }
    x[f] = (f === 'minBestand' || f === 'preis') ? t.value : t.value;
    if (t.tagName === 'TEXTAREA') autoSize(t);
    if (f === 'name') $('main-title').textContent = t.value || 'Artikel';
    if (f === 'minBestand' || f === 'preis' || f === 'einheit') renderArtCards();
    queueArtSave();
  } else if (t.dataset.sf) {
    const s = x.suppliers[+t.dataset.idx]; if (!s) return;
    s[t.dataset.sf] = t.value; queueArtSave();
  }
}
let artSaveTimer = null;
function queueArtSave() {
  S.artDirty = true;
  const el = $('a-saved'); if (el) el.textContent = 'wird gespeichert …';
  clearTimeout(artSaveTimer); artSaveTimer = setTimeout(saveArtNow, 600);
}
function saveArtNow() {
  clearTimeout(artSaveTimer); artSaveTimer = null;
  const x = S.artEdit;
  if (!x || !S.artDirty || !amAdmin()) return;
  S.artDirty = false;
  const d = {};
  ART_FIELDS.forEach(f => { d[f] = x[f]; });
  d.minBestand = num(d.minBestand); d.preis = num(d.preis);
  d.suppliers = x.suppliers.map(s => ({ name: String(s.name || '').trim(), bestellNr: String(s.bestellNr || '').trim(), gebinde: String(s.gebinde || '').trim(), preis: num(s.preis) }));
  ['sku', 'barcode', 'name', 'gebinde', 'notes'].forEach(f => { d[f] = String(d[f] || '').trim(); });
  const local = S.articles.find(y => y.id === x.id);
  // Preis-Historie: Änderungen derselben Person innerhalb von 3 Minuten werden zu EINEM Eintrag zusammengefasst
  // (beim Tippen entstehen sonst „9“, „95“ … als eigene Einträge)
  if (local && d.preis !== num(local.preis)) {
    const hist = Array.isArray(local.preisHistorie) ? local.preisHistorie.slice() : [], last = hist[hist.length - 1], now = Date.now();
    if (last && last.von === (S.me || '') && now - (last.ts || 0) < 180000) {
      hist.pop();
      if (num(last.alt) !== d.preis) hist.push({ ...last, preis: d.preis, ts: now });   // zurück auf den alten Preis → Eintrag entfällt
    } else hist.push({ alt: num(local.preis), preis: d.preis, ts: now, von: S.me || '' });
    d.preisHistorie = hist.slice(-200);
  }
  if (local) Object.assign(local, d);
  S.store.saveArticle(x.id, d, S.me, false)
    .then(() => { const el = $('a-saved'); if (el && !S.artDirty) el.textContent = 'gespeichert ' + new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); })
    .catch((err) => { if (err && err.code === 'permission-denied') adminRejected(); else { S.artDirty = true; setTimeout(saveArtNow, 3000); } });
}
function flushArtSave() { if (artSaveTimer) saveArtNow(); }

async function doBooking(typ, quick) {
  const x = quick ? S.articles.find(y => y.id === S.expandedArt) : S.artEdit; if (!x) return;
  const qEl = $(quick ? 'qd-qty' : 'bk-qty'), nEl = $(quick ? 'qd-note' : 'bk-note');
  const qty = num(qEl.value);
  if (!(qty > 0)) { showToast('Bitte eine Menge größer 0 eingeben'); qEl.focus(); return; }
  const grund = nEl.value.trim();
  try {
    const neu = await S.store.book(x.id, { typ, menge: qty, grund }, S.me);
    if ($(qEl.id)) $(qEl.id).value = ''; if ($(nEl.id)) $(nEl.id).value = '';
    showToast(`${typ === 'Zulauf' ? 'Zulauf' : 'Entnahme'} gebucht – Bestand ${fmtNum(neu)} ${x.einheit}`);
  } catch (e) {
    if (e && e.code === 'zu-wenig') showToast(`Nur ${fmtNum(e.bestand)} ${x.einheit} am Lager – Entnahme nicht gebucht`);
    else if (e && e.code === 'permission-denied') showToast('Buchung abgelehnt – bitte erneut versuchen');
    else showToast((e && e.message) || 'Buchen fehlgeschlagen');
  }
}
async function doInventur() {
  const x = S.artEdit; if (!x || !amAdmin()) return;
  const live = S.articles.find(y => y.id === x.id) || x;
  const v = await promptModal(`Gezählter Bestand für „${x.name}“ (${x.einheit}). Aktuell: ${fmtNum(live.bestand)}`, 'Bestand festlegen', { value: String(fmtNum(live.bestand)), inputmode: 'decimal' });
  if (v === null) return;
  const n = num(v);
  if (!(n >= 0) || String(v).trim() === '') { showToast('Bitte einen Bestand ab 0 eingeben'); return; }
  try {
    await S.store.book(x.id, { typ: 'Korrektur', menge: n, grund: 'Inventur / Bestandskorrektur' }, S.me);
    showToast('Bestand auf ' + fmtNum(n) + ' ' + x.einheit + ' gesetzt');
  } catch (e) { if (e && e.code === 'permission-denied') adminRejected(); else showToast((e && e.message) || 'Korrektur fehlgeschlagen'); }
}
async function deleteArticle() {
  const x = S.artEdit; if (!x || !amAdmin()) return;
  if (!(await confirmModal(`Artikel „${x.name}“ samt aller Buchungen endgültig löschen?`, 'Löschen'))) return;
  try {
    clearTimeout(artSaveTimer); S.artDirty = false;
    await S.store.deleteArticle(x.id);
    closeArticleSubs(); S.openArticleId = null; S.artEdit = null; S.view = 'stock'; render(); showToast('Artikel gelöscht');
  } catch (e) { if (e && e.code === 'permission-denied') adminRejected(); else showToast((e && e.message) || 'Löschen fehlgeschlagen'); }
}

/* ---------- Bestellvorschläge ---------- */
function renderReorder() {
  const low = S.articles.filter(x => artStatus(x) !== 'ok').sort((x, y) => deSort(x.name || '', y.name || ''));
  if (!S.articles.length) { $('view-reorder').innerHTML = '<div class="empty-note">Noch keine Artikel im Lager.</div>'; return; }
  if (!low.length) { $('view-reorder').innerHTML = '<div class="empty-note">✓ Alle Bestände liegen über dem Mindestbestand – nichts nachzubestellen.</div>'; return; }
  $('view-reorder').innerHTML = `
    <p class="proto-meta no-print" style="margin:0 0 10px">Alle Artikel am oder unter dem Mindestbestand. Empfohlen: auf das Doppelte des Mindestbestands auffüllen.
      Stand ${esc(new Date().toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }))}.</p>
    <table class="fleet-table reorder-table">
      <thead><tr><th>Art.-Nr.</th><th>Artikel</th><th>Lagerort</th><th>Bestand</th><th>Mindest</th><th>Empfohlen</th><th>Lieferant</th></tr></thead>
      <tbody>${low.map(x => { const s = (x.suppliers || [])[0] || {}; return `
        <tr class="fleet-row art-row" data-aid="${esc(x.id)}">
          <td data-l="Art.-Nr." class="mono">${esc(x.sku || '—')}</td>
          <td data-l="Artikel"><b>${esc(x.name)}</b> ${artBadge(x)}</td>
          <td data-l="Lagerort">${esc(x.lagerort || '—')}</td>
          <td data-l="Bestand" class="mono">${esc(fmtNum(x.bestand))} ${esc(x.einheit)}</td>
          <td data-l="Mindest" class="mono">${esc(fmtNum(x.minBestand))} ${esc(x.einheit)}</td>
          <td data-l="Empfohlen" class="mono"><b>+${esc(fmtNum(recQty(x)))} ${esc(x.einheit)}</b></td>
          <td data-l="Lieferant">${esc([s.name, s.bestellNr].filter(Boolean).join(' · ') || '—')}</td>
        </tr>`; }).join('')}</tbody>
    </table>`;
}

/* =====================================================================
   Werkstattaufträge
   ===================================================================== */
const ORDER_FIELDS = ['nr', 'created', 'status', 'vehId', 'fahrzeug', 'code', 'werk', 'kz', 'km', 'ow', 'uw', 'datum',
  'rows', 'notes', 'crew', 'erstelltVon', 'source', 'lager', 'svc', 'doneAt', 'closedAt'];
/* Ablauf: Offen (rot) → Abgeschlossen 1/2 (Bearbeiter, z. B. PE, orange) → Abgeschlossen 2/2 (nur SE/KÖ, grün).
   Erst die 2. Stufe legt Servicelisten ins Archiv und fragt nach einem Folgeauftrag.
   Früheres „In Arbeit“ gilt als „Offen“. */
const ORDER_STATUS = { offen: 'Offen', erledigt: 'Abgeschlossen 1/2', fertig: 'Abgeschlossen 2/2' };
const orderSt = (s) => ORDER_STATUS[s] ? s : 'offen';
const emptyOrderRow = () => ({ id: newId(), text: '', mat: '', h: '', done: false });
const num = (v) => { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return isNaN(n) ? 0 : n; };
const fmtHours = (n) => n.toFixed(1).replace('.', ',') + ' h';
const orderHours = (o) => (o.rows || []).reduce((a, r) => a + num(r.h), 0);
function pickOrder(o) { const d = {}; ORDER_FIELDS.forEach(f => { if (o[f] !== undefined) d[f] = o[f]; }); return d; }
function normalizeOrder(o) {
  const d = pickOrder(o);
  d.id = o.id;
  d.status = ORDER_STATUS[d.status] ? d.status : 'offen';
  d.rows = Array.isArray(d.rows) && d.rows.length ? d.rows.map(r => ({ ...emptyOrderRow(), ...r })) : [emptyOrderRow()];
  d.crew = Array.isArray(d.crew) ? d.crew : [];
  d.lager = Array.isArray(d.lager) ? d.lager : [];
  d.svc = Array.isArray(d.svc) ? d.svc : [];     // Servicelisten zum Auftrag: { cat, draft, von, ts, protoId }
  ['fahrzeug', 'code', 'werk', 'kz', 'km', 'ow', 'uw', 'datum', 'notes'].forEach(f => { d[f] = d[f] || ''; });
  return d;
}
const statusBadge = (st) => { st = orderSt(st); return `<span class="badge st-${esc(st)}">${esc(ORDER_STATUS[st])}</span>`; };

function renderOrders() {
  if (S.ordersError) {
    $('orders-list').innerHTML = `<div class="empty-note">${S.ordersError === 'rules'
      ? '<b>Aufträge noch nicht freigeschaltet.</b><br>Die Firebase-Regeln werden beim nächsten Update eingespielt.'
      : 'Die Aufträge konnten nicht geladen werden. Bitte später erneut versuchen.'}</div>`;
    return;
  }
  const q = $('orders-search').value.trim().toLowerCase(), st = S.ordersFilter;
  const list = S.orders
    .filter(o => !st || (st === 'open' ? o.status !== 'fertig' : orderSt(o.status) === st))
    .filter(o => !q || [o.nr, o.fahrzeug, o.code, o.kz, o.werk, o.notes, ...(o.crew || []).map(monteurLabel),
      ...(o.rows || []).flatMap(r => [r.text, r.mat])].join(' ').toLowerCase().includes(q))
    .sort((a, b) => (b.created || 0) - (a.created || 0));
  if (!list.length) {
    $('orders-list').innerHTML = `<div class="empty-note">${S.orders.length
      ? 'Keine Aufträge zu dieser Auswahl.' : 'Noch keine Werkstattaufträge.<br>Über „+ Neuer Auftrag“ den ersten anlegen.'}</div>`;
    return;
  }
  $('orders-list').innerHTML = list.map(o => {
    const done = (o.rows || []).filter(r => r.text && r.done).length, all = (o.rows || []).filter(r => r.text).length;
    const pos = (o.rows || []).filter(r => String(r.text || '').trim());
    return `
    <button class="order-card order-row st-${esc(orderSt(o.status))}" data-oid="${esc(o.id)}" type="button">
      <span class="oc-head">
        <span class="oc-id${o.code ? ' mono' : ''}">${esc(o.code || o.fahrzeug || '—')}</span>
        <span class="oc-badges">${statusBadge(o.status)}${o._pending ? '<span class="badge pend" title="Wird übertragen">⟳</span>' : ''}</span>
      </span>
      <span class="oc-sub"><span class="mono">${esc(o.nr)}</span><span>${esc(fmtDay(o.datum) || '')}</span>${all ? `<span class="oc-prog${done === all ? ' all' : ''}">${done}/${all} erledigt</span>` : ''}</span>
      ${pos.length ? `<span class="oc-pos">${pos.slice(0, 2).map((r, i) => `<span class="${r.done ? 'is-done' : ''}"><b>${String(i + 1).padStart(2, '0')}</b> ${esc(r.text)}</span>`).join('')}
        ${pos.length > 2 ? `<small>… und ${pos.length - 2} weitere</small>` : ''}</span>` : '<span class="oc-pos"><small>Noch keine Position eingetragen</small></span>'}
    </button>`;
  }).join('');
}

function openOrder(id) {
  flushSvcSync();
  const o = S.orders.find(x => x.id === id);
  if (!o) return;
  flushOrderSave();
  S.openOrderId = id; S.orderEdit = normalizeOrder(o); S.orderDirty = false;
  S.view = 'order'; render(); window.scrollTo(0, 0);
}

function orderRowHtml(r, i) {
  return `<tr data-rid="${esc(r.id)}" class="${r.done ? 'is-done' : ''}">
    <td class="pos"><span class="o-drag no-print" title="Ziehen zum Verschieben" aria-label="Position verschieben">⠿</span><span class="o-pos-n">${String(i + 1).padStart(2, '0')}</span></td>
    <td><div class="o-txt"><textarea class="o-ta" data-f="text" rows="1" placeholder="z. B. Hydrauliköl gewechselt, Filter erneuert">${esc(r.text)}</textarea>
      ${SpeechRec ? `<button class="scan-btn sm mic-btn no-print${orderDictRid === r.id ? ' on' : ''}" data-act="order-dict" type="button" title="Arbeit diktieren" aria-label="Arbeit diktieren">🎤</button>` : ''}</div></td>
    <td><div class="o-mat"><textarea class="o-ta" data-f="mat" rows="1" placeholder="Teile-Nr. / Menge">${esc(r.mat)}</textarea>
      <button class="o-mat-lager no-print" data-act="order-stock-row" type="button" title="Material aus dem Lager entnehmen und hier eintragen">+ Lager</button></div></td>
    <td><input class="o-h" data-f="h" inputmode="decimal" placeholder="0,0" value="${esc(r.h)}"></td>
    <td class="center"><input type="checkbox" class="chk-status" data-f="done" ${r.done ? 'checked' : ''} aria-label="erledigt"></td>
    <td class="center no-print"><button class="btn-del-row" data-act="order-del-row" title="Position löschen">✕</button></td>
  </tr>`;
}

/* Abgeschlossene Aufträge dürfen nur Admins (SE, KÖ mit PIN) ändern */
const orderLocked = (o) => !!o && o.status === 'fertig' && !amAdmin();

function renderOrder() {
  const o = S.orderEdit;
  if (!o) { S.view = 'orders'; render(); return; }
  const admin = amAdmin();
  const locked = orderLocked(o);
  const ov = orderVehicle(o) || {};
  const vehLine = [ov.hersteller, ov.gruppe].filter(Boolean).join(' · ');
  const vInfo = (l, val, cp, cls = '') => `<div class="o-vi ${cls}"><label>${l}</label><span class="cp-cell"><b class="mono">${esc(val || '—')}</b>${cp ? copyBtn(val, l) : ''}</span></div>`;
  const created = o.created ? new Date(o.created).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : '';
  const src = o.source ? S.protocols.find(p => p.id === o.source) : null;
  $('view-order').innerHTML = `
    <div class="proto-banner no-print">
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <button class="btn-sec" data-act="back-orders">← Alle Aufträge</button>
        <span class="o-saved" id="o-saved"></span>
      </div>
      <div class="actions">
        <select id="o-status" class="o-status" data-f="status" aria-label="Status" ${locked ? 'disabled' : ''}>
          ${Object.entries(ORDER_STATUS).map(([k, v]) => `<option value="${k}" ${o.status === k ? 'selected' : ''} ${k === 'fertig' && !admin && o.status !== 'fertig' ? 'disabled' : ''}>${v}${k === 'fertig' && !admin ? ' (SE/KÖ)' : ''}</option>`).join('')}
        </select>
        ${admin ? '<button class="btn-sec btn-danger" data-act="delete-order">🗑️ Löschen</button>' : ''}
      </div>
    </div>

    <div class="box">
      <div class="sec-title"><div class="title-left"><span>Fahrzeug &amp; Daten</span></div></div>
      ${locked ? '<p class="o-locked no-print">🔒 Abgeschlossen – ändern können nur die Admins (SE, KÖ).</p>' : ''}
      <div class="o-grid">
        <div class="o-field o-veh">
          <label>Fahrzeug</label>
          <button type="button" class="o-veh-btn" data-act="order-vehicle" title="Fahrzeug ändern">
            <b>${esc([o.code, o.fahrzeug].filter(Boolean).join(' · ') || 'Fahrzeug wählen …')}</b>
            <small>${esc(vehLine)}</small>
          </button>
        </div>
        <div class="o-field"><label for="o-km">Km-Stand</label><input id="o-km" data-f="km" inputmode="numeric" value="${esc(o.km)}" placeholder="0"></div>
        <div class="o-field"><label for="o-ow">Std. OW</label><input id="o-ow" data-f="ow" inputmode="decimal" value="${esc(o.ow)}" placeholder="0"></div>
        <div class="o-field"><label for="o-uw">Std. UW</label><input id="o-uw" data-f="uw" inputmode="decimal" value="${esc(o.uw)}" placeholder="0"></div>
        <div class="o-field"><label for="o-datum">Datum</label><input id="o-datum" data-f="datum" type="date" value="${esc(o.datum)}"></div>
      </div>
      ${o.code || o.vehId || o.kz ? `<div class="o-vinfo">
        ${vInfo('Kennzeichen', ov.kz || o.kz)}${vInfo('FIN', ov.fin, true, 'o-vi-fin')}${vInfo('Werk-Nr.', ov.werk || o.werk, true)}${vInfo('Baujahr', ov.baujahr)}
      </div>` : ''}
    </div>

    <div class="box">
      <div class="sec-title"><div class="title-left"><span>Durchgeführte Arbeiten</span></div></div>
      <table class="service-table o-rows">
        <thead><tr>
          <th class="o-c-pos">Pos</th><th>Arbeit / Beschreibung</th><th class="o-c-mat">Material / Teile</th>
          <th class="o-c-h">Std.</th><th class="col-status"><span class="no-print">Erl.</span><span class="p-only">Erledigt</span></th><th class="col-act no-print"></th>
        </tr></thead>
        <tbody id="o-rows">${o.rows.map(orderRowHtml).join('')}</tbody>
      </table>
      <div class="box-actions" style="justify-content:space-between;align-items:center">
        <span class="o-add-btns no-print"><button class="btn-sec" data-act="order-add-row">+ Position</button>${SpeechRec ? '<button class="btn-sec" data-act="order-dict-new" type="button" title="Neue Position anlegen und gleich diktieren">🎤 Position diktieren</button>' : ''}</span>
        <span class="o-sum">Summe Arbeitsstunden <b id="o-sum">${fmtHours(orderHours(o))}</b></span>
      </div>
    </div>

    <div class="box">
      <div class="sec-title"><div class="title-left"><span>Material &amp; Ersatzteile</span></div>
        <div class="o-mat-btns no-print"><button class="btn-sec" data-act="order-stock-add" type="button">+ Aus Lager entnehmen</button>
        <button class="btn-sec" data-act="order-free-add" type="button">+ Teil ohne Lager</button></div></div>
      <div id="o-lager"></div>
    </div>

    <div class="box">
      <div class="sec-title"><div class="title-left"><span>Serviceliste</span></div>
        <button class="btn-sec no-print" data-act="order-add-service" type="button" id="o-svc-btn">📋 Serviceliste hinzufügen</button></div>
      <div id="o-svc"></div>
    </div>

    <div class="box">
      <div class="sec-title"><div class="title-left"><span>Anhänge</span></div>
        <button class="btn-sec no-print" data-act="order-attach" type="button">📎 Datei / Foto / Video anhängen</button></div>
      <div id="o-files"></div>
    </div>

    <div class="box">
      <div class="sec-title"><div class="title-left"><span>Bemerkungen / Mängel</span></div></div>
      <textarea class="o-ta o-notes" data-f="notes" rows="3" placeholder="Auffälligkeiten, offene Punkte, Folgeauftrag …">${esc(o.notes)}</textarea>
    </div>

    <div class="box monteure">
      <div class="sec-title"><div class="title-left"><span>Ausführende Mitarbeiter</span></div></div>
      <div class="o-crew no-print" id="o-crew"></div>
      <div class="ms-print" id="o-crew-print"></div>
    </div>
    <p class="proto-meta">${esc([created ? 'angelegt ' + created + (o.erstelltVon ? ' von ' + o.erstelltVon : '') : '',
      src ? 'aus Serviceprotokoll ' + src.category + ' vom ' + fmtDate(src) : ''].filter(Boolean).join(' · '))}</p>
    <div id="o-svc-print" class="o-svc-print"></div>
    <div class="o-done no-print">
      <button class="btn-big o-done-btn" data-act="order-done" type="button">${locked ? 'Schließen' : S.orderIsNew === o.id ? '✓ Auftrag anlegen' : '✓ Auftrag speichern'}</button>
    </div>`;
  renderOrderCrew();
  renderOrderStock();
  renderOrderService();
  subscribeOrderFiles(o.id); renderOrderFiles();
  if (locked) lockOrderView();
  renderChrome();                       // erst sichtbar machen, dann Höhen berechnen
  sizeOrderTextareas();
}
/* Schreibschutz für abgeschlossene Aufträge (Nicht-Admins) */
function lockOrderView() {
  const v = $('view-order');
  v.querySelectorAll('input, textarea, select').forEach(el => { el.disabled = true; });
  v.querySelectorAll('.o-drag').forEach(el => el.classList.add('hidden'));
  v.querySelectorAll('[data-act="order-add-row"], [data-act="order-del-row"], [data-act="order-stock-add"], [data-act="order-stock-del"], [data-act="order-stock-row"], [data-act="order-add-service"], [data-act="order-svc-del"], [data-act="order-attach"]').forEach(el => el.classList.add('hidden'));
  v.querySelectorAll('[data-act="order-vehicle"], [data-act="order-crew"]').forEach(el => { el.disabled = true; });
}
/* Admin ändert einen abgeschlossenen Auftrag und es ist nicht mehr alles erledigt → wieder „Offen“ */
function reopenIfIncomplete() {
  const o = S.orderEdit;
  if (!o || o.status !== 'fertig' || !amAdmin()) return;
  const open = o.rows.some(r => (String(r.text || '').trim() || String(r.mat || '').trim() || String(r.h || '').trim()) && !r.done);
  if (!open) return;
  o.status = 'offen';
  if ($('o-status')) $('o-status').value = 'offen';
  if ($('hero-badge')) $('hero-badge').innerHTML = statusBadge('offen');
  showToast('Nicht alle Positionen erledigt – Auftrag wieder auf „Offen“ gesetzt');
}
/* Textfelder an ihren Inhalt anpassen – nur wenn sichtbar (sonst ergibt die Messung 0) */
function sizeOrderTextareas() {
  const run = () => $('view-order').querySelectorAll('.o-ta').forEach(autoSize);
  run();
  requestAnimationFrame(run);                                   // nach dem Zeichnen nochmals
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(run);   // nach dem Laden der Schrift
}
function renderOrderCrew() {
  const o = S.orderEdit;
  $('o-crew').innerHTML = MONTEURE.map(m => `<button type="button" class="o-chip ${o.crew.includes(m.code) ? 'on' : ''}" data-act="order-crew" data-code="${esc(m.code)}">
    <code>${esc(m.code)}</code>${esc(m.name)}</button>`).join('');
  $('o-crew-print').textContent = o.crew.map(monteurLabel).join(', ') || '—';
}
/* ---------- Positionen per Griff ⠿ verschieben (Maus und Finger) ---------- */
let orderDrag = null;
document.addEventListener('pointerdown', (e) => {
  const h = e.target.closest && e.target.closest('#o-rows .o-drag'); if (!h || orderLocked(S.orderEdit)) return;
  const tr = h.closest('tr[data-rid]'); if (!tr) return;
  e.preventDefault();
  orderDrag = { tr, id: e.pointerId };
  tr.classList.add('o-dragging'); document.body.classList.add('o-drag-active');
  try { h.setPointerCapture(e.pointerId); } catch (err) { /* ältere Browser */ }
});
document.addEventListener('pointermove', (e) => {
  if (!orderDrag || e.pointerId !== orderDrag.id) return;
  e.preventDefault();
  const tb = $('o-rows'), rows = [...tb.querySelectorAll('tr[data-rid]')].filter(r => r !== orderDrag.tr);
  let before = null;
  for (const r of rows) { const b = r.getBoundingClientRect(); if (e.clientY < b.top + b.height / 2) { before = r; break; } }
  if (before !== orderDrag.tr.nextElementSibling) tb.insertBefore(orderDrag.tr, before);
  // am Rand automatisch scrollen
  if (e.clientY < 70) window.scrollBy(0, -12); else if (e.clientY > window.innerHeight - 70) window.scrollBy(0, 12);
}, { passive: false });
const endOrderDrag = (e) => {
  if (!orderDrag || (e && e.pointerId !== orderDrag.id)) return;
  orderDrag.tr.classList.remove('o-dragging'); document.body.classList.remove('o-drag-active');
  orderDrag = null;
  const o = S.orderEdit; if (!o) return;
  const ids = [...$('o-rows').querySelectorAll('tr[data-rid]')].map(r => r.dataset.rid);
  const before = o.rows.map(r => r.id).join();
  o.rows.sort((x, y) => ids.indexOf(x.id) - ids.indexOf(y.id));
  if (o.rows.map(r => r.id).join() === before) return;
  $('o-rows').querySelectorAll('tr[data-rid] .o-pos-n').forEach((el, i) => { el.textContent = String(i + 1).padStart(2, '0'); });
  reopenIfIncomplete(); queueOrderSave(); renderOrderStock();     // Pos.-Nummern beim Lager-Material nachziehen
};
document.addEventListener('pointerup', endOrderDrag);
document.addEventListener('pointercancel', endOrderDrag);

/* Leere Abschnitte (Material, Serviceliste, Anhänge) erscheinen nicht auf dem Ausdruck */
const printEmpty = (el, empty) => { const b = el && el.closest('.box'); if (b) b.classList.toggle('p-empty', !!empty); };
/* ---------- Material aus dem Lager im Auftrag ---------- */
function renderOrderStock() {
  const o = S.orderEdit, box = $('o-lager'); if (!box) return;
  printEmpty(box, !o.lager.length);
  if (!o.lager.length) { box.innerHTML = '<p class="proto-meta">Noch kein Material eingetragen. Teile, die keinen Lagerplatz haben (z. B. direkt bestellt), über „+ Teil ohne Lager“ eintragen.</p>'; return; }
  const locked = orderLocked(o);
  box.innerHTML = `<table class="service-table ol-table">
    <thead><tr><th>Pos.</th><th>Art.-/Teile-Nr.</th><th>Artikel</th><th>Menge</th><th>Eingetragen</th><th class="col-act no-print"></th></tr></thead>
    <tbody>${o.lager.map(m => { const pi = m.rid ? o.rows.findIndex(r => r.id === m.rid) : -1; return `<tr>
      <td data-l="Pos." class="mono">${pi >= 0 ? String(pi + 1).padStart(2, '0') : '—'}</td>
      <td data-l="Art.-Nr." class="mono">${esc(m.sku || '—')}</td>
      <td data-l="Artikel"><b>${esc(m.name)}</b>${m.frei ? ' <span class="badge ol-free">ohne Lager</span>' : ''}${m.info ? `<small class="ol-info">${esc(m.info)}</small>` : ''}</td>
      <td data-l="Menge" class="mono">${esc(fmtNum(m.menge))} ${esc(m.einheit || '')}</td>
      <td data-l="Entnommen">${esc(new Date(m.ts || 0).toLocaleDateString('de-DE'))} · ${esc(m.von || '')}</td>
      <td class="col-act no-print">${locked ? '' : `${m.frei ? `<button class="btn-del-row" data-act="order-free-edit" data-mid="${esc(m.id)}" title="Bearbeiten">✎</button>` : ''}<button class="btn-del-row" data-act="order-stock-del" data-mid="${esc(m.id)}" title="${m.frei ? 'Entfernen' : 'Zurück ins Lager buchen'}">✕</button>`}</td>
    </tr>`; }).join('')}</tbody></table>`;
}
const orderBookingText = (o) => 'Auftrag ' + o.nr + ([o.code, o.fahrzeug].filter(Boolean).length ? ' · ' + [o.code, o.fahrzeug].filter(Boolean).join(' ') : '');
function saveOrderImmediately() { S.orderDirty = true; saveOrderNow(); }

/* Auswahl: Artikel suchen → Menge → als Entnahme buchen und im Auftrag festhalten */
function openOrderStockPicker(rid) {
  const o = S.orderEdit; if (!o || orderLocked(o)) return;
  const row = rid ? o.rows.find(r => r.id === rid) : null;
  const pos = row ? String(o.rows.indexOf(row) + 1).padStart(2, '0') : '';
  if (S.lagerError) { showToast('Das Lager ist noch nicht verfügbar'); return; }
  const ov = $('setup');
  let sel = null;
  ov.innerHTML = `<div class="setup-card osp-card">${cardHead}
    <h3>Material aus dem Lager</h3>
    <p>Wird als Entnahme mit <b>Auftrag ${esc(o.nr)}</b> gebucht${pos ? ` und bei <b>Position ${pos}</b> unter „Material / Teile“ eingetragen` : ''}.</p>
    <div class="field bc-wrap"><input id="osp-q" placeholder="Artikel suchen: Name, Art.-Nr. …" autocomplete="off"><button class="scan-btn" type="button" data-n="scan" title="Barcode scannen">📷</button></div>
    <div id="osp-list" class="osp-list"></div>
    <form id="osp-form" class="osp-form hidden" novalidate>
      <div class="osp-sel" id="osp-sel"></div>
      <div class="field"><label for="osp-qty" id="osp-qty-l">Menge</label><input id="osp-qty" inputmode="decimal" autocomplete="off"></div>
      <button class="btn-big" type="submit">Entnehmen</button>
    </form>
    <div class="setup-err" id="osp-err"></div>
    <p class="osp-free">Teil hat keinen Lagerplatz? <button class="link-btn" data-n="free" type="button">Frei eintragen (ohne Lager) →</button></p>
    <div class="setup-back"><button class="link-btn" data-n="close" type="button">Abbrechen</button></div>
  </div>`;
  ov.classList.remove('hidden');
  const list = () => {
    const q = $('osp-q').value.trim().toLowerCase();
    const arts = S.articles.filter(x => !q || [x.sku, x.name, x.kat, x.lagerort].join(' ').toLowerCase().includes(q))
      .sort((x, y) => deSort(x.name || '', y.name || ''));
    $('osp-list').innerHTML = arts.length ? arts.map(x => `<button type="button" class="osp-item${sel && sel.id === x.id ? ' on' : ''}" data-aid="${esc(x.id)}" ${num(x.bestand) <= 0 ? 'disabled' : ''}>
        <span><b>${esc(x.name)}</b><small>${esc([x.sku, x.lagerort].filter(Boolean).join(' · '))}</small></span>
        <span class="mono">${esc(fmtNum(x.bestand))} ${esc(x.einheit || '')}</span></button>`).join('')
      : `<p class="proto-meta">${S.articles.length ? 'Kein Artikel gefunden.' : 'Noch keine Artikel im Lager.'}</p>`;
  };
  list();
  setTimeout(() => $('osp-q') && $('osp-q').focus(), 30);
  const close = () => { ov.classList.add('hidden'); ov.onclick = null; ov.onsubmit = null; ov.oninput = null; };
  ov.oninput = (e) => { if (e.target.id === 'osp-q') list(); };
  ov.onclick = async (e) => {
    if (e.target.closest('[data-n="close"]')) { close(); return; }
    if (e.target.closest('[data-n="free"]')) { close(); openOrderFreePart(rid); return; }
    if (e.target.closest('[data-n="scan"]')) {
      const code = await scanBarcode('Artikel scannen'); if (!code) return;
      const x = findArticleByCode(code);
      if (!x) { $('osp-err').textContent = `Code ${code} ist keinem Artikel zugeordnet.`; return; }
      if (num(x.bestand) <= 0) { $('osp-err').textContent = `${x.name}: nichts am Lager.`; return; }
      $('osp-q').value = ''; list();
      const b2 = ov.querySelector(`.osp-item[data-aid="${CSS.escape(x.id)}"]`); if (b2) b2.click();
      return;
    }
    const it = e.target.closest('.osp-item');
    if (it && !it.disabled) {
      sel = S.articles.find(x => x.id === it.dataset.aid); if (!sel) return;
      list();
      $('osp-form').classList.remove('hidden');
      $('osp-sel').innerHTML = `<b>${esc(sel.name)}</b> · am Lager ${esc(fmtNum(sel.bestand))} ${esc(sel.einheit || '')}`;
      $('osp-qty-l').textContent = `Menge (${sel.einheit || 'Stk.'})`;
      $('osp-err').textContent = '';
      $('osp-qty').focus();
    }
  };
  ov.onsubmit = async (e) => {
    e.preventDefault();
    if (!sel) return;
    const qty = num($('osp-qty').value);
    if (!(qty > 0)) { $('osp-err').textContent = 'Bitte eine Menge größer 0 eingeben.'; return; }
    const btn = ov.querySelector('#osp-form button[type="submit"]');
    btn.disabled = true; $('osp-err').textContent = 'wird gebucht …';
    try {
      const neu = await S.store.book(sel.id, { typ: 'Entnahme', menge: qty, grund: orderBookingText(o), oid: o.id, vehId: o.vehId || '' }, S.me);
      if (S.orderEdit && S.orderEdit.id === o.id) {
        const entry = { id: newId(), aid: sel.id, name: sel.name || '', sku: sel.sku || '', einheit: sel.einheit || '', menge: qty, ts: Date.now(), von: S.me || '' };
        const r = rid && S.orderEdit.rows.find(x => x.id === rid);
        if (r) {   // auch bei der Position unter „Material / Teile“ eintragen
          entry.rid = rid;
          entry.matText = [sel.sku, sel.name].filter(Boolean).join(' ') + ' – ' + fmtNum(qty) + ' ' + (sel.einheit || '');
          r.mat = [String(r.mat || '').trim(), entry.matText].filter(Boolean).join('\n');
          const ta = $('view-order').querySelector(`tr[data-rid="${rid}"] textarea[data-f="mat"]`); if (ta) { ta.value = r.mat; autoSize(ta); }
        }
        S.orderEdit.lager.push(entry);
        saveOrderImmediately(); renderOrderStock();
      }
      close();
      showToast(`${fmtNum(qty)} ${sel.einheit || ''} ${sel.name} entnommen – Restbestand ${fmtNum(neu)}`);
    } catch (err) {
      btn.disabled = false;
      $('osp-err').textContent = err && err.code === 'zu-wenig' ? `Nur ${fmtNum(err.bestand)} ${sel.einheit || ''} am Lager.`
        : (err && err.message) || 'Buchen fehlgeschlagen.';
    }
  };
}
async function removeOrderStock(mid) {
  const o = S.orderEdit; if (!o || orderLocked(o)) return;
  const m = o.lager.find(x => x.id === mid); if (!m) return;
  const art = m.frei ? null : S.articles.find(x => x.id === m.aid);
  if (m.frei) {
    if (!(await confirmModal(`„${m.name}“ aus dem Auftrag entfernen?`, 'Entfernen'))) return;
  } else if (!art) {
    if (!(await confirmModal(`„${m.name}“ gibt es im Lager nicht mehr. Nur aus dem Auftrag entfernen?`, 'Entfernen'))) return;
  } else if (!(await confirmModal(`${fmtNum(m.menge)} ${m.einheit} „${m.name}“ wieder ins Lager zurückbuchen und aus dem Auftrag entfernen?`, 'Zurückbuchen'))) return;
  try {
    if (art) await S.store.book(m.aid, { typ: 'Zulauf', menge: num(m.menge), grund: 'Rückgabe aus ' + orderBookingText(o), oid: o.id, vehId: o.vehId || '' }, S.me);
    const cur = S.orderEdit && S.orderEdit.id === o.id ? S.orderEdit : o;
    cur.lager = cur.lager.filter(x => x.id !== mid);
    const r = m.rid && cur.rows.find(x => x.id === m.rid);
    if (r && m.matText) {   // Eintrag bei der Position wieder herausnehmen
      r.mat = String(r.mat || '').split('\n').filter((l, i, arr) => l !== m.matText || arr.indexOf(m.matText) !== i).join('\n');
      const ta = $('view-order').querySelector(`tr[data-rid="${m.rid}"] textarea[data-f="mat"]`); if (ta) { ta.value = r.mat; autoSize(ta); }
    }
    saveOrderImmediately(); renderOrderStock();
    showToast(art ? 'Zurück ins Lager gebucht' : 'Aus dem Auftrag entfernt');
  } catch (err) { showToast((err && err.message) || 'Rückbuchung fehlgeschlagen'); }
}

/* Teil ohne Lagerplatz frei eintragen (keine Lagerbuchung) – neu oder bearbeiten */
function openOrderFreePart(rid, mid) {
  const o = S.orderEdit; if (!o || orderLocked(o)) return;
  const old = mid ? o.lager.find(x => x.id === mid) : null;
  const curRid = old ? old.rid || '' : rid || '';
  const ov = $('setup');
  const posOpts = o.rows.map((r, i) => ({ r, i })).filter(x => String(x.r.text || '').trim() || x.r.id === curRid)
    .map(({ r, i }) => `<option value="${esc(r.id)}" ${r.id === curRid ? 'selected' : ''}>${String(i + 1).padStart(2, '0')} – ${esc(String(r.text || '').split('\n')[0].slice(0, 50) || '(ohne Text)')}</option>`).join('');
  ov.innerHTML = `<div class="setup-card osp-card">${cardHead}
    <h3>${old ? 'Teil bearbeiten' : 'Teil ohne Lager'}</h3>
    <p>Für Ersatzteile, die keinen Lagerplatz haben (z. B. direkt bestellt oder mitgebracht). Es wird <b>nichts im Lager gebucht</b>.</p>
    <form id="ofp-form" novalidate>
      <div class="field"><label for="ofp-name">Bezeichnung *</label><input id="ofp-name" autocomplete="off" placeholder="z. B. Spiegelglas rechts" value="${esc(old ? old.name : '')}"></div>
      <div class="field"><label for="ofp-sku">Teile-Nr. <small>(optional)</small></label><input id="ofp-sku" autocomplete="off" value="${esc(old ? old.sku || '' : '')}"></div>
      <div class="ofp-row">
        <div class="field"><label for="ofp-qty">Menge</label><input id="ofp-qty" inputmode="decimal" autocomplete="off" value="${esc(old ? fmtNum(old.menge) : '1')}"></div>
        <div class="field"><label for="ofp-unit">Einheit</label><input id="ofp-unit" autocomplete="off" list="ofp-units" value="${esc(old ? old.einheit || '' : 'Stk.')}">
          <datalist id="ofp-units"><option>Stk.</option><option>l</option><option>m</option><option>kg</option><option>Satz</option><option>Paar</option></datalist></div>
      </div>
      <div class="field"><label for="ofp-info">Lieferant / Bemerkung <small>(optional)</small></label><input id="ofp-info" autocomplete="off" placeholder="z. B. Liebherr, Lieferschein 4711" value="${esc(old ? old.info || '' : '')}"></div>
      ${posOpts ? `<div class="field"><label for="ofp-pos">Bei Position eintragen <small>(optional)</small></label><select id="ofp-pos"><option value="">– keine –</option>${posOpts}</select></div>` : ''}
      <button class="btn-big" type="submit">${old ? 'Speichern' : 'Eintragen'}</button>
    </form>
    <div class="setup-err" id="ofp-err"></div>
    <div class="setup-back"><button class="link-btn" data-n="close" type="button">Abbrechen</button></div>
  </div>`;
  ov.classList.remove('hidden');
  setTimeout(() => $('ofp-name') && $('ofp-name').focus(), 30);
  const close = () => { ov.classList.add('hidden'); ov.onclick = null; ov.onsubmit = null; };
  ov.onclick = (e) => { if (e.target.closest('[data-n="close"]')) close(); };
  ov.onsubmit = (e) => {
    e.preventDefault();
    const name = $('ofp-name').value.trim(), qty = num($('ofp-qty').value);
    if (!name) { $('ofp-err').textContent = 'Bitte eine Bezeichnung eingeben.'; $('ofp-name').focus(); return; }
    if (!(qty > 0)) { $('ofp-err').textContent = 'Bitte eine Menge größer 0 eingeben.'; return; }
    const cur = S.orderEdit; if (!cur || cur.id !== o.id) { close(); return; }
    const sku = $('ofp-sku').value.trim(), einheit = $('ofp-unit').value.trim(), info = $('ofp-info').value.trim(), newRid = $('ofp-pos') ? $('ofp-pos').value : '';
    const matText = [sku, name].filter(Boolean).join(' ') + ' – ' + fmtNum(qty) + (einheit ? ' ' + einheit : '');
    const setMat = (r, oldLine, newLine) => {   // Zeile bei der Position „Material / Teile“ pflegen
      let lines = String(r.mat || '').split('\n'); const i = oldLine ? lines.indexOf(oldLine) : -1;
      if (i >= 0) { if (newLine) lines[i] = newLine; else lines.splice(i, 1); } else if (newLine) lines.push(newLine);
      r.mat = lines.join('\n').replace(/^\n+|\n+$/g, '');
      const ta = $('view-order').querySelector(`tr[data-rid="${r.id}"] textarea[data-f="mat"]`); if (ta) { ta.value = r.mat; autoSize(ta); }
    };
    const prev = old && cur.lager.find(x => x.id === old.id);
    if (prev && prev.rid) { const r = cur.rows.find(x => x.id === prev.rid); if (r) setMat(r, prev.matText, prev.rid === newRid ? matText : ''); }
    if (newRid && (!prev || prev.rid !== newRid)) { const r = cur.rows.find(x => x.id === newRid); if (r) setMat(r, '', matText); }
    const entry = { ...(prev || { id: newId(), ts: Date.now(), von: S.me || '' }), frei: true, aid: '', name, sku, einheit, menge: qty, info, rid: newRid, matText: newRid ? matText : '' };
    if (prev) Object.assign(prev, entry); else cur.lager.push(entry);
    saveOrderImmediately(); renderOrderStock(); close();
    showToast(prev ? 'Gespeichert' : `${name} eingetragen (ohne Lager)`);
  };
}

/* ---------- Anhänge am Auftrag (Bilder, Videos, PDF …) ---------- */
let orderFilesUnsub = null, orderFilesFor = null;
function subscribeOrderFiles(oid) {
  if (orderFilesFor === oid) return;
  closeOrderFiles(); orderFilesFor = oid; S.orderFiles = [];
  orderFilesUnsub = S.store.onFiles('auftraege', oid, (l) => { S.orderFiles = l; if (S.view === 'order' && S.openOrderId === oid) renderOrderFiles(); });
}
function closeOrderFiles() { if (orderFilesUnsub) { try { orderFilesUnsub(); } catch (e) { /* schon beendet */ } } orderFilesUnsub = null; orderFilesFor = null; }
const fileKind = (f) => (f.type || '').startsWith('image/') ? 'bild' : (f.type || '').startsWith('video/') ? 'video' : 'dok';
function renderOrderFiles() {
  const box = $('o-files'), o = S.orderEdit; if (!box || !o) return;
  printEmpty(box, !(S.orderFiles || []).length);
  const files = S.orderFiles || [], canDel = (f) => !orderLocked(o) && (amAdmin() || f.uid === S.store.uid);
  const fmtTs = (ts) => new Date(ts || 0).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
  const media = files.filter(f => f.kind === 'bild' || f.kind === 'video'), docs = files.filter(f => f.kind !== 'bild' && f.kind !== 'video');
  const del = (f) => canDel(f) ? `<span class="ak-fbtns no-print"><button class="btn-del-row ak-ren" data-act="order-file-ren" data-id="${esc(f.id)}" title="Umbenennen" type="button">✎</button><button class="btn-del-row" data-act="order-file-del" data-id="${esc(f.id)}" title="Löschen" type="button">✕</button></span>` : '';
  box.innerHTML = (S.orderUpload ? `<p class="ak-up">${esc(S.orderUpload)}</p>` : '')
    + (media.length ? `<div class="ak-gal">${media.map(f => `<figure class="ak-img${f.kind === 'video' ? ' is-video' : ''}">
        <button type="button" data-act="order-file-view" data-id="${esc(f.id)}" title="${esc(f.name)}">${f.thumb ? `<img src="${f.thumb}" alt="${esc(f.name)}" loading="lazy">` : `<span class="ak-ext">${f.kind === 'video' ? 'VIDEO' : 'BILD'}</span>`}
          ${f.kind === 'video' ? '<span class="vid-badge">▶</span>' : ''}</button>
        <figcaption><span>${esc(fmtTs(f.ts))} · ${esc(f.von || '')}${f.kind === 'video' ? ' · ' + esc(fmtSize(f.size)) : ''}</span>${del(f)}</figcaption></figure>`).join('')}</div>` : '')
    + (docs.length ? `<div class="ak-files" style="margin-top:${media.length ? 10 : 0}px">${docs.map(f => `<div class="ak-file">
        <button type="button" class="ak-file-b" data-act="order-file-view" data-id="${esc(f.id)}"><span class="ak-ext">${esc((f.name.split('.').pop() || 'DATEI').slice(0, 4).toUpperCase())}</span>
          <span><b>${esc(f.name)}</b><small>${esc(fmtSize(f.size))} · ${esc(fmtTs(f.ts))} · ${esc(f.von || '')}</small></span></button>${del(f)}</div>`).join('')}</div>` : '')
    + (!files.length && !S.orderUpload ? '<p class="proto-meta">Noch keine Anhänge. Fotos und Videos am Handy direkt mit der Kamera aufnehmen; PDF, Word, Excel bis 15 MB, Videos bis 60 MB.</p>' : '');
}
/* Vorschaubild aus einem Video (erstes Bild nach ca. 0,5 s) */
function videoThumb(file) {
  return new Promise((res) => {
    const u = URL.createObjectURL(file), v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'metadata'; v.src = u;
    const done = (x) => { URL.revokeObjectURL(u); res(x); };
    v.onloadeddata = () => { try { v.currentTime = Math.min(0.5, (v.duration || 1) / 2); } catch (e) { done(''); } };
    v.onseeked = () => { try { const k = Math.min(1, 320 / (v.videoWidth || 320)), c = document.createElement('canvas'); c.width = Math.round((v.videoWidth || 320) * k); c.height = Math.round((v.videoHeight || 180) * k);
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); done(c.toDataURL('image/jpeg', 0.7)); } catch (e) { done(''); } };
    v.onerror = () => done(''); setTimeout(() => done(''), 8000);
  });
}
async function uploadOrderFiles(files) {
  const o = S.orderEdit; if (!o || orderLocked(o)) return;
  const oid = o.id; let done = 0;
  for (const file of files) {
    try {
      S.orderUpload = `Lade hoch: ${file.name} …`; renderOrderFiles();
      let meta, b64;
      if (file.type.startsWith('image/') && file.type !== 'image/svg+xml') {
        const im = await loadImg(file); const full = scaleImg(im, 1600, 0.82);
        b64 = full.split(',')[1];
        meta = { kind: 'bild', name: file.name.replace(/\.[^.]+$/, '') + '.jpg', type: 'image/jpeg', size: Math.round(b64.length * 0.75), thumb: scaleImg(im, 320, 0.7) };
      } else if (file.type.startsWith('video/')) {
        if (file.size > 60 * 1024 * 1024) throw new Error(`„${file.name}“ ist größer als 60 MB – bitte kürzeres Video aufnehmen`);
        const thumb = await videoThumb(file);
        b64 = bufToB64(await file.arrayBuffer());
        meta = { kind: 'video', name: file.name, type: file.type, size: file.size, thumb };
      } else {
        if (file.size > 15 * 1024 * 1024) throw new Error(`„${file.name}“ ist größer als 15 MB`);
        b64 = bufToB64(await file.arrayBuffer());
        meta = { kind: 'dok', name: file.name, type: file.type || 'application/octet-stream', size: file.size };
      }
      await S.store.addFile('auftraege', oid, meta, b64, S.me, (p) => { S.orderUpload = `Lade hoch: ${file.name} … ${Math.round(p * 100)} %`; const el = $('o-files') && $('o-files').querySelector('.ak-up'); if (el) el.textContent = S.orderUpload; });
      done++;
    } catch (e) { showToast(e.message || 'Hochladen fehlgeschlagen'); }
  }
  S.orderUpload = ''; if (S.view === 'order') renderOrderFiles();
  if (done) showToast(done === 1 ? 'Anhang gespeichert' : done + ' Anhänge gespeichert');
}
async function viewStoredFile(coll, pid, f) {
  showToast('Wird geladen …');
  try {
    const b64 = await S.store.getFile(coll, pid, f.id);
    const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([u], { type: f.type || 'application/octet-stream' }));
    const k = f.kind === 'video' || (f.type || '').startsWith('video/') ? 'video' : (f.kind === 'bild' || (f.type || '').startsWith('image/')) ? 'bild' : 'dok';
    if (k !== 'dok') {
      const ov = $('setup');
      ov.innerHTML = `<div class="setup-card ak-lb">${k === 'video' ? `<video src="${url}" controls playsinline autoplay></video>` : `<img src="${url}" alt="${esc(f.name)}">`}
        <div class="setup-back" style="display:flex;justify-content:space-between;gap:10px"><a class="link-btn" href="${url}" download="${esc(f.name)}">Herunterladen</a>
        <button class="link-btn" data-v="close" type="button">Schließen</button></div></div>`;
      ov.classList.remove('hidden');
      ov.onclick = (e) => { if (e.target === ov || e.target.closest('[data-v="close"]')) { const v = ov.querySelector('video'); if (v) v.pause(); ov.classList.add('hidden'); ov.onclick = null; URL.revokeObjectURL(url); } };
    } else {
      const a = document.createElement('a'); a.href = url; a.download = f.name;
      if ((f.type || '') === 'application/pdf') { a.target = '_blank'; a.removeAttribute('download'); }
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  } catch (e) { showToast(e.message || 'Datei konnte nicht geladen werden'); }
}

/* ---------- Auftrag als PDF senden (WhatsApp, E-Mail …) oder in einen Ordner speichern ---------- */
let jspdfPromise = null;
function loadJsPDF() {
  if (window.jspdf && window.jspdf.jsPDF && window.jspdf.jsPDF.API.autoTable) return Promise.resolve(window.jspdf.jsPDF);
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('PDF-Erzeugung konnte nicht geladen werden (Internet?)')); document.head.appendChild(s); });
  return jspdfPromise || (jspdfPromise = load('vendor/jspdf/jspdf.umd.min.js').then(() => load('vendor/jspdf/jspdf.plugin.autotable.min.js')).then(() => window.jspdf.jsPDF)
    .catch(e => { jspdfPromise = null; throw e; }));
}
const safeName = (s) => String(s || 'Auftrag').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, '_');
async function buildOrderPdf(o) {
  const JsPDF = await loadJsPDF();
  const pdf = new JsPDF({ unit: 'mm', format: 'a4' });
  const W = 210, M = 14; let y = 16;
  const orange = [255, 131, 0], dark = [17, 18, 19], grey = [111, 120, 126];
  const head = (title, sub) => {
    pdf.setFillColor(...orange); pdf.rect(M, y - 5, 2, 9, 'F');
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(9); pdf.setTextColor(...dark); pdf.text('KRANDIENST SCHULZ', M + 4, y - 1.5);
    pdf.setFontSize(16); pdf.text(title, M, y + 9);
    if (sub) { pdf.setFont('helvetica', 'normal'); pdf.setFontSize(9); pdf.setTextColor(...grey); pdf.text(sub, W - M, y + 9, { align: 'right' }); }
    pdf.setDrawColor(...orange); pdf.setLineWidth(0.6); pdf.line(M, y + 12, W - M, y + 12); y += 18;
  };
  const section = (t) => { if (y > 265) { pdf.addPage(); y = 16; } pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10.5); pdf.setTextColor(...dark); pdf.text(t.toUpperCase(), M, y); y += 2; };
  const table = (headRow, body, opts = {}) => {
    pdf.autoTable({ startY: y, head: headRow ? [headRow] : undefined, body, margin: { left: M, right: M }, theme: 'grid',
      styles: { font: 'helvetica', fontSize: 9, cellPadding: 1.6, lineColor: [226, 230, 232], lineWidth: 0.2, textColor: dark, overflow: 'linebreak' },
      headStyles: { fillColor: [246, 247, 248], textColor: grey, fontStyle: 'bold', fontSize: 8 }, ...opts });
    y = pdf.lastAutoTable.finalY + 6;
  };
  const v = orderVehicle(o);
  head('Werkstattauftrag ' + o.nr, ORDER_STATUS[orderSt(o.status)] + (o.datum ? ' · ' + fmtDay(o.datum) : ''));
  table(null, [
    ['Fahrzeug', [o.code, o.fahrzeug].filter(Boolean).join(' · ') || '—', 'Kennzeichen', (v && v.kz) || o.kz || '—'],
    ['FIN', (v && v.fin) || '—', 'Werk-Nr.', (v && v.werk) || o.werk || '—'],
    ['Baujahr', (v && v.baujahr) || '—', 'Km-Stand', o.km || '—'],
    ['Std. OW', o.ow || '—', 'Std. UW', o.uw || '—'],
  ], { theme: 'plain', styles: { fontSize: 9.5, cellPadding: 1.2 },
    columnStyles: { 0: { textColor: grey, cellWidth: 26 }, 2: { textColor: grey, cellWidth: 26 } } });
  const rows = o.rows.filter(r => String(r.text || r.mat || '').trim());
  section('Durchgeführte Arbeiten');
  table(['Pos', 'Arbeit / Beschreibung', 'Material / Teile', 'Std.', 'Erledigt'],
    rows.length ? rows.map((r, i) => [String(i + 1).padStart(2, '0'), r.text || '', r.mat || '', r.h || '', r.done ? 'X' : '']) : [['', 'Keine Positionen eingetragen', '', '', '']],
    { columnStyles: { 0: { cellWidth: 11 }, 2: { cellWidth: 55 }, 3: { cellWidth: 13, halign: 'right' }, 4: { cellWidth: 11, halign: 'center' } } });
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(9); pdf.setTextColor(...grey); pdf.text('Summe Arbeitsstunden: ' + fmtHours(orderHours(o)), W - M, y - 3, { align: 'right' }); y += 2;
  if (o.lager.length) { section('Material & Ersatzteile');
    table(['Art.-/Teile-Nr.', 'Artikel', 'Menge', 'Eingetragen'], o.lager.map(m => [m.sku || '—', m.name + (m.frei ? ' (ohne Lager)' : '') + (m.info ? '\n' + m.info : ''), fmtNum(m.menge) + ' ' + (m.einheit || ''), new Date(m.ts || 0).toLocaleDateString('de-DE') + ' · ' + (m.von || '')])); }
  if (String(o.notes || '').trim()) { section('Bemerkungen / Mängel'); table(null, [[o.notes]], { theme: 'plain' }); }
  section('Ausführende Mitarbeiter'); table(null, [[o.crew.map(monteurLabel).join(', ') || '—']], { theme: 'plain' });
  const files = S.orderFiles || [];
  if (files.length) { section('Anhänge'); table(null, files.map(f => [f.name, fmtSize(f.size), (f.von || '') + ' · ' + new Date(f.ts || 0).toLocaleDateString('de-DE')]), { theme: 'plain', styles: { fontSize: 8.5 } }); }
  // Servicelisten jeweils ab neuer Seite
  o.svc.forEach(x => {
    const p = buildProtocolFrom(x.cat, x.draft, x.von), h = p.header || {};
    pdf.addPage(); y = 16;
    head('Serviceliste ' + x.cat, 'zu Auftrag ' + o.nr);
    table(null, [['ID / Fahrzeug', h.fId || '—', 'Datum', fmtDay(h.fDate) || '—'], ['Km-Stand', h.fKm || '—', 'Std. OW / UW', [h.fOw, h.fUw].filter(Boolean).join(' / ') || '—']],
      { theme: 'plain', styles: { fontSize: 9.5, cellPadding: 1.2 }, columnStyles: { 0: { textColor: grey, cellWidth: 28 }, 2: { textColor: grey, cellWidth: 28 } } });
    (p.groups || []).forEach(g => {
      section(g.title);
      if (g.items.length) table(['Prüfpunkt / Arbeitsschritt', 'Bemerkung', 'i.O.', 'n.i.O.', 'behoben'], g.items.map(i => [i.text, i.note || '', i.io ? 'X' : '', i.nio ? 'X' : '', i.beh ? 'X' : '']),
        { styles: { fontSize: 8.5, cellPadding: 1.2 }, columnStyles: { 1: { cellWidth: 50 }, 2: { cellWidth: 11, halign: 'center' }, 3: { cellWidth: 12, halign: 'center' }, 4: { cellWidth: 15, halign: 'center' } } });
      else y += 3;
    });
    section('Prüfer / Monteure'); table(null, [[(p.monteure || []).map(monteurLabel).join(', ') || '—']], { theme: 'plain' });
  });
  const n = pdf.getNumberOfPages();
  for (let i = 1; i <= n; i++) { pdf.setPage(i); pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8); pdf.setTextColor(...grey);
    pdf.text(`Auftrag ${o.nr} · Seite ${i} von ${n}`, W - M, 290, { align: 'right' }); pdf.text('erstellt ' + new Date().toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }), M, 290); }
  return new File([pdf.output('blob')], `Auftrag_${safeName(o.nr)}.pdf`, { type: 'application/pdf' });
}
async function attachmentFiles(o) {
  const out = [];
  for (const f of (S.orderFiles || [])) {
    const b64 = await S.store.getFile('auftraege', o.id, f.id);
    const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    out.push(new File([u], f.name, { type: f.type || 'application/octet-stream' }));
  }
  return out;
}
function downloadFile(file) {
  const url = URL.createObjectURL(file), a = document.createElement('a');
  a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
}
const SHARE_OPEN_MSG = 'Das Teilen-Fenster ist noch geöffnet – am PC erscheint es oft klein am Rand oder hinter dem Browser. Dort ein Programm wählen oder es schließen, dann nochmal „Senden“. Klappt das Senden am PC nicht: „In Ordner speichern“ und die Datei im E-Mail-Programm anhängen.';
function openOrderShare() {
  const o = S.orderEdit; if (!o) return;
  flushOrderSave(); flushSvcSync();
  const nAtt = (S.orderFiles || []).length;
  const attSize = (S.orderFiles || []).reduce((s, f) => s + (f.size || 0), 0);
  const attDefault = attSize <= 15 * 1024 * 1024;       // große Videos nicht automatisch mitnehmen
  // Am PC ist das Teilen-Fenster des Betriebssystems unzuverlässig (öffnet oft gar nicht) →
  // dort stattdessen „Per E-Mail“: Datei speichern und E-Mail-Programm mit Betreff öffnen.
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || !!(navigator.userAgentData && navigator.userAgentData.mobile)
    || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  const canShare = mobile && !!(navigator.canShare && navigator.share);
  const canFolder = !!window.showDirectoryPicker;
  const ov = $('setup');
  ov.innerHTML = `<div class="setup-card">${cardHead}<h3>📤 Auftrag senden / speichern</h3>
    <p>Der Auftrag wird als <b>PDF</b> erstellt${o.svc.length ? ` – mit ${o.svc.length === 1 ? 'der Serviceliste' : o.svc.length + ' Servicelisten'}` : ''}.</p>
    ${nAtt ? `<label class="sh-opt"><input type="checkbox" id="sh-att" ${attDefault ? 'checked' : ''}> Anhänge mitnehmen (${nAtt} ${nAtt === 1 ? 'Datei' : 'Dateien'}, ${fmtSize(attSize)})</label>` : ''}
    <p class="sh-state" id="sh-state">⏳ PDF wird vorbereitet …</p>
    <div class="set-list" style="margin-top:6px">
      ${canShare ? '<button class="set-btn" type="button" data-sh="share" disabled>📲 Senden <small>WhatsApp, E-Mail, Teams …</small></button>'
        : '<button class="set-btn" type="button" data-sh="mail">✉️ Per E-Mail <small>speichert die Datei und öffnet das E-Mail-Programm</small></button>'}
      <button class="set-btn" type="button" data-sh="save">💾 ${canFolder ? 'In Ordner speichern' : 'Speichern / Herunterladen'} <small>${canFolder ? 'Ordner auf dem Rechner wählen' : 'landet im Download-Ordner'}</small></button>
    </div>
    ${canShare ? '' : '<p class="proto-meta" style="margin-top:10px">Am PC dürfen Browser keine Dateien direkt in eine E-Mail legen: Die Datei wird gespeichert (Download-Ordner) – im E-Mail-Fenster dann einfach anhängen bzw. hineinziehen. WhatsApp: am Handy über „Senden“.</p>'}
    <p class="setup-err" id="sh-err"></p>
    <div class="setup-back"><button class="link-btn" data-n="close" type="button">Abbrechen</button></div></div>`;
  ov.classList.remove('hidden');
  // Dateien sofort vorbereiten: Teilen und Ordnerwahl müssen direkt beim Antippen starten,
  // sonst blockiert der Browser sie („nur nach einer Benutzeraktion“).
  let pdf = null, att = null, failed = null;
  const ready = (async () => {
    try {
      pdf = await buildOrderPdf(o);
      const st0 = $('sh-state'); if (st0 && nAtt) st0.textContent = '⏳ Anhänge werden geladen …';
      att = nAtt ? await attachmentFiles(o) : [];
      const st = $('sh-state'); if (st) st.textContent = `✓ Bereit: ${pdf.name}${nAtt ? ` + ${nAtt} ${nAtt === 1 ? 'Anhang' : 'Anhänge'}` : ''}`;
      ov.querySelectorAll('[data-sh="share"]').forEach(x => { x.disabled = false; });
    } catch (err) {
      failed = err; const st = $('sh-state'); if (st) st.textContent = '';
      const el = $('sh-err'); if (el) el.textContent = 'PDF konnte nicht erstellt werden: ' + ((err && err.message) || err);
    }
  })();
  const files = () => [pdf, ...(($('sh-att') && $('sh-att').checked) ? att : [])];
  const close = () => { ov.classList.add('hidden'); ov.onclick = null; };
  const fail = (err) => {
    const msg = err && err.name === 'NotAllowedError' ? 'Das Gerät hat das Senden blockiert – bitte nochmal antippen.'
      : err && err.name === 'SecurityError' ? 'Der Browser erlaubt die Ordnerwahl hier nicht – Datei wird stattdessen heruntergeladen.'
      : (err && err.message) || 'Das hat nicht geklappt.';
    $('sh-err').textContent = msg; showToast(msg);
  };
  ov.onclick = async (e) => {
    if (e.target.closest('[data-n="close"]')) { close(); return; }
    const b = e.target.closest('[data-sh]'); if (!b || b.disabled) return;
    $('sh-err').textContent = '';
    if (b.dataset.sh === 'share') {
      if (!pdf) return;
      if (window.__kdsSharing) { $('sh-err').textContent = SHARE_OPEN_MSG; return; }
      let list = files();
      try { if (!navigator.canShare({ files: list })) { list = [pdf]; if (list.length < files().length) showToast('Anhänge lassen sich hier nicht mitsenden – nur das PDF'); } } catch (err) { list = [pdf]; }
      window.__kdsSharing = true; b.classList.add('busy');
      $('sh-state').textContent = '📲 Teilen-Fenster ist geöffnet – dort Programm (z. B. Outlook, WhatsApp) auswählen …';
      try {
        await navigator.share({ files: list, title: 'Auftrag ' + o.nr, text: `Werkstattauftrag ${o.nr}${o.code ? ' – Fahrzeug ' + o.code : ''}` });   // direkt im Tipp-Ereignis
        close(); showToast('Gesendet');
      } catch (err) {
        if (err && err.name === 'AbortError') { $('sh-state').textContent = '✓ Bereit – Senden abgebrochen'; return; }
        if (err && err.name === 'InvalidStateError') { $('sh-err').textContent = SHARE_OPEN_MSG; showToast('Teilen-Fenster ist noch offen'); return; }
        fail(err);
      } finally { window.__kdsSharing = false; b.classList.remove('busy'); }
      return;
    }
    if (b.dataset.sh === 'mail') {
      await ready; if (failed) return;
      const list = files();
      list.forEach((f, i) => setTimeout(() => downloadFile(f), i * 500));
      const subject = `Werkstattauftrag ${o.nr}${o.code ? ' – Fahrzeug ' + o.code : ''}`;
      const body = `Hallo,\n\nanbei der Werkstattauftrag ${o.nr}${o.code ? ' (Fahrzeug ' + o.code + ')' : ''}.\n\n[Bitte anhängen aus dem Download-Ordner: ${list.map(f => f.name).join(', ')}]\n\nMit freundlichen Grüßen\nKrandienst Schulz`;
      setTimeout(() => { location.href = 'mailto:?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body); }, list.length * 500 + 300);
      close(); showToast('Datei gespeichert – im E-Mail-Fenster bitte anhängen');
      return;
    }
    // Speichern: Ordnerwahl sofort öffnen, Dateien ggf. danach fertigstellen
    if (window.showDirectoryPicker) {
      let dir;
      try { dir = await window.showDirectoryPicker({ id: 'kds-auftraege', mode: 'readwrite' }); }
      catch (err) { if (err && err.name === 'AbortError') return; fail(err); if (err && err.name !== 'SecurityError') return; }
      if (dir) {
        $('sh-state').textContent = '⏳ Wird gespeichert …';
        await ready; if (failed) return;
        try {
          const list = files();
          for (const f of list) { const h = await dir.getFileHandle(f.name, { create: true }); const w = await h.createWritable(); await w.write(f); await w.close(); }
          close(); showToast(`${list.length === 1 ? 'PDF' : list.length + ' Dateien'} im Ordner „${dir.name}“ gespeichert`);
        } catch (err) { fail(err); }
        return;
      }
    }
    await ready; if (failed) return;
    const list = files();
    list.forEach((f, i) => setTimeout(() => downloadFile(f), i * 500));
    close(); showToast(list.length === 1 ? 'PDF wird heruntergeladen' : list.length + ' Dateien werden heruntergeladen');
  };
}

/* ---------- Statistik der Aufträge (nur SE/KÖ) ---------- */
const tsMs = (v) => !v ? 0 : typeof v === 'number' ? v : (v.toMillis ? v.toMillis() : (v.seconds ? v.seconds * 1000 : 0));
/* Wann wurde ein Auftrag geschafft? Abschluss 1/2 (bzw. 2/2); bei älteren Aufträgen ohne
   Zeitstempel ersatzweise letzte Änderung bzw. Auftragsdatum. */
function doneTime(o) {
  const st = orderSt(o.status); if (st !== 'erledigt' && st !== 'fertig') return 0;
  return tsMs(o.doneAt) || tsMs(o.closedAt) || tsMs(o.updatedAt) || (o.datum ? new Date(o.datum + 'T12:00:00').getTime() : 0) || tsMs(o.created);
}
const createdTime = (o) => tsMs(o.created) || (o.datum ? new Date(o.datum + 'T12:00:00').getTime() : 0);
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())), day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear(), w = Math.ceil(((t - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7);
  return { y, w };
}
const weekStart = (d) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const MONATE_LANG = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const MONATE = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
/* Säulendiagramm (eine Reihe) als SVG – Werte stehen über den Säulen, Hover zeigt Details */
function barChart(items, { label = 'Aufträge', highlight = -1, fmt = (v) => String(v) } = {}) {
  const W = 640, H = 200, padL = 40, padB = 26, padT = 18, n = items.length;
  const max = Math.max(1, ...items.map(i => i.v)), raw = max / 4, mag = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const step = Math.max(1, [1, 2, 2.5, 5, 10].map(f => f * mag).find(s => s >= raw) || 10 * mag);
  const top = step * Math.ceil(max / step), bw = (W - padL - 8) / n, inner = Math.max(6, bw - Math.max(4, bw * 0.28));
  const y = (v) => padT + (H - padT - padB) * (1 - v / top);
  let grid = ''; for (let g = 0; g <= top; g += step) grid += `<line x1="${padL}" x2="${W - 4}" y1="${y(g)}" y2="${y(g)}" class="sc-grid"/><text x="${padL - 6}" y="${y(g) + 3.5}" class="sc-ax" text-anchor="end">${esc(fmt(g))}</text>`;
  const bars = items.map((it, i) => {
    const x = padL + i * bw + (bw - inner) / 2, h = Math.max(0, y(0) - y(it.v)), r = Math.min(4, inner / 2, h);
    const path = h > 0 ? `M${x},${y(0)} V${y(it.v) + r} Q${x},${y(it.v)} ${x + r},${y(it.v)} H${x + inner - r} Q${x + inner},${y(it.v)} ${x + inner},${y(it.v) + r} V${y(0)} Z` : '';
    return `<g class="sc-bar${i === highlight ? ' hl' : ''}"><title>${esc(it.title || it.l)}: ${esc(it.tip || fmt(it.v) + ' ' + label)}</title>
      <rect x="${padL + i * bw}" y="${padT}" width="${bw}" height="${H - padT - padB}" class="sc-hit"/>
      ${path ? `<path d="${path}"/>` : ''}${it.v ? `<text x="${x + inner / 2}" y="${y(it.v) - 5}" class="sc-val" text-anchor="middle">${esc(fmt(it.v))}</text>` : ''}
      <text x="${x + inner / 2}" y="${H - 8}" class="sc-ax" text-anchor="middle">${esc(it.l)}</text></g>`;
  }).join('');
  return `<svg class="sc-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${grid}<line x1="${padL}" x2="${W - 4}" y1="${y(0)}" y2="${y(0)}" class="sc-base"/>${bars}</svg>`;
}
function renderStats() {
  const box = $('view-stats'); if (!box || !amAdmin()) return;
  const now = new Date(), orders = S.orders;
  const years = [...new Set([now.getFullYear(), ...orders.map(o => new Date(createdTime(o) || Date.now()).getFullYear()), ...orders.map(o => doneTime(o)).filter(Boolean).map(t => new Date(t).getFullYear())])].sort((a, b) => b - a);
  const year = S.statsYear && years.includes(S.statsYear) ? S.statsYear : now.getFullYear();
  const done = orders.map(o => ({ o, t: doneTime(o) })).filter(x => x.t);
  const ws = weekStart(now).getTime(), ms = new Date(now.getFullYear(), now.getMonth(), 1).getTime(), ys = new Date(now.getFullYear(), 0, 1).getTime();
  const cnt = (from) => done.filter(x => x.t >= from).length;
  const lastWeek = done.filter(x => x.t >= ws - 7 * 864e5 && x.t < ws).length;
  const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
  const lastMonth = done.filter(x => x.t >= prevMonthStart && x.t < ms).length;
  const open = orders.filter(o => orderSt(o.status) === 'offen').length, wait = orders.filter(o => orderSt(o.status) === 'erledigt').length;
  // letzte 12 Kalenderwochen
  const weeks = []; for (let i = 11; i >= 0; i--) { const s = weekStart(new Date(ws - i * 7 * 864e5)).getTime(), e = s + 7 * 864e5, kw = isoWeek(new Date(s));
    weeks.push({ l: 'KW ' + kw.w, title: `KW ${kw.w} (${new Date(s).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })}–${new Date(e - 864e5).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })})`, v: done.filter(x => x.t >= s && x.t < e).length }); }
  const months = MONATE.map((m, i) => { const s = new Date(year, i, 1).getTime(), e = new Date(year, i + 1, 1).getTime(); return { l: m, title: `${m} ${year}`, v: done.filter(x => x.t >= s && x.t < e).length }; });
  const yearRows = years.slice().sort((a, b) => a - b).map(y => { const s = new Date(y, 0, 1).getTime(), e = new Date(y + 1, 0, 1).getTime();
    const created = orders.filter(o => { const t = createdTime(o); return t >= s && t < e; });
    const fin = done.filter(x => x.t >= s && x.t < e);
    return { y, created: created.length, done: fin.length, hours: fin.reduce((h, x) => h + orderHours(x.o), 0) }; });
  // je Fahrzeug im gewählten Jahr
  const s = new Date(year, 0, 1).getTime(), e = new Date(year + 1, 0, 1).getTime();
  const byVeh = new Map();
  orders.forEach(o => {
    const ct = createdTime(o), dt = doneTime(o), inC = ct >= s && ct < e, inD = dt >= s && dt < e; if (!inC && !inD) return;
    const v = orderVehicle(o), key = v ? v.id : 'free:' + (o.code || o.fahrzeug || '?');
    const r = byVeh.get(key) || { label: v ? vehicleLabel(v) : (o.code || o.fahrzeug || '—'), gruppe: v ? (v.gruppe || '') : '', kz: v ? v.kz || '' : o.kz || '', created: 0, done: 0, hours: 0, vid: v ? v.id : null };
    if (inC) r.created++; if (inD) { r.done++; r.hours += orderHours(o); }
    byVeh.set(key, r);
  });
  const vehRows = [...byVeh.values()].sort((a, b) => b.created - a.created || b.done - a.done || deSort(a.label, b.label));
  const vmax = Math.max(1, ...vehRows.map(r => r.created));
  const groupRows = {}; vehRows.forEach(r => { const g = r.gruppe || 'Ohne Gruppe'; groupRows[g] = groupRows[g] || { n: 0, created: 0, done: 0 }; groupRows[g].n++; groupRows[g].created += r.created; groupRows[g].done += r.done; });
  const tile = (l, v, sub) => `<div class="sc-tile"><label>${l}</label><b>${v}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
  const kw = isoWeek(now);
  box.innerHTML = `
    <p class="proto-meta no-print">„Geschafft“ = abgeschlossen (1/2 oder 2/2), gezählt nach dem Tag des Abschlusses. Nur für SE und KÖ sichtbar.</p>
    <div class="sc-tiles">
      ${tile('Diese Woche', cnt(ws), `KW ${kw.w} · Vorwoche ${lastWeek}`)}
      ${tile('Dieser Monat', cnt(ms), `${MONATE[now.getMonth()]} · Vormonat ${lastMonth}`)}
      ${tile('Dieses Jahr', cnt(ys), String(now.getFullYear()))}
      ${tile('Offen', open, 'noch nicht abgeschlossen')}
      ${tile('Warten auf 2/2', wait, 'Prüfung SE / KÖ')}
    </div>
    <div class="box"><div class="sec-title"><div class="title-left"><span>Geschafft je Woche</span></div><span class="proto-meta">letzte 12 Kalenderwochen</span></div>${barChart(weeks, { highlight: 11 })}</div>
    <div class="box"><div class="sec-title"><div class="title-left"><span>Geschafft je Monat</span></div>
      <select id="st-year" class="sc-year" aria-label="Jahr">${years.map(y => `<option ${y === year ? 'selected' : ''}>${y}</option>`).join('')}</select></div>
      ${barChart(months, { highlight: year === now.getFullYear() ? now.getMonth() : -1 })}
      <p class="proto-meta">${year}: ${months.reduce((a, m) => a + m.v, 0)} Aufträge geschafft</p></div>
    <div class="box"><div class="sec-title"><div class="title-left"><span>Je Jahr</span></div></div>
      <table class="service-table sc-table"><thead><tr><th>Jahr</th><th>Neu angelegt</th><th>Geschafft</th><th>Arbeitsstunden (geschafft)</th></tr></thead>
      <tbody>${yearRows.map(r => `<tr><td data-l="Jahr"><b>${r.y}</b></td><td data-l="Neu angelegt" class="mono">${r.created}</td><td data-l="Geschafft" class="mono">${r.done}</td><td data-l="Stunden" class="mono">${fmtHours(r.hours)}</td></tr>`).join('')}</tbody></table></div>
    <div class="box"><div class="sec-title"><div class="title-left"><span>Je Fahrzeug ${year}</span></div><span class="proto-meta">${vehRows.length} Fahrzeuge mit Aufträgen</span></div>
      ${vehRows.length ? `<table class="service-table sc-table sc-veh"><thead><tr><th>Fahrzeug</th><th>Gruppe</th><th>Aufträge ${year}</th><th>Geschafft</th><th>Stunden</th></tr></thead>
      <tbody>${vehRows.map(r => `<tr${r.vid ? ` class="sc-vrow" data-vid="${esc(r.vid)}"` : ''}><td data-l="Fahrzeug"><b>${esc(r.label)}</b>${r.kz ? `<small> · ${esc(r.kz)}</small>` : ''}</td><td data-l="Gruppe">${esc(r.gruppe || '—')}</td>
        <td data-l="Aufträge"><span class="sc-inbar"><span style="width:${Math.round(r.created / vmax * 100)}%"></span></span><b class="mono">${r.created}</b></td>
        <td data-l="Geschafft" class="mono">${r.done}</td><td data-l="Stunden" class="mono">${fmtHours(r.hours)}</td></tr>`).join('')}</tbody></table>
      <p class="proto-meta" style="margin-top:8px">Je Gruppe: ${Object.entries(groupRows).sort((a, b) => b[1].created - a[1].created).map(([g, v]) => `<b>${esc(g)}</b> ${v.created} Aufträge (${v.n} Fahrzeuge)`).join(' · ')}</p>
      <p class="proto-meta no-print">Fahrzeug antippen öffnet die Fahrzeugakte.</p>`
        : `<p class="proto-meta">Im Jahr ${year} gibt es noch keine Aufträge.</p>`}</div>`;
}

/* Prüftermine aus Excel den Fahrzeugen zuordnen: über die ID, sonst eindeutig über das Kennzeichen */
function matchDueRows(list) {
  const nkz = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return list.map(x => {
    let v = x.code ? S.vehicles.find(o => o.code === x.code) || S.vehicles.find(o => /^\d+$/.test(o.code || '') && +o.code === +x.code) : null, by = v ? 'ID' : '';
    if (!v && x.kz) { const c = S.vehicles.filter(o => nkz(o.kz) && nkz(o.kz) === nkz(x.kz)); if (c.length === 1) { v = c[0]; by = 'Kennzeichen'; } }
    if (!v) return { ...x, v: null, ch: [] };
    return { ...x, v, by, kzDiff: by === 'ID' && x.kz && v.kz && nkz(x.kz) !== nkz(v.kz), ch: ['hu', 'sp', 'tacho'].filter(k => x[k] && x[k] !== (v[k] || '')) };
  });
}

/* Kopier-Knopf (FIN, Werk-Nr.) */
const copyBtn = (val, label) => val ? `<button type="button" class="cp-btn no-print" data-act="copy-val" data-v="${esc(val)}" data-l="${esc(label)}" title="${esc(label)} kopieren" aria-label="${esc(label)} kopieren">⧉</button>` : '';
async function copyText(txt) {
  try { await navigator.clipboard.writeText(txt); return true; } catch (e) {}
  const ta = document.createElement('textarea'); ta.value = txt; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, txt.length);
  let ok = false; try { ok = document.execCommand('copy'); } catch (e) {} ta.remove(); return ok;
}

/* ---------- To-Do-Liste der Werkstatt ---------- */
/* Eingegebene Fahrzeug-ID einem Fahrzeug im Fuhrpark zuordnen (Nummer, Kennzeichen oder Auswahl aus der Liste) */
function todoVehicle(val) {
  const s = String(val || '').trim().toLowerCase(); if (!s) return null;
  return S.vehicles.find(v => (v.code || '').toLowerCase() === s) || S.vehicles.find(v => vehicleLabel(v).toLowerCase() === s)
    || S.vehicles.find(v => (v.kz || '').toLowerCase().replace(/\s+/g, '') === s.replace(/\s+/g, '')) || null;
}
const tdTs = (ts) => new Date(ts || 0).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
const todoVehLabel = (t) => { const v = t.vehId && S.vehicles.find(x => x.id === t.vehId); return v ? vehicleLabel(v) : (t.code || ''); };
const smon = (iso) => { const m = String(iso || '').match(/^(\d{2})(\d{2})-(\d{2})/); return m ? m[3] + '/' + m[2] : ''; };   // MM/JJ
/* Prüfungen (SP, HU, UVV, Tacho) eines Monats – zweiter Reiter der To-Do-Liste */
const PRUEF = [['sp', 'SP'], ['hu', 'HU'], ['uvv', 'UVV'], ['tacho', 'Tachoprüfung']];
function pruefMonth() { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + S.pruefOff);
  return { ym: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'), label: MONATE_LANG[d.getMonth()] + ' ' + d.getFullYear() }; }
/* Abgehakt: je Fahrzeug  sp/hu/uvv/tacho = 'nie' (nicht prüfpflichtig) oder das abgehakte Datum, alle = 'ja' (abgemeldet / nur Hof) */
function skipFor(v) {
  return S.pruefSkip.find(x => x.id === v.id)
    || (v.code ? S.pruefSkip.find(x => x.code && x.code === v.code && !S.vehicles.some(y => y.id === x.id)) : null);   // nach Fuhrpark-Neuimport über die ID
}
function skipState(v, k) {
  const sk = skipFor(v); if (!sk) return '';
  return sk.alle ? 'alle' : sk[k] === 'nie' ? 'nie' : (sk[k] && sk[k] === v[k]) ? 'termin' : '';
}
function pruefItems() {
  const { ym } = pruefMonth(), over = S.pruefOff === 0 && S.pruefOver, out = {}, skipped = [];
  PRUEF.forEach(([k]) => { out[k] = S.vehicles.filter(v => { const d = /^\d{4}-\d{2}/.test(v[k] || '') ? v[k].slice(0, 7) : '';
      if (!d || !(d === ym || (over && d < ym))) return false;
      const st = skipState(v, k); if (st) { skipped.push({ v, k, st }); return false; }
      return true; })
    .sort((a, b) => (a[k] || '').localeCompare(b[k] || '') || deSort(a.code || '', b.code || '')); });
  out._skipped = skipped;
  return out;
}
const pruefCount = () => S.vehicles.length ? PRUEF.reduce((n, [k]) => n + pruefItems()[k].length, 0) : 0;
const PRUEF_LBL = Object.fromEntries([['sp', 'SP'], ['hu', 'HU'], ['uvv', 'UVV'], ['tacho', 'Tachoprüfung']]);
function skipText(sk, k) {
  if (sk.alle) return 'abgemeldet / nur auf dem Hof – keine Prüfungen';
  return sk[k] === 'nie' ? `${PRUEF_LBL[k]} nicht prüfpflichtig` : `${PRUEF_LBL[k]} ${fmtDay(sk[k])} abgehakt`;
}
function openSkipDialog(vid, k) {
  const v = S.vehicles.find(x => x.id === vid); if (!v || !amAdmin()) return;
  const ov = $('setup'), l = PRUEF_LBL[k], sk = skipFor(v) || {};
  ov.innerHTML = `<div class="setup-card dd-card">${cardHead}
    <h3>Abhaken · ${esc(v.code || '')} ${esc(v.typ || '')}</h3>
    <p class="proto-meta">${esc(l)} fällig ${esc(fmtDay(v[k]))}${v.kz ? ' · ' + esc(v.kz) : ''}</p>
    <form id="sk-form" novalidate>
      <label class="sk-opt"><input type="radio" name="sk" value="termin" checked><span><b>Nur diesen Termin abhaken</b><small>Taucht wieder auf, sobald ein neuer ${esc(l)}-Termin eingetragen wird.</small></span></label>
      <label class="sk-opt"><input type="radio" name="sk" value="nie"><span><b>${esc(l)} für dieses Fahrzeug nicht nötig</b><small>Dauerhaft${k === 'tacho' ? ', z. B. Kran als selbstfahrende Arbeitsmaschine nicht tachoprüfungspflichtig' : ''}.</small></span></label>
      <label class="sk-opt"><input type="radio" name="sk" value="alle"><span><b>Fahrzeug abgemeldet / nur auf dem Hof</b><small>Keine Prüfungen dieses Fahrzeugs mehr in der Liste (SP, HU, UVV, Tacho).</small></span></label>
      <div class="o-field"><label for="sk-grund">Grund <small>(optional)</small></label><input id="sk-grund" maxlength="200" autocomplete="off" value="${esc((sk.grund || {})[k] || '')}" placeholder="z. B. abgemeldet seit 03/2026"></div>
      <button class="btn-big sk-go" type="submit">✓ Abhaken</button></form>
    <div class="setup-err" id="sk-err"></div>
    <div class="setup-back"><button class="link-btn" data-sk="close" type="button">Abbrechen</button></div></div>`;
  ov.classList.remove('hidden');
  const close = () => { ov.classList.add('hidden'); ov.onclick = null; ov.onsubmit = null; if (S.view === 'todo') renderTodos(); };
  ov.onclick = (e) => { if (e.target.closest('[data-sk="close"]')) close(); };
  ov.onsubmit = async (e) => {
    e.preventDefault();
    const mode = (ov.querySelector('input[name="sk"]:checked') || {}).value || 'termin', grund = $('sk-grund').value.trim();
    const cur = skipFor(v) || {}, data = { code: v.code || '', von: S.me || '', ts: Date.now(), grund: { ...(cur.grund || {}) } };
    ['sp', 'hu', 'uvv', 'tacho', 'alle'].forEach(f => { data[f] = cur[f] || ''; });
    if (mode === 'alle') { data.alle = 'ja'; data.grund.alle = grund; }
    else { data[k] = mode === 'nie' ? 'nie' : v[k]; data.grund[k] = grund; }
    Object.keys(data.grund).forEach(g => { if (!data.grund[g]) delete data.grund[g]; });
    try { await S.store.savePruefSkip(cur.id && !S.vehicles.some(y => y.id === cur.id) ? cur.id : v.id, data); close(); showToast('Abgehakt'); }
    catch (err) { if (err && err.code === 'permission-denied') { close(); adminRejected(); return; } $('sk-err').textContent = 'Speichern fehlgeschlagen'; }
  };
}
async function unskipPruef(vid, k) {
  const v = S.vehicles.find(x => x.id === vid), sk = v && skipFor(v); if (!sk) return;
  const data = { code: sk.code || '', von: S.me || '', ts: Date.now(), grund: { ...(sk.grund || {}) } };
  ['sp', 'hu', 'uvv', 'tacho', 'alle'].forEach(f => { data[f] = sk[f] || ''; });
  data[k] = ''; delete data.grund[k];
  try {
    if (!['sp', 'hu', 'uvv', 'tacho', 'alle'].some(f => data[f])) await S.store.deletePruefSkip(sk.id);
    else await S.store.savePruefSkip(sk.id, data);
    showToast('Wird wieder angezeigt');
  } catch (err) { if (err && err.code === 'permission-denied') { adminRejected(); return; } showToast('Konnte nicht gespeichert werden'); }
}
function renderPruef() {
  const pane = $('td-pane'); if (!pane) return;
  const { ym, label } = pruefMonth(), items = pruefItems(), total = PRUEF.reduce((n, [k]) => n + items[k].length, 0);
  const row = (v, k) => { const d = v[k], late = d.slice(0, 7) < ym;
    return `<div class="pf-row${late ? ' late' : ''}">
      <button type="button" class="td-veh-link pf-veh" data-act="todo-akte" data-id="${esc(v.id)}" title="Fahrzeugakte öffnen"><b>${esc(v.code || '—')}</b> <span>${esc(v.typ || '')}</span></button>
      <span class="due ${dueState(d)}" title="${late ? 'überfällig' : 'fällig'} · ${esc(fmtDay(d))}">${esc(smon(d))}</span>
      <span class="pf-btns no-print"><button type="button" class="btn-sec pf-edit" data-act="pruef-due" data-id="${esc(v.id)}" data-k="${k}" title="Neuen Termin eintragen" aria-label="Neuen Termin eintragen">📅</button><button type="button" class="btn-sec pf-edit pf-skip" data-act="pruef-skip" data-id="${esc(v.id)}" data-k="${k}" title="Abhaken ohne neuen Termin (abgemeldet, nicht prüfpflichtig …)">✓</button></span></div>`; };
  // dauerhafte Ausnahmen aller Fahrzeuge + in dieser Ansicht abgehakte Termine
  const perm = [], seen = new Set();
  S.vehicles.forEach(v => { const sk = skipFor(v); if (!sk) return;
    if (sk.alle) { perm.push({ v, k: 'alle', sk }); return; }
    PRUEF.forEach(([k]) => { if (sk[k] === 'nie') perm.push({ v, k, sk }); }); });
  const once = items._skipped.filter(x => x.st === 'termin');
  const skRow = ({ v, k, sk }) => { const g = (sk.grund || {})[k];
    return `<div class="pf-row pf-skrow"><button type="button" class="td-veh-link pf-veh" data-act="todo-akte" data-id="${esc(v.id)}"><b>${esc(v.code || '—')}</b> <span>${esc(v.typ || '')}</span></button>
      <span class="pf-sktxt">${esc(skipText(sk, k))}${g ? ` · <i>${esc(g)}</i>` : ''}${sk.von ? ` <small>(${esc(sk.von)})</small>` : ''}</span>
      <button type="button" class="btn-sec pf-edit no-print" data-act="pruef-unskip" data-id="${esc(v.id)}" data-k="${k}" title="Wieder in der Liste anzeigen">↺ Zurück</button></div>`; };
  const skBox = (title, list) => list.length ? `<details class="box td-group pf-skbox no-print"${S.pfOpen && S.pfOpen[title] ? ' open' : ''} data-t="${esc(title)}"><summary class="td-gh"><b>${title}</b><span class="proto-meta">${list.length}</span></summary>${list.map(skRow).join('')}</details>` : '';
  pane.innerHTML = `<div class="td-bar pf-bar">
      <div class="pf-nav"><button type="button" class="btn-sec no-print" data-act="pruef-month" data-d="-1" aria-label="Vormonat">‹</button>
        <b class="pf-month">${esc(label)}</b>
        <button type="button" class="btn-sec no-print" data-act="pruef-month" data-d="1" aria-label="Nächster Monat">›</button>
        ${S.pruefOff ? '<button type="button" class="link-btn no-print" data-act="pruef-month" data-d="0">Heute</button>' : ''}</div>
      ${S.pruefOff === 0 ? `<label class="pf-over no-print"><input type="checkbox" id="pf-over" ${S.pruefOver ? 'checked' : ''}><span>Überfällige aus Vormonaten mit anzeigen</span></label>` : ''}
      <button type="button" class="btn-sec no-print" data-act="pruef-print">🖨 Drucken</button>
    </div>
    <p class="proto-meta no-print">${total ? `${total} offene Prüfung${total === 1 ? '' : 'en'}` : 'Keine offenen Prüfungen'} · Ist eine Prüfung gemacht, über „📅“ den nächsten Termin eintragen. Abgemeldet oder nicht prüfpflichtig: mit „✓“ abhaken.</p>
    <div class="pf-grid">${PRUEF.map(([k, l]) => `<div class="box td-group pf-sec">
      <div class="td-gh"><b>${l}</b><span class="proto-meta">${items[k].length} offen</span></div>
      ${items[k].length ? items[k].map(v => row(v, k)).join('') : `<div class="empty-note pf-empty">Keine ${l} fällig. 👍</div>`}</div>`).join('')}</div>
    <div class="pf-grid">${skBox('Abgehakt in dieser Ansicht', once.map(x => ({ ...x, sk: skipFor(x.v) })))}${skBox('Dauerhaft ausgenommen', perm)}</div>`;
}
function renderTodos() {
  const box = $('view-todo'); if (!box) return;
  const tabs = `<div class="td-bar td-tabs no-print"><div class="seg" id="td-tabs">
      <button type="button" data-tab="todos" class="${S.todoTab === 'todos' ? 'on' : ''}">To-Dos <span>${S.todos.filter(t => !t.done).length}</span></button>
      <button type="button" data-tab="pruef" class="${S.todoTab === 'pruef' ? 'on' : ''}">Prüfungen ${esc(MONATE_LANG[new Date().getMonth()])} <span>${S.pruefOff === 0 ? pruefCount() : ''}</span></button></div></div>`;
  if (S.todoTab === 'pruef') {
    box.innerHTML = tabs + '<div id="td-pane"></div>'; renderPruef(); return;
  }
  // Eingabe bleibt stehen, nur die Liste wird bei Änderungen neu gezeichnet
  if (!box.querySelector('#td-list')) {
    box.innerHTML = tabs + `<div class="box td-new no-print">
        <div class="td-in">
          <div class="o-field td-veh"><label>Fahrzeug-ID <small>(leer = allgemein)</small></label>
            <input id="td-veh" list="td-vehs" autocomplete="off" placeholder="z. B. 243"><datalist id="td-vehs"></datalist></div>
          <div class="o-field td-txt"><label>Was ist zu tun?</label>
            <div class="bc-wrap"><textarea id="td-text" rows="2" placeholder="z. B. Spiegel rechts tauschen, Öl nachfüllen …"></textarea>
            ${SpeechRec ? '<button class="scan-btn sm mic-btn" data-act="todo-dict" type="button" title="Diktieren">🎤</button>' : ''}</div></div>
        </div>
        <div class="td-add-row"><span class="proto-meta" id="td-hint"></span><button class="btn-big td-btn" data-act="todo-add" type="button">+ Eintragen</button></div>
      </div>
      <div class="td-bar no-print">
        <div class="seg" id="td-filter">${[['offen', 'Offen'], ['erledigt', 'Erledigt'], ['alle', 'Alle']].map(([k, l]) => `<button type="button" data-f="${k}">${l} <span></span></button>`).join('')}</div>
        <input id="td-q" type="search" placeholder="Suchen …" value="${esc(S.todoQ)}">
      </div>
      <div id="td-list"></div>`;
  }
  $('td-vehs').innerHTML = S.vehicles.filter(v => v.code).slice().sort((a, b) => deSort(a.code, b.code)).map(v => `<option value="${esc(v.code)}">${esc(vehicleLabel(v))}</option>`).join('');
  updateTodoHint(); renderTodoList();
}
function updateTodoHint() {
  const h = $('td-hint'), el = $('td-veh'); if (!h || !el) return;
  const val = el.value.trim(), v = todoVehicle(val);
  h.textContent = !val ? 'Allgemein (kein Fahrzeug)' : v ? '✓ ' + vehicleLabel(v) : 'Nicht im Fuhrpark – wird so übernommen';
}
function renderTodoList(force) {
  const list = $('td-list'); if (!list) return;
  if (!force && S.todoEditId && list.querySelector('.td-item.editing') && list.contains(document.activeElement)) return;   // gerade am Bearbeiten → nicht stören
  const open = S.todos.filter(t => !t.done).length, done = S.todos.length - open;
  const tc = document.querySelector('#td-tabs [data-tab="todos"] span'); if (tc) tc.textContent = open;
  document.querySelectorAll('#td-filter button').forEach(b => { b.classList.toggle('on', b.dataset.f === S.todoFilter);
    b.querySelector('span').textContent = b.dataset.f === 'offen' ? open : b.dataset.f === 'erledigt' ? done : S.todos.length; });
  if (S.todoError) { list.innerHTML = `<div class="empty-note">${S.todoError === 'rules' ? 'Die To-Do-Liste wird gerade freigeschaltet – bitte in ein paar Minuten neu laden.' : 'To-Do-Liste konnte nicht geladen werden.'}</div>`; return; }
  const q = S.todoQ.trim().toLowerCase();
  const items = S.todos.filter(t => (S.todoFilter === 'alle' || (S.todoFilter === 'erledigt') === !!t.done)
    && (!q || (t.text + ' ' + todoVehLabel(t) + ' ' + (t.von || '')).toLowerCase().includes(q)));
  if (!items.length) { list.innerHTML = `<div class="empty-note">${q ? 'Nichts gefunden.' : S.todoFilter === 'erledigt' ? 'Noch nichts erledigt.' : 'Keine offenen Punkte. 👍'}</div>`; return; }
  const groups = new Map();
  items.forEach(t => { const k = t.vehId || (t.code ? 'c:' + t.code.toLowerCase() : ''); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t); });
  const keys = [...groups.keys()].sort((a, b) => a === '' ? 1 : b === '' ? -1 : deSort(todoVehLabel(groups.get(a)[0]), todoVehLabel(groups.get(b)[0])));
  list.innerHTML = keys.map(k => { const g = groups.get(k), v = g[0].vehId && S.vehicles.find(x => x.id === g[0].vehId);
    g.sort((a, b) => (a.done - b.done) || (a.ts - b.ts));
    return `<div class="box td-group"><div class="td-gh">${k === '' ? '<b>Allgemein</b>' : v ? `<button type="button" class="td-veh-link" data-act="todo-akte" data-id="${esc(v.id)}" title="Fahrzeugakte öffnen"><b>${esc(v.code || '')}</b> ${esc(v.typ || '')}</button>` : `<b>${esc(g[0].code)}</b>`}
      <span class="proto-meta">${g.filter(t => !t.done).length} offen</span></div>
      ${g.map(todoItem).join('')}</div>`; }).join('');
}
function todoItem(t) {
  const mine = t.uid === S.store.uid, canDel = amAdmin() || mine;
  if (S.todoEditId === t.id) return `<div class="td-item editing" data-id="${esc(t.id)}">
      <div class="td-edit"><input class="td-e-veh" list="td-vehs" value="${esc(t.code || '')}" placeholder="Fahrzeug-ID (leer = allgemein)" autocomplete="off">
        <textarea class="td-e-text" rows="3">${esc(t.text)}</textarea>
        <div class="td-add-row"><button class="btn-sec" data-act="todo-edit-cancel" type="button">Abbrechen</button><button class="btn-big td-btn" data-act="todo-edit-save" data-id="${esc(t.id)}" type="button">Speichern</button></div></div></div>`;
  return `<div class="td-item${t.done ? ' done' : ''}" data-id="${esc(t.id)}">
    <label class="td-chk"><input type="checkbox" data-act="todo-toggle" data-id="${esc(t.id)}" ${t.done ? 'checked' : ''} aria-label="Erledigt"></label>
    <div class="td-body"><div class="td-text">${esc(t.text)}</div>
      <div class="td-meta">${esc(t.von || '')} · ${esc(tdTs(t.ts))}${t.done ? ` · <span class="td-ok">erledigt${t.doneVon ? ' von ' + esc(t.doneVon) : ''}${t.doneTs ? ' ' + esc(tdTs(t.doneTs)) : ''}</span>` : ''}${t._pending ? ' · <i>wird gespeichert …</i>' : ''}</div></div>
    <div class="td-acts no-print"><button class="btn-del-row" data-act="todo-edit" data-id="${esc(t.id)}" title="Bearbeiten" type="button">✎</button>
      ${canDel ? `<button class="btn-del-row" data-act="todo-del" data-id="${esc(t.id)}" title="Löschen" type="button">✕</button>` : ''}</div></div>`;
}
const todoData = (t) => ({ text: t.text, code: t.code || '', vehId: t.vehId || '', done: !!t.done, von: t.von || '', uid: t.uid, ts: t.ts,
  doneVon: t.doneVon || '', doneTs: t.doneTs || 0, editVon: t.editVon || '' });
async function addTodo() {
  const te = $('td-text'), ve = $('td-veh'), text = te.value.trim();
  if (!text) { showToast('Bitte eintragen, was zu tun ist'); te.focus(); return; }
  const val = ve.value.trim(), v = todoVehicle(val);
  const t = { text, code: v ? (v.code || val) : val, vehId: v ? v.id : '', done: false, von: S.me || '', uid: S.store.uid, ts: Date.now() };
  te.value = ''; ve.value = ''; updateTodoHint();   // beide Felder leeren – nächster Eintrag kann ein anderes Fahrzeug sein
  if (S.todoFilter === 'erledigt') S.todoFilter = 'offen';
  try { await S.store.saveTodo(S.store.newTodoId(), todoData(t)); showToast('Eingetragen'); ve.focus(); }
  catch (e) { te.value = text; ve.value = val; updateTodoHint(); showToast('Konnte nicht gespeichert werden'); te.focus(); }
}
function saveTodoPatch(id, patch) {
  const t = S.todos.find(x => x.id === id); if (!t) return Promise.resolve();
  return S.store.saveTodo(id, todoData({ ...t, ...patch })).catch(() => showToast('Konnte nicht gespeichert werden'));
}
/* Offene To-Dos in der Fahrzeugakte */
function renderAkteTodos() {
  const el = $('ak-todos'); if (!el || !S.openVehId) return;
  if (!amAdmin()) { el.innerHTML = ''; return; }
  const v = S.vehicles.find(x => x.id === S.openVehId);
  const l = S.todos.filter(t => !t.done && (t.vehId === S.openVehId || (!t.vehId && v && t.code && t.code.toLowerCase() === (v.code || '').toLowerCase())));
  el.innerHTML = l.length ? `<div class="ak-todo"><b>📝 ${l.length} offene${l.length === 1 ? 's' : ''} To-Do${l.length === 1 ? '' : 's'}:</b> ${l.slice(0, 4).map(t => esc(t.text.split('\n')[0])).join(' · ')}${l.length > 4 ? ' …' : ''}
    <button class="btn-sec" data-act="todo-open-veh" type="button">Zur To-Do-Liste</button></div>` : '';
}

/* ---------- Lager-Statistik (nur SE/KÖ) ---------- */
const euro0 = (v) => (Math.round(v) || 0).toLocaleString('de-DE') + ' €';
const euroShort = (v) => Math.abs(v) >= 1000 ? (v / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' T€' : Math.round(v) + ' €';
async function loadLagerStats() {
  S.lstats = { loading: true };
  try {
    const lists = await Promise.all(S.articles.map(a => S.store.getBookings(a.id).catch(() => [])));
    S.lstats = { bookings: lists.flat(), at: Date.now() };
  } catch (e) { S.lstats = { error: (e && e.message) || 'Laden fehlgeschlagen' }; }
  if (S.view === 'lstats') renderLagerStats();
}
/* Fahrzeug zu einer Buchung: gespeichert, über den Auftrag oder über eine ID im Verwendungszweck */
function bookingVehicle(b) {
  if (b.vehId) { const v = S.vehicles.find(x => x.id === b.vehId); if (v) return v; }
  let o = b.oid ? S.orders.find(x => x.id === b.oid) : null;
  if (!o) { const m = String(b.grund || '').match(/Auftrag\s+(\S+)/); if (m) o = S.orders.find(x => x.nr === m[1]); }
  if (o) { const v = orderVehicle(o); if (v) return v; }
  const g = ' ' + String(b.grund || '').toLowerCase() + ' ';
  return S.vehicles.find(v => v.code && v.code.length >= 2 && new RegExp('[^0-9a-z]' + v.code.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^0-9a-z]').test(g)) || null;
}
function renderLagerStats() {
  const box = $('view-lstats'); if (!box || !amAdmin()) return;
  if (!S.lstats) { box.innerHTML = '<div class="empty-note">Buchungen werden geladen …</div>'; loadLagerStats(); return; }
  if (S.lstats.loading) { box.innerHTML = '<div class="empty-note">Buchungen werden geladen …</div>'; return; }
  if (S.lstats.error) { box.innerHTML = `<div class="empty-note">${esc(S.lstats.error)}<br><button class="btn-sec" data-act="lstats-reload" type="button">Nochmal</button></div>`; return; }
  const now = new Date(), art = new Map(S.articles.map(a => [a.id, a]));
  const price = (b) => { const p = Number(b.preis); return p > 0 ? p : num((art.get(b.aid) || {}).preis); };
  const isReturn = (b) => b.typ === 'Zulauf' && (b.oid || /^Rückgabe/i.test(b.grund || ''));
  // Verbrauch (+) bzw. Rückgabe (−) in €, Wareneingang, Korrektur
  const rows = S.lstats.bookings.map(b => {
    const m = num(b.menge), p = price(b), a = art.get(b.aid) || {};
    return { b, a, t: Number(b.ts) || 0, qty: m, use: b.typ === 'Entnahme' ? m * p : isReturn(b) ? -m * p : 0, useQty: b.typ === 'Entnahme' ? m : isReturn(b) ? -m : 0,
      inn: b.typ === 'Zulauf' && !isReturn(b) ? m * p : 0, cor: b.typ === 'Korrektur' ? m * p : 0 };
  });
  const sum = (from, to, k) => rows.filter(r => r.t >= from && r.t < to).reduce((s, r) => s + r[k], 0);
  const ws = weekStart(now).getTime(), ms = new Date(now.getFullYear(), now.getMonth(), 1).getTime(), ys = new Date(now.getFullYear(), 0, 1).getTime(), end = Date.now() + 864e5;
  const pms = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime(), pys = new Date(now.getFullYear() - 1, 0, 1).getTime();
  const lagerwert = S.articles.reduce((s, a) => s + num(a.bestand) * num(a.preis), 0);
  const leer = S.articles.filter(a => artStatus(a) === 'leer').length, low = S.articles.filter(a => artStatus(a) === 'niedrig').length;
  const years = [...new Set([now.getFullYear(), ...rows.map(r => new Date(r.t).getFullYear())])].filter(y => y > 2000).sort((a, b) => b - a);
  const year = S.lstatsYear && years.includes(S.lstatsYear) ? S.lstatsYear : now.getFullYear();
  const y0 = new Date(year, 0, 1).getTime(), y1 = new Date(year + 1, 0, 1).getTime(), yr = rows.filter(r => r.t >= y0 && r.t < y1);
  const monthly = (k) => MONATE.map((l, i) => { const s = new Date(year, i, 1).getTime(), e = new Date(year, i + 1, 1).getTime(); const v = Math.max(0, sum(s, e, k)); return { l, title: `${l} ${year}`, v, tip: euro0(v) }; });
  const group = (keyFn, labelFn) => { const mp = new Map(); yr.forEach(r => { if (!r.use) return; const k = keyFn(r); const g = mp.get(k) || { label: labelFn(r), eur: 0, n: 0, arts: new Map() }; g.eur += r.use; if (r.b.typ === 'Entnahme') g.n++; g.arts.set(r.a.name || '?', (g.arts.get(r.a.name || '?') || 0) + r.use); mp.set(k, g); });
    return [...mp.values()].filter(g => Math.abs(g.eur) > 0.005).sort((a, b) => b.eur - a.eur); };
  const byVeh = group(r => { const v = bookingVehicle(r.b); return v ? v.id : '—'; }, r => { const v = bookingVehicle(r.b); return v ? vehicleLabel(v) : 'ohne Fahrzeug'; });
  const byKat = group(r => r.a.kat || '—', r => r.a.kat || 'ohne Kategorie');
  const byOrt = group(r => r.a.lagerort || '—', r => r.a.lagerort || 'ohne Lagerort');
  const topMap = new Map(); yr.forEach(r => { if (!r.use) return; const t = topMap.get(r.b.aid) || { a: r.a, eur: 0, qty: 0 }; t.eur += r.use; t.qty += r.useQty; topMap.set(r.b.aid, t); });
  const top = [...topMap.values()].filter(t => t.eur > 0).sort((a, b) => b.eur - a.eur).slice(0, 10);
  const lastMove = new Map(); rows.forEach(r => { if (r.t > (lastMove.get(r.b.aid) || 0)) lastMove.set(r.b.aid, r.t); });
  const halfYear = Date.now() - 182 * 864e5;
  const shelf = S.articles.filter(a => num(a.bestand) > 0 && (lastMove.get(a.id) || 0) < halfYear).map(a => ({ a, last: lastMove.get(a.id) || 0, wert: num(a.bestand) * num(a.preis) })).sort((x, y) => y.wert - x.wert);
  const cors = yr.filter(r => r.b.typ === 'Korrektur' && r.qty !== 0), corSum = cors.reduce((s, r) => s + r.cor, 0);
  const tile = (l, v, sub, cls = '') => `<div class="sc-tile ${cls}"><label>${l}</label><b>${v}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
  const gTable = (title, list, col) => `<div class="box"><div class="sec-title"><div class="title-left"><span>${title} ${year}</span></div></div>
    ${list.length ? (() => { const mx = Math.max(...list.map(g => g.eur), 1); return `<table class="service-table sc-table"><thead><tr><th>${col}</th><th>Verbrauch</th><th>Entnahmen</th><th>Meistverbraucht</th></tr></thead>
      <tbody>${list.slice(0, 25).map(g => { const t = [...g.arts.entries()].sort((a, b) => b[1] - a[1])[0]; return `<tr><td data-l="${col}"><b>${esc(g.label)}</b></td>
        <td data-l="Verbrauch"><span class="sc-inbar"><span style="width:${Math.max(0, Math.round(g.eur / mx * 100))}%"></span></span><b class="mono">${esc(euro0(g.eur))}</b></td>
        <td data-l="Entnahmen" class="mono">${g.n}</td><td data-l="Meistverbraucht">${t ? esc(t[0]) : '—'}</td></tr>`; }).join('')}</tbody></table>`; })()
      : '<p class="proto-meta">Keine Entnahmen in diesem Jahr.</p>'}</div>`;
  const noPrice = S.articles.filter(a => !num(a.preis)).length;
  box.innerHTML = `
    <div class="proto-banner no-print"><span class="proto-meta">Werte = Menge × Einzelpreis. Ab jetzt wird der Preis bei jeder Buchung gespeichert; ältere Buchungen rechnen mit dem heutigen Preis.${noPrice ? ` <b>${noPrice} Artikel ohne Preis</b> zählen mit 0 €.` : ''}</span>
      <div class="actions"><button class="btn-sec" data-act="lstats-reload" type="button">↻ Aktualisieren</button></div></div>
    <div class="sc-tiles">
      ${tile('Verbrauch diese Woche', euro0(sum(ws, end, 'use')), 'Vorwoche ' + euro0(sum(ws - 7 * 864e5, ws, 'use')))}
      ${tile('Verbrauch dieser Monat', euro0(sum(ms, end, 'use')), MONATE[now.getMonth()] + ' · Vormonat ' + euro0(sum(pms, ms, 'use')))}
      ${tile('Verbrauch dieses Jahr', euro0(sum(ys, end, 'use')), now.getFullYear() + ' · Vorjahr ' + euro0(sum(pys, ys, 'use')))}
      ${tile('Wareneingang', euro0(sum(ms, end, 'inn')), 'Monat · Jahr ' + euro0(sum(ys, end, 'inn')))}
      ${tile('Lagerwert', euro0(lagerwert), `${S.articles.length} Artikel · ${leer} leer · ${low} nachbestellen`)}
    </div>
    <div class="box"><div class="sec-title"><div class="title-left"><span>Verbrauch je Monat</span></div>
      <select id="ls-year" class="sc-year" aria-label="Jahr">${years.map(y => `<option ${y === year ? 'selected' : ''}>${y}</option>`).join('')}</select></div>
      ${barChart(monthly('use'), { label: 'Verbrauch', highlight: year === now.getFullYear() ? now.getMonth() : -1, fmt: euroShort })}
      <p class="proto-meta">${year}: Verbrauch ${esc(euro0(yr.reduce((s, r) => s + r.use, 0)))} · Wareneingang ${esc(euro0(yr.reduce((s, r) => s + r.inn, 0)))}</p></div>
    <div class="box"><div class="sec-title"><div class="title-left"><span>Wareneingang je Monat</span></div><span class="proto-meta">${year}</span></div>
      ${barChart(monthly('inn'), { label: 'Wareneingang', highlight: year === now.getFullYear() ? now.getMonth() : -1, fmt: euroShort })}</div>
    ${gTable('Verbrauch je Fahrzeug', byVeh, 'Fahrzeug')}
    <div class="sc-two">${gTable('Je Kategorie', byKat, 'Kategorie')}${gTable('Je Lagerort', byOrt, 'Lagerort')}</div>
    <div class="box"><div class="sec-title"><div class="title-left"><span>Top 10 Artikel nach Verbrauch ${year}</span></div></div>
      ${top.length ? `<table class="service-table sc-table"><thead><tr><th>#</th><th>Artikel</th><th>Menge</th><th>Verbrauch</th></tr></thead>
      <tbody>${top.map((t, i) => `<tr class="sc-arow" data-aid="${esc(t.a.id || '')}"><td data-l="#" class="mono">${i + 1}</td><td data-l="Artikel"><b>${esc(t.a.name || '?')}</b><small> ${esc(t.a.sku || '')}</small></td>
        <td data-l="Menge" class="mono">${esc(fmtNum(t.qty))} ${esc(t.a.einheit || '')}</td><td data-l="Verbrauch" class="mono"><b>${esc(euro0(t.eur))}</b></td></tr>`).join('')}</tbody></table>`
      : '<p class="proto-meta">Keine Entnahmen in diesem Jahr.</p>'}</div>
    <div class="box"><div class="sec-title"><div class="title-left"><span>Ladenhüter</span></div><span class="proto-meta">Bestand, seit über 6 Monaten nicht bewegt</span></div>
      ${shelf.length ? `<table class="service-table sc-table"><thead><tr><th>Artikel</th><th>Lagerort</th><th>Bestand</th><th>Wert</th><th>Letzte Bewegung</th></tr></thead>
      <tbody>${shelf.slice(0, 30).map(x => `<tr class="sc-arow" data-aid="${esc(x.a.id)}"><td data-l="Artikel"><b>${esc(x.a.name)}</b></td><td data-l="Lagerort">${esc(x.a.lagerort || '—')}</td>
        <td data-l="Bestand" class="mono">${esc(fmtNum(x.a.bestand))} ${esc(x.a.einheit || '')}</td><td data-l="Wert" class="mono">${esc(euro0(x.wert))}</td>
        <td data-l="Letzte Bewegung">${x.last ? esc(new Date(x.last).toLocaleDateString('de-DE')) : 'nie gebucht'}</td></tr>`).join('')}</tbody></table>
      <p class="proto-meta">Darin gebunden: <b>${esc(euro0(shelf.reduce((s, x) => s + x.wert, 0)))}</b></p>` : '<p class="proto-meta">Keine Ladenhüter – alles mit Bestand wurde in den letzten 6 Monaten bewegt.</p>'}</div>
    <div class="box"><div class="sec-title"><div class="title-left"><span>Inventur-Differenzen ${year}</span></div>
      <span class="sc-cor ${corSum < 0 ? 'neg' : corSum > 0 ? 'pos' : ''}">${corSum > 0 ? '+' : ''}${esc(euro0(corSum))}</span></div>
      ${cors.length ? `<table class="service-table sc-table"><thead><tr><th>Datum</th><th>Artikel</th><th>Differenz</th><th>Wert</th><th>Wer</th></tr></thead>
      <tbody>${cors.sort((a, b) => b.t - a.t).slice(0, 30).map(r => `<tr><td data-l="Datum">${esc(new Date(r.t).toLocaleDateString('de-DE'))}</td><td data-l="Artikel"><b>${esc(r.a.name || '?')}</b></td>
        <td data-l="Differenz" class="mono">${r.qty > 0 ? '+' : ''}${esc(fmtNum(r.qty))} ${esc(r.a.einheit || '')}</td><td data-l="Wert" class="mono">${r.cor > 0 ? '+' : ''}${esc(euro0(r.cor))}</td><td data-l="Wer">${esc(r.b.von || '')}</td></tr>`).join('')}</tbody></table>
      <p class="proto-meta">Minus = weniger gezählt als gebucht (Schwund), Plus = mehr gezählt.</p>` : '<p class="proto-meta">Keine Inventur-Korrekturen in diesem Jahr.</p>'}</div>`;
}

/* ---------- Serviceliste zum Auftrag ---------- */
/* Fahrzeuggruppe (Fuhrpark) → Kategorie der Serviceliste */
const GROUP_CAT = { krane: 'Kran', ladekrane: 'Ladekran', zugmaschinen: 'LKW', bf3: 'BF3', pkw: 'PKW' };
const orderVehicle = (o) => S.vehicles.find(v => v.id === o.vehId) || (o.code ? S.vehicles.find(v => v.code === o.code) : null) || null;
const catForVehicle = (v) => v ? GROUP_CAT[String(v.gruppe || '').toLowerCase()] || null : null;
const draftHasData = (d) => !!(d && ((d.header && String(d.header.fId || '').trim()) || Object.keys(d.status || {}).length || Object.values(d.notes || {}).some(Boolean)));
/* Laufende (noch nicht abgeschlossene) Servicelisten dieses Geräts zu einem Auftrag */
const draftsForOrder = (oid) => CATEGORIES.filter(c => { const d = c === S.cat ? draft : loadDraft(c); return d.header && d.header.orderId === oid; });
function renderOrderService() {
  const o = S.orderEdit, box = $('o-svc'); if (!box || !o) return;
  const locked = orderLocked(o);
  const running = draftsForOrder(o.id).filter(c => !o.svc.some(x => x.cat === c && x.ts >= ((c === S.cat ? draft : loadDraft(c)).svcTs || 0)));
  const cat = catForVehicle(orderVehicle(o));
  const btn = $('o-svc-btn'); if (btn) btn.textContent = '📋 Serviceliste hinzufügen' + (cat ? ` (${cat})` : '');
  const rows = o.svc.map((x, i) => { const st = protoStats(buildProtocolFrom(x.cat, x.draft)); return `<div class="o-svc-item">
      <button type="button" class="o-svc-row" data-act="order-svc-open" data-idx="${i}">
        ${st.open ? `<span class="badge bad">${st.open} n.i.O.</span>` : `<span class="badge ok">${st.ok + st.fixed}/${st.total} i.O.</span>`}
        <b>Serviceliste ${esc(x.cat)}</b>
        <small>${x.protoId ? 'mit Auftragsabschluss in Archiv und Fahrzeug-Historie übernommen' : 'im Auftrag gespeichert'} · ${esc(x.von || '')} · ${esc(new Date(x.ts || 0).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }))}</small>
      </button>${locked ? '' : `<button class="btn-del-row no-print" data-act="order-svc-del" data-idx="${i}" title="Aus dem Auftrag entfernen">✕</button>`}</div>`; }).join('');
  const runs = running.map(c => `<div class="o-svc-item"><button type="button" class="o-svc-row" data-act="order-open-draft" data-cat="${esc(c)}">
      <span class="badge pend">in Arbeit</span><b>Serviceliste ${esc(c)}</b><small>auf diesem Gerät, noch nicht zum Auftrag hinzugefügt – weiter ausfüllen</small></button></div>`).join('');
  renderOrderSvcPrint(); printEmpty(box, !o.svc.length);
  box.innerHTML = (rows || runs) ? `<div class="o-svc-list">${runs}${rows}</div>`
    : `<p class="proto-meta">Noch keine Serviceliste zu diesem Auftrag.${cat ? '' : ' Für die Fahrzeuggruppe gibt es keine feste Liste – die Kategorie wird beim Hinzufügen gewählt.'}</p>`;
}
/* Druck: Servicelisten des Auftrags jeweils auf einer neuen Seite hinter dem Auftrag */
function renderOrderSvcPrint() {
  const o = S.orderEdit, box = $('o-svc-print'); if (!box || !o) return;
  const mark = (v) => `<span class="sp-box">${v ? '✓' : ''}</span>`;
  box.innerHTML = o.svc.map(x => {
    const p = buildProtocolFrom(x.cat, x.draft, x.von), h = p.header || {};
    const f = (l, v) => `<div class="sp-f"><label>${l}</label><b>${esc(v || '')}</b></div>`;
    return `<section class="sp-page">
      <div class="sp-head"><h2>Serviceliste ${esc(x.cat)}</h2><span>zu Auftrag ${esc(o.nr)}</span></div>
      <div class="sp-fields">${f('ID / Fahrzeug', h.fId)}${f('Kennzeichen', [h.kz, h.werk ? 'Werk-Nr. ' + h.werk : ''].filter(Boolean).join(' · '))}
        ${f('Km-Stand', h.fKm)}${f('Std. OW', h.fOw)}${f('Std. UW', h.fUw)}${f('Datum', fmtDay(h.fDate))}</div>
      ${(p.groups || []).map(g => `<div class="sp-group"><h3>${esc(g.title)}</h3>${g.items.length ? `<table class="sp-table">
        <thead><tr><th>Prüfpunkt / Arbeitsschritt</th><th>Bemerkung / Zusatz</th><th>i.O.</th><th>n.i.O.</th><th>behoben</th></tr></thead>
        <tbody>${g.items.map(i => `<tr><td>${esc(i.text)}</td><td>${esc(i.note)}</td><td class="c">${mark(i.io)}</td><td class="c">${mark(i.nio)}</td><td class="c">${mark(i.beh)}</td></tr>`).join('')}</tbody>
      </table>` : ''}</div>`).join('')}
      <div class="sp-crew"><label>Prüfer / Monteure</label> ${esc((p.monteure || []).map(monteurLabel).join(', ') || '—')}</div>
    </section>`;
  }).join('');
}
/* Serviceliste aus dem Auftrag öffnen (zum Weiterbearbeiten bzw. Ansehen) */
async function openOrderSvc(idx) {
  const o = S.orderEdit; const x = o && o.svc[idx]; if (!x) return;
  if (orderLocked(o)) {                       // abgeschlossen: nur ansehen
    if (x.protoId && S.protocols.some(p => p.id === x.protoId)) { flushOrderSave(); S.openId = x.protoId; S.view = 'protocol'; render(); window.scrollTo(0, 0); }
    else showToast('Der Auftrag ist abgeschlossen – ändern können nur SE und KÖ');
    return;
  }
  const cur = x.cat === S.cat ? draft : loadDraft(x.cat);
  if (draftHasData(cur) && !(cur.header && cur.header.orderId === o.id)
      && !(await confirmModal(`In der Serviceliste ${x.cat} sind auf diesem Gerät noch andere Eingaben${cur.header.fId ? ` („${cur.header.fId}“)` : ''}. Verwerfen und die Liste aus dem Auftrag öffnen?`, 'Öffnen'))) return;
  const d = JSON.parse(JSON.stringify(x.draft)); d.svcTs = x.ts;
  lsSet(draftKey(x.cat), JSON.stringify(d));
  openOrderDraft(x.cat);
}
/* „✓ Zum Auftrag hinzufügen“: laufende Serviceliste im Auftrag speichern (für alle Geräte sichtbar) */
/* Laufende Serviceliste in den Auftrag schreiben (für alle Geräte). Wird bei jeder Änderung
   automatisch kurz verzögert aufgerufen – Haken bleiben also erhalten, auch ohne „Zum Auftrag hinzufügen“. */
function storeDraftInOrder(quiet) {
  const oid = draft.header && draft.header.orderId;
  // immer vom neuesten Stand des Auftrags ausgehen (andere Geräte ändern ihn evtl. gleichzeitig)
  const base = oid && (S.orders.find(x => x.id === oid) || (S.orderEdit && S.orderEdit.id === oid ? S.orderEdit : null));
  if (!base) { if (!quiet) showToast('Der Auftrag wurde nicht gefunden'); return null; }
  const o = normalizeOrder(base);
  if (orderLocked(o)) { if (!quiet) showToast('Der Auftrag ist abgeschlossen – ändern können nur SE und KÖ'); return null; }
  const { svcTs, ...clean } = JSON.parse(JSON.stringify(draft));
  const i = o.svc.findIndex(x => x.cat === S.cat);
  const entry = { ...(i >= 0 ? o.svc[i] : {}), cat: S.cat, draft: clean, von: S.me || '', ts: Date.now() };   // protoId u. ä. behalten
  if (i >= 0) o.svc[i] = entry; else o.svc.push(entry);
  const data = pickOrder(o); data.rows = o.rows.map(r => ({ id: r.id, text: r.text || '', mat: r.mat || '', h: r.h || '', done: !!r.done }));
  const local = S.orders.find(x => x.id === oid); if (local) local.svc = o.svc;
  if (S.orderEdit && S.orderEdit.id === oid) S.orderEdit.svc = o.svc;
  S.store.saveOrder(oid, data, S.me).catch((err) => showToast(err && err.code === 'permission-denied' ? 'Nicht gespeichert – der Auftrag ist abgeschlossen' : 'Serviceliste konnte nicht im Auftrag gespeichert werden'));
  draft.svcTs = entry.ts; lsSet(draftKey(S.cat), JSON.stringify(draft));
  // war diese Liste vorher als freie Liste veröffentlicht → dort entfernen
  if (S.running.some(x => x.cat === S.cat && String(x.id).startsWith(S.store.myRunningPrefix))) S.store.deleteRunning(S.cat).catch(() => {});
  return { o, entry };
}
let svcSyncTimer = null;
function scheduleSvcSync() { clearTimeout(svcSyncTimer); svcSyncTimer = setTimeout(() => { svcSyncTimer = null; storeDraftInOrder(true); }, 400); }
/* Freie (nicht an einen Auftrag gebundene) Liste dieses Geräts live veröffentlichen bzw. entfernen */
let runPubTimer = null, runPubCat = null;
function scheduleRunningPublish() {
  if (!S.store || !S.store.publishRunning) return;
  runPubCat = S.cat;
  clearTimeout(runPubTimer); runPubTimer = setTimeout(publishRunningNow, 600);
}
function publishRunningNow() {
  clearTimeout(runPubTimer); runPubTimer = null;
  const cat = runPubCat || S.cat; const d = cat === S.cat ? draft : loadDraft(cat);
  if (d.header && d.header.orderId) return;
  if (draftHasData(d)) { const { svcTs, ...clean } = d; S.store.publishRunning(cat, { draft: clean, von: S.me || '', fId: (d.header && d.header.fId) || '' }).catch(() => {}); }
  else if (S.running.some(x => x.cat === cat && String(x.id).startsWith(S.store.myRunningPrefix))) S.store.deleteRunning(cat).catch(() => {});
}
function flushSvcSync() { if (svcSyncTimer) { clearTimeout(svcSyncTimer); svcSyncTimer = null; storeDraftInOrder(true); } }
/* Änderungen anderer Geräte an der gerade offenen Auftrags-Serviceliste übernehmen (live) */
function applyRemoteSvc() {
  const oid = draft.header && draft.header.orderId; const o = oid && S.orders.find(x => x.id === oid);
  const e = o && (o.svc || []).find(x => x.cat === S.cat);
  if (!e || !(e.ts > (draft.svcTs || 0)) || svcSyncTimer) return;            // eigene Änderung unterwegs → die gewinnt
  const ae = document.activeElement;
  const typing = ae && (ae.isContentEditable || ae.tagName === 'TEXTAREA' || (ae.tagName === 'INPUT' && !/^(checkbox|radio|button)$/i.test(ae.type)));
  if (typing && ($('groups-container').contains(ae) || $('cards').contains(ae))) { S.svcRemotePending = true; return; }   // nur beim Schreiben warten
  S.svcRemotePending = false;
  draft = { ...emptyDraft(), ...JSON.parse(JSON.stringify(e.draft)), svcTs: e.ts };
  lsSet(draftKey(S.cat), JSON.stringify(draft));
  renderFill(); applyHeader(draft.header); renderMonteure(); renderOrderLink();
  if (e.von && e.von !== S.me) showLiveHint(`aktualisiert von ${e.von}`);
}
let liveHintTimer = null;
function showLiveHint(t) {
  const el = $('order-link'); if (!el) return;
  let h = el.querySelector('.live-hint'); if (!h) { h = document.createElement('span'); h.className = 'live-hint'; el.appendChild(h); }
  h.textContent = '● ' + t; h.classList.add('on'); clearTimeout(liveHintTimer); liveHintTimer = setTimeout(() => h.classList.remove('on'), 4000);
}

/* ---------- Live-Übersicht: alle laufenden Servicelisten mit Fortschritt ---------- */
function draftProgress(cat, d) {
  const p = buildProtocolFrom(cat, d); let total = 0, done = 0, open = 0;
  (p.groups || []).forEach(g => g.items.forEach(i => { total++; if (i.io || i.nio || i.beh) done++; if (i.nio && !i.beh) open++; }));
  return { total, done, open, pct: total ? Math.round(done / total * 100) : 0 };
}
const agoText = (ts) => { const m = Math.round((Date.now() - (ts || 0)) / 60000);
  return m < 1 ? 'gerade eben' : m < 60 ? `vor ${m} Min.` : m < 1440 ? `vor ${Math.round(m / 60)} Std.` : new Date(ts).toLocaleDateString('de-DE'); };
function liveEntries() {
  const out = [];
  S.orders.filter(o => o.status !== 'fertig').forEach(o => (o.svc || []).forEach((x, i) => out.push({ kind: 'order', key: 'o:' + o.id + ':' + x.cat, cat: x.cat, draft: x.draft, von: x.von, ts: x.ts, oid: o.id, nr: o.nr, idx: i })));
  S.running.forEach(r => out.push({ kind: 'run', key: 'r:' + r.id, id: r.id, cat: r.cat, draft: r.draft || {}, von: r.von, ts: r.ts, mine: String(r.id).startsWith(S.store.myRunningPrefix) }));
  return out.sort((x, y) => (y.ts || 0) - (x.ts || 0));
}
function renderLive() {
  const box = $('view-live'); if (!box) return;
  const list = liveEntries();
  box.innerHTML = list.length ? `<p class="proto-meta no-print">Alle Servicelisten, die gerade bearbeitet werden – von allen Geräten, aktualisiert sich von selbst.</p>
    <div class="live-list">${list.map(e => { const pr = draftProgress(e.cat, e.draft), h = (e.draft && e.draft.header) || {}; return `
      <button type="button" class="live-card" data-act="live-open" data-key="${esc(e.key)}">
        <div class="live-top"><b>${esc(h.fId || 'ohne Fahrzeug')}</b><span class="badge cat">${esc(e.cat)}</span>
          ${e.kind === 'order' ? `<span class="badge pend">Auftrag ${esc(e.nr)}</span>` : ''}${e.mine ? '<span class="badge ok">dieses Gerät</span>' : ''}</div>
        <div class="live-bar" role="progressbar" aria-valuenow="${pr.pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pr.pct}%"></span></div>
        <div class="live-meta"><span><b>${pr.done}/${pr.total}</b> geprüft (${pr.pct} %)</span>${pr.open ? `<span class="badge bad">${pr.open} n.i.O.</span>` : ''}
          <span>${esc(e.von || '?')} · ${esc(agoText(e.ts))}</span></div>
      </button>`; }).join('')}</div>`
    : '<div class="empty-note">Gerade wird keine Serviceliste bearbeitet.</div>';
}
function openLiveEntry(key) {
  const e = liveEntries().find(x => x.key === key); if (!e) return;
  if (e.kind === 'order') { openOrder(e.oid); if (S.orderEdit && S.orderEdit.id === e.oid) openOrderSvc(e.idx); return; }
  if (e.mine) { openOrderDraft(e.cat); return; }
  S.liveId = e.id; S.view = 'liveview'; render(); window.scrollTo(0, 0);
}
/* Fremde freie Liste live ansehen (nur lesen) */
function renderLiveView() {
  const r = S.running.find(x => x.id === S.liveId), box = $('view-live');
  if (!r) { box.innerHTML = '<div class="empty-note">Diese Liste wurde inzwischen abgeschlossen oder verworfen.<br><button class="btn-sec" data-act="live-back" type="button">← Laufende Listen</button></div>'; return; }
  const p = buildProtocolFrom(r.cat, r.draft || {}), h = p.header || {}, pr = draftProgress(r.cat, r.draft || {});
  const mark = (v, cls) => `<span class="lv-chk ${v ? 'on ' + cls : ''}">${v ? '✓' : ''}</span>`;
  box.innerHTML = `<div class="proto-banner no-print"><div><b>${esc(h.fId || 'ohne Fahrzeug')}</b> · ${esc(r.cat)} · wird bearbeitet von ${esc(monteurLabel(r.von || '?'))} · <span class="live-dot">● live</span> ${esc(agoText(r.ts))}</div>
      <div class="actions">${amAdmin() ? '<button class="btn-sec btn-danger" data-act="live-remove" type="button" title="Liste wird nicht mehr bearbeitet">Aus Übersicht entfernen</button>' : ''}<button class="btn-sec" data-act="live-back" type="button">← Laufende Listen</button></div></div>
    <div class="live-bar big"><span style="width:${pr.pct}%"></span></div>
    <p class="proto-meta">${pr.done} von ${pr.total} Punkten geprüft (${pr.pct} %)${pr.open ? ` · <b style="color:#b42318">${pr.open} n.i.O. offen</b>` : ''} · Km ${esc(h.fKm || '–')} · Datum ${esc(fmtDay(h.fDate) || '–')}</p>
    ${(p.groups || []).map(g => `<div class="box"><div class="sec-title"><div class="title-left"><span>${esc(g.title)}</span></div></div>${g.items.length ? `
      <table class="service-table st-proto"><thead><tr><th class="col-desc">Prüfpunkt</th><th class="col-note">Bemerkung</th><th class="col-status">i.O.</th><th class="col-status">n.i.O.</th><th class="col-status">behoben</th></tr></thead>
      <tbody>${g.items.map(i => `<tr><td class="item-text">${esc(i.text)}</td><td class="note-view">${esc(i.note)}</td><td class="center">${mark(i.io, 'io')}</td><td class="center">${mark(i.nio, 'nio')}</td><td class="center">${mark(i.beh, 'beh')}</td></tr>`).join('')}</tbody></table>` : ''}</div>`).join('')}`;
}

/* „✓ Zum Auftrag hinzufügen“: speichern und zurück in den Auftrag */
async function saveDraftToOrder() {
  clearTimeout(svcSyncTimer); svcSyncTimer = null;
  const oid = draft.header && draft.header.orderId;
  const r = storeDraftInOrder(false); if (!r) return;
  draft = emptyDraft(); saveDraft();
  openOrder(oid);
  showToast(`Serviceliste ${r.entry.cat} zum Auftrag ${r.o.nr} hinzugefügt`);
}
/* Nach dem Abschließen: offene Mängel (n.i.O. und nicht behoben) der Servicelisten → Folgeauftrag anbieten */
async function offerFollowUpOrder(o) {
  if (!o || !o.svc.length) return;
  const rows = [], cats = [];
  o.svc.forEach(x => {
    const p = buildProtocolFrom(x.cat, x.draft, x.von); let n = 0;
    (p.groups || []).forEach(g => g.items.forEach(i => {
      if (i.nio && !i.beh) { n++; rows.push({ ...emptyOrderRow(), text: `${g.title}: ${i.text}${i.note ? ' – ' + i.note : ''}` }); }
    }));
    if (n) cats.push(x.cat);
  });
  if (!rows.length) return;
  const list = rows.slice(0, 6).map(r => '• ' + r.text).join('\n') + (rows.length > 6 ? `\n… und ${rows.length - 6} weitere` : '');
  if (!(await confirmModal(`In der Serviceliste ${cats.join(', ')} ${rows.length === 1 ? 'ist 1 Punkt' : `sind ${rows.length} Punkte`} „n.i.O.“ und nicht behoben:\n\n${list}\n\nNeuen Auftrag für ${rows.length === 1 ? 'diesen Punkt' : 'diese Punkte'} anlegen?`, 'Auftrag anlegen', false))) return;
  flushOrderSave();                       // Abschluss des bisherigen Auftrags zuerst speichern
  const src = o.svc.find(x => x.protoId);
  openNewOrder({ rows, vehId: o.vehId || '', freeName: o.vehId ? '' : (o.fahrzeug || o.code || ''), km: o.km, ow: o.ow, uw: o.uw,
    notes: `Offene Mängel aus Serviceliste ${cats.join(', ')} von Auftrag ${o.nr}.`, source: src ? src.protoId : '' });
}
/* Beim Abschließen des Auftrags: Servicelisten ins Archiv (→ auch in die Historie des Fahrzeugs) */
async function archiveOrderServices(o) {
  if (!o || !o.svc.length) return;
  let changed = false;
  for (const x of o.svc) {
    if (x.protoId && x.archivedTs === x.ts) continue;
    const p = buildProtocolFrom(x.cat, x.draft, x.von || S.me);
    p.header = { ...p.header, orderId: o.id, orderNr: o.nr };
    p.ts = Date.now();
    try {
      if (x.protoId && amAdmin() && S.protocols.some(q => q.id === x.protoId)) await S.store.deleteProtocol(x.protoId).catch(() => {});
      x.protoId = await S.store.addProtocol(p); x.archivedTs = x.ts; changed = true;
      const veh = p.header.vehId && S.vehicles.find(v => v.id === p.header.vehId);
      const day = /^\d{4}-\d{2}-\d{2}$/.test(p.header.fDate || '') ? p.header.fDate : todayIso();
      if (veh && (!veh.letzterService || day > veh.letzterService)) S.store.setLastService(veh.id, day, S.me).catch(() => {});
    } catch (e) { showToast('Serviceliste konnte nicht ins Archiv übernommen werden'); }
  }
  if (changed) { queueOrderSave(); showToast('Auftrag abgeschlossen – Serviceliste ins Archiv und in die Fahrzeug-Historie übernommen'); }
}
function pickCategory(suggest) {
  return new Promise((resolve) => {
    const ov = $('setup');
    ov.innerHTML = `<div class="setup-card">${cardHead}<h3>Welche Serviceliste?</h3>
      <p>Für dieses Fahrzeug ist keine Liste fest zugeordnet. Bitte die passende wählen.</p>
      <div class="set-list">${CATEGORIES.map(c => `<button class="set-btn" type="button" data-c="${esc(c)}">Serviceliste ${esc(c)}${c === suggest ? ' <small>vorgeschlagen</small>' : ''}</button>`).join('')}</div>
      <div class="setup-back"><button class="link-btn" data-c="" type="button">Abbrechen</button></div></div>`;
    ov.classList.remove('hidden');
    ov.onclick = (e) => { const b = e.target.closest('[data-c]'); if (!b) return; ov.classList.add('hidden'); ov.onclick = null; resolve(b.dataset.c || null); };
  });
}
async function addServiceToOrder() {
  const o = S.orderEdit; if (!o || orderLocked(o)) return;
  const v = orderVehicle(o);
  let cat = catForVehicle(v);
  if (!cat) { cat = await pickCategory(); if (!cat) return; }
  flushOrderSave(); flushTemplateSave();
  const have = o.svc.findIndex(x => x.cat === cat);
  if (have >= 0) { openOrderSvc(have); return; }      // gibt es schon im Auftrag → dort weiter
  const cur = cat === S.cat ? draft : loadDraft(cat);
  if (cur.header && cur.header.orderId === o.id) { openOrderDraft(cat); return; }      // läuft schon → weiter ausfüllen
  if (draftHasData(cur) && !(await confirmModal(`In der Serviceliste ${cat} sind auf diesem Gerät schon Eingaben${cur.header.fId ? ` für „${cur.header.fId}“` : ''}, die noch nicht abgeschlossen sind. Verwerfen und neu für diesen Auftrag beginnen?`, 'Neu beginnen'))) return;
  const d = emptyDraft();
  d.header = { ...d.header, fId: v ? vehicleLabel(v) : (o.fahrzeug || o.code || ''), fKm: o.km || '', fOw: o.ow || '', fUw: o.uw || '', fDate: o.datum || todayIso(),
    orderId: o.id, orderNr: o.nr };
  if (v) Object.assign(d.header, { vehId: v.id, kz: v.kz || '', werk: v.werk || '', typ: v.typ || '' });
  d.monteure = [...(o.crew || [])];
  lsSet(draftKey(cat), JSON.stringify(d));
  openOrderDraft(cat);
  showToast(`Serviceliste ${cat} für Auftrag ${o.nr} begonnen`);
}
function openOrderDraft(cat) {
  flushOrderSave();
  if (S.edit) { S.edit = false; S.editTpl = null; }
  S.cat = cat; lsSet('kds_cat', cat); draft = loadDraft(cat);
  S.view = 'list'; render(); window.scrollTo(0, 0);
}
document.addEventListener('focusout', () => setTimeout(() => { if (S.svcRemotePending && S.view === 'list') applyRemoteSvc(); }, 50));
/* Hinweis über der Serviceliste, wenn sie zu einem Auftrag gehört */
function renderOrderLink() {
  const el = $('order-link'); if (!el) return;
  const oid = S.view === 'list' && !S.edit && draft.header && draft.header.orderId;
  const o = oid && S.orders.find(x => x.id === oid);
  el.classList.toggle('hidden', !oid);
  if (!oid) { el.innerHTML = ''; return; }
  el.innerHTML = `<span>📋 Gehört zu <b>Auftrag ${esc(o ? o.nr : draft.header.orderNr || '')}</b> – mit „✓ Zum Auftrag hinzufügen“ wird sie dort gespeichert.</span>
    ${o ? `<button class="btn-sec" data-act="order-link-open" type="button">← Zum Auftrag</button>` : ''}`;
}

function autoSize(ta) {
  if (!ta.offsetParent) return;          // unsichtbar: nicht messen
  ta.style.height = 'auto';
  ta.style.height = (ta.scrollHeight + 2) + 'px';
}
window.addEventListener('resize', () => { if (S.view === 'order') sizeOrderTextareas(); });

function onOrderInput(t) {
  const o = S.orderEdit, f = t.dataset.f;
  if (!f || orderLocked(o)) return;
  const tr = t.closest('tr[data-rid]');
  if (tr) {
    const r = o.rows.find(x => x.id === tr.dataset.rid);
    if (!r) return;
    r[f] = t.type === 'checkbox' ? t.checked : t.value;
    if (f === 'done') tr.classList.toggle('is-done', t.checked);
    if (f === 'h') $('o-sum').textContent = fmtHours(orderHours(o));
  } else {
    o[f] = t.value;
    if (f === 'status') {
      if (t.value === 'fertig' && !amAdmin()) { o.status = 'erledigt'; showToast('Den letzten Schritt (2/2) schließen SE oder KÖ ab'); }
      // Zeitpunkte für die Statistik: geschafft (1/2) und endgültig abgeschlossen (2/2)
      if (o.status === 'offen') { o.doneAt = null; o.closedAt = null; }
      if ((o.status === 'erledigt' || o.status === 'fertig') && !o.doneAt) o.doneAt = Date.now();
      if (o.status === 'fertig') o.closedAt = Date.now(); else o.closedAt = null;
      renderOrder();
      if (o.status === 'erledigt') showToast('Abgeschlossen 1/2 – SE oder KÖ prüfen und schließen endgültig ab');
      if (o.status === 'fertig') archiveOrderServices(o).then(() => offerFollowUpOrder(o));
    }
  }
  if (f !== 'status') reopenIfIncomplete();
  if (t.tagName === 'TEXTAREA') autoSize(t);
  queueOrderSave();
}
/* 🎤 Arbeit / Beschreibung einer Position diktieren – Gesprochenes wird angehängt.
   Das Feld wird jedes Mal neu gesucht, weil der Auftrag zwischendurch neu gezeichnet werden kann. */
let orderDictStop = null, orderDictRid = null;
const orderRowTa = (rid) => $('view-order').querySelector(`tr[data-rid="${CSS.escape(rid)}"] textarea[data-f="text"]`);
function dictateOrderRow(rid) {
  if (orderDictStop) { const same = orderDictRid === rid; orderDictStop(); if (same) return; }
  const el = orderRowTa(rid); if (!el || orderLocked(S.orderEdit)) return;
  const base = el.value.trim();
  const setBtn = (on) => { const b = $('view-order').querySelector(`tr[data-rid="${CSS.escape(rid)}"] [data-act="order-dict"]`); if (b) b.classList.toggle('on', on); };
  orderDictRid = rid;
  orderDictStop = startDictation((fin, interim) => {
    const t = orderRowTa(rid); if (!t) return;
    let said = [fin, interim].filter(Boolean).join(' ');
    if (!base && said) said = said.charAt(0).toUpperCase() + said.slice(1);
    t.value = [base, said].filter(Boolean).join(base && !/[.,;:!?]$/.test(base) ? ', ' : ' ');
    onOrderInput(t);
  }, (st, why) => {
    if (st === 'start') { setBtn(true); showToast('Sprechen … zum Beenden 🎤 erneut antippen'); }
    if (st === 'error' && why !== 'aborted') showToast(dictErr(why));
    if (st === 'end' || st === 'error') { if (orderDictRid === rid) { orderDictStop = null; orderDictRid = null; } setBtn(false); }
  });
}
function addOrderRow() {
  if (orderLocked(S.orderEdit)) return;
  S.orderEdit.rows.push(emptyOrderRow());
  renderOrder(); queueOrderSave();
  const all = $('view-order').querySelectorAll('textarea[data-f="text"]');
  all[all.length - 1].focus();
}
// Fuhrpark: Doppelklick bzw. Enter auf einer Zeile öffnet das Fahrzeug direkt
document.addEventListener('dblclick', (e) => { if (e.target.closest && e.target.closest('.fe-in, .cp-btn, td[data-due]')) return; const r = e.target.closest && e.target.closest('#fleet-list .fleet-row'); if (r) { S.selVeh = r.dataset.vid; openAkte(r.dataset.vid); } });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches && e.target.matches('#fleet-list .fe-in')) { e.target.blur(); return; }
  if (e.key === 'Enter' && e.target.matches && e.target.matches('#fleet-list .fleet-row')) { S.selVeh = e.target.dataset.vid; openAkte(e.target.dataset.vid); }
});
// Enter in „Arbeit“ = neue Position (Umschalt+Enter = neue Zeile im Feld)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && e.target.matches && e.target.matches('#view-order textarea[data-f="text"]')) {
    e.preventDefault(); addOrderRow();
  }
});

let orderSaveTimer = null;
function queueOrderSave() {
  S.orderDirty = true;
  const el = $('o-saved'); if (el) el.textContent = 'wird gespeichert …';
  clearTimeout(orderSaveTimer);
  orderSaveTimer = setTimeout(saveOrderNow, 600);
}
function saveOrderNow() {
  clearTimeout(orderSaveTimer); orderSaveTimer = null;
  const o = S.orderEdit;
  if (!o || !S.orderDirty) return;
  S.orderDirty = false;
  const data = pickOrder(o);
  data.rows = o.rows.map(r => ({ id: r.id, text: r.text || '', mat: r.mat || '', h: r.h || '', done: !!r.done }));
  const local = S.orders.find(x => x.id === o.id); if (local) Object.assign(local, data);
  S.store.saveOrder(o.id, data, S.me)
    .then(() => { const el = $('o-saved'); if (el && S.openOrderId === o.id && !S.orderDirty) el.textContent = 'gespeichert ' + new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); })
    .catch((err) => {
      if (err && err.code === 'permission-denied') {
        // z. B. Auftrag wurde inzwischen abgeschlossen: Stand vom Server übernehmen, nicht endlos wiederholen
        const remote = S.orders.find(x => x.id === o.id);
        showToast('Änderung nicht gespeichert – der Auftrag ist abgeschlossen (nur SE/KÖ)');
        if (remote && S.openOrderId === o.id) { S.orderEdit = normalizeOrder(remote); renderOrder(); }
        return;
      }
      S.orderDirty = true; const el = $('o-saved'); if (el) el.textContent = 'nicht gespeichert – erneuter Versuch …'; setTimeout(saveOrderNow, 3000);
    });
  const el = $('o-saved'); if (el) el.textContent = navigator.onLine ? 'wird gespeichert …' : 'offline gespeichert – wird übertragen';
}
function flushOrderSave() { if (orderSaveTimer) saveOrderNow(); }
window.addEventListener('pagehide', () => { flushSvcSync(); flushOrderSave(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushSvcSync(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushOrderSave(); });

/* Neuer Auftrag bzw. Fahrzeug wechseln: Fahrzeug aus dem Fuhrpark wählen */
function openNewOrder(pre = {}) {
  const ov = $('setup');
  const change = !!pre.change;
  const vehicles = sortVehicles(S.vehicles);
  const curVeh = change ? (S.orderEdit && S.orderEdit.vehId) : pre.vehId;
  const freeName = change ? (S.orderEdit && !S.orderEdit.vehId ? S.orderEdit.fahrzeug : '') : (!pre.vehId ? (pre.freeName || '') : '');
  let selId = curVeh && vehicles.some(v => v.id === curVeh) ? curVeh : '';
  ov.innerHTML = `<div class="setup-card osp-card">${cardHead}
    <h3>${change ? 'Fahrzeug ändern' : 'Neuer Werkstattauftrag'}</h3>
    <p>${change ? 'Die Auftragsnummer bleibt unverändert.' : 'Fahrzeug suchen (ID, Kennzeichen, Typ, Fahrer …) und antippen. Nicht im Fuhrpark? Einfach den Namen eintippen.'}
      ${pre.rows && pre.rows.length ? `<br><b>${pre.rows.length} offene Mängel</b> werden als Positionen übernommen.` : ''}</p>
    <form id="no-form" novalidate>
      <div class="field"><label for="no-q">Fahrzeug</label>
        <input id="no-q" type="search" enterkeyhint="done" autocomplete="off" placeholder="z. B. 243, HH-KS 6243, LTM …" value="${esc(selId ? '' : freeName)}"></div>
      <div id="no-sel" class="no-sel"></div>
      <div id="no-list" class="osp-list no-list"></div>
      <button class="btn-big" type="submit">${change ? 'Übernehmen' : 'Auftrag anlegen'}</button>
      <div class="setup-err" id="no-err"></div>
    </form>
    <div class="setup-back"><button class="link-btn" data-n="close" type="button">Abbrechen</button></div>
  </div>`;
  ov.classList.remove('hidden');
  const norm = (s) => String(s || '').toLowerCase().replace(/[\s-]+/g, '');
  const draw = () => {
    const q = $('no-q').value.trim(), nq = norm(q);
    const sel = S.vehicles.find(v => v.id === selId);
    $('no-sel').innerHTML = sel ? `<div class="no-chosen"><span>✓ <b>${esc(vehicleLabel(sel))}</b><small>${esc([sel.kz, sel.gruppe, sel.fahrer].filter(Boolean).join(' · '))}</small></span>
        <button type="button" class="link-btn" data-n="unsel">ändern</button></div>`
      : (() => { if (!q) return '';
          const ex = S.vehicles.filter(x => norm(x.code) === nq || norm(x.kz) === nq);
          if (ex.length === 1) return `<div class="no-free-hint ok">„<b>${esc(q)}</b>“ = <b>${esc(vehicleLabel(ex[0]))}</b> – antippen oder direkt „Auftrag anlegen“.</div>`;
          return `<div class="no-free-hint">Fahrzeug aus der Liste antippen – ohne Auswahl wird „<b>${esc(q)}</b>“ als freies Fahrzeug eingetragen.</div>`; })();
    if (sel && !q) { $('no-list').innerHTML = ''; return; }
    const hits = sortVehicles(S.vehicles).filter(v => !nq || [v.code, v.kz, v.typ, v.hersteller, v.fahrer, v.gruppe, v.werk].some(f => norm(f).includes(nq)));
    // genaue ID-Treffer zuerst
    hits.sort((x, y) => (norm(y.code) === nq) - (norm(x.code) === nq));
    $('no-list').innerHTML = hits.slice(0, 40).map(v => `<button type="button" class="osp-item${v.id === selId ? ' on' : ''}" data-vid="${esc(v.id)}">
        <span><b>${esc(vehicleLabel(v))}</b><small>${esc([v.kz, v.gruppe, v.fahrer].filter(Boolean).join(' · '))}</small></span></button>`).join('')
      + (hits.length > 40 ? `<p class="proto-meta">… ${hits.length - 40} weitere – genauer suchen</p>` : '')
      + (!hits.length && q ? '<p class="proto-meta">Kein Fahrzeug im Fuhrpark gefunden.</p>' : '');
  };
  draw();
  const qi = $('no-q'); qi.focus();          // sofort (im Tipp-Ereignis), damit am Handy die Tastatur aufgeht
  const close = () => { ov.classList.add('hidden'); ov.onclick = null; ov.onsubmit = null; ov.onchange = null; ov.oninput = null; };
  ov.oninput = (e) => { if (e.target.id === 'no-q') { if (e.target.value.trim()) selId = ''; draw(); } };
  ov.onclick = (e) => {
    if (e.target.closest('[data-n="close"]')) { close(); return; }
    if (e.target.closest('[data-n="unsel"]')) { selId = ''; draw(); $('no-q').focus(); return; }
    const it = e.target.closest('.osp-item[data-vid]');
    if (it) { selId = it.dataset.vid; $('no-q').value = ''; $('no-err').textContent = ''; draw(); if (document.activeElement) document.activeElement.blur(); }
  };
  ov.onsubmit = async (e) => {
    e.preventDefault();
    const v = S.vehicles.find(x => x.id === selId);
    let free = $('no-q').value.trim();
    // Eingabe passt genau zu einer ID bzw. einem Kennzeichen → dieses Fahrzeug nehmen
    const exact = !v && free ? sortVehicles(S.vehicles).filter(x => norm(x.code) === norm(free) || norm(x.kz) === norm(free)) : [];   // aktueller Fuhrpark
    const vv = v || (exact.length === 1 ? exact[0] : null);
    if (vv) free = '';
    if (!vv && !free) { $('no-err').textContent = 'Bitte ein Fahrzeug suchen und antippen oder einen Namen eintragen.'; $('no-q').focus(); return; }
    const v2 = vv;
    const veh = v2 ? { vehId: v2.id, fahrzeug: v2.typ || '', code: v2.code || '', werk: v2.werk || '', kz: v2.kz || '' }
                  : { vehId: '', fahrzeug: free, code: '', werk: '', kz: '' };
    if (change) {
      Object.assign(S.orderEdit, veh); reopenIfIncomplete(); close(); renderOrder(); queueOrderSave(); return;
    }
    const btn = ov.querySelector('#no-form button[type="submit"]');
    btn.disabled = true; $('no-err').textContent = 'Nummer wird vergeben …';
    try {
      const d = new Date(), ymd = '' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
      const prefix = String(veh.code || veh.fahrzeug || 'AUFTRAG').replace(/[\/\\.#$\[\]\s]+/g, '-').slice(0, 30);
      const n = await S.store.nextOrderNr(prefix + '-' + ymd);
      const o = normalizeOrder({
        id: S.store.newOrderId(), nr: `${prefix}-${ymd}-${String(n).padStart(3, '0')}`, created: Date.now(), status: 'offen',
        ...veh, km: pre.km || '', ow: pre.ow || '', uw: pre.uw || '', datum: todayIso(),
        rows: pre.rows && pre.rows.length ? pre.rows : [emptyOrderRow()], notes: pre.notes || '',
        crew: S.me ? [S.me] : [], erstelltVon: S.me || '', source: pre.source || ''
      });
      S.orders.unshift({ ...o });
      S.store.saveOrder(o.id, pickOrder(o), S.me).catch(() => showToast('Auftrag konnte nicht gespeichert werden'));
      close();
      S.openOrderId = o.id; S.orderEdit = o; S.orderDirty = false; S.orderIsNew = o.id; S.view = 'order'; render(); window.scrollTo(0, 0);
      if (window.innerWidth <= 940) document.querySelector('.app').classList.add('sidebar-collapsed');
      showToast('Auftrag ' + o.nr + ' angelegt – jetzt Arbeiten eintragen');
      // gleich in die erste Position springen (am PC; am Handy erst beim Antippen, sonst verdeckt die Tastatur alles)
      if (window.innerWidth > 940) setTimeout(() => { const t = $('view-order').querySelector('textarea[data-f="text"]'); if (t && !t.value) t.focus(); }, 80);
    } catch (err) {
      console.error(err);
      $('no-err').textContent = (err && err.message) || 'Auftrag konnte nicht angelegt werden.';
      btn.disabled = false;
    }
  };
}

/* =====================================================================
   Fuhrpark
   ===================================================================== */
/* Fahrzeuge aus einer Liste, die es im Fuhrpark noch nicht gibt (gleiche Werk-Nr. bzw. gleicher Code + Typ) */
function newVehicles(list) {
  const norm = (x) => String(x || '').replace(/\s+/g, '').toLowerCase();
  return list.filter(v => !S.vehicles.some(x =>
    (v.werk && norm(x.werk) === norm(v.werk)) || (norm(x.code) === norm(v.code) && norm(x.typ) === norm(v.typ))));
}
const sortVehicles = (list) => list.slice().sort((a, b) =>
  String(a.code || a.typ || '').localeCompare(String(b.code || b.typ || ''), 'de', { numeric: true }));
const fmtDay = (iso) => {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return '';
  const [y, m, d] = iso.slice(0, 10).split('-'); return `${d}.${m}.${y}`;
};
/* Fälligkeit: over = überfällig, soon = innerhalb 30 Tagen, ok, '' = kein Datum */
function dueState(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return '';
  const today = new Date(todayIso() + 'T00:00:00');
  const d = new Date(iso.slice(0, 10) + 'T00:00:00');
  const days = Math.round((d - today) / 86400000);
  return days < 0 ? 'over' : days <= 30 ? 'soon' : 'ok';
}
const DUE_FIELDS = [['uvv', 'UVV'], ['hu', 'HU'], ['sp', 'SP'], ['tacho', 'Tacho']];
/* Service: fällig 12 Monate nach dem letzten Service (gelb ab 30 Tage vorher) */
const SERVICE_MONTHS = 12;
function serviceDue(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return '';
  const d = new Date(iso.slice(0, 10) + 'T00:00:00'); d.setMonth(d.getMonth() + SERVICE_MONTHS);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
/* Fälligkeitsdatum je Prüfung (für Service: errechnet aus dem letzten Service) */
const dueDateOf = (v, kind) => kind === 'service' ? serviceDue(v.letzterService) : (v[kind] || '');

function renderFleet() {
  const q = $('fleet-search').value.trim().toLowerCase();
  const kind = $('fleet-kind').value, state = $('fleet-state').value;
  const KIND_LABEL = { sp: 'SP', hu: 'HU', uvv: 'UVV', tacho: 'Tachoprüfung', service: 'Service' };
  // ohne gewählte Prüfung gilt der Zustand für irgendeine der Prüfungen
  const kinds = kind ? [kind] : ['uvv', 'hu', 'sp', 'tacho', 'service'];
  const stateOk = (v) => {
    if (!state) return true;
    const sts = kinds.map(k => dueState(dueDateOf(v, k)));
    if (state === 'due') return sts.some(s => s === 'over' || s === 'soon');
    if (state === 'none') return sts.some(s => s === '');
    return sts.includes(state);
  };
  // Gruppen (Krane, Ladekrane, …) in der Reihenfolge der Fahrzeugliste
  const groups = fleetGroups();
  const gsel = $('fleet-grp'), gcur = gsel.value;
  gsel.innerHTML = '<option value="">Alle Gruppen</option>' + groups.map(g => `<option value="${esc(g || '__none__')}">${esc(g || 'Ohne Gruppe')} (${S.vehicles.filter(v => (v.gruppe || '') === g).length})</option>`).join('');
  gsel.value = groups.map(g => g || '__none__').includes(gcur) ? gcur : '';
  const grp = gsel.value === '__none__' ? '' : gsel.value, grpOn = gsel.value !== '';
  let list = sortVehicles(S.vehicles).filter(v => !q ||
    [v.code, v.hersteller, v.typ, v.kz, v.fahrer, v.werk, v.fin, v.baujahr, v.gruppe].join(' ').toLowerCase().includes(q))
    .filter(v => !grpOn || (v.gruppe || '') === grp).filter(stateOk);
  const gi = (v) => { const i = groups.indexOf(v.gruppe || ''); return i < 0 ? 999 : i; };
  if (!kind) list = list.slice().sort((x, y) => gi(x) - gi(y));   // stabil: innerhalb der Gruppe nach ID
  // mit gewählter Prüfung: nach Fälligkeit sortieren (früheste zuerst, ohne Datum ans Ende)
  if (kind) list = list.slice().sort((x, y) => (dueDateOf(x, kind) || '9999').localeCompare(dueDateOf(y, kind) || '9999'));
  let over = 0, soon = 0;
  S.vehicles.forEach(v => kinds.forEach(k => { const st = dueState(dueDateOf(v, k)); if (st === 'over') over++; if (st === 'soon') soon++; }));
  const lbl = kind ? KIND_LABEL[kind] + ': ' : '';
  $('fleet-summary').innerHTML = S.vehicles.length ? `<div class="fleet-summary">
      ${over ? `<span class="badge bad">${lbl}${over} überfällig</span>` : ''}
      ${soon ? `<span class="badge pend">${lbl}${soon} in den nächsten 30 Tagen fällig</span>` : ''}
      ${!over && !soon ? `<span class="badge ok">${lbl}Keine Fälligkeiten in den nächsten 30 Tagen</span>` : ''}
      ${kind || state || grpOn ? `<span class="badge cat">${list.length} von ${S.vehicles.length} Fahrzeugen</span>` : `<span class="badge cat">${S.vehicles.length} Fahrzeuge</span>`}
    </div>` : '';
  if (S.fleetError) {
    $('fleet-list').innerHTML = `<div class="empty-note">${S.fleetError === 'rules'
      ? '<b>Fuhrpark noch nicht freigeschaltet.</b><br>Die Firebase-Regeln müssen aktualisiert werden (Firebase-Konsole → Firestore → Regeln → Inhalt von firestore.rules einfügen → Veröffentlichen).'
      : 'Der Fuhrpark konnte nicht geladen werden. Bitte später erneut versuchen.'}</div>`;
    return;
  }
  if (!S.vehicles.length) {
    $('fleet-list').innerHTML = `<div class="empty-note">Noch keine Fahrzeuge im Fuhrpark.<br>${amAdmin()
      ? 'Über „+ Fahrzeug“ anlegen oder unter ⚙ Einstellungen → „Daten aus alter Version übernehmen“ die alte Fahrzeugliste einlesen.'
      : 'Fahrzeuge legen die Admins (SE, KÖ) an.'}</div>`;
    return;
  }
  // Auswahl: Zeile antippen markiert, Doppelklick öffnet das Fahrzeug
  if (S.selVeh && !list.some(v => v.id === S.selVeh)) S.selVeh = null;
  const edit = S.fleetEdit && amAdmin();
  if (!list.length) { $('fleet-list').innerHTML = '<div class="empty-note">Kein Fahrzeug zu dieser Auswahl.</div>'; return; }
  // kurzes Datum (TT.MM.JJ) spart Platz – das volle Datum steht im Tooltip
  const sday = (iso) => { const s = fmtDay(iso); return s ? s.replace(/\.(\d{2})(\d{2})$/, '.$2') : ''; };
  const due = (v, f) => { const st = dueState(v[f]); return v[f] ? `<span class="due ${st}" title="${esc(fmtDay(v[f]))}">${esc(f === 'tacho' ? sday(v[f]) : smon(v[f]))}</span>` : '<span class="due">—</span>'; };
  const svc = (v) => { const nd = serviceDue(v.letzterService), st = dueState(nd);
    return v.letzterService ? `<span class="due ${st}" title="${esc(fmtDay(v.letzterService))} · nächster Service fällig ${esc(fmtDay(nd))}">${esc(smon(v.letzterService))}</span>` : '—'; };
  const hl = (k) => kind === k ? ' class="col-hl"' : '';
  // Bearbeitungsmodus (Stift): das ganze Blatt wird zu Eingabefeldern, Änderungen speichern sich selbst
  const val = (v, f) => (S.fePending[v.id] && S.fePending[v.id][f] !== undefined) ? S.fePending[v.id][f] : (v[f] || '');
  const inp = (v, f, type = 'text', cls = '') => `<input class="fe-in ${cls}" data-fe="${f}" data-vid="${esc(v.id)}" type="${type}" value="${esc(val(v, f))}" autocomplete="off" aria-label="${f}">`;
  const dueAttr = (k) => amAdmin() ? ` data-due="${k}" title="Termine bearbeiten"` : '';   // Termine ändern nur Admins
  const cells = (v) => edit ? `
          <td data-l="ID">${inp(v, 'code', 'text', 'mono')}</td>
          <td data-l="Hersteller">${inp(v, 'hersteller')}</td>
          <td data-l="Fahrzeug">${inp(v, 'typ', 'text', 'fe-typ')}</td>
          <td data-l="Kennzeichen">${inp(v, 'kz', 'text', 'mono')}</td>
          <td data-l="Fahrer">${inp(v, 'fahrer')}</td>
          <td data-l="FIN">${inp(v, 'fin', 'text', 'mono')}</td>
          <td data-l="Werk-Nr.">${inp(v, 'werk', 'text', 'mono')}</td>
          <td data-l="Baujahr">${inp(v, 'baujahr', 'text', 'mono')}</td>
          <td data-l="UVV fällig">${inp(v, 'uvv', 'date')}</td>
          <td data-l="HU fällig">${inp(v, 'hu', 'date')}</td>
          <td data-l="SP fällig">${inp(v, 'sp', 'date')}</td>
          <td data-l="Tacho fällig">${inp(v, 'tacho', 'date')}</td>
          <td data-l="Letzter Service">${inp(v, 'letzterService', 'date')}</td>` : `
          <td data-l="ID" class="mono"><b>${esc(v.code || '—')}</b></td>
          <td data-l="Fahrzeug"><b>${esc(v.typ || '—')}</b>${v._pending ? ' <span class="badge pend" title="Wird übertragen">⟳</span>' : ''}${v.hersteller ? `<small class="fz-her">${esc(v.hersteller)}</small>` : ''}</td>
          <td data-l="Kennzeichen" class="mono">${esc(v.kz || '—')}</td>
          <td data-l="Fahrer">${esc(v.fahrer || '—')}</td>
          <td data-l="FIN" class="mono fin"><span class="cp-cell">${esc(v.fin || '—')}${copyBtn(v.fin, 'FIN')}</span></td>
          <td data-l="Werk-Nr." class="mono"><span class="cp-cell"><span class="wk">${esc(v.werk || '—')}</span>${copyBtn(v.werk, 'Werk-Nr.')}</span></td>
          <td data-l="Baujahr" class="mono">${esc(v.baujahr || '—')}</td>
          <td data-l="UVV fällig" ${dueAttr('uvv')}>${due(v, 'uvv')}</td>
          <td data-l="HU fällig" ${dueAttr('hu')}>${due(v, 'hu')}</td>
          <td data-l="SP fällig" ${dueAttr('sp')}>${due(v, 'sp')}</td>
          <td data-l="Tacho fällig" ${dueAttr('tacho')}>${due(v, 'tacho')}</td>
          <td data-l="Letzter Service" ${dueAttr('letzterService')}>${svc(v)}</td>`;
  // Markieren & Drucken: Leiste mit Anzahl, Schnellauswahl nach Fälligkeitsmonat
  S.fleetMarked.forEach(id => { if (!S.vehicles.some(v => v.id === id)) S.fleetMarked.delete(id); });
  const nMark = S.fleetMarked.size;
  const months = kind ? [...new Set(list.map(v => dueDateOf(v, kind).slice(0, 7)).filter(Boolean))].sort() : [];
  const mLabel = (ym) => MONATE_LANG[+ym.slice(5) - 1] + ' ' + ym.slice(0, 4);
  const markBar = edit ? '' : `<div class="fm-bar no-print${nMark ? ' on' : ''}">
      <span class="fm-n">${nMark ? `<b>${nMark}</b> markiert` : 'Zum Drucken markieren:'}</span>
      ${kind ? `<select id="fm-month" aria-label="Nach Monat markieren"><option value="">${esc(KIND_LABEL[kind])} fällig im … markieren</option>
        ${list.some(v => dueState(dueDateOf(v, kind)) === 'over') ? '<option value="over">alle überfälligen</option>' : ''}
        ${months.map(m => `<option value="${m}">${mLabel(m)} (${list.filter(v => dueDateOf(v, kind).startsWith(m)).length})</option>`).join('')}</select>` : '<span class="fm-hint">oben eine Prüfung wählen (SP, HU, UVV, Tacho …), dann hier den Monat</span>'}
      ${nMark ? `<button class="btn-sec" data-act="fleet-print-marked" type="button">🖨 Markierte drucken</button><button class="btn-sec" data-act="fleet-unmark" type="button">Auswahl aufheben</button>` : ''}
    </div>`;
  // Druck der markierten Fahrzeuge: schlichte Tabelle mit ID, Kennzeichen, SP, HU, Tacho, UVV (Reihenfolge wie auf dem Bildschirm)
  const markedTable = () => { const cols = [['sp', 'SP'], ['hu', 'HU'], ['tacho', 'Tacho'], ['uvv', 'UVV']];
    const pd = (v, k) => !v[k] ? '' : k === 'tacho' ? fmtDay(v[k]) : smon(v[k]).replace(/\/(\d{2})$/, '/20$1');
    return `<table class="fm-ptable"><thead><tr><th>ID</th><th>Kennzeichen</th>${cols.map(([k, l]) => `<th${kind === k ? ' class="on"' : ''}>${l}</th>`).join('')}</tr></thead>
      <tbody>${list.filter(v => S.fleetMarked.has(v.id)).map(v => `<tr><td>${esc(v.code || '')}</td><td>${esc(v.kz || '')}</td>${cols.map(([k]) => `<td${kind === k ? ' class="on"' : ''}>${esc(pd(v, k))}</td>`).join('')}</tr>`).join('')}</tbody></table>`; };
  const pTitle = `Fuhrpark${kind ? ' – ' + KIND_LABEL[kind] : ''} · ${nMark} Fahrzeug${nMark === 1 ? '' : 'e'} · Stand ${new Date().toLocaleDateString('de-DE')}`;
  $('fleet-list').innerHTML = `
    ${markBar}<h2 class="fm-ptitle">${esc(pTitle)}</h2>${nMark ? markedTable() : ''}
    ${edit ? '<div class="fe-bar no-print">✎ <b>Bearbeitungsmodus</b> – Änderungen werden automatisch gespeichert. Zum Beenden den Stift erneut antippen.</div>' : ''}
    <div class="fleet-scroll"><table class="fleet-table${edit ? ' fe-mode' : ''}">
      <thead><tr><th>ID</th>${edit ? '<th>Hersteller</th>' : ''}<th>Fahrzeug</th><th>Kennzeichen</th><th>Fahrer</th><th>FIN</th><th>Werk-Nr.</th><th title="Baujahr">Bj.</th><th${hl('uvv')}>UVV</th><th${hl('hu')}>HU</th><th${hl('sp')}>SP</th><th${hl('tacho')}>Tacho</th><th${hl('service')} title="Letzter Service">Service</th></tr></thead>
      <tbody>${list.map((v, i) => `${!kind && (i === 0 || (list[i - 1].gruppe || '') !== (v.gruppe || '')) ? `
        <tr class="grp-row${list.some(x => (x.gruppe || '') === (v.gruppe || '') && S.fleetMarked.has(x.id)) ? ' has-marked' : ''}"><td colspan="13">${esc(v.gruppe || 'Ohne Gruppe')} <small>${list.filter(x => (x.gruppe || '') === (v.gruppe || '')).length}</small></td></tr>` : ''}
        <tr class="fleet-row${S.selVeh === v.id ? ' sel' : ''}${!edit && S.fleetMarked.has(v.id) ? ' marked' : ''}" data-vid="${esc(v.id)}" tabindex="0" aria-selected="${S.selVeh === v.id}">${cells(v)}
        </tr>`).join('')}
      </tbody>
    </table></div>
    <p class="fleet-legend no-print"><span class="due over">rot</span> überfällig · <span class="due soon">gelb</span> innerhalb von 30 Tagen fällig · Service gilt ${SERVICE_MONTHS} Monate nach dem letzten als fällig · ${amAdmin() ? 'Termin antippen zum Bearbeiten · ' : ''}Fahrzeug antippen zum Auswählen, doppelt antippen für ${amAdmin() ? 'Details und Bearbeiten · ✎ oben bearbeitet das ganze Blatt' : 'Details'}.</p>`;
  const pen = $('btn-fleet-edit'); if (pen) { pen.classList.toggle('on', edit); pen.setAttribute('aria-pressed', edit); pen.title = edit ? 'Bearbeiten beenden' : 'Fuhrpark bearbeiten'; }
}
function fleetGroups() {
  const used = [...new Set(S.vehicles.map(v => v.gruppe || ''))];
  return [...FLEET_GROUPS.filter(g => used.includes(g)), ...used.filter(g => !FLEET_GROUPS.includes(g)).sort(deSort)];
}
/* =====================================================================
   Fahrzeugakte: Historie (Aufträge, Servicelisten), Ersatzteile, Ölsorten,
   Bilder, Dokumente, Liebherr-Arbeitsberichte, Notizen
   ===================================================================== */
const AKTE_TABS = [['historie', 'Historie'], ['teile', 'Ersatzteile'], ['oele', 'Ölsorten'], ['bild', 'Bilder'],
  ['dok', 'Dokumente'], ['lbh', 'Liebherr-Arbeitsberichte'], ['notizen', 'Notizen']];
const TEILE_COLS = [['name', 'Bezeichnung'], ['nr', 'Teile-Nr.'], ['lieferant', 'Hersteller / Lieferant'], ['menge', 'Menge'], ['bem', 'Bemerkung']];
const OELE_COLS = [['bg', 'Baugruppe'], ['sorte', 'Ölsorte / Spezifikation'], ['menge', 'Füllmenge'], ['intervall', 'Wechselintervall'], ['bem', 'Bemerkung']];
const OEL_BAUGRUPPEN = ['Motor', 'Getriebe', 'Verteilergetriebe', 'Achsen', 'Hydraulik', 'Drehwerk', 'Hubwerk', 'Kühlmittel', 'Bremse'];
let akteUnsubs = [], akteSubVid = null;
function subscribeAkte(vid) {
  closeAkte(); akteSubVid = vid;
  S.akte = {}; S.akteNotes = []; S.akteFiles = [];
  const re = () => { if (S.view === 'vehicle' && S.openVehId === vid && !akteTyping()) renderAkte(); };
  akteUnsubs = [
    S.store.onAkte(vid, (d) => {
      d = d || {};
      // eigene, noch nicht gespeicherte Eingaben nicht vom Server-Stand überschreiben
      if (S.akteDirty || akteSaveTimer || akteTyping()) S.akte = { ...d, teile: S.akte.teile || d.teile, oele: S.akte.oele || d.oele };
      else { S.akte = d; re(); }
    }),
    S.store.onAkteNotes(vid, (l) => { S.akteNotes = l; re(); }),
    S.store.onAkteFiles(vid, (l) => { S.akteFiles = l; re(); }),
  ];
}
function closeAkte() { flushAkteSave(); akteSubVid = null; akteUnsubs.forEach(u => { try { u(); } catch (e) { /* schon beendet */ } }); akteUnsubs = []; }
const akteTyping = () => { const a = document.activeElement; return a && $('view-vehicle').contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName); };
function openAkte(vid) {
  if (!S.vehicles.some(v => v.id === vid)) return;
  flushFleetEdit();
  subscribeAkte(vid);
  S.openVehId = vid; S.akteTab = 'historie'; S.view = 'vehicle'; render(); window.scrollTo(0, 0);
}
/* Aufträge und Servicelisten dieses Fahrzeugs – über die Verknüpfung oder (z. B. nach dem
   Excel-Import mit neuen Fahrzeug-Kennungen) über ID bzw. Kennzeichen */
function vehicleHistory(v) {
  const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, '');
  const sameCode = (c) => v.code && norm(c) === norm(v.code), sameKz = (k) => v.kz && norm(k) === norm(v.kz);
  const orders = S.orders.filter(o => o.vehId === v.id || sameCode(o.code) || sameKz(o.kz)).map(o => ({
    kind: 'auftrag', id: o.id, ts: o.created || 0, day: o.datum || '', title: 'Auftrag ' + (o.nr || ''),
    sub: [(o.rows || []).map(r => r.text).filter(Boolean).slice(0, 3).join(' · '), (o.crew || []).join(', ')].filter(Boolean).join(' — '),
    badge: statusBadge(o.status || 'offen') }));
  const protos = S.protocols.filter(p => { const h = p.header || {};
    if (h.vehId === v.id) return true;
    const f = norm(h.fId); return (v.code && (f === norm(v.code) || f.startsWith(norm(v.code) + '·'))) || sameKz(h.kz) || (v.kz && f.includes(norm(v.kz)));
  }).map(p => { const st = protoStats(p); return {
    kind: 'protokoll', id: p.id, ts: p.ts || 0, day: (p.header && p.header.fDate) || '', title: 'Serviceliste ' + (p.category || ''),
    sub: [(p.monteure || []).join(', '), p.header && p.header.fKm ? 'Km ' + p.header.fKm : '', p.header && p.header.fOw ? 'Std. OW ' + p.header.fOw : ''].filter(Boolean).join(' · '),
    badge: st.open ? `<span class="badge bad">${st.open} n.i.O.</span>` : '<span class="badge ok">i.O.</span>' }; });
  return [...orders, ...protos].sort((x, y) => (y.day || '').localeCompare(x.day || '') || y.ts - x.ts);
}
function renderAkte() {
  const v = S.vehicles.find(x => x.id === S.openVehId);
  if (!v) { closeAkte(); S.view = 'fleet'; render(); return; }
  const admin = amAdmin(), tab = S.akteTab;
  const hist = vehicleHistory(v);
  const cnt = { historie: hist.length, teile: (S.akte.teile || []).length, oele: (S.akte.oele || []).length,
    bild: S.akteFiles.filter(f => f.kind === 'bild').length, dok: S.akteFiles.filter(f => f.kind === 'dok').length,
    lbh: S.akteFiles.filter(f => f.kind === 'lbh').length, notizen: S.akteNotes.length };
  const due = (label, iso) => { const st = dueState(iso); return `<div class="ak-f"><label>${label}</label><span class="due ${st}">${esc(fmtDay(iso) || '—')}</span></div>`; };
  const fld = (label, val, cls = '') => `<div class="ak-f"><label>${label}</label><b class="${cls}">${esc(val || '—')}</b></div>`;
  const fldCp = (label, val, cls = '') => `<div class="ak-f ${cls}"><label>${label}</label><span class="cp-cell"><b class="mono">${esc(val || '—')}</b>${copyBtn(val, label)}</span></div>`;
  $('view-vehicle').innerHTML = `
    <div class="proto-banner no-print">
      <button class="btn-sec" data-act="back-fleet" type="button">← Fuhrpark</button>
      ${admin ? '<div class="actions"><button class="btn-sec" data-act="akte-due" type="button">📅 Termine</button><button class="btn-sec" data-act="akte-stamm" type="button">✎ Stammdaten</button></div>' : ''}
    </div>
    <div class="box ak-head">
      <div class="ak-title"><span class="ak-id mono">${esc(v.code || '—')}</span><div><h3>${esc([v.hersteller, v.typ].filter(Boolean).join(' '))}</h3>
        <span class="proto-meta">${esc([v.gruppe, v.kz].filter(Boolean).join(' · '))}</span></div></div>
      <div class="ak-grid">
        ${fld('Kennzeichen', v.kz, 'mono')}${fld('Fahrer', v.fahrer)}${fldCp('FIN', v.fin, 'ak-fin')}${fldCp('Werk-Nr.', v.werk)}${fld('Baujahr', v.baujahr, 'mono')}
        ${due('UVV fällig', v.uvv)}${due('HU fällig', v.hu)}${due('SP fällig', v.sp)}${due('Tacho fällig', v.tacho)}
        <div class="ak-f"><label>Letzter Service</label><span class="due ${dueState(serviceDue(v.letzterService))}">${esc(fmtDay(v.letzterService) || '—')}</span></div>
      </div>
    </div>
    <div id="ak-todos" class="no-print"></div>
    <div class="ak-tabs no-print" role="tablist">${AKTE_TABS.map(([k, l]) => `<button type="button" role="tab" class="ak-tab${k === tab ? ' on' : ''}" data-act="akte-tab" data-tab="${k}" aria-selected="${k === tab}">${l}${cnt[k] ? ` <small>${cnt[k]}</small>` : ''}</button>`).join('')}</div>
    <div class="box ak-body">
      <div class="sec-title"><div class="title-left"><span>${esc(AKTE_TABS.find(t => t[0] === tab)[1])}</span></div><div id="ak-tools"></div></div>
      <div id="ak-content"></div>
    </div>`;
  renderAkteTab(v, hist);
  renderAkteTodos();
  renderChrome();
}
function renderAkteTab(v, hist) {
  const tab = S.akteTab, admin = amAdmin(), box = $('ak-content'), tools = $('ak-tools');
  const fmtTs = (ts) => new Date(ts || 0).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
  tools.innerHTML = '';
  if (tab === 'historie') {
    box.innerHTML = hist.length ? `<div class="ak-hist">${hist.map(h => `
      <button type="button" class="ak-h" data-act="akte-open" data-kind="${h.kind}" data-id="${esc(h.id)}">
        <span class="ak-h-day mono">${esc(fmtDay(h.day) || new Date(h.ts).toLocaleDateString('de-DE'))}</span>
        <span class="ak-h-kind ${h.kind}">${h.kind === 'auftrag' ? 'Auftrag' : 'Serviceliste'}</span>
        <span class="ak-h-main"><b>${esc(h.title)}</b><small>${esc(h.sub)}</small></span>
        <span>${h.badge}</span>
      </button>`).join('')}</div>`
      : '<p class="proto-meta">Für dieses Fahrzeug gibt es noch keine Aufträge oder abgeschlossenen Servicelisten.</p>';
    tools.innerHTML = '<button class="btn-sec no-print" data-act="akte-new-order" type="button">+ Neuer Auftrag</button>';
    return;
  }
  if (tab === 'teile' || tab === 'oele') {
    const cols = tab === 'teile' ? TEILE_COLS : OELE_COLS, rows = S.akte[tab] || [];
    if (admin) tools.innerHTML = `<button class="btn-sec no-print" data-act="akte-add-row" type="button">+ ${tab === 'teile' ? 'Ersatzteil' : 'Ölsorte'}</button>`;
    box.innerHTML = rows.length ? `<table class="service-table ak-table">
      <thead><tr>${cols.map(c => `<th>${c[1]}</th>`).join('')}${admin ? '<th class="no-print"></th>' : ''}</tr></thead>
      <tbody>${rows.map((r, i) => `<tr>${cols.map(([k, l]) => `<td data-l="${l}">${admin
        ? `<input class="ak-in" data-ak="${k}" data-idx="${i}" value="${esc(r[k] || '')}" ${k === 'bg' ? 'list="ak-bg"' : ''} autocomplete="off">`
        : esc(r[k] || '—')}</td>`).join('')}${admin ? `<td class="no-print"><button class="btn-del-row" data-act="akte-del-row" data-idx="${i}" title="Entfernen">✕</button></td>` : ''}</tr>`).join('')}</tbody></table>
      <datalist id="ak-bg">${OEL_BAUGRUPPEN.map(b => `<option value="${b}">`).join('')}</datalist>
      ${admin ? '<p class="proto-meta no-print" id="ak-saved">Änderungen werden automatisch gespeichert.</p>' : ''}`
      : `<p class="proto-meta">${tab === 'teile' ? 'Noch keine Ersatzteile hinterlegt.' : 'Noch keine Ölsorten hinterlegt.'}${admin ? '' : ' Pflegen können das die Admins (SE, KÖ).'}</p>`;
    return;
  }
  if (tab === 'notizen') {
    box.innerHTML = `<div class="ak-note-new no-print">
        <textarea id="ak-note" class="o-ta o-notes" rows="3" placeholder="Notiz zum Fahrzeug, z. B. Auffälligkeit, Absprache, Hinweis …"></textarea>
        <button class="btn-sec" data-act="akte-add-note" type="button">Notiz speichern</button></div>
      ${S.akteNotes.length ? S.akteNotes.map(n => `<div class="ak-note"><div class="ak-note-h"><span>${esc(fmtTs(n.ts))} · <b>${esc(n.von || '')}</b></span>
        ${admin || n.uid === S.store.uid ? `<button class="btn-del-row no-print" data-act="akte-del-note" data-id="${esc(n.id)}" title="Löschen">✕</button>` : ''}</div>
        <div class="ak-note-t">${esc(n.text)}</div></div>`).join('') : '<p class="proto-meta">Noch keine Notizen.</p>'}`;
    return;
  }
  // Bilder, Dokumente, Liebherr-Arbeitsberichte
  const files = S.akteFiles.filter(f => f.kind === tab);
  tools.innerHTML = `<button class="btn-sec no-print" data-act="akte-upload" type="button">+ ${tab === 'bild' ? 'Bilder' : 'Datei'} hinzufügen</button>`;
  const del = (f) => (admin || f.uid === S.store.uid) ? `<span class="ak-fbtns no-print"><button class="btn-del-row ak-ren" data-act="akte-ren-file" data-id="${esc(f.id)}" title="Umbenennen" type="button">✎</button><button class="btn-del-row" data-act="akte-del-file" data-id="${esc(f.id)}" title="Löschen" type="button">✕</button></span>` : '';
  const up = S.akteUpload ? `<p class="ak-up">${esc(S.akteUpload)}</p>` : '';
  if (tab === 'bild') {
    box.innerHTML = up + (files.length ? `<div class="ak-gal">${files.map(f => `<figure class="ak-img">
        <button type="button" data-act="akte-view" data-id="${esc(f.id)}" title="${esc(f.name)}"><img src="${f.thumb || ''}" alt="${esc(f.name)}" loading="lazy"></button>
        <figcaption><span><b class="ak-iname" title="${esc(f.name)}">${esc(f.name)}</b>${esc(fmtTs(f.ts))} · ${esc(f.von || '')}</span>${del(f)}</figcaption></figure>`).join('')}</div>`
      : '<p class="proto-meta">Noch keine Bilder. Am Handy kann direkt mit der Kamera fotografiert werden – am PC Bilder einfach hierher ziehen.</p>');
  } else {
    box.innerHTML = up + (files.length ? `<div class="ak-files">${files.map(f => `<div class="ak-file">
        <button type="button" class="ak-file-b" data-act="akte-view" data-id="${esc(f.id)}"><span class="ak-ext">${esc((f.name.split('.').pop() || 'DATEI').slice(0, 4).toUpperCase())}</span>
          <span><b>${esc(f.name)}</b><small>${esc(fmtSize(f.size))} · ${esc(fmtTs(f.ts))} · ${esc(f.von || '')}</small></span></button>${del(f)}</div>`).join('')}</div>`
      : `<p class="proto-meta">Noch keine ${tab === 'lbh' ? 'Liebherr-Arbeitsberichte' : 'Dokumente'}. PDF, Bilder, Word/Excel bis 15 MB – über „+ Datei hinzufügen“ oder einfach hierher ziehen.</p>`);
  }
}
/* Datei umbenennen (Fahrzeugakte / Auftragsanhänge): die Endung bleibt erhalten, wenn sie beim Tippen wegfällt */
async function renameFileDlg(coll, pid, f) {
  const m = String(f.name || '').match(/^(.*?)(\.[A-Za-z0-9]{1,5})$/), ext = m ? m[2] : '';
  let name = ((await promptModal('Neuer Dateiname:', 'Umbenennen', { value: f.name || '', wide: true, selectTo: m ? m[1].length : null })) || '').replace(/\s*\n\s*/g, ' ').trim();
  if (!name || name === f.name) return;
  name = name.replace(/[\\/:*?"<>|]+/g, '-').slice(0, 190);
  if (ext && !name.toLowerCase().endsWith(ext.toLowerCase())) name += ext;
  try { await S.store.renameFile(coll, pid, f.id, name, S.me); showToast('Umbenannt'); }
  catch (e) { if (e && e.code === 'permission-denied') showToast('Nur wer die Datei hochgeladen hat (oder SE/KÖ) darf sie umbenennen'); else showToast(e.message || 'Umbenennen fehlgeschlagen'); }
}
const fmtSize = (b) => !b ? '' : b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1024 / 1024).toFixed(1).replace('.', ',') + ' MB';

/* Ersatzteile / Ölsorten: Eingaben sammeln und kurz danach speichern (nur Admins) */
let akteSaveTimer = null;
function onAkteInput(t) {
  if (!amAdmin()) return;
  const tab = S.akteTab, rows = (S.akte[tab] = (S.akte[tab] || []).slice());
  const i = +t.dataset.idx; rows[i] = { ...rows[i], [t.dataset.ak]: t.value };
  S.akteDirty = true; const el = $('ak-saved'); if (el) el.textContent = 'wird gespeichert …';
  clearTimeout(akteSaveTimer); akteSaveTimer = setTimeout(saveAkteNow, 700);
}
function saveAkteNow() {
  clearTimeout(akteSaveTimer); akteSaveTimer = null;
  if (!S.akteDirty || !S.openVehId || !amAdmin()) return;
  S.akteDirty = false;
  const clean = (l) => (l || []).map(r => Object.fromEntries(Object.entries(r).map(([k, x]) => [k, String(x || '').trim()])));
  S.store.saveAkte(S.openVehId, { teile: clean(S.akte.teile), oele: clean(S.akte.oele) }, S.me)
    .then(() => { const el = $('ak-saved'); if (el && !S.akteDirty) el.textContent = 'gespeichert ' + new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); })
    .catch((err) => { if (err && err.code === 'permission-denied') adminRejected(); else showToast('Speichern fehlgeschlagen'); });
}
function flushAkteSave() { if (akteSaveTimer) saveAkteNow(); }

/* Dateien: Bilder werden verkleinert (max. 1600 px), alles andere bis 15 MB unverändert abgelegt */
const bufToB64 = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
function loadImg(file) { return new Promise((res, rej) => { const u = URL.createObjectURL(file), im = new Image(); im.onload = () => { URL.revokeObjectURL(u); res(im); }; im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('Bild konnte nicht gelesen werden')); }; im.src = u; }); }
function scaleImg(im, max, q) {
  const k = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas');
  c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
  c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', q);
}
async function uploadAkteFiles(files) {
  const vid = S.openVehId, kind = S.akteTab; if (!vid || !['bild', 'dok', 'lbh'].includes(kind)) return;
  let done = 0;
  for (const file of files) {
    try {
      S.akteUpload = `Lade hoch: ${file.name} …`; renderAkte();
      let meta, b64;
      if (file.type.startsWith('image/') && file.type !== 'image/svg+xml') {
        const im = await loadImg(file);
        const full = kind === 'bild' ? scaleImg(im, 1600, 0.82) : null;
        b64 = full ? full.split(',')[1] : bufToB64(await file.arrayBuffer());
        meta = { kind, name: full ? file.name.replace(/\.[^.]+$/, '') + '.jpg' : file.name, type: full ? 'image/jpeg' : file.type, size: Math.round(b64.length * 0.75), thumb: scaleImg(im, 320, 0.7) };
      } else {
        if (kind === 'bild') throw new Error(`„${file.name}“ ist kein Bild`);
        if (file.size > 15 * 1024 * 1024) throw new Error(`„${file.name}“ ist größer als 15 MB`);
        b64 = bufToB64(await file.arrayBuffer());
        meta = { kind, name: file.name, type: file.type || 'application/octet-stream', size: file.size };
      }
      await S.store.addAkteFile(vid, meta, b64, S.me, (p) => { S.akteUpload = `Lade hoch: ${file.name} … ${Math.round(p * 100)} %`; const el = document.querySelector('.ak-up'); if (el) el.textContent = S.akteUpload; });
      done++;
    } catch (e) { showToast(e.message || 'Hochladen fehlgeschlagen'); }
  }
  S.akteUpload = ''; if (S.view === 'vehicle') renderAkte();
  if (done) showToast(done === 1 ? 'Datei gespeichert' : done + ' Dateien gespeichert');
}
async function viewAkteFile(fid) {
  const f = S.akteFiles.find(x => x.id === fid); if (!f) return;
  showToast('Wird geladen …');
  try {
    const b64 = await S.store.getAkteFile(S.openVehId, fid);
    const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([u], { type: f.type || 'application/octet-stream' }));
    if (f.kind === 'bild' || (f.type || '').startsWith('image/')) {
      const ov = $('setup');
      ov.innerHTML = `<div class="setup-card ak-lb"><img src="${url}" alt="${esc(f.name)}">
        <div class="setup-back" style="display:flex;justify-content:space-between;gap:10px"><a class="link-btn" href="${url}" download="${esc(f.name)}">Herunterladen</a>
        <button class="link-btn" data-v="close" type="button">Schließen</button></div></div>`;
      ov.classList.remove('hidden');
      ov.onclick = (e) => { if (e.target === ov || e.target.closest('[data-v="close"]')) { ov.classList.add('hidden'); ov.onclick = null; URL.revokeObjectURL(url); } };
    } else {
      const a = document.createElement('a'); a.href = url; a.download = f.name;
      if ((f.type || '') === 'application/pdf') { a.target = '_blank'; a.removeAttribute('download'); }
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  } catch (e) { showToast(e.message || 'Datei konnte nicht geladen werden'); }
}

/* ---------- Fuhrpark direkt im Blatt bearbeiten ---------- */
const feTimers = {};
function toggleFleetEdit(on) {
  if (!amAdmin()) return;
  const next = on === undefined ? !S.fleetEdit : on;
  if (!next) flushFleetEdit();
  S.fleetEdit = next; renderFleet();
  if (next) showToast('Bearbeitungsmodus an – Änderungen werden automatisch gespeichert');
}
function onFleetInput(t) {
  const vid = t.dataset.vid, f = t.dataset.fe;
  if (!S.fleetEdit || !amAdmin()) return;
  (S.fePending[vid] = S.fePending[vid] || {})[f] = t.value.trim();
  if (f === 'typ') t.classList.toggle('fe-err', !t.value.trim());
  clearTimeout(feTimers[vid]); feTimers[vid] = setTimeout(() => saveFleetRow(vid), 700);
}
function saveFleetRow(vid) {
  clearTimeout(feTimers[vid]); delete feTimers[vid];
  const p = S.fePending[vid]; if (!p) return;
  const v = S.vehicles.find(x => x.id === vid); if (!v) { delete S.fePending[vid]; return; }
  const data = {};
  VEHICLE_FIELDS.forEach(f => { data[f] = p[f] !== undefined ? p[f] : (v[f] || ''); });
  if (!data.typ) { showToast('„Fahrzeug / Typ“ darf nicht leer sein – nicht gespeichert'); return; }
  if (v.letzterServiceVon && data.letzterService === v.letzterService) data.letzterServiceVon = v.letzterServiceVon;
  delete S.fePending[vid];
  Object.assign(v, data);
  S.store.saveVehicle(vid, data, S.me).catch((err) => { if (err && err.code === 'permission-denied') adminRejected(); });
}
function flushFleetEdit() { Object.keys(S.fePending).forEach(saveFleetRow); }
function printMarkedFleet() {
  if (!S.fleetMarked.size) return;
  document.body.classList.add('print-marked');
  const done = () => { document.body.classList.remove('print-marked'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  try { window.print(); } catch (e) { done(); showToast('Drucken wird von diesem Browser nicht unterstützt'); }
  setTimeout(() => { if (!window.matchMedia('print').matches) done(); }, 1500);
}
function selectVehicle(id) {
  S.selVeh = S.selVeh === id ? null : id;
  document.querySelectorAll('#fleet-list .fleet-row').forEach(r => {
    const on = r.dataset.vid === S.selVeh; r.classList.toggle('sel', on); r.setAttribute('aria-selected', on);
  });
}

/* Nur die Termine eines Fahrzeugs bearbeiten (UVV, HU, SP, Tacho, letzter Service) – ohne Stammdaten.
   Admins ändern alles, Mitarbeiter nur den letzten Service (wie in den Firebase-Regeln). */
const DUE_EDIT = [['uvv', 'UVV fällig'], ['hu', 'HU fällig'], ['sp', 'SP fällig'], ['tacho', 'Tachoprüfung fällig'], ['letzterService', 'Letzter Service']];
function addMonthsIso(iso, n) {
  const base = /^\d{4}-\d{2}-\d{2}/.test(iso || '') ? new Date(iso.slice(0, 10) + 'T00:00:00') : new Date(todayIso() + 'T00:00:00');
  const d = new Date(base); d.setMonth(d.getMonth() + n);
  if (d.getDate() !== base.getDate()) d.setDate(0);   // z. B. 31. → letzter Tag des Monats
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function openDueDialog(vid, focus) {
  const v = S.vehicles.find(x => x.id === vid); if (!v || !amAdmin()) return;   // Mitarbeiter: nur lesen
  const ov = $('setup');
  const row = ([k, l]) => `<div class="dd-row"><label for="dd-${k}">${l}</label>
      <div class="dd-in"><input id="dd-${k}" type="date" value="${esc(v[k] || '')}">
        ${k === 'letzterService' ? '<button type="button" class="btn-sec dd-q" data-dd="today" data-k="letzterService">Heute</button>'
          : `<button type="button" class="btn-sec dd-q" data-dd="1" data-k="${k}" title="1 Monat weiter">+1 M</button><button type="button" class="btn-sec dd-q" data-dd="6" data-k="${k}" title="6 Monate weiter">+6 M</button><button type="button" class="btn-sec dd-q" data-dd="12" data-k="${k}" title="1 Jahr weiter">+1 J</button><button type="button" class="btn-sec dd-q" data-dd="24" data-k="${k}" title="2 Jahre weiter">+2 J</button>`}<button type="button" class="dd-x" data-dd="clear" data-k="${k}" title="Leeren" aria-label="${l} leeren">✕</button></div></div>`;
  ov.innerHTML = `<div class="setup-card dd-card">${cardHead}
    <h3>Termine · ${esc(v.code || '')} ${esc(v.typ || '')}</h3>
    <p class="proto-meta">${esc([v.hersteller, v.kz].filter(Boolean).join(' · '))}</p>
    <form id="dd-form" novalidate>${DUE_EDIT.map(row).join('')}
      <p class="proto-meta dd-hint">„+1 M / +6 M / +1 J / +2 J“ rechnet vom eingetragenen Termin weiter (ohne Termin: ab heute).${v.letzterServiceVon ? ` Letzter Service eingetragen von ${esc(monteurLabel(v.letzterServiceVon))}.` : ''}</p>
      <button class="btn-big" type="submit">Speichern</button></form>
    <div class="setup-err" id="dd-err"></div>
    <div class="setup-back"><button class="link-btn" data-dd="close" type="button">Abbrechen</button></div></div>`;
  ov.classList.remove('hidden');
  setTimeout(() => { const f = focus && $('dd-' + focus); if (f) f.focus(); }, 30);
  const close = () => { ov.classList.add('hidden'); ov.onclick = null; ov.onsubmit = null; };
  ov.onclick = (e) => {
    const b = e.target.closest('[data-dd]'); if (!b) return;
    if (b.dataset.dd === 'close') { close(); return; }
    const inp = $('dd-' + b.dataset.k); if (!inp) return;
    inp.value = b.dataset.dd === 'clear' ? '' : b.dataset.dd === 'today' ? todayIso() : addMonthsIso(inp.value, +b.dataset.dd);
    inp.classList.add('dd-changed');
  };
  ov.onsubmit = async (e) => {
    e.preventDefault();
    const cur = S.vehicles.find(x => x.id === vid) || v, val = (k) => $('dd-' + k).value.trim();
    const changed = DUE_EDIT.map(([k]) => k).filter(k => val(k) !== (cur[k] || ''));
    if (!changed.length) { close(); return; }
    const btn = ov.querySelector('#dd-form button[type="submit"]'); btn.disabled = true; $('dd-err').textContent = 'Wird gespeichert …';
    try {
      const data = {}; VEHICLE_FIELDS.forEach(f => { data[f] = cur[f] || ''; });
      DUE_EDIT.forEach(([k]) => { data[k] = val(k); });
      data.letzterServiceVon = changed.includes('letzterService') ? (val('letzterService') ? S.me || '' : '') : (cur.letzterServiceVon || '');
      await S.store.saveVehicleNow(vid, data, S.me);
      close(); showToast('Termine gespeichert');
    } catch (err) {
      btn.disabled = false;
      if (err && err.code === 'permission-denied') { close(); adminRejected(); return; }
      $('dd-err').textContent = (err && err.message) || 'Speichern fehlgeschlagen';
    }
  };
}

/* Fahrzeug anzeigen / bearbeiten (bearbeiten nur Admins) */
function openVehicle(id) {
  const v = id ? S.vehicles.find(x => x.id === id) : {};
  if (id && !v) return;
  const admin = amAdmin();
  const ov = $('setup');
  const field = (f, label, type = 'text', ph = '') => `<div class="field"><label for="vf-${f}">${label}</label>
    <input id="vf-${f}" type="${type}" value="${esc(v[f] || '')}" placeholder="${esc(ph)}" ${admin ? '' : 'disabled'} autocomplete="off"></div>`;
  ov.innerHTML = `<div class="setup-card veh-card">${cardHead}
    <h3>${id ? esc(vehicleLabel(v) || 'Fahrzeug') : 'Neues Fahrzeug'}</h3>
    ${admin ? '' : '<p>Nur Admins (SE, KÖ) können Fahrzeuge ändern.</p>'}
    <form id="veh-form" novalidate>
      <div class="veh-grid">
        <div class="field"><label for="vf-gruppe">Gruppe</label>
          <input id="vf-gruppe" list="vf-gruppen" value="${esc(v.gruppe || '')}" placeholder="z. B. Krane" ${admin ? '' : 'disabled'} autocomplete="off">
          <datalist id="vf-gruppen">${[...new Set([...FLEET_GROUPS, ...fleetGroups()])].filter(Boolean).map(g => `<option value="${esc(g)}">`).join('')}</datalist></div>
        ${field('code', 'ID (Kurzcode)', 'text', 'z. B. 088')}
        ${field('hersteller', 'Hersteller', 'text', 'z. B. Liebherr')}
        ${field('typ', 'Fahrzeug / Typ *', 'text', 'z. B. MK 88 Plus')}
        ${field('kz', 'Kennzeichen', 'text', 'z. B. OD-KS 088')}
        ${field('fahrer', 'Fahrer', 'text', 'z. B. Müller')}
        ${field('werk', 'Werk-Nr.', 'text', 'z. B. 110 128')}
        ${field('baujahr', 'Baujahr', 'text', 'z. B. 03/2021')}
        ${field('fin', 'Fahrgestellnr. (FIN)')}
        ${field('uvv', 'UVV fällig am', 'date')}
        ${field('hu', 'HU fällig am', 'date')}
        ${field('sp', 'SP fällig am', 'date')}
        ${field('tacho', 'Tachoprüfung fällig am', 'date')}
        ${field('letzterService', 'Letzter Service', 'date')}
      </div>
      ${v.letzterServiceVon ? `<p style="font-size:12px;margin-top:-4px">Letzter Service eingetragen von ${esc(monteurLabel(v.letzterServiceVon))}.</p>` : ''}
      ${admin ? '<button class="btn-big" type="submit">Speichern</button>' : ''}
      <div class="setup-err" id="veh-err"></div>
    </form>
    <div class="setup-back" style="display:flex;justify-content:space-between;gap:10px">
      ${admin && id ? '<button class="link-btn" data-v="delete" type="button" style="color:#c53030">Fahrzeug löschen</button>' : '<span></span>'}
      <button class="link-btn" data-v="close" type="button">${admin ? 'Abbrechen' : 'Schließen'}</button>
    </div>
  </div>`;
  ov.classList.remove('hidden');
  const close = () => { ov.classList.add('hidden'); ov.onclick = null; ov.onsubmit = null; };
  if (admin) setTimeout(() => $(id ? 'vf-kz' : 'vf-code').focus(), 30);
  ov.onclick = async (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    if (b.dataset.v === 'close') { close(); return; }
    if (b.dataset.v === 'delete') {
      if (!(await confirmModal(`Fahrzeug „${vehicleLabel(v)}“ aus dem Fuhrpark löschen? Abgeschlossene Protokolle bleiben erhalten.`, 'Löschen'))) return;
      try { await S.store.deleteVehicle(id); close(); showToast('Fahrzeug gelöscht'); }
      catch (err) { if (err && err.code === 'permission-denied') { close(); adminRejected(); } else showToast('Löschen fehlgeschlagen'); }
    }
  };
  ov.onsubmit = async (e) => {
    e.preventDefault();
    if (!amAdmin()) return;
    const data = {};
    VEHICLE_FIELDS.forEach(f => { data[f] = $('vf-' + f).value.trim(); });
    if (!data.typ) { $('veh-err').textContent = 'Bitte „Fahrzeug / Typ“ eintragen.'; $('vf-typ').focus(); return; }
    const dup = S.vehicles.find(x => x.id !== id && ((data.code && x.code === data.code) || (data.kz && x.kz === data.kz)));
    if (dup && !(await confirmModal(`Es gibt schon „${vehicleLabel(dup)}“ mit derselben ID oder demselben Kennzeichen. Trotzdem speichern?`, 'Speichern', false))) return;
    if (v.letzterServiceVon && data.letzterService === v.letzterService) data.letzterServiceVon = v.letzterServiceVon;
    try {
      await S.store.saveVehicle(id || null, data, S.me);
      close();
      showToast(id ? 'Fahrzeug gespeichert' : 'Fahrzeug angelegt');
    } catch (err) { if (err && err.code === 'permission-denied') { close(); adminRejected(); } else $('veh-err').textContent = 'Speichern fehlgeschlagen.'; }
  };
}

function markEmptyDate() { $('fDate').classList.toggle('is-empty', !$('fDate').value); }

/* ---------- Monteure (Mehrfachauswahl) ---------- */
function buildMonteurPanel() {
  const panel = $('ms-panel');
  panel.innerHTML = '';
  MONTEURE.forEach(m => {
    const label = document.createElement('label');
    label.className = 'ms-opt';
    label.innerHTML = '<input type="checkbox" class="chk-monteur"><code></code><span></span>';
    label.querySelector('input').value = m.code;
    label.querySelector('code').textContent = m.code;
    label.querySelector('span').textContent = m.name;
    panel.appendChild(label);
  });
}
function renderMonteure() {
  document.querySelectorAll('.chk-monteur').forEach(cb => { cb.checked = draft.monteure.includes(cb.value); });
  const names = draft.monteure.map(monteurLabel);
  $('ms-value').textContent = names.length ? names.join(', ') : 'Monteur(e) auswählen …';
  $('ms-value').classList.toggle('empty', !names.length);
  $('ms-print').textContent = names.join(', ');
}

/* ---------- Vorlage bearbeiten ---------- */
function rowEditHtml(it) {
  return `
    <tr data-iid="${esc(it.id)}">
      <td class="center no-print row-drag-cell"><span class="drag-handle row-drag-handle" title="Gedrückt halten zum Verschieben">⠿</span></td>
      <td contenteditable="true" class="editable-cell item-edit">${esc(it.text)}</td>
      <td class="center no-print"><button class="btn-del-row" data-act="delete-row" title="Prüfpunkt löschen">✕</button></td>
    </tr>`;
}
function groupEditHtml(g) {
  return `
    <div class="box" data-gid="${esc(g.id)}">
      <div class="sec-title">
        <div class="title-left">
          <span class="drag-handle no-print" title="Gedrückt halten zum Verschieben">⠿</span>
          <span class="sec-title-text" contenteditable="true" spellcheck="false">${esc(g.title)}</span>
        </div>
        <div class="no-print">
          <button class="btn-sec" data-act="copy-group" title="Gruppe kopieren, um sie in einer anderen Kategorie einzufügen">📋 Kopieren</button>
          <button class="btn-sec btn-danger" data-act="delete-group">🗑️ Gruppe löschen</button>
        </div>
      </div>
      <table class="service-table">
        <thead><tr>
          <th class="col-drag no-print"></th>
          <th class="col-desc" style="width:auto">Prüfpunkt / Arbeitsschritt</th>
          <th class="col-act no-print"></th>
        </tr></thead>
        <tbody>${g.items.map(rowEditHtml).join('')}</tbody>
      </table>
      <div class="box-actions no-print">
        <button class="btn-sec" data-act="add-row">+ Prüfpunkt hinzufügen</button>
      </div>
    </div>`;
}
function renderEdit() {
  $('groups-container').innerHTML = S.editTpl.groups.map(groupEditHtml).join('');
  initDrag();
  updatePasteButton();
}

/* Vorlage aus der Bearbeitungsansicht auslesen */
function readEditDom() {
  const groups = [];
  document.querySelectorAll('#groups-container > .box').forEach(box => {
    const title = box.querySelector('.sec-title-text').innerText.replace(/\s+/g, ' ').trim();
    const items = [];
    box.querySelectorAll('tbody tr').forEach(tr => {
      const text = tr.querySelector('.item-edit').innerText.replace(/\s+/g, ' ').trim();
      items.push({ id: tr.dataset.iid, text });
    });
    groups.push({ id: box.dataset.gid, title, items });
  });
  return { groups };
}

let saveTimer = null;
function templateChanged(immediate) {
  S.editTpl = readEditDom();
  clearTimeout(saveTimer);
  const doSave = () => {
    const tpl = cleanTemplate(S.editTpl);
    S.templates[S.cat] = { ...tpl, updatedBy: S.me };
    S.store.saveTemplate(S.cat, tpl, S.me).catch(err => {
      if (err && err.code === 'permission-denied') adminRejected(); else showToast('Speichern fehlgeschlagen');
    });
  };
  if (immediate) doSave(); else saveTimer = setTimeout(doSave, 700);
}
function flushTemplateSave() {
  flushSvcSync();       // laufende Serviceliste eines Auftrags vor jedem Seitenwechsel in den Auftrag schreiben
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; templateChanged(true); }
}
/* Platzhalter und leere Zeilen nicht speichern */
const PLACEHOLDERS = ['neuer prüfpunkt', 'erster prüfpunkt', 'neue hauptgruppe'];
function cleanTemplate(tpl) {
  return {
    groups: tpl.groups.map(g => ({
      id: g.id, title: g.title || 'Hauptgruppe',
      items: g.items.filter(i => i.text)
    }))
  };
}

/* ---------- Ansicht wechseln ---------- */
function render() {
  if (S.view !== 'order' && orderFilesFor) closeOrderFiles();
  if (S.fleetEdit && (S.view !== 'fleet' || !amAdmin())) { flushFleetEdit(); S.fleetEdit = false; }
  if (S.view === 'reorder' && !amAdmin()) S.view = 'stock';   // Bestellvorschläge nur für SE/KÖ
  if ((S.view === 'stats' || S.view === 'lstats' || S.view === 'todo') && !amAdmin()) S.view = 'home';      // Statistik nur für SE/KÖ
  if (S.view === 'list') {
    if (S.edit) renderEdit();
    else { renderFill(); applyHeader(draft.header); renderMonteure(); }
  } else if (S.view === 'archive') renderArchive();
  else if (S.view === 'stats') renderStats();
  else if (S.view === 'lstats') renderLagerStats();
  else if (S.view === 'todo') renderTodos();
  else if (S.view === 'live') renderLive();
  else if (S.view === 'liveview') renderLiveView();
  else if (S.view === 'protocol') renderProtocol();
  else if (S.view === 'fleet') renderFleet();
  else if (S.view === 'vehicle') renderAkte();
  else if (S.view === 'orders') renderOrders();
  else if (S.view === 'order') renderOrder();
  else if (S.view === 'stock') renderStock();
  else if (S.view === 'article') renderArticle();
  else if (S.view === 'reorder') renderReorder();
  renderChrome();
  syncHistory();
}

function switchCategory(cat) {
  flushTemplateSave();
  S.cat = cat;
  lsSet('kds_cat', cat);
  draft = loadDraft(cat);
  S.view = 'list';
  if (S.edit) S.editTpl = structuredClone(tplFor(cat));
  render();
  window.scrollTo(0, 0);
}

/* =====================================================================
   Protokoll abschließen & Archiv
   ===================================================================== */
function buildProtocol() { return buildProtocolFrom(S.cat, draft, S.me); }
function buildProtocolFrom(cat, draft, closedBy) {
  const tpl = tplFor(cat);
  draft = { off: {}, status: {}, notes: {}, monteure: [], header: {}, ...draft };
  const groups = tpl.groups
    .filter(g => !draft.off[g.id])
    .map(g => ({
      title: g.title,
      header: g.items.length === 0,          // absichtlich leere Gruppe = Zwischenüberschrift (z. B. „Service UW“)
      items: g.items.filter(i => !draft.off[i.id]).map(i => {
        const st = draft.status[i.id] || {};
        return { text: i.text, note: draft.notes[i.id] || '', io: !!st.io, nio: !!st.nio, beh: !!st.beh };
      })
    }))
    .filter(g => g.items.length || g.header)   // ganz abgewählte Gruppen fallen weg, Überschriften bleiben
    .map(({ header, ...g }) => g);
  return {
    category: cat,
    header: { ...draft.header },
    monteure: [...draft.monteure],
    closedBy: closedBy || S.me,
    ts: Date.now(),
    groups
  };
}

function protoStats(p) {
  let open = 0, fixed = 0, ok = 0, total = 0;
  (p.groups || []).forEach(g => g.items.forEach(i => {
    total++;
    if (i.nio && !i.beh) open++;
    else if (i.beh) fixed++;
    else if (i.io) ok++;
  }));
  return { open, fixed, ok, total };
}

async function closeProtocol() {
  if (!S.me) { await pickMe(); if (!S.me) return; }
  const fId = $('fId').value.trim();
  if (!fId) { showToast('Bitte zuerst „ID / Fahrzeug“ eintragen'); $('fId').focus(); return; }
  const p = buildProtocol();
  const st = protoStats(p);
  const hint = st.open ? ` ${st.open} Punkt(e) sind n.i.O. und noch nicht behoben.` : '';
  const ok = await confirmModal(`Protokoll für „${fId}“ (${S.cat}) abschließen und ins Archiv übernehmen?${hint} Danach ist die Liste wieder leer für das nächste Fahrzeug.`, 'Abschließen', false);
  if (!ok) return;
  try {
    await S.store.addProtocol(p);
  } catch (e) {
    showToast('Speichern fehlgeschlagen – Protokoll bleibt erhalten');
    return;
  }
  // Beim Fahrzeug im Fuhrpark „letzter Service“ eintragen (nur wenn neuer als der bisherige)
  const veh = p.header.vehId && S.vehicles.find(x => x.id === p.header.vehId);
  const day = (p.header.fDate && /^\d{4}-\d{2}-\d{2}$/.test(p.header.fDate)) ? p.header.fDate : todayIso();
  if (veh && (!veh.letzterService || day > veh.letzterService)) S.store.setLastService(veh.id, day, S.me).catch(() => {});
  draft = emptyDraft();
  saveDraft();
  const oid = p.header.orderId;
  if (oid && S.orders.some(x => x.id === oid)) {          // Serviceliste gehört zu einem Auftrag → dorthin zurück
    openOrder(oid); showToast(`Serviceliste ${p.category} abgeschlossen und im Auftrag abgelegt`); return;
  }
  render();
  window.scrollTo(0, 0);
  showToast('Protokoll gespeichert – zu finden im Archiv');
}

function fmtDate(p) {
  const v = p.header && p.header.fDate;
  if (v && /^\d{4}-\d{2}-\d{2}$/.test(v)) { const [y, m, d] = v.split('-'); return `${d}.${m}.${y}`; }
  const d = new Date(p.ts || 0);
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function renderArchive() {
  const q = $('arch-search').value.trim().toLowerCase();
  const cat = $('arch-cat').value;
  const list = S.protocols
    .filter(p => !cat || p.category === cat)
    .filter(p => {
      if (!q) return true;
      const hay = [
        p.header && p.header.fId, p.header && p.header.kz, p.header && p.header.werk, p.category, p.closedBy, monteurLabel(p.closedBy),
        ...(p.monteure || []).map(monteurLabel),
        ...(p.groups || []).flatMap(g => [g.title, ...g.items.flatMap(i => [i.text, i.note])])
      ].join(' ').toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));

  const box = $('arch-list');
  if (!list.length) {
    box.innerHTML = `<div class="empty-note">${S.protocols.length ? 'Keine Protokolle zu dieser Suche.' : 'Noch keine abgeschlossenen Protokolle.<br>Über „Protokoll abschließen“ landet eine Serviceliste hier.'}</div>`;
    return;
  }
  box.innerHTML = list.map(p => {
    const st = protoStats(p);
    const badges = [`<span class="badge cat">${esc(p.category)}</span>`];
    if (st.open) badges.push(`<span class="badge bad">${st.open} offen</span>`);
    if (st.fixed) badges.push(`<span class="badge pend">${st.fixed} behoben</span>`);
    if (!st.open && !st.fixed && st.ok) badges.push('<span class="badge ok">i.O.</span>');
    if (p.editedBy) badges.push(`<span class="badge cat" title="bearbeitet von ${esc(p.editedBy)}">✎ bearbeitet</span>`);
    if (p._pending) badges.push('<span class="badge pend" title="Wird übertragen, sobald Netz da ist">⟳</span>');
    const mont = (p.monteure || []).join(', ');
    return `
      <button class="arch-row" data-pid="${esc(p.id)}" type="button">
        <span class="arch-date">${esc(fmtDate(p))}</span>
        <span class="arch-main">
          <span class="veh">${esc((p.header && p.header.fId) || '—')}</span>
          <span class="meta" style="display:block">${mont ? 'Monteure: ' + esc(mont) + ' · ' : ''}abgeschlossen von ${esc(p.closedBy || '?')}</span>
        </span>
        <span class="badges">${badges.join('')}</span>
      </button>`;
  }).join('');
}

function renderProtocol() {
  const p = S.protocols.find(x => x.id === S.openId);
  if (!p) { S.view = 'archive'; S.protoEdit = false; render(); return; }
  const editing = S.protoEdit && amAdmin();
  if (!editing) S.protoEdit = false;
  applyHeader(p.header || {});
  const fmt = (ts) => new Date(ts || 0).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
  $('proto-info').innerHTML = `<b>${esc((p.header && p.header.fId) || '—')}</b> · ${esc(p.category)} · abgeschlossen von ${esc(monteurLabel(p.closedBy || '?'))} am ${esc(fmt(p.ts))}`
    + (p.editedBy ? `<br><small>zuletzt bearbeitet von ${esc(monteurLabel(p.editedBy))} am ${esc(fmt(p.editedAt))}</small>` : '')
    + (editing ? '<br><b style="color:var(--orange-dk)">Bearbeiten – Kopfdaten, Haken, Bemerkungen und Monteure sind änderbar.</b>' : '');
  $('btn-del-proto').classList.toggle('hidden', !amAdmin() || editing);
  $('btn-edit-proto').classList.toggle('hidden', !amAdmin() || editing);
  $('btn-proto-order').classList.toggle('hidden', editing || !protoStats(p).open);
  $('btn-back-proto').classList.toggle('hidden', editing);
  $('btn-save-proto').classList.toggle('hidden', !editing);
  $('btn-cancel-proto').classList.toggle('hidden', !editing);

  const chk = (v) => `<input type="checkbox" class="chk-view" ${v ? 'checked' : ''} tabindex="-1" aria-readonly="true">`;
  const chkEdit = (v, k) => `<input type="checkbox" class="chk-status" data-k="${k}" ${v ? 'checked' : ''} aria-label="${k}">`;
  $('proto-groups').innerHTML = (p.groups || []).map((g, gi) => `
    <div class="box">
      <div class="sec-title"><div class="title-left"><span class="readonly-title">${esc(g.title)}</span></div></div>
      <table class="service-table st-proto">
        <thead><tr>
          <th class="col-desc">Prüfpunkt / Arbeitsschritt</th><th class="col-note">Bemerkung / Zusatz</th>
          <th class="col-status">i.O.${editing ? allIoBox() : ''}</th><th class="col-status">n.i.O.</th><th class="col-status">behoben</th>
        </tr></thead>
        <tbody>${g.items.map((i, ii) => editing ? `
          <tr data-g="${gi}" data-i="${ii}"><td class="item-text">${esc(i.text)}</td>
          <td contenteditable="true" class="editable-cell proto-note">${esc(i.note)}</td>
          <td class="center">${chkEdit(i.io, 'io')}</td><td class="center">${chkEdit(i.nio, 'nio')}</td><td class="center">${chkEdit(i.beh, 'beh')}</td></tr>` : `
          <tr><td class="item-text">${esc(i.text)}</td><td class="note-view">${esc(i.note)}</td>
          <td class="center">${chk(i.io)}</td><td class="center">${chk(i.nio)}</td><td class="center">${chk(i.beh)}</td></tr>`).join('')}
        </tbody>
      </table>
    </div>`).join('');
  if (editing) $('proto-groups').querySelectorAll('.box').forEach(syncAllIo);
  if (editing) {
    $('proto-monteure').innerHTML = MONTEURE.map(m => `
      <label class="ms-opt"><input type="checkbox" class="chk-proto-monteur" value="${esc(m.code)}" ${(p.monteure || []).includes(m.code) ? 'checked' : ''}>
      <code>${esc(m.code)}</code><span>${esc(m.name)}</span></label>`).join('');
  } else {
    $('proto-monteure').textContent = (p.monteure || []).map(monteurLabel).join(', ') || '—';
  }
  $('proto-meta').textContent = '';
}

/* Bearbeitetes Protokoll aus der Ansicht auslesen und speichern (nur Admin) */
async function saveProtocolEdit() {
  const p = S.protocols.find(x => x.id === S.openId);
  if (!p || !amAdmin()) return;
  const groups = (p.groups || []).map(g => ({ ...g, items: g.items.map(i => ({ ...i })) }));
  document.querySelectorAll('#proto-groups tr[data-g]').forEach(tr => {
    const it = groups[+tr.dataset.g].items[+tr.dataset.i];
    it.note = tr.querySelector('.proto-note').innerText.trim();
    ['io', 'nio', 'beh'].forEach(k => { it[k] = tr.querySelector(`.chk-status[data-k="${k}"]`).checked; });
  });
  const header = {};
  HEADER_FIELDS.forEach(id => { header[id] = $(id).value.trim(); });
  if (!header.fId) { showToast('„ID / Fahrzeug“ darf nicht leer sein'); $('fId').focus(); return; }
  const monteure = Array.from(document.querySelectorAll('.chk-proto-monteur:checked')).map(c => c.value);
  const now = Date.now();
  const patch = {
    header, monteure, groups,
    editedBy: S.me, editedAt: now,
    edits: [...(Array.isArray(p.edits) ? p.edits : []), { by: S.me, ts: now }].slice(-50)
  };
  const btn = $('btn-save-proto'); btn.disabled = true;
  try {
    await S.store.updateProtocol(p.id, patch);
    Object.assign(p, patch);
    S.protoEdit = false;
    render();
    showToast('Protokoll gespeichert');
  } catch (e) {
    if (e && e.code === 'permission-denied') adminRejected(); else showToast('Speichern fehlgeschlagen');
  } finally { btn.disabled = false; }
}

/* Vor dem Verlassen einer laufenden Bearbeitung nachfragen */
async function leaveProtoEdit() {
  if (!S.protoEdit) return true;
  if (!(await confirmModal('Änderungen am Protokoll verwerfen?', 'Verwerfen'))) return false;
  S.protoEdit = false;
  return true;
}

/* =====================================================================
   „Ich bin“ & Einrichtung
   ===================================================================== */
function mePickerHtml(sel) {
  return `<div class="pick-grid">${MONTEURE.map(m => { const blk = S.gesperrt.includes(m.code); return `
    <button type="button" class="pick ${m.code === sel ? 'sel' : ''} ${blk ? 'blocked' : ''}" data-code="${esc(m.code)}" ${blk ? 'disabled title="gesperrt"' : ''}>
      <code>${esc(m.code)}${isAdmin(m.code) ? ' <small title="mit PIN">🔒</small>' : ''}</code><span>${esc(m.name)}${blk ? ' · gesperrt' : ''}</span>
    </button>`; }).join('')}</div>`;
}

/* „Ich bin“ für Nicht-Admins (Admins nur über PIN, siehe pickMe) */
function setMe(code) {
  S.me = code;
  S.claim = null;
  lsSet('kds_me', code);
  if (S.store) S.store.setMe(code).catch(() => {});
  if (S.edit) { flushTemplateSave(); S.edit = false; }
  render();
}

function setAdminMe(code, claim) {
  S.me = code;
  S.claim = claim;
  lsSet('kds_me', code);
  render();
  applyTextFixes();
}

/* Einmalige Rechtschreib-Korrektur der Werkstatt-Vorlagen (siehe data.js, TEXT_FIXES).
   Läuft nur auf einem Gerät mit gültigem Admin-Nachweis, je Kategorie einmal. */
let fixingTexts = false;
async function applyTextFixes() {
  if (fixingTexts || !amAdmin() || S.edit) return;
  const todo = CATEGORIES.filter(c => S.templates[c] && Array.isArray(S.templates[c].groups)
    && (S.templates[c].textFix || 0) < TEXT_FIX_VERSION);
  if (!todo.length) return;
  fixingTexts = true;
  const fixed = [];
  try {
    for (const c of todo) {
      const { groups, changed } = fixTemplateTexts(S.templates[c]);
      await S.store.saveTemplate(c, { groups }, S.me);
      S.templates[c] = { ...S.templates[c], groups, textFix: TEXT_FIX_VERSION };
      if (changed) fixed.push(c);
    }
    if (fixed.length) {
      if (S.view === 'list' && !S.edit) renderFill();
      showToast('Rechtschreibung in den Vorlagen korrigiert: ' + fixed.join(', '));
    }
  } catch (e) {
    if (e && e.code === 'permission-denied') adminRejected();
  } finally { fixingTexts = false; }
}

/* Werkstatt-Code + Einladen (nur mit gemeinsamer Ablage) */
function inviteHtml() {
  const ws = S.store && S.store.mode === 'cloud' && S.store.workshop;
  if (!ws || !ws.id) return '';
  return `
    <div class="invite-box">
      <h3>Kollegen einladen</h3>
      <p>Link teilen – wer ihn öffnet, wählt sein Kürzel und tippt auf „Beitreten“.</p>
      <div class="invite-row">
        <span class="invite-code">${esc(ws.id.replace(/(.{4})/g, '$1 ').trim())}</span>
        <button class="btn-sec" data-x="invite" type="button">🔗 Einladen</button>
      </div>
    </div>`;
}

const PIN_RE = /^\d{4,12}$/;
const cardHead = '<div class="wm"><span class="bar"></span><span class="txt">Krandienst <em>Schulz</em></span></div>';

/* PIN-Formular. mode: enter = anmelden · first = allererste PIN festlegen ·
   admin = Admin legt PIN fest/ändert sie · missing = für dieses Kürzel gibt es noch keine PIN */
function pinFormHtml(code, mode) {
  const name = monteurLabel(code);
  if (mode === 'missing') {
    return `<h3>${esc(name)} 🔒</h3>
      <p>Für ${esc(code)} ist noch keine PIN festgelegt. Ein Admin kann sie unter ⚙ Einstellungen → „PIN“ festlegen. Bis dahin bitte ein anderes Kürzel wählen.</p>
      <div class="setup-back"><button class="link-btn" data-x="back" type="button">← Zurück</button></div>`;
  }
  const two = mode !== 'enter';
  const title = mode === 'enter' ? `PIN für ${code}` : (mode === 'admin' && S.pinFlags[code]) ? `Neue PIN für ${code}` : `PIN für ${code} festlegen`;
  const hint = mode === 'enter' ? `${name} ist Admin. Bitte PIN eingeben.`
    : mode === 'first' ? 'Mindestens 4 Ziffern. Die PIN wird nirgends im Klartext gespeichert – gut merken.'
    : S.pinFlags[code] ? 'Mindestens 4 Ziffern. Geräte, die mit der alten PIN angemeldet sind, verlieren dabei ihre Admin-Rechte.'
    : 'Mindestens 4 Ziffern. Danach kann sich ' + name + ' mit dieser PIN anmelden.';
  return `<h3>${esc(title)}</h3><p>${esc(hint)}</p>
    <form id="pin-form" autocomplete="off" novalidate>
      <div class="field"><label for="pin1">PIN</label>
        <input id="pin1" class="pin" type="password" inputmode="numeric" maxlength="12" autocomplete="${two ? 'new-password' : 'current-password'}"></div>
      ${two ? `<div class="field"><label for="pin2">PIN wiederholen</label>
        <input id="pin2" class="pin" type="password" inputmode="numeric" maxlength="12" autocomplete="new-password"></div>` : ''}
      <button class="btn-big" type="submit">${mode === 'enter' ? 'Anmelden' : 'PIN speichern'}</button>
      <div class="setup-err" id="pin-err"></div>
    </form>
    <div class="setup-back"><button class="link-btn" data-x="back" type="button">← Zurück</button></div>`;
}

const fmtCode = (c) => String(c || '').replace(/(.{4})(?=.)/g, '$1 ');

/* ---------- Wiederherstellungs-Code einmalig anzeigen ---------- */
function showRecovery(code, rc, ov) {
  return new Promise(resolve => {
    ov = ov || $('setup');
    ov.innerHTML = `<div class="setup-card">${cardHead}
      <h3>Wiederherstellungs-Code für ${esc(code)}</h3>
      <p>Damit lässt sich die PIN zurücksetzen, falls sie vergessen wird (⚙ Einstellungen → „PIN vergessen?“).
      <b>Jetzt aufschreiben und sicher aufbewahren</b> – der Code wird nur dieses eine Mal angezeigt.</p>
      <div class="rec-code" id="rec-code">${rc.split('-').map(g => `<span>${esc(g)}</span>`).join('<i>-</i>')}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
        <button class="btn-sec" type="button" data-r="copy">📋 Kopieren</button>
      </div>
      <button class="btn-big" type="button" data-r="ok">Ich habe den Code notiert</button>
    </div>`;
    ov.classList.remove('hidden');
    const prevClick = ov.onclick, prevSubmit = ov.onsubmit;
    ov.onsubmit = null;
    ov.onclick = async (e) => {
      const r = e.target.closest('[data-r]');
      if (!r) return;
      if (r.dataset.r === 'copy') {
        try { await navigator.clipboard.writeText(rc); showToast('Code kopiert'); } catch (err) { showToast('Bitte abschreiben'); }
        return;
      }
      ov.onclick = prevClick; ov.onsubmit = prevSubmit;
      resolve();
    };
  });
}

/* ---------- Dunkelmodus ---------- */
const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
function themePref() { return lsGet('kds_theme', 'auto'); }
function applyTheme() {
  const pref = themePref();
  const dark = pref === 'dark' || (pref === 'auto' && darkQuery && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener('change', applyTheme);
/* Schriftgröße je Gerät (Standard: etwas größer für bessere Lesbarkeit, v. a. am Handy) */
function uiZoom() { const z = parseFloat(lsGet('kds_zoom', '1.1')); return z > 0.8 && z < 1.6 ? z : 1.1; }
function applyZoom() { document.documentElement.style.setProperty('--ui-zoom', String(uiZoom())); }

/* ---------- Einstellungen (Zahnrad oben rechts) ---------- */
function openSettings() {
  const ov = $('setup');
  let screen = 'main', ctx = {};
  const others = () => ADMINS.filter(c => c !== S.me);
  const pinField = (id, label, auto) => `<div class="field"><label for="${id}">${label}</label>
      <input id="${id}" class="pin" type="password" inputmode="numeric" maxlength="12" autocomplete="${auto || 'off'}"></div>`;
  const back = '<div class="setup-back"><button class="link-btn" data-s="main" type="button">← Zurück</button></div>';

  const html = () => {
    if (screen === 'change') return `<h3>Meine PIN ändern (${esc(S.me)})</h3>
      <p>Geräte, die mit der alten PIN angemeldet sind, verlieren dabei ihre Admin-Rechte.</p>
      <form id="set-form" novalidate>${pinField('old-pin', 'Aktuelle PIN', 'current-password')}${pinField('new-pin1', 'Neue PIN', 'new-password')}${pinField('new-pin2', 'Neue PIN wiederholen', 'new-password')}
      <button class="btn-big" type="submit">PIN ändern</button><div class="setup-err" id="set-err"></div></form>${back}`;
    if (screen === 'other') return `<h3>PIN für ${esc(ctx.code)} ${S.pinFlags[ctx.code] ? 'zurücksetzen' : 'festlegen'}</h3>
      <p>Neue PIN für ${esc(monteurLabel(ctx.code))}. Danach wird ein Wiederherstellungs-Code für ${esc(ctx.code)} angezeigt – bitte an ${esc(ctx.code)} weitergeben.</p>
      <form id="set-form" novalidate>${pinField('new-pin1', 'Neue PIN', 'new-password')}${pinField('new-pin2', 'Neue PIN wiederholen', 'new-password')}
      <button class="btn-big" type="submit">PIN speichern</button><div class="setup-err" id="set-err"></div></form>${back}`;
    if (screen === 'share') {
      const sh = appShareInfo(), enc = encodeURIComponent;
      return `<h3>📲 App weitergeben</h3>
        <p>Link an den Kollegen schicken oder den QR-Code mit dessen Handy abfotografieren lassen. Danach wählt er sein Kürzel${sh.ws ? ' und tippt auf „Beitreten“' : ''}.</p>
        <div class="sh-qr" id="sh-qr" aria-label="QR-Code zur App"></div>
        <div class="sh-link"><span>${esc(sh.url)}</span></div>
        <div class="sh-btns">
          ${navigator.share ? '<button class="btn-big" type="button" data-s="share-native">📤 Teilen …</button>' : ''}
          <a class="btn-sec" href="https://wa.me/?text=${enc(sh.text)}" target="_blank" rel="noopener">💬 WhatsApp</a>
          <a class="btn-sec" href="mailto:?subject=${enc('KDS Betriebsportal – Krandienst Schulz')}&body=${enc(sh.text)}">✉ E-Mail</a>
          <a class="btn-sec" href="sms:?&body=${enc(sh.text)}">💬 SMS</a>
          <button class="btn-sec" type="button" data-s="share-copy">⧉ Link kopieren</button>
        </div>
        <p style="font-size:13px;margin-top:12px"><b>Als App aufs Handy:</b> Link öffnen, dann
          <b>Android/Chrome:</b> Menü ⋮ → „App installieren“ bzw. „Zum Startbildschirm hinzufügen“ ·
          <b>iPhone/Safari:</b> Teilen-Symbol → „Zum Home-Bildschirm“.</p>
        ${sh.ws ? '<p style="font-size:12px;color:var(--muted)">Der Link enthält den Werkstatt-Code – nur an eigene Mitarbeiter weitergeben. Gesperrte Kürzel kommen trotzdem nicht hinein.</p>' : ''}
        ${back}`;
    }
    if (screen === 'switch') {
      const ws = S.store.workshop;
      return `<h3>Andere Werkstatt beitreten</h3>
        <p>Dieses Gerät ist gerade in der Werkstatt <b class="ws-inline">${esc(ws ? fmtCode(ws.id) : '–')}</b>.
        Den Code der richtigen Werkstatt findet ein Kollege dort unter „Nutzer“ → „Kollegen einladen“.</p>
        <form id="set-form" novalidate>
          <div class="field"><label for="sw-code">Werkstatt-Code</label>
            <input id="sw-code" class="code" maxlength="24" autocomplete="off" placeholder="XXXX XXXX XXXX XXXX"></div>
          <p style="font-size:13px">Danach Kürzel wählen (SE/KÖ mit der PIN <b>dieser</b> Werkstatt) und „Beitreten“ tippen.
          Die bisherige Werkstatt wird auf diesem Gerät verlassen – ihre Daten bleiben erhalten.</p>
          <button class="btn-big" type="submit">Wechseln</button>
          <div class="setup-err" id="set-err"></div>
        </form>${back}`;
    }
    if (screen === 'import') {
      const m = ctx.mig;
      const cats = m ? CATEGORIES.filter(c => m.templates[c]) : [];
      const count = (t) => ({ g: t.groups.length, i: t.groups.reduce((n, g) => n + g.items.length, 0) });
      return `<h3>Daten aus alter Version übernehmen</h3>
        <p>So geht's: <b>1.</b> Auf dem PC, auf dem die alte Serviceliste benutzt wurde, die
        <a href="tools/KDS-Datenexport.html" download="KDS-Datenexport.html">Export-Datei herunterladen</a>,
        im <b>selben Browser</b> öffnen und „Als Datei speichern“ wählen. <b>2.</b> Die entstandene
        Datei <code>KDS-Altdaten.json</code> hier auswählen.</p>
        <form id="set-form" novalidate>
          <div class="field"><label for="imp-file">${ctx.fileName ? 'Andere Datei wählen' : 'Datei'}</label>
            <input id="imp-file" type="file" accept=".json,application/json"></div>
          ${ctx.fileName && m ? `<p style="margin:0 0 8px;font-size:13px">Eingelesen: <b>${esc(ctx.fileName)}</b></p>` : ''}
          ${ctx.err ? `<div class="setup-err">${esc(ctx.err)}</div>` : ''}
          ${m ? `
            ${cats.length ? `
            <p style="margin:6px 0"><b>Vorlagen</b> – Haken setzen, welche <b>für alle Geräte ersetzt</b> werden
            (vorausgewählt nur, wo die Werkstatt noch die eingebaute Standardliste nutzt):</p>
            <div class="set-list" style="margin-bottom:10px">
              ${cats.map(c => { const a = count(m.templates[c]), b = count(tplFor(c)); return `
                <label class="set-btn" style="cursor:pointer"><span><input type="checkbox" class="imp-cat" value="${esc(c)}" ${S.templates[c] ? '' : 'checked'} style="margin-right:8px">${esc(c)}</span>
                <small>alt: ${a.g} Gruppen / ${a.i} Punkte · jetzt: ${b.g} / ${b.i}</small></label>`; }).join('')}
            </div>
            <label style="display:flex;gap:8px;align-items:flex-start;font-size:14px;margin-bottom:12px">
              <input type="checkbox" id="imp-drafts" style="margin-top:3px">
              <span>Auch die damals <b>laufenden Eingaben</b> (Fahrzeug, Haken, Bemerkungen, Monteure) auf <b>dieses Gerät</b> übernehmen – ersetzt die aktuelle, noch nicht abgeschlossene Liste der gewählten Kategorien.</span>
            </label>` : ''}
            ${m.fleet && m.fleet.length ? `
            <p style="margin:6px 0"><b>Fuhrpark</b> – vorhandene Fahrzeuge bleiben unverändert, nur neue werden angelegt:</p>
            <div class="set-list" style="margin-bottom:12px">
              <label class="set-btn" style="cursor:pointer"><span><input type="checkbox" id="imp-fleet" ${newVehicles(m.fleet).length ? 'checked' : ''} style="margin-right:8px">Fahrzeuge übernehmen</span>
              <small>${m.fleet.length} in der Datei · ${newVehicles(m.fleet).length} neu</small></label>
            </div>` : ''}
            ${cats.length || (m.fleet && m.fleet.length) ? '<button class="btn-big" type="submit">Übernehmen</button>'
              : '<div class="setup-err">In der Datei sind weder Listen noch Fahrzeuge der alten Version enthalten.</div>'}` : ''}
          <div class="setup-err" id="set-err"></div>
        </form>${back}`;
    }
    if (screen === 'duexls') {
      const M = ctx.match, fd = (d) => d ? fmtDay(d) : '—';
      const hit = M ? M.filter(x => x.v) : [], chg = hit.filter(x => x.ch.length), miss = M ? M.filter(x => !x.v) : [];
      const nT = chg.reduce((s, x) => s + x.ch.length, 0), over = chg.reduce((s, x) => s + x.ch.filter(k => x.v[k]).length, 0);
      const cell = (x, k) => !x[k] ? `<td class="mono dx-same">${esc(fd(x.v[k]))}</td>` : x.ch.includes(k)
        ? `<td class="mono"><span class="dx-new">${esc(fd(x[k]))}</span>${x.v[k] ? `<small class="dx-old">vorher ${esc(fd(x.v[k]))}</small>` : ''}</td>` : `<td class="mono dx-same">${esc(fd(x[k]))}</td>`;
      return `<h3>Prüftermine aus Excel eintragen</h3>
        <p>Excel-Liste mit den Spalten <b>ID, Kennzeichen, TÜV (bzw. HU), SP, Tacho</b> auswählen. Die Fahrzeuge werden über die <b>ID</b> zugeordnet
        (sonst über das Kennzeichen). TÜV wird als <b>HU</b> eingetragen. Leere Zellen löschen keine vorhandenen Termine.</p>
        <form id="set-form" novalidate>
          <div class="field"><label for="dx-file">${ctx.fileName ? 'Andere Datei wählen' : 'Excel-Datei'}</label>
            <input id="dx-file" type="file" accept=".xls,.xlsx,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></div>
          ${ctx.loading ? '<p>Datei wird gelesen …</p>' : ''}
          ${ctx.err ? `<div class="setup-err">${esc(ctx.err)}</div>` : ''}
          ${M ? `
            <div class="dx-sum">
              <span class="badge ok">${hit.length} von ${M.length} Zeilen zugeordnet</span>
              <span class="badge pend">${chg.length} Fahrzeuge · ${nT} Termine neu/geändert${over ? ` (${over} überschrieben)` : ''}</span>
              ${miss.length ? `<span class="badge bad">${miss.length} nicht gefunden</span>` : ''}
            </div>
            ${chg.length ? `<div class="dx-scroll"><table class="service-table dx-table"><thead><tr><th>Fahrzeug</th><th>HU</th><th>SP</th><th>Tacho</th></tr></thead>
              <tbody>${chg.map(x => `<tr><td><b>${esc(x.v.code || '')}</b> ${esc(x.v.typ || '')}${x.by === 'Kennzeichen' ? '<small class="dx-old">über Kennzeichen</small>' : ''}${x.kzDiff ? `<small class="dx-old">Kennzeichen Liste: ${esc(x.kz)} · Fuhrpark: ${esc(x.v.kz || '—')}</small>` : ''}</td>
                ${cell(x, 'hu')}${cell(x, 'sp')}${cell(x, 'tacho')}</tr>`).join('')}</tbody></table></div>` : '<p>Alle Termine stimmen schon – nichts zu ändern.</p>'}
            ${miss.length ? `<details class="dx-miss"><summary>${miss.length} Zeilen ohne passendes Fahrzeug (werden übersprungen)</summary>
              <ul>${miss.map(x => `<li><b>${esc(x.code ? '#' + x.code : 'ohne ID')}</b> ${esc([x.hersteller, x.typ, x.kz].filter(Boolean).join(' · '))}</li>`).join('')}</ul></details>` : ''}
            ${M.some(x => x.note) ? `<p class="dx-note">Hinweise aus der Liste (werden nicht übernommen): ${M.filter(x => x.note).map(x => `<b>#${esc(x.code)}</b> ${esc(x.note)}`).join(' · ')}</p>` : ''}
            ${chg.length ? `<button class="btn-big" type="submit">${chg.length} Fahrzeuge aktualisieren</button>` : ''}` : ''}
          <div class="setup-err" id="set-err"></div>
        </form>
        <div class="setup-back"><button class="link-btn" data-s="main" type="button">← Zurück</button></div>`;
    }
    if (screen === 'fleetxls') {
      const L = ctx.fleet, by = {};
      (L || []).forEach(v => { by[v.gruppe || 'Ohne Gruppe'] = (by[v.gruppe || 'Ohne Gruppe'] || 0) + 1; });
      const same = L ? L.filter(v => S.vehicles.some(o => o.code && o.code === v.code)).length : 0;
      return `<h3>Fuhrpark aus Excel ersetzen</h3>
        <p>Die Fahrzeugliste (wie „Fz.-Ident-Nr.“) auswählen. Gelesen wird das Blatt mit den Gruppen
        (KRANE, Ladekrane, Zugmaschinen …) und den Spalten Id-Nr., Hersteller, Fahrzeug, Kennzeichen, Fahrer,
        Fahrgestellnummer, Werk-Nr. und B-Jahr. Das Blatt „Verkauf“ wird nicht übernommen.</p>
        <form id="set-form" novalidate>
          <div class="field"><label for="fx-file">${ctx.fileName ? 'Andere Datei wählen' : 'Excel-Datei'}</label>
            <input id="fx-file" type="file" accept=".xls,.xlsx,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></div>
          ${ctx.loading ? '<p>Datei wird gelesen …</p>' : ''}
          ${ctx.err ? `<div class="setup-err">${esc(ctx.err)}</div>` : ''}
          ${L ? `
            <p style="margin:6px 0 4px">Eingelesen: <b>${esc(ctx.fileName)}</b> – Blatt „${esc(ctx.sheet)}“</p>
            <div class="set-list" style="margin-bottom:10px">
              ${Object.entries(by).map(([g, n]) => `<div class="set-btn" style="cursor:default">${esc(g)} <small>${n} Fahrzeuge</small></div>`).join('')}
            </div>
            <label style="display:flex;gap:8px;align-items:flex-start;font-size:14px;margin-bottom:12px">
              <input type="checkbox" id="fx-keep" checked style="margin-top:3px">
              <span>Termine (UVV, HU, SP, letzter Service) von Fahrzeugen mit <b>gleicher ID</b> behalten – betrifft ${same} von ${L.length}.
              Die Excel-Liste enthält keine Termine.</span>
            </label>
            <p class="setup-err" style="margin-bottom:10px">Achtung: Alle ${S.vehicles.length} Fahrzeuge im Fuhrpark werden gelöscht und durch die ${L.length} aus der Datei ersetzt.</p>
            <button class="btn-big btn-danger-big" type="submit">Fuhrpark ersetzen (${L.length} Fahrzeuge)</button>` : ''}
          <div class="setup-err" id="set-err"></div>
        </form>${back}`;
    }
    if (screen === 'block') {
      const c = ctx.code, blk = S.gesperrt.includes(c);
      const n = S.memberList.filter(m => m.monteur === c).length;
      return `<h3>${esc(monteurLabel(c))} ${blk ? 'entsperren' : 'sperren'}</h3>
        ${blk ? `<p><b>${esc(c)}</b> ist gesperrt. Beim Entsperren kann das Kürzel wieder gewählt werden, und gesperrte Geräte
          können der Werkstatt mit dem Code oder Einladungslink wieder beitreten.</p>`
        : `<p>Nach dem Sperren kann niemand mehr <b>${esc(c)}</b> als Nutzer wählen. ${n ? `<b>${n} ${n === 1 ? 'Gerät ist' : 'Geräte sind'}</b> gerade als ${esc(c)} angemeldet – ${n === 1 ? 'es verliert' : 'sie verlieren'} sofort den Zugriff und ${n === 1 ? 'kann' : 'können'} nicht erneut beitreten.` : 'Gerade ist kein Gerät als ' + esc(c) + ' angemeldet.'}</p>
          <p style="font-size:13px">Bereits erfasste Protokolle, Aufträge und Buchungen von ${esc(c)} bleiben erhalten.</p>`}
        <form id="set-form" novalidate>
          <button class="btn-big ${blk ? '' : 'btn-danger-big'}" type="submit">${blk ? 'Entsperren' : esc(c) + ' sperren'}</button>
          <div class="setup-err" id="set-err"></div>
        </form>${back}`;
    }
    if (screen === 'forgot') return `<h3>PIN vergessen?</h3>
      <p>Mit dem Wiederherstellungs-Code, der beim Festlegen der PIN angezeigt wurde, eine neue PIN setzen.
      Ohne Code: Der andere Admin kann die PIN unter ⚙ Einstellungen zurücksetzen.</p>
      <form id="set-form" novalidate>
        <div class="field"><label for="fg-code">Kürzel</label>
          <select id="fg-code">${ADMINS.map(c => `<option value="${esc(c)}">${esc(monteurLabel(c))}</option>`).join('')}</select></div>
        <div class="field"><label for="fg-rec">Wiederherstellungs-Code</label>
          <input id="fg-rec" class="code" maxlength="24" autocomplete="off" placeholder="XXXX-XXXX-XXXX-XXXX"></div>
        ${pinField('new-pin1', 'Neue PIN', 'new-password')}${pinField('new-pin2', 'Neue PIN wiederholen', 'new-password')}
        <button class="btn-big" type="submit">PIN zurücksetzen</button><div class="setup-err" id="set-err"></div></form>${back}`;
    // Hauptseite
    const t = themePref();
    const admin = amAdmin();
    const cloud = S.store && S.store.mode === 'cloud';
    const myFlag = S.pinFlags[S.me] || {};
    return `<h3>⚙ Einstellungen</h3>
      <div class="set-section" style="border-top:0;margin-top:6px;padding-top:0">
        <h4>Darstellung</h4>
        <div class="seg" role="group" aria-label="Darstellung">
          <button type="button" data-theme-set="light" class="${t === 'light' ? 'on' : ''}">☀︎ Hell</button>
          <button type="button" data-theme-set="dark" class="${t === 'dark' ? 'on' : ''}">☾ Dunkel</button>
          <button type="button" data-theme-set="auto" class="${t === 'auto' ? 'on' : ''}">Automatisch</button>
        </div>
        <p style="margin:6px 0 0;font-size:12px">„Automatisch“ folgt der Einstellung des Geräts. Gilt nur für dieses Gerät. Gedruckt wird immer hell.</p>
        <h4 style="margin-top:14px">Schriftgröße</h4>
        <div class="seg" role="group" aria-label="Schriftgröße">
          ${[['1', 'Normal'], ['1.1', 'Größer'], ['1.2', 'Groß'], ['1.3', 'Sehr groß']].map(([z, l]) => `<button type="button" data-zoom-set="${z}" class="${String(uiZoom()) === z ? 'on' : ''}">${l}</button>`).join('')}
        </div>
        <p style="margin:6px 0 0;font-size:12px">Vergrößert Schrift und Bedienelemente auf diesem Gerät. Der Ausdruck bleibt unverändert.</p>
      </div>
      <div class="set-section">
        <h4>App weitergeben</h4>
        <div class="set-list">
          <button class="set-btn" type="button" data-s="share">📲 App an Mitarbeiter senden <small>WhatsApp, E-Mail, SMS, QR-Code</small></button>
        </div>
      </div>
      <div class="set-section">
        <h4>PIN (Admins ${esc(ADMINS.join(', '))})</h4>
        <div class="set-list">
          ${admin ? `
          <button class="set-btn" type="button" data-s="change">Meine PIN ändern <small>${esc(S.me)}</small></button>
          <button class="set-btn" type="button" data-s="newrec">Neuen Wiederherstellungs-Code erstellen <small>${myFlag.rec ? 'ersetzt den alten' : 'noch keiner vorhanden'}</small></button>
          ${others().map(c => `<button class="set-btn" type="button" data-s="other" data-code="${esc(c)}">PIN für ${esc(c)} ${S.pinFlags[c] ? 'zurücksetzen' : 'festlegen'} <small>${esc(monteurLabel(c))}</small></button>`).join('')}
          ` : `<p style="margin:0 0 4px;font-size:13px">PIN ändern und für andere zurücksetzen können angemeldete Admins.</p>`}
          <button class="set-btn" type="button" data-s="forgot">PIN vergessen? <small>mit Wiederherstellungs-Code</small></button>
        </div>
      </div>
      ${cloud && S.store.workshop ? `
      <div class="set-section">
        <h4>Werkstatt</h4>
        <div class="set-list">
          <button class="set-btn" type="button" data-s="switch">Andere Werkstatt beitreten <small>jetzt: ${esc(fmtCode(S.store.workshop.id))}</small></button>
        </div>
      </div>` : ''}
      ${admin && cloud ? `
      <div class="set-section">
        <h4>Nutzer sperren</h4>
        <div class="set-list">
          ${MONTEURE.filter(m => !isAdmin(m.code)).map(m => { const blk = S.gesperrt.includes(m.code), n = S.memberList.filter(x => x.monteur === m.code).length; return `
          <button class="set-btn ${blk ? 'set-blocked' : ''}" type="button" data-s="block" data-code="${esc(m.code)}">${esc(m.code)} · ${esc(m.name)}
            <small>${blk ? '⛔ gesperrt – antippen zum Entsperren' : (n ? n + (n === 1 ? ' Gerät' : ' Geräte') + ' · aktiv' : 'aktiv')}</small></button>`; }).join('')}
        </div>
      </div>` : ''}
      ${admin ? `
      <div class="set-section">
        <h4>Daten</h4>
        <div class="set-list">
          <button class="set-btn" type="button" data-s="fleetxls">Fuhrpark aus Excel ersetzen <small>Fahrzeugliste .xls / .xlsx</small></button>
          <button class="set-btn" type="button" data-s="duexls">Prüftermine aus Excel eintragen <small>TÜV/HU, SP, Tacho je Fahrzeug</small></button>
          <button class="set-btn" type="button" data-s="stats">📊 Statistik Aufträge <small>Woche, Monat, Jahr, je Fahrzeug</small></button>
          <button class="set-btn" type="button" data-s="lstats">📦 Statistik Lager <small>Verbrauch, Wareneingang, Lagerwert</small></button>
          <button class="set-btn" type="button" data-s="import">Daten aus alter Version übernehmen <small>KDS-Altdaten.json</small></button>
        </div>
      </div>` : ''}
      ${cloud ? '' : '<p style="font-size:12px;margin-top:14px">Probemodus: Einstellungen gelten nur auf diesem Gerät.</p>'}
      <div class="setup-back"><button class="link-btn" data-s="close" type="button">Schließen</button></div>`;
  };
  const draw = () => {
    ov.innerHTML = `<div class="setup-card">${cardHead}${html()}</div>`;
    ov.classList.remove('hidden');
    const f = ov.querySelector('input'); if (f && screen !== 'main') f.focus();
    if (screen === 'share') loadQR().then(() => { const q = $('sh-qr'); if (q) q.innerHTML = qrSvg(appShareInfo().url); }).catch(() => { const q = $('sh-qr'); if (q) q.remove(); });
  };
  const close = () => { ov.classList.add('hidden'); ov.onclick = null; ov.onsubmit = null; ov.onchange = null; };
  draw();

  ov.onchange = async (e) => {
    if (e.target.id === 'dx-file' && e.target.files.length) {
      const file = e.target.files[0];
      ctx = { fileName: file.name, loading: true }; draw();
      try {
        if (file.size > 10 * 1024 * 1024) throw new Error('Die Datei ist zu groß.');
        const XLSX = await loadXLSX();
        const wb = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' });
        let list = [];
        for (const n of wb.SheetNames) { list = parseDueRows(XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: '' })); if (list.length) break; }
        if (!list.length) throw new Error('Keine Tabelle mit den Spalten „ID“ und „TÜV“ bzw. „HU“ gefunden.');
        ctx = { fileName: file.name, match: matchDueRows(list) };
      } catch (ex) { ctx = { fileName: file.name, err: ex.message || 'Die Datei konnte nicht gelesen werden.' }; }
      draw(); return;
    }
    if (e.target.id === 'fx-file' && e.target.files.length) {
      const file = e.target.files[0];
      ctx = { fileName: file.name, loading: true }; draw();
      try {
        if (file.size > 10 * 1024 * 1024) throw new Error('Die Datei ist zu groß.');
        const XLSX = await loadXLSX();
        const wb = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' });
        const name = wb.SheetNames.find(n => /id/i.test(n) && !/verkauf/i.test(n)) || wb.SheetNames[0];
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '' });
        const list = parseFleetRows(rows);
        if (!list.length) throw new Error('In der Datei wurden keine Fahrzeuge gefunden (erste Spalte = Id-Nr.).');
        ctx = { fileName: file.name, sheet: name, fleet: list };
      } catch (ex) { ctx = { fileName: file.name, err: ex.message || 'Die Datei konnte nicht gelesen werden.' }; }
      draw(); return;
    }
    if (e.target.id !== 'imp-file' || !e.target.files.length) return;
    const file = e.target.files[0];
    ctx = { err: '', mig: null, fileName: file.name };
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error('Die Datei ist zu groß für eine Export-Datei.');
      const data = JSON.parse(await file.text());
      if (!data || data.format !== 'kds-legacy-export' || typeof data.keys !== 'object' || !data.keys) throw new Error('Das ist keine KDS-Export-Datei.');
      const map = {};
      Object.entries(data.keys).forEach(([k, v]) => { if (typeof v === 'string') map[k] = v; });
      ctx.mig = migrateOldData(storeFromMap(map));
      ctx.mig.fleet = legacyFleet(storeFromMap(map));
    } catch (ex) {
      ctx.err = ex instanceof SyntaxError ? 'Die Datei konnte nicht gelesen werden (kein gültiges JSON).' : (ex.message || 'Die Datei konnte nicht gelesen werden.');
    }
    draw();
  };

  ov.onclick = async (e) => {
    const th = e.target.closest('[data-theme-set]');
    if (th) { lsSet('kds_theme', th.dataset.themeSet); applyTheme(); draw(); return; }
    const zm = e.target.closest('[data-zoom-set]');
    if (zm) { lsSet('kds_zoom', zm.dataset.zoomSet); applyZoom(); draw(); return; }
    const b = e.target.closest('[data-s]');
    if (!b) return;
    const go = b.dataset.s;
    if (go === 'close') { close(); return; }
    if (go === 'share-native') { const sh = appShareInfo();
      try { await navigator.share({ title: 'KDS Betriebsportal', text: sh.msg, url: sh.url }); } catch (err) { if (!err || err.name !== 'AbortError') showToast('Teilen nicht möglich – Link kopieren'); } return; }
    if (go === 'share-copy') { const sh = appShareInfo();
      try { await navigator.clipboard.writeText(sh.url); showToast('Link kopiert'); } catch (err) { showToast(sh.url); } return; }
    if (go === 'stats') { if (!amAdmin()) return; close(); S.view = 'stats'; render(); window.scrollTo(0, 0); return; }
    if (go === 'lstats') { if (!amAdmin()) return; close(); S.lstats = null; S.view = 'lstats'; render(); window.scrollTo(0, 0); return; }
    if (go === 'newrec') {
      if (!amAdmin()) return;
      if (!(await confirmModal(`Neuen Wiederherstellungs-Code für ${S.me} erstellen? Ein alter Code wird damit ungültig.`, 'Erstellen', false))) return;
      try {
        const rc = await S.store.createRecovery(S.me);
        S.pinFlags = { ...S.pinFlags, [S.me]: { set: true, rec: true } };
        await showRecovery(S.me, rc, ov);
        screen = 'main'; draw();
      } catch (err) { showToast(err.message || 'Das hat nicht geklappt'); }
      return;
    }
    screen = go; ctx = { code: b.dataset.code };
    draw();
  };

  async function doImport() {
    const err = $('set-err'), btn = ov.querySelector('#set-form button[type="submit"]');
    const cats = Array.from(ov.querySelectorAll('.imp-cat:checked')).map(c => c.value);
    const withDrafts = $('imp-drafts') && $('imp-drafts').checked;
    const fleetNew = ($('imp-fleet') && $('imp-fleet').checked) ? newVehicles(ctx.mig.fleet || []) : [];
    if (!cats.length && !fleetNew.length) { err.textContent = 'Bitte etwas zum Übernehmen anhaken (oder es gibt keine neuen Fahrzeuge).'; return; }
    if (!amAdmin()) { err.textContent = 'Bitte zuerst als Admin anmelden.'; return; }
    if (S.store.mode === 'cloud' && !navigator.onLine) { err.textContent = 'Zum Übernehmen wird Internet gebraucht.'; return; }
    const what = [cats.length ? `Vorlagen ${cats.join(', ')} für alle Geräte ersetzen` : '', fleetNew.length ? `${fleetNew.length} Fahrzeuge in den Fuhrpark übernehmen` : ''].filter(Boolean).join(' und ');
    if (!(await confirmModal(what.charAt(0).toUpperCase() + what.slice(1) + '?', 'Übernehmen', !!cats.length))) return;
    btn.disabled = true; err.textContent = 'Wird übernommen …';
    try {
      flushTemplateSave();
      for (const c of cats) {
        const tpl = cleanTemplate(fixTemplateTexts(ctx.mig.templates[c]));   // bekannte Tippfehler gleich mit korrigieren
        await S.store.saveTemplate(c, tpl, S.me);
        S.templates[c] = { ...tpl, updatedBy: S.me };
        if (withDrafts && ctx.mig.drafts[c]) lsSet(draftKey(c), JSON.stringify(ctx.mig.drafts[c]));
      }
      for (const v of fleetNew) await S.store.saveVehicleNow(null, v, S.me);
      draft = loadDraft(S.cat);
      if (S.edit) { S.edit = false; S.editTpl = null; }
      render();
      showToast('Übernommen: ' + [...cats, fleetNew.length ? fleetNew.length + ' Fahrzeuge' : ''].filter(Boolean).join(', '));
      screen = 'main'; ctx = {}; draw();
    } catch (ex) {
      console.error(ex);
      if (ex && ex.code === 'permission-denied') { close(); adminRejected(); return; }
      err.textContent = 'Übernehmen fehlgeschlagen – bitte erneut versuchen.';
      btn.disabled = false;
    }
  }

  ov.onsubmit = async (e) => {
    e.preventDefault();
    if (screen === 'import') { await doImport(); return; }
    if (screen === 'duexls') {
      const err = $('set-err'), btn = ov.querySelector('#set-form button[type="submit"]');
      if (!amAdmin()) { err.textContent = 'Bitte zuerst als Admin anmelden.'; return; }
      const chg = (ctx.match || []).filter(x => x.v && x.ch.length); if (!chg.length) return;
      if (S.store.mode === 'cloud' && !navigator.onLine) { err.textContent = 'Dafür wird Internet gebraucht.'; return; }
      if (!(await confirmModal(`Prüftermine bei ${chg.length} Fahrzeugen eintragen?`, 'Eintragen', false))) return;
      btn.disabled = true; let done = 0, failed = 0;
      for (let i = 0; i < chg.length; i += 20) {
        await Promise.all(chg.slice(i, i + 20).map(async (x) => {
          const v = S.vehicles.find(o => o.id === x.v.id) || x.v, data = {};
          VEHICLE_FIELDS.forEach(f => { data[f] = v[f] || ''; });
          x.ch.forEach(k => { data[k] = x[k]; });
          if (v.letzterServiceVon) data.letzterServiceVon = v.letzterServiceVon;
          try { await S.store.saveVehicleNow(v.id, data, S.me); done++; } catch (ex) { failed++; if (ex && ex.code === 'permission-denied') throw ex; }
        })).catch(() => {});
        err.textContent = `Wird eingetragen … ${done} / ${chg.length}`;
      }
      if (failed) { btn.disabled = false; err.textContent = `${done} eingetragen, ${failed} fehlgeschlagen – bitte nochmal versuchen.`; ctx.match = matchDueRows(ctx.match); draw(); return; }
      close(); showToast(`Prüftermine bei ${done} Fahrzeugen eingetragen`);
      if (S.view === 'fleet') renderFleet();
      return;
    }
    if (screen === 'fleetxls') {
      const err = $('set-err'), btn = ov.querySelector('#set-form button[type="submit"]');
      if (!amAdmin()) { err.textContent = 'Bitte zuerst als Admin anmelden.'; return; }
      if (!ctx.fleet) return;
      if (!(await confirmModal(`Alle ${S.vehicles.length} Fahrzeuge löschen und ${ctx.fleet.length} aus der Excel-Liste übernehmen?`, 'Ersetzen'))) return;
      const keep = $('fx-keep') && $('fx-keep').checked;
      const list = ctx.fleet.map(v => {
        const d = {}; VEHICLE_FIELDS.forEach(f => { d[f] = v[f] || ''; });
        const o = keep && S.vehicles.find(x => x.code && x.code === v.code);
        if (o) { ['uvv', 'hu', 'sp', 'tacho', 'letzterService', 'letzterServiceVon'].forEach(f => { if (o[f]) d[f] = o[f]; }); }
        return d;
      });
      btn.disabled = true; err.textContent = 'Wird ersetzt …';
      try {
        flushFleetEdit();
        const r = await S.store.replaceFleet(list, S.me);
        S.selVeh = null;
        showToast(`Fuhrpark ersetzt: ${r.added} Fahrzeuge übernommen, ${r.deleted} alte entfernt`);
        close(); if (S.view !== 'fleet') { S.view = 'fleet'; render(); }
      } catch (ex) { btn.disabled = false; err.textContent = ex.message || 'Das hat nicht geklappt'; }
      return;
    }
    if (screen === 'block') {
      const err = $('set-err'), btn = ov.querySelector('#set-form button[type="submit"]');
      if (!amAdmin()) { err.textContent = 'Bitte zuerst als Admin anmelden.'; return; }
      const c = ctx.code, blk = !S.gesperrt.includes(c);
      btn.disabled = true; err.textContent = blk ? 'Wird gesperrt …' : 'Wird entsperrt …';
      try {
        const n = await S.store.setBlocked(c, blk);
        S.gesperrt = blk ? [...new Set([...S.gesperrt, c])] : S.gesperrt.filter(x => x !== c);
        showToast(blk ? `${c} gesperrt${n ? ' – ' + n + (n === 1 ? ' Gerät' : ' Geräte') + ' ausgesperrt' : ''}` : `${c} entsperrt`);
        screen = 'main'; draw();
      } catch (ex) { btn.disabled = false; err.textContent = ex.message || 'Das hat nicht geklappt'; }
      return;
    }
    if (screen === 'switch') {
      const err = $('set-err');
      const code = $('sw-code').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (code.length !== 16) { err.textContent = 'Der Werkstatt-Code hat 16 Zeichen.'; return; }
      if (S.store.workshop && code === S.store.workshop.id) { err.textContent = 'In dieser Werkstatt ist das Gerät bereits.'; return; }
      if (!navigator.onLine) { err.textContent = 'Zum Wechseln wird Internet gebraucht.'; return; }
      if (!(await confirmModal('Die bisherige Werkstatt auf diesem Gerät verlassen und der neuen beitreten?', 'Wechseln', false))) return;
      if (S.edit) flushTemplateSave();
      S.store.leave();
      lsSet('kds_me', '');                 // Kürzel wird beim Beitreten neu gewählt (Admins mit PIN der neuen Werkstatt)
      location.href = location.pathname + '?code=' + code;
      return;
    }
    const err = $('set-err'), btn = ov.querySelector('#set-form button[type="submit"]');
    const p1 = $('new-pin1').value.trim(), p2 = $('new-pin2').value.trim();
    if (!PIN_RE.test(p1)) { err.textContent = 'Die neue PIN besteht aus 4 bis 12 Ziffern.'; return; }
    if (p1 !== p2) { err.textContent = 'Die beiden Eingaben der neuen PIN stimmen nicht überein.'; return; }
    btn.disabled = true; err.textContent = 'Wird geprüft …';
    try {
      if (screen === 'change') {
        if (!amAdmin()) throw new Error('Bitte zuerst als Admin anmelden.');
        const old = $('old-pin').value.trim();
        await S.store.claimAdmin(S.me, old).catch(() => { throw new Error('Aktuelle PIN falsch.'); });
        await S.store.setPin(S.me, p1);
        const claim = await S.store.claimAdmin(S.me, p1);
        setAdminMe(S.me, claim);
        showToast('PIN geändert');
      } else if (screen === 'other') {
        if (!amAdmin()) throw new Error('Bitte zuerst als Admin anmelden.');
        const rc = await S.store.setPin(ctx.code, p1, { recovery: true });
        S.pinFlags = { ...S.pinFlags, [ctx.code]: { set: true, rec: true } };
        await showRecovery(ctx.code, rc, ov);
        showToast(`PIN für ${ctx.code} gespeichert`);
      } else if (screen === 'forgot') {
        const code = $('fg-code').value, rec = $('fg-rec').value;
        if (rec.replace(/[^A-Za-z0-9]/g, '').length !== 16) throw new Error('Der Wiederherstellungs-Code hat 16 Zeichen.');
        const res = await S.store.resetPinWithRecovery(code, rec, p1);
        S.pinFlags = { ...S.pinFlags, [code]: { set: true, rec: true } };
        if (S.edit) { flushTemplateSave(); S.edit = false; }
        setAdminMe(code, res.claim);
        await showRecovery(code, res.recovery, ov);
        showToast(`Neue PIN für ${code} gesetzt – angemeldet als ${code}`);
      }
      screen = 'main'; draw();
    } catch (ex) {
      console.error(ex);
      err.textContent = (ex && ex.message) || 'Das hat nicht geklappt.';
      btn.disabled = false;
    }
  };
}

/* Auswahl „Ich bin“ als Dialog – Admins (SE, KÖ) nur mit PIN */
function pickMe(allowCancel = true, notice = '') {
  return new Promise(resolve => {
    const ov = $('setup');
    let pinCtx = null;
    const shell = (inner) => { ov.innerHTML = `<div class="setup-card">${cardHead}${inner}</div>`; ov.classList.remove('hidden'); };
    const close = (v) => { ov.classList.add('hidden'); ov.onclick = null; ov.onsubmit = null; resolve(v); };
    const showPicker = () => {
      pinCtx = null;
      shell(`
        ${notice ? `<p class="setup-err">${esc(notice)}</p>` : ''}
        <h3>Wer bist du?</h3>
        <p>Gilt für dieses Gerät. Im Archiv steht dann, wer ein Protokoll abgeschlossen hat. 🔒 = nur mit PIN.</p>
        ${mePickerHtml(S.me)}
        ${inviteHtml()}
        ${allowCancel ? '<div class="setup-back"><button class="link-btn" data-x="cancel" type="button">Schließen</button></div>' : ''}`);
    };
    const showPin = (code, mode) => {
      pinCtx = { code, mode };
      shell(pinFormHtml(code, mode));
      const i = $('pin1'); if (i) i.focus();
    };
    showPicker();

    ov.onclick = async (e) => {
      if (e.target.closest('[data-x="invite"]')) { invite(); return; }
      if (e.target.closest('[data-x="back"]')) { showPicker(); return; }
      if (e.target.closest('[data-x="cancel"]')) { close(null); return; }
      const b = e.target.closest('.pick');
      if (!b) return;
      const code = b.dataset.code;
      if (!isAdmin(code)) { setMe(code); close(code); return; }
      if (amAdmin() && S.me === code) { close(code); return; }
      let flags = S.pinFlags;
      try { flags = await S.store.getPinFlags(); S.pinFlags = flags; } catch (err) { /* offline: bekannter Stand */ }
      if (flags[code]) showPin(code, 'enter');
      else if (!Object.keys(flags).length) showPin(code, 'first');
      else showPin(code, 'missing');
    };

    ov.onsubmit = async (e) => {
      e.preventDefault();
      if (!pinCtx) return;
      const { code, mode } = pinCtx;
      const p1 = $('pin1').value.trim(), p2 = $('pin2') ? $('pin2').value.trim() : p1;
      const err = $('pin-err'), btn = ov.querySelector('#pin-form button[type="submit"]');
      if (!PIN_RE.test(p1)) { err.textContent = 'Die PIN besteht aus 4 bis 12 Ziffern.'; return; }
      if (p1 !== p2) { err.textContent = 'Die beiden Eingaben stimmen nicht überein.'; return; }
      btn.disabled = true; err.textContent = 'Wird geprüft …';
      try {
        let rc = null;
        if (mode === 'first' || mode === 'admin') {
          rc = await S.store.setPin(code, p1, { recovery: mode === 'first' });
          S.pinFlags = { ...S.pinFlags, [code]: { set: true, rec: !!rc || !!(S.pinFlags[code] && S.pinFlags[code].rec) } };
        }
        if (mode === 'enter' || mode === 'first' || (mode === 'admin' && code === S.me)) {
          const claim = await S.store.claimAdmin(code, p1);
          setAdminMe(code, claim);
          if (rc) await showRecovery(code, rc, ov);
          showToast(mode === 'enter' ? `Angemeldet als ${code}` : `PIN für ${code} gespeichert`);
          close(code);
          return;
        }
        showToast(`PIN für ${code} gespeichert`);
        showPicker();
      } catch (ex) {
        console.error(ex);
        err.textContent = (ex && ex.message) || 'Das hat nicht geklappt.';
        btn.disabled = false;
        $('pin1').value = ''; if ($('pin2')) $('pin2').value = '';
        $('pin1').focus();
      }
    };
  });
}

/* Erster Start mit Firebase: Werkstatt anlegen oder beitreten */
function runSetup(message) {
  return new Promise(resolve => {
    const ov = $('setup');
    const urlCode = new URLSearchParams(location.search).get('code') || '';
    let me = S.me;
    const draw = (err) => {
      ov.innerHTML = `
        <div class="setup-card">
          <div class="wm"><span class="bar"></span><span class="txt">Krandienst <em>Schulz</em></span></div>
          ${message ? `<p class="setup-err">${esc(message)}</p>` : ''}
          <h3>1. Wer bist du?</h3>
          <p>Gilt für dieses Gerät. Admins (${esc('SE, KÖ')}) dürfen Vorlagen ändern.</p>
          ${mePickerHtml(me)}
          ${isAdmin(me) ? `
          <div class="field" style="margin-top:12px">
            <label for="setup-pin1">PIN für ${esc(me)} 🔒</label>
            <input id="setup-pin1" type="password" inputmode="numeric" maxlength="12" autocomplete="off">
          </div>
          <div class="field">
            <label for="setup-pin2">PIN wiederholen – nur bei „Neue Werkstatt anlegen“</label>
            <input id="setup-pin2" type="password" inputmode="numeric" maxlength="12" autocomplete="off">
          </div>` : ''}
          <h3 style="margin-top:22px">2. Werkstatt beitreten</h3>
          <p>Den 16-stelligen Code bekommst du von einem Kollegen (Seitenleiste → „Einladen“).</p>
          <div class="field">
            <label for="join-code">Werkstatt-Code</label>
            <input id="join-code" class="code" maxlength="24" autocomplete="off" value="${esc(urlCode)}" placeholder="XXXX XXXX XXXX XXXX">
          </div>
          <button class="btn-big" data-x="join" type="button">Beitreten</button>
          <div class="or">— oder, nur beim allerersten Gerät —</div>
          <button class="btn-big alt" data-x="create" type="button">Neue Werkstatt anlegen</button>
          <div class="setup-err" id="setup-err">${esc(err || '')}</div>
        </div>`;
    };
    draw();
    ov.classList.remove('hidden');
    const busy = (on) => ov.querySelectorAll('.btn-big').forEach(b => { b.disabled = on; });
    ov.onclick = async (e) => {
      const pick = e.target.closest('.pick');
      if (pick) {
        const code = $('join-code') ? $('join-code').value : urlCode;
        me = pick.dataset.code; draw(); $('join-code').value = code; return;
      }
      const x = e.target.closest('[data-x]');
      if (!x) return;
      if (!me) {
        $('setup-err').textContent = 'Bitte zuerst oben unter „1. Wer bist du?“ dein Kürzel antippen.';
        const grid = ov.querySelector('.pick-grid');
        grid.classList.remove('attention'); void grid.offsetWidth; grid.classList.add('attention');
        grid.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      let pin = '';
      if (isAdmin(me)) {
        pin = $('setup-pin1').value.trim();
        const pin2 = $('setup-pin2').value.trim();
        if (!PIN_RE.test(pin)) { $('setup-err').textContent = `Bitte die PIN für ${me} eingeben (4 bis 12 Ziffern).`; $('setup-pin1').focus(); return; }
        if (x.dataset.x === 'create' && pin !== pin2) { $('setup-err').textContent = 'Die beiden PIN-Eingaben stimmen nicht überein.'; $('setup-pin2').focus(); return; }
      }
      busy(true);
      $('setup-err').textContent = '';
      try {
        if (x.dataset.x === 'join') {
          await S.store.joinWorkshop($('join-code').value, me, pin);
        } else {
          let seed = null;
          if (isAdmin(me)) {
            seed = {};
            const mig = lsJson('kds_migrated_templates', {}) || {};
            CATEGORIES.forEach(c => { seed[c] = mig[c] || defaultTemplate(c); });
          }
          const res = await S.store.createWorkshop('Krandienst Schulz', me, seed, pin);
          if (res && res.recovery) await showRecovery(me, res.recovery, ov);
        }
        S.me = me; lsSet('kds_me', me);
        if (isAdmin(me)) { S.claim = await S.store.getClaim(); S.pinFlags = await S.store.getPinFlags(); }
        if (urlCode) history.replaceState(null, '', location.pathname);
        ov.classList.add('hidden'); ov.onclick = null;
        resolve();
      } catch (err) {
        console.error(err);
        $('setup-err').textContent = err && err.message ? err.message : 'Das hat nicht geklappt.';
        busy(false);
      }
    };
  });
}

/* Link + Text zum Weitergeben der App (mit Werkstatt-Code, wenn gemeinsame Ablage) */
function appShareInfo() {
  const ws = S.store && S.store.mode === 'cloud' && S.store.workshop;
  const url = location.origin + location.pathname + (ws && ws.id ? '?code=' + ws.id : '');
  const msg = 'KDS Betriebsportal – Krandienst Schulz (Servicelisten, Werkstattaufträge, Fuhrpark, Lager). Link öffnen, eigenes Kürzel wählen'
    + (ws && ws.id ? ' und „Beitreten“ tippen' : '') + '. Tipp: über das Browser-Menü „Zum Startbildschirm hinzufügen“ – dann läuft es wie eine App.';
  return { url, msg, text: msg + '\n' + url, ws: !!(ws && ws.id) };
}
async function invite() {
  const ws = S.store.workshop;
  if (!ws) return;
  const url = location.origin + location.pathname + '?code=' + ws.id;
  if (navigator.share) {
    try { await navigator.share({ title: 'KDS Serviceliste', text: 'Werkstatt beitreten – Code: ' + ws.id, url }); return; }
    catch (e) { if (e && e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); showToast('Einladungslink kopiert'); }
  catch (e) { showToast('Code: ' + ws.id); }
}

/* =====================================================================
   Verschieben (Maus + Touch) – nur im Bearbeitungsmodus
   ===================================================================== */
let dragBox = null, dragRow = null, allowBox = false, allowRow = false;
document.addEventListener('mousedown', (e) => {
  allowRow = !!e.target.closest('.row-drag-handle');
  allowBox = !allowRow && !!e.target.closest('.drag-handle');
});
function initDrag() {
  const container = $('groups-container');
  container.querySelectorAll(':scope > .box').forEach(box => {
    box.setAttribute('draggable', 'true');
    box.addEventListener('dragstart', (e) => {
      if (!allowBox) { e.preventDefault(); return; }
      dragBox = box; setTimeout(() => box.classList.add('dragging'), 0);
      e.dataTransfer.effectAllowed = 'move';
    });
    box.addEventListener('dragend', () => {
      if (dragBox) { dragBox.classList.remove('dragging'); dragBox = null; templateChanged(); }
      allowBox = false;
    });
    box.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (!dragBox || dragBox === box) return;
      const r = box.getBoundingClientRect();
      container.insertBefore(dragBox, e.clientY < r.top + r.height / 2 ? box : box.nextSibling);
    });
  });
  container.querySelectorAll('tbody tr').forEach(initRowDrag);
}
function initRowDrag(tr) {
  tr.setAttribute('draggable', 'true');
  tr.addEventListener('dragstart', (e) => {
    e.stopPropagation();
    if (!allowRow) { e.preventDefault(); return; }
    dragRow = tr; setTimeout(() => tr.classList.add('row-dragging'), 0);
    e.dataTransfer.effectAllowed = 'move';
  });
  tr.addEventListener('dragend', (e) => {
    e.stopPropagation();
    if (dragRow) { dragRow.classList.remove('row-dragging'); dragRow = null; templateChanged(); }
    allowRow = false;
  });
  tr.addEventListener('dragover', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (!dragRow || dragRow === tr) return;
    const r = tr.getBoundingClientRect();
    tr.parentNode.insertBefore(dragRow, e.clientY < r.top + r.height / 2 ? tr : tr.nextSibling);
  });
}

let touchDrag = null;
document.addEventListener('touchstart', (e) => {
  const h = e.target.closest && e.target.closest('#groups-container .drag-handle');
  if (!h) return;
  const isRow = h.classList.contains('row-drag-handle');
  const el = isRow ? h.closest('tr') : h.closest('.box');
  if (!el) return;
  e.preventDefault();
  touchDrag = { el, isRow };
  el.classList.add(isRow ? 'row-dragging' : 'dragging');
  document.body.classList.add('touch-dragging');
}, { passive: false });
document.addEventListener('touchmove', (e) => {
  if (!touchDrag) return;
  e.preventDefault();
  const t = e.touches[0], { el, isRow } = touchDrag;
  if (t.clientY < 70) window.scrollBy(0, -12);
  else if (t.clientY > window.innerHeight - 70) window.scrollBy(0, 12);
  const under = document.elementFromPoint(t.clientX, t.clientY);
  if (!under) return;
  const target = isRow ? under.closest('#groups-container tbody tr') : under.closest('#groups-container > .box');
  if (!target || target === el || target.contains(el)) return;
  const r = target.getBoundingClientRect();
  target.parentNode.insertBefore(el, t.clientY < r.top + r.height / 2 ? target : target.nextSibling);
}, { passive: false });
function endTouch() {
  if (!touchDrag) return;
  touchDrag.el.classList.remove('row-dragging', 'dragging');
  document.body.classList.remove('touch-dragging');
  touchDrag = null;
  templateChanged();
}
document.addEventListener('touchend', endTouch);
document.addEventListener('touchcancel', endTouch);

/* ---------- Gruppe kopieren / einfügen (kategorieübergreifend) ---------- */
const CLIP = 'kds_group_clipboard';
function updatePasteButton() {
  const c = lsJson(CLIP, null);
  const b = $('btn-paste-group');
  b.disabled = !c;
  b.title = c ? `Kopierte Gruppe „${c.title}“ hier einfügen` : 'Zuerst über „Kopieren“ eine Hauptgruppe kopieren';
}

/* =====================================================================
   Ereignisse
   ===================================================================== */
const actions = {
  'open-menu': () => { document.querySelector('.app').classList.remove('sidebar-collapsed'); },
  'print': () => {
    markEmptyDate(); syncPrintDates();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    try { window.print(); } catch (e) { showToast('Drucken wird von diesem Browser nicht unterstützt'); }
  },
  'new-protocol': async () => {
    if (!(await confirmModal('Alle Eingaben dieser Serviceliste verwerfen und neu beginnen?', 'Neu beginnen'))) return;
    draft = emptyDraft(); saveDraft(); render(); showToast('Neue Serviceliste ' + S.cat);
  },
  'close-protocol': () => (draft.header && draft.header.orderId ? saveDraftToOrder() : closeProtocol()),
  'edit-template': () => {
    if (!amAdmin()) return;
    S.edit = true; S.editTpl = structuredClone(tplFor(S.cat)); render();
  },
  'done-template': () => {
    flushTemplateSave(); S.edit = false; S.editTpl = null; render(); showToast('Vorlage gespeichert');
  },
  'reset-template': async () => {
    if (!(await confirmModal(`Vorlage „${S.cat}“ für alle Geräte auf den Standard zurücksetzen?`, 'Zurücksetzen'))) return;
    S.editTpl = defaultTemplate(S.cat); renderEdit(); templateChanged(true);
  },
  'add-group': () => {
    const g = { id: newId(), title: 'Neue Hauptgruppe', items: [{ id: newId(), text: 'Erster Prüfpunkt' }] };
    $('groups-container').insertAdjacentHTML('beforeend', groupEditHtml(g));
    initDrag(); templateChanged();
    $('groups-container').lastElementChild.scrollIntoView({ behavior: 'smooth', block: 'center' });
  },
  'paste-group': () => {
    const c = lsJson(CLIP, null);
    if (!c) return;
    const g = { id: newId(), title: c.title, items: c.items.map(text => ({ id: newId(), text })) };
    $('groups-container').insertAdjacentHTML('beforeend', groupEditHtml(g));
    initDrag(); templateChanged();
    $('groups-container').lastElementChild.scrollIntoView({ behavior: 'smooth', block: 'center' });
    showToast(`„${c.title}“ eingefügt`);
  },
  'add-row': (btn) => {
    const tbody = btn.closest('.box').querySelector('tbody');
    tbody.insertAdjacentHTML('beforeend', rowEditHtml({ id: newId(), text: 'Neuer Prüfpunkt' }));
    initRowDrag(tbody.lastElementChild); templateChanged();
  },
  'delete-row': (btn) => { btn.closest('tr').remove(); templateChanged(); },
  'delete-group': async (btn) => {
    const box = btn.closest('.box');
    const name = box.querySelector('.sec-title-text').innerText.trim();
    if (!(await confirmModal(`Möchten Sie „${name}“ wirklich löschen?`, 'Löschen'))) return;
    box.remove(); templateChanged(); showToast(`„${name}“ gelöscht`);
  },
  'copy-group': (btn) => {
    const box = btn.closest('.box');
    const title = box.querySelector('.sec-title-text').innerText.trim();
    const items = Array.from(box.querySelectorAll('.item-edit')).map(td => td.innerText.trim()).filter(Boolean);
    lsSet(CLIP, JSON.stringify({ title, items }));
    updatePasteButton();
    showToast(`„${title}“ kopiert – in einer anderen Kategorie einfügbar`);
  },
  'add-vehicle': () => { if (amAdmin()) openVehicle(null); },
  'fleet-edit': () => toggleFleetEdit(),
  'back-fleet': () => { closeAkte(); S.view = 'fleet'; render(); window.scrollTo(0, 0); },
  'akte-stamm': () => { if (amAdmin()) openVehicle(S.openVehId); },
  'akte-tab': (btn) => { flushAkteSave(); S.akteTab = btn.dataset.tab; renderAkte(); },
  'akte-open': (btn) => { if (btn.dataset.kind === 'auftrag') openOrder(btn.dataset.id); else { S.openId = btn.dataset.id; S.view = 'protocol'; render(); window.scrollTo(0, 0); } },
  'akte-new-order': () => { const v = S.vehicles.find(x => x.id === S.openVehId); if (v) openNewOrder({ vehId: v.id }); },
  'akte-add-row': () => { if (!amAdmin()) return; const t = S.akteTab; S.akte[t] = [...(S.akte[t] || []), {}]; S.akteDirty = true; saveAkteNow(); renderAkte();
    const ins = $('view-vehicle').querySelectorAll('.ak-in'); if (ins.length) ins[ins.length - (t === 'teile' ? TEILE_COLS : OELE_COLS).length].focus(); },
  'akte-del-row': async (btn) => { if (!amAdmin()) return; if (!(await confirmModal('Diese Zeile entfernen?', 'Entfernen'))) return;
    const t = S.akteTab; S.akte[t] = (S.akte[t] || []).filter((_, i) => i !== +btn.dataset.idx); S.akteDirty = true; saveAkteNow(); renderAkte(); },
  'akte-add-note': async () => { const tx = $('ak-note').value.trim(); if (!tx) { $('ak-note').focus(); return; }
    try { await S.store.addAkteNote(S.openVehId, tx, S.me); $('ak-note').value = ''; showToast('Notiz gespeichert'); } catch (e) { showToast('Notiz konnte nicht gespeichert werden'); } },
  'akte-del-note': async (btn) => { if (!(await confirmModal('Notiz löschen?', 'Löschen'))) return; S.store.deleteAkteNote(S.openVehId, btn.dataset.id).catch(() => showToast('Löschen fehlgeschlagen')); },
  'akte-upload': () => { const i = $('akte-file'); i.value = '';
    i.accept = S.akteTab === 'bild' ? 'image/*' : '.pdf,image/*,.doc,.docx,.xls,.xlsx,.txt,.csv';
    i.click(); },
  'akte-view': (btn) => viewAkteFile(btn.dataset.id),
  'akte-ren-file': (btn) => { const f = S.akteFiles.find(x => x.id === btn.dataset.id); if (f) renameFileDlg('akten', S.openVehId, f); },
  'order-file-ren': (btn) => { const f = (S.orderFiles || []).find(x => x.id === btn.dataset.id); if (f && S.orderEdit && !orderLocked(S.orderEdit)) renameFileDlg('auftraege', S.orderEdit.id, f); },
  'akte-del-file': async (btn) => { const f = S.akteFiles.find(x => x.id === btn.dataset.id); if (!f) return;
    if (!(await confirmModal(`„${f.name}“ aus der Fahrzeugakte löschen?`, 'Löschen'))) return;
    try { await S.store.deleteAkteFile(S.openVehId, f.id); showToast('Gelöscht'); } catch (e) { showToast(e.message || 'Löschen fehlgeschlagen'); } },
  'new-order': () => openNewOrder(),
  'new-article': () => newArticle(),
  'labels': () => { const ids = S.expandedArt ? [S.expandedArt] : []; openLabelDialog(ids); },
  'dictate-field': (btn) => dictateIntoField(btn),
  'label-one': () => { if (S.artEdit) openLabelDialog([S.artEdit.id]); },
  'scan-art-barcode': async () => {
    if (!amAdmin() || !S.artEdit) return;
    const code = await scanBarcode('Barcode des Artikels scannen'); if (!code) return;
    const other = S.articles.find(a => a.id !== S.artEdit.id && normCode(a.barcode) === normCode(code));
    if (other && !(await confirmModal(`Der Code ${code} gehört schon zu „${other.name}“. Trotzdem auch hier eintragen?`, 'Eintragen', false))) return;
    S.artEdit.barcode = code; const i = $('art-barcode'); if (i) i.value = code; queueArtSave(); showToast('Barcode eingetragen');
  },
  'back-stock': () => { flushArtSave(); closeArticleSubs(); S.view = 'stock'; render(); window.scrollTo(0, 0); },
  'book-in': () => doBooking('Zulauf'),
  'qbook-in': () => doBooking('Zulauf', true),
  'qbook-out': () => doBooking('Entnahme', true),
  'open-article': (btn) => { if (amAdmin()) openArticle(btn.dataset.aid); },
  'book-out': () => doBooking('Entnahme'),
  'book-fix': () => doInventur(),
  'delete-article': () => deleteArticle(),
  'add-supplier': () => { if (!amAdmin()) return; S.artEdit.suppliers.push({ name: '', bestellNr: '', gebinde: '', preis: '' }); renderArticle(); queueArtSave(); },
  'art-img-view': (el) => viewArtImage(el.dataset.id),
  'del-supplier': (btn) => { if (!amAdmin()) return; S.artEdit.suppliers.splice(+btn.dataset.idx, 1); renderArticle(); queueArtSave(); },
  'order-stock-add': () => openOrderStockPicker(),
  'order-add-service': () => addServiceToOrder(),
  'order-share': () => openOrderShare(),
  'lstats-reload': () => { S.lstats = null; renderLagerStats(); },
  'todo-add': () => addTodo(),
  'pruef-month': (el) => { S.pruefOff = +el.dataset.d === 0 ? 0 : S.pruefOff + (+el.dataset.d); renderTodos(); },
  'pruef-due': (el) => openDueDialog(el.dataset.id, el.dataset.k),
  'pruef-skip': (el) => openSkipDialog(el.dataset.id, el.dataset.k),
  'pruef-unskip': (el) => unskipPruef(el.dataset.id, el.dataset.k),
  'pruef-print': () => { document.body.classList.add('print-pruef'); const off = () => { document.body.classList.remove('print-pruef'); window.removeEventListener('afterprint', off); };
    window.addEventListener('afterprint', off); window.print(); setTimeout(off, 60000); },
  'akte-due': () => { if (S.openVehId && amAdmin()) openDueDialog(S.openVehId); },
  'fleet-print-marked': () => printMarkedFleet(),
  'fleet-unmark': () => { S.fleetMarked.clear(); renderFleet(); },
  'copy-val': async (b) => { const ok = await copyText(b.dataset.v); showToast(ok ? `${b.dataset.l} kopiert: ${b.dataset.v}` : 'Kopieren nicht möglich');
    if (ok) { b.classList.add('ok'); b.textContent = '✓'; setTimeout(() => { b.classList.remove('ok'); b.textContent = '⧉'; }, 1400); } },
  'todo-toggle': (el) => { const t = S.todos.find(x => x.id === el.dataset.id); if (!t) return;
    const done = !t.done; saveTodoPatch(t.id, { done, doneVon: done ? S.me || '' : '', doneTs: done ? Date.now() : 0 }); if (done) showToast('Erledigt ✓'); },
  'todo-edit': (el) => { S.todoEditId = el.dataset.id; renderTodoList(true); const ta = document.querySelector('.td-e-text'); if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } },
  'todo-edit-cancel': () => { S.todoEditId = null; renderTodoList(true); },
  'todo-edit-save': (el) => { const row = el.closest('.td-item'), text = row.querySelector('.td-e-text').value.trim(), val = row.querySelector('.td-e-veh').value.trim();
    if (!text) { showToast('Text darf nicht leer sein'); return; }
    const v = todoVehicle(val); S.todoEditId = null;
    saveTodoPatch(el.dataset.id, { text, code: v ? (v.code || val) : val, vehId: v ? v.id : '', editVon: S.me || '' }); renderTodoList(true); },
  'todo-del': async (el) => { if (!(await confirmModal('Diesen Punkt löschen?', 'Löschen'))) return; S.store.deleteTodo(el.dataset.id).catch(() => showToast('Löschen fehlgeschlagen')); },
  'todo-akte': (el) => { if (S.vehicles.some(v => v.id === el.dataset.id)) openAkte(el.dataset.id); },
  'todo-open-veh': () => { const v = S.vehicles.find(x => x.id === S.openVehId); S.todoQ = v ? (v.code || '') : ''; S.todoFilter = 'offen'; S.view = 'todo';
    const b = $('view-todo'); if (b) b.innerHTML = ''; render(); window.scrollTo(0, 0); },
  'todo-dict': (btn) => { if (todoDictStop) { todoDictStop(); return; } const el = $('td-text'), base = el.value.trim();
    todoDictStop = startDictation((fin, interim) => { el.value = [base, fin, interim].filter(Boolean).join(' '); }, (st, why) => {
      if (st === 'start') btn.classList.add('on'); if (st === 'error') showToast(dictErr(why));
      if (st === 'end' || st === 'error') { todoDictStop = null; btn.classList.remove('on'); } }); },
  'order-attach': () => { if (orderLocked(S.orderEdit)) return; const i = $('order-file'); i.value = ''; i.click(); },
  'order-file-view': (btn) => { const f = (S.orderFiles || []).find(x => x.id === btn.dataset.id); if (f && S.orderEdit) viewStoredFile('auftraege', S.orderEdit.id, f); },
  'order-file-del': async (btn) => { const f = (S.orderFiles || []).find(x => x.id === btn.dataset.id); if (!f || !S.orderEdit) return;
    if (!(await confirmModal(`Anhang „${f.name}“ löschen?`, 'Löschen'))) return;
    try { await S.store.deleteFile('auftraege', S.orderEdit.id, f.id); showToast('Anhang gelöscht'); } catch (e) { showToast(e.message || 'Löschen fehlgeschlagen'); } },
  'live-open': (btn) => openLiveEntry(btn.dataset.key),
  'live-back': () => { S.view = 'live'; S.liveId = null; render(); },
  'live-remove': async () => { if (!amAdmin() || !S.liveId) return;
    if (!(await confirmModal('Diese Liste aus der Übersicht entfernen? Auf dem Gerät, auf dem sie ausgefüllt wird, bleibt sie erhalten.', 'Entfernen'))) return;
    S.store.deleteRunningById(S.liveId).catch(() => showToast('Entfernen fehlgeschlagen')); S.view = 'live'; S.liveId = null; render(); },
  'order-svc-open': (btn) => openOrderSvc(+btn.dataset.idx),
  'order-svc-del': async (btn) => { const o = S.orderEdit; const x = o && o.svc[+btn.dataset.idx]; if (!x || orderLocked(o)) return;
    if (!(await confirmModal(`Serviceliste ${x.cat} aus dem Auftrag entfernen?${x.protoId ? ' Das bereits archivierte Protokoll bleibt im Archiv.' : ''}`, 'Entfernen'))) return;
    o.svc.splice(+btn.dataset.idx, 1); queueOrderSave(); renderOrderService(); },
  'order-open-draft': (btn) => openOrderDraft(btn.dataset.cat),
  'order-open-proto': (btn) => { flushOrderSave(); S.openId = btn.dataset.pid; S.view = 'protocol'; render(); window.scrollTo(0, 0); },
  'order-link-open': () => { const oid = draft.header && draft.header.orderId; if (oid && S.orders.some(x => x.id === oid)) openOrder(oid); },
  'order-stock-row': (btn) => { const tr = btn.closest('tr[data-rid]'); if (tr) openOrderStockPicker(tr.dataset.rid); },
  'order-stock-del': (btn) => removeOrderStock(btn.dataset.mid),
  'order-free-add': () => openOrderFreePart(),
  'order-free-edit': (btn) => openOrderFreePart(null, btn.dataset.mid),
  'order-done': () => {
    const o = S.orderEdit; if (!o) return;
    const locked = orderLocked(o), isNew = S.orderIsNew === o.id;
    if (!locked) { S.orderDirty = true; saveOrderNow(); }
    S.orderIsNew = null;
    if (!locked) showToast(`Auftrag ${o.nr} ${isNew ? 'angelegt' : 'gespeichert'}${navigator.onLine ? '' : ' – wird übertragen, sobald Internet da ist'}`);
    if ((history.state || {}).idx > 0) history.back();          // zurück, wo man herkam (Liste oder Fahrzeugakte)
    else { S.view = 'orders'; S.openOrderId = null; render(); window.scrollTo(0, 0); }
  },
  'back-orders': () => { flushOrderSave(); S.view = 'orders'; S.openOrderId = null; render(); window.scrollTo(0, 0); },
  'order-add-row': () => addOrderRow(),
  'order-dict': (btn) => { const tr = btn.closest('tr[data-rid]'); if (tr) dictateOrderRow(tr.dataset.rid); },
  'order-dict-new': () => { if (orderLocked(S.orderEdit)) return;
    const o = S.orderEdit, last = o.rows[o.rows.length - 1];
    if (!last || String(last.text || '').trim()) addOrderRow();   // leere letzte Position wiederverwenden
    const r = o.rows[o.rows.length - 1]; if (r) dictateOrderRow(r.id); },
  'order-del-row': (btn) => {
    if (orderLocked(S.orderEdit)) return;
    const rid = btn.closest('tr').dataset.rid, o = S.orderEdit;
    o.rows = o.rows.filter(r => r.id !== rid);
    if (!o.rows.length) o.rows.push(emptyOrderRow());
    renderOrder(); queueOrderSave();
  },
  'order-vehicle': () => { if (!orderLocked(S.orderEdit)) openNewOrder({ change: true }); },
  'order-crew': (btn) => {
    const c = btn.dataset.code, o = S.orderEdit;
    if (orderLocked(o)) return;
    o.crew = o.crew.includes(c) ? o.crew.filter(x => x !== c) : [...o.crew, c];
    renderOrderCrew(); reopenIfIncomplete(); queueOrderSave();
  },
  'delete-order': async () => {
    const o = S.orderEdit;
    if (!o || !amAdmin()) return;
    if (!(await confirmModal(`Auftrag ${o.nr} endgültig löschen?`, 'Löschen'))) return;
    try {
      clearTimeout(orderSaveTimer); S.orderDirty = false;
      await S.store.deleteOrder(o.id);
      S.view = 'orders'; S.openOrderId = null; S.orderEdit = null; render(); showToast('Auftrag gelöscht');
    } catch (e) { if (e && e.code === 'permission-denied') adminRejected(); else showToast('Löschen fehlgeschlagen'); }
  },
  'order-from-protocol': () => {
    const p = S.protocols.find(x => x.id === S.openId);
    if (!p) return;
    const rows = [];
    (p.groups || []).forEach(g => g.items.forEach(i => {
      if (i.nio && !i.beh) rows.push({ ...emptyOrderRow(), text: `${g.title}: ${i.text}${i.note ? ' – ' + i.note : ''}` });
    }));
    const h = p.header || {};
    openNewOrder({ rows, vehId: h.vehId, freeName: h.fId, km: h.fKm, ow: h.fOw, uw: h.fUw,
      notes: `Offene Mängel aus Serviceprotokoll ${p.category} vom ${fmtDate(p)}.`, source: p.id });
  },
  'back-archive': () => { S.view = 'archive'; S.openId = null; S.protoEdit = false; render(); },
  'edit-protocol': () => { if (!amAdmin()) return; S.protoEdit = true; render(); },
  'save-protocol': saveProtocolEdit,
  'cancel-protocol-edit': () => { S.protoEdit = false; render(); },
  'delete-protocol': async () => {
    const p = S.protocols.find(x => x.id === S.openId);
    if (!p || !amAdmin()) return;
    if (!(await confirmModal(`Protokoll „${(p.header && p.header.fId) || ''}“ vom ${fmtDate(p)} endgültig löschen?`, 'Löschen'))) return;
    try { await S.store.deleteProtocol(p.id); S.view = 'archive'; S.openId = null; render(); showToast('Protokoll gelöscht'); }
    catch (e) { if (e && e.code === 'permission-denied') adminRejected(); else showToast('Löschen fehlgeschlagen'); }
  }
};

document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-act]');
  if (a && actions[a.dataset.act]) { actions[a.dataset.act](a); return; }

  const gt = e.target.closest('[data-group-toggle]');
  if (gt) {
    const k = gt.dataset.groupToggle, closed = navClosed();
    const nowClosed = !gt.closest('.nav-group').classList.contains('closed');
    closed[k] = nowClosed;
    // Hauptgruppe geöffnet → die anderen Hauptgruppen schließen (Untergruppen wie Serviceliste bleiben, wie sie sind)
    if (!nowClosed && TOP_GROUPS.includes(k)) TOP_GROUPS.forEach(o => { if (o !== k) closed[o] = true; });
    lsSet('kds_nav_closed', JSON.stringify(closed)); renderNavGroups();
    return;
  }
  const nav = e.target.closest('.nav-item');
  if (nav && nav.classList.contains('nav-soon')) { showToast('Das Lager kommt mit dem nächsten Ausbauschritt'); return; }
  if (nav && nav.dataset.act === 'new-order') {     // Seitenleiste: „+ Neuer Auftrag“
    if (S.protoEdit) { leaveProtoEdit().then(ok => { if (ok) nav.click(); }); return; }
    flushTemplateSave(); flushOrderSave();
    if (window.innerWidth <= 940) document.querySelector('.app').classList.add('sidebar-collapsed');
    openNewOrder(); return;
  }
  if (nav) {
    if (S.protoEdit) { leaveProtoEdit().then(ok => { if (ok) nav.click(); }); return; }
    if (nav.dataset.cat) switchCategory(nav.dataset.cat);
    else if (nav.dataset.view === 'archive') { flushTemplateSave(); S.view = 'archive'; render(); window.scrollTo(0, 0); }
    else if (nav.dataset.view === 'live') { flushTemplateSave(); S.view = 'live'; render(); window.scrollTo(0, 0); }
    else if (nav.dataset.view === 'todo') { if (!amAdmin()) return; flushTemplateSave(); flushOrderSave(); S.view = 'todo'; render(); window.scrollTo(0, 0); }
    else if (nav.dataset.view === 'fleet') { flushTemplateSave(); flushOrderSave(); S.view = 'fleet'; render(); window.scrollTo(0, 0); }
    else if (nav.dataset.view === 'orders') { flushTemplateSave(); flushOrderSave(); S.ordersFilter = nav.dataset.ostatus || ''; S.view = 'orders'; render(); window.scrollTo(0, 0); }
    else if (nav.dataset.view === 'stock' || nav.dataset.view === 'reorder') {
      flushTemplateSave(); flushOrderSave(); flushArtSave(); S.expandedArt = null; closeArticleSubs();
      S.view = nav.dataset.view; render(); window.scrollTo(0, 0);
    }
    if (window.innerWidth <= 940) document.querySelector('.app').classList.add('sidebar-collapsed');
    return;
  }
  const arow = e.target.closest('.art-row');
  if (arow) {
    if (S.view === 'stock') toggleArt(arow.dataset.aid);
    else if (amAdmin()) openArticle(arow.dataset.aid);
    else { $('stock-search').value = ''; $('stock-ort').value = ''; $('stock-kat').value = ''; S.view = 'stock'; S.expandedArt = null; render(); toggleArt(arow.dataset.aid); }
    return;
  }
  const orow = e.target.closest('.order-row');
  if (orow) { openOrder(orow.dataset.oid); return; }
  const dueTd = !S.fleetEdit && amAdmin() && e.target.closest('#fleet-list .fleet-row td[data-due]');
  if (dueTd) { openDueDialog(dueTd.closest('.fleet-row').dataset.vid, dueTd.dataset.due); return; }
  const vrow = e.target.closest('.fleet-row');
  if (vrow) { if (!e.target.closest('.fe-in')) selectVehicle(vrow.dataset.vid); return; }
  const row = e.target.closest('.arch-row');
  if (row) { S.openId = row.dataset.pid; S.view = 'protocol'; render(); window.scrollTo(0, 0); return; }

  if (e.target.closest('#ms-btn')) { $('ms-monteure').classList.toggle('open'); return; }
  if (!e.target.closest('#ms-monteure')) $('ms-monteure').classList.remove('open');
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('ms-monteure').classList.remove('open'); });

/* Startseite: Klick auf „Krandienst Schulz“ oben in der Seitenleiste */
const goHome = () => { flushTemplateSave(); flushOrderSave(); flushArtSave(); if (S.edit) { S.edit = false; S.editTpl = null; } S.view = 'home'; collapseAllNav(); render(); window.scrollTo(0, 0); };
$('brand-home').addEventListener('click', goHome);
$('brand-home').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goHome(); } });
$('btn-side').addEventListener('click', () => {
  const app = document.querySelector('.app');
  app.classList.toggle('sidebar-collapsed');
  lsSet('kds_sidebar_collapsed', app.classList.contains('sidebar-collapsed'));
});
$('btn-me').addEventListener('click', () => pickMe(true));
$('btn-settings').addEventListener('click', openSettings);
$('arch-search').addEventListener('input', renderArchive);
$('arch-cat').addEventListener('change', renderArchive);
$('fleet-search').addEventListener('input', renderFleet);
let todoDictStop = null;
$('view-todo').addEventListener('click', (e) => { const tb = e.target.closest('#td-tabs button');
  if (tb) { if (tb.dataset.tab !== S.todoTab) { S.todoTab = tb.dataset.tab; S.todoEditId = null; lsSet('kds_todo_tab', S.todoTab); $('view-todo').innerHTML = ''; renderTodos(); } return; }
  const f = e.target.closest('#td-filter button'); if (f) { S.todoFilter = f.dataset.f; S.todoEditId = null; renderTodoList(true); } });
$('view-article').addEventListener('change', (e) => { const f = e.target.closest && e.target.closest('.art-img-in'); if (f && f.files && f.files.length) { const l = [...f.files]; f.value = ''; uploadArtImages(l); } });
$('view-todo').addEventListener('toggle', (e) => { const d = e.target; if (d.classList && d.classList.contains('pf-skbox')) { S.pfOpen = S.pfOpen || {}; S.pfOpen[d.dataset.t] = d.open; } }, true);
$('view-todo').addEventListener('change', (e) => { if (e.target.id === 'pf-over') { S.pruefOver = e.target.checked; lsSet('kds_pruef_over', S.pruefOver ? '1' : ''); renderTodos(); } });
$('view-todo').addEventListener('input', (e) => { if (e.target.id === 'td-veh') updateTodoHint(); if (e.target.id === 'td-q') { S.todoQ = e.target.value; renderTodoList(); } });
$('view-todo').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.id === 'td-text') { e.preventDefault(); addTodo(); }
  if (e.key === 'Enter' && e.target.id === 'td-veh') { e.preventDefault(); $('td-text').focus(); } });
$('view-lstats').addEventListener('change', (e) => { if (e.target.id === 'ls-year') { S.lstatsYear = +e.target.value; renderLagerStats(); } });
$('view-lstats').addEventListener('click', (e) => { const r = e.target.closest('.sc-arow'); if (r && r.dataset.aid && S.articles.some(x => x.id === r.dataset.aid)) openArticle(r.dataset.aid); });
$('view-stats').addEventListener('change', (e) => { if (e.target.id === 'st-year') { S.statsYear = +e.target.value; renderStats(); } });
$('view-stats').addEventListener('click', (e) => { const r = e.target.closest('.sc-vrow'); if (r) openAkte(r.dataset.vid); });
$('order-file').addEventListener('change', (e) => { const fs = Array.from(e.target.files || []); if (fs.length) uploadOrderFiles(fs); });
/* Drag & Drop: Dateien vom PC direkt in die Fahrzeugakte (Bilder, Dokumente, Liebherr-Berichte),
   in die Anhänge eines Auftrags oder zu den Fotos eines Lagerartikels ziehen */
function fileDropTarget() {
  if (S.view === 'vehicle' && ['bild', 'dok', 'lbh'].includes(S.akteTab)) {
    const el = document.querySelector('#view-vehicle .ak-body') || document.querySelector('.ak-body');
    return el && { el, run: (fs) => uploadAkteFiles(S.akteTab === 'bild' ? fs.filter(f => f.type.startsWith('image/')) : fs), label: S.akteTab === 'bild' ? 'Bilder hier ablegen' : 'Dateien hier ablegen' };
  }
  if (S.view === 'order' && S.orderEdit && !orderLocked(S.orderEdit)) {
    const f = $('o-files'), el = f && f.closest('.box');
    return el && { el, run: (fs) => uploadOrderFiles(fs), label: 'Dateien hier als Anhang ablegen' };
  }
  if (S.view === 'article' && S.artEdit && amAdmin()) {
    const f = $('art-imgs'), el = f && f.closest('.box');
    return el && { el, run: (fs) => uploadArtImages(fs.filter(x => x.type.startsWith('image/'))), label: 'Fotos hier ablegen' };
  }
  return null;
}
let dropDepth = 0, dropEl = null;
const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
const dropOff = () => { dropDepth = 0; if (dropEl) { dropEl.classList.remove('drop-on'); dropEl.removeAttribute('data-drop'); dropEl = null; } };
document.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; dropDepth++;
  const t = fileDropTarget(); if (t && t.el !== dropEl) { dropOff(); dropDepth = 1; dropEl = t.el; dropEl.classList.add('drop-on'); dropEl.setAttribute('data-drop', t.label); } });
document.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault();   // sonst öffnet der Browser die Datei und die App ist weg
  e.dataTransfer.dropEffect = fileDropTarget() ? 'copy' : 'none'; });
document.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; if (--dropDepth <= 0) dropOff(); });
document.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dropOff();
  const fs = [...(e.dataTransfer.files || [])], t = fileDropTarget(); if (!fs.length) return;
  if (!t) { showToast('Hier können keine Dateien abgelegt werden'); return; }
  t.run(fs); });
$('akte-file').addEventListener('change', (e) => { const fs = Array.from(e.target.files || []); if (fs.length) uploadAkteFiles(fs); });
$('view-vehicle').addEventListener('input', (e) => { if (e.target.classList.contains('ak-in')) onAkteInput(e.target); else if (e.target.id === 'ak-note') autoSize(e.target); });
$('view-vehicle').addEventListener('focusout', (e) => { if (e.target.classList.contains('ak-in')) flushAkteSave(); });
$('fleet-list').addEventListener('input', (e) => { if (e.target.classList.contains('fe-in')) onFleetInput(e.target); });
$('fleet-list').addEventListener('change', (e) => { if (e.target.classList.contains('fe-in')) { onFleetInput(e.target); saveFleetRow(e.target.dataset.vid); } });
$('fleet-list').addEventListener('focusout', (e) => { if (e.target.classList.contains('fe-in') && S.fePending[e.target.dataset.vid]) saveFleetRow(e.target.dataset.vid); });
['fleet-grp', 'fleet-kind', 'fleet-state'].forEach(id => $(id).addEventListener('change', renderFleet));
/* Markieren zum Drucken: nach Fälligkeitsmonat der gewählten Prüfung */
$('fleet-list').addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'fm-month' && t.value) {
    const kind = $('fleet-kind').value;
    document.querySelectorAll('#fleet-list .fleet-row').forEach(r => { const v = S.vehicles.find(x => x.id === r.dataset.vid); if (!v) return;
      const d = dueDateOf(v, kind); if (t.value === 'over' ? dueState(d) === 'over' : d.startsWith(t.value)) S.fleetMarked.add(v.id); });
    renderFleet(); showToast(`${S.fleetMarked.size} Fahrzeuge markiert`);
  }
});

$('orders-search').addEventListener('input', renderOrders);
$('stock-scan').addEventListener('click', scanInStock);
$('stock-search').addEventListener('input', renderStock);
/* Kategorie-Filter: „+ Neue Kategorie …“ legt eine Kategorie an (nur SE/KÖ) */
async function addKategorie() {
  if (!amAdmin()) return '';
  const v = ((await promptModal('Name der neuen Kategorie:', 'Hinzufügen')) || '').trim();
  if (!v) return '';
  const hit = kategorien().find(k => k.toLowerCase() === v.toLowerCase());
  if (hit) { showToast(`Kategorie „${hit}“ gibt es schon`); return hit; }
  const list = [...new Set([...(S.lagerCfg.kategorien || []), v])];
  S.lagerCfg = { ...S.lagerCfg, kategorien: list };
  try { await S.store.saveLagerCfg({ kategorien: list }); showToast(`Kategorie „${v}“ angelegt`); }
  catch (err) { showToast('Kategorie konnte nicht gespeichert werden'); }
  return v;
}
$('stock-kat').addEventListener('change', async (e) => {
  if (e.target.value !== '__neu__') { renderStock(); return; }
  e.target.value = ''; renderStock();
  const v = await addKategorie();
  renderStock(); if (v) { $('stock-kat').value = v; renderStock(); }
});
$('stock-ort').addEventListener('change', async (e) => {
  if (e.target.value === '__edit__') { e.target.value = ''; renderStock(); if (amAdmin()) manageLagerorte(); return; }
  if (e.target.value !== '__neu__') { renderStock(); return; }
  e.target.value = '';
  if (!amAdmin()) return;
  const v = ((await promptModal('Name des neuen Lagerorts:', 'Hinzufügen')) || '').trim();
  if (!v) { renderStock(); return; }
  if (lagerorte().some(o => o.toLowerCase() === v.toLowerCase())) { showToast(`Lagerort „${v}“ gibt es schon`); }
  else {
    const list = [...new Set([...(S.lagerCfg.lagerorte || []), v])];
    S.lagerCfg = { ...S.lagerCfg, lagerorte: list };
    try { await S.store.saveLagerCfg({ lagerorte: list }); showToast(`Lagerort „${v}“ angelegt`); }
    catch (err) { showToast('Lagerort konnte nicht gespeichert werden'); }
  }
  renderStock(); $('stock-ort').value = lagerorte().find(o => o.toLowerCase() === v.toLowerCase()) || ''; renderStock();
});

/* Status-Logik i.O. / n.i.O. / behoben
   i.O. schließt n.i.O. und behoben aus; behoben setzt n.i.O.; n.i.O. abwählen nimmt behoben weg. */
function applyStatusLogic(chk) {
  const tr = chk.closest('tr');
  const get = (k) => tr.querySelector(`.chk-status[data-k="${k}"]`);
  const io = get('io'), nio = get('nio'), beh = get('beh');
  if (chk === io && io.checked) { nio.checked = false; beh.checked = false; }
  if (chk === nio) { if (nio.checked) io.checked = false; else beh.checked = false; }
  if (chk === beh && beh.checked) { nio.checked = true; io.checked = false; }
  return { tr, io, nio, beh };
}
function handleStatus(chk) {
  const { tr, io, nio, beh } = applyStatusLogic(chk);
  const s = { io: io.checked, nio: nio.checked, beh: beh.checked };
  if (s.io || s.nio || s.beh) draft.status[tr.dataset.iid] = s; else delete draft.status[tr.dataset.iid];
}

document.addEventListener('change', (e) => {
  const t = e.target;
  if (S.view === 'order' && S.orderEdit && t.closest('#view-order')) { onOrderInput(t); return; }
  if (S.view === 'article' && S.artEdit && t.closest('#view-article')) { onArticleInput(t, e.type); return; }
  if (S.view === 'protocol' && S.protoEdit) {
    if (t.classList.contains('chk-all-io')) { setGroupIo(t); return; }
    if (t.classList.contains('chk-status')) { applyStatusLogic(t); syncAllIo(t.closest('.box')); }
    if (t.id === 'fDate') markEmptyDate();
    return;
  }
  if (S.view !== 'list' || S.edit) return;
  if (t.classList.contains('chk-all-io')) { setGroupIo(t, (io) => handleStatus(io)); saveDraft(); return; }
  if (t.classList.contains('chk-status')) { handleStatus(t); syncAllIo(t.closest('.box')); saveDraft(); }
  else if (t.classList.contains('chk-row-active')) {
    const tr = t.closest('tr');
    if (t.checked) delete draft.off[tr.dataset.iid]; else draft.off[tr.dataset.iid] = true;
    tr.classList.toggle('is-disabled', !t.checked); syncAllIo(t.closest('.box')); saveDraft();
  } else if (t.classList.contains('chk-group-active')) {
    const box = t.closest('.box');
    if (t.checked) delete draft.off[box.dataset.gid]; else draft.off[box.dataset.gid] = true;
    box.classList.toggle('is-disabled', !t.checked); saveDraft();
  } else if (t.classList.contains('chk-monteur')) {
    draft.monteure = Array.from(document.querySelectorAll('.chk-monteur:checked')).map(c => c.value);
    renderMonteure(); saveDraft();
  }
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (S.view === 'order' && S.orderEdit && t.closest('#view-order')) { onOrderInput(t); return; }
  if (S.view === 'article' && S.artEdit && t.closest('#view-article')) { onArticleInput(t, e.type); return; }
  if (HEADER_FIELDS.includes(t.id)) {
    if (S.view !== 'list') return;
    draft.header[t.id] = t.value;
    if (t.id === 'fId') syncHeaderVehicle();
    saveDraft();
    if (t.id === 'fDate') markEmptyDate();
    return;
  }
  if (S.view === 'list' && !S.edit && t.classList.contains('note')) {
    const iid = t.closest('tr').dataset.iid;
    const v = t.innerText.trim();
    if (v) draft.notes[iid] = v; else delete draft.notes[iid];
    saveDraft();
    return;
  }
  if (S.edit && (t.classList.contains('item-edit') || t.classList.contains('sec-title-text'))) templateChanged();
});

/* Platzhaltertext beim Antippen leeren, beim Verlassen ggf. wiederherstellen */
const phCache = new WeakMap();
const norm = (s) => s.replace(/ /g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
document.addEventListener('focusin', (e) => {
  const el = e.target;
  if (el && el.isContentEditable && PLACEHOLDERS.includes(norm(el.innerText))) {
    phCache.set(el, el.innerText.trim()); el.innerText = '';
  }
});
document.addEventListener('focusout', (e) => {
  const el = e.target;
  if (el && el.isContentEditable && norm(el.innerText) === '' && phCache.has(el)) el.innerText = phCache.get(el);
  // Eine während der Eingabe eingetroffene Vorlagenänderung jetzt anzeigen
  if (S.renderDeferred) setTimeout(() => {
    if (!document.activeElement || !document.activeElement.isContentEditable) { S.renderDeferred = false; if (S.view === 'list' && !S.edit) renderFill(); }
  }, 0);
});

/* Druck: Datumsfelder als reinen Text ausgeben. Handys (v. a. Android) zeichnen bei
   <input type="date"> sonst ein Auswahl-Häkchen bzw. -Pfeil mit in den Ausdruck. */
function syncPrintDates() {
  document.querySelectorAll('input[type="date"]').forEach(inp => {
    let sp = inp.nextElementSibling;
    if (!sp || !sp.classList.contains('print-date')) { sp = document.createElement('span'); sp.className = 'print-date'; inp.after(sp); }
    sp.textContent = fmtDay(inp.value) || '';
  });
}
window.addEventListener('beforeprint', () => { markEmptyDate(); syncPrintDates(); });

/* Versionsstand (wird beim Veröffentlichen in config.js geschrieben) */
function renderBuild() {
  const b = window.KDS_BUILD;
  const el = $('build');
  if (!b || !b.time) { el.textContent = 'Stand: lokale Version'; return; }
  const d = new Date(b.time);
  const when = d.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  el.textContent = 'Stand: ' + when + ' Uhr';
  el.title = 'Version ' + (b.sha || '');
}

/* =====================================================================
   Zurück-Navigation (Handy: Wischen vom Rand / Zurück-Taste, PC: Esc oder
   Maus-Seitentaste) – über den Verlauf des Browsers
   ===================================================================== */
let applyingNav = false;      // Navigation kommt gerade aus dem Verlauf → nicht erneut eintragen
let layerEntries = 0;         // Verlaufseinträge für offene Fenster/Ebenen
let ignorePops = 0;           // selbst ausgelöste „Zurück“-Schritte (Fenster per Knopf geschlossen)

const navSnapshot = () => ({ view: S.view, cat: S.cat, openId: S.openId || null, orderId: S.openOrderId || null, artId: S.openArticleId || null, edit: !!S.edit, of: S.ordersFilter, vehId: S.openVehId || null, tab: S.akteTab, liveId: S.liveId || null });
const navKey = (n) => [n.view, n.cat, n.openId, n.orderId, n.artId, n.edit, n.view === 'orders' ? n.of || '' : '', n.view === 'vehicle' ? (n.vehId || '') + ':' + (n.tab || '') : '', n.view === 'liveview' ? n.liveId || '' : ''].join('|');

/* Nach jedem Zeichnen: hat sich die Seite geändert, einen neuen Schritt eintragen */
function syncHistory() {
  if (applyingNav) return;
  const nav = navSnapshot(), st = history.state || {};
  if (!st.kdsNav) { history.replaceState({ kdsNav: nav, idx: 0 }, ''); return; }
  if (navKey(st.kdsNav) === navKey(nav)) return;
  if (st.kdsLayer) {               // Seitenwechsel aus einem Fenster heraus: dessen Eintrag übernehmen
    history.replaceState({ kdsNav: nav, idx: st.idx || 0 }, ''); layerEntries = Math.max(0, layerEntries - 1);
  } else {
    history.pushState({ kdsNav: nav, idx: (st.idx || 0) + 1 }, '');
  }
}

/* Einen gespeicherten Schritt wiederherstellen */
function applyNav(nav) {
  applyingNav = true;
  try {
    flushTemplateSave(); flushOrderSave();
    if (S.edit && !nav.edit) { S.edit = false; S.editTpl = null; }
    if (nav.cat && nav.cat !== S.cat) { S.cat = nav.cat; lsSet('kds_cat', nav.cat); draft = loadDraft(nav.cat); }
    S.view = nav.view || 'list';
    if (nav.of !== undefined) S.ordersFilter = nav.of || '';
    if (S.view === 'liveview') S.liveId = nav.liveId || null;
    if (S.view === 'vehicle') {
      if (nav.vehId && S.vehicles.some(v => v.id === nav.vehId)) { if (akteSubVid !== nav.vehId) subscribeAkte(nav.vehId); S.openVehId = nav.vehId; S.akteTab = nav.tab || 'historie'; }
      else S.view = 'fleet';
    } else closeAkte();
    S.openId = nav.openId;
    if (nav.edit && amAdmin() && S.view === 'list') { S.edit = true; S.editTpl = structuredClone(tplFor(S.cat)); }
    flushArtSave();
    if (S.view === 'article') {
      const ar = S.articles.find(x => x.id === nav.artId);
      if (ar) { S.openArticleId = ar.id; S.artEdit = normalizeArticle(ar); S.artDirty = false; subscribeBookings(ar.id); }
      else { S.view = 'stock'; S.openArticleId = null; }
    } else { S.expandedArt = null; closeArticleSubs(); }
    if (S.view === 'order') {
      const o = S.orders.find(x => x.id === nav.orderId);
      if (o) { S.openOrderId = o.id; S.orderEdit = normalizeOrder(o); S.orderDirty = false; } else { S.view = 'orders'; S.openOrderId = null; }
    } else { S.openOrderId = null; }
    if (S.view === 'protocol' && !S.protocols.find(p => p.id === S.openId)) S.view = 'archive';
    render();
    window.scrollTo(0, 0);
  } finally { applyingNav = false; }
}

/* Offene Ebenen (oberste zuerst): Rückfrage, Fenster, Monteur-Auswahl, Seitenleiste am Handy */
function openLayers() {
  let n = 0;
  if ($('confirm-modal-overlay').classList.contains('show')) n++;
  if (!$('scan-ov').classList.contains('hidden')) n++;
  if (!$('setup').classList.contains('hidden')) n++;
  if ($('ms-monteure').classList.contains('open')) n++;
  if (window.innerWidth <= 940 && !document.querySelector('.app').classList.contains('sidebar-collapsed')) n++;
  return n;
}
/* Oberste Ebene schließen; false, wenn sie nicht geschlossen werden darf */
function closeTopLayer() {
  if (!$('scan-ov').classList.contains('hidden')) { closeScanner(null); return true; }
  if ($('confirm-modal-overlay').classList.contains('show')) { $('confirm-modal-no').click(); return true; }
  const ov = $('setup');
  if (!ov.classList.contains('hidden')) {
    // erst eine Unterseite zurück, sonst das Fenster schließen
    const btn = ov.querySelector('[data-x="back"], [data-s="main"]')
      || ov.querySelector('[data-x="cancel"], [data-s="close"], [data-v="close"], [data-n="close"]');
    if (btn) { btn.click(); return true; }
    if (ov.querySelector('[data-r="ok"]')) return false;      // Wiederherstellungs-Code: bewusst bestätigen
    return false;                                            // Pflichtfenster (Einrichtung, PIN-Pflicht)
  }
  if ($('ms-monteure').classList.contains('open')) { $('ms-monteure').classList.remove('open'); return true; }
  const app = document.querySelector('.app');
  if (window.innerWidth <= 940 && !app.classList.contains('sidebar-collapsed')) { app.classList.add('sidebar-collapsed'); return true; }
  return false;
}
/* Verlaufseinträge an die Zahl offener Ebenen angleichen */
function syncLayers() {
  const want = openLayers();
  while (layerEntries < want) {
    const st = history.state || {};
    history.pushState({ kdsNav: st.kdsNav || navSnapshot(), idx: st.idx || 0, kdsLayer: true }, '');
    layerEntries++;
  }
  if (layerEntries > want && (history.state || {}).kdsLayer) {
    const diff = layerEntries - want;
    layerEntries = want; ignorePops += 1; history.go(-diff);
  }
}
const layerObserver = new MutationObserver(() => setTimeout(syncLayers, 0));
[$('setup'), $('scan-ov'), $('confirm-modal-overlay'), $('ms-monteure'), document.querySelector('.app')].forEach(el =>
  layerObserver.observe(el, { attributes: true, attributeFilter: ['class'] }));

window.addEventListener('popstate', async (e) => {
  if (ignorePops) { ignorePops--; return; }
  if (layerEntries > 0) {
    layerEntries--;
    if (!closeTopLayer()) setTimeout(syncLayers, 0);   // Pflichtfenster: Eintrag wiederherstellen
    return;
  }
  const st = e.state || {};
  if (!st.kdsNav) return;
  if (S.protoEdit && navKey(st.kdsNav) !== navKey(navSnapshot())) {
    const cur = navSnapshot();
    if (!(await leaveProtoEdit())) { history.pushState({ kdsNav: cur, idx: (st.idx || 0) + 1 }, ''); return; }
  }
  applyNav(st.kdsNav);
});

/* Esc = ein Schritt zurück (Fenster schließen bzw. vorherige Seite) – nicht beim Tippen */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  if ($('confirm-modal-overlay').classList.contains('show') || $('ms-monteure').classList.contains('open')) return;  // eigene Esc-Behandlung
  const t = e.target, typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  if (!$('setup').classList.contains('hidden')) { if (!typing || t.type === 'password' || t.closest('#setup')) history.back(); return; }
  if (typing) { t.blur(); return; }                    // erst das Feld verlassen
  if ((history.state || {}).idx > 0 || layerEntries > 0) history.back();
});

/* =====================================================================
   Start
   ===================================================================== */
/* Startbildschirm: App erst zeigen, wenn Daten, Kürzel und Admin-Status feststehen (kein Umspringen der Seitenleiste) */
const BOOT_MIN_MS = 2000;                  // Schriftzug mindestens 2 Sekunden stehen lassen
const bootDone = () => setTimeout(() => document.body.classList.remove('booting'), Math.max(0, BOOT_MIN_MS - performance.now()));
setTimeout(bootDone, 8000);                // Sicherheitsnetz: nie dauerhaft verdeckt
async function start() {
  // Ausgangspunkt im Verlauf sofort eintragen – vor allen Fenstern (Kürzel-Auswahl, Einrichtung)
  { const st = history.state || {};
    if (!st.kdsNav || st.kdsLayer) history.replaceState({ kdsNav: navSnapshot(), idx: st.kdsNav ? (st.idx || 0) : 0 }, ''); }
  applyTheme();
  renderBuild();
  if (S.view === 'home') collapseAllNav();   // beim Öffnen: Seitenleiste nur mit den Hauptkategorien
  // Seitenleiste: gemerkter Zustand; auf dem Handy standardmäßig eingeklappt
  const sideState = lsGet('kds_sidebar_collapsed', null);
  if (sideState === 'true' || (sideState === null && window.innerWidth <= 940)) document.querySelector('.app').classList.add('sidebar-collapsed');
  CATEGORIES.forEach(c => $('arch-cat').insertAdjacentHTML('beforeend', `<option value="${esc(c)}">${esc(c)}</option>`));
  buildMonteurPanel();

  // Daten der alten Version einmalig übernehmen
  if (!lsGet('kds_migrated', '')) {
    try {
      const mig = migrateOldData();
      if (Object.keys(mig.templates).length) {
        lsSet('kds_migrated_templates', JSON.stringify(mig.templates));
        for (const [cat, d] of Object.entries(mig.drafts)) if (!lsGet(draftKey(cat), '')) lsSet(draftKey(cat), JSON.stringify(d));
        draft = loadDraft(S.cat);
      }
    } catch (e) { console.error('Übernahme alter Daten fehlgeschlagen', e); }
    lsSet('kds_migrated', '1');
  }

  const cfg = window.KDS_FIREBASE_CONFIG;
  if (cfg && cfg.apiKey && cfg.projectId) {
    try {
      const { createCloudStore } = await import('./store-firebase.js');
      S.store = createCloudStore(cfg);
      const { ready } = await S.store.start();
      if (!ready) { const msg = lsGet('kds_blocked_msg'); if (msg) lsSet('kds_blocked_msg', ''); await runSetup(msg || undefined); }
    } catch (e) {
      console.error(e);
      bootDone();
      document.body.insertAdjacentHTML('afterbegin', `<div style="background:#b42318;color:#fff;padding:10px 16px;font-size:14px">Verbindung zur Datenbank fehlgeschlagen: ${esc(e.message || e)} – Seite neu laden.</div>`);
      return;
    }
  } else {
    S.store = createLocalStore();
    S.store.seedTemplatesIfEmpty(lsJson('kds_migrated_templates', null));
  }

  S.store.onSync((state, detail) => {
    const label = { ok: 'OK', warn: 'Warnung', err: 'Fehler' }[state] || state;
    const btn = $('btn-me');
    btn.className = 'side-btn me-btn sync ' + state;
    $('sync-label').textContent = label;
    $('sync-detail').textContent = state === 'ok' ? '' : detail;
    $('sync-detail').className = 'sync-detail ' + state;
    btn.dataset.status = label + (detail ? ' – ' + detail : '');
    btn.title = [btn.dataset.who, btn.dataset.status].filter(Boolean).join(' · ');
  });
  let lostHandled = false;
  const onLostAccess = async (known) => {
    if (lostHandled) return; lostHandled = true;
    let banned = !!known;
    if (!banned) { try { banned = await S.store.isBanned(); } catch (e) { /* unbekannt */ } }
    S.store.leave();
    if (banned) lsSet('kds_blocked_msg', 'Dieses Gerät wurde von einem Admin gesperrt. Bitte an SE oder KÖ wenden.');
    showToast(banned ? 'Dieses Gerät wurde gesperrt' : 'Kein Zugriff mehr auf diese Werkstatt');
    setTimeout(() => location.reload(), 1500);
  };
  S.store.onLost(() => onLostAccess(false));
  // Offene Verbindungen merken eine Sperre nicht von selbst – daher das Werkstatt-Dokument beobachten
  S.store.onRunning((l) => { S.running = l; if (S.view === 'live') renderLive(); if (S.view === 'liveview') renderLiveView(); });
  setInterval(() => { if (S.view === 'live') renderLive(); }, 30000);    // „vor x Min.“ aktuell halten
  S.store.onWorkshop((d) => {
    S.gesperrt = Array.isArray(d.gesperrt) ? d.gesperrt : [];
    if (d.members && S.store.uid && d.members[S.store.uid] === false) onLostAccess(true);
  });
  S.store.onMembers((list) => { S.memberList = list; });

  S.store.onTemplates((all) => {
    const prevCat = S.templates[S.cat];
    S.templates = all;
    setTimeout(applyTextFixes, 0);
    if (S.view !== 'list') return;
    if (S.edit) { S.templates[S.cat] = prevCat || S.templates[S.cat]; return; } // eigene Bearbeitung hat Vorrang
    const a = document.activeElement;
    if (a && a.isContentEditable && $('groups-container').contains(a)) { S.renderDeferred = true; return; }
    renderFill();
  });
  S.store.onLagerCfg((cfg) => { S.lagerCfg = cfg || {}; });
  S.store.onArticles((list) => {
    S.lagerError = false;
    S.articles = list;
    renderNav();
    if (S.view === 'stock') renderStock();
    if (S.view === 'reorder') renderReorder();
    if (S.view === 'article' && S.openArticleId) {
      const live = list.find(x => x.id === S.openArticleId);
      if (!live) { closeArticleSubs(); S.view = 'stock'; S.openArticleId = null; S.artEdit = null; render(); showToast('Der Artikel wurde gelöscht'); return; }
      const ae = document.activeElement;
      const typing = ae && $('view-article').contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName);
      if (!S.artDirty && !typing && !$('confirm-modal-overlay').classList.contains('show')) { S.artEdit = normalizeArticle(live); renderArticle(); }
      else { renderArtCards(); renderPriceHist(); }   // nur Bestand/Ampel/Preise aktualisieren, ohne die Eingabe zu stören
    }
  }, (err) => {
    S.lagerError = err && err.code === 'permission-denied' ? 'rules' : 'other';
    if (S.view === 'stock') renderStock();
  });
  S.store.onOrders((list) => {
    S.ordersError = false;
    S.orders = list;
    if (S.view === 'list' && !S.edit && draft.header && draft.header.orderId) applyRemoteSvc();
    if (S.view === 'live') renderLive();
    if (S.view === 'stats') renderStats();
    renderNav();
    if (S.view === 'orders') renderOrders();
    if (S.view === 'order' && S.openOrderId) {
      const remote = list.find(o => o.id === S.openOrderId);
      if (!remote) { S.view = 'orders'; S.openOrderId = null; S.orderEdit = null; render(); showToast('Der Auftrag wurde gelöscht'); return; }
      const focused = document.activeElement && $('view-order').contains(document.activeElement);
      if (!S.orderDirty && !focused && $('setup').classList.contains('hidden')
          && JSON.stringify(pickOrder(remote)) !== JSON.stringify(pickOrder(S.orderEdit))) {
        S.orderEdit = normalizeOrder(remote); renderOrder();
      }
    }
  }, (err) => {
    S.ordersError = err && err.code === 'permission-denied' ? 'rules' : 'other';
    if (S.view === 'orders') renderOrders();
  });
  S.store.onVehicles((list) => {
    S.fleetError = false;
    S.vehicles = list;
    fillVehicleList();
    $('fleet-count').textContent = list.length;
    // im Bearbeitungsmodus nicht neu zeichnen, solange getippt wird (sonst springt der Cursor)
    const typing = document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('fe-in');
    if (S.view === 'fleet' && $('setup').classList.contains('hidden') && !typing) renderFleet();
    if (S.view === 'todo' && S.todoTab === 'pruef') renderTodos();
    if (S.view === 'list' && !S.edit && draft.header.fId && !draft.header.vehId) { syncHeaderVehicle(); saveDraft(); }
  }, (err) => {
    S.fleetError = err && err.code === 'permission-denied' ? 'rules' : 'other';
    if (S.view === 'fleet') renderFleet();
  });
  S.store.onProtocols((list) => {
    S.protocols = list;
    if (S.view === 'archive') renderArchive();
    if (S.view === 'protocol') { if (!list.find(p => p.id === S.openId)) { S.view = 'archive'; } render(); }
    $('arch-count').textContent = list.length;
  });

  S.store.onPinFlags((flags) => { S.pinFlags = flags; });
  S.claim = await S.store.getClaim();
  // Admin-Kürzel ohne gültigen PIN-Nachweis (z. B. nach dem Update auf PIN-Schutz)
  if (isAdmin(S.me) && !amAdmin()) {
    const was = S.me;
    S.me = ''; lsSet('kds_me', '');
    render(); bootDone();
    await pickMe(false, `${was} ist jetzt mit PIN geschützt. Tippe auf ${was}, um dich anzumelden.`);
  }
  if (!S.me) await pickMe(false);
  if (S.store.mode === 'cloud' && S.me && !isAdmin(S.me)) S.store.setMe(S.me).catch(() => {});
  render();
  applyTextFixes();
  requestAnimationFrame(bootDone);
}

start();

/* Offline-Fähigkeit + automatische Updates: Service Worker (nur über http/https)
   - prüft beim Öffnen, beim Zurückholen aus dem Hintergrund und alle 30 Minuten
     auf eine neue Version,
   - lädt die Seite dann einmal selbst neu – aber nicht mitten in einer Bearbeitung
     oder einem offenen Dialog; dann beim nächsten ruhigen Moment. */
function busyForReload() {
  const overlayOpen = !$('setup').classList.contains('hidden') || $('confirm-modal-overlay').classList.contains('show');
  const a = document.activeElement;
  const typing = a && (a.isContentEditable || a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT');
  return S.edit || S.protoEdit || S.artDirty || S.fleetEdit || S.akteDirty || !!S.akteUpload || !!S.orderUpload || overlayOpen || typing || !!touchDrag;
}

if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !window.KDS_NO_SW) {
  window.addEventListener('load', async () => {
    let reg;
    const hadController = !!navigator.serviceWorker.controller;
    try { reg = await navigator.serviceWorker.register('sw.js'); } catch (e) { return; }

    let updateReady = false, reloading = false;
    const reloadNow = () => {
      if (reloading) return;
      if (busyForReload()) { updateReady = true; return; }
      reloading = true;
      location.reload();
    };
    // Neue Version hat die Kontrolle übernommen (sw.js: skipWaiting + clients.claim)
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return;            // allererste Installation: nichts neu zu laden
      reloadNow();
    });
    // Aufgeschobenes Update nachholen, sobald nichts mehr offen ist
    const retry = () => { if (updateReady) reloadNow(); };
    ['click', 'focusout', 'keyup'].forEach(t => document.addEventListener(t, () => setTimeout(retry, 300)));

    const check = () => { if (navigator.onLine) reg.update().catch(() => {}); };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') check();
      else retry();                           // App geht in den Hintergrund: guter Moment
    });
    window.addEventListener('online', check);
    setInterval(check, 30 * 60 * 1000);
  });
}
