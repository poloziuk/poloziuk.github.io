/* Доповнення до симулятора: підготовка ноди, kubeadm init і join, DaemonSet, CNI та crictl.yaml.
 *
 * host.kernel, host.swap: стан ядра ноди. host.kubeadm: версія kubeadm, якою тут можна створити кластер або приєднати ноду.
 * world.cluster = { first, endpoint, hash, tokens, certKey }: кластер, який створив kubeadm.
 * world.cni(cl, нода) повертає причину, чому мережа ноди не готова; world.sandbox(cl, под) причину, чому под не отримав мережу.
 * world.agent: ім’я DaemonSet мережевого плагіна, без пода якого нода не має маршрутів до інших нод. */
(function () {
  const { Cluster, KINDS, COLS, COMMANDS, VALIDATE, DESCRIBE, tolerates, fitsLabels, die, table, hash } = window.KubeSim;
  const P = Cluster.prototype;

  // ---------- DaemonSet ----------

  KINDS.DaemonSet = ['daemonsets', ['ds'], true, 'apps/v1'];
  KINDS.CSIDriver = ['csidrivers', [], false, 'storage.k8s.io/v1'];
  VALIDATE.DaemonSet = (o, tools, cl) => { if (o.spec.replicas !== undefined) tools.strict(o.spec, ['selector', 'template', 'updateStrategy', 'minReadySeconds', 'revisionHistoryLimit'], 'spec'); VALIDATE.Deployment(o, tools, cl); };
  P.daemonNodes = function (d) {
    const spec = d.spec.template.spec, tol = spec.tolerations || [];
    return this.raw('Node').filter((n) => fitsLabels(spec, n.metadata.labels || {}) && (n.spec?.taints || []).every((t) => t.effect === 'PreferNoSchedule' || t.key.startsWith('node.kubernetes.io/') || tol.some((x) => tolerates(t, x))));
  };
  const pods = P.pods;
  P.pods = function (ns) {
    const sets = this.raw('DaemonSet', ns);
    return sets.length ? [...pods.call(this, ns), ...sets.flatMap((d) => this.daemonNodes(d).map((n) => {
      const { name, namespace } = d.metadata, tpl = d.spec.template;
      return { apiVersion: 'v1', kind: 'Pod', metadata: { name: `${name}-${hash(name + n.metadata.name + JSON.stringify(tpl)).slice(0, 5)}`, namespace, labels: { ...tpl.metadata.labels }, ownerReferences: [{ apiVersion: 'apps/v1', kind: 'DaemonSet', name }] }, spec: { ...tpl.spec, nodeName: n.metadata.name }, _age: this.age(this.key('DaemonSet', namespace, name)), _owned: true };
    }))] : pods.call(this, ns);
  };
  const counts = (c, d) => { const want = c.daemonNodes(d).length; return [want, c.running(d)]; };
  COLS.DaemonSet = { head: ['NAME', 'DESIRED', 'CURRENT', 'READY', 'UP-TO-DATE', 'AVAILABLE', 'NODE SELECTOR', 'AGE'], row: (c, d) => { const [want, up] = counts(c, d); return [d.metadata.name, want, want, up, want, up, Object.entries(d.spec.template.spec.nodeSelector || {}).map((x) => x.join('=')).join(',') || '<none>', c.age(c.key('DaemonSet', d.metadata.namespace, d.metadata.name))]; } };
  DESCRIBE.DaemonSet = (c, d) => { const [want, up] = counts(c, d); return [`Desired Number of Nodes Scheduled: ${want}`, `Pods Ready:   ${up}`]; };
  COLS.CSIDriver = { head: ['NAME', 'ATTACHREQUIRED', 'PODINFOONMOUNT', 'MODES', 'AGE'], row: (c, o) => [o.metadata.name, String(o.spec.attachRequired ?? true), String(!!o.spec.podInfoOnMount), (o.spec.volumeLifecycleModes || ['Persistent']).join(','), '14d'] };

  // ---------- мережа нод і подів ----------

  const nodeReady = P.nodeReady;
  P.nodeReady = function (name) { return nodeReady.call(this, name) && !this.w.cni?.(this, name); };
  const status = P.podStatus;
  P.podStatus = function (p) {
    const s = status.call(this, p);
    if (s[0] !== 'Running' || p.spec.hostNetwork || !(this.w.cni || this.w.sandbox)) return s;
    const why = this.w.cni?.(this, this.nodeFor(p));
    if (why && !p.spec.nodeName) { const n = this.raw('Node').length; return ['Pending', `0/${n} nodes are available: ${n} node(s) had untolerated taint(s) {node.kubernetes.io/not-ready: }.`]; }
    const no = why || this.w.sandbox?.(this, p);
    return no ? ['ContainerCreating', `Failed to create pod sandbox: plugin type="cni" failed (add): ${no}`] : s;
  };
  P.agentOn = function (node, name = this.w.agent) { return this.pods('kube-system').some((p) => p.spec.nodeName === node && p.metadata.ownerReferences?.[0].name === name && this.ready(p)); };
  /* Поди на різних нодах бачаться, лише якщо мережевий плагін працює на обох. */
  P.apart = function (a, b) {
    const [x, y] = [a, b].map((p) => this.nodeFor(p));
    return !!this.w.agent && x !== y && !(this.agentOn(x) && this.agentOn(y));
  };

  // ---------- ядро, swap, файли ----------

  const kernelOf = (sh) => sh.w.hosts[sh.host].kernel || die('sysctl: у цьому завданні параметри ядра чіпати не потрібно');
  const needRoot = (root, m) => { if (!root) die(m); };
  function settings(text) {
    return Object.fromEntries(String(text || '').split('\n').map((l) => l.trim()).filter((l) => l && !/^[#;]/.test(l) && l.includes('=')).map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim().replace(/\//g, '.'), l.slice(i + 1).trim()]; }));
  }
  /* Що встановить sysctl --system, тобто і перезавантаження. */
  const bootKernel = (files) => Object.assign({}, ...Object.keys(files).filter((p) => /^\/etc\/sysctl\.d\/[^/]+\.conf$/.test(p)).sort().map((p) => settings(files[p])), settings(files['/etc/sysctl.conf']));
  COMMANDS.sysctl = (sh, a, root) => {
    const K = kernelOf(sh), denied = 'sysctl: permission denied on key (потрібен sudo)';
    const load = (vals) => { needRoot(root, denied); return Object.entries(vals).map(([k, v]) => { K[k] = v; return `${k} = ${v}`; }).join('\n'); };
    if (a.includes('--system')) return load(bootKernel(sh.files));
    if (a[0] === '-p' || a[0] === '--load') return load(settings(sh.read(a[1] || '/etc/sysctl.conf')));
    const keys = a.filter((x) => !x.startsWith('-'));
    if (!keys.length) die('usage: sysctl <ключ> | sysctl -w ключ=значення | sysctl --system');
    return keys.map((x) => {
      if (x.includes('=')) return load(settings(x));
      const k = x.replace(/\//g, '.');
      return K[k] === undefined ? die(`sysctl: cannot stat /proc/sys/${k.replace(/\./g, '/')}: No such file or directory`) : a.includes('-n') ? K[k] : `${k} = ${K[k]}`;
    }).join('\n');
  };
  const swapLines = (files) => String(files['/etc/fstab'] || '').split('\n').filter((l) => !/^\s*#/.test(l) && l.trim().split(/\s+/)[2] === 'swap');
  COMMANDS.swapoff = (sh, a, root) => {
    needRoot(root, 'swapoff: Not superuser.');
    if (!a.length) die('usage: swapoff -a');
    sh.w.hosts[sh.host].swap = false;
    return '';
  };
  COMMANDS.swapon = (sh, a, root) => {
    const h = sh.w.hosts[sh.host];
    if (a.includes('-a')) { needRoot(root, 'swapon: Not superuser.'); h.swap = swapLines(sh.files).length > 0; return ''; }
    return h.swap ? 'NAME      TYPE SIZE USED PRIO\n/swap.img file   2G   0B   -2' : '';
  };
  COMMANDS.free = (sh) => `               total        used        free\nMem:           3.8Gi       0.6Gi       3.2Gi\nSwap:          ${sh.w.hosts[sh.host].swap ? '2.0Gi          0B       2.0Gi' : '   0B          0B          0B'}`;
  COMMANDS.modprobe = (sh, a, root) => { needRoot(root, 'modprobe: ERROR: Operation not permitted'); return ''; };
  COMMANDS.tee = (sh, a, root, stdin) => {
    const text = (stdin ?? die('tee: потрібні дані через |')) + (sh.prevRaw ? '' : '\n');
    a.filter((x) => !x.startsWith('-')).forEach((p) => {
      if (!sh.canWrite(p, root)) die(`tee: ${p}: Permission denied`);
      sh.needDir(p);
      sh.files[sh.path(p)] = (a.includes('-a') ? sh.files[sh.path(p)] || '' : '') + text;
    });
    return stdin;
  };
  COMMANDS.id = (sh, a, root) => (a.length ? (root ? '0' : '1000') : root ? 'uid=0(root) gid=0(root)' : 'uid=1000(candidate) gid=1000(candidate)');
  COMMANDS.chown = (sh, a, root) => {
    const file = a[a.length - 1];
    if (a.length < 2) die('chown: missing operand');
    needRoot(root, `chown: changing ownership of '${file}': Operation not permitted`);
    const own = sh.w.hosts[sh.host].rootOwned || {}, at = sh.path(file);
    Object.keys(own).filter((p) => p === at || p.startsWith(`${at}/`)).forEach((p) => { if (!/^(root|0)\b/.test(a.find((x) => !x.startsWith('-')))) delete own[p]; });
    return '';
  };
  const RUNC = "[plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.runc.options]";
  const containerdConfig = (disabled = '') => ['version = 3', `disabled_plugins = [${disabled}]`, '', "[plugins.'io.containerd.cri.v1.runtime'.cni]", "  bin_dirs = ['/opt/cni/bin']", "  conf_dir = '/etc/cni/net.d'", '', "[plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.runc]", "  runtime_type = 'io.containerd.runc.v2'", '', RUNC, '  SystemdCgroup = false', ''].join('\n');
  COMMANDS.containerd = (sh, a) => (a[0] === 'config' && a[1] === 'default' ? containerdConfig().trimEnd() : a[0] === '--version' ? 'containerd github.com/containerd/containerd/v2 v2.1.4' : die('containerd запускає systemd. У симуляторі є containerd config default'));
  /* Чи вмикає конфігурація CRI та systemd cgroup. */
  function containerdOk(text) {
    let section = '', systemd = false;
    String(text || '').split('\n').map((l) => l.replace(/#.*/, '').trim()).forEach((l) => { if (/^\[/.test(l)) section = l; else if (/runc\.options\]$/.test(section) && /^SystemdCgroup\s*=/.test(l)) systemd = /=\s*true$/.test(l); });
    const off = (String(text || '').match(/^\s*disabled_plugins\s*=\s*\[([^\]]*)\]/m) || [])[1] || '';
    return { cri: !/["'](io\.containerd\.grpc\.v1\.)?cri["']/.test(off), systemd };
  }

  // ---------- crictl.yaml ----------

  const crictl = COMMANDS.crictl;
  COMMANDS.crictl = (sh, a, root) => {
    const conf = '/etc/crictl.yaml', args = [];
    let at = (String(sh.files[conf] || '').match(/^\s*runtime-endpoint:\s*["']?([^\s"']+)/m) || [])[1];
    for (let i = 0; i < a.length; i++) { const m = a[i].match(/^(?:--runtime-endpoint|-r)(?:=(.*))?$/); if (m) at = m[1] || a[++i]; else args.push(a[i]); }
    if (args[0] === 'config') {
      const [, v] = args.join(' ').match(/runtime-endpoint[= ](\S+)/) || die('у симуляторі є crictl config --set runtime-endpoint=<адреса>');
      needRoot(root, `FATA[0000] open ${conf}: permission denied`);
      sh.files[conf] = `runtime-endpoint: ${v}\n`;
      return '';
    }
    if (at && !/^(unix:\/\/)?\/(var\/)?run\/containerd\/containerd\.sock$/.test(at)) die(`FATA[0000] validate service connection: validate CRI v1 runtime API for endpoint "${at}": rpc error: code = Unavailable desc = connection error: desc = "transport: Error while dialing: dial unix ${at.replace('unix://', '')}: connect: no such file or directory"`);
    return crictl(sh, args, root);
  };

  // ---------- kubeadm ----------

  const SWITCH = ['upload-certs', 'control-plane', 'print-join-command', 'force', 'f', 'h', 'help', 'skip-token-print'];
  function parse(a) {
    const pos = [], f = {};
    for (let i = 0; i < a.length; i++) {
      const m = a[i].match(/^--?([a-z][\w-]*)(?:=([\s\S]*))?$/);
      if (!m) pos.push(a[i]); else f[m[1]] = m[2] ?? (SWITCH.includes(m[1]) ? 'true' : a[++i] ?? die(`error: flag needs an argument: ${a[i - 1]}`));
    }
    return { pos, f };
  }
  const preflight = (...lines) => die(`[preflight] Running pre-flight checks\nerror execution phase preflight: [preflight] Some fatal errors occurred:\n${lines.map((l) => `\t[ERROR ${l}`).join('\n')}`);
  const CONTROL = ['etcd', 'kube-apiserver', 'kube-controller-manager', 'kube-scheduler'];
  const staticPod = (c, node, v) => ({ apiVersion: 'v1', kind: 'Pod', metadata: { name: `${c}-${node}`, namespace: 'kube-system', labels: { component: c, tier: 'control-plane' }, ownerReferences: [{ kind: 'Node', name: node }] }, spec: { nodeName: node, hostNetwork: true, containers: [{ name: c, image: `registry.k8s.io/${c}:${c === 'etcd' ? '3.6.5-0' : 'v' + v}` }] } });
  const nodeObj = (name, cp, v) => ({ apiVersion: 'v1', kind: 'Node', metadata: { name, labels: { 'kubernetes.io/hostname': name, ...(cp ? { 'node-role.kubernetes.io/control-plane': '' } : {}) } }, ...(cp ? { spec: { taints: [{ key: 'node-role.kubernetes.io/control-plane', effect: 'NoSchedule' }] } } : {}), status: { nodeInfo: { kubeletVersion: `v${v}` } } });
  const daemon = (name, image, tolerations, extra = {}) => ({ apiVersion: 'apps/v1', kind: 'DaemonSet', metadata: { name, namespace: 'kube-system', labels: { 'k8s-app': name } }, spec: { selector: { matchLabels: { 'k8s-app': name } }, template: { metadata: { labels: { 'k8s-app': name } }, spec: { hostNetwork: true, tolerations, containers: [{ name, image }], ...extra } } } });
  const HASH = 'sha256:4c1e7f0b9a35d2688e41c07f5bd9136a2e80f4d7c65b19a3f2087e6d4b5c9a10';
  const CERT_KEY = '9d27b1e04f8c63a5d0721be94c3f86a5517ec20d8b49f36a0c5e71d284b6f93a';
  const newToken = (C) => { const t = `r7wq2m.4xk9tz0v8cnb3hd${'lmnpqrstvw'[C.tokens.length % 10]}`; C.tokens.push(t); return t; };
  const joinLine = (C, t) => `kubeadm join ${C.endpoint} --token ${t} --discovery-token-ca-cert-hash ${C.hash}`;
  const newCluster = (first, endpoint) => ({ first, endpoint, hash: HASH, tokens: [], certKey: null });
  const startKubelet = (h) => { h.services = h.services || {}; h.services.kubelet = { ...h.services.kubelet, active: true, failed: false, enabled: true }; };

  function init(sh, f, v) {
    const w = sh.w, h = w.hosts[sh.host], known = ['pod-network-cidr', 'apiserver-advertise-address', 'control-plane-endpoint', 'upload-certs', 'kubernetes-version', 'service-cidr', 'cri-socket', 'node-name', 'token', 'ignore-preflight-errors', 'skip-token-print', 'v'];
    const bad = Object.keys(f).find((k) => !known.includes(k));
    if (bad) die(`error: unknown flag: --${bad} (або симулятор його не вміє)`);
    if (w.cluster) preflight('Port-6443]: Port 6443 is in use', 'FileAvailable--etc-kubernetes-manifests-kube-apiserver.yaml]: /etc/kubernetes/manifests/kube-apiserver.yaml already exists');
    const cidr = f['pod-network-cidr'];
    if (cidr !== undefined && !/^\d+(\.\d+){3}\/\d+$/.test(cidr)) die(`podSubnet: Invalid value: "${cidr}": couldn't parse subnet`);
    const end = f['control-plane-endpoint'];
    const C = w.cluster = newCluster(sh.host, end ? (end.includes(':') ? end : `${end}:6443`) : `${f['apiserver-advertise-address'] || w.nodeIP}:6443`);
    w.podCIDR = cidr;
    Object.assign(h.files, { '/etc/kubernetes/admin.conf': `apiVersion: v1\nkind: Config\n# kubeconfig адміністратора, сервер https://${C.endpoint}\n`, '/etc/kubernetes/kubelet.conf': '# kubeconfig для kubelet\n' });
    CONTROL.forEach((c) => { h.files[`/etc/kubernetes/manifests/${c}.yaml`] = `# static pod ${c}\n`; });
    startKubelet(h);
    [nodeObj(sh.host, true, v), ...CONTROL.map((c) => staticPod(c, sh.host, v)), daemon('kube-proxy', `registry.k8s.io/kube-proxy:v${v}`, [{ operator: 'Exists' }]),
      { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'kubeadm-config', namespace: 'kube-system' }, data: { ClusterConfiguration: `kubernetesVersion: v${v}\nnetworking:\n  dnsDomain: cluster.local\n${cidr ? `  podSubnet: ${cidr}\n` : ''}  serviceSubnet: ${f['service-cidr'] || '10.96.0.0/12'}\n` } },
      { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'coredns', namespace: 'kube-system', labels: { 'k8s-app': 'kube-dns' } }, spec: { replicas: 2, selector: { matchLabels: { 'k8s-app': 'kube-dns' } }, template: { metadata: { labels: { 'k8s-app': 'kube-dns' } }, spec: { containers: [{ name: 'coredns', image: 'registry.k8s.io/coredns/coredns:v1.14.6' }] } } } },
    ].forEach((o) => sh.cl.put(o, 'apply'));
    if (f['upload-certs']) C.certKey = CERT_KEY;
    return ['[preflight] Running pre-flight checks', '[certs] Using certificateDir folder "/etc/kubernetes/pki"', '[control-plane] Creating static Pod manifests in "/etc/kubernetes/manifests"', '[addons] Applied essential addon: CoreDNS', '[addons] Applied essential addon: kube-proxy', '',
      'Your Kubernetes control-plane has initialized successfully!', '', 'To start using your cluster, you need to run the following as a regular user:', '', '  mkdir -p $HOME/.kube', '  sudo cp -i /etc/kubernetes/admin.conf $HOME/.kube/config', '  sudo chown $(id -u):$(id -g) $HOME/.kube/config', '',
      'You should now deploy a pod network to the cluster.', '', ...(f['upload-certs'] ? ['You can now join any number of control-plane nodes running the following command on each as root:', '', `${joinLine(C, C.tokens[0] || newToken(C))} --control-plane --certificate-key ${C.certKey}`, ''] : []), 'Then you can join any number of worker nodes by running the following on each as root:', '', joinLine(C, C.tokens[0] || newToken(C))].join('\n');
  }

  function join(sh, pos, f, v) {
    const w = sh.w, h = w.hosts[sh.host], C = w.cluster, cp = !!f['control-plane'];
    const to = pos[1] || die('error: discovery: Invalid value: "": bootstrapToken or file must be set (потрібна адреса API-сервера)');
    if (sh.host === C?.first || h.files['/etc/kubernetes/kubelet.conf'] !== undefined) preflight('FileAvailable--etc-kubernetes-kubelet.conf]: /etc/kubernetes/kubelet.conf already exists', 'Port-10250]: Port 10250 is in use');
    if (!C || to !== C.endpoint) die(`error execution phase preflight: couldn't validate the identity of the API Server: failed to request the cluster-info ConfigMap: Get "https://${to}/api/v1/namespaces/kube-public/configmaps/cluster-info": dial tcp: connect: connection refused`);
    if (!f.token) die('error: discovery.bootstrapToken.token: Invalid value: "": the bootstrap token is invalid');
    if (!C.tokens.includes(f.token)) die(`error execution phase preflight: couldn't validate the identity of the API Server: could not find a JWS signature in the cluster-info ConfigMap for token ID "${f.token.split('.')[0]}"`);
    if (f['discovery-token-ca-cert-hash'] !== C.hash) die('error execution phase preflight: couldn\'t validate the identity of the API Server: cluster CA found in cluster-info ConfigMap is invalid: none of the public keys are pinned');
    if (cp && !f['certificate-key']) die('error execution phase preflight: one or more conditions for hosting a new control plane instance is not satisfied.\n[failure loading certificate for CA: couldn\'t load the certificate file /etc/kubernetes/pki/ca.crt: no such file or directory]\nPlease ensure that the certificates that must be shared among control plane instances are provided.');
    if (cp && !C.certKey) die('error execution phase control-plane-prepare/download-certs: error downloading certs: error downloading the secret: Secret "kubeadm-certs" was not found in the "kube-system" Namespace. This Secret might have expired. Please, run `kubeadm init phase upload-certs --upload-certs` on a control plane to generate a new one');
    if (cp && f['certificate-key'] !== C.certKey) die('error execution phase control-plane-prepare/download-certs: error downloading certs: error decoding secret data with provided key: cipher: message authentication failed');
    h.files['/etc/kubernetes/kubelet.conf'] = '# kubeconfig для kubelet\n';
    startKubelet(h);
    [nodeObj(sh.host, cp, v), ...(cp ? CONTROL.map((c) => staticPod(c, sh.host, v)) : [])].forEach((o) => sh.cl.put(o, 'apply'));
    return cp ? '[etcd] Creating static Pod manifest for "etcd"\n\nThis node has joined the cluster and a new control plane instance was created:\n\n* Certificate signing request was sent to apiserver and approval was received.\n* Control plane label and taint were applied to the new node.\n* A new etcd member was added to the local/stacked etcd cluster.'
      : 'This node has joined the cluster:\n* Certificate signing request was sent to apiserver and a response was received.\n* The Kubelet was informed of the new secure connection details.';
  }

  function reset(sh, f) {
    const w = sh.w, h = w.hosts[sh.host], first = sh.host === w.cluster?.first;
    if (!f.f && !f.force) die('[reset] Are you sure you want to proceed? [y/N]: симулятор не ставить запитань, додай -f');
    if (first && w.keep) die('error: на цій ноді живе весь кластер. У цьому завданні її скидати не можна');
    Object.keys(h.files).filter((p) => p.startsWith('/etc/kubernetes/')).forEach((p) => delete h.files[p]);
    Object.entries(w.objs).forEach(([k, o]) => { if (first ? o.kind !== 'Namespace' : k === `Node//${sh.host}` || (o.kind === 'Pod' && o.spec.nodeName === sh.host)) delete w.objs[k]; });
    if (first) { w.cluster = null; w.podCIDR = undefined; }
    if (h.services?.kubelet) h.services.kubelet.active = false;
    return '[reset] Stopping the kubelet service\n[reset] Deleting contents of directories: [/etc/kubernetes/manifests /etc/kubernetes/pki]\n\nThe reset process does not clean CNI configuration or your kubeconfig files.';
  }

  const upgrade = COMMANDS.kubeadm;
  COMMANDS.kubeadm = (sh, a, root) => {
    const w = sh.w, v = w.hosts[sh.host].kubeadm;
    if (!v) return upgrade(sh, a, root);
    const { pos, f } = parse(a), C = w.cluster, master = C?.first === sh.host || (C && w.objs[`Pod/kube-system/etcd-${sh.host}`]);
    const asRoot = () => needRoot(root, 'error execution phase preflight: [preflight] Some fatal errors occurred:\n\t[ERROR IsPrivilegedUser]: user is not running as root');
    const admin = () => { if (!master) die('error: failed to load admin kubeconfig: open /etc/kubernetes/admin.conf: no such file or directory (цю команду виконують на control plane)'); if (!root) die('error: failed to load admin kubeconfig: open /etc/kubernetes/admin.conf: permission denied (потрібен sudo)'); };
    if (pos[0] === 'version') return f.o === 'short' || f.output === 'short' ? `v${v}` : `kubeadm version: &version.Info{GitVersion:"v${v}"}`;
    if (pos[0] === 'init' && pos[1] === 'phase') {
      if (pos[2] !== 'upload-certs') die('error: у симуляторі є kubeadm init phase upload-certs --upload-certs');
      asRoot(); admin();
      if (!f['upload-certs']) return '[upload-certs] Skipping phase. Please see --upload-certs';
      C.certKey = CERT_KEY;
      return `[upload-certs] Storing the certificates in Secret "kubeadm-certs" in the "kube-system" Namespace\n[upload-certs] Using certificate key:\n${CERT_KEY}`;
    }
    if (pos[0] === 'init') { asRoot(); return init(sh, f, v); }
    if (pos[0] === 'join') { asRoot(); return join(sh, pos, f, v); }
    if (pos[0] === 'reset') { asRoot(); return reset(sh, f); }
    if (pos[0] === 'certs' && pos[1] === 'certificate-key') return [...hash(`key${C?.tokens.length}`).repeat(7)].slice(0, 64).map((c) => (c.charCodeAt(0) % 16).toString(16)).join('');
    if (pos[0] === 'token') {
      admin();
      if (pos[1] === 'create') { const t = newToken(C); return f['print-join-command'] ? joinLine(C, t) : t; }
      if (pos[1] === 'list') return C.tokens.length ? table([['TOKEN', 'TTL', 'USAGES'], ...C.tokens.map((t) => [t, '23h', 'authentication,signing'])]) : '';
      if (pos[1] === 'delete') { const t = C.tokens.find((x) => pos[2] && x.startsWith(pos[2])) || die(`error: bootstrap token "${pos[2] || ''}" not found`); C.tokens.splice(C.tokens.indexOf(t), 1); return `bootstrap token "${t.split('.')[0]}" deleted`; }
    }
    return die('error: у цьому завданні є kubeadm version, init, init phase upload-certs, join, token create|list|delete, certs certificate-key, reset');
  };

  /* Чи знайде kubectl робочий kubeconfig. Повертає текст помилки або null. */
  function kubeAccess(sh, root, args) {
    const i = args.findIndex((x) => /^--kubeconfig(=|$)/.test(x));
    const p = sh.path((i >= 0 && (args[i].split('=')[1] || args[i + 1])) || sh.kubeconfig || (root ? '/root/.kube/config' : '/home/candidate/.kube/config'));
    const h = sh.w.hosts[sh.host];
    if (h.files[p] === undefined) return 'E: The connection to the server localhost:8080 was refused - did you specify the right host or port?';
    if (!root && (p.startsWith('/etc/kubernetes/') || h.rootOwned?.[p])) return `error: error loading config file "${p}": open ${p}: permission denied`;
    if (!sh.w.cluster || !h.files[p].includes(sh.w.cluster.endpoint)) return 'The connection to the server was refused - did you specify the right host or port?';
    return null;
  }

  Object.assign(window.KubeSim, { bootKernel, swapLines, containerdConfig, containerdOk, daemon, staticPod, newCluster, kubeAccess });
})();
