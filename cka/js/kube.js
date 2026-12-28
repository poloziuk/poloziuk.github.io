/* Симулятор: «кластер» це об’єкти в пам’яті вкладки. Жодних мережевих запитів і жодного справжнього Kubernetes.
 *
 * world = { ctx: хост із kubectl, objs: {ключ: об’єкт}, created, revs, hosts: {ім’я: {files, services}}, badImages }
 * Shell розбирає рядок, kubectl змінює world.objs, а поди Deployment-ів обчислюються з їхнього опису. */
(function () {
  const { parseAll, dump } = window.MiniYaml;
  const clone = (o) => JSON.parse(JSON.stringify(o));
  class CmdError extends Error {}
  const die = (m) => { throw new CmdError(m); };

  const KINDS = {
    Pod: ['pods', ['po'], true, 'v1'],
    Service: ['services', ['svc'], true, 'v1'],
    ServiceAccount: ['serviceaccounts', ['sa'], true, 'v1'],
    ConfigMap: ['configmaps', ['cm'], true, 'v1'],
    Secret: ['secrets', [], true, 'v1'],
    PersistentVolumeClaim: ['persistentvolumeclaims', ['pvc'], true, 'v1'],
    Namespace: ['namespaces', ['ns'], false, 'v1'],
    Node: ['nodes', ['no'], false, 'v1'],
    PersistentVolume: ['persistentvolumes', ['pv'], false, 'v1'],
    StorageClass: ['storageclasses', ['sc'], false, 'storage.k8s.io/v1'],
    Deployment: ['deployments', ['deploy'], true, 'apps/v1'],
    ReplicaSet: ['replicasets', ['rs'], true, 'apps/v1'],
    NetworkPolicy: ['networkpolicies', ['netpol'], true, 'networking.k8s.io/v1'],
    Role: ['roles', [], true, 'rbac.authorization.k8s.io/v1'],
    RoleBinding: ['rolebindings', [], true, 'rbac.authorization.k8s.io/v1'],
    ClusterRole: ['clusterroles', [], false, 'rbac.authorization.k8s.io/v1'],
    ClusterRoleBinding: ['clusterrolebindings', [], false, 'rbac.authorization.k8s.io/v1'],
    EndpointSlice: ['endpointslices', ['endpoints', 'ep'], true, 'discovery.k8s.io/v1'],
    GatewayClass: ['gatewayclasses', ['gc'], false, 'gateway.networking.k8s.io/v1'],
    Gateway: ['gateways', ['gtw'], true, 'gateway.networking.k8s.io/v1'],
    HTTPRoute: ['httproutes', [], true, 'gateway.networking.k8s.io/v1'],
    HorizontalPodAutoscaler: ['horizontalpodautoscalers', ['hpa'], true, 'autoscaling/v2'],
    PodDisruptionBudget: ['poddisruptionbudgets', ['pdb'], true, 'policy/v1'],
    PriorityClass: ['priorityclasses', ['pc'], false, 'scheduling.k8s.io/v1'],
    CustomResourceDefinition: ['customresourcedefinitions', ['crd', 'crds'], false, 'apiextensions.k8s.io/v1'],
    Backup: ['backups', [], true, 'ops.lab.example/v1', 'backups.ops.lab.example'], // останнє поле: CRD, без якого цього типу немає
  };
  /* Сюди addons.js дописує команди термінала, дії kubectl, перевірки маніфестів і деталі для describe. */
  const COMMANDS = {}, VERBS = {}, VALIDATE = {}, DESCRIBE = {}, CREATE = {}, EXEC = {};
  const plural = (k) => KINDS[k][0];
  const namespaced = (k) => KINDS[k][2];
  const group = (k) => (KINDS[k][3].includes('/') ? KINDS[k][3].split('/')[0] : '');
  const full = (k) => k.toLowerCase() + (group(k) ? '.' + group(k) : '');

  function kindName(s) {
    const w = String(s).toLowerCase().split('.')[0];
    const k = Object.keys(KINDS).find((x) => x.toLowerCase() === w || KINDS[x][0] === w || KINDS[x][1].includes(w));
    return k || die(`error: the server doesn't have a resource type "${s}"`);
  }

  const table = (rows) => {
    const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
    return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? String(c) : String(c).padEnd(w[i] + 3))).join('')).join('\n');
  };
  const hash = (s) => {
    let h = 2166136261;
    for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    const abc = 'bcdfghjklmnpqrstvwxz2456789';
    let out = '';
    for (let i = 0; i < 10; i++) { out += abc[h % 27]; h = Math.imul(h ^ (i + 7), 16777619) >>> 0; }
    return out;
  };
  const labelStr = (l) => Object.entries(l || {}).map(([k, v]) => `${k}=${v}`).join(',') || '<none>';

  function matches(sel, labels = {}) {
    if (!sel) return true;
    return Object.entries(sel.matchLabels || {}).every(([k, v]) => String(labels[k]) === String(v)) &&
      (sel.matchExpressions || []).every((e) => {
        const has = labels[e.key] !== undefined;
        const inn = has && (e.values || []).map(String).includes(String(labels[e.key]));
        return { In: inn, NotIn: !inn, Exists: has, DoesNotExist: !has }[e.operator];
      });
  }

  class Cluster {
    constructor(world) { this.w = world; world.created = {}; world.born = {}; world.revs = {}; Object.entries(world.objs).forEach(([k, o]) => { if (o.kind === 'Deployment') world.revs[k] = world.history?.[k] || [clone(o.spec.template)]; }); }
    key(kind, ns, name) { return `${kind}/${namespaced(kind) ? ns : ''}/${name}`; }
    find(kind, ns, name) {
      if (kind === 'Pod') return this.pods(ns).find((p) => p.metadata.name === name);
      if (kind === 'PersistentVolume' || kind === 'EndpointSlice') return this.list(kind, ns).find((p) => p.metadata.name === name || p.metadata.labels?.['kubernetes.io/service-name'] === name);
      return this.w.objs[this.key(kind, ns, name)];
    }
    age(key) { return this.since(this.w.created[key]); }
    since(t) {
      if (!t) return '14d';
      const s = Math.max(1, Math.floor((Date.now() - t) / 1000));
      return s < 120 ? `${s}s` : `${Math.floor(s / 60)}m`;
    }

    // ----- обчислюваний стан -----
    raw(kind, ns) { return Object.values(this.w.objs).filter((o) => o.kind === kind && (!namespaced(kind) || !ns || o.metadata.namespace === ns)); }
    list(kind, ns) {
      if (kind === 'Pod') return this.pods(ns);
      if (kind === 'PersistentVolume') {
        return this.raw('PersistentVolumeClaim').filter((c) => this.pvcBound(c)).map((c) => ({
          apiVersion: 'v1', kind, metadata: { name: `pvc-${hash(c.metadata.namespace + c.metadata.name)}` },
          spec: { capacity: { storage: c.spec.resources.requests.storage }, accessModes: c.spec.accessModes, persistentVolumeReclaimPolicy: 'Delete', storageClassName: this.scOf(c), claimRef: { namespace: c.metadata.namespace, name: c.metadata.name } },
        }));
      }
      if (kind === 'ReplicaSet') return [];
      if (kind === 'EndpointSlice') return this.raw('Service', ns).map((s) => ({ apiVersion: 'discovery.k8s.io/v1', kind, metadata: { name: `${s.metadata.name}-${hash(s.metadata.name).slice(0, 5)}`, namespace: s.metadata.namespace, labels: { 'kubernetes.io/service-name': s.metadata.name } }, addressType: 'IPv4', ports: s.spec.ports.map((p) => ({ port: this.targetPort(p, this.endpoints(s)[0]) ?? p.targetPort, protocol: p.protocol || 'TCP' })), endpoints: this.endpoints(s).map((p) => ({ addresses: [ipOf(p)], conditions: { ready: true }, targetRef: { kind: 'Pod', name: p.metadata.name } })) }));
      return this.raw(kind, ns);
    }
    scOf(pvc) {
      if (pvc.spec.storageClassName !== undefined && pvc.spec.storageClassName !== null) return pvc.spec.storageClassName;
      return this.raw('StorageClass').filter((s) => s.metadata.annotations?.['storageclass.kubernetes.io/is-default-class'] === 'true').pop()?.metadata.name; // з кількох типових береться найновіший
    }
    pvcBound(pvc) {
      const sc = this.w.objs[`StorageClass//${this.scOf(pvc)}`];
      if (!sc) return false;
      if (sc.volumeBindingMode !== 'WaitForFirstConsumer') return true;
      return this.pods(pvc.metadata.namespace).some((p) => (p.spec.volumes || []).some((v) => v.persistentVolumeClaim?.claimName === pvc.metadata.name));
    }
    endpoints(svc) {
      if (!svc.spec.selector) return [];
      return this.pods(svc.metadata.namespace).filter((p) => matches({ matchLabels: svc.spec.selector }, p.metadata.labels) && this.ready(p));
    }
    /* Порт пода, на який веде порт сервісу. Ім’я порту шукаємо в контейнерах; undefined, якщо такого немає. */
    targetPort(sp, p) {
      const t = sp.targetPort || sp.port;
      return typeof t === 'number' ? t : (p?.spec.containers || []).flatMap((c) => c.ports || []).find((x) => x.name === t)?.containerPort;
    }
    /* world.apps каже, який порт насправді слухає образ. Для решти образів віримо маніфесту. */
    listens(p, port) { const app = this.w.apps?.[p.spec.containers[0].image]; return port !== undefined && (!app || app.port === port); }
    /* Чи під’єднається под до host:port. Повертає null або текст помилки. */
    connect(from, host, port) {
      const ns = from.metadata.namespace, ip = /^\d+(\.\d+){3}$/.test(host);
      const [name, svcNs = ns] = host.split('.');
      const s = ip ? this.raw('Service').find((x) => this.svcIP(x) === host) : this.w.objs[`Service/${svcNs}/${name}`];
      const late = `nc: ${host} (${port}): Connection timed out`, refused = `nc: ${host} (${port}): Connection refused`;
      if (!ip && (!s || this.lookup(host, ns).err)) return `nc: bad address '${host}'`;
      let to, at = port;
      if (s) {
        const sp = s.spec.ports.find((x) => x.port === port), direct = s.spec.clusterIP === 'None';
        if (!sp && !direct) return late;
        to = this.endpoints(s)[0];
        if (!to) return refused;
        if (!direct) at = this.targetPort(sp, to);
        if (at === undefined) return refused;
      } else to = this.pods().find((x) => ipOf(x) === host);
      if (!to || this.apart?.(from, to) || !this.allowed({ ns, labels: from.metadata.labels }, { ns: to.metadata.namespace, labels: to.metadata.labels }, at)) return late;
      return this.listens(to, at) ? null : refused;
    }
    svcIP(s) { return s.spec.clusterIP || `10.96.14.${parseInt([...hash(s.metadata.namespace + '/' + s.metadata.name)].map((c) => c.charCodeAt(0)).join(''), 10) % 250 + 2}`; }
    badImage(spec) { return (spec.containers || []).find((c) => (this.w.badImages || []).includes(c.image)); }
    running(d) { return this.pods(d.metadata.namespace).filter((p) => matches(d.spec.selector, p.metadata.labels) && this.ready(p)).length; }
    pods(ns) {
      const out = this.raw('Pod', ns).map((p) => ({ ...p, _age: this.age(this.key('Pod', p.metadata.namespace, p.metadata.name)) }));
      for (const d of this.raw('Deployment', ns)) {
        const k = this.key('Deployment', d.metadata.namespace, d.metadata.name);
        const make = (tpl, n, age) => Array.from({ length: n }, (_, i) => {
          const h = hash(JSON.stringify(tpl)), base = `${d.metadata.name}-${h.slice(0, 9)}-`;
          let end = hash(h + i).slice(0, 5), t; // виселений под отримує наступника з новим ім’ям
          for (let g; (g = this.w.gone?.[`${d.metadata.namespace}/${base}${end}`]); end = hash(end + i).slice(0, 5)) t = g;
          return { apiVersion: 'v1', kind: 'Pod', metadata: { name: base + end, namespace: d.metadata.namespace, labels: { ...tpl.metadata.labels, 'pod-template-hash': h.slice(0, 9) } }, spec: tpl.spec, _age: t ? this.since(t) : age, _owned: true };
        });
        const cur = d.spec.template;
        const n = d.spec.replicas ?? 1;
        if (this.badImage(cur.spec)) {
          const good = [...this.w.revs[k]].reverse().find((t) => !this.badImage(t.spec));
          if (good) out.push(...make(good, n, '14d'));
          out.push(...make(cur, good ? Math.min(1, n) : n, '23m'));
        } else out.push(...make(cur, n, this.age(k)));
      }
      return out;
    }
    ready(p) { return this.podStatus(p)[0] === 'Running'; }
    /* [тип, причина, повідомлення] */
    podEvents(p) {
      const [s, msg, more = []] = this.podStatus(p);
      const out = more.map(([reason, m]) => [reason === 'Killing' ? 'Normal' : 'Warning', reason, m]);
      if (msg) out.push(['Warning', { Pending: 'FailedScheduling', CrashLoopBackOff: 'BackOff', ContainerCreating: /sandbox/.test(msg) ? 'FailedCreatePodSandBox' : 'FailedMount' }[s] || 'Failed', s === 'CrashLoopBackOff' ? 'Back-off restarting failed container' : msg]);
      return out;
    }
    podStatus(p) {
      const ns = p.metadata.namespace;
      for (const v of p.spec.volumes || []) {
        const c = v.persistentVolumeClaim?.claimName;
        if (!c) continue;
        const pvc = this.w.objs[`PersistentVolumeClaim/${ns}/${c}`];
        if (!pvc) return ['Pending', `persistentvolumeclaim "${c}" not found`];
        if (!this.pvcBound(pvc)) return ['Pending', 'pod has unbound immediate PersistentVolumeClaims'];
      }
      const bad = this.badImage(p.spec);
      if (bad) return ['ImagePullBackOff', `Failed to pull image "${bad.image}": manifest unknown`];
      const crash = this.w.crash?.(this, p);
      if (crash) return ['CrashLoopBackOff', crash];
      if (this.w.sched) { const place = this.placement().get(`${ns}/${p.metadata.name}`); if (place && !place.node) return ['Pending', place.why]; }
      return ['Running', ''];
    }
    nodeReady(name) { return this.w.hosts[name]?.services?.kubelet?.active !== false; }

    // ----- RBAC -----
    can(user, verb, res, ns) {
      const hits = (role) => (role?.rules || []).some((r) => {
        const any = (list, x) => (list || []).includes('*') || (list || []).includes(x);
        const kind = Object.keys(KINDS).find((k) => plural(k) === res);
        return any(r.verbs, verb) && any(r.resources, res) && any(r.apiGroups, kind ? group(kind) : '') && !(r.resourceNames || []).length;
      });
      const isSubject = (b) => (b.subjects || []).some((s) => (s.kind === 'ServiceAccount' ? `system:serviceaccount:${s.namespace || b.metadata.namespace}:${s.name}` : s.name) === user);
      const role = (b) => this.w.objs[b.roleRef.kind === 'Role' ? `Role/${b.metadata.namespace}/${b.roleRef.name}` : `ClusterRole//${b.roleRef.name}`];
      return this.raw('RoleBinding', ns).some((b) => isSubject(b) && hits(role(b))) || this.raw('ClusterRoleBinding').some((b) => isSubject(b) && hits(role(b)));
    }

    // ----- NetworkPolicy (вхідний трафік) -----
    allowed(from, to, port, proto = 'TCP') {
      const types = (np) => np.spec.policyTypes || ['Ingress'];
      const pols = this.raw('NetworkPolicy', to.ns).filter((np) => types(np).includes('Ingress') && matches(np.spec.podSelector, to.labels));
      if (!pols.length) return true;
      const nsLabels = this.w.objs[`Namespace//${from.ns}`]?.metadata.labels || {};
      return pols.some((np) => (np.spec.ingress || []).some((rule) => {
        const okPort = !rule?.ports?.length || rule.ports.some((p) => (p.protocol || 'TCP') === proto && (p.port === undefined || p.port === null || (p.endPort ? port >= p.port && port <= p.endPort : Number(p.port) === port)));
        const okFrom = !rule?.from?.length || rule.from.some((f) => {
          if (f.ipBlock) return f.ipBlock.cidr === '0.0.0.0/0';
          const nsOk = f.namespaceSelector !== undefined ? matches(f.namespaceSelector, nsLabels) : from.ns === to.ns;
          return nsOk && matches(f.podSelector, from.labels);
        });
        return okPort && okFrom;
      }));
    }

    // ----- запис -----
    validate(o) {
      if (!o || typeof o !== 'object' || Array.isArray(o)) die('error: маніфест має бути об’єктом з apiVersion, kind і metadata');
      if (!o.kind) die('error: error validating data: kind not set');
      if (!o.apiVersion) die('error: error validating data: apiVersion not set');
      if (!KINDS[o.kind]) die(`error: no matches for kind "${o.kind}" in version "${o.apiVersion}" (або симулятор його не підтримує)`);
      if (KINDS[o.kind][4] && !this.w.objs[`CustomResourceDefinition//${KINDS[o.kind][4]}`]) die(`error: resource mapping not found for name: "${o.metadata?.name}": no matches for kind "${o.kind}" in version "${o.apiVersion}"\nensure CRDs are installed first`);
      if (KINDS[o.kind][3] !== o.apiVersion) die(`error: no matches for kind "${o.kind}" in version "${o.apiVersion}"`);
      const name = o.metadata?.name;
      const inv = (path, msg) => die(`The ${o.kind} "${name}" is invalid: ${path}: ${msg}`);
      if (!name) die('error: resource name may not be empty');
      if (!/^[a-z0-9]([-a-z0-9.:]*[a-z0-9])?$/.test(name)) inv('metadata.name', 'має складатися з малих латинських літер, цифр і дефісів');
      Object.entries(o.metadata.annotations || {}).forEach(([k, v]) => { if (typeof v !== 'string') die(`Error from server (BadRequest): ${o.kind} cannot be handled: json: cannot unmarshal ${typeof v} into Go struct field ObjectMeta.metadata.annotations of type string (візьми значення ${k} в лапки)`); });
      const strict = (obj, allowed, path) => Object.keys(obj || {}).forEach((k) => { if (!allowed.includes(k)) die(`Error from server (BadRequest): ${o.kind} in version "${o.apiVersion.split('/').pop()}" cannot be handled: strict decoding error: unknown field "${path ? path + '.' : ''}${k}"`); });
      const arr = (v, path) => { if (v !== undefined && v !== null && !Array.isArray(v)) inv(path, 'має бути списком (елементи з дефіса «-»)'); };
      const checkPod = (spec, path) => {
        arr(spec?.containers, `${path}.containers`); arr(spec?.volumes, `${path}.volumes`);
        if (!spec?.containers?.length) inv(`${path}.containers`, 'Required value');
        const vols = (spec.volumes || []).map((v) => v?.name);
        arr(spec.initContainers, `${path}.initContainers`);
        const names = [];
        ['containers', 'initContainers'].forEach((list) => (spec[list] || []).forEach((c, i) => {
          const at = `${path}.${list}[${i}]`;
          if (!c?.name) inv(`${at}.name`, 'Required value');
          if (names.includes(c.name)) inv(`${at}.name`, `Duplicate value: "${c.name}"`);
          names.push(c.name);
          if (!c.image) inv(`${at}.image`, 'Required value');
          arr(c.volumeMounts, `${at}.volumeMounts`); arr(c.command, `${at}.command`); arr(c.args, `${at}.args`);
          (c.volumeMounts || []).forEach((m, j) => {
            if (!vols.includes(m?.name)) inv(`${at}.volumeMounts[${j}].name`, `Not found: "${m?.name}"`);
            if (!m.mountPath) inv(`${at}.volumeMounts[${j}].mountPath`, 'Required value');
          });
        }));
      };
      if (o.kind === 'Pod') checkPod(o.spec, 'spec');
      if (o.kind === 'Deployment' || o.kind === 'DaemonSet') {
        if (!o.spec?.selector) inv('spec.selector', 'Required value');
        if (!o.spec.template?.metadata?.labels || !matches(o.spec.selector, o.spec.template.metadata.labels)) inv('spec.template.metadata.labels', '`selector` does not match template `labels`');
        if (o.spec.replicas !== undefined && (!Number.isInteger(o.spec.replicas) || o.spec.replicas < 0)) inv('spec.replicas', 'має бути невід’ємним цілим числом');
        checkPod(o.spec.template.spec, 'spec.template.spec');
      }
      if (o.kind === 'NetworkPolicy') {
        o.spec = o.spec || {};
        strict(o.spec, ['podSelector', 'policyTypes', 'ingress', 'egress'], 'spec');
        o.spec.podSelector = o.spec.podSelector || {};
        strict(o.spec.podSelector, ['matchLabels', 'matchExpressions'], 'spec.podSelector');
        arr(o.spec.policyTypes, 'spec.policyTypes'); arr(o.spec.ingress, 'spec.ingress');
        (o.spec.ingress || []).forEach((r, i) => {
          strict(r, ['from', 'ports'], `spec.ingress[${i}]`);
          arr(r?.from, `spec.ingress[${i}].from`); arr(r?.ports, `spec.ingress[${i}].ports`);
          (r?.from || []).forEach((f, j) => {
            strict(f, ['podSelector', 'namespaceSelector', 'ipBlock'], `spec.ingress[${i}].from[${j}]`);
            ['podSelector', 'namespaceSelector'].forEach((s) => { if (f && s in f) { f[s] = f[s] || {}; strict(f[s], ['matchLabels', 'matchExpressions'], `spec.ingress[${i}].from[${j}].${s}`); } });
          });
          (r?.ports || []).forEach((p, j) => strict(p, ['port', 'protocol', 'endPort'], `spec.ingress[${i}].ports[${j}]`));
        });
      }
      if (o.kind === 'PersistentVolumeClaim') {
        arr(o.spec?.accessModes, 'spec.accessModes');
        if (!o.spec?.accessModes?.length) inv('spec.accessModes', 'Required value: at least 1 access mode is required');
        const bad = o.spec.accessModes.find((m) => !['ReadWriteOnce', 'ReadOnlyMany', 'ReadWriteMany', 'ReadWriteOncePod'].includes(m));
        if (bad) inv('spec.accessModes', `Unsupported value: "${bad}"`);
        if (!o.spec.resources?.requests?.storage) inv('spec.resources[storage]', 'Required value');
      }
      VALIDATE[o.kind]?.(o, { inv, strict, arr }, this);
      if (/Role$/.test(o.kind)) { arr(o.rules, 'rules'); (o.rules || []).forEach((r, i) => ['verbs', 'resources', 'apiGroups'].forEach((f) => arr(r?.[f], `rules[${i}].${f}`))); }
      if (/RoleBinding$/.test(o.kind)) { arr(o.subjects, 'subjects'); if (!o.roleRef?.kind || !o.roleRef?.name) inv('roleRef', 'Required value'); }
    }

    put(input, mode, nsFlag) {
      const o = clone(input);
      this.validate(o);
      if (namespaced(o.kind)) {
        if (nsFlag && o.metadata.namespace && nsFlag !== o.metadata.namespace) die(`error: the namespace from the provided object "${o.metadata.namespace}" does not match the namespace "${nsFlag}". You must pass '--namespace=${o.metadata.namespace}' to perform this operation.`);
        o.metadata.namespace = o.metadata.namespace || nsFlag || 'default';
        if (!this.w.objs[`Namespace//${o.metadata.namespace}`]) die(`Error from server (NotFound): namespaces "${o.metadata.namespace}" not found`);
      } else delete o.metadata.namespace;
      const k = this.key(o.kind, o.metadata.namespace, o.metadata.name);
      const old = this.w.objs[k];
      const label = `${full(o.kind)}/${o.metadata.name}`;
      if (old && mode === 'create') die(`Error from server (AlreadyExists): ${plural(o.kind)}${group(o.kind) ? '.' + group(o.kind) : ''} "${o.metadata.name}" already exists`);
      if (o.kind === 'PersistentVolumeClaim' && (o.spec.storageClassName ?? null) === null) { // клас вибирається один раз, під час створення
        const sc = old ? old.spec.storageClassName : this.scOf(o);
        if (sc !== undefined) o.spec.storageClassName = sc;
      }
      if (old && JSON.stringify(old) === JSON.stringify(o)) return `${label} unchanged`;
      if (old && ['Pod', 'PersistentVolumeClaim'].includes(o.kind) && JSON.stringify(old.spec) !== JSON.stringify(o.spec) && !(o.kind === 'PersistentVolumeClaim' && this.canResize(old, o))) die(`The ${o.kind} "${o.metadata.name}" is invalid: spec: Forbidden: ${o.kind === 'Pod' ? 'pod updates may not change these fields' : 'spec is immutable after creation'}. Видали об’єкт і створи заново.`);
      if (old && /RoleBinding$/.test(o.kind) && JSON.stringify(old.roleRef) !== JSON.stringify(o.roleRef)) die(`The ${o.kind} "${o.metadata.name}" is invalid: roleRef: Invalid value: cannot change roleRef`);
      if (o.kind === 'Service' && old?.spec.clusterIP) {
        if (o.spec.clusterIP && o.spec.clusterIP !== old.spec.clusterIP) die(`The Service "${o.metadata.name}" is invalid: spec.clusterIPs[0]: Invalid value: "${o.spec.clusterIP}": may not change once set`);
        o.spec.clusterIP = old.spec.clusterIP;
      }
      this.w.objs[k] = o;
      if (!old) this.w.created[k] = this.w.born[k] = Date.now();
      if (o.kind === 'Deployment') {
        const revs = (this.w.revs[k] = this.w.revs[k] || []);
        const t = JSON.stringify(o.spec.template);
        if (!revs.length || JSON.stringify(revs[revs.length - 1]) !== t) { revs.push(clone(o.spec.template)); this.w.created[k] = Date.now(); }
      }
      this.reconcile?.();
      return `${label} ${old ? 'configured' : 'created'}`;
    }
  }

  // ---------- kubectl ----------

  const BOOL = new Set(['A', 'all-namespaces', 'w', 'watch', 'show-labels', 'force', 'it', 'i', 't', 'ti', 'h', 'help', 'no-headers', 'list', 'previous', 'p', 'now', 'ignore-daemonsets', 'default',
    'delete-emptydir-data', 'disable-eviction', 'client', 'y', 'yes', 'create-namespace', 'install', 'versions', 'wait', 'atomic', 'reuse-values', 'reset-values', 'a', 'all', 'force-update', 'allow-downgrades', 'allow-change-held-packages', 'global-default', 'recursive', 'overwrite', 'server-side']);
  const LONG = { n: 'namespace', o: 'output', f: 'filename', l: 'selector', A: 'all-namespaces', k: 'kustomize' };

  function parseArgs(tokens) {
    const pos = [], flags = {};
    let rest = null;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[0] === 'patch' && tokens[i] === '-p' ? '--patch' : tokens[i];
      if (tokens[0] === 'logs' && t === '-f') continue; // тут це --follow, а не файл
      if (t === '--') { rest = tokens.slice(i + 1); break; }
      if (/^-[nofl]\S/.test(t) && !t.startsWith('--')) { flags[LONG[t[1]]] = [t.slice(2).replace(/^=/, '')]; continue; }
      const m = t.match(/^--?([A-Za-z][\w-]*)(?:=([\s\S]*))?$/);
      if (!m) { pos.push(t); continue; }
      const name = LONG[m[1]] || m[1];
      let v = m[2];
      if (v === undefined) v = BOOL.has(m[1]) || (m[1] === 'dry-run') ? 'true' : tokens[++i];
      if (v === undefined) die(`error: flag needs an argument: ${t}`);
      (flags[name] = flags[name] || []).push(v);
    }
    return { pos, flags, rest };
  }

  /* Проста частина jsonpath: шляхи з [n], [*] і екранованими крапками, без range і фільтрів. */
  function jsonpath(out, root) {
    const show = (v) => (typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v));
    return out.replace(/^jsonpath=?/, '').replace(/\{([^}]*)\}/g, (_, e) => {
      const x = e.trim();
      if (/^".*"$/.test(x)) return x.slice(1, -1).replace(/\\n/g, '\n').replace(/\\t/g, '\t');
      if (!/^[.$@]/.test(x) || /\?\(|\.\./.test(x)) die('error: у симуляторі jsonpath вміє лише прості шляхи, наприклад {.data.password}');
      const steps = [...x.replace(/^[$@]/, '').matchAll(/\[['"]?([^\]'"]+)['"]?\]|\.((?:\\.|[^.[\\])+)/g)].map((m) => m[1] ?? m[2].replace(/\\(.)/g, '$1'));
      return steps.reduce((at, k) => at.flatMap((v) => (k === '*' ? Object.values(v ?? {}) : v?.[k] === undefined ? [] : [v[k]])), [root]).map(show).join(' ');
    });
  }

  const sidecars = (p) => (p.spec.initContainers || []).filter((c) => c.restartPolicy === 'Always');

  function kubectl(cl, tokens, sh) {
    cl.observe?.();
    const { pos, flags, rest } = parseArgs(tokens);
    const f = (n) => flags[n]?.[flags[n].length - 1];
    const all = !!f('all-namespaces');
    const nsFlag = f('namespace');
    const ns = nsFlag || 'default';
    const verb = pos[0];
    const out = f('output');
    const kindOf = (s) => {
      const k = kindName(s), crd = KINDS[k][4];
      return crd && !cl.w.objs[`CustomResourceDefinition//${crd}`] ? die(`error: the server doesn't have a resource type "${s}"`) : k;
    };

    const targets = (args) => {
      if (!args.length) die('error: You must specify the type of resource, e.g. pods');
      if (args[0].includes('/')) return args.map((a) => { const [k, n] = a.split('/'); return [kindOf(k), n]; });
      const kind = kindOf(args[0]);
      return args.length > 1 ? args.slice(1).map((n) => [kind, n]) : [[kind, null]];
    };
    const must = (kind, name) => cl.find(kind, ns, name) || die(`Error from server (NotFound): ${plural(kind)}${group(kind) ? '.' + group(kind) : ''} "${name}" not found`);
    const selector = () => {
      const s = f('selector');
      if (!s) return () => true;
      const want = s.split(',').map((x) => x.split(/==?/));
      return (o) => want.every(([k, v]) => (v === undefined ? o.metadata.labels?.[k] !== undefined : String(o.metadata.labels?.[k]) === v));
    };
    const manifests = () => (f('kustomize') ? window.KubeSim.kustomize(sh.shell, f('kustomize')) : sh.shell.dirs().has(sh.shell.path(f('filename'))) && f('filename') !== '-'
      ? Object.keys(sh.shell.files).filter((p) => p.replace(/\/[^/]*$/, '') === sh.shell.path(f('filename')) && /\.(ya?ml|json)$/.test(p)).sort().flatMap((p) => parseAll(sh.read(p))) : parseAll(sh.read(f('filename'))));
    const visible = (o) => { const c = clone(o); delete c._age; delete c._owned; return c; };
    const emit = (o) => {
      if (f('dry-run') !== undefined) {
        cl.validate(clone(o));
        if (nsFlag && namespaced(o.kind)) o.metadata = { ...o.metadata, namespace: nsFlag };
        return out === 'yaml' ? dump(o) : `${full(o.kind)}/${o.metadata.name} created (dry run)`;
      }
      const r = cl.put(o, 'create', nsFlag);
      return out === 'yaml' ? dump(o) : r;
    };
    const api = (kind, name, extra) => ({ apiVersion: KINDS[kind][3], kind, metadata: { name }, ...extra });
    const need = (n, what) => pos[n] || die(`error: потрібно вказати ${what}`);
    const deployOf = (arg, name) => {
      const [k, n] = arg?.includes('/') ? arg.split('/') : [arg, name];
      if (!k || kindOf(k) !== 'Deployment') die('error: у симуляторі ця команда працює лише з deployment');
      return must('Deployment', n || die('error: resource name may not be empty'));
    };

    switch (verb) {
      case undefined: case 'help': return HELP;
      case 'version': return 'Client Version: v1.37.0 (симулятор)\nServer Version: ' + (cl.w.serverVersion || 'v1.37.0') + ' (симулятор)';
      case 'config': return pos[1] === 'set-context' ? die('error: у симуляторі контекст не змінюється, додавай -n <namespace>') : 'CURRENT   NAME   CLUSTER   NAMESPACE\n*         lab    lab       default';
      case 'cluster-info': return 'Kubernetes control plane is running at https://127.0.0.1:6443 (симулятор)';

      case 'get': {
        if (pos[1] === 'events' || pos[1] === 'ev') {
          const rows = cl.pods(all ? null : ns).flatMap((p) => cl.podEvents(p).map(([type, reason, m]) => [type, reason, `pod/${p.metadata.name}`, m]));
          return rows.length ? table([['TYPE', 'REASON', 'OBJECT', 'MESSAGE'], ...rows]) : `No resources found in ${ns} namespace.`;
        }
        const kinds = pos[1] === 'all' ? ['Pod', 'Service', 'DaemonSet', 'Deployment'] : (pos[1] || die('error: You must specify the type of resource to get')).includes(',') ? pos[1].split(',').map(kindOf) : null;
        const jobs = kinds ? kinds.map((k) => [k, null]) : targets(pos.slice(1));
        const parts = [];
        const groups = {};
        jobs.forEach(([k, n]) => { groups[k] = groups[k] || []; if (n) groups[k].push(must(k, n)); else groups[k].push(...cl.list(k, all ? null : ns).filter(selector())); });
        for (const [kind, list] of Object.entries(groups)) {
          if (out === 'yaml') { parts.push(list.length === 1 && jobs[0][1] ? dump(visible(list[0])) : list.map((x) => dump(visible(x))).join('\n---\n')); continue; }
          if (out?.startsWith('jsonpath')) { const live = (o) => {
              const v = visible(o);
              if (kind !== 'Pod') return v;
              const [state] = cl.podStatus(o), at = cl.nodeFor(o), up = state !== 'Pending' && state !== 'ContainerCreating';
              return { ...v, spec: { ...v.spec, ...(state === 'Pending' ? {} : { nodeName: at }) }, status: { phase: up ? 'Running' : 'Pending', ...(up ? { podIP: ipOf(o) } : {}), ...(state === 'Pending' ? {} : { hostIP: nodeIP(at) }) } };
            };
            parts.push(jsonpath(out, jobs[0][1] && list.length === 1 ? live(list[0]) : { items: list.map(live) })); continue; }
          if (out === 'name') { parts.push(list.map((x) => `${full(kind)}/${x.metadata.name}`).join('\n')); continue; }
          if (out && out !== 'wide') die(`error: формат "${out}" симулятор не підтримує, є wide, yaml, name, jsonpath`);
          if (!list.length) { if (!kinds) parts.push(namespaced(kind) && !all ? `No resources found in ${ns} namespace.` : 'No resources found'); continue; }
          let rows = [COLS[kind]?.head || ['NAME', 'AGE'], ...list.map((o) => (COLS[kind]?.row || ((c, x) => [x.metadata.name, c.age(c.key(kind, x.metadata.namespace, x.metadata.name))]))(cl, o))];
          if (kind === 'Pod' && out === 'wide') rows = rows.map((r, i) => [...r, i ? (['Pending', 'ContainerCreating'].includes(cl.podStatus(list[i - 1])[0]) ? '<none>' : ipOf(list[i - 1])) : 'IP', i ? (cl.podStatus(list[i - 1])[0] === 'Pending' ? '<none>' : cl.nodeFor(list[i - 1])) : 'NODE']);
          if (kind === 'Node' && out === 'wide') rows = rows.map((r, i) => [...r, ...(i ? [nodeIP(r[0]), 'containerd://2.1.4'] : ['INTERNAL-IP', 'CONTAINER-RUNTIME'])]);
          if (all && namespaced(kind)) rows = rows.map((r, i) => [i ? list[i - 1].metadata.namespace : 'NAMESPACE', ...r]);
          if (f('show-labels')) rows = rows.map((r, i) => [...r, i ? labelStr(list[i - 1].metadata.labels) : 'LABELS']);
          if (f('no-headers')) rows.shift();
          parts.push(table(rows));
        }
        return parts.join('\n\n') || `No resources found in ${ns} namespace.`;
      }

      case 'describe':
        return targets(pos.slice(1)).flatMap(([k, n]) => (n ? [must(k, n)] : cl.list(k, ns).filter(selector()))).map((o) => describe(cl, visible(o))).join('\n\n\n') || `No resources found in ${ns} namespace.`;

      case 'apply': case 'create': case 'replace': {
        if (f('filename') || f('kustomize')) {
          const docs = manifests();
          if (!docs.length) die('error: no objects passed to ' + verb);
          return docs.map((d) => {
            if (f('dry-run') !== undefined) { cl.validate(clone(d)); return `${full(d.kind)}/${d.metadata.name} ${verb === 'create' ? 'created' : 'configured'} (dry run)`; }
            if (f('force') && d.kind && KINDS[d.kind]) delete cl.w.objs[cl.key(d.kind, d.metadata?.namespace || ns, d.metadata?.name)];
            return cl.put(d, verb === 'create' ? 'create' : 'apply', nsFlag);
          }).join('\n');
        }
        if (verb !== 'create') die(`error: must specify -f: kubectl ${verb} -f <файл>`);
        const what = need(1, 'що створювати, наприклад role або deployment').toLowerCase();
        const kind = kindOf(what);
        const name = need(2, 'ім’я');
        const csv = (n) => (flags[n] || []).flatMap((x) => x.split(',')).filter(Boolean);
        if (kind === 'Namespace') return emit(api(kind, name, {}));
        if (kind === 'ServiceAccount') return emit(api(kind, name, {}));
        if (kind === 'PriorityClass') return emit(api(kind, name, { value: Number(f('value') ?? die('error: required flag(s) "value" not set')), globalDefault: f('global-default') === 'true', ...(f('description') ? { description: f('description') } : {}), preemptionPolicy: f('preemption-policy') || 'PreemptLowerPriority' }));
        if (kind === 'Role' || kind === 'ClusterRole') {
          const verbs = csv('verb'), res = csv('resource');
          if (!verbs.length) die('error: at least one verb must be specified');
          if (!res.length) die('error: at least one resource must be specified');
          const by = {};
          res.forEach((r) => { const k = kindOf(r.split('/')[0]); (by[group(k)] = by[group(k)] || []).push(plural(k) + (r.includes('/') ? '/' + r.split('/')[1] : '')); });
          return emit(api(kind, name, { rules: Object.entries(by).map(([g, r]) => ({ apiGroups: [g], resources: r, verbs })) }));
        }
        if (kind === 'RoleBinding' || kind === 'ClusterRoleBinding') {
          if (!f('role') && !f('clusterrole')) die('error: exactly one of clusterrole or role must be specified');
          const subjects = [
            ...csv('serviceaccount').map((s) => { const [a, b] = s.split(':'); if (!b) die('error: serviceaccount must be <namespace>:<name>'); return { kind: 'ServiceAccount', name: b, namespace: a }; }),
            ...csv('user').map((u) => ({ apiGroup: 'rbac.authorization.k8s.io', kind: 'User', name: u })),
          ];
          return emit(api(kind, name, { roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: f('role') ? 'Role' : 'ClusterRole', name: f('role') || f('clusterrole') }, subjects }));
        }
        if (kind === 'Deployment') {
          const image = f('image') || die('error: required flag(s) "image" not set');
          return emit(api(kind, name, { spec: { replicas: Number(f('replicas') || 1), selector: { matchLabels: { app: name } }, template: { metadata: { labels: { app: name } }, spec: { containers: [{ name: image.split(':')[0].split('/').pop(), image }] } } } }));
        }
        if (CREATE[kind]) { const [n, extra] = CREATE[kind]({ pos, flags, read: sh.read }); return emit(api(kind, n, extra)); }
        return die(`error: для ${kind} немає короткої команди create. Напиши YAML (vim file.yaml) і виконай kubectl apply -f file.yaml`);
      }

      case 'run': {
        const name = need(1, 'ім’я пода');
        const image = f('image') || die('error: required flag(s) "image" not set');
        const c = { name, image };
        if (rest) c[f('command') ? 'command' : 'args'] = rest;
        const labels = f('labels') ? Object.fromEntries(f('labels').split(',').map((x) => x.split('='))) : { run: name };
        const pod = api('Pod', name, { spec: { containers: [c], ...(f('restart') ? { restartPolicy: f('restart') } : {}) } });
        pod.metadata.labels = labels;
        return emit(pod);
      }

      case 'edit': {
        const [[kind, name]] = targets(pos.slice(1));
        const o = must(kind, name || die('error: resource name may not be empty'));
        if (o._owned) die('error: цим подом керує Deployment, редагуй deployment');
        sh.edit(`kubectl edit ${full(kind)}/${name}`, dump(visible(o)) + '\n', (text) => {
          const [d] = parseAll(text);
          if (d?.kind !== kind || d?.metadata?.name !== name) die('error: kind і metadata.name змінювати не можна');
          return cl.put(d, 'apply', namespaced(kind) ? ns : undefined).replace(/configured$/, 'edited').replace(/^.* unchanged$/, 'Edit cancelled, no changes made.');
        });
        return '';
      }

      case 'delete': {
        const list = f('filename') || f('kustomize') ? manifests().map((d) => [kindOf(d.kind), d.metadata.name, d.metadata.namespace || ns]) : targets(pos.slice(1)).map(([k, n]) => [k, n, ns]);
        return list.map(([k, n, dns]) => {
          if (!n) die('error: resource(s) were provided, but no name was specified');
          const o = cl.find(k, dns, n) || die(`Error from server (NotFound): ${plural(k)} "${n}" not found`);
          if (['Node', 'Namespace'].includes(k)) die(`error: видаляти ${plural(k)} у цьому завданні не потрібно`);
          if (o._owned && cl.w.bound) cl.lose([o]);
          delete cl.w.objs[cl.key(k, dns, n)];
          return `${full(k)} "${n}" deleted${o._owned ? (cl.w.bound ? '\n# Deployment одразу створив новий под' : '\n# Deployment одразу створив такий самий под') : ''}`;
        }).join('\n');
      }

      case 'scale': {
        const d = clone(deployOf(pos[1], pos[2]));
        const n = Number(f('replicas'));
        if (f('replicas') === undefined || !Number.isInteger(n) || n < 0) die('error: The --replicas=COUNT flag is required, and COUNT must be greater than or equal to 0');
        d.spec.replicas = n;
        cl.put(d, 'apply');
        return `deployment.apps/${d.metadata.name} scaled`;
      }

      case 'set': {
        const sub = pos[1];
        const slash = pos[2]?.includes('/');
        const d = clone(deployOf(pos[2], pos[3]));
        const cs = d.spec.template.spec.containers;
        if (sub === 'image') {
          const pairs = pos.slice(slash ? 3 : 4);
          if (!pairs.length) die('error: вкажи контейнер=образ, наприклад web=nginx:1.29');
          pairs.forEach((x) => { const [c, img] = [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]; const t = cs.filter((y) => c === '*' || y.name === c); if (!t.length) die(`error: unable to find container named "${c}"`); t.forEach((y) => { y.image = img; }); });
          cl.put(d, 'apply');
          return `deployment.apps/${d.metadata.name} image updated`;
        }
        if (sub === 'resources') {
          if (!f('requests') && !f('limits')) die('error: you must specify an update to requests or limits');
          const picked = cs.filter((c) => !f('containers') || f('containers').split(',').includes(c.name));
          if (!picked.length) die('error: контейнер не знайдено');
          picked.forEach((c) => ['requests', 'limits'].forEach((k) => { if (f(k)) c.resources = { ...c.resources, [k]: { ...c.resources?.[k], ...Object.fromEntries(f(k).split(',').map((x) => x.split('='))) } }; }));
          cl.put(d, 'apply');
          return `deployment.apps/${d.metadata.name} resource requirements updated`;
        }
        return die('error: симулятор підтримує kubectl set image і kubectl set resources');
      }

      case 'rollout': {
        const [rk, rn] = pos[2]?.includes('/') ? pos[2].split('/') : [pos[2], pos[3]];
        if (rk && kindOf(rk) === 'DaemonSet') {
          const s = must('DaemonSet', rn), want = cl.daemonNodes(s).length, up = cl.running(s);
          if (pos[1] === 'status') return up < want ? `Waiting for daemon set "${rn}" rollout to finish: ${up} of ${want} updated pods are available...\n# симулятор не чекає: поди не працюють` : `daemon set "${rn}" successfully rolled out`;
          if (pos[1] !== 'restart') die('error: для daemonset у симуляторі є rollout status і restart');
          const c = clone(s); c.spec.template.metadata.annotations = { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() };
          cl.put(c, 'apply');
          return `daemonset.apps/${rn} restarted`;
        }
        const d = deployOf(pos[2], pos[3]);
        const k = cl.key('Deployment', d.metadata.namespace, d.metadata.name);
        const revs = cl.w.revs[k];
        if (pos[1] === 'history') return `deployment.apps/${d.metadata.name}\n` + table([['REVISION', 'IMAGE'], ...revs.map((t, i) => [i + 1, t.spec.containers.map((c) => c.image).join(',')])]);
        if (pos[1] === 'status' && !cl.badImage(d.spec.template.spec) && cl.running(d) < (d.spec.replicas ?? 1)) return `Waiting for deployment "${d.metadata.name}" rollout to finish: ${cl.running(d)} of ${d.spec.replicas ?? 1} updated replicas are available...\n# симулятор не чекає: поди не працюють`;
        if (pos[1] === 'status') return cl.badImage(d.spec.template.spec) ? `Waiting for deployment "${d.metadata.name}" rollout to finish: 1 out of ${d.spec.replicas} new replicas have been updated...\n# симулятор не чекає: новий под не стартує` : `deployment "${d.metadata.name}" successfully rolled out`;
        if (pos[1] === 'restart') { const c = clone(d); c.spec.template.metadata.annotations = { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() }; cl.put(c, 'apply'); return `deployment.apps/${d.metadata.name} restarted`; }
        if (pos[1] === 'undo') {
          const to = f('to-revision') ? Number(f('to-revision')) - 1 : revs.length - 2;
          if (!revs[to]) die('error: no rollout history found');
          const c = clone(d);
          c.spec.template = clone(revs[to]);
          cl.put(c, 'apply');
          return `deployment.apps/${d.metadata.name} rolled back`;
        }
        return die('error: є rollout status, history, undo, restart');
      }

      case 'label': {
        const [k, n, ...labels] = pos.slice(1);
        const o = clone(must(kindOf(k), n));
        if (o._owned) die('error: цим подом керує Deployment');
        o.metadata.labels = o.metadata.labels || {};
        labels.forEach((l) => { if (l.endsWith('-')) delete o.metadata.labels[l.slice(0, -1)]; else { const [a, b] = l.split('='); o.metadata.labels[a] = b; } });
        delete o._age;
        cl.w.objs[cl.key(o.kind, o.metadata.namespace, n)] = o;
        return `${full(o.kind)}/${n} labeled`;
      }

      case 'auth': {
        if (pos[1] !== 'can-i') die('error: симулятор підтримує kubectl auth can-i');
        const [v, r] = [need(2, 'дію, наприклад list'), need(3, 'ресурс, наприклад pods')];
        const res = plural(kindOf(r));
        const as = f('as');
        return !as || cl.can(as, v, res, ns) ? 'yes' : 'no';
      }

      case 'logs': {
        const own = /^(deploy\w*|ds|daemonsets?)(\.apps)?\//.test(pos[1] || '') ? must(kindOf(pos[1].split('/')[0]), pos[1].split('/')[1]).spec.selector : null;
        const p = own ? cl.pods(ns).find((x) => matches(own, x.metadata.labels)) || die('error: no pods found') : !pos[1] && f('selector') ? cl.pods(ns).find(selector()) || die(`No resources found in ${ns} namespace.`) : must('Pod', (pos[1] || die('error: expected POD')).replace(/^pods?\//, ''));
        const cs = [...p.spec.containers, ...sidecars(p)].map((c) => c.name), c = f('c') || f('container') || cs[0], prev = !!(f('previous') || f('p'));
        if (!cs.includes(c)) die(`error: container ${c} is not valid for pod ${p.metadata.name} (є: ${cs.join(', ')})`);
        const [st, msg] = cl.podStatus(p);
        const text = st === 'Running' ? cl.w.logs?.(cl, p, c, prev) : null;
        if (typeof text === 'string') { const l = text.split('\n'); return (Number(f('tail')) >= 0 ? l.slice(l.length - Math.min(l.length, Number(f('tail')))) : l).join('\n'); }
        if (prev && st === 'Running') die(`Error from server (BadRequest): previous terminated container "${c}" in pod "${p.metadata.name}" not found`);
        if (st === 'CrashLoopBackOff') return msg;
        return st === 'Running' ? `(под ${p.metadata.name} працює, у логах нічого цікавого)` : `Error from server (BadRequest): container "${p.spec.containers[0].name}" in pod "${p.metadata.name}" is waiting to start: ${msg}`;
      }

      case 'exec': {
        const own = /^(deploy\w*|ds|daemonsets?)(\.apps)?\//.test(pos[1] || '') ? must(kindOf(pos[1].split('/')[0]), pos[1].split('/')[1]).spec.selector : null;
        const p = own ? cl.pods(ns).find((x) => matches(own, x.metadata.labels)) || die('error: no pods found') : must('Pod', (pos[1] || die('error: expected POD')).replace(/^pods?\//, ''));
        const cmd = rest || die('error: потрібно: kubectl exec <pod> -- <команда>');
        if (cl.podStatus(p)[0] !== 'Running') die(`error: unable to upgrade connection: container not running`);
        if (cmd[0] === 'nc') {
          const a = cmd.slice(1).filter((x, i, l) => !x.startsWith('-') && !/^-\w*w$/.test(l[i - 1] || ''));
          const [host, port] = [a[0], Number(a[1])];
          if (!host || !port) die('nc: формат: nc -zv -w 2 <service> <порт>');
          const err = cl.connect(p, host, port);
          if (err) die(err);
          return `${host} (${port}) open`;
        }
        if (cmd[0] === 'nslookup') {
          const host = cmd.slice(1).find((x) => !x.startsWith('-')) || die('nslookup: формат: nslookup <service>');
          const r = cl.lookup(host, p.metadata.namespace);
          return r.err === 'timeout' ? die(';; connection timed out; no servers could be reached\ncommand terminated with exit code 1')
            : `Server:    10.96.0.10\nAddress:   10.96.0.10:53\n\n` + (r.err ? die(`Server:    10.96.0.10\nAddress:   10.96.0.10:53\n\n** server can't find ${host}: NXDOMAIN\ncommand terminated with exit code 1`) : `Name:      ${r.name}\nAddress:   ${r.ip}`);
        }
        if (cmd[0] === 'cat' && cmd[1] === '/etc/resolv.conf') return `search ${p.metadata.namespace}.svc.cluster.local svc.cluster.local cluster.local\nnameserver 10.96.0.10\noptions ndots:5`;
        const special = EXEC[cmd[0]]?.(cl, p, cmd);
        if (typeof special === 'string') return special;
        if (cmd[0] === 'ls' || cmd[0] === 'df') return p.spec.containers[0].volumeMounts?.map((m) => m.mountPath).join('\n') || '(окремих томів не змонтовано)';
        return die('error: у симуляторі всередині пода працюють лише nc -zv <service> <порт>, nslookup <service>, env, printenv, cat і ls для змонтованих файлів');
      }

      default:
        if (!VERBS[verb]) die(`error: unknown command "${verb}" for "kubectl"`);
        return VERBS[verb](cl, { pos, f, ns, nsFlag, targets, must, emit, api }, sh.shell);
    }
  }

  const nodeIP = (name) => `192.168.10.${(/^cp/.test(name) ? 10 : 20) + Number((name.match(/\d+$/) || [1])[0])}`;
  const ipOf = (p) => { if (p.spec.hostNetwork && p.spec.nodeName) return nodeIP(p.spec.nodeName); const h = hash(`${p.metadata.namespace}/${p.metadata.name}`), node = p.spec.nodeName; return `10.244.${node ? (/^cp/.test(node) ? 0 : Number((node.match(/\d+$/) || [1])[0])) : 1}.${(h.charCodeAt(0) * 7 + h.charCodeAt(1) * 31 + h.charCodeAt(2)) % 250 + 2}`; };
  const ag = (c, o) => c.age(c.key(o.kind, o.metadata.namespace, o.metadata.name));
  const COLS = {
    Pod: { head: ['NAME', 'READY', 'STATUS', 'RESTARTS', 'AGE'], row: (c, o) => { const s = c.podStatus(o)[0]; const n = o.spec.containers.length + sidecars(o).length; return [o.metadata.name, `${c.ready(o) ? n : 0}/${n}`, s, s === 'CrashLoopBackOff' ? 14 : c.w.restarts?.[`${o.metadata.namespace}/${o.metadata.name}`] || 0, o._age]; } },
    Deployment: { head: ['NAME', 'READY', 'UP-TO-DATE', 'AVAILABLE', 'AGE'], row: (c, o) => { const n = o.spec.replicas ?? 1; const bad = c.badImage(o.spec.template.spec); const k = c.key('Deployment', o.metadata.namespace, o.metadata.name); const ok = !bad ? c.running(o) : c.w.revs[k].some((t) => !c.badImage(t.spec)) ? n : 0; return [o.metadata.name, `${ok}/${n}`, bad ? Math.min(1, n) : n, ok, c.w.born[k] ? c.age(k) : '14d']; } },
    Service: { head: ['NAME', 'TYPE', 'CLUSTER-IP', 'PORT(S)', 'SELECTOR'], row: (c, o) => [o.metadata.name, o.spec.type || 'ClusterIP', c.svcIP(o), o.spec.ports.map((p) => `${p.port}/${p.protocol || 'TCP'}`).join(','), labelStr(o.spec.selector)] },
    Node: { head: ['NAME', 'STATUS', 'ROLES', 'AGE', 'VERSION'], row: (c, o) => [o.metadata.name, (c.nodeReady(o.metadata.name) ? 'Ready' : 'NotReady') + (o.spec?.unschedulable ? ',SchedulingDisabled' : ''), o.metadata.labels?.['node-role.kubernetes.io/control-plane'] !== undefined ? 'control-plane' : '<none>', ag(c, o), o.status?.nodeInfo?.kubeletVersion || 'v1.37.0'] },
    Namespace: { head: ['NAME', 'STATUS', 'AGE'], row: (c, o) => [o.metadata.name, 'Active', ag(c, o)] },
    PersistentVolumeClaim: { head: ['NAME', 'STATUS', 'CAPACITY', 'ACCESS MODES', 'STORAGECLASS', 'AGE'], row: (c, o) => { const b = c.pvcBound(o); return [o.metadata.name, b ? 'Bound' : 'Pending', b ? o.spec.resources.requests.storage : '', b ? o.spec.accessModes.map((m) => m.replace(/[a-z]/g, '')).join(',') : '', c.scOf(o) || '', ag(c, o)]; } },
    PersistentVolume: { head: ['NAME', 'CAPACITY', 'RECLAIM POLICY', 'STATUS', 'CLAIM', 'STORAGECLASS'], row: (c, o) => [o.metadata.name, o.spec.capacity.storage, o.spec.persistentVolumeReclaimPolicy, 'Bound', `${o.spec.claimRef.namespace}/${o.spec.claimRef.name}`, o.spec.storageClassName] },
    StorageClass: { head: ['NAME', 'PROVISIONER', 'RECLAIMPOLICY', 'VOLUMEBINDINGMODE', 'AGE'], row: (c, o) => [o.metadata.name + (o.metadata.annotations?.['storageclass.kubernetes.io/is-default-class'] === 'true' ? ' (default)' : ''), o.provisioner, o.reclaimPolicy, o.volumeBindingMode, '14d'] },
    NetworkPolicy: { head: ['NAME', 'POD-SELECTOR', 'AGE'], row: (c, o) => [o.metadata.name, labelStr(o.spec.podSelector.matchLabels), ag(c, o)] },
    RoleBinding: { head: ['NAME', 'ROLE', 'AGE'], row: (c, o) => [o.metadata.name, `${o.roleRef.kind}/${o.roleRef.name}`, ag(c, o)] },
    ClusterRoleBinding: { head: ['NAME', 'ROLE', 'AGE'], row: (c, o) => [o.metadata.name, `${o.roleRef.kind}/${o.roleRef.name}`, ag(c, o)] },
    ConfigMap: { head: ['NAME', 'DATA', 'AGE'], row: (c, o) => [o.metadata.name, Object.keys(o.data || {}).length, ag(c, o)] },
    EndpointSlice: { head: ['NAME', 'ADDRESSTYPE', 'PORTS', 'ENDPOINTS'], row: (c, o) => [o.metadata.name, 'IPv4', o.ports.map((p) => p.port).join(',') || '<unset>', o.endpoints.map((e) => e.addresses[0]).join(',') || '<unset>'] },
  };

  function describe(cl, o) {
    const L = [`Name:         ${o.metadata.name}`];
    if (o.metadata.namespace) L.push(`Namespace:    ${o.metadata.namespace}`);
    L.push(`Labels:       ${labelStr(o.metadata.labels)}`);
    let ev = '';
    if (o.kind === 'Node') {
      const ok = cl.nodeReady(o.metadata.name), net = cl.w.cni?.(cl, o.metadata.name);
      L.push(`Taints:       ${(o.spec?.taints || []).map((t) => `${t.key}${t.value ? '=' + t.value : ''}:${t.effect}`).join('\n              ') || '<none>'}`);
      if (o.status?.allocatable) L.push(`Allocatable:  cpu ${o.status.allocatable.cpu}, зайнято ${cl.cpuUsed(o.metadata.name)}`);
      L.push('Conditions:', table([['  Type', 'Status', 'Reason', 'Message'], ['  Ready', ...(ok ? ['True', 'KubeletReady', 'kubelet is posting ready status'] : net ? ['False', 'KubeletNotReady', `container runtime network not ready: NetworkReady=false reason:NetworkPluginNotReady message:Network plugin returns error: ${net}`] : ['Unknown', 'NodeStatusUnknown', 'Kubelet stopped posting node status.'])]]));
      return L.join('\n');
    }
    if (o.kind === 'Pod') { L.push(`Status:       ${cl.podStatus(o)[0]}`, `Ready:        ${cl.ready(o) ? 'True' : 'False'}`); ev = cl.podEvents(o).map((e) => e.join('  ')).join('\n  ').replace(/(restarting failed container)$/, '$1 (дивись також kubectl logs)'); }
    if (o.kind === 'Service') L.push(`IP:           ${cl.svcIP(o)}`, `Endpoints:    ${cl.endpoints(o).map((p) => `${ipOf(p)}:${cl.targetPort(o.spec.ports[0], p) ?? '?'}`).join(',') || '<none>'}`);
    L.push(...(DESCRIBE[o.kind]?.(cl, o) || []));
    if (o.kind === 'PersistentVolumeClaim') { const b = cl.pvcBound(o); L.push(`Status:       ${b ? 'Bound' : 'Pending'}`); if (!b) ev = cl.w.objs[`StorageClass//${cl.scOf(o)}`] ? 'Normal  WaitForFirstConsumer  waiting for first consumer to be created before binding' : `Warning  ProvisioningFailed  storageclass.storage.k8s.io "${cl.scOf(o)}" not found`; }
    const body = clone(o);
    ['apiVersion', 'kind', 'metadata'].forEach((k) => delete body[k]);
    if (Object.keys(body).length) L.push(dump(body));
    L.push(`Events:       ${ev ? '\n  ' + ev : '<none>'}`);
    return L.join('\n');
  }

  const HELP = [
    'Що вміє симулятор',
    '  ssh <host> · exit · sudo -i · ls · find · cat · vim <файл> · mkdir · cp · rm · sed -i · grep',
    '  systemctl status|start|restart|enable [--now] <служба> · journalctl -u <служба>',
    '  kubectl (або k): get · describe · create · run · apply -f · edit · delete · scale',
    '                   set image|resources · rollout · label · logs · auth can-i',
    '                   patch · drain · cordon · uncordon · apply -k · kustomize',
    '                   exec <pod> -- nc -zv <service> <порт> | nslookup <service>',
    '                   create configmap | secret generic … --from-literal=ключ=значення',
    '                   exec <pod> -- env | cat <файл> · get … -o jsonpath=… | base64 -d',
    '                   expose · create ingress · annotate · top nodes|pods --sort-by=cpu',
    '                   logs <pod> -c <контейнер> --previous',
    '                   autoscale · taint · explain · api-resources · create priorityclass',
    '  crictl ps -a · crictl logs <id> на ноді, коли kubectl мовчить',
    '  helm repo · search · show · install · upgrade · list · get · history · rollback · template',
    '  На нодах: apt-get · apt-cache madison · apt-mark · kubeadm upgrade|init|join|token|reset',
    '            sysctl · swapoff · swapon · tee · mv · chown · containerd config default',
    '  curl http://<адреса>/<шлях> там, де є Gateway чи Ingress, і http://<нода>:<nodePort>',
    '  Генерація YAML: k create deploy x --image=nginx --dry-run=client -o yaml > x.yaml',
    '  Також: | grep, | head, | tail, | wc -l, > файл, &&, Tab, ↑/↓, clear',
  ].join('\n');

  // ---------- shell ----------

  function tokenize(line) {
    const out = [];
    let cur = null, q = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === q) q = null; else cur += c; continue; }
      if (c === '"' || c === "'") { q = c; cur = cur ?? ''; continue; }
      if (/\s/.test(c)) { if (cur !== null) { out.push(cur); cur = null; } continue; }
      const op = line.startsWith('&&', i) ? '&&' : line.startsWith('>>', i) ? '>>' : '|>;'.includes(c) ? c : null;
      if (op) { if (cur !== null) { out.push(cur); cur = null; } out.push({ op }); i += op.length - 1; continue; }
      cur = (cur ?? '') + c;
    }
    if (q) die('bash: незакриті лапки');
    if (cur !== null) out.push(cur);
    return out;
  }

  class Shell {
    constructor(world, openEditor) {
      this.w = world;
      this.cl = new Cluster(world);
      this.host = 'base';
      this.root = false;
      this.openEditor = openEditor;
    }
    prompt() { return `${this.root ? 'root' : 'candidate'}@${this.host}:~${this.root ? '#' : '$'}`; }
    get files() { return (this.w.hosts[this.host].files = this.w.hosts[this.host].files || {}); }
    path(p) {
      const abs = p.startsWith('/') ? p : `${this.root ? '/root' : '/home/candidate'}/${p.replace(/^(~|\$HOME|\$\{HOME\})(\/|$)/, '')}`;
      const out = [];
      abs.split('/').forEach((x) => { if (x === '..') out.pop(); else if (x && x !== '.') out.push(x); });
      return '/' + out.join('/');
    }
    read(p) { const x = this.files[this.path(p)]; return x === undefined ? die(`error: ${p}: No such file or directory`) : x; }
    dirs() {
      const out = new Set(['/home/candidate', '/root', '/tmp', '/etc', '/etc/kubernetes', ...(this.w.hosts[this.host].dirs || [])]);
      Object.keys(this.files).forEach((f) => { for (let i = f.lastIndexOf('/'); i > 0; i = f.lastIndexOf('/', i - 1)) out.add(f.slice(0, i)); });
      return out;
    }
    needDir(p) { const d = this.path(p).replace(/\/[^/]*$/, ''); if (d && !this.dirs().has(d)) die(`${p}: No such file or directory (теки ${d} ще немає, створи її через mkdir -p)`); }
    canWrite(p, root) { return root || this.path(p).startsWith('/home/candidate/') || this.path(p).startsWith('/tmp/'); }
    edit(title, text, save) { this.openEditor({ title, text, save }); }

    /* Повертає текст виводу. Помилки команд теж текст: рядок обривається на першій невдалій команді після &&. */
    exec(line) {
      const chunks = [];
      try {
        const seqs = [[]];
        tokenize(line).forEach((t) => (t.op === '&&' || t.op === ';' ? seqs.push([]) : seqs[seqs.length - 1].push(t)));
        for (const seq of seqs) { if (seq.length) { const o = this.pipeline(seq); if (o) chunks.push(o); } }
      } catch (e) {
        if (e instanceof CmdError || e instanceof window.MiniYaml.YamlError) chunks.push(e.message);
        else throw e;
      }
      return chunks.join('\n');
    }

    pipeline(tokens) {
      const r = tokens.findIndex((t) => t.op === '>' || t.op === '>>');
      const dest = r >= 0 ? tokens[r + 1] : null;
      if (r >= 0 && typeof dest !== 'string') die('bash: syntax error near unexpected token `newline\'');
      const cmds = [[]];
      (r >= 0 ? tokens.slice(0, r) : tokens).forEach((t) => (t.op === '|' ? cmds.push([]) : cmds[cmds.length - 1].push(t)));
      let data = null;
      for (const c of cmds) { if (!c.length) die('bash: syntax error near unexpected token `|\''); data = this.run(c, data, this.root); }
      if (r < 0) return data;
      if (dest === '/dev/null') return '';
      if (!this.canWrite(dest, this.root)) die(`bash: ${dest}: Permission denied`);
      this.needDir(dest);
      const p = this.path(dest);
      this.files[p] = (tokens[r].op === '>>' ? this.files[p] || '' : '') + (data || '') + (this.raw ? '' : '\n');
      return '';
    }

    run(argv, stdin, root) {
      const [cmd, ...a] = argv;
      if (cmd !== 'sudo') { this.prevRaw = this.raw; this.raw = cmd === 'echo' && a[0] === '-n'; } // echo -n не додає переносу рядка
      const args = a.filter((x) => !x.startsWith('-'));
      const H = this.w.hosts;
      const input = (file) => (file ? this.read(file) : stdin ?? die(`${cmd}: потрібен файл`));

      switch (cmd) {
        case 'help': case '?': return HELP;
        case 'whoami': return root ? 'root' : 'candidate';
        case 'hostname': return this.host;
        case 'pwd': return root ? '/root' : '/home/candidate';
        case 'echo': return (this.raw ? a.slice(1) : a).join(' ');
        case 'export': { const k = a.join(' ').match(/^KUBECONFIG=(\S*)/); if (k) this.kubeconfig = k[1]; return ''; }
        case 'alias': case 'source': case 'set': return '';
        case 'cd': return die('bash: cd: симулятор завжди працює з домашньої теки, вказуй повні шляхи');
        case 'ssh': {
          const h = (args[0] || die('usage: ssh <host>')).split('@').pop();
          if (this.host !== 'base') die('ssh: вкладений ssh не підтримується (на іспиті теж). Спершу виконай exit');
          if (!H[h] || h === 'base') die(`ssh: Could not resolve hostname ${h}: Name or service not known`);
          this.host = h; this.root = false;
          return `Підключено до ${h}`;
        }
        case 'exit': case 'logout':
          if (this.root) { this.root = false; return 'logout'; }
          if (this.host === 'base') return 'Ти вже на базовому хості';
          { const h = this.host; this.host = 'base'; return `Connection to ${h} closed.`; }
        case 'sudo':
          if (this.host === 'base') die('sudo: на базовому хості не потрібен, спершу ssh');
          if (['-i', '-s', 'su'].includes(a[0]) || (a[0] === 'bash' && a.length === 1)) { this.root = true; return ''; }
          if (!a.length) die('usage: sudo <команда> або sudo -i');
          return this.run(a, stdin, true);
        case 'k': case 'kubectl': {
          if (this.host === 'base') die(`bash: ${cmd}: command not found\nНа базовому хості немає kubectl. Спершу ssh на хост із завдання.`);
          if (this.host === this.w.ctx && this.w.apiDown?.(this.w)) die('The connection to the server 192.168.10.11:6443 was refused - did you specify the right host or port?');
          if (this.host !== this.w.ctx) die('E: The connection to the server localhost:8080 was refused - did you specify the right host or port?');
          const no = this.w.kube?.(this, root, a);
          if (no) die(no);
          return kubectl(this.cl, a, { shell: this, read: (p) => (p === '-' ? stdin ?? die('error: stdin порожній') : this.read(p)), edit: (t, x, s) => this.edit(t, x, s) });
        }
        case 'ls': {
          const dir = args[0] ? this.path(args[0]) : root ? '/root' : '/home/candidate';
          if (this.files[dir] !== undefined) return args[0];
          const names = [...new Set([...Object.keys(this.files), ...(H[this.host].dirs || [])].filter((p) => p.startsWith(dir + '/')).map((p) => p.slice(dir.length + 1).split('/')[0]))].sort();
          if (!root && /^\/etc\/kubernetes\/(manifests|pki)|^\/var\/log\/(pods|containers)/.test(dir)) die(`ls: cannot open directory '${args[0]}': Permission denied`);
          return names.length || !args[0] || this.dirs().has(dir) ? names.join('\n') : die(`ls: cannot access '${args[0]}': No such file or directory`);
        }
        case 'find': case 'tree': {
          const dir = this.path(args[0] || '.');
          return Object.keys(this.files).filter((p) => p.startsWith(dir + '/')).sort().join('\n') || die(`find: '${args[0]}': No such file or directory`);
        }
        case 'mkdir': {
          if (!args.length) die('mkdir: missing operand');
          args.forEach((d) => {
            if (!this.canWrite(d, root)) die(`mkdir: cannot create directory '${d}': Permission denied`);
            if (!a.some((x) => /^-\w*p/.test(x))) { this.needDir(d); if (this.dirs().has(this.path(d))) die(`mkdir: cannot create directory '${d}': File exists`); }
            for (let p = this.path(d); p; p = p.replace(/\/[^/]*$/, '')) if (!this.dirs().has(p)) (H[this.host].dirs = H[this.host].dirs || []).push(p);
          });
          return '';
        }
        case 'cat': case 'less': case 'more': return (args.length ? args : [undefined]).map((p) => input(p).replace(/\n$/, '')).join('\n');
        case 'rm': return args.map((p) => { this.read(p); if (!this.canWrite(p, root)) die(`rm: cannot remove '${p}': Permission denied`); delete this.files[this.path(p)]; return ''; }).join('');
        case 'cp': case 'mv': {
          const [s, d] = args;
          if (!d) die(`${cmd}: missing destination file operand`);
          if (!root && (cmd === 'mv' ? !this.canWrite(s, root) : this.path(s) === '/etc/kubernetes/admin.conf')) die(`${cmd}: cannot ${cmd === 'mv' ? 'move' : 'open'} '${s}': Permission denied`);
          if (!this.canWrite(d, root)) die(`cp: cannot create regular file '${d}': Permission denied`);
          this.needDir(d);
          const from = this.path(s), text = this.read(s), to = this.path(d) + (this.dirs().has(this.path(d)) ? '/' + s.split('/').pop() : ''), own = (H[this.host].rootOwned = H[this.host].rootOwned || {});
          if (cmd === 'mv') delete this.files[from];
          this.files[to] = text;
          if (root && to.startsWith('/home/candidate/')) own[to] = true; else delete own[to];
          return '';
        }
        case 'grep': {
          const ic = a.some((x) => /^-\w*i/.test(x)), inv = a.some((x) => /^-\w*v/.test(x));
          const pat = args[0] || die('usage: grep <текст> [файл]');
          const has = (l) => (ic ? l.toLowerCase().includes(pat.toLowerCase()) : l.includes(pat));
          return input(args[1]).split('\n').filter((l) => has(l) !== inv && l !== '').join('\n');
        }
        case 'head': case 'tail': {
          const n = Number((a.join(' ').match(/-n?\s*(\d+)/) || [])[1] || 10);
          const file = args.find((x) => !/^\d+$/.test(x));
          const l = input(file).replace(/\n$/, '').split('\n');
          return (cmd === 'head' ? l.slice(0, n) : l.slice(-n)).join('\n');
        }
        case 'wc': { const t = input(args[0]).replace(/\n$/, ''); return String(t ? t.split('\n').length : 0); }
        case 'sed': {
          const m = (args[0] || '').match(/^(?:\/((?:\\.|[^/])*)\/\s*)?(?:(d)|s(.)((?:\\.|(?!\3).)*)\3((?:\\.|(?!\3).)*)\3(g?))$/);
          if (!a.some((x) => x.startsWith('-i')) || !m || (m[2] && !m[1]) || !args[1]) die("sed: симулятор підтримує лише sed -i 's/старе/нове/' <файл>, а також '/текст/ s/старе/нове/' і '/текст/d'");
          if (!this.canWrite(args[1], root)) die(`sed: couldn't open temporary file: Permission denied`);
          // Шаблони тут буквальні, крім ^ на початку, $ в кінці та .*
          const plain = (x) => x.replace(/\\([^\w\s])/g, '$1');
          const re = (x, flags) => { const [, b, t, e] = plain(x).match(/^(\^?)([\s\S]*?)(\$?)$/); return new RegExp(b + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\.\\\*/g, '.*') + e, flags); };
          const p = this.path(args[1]), where = m[1] === undefined ? null : re(m[1]);
          const lines = this.read(args[1]).split('\n'), tail = lines[lines.length - 1] === '' ? [lines.pop()] : [];
          const swap = (l) => l.replace(re(m[4], m[6]), (hit) => m[5].replace(/\\(.)|&/g, (x, c) => (x === '&' ? hit : /[\w\s]/.test(c) ? x : c)));
          this.files[p] = [...(m[2] ? lines.filter((l) => !where.test(l)) : lines.map((l) => (where && !where.test(l) ? l : swap(l)))), ...tail].join('\n');
          return '';
        }
        case 'vim': case 'vi': case 'nano': {
          const p = args[0] || die(`${cmd}: вкажи файл, наприклад ${cmd} pod.yaml`);
          if (this.host === 'base') die(`${cmd}: спершу ssh на хост із завдання`);
          const files = this.files, full = this.path(p), ok = this.canWrite(p, root);
          this.edit(`${cmd} ${p}${ok ? '' : ' [readonly]'}`, files[full] || '', (text) => {
            if (!ok) die(`"${p}" E212: Can't open file for writing (потрібен sudo)`);
            this.needDir(p);
            files[full] = text;
            return `"${p}" written`;
          });
          return '';
        }
        case 'systemctl': return this.systemctl(a, root);
        case 'journalctl': {
          const u = (a.join(' ').match(/-\w*u[ =]?(\S+)/) || [])[1]?.replace('.service', '');
          const s = H[this.host].services?.[u];
          if (!s) die('-- No entries --  (формат: journalctl -u kubelet)');
          return [...(s.log || [`${u}[812]: Started ${u}.`]), ...(s.live?.(this.w) || [])].join('\n');
        }
        case 'service': return this.systemctl([a[1], a[0]], root);
        case 'reboot': case 'shutdown': return die('Перезавантаження тут не допоможе. На іспиті базовий хост перезавантажувати заборонено.');
        default:
          if (!COMMANDS[cmd]) die(`bash: ${cmd}: command not found`);
          return COMMANDS[cmd](this, a, root, stdin);
      }
    }

    systemctl(a, root) {
      const [verb, ...units] = a.filter((x) => !x.startsWith('-'));
      if (verb === 'daemon-reload') return root ? '' : die('Failed to reload daemon: Access denied');
      const name = (units[0] || die('systemctl: вкажи службу, наприклад kubelet')).replace('.service', '');
      const host = this.w.hosts[this.host];
      const s = host.services?.[name] || die(`Unit ${name}.service could not be found.`);
      if (verb === 'is-active') return s.active ? 'active' : s.failed ? 'failed' : 'inactive';
      if (verb === 'is-enabled') return s.enabled ? 'enabled' : 'disabled';
      if (verb === 'status') return [`${s.active ? '●' : s.failed ? '×' : '○'} ${name}.service`, `     Loaded: loaded (/usr/lib/systemd/system/${name}.service; ${s.enabled ? 'enabled' : 'disabled'})`, `     Active: ${s.active ? 'active (running)' : s.failed ? 'failed (Result: exit-code)' : 'inactive (dead)'}`, ...(s.log || []).slice(-3)].join('\n');
      if (!['start', 'stop', 'restart', 'enable', 'disable'].includes(verb)) die(`Unknown command verb ${verb}.`);
      if (!root) die(`Failed to ${verb} ${name}.service: Access denied (потрібен sudo)`);
      const now = a.includes('--now');
      let msg = '';
      if (verb === 'enable') { if (!s.enabled) msg = `Created symlink /etc/systemd/system/multi-user.target.wants/${name}.service.`; s.enabled = true; }
      if (verb === 'disable') { s.enabled = false; msg = `Removed /etc/systemd/system/multi-user.target.wants/${name}.service.`; }
      if (verb === 'stop' || (verb === 'disable' && now)) { s.active = false; s.failed = false; }
      // Службу, що вже працює, start не чіпає: нову конфігурацію вона прочитає лише після restart.
      if (verb === 'restart' || (!s.active && (verb === 'start' || (verb === 'enable' && now)))) {
        const err = s.check?.(host.files);
        s.active = !err; s.failed = !!err;
        s.log = [...(s.log || []), err ? `${name}[2214]: ${err}` : `${name}[2391]: Started ${name}${name === 'kubelet' ? ', node is Ready' : ''}`];
        if (!err) window.KubeSim.onStart?.(this, name);
        if (err) return [msg, `Job for ${name}.service failed because the control process exited with error code.`, `See "systemctl status ${name}" and "journalctl -u ${name}" for details.`].filter(Boolean).join('\n');
      }
      return msg;
    }

    words() {
      const base = ['kubectl', 'ssh', 'exit', 'sudo', 'systemctl', 'journalctl', 'vim', 'cat', 'help', 'clear', 'get', 'describe', 'create', 'apply', 'delete', 'edit', 'scale', 'rollout', 'history', 'undo', 'status', 'restart', 'enable', 'start', 'set', 'image', 'resources', 'auth', 'can-i', 'exec', 'logs', 'run',
        'pods', 'nodes', 'deployment', 'service', 'namespace', 'serviceaccount', 'role', 'rolebinding', 'networkpolicy', 'pvc', 'storageclass', 'kubelet', '--dry-run=client', '--namespace', '--replicas=', '--image=', '--requests=', '--serviceaccount=', '--verb=', '--resource=', '--role=', '--show-labels', '--all-namespaces',
        'helm', 'kubeadm', 'apt-get', 'apt-cache', 'apt-mark', 'madison', 'update', 'install', 'upgrade', 'unhold', 'hold', 'repo', 'template', 'rollback', 'drain', 'uncordon', 'cordon', 'patch', 'kustomize', 'mkdir', 'nslookup', 'curl', 'daemon-reload', 'configmap', 'endpointslices', 'gateway', 'gatewayclass', 'httproute', '--ignore-daemonsets', '--delete-emptydir-data', 'pdb', 'crictl', 'explain', 'autoscale', 'api-resources', 'priorityclass', 'hpa', 'crd', 'taint', 'daemonset', 'csidrivers', 'token', 'init', 'join', '--print-join-command', '--pod-network-cidr=', '--control-plane', '--certificate-key', '--upload-certs', 'phase', 'upload-certs', 'sysctl', '--system', 'swapoff', 'tee', 'containerd', 'chown', 'expose', 'annotate', 'top', 'ingress', 'ingressclass', 'pv', '--sort-by=cpu', '--sort-by=memory', '--previous', '--type=NodePort', '--port=', '--target-port=', '--class=', '--rule=', '--overwrite', 'secret', 'generic', '--from-literal=', '--from-file=', 'base64', '--create-namespace', '--version', '--set'];
      const files = this.host === 'base' ? [] : Object.keys(this.files).flatMap((p) => [p, p.split('/').pop()]);
      const objs = this.host === this.w.ctx ? [...Object.values(this.w.objs), ...this.cl.pods()].map((o) => o.metadata.name) : [];
      return [...new Set([...base, ...Object.keys(this.w.hosts), ...files, ...objs])];
    }
  }

  window.KubeSim = { Shell, Cluster, CmdError, KINDS, COLS, COMMANDS, VERBS, VALIDATE, DESCRIBE, CREATE, EXEC, parseArgs, namespaced, group, full, die, clone, table, hash, matches, ipOf, nodeIP };
})();
