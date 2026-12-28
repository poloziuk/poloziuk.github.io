/* Завдання з Docker. Контейнери в них запускаються по-справжньому, перевірка працює на копії машини. */
(function () {
  const { fork, sh } = window.BOX, X = window.DOCKER, H = '/home/engineer', D = `${H}/shop`;
  const HEAD = 'import os\nimport signal\nimport sys\nfrom http.server import BaseHTTPRequestHandler, HTTPServer\n', STOP = '\n\ndef stop(signum, frame):\n    print("зупиняюсь", flush=True)\n    sys.exit(0)\n\n\nsignal.signal(signal.SIGTERM, stop)\n';
  const reply = (body) => `\n\nclass Handler(BaseHTTPRequestHandler):\n    def do_GET(self):\n${body}        self.send_response(200)\n        self.end_headers()\n        self.wfile.write(text.encode())\n`;
  const DF = (o) => `FROM ${o?.from || 'python:3.12-slim'}\nWORKDIR /app\n${o?.pip ? `RUN pip install --no-cache-dir ${o.pip}\n` : ''}COPY . .\nEXPOSE 8000\nCMD ["python", "app.py"]\n`;
  const dk = (w) => w.hosts.lab.dk, ct = (w, n) => dk(w).cts.find((c) => c.name === n), get = (w, u) => { const r = sh(w, 'lab', `curl -s -m 5 ${u}`); return r.st ? null : r.out; }, run = (w, c) => sh(w, 'lab', c, { cwd: D });
  /* Готовий образ у світі: збірка з тимчасової теки, кеш після неї чистий. */
  function image(w, tag, files) { const m = w.hosts.lab, d = '/srv/.b'; m.vfs.mkdir(d, 'root', true); Object.entries(files).forEach(([p, t]) => { m.fs[`${d}/${p}`] = { t, m: 0o644, o: 'root', g: 'root', mt: m.now }; }); X.build(w, { dir: d, tags: [tag], args: {}, secrets: {} }); m.vfs.under(d).forEach((p) => delete m.fs[p]); dk(w).cache = {}; }
  const setup = (w, l) => { l.forEach((c) => { const r = run(w, c); if (r.st) throw new Error(`${c}: ${r.err}`); }); return w; }, put = (o) => Object.fromEntries(Object.entries(o).map(([p, t]) => [`${D}/${p}`, t]));
  /* Запустити образ окремим контейнером на копії. */
  function trial(w, tag, args, cmd) { const y = fork(w), r = run(y, `docker run -d --name trial-x -p 18080:8000 ${args || ''} ${tag} ${cmd || ''}`); return { y, ok: !r.st && ct(y, 'trial-x')?.state === 'running', c: ct(y, 'trial-x') }; }
  const layers = (i) => (i ? i.layers.flatMap((l) => Object.entries(l.add || {})) : []), owner = (y, c) => y.hosts[c.key]?.procs[0]?.user;

  // ---------- 1. запуск ----------
  const A1 = `${HEAD}\nTITLE = os.environ["SHOP_TITLE"]\n${reply('        text = f"{TITLE}, версія 2.0\\n"\n')}${STOP}print("слухаю порт 8000", flush=True)\nHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()\n`, A0 = `${HEAD}${reply('        text = "Стара версія 1.0\\n"\n')}\n\nHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()\n`;

  // ---------- 2. Dockerfile ----------
  const A2 = `import os\nimport signal\nimport sys\nfrom http.server import BaseHTTPRequestHandler, HTTPServer\n\nimport yaml\n\nwith open("menu.yaml", encoding="utf-8") as f:\n    MENU = yaml.safe_load(f)\n${reply('        text = "".join(f"{k}: {v} грн\\n" for k, v in MENU.items())\n')}${STOP}print("слухаю порт 8000", flush=True)\nHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()\n`;

  // ---------- 3. кеш ----------
  const A3 = `${HEAD}\nimport psycopg\n\nVERSION = "1"\n${reply('        text = f"shop {VERSION}\\n"\n')}${STOP}print("слухаю порт 8000", flush=True)\nHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()\n`, BADC = 'FROM python:3.12-slim\nWORKDIR /app\nCOPY . .\nRUN apt-get update\nRUN apt-get install -y gcc libpq-dev\nRUN pip install -r requirements.txt\nCMD ["python", "app.py"]\n';

  // ---------- 5. секрет ----------
  const TOK = 'tok-4471-demo', PYPI = { host: 'pypi.acme.example', token: TOK, src: 'def price(kg):\n    return round(kg * 120, 2)\n' }, A5 = `${HEAD}\nfrom acme_pricing import price\n${reply('        text = f"чай, 2 кг: {price(2)} грн\\n"\n')}${STOP}print("слухаю порт 8000", flush=True)\nHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()\n`;
  const D5 = 'FROM python:3.12-slim\nARG PIP_TOKEN\nWORKDIR /app\nCOPY . .\nRUN pip install --no-cache-dir --extra-index-url "https://ci:${PIP_TOKEN}@pypi.acme.example/simple" -r requirements.txt\nRUN rm -f pip_token.txt\nUSER 10001\nCMD ["python", "app.py"]\n'; // eslint-disable-line no-template-curly-in-string

  // ---------- 6, 7. база ----------
  const A6 = `import json\nimport os\nimport signal\nimport sys\nfrom http.server import BaseHTTPRequestHandler, HTTPServer\n\nimport psycopg\n\nURL = os.environ["DATABASE_URL"]\n${reply('        with psycopg.connect(URL) as conn:\n            rows = conn.execute("SELECT item FROM orders ORDER BY id").fetchall()\n        text = json.dumps({"orders": len(rows), "items": [r[0] for r in rows]}, ensure_ascii=False) + "\\n"\n')}${STOP}with psycopg.connect(URL) as conn:\n    conn.execute("CREATE TABLE IF NOT EXISTS orders (id serial, item text)")\nprint("слухаю порт 8000", flush=True)\nHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()\n`;
  const CMP0 = 'services:\n  web:\n    build: .\n    ports:\n      - "8080:8000"\n    environment:\n      DATABASE_URL: postgresql://shop:tea-and-coffee@db:5432/shop\n    depends_on:\n      - db\n\n  db:\n    image: postgres:17.6\n    ports:\n      - "5432:5432"\n    environment:\n      POSTGRES_USER: shop\n      POSTGRES_PASSWORD: tea-and-coffee\n      POSTGRES_DB: shop\n';

  // ---------- 8. діагностика ----------
  const A8 = `${HEAD}\nHOST = os.environ.get("HOST", "127.0.0.1")\n${reply('        text = "вітрина працює\\n"\n')}${STOP}print(f"слухаю {HOST}:8000", flush=True)\nHTTPServer((HOST, 8000), Handler).serve_forever()\n`, R8 = `${HEAD}\nprint("читаю замовлення за рік у пам'ять", flush=True)\norders = bytearray(180 * 1024 * 1024)\nprint("звіт готовий", flush=True)\n${reply('        text = "звіт за рік\\n"\n')}${STOP}HTTPServer(("0.0.0.0", 8000), Handler).serve_forever()\n`, L8 = `${HEAD}${reply('        text = "події\\n"\n')}${STOP}print("DEBUG подія прийнята", flush=True)\nHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()\n`;

  window.INFRA_TASKS.push(
    {
      id: 'dk-run', title: 'Контейнер упав, старий тримає порт', minutes: 8,
      text: [
        'На сервері викочували <code>shop:2.0</code>. Контейнер <code>shop</code> одразу впав, а на порту 8080 досі відповідає стара версія з контейнера <code>shop-old</code>. Почни з <code>docker ps -a</code> і <code>docker logs shop</code>.',
        '1. <code>curl localhost:8080</code> відповідає новою версією з назвою магазину <code>Чай і кава</code>. Усередині застосунок слухає порт 8000.',
        '2. Лишився рівно один контейнер, і звуть його <code>shop</code>.',
        '3. Після перезавантаження сервера магазин піднімається сам.',
        '4. Контейнер не може забрати більше ніж 256 МБ пам’яті.',
      ],
      world() { const w = X.world({}, { cwd: H }); image(w, 'shop:1.0', { 'app.py': A0, Dockerfile: DF() }); image(w, 'shop:2.0', { 'app.py': A1, Dockerfile: DF() }); ['docker run -d --name shop-old -p 8080:8000 --restart always shop:1.0', 'docker run -d --name shop -p 8081:80 shop:2.0'].forEach((c) => sh(w, 'lab', c)); X.adv(w, 3 * 3600e3); return w; },
      check(w) {
        const c = ct(w, 'shop'), ok = (y) => /Чай і кава, версія 2\.0/.test(get(y, 'localhost:8080') || ''), up = ok(fork(w)), y = fork(w); X.reboot(y);
        return [[up, 'На порту 8080 відповідає версія 2.0 з назвою «Чай і кава»'], [up && dk(w).cts.length === 1 && c?.state === 'running', 'На сервері один контейнер, його ім’я shop'], [up && ok(y), 'Після перезавантаження сервера магазин працює'], [up && c?.spec.mem === 256 * 1048576, 'Пам’ять обмежена 256 МБ']];
      },
      hint: 'У журналі <code>KeyError: \'SHOP_TITLE\'</code>: змінну передають ключем <code>-e</code>. Змінити порт чи змінні готового контейнера не можна, його видаляють і створюють наново. Порядок у <code>-p</code>: спершу порт сервера, потім порт контейнера.',
      solution: 'docker ps -a\ndocker logs shop\ndocker inspect -f \'{{.State.ExitCode}} {{json .HostConfig.PortBindings}}\' shop\ndocker rm shop\ndocker rm -f shop-old\ndocker run -d --name shop -p 8080:8000 -e SHOP_TITLE="Чай і кава" --restart unless-stopped -m 256m shop:2.0\ndocker ps\ndocker logs shop\ncurl localhost:8080\ndocker stats --no-stream',
      why: 'Контейнер живе рівно стільки, скільки його головний процес. Python упав через відсутню змінну, тож упав і контейнер: код виходу й останні рядки журналу майже завжди кажуть чому. Контейнер незмінний, тому «поправити» означає створити новий із того самого образу. Без політики перезапуску після ребуту сервера він лишиться в стані <code>Exited</code>, а без ліміту пам’яті один контейнер може покласти всіх сусідів.',
    },
    {
      id: 'dk-file', title: 'Dockerfile з нуля', minutes: 12,
      text: [
        'У <code>~/shop</code> є застосунок на Python, але немає <code>Dockerfile</code>. Він слухає порт 8000, залежності лежать у <code>requirements.txt</code>.',
        '1. Збери образ <code>shop:1.0</code>, який запускається без додаткових ключів і віддає меню.',
        '2. Процес у контейнері працює <b>не</b> від root.',
        '3. Файлу <code>.env</code> і теки <code>.git</code> немає в жодному шарі образу.',
        '4. <code>docker stop</code> завершує застосунок одразу, а не через 10 секунд.',
        '5. Образ менший за 200 МБ.',
      ],
      world: () => X.world(put({ 'app.py': A2, 'menu.yaml': 'чай: 45\nкава: 60\n', 'requirements.txt': 'pyyaml==6.0.2\n', '.env': 'PAY_KEY=k-7731-demo\n', '.git/HEAD': 'ref: refs/heads/main\n', '.git/objects/pack/pack-1.pack': { t: '', sz: 48e6 }, 'README.md': '# Магазин\n' }), { cwd: D }),
      check(w) {
        const i = X.find(dk(w), 'shop:1.0'), { y, ok, c } = i ? trial(w, 'shop:1.0') : {}, works = ok && /чай: 45 грн/.test(get(y, 'localhost:18080') || ''); let quick = false; const root = works && owner(y, c); if (works) { const t = y.hosts.lab.now; run(y, 'docker stop trial-x'); quick = y.hosts.lab.now - t < 5000 && c.exit !== 137; }
        return [[!!works, 'Контейнер із shop:1.0 запускається й віддає меню'], [!!works && root !== 'root', 'Застосунок працює не від root'], [!!works && !layers(i).some(([p, f]) => /\/\.git(\/|$)|\/\.env$/.test(p) || /k-7731/.test(f.t || '')), 'Ні .env, ні .git немає в жодному шарі'], [quick, 'docker stop зупиняє застосунок одразу'], [!!works && X.sizeOf(i) < 200e6, 'Образ менший за 200 МБ']];
      },
      hint: 'Бери <code>python:3.12-slim</code>. Порядок такий: <code>WORKDIR</code>, потім <code>requirements.txt</code> і <code>pip install</code>, потім код, користувач і <code>CMD ["python", "app.py"]</code>. Поруч створи <code>.dockerignore</code> з рядками <code>.env</code> і <code>.git</code>.',
      solution: 'ls -la\ncat app.py requirements.txt\nvim .dockerignore\n# вміст .dockerignore:\n.git\n.env\n*.md\nDockerfile\n# далі\nvim Dockerfile\n# вміст Dockerfile:\nFROM python:3.12-slim\n\nWORKDIR /app\n\nCOPY requirements.txt .\nRUN pip install --no-cache-dir -r requirements.txt\n\nCOPY . .\n\nRUN useradd --uid 10001 --no-create-home app\nUSER app\n\nEXPOSE 8000\nCMD ["python", "app.py"]\n# далі\ndocker build -t shop:1.0 .\ndocker images shop\ndocker run -d --name shop -p 8080:8000 shop:1.0\ncurl localhost:8080\ndocker exec shop ls -la /app\ndocker exec shop id\ntime docker stop shop',
      why: '<code>COPY . .</code> бере все, що є в теці, тому без <code>.dockerignore</code> в образ потрапляють і ключі, і вся історія git. Видалити їх наступною командою <code>RUN rm</code> не можна: шар уже записаний. Root у контейнері це той самий root ядра, тож після втечі з контейнера він небезпечний. Процес із PID 1 не отримує стандартної реакції на SIGTERM, тому застосунок мусить обробити сигнал сам і бути запущеним напряму, а не через скрипт без <code>exec</code>.',
    },
    {
      id: 'dk-cache', title: 'Збірка на дві хвилини через один рядок', minutes: 9,
      text: [
        'Розробники скаржаться: змінив один рядок в <code>app.py</code>, а <code>docker build -t shop:dev .</code> знову ставить усі залежності й везе сотні мегабайтів. Запусти збірку двічі, зміни щось у <code>app.py</code> і подивись, де зникає <code>CACHED</code>.',
        '1. Образ <code>shop:dev</code> збирається й працює.',
        '2. Після зміни лише в <code>app.py</code> нова збірка триває до 10 секунд.',
        '3. Після зміни <code>requirements.txt</code> залежності справді встановлюються наново.',
        '4. Тека <code>data</code> не їде в образ і в контекст збірки.',
      ],
      world: () => X.world(put({ 'app.py': A3, 'requirements.txt': 'psycopg[c]==3.2.9\nrequests==2.32.5\n', Dockerfile: BADC, 'data/orders.csv': { t: 'id,item\n', sz: 640e6 }, 'README.md': '# Магазин\n' }), { cwd: D }),
      check(w) {
        const i = X.find(dk(w), 'shop:dev'), t = i ? trial(w, 'shop:dev') : {}, works = !!t.ok && /shop \d/.test(get(t.y, 'localhost:18080') || ''), again = (f) => { const y = fork(w); f(y.hosts.lab.fs); const a = y.hosts.lab.now, r = run(y, 'docker build -t shop:chk .'); return { y, st: r.st, ms: y.hosts.lab.now - a, i: X.find(dk(y), 'shop:chk') }; };
        const a = works && again((fs) => { fs[`${D}/app.py`].t = fs[`${D}/app.py`].t.replace(/VERSION = .*/, 'VERSION = "77"'); }), ta = a && !a.st && trial(a.y, 'shop:chk'), b = works && again((fs) => { fs[`${D}/requirements.txt`].t += 'flask==3.1.2\n'; }), sz = works && again((fs) => { fs[`${D}/data/x.csv`] = { t: 'x', m: 0o644, o: 'engineer', g: 'engineer', mt: 0, sz: 9e8 }; });
        return [[works, 'Образ shop:dev зібрано, контейнер відповідає'], [!!ta?.ok && a.ms < 10000 && /shop 77/.test(get(ta.y, 'localhost:18080') || ''), 'Зміна в app.py збирається менш ніж за 10 секунд і потрапляє в образ'], [!!b && !b.st && layers(b.i).some(([p]) => /flask\/__init__/.test(p)), 'Зміна requirements.txt встановлює залежності наново'], [works && !layers(i).some(([p]) => /\/data\//.test(p)) && !!sz && sz.ms < 5000, 'Тека data не їде ні в образ, ні в контекст']];
      },
      hint: 'Кеш рветься на першій інструкції, чий вхід змінився, і далі все виконується наново. Скопіюй спершу лише <code>requirements.txt</code>, постав залежності, а <code>COPY . .</code> перенеси вниз. Теку <code>data</code> додай у <code>.dockerignore</code>.',
      solution: 'cat Dockerfile\ndocker build -t shop:dev .\nsed -i \'s/VERSION = "1"/VERSION = "2"/\' app.py\ndocker build -t shop:dev .\nprintf \'data\\n.git\\n*.md\\n\' > .dockerignore\nvim Dockerfile\n# вміст Dockerfile:\nFROM python:3.12-slim\n\nRUN apt-get update \\\n && apt-get install -y --no-install-recommends gcc libpq-dev \\\n && rm -rf /var/lib/apt/lists/*\n\nWORKDIR /app\n\nCOPY requirements.txt .\nRUN pip install --no-cache-dir -r requirements.txt\n\nCOPY . .\nCMD ["python", "app.py"]\n# далі\ndocker build -t shop:dev .\nsed -i \'s/VERSION = "2"/VERSION = "3"/\' app.py\ndocker build -t shop:dev .\ndocker history shop:dev',
      why: 'Кожна інструкція це шар, і його ключ залежить від попереднього шару та від вмісту файлів. <code>COPY . .</code> на початку робить так, що будь-яка правка скасовує кеш для всього нижче. Правило просте: рідкісні зміни вгорі, часті внизу. <code>apt-get update</code> і <code>install</code> тримають в одному <code>RUN</code>: інакше закешований старий список пакетів колись дасть помилку 404.',
    },
    {
      id: 'dk-size', title: 'Образ на 1,1 ГБ', minutes: 11,
      text: [
        'Образ <code>shop:big</code> важить понад гігабайт: у ньому компілятор, заголовки бібліотек і повний Python. Він довго їде на сервери, а сканер знаходить у ньому сотні вразливостей.',
        '1. Перепиши <code>Dockerfile</code> і збери <code>shop:slim</code>. Він запускається й відповідає на порту 8000.',
        '2. Розмір менший за 160 МБ.',
        '3. У готовому образі немає <code>gcc</code> і <code>libpq-dev</code>, у жодному шарі.',
        '4. <code>requirements.txt</code> не змінюй: модуль <code>psycopg[c]</code> і далі збирається з коду. Застосунок працює не від root.',
      ],
      world() { const BIG = 'FROM python:3.12\nWORKDIR /app\nCOPY requirements.txt .\nRUN pip install -r requirements.txt\nCOPY . .\nCMD ["python", "app.py"]\n', w = X.world(put({ 'app.py': A3, 'requirements.txt': 'psycopg[c]==3.2.9\n', Dockerfile: BIG, '.dockerignore': '.git\n' }), { cwd: D }); return setup(w, ['docker build -q -t shop:big .']); },
      check(w) {
        const i = X.find(dk(w), 'shop:slim'), { y, ok, c } = i ? trial(w, 'shop:slim') : {}, works = !!ok && /shop 1/.test(get(y, 'localhost:18080') || ''), L = layers(i);
        return [[works, 'shop:slim запускається й відповідає'], [works && X.sizeOf(i) < 160e6, 'Образ менший за 160 МБ'], [works && !/^python:3[^-]*$/.test(i.base || '') && !L.some(([p]) => /\/usr\/lib\/(gcc|libpq-dev|build-essential)\//.test(p)), 'Компілятора й заголовків немає в жодному шарі'], [works && owner(y, c) !== 'root' && L.some(([p]) => /psycopg_c\//.test(p)) && !L.some(([p]) => /psycopg_binary/.test(p)) && w.hosts.lab.fs[`${D}/requirements.txt`].t === 'psycopg[c]==3.2.9\n', 'psycopg[c] зібрано з коду, процес працює не від root']];
      },
      hint: 'Два <code>FROM</code>. У першому, <code>AS build</code>, постав <code>gcc libpq-dev</code>, створи <code>python -m venv /venv</code> і встанови залежності в нього. У другому візьми чистий <code>python:3.12-slim</code>, постав лише <code>libpq5</code> і зроби <code>COPY --from=build /venv /venv</code>. Не забудь <code>ENV PATH=/venv/bin:$PATH</code>.',
      solution: 'docker images\ndocker history shop:big\nvim Dockerfile\n# вміст Dockerfile:\nFROM python:3.12-slim AS build\nRUN apt-get update && apt-get install -y --no-install-recommends gcc libpq-dev\nRUN python -m venv /venv\nCOPY requirements.txt .\nRUN /venv/bin/pip install --no-cache-dir -r requirements.txt\n\nFROM python:3.12-slim\nRUN apt-get update \\\n && apt-get install -y --no-install-recommends libpq5 \\\n && rm -rf /var/lib/apt/lists/* \\\n && useradd --uid 10001 --no-create-home app\nCOPY --from=build /venv /venv\nENV PATH=/venv/bin:$PATH\nWORKDIR /app\nCOPY app.py .\nUSER app\nEXPOSE 8000\nCMD ["python", "app.py"]\n# далі\ndocker build -t shop:slim .\ndocker images shop\ndocker history shop:slim\ndocker run -d --name try -p 8080:8000 shop:slim\ncurl localhost:8080\ndocker exec try which gcc || echo "gcc немає"\ndocker rm -f try',
      why: 'Багатоетапна збірка розділяє «чим збирали» і «що запускаємо». В образ потрапляє лише останній етап і те, що ти явно скопіював через <code>COPY --from</code>. Видалити <code>gcc</code> окремим <code>RUN</code> не допоможе: він лишиться в попередньому шарі, а розмір лише зросте. Менший образ швидше стартує на новому сервері, і в ньому менше того, чим може скористатися зловмисник.',
    },
    {
      id: 'dk-secret', title: 'Токен лишився в шарах', minutes: 10,
      text: [
        'Залежність <code>acme-pricing</code> лежить у приватному реєстрі, токен до нього в <code>pip_token.txt</code>. Образ <code>shop:3.0</code> збирали з <code>--build-arg PIP_TOKEN</code>, а файл потім видалили. Перевір <code>docker history --no-trunc shop:3.0</code>.',
        '1. Збери <code>shop:3.1</code>, який працює й показує ціну чаю.',
        '2. Токена немає ні в історії, ні в шарах, ні в змінних <code>shop:3.1</code>. Сам <code>pip_token.txt</code> теж не потрапляє в образ.',
        '3. Збірка бере токен як секрет BuildKit з ідентифікатором <code>pip_token</code>. Без нього вона завершується помилкою.',
        '4. Образу <code>shop:3.0</code> на машині більше немає.',
      ],
      world() { const w = X.world(put({ 'app.py': A5, 'requirements.txt': 'acme-pricing==1.4\n', Dockerfile: D5, 'pip_token.txt': TOK, '.dockerignore': '.git\n' }), { cwd: D, world: { pypi: PYPI } }); return setup(w, [`docker build -q --build-arg PIP_TOKEN=${TOK} -t shop:3.0 .`]); },
      check(w) {
        const i = X.find(dk(w), 'shop:3.1'), { y, ok } = i ? trial(w, 'shop:3.1') : {}, works = !!ok && /240/.test(get(y, 'localhost:18080') || ''), leak = i && (i.layers.some((l) => l.cmd.includes(TOK) || Object.values(l.add || {}).some((f) => (f.t || '').includes(TOK))) || JSON.stringify(i.cfg).includes(TOK));
        const a = works && fork(w), other = works && fork(w); let sec = false; if (works) { other.pypi.token = 'tok-9902-new'; other.hosts.lab.fs[`${D}/other.txt`] = { t: 'tok-9902-new', m: 0o644, o: 'engineer', g: 'engineer', mt: 0 }; sec = run(a, 'docker build --no-cache -t chk:1 .').st !== 0 && run(other, 'docker build --no-cache --secret id=pip_token,src=other.txt -t chk:2 .').st === 0; }
        return [[works, 'shop:3.1 працює й рахує ціну'], [works && !leak && !layers(i).some(([p]) => /pip_token\.txt$/.test(p)), 'Токена немає в історії, шарах і змінних'], [sec, 'Збірка бере токен із секрету pip_token, без нього падає'], [works && !X.find(dk(w), 'shop:3.0'), 'Старий образ із токеном видалено']];
      },
      hint: 'У Dockerfile: <code>RUN --mount=type=secret,id=pip_token,env=PIP_TOKEN pip install …</code>, рядок <code>ARG PIP_TOKEN</code> прибери. Збірка: <code>docker build --secret id=pip_token,src=pip_token.txt -t shop:3.1 .</code>. Файл токена додай у <code>.dockerignore</code>.',
      solution: 'docker history --no-trunc shop:3.0\nprintf \'.git\\npip_token.txt\\n\' > .dockerignore\nvim Dockerfile\n# вміст Dockerfile:\nFROM python:3.12-slim\nWORKDIR /app\nCOPY requirements.txt .\nRUN --mount=type=secret,id=pip_token,env=PIP_TOKEN,required=true \\\n    pip install --no-cache-dir --extra-index-url "https://ci:${PIP_TOKEN}@pypi.acme.example/simple" -r requirements.txt\nCOPY app.py .\nUSER 10001\nCMD ["python", "app.py"]\n# далі\ndocker build --secret id=pip_token,src=pip_token.txt -t shop:3.1 .\ndocker history --no-trunc shop:3.1\ndocker run -d --name try -p 8080:8000 shop:3.1\ncurl localhost:8080\ndocker rm -f try\ndocker rmi shop:3.0\ndocker images', // eslint-disable-line no-template-curly-in-string
      why: 'Аргументи збірки записуються в історію образу, а видалений файл лишається в шарі, де його додали. Прочитати це може кожен, хто має образ. Секрет BuildKit підключається лише на час одного <code>RUN</code> і в шар не потрапляє. Токен, який уже витік з образом, видалення образу не рятує: його треба відкликати в реєстрі та випустити новий.',
    },
    {
      id: 'dk-data', title: 'Онови базу, не загубивши замовлень', minutes: 12,
      text: [
        'Контейнер <code>db</code> з PostgreSQL 17.4 запустили без іменованого тому, <code>web</code> ходить до нього за IP, а порт 5432 відкритий назовні. Подивись <code>docker inspect db</code> і <code>docker inspect web</code>.',
        '1. База працює на <code>postgres:17.6</code> у контейнері <code>db</code>, усі замовлення на місці.',
        '2. Дані лежать у томі з іменем, наприклад <code>pgdata</code>, і переживуть <code>docker rm -f db</code>.',
        '3. <code>web</code> і <code>db</code> у власній мережі, застосунок звертається до бази за іменем. <code>curl localhost:8080</code> показує замовлення.',
        '4. Порт бази не опублікований на сервері.',
        'Користувач, пароль і база: <code>shop</code>, <code>tea-pass</code>, <code>shop</code>.',
      ],
      world() { const w = X.world({ [`${H}/README.txt`]: 'Образ застосунку: shop:2.4, порт 8000, змінна DATABASE_URL\n' }, { cwd: H }); image(w, 'shop:2.4', { 'app.py': A6, Dockerfile: DF({ pip: '"psycopg[binary]==3.2.9"' }) }); setup(w, ['docker run -d --name db -p 5432:5432 -e POSTGRES_USER=shop -e POSTGRES_PASSWORD=tea-pass -e POSTGRES_DB=shop postgres:17.4', 'sleep 6', 'docker run -d --name web -p 8080:8000 -e DATABASE_URL=postgresql://shop:tea-pass@172.17.0.2:5432/shop shop:2.4', 'docker exec db psql -U shop -d shop -c "INSERT INTO orders (item) VALUES (\'чай зелений\'), (\'кава Ефіопія\'), (\'чай чорний\'), (\'заварник\')"']); X.adv(w, 40 * 86400e3); return w; },
      check(w) {
        const d = ct(w, 'db'), web = ct(w, 'web'), y = fork(w), ans = get(y, 'localhost:8080') || '', all = ['чай зелений', 'кава Ефіопія', 'чай чорний', 'заварник'].every((x) => ans.includes(x)) && /"orders": 4\b/.test(ans), is = d?.state === 'running' && d.ref === 'postgres:17.6', q = is ? sh(fork(w), 'lab', 'docker exec db psql -U shop -d shop -c "SELECT item FROM orders"').out : '', kept = ['чай зелений', 'кава Ефіопія', 'чай чорний', 'заварник'].every((x) => q.includes(x)), v = d?.mounts.find((x) => x.dst === '/var/lib/postgresql/data' && x.type === 'volume' && !x.anon);
        let live = false; if (is && kept && v) { const z = fork(w); sh(z, 'lab', 'docker rm -f db'); sh(z, 'lab', `docker run -d --name chk -v ${v.src}:/var/lib/postgresql/data -e POSTGRES_PASSWORD=x postgres:17.6; sleep 5`); live = sh(z, 'lab', 'docker exec chk psql -U shop -d shop -c "SELECT item FROM orders"').out.includes('заварник'); }
        const own = d && web && Object.keys(d.nets).some((n) => !['bridge', 'host', 'none'].includes(n) && web.nets[n]), url = web?.spec.env.DATABASE_URL || '';
        return [[is && kept, 'db працює на postgres:17.6, чотири замовлення на місці'], [live, 'Дані лежать в іменованому томі й переживають видалення контейнера'], [is && all && own && !/@\d+\.\d+\.\d+\.\d+/.test(url), 'web знаходить базу за іменем у спільній мережі й показує замовлення'], [is && kept && !d.ports.some((p) => !/^127\./.test(p.ip)), 'Порт бази не відкритий на сервері']];
      },
      hint: 'Спершу копія: <code>docker exec db pg_dump -U shop shop &gt; backup.sql</code>. Потім <code>docker network create shop-net</code>, новий <code>db</code> з <code>-v pgdata:/var/lib/postgresql/data</code>, а копію заливай так: <code>docker exec -i db psql -U shop -d shop &lt; backup.sql</code>. Імена як адреси працюють лише у власній мережі, не в стандартній <code>bridge</code>.',
      solution: 'docker ps\ndocker inspect -f \'{{json .Mounts}}\' db\ndocker inspect -f \'{{json .Config.Env}}\' web\ndocker exec db pg_dump -U shop shop > backup.sql\ntail -5 backup.sql\ndocker network create shop-net\ndocker volume create pgdata\ndocker stop db\ndocker rename db db-old\ndocker run -d --name db --network shop-net -v pgdata:/var/lib/postgresql/data -e POSTGRES_USER=shop -e POSTGRES_PASSWORD=tea-pass -e POSTGRES_DB=shop --restart unless-stopped postgres:17.6\nsleep 5\ndocker exec -i db psql -U shop -d shop < backup.sql\ndocker exec db psql -U shop -d shop -c "SELECT * FROM orders"\ndocker rm -f web\ndocker run -d --name web --network shop-net -p 8080:8000 -e DATABASE_URL=postgresql://shop:tea-pass@db:5432/shop --restart unless-stopped shop:2.4\ncurl localhost:8080\ndocker ps\ndocker rm db-old',
      why: 'Без ключа <code>-v</code> Postgres пише в анонімний том: дані ніби є, але новий контейнер отримає новий порожній том, і магазин «загубить» усе. Іменований том можна підключити до наступної версії. Між 17.4 і 17.6 формат даних той самий, а от перехід на 18 вимагає <code>pg_upgrade</code> або дампу. IP контейнера змінюється після пересоздання, ім’я ні. Порт бази назовні не потрібен: застосунок ходить усередині мережі Docker.',
    },
    {
      id: 'dk-compose', title: 'Застосунок стартує раніше за базу', minutes: 12,
      text: [
        'У <code>~/shop</code> лежить <code>compose.yaml</code>. Після <code>docker compose up -d</code> сервіс <code>web</code> падає, бо Postgres ще запускається. Крім того, дані зникають після <code>down</code>, а пароль записаний просто у файлі.',
        '1. <code>docker compose up -d</code> на чистій машині з першого разу піднімає обидва сервіси, <code>web</code> чекає <b>готовності</b> бази й не перезапускається. <code>curl localhost:8080</code> відповідає.',
        '2. Замовлення переживають <code>docker compose down</code> і новий <code>up</code>.',
        '3. Пароля немає в <code>compose.yaml</code>: він береться з <code>.env</code>, змінна <code>DB_PASSWORD</code>.',
        '4. На сервері відкритий лише порт 8080, порт бази закритий.',
        'Наприкінці сервіси працюють.',
      ],
      world: () => X.world(put({ 'app.py': A6, 'requirements.txt': 'psycopg[binary]==3.2.9\n', Dockerfile: 'FROM python:3.12-slim\nWORKDIR /app\nCOPY requirements.txt .\nRUN pip install --no-cache-dir -r requirements.txt\nCOPY app.py .\nUSER 10001\nCMD ["python", "app.py"]\n', 'compose.yaml': CMP0, '.env': 'DB_PASSWORD=tea-and-coffee\n', '.dockerignore': '.env\n.git\n' }), { cwd: D }),
      check(w) {
        const S = (y, n) => dk(y).cts.find((c) => c.spec.labels?.['com.docker.compose.service'] === n && c.state === 'running'), ok = (y) => /"orders": \d/.test(get(y, 'localhost:8080') || ''), now = !!S(w, 'web') && !!S(w, 'db') && ok(fork(w)); if (!now) return [[false, 'Обидва сервіси піднімаються з першого разу, web чекає на базу'], [false, 'Замовлення переживають down і up'], [false, 'Пароль береться з .env, у compose.yaml його немає'], [false, 'Відкритий лише порт 8080']];
        const y = fork(w), ins = run(y, 'docker compose exec -T db psql -U shop -d shop -c "INSERT INTO orders (item) VALUES (\'перевірка-55\')"').st; run(y, 'docker compose down'); const r = run(y, 'docker compose up -d'), web = S(y, 'web'), kept = !ins && (get(y, 'localhost:8080') || '').includes('перевірка-55');
        const z = fork(w); run(z, 'docker compose down -v'); dk(z).vols = {}; const r2 = run(z, 'docker compose up -d'), wz = S(z, 'web'), clean = !r2.st && !!wz && wz.restarts === 0 && ok(z) && S(z, 'db')?.hc?.status === 'healthy';
        /* перевірка бази має бути справжньою: коли Postgres ще не готовий, вона не проходить */ const q = fork(z), dq = S(q, 'db'); let real = false; if (dq) { const p = q.hosts[dq.key].procs[0]; p.ready = q.hosts.lab.now + 9e6; X.adv(q, 60000); for (let i = 0; i < 40; i++) { X.adv(q, 30000); X.tick(q); } real = dq.hc?.status !== 'healthy' && dq.hc?.fails > 0; }
        const Y = w.hosts.lab.fs[`${D}/compose.yaml`]?.t || '', v = fork(w); v.hosts.lab.fs[`${D}/.env`].t = 'DB_PASSWORD=other-88\n'; run(v, 'docker compose down -v'); run(v, 'docker compose up -d'); const env = Object.values(S(v, 'web')?.spec.env || {}).join(' ');
        return [[clean && real, 'Обидва сервіси піднімаються з першого разу, web чекає на базу'], [!r.st && !!web && kept, 'Замовлення переживають down і up'], [!/tea-and-coffee/.test(Y) && /other-88/.test(env) && ok(v), 'Пароль береться з .env, у compose.yaml його немає'], [dk(w).cts.filter((c) => c.state === 'running').flatMap((c) => c.ports).every((p) => p.host === 8080 || /^127\./.test(p.ip)), 'Відкритий лише порт 8080']];
      },
      hint: 'База: <code>healthcheck</code> з <code>test: ["CMD-SHELL", "pg_isready -U shop -d shop"]</code> і том на <code>/var/lib/postgresql/data</code>. Застосунок: <code>depends_on</code> з <code>condition: service_healthy</code>. Том треба оголосити ще й унизу файлу. Пароль пиши як <code>${DB_PASSWORD}</code>.',
      solution: 'docker compose up -d\ndocker compose ps -a\ndocker compose logs web\ndocker compose down\nvim compose.yaml\n# вміст compose.yaml:\nservices:\n  web:\n    build: .\n    ports:\n      - "8080:8000"\n    environment:\n      DATABASE_URL: postgresql://shop:${DB_PASSWORD}@db:5432/shop\n    depends_on:\n      db:\n        condition: service_healthy\n    restart: unless-stopped\n\n  db:\n    image: postgres:17.6\n    environment:\n      POSTGRES_USER: shop\n      POSTGRES_PASSWORD: ${DB_PASSWORD:?вкажи DB_PASSWORD у .env}\n      POSTGRES_DB: shop\n    volumes:\n      - pgdata:/var/lib/postgresql/data\n    healthcheck:\n      test: ["CMD-SHELL", "pg_isready -U shop -d shop"]\n      interval: 5s\n      timeout: 3s\n      retries: 10\n    restart: unless-stopped\n\nvolumes:\n  pgdata:\n# далі\ndocker compose config -q\ndocker compose up -d\ndocker compose ps\ncurl localhost:8080\ndocker compose exec -T db psql -U shop -d shop -c "INSERT INTO orders (item) VALUES (\'чай\')"\ndocker compose down\ndocker compose up -d\ncurl localhost:8080', // eslint-disable-line no-template-curly-in-string
      why: 'Короткий <code>depends_on</code> чекає лише старту контейнера, а Postgres готовий приймати запити на кілька секунд пізніше. <code>service_healthy</code> чекає успішного <code>healthcheck</code>. У бойовому середовищі застосунок однаково мусить уміти повторити спробу: база може перезапуститися й пізніше. <code>down</code> видаляє контейнери й мережу, іменовані томи лишає. А от <code>down -v</code> стирає й базу, тож на сервері з ним обережно.',
    },
    {
      id: 'dk-debug', title: 'Три зламані контейнери', minutes: 11,
      text: [
        'Нічна зміна лишила три проблеми. Знайди причину кожної: <code>docker ps -a</code>, <code>logs</code>, <code>inspect</code>, <code>stats</code>, <code>df -h</code>.',
        '1. <code>report</code> перезапускається по колу. Дай йому стільки пам’яті, щоб звіт збирався, але ліміт лишається й не перевищує 1 ГБ.',
        '2. <code>web</code> має статус <code>Up</code>, але <code>curl localhost:8080</code> нічого не отримує. Зроби так, щоб отримував. Застосунок читає адресу зі змінної <code>HOST</code>.',
        '3. Журнал контейнера <code>events</code> з’їв майже весь диск. Звільни місце й обмеж журнал, щоб це не повторилося. Контейнер працює далі.',
        'Імена контейнерів лишаються ті самі.',
      ],
      world() { const w = X.world({}, { cwd: H, host: { disks: [{ mount: '/', dev: '/dev/sda1', size: 60e9, base: 14e9 }] } }); image(w, 'web:1.2', { 'app.py': A8, Dockerfile: DF() }); image(w, 'report:1.0', { 'app.py': R8, Dockerfile: DF() }); image(w, 'events:3.1', { 'app.py': L8, Dockerfile: DF() }); setup(w, ['docker run -d --name web -p 8080:8000 --restart unless-stopped web:1.2', 'docker run -d --name report -m 128m -p 8081:8000 --restart unless-stopped report:1.0', 'docker run -d --name events -p 8082:8000 --restart unless-stopped events:3.1']); X.adv(w, 1800e3); X.tick(w); X.adv(w, 3600e3); const e = ct(w, 'events'); w.hosts.lab.fs[X.logPath(e)].sz = 43.6e9; for (let i = 0; i < 40; i++) e.logs.push({ at: w.hosts.lab.now - 40 + i, s: 'DEBUG подія прийнята\n' }); return w; },
      check(w) {
        const y = fork(w); X.adv(y, 90000); X.tick(y); const up = (n) => ct(y, n)?.state === 'running', r = ct(y, 'report'), e = ct(y, 'events'), big = Object.entries(y.hosts.lab.fs).some(([p, f]) => /-json\.log$/.test(p) && f.sz > 1e9), lo = e?.spec.logopt || {};
        return [[up('report') && /звіт/.test(get(y, 'localhost:8081') || '') && r.spec.mem > 0 && r.spec.mem <= 1073741824, 'report працює, пам’ять обмежена'], [up('web') && /вітрина/.test(get(y, 'localhost:8080') || ''), 'curl localhost:8080 отримує відповідь від web'], [up('events') && !big && /події/.test(get(y, 'localhost:8082') || '') && /^\d+[kmg]b?$/i.test(lo['max-size'] || '') && parseFloat(lo['max-size']) * { k: 1e3, m: 1e6, g: 1e9 }[lo['max-size'].replace(/[\d.]/g, '')[0].toLowerCase()] * (+(lo['max-file'] || 1)) <= 2e9, 'Диск вільний, журнал events обмежений']];
      },
      hint: '<code>docker inspect -f \'{{.State.OOMKilled}}\' report</code> пояснить перезапуски, <code>docker logs web</code> покаже адресу, на якій слухає застосунок. Обмеження журналу задають при створенні: <code>--log-opt max-size=10m --log-opt max-file=3</code>.',
      solution: 'docker ps -a\ndocker logs --tail 4 report\ndocker inspect -f \'{{.State.OOMKilled}} {{.State.ExitCode}} {{.HostConfig.Memory}} {{.RestartCount}}\' report\ndocker rm -f report\ndocker run -d --name report -m 512m -p 8081:8000 --restart unless-stopped report:1.0\ndocker stats --no-stream report\ncurl -s -m 5 localhost:8080 || echo "порожня відповідь"\ndocker logs web\ndocker rm -f web\ndocker run -d --name web -p 8080:8000 -e HOST=0.0.0.0 --restart unless-stopped web:1.2\ncurl localhost:8080\ndf -h /\nsudo du -sh /var/lib/docker/containers\ndocker system df\ndocker rm -f events\ndocker run -d --name events -p 8082:8000 --log-opt max-size=10m --log-opt max-file=3 --restart unless-stopped events:3.1\ndf -h /\ndocker ps',
      why: 'Код 137 це 128 + 9: процес отримав SIGKILL. Поле <code>OOMKilled</code> каже, що вбило його ядро через ліміт пам’яті, тому в журналі застосунку немає жодної помилки. Адреса 127.0.0.1 усередині контейнера це сам контейнер: Docker передає запит на його зовнішній інтерфейс, де ніхто не слухає. Драйвер <code>json-file</code> без налаштувань пише журнал без межі, тож <code>max-size</code> варто задати для всього сервера в <code>/etc/docker/daemon.json</code>.',
    },
  );
})();
