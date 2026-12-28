/* Друга половина git: злиття з конфліктами, rebase, cherry-pick, stash, reflog, bisect, blame і граф історії.
 * Основу (add, commit, diff, push…) тримає ci.js. Стан незавершеної дії лежить у g.op, конфліктні файли в g.conf. */
(function () {
  const { die, flags, lines, sh, ab } = window.BOX, BIN = window.BIN, { treeOf, clone, commit, anc, changed, work, checkout, udiff, lineDiff, gdir } = window.CI.git;
  const old = BIN.git, DET = '(detached)', same = (x, y) => x?.t === y?.t && !x?.x === !y?.x;

  /* Тристороннє злиття тексту. Повертає { t, bad }. */
  function merge3(base, ours, theirs, A, Z) {
    const B = lines(base), O = lines(ours), T = lines(theirs), map = (y) => { const m = []; let i = 0, j = 0; lineDiff(B, y).forEach(([k]) => { if (k === ' ') m[i++] = j++; else if (k === '-') i++; else j++; }); return m; }, a = map(O), b = map(T), out = [];
    let i = 0, x = 0, y = 0, bad = false; const eq = (p, q) => p.length === q.length && p.every((l, k) => l === q[k]);
    for (;;) {
      let k = i; while (k < B.length && !(a[k] !== undefined && b[k] !== undefined)) k++;
      const end = k >= B.length, xo = O.slice(x, end ? O.length : a[k]), xt = T.slice(y, end ? T.length : b[k]), xb = B.slice(i, k);
      if (eq(xo, xb)) out.push(...xt); else if (eq(xt, xb) || eq(xo, xt)) out.push(...xo); else { bad = true; out.push(`<<<<<<< ${A}`, ...xo, '=======', ...xt, `>>>>>>> ${Z}`); }
      if (end) break; out.push(B[k]); i = k + 1; x = a[k] + 1; y = b[k] + 1;
    }
    return { t: out.length ? `${out.join('\n')}\n` : '', bad };
  }
  function mergeTrees(B, O, T, A, Z) {
    const tree = clone(O), conf = {}, note = [];
    changed(B, T).forEach((p) => {
      if (same(B[p], O[p])) { if (T[p]) tree[p] = T[p]; else delete tree[p]; return; } if (same(O[p], T[p])) return;
      if (!O[p] || !T[p]) { tree[p] = O[p] || T[p]; conf[p] = { o: O[p], t: T[p] }; note.push(`CONFLICT (modify/delete): ${p} deleted in ${O[p] ? Z : A} and modified in ${O[p] ? A : Z}.`); return; }
      const r = merge3(B[p]?.t || '', O[p].t, T[p].t, A, Z); tree[p] = { ...O[p], t: r.t }; note.push(`Auto-merging ${p}`); if (r.bad) { conf[p] = { o: O[p], t: T[p] }; note.push(`CONFLICT (${B[p] ? 'content' : 'add/add'}): Merge conflict in ${p}`); }
    });
    return { tree, conf, note };
  }

  function git(c) {
    const [k, ...raw] = c.a; if (!k || ['--version', 'config', 'init', 'clone', 'help', '--help'].includes(k)) { if (/help/.test(k || '')) die('команди: git status, log, diff, add, commit, switch, merge, rebase, cherry-pick, revert, reset, restore, stash, reflog, bisect, blame, fetch, pull, push'); return old(c); }
    const [dir, g] = gdir(c), m = c.m, r = m.w.gh.repos[g.remote], T = (s) => treeOf(r, s), head = () => g.branches[g.branch], subj = (s) => r.commits[s].msg.split('\n')[0], sh7 = (s) => s.slice(0, 7);
    g.log ||= [{ s: head(), t: `clone: from github.com:${g.remote}` }];
    const say = (t) => c.out(`${t}\n`), warn = (t) => c.err(`${t}\n`);
    /* HEAD@{n} і ORIG_HEAD перетворюються на коміти ще до розбору решти. */
    const a = raw.map((x) => x.replace(/^(?:HEAD|@)?@\{(\d+)\}|^ORIG_HEAD/, (q, n) => (n === undefined ? g.orig || die('fatal: ORIG_HEAD ще немає', 128) : g.log[+n]?.s || die(`fatal: log for 'HEAD' only has ${g.log.length} entries`, 128))));
    const res = (x) => { const s = tryRes(x); return s || die(`fatal: ambiguous argument '${x}': unknown revision or path not in the working tree.`, 128); };
    function tryRes(x) { const q = String(x || 'HEAD').match(/^(.*?)((?:~\d*|\^\d?)*)$/), n = q[1]; let s = n === 'HEAD' || n === '@' ? head() : n === '-' ? g.branches[g.prev] : g.branches[n] || (n.startsWith('origin/') && g.remotes[n.slice(7)]) || (r.tags || {})[n] || (/^[0-9a-f]{4,40}$/.test(n) && Object.keys(r.commits).find((y) => y.startsWith(n))); (q[2].match(/~\d*|\^\d?/g) || []).forEach((y) => { if (y[0] === '^') s = r.commits[s]?.p[+(y.slice(1) || 1) - 1]; else for (let i = 0; i < +(y.slice(1) || 1); i++) s = r.commits[s]?.p[0]; }); return s || null; }
    const rel = (p) => { const x = ab(c, p); return x === dir ? '' : x.startsWith(`${dir}/`) ? x.slice(dir.length + 1) : die(`fatal: ${p}: '${p}' is outside repository`, 128); }, at = (q, p) => !q || p === q || p.startsWith(`${q}/`);
    const W = () => work(m, dir), order = Object.keys(r.commits), idx = Object.fromEntries(order.map((s, i) => [s, i])), all = (from) => { const s = new Set(), q = [...from]; while (q.length) { const x = q.pop(); if (!x || s.has(x)) continue; s.add(x); q.push(...r.commits[x].p); } return s; };
    const dirty = () => { const x = W(), H = T(head()); return Object.keys({ ...g.index, ...H }).filter((p) => !same(g.index[p], H[p]) || !same(g.index[p], x[p])); };
    const swap = (s, tree) => { const t = tree || T(s), unt = Object.fromEntries(Object.entries(W()).filter(([p]) => !g.index[p] && !t[p])); checkout(m, dir, { ...unt, ...t }, c.user); g.index = clone(t); }, move = (s) => { g.branches[g.branch] = s; };
    const clean = (what) => { const d = dirty(); if (d.length) die(`error: cannot ${what}: You have unstaged changes.\nerror: Please commit or stash them. (${d.slice(0, 3).join(', ')})`); }, idle = () => { if (g.op) die(`fatal: спершу заверши ${g.op.kind}: git ${g.op.kind} --continue або --abort`, 128); };
    const base = (x, y) => { const s = all([x]); return [...all([y])].filter((q) => s.has(q)).sort((p, q) => idx[q] - idx[p])[0]; };
    const leave = () => { if (g.branch !== DET) delete g.branches[DET]; }, detach = (s) => { swap(s); if (g.branch !== DET) g.prev = g.branch; g.branches[DET] = s; g.branch = DET; };
    const put = (R) => { swap(null, R.tree); g.conf = R.conf; };
    const help = () => warn(`hint: виправ файли, потім git add <файл> і git ${g.op.kind === 'merge' ? 'commit' : `${g.op.kind} --continue`}. Скасувати все: git ${g.op.kind} --abort`), stuck = () => Object.keys(g.conf || {}).length;
    const abort = () => { swap(g.op.orig); move(g.op.orig); delete g.op; delete g.conf; };
    const { o, rest } = flags(a, ['m', 'n', 'S', 'L', 'onto', 'grep', 'author', 'format', 'pretty', 'skip', 'fixup', 'strategy-option', 'X', ...(['switch', 'checkout', 'branch'].includes(k) ? ['c', 'b', 'C', 'B'] : [])]);

    /* Черга комітів для rebase, cherry-pick і revert. */
    function run() {
      const op = g.op;
      while (op.todo.length) {
        const t = op.todo.shift(), x = r.commits[t.sha], par = x.p[(t.m || 1) - 1];
        if (op.kind === 'rebase' && t.act === 'pick' && x.p.length === 1 && par === head()) { swap(t.sha); move(t.sha); op.last = true; continue; }
        const R = op.kind === 'revert' ? mergeTrees(x.tree, T(head()), T(par), 'HEAD', `parent of ${sh7(t.sha)} (${subj(t.sha)})`) : mergeTrees(T(par), T(head()), x.tree, 'HEAD', `${sh7(t.sha)} (${subj(t.sha)})`);
        put(R); op.cur = t; if (stuck()) { R.note.forEach(say); warn(`error: could not ${op.kind === 'revert' ? 'revert' : 'apply'} ${sh7(t.sha)}... ${subj(t.sha)}`); help(); return 1; }
        seal();
      }
      const s = op; delete g.op; delete g.conf; if (s.kind === 'rebase') warn(`Successfully rebased and updated refs/heads/${g.branch}.`); return 0;
    }
    function seal() { // записати поточний крок черги
      const op = g.op, t = op.cur; if (!t) return; delete op.cur; const x = r.commits[t.sha], glue = ['squash', 'fixup'].includes(t.act) && op.last;
      if (glue) { const h = r.commits[head()]; move(commit(r, g.index, t.act === 'squash' ? `${h.msg}\n\n${x.msg}` : h.msg, h.p, h.who)); return; }
      if (!changed(T(head()), g.index).length) { if (op.kind === 'rebase') warn(`dropping ${sh7(t.sha)} ${subj(t.sha)} -- patch contents already upstream`); return; }
      const msg = op.kind === 'revert' ? `Revert "${subj(t.sha)}"\n\nThis reverts commit ${t.sha}.` : t.msg || x.msg + (op.x ? `\n\n(cherry picked from commit ${t.sha})` : '');
      move(commit(r, g.index, msg, [head()], op.kind === 'revert' ? c.user : x.who)); op.last = true; if (op.kind !== 'rebase') say(`[${g.branch} ${sh7(head())}] ${msg.split('\n')[0]}`);
    }
    function steer() { // --continue, --abort, --skip
      if (o.abort || o.continue || o.skip) { if (g.op?.kind !== k) die(`fatal: No ${k} in progress?`, 128); if (o.abort) { abort(); return 0; } if (o.skip) { swap(head()); delete g.op.cur; delete g.conf; return run(); } if (stuck()) die(`error: ще є нерозв’язані файли: ${Object.keys(g.conf).join(', ')}. Виправ і додай їх через git add.`); if (k === 'merge') return git({ ...c, a: ['commit'] }); seal(); return run(); } idle(); return null;
    }

    switch (k) {
      case 'status': {
        const L = []; let out = ''; const st = old({ ...c, out: (t) => { out += t; } }); if (g.op) L.push(g.op.kind === 'merge' ? (stuck() ? 'You have unmerged paths.\n  (fix conflicts and run "git commit")' : 'All conflicts fixed but you are still merging.\n  (use "git commit" to conclude merge)') : `${g.op.kind} in progress${g.op.onto ? `; onto ${sh7(g.op.onto)}` : ''}. Лишилося комітів: ${g.op.todo.length + (g.op.cur ? 1 : 0)}\n  (git ${g.op.kind} --continue | --skip | --abort)`); if (g.bis) L.push(`You are currently bisecting, started from branch '${g.bis.from}'.`);
        const cf = Object.keys(g.conf || {}); if (cf.length) L.push(`\nUnmerged paths:\n${cf.map((p) => `\tboth modified:   ${p}`).join('\n')}`); if (o.s || o.short || o.porcelain) { c.out(cf.length ? out.split('\n').map((l) => (cf.includes(l.slice(3)) ? `UU ${l.slice(3)}` : l)).join('\n') : out); return st; }
        out = out.replace(`On branch ${DET}`, `HEAD detached at ${sh7(head())}`); const [h, ...t] = out.split('\n'); c.out([h, ...L, ...t.filter((l) => !cf.some((p) => l.endsWith(` ${p}`)))].join('\n').replace(/\nChanges [^\n]*:\n(?!\t)/g, '')); return st;
      }
      case 'add': case 'rm': { if (o.p) die('у симуляторі немає add -p: додавай файли цілком'); const st = old(c); if (g.conf) { const q = rest.map(rel); Object.keys(g.conf).forEach((p) => { if (o.A || o.all || o.u || q.some((y) => at(y, p))) delete g.conf[p]; }); } return st; }
      case 'commit': {
        if (o.a || o.all) g.conf = {}; if (stuck()) die(`error: Committing is not possible because you have unmerged files.\nU\t${Object.keys(g.conf).join('\nU\t')}`, 128);
        if (o.fixup) { const t = res(o.fixup); return old({ ...c, a: ['commit', ...(o.a ? ['-a'] : []), '-m', `fixup! ${subj(t)}`] }); }
        if (g.op?.kind !== 'merge') return old({ ...c, a: ['commit', ...a.filter((x) => x !== '--no-edit')] });
        if (o.a || o.all) { const x = W(); Object.keys(g.index).forEach((p) => { if (x[p]) g.index[p] = x[p]; else delete g.index[p]; }); }
        move(commit(r, g.index, o.m || g.op.msg, [head(), g.op.with], c.user)); delete g.op; delete g.conf; say(`[${g.branch} ${sh7(head())}] ${subj(head())}`); return 0;
      }
      case 'pull': case 'merge': {
        const q = steer(); if (q !== null) return q; let s, name = rest[0];
        if (k === 'pull') { Object.assign(g.remotes, r.refs); const b = rest[1] || g.branch; s = r.refs[b] || die('There is no tracking information for the current branch.'); if (o.rebase || o.r) return git({ ...c, a: ['rebase', `origin/${b}`] }); name = `origin/${b}`; } else s = res(name || die('fatal: No remote for the current branch.', 128));
        if (anc(r, s, head())) { say('Already up to date.'); return 0; } clean(k === 'pull' ? 'pull' : 'merge');
        const ff = anc(r, head(), s); if (ff && !o['no-ff'] && !o.squash) { const f = changed(T(head()), T(s)); say(`Updating ${sh7(head())}..${sh7(s)}\nFast-forward\n${f.map((p) => ` ${p}`).join('\n')}`); swap(s); move(s); return 0; } if (o['ff-only']) die('fatal: Not possible to fast-forward, aborting.', 128);
        const R = mergeTrees(T(base(head(), s)), T(head()), T(s), 'HEAD', name), msg = o.m || `Merge ${name.startsWith('origin/') ? 'remote-tracking branch' : 'branch'} '${name}'${g.branch === 'main' ? '' : ` into ${g.branch}`}`; R.note.forEach(say);
        const orig = head(); put(R); if (o.squash) { say('Squash commit -- not updating HEAD'); return stuck() ? 1 : 0; } g.op = { kind: 'merge', with: s, msg, orig, todo: [] };
        if (stuck()) { say('Automatic merge failed; fix conflicts and then commit the result.'); help(); return 1; } move(commit(r, g.index, msg, [head(), s], c.user)); delete g.op; delete g.conf; say("Merge made by the 'ort' strategy."); return 0;
      }
      case 'rebase': {
        const q = steer(); if (q !== null) return q; clean('rebase'); if (rest[1]) git({ ...c, a: ['switch', rest[1]] });
        const up = rest[0] ? res(rest[0]) : g.remotes[g.branch] || die('fatal: вкажи, на що переносити: git rebase main', 128), onto = o.onto ? res(o.onto) : up, seen = all([up]), L = [...all([head()])].filter((s) => !seen.has(s) && r.commits[s].p.length === 1).sort((x, y) => idx[x] - idx[y]), orig = head();
        const go = (todo) => { g.orig = orig; g.op = { kind: 'rebase', orig, onto, todo }; swap(onto); move(onto); return run(); };
        if (!o.i && !o.interactive && !o.autosquash) { if (anc(r, onto, head()) && !o.onto) { say(`Current branch ${g.branch} is up to date.`); return 0; } return go(L.map((sha) => ({ act: 'pick', sha }))); }
        let T0 = L.map((sha) => ['pick', sha]);
        if (o.autosquash) { const F = T0.filter(([, s]) => /^(fixup|squash)! /.test(subj(s))); T0 = T0.filter((x) => !F.includes(x)); F.forEach(([, s]) => { const [, act, of] = subj(s).match(/^(\w+)! (.*)$/), i = T0.map(([, y]) => subj(y).replace(/^\w+! /, '')).lastIndexOf(of); T0.splice(i < 0 ? T0.length : i + 1, 0, [i < 0 ? 'pick' : act, s]); }); }
        if (!o.i && !o.interactive) return go(T0.map(([act, sha]) => ({ act, sha }))); if (!c.sh.root) die('редактор працює лише в терміналі');
        c.sh.root.openEditor({ title: `git rebase -i: ${g.branch} на ${rest[0]}`, text: `${T0.map(([x, s]) => `${x} ${sh7(s)} ${subj(s)}`).join('\n')}\n\n# Порядок згори вниз: від найстарішого коміту до найновішого.\n# p, pick    взяти коміт\n# r, reword  взяти з новим повідомленням: допиши його в цьому рядку\n# s, squash  приклеїти до попереднього, повідомлення скласти\n# f, fixup   приклеїти до попереднього, своє повідомлення викинути\n# d, drop    викинути коміт. Стертий рядок означає те саме.\n`, save(text) {
          const K = { p: 'pick', r: 'reword', s: 'squash', f: 'fixup', d: 'drop' }, todo = []; for (const l of text.split('\n')) { const y = l.trim(); if (!y || y[0] === '#') continue; const [act, s, ...w] = y.split(/\s+/), A = K[act] || act, sha = L.find((z) => s && s.length > 3 && z.startsWith(s)); if (!Object.values(K).includes(A)) return `невідома дія «${act}»`; if (!sha) return `немає такого коміту в списку: ${s || y}`; if (A !== 'drop') todo.push({ act: A, sha, ...(A === 'reword' ? { msg: w.join(' ') } : {}) }); }
          if (['squash', 'fixup'].includes(todo[0]?.act)) return 'перший коміт нема до чого приклеїти'; if (!todo.length) return 'список порожній: rebase скасовано б';
          let out = ''; const e = c.err, u = c.out; c.err = c.out = (t) => { out += t; }; go(todo); c.err = e; c.out = u; g.log.unshift({ s: head(), t: `rebase (finish): refs/heads/${g.branch}` }); this.done = out.trim(); return '';
        } }); return 0;
      }
      case 'cherry-pick': { const q = steer(); if (q !== null) return q; clean('cherry-pick'); const l = rest.flatMap((x) => { if (!x.includes('..')) return [res(x)]; const [f, t] = x.split('..').map(res), s = all([f]); return [...all([t])].filter((y) => !s.has(y)).sort((y, z) => idx[y] - idx[z]); }); if (!l.length) die('usage: git cherry-pick <commit>...', 129); g.op = { kind: k, orig: head(), x: o.x, todo: l.map((sha) => ({ act: 'pick', sha })) }; return run(); }
      case 'revert': { const { o: p, rest: l } = flags(a, ['m']); if (!p.abort && !p.continue && !p.skip) { idle(); clean('revert'); if (!l.length) die('usage: git revert <commit>...', 129); const L = l.map(res); L.forEach((s) => { if (r.commits[s].p.length > 1 && !p.m) die(`error: commit ${sh7(s)} is a merge but no -m option was given.`); }); g.op = { kind: k, orig: head(), todo: L.map((sha) => ({ sha, m: +p.m || 1 })) }; return run(); } return steer(); }
      case 'reset': {
        if (rest[0] && !tryRes(rest[0])) return (rest.forEach((p) => Object.keys({ ...g.index, ...T(head()) }).filter((f) => at(rel(p), f)).forEach((f) => { if (T(head())[f]) g.index[f] = T(head())[f]; else delete g.index[f]; })), 0);
        const s = res(rest[0]); if (rest[1]) return git({ ...c, a: ['restore', '--staged', ...rest.slice(1)] }); g.orig = head(); if (o.hard) { swap(s); say(`HEAD is now at ${sh7(s)} ${subj(s)}`); } else if (!o.soft) g.index = clone(T(s)); if (o.hard) { delete g.op; delete g.conf; } move(s); return 0;
      }
      case 'checkout': case 'switch': {
        if (rest[0] && (o.ours || o.theirs)) { rest.filter((x) => x !== '--').map(rel).forEach((p) => { const f = g.conf?.[p] || die(`error: path '${p}' does not have conflicts`), v = o.ours ? f.o : f.t; if (v) checkout(m, dir, { ...W(), [p]: v }, c.user); else delete m.fs[`${dir}/${p}`]; }); return 0; }
        const nb = o.b || o.c || o.C || o.B; if (nb) { idle(); if (g.branches[nb] && !o.C && !o.B) die(`fatal: a branch named '${nb}' already exists`, 128); const s = res(rest[0]); if (s !== head()) { clean('switch branch'); swap(s); } g.prev = g.branch; g.branches[nb] = s; g.branch = nb; leave(); warn(`Switched to a new branch '${nb}'`); return 0; }
        const b = a.includes('--') ? null : rest[0] === '-' ? g.prev : rest[0]; if (!b) return old(c); if (k === 'checkout' && rest[1]) { const s = res(b); rest.slice(1).map(rel).forEach((q) => Object.keys(T(s)).filter((p) => at(q, p)).forEach((p) => { checkout(m, dir, { ...W(), [p]: T(s)[p] }, c.user); g.index[p] = T(s)[p]; })); return 0; }
        if (!g.branches[b] && !g.remotes[b]) { const s = tryRes(b); if (!s) return k === 'switch' ? die(`fatal: invalid reference: ${b}`, 128) : old(c); if (k === 'switch' && !o.d && !o.detach) die(`fatal: a branch is expected, got commit '${b}'\nhint: git switch --detach ${b}`, 128); idle(); clean('switch branch'); detach(s); warn(`Note: switching to '${b}'. HEAD більше не на гілці: нові коміти тут легко загубити.\nHEAD is now at ${sh7(s)} ${subj(s)}`); return 0; }
        idle(); const p = g.branch, st = old({ ...c, a: [k, b] }); if (g.branch !== p) g.prev = p; leave(); return st;
      }
      case 'branch': {
        const L = Object.keys(g.branches).filter((b) => b !== DET).sort();
        if (o['show-current']) { if (g.branch !== DET) say(g.branch); return 0; }
        if (o.d || o.D || o.delete) { rest.forEach((b) => { if (b === g.branch) die(`error: cannot delete branch '${b}' used by worktree at '${dir}'`); const s = g.branches[b] || die(`error: branch '${b}' not found`); if (!o.D && !o.f && !anc(r, s, head()) && !(g.remotes[b] && anc(r, s, g.remotes[b]))) die(`error: the branch '${b}' is not fully merged.\nhint: If you are sure you want to delete it, run 'git branch -D ${b}'`); delete g.branches[b]; say(`Deleted branch ${b} (was ${sh7(s)}).`); }); return 0; }
        if (o.m || o.M) { const f = flags(raw).rest, [x, y] = f.length > 1 ? f : [g.branch, f[0]]; if (!y || !g.branches[x]) die('usage: git branch -m [<old>] <new>', 129); g.branches[y] = g.branches[x]; delete g.branches[x]; if (g.branch === x) g.branch = y; return 0; }
        if (rest[0] && !o.merged && !o['no-merged'] && !o.v && !o.a && !o.r) { if (g.branches[rest[0]] && !o.f) die(`fatal: a branch named '${rest[0]}' already exists`, 128); g.branches[rest[0]] = res(rest[1]); return 0; }
        const to = o.merged || o['no-merged'] ? res(rest[0]) : null, keep = (s) => !to || anc(r, s, to) === !!o.merged, tail = (b, s) => (o.v ? ` ${sh7(s)} ${subj(s)}` : ''); if (g.branch === DET) say(`* (HEAD detached at ${sh7(head())})`);
        if (!o.r) L.filter((b) => keep(g.branches[b])).forEach((b) => say(`${b === g.branch ? '*' : ' '} ${b}${tail(b, g.branches[b])}`)); if (o.a || o.r) Object.entries(g.remotes).filter(([, s]) => keep(s)).forEach(([b, s]) => say(`  ${o.a ? 'remotes/' : ''}origin/${b}${tail(b, s)}`)); return 0;
      }
      case 'log': {
        const i = a.indexOf('--'), revs = [], neg = [], paths = i < 0 ? [] : a.slice(i + 1).map(rel); (i < 0 ? rest : flags(a.slice(0, i), ['n', 'S', 'grep', 'author', 'format', 'pretty']).rest).filter((x) => !/^-\d+$/.test(x)).forEach((x) => { if (/\.\./.test(x)) { const [f, t] = x.split(/\.{2,3}/); neg.push(res(f || 'HEAD')); revs.push(res(t || 'HEAD')); } else if (x[0] === '^') neg.push(res(x.slice(1))); else if (tryRes(x)) revs.push(tryRes(x)); else if (m.fs[ab(c, x)] || order.some((s) => T(s)[rel(x)])) paths.push(rel(x)); else res(x); });
        if (o.all) revs.push(...Object.values(g.branches), ...Object.values(g.remotes)); if (!revs.length) revs.push(head()); const cut = all(neg), n = +(o.n || a.map((x) => x.match(/^-(\d+)$/)?.[1]).find(Boolean) || 400), fm = String(o.format || o.pretty || '').replace(/^format:|^tformat:/, ''), one = o.oneline || fm === 'oneline', diffs = (x) => changed(T(x.p[0]), x.tree), cnt = (t) => (t || '').split(o.S).length;
        const nm = (s) => { const l = [...(g.branch === DET && head() === s ? ['HEAD'] : []), ...Object.entries(g.branches).filter(([b, v]) => v === s && b !== DET).map(([b]) => (b === g.branch ? `HEAD -> ${b}` : b)), ...Object.entries(r.tags || {}).filter(([, v]) => v === s).map(([b]) => `tag: ${b}`), ...Object.entries(g.remotes).filter(([, v]) => v === s).map(([b]) => `origin/${b}`)]; return l.length ? ` (${l.join(', ')})` : ''; };
        const L = [...all(revs)].filter((s) => !cut.has(s)).map((s) => r.commits[s]).filter((x) => (!paths.length || (x.p.length < 2 && diffs(x).some((f) => paths.some((q) => at(q, f))))) && (!o.S || diffs(x).some((f) => cnt(T(x.p[0])[f]?.t) !== cnt(x.tree[f]?.t))) && (!o.grep || new RegExp(o.grep, 'i').test(x.msg)) && (!o.author || x.who.includes(o.author)) && !(o['no-merges'] && x.p.length > 1) && !(o.merges && x.p.length < 2)).sort((x, y) => idx[y.id] - idx[x.id]).slice(0, n), cols = [];
        L.forEach((x) => {
          let pre = '', cont = ''; const after = []; if (o.graph) { let j = cols.indexOf(x.id); if (j < 0) { j = cols.length; cols.push(x.id); } const bar = (z) => cols.map((_, q) => (q === j ? z : '|')).join(' '); pre = `${bar('*')} `; const up = cols.map(() => '|'); cols[j] = x.p[0]; if (x.p[1]) { after.push(`${up.slice(0, j + 1).join(' ')}\\${up.slice(j + 1).map(() => ' \\').join('')}`); if (cols.includes(x.p[1])) after.pop(); else cols.splice(j + 1, 0, x.p[1]); } for (;;) { const q = cols.findIndex((y, z) => cols.indexOf(y) < z); if (q < 0) break; after.push(`${cols.slice(0, q).map(() => '|').join(' ')}/${cols.slice(q + 1).map(() => ' /').join('')}`); cols.splice(q, 1); } if (!x.p.length) cols.splice(j, 1); cont = `${cols.map(() => '|').join(' ')} `; }
          const T1 = one ? `${sh7(x.id)}${nm(x.id)} ${subj(x.id)}` : fm ? fm.replace(/%(an|H|h|s|n|d)/g, (_, z) => ({ an: x.who, H: x.id, h: sh7(x.id), s: subj(x.id), n: '\n', d: nm(x.id) }[z])) : `commit ${x.id}${nm(x.id)}\n${x.p.length > 1 ? `Merge: ${x.p.map(sh7).join(' ')}\n` : ''}Author: ${x.who} <${x.who}@acme.example>\n\n    ${x.msg.replace(/\n/g, '\n    ')}\n`;
          say(T1.split('\n').map((l, q) => (q ? cont : pre) + l).join('\n')); after.forEach(say); if ((o.p || o.stat || o['name-only']) && x.p.length < 2) { const p0 = T(x.p[0]); diffs(x).filter((f) => !paths.length || paths.some((q) => at(q, f))).forEach((f) => (o.p ? c.out(`diff --git a/${f} b/${f}\n${udiff(p0[f]?.t || '', x.tree[f]?.t || '', f)}`) : say(` ${f}`))); say(''); }
        }); return 0;
      }
      case 'show': { const q = (rest[0] || '').match(/^(.*?):(.+)$/); if (q) { c.out((T(res(q[1]))[q[2]] || die(`fatal: path '${q[2]}' does not exist in '${q[1]}'`, 128)).t); return 0; } if (o.stat || o['name-only']) return git({ ...c, a: ['log', '-1', '--stat', ...rest] }); return old({ ...c, a: ['show', res(rest[0])] }); }
      case 'diff': {
        const x = W(), known = Object.fromEntries(Object.entries(x).filter(([p]) => g.index[p])), i = a.indexOf('--'), revs = [], paths = i < 0 ? [] : a.slice(i + 1).map(rel); let A = { ...g.index, ...Object.fromEntries(Object.entries(g.conf || {}).filter(([, v]) => v.o).map(([p, v]) => [p, v.o])) }, Z = known;
        (i < 0 ? rest : flags(a.slice(0, i)).rest).forEach((y) => { const q = y.match(/^(.*?)(\.{2,3})(.*)$/); if (q) { const f = res(q[1]), t = res(q[3]); revs.push(q[2] === '...' ? base(f, t) : f, t); } else if (!m.fs[ab(c, y)] && tryRes(y)) revs.push(tryRes(y)); else if (m.fs[ab(c, y)] || g.index[rel(y)]) paths.push(rel(y)); else res(y); });
        if (o.staged || o.cached) { A = T(revs[0] || head()); Z = g.index; } else if (revs.length > 1) [A, Z] = revs.map(T); else if (revs.length) A = T(revs[0]);
        changed(A, Z).filter((p) => !paths.length || paths.some((q) => at(q, p))).forEach((p) => c.out(o.stat || o['name-only'] ? `${p}\n` : `diff --git a/${p} b/${p}\n${udiff(A[p]?.t || '', Z[p]?.t || '', p)}`)); return 0;
      }
      case 'stash': {
        const S = (g.stash ||= []), op = rest[0] || 'push', n = +((rest[1] || '0').match(/\d+/) || [0])[0];
        if (op === 'list') { S.forEach((s, i) => say(`stash@{${i}}: On ${s.b}: ${s.msg}`)); return 0; } if (op === 'push' || op === 'save') { idle(); const x = W(), d = dirty(), un = o.u || o['include-untracked'] ? Object.keys(x).filter((p) => !g.index[p]) : []; if (!d.length && !un.length) { say('No local changes to save'); return 0; } S.unshift({ b: g.branch, base: head(), msg: o.m || `WIP on ${sh7(head())} ${subj(head())}`, tree: Object.fromEntries(Object.entries(x).filter(([p]) => g.index[p] || un.includes(p))) }); un.forEach((p) => { delete m.fs[`${dir}/${p}`]; }); swap(head()); say(`Saved working directory and index state On ${g.branch}: ${S[0].msg}`); return 0; }
        const s = S[n] || die(S.length || op !== 'clear' ? 'No stash entries found.' : ''); if (op === 'show') { changed(T(s.base), s.tree).forEach((p) => (o.p ? c.out(udiff(T(s.base)[p]?.t || '', s.tree[p]?.t || '', p)) : say(` ${p}`))); return 0; } if (op === 'drop') { S.splice(n, 1); say(`Dropped stash@{${n}}`); return 0; } if (op === 'clear') { g.stash = []; return 0; }
        if (op === 'pop' || op === 'apply') { clean('pop stash'); const H = head(), R = mergeTrees(T(s.base), T(H), s.tree, 'Updated upstream', 'Stashed changes'); swap(null, R.tree); g.index = clone(T(H)); R.note.forEach(say); if (Object.keys(R.conf).length) { g.conf = R.conf; say('The stash entry is kept in case you need it again.'); return 1; } if (op === 'pop') { S.splice(n, 1); say('Dropped refs/stash@{0}'); } return git({ ...c, a: ['status'] }); } return die(`fatal: subcommand wasn't specified: ${op}`);
      }
      case 'reflog': g.log.forEach((e, i) => say(`${sh7(e.s)} HEAD@{${i}}: ${e.t}`)); return 0;
      case 'blame': { const p = rel(rest[rest.length - 1] || die('usage: git blame <file>', 129)), chain = []; let s = rest.length > 1 ? res(rest[0]) : head(); if (!T(s)[p]) die(`fatal: no such path '${p}' in HEAD`, 128); while (s && T(s)[p]) { chain.unshift(s); const q = r.commits[s].p; s = q.find((y) => same(T(y)[p], T(s)[p])) || q[q.length - 1]; } let own = []; chain.reduce((prev, y) => { const now = lines(T(y)[p].t), d = lineDiff(prev, now), nx = []; let i = 0; d.forEach(([z]) => { if (z === ' ') nx.push(own[i++]); else if (z === '-') i++; else nx.push(y); }); own = nx; return now; }, []); const last = lines(T(chain[chain.length - 1])[p].t), w = String(o.L || '').match(/^(\d+),(\d+)$/); last.forEach((l, i) => { if (!w || (i + 1 >= +w[1] && i + 1 <= +w[2])) say(`${own[i].slice(0, 8)} (${r.commits[own[i]].who.padEnd(8)} ${String(i + 1).padStart(3)}) ${l}`); }); return 0; }
      case 'clean': { const l = Object.keys(W()).filter((p) => !g.index[p]); if (!o.f && !o.n) die('fatal: clean.requireForce is true and -f not given: refusing to clean', 128); l.forEach((p) => { say(`${o.n ? 'Would remove' : 'Removing'} ${p}`); if (!o.n) delete m.fs[`${dir}/${p}`]; }); return 0; }
      case 'merge-base': say(base(res(rest[0]), res(rest[1]))); return 0;
      case 'bisect': {
        const [op, ...l] = a, bis = g.bis; const step = (mute) => { const say = (t) => { if (!mute || !/^Bisecting/.test(t)) c.out(`${t}\n`); };
          const b = g.bis; if (!b.bad || !b.good.length) { say(`status: чекаю на ${b.bad ? 'добрий' : b.good.length ? 'поганий' : 'добрий і поганий'} коміт`); return 0; } const gd = all(b.good); if (gd.has(b.bad)) die('Поганий коміт старший за добрий: перевір, чи не переплутано позначки.'); const L = [...all([b.bad])].filter((s) => !gd.has(s)).sort((x, y) => idx[x] - idx[y]), C = L.slice(0, -1).filter((s) => !b.skip.includes(s));
          if (!C.length) { b.found = b.bad; const x = r.commits[b.bad]; say(`${b.bad} is the first bad commit\ncommit ${b.bad}\nAuthor: ${x.who}\n\n    ${x.msg.replace(/\n/g, '\n    ')}\n\n${changed(T(x.p[0]), x.tree).map((p) => ` ${p}`).join('\n')}`); return 0; } const mid = C[Math.floor((C.length - 1) / 2)]; detach(mid); say(`Bisecting: ${Math.floor(C.length / 2)} revisions left to test after this (roughly ${Math.max(0, Math.round(Math.log2(L.length)) - 1)} steps)\n[${mid}] ${subj(mid)}`); return 1;
        };
        if (op === 'start') { idle(); clean('start bisect'); g.bis = { from: bis?.from || g.branch, good: [], skip: [], bad: l[0] ? res(l[0]) : null, n: 0 }; g.bis.good.push(...l.slice(1).map(res)); step(); return 0; } if (!bis) die('You need to start by "git bisect start"');
        if (op === 'reset') { const b = bis.from; swap(g.branches[b]); g.branch = b; leave(); delete g.bis; warn(`Switched to branch '${b}'`); return 0; } if (['good', 'bad', 'skip', 'new', 'old'].includes(op)) { const s = l[0] ? res(l[0]) : head(); if (op === 'good' || op === 'old') bis.good.push(s); else if (op === 'skip') bis.skip.push(s); else bis.bad = s; step(); return 0; }
        if (op === 'log') { bis.good.forEach((s) => say(`# good: [${s}] ${subj(s)}`)); if (bis.bad) say(`# bad: [${bis.bad}] ${subj(bis.bad)}`); return 0; }
        if (op === 'run') { if (!l.length) die('bisect run failed: no command provided.'); if (!bis.bad || !bis.good.length) die('bisect run cannot continue: спершу познач good і bad'); for (let i = 0; i < 40; i++) { if (!step(!i)) return 0; say(`running '${l.join("' '")}'`); const x = sh(m.w, m.name, l.map((y) => `'${y.replace(/'/g, "'\\''")}'`).join(' '), { user: c.user, cwd: c.cwd }); c.out(x.out + x.err); if (x.st > 127) die(`bisect run failed: exit code ${x.st} from команди < 0 або >= 128`); if (x.st === 0) bis.good.push(head()); else if (x.st === 125) bis.skip.push(head()); else bis.bad = head(); } return 1; } return die('usage: git bisect [start|good|bad|skip|run|log|reset]', 129);
      }
      case 'fetch': if (o.prune || o.p) Object.keys(g.remotes).forEach((b) => { if (!r.refs[b]) delete g.remotes[b]; }); return old(c);
      case 'push': { const b = rest[1]?.split(':').pop() || g.branch; if (o['force-with-lease'] && r.refs[b] !== g.remotes[b]) die(`To github.com:${g.remote}.git\n ! [rejected]        ${b} -> ${b} (stale info)\nerror: failed to push some refs. На сервері є коміти, яких ти ще не бачив: git fetch`); return old(c); }
      default: return old(c);
    }
  }
  const WHAT = { commit: (g, r, s) => `commit: ${r.commits[s].msg.split('\n')[0]}`, reset: () => 'reset: moving to ', rebase: (g) => `rebase (finish): refs/heads/${g.branch}` };
  BIN.git = (c) => {
    let g, d, b0, s0; try { [d, g] = gdir(c); b0 = g.branch; s0 = g.branches[b0]; } catch (e) { g = null; }
    try { return git(c); } catch (e) { if (!(e instanceof window.BASH.ShErr)) throw e; c.err(`${e.message.replace(/\n$/, '')}\n`); return e.code || 1; } finally {
      if (g && c.m.git[d] === g) { const s = g.branches[g.branch], k = c.a[0], r = c.m.w.gh.repos[g.remote]; if (s && (g.branch !== b0 || s !== s0)) { (g.log ||= [{ s: s0, t: `clone: from github.com:${g.remote}` }]).unshift({ s, t: g.branch !== b0 ? `checkout: moving from ${b0} to ${g.branch}` : k === 'reset' ? `reset: moving to ${c.a.filter((x) => x[0] !== '-')[1] || 'HEAD'}` : WHAT[k] ? WHAT[k](g, r, s) : `${k}: ${r.commits[s].msg.split('\n')[0]}` }); } }
    }
  };
  window.CI.git.merge3 = merge3; window.CI.git.mergeTrees = mergeTrees;
})();
