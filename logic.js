/* Notes PWA - pure logic (no DOM): priority items, check-state helpers, banner priority.
 * Thresholds follow docs/ui-redesign/spec.md 5.1. Exposes window.LG (and the same names as globals, classic script).
 * Data facts (verified against booklet_app / booklet): p.labs[].v are strings - WBC/ANC per uL, PLT like "18k",
 * others raw and possibly prefixed "<" / ">"; p.ser rows are [t, TP, HR, RR, SBP, DBP, SpO2], oldest first, any field null. */
(function (G) {
  'use strict';

  /* v81 優先 groups, in display order. 今日待辦 (auto to-dos + hand-written ones) and 今日未讀報告 are blocks of their own
   * above these; Bundle care reminders are to-dos, not a group. */
  const GROUPS = [{g: 3, name: '抗生素需調整'}, {g: 4, name: 'VITAL SIGNS'}, {g: 5, name: 'AKI'}, {g: 6, name: '洗腎患者'},
                  {g: 7, name: '其他異常'}];

  /* number from a lab string: drop a leading "<" / ">" and a trailing "k"; null when it is not a finite number */
  function parseNum(s) {
    if (s == null) return null;
    const t = String(s).trim().replace(/^[<>]\s*/, '').replace(/k$/i, '');
    if (t === '') return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  }
  const finite = v => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };

  /* latest non-null value of series column col (1 = TP ... 6 = SpO2) */
  function lastOf(ser, col) {
    if (!Array.isArray(ser)) return null;
    for (let i = ser.length - 1; i >= 0; i--) {
      const row = ser[i];
      const n = Array.isArray(row) ? finite(row[col]) : null;
      if (n != null) return n;
    }
    return null;
  }
  function labNum(p, label) {
    if (!Array.isArray(p.labs)) return null;
    const l = p.labs.find(x => x && typeof x === 'object' && x.l === label);
    return l ? parseNum(l.v) : null;
  }
  /* first positive culture entry; a no-growth ("neg") or mixed-flora ("mix") report never counts as positive */
  function firstPos(p) {
    if (!p.micro || typeof p.micro !== 'object') return null;
    for (const rows of Object.values(p.micro)) {
      if (!Array.isArray(rows)) continue;
      const r = rows.find(x => x && typeof x === 'object' && culState(x) === 'pos');
      if (r) return r;
    }
    return null;
  }
  /* ---- v66 culture entries: {i, t, pos, n} plus optional o (organisms), s (AST per organism number), neg, mix ---- */
  const str = v => String(v == null ? '' : v).trim();
  const orgList = r => (r && Array.isArray(r.o) ? r.o : []).filter(o => o && typeof o === 'object' && str(o.name));
  /* 'run' (pending) | 'neg' (no growth) | 'mix' (mixed / normal flora) | 'pos' | 'done' (reported, not positive) */
  function culState(r) {
    if (!r || typeof r !== 'object') return 'run';
    if (r.neg === true) return 'neg';
    if (r.mix === true) return 'mix';
    if (r.pos === true) return 'pos';
    const t = str(r.t);
    if (!t || t === '執行中') return orgList(r).length ? 'pos' : 'run';
    return orgList(r).length ? 'pos' : 'done';
  }
  const SIR = v => { const s = str(v).toUpperCase(); return s === 'S' || s === 'I' || s === 'R' ? s : ''; };
  /* organisms with their AST rows: [{n: '1', name, q, ast: [[antibiotic, 'S'|'I'|'R'|'', mic]]}], in organism order;
   * AST rows for a number with no organism entry are kept under "#n" so nothing reported is dropped */
  function microOrgs(r) {
    const out = [], byN = new Map();
    orgList(r).forEach((o, k) => {
      const n = str(o.n) || String(k + 1);
      if (byN.has(n)) return;
      const e = {n: n, name: str(o.name), q: str(o.q), ast: []};
      byN.set(n, e); out.push(e);
    });
    const s = r && r.s && typeof r.s === 'object' && !Array.isArray(r.s) ? r.s : {};
    Object.keys(s).forEach(n => {
      const rows = (Array.isArray(s[n]) ? s[n] : []).filter(x => Array.isArray(x) && str(x[0]))
        .map(x => [str(x[0]), SIR(x[1]), str(x[2])]);
      if (!rows.length) return;
      let e = byN.get(str(n));
      if (!e) { e = {n: str(n), name: '#' + str(n), q: '', ast: []}; byN.set(e.n, e); out.push(e); }
      e.ast = e.ast.concat(rows);
    });
    return out;
  }
  const escH = s => String(s == null ? '' : s).replace(/[‪-‮⁦-⁩]/g, '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  /* compact AST table of one microOrgs() organism: antibiotic | S/I/R (class R red, I amber, S plain) | MIC (small) */
  function astHtml(o) {
    if (!o || !Array.isArray(o.ast) || !o.ast.length) return '';
    /* the S/I/R value lands in a class attribute: only S / I / R survive, even when the caller skipped microOrgs() */
    const rows = o.ast.filter(Array.isArray).map(a => [a[0], SIR(a[1]), a[2]]).map(a => `<tr><td>${escH(a[0])}</td><td class="v${a[1] ? ' ' + a[1] : ''}">${escH(a[1])}</td><td>${a[2] ? `<small>${escH(a[2])}</small>` : ''}</td></tr>`).join('');
    return `<table class="ast"><caption>${escH(o.n)}. ${escH(o.name)}${o.q ? ` <small>${escH(o.q)}</small>` : ''}</caption>${rows}</table>`;
  }

  /* latest row that has an SBP: [sbp, dbp|null] */
  function lastBP(ser) {
    if (!Array.isArray(ser)) return null;
    for (let i = ser.length - 1; i >= 0; i--) { const r = ser[i]; const sb = Array.isArray(r) ? finite(r[4]) : null; if (sb != null) return [sb, finite(r[5])]; }
    return null;
  };
  const mapOf = bp => bp && bp[1] != null ? Math.round((bp[0] + 2 * bp[1]) / 3) : null;
  const isNF = p => { const t = lastOf(p.ser, 1), a = labNum(p, 'ANC'); return t != null && t >= 38.0 && a != null && a < 500; };
  /* rule table, in display order within a patient: {key, g, help (one line for the 「優先門檻」 sheet), f(patient) -> text | null} */
  const RULES = [
    {key: 'ABX', g: 3, help: '目前抗生素在 7 天內培養藥敏為 R / I', f: p => {
      const a = (Array.isArray(p.abxw) ? p.abxw : []).filter(x => x && typeof x === 'object');
      return a.length ? a.map(x => `${str(x.d).split(' ')[0]} ${SIR(x.r)}（${str(x.o)}）`).join('；') : null; }},
    {key: 'BP', g: 4, help: 'SBP < 90 或 MAP < 65', f: p => { const bp = lastBP(p.ser), m = mapOf(bp);
      if (!bp) return null; if (bp[0] < 90) return `SBP ${bp[0]}`; return m != null && m < 65 ? `MAP ${m}` : null; }},
    {key: 'SpO2', g: 4, help: 'SpO₂ < 90', f: p => { const n = lastOf(p.ser, 6); return n != null && n < 90 ? `SpO₂ ${n}%` : null; }},
    {key: 'RR', g: 4, help: 'RR > 25', f: p => { const n = lastOf(p.ser, 3); return n != null && n > 25 ? `RR ${n}` : null; }},
    {key: 'NF', g: 4, help: 'Neutropenic fever：T ≥ 38 且 ANC < 500', f: p => isNF(p) ? `NF T ${lastOf(p.ser, 1).toFixed(1)} / ANC ${labNum(p, 'ANC')}` : null},
    {key: 'T', g: 4, help: '其他發燒 T ≥ 38.0', f: p => { const n = lastOf(p.ser, 1); return n != null && n >= 38.0 && !isNF(p) ? `T ${n.toFixed(1)}` : null; }},
    {key: 'UO', g: 4, help: '連續 3 天 UO < 500 mL/day', f: p => { const u = Array.isArray(p.uo3) ? p.uo3.map(finite) : [];
      return u.length === 3 && u.every(v => v != null && v < 500) ? `UO ${u.join('/')} mL ×3天` : null; }},
    {key: 'BW', g: 4, help: '體重比入院 ± 3 kg', f: p => { const w = p.wadm && typeof p.wadm === 'object' ? p.wadm : null;
      const a = w ? finite(w.kg) : null, n = w ? finite(w.now) : null; if (a == null || n == null) return null;
      const d = Math.round((n - a) * 10) / 10; return Math.abs(d) >= 3 ? `BW ${d > 0 ? '+' : ''}${d} kg（入院 ${a}）` : null; }},
    {key: 'AKI', g: 5, help: 'AKI（KDIGO：48h 內 Cre ↑≥0.3，或 ≥1.5× 7 天內最低）', f: p => str(p.aki) || null},
    {key: 'Cre', g: 5, help: 'Cre > 3', f: p => { const n = labNum(p, 'Cre'); return n != null && n > 3 ? `Cre ${n}` : null; }},
    {key: 'HD', g: 6, help: '洗腎患者（14 天內有透析紀錄）', f: p => { const h = p.hd && typeof p.hd === 'object' ? p.hd : null; if (!h) return null;
      return [`${str(h.mode) || 'HD'} ${str(h.last).slice(5).replace('-', '/')}`.trim(), finite(h.dw) ? `DW ${finite(h.dw)} kg` : '', str(h.acc)].filter(Boolean).join(' · '); }},
    {key: 'ANC', g: 7, help: 'ANC < 500（未發燒）', f: p => { const n = labNum(p, 'ANC'); return n != null && n < 500 && !isNF(p) ? `ANC ${n}` : null; }},
    {key: 'CX', g: 7, help: '培養：7 天內有陽性', f: p => { const r = firstPos(p); if (!r) return null; const o = orgList(r);
      return ('Cx+ ' + (o.length ? str(o[0].name) : String(r.t == null ? '' : r.t)).slice(0, 20)).trimEnd(); }},
    {key: 'HR', g: 7, help: 'HR > 130', f: p => { const n = lastOf(p.ser, 2); return n != null && n > 130 ? `HR ${n}` : null; }},
    {key: 'K', g: 7, help: 'K < 3.0 或 > 6.0', f: p => { const n = labNum(p, 'K'); return n != null && (n < 3.0 || n > 6.0) ? `K ${n}` : null; }},
    {key: 'Na', g: 7, help: 'Na < 125 或 > 155', f: p => { const n = labNum(p, 'Na'); return n != null && (n < 125 || n > 155) ? `Na ${n}` : null; }},
    {key: 'Ca', g: 7, help: 'Ca > 12', f: p => { const n = labNum(p, 'Ca'); return n != null && n > 12 ? `Ca ${n}` : null; }},
    {key: 'PLT', g: 7, help: 'PLT < 20k', f: p => { const n = labNum(p, 'PLT'); return n != null && n < 20 ? `PLT ${Math.round(n)}k` : null; }},
    {key: 'Hb', g: 7, help: 'Hb < 7', f: p => { const n = labNum(p, 'Hb'); return n != null && n < 7 ? `Hb ${n}` : null; }},
    {key: 'WBC', g: 7, help: 'WBC > 50k', f: p => { const n = labNum(p, 'WBC'); return n != null && n > 50000 ? `WBC ${(n / 1000).toFixed(1)}k` : null; }},
    {key: 'INR', g: 7, help: 'INR > 3', f: p => { const n = labNum(p, 'INR'); return n != null && n > 3 ? `INR ${n}` : null; }},
    {key: 'CRIT', g: 7, help: '病危（CRIT）', f: p => p.crit ? 'CRIT' : null},
    {key: 'NEW', g: 7, help: '新項目（NEW）', f: p => p.new ? 'NEW' : null},
  ];
  /* auto 今日待辦 from the relay (p.todo = [{id, s}]: Bundle care over its limit, IV antibiotic without an ID consult) */
  function todoItems(P) {
    const out = [], seen = new Set();
    (Array.isArray(P) ? P : []).forEach((p, pi) => {
      if (!p || typeof p !== 'object' || !Array.isArray(p.todo)) return;
      p.todo.forEach(t => {
        if (!t || typeof t !== 'object' || !str(t.id) || !str(t.s)) return;
        let id = `todo|${str(p.chart)}|${str(t.id)}`;
        if (seen.has(id)) id += '#' + pi;
        seen.add(id);
        out.push({id: id, pi: pi, txt: str(t.s)});
      });
    });
    out.sort((a, b) => cmpWard(P[a.pi], P[b.pi]) || a.pi - b.pi);
    return out;
  }
  /* v81 daily reset: a tick made before local midnight (or with no recorded time) is dropped; ct = {id: ms} */
  function dailyChecks(list, ct, nowMs) {
    const t0 = new Date(nowMs); t0.setHours(0, 0, 0, 0);
    return (Array.isArray(list) ? list : []).filter(id => Number((ct || {})[id]) >= t0.getTime());
  }
  /* v81 special-handoff auto-append: lines from the PC (spx) and identity tags (idt) that this phone has not appended before.
   * sp = the hand-written text, spm = lines already appended once (never re-added, even when deleted) -> {sp, spm, added} */
  function mergeSp(sp, spm, spx, idt) {
    const done = new Set(Array.isArray(spm) ? spm.map(String) : []), have = String(sp == null ? '' : sp);
    const lines = String(spx == null ? '' : spx).split(/\r?\n/).map(x => x.trim()).filter(Boolean)
      .concat((Array.isArray(idt) ? idt : []).map(x => str(x)).filter(Boolean));
    const add = [];
    lines.forEach(l => { if (done.has(l)) return; done.add(l); if (!have.split('\n').some(x => x.trim() === l)) add.push(l); });
    const text = add.length ? (have.replace(/\s+$/, '') ? have.replace(/\s+$/, '') + '\n' : '') + add.join('\n') : have;
    return {sp: text, spm: Array.from(done), added: add.length};
  }
  /* the thresholds as text for the 「優先門檻」 sheet: [{g, name, lines}], generated from the rule table above */
  const priorityHelp = () => GROUPS.map(g => ({g: g.g, name: g.name, lines: RULES.filter(r => r.g === g.g).map(r => r.help)}));

  /* every critical item of every patient, one per row: sorted by group, then bed (string), then patient, then rule order */
  function priorityItems(P) {
    const out = [];
    (Array.isArray(P) ? P : []).forEach((p, pi) => {
      if (!p || typeof p !== 'object') return;
      RULES.forEach((r, ri) => {
        const txt = r.f(p);
        if (txt != null) out.push({g: r.g, key: r.key, id: `${p.chart}|${r.key}|${txt}`, pi: pi, txt: txt, _ri: ri});
      });
    });
    out.sort((a, b) => a.g - b.g || cmpWard(P[a.pi], P[b.pi]) || a.pi - b.pi || a._ri - b._ri);
    const seen = new Set();                                  // two patients sharing (or lacking) a chart number must not share tick ids
    out.forEach(it => { delete it._ri; if (seen.has(it.id)) it.id += '#' + it.pi; seen.add(it.id); });
    return out;
  }
  /* ---- v60 總值 mode: night alerts. Same thresholds as relay_night.py (keep both in step). A value counts only when its
   * reading is within NIGHT_H hours of the data time; for vitals the newest reading of each column decides. ---- */
  const NIGHT_H = 24;
  const NIGHT_RULES = [
    {key: 'T', g: 1, col: 1, help: 'T ≥ 38.0', t: v => v >= 38.0, x: v => `T ${v.toFixed(1)}`},
    {key: 'SBP', g: 1, col: 4, help: 'SBP < 90', t: v => v < 90, x: v => `SBP ${v}`},
    {key: 'HR', g: 1, col: 2, help: 'HR > 130', t: v => v > 130, x: v => `HR ${v}`},
    {key: 'RR', g: 1, col: 3, help: 'RR > 30', t: v => v > 30, x: v => `RR ${v}`},
    {key: 'SpO2', g: 1, col: 6, help: 'SpO₂ < 90', t: v => v < 90, x: v => `SpO₂ ${v}%`},
    {key: 'pH', g: 1, lab: 'pH', help: 'pH < 7.2', t: v => v < 7.2, x: v => `pH ${v}`},
    {key: 'Lactate', g: 1, lab: 'Lactate', help: 'Lactate > 20 mg/dL', t: v => v > 20, x: v => `Lactate ${v}`},
    {key: 'Cre', g: 4, lab: 'Cre', help: 'Cre > 3', t: v => v > 3, x: v => `Cre ${v}`},
  ];
  /* "YYYY-MM-DD HH:MM" -> ms on the payload's UTC-naive time base, or null */
  function stampNaiveMs(stamp) {
    const m = typeof stamp === 'string' && /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(stamp);
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
  }
  function nightVital(ser, col, since) {
    if (!Array.isArray(ser)) return null;
    for (let i = ser.length - 1; i >= 0; i--) {
      const r = ser[i];
      if (!Array.isArray(r)) continue;
      const v = finite(r[col]);
      if (v == null) continue;
      const t = finite(r[0]);
      return t != null && t >= since ? v : null;
    }
    return null;
  }
  function nightLab(p, label, since) {
    const e = p.labh && typeof p.labh === 'object' ? p.labh[label] : null;
    if (!Array.isArray(e) || !Array.isArray(e[1])) return null;
    let t = finite(e[0]); if (t == null) return null;
    let last = null;
    e[1].forEach(r => { if (!Array.isArray(r)) return; const dt = finite(r[0]), v = finite(r[1]); if (dt == null || v == null) return; t += dt; last = [t * 60000, v]; });
    return last && last[0] >= since ? last[1] : null;
  }
  /* {pi: [{g, key, txt}]} for every patient with a night alert; stamp = the data time ("YYYY-MM-DD HH:MM") */
  function nightItems(P, stamp) {
    const now = stampNaiveMs(stamp), out = {};
    if (now == null) return out;
    const since = now - NIGHT_H * 3600e3;
    (Array.isArray(P) ? P : []).forEach((p, pi) => {
      if (!p || typeof p !== 'object') return;
      NIGHT_RULES.forEach(r => {
        const v = r.lab ? nightLab(p, r.lab, since) : nightVital(p.ser, r.col, since);
        if (v != null && r.t(v)) (out[pi] = out[pi] || []).push({g: r.g, key: r.key, txt: r.x(v)});
      });
    });
    return out;
  }
  const nightHelp = () => NIGHT_RULES.map(r => r.help);

  /* ---- search terms: "/" (or full-width ／) separates alternatives; spaces are ignored; lower case ---- */
  const splitTerms = q => String(q == null ? '' : q).replace(/\s+/g, '').toLowerCase().split(/[\/／]/).filter(Boolean);
  const matchAny = (hay, terms) => !terms.length || terms.some(t => hay.includes(t));
  /* attending terms: a stamp number matches p.dr exactly (any case); a name of 2+ characters matches inside p.vs */
  const drMatch = (p, terms) => {
    const dr = String(p && p.dr != null ? p.dr : '').replace(/\s+/g, '').toLowerCase(), vs = String(p && p.vs != null ? p.vs : '').replace(/\s+/g, '').toLowerCase();
    return terms.some(t => (dr && dr === t) || (t.length >= 2 && vs && vs.includes(t)));
  };
  /* ---- v66 one search field: a term shaped like an attending stamp (4 digits + 1 letter, e.g. 1234A) matches p.dr exactly;
   * every other term is a substring of bed + chart + name + dept + attending name + stamp ---- */
  const STAMP_RE = /^\d{4}[a-z]$/i;
  const isStamp = t => STAMP_RE.test(String(t == null ? '' : t).trim());
  const low = v => String(v == null ? '' : v).replace(/\s+/g, '').toLowerCase();
  const consSearchText = p => (Array.isArray(p && p.cons_info) ? p.cons_info : [])
    .filter(c => c && typeof c === 'object')
    .map(c => low(c.vs) + low(c.dr) + low(c.from) + low(c.sec) + low(c.reason)).join('');
  const searchHay = p => low(p.bed) + low(p.chart) + low(p.name) + low(p.dept) + low(p.vs) + low(p.dr) + consSearchText(p);
  function searchMatch(p, terms) {
    if (!p || typeof p !== 'object') return false;
    if (!terms || !terms.length) return true;
    const hay = searchHay(p), dr = low(p.dr);
    const cdr = (Array.isArray(p.cons_info) ? p.cons_info : []).map(c => low(c && c.dr)).filter(Boolean);
    return terms.some(t => isStamp(t) ? ((!!dr && dr === low(t)) || cdr.includes(low(t))) : hay.includes(low(t)));
  }

  /* ---- v66/v68 modes: im = 內科總值 (every record), second = 次專科二線 (MO/HEMA, one zone), lite = 平日 Lite (MO/HEMA of
   * the ticked attendings + unreplied consults linked to the ticked attendings), consult = 會診 (unreplied consults). ---- */
  const MODE_IDS = ['im', 'second', 'lite', 'consult'];
  const UNASSIGNED_KEY = '__CONS_UNASSIGNED__';
  /* stored value -> mode id; v60 values: night -> im, second -> second, plain -> '' (= nothing chosen yet, show the picker) */
  const migrateMode = v => v === 'night' ? 'im' : MODE_IDS.includes(v) ? v : '';
  const isMH = p => !!p && typeof p === 'object' && /^(MO|HEMA)$/i.test(String(p.dept == null ? '' : p.dept).trim());
  /* attending key: stamp, else the name ('' when neither is filled) */
  const drKey = p => String((p && (p.dr || p.vs)) || '').trim();
  /* map MO/HEMA attending name -> canonical drKey so consults carrying only a VS name join that VS's Lite group */
  function vsKeyMap(P) {
    const m = new Map();
    (Array.isArray(P) ? P : []).forEach(p => {
      if (!isMH(p)) return;
      const vs = str(p.vs), k = drKey(p);
      if (vs && k && !m.has(vs)) m.set(vs, k);
    });
    return m;
  }
  function consAttendingKey(c, map) {
    if (!c || typeof c !== 'object') return UNASSIGNED_KEY;
    const dr = str(c.dr), vs = str(c.vs);
    if (dr) return dr;
    if (vs) return (map && map.get(vs)) || vs;
    return UNASSIGNED_KEY;
  }
  /* consult entries belonging to record p (from p.cons_info or matched by chart in payload cons) */
  function consForPatient(p, cons) {
    if (!p || typeof p !== 'object') return [];
    if (Array.isArray(p.cons_info) && p.cons_info.length) return p.cons_info.filter(c => c && typeof c === 'object');
    const ch = str(p.chart);
    if (!ch || !Array.isArray(cons) || !cons.length) return [];
    const out = [];
    cons.forEach(c => {
      if (c && typeof c === 'object') { if (str(c.chart) === ch) out.push(c); }
      else if (str(c) === ch) out.push({chart: ch, sec: '', vs: '', dr: '', from: '', reason: ''});
    });
    return out;
  }
  /* charts named in payload "cons" (items {chart, ...}; a bare string is accepted too) */
  function consCharts(cons) {
    const s = new Set();
    (Array.isArray(cons) ? cons : []).forEach(c => { const ch = c && typeof c === 'object' ? c.chart : c; if (ch != null && String(ch).trim()) s.add(String(ch).trim()); });
    return s;
  }
  /* group key for record p in Lite mode: own MO/HEMA attending if ticked, else first ticked consult attending key */
  function liteGroupKey(p, ticks, cons, map) {
    const tk = ticks instanceof Set ? ticks : new Set(Array.isArray(ticks) ? ticks.map(String) : []);
    if (isMH(p) && tk.has(drKey(p))) return drKey(p);
    const hit = consForPatient(p, cons).find(c => tk.has(consAttendingKey(c, map)));
    return hit ? consAttendingKey(hit, map) : drKey(p);
  }
  /* indexes of P in the mode's set (P order). o = {zone: zone word, ticks: attending keys, cons: payload cons,
   * searching: a query is typed (mode second then covers both zones)} */
  function modeIdx(P, mode, o) {
    o = o || {};
    const ticks = new Set(Array.isArray(o.ticks) ? o.ticks.map(String) : o.ticks instanceof Set ? Array.from(o.ticks, String) : []);
    const charts = mode === 'consult' ? consCharts(o.cons) : null;
    const map = mode === 'lite' ? vsKeyMap(P) : null;
    const out = [];
    (Array.isArray(P) ? P : []).forEach((p, i) => {
      if (!p || typeof p !== 'object') return;
      let ok;
      if (mode === 'second') ok = isMH(p) && (!!o.searching || (!!o.zone && p.zone === o.zone));
      else if (mode === 'lite') ok = (isMH(p) && ticks.has(drKey(p))) || (ticks.size > 0 && consForPatient(p, o.cons).some(c => ticks.has(consAttendingKey(c, map))));
      else if (mode === 'consult') ok = charts.has(String(p.chart == null ? '' : p.chart).trim()) || consForPatient(p, null).length > 0;
      else ok = true;
      if (ok) out.push(i);
    });
    return out;
  }
  /* distinct attendings of the MO/HEMA records (+ consulted attendings when cons is passed) for the Lite tick list:
   * [{key, name, dr, n, cn?}] sorted by name, then key. Keeps exact {key, dr, n, name} shape when cons is omitted. */
  function attendingList(P, cons) {
    const by = new Map(), withCons = Array.isArray(cons);
    (Array.isArray(P) ? P : []).forEach(p => {
      if (!isMH(p)) return;
      const k = drKey(p), nm = String(p.vs || '').trim() || String(p.dr || '').trim() || '（未填主治）';
      const e = by.get(k) || {key: k, dr: String(p.dr || '').trim(), n: 0, cn: 0, names: {}, cseen: new Set()};
      e.n++; e.names[nm] = (e.names[nm] || 0) + 1; if (!e.dr && p.dr) e.dr = String(p.dr).trim();
      by.set(k, e);
    });
    if (withCons && cons.length) {
      const map = vsKeyMap(P);
      cons.forEach(raw => {
        if (raw == null || raw === '') return;
        const c = typeof raw === 'object' ? raw : {chart: String(raw)};
        const ch = str(c.chart);
        if (!ch) return;
        const k = consAttendingKey(c, map);
        const nm = k === UNASSIGNED_KEY ? '未指定主治（科會診）' : (str(c.vs) || str(c.dr) || '未指定主治（科會診）');
        const e = by.get(k) || {key: k, dr: k === UNASSIGNED_KEY ? '' : str(c.dr), n: 0, cn: 0, names: {}, cseen: new Set()};
        if (!e.cseen.has(ch)) { e.cseen.add(ch); e.cn++; }
        if (!e.n) e.names[nm] = (e.names[nm] || 0) + 1;
        if (!e.dr && c.dr && k !== UNASSIGNED_KEY) e.dr = str(c.dr);
        by.set(k, e);
      });
    }
    return Array.from(by.values()).map(e => {
      const row = {key: e.key, dr: e.dr, n: e.n,
        name: Object.entries(e.names).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]};
      if (withCons) row.cn = e.cn;
      return row;
    }).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant') || a.key.localeCompare(b.key));
  }
  /* today's newly signed-off lab / culture / TM / imaging / pathology / CXR items across P, newest time first */
  function allNewReportItems(P) {
    const out = [], seen = new Set();
    (Array.isArray(P) ? P : []).forEach((p, pi) => {
      if (!p || typeof p !== 'object' || !Array.isArray(p.newr)) return;
      p.newr.forEach(r => {
        if (!r || typeof r !== 'object' || !str(r.id) || !str(r.s)) return;
        let id = `new|${str(p.chart)}|${str(r.id)}`;
        if (seen.has(id)) id += '#' + pi;
        seen.add(id);
        out.push({id: id, pi: pi, t: str(r.t), k: str(r.k), s: str(r.s), abn: !!r.abn});
      });
    });
    out.sort((a, b) => str(b.t).localeCompare(str(a.t)) || cmpWard(P[a.pi], P[b.pi]) || a.pi - b.pi);
    return out;
  }
  /* per-record fetch time "rt" (ISO minute, "T" or space) -> {txt: "11/28 09:05", old: older than the data stamp by 1 h+} */
  function rtInfo(rt, stamp) {
    const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(rt == null ? '' : rt));
    if (!m) return null;
    const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]), now = stampNaiveMs(stamp);
    return {txt: `${m[2]}/${m[3]} ${m[4]}:${m[5]}`, old: now != null && now - ms >= 3600e3};
  }

  /* series rows that can be drawn: arrays whose time is a finite number inside [t0, t1] */
  const cleanSer = (ser, t0, t1) => (Array.isArray(ser) ? ser : []).filter(r => Array.isArray(r) && finite(r[0]) != null && r[0] >= t0 && r[0] <= t1);
  /* "2026-11-22 13:00" -> "11/22 13:00"; anything else is returned as is ('' for null) */
  const shortStamp = s => { const m = /^\d{4}-(\d{2}-\d{2}) (\d{2}:\d{2})$/.exec(String(s == null ? '' : s)); return m ? m[1].replace('-', '/') + ' ' + m[2] : String(s == null ? '' : s); };

  /* check state = ids in the order they were ticked */
  const toggleId = (list, id) => list.includes(id) ? list.filter(x => x !== id) : list.concat([id]);
  function pruneChecks(list, items) {
    const live = new Set(items.map(i => i.id));
    return list.filter((id, i) => live.has(id) && list.indexOf(id) === i);
  }
  function splitItems(items, list) {
    const byId = new Map(items.map(i => [i.id, i]));
    const done = list.filter((id, i) => byId.has(id) && list.indexOf(id) === i).map(id => byId.get(id));
    const ticked = new Set(done.map(i => i.id));
    return {open: items.filter(i => !ticked.has(i.id)), done: done};
  }
  /* patient indexes in order of first appearance = prev/next order of the priority tab */
  const patientsInOrder = items => Array.from(new Set(items.map(i => i.pi)));
  /* group order: 0 = group A, 1 = group B, 2 = everything else.
     the number comes from the leading id "W106-05"; within a group the higher number comes first, then the suffix */
  const wardNo = p => { const m = /^\s*W?(\d+)/i.exec(String(p && p.bed != null ? p.bed : '')); return m ? +m[1] : 0; };
  const SECOND_BLD = [66, 76, 86, 96, 106, 116, 131];
  let ZI = '';   /* zone label of group A; set at runtime from the decrypted payload (setInner), never hard-coded here */
  const setInner = z => { ZI = String(z || ''); };
  const bldRank = p => { const w = wardNo(p); if (w >= 30 && w <= 39) return 1; if (SECOND_BLD.includes(w) || (ZI && p && p.zone === ZI)) return 0; return 2; };
  const cmpWard = (a, b) => bldRank(a) - bldRank(b) || wardNo(b) - wardNo(a) || String(a.bed == null ? '' : a.bed).localeCompare(String(b.bed == null ? '' : b.bed));

  /* normal ranges [lo, hi] for the mild-abnormal grey text of the 「全部」 list (display only, never a priority) */
  const NORMAL = {WBC: [4000, 11000], ANC: [1500, Infinity], Hb: [12, Infinity], PLT: [150, 450], Cre: [0, 1.3], BUN: [0, 20],
                  ALT: [0, 40], 'T-bil': [0, 1.2], INR: [0, 1.2], Na: [135, 145], K: [3.5, 5.1], Ca: [8.5, 10.5]};
  function labArrow(label, v) {
    const r = Object.prototype.hasOwnProperty.call(NORMAL, label) ? NORMAL[label] : null, n = parseNum(v);
    if (!r || n == null) return '';
    return n < r[0] ? '↓' : n > r[1] ? '↑' : '';
  }

  /* the five vital-sign strips of the patient page (spec 6.4): value range lo..hi, normal band, series column
   * (p.ser rows are [t, TP, HR, RR, SBP, DBP, SpO2]; BP draws SBP (col) to DBP (col + 1) as a vertical bar) */
  /* bad(row) = this reading crosses the 優先 threshold (v81: every such point gets a red dot, not only the latest) */
  const stripSpec = [
    {key: 'T', label: 'T', col: 1, lo: 35, hi: 41, bandLo: 36, bandHi: 37.7, bad: r => finite(r[1]) != null && r[1] >= 38.0},
    {key: 'HR', label: 'HR', col: 2, lo: 40, hi: 160, bandLo: 60, bandHi: 100, bad: r => finite(r[2]) != null && r[2] > 130},
    {key: 'BP', label: 'BP', col: 4, lo: 40, hi: 180, bandLo: 90, bandHi: 120,
     bad: r => { const sb = finite(r[4]); if (sb == null) return false; const m = mapOf([sb, finite(r[5])]); return sb < 90 || (m != null && m < 65); }},
    {key: 'SpO2', label: 'SpO₂', col: 6, lo: 80, hi: 100, bandLo: 94, bandHi: 100, bad: r => finite(r[6]) != null && r[6] < 90},
    {key: 'RR', label: 'RR', col: 3, lo: 8, hi: 36, bandLo: 12, bandHi: 20, bad: r => finite(r[3]) != null && r[3] > 25},
  ];
  /* y offset in a strip of height h: spec.hi at 0 (top), spec.lo at h; values outside are clamped, non-numbers sit at the bottom */
  function stripY(spec, v, h) {
    const n = finite(v);
    if (n == null) return h;
    return h - (Math.min(Math.max(n, spec.lo), spec.hi) - spec.lo) / (spec.hi - spec.lo) * h;
  }

  /* hours since stamp "YYYY-MM-DD HH:MM" (local time), or null */
  function stampAgeH(stamp, nowMs) {
    const m = typeof stamp === 'string' && /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(stamp);
    if (!m) return null;
    return (nowMs - new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime()) / 3600e3;
  }

  /* one banner at most, highest priority first */
  function pickBanner(c) {
    if (c.statusAgeH != null && c.statusAgeH >= 3) return {id: 'silent', text: `電腦已 ${Math.floor(c.statusAgeH)} 小時未回報`};
    if (c.stampAgeH != null && c.stampAgeH > 12) return {id: 'stale', text: '資料已超過 12 小時'};
    if (c.badStampIgnored) return {id: 'badstamp', text: '收到異常資料已忽略，請聯絡管理者'};
    if (c.newKeyUnopenable) return {id: 'reopen', text: '有新版資料，重新開啟以查看', action: 'reopen'};
    if (c.pending) return {id: 'pending', text: '已下載新資料，返回清單即更新'};
    return null;
  }

  const api = {todoItems, dailyChecks, mergeSp, mapOf, MODE_IDS, UNASSIGNED_KEY, migrateMode, isMH, drKey, vsKeyMap, consAttendingKey, consForPatient, consCharts, liteGroupKey, modeIdx, attendingList, allNewReportItems, isStamp, searchMatch, rtInfo, culState, microOrgs, astHtml,
               GROUPS, NIGHT_RULES, nightItems, nightHelp, stampNaiveMs, splitTerms, matchAny, drMatch, priorityHelp, cleanSer, shortStamp, priorityItems, toggleId, pruneChecks, splitItems, patientsInOrder, cmpWard, bldRank, setInner, labArrow, stripSpec, stripY, stampAgeH, pickBanner};
  Object.assign(G, api);
  G.LG = api;
})(self);
