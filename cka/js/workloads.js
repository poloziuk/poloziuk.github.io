/* Доповнення до симулятора: планувальник подів із пріоритетами, HPA, CRD, explain, crictl.
 * Планувальник вмикається прапорцем world.sched, щоб прості завдання не залежали від ресурсів нод.
 * Із world.bound = {} под ще й пам’ятає свою ноду: cordon його не зрушить, потрібне виселення. */
(function () {
  const { Cluster, KINDS, COLS, COMMANDS, VERBS, VALIDATE, DESCRIBE, parseArgs, die, table, hash, matches } = window.KubeSim;
  const cpu = (v) => (v === undefined || v === null ? 0 : /m$/.test(String(v)) ? parseInt(v, 10) / 1000 : Number(v));
  const cpuStr = (n) => (Number.isInteger(n) ? String(n) : `${Math.round(n * 1000)}m`);
  const podCpu = (spec) => (spec.containers || []).reduce((s, c) => s + cpu(c.resources?.requests?.cpu ?? c.resources?.limits?.cpu), 0);

  // ---------- планувальник ----------

  const tolerates = (t, tol) => (!tol.effect || tol.effect === t.effect) && (tol.operator === 'Exists' ? !tol.key || tol.key === t.key : tol.key === t.key && String(tol.value ?? '') === String(t.value ?? ''));
  function fitsLabels(spec, labels) {
    const sel = Object.entries(spec.nodeSelector || {}).every(([k, v]) => String(labels[k]) === String(v));
    const terms = spec.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms;
    return sel && (!terms || terms.some((t) => matches({ matchExpressions: t.matchExpressions || [] }, labels)));
  }
  Cluster.prototype.priority = function (spec) {
    if (spec.priorityClassName) return this.w.objs[`PriorityClass//${spec.priorityClassName}`]?.value ?? 0;
    return this.raw('PriorityClass').find((c) => c.globalDefault)?.value ?? 0;
  };
  /* Розкладає поди по нодах: важливіші першими, тому вони витісняють менш важливі, коли бракує CPU. */
  Cluster.prototype.placement = function () {
    const nodes = this.raw('Node').map((n) => ({ n, name: n.metadata.name, free: cpu(n.status?.allocatable?.cpu ?? 4) }));
    const out = new Map(), bound = this.w.bound;
    const stays = (p) => (bound?.[`${p.metadata.namespace}/${p.metadata.name}`] ? 1 : 0);
    const pods = this.pods().filter((p) => !this.badImage(p.spec)).map((p, i) => ({ p, i, pr: this.priority(p.spec) })).sort((a, b) => stays(b.p) - stays(a.p) || b.pr - a.pr || a.i - b.i);
    for (const { p } of pods) {
      const key = `${p.metadata.namespace}/${p.metadata.name}`, need = podCpu(p.spec), why = {};
      const miss = p.spec.priorityClassName && !this.w.objs[`PriorityClass//${p.spec.priorityClassName}`];
      if (miss) { out.set(key, { why: `no PriorityClass with name ${p.spec.priorityClassName} was found` }); continue; }
      const ok = nodes.filter(({ n, name, free }) => {
        const no = (r) => { why[r] = (why[r] || 0) + 1; return false; };
        if (p.spec.nodeName) return p.spec.nodeName === name;
        if (bound?.[key]) return bound[key] === name;
        if (n.spec?.unschedulable) return no('node(s) were unschedulable');
        const bad = (n.spec?.taints || []).find((t) => t.effect !== 'PreferNoSchedule' && !(p.spec.tolerations || []).some((x) => tolerates(t, x)));
        if (bad) return no(`node(s) had untolerated taint(s) {${bad.key}: ${bad.value || ''}}`);
        if (!fitsLabels(p.spec, n.metadata.labels || {})) return no("node(s) didn't match Pod's node affinity/selector");
        return need <= free + 1e-9 || no('Insufficient cpu');
      });
      if (!ok.length) { out.set(key, { why: `0/${nodes.length} nodes are available: ${Object.entries(why).map(([r, c]) => `${c} ${r}`).join(', ')}.` }); continue; }
      ok.sort((a, b) => b.free - a.free);
      ok[0].free -= need;
      out.set(key, { node: ok[0].name, need });
      if (bound) bound[key] = ok[0].name;
    }
    if (bound) Object.keys(bound).forEach((k) => { if (!out.has(k)) delete bound[k]; });
    return out;
  };
  Cluster.prototype.nodeFor = function (p) { return p.spec.nodeName || (this.w.sched ? this.placement().get(`${p.metadata.namespace}/${p.metadata.name}`)?.node : null) || (this.w.objs['Node//worker-1'] ? 'worker-1' : this.raw('Node')[0]?.metadata.name); };
  Cluster.prototype.cpuUsed = function (name) { return cpuStr([...this.placement().values()].filter((x) => x.node === name).reduce((s, x) => s + (x.need || 0), 0)); };

  VERBS.taint = (cl, { pos }) => {
    const [, , name, ...specs] = /^nodes?$|^no$/.test(pos[1]) ? pos : [];
    if (!name || !specs.length) die('error: формат: kubectl taint nodes <нода> ключ=значення:NoSchedule (мінус у кінці знімає taint)');
    const n = cl.w.objs[`Node//${name}`] || die(`Error from server (NotFound): nodes "${name}" not found`);
    specs.forEach((s) => {
      const del = s.endsWith('-');
      const [, key, value, effect] = s.replace(/-$/, '').match(/^([^=:]+)(?:=([^:]*))?(?::(\w+))?$/) || die(`error: invalid taint spec: ${s}`);
      const cur = n.spec?.taints || [], rest = cur.filter((t) => !(t.key === key && (!effect || t.effect === effect)));
      if (del && rest.length === cur.length) die(`error: taint "${s.slice(0, -1)}" not found`);
      if (!del && !['NoSchedule', 'PreferNoSchedule', 'NoExecute'].includes(effect)) die(`error: invalid taint effect: ${effect || ''}, unsupported taint effect`);
      n.spec = { ...n.spec, taints: del ? rest : [...rest, { key, ...(value ? { value } : {}), effect }] };
    });
    return `node/${name} ${specs[0].endsWith('-') ? 'untainted' : 'tainted'}`;
  };
  VALIDATE.PriorityClass = (o, { inv }) => {
    if (!Number.isInteger(o.value)) inv('value', 'має бути цілим числом');
    if (o.value > 1e9) inv('value', 'maximum allowed value of a user defined priority is 1000000000');
    if (o.preemptionPolicy && !['PreemptLowerPriority', 'Never'].includes(o.preemptionPolicy)) inv('preemptionPolicy', `Unsupported value: "${o.preemptionPolicy}"`);
  };
  COLS.PriorityClass = { head: ['NAME', 'VALUE', 'GLOBAL-DEFAULT', 'PREEMPTIONPOLICY'], row: (c, o) => [o.metadata.name, o.value, String(!!o.globalDefault), o.preemptionPolicy || 'PreemptLowerPriority'] };

  // ---------- виселення і PodDisruptionBudget ----------

  /* w.low пам’ятає найменшу кількість робочих подів кожного Deployment: для завдань, де сервіс не можна зупиняти. */
  Cluster.prototype.low = function (d, n) { const k = `${d.metadata.namespace}/${d.metadata.name}`, low = (this.w.low = this.w.low || {}); low[k] = Math.min(low[k] ?? Infinity, n); };
  Cluster.prototype.onNode = function (name) { const at = this.placement(); return this.pods().filter((p) => at.get(`${p.metadata.namespace}/${p.metadata.name}`)?.node === name); };
  /* Прибирає поди одночасно. Deployment одразу створює наступників, а планувальник шукає їм ноду. */
  Cluster.prototype.lose = function (pods) {
    this.raw('Deployment').forEach((d) => {
      const n = pods.filter((p) => p.metadata.namespace === d.metadata.namespace && matches(d.spec.selector, p.metadata.labels) && this.podStatus(p)[0] === 'Running').length;
      if (n) this.low(d, this.running(d) - n);
    });
    pods.forEach((p) => {
      const k = `${p.metadata.namespace}/${p.metadata.name}`;
      if (p._owned) (this.w.gone = this.w.gone || {})[k] = Date.now(); else delete this.w.objs[`Pod/${k}`];
    });
    this.placement();
  };
  const covers = (b, p) => !!b.spec.selector && p.metadata.namespace === b.metadata.namespace && matches(b.spec.selector, p.metadata.labels);
  Cluster.prototype.pdb = function (b) {
    const { minAvailable: min, maxUnavailable: max } = b.spec;
    const pods = this.pods(b.metadata.namespace).filter((p) => covers(b, p)), total = pods.length;
    const count = (v) => (/%$/.test(String(v)) ? Math.ceil(total * parseInt(v, 10) / 100) : Number(v));
    const healthy = pods.filter((p) => this.ready(p)).length;
    const want = min !== undefined ? count(min) : max !== undefined ? Math.max(0, total - count(max)) : total;
    return { total, healthy, want, allowed: Math.max(0, healthy - want) };
  };
  /* Виселяє поди по одному, як Eviction API. Повертає рядки виводу і поди, які не пустив бюджет. */
  Cluster.prototype.evict = function (pods) {
    const lines = [], stuck = [];
    pods.forEach((p) => {
      const id = `${p.metadata.namespace}/${p.metadata.name}`;
      lines.push(`evicting pod ${id}`);
      if (this.raw('PodDisruptionBudget').some((b) => covers(b, p) && this.pdb(b).allowed < 1)) {
        stuck.push(id);
        lines.push(`error when evicting pods/"${p.metadata.name}" -n "${p.metadata.namespace}" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.`);
      } else { this.lose([p]); lines.push(`pod/${p.metadata.name} evicted`); }
    });
    return { lines, stuck };
  };
  VALIDATE.PodDisruptionBudget = (o, { inv, strict }) => {
    const s = o.spec || inv('spec', 'Required value');
    strict(s, ['minAvailable', 'maxUnavailable', 'selector', 'unhealthyPodEvictionPolicy'], 'spec');
    strict(s.selector, ['matchLabels', 'matchExpressions'], 'spec.selector');
    if (s.minAvailable !== undefined && s.maxUnavailable !== undefined) inv('spec', 'Invalid value: minAvailable and maxUnavailable cannot be both set');
    ['minAvailable', 'maxUnavailable'].forEach((k) => { if (s[k] !== undefined && !(Number.isInteger(s[k]) && s[k] >= 0) && !/^\d{1,3}%$/.test(String(s[k]))) inv(`spec.${k}`, `Invalid value: "${s[k]}": має бути невід’ємним цілим числом або відсотком`); });
  };
  COLS.PodDisruptionBudget = { head: ['NAME', 'MIN AVAILABLE', 'MAX UNAVAILABLE', 'ALLOWED DISRUPTIONS', 'AGE'], row: (c, b) => [b.metadata.name, b.spec.minAvailable ?? 'N/A', b.spec.maxUnavailable ?? 'N/A', c.pdb(b).allowed, c.age(c.key('PodDisruptionBudget', b.metadata.namespace, b.metadata.name))] };
  DESCRIBE.PodDisruptionBudget = (c, b) => { const s = c.pdb(b); return ['Status:', `    Allowed disruptions:  ${s.allowed}`, `    Current:              ${s.healthy}`, `    Desired:              ${s.want}`, `    Total:                ${s.total}`]; };

  // ---------- HPA ----------

  const hpaTarget = (cl, h) => (h.spec.scaleTargetRef.kind === 'Deployment' ? cl.w.objs[`Deployment/${h.metadata.namespace}/${h.spec.scaleTargetRef.name}`] : null);
  const hpaCpu = (h) => (h.spec.metrics || []).find((m) => m.type === 'Resource' && m.resource?.name === 'cpu')?.resource.target.averageUtilization;
  /* Відсоток рахується від requests. Немає requests, немає й значення. */
  Cluster.prototype.hpaNow = function (h) {
    const d = hpaTarget(this, h);
    return d && d.spec.template.spec.containers.every((c) => cpu(c.resources?.requests?.cpu) > 0) ? Math.round(6 / podCpu(d.spec.template.spec)) : null;
  };
  Cluster.prototype.reconcile = function () {
    this.raw('HorizontalPodAutoscaler').forEach((h) => { const d = hpaTarget(this, h); if (d) d.spec.replicas = Math.min(h.spec.maxReplicas, Math.max(h.spec.minReplicas ?? 1, d.spec.replicas ?? 1)); });
    if (!this.w.bound) return;
    this.placement();
    this.raw('Deployment').forEach((d) => this.low(d, d.spec.replicas ?? 1));
  };
  VALIDATE.HorizontalPodAutoscaler = (o, { inv, strict, arr }) => {
    const s = o.spec || inv('spec', 'Required value');
    strict(s, ['scaleTargetRef', 'minReplicas', 'maxReplicas', 'metrics', 'behavior'], 'spec');
    strict(s.scaleTargetRef, ['apiVersion', 'kind', 'name'], 'spec.scaleTargetRef');
    if (!s.scaleTargetRef?.kind || !s.scaleTargetRef?.name) inv('spec.scaleTargetRef', 'Required value: kind і name');
    if (!Number.isInteger(s.maxReplicas) || s.maxReplicas < 1) inv('spec.maxReplicas', 'must be greater than 0');
    if ((s.minReplicas ?? 1) > s.maxReplicas) inv('spec.maxReplicas', 'must be greater than or equal to `minReplicas`');
    arr(s.metrics, 'spec.metrics');
    (s.metrics || []).forEach((m, i) => {
      const p = `spec.metrics[${i}]`;
      strict(m, ['type', 'resource', 'pods', 'object', 'external', 'containerResource'], p);
      if (m?.type !== 'Resource') return;
      strict(m.resource, ['name', 'target'], `${p}.resource`);
      strict(m.resource?.target, ['type', 'averageUtilization', 'averageValue', 'value'], `${p}.resource.target`);
      if (!m.resource?.name || !m.resource?.target?.type) inv(`${p}.resource`, 'Required value: name і target.type');
      if (m.resource.target.type === 'Utilization' && !Number.isInteger(m.resource.target.averageUtilization)) inv(`${p}.resource.target.averageUtilization`, 'must specify a positive target averageUtilization');
    });
    strict(s.behavior, ['scaleUp', 'scaleDown'], 'spec.behavior');
    ['scaleUp', 'scaleDown'].forEach((k) => {
      const b = s.behavior?.[k];
      if (!b) return;
      strict(b, ['stabilizationWindowSeconds', 'policies', 'selectPolicy', 'tolerance'], `spec.behavior.${k}`);
      if (b.stabilizationWindowSeconds !== undefined && !(b.stabilizationWindowSeconds >= 0 && b.stabilizationWindowSeconds <= 3600)) inv(`spec.behavior.${k}.stabilizationWindowSeconds`, 'must be between 0 and 3600');
    });
  };
  COLS.HorizontalPodAutoscaler = { head: ['NAME', 'REFERENCE', 'TARGETS', 'MINPODS', 'MAXPODS', 'REPLICAS'], row: (c, h) => { const now = c.hpaNow(h); return [h.metadata.name, `${h.spec.scaleTargetRef.kind}/${h.spec.scaleTargetRef.name}`, `cpu: ${now === null ? '<unknown>' : now + '%'}/${hpaCpu(h) ?? 80}%`, h.spec.minReplicas ?? 1, h.spec.maxReplicas, hpaTarget(c, h)?.spec.replicas ?? 0]; } };
  VERBS.autoscale = (cl, { pos, f, ns, targets, must }) => {
    const [[kind, name]] = targets(pos.slice(1));
    if (kind !== 'Deployment') die('error: у симуляторі autoscale працює лише з deployment');
    must(kind, name || die('error: resource name may not be empty'));
    if (!f('max')) die('error: required flag(s) "max" not set');
    const pct = parseInt(f('cpu') || f('cpu-percent') || '80', 10);
    cl.put({ apiVersion: 'autoscaling/v2', kind: 'HorizontalPodAutoscaler', metadata: { name: f('name') || name }, spec: { scaleTargetRef: { apiVersion: 'apps/v1', kind, name }, minReplicas: Number(f('min') || 1), maxReplicas: Number(f('max')), metrics: [{ type: 'Resource', resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: pct } } }] } }, 'create', ns);
    return `horizontalpodautoscaler.autoscaling/${f('name') || name} autoscaled`;
  };

  // ---------- CRD ----------

  const schemaOf = (cl, kind) => cl.raw('CustomResourceDefinition').find((c) => c.spec.names.kind === kind)?.spec.versions[0].schema.openAPIV3Schema;
  VALIDATE.CustomResourceDefinition = (o, { inv }) => { if (!o.spec?.group || !o.spec?.names?.kind || !o.spec?.versions?.length) inv('spec', 'Required value: group, names, versions'); };
  VALIDATE.Backup = (o, { inv, strict }, cl) => {
    const walk = (v, s, path) => {
      if (s.type === 'object') {
        if (typeof v !== 'object' || v === null || Array.isArray(v)) inv(path, `Invalid value: must be of type object`);
        strict(v, Object.keys(s.properties || {}), path);
        (s.required || []).forEach((k) => { if (v[k] === undefined || v[k] === null) inv(`${path}.${k}`, 'Required value'); });
        Object.entries(v).forEach(([k, x]) => walk(x, s.properties[k], `${path}.${k}`));
      } else if (s.type === 'integer' ? !Number.isInteger(v) : typeof v !== s.type) inv(path, `Invalid value: "${typeof v}": must be of type ${s.type}`);
    };
    walk(o.spec ?? null, schemaOf(cl, 'Backup').properties.spec, 'spec');
  };
  COLS.CustomResourceDefinition = { head: ['NAME', 'GROUP', 'KIND'], row: (c, o) => [o.metadata.name, o.spec.group, o.spec.names.kind] };
  const operatorUp = (c) => c.raw('Deployment').some((d) => d.metadata.name === 'backup-operator' && c.running(d) > 0);
  COLS.Backup = { head: ['NAME', 'SCHEDULE', 'COPIES', 'READY'], row: (c, o) => [o.metadata.name, o.spec.schedule, o.spec.retention?.copies ?? '', operatorUp(c) ? 'True' : 'Unknown'] };

  VERBS.explain = (cl, { pos, f }) => {
    const [res, ...path] = (pos[1] || die('error: You must specify the type of resource to explain')).split('.');
    const kind = Object.keys(KINDS).find((k) => k.toLowerCase() === res.toLowerCase() || KINDS[k][0] === res.toLowerCase() || KINDS[k][1].includes(res.toLowerCase()));
    let s = kind && KINDS[kind][4] ? schemaOf(cl, kind) : null;
    if (!s) return kind && !KINDS[kind][4] ? `KIND:     ${kind}\nVERSION:  ${KINDS[kind][3]}\n\nОписи вбудованих типів у симуляторі немає. Документація: https://kubernetes.io/docs/reference/kubernetes-api/` : die(`error: the server doesn't have a resource type "${res}"`);
    path.forEach((p) => { s = s.properties?.[p] || die(`error: field "${p}" does not exist`); });
    const [group, version] = KINDS[kind][3].split('/');
    const rows = (o, ind) => Object.entries(o.properties || {}).flatMap(([k, v]) => [`${ind}${k}\t<${v.type}>${(o.required || []).includes(k) ? ' -required-' : ''}`, ...(f('recursive') ? rows(v, ind + '  ') : [`${ind}  ${v.description || ''}`, ''])]);
    return [`GROUP:      ${group}`, `KIND:       ${kind}`, `VERSION:    ${version}`, '', ...(path.length ? [`FIELD: ${path[path.length - 1]} <${s.type}>`, ''] : []), 'DESCRIPTION:', `    ${s.description || ''}`, ...(s.properties ? ['', 'FIELDS:', ...rows(s, '  ')] : [])].join('\n').trimEnd();
  };
  VERBS['api-resources'] = (cl) => table([['NAME', 'SHORTNAMES', 'APIVERSION', 'NAMESPACED', 'KIND'], ...Object.entries(KINDS).filter(([, v]) => !v[4] || cl.w.objs[`CustomResourceDefinition//${v[4]}`]).map(([k, v]) => [v[0], v[1].join(','), v[3], String(v[2]), k])]);

  // ---------- crictl ----------

  /* host.containers(w) повертає [{ name, up, attempt, log }]. */
  COMMANDS.crictl = (sh, a, root) => {
    const list = sh.w.hosts[sh.host].containers?.(sh.w) || die('bash: crictl: на цьому хості нічого дивитися, зайди на ноду із завдання');
    if (!root) die('FATA[0000] validate service connection: permission denied (потрібен sudo)');
    const { pos } = parseArgs(a.map((x) => (x === '-a' ? '--all' : x)));
    const id = (c) => [...hash(c.name + c.attempt)].map((x) => (x.charCodeAt(0) % 16).toString(16)).join('') + '4e';
    if (pos[0] === 'ps') return table([['CONTAINER', 'STATE', 'NAME', 'ATTEMPT'], ...list.filter((c) => c.up || a.some((x) => ['-a', '--all'].includes(x))).map((c) => [id(c), c.up ? 'Running' : 'Exited', c.name, c.attempt])]);
    if (pos[0] === 'pods') return table([['STATE', 'NAME', 'NAMESPACE'], ...list.map((c) => ['Ready', `${c.name}-${sh.host}`, 'kube-system'])]);
    if (pos[0] === 'logs') { const c = list.find((x) => pos[1] && id(x).startsWith(pos[1])) || die(`FATA[0000] rpc error: code = NotFound desc = an error occurred when try to find container "${pos[1] || ''}": not found`); return c.log; }
    return die('у симуляторі є crictl ps -a, crictl pods, crictl logs <id>');
  };

  Object.assign(window.KubeSim, { cpu, tolerates, fitsLabels });
})();
