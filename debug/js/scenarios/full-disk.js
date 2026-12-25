/*
 * Сценарій: «Диск заповнений о 3-й ночі»
 *
 * Що зламано насправді: нічний cron-скрипт видалив великий access.log через rm, але процес
 * gateway далі тримає цей файл відкритим і пише в нього. Імені у файлу вже немає, тож du його
 * не бачить, а місце зайняте: 25 ГБ із 40.
 *
 * Полагодити можна так:
 *   - systemctl reload gateway / kill -USR1 1482    (правильно: gateway перевідкриває журнал)
 *   - systemctl restart gateway                     (працює, але з короткою перервою)
 *   - truncate -s 0 /proc/1482/fd/7                 (звільняє місце, але файл далі без імені)
 * Видалення резервних копій лише ненадовго відкладає проблему.
 */
(function () {
  const TOTAL = 40, SYSTEM = 6.7, LIMIT = 90;
  const initialState = () => ({ root: false, pid: 1482, ghost: 25, journal: 1.2, docker: 3.1, backups: 4, log: 0, fixKind: null, extraPenalty: 0, cron: true });
  const used = (s) => SYSTEM + s.ghost + s.journal + s.docker + s.backups + s.log;
  const pct = (s) => Math.min(100, Math.round((used(s) / TOTAL) * 100));
  const isBroken = (s) => pct(s) >= LIMIT || s.ghost > 1;
  const full = (s) => used(s) >= TOTAL - 0.05;
  const res = (out, extra = {}) => ({ out, ...extra });
  const G = (n) => (n >= 1 ? `${Number(n.toFixed(1))}G` : n >= 0.001 ? `${Math.round(n * 1000)}M` : '0');
  const pad = (x, n) => String(x).padEnd(n);
  const denied = (what) => res(`{r}${what}: Permission denied{/} {d}(потрібен sudo){/}`);
  const SCRIPT = ['#!/bin/sh', '# Місця мало, прибираємо великі журнали', 'find /var/log/gateway -name "*.log" -size +20G -exec {b}rm -f{/} {} \\;', 'logger -t cleanup "done"'];

  function release(s, kind) {
    s.ghost = 0; s.log = 0.002;
    if (!s.fixKind) s.fixKind = kind;
  }

  const dirs = (s) => ({
    '/': [['/var', s.journal + s.docker + s.backups + s.log + 1.1], ['/usr', 4.2], ['/opt', 0.9], ['/home', 0.3], ['/boot', 0.2]],
    '/var': [['/var/backups', s.backups], ['/var/lib', s.docker + 0.7], ['/var/log', s.journal + s.log + 0.1], ['/var/cache', 0.3]],
    '/var/lib': [['/var/lib/docker', s.docker], ['/var/lib/apt', 0.4], ['/var/lib/dpkg', 0.3]],
    '/var/log': [['/var/log/journal', s.journal], ['/var/log/gateway', s.log], ['/var/log/apt', 0.05], ['/var/log/syslog', 0.05]],
    '/var/backups': [['/var/backups/shop-2026-11-20.sql.gz', s.backups / 2], ['/var/backups/shop-2026-11-27.sql.gz', s.backups / 2]],
  });

  function ls(path, s) {
    const p = path.replace(/\/\*?$/, '') || '/';
    if (/^\/proc\/\d+\/fd$/.test(p)) {
      if (!s.root) return denied(`ls: cannot open directory '${p}'`);
      if (!p.includes(`/${s.pid}/`)) return res(`{r}ls: cannot access '${p}': No such file or directory{/}`);
      return res(['0 -> /dev/null', '1 -> socket:[20811]', '6 -> socket:[20815]', s.ghost || s.fixKind === 'truncate' ? "{b}7 -> '/var/log/gateway/access.log (deleted)'{/}" : '7 -> /var/log/gateway/access.log'].join('\n'), { clue: s.ghost ? 'ghost' : null });
    }
    const files = {
      '/var/log/gateway': s.log || s.fixKind === 'truncate' ? (s.fixKind === 'truncate' ? '-rw-r--r-- 1 gateway gateway  14K Nov 28 02:00 error.log' : '-rw-r--r-- 1 gateway gateway 2.1M Nov 28 03:14 access.log\n-rw-r--r-- 1 gateway gateway  14K Nov 28 02:00 error.log') : '-rw-r--r-- 1 gateway gateway  14K Nov 28 02:00 error.log\n{d}# access.log немає, хоча gateway мав би його писати{/}',
      '/var/backups': s.backups ? '-rw-r--r-- 1 root root 2.0G Nov 20 01:30 shop-2026-11-20.sql.gz\n-rw-r--r-- 1 root root 2.0G Nov 27 01:30 shop-2026-11-27.sql.gz' : '',
      '/etc/cron.d': 'cleanup-logs\ne2scrub_all', '/opt/scripts': 'cleanup-logs.sh', '/etc/logrotate.d': 'apt\nrsyslog\n{d}# для gateway правила немає{/}',
      '/': 'boot  etc  home  opt  proc  root  usr  var', '/var': 'backups  cache  lib  log', '/var/log': 'apt  gateway  journal  syslog', '/var/lib': 'apt  docker  dpkg', '/home': 'oncall',
    };
    if (files[p] === undefined) return res(`{r}ls: cannot access '${p}': No such file or directory{/}`);
    return res(files[p], { clue: p === '/var/log/gateway' && s.ghost ? 'noLog' : null });
  }

  function du(c, s) {
    const target = (c.match(/ (\/[^\s*]*)\/?\*?/) || [, '/var'])[1].replace(/(.)\/$/, '$1');
    const d = dirs(s);
    if (!d[target]) { const hit = Object.values(d).flat().find((x) => x[0] === target); return hit ? res(`${G(hit[1])}\t${target}`) : res(`{r}du: cannot access '${target}': No such file or directory{/}`); }
    const sum = (list) => list.reduce((a, x) => a + x[1], 0);
    const total = `${G(sum(d[target]) + (target === '/' ? 0 : 0))}\t${target}`;
    const many = /\*|--max-depth|-d ?1|-\w*a/.test(c);
    return res([...(many ? d[target].map(([n, v]) => `${G(v)}\t${n}`) : []), ...(/\*/.test(c) ? [] : [total])].join('\n'), { clue: target === '/' && s.ghost ? 'mismatch' : null });
  }

  function lsof(s) {
    if (!s.root) return res('COMMAND  PID  USER  FD  TYPE  SIZE/OFF  NLINK  NAME\n{y}lsof: WARNING: без root видно лише власні процеси{/} {d}(потрібен sudo){/}');
    const row = s.ghost ? `gateway  ${s.pid} gateway  7w  REG  {b}${Math.round(s.ghost * 1e9)}{/}  0  /var/log/gateway/access.log {b}(deleted){/}` : s.fixKind === 'truncate' ? `gateway  ${s.pid} gateway  7w  REG  18231  0  /var/log/gateway/access.log (deleted)` : '';
    return res(['COMMAND   PID USER     FD  TYPE  SIZE/OFF  NLINK  NAME', row].filter(Boolean).join('\n') + (row ? '' : '\n{d}# видалених відкритих файлів немає{/}'), { clue: s.ghost ? 'ghost' : null });
  }

  function run(raw, s) {
    let c = raw.trim().replace(/\s+/g, ' ');
    const was = s.root;
    if (/^sudo (-i|-s|su|bash)$/.test(c)) { s.root = true; return res(''); }
    if (/^(exit|logout)$/.test(c)) { if (s.root) { s.root = false; return res('logout'); } return res('{d}Не йди, інцидент ще триває.{/}'); }
    const m = c.match(/^sudo (.+)$/);
    if (m) {
      // «sudo echo > файл»: перенаправлення робить оболонка без прав root, як і насправді
      if (!was && />/.test(m[1]) && !/^(sh|bash) -c/.test(m[1])) return denied('bash: ' + (m[1].match(/>+\s*(\S+)/) || [])[1]);
      s.root = true;
      try { return cmd(m[1], s); } finally { s.root = was; }
    }
    return cmd(c, s);
  }

  function cmd(input, s) {
    let m;
    const c = input.replace(/^(?:sh|bash) -c (["'])(.*)\1$/, '$2');
    if (c === 'whoami') return res(s.root ? 'root' : 'oncall');
    if (/^(cd|pwd)\b/.test(c)) return res('{d}Симулятор працює з повними шляхами, cd не потрібен.{/}');
    if (/^ssh\b/.test(c)) return res('{d}Ти вже на потрібному сервері: web-01.{/}');
    if (/^kubectl\b/.test(c)) return res('{d}Це звичайний сервер без Kubernetes.{/}');

    if (/^df\b/.test(c)) {
      if (/-\w*i/.test(c)) return res('Filesystem      Inodes  IUsed   IFree IUse% Mounted on\n/dev/vda1      2621440 211034 2410406    {g}9%{/} /', { clue: 'inodes' });
      const u = Math.min(TOTAL, used(s)), p = pct(s);
      return res(`Filesystem      Size  Used Avail Use% Mounted on\n/dev/vda1        40G  ${pad(G(u), 5)} ${pad(G(Math.max(0, TOTAL - u)), 5)} ${p >= LIMIT ? '{r}' : '{g}'}${p}%{/} /\ntmpfs           2.0G  1.1M  2.0G   1% /run`, { clue: p >= 99 ? 'full' : null });
    }
    if (/^(du|ncdu)\b/.test(c)) return du(c, s);
    if (/^lsof\b/.test(c)) return lsof(s);
    if (/^ls\b/.test(c)) return ls((c.split(' ').slice(1).find((x) => !x.startsWith('-')) || '/home'), s);
    if (/^find\b/.test(c)) {
      if (/\/proc/.test(c)) return ls(`/proc/${s.pid}/fd`, s);
      return res([...(s.backups ? ['/var/backups/shop-2026-11-20.sql.gz', '/var/backups/shop-2026-11-27.sql.gz'] : []), ...(/\+(1|500)[GM]/.test(c) ? [] : ['/var/lib/docker/overlay2/…/layer.tar'])].join('\n') || '{d}(нічого не знайдено){/}', { clue: s.ghost ? 'mismatch' : null });
    }
    if ((m = c.match(/^(?:cat|less|more|head|tail)(?: -\w+)*(?: \d+)? (\S+)/))) {
      const f = m[1];
      if (/cron\.d\/cleanup/.test(f)) return res('# m h dom mon dow user command\n0 2 * * * root /opt/scripts/cleanup-logs.sh', { clue: 'cron' });
      if (/cleanup-logs\.sh/.test(f)) return res(SCRIPT.join('\n'), { clue: 'cron' });
      if (/error\.log/.test(f)) return res('02:58:41 write access.log: {r}no space left on device{/}\n02:58:41 cannot store upload: {r}no space left on device{/}', { clue: 'nospace' });
      if (/syslog/.test(f)) return res('Nov 28 02:00:01 web-01 CRON[9120]: (root) CMD (/opt/scripts/cleanup-logs.sh)\nNov 28 02:00:02 web-01 cleanup: {b}done{/}\nNov 28 02:58:40 web-01 gateway[1482]: no space left on device', { clue: 'cron' });
      if (/access\.log/.test(f)) return s.log ? res('10.0.3.4 - GET /cart 200\n10.0.3.9 - GET / 200') : res(`{r}cat: ${f}: No such file or directory{/}`, { clue: 'noLog' });
      if (/gateway\.service/.test(f)) return res('[Service]\nUser=gateway\nExecStart=/usr/local/bin/gateway\n{b}ExecReload=/bin/kill -USR1 $MAINPID{/}   {d}# перевідкрити журнали{/}\nRestart=always', { clue: 'reload' });
      return res(`{r}cat: ${f}: No such file or directory{/}`);
    }
    if (/^crontab\b/.test(c)) return res('no crontab for ' + (s.root ? 'root' : 'oncall') + '\n{d}# системні завдання лежать у /etc/cron.d{/}');
    if (/^(ps|pgrep|pidof)\b/.test(c)) return res(`USER       PID %CPU %MEM COMMAND\nroot         1  0.0  0.3 /sbin/init\ngateway   ${s.pid} 11.4  6.2 /usr/local/bin/gateway\nroot       902  0.4  1.9 /usr/bin/dockerd`);
    if (/^(top|htop|uptime|free|vmstat)\b/.test(c)) return res('load average: 0.61, 0.58, 0.55\nMem: 7.8G total, 3.1G used, 4.2G available\n{d}# процесора й пам’яті вистачає{/}', { clue: 'calm' });
    if (/^docker\b/.test(c)) {
      if (/prune|rmi/.test(c)) { if (!s.root) return denied('docker'); const f = s.docker - 1.6; s.docker = 1.6; return res(`Total reclaimed space: ${f > 0 ? G(f) : '0B'}\n{d}# трохи легше, але журнал швидко з’їсть і це{/}`, { changed: true }); }
      return res(`TYPE       TOTAL  ACTIVE  SIZE   RECLAIMABLE\nImages     7      3       ${pad(G(s.docker), 6)} ${G(s.docker - 1.6)}`);
    }
    if (/^journalctl\b/.test(c)) {
      if (/--vacuum/.test(c)) { if (!s.root) return denied('journalctl'); const f = s.journal - 0.2; s.journal = 0.2; return res(`Vacuuming done, freed ${f > 0 ? G(f) : '0B'} of archived journals.`, { changed: true }); }
      if (/--disk-usage/.test(c)) return res(`Archived and active journals take up ${G(s.journal)} in the file system.`);
      return res(`Nov 28 02:00:01 web-01 CRON[9120]: (root) CMD (/opt/scripts/cleanup-logs.sh)\nNov 28 02:58:41 web-01 gateway[1482]: write /var/log/gateway/access.log: {r}no space left on device{/}${s.fixKind ? `\nNov 28 03:09:12 web-01 gateway[${s.pid}]: ${s.fixKind === 'reload' ? 'SIGUSR1: log files reopened' : 'writing resumed'}` : ''}`, { clue: 'nospace' });
    }
    if ((m = c.match(/^(?:systemctl|service) (?:(status|reload|restart|stop|start|cat|show) )?(\S+?)(?:\.service)?(?: (status|reload|restart|stop|start))?$/))) {
      const verb = m[1] || m[3];
      if (m[2] !== 'gateway') return res(`{d}Служба ${m[2]} працює нормально, вона тут ні до чого.{/}`);
      if (verb === 'cat' || verb === 'show') return cmd('cat /etc/systemd/system/gateway.service', s);
      if (verb === 'status') return res(`● gateway.service - Shop gateway\n     Loaded: loaded (/etc/systemd/system/gateway.service; enabled)\n     Active: {g}active (running){/} ${s.fixKind === 'restart' ? 'щойно' : 'since Mon 2026-11-02'}\n    Process: ExecReload=/bin/kill -USR1 $MAINPID\n   Main PID: ${s.pid} (gateway)${full(s) ? '\n   {r}write access.log: no space left on device{/}' : ''}`, { clue: 'reload' });
      if (!s.root) return denied(`Failed to ${verb} gateway.service`);
      if (verb === 'reload') { if (s.ghost || s.fixKind === 'truncate') { const had = s.ghost; release(s, 'reload'); return res(had ? '{d}# gateway перевідкрив журнал, старий файл нарешті звільнено{/}' : '{d}# gateway знову пише у звичайний access.log{/}', { changed: true }); } return res(''); }
      if (verb === 'restart') { s.pid = 9874; release(s, 'restart'); return res('{d}# gateway перезапущено, магазин не відповідав близько 4 секунд{/}', { changed: true }); }
      if (verb === 'stop') return res('{y}Зупиняти магазин повністю? Краще reload або restart.{/}');
      return res('');
    }
    if (/^systemctl list-units|^systemctl$/.test(c)) return res('gateway.service   running\ndocker.service    running\ncron.service      running');
    if ((m = c.match(/^(?:kill|pkill|killall)\b(.*)$/))) {
      if (!new RegExp(`\\b${s.pid}\\b|gateway`).test(m[1])) return res('{r}kill: (процес не знайдено){/}');
      if (!s.root) return res('{r}kill: Operation not permitted{/} {d}(потрібен sudo){/}');
      if (/USR1|-10\b/.test(m[1])) return cmd('systemctl reload gateway', s);
      s.pid = 9874; release(s, 'kill');
      return res('{y}# процес убито, systemd запустив його знову. Частина запитів обірвалась на середині.{/}', { changed: true });
    }
    if ((m = c.match(/^truncate\b.*?(\S+)$/) || c.match(/^(?::|true|echo(?: -n)?(?: ""| '')?|cat \/dev\/null)? ?>\s*(\S+)$/))) {
      const f = m[1];
      if (f === `/proc/${s.pid}/fd/7`) {
        if (!s.root) return denied('bash: ' + f);
        if (!s.ghost) return res('');
        s.ghost = 0; if (!s.fixKind) s.fixKind = 'truncate';
        return res('{d}# файл обрізано до нуля, gateway навіть не помітив{/}', { changed: true });
      }
      if (/^\/proc/.test(f)) return res(`{r}bash: ${f}: No such file or directory{/}`);
      if (/access\.log/.test(f)) return res(s.root ? '{y}Створено новий порожній access.log. Але gateway пише не в нього, а у старий видалений файл: місця не додалось.{/}' : `{r}bash: ${f}: Permission denied{/}`, { clue: s.root && s.ghost ? 'ghostHint' : null });
      return res(`{r}${f}: Permission denied{/}`);
    }
    if ((m = c.match(/^rm\b(.*)$/))) {
      if (/backups/.test(m[1])) {
        if (!s.root) return denied('rm: cannot remove');
        if (!s.backups) return res('{r}rm: No such file or directory{/}');
        s.backups = 0; s.extraPenalty += 200;
        return res('{r}# Резервні копії бази видалено назавжди.{/}\n{y}# Звільнилося 4 ГБ, магазин ненадовго ожив, але журнал росте далі.{/}', { changed: true });
      }
      if (/cron\.d\/cleanup|cleanup-logs/.test(m[1])) { if (!s.root) return denied('rm: cannot remove'); s.cron = false; return res('{d}# скрипт більше не запуститься. Але вже зайняте місце він не поверне.{/}'); }
      if (/ -\w*r\w* \/( |\*|$)/.test(m[1] + ' ')) return res('{y}Ні. Просто ні. 🙂{/}');
      if (/^\s*(-\w+ )*\/var\/log/.test(m[1])) return res('{y}Обережно: саме видалення журналу, у який ще пишуть, і створило цю проблему. Тут більше нічого великого немає.{/}');
      return res('{y}Не вгадуй, що видаляти: спершу знайди, куди поділося місце.{/}');
    }
    if (/^(apt|apt-get) .*(clean|autoremove)/.test(c)) return s.root ? res('Freed 212 MB.\n{d}# це крапля в морі{/}') : denied('E: Could not open lock file');
    if (/^logrotate\b/.test(c)) return res('{d}Правила для gateway немає. Гарна думка для висновків, але зараз не допоможе.{/}');
    if (/^curl\b/.test(c)) return res(full(s) ? 'HTTP/1.1 {r}500 Internal Server Error{/}\n{"error":"cannot create temp file: {b}no space left on device{/}"}' : 'HTTP/1.1 {g}200 OK{/}\n{"status":"ok"}', { clue: full(s) ? 'nospace' : null });
    if (/^(touch|mkdir|echo .+>|dd)\b/.test(c)) return res(full(s) ? '{r}No space left on device{/}' : '', { clue: full(s) ? 'nospace' : null });
    if (/^(mount|lsblk|fdisk|resize2fs|growpart)\b/.test(c)) return res('NAME    SIZE TYPE MOUNTPOINT\nvda      40G disk\n└─vda1   40G part /\n{d}# збільшити диск можна вранці, але спершу з’ясуй, що його з’їло{/}');
    if (/^reboot|^shutdown/.test(c)) return res('{y}Перезавантаження звільнило б місце, але поклало б магазин на кілька хвилин. Є спосіб кращий.{/}');
    if (/^(vim?|nano|sed)\b/.test(c)) return res('{d}Файли тут редагувати не потрібно. Скрипт виправиш уранці через pull request.{/}');
    return null;
  }

  window.SCENARIOS = window.SCENARIOS || {};
  window.SCENARIOS['full-disk'] = {
    id: 'full-disk', title: 'Диск заповнений о 3-й ночі', difficulty: 'Легкий', tags: ['Linux', 'Файли', 'Процеси'],
    clockStart: '2026-11-28T03:02:00', pipes: true,
    prompt: (s) => (s.root ? 'root@web-01:~#' : 'oncall@web-01:~$'), termTitle: 'oncall@web-01',
    intro: { connected: 'Підключено до сервера web-01. Права root доступні через sudo.', examples: ['df -h', 'sudo du -sh /var/*'], noFiles: 'Вкажи повний шлях, наприклад ls -l /var/log', noSsh: 'Формат: sudo <команда> або sudo -i' },
    messages: { goal: 'Звільнити місце і повернути магазин', fixed: 'Місце звільнилося, магазин знову приймає запити.', broken: 'Диск знову переповнений.' },
    chart: {
      title: 'Заповнення диска /, web-01', legend: 'останні 30 хв · пунктир = 02:58', marker: 25, limit: LIMIT,
      seed: (i) => Math.min(100, 88 + i * 0.48 + Math.random() * 0.3),
      next: (s, last) => (s.ghost ? Math.min(100, Math.max(pct(s), last) + 0.1) : pct(s) + Math.random() * 0.4),
    },
    penalty: { restart: 50, truncate: 50, kill: 150 },
    briefing: {
      alert: 'web-01: диск / заповнений на 100%', source: 'Prometheus · severity: critical',
      story: [
        'Субота, 03:02. Телефон на тумбочці не вгаває.',
        'На сервері <code>web-01</code> закінчилося місце, і магазин відповідає <b>500</b> на кожен запит.',
        'Диск на 40 ГБ. Удень було зайнято близько половини. І найдивніше: якщо скласти розмір усіх файлів, виходить <b>значно менше</b>.',
        'Знайди, куди поділося місце, і звільни його. Бажано так, щоб уранці не довелося вибачатися.',
      ],
    },
    architecture: [
      { id: 'users', label: 'Користувачі', sub: 'магазин', cmd: 'curl -i http://localhost:8080/healthz' },
      { id: 'app', label: 'gateway', sub: 'служба systemd', cmd: 'systemctl status gateway' },
      { id: 'disk', label: 'Диск /', sub: '40 ГБ', cmd: 'df -h' },
      { id: 'files', label: 'Файли', sub: '/var, /usr, …', cmd: 'sudo du -xh --max-depth=1 / | sort -h' },
      { id: 'cron', label: 'Нічні завдання', sub: 'cron', cmd: 'cat /etc/cron.d/cleanup-logs' },
    ],
    nodeStatus: (s) => ({ users: full(s) ? ['bad', '500'] : ['ok', '200'], app: full(s) ? ['warn', 'не може писати'] : ['ok', 'OK'], disk: isBroken(s) ? ['bad', `${pct(s)}%`] : ['ok', `${pct(s)}%`], files: ['ok', G(used(s) - s.ghost)], cron: ['ok', 'виконано'] }),
    clues: {
      full: 'Диск <code>/</code> заповнений на <b>100%</b>.',
      nospace: 'Магазин падає, бо не може записати файл: <b>no space left on device</b>.',
      mismatch: 'Усі видимі файли разом займають лише <b>близько 15 ГБ</b> із 40.',
      noLog: 'gateway мав би писати <b>access.log</b>, але такого файлу немає.',
      ghost: 'Процес gateway тримає відкритим <b>видалений</b> access.log на 25 ГБ.',
      ghostHint: 'gateway пише не за назвою файлу, а у вже відкритий файл.',
      cron: 'О 02:00 cron-скрипт <b>видалив журнал через rm</b>, не попередивши gateway.',
      reload: 'gateway вміє перевідкривати журнали: <code>systemctl reload</code> надсилає йому <b>SIGUSR1</b>.',
      inodes: 'Inode вистачає: справа не в кількості файлів.',
      calm: 'Процесор і пам’ять спокійні.',
    },
    keyClues: ['full', 'mismatch', 'ghost', 'cron', 'reload'],
    hints: [
      'Порівняй два числа: скільки зайнято за <code>df -h</code> і скільки набирається за <code>sudo du -xh --max-depth=1 /</code>. Куди поділася різниця?',
      'Файл без імені існує, доки його тримає відкритим якийсь процес. Такі файли показує <code>sudo lsof +L1</code>.',
      'gateway досі пише у видалений access.log. Попроси його перевідкрити журнали, без перерви в роботі: <code>sudo systemctl reload gateway</code>.',
    ],
    diagnosis: {
      question: 'Куди поділося місце?', correct: 'ghost',
      options: [
        { id: 'backup', text: 'Його зайняли старі резервні копії бази', why: 'Копії займають 4 ГБ, а бракує пояснення для 25. І це єдине, що врятує, якщо база зламається.' },
        { id: 'ghost', text: 'Журнал видалили, але gateway далі тримає його відкритим і пише в нього' },
        { id: 'docker', text: 'Накопичилися образи Docker', why: 'Уся тека Docker займає близько 3 ГБ, і du її чудово бачить.' },
        { id: 'inode', text: 'Закінчилися inode через мільйони дрібних файлів', why: 'df -i показує лише 9%. До того ж тоді df -h не дійшов би до 100%.' },
        { id: 'disk', text: 'Диск пошкоджено, і він показує неправильний розмір', why: 'Помилок диска в журналі немає. Місце справді зайняте, просто не тим, що видно в теках.' },
      ],
    },
    isBroken, initialState, run,
    completions: (s) => ['sudo', 'df', 'du', 'lsof', 'ls', 'cat', 'find', 'ps', 'systemctl', 'status', 'reload', 'restart', 'gateway', 'journalctl', 'truncate', 'kill', 'docker', 'curl', '/var/log/gateway', '/var/log/gateway/error.log', '/var/log/syslog', '/var/backups', '/etc/cron.d/cleanup-logs', '/opt/scripts/cleanup-logs.sh', `/proc/${s.pid}/fd`, '--max-depth=1', 'http://localhost:8080/healthz', 'help', 'hint', 'clear', 'exit'],
    help: [
      '{b}Що можна робити в симуляторі{/}',
      '  {c}df{/} -h | -i          {c}du{/} -sh /var/*  ·  {c}du{/} -xh --max-depth=1 /',
      '  {c}ls{/} -l <тека>        {c}find{/} / -xdev -size +1G',
      '  {c}lsof{/} +L1            {d}відкриті файли, яких уже немає в теках (з sudo){/}',
      '  {c}cat{/} <файл>          {d}/etc/cron.d, /var/log/syslog, /var/log/gateway, …{/}',
      '  {c}ps{/} aux · {c}top{/} · {c}journalctl{/} [--vacuum-size=…] · {c}docker{/} system df',
      '  {c}systemctl{/} status | cat | reload | restart gateway',
      '  {c}kill{/} -USR1 <pid> · {c}truncate{/} -s 0 <файл> · {c}rm{/} <файл>',
      '  {c}curl{/} -i http://localhost:8080/healthz',
      '  {c}sudo{/} <команда> або {c}sudo -i{/}. Після {c}|{/} працюють grep, head, tail, sort, wc',
    ].join('\n'),
    postmortem: (s) => ({
      what: 'О 02:00 cron-скрипт побачив великий журнал і видалив його через <code>rm</code>. Але в Linux <code>rm</code> прибирає лише ім’я файлу. Поки процес тримає файл відкритим, його вміст живе далі. gateway продовжив писати у вже безіменний <code>access.log</code>, і за годину диск закінчився. Тому <code>du</code>, який рахує файли за іменами, показував близько 15 ГБ, а <code>df</code> показував 40.',
      fix: ({
        reload: 'Ти попросив gateway перевідкрити журнали. Старий файл закрився, місце звільнилося, жоден запит не обірвався. Найкращий варіант.',
        restart: 'Ти перезапустив gateway. Місце звільнилося, але магазин кілька секунд не відповідав. <code>systemctl reload</code> зробив би те саме без перерви.',
        truncate: 'Ти обрізав файл через <code>/proc</code>. Це хороший прийом, коли процес не вміє перевідкривати журнали. Але gateway далі пише у файл без імені, тож до ранку зроби ще й <code>systemctl reload gateway</code>.',
        kill: 'Ти вбив процес, і systemd підняв його знову. Місце звільнилося, але частина покупців побачила обірвані запити.',
      }[s.fixKind] || '') + (s.backups ? '' : ' <b>І ще:</b> по дорозі зникли резервні копії бази. Зроби нову копію просто зараз.'),
      why: 'Алерт спрацював лише на 100%, коли магазин уже лежав. А звичайний пошук великих файлів нічого не показує, бо файлу немає в жодній теці.',
      prevent: ['Замість <code>rm</code> у cron налаштувати <code>logrotate</code> з <code>postrotate systemctl reload gateway</code>.', 'Попереджати раніше: на 80% заповнення і за прогнозом «закінчиться за 4 години».', 'Тримати журнали на окремому розділі або відправляти їх у централізоване сховище.', 'Запам’ятати пару: якщо <code>df</code> і <code>du</code> не сходяться, шукай у <code>lsof +L1</code>.'],
    }),
  };
})();
