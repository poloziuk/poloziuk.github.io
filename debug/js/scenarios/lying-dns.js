/*
 * Сценарій: «DNS, який бреше»
 *
 * Що зламано насправді: два дні тому магазин переїхав на новий балансувальник (203.0.113.10).
 * A-запис змінили у файлі зони на ns1, але не збільшили serial у SOA. Тому вторинний ns2
 * вважає, що нічого не змінилося, і досі віддає стару адресу (198.51.100.7).
 * Поки старий балансувальник працював, ніхто цього не бачив. Сьогодні о 09:00 його вимкнули.
 *
 * Полагодити можна так:
 *   - збільшити serial у зоні на ns1 і виконати rndc reload   (правильний фікс)
 *   - rndc retransfer example.com на ns2                       (працює, але serial лишається старим)
 */
(function () {
  const NEW = '203.0.113.10', OLD = '198.51.100.7', SERIAL = 2026112301;
  const ZONE = '/etc/bind/zones/db.example.com';
  const zoneText = [
    '$TTL 300', '@       IN  SOA  ns1.example.com. hostmaster.example.com. (', `                 ${SERIAL} ; serial`, '                 3600       ; refresh', '                 900        ; retry', '                 1209600    ; expire', '                 300 )      ; negative ttl',
    '        IN  NS   ns1.example.com.', '        IN  NS   ns2.example.com.', 'ns1     IN  A    192.0.2.53', 'ns2     IN  A    192.0.2.54', `shop    IN  A    ${NEW}`, 'www     IN  CNAME shop',
  ].join('\n');

  const initialState = () => ({ host: null, root: false, file: zoneText, ns1: { serial: SERIAL, a: NEW }, ns2: { serial: SERIAL, a: OLD }, queries: 0, logs1: [], logs2: [], fixKind: null });
  const isBroken = (s) => s.ns1.a !== NEW || s.ns2.a !== NEW;
  const parse = (t) => ({ serial: Number((t.match(/(\d+)\s*;\s*serial/) || [])[1]), a: (t.match(/^shop\s+(?:\d+\s+)?IN\s+A\s+(\S+)/m) || [])[1] });
  const valid = (z) => Number.isInteger(z.serial) && z.serial > 0 && z.serial <= 4294967295 && /^\d+\.\d+\.\d+\.\d+$/.test(z.a || '');
  const res = (out, extra = {}) => ({ out, ...extra });

  // Резолвери кешують те, що їм дав один із двох серверів імен.
  const flip = (s) => (s.queries++ % 2 ? s.ns1.a : s.ns2.a);
  const RESOLVERS = { '8.8.8.8': (s) => s.ns1.a, '1.1.1.1': (s) => s.ns2.a, '9.9.9.9': (s) => s.ns2.a, 'ns1.example.com': (s) => s.ns1.a, '192.0.2.53': (s) => s.ns1.a, 'ns2.example.com': (s) => s.ns2.a, '192.0.2.54': (s) => s.ns2.a };
  const authOf = (srv) => (['ns1.example.com', '192.0.2.53'].includes(srv) ? 'ns1' : ['ns2.example.com', '192.0.2.54'].includes(srv) ? 'ns2' : null);
  const soaLine = (n) => `ns1.example.com. hostmaster.example.com. ${n.serial} 3600 900 1209600 300`;

  function clueFor(srv, a, broken) {
    if (!broken) return null;
    if (authOf(srv) === 'ns2') return 'ns2old';
    if (authOf(srv) === 'ns1') return 'ns1new';
    return a === OLD ? 'twoIPs' : null;
  }

  function dig(c, s) {
    const srv = (c.match(/@(\S+)/) || [])[1]?.replace(/\.$/, '').replace(/^(ns[12])$/, '$1.example.com');
    if (srv && !RESOLVERS[srv]) return res(`{r};; communications error to ${srv}#53: timed out{/} {d}(спробуй 8.8.8.8, 1.1.1.1, ns1.example.com, ns2.example.com){/}`);
    const short = /\+short/.test(c), auth = authOf(srv);
    const words = c.split(' ').slice(1).filter((w) => !/^[@+-]/.test(w));
    const type = (words.find((w) => /^(a|aaaa|ns|soa|cname|mx|txt|any)$/i.test(w)) || 'a').toUpperCase();
    const name = (words.find((w) => w.includes('.')) || '').replace(/\.$/, '');
    if (/\+nssearch/.test(c)) return res([`SOA ${soaLine(s.ns1)} from server 192.0.2.53 in 11 ms.`, `SOA ${soaLine(s.ns2)} from server 192.0.2.54 in 14 ms.`].join('\n'), { clue: isBroken(s) ? 'serialSame' : null });
    if (/\+trace/.test(c)) {
      const n = s.queries++ % 2 ? 'ns1' : 'ns2';
      return res(['.                 518400  IN  NS  a.root-servers.net.', 'com.              172800  IN  NS  a.gtld-servers.net.', 'example.com.      172800  IN  NS  ns1.example.com.', 'example.com.      172800  IN  NS  ns2.example.com.', `{b}shop.example.com. 300     IN  A   ${s[n].a}{/}`, `;; Received 61 bytes from ${n === 'ns1' ? '192.0.2.53' : '192.0.2.54'}#53(${n}.example.com) in 12 ms`].join('\n'), { clue: isBroken(s) && n === 'ns2' ? 'ns2old' : null });
    }
    if (!/(^|\.)example\.com$/.test(name)) return res(name ? `;; status: NXDOMAIN {d}(симулятор знає лише зону example.com){/}` : '{d}Формат: dig [@сервер] shop.example.com [тип] [+short]{/}');
    if (type === 'NS') return res(short ? 'ns1.example.com.\nns2.example.com.' : 'example.com.   3600  IN  NS  ns1.example.com.\nexample.com.   3600  IN  NS  ns2.example.com.', { clue: 'twoNs' });
    if (type === 'SOA') {
      const n = s[auth || (s.queries++ % 2 ? 'ns1' : 'ns2')];
      return res((short ? '' : 'example.com.   3600  IN  SOA  ') + soaLine(n), { clue: isBroken(s) && auth && s.ns1.serial === s.ns2.serial ? 'serialSame' : null });
    }
    if (type !== 'A' && type !== 'ANY') return res(`;; status: NOERROR, ANSWER: 0 {d}(записів ${type} немає){/}`);
    if (/^ns[12]\./.test(name)) return res(name.startsWith('ns1') ? '192.0.2.53' : '192.0.2.54');
    if (!/^(shop|www)\./.test(name)) return res(';; status: NXDOMAIN');
    const a = srv ? RESOLVERS[srv](s) : flip(s);
    const ttl = auth ? 300 : 20 + Math.floor(Math.random() * 270);
    const extra = { clue: clueFor(srv, a, isBroken(s)) };
    if (short) return res(a, extra);
    return res([`;; ->>HEADER<<- opcode: QUERY, status: NOERROR; flags: qr ${auth ? '{b}aa{/} rd' : 'rd ra'}; ANSWER: 1`, '', ';; ANSWER SECTION:', `${name}.   ${ttl}   IN   A   {b}${a}{/}`, '', `;; SERVER: ${srv || '10.0.0.2'}#53`].join('\n'), extra);
  }

  function curl(c, s) {
    if (!/example\.com|203\.0\.113\.10|198\.51\.100\.7/.test(c)) return res('{r}curl: (6) Could not resolve host{/}');
    const pinned = (c.match(/--(?:resolve|connect-to)[ =]\S*?(203\.0\.113\.10|198\.51\.100\.7)/) || c.match(/https?:\/\/(203\.0\.113\.10|198\.51\.100\.7)/) || [])[1];
    const ip = pinned || flip(s);
    const v = /\s-\w*v/.test(c) ? `*   Trying ${ip}:443...\n` : '';
    if (ip === OLD) return res(`${v}{r}curl: (28) Failed to connect to shop.example.com port 443 after 10001 ms: Timeout was reached{/}\n{d}# підключався до ${ip}{/}`, { clue: 'oldDead' });
    return res(`${v}HTTP/2 {g}200{/}\nserver: nginx\ncontent-type: text/html; charset=utf-8\n{d}# підключався до ${ip}{/}`, { clue: pinned ? 'newOk' : null });
  }

  function onHost(c, s) {
    const me = s.host, n = s[me], root = s.root || /^sudo /.test(c);
    const cmd = c.replace(/^sudo /, '');
    const log = (l) => s[me === 'ns1' ? 'logs1' : 'logs2'].push(l);
    if (/^(exit|logout)$/.test(cmd)) { if (s.root) { s.root = false; return res('logout'); } s.host = null; return res(`Connection to ${me} closed.`); }
    if (/^sudo (-i|-s|su)$/.test(c)) { s.root = true; return res(''); }
    if (cmd === 'whoami') return res(root ? 'root' : 'oncall');
    if (cmd === 'hostname') return res(`${me}.example.com`);
    if (/^(cd|pwd)\b/.test(cmd)) return res('{d}Симулятор працює з повними шляхами, cd не потрібен.{/}');
    if (/^ls\b/.test(cmd)) {
      if (me === 'ns1') return res(/zones/.test(cmd) ? 'db.example.com' : /bind/.test(cmd) ? 'named.conf  named.conf.local  zones' : '{d}Файли DNS лежать у /etc/bind{/}');
      return res(/cache|bind/.test(cmd) ? (/cache/.test(cmd) ? 'db.example.com.secondary' : 'named.conf  named.conf.local') : '{d}Файли DNS лежать у /etc/bind та /var/cache/bind{/}');
    }
    if (/^(cat|less|more|head|tail)\b/.test(cmd)) {
      if (/named\.conf/.test(cmd)) return res(me === 'ns1' ? `zone "example.com" {\n  type primary;\n  file "${ZONE}";\n  allow-transfer { 192.0.2.54; };\n  also-notify { 192.0.2.54; };\n};` : 'zone "example.com" {\n  {b}type secondary;{/}\n  primaries { 192.0.2.53; };\n  file "/var/cache/bind/db.example.com.secondary";\n};', { clue: me === 'ns2' ? 'secondary' : null });
      if (me === 'ns1' && cmd.includes('db.example.com')) return res(s.file.replace(/^(shop.*)$/m, '{b}$1{/}').replace(/(\d+ ; serial)/, '{b}$1{/}'), { clue: 'zoneFile' });
      if (me === 'ns2' && /secondary/.test(cmd)) return res('{d}(двійковий формат, його читає лише named){/}');
      return res(`{r}cat: ${cmd.split(' ').slice(1).pop() || ''}: No such file or directory{/}`);
    }
    if (/^git\b/.test(cmd)) {
      if (me !== 'ns1') return res('{r}fatal: not a git repository{/}');
      const diff = ['commit 4f1c2ab', 'Date:   Tue Nov 24 16:12:09 2026', '', '    shop: move to new load balancer', '', `{r}-shop    IN  A    ${OLD}{/}`, `{g}+shop    IN  A    ${NEW}{/}`];
      if (/show|diff|-p\b/.test(cmd)) return res(diff.join('\n') + '\n{d}# рядок із serial у цьому коміті не змінювався{/}', { clue: 'gitlog' });
      if (/log/.test(cmd)) return res('4f1c2ab  2026-11-24 16:12  shop: move to new load balancer\n9b0e7d1  2026-11-23 11:03  add ns2 to NS records, bump serial\n{d}# деталі: git show{/}', { clue: 'changed' });
      return res('{d}Спробуй git log або git show.{/}');
    }
    let m;
    if ((m = cmd.match(/^sed\b.*?(['"])s(.)(.+?)\2(.*?)\2g?\1\s*(\S*)/))) {
      if (me !== 'ns1') return res('{r}sed: на ns2 немає файлу зони, він отримує її з ns1{/}');
      if (!/ -\w*i/.test(cmd)) return res('{d}Щоб змінити файл, додай -i: sed -i \'s/старе/нове/\' ' + ZONE + '{/}');
      if (!m[5].includes('db.example.com')) return res(`{r}sed: can't read ${m[5] || ''}: No such file or directory{/}`);
      if (!root) return res(`{r}sed: couldn't open temporary file: Permission denied{/} {d}(потрібен sudo){/}`);
      const from = m[3].replace(/\\(.)/g, '$1');
      if (!s.file.includes(from)) return res('{y}Файл не змінився: такого тексту в ньому немає.{/}');
      s.file = s.file.split('\n').map((l) => l.replace(from, () => m[4].replace(/\\(.)/g, '$1'))).join('\n');
      return res(`{d}Файл змінено. Щоб named його перечитав: rndc reload{/}`);
    }
    if (/^(vim?|nano|ed)\b/.test(cmd)) return res(`{d}Редактора в цьому симуляторі немає. Заміни текст через sed -i 's/старе/нове/' ${ZONE}{/}`);
    if (/^named-checkzone\b/.test(cmd)) { const z = parse(s.file); return res(me !== 'ns1' ? '{r}файл зони є лише на ns1{/}' : valid(z) ? `zone example.com/IN: loaded serial ${z.serial}\n{g}OK{/}` : '{r}zone example.com/IN: not loaded due to errors.{/}'); }
    if (/^(journalctl|tail .*named|grep .*named)/.test(cmd)) {
      const base = me === 'ns1'
        ? ['Nov 24 16:12:31 ns1 named[611]: received control channel command \'reload\'', `Nov 24 16:12:31 ns1 named[611]: {y}zone example.com/IN: zone serial (${SERIAL}) unchanged. zone may fail to transfer to secondaries.{/}`, `Nov 24 16:12:31 ns1 named[611]: zone example.com/IN: loaded serial ${SERIAL}`]
        : [`Nov 24 16:12:31 ns2 named[588]: client 192.0.2.53: received notify for zone 'example.com'`, `Nov 24 16:12:31 ns2 named[588]: {y}zone example.com/IN: notify from 192.0.2.53: serial ${SERIAL}: zone is up to date{/}`];
      return res([...base, ...(me === 'ns1' ? s.logs1 : s.logs2)].join('\n'), { clue: 'serialSame' });
    }
    if ((m = cmd.match(/^(?:rndc\s+(\w+)|(?:systemctl|service)\s+(?:(restart|reload|status)\s+(?:named|bind9)|(?:named|bind9)\s+(restart|reload|status)))/))) {
      const verb = m[1] || m[2] || m[3];
      if (verb === 'status' || verb === 'zonestatus') return res(m[1] ? `name: example.com\ntype: ${me === 'ns1' ? 'primary' : 'secondary'}\nserial: ${n.serial}` : '● named.service - BIND Domain Name Server\n     Active: {g}active (running){/} since Sun 2026-10-04', { clue: m[1] && me === 'ns2' ? 'secondary' : null });
      if (!root) return res(`{r}${m[1] ? 'rndc: connection refused' : 'Access denied'}{/} {d}(потрібен sudo){/}`);
      if (verb === 'retransfer') {
        if (me === 'ns1') return res("{r}rndc: 'retransfer' failed: not a secondary zone{/}");
        s.ns2 = { ...s.ns1 };
        log(`ns2 named[588]: zone example.com/IN: Transfer started (forced). transferred serial ${s.ns2.serial}`);
        if (!isBroken(s) && !s.fixKind) s.fixKind = 'retransfer';
        return res('', { changed: true });
      }
      if (verb === 'notify' || verb === 'refresh') return res(`{d}ns2 порівняв serial: ${s.ns1.serial} проти ${s.ns2.serial}. ${s.ns1.serial > s.ns2.serial ? 'Зону оновлено.' : 'Однакові, тож копіювати нічого.'}{/}`, { clue: 'serialSame' });
      if (!['reload', 'restart', 'reconfig'].includes(verb)) return res(`{r}rndc: '${verb}' у симуляторі не підтримується{/} {d}(є reload, status, zonestatus, notify, retransfer){/}`);
      if (me === 'ns2') return res(m[1] ? 'server reload successful\n{d}# ns2 перечитав свою копію зони. serial такий самий, як на ns1, тож нову копію він не просив{/}' : '{d}# ns2 запустився зі збереженою копією зони, адреса та сама{/}');
      const z = parse(s.file);
      if (!valid(z)) return res("{r}rndc: 'reload' failed: bad zone{/} {d}(стара версія зони далі працює, перевір named-checkzone){/}");
      const same = z.serial === s.ns1.serial;
      s.ns1 = z;
      log(`ns1 named[611]: zone example.com/IN: ${same ? `{y}zone serial (${z.serial}) unchanged. zone may fail to transfer to secondaries.{/}` : `loaded serial ${z.serial}; sending notifies`}`);
      if (z.serial > s.ns2.serial) {
        s.ns2 = { ...z };
        s.logs2.push(`ns2 named[588]: zone example.com/IN: transferred serial ${z.serial}`);
        if (!isBroken(s) && !s.fixKind) s.fixKind = 'serial';
        return res(`zone reload queued\n{d}# ns2 отримав notify і забрав зону з serial ${z.serial}{/}`, { changed: true });
      }
      return res(`zone reload queued\n${same ? '{y}# serial не змінився, тож ns2 нову копію не забрав{/}' : `{y}# serial ${z.serial} менший, ніж на ns2 (${s.ns2.serial}), тож ns2 його ігнорує{/}`}`, { changed: true, clue: same ? 'serialSame' : null });
    }
    if (/^(ps|uptime|df|free|top)\b/.test(cmd)) return res('{d}Сервер здоровий: навантаження низьке, місце на диску є.{/}');
    if (/^ssh\b/.test(cmd)) return res('{d}Спершу вийди з цього сервера: exit{/}');
    return null;
  }

  function run(raw, s) {
    const c = raw.trim().replace(/\s+/g, ' ');
    let m;
    if (/^(sudo )?dig\b/.test(c)) return dig(c.replace(/^sudo /, ''), s);
    if (/^(nslookup|host)\b/.test(c)) { const w = c.split(' ').slice(1).filter((x) => !x.startsWith('-')); return w.length ? dig(`dig ${w[0]}${w[1] ? ' @' + w[1] : ''}`, s) : res('{d}Формат: nslookup shop.example.com [сервер]{/}'); }
    if (/^curl\b/.test(c)) return curl(c, s);
    if (/^(ping|traceroute|mtr|nc|telnet)\b/.test(c)) return /198\.51\.100\.7/.test(c) ? res('{r}Адреса 198.51.100.7 не відповідає{/}', { clue: 'oldDead' }) : res('{d}Краще перевіряй через curl: він покаже, до якої адреси підключався.{/}');
    if (/^openssl\b/.test(c)) return res('subject=CN = shop.example.com\nnotAfter=Feb 14 08:21:07 2027 GMT\n{g}Verify return code: 0 (ok){/}', { clue: 'tlsok' });
    if (/^whois\b/.test(c)) return res('Domain Name: EXAMPLE.COM\nRegistry Expiry Date: 2028-08-13\nName Server: NS1.EXAMPLE.COM\nName Server: NS2.EXAMPLE.COM', { clue: 'twoNs' });
    if (/^cat (\.\/|~\/)?(changelog|changes)/i.test(c)) return res('2026-11-24 16:15  Магазин переїхав на новий балансувальник 203.0.113.10\n2026-11-26 09:00  Старий балансувальник 198.51.100.7 вимкнено', { clue: 'changed' });
    if (s.host) return onHost(c, s);
    if ((m = c.match(/^ssh (?:-\S+ )*(?:\w+@)?(ns[12])(?:\.example\.com)?(?: (.+))?$/))) {
      s.host = m[1]; s.root = false;
      if (!m[2]) return res(`{d}Welcome to ${m[1]}.example.com (BIND 9.20){/}`);
      const r = onHost(m[2].replace(/^(["'])(.*)\1$/, '$2'), s); s.host = null; return r;
    }
    if (/^ssh\b/.test(c)) return res('{r}ssh: Could not resolve hostname{/} {d}(доступ є до ns1 і ns2){/}');
    if (/^ls\b/.test(c)) return res('changelog.txt');
    if (/^kubectl\b/.test(c)) return res('{d}Застосунок здоровий: запити, які доходять, отримують 200. Проблема до нього.{/}');
    if (/^(sudo )?(resolvectl|systemd-resolve|ipconfig|killall)\b/.test(c)) return res('{d}Твій кеш очищено. Кеші мільйонів інших людей так не очистиш.{/}');
    return null;
  }

  window.SCENARIOS = window.SCENARIOS || {};
  window.SCENARIOS['lying-dns'] = {
    id: 'lying-dns', title: 'DNS, який бреше', difficulty: 'Середній', tags: ['DNS', 'BIND', 'Networking'],
    clockStart: '2026-11-26T09:20:00', pipes: true,
    prompt: (s) => (s.host ? `${s.root ? 'root' : 'oncall'}@${s.host}:~${s.root ? '#' : '$'}` : 'oncall@laptop:~$'),
    termTitle: 'oncall@laptop — example.com',
    intro: { connected: 'Ноутбук чергового. Є ssh-доступ до серверів імен ns1 і ns2.', examples: ['dig shop.example.com', 'curl -I https://shop.example.com'], noFiles: 'Тут є лише changelog.txt.', noSsh: 'На ноутбуці sudo не потрібен.' },
    messages: { goal: 'Повернути сайт усім користувачам', fixed: 'Обидва сервери імен дають робочу адресу. Кеші резолверів оновляться за кілька хвилин (TTL 300).', broken: 'Сервери імен знову віддають неробочу адресу.' },
    chart: {
      title: 'Користувачі, у яких сайт не відкривається', legend: 'останні 30 хв · пунктир = 09:00', marker: 10, limit: 5,
      seed: (i) => (i < 10 ? Math.random() * 0.5 : 46 + Math.random() * 8),
      next: (s, last) => (isBroken(s) ? 46 + Math.random() * 8 : last > 2 ? last * 0.6 : Math.random() * 0.5),
    },
    penalty: { retransfer: 75 },
    briefing: {
      alert: 'shop.example.com: сайт не відкривається приблизно у половини користувачів',
      source: 'Служба підтримки · severity: critical',
      story: [
        'Четвер, 09:20. З дев’ятої ранку підтримка отримує скарги: магазин <b>не відкривається</b>, браузер довго чекає і здається.',
        'Але в іншої половини людей усе чудово. У тебе теж: раз відкривається, раз ні.',
        'Команда розробки каже: «Сьогодні ми <b>нічого не змінювали</b>». На балансувальнику й серверах помилок немає.',
        'Знайди, хто бреше, і зроби так, щоб сайт відкривався в усіх.',
      ],
    },
    architecture: [
      { id: 'users', label: 'Користувачі', sub: 'shop.example.com', cmd: 'curl -I https://shop.example.com' },
      { id: 'res', label: 'Резолвери', sub: '8.8.8.8, 1.1.1.1', cmd: 'dig @1.1.1.1 shop.example.com +short' },
      { id: 'ns1', label: 'ns1', sub: 'сервер імен', cmd: 'dig @ns1.example.com shop.example.com' },
      { id: 'ns2', label: 'ns2', sub: 'сервер імен', cmd: 'dig @ns2.example.com shop.example.com' },
      { id: 'lb', label: 'Балансувальник', sub: NEW, cmd: `curl -I --resolve shop.example.com:443:${NEW} https://shop.example.com` },
    ],
    nodeStatus: (s) => ({ users: isBroken(s) ? ['bad', '~50%'] : ['ok', 'OK'], res: isBroken(s) ? ['warn', 'по-різному'] : ['ok', 'OK'], ns1: ['ok', 'відповідає'], ns2: ['ok', 'відповідає'], lb: ['ok', 'OK'] }),
    clues: {
      twoIPs: `Різні резолвери дають <b>різні адреси</b>: одні ${NEW}, інші ${OLD}.`,
      twoNs: 'Зону example.com обслуговують <b>два сервери імен</b>: ns1 і ns2.',
      ns1new: `ns1 віддає нову адресу <b>${NEW}</b>.`,
      ns2old: `ns2 досі віддає <b>стару адресу ${OLD}</b>.`,
      oldDead: `Адреса ${OLD} <b>не відповідає</b>: з’єднання завмирає.`,
      newOk: `Якщо йти прямо на ${NEW}, сайт працює.`,
      serialSame: 'Serial зони <b>однаковий</b> на ns1 і ns2, хоча вміст різний.',
      secondary: 'ns2 вторинний: він копіює зону з ns1, лише коли serial <b>збільшився</b>.',
      zoneFile: 'У файлі зони на ns1 адреса вже нова. Там само стоїть serial.',
      gitlog: 'У коміті від 24 листопада змінили адресу, але <b>не змінили serial</b>.',
      changed: 'Магазин переїхав ще 24 листопада. А старий балансувальник вимкнули <b>сьогодні о 09:00</b>.',
      tlsok: 'TLS-сертифікат дійсний, справа не в ньому.',
    },
    keyClues: ['twoIPs', 'ns2old', 'oldDead', 'serialSame', 'changed'],
    hints: [
      'Повтори <code>dig +short shop.example.com</code> кілька разів або запитай різні резолвери: <code>@8.8.8.8</code> і <code>@1.1.1.1</code>. Чи однакова відповідь?',
      'Запитай самі сервери імен: <code>dig @ns1.example.com shop.example.com</code> і те саме з <code>@ns2.example.com</code>. Потім порівняй їхній serial: <code>dig +nssearch example.com</code>.',
      `Вторинний сервер забирає зону, лише коли serial зріс. На ns1 збільш його і перечитай зону:<br><code>ssh ns1</code><br><code>sudo sed -i 's/${SERIAL}/2026112601/' ${ZONE}</code><br><code>sudo rndc reload example.com</code>`,
    ],
    diagnosis: {
      question: 'Чому сайт не відкривається в половини людей?', correct: 'serial',
      options: [
        { id: 'lb', text: 'Новий балансувальник перевантажений і відкидає частину з’єднань', why: `Якщо йти прямо на ${NEW}, відповідь завжди 200. Не працює інша адреса.` },
        { id: 'isp', text: 'Проблема в одного з інтернет-провайдерів', why: 'Помилка залежить не від провайдера, а від того, яку адресу віддав DNS. Спробуй curl кілька разів зі свого ноутбука.' },
        { id: 'serial', text: 'Зону змінили без нового serial, тому ns2 роздає стару адресу' },
        { id: 'ttl', text: 'Завеликий TTL: старі записи ще живуть у кешах', why: 'TTL лише 300 секунд, а зміна була два дні тому. До того ж стару адресу віддає сам ns2, а не кеш.' },
        { id: 'domain', text: 'Закінчилась реєстрація домену', why: 'whois показує термін до 2028 року. І тоді сайт зник би в усіх.' },
      ],
    },
    isBroken, initialState, run,
    completions: (s) => ['dig', 'curl', 'ssh', 'ns1', 'ns2', 'ns1.example.com', 'ns2.example.com', '@ns1.example.com', '@ns2.example.com', '@8.8.8.8', '@1.1.1.1', 'shop.example.com', 'example.com', 'https://shop.example.com', '+short', '+trace', '+nssearch', 'SOA', 'NS', 'whois', 'changelog.txt', 'help', 'hint', 'clear', ...(s.host ? ['sudo', 'rndc', 'reload', 'retransfer', 'zonestatus', 'journalctl', 'named-checkzone', 'git', 'log', 'show', 'cat', 'sed', ZONE, '/etc/bind/named.conf.local', 'exit'] : [])],
    help: [
      '{b}Що можна робити в симуляторі{/}',
      '  {c}dig{/} [@сервер] shop.example.com [A | NS | SOA] [+short]   {d}сервери: 8.8.8.8, 1.1.1.1, ns1, ns2{/}',
      '  {c}dig{/} +trace shop.example.com  ·  {c}dig{/} +nssearch example.com',
      '  {c}curl{/} -I https://shop.example.com   {d}[--resolve shop.example.com:443:<ip>]{/}',
      '  {c}whois{/} example.com  ·  {c}cat{/} changelog.txt  ·  {c}openssl s_client{/} …',
      '  {c}ssh{/} ns1 | ns2, а там:',
      '     {c}cat{/} /etc/bind/named.conf.local  ·  {c}ls{/} /etc/bind/zones  ·  {c}git{/} log | show',
      '     {c}journalctl{/} -u named  ·  {c}named-checkzone{/} example.com <файл>',
      "     {c}sudo sed -i{/} 's/старе/нове/' <файл>  ·  {c}sudo rndc{/} reload | retransfer | zonestatus example.com",
      '     {c}exit{/}, щоб повернутися на ноутбук',
      '  Після {c}|{/} працюють grep, head, tail, sort, wc',
    ].join('\n'),
    postmortem: (s) => ({
      what: `24 листопада магазин переїхав на новий балансувальник, і адресу в зоні на ns1 змінили. Але <b>serial у SOA лишився старим</b>. Вторинний ns2 порівнює саме serial, тому вирішив, що нічого не змінилося, і далі роздавав ${OLD}. Два дні обидві адреси працювали, і ніхто цього не бачив. Сьогодні о 09:00 старий балансувальник вимкнули, і всі, кому відповідав ns2, потрапили в нікуди.`,
      fix: { serial: 'Ти збільшив serial і перечитав зону, а ns2 сам забрав нову копію. Це правильний фікс: сервери знову синхронізовані, і наступні зміни теж дійдуть.', retransfer: 'Ти змусив ns2 забрати зону примусово через <code>rndc retransfer</code>. Сайт ожив, але причина лишилась: serial досі старий, тож наступна зміна без нового serial знову не дійде до ns2.' }[s.fixKind] || '',
      why: 'Моніторинг перевіряв сайт з одного місця, через один резолвер, якому пощастило з ns1. Обидва сервери імен «працювали»: відповідали швидко і без помилок. Просто один із них відповідав неправду.',
      prevent: ['Генерувати serial автоматично: у CI або через DNS-провайдера, а не руками.', 'Після кожної зміни порівнювати відповіді всіх серверів імен: <code>dig +nssearch</code> плюс сам запис.', 'Перед вимкненням старої адреси перевіряти, чи йде на неї трафік. Якщо йде, хтось про неї ще знає.', 'Звертати увагу на попередження named «zone serial unchanged»: воно було в журналі від першого дня.'],
    }),
  };
})();
