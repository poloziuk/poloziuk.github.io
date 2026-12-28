/* Linux-машини в пам’яті вкладки: файлова система, стандартні команди й термінал.
 * Світ: { box: true, host, hosts: { ім’я: машина } }. Машина: { fs, users, groups, procs, units, … }.
 * Усе в машині клонується (functions лежать у реєстрах BIN, SVC, HTTP), тож перевірка може запустити скрипт на копії. */
(function () {
  const { Sh, Parser, ShErr, Incomplete, Flow, inBuf, globRe, posix, escapes } = window.BASH;
  const BIN = (window.BIN = {});
  const die = (m, c) => { throw new ShErr(m, c); };
  const NOW = Date.UTC(2026, 11, 14, 10, 20, 0), DAY = 864e5;

  // ---------- файлова система ----------
  class VFS {
    constructor(m) { this.m = m; }
    abs(p, cwd) { const out = []; (p.startsWith('/') ? p : `${cwd || '/'}/${p}`).split('/').forEach((x) => { if (x === '..') out.pop(); else if (x && x !== '.') out.push(x); }); return `/${out.join('/')}`; }
    real(p, n) { // проходить символічні посилання
      const seg = p.split('/').filter(Boolean); let at = '';
      for (let i = 0; i < seg.length; i++) { at += `/${seg[i]}`; const f = this.m.fs[at]; if (f?.l && (n || 0) < 10) return this.real(this.abs([f.l, ...seg.slice(i + 1)].join('/'), at.replace(/\/[^/]*$/, '')), (n || 0) + 1); }
      return at || '/';
    }
    stat(p) { return this.m.fs[this.real(p)]; }
    names(d) { const r = this.real(d), pre = r === '/' ? '/' : `${r}/`; return Object.keys(this.m.fs).filter((p) => p.startsWith(pre) && p !== '/' && !p.slice(pre.length).includes('/')).map((p) => p.slice(pre.length)).sort(); }
    under(d) { const r = this.real(d); return Object.keys(this.m.fs).filter((p) => p === r || p.startsWith(r === '/' ? '/' : `${r}/`)).sort(); }
    size(f) { return f.d ? 4096 : f.sz ?? new TextEncoder().encode(f.t || '').length; }
    groups(u) { return Object.entries(this.m.groups || {}).filter(([g, l]) => l.includes(u) || g === (this.m.users[u]?.g || u)).map(([g]) => g).concat(this.m.users[u]?.g || u); }
    may(u, f, bit) { if (u === 'root') return true; const s = f.o === u ? 6 : this.groups(u).includes(f.g) ? 3 : 0; return !!((f.m >> s) & bit); }
    walk(p, u) { const seg = this.real(p).split('/').filter(Boolean).slice(0, -1); let at = ''; for (const s of seg) { at += `/${s}`; const f = this.m.fs[at]; if (f && !f.d) die('Not a directory'); if (f && !this.may(u, f, 1)) die('Permission denied'); } }
    read(p, u) {
      this.walk(p, u); const f = this.stat(p);
      if (!f) die('No such file or directory'); if (f.d) die('Is a directory'); if (!this.may(u, f, 4)) die('Permission denied');
      return f.t || '';
    }
    disk(p) { return (this.m.disks || []).filter((d) => d.mount === '/' || p === d.mount || p.startsWith(`${d.mount}/`)).sort((a, b) => b.mount.length - a.mount.length)[0]; }
    used(d) { return d.base + Object.entries(this.m.fs).reduce((s, [p, f]) => s + (f.sz && this.disk(p) === d ? f.sz : 0), 0) + (this.m.held || []).filter((h) => this.disk(h.path) === d).reduce((s, h) => s + h.sz, 0); }
    write(p, t, u, add) {
      const r = this.real(p), f = this.m.fs[r], dir = this.m.fs[r.replace(/\/[^/]*$/, '') || '/'];
      if (r === '/dev/null') return;
      this.walk(r, u);
      if (!dir) die('No such file or directory'); if (!dir.d) die('Not a directory');
      if (f?.d) die('Is a directory');
      if (f ? !this.may(u, f, 2) : !this.may(u, dir, 2)) die('Permission denied');
      const d = this.disk(r); if (t && d && this.used(d) >= d.size) die('No space left on device');
      if (f) { f.t = add ? (f.t || '') + t : t; if (f.sz) { if (add) f.sz += t.length; else delete f.sz; } f.mt = this.m.now; } else this.m.fs[r] = { t, m: 0o644, o: u, g: dir.m & 0o2000 ? dir.g : this.m.users[u]?.g || u, mt: this.m.now };
    }
    mkdir(p, u, up) {
      const r = this.real(p); if (this.m.fs[r]) { if (up && this.m.fs[r].d) return; die('File exists'); }
      const par = r.replace(/\/[^/]*$/, '') || '/'; if (!this.m.fs[par]) { if (!up) die('No such file or directory'); this.mkdir(par, u, true); }
      if (!this.may(u, this.m.fs[par], 2)) die('Permission denied');
      this.m.fs[r] = { d: 1, m: this.m.fs[par].m & 0o2000 ? 0o2755 : 0o755, o: u, g: this.m.fs[par].m & 0o2000 ? this.m.fs[par].g : this.m.users[u]?.g || u, mt: this.m.now };
    }
    rm(p, u) {
      const par = this.m.fs[this.real(p.replace(/\/[^/]*$/, '') || '/')], f = this.m.fs[p] || this.stat(p), key = this.m.fs[p] ? p : this.real(p);
      this.walk(p, u); if (!this.may(u, par, 2) || (par.m & 0o1000 && u !== 'root' && f.o !== u)) die('Permission denied');
      const pr = (this.m.procs || []).find((x) => (x.files || []).includes(key)); if (pr && f.sz) (this.m.held ||= []).push({ path: key, sz: f.sz, pid: pr.pid });
      this.under(key).filter((x) => x === key || f.d).forEach((x) => delete this.m.fs[x]);
    }
  }
  function attach(w) { Object.values(w.hosts).forEach((m) => { Object.defineProperty(m, 'vfs', { value: new VFS(m), configurable: true }); Object.defineProperty(m, 'w', { value: w, configurable: true }); }); return w; }
  const fork = (w) => attach(structuredClone(w));

  /* files: { шлях: текст | { t, m, o, g, sz, age, d, l, prog, svc } } */
  function machine(name, o) {
    const m = {
      name, now: NOW, booted: NOW - 41 * DAY, fs: {}, journal: [], units: {}, loaded: {}, procs: [], ...o,
      users: { root: { uid: 0, home: '/root', sh: '/bin/bash' }, engineer: { uid: 1000, home: '/home/engineer', sh: '/bin/bash' }, ...(o.users || {}) },
      groups: { root: [], sudo: ['engineer'], engineer: [], ...(o.groups || {}) },
    };
    const files = o.files || {}; delete m.files;
    m.fs = {};
    Object.keys(m.users).forEach((u) => { if (!(u in m.groups)) m.groups[u] = []; });
    const dir = (p, x) => { const par = p.replace(/\/[^/]*$/, '') || '/'; if (p !== '/' && !m.fs[par]) dir(par, {}); if (!m.fs[p]) { const u = p.match(/^\/home\/([^/]+)/)?.[1] || 'root'; m.fs[p] = { d: 1, m: 0o755, o: m.users[u] ? u : 'root', g: m.users[u] ? u : 'root', mt: NOW - 90 * DAY }; } Object.assign(m.fs[p], x); };
    ['/', '/bin', '/etc', '/usr/local/bin', '/usr/bin', '/var/log', '/root', '/opt', '/srv', '/run', '/dev/fd', '/etc/systemd/system'].forEach((p) => dir(p, {}));
    dir('/tmp', { m: 0o1777 }); Object.values(m.users).forEach((u) => u.home && dir(u.home, {}));
    m.fs['/dev/null'] = { t: '', m: 0o666, o: 'root', g: 'root', mt: NOW };
    const passwd = Object.entries(m.users).map(([n, u]) => `${n}:x:${u.uid}:${u.uid}::${u.home}:${u.sh || '/usr/sbin/nologin'}`).join('\n');
    const base = { '/etc/hostname': `${name}\n`, '/etc/hosts': '127.0.0.1 localhost\n', '/etc/passwd': `${passwd}\n`, '/etc/os-release': 'NAME="Ubuntu"\nVERSION_ID="24.04"\n' };
    Object.entries({ ...base, ...files }).forEach(([p, v]) => {
      const x = typeof v === 'string' ? { t: v } : v, { age, ...r } = x, u = p.match(/^\/home\/([^/]+)/)?.[1];
      if (r.d) { dir(p, r); return; }
      dir(p.replace(/\/[^/]*$/, '') || '/', {});
      const own = m.users[u] ? u : 'root';
      m.fs[p] = { t: '', m: r.prog || /^#!/.test(r.t || '') ? 0o755 : 0o644, o: own, g: own, mt: NOW - (age ?? 3) * DAY, ...r };
      if (r.o && !r.g) m.fs[p].g = r.o;
    });
    return m;
  }
  const world = (hosts, o) => { const w = attach({ box: true, host: Object.keys(hosts)[0], hosts, ...o }); Object.values(hosts).forEach((m) => window.SYS?.boot(m)); return w; };

  // ---------- допоміжне ----------
  const lines = (t) => { const l = t.split('\n'); if (l[l.length - 1] === '') l.pop(); return l; };
  /* Прапорці: takes перелічує ті, що мають значення. */
  function flags(a, takes) {
    const o = {}, rest = []; takes = takes || [];
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      if (x === '--') { rest.push(...a.slice(i + 1)); break; }
      if (/^--\w/.test(x)) { const [k, ...v] = x.slice(2).split('='); o[k] = v.length ? v.join('=') : takes.includes(k) ? a[++i] : true; } else if (/^-./.test(x) && !/^-\d+$/.test(x)) { for (let j = 1; j < x.length; j++) { if (takes.includes(x[j])) { o[x[j]] = x.slice(j + 1) || a[++i]; break; } o[x[j]] = true; } } else rest.push(x);
    }
    return { o, rest };
  }
  /* Текст із файлів або зі stdin; про відсутній файл пише й рахує помилку. */
  function each(c, fs, fn) {
    let st = 0;
    if (!fs.length) fs = ['-'];
    fs.forEach((f) => { let t; try { t = f === '-' ? c.stdin() : c.m.vfs.read(c.m.vfs.abs(f, c.cwd), c.user); } catch (e) { if (!(e instanceof ShErr)) throw e; c.err(`${c.name}: ${f}: ${e.message}\n`); st = c.name === 'grep' ? 2 : 1; return; } fn(t, f); });
    return st;
  }
  const hum = (n, f) => { if (n < 1024) return f ? String(n) : `${n}`; const u = 'KMGTP'; let i = -1; do { n /= 1024; i++; } while (n >= 1024 && i < 4); return (n < 10 ? (Math.ceil(n * 10) / 10).toFixed(1) : String(Math.ceil(n))) + u[i]; };
  const bytes = (s) => { const m = String(s).match(/^(\d+(?:\.\d+)?)([KMGT]?)i?B?$/i); return m ? Number(m[1]) * 1024 ** ' KMGT'.indexOf(m[2].toUpperCase() || ' ') : NaN; };
  /* Регулярний вираз grep і sed → JS. ere: розширений синтаксис. */
  function rx(s, ere, fl) {
    let r = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\') { const n = s[++i]; if (n === undefined) die('Trailing backslash', 2); if (!ere && '(){}+?|'.includes(n)) r += n; else if (n === '<' || n === '>') r += '\\b'; else r += `\\${n}`; } else if (c === '[') { const m = s.slice(i).match(/^\[\^?\]?(?:\[:\w+:\]|[^\]])*\]/); if (!m) die('Unmatched [, [^, [:, [., or [=', 2); r += posix(m[0]).replace(/\\(?![wsdnt\]\\-])/g, '\\\\'); i += m[0].length - 1; } else if (!ere && '(){}+?|'.includes(c)) r += `\\${c}`; else if (!ere && c === '*' && !r) r += '\\*'; else r += c;
    }
    try { return new RegExp(r, fl || ''); } catch (e) { return die(`Invalid regular expression: ${s}`, 2); }
  }
  const modeStr = (f) => { const s = (n) => (n & 4 ? 'r' : '-') + (n & 2 ? 'w' : '-') + (n & 1 ? 'x' : '-'), x = (s(f.m >> 6) + s((f.m >> 3) & 7) + s(f.m & 7)).split(''); if (f.m & 0o4000) x[2] = x[2] === 'x' ? 's' : 'S'; if (f.m & 0o2000) x[5] = x[5] === 'x' ? 's' : 'S'; if (f.m & 0o1000) x[8] = x[8] === 'x' ? 't' : 'T'; return (f.l ? 'l' : f.d ? 'd' : '-') + x.join(''); };
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const p2 = (n, w) => String(n).padStart(w || 2, '0');
  function strftime(t, f) { const d = new Date(t), g = { Y: d.getUTCFullYear(), m: p2(d.getUTCMonth() + 1), d: p2(d.getUTCDate()), e: String(d.getUTCDate()).padStart(2), H: p2(d.getUTCHours()), M: p2(d.getUTCMinutes()), S: p2(d.getUTCSeconds()), s: Math.floor(t / 1000), y: p2(d.getUTCFullYear() % 100), j: p2(Math.floor((t - Date.UTC(d.getUTCFullYear(), 0, 1)) / DAY) + 1, 3), u: d.getUTCDay() || 7, w: d.getUTCDay(), a: DOW[d.getUTCDay()].slice(0, 3), A: DOW[d.getUTCDay()], b: MON[d.getUTCMonth()], B: MON[d.getUTCMonth()], Z: 'UTC', z: '+0000', N: '000000000', f: '000000', n: '\n', '%': '%' }; return f.replace(/%F/g, '%Y-%m-%d').replace(/%T/g, '%H:%M:%S').replace(/%R/g, '%H:%M').replace(/%-?([A-Za-z%])/g, (x, k) => (k in g ? (x[1] === '-' ? String(Number(g[k])) : g[k]) : x)); }
  function when(s, now) {
    let m; s = s.trim(); if (s === 'now' || s === '') return now; if (s === 'yesterday') return now - DAY; if (s === 'tomorrow') return now + DAY; if (s === 'today') return now;
    if ((m = s.match(/^@(\d+)$/))) return m[1] * 1000;
    if ((m = s.match(/^([-+]?\d+)\s*(second|sec|minute|min|hour|day|week|month|year)s?(\s+ago)?$/))) return now + Number(m[1]) * (m[3] ? -1 : 1) * { sec: 1e3, second: 1e3, min: 6e4, minute: 6e4, hour: 36e5, day: DAY, week: 7 * DAY, month: 30 * DAY, year: 365 * DAY }[m[2]];
    const t = Date.parse(/^\d{4}-\d\d-\d\d$/.test(s) ? `${s}T00:00:00Z` : /Z|[+-]\d\d:?\d\d$|GMT|UTC/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
    return Number.isNaN(t) ? die(`invalid date '${s}'`) : t;
  }

  // ---------- файли ----------
  const V = (c) => c.m.vfs, ab = (c, p) => c.m.vfs.abs(p, c.cwd);
  const tryDo = (c, what, fn) => { try { fn(); return 0; } catch (e) { if (!(e instanceof ShErr)) throw e; c.err(`${c.name}: ${what}: ${e.message}\n`); return 1; } };
  BIN.cat = (c) => { const { o, rest } = flags(c.a); let n = 0; return each(c, rest, (t) => c.out(o.n ? lines(t).map((l) => `${String(++n).padStart(6)}\t${l}\n`).join('') : t)); };
  BIN.less = BIN.more = BIN.cat;
  BIN.ls = (c) => {
    const { o, rest } = flags(c.a), v = V(c); let st = 0;
    const row = (p, n) => { const f = c.m.fs[p] || v.stat(p), s = f.l ? f.l.length : v.size(f); return o.l || o.n ? [modeStr(f.l ? { ...f, m: 0o777 } : f), f.d ? '2' : '1', f.o, f.g, o.h ? hum(s) : String(s), strftime(f.mt, c.m.now - f.mt > 180 * DAY ? '%b %e  %Y' : '%b %e %R'), n + (f.l ? ` -> ${f.l}` : '')] : [n]; };
    const show = (rows) => { if (!o.l) return rows.forEach((r) => c.out(`${r[0]}\n`)); const w = [1, 2, 3, 4].map((i) => Math.max(...rows.map((r) => r[i].length))); rows.forEach((r) => c.out(`${r[0]} ${r[1].padStart(w[0])} ${r[2].padEnd(w[1])} ${r[3].padEnd(w[2])} ${r[4].padStart(w[3])} ${r[5]} ${r[6]}\n`)); };
    const sort = (l, path) => { if (o.t) l.sort((x, y) => c.m.fs[path(y)].mt - c.m.fs[path(x)].mt); if (o.S) l.sort((x, y) => v.size(c.m.fs[path(y)]) - v.size(c.m.fs[path(x)])); if (o.r) l.reverse(); return l; };
    const list = rest.length ? rest : ['.'], files = [], dirs = [];
    list.forEach((p) => { const f = v.stat(ab(c, p)); if (!f) { c.err(`ls: cannot access '${p}': No such file or directory\n`); st = 2; } else if (f.d && !o.d) dirs.push(p); else files.push(p); });
    if (files.length) show(files.map((p) => row(ab(c, p), p)));
    if (o.R) for (let i = 0; i < dirs.length; i++) dirs.splice(i + 1, 0, ...v.names(v.real(ab(c, dirs[i]))).filter((n) => (o.a || o.A || n[0] !== '.') && c.m.fs[`${v.real(ab(c, dirs[i]))}/${n}`]?.d).map((n) => `${dirs[i].replace(/\/$/, '')}/${n}`));
    dirs.forEach((p, i) => {
      const full = v.real(ab(c, p)), d = c.m.fs[full];
      if (!v.may(c.user, d, 4)) { c.err(`ls: cannot open directory '${p}': Permission denied\n`); st = 2; return; }
      if (list.length > 1 || o.R) c.out(`${i || files.length ? '\n' : ''}${p}:\n`);
      const path = (n) => (full === '/' ? `/${n}` : `${full}/${n}`), l = sort(v.names(full).filter((n) => o.a || o.A || !n.startsWith('.')), path);
      if (o.l) c.out(`total ${l.length * 4}\n`);
      if (l.length) show(l.map((n) => row(path(n), n)));
    });
    return st;
  };
  BIN.touch = (c) => flags(c.a, ['d', 't']).rest.reduce((s, p) => tryDo(c, `cannot touch '${p}'`, () => { const { o } = flags(c.a, ['d', 't']); V(c).write(ab(c, p), '', c.user, true); const f = V(c).stat(ab(c, p)); f.mt = o.d ? when(o.d, c.m.now) : c.m.now; }) || s, 0);
  BIN.mkdir = (c) => { const { o, rest } = flags(c.a, ['m']); if (!rest.length) die('missing operand'); return rest.reduce((s, p) => tryDo(c, `cannot create directory '${p}'`, () => { V(c).mkdir(ab(c, p), c.user, o.p); if (o.m) V(c).stat(ab(c, p)).m = parseInt(o.m, 8); }) || s, 0); };
  BIN.rmdir = (c) => c.a.reduce((s, p) => tryDo(c, `failed to remove '${p}'`, () => { if (V(c).names(ab(c, p)).length) die('Directory not empty'); V(c).rm(ab(c, p), c.user); }) || s, 0);
  BIN.rm = (c) => {
    const { o, rest } = flags(c.a), deep = o.r || o.R || o.recursive, f = o.f || o.force;
    if (!rest.length && !f) die('missing operand');
    return rest.reduce((s, p) => { const x = ab(c, p); if (x === '/') { c.err("rm: it is dangerous to operate recursively on '/'\n"); return 1; } const n = c.m.fs[x] || V(c).stat(x); if (!n) { if (f) return s; c.err(`rm: cannot remove '${p}': No such file or directory\n`); return 1; } if (n.d && !deep) { c.err(`rm: cannot remove '${p}': Is a directory\n`); return 1; } return tryDo(c, `cannot remove '${p}'`, () => V(c).rm(x, c.user)) || s; }, 0);
  };
  const copy = (move) => (c) => {
    const { o, rest } = flags(c.a), v = V(c); if (rest.length < 2) die(rest.length ? `missing destination file operand after '${rest[0]}'` : 'missing file operand');
    const to = rest.pop(), dst = v.stat(ab(c, to)); let st = 0;
    if (rest.length > 1 && !dst?.d) die(`target '${to}' is not a directory`);
    rest.forEach((s) => {
      const from = v.real(ab(c, s)), f = c.m.fs[from]; if (!f) { c.err(`${c.name}: cannot stat '${s}': No such file or directory\n`); st = 1; return; }
      if (f.d && !move && !o.r && !o.a && !o.R) { c.err(`cp: -r not specified; omitting directory '${s}'\n`); st = 1; return; }
      if (/\/$/.test(to) && !dst?.d && !f.d) { c.err(`${c.name}: cannot ${move ? 'move' : 'create regular file'} ${move ? `'${s}' to ` : ''}'${to}': Not a directory\n`); st = 1; return; }
      const t = v.real(dst?.d ? ab(c, `${to}/${s.replace(/\/+$/, '').split('/').pop()}`) : ab(c, to));
      if (t === from) { c.err(`${c.name}: '${s}' and '${to}' are the same file\n`); st = 1; return; }
      if (o.n && c.m.fs[t]) return;
      st = tryDo(c, move ? `cannot move '${s}' to '${to}'` : `cannot create regular file '${to}'`, () => {
        if (!f.d && !move) v.read(from, c.user);
        const old = c.m.fs[t];
        const merge = f.d && old?.d && !move; if (!merge) { v.write(`${t}`, '', c.user); if (!old) delete c.m.fs[t]; } else if (!v.may(c.user, old, 2)) die('Permission denied');
        v.under(from).forEach((p) => { if (merge && c.m.fs[p].d && c.m.fs[t + p.slice(from.length)]?.d) return; const n = structuredClone(c.m.fs[p]); if (!move && !o.p && !o.a) { n.mt = c.m.now; const ex = c.m.fs[t + p.slice(from.length)]; n.o = ex?.o || c.user; n.g = ex?.g || c.m.users[c.user]?.g || c.user; if (ex) n.m = ex.m; } c.m.fs[t + p.slice(from.length)] = n; });
        if (move) v.rm(from, c.user);
        if (o.v) c.out(move ? `renamed '${s}' -> '${to}'\n` : `'${s}' -> '${to}'\n`);
      }) || st;
    });
    return st;
  };
  BIN.cp = copy(false); BIN.mv = copy(true);
  BIN.ln = (c) => { const { o, rest } = flags(c.a), [s, d] = rest; if (!d) die('missing file operand'); const isD = V(c).stat(ab(c, d))?.d && !o.n, p = isD ? ab(c, `${d}/${s.split('/').pop()}`) : ab(c, d); if (c.m.fs[p]) { if (!o.f) die(`failed to create symbolic link '${d}': File exists`); delete c.m.fs[p]; } V(c).write(p, '', c.user); c.m.fs[p] = o.s ? { l: s, m: 0o777, o: c.user, g: c.user, mt: c.m.now } : { ...V(c).stat(ab(c, s)) }; };
  BIN.readlink = (c) => { const { o, rest } = flags(c.a), p = ab(c, rest[0]); if (o.f) c.out(`${V(c).real(p)}\n`); else if (c.m.fs[p]?.l) c.out(`${c.m.fs[p].l}\n`); else return 1; return 0; };
  BIN.realpath = (c) => c.out(`${V(c).real(ab(c, c.a[0]))}\n`);
  BIN.basename = (c) => { let b = (c.a[0] ?? die('missing operand')).replace(/\/+$/, '').split('/').pop(); if (c.a[1] && b.endsWith(c.a[1]) && b !== c.a[1]) b = b.slice(0, -c.a[1].length); c.out(`${b}\n`); };
  BIN.dirname = (c) => { const p = (c.a[0] ?? die('missing operand')).replace(/\/+$/, ''); c.out(`${p.includes('/') ? p.replace(/\/[^/]*$/, '') || '/' : '.'}\n`); };
  BIN.mktemp = (c) => { const { o, rest } = flags(c.a, ['p']), n = (c.m._tmp = (c.m._tmp || 0) + 1), p = rest[0] ? ab(c, rest[0].replace(/X{3,}/, `x7Kq${n}`)) : `/tmp/tmp.x7Kq${n}`; if (o.d) V(c).mkdir(p, c.user); else V(c).write(p, '', c.user); V(c).stat(p).m = o.d ? 0o700 : 0o600; c.out(`${p}\n`); };
  BIN.stat = (c) => { const { o, rest } = flags(c.a, ['c', 'format']), fm = o.c || o.format; return rest.reduce((s, p) => { const f = V(c).stat(ab(c, p)); if (!f) { c.err(`stat: cannot statx '${p}': No such file or directory\n`); return 1; } const g = { a: (f.m & 0o7777).toString(8), A: modeStr(f), U: f.o, G: f.g, s: V(c).size(f), n: p, Y: Math.floor(f.mt / 1000), y: strftime(f.mt, '%F %T.000000000 +0000'), F: f.d ? 'directory' : 'regular file' }; c.out(fm ? `${escapes(fm).replace(/%(\w)/g, (x, k) => g[k] ?? x)}\n` : `  File: ${p}\n  Size: ${g.s}\t${g.F}\nAccess: (${p2(g.a, 4)}/${g.A})  Uid: ${f.o}   Gid: ${f.g}\nModify: ${g.y}\n`); return s; }, 0); };
  BIN.file = (c) => c.a.forEach((p) => { const f = V(c).stat(ab(c, p)); c.out(`${p}: ${!f ? 'cannot open (No such file or directory)' : f.d ? 'directory' : /\r\n/.test(f.t) ? 'ASCII text, with CRLF line terminators' : /^#!/.test(f.t) ? 'script, ASCII text executable' : 'ASCII text'}\n`); });
  BIN.tree = (c) => { const r = V(c).real(ab(c, flags(c.a).rest[0] || '.')); V(c).under(r).filter((p) => p !== r).forEach((p) => c.out(`${'  '.repeat(p.slice(r.length).split('/').length - 2)}${p.split('/').pop()}${c.m.fs[p].d ? '/' : ''}\n`)); };
  BIN.find = (c) => {
    const a = [...c.a], roots = []; while (a.length && !/^[-!(]/.test(a[0])) roots.push(a.shift()); if (!roots.length) roots.push('.');
    let max = Infinity, min = 0, acted = false; const all = []; let i = 0, st = 0;
    const num = (s, v) => (s[0] === '+' ? v > Number(s.slice(1)) : s[0] === '-' ? v < Number(s.slice(1)) : v === Number(s));
    const runx = (args, files) => { const s = c.sh.sub(); s.io = { in: inBuf(''), out: c.out, err: c.err }; const full = args.flatMap((x) => (x === '{}' ? files : [files.length === 1 ? x.split('{}').join(files[0]) : x])); try { return s.call(full[0], full.slice(1)) === 0; } catch (e) { if (e instanceof Flow && e.kind === 'exit') return e.n === 0; throw e; } };
    const batch = [];
    const or = () => { const l = [and()]; while (a[i] === '-o' || a[i] === '-or') { i++; l.push(and()); } return (x) => l.some((f) => f(x)); };
    const and = () => { const l = []; while (i < a.length && a[i] !== '-o' && a[i] !== '-or' && a[i] !== ')') { if (a[i] === '-a') { i++; continue; } l.push(not()); } return (x) => l.every((f) => f(x)); };
    const not = () => {
      const t = a[i++];
      if (t === '!' || t === '-not') { const f = not(); return (x) => !f(x); }
      if (t === '(') { const f = or(); i++; return f; }
      const v = () => a[i++] ?? die(`missing argument to \`${t}'`);
      switch (t) {
        case '-name': case '-iname': { const re = new RegExp(`^${globRe(v())}$`, t === '-iname' ? 'i' : ''); return (x) => re.test(x.path.split('/').pop()); }
        case '-path': { const re = new RegExp(`^${globRe(v())}$`); return (x) => re.test(x.show); }
        case '-type': { const k = v(); return (x) => (k === 'd' ? !!x.f.d : k === 'l' ? !!x.f.l : !x.f.d && !x.f.l); }
        case '-mtime': { const n = v(); return (x) => num(n, Math.floor((c.m.now - x.f.mt) / DAY)); }
        case '-mmin': { const n = v(); return (x) => num(n, Math.floor((c.m.now - x.f.mt) / 6e4)); }
        case '-size': { const n = v(), m = n.match(/^([+-]?)(\d+)([ckMG]?)$/) || die(`Invalid argument \`${n}' to -size`), u = { c: 1, k: 1024, M: 1048576, G: 1073741824, '': 512 }[m[3]]; return (x) => num(m[1] + m[2], Math.ceil(V(c).size(x.f) / u)); }
        case '-user': { const n = v(); return (x) => x.f.o === n; } case '-group': { const n = v(); return (x) => x.f.g === n; }
        case '-perm': { const n = v(), k = parseInt(n.replace(/^[-/]/, ''), 8); return (x) => (n[0] === '-' ? (x.f.m & k) === k : n[0] === '/' ? !!(x.f.m & k) : (x.f.m & 0o7777) === k); }
        case '-newer': { const r = V(c).stat(ab(c, v())); return (x) => x.f.mt > r.mt; }
        case '-empty': return (x) => (x.f.d ? !V(c).names(x.path).length : !V(c).size(x.f));
        case '-maxdepth': max = Number(v()); return () => true; case '-mindepth': min = Number(v()); return () => true;
        case '-xdev': case '-mount': return () => true;
        case '-print': acted = true; return (x) => { c.out(`${x.show}\n`); return true; };
        case '-print0': acted = true; return (x) => { c.out(`${x.show}\0`); return true; };
        case '-delete': acted = true; return (x) => { try { V(c).rm(x.path, c.user); return true; } catch (e) { c.err(`find: cannot delete '${x.show}': ${e.message}\n`); st = 1; return false; } };
        case '-exec': { acted = true; const r = []; while (i < a.length && a[i] !== ';' && a[i] !== '+') r.push(a[i++]); if (i >= a.length) die("missing argument to `-exec'"); if (a[i++] === ';') return (x) => runx(r, [x.show]); return (x) => { batch.push(x.show); batch.cmd = r; return true; }; }
        default: return die(`unknown predicate \`${t}'`);
      }
    };
    const f = or();
    roots.forEach((r) => { const root = V(c).real(ab(c, r)); if (!c.m.fs[root]) { c.err(`find: '${r}': No such file or directory\n`); st = 1; return; } V(c).under(root).forEach((p) => { const n = p === root ? 0 : p.slice(root === '/' ? 0 : root.length).split('/').length - 1; if (n >= min && n <= max) all.push({ path: p, show: p === root ? r : `${r.replace(/\/$/, '')}${root === '/' ? p : p.slice(root.length)}`, f: c.m.fs[p] }); }); });
    all.forEach((x) => { if (c.m.fs[x.path] && f(x) && !acted) c.out(`${x.show}\n`); });
    if (batch.length) runx(batch.cmd, batch);
    return st;
  };
  BIN.xargs = (c) => {
    const a = [...c.a], o = {}; while (/^-/.test(a[0] || '')) { const x = a.shift(); if (/^-[nIPLd]$/.test(x)) o[x[1]] = a.shift(); else if (/^-[nIPLd]/.test(x)) o[x[1]] = x.slice(2); else [...x.slice(1)].forEach((k) => { o[k] = true; }); }
    const t = c.stdin(), items = o[0] ? t.split('\0').filter(Boolean) : o.I ? lines(t).map((x) => x.trim()).filter(Boolean) : o.d ? t.replace(/\n$/, '').split(escapes(o.d)) : (t.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((x) => x.replace(/^(["'])(.*)\1$/, '$2'));
    if (!items.length && (o.r || o.I)) return 0;
    if (!a.length) a.push('echo');
    const run = (x) => { const s = c.sh.sub(); s.io = { in: inBuf(''), out: c.out, err: c.err }; try { return s.call(x[0], x.slice(1)); } catch (e) { if (e instanceof Flow && e.kind === 'exit') return e.n; throw e; } };
    let bad = 0;
    if (o.I) items.forEach((x) => { if (run(a.map((y) => y.split(o.I).join(x)))) bad = 123; }); else { const n = Number(o.n || o.L) || items.length || 1; for (let i = 0; i < Math.max(items.length, 1); i += n) if (run([...a, ...items.slice(i, i + n)])) bad = 123; }
    return bad;
  };

  // ---------- текст ----------
  const count = (c, def) => { const { o, rest } = flags(c.a, ['n', 'c']), q = c.a.find((x) => /^-\d+$/.test(x)); return { o, n: o.n ?? (q ? q.slice(1) : def), fs: rest.filter((x) => !/^-\d+$/.test(x)) }; };
  BIN.head = (c) => { const { n, fs, o } = count(c, '10'); return each(c, fs, (t, f) => { if (fs.length > 1) c.out(`==> ${f} <==\n`); if (o.c) { c.out(t.slice(0, Number(o.c))); return; } const l = lines(t), r = Number(n) < 0 ? l.slice(0, Number(n)) : l.slice(0, Number(n)); if (r.length) c.out(`${r.join('\n')}\n`); }); };
  BIN.tail = (c) => { const { n, fs, o } = count(c, '10'); return each(c, fs.filter((x) => x !== '-f'), (t, f) => { if (fs.length > 1) c.out(`==> ${f} <==\n`); if (o.c) { c.out(t.slice(-Number(o.c))); return; } const l = lines(t), r = /^\+/.test(n) ? l.slice(Number(n) - 1) : Number(n) ? l.slice(-Number(n)) : []; if (r.length) c.out(`${r.join('\n')}\n`); }); };
  BIN.wc = (c) => { const { o, rest } = flags(c.a), k = ['l', 'w', 'c', 'm'].filter((x) => o[x]), sum = [0, 0, 0]; const show = (v, f) => { const r = { l: v[0], w: v[1], c: v[2], m: v[2] }, l = (k.length ? k : ['l', 'w', 'c']).map((x) => r[x]); c.out(`${l.length === 1 ? l[0] : l.map((x) => String(x).padStart(4)).join(' ')}${f === '-' ? '' : ` ${f}`}\n`); }; const st = each(c, rest, (t, f) => { const v = [t.split('\n').length - 1, (t.match(/\S+/g) || []).length, o.m ? t.length : new TextEncoder().encode(t).length]; v.forEach((x, i) => { sum[i] += x; }); show(v, f); }); if (rest.length > 1) show(sum, 'total'); return st; };
  BIN.tac = (c) => each(c, flags(c.a).rest, (t) => c.out(`${lines(t).reverse().join('\n')}\n`));
  BIN.rev = (c) => each(c, c.a, (t) => c.out(`${lines(t).map((l) => [...l].reverse().join('')).join('\n')}\n`));
  BIN.nl = (c) => each(c, flags(c.a).rest, (t) => { let n = 0; lines(t).forEach((l) => c.out(l ? `${String(++n).padStart(6)}\t${l}\n` : '\n')); });
  BIN.grep = (c) => {
    if (c.name === 'egrep') c.a.unshift('-E');
    const { o, rest } = flags(c.a, ['e', 'A', 'B', 'C', 'm', 'f', 'include', 'exclude-dir']), pat = o.e ?? rest.shift() ?? die('Usage: grep [OPTION]... PATTERNS [FILE]...', 2);
    let src = pat; const v = V(c); let ere = o.E || o.P; if (o.F) { src = pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); ere = true; }
    let re = rx(src, ere, o.i ? 'gi' : 'g'); if (o.w) re = new RegExp(`\\b(?:${re.source})\\b`, re.flags); if (o.x) re = new RegExp(`^(?:${re.source})$`, re.flags);
    let fs = rest, hits = 0; if (o.r || o.R) fs = (rest.length ? rest : ['.']).flatMap((d) => { const r = v.real(ab(c, d)); return v.under(r).filter((p) => !c.m.fs[p].d && (!o.include || new RegExp(`^${globRe(o.include)}$`).test(p.split('/').pop()))).map((p) => (p === r ? d : `${d.replace(/\/$/, '')}${p.slice(r.length)}`)); });
    const many = (fs.length > 1 || o.r || o.R || o.H) && !o.h, B = Number(o.B || o.C || 0), A = Number(o.A || o.C || 0), M = o.m ? Number(o.m) : Infinity;
    const test = (l) => { re.lastIndex = 0; return re.test(l) !== !!o.v; };
    const st = each(o.s ? { ...c, err() {} } : c, fs, (t, f) => {
      const L = lines(t), pre = many ? `${f === '-' ? '(standard input)' : f}:` : ''; let n = 0, last = -1;
      const put = (i, sep) => { if (i <= last) return; if ((A || B) && last >= 0 && i > last + 1) c.out('--\n'); c.out(`${many ? pre.slice(0, -1) + sep : ''}${o.n ? `${i + 1}${sep}` : ''}${L[i]}\n`); last = i; };
      for (let i = 0; i < L.length && n < M; i++) {
        if (!test(L[i])) continue;
        n++; if (o.q || o.c || o.l || o.L) continue;
        if (o.o) { (L[i].match(re) || []).filter(Boolean).forEach((x) => c.out(`${pre}${o.n ? `${i + 1}:` : ''}${x}\n`)); continue; }
        for (let j = Math.max(0, i - B); j < i; j++) put(j, '-'); put(i, ':'); for (let j = i + 1; j <= Math.min(L.length - 1, i + A); j++) if (!test(L[j])) put(j, '-'); else break;
      }
      hits += n;
      if (o.q) return; if (o.c) c.out(`${pre}${n}\n`); if (o.l && n) c.out(`${f}\n`); if (o.L && !n) c.out(`${f}\n`);
    });
    return hits ? (o.q ? 0 : st) : st || 1;
  };
  BIN.egrep = (c) => BIN.grep(c); BIN.zgrep = BIN.grep; BIN.zcat = BIN.cat;
  BIN.sort = (c) => {
    const { o, rest } = flags(c.a, ['k', 't', 'o']); let L = []; const st = each(c, rest, (t) => { L.push(...lines(t)); });
    const key = (l) => { if (!o.k) return l; const m = String(o.k).match(/^(\d+)(?:\.\d+)?([a-zA-Z]*)(?:,(\d+))?([a-zA-Z]*)/), f = o.t ? l.split(o.t) : l.trim().split(/\s+/); return f.slice(m[1] - 1, m[3] ? +m[3] : undefined).join(o.t || ' '); };
    const fl = o.k ? String(o.k).replace(/[\d,.]/g, '') : '', num = o.n || /n/.test(fl), h = o.h || /h/.test(fl), rv = o.r || /r/.test(fl), val = (s) => (h ? (bytes((s.match(/^[\d.]+[KMGT]?/i) || ['0'])[0]) || 0) : parseFloat(s) || 0);
    const cmp = (a, b) => { const x = key(a), y = key(b); let r = num || h ? val(x) - val(y) : o.V ? x.localeCompare(y, 'en', { numeric: true }) : o.f ? (x.toLowerCase() < y.toLowerCase() ? -1 : +(x.toLowerCase() > y.toLowerCase())) : x < y ? -1 : +(x > y); if (rv) r = -r; return r || (o.s || o.u ? 0 : (a < b ? -1 : +(a > b)) * (o.r ? -1 : 1)); };
    L.sort(cmp); if (o.u) L = L.filter((l, i) => !i || cmp(L[i - 1], l) !== 0);
    const t = L.length ? `${L.join('\n')}\n` : ''; if (o.o) V(c).write(ab(c, o.o), t, c.user); else c.out(t); return st;
  };
  BIN.uniq = (c) => { const { o, rest } = flags(c.a); return each(c, rest, (t) => { const g = []; lines(t).forEach((l) => { const p = g[g.length - 1]; if (p && (o.i ? p[0].toLowerCase() === l.toLowerCase() : p[0] === l)) p[1]++; else g.push([l, 1]); }); g.filter((x) => (o.d ? x[1] > 1 : o.u ? x[1] === 1 : true)).forEach(([l, n]) => c.out(`${o.c ? `${String(n).padStart(7)} ` : ''}${l}\n`)); }); };
  BIN.cut = (c) => { const { o, rest } = flags(c.a, ['d', 'f', 'c', 'b', 'output-delimiter']), sp = o.f || o.c || o.b || die('you must specify a list of bytes, characters, or fields'), d = o.d ?? '\t', rs = sp.split(',').map((x) => { const m = x.match(/^(\d*)(-?)(\d*)$/); return [Number(m[1] || 1), m[2] ? Number(m[3] || Infinity) : Number(m[1])]; }); return each(c, rest, (t) => lines(t).forEach((l) => { const p = o.f ? l.split(d) : [...l]; if (o.f && p.length === 1) { if (!o.s) c.out(`${l}\n`); return; } c.out(`${p.filter((_, i) => rs.some(([a, b]) => i + 1 >= a && i + 1 <= b)).join(o.f ? o['output-delimiter'] ?? d : '')}\n`); })); };
  BIN.tr = (c) => {
    const { o, rest } = flags(c.a), set = (s) => { s = escapes(posix(s).replace(/\\s/g, ' \\t\\n\\r')); const r = []; for (let i = 0; i < s.length; i++) { if (s[i + 1] === '-' && s[i + 2]) { for (let k = s.charCodeAt(i); k <= s.charCodeAt(i + 2); k++) r.push(String.fromCharCode(k)); i += 2; } else r.push(s[i]); } return r; };
    const A = set(rest[0] ?? die('missing operand')), B = rest[1] !== undefined ? set(rest[1]) : null, comp = o.c || o.C, hit = (x) => A.includes(x) !== !!comp; let t = [...c.stdin()];
    if (o.d) t = t.filter((x) => !hit(x)); else if (B) t = t.map((x) => (hit(x) ? (comp ? B[B.length - 1] : B[Math.min(A.indexOf(x), B.length - 1)]) : x));
    if (o.s) { const S = B || A; t = t.filter((x, i) => !(i && t[i - 1] === x && (B ? S.includes(x) : hit(x)))); }
    c.out(t.join(''));
  };
  BIN.tee = (c) => { const { o, rest } = flags(c.a), t = c.stdin(); c.out(t); return rest.reduce((s, f) => tryDo(c, f, () => V(c).write(ab(c, f), t, c.user, o.a)) || s, 0); };
  BIN.paste = (c) => { const { o, rest } = flags(c.a, ['d']), d = escapes(o.d ?? '\t'), L = []; each(c, rest, (t) => { L.push(lines(t)); }); if (o.s) L.forEach((l) => c.out(`${l.join(d)}\n`)); else for (let i = 0; i < Math.max(...L.map((l) => l.length)); i++) c.out(`${L.map((l) => l[i] ?? '').join(d)}\n`); };
  BIN.column = (c) => { const { o, rest } = flags(c.a, ['s']); return each(c, rest, (t) => { const R = lines(t).map((l) => l.split(o.s ? new RegExp(`[${o.s}]+`) : /\s+/)), w = []; R.forEach((r) => r.forEach((x, i) => { w[i] = Math.max(w[i] || 0, x.length); })); R.forEach((r) => c.out(`${r.map((x, i) => (i < r.length - 1 ? x.padEnd(w[i] + 2) : x)).join('')}\n`)); }); };
  BIN.sed = (c) => {
    const a = [...c.a], S = [], fs = []; let quiet, inp, ere, given;
    while (a.length) { const x = a.shift(); if (x === '-e') { S.push(a.shift()); given = 1; } else if (/^--?i|^-[nEr]*i/.test(x) && x[0] === '-') { inp = x.replace(/^-[nEr]*i|^--in-place=?/, ''); if (/n/.test(x.split('i')[0])) quiet = 1; if (/[Er]/.test(x.split('i')[0])) ere = 1; inp = { ext: inp }; } else if (/^-[nErsz]+$/.test(x)) { if (/n/.test(x)) quiet = 1; if (/[Er]/.test(x)) ere = 1; } else if (!given && !S.length) S.push(x); else fs.push(x); }
    if (!S.length) die('no script specified');
    const s = S.join('\n'); let i = 0; const P = []; const bad = (m) => die(`-e expression #1, char ${i}: ${m}`);
    const sp = () => { while (/[\s;]/.test(s[i] || '')) i++; };
    const till = (d) => { let r = ''; while (i < s.length && s[i] !== d) { if (s[i] === '\\') { if (s[i + 1] === d) { r += d === '|' || d === '#' || d === ',' ? d : d === '/' ? '/' : `\\${d}`; i += 2; continue; } r += s[i++]; } r += s[i++]; } if (s[i] !== d) return null; i++; return r; };
    const addr = () => { let m; if ((m = s.slice(i).match(/^\d+/))) { i += m[0].length; return { n: +m[0] }; } if (s[i] === '$') { i++; return { last: 1 }; } if (s[i] === '/') { i++; const r = till('/') ?? bad('unterminated address regex'); let f = ''; if (s[i] === 'I') { i++; f = 'i'; } return { re: rx(r, ere, f) }; } return null; };
    const block = (deep) => {
      const out = [];
      for (;;) {
        sp(); if (i >= s.length) { if (deep) bad('unmatched `{\''); return out; } if (s[i] === '}') { i++; return out; } if (s[i] === '#') { while (i < s.length && s[i] !== '\n') i++; continue; }
        const k = { a: addr() }; if (k.a && s[i] === ',') { i++; k.b = addr() || bad('unexpected `,\''); } while (s[i] === ' ') i++; if (s[i] === '!') { k.not = 1; i++; }
        k.c = s[i++];
        if (k.c === 's' || k.c === 'y') { const d = s[i++], r = till(d), t = till(d); if (r === null || t === null || r === undefined) bad(`unterminated \`${k.c}' command`); let f = ''; while (/[gpiIe\d]/.test(s[i] || '')) f += s[i++]; if (i < s.length && !/[\s;}]/.test(s[i])) bad("unknown option to `s'"); k.f = f; k.re = k.c === 's' ? rx(r, ere, (/g/.test(f) ? 'g' : '') + (/i/i.test(f) ? 'i' : '')) : null; k.to = t; k.from = r; } else if ('aic'.includes(k.c)) { while (/[\s\\]/.test(s[i] || '') && s[i] !== undefined) i++; let e = s.indexOf('\n', i); if (e < 0) e = s.length; k.t = s.slice(i, e); i = e; } else if (k.c === '{') k.body = block(true); else if (!'dpqD='.includes(k.c || '')) bad(k.c === undefined ? 'missing command' : `unknown command: \`${k.c}'`);
        out.push(k);
      }
    };
    P.push(...block());
    const rep = (k, l) => { let done = false; const nth = Number((k.f.match(/\d+/) || [0])[0]); let n = 0; const r = l.replace(nth ? new RegExp(k.re.source, `g${k.re.flags.replace('g', '')}`) : k.re, (...m) => { if (nth && ++n !== nth) return m[0]; done = true; return k.to.replace(/\\(\d|n|t|&|.)|&/g, (x, y) => (x === '&' ? m[0] : /\d/.test(y) ? (y === '0' ? m[0] : m[+y] ?? '') : y === 'n' ? '\n' : y === 't' ? '\t' : y)); }); return [r, done]; };
    const go = (t) => {
      const L = lines(t), on = new Map(); let out = '', quit = false;
      const hit = (ad, l, n) => (ad.n ? ad.n === n : ad.last ? n === L.length : ad.re.test(l));
      for (let n = 1; n <= L.length && !quit; n++) {
        let l = L[n - 1], del = false, after = '';
        const run = (ps) => { for (const k of ps) { let y = !k.a; if (k.b) { if (on.get(k)) { y = true; if (k.b.n ? n >= k.b.n : hit(k.b, l, n)) on.set(k, false); } else if (hit(k.a, l, n)) { y = true; if (!(k.b.n && k.b.n <= n)) on.set(k, true); } } else if (k.a) y = hit(k.a, l, n); if (y === !!k.not) continue; if (k.c === 's') { const [r, d] = rep(k, l); l = r; if (d && /p/.test(k.f)) out += `${l}\n`; } else if (k.c === 'y') l = [...l].map((x) => { const j = k.from.indexOf(x); return j < 0 ? x : k.to[j]; }).join(''); else if (k.c === 'd') { del = true; return true; } else if (k.c === 'p') out += `${l}\n`; else if (k.c === 'q') { quit = true; return true; } else if (k.c === '=') out += `${n}\n`; else if (k.c === 'a') after += `${k.t}\n`; else if (k.c === 'i') out += `${k.t}\n`; else if (k.c === 'c') { out += `${k.t}\n`; del = true; return true; } else if (k.c === '{' && run(k.body)) return true; } return false; };
        run(P); if (!del && !quiet) out += `${l}\n`; out += after;
      }
      return out;
    };
    return each(c, fs, (t, f) => { const r = go(t); if (inp) { if (inp.ext) V(c).write(ab(c, f + inp.ext), t, c.user); V(c).write(ab(c, f), r, c.user); } else c.out(r); });
  };
  BIN.diff = (c) => { const { o, rest } = flags(c.a), [x, y] = rest.map((f) => lines(f === '-' ? c.stdin() : V(c).read(ab(c, f), c.user))); if (!y) die('missing operand', 2); const n = x.length, m = y.length, D = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1)); for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) D[i][j] = x[i] === y[j] ? D[i + 1][j + 1] + 1 : Math.max(D[i + 1][j], D[i][j + 1]); let i = 0, j = 0, d = 0; const r = []; while (i < n || j < m) { if (i < n && j < m && x[i] === y[j]) { if (o.u) r.push(` ${x[i]}`); i++; j++; } else { d = 1; if (i < n && (j >= m || D[i + 1][j] >= D[i][j + 1])) r.push(o.u ? `-${x[i++]}` : `< ${x[i++]}`); else r.push(o.u ? `+${y[j++]}` : `> ${y[j++]}`); } } if (d && !o.q) c.out(`${o.u ? `--- ${rest[0]}\n+++ ${rest[1]}\n` : ''}${r.join('\n')}\n`); if (d && o.q) c.out(`Files ${rest[0]} and ${rest[1]} differ\n`); return d; };
  BIN.cmp = (c) => { const { rest } = flags(c.a), [x, y] = rest.map((f) => V(c).read(ab(c, f), c.user)); if (x === y) return 0; if (!flags(c.a).o.s) c.out(`${rest[0]} ${rest[1]} differ\n`); return 1; };
  const digest = (n) => (c) => each(c, flags(c.a).rest, (t, f) => { let r = '', h = 5381; for (let k = 0; r.length < n; k++) { for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619 + k); h = Math.imul(h ^ (h >>> 13), 1540483477 + k); r += (h >>> 0).toString(16).padStart(8, '0'); } c.out(`${r.slice(0, n)}  ${f}\n`); });
  BIN.md5sum = digest(32); BIN.sha256sum = digest(64);
  BIN.base64 = (c) => { const { o, rest } = flags(c.a, ['w']); return each(c, rest, (t) => c.out(o.d ? decodeURIComponent(escape(atob(t.trim()))) : `${btoa(unescape(encodeURIComponent(t)))}\n`)); };

  // ---------- awk ----------
  BIN.awk = (c) => {
    const a = [...c.a], vars = {}; let fs = ' ';
    while (/^-/.test(a[0] || '')) { const x = a.shift(); if (x === '-F') fs = escapes(a.shift()); else if (/^-F/.test(x)) fs = escapes(x.slice(2)); else if (/^-v/.test(x)) { const s = x.length > 2 ? x.slice(2) : a.shift(), k = s.indexOf('='); vars[s.slice(0, k)] = escapes(s.slice(k + 1)); } else die(`unknown option ${x}`); }
    const src = a.shift() ?? die('usage: awk [-F fs][-v var=value][prog] [file ...]', 2);
    const T = []; { let i = 0; const s = src; const bad = (x) => die(`syntax error at source line ${s.slice(0, i).split('\n').length}\n context is\n\t>>> ${x} <<<`, 2);
      while (i < s.length) {
        const r = s.slice(i), p = T[T.length - 1]; let m;
        if ((m = r.match(/^([ \t\r]+|\\\n|#[^\n]*)/))) { i += m[0].length; if (p) p.sp = true; continue; }
        if (r[0] === '\n') { T.push({ k: '\n' }); i++; continue; }
        if (r[0] === '"') { let j = 1; while (j < r.length && r[j] !== '"') j += r[j] === '\\' ? 2 : 1; if (j >= r.length) bad(r); T.push({ k: 'str', v: escapes(r.slice(1, j)) }); i += j + 1; continue; }
        if (r[0] === '/' && (!p || ['(', ',', '~', '!~', '&&', '||', '!', '{', '}', ';', '\n'].includes(p.k))) { let j = 1, br = false; while (j < r.length && (r[j] !== '/' || br)) { if (r[j] === '\\') j++; else if (r[j] === '[') br = true; else if (r[j] === ']') br = false; j++; } T.push({ k: 're', v: rx(r.slice(1, j).replace(/\\\//g, '/'), true) }); i += j + 1; continue; }
        if ((m = r.match(/^(\d+\.?\d*|\.\d+)(e[-+]?\d+)?/i))) { T.push({ k: 'num', v: Number(m[0]) }); i += m[0].length; continue; }
        if ((m = r.match(/^[A-Za-z_]\w*/))) { T.push({ k: ['BEGIN', 'END', 'if', 'else', 'while', 'for', 'in', 'print', 'printf', 'next', 'exit', 'delete', 'do', 'break', 'continue', 'getline'].includes(m[0]) ? m[0] : 'name', v: m[0], call: s[i + m[0].length] === '(' }); i += m[0].length; continue; }
        m = r.match(/^(&&|\|\||==|!=|<=|>=|!~|\+\+|--|\+=|-=|\*=|\/=|%=|>>|[-+*/%^!<>=~?:;,(){}[\]$|])/); if (!m) bad(r.slice(0, 10)); T.push({ k: m[0] }); i += m[0].length;
      } }
    let i = 0; const pk = () => T[i]?.k, eat = (k) => { if (pk() !== k) die(`syntax error at source line 1\n context is\n\t>>> ${T[i]?.v ?? T[i]?.k ?? 'EOF'} <<<`, 2); return T[i++]; }, opt = (k) => pk() === k && !!T[++i - 1], nl = () => { while (pk() === '\n' || pk() === ';') i++; }, nls = () => { while (pk() === '\n') i++; };
    let noIn = 0, noGt = 0;
    const expr = () => { const l = tern(); if (['=', '+=', '-=', '*=', '/=', '%='].includes(pk()) && ['var', 'fld', 'idx'].includes(l.t)) { const op = T[i++].k; return { t: 'set', l, op: op[0], r: expr() }; } return l; };
    const tern = () => { const q = or(); if (!opt('?')) return q; nls(); const x = expr(); nls(); eat(':'); nls(); return { t: 'if', q, x, y: expr() }; };
    const or = () => { let x = and(); while (opt('||')) { nls(); x = { t: '||', x, y: and() }; } return x; };
    const and = () => { let x = inn(); while (opt('&&')) { nls(); x = { t: '&&', x, y: inn() }; } return x; };
    const inn = () => { let x = mat(); while (!noIn && pk() === 'in') { i++; x = { t: 'in', x, n: eat('name').v }; } return x; };
    const mat = () => { let x = cmp(); while (pk() === '~' || pk() === '!~') { const n = T[i++].k === '!~'; x = { t: '~', x, y: cmp(), n }; } return x; };
    const cmp = () => { const x = cat(); if (['<', '<=', '==', '!=', '>', '>='].includes(pk()) && !(noGt && pk() === '>')) { const op = T[i++].k; return { t: 'cmp', op, x, y: cat() }; } return x; };
    const cat = () => { let x = add(); while (['num', 'str', 'name', '$', '(', '!', '-', '++', '--'].includes(pk()) && !(pk() === '-' && 0)) x = { t: 'cat', x, y: add() }; return x; };
    const add = () => { let x = mul(); while (pk() === '+' || pk() === '-') { const op = T[i++].k; x = { t: 'op', op, x, y: mul() }; } return x; };
    const mul = () => { let x = un(); while (['*', '/', '%'].includes(pk())) { const op = T[i++].k; x = { t: 'op', op, x, y: un() }; } return x; };
    const un = () => { if (opt('!')) return { t: '!', x: un() }; if (opt('-')) return { t: 'neg', x: un() }; if (opt('+')) return un(); return pow(); };
    const pow = () => { const x = post(); if (opt('^')) return { t: 'op', op: '^', x, y: un() }; return x; };
    const post = () => { if (pk() === '++' || pk() === '--') { const d = T[i++].k === '++' ? 1 : -1; return { t: 'inc', l: prim(), d, pre: 1 }; } const x = prim(); if ((pk() === '++' || pk() === '--') && ['var', 'fld', 'idx'].includes(x.t)) return { t: 'inc', l: x, d: T[i++].k === '++' ? 1 : -1 }; return x; };
    const args = (end) => { const l = []; nls(); while (pk() !== end) { l.push(expr()); nls(); if (!opt(',')) break; nls(); } eat(end); return l; };
    const prim = () => {
      const t = T[i++];
      if (t?.k === 'num' || t?.k === 'str') return { t: 'k', v: t.v }; if (t?.k === 're') return { t: 're', re: t.v };
      if (t?.k === '$') return { t: 'fld', x: pk() === '++' || pk() === '--' ? post() : prim() };
      if (t?.k === '(') { const g = noGt, n = noIn; noGt = 0; noIn = 0; const l = [expr()]; while (opt(',')) l.push(expr()); eat(')'); noGt = g; noIn = n; if (l.length > 1) { if (opt('in')) return { t: 'in', x: { t: 'sub', l }, n: eat('name').v }; return { t: 'group', l }; } return { t: 'par', x: l[0] }; }
      if (t?.k === 'name') { if (FN[t.v] && (t.call || t.v === 'length')) { const g = noGt; noGt = 0; const l = opt('(') ? args(')') : []; noGt = g; return { t: 'fn', n: t.v, l }; } if (opt('[')) return { t: 'idx', n: t.v, x: { t: 'sub', l: args(']') } }; return { t: 'var', n: t.v }; }
      i--; return eat('вираз');
    };
    const simple = () => {
      const k = pk();
      if (k === 'print' || k === 'printf') { i++; noGt = 1; const l = []; while (![';', '\n', '}', '>', '>>', '|', undefined].includes(pk())) { l.push(expr()); if (!opt(',')) break; nls(); } noGt = 0; const n = { t: k, l: l.length === 1 && l[0].t === 'group' ? l[0].l : l }; if (pk() === '>' || pk() === '>>' || pk() === '|') { n.app = T[i++].k; n.to = cat(); } return n; }
      if (k === 'delete') { i++; const n = eat('name').v; if (opt('[')) return { t: 'del', n, x: { t: 'sub', l: args(']') } }; return { t: 'del', n }; }
      if (k === 'next' || k === 'break' || k === 'continue') { i++; return { t: k }; } if (k === 'exit') { i++; return { t: 'exit', x: [';', '\n', '}', undefined].includes(pk()) ? null : expr() }; }
      return { t: 'e', x: expr() };
    };
    const stmt = () => {
      nl(); const k = pk();
      if (k === '{') return blk();
      if (k === 'if') { i++; eat('('); const q = expr(); eat(')'); nls(); const x = stmt(); const at = i; nl(); if (opt('else')) { return { t: 'sif', q, x, y: stmt() }; } i = at; return { t: 'sif', q, x }; }
      if (k === 'while') { i++; eat('('); const q = expr(); eat(')'); return { t: 'while', q, x: stmt() }; }
      if (k === 'for') { i++; eat('('); if (T[i]?.k === 'name' && T[i + 1]?.k === 'in' && T[i + 3]?.k === ')') { const v = T[i].v, n = T[i + 2].v; i += 4; nls(); return { t: 'forin', v, n, x: stmt() }; } const a1 = pk() === ';' ? null : simple(); eat(';'); const q = pk() === ';' ? null : expr(); eat(';'); const st = pk() === ')' ? null : simple(); eat(')'); nls(); return { t: 'for', a: a1, q, s: st, x: stmt() }; }
      const s = simple(); if (pk() === ';' || pk() === '\n') i++; return s;
    };
    const blk = () => { eat('{'); const l = []; for (;;) { nl(); if (opt('}')) return { t: 'blk', l }; if (pk() === undefined) eat('}'); l.push(stmt()); } };
    // значення: рядок із полів має ознаку «схоже на число»
    const N = (v) => (typeof v === 'number' ? v : v === undefined ? 0 : parseFloat(v) || 0), S = (v) => (v === undefined ? '' : typeof v === 'number' ? (Number.isInteger(v) ? String(v) : String(+v.toPrecision(6))) : String(v instanceof String ? v.valueOf() : v)), F = (s) => new String(s), looks = (v) => v === undefined || typeof v === 'number' || (v instanceof String && /^\s*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$/i.test(v)), truth = (v) => (v === undefined ? false : typeof v === 'number' ? v !== 0 : v instanceof String && looks(v) ? N(v.valueOf()) !== 0 : S(v) !== '');
    const G = { NR: 0, NF: 0, FNR: 0, FS: fs, OFS: ' ', ORS: '\n', FILENAME: '', SUBSEP: '\x1c', ENVIRON: Object.fromEntries(Object.entries(c.env)) }; Object.entries(vars).forEach(([k, v]) => { G[k] = F(v); }); if (vars.FS) G.FS = vars.FS; if (vars.OFS) G.OFS = vars.OFS;
    let rec = '', fld = []; const outs = {}, pipes = {};
    const cutf = (l) => { const f = S(G.FS); return f === ' ' ? l.trim().split(/\s+/).filter(Boolean) : l === '' ? [] : f.length === 1 && f !== '|' ? l.split(f) : f === '|' ? l.split('|') : l.split(rx(f, true)); };
    const setRec = (l) => { rec = l; fld = cutf(l).map(F); G.NF = fld.length; };
    const re = (n) => (n.t === 're' ? n.re : rx(S(ev(n)), true));
    const put = (l, v) => { if (l.t === 'var') { G[l.n] = v; if (l.n === 'NF') { fld.length = N(v); for (let k = 0; k < fld.length; k++) fld[k] = fld[k] ?? F(''); rec = fld.map(S).join(S(G.OFS)); } } else if (l.t === 'idx') { (G[l.n] ||= {})[ev(l.x)] = v; } else { const k = N(ev(l.x)); if (!k) setRec(S(v)); else { while (fld.length < k) fld.push(F('')); fld[k - 1] = F(S(v)); G.NF = fld.length; rec = fld.map(S).join(S(G.OFS)); } } return v; };
    const FN = {
      length: (l) => (l.length ? (l[0].t === 'var' && G[l[0].n] && typeof G[l[0].n] === 'object' && !(G[l[0].n] instanceof String) ? Object.keys(G[l[0].n]).length : S(ev(l[0])).length) : rec.length),
      substr: (l) => { const s = S(ev(l[0])), m = Math.round(N(ev(l[1]))), n = l[2] ? Math.round(N(ev(l[2]))) : Infinity; return s.slice(Math.max(0, m - 1), Math.max(0, m - 1 + n)); },
      index: (l) => S(ev(l[0])).indexOf(S(ev(l[1]))) + 1, tolower: (l) => S(ev(l[0])).toLowerCase(), toupper: (l) => S(ev(l[0])).toUpperCase(), int: (l) => Math.trunc(N(ev(l[0]))), sqrt: (l) => Math.sqrt(N(ev(l[0]))), log: (l) => Math.log(N(ev(l[0]))), systime: () => Math.floor(c.m.now / 1000),
      split: (l) => { const s = S(ev(l[0])), f = l[2] ? (l[2].t === 're' ? l[2].re : S(ev(l[2]))) : null, keep = G.FS; if (typeof f === 'string') G.FS = f; const p = f instanceof RegExp ? s.split(f) : cutf(s); G.FS = keep; G[l[1].n] = Object.fromEntries(p.map((x, k) => [k + 1, F(x)])); return p.length; },
      sprintf: (l) => window.BASH.printf(S(ev(l[0])).replace(/\\/g, '\\\\'), l.slice(1).map((x) => S(ev(x)))), match: (l) => { const m = S(ev(l[0])).match(re(l[1])); G.RSTART = m ? m.index + 1 : 0; G.RLENGTH = m ? m[0].length : -1; return G.RSTART; },
      sub: (l) => subst(l, ''), gsub: (l) => subst(l, 'g'),
    };
    const subst = (l, g) => { const t = l[2] || { t: 'fld', x: { t: 'k', v: 0 } }, to = S(ev(l[1])); let n = 0; const r = S(ev(t)).replace(new RegExp(re(l[0]).source, g), (m) => { n++; return to.replace(/\\&|&/g, (x) => (x === '&' ? m : '&')); }); if (n) put(t, r); return n; };
    const OP = { '+': (x, y) => x + y, '-': (x, y) => x - y, '*': (x, y) => x * y, '/': (x, y) => (y ? x / y : die('division by zero', 2)), '%': (x, y) => x % y, '^': (x, y) => x ** y };
    const ev = (n) => {
      switch (n.t) {
        case 'k': return n.v; case 'par': return ev(n.x); case 're': return +n.re.test(rec); case 'group': return ev(n.l[0]); case 'sub': return n.l.map((x) => S(ev(x))).join('\x1c');
        case 'var': return G[n.n]; case 'fld': { const k = N(ev(n.x)); return k ? fld[k - 1] : F(rec); } case 'idx': { const o = (G[n.n] ||= {}); return o[ev(n.x)]; }
        case 'set': { const r = ev(n.r); return put(n.l, n.op === '=' ? r : OP[n.op](N(S(ev(n.l))), N(S(r)))); } case 'inc': { const o = N(S(ev(n.l))); put(n.l, o + n.d); return n.pre ? o + n.d : o; }
        case 'if': return truth(ev(n.q)) ? ev(n.x) : ev(n.y); case '||': return +(truth(ev(n.x)) || truth(ev(n.y))); case '&&': return +(truth(ev(n.x)) && truth(ev(n.y))); case '!': return +!truth(ev(n.x)); case 'neg': return -N(S(ev(n.x)));
        case 'in': return +(S(ev(n.x)) in (G[n.n] || {})); case '~': return +(re(n.y).test(S(ev(n.x))) !== n.n); case 'cat': return S(ev(n.x)) + S(ev(n.y)); case 'op': return OP[n.op](N(S(ev(n.x))), N(S(ev(n.y))));
        case 'cmp': { let x = ev(n.x), y = ev(n.y); if (looks(x) && looks(y)) { x = N(S(x)); y = N(S(y)); } else { x = S(x); y = S(y); } return +{ '<': x < y, '<=': x <= y, '==': x === y, '!=': x !== y, '>': x > y, '>=': x >= y }[n.op]; }
        case 'fn': return FN[n.n](n.l); default: throw new Error(n.t);
      }
    };
    class Go extends Error { constructor(k, v) { super(k); this.k = k; this.v = v; } }
    const loop = (q, x, s) => { let g = 0; while (q()) { if (++g > 50000) throw new Flow('limit'); try { ex(x); } catch (e) { if (!(e instanceof Go)) throw e; if (e.k === 'break') break; if (e.k !== 'continue') throw e; } s?.(); } };
    const ex = (n) => {
      switch (n.t) {
        case 'blk': n.l.forEach(ex); break; case 'e': ev(n.x); break; case 'sif': if (truth(ev(n.q))) ex(n.x); else if (n.y) ex(n.y); break;
        case 'while': loop(() => truth(ev(n.q)), n.x); break; case 'for': if (n.a) ex(n.a); loop(() => !n.q || truth(ev(n.q)), n.x, () => n.s && ex(n.s)); break;
        case 'forin': { const ks = Object.keys(G[n.n] || {}); let k = 0; loop(() => k < ks.length && (G[n.v] = F(ks[k++]), true), n.x); break; }
        case 'print': case 'printf': { const t = n.t === 'printf' ? FN.sprintf(n.l) : (n.l.length ? n.l.map((x) => S(ev(x))).join(S(G.OFS)) : rec) + S(G.ORS); if (n.to) { const f = S(ev(n.to)); if (n.app === '|') pipes[f] = (pipes[f] || '') + t; else if (f === '/dev/stderr') c.err(t); else { V(c).write(ab(c, f), t, c.user, n.app === '>>' || outs[f]); outs[f] = 1; } } else c.out(t); break; }
        case 'del': if (n.x) delete (G[n.n] || {})[ev(n.x)]; else G[n.n] = {}; break; default: throw new Go(n.t, n.x ? N(S(ev(n.x))) : 0);
      }
    };
    const rules = []; for (;;) { nl(); if (pk() === undefined) break; const r = {}; if (pk() === 'BEGIN' || pk() === 'END') r.w = T[i++].k; else if (pk() !== '{') { r.q = expr(); if (opt(',')) r.q2 = expr(); } nls === 0; if (pk() === '{') r.b = blk(); rules.push(r); }
    let code = 0, stop = false, st = 0;
    const safe = (f) => { try { f(); } catch (e) { if (!(e instanceof Go)) throw e; if (e.k === 'exit') { code = e.v; stop = true; } else if (e.k !== 'next') throw e; } };
    safe(() => rules.filter((r) => r.w === 'BEGIN').forEach((r) => ex(r.b)));
    const main = rules.filter((r) => !r.w);
    if (!stop && (main.length || rules.some((r) => r.w === 'END'))) st = each(c, a.filter((x) => { const m = x.match(/^([A-Za-z_]\w*)=(.*)$/); if (m) G[m[1]] = F(m[2]); return !m; }), (t, f) => { G.FILENAME = f; G.FNR = 0; for (const l of lines(t)) { if (stop) break; G.NR++; G.FNR++; setRec(l); safe(() => main.forEach((r) => { let y = !r.q; if (r.q2) { if (r.on) { y = true; if (truth(ev(r.q2))) r.on = false; } else if (truth(ev(r.q))) { y = true; r.on = !truth(ev(r.q2)); } } else if (r.q) y = truth(ev(r.q)); if (y) { if (r.b) ex(r.b); else c.out(`${rec}\n`); } })); } });
    const ends = rules.filter((r) => r.w === 'END'); if (!stop || ends.length) { const was = code; stop = false; safe(() => ends.forEach((r) => ex(r.b))); code = code || was; }
    Object.entries(pipes).forEach(([k, t]) => { const s = c.sh.sub(); s.run(new Parser(k).program(), { in: inBuf(t), out: c.out, err: c.err }); });
    return code || st;
  };
  BIN.gawk = BIN.awk; BIN.mawk = BIN.awk;

  // ---------- jq: шляхи, [], select, map, length, keys, рядки ----------
  BIN.jq = (c) => {
    const { o, rest } = flags(c.a, ['arg']), va = {}; let r0 = rest; if (o.arg) { va[o.arg] = rest[0]; r0 = rest.slice(1); }
    const src = r0.shift() ?? '.', T = src.match(/"(?:\\.|[^"\\])*"|\.\.|\.[A-Za-z_]\w*|\$\w+|\d+(?:\.\d+)?|==|!=|<=|>=|\/\/|[A-Za-z_]\w*|[^\s]/g) || []; let i = 0;
    const bad = () => die(`error: syntax error, unexpected ${T[i] ?? 'end'} at <top-level>`, 3), eat = (x) => (T[i] === x ? i++ : bad());
    const pipe = () => { let f = comma(); while (T[i] === '|') { i++; const g = comma(), h = f; f = (x) => h(x).flatMap(g); } return f; };
    const comma = () => { const l = [alt()]; while (T[i] === ',') { i++; l.push(alt()); } return l.length > 1 ? (x) => l.flatMap((f) => f(x)) : l[0]; };
    const alt = () => { const f = or(); if (T[i] !== '//') return f; i++; const g = alt(); return (x) => { const r = f(x).filter((y) => y !== null && y !== false); return r.length ? r : g(x); }; };
    const bin = (next, ops) => () => { let f = next(); while (ops[T[i]]) { const op = ops[T[i++]], h = f, g = next(); f = (x) => h(x).flatMap((p) => g(x).map((q) => op(p, q))); } return f; };
    const eq = (p, q) => JSON.stringify(p) === JSON.stringify(q), mul = bin(() => post(), { '*': (p, q) => p * q, '/': (p, q) => p / q }), add = bin(mul, { '+': (p, q) => (Array.isArray(p) ? [...p, ...q] : p && typeof p === 'object' ? { ...p, ...q } : p === null ? q : p + q), '-': (p, q) => p - q }), cmp = bin(add, { '==': eq, '!=': (p, q) => !eq(p, q), '<': (p, q) => p < q, '>': (p, q) => p > q, '<=': (p, q) => p <= q, '>=': (p, q) => p >= q }), and = bin(cmp, { and: (p, q) => !!p && !!q }), or = bin(and, { or: (p, q) => !!p || !!q });
    const get = (x, k) => { if (x === null || x === undefined) return null; if (typeof x !== 'object') die(`error (at <stdin>:0): Cannot index ${typeof x} with "${k}"`, 5); if (Array.isArray(x)) { if (typeof k !== 'number') die(`error (at <stdin>:0): Cannot index array with "${k}"`, 5); return x[k < 0 ? x.length + k : k] ?? null; } return x[k] ?? null; };
    const post = () => { let f = prim(); for (;;) { const t = T[i], h = f; if (/^\.[A-Za-z_]/.test(t || '')) { i++; f = (x) => h(x).map((y) => get(y, t.slice(1))); } else if (t === '[') { i++; if (T[i] === ']') { i++; f = (x) => h(x).flatMap((y) => (y && typeof y === 'object' ? Object.values(y) : die(`error (at <stdin>:0): Cannot iterate over ${y === null ? 'null' : typeof y}`, 5))); } else { const g = pipe(); eat(']'); f = (x) => h(x).flatMap((y) => g(x).map((k) => get(y, k))); } } else if (t === '.' && T[i + 1] === '[') i++; else if (t === '?') i++; else return f; } };
    const type = (x) => (x === null ? 'null' : Array.isArray(x) ? 'array' : typeof x);
    const FN = { length: (x) => (x === null ? 0 : typeof x === 'object' ? Object.keys(x).length : x.length), keys: (x) => (Array.isArray(x) ? x.map((_, k) => k) : Object.keys(x).sort()), not: (x) => !x, type, add: (x) => (x.length ? x.reduce((p, q) => p + q) : null), sort: (x) => [...x].sort((p, q) => (p < q ? -1 : +(p > q))), unique: (x) => [...new Set(x)].sort(), first: (x) => x[0], last: (x) => x[x.length - 1], tostring: (x) => (typeof x === 'string' ? x : JSON.stringify(x)), tonumber: Number, max: (x) => Math.max(...x), min: (x) => Math.min(...x), reverse: (x) => [...x].reverse(), to_entries: (x) => Object.entries(x).map(([key, value]) => ({ key, value })), empty: null, ascii_downcase: (x) => x.toLowerCase(), null: () => null, true: () => true, false: () => false };
    const prim = () => {
      const t = T[i++];
      if (t === '.') return (x) => [x]; if (/^\.[A-Za-z_]/.test(t || '')) return (x) => [get(x, t.slice(1))]; if (/^\d/.test(t || '')) return () => [Number(t)]; if (t === '-' && /^\d/.test(T[i] || '')) { const n = -Number(T[i++]); return () => [n]; } if (t?.[0] === '$') return () => [va[t.slice(1)] ?? die(`error: ${t} is not defined`, 3)];
      if (t?.[0] === '"') { const s = t.slice(1, -1), ps = s.split(/\\\((.*?)\)/).map((p, k) => { if (!(k % 2)) return JSON.parse(`"${p}"`); const keep = [T.splice(0), i]; T.push(...(p.match(/"(?:\\.|[^"\\])*"|\.[A-Za-z_]\w*|[A-Za-z_]\w*|\d+|[^\s]/g) || [])); i = 0; const f = pipe(); T.splice(0, T.length, ...keep[0]); [, i] = keep; return f; }); return (x) => [ps.map((p) => (typeof p === 'string' ? p : FN.tostring(p(x)[0]))).join('')]; }
      if (t === '(') { const f = pipe(); eat(')'); return f; } if (t === '[') { if (T[i] === ']') { i++; return () => [[]]; } const f = pipe(); eat(']'); return (x) => [f(x)]; }
      if (t === '{') { const l = []; while (T[i] !== '}') { const k = (T[i++] || bad()).replace(/^"|"$/g, ''); if (T[i] === ':') { i++; l.push([k, alt()]); } else l.push([k, (x) => [get(x, k)]]); if (T[i] === ',') i++; } i++; return (x) => [Object.fromEntries(l.map(([k, f]) => [k, f(x)[0]]))]; }
      const arg = () => { eat('('); const f = pipe(); eat(')'); return f; };
      if (t === 'select') { const f = arg(); return (x) => (f(x)[0] ? [x] : []); } if (t === 'map') { const f = arg(); return (x) => [x.flatMap(f)]; } if (['join', 'test', 'startswith', 'endswith', 'contains', 'split', 'has'].includes(t)) { const f = arg(); return (x) => { const v = f(x)[0]; return [t === 'join' ? x.join(v) : t === 'test' ? new RegExp(v).test(x) : t === 'startswith' ? x.startsWith(v) : t === 'endswith' ? x.endsWith(v) : t === 'split' ? x.split(v) : t === 'has' ? v in x : x.includes(v)]; }; } if (t === 'sort_by' || t === 'group_by' || t === 'max_by' || t === 'min_by') { const f = arg(), cm = (p, q) => { const a1 = f(p)[0], b1 = f(q)[0]; return a1 < b1 ? -1 : +(a1 > b1); }; return (x) => { const s = [...x].sort(cm); if (t === 'sort_by') return [s]; if (t === 'max_by') return [s[s.length - 1] ?? null]; if (t === 'min_by') return [s[0] ?? null]; const g = []; s.forEach((y) => { const p = g[g.length - 1]; if (p && !cm(p[0], y)) p.push(y); else g.push([y]); }); return [g]; }; }
      if (t === 'empty') return () => []; if (FN[t]) return (x) => [FN[t](x)]; i--; return bad();
    };
    const f = pipe(); if (i < T.length) bad();
    let last; const st = each(c, r0, (t) => { let j; try { j = o.n ? null : JSON.parse(t); } catch (e) { die('parse error: Invalid numeric literal at line 1, column 1', 2); } f(j).forEach((x) => { last = x; c.out(`${o.r && typeof x === 'string' ? x : JSON.stringify(x, null, o.c ? 0 : 2)}\n`); }); });
    return o.e && (last === undefined || last === null || last === false) ? 1 : st;
  };

  // ---------- загальні ----------
  BIN.date = (c) => { const { o, rest } = flags(c.a, ['d', 'date', 'r']), d = o.d ?? o.date; let t = d !== undefined ? when(d, c.m.now) : c.m.now; if (o.r) t = V(c).stat(ab(c, o.r))?.mt ?? die(`${o.r}: No such file or directory`); c.out(`${strftime(t, rest[0]?.[0] === '+' ? rest[0].slice(1) : o.I ? '%F' : '%a %b %e %T UTC %Y')}\n`); };
  BIN.sleep = (c) => { const m = String(c.a[0] ?? die('missing operand')).match(/^(\d+(?:\.\d+)?)([smhd]?)$/) || die(`invalid time interval '${c.a[0]}'`); const ms = m[1] * { '': 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2]] * 1000; Object.values(c.m.w.hosts).forEach((x) => { x.now += ms; }); (c.m.slept ||= []).push(ms / 1000); };
  BIN.seq = (c) => { const { o, rest } = flags(c.a.map((x) => (/^-\d/.test(x) ? `\0${x}` : x)), ['s', 'f']), n = rest.map((x) => Number(x.replace('\0', ''))), [a, s, b] = n.length === 1 ? [1, 1, n[0]] : n.length === 2 ? [n[0], 1, n[1]] : n, r = []; for (let x = a; s > 0 ? x <= b : x >= b; x += s) r.push(o.w ? p2(x, String(b).length) : String(+x.toFixed(6))); if (r.length) c.out(`${r.join(o.s ?? '\n')}\n`); };
  BIN.true = () => 0; BIN.false = () => 1;
  BIN.env = (c) => { if (c.a.length) { const s = c.sh.sub(); s.io = { in: c.in, out: c.out, err: c.err }; let i = 0; for (; /=/.test(c.a[i] || ''); i++) { const [k, ...v] = c.a[i].split('='); s.vars[k] = { v: v.join('='), x: true }; } if (i < c.a.length) return s.call(c.a[i], c.a.slice(i + 1)); } Object.entries(c.env).forEach(([k, v]) => c.out(`${k}=${v}\n`)); return 0; };
  BIN.printenv = (c) => { if (c.a[0]) { if (c.env[c.a[0]] === undefined) return 1; c.out(`${c.env[c.a[0]]}\n`); return 0; } return BIN.env(c); };
  BIN.whoami = (c) => c.out(`${c.user}\n`); BIN.hostname = (c) => c.out(`${/I|i/.test(c.a[0] || '') ? (c.m.ips || []).map((x) => x.ip).join(' ') : c.m.name}\n`); BIN.uname = (c) => c.out(c.a.length ? `Linux ${c.m.name} 6.8.0-51-generic x86_64 GNU/Linux\n` : 'Linux\n');
  BIN.nproc = (c) => c.out(`${c.m.cpus || 2}\n`);
  BIN.which = (c) => { const n = c.a[0]; const p = ['/usr/local/bin', '/opt/bin'].find((d) => c.m.fs[`${d}/${n}`]); if (p) c.out(`${p}/${n}\n`); else if (BIN[n] && !(c.m.lacks || []).includes(n)) c.out(`/usr/bin/${n}\n`); else return 1; return 0; };
  BIN.timeout = (c) => { const { rest } = flags(c.a, ['s', 'k']); const s = c.sh.sub(); s.io = { in: c.in, out: c.out, err: c.err }; const t0 = c.m.now; const st = s.call(rest[1], rest.slice(2)); return c.m.now - t0 > parseFloat(rest[0]) * 1000 ? 124 : st; };
  BIN.nohup = BIN.nice = BIN.ionice = (c) => { const { rest } = flags(c.a, ['n', 'c']); const s = c.sh.sub(); s.io = { in: c.in, out: c.out, err: c.err }; return s.call(rest[0], rest.slice(1)); };
  BIN.time = (c) => { const t0 = c.m.now, st = BIN.nohup(c), t = Math.max(0, c.m.now - t0) / 1000 + 0.012; c.err(`\nreal\t${Math.floor(t / 60)}m${(t % 60).toFixed(3)}s\n`); return st; };
  BIN.bash = BIN.sh = (c) => {
    const a = [...c.a], opts = {}; let cmd = null, check = false;
    while (/^-/.test(a[0] || '')) { const x = a.shift(); for (const k of x.slice(1)) { if (k === 'c') cmd = a.shift(); else if (k === 'n') check = true; else if (k === 'o') opts[{ errexit: 'e', nounset: 'u' }[a[0]] || a[0]] = (a.shift(), true); else opts[k] = true; } }
    if (cmd !== null) return c.sh.script_.call(Object.assign(c.sh.sub(), { io: { in: c.in, out: c.out, err: c.err } }), cmd, a[0] || 'bash', a.slice(1), opts);
    const src = a[0] ? (() => { const f = a[0]; try { return V(c).read(ab(c, f), c.user); } catch (e) { c.err(`bash: ${f}: ${e.message}\n`); return null; } })() : c.stdin();
    if (src === null) return 127;
    if (check) { try { new Parser(src).program(); return 0; } catch (e) { if (!(e instanceof ShErr || e instanceof Incomplete)) throw e; c.err(`${a[0]}: ${e.message}\n`); return 2; } }
    return c.sh.script_.call(Object.assign(c.sh.sub(), { io: { in: a[0] ? c.in : inBuf(''), out: c.out, err: c.err } }), src, a[0] || 'bash', a.slice(1), opts);
  };
  BIN.sudo = (c) => {
    const a = [...c.a]; let u = 'root';
    while (/^-/.test(a[0] || '')) { const x = a.shift(); if (x === '-u') u = a.shift(); else if (x === '-l') { c.out(`User ${c.user} may run the following commands on ${c.m.name}:\n    (ALL : ALL) NOPASSWD: ALL\n`); return 0; } else if (x === '-i' || x === '-s') { c.sh.root?.become(u); return 0; } }
    if (!c.m.users[u]) die(`unknown user ${u}`);
    if (c.user !== 'root' && !(c.m.groups.sudo || []).includes(c.user)) die(`${c.user} is not in the sudoers file.`);
    if (!a.length) die('usage: sudo command');
    const s = c.sh.sub({ user: u }); s.io = { in: c.in, out: c.out, err: c.err }; while (/^\w+=/.test(a[0] || '')) { const x = a.shift(), k = x.indexOf('='); s.vars[x.slice(0, k)] = { v: x.slice(k + 1), x: true }; }
    if (window.BASH.BUILTIN[a[0]] && !BIN[a[0]] && a[0] !== 'echo' && a[0] !== 'test') { c.err(`sudo: ${a[0]}: command not found\n`); return 1; }
    s.funcs = {}; return s.call(a[0], a.slice(1));
  };
  BIN.su = (c) => { const u = c.a.filter((x) => x !== '-' && x !== '-l')[0] || 'root'; if (c.user !== 'root') die('Authentication failure (скористайся sudo -u)'); c.sh.root?.become(u); };
  BIN.vim = (c) => {
    const p = c.a.filter((x) => !/^[-+]/.test(x))[0] || die('вкажи файл'), f = ab(c, p), v = V(c), n = v.stat(f);
    if (n?.d) die(`${p}: це тека`); if (!c.sh.root) die('редактор працює лише в терміналі');
    if (n) v.read(f, c.user);
    const { user } = c; c.sh.root.openEditor({ title: `${c.m.name}:${f}${n && !v.may(user, n, 2) ? ' (лише читання)' : ''}`, text: n?.t || '', save(text) { try { v.write(f, text && !text.endsWith('\n') ? `${text}\n` : text, user); return ''; } catch (e) { if (e instanceof ShErr) return `"${p}": ${e.message}${e.message === 'Permission denied' ? '. Файл належить іншому: sudo vim …' : ''}`; throw e; } } });
  };
  BIN.vi = BIN.nano = BIN.vim;
  BIN.clear = () => 0;
  /* Невеликий shellcheck: найчастіші зауваження. */
  BIN.shellcheck = (c) => {
    const f = flags(c.a).rest[0] ?? die('No files specified.', 3), src = V(c).read(ab(c, f), c.user), L = src.split('\n'), out = [];
    let ast; try { ast = new Parser(src).program(); } catch (e) { if (!(e instanceof ShErr || e instanceof Incomplete)) throw e; c.out(`\nIn ${f}: ${e.message}\nSC1073 (error): Couldn't parse this script.\n`); return 1; }
    const say = (line, code, t) => { if (!out.some((x) => x[0] === line && x[1] === code)) out.push([line, code, t]); };
    if (!/^#!/.test(src)) say(1, 'SC2148 (error)', 'Tips depend on target shell and yours is unknown. Add a shebang.');
    const word = (w, line, soft) => w.forEach((p) => { if (['var', 'cmd'].includes(p.k) && !p.q && !soft && !(p.k === 'var' && (/^[#?$!]$/.test(p.name) || p.len))) say(line, p.k === 'var' ? 'SC2086 (info)' : 'SC2046 (warning)', p.k === 'var' ? 'Double quote to prevent globbing and word splitting.' : 'Quote this to prevent word splitting.'); if (p.body) walk(p.body); });
    const walk = (n, up) => {
      if (!n || typeof n !== 'object') return;
      if (n.t === 'simple') { n.words.forEach((w) => w[0]?.k !== 'assign' && word(w, n.line)); n.assigns.forEach((x) => (x.word || []).forEach((p) => p.body && walk(p.body))); const nm = n.words[0]?.[0]?.v; if (nm === 'cd' && !up) say(n.line, 'SC2164 (warning)', "Use 'cd ... || exit' in case cd fails."); if (nm === 'read' && !n.words.some((w) => /^-\w*r/.test(w[0]?.v || ''))) say(n.line, 'SC2162 (info)', 'read without -r will mangle backslashes.'); return; }
      if (n.t === 'for' && n.words) { n.words.forEach((w) => { w.forEach((p) => { if (p.k === 'cmd' && JSON.stringify(p.body).includes('"v":"ls"')) say(n.line, 'SC2045 (error)', "Iterating over ls output is fragile. Use globs."); else if (p.k === 'cmd' && !p.q) say(n.line, 'SC2013 (info)', 'To read lines rather than words, pipe/redirect to a while read loop.'); if (p.k === 'var' && !p.q && p.idx === '@') say(n.line, 'SC2068 (error)', 'Double quote array expansions to avoid re-splitting elements.'); }); }); }
      if (n.t === 'and') { walk(n.first, true); n.rest.forEach(([, x]) => walk(x, true)); return; } if (n.t === 'if') { n.clauses.forEach(([a, b]) => { walk(a, true); walk(b); }); walk(n.els); return; } if (n.t === 'list') { n.items.forEach((x) => walk(x.c, up && n.items.length === 1)); return; } if (n.t === 'case') { n.items.forEach((x) => walk(x.body)); return; } if (n.t === 'pipe') { n.cmds.forEach((x) => walk(x)); return; }
      walk(n.cond, true); walk(n.body);
    };
    walk(ast); out.sort((a, b) => a[0] - b[0]).forEach(([l, code, t]) => c.out(`\nIn ${f} line ${l}:\n${L[l - 1]}\n${code}: ${t}\n`));
    return out.length ? 1 : 0;
  };

  // ---------- термінал ----------
  class Shell {
    constructor(w, openEditor) { this.w = w; this.openEditor = openEditor; this.pending = null; this.stack = []; this.login(w.host, w.user || 'engineer', w.cwd); }
    login(host, user, cwd) {
      const m = this.w.hosts[host], u = m.users[user];
      this.sh = new Sh(m, { user, cwd: cwd || u.home, name: 'bash', root: this, vars: { HOME: { v: u.home, x: true }, USER: { v: user, x: true }, PATH: { v: '/usr/local/bin:/usr/bin:/bin', x: true }, ...Object.fromEntries(Object.entries(m.env || {}).map(([k, v]) => [k, { v, x: true }])) } });
    }
    become(u) { this.stack.push(this.sh); this.login(this.sh.m.name, u, this.sh.cwd); this.out?.push(''); }
    ssh(host, user) { this.stack.push(this.sh); this.login(host, user || 'engineer'); }
    prompt() { const { m, cwd, user } = this.sh, h = m.users[user].home; return this.pending ? '>' : `${user}@${m.name}:${cwd === h ? '~' : cwd.startsWith(`${h}/`) ? `~${cwd.slice(h.length)}` : cwd}${user === 'root' ? '#' : '$'}`; }
    cancel() { this.pending = null; }
    exec(line) {
      const src = this.pending ? `${this.pending}\n${line}` : line; let ast;
      try { ast = new Parser(src).program(); } catch (e) { if (e instanceof Incomplete) { this.pending = src; return ''; } this.pending = null; if (e instanceof ShErr) return `bash: ${e.message.replace(/^line \d+: /, '')}`; throw e; }
      this.pending = null;
      let text = ''; const put = (t) => { text += t; if (text.length > 2e5) throw new Flow('limit'); }, sh = this.sh, io = { in: inBuf(''), out: put, err: put };
      if (/^\s*(exit|logout)\s*$/.test(src)) { if (!this.stack.length) return 'Це твоя машина в завданні, виходити нікуди.'; this.sh = this.stack.pop(); return 'logout'; }
      sh.steps = { n: 0 }; sh.root = this; sh.script = false;
      try { sh.io = io; for (const x of ast.items) { try { sh.exec({ t: 'list', items: [x] }); } catch (e) { if (e instanceof ShErr) { sh.say(e.message); sh.status = e.code; break; } if (e instanceof Flow && e.kind === 'fatal') { sh.say(e.n); sh.status = 1; break; } if (e instanceof Flow && e.kind === 'exit') { sh.status = e.n; sh.opts.e = false; if (e.n) text += `(оболонку завершив би код ${e.n}; у симуляторі лишаємось)\n`; break; } if (e instanceof Flow && ['break', 'continue', 'return', 'ioerr'].includes(e.kind)) break; throw e; } } } catch (e) {
        if (e instanceof Flow && e.kind === 'limit') { text = `${text.slice(0, 1500)}\n^C\nСимулятор зупинив команду: схоже на нескінченний цикл. Перевір, чи змінюється умова й чи читає while свої дані.`; } else if (e instanceof RangeError) text += '\nСимулятор зупинив команду: забагато вкладених викликів.'; else throw e;
      }
      return text.replace(/\n$/, '');
    }
    words(pre) {
      const v = this.sh.m.vfs, out = []; pre = pre || '';
      if (pre.includes('/')) { const d = pre.replace(/[^/]*$/, ''); const at = v.abs(this.sh.tilde(d), this.sh.cwd); if (v.stat(at)?.d) v.names(at).forEach((n) => out.push(`${d}${n}${v.stat(`${at}/${n}`)?.d ? '/' : ''}`)); return out; }
      v.names(this.sh.cwd).forEach((n) => out.push(`${n}${v.stat(v.abs(n, this.sh.cwd))?.d ? '/' : ''}`));
      const m = this.sh.m; out.push(...Object.keys(BIN).filter((x) => !(m.lacks || []).includes(x)), ...Object.keys(this.sh.funcs), ...Object.keys(m.units || {}), ...(this.w.words || []), 'help');
      return [...new Set(out)];
    }
  }
  BIN.help = (c) => {
    c.out(['Це Linux-машина в симуляторі, оболонка bash: цикли, if, case, функції, масиви, |, >, $(…).',
      '  Файли:    ls -l · cat · vim <файл> · cp · mv · rm · mkdir -p · chmod · chown · find · stat · ln -s',
      '  Текст:    grep · awk · sed · sort · uniq -c · cut · tr · head · tail · wc · xargs · jq · diff',
      ...(c.m.w.about || []).map((x) => `  ${x}`),
      '  Скрипти:  bash x.sh · chmod +x x.sh · bash -n x.sh · bash -x x.sh · shellcheck x.sh',
      '  Також:    sudo · історія ↑/↓ · доповнення Tab · Ctrl+C скасовує незавершену команду', ''].join('\n'));
  };

  /* Запуск команди на машині для перевірки: повертає { st, out, err }. Світ передають уже скопійованим. */
  function sh(w, host, cmd, o) {
    const m = w.hosts[host], user = o?.user || 'engineer', n0 = (m.slept || []).length; let out = '', err = '';
    const s = new Sh(m, { user, cwd: o?.cwd || m.users[user].home, vars: { HOME: { v: m.users[user].home, x: true }, USER: { v: user, x: true }, ...Object.fromEntries(Object.entries({ ...m.env, ...(o?.env || {}) }).map(([k, v]) => [k, { v, x: true }])) } });
    let st; try { st = s.run(new Parser(cmd).program(), { in: inBuf(o?.stdin || ''), out: (t) => { out += t; if (out.length > 5e5) throw new Flow('limit'); }, err: (t) => { err += t; } }); } catch (e) { if (!(e instanceof Flow || e instanceof Incomplete || e instanceof ShErr || e instanceof RangeError)) throw e; st = 255; }
    return { st, out, err, slept: (m.slept || []).slice(n0), m };
  }

  window.BOX = { VFS, machine, world, attach, fork, sh, flags, each, lines, hum, bytes, strftime, when, die, NOW, DAY, modeStr, p2, MON, V, ab, rx };
  window.InfraBox = { Shell };
})();
