(() => {
  const cfg = window.SB_CONFIG;
  const money = (v) => (v == null ? '—' : d3.format('$,.0f')(v));
  const int = (v) => (v == null ? '—' : d3.format(',')(v));
  const pct = (v) => (v == null ? '—' : d3.format('.0%')(v));
  const $ = (id) => document.getElementById(id);
  const PERIODS = [['this-month', 'This month'], ['last-month', 'Last month'], ['last-90', 'Last 90 days'], ['this-year', 'This year'], ['all', 'All time']];
  const state = { period: 'last-90', closer: '' };
  try { const s = JSON.parse(localStorage.getItem('sb-filters') || '{}'); Object.assign(state, s); } catch (e) { /* no storage */ }
  let calls = [], patterns = [], patMeta = null;

  // ---------- parsing ----------
  function parseCSV(text) {
    const grid = []; let row = [], field = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); grid.push(row); row = []; field = ''; }
      else field += c;
    }
    if (field !== '' || row.length) { row.push(field); grid.push(row); }
    return grid;
  }
  function isoDate(s) {
    s = (s || '').trim();
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
    if (m) return m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0');
    if (/^\d{5}(\.\d+)?$/.test(s)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86400000).toISOString().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    return null;
  }
  function toCalls(grid) {
    const head = grid.shift().map((h) => h.trim().toLowerCase());
    const col = (n) => head.findIndex((h) => h.startsWith(n));
    const ix = { date: col('date'), closer: col('closer'), setter: col('setter'), outcome: col('outcome'), cash: col('cash'), plan: col('plan') };
    const get = (r, k) => (ix[k] >= 0 && r[ix[k]] != null ? String(r[ix[k]]).trim() : '');
    return grid.filter((r) => r.some((x) => x.trim() !== '')).map((r) => {
      const outcome = get(r, 'outcome');
      const plan = get(r, 'plan').toLowerCase() === 'yes';
      const cash = Number(get(r, 'cash').replace(/[^0-9.]/g, '')) || 0;
      const type = plan ? 'Plan payment' : outcome === 'Taken - Closed' ? 'New close' : outcome === 'Deposit Collected' ? 'Deposit'
        : outcome === 'Taken - Not Closed' ? 'Not closed' : outcome === 'No Show' ? 'No show' : 'Other';
      const closed = type === 'New close' ? 1 : 0;
      return {
        date: isoDate(get(r, 'date')), closer: get(r, 'closer') || 'Unknown', setter: get(r, 'setter') || 'Unknown', type, cash,
        booked: type === 'Plan payment' || type === 'Other' ? 0 : 1,
        taken: ['New close', 'Deposit', 'Not closed'].includes(type) ? 1 : 0,
        closed, pif: closed && cash >= 3000 ? 1 : 0,
      };
    }).filter((r) => r.date);
  }

  // ---------- filters ----------
  function range(period) {
    const now = new Date(), pad = (n) => String(n).padStart(2, '0');
    const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    if (period === 'this-month') return [ymd(new Date(now.getFullYear(), now.getMonth(), 1)), '9999'];
    if (period === 'last-month') return [ymd(new Date(now.getFullYear(), now.getMonth() - 1, 1)), ymd(new Date(now.getFullYear(), now.getMonth(), 0))];
    if (period === 'last-90') return [ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 89)), '9999'];
    if (period === 'this-year') return [now.getFullYear() + '-01-01', '9999'];
    if (/^m:\d{4}-\d{2}$/.test(period)) return [period.slice(2) + '-01', period.slice(2) + '-31'];
    return ['0000', '9999'];
  }
  const monthLabel = (k) => d3.utcFormat('%B %Y')(new Date(k + '-01T00:00:00Z'));
  function periodLabel(p) {
    const f = PERIODS.find(([v]) => v === p);
    return f ? f[1].toLowerCase() : /^m:/.test(p) ? 'in ' + monthLabel(p.slice(2)) : 'last 90 days';
  }
  const byCloser = (rs) => rs.filter((r) => !state.closer || r.closer === state.closer);
  const inPeriod = (rs) => { const [a, b] = range(state.period); return rs.filter((r) => r.date >= a && r.date <= b); };

  // ---------- render helpers ----------
  function roll(rs) {
    const s = (k) => d3.sum(rs, (r) => r[k]);
    const booked = s('booked'), taken = s('taken'), closes = s('closed'), pif = s('pif'), cash = s('cash');
    return { booked, taken, closes, pif, cash, showRate: booked ? taken / booked : null, closeRate: taken ? closes / taken : null,
      pifRate: closes ? pif / closes : null, cashPerTaken: taken ? cash / taken : null };
  }
  function table(tbodyId, rows, cols, empty) {
    const tb = $(tbodyId);
    tb.replaceChildren();
    if (!rows.length) { const tr = tb.insertRow(); const td = tr.insertCell(); td.colSpan = cols.length; td.className = 'empty'; td.textContent = empty; return; }
    rows.forEach((r) => {
      const tr = tb.insertRow();
      if (r._total) tr.className = 'total';
      cols.forEach(([k, f]) => { tr.insertCell().textContent = f ? f(r[k]) : r[k]; });
    });
  }
  function groupRows(rs, key) {
    const g = d3.group(rs, (r) => r[key]);
    const rows = Array.from(g, ([k, v]) => ({ [key]: k, ...roll(v) })).sort((a, b) => b.cash - a.cash);
    if (rows.length > 1) rows.push({ [key]: 'Total', _total: true, ...roll(rs) });
    return rows;
  }
  function bars(id, items, emptyText) {
    const el = $(id); el.replaceChildren();
    if (!items.length) { el.textContent = emptyText; return; }
    const max = d3.max(items, (d) => d.n) || 1;
    items.forEach((d) => {
      const row = document.createElement('div'); row.className = 'sb-bar-row';
      const l = document.createElement('span'); l.textContent = d.label;
      const v = document.createElement('span'); v.className = 'sb-bar-val'; v.textContent = d.n + ' · ' + pct(d.share);
      const t = document.createElement('div'); t.className = 'sb-bar-track';
      const f = document.createElement('div'); f.className = 'sb-bar-fill'; f.style.width = (100 * d.n / max) + '%';
      t.append(f); row.append(l, v, t); el.append(row);
    });
  }
  const countBy = (rs, fn) => { const m = new Map(); rs.forEach((r) => [].concat(fn(r)).forEach((k) => m.set(k, (m.get(k) || 0) + 1))); return m; };
  const toItems = (m, denom) => Array.from(m, ([label, n]) => ({ label, n, share: denom ? n / denom : 0 })).sort((a, b) => b.n - a.n);

  function drawMonthly(rs) { drawMonthlyInto('monthly', rs, 'No EOCs on record.'); }
  function drawMonthlyInto(id, rs, emptyText) {
    const el = $(id); el.replaceChildren();
    const rows = Array.from(d3.rollup(rs, (v) => ({ cash: d3.sum(v, (r) => r.cash), closes: d3.sum(v, (r) => r.closed) }), (r) => r.date.slice(0, 7)),
      ([month, o]) => ({ month, ...o })).sort((a, b) => (a.month < b.month ? -1 : 1));
    if (!rows.length) { el.textContent = emptyText; return; }
    const w = el.clientWidth || 600, h = 230, ml = 52;
    const fmtM = (k) => d3.utcFormat('%b %y')(new Date(k + '-01T00:00:00Z'));
    const y = d3.scaleLinear().domain([0, d3.max(rows, (r) => r.cash) || 1]).nice().range([h - 26, 10]);
    const x = d3.scaleBand().domain(rows.map((r) => r.month)).range([ml, w - 4]).padding(0.25);
    const svg = d3.select(el).append('svg').attr('width', w).attr('height', h).attr('role', 'img')
      .attr('aria-label', 'Cash collected by month: ' + rows.map((r) => fmtM(r.month) + ' ' + money(r.cash)).join(', '));
    svg.append('g').attr('transform', `translate(${ml},0)`).call(d3.axisLeft(y).ticks(4).tickFormat(d3.format('$~s')).tickSize(-(w - ml - 4)))
      .call((g) => g.select('.domain').remove()).call((g) => g.selectAll('.tick line').attr('stroke-opacity', 0.6));
    const every = Math.ceil(rows.length / Math.max(1, Math.floor((w - ml) / 54)));
    svg.append('g').attr('transform', `translate(0,${h - 26})`).call(d3.axisBottom(x).tickSizeOuter(0).tickFormat((k, i) => (i % every ? '' : fmtM(k))));
    const tip = d3.select(el).append('div').attr('class', 'sb-tip').style('opacity', 0);
    svg.selectAll('rect.bar').data(rows).join('rect').attr('x', (r) => x(r.month)).attr('width', x.bandwidth())
      .attr('y', (r) => y(r.cash)).attr('height', (r) => Math.max(0, y(0) - y(r.cash))).attr('rx', 2).style('fill', 'var(--accent)')
      .on('pointerenter pointermove', (ev, r) => {
        const [px, py] = d3.pointer(ev, el);
        tip.style('opacity', 1).text(`${fmtM(r.month)}: ${money(r.cash)} · ${r.closes} closes`);
        const tw = tip.node().offsetWidth;
        tip.style('left', Math.min(Math.max(0, px - tw / 2), w - tw) + 'px').style('top', Math.max(0, py - 40) + 'px');
      }).on('pointerleave', () => tip.style('opacity', 0));
  }
  function drawMix(rs) {
    const el = $('mix'); el.replaceChildren();
    const closes = rs.filter((r) => r.closed), pif = closes.filter((r) => r.pif).length, total = closes.length;
    if (!total) { el.textContent = 'No new closes in this period.'; return; }
    const parts = [['Paid in full', pif, 'var(--accent)'], ['Plan or deposit', total - pif, 'var(--accent-soft)']];
    const w = el.clientWidth || 320, x = d3.scaleLinear().domain([0, total]).range([0, w]);
    const svg = d3.select(el).append('svg').attr('width', w).attr('height', 28).attr('role', 'img').attr('aria-label', parts.map((p) => p[0] + ': ' + p[1]).join(', '));
    let acc = 0; parts.forEach(([, n, c]) => { svg.append('rect').attr('x', x(acc)).attr('height', 28).attr('width', x(n)).style('fill', c); acc += n; });
    const lg = document.createElement('div'); lg.className = 'sb-legend';
    parts.forEach(([l, n, c]) => { const s = document.createElement('span'); const sw = document.createElement('span'); sw.className = 'sw'; sw.style.background = c; s.append(sw, `${l}: ${n} (${pct(n / total)})`); lg.append(s); });
    el.append(lg);
  }
  function drawPatterns() {
    const [a, b] = range(state.period);
    const rs = patterns.filter((r) => r.date >= a && r.date <= b && (!state.closer || r.closer === state.closer));
    const taken = rs.filter((r) => r.outcome !== 'No show');
    const lost = rs.filter((r) => r.outcome === 'Not closed');
    const paid = rs.filter((r) => r.outcome === 'Closed' || r.outcome === 'Deposit');
    $('pat-count').textContent = int(rs.length);
    $('pat-updated').textContent = patMeta || '—';
    const none = 'No recorded calls coded in this period.';
    bars('pat-motivation', toItems(countBy(taken, (r) => r.motivation), taken.length), none);
    bars('pat-ended', toItems(countBy(lost, (r) => r.endedBy), lost.length), none);
    bars('pat-objections', toItems(countBy(taken, (r) => r.objections || []), taken.length), none);
    bars('pat-payment', toItems(countBy(paid, (r) => r.payment || 'Unknown'), paid.length), none);
    const hm = new Map();
    taken.forEach((r) => { const h = new Set(r.objectionsHandled || []); (r.objections || []).forEach((o) => { const e = hm.get(o) || { objection: o, raised: 0, handled: 0 }; e.raised++; if (h.has(o)) e.handled++; hm.set(o, e); }); });
    table('pat-handled', Array.from(hm.values()).map((e) => ({ ...e, rate: e.handled / e.raised })).sort((x, y) => y.raised - x.raised),
      [['objection'], ['raised', int], ['handled', int], ['rate', pct]], none);
    table('pat-exp', ['Already doing UGC', 'New to UGC', 'Unknown'].map((experience) => {
      const g = taken.filter((r) => r.experience === experience), c = g.filter((r) => r.outcome === 'Closed').length;
      return { experience, taken: g.length, closes: c, rate: g.length ? c / g.length : null };
    }).filter((r) => r.taken), [['experience'], ['taken', int], ['closes', int], ['rate', pct]], none);
  }

  // ---------- brands ----------
  const bstate = { period: 'last-90', closer: '' };
  let brands = [];
  function toBrandCalls(grid) {
    if (!grid.length) return [];
    const head = grid.shift().map((h) => h.trim().toLowerCase());
    const col = (n) => head.findIndex((h) => h.startsWith(n));
    const ix = { date: col('date'), closer: col('closer'), outcome: col('outcome'), cash: col('cash') };
    const get = (r, k) => (ix[k] >= 0 && r[ix[k]] != null ? String(r[ix[k]]).trim() : '');
    return grid.filter((r) => r.some((x) => x.trim() !== '')).map((r) => {
      const o = get(r, 'outcome').toLowerCase();
      const noShow = /no.?show/.test(o);
      const signed = /\b(signed|closed)\b/.test(o) && !/not/.test(o); // brand form logs "Taken - Closed"
      const follow = /follow/.test(o);
      return {
        date: isoDate(get(r, 'date')), closer: get(r, 'closer') || 'Unknown', cash: Number(get(r, 'cash').replace(/[^0-9.]/g, '')) || 0,
        booked: o ? 1 : 0, taken: o && !noShow ? 1 : 0, closed: signed ? 1 : 0, follow: follow ? 1 : 0, pif: 0,
      };
    }).filter((r) => r.date);
  }
  function renderBrands() {
    const [a, b] = range(bstate.period);
    const mine = brands.filter((r) => !bstate.closer || r.closer === bstate.closer);
    const rs = mine.filter((r) => r.date >= a && r.date <= b);
    const t = roll(rs);
    $('b-empty').hidden = brands.length > 0;
    $('b-take-cash').textContent = money(t.cash); $('b-take-wins').textContent = int(t.closes); $('b-take-period').textContent = periodLabel(bstate.period);
    $('b-cash').textContent = money(t.cash); $('b-wins').textContent = int(t.closes); $('b-close-rate').textContent = pct(t.closeRate);
    $('b-show-rate').textContent = pct(t.showRate); $('b-cpc').textContent = money(t.cashPerTaken); $('b-avg').textContent = money(t.closes ? t.cash / t.closes : null);
    const rows = groupRows(rs, 'closer').map((r) => ({ ...r, follow: d3.sum(r._total ? rs : rs.filter((x) => x.closer === r.closer), (x) => x.follow) }));
    table('b-closers', rows, [['closer'], ['booked', int], ['taken', int], ['showRate', pct], ['closes', int], ['follow', int], ['closeRate', pct], ['cash', money], ['cashPerTaken', money]],
      brands.length ? 'No brand EOCs logged in this period.' : 'No brand EOCs logged yet.');
    drawMonthlyInto('b-monthly', mine, 'No brand EOCs on record yet.');
  }
  function setupBrandControls() {
    const months = Array.from(new Set(brands.map((r) => r.date.slice(0, 7)))).sort().reverse();
    const ps = $('b-period-select');
    ps.replaceChildren(...PERIODS.map(([v, l]) => new Option(l, v)), ...months.map((m) => new Option(monthLabel(m), 'm:' + m)));
    ps.value = bstate.period;
    ps.onchange = () => { bstate.period = ps.value; renderBrands(); };
    const cs = $('b-closer-select');
    Array.from(new Set(brands.map((r) => r.closer))).sort().forEach((c) => cs.append(new Option(c, c)));
    cs.onchange = () => { bstate.closer = cs.value; renderBrands(); };
  }
  function showTab(name) {
    document.querySelectorAll('.sb-tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
    $('tab-students').hidden = name !== 'students';
    $('tab-brands').hidden = name !== 'brands';
    if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
    if (name === 'brands') renderBrands(); else render();
  }
  document.querySelectorAll('.sb-tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

  // ---------- main render ----------
  function render() {
    try { localStorage.setItem('sb-filters', JSON.stringify(state)); } catch (e) { /* no storage */ }
    const mine = byCloser(calls), rs = inPeriod(mine), t = roll(rs);
    $('take-cash').textContent = money(t.cash); $('take-closes').textContent = int(t.closes); $('take-period').textContent = periodLabel(state.period);
    $('t-cash').textContent = money(t.cash); $('t-closes').textContent = int(t.closes); $('t-close-rate').textContent = pct(t.closeRate);
    $('t-show-rate').textContent = pct(t.showRate); $('t-cpc').textContent = money(t.cashPerTaken); $('t-pif').textContent = pct(t.pifRate);
    const none = 'No EOCs logged in this period.';
    table('closers', groupRows(rs, 'closer'), [['closer'], ['booked', int], ['taken', int], ['showRate', pct], ['closes', int], ['closeRate', pct], ['pif', int], ['pifRate', pct], ['cash', money], ['cashPerTaken', money]], none);
    table('setters', groupRows(rs, 'setter'), [['setter'], ['booked', int], ['taken', int], ['closes', int], ['closeRate', pct], ['cash', money]], none);
    drawMix(rs); drawMonthly(mine); drawPatterns();
  }
  function setupControls() {
    const months = Array.from(new Set(calls.map((r) => r.date.slice(0, 7)))).sort().reverse();
    const ps = $('period-select');
    ps.replaceChildren(...PERIODS.map(([v, l]) => new Option(l, v)), ...months.map((m) => new Option(monthLabel(m), 'm:' + m)));
    if (![...ps.options].some((o) => o.value === state.period)) state.period = 'last-90';
    ps.value = state.period;
    ps.onchange = () => { state.period = ps.value; render(); };
    const cs = $('closer-select');
    Array.from(new Set(calls.map((r) => r.closer))).sort().forEach((c) => cs.append(new Option(c, c)));
    if (![...cs.options].some((o) => o.value === state.closer)) state.closer = '';
    cs.value = state.closer;
    cs.onchange = () => { state.closer = cs.value; render(); };
    $('foot').textContent = 'Loaded ' + new Date().toLocaleString() + ' · ' + calls.length + ' EOC rows';
  }

  const bust = (u) => u + (u.includes('?') ? '&' : '?') + 't=' + Date.now();
  Promise.all([
    fetch(bust(cfg.CSV_URL), { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error(r.status); return r.text(); }),
    fetch(cfg.PATTERNS_URL, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : { rows: [] })).catch(() => ({ rows: [] })),
    cfg.BRAND_CSV_URL ? fetch(bust(cfg.BRAND_CSV_URL), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : '')).catch(() => '') : Promise.resolve(''),
  ]).then(([csv, pat, bcsv]) => {
    calls = toCalls(parseCSV(csv));
    patterns = pat.rows || [];
    patMeta = pat.updated || null;
    brands = bcsv ? toBrandCalls(parseCSV(bcsv)) : [];
    setupControls(); setupBrandControls();
    showTab(location.hash === '#brands' ? 'brands' : 'students');
    let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => ($('tab-brands').hidden ? render() : renderBrands()), 150); });
  }).catch(() => { $('load-error').hidden = false; });
})();
