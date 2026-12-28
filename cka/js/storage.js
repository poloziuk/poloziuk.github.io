/* Доповнення до симулятора: статичні PersistentVolume, StorageClass, розширення PVC, sidecar-контейнери, annotate.
 *
 * PV з маніфестів лежать у world.objs, а томи динамічних класів kube.js обчислює сам. world.uids пам’ятає, який саме PVC прив’язано:
 * якщо PVC видалити, uid у claimRef більше ні з ким не збігається, і PV стає Released, як у справжньому кластері. */
(function () {
  const { Cluster, COLS, VERBS, VALIDATE, DESCRIBE, namespaced, full, clone, die, hash } = window.KubeSim;
  const UNIT = { '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40 };
  const bytes = (v) => { const m = String(v ?? '').match(/^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|k|M|G|T)?$/); return m ? m[1] * UNIT[m[2] || ''] : NaN; };
  const short = (modes) => (modes || []).map((m) => ({ ReadWriteOnce: 'RWO', ReadOnlyMany: 'ROX', ReadWriteMany: 'RWX', ReadWriteOncePod: 'RWOP' }[m] || m)).join(',');
  const STATIC = 'kubernetes.io/no-provisioner';
  const DEFAULT = 'storageclass.kubernetes.io/is-default-class';
  const P = Cluster.prototype;
  const claimKey = (r) => `PersistentVolumeClaim/${r.namespace}/${r.name}`;
  const pointsTo = (pv, pvc) => pv.spec.claimRef?.name === pvc.metadata.name && pv.spec.claimRef.namespace === pvc.metadata.namespace;

  // ---------- прив’язка PV до PVC ----------

  P.boundPV = function (pvc) {
    const uid = this.w.uids?.[claimKey(pvc.metadata)];
    return uid && this.raw('PersistentVolume').find((v) => pointsTo(v, pvc) && v.spec.claimRef.uid === uid);
  };
  P.bindVolumes = function () {
    const pvs = this.raw('PersistentVolume'), ids = this.w.uids = this.w.uids || {};
    Object.keys(ids).forEach((k) => { if (!this.w.objs[k]) delete ids[k]; });
    if (!pvs.length) return;
    this.raw('PersistentVolumeClaim').filter((c) => !this.boundPV(c)).forEach((pvc) => {
      const { namespace, name } = pvc.metadata, cls = this.scOf(pvc) ?? '', sc = this.w.objs[`StorageClass//${cls}`];
      const dynamic = sc && sc.provisioner !== STATIC, used = this.pods(namespace).some((p) => (p.spec.volumes || []).some((v) => v.persistentVolumeClaim?.claimName === name));
      if (sc?.volumeBindingMode === 'WaitForFirstConsumer' && !used) return;
      const fit = pvs.filter((v) => (v.spec.claimRef ? pointsTo(v, pvc) && !v.spec.claimRef.uid : !dynamic || pvc.spec.volumeName) && (!pvc.spec.volumeName || pvc.spec.volumeName === v.metadata.name) &&
        (v.spec.storageClassName ?? '') === cls && pvc.spec.accessModes.every((m) => v.spec.accessModes.includes(m)) && bytes(v.spec.capacity.storage) >= bytes(pvc.spec.resources.requests.storage));
      fit.sort((a, b) => !!b.spec.claimRef - !!a.spec.claimRef || bytes(a.spec.capacity.storage) - bytes(b.spec.capacity.storage)); // найменший, що підходить
      if (!fit.length) return;
      const uid = ids[claimKey(pvc.metadata)] = hash(name + Date.now() + Math.random());
      fit[0].spec.claimRef = { apiVersion: 'v1', kind: 'PersistentVolumeClaim', namespace, name, uid };
    });
  };
  const dynamicBound = P.pvcBound;
  P.pvcBound = function (pvc) {
    this.bindVolumes();
    if (this.boundPV(pvc)) return true;
    return !pvc.spec.volumeName && this.w.objs[`StorageClass//${this.scOf(pvc)}`]?.provisioner !== STATIC && dynamicBound.call(this, pvc);
  };
  const list = P.list;
  P.list = function (kind, ns) {
    if (kind !== 'PersistentVolume') return list.call(this, kind, ns);
    this.bindVolumes();
    const own = this.raw(kind);
    const made = list.call(this, kind, ns).filter((v) => !own.some((x) => x.metadata.name === v.metadata.name) && !this.boundPV({ metadata: v.spec.claimRef }));
    made.forEach((v) => { v.spec.persistentVolumeReclaimPolicy = this.w.objs[`StorageClass//${v.spec.storageClassName}`]?.reclaimPolicy || 'Delete'; });
    return [...own, ...made];
  };
  const pvStatus = (c, v) => {
    if (!c.w.objs[`PersistentVolume//${v.metadata.name}`]) return 'Bound';
    const r = v.spec.claimRef;
    if (!r?.uid) return 'Available';
    return c.w.uids?.[claimKey(r)] === r.uid ? 'Bound' : v.spec.persistentVolumeReclaimPolicy === 'Delete' ? 'Failed' : 'Released';
  };
  const observe = P.observe;
  P.observe = function () { this.bindVolumes(); return observe?.call(this); };

  const claim = (v) => (v.spec.claimRef ? `${v.spec.claimRef.namespace}/${v.spec.claimRef.name}` : '');
  COLS.PersistentVolume = { head: ['NAME', 'CAPACITY', 'ACCESS MODES', 'RECLAIM POLICY', 'STATUS', 'CLAIM', 'STORAGECLASS'], row: (c, v) => [v.metadata.name, v.spec.capacity.storage, short(v.spec.accessModes), v.spec.persistentVolumeReclaimPolicy, pvStatus(c, v), claim(v), v.spec.storageClassName || ''] };
  DESCRIBE.PersistentVolume = (c, v) => [`Status:       ${pvStatus(c, v)}`, `Claim:        ${claim(v)}`];
  COLS.PersistentVolumeClaim = {
    head: ['NAME', 'STATUS', 'VOLUME', 'CAPACITY', 'ACCESS MODES', 'STORAGECLASS', 'AGE'],
    row: (c, o) => {
      const v = c.pvcBound(o) && c.list('PersistentVolume').find((x) => pointsTo(x, o));
      return [o.metadata.name, v ? 'Bound' : 'Pending', v ? v.metadata.name : '', v ? v.spec.capacity.storage : '', v ? short(v.spec.accessModes) : '', c.scOf(o) || '', c.age(claimKey(o.metadata))];
    },
  };
  VALIDATE.PersistentVolume = (o, { inv, arr }) => {
    if (Number.isNaN(bytes(o.spec?.capacity?.storage))) inv('spec.capacity', 'Required value');
    arr(o.spec.accessModes, 'spec.accessModes');
    if (!o.spec.accessModes?.length) inv('spec.accessModes', 'Required value');
    if (!['hostPath', 'local', 'nfs', 'csi', 'iscsi', 'fc'].some((k) => o.spec[k])) inv('spec', 'Required value: must specify a volume type');
    o.spec.persistentVolumeReclaimPolicy = o.spec.persistentVolumeReclaimPolicy || 'Retain';
  };

  /* У PVC після створення можна лише збільшити розмір, і то якщо клас це дозволяє. */
  const sorted = (x) => JSON.stringify(x, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
  P.canResize = function (old, o) {
    const rest = ({ resources, ...s }) => sorted(s);
    if (rest(old.spec) !== rest(o.spec)) return false;
    const [a, b] = [old, o].map((x) => bytes(x.spec.resources.requests.storage));
    if (b < a) die(`The PersistentVolumeClaim "${o.metadata.name}" is invalid: spec.resources.requests.storage: Forbidden: field can not be less than status.capacity`);
    if (b > a && (this.boundPV(old) || !this.w.objs[`StorageClass//${old.spec.storageClassName}`]?.allowVolumeExpansion)) die(`Error from server (Forbidden): persistentvolumeclaims "${o.metadata.name}" is forbidden: only dynamically provisioned pvc can be resized and the storageclass that provisions the pvc must support resize`);
    return true;
  };

  // ---------- StorageClass ----------

  VALIDATE.StorageClass = (o, { inv, strict }, cl) => {
    strict(o, ['apiVersion', 'kind', 'metadata', 'provisioner', 'parameters', 'reclaimPolicy', 'volumeBindingMode', 'allowVolumeExpansion', 'mountOptions', 'allowedTopologies'], '');
    if (!o.provisioner) inv('provisioner', 'Required value');
    o.reclaimPolicy = o.reclaimPolicy || 'Delete';
    o.volumeBindingMode = o.volumeBindingMode || 'Immediate';
    if (!['Delete', 'Retain'].includes(o.reclaimPolicy)) inv('reclaimPolicy', `Unsupported value: "${o.reclaimPolicy}": supported values: "Delete", "Retain"`);
    if (!['Immediate', 'WaitForFirstConsumer'].includes(o.volumeBindingMode)) inv('volumeBindingMode', `Unsupported value: "${o.volumeBindingMode}": supported values: "Immediate", "WaitForFirstConsumer"`);
    if (o.allowVolumeExpansion !== undefined && typeof o.allowVolumeExpansion !== 'boolean') inv('allowVolumeExpansion', 'має бути true або false без лапок');
    const old = cl.w.objs[`StorageClass//${o.metadata.name}`];
    if (old) ['provisioner', 'reclaimPolicy', 'volumeBindingMode'].forEach((k) => { if (old[k] !== o[k]) inv(k, 'Forbidden: updates to this field are forbidden. Видали клас і створи заново.'); });
  };
  COLS.StorageClass = { head: ['NAME', 'PROVISIONER', 'RECLAIMPOLICY', 'VOLUMEBINDINGMODE', 'ALLOWVOLUMEEXPANSION', 'AGE'], row: (c, o) => [o.metadata.name + (o.metadata.annotations?.[DEFAULT] === 'true' ? ' (default)' : ''), o.provisioner, o.reclaimPolicy, o.volumeBindingMode, String(!!o.allowVolumeExpansion), c.age(`StorageClass//${o.metadata.name}`)] };

  VERBS.annotate = (cl, { pos, f, ns, targets, must }) => {
    const args = pos.slice(1), n = args[0]?.includes('/') ? 1 : 2, changes = args.slice(n);
    const [[kind, name]] = targets(args.slice(0, n));
    if (!name || !changes.length) die('error: формат: kubectl annotate <тип> <ім’я> ключ=значення (мінус у кінці ключа видаляє анотацію)');
    const o = clone(must(kind, name));
    if (o._owned) die('error: цим подом керує Deployment');
    delete o._age;
    const notes = o.metadata.annotations = { ...o.metadata.annotations };
    changes.forEach((x) => {
      const [, k, v] = x.match(/^([^=]+)=([\s\S]*)$/) || [];
      if (!k) { if (!x.endsWith('-')) die(`error: invalid annotation spec: ${x}`); delete notes[x.slice(0, -1)]; return; }
      if (notes[k] !== undefined && notes[k] !== v && !f('overwrite')) die(`error: --overwrite is false but found the following declared annotation(s): '${k}' already has a value (${notes[k]})`);
      notes[k] = v;
    });
    if (!Object.keys(notes).length) delete o.metadata.annotations;
    cl.put(o, 'apply', namespaced(kind) ? ns : undefined);
    return `${full(kind)}/${name} annotated`;
  };

  // ---------- init-контейнер, який ніколи не завершиться ----------

  const status = P.podStatus;
  P.podStatus = function (p) {
    const s = status.call(this, p);
    const init = p.spec.initContainers || [], stuck = init.findIndex((c) => c.restartPolicy !== 'Always' && /\btail\b.*\s-\w*[fF]/.test([...(c.command || []), ...(c.args || [])].join(' ')));
    return s[0] === 'Running' && stuck >= 0 ? [`Init:${stuck}/${init.length}`, `init-контейнер ${init[stuck].name} ще працює, основні контейнери чекають на його завершення`] : s;
  };

  window.KubeSim.bytes = bytes;
})();
