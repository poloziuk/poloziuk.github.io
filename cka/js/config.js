/* Доповнення до симулятора: ConfigMap і Secret (змінні та файли) і проби.
 *
 * Змінні середовища под читає лише під час старту. У світах із world.bound це видно: w.env пам’ятає, з чим стартував кожен под.
 * world.apps = { образ: { name, port, paths: { шлях: код }, start: секунди до готовності } } описує застосунок, який перевіряють проби. */
(function () {
  const { Cluster, COLS, COMMANDS, VALIDATE, DESCRIBE, CREATE, EXEC, die } = window.KubeSim;
  const encode = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
  const decode = (s) => new TextDecoder().decode(Uint8Array.from(atob(String(s).replace(/\s/g, '')), (c) => c.charCodeAt(0)));

  // ---------- ConfigMap і Secret ----------

  const strings = (o, field, inv) => {
    const v = o[field];
    if (v === undefined || v === null) return;
    if (typeof v !== 'object' || Array.isArray(v)) inv(field, 'має бути набором пар ключ: значення');
    Object.entries(v).forEach(([k, x]) => {
      if (!/^[-._a-zA-Z0-9]+$/.test(k)) inv(`${field}[${k}]`, 'a valid config key must consist of alphanumeric characters, \'-\', \'_\' or \'.\'');
      if (typeof x !== 'string') die(`Error from server (BadRequest): ${o.kind} in version "v1" cannot be handled as a ${o.kind}: json: cannot unmarshal ${typeof x} into Go struct field ${o.kind}.${field} of type string (візьми значення ${k} в лапки)`);
    });
  };
  VALIDATE.ConfigMap = (o, { inv }) => strings(o, 'data', inv);
  VALIDATE.Secret = (o, { inv }) => {
    strings(o, 'data', inv); strings(o, 'stringData', inv);
    Object.entries(o.data || {}).forEach(([k, v]) => { try { decode(v); } catch (e) { die(`Error from server (BadRequest): Secret in version "v1" cannot be handled as a Secret: illegal base64 data (ключ ${k}; для звичайного тексту є stringData)`); } });
    if (o.stringData) { o.data = { ...o.data, ...Object.fromEntries(Object.entries(o.stringData).map(([k, v]) => [k, encode(v)])) }; delete o.stringData; }
    o.type = o.type || 'Opaque';
  };
  COLS.Secret = { head: ['NAME', 'TYPE', 'DATA', 'AGE'], row: (c, o) => [o.metadata.name, o.type || 'Opaque', Object.keys(o.data || {}).length, c.age(c.key('Secret', o.metadata.namespace, o.metadata.name))] };
  /* Як і справжній describe, показує лише розмір значень. */
  DESCRIBE.Secret = (c, o) => { const rows = Object.entries(o.data || {}).map(([k, v]) => `${k}:  ${new TextEncoder().encode(decode(v)).length} bytes`); delete o.data; return ['Data', '====', ...rows]; };

  const pairs = ({ flags, read }) => {
    const out = {};
    const add = (k, v) => { if (out[k] !== undefined) die(`error: cannot add key ${k}, another key by that name already exists`); out[k] = v; };
    (flags['from-literal'] || []).forEach((x) => { const i = x.indexOf('='); if (i < 1) die(`error: invalid literal source ${x}, expected key=value`); add(x.slice(0, i), x.slice(i + 1)); });
    (flags['from-file'] || []).forEach((x) => { const i = x.indexOf('='), path = x.slice(i + 1); add(i > 0 ? x.slice(0, i) : path.split('/').pop(), read(path)); });
    (flags['from-env-file'] || []).forEach((x) => read(x).split('\n').filter((l) => l.trim() && !l.startsWith('#')).forEach((l) => { const i = l.indexOf('='); add(l.slice(0, i), l.slice(i + 1)); }));
    return out;
  };
  CREATE.ConfigMap = (a) => [a.pos[2], { data: pairs(a) }];
  CREATE.Secret = (a) => {
    if (a.pos[2] !== 'generic') die('error: у симуляторі є лише kubectl create secret generic <ім’я>');
    return [a.pos[3] || die('error: exactly one NAME is required, got 0'), { type: a.flags.type?.[0] || 'Opaque', data: Object.fromEntries(Object.entries(pairs(a)).map(([k, v]) => [k, encode(v)])) }];
  };
  COMMANDS.base64 = (sh, a, root, stdin) => {
    const file = a.find((x) => !x.startsWith('-') && !/^\d+$/.test(x));
    const text = file ? sh.read(file) : stdin ?? die('base64: потрібен файл або дані через |');
    if (a.some((x) => ['-d', '-D', '--decode'].includes(x))) { try { return decode(text); } catch (e) { return die('base64: invalid input'); } }
    return encode(file || sh.prevRaw ? text : text + '\n'); // звичайний echo додає перенос рядка, echo -n ні
  };

  // ---------- що бачить контейнер ----------

  const source = (cl, kind, ns, ref) => { const o = cl.w.objs[`${kind}/${ns}/${ref.name}`]; return o && Object.fromEntries(Object.entries(o.data || {}).map(([k, v]) => [k, kind === 'Secret' ? decode(v) : v])); };
  const none = (kind, name) => `${kind.toLowerCase()} "${name}" not found`;

  function resolveEnv(cl, p) {
    const ns = p.metadata.namespace;
    let error = null;
    const env = (p.spec.containers || []).map((c) => {
      const out = {};
      (c.envFrom || []).forEach((e) => [['ConfigMap', e.configMapRef], ['Secret', e.secretRef]].forEach(([kind, ref]) => {
        if (!ref) return;
        const data = source(cl, kind, ns, ref);
        if (!data && !ref.optional) error = error || none(kind, ref.name);
        Object.entries(data || {}).forEach(([k, v]) => { out[(e.prefix || '') + k] = v; });
      }));
      (c.env || []).forEach((e) => {
        if (!e.valueFrom) { out[e.name] = e.value ?? ''; return; }
        const [kind, ref] = e.valueFrom.secretKeyRef ? ['Secret', e.valueFrom.secretKeyRef] : ['ConfigMap', e.valueFrom.configMapKeyRef];
        if (!ref) return;
        const data = source(cl, kind, ns, ref);
        if (data?.[ref.key] !== undefined) out[e.name] = data[ref.key];
        else if (!ref.optional) error = error || (data ? `couldn't find key ${ref.key} in ${kind} ${ns}/${ref.name}` : none(kind, ref.name));
      });
      return out;
    });
    return { env, error };
  }
  Cluster.prototype.envOf = function (p) {
    const key = `${p.metadata.namespace}/${p.metadata.name}`, kept = this.w.bound && (this.w.env = this.w.env || {});
    if (kept?.[key]) return { env: kept[key], error: null };
    const r = resolveEnv(this, p);
    if (kept && !r.error) kept[key] = r.env;
    return r;
  };
  /* Запам’ятовує змінні вже запущених подів, доки ConfigMap ще не змінили. */
  Cluster.prototype.observe = function () { if (this.w.bound) this.pods().forEach((p) => this.envOf(p)); };
  const put = Cluster.prototype.put;
  Cluster.prototype.put = function (...a) { this.observe(); const r = put.apply(this, a); this.observe(); return r; };

  const volumeFiles = (cl, ns, v) => {
    const [kind, ref] = v.secret ? ['Secret', { ...v.secret, name: v.secret.secretName }] : v.configMap ? ['ConfigMap', v.configMap] : [];
    if (!kind) return {};
    const data = source(cl, kind, ns, ref);
    if (!data) return ref.optional ? {} : { error: `MountVolume.SetUp failed for volume "${v.name}" : ${none(kind, ref.name)}` };
    if (!ref.items) return { files: data };
    const lost = ref.items.find((i) => data[i.key] === undefined);
    return lost && !ref.optional ? { error: `MountVolume.SetUp failed for volume "${v.name}" : references non-existent config key: ${lost.key}` } : { files: Object.fromEntries(ref.items.map((i) => [i.path, data[i.key]])) };
  };
  /* { повний шлях: вміст } для першого контейнера. */
  Cluster.prototype.mounted = function (p) {
    const out = {};
    (p.spec.containers[0].volumeMounts || []).forEach((m) => {
      const v = (p.spec.volumes || []).find((x) => x.name === m.name);
      const { files = {} } = v ? volumeFiles(this, p.metadata.namespace, v) : {};
      const at = m.mountPath.replace(/\/$/, '');
      if (m.subPath) { if (files[m.subPath] !== undefined) out[at] = files[m.subPath]; } else Object.entries(files).forEach(([k, x]) => { out[`${at}/${k}`] = x; });
    });
    return out;
  };
  EXEC.env = EXEC.printenv = (cl, p, cmd) => {
    const env = { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', HOSTNAME: p.metadata.name, ...cl.envOf(p).env[0] };
    if (cmd[0] === 'printenv' && cmd[1]) return env[cmd[1]] ?? die('command terminated with exit code 1');
    return Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n');
  };
  EXEC.cat = (cl, p, cmd) => cl.mounted(p)[cmd[1]]?.replace(/\n$/, '') ?? die(`cat: ${cmd[1] || ''}: No such file or directory\ncommand terminated with exit code 1`);
  EXEC.ls = (cl, p, cmd) => {
    const dir = (cmd.slice(1).find((x) => !x.startsWith('-')) || '').replace(/\/$/, '');
    if (!dir) return null;
    const names = Object.keys(cl.mounted(p)).filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1));
    return names.length ? names.sort().join('\n') : null;
  };

  // ---------- проби ----------

  const KIND = { startupProbe: 'Startup', readinessProbe: 'Readiness', livenessProbe: 'Liveness' };
  const budget = (p) => (p.initialDelaySeconds ?? 0) + (p.periodSeconds ?? 10) * (p.failureThreshold ?? 3);
  function failure(c, app, probe) {
    const num = (port) => (typeof port === 'number' ? port : (c.ports || []).find((x) => x.name === port)?.containerPort);
    const refused = (port) => `dial tcp 10.244.1.23:${port}: connect: connection refused`;
    if (probe.httpGet) {
      const { port, path = '/' } = probe.httpGet;
      if (num(port) !== app.port) return `Get "http://10.244.1.23:${num(port) ?? port}${path}": ${refused(num(port) ?? port)}`;
      const code = app.paths[path] || 404;
      return code < 400 ? null : `HTTP probe failed with statuscode: ${code}`;
    }
    return probe.tcpSocket && num(probe.tcpSocket.port) !== app.port ? refused(num(probe.tcpSocket.port) ?? probe.tcpSocket.port) : null;
  }
  function probes(cl, p) {
    for (const c of p.spec.containers) {
      const app = cl.w.apps?.[c.image];
      if (!app) continue;
      const slow = (x) => `Get "http://10.244.1.23:${app.port}${x.httpGet?.path || '/'}": dial tcp 10.244.1.23:${app.port}: connect: connection refused`;
      const { startupProbe: s, livenessProbe: l, readinessProbe: r } = c;
      const late = (x) => failure(c, app, x) || (budget(x) < app.start ? slow(x) : null);
      const kill = s && late(s) ? ['startupProbe', late(s)] : l && (s ? failure(c, app, l) : late(l)) ? ['livenessProbe', s ? failure(c, app, l) : late(l)] : null;
      if (kill) return { kill, app, c };
      if (r && failure(c, app, r)) return { wait: failure(c, app, r) };
    }
    return {};
  }

  const status = Cluster.prototype.podStatus;
  /* [статус, пояснення, події] */
  Cluster.prototype.podStatus = function (p) {
    const base = status.call(this, p);
    if (base[0] !== 'Running') return base;
    for (const v of p.spec.volumes || []) { const { error } = volumeFiles(this, p.metadata.namespace, v); if (error) return ['ContainerCreating', error]; }
    const { error } = this.envOf(p);
    if (error) return ['CreateContainerConfigError', `Error: ${error}`];
    const { kill, wait, app, c } = probes(this, p);
    if (kill) return ['CrashLoopBackOff', `${app.name}: starting, loading data...\n${app.name}: received SIGTERM, shutting down before the start was complete`, [['Unhealthy', `${KIND[kill[0]]} probe failed: ${kill[1]}`], ['Killing', `Container ${c.name} failed ${KIND[kill[0]].toLowerCase()} probe, will be restarted`]]];
    return wait ? ['Running', '', [['Unhealthy', `Readiness probe failed: ${wait}`]]] : base;
  };
  Cluster.prototype.ready = function (p) { const s = this.podStatus(p); return s[0] === 'Running' && !s[2]; };

  // ---------- перевірка шаблону пода ----------

  const CONTAINER = ['name', 'image', 'command', 'args', 'workingDir', 'ports', 'env', 'envFrom', 'resources', 'volumeMounts', 'volumeDevices', 'livenessProbe', 'readinessProbe', 'startupProbe', 'lifecycle', 'terminationMessagePath', 'terminationMessagePolicy', 'imagePullPolicy', 'securityContext', 'stdin', 'stdinOnce', 'tty', 'resizePolicy', 'restartPolicy'];
  function podSpec(spec, path, { inv, strict, arr }) {
    ['containers', 'initContainers'].forEach((list) => (spec[list] || []).forEach((c, i) => {
      const at = `${path}.${list}[${i}]`;
      strict(c, CONTAINER, at);
      ['env', 'envFrom', 'ports'].forEach((k) => arr(c[k], `${at}.${k}`));
      (c.env || []).forEach((e, j) => {
        const e1 = `${at}.env[${j}]`;
        strict(e, ['name', 'value', 'valueFrom'], e1);
        if (!e?.name) inv(`${e1}.name`, 'Required value');
        if (e.value !== undefined && typeof e.value !== 'string') inv(`${e1}.value`, `cannot unmarshal ${typeof e.value} into Go struct field EnvVar.value of type string (візьми значення в лапки)`);
        if (e.valueFrom && e.value) inv(`${e1}.valueFrom`, 'may not be specified when `value` is not empty');
        strict(e.valueFrom, ['secretKeyRef', 'configMapKeyRef', 'fieldRef', 'resourceFieldRef', 'fileKeyRef'], `${e1}.valueFrom`);
        ['secretKeyRef', 'configMapKeyRef'].forEach((k) => { const r = e.valueFrom?.[k]; if (!r) return; strict(r, ['name', 'key', 'optional'], `${e1}.valueFrom.${k}`); if (!r.key) inv(`${e1}.valueFrom.${k}.key`, 'Required value'); });
      });
      (c.envFrom || []).forEach((e, j) => { strict(e, ['configMapRef', 'secretRef', 'prefix'], `${at}.envFrom[${j}]`); ['configMapRef', 'secretRef'].forEach((k) => strict(e?.[k], ['name', 'optional'], `${at}.envFrom[${j}].${k}`)); });
      Object.keys(KIND).forEach((k) => {
        const p = c[k], p1 = `${at}.${k}`;
        if (p === undefined || p === null) return;
        strict(p, ['httpGet', 'tcpSocket', 'exec', 'grpc', 'initialDelaySeconds', 'periodSeconds', 'timeoutSeconds', 'successThreshold', 'failureThreshold', 'terminationGracePeriodSeconds'], p1);
        const how = ['httpGet', 'tcpSocket', 'exec', 'grpc'].filter((x) => p[x]);
        if (!how.length) inv(p1, 'Required value: must specify a handler type');
        if (how.length > 1) inv(p1, 'Forbidden: may not specify more than 1 handler type');
        strict(p.httpGet, ['path', 'port', 'host', 'scheme', 'httpHeaders'], `${p1}.httpGet`);
        if ((p.httpGet && !p.httpGet.port) || (p.tcpSocket && !p.tcpSocket.port)) inv(`${p1}.${how[0]}.port`, 'Required value');
        ['initialDelaySeconds', 'periodSeconds', 'timeoutSeconds', 'successThreshold', 'failureThreshold'].forEach((n) => { if (p[n] !== undefined && !(Number.isInteger(p[n]) && p[n] >= 0)) inv(`${p1}.${n}`, 'must be greater than or equal to 0'); });
        if (k !== 'readinessProbe' && (p.successThreshold ?? 1) !== 1) inv(`${p1}.successThreshold`, 'must be 1');
      });
    }));
    (spec.volumes || []).forEach((v, i) => {
      strict(v?.secret, ['secretName', 'items', 'defaultMode', 'optional'], `${path}.volumes[${i}].secret`);
      strict(v?.configMap, ['name', 'items', 'defaultMode', 'optional'], `${path}.volumes[${i}].configMap`);
    });
  }
  VALIDATE.Pod = (o, tools) => podSpec(o.spec, 'spec', tools);
  VALIDATE.Deployment = (o, tools) => podSpec(o.spec.template.spec, 'spec.template.spec', tools);

  window.KubeSim.decode64 = decode;
})();
