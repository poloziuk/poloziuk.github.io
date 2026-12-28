/* Конспекти тем, друга частина: Services & Networking, Workloads & Scheduling, Storage. Розмітку описано в lessons.js. */
(function () {
  const L = (window.CKA_LESSONS = window.CKA_LESSONS || {});

  // ==================== Services & Networking ====================

  L['n-pods'] = String.raw`
# Коротко
- Кожен под має власну адресу. Поди бачать один одного напряму, без NAT, навіть на різних нодах.
- Контейнери в одному поді ділять мережу: між собою ходять через ~localhost~ і не можуть зайняти той самий порт.
- Адреса пода тимчасова. Для сталої адреси потрібен Service.
# Розбір
## Чотири види з’єднань
- Контейнер до контейнера в поді: ~localhost:порт~.
- Под до пода: адреса пода, шлях будує мережевий плагін.
- Под до сервісу: стала ClusterIP та ім’я, розподіляє kube-proxy.
- Ззовні до сервісу: NodePort, LoadBalancer, Ingress або Gateway.
## Три мережі, які не повинні перетинатися
~~~
мережа нод        192.168.10.0/24    її дає інфраструктура
мережа подів      10.244.0.0/16      --pod-network-cidr
мережа сервісів   10.96.0.0/12       --service-cluster-ip-range
~~~
Дізнатися поточні:
~~~
kubectl get nodes -o jsonpath='{range .items[*]}{.metadata.name}{"\t"}{.spec.podCIDR}{"\n"}{end}'
grep -E 'cluster-cidr|service-cluster-ip-range' /etc/kubernetes/manifests/*.yaml
~~~
Деякі плагіни роздають адреси самі й на ~podCIDR~ не зважають.
## Перевірити зв’язок
~~~
kubectl get pods -o wide                             # адреси й ноди
kubectl exec web -- wget -qO- -T 2 http://10.244.1.7:80
kubectl run tmp --rm -it --image=busybox:1.37 --restart=Never -- nc -zv -w 2 10.244.1.7 80
~~~
В образі немає жодних утиліт? Підключи тимчасовий контейнер до живого пода:
~~~
kubectl debug -it web --image=busybox:1.37 --target=app
~~~
## Звузити пошук
- Не працює лише між нодами: плагін або мережа між нодами (закритий порт тунелю).
- Не працює і на одній ноді: NetworkPolicy, або застосунок не слухає.
- Застосунок слухає ~127.0.0.1~, а не ~0.0.0.0~: з іншого пода його не видно.
# Пастки
- ~containerPort~ у маніфесті лише довідка. Він порту не відкриває й не закриває.
- ~hostNetwork: true~ дає поду мережу ноди: порти можуть конфліктувати, а щоб працювали імена кластера, потрібна ~dnsPolicy: ClusterFirstWithHostNet~.
# Спробуй
- Запусти два поди на різних нодах через ~nodeName~ і перевір зв’язок напряму.
- Створи под із двома контейнерами: nginx і busybox. З другого відкрий ~localhost:80~.
# Перевір себе
? Два контейнери в поді слухають порт 80. Що станеться?
= Другий не зможе зайняти порт і впаде: мережа в них спільна.
? Поди на одній ноді бачать одне одного, а між нодами ні. Де проблема?
= У мережевому плагіні або мережі між нодами.
# Документація
+ Мережева модель | concepts/services-networking/
+ Мережа кластера | concepts/cluster-administration/networking/
+ Тимчасові контейнери | tasks/debug/debug-application/debug-running-pod/
`;

  L['n-svc'] = String.raw`
# Коротко
- Service дає сталу адресу й ім’я групі подів. Поди він вибирає за мітками через ~selector~.
- **ClusterIP** лише всередині кластера, **NodePort** на порту кожної ноди, **LoadBalancer** через зовнішній балансувальник.
- Адреси подів сервісу лежать в **EndpointSlice**. Порожньо: selector не збігся або поди не Ready.
# Розбір
## Створити швидко
~~~
kubectl expose deploy web -n shop --name=web --port=80 --target-port=8080
kubectl expose deploy web -n shop --name=web-np --port=80 --target-port=8080 --type=NodePort
~~~
~expose~ сам бере selector із Deployment, тому помилитися важче. ~kubectl create svc clusterip web --tcp=80:8080~ ставить selector ~app=web~, навіть якщо мітки інші.
## Три порти
~~~
apiVersion: v1
kind: Service
metadata:
  name: web
  namespace: shop
spec:
  type: NodePort
  selector:
    app: web
  ports:
  - name: http
    port: 80            # порт сервісу
    targetPort: 8080    # порт контейнера, число або назва порту
    nodePort: 30080     # порт на кожній ноді, 30000-32767
~~~
## Типи
- **ClusterIP**: типовий.
- **NodePort**: містить у собі ClusterIP. Працює через будь-яку ноду, навіть якщо пода на ній немає.
- **LoadBalancer**: містить NodePort. Без хмари або MetalLB зовнішня адреса лишиться ~<pending>~.
- **ExternalName**: лише DNS-псевдонім на зовнішнє ім’я.
- **Headless** (~clusterIP: None~): DNS повертає адреси самих подів. Потрібен для StatefulSet.
## Перевірка
~~~
kubectl get svc web -n shop -o wide
kubectl get endpointslices -n shop -l kubernetes.io/service-name=web
curl http://<адреса ноди>:30080
~~~
## Сервіс без selector
Kubernetes тоді не створює EndpointSlice сам. Його додають руками, наприклад щоб дати ім’я базі поза кластером.
## Корисні поля
- ~sessionAffinity: ClientIP~: клієнт потрапляє на той самий под.
- ~externalTrafficPolicy: Local~: зберігає адресу клієнта, але відповідають лише ноди, де є под.
# Пастки
- Переплутані ~port~ і ~targetPort~: endpoints є, а з’єднання відхиляється.
- ~kubectl get endpoints~ ще працює, але тип Endpoints застарів. Дивись ~endpointslices~.
- ~nodePort~ поза діапазоном 30000-32767 API не прийме.
# Перевір себе
? Сервіс типу LoadBalancer у kind має EXTERNAL-IP pending. Він зламаний?
= Ні, зовнішнього балансувальника нема кому створити. Через NodePort і ClusterIP сервіс працює.
? Навіщо targetPort задавати назвою?
= Щоб змінювати номер порту в поді, не чіпаючи сервіс.
# Документація
+ Service | concepts/services-networking/service/
+ EndpointSlice | concepts/services-networking/endpoint-slices/
+ Віртуальні адреси | reference/networking/virtual-ips/
`;

  L['n-dns'] = String.raw`
# Коротко
- Повне ім’я сервісу: ~сервіс.namespace.svc.cluster.local~. У своєму namespace досить ~сервіс~, в іншому ~сервіс.namespace~.
- CoreDNS це Deployment у ~kube-system~, його сервіс називається ~kube-dns~, а конфігурація лежить у ConfigMap ~coredns~.
- Не працюють усі імена: поди CoreDNS, потім сервіс kube-dns, потім Corefile.
# Розбір
## Перевірка
~~~
kubectl run tmp --rm -it --image=busybox:1.37 --restart=Never -- nslookup kubernetes.default.svc.cluster.local
kubectl exec web -- cat /etc/resolv.conf
kubectl get pods -n kube-system -l k8s-app=kube-dns
kubectl logs -n kube-system -l k8s-app=kube-dns
kubectl get endpointslices -n kube-system -l kubernetes.io/service-name=kube-dns
~~~
~nameserver~ у ~/etc/resolv.conf~ має збігатися з ClusterIP сервісу ~kube-dns~. Його задає ~clusterDNS~ у конфігурації kubelet.
## Corefile
~~~
.:53 {
    errors
    health
    ready
    kubernetes cluster.local in-addr.arpa ip6.arpa {
        pods insecure
        fallthrough in-addr.arpa ip6.arpa
    }
    forward . /etc/resolv.conf
    cache 30
    loop
    reload
    loadbalance
}
~~~
- ~kubernetes~: відповідає за імена кластера.
- ~forward~: куди слати все інше.
- ~reload~: сам підхоплює зміни, зазвичай за хвилину-дві.
## Типові зміни
Окремий сервер для корпоративного домену:
~~~
corp.example:53 {
    errors
    cache 30
    forward . 10.20.0.53
}
~~~
Додатковий домен кластера, старий теж працює:
~~~
kubernetes cluster.local lab.local in-addr.arpa ip6.arpa {
~~~
Застосувати:
~~~
kubectl get cm coredns -n kube-system -o yaml > /root/coredns-backup.yaml
kubectl edit cm coredns -n kube-system
kubectl rollout restart deploy coredns -n kube-system
~~~
## Імена подів
- Под: ~10-244-1-7.shop.pod.cluster.local~, крапки в адресі замінено дефісами.
- Под StatefulSet із headless-сервісом: ~db-0.db.shop.svc.cluster.local~.
# Пастки
- Перед правкою збережи копію ConfigMap: одна описка кладе DNS усього кластера.
- Впав CoreDNS із ~Loop detected~: ~forward~ веде назад до нього ж. Часто винен локальний ~systemd-resolved~.
- NetworkPolicy на вихідний трафік легко блокує DNS. Дозволь порт 53, UDP і TCP.
# Перевір себе
? З namespace web треба звернутися до сервісу db у namespace data. Яке найкоротше ім’я?
= ~db.data~
? Поди CoreDNS Running, а nslookup каже timed out. Що далі?
= Endpoints сервісу ~kube-dns~, його selector, а також NetworkPolicy у namespace клієнта.
# Документація
+ DNS для сервісів і подів | concepts/services-networking/dns-pod-service/
+ Налаштування CoreDNS | tasks/administer-cluster/dns-custom-nameservers/
+ Діагностика DNS | tasks/administer-cluster/dns-debugging-resolution/
`;

  L['n-pol'] = String.raw`
# Коротко
- Без політик дозволено все. Щойно под вибрано хоч однією політикою, для цього напрямку працює лише те, що дозволено явно.
- Політики додаються: якщо дозволяє хоч одна, трафік проходить. Заборонного правила немає.
- Один дефіс означає «і», два дефіси означають «або». На цьому помиляються найчастіше.
# Розбір
## Закрити все, потім відкривати потрібне
~~~
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny
  namespace: shop
spec:
  podSelector: {}                  # усі поди namespace
  policyTypes: ["Ingress", "Egress"]
~~~
## Пустити api до бази на порт 5432
~~~
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: db-guard
  namespace: shop
spec:
  podSelector:
    matchLabels:
      app: db                      # кого захищаємо
  policyTypes: ["Ingress"]
  ingress:
  - from:                          # кого пускаємо
    - podSelector:
        matchLabels:
          app: api
    ports:
    - protocol: TCP
      port: 5432                   # порт пода, а не сервісу
~~~
## «І» та «або»
~~~
# І: поди app=api саме з namespace backend
- from:
  - namespaceSelector:
      matchLabels:
        kubernetes.io/metadata.name: backend
    podSelector:
      matchLabels:
        app: api

# АБО: будь-який под із backend, а також app=api з власного namespace
- from:
  - namespaceSelector:
      matchLabels:
        kubernetes.io/metadata.name: backend
  - podSelector:
      matchLabels:
        app: api
~~~
Мітку ~kubernetes.io/metadata.name~ кожен namespace отримує сам.
## Вихідний трафік і DNS
~~~
egress:
- to:
  - podSelector:
      matchLabels:
        app: db
  ports:
  - port: 5432
- to:
  - namespaceSelector:
      matchLabels:
        kubernetes.io/metadata.name: kube-system
  ports:
  - port: 53
    protocol: UDP
  - port: 53
    protocol: TCP
~~~
## Перевірка
~~~
kubectl describe netpol db-guard -n shop
kubectl exec -n shop api -- nc -zv -w 2 db 5432      # має пройти
kubectl exec -n shop web -- nc -zv -w 2 db 5432      # має зависнути
~~~
Перевіряй обидва боки: і дозволене, і заборонене.
# Пастки
- ~podSelector~ без ~namespaceSelector~ стосується лише власного namespace політики.
- ~from: []~ або пропущений ~from~ означає «від усіх», а ~ingress: []~ означає «ні від кого».
- Для з’єднання мають дозволити обидва кінці: egress клієнта й ingress сервера. Відповідь на дозволене з’єднання проходить сама.
- Просять вибрати найобмеженішу з готових політик: читай, чи не відкриває вона зайвого, а не лише чи працює.
# Перевір себе
? Є default-deny і політика, що дозволяє api. Чи пройде api?
= Так. Політики додаються, порядок неважливий.
? from і ports стоять двома окремими елементами списку ingress. Що вийде?
= Два правила: «від api на будь-який порт» або «від будь-кого на 5432». Ширше, ніж хотілося.
# Документація
+ Network Policies | concepts/services-networking/network-policies/
+ Приклад крок за кроком | tasks/administer-cluster/declare-network-policy/
`;

  L['n-ing'] = String.raw`
# Коротко
- Ingress описує HTTP-правила: який хост і шлях до якого сервісу. Виконує їх **контролер**, і його треба встановити окремо.
- ~ingressClassName~ каже, який контролер обслуговує правило.
- Ingress API заморожений: він працює і лишається, але нові можливості з’являються в Gateway API. На іспиті є обидва.
# Розбір
## Створити однією командою
~~~
kubectl create ingress shop -n shop --class=nginx \
  --rule="shop.example/*=web:80" \
  --rule="shop.example/api*=api:8080"
~~~
Зірочка в кінці шляху дає ~pathType: Prefix~, без неї буде ~Exact~.
## Той самий YAML
~~~
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: shop
  namespace: shop
spec:
  ingressClassName: nginx
  tls:
  - hosts: ["shop.example"]
    secretName: shop-tls
  rules:
  - host: shop.example
    http:
      paths:
      - path: /api
        pathType: Prefix
        backend:
          service:
            name: api
            port:
              number: 8080
      - path: /
        pathType: Prefix
        backend:
          service:
            name: web
            port:
              number: 80
~~~
## TLS
~~~
kubectl create secret tls shop-tls -n shop --cert=tls.crt --key=tls.key
~~~
Secret має бути в тому самому namespace, що й Ingress.
## Перевірка
~~~
kubectl get ingressclass
kubectl get ingress -n shop                  # ADDRESS має заповнитись
kubectl describe ingress shop -n shop        # чи знайдено сервіси й адреси подів
curl -H "Host: shop.example" http://<адреса контролера>/api
curl -k --resolve shop.example:443:<адреса> https://shop.example/
~~~
## Як шукати поломку
- 404 від контролера: жодне правило не збіглося, перевір ~host~ і ~path~.
- 503: правило є, а сервіс без endpoints.
- ADDRESS порожній: немає контролера або не той ~ingressClassName~.
- Застосунок сам віддає 404: він не знає префікса ~/api~. Переписування шляху налаштовують анотаціями, у кожного контролера вони свої.
# Пастки
- Ingress посилається лише на сервіси зі свого namespace.
- ~Prefix~ порівнює частини шляху цілком: ~/api~ підходить для ~/api/v1~, але не для ~/apiary~.
- У ~backend~ пишуть порт **сервісу**, а не контейнера.
# Спробуй
- У kind або minikube встанови будь-який Ingress-контролер, розгорни два сервіси й розведи їх за шляхом.
- Зроби самопідписаний сертифікат, додай TLS і перевір через ~curl -k~.
- Перепиши це правило на HTTPRoute.
# Перевір себе
? Ingress створено, правила правильні, але нічого не відповідає. Що перевіриш першим?
= Чи є в кластері контролер і чи збігається ~ingressClassName~ з ~kubectl get ingressclass~.
? Запит на /apiary, правило Prefix /api. Збіжиться?
= Ні. Префікс порівнюється частинами між скісними рисками.
# Документація
+ Ingress | concepts/services-networking/ingress/
+ Контролери | concepts/services-networking/ingress-controllers/
`;

  L['n-gw'] = String.raw`
# Коротко
- Три об’єкти: **GatewayClass** (який контролер), **Gateway** (порт, протокол, TLS), **HTTPRoute** (куди веде шлях).
- Маршрут чіпляється до входу через ~parentRefs~. Без цього він нічого не робить.
- Типи Gateway API це CRD: їх і контролер встановлюють окремо.
# Розбір
## Вхід
~~~
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: shop
  namespace: shop
spec:
  gatewayClassName: lab
  listeners:
  - name: http
    port: 80
    protocol: HTTP
  - name: https
    hostname: shop.example
    port: 443
    protocol: HTTPS
    tls:
      mode: Terminate
      certificateRefs:
      - name: shop-tls
~~~
## Маршрут із поділом трафіку
~~~
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: shop
  namespace: shop
spec:
  parentRefs:
  - name: shop
    sectionName: http          # необов’язково: конкретний listener
  hostnames: ["shop.example"]
  rules:
  - matches:
    - path:
        type: PathPrefix
        value: /api
    backendRefs:
    - name: api-v1
      port: 8080
      weight: 90
    - name: api-v2
      port: 8080
      weight: 10
  - backendRefs:               # без matches: усе інше
    - name: web
      port: 80
~~~
## Перенести Ingress
- ~ingressClassName~ → ~gatewayClassName~ у Gateway.
- ~tls.secretName~ → ~listeners[].tls.certificateRefs~.
- ~rules[].host~ → ~hostnames~ у HTTPRoute, а для TLS ще ~hostname~ у listener.
- ~path~ і ~pathType: Prefix~ → ~matches[].path~ з ~PathPrefix~.
- ~backend.service~ → ~backendRefs~ з ~name~ і ~port~.
Спершу створи й перевір нове, потім видаляй Ingress.
## Фільтри
~~~
filters:
- type: RequestRedirect
  requestRedirect:
    scheme: https
    statusCode: 301
~~~
Ще є ~URLRewrite~ і ~RequestHeaderModifier~. Анотації конкретного контролера для цього не потрібні.
## Перевірка
~~~
kubectl get gatewayclass
kubectl get gateway -n shop          # ADDRESS і PROGRAMMED
kubectl describe httproute shop -n shop
curl -H "Host: shop.example" http://<адреса>/api
~~~
У стані маршруту мають бути ~Accepted: True~ і ~ResolvedRefs: True~. Друге False: немає такого сервісу або порту.
# Пастки
- Маршрут з іншого namespace Gateway типово не прийме. Це дозволяє ~listeners[].allowedRoutes.namespaces.from: All~.
- ~hostnames~ маршруту має перетинатися з ~hostname~ listener-а, інакше маршрут не приєднається.
- ~weight~ це частка, а не відсоток: 9 і 1 дають те саме, що 90 і 10.
- Щоб послатися на сервіс в іншому namespace, там потрібен ~ReferenceGrant~.
# Перевір себе
? Який об’єкт змінить розробник, щоб додати новий шлях?
= HTTPRoute. Gateway зазвичай належить тим, хто відповідає за інфраструктуру.
? ResolvedRefs: False. Що перевіриш?
= Назву, namespace і порт сервісу в ~backendRefs~ та Secret у ~certificateRefs~.
# Документація
+ Gateway API у Kubernetes | concepts/services-networking/gateway/
+ Офіційний сайт Gateway API | https://gateway-api.sigs.k8s.io/
`;

  // ==================== Workloads & Scheduling ====================

  L['w-roll'] = String.raw`
# Коротко
- Зміна шаблону пода в Deployment створює новий ReplicaSet і поступово переводить на нього репліки.
- Відкат: ~kubectl rollout undo~. Він повертає попередній шаблон, а не кількість реплік.
- ~maxSurge~ каже, скільки подів можна мати зверху, ~maxUnavailable~ скількох може бракувати. Типово обидва 25%.
# Розбір
## Повний цикл
~~~
kubectl create deploy web -n shop --image=nginx:1.28 --replicas=3
kubectl set image deploy/web -n shop nginx=nginx:1.29
kubectl rollout status deploy/web -n shop
kubectl rollout history deploy/web -n shop
kubectl rollout history deploy/web -n shop --revision=2
kubectl rollout undo deploy/web -n shop
kubectl rollout undo deploy/web -n shop --to-revision=1
~~~
У ~set image~ зліва від знака ~=~ стоїть назва **контейнера**, а не Deployment.
## Стратегії
~~~
spec:
  replicas: 4
  revisionHistoryLimit: 10          # скільки старих ReplicaSet зберігати
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1
      maxUnavailable: 0             # спершу піднімаємо новий, потім прибираємо старий
~~~
~Recreate~ спершу зупиняє всі старі поди, потім запускає нові. Є простій, зате дві версії не працюють разом.
## Причина зміни в історії
~~~
kubectl annotate deploy/web -n shop kubernetes.io/change-cause="nginx 1.29"
~~~
## Кілька змін за раз
~~~
kubectl rollout pause deploy/web -n shop
kubectl set image deploy/web -n shop nginx=nginx:1.29
kubectl set resources deploy/web -n shop --requests=cpu=100m
kubectl rollout resume deploy/web -n shop
~~~
## Оновлення застрягло
~~~
kubectl get rs -n shop
kubectl describe pod <новий под> -n shop
~~~
Старі поди далі працюють, доки нові не стануть Ready. Після ~progressDeadlineSeconds~ (типово 600) Deployment позначить себе як невдалий, але сам не відкотиться.
## Заготовка YAML
~~~
kubectl create deploy web --image=nginx:1.29 --replicas=3 --dry-run=client -o yaml > web.yaml
~~~
# Пастки
- ~scale~ нової ревізії не створює: змінюється лише кількість, а не шаблон.
- ~undo~ двічі поспіль повертає туди, звідки почав.
- ~spec.selector~ після створення змінити не можна.
- Без ~readinessProbe~ под вважається готовим одразу після старту, і поломане оновлення пройде до кінця.
# Перевір себе
? Є 4 репліки, maxSurge 1, maxUnavailable 0. Скільки подів щонайбільше й щонайменше?
= Щонайбільше 5, робочих щонайменше 4.
? Як перезапустити всі поди, нічого не змінюючи?
= ~kubectl rollout restart deploy/web~. Поди заміняться поступово.
# Документація
+ Deployment | concepts/workloads/controllers/deployment/
`;

  L['w-conf'] = String.raw`
# Коротко
- **ConfigMap** для звичайних налаштувань, **Secret** для паролів і ключів. Обидва діють у межах namespace.
- Дати їх поду можна двома шляхами: змінні середовища або файли в томі.
- Файли в томі з часом оновлюються самі. Змінні середовища ні: потрібен перезапуск пода.
# Розбір
## Створити
~~~
kubectl create cm app -n shop --from-literal=MODE=prod --from-literal=LEVEL=info
kubectl create cm nginx-conf -n shop --from-file=nginx.conf
kubectl create secret generic db -n shop --from-literal=password='S3cret!'
kubectl create secret tls web-tls -n shop --cert=tls.crt --key=tls.key
kubectl create secret docker-registry reg -n shop --docker-server=... --docker-username=... --docker-password=...
~~~
## Підключити
~~~
spec:
  containers:
  - name: app
    image: nginx:1.29
    env:
    - name: DB_PASSWORD              # одна змінна
      valueFrom:
        secretKeyRef:
          name: db
          key: password
    envFrom:                         # усі ключі одразу
    - configMapRef:
        name: app
    volumeMounts:
    - name: conf
      mountPath: /etc/nginx/nginx.conf
      subPath: nginx.conf            # лише один файл, решта теки на місці
    - name: creds
      mountPath: /etc/creds
      readOnly: true
  volumes:
  - name: conf
    configMap:
      name: nginx-conf
  - name: creds
    secret:
      secretName: db                 # тут secretName, а не name
~~~
## Прочитати Secret
~~~
kubectl get secret db -n shop -o jsonpath='{.data.password}' | base64 -d
~~~
base64 це лише кодування, а не захист. Хто може читати Secret через API, той бачить пароль.
## Змінити й застосувати
~~~
kubectl edit cm app -n shop
kubectl rollout restart deploy/web -n shop
kubectl exec -n shop deploy/web -- env | grep MODE
~~~
Для YAML зручно писати ~stringData~: туди пишуть звичайний текст, а Kubernetes сам закодує його в ~data~.
## Незмінні
~immutable: true~ забороняє правити об’єкт. Потрібне інше значення: створюють новий об’єкт із новим ім’ям або видаляють і створюють заново.
# Пастки
- Файл, змонтований через ~subPath~, після зміни ConfigMap **не** оновлюється.
- Монтування тома на наявну теку ховає весь її вміст. Рятує ~subPath~.
- Под у ~CreateContainerConfigError~: немає об’єкта або ключа. Точну назву покаже ~describe~.
- ~echo пароль | base64~ додає зайвий перенос рядка. Пиши ~echo -n~.
- Значення в ConfigMap це рядки: ~"true"~ і ~"8080"~ бери в лапки.
# Спробуй
- Створи ConfigMap із двома ключами. Один передай змінною, другий файлом. Зміни обидва й подивись, що оновилося без перезапуску.
- Поклади власну ~index.html~ в nginx через ConfigMap.
# Перевір себе
? Змінив ConfigMap, а застосунок бачить старе значення змінної. Чому?
= Змінні читаються лише під час старту контейнера. Зроби ~rollout restart~.
? Чим відрізняються env і envFrom?
= ~env~ задає змінні по одній і дозволяє іншу назву. ~envFrom~ бере всі ключі як є.
# Документація
+ ConfigMap у подах | tasks/configure-pod-container/configure-pod-configmap/
+ Secrets | concepts/configuration/secret/
`;

  L['w-scale'] = String.raw`
# Коротко
- **HPA** змінює кількість реплік за навантаженням. Йому потрібні ~metrics-server~ і ~requests~ у контейнерах.
- Відсоток рахується від ~requests~: ціль 60% при requests 200m це в середньому 120m на под.
- Швидкість змін задає ~behavior~. Перед зменшенням HPA типово чекає 300 секунд.
# Розбір
## Швидкий шлях
~~~
kubectl set resources deploy/web -n shop --requests=cpu=200m
kubectl autoscale deploy web -n shop --min=2 --max=8 --cpu=60%
kubectl get hpa -n shop
~~~
У старіших версіях kubectl прапорець називався ~--cpu-percent=60~. Не певен, дивись ~kubectl autoscale -h~.
## Повний YAML
~~~
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: web
  namespace: shop
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: web
  minReplicas: 2
  maxReplicas: 8
  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 60
  behavior:
    scaleDown:
      stabilizationWindowSeconds: 120
      policies:
      - type: Pods
        value: 1
        periodSeconds: 60          # не більше одного пода за хвилину
~~~
## Як HPA рахує
~~~
бажано = округлити вгору( поточні репліки × поточне значення / ціль )
3 репліки, 90% за цілі 60%  →  3 × 90 / 60 = 4.5  →  5
~~~
Невеликі відхилення, типово до 10%, HPA не чіпає.
## Коли TARGETS показує unknown
1. ~kubectl top pods -n shop~: чи працює metrics-server.
2. Чи має **кожен** контейнер пода ~requests~ для цього ресурсу.
3. ~kubectl describe hpa web -n shop~: блок Conditions і події.
## Інші способи
- **VPA** підбирає requests замість кількості. Встановлюється окремо.
- **Cluster Autoscaler** додає ноди, коли подам бракує місця.
- Вручну: ~kubectl scale deploy web --replicas=5~.
# Пастки
- HPA керує полем ~replicas~. Якщо воно записане й у твоєму маніфесті, кожен ~apply~ перебиватиме HPA.
- ~type: Utilization~ рахує відсоток, ~AverageValue~ абсолютне значення, наприклад ~500m~.
- ~stabilizationWindowSeconds~ стоїть під ~scaleDown~ або ~scaleUp~, а не прямо під ~behavior~.
- DaemonSet так не масштабується: його кількість залежить від нод.
# Перевір себе
? 4 репліки, навантаження 30%, ціль 60%, minReplicas 3. Скільки стане?
= За формулою 2, але менше за ~minReplicas~ не можна, тому 3.
? Чому HPA не зменшує кількість одразу після спаду?
= Діє вікно стабілізації, типово 300 секунд, щоб репліки не смикалися туди-сюди.
# Документація
+ HPA | concepts/workloads/autoscaling/horizontal-pod-autoscale/
+ Приклад із навантаженням | tasks/run-application/horizontal-pod-autoscale-walkthrough/
`;

  L['w-heal'] = String.raw`
# Коротко
- Контролери повертають потрібний стан: **Deployment** для звичайних застосунків, **StatefulSet** для баз, **DaemonSet** по поду на ноду, **Job** і **CronJob** для разової роботи.
- **liveness** перезапускає контейнер, **readiness** прибирає под із сервісу, **startup** дає час на повільний старт.
- Под без контролера ніхто не відновить.
# Розбір
## Проби
~~~
containers:
- name: app
  image: nginx:1.29
  startupProbe:                  # решта проб чекають, доки ця не пройде
    httpGet: { path: /healthz, port: 80 }
    periodSeconds: 5
    failureThreshold: 30         # до 150 секунд на старт
  readinessProbe:
    httpGet: { path: /ready, port: 80 }
    periodSeconds: 5
  livenessProbe:
    tcpSocket: { port: 80 }
    initialDelaySeconds: 10
    failureThreshold: 3
~~~
Є ще ~exec~ (команда, код 0 означає успіх) і ~grpc~. Типово: ~periodSeconds~ 10, ~timeoutSeconds~ 1, ~failureThreshold~ 3.
## DaemonSet
Короткої команди немає. Зроби заготовку Deployment, зміни ~kind~, прибери ~replicas~, ~strategy~ і ~status~:
~~~
kubectl create deploy agent --image=busybox:1.37 --dry-run=client -o yaml > ds.yaml
~~~
Щоб він став і на control plane, додай toleration:
~~~
tolerations:
- key: node-role.kubernetes.io/control-plane
  operator: Exists
  effect: NoSchedule
~~~
## StatefulSet
Сталі імена ~db-0~, ~db-1~, запуск по черзі, власний PVC для кожного пода через ~volumeClaimTemplates~. Потрібен headless-сервіс у ~serviceName~.
## Job і CronJob
~~~
kubectl create job once --image=busybox:1.37 -- sh -c 'echo ok'
kubectl create cronjob clean --image=busybox:1.37 --schedule="*/15 * * * *" -- sh -c 'date'
kubectl create job test --from=cronjob/clean      # запустити зараз
~~~
Поля Job: ~completions~, ~parallelism~, ~backoffLimit~ (типово 6), ~activeDeadlineSeconds~. ~restartPolicy~ лише ~Never~ або ~OnFailure~.
## Init і sidecar
- **Init-контейнери** виконуються по черзі до старту основних. Не завершився один, далі не піде.
- **Sidecar** це init-контейнер із ~restartPolicy: Always~: працює поруч увесь час.
## PodDisruptionBudget
~~~
kubectl create pdb web -n shop --selector=app=web --min-available=2
~~~
Захищає від добровільних виселень, як-от ~drain~. Від падіння ноди не рятує.
# Пастки
- Надто сувора liveness вбиває справний, але повільний застосунок по колу. Для повільного старту є startupProbe.
- Не перевіряй у liveness базу даних: впаде база, і перезапустяться всі поди.
- Не пройшла readiness: под Running, але ~0/1~ і без трафіку. Рестартів при цьому немає.
- Видалення StatefulSet типово не видаляє його PVC.
# Спробуй
- Додай liveness ~exec: cat /tmp/ok~, видали файл і порахуй, за скільки контейнер перезапуститься.
- Перетвори Deployment на DaemonSet, який працює на всіх нодах разом із control plane.
- Створи CronJob і запусти його позачергово.
# Перевір себе
? Под 0/1 Running, RESTARTS 0. Яка проба не проходить?
= Readiness. Liveness спричинила б перезапуски.
? Коли вибрати StatefulSet, а не Deployment?
= Коли поду потрібні стале ім’я, власний том і порядок запуску.
# Документація
+ Налаштування проб | tasks/configure-pod-container/configure-liveness-readiness-startup-probes/
+ Контролери | concepts/workloads/controllers/
+ PodDisruptionBudget | tasks/run-application/configure-pdb/
`;

  L['w-sched'] = String.raw`
# Коротко
- Планувальник відкидає ноди, які не підходять, і з решти вибирає найкращу. Причину відмови пише в події ~FailedScheduling~.
- ~nodeSelector~ і affinity **притягують** под до ноди. Taint **відштовхує**, а toleration лише дозволяє зайти.
- Крім планування, под має пройти перевірки namespace: LimitRange, ResourceQuota, Pod Security.
# Розбір
## Прочитати відмову
~~~
0/3 nodes are available: 1 node(s) had untolerated taint(s),
1 Insufficient cpu, 1 node(s) didn't match Pod's node affinity/selector.
~~~
Кожна нода має свою причину. Порівняй із ~kubectl get nodes --show-labels~ і ~kubectl describe node~.
## Притягнути
~~~
kubectl label node worker-2 disk=ssd
~~~
~~~
spec:
  nodeSelector:
    disk: ssd
~~~
Гнучкіше через affinity:
~~~
affinity:
  nodeAffinity:
    requiredDuringSchedulingIgnoredDuringExecution:     # обов’язково
      nodeSelectorTerms:
      - matchExpressions:
        - key: disk
          operator: In
          values: ["ssd", "nvme"]
  podAntiAffinity:
    preferredDuringSchedulingIgnoredDuringExecution:    # бажано
    - weight: 100
      podAffinityTerm:
        topologyKey: kubernetes.io/hostname             # репліки на різних нодах
        labelSelector:
          matchLabels:
            app: web
~~~
## Відштовхнути
~~~
kubectl taint nodes worker-2 dedicated=render:NoSchedule
kubectl taint nodes worker-2 dedicated=render:NoSchedule-     # мінус знімає
~~~
~~~
tolerations:
- key: dedicated
  operator: Equal
  value: render
  effect: NoSchedule
~~~
~NoSchedule~ не пускає нові поди. ~PreferNoSchedule~ намагається не пускати. ~NoExecute~ ще й виселяє ті, що вже працюють.
## Рівномірно по зонах чи нодах
~~~
topologySpreadConstraints:
- maxSkew: 1
  topologyKey: kubernetes.io/hostname
  whenUnsatisfiable: DoNotSchedule
  labelSelector:
    matchLabels:
      app: web
~~~
## Пріоритет
~~~
kubectl create priorityclass critical --value=100000 --description="Платежі"
~~~
У шаблоні пода: ~priorityClassName: critical~. Коли місця немає, важливіший под витіснить менш важливі.
## Обмеження namespace
~~~
kubectl create quota team -n dev --hard=pods=10,requests.cpu=4,requests.memory=8Gi
~~~
~~~
apiVersion: v1
kind: LimitRange
metadata:
  name: defaults
  namespace: dev
spec:
  limits:
  - type: Container
    defaultRequest: { cpu: 100m, memory: 128Mi }
    default: { cpu: 500m, memory: 256Mi }         # це limits
    max: { cpu: "1" }
~~~
Pod Security вмикають міткою на namespace:
~~~
kubectl label ns dev pod-security.kubernetes.io/enforce=restricted
~~~
# Пастки
- Toleration не веде под на ноду. Щоб він жив саме там, додай ще ~nodeSelector~.
- Квота на CPU є, а в пода немає requests: API його відхилить. Для Deployment помилку шукай у ~kubectl describe rs~, а не в подах, бо подів просто немає.
- ~nodeName~ обходить планувальник: под потрапить навіть на закриту ноду.
- Зміна міток ноди не виганяє поди, які вже працюють.
# Перевір себе
? Под має toleration до taint-а worker-2, але запустився на worker-1. Чому?
= Toleration лише дозволяє. Щоб притягнути, потрібен ~nodeSelector~ або affinity.
? Deployment показує 0/3, а подів немає зовсім. Де причина?
= У подіях ReplicaSet: ~kubectl describe rs~. Часто це квота, LimitRange або Pod Security.
# Документація
+ Прив’язка подів до нод | concepts/scheduling-eviction/assign-pod-node/
+ Taints і tolerations | concepts/scheduling-eviction/taint-and-toleration/
+ Пріоритет | concepts/scheduling-eviction/pod-priority-preemption/
+ Квоти | concepts/policy/resource-quotas/
`;

  // ==================== Storage ====================

  L['s-pv'] = String.raw`
# Коротко
- **PV** це сам том, він належить кластеру. **PVC** це запит на том, він належить namespace. Под використовує PVC.
- PVC знаходить PV, якщо збігаються ~storageClassName~ і режим доступу, а розмір не менший за потрібний.
- Зв’язок один до одного: зайвий обсяг PV іншому PVC не дістанеться.
# Розбір
## Том вручну
~~~
apiVersion: v1
kind: PersistentVolume
metadata:
  name: data-pv
spec:
  capacity:
    storage: 2Gi
  accessModes: ["ReadWriteOnce"]
  persistentVolumeReclaimPolicy: Retain
  storageClassName: manual
  hostPath:                          # лише для навчання
    path: /mnt/data
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: data
  namespace: shop
spec:
  accessModes: ["ReadWriteOnce"]
  storageClassName: manual
  resources:
    requests:
      storage: 1Gi
~~~
Короткої команди для PV і PVC немає. Заготовки візьми зі сторінки документації «Configure a Pod to Use a PersistentVolume for Storage».
## Підключити до пода
~~~
spec:
  containers:
  - name: app
    image: nginx:1.29
    volumeMounts:
    - name: data
      mountPath: /usr/share/nginx/html
  volumes:
  - name: data
    persistentVolumeClaim:
      claimName: data
~~~
## PVC у Pending: чому
1. ~kubectl describe pvc data -n shop~: читай події.
2. ~WaitForFirstConsumer~: це не помилка, том з’явиться разом із подом.
3. Немає такого StorageClass або жоден PV не підходить за розміром, режимом чи класом.
4. PV уже зайнятий або в стані ~Released~.
## Використати PV повторно
Після видалення PVC том із ~Retain~ переходить у ~Released~ і новому запиту не дістається. Прибери старе посилання:
~~~
kubectl patch pv data-pv -p '{"spec":{"claimRef":null}}'
~~~
Дані на томі лишаються. Щоб новий PVC узяв саме цей том, вкажи в ньому ~volumeName: data-pv~.
## Перевірка
~~~
kubectl get pv,pvc -n shop
kubectl exec -n shop web -- df -h /usr/share/nginx/html
~~~
# Пастки
- ~storageClassName: ""~ означає «без класу, лише готовий PV». Пропущене поле означає «типовий клас». Це різні речі.
- Майже все в ~spec~ PVC після створення змінити не можна. Виняток: розмір можна збільшити, якщо клас дозволяє.
- PVC, який використовує под, не видаляється одразу, а чекає в ~Terminating~.
- PVC і под мають бути в одному namespace.
# Перевір себе
? PVC просить 1Gi, єдиний PV має 5Gi. Зв’яжуться?
= Так, якщо збігаються клас і режим. PVC отримає весь том на 5Gi.
? PV у стані Released. Чому новий PVC до нього не чіпляється?
= У ~claimRef~ лишилося посилання на старий PVC. Прибери його.
# Документація
+ Persistent Volumes | concepts/storage/persistent-volumes/
+ Под із PersistentVolume | tutorials/configuration/configure-persistent-volume-storage/
`;

  L['s-class'] = String.raw`
# Коротко
- **StorageClass** каже, хто і як створює томи. PVC з цим класом отримує PV автоматично.
- Типовий клас позначено анотацією. Його беруть PVC, у яких ~storageClassName~ не вказано.
- ~WaitForFirstConsumer~ відкладає створення тома, доки не з’явиться под. PVC до того у ~Pending~, і це нормально.
# Розбір
## Приклад
~~~
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: fast
  annotations:
    storageclass.kubernetes.io/is-default-class: "true"
provisioner: rancher.io/local-path           # назва драйвера
reclaimPolicy: Delete                        # або Retain
volumeBindingMode: WaitForFirstConsumer      # або Immediate
allowVolumeExpansion: true
~~~
Правильний ~provisioner~ підглянь у наявному класі: ~kubectl get sc~.
## Змінити типовий клас
~~~
kubectl patch sc old -p '{"metadata":{"annotations":{"storageclass.kubernetes.io/is-default-class":"false"}}}'
kubectl patch sc fast -p '{"metadata":{"annotations":{"storageclass.kubernetes.io/is-default-class":"true"}}}'
kubectl get sc        # (default) лише біля одного
~~~
## Immediate чи WaitForFirstConsumer
- **Immediate**: том створюється одразу. Може опинитися в зоні, куди под не потрапить.
- **WaitForFirstConsumer**: спершу планувальник вибирає ноду, потім том створюється поруч. Для локальних дисків це потрібно обов’язково.
## Збільшити том
~~~
kubectl patch pvc data -n shop -p '{"spec":{"resources":{"requests":{"storage":"5Gi"}}}}'
kubectl describe pvc data -n shop
~~~
Працює, якщо в класі ~allowVolumeExpansion: true~ і драйвер це вміє. Зменшити не можна.
# Пастки
- Після створення в класі не можна змінити ~provisioner~, ~parameters~, ~reclaimPolicy~ і ~volumeBindingMode~. Видали клас і створи заново, наявні томи це не зачепить.
- ~reclaimPolicy~ класу діє лише на нові PV. Для наявного змінюй сам PV.
- Два класи з позначкою default: Kubernetes візьме новіший. Краще лишити один.
- Значення анотації це рядок: ~"true"~ у лапках.
# Перевір себе
? PVC без storageClassName, типового класу немає. Що буде?
= Лишиться в ~Pending~, доки не з’явиться відповідний PV без класу або типовий клас.
? Як зрозуміти, чи Pending це помилка?
= ~kubectl describe pvc~: подія ~WaitForFirstConsumer~ означає, що чекають на под, ~ProvisioningFailed~ означає помилку.
# Документація
+ StorageClass | concepts/storage/storage-classes/
+ Змінити типовий клас | tasks/administer-cluster/change-default-storage-class/
+ Динамічне створення | concepts/storage/dynamic-provisioning/
`;

  L['s-modes'] = String.raw`
# Коротко
- Режими доступу: **RWO** одна нода, **ROX** багато нод лише читають, **RWX** багато нод пишуть, **RWOP** рівно один под.
- Reclaim policy вирішує долю даних після видалення PVC: **Retain** зберігає, **Delete** видаляє том.
- Не кожен том має бути постійним: ~emptyDir~, ~configMap~, ~secret~ живуть разом із подом.
# Розбір
## Режими доступу
~~~
ReadWriteOnce      RWO    пише одна нода, на ній можуть бути кілька подів
ReadOnlyMany       ROX    читають багато нод
ReadWriteMany      RWX    пишуть багато нод: NFS, CephFS та подібні
ReadWriteOncePod   RWOP   лише один под у всьому кластері
~~~
Режим має підтримувати саме сховище. Звичайний блоковий диск RWX не вміє, хоч що напиши в YAML.
## Reclaim policy
~~~
kubectl get pv
kubectl patch pv <ім’я> -p '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}'
~~~
- **Delete**: типово для томів, створених через StorageClass. Видалив PVC, зникли PV і дані.
- **Retain**: типово для PV, створених вручну. PV переходить у ~Released~, дані на місці.
Перед ризикованими діями перемкни важливий том на ~Retain~.
## Типи томів
- ~emptyDir~: порожня тека, живе, доки живе под. Для кешу й обміну між контейнерами. ~medium: Memory~ тримає її в пам’яті.
- ~hostPath~: тека ноди. Небезпечно, доречно хіба для системних агентів.
- ~configMap~, ~secret~: налаштування як файли.
- ~projected~: кілька джерел в одній теці.
- ~persistentVolumeClaim~: дані, які мають пережити под.
- ~local~: диск конкретної ноди, потрібна ~nodeAffinity~ у PV.
- ~nfs~: мережева тека, підтримує RWX.
## Спільний том для двох контейнерів
~~~
spec:
  containers:
  - name: writer
    image: busybox:1.37
    command: ["sh", "-c", "while true; do date > /out/index.html; sleep 5; done"]
    volumeMounts:
    - name: shared
      mountPath: /out
  - name: web
    image: nginx:1.29
    volumeMounts:
    - name: shared
      mountPath: /usr/share/nginx/html
      readOnly: true
  volumes:
  - name: shared
    emptyDir:
      sizeLimit: 100Mi
~~~
# Пастки
- RWO обмежує **ноди**, а не поди. Дві репліки на одній ноді можуть писати разом. Потрібен саме один под: RWOP.
- Deployment із RWO-томом і кількома репліками на різних нодах: другий под зависне з ~Multi-Attach error~.
- Перезапуск контейнера ~emptyDir~ не стирає, а видалення пода стирає.
- Дані в ~hostPath~ не переїдуть за подом на іншу ноду.
# Перевір себе
? Треба, щоб три репліки на різних нодах писали в одну теку. Що потрібно?
= Сховище з підтримкою RWX, наприклад NFS, і PVC з ~ReadWriteMany~.
? Як захистити дані перед видаленням PVC?
= Перемкнути його PV на ~Retain~, а вже потім видаляти.
# Документація
+ Типи томів | concepts/storage/volumes/
+ Режими доступу | concepts/storage/persistent-volumes/#access-modes
+ Змінити reclaim policy | tasks/administer-cluster/change-pv-reclaim-policy/
`;
})();
