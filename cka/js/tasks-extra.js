/* Завдання CKA Practice, третя частина: Troubleshooting, Services & Networking і Storage. Умови власні. */
(function () {
  const { ns, node, pod, svc, world, deploy, add } = window.CKA_LIB;
  const { bytes } = window.KubeSim;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // ---------- хто їсть ресурси ----------
  const OLD_LOG = [
    'INFO  sync: connecting to ledger.finance:5432', 'INFO  sync: 1180 invoices to send', 'ERROR sync: invoice 4471: amount is null', 'INFO  sync: retry 1 of 1',
    'ERROR sync: invoice 4471: rejected, stopping batch', 'INFO  sync: exit code 1',
  ];
  const usagePod = (name, namespace, labels, image, nodeName) => { const p = pod(name, namespace, labels, image); p.spec.nodeName = nodeName; return p; };

  // ---------- сервіс cart ----------
  const CART = 'registry.lab.example/cart:3.1';
  const cartDeploy = () => deploy('cart', 'market', 2, { containers: [{ name: 'cart', image: CART, ports: [{ containerPort: 8000 }] }] });
  const from = (c, name, namespace) => c.pods(namespace).find((p) => p.metadata.name === name);

  // ---------- sidecar ----------
  const ORDERS_LOG = '/var/log/orders/app.log';
  const LINES = ['order 7001 accepted', 'order 7002 accepted', 'order 7003 rejected: empty basket'];
  const parts = (spec) => {
    const app = spec.containers.find((x) => x.name === 'orders');
    const side = [...spec.containers, ...(spec.initContainers || []).filter((x) => x.restartPolicy === 'Always')].find((x) => x.name === 'log-tail');
    const dir = (x) => (x?.volumeMounts || []).filter((m) => ORDERS_LOG.startsWith(m.mountPath.replace(/\/$/, '') + '/') && !m.subPath);
    const shared = dir(app).find((m) => (spec.volumes || []).some((v) => v.name === m.name && v.emptyDir !== undefined));
    const mount = shared && (side?.volumeMounts || []).find((m) => m.name === shared.name && !m.subPath);
    const file = mount && mount.mountPath.replace(/\/$/, '') + ORDERS_LOG.slice(shared.mountPath.replace(/\/$/, '').length);
    const cmd = [...(side?.command || []), ...(side?.args || [])].join(' ');
    return { app, side, shared, reads: !!file && /\btail\b/.test(cmd) && cmd.split(/[\s"']+/).includes(file), follows: /\s-\w*[fF]/.test(cmd), cmd };
  };

  // ---------- сховище ----------
  const DEFAULT = 'storageclass.kubernetes.io/is-default-class';
  const pv = (name, storage, path, claimRef) => ({ apiVersion: 'v1', kind: 'PersistentVolume', metadata: { name }, spec: { capacity: { storage }, accessModes: ['ReadWriteOnce'], persistentVolumeReclaimPolicy: 'Retain', storageClassName: 'manual', hostPath: { path }, ...(claimRef ? { claimRef } : {}) } });

  add([
    {
      after: 'apiserver', id: 'usage', weight: 4, domain: 'Troubleshooting', title: 'Хто з’їв ресурси', host: 'lab-usage', minutes: 6,
      text: [
        'Відповіді запиши у файли в домашній теці на <code>lab-usage</code>.',
        '1. Серед подів із міткою <code>team=data</code> у всіх namespace знайди той, що зараз використовує найбільше CPU. Його ім’я запиши в <code>hungry.txt</code>.',
        '2. Ім’я ноди, яка зараз використовує найбільше пам’яті, запиши в <code>node.txt</code>.',
        '3. Контейнер <code>sync</code> у поді <code>billing</code> (namespace <code>finance</code>) перезапускався. Рядки з <code>ERROR</code> з журналу його попереднього запуску запиши в <code>errors.txt</code>.',
      ],
      world: () => {
        const billing = usagePod('billing', 'finance', { app: 'billing' }, 'registry.lab.example/billing:5.0', 'worker-1');
        billing.spec.containers = [{ name: 'proxy', image: 'registry.lab.example/proxy:1.8' }, { name: 'sync', image: 'registry.lab.example/billing:5.0' }];
        return world('lab-usage', [
          ns('etl'), ns('bi'), ns('media'), ns('finance'), billing,
          usagePod('loader-a', 'etl', { app: 'loader', team: 'data' }, 'registry.lab.example/loader:2.2', 'worker-2'),
          usagePod('stream-join', 'etl', { app: 'stream', team: 'data' }, 'registry.lab.example/stream:1.4', 'worker-2'),
          usagePod('report-cube', 'bi', { app: 'cube', team: 'data' }, 'registry.lab.example/cube:0.9', 'worker-1'),
          usagePod('encoder', 'media', { app: 'encoder', team: 'video' }, 'registry.lab.example/encoder:7.1', 'worker-1'),
        ], {
          nodes: [node('cp-1', true), node('worker-1'), node('worker-2')], restarts: { 'finance/billing': 3 },
          usage: { 'etl/loader-a': [340, 2900], 'etl/stream-join': [620, 1750], 'bi/report-cube': [910, 420], 'media/encoder': [1450, 380], 'finance/billing': [35, 160] },
          logs: (cl, p, c, prev) => (p.metadata.name !== 'billing' ? null : c === 'sync' ? (prev ? OLD_LOG.join('\n') : 'INFO  sync: connecting to ledger.finance:5432\nINFO  sync: nothing to send, sleeping') : prev ? null : 'proxy: ready'),
        });
      },
      check(c) {
        const file = (n) => (c.w.hosts['lab-usage'].files[`/home/candidate/${n}`] || '').trim();
        return [
          [file('hungry.txt') === 'report-cube', 'hungry.txt: под із team=data, який використовує найбільше CPU'],
          [file('node.txt') === 'worker-2', 'node.txt: нода, яка використовує найбільше пам’яті'],
          [file('errors.txt') === OLD_LOG.filter((l) => l.includes('ERROR')).join('\n'), 'errors.txt: рядки ERROR з попереднього запуску sync'],
        ];
      },
      hint: 'Цифри дає <code>k top</code>: прапорці <code>-A</code>, <code>-l</code> і <code>--sort-by</code>. Журнал конкретного контейнера: <code>k logs … -c …</code>, а попереднього запуску: <code>--previous</code>. Вивід у файл записує <code>&gt;</code>.',
      solution: 'ssh lab-usage\nk top pods -A -l team=data --sort-by=cpu\necho report-cube > hungry.txt\nk top nodes --sort-by=memory\necho worker-2 > node.txt\nk get pods -n finance\nk logs billing -n finance -c sync --previous\nk logs billing -n finance -c sync --previous | grep ERROR > errors.txt\ncat errors.txt',
      why: 'Найбільше CPU в кластері бере <code>encoder</code>, але мітки <code>team=data</code> на ньому немає, тож без <code>-l</code> відповідь була б хибною. Після перезапуску звичайний <code>logs</code> показує вже новий контейнер, а причина падіння лишилась у <code>--previous</code>. Без <code>-c</code> kubectl узяв би перший контейнер, тобто <code>proxy</code>.',
    },
    {
      after: 'usage', id: 'cart', weight: 5, domain: 'Troubleshooting', title: 'Кошик не відповідає', host: 'lab-cart', minutes: 8,
      text: [
        'У namespace <code>market</code> под <code>storefront</code> не може під’єднатися до сервісу <code>cart</code> на порт <code>80</code>.',
        'Знайди причини й полагодь. Їх може бути більше ніж одна.',
        'Deployment <code>cart</code> справний, його не змінюй. NetworkPolicy <code>cart-guard</code> має й далі пускати до кошика лише <code>storefront</code>.',
      ],
      world: () => {
        const s = svc('cart', 'market', { app: 'cart-api' }, 80);
        s.spec.ports[0].targetPort = 8080;
        return world('lab-cart', [
          ns('market'), cartDeploy(), s, pod('storefront', 'market', { app: 'storefront' }, 'busybox:1.37'), pod('guest', 'market', { app: 'guest' }, 'busybox:1.37'),
          { apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata: { name: 'cart-guard', namespace: 'market' }, spec: { podSelector: { matchLabels: { app: 'cart' } }, policyTypes: ['Ingress'], ingress: [{ from: [{ podSelector: { matchLabels: { app: 'storefront' } } }], ports: [{ protocol: 'TCP', port: 8080 }] }] } },
        ], { apps: { [CART]: { name: 'cart', port: 8000, paths: { '/': 200 } } }, logs: (cl, p) => (p.metadata.labels.app === 'cart' ? 'cart: loaded 312 products\ncart: listening on 0.0.0.0:8000' : null) });
      },
      check(c) {
        const s = c.w.objs['Service/market/cart'], d = c.w.objs['Deployment/market/cart'], a = from(c, 'storefront', 'market'), b = from(c, 'guest', 'market');
        const eps = s && d ? c.endpoints(s).filter((p) => p.metadata.labels.app === 'cart').length : 0;
        const ok = !!a && !!s && a.metadata.labels.app === 'storefront' && !c.connect(a, 'cart', 80);
        return [
          [eps === 2, 'Сервіс cart має адреси обох подів'],
          [ok, 'storefront під’єднується до cart на порт 80'],
          [ok && !!b && !!c.w.objs['NetworkPolicy/market/cart-guard'] && !!c.connect(b, 'cart', 80), 'Інших подів cart-guard не пускає'],
          [ok && same(d?.spec, cartDeploy().spec), 'Deployment cart не змінено'],
        ];
      },
      hint: 'Йди ланцюжком і після кожного виправлення перевіряй знову: <code>k exec storefront -n market -- nc -zv -w 2 cart 80</code>. Чи є адреси в <code>k get endpointslices -n market</code>? На який порт веде <code>targetPort</code> і який порт слухає застосунок (<code>k logs</code>)? Кого і на який порт пускає політика?',
      solution: 'ssh lab-cart\nk exec storefront -n market -- nc -zv -w 2 cart 80\nk get endpointslices -n market\nk get pods,svc -n market --show-labels\nk patch svc cart -n market -p \'{"spec":{"selector":{"app":"cart"}}}\'\nk logs deploy/cart -n market\nk patch svc cart -n market --type=json -p \'[{"op":"replace","path":"/spec/ports/0/targetPort","value":8000}]\'\nk exec storefront -n market -- nc -zv -w 2 cart 80\nk describe netpol cart-guard -n market\nk patch netpol cart-guard -n market --type=json -p \'[{"op":"replace","path":"/spec/ingress/0/ports/0/port","value":8000}]\'\nk exec storefront -n market -- nc -zv -w 2 cart 80\nk exec guest -n market -- nc -zv -w 2 cart 80',
      why: 'Поломок три: selector шукав мітку <code>cart-api</code>, <code>targetPort</code> вів на 8080 замість 8000, і той самий старий порт стояв у політиці. NetworkPolicy дивиться на порт пода, а не сервісу, тому в ній має бути 8000. Підказку дає і вид помилки: <code>refused</code> означає, що на порту ніхто не слухає або в сервісу немає адрес, а <code>timed out</code> найчастіше вказує на політику.',
    },
    {
      after: 'netpol', id: 'nodeport', weight: 4, domain: 'Services & Networking', title: 'Каса для зовнішніх клієнтів', host: 'lab-svc', minutes: 7,
      text: [
        'Deployment <code>booking</code> у namespace <code>tickets</code> слухає порт <code>8080</code>, але сервісів для нього ще немає.',
        '1. Опиши цей порт у контейнері під іменем <code>http</code>.',
        '2. Створи сервіс <code>booking-public</code>: порт <code>80</code>, веде на порт контейнера за іменем <code>http</code>, відкритий на кожній ноді на порту <code>30090</code>.',
        '3. Створи headless-сервіс <code>booking-peers</code> з портом <code>8080</code>: його ім’я має віддавати адреси самих подів.',
      ],
      world: () => world('lab-svc', [
        ns('tickets'), deploy('booking', 'tickets', 3, { containers: [{ name: 'booking', image: 'registry.lab.example/booking:1.6' }] }), pod('client', 'tickets', { app: 'client' }, 'busybox:1.37'),
      ], { apps: { 'registry.lab.example/booking:1.6': { name: 'booking', port: 8080, paths: { '/': 200 } } } }),
      check(c) {
        const d = c.w.objs['Deployment/tickets/booking'], pub = c.w.objs['Service/tickets/booking-public'], peers = c.w.objs['Service/tickets/booking-peers'], cl = from(c, 'client', 'tickets');
        const named = (d?.spec.template.spec.containers[0].ports || []).some((p) => p.name === 'http' && p.containerPort === 8080);
        const sp = pub?.spec.ports.find((p) => p.port === 80);
        const three = (s) => !!s && c.endpoints(s).length === 3 && c.endpoints(s).every((p) => p.metadata.labels.app === 'booking');
        return [
          [named && c.running(d) === 3, 'Контейнер описує порт http: 8080, усі 3 поди працюють'],
          [pub?.spec.type === 'NodePort' && sp?.nodePort === 30090, 'booking-public: NodePort, порт 80 на нодах відкрито як 30090'],
          [three(pub) && sp?.targetPort === 'http' && !!cl && !c.connect(cl, 'booking-public', 80), 'booking-public веде на порт http усіх подів'],
          [three(peers) && peers.spec.clusterIP === 'None' && peers.spec.ports.some((p) => p.port === 8080), 'booking-peers: headless, порт 8080, адреси всіх подів'],
        ];
      },
      hint: 'Заготовку дає <code>k expose deploy booking -n tickets … --dry-run=client -o yaml</code>, а <code>nodePort</code> доведеться дописати в YAML. Headless означає <code>clusterIP: None</code>. Перевірка: <code>curl http://worker-1:30090</code> і <code>k exec client -n tickets -- nslookup booking-peers</code>.',
      solution: 'ssh lab-svc\nk patch deploy booking -n tickets -p \'{"spec":{"template":{"spec":{"containers":[{"name":"booking","ports":[{"name":"http","containerPort":8080}]}]}}}}\'\nk expose deploy booking -n tickets --name=booking-peers --port=8080 --cluster-ip=None\nk expose deploy booking -n tickets --name=booking-public --port=80 --target-port=http --type=NodePort --dry-run=client -o yaml > public.yaml\nvim public.yaml\n\n# вміст public.yaml:\napiVersion: v1\nkind: Service\nmetadata:\n  name: booking-public\n  namespace: tickets\nspec:\n  type: NodePort\n  selector:\n    app: booking\n  ports:\n  - port: 80\n    protocol: TCP\n    targetPort: http\n    nodePort: 30090\n\n# далі в терміналі:\nk apply -f public.yaml\nk get svc -n tickets\ncurl http://worker-1:30090\nk exec client -n tickets -- nslookup booking-peers',
      why: 'У сервісу три різні порти: <code>port</code> для клієнтів усередині кластера, <code>targetPort</code> у поді та <code>nodePort</code> на кожній ноді. Іменований <code>targetPort</code> дає змогу змінити номер порту в контейнері, не чіпаючи сервіс. У headless-сервісу немає спільної адреси, тож DNS віддає адреси подів, і саме так знаходять одне одного поди StatefulSet.',
    },
    {
      after: 'nodeport', id: 'ingress', weight: 5, domain: 'Services & Networking', title: 'Одна адреса для бібліотеки', host: 'lab-ingress', minutes: 7,
      text: [
        'У namespace <code>library</code> працюють сервіси <code>catalog</code> і <code>reader-api</code>. Створи Ingress <code>library</code> для хоста <code>library.example</code>. Його має обслуговувати контролер, який уже є в кластері.',
        '1. <code>/api</code> і все, що під ним, веде на <code>reader-api</code>.',
        '2. Решта шляхів ведуть на <code>catalog</code>.',
        '3. HTTPS для цього хоста використовує сертифікат із Secret <code>library-tls</code>.',
      ],
      world: () => {
        const api = svc('reader-api', 'library', { app: 'reader-api' }, 9000), cat = svc('catalog', 'library', { app: 'catalog' }, 80);
        cat.spec.ports[0].targetPort = 8080;
        return world('lab-ingress', [
          ns('library'), cat, api, deploy('catalog', 'library', 2, { containers: [{ name: 'catalog', image: 'registry.lab.example/lib-catalog:2.0', ports: [{ containerPort: 8080 }] }] }),
          deploy('reader-api', 'library', 1, { containers: [{ name: 'api', image: 'registry.lab.example/reader-api:1.1', ports: [{ containerPort: 9000 }] }] }),
          { apiVersion: 'v1', kind: 'Secret', metadata: { name: 'library-tls', namespace: 'library' }, type: 'kubernetes.io/tls', data: { 'tls.crt': 'bGFiIGNlcnRpZmljYXRl', 'tls.key': 'bGFiIGtleQ==' } },
          { apiVersion: 'networking.k8s.io/v1', kind: 'IngressClass', metadata: { name: 'edge' }, spec: { controller: 'lab.example/edge-controller' } },
        ], { sites: ['library.example'] });
      },
      check(c) {
        const i = c.w.objs['Ingress/library/library'], h = 'library.example';
        const to = (path, name) => { const r = c.ingressRoute(h, path); return !!r && r.service === name && !r.error; };
        const main = to('/', 'catalog') && to('/books/42', 'catalog');
        return [
          [!!i && i.spec.ingressClassName === 'edge', 'Ingress library обслуговує контролер edge'],
          [to('/api', 'reader-api') && to('/api/v1/readers', 'reader-api'), '/api і все під ним веде на reader-api'],
          [main && to('/apiary', 'catalog'), 'Решта шляхів ведуть на catalog'],
          [(main || to('/api', 'reader-api')) && !c.ingressRoute('other.example', '/'), 'Правила діють лише для library.example'],
          [!!i && c.ingressCert(h), 'HTTPS використовує сертифікат із library-tls'],
        ];
      },
      hint: 'Назву класу покаже <code>k get ingressclass</code>, порти сервісів <code>k get svc -n library</code>. Усе вміє одна команда <code>k create ingress</code>: зірочка в кінці шляху дає <code>pathType: Prefix</code>, а <code>,tls=…</code> після порту додає сертифікат.',
      solution: 'ssh lab-ingress\nk get ingressclass\nk get svc -n library\nk create ingress library -n library --class=edge --rule="library.example/api*=reader-api:9000,tls=library-tls" --rule="library.example/*=catalog:80,tls=library-tls"\nk get ingress library -n library -o yaml\ncurl https://library.example/books/42\ncurl https://library.example/api/v1/readers',
      why: 'Ingress без контролера чи з чужим класом це просто запис у базі, тому спершу дивись <code>ingressclass</code>. <code>Prefix</code> порівнює цілі частини шляху: <code>/api</code> бере <code>/api/v1</code>, але не <code>/apiary</code>. Коли підходить кілька правил, виграє найдовший шлях, тож порядок рядків не важливий. Порт у backend це порт сервісу, а не пода.',
    },
    {
      after: 'storage', id: 'retain', weight: 3, domain: 'Storage', title: 'Бухгалтерія без тому', host: 'lab-retain', minutes: 7,
      text: [
        'У namespace <code>finance</code> хтось видалив PVC <code>ledger-data</code>, і Deployment <code>ledger</code> більше не стартує. Дані вціліли на PersistentVolume <code>ledger-pv</code>.',
        '1. Створи PVC <code>ledger-data</code> заново: <code>2Gi</code>, <code>ReadWriteOnce</code>, StorageClass <code>manual</code>. Він має під’єднатися саме до <code>ledger-pv</code>.',
        '2. Под <code>ledger</code> має запрацювати. Deployment не змінюй.',
        'PV <code>ledger-pv</code> не видаляй: дані на ньому єдині.',
      ],
      world: () => world('lab-retain', [
        ns('finance'), pv('ledger-pv', '2Gi', '/srv/ledger', { apiVersion: 'v1', kind: 'PersistentVolumeClaim', namespace: 'finance', name: 'ledger-data', uid: '6f0c1c52-8a7e-4b1d-9a55-0d2f7b3e9c41' }), pv('scratch-pv', '5Gi', '/srv/scratch'),
        deploy('ledger', 'finance', 1, { containers: [{ name: 'ledger', image: 'postgres:17', volumeMounts: [{ name: 'data', mountPath: '/var/lib/postgresql/data' }] }], volumes: [{ name: 'data', persistentVolumeClaim: { claimName: 'ledger-data' } }] }),
      ]),
      check(c) {
        const pvc = c.w.objs['PersistentVolumeClaim/finance/ledger-data'], d = c.w.objs['Deployment/finance/ledger'];
        const bound = pvc && c.pvcBound(pvc) ? c.boundPV(pvc) : null, ok = bound?.metadata.name === 'ledger-pv' && bound.spec.hostPath?.path === '/srv/ledger';
        return [
          [!!pvc && pvc.spec.resources.requests.storage === '2Gi' && pvc.spec.accessModes.join() === 'ReadWriteOnce' && pvc.spec.storageClassName === 'manual', 'PVC ledger-data: 2Gi, ReadWriteOnce, manual'],
          [ok, 'PVC під’єднано до ledger-pv'],
          [ok && bound.spec.persistentVolumeReclaimPolicy === 'Retain', 'ledger-pv і далі має політику Retain'],
          [ok && d?.spec.replicas === 1 && d.spec.template.spec.volumes?.[0]?.persistentVolumeClaim?.claimName === 'ledger-data' && c.running(d) === 1, 'Под ledger працює зі своїм томом'],
        ];
      },
      hint: 'Подивись <code>k get pv</code>. <code>Released</code> означає, що PV ще пам’ятає старий PVC, тож новий до нього не під’єднається. Що саме він пам’ятає, видно в <code>spec.claimRef</code>. Щоб PVC не взяв інший вільний том, є поле <code>volumeName</code>.',
      solution: 'ssh lab-retain\nk get pv\nk describe pod -n finance -l app=ledger\nk get pv ledger-pv -o yaml\nk patch pv ledger-pv -p \'{"spec":{"claimRef":null}}\'\nvim ledger-data.yaml\n\n# вміст ledger-data.yaml:\napiVersion: v1\nkind: PersistentVolumeClaim\nmetadata:\n  name: ledger-data\n  namespace: finance\nspec:\n  accessModes:\n  - ReadWriteOnce\n  storageClassName: manual\n  volumeName: ledger-pv\n  resources:\n    requests:\n      storage: 2Gi\n\n# далі в терміналі:\nk apply -f ledger-data.yaml\nk get pv,pvc -n finance\nk get pods -n finance',
      why: 'З політикою <code>Retain</code> том переживає видалення PVC, але лишається в <code>Released</code>: у <code>claimRef</code> записано uid старого PVC, а новий має інший. Після очищення <code>claimRef</code> том знову <code>Available</code>. Якби створити PVC раніше, він зайняв би вільний <code>scratch-pv</code>, і база стартувала б із порожнім диском. Від цього захищає <code>volumeName</code>.',
    },
    {
      after: 'retain', id: 'class', weight: 2, domain: 'Storage', title: 'Новий типовий клас', host: 'lab-class', minutes: 6,
      text: [
        '1. Створи StorageClass <code>ssd-keep</code> з тим самим provisioner, що й у <code>standard</code>. Том має створюватися лише тоді, коли з’явиться под, лишатися після видалення PVC і дозволяти збільшення.',
        '2. Зроби <code>ssd-keep</code> єдиним типовим класом. Клас <code>standard</code> не видаляй.',
        '3. Збільш наявний PVC <code>uploads</code> у namespace <code>media</code> до <code>3Gi</code>, не створюючи його заново.',
      ],
      world: () => {
        const p = pod('gallery', 'media', { app: 'gallery' }, 'nginx:1.29');
        p.spec.volumes = [{ name: 'uploads', persistentVolumeClaim: { claimName: 'uploads' } }];
        p.spec.containers[0].volumeMounts = [{ name: 'uploads', mountPath: '/srv/uploads' }];
        return world('lab-class', [
          ns('media'), p,
          { apiVersion: 'storage.k8s.io/v1', kind: 'StorageClass', metadata: { name: 'standard', annotations: { [DEFAULT]: 'true' } }, provisioner: 'disk.csi.lab.example', reclaimPolicy: 'Delete', volumeBindingMode: 'Immediate', allowVolumeExpansion: true },
          { apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { name: 'uploads', namespace: 'media' }, spec: { accessModes: ['ReadWriteOnce'], storageClassName: 'standard', resources: { requests: { storage: '1Gi' } } } },
        ]);
      },
      check(c) {
        const s = c.w.objs['StorageClass//ssd-keep'], old = c.w.objs['StorageClass//standard'], pvc = c.w.objs['PersistentVolumeClaim/media/uploads'];
        const typical = c.raw('StorageClass').filter((x) => x.metadata.annotations?.[DEFAULT] === 'true').map((x) => x.metadata.name);
        return [
          [s?.provisioner === 'disk.csi.lab.example' && s.volumeBindingMode === 'WaitForFirstConsumer', 'ssd-keep: правильний provisioner, том чекає на под'],
          [s?.reclaimPolicy === 'Retain' && s.allowVolumeExpansion === true, 'ssd-keep: том лишається після PVC і може рости'],
          [typical.join() === 'ssd-keep' && !!old, 'ssd-keep єдиний типовий клас, standard на місці'],
          [!!pvc && bytes(pvc.spec.resources.requests.storage) === bytes('3Gi') && pvc.spec.storageClassName === 'standard' && c.pvcBound(pvc) && !c.w.born['PersistentVolumeClaim/media/uploads'], 'PVC uploads збільшено до 3Gi'],
        ];
      },
      hint: 'Заготовка: <code>k get sc standard -o yaml > sc.yaml</code>. Потрібні поля: <code>volumeBindingMode</code>, <code>reclaimPolicy</code>, <code>allowVolumeExpansion</code>. Типовий клас позначено анотацією, її видно в <code>k get sc standard -o yaml</code>. Розмір PVC змінюють у ньому самому: <code>k edit pvc</code>.',
      solution: 'ssh lab-class\nk get sc\nk get sc standard -o yaml > sc.yaml\nvim sc.yaml\n\n# вміст sc.yaml:\napiVersion: storage.k8s.io/v1\nkind: StorageClass\nmetadata:\n  name: ssd-keep\n  annotations:\n    storageclass.kubernetes.io/is-default-class: "true"\nprovisioner: disk.csi.lab.example\nreclaimPolicy: Retain\nvolumeBindingMode: WaitForFirstConsumer\nallowVolumeExpansion: true\n\n# далі в терміналі:\nk apply -f sc.yaml\nk annotate sc standard storageclass.kubernetes.io/is-default-class=false --overwrite\nk patch pvc uploads -n media -p \'{"spec":{"resources":{"requests":{"storage":"3Gi"}}}}\'\nk get sc\nk get pvc -n media',
      why: 'Типовим клас робить лише анотація, і стару треба зняти самому: Kubernetes дозволяє кілька типових класів і бере найновіший. Наявні PVC від цього не змінюються, бо клас записано в них під час створення. Збільшити PVC можна, лише коли його клас має <code>allowVolumeExpansion: true</code>, а зменшити не можна ніколи.',
    },
    {
      after: 'class', id: 'sidecar', weight: 2, domain: 'Storage', title: 'Журнал через спільний том', host: 'lab-sidecar', minutes: 6,
      text: [
        `Контейнер <code>orders</code> у Deployment <code>orders</code> (namespace <code>shop</code>) пише журнал у файл <code>${ORDERS_LOG}</code>, тому <code>kubectl logs</code> нічого не показує.`,
        '1. Додай до пода контейнер <code>log-tail</code> з образом <code>busybox:1.37</code>, який постійно виводить цей файл через <code>tail -F</code>. Підійде і звичайний другий контейнер, і sidecar в <code>initContainers</code>.',
        '2. Теку <code>/var/log/orders</code> обидва контейнери мають ділити через том, який живе стільки ж, скільки под.',
        'Контейнер <code>orders</code> має й далі писати в той самий файл, обидві репліки мають працювати.',
      ],
      world: () => world('lab-sidecar', [
        ns('shop'), deploy('orders', 'shop', 2, { containers: [{ name: 'orders', image: 'registry.lab.example/orders:4.3', args: [`--log-file=${ORDERS_LOG}`] }] }),
      ], {
        logs: (cl, p, c) => {
          if (p.metadata.labels.app !== 'orders') return null;
          if (c === 'orders') return `(stdout порожній: журнал пишеться у файл ${ORDERS_LOG})`;
          const s = parts(p.spec);
          return s.reads ? LINES.join('\n') : `tail: can't open '${s.cmd.split(/\s+/).pop()}': No such file or directory`;
        },
      }),
      check(c) {
        const d = c.w.objs['Deployment/shop/orders'], s = d ? parts(d.spec.template.spec) : {};
        const up = !!s.side && d.spec.replicas === 2 && c.running(d) === 2;
        return [
          [s.side?.image === 'busybox:1.37', 'У поді є контейнер log-tail з образом busybox:1.37'],
          [!!s.shared && !!s.side?.volumeMounts?.some((m) => m.name === s.shared.name), 'Контейнери ділять теку журналу через emptyDir'],
          [up && s.reads && s.follows, 'k logs … -c log-tail показує журнал замовлень'],
          [up && s.app?.image === 'registry.lab.example/orders:4.3' && s.app.args?.join() === `--log-file=${ORDERS_LOG}`, 'orders пише в той самий файл, обидві репліки працюють'],
        ];
      },
      hint: 'Том, який живе разом із подом, це <code>emptyDir: {}</code>. Оголоси його раз у <code>volumes</code>, а <code>volumeMounts</code> додай обом контейнерам. Команда: <code>["tail", "-n", "+1", "-F", "/var/log/orders/app.log"]</code>. Перевірка: <code>k logs deploy/orders -n shop -c log-tail</code>.',
      solution: 'ssh lab-sidecar\nk get deploy orders -n shop -o yaml > orders.yaml\nvim orders.yaml\n\n# вміст orders.yaml:\napiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: orders\n  namespace: shop\n  labels:\n    app: orders\nspec:\n  replicas: 2\n  selector:\n    matchLabels:\n      app: orders\n  template:\n    metadata:\n      labels:\n        app: orders\n    spec:\n      initContainers:\n      - name: log-tail\n        image: busybox:1.37\n        restartPolicy: Always\n        command: ["tail", "-n", "+1", "-F", "/var/log/orders/app.log"]\n        volumeMounts:\n        - name: logs\n          mountPath: /var/log/orders\n      containers:\n      - name: orders\n        image: registry.lab.example/orders:4.3\n        args: ["--log-file=/var/log/orders/app.log"]\n        volumeMounts:\n        - name: logs\n          mountPath: /var/log/orders\n      volumes:\n      - name: logs\n        emptyDir: {}\n\n# далі в терміналі:\nk apply -f orders.yaml\nk get pods -n shop\nk logs deploy/orders -n shop -c log-tail',
      why: 'Кожен контейнер має власну файлову систему, тож без спільного тому <code>log-tail</code> файлу не побачить. <code>restartPolicy: Always</code> в <code>initContainers</code> робить контейнер справжнім sidecar: він стартує раніше за застосунок і працює поруч. Без цього рядка под завис би в <code>Init:0/1</code>, бо <code>tail -F</code> ніколи не завершується. <code>emptyDir</code> зникає разом із подом, але переживає перезапуск контейнера.',
    },
  ]);
})();
