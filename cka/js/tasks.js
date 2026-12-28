/* Завдання CKA Practice. Усі умови власні: складені за публічним списком тем іспиту, а не за питаннями з іспиту.
 *
 * Кожне завдання: world() дає свіжий кластер, check(cluster) дає список [виконано, що перевірялось].
 * Перевіряється результат, тому підходить будь-який спосіб розв’язання. */
(function () {
  const ns = (name) => ({ apiVersion: 'v1', kind: 'Namespace', metadata: { name, labels: { 'kubernetes.io/metadata.name': name } } });
  const node = (name, cp, version) => ({ ...(version ? { status: { nodeInfo: { kubeletVersion: version } } } : {}), apiVersion: 'v1', kind: 'Node', metadata: { name, labels: { 'kubernetes.io/hostname': name, ...(cp ? { 'node-role.kubernetes.io/control-plane': '' } : {}) } } });
  const pod = (name, namespace, labels, image) => ({ apiVersion: 'v1', kind: 'Pod', metadata: { name, namespace, labels }, spec: { containers: [{ name: 'main', image }] } });
  const svc = (name, namespace, selector, port) => ({ apiVersion: 'v1', kind: 'Service', metadata: { name, namespace }, spec: { selector, ports: [{ port, targetPort: port }] } });

  function world(ctx, list, extra = {}) {
    const objs = {};
    [ns('default'), ns('kube-system'), ...(extra.nodes || [node('cp-1', true), node('worker-1')]), ...list].forEach((o) => { objs[`${o.kind}/${o.metadata.namespace || ''}/${o.metadata.name}`] = o; });
    return { ...extra, ctx, objs, hosts: { base: {}, [ctx]: { files: {} }, ...extra.hosts } };
  }

  const KUBELET_CONF = [
    'apiVersion: kubelet.config.k8s.io/v1beta1', 'kind: KubeletConfiguration', 'authentication:', '  anonymous:', '    enabled: false', '  webhook:', '    enabled: true', '  x509:',
    '    clientCAFile: /etc/kubernetes/pki/cluster-ca.crt', 'cgroupDriver: systemd', 'clusterDNS:', '- 10.96.0.10', 'clusterDomain: cluster.local', 'staticPodPath: /etc/kubernetes/manifests', '',
  ].join('\n');
  const COREFILE = [
    '.:53 {', '    errors', '    health {', '       lameduck 5s', '    }', '    ready', '    kubernetes cluster.local in-addr.arpa ip6.arpa {', '       pods insecure', '       fallthrough in-addr.arpa ip6.arpa', '       ttl 30', '    }',
    '    prometheus :9153', '    forwrad . /etc/resolv.conf', '    cache 30', '    loop', '    reload', '    loadbalance', '}', '',
  ].join('\n');
  const BASE = '/home/candidate/shop/base/';
  const KUST_BASE = {
    [`${BASE}kustomization.yaml`]: 'apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources:\n- deployment.yaml\n- service.yaml\n',
    [`${BASE}deployment.yaml`]: 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\nspec:\n  replicas: 1\n  selector:\n    matchLabels:\n      app: web\n  template:\n    metadata:\n      labels:\n        app: web\n    spec:\n      containers:\n      - name: web\n        image: nginx:1.28\n        ports:\n        - containerPort: 80\n',
    [`${BASE}service.yaml`]: 'apiVersion: v1\nkind: Service\nmetadata:\n  name: web\nspec:\n  selector:\n    app: web\n  ports:\n  - port: 80\n    targetPort: 80\n',
  };
  const caFile = (files) => ((files['/var/lib/kubelet/config.yaml'] || '').match(/^\s*clientCAFile:\s*["']?([^\s"']+)/m) || [])[1];
  const caError = (files) => {
    const f = caFile(files);
    return f && files[f] === undefined ? `"command failed" err="failed to construct kubelet dependencies: unable to load client CA file ${f}: open ${f}: no such file or directory"` : null;
  };

  window.CKA_LIB = { ns, node, pod, svc, world };
  window.CKA_TASKS = [
    {
      id: 'node', weight: 10, domain: 'Troubleshooting', title: 'Нода випала з кластера', host: 'lab-node', minutes: 8,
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
      id: 'dns', weight: 10, domain: 'Troubleshooting', title: 'Сервіси загубили імена', host: 'lab-dns', minutes: 9,
      text: [
        'Поди в namespace <code>shop</code> не можуть знайти одне одного за іменем: <code>nslookup orders</code> з пода <code>client</code> не працює.',
        'Полагодь DNS кластера, щоб знаходились і внутрішні сервіси, і зовнішні адреси, наприклад <code>kubernetes.io</code>.',
        'Сервіс DNS має залишитися з тим самим іменем і адресою <code>10.96.0.10</code>. Причин може бути більше ніж одна.',
      ],
      world: () => world('lab-dns', [
        ns('shop'), pod('client', 'shop', { app: 'client' }, 'busybox:1.37'), pod('orders', 'shop', { app: 'orders' }, 'nginx:1.29'), svc('orders', 'shop', { app: 'orders' }, 80),
        { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'coredns', namespace: 'kube-system' }, data: { Corefile: COREFILE } },
        { apiVersion: 'v1', kind: 'Service', metadata: { name: 'kube-dns', namespace: 'kube-system', labels: { 'k8s-app': 'kube-dns' } }, spec: { clusterIP: '10.96.0.10', selector: { 'k8s-app': 'core-dns' }, ports: [{ name: 'dns', port: 53, protocol: 'UDP', targetPort: 53 }, { name: 'dns-tcp', port: 53, protocol: 'TCP', targetPort: 53 }] } },
        { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'coredns', namespace: 'kube-system', labels: { 'k8s-app': 'kube-dns' } }, spec: { replicas: 2, selector: { matchLabels: { 'k8s-app': 'kube-dns' } }, template: { metadata: { labels: { 'k8s-app': 'kube-dns' } }, spec: { containers: [{ name: 'coredns', image: 'registry.k8s.io/coredns/coredns:v1.14.6', args: ['-conf', '/etc/coredns/Corefile'], volumeMounts: [{ name: 'config-volume', mountPath: '/etc/coredns', readOnly: true }] }], volumes: [{ name: 'config-volume', configMap: { name: 'coredns' } }] } } } },
      ], { crash: (cl, p) => (p.spec.containers[0].image.includes('/coredns:') ? window.KubeSim.corefileError(cl.w.objs['ConfigMap/kube-system/coredns']?.data?.Corefile) : null) }),
      check(c) {
        const dns = c.w.objs['Service/kube-system/kube-dns'];
        const d = c.w.objs['Deployment/kube-system/coredns'];
        return [
          [!!d && d.spec.replicas > 0 && c.running(d) === d.spec.replicas, 'Поди CoreDNS працюють'],
          [!!dns && c.endpoints(dns).length > 0, 'Сервіс kube-dns бачить поди CoreDNS'],
          [c.lookup('orders', 'shop').ip === c.svcIP(c.w.objs['Service/shop/orders'] || svc('orders')), 'orders знаходиться за іменем зі свого namespace'],
          [!c.lookup('orders.shop.svc.cluster.local', 'default').err, 'orders.shop.svc.cluster.local знаходиться з інших namespace'],
          [!c.lookup('kubernetes.io', 'shop').err, 'Зовнішні імена теж знаходяться'],
        ];
      },
      hint: 'Йди ланцюжком: чи працюють поди (<code>k get pods -n kube-system</code>, <code>k logs deploy/coredns -n kube-system</code>), а потім чи є адреси в сервісу (<code>k get endpointslices -n kube-system</code>). Немає адрес означає, що selector сервісу не збігається з мітками подів.',
      solution: 'ssh lab-dns\nk get pods -n kube-system\nk logs deploy/coredns -n kube-system\nk get cm coredns -n kube-system -o yaml > cm.yaml\nsed -i \'s/forwrad/forward/\' cm.yaml\nk apply -f cm.yaml\nk rollout restart deploy/coredns -n kube-system\nk get endpointslices -n kube-system\nk get pods,svc -n kube-system --show-labels\nk patch svc kube-dns -n kube-system -p \'{"spec":{"selector":{"k8s-app":"kube-dns"}}}\'\nk exec client -n shop -- nslookup orders\nk exec client -n shop -- nslookup kubernetes.io',
      why: 'Поломок дві. У <code>Corefile</code> була описка <code>forwrad</code>, тому CoreDNS падав одразу після старту. А selector сервісу <code>kube-dns</code> шукав мітку <code>core-dns</code>, хоча на подах стоїть <code>kube-dns</code>. Після першого виправлення поди вже зелені, але DNS ще мовчить, тож завжди перевіряй результат до кінця. ConfigMap і сервіс можна правити й через <code>k edit</code>.',
    },
    {
      id: 'rbac', weight: 4, domain: 'Cluster Architecture', title: 'Доступ для бота звітів', host: 'lab-rbac', minutes: 6,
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
      id: 'upgrade', weight: 5, domain: 'Cluster Architecture', title: 'Оновлення control plane', host: 'lab-up', minutes: 11,
      text: [
        'Кластер працює на Kubernetes <code>v1.36.8</code>. Онови control plane ноду <code>cp-1</code> до <code>v1.37.4</code>: спершу <code>kubeadm</code> і сам control plane, потім <code>kubelet</code> і <code>kubectl</code>.',
        'Перед перезапуском нового kubelet звільни ноду через <code>drain</code>, а в кінці поверни її в роботу.',
        'Пакети <code>kubeadm</code>, <code>kubelet</code> і <code>kubectl</code> після оновлення мають знову стояти на <code>hold</code>. Воркер <code>worker-1</code> не чіпай.',
        'Команди kubectl виконуй на <code>lab-up</code>, а пакети онови на самій ноді: <code>ssh cp-1</code> з базового хоста.',
      ],
      world: () => {
        const sys = (name, image, nodeName, owner) => ({ apiVersion: 'v1', kind: 'Pod', metadata: { name, namespace: 'kube-system', labels: { component: name.replace(/-(cp|worker)-1$/, '') }, ownerReferences: [{ kind: owner, name: owner === 'Node' ? nodeName : 'kube-proxy' }] }, spec: { nodeName, containers: [{ name: 'main', image: `registry.k8s.io/${image}` }] } });
        return world('lab-up', [
          ...['kube-apiserver', 'kube-controller-manager', 'kube-scheduler'].map((n) => sys(`${n}-cp-1`, `${n}:v1.36.8`, 'cp-1', 'Node')),
          sys('kube-proxy-7xk2p', 'kube-proxy:v1.36.8', 'cp-1', 'DaemonSet'), sys('kube-proxy-m9wqd', 'kube-proxy:v1.36.8', 'worker-1', 'DaemonSet'),
        ], {
          serverVersion: 'v1.36.8', nodes: [node('cp-1', true, 'v1.36.8'), node('worker-1', false, 'v1.36.8')],
          hosts: { 'cp-1': {
            files: { '/etc/apt/sources.list.d/kubernetes.list': 'deb [signed-by=/etc/apt/keyrings/kubernetes-apt-keyring.gpg] https://pkgs.k8s.io/core:/stable:/v1.36/deb/ /\n', '/etc/kubernetes/admin.conf': '# kubeconfig адміністратора\n' },
            services: { kubelet: { active: true, enabled: true }, containerd: { active: true, enabled: true } },
            apt: { index: '1.36', avail: { 1.36: ['1.36.8', '1.36.7', '1.36.6'], 1.37: ['1.37.4', '1.37.3', '1.37.2', '1.37.1', '1.37.0'] }, inst: { kubeadm: '1.36.8', kubelet: '1.36.8', kubectl: '1.36.8' }, held: ['kubeadm', 'kubectl', 'kubelet'] },
          } },
        });
      },
      check(c) {
        const h = c.w.hosts['cp-1'], n = c.w.objs['Node//cp-1'];
        const all = Object.values(h.apt.inst).every((v) => v === '1.37.4');
        const live = n.status.nodeInfo.kubeletVersion === 'v1.37.4';
        return [
          [c.w.serverVersion === 'v1.37.4', 'Control plane працює на v1.37.4'],
          [live && c.nodeReady('cp-1'), 'cp-1 у стані Ready з kubelet v1.37.4'],
          [all, 'Пакети kubeadm, kubelet і kubectl мають версію 1.37.4'],
          [live && h.drainedOn === 'v1.37.4', 'Новий kubelet запущено на звільненій ноді (drain)'],
          [live && !n.spec?.unschedulable, 'Нода cp-1 знову приймає поди (uncordon)'],
          [all && h.apt.held.length === 3, 'Усі три пакети знову на hold'],
        ];
      },
      hint: 'Версії 1.37 немає у списку, бо в <code>/etc/apt/sources.list.d/kubernetes.list</code> кожна мінорна версія має власний репозиторій. Далі порядок такий: kubeadm → <code>kubeadm upgrade apply</code> → drain → kubelet і kubectl → перезапуск → uncordon.',
      solution: 'ssh cp-1\nsudo -i\nsed -i \'s/v1.36/v1.37/\' /etc/apt/sources.list.d/kubernetes.list\napt-get update\napt-cache madison kubeadm\napt-mark unhold kubeadm\napt-get install -y kubeadm=\'1.37.4-*\'\napt-mark hold kubeadm\nkubeadm upgrade plan\nkubeadm upgrade apply v1.37.4 -y\nexit\nexit\n\nssh lab-up\nk drain cp-1 --ignore-daemonsets\nexit\n\nssh cp-1\nsudo -i\napt-mark unhold kubelet kubectl\napt-get install -y kubelet=\'1.37.4-*\' kubectl=\'1.37.4-*\'\napt-mark hold kubelet kubectl\nsystemctl daemon-reload\nsystemctl restart kubelet\nexit\nexit\n\nssh lab-up\nk uncordon cp-1\nk get nodes',
      why: 'kubelet не може бути новішим за API-сервер, тому control plane оновлюється першим. <code>k get nodes</code> показує версію запущеного kubelet, а не встановленого пакета: без <code>systemctl restart kubelet</code> там лишиться стара. І найчастіше забувають саме <code>uncordon</code>.',
    },
    {
      id: 'helm', weight: 4, domain: 'Cluster Architecture', title: 'Застосунок через Helm', host: 'lab-helm', minutes: 7,
      text: [
        '1. Додай Helm-репозиторій <code>https://charts.lab.example/stable</code> під назвою <code>lab</code>.',
        '2. Встанови з нього chart <code>web-gate</code> версії <code>2.3.1</code> (це не найновіша) як реліз <code>gate</code> у новий namespace <code>edge</code>. Кількість реплік: <code>3</code>, решта значень стандартні.',
        '3. Збережи маніфести встановленого релізу у файл <code>/home/candidate/gate.yaml</code>.',
      ],
      world: () => world('lab-helm', [], { helm: { repos: {}, releases: [], remote: { 'https://charts.lab.example/stable': {
        'web-gate': {
          about: 'Невеликий веб-шлюз для лабораторії', versions: [{ version: '2.4.0', app: '1.29' }, { version: '2.3.1', app: '1.28' }, { version: '2.3.0', app: '1.28' }],
          values: { replicaCount: 1, image: { repository: 'nginx', tag: '' }, service: { type: 'ClusterIP', port: 80 } },
          render: (name, v, c) => {
            const labels = { 'app.kubernetes.io/name': 'web-gate', 'app.kubernetes.io/instance': name };
            const metadata = () => ({ name: `${name}-web-gate`, labels: { 'helm.sh/chart': `web-gate-${c.version}`, ...labels } });
            return [
              { apiVersion: 'v1', kind: 'Service', metadata: metadata(), spec: { type: v.service.type, selector: labels, ports: [{ port: v.service.port, targetPort: 80 }] } },
              { apiVersion: 'apps/v1', kind: 'Deployment', metadata: metadata(), spec: { replicas: v.replicaCount, selector: { matchLabels: labels }, template: { metadata: { labels }, spec: { containers: [{ name: 'web-gate', image: `${v.image.repository}:${v.image.tag || c.app}`, ports: [{ containerPort: 80 }] }] } } } },
            ];
          },
        },
        'log-tail': { about: 'Збирач журналів для лабораторії', versions: [{ version: '0.9.2', app: '3.1' }], values: { level: 'info' }, render: (name, v) => [{ apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: `${name}-log-tail` }, data: { level: v.level } }] },
      } } } }),
      check(c) {
        const H = c.w.helm, r = H.releases.find((x) => x.name === 'gate' && x.ns === 'edge');
        const last = r?.revs[r.revs.length - 1];
        const d = c.w.objs['Deployment/edge/gate-web-gate'];
        let saved = [];
        try { saved = window.MiniYaml.parseAll(c.w.hosts['lab-helm'].files['/home/candidate/gate.yaml'] || ''); } catch (e) { saved = []; }
        const has = (kind) => saved.find((o) => o?.kind === kind && o.metadata?.name === 'gate-web-gate');
        return [
          [H.repos.lab === 'https://charts.lab.example/stable', 'Репозиторій lab додано'],
          [!!last && last.chart.name === 'web-gate', 'Реліз gate встановлено в namespace edge'],
          [last?.chart.version === '2.3.1', 'Версія chart: 2.3.1'],
          [d?.spec.replicas === 3 && c.running(d) === 3, 'Працюють 3 репліки'],
          [has('Service') && has('Deployment')?.spec?.replicas === 3 && has('Deployment').metadata.labels?.['helm.sh/chart'] === 'web-gate-2.3.1', 'Маніфести релізу збережено в gate.yaml'],
        ].map(([ok, t]) => [!!ok, t]);
      },
      hint: 'Версії видно через <code>helm search repo web-gate -l</code>, а назви параметрів через <code>helm show values lab/web-gate</code>. Маніфести встановленого релізу віддає <code>helm get manifest</code>.',
      solution: 'ssh lab-helm\nhelm repo add lab https://charts.lab.example/stable\nhelm repo update\nhelm search repo web-gate -l\nhelm show values lab/web-gate --version 2.3.1\nhelm install gate lab/web-gate --version 2.3.1 -n edge --create-namespace --set replicaCount=3\nhelm list -n edge\nk get deploy -n edge\nhelm get manifest gate -n edge > /home/candidate/gate.yaml',
      why: 'Без <code>--version</code> Helm бере найновіший chart. А якщо помилитися в назві параметра, наприклад <code>--set replicas=3</code>, Helm зазвичай не скаже ні слова: значення просто не подіє. Тому спершу <code>helm show values</code>, а після встановлення перевірка.',
    },
    {
      id: 'kustomize', weight: 4, domain: 'Cluster Architecture', title: 'Одна база, інше середовище', host: 'lab-kust', minutes: 8,
      text: [
        'У теці <code>/home/candidate/shop/base</code> лежить готова база Kustomize для застосунку <code>web</code>.',
        'Створи оверлей <code>/home/candidate/shop/overlays/prod</code>, який бере цю базу і змінює:',
        '1. Namespace: <code>prod</code> (він уже існує).<br>2. Префікс імен: <code>prod-</code>.<br>3. Кількість реплік <code>web</code>: <code>3</code>.<br>4. Тег образу <code>nginx</code>: <code>1.29</code>.',
        'Застосуй оверлей у кластері. Файли бази не змінюй.',
      ],
      world: () => world('lab-kust', [ns('prod')], { hosts: { 'lab-kust': { files: { ...KUST_BASE } } } }),
      check(c) {
        const files = c.w.hosts['lab-kust'].files;
        const d = c.w.objs['Deployment/prod/prod-web'], s = c.w.objs['Service/prod/prod-web'];
        let built = [];
        try { built = window.KubeSim.kustomize(window.KubeSim.filesOf(c.w, 'lab-kust'), '/home/candidate/shop/overlays/prod'); } catch (e) { built = []; }
        const b = built.find((o) => o.kind === 'Deployment');
        const image = (x) => x?.spec.template.spec.containers[0].image;
        const overlay = Object.entries(files).find(([p]) => /^\/home\/candidate\/shop\/overlays\/prod\/(kustomization\.ya?ml|Kustomization)$/.test(p))?.[1] || '';
        return [
          [built.length > 0 && /base/.test(overlay) && Object.entries(KUST_BASE).every(([p, t]) => files[p] === t), 'Оверлей збирається з бази, а база не змінена'],
          [!!d && !!s, 'У prod є Deployment і Service з іменем prod-web'],
          [d?.spec.replicas === 3 && b?.spec.replicas === 3, 'Працює 3 репліки, і це задано в оверлеї'],
          [image(d) === 'nginx:1.29' && image(b) === 'nginx:1.29', 'Образ nginx:1.29, і це задано в оверлеї'],
        ];
      },
      hint: 'В оверлеї вистачить одного файлу <code>kustomization.yaml</code> з полями <code>resources</code>, <code>namespace</code>, <code>namePrefix</code>, <code>replicas</code> та <code>images</code>. Переглянути результат, нічого не застосовуючи: <code>k kustomize shop/overlays/prod</code>.',
      solution: 'ssh lab-kust\nfind shop\ncat shop/base/kustomization.yaml shop/base/deployment.yaml\nmkdir -p shop/overlays/prod\nvim shop/overlays/prod/kustomization.yaml\n\n# вміст shop/overlays/prod/kustomization.yaml:\napiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources:\n- ../../base\nnamespace: prod\nnamePrefix: prod-\nreplicas:\n- name: web\n  count: 3\nimages:\n- name: nginx\n  newTag: "1.29"\n\n# далі в терміналі:\nk kustomize shop/overlays/prod\nk apply -k shop/overlays/prod\nk get deploy,svc -n prod',
      why: 'Тег <code>1.29</code> треба взяти в лапки: без них YAML бачить число, а Kustomize чекає рядок. У <code>replicas</code> пишемо ім’я з бази, без префікса. І застосовуємо саме через <code>-k</code>: <code>apply -f</code> не вміє збирати оверлей.',
    },
    {
      id: 'netpol', weight: 10, domain: 'Services & Networking', title: 'Закрий базу від зайвих', host: 'lab-net', minutes: 8,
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
      id: 'gateway', weight: 10, domain: 'Services & Networking', title: 'Вхід через Gateway API', host: 'lab-gate', minutes: 10,
      text: [
        'У namespace <code>market</code> працюють сервіси <code>web</code>, <code>web-next</code> (порт <code>80</code>) та <code>api</code> (порт <code>8080</code>). GatewayClass <code>lab-gw</code> уже є.',
        '1. Створи Gateway <code>front</code> зі слухачем HTTP на порту <code>80</code> для хоста <code>market.lab.example</code>.',
        '2. Створи HTTPRoute <code>market-routes</code> для цього ж хоста: шляхи від <code>/api</code> ідуть на <code>api</code>.',
        '3. Решту запитів поділи: <code>90%</code> на <code>web</code> і <code>10%</code> на <code>web-next</code>.',
        'Перевір: <code>curl http://market.lab.example/api</code>.',
      ],
      world: () => world('lab-gate', [
        ns('market'), { apiVersion: 'gateway.networking.k8s.io/v1', kind: 'GatewayClass', metadata: { name: 'lab-gw' }, spec: { controllerName: 'gateway.lab.example/controller' } },
        ...[['web', 80], ['web-next', 80], ['api', 8080]].flatMap(([n, p]) => [pod(n, 'market', { app: n }, 'nginx:1.29'), svc(n, 'market', { app: n }, p)]),
      ], { sites: ['market.lab.example'] }),
      check(c) {
        const g = c.w.objs['Gateway/market/front'];
        const r = c.w.objs['HTTPRoute/market/market-routes'];
        const l = g?.spec.listeners.find((x) => x.protocol === 'HTTP' && x.port === 80 && x.hostname === 'market.lab.example');
        const go = (path) => { const x = c.route('market.lab.example', path); return x.status === 200 && x.backends.every((b) => b.ok) ? x.backends : []; };
        const share = (list) => list.map((b) => `${b.name}:${b.port}=${Math.round((b.weight / list.reduce((s, x) => s + x.weight, 0)) * 100)}`).sort().join();
        const mine = !!r && !!l && c.attached(g, l, r);
        return [
          [!!l && g.spec.gatewayClassName === 'lab-gw', 'Gateway front: клас lab-gw, HTTP, порт 80, хост market.lab.example'],
          [mine && !!r.spec.hostnames?.includes('market.lab.example'), 'HTTPRoute market-routes прив’язано до front для цього хоста'],
          [mine && ['/api', '/api/orders'].every((p) => share(go(p)) === 'api:8080=100'), 'Шляхи від /api ідуть на api:8080'],
          [mine && ['/', '/cart'].every((p) => share(go(p)) === 'web-next:80=10,web:80=90'), 'Решта ділиться 90/10 між web і web-next'],
        ];
      },
      hint: 'Заготовки YAML є в документації: сторінка <code>Gateway API</code>. Маршрут чіпляється до Gateway через <code>parentRefs</code>, а частки задає <code>weight</code> у <code>backendRefs</code>. Якщо маршрут не працює, подивись <code>k describe httproute market-routes -n market</code>.',
      solution: 'ssh lab-gate\nk get gatewayclass\nk get svc -n market\nvim gw.yaml\n\n# вміст gw.yaml:\napiVersion: gateway.networking.k8s.io/v1\nkind: Gateway\nmetadata:\n  name: front\n  namespace: market\nspec:\n  gatewayClassName: lab-gw\n  listeners:\n  - name: http\n    protocol: HTTP\n    port: 80\n    hostname: market.lab.example\n---\napiVersion: gateway.networking.k8s.io/v1\nkind: HTTPRoute\nmetadata:\n  name: market-routes\n  namespace: market\nspec:\n  parentRefs:\n  - name: front\n  hostnames:\n  - market.lab.example\n  rules:\n  - matches:\n    - path:\n        type: PathPrefix\n        value: /api\n    backendRefs:\n    - name: api\n      port: 8080\n  - backendRefs:\n    - name: web\n      port: 80\n      weight: 90\n    - name: web-next\n      port: 80\n      weight: 10\n\n# далі в терміналі:\nk apply -f gw.yaml\nk get gateway,httproute -n market\ncurl http://market.lab.example/api\ncurl http://market.lab.example/',
      why: 'Gateway описує вхід (порт, протокол, хост), а HTTPRoute каже, куди веде кожен шлях. Порядок правил не важливий: перемагає найточніший збіг, тому <code>/api</code> не потрапить у загальне правило. Обидва сервіси з вагами мають бути в одному правилі, інакше трафік не поділиться.',
    },
    {
      id: 'rollout', weight: 4, domain: 'Workloads & Scheduling', title: 'Оновлення, що застрягло', host: 'lab-apps', minutes: 6,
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
