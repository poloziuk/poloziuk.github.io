/* Доповнення до симулятора: DNS кластера, Gateway API, kustomize, helm, apt і kubeadm, drain, patch.
 * Усе так само працює лише з об’єктами в пам’яті: адреси репозиторіїв і сайтів вигадані, запитів немає. */
(function () {
  const { parseAll, dump } = window.MiniYaml;
  const { Shell, Cluster, KINDS, COLS, COMMANDS, VERBS, VALIDATE, DESCRIBE, parseArgs, namespaced, full, die, clone, table, matches } = window.KubeSim;
  const isMap = (x) => x && typeof x === 'object' && !Array.isArray(x);
  const flagsOf = (tokens) => { const r = parseArgs(tokens); return { ...r, f: (n) => r.flags[n]?.[r.flags[n].length - 1] }; };

  // ---------- DNS ----------

  const PLUGINS = ['errors', 'log', 'health', 'ready', 'kubernetes', 'prometheus', 'forward', 'cache', 'loop', 'reload', 'loadbalance', 'hosts', 'rewrite', 'template', 'file', 'autopath', 'bind', 'debug', 'header', 'import', 'k8s_external', 'whoami', 'dns64', 'acl', 'any', 'erratic', 'minimal', 'root', 'tls', 'trace', 'view'];
  function corefileError(text) {
    const at = (i, m) => `/etc/coredns/Corefile:${i} - Error during parsing: ${m}`;
    const lines = String(text || '').split('\n');
    let depth = 0;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i].replace(/(^|\s)#.*/, '').trim();
      if (!l) continue;
      const word = l.split(/\s+/)[0];
      if (depth === 1 && word !== '}' && !PLUGINS.includes(word)) return at(i + 1, `Unknown directive '${word}'`);
      depth += (l.match(/\{/g) || []).length - (l.match(/\}/g) || []).length;
      if (depth < 0) return at(i + 1, "Unexpected '}' because no matching opening brace");
    }
    return depth ? at(lines.length, "Unexpected EOF, expecting '}'") : null;
  }

  Cluster.prototype.lookup = function (host, ns) {
    const parts = host.replace(/\.$/, '').split('.');
    const [name, svcNs = ns, type = 'svc', ...zone] = parts;
    const svc = type === 'svc' && ['', 'cluster.local'].includes(zone.join('.')) ? this.w.objs[`Service/${svcNs}/${name}`] : null;
    const found = svc && { name: `${name}.${svcNs}.svc.cluster.local`, ip: this.svcIP(svc) };
    const conf = this.w.objs['ConfigMap/kube-system/coredns'];
    if (!conf) return this.w.crash ? { err: 'timeout' } : found || { err: 'nx' };
    const dns = this.w.objs['Service/kube-system/kube-dns'];
    if (!dns || this.svcIP(dns) !== '10.96.0.10' || !this.endpoints(dns).length) return { err: 'timeout' };
    const text = conf.data?.Corefile || '';
    if (found) return /^\s*kubernetes\s[^\n{]*\bcluster\.local\b/m.test(text) ? found : { err: 'nx' };
    const outside = parts.length > 1 && !host.includes('cluster.local') && /\.(com|org|net|io|dev|ua|example)$/.test(host);
    return outside && /^\s*forward\s+\.\s+\S/m.test(text) ? { name: host, ip: '203.0.113.10' } : { err: 'nx' };
  };

  // ---------- Gateway API ----------

  const hostMatch = (pattern, host) => pattern === host || (pattern.startsWith('*.') && host.endsWith(pattern.slice(1)));
  const REF = ['group', 'kind', 'namespace', 'name', 'sectionName', 'port'];

  VALIDATE.Gateway = (o, { inv, strict, arr }) => {
    strict(o.spec, ['gatewayClassName', 'listeners', 'addresses', 'infrastructure', 'allowedListeners', 'tls'], 'spec');
    if (!o.spec?.gatewayClassName) inv('spec.gatewayClassName', 'Required value');
    arr(o.spec.listeners, 'spec.listeners');
    if (!o.spec.listeners?.length) inv('spec.listeners', 'Required value');
    o.spec.listeners.forEach((l, i) => {
      const p = `spec.listeners[${i}]`;
      strict(l, ['name', 'hostname', 'port', 'protocol', 'tls', 'allowedRoutes'], p);
      ['name', 'port', 'protocol'].forEach((k) => { if (!l?.[k]) inv(`${p}.${k}`, 'Required value'); });
      if (!Number.isInteger(l.port)) inv(`${p}.port`, 'must be of type integer');
      if (!['HTTP', 'HTTPS', 'TLS', 'TCP', 'UDP'].includes(l.protocol)) inv(`${p}.protocol`, `Unsupported value: "${l.protocol}"`);
      if (l.protocol === 'HTTPS' && !l.tls?.certificateRefs?.length) inv(`${p}.tls`, 'для HTTPS потрібен certificateRefs');
    });
  };
  VALIDATE.HTTPRoute = (o, { inv, strict, arr }) => {
    strict(o.spec, ['parentRefs', 'hostnames', 'rules'], 'spec');
    ['parentRefs', 'hostnames', 'rules'].forEach((k) => arr(o.spec?.[k], `spec.${k}`));
    (o.spec?.parentRefs || []).forEach((r, i) => { strict(r, REF, `spec.parentRefs[${i}]`); if (!r?.name) inv(`spec.parentRefs[${i}].name`, 'Required value'); });
    (o.spec?.rules || []).forEach((r, i) => {
      const p = `spec.rules[${i}]`;
      strict(r, ['name', 'matches', 'filters', 'backendRefs', 'timeouts', 'retry', 'sessionPersistence'], p);
      arr(r?.matches, `${p}.matches`); arr(r?.backendRefs, `${p}.backendRefs`);
      (r?.matches || []).forEach((m, j) => {
        strict(m, ['path', 'headers', 'queryParams', 'method'], `${p}.matches[${j}]`);
        if (!m?.path) return;
        strict(m.path, ['type', 'value'], `${p}.matches[${j}].path`);
        if (m.path.type && !['Exact', 'PathPrefix', 'RegularExpression'].includes(m.path.type)) inv(`${p}.matches[${j}].path.type`, `Unsupported value: "${m.path.type}": supported values: "Exact", "PathPrefix", "RegularExpression"`);
        if (m.path.value && !String(m.path.value).startsWith('/')) inv(`${p}.matches[${j}].path`, "value must be an absolute path and start with '/'");
      });
      (r?.backendRefs || []).forEach((b, j) => {
        strict(b, ['group', 'kind', 'namespace', 'name', 'port', 'weight', 'filters'], `${p}.backendRefs[${j}]`);
        if (!b?.name) inv(`${p}.backendRefs[${j}].name`, 'Required value');
        if (!Number.isInteger(b.port)) inv(`${p}.backendRefs[${j}]`, 'Must have port for Service reference');
        if (b.weight !== undefined && (!Number.isInteger(b.weight) || b.weight < 0)) inv(`${p}.backendRefs[${j}].weight`, 'має бути невід’ємним цілим числом');
      });
    });
  };

  Cluster.prototype.programmed = function (gw) { return !!this.w.objs[`GatewayClass//${gw.spec.gatewayClassName}`]; };
  /* Чи приймає слухач цей маршрут: parentRef, namespace і спільні імена хостів. */
  Cluster.prototype.attached = function (gw, l, r) {
    const [gns, rns] = [gw.metadata.namespace, r.metadata.namespace];
    const from = l.allowedRoutes?.namespaces || {};
    const nsOk = from.from === 'All' || (from.from === 'Selector' ? matches(from.selector, this.w.objs[`Namespace//${rns}`]?.metadata.labels) : gns === rns);
    const hosts = r.spec.hostnames || [];
    return nsOk && (!l.hostname || !hosts.length || hosts.some((h) => hostMatch(l.hostname, h) || hostMatch(h, l.hostname))) &&
      (r.spec.parentRefs || []).some((p) => p.name === gw.metadata.name && (p.namespace || rns) === gns && (p.kind || 'Gateway') === 'Gateway' && (!p.sectionName || p.sectionName === l.name) && (!p.port || p.port === l.port));
  };
  Cluster.prototype.backendOk = function (r, b) {
    const s = (b.namespace || r.metadata.namespace) === r.metadata.namespace && this.w.objs[`Service/${r.metadata.namespace}/${b.name}`];
    return !!s && s.spec.ports.some((p) => p.port === b.port);
  };
  /* Куди піде GET-запит: { status, backends: [{ name, port, weight, ok }] }. */
  Cluster.prototype.route = function (host, path, port = 80) {
    let listening = false, best = null;
    for (const gw of this.raw('Gateway').filter((g) => this.programmed(g))) {
      for (const l of gw.spec.listeners.filter((x) => x.port === port && x.protocol === 'HTTP')) {
        listening = true;
        if (l.hostname && !hostMatch(l.hostname, host)) continue;
        for (const r of this.raw('HTTPRoute').filter((x) => this.attached(gw, l, x))) {
          if (r.spec.hostnames?.length && !r.spec.hostnames.some((h) => hostMatch(h, host))) continue;
          for (const rule of r.spec.rules || []) {
            for (const m of rule.matches?.length ? rule.matches : [{}]) {
              if (m.headers?.length || m.queryParams?.length || (m.method && m.method !== 'GET')) continue;
              const type = m.path?.type || 'PathPrefix', v = m.path?.value || '/', pre = v.replace(/\/$/, '');
              const hit = type === 'Exact' ? path === v : type === 'PathPrefix' ? path === pre || path.startsWith(pre + '/') : false;
              const rank = (type === 'Exact' ? 10000 : 0) + v.length;
              if (hit && (!best || rank > best.rank)) best = { rank, r, rule };
            }
          }
        }
      }
    }
    if (!listening) return { status: 0, backends: [] };
    if (!best) return { status: 404, backends: [] };
    const backends = (best.rule.backendRefs || []).map((b) => ({ name: b.name, port: b.port, weight: b.weight ?? 1, ok: this.backendOk(best.r, b) })).filter((b) => b.weight > 0);
    return { status: backends.length ? 200 : 500, backends };
  };

  const ageOf = (c, o) => c.age(c.key(o.kind, o.metadata.namespace, o.metadata.name));
  COLS.GatewayClass = { head: ['NAME', 'CONTROLLER', 'ACCEPTED', 'AGE'], row: (c, o) => [o.metadata.name, o.spec.controllerName, 'True', '14d'] };
  COLS.Gateway = { head: ['NAME', 'CLASS', 'ADDRESS', 'PROGRAMMED', 'AGE'], row: (c, o) => [o.metadata.name, o.spec.gatewayClassName, c.programmed(o) ? '172.18.0.40' : '', c.programmed(o) ? 'True' : 'Unknown', ageOf(c, o)] };
  COLS.HTTPRoute = { head: ['NAME', 'HOSTNAMES', 'AGE'], row: (c, o) => [o.metadata.name, o.spec.hostnames ? JSON.stringify(o.spec.hostnames) : '', ageOf(c, o)] };
  DESCRIBE.HTTPRoute = (cl, o) => {
    const ok = cl.raw('Gateway').some((g) => g.spec.listeners.some((l) => cl.attached(g, l, o)));
    const lost = (o.spec.rules || []).flatMap((r) => r.backendRefs || []).filter((b) => !cl.backendOk(o, b));
    return [`Accepted:     ${ok ? 'True' : 'False (жоден слухач Gateway не прийняв маршрут: перевір parentRefs і hostnames)'}`, `ResolvedRefs: ${lost.length ? `False (немає сервісу або порту: ${lost.map((b) => `${b.name}:${b.port}`).join(', ')})` : 'True'}`];
  };
  DESCRIBE.Gateway = (cl, o) => [`Programmed:   ${cl.programmed(o) ? 'True' : `Unknown (GatewayClass "${o.spec.gatewayClassName}" не існує)`}`];

  COMMANDS.curl = (sh, a) => {
    const VAL = ['-H', '--header', '-o', '--output', '-w', '--write-out', '-m', '--max-time', '--connect-timeout', '-X', '--request', '--resolve'];
    const opt = {};
    let url = null;
    for (let i = 0; i < a.length; i++) { if (VAL.includes(a[i])) { opt[a[i]] = a[i + 1]; i++; } else if (a[i].startsWith('-')) opt[a[i]] = true; else url = a[i]; }
    const m = (url || die('curl: (2) no URL specified')).match(/^(?:(https?):\/\/)?([^/:]+)(?::(\d+))?(\/[^?#]*)?/) || die('curl: (3) URL rejected');
    const [, scheme = 'http', host, port = scheme === 'https' ? 443 : 80, path = '/'] = m;
    const name = String(opt['-H'] || opt['--header'] || '').match(/^host:\s*(\S+)/i)?.[1] || host;
    const fmt = opt['-w'] || opt['--write-out'];
    const head = (status) => (Object.keys(opt).some((x) => /^-\w*[iI]$/.test(x)) ? `HTTP/1.1 ${status}\n\n` : '');
    const reply = (status, body) => head(status) + (opt['-o'] || opt['--output'] ? '' : body) + (fmt ? String(fmt).replace('%{http_code}', status).replace(/\\n/g, '\n') : '');
    const direct = sh.host === sh.w.ctx && sh.cl.http?.({ scheme, host, port: Number(port), path, name, insecure: Object.keys(opt).some((x) => /^-\w*k|^--insecure$/.test(x)) });
    if (direct) return reply(direct.status, direct.body);
    const known = sh.host === sh.w.ctx ? sh.w.sites || [] : [];
    if (!known.includes(host) && host !== '172.18.0.40') die(`curl: (6) Could not resolve host: ${host}`);
    const r = sh.cl.route(name, path, Number(port));
    if (!r.status) die(`curl: (7) Failed to connect to ${host} port ${port}: Connection refused`);
    let body = r.status === 404 ? '404: жоден HTTPRoute не підходить' : '500: у правила немає робочих backendRefs';
    if (r.status === 200) {
      const total = r.backends.reduce((s, b) => s + b.weight, 0);
      let at = ((sh.w.hits = (sh.w.hits || 0) + 1) * 37 % 100) / 100 * total;
      const b = r.backends.find((x) => (at -= x.weight) < 0) || r.backends[0];
      if (b.ok) body = `Відповідь від сервісу ${b.name}:${b.port} (шлях ${path})`; else { r.status = 500; body = `500: немає сервісу ${b.name}:${b.port}`; }
    }
    return reply(r.status, body);
  };

  // ---------- patch, drain ----------

  function merge(to, patch, strategic) {
    if (!isMap(patch)) {
      if (strategic && Array.isArray(patch) && Array.isArray(to)) {
        const key = ['name', 'containerPort', 'port', 'mountPath'].find((k) => patch.length && [...patch, ...to].every((x) => isMap(x) && x[k] !== undefined));
        if (key) { const out = clone(to); patch.forEach((p) => { const i = out.findIndex((x) => x[key] === p[key]); if (i < 0) out.push(clone(p)); else out[i] = merge(out[i], p, true); }); return out; }
      }
      return clone(patch);
    }
    const out = isMap(to) ? clone(to) : {};
    Object.entries(patch).forEach(([k, v]) => { if (v === null) delete out[k]; else out[k] = merge(out[k], v, strategic); });
    return out;
  }
  function jsonPatch(target, ops) {
    const o = clone(target);
    ops.forEach((op) => {
      const keys = String(op.path || die('error: у JSON patch потрібен path')).split('/').slice(1).map((k) => k.replace(/~1/g, '/').replace(/~0/g, '~'));
      const last = keys.pop();
      const at = keys.reduce((x, k) => x?.[k], o);
      if (!at || typeof at !== 'object' || (op.op !== 'add' && at[last] === undefined)) die(`error: шляху ${op.path} немає в об’єкті`);
      if (op.op === 'remove') { if (Array.isArray(at)) at.splice(Number(last), 1); else delete at[last]; }
      else if (op.op === 'add' && Array.isArray(at)) at.splice(last === '-' ? at.length : Number(last), 0, clone(op.value));
      else if (op.op === 'add' || op.op === 'replace') at[last] = clone(op.value);
      else die(`error: операція "${op.op}" у симуляторі не підтримується`);
    });
    return o;
  }
  const parsePatch = (text) => { if (/^\s*[[{]/.test(text)) { try { return JSON.parse(text); } catch (e) { die(`error: unable to parse patch: ${e.message}`); } } return parseAll(text)[0]; };

  VERBS.patch = (cl, { pos, f, ns, targets, must }, sh) => {
    const [[kind, name]] = targets(pos.slice(1));
    const o = clone(must(kind, name || die('error: resource name may not be empty')));
    if (o._owned) die('error: цим подом керує Deployment, зміни deployment');
    delete o._age;
    const p = parsePatch(f('patch') || (f('patch-file') && sh.read(f('patch-file'))) || die('error: must specify --patch or --patch-file containing the contents of the patch'));
    const type = f('type') || 'strategic';
    if (type === 'strategic' && /gateway/.test(KINDS[kind][3])) die('Error from server (UnsupportedMediaType): для цього ресурсу додай --type=merge');
    if (type === 'json' && !Array.isArray(p)) die('error: для --type=json потрібен список операцій');
    const r = cl.put(type === 'json' ? jsonPatch(o, p) : merge(o, p, type === 'strategic'), 'apply', namespaced(kind) ? ns : undefined);
    return `${full(kind)}/${name} patched${r.endsWith('unchanged') ? ' (no change)' : ''}`;
  };

  const nodeOf = (cl, pos) => cl.w.objs[`Node//${(pos[1] || die('error: USAGE: cordon|drain|uncordon NODE')).replace(/^nodes?\//, '')}`] || die(`Error from server (NotFound): nodes "${pos[1]}" not found`);
  function setCordon(cl, n, on) {
    if (cl.w.bound) cl.placement(); // нові поди встигають отримати ноду до зміни
    const was = !!n.spec?.unschedulable;
    n.spec = { ...n.spec };
    if (on) n.spec.unschedulable = true; else { delete n.spec.unschedulable; delete (cl.w.drained || {})[n.metadata.name]; }
    return `node/${n.metadata.name} ${was === on ? 'already ' : ''}${on ? 'cordoned' : 'uncordoned'}`;
  }
  VERBS.cordon = (cl, { pos }) => setCordon(cl, nodeOf(cl, pos), true);
  VERBS.uncordon = (cl, { pos }) => setCordon(cl, nodeOf(cl, pos), false);
  VERBS.drain = (cl, { pos, f }) => {
    if (f('dry-run') !== undefined) die('error: у симуляторі drain не має --dry-run');
    const n = nodeOf(cl, pos), name = n.metadata.name;
    const msg = setCordon(cl, n, true);
    const ds = cl.raw('Pod').filter((p) => p.spec.nodeName === name && p.metadata.ownerReferences?.[0].kind === 'DaemonSet').map((p) => `${p.metadata.namespace}/${p.metadata.name}`);
    const rest = cl.w.bound ? cl.onNode(name).filter((p) => p.metadata.ownerReferences?.[0].kind !== 'DaemonSet') : [];
    const ids = (test) => rest.filter(test).map((p) => `${p.metadata.namespace}/${p.metadata.name}`).join(', ');
    const local = ids((p) => (p.spec.volumes || []).some((v) => 'emptyDir' in v)), bare = ids((p) => !p._owned);
    const no = [
      ds.length && !f('ignore-daemonsets') && `cannot delete DaemonSet-managed Pods (use --ignore-daemonsets to ignore): ${ds.join(', ')}`,
      local && !f('delete-emptydir-data') && `cannot delete Pods with local storage (use --delete-emptydir-data to override): ${local}`,
      bare && !f('force') && `cannot delete Pods that declare no controller (use --force to override): ${bare}`,
    ].filter(Boolean);
    if (no.length) die(`${msg}\nerror: unable to drain node "${name}" due to error: ${no.length > 1 ? `[${no.join(', ')}]` : no[0]}`);
    const head = msg + (ds.length ? `\nWarning: ignoring DaemonSet-managed Pods: ${ds.join(', ')}` : '');
    const out = [head];
    if (f('disable-eviction')) { cl.lose(rest); rest.forEach((p) => out.push(`pod/${p.metadata.name} deleted`)); }
    else {
      const { lines, stuck } = cl.evict(rest);
      out.push(...lines);
      if (stuck.length) die([...out, '# симулятор не чекає: справжній drain повторював би спробу кожні 5 секунд, доки не натиснеш Ctrl+C'].join('\n'));
    }
    (cl.w.drained = cl.w.drained || {})[name] = true;
    return [...out, `node/${name} drained`].join('\n');
  };

  // ---------- kustomize ----------

  const K_FIELDS = ['apiVersion', 'kind', 'resources', 'namespace', 'namePrefix', 'nameSuffix', 'replicas', 'images', 'labels', 'patches'];
  const K_LATER = ['commonLabels', 'commonAnnotations', 'configMapGenerator', 'secretGenerator', 'generatorOptions', 'components', 'replacements', 'patchesStrategicMerge', 'patchesJson6902', 'bases', 'helmCharts', 'configurations', 'crds', 'transformers', 'generators', 'openapi', 'vars', 'buildMetadata', 'sortOptions', 'metadata'];

  function kustomize(sh, dir, seen = []) {
    const base = sh.path(dir);
    const file = ['kustomization.yaml', 'kustomization.yml', 'Kustomization'].map((n) => `${base}/${n}`).find((p) => sh.files[p] !== undefined) ||
      die(`error: unable to find one of 'kustomization.yaml', 'kustomization.yml' or 'Kustomization' in directory '${base}'`);
    if (seen.includes(base)) die(`error: cycle detected: ${base}`);
    const k = parseAll(sh.files[file])[0] || {};
    Object.keys(k).forEach((x) => {
      if (K_LATER.includes(x)) die(`error: поле "${x}" є в kustomize, але симулятор його не вміє`);
      if (!K_FIELDS.includes(x)) die(`error: invalid Kustomization: json: unknown field "${x}"`);
    });
    ['resources', 'replicas', 'images', 'labels', 'patches'].forEach((x) => { if (k[x] && !Array.isArray(k[x])) die(`error: invalid Kustomization: ${x} має бути списком`); });
    const orig = new Map();
    const objs = (k.resources || []).flatMap((r) => {
      if (/^\w+:\/\//.test(r)) die('error: симулятор не завантажує віддалені ресурси');
      const p = sh.path(`${base}/${r}`);
      if (sh.files[p] !== undefined) return parseAll(sh.files[p]).map(clone);
      if (sh.dirs().has(p)) return kustomize(sh, p, [...seen, base]);
      return die(`error: accumulating resources: accumulation err='accumulating resources from '${r}': evalsymlink failure on '${p}' : no such file or directory'`);
    });
    if (!objs.length) die('error: kustomization.yaml is empty');
    objs.forEach((o) => { if (!o?.kind || !o.metadata?.name) die('error: у ресурсі немає kind або metadata.name'); orig.set(o, o.metadata.name); });

    (k.patches || []).forEach((x) => {
      const p = parsePatch(x.patch || (x.path && sh.read(`${base}/${x.path}`)) || die('error: must specify a patch or path'));
      const t = x.target || (Array.isArray(p) ? die('error: для JSON patch потрібен target') : { kind: p.kind, name: p.metadata?.name });
      const hit = objs.filter((o) => (!t.kind || o.kind === t.kind) && (!t.name || o.metadata.name === t.name));
      if (!hit.length) die(`error: no matches for Id ${t.kind || ''}/${t.name || ''}; failed to find unique target for patch`);
      hit.forEach((o) => { const n = Array.isArray(p) ? jsonPatch(o, p) : merge(o, { ...p, metadata: { ...p.metadata, name: o.metadata.name } }, true); Object.keys(o).forEach((y) => delete o[y]); Object.assign(o, n); });
    });
    const podSpec = (o) => (o.kind === 'Pod' ? o.spec : o.spec?.template?.spec);
    objs.forEach((o) => {
      if (k.namespace && KINDS[o.kind] && namespaced(o.kind)) o.metadata.namespace = k.namespace;
      if (o.kind !== 'Namespace') o.metadata.name = `${k.namePrefix || ''}${o.metadata.name}${k.nameSuffix || ''}`;
      (k.labels || []).forEach((l) => {
        o.metadata.labels = { ...o.metadata.labels, ...l.pairs };
        if ((l.includeSelectors || l.includeTemplates) && o.spec?.template) o.spec.template.metadata = { ...o.spec.template.metadata, labels: { ...o.spec.template.metadata?.labels, ...l.pairs } };
        if (l.includeSelectors && o.kind === 'Service') o.spec.selector = { ...o.spec.selector, ...l.pairs };
        if (l.includeSelectors && o.spec?.template) o.spec.selector = { ...o.spec.selector, matchLabels: { ...o.spec.selector?.matchLabels, ...l.pairs } };
      });
      (k.images || []).forEach((im) => {
        if (im.newTag !== undefined && typeof im.newTag !== 'string') die('error: invalid Kustomization: json: cannot unmarshal number into Go struct field Image.images.newTag of type string (візьми тег у лапки)');
        (podSpec(o)?.containers || []).forEach((c) => {
          const [, name, tag = ''] = c.image.match(/^(.*?)(:[^:/]+)?$/);
          if (name === im.name) c.image = (im.newName || name) + (im.newTag ? `:${im.newTag}` : tag);
        });
      });
    });
    (k.replicas || []).forEach((r) => {
      const hit = objs.filter((o) => o.kind === 'Deployment' && (orig.get(o) === r.name || o.metadata.name === r.name));
      if (!hit.length) die(`error: resource with name ${r.name} does not match a config with the following GVK [Deployment.apps]`);
      hit.forEach((o) => { o.spec.replicas = r.count; });
    });
    return objs;
  }
  const rendered = (list) => list.map((o) => dump(o)).join('\n---\n');
  VERBS.kustomize = (cl, { pos }, sh) => rendered(kustomize(sh, pos[1] || '.'));
  COMMANDS.kustomize = (sh, a) => (a[0] === 'build' ? rendered(kustomize(sh, a[1] || '.')) : die('usage: kustomize build <тека>'));

  // ---------- helm ----------

  COMMANDS.helm = (sh, argv) => {
    if (sh.host !== sh.w.ctx || !sh.w.helm) die('bash: helm: command not found (у цьому завданні helm не потрібен)');
    const { pos, flags, f } = flagsOf(argv[0] === 'search' ? argv.map((x) => (x === '-l' ? '--versions' : x)) : argv);
    const H = sh.w.helm, cl = sh.cl, ns = f('namespace') || 'default';
    const err = (m) => die(`Error: ${m}`);
    const need = (n, what) => pos[n] || err(`потрібно вказати ${what}`);
    const rel = (name) => H.releases.find((r) => r.name === name && r.ns === ns);
    const last = (r) => r.revs[r.revs.length - 1];
    const known = (name) => rel(name) || err(`release: not found (шукали "${name}" у namespace ${ns}, перевір -n)`);
    const chart = (ref) => {
      let charts, name, url;
      if (f('repo')) { url = f('repo').replace(/\/$/, ''); name = ref; } else { const [repo, n] = ref.split('/'); name = n; url = H.repos[repo] || err(n ? `repo ${repo} not found` : `chart "${ref}" not found: потрібно <репозиторій>/<chart>`); }
      charts = H.remote[url] || err(`looks like "${url}" is not a valid chart repository or cannot be reached`);
      const c = charts[name] || err(`chart "${name}" not found in ${url} repository`);
      const version = f('version') || c.versions[0].version;
      const v = c.versions.find((x) => x.version === version.replace(/^v/, '')) || err(`chart "${name}" version "${version}" not found in ${url} repository`);
      return { name, ...c, ...v };
    };
    const given = () => {
      let out = {};
      [...(flags.filename || []), ...(flags.values || [])].forEach((p) => { out = merge(out, parseAll(sh.read(p))[0] || {}); });
      const set = (typed) => (pair) => pair.split(/(?<!\\),/).forEach((one) => {
        const i = one.indexOf('=');
        if (i < 1) err(`failed parsing --set data: key "${one}" has no value`);
        const keys = one.slice(0, i).split('.'), raw = one.slice(i + 1), lastKey = keys.pop();
        const at = keys.reduce((o, k) => (o[k] = isMap(o[k]) ? o[k] : {}), out);
        at[lastKey] = typed && /^(true|false|null|-?\d+)$/.test(raw) ? JSON.parse(raw) : raw;
      });
      (flags.set || []).forEach(set(true)); (flags['set-string'] || []).forEach(set(false));
      return out;
    };
    const render = (name, c, vals) => c.render(name, merge(c.values, vals), c).map((o) => { if (namespaced(o.kind)) o.metadata.namespace = ns; return o; });
    const keys = (list) => list.map((o) => cl.key(o.kind, o.metadata.namespace, o.metadata.name));
    const commit = (r, rev) => {
      const old = r.revs.length ? keys(last(r).objs) : [];
      rev.objs.forEach((o) => cl.put(o, 'apply'));
      old.filter((k) => !keys(rev.objs).includes(k)).forEach((k) => delete cl.w.objs[k]);
      r.revs.push({ ...rev, n: r.revs.length + 1 });
      return `NAME: ${r.name}\nNAMESPACE: ${r.ns}\nSTATUS: deployed\nREVISION: ${r.revs.length}`;
    };
    const install = (name, c) => {
      if (rel(name)) err('INSTALLATION FAILED: cannot reuse a name that is still in use');
      const vals = given(), objs = render(name, c, vals);
      if (f('dry-run')) return `MANIFEST:\n---\n${rendered(objs)}`;
      if (!cl.w.objs[`Namespace//${ns}`]) { if (!f('create-namespace')) err(`INSTALLATION FAILED: create: failed to create: namespaces "${ns}" not found`); cl.put({ apiVersion: 'v1', kind: 'Namespace', metadata: { name: ns, labels: { 'kubernetes.io/metadata.name': ns } } }, 'create'); }
      const r = { name, ns, revs: [] };
      const out = commit(r, { chart: c, vals, objs, note: 'Install complete' });
      H.releases.push(r);
      return out;
    };
    const line = (r) => [r.name, r.ns, last(r).n, 'deployed', `${last(r).chart.name}-${last(r).chart.version}`, last(r).chart.app];

    switch (pos[0]) {
      case 'version': return 'version.BuildInfo{Version:"симулятор"}';
      case 'repo':
        if (pos[1] === 'add') {
          const [name, url] = [need(2, 'ім’я репозиторію'), need(3, 'адресу репозиторію').replace(/\/$/, '')];
          if (!H.remote[url]) err(`looks like "${url}" is not a valid chart repository or cannot be reached`);
          if (H.repos[name] && H.repos[name] !== url && !f('force-update')) err(`repository name (${name}) already exists, please specify a different name`);
          H.repos[name] = url;
          return `"${name}" has been added to your repositories`;
        }
        if (pos[1] === 'list' || pos[1] === 'ls') return Object.keys(H.repos).length ? table([['NAME', 'URL'], ...Object.entries(H.repos)]) : err('no repositories to show');
        if (pos[1] === 'update') return Object.keys(H.repos).length ? 'Hang tight while we grab the latest from your chart repositories...\nUpdate Complete. ⎈Happy Helming!⎈' : err('no repositories found. You must add one before updating');
        if (pos[1] === 'remove' || pos[1] === 'rm') { if (!H.repos[pos[2]]) err(`no repo named "${pos[2]}" found`); delete H.repos[pos[2]]; return `"${pos[2]}" has been removed from your repositories`; }
        return err('є helm repo add, list, update, remove');
      case 'search': {
        if (pos[1] !== 'repo') err('симулятор підтримує helm search repo');
        if (!Object.keys(H.repos).length) err('no repositories configured');
        const rows = Object.entries(H.repos).flatMap(([r, url]) => Object.entries(H.remote[url]).flatMap(([n, c]) => (f('versions') ? c.versions : c.versions.slice(0, 1)).map((v) => [`${r}/${n}`, v.version, v.app, c.about]))).filter((x) => !pos[2] || (x[0] + x[3]).includes(pos[2]));
        return rows.length ? table([['NAME', 'CHART VERSION', 'APP VERSION', 'DESCRIPTION'], ...rows]) : 'No results found';
      }
      case 'show': {
        const c = chart(need(2, 'chart'));
        return pos[1] === 'values' ? dump(c.values) : pos[1] === 'chart' ? dump({ apiVersion: 'v2', name: c.name, version: c.version, appVersion: c.app, description: c.about }) : err('є helm show values і helm show chart');
      }
      case 'template': return rendered(render(pos[2] ? pos[1] : 'release-name', chart(pos[2] || need(1, 'chart')), given()));
      case 'install': return install(need(1, 'ім’я релізу'), chart(need(2, 'chart')));
      case 'upgrade': {
        const name = need(1, 'ім’я релізу'), c = chart(need(2, 'chart')), r = rel(name);
        if (!r) return f('install') || f('i') ? install(name, c) : err(`UPGRADE FAILED: "${name}" has no deployed releases`);
        const mine = given();
        const vals = f('reuse-values') || (!Object.keys(mine).length && !f('reset-values')) ? merge(last(r).vals, mine) : mine;
        const objs = render(name, c, vals);
        return f('dry-run') ? `MANIFEST:\n---\n${rendered(objs)}` : `Release "${name}" has been upgraded. Happy Helming!\n${commit(r, { chart: c, vals, objs, note: 'Upgrade complete' })}`;
      }
      case 'list': case 'ls': return table([['NAME', 'NAMESPACE', 'REVISION', 'STATUS', 'CHART', 'APP VERSION'], ...H.releases.filter((r) => f('all-namespaces') || r.ns === ns).map(line)]);
      case 'status': { const r = known(need(1, 'ім’я релізу')); return `NAME: ${r.name}\nNAMESPACE: ${r.ns}\nSTATUS: deployed\nREVISION: ${last(r).n}`; }
      case 'get': {
        const r = known(need(2, 'ім’я релізу')), v = last(r);
        if (pos[1] === 'manifest') return `---\n${rendered(v.objs)}`;
        if (pos[1] === 'values') { const all = f('all') || f('a'), vals = all ? merge(v.chart.values, v.vals) : v.vals; return `${all ? 'COMPUTED' : 'USER-SUPPLIED'} VALUES:\n${Object.keys(vals).length ? dump(vals) : 'null'}`; }
        return err('є helm get values і helm get manifest');
      }
      case 'history': return table([['REVISION', 'STATUS', 'CHART', 'APP VERSION', 'DESCRIPTION'], ...known(need(1, 'ім’я релізу')).revs.map((v, i, l) => [v.n, i === l.length - 1 ? 'deployed' : 'superseded', `${v.chart.name}-${v.chart.version}`, v.chart.app, v.note])]);
      case 'rollback': {
        const r = known(need(1, 'ім’я релізу')), n = Number(pos[2] || 0) || last(r).n - 1;
        const to = r.revs.find((v) => v.n === n) || err(`release has no ${n} version`);
        commit(r, { ...to, objs: clone(to.objs), note: `Rollback to ${n}` });
        return 'Rollback was a success! Happy Helming!';
      }
      case 'uninstall': case 'delete': { const r = known(need(1, 'ім’я релізу')); keys(last(r).objs).forEach((k) => delete cl.w.objs[k]); H.releases.splice(H.releases.indexOf(r), 1); return `release "${r.name}" uninstalled`; }
      default: return err(`unknown command "${pos[0] || ''}" for "helm" (у симуляторі є repo, search, show, template, install, upgrade, list, status, get, history, rollback, uninstall)`);
    }
  };

  // ---------- apt і kubeadm ----------

  const aptOf = (sh, cmd) => sh.w.hosts[sh.host].apt || die(`bash: ${cmd}: у цьому завданні на ${sh.host} пакети чіпати не потрібно`);
  const REV = '-1.1', LIST = '/etc/apt/sources.list.d/kubernetes.list';
  const cmp = (a, b) => { const [x, y] = [a, b].map((v) => v.replace(/^v/, '').split('.').map(Number)); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };
  const minor = (v) => v.replace(/^v/, '').split('.').slice(0, 2).join('.');

  COMMANDS['apt-get'] = COMMANDS.apt = (sh, a, root) => {
    const A = aptOf(sh, 'apt-get');
    const { pos, f } = flagsOf(a);
    if (['update', 'install', 'upgrade', 'dist-upgrade', 'remove'].includes(pos[0]) && !root) die('E: Could not open lock file /var/lib/dpkg/lock-frontend - open (13: Permission denied)\nE: Are you root?');
    if (pos[0] === 'update') {
      const src = (sh.files[LIST] || '').split('\n').find((l) => /^\s*deb\s/.test(l)) || '';
      const m = src.match(/https:\/\/pkgs\.k8s\.io\/core:\/stable:\/v(\d+\.\d+)\/deb\/?\s+\/\s*$/);
      if (!m || !A.avail[m[1]]) die(`E: The repository '${(src.match(/https?:\S+/) || ['?'])[0]} InRelease' does not have a Release file. (перевір ${LIST})`);
      A.index = m[1];
      return `Get:1 https://pkgs.k8s.io/core:/stable:/v${m[1]}/deb  InRelease\nReading package lists... Done`;
    }
    if (pos[0] !== 'install') die(`E: у симуляторі є apt-get update і apt-get install${/upgrade/.test(pos[0]) ? '. Оновлювати всі пакети одразу тут не можна' : ''}`);
    if (pos.length < 2) die('E: вкажи пакет, наприклад kubeadm=1.37.4-1.1');
    const plan = pos.slice(1).map((x) => {
      const [name, want] = x.split('=');
      if (!A.inst[name]) die(`E: Unable to locate package ${name}`);
      const pre = want?.replace(/\*$/, '');
      const v = A.avail[A.index].find((y) => !want || (want.endsWith('*') ? (y + REV).startsWith(pre) : y + REV === want)) || die(`E: Version '${want}' for '${name}' was not found`);
      return [name, v];
    });
    const change = plan.filter(([n, v]) => v !== A.inst[n]);
    if (change.some(([n]) => A.held.includes(n)) && !f('allow-change-held-packages')) die('E: Held packages were changed and -y was used without --allow-change-held-packages.');
    if (change.some(([n, v]) => cmp(v, A.inst[n]) < 0) && !f('allow-downgrades')) die('E: Packages were downgraded and -y was used without --allow-downgrades.');
    const out = plan.map(([n, v]) => (v === A.inst[n] ? `${n} is already the newest version (${v}${REV}).` : `Unpacking ${n} (${v}${REV}) over (${A.inst[n]}${REV}) ...\nSetting up ${n} (${v}${REV}) ...`)).join('\n');
    change.forEach(([n, v]) => { A.inst[n] = v; });
    return out;
  };
  COMMANDS['apt-cache'] = (sh, a) => {
    const A = aptOf(sh, 'apt-cache');
    if (!['madison', 'policy'].includes(a[0])) die('E: у симуляторі є apt-cache madison <пакет>');
    if (!A.inst[a[1]]) die(`N: Unable to locate package ${a[1] || ''}`);
    return A.avail[A.index].map((v) => ` ${a[1]} | ${v}${REV} | https://pkgs.k8s.io/core:/stable:/v${A.index}/deb  Packages`).join('\n');
  };
  COMMANDS['apt-mark'] = (sh, a, root) => {
    const A = aptOf(sh, 'apt-mark');
    if (a[0] === 'showhold') return A.held.join('\n');
    if (!['hold', 'unhold'].includes(a[0]) || a.length < 2) die('usage: apt-mark hold|unhold|showhold <пакети>');
    if (!root) die('E: Could not create temporary file for /var/lib/apt/extended_states - Permission denied');
    return a.slice(1).map((p) => {
      if (!A.inst[p]) die(`E: Unable to locate package ${p}`);
      const was = A.held.includes(p), on = a[0] === 'hold';
      A.held = A.held.filter((x) => x !== p).concat(on ? p : []).sort();
      return was === on ? `${p} was already ${on ? 'set on' : 'not on'} hold.` : on ? `${p} set on hold.` : `Canceled hold on ${p}.`;
    }).join('\n');
  };

  COMMANDS.kubelet = (sh, a) => (a[0] === '--version' ? `Kubernetes v${aptOf(sh, 'kubelet').inst.kubelet}` : die('kubelet запускає systemd: systemctl restart kubelet'));
  COMMANDS.kubeadm = (sh, a, root) => {
    const A = aptOf(sh, 'kubeadm'), w = sh.w;
    const { pos, f } = flagsOf(a);
    const tool = `v${A.inst.kubeadm}`;
    if (pos[0] === 'version') return f('output') === 'short' ? tool : `kubeadm version: &version.Info{GitVersion:"${tool}"}`;
    if (pos[0] !== 'upgrade') die('error: у симуляторі є kubeadm version і kubeadm upgrade plan|apply');
    if (!root) die('error execution phase preflight: [preflight] Some fatal errors occurred:\n\t[ERROR IsPrivilegedUser]: user is not running as root');
    if (pos[1] === 'node') die('error: «kubeadm upgrade node» призначена для інших control plane нод і воркерів. Перша control plane нода оновлюється через «kubeadm upgrade apply»');
    if (pos[1] === 'plan') {
      const best = cmp(tool, w.serverVersion) > 0;
      return [`[upgrade/versions] Cluster version: ${w.serverVersion}`, `[upgrade/versions] kubeadm version: ${tool}`, ...(best ? ['', table([['COMPONENT', 'CURRENT', 'TARGET'], ...['kube-apiserver', 'kube-controller-manager', 'kube-scheduler'].map((x) => [x, w.serverVersion, tool])]), '', 'You can now apply the upgrade by executing the following command:', '', `\tkubeadm upgrade apply ${tool}`] : ['', `Новіших версій для kubeadm ${tool} немає. Щоб перейти вище, спершу онови сам kubeadm.`])].join('\n');
    }
    if (pos[1] !== 'apply') die('error: є kubeadm upgrade plan і kubeadm upgrade apply <версія>');
    const v = 'v' + (pos[2] || die('error: missing one or more required arguments. Required arguments: [version]')).replace(/^v/, '');
    if (!/^v\d+\.\d+\.\d+$/.test(v)) die(`error: couldn't parse version "${pos[2]}"`);
    if (cmp(v, tool) > 0) die(`[upgrade/version] FATAL: the --version argument is invalid due to these errors:\n\n\t- Specified version to upgrade to "${v}" is higher than the kubeadm version "${tool}". Upgrade kubeadm first using the tool you used to install kubeadm`);
    if (cmp(v, w.serverVersion) < 0) die(`error: версія ${v} старіша за поточну ${w.serverVersion}`);
    if (!A.avail[minor(v)]?.includes(v.slice(1))) die(`[ERROR ImagePull]: failed to pull image registry.k8s.io/kube-apiserver:${v}: not found`);
    w.serverVersion = v;
    sh.cl.raw('Pod', 'kube-system').forEach((p) => p.spec.containers.forEach((c) => { if (/\/kube-(apiserver|controller-manager|scheduler):/.test(c.image)) c.image = c.image.replace(/:v[\d.]+$/, `:${v}`); }));
    return `[upgrade/prepull] Pulling images required for setting up a Kubernetes cluster\n[upgrade/apply] Upgrading your Static Pod-hosted control plane to version "${v}"\n[upgrade/successful] SUCCESS! Your cluster was upgraded to "${v}". Enjoy!\n[upgrade/kubelet] Now that your control plane is upgraded, please proceed with upgrading your kubelets if you haven't already done so.`;
  };

  /* Нода показує версію того kubelet, який зараз запущений, а не того, що лежить на диску. */
  function onStart(sh, name) {
    const host = sh.w.hosts[sh.host], node = sh.w.objs[`Node//${sh.host}`];
    if (name !== 'kubelet' || !host.apt || !node) return;
    const v = `v${host.apt.inst.kubelet}`;
    if (sh.w.drained?.[sh.host]) host.drainedOn = v;
    node.status = { ...node.status, nodeInfo: { ...node.status?.nodeInfo, kubeletVersion: v } };
  }

  /* Доступ до файлів хоста без термінала, для перевірок. */
  const filesOf = (w, host) => Object.assign(Object.create(Shell.prototype), { w, host, root: false });
  Object.assign(window.KubeSim, { kustomize, corefileError, onStart, filesOf });
})();
