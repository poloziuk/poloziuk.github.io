/* Завдання з мереж і Linux на машинах із box.js. Перевіряється стан машин: чи доходить трафік, чи працює служба, хто що може прочитати. */
(function () {
  const { machine, world, fork, sh, NOW, DAY, bytes } = window.BOX, { cidr, connect, fetch, pem, inside } = window.NET, SVC = window.SVC, SYS = window.SYS, H = '/home/engineer';
  const unit = (desc, svc, extra) => `[Unit]\nDescription=${desc}\n\n[Service]\n${svc}\n${extra === undefined ? '\n[Install]\nWantedBy=multi-user.target\n' : extra}`;
  const ABOUT_NET = ['Мережа:   ip a · ip route [get] · ss -tlnp · ping · nc -zv · curl -v · dig · getent hosts · tcpdump', '          ufw status · openssl s_client/x509 · nginx -t · ssh <машина>, назад: exit'], ABOUT_SYS = ['Система:  systemctl · journalctl -u · ps aux · top · free -h · df -h · du -sh · iostat · vmstat · lsblk'];
  const NGINX = { '/usr/sbin/nginx': { svc: 'nginx', m: 0o755 }, '/lib/systemd/system/nginx.service': unit('A high performance web server', 'Type=forking\nExecStart=/usr/sbin/nginx\nExecReload=/usr/sbin/nginx -s reload'), '/etc/nginx/nginx.conf': 'http {\n  include /etc/nginx/conf.d/*.conf;\n}\n', '/var/log/nginx/access.log': '', '/var/log/nginx/error.log': '' };
  const nic = (ip, dev) => [{ dev: dev || 'eth0', ip, len: 24 }], def = (via) => [{ dst: 'default', via, dev: 'eth0' }];
  const on = (m, n) => m.units[SYS.full(n)]?.active === 'active', auto = (m, n) => !!m.units[SYS.full(n)]?.enabled;
  const user = (uid, extra) => ({ uid, home: '/nonexistent', sh: '/usr/sbin/nologin', ...extra });

  // Служби цих завдань
  SVC.orders = ({ env, proc, say }) => { const [ip, port] = (env.LISTEN || '127.0.0.1:8080').split(':'); if (!/^\d+(\.\d+){3}$/.test(ip) || !port) { say(`invalid LISTEN address: ${env.LISTEN}`, 3); return 1; } proc.listen = [{ ip, port: Number(port), app: 'web', name: 'orders' }]; say(`listening on ${ip}:${port}`); return 0; };
  SVC.web = ({ m, env, proc }) => { proc.listen = [{ ip: '0.0.0.0', port: Number(env.PORT || 8080), app: 'web', name: env.NAME || m.name, log: env.LOG }]; proc.comm = 'node'; return 0; };
  SVC.pg = ({ m, proc, say }) => { const M = m.mem?.total || 8e9, used = m.procs.reduce((s, p) => s + p.rss * 1024, 0); if (M - used < 2.2e9) { say('FATAL: could not map anonymous shared memory: Cannot allocate memory', 3); return 1; } Object.assign(proc, { rss: 1700000, comm: 'postgres', listen: [{ ip: '0.0.0.0', port: 5432, app: 'pg' }] }); say('database system is ready to accept connections'); return 0; };
  SVC.reports = ({ env, proc, say, user: u }) => { if (!/^postgres:\/\//.test(env.DB_URL || '')) { say('config error: DB_URL is not set', 3); return 1; } proc.listen = [{ ip: '127.0.0.1', port: 9100, app: 'web', name: 'reports' }]; say(`connected to database as ${u}, serving reports`); return 0; };
  SVC.thumbs = ({ proc, say }) => { proc.rss = 310000; proc.cpu = 14; say('worker started'); return 0; };
  SVC.backup = ({ proc, say }) => { Object.assign(proc, { comm: 'rsync', cpu: 3.1, stat: 'D', load: 8.6, rss: 61000, io: { dev: 'nvme0n1', r: 118, w: 6 } }); say('backup of /srv/shop started'); return 0; };
  window.BIN.netplan = (c) => { if (c.user !== 'root') { c.err('ERROR: cannot create file: Permission denied (потрібен sudo)\n'); return 1; } if (!/^(apply|try)$/.test(c.a[0] || '')) { c.err('usage: netplan apply\n'); return 1; } plan(c.m); return 0; };
  const plan = (m) => { const t = m.vfs.names('/etc/netplan').map((n) => m.fs[`/etc/netplan/${n}`].t).join('\n').replace(/#[^\n]*/g, ''); m.routes = [...t.matchAll(/-\s*to:\s*["']?([\w./]+)["']?\s*\n\s*via:\s*["']?([\d.]+)/g)].map((x) => ({ dst: x[1] === '0.0.0.0/0' ? 'default' : x[1], via: x[2], dev: 'eth0' })); };

  window.INFRA_TASKS.push(
    {
      id: 'net-plan', title: 'План адрес без перетинів', minutes: 9,
      text: [
        'Потрібна мережа для нового середовища <code>stage</code>. Зайняті діапазони записано в <code>~/used.txt</code>: з ними мережа з’єднуватиметься, тож перетинатися не можна.',
        '1. Запиши в <code>~/plan.txt</code> чотири рядки <code>назва адреса/маска</code>: <code>vpc</code>, <code>app-a</code>, <code>app-b</code>, <code>db</code>.',
        '2. <code>vpc</code> має розмір <code>/20</code> і лежить у <code>10.0.0.0/8</code>.',
        '3. <code>app-a</code> і <code>app-b</code> вміщають по 500 серверів, <code>db</code> вміщає 50. Бери найменший розмір, якого досить, і пам’ятай, що AWS забирає по п’ять адрес у кожній підмережі.',
      ],
      world: () => world({ lab: machine('lab', { ips: nic('10.0.4.17'), files: { [`${H}/used.txt`]: 'office    10.0.0.0/16\nprod      10.20.0.0/16\ndatacenter 10.24.0.0/14\nk8s-pods  10.96.0.0/12\nvpn       172.16.0.0/20\n', [`${H}/plan.txt`]: '# vpc 10.x.x.x/20\n' } }) }, { about: ['Мережа:   ipcalc 10.20.0.0/22 показує межі й кількість адрес'] }),
      check(w) {
        const P = {}; (w.hosts.lab.fs[`${H}/plan.txt`]?.t || '').split('\n').forEach((l) => { const m = l.replace(/#.*/, '').trim().match(/^([\w-]+)[\s=:]+(\S+)$/); if (m) P[m[1]] = cidr(m[2]); });
        const used = w.hosts.lab.fs[`${H}/used.txt`].t.trim().split('\n').map((l) => cidr(l.split(/\s+/)[1])), hit = (a, b) => a.base <= b.end && b.base <= a.end, subs = ['app-a', 'app-b', 'db'].map((n) => P[n]), v = P.vpc, clean = (c) => !!c && c.at === c.base, all = subs.every(clean);
        return [
          [clean(v) && v.len === 20 && v.base >= cidr('10.0.0.0/8').base && v.end <= cidr('10.0.0.0/8').end, 'vpc має розмір /20 і лежить у 10.0.0.0/8'],
          [clean(v) && !used.some((u) => hit(u, v)), 'vpc не перетинається із зайнятими мережами'],
          [all && !!v && subs.every((s) => s.base >= v.base && s.end <= v.end) && !hit(subs[0], subs[1]) && !hit(subs[0], subs[2]) && !hit(subs[1], subs[2]), 'Підмережі лежать усередині vpc і не перекривають одна одну'],
          [all && subs[0].len === 23 && subs[1].len === 23 && subs[2].len === 26, 'Розміри підмереж найменші з достатніх'],
        ];
      },
      hint: 'У мережі <code>/n</code> є 2 у степені (32 − n) адрес: <code>/24</code> це 256, <code>/23</code> це 512. Адреса мережі має ділитися на її розмір. <code>10.24.0.0/14</code> тягнеться аж до <code>10.27.255.255</code>, перевір через <code>ipcalc</code>.',
      solution: `cat used.txt\nipcalc 10.24.0.0/14\nipcalc 10.96.0.0/12\nvim plan.txt\n# вміст plan.txt:\nvpc 10.30.0.0/20\napp-a 10.30.0.0/23\napp-b 10.30.2.0/23\ndb 10.30.4.0/26\n# далі\nipcalc 10.30.0.0/23`,
      why: 'Для 500 серверів плюс п’ять службових адрес треба 505, тож 256 мало, а 512 досить: <code>/23</code>. Для бази 55 адрес уміщаються в 64: <code>/26</code>. Найпідступніші тут <code>/14</code> і <code>/12</code>: перша накриває 10.24–10.27, друга 10.96–10.111. Мережі, які перетинаються, з’єднати маршрутом не вийде, а змінити діапазон готової VPC означає переїзд.',
    },
    {
      id: 'net-route', title: 'Партнер зник після зміни шлюзу', minutes: 8,
      text: [
        'Сервер <code>app</code> не бачить API партнера <code>http://10.50.4.20:8080</code>. Інтернет працює. Учора VPN-шлюз замінили: старий <code>10.20.1.254</code> вимкнено, новий <code>10.20.1.253</code>.',
        '1. Доведи, що пакети йдуть не туди.',
        '2. Поверни зв’язок із партнером. Решта трафіку має ходити як раніше.',
        '3. Зміна має пережити перезавантаження: маршрути описано в <code>/etc/netplan</code>.',
      ],
      world: () => world({
        app: machine('app', { ips: nic('10.20.1.10'), routes: [{ dst: 'default', via: '10.20.1.1', dev: 'eth0' }, { dst: '10.50.0.0/16', via: '10.20.1.254', dev: 'eth0' }], files: { '/etc/netplan/60-static.yaml': 'network:\n  version: 2\n  ethernets:\n    eth0:\n      addresses: [10.20.1.10/24]\n      routes:\n        - to: default\n          via: 10.20.1.1\n        # VPN до партнера\n        - to: 10.50.0.0/16\n          via: 10.20.1.254\n', '/etc/hosts': '127.0.0.1 localhost\n93.184.215.14 example.com\n' } }),
        partner: machine('partner', { closed: true, ips: nic('10.50.4.20'), routes: def('10.50.4.1'), procs: [{ pid: 700, user: 'app', cmd: 'api', comm: 'api', cpu: 0, rss: 9000, stat: 'S', start: NOW, listen: [{ ip: '0.0.0.0', port: 8080, app: 'web', name: 'partner-api' }] }] }),
        inet: machine('inet', { closed: true, ips: nic('93.184.215.14'), routes: def('93.184.215.1'), procs: [{ pid: 700, user: 'www', cmd: 'web', comm: 'web', cpu: 0, rss: 9000, stat: 'S', start: NOW, listen: [{ ip: '0.0.0.0', port: 80, app: 'web', name: 'example' }] }] }),
      }, { about: [...ABOUT_NET, '          sudo ip route replace … · sudo netplan apply'], gw: { '10.20.1.1': { reach: ['93.184.215.0/24'] }, '10.20.1.254': { reach: ['10.50.0.0/16'], down: true }, '10.20.1.253': { reach: ['10.50.0.0/16'] }, '10.50.4.1': { reach: ['10.20.0.0/16'] }, '93.184.215.1': { reach: ['10.20.0.0/16'] } } }),
      check(w) {
        const ok = (x) => connect(x.hosts.app, '10.50.4.20', 8080).s === 'open', net = (x) => connect(x.hosts.app, '93.184.215.14', 80).s === 'open', b = fork(w); plan(b.hosts.app);
        return [[ok(w), 'API партнера відповідає'], [ok(w) && net(w), 'Інтернет працює, як і раніше'], [ok(b) && net(b), 'Після перезавантаження обидва напрями лишаться']];
      },
      hint: '<code>ip route get 10.50.4.20</code> покаже, через який шлюз піде пакет. Виправ <code>via</code> у файлі <code>/etc/netplan/60-static.yaml</code> (потрібен <code>sudo vim</code>) і виконай <code>sudo netplan apply</code>.',
      solution: 'curl -m 3 http://10.50.4.20:8080\nip route get 10.50.4.20\nping -c 2 10.20.1.253\nsudo sed -i \'s/10.20.1.254/10.20.1.253/\' /etc/netplan/60-static.yaml\nsudo netplan apply\nip route\ncurl http://10.50.4.20:8080',
      why: 'Ядро бере найточніший маршрут: <code>10.50.0.0/16</code> перемагає <code>default</code>, хай навіть його шлюз не відповідає. Тому інтернет працював, а партнер ні. <code>ip route replace</code> теж допомагає, але лише до перезавантаження, тож під час аварії роблять обидва кроки: команду зараз і зміну у файлі одразу після неї. <code>ip route get</code> чесніший за читання таблиці очима: він показує рішення ядра для конкретної адреси.',
    },
    {
      id: 'net-port', title: 'Спершу timeout, потім refused', minutes: 10,
      text: [
        'Сервер <code>web</code> має звертатися до служби <code>orders</code> на машині <code>api</code>, порт 8080. З’єднання немає, хоча на самій <code>api</code> команда <code>curl localhost:8080</code> відповідає. Почни з <code>web</code>, на <code>api</code> зайдеш через <code>ssh api</code>.',
        '1. Зроби так, щоб <code>web</code> діставався до <code>api:8080</code>.',
        '2. Порт має бути відкритий лише для мережі <code>10.20.1.0/24</code>, де стоїть <code>web</code>. З інших мереж він недоступний.',
        '3. Фаєрвол лишається ввімкненим.',
      ],
      world: () => world({
        web: machine('web', { ips: nic('10.20.1.10'), routes: def('10.20.1.1') }),
        api: machine('api', { ips: nic('10.20.2.20'), routes: def('10.20.2.1'), users: { orders: user(990) }, fw: { on: true, rules: [{ act: 'allow', from: 'any', port: 22 }] }, files: { '/opt/orders/bin/orders': { svc: 'orders', m: 0o755 }, '/etc/orders/env': '# адреса, на якій слухає служба\nLISTEN=127.0.0.1:8080\n', '/etc/systemd/system/orders.service': unit('Orders API', 'User=orders\nEnvironmentFile=/etc/orders/env\nExecStart=/opt/orders/bin/orders\nRestart=on-failure') }, up: ['orders'], enabled: ['orders'] }),
        office: machine('office', { closed: true, ips: nic('10.0.0.50'), routes: def('10.0.0.1') }),
      }, { about: ABOUT_NET, gw: { '10.20.1.1': { reach: ['10.0.0.0/8'] }, '10.20.2.1': { reach: ['10.0.0.0/8'] }, '10.0.0.1': { reach: ['10.0.0.0/8'] } } }),
      check(w) { const { web, api, office } = w.hosts, ok = connect(web, '10.20.2.20', 8080).s === 'open'; return [[ok, 'web відкриває api:8080'], [ok && connect(office, '10.20.2.20', 8080).s !== 'open', 'З інших мереж порт закритий'], [ok && api.fw.on && connect(web, '10.20.2.20', 22).s === 'open', 'Фаєрвол увімкнений, SSH працює']]; },
      hint: 'Таймаут означає, що пакет хтось мовчки викидає: дивись <code>sudo ufw status</code> на <code>api</code>. Коли таймаут зміниться на <code>refused</code>, пакет уже доходить, але на цій адресі ніхто не слухає: <code>ss -tlnp</code>. Адреса прослуховування лежить в <code>/etc/orders/env</code>.',
      solution: 'nc -zv -w 3 api 8080\nssh api\nss -tlnp\nsudo ufw status\nsudo ufw allow from 10.20.1.0/24 to any port 8080 proto tcp\nexit\nnc -zv -w 3 api 8080\nssh api\nsudo sed -i \'s/127.0.0.1/0.0.0.0/\' /etc/orders/env\nsudo systemctl restart orders\nss -tlnp\nexit\ncurl http://api:8080',
      why: 'Тут дві причини, одна за одною. <b>Timeout</b>: фаєрвол викидає пакет і нічого не каже. <b>Refused</b>: пакет дійшов, але ядро відповіло, що на цій адресі порт ніхто не слухає. Служба слухала <code>127.0.0.1</code>, тому працювала лише для самої себе. Перехід від одної помилки до іншої це поступ, а не «знову не працює». Коли служба слухає всі адреси, межу тримає фаєрвол, тож дозвіл давай мережі, а не всім.',
    },
    {
      id: 'net-dns', title: 'dig каже одне, застосунок робить інше', minutes: 9,
      text: [
        'Після переїзду платіжного сервісу сервер <code>app</code> далі ходить на стару адресу, а <code>reports.internal</code> взагалі не знаходить. Опис мережі лежить у <code>~/network.md</code>.',
        '1. <code>curl http://payments.internal:8080</code> має відповідати з нового сервера.',
        '2. <code>curl http://reports.internal:8080</code> теж має відповідати.',
        '3. Адрес цих сервісів на сервері бути не повинно: вони мають приходити з DNS.',
      ],
      world: () => {
        const svc = (n, ip) => machine(n, { closed: true, ips: nic(ip), procs: [{ pid: 700, user: 'app', cmd: n, comm: n, cpu: 0, rss: 9000, stat: 'S', start: NOW, listen: [{ ip: '0.0.0.0', port: 8080, app: 'web', name: n }] }] }), z = { 'payments.internal': [{ type: 'A', value: '10.20.1.40', ttl: 60 }], 'reports.internal': [{ type: 'CNAME', value: 'reports-v2.internal.', ttl: 300 }], 'reports-v2.internal': [{ type: 'A', value: '10.20.1.52', ttl: 60 }] };
        return world({
          app: machine('app', { ips: nic('10.20.1.10'), files: { '/etc/hosts': '127.0.0.1 localhost\n127.0.1.1 app\n\n# тимчасово, поки не налаштували DNS\n10.20.1.15 payments.internal payments\n', '/etc/resolv.conf': 'nameserver 10.20.1.9\noptions timeout:2\n', [`${H}/network.md`]: '# Мережа 10.20.1.0/24\n\nDNS: 10.20.1.2. Сервер 10.20.1.9 виводимо з роботи, зону на ньому не оновлюють.\npayments переїхав 12 грудня.\n' } }),
          payments: svc('payments', '10.20.1.40'), reports: svc('reports', '10.20.1.52'), old: machine('old', { closed: true, ips: nic('10.20.1.15') }), dns1: machine('dns1', { closed: true, ips: nic('10.20.1.9') }), dns2: machine('dns2', { closed: true, ips: nic('10.20.1.2') }),
        }, { about: ABOUT_NET, dns: { '10.20.1.9': { 'payments.internal': [{ type: 'A', value: '10.20.1.40', ttl: 3600 }] }, '10.20.1.2': z } });
      },
      check(w) { const x = fork(w), a = x.hosts.app, ok = (n) => (fetch(a, `http://${n}.internal:8080`).body || '').includes(`"${n}"`), txt = a.fs['/etc/hosts'].t.replace(/#.*/g, ''), p = ok('payments'), r = ok('reports'); return [[p, 'payments.internal веде на новий сервер'], [r, 'reports.internal відповідає'], [p && r && !/payments|reports/.test(txt) && /localhost/.test(txt), 'У /etc/hosts немає адрес сервісів'], [/^\s*nameserver\s+10\.20\.1\.2\s*$/m.test(a.fs['/etc/resolv.conf'].t) && !/^\s*nameserver\s+10\.20\.1\.9/m.test(a.fs['/etc/resolv.conf'].t), 'Сервер питає чинний DNS']]; },
      hint: '<code>dig</code> питає DNS-сервер напряму. Застосунки спершу дивляться в <code>/etc/hosts</code>, і це показує <code>getent hosts payments.internal</code>. Для другого імені порівняй <code>dig reports.internal</code> і <code>dig @10.20.1.2 reports.internal</code>.',
      solution: 'curl http://payments.internal:8080\ndig +short payments.internal\ngetent hosts payments.internal\ncat /etc/hosts network.md\nsudo sed -i \'/payments/d\' /etc/hosts\ndig reports.internal\ndig @10.20.1.2 reports.internal\nsudo sed -i \'s/10.20.1.9/10.20.1.2/\' /etc/resolv.conf\ncurl http://payments.internal:8080\ncurl http://reports.internal:8080',
      why: '<code>dig</code> відповідає на питання «що знає DNS», а <code>getent</code> на питання «що побачить застосунок». Різниця між ними веде до <code>/etc/hosts</code>. Друга біда була в самому сервері імен: старий ще відповідає, але його зону не оновлюють. Тому перевіряй, <b>хто</b> відповів, рядком <code>SERVER</code>. На справжніх серверах <code>/etc/resolv.conf</code> часто створює systemd-resolved або DHCP, і міняти треба їхні налаштування, інакше правку перезапишуть.',
    },
    {
      id: 'net-tls', title: 'Новий сертифікат, стара помилка', minutes: 10,
      text: [
        'Сертифікат <code>shop.lab</code> оновили, файли лежать у <code>/etc/letsencrypt/live/shop.lab</code>, а клієнти далі бачать помилку. Ти на машині <code>client</code>, вебсервер це <code>ssh web</code>.',
        '1. З’ясуй, який сертифікат сервер віддає насправді.',
        '2. Зроби так, щоб <code>curl https://shop.lab</code> працював без <code>-k</code>.',
      ],
      world: () => {
        const c = (subject, issuer, from, to, key) => ({ subject, issuer, from, to, key, ...(subject === 'shop.lab' ? { san: ['shop.lab', 'www.shop.lab'] } : {}) }), mid = pem(c('Lab Intermediate R3', 'Lab Root CA', '2024-01-01T00:00:00Z', '2029-01-01T00:00:00Z', 'k-mid')), old = pem(c('shop.lab', 'Lab Intermediate R3', '2026-09-13T00:00:00Z', '2026-12-12T00:00:00Z', 'k-shop')), fresh = pem(c('shop.lab', 'Lab Intermediate R3', '2026-12-11T00:00:00Z', '2027-03-11T00:00:00Z', 'k-shop')), D = '/etc/letsencrypt/live/shop.lab';
        const conf = `server {\n  listen 443 ssl;\n  server_name shop.lab www.shop.lab;\n\n  ssl_certificate     ${D}/cert.pem;\n  ssl_certificate_key ${D}/privkey.pem;\n\n  location / {\n    return 200 "shop is open";\n  }\n}\n`;
        const w = world({ client: machine('client', { ips: nic('10.20.1.10'), files: { '/etc/hosts': '127.0.0.1 localhost\n10.20.1.20 shop.lab web\n' } }), web: machine('web', { ips: nic('10.20.1.20'), files: { ...NGINX, '/etc/nginx/conf.d/shop.conf': conf, [`${D}/cert.pem`]: old + mid, [`${D}/privkey.pem`]: { t: '-----BEGIN PRIVATE KEY-----\nk-shop\n-----END PRIVATE KEY-----\n', m: 0o600 } }, up: ['nginx'], enabled: ['nginx'] }) }, { about: ABOUT_NET }), f = w.hosts.web.fs;
        f[`${D}/cert.pem`] = { ...f[`${D}/cert.pem`], t: fresh, mt: NOW - 3 * DAY }; f[`${D}/chain.pem`] = { ...f[`${D}/cert.pem`], t: mid }; f[`${D}/fullchain.pem`] = { ...f[`${D}/cert.pem`], t: fresh + mid };
        return w;
      },
      check(w) { const x = fork(w), r = fetch(x.hosts.client, 'https://shop.lab/'), t = r.tls?.chain || []; return [[!!t[0] && Date.parse(t[0].to) > NOW, 'Сервер віддає новий сертифікат'], [!!t[0] && Date.parse(t[0].to) > NOW && t.length > 1, 'Разом із ним іде проміжний'], [!r.err && r.code === 200, 'curl https://shop.lab працює без -k']]; },
      hint: '<code>openssl s_client -connect shop.lab:443</code> показує те, що віддає сервер, а <code>openssl x509 -in файл -noout -dates</code> те, що лежить на диску. nginx читає файли лише під час запуску або <code>reload</code>. Файл <code>cert.pem</code> містить тільки сам сертифікат, а <code>fullchain.pem</code> ще й проміжний.',
      solution: 'curl https://shop.lab\nopenssl s_client -connect shop.lab:443 -servername shop.lab\nssh web\nsudo openssl x509 -in /etc/letsencrypt/live/shop.lab/cert.pem -noout -dates\nsudo sed -i \'s/cert.pem/fullchain.pem/\' /etc/nginx/conf.d/shop.conf\nsudo nginx -t\nsudo systemctl reload nginx\nexit\ncurl https://shop.lab',
      why: 'Файл на диску й сертифікат у пам’яті nginx це різні речі: без <code>reload</code> сервер віддає старий, хоч би що лежало поруч. Після <code>reload</code> із <code>cert.pem</code> з’явилася б друга помилка, <code>unable to get local issuer certificate</code>: клієнт довіряє кореневому центру, але не може дістатися до нього без проміжного. Браузери часом добувають проміжний самі, тому «в мене відкривається» тут нічого не доводить. <code>reload</code> додають у хук оновлення сертифіката, а строк дії перевіряють моніторингом ззовні.',
    },
    {
      id: 'net-lb', title: 'Кожен третій запит падає', minutes: 10,
      text: [
        'Балансувальник <code>lb</code> (nginx) роздає запити трьом серверам. Приблизно кожен третій повертає 502. Ще одна скарга: у журналах застосунку замість адрес клієнтів лише адреса балансувальника.',
        '1. Знайди в журналі nginx, який сервер винен, і виправ причину. Усі три мають отримувати запити.',
        '2. Передай застосунку адресу клієнта в заголовку <code>X-Forwarded-For</code>.',
        'Ти на машині <code>client</code>, далі <code>ssh lb</code>.',
      ],
      world: () => {
        const app = (n, ip, port) => machine(n, { ips: nic(ip), files: { '/opt/app/server': { svc: 'web', m: 0o755 }, '/etc/app/env': `PORT=${port}\nLOG=/var/log/app.log\n`, '/var/log/app.log': '', '/etc/systemd/system/app.service': unit('Shop app', 'EnvironmentFile=/etc/app/env\nExecStart=/opt/app/server') }, up: ['app'], enabled: ['app'] });
        return world({
          client: machine('client', { ips: nic('10.20.1.10'), files: { '/etc/hosts': '127.0.0.1 localhost\n10.20.1.5 shop.lab lb\n' } }),
          lb: machine('lb', { ips: nic('10.20.1.5'), files: { ...NGINX, '/etc/hosts': '127.0.0.1 localhost\n10.20.1.11 app1\n10.20.1.12 app2\n10.20.1.13 app3\n', '/etc/nginx/conf.d/shop.conf': 'upstream shop {\n  server 10.20.1.11:8080;\n  server 10.20.1.12:8080;\n  server 10.20.1.13:8081;\n}\n\nserver {\n  listen 80;\n  server_name shop.lab;\n\n  location / {\n    proxy_pass http://shop;\n    proxy_next_upstream off;\n    proxy_set_header Host $host;\n  }\n}\n' }, up: ['nginx'], enabled: ['nginx'] }),
          app1: app('app1', '10.20.1.11', 8080), app2: app('app2', '10.20.1.12', 8080), app3: app('app3', '10.20.1.13', 8080),
        }, { about: ABOUT_NET });
      },
      check(w) { const x = fork(w), logs = () => ['app1', 'app2', 'app3'].map((n) => x.hosts[n].fs['/var/log/app.log']); logs().forEach((f) => { f.t = ''; }); const rs = Array.from({ length: 12 }, () => fetch(x.hosts.client, 'http://shop.lab/').code), L = logs().map((f) => f.t); return [[rs.every((c) => c === 200), 'Дванадцять запитів поспіль повертають 200'], [rs.every((c) => c === 200) && L.every((t) => t.split('\n').length > 3), 'Запити отримують усі три сервери'], [L.some(Boolean) && L.filter(Boolean).every((t) => t.trim().split('\n').every((l) => l.includes('client=10.20.1.10'))), 'У журналах застосунку адреса клієнта']]; },
      hint: 'На <code>lb</code>: <code>tail /var/log/nginx/error.log</code> назве адресу й порт, а <code>ssh app3 ss -tln</code> покаже, який порт слухає застосунок. Заголовок: <code>proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;</code>. Після змін <code>sudo nginx -t</code> і <code>sudo systemctl reload nginx</code>.',
      solution: 'for i in {1..6}; do curl -s -o /dev/null -w \'%{http_code}\\n\' http://shop.lab; done\nssh lb\ntail -n 3 /var/log/nginx/error.log\nssh app3 ss -tln\nsudo sed -i \'s/10.20.1.13:8081/10.20.1.13:8080/\' /etc/nginx/conf.d/shop.conf\nsudo sed -i \'/proxy_set_header Host/a proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\' /etc/nginx/conf.d/shop.conf\ncat /etc/nginx/conf.d/shop.conf\nsudo nginx -t\nsudo systemctl reload nginx\nexit\nfor i in {1..6}; do curl -s -o /dev/null -w \'%{http_code}\\n\' http://shop.lab; done\nssh app1 tail -n 2 /var/log/app.log',
      why: '502 каже балансувальник, а не застосунок: він не зміг з’єднатися або отримав нісенітницю. Рівна частка помилок («кожен третій») майже завжди означає один зламаний сервер із кількох. Повторна спроба на іншому сервері (<code>proxy_next_upstream</code>) сховала б помилку від клієнта, але не від тебе: хворий сервер далі треба лагодити. Застосунок бачить з’єднання від балансувальника, тож справжню адресу клієнта можна передати лише заголовком. Вір йому тільки від свого балансувальника, бо клієнт може написати туди що завгодно.',
    },
    {
      id: 'net-dump', title: 'Журнали мовчать, дивимось пакети', minutes: 10,
      text: [
        'Застосунок на <code>app</code> постійно пробує підключитися до бази на <code>db</code> (порт 5432) і отримує таймаут. На фаєрволі <code>db</code> доступ для мережі застосунку нібито відкрито.',
        '1. Подивись через <code>tcpdump</code> з обох боків: чи виходить пакет, чи доходить і з якої адреси.',
        '2. Поверни з’єднання. База не має відкритися нікому зайвому.',
      ],
      world: () => world({
        app: machine('app', { ips: [{ dev: 'eth0', ip: '10.20.1.10', len: 24 }, { dev: 'eth1', ip: '10.20.7.10', len: 24 }], routes: [...def('10.20.1.1'), { dst: '10.20.3.0/24', via: '10.20.7.1', dev: 'eth1' }] }),
        db: machine('db', { ips: nic('10.20.3.30'), routes: def('10.20.3.1'), mem: { total: 8.2e9 }, fw: { on: true, rules: [{ act: 'allow', from: 'any', port: 22 }, { act: 'allow', from: '10.20.1.0/24', port: 5432 }] }, files: { '/usr/lib/postgresql/bin/postgres': { svc: 'pg', m: 0o755 }, '/lib/systemd/system/postgresql.service': unit('PostgreSQL', 'User=postgres\nExecStart=/usr/lib/postgresql/bin/postgres') }, users: { postgres: user(991) }, up: ['postgresql'], enabled: ['postgresql'] }),
        guest: machine('guest', { closed: true, ips: nic('10.20.9.9'), routes: def('10.20.9.1') }),
      }, { about: ABOUT_NET, flows: [{ from: 'app', to: '10.20.3.30', port: 5432 }], gw: { '10.20.1.1': { reach: ['10.20.0.0/16'] }, '10.20.7.1': { reach: ['10.20.3.0/24'] }, '10.20.3.1': { reach: ['10.20.0.0/16'] }, '10.20.9.1': { reach: ['10.20.0.0/16'] } } }),
      check(w) { const { app, db, guest } = w.hosts, ok = connect(app, '10.20.3.30', 5432).s === 'open'; return [[ok, 'app підключається до бази'], [ok && db.fw.on && connect(guest, '10.20.3.30', 5432).s !== 'open', 'Чужа мережа до бази не дістається'], [ok && !db.fw.rules.some((r) => r.act === 'allow' && r.port !== 22 && (r.from === 'any' || cidr(r.from).len < 24)), 'Дозвіл не ширший за одну мережу /24']]; },
      hint: 'На <code>app</code>: <code>sudo tcpdump -ni any port 5432</code>. Те саме на <code>db</code>. Якщо SYN приходить, а відповіді немає, пакет викинув фаєрвол самої <code>db</code>. Порівняй адресу відправника з правилом у <code>sudo ufw status</code> і подивись <code>ip route get 10.20.3.30</code>.',
      solution: 'sudo tcpdump -ni any port 5432\nip route get 10.20.3.30\nip -br a\nssh db\nsudo tcpdump -ni any port 5432\nsudo ufw status\nsudo ufw allow from 10.20.7.10 to any port 5432 proto tcp\nexit\nnc -zv -w 3 10.20.3.30 5432',
      why: 'Дві точки спостереження ділять задачу навпіл. На <code>app</code> видно SYN, який виходить, і повтори: відповіді немає. На <code>db</code> той самий SYN приходить, отже мережа між ними ціла, а відповідь не дає сама <code>db</code>. Адреса відправника пояснює чому: у <code>app</code> два інтерфейси, і маршрут веде через <code>eth1</code>, тож джерело <code>10.20.7.10</code>, а не <code>10.20.1.10</code>. Джерело визначає маршрут, а не те, яка адреса здається тобі головною. Якби прийшов <code>[R.]</code>, шукали б службу, а не фаєрвол.',
    },

    // ---------- Linux ----------
    {
      id: 'lx-unit', title: 'Служба не піднімається', minutes: 9,
      text: [
        'Після деплою служба <code>reports</code> упала й не запускається.',
        '1. Знайди причини в журналі та виправ їх. Налаштування для неї лежать у <code>/etc/reports/env</code>.',
        '2. Служба працює від користувача <code>reports</code>, а не від <code>root</code>.',
        '3. Вона сама піднімається після падіння й після перезавантаження сервера.',
      ],
      world: () => world({ app: machine('app', { ips: nic('10.20.1.10'), users: { reports: user(990) }, files: { '/opt/reports/bin/reports': { svc: 'reports', m: 0o644, age: 0.1 }, '/etc/reports/env': { t: 'DB_URL=postgres://reports@10.20.3.30/shop\nLOG_LEVEL=info\n', m: 0o640, g: 'reports' }, '/etc/systemd/system/reports.service': unit('Reports API', 'User=reports\nExecStart=/opt/reports/bin/reports') }, fail: ['reports'] }) }, { about: ABOUT_SYS }),
      check(w) { const m = w.hosts.app, S = SYS.conf(m, 'reports.service').Service || {}, p = m.procs.find((x) => x.unit === 'reports.service'), ok = on(m, 'reports') && !!p; return [[ok, 'Служба reports працює'], [ok && p.user === 'reports', 'Процес належить користувачу reports'], [ok && ['on-failure', 'always', 'on-abnormal'].includes((S.Restart || []).slice(-1)[0]), 'Після падіння systemd її перезапустить'], [ok && auto(m, 'reports'), 'Автозапуск увімкнено']]; },
      hint: '<code>journalctl -u reports -n 20</code>. Код <code>203/EXEC</code> означає, що файл не вдалося запустити: глянь <code>ls -l</code>. Далі служба скаже, чого їй бракує: <code>EnvironmentFile=/etc/reports/env</code> у секції <code>[Service]</code>. Після зміни unit-файлу потрібен <code>sudo systemctl daemon-reload</code>.',
      solution: 'systemctl status reports\njournalctl -u reports -n 5\nls -l /opt/reports/bin/reports\nsudo chmod 755 /opt/reports/bin/reports\nsudo systemctl restart reports\njournalctl -u reports -n 4\nsudo vim /etc/systemd/system/reports.service\n# вміст reports.service:\n[Unit]\nDescription=Reports API\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nUser=reports\nEnvironmentFile=/etc/reports/env\nExecStart=/opt/reports/bin/reports\nRestart=on-failure\nRestartSec=5\n\n[Install]\nWantedBy=multi-user.target\n# далі\nsudo systemctl daemon-reload\nsudo systemctl enable --now reports\nsystemctl status reports',
      why: 'Причин було дві, і друга ховалася за першою. Код виходу systemd уже підказує напрям: <code>203/EXEC</code> файл не запустився, <code>217/USER</code> немає користувача, <code>200/CHDIR</code> немає робочої теки, а <code>1</code> це вже слова самої програми. <code>Restart=</code> і <code>enable</code> відповідають за різне: перше піднімає після падіння, друге після перезавантаження. Без <code>daemon-reload</code> systemd працює зі старою копією файлу.',
    },
    {
      id: 'lx-oom', title: 'Хто вбив базу', minutes: 10,
      text: [
        'О 10:16 на сервері зникла база <code>postgresql</code>. У її журналі помилок перед тим не було.',
        '1. З’ясуй, хто зупинив базу й чому.',
        '2. Поверни базу до роботи.',
        '3. Зроби так, щоб винуватець більше не міг забрати всю пам’ять: обмеж його службу двома гігабайтами або менше. Сама служба <code>thumbs</code> має працювати.',
      ],
      world: () => {
        const w = world({ app: machine('app', { ips: nic('10.20.1.10'), cpus: 4, mem: { total: 8.2e9 }, users: { postgres: user(991), thumbs: user(992) }, files: { '/usr/lib/postgresql/bin/postgres': { svc: 'pg', m: 0o755 }, '/lib/systemd/system/postgresql.service': unit('PostgreSQL', 'User=postgres\nExecStart=/usr/lib/postgresql/bin/postgres'), '/opt/thumbs/worker': { svc: 'thumbs', m: 0o755 }, '/etc/systemd/system/thumbs.service': unit('Thumbnail worker', 'User=thumbs\nExecStart=/opt/thumbs/worker\nRestart=always') }, up: ['postgresql', 'thumbs'], enabled: ['postgresql', 'thumbs'] }) }, { about: ABOUT_SYS }), m = w.hosts.app, pg = m.procs.find((p) => p.comm === 'postgres'), t = m.procs.find((p) => p.unit === 'thumbs.service'), at = NOW - 4 * 6e4;
        t.rss = 6300000; m.procs = m.procs.filter((p) => p !== pg); Object.assign(m.units['postgresql.service'], { active: 'failed', sub: 'failed', result: 'oom-kill', code: '9/KILL', since: at, pid: null });
        const k = (msg) => m.journal.push({ t: at, unit: null, tag: 'kernel', pid: null, p: 3, msg }); k(`worker invoked oom-killer: gfp_mask=0x140cca, order=0, oom_score_adj=0`); k('[  pid  ]   uid  total_vm      rss oom_score_adj name'); k(`[   ${pg.pid}]   991   2411200   425000             0 postgres`); k(`[   ${t.pid}]   992   1890400  1575000          -500 worker`); k(`Out of memory: Killed process ${pg.pid} (postgres) total-vm:9644800kB, anon-rss:1700000kB`);
        m.journal.push({ t: at, unit: 'postgresql.service', tag: 'systemd', pid: 1, p: 4, msg: "postgresql.service: A process of this unit has been killed by the OOM killer." }, { t: at, unit: 'postgresql.service', tag: 'systemd', pid: 1, p: 4, msg: "postgresql.service: Failed with result 'oom-kill'." });
        return w;
      },
      check(w) { const m = w.hosts.app, S = SYS.conf(m, 'thumbs.service').Service || {}, lim = (S.MemoryMax || []).slice(-1)[0], n = bytes(lim || ''), t = m.procs.find((p) => p.unit === 'thumbs.service'), db = on(m, 'postgresql'); return [[db, 'База postgresql працює'], [n >= 256 * 1048576 && n <= 2 * 1073741824, 'Для thumbs діє MemoryMax, не більший за 2G'], [db && !!t && t.rss * 1024 < n, 'thumbs працює в межах ліміту']]; },
      hint: 'Убивав не systemd, а ядро: <code>journalctl -k</code>. Хто тримає пам’ять зараз, покаже <code>ps aux --sort=-rss | head</code>. Ліміт додай через <code>sudo systemctl edit thumbs</code>: рядок <code>MemoryMax=1G</code> у секції <code>[Service]</code>, потім <code>restart</code>. Доки пам’ять зайнята, база не стартує.',
      solution: 'systemctl status postgresql\njournalctl -k -n 5\nps aux --sort=-rss | head -n 4\nfree -h\nsudo systemctl edit thumbs\n# вміст override.conf:\n[Service]\nMemoryMax=1G\n# далі\nsudo systemctl restart thumbs\nsudo systemctl start postgresql\nsystemctl status postgresql\nfree -h',
      why: 'OOM killer забирає не обов’язково того, хто винен: він рахує бали, і великий процес бази підходить йому якнайкраще. Тому жертва і причина це часто різні служби, і починати треба з того, хто росте. <code>MemoryMax</code> задає межу для cgroup: тепер, якщо <code>thumbs</code> розпухне, ядро вб’є саме його, а <code>Restart=always</code> підніме. Це захист, а не лікування: витік пам’яті ще треба знайти. У Kubernetes працює той самий механізм, лише зветься <code>limits.memory</code>.',
    },
    {
      id: 'lx-lvm', title: 'Розширити диск без зупинки', minutes: 9,
      text: [
        'Розділ <code>/srv/data</code> заповнено, і служба завантажень відповідає помилками. Видаляти там нічого: усе потрібне. До сервера вже під’єднали новий порожній диск на 50 ГБ.',
        '1. Знайди новий диск і додай його до групи томів, на якій лежить <code>/srv/data</code>.',
        '2. Збільш файлову систему <code>/srv/data</code> щонайменше до 40 ГБ, нічого не зупиняючи й не розмонтовуючи.',
      ],
      world: () => { const G = 1073741824; return world({ files: machine('files', { ips: nic('10.20.1.10'), blkdev: [{ n: 'nvme0n1', s: 20 * G, mnt: '/' }, { n: 'nvme1n1', s: 20 * G }, { n: 'nvme2n1', s: 50 * G }], lvm: { pvs: { '/dev/nvme1n1': 'vg0' }, vgs: { vg0: 1 }, lvs: { data: { vg: 'vg0', size: 20 * G } } }, disks: [{ dev: '/dev/nvme0n1p1', fs: 'ext4', mount: '/', size: 20 * G, base: 6.1e9 }, { dev: '/dev/mapper/vg0-data', fs: 'ext4', mount: '/srv/data', size: 20 * G, base: 0, lv: 'data' }], files: { '/srv/data/uploads/2025.tar': { sz: 9 * G, age: 300 }, '/srv/data/uploads/2026.tar': { sz: 8 * G, age: 20 }, '/srv/data/db/invoices.db': { sz: 3 * G, age: 0 }, '/srv/data': { d: 1, m: 0o777 } } }) }, { about: [...ABOUT_SYS, 'Томи:     pvs · vgs · lvs · vgextend · lvextend · resize2fs (усе через sudo)'] }); },
      check(w) { const m = w.hosts.files, d = m.disks[1], G = 1073741824, keep = ['uploads/2025.tar', 'uploads/2026.tar', 'db/invoices.db'].every((f) => m.fs[`/srv/data/${f}`]?.sz); return [[m.lvm.pvs['/dev/nvme2n1'] === 'vg0', 'Новий диск у групі vg0'], [d.size >= 40 * G, 'Файлова система /srv/data має щонайменше 40 ГБ'], [d.size >= 40 * G && keep, 'Усі дані на місці']]; },
      hint: 'Порядок шарів: диск → фізичний том (<code>pvs</code>) → група (<code>vgs</code>) → логічний том (<code>lvs</code>) → файлова система (<code>df</code>). Новий диск видно в <code>lsblk</code> без точки монтування. <code>lvextend -r</code> збільшує і том, і файлову систему.',
      solution: 'df -h /srv/data\nlsblk\nsudo vgs\nsudo vgextend vg0 /dev/nvme2n1\nsudo vgs\nsudo lvextend -r -L 40G /dev/vg0/data\ndf -h /srv/data\ntouch /srv/data/test && echo ok',
      why: 'LVM ставить шар між диском і файловою системою, тому місце можна додати на ходу. Без <code>-r</code> збільшився б лише том, а <code>df</code> показав би старий розмір: тоді добирають окремою командою, <code>resize2fs</code> для ext4 або <code>xfs_growfs</code> для XFS. Частину групи варто лишити вільною на майбутнє: збільшити том легко, а зменшити важко, а XFS і зовсім не можна. В AWS часто простіше збільшити сам диск EBS, але і там останнім кроком росте файлова система.',
    },
    {
      id: 'lx-perm', title: 'Спільна тека замість 777', minutes: 9,
      text: [
        'Тека <code>/srv/releases</code> відкрита всім на запис: колись «так запрацювало». Працювати з нею має лише команда <code>deploy</code>.',
        '1. Члени групи <code>deploy</code> створюють і видаляють там файли. Усі інші не можуть навіть прочитати вміст.',
        '2. Нові файли в теці одразу належать групі <code>deploy</code>, хто б із команди їх не створив.',
        '3. Файл <code>deploy.key</code> можуть читати власник <code>root</code> і група, змінювати лише <code>root</code>.',
        '4. Додай до групи <code>ivan</code>, не забравши в нього інших груп.',
      ],
      world: () => world({ app: machine('app', { ips: nic('10.20.1.10'), users: { anna: { uid: 1001, home: '/home/anna' }, ivan: { uid: 1002, home: '/home/ivan' }, guest: { uid: 1003, home: '/home/guest' } }, groups: { deploy: ['anna'], docker: ['ivan'] }, files: { '/srv/releases': { d: 1, m: 0o777 }, '/srv/releases/v41.tar': { t: 'v41', m: 0o666, o: 'anna' }, '/srv/releases/v42.tar': { t: 'v42', m: 0o666, o: 'anna' }, '/srv/releases/deploy.key': { t: 'lab-key\n', m: 0o644 } } }) }, { about: ['Права:    ls -ld · chmod 2770 · chown -R · chgrp · usermod -aG · id · sudo -u anna <команда>'] }),
      check(w) {
        const x = fork(w), m = x.hosts.app, as = (u, c) => sh(x, 'app', c, { user: u, cwd: '/' }).st === 0, k = m.fs['/srv/releases/deploy.key'], mine = (u) => (m.groups.deploy || []).includes(u);
        const key = !!k && as('anna', 'cat /srv/releases/deploy.key') && !as('anna', 'echo x >> /srv/releases/deploy.key') && k.o === 'root', none = !as('guest', 'cat /srv/releases/v42.tar') && !as('guest', 'ls /srv/releases') && !as('guest', 'touch /srv/releases/g'), a = as('anna', 'touch /srv/releases/a1'), grp = a && m.fs['/srv/releases/a1'].g === 'deploy', i = as('ivan', 'touch /srv/releases/i1 && rm /srv/releases/a1');
        return [[a && none, 'Команда працює з текою, guest не бачить нічого'], [grp, 'Нові файли отримують групу deploy'], [key && none, 'deploy.key: група читає, змінює лише root'], [i && mine('ivan') && mine('anna') && m.groups.docker.includes('ivan'), 'ivan у групах deploy і docker']];
      },
      hint: 'Групу теки міняє <code>chgrp</code>. Біт setgid (перша цифра <code>2</code> у <code>chmod 2770</code>) змушує нові файли успадковувати групу теки. Для ключа підходить <code>640</code>. У <code>usermod</code> літера <code>-a</code> обов’язкова, інакше <code>-G</code> замінить усі групи.',
      solution: 'ls -la /srv/releases\nsudo chgrp -R deploy /srv/releases\nsudo chmod 2770 /srv/releases\nsudo chmod 660 /srv/releases/v41.tar /srv/releases/v42.tar\nsudo chmod 640 /srv/releases/deploy.key\nsudo usermod -aG deploy ivan\nid ivan\nsudo -u anna touch /srv/releases/test\nsudo ls -l /srv/releases\nsudo -u guest ls /srv/releases',
      why: 'Права на теку означають інше, ніж на файл: <code>r</code> це список назв, <code>w</code> створення й видалення, <code>x</code> прохід усередину. Тому видалити чужий файл може кожен, хто має <code>w</code> на теку, навіть якщо сам файл йому не доступний. Для цього випадку є sticky bit, як у <code>/tmp</code>. Нова група діє лише після нового входу: <code>ivan</code> має перезайти. А щоб і сам файл був доступний групі на запис, потрібен ще <code>umask 002</code> або ACL за замовчуванням.',
    },
    {
      id: 'lx-iowait', title: 'Load 9, а процесор вільний', minutes: 9,
      text: [
        'Магазин відповідає повільно. <code>uptime</code> показує навантаження близько дев’яти, хоча ядер лише чотири, а процесор майже не зайнятий.',
        '1. З’ясуй, чого чекають процеси й хто це спричинив.',
        '2. Зупини винуватця зараз. Служба <code>shop</code> має працювати далі.',
        '3. Перенеси його щоденний запуск на 03:30 UTC. Таймер має лишитися ввімкненим.',
      ],
      world: () => world({ app: machine('app', { ips: nic('10.20.1.10'), cpus: 4, mem: { total: 8.2e9 }, users: { shop: user(990) }, files: { '/opt/shop/server': { svc: 'web', m: 0o755 }, '/etc/systemd/system/shop.service': unit('Shop', 'User=shop\nExecStart=/opt/shop/server\nRestart=on-failure'), '/usr/local/sbin/backup': { svc: 'backup', m: 0o755 }, '/etc/systemd/system/backup.service': unit('Backup of /srv/shop', 'ExecStart=/usr/local/sbin/backup --full /srv/shop', ''), '/etc/systemd/system/backup.timer': '[Unit]\nDescription=Daily backup\n\n[Timer]\nOnCalendar=*-*-* 10:00:00\n\n[Install]\nWantedBy=timers.target\n' }, up: ['shop', 'backup.timer', 'backup'], enabled: ['shop', 'backup.timer'] }) }, { about: ABOUT_SYS }),
      check(w) { const m = w.hosts.app, cal = (SYS.conf(m, 'backup.timer').Timer?.OnCalendar || []), t = cal.length === 1 && SYS.next(cal[0], NOW), good = !!t && new Date(t).toISOString().slice(11, 16) === '03:30' && SYS.next(cal[0], t) - t === DAY; return [[!m.procs.some((p) => p.io) && Number(SYS.loadavg(m)[0]) < 2, 'Навантаження спало'], [on(m, 'shop') && !m.procs.some((p) => p.io), 'Служба shop працює'], [good, 'Копія запускатиметься щодня о 03:30'], [good && on(m, 'backup.timer') && auto(m, 'backup.timer'), 'Таймер активний і ввімкнений']]; },
      hint: 'У <code>top</code> або <code>vmstat 1</code> дивись стовпець <code>wa</code>, а <code>iostat -xz 1</code> покаже зайнятість диска. Процеси, що чекають на диск, мають стан <code>D</code>: <code>ps -eo pid,stat,comm,cmd</code> або <code>sudo iotop</code>. Розклад: <code>systemctl list-timers</code> і <code>OnCalendar=</code> у <code>backup.timer</code>.',
      solution: 'uptime\nvmstat 1 3\niostat -xz 1\nps -eo pid,stat,pcpu,cmd --sort=-pcpu\nsystemctl list-timers\nsudo systemctl stop backup.service\nsudo sed -i \'s/10:00:00/03:30:00/\' /etc/systemd/system/backup.timer\nsudo systemctl daemon-reload\nsudo systemctl restart backup.timer\nsystemctl list-timers\nuptime',
      why: 'У Linux load average рахує не лише тих, хто хоче процесор, а й тих, хто чекає на диск у стані <code>D</code>. Тому високе навантаження за вільного CPU веде до диска або мережевого сховища. Стовпець <code>wa</code> це підтверджує, а <code>iostat</code> називає пристрій. Процес у стані <code>D</code> не реагує навіть на <code>kill -9</code>, доки не закінчиться операція, тож краще зупиняти службу. Окрім розкладу, копії варто дати нижчий пріоритет: <code>IOSchedulingClass=idle</code> у секції <code>[Service]</code>.',
    },
  );
})();
