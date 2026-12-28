/* Завдання CKA Practice, четверта частина: підготовка ноди, kubeadm, високодоступний control plane, CNI і CRI, мережа подів. Умови власні. */
(function () {
  const { ns, node, pod, world, add } = window.CKA_LIB;
  const { bootKernel, swapLines, containerdConfig, containerdOk, daemon, staticPod, newCluster, kubeAccess, filesOf, ipOf } = window.KubeSim;
  const { dump } = window.MiniYaml;
  const AGENT = 'registry.lab.example/lab-net:1.8';
  const HOME = '/home/candidate/';
  const CP_TAINT = { key: 'node-role.kubernetes.io/control-plane', effect: 'NoSchedule' };
  const CP_ONLY = [{ key: CP_TAINT.key, operator: 'Exists', effect: 'NoSchedule' }];
  const tainted = (n, ...taints) => ({ ...n, spec: { taints } });
  const FSTAB = 'UUID=4be1-90c7 / ext4 defaults 0 1\nUUID=77d2-1f3a /var/lib ext4 defaults 0 2\n/swap.img none swap sw 0 0\n';

  // ---------- нова нода ----------
  const containerd = () => ({ active: true, enabled: false, live: containerdConfig('"cri"'), check(files) { this.live = files['/etc/containerd/config.toml'] || containerdConfig(); return null; } });

  // ---------- kubeadm init ----------
  const CIDR = '10.50.0.0/16';
  const netManifest = () => [
    { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'lab-net', namespace: 'kube-system' }, data: { network: CIDR, backend: 'vxlan' } },
    daemon('lab-net', AGENT, [{ operator: 'Exists' }]),
  ].map(dump).join('\n---\n') + '\n';
  function netCrash(cl, p) {
    if (p.spec.containers[0].image !== AGENT) return null;
    const want = cl.w.objs['ConfigMap/kube-system/lab-net']?.data?.network;
    if (!want) return 'lab-net: configmap "lab-net" not found';
    return cl.w.podCIDR === want ? null : `lab-net: starting on ${p.spec.nodeName}\nlab-net: error: node "${p.spec.nodeName}" pod cidr ${cl.w.podCIDR || 'is not assigned (kubeadm init без --pod-network-cidr)'}${cl.w.podCIDR ? ` is not in network ${want}` : ''}`;
  }

  // ---------- CNI на ноді ----------
  const NET_D = '/etc/cni/net.d/';
  const CONFLIST = '{\n  "cniVersion": "1.0.0",\n  "name": "lab-net",\n  "plugins": [\n    { "type": "brigde", "bridge": "cni0", "isGateway": true },\n    { "type": "portmap", "capabilities": { "portMappings": true } }\n  ]\n}\n';
  function readCni(files) {
    const name = Object.keys(files).filter((p) => p.startsWith(NET_D) && /\.(conf|conflist|json)$/.test(p)).sort()[0];
    if (!name) return { init: 'cni plugin not initialized' };
    try {
      const plugins = JSON.parse(files[name]).plugins;
      if (!plugins?.length) return { init: 'cni plugin not initialized' };
      const lost = plugins.find((x) => files[`/opt/cni/bin/${x.type}`] === undefined);
      return { add: lost ? `failed to find plugin "${lost.type}" in path [/opt/cni/bin]` : null };
    } catch (e) { return { init: `cni config load failed: ${name}: invalid character` }; }
  }
  const endpointOf = (files) => (String(files['/etc/crictl.yaml'] || '').match(/^\s*runtime-endpoint:\s*["']?([^\s"']+)/m) || [])[1];
  const sc = (name, provisioner) => ({ apiVersion: 'storage.k8s.io/v1', kind: 'StorageClass', metadata: { name }, provisioner, reclaimPolicy: 'Delete', volumeBindingMode: 'WaitForFirstConsumer' });
  const driver = (name, attachRequired) => ({ apiVersion: 'storage.k8s.io/v1', kind: 'CSIDriver', metadata: { name }, spec: { attachRequired } });
  const on = (nodeName, p, extra = {}) => ({ ...p, spec: { ...p.spec, nodeName, ...extra } });

  const ML = { key: 'dedicated', value: 'ml', effect: 'NoSchedule' };
  const find = (c, name, n) => c.pods(n).find((p) => p.metadata.name === name);

  add([
    {
      after: 'rbac', id: 'prep', weight: 2, domain: 'Cluster Architecture', title: 'Нова нода перед join', host: 'worker-3', minutes: 7,
      text: [
        'Сервер <code>worker-3</code> готують до приєднання через <code>kubeadm</code>. Налаштуй його так, щоб усе діяло вже зараз і пережило перезавантаження.',
        '1. Увімкни <code>net.ipv4.ip_forward</code>.',
        '2. Вимкни swap. Інші рядки в <code>/etc/fstab</code> мають лишитися.',
        '3. containerd має приймати запити kubelet через CRI, керувати cgroup через <code>systemd</code> і запускатися разом із системою. Конфігурація лежить у <code>/etc/containerd/config.toml</code>.',
        'Сам <code>kubeadm join</code> виконувати не треба.',
      ],
      world: () => world('worker-3', [], {
        kube: () => 'E: The connection to the server localhost:8080 was refused - did you specify the right host or port?',
        hosts: { 'worker-3': {
          kernel: { 'net.ipv4.ip_forward': '0' }, swap: true, dirs: ['/etc/sysctl.d', '/etc/containerd'],
          files: { '/etc/fstab': FSTAB, '/etc/sysctl.conf': '# системні параметри\n#net.ipv4.ip_forward=1\n', '/etc/containerd/config.toml': containerdConfig('"cri"') },
          services: { containerd: containerd(), kubelet: { active: false, enabled: true, check: () => 'open /var/lib/kubelet/config.yaml: no such file or directory (до kubeadm join це нормально)' } },
        } },
      }),
      check(c) {
        const h = c.w.hosts['worker-3'], d = h.services.containerd, live = containerdOk(d.live), disk = containerdOk(h.files['/etc/containerd/config.toml']);
        const rest = FSTAB.split('\n').slice(0, 2).every((l) => (h.files['/etc/fstab'] || '').split('\n').includes(l));
        return [
          [h.kernel['net.ipv4.ip_forward'] === '1' && bootKernel(h.files)['net.ipv4.ip_forward'] === '1', 'ip_forward увімкнено зараз і після перезавантаження'],
          [!h.swap && !swapLines(h.files).length && rest, 'Swap вимкнено зараз і в /etc/fstab, інші диски на місці'],
          [d.active && live.cri && disk.cri, 'containerd працює з увімкненим CRI'],
          [d.active && live.systemd && disk.systemd, 'containerd керує cgroup через systemd'],
          [d.active && d.enabled, 'containerd запускається разом із системою'],
        ];
      },
      hint: 'Кожен пункт має дві половини: зараз і після перезавантаження. Для ядра це <code>sysctl --system</code> і файл у <code>/etc/sysctl.d</code>, для swap <code>swapoff -a</code> і <code>/etc/fstab</code>. У конфігурації containerd подивись на <code>disabled_plugins</code> і <code>SystemdCgroup</code>, а після змін перезапусти службу.',
      solution: 'ssh worker-3\nsudo -i\nsysctl net.ipv4.ip_forward\necho "net.ipv4.ip_forward = 1" > /etc/sysctl.d/k8s.conf\nsysctl --system\nswapon --show\nswapoff -a\nsed -i \'/ swap / s/^/#/\' /etc/fstab\ncat /etc/fstab\ncat /etc/containerd/config.toml\nsed -i \'s/disabled_plugins = ["cri"]/disabled_plugins = []/\' /etc/containerd/config.toml\nsed -i \'s/SystemdCgroup = false/SystemdCgroup = true/\' /etc/containerd/config.toml\nsystemctl restart containerd\nsystemctl enable containerd\nsystemctl status containerd',
      why: '<code>sysctl -w</code> і <code>swapoff</code> діють лише до перезавантаження, а файл сам по собі лише після нього, тому потрібні обидва кроки. Пакет containerd часто приходить із вимкненим CRI, і тоді kubeadm не бачить runtime. kubelet типово керує cgroup через systemd: якщо containerd робить інакше, у ресурсів два господарі, і нода працює нестабільно.',
    },
    {
      after: 'prep', id: 'init', weight: 3, domain: 'Cluster Architecture', title: 'Кластер з нуля', host: 'cp-1', minutes: 8,
      text: [
        'Сервер <code>cp-1</code> уже підготовлено: containerd, kubelet і kubeadm <code>v1.37.4</code> встановлено.',
        '1. Створи на ньому кластер через <code>kubeadm</code>. Мережа подів має збігатися з тією, яку очікує мережевий плагін із <code>~/lab-net.yaml</code>.',
        '2. Користувач <code>candidate</code> має працювати з кластером через <code>kubectl</code> без <code>sudo</code>.',
        '3. Встанови мережевий плагін. Нода має стати <code>Ready</code>, а CoreDNS запрацювати.',
        '4. Команду для приєднання воркера запиши в <code>~/join.sh</code>.',
      ],
      world: () => world('cp-1', [], {
        nodes: [], nodeIP: '192.168.10.11', cluster: null, kube: kubeAccess, crash: netCrash, cni: (cl, n) => (cl.agentOn(n, 'lab-net') ? null : 'cni plugin not initialized'),
        hosts: { 'cp-1': { kubeadm: '1.37.4', files: { [`${HOME}lab-net.yaml`]: netManifest() }, services: { kubelet: { active: false, enabled: true }, containerd: { active: true, enabled: true } } } },
      }),
      check(c) {
        const C = c.w.cluster, files = c.w.hosts['cp-1'].files, up = !!C && c.nodeReady('cp-1'), dns = c.w.objs['Deployment/kube-system/coredns'];
        const line = (files[`${HOME}join.sh`] || '').replace(/\\\n/g, ' ').split('\n').find((l) => l.includes('kubeadm join')) || '';
        const sh = Object.assign(filesOf(c.w, 'cp-1'), { cl: c });
        return [
          [!!C && c.w.podCIDR === CIDR, `Кластер створено, мережа подів ${CIDR}`],
          [!!C && !kubeAccess(sh, false, []), 'kubectl працює для candidate без sudo'],
          [up && c.running(dns) === 2, 'Нода cp-1 у стані Ready, CoreDNS працює'],
          [!!C && line.includes(C.endpoint) && line.includes(C.hash) && C.tokens.some((t) => line.includes(t)) && !line.includes('--control-plane'), 'join.sh містить робочу команду для воркера'],
        ];
      },
      hint: 'Спершу знайди мережу в <code>~/lab-net.yaml</code> і передай її в <code>--pod-network-cidr</code>. Наступні три команди <code>kubeadm init</code> друкує сам: вони кладуть kubeconfig у <code>~/.kube/config</code>. Команду для воркера дає <code>kubeadm token create --print-join-command</code>.',
      solution: `ssh cp-1\ngrep network lab-net.yaml\nsudo kubeadm init --pod-network-cidr=${CIDR}\nmkdir -p $HOME/.kube\nsudo cp -i /etc/kubernetes/admin.conf $HOME/.kube/config\nsudo chown $(id -u):$(id -g) $HOME/.kube/config\nk get nodes\nk apply -f lab-net.yaml\nk get nodes\nk get pods -n kube-system\nsudo kubeadm token create --print-join-command > join.sh\ncat join.sh`,
      why: 'Одразу після <code>init</code> нода <code>NotReady</code>, а CoreDNS у <code>Pending</code>: це не поломка, просто ще немає мережі подів. Якби <code>--pod-network-cidr</code> не збігся з плагіном, його под падав би, і найпростіше було б зробити <code>kubeadm reset</code> і почати знову. Токен для join живе 24 години, а нову команду можна надрукувати будь-коли.',
    },
    {
      after: 'init', id: 'ha', weight: 3, domain: 'Cluster Architecture', title: 'Три control plane замість однієї', host: 'cp-1', minutes: 8,
      text: [
        'Кластер має одну control plane ноду <code>cp-1</code>. Спільна адреса для кількох API-серверів уже налаштована: <code>lb.lab.example:6443</code>.',
        '1. Приєднай <code>cp-2</code> і <code>cp-3</code> як control plane. Кластер створили давно, тому завантажені тоді сертифікати вже застаріли.',
        '2. Скільки control plane нод такий кластер зможе втратити, щоб etcd далі працював? Запиши число у файл <code>~/quorum.txt</code> на <code>cp-1</code>.',
        'kubectl працює на <code>cp-1</code>. На <code>cp-2</code> і <code>cp-3</code> заходь із базового хоста.',
      ],
      world: () => {
        const empty = () => ({ kubeadm: '1.37.4', files: {}, services: { kubelet: { active: false, enabled: true }, containerd: { active: true, enabled: true } } });
        return world('cp-1', [
          ...['etcd', 'kube-apiserver', 'kube-controller-manager', 'kube-scheduler'].map((n) => staticPod(n, 'cp-1', '1.37.4')), daemon('kube-proxy', 'registry.k8s.io/kube-proxy:v1.37.4', [{ operator: 'Exists' }]),
        ], {
          nodes: [tainted(node('cp-1', true, 'v1.37.4'), CP_TAINT), node('worker-1', false, 'v1.37.4')], cluster: newCluster('cp-1', 'lb.lab.example:6443'), keep: true,
          hosts: { 'cp-1': { ...empty(), files: { '/etc/kubernetes/admin.conf': '# kubeconfig адміністратора, сервер https://lb.lab.example:6443\n', '/etc/kubernetes/kubelet.conf': '# kubeconfig для kubelet\n' }, services: { kubelet: { active: true, enabled: true }, containerd: { active: true, enabled: true } } }, 'cp-2': empty(), 'cp-3': empty() },
        });
      },
      check(c) {
        const ok = (n) => !!c.w.objs[`Node//${n}`] && c.w.objs[`Node//${n}`].metadata.labels['node-role.kubernetes.io/control-plane'] !== undefined && c.nodeReady(n);
        const etcd = c.pods('kube-system').filter((p) => p.metadata.labels?.component === 'etcd').length;
        return [
          [ok('cp-2'), 'cp-2 приєднано як control plane, стан Ready'],
          [ok('cp-3'), 'cp-3 приєднано як control plane, стан Ready'],
          [ok('cp-1') && etcd === 3, 'У кластері etcd три учасники'],
          [(c.w.hosts['cp-1'].files[`${HOME}quorum.txt`] || '').trim() === '1', 'quorum.txt: скільки нод можна втратити'],
        ];
      },
      hint: 'Потрібні дві речі з <code>cp-1</code>: звичайна команда join (<code>kubeadm token create --print-join-command</code>) і свіжий ключ сертифікатів (<code>kubeadm init phase upload-certs --upload-certs</code>). До join допиши <code>--control-plane --certificate-key …</code>. etcd потребує більшості: порахуй її для трьох учасників.',
      solution: 'ssh cp-1\nk get nodes\nsudo kubeadm init phase upload-certs --upload-certs\nsudo kubeadm token create --print-join-command\nexit\nssh cp-2\nsudo JOIN\nexit\nssh cp-3\nsudo JOIN\nexit\nssh cp-1\nk get nodes\nk get pods -n kube-system -l component=etcd\necho 1 > quorum.txt'
        .replace(/JOIN/g, 'kubeadm join lb.lab.example:6443 --token r7wq2m.4xk9tz0v8cnb3hdl --discovery-token-ca-cert-hash sha256:4c1e7f0b9a35d2688e41c07f5bd9136a2e80f4d7c65b19a3f2087e6d4b5c9a10 --control-plane --certificate-key 9d27b1e04f8c63a5d0721be94c3f86a5517ec20d8b49f36a0c5e71d284b6f93a'),
      why: 'Без <code>--control-plane</code> нода стала б звичайним воркером. Нова control plane бере спільні сертифікати із Secret <code>kubeadm-certs</code>, а він живе лише дві години, тому ключ довелося створити заново. Для трьох учасників etcd більшість це два, отже втратити можна одного. З двома учасниками не можна було б утратити жодного. У справжньому кластері токен і ключ щоразу інші: бери їх із виводу команд.',
    },
    {
      after: 'crd', id: 'cni', weight: 2, domain: 'Cluster Architecture', title: 'Нода без мережі', host: 'lab-ext', minutes: 8,
      text: [
        'Після обслуговування нода <code>worker-2</code> у стані <code>NotReady</code>, а под <code>probe</code> на ній не запускається.',
        '1. Полагодь мережевий плагін (CNI) на ноді: <code>worker-2</code> має стати <code>Ready</code>, а <code>probe</code> запрацювати. Програми плагіна лежать у <code>/opt/cni/bin</code>, їх не змінюй.',
        '2. <code>crictl</code> на <code>worker-2</code> звертається не до того runtime. Налаштуй його на сокет containerd <code>/run/containerd/containerd.sock</code>, щоб <code>sudo crictl ps</code> працював без додаткових прапорців.',
        '3. Для однієї StorageClass у кластері немає CSI-драйвера. Її ім’я запиши в <code>~/csi.txt</code> на <code>lab-ext</code>.',
        'kubectl працює на <code>lab-ext</code>, на ноду заходь із базового хоста: <code>ssh worker-2</code>.',
      ],
      world: () => {
        const bin = Object.fromEntries(['bridge', 'host-local', 'loopback', 'portmap'].map((b) => [`/opt/cni/bin/${b}`, '(програма)\n']));
        const net = (cl) => readCni(cl.w.hosts['worker-2'].files);
        return world('lab-ext', [
          daemon('kube-proxy', 'registry.k8s.io/kube-proxy:v1.37.0', [{ operator: 'Exists' }]), on('worker-2', pod('probe', 'default', { app: 'probe' }, 'nginx:1.29')), on('worker-1', pod('web', 'default', { app: 'web' }, 'nginx:1.29')),
          sc('fast', 'block.csi.lab.example'), sc('shared', 'files.csi.lab.example'), sc('archive', 'tape.csi.lab.example'), driver('block.csi.lab.example', true), driver('files.csi.lab.example', false),
        ], {
          nodes: [tainted(node('cp-1', true), CP_TAINT), node('worker-1'), node('worker-2')],
          cni: (cl, n) => (n === 'worker-2' ? net(cl).init || null : null), sandbox: (cl, p) => (cl.nodeFor(p) === 'worker-2' ? net(cl).add : null),
          hosts: { 'worker-2': {
            files: { [`${NET_D}10-lab-net.conflist.bak`]: CONFLIST, '/etc/crictl.yaml': 'runtime-endpoint: unix:///var/run/cri-dockerd.sock\ntimeout: 10\n', ...bin },
            services: { kubelet: { active: true, enabled: true, live: (w) => { const e = readCni(w.hosts['worker-2'].files); return e.init ? [`kubelet[911]: "Container runtime network not ready" networkReady="NetworkReady=false reason:NetworkPluginNotReady message:Network plugin returns error: ${e.init}"`] : e.add ? [`kubelet[911]: "Error syncing pod, skipping" err="failed to create pod sandbox: plugin type="cni" failed (add): ${e.add}" pod="default/probe"`] : []; } }, containerd: { active: true, enabled: true } },
            containers: (w) => { const e = readCni(w.hosts['worker-2'].files); return [{ name: 'kube-proxy', up: true, attempt: 0, log: 'kube-proxy: caches are synced' }, ...(e.init || e.add ? [] : [{ name: 'probe', up: true, attempt: 0, log: 'nginx: ready' }])]; },
          } },
        });
      },
      check(c) {
        const files = c.w.hosts['worker-2'].files, p = find(c, 'probe', 'default'), up = c.nodeReady('worker-2');
        return [
          [up, 'Нода worker-2 у стані Ready'],
          [up && !!p && p.spec.nodeName === 'worker-2' && c.ready(p) && files['/opt/cni/bin/brigde'] === undefined, 'Под probe працює на worker-2'],
          [/^(unix:\/\/)?\/(var\/)?run\/containerd\/containerd\.sock$/.test(endpointOf(files) || ''), 'crictl на worker-2 звертається до containerd'],
          [(c.w.hosts['lab-ext'].files[`${HOME}csi.txt`] || '').trim() === 'archive', 'csi.txt: StorageClass без CSI-драйвера'],
        ];
      },
      hint: 'Причину <code>NotReady</code> покаже <code>k describe node worker-2</code>. Runtime читає з <code>/etc/cni/net.d</code> лише файли <code>.conf</code>, <code>.conflist</code> і <code>.json</code>. Коли нода стане <code>Ready</code>, подивись події пода <code>probe</code>: назва в полі <code>type</code> має збігатися з програмою в <code>/opt/cni/bin</code>. Для третього пункту порівняй <code>k get sc</code> і <code>k get csidrivers</code>.',
      solution: 'ssh lab-ext\nk get nodes\nk describe node worker-2\nk get sc\nk get csidrivers\necho archive > csi.txt\nexit\nssh worker-2\nsudo -i\nls /etc/cni/net.d\nmv /etc/cni/net.d/10-lab-net.conflist.bak /etc/cni/net.d/10-lab-net.conflist\ncat /etc/cni/net.d/10-lab-net.conflist\nls /opt/cni/bin\nsed -i \'s/brigde/bridge/\' /etc/cni/net.d/10-lab-net.conflist\ncat /etc/crictl.yaml\nsed -i \'s#cri-dockerd.sock#containerd/containerd.sock#\' /etc/crictl.yaml\ncrictl ps\nexit\nexit\nssh lab-ext\nk get nodes\nk describe pod probe\nk get pods -o wide',
      why: 'Поломок у CNI дві, і видно їх по черзі. Без файлу конфігурації вся нода <code>NotReady</code>. З файлом нода вже <code>Ready</code>, але поди застрягають у <code>ContainerCreating</code>, бо програми <code>brigde</code> не існує. kubelet і crictl це різні клієнти CRI: kubelet міг працювати, хоч crictl дивився на чужий сокет. А PVC з класом без драйвера назавжди лишився б у <code>Pending</code>.',
    },
    {
      after: 'cni', id: 'podnet', weight: 3, domain: 'Services & Networking', title: 'Поди не бачать одне одного', host: 'lab-podnet', minutes: 7,
      text: [
        'У namespace <code>ml</code> под <code>front</code> не може під’єднатися до пода <code>model</code> на порт <code>9000</code> за його адресою. Поди працюють на різних нодах.',
        '1. Адресу пода <code>model</code> запиши в <code>~/model-ip.txt</code>.',
        '2. Знайди причину й полагодь зв’язок між нодами.',
        'Поди в <code>ml</code> не змінюй і не перенось. Taint на <code>worker-2</code> поставили навмисно, він має лишитися.',
      ],
      world: () => {
        const tol = { tolerations: [{ ...ML, operator: 'Equal' }] };
        return world('lab-podnet', [
          ns('ml'), on('worker-1', pod('front', 'ml', { app: 'front' }, 'busybox:1.37')), on('worker-2', pod('model', 'ml', { app: 'model' }, 'registry.lab.example/model:0.7'), tol), on('worker-2', pod('model-debug', 'ml', { app: 'debug' }, 'busybox:1.37'), tol),
          daemon('lab-net', AGENT, CP_ONLY), daemon('kube-proxy', 'registry.k8s.io/kube-proxy:v1.37.0', [{ operator: 'Exists' }]),
        ], {
          nodes: [tainted(node('cp-1', true), CP_TAINT), node('worker-1'), tainted(node('worker-2'), ML)], agent: 'lab-net', apps: { 'registry.lab.example/model:0.7': { name: 'model', port: 9000, paths: { '/': 200 } } },
          logs: (cl, p) => (p.metadata.labels['k8s-app'] === 'lab-net' ? `lab-net: running on ${p.spec.nodeName}\nlab-net: routes to nodes: ${cl.raw('Node').map((n) => n.metadata.name).filter((n) => n !== p.spec.nodeName && cl.agentOn(n)).join(', ') || 'none'}` : null),
        });
      },
      check(c) {
        const a = find(c, 'front', 'ml'), b = find(c, 'model', 'ml'), ds = c.w.objs['DaemonSet/kube-system/lab-net'];
        const ok = !!a && !!b && a.spec.nodeName === 'worker-1' && b.spec.nodeName === 'worker-2' && !c.connect(a, ipOf(b), 9000);
        return [
          [!!b && (c.w.hosts['lab-podnet'].files[`${HOME}model-ip.txt`] || '').trim() === ipOf(b), 'model-ip.txt: адреса пода model'],
          [ok, 'front під’єднується до model на порт 9000'],
          [ok && !!ds && ['cp-1', 'worker-1', 'worker-2'].every((n) => c.agentOn(n)), 'Мережевий плагін працює на всіх трьох нодах'],
          [ok && (c.w.objs['Node//worker-2'].spec?.taints || []).some((t) => t.key === ML.key && t.value === ML.value && t.effect === ML.effect), 'Taint на worker-2 лишився'],
        ];
      },
      hint: 'Звузь пошук: чи працює <code>nc</code> до <code>model</code> з пода <code>model-debug</code> на тій самій ноді? Якщо так, проблема між нодами, а за цей шлях відповідає мережевий плагін. Подивись <code>k get ds -n kube-system</code> і на яких нодах є його поди. Чого йому бракує, щоб потрапити на <code>worker-2</code>?',
      solution: 'ssh lab-podnet\nk get pods -n ml -o wide\nk get pod model -n ml -o wide\necho MODEL_IP > model-ip.txt\nk exec front -n ml -- nc -zv -w 2 MODEL_IP 9000\nk exec model-debug -n ml -- nc -zv -w 2 MODEL_IP 9000\nk get ds -n kube-system\nk get pods -n kube-system -o wide\nk describe node worker-2\nk patch ds lab-net -n kube-system --type=json -p \'[{"op":"add","path":"/spec/template/spec/tolerations/-","value":{"operator":"Exists"}}]\'\nk rollout status ds lab-net -n kube-system\nk exec front -n ml -- nc -zv -w 2 MODEL_IP 9000'
        .replace(/MODEL_IP/g, ipOf(on('worker-2', pod('model', 'ml', {}, '')))),
      why: 'Под плагіна має працювати на кожній ноді, бо саме він прокладає маршрути до інших. Taint <code>dedicated=ml</code> не пустив його на <code>worker-2</code>, тож поди всередині ноди бачилися, а між нодами ні. Тому системні DaemonSet зазвичай мають toleration <code>operator: Exists</code> без ключа: він приймає будь-який taint. Порівняй із <code>kube-proxy</code>, у якого він є.',
    },
  ]);
})();
