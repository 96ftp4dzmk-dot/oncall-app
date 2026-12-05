/* Notes PWA - list / detail / chart rendering ported from booklet_app.TEMPLATE, plus the PWA flow:
 * first-run setup (Face ID enrolment or backup password) -> local encrypted blob (IndexedDB) -> Face ID / password
 * login -> decrypt in memory; background download of a newer blob; computer status + 「請更新」 request; monthly
 * key rotation; idle lock that wipes plaintext and keys without reloading the page. */
'use strict';
if (top !== self) { try { top.location = self.location.href; } catch (e) { /* ignore */ } throw new Error('framed'); }

const IS_LOCALHOST = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
const LOCAL = IS_LOCALHOST && new URLSearchParams(location.search).has('local');   // dev only: ./data.json, ./status.json, ./grant.json
const RP_ID = '96ftp4dzmk-dot.github.io';
const PERIOD_RE = /^\d{4}-\d{2}$/;
const IDLE_MS = 10 * 60 * 1000;                                             // lock after 10 min idle / hidden
const STALE_H = 3;                                                          // status older than this: PC may be off
const POLL_MS = 90 * 1000, POLL_MAX_MS = 20 * 60 * 1000;                    // after 「請更新」: poll status for new data
const GRANT_POLL_MS = 60 * 1000;                                            // waiting for approval: check ?a=grant
const ROT_RETRY_MS = 6 * 3600e3;                                            // resend an unanswered rotation after this

/* local dev only: a simulated passkey. PRF(salt) = SHA-256("oncall-fake-passkey-v1\0" || salt), the same derivation
 * pwa_make_fake_data.py uses for the fake x25519 user. Never defined on a real host. */
if (LOCAL) {
  window.__TEST_PRF__ = salt => {
    const pre = new TextEncoder().encode('oncall-fake-passkey-v1\x00'), m = new Uint8Array(pre.length + salt.length);
    m.set(pre); m.set(salt, pre.length);
    return sha256(m);
  };
}

/* data / status: the access key goes in the POST body, never in the URL (proxy logs, history) */
const fetchData = key => LOCAL ? getJSON('./data.json') : postJSON({a: 'data', k: key});
const fetchStatus = () => LOCAL ? getJSON('./status.json') : postJSON({a: 'status', k: REG.access});
const grantUrl = acct => LOCAL ? './grant.json' : EXEC_URL + '?a=grant&acct=' + encodeURIComponent(acct);

let REG = null;       // registration (IndexedDB "reg"): {state:'pending'|'ok', mode:'x'|'pw', acct, access, grant, grantP, ...}
let BLOB = null;      // encrypted payload as stored (has plaintext stamp/count only)
let STATUS = null;    // last status.json
let D = null, P = null;   // decrypted app data (memory only, wiped by lock())
let KEYS = null;      // Face ID: {period: X25519 private key} from this login's PRF outputs (memory only)
let KEK = null, USER = null, LOGIN_KEY = null;   // password login: kek64, account, "salt|iterations" at login (memory only)
let AUTH = null;      // auth key signing refresh / rotate requests (memory only)
let AUTH_BAD = false; // the server answered err:"auth" (access key revoked)
let PENDING = null;   // newer decrypted data waiting until the detail pane is closed (memory only)
let POLL = null;      // interval id of the post-request status poll
let GPOLL = null;     // interval id of the grant poll
let NOTE = '';        // small notice (offline / cloud unavailable)
let REQ_MSG = '';     // result of the last 「請更新」
let REQ_SENDING = false;   // a 「請更新」 POST is in flight
let SESSION = 0;      // bumped by lock(): async work that started in an earlier session must not touch the screen or memory
let ITEMS = [];       // priority items for the current data (logic.js priorityItems), memory only
let NEW_ITEMS = [];   // today's newly signed-off lab / culture / TM / imaging / pathology / CXR items, memory only
let CHECKS = [];      // ticked item ids in tick order, memory only; stored encrypted (see loadChecks / saveChecks)
let BANNER_CTX = {badStampIgnored: false, newKeyUnopenable: false, pending: false};   // inputs of logic.js pickBanner
const APP_V = 'v81';   // keep equal to SHELL_V in sw.js
const NOTE_INFO = 'oncall-notes-v1';   // subkey label for the to-do notes and the audio (crypto.js sealBytes)
let NOTES = {};       // {chart: {todo: bool, items: [{id, t, done}], audio: [{id, ts, s, mime}]}}; memory only, stored sealed
let UNDO = null;      // last 「待辦」 change {chart, before} for the 復原 button
let REC = null, RECCHUNKS = [], RECT0 = 0;   // MediaRecorder in progress (memory only, dropped on lock)
let AUDIO = null;     // element that is playing a recording (stopped on lock)
let AUDIO_URL = null; // object URL for the active recording (revoked on lock/switch/end)

const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[‪-‮⁦-⁩]/g, '')
  .replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const num = v => { const n = Number(v); return v == null || v === '' || !Number.isFinite(n) ? '–' : String(n); };
