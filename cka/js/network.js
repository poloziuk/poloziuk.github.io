/* Доповнення до симулятора: типи сервісів, expose, Ingress і kubectl top.
 *
 * world.usage = { 'ns/под': [CPU у millicores, пам’ять у Mi] } вмикає metrics-server. */
(function () {
  const { Cluster, KINDS, COLS, VERBS, VALIDATE, DESCRIBE, CREATE, die, table, hash, ipOf, matches } = window.KubeSim;
  const P = Cluster.prototype;
  const ageOf = (c, o) => c.age(c.key(o.kind, o.metadata.namespace, o.metadata.name));

  // ---------- Service ----------

  const PORT = ['name', 'protocol', 'port', 'targetPort', 'nodePort', 'appProtocol'];
  VALIDATE.Service = (o, { inv, strict, arr }, cl) => {
    strict(o.spec, ['type', 'selector', 'ports', 'clusterIP', 'clusterIPs', 'externalName', 'externalIPs', 'externalTrafficPolicy', 'internalTrafficPolicy', 'ipFamilies', 'ipFamilyPolicy', 'loadBalancerClass', 'loadBalancerIP', 'loadBalancerSourceRanges', 'publishNotReadyAddresses', 'sessionAffinity', 'sessionAffinityConfig', 'trafficDistribution', 'allocateLoadBalancerNodePorts', 'healthCheckNodePort'], 'spec');
    const type = o.spec?.type || 'ClusterIP';
    if (!['ClusterIP', 'NodePort', 'LoadBalancer', 'ExternalName'].includes(type)) inv('spec.type', `Unsupported value: "${type}": supported values: "ClusterIP", "ExternalName", "LoadBalancer", "NodePort"`);
    arr(o.spec?.ports, 'spec.ports');
    if (!o.spec?.ports?.length) inv('spec.ports', 'Required value');
    if (o.spec.selector?.matchLabels) inv('spec.selector', 'у Service мітки пишуть одразу в selector, без matchLabels');
    if (o.spec.clusterIP === 'None' && type !== 'ClusterIP') inv('spec.clusterIPs[0]', `Invalid value: "None": may not be set to 'None' for ${type} services`);
    o.spec.ports.forEach((p, i) => {
      const at = `spec.ports[${i}]`;
      strict(p, PORT, at);
      if (!Number.isInteger(p?.port)) inv(`${at}.port`, 'Required value');
      if (o.spec.ports.length > 1 && !p.name) inv(`${at}.name`, 'Required value');
      if (p.nodePort && type === 'ClusterIP') inv(`${at}.nodePort`, "Forbidden: may not be used when `type` is 'ClusterIP'");
      if (type !== 'NodePort' && type !== 'LoadBalancer') return;
      if (!p.nodePort) p.nodePort = 30000 + [...hash(`${o.metadata.name}${p.port}`)].reduce((s, c) => (s * 31 + c.charCodeAt(0)) % 2768, 7);
      if (!(p.nodePort >= 30000 && p.nodePort <= 32767)) inv(`${at}.nodePort`, `Invalid value: ${p.nodePort}: provided port is not in the valid range. The range of valid ports is 30000-32767`);
      if (cl.raw('Service').some((s) => s.metadata.name !== o.metadata.name && s.spec.ports.some((x) => x.nodePort === p.nodePort))) inv(`${at}.nodePort`, `Invalid value: ${p.nodePort}: provided port is already allocated`);
    });
  };
  COLS.Service = { head: ['NAME', 'TYPE', 'CLUSTER-IP', 'PORT(S)', 'SELECTOR'], row: (c, o) => [o.metadata.name, o.spec.type || 'ClusterIP', c.svcIP(o), o.spec.ports.map((p) => `${p.port}${p.nodePort ? ':' + p.nodePort : ''}/${p.protocol || 'TCP'}`).join(','), Object.entries(o.spec.selector || {}).map((x) => x.join('=')).join(',') || '<none>'] };

  /* Headless-сервіс віддає адреси самих подів. */
  const lookup = P.lookup;
  P.lookup = function (host, ns) {
    const r = lookup.call(this, host, ns);
    if (r.ip !== 'None') return r;
    const [name, svcNs] = r.name.split('.');
    const ips = this.endpoints(this.w.objs[`Service/${svcNs}/${name}`]).map(ipOf);
    return ips.length ? { ...r, ip: ips.join(`\nName:      ${r.name}\nAddress:   `) } : { err: 'nx' };
  };

  VERBS.expose = (cl, { pos, f, targets, must, emit, api }) => {
    const [[kind, name]] = targets(pos.slice(1));
    if (!['Deployment', 'Pod'].includes(kind)) die('error: у симуляторі expose працює з deployment і pod');
    const o = must(kind, name || die('error: resource name may not be empty'));
    const labels = kind === 'Pod' ? o.metadata.labels : o.spec.selector.matchLabels;
    const selector = f('selector') ? Object.fromEntries(f('selector').split(',').map((x) => x.split('='))) : labels;
    if (!selector || !Object.keys(selector).length) die('error: couldn\'t retrieve selectors via --selector flag or introspection: the pod has no labels and cannot be exposed');
    const num = (v) => (/^\d+$/.test(v) ? Number(v) : v);
    const target = f('target-port') === undefined ? undefined : num(f('target-port'));
    const own = (kind === 'Pod' ? o.spec : o.spec.template.spec).containers.flatMap((c) => c.ports || []);
    const ports = f('port') ? f('port').split(',').map(Number) : own.map((x) => x.containerPort);
    if (!ports.length) die("error: couldn't find port via --port flag or introspection");
    const many = ports.length > 1;
    return emit(api('Service', f('name') || name, { spec: {
      ...(f('type') ? { type: f('type') } : {}), ...(f('cluster-ip') ? { clusterIP: f('cluster-ip') } : {}), selector: { ...selector },
      ports: ports.map((p, i) => ({ ...(many ? { name: `port-${i + 1}` } : {}), port: p, protocol: f('protocol') || 'TCP', targetPort: target ?? p })),
    } }));
  };

  // ---------- Ingress ----------

  KINDS.Ingress = ['ingresses', ['ing'], true, 'networking.k8s.io/v1'];
  KINDS.IngressClass = ['ingressclasses', [], false, 'networking.k8s.io/v1'];

  function checkBackend(b, at, { inv, strict }) {
    if (!b) inv(at, 'Required value');
    strict(b, ['service', 'resource'], at);
    if (!b.service && !b.resource) inv(at, 'Required value: потрібен service');
    strict(b.service, ['name', 'port'], `${at}.service`);
    strict(b.service?.port, ['number', 'name'], `${at}.service.port`);
    if (!b.service?.name) inv(`${at}.service.name`, 'Required value');
    if (!b.service.port?.number && !b.service.port?.name) inv(`${at}.service.port`, 'Required value: port name or number is required');
  }
  VALIDATE.Ingress = (o, tools) => {
    const { inv, strict, arr } = tools;
    strict(o.spec, ['ingressClassName', 'defaultBackend', 'tls', 'rules'], 'spec');
    arr(o.spec?.rules, 'spec.rules'); arr(o.spec?.tls, 'spec.tls');
    if (!o.spec?.rules?.length && !o.spec?.defaultBackend) inv('spec', 'Invalid value: either `defaultBackend` or `rules` must be specified');
    if (o.spec.defaultBackend) checkBackend(o.spec.defaultBackend, 'spec.defaultBackend', tools);
    (o.spec.tls || []).forEach((t, i) => { strict(t, ['hosts', 'secretName'], `spec.tls[${i}]`); arr(t?.hosts, `spec.tls[${i}].hosts`); });
    (o.spec.rules || []).forEach((r, i) => {
      const at = `spec.rules[${i}]`;
      strict(r, ['host', 'http'], at); strict(r?.http, ['paths'], `${at}.http`); arr(r?.http?.paths, `${at}.http.paths`);
      if (r?.http && !r.http.paths?.length) inv(`${at}.http.paths`, 'Required value');
      (r?.http?.paths || []).forEach((p, j) => {
        const q = `${at}.http.paths[${j}]`;
        strict(p, ['path', 'pathType', 'backend'], q);
        if (!p?.pathType) inv(`${q}.pathType`, 'Required value: pathType must be specified');
        if (!['Exact', 'Prefix', 'ImplementationSpecific'].includes(p.pathType)) inv(`${q}.pathType`, `Unsupported value: "${p.pathType}": supported values: "Exact", "ImplementationSpecific", "Prefix"`);
        if (p.pathType !== 'ImplementationSpecific' && !String(p.path || '').startsWith('/')) inv(`${q}.path`, 'must be an absolute path');
        checkBackend(p.backend, `${q}.backend`, tools);
      });
    });
  };
  const portRef = (x) => (/^\d+$/.test(x) ? { number: Number(x) } : { name: x });
  CREATE.Ingress = ({ pos, flags }) => {
    const spec = {}, rules = [], tls = [];
    if (flags.class) spec.ingressClassName = flags.class[0];
    if (flags['default-backend']) { const [name, port] = flags['default-backend'][0].split(':'); spec.defaultBackend = { service: { name, port: portRef(port || '') } }; }
    (flags.rule || []).forEach((x) => {
      const [, host, path, name, port, , , secret] = x.match(/^([^/=]*)(\/[^=]*)=([^:,]+):([^,]+)(,(tls)(?:=(.+))?)?$/) || die(`error: rule ${x} is invalid and should be in format host/path=svcname:svcport[,tls[=secret]]`);
      let r = rules.find((y) => (y.host || '') === host);
      if (!r) rules.push(r = { ...(host ? { host } : {}), http: { paths: [] } });
      r.http.paths.push({ path: path.replace(/\*$/, ''), pathType: path.endsWith('*') ? 'Prefix' : 'Exact', backend: { service: { name, port: portRef(port) } } });
      if (!/,tls/.test(x) || tls.some((t) => t.hosts.includes(host))) return;
      const same = tls.find((t) => t.secretName === secret);
      if (same) same.hosts.push(host); else tls.push({ hosts: [host], ...(secret ? { secretName: secret } : {}) });
    });
    if (!rules.length && !spec.defaultBackend) die('error: not enough information provided: every ingress has to either specify a default-backend (which catches all traffic) or a list of rules (which catch specific paths)');
    return [pos[2], { spec: { ...spec, ...(tls.length ? { tls } : {}), ...(rules.length ? { rules } : {}) } }];
  };

  const hostOk = (rule, host) => !rule || rule === host || (rule.startsWith('*.') && host.split('.').slice(1).join('.') === rule.slice(2));
  P.ingressClass = function (ing) {
    const name = ing.spec.ingressClassName || this.raw('IngressClass').find((c) => c.metadata.annotations?.['ingressclass.kubernetes.io/is-default-class'] === 'true')?.metadata.name;
    return this.w.objs[`IngressClass//${name}`];
  };
  /* Чи відповість сервіс на цьому порту: null або причина. */
  function backendError(cl, ns, { name, port }) {
    const s = cl.w.objs[`Service/${ns}/${name}`];
    const sp = s?.spec.ports.find((x) => (port.number ? x.port === port.number : x.name === port.name));
    if (!s) return `services "${name}" not found`;
    if (!sp) return `у сервісу ${name} немає порту ${port.number || port.name}`;
    const [to] = cl.endpoints(s);
    if (!to) return `у сервісу ${name} немає адрес`;
    return cl.listens(to, cl.targetPort(sp, to)) ? null : `под сервісу ${name} не слухає порт ${sp.targetPort || sp.port}`;
  }
  /* Куди піде запит: null або { service, error }. */
  P.ingressRoute = function (host, path) {
    let best = null;
    this.raw('Ingress').filter((i) => this.ingressClass(i)).forEach((ing) => {
      (ing.spec.rules || []).filter((r) => hostOk(r.host, host)).forEach((r) => (r.http?.paths || []).forEach((p) => {
        const v = p.path || '/', pre = v.replace(/\/$/, '');
        const hit = p.pathType === 'Exact' ? path === v : path === pre || path.startsWith(`${pre}/`);
        const rank = (r.host ? 1e6 : 0) + v.length * 2 + (p.pathType === 'Exact' ? 1 : 0);
        if (hit && (!best || rank > best.rank)) best = { rank, ing, b: p.backend };
      }));
      if (!best && ing.spec.defaultBackend) best = { rank: -1, ing, b: ing.spec.defaultBackend };
    });
    return best && { service: best.b.service.name, error: backendError(this, best.ing.metadata.namespace, best.b.service) };
  };
  /* Чи є для хоста власний сертифікат, а не типовий сертифікат контролера. */
  P.ingressCert = function (host) {
    return this.raw('Ingress').some((i) => this.ingressClass(i) && (i.spec.tls || []).some((t) => (t.hosts || []).some((h) => hostOk(h, host)) && this.w.objs[`Secret/${i.metadata.namespace}/${t.secretName}`]?.type === 'kubernetes.io/tls'));
  };
  const EDGE = '172.18.0.50';
  COLS.Ingress = { head: ['NAME', 'CLASS', 'HOSTS', 'ADDRESS', 'PORTS', 'AGE'], row: (c, o) => [o.metadata.name, o.spec.ingressClassName || '<none>', (o.spec.rules || []).map((r) => r.host || '*').join(',') || '*', c.ingressClass(o) ? EDGE : '', o.spec.tls?.length ? '80, 443' : '80', ageOf(c, o)] };
  COLS.IngressClass = { head: ['NAME', 'CONTROLLER', 'AGE'], row: (c, o) => [o.metadata.name, o.spec.controller, '14d'] };
  DESCRIBE.Ingress = (c, o) => {
    const lost = (o.spec.rules || []).flatMap((r) => r.http?.paths || []).map((p) => backendError(c, o.metadata.namespace, p.backend.service)).filter(Boolean);
    return [`Address:      ${c.ingressClass(o) ? EDGE : '(жоден контролер не обслуговує цей Ingress: перевір ingressClassName)'}`, ...(lost.length ? [`Backends:     <error: ${[...new Set(lost)].join('; ')}>`] : [])];
  };

  /* Запити curl, які йдуть не через Gateway: порт ноди або Ingress. Повертає { status, body } або null. */
  P.http = function ({ scheme, host, port, path, name, insecure }) {
    if (this.w.objs[`Node//${host}`]) {
      const s = this.raw('Service').find((x) => x.spec.ports.some((p) => p.nodePort === port));
      const sp = s?.spec.ports.find((p) => p.nodePort === port), to = s && this.endpoints(s)[0];
      if (!to || !this.listens(to, this.targetPort(sp, to))) die(`curl: (7) Failed to connect to ${host} port ${port}: Connection refused`);
      return { status: 200, body: `Відповідь від сервісу ${s.metadata.name}:${sp.port} (под ${to.metadata.name})` };
    }
    if (!this.raw('IngressClass').length || (host !== EDGE && !(this.w.sites || []).includes(host))) return null;
    if (port !== (scheme === 'https' ? 443 : 80)) die(`curl: (7) Failed to connect to ${host} port ${port}: Connection refused`);
    if (scheme === 'https' && !insecure && !this.ingressCert(name)) die('curl: (60) SSL certificate problem: self-signed certificate (контролер віддав свій типовий сертифікат, бо для цього хоста немає tls)');
    const r = this.ingressRoute(name, path);
    if (!r) return { status: 404, body: '404: жодне правило Ingress не підходить' };
    return r.error ? { status: 503, body: `503: ${r.error}` } : { status: 200, body: `Відповідь від сервісу ${r.service} (шлях ${path})` };
  };

  // ---------- kubectl top ----------

  VERBS.top = (cl, { pos, f, ns }) => {
    if (!cl.w.usage) die('error: Metrics API not available (у цьому кластері немає metrics-server)');
    const by = f('sort-by');
    if (by && !['cpu', 'memory'].includes(by)) die('error: --sort-by accepts only cpu or memory');
    const used = (p) => cl.w.usage[`${p.metadata.namespace}/${p.metadata.name}`] || [1, 12];
    const order = (rows) => rows.sort((a, b) => (by ? b.use[by === 'cpu' ? 0 : 1] - a.use[by === 'cpu' ? 0 : 1] : 0));
    if (/^(nodes?|no)$/.test(pos[1] || '')) {
      const rows = cl.raw('Node').map((n) => ({ name: n.metadata.name, use: cl.pods().filter((p) => cl.nodeFor(p) === n.metadata.name).map(used).reduce((s, u) => [s[0] + u[0], s[1] + u[1]], [95, 740]) })).filter((r) => !pos[2] || r.name === pos[2]);
      if (!rows.length) die(`Error from server (NotFound): nodes "${pos[2]}" not found`);
      return table([['NAME', 'CPU(cores)', 'CPU(%)', 'MEMORY(bytes)', 'MEMORY(%)'], ...order(rows).map((r) => [r.name, `${r.use[0]}m`, `${Math.round(r.use[0] / 40)}%`, `${r.use[1]}Mi`, `${Math.round(r.use[1] / 80)}%`])]);
    }
    if (!/^(pods?|po)$/.test(pos[1] || '')) die('error: формат: kubectl top nodes або kubectl top pods');
    const all = !!f('all-namespaces'), want = (f('selector') || '').split(',').filter(Boolean).map((x) => x.split(/==?/));
    const list = cl.pods(all ? null : ns).filter((p) => cl.podStatus(p)[0] === 'Running' && (!pos[2] || p.metadata.name === pos[2]) && matches({ matchLabels: Object.fromEntries(want.filter((x) => x.length > 1)) }, p.metadata.labels) && want.every(([k]) => p.metadata.labels?.[k] !== undefined));
    if (!list.length) return `No resources found in ${ns} namespace.`;
    const rows = order(list.map((p) => ({ ns: p.metadata.namespace, name: p.metadata.name, use: used(p) }))).map((r) => [...(all ? [r.ns] : []), r.name, `${r.use[0]}m`, `${r.use[1]}Mi`]);
    return table([...(f('no-headers') ? [] : [[...(all ? ['NAMESPACE'] : []), 'NAME', 'CPU(cores)', 'MEMORY(bytes)']]), ...rows]);
  };
})();
