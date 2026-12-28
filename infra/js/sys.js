/* Системна частина машини: systemd, журнал, процеси, пам’ять, диски, LVM, користувачі й права.
 * Поведінку служби описує SVC[назва]: файл програми має поле svc з цією назвою. */
(function () {
  const { ShErr, Flow } = window.BASH, { flags, die, V, ab, hum, bytes, strftime, when, MON, p2, sh, modeStr } = window.BOX, BIN = window.BIN;
  const SVC = (window.SVC = {});
  const root = (c, what) => { if (c.user !== 'root') die(what || 'Permission denied (потрібен sudo)'); };

  // ---------- systemd ----------
  const DIRS = ['/etc/systemd/system', '/lib/systemd/system'];
  function ini(t) { const o = {}; let s = null; t.replace(/\\\n/g, ' ').split('\n').forEach((l) => { l = l.trim(); let m; if (!l || /^[#;]/.test(l)) return; if ((m = l.match(/^\[(.+)\]$/))) s = o[m[1]] ||= {}; else if ((m = l.match(/^(\w+)\s*=\s*(.*)$/)) && s) { if (m[2] === '') s[m[1]] = []; else (s[m[1]] ||= []).push(m[2]); } }); return o; }
  const file = (m, n) => DIRS.map((d) => `${d}/${n}`).find((p) => m.fs[p] && !m.fs[p].d);
  function read(m, n) { const p = file(m, n); if (!p) return null; const drop = m.vfs.names(`/etc/systemd/system/${n}.d`).filter((x) => /\.conf$/.test(x)).map((x) => `/etc/systemd/system/${n}.d/${x}`); return { path: p, drop, text: [p, ...drop].map((x) => m.fs[x].t).join('\n') }; }
  const load = (m, n) => { const r = read(m, n); if (r) m.loaded[n] = r; else delete m.loaded[n]; return r; };
  const conf = (m, n) => ini(m.loaded[n]?.text || '');
  const full = (n) => (/\.(service|timer|target|socket)$/.test(n) ? n : `${n}.service`);
  const log = (m, unit, msg, p, tag, pid) => m.journal.push({ t: m.now, unit, msg, p: p ?? 6, tag: tag || 'systemd', pid: pid ?? 1 });
  const st = (m, n) => (m.units[n] ||= { active: 'inactive', sub: 'dead', enabled: false });
  const pid = (m) => (m._pid = (m._pid || 2100) + 17);
  function once(m, n) {
    const c = conf(m, n).Service || {}, get = (k) => (c[k] || []).slice(-1)[0], u = st(m, n), user = get('User') || 'root', line = get('ExecStart');
    const bad = (code, why, msg) => { if (msg) log(m, n, msg, 3, code === 1 ? n.replace('.service', '') : 'systemd', code === 1 ? pid(m) : 1); log(m, n, `${n}: Main process exited, code=exited, status=${code}/${why}`, 5); return code; };
    if (!line) return bad(1, 'FAILURE');
    if (!m.users[user]) return bad(217, 'USER', `${n}: Failed to determine user credentials: No such process`);
    const wd = get('WorkingDirectory'); if (wd && !m.vfs.stat(wd)?.d) return bad(200, 'CHDIR', `${n}: Changing to the requested working directory failed: No such file or directory`);
    const env = {}; (c.EnvironmentFile || []).forEach((f) => { const opt = f[0] === '-', p = f.replace(/^-/, ''), x = m.vfs.stat(p); if (x) x.t.split('\n').forEach((l) => { const k = l.match(/^\s*(\w+)=(.*)$/); if (k) env[k[1]] = k[2].replace(/^(["'])(.*)\1$/, '$2'); }); else if (!opt) env._bad = p; });
    if (env._bad) return bad(1, 'FAILURE', `${n}: Failed to load environment files: ${env._bad}: No such file or directory`);
    (c.Environment || []).forEach((l) => (l.match(/"[^"]*"|\S+/g) || []).forEach((x) => { const k = x.replace(/^"|"$/g, '').match(/^(\w+)=(.*)$/); if (k) env[k[1]] = k[2]; }));
    const argv = line.replace(/^[-+!@]/, '').match(/"[^"]*"|'[^']*'|\S+/g).map((x) => x.replace(/^(["'])(.*)\1$/, '$2').replace(/\$\{?(\w+)\}?/g, (a, k) => env[k] ?? '')), f = m.vfs.stat(argv[0]);
    const cant = !f ? 'No such file or directory' : f.d || !m.vfs.may(user, f, 1) || !(f.m & 0o111) ? 'Permission denied' : (() => { try { m.vfs.walk(argv[0], user); return null; } catch (e) { return e.message; } })();
    if (cant) return bad(203, 'EXEC', `${n}: Unable to locate executable '${argv[0]}': ${cant}`.replace('locate', cant === 'Permission denied' ? 'execute' : 'locate'));
    const type = get('Type') || 'simple', proc = { pid: pid(m), user, cmd: argv.join(' '), comm: argv[0].split('/').pop(), cpu: 0.2, rss: 42000, stat: 'Ss', start: m.now, unit: n };
    if (f.svc) {
      const say = (msg, p) => log(m, n, msg, p ?? 6, proc.comm, proc.pid), r = SVC[f.svc]({ m, n, user, env, argv, proc, say, cwd: wd || '/', conf: c });
      if (r) { log(m, n, `${n}: Main process exited, code=exited, status=${r}/${r === 1 ? 'FAILURE' : 'n/a'}`, 5); return r; }
    } else {
      const r = sh(m.w, m.name, argv.map((x) => `'${x}'`).join(' '), { user, cwd: wd || '/', env }); (r.out + r.err).split('\n').filter(Boolean).forEach((x) => log(m, n, x, 6, proc.comm, proc.pid));
      u.ran = (u.ran || 0) + 1; if (r.st) { log(m, n, `${n}: Main process exited, code=exited, status=${r.st}/FAILURE`, 5); return r.st; }
      Object.assign(u, { active: 'inactive', sub: 'dead', result: 'success', pid: null }); if (type === 'oneshot') log(m, n, `${n}: Deactivated successfully.`); return 0;
    }
    m.procs.push(proc); Object.assign(u, { active: 'active', sub: 'running', since: m.now, pid: proc.pid, result: 'success' });
    return 0;
  }
  function start(m, n) {
    const c = conf(m, n), u = st(m, n), d = (c.Unit?.Description || [n]).slice(-1)[0];
    if (u.active === 'active') return 0;
    if (/\.timer$/.test(n)) { Object.assign(u, { active: 'active', sub: 'waiting', since: m.now }); log(m, n, `Started ${n} - ${d}.`); return 0; }
    const type = (c.Service?.Type || ['simple']).slice(-1)[0], rs = (c.Service?.Restart || ['no']).slice(-1)[0], again = rs !== 'no' && rs !== 'on-success' && type !== 'oneshot';
    if (type !== 'simple') log(m, n, `Starting ${n} - ${d}...`); else log(m, n, `Started ${n} - ${d}.`);
    let code = 0, k = 0;
    for (;;) {
      code = once(m, n); if (!code) { if (type !== 'simple') log(m, n, `${type === 'oneshot' ? 'Finished' : 'Started'} ${n} - ${d}.`); break; }
      log(m, n, `${n}: Failed with result 'exit-code'.`, 4);
      if (!again || ++k > 5) { if (again) log(m, n, `${n}: Start request repeated too quickly.`, 4); log(m, n, `Failed to start ${n} - ${d}.`, 3); Object.assign(u, { active: 'failed', sub: 'failed', result: 'exit-code', code, pid: null, since: m.now }); break; }
      log(m, n, `${n}: Scheduled restart job, restart counter is at ${k}.`);
    }
    return code && type !== 'simple' ? 1 : 0;
  }
  function stop(m, n) { const u = st(m, n); if (u.active !== 'inactive') log(m, n, `Stopped ${n}.`); m.procs = m.procs.filter((p) => p.unit !== n); Object.assign(u, { active: 'inactive', sub: 'dead', pid: null }); }
  /* Запуск машини: читає всі unit-файли й піднімає те, що перелічено в up. */
  function boot(m) {
    const all = DIRS.flatMap((d) => m.vfs.names(d)).filter((n) => /\.(service|timer)$/.test(n)); all.forEach((n) => { load(m, n); st(m, n); });
    (m.enabled || []).forEach((n) => { st(m, full(n)).enabled = true; });
    (m.up || []).forEach((n) => { const old = m.now; m.now = m.booted + 9000; start(m, full(n)); m.now = old; });
    (m.fail || []).forEach((n) => { m.now -= 240000; start(m, full(n)); m.now += 240000; });
  }
  const ago = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}min` : s < 86400 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}min` : `${Math.floor(s / 86400)} days`; };
  const jline = (m, e) => `${strftime(e.t, '%b %d %T')} ${m.name} ${e.tag}${e.pid === null ? '' : `[${e.pid}]`}: ${e.msg}`;
  function next(cal, now) { const m = cal.match(/^(?:(\w{3}) )?(?:\*-\*-(\*|\d+) )?(\*|\d+):(\d+)/) || []; if (cal === 'daily') return now - (now % 864e5) + 864e5; if (cal === 'hourly') return now - (now % 36e5) + 36e5; if (!m[4]) return null; if (m[3] === '*') { const t = now - (now % 36e5) + m[4] * 6e4; return t > now ? t : t + 36e5; } let t = now - (now % 864e5) + m[3] * 36e5 + m[4] * 6e4; if (t <= now) t += 864e5; return t; }
  BIN.systemctl = (c) => {
    const { o, rest } = flags(c.a, ['p', 'property', 'type', 't', 'state', 'n']), m = c.m, op = rest.shift() || 'list-units', ns = rest.map(full);
    const need = (n) => m.loaded[n] || load(m, n);
    const stale = (n) => { const r = read(m, n); return r && m.loaded[n] && r.text !== m.loaded[n].text; };
    if (['start', 'stop', 'restart', 'reload', 'enable', 'disable', 'daemon-reload', 'edit', 'reset-failed', 'mask', 'reload-or-restart', 'try-restart', 'unmask'].includes(op) && c.user !== 'root') die(`Failed to ${op} ${rest[0] || ''}: Interactive authentication required. (потрібен sudo)`.replace('  ', ' '));
    if (op === 'daemon-reload') { DIRS.flatMap((d) => m.vfs.names(d)).filter((n) => /\.(service|timer)$/.test(n)).forEach((n) => { load(m, n); st(m, n); }); Object.keys(m.loaded).forEach((n) => load(m, n)); return 0; }
    if (op === 'list-units' || op === 'list-unit-files') { const l = Object.keys(m.loaded).sort().filter((n) => !o.failed && o.state !== 'failed' ? true : m.units[n]?.active === 'failed'); l.forEach((n) => c.out(op === 'list-units' ? `${n.padEnd(28)} loaded ${m.units[n].active.padEnd(9)} ${m.units[n].sub.padEnd(8)} ${(conf(m, n).Unit?.Description || [n])[0]}\n` : `${n.padEnd(28)} ${m.units[n].enabled ? 'enabled' : 'disabled'}\n`)); c.out(`\n${l.length} ${op === 'list-units' ? 'loaded units' : 'unit files'} listed.\n`); return 0; }
    if (op === 'list-timers') { Object.keys(m.loaded).filter((n) => /\.timer$/.test(n) && m.units[n].active === 'active').forEach((n, i) => { if (!i) c.out(`${'NEXT'.padEnd(24)} UNIT\n`); const cal = (conf(m, n).Timer?.OnCalendar || [''])[0], t = next(cal, m.now); c.out(`${(t ? strftime(t, '%a %F %R UTC') : 'n/a').padEnd(24)} ${n}  (OnCalendar=${cal})\n`); }); return 0; }
    if (op === '--version') return 0;
    if (!ns.length) die('Too few arguments.');
    let code = 0;
    for (const n of ns) {
      const u = need(n) ? st(m, n) : null;
      if (!u && !['is-active', 'is-enabled', 'is-failed'].includes(op)) { c.err(op === 'status' ? `Unit ${n} could not be found.\n` : `Failed to ${op} ${n}: Unit ${n} not found.\n`); code = op === 'status' ? 4 : 5; continue; }
      const warn = () => { if (stale(n)) c.err(`Warning: The unit file, source configuration file or drop-ins of ${n} changed on disk. Run 'systemctl daemon-reload' to reload units.\n`); };
      const failed = () => { c.err(`Job for ${n} failed because the control process exited with error code.\nSee "systemctl status ${n}" and "journalctl -xeu ${n}" for details.\n`); code = 1; };
      switch (op) {
        case 'start': warn(); if (start(m, n)) failed(); break; case 'stop': warn(); stop(m, n); break;
        case 'restart': case 'try-restart': warn(); stop(m, n); if (start(m, n)) failed(); break;
        case 'reload': case 'reload-or-restart': { const p = m.procs.find((x) => x.unit === n), f = p && m.vfs.stat(String((conf(m, n).Service?.ExecStart || [p.cmd]).slice(-1)[0]).split(' ')[0]); if (!p) { c.err(`Failed to reload ${n}: Unit ${n} is not active.\n`); code = 1; } else if (SVC[`${f?.svc}:reload`]) { if (SVC[`${f.svc}:reload`]({ m, proc: p })) failed(); else log(m, n, `Reloaded ${n}.`); } else if (op === 'reload') { c.err(`Failed to reload ${n}: Job type reload is not applicable for unit ${n}.\n`); code = 1; } else { stop(m, n); start(m, n); } break; }
        case 'enable': case 'disable': { const on = op === 'enable', want = (conf(m, n).Install?.WantedBy || [])[0]; if (on && !want) { c.err('The unit files have no installation config (WantedBy=, RequiredBy=, …). This means they are not meant to be enabled.\n'); break; } if (u.enabled !== on) c.err(on ? `Created symlink /etc/systemd/system/${want}.wants/${n} → ${m.loaded[n].path}.\n` : `Removed "/etc/systemd/system/${want}.wants/${n}".\n`); u.enabled = on; if (o.now) { if (on) { if (start(m, n)) failed(); } else stop(m, n); } break; }
        case 'reset-failed': if (u.active === 'failed') Object.assign(u, { active: 'inactive', sub: 'dead' }); break;
        case 'is-active': c.out(o.quiet || o.q ? '' : `${u?.active || 'inactive'}\n`); if (u?.active !== 'active') code = 3; break;
        case 'is-enabled': if (!u) { c.err(`Failed to get unit file state for ${n}: No such file or directory\n`); code = 1; break; } c.out(o.quiet || o.q ? '' : `${u.enabled ? 'enabled' : 'disabled'}\n`); if (!u.enabled) code = 1; break;
        case 'is-failed': c.out(`${u?.active || 'inactive'}\n`); if (u?.active !== 'failed') code = 1; break;
        case 'cat': [m.loaded[n].path, ...m.loaded[n].drop].forEach((p) => c.out(`# ${p}\n${m.fs[p]?.t || ''}\n`)); break;
        case 'show': { const k = conf(m, n), all = { ActiveState: u.active, SubState: u.sub, MainPID: u.pid || 0, Result: u.result || 'success', UnitFileState: u.enabled ? 'enabled' : 'disabled', ...Object.fromEntries(Object.entries({ ...k.Service, ...k.Unit }).map(([a, b]) => [a, b.join(' ')])) }, ps = (o.p || o.property)?.split(','); Object.entries(all).filter(([a]) => !ps || ps.includes(a)).forEach(([a, b]) => c.out(o.value ? `${b}\n` : `${a}=${b}\n`)); break; }
        case 'edit': { const f = o.full ? m.loaded[n].path : `/etc/systemd/system/${n}.d/override.conf`; if (!o.full) m.vfs.mkdir(`/etc/systemd/system/${n}.d`, 'root', true); c.sh.root?.openEditor({ title: `${m.name}:${f}`, text: m.fs[f]?.t ?? '[Service]\n', save(t) { m.vfs.write(f, t.endsWith('\n') ? t : `${t}\n`, 'root'); load(m, n); return ''; } }); break; }
        case 'status': {
          warn(); const p = m.procs.find((x) => x.unit === n), dot = u.active === 'active' ? '●' : u.active === 'failed' ? '×' : '○';
          c.out(`${dot} ${n} - ${(conf(m, n).Unit?.Description || [n])[0]}\n     Loaded: loaded (${m.loaded[n].path}; ${u.enabled ? 'enabled' : 'disabled'}; preset: enabled)\n${m.loaded[n].drop.length ? `    Drop-In: ${m.loaded[n].drop.join(' ')}\n` : ''}     Active: ${u.active}${u.active === 'inactive' ? ' (dead)' : u.active === 'failed' ? ` (Result: ${u.result})` : ` (${u.sub})`}${u.since && u.active !== 'inactive' ? ` since ${strftime(u.since, '%a %F %T UTC')}; ${ago(m.now - u.since)} ago` : ''}\n`);
          if (u.active === 'failed') c.out(`    Process: ExecStart=${(conf(m, n).Service?.ExecStart || [''])[0]} (code=exited, status=${u.code})\n`);
          if (p) c.out(`   Main PID: ${p.pid} (${p.comm})\n     Memory: ${hum(p.rss * 1024)}\n        CPU: ${p.cpu}%\n`);
          const j = m.journal.filter((e) => e.unit === n).slice(-(o.n || 10)); if (j.length) c.out(`\n${j.map((e) => jline(m, e)).join('\n')}\n`); if (u.active !== 'active') code = 3; break;
        }
        default: die(`Unknown command verb '${op}'.`);
      }
    }
    return code;
  };
  BIN.journalctl = (c) => {
    const { o } = flags(c.a, ['u', 'n', 'p', 'since', 'until', 'unit', 'o', 'g', 't', 'lines', 'priority', 'vacuum-size', 'vacuum-time']), m = c.m, un = o.u || o.unit, P = { emerg: 0, alert: 1, crit: 2, err: 3, warning: 4, notice: 5, info: 6 }, lv = o.p || o.priority;
    if (o['disk-usage']) { c.out('Archived and active journals take up 184.0M in the file system.\n'); return 0; }
    let l = [...m.journal].sort((a, b) => a.t - b.t);
    if (un) l = l.filter((e) => e.unit === full(un)); if (o.k) l = l.filter((e) => e.tag === 'kernel'); if (o.t) l = l.filter((e) => e.tag === o.t); if (lv !== undefined) l = l.filter((e) => e.p <= (P[lv] ?? Number(lv)));
    if (o.since) { const t = when(o.since.replace(/^-(\d+)/, '$1').replace(/^(\d+\s*\w+)$/, '$1 ago'), m.now); l = l.filter((e) => e.t >= t); } if (o.until) { const t = when(o.until, m.now); l = l.filter((e) => e.t <= t); } if (o.b) l = l.filter((e) => e.t >= m.booted); if (o.g) l = l.filter((e) => new RegExp(o.g, 'i').test(e.msg));
    const n = o.n ?? o.lines; if (n && n !== true) l = l.slice(-Number(n)); if (o.r) l.reverse();
    if (!l.length) { c.out('-- No entries --\n'); return 0; } l.forEach((e) => c.out(`${o.o === 'cat' ? e.msg : jline(m, e)}\n`)); return 0;
  };
  BIN.dmesg = (c) => c.m.journal.filter((e) => e.tag === 'kernel').forEach((e) => c.out(`${/T/.test(c.a.join('')) ? `[${strftime(e.t, '%a %b %e %T %Y')}]` : `[${((e.t - c.m.booted) / 1000).toFixed(6)}]`} ${e.msg}\n`));
  BIN.logger = (c) => { const { o, rest } = flags(c.a, ['t', 'p']); c.m.journal.push({ t: c.m.now, unit: null, msg: rest.join(' '), p: /err/.test(o.p || '') ? 3 : 6, tag: o.t || c.user, pid: null }); };
  BIN['systemd-analyze'] = (c) => { if (c.a[0] === 'calendar') { const t = next(c.a[1] || '', c.m.now); if (!t) die('Failed to parse calendar specification'); c.out(`    Next elapse: ${strftime(t, '%a %F %T UTC')}\n`); return 0; } if (c.a[0] === 'verify') { const p = c.a[1], t = V(c).read(ab(c, p), c.user), k = ini(t); if (!k.Service?.ExecStart) c.err(`${p}: Service has no ExecStart= setting. Refusing.\n`); return k.Service?.ExecStart ? 0 : 1; } return die('у симуляторі є calendar і verify'); };

  // ---------- процеси й пам’ять ----------
  const mem = (m) => m.mem || { total: 4e9 }, pct = (m, p) => ((p.rss * 1024 * 100) / mem(m).total).toFixed(1), usedMem = (m) => m.procs.reduce((s, p) => s + p.rss * 1024, 0) + 3e8;
  const all = (m) => [{ pid: 1, user: 'root', cmd: '/sbin/init', comm: 'systemd', cpu: 0, rss: 12800, stat: 'Ss', start: m.booted }, ...m.procs, { pid: 2090, user: 'engineer', cmd: '-bash', comm: 'bash', cpu: 0, rss: 5200, stat: 'Ss', start: m.now - 6e5 }];
  BIN.ps = (c) => {
    const a = c.a.join(' '), m = c.m, so = (a.match(/--sort[= ](-?)%?(\w+)/) || []), pidf = a.match(/-p\s*(\d+)/), of = a.match(/-e?o\s*([\w%,=]+)/), cf = a.match(/-C\s*(\S+)/);
    let l = all(m); if (pidf) l = l.filter((p) => p.pid === +pidf[1]); else if (cf) l = l.filter((p) => p.comm === cf[1]); else if (!/a|e/.test(a.replace(/--sort\S*/, '').replace(/-u \S+/, ''))) l = l.filter((p) => p.user === c.user); const uf = a.match(/-u (\S+)/); if (uf) l = all(m).filter((p) => p.user === uf[1]);
    const col = { pid: (p) => p.pid, ppid: (p) => p.ppid || 1, user: (p) => p.user, cpu: (p) => p.cpu.toFixed(1), pcpu: (p) => p.cpu.toFixed(1), mem: (p) => pct(m, p), pmem: (p) => pct(m, p), rss: (p) => p.rss, vsz: (p) => Math.round(p.rss * 2.6), stat: (p) => p.stat, state: (p) => p.stat[0], cmd: (p) => p.cmd, args: (p) => p.cmd, command: (p) => p.cmd, comm: (p) => p.comm, etime: (p) => ago(m.now - p.start), wchan: (p) => (p.stat[0] === 'D' ? 'io_schedule' : '-'), ni: (p) => p.nice || 0, start: (p) => strftime(p.start, '%b%d') };
    if (so[2]) { const k = col[so[2]] || die('error: unknown sort specifier', 1); l = [...l].sort((x, y) => (parseFloat(k(x)) - parseFloat(k(y)) || 0) * (so[1] ? -1 : 1)); }
    const W = { pid: 7, ppid: 7, user: 9, cpu: 5, pcpu: 5, mem: 5, pmem: 5, rss: 8, vsz: 8, stat: 5 };
    const cols = of ? of[1].replace(/%/g, '').split(',').map((x) => x.replace('=', '')) : /u/.test(a) && !uf ? ['user', 'pid', 'cpu', 'mem', 'vsz', 'rss', 'stat', 'start', 'cmd'] : ['pid', 'user', 'stat', 'cmd'];
    cols.forEach((x) => col[x] || die(`error: unknown user-defined format specifier "${x}"`, 1));
    const row = (f) => `${cols.map((x, i) => (i === cols.length - 1 ? String(f(x)) : /^(user|stat|comm|start|wchan)$/.test(x) ? String(f(x)).padEnd(W[x] || 12) : String(f(x)).padStart(W[x] || 7))).join(' ')}\n`;
    if (!/=/.test(of?.[1] || '')) c.out(row((x) => ({ cpu: '%CPU', pcpu: '%CPU', mem: '%MEM', pmem: '%MEM', cmd: 'COMMAND', args: 'COMMAND' }[x] || x.toUpperCase()))); l.forEach((p) => c.out(row((x) => col[x](p)))); return l.length ? 0 : 1;
  };
  const loadavg = (m) => { const n = m.procs.reduce((s, p) => s + (p.load || p.cpu / 100), 0.08); return [n, n * 0.97, n * 0.9].map((x) => x.toFixed(2)); };
  BIN.uptime = (c) => c.out(` ${strftime(c.m.now, '%T')} up ${ago(c.m.now - c.m.booted)},  1 user,  load average: ${loadavg(c.m).join(', ')}\n`);
  BIN.w = BIN.uptime;
  const cpu = (m) => { const n = m.cpus || 2, us = Math.min(100, m.procs.reduce((s, p) => s + (p.stat[0] === 'D' ? 0 : p.cpu), 0) / n), wa = Math.min(100 - us, m.procs.filter((p) => p.stat[0] === 'D').length ? 78 : 0.3); return { us, sy: us * 0.12, wa, id: Math.max(0, 100 - us * 1.12 - wa) }; };
  BIN.top = (c) => { const m = c.m, u = cpu(m), t = mem(m).total, n = usedMem(m); BIN.uptime({ ...c, out: (x) => c.out(`top -${x}`) }); c.out(`Tasks: ${all(m).length} total\n%Cpu(s): ${u.us.toFixed(1)} us, ${u.sy.toFixed(1)} sy, ${u.id.toFixed(1)} id, ${u.wa.toFixed(1)} wa\nMiB Mem : ${(t / 1048576).toFixed(1)} total, ${((t - n) / 1048576).toFixed(1)} free, ${(n / 1048576).toFixed(1)} used\n\n`); BIN.ps({ ...c, a: ['-eo', 'pid,user,stat,pcpu,pmem,comm', `--sort=-${/M|mem/i.test(c.a.join(' ')) ? 'pmem' : 'pcpu'}`] }); };
  BIN.htop = BIN.top;
  BIN.free = (c) => { const { o } = flags(c.a), M = mem(c.m), u = usedMem(c.m), cache = Math.max(0, (M.total - u) * 0.72), f = (x) => (o.h ? `${hum(x)}i` : String(Math.round(x / (o.m ? 1048576 : o.g ? 1073741824 : 1024)))).padStart(12), row = (n, l) => c.out(`${n.padEnd(7)}${l.map(f).join('')}\n`); c.out(`${' '.repeat(7)}${['total', 'used', 'free', 'shared', 'buff/cache', 'available'].map((x) => x.padStart(12)).join('')}\n`); row('Mem:', [M.total, u, M.total - u - cache, 2.1e6, cache, (M.total - u) * 0.95]); row('Swap:', [M.swap || 0, M.swapUsed || 0, (M.swap || 0) - (M.swapUsed || 0)]); };
  BIN.vmstat = (c) => { const u = cpu(c.m), b = c.m.procs.filter((p) => p.stat[0] === 'D').length, n = Number(flags(c.a).rest[1] || 1); c.out(' r  b   swpd     free     bi     bo us sy id wa\n'); const io = c.m.procs.reduce((s, p) => [s[0] + (p.io?.r || 0), s[1] + (p.io?.w || 0)], [0, 0]); for (let i = 0; i < Math.min(n, 10); i++) c.out(`${String(Math.round(u.us / 50)).padStart(2)} ${String(b).padStart(2)}      0 ${String(Math.round((mem(c.m).total - usedMem(c.m)) / 1024)).padStart(8)} ${String(Math.round(io[0] * 1024)).padStart(6)} ${String(Math.round(io[1] * 1024)).padStart(6)} ${String(Math.round(u.us)).padStart(2)} ${String(Math.round(u.sy)).padStart(2)} ${String(Math.round(u.id)).padStart(2)} ${String(Math.round(u.wa)).padStart(2)}\n`); };
  BIN.iostat = (c) => { const u = cpu(c.m), io = {}; c.m.procs.forEach((p) => { if (p.io) { const d = (io[p.io.dev] ||= { r: 0, w: 0 }); d.r += p.io.r; d.w += p.io.w; } }); c.out(`avg-cpu:  %user   %system %iowait  %idle\n          ${[u.us, u.sy, u.wa, u.id].map((x) => x.toFixed(2).padStart(6)).join('  ')}\n\nDevice        rMB/s   wMB/s   await  aqu-sz  %util\n`); (c.m.blk || ['nvme0n1']).forEach((d) => { const x = io[d] || { r: 0.1, w: 0.2 }, t = Math.min(100, (x.r + x.w) / 1.25); c.out(`${d.padEnd(12)}${x.r.toFixed(1).padStart(7)} ${x.w.toFixed(1).padStart(7)} ${(t > 90 ? 86.4 : 0.8).toFixed(1).padStart(7)} ${(t > 90 ? 9.7 : 0.1).toFixed(1).padStart(7)} ${t.toFixed(1).padStart(6)}\n`); }); };
  BIN.iotop = (c) => { root(c, 'Netlink error: Operation not permitted (потрібен sudo)'); c.out(`${'PID'.padStart(7)} ${'USER'.padEnd(9)} DISK READ   DISK WRITE  COMMAND\n`); c.m.procs.filter((p) => p.io).sort((a, b) => b.io.w + b.io.r - a.io.w - a.io.r).forEach((p) => c.out(`${String(p.pid).padStart(7)} ${p.user.padEnd(9)} ${`${p.io.r.toFixed(1)} M/s`.padEnd(11)} ${`${p.io.w.toFixed(1)} M/s`.padEnd(11)} ${p.cmd}\n`)); };
  BIN.pidstat = BIN.iotop;
  function kill(c, p, sig) {
    if (p.pid === 1) return; if (c.user !== 'root' && p.user !== c.user) die(`(${p.pid}) - Operation not permitted`);
    if (sig === '0' || sig === 'HUP' || sig === '1') return; if (p.stubborn && sig !== '9' && sig !== 'KILL') return;
    const m = c.m; m.procs = m.procs.filter((x) => x !== p); (m.held || []).filter((h) => h.pid === p.pid).forEach((h) => m.held.splice(m.held.indexOf(h), 1));
    if (p.unit) { const u = m.units[p.unit], rs = (conf(m, p.unit).Service?.Restart || ['no']).slice(-1)[0], nine = sig === '9' || sig === 'KILL'; log(m, p.unit, `${p.unit}: Main process exited, code=killed, status=${nine ? '9/KILL' : '15/TERM'}`, 5); if (rs === 'always' || (rs !== 'no' && nine)) { u.active = 'inactive'; log(m, p.unit, `${p.unit}: Scheduled restart job, restart counter is at 1.`); start(m, p.unit); } else Object.assign(u, { active: nine ? 'failed' : 'inactive', sub: nine ? 'failed' : 'dead', result: nine ? 'signal' : 'success', pid: null }); }
  }
  BIN.kill = (c) => { let sig = 'TERM'; const a = [...c.a]; if (a[0] === '-l') { c.out('HUP INT QUIT KILL TERM STOP CONT\n'); return 0; } if (a[0] === '-s') { a.shift(); sig = a.shift(); } else if (/^-/.test(a[0] || '')) sig = a.shift().slice(1).replace(/^SIG/, ''); if (!a.length) die('usage: kill [-s sigspec] pid'); return a.reduce((s, x) => { const p = c.m.procs.find((y) => y.pid === +x); if (!p) { c.err(`kill: (${x}) - No such process\n`); return 1; } kill(c, p, sig); return s; }, 0); };
  const match = (c, a) => { const { o, rest } = flags(a, ['u', 's']), re = new RegExp(rest[0] ?? die('no matching criteria specified', 2)); return { o, l: c.m.procs.filter((p) => re.test(o.f ? p.cmd : p.comm) && (!o.u || p.user === o.u)) }; };
  BIN.pgrep = (c) => { const { o, l } = match(c, c.a); l.forEach((p) => c.out(`${p.pid}${o.a || o.l ? ` ${o.a ? p.cmd : p.comm}` : ''}\n`)); return l.length ? 0 : 1; };
  BIN.pkill = (c) => { let sig = 'TERM'; const a = c.a.filter((x) => { const m = x.match(/^-(?:SIG)?(\d+|KILL|TERM|HUP|INT)$/); if (m) sig = m[1]; return !m; }), { l } = match(c, a); l.forEach((p) => kill(c, p, sig)); return l.length ? 0 : 1; };
  BIN.killall = BIN.pkill; BIN.renice = (c) => c.out('');
  BIN.lsof = (c) => { const m = c.m, { o, rest } = flags(c.a, ['i', 'p', 'u']); const h = 'COMMAND    PID USER      SIZE/OFF NAME\n', row = (p, sz, n) => c.out(`${p.comm.slice(0, 9).padEnd(9)} ${String(p.pid).padStart(4)} ${p.user.padEnd(9)} ${String(sz).padStart(8)} ${n}\n`); if (o.i || c.a.some((x) => /^-\w*i/.test(x))) { root(c, ' немає прав бачити чужі сокети (потрібен sudo)'); const pt = c.a.join(' ').match(/:(\d+)/); c.out(h); m.procs.forEach((p) => (p.listen || []).filter((l) => !pt || l.port === +pt[1]).forEach((l) => row(p, '0t0', `TCP ${l.ip === '0.0.0.0' ? '*' : l.ip}:${l.port} (LISTEN)`))); return 0; } c.out(h); const del = c.a.some((x) => /\+L1/.test(x)); (m.held || []).forEach((x) => { const p = m.procs.find((y) => y.pid === x.pid); if (p && (c.user === 'root' || p.user === c.user)) row(p, x.sz, `${x.path} (deleted)`); }); if (!del) m.procs.forEach((p) => (p.files || []).filter((f) => m.fs[f] && (!rest.length || rest.some((r) => f.startsWith(ab(c, r))))).forEach((f) => row(p, V(c).size(m.fs[f]), f))); return 0; };
  BIN.fuser = (c) => { const p = c.a.join(' ').match(/(\d+)\/tcp/); c.m.procs.filter((x) => (x.listen || []).some((l) => p && l.port === +p[1])).forEach((x) => c.out(`${p[0]}: ${x.pid}\n`)); };

  // ---------- диски ----------
  BIN.df = (c) => {
    const { o, rest } = flags(c.a, ['t', 'x', 'output']), v = V(c), ds = c.m.disks || [{ dev: '/dev/nvme0n1p1', fs: 'ext4', mount: '/', size: 21474836480, base: 6.4e9 }];
    const l = rest.length ? rest.map((p) => { if (!v.stat(ab(c, p))) die(`${p}: No such file or directory`); return ds.filter((d) => d.mount === '/' || ab(c, p) === d.mount || ab(c, p).startsWith(`${d.mount}/`)).sort((a, b) => b.mount.length - a.mount.length)[0]; }) : ds;
    const R = [o.i ? ['Filesystem', 'Inodes', 'IUsed', 'IFree', 'IUse%', 'Mounted on'] : ['Filesystem', ...(o.T ? ['Type'] : []), ...(o.h ? ['Size', 'Used', 'Avail', 'Use%'] : ['1K-blocks', 'Used', 'Available', 'Use%']), 'Mounted on']];
    l.forEach((d) => { const u = c.m.disks ? Math.min(d.size, v.used(d)) : d.base, f = (x) => (o.h ? hum(x) : String(Math.round(x / 1024))), n = Math.round(d.size / 16384), iu = Math.round(n * (d.inodes || 0.06)); R.push(o.i ? [d.dev, `${n}`, `${iu}`, `${n - iu}`, `${Math.ceil((iu / n) * 100)}%`, d.mount] : [d.dev, ...(o.T ? [d.fs] : []), f(d.size), f(u), f(Math.max(0, d.size - u)), `${Math.ceil((u / d.size) * 100)}%`, d.mount]); });
    const k = o.output && String(o.output).split(','), idx = k && k.map((x) => ({ source: 0, size: 1, used: 2, avail: 3, pcent: 4, target: 5 }[x])), Q = k ? R.map((r) => idx.map((i) => r[i])) : R, w = Q[0].map((_, i) => Math.max(...Q.map((r) => r[i].length)));
    Q.forEach((r) => c.out(`${r.map((x, i) => (i === 0 && !k ? x.padEnd(w[i]) : i === r.length - 1 && !k ? x : x.padStart(w[i]))).join(' ')}\n`));
  };
  BIN.du = (c) => {
    const { o, rest } = flags(c.a, ['d', 'max-depth']), v = V(c), max = o.s ? 0 : Number(o.d ?? o['max-depth'] ?? Infinity), f = (n) => (o.h ? hum(n) : o.b ? String(n) : o.m ? String(Math.ceil(n / 1048576)) : String(Math.max(4, Math.ceil(n / 4096) * 4))); let st = 0;
    (rest.length ? rest : ['.']).forEach((r) => { const base = v.real(ab(c, r)); if (!c.m.fs[base]) { c.err(`du: cannot access '${r}': No such file or directory\n`); st = 1; return; } const u = v.under(base), dirs = u.filter((p) => c.m.fs[p].d || p === base || o.a).reverse(); dirs.forEach((d) => { const deep = d === base ? 0 : d.slice(base === '/' ? 0 : base.length).split('/').length - 1; if (deep > max) return; const n = u.filter((p) => p === d || p.startsWith(d === '/' ? '/' : `${d}/`)).reduce((s, p) => s + (c.m.fs[p].d ? 4096 : v.size(c.m.fs[p])), 0) + (c.m.disks || []).filter((x) => x.hidden && x.mount === d).length; c.out(`${f(n)}\t${d === base ? r : r.replace(/\/$/, '') + d.slice(base === '/' ? 0 : base.length)}\n`); }); });
    return st;
  };
  BIN.lsblk = (c) => { const m = c.m; c.out('NAME            SIZE TYPE MOUNTPOINTS\n'); (m.blkdev || [{ n: 'nvme0n1', s: 21474836480 }]).forEach((d) => { c.out(`${d.n.padEnd(14)} ${hum(d.s).padStart(5)} disk ${d.mnt || ''}\n`); Object.entries(m.lvm?.lvs || {}).filter(([, l]) => m.lvm.pvs[`/dev/${d.n}`] === l.vg).forEach(([n, l]) => c.out(`${`└─${l.vg}-${n}`.padEnd(14)} ${hum(l.size).padStart(5)} lvm  ${(m.disks || []).find((x) => x.lv === n)?.mount || ''}\n`)); }); };
  BIN.mount = (c) => (c.m.disks || []).forEach((d) => c.out(`${d.dev} on ${d.mount} type ${d.fs} (rw,relatime)\n`)); BIN.findmnt = BIN.mount;
  const lvm = (c) => { root(c, 'Running as a non-root user. Functionality may be unavailable. (потрібен sudo)'); return c.m.lvm || (c.m.lvm = { pvs: {}, vgs: {}, lvs: {} }); };
  const vgsize = (c, vg) => Object.entries(c.m.lvm.pvs).filter(([, v]) => v === vg).reduce((s, [d]) => s + c.m.blkdev.find((b) => `/dev/${b.n}` === d).s, 0), vgfree = (c, vg) => vgsize(c, vg) - Object.values(c.m.lvm.lvs).filter((l) => l.vg === vg).reduce((s, l) => s + l.size, 0);
  const g = (n) => `${(n / 1073741824).toFixed(2)}g`;
  BIN.pvs = (c) => { const L = lvm(c); c.out('  PV             VG   Fmt  PSize\n'); Object.entries(L.pvs).forEach(([d, v]) => c.out(`  ${d.padEnd(14)} ${(v || '').padEnd(4)} lvm2 ${g(c.m.blkdev.find((b) => `/dev/${b.n}` === d).s)}\n`)); };
  BIN.vgs = (c) => { const L = lvm(c); c.out('  VG   #PV #LV VSize   VFree\n'); Object.keys(L.vgs).forEach((v) => c.out(`  ${v.padEnd(4)}   ${Object.values(L.pvs).filter((x) => x === v).length}   ${Object.values(L.lvs).filter((x) => x.vg === v).length} ${g(vgsize(c, v))} ${g(vgfree(c, v))}\n`)); };
  BIN.vgdisplay = BIN.vgs; BIN.pvdisplay = BIN.pvs;
  BIN.lvs = (c) => { const L = lvm(c); c.out('  LV    VG   Attr       LSize\n'); Object.entries(L.lvs).forEach(([n, l]) => c.out(`  ${n.padEnd(5)} ${l.vg.padEnd(4)} -wi-ao---- ${g(l.size)}\n`)); }; BIN.lvdisplay = BIN.lvs;
  BIN.pvcreate = (c) => { const L = lvm(c), d = c.a[0], b = (c.m.blkdev || []).find((x) => `/dev/${x.n}` === d); if (!b) die(`No device found for ${d}.`); if (b.mnt || L.pvs[d] !== undefined) die(`Can't initialize physical volume "${d}": device is in use`); L.pvs[d] = ''; c.out(`  Physical volume "${d}" successfully created.\n`); };
  BIN.vgextend = (c) => { const L = lvm(c), [v, d] = c.a; if (!L.vgs[v]) die(`Volume group "${v}" not found`); if (L.pvs[d] === undefined) { if (!(c.m.blkdev || []).some((x) => `/dev/${x.n}` === d && !x.mnt)) die(`No device found for ${d}.`); c.out(`  Physical volume "${d}" successfully created.\n`); } else if (L.pvs[d]) die(`Physical volume '${d}' is already in volume group '${L.pvs[d]}'`); L.pvs[d] = v; c.out(`  Volume group "${v}" successfully extended\n`); };
  BIN.lvextend = (c) => { const L = lvm(c), { o, rest } = flags(c.a, ['L', 'l', 'size', 'extents']), n = (rest[0] || '').split(/[/]|-(?=[^-]+$)/).pop(), l = L.lvs[n]; if (!l) die(`Failed to find logical volume "${rest[0] || ''}"`); const s = o.L || o.size, e = o.l || o.extents, free = vgfree(c, l.vg); let to; if (s) to = s[0] === '+' ? l.size + bytes(s.slice(1)) : bytes(s); else if (/^\+100%FREE$/i.test(e || '')) to = l.size + free; else die('Please specify either size or extents.'); if (Number.isNaN(to)) die(`Invalid argument for --size: ${s}`); if (to <= l.size) die('New size given is not larger than existing size'); if (to - l.size > free) die(`Insufficient free space: ${Math.ceil((to - l.size) / 4194304)} extents needed, but only ${Math.floor(free / 4194304)} available`, 5); c.out(`  Size of logical volume ${l.vg}/${n} changed from ${g(l.size)} to ${g(to)}.\n  Logical volume ${l.vg}/${n} successfully resized.\n`); l.size = to; if (o.r || o.resizefs) grow(c, n); };
  BIN.lvresize = BIN.lvextend;
  const grow = (c, n) => { const d = c.m.disks.find((x) => x.lv === n); d.size = c.m.lvm.lvs[n].size; c.out(`The filesystem on ${d.dev} is now ${Math.round(d.size / 4096)} (4k) blocks long.\n`); };
  const fsgrow = (kind) => (c) => { root(c); const d = (c.m.disks || []).find((x) => x.lv && (x.dev === c.a[0] || x.mount === c.a[0] || `/dev/${c.m.lvm.lvs[x.lv].vg}/${x.lv}` === c.a[0])); if (!d) die(`Couldn't find valid filesystem superblock on ${c.a[0]}`); if (d.fs !== kind) die(kind === 'ext4' ? `Bad magic number in super-block while trying to open ${c.a[0]} (тут ${d.fs})` : `${c.a[0]} is not a mounted XFS filesystem`); grow(c, d.lv); };
  BIN.resize2fs = fsgrow('ext4'); BIN.xfs_growfs = fsgrow('xfs');
  BIN.logrotate = (c) => { root(c, 'error: потрібен sudo'); const { o, rest } = flags(c.a, ['s']); c.sh.m.vfs.read(ab(c, rest[0] || '/etc/logrotate.conf'), 'root'); c.out(o.d ? 'reading config file, debug mode: нічого не змінено\n' : ''); };
  BIN.truncate = (c) => { const { rest, o } = flags(c.a, ['s']); if (o.s !== '0') die('у симуляторі лише -s 0'); rest.forEach((f) => V(c).write(ab(c, f), '', c.user)); };

  // ---------- користувачі й права ----------
  const setmode = (f, s) => { if (/^[0-7]{3,4}$/.test(s)) return parseInt(s, 8) | (f.d && s.length < 4 ? f.m & 0o6000 : 0); let m = f.m; for (const p of s.split(',')) { const x = p.match(/^([ugoa]*)([-+=])([rwxXst]*)$/) || die(`invalid mode: '${s}'`); const w = !x[1] || /a/.test(x[1]) ? 'ugo' : x[1]; let b = 0; for (const k of x[3]) { const n = { r: 4, w: 2, x: 1, X: f.d || f.m & 0o111 ? 1 : 0 }[k]; if (n) [...w].forEach((y) => { b |= n << { u: 6, g: 3, o: 0 }[y]; }); if (k === 's') { if (/g/.test(w)) b |= 0o2000; if (/u/.test(w)) b |= 0o4000; } if (k === 't') b |= 0o1000; } if (x[2] === '+') m |= b; else if (x[2] === '-') m &= ~b; else { [...w].forEach((y) => { m &= ~(7 << { u: 6, g: 3, o: 0 }[y]); }); m |= b; } } return m; };
  const onfiles = (c, fs, deep, fn) => fs.reduce((s, p) => { const v = V(c), r = v.real(ab(c, p)); if (!c.m.fs[r]) { c.err(`${c.name}: cannot access '${p}': No such file or directory\n`); return 1; } (deep ? v.under(r) : [r]).forEach((x) => { try { fn(c.m.fs[x], x); } catch (e) { if (!(e instanceof ShErr)) throw e; c.err(`${c.name}: ${e.message.replace('%', x)}\n`); s = 1; } }); return s; }, 0);
  BIN.chmod = (c) => { const a = c.a.filter((x) => !/^-[RvfcR]+$/.test(x)), deep = c.a.some((x) => /^-\w*R/.test(x) || x === '--recursive'), md = a.shift() ?? die('missing operand'); if (!a.length) die(`missing operand after '${md}'`); return onfiles(c, a, deep, (f) => { if (c.user !== 'root' && f.o !== c.user) die("changing permissions of '%': Operation not permitted"); f.m = setmode(f, md); }); };
  BIN.chown = (c) => { const { o, rest } = flags(c.a), [u, gr] = (rest.shift() ?? die('missing operand')).split(':'); if (u && !c.m.users[u]) die(`invalid user: '${u}'`); if (gr && !(gr in c.m.groups)) die(`invalid group: '${u}:${gr}'`); return onfiles(c, rest, o.R, (f) => { if (c.user !== 'root' && !(!u && f.o === c.user && V(c).groups(c.user).includes(gr))) die("changing ownership of '%': Operation not permitted"); if (u) f.o = u; if (gr) f.g = gr; }); };
  BIN.chgrp = (c) => { const { o, rest } = flags(c.a), gr = rest.shift(); if (!(gr in c.m.groups)) die(`invalid group: '${gr}'`); return onfiles(c, rest, o.R, (f) => { if (c.user !== 'root' && !(f.o === c.user && V(c).groups(c.user).includes(gr))) die("changing group of '%': Operation not permitted"); f.g = gr; }); };
  BIN.id = (c) => { const { o, rest } = flags(c.a), u = rest[0] || c.user, U = c.m.users[u]; if (!U) die(`'${u}': no such user`); const gs = [...new Set([U.g || u, ...V(c).groups(u)])]; if (o.u) c.out(`${o.n ? u : U.uid}\n`); else if (o.G || o.g) c.out(`${(o.g ? gs.slice(0, 1) : gs).join(' ')}\n`); else c.out(`uid=${U.uid}(${u}) gid=${U.uid}(${gs[0]}) groups=${gs.map((x, i) => `${i ? 1100 + i : U.uid}(${x})`).join(',')}\n`); };
  BIN.groups = (c) => { const u = c.a[0] || c.user; if (!c.m.users[u]) die(`'${u}': no such user`); c.out(`${c.a[0] ? `${u} : ` : ''}${[...new Set([c.m.users[u].g || u, ...V(c).groups(u)])].join(' ')}\n`); };
  const pw = (c) => { const m = c.m; m.fs['/etc/passwd'].t = `${Object.entries(m.users).map(([n, u]) => `${n}:x:${u.uid}:${u.uid}::${u.home}:${u.sh || '/usr/sbin/nologin'}`).join('\n')}\n`; };
  BIN.useradd = (c) => { root(c); const { o, rest } = flags(c.a, ['s', 'g', 'G', 'd', 'u', 'c', 'shell', 'home-dir']), u = rest[0] || die('usage: useradd [options] LOGIN'), m = c.m; if (m.users[u]) die(`user '${u}' already exists`, 9); (o.G || '').split(',').filter(Boolean).forEach((x) => { if (!(x in m.groups)) die(`group '${x}' does not exist`, 6); }); m.users[u] = { uid: o.r ? 990 : 1001 + Object.keys(m.users).length, home: o.d || `/home/${u}`, sh: o.s || o.shell || '/bin/bash', ...(o.g ? { g: o.g } : {}) }; if (!o.g) m.groups[u] = m.groups[u] || []; (o.G || '').split(',').filter(Boolean).forEach((x) => m.groups[x].push(u)); if (o.m) { m.vfs.mkdir(m.users[u].home, 'root', true); Object.assign(m.fs[m.users[u].home], { o: u, g: o.g || u }); } pw(c); };
  BIN.adduser = BIN.useradd; BIN.groupadd = (c) => { root(c); const g1 = flags(c.a, ['g']).rest[0]; if (g1 in c.m.groups) die(`group '${g1}' already exists`, 9); c.m.groups[g1] = []; };
  BIN.usermod = (c) => { root(c); const { o, rest } = flags(c.a, ['G', 's', 'g', 'd']), u = rest[0], m = c.m; if (!m.users[u]) die(`user '${u}' does not exist`, 6); if (o.G) { const l = o.G.split(','); l.forEach((x) => { if (!(x in m.groups)) die(`group '${x}' does not exist`, 6); }); if (!o.a) Object.keys(m.groups).forEach((x) => { m.groups[x] = m.groups[x].filter((y) => y !== u); }); l.forEach((x) => { if (!m.groups[x].includes(u)) m.groups[x].push(u); }); } if (o.g) m.users[u].g = o.g; if (o.s) m.users[u].sh = o.s; pw(c); };
  BIN.gpasswd = (c) => { root(c); const { o, rest } = flags(c.a, ['a', 'd']); const l = c.m.groups[rest[0]] || die(`group '${rest[0]}' does not exist`); if (o.a) l.push(o.a); if (o.d) c.m.groups[rest[0]] = l.filter((x) => x !== o.d); };
  BIN.userdel = (c) => { root(c); const u = flags(c.a).rest[0]; if (!c.m.users[u]) die(`user '${u}' does not exist`, 6); delete c.m.users[u]; Object.keys(c.m.groups).forEach((x) => { c.m.groups[x] = c.m.groups[x].filter((y) => y !== u); }); delete c.m.groups[u]; pw(c); };
  BIN.namei = (c) => { const p = ab(c, flags(c.a).rest[0]); c.out(`f: ${p}\n`); let at = ''; ['/', ...p.split('/').filter(Boolean)].forEach((x) => { at = x === '/' ? '/' : `${at === '/' ? '' : at}/${x}`; const f = c.m.fs[at]; c.out(f ? `${modeStr(f)} ${f.o.padEnd(8)} ${f.g.padEnd(8)} ${x}\n` : `                             ${x} - No such file or directory\n`); }); };
  BIN.crontab = (c) => { const { o, rest } = flags(c.a, ['u']), f = `/var/spool/cron/crontabs/${o.u || c.user}`, m = c.m; if (o.l) { if (!m.fs[f]) die(`no crontab for ${c.user}`); c.out(m.fs[f].t); return 0; } m.vfs.mkdir('/var/spool/cron/crontabs', 'root', true); if (o.e) { c.sh.root?.openEditor({ title: `crontab ${c.user}`, text: m.fs[f]?.t || '# хв год день місяць день_тижня команда\n', save(t) { m.vfs.write(f, t, 'root'); return ''; } }); return 0; } m.vfs.write(f, rest[0] && rest[0] !== '-' ? V(c).read(ab(c, rest[0]), c.user) : c.stdin(), 'root'); return 0; };

  window.SYS = { boot, start, stop, ini, conf, log, all, loadavg, next, vgfree, full, setmode };
})();
