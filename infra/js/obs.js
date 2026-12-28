/* Prometheus і Alertmanager у пам’яті вкладки: збір метрик із машин світу, PromQL, правила, алерти й маршрути сповіщень.
 * Метрики машини: m.mx[набір] = [{ n: назва, l: мітки, c: швидкість лічильника | g: значення, from, to }].
 * c і g це число або відрізки [[секунда, значення], …]: для лічильника швидкість від цієї секунди, для g точки, між якими пряма.
 * Процес каже, що він віддає: proc.mx = { '/metrics': 'набір' }. Значення рахуються для будь-якого моменту, тож історія є завжди. */
(function () {
  const { flags, die, V, ab, strftime } = window.BOX, { connect, resolve, fetch } = window.NET, BIN = window.BIN, SVC = window.SVC, HTTP = window.HTTP, YAML = window.YAML;
  const isMap = (x) => !!x && typeof x === 'object' && !Array.isArray(x), arr = (x) => (x === undefined || x === null ? [] : Array.isArray(x) ? x : [x]), T0 = window.BOX.NOW / 1000, BASE = T0 - 45 * 86400;
  class PErr extends Error {}
  const fail = (m) => { throw new PErr(m); };
  const UNIT = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400, w: 604800, y: 31536000 };
  const dur = (s) => { s = String(s); if (s === '0') return 0; if (!/^(\d+(ms|[smhdwy]))+$/.test(s)) return NaN; return [...s.matchAll(/(\d+)(ms|[smhdwy])/g)].reduce((a, x) => a + x[1] * UNIT[x[2]], 0); };
  const full = (re) => { try { return new RegExp(`^(?:${re})$`); } catch (e) { return fail(`error parsing regexp: ${re}`); } };
  const key = (l) => Object.keys(l).sort().map((k) => `${k}=${l[k]}`).join('\u0001');
  const show = (l) => { const n = l.__name__ || '', r = Object.keys(l).filter((k) => k !== '__name__').sort().map((k) => `${k}=${JSON.stringify(l[k])}`).join(', '); return r ? `${n}{${r}}` : n || '{}'; };
  const fnum = (v) => (Number.isNaN(v) ? 'NaN' : v === Infinity ? '+Inf' : v === -Infinity ? '-Inf' : String(v));

  // ---------- PromQL: розбір ----------
  const AGG = ['sum', 'avg', 'min', 'max', 'count', 'topk', 'bottomk', 'quantile', 'stddev', 'stdvar', 'group', 'count_values'];
  const M = 'matrix', I = 'vector', S = 'scalar', STR = 'string';
  const FN = { rate: [M], irate: [M], increase: [M], delta: [M], idelta: [M], deriv: [M], changes: [M], resets: [M], predict_linear: [M, S], avg_over_time: [M], min_over_time: [M], max_over_time: [M], sum_over_time: [M], count_over_time: [M], last_over_time: [M], present_over_time: [M], stddev_over_time: [M], quantile_over_time: [S, M], absent_over_time: [M], absent: [I], histogram_quantile: [S, I], abs: [I], ceil: [I], floor: [I], exp: [I], ln: [I], log2: [I], log10: [I], sqrt: [I], sgn: [I], round: [I, '?'], clamp: [I, S, S], clamp_min: [I, S], clamp_max: [I, S], sort: [I], sort_desc: [I], timestamp: [I], scalar: [I], vector: [S], time: [], hour: ['?i'], day_of_week: ['?i'], minute: ['?i'], label_replace: [I, STR, STR, STR, STR], label_join: [I, STR, STR, STR, '*'] };
  function lex(s) {
    const T = []; let i = 0; const rx = /\s+|#[^\n]*|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)|(\d+(?:ms|[smhdwy])(?:\d+(?:ms|[smhdwy]))*(?![\w]))|(0x[\da-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)|([A-Za-z_][\w:]*|:[A-Za-z_:][\w:]*)|(=~|!~|!=|==|>=|<=|[-+*/%^(){}[\],=<>:@])/y;
    while (i < s.length) { rx.lastIndex = i; const m = rx.exec(s); if (!m) { const q = /["'`]/.test(s[i]); fail(`${pos(s, i)}: parse error: ${q ? 'unterminated quoted string' : `unexpected character: ${JSON.stringify(s[i])}`}`); } if (m[1]) T.push({ k: 's', v: m[1][0] === '`' ? m[1].slice(1, -1) : m[1].slice(1, -1).replace(/\\(.)/g, (x, c) => ({ n: '\n', t: '\t' }[c] || c)), i }); else if (m[2]) T.push({ k: 'd', v: m[2], i }); else if (m[3]) T.push({ k: 'n', v: Number(m[3]), i }); else if (m[4]) T.push({ k: 'i', v: m[4], i }); else if (m[5]) T.push({ k: 'o', v: m[5], i }); i = rx.lastIndex; }
    return T;
  }
  const pos = (s, i) => { const b = s.slice(0, i).split('\n'); return `${b.length}:${b[b.length - 1].length + 1}`; };
  const typeOf = (n) => (n.k === 'num' ? S : n.k === 'str' ? STR : n.k === 'sel' ? (n.r ? M : I) : n.k === 'sub' ? M : n.k === 'agg' ? I : n.k === 'call' ? (n.fn === 'time' || n.fn === 'scalar' ? S : I) : n.k === 'neg' || n.k === 'par' ? typeOf(n.e) : typeOf(n.a) === S && typeOf(n.b) === S ? S : I);
  const NAME = { matrix: 'range vector', vector: 'instant vector', scalar: 'scalar', string: 'string' };
  const memo = new Map();
  function parse(src) {
    src = String(src); if (memo.has(src)) return memo.get(src);
    const T = lex(src); let p = 0; const pk = () => T[p] || { k: 'e', v: 'end of input', i: src.length }, is = (v) => pk().k === 'o' && pk().v === v, kw = (...l) => pk().k === 'i' && l.includes(pk().v.toLowerCase()), bad = (w) => fail(`${pos(src, pk().i)}: parse error: unexpected ${pk().k === 'e' ? 'end of input' : pk().k === 's' ? `string ${JSON.stringify(pk().v)}` : pk().k === 'i' ? `identifier "${pk().v}"` : pk().k === 'n' ? `number "${pk().v}"` : pk().k === 'd' ? `duration "${pk().v}"` : `<${pk().v}>`}${w ? `, expected ${w}` : ''}`), eat = (v) => (is(v) ? (p++, true) : false), need = (v, w) => { if (!eat(v)) bad(w || `"${v}"`); }, err = (m, i) => fail(`${pos(src, i ?? pk().i)}: parse error: ${m}`);
    const names = () => { need('('); const l = []; while (!is(')')) { if (pk().k !== 'i') bad('label'); l.push(T[p++].v); if (!eat(',')) break; } need(')'); return l; }, D = () => { const t = pk(); if (t.k !== 'd') bad('duration'); p++; return dur(t.v); };
    const mods = (n) => { for (;;) { if (kw('offset')) { p++; const m = eat('-'); n.off = (n.off || 0) + (m ? -1 : 1) * D(); } else return n; } };
    const matchers = () => { const l = []; need('{'); while (!is('}')) { const t = pk(); if (t.k === 's') { p++; l.push(['__name__', '=', t.v]); } else { if (t.k !== 'i') bad('label name or "}"'); p++; const o = pk().v; if (!['=', '!=', '=~', '!~'].includes(o)) bad('label matching operator'); p++; if (pk().k !== 's') bad('string'); const v = T[p++].v; if (/~/.test(o)) full(v); l.push([t.v, o, v]); } if (!eat(',')) break; } need('}', '"," or "}"'); return l; };
    const post = (n) => { for (;;) { if (is('[')) { p++; const r = D(); if (eat(':')) { const st = pk().k === 'd' ? D() : 60; need(']'); if (typeOf(n) !== I && typeOf(n) !== S) err('subquery is only allowed on instant vector'); n = { k: 'sub', e: n, r, st }; } else { need(']'); if (n.k !== 'sel' || n.r) err('ranges only allowed for vector selectors'); if (n.off) err('no offset modifiers allowed before range'); n.r = r; } mods(n); } else if (kw('offset')) { if (n.k !== 'sel' && n.k !== 'sub') err('offset modifier must be preceded by an instant vector selector or range vector selector or a subquery'); mods(n); } else return n; } };
    const atom = () => {
      const t = pk();
      if (t.k === 'n') { p++; return { k: 'num', v: t.v }; } if (t.k === 's') { p++; return { k: 'str', v: t.v }; }
      if (eat('(')) { const e = or(); need(')'); return { k: 'par', e }; }
      if (is('{')) { const ms = matchers(); if (!ms.some(([, o, v]) => (o === '=' && v !== '') || (o === '=~' && !full(v).test('')))) err('vector selector must contain at least one non-empty matcher', t.i); return { k: 'sel', name: null, ms }; }
      if (t.k !== 'i') bad(); p++; const lo = t.v.toLowerCase();
      if (/^(inf|nan)$/.test(lo)) return { k: 'num', v: lo === 'inf' ? Infinity : NaN };
      if (AGG.includes(lo) && (is('(') || kw('by', 'without'))) {
        const n = { k: 'agg', op: lo }, grp = () => { if (kw('by', 'without')) { n.w = T[p++].v.toLowerCase(); n.l = names(); } }; grp(); need('('); const a = []; while (!is(')')) { a.push(or()); if (!eat(',')) break; } need(')'); if (!n.w) grp();
        const par = ['topk', 'bottomk', 'quantile', 'count_values'].includes(lo); if (a.length !== (par ? 2 : 1)) err(`wrong number of arguments for aggregate expression provided, expected ${par ? 2 : 1}, got ${a.length}`, t.i); if (par) n.p = a[0]; n.e = a[a.length - 1]; if (typeOf(n.e) !== I) err(`expected type instant vector in aggregation expression, got ${NAME[typeOf(n.e)]}`, t.i); return n;
      }
      if (is('(')) {
        const sig = FN[t.v]; if (!sig) err(`unknown function with name "${t.v}"`, t.i); p++; const a = []; while (!is(')')) { a.push(or()); if (!eat(',')) break; } need(')');
        const min = sig.filter((x) => x[0] !== '?' && x !== '*').length; if (a.length < min || (a.length > sig.length && !sig.includes('*'))) err(`expected ${min === sig.length ? '' : 'at least '}${min} argument(s) in call to "${t.v}", got ${a.length}`, t.i);
        a.forEach((x, i) => { const w = sig[i] === '?' ? S : sig[i] === '?i' ? I : sig[i] === '*' || sig[i] === undefined ? STR : sig[i]; if (typeOf(x) !== w) err(`expected type ${NAME[w]} in call to function "${t.v}", got ${NAME[typeOf(x)]}`, t.i); }); return { k: 'call', fn: t.v, a };
      }
      const n = { k: 'sel', name: t.v, ms: is('{') ? matchers() : [] }; n.ms.unshift(['__name__', '=', t.v]); return n;
    };
    const pow = () => { const a = post(atom()); if (eat('^')) return mk('^', a, un(), {}); return a; };
    const un = () => { if (eat('-')) { const e = un(); return { k: 'neg', e }; } if (eat('+')) return un(); return pow(); };
    const mk = (op, a, b, m) => { const ta = typeOf(a), tb = typeOf(b), cmp = /[=<>]/.test(op), set = ['and', 'or', 'unless'].includes(op); [ta, tb].forEach((x) => { if (x === M || x === STR) err(`binary expression must contain only scalar and instant vector types`); }); if (set && (ta === S || tb === S)) err(`set operator "${op}" not allowed in binary scalar expression`); if (cmp && ta === S && tb === S && !m.bool) err('comparisons between scalars must use BOOL modifier'); return { k: 'bin', op, a, b, ...m }; };
    const lvl = (ops, nx) => () => { let a = nx(); for (;;) { const t = pk(), o = t.k === 'i' ? t.v.toLowerCase() : t.k === 'o' ? t.v : ''; if (!ops.includes(o)) return a; p++; const m = {}; if (kw('bool')) { p++; m.bool = true; } if (kw('on', 'ignoring')) { m.m = T[p++].v.toLowerCase(); m.ml = names(); if (kw('group_left', 'group_right')) { m.g = T[p++].v.toLowerCase(); m.gl = is('(') ? names() : []; } } a = mk(o, a, nx(), m); } };
    const mul = lvl(['*', '/', '%'], un), add = lvl(['+', '-'], mul), cmp = lvl(['==', '!=', '>', '<', '>=', '<='], add), and = lvl(['and', 'unless'], cmp), or = lvl(['or'], and);
    if (!T.length) fail('1:1: parse error: no expression found in input'); const n = or(); if (p < T.length) bad(); memo.set(src, n); return n;
  }

  // ---------- значення рядів ----------
  const segs = (x) => (Array.isArray(x) ? x : [[BASE, x]]);
  function valueAt(s, t) {
    if (s.at) return s.at(t); if (s.c !== undefined) { const g = segs(s.c); let v = 0; for (let i = 0; i < g.length; i++) { const a = Math.max(i ? g[i][0] : BASE, BASE), b = Math.min(t, g[i + 1]?.[0] ?? Infinity); if (b > a) v += (b - a) * g[i][1]; } return s.whole ? Math.floor(v) : v; }
    if (!Array.isArray(s.g)) return s.g; const g = s.g; if (t <= g[0][0]) return g[0][1]; for (let i = 1; i < g.length; i++) if (t <= g[i][0]) return g[i - 1][1] + (g[i][1] - g[i - 1][1]) * (t - g[i - 1][0]) / (g[i][0] - g[i - 1][0]); return g[g.length - 1][1];
  }
  const alive = (s, t) => t >= (s.from ?? -Infinity) && t < (s.to ?? Infinity);
  const okm = (l, ms) => ms.every(([k, o, v]) => { const x = l[k] ?? ''; return o === '=' ? x === v : o === '!=' ? x !== v : o === '=~' ? full(v).test(x) : !full(v).test(x); });

  // ---------- збір ----------
  const REL = ['source_labels', 'separator', 'regex', 'modulus', 'target_label', 'replacement', 'action'];
  function relabel(l, cfg) {
    l = { ...l };
    for (const r of arr(cfg)) {
      const act = r.action || 'replace', re = full(r.regex ?? '(.*)'), src = arr(r.source_labels).map((k) => l[k] ?? '').join(r.separator ?? ';');
      if (act === 'keep') { if (!re.test(src)) return null; } else if (act === 'drop') { if (re.test(src)) return null; } else if (act === 'labeldrop') Object.keys(l).forEach((k) => { if (re.test(k)) delete l[k]; }); else if (act === 'labelkeep') Object.keys(l).forEach((k) => { if (!re.test(k)) delete l[k]; }); else if (act === 'labelmap') Object.keys(l).forEach((k) => { const m = k.match(re); if (m) l[(r.replacement ?? '$1').replace(/\$\{?(\d)\}?/g, (x, n) => m[n] ?? '')] = l[k]; }); else { const m = src.match(re); if (m) { const v = String(r.replacement ?? '$1').replace(/\$\{?(\d)\}?/g, (x, n) => m[n] ?? ''); if (v === '') delete l[r.target_label]; else l[r.target_label] = v; } }
    }
    return l;
  }
  /* Усі цілі з чинного налаштування: мітки, стан і ряди. */
  function scrape(m) {
    const p = m.procs.find((x) => x.prom), conf = p?.conf, series = [], targets = []; if (!conf) return { series, targets, rules: [], m };
    arr(conf.scrape_configs).forEach((j) => arr(j.static_configs).forEach((sc) => arr(sc.targets).forEach((addr) => {
      let l = relabel({ job: j.job_name, ...Object.fromEntries(Object.entries(sc.labels || {}).map(([k, v]) => [k, String(v)])), __address__: String(addr), __metrics_path__: j.metrics_path || '/metrics', __scheme__: j.scheme || 'http' }, j.relabel_configs); if (!l) return;
      const at = l.__address__, path = l.__metrics_path__; if (l.instance === undefined) l.instance = at; l = Object.fromEntries(Object.entries(l).filter(([k]) => k.slice(0, 2) !== '__'));
      const t = { job: j.job_name, l, url: `${j.scheme || 'http'}://${at}${path}`, err: '', n: 0, kept: 0, iv: dur(j.scrape_interval || conf.global?.scrape_interval || '1m') }, [h, port] = at.split(':'), ip = resolve(m, h), r = ip ? connect(m, ip, Number(port || 80)) : null; targets.push(t);
      let down = null, set = null;
      if (!ip) t.err = `Get "${t.url}": dial tcp: lookup ${h}: no such host`; else if (r.s !== 'open') t.err = `Get "${t.url}": ${r.s === 'refused' ? `dial tcp ${ip}:${port || 80}: connect: connection refused` : 'context deadline exceeded'}`; else if (!r.proc.mx?.[path]) t.err = r.proc.prom ? '' : `server returned HTTP status 404 Not Found`; else set = r.to.mx[r.proc.mx[path]];
      const self = r?.proc?.prom && path === '/metrics', got = [], seen = new Set(); if (set) { down = r.proc.downAt ?? null; t.n = set.length; set.forEach((s) => { const ls = { __name__: s.n }; Object.entries(s.l || {}).forEach(([k, v]) => { ls[l[k] !== undefined && !j.honor_labels ? `exported_${k}` : k] = String(v); }); const f = relabel({ ...l, ...ls }, j.metric_relabel_configs); if (!f) return; const id = key(f); if (seen.has(id)) { t.dup = (t.dup || 0) + 1; return; } seen.add(id); got.push({ ...s, l: f, iv: t.iv, to: Math.min(s.to ?? Infinity, down ?? Infinity) }); }); }
      t.kept = got.length; if (j.sample_limit && got.length > j.sample_limit) { t.err = 'sample limit exceeded'; got.length = 0; }
      const bad = !!t.err || (down !== null && down <= m.now / 1000); if (down !== null && down <= m.now / 1000) t.err ||= `Get "${t.url}": dial tcp ${ip}:${port}: connect: connection refused`; t.up = !bad; series.push(...got); const g = (n, x) => series.push({ l: { __name__: n, ...l }, iv: t.iv, ...x });
      g('up', { at: (z) => (t.up || (down !== null && z < down) ? 1 : 0) }); g('scrape_samples_scraped', { g: t.n }); g('scrape_samples_post_metric_relabeling', { g: t.kept }); if (self) { g('prometheus_tsdb_head_series', { at: () => series.length }); g('prometheus_config_last_reload_successful', { g: p.badReload ? 0 : 1 }); }
    })));
    return { series, targets, m, rules: p.rules || [] };
  }

  // ---------- PromQL: обчислення ----------
  function evaluate(src, db, t) {
    const recs = db.recs || (db.recs = (db.rules || []).flatMap((g) => g.rules.filter((r) => r.record)));
    const step = (s, r) => (r <= 21600 ? s.iv : Math.max(s.iv, Math.ceil(r / 1440 / s.iv) * s.iv));
    const virt = (ms, at) => { const o = []; recs.forEach((r) => { if (!okm({ __name__: r.record }, ms.filter((x) => x[0] === '__name__'))) return; const v = ev(parse(r.expr), at); (v.t === S ? [{ l: {}, v: v.v }] : v.v).forEach((x) => { const l = { ...x.l, __name__: r.record, ...(r.labels || {}) }; if (okm(l, ms)) o.push({ l, v: x.v }); }); }); return o; };
    const last = (s, at) => { const k = Math.floor(at / s.iv) * s.iv; return alive(s, k) ? k : null; };
    const inst = (n, at) => { at -= n.off || 0; return [...db.series.filter((s) => okm(s.l, n.ms)).map((s) => { const k = last(s, at); return k === null ? null : { l: s.l, v: valueAt(s, k) }; }).filter(Boolean), ...virt(n.ms, at)]; };
    const range = (n, at) => {
      at -= n.off || 0; if (n.k === 'sub') { const o = new Map(); for (let k = Math.ceil((at - n.r + 1e-6) / n.st) * n.st; k <= at; k += n.st) { const v = ev(n.e, k); (v.t === S ? [{ l: {}, v: v.v }] : v.v).forEach((x) => { const id = key(x.l); if (!o.has(id)) o.set(id, { l: x.l, p: [] }); o.get(id).p.push([k, x.v]); }); } return { l: [...o.values()], at, r: n.r }; }
      const l = db.series.filter((s) => okm(s.l, n.ms)).map((s) => { const st = step(s, n.r), p = []; for (let k = Math.floor(at / st) * st; k > at - n.r; k -= st) if (alive(s, k)) p.unshift([k, valueAt(s, k)]); return { l: s.l, p }; }).filter((x) => x.p.length), o = new Map(), st = Math.max(30, n.r / 240); if (recs.some((r) => okm({ __name__: r.record }, n.ms.filter((x) => x[0] === '__name__')))) for (let k = Math.floor(at / st) * st - st * Math.floor(n.r / st - 1e-9); k <= at; k += st) virt(n.ms, k).forEach((x) => { const id = key(x.l); if (!o.has(id)) o.set(id, { l: x.l, p: [] }); o.get(id).p.push([k, x.v]); });
      return { l: [...l, ...o.values()], at, r: n.r };
    };
    const bare = (l) => { const { __name__: _, ...r } = l; void _; return r; }, vec = (v) => ({ t: I, v });
    const extra = (x, p, isC, isR) => { if (p.length < 2) return null; let v = p[p.length - 1][1] - p[0][1]; if (isC) for (let i = 1; i < p.length; i++) if (p[i][1] < p[i - 1][1]) v += p[i - 1][1]; let a = p[0][0] - (x.at - x.r), b = x.at - p[p.length - 1][0]; const sp = p[p.length - 1][0] - p[0][0], av = sp / (p.length - 1), th = av * 1.1; if (a >= th) a = av / 2; if (isC && v > 0 && p[0][1] >= 0) a = Math.min(a, sp * (p[0][1] / v)); if (b >= th) b = av / 2; v *= (sp + a + b) / sp; return isR ? v / x.r : v; };
    const lin = (p, at) => { const n = p.length; let sx = 0, sy = 0, xy = 0, xx = 0; p.forEach(([a, y]) => { const x = a - at; sx += x; sy += y; xy += x * y; xx += x * x; }); const k = (xy - sx * sy / n) / (xx - sx * sx / n); return [k, sy / n - k * sx / n]; };
    const quant = (q, l) => { if (!l.length) return NaN; if (q < 0) return -Infinity; if (q > 1) return Infinity; const s = [...l].sort((a, b) => a - b), r = q * (s.length - 1), i = Math.floor(r), j = Math.min(s.length - 1, i + 1); return s[i] * (1 - (r - i)) + s[j] * (r - i); };
    const OV = { avg_over_time: (l) => l.reduce((a, b) => a + b, 0) / l.length, min_over_time: (l) => Math.min(...l), max_over_time: (l) => Math.max(...l), sum_over_time: (l) => l.reduce((a, b) => a + b, 0), count_over_time: (l) => l.length, last_over_time: (l) => l[l.length - 1], present_over_time: () => 1, stddev_over_time: (l) => sd(l), changes: (l) => l.filter((x, i) => i && x !== l[i - 1]).length, resets: (l) => l.filter((x, i) => i && x < l[i - 1]).length };
    const sd = (l) => { const a = l.reduce((x, y) => x + y, 0) / l.length; return Math.sqrt(l.reduce((x, y) => x + (y - a) ** 2, 0) / l.length); };
    const M1 = { abs: Math.abs, ceil: Math.ceil, floor: Math.floor, exp: Math.exp, ln: Math.log, log2: Math.log2, log10: Math.log10, sqrt: Math.sqrt, sgn: Math.sign };
    const uniq = (v) => { const s = new Set(); v.forEach((x) => { const id = key(x.l); if (s.has(id)) fail('execution: vector cannot contain metrics with the same labelset'); s.add(id); }); return v; };
    const eqs = (n) => { const l = {}; if (n.k === 'sel') n.ms.forEach(([k, o, v]) => { if (o === '=' && k !== '__name__') l[k] = v; }); return l; };
    const strip = (n) => (n.k === 'par' ? strip(n.e) : n);
    function call(n, at) {
      const f = n.fn, a = n.a; if (f === 'time') return { t: S, v: at }; if (f === 'vector') return vec([{ l: {}, v: ev(a[0], at).v }]); if (f === 'scalar') { const v = ev(a[0], at).v; return { t: S, v: v.length === 1 ? v[0].v : NaN }; }
      const mi = FN[f].indexOf(M);
      if (mi >= 0) {
        const src = strip(a[mi]), x = range(src, at); if (f === 'absent_over_time') return vec(x.l.length ? [] : [{ l: eqs(src), v: 1 }]);
        const keep = f === 'last_over_time'; return vec(uniq(x.l.map((s) => { const p = s.p, vs = p.map((y) => y[1]); let v; if (f === 'rate') v = extra(x, p, true, true); else if (f === 'increase') v = extra(x, p, true); else if (f === 'delta') v = extra(x, p); else if (f === 'irate' || f === 'idelta') { if (p.length < 2) v = null; else { const [q, w] = p.slice(-2), d = f === 'irate' && w[1] < q[1] ? w[1] : w[1] - q[1]; v = f === 'irate' ? d / (w[0] - q[0]) : d; } } else if (f === 'deriv') v = p.length < 2 ? null : lin(p, at)[0]; else if (f === 'predict_linear') v = p.length < 2 ? null : (([k, b]) => b + k * ev(a[1], at).v)(lin(p, at)); else if (f === 'quantile_over_time') v = quant(ev(a[0], at).v, vs); else v = OV[f](vs); return v === null ? null : { l: keep ? s.l : bare(s.l), v }; }).filter(Boolean)));
      }
      if (['hour', 'minute', 'day_of_week'].includes(f)) { const v = a.length ? ev(a[0], at).v : [{ l: {}, v: at }]; return vec(v.map((x) => { const d = new Date(x.v * 1000); return { l: bare(x.l), v: f === 'hour' ? d.getUTCHours() : f === 'minute' ? d.getUTCMinutes() : d.getUTCDay() }; })); }
      if (f === 'histogram_quantile') {
        const q = ev(a[0], at).v, g = new Map(); ev(a[1], at).v.forEach((x) => { if (x.l.le === undefined) return; const { le, ...r } = bare(x.l), id = key(r); if (!g.has(id)) g.set(id, { l: r, b: [] }); g.get(id).b.push([le === '+Inf' ? Infinity : Number(le), x.v]); });
        return vec([...g.values()].map(({ l, b }) => { b.sort((x, y) => x[0] - y[0]); const all = b[b.length - 1]; if (b.length < 2 || all[0] !== Infinity || !(all[1] > 0)) return { l, v: NaN }; const r = q * all[1], i = b.findIndex((x) => x[1] >= r); if (i === b.length - 1) return { l, v: b[i - 1][0] }; if (i === 0 && b[0][0] <= 0) return { l, v: b[0][0] }; const lo = i ? b[i - 1][0] : 0, c0 = i ? b[i - 1][1] : 0; return { l, v: lo + (b[i][0] - lo) * (r - c0) / (b[i][1] - c0) }; }));
      }
      const v = ev(a[0], at).v, sc = (i) => ev(a[i], at).v; if (f === 'absent') return vec(v.length ? [] : [{ l: eqs(strip(a[0])), v: 1 }]); if (M1[f]) return vec(uniq(v.map((x) => ({ l: bare(x.l), v: M1[f](x.v) })))); if (f === 'round') { const u = a[1] ? sc(1) : 1; return vec(uniq(v.map((x) => ({ l: bare(x.l), v: Number((Math.floor(x.v / u + 0.5) * u).toPrecision(12)) })))); }
      if (/^clamp/.test(f)) { const lo = f === 'clamp_max' ? -Infinity : sc(1), hi = f === 'clamp_min' ? Infinity : sc(f === 'clamp' ? 2 : 1); return vec(uniq(v.map((x) => ({ l: bare(x.l), v: Math.max(lo, Math.min(hi, x.v)) })))); } if (f === 'sort' || f === 'sort_desc') return vec([...v].sort((x, y) => (f === 'sort' ? x.v - y.v : y.v - x.v))); if (f === 'timestamp') return vec(v.map((x) => ({ l: bare(x.l), v: at })));
      if (f === 'label_replace') { const [dst, rep, sl, re] = a.slice(1).map((x) => x.v), rx = full(re); return vec(uniq(v.map((x) => { const m = (x.l[sl] ?? '').match(rx); if (!m) return x; const s = rep.replace(/\$\{?(\d)\}?/g, (y, k) => m[k] ?? ''), l = { ...x.l }; if (s) l[dst] = s; else delete l[dst]; return { l, v: x.v }; }))); }
      const [dst, sep, ...ls] = a.slice(1).map((x) => x.v); return vec(uniq(v.map((x) => ({ l: { ...x.l, [dst]: ls.map((k) => x.l[k] ?? '').join(sep) }, v: x.v }))));
    }
    const OP = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a % b, '^': (a, b) => a ** b, '==': (a, b) => a === b, '!=': (a, b) => a !== b, '>': (a, b) => a > b, '<': (a, b) => a < b, '>=': (a, b) => a >= b, '<=': (a, b) => a <= b };
    function bin(n, at) {
      const A = ev(n.a, at), B = ev(n.b, at), op = n.op, f = OP[op], cmp = /[=<>]/.test(op);
      if (A.t === S && B.t === S) return { t: S, v: Number(f(A.v, B.v)) };
      if (A.t === S || B.t === S) { const left = A.t !== S, v = left ? A.v : B.v; return vec(v.map((x) => { const r = left ? f(x.v, B.v) : f(A.v, x.v); return cmp && !n.bool ? (r ? x : null) : { l: bare(x.l), v: Number(r) }; }).filter(Boolean)); }
      const sig = (l) => key(n.m === 'on' ? Object.fromEntries(n.ml.filter((k) => l[k] !== undefined).map((k) => [k, l[k]])) : Object.fromEntries(Object.entries(bare(l)).filter(([k]) => !(n.ml || []).includes(k))));
      if (op === 'and' || op === 'unless' || op === 'or') { const s = new Set((op === 'or' ? A : B).v.map((x) => sig(x.l))); return vec(op === 'or' ? [...A.v, ...B.v.filter((x) => !s.has(sig(x.l)))] : A.v.filter((x) => s.has(sig(x.l)) === (op === 'and'))); }
      const many = n.g === 'group_right' ? B.v : A.v, one = n.g === 'group_right' ? A.v : B.v, idx = new Map(); one.forEach((x) => { const s = sig(x.l); if (idx.has(s)) fail(`execution: found duplicate series for the match group on the ${n.g === 'group_right' ? 'left' : 'right'} hand-side of the operation: [${show(idx.get(s).l)}, ${show(x.l)}]; many-to-many matching not allowed: matching labels must be unique on one side`); idx.set(s, x); });
      const used = new Set(), out = []; many.forEach((x) => { const s = sig(x.l), y = idx.get(s); if (!y) return; if (!n.g) { if (used.has(s)) fail('execution: multiple matches for labels: many-to-one matching must be explicit (group_left/group_right)'); used.add(s); } const r = n.g === 'group_right' ? f(y.v, x.v) : f(x.v, y.v); if (cmp && !n.bool && !r) return; let l = cmp && !n.bool ? { ...x.l } : bare(x.l); if (!n.g) l = n.m === 'on' ? Object.fromEntries(Object.entries(l).filter(([k]) => n.ml.includes(k))) : n.m ? Object.fromEntries(Object.entries(l).filter(([k]) => !n.ml.includes(k))) : l; else n.gl.forEach((k) => { if (y.l[k] !== undefined) l[k] = y.l[k]; else delete l[k]; }); out.push({ l, v: cmp && !n.bool ? x.v : Number(r) }); }); return vec(uniq(out));
    }
    function agg(n, at) {
      const v = ev(n.e, at).v, g = new Map(), p = n.p && (n.op === 'count_values' ? n.p.v : ev(n.p, at).v); v.forEach((x) => { const b = bare(x.l), l = n.w === 'by' ? Object.fromEntries(n.l.filter((k) => x.l[k] !== undefined).map((k) => [k, x.l[k]])) : n.w === 'without' ? Object.fromEntries(Object.entries(b).filter(([k]) => !n.l.includes(k))) : {}, id = key(l); if (!g.has(id)) g.set(id, { l, x: [] }); g.get(id).x.push(x); });
      const F = { sum: (l) => l.reduce((a, b) => a + b, 0), avg: (l) => l.reduce((a, b) => a + b, 0) / l.length, min: (l) => Math.min(...l), max: (l) => Math.max(...l), count: (l) => l.length, group: () => 1, stddev: sd, stdvar: (l) => sd(l) ** 2, quantile: (l) => quant(p, l) };
      return vec([...g.values()].flatMap(({ l, x }) => { if (n.op === 'topk' || n.op === 'bottomk') return [...x].sort((a, b) => (n.op === 'topk' ? b.v - a.v : a.v - b.v)).slice(0, p); if (n.op === 'count_values') { const c = {}; x.forEach((y) => { c[fnum(y.v)] = (c[fnum(y.v)] || 0) + 1; }); return Object.entries(c).map(([k, z]) => ({ l: { ...l, [p]: k }, v: z })); } return [{ l, v: F[n.op](x.map((y) => y.v)) }]; }));
    }
    function ev(n, at) {
      switch (n.k) { case 'num': return { t: S, v: n.v }; case 'str': return { t: STR, v: n.v }; case 'par': return ev(n.e, at); case 'neg': { const x = ev(n.e, at); return x.t === S ? { t: S, v: -x.v } : vec(x.v.map((y) => ({ l: bare(y.l), v: -y.v }))); } case 'sel': case 'sub': return n.k === 'sub' || n.r ? { t: M, ...range(n, at) } : vec(inst(n, at)); case 'call': return call(n, at); case 'agg': return agg(n, at); default: return bin(n, at); }
    }
    return ev(typeof src === 'string' ? parse(src) : src, t);
  }

  // ---------- правила ----------
  const TPL = /\{\{([\s\S]*?)\}\}/g;
  function tpl(s, l, v) {
    const hum = (x) => { x = Number(x); if (x === 0 || !Number.isFinite(x)) return fnum(x); const a = Math.abs(x); if (a >= 1) { const u = ['', 'k', 'M', 'G', 'T']; let i = 0; while (Math.abs(x) >= 1000 && i < 4) { x /= 1000; i++; } return `${Number(x.toPrecision(4))}${u[i]}`; } const u = ['', 'm', 'u', 'n']; let i = 0; while (Math.abs(x) < 1 && i < 3) { x *= 1000; i++; } return `${Number(x.toPrecision(4))}${u[i]}`; };
    const F = { humanize: hum, humanize1024: hum, humanizePercentage: (x) => `${Number((x * 100).toPrecision(4))}%`, humanizeDuration: (x) => { x = Math.round(x); const d = Math.floor(x / 86400), h = Math.floor(x % 86400 / 3600), m = Math.floor(x % 3600 / 60); return `${d ? `${d}d ` : ''}${h || d ? `${h}h ` : ''}${m || h || d ? `${m}m ` : ''}${x % 60}s`; }, title: (x) => String(x).replace(/\b\w/g, (y) => y.toUpperCase()), toUpper: (x) => String(x).toUpperCase(), toLower: (x) => String(x).toLowerCase() };
    const one = (x) => { x = x.trim(); let m; if ((m = x.match(/^\$labels\.(\w+)$/)) || (m = x.match(/^\.Labels\.(\w+)$/))) return l[m[1]] ?? ''; if (x === '$value' || x === '.Value') return v; if ((m = x.match(/^printf\s+"([^"]*)"\s*(\S+)?$/))) return (y) => m[1].replace(/%(?:\.(\d+))?([fgdsv%])/, (z, p, t) => { const q = m[2] ? one(m[2]) : y; return t === '%' ? '%' : t === 'f' ? Number(q).toFixed(p ?? 6) : t === 'd' ? String(Math.trunc(q)) : fnum(q); }).replace(/%%/g, '%'); if ((m = x.match(/^(\w+)(?:\s+(\S+))?$/)) && F[m[1]]) return m[2] ? F[m[1]](one(m[2])) : F[m[1]]; return fail(`template: function or variable ${JSON.stringify(x)} not defined`); };
    return String(s).replace(TPL, (_, e) => { let c; e.split('|').forEach((x, i) => { const y = one(x); c = typeof y === 'function' ? y(c) : i ? fail('template: bad pipeline') : y; }); return typeof c === 'number' ? fnum(c) : c; });
  }
  const keysOf = (o, ok, where, errs) => Object.keys(o).forEach((k) => { if (!ok.includes(k)) errs.push(`${where}: field ${k} not found`); });
  function lintRules(text) {
    const errs = []; let d; try { d = YAML.parse(text); } catch (e) { if (!(e instanceof YAML.YErr)) throw e; return { errs: [`yaml: line ${e.line}: ${e.message}`], groups: [] }; }
    if (!isMap(d) || !Array.isArray(d.groups)) return { errs: ['файл має починатися з ключа groups: і списку груп'], groups: [] }; keysOf(d, ['groups'], 'файл', errs);
    d.groups.forEach((g, i) => {
      const w = `group "${g?.name ?? i}"`; if (!isMap(g) || !g.name) { errs.push(`groupname must not be empty (група ${i + 1})`); return; } keysOf(g, ['name', 'interval', 'rules', 'limit', 'labels', 'query_offset'], w, errs); if (!Array.isArray(g.rules)) { errs.push(`${w}: немає списку rules`); return; }
      g.rules.forEach((r, k) => {
        const n = `${w}, rule ${k + 1}, "${r?.alert || r?.record || ''}"`; if (!isMap(r)) { errs.push(`${n}: правило порожнє`); return; } keysOf(r, ['alert', 'record', 'expr', 'for', 'keep_firing_for', 'labels', 'annotations'], n, errs); if (!!r.alert === !!r.record) errs.push(`${n}: одне з полів alert або record має бути задане`); if (r.expr === undefined || r.expr === null) { errs.push(`${n}: field 'expr' must be set in rule`); return; }
        if (r.record && !/^[a-zA-Z_:][\w:]*$/.test(r.record)) errs.push(`${n}: invalid recording rule name: ${r.record}`); if (r.record && (r.for || r.annotations)) errs.push(`${n}: invalid field 'for' or 'annotations' in recording rule`); if (r.for !== undefined && Number.isNaN(dur(r.for))) errs.push(`${n}: not a valid duration string: ${JSON.stringify(String(r.for))}`);
        try { const p = parse(String(r.expr)); if (typeOf(p) === M) fail('range vector не можна використати як результат правила'); [...Object.values(r.labels || {}), ...Object.values(r.annotations || {})].forEach((x) => { if (r.alert) tpl(x, {}, 0); }); } catch (e) { if (!(e instanceof PErr)) throw e; errs.push(`${n}: could not parse expression: ${e.message}`); }
      });
    });
    return { errs, groups: d.groups };
  }
  /* Алерти, які Prometheus показав би в момент t. Стан firing: умова трималася весь час for. */
  function alerts(db, t) {
    const out = [];
    (db.rules || []).forEach((g) => g.rules.filter((r) => r.alert).forEach((r) => {
      const iv = Math.min(60, Math.max(15, dur(g.interval || '30s'))), F = dur(r.for || '0'), at = (z) => { const v = evaluate(String(r.expr), db, z); return v.t === S ? (v.v ? [{ l: {}, v: v.v }] : []) : v.v; }, now = at(t); if (!now.length) return;
      const live = new Map(now.map((x) => [key(x.l), { x, since: t, ok: true }])); for (let k = iv; k <= F + 1e-6 && [...live.values()].some((y) => y.ok); k += iv) { const s = new Set(at(t - k).map((x) => key(x.l))); live.forEach((y, id) => { if (y.ok && s.has(id)) y.since = t - k; else y.ok = false; }); }
      live.forEach(({ x, ok, since }) => { const { __name__: _, ...l } = x.l; void _; const T = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, tpl(v, x.l, x.v)])); out.push({ name: r.alert, state: ok || !F ? 'firing' : 'pending', since, value: x.v, labels: { ...l, ...(g.labels || {}), ...T(r.labels), alertname: r.alert }, annotations: T(r.annotations) }); });
    }));
    return out;
  }

  // ---------- налаштування Prometheus ----------
  const globs = (m, pat, base) => { const p = m.vfs.abs(pat, base), d = p.replace(/\/[^/]*$/, ''), re = new RegExp(`^${p.split('/').pop().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`); return m.vfs.names(d).filter((n) => re.test(n) && !m.fs[`${d}/${n}`]?.d).map((n) => `${d}/${n}`); };
  const relOk = (l, w, errs) => arr(l).forEach((r) => { if (!isMap(r)) { errs.push(`${w}: очікувався набір ключів`); return; } keysOf(r, REL, w, errs); const a = r.action || 'replace'; if (!['replace', 'keep', 'drop', 'labelmap', 'labeldrop', 'labelkeep', 'lowercase', 'uppercase', 'hashmod', 'keepequal', 'dropequal'].includes(a)) errs.push(`${w}: unknown relabel action "${a}"`); if (a === 'replace' && !r.target_label) errs.push(`${w}: relabel configuration for replace action requires 'target_label' value`); if (/^label(drop|keep)$/.test(a) && (r.source_labels || r.target_label)) errs.push(`${w}: ${a} action requires only 'regex', and no other fields`); if (r.source_labels !== undefined && !Array.isArray(r.source_labels)) errs.push(`${w}: source_labels має бути списком: [назва]`); try { full(r.regex ?? ''); } catch (e) { errs.push(`${w}: ${e.message}`); } });
  function lintProm(m, path) {
    const f = m.vfs.stat(path); if (!f) return { errs: [`open ${path}: no such file or directory`], files: [] }; let d; try { d = YAML.parse(f.t) || {}; } catch (e) { if (!(e instanceof YAML.YErr)) throw e; return { errs: [`parsing YAML file ${path}: yaml: line ${e.line}: ${e.message}`], files: [] }; }
    const errs = [], files = [], seen = {}; if (!isMap(d)) return { errs: ['файл має бути набором ключів'], files }; keysOf(d, ['global', 'rule_files', 'scrape_configs', 'alerting', 'remote_write', 'remote_read', 'storage', 'scrape_config_files'], 'prometheus.yml', errs); keysOf(d.global || {}, ['scrape_interval', 'evaluation_interval', 'scrape_timeout', 'external_labels', 'sample_limit'], 'global', errs); ['scrape_interval', 'evaluation_interval'].forEach((k) => { if (d.global?.[k] !== undefined && Number.isNaN(dur(d.global[k]))) errs.push(`global.${k}: not a valid duration string: "${d.global[k]}"`); });
    arr(d.scrape_configs).forEach((j, i) => { const w = `scrape_configs[${i}]`; if (!isMap(j) || !j.job_name) { errs.push(`${w}: job_name is empty`); return; } if (seen[j.job_name]) errs.push(`found multiple scrape configs with job name "${j.job_name}"`); seen[j.job_name] = 1; keysOf(j, ['job_name', 'scrape_interval', 'scrape_timeout', 'metrics_path', 'scheme', 'static_configs', 'relabel_configs', 'metric_relabel_configs', 'sample_limit', 'label_limit', 'honor_labels', 'honor_timestamps', 'params', 'basic_auth', 'authorization', 'tls_config', 'follow_redirects', 'body_size_limit'], `job "${j.job_name}"`, errs); if (j.scrape_interval !== undefined && Number.isNaN(dur(j.scrape_interval))) errs.push(`job "${j.job_name}": not a valid duration string: "${j.scrape_interval}"`); if (j.sample_limit !== undefined && !Number.isInteger(j.sample_limit)) errs.push(`job "${j.job_name}": sample_limit має бути цілим числом`); if (j.static_configs !== undefined && !Array.isArray(j.static_configs)) { errs.push(`job "${j.job_name}": static_configs має бути списком`); j.static_configs = []; } arr(j.static_configs).forEach((s) => { if (!isMap(s)) { errs.push(`job "${j.job_name}": static_configs: очікувався ключ targets`); return; } keysOf(s, ['targets', 'labels'], `job "${j.job_name}": static_configs`, errs); if (!Array.isArray(s.targets)) { errs.push(`job "${j.job_name}": targets має бути списком`); s.targets = []; } s.targets.forEach((t) => { if (/\//.test(String(t))) errs.push(`"${t}" is not a valid hostname`); }); }); relOk(j.relabel_configs, `job "${j.job_name}": relabel_configs`, errs); relOk(j.metric_relabel_configs, `job "${j.job_name}": metric_relabel_configs`, errs); });
    const base = path.replace(/\/[^/]*$/, ''), rules = []; arr(d.rule_files).forEach((g) => globs(m, String(g), base).forEach((p) => { const r = lintRules(m.fs[p].t); files.push({ p, ...r }); rules.push(...r.groups); }));
    return { errs, files, conf: d, rules };
  }
  const bad = (r) => [...r.errs, ...r.files.flatMap((f) => f.errs.map((e) => `${f.p}: ${e}`))];
  const cfg = (argv, d, n) => (argv.find((x) => x.startsWith(`--${n}=`)) || `=${d}`).split('=').slice(1).join('=');
  const listenOn = (argv, d) => { const a = cfg(argv, d, 'web.listen-address'), [ip, port] = a.split(':'); return { ip: ip || '0.0.0.0', port: Number(port) }; };
  SVC.prom = ({ m, proc, argv, say }) => { const r = lintProm(m, cfg(argv, '/etc/prometheus/prometheus.yml', 'config.file')), b = bad(r); if (b.length) { say(`Error loading config err="${b[0]}"`, 3); return 1; } Object.assign(proc, { prom: true, conf: r.conf, rules: r.rules, comm: 'prometheus', cfile: cfg(argv, '/etc/prometheus/prometheus.yml', 'config.file'), life: argv.includes('--web.enable-lifecycle'), listen: [{ ...listenOn(argv, ':9090'), app: 'prom' }] }); say('Server is ready to receive web requests.'); return 0; };
  SVC['prom:reload'] = ({ m, proc }) => { const r = lintProm(m, proc.cfile), b = bad(r); if (b.length) { proc.badReload = true; window.SYS.log(m, 'prometheus.service', `Error reloading config err="${b[0]}"`, 3, 'prometheus', proc.pid); return 1; } proc.badReload = false; proc.conf = r.conf; proc.rules = r.rules; window.SYS.log(m, 'prometheus.service', 'Completed loading of configuration file', 6, 'prometheus', proc.pid); return 0; };
  const J = (o, code) => ({ code: code || 200, headers: { 'content-type': 'application/json' }, body: `${JSON.stringify(o)}\n` });
  const result = (v, t) => (v.t === S ? { resultType: 'scalar', result: [t, fnum(v.v)] } : v.t === M ? { resultType: 'matrix', result: v.l.map((x) => ({ metric: x.l, values: x.p.map(([a, b]) => [a, fnum(b)]) })) } : v.t === STR ? { resultType: 'string', result: [t, v.v] } : { resultType: 'vector', result: v.v.map((x) => ({ metric: x.l, value: [t, fnum(x.v)] })) });
  HTTP.prom = ({ m, proc, req }) => {
    const [p, qs] = req.path.split('?'), q = new URLSearchParams(qs || (req.method === 'POST' ? req.body : '') || ''), t = m.now / 1000; if (p === '/-/healthy' || p === '/-/ready') return { body: 'Prometheus Server is Healthy.\n' };
    if (p === '/-/reload') { if (req.method !== 'POST') return { code: 405, body: 'Only POST or PUT requests allowed' }; if (!proc.life) return { code: 403, body: 'Lifecycle API is not enabled.' }; return SVC['prom:reload']({ m, proc }) ? { code: 500, body: `failed to reload config: ${bad(lintProm(m, proc.cfile))[0]}\n` } : { body: '' }; }
    if (p === '/metrics') { const db = scrape(m); return { body: text([{ n: 'prometheus_tsdb_head_series', g: db.series.length }, { n: 'prometheus_config_last_reload_successful', g: proc.badReload ? 0 : 1 }], t) }; }
    try {
      const db = scrape(m); if (p === '/api/v1/query') return J({ status: 'success', data: result(evaluate(q.get('query') || '', db, t), t) }); if (p === '/api/v1/targets') return J({ status: 'success', data: { activeTargets: db.targets.map((x) => ({ labels: x.l, scrapePool: x.job, scrapeUrl: x.url, health: x.up ? 'up' : 'down', lastError: x.err })), droppedTargets: [] } });
      if (p === '/api/v1/alerts') return J({ status: 'success', data: { alerts: alerts(db, t).map((a) => ({ labels: a.labels, annotations: a.annotations, state: a.state, activeAt: new Date(a.since * 1000).toISOString(), value: fnum(a.value) })) } }); if (p === '/api/v1/rules') return J({ status: 'success', data: { groups: db.rules.map((g) => ({ name: g.name, rules: g.rules })) } });
    } catch (e) { if (!(e instanceof PErr)) throw e; return J({ status: 'error', errorType: 'bad_data', error: e.message }, 400); }
    return p === '/' ? { code: 302, headers: { location: '/query' }, body: '' } : { code: 404, body: '404 page not found\n' };
  };
  /* Сторінка /metrics будь-якого застосунку. */
  const text = (l, t) => { const o = {}; l.forEach((s) => { (o[s.n] ||= []).push(s); }); return Object.entries(o).map(([n, x]) => `# TYPE ${n} ${x[0].c !== undefined ? 'counter' : 'gauge'}\n${x.map((s) => `${show({ __name__: n, ...Object.fromEntries(Object.entries(s.l || {}).map(([k, v]) => [k, String(v)])) }).replace(/", /g, '",')} ${fnum(Number(valueAt(s, t).toPrecision(9)))}\n`).join('')}`).join(''); };
  HTTP.mx = ({ m, proc, req, opt }) => { const p = req.path.split('?')[0], s = proc.mx?.[p]; if (s) return { headers: { 'content-type': 'text/plain; version=0.0.4' }, body: text((m.mx[s] || []).filter((x) => alive(x, m.now / 1000)), m.now / 1000) }; return p === '/' || opt.any ? { body: `${opt.name || proc.comm}: ok\n` } : { code: 404, body: '404 page not found\n' }; };
  /* node_exporter: слухає там, де скаже прапорець. */
  SVC.nodeexp = ({ m, proc, argv, say }) => { proc.listen = [{ ...listenOn(argv, ':9100'), app: 'mx', name: 'Node Exporter' }]; proc.mx = { '/metrics': 'node' }; say(`Listening on address=${proc.listen[0].ip}:${proc.listen[0].port}`); return 0; };

  BIN.promtool = (c) => {
    const m = c.m, [a, b, ...r] = c.a.filter((x) => !/^--?(o|format)=|^--/.test(x));
    if (a === 'check' && b === 'config') { const f = ab(c, r[0] || die('вкажи файл')), x = lintProm(m, f); V(c).read(f, c.user); c.out(`Checking ${r[0]}\n`); if (x.errs.length) { c.err(`${x.errs.map((e) => `  FAILED: ${e}\n`).join('')}`); return 1; } if (x.files.length) c.out(`  SUCCESS: ${x.files.length} rule files found\n`); c.out(` SUCCESS: ${r[0]} is valid prometheus config file syntax\n`); let s = 0; x.files.forEach((y) => { s |= rep(c, y.p, y); }); return s; }
    if (a === 'check' && b === 'rules') { if (!r.length) die('вкажи файл'); return r.reduce((s, f) => s | rep(c, f, lintRules(V(c).read(ab(c, f), c.user))), 0); }
    if (a === 'query' && b === 'instant') { const [u, q] = r; if (!q) die('приклад: promtool query instant http://localhost:9090 \'up\''); const x = fetch(m, `${u.replace(/\/$/, '')}/api/v1/query?query=${encodeURIComponent(q)}`); if (x.err) die(`query error: ${x.err[1]}`); let d; try { d = JSON.parse(x.body); } catch (e) { die(`query error: сервер ${u} не схожий на Prometheus`); } if (d.status !== 'success') { c.err(`query error: ${d.error}\n`); return 1; } const { resultType: t, result: v } = d.data; if (t === 'scalar' || t === 'string') c.out(`${t}: ${v[1]} @[${v[0]}]\n`); else if (!v.length) c.err('(порожня відповідь: жоден ряд не підійшов)\n'); else v.forEach((y) => (y.values ? c.out(`${show(y.metric)} =>\n${y.values.slice(-8).map(([k, z]) => `${z} @[${k}]\n`).join('')}`) : c.out(`${show(y.metric)} => ${y.value[1]} @[${y.value[0]}]\n`))); return 0; }
    return die('у симуляторі є promtool check config ФАЙЛ, promtool check rules ФАЙЛ, promtool query instant АДРЕСА \'запит\'');
  };
  const rep = (c, f, x) => { c.out(`Checking ${f}\n`); if (x.errs.length) { c.err(`  FAILED:\n${x.errs.map((e) => `    ${e}\n`).join('')}`); return 1; } c.out(`  SUCCESS: ${x.groups.reduce((n, g) => n + g.rules.length, 0)} rules found\n`); return 0; };

  // ---------- Alertmanager ----------
  const mat = (s) => { const m = String(s).trim().replace(/^\{(.*)\}$/, '$1').match(/^\s*"?([\w.-]+)"?\s*(=~|!~|!=|=)\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S*))\s*$/); return m ? [m[1], m[2], m[3] ?? m[4] ?? m[5]] : fail(`bad matcher format: ${s}`); };
  const mats = (l) => arr(l).flatMap((s) => (typeof s === 'string' && /^\{.*,.*\}$/.test(s.trim()) ? s.trim().slice(1, -1).split(/,(?=\s*[\w.-]+\s*(?:=|!))/) : [s])).map(mat), rmats = (r) => [...mats(r.matchers), ...Object.entries(r.match || {}).map(([k, v]) => [k, '=', String(v)]), ...Object.entries(r.match_re || {}).map(([k, v]) => [k, '=~', String(v)])];
  const RK = ['receiver', 'group_by', 'group_wait', 'group_interval', 'repeat_interval', 'matchers', 'match', 'match_re', 'continue', 'routes', 'mute_time_intervals', 'active_time_intervals'];
  function lintAm(t) {
    let d; try { d = YAML.parse(t); } catch (e) { if (!(e instanceof YAML.YErr)) throw e; return { errs: [`yaml: line ${e.line}: ${e.message}`] }; } const errs = []; if (!isMap(d)) return { errs: ['файл порожній'] };
    keysOf(d, ['global', 'route', 'receivers', 'inhibit_rules', 'templates', 'time_intervals', 'mute_time_intervals'], 'alertmanager.yml', errs); const rc = arr(d.receivers).map((r) => r?.name); if (!isMap(d.route)) errs.push('no routes provided'); arr(d.receivers).forEach((r) => { if (!isMap(r) || !r.name) errs.push('missing name in receiver'); else Object.keys(r).forEach((k) => { if (k !== 'name' && !/_configs$/.test(k)) errs.push(`receiver "${r.name}": field ${k} not found`); }); }); rc.forEach((n, i) => { if (rc.indexOf(n) !== i) errs.push(`notification config name "${n}" is not unique`); });
    const go = (r, top) => { if (!isMap(r)) { errs.push('порожній маршрут'); return; } keysOf(r, RK, 'route', errs); if (top && !r.receiver) errs.push('root route must specify a default receiver'); if (r.receiver && !rc.includes(r.receiver)) errs.push(`undefined receiver "${r.receiver}" used in route`); try { const l = rmats(r); if (top && l.length) errs.push('root route must not have any matchers'); l.forEach(([, o, v]) => /~/.test(o) && full(v)); } catch (e) { if (!(e instanceof PErr)) throw e; errs.push(e.message); } ['group_wait', 'group_interval', 'repeat_interval'].forEach((k) => { if (r[k] !== undefined && Number.isNaN(dur(r[k]))) errs.push(`${k}: not a valid duration string: "${r[k]}"`); }); if (r.group_by !== undefined && !Array.isArray(r.group_by)) errs.push('group_by має бути списком'); arr(r.routes).forEach((x) => go(x)); }; if (isMap(d.route)) go(d.route, true);
    arr(d.inhibit_rules).forEach((r) => { if (!isMap(r)) { errs.push('порожнє правило в inhibit_rules'); return; } keysOf(r, ['source_matchers', 'target_matchers', 'equal', 'source_match', 'target_match', 'source_match_re', 'target_match_re', 'name'], 'inhibit_rules', errs); if (r.equal !== undefined && !Array.isArray(r.equal)) errs.push('inhibit_rules: equal має бути списком'); try { mats(r.source_matchers); mats(r.target_matchers); } catch (e) { errs.push(e.message); } });
    return { errs, conf: d };
  }
  /* Куди піде алерт: перший дочірній маршрут, що збігся; continue веде далі. */
  function routes(conf, l) { const go = (r, up) => { const me = { receiver: r.receiver ?? up.receiver, group_by: r.group_by ?? up.group_by, group_wait: r.group_wait ?? up.group_wait, repeat_interval: r.repeat_interval ?? up.repeat_interval, id: `${up.id || ''}/${up.k ?? ''}` }, out = []; let k = 0; for (const x of arr(r.routes)) { k++; if (okm(l, rmats(x))) { out.push(...go(x, { ...me, k })); if (!x.continue) break; } } return out.length ? out : [me]; }; return go(conf.route, {}); }
  /* Сповіщення для набору алертів: { receiver, labels, alerts }. Пригнічені не потрапляють нікуди. */
  function notify(conf, list, sil) {
    const inh = (a) => arr(conf.inhibit_rules).some((r) => { const T = [...mats(r.target_matchers), ...rmats({ match: r.target_match, match_re: r.target_match_re })], Q = [...mats(r.source_matchers), ...rmats({ match: r.source_match, match_re: r.source_match_re })]; return okm(a, T) && list.some((b) => b !== a && okm(b, Q) && !(okm(a, Q) && okm(b, T)) && arr(r.equal).every((k) => (a[k] ?? '') === (b[k] ?? ''))); }), hush = (a) => (sil || []).some((s) => okm(a, s.m)), g = new Map(); const muted = [];
    list.forEach((a) => { if (inh(a) || hush(a)) { muted.push(a); return; } routes(conf, a).forEach((r) => { const by = arr(r.group_by), l = Object.fromEntries((by.includes('...') ? Object.keys(a) : by).map((k) => [k, a[k] ?? ''])), id = `${r.id}|${r.receiver}|${key(l)}`; if (!g.has(id)) g.set(id, { receiver: r.receiver, labels: l, wait: r.group_wait, alerts: [] }); g.get(id).alerts.push(a); }); });
    return { sent: [...g.values()], muted };
  }
  SVC.am = ({ m, proc, argv, say }) => { const f = cfg(argv, '/etc/alertmanager/alertmanager.yml', 'config.file'), t = m.vfs.stat(f)?.t; const r = t === undefined ? { errs: [`open ${f}: no such file or directory`] } : lintAm(t); if (r.errs.length) { say(`Loading configuration file failed err="${r.errs[0]}"`, 3); return 1; } Object.assign(proc, { am: true, cfile: f, conf: r.conf, comm: 'alertmanager', listen: [{ ...listenOn(argv, ':9093'), app: 'am' }] }); return 0; };
  SVC['am:reload'] = ({ m, proc }) => { const r = lintAm(m.fs[proc.cfile]?.t || ''); if (r.errs.length) { window.SYS.log(m, 'alertmanager.service', `Loading configuration file failed err="${r.errs[0]}"`, 3, 'alertmanager', proc.pid); return 1; } proc.conf = r.conf; return 0; };
  HTTP.am = ({ m, proc, req }) => { const p = req.path.split('?')[0]; if (p === '/-/reload' && req.method === 'POST') return SVC['am:reload']({ m, proc }) ? { code: 500, body: 'failed to reload config\n' } : { body: '' }; if (p === '/api/v2/alerts') return J((m.alerts || []).map((labels) => ({ labels }))); return p === '/-/healthy' ? { body: 'OK\n' } : { code: 404, body: '404 page not found\n' }; };
  BIN.amtool = (c) => {
    const { o, rest } = flags(c.a, ['config.file', 'alertmanager.url', 'd', 'duration', 'c', 'comment', 'a', 'author']), m = c.m, p = m.procs.find((x) => x.am), [a, b, ...r] = rest, conf = () => { if (o['config.file']) { const x = lintAm(V(c).read(ab(c, o['config.file']), c.user)); if (x.errs.length) die(x.errs[0]); return x.conf; } return p ? p.conf : die('Alertmanager не відповідає: перевір systemctl status alertmanager'); };
    if (a === 'check-config') { const f = b || die('вкажи файл'), x = lintAm(V(c).read(ab(c, f), c.user)); c.out(`Checking '${f}'  `); if (x.errs.length) { c.out(`FAILED: ${x.errs.join('\n  ')}\n`); return 1; } c.out(`SUCCESS\nFound:\n - ${x.conf.global ? 'global config' : 'no global config'}\n - route\n - ${arr(x.conf.inhibit_rules).length} inhibit rules\n - ${arr(x.conf.receivers).length} receivers\n - ${arr(x.conf.templates).length} templates\n`); return 0; }
    if (a === 'config' && b === 'routes' && r[0] === 'test') { const l = Object.fromEntries(r.slice(1).map((x) => { const k = x.indexOf('='); return k < 1 ? die(`expected matcher in format label=value: ${x}`) : [x.slice(0, k), x.slice(k + 1)]; })); c.out(`${routes(conf(), l).map((x) => x.receiver).join(',')}\n`); return 0; }
    if (a === 'config' && b === 'routes') { const go = (x, pre, up) => arr(x.routes).forEach((y, i, l) => { const e = i === l.length - 1; c.out(`${pre}${e ? '└──' : '├──'} {${rmats(y).map(([k, q, v]) => `${k}${q}${JSON.stringify(v)}`).join(',')}}  ${y.continue ? 'continue: true  ' : ''}receiver: ${y.receiver ?? up}\n`); go(y, `${pre}${e ? '    ' : '│   '}`, y.receiver ?? up); }), k = conf(); c.out(`Routing tree:\n.\n└── default-route  receiver: ${k.route.receiver}\n`); go(k.route, '    ', k.route.receiver); return 0; }
    if (a === 'config') { c.out(m.fs[p?.cfile || '/etc/alertmanager/alertmanager.yml']?.t || ''); return 0; }
    if (a === 'alert' && (!b || b === 'query')) { const f = r.map(mat), l = (m.alerts || []).filter((x) => okm(x, f)), n = notify(conf(), m.alerts || [], m.sil); c.out(`${'Alertname'.padEnd(18)} ${'State'.padEnd(11)} Labels\n`); l.forEach((x) => c.out(`${x.alertname.padEnd(18)} ${(n.muted.includes(x) ? 'suppressed' : 'active').padEnd(11)} ${Object.entries(x).filter(([k]) => k !== 'alertname').map(([k, v]) => `${k}=${v}`).join(' ')}\n`)); c.out(`\n(симулятор) З цих алертів вийшло б сповіщень: ${n.sent.length}\n`); n.sent.forEach((s) => c.out(`  → ${s.receiver.padEnd(14)} ${show(s.labels)}: алертів ${s.alerts.length}\n`)); return 0; }
    if (a === 'silence' && b === 'add') { const D = dur(o.d || o.duration || '1h'); if (!(o.c || o.comment)) die('comment required by config'); if (!r.length) die('no matchers specified'); (m.sil ||= []).push({ m: r.map((x) => mat(/[=~]/.test(x) ? x : `alertname=${x}`)), until: m.now / 1000 + D, c: o.c || o.comment }); c.out(`${(m.sil.length * 7919).toString(16).padStart(8, '0')}-3f1c-4d1e-9b7a-0c5e2d7a11f0\n`); return 0; }
    if (a === 'silence') { (m.sil || []).forEach((s) => c.out(`${s.m.map(([k, q, v]) => `${k}${q}${JSON.stringify(v)}`).join(' ')}  до ${strftime(s.until * 1000, '%F %R UTC')}  ${s.c}\n`)); return 0; }
    return die('у симуляторі є amtool check-config ФАЙЛ, config routes [test мітка=значення …], alert query, silence add');
  };

  window.OBS = { parse, evaluate, scrape, alerts, lintRules, lintProm, lintAm, routes, notify, dur, show, key, T0, PErr, tpl };
})();
