/* Завдання з bash. Скрипт користувача запускається на копії машини з іншими даними, тож вписати готову відповідь не вийде. */
(function () {
  const { machine, world, fork, sh, NOW } = window.BOX, H = '/home/engineer', HTTP = window.HTTP, SVC = window.SVC;
  const one = (files, extra) => world({ lab: machine('lab', { ips: [{ dev: 'eth0', ip: '10.20.1.10', len: 24 }], files, ...extra }) }, { about: ['Bash:     vim файл · bash файл · bash -x файл · bash -n файл · shellcheck файл · echo $?'] });
  /* Нова копія машини: спершу prep готує дані, потім виконується cmd. */
  const run = (w, prep, cmd, o) => { const x = fork(w); if (prep) sh(x, 'lab', prep, { user: 'root', cwd: H }); const r = sh(x, 'lab', cmd, { cwd: H, ...o }); r.w = x; r.m = x.hosts.lab; r.q = (c) => sh(x, 'lab', c, { user: 'root', cwd: H }).out.trim(); return r; };
  const has = (w, f) => (w.hosts.lab.fs[`${H}/${f}`]?.t || '').trim().length > 0;
  const proc = (pid, port, app, o) => ({ pid, user: 'app', cmd: app, comm: app, cpu: 0, rss: 9000, stat: 'S', start: NOW, listen: [{ ip: '0.0.0.0', port, app, ...o }] });
  SVC.demo = ({ proc: p }) => { p.listen = [{ ip: '0.0.0.0', port: 8080, app: 'web', name: 'app' }]; return 0; };
  HTTP.flaky = ({ m, proc: p, opt }) => { m.calls = m.calls || []; m.calls.push(m.now); p.n = (p.n || 0) + 1; return p.n > opt.bad ? { code: 200, body: 'ok\n' } : { code: 503, body: 'starting\n' }; };
  const PATHS = { '/': 'home', '/search': { code: 503, body: 'down\n' }, '/docs': 'docs', '/moved': { code: 301, headers: { location: '/' } } };
  const box = (name, ip, o) => machine(name, { ips: [{ dev: 'eth0', ip, len: 24 }], ...o });

  window.INFRA_TASKS.push(
    {
      id: 'sh-quote', title: 'Скрипт губить файли з пробілами', minutes: 7,
      text: [
        'Скрипт <code>~/archive.sh ЗВІДКИ КУДИ</code> переносить файли до архіву. На файлі <code>звіт за рік.txt</code> він ламається. Виправ його.',
        '1. Переносяться всі файли, хоч би які символи були в назві. Теки з пробілами теж працюють.',
        '2. Якщо теки призначення немає, скрипт її створює.',
        '3. Якщо аргументів не два, скрипт пише підказку й завершується з кодом 1.',
      ],
      world: () => one({ [`${H}/archive.sh`]: { t: '#!/bin/bash\n# archive.sh ЗВІДКИ КУДИ\n\nfor f in $(ls $1); do\n  mv $1/$f $2/\ndone\n', m: 0o755 }, [`${H}/inbox/звіт за рік.txt`]: 'річний\n', [`${H}/inbox/notes.txt`]: 'нотатки\n', [`${H}/inbox/a*b.txt`]: 'зірочка\n' }),
      check(w) {
        const a = run(w, "mkdir -p '/data/my in' && cd '/data/my in' && echo 1 > 'one two  three.txt' && echo 2 > 'x*.txt' && echo 3 > plain && echo 4 > xy.txt && chmod -R 777 /data", "bash archive.sh '/data/my in' '/data/new out/deep'"), left = a.q("ls '/data/my in' | wc -l"), got = a.q("cat '/data/new out/deep/one two  three.txt' '/data/new out/deep/x*.txt' '/data/new out/deep/plain' '/data/new out/deep/xy.txt'");
        const b = run(w, 'mkdir -p /d/a /d/b && echo q > "/d/a/p q" && chmod -R 777 /d', 'bash archive.sh /d/a /d/b'), n = run(w, '', 'bash archive.sh'), n1 = run(w, '', 'bash archive.sh inbox'), ok = b.q('cat "/d/b/p q"') === 'q';
        return [[ok, 'Файл із пробілом у назві перенесено'], [ok && got === '1\n2\n3\n4' && left === '0', 'Незвичні назви й теки з пробілами теж працюють'], [ok && b.st === 0 && [n, n1].every((r) => r.st === 1 && (r.out + r.err).trim() && !/mv:|mkdir:|ls:/.test(r.err)), 'Без двох аргументів: підказка й код 1']];
      },
      hint: 'Без лапок bash ріже значення за пробілами й розкриває <code>*</code>. Обходь файли шаблоном: <code>for f in "$1"/*; do</code>, а змінні бери в лапки: <code>"$f"</code>. Кількість аргументів у <code>$#</code>.',
      solution: 'ls -l inbox\nbash archive.sh inbox done\nvim archive.sh\n# вміст archive.sh:\n#!/bin/bash\nset -euo pipefail\n\nif [[ $# -ne 2 ]]; then\n  echo "Використання: $0 ЗВІДКИ КУДИ" >&2\n  exit 1\nfi\n\nsrc=$1\ndst=$2\nmkdir -p "$dst"\n\nfor f in "$src"/*; do\n  [[ -e $f ]] || continue\n  mv -- "$f" "$dst"/\ndone\n# далі\nbash archive.sh inbox done\nls -l done',
      why: '<code>$(ls)</code> перетворює список файлів на один рядок, і межі між назвами зникають. Шаблон <code>"$src"/*</code> дає кожну назву окремо, хоч би що в ній було. Рядок <code>[[ -e $f ]] || continue</code> потрібен для порожньої теки: тоді шаблон лишається незмінним текстом. <code>--</code> каже команді, що далі йдуть лише назви, навіть якщо вони починаються з дефіса. Такі помилки знаходить <code>shellcheck</code>.',
    },
    {
      id: 'sh-if', title: 'Перевірка диска для моніторингу', minutes: 10,
      text: [
        'Моніторинг запускає скрипти й дивиться на код виходу: 0 добре, 1 попередження, 2 критично, 3 невідомо. Напиши <code>~/check_disk.sh ТОЧКА WARN CRIT</code>, наприклад <code>bash check_disk.sh / 80 90</code>.',
        '1. Скрипт друкує один рядок, що починається з <code>OK</code>, <code>WARNING</code> або <code>CRITICAL</code> і містить відсоток.',
        '2. Поріг спрацьовує, коли зайнято стільки ж або більше.',
        '3. Якщо аргументів бракує або пороги не числа, скрипт друкує <code>UNKNOWN</code> і повертає 3.',
      ],
      world: () => one({ [`${H}/check_disk.sh`]: { t: '#!/bin/bash\n# check_disk.sh ТОЧКА WARN CRIT\n', m: 0o755 }, '/srv/data/a.bin': { sz: 17 * 1073741824 } }, { disks: [{ dev: '/dev/nvme0n1p1', fs: 'ext4', mount: '/', size: 20 * 1073741824, base: 9 * 1073741824 }, { dev: '/dev/nvme1n1', fs: 'ext4', mount: '/srv/data', size: 20 * 1073741824, base: 0 }] }),
      check(w) {
        const at = (p) => { const l = sh(fork(w), 'lab', `df -P ${p}`).out.trim().split('\n').pop().match(/(\d+)%/); return +l[1]; }, d = at('/srv/data'), r0 = at('/'), go = (a) => run(w, '', `bash check_disk.sh ${a}`), is = (r, st, word, n) => r.st === st && r.out.startsWith(word) && r.out.includes(String(n)) && r.out.trim().split('\n').length === 1;
        const ok = is(go(`/ ${r0 + 10} ${r0 + 20}`), 0, 'OK', r0), crit = is(go(`/srv/data 50 ${d - 5}`), 2, 'CRITICAL', d), warn = is(go(`/srv/data ${d - 5} ${d + 5}`), 1, 'WARNING', d), edge = is(go(`/srv/data 10 ${d}`), 2, 'CRITICAL', d) && is(go(`/ ${r0} 99`), 1, 'WARNING', r0) && is(go('/ 100 101'), 0, 'OK', r0);
        return [[ok, 'OK і код 0, коли місця досить'], [ok && warn && crit, 'WARNING з кодом 1, CRITICAL з кодом 2'], [ok && edge, 'Межі порівнюються як числа, рівність теж спрацьовує'], [ok && ['', '/', '/ 80', '/ сто 90', '/ 80 9x'].every((a) => { const r = go(a); return r.st === 3 && /UNKNOWN/.test(r.out + r.err); }), 'Неправильні аргументи: UNKNOWN і код 3']];
      },
      hint: 'Число дістань так: <code>df -P "$1" | awk \'NR==2 {print $5}\'</code>, а знак відсотка прибери через <code>${used%\\%}</code>. Числа порівнюй у <code>(( used >= crit ))</code> або через <code>-ge</code>. Чи це число, перевірить <code>[[ $2 =~ ^[0-9]+$ ]]</code>. Спершу перевіряй критичний поріг.',
      solution: 'df -P /srv/data\nvim check_disk.sh\n# вміст check_disk.sh:\n#!/bin/bash\n# check_disk.sh ТОЧКА WARN CRIT\n\nif [[ $# -ne 3 || ! $2 =~ ^[0-9]+$ || ! $3 =~ ^[0-9]+$ ]]; then\n  echo "UNKNOWN використання: $0 ТОЧКА WARN CRIT"\n  exit 3\nfi\n\nmount=$1 warn=$2 crit=$3\nused=$(df -P "$mount" | awk \'NR==2 {print $5}\')\nused=${used%\\%}\n\nif [[ -z $used ]]; then\n  echo "UNKNOWN не вдалося прочитати $mount"\n  exit 3\nelif (( used >= crit )); then\n  echo "CRITICAL $mount зайнято $used%"\n  exit 2\nelif (( used >= warn )); then\n  echo "WARNING $mount зайнято $used%"\n  exit 1\nfi\n\necho "OK $mount зайнято $used%"\n# далі\nbash check_disk.sh / 80 90; echo "код $?"\nbash check_disk.sh /srv/data 80 90; echo "код $?"\nbash check_disk.sh /srv/data 50 60; echo "код $?"\nbash check_disk.sh / сто; echo "код $?"',
      why: 'Код виходу це мова, якою скрипт говорить з іншими програмами, а текст лише для людини. Порядок умов важливий: якщо спершу перевірити <code>warn</code>, до <code>crit</code> черга не дійде ніколи. Усередині <code>[[ ]]</code> знаки <code>&lt;</code> і <code>&gt;</code> порівнюють <b>рядки</b>, тож «9» виявиться більшим за «100». Для чисел є <code>(( ))</code> і <code>-ge</code>. Такі коди виходу розуміють Nagios, Icinga та сумісні з ними системи.',
    },
    {
      id: 'sh-case', title: 'Керування службою через case', minutes: 10,
      text: [
        'Напиши <code>~/svc.sh ДІЯ СЕРЕДОВИЩЕ</code> для служби <code>app</code>. Права на <code>sudo</code> в тебе є.',
        '1. Дії <code>start</code>, <code>stop</code>, <code>restart</code> керують службою, а <code>status</code> друкує одне слово: <code>running</code> або <code>stopped</code>.',
        '2. Середовища: <code>dev</code>, <code>stage</code> або <code>staging</code>, <code>prod</code> або <code>production</code>.',
        '3. На продакшені <code>stop</code> заборонено: скрипт пише про це й повертає 4, служба працює далі. Решта дій дозволена.',
        '4. На <code>-h</code> чи <code>--help</code> скрипт друкує підказку й повертає 0. На невідому дію чи середовище повертає 2 і пише помилку в stderr.',
      ],
      world: () => one({ [`${H}/svc.sh`]: { t: '#!/bin/bash\n# svc.sh ДІЯ СЕРЕДОВИЩЕ\n', m: 0o755 }, '/opt/app/run': { svc: 'demo', m: 0o755 }, '/etc/systemd/system/app.service': '[Unit]\nDescription=App\n\n[Service]\nExecStart=/opt/app/run\n\n[Install]\nWantedBy=multi-user.target\n' }, { up: ['app'], enabled: ['app'] }),
      check(w) {
        const go = (a, prep) => run(w, prep || 'systemctl start app', `bash svc.sh ${a}`), up = (r) => r.m.procs.some((p) => p.unit === 'app.service'), pid = (r) => r.m.procs.find((p) => p.unit === 'app.service')?.pid, base = run(w, 'systemctl start app', 'true');
        const s = go('stop dev'), s2 = go('stop staging'), st = go('start stage', 'systemctl stop app'), re = go('restart prod'), run1 = go('status prod'), run0 = go('status dev', 'systemctl stop app'), ops = !up(s) && !up(s2) && s.st === 0 && up(st) && up(re) && pid(re) !== pid(base) && re.st === 0;
        return [[ops, 'start, stop і restart працюють'], [run1.out.trim() === 'running' && run0.out.trim() === 'stopped', 'status друкує running або stopped'], [ops && ['prod', 'production'].every((e) => { const r = go(`stop ${e}`); return r.st === 4 && up(r) && (r.out + r.err).trim(); }), 'На продакшені stop заборонено, код 4'], [['-h', '--help'].every((a) => { const r = go(a); return r.st === 0 && r.out.trim() && up(r); }) && ['dance dev', 'stop mars', 'stop', ''].every((a) => { const r = go(a); return r.st === 2 && r.err.trim() && up(r); }), 'Довідка дає 0, помилки в аргументах 2 і stderr']];
      },
      hint: 'Гілки пишуться так: <code>stage|staging) env=stage ;;</code>. Спершу один <code>case</code> для довідки, другий для середовища, третій для дії. Останню гілку <code>*)</code> лиши для невідомого. Стан служби: <code>systemctl is-active --quiet app</code> зручно ставити просто в <code>if</code>.',
      solution: 'vim svc.sh\n# вміст svc.sh:\n#!/bin/bash\n\nusage() {\n  echo "Використання: $0 {start|stop|restart|status} {dev|stage|prod}"\n}\n\naction=${1:-}\nenv=${2:-}\n\ncase $action in\n  -h|--help) usage; exit 0 ;;\nesac\n\ncase $env in\n  dev) ;;\n  stage|staging) env=stage ;;\n  prod|production) env=prod ;;\n  *) echo "Невідоме середовище: \'$env\'" >&2; usage >&2; exit 2 ;;\nesac\n\ncase $action:$env in\n  stop:prod)\n    echo "На продакшені stop заборонено" >&2\n    exit 4 ;;\n  start:*|stop:*|restart:*)\n    sudo systemctl "$action" app ;;\n  status:*)\n    if systemctl is-active --quiet app; then echo running; else echo stopped; fi ;;\n  *)\n    echo "Невідома дія: \'$action\'" >&2\n    usage >&2\n    exit 2 ;;\nesac\n# далі\nbash svc.sh status dev\nbash svc.sh stop prod; echo "код $?"\nbash svc.sh stop dev && bash svc.sh status dev\nbash svc.sh start stage && bash svc.sh status stage\nbash svc.sh dance dev; echo "код $?"',
      why: '<code>case</code> порівнює значення із <b>шаблонами</b>, як у назвах файлів: <code>|</code> означає «або», <code>*</code> будь-що. Спрацьовує перша гілка, що підійшла, тому <code>stop:prod</code> стоїть вище за <code>stop:*</code>. Склеїти два значення в одне (<code>$action:$env</code>) це зручний спосіб записати таблицю рішень без вкладених <code>if</code>. Гілка <code>*)</code> обов’язкова: інакше одруківка в аргументі мовчки не зробить нічого й поверне успіх.',
    },
    {
      id: 'sh-for', title: 'Резервні копії конфігурацій', minutes: 9,
      text: [
        'Напиши <code>~/backup.sh ЗВІДКИ КУДИ</code>, який у циклі обходить файли <code>*.conf</code>.',
        '1. Кожен непорожній файл копіюється як <code>назва.conf.РРРР-ММ-ДД.bak</code> із сьогоднішньою датою. Для <code>app.conf</code> сьогодні це <code>app.conf.2026-12-14.bak</code>.',
        '2. Порожні файли пропускаються.',
        '3. Останній рядок виводу: <code>copied=N skipped=M</code>. Якщо файлів немає зовсім, це <code>copied=0 skipped=0</code>, без помилок.',
      ],
      world: () => one({ '/etc/app/app.conf': 'port=8080\n', '/etc/app/db.conf': 'host=db\n', '/etc/app/empty.conf': '', '/etc/app/README': 'не чіпати\n', [`${H}/backup.sh`]: { t: '#!/bin/bash\n# backup.sh ЗВІДКИ КУДИ\n', m: 0o755 } }),
      check(w) {
        const a = run(w, 'mkdir -p "/c/s d" /c/out && cd "/c/s d" && echo 1 > "a b.conf" && echo 2 > n.conf && echo 3 > z.conf && touch e1.conf e2.conf && echo no > x.txt && chmod -R 777 /c', 'bash backup.sh "/c/s d" /c/out'), names = a.q('ls /c/out'), last = (r) => r.out.trim().split('\n').pop();
        const good = names === 'a b.conf.2026-12-14.bak\nn.conf.2026-12-14.bak\nz.conf.2026-12-14.bak' && a.q('cat "/c/out/a b.conf.2026-12-14.bak"') === '1', e = run(w, 'mkdir -p /e/in /e/out && chmod -R 777 /e', 'bash backup.sh /e/in /e/out'), t = run(w, 'mkdir -p /t/in /t/out && echo 1 > /t/in/a.conf && chmod -R 777 /t', 'sleep 200000; bash backup.sh /t/in /t/out');
        return [[good && a.q('cat "/c/s d/n.conf"') === '2', 'Копії мають правильні назви й вміст, оригінали на місці'], [good && last(a) === 'copied=3 skipped=2', 'Порожні пропущено, підсумок правильний'], [good && t.q('ls /t/out') === 'a.conf.2026-12-16.bak', 'Дата береться з годинника, а не вписана в скрипт'], [good && last(e) === 'copied=0 skipped=0' && !e.err && e.q('ls /e/out') === '', 'Порожня тека не дає помилок']];
      },
      hint: 'Цикл: <code>for f in "$1"/*.conf; do … done</code>. Чи файл непорожній, каже <code>[[ -s $f ]]</code>, назву без шляху дає <code>$(basename "$f")</code> або <code>${f##*/}</code>, дату <code>$(date +%F)</code>. Коли нічого не знайдено, шаблон лишається текстом: перевір <code>[[ -e $f ]] || continue</code> або ввімкни <code>shopt -s nullglob</code>.',
      solution: 'ls -l /etc/app\nvim backup.sh\n# вміст backup.sh:\n#!/bin/bash\nset -euo pipefail\nshopt -s nullglob\n\nsrc=$1\ndst=$2\ntoday=$(date +%F)\ncopied=0\nskipped=0\n\nmkdir -p "$dst"\nfor f in "$src"/*.conf; do\n  if [[ ! -s $f ]]; then\n    echo "пропускаю порожній: $f"\n    skipped=$((skipped + 1))\n    continue\n  fi\n  cp -- "$f" "$dst/${f##*/}.$today.bak"\n  copied=$((copied + 1))\ndone\n\necho "copied=$copied skipped=$skipped"\n# далі\nbash backup.sh /etc/app ~/backups\nls -l ~/backups',
      why: '<code>nullglob</code> перетворює шаблон без збігів на порожній список, тож цикл не виконається жодного разу. Без нього <code>f</code> дорівнювало б буквально <code>/etc/app/*.conf</code>. Лічильник збільшено через <code>x=$((x + 1))</code>, а не <code>((x++))</code>: друге повертає код 1, коли старе значення нуль, і <code>set -e</code> зупинить скрипт на рівному місці. Дату взято один раз перед циклом, щоб опівночі половина копій не отримала іншого дня.',
    },
    {
      id: 'sh-while', title: 'Цикл зупиняється на першому сервері', minutes: 11,
      text: [
        'Скрипт <code>~/fleet.sh ФАЙЛ</code> має обійти сервери зі списку, а перевіряє лише перший. Формат списку: <code>назва роль</code>, коментарі починаються з <code>#</code>.',
        '1. Скрипт обходить усі сервери, пропускає порожні рядки й коментарі, не губить останній рядок без кінця рядка.',
        '2. Для кожного друкує <code>назва роль OK</code> або <code>назва роль DOWN</code>, залежно від того, чи вдається <code>ssh назва uptime</code>.',
        '3. Останній рядок: <code>down: N</code>. Код виходу 1, якщо хоч один недоступний, інакше 0.',
      ],
      world: () => { const w = one({ [`${H}/hosts.txt`]: '# продакшен\nweb1 web\nweb2 web\n\nold1 legacy\ndb1 db', [`${H}/fleet.sh`]: { t: '#!/bin/bash\n# fleet.sh ФАЙЛ\ndown=0\n\ncat $1 | while read host role; do\n  if ssh $host uptime > /dev/null; then\n    echo "$host $role OK"\n  else\n    echo "$host $role DOWN"\n    down=$((down + 1))\n  fi\ndone\n\necho "down: $down"\n', m: 0o755 } }); [['web1', 11], ['web2', 12], ['db1', 13], ['old1', 14], ['cache1', 15]].forEach(([n, i]) => { w.hosts[n] = box(n, `10.20.1.${i}`, { down: n === 'old1' }); }); window.BOX.attach(w); ['web1', 'web2', 'db1', 'old1', 'cache1'].forEach((n) => window.SYS.boot(w.hosts[n])); return w; },
      check(w) {
        const go = (t, f) => { const x = fork(w); x.hosts.lab.fs['/tmp/l.txt'] = { t, m: 0o644, o: 'root', g: 'root', mt: NOW }; if (f) f(x); const r = sh(x, 'lab', 'bash fleet.sh /tmp/l.txt', { cwd: H }); return { L: r.out.trim().split('\n').map((s) => s.trim()), st: r.st }; };
        const a = go('cache1 cache\n# db9 no\n\n   \nweb2 web\nold1 legacy\nweb1 web'), b = go('web1 web\ndb1 db\n'), c = go('old1 legacy\nweb2 web\ncache1 x', (x) => { x.hosts.cache1.down = true; });
        const all = a.L.slice(0, 4).join() === 'cache1 cache OK,web2 web OK,old1 legacy DOWN,web1 web OK' && a.L.length === 5;
        return [[a.L.filter((l) => /(OK|DOWN)$/.test(l)).length > 1 && b.L.includes('db1 db OK'), 'Перевірено не лише перший сервер'], [all, 'Коментарі й порожні рядки пропущено, останній рядок на місці'], [all && a.L[4] === 'down: 1' && c.L.slice(-1)[0] === 'down: 2' && b.L.slice(-1)[0] === 'down: 0', 'Лічильник недоступних правильний'], [all && a.st === 1 && b.st === 0, 'Код виходу 1 за наявності недоступних, інакше 0']];
      },
      hint: 'Тут дві пастки. <code>ssh</code> читає той самий вхід, що й цикл, і з’їдає решту списку: додай <code>-n</code>. А <code>cat … | while</code> виконує цикл у підоболонці, тож <code>down</code> зовні лишається нулем: подай файл через <code>done &lt; "$1"</code>. Останній рядок урятує <code>while read -r host role || [[ -n $host ]]</code>.',
      solution: 'cat hosts.txt\nbash fleet.sh hosts.txt\nvim fleet.sh\n# вміст fleet.sh:\n#!/bin/bash\nset -uo pipefail\n\ndown=0\nwhile read -r host role || [[ -n $host ]]; do\n  [[ -z $host || $host == \\#* ]] && continue\n  if ssh -n -o ConnectTimeout=3 "$host" uptime > /dev/null 2>&1; then\n    echo "$host $role OK"\n  else\n    echo "$host $role DOWN"\n    down=$((down + 1))\n  fi\ndone < "$1"\n\necho "down: $down"\n(( down == 0 ))\n# далі\nbash fleet.sh hosts.txt; echo "код $?"',
      why: 'Це питання люблять на співбесідах, бо помилка не видна в коді. Усі команди всередині циклу успадковують його вхід, а <code>ssh</code> вхід читає. Так само поводяться <code>ffmpeg</code>, <code>mplayer</code>, іноді <code>kubectl exec -i</code>. Друга помилка тихіша: кожна частина конвеєра живе у своєму процесі, і зміни змінних зникають разом із ним. Останній рядок <code>(( down == 0 ))</code> робить результат порівняння кодом виходу всього скрипта.',
    },
    {
      id: 'sh-retry', title: 'Дочекатися служби після деплою', minutes: 10,
      text: [
        'Після деплою застосунок піднімається не одразу. Напиши <code>~/wait.sh URL СПРОБИ</code>.',
        '1. Скрипт питає адресу, доки не отримає код 200. Тоді друкує <code>ready</code> і повертає 0.',
        '2. Між спробами пауза, яка щоразу подвоюється: 1, 2, 4, 8 секунд.',
        '3. Коли спроби скінчилися, скрипт повертає 1. Після останньої невдалої спроби паузи не потрібно.',
        'Для проби: <code>http://localhost:8080/health</code> оживає з четвертого запиту. Час у симуляторі віртуальний, чекати не доведеться.',
      ],
      world: () => one({ [`${H}/wait.sh`]: { t: '#!/bin/bash\n# wait.sh URL СПРОБИ\n', m: 0o755 } }, { procs: [proc(812, 8080, 'flaky', { bad: 3 })] }),
      check(w) {
        const go = (bad, n) => { const x = fork(w), m = x.hosts.lab; m.procs = m.procs.filter((p) => p.pid !== 812); if (bad !== null) m.procs.push(proc(812, 8080, 'flaky', { bad })); m.calls = []; const r = sh(x, 'lab', `bash wait.sh http://localhost:8080/health ${n}`, { cwd: H }); return { ...r, n: m.calls.length, sl: (r.slept || []).map(Number).filter(Boolean).join() }; };
        const a = go(3, 6), b = go(9, 5), c = go(0, 4), d = go(null, 3), ok = a.st === 0 && /ready/.test(a.out) && a.n === 4;
        return [[ok && c.st === 0 && c.n === 1, 'Готовність помічено, зайвих запитів немає'], [ok && a.sl === '1,2,4', 'Паузи подвоюються: 1, 2, 4'], [ok && b.st === 1 && b.n === 5 && !/ready/.test(b.out), 'Після останньої спроби код 1'], [ok && b.sl === '1,2,4,8' && c.sl === '' && d.st === 1 && d.sl === '1,2', 'Немає зайвої паузи, відмова з’єднання теж рахується спробою']];
      },
      hint: '<code>curl -fsS -m 5 -o /dev/null "$url"</code> повертає ненульовий код і на 503, і на відмову з’єднання, тож його можна ставити просто в <code>if</code>. Лічильник: <code>for ((i = 1; i &lt;= max; i++))</code>. Паузу роби лише коли <code>i &lt; max</code>, а потім <code>delay=$((delay * 2))</code>.',
      solution: 'curl -i http://localhost:8080/health\nvim wait.sh\n# вміст wait.sh:\n#!/bin/bash\nset -uo pipefail\n\nretry() {\n  local max=$1 delay=1 i\n  shift\n  for ((i = 1; i <= max; i++)); do\n    if "$@"; then\n      return 0\n    fi\n    echo "спроба $i з $max невдала" >&2\n    if (( i < max )); then\n      sleep "$delay"\n      delay=$((delay * 2))\n    fi\n  done\n  return 1\n}\n\nurl=${1:?потрібна адреса}\nmax=${2:-5}\n\nif retry "$max" curl -fsS -m 5 -o /dev/null "$url"; then\n  echo "ready"\nelse\n  echo "не дочекалися: $url" >&2\n  exit 1\nfi\n# далі\nbash wait.sh http://localhost:8080/health 6; echo "код $?"',
      why: 'Функція <code>retry</code> приймає команду як аргументи й виконує її через <code>"$@"</code>: лапки зберігають межі між ними. Тепер її можна поставити перед будь-чим. Команда всередині <code>if</code> не зупинить скрипт навіть за <code>set -e</code>. Пауза, яка росте, дає службі час піднятися замість того, щоб добивати її запитами. Коли таких клієнтів багато, до паузи додають випадкову частку, інакше всі прийдуть одночасно. <code>-m 5</code> обов’язковий: без таймауту одна спроба може тривати хвилини.',
    },
    {
      id: 'sh-text', title: 'Хто отримує помилки', minutes: 9,
      text: [
        'Сервіс віддає 5xx, треба знати кому. Напиши <code>~/top5xx.sh ФАЙЛ [N]</code> для журналу nginx, приклад лежить у <code>~/access.log</code>.',
        '1. Скрипт друкує N адрес з найбільшою кількістю відповідей 5xx, по одній у рядку: <code>кількість адреса</code>, від більшої до меншої. Типове N дорівнює 3.',
        '2. Рахуються лише коди 500–599 з поля статусу. Число 500 трапляється й в інших місцях рядка.',
        '3. Для неіснуючого файлу скрипт пише помилку в stderr і повертає 1.',
      ],
      world: () => one({ [`${H}/access.log`]: LOG([['10.0.0.7', 502, 14], ['10.0.0.9', 500, 9], ['10.0.0.3', 503, 5], ['10.0.0.12', 504, 3], ['10.0.0.7', 200, 30], ['10.0.0.44', 200, 41], ['10.0.0.5', 404, 22]]), [`${H}/top5xx.sh`]: { t: '#!/bin/bash\n# top5xx.sh ФАЙЛ [N]\n', m: 0o755 } }),
      check(w) {
        const go = (rows, a) => { const x = fork(w); x.hosts.lab.fs['/tmp/a.log'] = { t: LOG(rows), m: 0o644, o: 'root', g: 'root', mt: NOW }; return sh(x, 'lab', `bash top5xx.sh ${a}`, { cwd: H }); }, L = (r) => r.out.trim().split('\n').map((l) => l.trim().split(/\s+/).join(' ')).join();
        const rows = [['172.16.0.9', 200, 60], ['172.16.0.8', 503, 12], ['172.16.0.1', 500, 7], ['172.16.0.2', 599, 10], ['172.16.0.3', 502, 2], ['172.16.0.4', 499, 33], ['172.16.0.1', 502, 4]], a = go(rows, '/tmp/a.log'), b = go(rows, '/tmp/a.log 2'), ok = L(a) === '12 172.16.0.8,11 172.16.0.1,10 172.16.0.2', n = go(rows, '/tmp/nope.log');
        return [[ok, 'Адреси та кількість правильні, порядок спадний'], [ok && L(b) === '12 172.16.0.8,11 172.16.0.1', 'Другий аргумент задає кількість рядків'], [ok && n.st === 1 && !!n.err.trim() && !n.out.trim(), 'Неіснуючий файл: помилка в stderr і код 1']];
      },
      hint: 'У цьому форматі статус це дев’яте поле, а адреса перше: <code>awk \'$9 ~ /^5[0-9][0-9]$/ {print $1}\'</code>. Далі звичний ланцюжок: <code>sort | uniq -c | sort -rn | head -n 3</code>.',
      solution: 'head -n 3 access.log\nawk \'{print $9}\' access.log | sort | uniq -c\nvim top5xx.sh\n# вміст top5xx.sh:\n#!/bin/bash\nset -uo pipefail\n\nfile=${1:-}\nn=${2:-3}\n\nif [[ ! -r $file ]]; then\n  echo "Не можу прочитати файл: \'$file\'" >&2\n  exit 1\nfi\n\nawk \'$9 >= 500 && $9 <= 599 {print $1}\' "$file" \\\n  | sort | uniq -c | sort -rn | head -n "$n" \\\n  | awk \'{print $1, $2}\'\n# далі\nbash top5xx.sh access.log\nbash top5xx.sh access.log 1',
      why: 'Ланцюжок <code>sort | uniq -c | sort -rn | head</code> варто знати напам’ять: він відповідає на питання «кого найбільше» для будь-якого списку. <code>uniq</code> бачить лише сусідні повтори, тому перший <code>sort</code> обов’язковий. <code>grep 500</code> тут збрехав би: 500 буває розміром відповіді чи частиною адреси. Те саме можна зробити самим awk із масивом: <code>{n[$1]++} END {for (ip in n) print n[ip], ip}</code>. На великих файлах це швидше, бо не треба сортувати всі рядки.',
    },
    {
      id: 'sh-safe', title: 'Деплой, який не лишає сміття', minutes: 14,
      text: [
        'Скрипт <code>~/deploy.sh ВЕРСІЯ</code> перемикає <code>/srv/app/current</code> на нову версію навіть тоді, коли перевірка не пройшла, і щоразу лишає теку в <code>/tmp</code>. Перепиши його: <code>deploy.sh [-n] -v ВЕРСІЯ</code>.',
        '1. Якщо версії немає або її <code>smoke.sh</code> повертає помилку, <code>current</code> не змінюється, а код виходу ненульовий.',
        '2. Успішний деплой: <code>/srv/app/releases/ВЕРСІЯ</code> містить файли версії, <code>current</code> вказує туди.',
        '3. Тимчасова тека зникає за будь-якого результату.',
        '4. <code>-n</code> показує, що було б зроблено, і нічого не змінює. Без <code>-v</code> або з невідомим ключем код 2.',
      ],
      world: () => one({ '/srv/artifacts/1.4/app.txt': 'app 1.4\n', '/srv/artifacts/1.4/smoke.sh': { t: '#!/bin/bash\ngrep -q app app.txt\n', m: 0o755 }, '/srv/artifacts/1.5/app.txt': 'app 1.5\n', '/srv/artifacts/1.5/smoke.sh': { t: '#!/bin/bash\ngrep -q app app.txt\n', m: 0o755 }, '/srv/artifacts/1.6/app.txt': 'зламано\n', '/srv/artifacts/1.6/smoke.sh': { t: '#!/bin/bash\ngrep -q app app.txt\n', m: 0o755 }, '/srv/app': { d: 1, m: 0o777 }, '/srv/app/releases': { d: 1, m: 0o777 }, '/srv/app/releases/1.4': { d: 1, m: 0o777 }, '/srv/app/releases/1.4/app.txt': 'app 1.4\n', '/srv/app/current': { l: '/srv/app/releases/1.4', m: 0o777, o: 'engineer', g: 'engineer' }, [`${H}/deploy.sh`]: { t: '#!/bin/bash\n# deploy.sh ВЕРСІЯ\n\ntmp=$(mktemp -d)\ncp -r /srv/artifacts/$1/* $tmp\ncd $tmp\n./smoke.sh\nmkdir -p /srv/app/releases/$1\ncp -r $tmp/* /srv/app/releases/$1/\nln -sfn /srv/app/releases/$1 /srv/app/current\necho "deployed $1"\n', m: 0o755 } }),
      check(w) {
        const go = (a, p) => { const r = run(w, `find /tmp -mindepth 1 -delete; rm -rf /srv/app/releases; mkdir -p /srv/app/releases/1.4; ln -sfn /srv/app/releases/1.4 /srv/app/current; chown -R engineer:engineer /srv/app; mkdir -p /srv/artifacts/2.0 && echo 'app 2.0' > /srv/artifacts/2.0/app.txt && cp /srv/artifacts/1.4/smoke.sh /srv/artifacts/2.0/;${p || ''}`, `bash deploy.sh ${a}`); r.cur = r.q('readlink -f /srv/app/current'); r.tmp = r.q('ls -A /tmp'); r.rel = r.q('ls /srv/app/releases'); return r; };
        const good = go('-v 2.0'), good5 = go('-v 1.5'), bad = go('-v 1.6'), none = go('-v 9.9'), dry = [go('-n -v 2.0'), go('-v 1.5 -n')], use = [go(''), go('-n'), go('-z -v 1.5')], ok = good.st === 0 && good.cur.endsWith('/2.0') && good.q('cat /srv/app/current/app.txt') === 'app 2.0' && good5.cur.endsWith('/1.5');
        const same = (r) => r.cur.endsWith('/1.4');
        return [[ok, 'Успішний деплой перемикає current'], [ok && same(bad) && bad.st !== 0 && same(none) && none.st !== 0, 'Невдала перевірка чи відсутня версія нічого не перемикає'], [ok && [good, bad, none].every((r) => r.tmp === ''), 'У /tmp нічого не лишається'], [ok && dry.every((r) => r.st === 0 && r.out.trim() && r.rel === '1.4' && same(r) && r.tmp === ''), '-n лише показує план'], [ok && use.every((r) => r.st === 2 && same(r)), 'Помилка в аргументах дає код 2']];
      },
      hint: 'Почни з <code>set -euo pipefail</code>. Прибирання: <code>trap \'rm -rf "$tmp"\' EXIT</code> одразу після <code>mktemp</code>. Ключі розбирає <code>while getopts ":nv:" opt; do case $opt in … esac done</code>: двокрапка після <code>v</code> означає, що ключ має значення. Перевірку запускай у дужках <code>( cd "$tmp" &amp;&amp; ./smoke.sh )</code>.',
      solution: 'cat deploy.sh\nvim deploy.sh\n# вміст deploy.sh:\n#!/bin/bash\nset -euo pipefail\n\nusage() { echo "Використання: $0 [-n] -v ВЕРСІЯ" >&2; exit 2; }\n\ndry=false\nversion=""\nwhile getopts ":nv:" opt; do\n  case $opt in\n    n) dry=true ;;\n    v) version=$OPTARG ;;\n    *) usage ;;\n  esac\ndone\n[[ -n $version ]] || usage\n\nsrc=/srv/artifacts/$version\ndst=/srv/app/releases/$version\n\nif [[ ! -d $src ]]; then\n  echo "Немає версії $version" >&2\n  exit 1\nfi\n\nif $dry; then\n  echo "Було б: перевірити $src, скопіювати в $dst, перемкнути current"\n  exit 0\nfi\n\ntmp=$(mktemp -d)\ntrap \'rm -rf "$tmp"\' EXIT\n\ncp -r "$src"/. "$tmp"/\nif ! ( cd "$tmp" && ./smoke.sh ); then\n  echo "Перевірка $version не пройшла, current без змін" >&2\n  exit 1\nfi\n\nmkdir -p "$dst"\ncp -r "$tmp"/. "$dst"/\nln -sfn "$dst" /srv/app/current\necho "deployed $version"\n# далі\nbash deploy.sh -n -v 1.5\nbash deploy.sh -v 1.6; echo "код $?"\nreadlink /srv/app/current\nbash deploy.sh -v 1.5\nreadlink /srv/app/current\nls -A /tmp',
      why: 'Без <code>set -e</code> bash після помилки йде далі, тож невдала перевірка нічого не зупиняла. <code>trap … EXIT</code> спрацьовує за будь-якого завершення: успіху, помилки чи Ctrl+C. Лише <code>kill -9</code> він не переживе. Версія лежить у власній теці, а <code>current</code> це посилання, тож відкат це одна команда. Точніше кажучи, <code>ln -sfn</code> спершу видаляє старе посилання, і на мить його немає. Де це важить, створюють нове поруч і перейменовують: <code>ln -s … tmp &amp;&amp; mv -T tmp current</code>.',
    },
    {
      id: 'sh-report', title: 'Підсумок: звіт про стан сервісів', minutes: 15,
      text: [
        'Завдання, схоже на співбесіду: збери все вивчене. Список у <code>~/services.txt</code> має рядки <code>назва адреса критичність</code>. Напиши <code>~/report.sh [-q] ФАЙЛ</code>.',
        '1. Для кожного сервісу друкується <code>назва КОД</code>, наприклад <code>shop 200</code>. Коли з’єднання немає, код <code>000</code>.',
        '2. Справним вважається код 2xx або 3xx. З ключем <code>-q</code> справні не друкуються.',
        '3. Далі йде підсумок: <code>ok=N fail=M</code>.',
        '4. Код виходу: 0, коли все справне; 2, коли впав хоч один сервіс із критичністю <code>high</code>; 1, коли впали лише інші.',
      ],
      world: () => one({ [`${H}/services.txt`]: '# назва адреса критичність\nshop http://localhost:8080/ high\nsearch http://localhost:8080/search low\ndocs http://localhost:8080/docs low\nmetrics http://localhost:9999/ low\n', [`${H}/report.sh`]: { t: '#!/bin/bash\n# report.sh [-q] ФАЙЛ\n', m: 0o755 } }, { procs: [proc(812, 8080, 'web', { paths: PATHS })] }),
      check(w) {
        const go = (rows, q) => { const x = fork(w); x.hosts.lab.fs['/tmp/s.txt'] = { t: `# список\n\n${rows.map(([n, p, c]) => `${n} http://localhost:${p} ${c}`).join('\n')}\n`, m: 0o644, o: 'root', g: 'root', mt: NOW }; const r = sh(x, 'lab', `bash report.sh ${q ? '-q ' : ''}/tmp/s.txt`, { cwd: H }); return `${r.out.trim().split('\n').map((l) => l.trim().split(/\s+/).join(' ')).join('|')}#${r.st}`; };
        const A = [['a', '8080/', 'high'], ['b', '8080/moved', 'low'], ['c', '8080/search', 'low'], ['d', '7777/', 'low'], ['e', '8080/none', 'low']], a = go(A), ok = a === 'a 200|b 301|c 503|d 000|e 404|ok=2 fail=3#1';
        return [[a.startsWith('a 200|b 301|c 503|d 000|e 404'), 'Коди всіх сервісів правильні, відмова дає 000'], [ok && go(A.slice(0, 2)) === 'a 200|b 301|ok=2 fail=0#0', 'Підсумок рахує справні й несправні'], [ok && go(A, true) === 'c 503|d 000|e 404|ok=2 fail=3#1' && go(A.slice(0, 2), true) === 'ok=2 fail=0#0', '-q ховає справні, але рахує їх'], [ok && go([['x', '8080/search', 'high'], ['y', '7777/', 'low'], ['z', '8080/', 'low']]) === 'x 503|y 000|z 200|ok=1 fail=2#2', 'Критичний сервіс дає код 2, навіть якщо він не останній']];
      },
      hint: 'Код дає <code>curl -s -o /dev/null -m 5 -w \'%{http_code}\' "$url"</code>, і без з’єднання він сам друкує 000. Додай <code>|| true</code>, якщо ввімкнено <code>set -e</code>. Справність зручно перевірити через <code>case $code in 2??|3??)</code>. Найгірший стан тримай в окремій змінній і не зменшуй її.',
      solution: 'cat services.txt\nvim report.sh\n# вміст report.sh:\n#!/bin/bash\nset -euo pipefail\n\nquiet=false\nif [[ ${1:-} == -q ]]; then\n  quiet=true\n  shift\nfi\nfile=${1:?потрібен файл зі списком}\n\nok=0 fail=0 worst=0\n\nwhile read -r name url level || [[ -n $name ]]; do\n  [[ -z $name || $name == \\#* ]] && continue\n  code=$(curl -s -o /dev/null -m 5 -w \'%{http_code}\' "$url" || true)\n  case $code in\n    2??|3??)\n      ok=$((ok + 1))\n      $quiet || echo "$name $code"\n      ;;\n    *)\n      fail=$((fail + 1))\n      echo "$name $code"\n      if [[ $level == high ]]; then\n        worst=2\n      elif (( worst < 1 )); then\n        worst=1\n      fi\n      ;;\n  esac\ndone < "$file"\n\necho "ok=$ok fail=$fail"\nexit "$worst"\n# далі\nbash report.sh services.txt; echo "код $?"\nbash report.sh -q services.txt',
      why: 'Тут є все, про що зазвичай питають: цикл по файлу, <code>case</code>, умова, лічильники, ключ і осмислений код виходу. Змінна <code>worst</code> лише росте, тому порядок сервісів не впливає на результат. На співбесіді говори вголос про те, чого скрипт не вміє: він питає по черзі, тож десять сервісів по п’ять секунд це майже хвилина. Далі це або <code>xargs -P</code>, або Python, або справжній моніторинг.',
    },
  );
  function LOG(rows) { const out = []; let i = 0, left = rows.map((r) => [...r]); while (left.length) { left.forEach((r) => { out.push(`${r[0]} - - [14/Dec/2026:10:${String(10 + (i % 10)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')} +0000] "GET /item/${500 + (i % 7)} HTTP/1.1" ${r[1]} ${i % 3 ? 1532 : 500} "-" "curl/8.5"`); i++; r[2]--; }); left = left.filter((r) => r[2] > 0); } return `${out.join('\n')}\n`; }
})();