const mk = (t, on) => on ? `<span class="mk">${esc(t)}</span>` : esc(t);
const pad = n => String(n).padStart(2, '0');
const fmtT = ms => { const d = new Date(Number(ms)); return `${pad(d.getUTCMonth()+1)}/${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const fmtTD = (ms, yr) => { const d = new Date(Number(ms)); return (yr ? String(d.getUTCFullYear()).slice(-2) + '/' : '') + `${pad(d.getUTCMonth()+1)}/${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const clip = (s, n) => String(s == null ? '' : s).slice(0, n || 20);
const own = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
function hist(u) { try { history.replaceState(null, '', u || location.pathname + location.search); } catch (e) {} }

/* ================= rendering ================= */
/* UI wording that would reveal the setting is NOT in this public file: neutral defaults here, the real words arrive inside the
 * encrypted payload (d.ui) after login. {key} tokens in data-t / data-tp attributes of index.html are filled by applyUi(). */
const U0 = {bed: 'ID-2', chart: 'ID-1', pt: 'item', duty: 'Beacon', zi: 'A', zo: 'B', sp: 'Memo'};
const U = Object.assign({}, U0);
const fmtU = s => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in U ? U[k] : m));
function applyUi(ui) {
  Object.assign(U, U0);
  if (ui && typeof ui === 'object') Object.keys(U0).forEach(k => { if (typeof ui[k] === 'string' && ui[k].length > 0 && ui[k].length <= 20) U[k] = ui[k].replace(/[<>&"'`\\$]/g, '') || U0[k]; });   // used inside innerHTML templates: no markup characters survive
  LG.setInner(U.zi);
  document.querySelectorAll('[data-t]').forEach(e => { e.textContent = fmtU(e.dataset.t); });
  document.querySelectorAll('[data-tp]').forEach(e => { e.placeholder = fmtU(e.dataset.tp); });
}
/* v66 modes, picked on the #modes screen after every unlock (logic.js modeIdx decides who is in each). The choice is not
 * sensitive: kept in localStorage 'beacon-mode' (v60 values migrate: night -> im, second -> second, plain -> picker) */
const MODES = [['im', 'A', '內科總值', '13 個內科 · {duty}日 Q4H'], ['second', 'B', '次專科二線', 'MO / HEMA · {zi} / {zo} · {duty}日 Q4H'],   // wording rides in payload (fmtU)
               ['lite', 'C', '平日 Lite', '勾選主治 · 平日 07·12·15 + 會診'], ['consult', 'D', '會診', 'MO / HEMA 未回覆會診 · 10·13·17']];
const modeOf = id => MODES.find(m => m[0] === id) || MODES[0];
const loadMode = () => { try { return migrateMode(localStorage.getItem('beacon-mode')); } catch (e) { return ''; } };
const saveMode = m => { try { localStorage.setItem('beacon-mode', m); } catch (e) { /* private mode */ } };
/* zone of mode B as a side ('i' = U.zi, 'o' = U.zo): the zone words themselves are never stored in plaintext */
const loadZs = () => { try { return localStorage.getItem('beacon-zone') === 'o' ? 'o' : 'i'; } catch (e) { return 'i'; } };
const saveZs = z => { try { localStorage.setItem('beacon-zone', z === 'o' ? 'o' : 'i'); } catch (e) { /* private mode */ } };
const zoneWord = () => st.zs === 'o' ? U.zo : U.zi;
const newSt = () => ({tab: 'pri', zs: loadZs(), q: '', mode: loadMode() || 'im', idx: [], cur: -1, from: 'pri', order: [], labMode: false, labSel: new Set(), ltOpen: null});
let st = newSt();
const SCHED = '總值／二線：{duty}日 Q4H｜平日 Lite：平日 07·12·15｜會診：10·13·17';
/* English outlined labels only (no Chinese on a patient): CRIT NEW DNR EOL; NF is expressed by the ANC chip */
function tags(p) {
  let h = '';
  if (p.crit) h += '<span class="tag t-CRIT">CRIT</span>';
  if (p.new) h += '<span class="tag t-NEW">NEW</span>';
  if (p.dnr) h += '<span class="tag t-DNR">DNR</span>';
  if (p.end) h += '<span class="tag t-EOL">EOL</span>';
  return h;
}
const chipHtml = it => `<span class="chip g${Number(it.g)}">${esc(it.txt)}</span>`;

/* recompute the priority items from P and drop ticks whose item is gone or changed -> true when the ticks changed */
/* v66: every record is full (a v60 "x" record is treated as a normal one). ITEMS = priority items of every record (ticks are
   pruned against these, so switching modes never drops a tick); MITEMS = the ones of the current mode's set (優先 tab). */
let MITEMS = [], MNEW = [], MTODO = [], TODO_ITEMS = [];   // v81: TODO_ITEMS = the relay's auto 今日待辦 (logic.js todoItems)
const liteTicks = () => (NOTES && Array.isArray(NOTES._lite) ? NOTES._lite.map(String) : []);
const consList = () => (D && Array.isArray(D.cons) ? D.cons.filter(c => c != null && c !== '') : []);
/* indexes of the current mode's set; searching = a query is typed (mode B then covers both zones) */
const modeSet = searching => (P ? modeIdx(P, st.mode, {zone: zoneWord(), ticks: liteTicks(), cons: consList(), searching: !!searching}) : []);
function refreshMode() { const s = new Set(modeSet(false)); MITEMS = ITEMS.filter(it => s.has(it.pi)); MNEW = NEW_ITEMS.filter(it => s.has(it.pi)); MTODO = TODO_ITEMS.filter(it => s.has(it.pi)); }
function recalc() {
  ITEMS = priorityItems(P);
  NEW_ITEMS = allNewReportItems(P);
  TODO_ITEMS = todoItems(P);
  const kept = dailyChecks(pruneChecks(CHECKS, ITEMS.concat(NEW_ITEMS, TODO_ITEMS)), NOTES._ct, Date.now()), changed = kept.length !== CHECKS.length;
  CHECKS = kept;
  refreshMode();
  return changed;
}
/* a mode that cannot list anyone yet: the reason as an empty-state block, or '' */
function modeEmpty() {
  if (st.mode === 'consult' && !consList().length && !(P && P.some(p => consForPatient(p, null).length))) return `<div class="empty">目前沒有未回覆會診<small>MO / HEMA 目前無待回覆會診單，或請改用其他模式。</small></div>`;
  if (st.mode === 'lite' && !liteTicks().length) return `<div class="empty">尚未勾選主治<small>在上方「主治」清單勾選要看的主治醫師（含會診串接主治）</small></div>`;
  return '';
}

const TAB_TITLE = {pri: '優先', all: '全部', todo: '待辦'};
/* 待辦 tab: the indexes of the patients whose note is marked 待辦 (left swipe), in P order */
function renderTabs() {
  const open = patientGroups().filter(x => !x.done).length + MNEW.filter(it => !CHECKS.includes(it.id)).length + todoRows().open.length;
  $('.tb [data-tab=pri]').innerHTML = '優先' + (open ? `<span class="ct">${open}</span>` : '');
  $('.tb [data-tab=all]').textContent = `全部 ${modeSet(false).length}`;
  document.querySelectorAll('.tb button').forEach(b => b.classList.toggle('on', b.dataset.tab === st.tab));
  $('#ttl').textContent = TAB_TITLE[st.tab] || '優先';
  const m = modeOf(st.mode);
  $('#mdb').innerHTML = `<b>${m[1]}</b> ${esc(m[2])} <span>▾</span>`;
  renderMbar();
}
/* bar under the header, the same for both tabs: B = zone switch, C = attending tick list, else nothing */
function renderMbar() {
  const zs = st.mode === 'second', searching = splitTerms(st.q).length > 0;
  $('#zone').style.display = zs ? '' : 'none';
  $('#zone').innerHTML = zs ? [['i', U.zi], ['o', U.zo]].map(([k, z]) => `<button type="button" class="${st.zs === k && !searching ? 'on' : ''}" data-z="${k}">${esc(z)} ${P.filter(p => isMH(p) && p.zone === z).length}</button>`).join('') : '';
  const lt = $('#lite');
  if (st.mode !== 'lite') { lt.innerHTML = ''; lt.style.display = 'none'; return; }
  const list = attendingList(P, consList()), on = new Set(liteTicks()), n = list.filter(a => on.has(a.key)).length;
  const open = st.ltOpen == null ? !n : st.ltOpen;
  const cntTxt = a => a.cn ? (a.n ? `${a.n}+會診${a.cn}` : `會診${a.cn}`) : String(a.n);
  lt.style.display = '';
  lt.innerHTML = `<button type="button" class="lth" data-ltog aria-expanded="${open}">主治 <small>已選 ${n} / ${list.length} 位</small><span class="chev">${open ? '▾' : '▸'}</span></button>` + (open ?
    (list.length ? list.map(a => `<div class="ltr${on.has(a.key) ? ' on' : ''}" role="checkbox" aria-checked="${on.has(a.key)}" tabindex="0" data-lk="${esc(a.key)}"><span class="cbx"></span><span class="ln">${esc(a.name)}</span><small>${esc(a.dr)}</small><em>${esc(cntTxt(a))}</em></div>`).join('')
      : `<div class="ltr0">這份資料沒有 MO / HEMA ${U.pt}</div>`)
    + '<div class="ltb"><button type="button" data-lall="1">全選</button><button type="button" data-lall="0">清除</button></div>' : '');
}
/* Lite ticks live in the sealed notes (NOTES._lite = attending keys), like the 優先 tick times */
function setLite(keys) {
  NOTES._lite = Array.from(new Set(keys.map(String)));
  if (!NOTES._lite.length) delete NOTES._lite;
  saveNotes();
  refreshMode(); renderTabs(); renderPri(); renderAll();
}
function showTab(t) {
  st.tab = t;
  $('#pri').style.display = t === 'pri' ? '' : 'none';
  $('#all').style.display = t === 'all' ? '' : 'none';
  renderTabs();
  if (t === 'pri') renderPri(); else renderAll();
}
/* 三個頁面左右滑動切換（循環）：右滑 優先 → 待辦 → 全部 → 優先；左滑反向 */
const TAB_ORDER = ['pri', 'all'];
function stepTab(dir) { const i = TAB_ORDER.indexOf(st.tab); showTab(TAB_ORDER[(i + dir + TAB_ORDER.length) % TAB_ORDER.length]); window.scrollTo(0, 0); }
(function bindTabSwipe() {
  const el = document.getElementById('list');
  if (!el) return;
  let s = null;
  el.addEventListener('touchstart', e => {
    if (e.touches.length !== 1 || e.target.closest('input,textarea,.seg,.pgb')) { s = null; return; }
    s = {x: e.touches[0].clientX, y: e.touches[0].clientY};
  }, {passive: true});
  el.addEventListener('touchend', e => {
    const t = e.changedTouches && e.changedTouches[0];
    if (!s || !t) { s = null; return; }
    const dx = t.clientX - s.x, dy = t.clientY - s.y; s = null;
    if (Math.abs(dx) >= 60 && Math.abs(dx) > Math.abs(dy) * 2 && P) stepTab(dx > 0 ? 1 : -1);   // 右滑 = 優先→待辦→全部→優先；左滑反向
  }, {passive: true});
  el.addEventListener('touchcancel', () => { s = null; }, {passive: true});
})();

/* v81 優先 tab, top to bottom: 今日待辦事項 (auto to-dos + hand-written ones) | 今日未讀檢查檢驗報告 | the rule groups
 * (抗生素需調整, VITAL SIGNS, AKI, 洗腎患者, 其他異常) | 已處理. Every row is the same flat check row; one row = one patient in
 * one group, so ticking it moves that row (only) to 已處理. Ticks are cleared at local midnight (logic.js dailyChecks). */
function patientGroups() {
  const by = new Map();
  MITEMS.forEach(it => { const k = it.pi + '|' + it.g; if (!by.has(k)) by.set(k, []); by.get(k).push(it); });
  return Array.from(by.values()).map(its => ({pi: its[0].pi, g: its[0].g, its: its, done: its.every(it => CHECKS.includes(it.id))}));
}
let PRI_COLL = new Set();      // collapsed 優先 groups (group number, 'done', 'newr', 'newrdone', 'todo', 'tododone')
/* when each priority tick was made: NOTES._ct = {item id: ms}, sealed with the notes (feeds 今日處理 and the daily reset) */
function markTicks(before) {
  const ct = Object.assign({}, NOTES._ct || {}), now = Date.now();
  CHECKS.forEach(id => { if (!before.includes(id)) ct[id] = now; });
  before.forEach(id => { if (!CHECKS.includes(id)) delete ct[id]; });
  NOTES._ct = ct; saveNotes();
}
const t0Today = () => new Date().setHours(0, 0, 0, 0);
/* one flat check row, the same for every block: [✓] bed / name / chart / attending | body | › */
function ckRow(o) {
  const p = P[o.pi] || {};
  const data = o.id != null ? `data-id="${esc(o.id)}"` : o.nid != null ? `data-nchart="${esc(p.chart)}" data-nid="${esc(o.nid)}"` : `data-pi="${Number(o.pi)}" data-g="${Number(o.g)}"`;
  return `<div class="ck${o.done ? ' done' : ''}" role="checkbox" aria-checked="${!!o.done}" tabindex="0" ${data}><span class="cbx"></span><span class="idc"><span class="bed">${esc(p.bed)}</span><span class="nm">${esc(p.name)}</span><span class="pmeta">${esc(p.chart || '')}</span><span class="pmeta">${esc(p.vs || '')}</span></span><span class="nbody">${o.body}</span><button class="go" type="button" data-go="${Number(o.pi)}" aria-label="開啟${U.pt}頁">›</button></div>`;
}
function blkHead(key, title, open, total, extra) {
  const c = PRI_COLL.has(key);
  return `<div class="new-h tg" role="button" tabindex="0" aria-expanded="${!c}" data-gtog="${key}"><span>${title}</span><span class="nbdg${open ? '' : ' zero'}">${open} / ${total}</span>${extra || ''}<span class="chev${extra ? '' : ' solo'}">${c ? '▸' : '▾'}</span></div>`;
}
function doneSub(key, title, rows) {
  if (!rows.length) return '';
  const c = PRI_COLL.has(key);
  return `<div class="new-sub tg" role="button" tabindex="0" aria-expanded="${!c}" data-gtog="${key}"><span>${title} ${rows.length}</span><span class="chev">${c ? '▸' : '▾'}</span></div>` + (c ? '' : rows.join(''));
}
/* 今日待辦事項: the relay's auto to-dos (Bundle care over its limit, IV 抗生素未會診感染科) + every hand-written 待辦 of the mode's
 * patients. A hand-written one ticked here is marked done on the patient page too; done ones from before today are not shown. */
function todoRows() {
  const t0 = t0Today(), open = [], done = [];
  MTODO.forEach(it => { const d = CHECKS.includes(it.id); (d ? done : open).push({pi: it.pi, id: it.id, done: d, body: `<span class="nk abn">待辦</span><span class="ns">${esc(it.txt)}</span>`}); });
  modeSet(false).forEach(pi => noteItems(P[pi].chart).forEach(x => {
    if (!x.t) return;
    if (!x.done) open.push({pi: pi, nid: x.id, done: false, body: `<span class="nk">手寫</span><span class="ns">${esc(x.t)}</span>`});
    else if (Number(x.dt) >= t0) done.push({pi: pi, nid: x.id, done: true, body: `<span class="nk">手寫</span><span class="ns">${esc(x.t)}</span>`});
  }));
  return {open, done};
}
function todoHtml() {
  const r = todoRows(), total = r.open.length + r.done.length;
  if (!total) return `<div class="newblk"><div class="new-h"><span>今日待辦事項</span><span class="nbdg zero">0</span></div><div class="new-e">沒有待辦事項（病患頁左滑可加入手寫待辦）</div></div>`;
  let h = `<div class="newblk">` + blkHead('todo', '今日待辦事項', r.open.length, total);
  if (!PRI_COLL.has('todo')) h += r.open.map(ckRow).join('') + doneSub('tododone', '已處理', r.done.map(ckRow));
  return h + '</div>';
}
/* 今日未讀檢查檢驗報告 (每次刷新出現的今日新檢驗、培養、腫瘤指標、重點影像、病理、CXR，閱讀後打勾) */
function newReportsHtml() {
  if (!P) return '';
  if (!MNEW.length) return `<div class="newblk"><div class="new-h"><span>今日未讀檢查檢驗報告</span><span class="nbdg zero">0</span></div><div class="new-e">目前尚無今日新簽發的檢驗或檢查報告</div></div>`;
  const open = MNEW.filter(it => !CHECKS.includes(it.id)), done = MNEW.filter(it => CHECKS.includes(it.id));
  const body = it => `${it.t ? `<span class="ntm">${esc(it.t)}</span>` : ''}${it.k ? `<span class="nk${it.abn ? ' abn' : ''}">${esc(it.k)}</span>` : ''}<span class="ns${it.abn ? ' abn' : ''}">${esc(it.s)}</span>`;
  const clrBtn = !PRI_COLL.has('newr') && open.length ? '<button class="nclr" type="button" data-newall="1">全部已讀</button>' : '';
  let h = `<div class="newblk">` + blkHead('newr', '今日未讀檢查檢驗報告', open.length, MNEW.length, clrBtn);
  if (!PRI_COLL.has('newr')) h += open.map(it => ckRow({pi: it.pi, id: it.id, done: false, body: body(it)})).join('')
    + doneSub('newrdone', '已讀報告', done.map(it => ckRow({pi: it.pi, id: it.id, done: true, body: body(it)})));
  return h + '</div>';
}
function markAllNewRead() {
  const ids = MNEW.filter(it => !CHECKS.includes(it.id)).map(it => it.id);
  if (!ids.length) return;
  const before = CHECKS.slice();
  CHECKS = CHECKS.concat(ids);
  markTicks(before);
  renderPri(); renderTabs();
  return saveChecks();
}
/* 今日處理: one line per patient of the mode's set, bed／name／chart no.／已完成：… (items ticked or finished today) */
function todayDoneLines() {
  const t0 = t0Today(), ct = NOTES._ct || {}, by = new Map();
  const add = (pi, txt) => { if (!by.has(pi)) by.set(pi, []); const L = by.get(pi); if (!L.includes(txt)) L.push(txt); };
  const tickedToday = id => CHECKS.includes(id) && Number(ct[id]) >= t0;
  MITEMS.forEach(it => { if (tickedToday(it.id)) add(it.pi, it.txt); });
  MTODO.forEach(it => { if (tickedToday(it.id)) add(it.pi, `待辦「${it.txt}」`); });
  MNEW.forEach(it => { if (tickedToday(it.id)) add(it.pi, `已讀 ${it.k ? it.k + ' ' : ''}${it.s}`); });
  modeSet(false).forEach(pi => noteItems(P[pi].chart).forEach(x => { if (x.t && x.done && Number(x.dt) >= t0) add(pi, `待辦「${x.t}」`); }));
  return Array.from(by.keys()).sort((a, b) => cmpWard(P[a], P[b]) || a - b)
    .map(pi => `${P[pi].bed}／${P[pi].name}／${P[pi].chart}／已完成：${by.get(pi).join('、')}`);
}
function openTodayDone() {
  const lines = todayDoneLines(), txt = lines.join('\n');
  const box = $('#tdx');
  box.innerHTML = `<div class="tdx-in"><div class="tdx-h">今日處理 <small>${lines.length} 人</small></div><textarea readonly class="tdx-t" rows="12">${esc(txt || '今天尚無已完成項目')}</textarea><div class="tdx-b"><button type="button" data-tdxcopy="1"${txt ? '' : ' disabled'}>複製</button><button type="button" data-tdxclose="1">關閉</button></div></div>`;
  box.classList.add('on');
}
async function copyTodayDone() {
  const t = $('#tdx .tdx-t'); if (!t) return;
  try { await navigator.clipboard.writeText(t.value); toast('已複製'); }
  catch (e) { t.focus(); t.select(); try { document.execCommand('copy'); toast('已複製'); } catch (e2) { toast('請長按文字自行複製'); } }
}
function renderPri() {
  const el = $('#pri');
  const me = modeEmpty();
  if (me) { el.innerHTML = me; return; }
  const groups = patientGroups(), open = groups.filter(x => !x.done), done = groups.filter(x => x.done);
  const gname = g => (GROUPS.find(x => x.g === g) || {}).name || '';
  const row = x => ckRow({pi: x.pi, g: x.g, done: x.done, body: `<span class="pchips">${x.its.map(chipHtml).join('')}</span>${x.done ? `<small class="dgn">${esc(gname(x.g))}</small>` : ''}`});
  let h = todoHtml() + newReportsHtml();
  h += `<div class="pg"><span>${done.length} / ${groups.length} 項</span><div class="pgb"><span style="width:${groups.length ? Math.round(done.length / groups.length * 100) : 0}%"></span></div><button class="docb" data-tdx="1" type="button">今日處理</button></div>`;
  if (!groups.length) h += '<div class="empty">目前沒有需要優先處理的項目<small>門檻見「⋯」選單的「優先門檻」</small></div>';
  GROUPS.forEach(g => { const rows = open.filter(x => x.g === g.g);
    if (rows.length) { const c = PRI_COLL.has(g.g);
      h += `<div class="gh g${g.g} tg" role="button" tabindex="0" aria-expanded="${!c}" data-gtog="${g.g}"><i></i>${g.name} · ${rows.length}<span class="chev">${c ? '▸' : '▾'}</span></div>` + (c ? '' : rows.map(row).join('')); } });
  if (done.length) { const c = PRI_COLL.has('done');
    h += `<div class="donehd tg" role="button" tabindex="0" aria-expanded="${!c}" data-gtog="done">已處理 ${done.length}<span class="chev">${c ? '▸' : '▾'}</span></div>` + (c ? '' : done.map(row).join('')); }
  el.innerHTML = h;
}
/* tick / untick every item of one patient in one group (one row) */
function togglePatient(pi, g) {
  const ids = ITEMS.filter(it => it.pi === pi && (g == null || it.g === g)).map(it => it.id);
  const all = ids.length > 0 && ids.every(id => CHECKS.includes(id));
  const before = CHECKS.slice();
  CHECKS = all ? CHECKS.filter(id => !ids.includes(id)) : CHECKS.concat(ids.filter(id => !CHECKS.includes(id)));
  markTicks(before);
  renderPri(); renderTabs();
  if ($('#detail').style.display === 'block' && st.cur >= 0) renderPend(st.order[st.cur]);
  return saveChecks();
}
/* a hand-written 待辦 ticked on the 優先 tab: the same done / dt fields the patient page sets */
function toggleNoteByChart(chart, id) {
  const n = NOTES[chart]; if (!n || !Array.isArray(n.items)) return;
  n.items = n.items.map(x => x.id === id ? Object.assign({}, x, {done: !x.done, dt: x.done ? null : Date.now()}) : x);
  saveNotes(); renderPri(); renderTabs();
}

function renderAll() {
  const terms = splitTerms(st.q), m = st.mode, cons = consList();
  renderMbar();
  $('#allh').textContent = `${modeOf(m)[1]} ${modeOf(m)[2]} · 全部${U.pt}`;
  /* one search field for every mode: inside the mode's set (mode B: both zones while a query is typed) */
  st.idx = modeSet(terms.length > 0).filter(i => searchMatch(P[i], terms));
  const me = modeEmpty();
  if (me) { st.idx = []; $('#cards').innerHTML = me; return; }
  /* lite: group by ticked attending key (consulted cross-dept records sit right under their linked ticked VS) */
  const lab = {}, drSub = {}, cnt = {}, gkOf = {};
  if (m === 'lite') {
    const map = vsKeyMap(P), ticks = new Set(liteTicks()), attBy = new Map(attendingList(P, cons).map(a => [a.key, a]));
    st.idx.forEach(i => {
      const p = P[i], k = liteGroupKey(p, ticks, cons, map), a = attBy.get(k);
      gkOf[i] = k; cnt[k] = (cnt[k] || 0) + 1;
      if (!lab[k]) { lab[k] = (a && a.name) || String(p.vs || p.dr || '（未填主治）'); drSub[k] = (a && a.dr) || ''; }
    });
    st.idx.sort((a, b) => { const ka = gkOf[a], kb = gkOf[b]; return lab[ka].localeCompare(lab[kb], 'zh-Hant') || ka.localeCompare(kb) || cmpWard(P[a], P[b]) || a - b; });
  }
  else st.idx.sort((a, b) => cmpWard(P[a], P[b]) || a - b);   // 第二 → 急診 → 第一 大樓, high ward first
  /* consult: requests whose chart is not in this payload are still listed (as plain lines) so none is missed */
  const inP = new Set(P.map(p => String(p.chart == null ? '' : p.chart).trim()));
  const orphan = m === 'consult' && !terms.length ? cons.filter(c => !inP.has(String(c && typeof c === 'object' ? c.chart : c).trim())) : [];
  const orphanHtml = orphan.length ? `<div class="sec">不在名單內的會診 ${orphan.length}</div>` + orphan.map(c => { const o = c && typeof c === 'object' ? c : {chart: c};
    return `<div class="cso"><b>${esc(o.chart)}</b><span>${esc([o.sec || o.dept, o.vs ? '串接 ' + o.vs : '', o.from ? '原科 ' + o.from : ''].filter(Boolean).join(' · '))}</span><small>${esc([o.reason, o.asked, o.req].filter(Boolean).join(' · '))}</small></div>`; }).join('') : '';
  if (!st.idx.length) { $('#cards').innerHTML = `<div class="empty">沒有符合的${U.pt}</div>` + orphanHtml; return; }
  const by = {};
  ITEMS.forEach(it => { (by[it.pi] = by[it.pi] || []).push(it); });
  let h = '', lastDr = null;
  st.idx.forEach(i => {
    const p = P[i];
    if (m === 'lite' && gkOf[i] !== lastDr) { lastDr = gkOf[i]; h += `<div class="vh">${esc(lab[lastDr])}<span>${esc(drSub[lastDr] || '')}</span><em>${cnt[lastDr]}</em></div>`; }
    const all = by[i] || [], have = new Set(all.map(x => x.key));
    const chips = all.filter(x => x.key !== 'CRIT' && x.key !== 'NEW').map(chipHtml).join('');
    const mild = (Array.isArray(p.labs) ? p.labs : []).filter(l => l && l.abn && !have.has(l.l)).map(l => `${esc(l.l)} ${esc(labText(l))}${labArrow(l.l, l.v)}`);
    const r2 = chips + (mild.length ? `<span class="mild">${mild.slice(0, 3).join(' · ')}${mild.length > 3 ? ' +' + (mild.length - 3) : ''}</span>` : '');
    const cs = consForPatient(p, cons);
    const cTags = cs.map(c => `<span class="tag t-CONS">會診 ${esc(c.sec || '會診')} · ${esc(c.vs || '未指定')}</span>`).join('');
    const cLines = cs.map(c => `<div class="csn"><b>串接 ${esc(c.vs || '未指定主治')}</b>${c.from ? ` · 原科 ${esc(c.from)}` : ''}${c.reason ? ` — ${esc(c.reason)}` : ''}</div>`).join('');
    const dept = !isMH(p) && p.dept ? `<span class="tag t-DEPT">${esc(p.dept)}</span>` : '';
    h += `<div class="pr" role="button" tabindex="0" data-i="${i}"><div class="r1"><span class="bed">${esc(p.bed)}</span><span class="nm">${esc(p.name)}</span><span class="id">${esc(p.chart)}</span><span class="sp"></span>${cTags}${dept}${tags(p)}</div>${r2 ? `<div class="r2">${r2}</div>` : ''}${cLines}</div>`;
  });
  $('#cards').innerHTML = h + orphanHtml;
}

/* ---- tick state: memory copy CHECKS, stored encrypted (crypto.js sealChecks) under a subkey of the login key ---- */
/* key to seal with: Face ID = this month's PRF key if it was derived at login, else the entry period's; password = the kek */
function checksKey() {
  if (!REG) return null;
  if (REG.mode === 'x') {
    if (!KEYS) return null;
    const cur = period(new Date()), p = own(KEYS, cur) ? cur : Object.keys(KEYS)[0];
    return p ? {ikm: KEYS[p], mode: 'x', p: p} : null;
  }
  return KEK ? {ikm: KEK, mode: 'pw', p: null} : null;
}
/* -> string[] ([] when nothing stored or the key it was sealed with is gone, e.g. after a monthly rotation) */
async function loadChecks() {
  let rec = null;
  try { rec = await loadBlob('checks'); } catch (e) { rec = null; }
  if (!rec || !REG || rec.mode !== REG.mode) return [];
  const ikm = REG.mode === 'x' ? (KEYS && own(KEYS, rec.p) ? KEYS[rec.p] : null) : KEK;
  return (ikm && openChecks(ikm, rec)) || [];
}
async function saveChecks() {
  const k = checksKey();
  if (!k) return;
  const box = sealChecks(k.ikm, CHECKS);
  box.mode = k.mode; box.p = k.p;
  try { await saveBlob(box, 'checks'); } catch (e) { /* ticks stay in memory only */ }
}
function toggleCheck(id) {
  const before = CHECKS.slice();
  CHECKS = toggleId(CHECKS, id);
  markTicks(before);
  renderPri(); renderTabs();
  if ($('#detail').style.display === 'block' && st.cur >= 0) renderPend(st.order[st.cur]);   // the patient page shows the same ticks
  return saveChecks();
}

/* ================= patient page ================= */
const STRIP_W = 340, STRIP_L = 92, STRIP_R = 334, STRIP_ROW = 46, STRIP_SPAN = 72 * 3600e3;
const STRIP_TRIG = {T: ['T', 'NF'], HR: ['HR'], BP: ['BP'], SpO2: ['SpO2'], RR: ['RR']};   // strip -> priority item keys
let stripSel = null;                       // index into p.ser of the tapped time; null = latest values
const fin = v => v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null;
function latestIdx(ser, col) { for (let i = ser.length - 1; i >= 0; i--) if (Array.isArray(ser[i]) && fin(ser[i][col]) != null) return i; return -1; }
function stripText(spec, row) {
  if (!row) return '–';
  const n = fin(row[spec.col]);
  if (n == null) return '–';
  if (spec.key === 'BP') { const d = fin(row[spec.col + 1]); return d == null ? String(n) : `${n}/${d}`; }
  return spec.key === 'T' ? n.toFixed(1) : String(n);
}
/* five small multiples on one 72 h time axis; sel = index of the tapped row (values on the left follow it) */
const stripSer = p => { const N = Number(D.now); return cleanSer(p.ser, N - STRIP_SPAN, N + 3600e3); };   // only rows that can be drawn
function stripsSVG(p, sel) {
  const ser = stripSer(p);
  if (!ser.length) return '<div class="rd">72 小時內無生命徵象</div>';
  const N = Number(D.now), t0 = N - STRIP_SPAN, X = t => STRIP_L + (Number(t) - t0) / STRIP_SPAN * (STRIP_R - STRIP_L);
  const total = STRIP_ROW * stripSpec.length + 16, mine = ITEMS.filter(it => it.pi === P.indexOf(p));
  let s = `<svg class="vs" viewBox="0 0 ${STRIP_W} ${total}" xmlns="http://www.w3.org/2000/svg">`;
  const d0 = new Date(t0); d0.setUTCHours(0, 0, 0, 0);
  for (let t = d0.getTime(); t <= N; t += 86400e3) {                       // day lines
    if (t < t0) continue;
    const x = X(t), d = new Date(t);
    s += `<line class="gl" x1="${x}" x2="${x}" y1="2" y2="${total - 14}"/><text class="ax" x="${x + 2}" y="${total - 3}">${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}</text>`;
  }
  stripSpec.forEach((spec, k) => {
    const yo = k * STRIP_ROW + 4, h = STRIP_ROW - 8, Y = v => yo + stripY(spec, v, h);
    s += `<rect class="band" x="${STRIP_L}" y="${Y(spec.bandHi)}" width="${STRIP_R - STRIP_L}" height="${Math.max(0, Y(spec.bandLo) - Y(spec.bandHi))}"/>`;
    const pts = ser.filter(r => Array.isArray(r) && fin(r[spec.col]) != null);
    if (spec.key === 'BP') pts.forEach(r => { const d = fin(r[spec.col + 1]); s += `<line class="bp" x1="${X(r[0])}" x2="${X(r[0])}" y1="${Y(r[spec.col])}" y2="${Y(d == null ? r[spec.col] : d)}"/>`; });
    else if (pts.length > 1) s += `<polyline class="ln" points="${pts.map(r => `${X(r[0])},${Y(r[spec.col])}`).join(' ')}"/>`;
    const li = latestIdx(ser, spec.col), trig = mine.find(it => STRIP_TRIG[spec.key].includes(it.key));
    /* v81: a red dot on EVERY reading over the 優先 threshold in the 72 h, plus the usual dot on the latest one */
    pts.forEach(r => { const i = ser.indexOf(r); if (i !== li && spec.bad(r)) s += `<circle class="dot gv" cx="${X(r[0])}" cy="${Y(r[spec.col])}" r="2.6"/>`; });
    if (li >= 0) s += `<circle class="dot${spec.bad(ser[li]) ? ' gv' : ''}" cx="${X(ser[li][0])}" cy="${Y(ser[li][spec.col])}" r="3"/>`;
    const row = sel != null && ser[sel] ? ser[sel] : (li >= 0 ? ser[li] : null);
    s += `<text class="sl" x="0" y="${yo + 11}">${spec.label}</text><text class="sv${sel == null && trig ? ' gv' : ''}" x="0" y="${yo + 34}">${stripText(spec, row)}</text>`;
  });
  if (sel != null && ser[sel]) s += `<line class="cur" x1="${X(ser[sel][0])}" x2="${X(ser[sel][0])}" y1="2" y2="${total - 14}"/>`;
  return s + '</svg>';
}
function renderStrips(p) {
  const box = $('#vsbox'); if (!box) return;
  box.innerHTML = stripsSVG(p, stripSel);
  const ser = stripSer(p);
  $('#read').textContent = !ser.length ? '' : stripSel != null && ser[stripSel] ? `${fmtT(ser[stripSel][0])} 的數值` : '最新值（點圖表看該時間點）';
}
/* tap = show that time's values (no dragging); tapping the label column goes back to the latest values */
function bindStrips(p) {
  const box = $('#vsbox'); if (!box) return;
  box.onclick = e => {
    const svg = box.querySelector('svg'), ser = stripSer(p);
    if (!svg || !ser.length) return;
    const r = svg.getBoundingClientRect(), vx = (e.clientX - r.left) / r.width * STRIP_W;
    if (vx < STRIP_L - 4) stripSel = null;
    else {
      const t = Number(D.now) - STRIP_SPAN + (vx - STRIP_L) / (STRIP_R - STRIP_L) * STRIP_SPAN;
      stripSel = 0; ser.forEach((q, i) => { if (Math.abs(q[0] - t) < Math.abs(ser[stripSel][0] - t)) stripSel = i; });
    }
    renderStrips(p);
  };
}

/* lab grid cell: normal = grey, mildly abnormal = bold + arrow, a priority item = the group's soft colour */
function labCell(l, it, isTm) {
  const cls = it ? 'p' + ({3: 'b', 4: 'v', 5: 'a', 6: 'e', 7: 'o'}[it.g] || 'o') : l.abn ? 'mild' : '';
  const arr = isTm ? (l.abn ? '↑' : '') : labArrow(l.l, l.v);
  return `<div class="lc ${cls}${st.labSel && st.labSel.has(l.l) ? ' sel' : ''}" data-lab="${esc(l.l)}"><div class="l">${esc(l.l)}${l.d ? ' <small>' + esc(l.d) + '</small>' : ''}</div><div class="v">${esc(labText(l))}${arr}</div></div>`;
}
/* WBC arrives per uL ("2900"); the screens show it as 2.9k like the priority chip */
function labText(l) { const n = l.l === 'WBC' ? fin(l.v) : null; return n == null ? String(l.v) : (n / 1000).toFixed(1) + 'k'; }
/* ---- whole-admission lab + TM history: p.labh = {label: [t0_min, [[dt_min, value, flag?], ...]]}; minutes are UTC-naive ---- */
const LAB_BAND = {WBC: [4000, 11000], Hb: [12, 17], PLT: [150, 450], Cre: [0.5, 1.3], BUN: [7, 20], ALT: [0, 40], 'T-bil': [0.2, 1.2], INR: [0.8, 1.2],
                  Na: [135, 145], K: [3.5, 5.1], Ca: [8.5, 10.5], pH: [7.35, 7.45], pCO2: [35, 45], HCO3: [22, 26], BE: [-2, 2]};
function tmBand(ref) {
  const nums = String(ref || '').match(/\d+(?:\.\d+)?/g);
  if (!nums || !nums.length) return null;
  const hi = /\d\s*[-~～]\s*\d/.test(String(ref)) ? +nums[nums.length - 1] : +nums[0];
  return Number.isFinite(hi) && hi > 0 ? [0, hi] : null;
}
function labSeries(p, label) {
  const e = p && p.labh && typeof p.labh === 'object' ? p.labh[label] : null;
  if (!Array.isArray(e) || !Array.isArray(e[1])) return [];
  let t = fin(e[0]); if (t == null) return [];
  const out = [];
  e[1].forEach(r => { if (!Array.isArray(r)) return; const dt = fin(r[0]), v = fin(r[1]); if (dt == null || v == null) return; t += dt; out.push({t: t * 60000, v, f: fin(r[2]) || 0}); });
  return out;
}
const labY = (label, v) => label === 'PLT' && v >= 2000 ? v / 1000 : v;        // PLT may arrive per uL or per 10^3/uL
function labVal(label, v) {
  if (label === 'WBC') return (v / 1000).toFixed(1) + 'k';
  if (label === 'PLT') return Math.round(labY(label, v)) + 'k';
  return String(Math.abs(v) >= 100 ? Math.round(v) : +v.toFixed(2));
}
const labFlag = f => f <= -2 ? '↓↓' : f < 0 ? '↓' : f >= 2 ? '↑↑' : f > 0 ? '↑' : '';
/* one line chart on a shared time axis [t0, t1]: normal band, day grid with MM/DD (or YY/MM/DD), abnormal points in red */
function labChartSVG(label, ser, t0, t1, big, bandOv) {
  const W = 340, H = big ? 150 : 84, L = 40, R = 334, T = 10, B = 16;
  if (!ser.length) return '';
  const ys = ser.map(q => labY(label, q.v)), band = LAB_BAND[label] || bandOv;
  let lo = Math.min(...ys), hi = Math.max(...ys);
  if (lo === hi) { lo -= 1; hi += 1; }
  const pd = (hi - lo) * .12; lo -= pd; hi += pd;
  const span = Math.max(t1 - t0, 3600e3), X = t => L + (t - t0) / span * (R - L), Y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  let s = `<svg class="vs" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${esc(label)}">`;
  if (band) { const a = Math.max(band[0], lo), b = Math.min(band[1], hi); if (b > a) s += `<rect class="band" x="${L}" y="${Y(b)}" width="${R - L}" height="${Math.max(0, Y(a) - Y(b))}"/>`; }
  const days = span / 86400e3, step = Math.max(1, Math.ceil(days / 5)), withYr = days > 90, d0 = new Date(t0); d0.setUTCHours(0, 0, 0, 0);
  for (let t = d0.getTime(); t <= t1; t += step * 86400e3) {
    if (t < t0) continue;
    const x = X(t), d = new Date(t), lbl = (withYr ? String(d.getUTCFullYear()).slice(-2) + '/' : '') + `${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}`;
    s += `<line class="gl" x1="${x}" x2="${x}" y1="${T - 4}" y2="${H - B}"/><text class="ax" x="${x + 2}" y="${H - 3}">${lbl}</text>`;
  }
  s += `<text class="ax" x="0" y="${T + 8}">${esc(labVal(label, hi))}</text><text class="ax" x="0" y="${H - B}">${esc(labVal(label, lo))}</text>`;
  if (ser.length > 1) s += `<polyline class="ln" points="${ser.map((q, i) => `${X(q.t)},${Y(ys[i])}`).join(' ')}"/>`;
  ser.forEach((q, i) => { s += `<circle class="dot${q.f ? ' gv' : ''}" cx="${X(q.t)}" cy="${Y(ys[i])}" r="${big ? 3.2 : 2.6}"/>`; });
  return s + '</svg>';
}
/* popup: one lab/TM = chart + dated list (newest first); several = their charts side by side on one time axis */
function openLab(labels) {
  const p = P && st.order[st.cur] != null ? P[st.order[st.cur]] : null; if (!p) return;
  const sers = labels.map(l => [l, labSeries(p, l)]).filter(x => x[1].length);
  if (!sers.length) { toast('沒有歷史資料'); return; }
  const tmMap = new Map((Array.isArray(p.tms) ? p.tms : []).filter(x => x && x.l).map(x => [x.l, x]));
  const t1 = Math.max(Number(D.now), ...sers.map(x => x[1][x[1].length - 1].t)), t0 = Math.min(...sers.map(x => x[1][0].t));
  const withYr = (t1 - t0) > 90 * 86400e3, anyTm = sers.some(x => tmMap.has(x[0]));
  const scope = anyTm || withYr ? '歷次紀錄' : '本次住院';
  const tm0 = sers.length === 1 ? tmMap.get(sers[0][0]) : null;
  const refSub = tm0 && tm0.r ? ` <small class="sub">（參考 ${esc(tm0.r)}${tm0.u ? ' ' + esc(tm0.u) : ''}）</small>` : '';
  let h = `<div class="lh"><b>${sers.length === 1 ? esc(sers[0][0]) + ' · ' + scope : '折線圖 · ' + scope}${refSub}</b><button type="button" data-labx>關閉</button></div>`;
  if (sers.length === 1) {
    const [l, ser] = sers[0];
    h += labChartSVG(l, ser, t0, t1, true, tm0 ? tmBand(tm0.r) : null) + '<div class="lrs">' + ser.slice().reverse().map(q => `<div class="lr"><span>${esc(fmtTD(q.t, withYr))}</span><span class="${q.f ? 'gv' : ''}">${esc(labVal(l, q.v))}</span><span class="${q.f ? 'gv' : ''}">${labFlag(q.f)}</span></div>`).join('') + '</div>';
  } else {
    sers.forEach(([l, ser]) => { const q = ser[ser.length - 1], tm = tmMap.get(l); h += `<div class="lm"><div class="lt"><b>${esc(l)}</b><span class="${q.f ? 'gv' : ''}">${esc(labVal(l, q.v))}${labFlag(q.f)}</span></div>${labChartSVG(l, ser, t0, t1, false, tm ? tmBand(tm.r) : null)}</div>`; });
  }
  $('#labb').innerHTML = h; $('#labb').scrollTop = 0; $('#lab').classList.add('on');
}
const closeLab = () => { $('#lab').classList.remove('on'); if ($('#labb')) $('#labb').innerHTML = ''; };
/* strict CSP-safe data URI for the latest CXR thumbnail / zoom viewer (no external URLs, no blob:) */
function cxrSrc(cxr) {
  if (!cxr || typeof cxr !== 'object') return '';
  const m = cxr.m === 'image/webp' || cxr.m === 'image/jpeg' || cxr.m === 'image/png' ? cxr.m : '';
  const b = typeof cxr.b === 'string' && /^[A-Za-z0-9+/=\s]+$/.test(cxr.b) ? cxr.b.replace(/\s+/g, '') : '';
  return m && b ? `data:${m};base64,${b}` : '';
}
function openCxr(p) {
  const src = p && cxrSrc(p.cxr);
  if (!src) return;
  const dt = p.cxr.dt ? shortStamp(p.cxr.dt) : '';
  $('#cxrvt').textContent = `${p.bed || ''} ${p.name || ''} · ${p.cxr.i || 'CXR'}${dt ? ' (' + dt + ')' : ''}（點圖縮放）`;
  $('#cxrvb').innerHTML = `<img src="${src}" alt="CXR">`;
  $('#cxrv').classList.add('on');
}
function closeCxr() {
  const v = $('#cxrv');
  if (v) v.classList.remove('on');
  if ($('#cxrvb')) $('#cxrvb').innerHTML = '';
  if ($('#cxrvt')) $('#cxrvt').textContent = '';
}
/* the lab card of the patient page (re-rendered alone when the chart selection changes) */
function labCardHtml(p, i) {
  const labs = Array.isArray(p.labs) ? p.labs : [], its = ITEMS.filter(it => it.pi === i), notes = Array.isArray(p.notes) ? p.notes : [];
  const tms = (Array.isArray(p.tms) ? p.tms : []).filter(x => x && typeof x === 'object' && x.l && x.v);
  const tileMatch = l => its.find(it => it.key === l.l || (l.l === 'ANC' && it.key === 'NF') || (l.l === 'Cre' && it.key === 'AKI'));
  const grid = (names, cols) => { const L = labs.filter(l => l && names.includes(l.l) && l.v); return L.length ? `<div class="lg c${cols}">${L.map(l => labCell(l, tileMatch(l), false)).join('')}</div>` : ''; };
  const hemo = grid(['WBC', 'ANC', 'Hb', 'PLT'], 4), chem = grid(['Cre', 'BUN', 'ALT', 'T-bil', 'INR', 'Na', 'K', 'Ca', 'LDH'], 3);
  const inf = grid(['hsCRP', 'PCT', 'Lactate'], 3), gas = grid(['pH', 'pCO2', 'pO2', 'HCO3', 'BE'], 3);
  const tmGrid = tms.length ? `<div class="lg c3">${tms.map(l => labCell(l, null, true)).join('')}</div>` : '';
  if (!(hemo || chem || inf || gas || tmGrid || notes.length)) return '';
  const n = st.labSel.size;
  const foot = `<div class="lcf">${st.labMode && n ? `<button type="button" class="go2" data-labgo>產出折線圖 (${n})</button>` : ''}<button type="button" class="${st.labMode ? 'on' : ''}" data-labmode aria-pressed="${st.labMode ? 'true' : 'false'}"><span class="cb2"></span>勾選產出折線圖</button></div>`;
  return `<h3>檢驗 · 最新值（長按看折線圖）</h3>${hemo ? '<div class="sub2">Hemogram</div>' + hemo : ''}${chem ? '<div class="sub2">Chemistry</div>' + chem : ''}${inf ? '<div class="sub2">Inflammation</div>' + inf : ''}${gas ? `<div class="sub2">Blood gas${p.gv === 'V' ? ' (V)' : p.gv === 'A' ? ' (A)' : ''}</div>` + gas : ''}${tmGrid ? '<div class="sub2">Tumor marker</div>' + tmGrid : ''}${notes.length ? `<div class="rd">${notes.map(esc).join(' · ')}</div>` : ''}${foot}`;
}
function renderLabCard() { const b = $('#labcard'), i = st.order[st.cur]; if (b && i != null) b.innerHTML = labCardHtml(P[i], i); }
function toggleLabSel(label) { if (st.labSel.has(label)) st.labSel.delete(label); else st.labSel.add(label); renderLabCard(); }
function fold(title, small, inner, open) {
  return inner ? `<details class="tg"${open ? ' open' : ''}><summary>${title}<small>${small == null ? '' : esc(small)}</small></summary><div class="in">${inner}</div></details>` : '';
}
/* 「待處理」 block of the patient page: this patient's priority items, ticked in sync with the priority tab */
function refreshPend() { if ($('#detail').style.display === 'block' && st.order[st.cur] != null) renderPend(st.order[st.cur]); }
function renderPend(i) {
  const el = $('#pend'); if (!el) return;
  const its = ITEMS.filter(it => it.pi === i);
  el.style.display = '';
  NOTE_I = i;
  $('#np').append($('#npd'), $('#npbar'));   // checklist / recording elements
  const tds = TODO_ITEMS.filter(it => it.pi === i);
  el.innerHTML = '<h3>待處理</h3>' + its.map(it => `<div class="ck pk${CHECKS.includes(it.id) ? ' done' : ''}" role="checkbox" aria-checked="${CHECKS.includes(it.id)}" tabindex="0" data-id="${esc(it.id)}"><span class="cbx"></span>${chipHtml(it)}</div>`).join('')
    + tds.map(it => `<div class="ck pk${CHECKS.includes(it.id) ? ' done' : ''}" role="checkbox" aria-checked="${CHECKS.includes(it.id)}" tabindex="0" data-id="${esc(it.id)}"><span class="cbx"></span><span class="tdt"><span class="chip g7">待辦</span> ${esc(it.txt)}</span></div>`).join('') + '<div id="npslot"></div>';
  $('#npslot').append($('#npd'), $('#npbar'));
  drawNote();
}

function renderDetail(i, from) {
  closeNote();   // leave the previous patient's checklist (commit + stop recording)
  const p = P[i];
  if (from) {
    st.from = from;
    if (from === 'pri') {
      const ord = patientsInOrder(MNEW.filter(x => !CHECKS.includes(x.id)).concat(MITEMS));
      if (!ord.includes(i)) ord.unshift(i);
      st.order = ord;
    } else st.order = st.idx.slice();
  }
  st.cur = st.order.indexOf(i); hist('#p' + i); stripSel = null; st.labMode = false; st.labSel = new Set(); closeLab(); closeCxr();
  $('#back').textContent = st.from === 'pri' ? '‹ 優先' : '‹ 全部';
  $('#dt').textContent = `${st.cur + 1} / ${st.order.length}`;
  const wt = p.wt && p.wt.kg != null ? `${esc(p.wt.kg)} kg${p.wt.delta != null ? ` <small>${Number(p.wt.delta) > 0 ? '+' : ''}${esc(p.wt.delta)}</small>` : ''}` : '';
  /* IO: day's input / output in ml, the difference in brackets (1000 ml or more = red, as on the HIS handoff page) */
  const io = p.io && p.io.in != null ? `${esc(p.io.in)} / ${esc(p.io.out)} ml <small${Math.abs(Number(p.io.diff)) > 1000 ? ' class="gv"' : ''}>(${Number(p.io.diff) > 0 ? '+' : ''}${esc(p.io.diff)})</small>` : '';
  /* UO: urine output of the day in ml (sql_0035 urine rows only; not the same as the total output above) */
  /* the window is calendar-day so far (00:00 to the data time): shown, so a small number just after midnight is not read as oliguria */
  const uoTo = (/(\d{1,2}):(\d{2})/.exec(String((D && D.stamp) || '')) || [])[0];
  const uo = p.uo != null ? `${esc(p.uo)} ml <small>（00:00–${esc(uoTo || '資料時間')}）</small>` : '';
  /* rt = when this record was fetched; a record carried over from the last full run is older than the data stamp */
  const rti = rtInfo(p.rt, D && D.stamp), rtTxt = rti ? `${esc(rti.txt)}${rti.old ? ' <small class="gv">（上次完整更新）</small>' : ''}` : '';
  /* v81: Bundle care tubes (days since insertion; CVC / DLC / Foley red from day 7), dialysis, 3-day UO, weight vs admission */
  const tubes = (Array.isArray(p.tubes) ? p.tubes : []).filter(t => t && typeof t === 'object').map(t => `<span class="tube${t.over || t.dc === '未決定' ? ' gv' : ''}">${esc(t.n)}${t.d != null && t.d !== '' ? ' D' + esc(t.d) : ''}${t.dc ? ' · ' + esc(t.dc) : ''}</span>`).join('');
  const hd = p.hd && typeof p.hd === 'object' ? [esc(p.hd.mode || 'HD'), p.hd.last ? '上次 ' + esc(String(p.hd.last).slice(5).replace('-', '/')) : '', p.hd.dw ? '乾體重 ' + esc(p.hd.dw) + ' kg' : '', esc(p.hd.acc || '') + (p.hd.site ? ` <small>${esc(p.hd.site)}</small>` : '')].filter(Boolean).join(' · ') : '';
  const uo3 = Array.isArray(p.uo3) && p.uo3.some(v => v != null) ? p.uo3.map(v => v == null ? '–' : `<span${Number(v) < 500 ? ' class="gv"' : ''}>${esc(v)}</span>`).join(' / ') + ' ml <small>（前 3 天）</small>' : '';
  const wa = p.wadm && typeof p.wadm === 'object' && p.wadm.kg != null ? `${esc(p.wadm.kg)} kg <small>${esc(String(p.wadm.dt || '').slice(5).replace('-', '/'))}</small>` : '';
  const props = [[U.chart, esc(p.chart)], ['科別', [esc(p.dept), esc(p.zone)].filter(Boolean).join(' · ')], ['主治', esc(p.vs)], ['入院', esc(p.adm)], ['體重', wt], ['入院體重', wa], ['IO 入/出', io], ['UO 尿量（今日累計）', uo], ['UO 前 3 天', uo3], ['管路', tubes], ['洗腎', hd], ['標記', tags(p)], ['資料時間', rtTxt]].filter(r => r[1]);
  /* consultation info block near the top when this record has unreplied MO/HEMA consultations */
  const cs = consForPatient(p, consList());
  const consHtml = cs.length ? `<div class="blk consblk"><h3>會診資訊（未回覆 ${cs.length}）</h3>` + cs.map(c => {
    const meta = [
      c.sec ? `被會診：${c.sec}` : '',
      `串接 VS：${c.vs || '未指定（科會診）'}${c.dr ? ' (' + c.dr + ')' : ''}`,
      c.from ? `原科：${c.from}` : '',
      c.req ? `申請：${c.req}` : '',
      c.tel ? `電話：${c.tel}` : '',
      c.kind ? `類別：${c.kind}` : '',
      c.due ? `期限：${c.due}` : (c.bgn ? `開立：${c.bgn}` : ''),
      c.st ? `狀態：${c.st}` : ''
    ].filter(Boolean).map(esc).join(' · ');
    return `<div class="cbox"><div class="csmeta">${meta}</div>${c.reason ? `<div class="memo csrsn">${esc(c.reason)}</div>` : '<div class="rd">（無會診摘要內容）</div>'}</div>`;
  }).join('') + '</div>' : '';
  /* memo block at the top (read first, before vital signs): the PC's text (p.spx, from a local .xlsx / .csv,
     read-only) above the hand-written box; open when either has content */
  const spHand = (NOTES[p.chart] || {}).sp || '';
  /* v81: the PC's lines and the identity tags are appended once into this box (mergeAllSp), never overwriting what was typed */
  const spFold = fold(U.sp + '事項', spHand ? '有內容' : '',
    `<textarea id="spx" class="spx" rows="${Math.min(12, Math.max(4, spHand.split('\n').length + 1))}" placeholder="自行輸入（只存在這支手機，加密保存）">${esc(spHand)}</textarea>`
    + ((p.spx || (Array.isArray(p.idt) && p.idt.length)) ? `<div class="sub2">電腦帶入的${U.sp}與身分標籤已自動接在上面（只加一次，刪掉不會再出現）</div>` : ''),
    !!spHand);
  let h = `<div class="dh"><h2 class="ttl"><span class="b">${esc(p.bed)}</span>${esc(p.name)}</h2></div>
  <dl class="props">${props.map(r => `<dt>${r[0]}</dt><dd>${r[1]}</dd>`).join('')}</dl>
  ${consHtml}
  ${spFold}
  <div class="swh">左滑加入待處理，右滑標為已完成（可復原）・長按後上拖下一位、下拖上一位</div>
  <div class="blk" id="pend"></div>
  <div class="blk"><h3>生命徵象 · 72 小時</h3><div id="vsbox"></div><div class="rd" id="read"></div></div>`;
  { const lc = labCardHtml(p, i); if (lc) h += `<div class="blk" id="labcard">${lc}</div>`; }
  { const csrc = cxrSrc(p.cxr); if (csrc) {
      const cdt = p.cxr.dt ? shortStamp(p.cxr.dt) : '';
      h += `<div class="blk"><h3>最新 CXR（點圖放大）</h3><button type="button" class="cxrc" data-cxro="1"><img class="cxri" src="${csrc}" alt="最新 CXR"></button><div class="cxrm"><span>${esc(p.cxr.i || 'CXR')}</span><span>${esc(cdt)}</span></div></div>`;
    }
  }
  const objs = a => Array.isArray(a) ? a.filter(x => x && typeof x === 'object') : [];     // a null entry must not break the page
  const micro = p.micro && typeof p.micro === 'object' ? Object.entries(p.micro) : [];
  const nMicro = micro.reduce((n, e) => n + objs(e[1]).length, 0);
  /* culture results in one box per kind (細菌 / 病毒 / ...): left = status, right = the full HIS item name */
  /* one culture per row: left = status, right = item. Pending = 執行中; reported = ✅ 完成 (a positive one is highlighted) and a tap opens the result text */
  /* v66: organisms (o) with colony count under the item, AST (s) as a compact table per organism in the opened part;
     a no-growth (neg) report is 陰性 and mixed flora (mix) is 混合菌叢 - neither is ever shown as positive */
  const culRow = r => {
    const cs = culState(r), orgs = microOrgs(r), t = String(r.t == null ? '' : r.t);
    const og = orgs.filter(o => !/^#/.test(o.name)).map(o => `<span class="org">${esc(o.n)}. ${esc(o.name)}${o.q ? ` <small>${esc(o.q)}</small>` : ''}</span>`).join('');
    const it = `<span class="it">${esc(r.i)}${Number(r.n) > 1 ? ' ×' + Number(r.n) : ''}${og}</span>`;
    if (cs === 'run') return `<div class="mr"><span class="st">執行中</span>${it}</div>`;
    const stt = cs === 'pos' ? '<span class="chip g3">✅ 陽性</span>' : cs === 'neg' ? '<span class="cneg">陰性</span>' : cs === 'mix' ? '<span class="cneg">混合菌叢</span>' : '✅ 完成';
    const ast = orgs.filter(o => o.ast.length).map(astHtml).join('');
    const body = ast + (t && t !== '執行中' ? `<div class="mx">${esc(t)}</div>` : '');
    return body ? `<details class="mr"><summary><span class="st">${stt}</span>${it}</summary>${body}</details>` : `<div class="mr"><span class="st">${stt}</span>${it}</div>`;
  };
  const cbox = (title, n, inner) => inner ? `<div class="cbox"><div class="cbt">${esc(title)}<small>${n}</small></div>${inner}</div>` : '';
  const cx = micro.filter(([, rows]) => objs(rows).length).map(([k, rows]) => cbox(k, objs(rows).length, `<div class="cm">${objs(rows).map(culRow).join('')}</div>`)).join('') + (p.fw ? `<div class="row">${mk('Fever work-up?', true)}</div>` : '');
  const today = Array.isArray(p.today) ? p.today : [];
  /* drugs: the flagged ones (meds) and the other active drugs (others) in one list, boxed by pharmacy category */
  const drugs = objs(p.meds).concat(objs(p.others)), PHARM = ['抗生素', '止痛藥', '抗凝血·抗血小板', '抗癌藥', '類固醇', '升壓劑', '利尿劑', '降壓劑', '腸胃藥', '其他', '自備藥'];
  /* one grid row per drug: 藥名 (left) | 劑量 | 途徑 | 頻次 | 天數 (right) so every row lines up. dose/route are already split off
     by the server; the name still carries them at its end, so strip those trailing tokens case-insensitively for display */
  const drugName = m => { const toks = String(m.n || '').split(' '); const tail = [m.route, m.dose].filter(Boolean);
    while (tail.length && toks.length && toks[toks.length - 1].toLowerCase() === String(tail[0]).toLowerCase()) { toks.pop(); tail.shift(); }
    return toks.join(' ').trim() || String(m.n || ''); };
  const drugLi = m => `<div class="dr"><span class="dn">${esc(drugName(m))}</span><span class="dq">${esc(m.dose || '')}</span><span class="dt">${esc(m.route || '')}</span><span class="dfq">${m.freq ? esc(m.freq) : ''}</span><span class="dd">${m.d ? 'D' + esc(m.d) : ''}</span></div>`;
  const drugHd = '<div class="dr dh2"><span class="dn">藥名</span><span class="dq">劑量</span><span class="dt">途徑</span><span class="dfq">頻次</span><span class="dd">天數</span></div>';
  const drugBoxes = PHARM.map(c => { const L = drugs.filter(m => (PHARM.includes(m.cat) ? m.cat : '其他') === c);   // unknown category -> 其他, never dropped
    return L.length ? cbox(c, L.length, `<div class="dgrid">${drugHd}${L.map(drugLi).join('')}</div>`) : ''; }).join('');
  /* 報告 (relay_config "reports"): p.rep = {img, path, endo} (tumor markers now live in the top lab card) */
  const rep = p.rep && typeof p.rep === 'object' ? p.rep : null, rd = d => esc(String(d || '').replace(/^20(\d\d)\//, '$1/'));
  const repRow = (r, body) => {
    const it = `<span class="it">${esc(r.i)}${r.f ? '' : ' <small>未完成</small>'}</span>`;
    return body ? `<details class="mr"><summary><span class="st">${rd(r.d)}</span>${it}</summary><div class="mx">${body}</div></details>`
                : `<div class="mr"><span class="st">${rd(r.d)}</span>${it}${r.f ? '<small class="nl">內文未載入</small>' : ''}</div>`;
  };
  let repHtml = '', repN = 0;
  if (rep) {
    const img = objs(rep.img);
    const path = objs(rep.path).map(r => Object.assign({k: 'path'}, r)).concat(objs(rep.endo).map(r => Object.assign({k: 'endo'}, r)))
      .sort((a, b) => String(b.d || '').localeCompare(String(a.d || '')));        // pathology + GI endoscopy, newest first
    const imgRows = img.map(r => repRow(r, r.imp || r.t ? (r.imp ? `<b>Impression</b>\n${esc(r.imp)}\n\n` : '') + esc(r.t || '') : '')).join('');
    const pathRows = path.map(r => repRow(r, r.t ? (r.s ? `<b>${esc(r.s)}</b>\n` : '') + (r.no ? `<small>${esc(r.no)}</small>\n` : '') + esc(r.t) : '')).join('');
    repN = img.length + path.length;
    repHtml = cbox('重點影像（CT / MRI / 核醫 / PET）', img.length, imgRows ? `<div class="cm">${imgRows}</div>` : '')
            + cbox('病理 / 內視鏡報告', path.length, pathRows ? `<div class="cm">${pathRows}</div>` : '');
  }
  h += fold('培養（7 天）', nMicro ? nMicro + ' 筆' : '', cx, false)
     + fold('報告（重點影像 / 病理）', repN ? repN + ' 筆' : '', repHtml, false)
     + fold('今日檢驗 / 影像', today.length, today.map(t => `<div class="row">${esc(t)}</div>`).join(''), false)
     + fold('目前處方', drugs.length, drugBoxes, true)
     + fold('交班與交代事項', '', p.memo ? `<div class="memo">${esc(p.memo)}</div>` : '', true)
     + fold('護理紀錄', p.nurs ? p.nurs.w : '', p.nurs ? `<div class="memo">${esc(p.nurs.t)}</div>` : '', false);
  $('#np').append($('#npd'), $('#npbar'));   // keep the checklist / recording alive while #db is rewritten
  $('#db').innerHTML = h;
  renderPend(i); renderStrips(p); bindStrips(p); bindSwipe(p.chart);
  /* memo: free text per entry, kept in NOTES[chart].sp (sealed with the notes, local only) */
  $('#spx').oninput = e => {
    const v = e.target.value, n = Object.assign({}, NOTES[p.chart] || {});
    if (v.trim()) n.sp = v; else delete n.sp;
    if (Object.keys(n).length) NOTES[p.chart] = n; else delete NOTES[p.chart];
    noteSaveSoon();
    const s = $('#spx').closest('details').querySelector('summary small'); if (s) s.textContent = v.trim() ? '有內容' : '';
  };
  $('#prev').disabled = st.cur <= 0; $('#next').disabled = st.cur >= st.order.length - 1;
  $('#prev').onclick = () => go(-1); $('#next').onclick = () => go(1);
  $('#detail').style.display = 'block'; $('#detail').scrollTop = 0; document.body.style.overflow = 'hidden';
}
function go(d){const n=st.cur+d;if(n<0||n>=st.order.length)return;renderDetail(st.order[n])}
/* back to the tab the patient was opened from, at the row that was opened; a newer payload that arrived meanwhile is applied now */
function closeDetail(){closeNote();closeLab();closeCxr();$('#detail').style.display='none';document.body.style.overflow='';hist('');
 const from=st.from;let pi=st.order[st.cur];
 if(PENDING){const chart=(P[pi]||{}).chart,d=PENDING;PENDING=null;applyData(d);pi=P.findIndex(x=>x.chart===chart)}   // new data: find the patient again by chart number
 showTab(from);
 const el=from==='pri'?document.querySelector(`.ck .go[data-go="${Number(pi)}"]`):document.querySelector(`.pr[data-i="${Number(pi)}"]`);
 if(el)el.scrollIntoView({block:'center'})}

/* ---- menu / confirm box / toast ---- */
function toast(text){const t=$('#toast');t.textContent=text;t.classList.add('on');clearTimeout(toast.t);toast.t=setTimeout(()=>t.classList.remove('on'),3000)}
/* info = a notice with only an OK button */
function ask(text,info){return new Promise(res=>{$('#dtx').textContent=text;$('#dno').style.display=info?'none':'';const d=$('#dlg');d.classList.add('on');
 const fin=v=>{d.classList.remove('on');$('#dok').onclick=null;$('#dno').onclick=null;res(v)};
 $('#dok').onclick=()=>fin(true);$('#dno').onclick=()=>fin(false)})}
function helpText(){return '今日待辦事項\n・Bundle care：CVC / DLC / Foley 放置 ≥ 7 天\n・IV 抗生素但尚未會診感染科\n・病患頁左滑加入的手寫待辦\n\n今日未讀檢查檢驗報告\n・今日新簽發的檢驗、培養、腫瘤指標、影像、病理、CXR\n\n'+priorityHelp().map(g=>g.name+'\n'+g.lines.map(l=>'・'+l).join('\n')).join('\n\n')+'\n\n每位'+U.pt+'在每組一行，打勾後移到「已處理」；每天 00:00 清空勾選。'}
function openMenu(){$('#ver').textContent=U.duty+' '+APP_V;$('#menu').classList.add('on')}
function closeMenu(){$('#menu').classList.remove('on')}

document.addEventListener('click',e=>{
 if(!P)return;
 const t=e.target;
 const tb=t.closest('[data-tab]');if(tb){showTab(tb.dataset.tab);window.scrollTo(0,0);return}
 const pk=t.closest('[data-pick]');if(pk){pickMode(pk.dataset.pick);return}
 if(t.closest('#mdb')){showModes();return}
 const z=t.closest('[data-z]');if(z){st.zs=z.dataset.z==='o'?'o':'i';saveZs(st.zs);st.q='';$('#q').value='';refreshMode();renderTabs();renderPri();renderAll();return}
 if(t.closest('[data-ltog]')){st.ltOpen=!(st.ltOpen==null?!liteTicks().length:st.ltOpen);renderMbar();return}
 const lk=t.closest('[data-lk]');if(lk){if(st.ltOpen==null)st.ltOpen=true;const k=lk.dataset.lk,cur=liteTicks();setLite(cur.includes(k)?cur.filter(x=>x!==k):cur.concat([k]));return}
 const la=t.closest('[data-lall]');if(la){if(st.ltOpen==null)st.ltOpen=true;setLite(la.dataset.lall==='1'?attendingList(P,consList()).map(a=>a.key):[]);return}
 if(t.closest('[data-cxrx]')||t.id==='cxrv'||t.id==='cxrvb'){closeCxr();return}
 const cxi=t.closest('#cxrvb img');if(cxi){cxi.classList.toggle('zm');return}
 if(t.closest('[data-cxro]')){if(st.order[st.cur]!=null)openCxr(P[st.order[st.cur]]);return}
 if(t.closest('[data-labx]')||t.id==='lab'){closeLab();return}
 const lmd=t.closest('[data-labmode]');if(lmd){st.labMode=!st.labMode;if(!st.labMode)st.labSel=new Set();renderLabCard();return}
 const lgo=t.closest('[data-labgo]');if(lgo){openLab([...st.labSel]);return}
 const lct=t.closest('.lc[data-lab]');if(lct&&st.labMode){toggleLabSel(lct.dataset.lab);return}
 if(t.closest('[data-tdx]')){openTodayDone();return}
 if(t.closest('[data-tdxcopy]')){copyTodayDone();return}
 if(t.closest('[data-tdxclose]')||t.id==='tdx'){$('#tdx').classList.remove('on');return}
 const nall=t.closest('[data-newall]');if(nall){e.stopPropagation();markAllNewRead();return}
 const gt=t.closest('[data-gtog]');if(gt){const raw=gt.dataset.gtog,k=/^\d+$/.test(raw)?+raw:raw;if(PRI_COLL.has(k))PRI_COLL.delete(k);else PRI_COLL.add(k);renderPri();return}
 const tcl=t.closest('[data-tclr]');if(tcl){NOTES._tclr=Date.now();saveNotes();renderPri();return}
 const gb=t.closest('[data-go]');if(gb){renderDetail(+gb.dataset.go,'pri');return}
 const ck=t.closest('.ck');if(ck){if(ck.dataset.nid!==undefined)toggleNoteByChart(ck.dataset.nchart,ck.dataset.nid);else if(ck.dataset.pi!==undefined)togglePatient(+ck.dataset.pi,ck.dataset.g!==undefined?+ck.dataset.g:null);else toggleCheck(ck.dataset.id);return}
 const pr=t.closest('.pr');if(pr){renderDetail(+pr.dataset.i,'all');return}
 if(t.closest('#mn')){openMenu();return}
 const ac=t.closest('[data-act]');
 if(ac){const a=ac.dataset.act;
  if(a==='lock'){closeMenu();lock()}else if(a==='import'){closeMenu();$('#impf').value='';$('#impf').click()}else if(a==='clear'){closeMenu();clearLocal()}else if(a==='reset'){closeMenu();resetReg()}else if(a==='help'){closeMenu();ask(helpText(),true)}else if(a==='reopen')lock();return}
 if(t.id==='menu')closeMenu()});
document.addEventListener('contextmenu',e=>{if(e.target.closest&&e.target.closest('.lc[data-lab]'))e.preventDefault()});
document.addEventListener('dblclick',e=>{const l=e.target.closest&&e.target.closest('.lc[data-lab]');if(l&&P&&!st.labMode)openLab([l.dataset.lab])});
$('#q').addEventListener('input',e=>{if(!P)return;st.q=e.target.value;renderAll()});
$('#back').onclick=closeDetail;
/* tick rows and patient rows are plain elements: Enter / Space on a focused one acts like a tap */
document.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.matches&&e.target.matches('.ck,.pr,.ltr')){e.preventDefault();e.target.click()}});
window.addEventListener('keydown',e=>{if($('#cxrv').classList.contains('on')&&e.key==='Escape'){closeCxr();return}if($('#lab').classList.contains('on')&&e.key==='Escape'){closeLab();return}if($('#tdx')&&$('#tdx').classList.contains('on')&&e.key==='Escape'){$('#tdx').classList.remove('on');return}if($('#detail').style.display!=='block')return;if(e.key==='ArrowLeft')go(-1);if(e.key==='ArrowRight')go(1);if(e.key==='Escape')closeDetail()});

/* ================= v73 first-page cipher (system C: token grid) =================
 * On the first screens (boot / setup / pending / login, plus the footer button) every non-space character is drawn as a small
 * random pixel grid, so a glance or a screenshot reads as noise. The glyph tables are random per page load and live only in
 * memory (nothing is stored or sent). The real text stays in a hidden span, so textContent and the app logic are unchanged.
 * The pairing code and account prefix (#pcode, #pacct) stay readable. Open the page with ?plain=1 to see the real text. */
const CZ_ON = !/[?&]plain\b/.test(location.search);
const CZ_T = new Map();
function czSeed(k) { let s = CZ_T.get(k); if (s === undefined) { s = crypto.getRandomValues(new Uint32Array(1))[0]; CZ_T.set(k, s); } return s; }
function czRng(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; }; }
function czRects(ch) {
  const gw = /\d/.test(ch) ? 3 : /[A-Za-z]/.test(ch) ? 4 : ch.codePointAt(0) > 0x2FFF ? 5 : 3, gh = 5;
  const r = czRng(czSeed('g' + ch)), ops = [0, 0, .3, .65, 1];
  let q = '', on = 0;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { const o = ops[Math.floor(r() * ops.length)]; if (o) { on++; q += `<rect x="${x + .1}" y="${y + .1}" width=".8" height=".8" rx=".12" fill-opacity="${o}"/>`; } }
  if (on < 3) q += '<rect x=".1" y=".1" width=".8" height=".8"/>';
  return {gw, gh, q};
}
function czGlyph(ch) {
  const g = czRects(ch);
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', `0 0 ${g.gw} ${g.gh}`); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false');
  s.style.cssText = `height:.9em;width:${(g.gw / g.gh * .9).toFixed(2)}em`;
  s.innerHTML = g.q;
  return s;
}
/* an input's hint text cannot hold graphics: blank it and paint the token-grid glyphs as its background while it is empty */
function czPh(n) {
  let x = 0, body = '';
  for (const ch of n.placeholder) { if (/\s/.test(ch)) { x += 6; continue; } const g = czRects(ch); body += `<g transform="translate(${x},0) scale(3)">${g.q}</g>`; x += g.gw * 3 + 3; }
  n.dataset.czo = n.placeholder; n.placeholder = ' ';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${x}" height="15" viewBox="0 0 ${x} 15" fill="#6b6b6b">${body}</svg>`;
  n.style.backgroundImage = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  n.style.backgroundRepeat = 'no-repeat'; n.style.backgroundPosition = '14px center'; n.style.backgroundSize = 'auto 14px';
}
function czWrap(t) {
  const v = t.nodeValue;
  if (!/\S/.test(v)) return;
  const sp = document.createElement('span'); sp.className = 'cz';
  const raw = document.createElement('span'); raw.className = 'czr'; raw.textContent = v; sp.appendChild(raw);
  for (const ch of v) sp.appendChild(/\s/.test(ch) ? document.createTextNode(' ') : czGlyph(ch));
  t.replaceWith(sp);
}
function czNode(n) {
  if (n.nodeType === 3) { if (n.parentNode && !n.parentNode.closest('.cz, #pcode, #pacct')) czWrap(n); return; }
  if (n.nodeType !== 1 || n.classList.contains('cz') || n.id === 'pcode' || n.id === 'pacct' || /^(SCRIPT|STYLE|TEXTAREA)$/i.test(n.tagName)) return;
  if (n.tagName === 'INPUT' && n.placeholder && !n.dataset.czp) { czPh(n); n.dataset.czp = '1'; }
  Array.from(n.childNodes).forEach(czNode);
}
let czObs = null;
if (CZ_ON) {
  czObs = new MutationObserver(ms => ms.forEach(m => { if (m.type === 'characterData') czNode(m.target); else m.addedNodes.forEach(czNode); }));
  ['#boot', '#setup', '#pending', '#login', '#foot'].forEach(s => { const el = $(s); czNode(el); czObs.observe(el, {childList: true, characterData: true, subtree: true}); });
}

/* five quick taps on the logo show the real text until the page is reloaded (to read an error the glyphs hide) */
function czReveal() {
  if (czObs) czObs.disconnect();
  document.querySelectorAll('.cz').forEach(sp => { const r = sp.querySelector('.czr'); sp.replaceWith(document.createTextNode(r ? r.textContent : '')); });
  document.querySelectorAll('input[data-czo]').forEach(n => { n.placeholder = n.dataset.czo; n.style.backgroundImage = ''; });
}
let czTaps = [];
document.addEventListener('click', e => {
  if (!CZ_ON || !e.target.closest || !e.target.closest('.logo')) return;
  const now = Date.now(); czTaps = czTaps.filter(t => now - t < 3000); czTaps.push(now);
  if (czTaps.length >= 5) { czTaps = []; czReveal(); }
});

/* ================= screens ================= */
function show(id) {
  ['#boot', '#setup', '#pending', '#login', '#modes', '#list'].forEach(s => { $(s).style.display = s === id ? '' : 'none'; });
  $('#foot').style.display = id === '#list' || id === '#modes' ? 'none' : '';
  const gate = id === '#boot' || id === '#setup' || id === '#pending' || id === '#login';
  document.body.classList.toggle('gate', gate);   // first-page look (CSS) + animated scene (fx.js)
  if (window.BeaconFx) window.BeaconFx.set(gate);
  if (id !== '#pending') stopGrantPoll();
}
/* v66 mode picker: shown after every unlock and from the header button; the last chosen mode is highlighted */
function showModes() {
  if (!P) return;
  const last = loadMode();
  $('#mpk').innerHTML = MODES.map(([k, l, n, s]) => `<button type="button" class="${k === last ? 'on' : ''}" data-pick="${k}"><b>${l}</b><span>${esc(n)}<small>${esc(fmtU(s))}</small></span></button>`).join('');
  $('#mstamp').textContent = D && D.stamp ? `資料 ${shortStamp(clip(D.stamp))} · ${P.length} 人` : '';
  show('#modes'); window.scrollTo(0, 0);
}
function pickMode(m) {
  if (!P || !MODE_IDS.includes(m)) return;
  st.mode = m; saveMode(m); st.q = ''; $('#q').value = ''; st.ltOpen = null;
  refreshMode();
  show('#list'); renderPri(); renderAll(); showTab(st.tab === 'all' ? 'all' : 'pri'); renderSys(); window.scrollTo(0, 0);
}
/* retry = show the 「重試」 button (no data yet) */
function showBoot(text, retry) { $('#bt').textContent = text; $('#bretry').style.display = retry ? '' : 'none'; show('#boot'); }
async function retryBoot() {
  showBoot('下載資料中…');
  await syncData();
  if (BLOB) showLogin(); else showBoot('尚無資料，請連 4G 開啟以下載' + (NOTE ? '（' + NOTE + '）' : ''), true);
}
function showSetup(text) {
  show('#setup');
  $('#sb').disabled = false; $('#pb').disabled = false;
  $('#sx').style.display = 'none'; $('#sx').onclick = null;
  $('#sm').textContent = text || '';
}
const DENIED_MSG = '此帳號目前無權限開啟，請聯絡管理者';
let DENIED_SHOWN = false;
const FX_LABEL = '以 Face ID 開啟';
function fxBusy(on) { $('#fx').disabled = on; $('#fx').textContent = on ? '驗證中…' : FX_LABEL; }
function showLogin(text) {
  show('#login');
  const x = REG && REG.mode === 'x';
  $('#lx').style.display = x ? '' : 'none';
  $('#lf').style.display = x ? 'none' : '';
  fxBusy(false); $('#lb').disabled = false; DENIED_SHOWN = false;
  $('#lm').textContent = text || '';
  $('#lsub').textContent = BLOB && BLOB.stamp ? `資料 ${shortStamp(clip(BLOB.stamp))}${BLOB.count != null ? ' · ' + num(BLOB.count) + ' 人' : ''}` : '';
  renderSys();
}

/* hours since status.at ("YYYY-MM-DD HH:MM", PC local time = phone local time) or null */
function statusAgeH() {
  const m = STATUS && typeof STATUS.at === 'string' && /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(STATUS.at);
  if (!m) return null;
  return (Date.now() - new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime()) / 3600e3;
}
/* status line parts (HTML): computer status, plus "PC silent" / holiday-file warnings */
function statusParts() {
  if (!STATUS || !STATUS.at) return [];
  const age = statusAgeH();
  const s = STATUS, out = [`<span class="pc ${age != null && age >= STALE_H ? 'off' : s.ok ? '' : 'bad'}">電腦 ${esc(shortStamp(clip(s.at)))} ${s.ok ? '正常' : '異常'}${s.msg ? '：' + esc(clip(s.msg, 80)) : ''}</span>`];
  if (age != null && age >= STALE_H) out.push(`<span class="note">電腦已超過 ${Math.floor(age)} 小時未回報，可能未開機或程式已關閉</span>`);
  return out;
}
/* err:"auth" = the server read the access list and this key is not on it (definite rejection) */
const AUTH_MSG = '存取碼已被伺服器拒絕（可能已被停用），請先聯絡管理者確認；確定需重新登記請聯絡管理者';
/* err:"unavailable" = the server could not read its access list (transient): never suggest clearing local data */
const UNAVAIL_MSG = '伺服器暫時無法使用，請稍後再試（本機資料仍可登入）';
/* login screen: data stamp + computer status + notices */
function loginSys() {
  const parts = [...statusParts()];
  if (NOTE) parts.push(`<span class="note">${esc(NOTE)}</span>`);
  $('#lsys').innerHTML = parts.join('');
  if ($('#login').style.display === 'none') return;
  if (AUTH_BAD) {                                             // the server rejected this access key: no way in from this screen
    fxBusy(false); $('#fx').disabled = true; $('#lb').disabled = true; $('#lm').textContent = DENIED_MSG; DENIED_SHOWN = true;
  } else if (DENIED_SHOWN) {                                  // approved again: open the screen up without waiting for new data
    fxBusy(false); $('#lb').disabled = false; if ($('#lm').textContent === DENIED_MSG) $('#lm').textContent = ''; DENIED_SHOWN = false;
  }
}
/* list header: data stamp, computer dot, 「請更新」, then one grey line per notice */
function renderMeta() {
  if (!D) return;
  const age = statusAgeH(), sAge = stampAgeH(D.stamp, Date.now()), busy = REQ_SENDING || !!POLL, parts = [];
  const nMH = P.filter(isMH).length, nOther = P.length - nMH;
  parts.push(`<span${sAge != null && sAge > 12 ? ' class="stale"' : ''}>資料 ${esc(shortStamp(clip(D.stamp)))}（${nOther ? `MO/HEMA ${nMH}＋其他內科 ${nOther}` : P.length + '人'}）</span>`);
  if (STATUS && STATUS.at) parts.push(`<span class="pc ${age != null && age >= STALE_H ? 'off' : STATUS.ok ? '' : 'bad'}">電腦 ${esc(shortStamp(clip(STATUS.at)))}</span>`);
  parts.push(`<button id="rq" class="rq" type="button"${busy ? ' disabled' : ''}>${busy ? '等待更新…' : '請更新'}</button>`);   // every day (v66: no duty-day gating)
  $('#meta').innerHTML = parts.join('');
  const lines = [];
  const ms = D && D.mode_stamps && typeof D.mode_stamps === 'object' ? D.mode_stamps : null;
  if (ms) {
    const segs = [];
    if (st.mode === 'im' && ms.im && ms.im !== D.stamp) segs.push('總值庫 ' + shortStamp(clip(ms.im)));
    if ((st.mode === 'second' || st.mode === 'lite') && ms.mh && ms.mh !== D.stamp) segs.push('MO/HEMA ' + shortStamp(clip(ms.mh)));
    if ((st.mode === 'consult' || st.mode === 'lite') && ms.cons && ms.cons !== D.stamp) segs.push('會診 ' + shortStamp(clip(ms.cons)));
    if (segs.length) lines.push('各庫更新：' + segs.join(' · '));
  } else if (nOther && typeof D.full_stamp === 'string' && D.full_stamp && D.full_stamp !== D.stamp && (st.mode === 'im' || st.mode === 'consult')) {
    const fa = stampAgeH(D.full_stamp, Date.now());
    lines.push(`其他內科資料 ${shortStamp(clip(D.full_stamp))}${fa != null && fa >= 1 ? `（${Math.floor(fa)} 小時前）` : ''}`);
  }
  if (STATUS && STATUS.ok === false && STATUS.msg) lines.push('電腦回報：' + clip(STATUS.msg, 80));
  lines.push('排程：' + fmtU(SCHED));
  if (REQ_MSG) lines.push(REQ_MSG);
  if (AUTH_BAD) lines.push(AUTH_MSG);
  if (NOTE) lines.push(NOTE);
  $('#nline').innerHTML = lines.map(l => `<div>${esc(l)}</div>`).join('');
  const b = $('#rq'); if (b) b.onclick = requestRefresh;
}
/* at most one banner (logic.js pickBanner decides which) */
function renderBanner() {
  const r = D ? pickBanner({statusAgeH: statusAgeH(), stampAgeH: stampAgeH(D.stamp, Date.now()), badStampIgnored: BANNER_CTX.badStampIgnored,
                            newKeyUnopenable: BANNER_CTX.newKeyUnopenable, pending: BANNER_CTX.pending}) : null;
  $('#banner').innerHTML = r ? `<span>${esc(r.text)}</span>${r.action === 'reopen' ? '<button type="button" data-act="reopen">重新開啟</button>' : ''}` : '';
}
function renderSys() { loginSys(); renderMeta(); renderBanner(); }
function authFailed() { AUTH_BAD = true; renderSys(); }

/* ================= network ================= */
async function getJSON(url) {
  const r = await fetch(url, {cache: 'no-store', credentials: 'omit'});
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
/* POST to the Apps Script. Local dev mode sends nothing: the body is kept in window.__LAST_POST__ for inspection. */
async function postJSON(body) {
  if (LOCAL) { window.__LAST_POST__ = body; console.info('[local] POST not sent', body); return {ok: true, local: true}; }
  const r = await fetch(EXEC_URL, {method: 'POST', headers: {'Content-Type': 'text/plain'}, body: JSON.stringify(body),
                                   credentials: 'omit', cache: 'no-store'});
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

const decodeData = pt => { let d = null; try { d = JSON.parse(new TextDecoder().decode(pt)); } catch (e) { d = null; } pt.fill(0); return d; };
/* decrypted data is used only when it has patients and its inner stamp equals the plaintext outer stamp */
const dataOk = (d, blob) => !!d && Array.isArray(d.p) && typeof d.stamp === 'string' && d.stamp === blob.stamp;

/* Download the payload. Replace the stored one only with a valid v3 blob whose stamp is well-formed, not in the
 * future (> 1 day) and strictly newer; while logged in, only after it opened with the in-memory key and its inner
 * stamp matched. -> true when the stored blob was replaced. */
async function refreshData() {
  if (!REG || REG.state !== 'ok') return false;
  const session = SESSION;
  let j;
  try { j = await fetchData(REG.access); }
  catch (e) { NOTE = BLOB ? '離線：使用本機資料' : ''; renderSys(); return false; }
  if (j && j.ok === false && j.err === 'auth') { authFailed(); return false; }
  if (j && j.ok === false && j.err === 'unavailable') {
    NOTE = BLOB ? '伺服器暫時無法使用，使用本機資料，請稍後再試' : UNAVAIL_MSG;
    renderSys(); return false;
  }
  if (!j || j.ok === false || j.v !== 3 || !j.k || typeof j.k !== 'object') {
    NOTE = BLOB ? '雲端資料暫不可用，使用本機資料' : '雲端資料暫不可用';
    renderSys(); return false;
  }
  AUTH_BAD = false;
  const why = blobReplace(j.stamp, BLOB && BLOB.stamp, REG.badStamp, Date.now());
  if (why === 'stamp' || why === 'bad') {              // logged in: banner; logged out: the login screen has no banner, so a note
    BANNER_CTX.badStampIgnored = true;
    NOTE = D ? '' : why === 'stamp' ? `收到的資料時間異常（${clip(j.stamp)}），未取代本機資料`
                                    : `雲端資料（${clip(j.stamp)}）內外時間不一致，已拒收，等待電腦下一次更新`;
    renderSys(); return false;
  }
  NOTE = '';
  if (why === '') BANNER_CTX.badStampIgnored = false;
  if (why === 'old') { renderSys(); return false; }
  if (D) {
    const d = await openNewer(j);
    if (session !== SESSION) return false;                 // locked meanwhile: drop the plaintext, the next login downloads again
    if (!d) { BANNER_CTX.newKeyUnopenable = true; renderSys(); return false; }
    await keepBlob(j, true);
    if (session !== SESSION) return true;                  // locked while saving: the blob is stored, but nothing is shown
    if ($('#detail').style.display === 'block') { PENDING = d; BANNER_CTX.pending = true; }
    else applyData(d);
    renderSys();
    return true;
  }
  // logged out: the new blob cannot be checked yet; keep the last verified one as "prev" until a login verifies it
  if (BLOB && BLOB.stamp === REG.verified) { try { await saveBlob(BLOB, 'prev'); } catch (e) { /* ignore */ } }
  await keepBlob(j, false);
  renderSys();
  return true;
}
/* store j as the current blob; verified = it was just opened and its inner stamp matched (then "prev" can go) */
async function keepBlob(j, verified) {
  BLOB = j;
  try { await saveBlob(j); } catch (e) { NOTE = '無法存到本機（僅本次可用）'; }
  if (verified) await markVerified(j.stamp);
}
/* a verified copy newer than the rejected one supersedes it; verifying an older copy ("prev") keeps the rejection,
 * so the bad copy is not downloaded again before the PC uploads a new one */
function clearBadIfNewer(stamp) {
  if (REG.badStamp && !stampNewer(stamp, REG.badStamp)) return;
  delete REG.badStamp;
}
async function markVerified(stamp) {
  if (!REG) return;
  if (REG.verified === stamp && !REG.badStamp) return;
  REG.verified = stamp; clearBadIfNewer(stamp);
  try { await saveReg(REG); await removeBlob('prev'); } catch (e) { /* ignore */ }
}

/* Logged in and a newer blob arrived: open it with the keys kept since login -> data or null. */
async function openNewer(j) {
  const e = own(j.k, REG.acct) ? j.k[REG.acct] : null;
  let pt = null;
  if (REG.mode === 'x' && e && e.t === 'x' && KEYS && own(KEYS, e.p)) pt = await decryptV3X(j, REG.acct, KEYS[e.p]);
  else if (REG.mode === 'pw' && USER && KEK) {
    const pe = own(j.k, accountId(USER)) ? j.k[accountId(USER)] : null;
    if (pe && LOGIN_KEY === pe.s + '|' + pe.it) pt = await decryptV3Kek(j, accountId(USER), KEK);
  }
  if (!pt) return null;
  const d = decodeData(pt);
  return dataOk(d, j) ? d : null;
}

/* swap in newer decrypted data, keeping tab / zone / search; priority items are recomputed and stale ticks dropped */
function applyData(d) {
  D = d; D.p = D.p.filter(x => x && typeof x === 'object'); P = D.p; PENDING = null;
  applyUi(D.ui);
  st.idx = []; st.cur = -1;
  BANNER_CTX.pending = false; BANNER_CTX.newKeyUnopenable = false;
  REQ_MSG = `已載入新資料（${clip(D.stamp)}）`;
  stopPoll();
  if (recalc()) saveChecks();
  mergeAllSp();
  renderTabs(); renderPri(); renderAll(); renderSys();
}
/* v81: append the PC's special-handoff lines (p.spx) and the identity tags (p.idt) under the hand-written box of each patient,
 * once per line (NOTES[chart].spm remembers what was appended, so a line the user deleted never comes back) */
function mergeAllSp() {
  if (!P || !NOTES) return;
  let changed = false;
  P.forEach(p => {
    if (!p || !p.chart || (!p.spx && !(Array.isArray(p.idt) && p.idt.length))) return;
    const n = Object.assign({}, NOTES[p.chart] || {}), r = mergeSp(n.sp, n.spm, p.spx, p.idt);
    if (!r.added && (n.spm || []).length === r.spm.length) return;
    if (r.sp.trim()) n.sp = r.sp;
    n.spm = r.spm.slice(-200);
    NOTES[p.chart] = n; changed = true;
  });
  if (changed) saveNotes();
}

async function refreshStatus() {
  if (!REG || REG.state !== 'ok') return;
  try {
    const s = await fetchStatus();
    if (s && s.ok === false && s.err === 'auth') authFailed();
    else if (!(s && s.err)) AUTH_BAD = false;                 // a normal reply: the server accepts the key again
    if (s && s.ok === false && s.err === 'unavailable') NOTE = UNAVAIL_MSG;    // keep the last status
    else {
      STATUS = (s && s.ok === false && !s.at) ? null : s;
      if (NOTE === UNAVAIL_MSG && STATUS) NOTE = '';
    }
  } catch (e) { /* keep last status */ }
  renderSys();
}

/* status first; download the (large) payload only when status reports a newer stamp or nothing is stored.
 * -> true when the stored blob was replaced. */
async function syncData() {
  await refreshStatus();
  if (!BLOB || (STATUS && stampNewer(STATUS.stamp, BLOB.stamp) && STATUS.stamp !== (REG && REG.badStamp))) return refreshData();
  return false;
}

function stopPoll() { if (POLL) clearInterval(POLL); POLL = null; }
/* after a successful 「請更新」: check status every 90 s for up to 20 min; stop once newer data is in */
function startPoll() {
  stopPoll();
  const until = Date.now() + POLL_MAX_MS;
  let busy = false;
  POLL = setInterval(async () => {
    if (!D || Date.now() > until) { stopPoll(); renderSys(); return; }
    if (busy) return;
    busy = true;
    try { if (await syncData()) stopPoll(); } finally { busy = false; }
  }, POLL_MS);
}

function reqAcct() { return REG.mode === 'pw' ? accountId(USER) : REG.acct; }

async function requestRefresh() {
  if (!AUTH || !REG) { REQ_MSG = '無法送出（缺少簽章金鑰，請重新登記）'; renderSys(); return; }
  REQ_SENDING = true; renderSys();
  try {
    const ts = Math.floor(Date.now() / 1000), acct = reqAcct();
    const j = await postJSON({a: 'refresh', k: REG.access, acct: acct, ts: ts, proof: await proofV3(AUTH, `${acct}|${ts}`)});
    if (j && j.err === 'auth') { authFailed(); REQ_MSG = AUTH_MSG; }
    else if (j && j.err === 'unavailable') REQ_MSG = UNAVAIL_MSG;
    else REQ_MSG = j && j.local ? '本機測試模式：不送出'
      : j && j.ok ? '已送出，約 5 分鐘後更新（若無更新，請確認名單上「可請求更新」為 Y）'
      : (j && j.err === 'rate' ? '請稍候 1 分鐘再試' : '送出失敗');
    if (j && j.ok) startPoll();
  } catch (e) {
    REQ_MSG = '無網路，無法送出';
  }
  REQ_SENDING = false;
  renderSys();
}

/* ================= passkey (WebAuthn PRF) ================= */
const testPrf = () => LOCAL && IS_LOCALHOST && typeof window.__TEST_PRF__ === 'function' ? window.__TEST_PRF__ : null;
const rnd = n => crypto.getRandomValues(new Uint8Array(n));
const prfErr = e => e && e.name === 'NotAllowedError' ? '已取消或逾時' : (e && e.message ? e.message : String(e));

/* -> {first: Uint8Array(32), second: Uint8Array(32)|null} PRF outputs for the two salts */
async function passkeyGet(credId, first, second) {
  const t = testPrf();
  if (t) return {first: t(first), second: second ? t(second) : null};
  if (!window.PublicKeyCredential || !navigator.credentials) throw new Error('此瀏覽器不支援 passkey');
  const a = await navigator.credentials.get({publicKey: {
    rpId: RP_ID, challenge: rnd(32), userVerification: 'required', timeout: 120000,
    allowCredentials: credId && credId !== 'test' ? [{type: 'public-key', id: b64d(credId)}] : [],
    extensions: {prf: {eval: second ? {first: first, second: second} : {first: first}}}}});
  const res = ((a.getClientExtensionResults() || {}).prf || {}).results;
  if (!res || !res.first) throw new Error('此裝置的 passkey 未提供金鑰（PRF），請改用備援密碼');
  return {first: new Uint8Array(res.first), second: second && res.second ? new Uint8Array(res.second) : null};
}
/* new passkey -> {priv: PRF(salt) as the X25519 private key, credId}, or {priv: null, credId, needGet: true} when
 * the platform evaluates PRF only on get(): the caller then needs a fresh tap (user activation) before passkeyGet,
 * since create() used up this one and Safari rejects a get() without it. */
async function passkeyCreate(user, name, salt) {
  const t = testPrf();
  if (t) return window.__TEST_PRF_GET_ONLY__ ? {priv: null, credId: 'test', needGet: true} : {priv: t(salt), credId: 'test'};
  if (!window.PublicKeyCredential || !navigator.credentials) throw new Error('此瀏覽器不支援 passkey');
  const cred = await navigator.credentials.create({publicKey: {
    rp: {id: RP_ID, name: 'Beacon'},
    user: {id: rnd(16), name: user, displayName: name},
    challenge: rnd(32),
    pubKeyCredParams: [{type: 'public-key', alg: -7}, {type: 'public-key', alg: -257}],
    authenticatorSelection: {residentKey: 'required', requireResidentKey: true, userVerification: 'required'},
    attestation: 'none', timeout: 120000,
    extensions: {prf: {eval: {first: salt}}}}});
  const credId = b64e(new Uint8Array(cred.rawId));
  const prf = (cred.getClientExtensionResults() || {}).prf || {};
  if (prf.results && prf.results.first) return {priv: new Uint8Array(prf.results.first), credId: credId};
  if (prf.enabled === false) throw new Error('此裝置的 passkey 不支援 PRF，請改用備援密碼');
  return {priv: null, credId: credId, needGet: true};  // some platforms only evaluate PRF on get(): needs a new tap
}

/* ================= first-run setup: Face ID enrolment ================= */
const ENROLL_ERR = {inv: '登記碼錯誤（請向管理者索取）', rate:'登記人數過多，請 10 分鐘後再試', full: '登記佇列已滿，請聯絡管理者', 'not configured': '伺服器尚未設定，請聯絡管理者'};

async function enrollX(ev) {
  ev.preventDefault();
  const user = $('#su').value.trim(), name = $('#sn').value.trim(), msg = $('#sm');
  const inv = $('#si').value.replace(/\s+/g, '').toUpperCase();
  const n = Array.from(name).length;
  if (!user) { msg.textContent = '請輸入帳號'; return; }
  if (n < 1 || n > 20 || /[\u0000-\u001f\u007f‪-‮⁦-⁩]/.test(name)) { msg.textContent = '顯示姓名需 1–20 字'; return; }
  if (!/^[A-Z0-9]{6,32}$/.test(inv)) { msg.textContent = '請輸入登記碼（向管理者索取）'; return; }
  $('#sb').disabled = true; $('#pb').disabled = true;
  msg.textContent = '建立 passkey…';
  try {
    const per = period(new Date());
    const c = await passkeyCreate(user, name, prfSalt(per));
    if (c.needGet) {
      // PRF not returned by create(): a get() must come from a new user gesture, so ask for one more tap
      msg.textContent = 'passkey 已建立，請再按一次下方按鈕以 Face ID 完成登記';
      const bx = $('#sx');
      bx.style.display = ''; bx.disabled = false;
      $('#pb').disabled = false;                       // the backup-password route stays available meanwhile
      bx.onclick = async () => {                       // runs inside the click: fresh user activation for get()
        bx.disabled = true;
        msg.textContent = 'Face ID…';
        let r = null;
        try {
          r = await passkeyGet(c.credId, prfSalt(per), null);
          await submitEnrollX(user, name, per, r.first, c.credId, inv);   // -> pending pane, or showSetup (hides #sx)
        } catch (e) {
          msg.textContent = '無法完成：' + prfErr(e) + '（可再按一次）';
          bx.disabled = false;
        } finally {
          if (r && r.first) r.first.fill(0);
        }
      };
      return;
    }
    await submitEnrollX(user, name, per, c.priv, c.credId, inv);
  } catch (e) {
    showSetup('無法啟用：' + prfErr(e));
  }
}

/* enrolment key priv (wiped here) -> POST enroll -> pending state */
async function submitEnrollX(user, name, per, priv, credId, inv) {
  let pub;
  try { pub = await x25519Pub(priv); } finally { priv.fill(0); }
  const acct = accountId(user), pubB64 = b64e(pub), code = await confirmCode(pub);
  const j = await postJSON({a: 'enroll', acct: acct, name: name, pub: pubB64, code: code, period: per, inv: inv});
  if (!j || !j.ok) { showSetup((j && ENROLL_ERR[j.err]) || '登記送出失敗，請稍後再試'); return; }
  REG = {v: 1, state: 'pending', mode: 'x', acct: acct, name: name, pub: pubB64, code: code, credId: credId,
         enrollP: per, at: Date.now()};
  await saveReg(REG);
  $('#su').value = ''; $('#sn').value = ''; $('#si').value = '';
  showPending();
}

function stopGrantPoll() { if (GPOLL) clearInterval(GPOLL); GPOLL = null; }
function showPending(text) {
  show('#pending');
  $('#pcode').textContent = REG.code.slice(0, 3) + ' ' + REG.code.slice(3);     // 6 digits shown as 3 + 3
  $('#pacct').textContent = `帳號雜湊前 6 碼 ${REG.acct.slice(0, 6)}，期別 ${REG.enrollP}`;
  $('#pfin').style.display = REG.grant ? '' : 'none';
  $('#pfin').disabled = false; $('#pchk').disabled = false;
  $('#pm').textContent = text || (REG.grant ? '已核可，請按「完成啟用」以 Face ID 確認' : '等待核可中…（每 60 秒自動檢查）');
  stopGrantPoll();
  if (!REG.grant) { GPOLL = setInterval(() => { if (document.visibilityState === 'visible') checkGrant(); }, GRANT_POLL_MS); checkGrant(); }
}
async function checkGrant() {
  if (!REG || REG.state !== 'pending' || REG.grant) return;
  let j;
  try { j = await getJSON(grantUrl(REG.acct)); }
  catch (e) { $('#pm').textContent = '無法連線，稍後自動再試'; return; }
  const g = j && j.ok === true && j.g && typeof j.g === 'object' ? j.g : null;
  if (!g || JSON.stringify(g) === REG.badGrant) {
    const t = new Date();
    $('#pm').textContent = `等待核可中…（${pad(t.getHours())}:${pad(t.getMinutes())} 已檢查）`;
    return;
  }
  REG.grant = g; REG.grantP = REG.enrollP;
  await saveReg(REG);
  showPending();
}
/* the grant box is sealed to the enrolment public key: Face ID (PRF of the enrolment period) opens it */
async function finishEnroll() {
  $('#pfin').disabled = true;
  $('#pm').textContent = 'Face ID…';
  let r = null;
  try {
    r = await passkeyGet(REG.credId, prfSalt(REG.grantP), null);
    const g = await openGrant(r.first, REG.grant);
    if (!g) {
      REG.badGrant = JSON.stringify(REG.grant); delete REG.grant; delete REG.grantP;
      await saveReg(REG);
      showPending('核可資料與這支手機的 passkey 不符（可能是舊登記），繼續等待新的核可');
      return;
    }
    REG.access = b64ue(g.access);
    g.access.fill(0); g.auth.fill(0);
    REG.grants = {}; REG.grants[REG.grantP] = REG.grant;
    delete REG.grant; delete REG.grantP;
    REG.state = 'ok'; delete REG.badGrant;
    await saveReg(REG);
    showBoot('啟用完成，下載資料中…');
    await syncData();
    if (BLOB) { showLogin(); toast('已核可'); }
    else { showBoot('啟用完成。電腦下次更新資料後即可登入' + (NOTE ? '（' + NOTE + '）' : ''), true); toast('已核可，下次更新後即可開啟'); }
  } catch (e) {
    showPending('無法完成：' + prfErr(e));
  } finally {
    if (r && r.first) r.first.fill(0);
  }
}
async function cancelEnroll() {
  if (!await ask('取消這次登記？')) return;
  stopGrantPoll();
  REG = null;
  try { await removeBlob('reg'); } catch (e) { /* ignore */ }
  showSetup();
}

/* ================= first-run setup: backup password ================= */
async function setupPw(ev) {
  ev.preventDefault();
  const msg = $('#sm'), user = $('#pu').value.trim(), pass = normPass($('#pp').value), key = $('#pk').value.trim();
  if (!/^[A-Za-z0-9_-]{22}$/.test(key) || b64ud(key).length !== 16) { msg.textContent = '存取碼格式不正確'; return; }
  $('#sb').disabled = true; $('#pb').disabled = true;
  msg.textContent = '下載資料中…';
  const reg = {v: 1, state: 'ok', mode: 'pw', acct: accountId(user), access: key};
  let j;
  try { j = await fetchData(key); }
  catch (e) { showSetup('無法連線，請稍後再試'); return; }
  if (j && j.ok === false && j.err === 'auth') { showSetup('存取碼錯誤或已失效'); return; }
  if (j && j.ok === false && j.err === 'unavailable') { showSetup('伺服器暫時無法使用，請稍後再試'); return; }
  if (!j || j.v !== 3 || !j.k || typeof j.k !== 'object') { showSetup('雲端資料暫不可用'); return; }
  if (!stampOk(j.stamp, Date.now())) { showSetup(`收到的資料時間異常（${clip(j.stamp)}）`); return; }
  msg.textContent = '驗證中…';
  const r = await decryptV3PwKek(j, user, pass);
  if (!r) { showSetup('帳號或通關句錯誤（或資料尚未包含此帳號）'); $('#pp').value = ''; return; }
  const d = decodeData(r.pt);
  if (!dataOk(d, j)) { r.kek.fill(0); showSetup('資料內外時間不一致，未使用'); return; }
  REG = reg;
  await saveReg(REG);
  await keepBlob(j, true);
  $('#pu').value = ''; $('#pp').value = ''; $('#pk').value = '';
  await startPw(d, user, r.kek, j);
}

/* ================= login / lock ================= */
function startPw(d, user, kek, blob) {
  const e = blob.k[accountId(user)];
  KEK = kek; USER = user; LOGIN_KEY = e.s + '|' + e.it; AUTH = authFromKek(kek);
  return start(d);
}

async function loginPw(ev) {
  ev.preventDefault();
  const msg = $('#lm'), btn = $('#lb');
  if (!BLOB) { msg.textContent = '尚無資料'; return; }
  msg.textContent = '驗證中…'; btn.disabled = true;
  const user = $('#lu').value.trim(), pass = normPass($('#lp').value);
  $('#lp').value = '';
  const r = await decryptV3PwKek(BLOB, user, pass);
  if (!r) {
    // a wrong password is common, so only a verified "prev" that opens with the same password proves this copy is bad
    const prev = await usablePrev();
    const r2 = prev ? await decryptV3PwKek(prev, user, pass) : null;
    const d2 = r2 ? decodeData(r2.pt) : null;
    if (!r2 || !dataOk(d2, prev)) { if (r2) r2.kek.fill(0); msg.textContent = '帳號或通關句錯誤'; btn.disabled = false; return; }
    const bad = BLOB.stamp;
    REG.badStamp = bad; REG.verified = prev.stamp;        // keep badStamp (markVerified would drop it)
    BLOB = prev;
    try { await saveReg(REG); await saveBlob(prev); await removeBlob('prev'); } catch (e) { /* ignore */ }
    msg.textContent = '';
    await startPw(d2, user, r2.kek, prev);
    toast(`新資料（${clip(bad)}）無法開啟，已改用前一份資料（${clip(prev.stamp)}）`);
    return;
  }
  const d = decodeData(r.pt);
  if (!dataOk(d, BLOB)) { r.kek.fill(0); await rejectBlob(); return; }
  msg.textContent = '';
  await markVerified(BLOB.stamp);
  await startPw(d, user, r.kek, BLOB);
}

/* the last verified blob kept as "prev" while a newer, unverified one is current; null when there is none */
async function usablePrev() {
  let prev = null;
  try { prev = await loadBlob('prev'); } catch (e) { prev = null; }
  return prev && prev.v === 3 && prev.k && typeof prev.k === 'object' && prev.stamp !== (BLOB && BLOB.stamp) ? prev : null;
}

/* The stored blob cannot be used: its inner stamp differs from its plaintext stamp (why 'stamp'), or this phone's key
 * cannot open it (why 'open'). Remember its stamp (refreshData refuses it until a different stamp arrives) and go back
 * to the last verified blob ("prev"); no re-download. */
async function rejectBlob(why) {
  const bad = BLOB ? BLOB.stamp : '';
  const what = why === 'open' ? '無法以您的金鑰開啟' : '內外時間不一致';
  REG.badStamp = bad;
  try { await saveReg(REG); } catch (e) { /* ignore */ }
  const prev = await usablePrev();
  if (prev) {
    BLOB = prev;
    try { await saveBlob(prev); await removeBlob('prev'); } catch (e) { /* ignore */ }
    showLogin(`新資料（${clip(bad)}）${what}，已改用前一份資料（${clip(prev.stamp)}），請再登入一次`);
    return;
  }
  BLOB = null;
  try { await removeBlob(); } catch (e) { /* ignore */ }
  showBoot(`資料（${clip(bad)}）${what}，已拒收；等待電腦下一次更新`, true);
}

/* Face ID: PRF(first = salt of the period this blob was wrapped for, second = salt of this month). The first key
 * opens the data; when the month moved on, the second key's public key is sent as a rotation signed with the auth
 * key from the grant. */
async function loginX() {
  const msg = $('#lm');
  if (!BLOB) { msg.textContent = '尚無資料'; return; }
  const e = own(BLOB.k, REG.acct) ? BLOB.k[REG.acct] : null;
  if (!e || e.t !== 'x' || !PERIOD_RE.test(String(e.p))) {
    if (await usablePrev()) { await rejectBlob('open'); return; }   // the newer copy left this account out: the verified one still works
    msg.textContent = '資料中尚無您的 Face ID 登記（電腦下次更新資料後即可登入）'; return;
  }
  const cur = period(new Date());
  fxBusy(true); msg.textContent = '';
  let r;
  try { r = await passkeyGet(REG.credId, prfSalt(e.p), cur !== e.p ? prfSalt(cur) : null); }
  catch (err) { msg.textContent = '無法使用 Face ID：' + prfErr(err); fxBusy(false); return; }
  const wipe = () => { r.first.fill(0); if (r.second) r.second.fill(0); };
  const pt = await decryptV3X(BLOB, REG.acct, r.first);
  if (!pt) {
    wipe(); fxBusy(false);
    // the passkey is bound to REG.credId, so a failure here means this copy is bad for us: fall back to the verified one
    if (await usablePrev()) { await rejectBlob('open'); return; }
    msg.textContent = 'Face ID 金鑰無法開啟資料（請確認使用登記時的 passkey）'; return;
  }
  const d = decodeData(pt);
  if (!dataOk(d, BLOB)) { wipe(); await rejectBlob(); return; }
  KEYS = {}; KEYS[e.p] = r.first;
  const rotate = !!r.second && cur !== e.p && b64e(r.first) !== b64e(r.second);
  if (r.second && cur !== e.p) KEYS[cur] = r.second;
  const grants = REG.grants || {};
  for (const gp of grantOrder(grants, [e.p, cur].filter(p => own(KEYS, p)))) {
    const g = await openGrant(KEYS[gp], grants[gp]);
    if (g) { AUTH = g.auth; g.access.fill(0); break; }
  }
  const pruned = pruneGrants(grants, e.p, cur);
  if (pruned !== grants) REG.grants = pruned;
  REG.verified = BLOB.stamp; clearBadIfNewer(BLOB.stamp);
  try { await saveReg(REG); await removeBlob('prev'); } catch (err) { /* ignore */ }
  msg.textContent = '';
  const rotPriv = rotate ? KEYS[cur].slice() : null, rotAuth = AUTH ? AUTH.slice() : null;   // copies: lock() may wipe the globals
  await start(d);
  if (rotate) sendRotate(cur, rotPriv, rotAuth);
}

/* rotation request: newpub = X25519 public key of this month's PRF key, proof = HMAC(auth, acct|newpub|period|ts).
 * priv / auth are private copies (lock() may wipe the globals meanwhile). BEFORE the server can learn the new key,
 * the grant is sealed (on the phone) to the new public key and saved under REG.grants[cur]; the old period's grant
 * stays until a blob for the current period has opened (pruneGrants), so whichever period the next blob is wrapped
 * for, its key opens a grant. Unanswered / failed requests are retried at a later login. */
async function sendRotate(cur, priv, auth) {
  const reg = REG;
  try {
    if (!auth || reg.mode !== 'x') { REQ_MSG = '本月金鑰輪替未送出（無法開啟核可資料）'; renderSys(); return; }
    if (reg.rotP === cur && Date.now() - (reg.rotAt || 0) < ROT_RETRY_MS) return;
    const newpub = await x25519Pub(priv), nb = b64e(newpub);
    if (!own(reg.grants, cur)) {
      const access = b64ud(reg.access);
      const box = await sealGrant(newpub, access, auth);
      access.fill(0);
      if (REG !== reg) return;                               // local data cleared meanwhile
      const grants = Object.assign({}, reg.grants); grants[cur] = box;
      reg.grants = grants;
      await saveReg(reg);
    }
    if (REG !== reg) return;
    const ts = Math.floor(Date.now() / 1000);
    const proof = await proofV3(auth, `${reg.acct}|${nb}|${cur}|${ts}`);
    const j = await postJSON({a: 'rotate', k: reg.access, acct: reg.acct, ts: ts, proof: proof, newpub: nb, period: cur});
    if (REG !== reg) return;
    if (j && j.err === 'auth') { authFailed(); return; }
    if (!j || !j.ok) return;
    reg.rotP = cur; reg.rotAt = Date.now();
    await saveReg(reg);
    if (j.local) { REQ_MSG = `本機測試模式：輪替（${cur}）未送出`; renderSys(); }
    else if (D) toast('已更新個人金鑰');
  } catch (e) { /* retried at the next login */ }
  finally { priv.fill(0); if (auth) auth.fill(0); }
}

/* show the list for freshly decrypted data d; the keys (KEYS / KEK) must be set already: they unlock the stored ticks */
async function start(d) {
  D = d; P = D.p;
  D.p = D.p.filter(x => x && typeof x === 'object'); P = D.p;
  applyUi(D.ui);                                          // wording that is not in the public files rides in the encrypted payload
  lastAct = Date.now();                                   // the login tap counts as activity (the listener only runs once D is set)
  st = newSt(); BANNER_CTX = {badStampIgnored: false, newKeyUnopenable: false, pending: false};
  $('#q').value = '';
  REQ_MSG = '';
  ITEMS = priorityItems(P);
  NEW_ITEMS = allNewReportItems(P);
  TODO_ITEMS = todoItems(P);
  const ticks = await loadChecks();
  if (!D) return;                                         // locked while the ticks were loading
  NOTES = await loadNotes();                              // 待辦 notes: sealed with the same keys as the ticks
  if (!D) return;                                         // locked while the notes were loading
  await migrateLocalKeys();                               // re-seal prior-month checks/notes/audio under current key
  if (!D) return;
  /* against priority + today's new reports + auto to-dos; v81: ticks made before today's 00:00 are cleared */
  CHECKS = dailyChecks(pruneChecks(ticks, ITEMS.concat(NEW_ITEMS, TODO_ITEMS)), NOTES._ct, Date.now());
  if (CHECKS.length !== ticks.length) saveChecks();
  mergeAllSp();
  refreshMode();                                          // the Lite ticks are in the notes
  st.tab = 'pri';
  renderTabs(); renderPri(); renderAll();
  showModes();                                            // v66: pick a mode after every unlock
  renderSys();
  bump();
}

/* Wipe plaintext and keys from memory and the DOM, back to the login screen (no reload: the blob stays). */
function lock() {
  // save unsaved to-do text while the keys still exist: saveNotes() seals synchronously before its first await
  if (D) {
    if (NOTE_I >= 0) commitNew();                         // typed into 新增待辦 without Enter
    if (NOTE_T) { clearTimeout(NOTE_T); NOTE_T = null; saveNotes(); }   // pending 500 ms save of an edit / the memo
  }
  SESSION++;
  clearTimeout(idleT);
  stopPoll();
  if (KEYS) Object.keys(KEYS).forEach(k => KEYS[k].fill(0));
  if (KEK) KEK.fill(0);
  if (AUTH) AUTH.fill(0);
  KEYS = null; KEK = null; AUTH = null; USER = null; LOGIN_KEY = null; D = null; P = null; PENDING = null;
  closeLab(); closeCxr(); applyUi(null);                              // wording goes back to the neutral labels with the data
  ITEMS = []; NEW_ITEMS = []; MITEMS = []; MNEW = []; MTODO = []; TODO_ITEMS = []; CHECKS = []; PRI_COLL = new Set(); REQ_SENDING = false;
  NOTES = {}; UNDO = null; NOTE_I = -1; SW0 = null; clearTimeout(NOTE_T); NOTE_T = null; SW_CHART = null;
  if (REC) { try { REC.stop(); } catch (e) { /* ignore */ } }   // onstop sees the new session and keeps nothing
  REC = null; RECCHUNKS = [];
  if (AUDIO) { AUDIO.pause(); AUDIO = null; }
  if (AUDIO_URL) { URL.revokeObjectURL(AUDIO_URL); AUDIO_URL = null; }
  BANNER_CTX = {badStampIgnored: false, newKeyUnopenable: false, pending: false};
  st = newSt();
  // the checklist / recording elements sit inside #db while a patient page is open: bring them home before #db is wiped
  if ($('#np') && $('#npd') && $('#npbar')) $('#np').append($('#npd'), $('#npbar'));
  ['#pri', '#cards', '#zone', '#lite', '#mpk', '#mstamp', '#allh', '#mdb', '#db', '#labb', '#meta', '#nline', '#banner', '#toast', '#dtx', '#tdx', '#npd', '#npbar', '#printdoc'].forEach(s => { if ($(s)) { $(s).innerHTML = ''; $(s).textContent = ''; } });
  document.body.style.overflow = '';
  $('#q').value = ''; $('#lp').value = ''; $('#lu').value = ''; REQ_MSG = '';
  $('.tb [data-tab=pri]').textContent = '優先'; $('.tb [data-tab=all]').textContent = '全部';
  ['#menu', '#dlg', '#toast', '#tdx', '#lab'].forEach(s => { if ($(s)) $(s).classList.remove('on'); });
  $('#detail').style.display = 'none'; document.body.style.overflow = ''; hist('');
  if (!REG || REG.state !== 'ok') return;
  if (BLOB) showLogin(); else showBoot('尚無資料，請連 4G 開啟以下載', true);
}

/* 「清除本機資料」 now clears only patient data (blob, prev, notes, checks, recordings). The registration and the
 * Face ID passkey stay, so no re-enrolment. The next online start downloads the data again. */
async function clearLocal() {
  if (!await ask(`清除這支手機上的資料（${U.pt}名單、已下載資料、待辦與${U.sp}手寫、錄音）？登記與 Face ID 保留。連網開啟時會重新下載。`)) return;
  lock();
  try { await clearPatientData(); }
  catch (e) { toast('清除失敗：' + (e && e.message || e)); return; }
  BLOB = null; STATUS = null;
  lock();                                   // back to the boot / login screen with no data
  toast('已清除病患資料');
}
async function resetReg() {
  if (!await ask('重設這支手機的登記與 Face ID？重設後需重新向管理者登記。')) return;
  lock();
  try { await clearAll(); }
  catch (e) { toast('重設失敗：' + (e && e.message || e)); return; }
  REG = null; BLOB = null; STATUS = null;
  showSetup('已重設本機登記，請重新登記');
}
async function migrateLocalKeys() {
  if (!REG || REG.mode !== 'x' || !KEYS) return;
  const target = checksKey();
  if (!target || !target.p) return;
  try {
    const cRec = await loadBlob('checks');
    if (cRec && cRec.mode === 'x' && cRec.p !== target.p) await saveChecks();
    const nRec = await loadBlob('notes');
    if (nRec && nRec.mode === 'x' && nRec.p !== target.p) await saveNotes();
    for (const val of Object.values(NOTES)) {
      const aud = val && Array.isArray(val.audio) ? val.audio : [];
      for (const item of aud) {
        if (!item || !item.id) continue;
        const box = await loadBlob('audio:' + item.id);
        if (!box || box.mode !== 'x' || box.p === target.p || !own(KEYS, box.p)) continue;
        const pt = openBytes(KEYS[box.p], box, NOTE_INFO);
        if (!pt) continue;
        const newBox = sealBytes(target.ikm, pt, NOTE_INFO);
        pt.fill(0);
        newBox.mode = target.mode; newBox.p = target.p; newBox.mime = box.mime;
        await saveBlob(newBox, 'audio:' + item.id);
      }
    }
  } catch (e) { /* keep old blobs intact on failure */ }
}

let idleT = null, lastAct = Date.now();
function bump() {
  lastAct = Date.now();
  clearTimeout(idleT);
  if (D) idleT = setTimeout(lock, IDLE_MS);
}
['click', 'touchstart', 'keydown', 'scroll'].forEach(e => addEventListener(e, () => { if (D) bump(); }, {passive: true}));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') {     // keep patient data out of the app-switcher snapshot
    document.documentElement.classList.add('hid');
    return;
  }
  // timers do not run while iOS has the app in the background: check the wall clock on return
  if (D && Date.now() - lastAct > IDLE_MS) lock();
  document.documentElement.classList.remove('hid');
  if (REG && REG.state === 'pending' && !REG.grant) checkGrant();
  if (navigator.onLine !== false) syncData().then(got => {
    if (got && !D && BLOB && REG && REG.state === 'ok' && $('#boot').style.display !== 'none') showLogin();
  });
});
$('#sf').addEventListener('submit', enrollX);
$('#pf').addEventListener('submit', setupPw);
$('#lf').addEventListener('submit', loginPw);
$('#fx').onclick = loginX;
$('#pfin').onclick = finishEnroll;
$('#pchk').onclick = () => { $('#pm').textContent = '檢查中…'; checkGrant(); };
$('#pcan').onclick = cancelEnroll;
$('#clr').onclick = clearLocal;
$('#bretry').onclick = retryBoot;
$('#swpw').onclick = () => { const f = $('#pf'); f.style.display = f.style.display === 'none' ? '' : 'none'; };

/* ================= 待辦清單: to-do notes, recordings, swipe, undo ================= */
/* NOTES = {chart: {todo, items, audio}} sealed as one blob (key "notes"); each recording is its own sealed blob ("audio:<id>").
 * Both use the tick subkey recipe (crypto.js sealBytes, label NOTE_INFO). Lock wipes the memory copy; 清除本機 drops the DB. */
const NOTE_ID = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
let NOTE_I = -1;        // patient index of the open notepad
let SW0 = null;         // touch start of a horizontal swipe on the patient page
async function loadNotes() {
  let rec = null;
  try { rec = await loadBlob('notes'); } catch (e) { rec = null; }
  if (!rec || !REG || rec.mode !== REG.mode) return {};
  const ikm = REG.mode === 'x' ? (KEYS && own(KEYS, rec.p) ? KEYS[rec.p] : null) : KEK;
  const pt = openBytes(ikm, rec, NOTE_INFO);
  if (!pt) return {};
  let o = null;
  try { o = JSON.parse(new TextDecoder().decode(pt)); } catch (e) { o = null; }
  pt.fill(0);
  return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
}
async function saveNotes() {
  const k = checksKey();
  if (!k) return;
  const raw = new TextEncoder().encode(JSON.stringify(NOTES));
  const box = sealBytes(k.ikm, raw, NOTE_INFO);
  raw.fill(0);
  box.mode = k.mode; box.p = k.p;
  try { await saveBlob(box, 'notes'); } catch (e) { /* kept in memory only */ }
}
function putNote(chart, patch) { NOTES[chart] = Object.assign({}, NOTES[chart] || {}, patch); saveNotes(); }
const noteItems = chart => Array.isArray((NOTES[chart] || {}).items) ? NOTES[chart].items : [];
const noteAudio = chart => Array.isArray((NOTES[chart] || {}).audio) ? NOTES[chart].audio : [];

/* Tinder-style swipe on the patient page: the page follows the finger and tilts; past the threshold it flies off.
 * Left = 待辦: the notepad slides in (the patient is marked 待辦). Right = 已完成: next patient. Both can be undone. */
let SW_CHART = null, SW_ON = false;
function bindSwipe(chart) {
  SW_CHART = chart;
  if (SW_ON) return;
  SW_ON = true;
  const el = $('#detail'), lab = $('#swl'), TH = 110, FLICK_PX = 70, FLICK_V = .5; // px, px, px/ms
  let s = null, dir = null;
  // 卡片跟著拇指的弧線走：水平位移為主，垂直位移只跟 35%，所以斜向甩動（左手左上、右手右上）也會往該側飛出
  const pose = (dx, dy) => `translateX(${dx}px) translateY(${dy * .35}px) rotate(${dx / 25}deg)`;
  const commit = (dx, dt) => Math.abs(dx) >= TH || (Math.abs(dx) >= FLICK_PX && Math.abs(dx) / Math.max(dt, 1) >= FLICK_V);
  // 卡片拖動時全程不透明；後面墊一層實心底（#swbg），傾斜露出的角落不會透出清單
  const bg = $('#swbg');
  const lift = on => { bg.style.display = on ? 'block' : 'none'; el.classList.toggle('dragging', on); };
  const reset = anim => {
    el.style.transition = anim ? 'transform .4s cubic-bezier(.32,1.2,.5,1)' : 'none'; el.style.transform = ''; el.style.opacity = ''; lab.className = 'swl';
    if (anim) setTimeout(() => { if (!s) lift(false); }, 400); else lift(false);
  };
  // 上下換人：長按約 0.4 秒（期間手指不動）後拖曳，卡片跟著手指上下移動，螢幕下方浮出提示直到放開；
  // 放開時往上拖過 PULL_TH = 下一位、往下拖過 = 上一位，不夠就彈回。沒有長按的上下滑動一律只是捲動，絕不換人。
  // （斜上快甩、邊緣下拉 / 上拉換人都已移除。）按鈕仍可用。左右甩 = 待辦 / 已完成
  const PULL_TH = 90, LP_MS = 400, LP_SLOP = 8;                // px, ms, px（長按期間允許的手指抖動）
  const navh = $('#navh');
  const showNav = txt => { navh.textContent = txt; navh.classList.add('on'); };
  const hideNav = () => navh.classList.remove('on');
  let lpT = null;
  const navText = dy => {
    const next = dy < 0, has = next ? st.cur < st.order.length - 1 : st.cur > 0;
    if (Math.abs(dy) < 12) return '上拖 下一位 · 下拖 上一位';
    if (!has) return next ? '已是最後一位' : '已是第一位';
    return Math.abs(dy) >= PULL_TH ? (next ? '放開 → 下一位' : '放開 → 上一位') : (next ? '繼續上拖 → 下一位' : '繼續下拖 → 上一位');
  };
  el.addEventListener('touchstart', e => {
    clearTimeout(lpT);
    if (e.touches.length !== 1 || e.target.closest('textarea,input')) { s = null; return; }
    const t = e.touches[0], now = Date.now(), lt = e.target.closest && e.target.closest('.lc[data-lab]');
    s = {x: t.clientX, y: t.clientY, t: now, lp: false, moved: false};
    dir = null; el.style.transition = 'none';
    lpT = setTimeout(() => {                                    // 0.4 秒內沒移動 → 進入換人拖曳模式（在檢驗格上改為開啟該項目的住院序列）
      if (!s || s.moved) return;
      if (lt) { s = null; if (navigator.vibrate) navigator.vibrate(10); openLab([lt.dataset.lab]); return; }
      s.lp = true; lift(true); showNav(navText(0));
      if (navigator.vibrate) navigator.vibrate(10);
    }, LP_MS);
  }, {passive: true});
  el.addEventListener('touchmove', e => {
    if (!s) return;
    const t = e.touches[0], dx = t.clientX - s.x, dy = t.clientY - s.y;
    if (s.lp) {                                                  // 長按後：只做上下換人，不捲動、不做左右動作
      e.preventDefault();
      el.style.transform = `translateY(${Math.max(-160, Math.min(160, dy * .6))}px)`;
      showNav(navText(dy));
      return;
    }
    if (!s.moved && (Math.abs(dx) > LP_SLOP || Math.abs(dy) > LP_SLOP)) { s.moved = true; clearTimeout(lpT); }   // 一動就是捲動 / 左右滑
    // 方向在移動超過 12px 時決定一次：水平分量要大於垂直分量（< 45° 斜角）才算左右滑；
    // 捲動時拇指常帶弧線（水平約垂直的一半），以前的 45% 門檻會把捲動誤判成「右滑 = 已完成 → 下一位」
    if (dir === null && (Math.abs(dx) > 12 || Math.abs(dy) > 12)) dir = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
    if (dir !== 'h') return;                                     // 上下：交給瀏覽器捲動
    e.preventDefault();
    lift(true);
    el.style.transform = pose(dx, dy);   // 拖動中不顯示「待辦 / 已完成」字樣（使用者要求拿掉）
  }, {passive: false});
  el.addEventListener('touchend', e => {
    clearTimeout(lpT);
    const t = e.changedTouches && e.changedTouches[0], from = s; s = null;
    if (!from || !t) { hideNav(); reset(false); return; }
    const dx = t.clientX - from.x, dy = t.clientY - from.y, dt = Date.now() - from.t;
    if (from.lp) {                                               // 長按拖曳換人
      const next = dy < 0, has = next ? st.cur < st.order.length - 1 : st.cur > 0, ok = Math.abs(dy) >= PULL_TH && has;
      reset(!ok);
      if (ok) { showNav(next ? '下一位' : '上一位'); go(next ? 1 : -1); setTimeout(hideNav, 600); }
      else hideNav();
      return;
    }
    hideNav();
    // 放開時仍要以水平為主（|dx| ≥ 1.2 × |dy|）才執行，避免先橫後直的捲動被當成左右滑
    if (dir !== 'h' || Math.abs(dx) < Math.abs(dy) * 1.2 || !commit(dx, dt)) { reset(dir === 'h'); return; }
    const left = dx < 0;
    el.style.transition = 'transform .3s cubic-bezier(.2,.8,.2,1)';
    el.style.transform = `translateX(${left ? -140 : 140}vw) translateY(${dy * .35}px) rotate(${left ? -18 : 18}deg)`;
    lab.className = 'swl';
    setTimeout(() => { reset(false); swipeDone(SW_CHART, left); }, 280);
  }, {passive: true});
  el.addEventListener('touchcancel', () => { clearTimeout(lpT); hideNav(); s = null; reset(true); }, {passive: true});
}
function swipeDone(chart, left) {
  const pi = st.order[st.cur];
  if (left) { setTodo(chart, true, null); }
  else { setTodo(chart, false, pi); if (st.cur < st.order.length - 1) go(1); else closeDetail(); }
}
/* on = 待辦 / off = 已完成. pi = the patient page to come back to when the 復原 button is used (right swipe) */
function setTodo(chart, on, pi) {
  if (!chart) return;
  const cur = NOTES[chart] || {}, changed = (cur.todo === true) !== on;
  if (!changed && on) return;
  UNDO = {chart: chart, before: NOTES[chart] ? JSON.stringify(NOTES[chart]) : null, pi: pi == null ? null : pi};
  if (changed) putNote(chart, on ? {todo: true, td: Date.now()} : {todo: false});
  renderTabs(); refreshPend();
  toastUndo(on ? '已加入待處理' : '已完成');
}
function undoNotes() {
  const u = UNDO;
  if (!u) return;
  UNDO = null;
  if (u.before == null) delete NOTES[u.chart]; else NOTES[u.chart] = JSON.parse(u.before);
  saveNotes(); renderTabs();
  $('#toast').classList.remove('on');
  if (u.pi != null && $('#detail').style.display === 'block') renderDetail(u.pi); else refreshPend();
}
/* toast with a 復原 button for 5 s (the pointer-events of the button are re-enabled in the CSS) */
function toastUndo(text) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(text)}</span><button type="button" id="undo">復原</button>`;
  t.classList.add('on');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.classList.remove('on'); UNDO = null; }, 5000);
  $('#undo').onclick = undoNotes;
}

const ymdLocal = ms => { const d = new Date(Number(ms)); return `${d.getMonth() + 1}/${d.getDate()}`; };
const hmLocal = ms => { const d = new Date(Number(ms)); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };

/* notepad page: Apple-Notes style checklist (Enter = next check, done = strike-through and moves down) + record bar */
/* 待處理（detail page）的 checklist 與錄音：由 renderPend 把 #npd / #npbar 搬進「待處理」區塊 */
function openNote(i) { NOTE_I = i; renderPend(i); }
function closeNote() {
  commitNew();
  if (REC) { try { REC.stop(); } catch (e) { /* ignore */ } }
  NOTE_I = -1;
  saveNotes(); renderTabs();
}
function noteRow(x) {
  const t = esc(x.t);
  return `<li class="${x.done ? 'done' : ''}"><span class="cbx" data-ntoggle="${esc(x.id)}" role="checkbox" aria-checked="${!!x.done}"></span><input class="ni" data-id="${esc(x.id)}" type="text" enterkeyhint="next" maxlength="200" autocomplete="off" value="${t}"${x.done ? ' readonly' : ''}>${x.done ? `<button type="button" class="nd" data-ndel="${esc(x.id)}" aria-label="刪除">×</button>` : ''}</li>`;
}
/* focusId: an item id, '' = the empty line at the end, undefined = leave the focus alone */
function drawNote(focusId) {
  const p = P && P[NOTE_I];
  if (!p) return;
  const items = noteItems(p.chart), open = items.filter(x => !x.done), done = items.filter(x => x.done);
  $('#npd').innerHTML = `
    <ul class="cl">${open.map(noteRow).join('')}<li class="new"><span class="cbx"></span><input class="ni" id="npnew" data-id="" type="text" enterkeyhint="done" maxlength="200" autocomplete="off" placeholder="新增待辦…"></li></ul>
    ${done.length ? `<div class="donehd">已完成 ${done.length}</div><ul class="cl dn">${done.map(noteRow).join('')}</ul>` : ''}`;
  drawBar();
  if (focusId === '') { const n = $('#npnew'); if (n) n.focus(); }
  else if (focusId) { const el = $('#npd').querySelector(`.ni[data-id="${CSS.escape(focusId)}"]`); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }
}
function drawBar() {
  const p = P && P[NOTE_I], bar = $('#npbar');
  if (!p || !bar) return;
  const aud = noteAudio(p.chart);
  bar.innerHTML = (aud.length ? `<div class="chips">${aud.map(a => `<span class="ach"><button type="button" class="pl" data-play="${esc(a.id)}">▶ ${esc(ymdLocal(a.ts))} ${esc(hmLocal(a.ts))} · ${Number(a.s) || 0}s</button><button type="button" class="nd" data-adel="${esc(a.id)}" aria-label="刪除錄音">×</button></span>`).join('')}</div>` : '')
    + `<button id="rec" type="button" class="rec${REC ? ' on' : ''}">${REC ? '■ 停止錄音' : '● 錄音'}</button>`;
}
/* ---- import memo: a .txt / .csv / .tsv file, one entry per row: id-1 or id-2, then the text. The text is appended to
 * that entry's memo (never overwrites; a row already present is skipped). Everything stays on this phone. ---- */
function parseImportRows(text) {
  text = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const first = text.split('\n').find(l => l.trim()) || '';
  const delim = first.includes('\t') ? '\t' : (first.includes(',') ? ',' : '');
  const rows = []; let row = [], cur = '', q = false;
  const endCell = () => { row.push(cur); cur = ''; };
  const endRow = () => { endCell(); if (row.some(c => c.trim())) rows.push(row.map(c => c.trim())); row = []; };
  if (!delim) return text.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const m = l.match(/^(\S+?)[\s:：,，]+(.*)$/); return m ? [m[1], m[2].trim()] : [l]; });
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"' && !cur) q = true;
    else if (c === delim) endCell();
    else if (c === '\n') endRow();
    else cur += c;
  }
  endRow();
  return rows;
}
/* W34-011 = W34-11 = w34－011: case, spaces and leading zeros of each number are ignored (the handoff doc mixes both) */
const impKey = s => String(s || '').toUpperCase().replace(/[－–—_]/g, '-').replace(/\s+/g, '').replace(/\d+/g, n => n.replace(/^0+(?=\d)/, ''));
function importSpecial(text) {
  if (!P || !P.length) return {ok: 0, dup: 0, miss: 0, rows: 0};
  const byKey = new Map();
  P.forEach(p => { [p.chart, p.bed].forEach(k => { const x = impKey(k); if (x && !byKey.has(x)) byKey.set(x, p); }); });
  const rows = parseImportRows(text); let ok = 0, dup = 0, miss = 0, hdr = 0;
  const touched = new Set();
  rows.forEach(r => {
    const p = byKey.get(impKey(r[0])), t = r.slice(1).filter(Boolean).join(' ').trim();
    if (!p) { if (!ok && !miss && !hdr && /病歷|床|chart|bed/i.test(r[0])) hdr++; else miss++; return; }
    if (!t) { miss++; return; }
    const n = Object.assign({}, NOTES[p.chart] || {}), cur = n.sp || '';
    if (('\n' + cur + '\n').includes('\n' + t + '\n')) { dup++; return; }
    n.sp = cur ? cur + '\n' + t : t; NOTES[p.chart] = n; touched.add(p.chart); ok++;
  });
  if (touched.size) saveNotes();
  return {ok, dup, miss, rows: rows.length - hdr, patients: touched.size};
}
$('#impf').addEventListener('change', async e => {
  const f = e.target.files && e.target.files[0]; if (!f) return;
  if (f.size > 262144) { ask('檔案太大（上限 256 KB）。', true); return; }
  const buf = await f.arrayBuffer(); let text;
  try { text = new TextDecoder('utf-8', {fatal: true}).decode(buf); } catch (er) { try { text = new TextDecoder('big5').decode(buf); } catch (er2) { text = ''; } }
  const r = importSpecial(text);
  if (!r.rows) { ask(`檔案裡沒有可匯入的資料。格式：每列「${U.chart}或${U.bed}, 內容」（逗號、Tab 或冒號分隔）。`, true); return; }
  if ($('#detail').style.display === 'block' && st.order && st.order[st.cur] != null) renderDetail(st.order[st.cur]);
  toast(`匯入 ${r.ok} 筆（${r.patients || 0} 筆${U.pt}）` + (r.dup ? `，重複略過 ${r.dup}` : '') + (r.miss ? `，對不到 ${r.miss}` : ''));
});
let NOTE_T = null;
const noteSaveSoon = () => { clearTimeout(NOTE_T); NOTE_T = setTimeout(() => { NOTE_T = null; saveNotes(); }, 500); };
const newItem = t => ({id: NOTE_ID(), t: t || '', done: false, ts: Date.now()});
/* the empty line at the end becomes a real item (no redraw: a tap on another control must not be swallowed) */
function commitNew() {
  const p = P && P[NOTE_I], n = $('#npnew');
  if (!p || !n) return null;
  const t = n.value.trim();
  if (!t) return null;
  const it = newItem(t.slice(0, 200));
  putNote(p.chart, {items: noteItems(p.chart).concat([it])});
  n.value = '';
  return it;
}
function noteEdit(fn) { const p = P && P[NOTE_I]; if (!p) return; putNote(p.chart, {items: fn(noteItems(p.chart))}); }
function toggleNoteItem(id) { commitNew(); noteEdit(L => L.map(x => x.id === id ? Object.assign({}, x, {done: !x.done, dt: x.done ? null : Date.now()}) : x)); drawNote(); }
function delNoteItem(id) { noteEdit(L => L.filter(x => x.id !== id)); drawNote(); }
/* tap the top bar (page title row / patient or notepad nav bar) = scroll the visible page back to its top.
   (iOS does not pass a status-bar tap to the page, so the top bar is the tap target instead) */
function scrollTopActive() {
  const dt = $('#detail');
  const sc = dt.style.display === 'block' ? dt : null;
  if (sc) sc.scrollTo({top: 0, behavior: 'smooth'}); else window.scrollTo({top: 0, behavior: 'smooth'});
}
document.addEventListener('click', e => {
  if (e.target.closest('button,input,textarea,select,a')) return;   // buttons keep their own behaviour
  if (e.target.closest('.hd, .nav')) scrollTopActive();
});
$('#npd').addEventListener('input', e => {
  const t = e.target, p = P && P[NOTE_I];
  if (!p || !t.classList.contains('ni') || !t.dataset.id) return;
  const it = noteItems(p.chart).find(x => x.id === t.dataset.id);
  if (it) { it.t = t.value.slice(0, 200); noteSaveSoon(); }
});
$('#npd').addEventListener('keydown', e => {
  const t = e.target, p = P && P[NOTE_I];
  if (!p || !t.classList.contains('ni')) return;
  const id = t.dataset.id;
  if (e.key === 'Enter') {
    e.preventDefault();
    if (!id) { const it = commitNew(); if (it) drawNote(''); else t.blur(); return; }
    if (!t.value.trim()) { t.blur(); return; }
    const L = noteItems(p.chart).slice(), at = L.findIndex(x => x.id === id), nx = newItem('');
    L.splice(at + 1, 0, nx); putNote(p.chart, {items: L}); drawNote(nx.id);
  } else if (e.key === 'Backspace' && id && t.value === '') {
    e.preventDefault();
    const L = noteItems(p.chart).filter(x => !x.done), at = L.findIndex(x => x.id === id);
    delNoteItem(id);
    drawNote(at > 0 ? L[at - 1].id : '');
  }
});
$('#npd').addEventListener('focusout', e => {       // an item left empty is dropped (no redraw: the next tap must work)
  const t = e.target, p = P && P[NOTE_I];
  if (!p || !t.classList || !t.classList.contains('ni') || !t.dataset.id || t.value.trim()) return;
  putNote(p.chart, {items: noteItems(p.chart).filter(x => x.id !== t.dataset.id)});
  const li = t.closest('li'); if (li) li.remove();
});
$('#npd').addEventListener('click', e => {
  const tg = e.target.closest('[data-ntoggle]'); if (tg) { toggleNoteItem(tg.dataset.ntoggle); return; }
  const dl = e.target.closest('[data-ndel]'); if (dl) delNoteItem(dl.dataset.ndel);
});
$('#npbar').addEventListener('click', e => {
  const t = e.target;
  if (t.id === 'rec') { commitNew(); toggleRec(); return; }
  const pl = t.closest('[data-play]'); if (pl) { playRec(pl.dataset.play); return; }
  const ad = t.closest('[data-adel]'); if (ad) delRec(ad.dataset.adel);
});

/* recording: MediaRecorder; the blob is sealed before it is stored, and dropped when the session was locked meanwhile */
async function toggleRec() {
  if (REC) { try { REC.stop(); } catch (e) { /* ignore */ } return; }
  const p = P && P[NOTE_I];
  if (!p) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') { toast('此瀏覽器不支援錄音'); return; }
  const session = SESSION, chart = p.chart;
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({audio: true}); }
  catch (e) { toast('無法使用麥克風（請在設定允許）'); return; }
  if (session !== SESSION) { stream.getTracks().forEach(t => t.stop()); return; }
  const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find(m => MediaRecorder.isTypeSupported(m)) || '';
  let rec;
  try { rec = new MediaRecorder(stream, mime ? {mimeType: mime} : {}); }
  catch (e) { stream.getTracks().forEach(t => t.stop()); toast('無法開始錄音'); return; }
  RECCHUNKS = []; RECT0 = Date.now(); REC = rec;
  rec.ondataavailable = e => { if (e.data && e.data.size) RECCHUNKS.push(e.data); };
  rec.onstop = () => {
    stream.getTracks().forEach(t => t.stop());
    const type = rec.mimeType || mime || 'audio/webm', chunks = RECCHUNKS, secs = Math.max(1, Math.round((Date.now() - RECT0) / 1000));
    REC = null; RECCHUNKS = [];
    if (NOTE_I >= 0) drawBar();
    if (session === SESSION && chunks.length) saveRecording(session, chart, new Blob(chunks, {type: type}), secs, type);
  };
  rec.start(1000);
  drawBar();
}
async function saveRecording(session, chart, blob, secs, type) {
  const k = checksKey();
  if (!k) return;
  const id = NOTE_ID();
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const box = sealBytes(k.ikm, bytes, NOTE_INFO);
    bytes.fill(0);
    box.mode = k.mode; box.p = k.p; box.mime = type;
    if (session !== SESSION) return;                    // locked while encrypting: nothing is kept
    await saveBlob(box, 'audio:' + id);
    if (session !== SESSION) { try { await removeBlob('audio:' + id); } catch (e) { /* ignore */ } return; }
    putNote(chart, {audio: noteAudio(chart).concat([{id: id, ts: Date.now(), s: secs, mime: type}])});
  } catch (e) { toast('錄音儲存失敗'); return; }
  if (NOTE_I >= 0) drawBar();
}
async function playRec(id) {
  let box = null;
  try { box = await loadBlob('audio:' + id); } catch (e) { box = null; }
  const ikm = !box ? null : box.mode === 'x' ? (KEYS && own(KEYS, box.p) ? KEYS[box.p] : null) : KEK;
  const pt = openBytes(ikm, box, NOTE_INFO);
  if (!pt) { toast('無法開啟這段錄音'); return; }
  const url = URL.createObjectURL(new Blob([pt], {type: box.mime || 'audio/webm'}));
  pt.fill(0);
  if (AUDIO) AUDIO.pause();
  if (AUDIO_URL) URL.revokeObjectURL(AUDIO_URL);
  AUDIO_URL = url;
  AUDIO = new Audio(url);
  const revoke = () => { if (AUDIO_URL === url) { URL.revokeObjectURL(url); AUDIO_URL = null; } };
  AUDIO.onended = revoke;
  AUDIO.play().catch(() => { revoke(); toast('播放失敗'); });
}
async function delRec(id) {
  if (!await ask('刪除這段錄音？')) return;
  const p = P && P[NOTE_I];
  if (!p) return;
  putNote(p.chart, {audio: noteAudio(p.chart).filter(a => a.id !== id)});
  try { await removeBlob('audio:' + id); } catch (e) { /* ignore */ }
  drawBar();
}

/* ================= boot ================= */
async function boot() {
  requestPersist();
  if ('serviceWorker' in navigator && !LOCAL) navigator.serviceWorker.register('sw.js').catch(() => {});
  try { REG = await loadReg(); } catch (e) { REG = null; }
  try { BLOB = await loadBlob(); } catch (e) { BLOB = null; NOTE = '無法讀取本機儲存'; }
  if (BLOB && BLOB.v !== 3) BLOB = null;                 // an old v2 blob from before the passkey update
  if (!REG || (REG.state !== 'pending' && REG.state !== 'ok')) { showSetup(); return; }
  if (REG.state === 'pending') { showPending(); return; }
  if (BLOB) { showLogin(); syncData(); return; }
  if (navigator.onLine === false) { showBoot('尚無資料，請連 4G 開啟以下載', true); return; }
  showBoot('下載資料中…');
  await syncData();
  if (BLOB) showLogin(); else showBoot('尚無資料，請連 4G 開啟以下載' + (NOTE ? '（' + NOTE + '）' : '') + (AUTH_BAD ? '。' + AUTH_MSG : ''), true);
}
boot();
