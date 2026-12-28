/* Завдання з Git. Репозиторій збирається комітами, перевірка дивиться на історію й на те, чи працює код. */
(function () {
  const { git: G, treeOf } = window.CI, { fork, sh } = window.BOX, R = 'acme/shop', D = '/home/engineer/shop';
  const tr = (f) => Object.fromEntries(Object.entries(f).map(([p, t]) => [p, { t, ...(/^#!/.test(t) ? { x: 1 } : {}) }]));
  /* commits: [гілка, повідомлення, { файл: текст | null }, хто, від якої гілки]. */
  function repo(files, commits, o) {
    const w = window.CI.world({ [R]: { dir: 'shop', files, ...(o?.repo || {}) } }, { about: ['Історія:  git log --oneline --graph --all · show · blame · reflog · bisect', 'Гілки:    git merge · rebase -i · cherry-pick · stash · revert · reset · push --force-with-lease'] }), r = w.gh.repos[R], g = w.hosts.lab.git[D];
    r.commits[r.refs.main].msg = 'Початок магазину'; const id = Object.keys(r.commits)[0], B = { main: id };
    commits.forEach(([b, msg, ch, who, from]) => { if (!B[b]) B[b] = B[from || 'main']; const t = G.clone(treeOf(r, B[b])); Object.entries(ch).forEach(([p, x]) => { if (x === null) delete t[p]; else t[p] = tr({ [p]: x })[p]; }); B[b] = G.commit(r, t, msg, [B[b]], who || 'olena'); });
    return { w, r, g, m: w.hosts.lab, B, on(b) { G.checkout(this.m, D, treeOf(r, B[b]), 'engineer'); g.index = G.clone(treeOf(r, B[b])); g.branch = b; g.branches[b] = B[b]; } };
  }
  const chain = (r, from, stop) => { const o = []; let s = from; while (s && s !== stop && o.length < 99) { o.push(r.commits[s]); s = r.commits[s].p[0]; } return o; }, touch = (r, x) => G.changed(treeOf(r, x.p[0]), x.tree), marks = (t) => /^(<{7}|={7}|>{7})/m.test(t || '');
  /* Запустити команду на копії гілки, як на сервері. */
  const on = (w, sha, files, cmd) => { const x = fork(w), m = x.hosts.lab, r = x.gh.repos[R]; G.checkout(m, D, { ...treeOf(r, sha), ...tr(files || {}) }, 'engineer'); return sh(x, 'lab', cmd, { cwd: D }); };
  const good = (msg) => msg.trim().length >= 10 && !/^(wip|fix|update|зміни|правки|test|тест)\W*$/i.test(msg.trim());

  const PRICE = 'def total(prices, discount=0):\n    """Сума кошика зі знижкою у відсотках."""\n    return round(sum(prices) * (100 - discount) / 100, 2)\n', TEST = 'from price import total\n\n\ndef test_sum():\n    assert total([10, 5]) == 15\n\n\ndef test_discount():\n    assert total([200], 10) == 180\n';

  // ---------- конфлікт ----------
  const CFG = 'currency = "UAH"\nfree_delivery_from = 1000\nmax_items = 50\n', SHOPPY = 'from config import currency\n\n\ndef total(prices):\n    amount = sum(prices)\n    return round(amount, 2)\n\n\ndef label(prices):\n    return f"{total(prices)} {currency}"\n';
  const conflict = () => {
    const x = repo({ 'price.py': SHOPPY, 'config.py': CFG, 'test_price.py': 'from price import total, label\n\n\ndef test_sum():\n    assert total([10, 5]) == 15\n' }, [
      ['feature/discount', 'Додай знижку до суми кошика', { 'price.py': SHOPPY.replace('def total(prices):\n    amount = sum(prices)\n', 'def total(prices, discount=0):\n    amount = sum(prices) * (100 - discount) / 100\n'), 'test_price.py': 'from price import total, label\n\n\ndef test_sum():\n    assert total([10, 5]) == 15\n\n\ndef test_discount():\n    assert total([200], 10) == 180\n' }, 'engineer'],
      ['feature/discount', 'Дозволь більше товарів у кошику', { 'config.py': CFG.replace('50', '100') }, 'engineer'],
      ['main', 'Не рахуй від’ємні ціни', { 'price.py': SHOPPY.replace('sum(prices)\n', 'sum(p for p in prices if p > 0)\n') }],
      ['main', 'Безкоштовна доставка від 1500', { 'config.py': CFG.replace('1000', '1500') }],
    ]); x.r.refs.main = x.B.main; x.g.remotes.main = x.B.main; x.g.branches.main = x.B.main; x.r.refs['feature/discount'] = x.g.remotes['feature/discount'] = x.B['feature/discount']; x.r.protect = { main: { checks: [] } }; x.on('feature/discount'); return x.w;
  };

  // ---------- rebase ----------
  const C1 = 'COUPONS = {"HELLO": 5}\n\n\ndef apply(total, code):\n    return total - COUPONS.get(code, 0)\n', C2 = C1.replace('"HELLO": 5', '"HELLO": 5, "WINTER": 10'), C3 = C2.replace('total - COUPONS.get(code, 0)', 'max(0, total - COUPONS.get(code, 0))'), P1 = 'from coupons import COUPONS\n\n\ndef report(used):\n    return {c: used.count(c) for c in COUPONS}\n', P2 = P1.replace('for c in COUPONS}', 'for c in sorted(COUPONS)}');
  const messy = () => {
    const x = repo({ 'price.py': PRICE, 'test_price.py': TEST, 'README.md': '# Магазин\n' }, [
      ['feature/coupons', 'Додай купони на знижку', { 'coupons.py': C1 }, 'engineer'], ['feature/coupons', 'wip', { 'coupons.py': C2 }, 'engineer'], ['feature/coupons', 'fix', { 'coupons.py': C3 }, 'engineer'], ['feature/coupons', 'Додай звіт про використані купони', { 'report.py': P1 }, 'engineer'], ['feature/coupons', 'тепер точно працює', { 'report.py': P2 }, 'engineer'],
      ['main', 'Опиши запуск у README', { 'README.md': '# Магазин\n\npytest запускає тести.\n' }], ['main', 'Додай список доставок', { 'delivery.py': 'WAYS = ["courier", "post"]\n' }],
    ]); x.r.refs['feature/coupons'] = x.g.remotes['feature/coupons'] = x.B['feature/coupons']; x.r.refs.main = x.B.main; x.on('feature/coupons'); return x.w;
  };

  // ---------- хотфікс ----------
  const hotfix = () => {
    const P0 = 'def total(prices):\n    return sum(prices)\n', x = repo({ 'price.py': P0, 'test_price.py': 'from price import total\n\n\ndef test_sum():\n    assert total([10, 5]) == 15\n', 'notes.txt': 'плани на січень\n' }, [
      ['main', 'Додай оплату карткою', { 'pay.py': 'def pay(amount):\n    return {"paid": amount}\n' }], ['release/1.4', 'Версія 1.4', { VERSION: '1.4\n' }, 'olena', 'main'],
      ['main', 'Нова вітрина, ще не готова', { 'window.py': 'DRAFT = True\n' }], ['mine', 'Перевіряй суму перед оплатою', { 'pay.py': 'def pay(amount):\n    if amount <= 0:\n        raise ValueError("сума має бути додатною")\n    return {"paid": amount}\n' }, 'engineer', 'main'],
      ['main', 'Округлюй суму до копійок', { 'price.py': P0.replace('sum(prices)', 'round(sum(prices), 2)') }], ['main', 'Знижки для вітрини, чернетка', { 'window.py': 'DRAFT = True\nDISCOUNT = 5\n' }],
    ]), { r, g, B, m } = x, id = (t) => Object.values(r.commits).find((c) => c.msg === t).id; r.refs.main = B.main; r.refs['release/1.4'] = g.remotes['release/1.4'] = g.branches['release/1.4'] = B['release/1.4']; g.remotes.main = id('Нова вітрина, ще не готова'); B.main = B.mine; r.protect = undefined; x.on('main'); m.vfs.write(`${D}/notes.txt`, 'плани на січень\nідея: бонуси за\n', 'engineer'); x.w.want = { fix: id('Округлюй суму до копійок'), rel: B['release/1.4'], main: r.refs.main }; return x.w;
  };

  // ---------- загублене ----------
  const lost = () => {
    const x = repo({ 'price.py': PRICE, 'test_price.py': TEST }, [
      ['main', 'Додай оплату карткою', { 'pay.py': 'def pay(amount):\n    return {"paid": amount}\n' }], ['main', 'Прискор підрахунок суми', { 'price.py': PRICE.replace('(100 - discount) / 100', '(100 - discount) // 100') }], ['main', 'Додай сторінку контактів', { 'contacts.txt': 'shop@acme.example\n' }],
      ['mine', 'Додай повернення коштів', { 'refund.py': 'def refund(amount):\n    return -amount\n' }, 'engineer', 'main'], ['mine', 'Обмеж суму повернення', { 'refund.py': 'def refund(amount):\n    return -min(amount, 5000)\n' }, 'engineer'],
      ['feature/report', 'Додай денний звіт', { 'daily.py': 'def daily(orders):\n    return len(orders)\n' }, 'engineer', 'main'], ['feature/report', 'Рахуй середній чек', { 'daily.py': 'def daily(orders):\n    return len(orders), sum(orders) / len(orders)\n' }, 'engineer'],
    ]), { g, r, B } = x; r.refs.main = g.remotes.main = B.main; r.protect = undefined; x.on('main'); g.orig = B.mine;
    const s = (id) => r.commits[id].msg, p = (id) => r.commits[id].p[0]; g.log = [{ s: B.main, t: 'reset: moving to HEAD~2' }, { s: B.mine, t: 'checkout: moving from feature/report to main' }, { s: B['feature/report'], t: `commit: ${s(B['feature/report'])}` }, { s: p(B['feature/report']), t: `commit: ${s(p(B['feature/report']))}` }, { s: B.main, t: 'checkout: moving from main to feature/report' }, { s: B.mine, t: `commit: ${s(B.mine)}` }, { s: p(B.mine), t: `commit: ${s(p(B.mine))}` }, { s: B.main, t: 'pull: Fast-forward' }];
    x.w.want = { mine: B.mine, report: B['feature/report'], bad: r.commits[p(B.main)].id, main: B.main }; return x.w;
  };

  // ---------- bisect ----------
  const SHIP = (fee) => `RATES = {"kyiv": 60, "lviv": 80, "odesa": 90}\n\n\ndef fee(city, weight):\n    base = RATES[city]\n${fee}\n\n\ndef free(total):\n    return total >= 1500\n`, F1 = '    if weight > 10:\n        base += 40\n    return base', F2 = '    if weight >= 10:\n        base += 40\n    return base';
  const hunt = () => {
    const L = []; let ship = SHIP(F1); const small = ['Онови телефон у контактах', 'Додай місто до адреси', 'Виправ друкарську помилку', 'Додай ключові слова', 'Зміни графік роботи', 'Онови умови повернення', 'Додай посилання на блог'];
    for (let i = 1; i <= 26; i++) { if (i === 17) { ship = ship.replace(F1, F2); L.push(['main', 'Вирівняй відступи в доставці', { 'shipping.py': ship }, 'maksym']); } else if (i === 9) { ship = ship.replace('"odesa": 90', '"odesa": 95'); L.push(['main', 'Онови тариф для Одеси', { 'shipping.py': ship }]); } else if (i === 22) { ship = ship.replace('1500', '1200'); L.push(['main', 'Безкоштовна доставка від 1200', { 'shipping.py': ship }]); } else L.push(['main', small[i % 7], { 'site.txt': `версія сторінки ${i}\n` }, i % 3 ? 'olena' : 'taras']); }
    const x = repo({ 'shipping.py': ship.replace(F2, F1).replace('95', '90').replace('1200', '1500'), 'site.txt': 'версія сторінки 0\n', 'check.sh': '#!/bin/bash\n# Код 0, якщо доставка рівно 10 кг у Київ коштує 60\npython3 -c "from shipping import fee; assert fee(\'kyiv\', 10) == 60, fee(\'kyiv\', 10)"\n' }, L);
    x.r.tags = { 'v1.0': Object.keys(x.r.commits)[0] }; x.r.refs.main = x.g.remotes.main = x.B.main; x.on('main'); x.w.want = { bad: Object.values(x.r.commits).find((c) => c.who === 'maksym').id, main: x.B.main }; return x.w;
  };

  window.INFRA_TASKS.push(
    {
      id: 'gt-commit', title: 'Дві зміни, два коміти', minutes: 8,
      text: [
        'У <code>~/shop</code> лежить робота за день: виправлення знижки, нотатки в README і файли, яким у git не місце. Почни з <code>git status</code> і <code>git diff</code>.',
        '1. Виправлення разом із його тестом піде одним комітом, документація іншим. Повідомлення кажуть, що зроблено.',
        '2. <code>.env</code> і журнали <code>*.log</code> не потрапляють у жоден коміт, і git їх більше не пропонує.',
        '3. Після роботи <code>git status</code> чистий, а <code>.env</code> лишився на диску.',
        '4. Запуш у <code>main</code>.',
      ],
      world() {
        const x = repo({ 'price.py': 'def total(prices, discount=0):\n    """Сума кошика зі знижкою у відсотках."""\n    return round(sum(prices) - discount, 2)\n', 'test_price.py': 'from price import total\n\n\ndef test_sum():\n    assert total([10, 5]) == 15\n', 'README.md': '# Магазин\n' }, []), v = x.m.vfs, wr = (p, t) => v.write(`${D}/${p}`, t, 'engineer');
        wr('price.py', PRICE); wr('test_price.py', TEST); wr('README.md', '# Магазин\n\n## Запуск\n\nТести: `pytest`. Ключі лежать у `.env`, у git їх немає.\n'); wr('.env', 'PAY_KEY=k-7731-demo\n'); wr('debug.log', '10:14 total=180\n10:15 total=15\n'); return x.w;
      },
      check(w) {
        const r = w.gh.repos[R], first = Object.keys(r.commits)[0], L = chain(r, r.refs.main, first), f = L.map((x) => touch(r, x)), code = f.findIndex((x) => x.includes('price.py')), doc = f.findIndex((x) => x.includes('README.md')), all = Object.values(r.commits), dirt = (x) => Object.keys(x.tree).some((p) => p === '.env' || /\.log$/.test(p));
        const st = sh(fork(w), 'lab', 'git status --porcelain', { cwd: D }).out, y = fork(w), pushed = L.length > 0; y.hosts.lab.vfs.write(`${D}/new.log`, 'x\n', 'engineer');
        const noise = sh(y, 'lab', 'git status --porcelain', { cwd: D }).out;
        return [
          [pushed && code >= 0 && doc >= 0 && code !== doc && f[code].filter((p) => p !== '.gitignore').sort().join() === 'price.py,test_price.py' && L.every((x) => good(x.msg)), 'Виправлення з тестом і документація лежать у різних комітах із зрозумілими повідомленнями'],
          [pushed && !all.some(dirt) && !/\.log|\.env/.test(noise), '.env і журналів немає в жодному коміті, git їх не бачить'],
          [pushed && !st && !!w.hosts.lab.fs[`${D}/.env`], 'Робоча тека чиста, .env на місці'],
          [pushed && on(w, r.refs.main, {}, 'pytest').st === 0 && f[doc]?.length > 0 && treeOf(r, r.refs.main)['price.py'].t === PRICE, 'У main на GitHub лежить робочий код'],
        ];
      },
      hint: 'Не роби <code>git add .</code> одразу. Спершу створи <code>.gitignore</code> з рядками <code>.env</code> і <code>*.log</code>, потім додавай файли поіменно. Перед комітом <code>git diff --staged</code> покаже, що саме піде.',
      solution: 'git status\ngit diff\nprintf \'.env\\n*.log\\n\' > .gitignore\ngit status --short\ngit add price.py test_price.py\ngit diff --staged --stat\ngit commit -m "Рахуй знижку у відсотках, а не в гривнях"\ngit add README.md .gitignore\ngit commit -m "Опиши запуск тестів, сховай .env і журнали"\ngit log --oneline --stat\ngit push\ngit status',
      why: 'Коміт це одиниця, яку потім читають, переносять і скасовують. Якщо виправлення лежить разом із документацією, його не скасувати окремо. Індекс для того й існує: він дає вибрати, що піде в цей коміт, а що в наступний. Секрет у git лишається назавжди: навіть видалений наступним комітом він є в історії, тож його треба міняти на стороні платіжного сервісу.',
    },
    {
      id: 'gt-conflict', title: 'Конфлікт у двох файлах', minutes: 10,
      text: [
        'Твоя гілка <code>feature/discount</code> відстала від <code>main</code>, і GitHub не дає її злити. Обидві сторони змінили ті самі рядки.',
        '1. Візьми свіжий <code>main</code> у свою гілку: через <code>merge</code> або <code>rebase</code>.',
        '2. Розв’яжи конфлікт у <code>price.py</code> так, щоб працювало <b>і</b> те, і те: знижка з твоєї гілки та пропуск від’ємних цін із <code>main</code>.',
        '3. У <code>config.py</code> мають лишитися обидві зміни: доставка від 1500 і ліміт 100 товарів.',
        '4. Тести проходять, гілка на GitHub оновлена. У <code>main</code> нічого не пуш.',
      ],
      world: conflict,
      check(w) {
        const r = w.gh.repos[R], h = r.refs['feature/discount'], t = treeOf(r, h), sync = G.anc(r, r.refs.main, h), T1 = 'from price import total, label\n\n\ndef test_all():\n    assert total([200, -50], 10) == 180\n    assert total([10, 5]) == 15\n    assert label([10, 5]) in ("15 UAH", "15.0 UAH")\n', clean = !Object.values(t).some((f) => marks(f.t));
        const cf = t['config.py']?.t || '';
        return [
          [sync, 'Гілка на GitHub містить усе з main'],
          [sync && clean && on(w, h, { 'test_price.py': T1 }, 'pytest').st === 0, 'Працюють і знижка, і пропуск від’ємних цін'],
          [sync && clean && /free_delivery_from = 1500/.test(cf) && /max_items = 100/.test(cf), 'У config.py обидві зміни'],
          [sync && clean && on(w, h, {}, 'pytest').st === 0 && !!t['test_price.py']?.t.includes('test_discount') && !w.hosts.lab.git[D].op, 'Твої тести на місці й проходять, злиття завершене'],
        ];
      },
      hint: '<code>git fetch</code>, потім <code>git merge origin/main</code>. Між <code>&lt;&lt;&lt;&lt;&lt;&lt;&lt;</code> і <code>=======</code> твій варіант, далі до <code>&gt;&gt;&gt;&gt;&gt;&gt;&gt;</code> чужий. Залиш один рядок, у якому є обидва наміри, і прибери позначки. Потім <code>git add</code> і <code>git commit</code>.',
      solution: `git fetch\ngit log --oneline --graph --all\ngit diff HEAD...origin/main\ngit merge origin/main\ngit status\nvim price.py\n# вміст price.py:\nfrom config import currency\n\n\ndef total(prices, discount=0):\n    amount = sum(p for p in prices if p > 0) * (100 - discount) / 100\n    return round(amount, 2)\n\n\ndef label(prices):\n    return f"{total(prices)} {currency}"\n# далі\ncat config.py\nvim config.py\n# вміст config.py:\ncurrency = "UAH"\nfree_delivery_from = 1500\nmax_items = 100\n# далі\ngrep -rn '<<<<\\|>>>>' . || pytest\ngit add price.py config.py\ngit commit -m "Злий main: знижка разом із пропуском від'ємних цін"\ngit push\ngit log --oneline --graph --all`,
      why: 'Git зливає зміни в різних місцях файлу сам, а в сусідніх рядках питає людину, бо не знає наміру. Правильна відповідь рідко «моє» чи «чуже» цілком: <code>--ours</code> викинув би чужу перевірку, і тести <code>main</code> цього міг би не помітити. Тому після конфлікту завжди запускай тести. Що частіше підтягуєш <code>main</code>, то менші конфлікти.',
    },
    {
      id: 'gt-rebase', title: 'Прибери історію перед review', minutes: 10,
      text: [
        'У гілці <code>feature/coupons</code> п’ять комітів: два справжні й три «wip», «fix», «тепер точно працює». Рецензент просить привести історію до ладу.',
        '1. Лишається рівно два коміти: купони та звіт. Дрібні правки вклеєні туди, куди належать.',
        '2. Гілка стоїть на вершині свіжого <code>main</code>, без коміту злиття.',
        '3. Код у файлах <code>coupons.py</code> і <code>report.py</code> не змінився.',
        '4. Гілка на GitHub оновлена безпечним способом: <code>--force-with-lease</code>.',
      ],
      world: messy,
      check(w) {
        const r = w.gh.repos[R], h = r.refs['feature/coupons'], L = chain(r, h, r.refs.main), top = G.anc(r, r.refs.main, h) && L.every((x) => x.p.length === 1), t = treeOf(r, h), f = L.map((x) => touch(r, x).join());
        return [
          [top && L.length === 2 && f.join('|') === 'report.py|coupons.py' && L.every((x) => good(x.msg) && !/wip|^fix/im.test(x.msg)), 'Два коміти: купони, потім звіт, без «wip» у повідомленнях'],
          [top && L.length > 0, 'Гілка починається з останнього коміту main, злиттів немає'],
          [top && t['coupons.py']?.t === C3 && t['report.py']?.t === P2, 'Код купонів і звіту такий самий, як був'],
          [top && L.length === 2 && !!t['delivery.py'] && w.hosts.lab.git[D].branches['feature/coupons'] === h, 'GitHub має саме цю версію гілки'],
        ];
      },
      hint: '<code>git fetch</code>, потім <code>git rebase -i origin/main</code>. У редакторі список іде від старого до нового: залиш <code>pick</code> біля двох справжніх комітів, а решті постав <code>fixup</code>. Збереження запускає rebase.',
      get solution() { const r = messy().gh.repos[R], L = chain(r, r.refs['feature/coupons'], Object.keys(r.commits)[0]).reverse(), act = ['pick', 'fixup', 'fixup', 'pick', 'fixup']; return `git fetch\ngit log --oneline --graph --all\ngit rebase -i origin/main\n# вміст списку:\n${L.map((x, i) => `${act[i]} ${x.id.slice(0, 7)} ${x.msg}`).join('\n')}\n# далі\ngit log --oneline --stat origin/main..HEAD\ngit diff origin/feature/coupons -- coupons.py report.py\ngit status\ngit push --force-with-lease\ngit log --oneline --graph --all`; },
      why: 'Rebase створює нові коміти з новими номерами, тому звичайний push відхилено: для сервера це інша історія. <code>--force-with-lease</code> перезапише гілку лише тоді, коли на сервері те, що ти востаннє бачив. Простий <code>--force</code> мовчки зітре коміт колеги. Звідси правило: переписуй тільки свою гілку й ніколи спільну. Якщо щось пішло не так, <code>git reflog</code> пам’ятає, де гілка була до rebase.',
    },
    {
      id: 'gt-hotfix', title: 'Хотфікс у реліз, а в main свої коміти', minutes: 11,
      text: [
        'У продакшені працює <code>release/1.4</code>, а <code>main</code> пішов далі. Виправлення округлення вже є в <code>main</code>, і воно потрібне в релізі негайно. У тебе в робочій теці недописана зміна, а в локальному <code>main</code> є свій незапушений коміт.',
        '1. Перенеси в <code>release/1.4</code> <b>лише</b> коміт «Округлюй суму до копійок», з посиланням на оригінал у повідомленні. Запуш гілку.',
        '2. Познач цей стан тегом <code>v1.4.1</code> і запуш тег.',
        '3. Надішли свій коміт у <code>main</code> без коміту злиття: на сервері вже є нові чужі коміти.',
        '4. Недописана зміна в <code>notes.txt</code> лишилася в робочій теці, не закомічена.',
      ],
      world: hotfix,
      check(w) {
        const r = w.gh.repos[R], g = w.hosts.lab.git[D], W = w.want, h = r.refs['release/1.4'], L = chain(r, h, W.rel), one = L.length === 1 && G.anc(r, W.rel, h) && touch(r, L[0]).join() === 'price.py', M = r.refs.main, up = chain(r, M, W.main), seen = !!w.hosts.lab.fs[`${D}/notes.txt`]?.t.includes('ідея: бонуси');
        return [
          [one && on(w, h, { 'test_price.py': 'from price import total\n\n\ndef test_round():\n    assert total([0.1, 0.2]) == 0.3\n' }, 'pytest').st === 0 && L[0].msg.includes(W.fix), 'У release/1.4 один новий коміт з виправленням і посиланням на оригінал'],
          [one && (r.tags || {})['v1.4.1'] === h && !g.tags?.['v1.4.1'], 'Тег v1.4.1 на GitHub вказує на цей стан'],
          [G.anc(r, W.main, M) && up.length === 1 && up[0].p.length === 1 && touch(r, up[0]).join() === 'pay.py', 'Твій коміт у main поверх чужих, без злиття'],
          [seen && M !== W.main && !Object.values(r.commits).some((c) => (c.tree['notes.txt']?.t || '').includes('бонуси')) && !!treeOf(r, g.branches[g.branch])['notes.txt'], 'Недописана зміна в notes.txt ціла й не закомічена'],
        ];
      },
      hint: 'Спершу <code>git stash</code>. У реліз переносить <code>git cherry-pick -x номер</code>: ключ <code>-x</code> допише, звідки коміт. Свої коміти поверх чужих ставить <code>git pull --rebase</code>. Наприкінці <code>git stash pop</code>.',
      get solution() { const x = hotfix().want.fix.slice(0, 7); return `git status\ngit stash -m "нотатки"\ngit fetch\ngit log --oneline --graph --all\ngit switch release/1.4\ngit log --oneline release/1.4..origin/main\ngit cherry-pick -x ${x}\npytest\ngit push\ngit tag v1.4.1\ngit push origin v1.4.1\ngit switch main\ngit push\ngit pull --rebase\ngit push\ngit stash pop\ngit status\ngit log --oneline --graph --all`; },
      why: 'Злиття <code>main</code> у реліз принесло б у продакшен усе недороблене, а cherry-pick бере одну зміну. Виправлення спершу роблять у <code>main</code>, потім переносять у реліз: так воно не загубиться в наступній версії. Тег фіксує, що саме викочено, і гілка після нього може рухатися. <code>pull --rebase</code> переписує лише твої ще не запушені коміти, тому це безпечно, а історія лишається рівною.',
    },
    {
      id: 'gt-lost', title: 'Коміти, що зникли', minutes: 10,
      text: [
        'Учора хтось за твоїм комп’ютером зробив <code>git reset --hard HEAD~2</code> у <code>main</code> і видалив гілку <code>feature/report</code>. Нічого з цього не було на GitHub. Крім того, в <code>main</code> живе зламаний коміт.',
        '1. Поверни в <code>main</code> два загублені коміти про повернення коштів.',
        '2. Віднови гілку <code>feature/report</code> з обома її комітами.',
        '3. Коміт «Прискор підрахунок суми» рахує знижку неправильно й уже є в усіх. Скасуй його <b>новим комітом</b>, а не переписуванням історії.',
        '4. Тести проходять, <code>main</code> запушено без <code>--force</code>.',
      ],
      world: lost,
      check(w) {
        const r = w.gh.repos[R], g = w.hosts.lab.git[D], W = w.want, h = g.branches.main, L = chain(r, h, W.main), t = treeOf(r, h), back = !!t['refund.py'] && t['refund.py'].t.includes('min(amount, 5000)') && G.anc(r, W.main, h), P = r.refs.main, kept = G.anc(r, W.main, P);
        const undone = kept && P !== W.main && G.anc(r, W.bad, P) && !treeOf(r, P)['price.py'].t.includes('// 100') && !!treeOf(r, P)['contacts.txt'];
        return [
          [back && L.filter((x) => touch(r, x).includes('refund.py')).length === 2, 'Обидва коміти про повернення коштів знову в main'],
          [Object.entries(g.branches).some(([b, s]) => b === 'feature/report' && s === W.report), 'Гілка feature/report відновлена з двома комітами'],
          [undone, 'Зламаний коміт скасовано новим комітом, історія main ціла'],
          [undone && !!treeOf(r, P)['refund.py'] && on(w, P, {}, 'pytest').st === 0, 'main на GitHub має все потрібне, тести проходять'],
        ];
      },
      hint: 'Git майже нічого не стирає одразу. <code>git reflog</code> показує, де був HEAD: шукай рядки <code>commit:</code> перед <code>reset</code>. Гілку повертає <code>git branch назва номер</code>, а <code>main</code> можна пересунути вперед через <code>git merge номер</code>.',
      solution: 'git log --oneline --all\ngit reflog\ngit show --stat HEAD@{1}\ngit merge HEAD@{1}\ngit branch feature/report HEAD@{3}\ngit log --oneline --graph --all\npytest\ngit log --oneline -- price.py\ngit revert HEAD~3\npytest\ngit push\ngit log --oneline --graph --all',
      why: 'Коміт, на який не вказує жодна гілка, живе ще щонайменше 30 днів, і reflog пам’ятає дорогу до нього. А от незакомічені зміни після <code>reset --hard</code> не повернути, тому перед небезпечною дією роби коміт або <code>git stash</code>. У спільній гілці помилку скасовують через <code>revert</code>: колеги просто отримають ще один коміт. <code>reset</code> і force push змусили б усіх лагодити свої копії.',
    },
    {
      id: 'gt-bisect', title: 'Який коміт зламав доставку', minutes: 9,
      text: [
        'Доставка рівно 10 кг у Київ коштувала 60, а тепер 100. У версії <code>v1.0</code> усе було добре, відтоді 26 комітів. Скрипт <code>./check.sh</code> повертає 0, коли ціна правильна.',
        '1. Знайди коміт, який це зламав, і запиши його повний номер у <code>~/culprit.txt</code>. Повідомленням комітів не вір.',
        '2. Скасуй лише його: новий тариф для Одеси й безкоштовна доставка від 1200 мають лишитися.',
        '3. Перевірка проходить, <code>main</code> запушено, bisect завершено.',
      ],
      world: hunt,
      check(w) {
        const r = w.gh.repos[R], g = w.hosts.lab.git[D], W = w.want, h = r.refs.main, t = treeOf(r, h)['shipping.py']?.t || '', said = (w.hosts.lab.fs['/home/engineer/culprit.txt']?.t || '').trim(), ok = h !== W.main && on(w, h, {}, './check.sh').st === 0;
        return [
          [said.length >= 7 && W.bad.startsWith(said), 'У ~/culprit.txt номер саме того коміту'],
          [ok && /"odesa": 95/.test(t) && /1200/.test(t) && G.anc(r, W.main, h), 'Скасовано лише винну зміну, решта на місці'],
          [ok && !g.bis && g.branch === 'main', 'main на GitHub проходить перевірку, bisect завершено'],
        ];
      },
      hint: '<code>git bisect start HEAD v1.0</code>, далі <code>git bisect run ./check.sh</code>. Наприкінці буде рядок <code>is the first bad commit</code>. Перед скасуванням поверни гілку: <code>git bisect reset</code>.',
      get solution() { const bad = hunt().want.bad; return `./check.sh\ngit log --oneline v1.0..HEAD\ngit bisect start HEAD v1.0\ngit bisect run ./check.sh\ngit bisect reset\ngit show ${bad.slice(0, 7)}\necho ${bad} > ~/culprit.txt\ngit revert ${bad.slice(0, 7)}\n./check.sh\ngit push`; },
      why: 'Bisect ділить історію навпіл: 26 комітів це п’ять перевірок, а тисяча лише десять. Потрібні дві речі: команда, яка каже «добре» чи «погано», і коміти, кожен з яких збирається. Саме тому історію тримають робочою на кожному кроці. Повідомлення «вирівняй відступи» приховало зміну логіки: форматування й поведінку не змішують в одному коміті.',
    },
  );
})();
