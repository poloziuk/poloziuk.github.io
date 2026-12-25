/*
 * Сценарій: «502 у п’ятницю ввечері»
 *
 * Що зламано насправді: реліз v2.14.0 переїхав з express на fastify і тепер
 * слухає порт 3000 (PORT=3000). Readiness/liveness-проби оновили разом із
 * релізом, тож поди «здорові». Але Service `api` досі має targetPort: 8080,
 * тому ingress-nginx стукає на 10.42.x.x:8080 і отримує Connection refused → 502.
 *
 * Модель стану: зламано, коли appPort !== targetPort.
 * Полагодити можна трьома способами:
 *   - kubectl patch svc api ... targetPort 3000   (правильний фікс)
 *   - kubectl rollout undo deploy/api              (гасить пожежу, але не причину)
 *   - kubectl set env deploy/api PORT=8080         (обхід: застосунок знову на 8080)
 *
 * Розмітка виводу: {r}червоний{/} {y}жовтий{/} {g}зелений{/} {c}блакитний{/} {d}тьмяний{/} {b}жирний{/}
 */
(function () {
  const NS = 'shop';
  const REVISIONS = {
    12: { hash: '6c4b8d7f9', image: 'registry.shop.example/api:2.13.2', port: 8080, cause: 'v2.13.2 hotfix: cart rounding' },
    13: { hash: '7f9c6d5b8', image: 'registry.shop.example/api:2.14.0', port: 3000, cause: 'v2.14.0 migrate http server express -> fastify; PORT 8080 -> 3000' },
  };
  const INGRESS_POD = 'ingress-nginx-controller-6b9f7c-hx2lm';
  const WORKER_POD = 'worker-5c8d9f7b6-lw8rx';

  const rnd = (n) => Array.from({ length: n }, () => 'bcdfghjklmnpqrstvwxz2456789'[Math.floor(Math.random() * 27)]).join('');
  const pad = (s, n) => String(s).padEnd(n);

  function makeApiPods(hash, age) {
    const nodes = [['node-a', 1], ['node-b', 2], ['node-c', 3]];
    return nodes.map(([node, n]) => ({
      name: `api-${hash}-${rnd(5)}`,
      ip: `10.42.${n}.${10 + Math.floor(Math.random() * 200)}`,
      node,
      age,
    }));
  }

  function initialState() {
    return {
      revision: 13,
      appPort: 3000,
      envOverride: false,
      targetPort: 8080,
      pods: [
        { name: 'api-7f9c6d5b8-4xk2p', ip: '10.42.1.17', node: 'node-a', age: '6m' },
        { name: 'api-7f9c6d5b8-9mzt7', ip: '10.42.2.9', node: 'node-b', age: '6m' },
        { name: 'api-7f9c6d5b8-qr5wd', ip: '10.42.3.21', node: 'node-c', age: '5m' },
      ],
      fixKind: null,
    };
  }

  const isBroken = (s) => s.appPort !== s.targetPort;
  const rev = (s) => REVISIONS[s.revision];
  const findPod = (s, name) => s.pods.find((p) => p.name === name);
  const notFound = (kind, name) => `{r}Error from server (NotFound): ${kind} "${name}" not found{/}`;

  // ---------- вивід команд ----------

  function getPods(s, wide) {
    const head = wide
      ? 'NAME                       READY   STATUS    RESTARTS     AGE   IP           NODE'
      : 'NAME                       READY   STATUS    RESTARTS     AGE';
    const row = (name, ready, restarts, age, ip, node) =>
      pad(name, 27) + pad(ready, 8) + pad('Running', 10) + pad(restarts, 13) + (wide ? pad(age, 6) + pad(ip, 13) + node : age);
    return [
      head,
      ...s.pods.map((p) => row(p.name, '1/1', '0', p.age, p.ip, p.node)),
      row('postgres-0', '1/1', '0', '41d', '10.42.4.3', 'node-d'),
      row(WORKER_POD, '1/1', '4 (3d ago)', '12d', '10.42.2.44', 'node-b'),
    ].join('\n');
  }

  function endpoints(s) {
    return s.pods.map((p) => `${p.ip}:${s.targetPort}`).join(',');
  }

  function getEndpoints(s) {
    return [
      'NAME       ENDPOINTS                                          AGE',
      pad('api', 11) + pad(endpoints(s), 51) + '214d',
      pad('postgres', 11) + pad('10.42.4.3:5432', 51) + '214d',
    ].join('\n');
  }

  function describeSvc(s) {
    return [
      'Name:              api',
      `Namespace:         ${NS}`,
      'Labels:            app=api',
      'Selector:          app=api',
      'Type:              ClusterIP',
      'IP:                10.43.118.52',
      'Port:              http  80/TCP',
      `TargetPort:        {b}${s.targetPort}/TCP{/}`,
      `Endpoints:         ${endpoints(s)}`,
      'Session Affinity:  None',
      s.fixKind === 'patch' ? 'Events:            <none>  {d}(змінено через kubectl patch){/}' : 'Events:            <none>',
    ].join('\n');
  }

  function svcYaml(s) {
    return [
      'apiVersion: v1',
      'kind: Service',
      'metadata:',
      '  name: api',
      `  namespace: ${NS}`,
      '  labels:',
      '    app: api',
      '  annotations:',
      '    kubectl.kubernetes.io/last-applied-configuration: {d}...{/}',
      '  creationTimestamp: "2026-04-27T09:12:44Z"',
      'spec:',
      '  type: ClusterIP',
      '  clusterIP: 10.43.118.52',
      '  selector:',
      '    app: api',
      '  ports:',
      '  - name: http',
      '    port: 80',
      '    protocol: TCP',
      `    targetPort: {b}${s.targetPort}{/}`,
    ].join('\n');
  }

  function describePod(s, p) {
    const r = rev(s);
    const port = s.appPort;
    return [
      `Name:         ${p.name}`,
      `Namespace:    ${NS}`,
      `Node:         ${p.node}/10.0.1.${p.node === 'node-a' ? 11 : p.node === 'node-b' ? 12 : 13}`,
      'Labels:       app=api',
      `              pod-template-hash=${r.hash}`,
      'Status:       Running',
      `IP:           ${p.ip}`,
      'Containers:',
      '  api:',
      `    Image:          ${r.image}`,
      `    Port:           ${port}/TCP`,
      '    State:          Running',
      '    Ready:          {g}True{/}',
      '    Restart Count:  0',
      '    Limits:         cpu: 500m, memory: 512Mi',
      `    Readiness:      http-get http://:${port}/healthz delay=5s period=10s`,
      `    Liveness:       http-get http://:${port}/healthz delay=15s period=20s`,
      '    Environment:',
      `      PORT:          ${port}${s.envOverride ? '  {d}(set via kubectl set env){/}' : ''}`,
      "      DATABASE_URL:  <set to the key 'url' in secret 'db'>",
      'Conditions:',
      '  Type              Status',
      '  Ready             True',
      '  ContainersReady   True',
      'Events:',
      '  Type    Reason     Age   From               Message',
      `  Normal  Scheduled  ${pad(p.age, 6)}default-scheduler  Successfully assigned ${NS}/${p.name} to ${p.node}`,
      `  Normal  Pulled     ${pad(p.age, 6)}kubelet            Container image "${r.image}" already present`,
      `  Normal  Started    ${pad(p.age, 6)}kubelet            Started container api`,
    ].join('\n');
  }

  function describeOtherPod(name) {
    if (name === 'postgres-0') {
      return [
        'Name:         postgres-0',
        `Namespace:    ${NS}`,
        'Status:       Running',
        'IP:           10.42.4.3',
        'Containers:',
        '  postgres:',
        '    Image:          postgres:16.4',
        '    Port:           5432/TCP',
        '    Ready:          True',
        '    Restart Count:  0',
        'Events:       <none>',
      ].join('\n');
    }
    return [
      `Name:         ${WORKER_POD}`,
      `Namespace:    ${NS}`,
      'Status:       Running',
      'Containers:',
      '  worker:',
      '    Image:          registry.shop.example/worker:1.8.1',
      '    Last State:     Terminated',
      '      Reason:       {y}OOMKilled{/}',
      '      Finished:     Tue, 24 Nov 2026 03:12:40 +0200',
      '    Ready:          True',
      '    Restart Count:  4',
      '    Limits:         memory: 384Mi',
      'Events:       <none>',
    ].join('\n');
  }

  function apiLogs(s) {
    const port = s.appPort;
    const lines = [];
    if (s.revision === 13) {
      lines.push(`[18:42:14.201] INFO  fastify: Server listening at http://0.0.0.0:{b}${port}{/}`);
    } else {
      lines.push(`[18:5x:xx.xxx] INFO  express: listening on port {b}${port}{/}`);
    }
    lines.push('[18:42:14.233] INFO  db: connected to postgres (pool=10)');
    if (isBroken(s)) {
      for (let i = 0; i < 8; i++) {
        lines.push(`[18:${pad(42 + Math.floor((19 + i * 10) / 60), 2)}:${String((19 + i * 10) % 60).padStart(2, '0')}.0${10 + i}] INFO  GET /healthz 200 1ms`);
      }
      lines.push('{d}# ...лише /healthz від kubelet, жодного запиту від користувачів{/}');
    } else {
      lines.push('[now] INFO  GET /api/cart 200 18ms');
      lines.push('[now] INFO  GET /api/products?page=2 200 42ms');
      lines.push('[now] INFO  POST /api/cart/items 201 35ms');
      lines.push('[now] INFO  GET /healthz 200 1ms');
      lines.push('[now] INFO  GET /api/cart 200 16ms');
    }
    return lines.join('\n');
  }

  function ingressLogs(s) {
    if (!isBroken(s)) {
      return [
        '93.170.4.12 - - [27/Nov/2026:18:58:02 +0200] "GET /api/cart HTTP/2.0" {g}200{/} 812 "-" "Mozilla/5.0" 0.018 [shop-api-80] ' + s.pods[0].ip + ':' + s.targetPort,
        '185.22.61.7 - - [27/Nov/2026:18:58:02 +0200] "GET / HTTP/2.0" {g}200{/} 5140 "-" "Mozilla/5.0" 0.004 [shop-api-80]',
        '46.211.80.3 - - [27/Nov/2026:18:58:03 +0200] "POST /api/cart/items HTTP/2.0" {g}201{/} 96 "-" "Mozilla/5.0" 0.035 [shop-api-80]',
      ].join('\n');
    }
    const p = s.pods;
    const err = (t, ip, path, n) =>
      `2026/11/27 18:47:${t} [error] 31#31: *${n} {r}connect() failed (111: Connection refused) while connecting to upstream{/}, client: 93.170.4.12, server: shop.example.com, request: "GET ${path} HTTP/2.0", upstream: "http://{b}${ip}:${s.targetPort}{/}${path}", host: "shop.example.com"`;
    return [
      err('02', p[1].ip, '/api/cart', 88213),
      err('02', p[0].ip, '/api/cart', 88213),
      err('02', p[2].ip, '/api/cart', 88213),
      '93.170.4.12 - - [27/Nov/2026:18:47:02 +0200] "GET /api/cart HTTP/2.0" {r}502{/} 150 "-" "Mozilla/5.0" 0.001 [shop-api-80]',
      err('03', p[0].ip, '/api/products', 88219),
      '185.22.61.7 - - [27/Nov/2026:18:47:03 +0200] "GET /api/products HTTP/2.0" {r}502{/} 150 "-" "Mozilla/5.0" 0.001 [shop-api-80]',
      err('03', p[2].ip, '/', 88220),
      '46.211.80.3 - - [27/Nov/2026:18:47:03 +0200] "GET / HTTP/2.0" {r}502{/} 150 "-" "Mozilla/5.0" 0.000 [shop-api-80]',
    ].join('\n');
  }

  const POSTGRES_LOGS = [
    '2026-11-27 17:58:11.402 EET [2211] LOG:  checkpoint complete: wrote 1840 buffers (11.2%)',
    '2026-11-27 18:21:40.118 EET [3305] {y}LOG:  duration: 1532.208 ms  statement: SELECT * FROM orders WHERE created_at > $1 ORDER BY id{/}',
    '2026-11-27 18:33:02.877 EET [3307] {y}LOG:  duration: 1611.940 ms  statement: SELECT * FROM orders WHERE created_at > $1 ORDER BY id{/}',
    '2026-11-27 18:42:14.230 EET [3412] LOG:  connection authorized: user=shop database=shop',
    '2026-11-27 18:42:14.231 EET [3413] LOG:  connection authorized: user=shop database=shop',
    '2026-11-27 18:42:15.009 EET [3414] LOG:  connection authorized: user=shop database=shop',
    '{d}# після 18:42 — жодного запиту від api, крім підключення пулу{/}',
  ].join('\n');

  const WORKER_LOGS = [
    '[18:40:00] INFO  job send-abandoned-cart-emails: processed 41',
    '[18:45:00] INFO  job send-abandoned-cart-emails: processed 0',
    '[18:50:00] INFO  job send-abandoned-cart-emails: processed 0',
  ].join('\n');

  function rolloutHistory(s) {
    const lines = ['deployment.apps/api', 'REVISION  CHANGE-CAUSE', '11        v2.13.1 bump dependencies'];
    if (s.revision === 13) {
      lines.push('12        ' + REVISIONS[12].cause);
      lines.push('13        {b}' + REVISIONS[13].cause + '{/}');
    } else {
      lines.push('13        ' + REVISIONS[13].cause);
      lines.push('14        ' + REVISIONS[12].cause);
    }
    return lines.join('\n');
  }

  function events(s) {
    const r = rev(s);
    const lines = [
      'LAST SEEN   TYPE      REASON              OBJECT                          MESSAGE',
      `6m          Normal    ScalingReplicaSet   deployment/api                  Scaled up replica set api-${REVISIONS[13].hash} to 3`,
      `6m          Normal    ScalingReplicaSet   deployment/api                  Scaled down replica set api-${REVISIONS[12].hash} to 0`,
      ...s.pods.map((p) => `${pad(p.age, 12)}Normal    Started             ${pad('pod/' + p.name, 32)}Started container api`),
      `3d          {y}Warning{/}   OOMKilling          ${pad('pod/' + WORKER_POD, 32)}Memory cgroup out of memory: Killed process 1 (node)`,
      '41m         Normal    Sync                ingress/shop                    Scheduled for sync',
    ];
    if (s.fixKind === 'rollback') lines.splice(1, 0, `20s         Normal    ScalingReplicaSet   deployment/api                  Scaled up replica set api-${r.hash} to 3`);
    return lines.join('\n');
  }

  function topPods(s) {
    const busy = !isBroken(s);
    return [
      'NAME                       CPU(cores)   MEMORY(bytes)',
      ...s.pods.map((p) => pad(p.name, 27) + pad(busy ? `${180 + Math.floor(Math.random() * 60)}m` : `${1 + Math.floor(Math.random() * 3)}m`, 13) + `${busy ? 210 : 86 + Math.floor(Math.random() * 6)}Mi`),
      pad('postgres-0', 27) + pad(busy ? '390m' : '35m', 13) + '1630Mi',
      pad(WORKER_POD, 27) + pad('4m', 13) + '312Mi',
    ].join('\n');
  }

  function curlSite(s, headOnly) {
    if (isBroken(s)) {
      if (headOnly) return 'HTTP/2 {r}502{/}\nserver: nginx\ndate: Fri, 27 Nov 2026 16:48:31 GMT\ncontent-type: text/html\ncontent-length: 150';
      return '<html>\n<head><title>502 Bad Gateway</title></head>\n<body>\n<center><h1>502 Bad Gateway</h1></center>\n<hr><center>nginx</center>\n</body>\n</html>';
    }
    if (headOnly) return 'HTTP/2 {g}200{/}\nserver: nginx\ncontent-type: text/html; charset=utf-8\ncache-control: no-cache';
    return '<!doctype html><html lang="uk"><head><title>Shop — інтернет-магазин</title>... {d}(сторінка завантажилась){/}';
  }

  function execInPod(s, pod, cmd) {
    const m = cmd.match(/(?:curl|wget)\b.*?(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::(\d+))?/);
    if (m) {
      const port = Number(m[1] || 80);
      if (port === s.appPort) return { out: '{"status":"ok","version":"' + rev(s).image.split(':')[1] + '"}', clue: port === 3000 ? 'listen3000' : null };
      return { out: `{r}curl: (7) Failed to connect to localhost port ${port} after 0 ms: Connection refused{/}`, clue: port === 8080 && s.appPort !== 8080 ? 'refused8080' : null };
    }
    if (/\b(ss|netstat)\b/.test(cmd)) {
      return {
        out: ['State   Recv-Q  Send-Q   Local Address:Port   Peer Address:Port  Process', `LISTEN  0       511      {b}0.0.0.0:${s.appPort}{/}         0.0.0.0:*          users:(("node",pid=1,fd=21))`].join('\n'),
        clue: s.appPort === 3000 ? 'listen3000' : null,
      };
    }
    if (/\b(env|printenv)\b/.test(cmd)) {
      return { out: `PORT=${s.appPort}\nNODE_ENV=production\nHOSTNAME=${pod.name}\nDATABASE_URL=postgres://shop:****@postgres:5432/shop`, clue: s.appPort === 3000 ? 'listen3000' : null };
    }
    if (/\b(ps)\b/.test(cmd)) return { out: 'PID   USER   COMMAND\n1     node   node dist/server.js' };
    if (/^\s*(sh|bash)\s*$/.test(cmd)) return { out: '{d}Інтерактивна оболонка в симуляторі недоступна. Виконай команду напряму: kubectl exec <pod> -- <команда>{/}' };
    return { out: `{r}OCI runtime exec failed: exec failed: unable to start container process: exec: "${cmd.split(' ')[0]}": executable file not found in $PATH{/}` };
  }

  // ---------- маршрутизація команд ----------

  function normalize(raw) {
    let c = ' ' + raw.trim().replace(/\s+/g, ' ') + ' ';
    c = c.replace(/ (-n|--namespace)[ =](shop|default) /g, ' ');
    c = c.replace(/ (-n|--namespace)[ =]ingress-nginx /g, ' -n ingress-nginx ');
    c = c.replace(/ -A | --all-namespaces /g, ' ');
    c = c.replace(/ (pods|po) /g, ' pod ').replace(/ (pods|po)\//g, ' pod/');
    c = c.replace(/ (services|service) /g, ' svc ').replace(/ (services|service)\//g, ' svc/');
    c = c.replace(/ (deployments|deployment|deployment\.apps) /g, ' deploy ').replace(/ (deployments|deployment|deployment\.apps)\//g, ' deploy/');
    c = c.replace(/ (endpoints|ep|endpointslices?) /g, ' ep ');
    c = c.replace(/ (ingresses|ingress|ing) /g, ' ingress ');
    c = c.replace(/ (events|ev) /g, ' events ');
    c = c.replace(/ (svc|pod|deploy|ingress)\/(\S+)/g, ' $1 $2');
    return c.trim();
  }

  function run(raw, s) {
    const c = normalize(raw);
    const res = (out, extra = {}) => ({ out, ...extra });
    let m;

    if (/^k /.test(c)) return run('kubectl ' + raw.trim().slice(2), s);

    // --- curl з ноутбука
    if ((m = c.match(/^curl\b(.*)$/))) {
      if (!/shop\.example\.com/.test(m[1])) return res('{r}curl: (6) Could not resolve host{/} {d}(з ноутбука доступний лише https://shop.example.com){/}');
      return res(curlSite(s, /\s-(I|sI|Is|i)\b|--head/.test(m[1])), { clue: isBroken(s) ? null : null });
    }
    if (/^(dig|nslookup|host) .*shop\.example\.com/.test(c)) {
      return res('shop.example.com.   300   IN   A   203.0.113.10\n{d}# DNS вказує на балансувальник ingress — тут усе гаразд{/}');
    }
    if (/^(ping|traceroute)\b/.test(c)) return res('{d}ICMP заблоковано на балансувальнику. Спробуй curl.{/}');
    if (/^openssl s_client/.test(c)) return res('subject=CN = shop.example.com\nissuer=C = US, O = Let\'s Encrypt, CN = R11\nnotAfter=Feb 14 08:21:07 2027 GMT\n{g}Verify return code: 0 (ok){/}', { clue: 'tlsok' });

    if (!/^kubectl\b/.test(c)) return null; // хай обробляє рушій

    // --- kubectl get
    if (/^kubectl get pod( -o wide)?$/.test(c) || /^kubectl get pod -o wide$/.test(c)) return res(getPods(s, /-o wide/.test(c)));
    if (/^kubectl get pod -n ingress-nginx/.test(c) || /^kubectl -n ingress-nginx get pod/.test(c)) {
      return res(`NAME                                    READY   STATUS    RESTARTS   AGE\n${INGRESS_POD}   1/1     Running   0          27d`);
    }
    if (/^kubectl get (svc|ep|deploy|pod|ingress)(,(svc|ep|deploy|pod|ingress))+/.test(c) || /^kubectl get all$/.test(c)) {
      return res([getPods(s), '', 'NAME           TYPE        CLUSTER-IP     PORT(S)', 'service/api    ClusterIP   10.43.118.52   80/TCP', '', 'NAME                     READY   UP-TO-DATE   AVAILABLE', 'deployment.apps/api      3/3     3            3', 'deployment.apps/worker   1/1     1            1'].join('\n'));
    }
    if (/^kubectl get svc api -o (yaml|json)$/.test(c)) return res(svcYaml(s), { clue: 'svc8080' });
    if (/^kubectl get svc( api)?( -o wide)?$/.test(c)) {
      return res(['NAME       TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)    AGE' + (/-o wide/.test(c) ? '    SELECTOR' : ''), 'api        ClusterIP   10.43.118.52    <none>        80/TCP     214d' + (/-o wide/.test(c) ? '    app=api' : ''), ...(/ api/.test(c) ? [] : ['postgres   ClusterIP   None            <none>        5432/TCP   214d'])].join('\n'));
    }
    if (/^kubectl get ep( api)?( -o wide)?$/.test(c)) return res(getEndpoints(s), { clue: s.targetPort === 8080 && isBroken(s) ? 'ep8080' : null });
    if (/^kubectl get ep api -o (yaml|json)$/.test(c)) {
      return res(['subsets:', '- addresses:', ...s.pods.map((p) => `  - ip: ${p.ip}\n    targetRef: {kind: Pod, name: ${p.name}}`), '  ports:', '  - name: http', `    port: {b}${s.targetPort}{/}`, '    protocol: TCP'].join('\n'), { clue: isBroken(s) ? 'ep8080' : null });
    }
    if (/^kubectl get deploy( api| worker)?$/.test(c)) {
      return res(['NAME     READY   UP-TO-DATE   AVAILABLE   AGE', 'api      3/3     3            3           214d', 'worker   1/1     1            1           214d'].filter((l, i) => i === 0 || !/ (api|worker)$/.test(c) || l.startsWith(c.split(' ').pop())).join('\n'));
    }
    if (/^kubectl get deploy api -o (yaml|json)$/.test(c)) {
      return res(['apiVersion: apps/v1', 'kind: Deployment', 'metadata:', '  name: api', '  annotations:', `    deployment.kubernetes.io/revision: "${s.fixKind === 'rollback' ? 14 : 13}"`, `    kubernetes.io/change-cause: ${rev(s).cause}`, 'spec:', '  replicas: 3', '  template:', '    spec:', '      containers:', '      - name: api', `        image: ${rev(s).image}`, '        ports:', `        - containerPort: {b}${s.appPort}{/}`, '        env:', '        - name: PORT', `          value: "${s.appPort}"`, '        readinessProbe:', `          httpGet: {path: /healthz, port: ${s.appPort}}`].join('\n'), { clue: s.appPort === 3000 ? 'listen3000' : null });
    }
    if (/^kubectl get ingress( shop)?$/.test(c)) return res('NAME   CLASS   HOSTS              ADDRESS        PORTS     AGE\nshop   nginx   shop.example.com   203.0.113.10   80, 443   214d');
    if (/^kubectl get events/.test(c)) return res(events(s));
    if (/^kubectl get (secret|cm|configmap|configmaps|secrets)/.test(c)) return res('NAME                 DATA   AGE\ndb                   1      214d\nkube-root-ca.crt     1      214d\n{d}# нічого не змінювалось за останній тиждень{/}');
    if (/^kubectl get nodes?$/.test(c)) return res('NAME     STATUS   ROLES    AGE    VERSION\nnode-a   Ready    <none>   88d    v1.31.4\nnode-b   Ready    <none>   88d    v1.31.4\nnode-c   Ready    <none>   88d    v1.31.4\nnode-d   Ready    <none>   88d    v1.31.4');
    if (/^kubectl get rs$|^kubectl get replicasets?$/.test(c)) {
      return res(`NAME                DESIRED   CURRENT   READY   AGE\napi-${REVISIONS[13].hash}   ${s.revision === 13 ? 3 : 0}         ${s.revision === 13 ? 3 : 0}         ${s.revision === 13 ? 3 : 0}       6m\napi-${REVISIONS[12].hash}   ${s.revision === 12 ? 3 : 0}         ${s.revision === 12 ? 3 : 0}         ${s.revision === 12 ? 3 : 0}       9d`);
    }

    // --- describe
    if ((m = c.match(/^kubectl describe pod (\S+)$/))) {
      const p = findPod(s, m[1]);
      if (p) return res(describePod(s, p), { clue: s.appPort === 3000 ? 'listen3000' : null });
      if (m[1] === 'postgres-0' || m[1] === WORKER_POD) return res(describeOtherPod(m[1]));
      return res(notFound('pods', m[1]));
    }
    if (/^kubectl describe pod$/.test(c)) return res(s.pods.map((p) => describePod(s, p)).join('\n\n'), { clue: 'listen3000' });
    if (/^kubectl describe svc( api)?$/.test(c)) return res(describeSvc(s), { clue: isBroken(s) ? 'svc8080' : null });
    if (/^kubectl describe deploy( api)?$/.test(c)) {
      return res([`Name:                   api`, `Namespace:              ${NS}`, `Replicas:               3 desired | 3 updated | 3 total | 3 available`, `StrategyType:           RollingUpdate`, `Pod Template:`, `  Containers:`, `   api:`, `    Image:      ${rev(s).image}`, `    Port:       {b}${s.appPort}/TCP{/}`, `    Readiness:  http-get http://:${s.appPort}/healthz`, `Conditions:`, `  Available      True    MinimumReplicasAvailable`, `  Progressing    True    NewReplicaSetAvailable`].join('\n'), { clue: s.appPort === 3000 ? 'listen3000' : null });
    }
    if (/^kubectl describe ingress( shop)?$/.test(c)) {
      return res(['Name:             shop', `Namespace:        ${NS}`, 'Address:          203.0.113.10', 'Ingress Class:    nginx', 'TLS:', '  shop-tls terminates shop.example.com', 'Rules:', '  Host              Path  Backends', '  ----              ----  --------', `  shop.example.com  /     api:80 (${endpoints(s)})`, 'Annotations:      cert-manager.io/cluster-issuer: letsencrypt', 'Events:           <none>'].join('\n'), { clue: isBroken(s) ? 'ep8080' : null });
    }

    // --- logs
    if ((m = c.match(/^kubectl logs (?:-f |--tail[ =]\d+ |-n ingress-nginx )*(\S+)(?: (?:-f|--tail[ =]\d+|-n ingress-nginx|-c \S+))*$/))) {
      const name = m[1];
      if (name === INGRESS_POD || /^(deploy )?ingress-nginx-controller$/.test(name) || /ingress-nginx-controller/.test(name)) return res(ingressLogs(s), { clue: isBroken(s) ? 'ingressRefused' : null });
      if (findPod(s, name) || name === 'deploy' || name === 'api') return res(apiLogs(s), { clue: s.appPort === 3000 ? 'listen3000' : null });
      if (name === 'postgres-0') return res(POSTGRES_LOGS);
      if (name === WORKER_POD) return res(WORKER_LOGS);
      if (/^-/.test(name)) return res('{r}error: expected \'logs [-f] [-p] (POD | TYPE/NAME) [-c CONTAINER]\'.{/}');
      return res(notFound('pods', name));
    }
    if (/^kubectl logs deploy (api|ingress-nginx-controller)/.test(c)) {
      return /ingress/.test(c) ? res(ingressLogs(s), { clue: isBroken(s) ? 'ingressRefused' : null }) : res(apiLogs(s), { clue: s.appPort === 3000 ? 'listen3000' : null });
    }

    // --- top
    if (/^kubectl top pod/.test(c)) return res(topPods(s), { clue: isBroken(s) ? 'idleCpu' : null });
    if (/^kubectl top nodes?/.test(c)) return res('NAME     CPU(cores)   CPU%   MEMORY(bytes)   MEMORY%\nnode-a   210m         10%    2101Mi          27%\nnode-b   290m         14%    2690Mi          34%\nnode-c   190m         9%     1980Mi          25%\nnode-d   620m         31%    4410Mi          56%');

    // --- exec
    if ((m = c.match(/^kubectl exec (?:-it |-i |-t |-ti )*(\S+) (?:-c \S+ )?-- (.+)$/))) {
      const p = findPod(s, m[1]);
      if (!p) return res(notFound('pods', m[1]));
      const r = execInPod(s, p, m[2]);
      return res(r.out, { clue: r.clue });
    }
    if (/^kubectl exec/.test(c)) return res('{d}Формат: kubectl exec <pod> -- <команда>, наприклад: kubectl exec ' + s.pods[0].name + ' -- curl -s localhost:3000/healthz{/}');

    // --- rollout
    if (/^kubectl rollout history deploy api$/.test(c)) return res(rolloutHistory(s), { clue: 'rollout' });
    if (/^kubectl rollout status deploy api$/.test(c)) return res('deployment "api" successfully rolled out');
    if (/^kubectl rollout undo deploy api/.test(c)) {
      if (s.revision === 12) return res('{y}deployment.apps/api skipped rollback (current template already matches revision 13){/}');
      s.revision = 12;
      s.appPort = s.envOverride ? s.appPort : REVISIONS[12].port;
      s.pods = makeApiPods(REVISIONS[12].hash, '20s');
      if (!isBroken(s) && !s.fixKind) s.fixKind = 'rollback';
      return res('deployment.apps/api rolled back\n{d}Waiting for deployment "api" rollout to finish: 3 of 3 updated replicas are available...{/}\ndeployment "api" successfully rolled out', { changed: true });
    }
    if (/^kubectl rollout restart deploy api$/.test(c)) {
      s.pods = makeApiPods(rev(s).hash, '12s');
      return res('deployment.apps/api restarted', { changed: true });
    }

    // --- зміни
    if ((m = c.match(/^kubectl delete pod (\S+)/))) {
      const p = findPod(s, m[1]);
      if (p) {
        const fresh = makeApiPods(rev(s).hash, '3s')[0];
        Object.assign(p, { name: fresh.name, ip: fresh.ip, age: '3s' });
        return res(`pod "${m[1]}" deleted`, { changed: true });
      }
      if (m[1] === 'postgres-0' || m[1] === WORKER_POD) return res(`pod "${m[1]}" deleted\n{d}(StatefulSet/Deployment одразу створив новий){/}`);
      return res(notFound('pods', m[1]));
    }
    if (/^kubectl scale/.test(c)) return res('deployment.apps/api scaled\n{d}# нових подів стало більше, але 502 нікуди не зникли{/}');
    if (/^kubectl patch svc api/.test(c)) {
      const tp = raw.match(/targetPort["']?\s*[:=]\s*["']?(\d+|http)/i);
      if (!tp) return res('{r}error: невідомий формат патчу.{/} {d}Підказка: kubectl patch svc api -p \'{"spec":{"ports":[{"port":80,"targetPort":3000}]}}\'{/}');
      if (tp[1] === 'http') return res('service/api patched\n{y}Увага: контейнер не має порту з іменем "http", тож Service не знайде куди слати трафік.{/} {d}(Іменовані порти — хороша ідея, але спочатку треба додати name: http у containerPort деплойменту.){/}');
      s.targetPort = Number(tp[1]);
      if (!isBroken(s) && !s.fixKind) s.fixKind = 'patch';
      return res('service/api patched', { changed: true });
    }
    if (/^kubectl edit/.test(c)) return res('{d}Інтерактивний редактор у симуляторі недоступний. Використай kubectl patch або kubectl set.{/}');
    if (/^kubectl set env deploy api/.test(c)) {
      const pm = raw.match(/PORT=(\d+)/);
      if (!pm) return res('{r}error: потрібно вказати змінну, наприклад PORT=...{/}');
      s.appPort = Number(pm[1]);
      s.envOverride = true;
      s.pods = makeApiPods('59d7c8b6f', '15s');
      if (!isBroken(s) && !s.fixKind) s.fixKind = 'env';
      return res('deployment.apps/api env updated\n{d}Waiting for rollout...{/}\ndeployment "api" successfully rolled out', { changed: true });
    }
    if (/^kubectl (apply|create|replace)/.test(c)) return res('{d}У симуляторі немає файлів маніфестів. Змінюй ресурси через kubectl patch / set / rollout.{/}');
    if (/^kubectl config|^kubectl cluster-info|^kubectl version/.test(c)) return res('Kubernetes control plane is running at https://prod-eu-1.k8s.shop.example:6443\n{d}context: prod-eu-1, namespace: shop{/}');

    if ((m = c.match(/^kubectl get (\S+)/))) return res(`{r}error: the server doesn't have a resource type "${m[1]}"{/}`);
    return res('{r}error: unknown command or flags.{/} {d}Набери help, щоб побачити, що підтримує симулятор.{/}');
  }

  // ---------- метадані сценарію ----------

  window.SCENARIOS = window.SCENARIOS || {};
  window.SCENARIOS['502-friday'] = {
    id: '502-friday',
    title: '502 у п’ятницю ввечері',
    difficulty: 'Середній',
    tags: ['Kubernetes', 'Ingress', 'Networking'],
    clockStart: '2026-11-27T18:48:00',
    prompt: 'oncall@laptop:~$',
    termTitle: 'oncall@laptop — prod-eu-1 / shop',
    intro: {
      connected: 'Підключено до кластера prod-eu-1 (namespace: shop).',
      examples: ['kubectl get pods', 'curl -I https://shop.example.com'],
      noFiles: 'Це твій ноутбук, тут нічого цікавого. Проблема в кластері: спробуй kubectl.',
      noSsh: 'Прямого доступу до нод немає. Працюй через kubectl.',
    },
    messages: { goal: 'Повернути сайт до життя', fixed: 'Частка 5xx падає. Ingress знову отримує відповіді від api.', broken: 'Сайт знову віддає 502.' },
    // 30 точок по хвилині: до деплою ~0.3%, після ~97%
    chart: {
      title: 'Частка 5xx, shop.example.com', legend: 'останні 30 хв · пунктир = деплой v2.14.0', marker: 24, limit: 5,
      seed: (i) => (i < 24 ? 0.1 + Math.random() * 0.5 : i === 24 ? 41 : 95 + Math.random() * 4),
      next: (s) => (isBroken(s) ? 95 + Math.random() * 4.5 : Math.random() * 0.4),
    },
    penalty: { rollback: 50, env: 100 },
    briefing: {
      alert: 'shop.example.com — частка 5xx > 90%',
      source: 'Alertmanager · severity: critical',
      story: [
        'П’ятниця, 18:48. Ти на чергуванні.',
        'О 18:42 команда викотила реліз <b>api v2.14.0</b> і розійшлася на вихідні. За кілька хвилин магазин почав віддавати <b>502 Bad Gateway</b> майже на кожен запит.',
        'Kubernetes-кластер <code>prod-eu-1</code>, namespace <code>shop</code>. У тебе є термінал із доступом через kubectl.',
        'Знайди першопричину і поверни сайт до життя.',
      ],
    },
    architecture: [
      { id: 'users', label: 'Користувачі', sub: 'shop.example.com', cmd: 'curl -I https://shop.example.com' },
      { id: 'ingress', label: 'Ingress', sub: 'ingress-nginx', cmd: `kubectl logs -n ingress-nginx ${INGRESS_POD}` },
      { id: 'svc', label: 'Service', sub: 'api :80', cmd: 'kubectl describe svc api' },
      { id: 'pods', label: 'Pods', sub: 'api × 3', cmd: 'kubectl get pods -o wide' },
      { id: 'db', label: 'Postgres', sub: 'postgres-0', cmd: 'kubectl logs postgres-0' },
    ],
    nodeStatus(s) {
      const b = isBroken(s);
      return {
        users: b ? ['bad', '502'] : ['ok', '200'],
        ingress: b ? ['bad', '5xx'] : ['ok', 'OK'],
        svc: ['ok', 'OK'],
        pods: ['ok', '3/3 Ready'],
        db: ['ok', 'OK'],
      };
    },
    clues: {
      ingressRefused: 'Ingress отримує <b>Connection refused</b> при підключенні до подів api на порт <b>8080</b>.',
      ep8080: 'Endpoints сервісу api ведуть на <b>:8080</b>.',
      svc8080: 'У Service api стоїть <b>targetPort: 8080</b>.',
      listen3000: 'Застосунок v2.14.0 слухає порт <b>3000</b>.',
      refused8080: 'Усередині пода порт 8080 відповідає <b>Connection refused</b>.',
      rollout: 'Останній реліз змінив порт: <b>PORT 8080 → 3000</b>.',
      idleCpu: 'Поди api майже не навантажені: до них не доходить трафік користувачів.',
      tlsok: 'TLS-сертифікат дійсний — проблема не в HTTPS.',
    },
    keyClues: ['ingressRefused', 'ep8080', 'svc8080', 'listen3000', 'rollout'],
    hints: [
      'Хто саме повертає 502? Це відповідь <b>ingress-nginx</b>: він не зміг поговорити з бекендом. Подивись його логи, клікнувши на блок <b>Ingress</b> на схемі.',
      'Порівняй два числа: на який порт ingress шле трафік (<code>kubectl get endpoints</code>) і на якому порту реально слухає застосунок (<code>kubectl logs</code> будь-якого пода api).',
      'Service <code>api</code> досі має <code>targetPort: 8080</code>, а v2.14.0 слухає <code>3000</code>. Полагодь Service:<br><code>kubectl patch svc api -p \'{"spec":{"ports":[{"port":80,"targetPort":3000}]}}\'</code><br>або відкоти реліз: <code>kubectl rollout undo deploy/api</code>.',
    ],
    diagnosis: {
      question: 'Що є першопричиною 502?',
      correct: 'port',
      options: [
        { id: 'db', text: 'База даних перевантажена, і api не встигає відповідати', why: 'У Postgres справді є повільні запити, але вони були й до релізу. До того ж повільна БД дала б 504 (timeout), а не миттєвий 502 з Connection refused.' },
        { id: 'crash', text: 'Новий реліз падає при старті (CrashLoopBackOff)', why: 'Усі три поди Running, 0 рестартів, readiness-проба проходить. Застосунок живий.' },
        { id: 'port', text: 'Service шле трафік на порт 8080, а новий реліз слухає 3000' },
        { id: 'tls', text: 'Протермінувався TLS-сертифікат на ingress', why: 'Проблема з сертифікатом зламала б HTTPS-з’єднання ще до відповіді. А тут nginx успішно відповідає, просто з кодом 502.' },
        { id: 'scale', text: 'Замало реплік, поди не витримують навантаження', why: 'Поди майже не навантажені (див. kubectl top pods): трафік до них взагалі не доходить.' },
      ],
    },
    isBroken,
    initialState,
    run,
    completions(s) {
      return [
        ...s.pods.map((p) => p.name), 'postgres-0', WORKER_POD, INGRESS_POD,
        'kubectl', 'get', 'describe', 'logs', 'exec', 'top', 'rollout', 'history', 'undo', 'patch', 'delete', 'scale', 'set', 'env',
        'pods', 'svc', 'endpoints', 'deploy', 'ingress', 'events', 'nodes', 'api', 'curl', 'help', 'clear', 'hint',
        '-n', 'ingress-nginx', 'https://shop.example.com', '-o', 'wide', 'yaml',
      ];
    },
    help: [
      '{b}Що можна робити в симуляторі{/}',
      '  {c}kubectl get{/} pods | svc | endpoints | deploy | ingress | events | nodes   {d}[-o wide | -o yaml]{/}',
      '  {c}kubectl describe{/} pod <name> | svc api | deploy api | ingress shop',
      '  {c}kubectl logs{/} <pod>          {d}ingress-контролер живе в -n ingress-nginx{/}',
      '  {c}kubectl exec{/} <pod> -- <cmd>  {d}curl, ss -tlnp, env{/}',
      '  {c}kubectl top{/} pods | nodes',
      '  {c}kubectl rollout{/} history | undo | restart deploy/api',
      '  {c}kubectl{/} patch | set env | scale | delete pod',
      '  {c}curl{/} [-I] https://shop.example.com',
      '',
      '  {c}clear{/}, {c}history{/}, Tab — автодоповнення, ↑/↓ — історія команд',
      '  {d}Клік на блок схеми ліворуч підставляє корисну команду.{/}',
    ].join('\n'),
    postmortem(s) {
      const fix = {
        patch: 'Ти оновив <code>targetPort</code> у Service до 3000. Це правильний фікс: реліз v2.14.0 лишився в проді, і тепер Service відповідає застосунку.',
        rollback: 'Ти відкотив реліз до v2.13.2. У п’ятницю ввечері це чесний і швидкий спосіб загасити пожежу. Але v2.14.0 досі не можна задеплоїти: спершу треба оновити Service.',
        env: 'Ти примусив застосунок знову слухати 8080 через змінну PORT. Це робочий обхід, але тепер конфігурація деплойменту розходиться з тим, що в репозиторії, і наступний деплой знову все зламає.',
      }[s.fixKind] || '';
      return {
        what: 'Реліз v2.14.0 переїхав з express на fastify і змінив порт застосунку з 8080 на 3000. Розробники оновили <code>containerPort</code> і readiness-проби в Deployment, тому Kubernetes вважав поди здоровими. Але <b>Service api</b> лежить в іншому маніфесті й досі вказував <code>targetPort: 8080</code>. Ingress слав запити на порт, де ніхто не слухає, отримував <i>Connection refused</i> і віддавав користувачам 502.',
        fix,
        why: 'Readiness-проба перевіряє под зсередини, а не весь шлях запиту «ingress → Service → под». Тому всі індикатори були зелені, хоча до застосунку не доходив жоден запит.',
        prevent: [
          'Іменовані порти: <code>containerPort</code> з <code>name: http</code>, а в Service <code>targetPort: http</code>. Тоді зміна номера порту не ламає Service.',
          'Smoke-тест після деплою через справжній ingress, а не лише readiness-проби.',
          'Автоматичний rollback, якщо частка 5xx різко зростає після релізу.',
          'Тримати Service і Deployment в одному чарті чи kustomization, щоб їх рев’юїли разом.',
        ],
      };
    },
  };
})();
