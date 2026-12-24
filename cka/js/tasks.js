/* Завдання CKA Practice. Усі умови власні: складені за публічним списком тем іспиту, а не за питаннями з іспиту.
 *
 * Кожне завдання: world() дає свіжий кластер, check(cluster) дає список [виконано, що перевірялось].
 * Перевіряється результат, тому підходить будь-який спосіб розв’язання. */
(function () {
  const ns = (name) => ({ apiVersion: 'v1', kind: 'Namespace', metadata: { name, labels: { 'kubernetes.io/metadata.name': name } } });
  const node = (name, cp) => ({ apiVersion: 'v1', kind: 'Node', metadata: { name, labels: { 'kubernetes.io/hostname': name, ...(cp ? { 'node-role.kubernetes.io/control-plane': '' } : {}) } } });
  const pod = (name, namespace, labels, image) => ({ apiVersion: 'v1', kind: 'Pod', metadata: { name, namespace, labels }, spec: { containers: [{ name: 'main', image }] } });
  const svc = (name, namespace, selector, port) => ({ apiVersion: 'v1', kind: 'Service', metadata: { name, namespace }, spec: { selector, ports: [{ port, targetPort: port }] } });

  function world(ctx, list, extra = {}) {
    const objs = {};
    [ns('default'), ns('kube-system'), ...(extra.nodes || [node('cp-1', true), node('worker-1')]), ...list].forEach((o) => { objs[`${o.kind}/${o.metadata.namespace || ''}/${o.metadata.name}`] = o; });
    return { ctx, objs, history: extra.history, badImages: extra.badImages, hosts: { base: {}, [ctx]: { files: {} }, ...extra.hosts } };
  }

  const KUBELET_CONF = [
    'apiVersion: kubelet.config.k8s.io/v1beta1', 'kind: KubeletConfiguration', 'authentication:', '  anonymous:', '    enabled: false', '  webhook:', '    enabled: true', '  x509:',
    '    clientCAFile: /etc/kubernetes/pki/cluster-ca.crt', 'cgroupDriver: systemd', 'clusterDNS:', '- 10.96.0.10', 'clusterDomain: cluster.local', 'staticPodPath: /etc/kubernetes/manifests', '',
  ].join('\n');
  const caFile = (files) => ((files['/var/lib/kubelet/config.yaml'] || '').match(/^\s*clientCAFile:\s*["']?([^\s"']+)/m) || [])[1];
  const caError = (files) => {
    const f = caFile(files);
    return f && files[f] === undefined ? `"command failed" err="failed to construct kubelet dependencies: unable to load client CA file ${f}: open ${f}: no such file or directory"` : null;
  };

  window.CKA_TASKS = [
    {
      id: 'node', weight: 30, domain: 'Troubleshooting', title: 'Нода випала з кластера', host: 'lab-node', minutes: 8,
      text: [
        'Нода <code>worker-2</code> у стані <code>NotReady</code>.',
        'З’ясуй причину і поверни ноду в <code>Ready</code>. Зміни мають пережити перезавантаження ноди.',
        'Кластер видно з <code>ssh lab-node</code>, а на саму ноду можна зайти з базового хоста: <code>ssh worker-2</code>.',
      ],
      world: () => world('lab-node', [], {
        nodes: [node('cp-1', true), node('worker-1'), node('worker-2')],
        hosts: {
          'worker-2': {
            files: { '/var/lib/kubelet/config.yaml': KUBELET_CONF, '/etc/kubernetes/pki/ca.crt': '-----BEGIN CERTIFICATE-----\n(тут був би сертифікат)\n-----END CERTIFICATE-----\n', '/etc/kubernetes/kubelet.conf': '# kubeconfig для kubelet\n' },
            services: {
              kubelet: { active: false, failed: true, enabled: false, check: caError, log: ['kubelet[1874]: Starting kubelet...', `kubelet[1874]: ${caError({ '/var/lib/kubelet/config.yaml': KUBELET_CONF })}`, 'systemd[1]: kubelet.service: Main process exited, code=exited, status=1/FAILURE'] },
              containerd: { active: true, enabled: true },
            },
          },
        },
      }),
      check(c) {
        const h = c.w.hosts['worker-2'];
        return [
          [caFile(h.files) === '/etc/kubernetes/pki/ca.crt', 'У конфігурації kubelet правильний шлях до CA'],
          [c.nodeReady('worker-2'), 'Нода worker-2 у стані Ready'],
          [h.services.kubelet.enabled, 'kubelet запускається разом із системою (enabled)'],
        ];
      },
      hint: 'За <code>NotReady</code> майже завжди стоїть kubelet. На ноді: <code>systemctl status kubelet</code>, потім <code>journalctl -u kubelet</code>.',
      solution: 'ssh worker-2\nsudo -i\nsystemctl status kubelet\njournalctl -u kubelet\nls /etc/kubernetes/pki\nsed -i \'s/cluster-ca.crt/ca.crt/\' /var/lib/kubelet/config.yaml\nsystemctl enable --now kubelet',
      why: 'kubelet не стартував, бо <code>clientCAFile</code> вказував на неіснуючий файл. Крім того, служба була <code>disabled</code>: після перезавантаження нода знову випала б, тому потрібен <code>enable --now</code>.',
    },
    {
      id: 'rbac', weight: 25, domain: 'Cluster Architecture', title: 'Доступ для бота звітів', host: 'lab-rbac', minutes: 6,
      text: [
        'У namespace <code>analytics</code>:',
        '1. Створи ServiceAccount <code>report-bot</code>.',
        '2. Створи Role <code>pod-viewer</code>, яка дозволяє лише <code>get</code>, <code>list</code> і <code>watch</code> для подів.',
        '3. Прив’яжи роль до акаунта через RoleBinding <code>report-bot-view</code>.',
      ],
      world: () => world('lab-rbac', [ns('analytics'), pod('etl-0', 'analytics', { app: 'etl' }, 'busybox:1.37')]),
      check(c) {
        const u = 'system:serviceaccount:analytics:report-bot';
        const can = (v, r, n = 'analytics') => c.can(u, v, r, n);
        const o = c.w.objs;
        const b = o['RoleBinding/analytics/report-bot-view'];
        return [
          [!!o['ServiceAccount/analytics/report-bot'], 'ServiceAccount report-bot існує в analytics'],
          [!!o['Role/analytics/pod-viewer'], 'Role pod-viewer існує в analytics'],
          [b?.roleRef.kind === 'Role' && b?.roleRef.name === 'pod-viewer', 'RoleBinding report-bot-view посилається на pod-viewer'],
          [['get', 'list', 'watch'].every((v) => can(v, 'pods')), 'report-bot може get, list і watch для подів'],
          [can('get', 'pods') && !['create', 'update', 'patch', 'delete'].some((v) => can(v, 'pods')) && !can('get', 'secrets') && !can('get', 'pods', 'default'), 'Зайвих прав немає'],
        ];
      },
      hint: 'YAML тут не потрібен: <code>kubectl create sa</code>, <code>create role</code>, <code>create rolebinding</code>. Перевір себе через <code>kubectl auth can-i … --as=system:serviceaccount:analytics:report-bot</code>.',
      solution: 'ssh lab-rbac\nk create sa report-bot -n analytics\nk create role pod-viewer --verb=get,list,watch --resource=pods -n analytics\nk create rolebinding report-bot-view --role=pod-viewer --serviceaccount=analytics:report-bot -n analytics\nk auth can-i list pods --as=system:serviceaccount:analytics:report-bot -n analytics',
      why: 'Короткі команди <code>kubectl create</code> швидші за YAML. Часта помилка: у <code>--serviceaccount</code> треба вказати <code>namespace:ім’я</code>, а не лише ім’я.',
    },
    {
      id: 'netpol', weight: 20, domain: 'Services & Networking', title: 'Закрий базу від зайвих', host: 'lab-net', minutes: 8,
      text: [
        'У namespace <code>store</code> до бази даних зараз може під’єднатися будь-хто.',
        'Створи NetworkPolicy <code>db-guard</code>, яка дозволяє вхідний трафік до подів <code>app=db</code> лише від подів <code>app=api</code> з цього ж namespace і лише на TCP-порт <code>5432</code>.',
        'Інші поди в <code>store</code> політика зачіпати не повинна.',
      ],
      world: () => world('lab-net', [
        ns('store'), ns('guest'),
        pod('db', 'store', { app: 'db' }, 'postgres:17'), pod('api', 'store', { app: 'api' }, 'busybox:1.37'), pod('web', 'store', { app: 'web' }, 'nginx:1.29'),
        pod('api', 'guest', { app: 'api' }, 'busybox:1.37'),
        svc('db', 'store', { app: 'db' }, 5432), svc('web', 'store', { app: 'web' }, 80),
      ]),
      check(c) {
        const db = { ns: 'store', labels: { app: 'db' } };
        const p = (app, n = 'store') => ({ ns: n, labels: { app } });
        const np = c.w.objs['NetworkPolicy/store/db-guard'];
        const ok = !!np && c.allowed(p('api'), db, 5432);
        return [
          [!!np, 'NetworkPolicy db-guard існує в store'],
          [ok, 'Поди app=api дістаються до бази на 5432'],
          [ok && !c.allowed(p('web'), db, 5432), 'Інші поди зі store до бази не дістаються'],
          [ok && !c.allowed(p('api', 'guest'), db, 5432), 'Поди app=api з інших namespace не дістаються'],
          [ok && !c.allowed(p('api'), db, 22), 'Інші порти бази закриті'],
          [ok && c.allowed(p('db'), p('web'), 80), 'Решту подів у store політика не зачепила'],
        ];
      },
      hint: '<code>spec.podSelector</code> каже, кого захищаємо, а <code>ingress.from.podSelector</code> — кого пускаємо. Перевірка: <code>k exec web -n store -- nc -zv db 5432</code>.',
      solution: 'ssh lab-net\nvim np.yaml\n\n# вміст np.yaml:\napiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata:\n  name: db-guard\n  namespace: store\nspec:\n  podSelector:\n    matchLabels:\n      app: db\n  policyTypes:\n  - Ingress\n  ingress:\n  - from:\n    - podSelector:\n        matchLabels:\n          app: api\n    ports:\n    - protocol: TCP\n      port: 5432\n\n# далі в терміналі:\nk apply -f np.yaml\nk exec web -n store -- nc -zv db 5432',
      why: 'Щойно под вибрано політикою з <code>Ingress</code>, усе, що не дозволено явно, заборонене. <code>from</code> і <code>ports</code> мають бути в одному елементі списку: якщо розбити їх на два, вийде «від api на будь-який порт» або «від будь-кого на 5432».',
    },
    {
      id: 'rollout', weight: 15, domain: 'Workloads & Scheduling', title: 'Оновлення, що застрягло', host: 'lab-apps', minutes: 6,
      text: [
        'Останнє оновлення Deployment <code>web</code> у namespace <code>front</code> застрягло: новий под не запускається.',
        '1. Поверни попередню робочу версію.',
        '2. Збільш кількість реплік до <code>4</code>.',
        '3. Задай контейнеру requests: CPU <code>100m</code>, пам’ять <code>128Mi</code>.',
      ],
      world: () => {
        const tpl = (image) => ({ metadata: { labels: { app: 'web' } }, spec: { containers: [{ name: 'web', image, ports: [{ containerPort: 80 }] }] } });
        return world('lab-apps', [ns('front'), { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'web', namespace: 'front', labels: { app: 'web' } }, spec: { replicas: 2, selector: { matchLabels: { app: 'web' } }, template: tpl('nginx:1.92') } }], {
          badImages: ['nginx:1.92'], history: { 'Deployment/front/web': [tpl('nginx:1.28'), tpl('nginx:1.92')] },
        });
      },
      check(c) {
        const d = c.w.objs['Deployment/front/web'];
        const ct = d?.spec.template.spec.containers.find((x) => x.name === 'web');
        const r = ct?.resources?.requests || {};
        return [
          [ct?.image === 'nginx:1.28', 'Deployment web знову на робочому образі nginx:1.28'],
          [d?.spec.replicas === 4, 'У web 4 репліки'],
          [['100m', '0.1'].includes(String(r.cpu)) && r.memory === '128Mi', 'Задано requests: cpu 100m, memory 128Mi'],
          [!!d && c.pods('front').filter((p) => p.metadata.labels.app === 'web' && c.podStatus(p)[0] === 'Running').length === 4 && !c.badImage(d.spec.template.spec), 'Усі 4 поди працюють'],
        ];
      },
      hint: 'Подивись <code>k rollout history deploy/web -n front</code>. Далі вистачить трьох команд: <code>rollout undo</code>, <code>scale</code>, <code>set resources</code>.',
      solution: 'ssh lab-apps\nk get pods -n front\nk rollout history deploy/web -n front\nk rollout undo deploy/web -n front\nk scale deploy/web --replicas=4 -n front\nk set resources deploy/web --requests=cpu=100m,memory=128Mi -n front\nk rollout status deploy/web -n front',
      why: 'У тегу образу переплутали цифри: <code>1.92</code>. Старі поди продовжували працювати, бо RollingUpdate не прибирає їх, доки не піднімуться нові. Відкочуватись треба на початку: після інших змін «попередньою» версією стане вже не та, що потрібна.',
    },
    {
      id: 'storage', weight: 10, domain: 'Storage', title: 'Том для журналу', host: 'lab-data', minutes: 7,
      text: [
        'У namespace <code>logs</code>:',
        '1. Створи PVC <code>journal</code> на <code>2Gi</code> з режимом <code>ReadWriteOnce</code> і StorageClass <code>fast-ssd</code>.',
        '2. Створи под <code>writer</code> з образом <code>nginx:1.29</code>, який монтує цей PVC у <code>/var/journal</code>.',
        'PVC має перейти у стан <code>Bound</code>.',
      ],
      world: () => {
        const sc = (name, mode, def) => ({ apiVersion: 'storage.k8s.io/v1', kind: 'StorageClass', metadata: { name, ...(def ? { annotations: { 'storageclass.kubernetes.io/is-default-class': 'true' } } : {}) }, provisioner: 'csi.lab.example', reclaimPolicy: 'Delete', volumeBindingMode: mode });
        return world('lab-data', [ns('logs'), sc('standard', 'Immediate', true), sc('fast-ssd', 'WaitForFirstConsumer')]);
      },
      check(c) {
        const pvc = c.w.objs['PersistentVolumeClaim/logs/journal'];
        const p = c.w.objs['Pod/logs/writer'];
        const vol = p?.spec.volumes?.find((v) => v.persistentVolumeClaim?.claimName === 'journal');
        return [
          [!!pvc && pvc.spec.resources.requests.storage === '2Gi' && pvc.spec.accessModes.join() === 'ReadWriteOnce', 'PVC journal: 2Gi, ReadWriteOnce'],
          [pvc?.spec.storageClassName === 'fast-ssd', 'PVC використовує StorageClass fast-ssd'],
          [!!p && p.spec.containers[0].image === 'nginx:1.29' && c.podStatus(p)[0] === 'Running', 'Под writer з образом nginx:1.29 працює'],
          [!!vol && p.spec.containers.some((x) => x.volumeMounts?.some((m) => m.name === vol.name && m.mountPath.replace(/\/$/, '') === '/var/journal')), 'Том змонтовано в /var/journal'],
          [!!pvc && c.pvcBound(pvc), 'PVC у стані Bound'],
        ];
      },
      hint: 'Якщо PVC у <code>Pending</code>, це ще не помилка: подивись <code>k get sc</code> і <code>VOLUMEBINDINGMODE</code>. Заготовка пода: <code>k run writer --image=nginx:1.29 -n logs --dry-run=client -o yaml > pod.yaml</code>.',
      solution: 'ssh lab-data\nk get sc\nvim journal.yaml\n\n# вміст journal.yaml:\napiVersion: v1\nkind: PersistentVolumeClaim\nmetadata:\n  name: journal\n  namespace: logs\nspec:\n  accessModes:\n  - ReadWriteOnce\n  storageClassName: fast-ssd\n  resources:\n    requests:\n      storage: 2Gi\n---\napiVersion: v1\nkind: Pod\nmetadata:\n  name: writer\n  namespace: logs\nspec:\n  containers:\n  - name: writer\n    image: nginx:1.29\n    volumeMounts:\n    - name: journal\n      mountPath: /var/journal\n  volumes:\n  - name: journal\n    persistentVolumeClaim:\n      claimName: journal\n\n# далі в терміналі:\nk apply -f journal.yaml\nk get pvc,pod -n logs',
      why: 'У <code>fast-ssd</code> стоїть <code>WaitForFirstConsumer</code>: том створюється лише тоді, коли з’являється под, що його використовує. Тому PVC без пода чекає у <code>Pending</code>, і це нормально.',
    },
  ];
})();
