/* Мережа між машинами світу: адреси, маршрути, ufw, DNS, TLS, HTTP, nginx і tcpdump.
 * Машина: ips [{dev, ip, len}], routes [{dst, via, dev}], fw { on, rules }, procs[].listen [{ip, port, app}].
 * Світ: dns { адреса сервера: { ім’я: [{type, value, ttl}] } }, gw { адреса: { name, reach: [cidr], drop } }, flows [{from, to, port}]. */
(function () {
  const { flags, die, V, ab, strftime, when, sh: runOn, DAY } = window.BOX, BIN = window.BIN, SVC = window.SVC, { Flow } = window.BASH;
  const HTTP = (window.HTTP = {});
  const num = (ip) => ip.split('.').reduce((n, x) => n * 256 + Number(x), 0), str = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');
  const isIp = (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s.split('.').every((x) => +x < 256);
  const cidr = (s) => { const [a, l] = s.split('/'), len = l === undefined ? 32 : Number(l); if (!isIp(a) || !(len >= 0 && len <= 32)) return null; const size = 2 ** (32 - len), at = num(a); return { at, base: at - (at % size), size, len, end: at - (at % size) + size - 1 }; };
  const inside = (ip, s) => { const c = s === 'default' || s === 'any' ? cidr('0.0.0.0/0') : cidr(s), n = num(ip); return !!c && n >= c.base && n <= c.end; };
  const root = (c, t) => { if (c.user !== 'root') die(t || 'Operation not permitted (потрібен sudo)'); };

  // ---------- шлях пакета ----------
  const table = (m) => [...(m.ips || []).map((x) => ({ dst: `${str(cidr(`${x.ip}/${x.len}`).base)}/${x.len}`, dev: x.dev, src: x.ip, link: true })), ...(m.routes || [])];
  const route = (m, ip) => table(m).filter((r) => inside(ip, r.dst === 'default' ? '0.0.0.0/0' : r.dst)).sort((a, b) => (b.dst === 'default' ? 0 : cidr(b.dst).len) - (a.dst === 'default' ? 0 : cidr(a.dst).len) || (a.metric || 0) - (b.metric || 0))[0];
  const src = (m, r) => r.src || (m.ips.find((x) => x.dev === r.dev) || m.ips[0]).ip;
  const own = (m, ip) => ip.startsWith('127.') || (m.ips || []).some((x) => x.ip === ip);
  const owner = (w, ip) => Object.values(w.hosts).find((h) => (h.ips || []).some((x) => x.ip === ip));
  const fwok = (m, from, port) => { if (!m.fw?.on) return true; const r = m.fw.rules.find((x) => (x.port === null || x.port === port) && (x.from === 'any' || inside(from, x.from))); return r ? r.act === 'allow' : false; };
  /* Чи доходить пакет від m до ip; повертає маршрут і причину. */
  function way(w, m, ip) {
    const r = route(m, ip); if (!r) return { s: 'unreach' };
    const from = src(m, r), to = owner(w, ip);
    if (r.via) { const g = (w.gw || {})[r.via]; if (!g || g.down || !g.reach.some((x) => inside(ip, x))) return { s: 'timeout', r, from }; }
    if (!to || to.down) return { s: r.via ? 'timeout' : 'nohost', r, from };
    return { s: 'ok', r, from, to };
  }
  function connect(m, ip, port) {
    const w = m.w;
    if (own(m, ip)) { const p = m.procs.find((x) => (x.listen || []).some((l) => l.port === port && (l.ip === '0.0.0.0' || l.ip === ip || (l.ip === '127.0.0.1' && ip.startsWith('127.'))))); return p ? { s: 'open', to: m, proc: p, l: p.listen.find((l) => l.port === port), from: ip } : { s: 'refused', to: m, from: ip }; }
    const p = way(w, m, ip); if (p.s !== 'ok') return p;
    const { to, from } = p;
    if (!fwok(to, from, port)) return { ...p, s: 'timeout', at: 'fw' };
    const back = way(w, to, from); if (back.s !== 'ok') return { ...p, s: 'timeout', at: 'back' };
    const proc = to.procs.find((x) => (x.listen || []).some((l) => l.port === port && (l.ip === '0.0.0.0' || l.ip === ip)));
    if (!proc && port === 22) return { ...p, s: 'open', proc: { comm: 'sshd' }, l: { app: 'ssh' } };
    return proc ? { ...p, s: 'open', proc, l: proc.listen.find((l) => l.port === port && (l.ip === '0.0.0.0' || l.ip === ip)) } : { ...p, s: 'refused' };
  }

  // ---------- DNS ----------
  const ns = (m) => ((m.fs['/etc/resolv.conf']?.t || '').match(/^\s*nameserver\s+(\S+)/m) || [])[1];
  function dns(m, name, type, server) { // одна відповідь сервера, із проходом по CNAME
    const w = m.w, s = server || ns(m); if (!s) return { s: 'fail' };
    if (!own(m, s) && way(w, m, s).s !== 'ok' && !(w.dns?.[s] && way(w, m, s).s !== 'unreach')) return { s: 'fail', server: s };
    const z = (s === '127.0.0.11' && m.zone) || w.dns?.[s]; /* 127.0.0.11: DNS усередині мережі Docker */ if (!z) return { s: 'fail', server: s };
    const out = []; let n = name.replace(/\.$/, '');
    for (let i = 0; i < 6; i++) { const rs = z[n]; if (!rs) return { s: out.length ? 'ok' : 'nx', out, server: s }; const hit = rs.filter((r) => r.type === type); if (hit.length) { out.push(...hit.map((r) => ({ name: n, ...r }))); break; } const cn = rs.find((r) => r.type === 'CNAME'); if (!cn) break; out.push({ name: n, ...cn }); n = cn.value.replace(/\.$/, ''); }
    return { s: 'ok', out, server: s };
  }
  function resolve(m, name) {
    if (isIp(name)) return name; if (name === 'localhost') return '127.0.0.1';
    const h = (m.fs['/etc/hosts']?.t || '').split('\n').map((l) => l.replace(/#.*/, '').trim().split(/\s+/)).find((x) => x.length > 1 && x.slice(1).includes(name)); if (h) return h[0];
    if (name === m.name) return m.ips?.[0]?.ip || '127.0.1.1';
    const r = dns(m, name, 'A'), a = (r.out || []).filter((x) => x.type === 'A'); if (a.length) return a[(m._rr = (m._rr || 0) + 1) % a.length].value;
    const near = m.w.hosts[name]; return near?.ips && !m.w.dns ? near.ips[0].ip : null;
  }

  // ---------- сертифікати: JSON у base64 замість ASN.1 ----------
  const pem = (o) => `-----BEGIN CERTIFICATE-----\n${btoa(JSON.stringify(o)).replace(/(.{64})/g, '$1\n').replace(/\n$/, '')}\n-----END CERTIFICATE-----\n`;
  const certs = (t) => [...String(t).matchAll(/-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/g)].map((x) => { try { return JSON.parse(atob(x[1].replace(/\s/g, ''))); } catch (e) { return die('unable to load certificate'); } });
  function verify(chain, name, now, trust) {
    const leaf = chain[0]; if (!leaf) return [21, 'unable to verify the first certificate'];
    let c = leaf; for (let i = 0; i < 5 && !trust.includes(c.issuer); i++) { const up = chain.find((x) => x.subject === c.issuer); if (!up || up === c) return c.issuer === c.subject ? [18, 'self-signed certificate'] : [20, 'unable to get local issuer certificate']; c = up; }
    if (now > Date.parse(leaf.to)) return [10, 'certificate has expired']; if (now < Date.parse(leaf.from)) return [9, 'certificate is not yet valid'];
    if (name && !(leaf.san || []).some((s) => s === name || (s.startsWith('*.') && name.split('.').slice(1).join('.') === s.slice(2)))) return [62, `no alternative certificate subject name matches target host name '${name}'`];
    return [0, 'ok'];
  }

  // ---------- nginx ----------
  function nginxParse(t) {
    const T = t.replace(/#[^\n]*/g, '').match(/"[^"]*"|'[^']*'|[{};]|[^\s{};]+/g) || []; let i = 0;
    const block = (top) => { const out = []; let cur = []; for (;;) { const x = T[i++]; if (x === undefined) { if (!top) die('unexpected end of file, expecting "}"'); if (cur.length) die(`directive "${cur[0]}" is not terminated by ";"`); return out; } if (x === '}') { if (top) die('unexpected "}"'); if (cur.length) die('unexpected "}"'); return out; } if (x === ';') { if (cur.length) out.push({ n: cur[0], a: cur.slice(1) }); cur = []; } else if (x === '{') { out.push({ n: cur[0], a: cur.slice(1), b: block(false) }); cur = []; } else cur.push(x.replace(/^(["'])(.*)\1$/, '$2')); } };
    return block(true);
  }
  const KNOWN = new Set('server listen server_name location proxy_pass proxy_set_header proxy_read_timeout proxy_connect_timeout proxy_send_timeout proxy_next_upstream proxy_next_upstream_tries proxy_http_version upstream ssl_certificate ssl_certificate_key ssl_protocols return root index least_conn ip_hash keepalive access_log error_log add_header http2 try_files client_max_body_size zone random hash if rewrite'.split(' '));
  function nginxLoad(m) {
    const fs = ['/etc/nginx/conf.d', '/etc/nginx/sites-enabled'].flatMap((d) => m.vfs.names(d).map((n) => `${d}/${n}`)).filter((p) => /\.conf$|sites-enabled/.test(p)), o = { servers: [], up: {} };
    fs.forEach((p) => {
      const bad = (e) => die(`${e} in ${p}`); let tree; try { tree = nginxParse(m.vfs.read(p, 'root')); } catch (e) { bad(e.message); }
      const chk = (l) => l.forEach((x) => { if (x.n !== undefined && !KNOWN.has(x.n)) bad(`unknown directive "${x.n}"`); if (x.b && x.n !== 'upstream') chk(x.b); }); chk(tree);
      tree.filter((x) => x.n === 'upstream').forEach((x) => { o.up[x.a[0]] = { list: x.b.filter((y) => y.n === 'server').map((y) => ({ at: y.a[0], backup: y.a.includes('backup'), down: y.a.includes('down'), weight: Number((y.a.find((z) => /^weight=/.test(z)) || '=1').split('=')[1]) })), i: 0, dead: {} }; if (!o.up[x.a[0]].list.length) bad(`no servers are inside upstream "${x.a[0]}"`); });
      tree.filter((x) => x.n === 'server').forEach((x) => { const g = (n) => x.b.filter((y) => y.n === n), sv = { listen: g('listen').map((y) => ({ port: Number(y.a[0].split(':').pop()), ip: y.a[0].includes(':') ? y.a[0].split(':')[0] : '0.0.0.0', ssl: y.a.includes('ssl') })), names: g('server_name').flatMap((y) => y.a), loc: g('location').map((y) => ({ path: y.a[y.a.length - 1], eq: y.a[0] === '=', d: y.b })), d: x.b }; if (!sv.listen.length) sv.listen.push({ port: 80, ip: '0.0.0.0' }); const cf = g('ssl_certificate')[0]; if (sv.listen.some((l) => l.ssl)) { if (!cf) bad('no "ssl_certificate" is defined for the "listen ... ssl" directive'); const read = (q) => { const n = m.vfs.stat(q); if (!n) bad(`cannot load certificate "${q}": BIO_new_file() failed (No such file or directory)`); return n.t; }; sv.chain = certs(read(cf.a[0])); const kf = g('ssl_certificate_key')[0]; if (!kf) bad('no "ssl_certificate_key" is defined'); const k = read(kf.a[0]); if (!sv.chain[0] || !k.includes(sv.chain[0].key)) bad(`SSL_CTX_use_PrivateKey("${kf.a[0]}") failed (key values mismatch)`); } o.servers.push(sv); });
    });
    o.servers.forEach((s) => s.loc.forEach((l) => l.d.filter((y) => y.n === 'proxy_pass').forEach((y) => { const h = y.a[0].match(/^https?:\/\/([^/:]+)(:\d+)?/); if (!h) die(`invalid URL prefix in proxy_pass`); if (!o.up[h[1]] && !isIp(h[1]) && !resolve(m, h[1])) die(`host not found in upstream "${h[1]}"`); })));
    return o;
  }
  const listens = (o) => [...new Map(o.servers.flatMap((s) => s.listen).map((l) => [`${l.ip}:${l.port}`, { ip: l.ip, port: l.port, app: 'nginx', ssl: l.ssl }])).values()];
  SVC.nginx = ({ m, proc, say }) => { try { const o = nginxLoad(m); proc.conf = o; proc.listen = listens(o); proc.comm = 'nginx'; proc.cmd = 'nginx: master process /usr/sbin/nginx'; return 0; } catch (e) { say(`nginx: [emerg] ${e.message}`, 3); return 1; } };
  SVC['nginx:reload'] = ({ m, proc }) => { try { const o = nginxLoad(m); proc.conf = o; proc.listen = listens(o); proc.start = m.now; return 0; } catch (e) { window.SYS.log(m, 'nginx.service', `nginx: [emerg] ${e.message}`, 3, 'nginx', proc.pid); return 1; } };
  BIN.nginx = (c) => { root(c, '[alert] could not open error log file: Permission denied (потрібен sudo)'); const { o } = flags(c.a, ['s']); const p = c.m.procs.find((x) => x.unit === 'nginx.service'); if (o.t || o.T) { try { nginxLoad(c.m); } catch (e) { c.err(`nginx: [emerg] ${e.message}\nnginx: configuration file /etc/nginx/nginx.conf test failed\n`); return 1; } c.err('nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful\n'); return 0; } if (o.s === 'reload') { if (!p) die('[error] open() "/run/nginx.pid" failed (No such file or directory)'); return SVC['nginx:reload']({ m: c.m, proc: p }); } return die('у симуляторі є nginx -t і nginx -s reload'); };
  const alog = (m, path, line) => { const f = m.fs[path]; if (f) { f.t += line; f.mt = m.now; } };
  HTTP.nginx = (x) => {
    const { m, proc, req, port, from } = x, o = proc.conf, cand = o.servers.filter((s) => s.listen.some((l) => l.port === port)), s = cand.find((y) => y.names.includes(req.host)) || cand[0];
    const l = s.loc.filter((y) => (y.eq ? req.path === y.path : req.path.startsWith(y.path))).sort((a, b) => b.path.length - a.path.length)[0], d = l ? l.d : s.d, one = (n) => (d.find((y) => y.n === n) || s.d.find((y) => y.n === n))?.a;
    const done = (r) => { alog(m, '/var/log/nginx/access.log', `${from} - - [${strftime(m.now, '%d/%b/%Y:%T %z')}] "${req.method} ${req.path} HTTP/1.1" ${r.code} ${(r.body || '').length}\n`); return { headers: {}, ...r, headers_: r.headers, headers: { server: 'nginx/1.24.0', ...r.headers } }; }, elog = (t) => alog(m, '/var/log/nginx/error.log', `${strftime(m.now, '%Y/%m/%d %T')} [error] ${proc.pid}#0: ${t}, client: ${from}, request: "${req.method} ${req.path} HTTP/1.1"\n`);
    const ret = one('return'); if (ret && !(l && l.d.some((y) => y.n === 'proxy_pass'))) return done({ code: Number(ret[0]), body: ret[0][0] === '3' ? '' : `${ret[1] || ''}\n`, headers: ret[0][0] === '3' ? { location: (ret[1] || '').replace('$host', req.host).replace('$request_uri', req.path) } : {} });
    const pp = one('proxy_pass'), rt = one('root'); if (!pp && rt) { let p = m.vfs.abs(rt[0] + req.path.split('?')[0]); if (m.vfs.stat(p)?.d) p = `${p}/${(one('index') || ['index.html']).find((y) => m.vfs.stat(`${p}/${y}`)) || 'index.html'}`; const f = m.vfs.stat(p); if (f && !(f.m & 4)) { elog(`open() "${p}" failed (13: Permission denied)`); return done({ code: 403, body: '403 Forbidden\n' }); } return done(f ? { code: 200, body: f.t, headers: { 'content-type': /\.html$/.test(p) ? 'text/html' : 'text/plain' } } : { code: 404, body: '404 Not Found\n' }); } if (!pp) return done({ code: 404, body: '404 Not Found\n' });
    const u = pp[0].match(/^https?:\/\/([^/:]+)(?::(\d+))?/), up = o.up[u[1]];
    const hd = { ...req.headers, host: u[1], 'x-real-ip': undefined }; d.concat(s.d).filter((y) => y.n === 'proxy_set_header').forEach((y) => { hd[y.a[0].toLowerCase()] = y.a.slice(1).join(' ').replace('$host', req.host).replace('$remote_addr', from).replace('$proxy_add_x_forwarded_for', [req.headers['x-forwarded-for'], from].filter(Boolean).join(', ')).replace('$scheme', proc.listen.find((y) => y.port === port)?.ssl ? 'https' : 'http'); });
    const go = (at) => { const [h, p] = at.split(':'), ip = resolve(m, h), r = connect(m, ip, Number(p || 80)); if (r.s !== 'open') { elog(`connect() failed (${r.s === 'refused' ? '111: Connection refused' : '110: Connection timed out'}) while connecting to upstream, upstream: "http://${at}${req.path}"`); return { bad: r.s === 'refused' ? 502 : 504, ms: r.s === 'refused' ? 1 : 60000 }; } const lim = parseFloat(one('proxy_read_timeout')?.[0] || '60') * 1000, a = serve(r, { ...req, headers: hd }, Number(p || 80)); if ((a.ms || 0) > lim) { elog(`upstream timed out (110: Connection timed out) while reading response header from upstream, upstream: "http://${at}${req.path}"`); return { bad: 504, ms: lim }; } return a; };
    if (!up) { const a = go(`${u[1]}:${u[2] || 80}`); return done(a.bad ? { code: a.bad, body: `<h1>${a.bad}</h1>\n`, ms: a.ms } : a); }
    const live = up.list.filter((y) => !y.down && !y.backup).flatMap((y) => Array(y.weight).fill(y)), next = one('proxy_next_upstream'), again = !(next && next[0] === 'off'), tries = again ? up.list.length : 1; let a = null;
    for (let k = 0; k < tries; k++) { const y = live[up.i++ % live.length]; a = go(y.at); if (!a.bad) return done(a); }
    if (!live.length || a?.bad) { const b = up.list.find((y) => y.backup); if (b && again) { a = go(b.at); if (!a.bad) return done(a); } }
    return done({ code: a?.bad || 502, body: `<h1>${a?.bad || 502} ${a?.bad === 504 ? 'Gateway Time-out' : 'Bad Gateway'}</h1>\n`, ms: a?.ms });
  };
  const serve = (r, req, port) => { const f = HTTP[r.l.app]; if (!f) return { code: 0, raw: true }; const a = f({ m: r.to, w: r.to.w, proc: r.proc, req, port, from: r.from, opt: r.l }); return { code: 200, body: '', headers: {}, ...a }; };
  /* Простий застосунок: відповідає JSON і пише рядок у свій журнал. */
  HTTP.web = ({ m, proc, req, from, opt }) => { if (opt.log) alog(m, opt.log, `${strftime(m.now, '%FT%TZ')} ${req.method} ${req.path} client=${(req.headers['x-forwarded-for'] || from).split(',')[0]}\n`); const r = opt.paths?.[req.path.split('?')[0]] ?? opt.paths?.['*']; if (r && typeof r === 'object') return { ms: 12, ...r, body: r.json ? `${JSON.stringify(r.json)}\n` : r.body || '' }; return opt.paths && r === undefined ? { code: 404, body: '{"error":"not found"}\n' } : { ms: 12, body: `${typeof r === 'string' ? r : JSON.stringify({ app: opt.name || proc.comm, host: m.name })}\n` }; };

  /* Запит за адресою URL: { code, body, headers, ms, err: [код curl, текст] }. */
  function fetch(m, url, o) {
    o = { method: 'GET', headers: {}, ...o }; const u = url.match(/^(?:(https?):\/\/)?([^/:?#]+)(?::(\d+))?([/?][^#]*)?/); if (!u || (url.includes('://') && !u[1])) return { err: [1, `Protocol "${url.split(':')[0]}" not supported`] };
    const proto = u[1] || 'http', port = Number(u[3] || (proto === 'https' ? 443 : 80)), host = u[2], path = u[4] ? (u[4][0] === '?' ? `/${u[4]}` : u[4]) : '/', T = (o.timeout || 0) * 1000;
    const ip = o.resolve?.[`${host}:${port}`] || resolve(m, host); if (!ip) return { err: [6, `Could not resolve host: ${host}`] };
    const r = connect(m, ip, port); if (r.s === 'refused') return { ip, err: [7, `Failed to connect to ${host} port ${port} after 1 ms: Couldn't connect to server`] };
    if (r.s !== 'open') { if (r.s === 'unreach') return { ip, err: [7, `Failed to connect to ${host} port ${port}: Network is unreachable`] }; if (r.s === 'nohost') return { ip, err: [7, `Failed to connect to ${host} port ${port}: No route to host`] }; const w = (o.connect || o.timeout || 134) * 1000; Object.values(m.w.hosts).forEach((x) => { x.now += w; }); return { ip, ms: w, err: [28, `Failed to connect to ${host} port ${port} after ${w} ms: Timeout was reached`] }; }
    let tls = null;
    if (proto === 'https') { const chain = r.proc.conf?.servers.find((s) => s.listen.some((l) => l.port === port) && s.names.includes(host))?.chain || r.proc.conf?.servers.find((s) => s.listen.some((l) => l.port === port && l.ssl))?.chain || r.l.chain; if (!chain) return { ip, err: [35, 'error:0A00010B:SSL routines::wrong version number'] }; tls = { chain, v: verify(chain, host, m.now, m.trust || ['Lab Root CA']) }; if (tls.v[0] && !o.insecure) return { ip, tls, err: [60, tls.v[0] === 62 ? `SSL: ${tls.v[1]}` : `SSL certificate problem: ${tls.v[1]}`] }; } else if (r.l.ssl) return { ip, code: 400, body: '<h1>400 Bad Request</h1>\nThe plain HTTP request was sent to HTTPS port\n', headers: {} };
    const a = serve(r, { host: o.headers.host || host, path, method: o.method, headers: o.headers, body: o.body }, port); if (a.raw) return { ip, err: [52, 'Empty reply from server'] };
    const ms = Math.min(a.ms || 5, T || Infinity); Object.values(m.w.hosts).forEach((x) => { x.now += ms; }); if (T && (a.ms || 0) > T) return { ip, ms, tls, err: [28, `Operation timed out after ${T} milliseconds with 0 bytes received`] };
    return { ip, tls, ...a, ms: a.ms || 5, url };
  }
  const REASON = { 200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 301: 'Moved Permanently', 302: 'Found', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout' };
  BIN.curl = (c) => {
    const LONG = { output: 'o', 'write-out': 'w', header: 'H', request: 'X', data: 'd', 'max-time': 'm', silent: 's', 'show-error': 'S', fail: 'f', head: 'I', location: 'L', insecure: 'k', verbose: 'v', include: 'i', user: 'u', 'user-agent': 'A' };
    const o = { H: [] }, urls = [], a = [...c.a]; while (a.length) { let x = a.shift(); if (/^--\w/.test(x)) { const k = x.slice(2); if (['connect-timeout', 'retry', 'retry-delay', 'resolve', 'data-raw', 'cacert', 'url'].includes(k)) { const v = a.shift(); if (k === 'resolve') { const p = v.split(':'); (o.resolve ||= {})[`${p[0]}:${p[1]}`] = p[2]; } else if (k === 'data-raw') o.d = v; else if (k === 'url') urls.push(v); else o[k] = v; continue; } if (LONG[k]) x = `-${LONG[k]}`; else { if (!['compressed', 'fail-with-body', 'retry-connrefused', 'retry-all-errors', 'no-progress-meter', 'http2', 'http1.1'].includes(k)) { c.err(`curl: option ${x}: is unknown\n`); return 2; } if (k === 'fail-with-body') o.f = true; else o[k] = true; continue; } } if (/^-\w/.test(x)) { for (let j = 1; j < x.length; j++) { const k = x[j]; if ('owHXdmuA'.includes(k)) { const v = x.slice(j + 1) || a.shift(); if (k === 'H') o.H.push(v); else o[k] = v; break; } o[k] = true; } } else urls.push(x); }
    if (!urls.length) { c.err("curl: (2) no URL specified\n"); return 2; }
    const headers = Object.fromEntries(o.H.map((h) => { const k = h.indexOf(':'); return [h.slice(0, k).toLowerCase(), h.slice(k + 1).trim()]; })); let st = 0;
    urls.forEach((url) => {
      let r, n = 0; const opt = { method: o.X || (o.I ? 'HEAD' : o.d !== undefined ? 'POST' : 'GET'), headers, body: o.d, insecure: o.k, timeout: Number(o.m) || 0, connect: Number(o['connect-timeout']) || 0, resolve: o.resolve };
      do { r = fetch(c.m, url, opt); if (o.L && !r.err && r.headers?.location) r = fetch(c.m, /^http/.test(r.headers.location) ? r.headers.location : url.replace(/^(\w+:\/\/[^/]+).*/, `$1${r.headers.location}`), opt); const soft = r.err ? r.err[0] === 28 || (r.err[0] === 7 && o['retry-connrefused']) : [408, 429, 500, 502, 503, 504].includes(r.code); if (!soft || n >= Number(o.retry || 0)) break; n++; Object.values(c.m.w.hosts).forEach((x) => { x.now += Number(o['retry-delay'] || 2 ** (n - 1)) * 1000; }); } while (true); // eslint-disable-line no-constant-condition
      if (o.v) { const h = url.replace(/^\w+:\/\//, '').split(/[/:]/)[0]; c.err(`* Host ${h} was resolved.\n*   Trying ${r.ip || '…'}...\n${r.err && [7, 28].includes(r.err[0]) ? '' : `* Connected to ${h} (${r.ip})\n`}`); if (r.tls) c.err(`* Server certificate:\n*  subject: CN=${r.tls.chain[0].subject}\n*  expire date: ${r.tls.chain[0].to}\n*  issuer: CN=${r.tls.chain[0].issuer}\n`); if (!r.err) c.err(`< HTTP/1.1 ${r.code}\n`); }
      let body = r.err ? '' : r.body || ''; const code = r.err ? 0 : r.code;
      if (!r.err && o.f && code >= 400) { if (!o.s || o.S) c.err(`curl: (22) The requested URL returned error: ${code}\n`); st = 22; body = ''; }
      const head = r.err ? '' : `HTTP/1.1 ${code} ${REASON[code] || ''}\n${Object.entries({ 'content-length': (r.body || '').length, ...r.headers }).map(([k, v]) => `${k}: ${v}\n`).join('')}\n`; if (o.I) body = head; else if (o.i) body = head + body;
      if (o.o || o.O) { const f = o.o || url.split('/').pop(); if (f !== '/dev/null' && !r.err) V(c).write(ab(c, f), body, c.user); } else c.out(body);
      if (r.err) { if (!o.s || o.S) c.err(`curl: (${r.err[0]}) ${r.err[1]}\n`); st = r.err[0]; }
      if (o.w) c.out(window.BASH.escapes(o.w).replace(/%\{(\w+)\}/g, (x, k) => ({ http_code: String(code).padStart(3, '0'), response_code: String(code).padStart(3, '0'), time_total: ((r.ms || 1) / 1000).toFixed(6), time_connect: '0.001000', remote_ip: r.ip || '', size_download: body.length, url_effective: url }[k] ?? x)));
    });
    return st;
  };
  BIN.wget = (c) => { const { o, rest } = flags(c.a, ['O', 'T', 't']); const r = fetch(c.m, rest[0], { timeout: Number(o.T) || 0 }); if (r.err) { c.err(`wget: ${r.err[1]}\n`); return 4; } if (r.code >= 400) { c.err(`ERROR ${r.code}\n`); return 8; } if (o.O === '-') c.out(r.body); else V(c).write(ab(c, o.O || rest[0].split('/').pop() || 'index.html'), r.body, c.user); return 0; };

  // ---------- команди ----------
  BIN.ip = (c) => {
    const a = c.a.filter((x) => !/^-/.test(x)), br = c.a.includes('-br') || c.a.includes('-brief'), m = c.m, ob = a[0] || '', op = a[1] || 'show';
    if ('address'.startsWith(ob) && ob) { if (op !== 'show' && op !== 'list' && !a[1]?.startsWith('s')) { if (op === 'dev') return 0; } [{ dev: 'lo', ip: '127.0.0.1', len: 8 }, ...(m.ips || [])].forEach((x, i) => c.out(br ? `${x.dev.padEnd(16)} ${(x.dev === 'lo' ? 'UNKNOWN' : 'UP').padEnd(14)} ${x.ip}/${x.len}\n` : `${i + 1}: ${x.dev}: <${x.dev === 'lo' ? 'LOOPBACK' : 'BROADCAST,MULTICAST'},UP,LOWER_UP> mtu ${x.dev === 'lo' ? 65536 : 1500} state ${x.dev === 'lo' ? 'UNKNOWN' : 'UP'}\n    inet ${x.ip}/${x.len} scope ${x.dev === 'lo' ? 'host' : 'global'} ${x.dev}\n`)); return 0; }
    if ('link'.startsWith(ob) && ob) { (m.ips || []).forEach((x, i) => c.out(`${i + 2}: ${x.dev}: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 state UP\n`)); return 0; }
    if (ob === 'neigh' || ob === 'n') { return 0; }
    if (!'route'.startsWith(ob)) die(`Object "${ob}" is unknown, try "ip help".`);
    const show = (r) => `${r.dst.replace('0.0.0.0/0', 'default')}${r.via ? ` via ${r.via}` : ''} dev ${r.dev}${r.link ? ' proto kernel scope link' : ''}${r.src ? ` src ${r.src}` : ''}${r.metric ? ` metric ${r.metric}` : ''}\n`;
    if (op === 'show' || op === 'list' || op === 's') { table(m).sort((x, y) => (x.dst === 'default' ? -1 : y.dst === 'default' ? 1 : num(x.dst.split('/')[0]) - num(y.dst.split('/')[0]))).forEach((r) => c.out(show(r))); return 0; }
    if (op === 'get') { const ip = a[2]; if (!isIp(ip || '')) die(`any valid address is expected rather than "${ip}".`); if (own(m, ip)) { c.out(`local ${ip} dev lo src ${ip}\n`); return 0; } const r = route(m, ip); if (!r) { c.err('RTNETLINK answers: Network is unreachable\n'); return 2; } c.out(`${ip}${r.via ? ` via ${r.via}` : ''} dev ${r.dev} src ${src(m, r)}\n    cache\n`); return 0; }
    root(c, 'RTNETLINK answers: Operation not permitted (потрібен sudo)');
    const dst = a[2] === '0.0.0.0/0' ? 'default' : a[2], arg = (k) => { const i = a.indexOf(k); return i < 0 ? undefined : a[i + 1]; }, C = dst && dst !== 'default' ? cidr(dst) : null; if (dst !== 'default' && !C) die(`any valid prefix is expected rather than "${dst}".`); if (C && C.at !== C.base) { c.err('Error: Invalid prefix for given prefix length.\n'); return 2; }
    const key = C && !dst.includes('/') ? `${dst}/32` : dst, i = (m.routes ||= []).findIndex((r) => r.dst === key && (!arg('via') || op !== 'del' || r.via === arg('via'))), link = table(m).filter((r) => r.link);
    if (op === 'del' || op === 'delete') { if (i < 0) { c.err('RTNETLINK answers: No such process\n'); return 2; } m.routes.splice(i, 1); return 0; }
    const via = arg('via'), l = via && link.find((r) => inside(via, r.dst)); if (via && !l) { c.err('Error: Nexthop has invalid gateway.\n'); return 2; } const dev = arg('dev') || l?.dev; if (!dev || !m.ips.some((x) => x.dev === dev)) die(`Cannot find device "${dev || ''}"`);
    if (op === 'add' && i >= 0) { c.err('RTNETLINK answers: File exists\n'); return 2; } if (!['add', 'replace', 'change'].includes(op)) die(`Command "${op}" is unknown, try "ip route help".`); if (i >= 0) m.routes.splice(i, 1); m.routes.push({ dst: key, via, dev }); return 0;
  };
  BIN.ss = (c) => { const x = c.a.join(''), l = c.m.procs.flatMap((p) => (p.listen || []).map((s) => [s, p])); c.out(`State   Recv-Q  Send-Q  Local Address:Port   Peer Address:Port${/p/.test(x) ? '  Process' : ''}\n`); if (!/[al]/.test(x)) { (c.m.conns || []).forEach((s) => c.out(`ESTAB   0       0       ${s}\n`)); return 0; } const f = c.a.join(' ').match(/:(\d+)/); [[{ ip: '0.0.0.0', port: 22 }, { comm: 'sshd', pid: 612, user: 'root' }], ...l].filter(([s]) => !f || s.port === +f[1]).sort((a, b) => a[0].port - b[0].port).forEach(([s, p]) => c.out(`LISTEN  0       511     ${`${s.ip}:${s.port}`.padEnd(20)} 0.0.0.0:*${/p/.test(x) ? `          ${c.user === 'root' || p.user === c.user ? `users:(("${p.comm}",pid=${p.pid},fd=6))` : ''}` : ''}\n`)); };
  BIN.netstat = BIN.ss;
  BIN.nc = (c) => { const { o, rest } = flags(c.a, ['w']), [h, p] = rest; if (!p) die('missing port number'); const ip = resolve(c.m, h); if (!ip) { c.err(`nc: getaddrinfo for host "${h}" port ${p}: Name or service not known\n`); return 1; } const r = connect(c.m, ip, +p); if (r.s === 'open') { c.err(`Connection to ${h} ${p} port [tcp] succeeded!\n`); return 0; } if (r.s === 'timeout') Object.values(c.m.w.hosts).forEach((x) => { x.now += Number(o.w || 120) * 1000; }); c.err(`nc: connect to ${h} port ${p} (tcp) failed: ${{ refused: 'Connection refused', timeout: 'Connection timed out', unreach: 'Network is unreachable', nohost: 'No route to host' }[r.s]}\n`); return 1; };
  BIN.telnet = BIN.nc;
  BIN.ping = (c) => { const { o, rest } = flags(c.a, ['c', 'W', 'i']), h = rest[0], ip = resolve(c.m, h || ''), n = Number(o.c || 3); if (!ip) { c.err(`ping: ${h}: Name or service not known\n`); return 2; } const w = own(c.m, ip) ? { s: 'ok' } : way(c.m.w, c.m, ip), gwok = !w.r?.via && (c.m.w.gw || {})[ip] && !c.m.w.gw[ip].down, ok = gwok || w.s === 'ok' && !w.to?.noping && (own(c.m, ip) || way(c.m.w, w.to, w.from).s === 'ok'); if (w.s === 'unreach') { c.err('ping: connect: Network is unreachable\n'); return 2; } c.out(`PING ${h} (${ip}) 56(84) bytes of data.\n`); if (ok) for (let i = 1; i <= Math.min(n, 5); i++) c.out(`64 bytes from ${ip}: icmp_seq=${i} ttl=${w.r?.via ? 62 : 64} time=0.${40 + i} ms\n`); c.out(`\n--- ${h} ping statistics ---\n${n} packets transmitted, ${ok ? n : 0} received, ${ok ? 0 : 100}% packet loss\n`); return ok ? 0 : 1; };
  BIN.traceroute = (c) => { const h = flags(c.a, ['p', 'm']).rest[0], ip = resolve(c.m, h); if (!ip) die(`${h}: Name or service not known`); const r = route(c.m, ip), w = way(c.m.w, c.m, ip); c.out(`traceroute to ${h} (${ip}), 30 hops max\n`); if (!r) { c.err('connect: Network is unreachable\n'); return 1; } let i = 1; if (r.via) c.out(` ${i++}  ${(c.m.w.gw || {})[r.via] ? `${r.via}  0.412 ms` : '* * *'}\n`); if (w.s === 'ok') c.out(` ${i}  ${ip}  1.204 ms\n`); else for (let k = 0; k < 3; k++) c.out(` ${i + k}  * * *\n`); return 0; };
  BIN.mtr = BIN.traceroute; BIN.tracepath = BIN.traceroute;
  const TY = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SOA', 'PTR'];
  BIN.dig = (c) => {
    const a = c.a.filter((x) => x[0] !== '+' && x[0] !== '-' && x[0] !== '@'), fl = c.a.filter((x) => x[0] === '+'), at = c.a.find((x) => x[0] === '@')?.slice(1), type = a.find((x) => TY.includes(x.toUpperCase()))?.toUpperCase() || 'A', name = a.find((x) => !TY.includes(x.toUpperCase())) || die('вкажи ім’я'), sv = at ? resolve(c.m, at) : undefined; if (at && !sv) { c.err(`dig: couldn't get address for '${at}': not found\n`); return 9; }
    if (fl.includes('+trace')) { const au = (c.m.w.zones || {})[name.split('.').slice(-2).join('.')] || []; c.out(`.\t\t\t518400\tIN\tNS\ta.root-servers.net.\n${name.split('.').pop()}.\t\t\t172800\tIN\tNS\ta.gtld-servers.net.\n`); au.forEach((s) => c.out(`${name.split('.').slice(-2).join('.')}.\t\t172800\tIN\tNS\t${s}.\n`)); }
    const r = dns(c.m, name, type, sv); if (r.s === 'fail') { c.out(`;; communications error to ${r.server || '?'}#53: timed out\n;; no servers could be reached\n`); return 9; }
    const row = (x) => `${x.name}.\t${x.ttl ?? 300}\tIN\t${x.type}\t${x.value}\n`; if (fl.includes('+short')) { r.out.forEach((x) => c.out(`${x.value}\n`)); return 0; } if (fl.includes('+noall')) { r.out.forEach((x) => c.out(row(x))); return 0; }
    c.out(`;; ->>HEADER<<- opcode: QUERY, status: ${r.s === 'nx' ? 'NXDOMAIN' : 'NOERROR'}\n;; ANSWER: ${r.out.length}\n\n;; QUESTION SECTION:\n;${name}.\t\tIN\t${type}\n${r.out.length ? `\n;; ANSWER SECTION:\n${r.out.map(row).join('')}` : ''}\n;; SERVER: ${r.server}#53\n`); return 0;
  };
  BIN.host = (c) => { const r = dns(c.m, c.a[0], 'A', c.a[1]); if (r.s === 'nx') { c.out(`Host ${c.a[0]} not found: 3(NXDOMAIN)\n`); return 1; } if (r.s === 'fail') { c.out(';; connection timed out; no servers could be reached\n'); return 1; } r.out.forEach((x) => c.out(x.type === 'CNAME' ? `${x.name} is an alias for ${x.value}.\n` : `${x.name} has address ${x.value}\n`)); return 0; };
  BIN.nslookup = BIN.host; BIN.resolvectl = (c) => c.out(c.a[0] === 'status' || !c.a.length ? `Global\n  Current DNS Server: ${ns(c.m) || ''}\n` : '');
  BIN.getent = (c) => { const [db, k] = c.a, m = c.m; if (db === 'hosts' || db === 'ahosts') { const ip = resolve(m, k); if (!ip) return 2; c.out(`${ip.padEnd(15)} ${k}\n`); return 0; } if (db === 'passwd') { const u = m.users[k]; if (!u) return 2; c.out(`${k}:x:${u.uid}:${u.uid}::${u.home}:${u.sh || '/usr/sbin/nologin'}\n`); return 0; } if (db === 'group') { const l = Object.entries(m.groups).filter(([g]) => !k || g === k); l.forEach(([g, u]) => c.out(`${g}:x:1100:${u.join(',')}\n`)); return l.length ? 0 : 2; } return die('у симуляторі є hosts, passwd, group'); };
  BIN.ufw = (c) => {
    root(c, 'ERROR: You need to be root to run this script'); const m = c.m, a = [...c.a], F = (m.fw ||= { on: false, rules: [] }), to = (r) => (r.port === null ? 'Anywhere' : `${r.port}/tcp`);
    if (a[0] === 'status') { c.out(`Status: ${F.on ? 'active' : 'inactive'}\n`); if (F.on) { if (a[1] === 'verbose') c.out('Default: deny (incoming), allow (outgoing)\n'); c.out(`\n${a[1] === 'numbered' ? '     ' : ''}${'To'.padEnd(12)}Action      From\n`); F.rules.forEach((r, i) => c.out(`${a[1] === 'numbered' ? `[${String(i + 1).padStart(2)}] ` : ''}${to(r).padEnd(12)}${r.act.toUpperCase().padEnd(6)}IN    ${r.from === 'any' ? 'Anywhere' : r.from}\n`)); } return 0; }
    if (a[0] === 'enable' || a[0] === '--force') { F.on = true; c.out('Firewall is active and enabled on system startup\n'); return 0; } if (a[0] === 'disable') { F.on = false; c.out('Firewall stopped and disabled on system startup\n'); return 0; } if (a[0] === 'reload') { c.out('Firewall reloaded\n'); return 0; }
    let del = false, ins = 0; if (a[0] === 'delete') { del = true; a.shift(); if (/^\d+$/.test(a[0])) { if (!F.rules.splice(a[0] - 1, 1).length) die('ERROR: Could not find rule'); c.out('Rule deleted\n'); return 0; } } else if (a[0] === 'insert') { a.shift(); ins = +a.shift(); }
    const act = a.shift(); if (!['allow', 'deny', 'reject', 'limit'].includes(act)) die('ERROR: Invalid syntax'); if (a[0] === 'in') a.shift(); const r = { act: act === 'limit' ? 'allow' : act, from: 'any', port: null };
    if (/^\d+(\/(tcp|udp))?$/.test(a[0] || '')) r.port = parseInt(a[0], 10); else if (a[0] === 'ssh' || a[0] === 'OpenSSH') r.port = 22; else if (a[0] === 'http') r.port = 80; else if (a[0] === 'https') r.port = 443; else for (let i = 0; i < a.length; i++) { if (a[i] === 'from') { r.from = a[++i]; if (r.from !== 'any' && !cidr(r.from)) die('ERROR: Bad source address'); } else if (a[i] === 'port') r.port = +a[++i]; else if (a[i] === 'to' || a[i] === 'proto' || a[i] === 'comment') i++; else die('ERROR: Invalid syntax'); }
    const same = F.rules.findIndex((x) => x.act === r.act && x.from === r.from && x.port === r.port); if (del) { if (same < 0) { c.out('Could not delete non-existent rule\n'); return 1; } F.rules.splice(same, 1); c.out('Rule deleted\n'); return 0; } if (same >= 0) { c.out('Skipping adding existing rule\n'); return 0; } if (ins) F.rules.splice(ins - 1, 0, r); else F.rules.push(r); c.out('Rule added\n'); return 0;
  };
  BIN.ipcalc = (c) => { const n = cidr(c.a.filter((x) => !/^-/.test(x))[0] || ''); if (!n) die('приклад: ipcalc 10.20.0.0/22'); c.out(`Address:   ${str(n.at)}\nNetmask:   ${str(2 ** 32 - n.size)} = ${n.len}\nNetwork:   ${str(n.base)}/${n.len}\nHostMin:   ${str(n.base + (n.len < 31 ? 1 : 0))}\nHostMax:   ${str(n.end - (n.len < 31 ? 1 : 0))}\nBroadcast: ${str(n.end)}\nHosts/Net: ${Math.max(1, n.size - (n.len < 31 ? 2 : 0))}\n`); };
  BIN.openssl = (c) => {
    const [cmd, ...r] = c.a, { o } = flags(r.map((x) => x.replace(/^-(?=\w\w)/, '--')), ['in', 'connect', 'servername', 'checkend', 'CAfile', 'untrusted', 'ext', 'noout0']);
    const time = (t) => strftime(Date.parse(t), '%b %e %T %Y GMT');
    if (cmd === 'x509') { const t = o.in ? V(c).read(ab(c, o.in), c.user) : c.stdin(), x = certs(t)[0] || die('unable to load certificate'); if (o.subject) c.out(`subject=CN = ${x.subject}\n`); if (o.issuer) c.out(`issuer=CN = ${x.issuer}\n`); if (o.dates || o.startdate) c.out(`notBefore=${time(x.from)}\n`); if (o.dates || o.enddate) c.out(`notAfter=${time(x.to)}\n`); if (o.ext) c.out(`X509v3 Subject Alternative Name:\n    ${(x.san || []).map((s) => `DNS:${s}`).join(', ')}\n`); if (o.text) c.out(`Certificate:\n    Issuer: CN = ${x.issuer}\n    Validity\n        Not Before: ${time(x.from)}\n        Not After : ${time(x.to)}\n    Subject: CN = ${x.subject}\n        X509v3 Subject Alternative Name:\n            ${(x.san || []).map((s) => `DNS:${s}`).join(', ')}\n`); if (o.checkend) { const bad = Date.parse(x.to) < c.m.now + o.checkend * 1000; c.out(`Certificate will ${bad ? '' : 'not '}expire\n`); return bad ? 1 : 0; } if (!o.noout && !o.text) c.out(pem(x)); return 0; }
    if (cmd === 's_client') { c.stdin(); const [h, p] = (o.connect || die('потрібен -connect host:port')).split(':'), n = o.servername || h, f = fetch(c.m, `https://${n}:${p || 443}/`, { insecure: true, resolve: { [`${n}:${p || 443}`]: resolve(c.m, h) || undefined } }); if (!f.tls) { c.err(`${f.err ? f.err[1] : 'no peer certificate available'}\n`); return 1; } const v = verify(f.tls.chain, null, c.m.now, c.m.trust || ['Lab Root CA']); c.out(`CONNECTED(00000003)\n---\nCertificate chain\n${f.tls.chain.map((x, i) => ` ${i} s:CN = ${x.subject}\n   i:CN = ${x.issuer}\n   v:NotBefore: ${time(x.from)}; NotAfter: ${time(x.to)}\n`).join('')}---\n${o.showcerts || !process_tty(c) ? pem(f.tls.chain[0]) : ''}Verify return code: ${v[0]} (${v[1]})\n`); return 0; }
    if (cmd === 'verify') { const f = r.filter((x) => !/^-/.test(x)).pop(), ch = certs(V(c).read(ab(c, f), c.user)); if (o.untrusted) ch.push(...certs(V(c).read(ab(c, o.untrusted), c.user))); const v = verify(ch.slice(0, 1).concat(o.untrusted ? ch.slice(1) : []), null, c.m.now, c.m.trust || ['Lab Root CA']); c.out(v[0] ? `error ${v[0]} at 0 depth lookup: ${v[1]}\n${f}: verification failed\n` : `${f}: OK\n`); return v[0] ? 2 : 0; }
    return die('у симуляторі є x509, s_client, verify');
  };
  const process_tty = () => true;
  BIN.tcpdump = (c) => {
    root(c, "eth0: You don't have permission to perform this capture on that device (потрібен sudo)"); const { o, rest } = flags(c.a, ['i', 'c', 'w', 's']), f = rest.join(' ').replace(/['"]/g, ''), port = (f.match(/port (\d+)/) || [])[1], hosts = [...f.matchAll(/(?:^|\s)(?:src |dst )?host (\S+)/g)].map((x) => resolve(c.m, x[1])), net = (f.match(/net (\S+)/) || [])[1], w = c.m.w, out = [], dev = o.i && o.i !== 'any' ? o.i : null;
    c.err('tcpdump: listening on any, link-type LINUX_SLL2\n');
    (w.flows || []).forEach((fl, k) => {
      const a = w.hosts[fl.from], ip = resolve(a, fl.to), r = connect(a, ip, fl.port), s = r.from || a.ips[0].ip, sp = 41000 + k * 117, at = c.m === a ? 'a' : c.m === r.to ? 'b' : null; if (!at || (port && +port !== fl.port) || hosts.some((h) => h !== s && h !== ip) || (net && !inside(s, net) && !inside(ip, net))) return;
      const d = (at === 'a' ? r.r?.dev : c.m.ips.find((x) => x.ip === ip)?.dev) || 'eth0'; if (dev && dev !== d) return; const line = (t, dir, x, y, fg) => out.push([t, `${strftime(c.m.now + t, '%T')}.${String(100000 + ((k * 7919 + t * 13) % 800000)).slice(0, 6)} ${d.padEnd(5)} ${dir.padEnd(3)} IP ${x} > ${y}: Flags ${fg}, length 0`]), A = `${s}.${sp}`, B = `${ip}.${fl.port}`;
      const syn = (t) => line(t, at === 'a' ? 'Out' : 'In', A, B, '[S], seq 2849103, win 64240'); syn(0);
      if (r.s === 'open') { line(1, at === 'a' ? 'In' : 'Out', B, A, '[S.], seq 99120, ack 2849104, win 65160'); line(2, at === 'a' ? 'Out' : 'In', A, B, '[.], ack 1, win 502'); } else if (r.s === 'refused') line(1, at === 'a' ? 'In' : 'Out', B, A, '[R.], seq 0, ack 2849104, win 0'); else { syn(1000); syn(3000); }
    });
    out.sort((x, y) => x[0] - y[0]).slice(0, Number(o.c) || 40).forEach((x) => c.out(`${x[1]}\n`)); c.err(`${out.length} packets captured\n${out.length ? '' : 'За кілька секунд нічого не пройшло. Перевір фільтр або машину, на якій дивишся.\n'}`);
  };
  BIN.ssh = (c) => {
    const a = [...c.a]; let u = null, n = false, to = 0; while (/^-/.test(a[0] || '')) { const x = a.shift(); if (x === '-n') n = true; else if (/^-[oilpJ]$/.test(x)) { const v = a.shift(); if (x === '-l') u = v; if (/ConnectTimeout=(\d+)/.test(v)) to = +v.split('=')[1]; } } const t = a.shift() || die('usage: ssh [user@]host [command]'), [us, h] = t.includes('@') ? t.split('@') : [u || c.user, t];
    const w = c.m.w, ip = resolve(c.m, h) || (w.hosts[h]?.ips || [])[0]?.ip; if (!ip) { c.err(`ssh: Could not resolve hostname ${h}: Name or service not known\n`); return 255; } const r = connect(c.m, ip, 22); if (r.s !== 'open') { Object.values(w.hosts).forEach((x) => { x.now += (to || 120) * 1000; }); c.err(`ssh: connect to host ${h} port 22: ${r.s === 'refused' ? 'Connection refused' : 'Connection timed out'}\n`); return 255; }
    if (!n) c.stdin();
    if (!r.to.users[us] || r.to.nossh?.includes(us) || r.to.closed) { c.err(`${us}@${h}: Permission denied (publickey).\n`); return 255; }
    if (a.length) { const x = runOn(w, r.to.name, a.join(' '), { user: us }); c.out(x.out); c.err(x.err); return x.st; } if (!c.sh.root) die('інтерактивна сесія лише в терміналі'); c.sh.root.ssh(r.to.name, us); return 0;
  };
  BIN.scp = (c) => { const { rest } = flags(c.a, ['P', 'i', 'o']), [s, d] = rest, end = (x) => { const k = x.match(/^(?:(\w+)@)?([\w.-]+):(.*)$/); return k ? { u: k[1] || c.user, h: k[2], p: k[3] } : { p: x }; }, S = end(s), D = end(d || die('usage: scp source target')), at = (e) => { if (!e.h) return c.m; const ip = resolve(c.m, e.h) || die(`Could not resolve hostname ${e.h}`), r = connect(c.m, ip, 22); if (r.s !== 'open') die(`connect to host ${e.h} port 22: Connection timed out`, 1); return r.to; }, A = at(S), B = at(D), t = A.vfs.read(A.vfs.abs(S.p, S.h ? A.users[S.u].home : c.cwd), S.u || c.user); let p = B.vfs.abs(D.p || '.', D.h ? B.users[D.u].home : c.cwd); if (B.vfs.stat(p)?.d) p += `/${S.p.split('/').pop()}`; B.vfs.write(p, t, D.u || c.user); };

  window.NET = { cidr, inside, num, str, isIp, route, table, way, connect, dns, resolve, fetch, pem, certs, verify, owner, nginxLoad, fwok, REASON };
})();
