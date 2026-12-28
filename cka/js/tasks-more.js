/* Завдання CKA Practice, друга частина: API-сервер, CRD, звільнення ноди, ConfigMap і Secret, проби, планування, HPA, пріоритети. Умови власні. */
(function () {
  const { ns, node, pod, svc, world } = window.CKA_LIB;
  const { cpu, decode64 } = window.KubeSim;
  const deploy = (name, namespace, replicas, spec) => ({ apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name, namespace, labels: { app: name } }, spec: { replicas, selector: { matchLabels: { app: name } }, template: { metadata: { labels: { app: name } }, spec } } });
  const withCpu = (n, value) => ({ ...n, status: { ...n.status, allocatable: { cpu: value } } });
  const labeled = (n, labels, taints) => ({ ...n, metadata: { ...n.metadata, labels: { ...n.metadata.labels, ...labels } }, ...(taints ? { spec: { taints } } : {}) });
  const cpNode = () => withCpu(labeled(node('cp-1', true), {}, [{ key: 'node-role.kubernetes.io/control-plane', effect: 'NoSchedule' }]), '4');

  // ---------- API-сервер ----------
  const MANIFEST = '/etc/kubernetes/manifests/kube-apiserver.yaml';
  const PKI = '/etc/kubernetes/pki/';
  const FLAGS = [
    '--advertise-address=192.168.10.11', '--authorization-mode=Node,RBAC', `--client-ca-file=${PKI}ca.crt`, '--enable-admission-plugins=NodeRestriction',
    `--etcd-cafile=${PKI}etcd/ca.crt`, `--etcd-certfile=${PKI}apiserver-etcd-client.crt`, `--etcd-keyfile=${PKI}apiserver-etcd-client.key`, '--etcd-servers=https://127.0.0.1:2379',
    '--secure-port=6443', '--service-cluster-ip-range=10.96.0.0/12', `--tls-cert-file=${PKI}apiserver.crt`, `--tls-private-key-file=${PKI}apiserver.key`,
  ];
  const BROKEN = FLAGS.map((f) => f.replace('apiserver.key', 'api-server.key').replace(':2379', ':2397'));
  const manifest = (flags) => ['apiVersion: v1', 'kind: Pod', 'metadata:', '  name: kube-apiserver', '  namespace: kube-system', '  labels:', '    component: kube-apiserver', 'spec:', '  hostNetwork: true', '  containers:', '  - name: kube-apiserver', '    image: registry.k8s.io/kube-apiserver:v1.37.0', '    command:', '    - kube-apiserver', ...flags.map((f) => `    - ${f}`), ''].join('\n');
  /* Повертає { flags } або { bad } (kubelet не може прочитати маніфест). */
  function readManifest(files) {
    if (files[MANIFEST] === undefined) return { bad: 'маніфесту kube-apiserver.yaml немає в теці' };
    try {
      const c = window.MiniYaml.parseAll(files[MANIFEST])[0].spec.containers[0];
      const flags = [...(c.command || []), ...(c.args || [])];
      if (flags[0] !== 'kube-apiserver') return { bad: 'у контейнері немає команди kube-apiserver' };
      return { flags: flags.slice(1).map(String) };
    } catch (e) { return { bad: e.message }; }
  }
  function apiDown(w) {
    const files = w.hosts['cp-1'].files, m = readManifest(files);
    if (m.bad) return { yaml: m.bad };
    for (const f of m.flags) {
      const [name, v = ''] = f.split(/=(.*)/);
      if (!FLAGS.some((x) => x.startsWith(name + '='))) return { log: `Error: unknown flag: ${name}` };
      if (v.startsWith(PKI) && files[v] === undefined) return { log: `E run.go:72] "command failed" err="open ${v}: no such file or directory"` };
    }
    const etcd = m.flags.find((f) => f.startsWith('--etcd-servers='))?.split('=')[1];
    if (etcd !== 'https://127.0.0.1:2379') return { log: `W clientconn.go] grpc: addrConn.createTransport failed to connect to {Addr: "${(etcd || 'не вказано').replace('https://', '')}"}. Err: connection error: desc = "transport: Error while dialing: dial tcp ${(etcd || '').replace('https://', '')}: connect: connection refused"\nF instance.go] Error creating leases: error creating storage factory: context deadline exceeded` };
    const lost = FLAGS.find((f) => !m.flags.includes(f));
    if (lost && !/advertise|admission|authorization/.test(lost)) return { log: `E run.go:72] "command failed" err="${lost.split('=')[0]}: значення відсутнє або неправильне"` };
    return null;
  }

  // ---------- CRD ----------
  const str = (description) => ({ type: 'string', description });
  const crd = (plural, group, kind, spec) => ({
    apiVersion: 'apiextensions.k8s.io/v1', kind: 'CustomResourceDefinition', metadata: { name: `${plural}.${group}` },
    spec: { group, scope: 'Namespaced', names: { plural, singular: kind.toLowerCase(), kind }, versions: [{ name: 'v1', served: true, storage: true, schema: { openAPIV3Schema: { type: 'object', description: `${kind}: ресурс лабораторії`, properties: { spec } } } }] },
  });
  const BACKUP_CRD = crd('backups', 'ops.lab.example', 'Backup', {
    type: 'object', description: 'Що, коли і як довго зберігати.', required: ['schedule', 'source'],
    properties: {
      schedule: str('Розклад у форматі cron, наприклад «30 4 * * 1».'),
      source: { type: 'object', description: 'Звідки брати дані.', required: ['claimName'], properties: { claimName: str('Імʼя PVC у цьому ж namespace.') } },
      retention: { type: 'object', description: 'Скільки копій зберігати.', properties: { copies: { type: 'integer', description: 'Кількість останніх копій. Старіші видаляються.' } } },
    },
  });
  const { dump } = window.MiniYaml;
  const OP = '/home/candidate/backup-operator/';

  const add = [
    {
      after: 'upgrade', id: 'drain', weight: 4, domain: 'Cluster Architecture', title: 'Нода йде на ремонт', host: 'lab-drain', minutes: 7,
      text: [
        'На <code>worker-1</code> мінятимуть диск. Звільни ноду від подів і залиш її закритою для нових. Поди DaemonSet можуть лишитися.',
        'На ній працює кошик магазину: Deployment <code>cart</code> у namespace <code>shop</code>. Увесь час мають працювати щонайменше <code>2</code> його поди, за цим стежить PodDisruptionBudget <code>cart</code>.',
        'PodDisruptionBudget не змінюй і не видаляй. У томі <code>emptyDir</code> лежить лише кеш, його можна втратити.',
      ],
      world: () => {
        const proxy = (id, on) => { const p = pod(`kube-proxy-${id}`, 'kube-system', { 'k8s-app': 'kube-proxy' }, 'registry.k8s.io/kube-proxy:v1.37.0'); p.metadata.ownerReferences = [{ apiVersion: 'apps/v1', kind: 'DaemonSet', name: 'kube-proxy' }]; p.spec.nodeName = on; return p; };
        return world('lab-drain', [
          ns('shop'), proxy('4tq8z', 'cp-1'), proxy('h2c7n', 'worker-1'), proxy('w9k5d', 'worker-2'),
          deploy('cart', 'shop', 2, { containers: [{ name: 'cart', image: 'nginx:1.29', resources: { requests: { cpu: '500m' } }, volumeMounts: [{ name: 'cache', mountPath: '/var/cache/cart' }] }], volumes: [{ name: 'cache', emptyDir: {} }] }),
          { apiVersion: 'policy/v1', kind: 'PodDisruptionBudget', metadata: { name: 'cart', namespace: 'shop' }, spec: { minAvailable: 2, selector: { matchLabels: { app: 'cart' } } } },
        ], { sched: true, bound: {}, nodes: [cpNode(), withCpu(node('worker-1'), '4'), withCpu(node('worker-2'), '4')] });
      },
      check(c) {
        const d = c.w.objs['Deployment/shop/cart'], b = c.w.objs['PodDisruptionBudget/shop/cart'];
        const empty = c.onNode('worker-1').every((p) => p.metadata.ownerReferences?.[0].kind === 'DaemonSet');
        const up = d ? c.running(d) : 0;
        return [
          [!!c.w.objs['Node//worker-1'].spec?.unschedulable, 'worker-1 закрита для нових подів'],
          [empty && up >= 2, 'На worker-1 лишилися тільки поди DaemonSet, а cart працює на іншій ноді'],
          [empty && up >= 2 && !c.w.born['Deployment/shop/cart'] && (c.w.low?.['shop/cart'] ?? 2) >= 2, 'Увесь час працювало щонайменше 2 поди cart (якщо ні, почни завдання заново)'],
          [empty && b?.spec.minAvailable === 2 && !c.w.born['PodDisruptionBudget/shop/cart'] && JSON.stringify(b.spec.selector) === '{"matchLabels":{"app":"cart"}}', 'PodDisruptionBudget не змінено'],
        ];
      },
      hint: 'Подивись на <code>ALLOWED DISRUPTIONS</code> у <code>k get pdb -n shop</code>. Нуль означає, що жоден под зараз не можна виселити. Бюджет вимагає 2 робочі поди, а скільки їх усього? Потрібні прапорці <code>drain</code> підкаже сам у повідомленні про помилку.',
      solution: 'ssh lab-drain\nk get pods -A -o wide\nk get pdb -n shop\nk scale deploy cart --replicas=3 -n shop\nk get pdb -n shop\nk drain worker-1 --ignore-daemonsets --delete-emptydir-data\nk get pods -n shop -o wide\nk get nodes',
      why: '<code>drain</code> не видаляє поди напряму, а просить їх виселити, і PodDisruptionBudget може відмовити. Коли реплік рівно стільки, скільки вимагає <code>minAvailable</code>, дозволених виселень нуль, і <code>drain</code> чекатиме без кінця. Третя репліка дає запас. <code>--disable-eviction</code> і ручне видалення подів обходять бюджет, тому сервіс міг би просісти. Після ремонту ноду повертає <code>k uncordon worker-1</code>.',
    },
    {
      after: 'dns', id: 'apiserver', weight: 7, domain: 'Troubleshooting', title: 'API-сервер мовчить', host: 'lab-api', minutes: 10,
      text: [
        'Після ручних змін на control plane ноді <code>cp-1</code> перестав працювати API-сервер: будь-яка команда kubectl на <code>lab-api</code> дає <code>connection refused</code>.',
        'Знайди причини і поверни API-сервер до роботи. Решту його параметрів не змінюй.',
        'На ноду можна зайти з базового хоста: <code>ssh cp-1</code>. Причин може бути більше ніж одна.',
      ],
      world: () => {
        const files = { [MANIFEST]: manifest(BROKEN), '/etc/kubernetes/manifests/etcd.yaml': 'apiVersion: v1\nkind: Pod\nmetadata:\n  name: etcd\n  namespace: kube-system\nspec:\n  containers:\n  - name: etcd\n    image: registry.k8s.io/etcd:3.7.0-0\n    command:\n    - etcd\n    - --listen-client-urls=https://127.0.0.1:2379,https://192.168.10.11:2379\n' };
        ['ca.crt', 'ca.key', 'apiserver.crt', 'apiserver.key', 'apiserver-etcd-client.crt', 'apiserver-etcd-client.key', 'etcd/ca.crt'].forEach((f) => { files[PKI + f] = '(тут був би сертифікат або ключ)\n'; });
        const w = world('lab-api', ['kube-apiserver', 'etcd', 'kube-scheduler', 'kube-controller-manager'].map((n) => { const p = pod(`${n}-cp-1`, 'kube-system', { component: n }, `registry.k8s.io/${n}`); p.spec.nodeName = 'cp-1'; return p; }), {
          apiDown,
          hosts: { 'cp-1': {
            files,
            services: { containerd: { active: true, enabled: true }, kubelet: { active: true, enabled: true, log: ['kubelet[812]: Started kubelet.'], live: (x) => { const d = apiDown(x); return !d ? ['kubelet[812]: "Pod startup" pod="kube-system/kube-apiserver-cp-1" running'] : d.yaml ? [`kubelet[812]: "Could not process manifest file" path="${MANIFEST}" err="${d.yaml}"`] : ['kubelet[812]: "Error syncing pod, skipping" err="CrashLoopBackOff: back-off 5m0s restarting failed container=kube-apiserver pod=kube-apiserver-cp-1"']; } } },
            containers: (x) => { const d = apiDown(x); return [...(d?.yaml ? [] : [{ name: 'kube-apiserver', up: !d, attempt: 17, log: d ? d.log : 'I server.go] Serving securely on [::]:6443' }]), { name: 'etcd', up: true, attempt: 0, log: 'serving client traffic securely on 127.0.0.1:2379' }, { name: 'kube-scheduler', up: true, attempt: 3, log: 'E leaderelection.go] error retrieving resource lock: connection refused' }, { name: 'kube-controller-manager', up: true, attempt: 3, log: 'E leaderelection.go] error retrieving resource lock: connection refused' }]; },
          } },
        });
        const log = '/var/log/containers/kube-apiserver-cp-1.log';
        Object.defineProperty(files, log, { enumerable: true, configurable: true, get: () => (w.hosts['cp-1'].containers(w).find((c) => c.name === 'kube-apiserver')?.log || '') + '\n', set: () => {} });
        return w;
      },
      check(c) {
        const w = c.w, m = readManifest(w.hosts['cp-1'].files).flags || [], down = apiDown(w);
        return [
          [m.includes(`--tls-private-key-file=${PKI}apiserver.key`), 'API-сервер бере правильний файл ключа'],
          [m.includes('--etcd-servers=https://127.0.0.1:2379'), 'API-сервер підключається до etcd на правильному порту'],
          [!down, 'kubectl знову працює'],
          [!down && FLAGS.every((f) => m.includes(f)), 'Решту параметрів не змінено'],
        ];
      },
      hint: 'Без API <code>kubectl logs</code> не допоможе. На ноді від root: <code>crictl ps -a</code>, потім <code>crictl logs &lt;id&gt;</code> або файл у <code>/var/log/containers</code>. Маніфест лежить у <code>/etc/kubernetes/manifests</code>, kubelet сам перечитує його після збереження.',
      solution: `ssh cp-1\nsudo -i\ncrictl ps -a\ncat /var/log/containers/kube-apiserver-cp-1.log\nls ${PKI}\nsed -i 's/api-server.key/apiserver.key/' ${MANIFEST}\ncat /var/log/containers/kube-apiserver-cp-1.log\ngrep listen-client /etc/kubernetes/manifests/etcd.yaml\nsed -i 's/2397/2379/' ${MANIFEST}\ncrictl ps\nexit\nexit\n\nssh lab-api\nk get pods -n kube-system`,
      why: 'У маніфесті було дві описки: неправильна назва файлу ключа і переставлені цифри в порту etcd (<code>2397</code> замість <code>2379</code>). Другу видно лише після виправлення першої, тому після кожної зміни перечитуй лог. На справжньому кластері kubelet підхоплює новий маніфест не миттєво, зачекай до хвилини.',
    },
    {
      after: 'kustomize', id: 'crd', weight: 4, domain: 'Cluster Architecture', title: 'Оператор резервних копій', host: 'lab-crd', minutes: 7,
      text: [
        'У теці <code>/home/candidate/backup-operator</code> лежать маніфести оператора: CRD і Deployment.',
        '1. Встанови CRD та оператор.',
        '2. Запиши назви всіх CRD групи <code>ops.lab.example</code> у файл <code>/home/candidate/crds.txt</code>.',
        '3. У namespace <code>data</code> створи ресурс <code>Backup</code> з іменем <code>nightly</code>: щодня о <code>02:00</code>, джерело PVC <code>db</code>, зберігати <code>7</code> копій.',
        'Назви полів знайди через <code>kubectl explain</code>.',
      ],
      world: () => world('lab-crd', [ns('data'), crd('certs', 'tls.lab.example', 'Cert', { type: 'object', properties: {} })], { hosts: { 'lab-crd': { files: {
        [`${OP}crd.yaml`]: dump(BACKUP_CRD) + '\n',
        [`${OP}operator.yaml`]: [ns('ops'), { apiVersion: 'v1', kind: 'ServiceAccount', metadata: { name: 'backup-operator', namespace: 'ops' } }, deploy('backup-operator', 'ops', 1, { serviceAccountName: 'backup-operator', containers: [{ name: 'operator', image: 'registry.lab.example/backup-operator:1.4' }] })].map((o) => dump(o)).join('\n---\n') + '\n',
      } } } }),
      check(c) {
        const d = c.w.objs['Deployment/ops/backup-operator'], b = c.w.objs['Backup/data/nightly'];
        const list = (c.w.hosts['lab-crd'].files['/home/candidate/crds.txt'] || '');
        return [
          [!!c.w.objs['CustomResourceDefinition//backups.ops.lab.example'], 'CRD backups.ops.lab.example встановлено'],
          [!!d && c.running(d) > 0, 'Оператор працює в namespace ops'],
          [list.includes('backups.ops.lab.example') && !list.includes('tls.lab.example'), 'У crds.txt лише CRD потрібної групи'],
          [!!b && b.spec.schedule.trim().split(/\s+/).join(' ') === '0 2 * * *' && b.spec.source.claimName === 'db', 'Backup nightly: щодня о 02:00, джерело db'],
          [b?.spec.retention?.copies === 7, 'Зберігається 7 копій'],
        ];
      },
      hint: 'Спершу CRD, потім усе інше: <code>k apply -f backup-operator/</code> бере файли за алфавітом. Усі поля одразу: <code>k explain backup.spec --recursive</code>. Версію API видно в <code>k api-resources | grep backup</code>.',
      solution: 'ssh lab-crd\nls backup-operator\nk apply -f backup-operator/\nk get pods -n ops\nk get crd | grep ops.lab.example > /home/candidate/crds.txt\nk api-resources | grep backup\nk explain backup.spec --recursive\nvim nightly.yaml\n\n# вміст nightly.yaml:\napiVersion: ops.lab.example/v1\nkind: Backup\nmetadata:\n  name: nightly\n  namespace: data\nspec:\n  schedule: "0 2 * * *"\n  source:\n    claimName: db\n  retention:\n    copies: 7\n\n# далі в терміналі:\nk apply -f nightly.yaml\nk get backups -n data',
      why: 'CRD додає в API новий тип, а оператор стежить за ресурсами цього типу і виконує роботу. Незнайомий тип не страшний: <code>api-resources</code> каже групу й версію, <code>explain</code> каже поля. У cron першими йдуть хвилини: <code>0 2 * * *</code>.',
    },
    {
      after: 'rollout', id: 'schedule', weight: 2, domain: 'Workloads & Scheduling', title: 'Поди в черзі', host: 'lab-sched', minutes: 8,
      text: [
        'Поди Deployment <code>render</code> у namespace <code>media</code> застрягли у <code>Pending</code>.',
        'Вони мають працювати на ноді зі швидким диском, тобто з міткою <code>disk=ssd</code>. Ця нода закрита taint-ом саме для таких задач.',
        'Виправ Deployment, щоб обидва поди запустилися на цій ноді. Кожному контейнеру вистачить requests CPU <code>500m</code>. Мітки й taint-и нод не змінюй.',
      ],
      world: () => world('lab-sched', [ns('media'), deploy('render', 'media', 2, { nodeSelector: { disk: 'sdd' }, containers: [{ name: 'render', image: 'busybox:1.37', resources: { requests: { cpu: '6' } } }] })], {
        sched: true, nodes: [cpNode(), withCpu(labeled(node('worker-1'), { disk: 'hdd' }), '4'), withCpu(labeled(node('worker-2'), { disk: 'ssd' }, [{ key: 'dedicated', value: 'render', effect: 'NoSchedule' }]), '4')],
      }),
      check(c) {
        const d = c.w.objs['Deployment/media/render'];
        const up = c.pods('media').filter((p) => p.metadata.labels.app === 'render' && c.podStatus(p)[0] === 'Running');
        const n = c.w.objs['Node//worker-2'], ct = d?.spec.template.spec.containers[0];
        const ok = up.length === 2 && d.spec.replicas === 2;
        return [
          [ok, 'Обидва поди render працюють'],
          [ok && up.every((p) => c.nodeFor(p) === 'worker-2'), 'Вони на ноді з міткою disk=ssd'],
          [cpu(ct?.resources?.requests?.cpu) === 0.5, 'requests CPU: 500m'],
          [ok && n.metadata.labels.disk === 'ssd' && c.w.objs['Node//worker-1'].metadata.labels.disk === 'hdd' && (n.spec?.taints || []).some((t) => t.key === 'dedicated' && t.value === 'render' && t.effect === 'NoSchedule') && !n.spec.unschedulable, 'Мітки й taint-и нод на місці'],
        ];
      },
      hint: 'Подія <code>FailedScheduling</code> у <code>k describe pod</code> пояснює, чому не підійшла кожна нода. Порівняй її з <code>k get nodes --show-labels</code> і <code>k describe node worker-2</code>. Правити зручно через <code>k edit deploy render -n media</code>.',
      solution: 'ssh lab-sched\nk get events -n media\nk get nodes --show-labels\nk describe node worker-2\nk get deploy render -n media -o yaml > render.yaml\nvim render.yaml\n\n# вміст render.yaml:\napiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: render\n  namespace: media\n  labels:\n    app: render\nspec:\n  replicas: 2\n  selector:\n    matchLabels:\n      app: render\n  template:\n    metadata:\n      labels:\n        app: render\n    spec:\n      nodeSelector:\n        disk: ssd\n      tolerations:\n      - key: dedicated\n        operator: Equal\n        value: render\n        effect: NoSchedule\n      containers:\n      - name: render\n        image: busybox:1.37\n        resources:\n          requests:\n            cpu: 500m\n\n# далі в терміналі:\nk apply -f render.yaml\nk get pods -n media -o wide',
      why: 'Причин три: описка <code>sdd</code> у nodeSelector, немає toleration до taint-а і завеликий request CPU. Toleration лише дозволяє поду жити на закритій ноді, а веде його туди <code>nodeSelector</code>. Тому потрібні обидва.',
    },
    {
      after: 'rollout', id: 'config', weight: 3, domain: 'Workloads & Scheduling', title: 'Налаштування окремо від образу', host: 'lab-config', minutes: 8,
      text: [
        'Deployment <code>storefront</code> у namespace <code>shop</code> бере змінні середовища з ConfigMap <code>shop-config</code>.',
        '1. Зміни в цьому ConfigMap <code>LOG_LEVEL</code> на <code>warn</code>. Працюючі поди мають бачити нове значення.',
        '2. Створи Secret <code>shop-db</code> із ключами <code>username</code> = <code>shop_app</code> і <code>password</code> = <code>kavun-2027</code>.',
        '3. Передай контейнеру <code>username</code> з цього Secret як змінну <code>DB_USER</code>, а сам Secret змонтуй лише для читання в <code>/etc/creds</code>.',
      ],
      world: () => world('lab-config', [
        ns('shop'), { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'shop-config', namespace: 'shop' }, data: { MODE: 'prod', LOG_LEVEL: 'debug' } },
        deploy('storefront', 'shop', 2, { containers: [{ name: 'storefront', image: 'nginx:1.29', envFrom: [{ configMapRef: { name: 'shop-config' } }] }] }),
      ], { sched: true, bound: {}, nodes: [cpNode(), withCpu(node('worker-1'), '4'), withCpu(node('worker-2'), '4')] }),
      check(c) {
        const s = c.w.objs['Secret/shop/shop-db'], cm = c.w.objs['ConfigMap/shop/shop-config'], d = c.w.objs['Deployment/shop/storefront'];
        const val = (k) => (s?.data?.[k] === undefined ? null : decode64(s.data[k]));
        const pods = d ? c.pods('shop').filter((p) => p.metadata.labels.app === 'storefront' && c.ready(p)) : [];
        const up = pods.length >= 2, ct = d?.spec.template.spec.containers[0];
        const mount = (ct?.volumeMounts || []).find((m) => m.mountPath.replace(/\/$/, '') === '/etc/creds');
        return [
          [cm?.data?.LOG_LEVEL === 'warn' && cm.data.MODE === 'prod', 'ConfigMap shop-config: LOG_LEVEL=warn, MODE не змінився'],
          [up && pods.every((p) => c.envOf(p).env[0].LOG_LEVEL === 'warn'), 'Працюючі поди бачать LOG_LEVEL=warn'],
          [val('username') === 'shop_app' && val('password') === 'kavun-2027', 'Secret shop-db містить правильні username і password'],
          [up && (ct.env || []).some((e) => e.name === 'DB_USER' && e.valueFrom?.secretKeyRef?.name === 'shop-db') && pods.every((p) => c.envOf(p).env[0].DB_USER === 'shop_app'), 'Змінна DB_USER береться із Secret'],
          [up && !!mount?.readOnly && pods.every((p) => c.mounted(p)['/etc/creds/password'] === 'kavun-2027'), 'Secret змонтовано в /etc/creds лише для читання'],
        ];
      },
      hint: 'Secret створює одна команда: <code>k create secret generic … --from-literal=…</code>. Для змінної потрібен <code>valueFrom.secretKeyRef</code>, для файлів <code>volumes</code> і <code>volumeMounts</code>. Що насправді бачить контейнер, покаже <code>k exec -n shop deploy/storefront -- env</code>. Змінна стара, хоч ConfigMap новий? Згадай, коли под читає змінні.',
      solution: 'ssh lab-config\nk get cm shop-config -n shop -o yaml\nk patch cm shop-config -n shop -p \'{"data":{"LOG_LEVEL":"warn"}}\'\nk create secret generic shop-db -n shop --from-literal=username=shop_app --from-literal=password=kavun-2027\nk get deploy storefront -n shop -o yaml > storefront.yaml\nvim storefront.yaml\n\n# вміст storefront.yaml:\napiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: storefront\n  namespace: shop\n  labels:\n    app: storefront\nspec:\n  replicas: 2\n  selector:\n    matchLabels:\n      app: storefront\n  template:\n    metadata:\n      labels:\n        app: storefront\n    spec:\n      containers:\n      - name: storefront\n        image: nginx:1.29\n        envFrom:\n        - configMapRef:\n            name: shop-config\n        env:\n        - name: DB_USER\n          valueFrom:\n            secretKeyRef:\n              name: shop-db\n              key: username\n        volumeMounts:\n        - name: creds\n          mountPath: /etc/creds\n          readOnly: true\n      volumes:\n      - name: creds\n        secret:\n          secretName: shop-db\n\n# далі в терміналі:\nk apply -f storefront.yaml\nk rollout status deploy/storefront -n shop\nk exec -n shop deploy/storefront -- env\nk exec -n shop deploy/storefront -- cat /etc/creds/password',
      why: 'Змінні середовища контейнер читає лише під час старту. Тут поди перезапустив <code>apply</code>, бо змінився їхній шаблон. Якщо ConfigMap змінити вже після цього, потрібен <code>k rollout restart deploy/storefront -n shop</code>. Файли з тому оновлюються без перезапуску, крім змонтованих через <code>subPath</code>. І ще дрібниця: у томі пишуть <code>secretName</code>, а в <code>secretKeyRef</code> просто <code>name</code>.',
    },
    {
      after: 'config', id: 'probes', weight: 3, domain: 'Workloads & Scheduling', title: 'Каталог не встигає прокинутись', host: 'lab-probes', minutes: 8,
      text: [
        'Поди Deployment <code>catalog</code> у namespace <code>shop</code> перезапускаються по колу. Застосунок справний, але завантажує дані й стартує приблизно <code>70</code> секунд.',
        'Він слухає порт <code>8080</code>: <code>/healthz</code> відповідає, коли процес живий, <code>/ready</code> відповідає, коли можна приймати запити.',
        '1. Додай startupProbe на <code>/healthz</code>: перевірка кожні <code>5</code> секунд, на старт дай щонайменше <code>120</code> секунд.',
        '2. Додай readinessProbe на <code>/ready</code>: перевірка кожні <code>10</code> секунд.',
        '3. Наявну livenessProbe не змінюй. Сервіс <code>catalog</code> має отримати адреси обох подів.',
      ],
      world: () => world('lab-probes', [
        ns('shop'), svc('catalog', 'shop', { app: 'catalog' }, 8080),
        deploy('catalog', 'shop', 2, { containers: [{ name: 'catalog', image: 'registry.lab.example/catalog:2.4', ports: [{ name: 'http', containerPort: 8080 }], livenessProbe: { httpGet: { path: '/healthz', port: 8080 }, initialDelaySeconds: 5, periodSeconds: 5, failureThreshold: 3 } }] }),
      ], { apps: { 'registry.lab.example/catalog:2.4': { name: 'catalog', port: 8080, start: 70, paths: { '/healthz': 200, '/ready': 200 } } } }),
      check(c) {
        const d = c.w.objs['Deployment/shop/catalog'], s = c.w.objs['Service/shop/catalog'], ct = d?.spec.template.spec.containers[0];
        const get = (p, path) => p?.httpGet?.path === path && (p.httpGet.port === 8080 || (ct.ports || []).some((x) => x.name === p.httpGet.port && x.containerPort === 8080));
        const { startupProbe: st, readinessProbe: r, livenessProbe: l } = ct || {};
        return [
          [get(st, '/healthz') && st.periodSeconds === 5 && 5 * (st.failureThreshold ?? 3) >= 120, 'startupProbe на /healthz: кожні 5 секунд, щонайменше 120 секунд на старт'],
          [get(r, '/ready') && (r.periodSeconds ?? 10) === 10, 'readinessProbe на /ready: кожні 10 секунд'],
          [!!st && get(l, '/healthz') && l.initialDelaySeconds === 5 && l.periodSeconds === 5 && l.failureThreshold === 3, 'livenessProbe не змінено'],
          [ct?.image === 'registry.lab.example/catalog:2.4' && d.spec.replicas === 2 && c.running(d) === 2 && !!s && c.endpoints(s).length === 2, 'Обидва поди Ready, сервіс має їхні адреси'],
        ];
      },
      hint: 'Причину перезапусків видно в подіях: <code>k describe pod -n shop -l app=catalog</code>. Порахуй, скільки часу дає нинішня livenessProbe: <code>initialDelaySeconds + periodSeconds × failureThreshold</code>. Доки startupProbe не пройде, решта проб чекають. Її запас це <code>periodSeconds × failureThreshold</code>.',
      solution: 'ssh lab-probes\nk get pods -n shop\nk describe pod -n shop -l app=catalog\nk get deploy catalog -n shop -o yaml > catalog.yaml\nvim catalog.yaml\n\n# вміст catalog.yaml:\napiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: catalog\n  namespace: shop\n  labels:\n    app: catalog\nspec:\n  replicas: 2\n  selector:\n    matchLabels:\n      app: catalog\n  template:\n    metadata:\n      labels:\n        app: catalog\n    spec:\n      containers:\n      - name: catalog\n        image: registry.lab.example/catalog:2.4\n        ports:\n        - name: http\n          containerPort: 8080\n        startupProbe:\n          httpGet:\n            path: /healthz\n            port: 8080\n          periodSeconds: 5\n          failureThreshold: 24\n        readinessProbe:\n          httpGet:\n            path: /ready\n            port: 8080\n          periodSeconds: 10\n        livenessProbe:\n          httpGet:\n            path: /healthz\n            port: 8080\n          initialDelaySeconds: 5\n          periodSeconds: 5\n          failureThreshold: 3\n\n# далі в терміналі:\nk apply -f catalog.yaml\nk get pods -n shop\nk get endpointslices -n shop',
      why: 'Стара livenessProbe давала на старт близько 20 секунд, а потрібно 70, тому kubelet убивав справний контейнер. startupProbe дає час лише на запуск, а після нього liveness і далі швидко помічає зависання. Якби натомість збільшити <code>initialDelaySeconds</code>, довелося б вгадувати найдовший старт. Симулятор не чекає 70 секунд, у справжньому кластері под стане Ready лише після запуску.',
    },
    {
      after: 'schedule', id: 'hpa', weight: 2, domain: 'Workloads & Scheduling', title: 'Масштабування за навантаженням', host: 'lab-hpa', minutes: 8,
      text: [
        'Для Deployment <code>checkout</code> у namespace <code>sales</code> налаштуй HorizontalPodAutoscaler <code>checkout</code>:',
        '1. Від <code>2</code> до <code>8</code> реплік, ціль: <code>60%</code> CPU.<br>2. Перед зменшенням кількості реплік чекати <code>120</code> секунд (вікно стабілізації).',
        '3. Контейнеру постав requests CPU <code>200m</code>. HPA має показувати реальне навантаження, а не <code>&lt;unknown&gt;</code>.',
      ],
      world: () => world('lab-hpa', [ns('sales'), deploy('checkout', 'sales', 1, { containers: [{ name: 'checkout', image: 'nginx:1.29', ports: [{ containerPort: 80 }] }] })]),
      check(c) {
        const h = c.w.objs['HorizontalPodAutoscaler/sales/checkout'], d = c.w.objs['Deployment/sales/checkout'];
        const m = h?.spec.metrics?.find((x) => x.type === 'Resource' && x.resource.name === 'cpu')?.resource.target;
        const on = h?.spec.scaleTargetRef.kind === 'Deployment' && h.spec.scaleTargetRef.name === 'checkout';
        return [
          [on && h.spec.minReplicas === 2 && h.spec.maxReplicas === 8, 'HPA checkout: від 2 до 8 реплік для Deployment checkout'],
          [on && m?.type === 'Utilization' && m.averageUtilization === 60, 'Ціль: 60% CPU'],
          [h?.spec.behavior?.scaleDown?.stabilizationWindowSeconds === 120, 'Вікно стабілізації для зменшення: 120 секунд'],
          [cpu(d?.spec.template.spec.containers[0].resources?.requests?.cpu) === 0.2, 'requests CPU: 200m'],
          [!!h && on && c.hpaNow(h) !== null && c.running(d) >= 2, 'HPA бачить навантаження, працює щонайменше 2 репліки'],
        ];
      },
      hint: 'Основу дає <code>k autoscale deploy checkout --min=2 --max=8 --cpu=60% -n sales</code>. Вікно стабілізації додай через <code>k edit hpa checkout -n sales</code>: <code>spec.behavior.scaleDown.stabilizationWindowSeconds</code>.',
      solution: 'ssh lab-hpa\nk set resources deploy/checkout --requests=cpu=200m -n sales\nk autoscale deploy checkout --min=2 --max=8 --cpu=60% -n sales\nk patch hpa checkout -n sales -p \'{"spec":{"behavior":{"scaleDown":{"stabilizationWindowSeconds":120}}}}\'\nk get hpa -n sales\nk get deploy -n sales',
      why: 'Відсоток CPU рахується від <code>requests</code>. Якщо їх немає, HPA показує <code>&lt;unknown&gt;</code> і за CPU не масштабує. Вікно стабілізації захищає від смикання: HPA не прибирає поди одразу після короткого спаду. Без налаштування це 300 секунд.',
    },
    {
      after: 'hpa', id: 'priority', weight: 2, domain: 'Workloads & Scheduling', title: 'Платежі важливіші за звіти', host: 'lab-prio', minutes: 7,
      text: [
        'Ресурси кластера зайняв Deployment <code>reports</code> у namespace <code>batch</code>, тому поди <code>payments</code> у namespace <code>shop</code> чекають у <code>Pending</code>.',
        '1. Створи PriorityClass <code>shop-critical</code> зі значенням <code>100000</code>. Він не має бути типовим для всіх подів.',
        '2. Признач його Deployment <code>payments</code>, щоб ці поди витіснили менш важливі.',
        'Deployment <code>reports</code> і CPU requests не змінюй.',
      ],
      world: () => world('lab-prio', [
        ns('batch'), ns('shop'), { apiVersion: 'scheduling.k8s.io/v1', kind: 'PriorityClass', metadata: { name: 'batch-low' }, value: 1000, globalDefault: false, preemptionPolicy: 'PreemptLowerPriority' },
        deploy('reports', 'batch', 4, { priorityClassName: 'batch-low', containers: [{ name: 'reports', image: 'busybox:1.37', resources: { requests: { cpu: '2' } } }] }),
        deploy('payments', 'shop', 2, { containers: [{ name: 'payments', image: 'nginx:1.29', resources: { requests: { cpu: '1500m' } } }] }),
      ], { sched: true, nodes: [cpNode(), withCpu(node('worker-1'), '4'), withCpu(node('worker-2'), '4')] }),
      check(c) {
        const pc = c.w.objs['PriorityClass//shop-critical'], p = c.w.objs['Deployment/shop/payments'], r = c.w.objs['Deployment/batch/reports'];
        const s = p?.spec.template.spec, rs = r?.spec.template.spec;
        const on = s?.priorityClassName === 'shop-critical';
        return [
          [pc?.value === 100000 && !pc.globalDefault, 'PriorityClass shop-critical: 100000, не типовий'],
          [on, 'payments використовує shop-critical'],
          [on && p.spec.replicas === 2 && c.running(p) === 2, 'Обидва поди payments працюють'],
          [on && s.containers[0].resources?.requests?.cpu === '1500m' && r?.spec.replicas === 4 && rs.priorityClassName === 'batch-low' && String(rs.containers[0].resources.requests.cpu) === '2', 'reports і CPU requests не змінено'],
        ];
      },
      hint: 'Клас створює одна команда: <code>k create priorityclass shop-critical --value=100000</code>. Поле в шаблоні пода називається <code>priorityClassName</code>. Подивись, що сталося з <code>reports</code>: <code>k get pods -A -o wide</code>.',
      solution: 'ssh lab-prio\nk get pods -A -o wide\nk get priorityclass\nk create priorityclass shop-critical --value=100000 --description="Платежі"\nk patch deploy payments -n shop -p \'{"spec":{"template":{"spec":{"priorityClassName":"shop-critical"}}}}\'\nk get pods -A -o wide',
      why: 'Коли місця немає, планувальник шукає ноду, де можна прибрати поди з нижчим пріоритетом. Частина <code>reports</code> тепер чекає у <code>Pending</code>, і це очікувано. <code>globalDefault: true</code> тут був би помилкою: пріоритет отримали б усі нові поди без власного класу.',
    },
  ];
  /* Вставляє кожне завдання одразу після завдання after. */
  const insert = (list) => list.forEach(({ after, ...t }) => window.CKA_TASKS.splice(window.CKA_TASKS.findIndex((x) => x.id === after) + 1, 0, t));
  insert(add);
  Object.assign(window.CKA_LIB, { deploy, withCpu, add: insert }); // для tasks-extra.js
})();
