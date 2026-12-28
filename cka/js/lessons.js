/* Конспекти тем, перша частина: Troubleshooting і Cluster Architecture. Тексти власні, факти звірено з kubernetes.io/docs.
 *
 * Розмітка (її малює learn.js):
 *   # розділ   ## підзаголовок   - список   1. кроки   ~код~   **важливо**   ~~~ блок коду ~~~
 *   ? питання, далі рядок = відповідь   + Назва | шлях у документації */
(function () {
  const L = (window.CKA_LESSONS = window.CKA_LESSONS || {});

  /* Показує зміст конспектів, learn.html без ?t= */
  window.CKA_EXAM = String.raw`
# Як проходить іспит
- 2 години практичних завдань у терміналі. Версія Kubernetes зараз 1.37.
- Відкривати можна документацію та блог на kubernetes.io, документацію Helm і Gateway API. Пошук на самому сайті документації дозволено, зовнішні результати ні.
- До іспиту входять дві спроби симулятора Killer.sh і одне безкоштовне перескладання.
- Перед записом перевір актуальні правила на сайті Linux Foundation: вони змінюються.
# Поради
- Перше в кожному завданні: ~ssh~ на вказаний хост. Останнє: ~exit~.
- Завжди додавай ~-n~. Забутий namespace це найдорожча дрібниця.
- YAML не пиши з нуля: ~--dry-run=client -o yaml~ або приклад із документації.
- Застряг на кілька хвилин, познач завдання й іди далі. Повернешся наприкінці.
- Після кожного завдання перевір результат, а не лише те, що команда не дала помилки.
`;

  // ==================== Troubleshooting ====================

  L['t-nodes'] = String.raw`
# Коротко
- ~NotReady~ означає, що control plane не отримує від ноди доброго звіту. Звіти надсилає **kubelet**, тому починай із нього.
- ~kubectl describe node~ підказує напрям, а причину майже завжди видно в ~journalctl -u kubelet~ на самій ноді.
- Після виправлення служба має бути і запущена, і ввімкнена: ~systemctl enable --now kubelet~.
# Розбір
## Порядок дій
1. ~kubectl get nodes~: яка нода випала.
2. ~kubectl describe node worker-1~: блок Conditions, taint-и, події.
3. ~ssh worker-1~, далі ~sudo -i~.
4. ~systemctl status kubelet~: працює, зупинена чи постійно перезапускається.
5. ~journalctl -u kubelet --no-pager | tail -30~: останній рядок з error зазвичай і є причиною.
6. Виправ, перезапусти, повернися й перевір ~kubectl get nodes~.
## Як читати Conditions
- Ready = Unknown: kubelet узагалі мовчить. Служба не працює, нода вимкнена або немає мережі до API-сервера.
- Ready = False: kubelet живий, але щось не готове. Часто це мережевий плагін: у повідомленні буде ~cni plugin not initialized~.
- MemoryPressure, DiskPressure, PIDPressure = True: ноді бракує ресурсів, kubelet почне виселяти поди.
## Де що лежить
~~~
/var/lib/kubelet/config.yaml            конфігурація kubelet
/var/lib/kubelet/kubeadm-flags.env      додаткові прапорці від kubeadm
/etc/kubernetes/kubelet.conf            kubeconfig: як kubelet ходить до API-сервера
/etc/kubernetes/pki/ca.crt              сертифікат CA кластера
/etc/kubernetes/manifests/              static pods
~~~
## Типові причини
- Служба ~kubelet~ зупинена або ~disabled~.
- Описка в ~config.yaml~: неправильний шлях до CA, невідоме поле.
- Не працює containerd: ~systemctl status containerd~.
- Неправильна адреса чи порт API-сервера в ~kubelet.conf~.
- Увімкнений swap, якщо kubelet не налаштований його терпіти.
- Закінчилося місце на диску: ~df -h~.
~~~
systemctl daemon-reload          # якщо змінював unit-файл
systemctl enable --now kubelet
systemctl restart kubelet        # якщо змінював config.yaml
~~~
# Пастки
- Запустив службу через ~start~, але не зробив ~enable~: після перезавантаження нода знову випаде.
- ~SchedulingDisabled~ поруч зі статусом не поломка: ноду закрили через ~cordon~. Повертає її ~kubectl uncordon~.
- Поди з ноди, що випала, переїжджають не одразу, а приблизно за 5 хвилин. Це звичайна поведінка.
# Перевір себе
? У describe node стоїть Ready = Unknown. Куди йдеш?
= На саму ноду через ssh. kubelet не звітує, тож дивишся ~systemctl status kubelet~ і ~journalctl -u kubelet~.
? Чому не досить systemctl start kubelet?
= Служба може бути вимкнена для автозапуску. ~enable --now~ запускає її зараз і після кожного перезавантаження.
? Нода NotReady, kubelet працює, у журналі cni plugin not initialized. Що не так?
= Не встановлено або зламано мережевий плагін. Дивись ~/etc/cni/net.d~ і поди плагіна в ~kube-system~ чи його власному namespace.
# Документація
+ Діагностика кластера | tasks/debug/debug-cluster/
+ Діагностика kubeadm | setup/production-environment/tools/kubeadm/troubleshooting-kubeadm/
`;

  L['t-comp'] = String.raw`
# Коротко
- У кластері kubeadm компоненти control plane працюють як **static pods**: kubelet запускає їх із файлів у ~/etc/kubernetes/manifests~.
- Коли API-сервер лежить, ~kubectl~ марний. Працюють ~crictl~, журнали у ~/var/log/pods~ і ~journalctl -u kubelet~.
- Змінив маніфест, і kubelet сам перестворить под. Команд на кшталт apply не потрібно.
# Розбір
## Хто за що відповідає
- **kube-apiserver**: єдиний вхід до кластера. Не працює він, не працює ~kubectl~.
- **etcd**: сховище стану. Без нього API-сервер не підніметься.
- **kube-scheduler**: вибирає ноду. Без нього нові поди висять у ~Pending~, і подій про планування немає.
- **kube-controller-manager**: створює поди для ReplicaSet, стежить за нодами. Без нього ~scale~ приймається, але подів не більшає.
- **kubelet**: запускає поди, зокрема static. Це служба systemd, а не под.
- **kube-proxy** і **CoreDNS**: звичайні поди. Без них ламаються сервіси та імена.
## Коли kubectl мовчить
~~~
ssh cp-1
sudo -i
crictl ps -a | grep -E 'apiserver|etcd'     # Exited і велике число ATTEMPT це поганий знак
crictl logs <id контейнера>
ls /var/log/pods/                           # якщо контейнер уже зник
journalctl -u kubelet | tail -30            # якщо контейнер навіть не створюється
~~~
Немає контейнера взагалі? Найімовірніше, у маніфесті зламаний YAML: про це скаже журнал kubelet. Контейнер є, але падає? Помилка в прапорцях, шляхах або сертифікатах: про це скаже його власний журнал.
## На що дивитися в маніфесті
- ~--etcd-servers=https://127.0.0.1:2379~: порт etcd.
- Шляхи до сертифікатів у ~/etc/kubernetes/pki~: чи існує кожен файл.
- ~volumes~ і ~volumeMounts~: чи бачить контейнер потрібну теку.
- ~livenessProbe~: порт і адреса. Помилка тут убиває справний компонент.
- Назва образу й тег.
## Коли kubectl працює
~~~
kubectl get pods -n kube-system
kubectl logs -n kube-system kube-scheduler-cp-1
kubectl describe pod -n kube-system kube-controller-manager-cp-1
kubectl get --raw='/readyz?verbose'
~~~
# Пастки
- Не лишай резервну копію в ~/etc/kubernetes/manifests~: kubelet спробує запустити і її. Копіюй в іншу теку, наприклад ~/root~.
- Видалення static pod через ~kubectl delete~ нічого не дає: це лише відображення, kubelet одразу його поверне. Прибрати його можна, тільки забравши файл із теки.
- Після правки компонент піднімається не миттєво. Дай йому пів хвилини, перш ніж правити знову.
- Помилок може бути кілька. Виправив першу, знову дивись у журнал.
# Перевір себе
? Поди висять у Pending, а в describe немає жодної події. Кого підозрюєш?
= Планувальник. Якби він працював, то пояснив би причину подією ~FailedScheduling~.
? Зробив scale до 5, Deployment показує бажані 5, а подів лишилося 2. Хто не працює?
= ~kube-controller-manager~: саме він створює поди за ReplicaSet.
? Як перезапустити static pod?
= Забрати маніфест із теки, зачекати, доки контейнер зникне, і повернути файл назад.
# Документація
+ crictl | tasks/debug/debug-cluster/crictl/
+ Static pods | tasks/configure-pod-container/static-pod/
+ Компоненти кластера | concepts/overview/components/
`;

  L['t-logs'] = String.raw`
# Коротко
- ~kubectl logs~ показує те, що процес пише у stdout і stderr. Файли всередині контейнера він не бачить.
- Контейнер перезапускається? Причина в журналі **попереднього**: ~kubectl logs web --previous~.
- Журнали лежать на ноді у ~/var/log/pods~, а в ~/var/log/containers~ зроблено посилання на них.
# Розбір
## Команди, які варто знати напам’ять
~~~
kubectl logs web                          # один контейнер у поді
kubectl logs web -c sidecar               # конкретний контейнер
kubectl logs web --all-containers         # усі контейнери
kubectl logs web --previous               # попередній запуск
kubectl logs web --since=10m --timestamps
kubectl logs -f deploy/web                # стежити наживо
kubectl logs -l app=web --prefix --tail=50
~~~
З вибором за міткою ~-l~ команда показує лише останні 10 рядків кожного пода. Потрібно більше, додай ~--tail~.
## Що каже статус пода
- ~CrashLoopBackOff~: процес стартує й падає. Дивись ~logs --previous~.
- ~ImagePullBackOff~: образ не завантажився, журналу ще немає. Дивись ~describe~.
- ~CreateContainerConfigError~: немає ConfigMap, Secret або ключа в них. Дивись ~describe~.
- ~Init:Error~: впав init-контейнер. Дивись ~logs web -c <ім’я init-контейнера>~.
- ~OOMKilled~ (код 137): контейнер перевищив ліміт пам’яті.
- Код 127: команду не знайдено, часто описка в ~command~.
## Застосунок пише у файл
Тоді додають sidecar, який читає файл зі спільного тому й віддає його у свій stdout:
~~~
spec:
  initContainers:
  - name: log
    image: busybox:1.37
    restartPolicy: Always          # саме це робить init-контейнер sidecar-ом
    command: ["sh", "-c", "tail -n+1 -F /var/log/app/app.log"]
    volumeMounts:
    - name: logs
      mountPath: /var/log/app
  containers:
  - name: app
    image: busybox:1.37
    command: ["sh", "-c", "while true; do date >> /var/log/app/app.log; sleep 5; done"]
    volumeMounts:
    - name: logs
      mountPath: /var/log/app
  volumes:
  - name: logs
    emptyDir: {}
~~~
## Події
~~~
kubectl events -n shop --for pod/web
kubectl get events -n shop --sort-by=.metadata.creationTimestamp
~~~
Події живуть недовго, типово одну годину. Потрібні для звіту, збережи їх у файл.
# Пастки
- Просять зберегти журнал у файл на певному хості: перевір, на якому ти зараз, перш ніж писати ~>~.
- У поді кілька контейнерів, а ти дивишся не в той. Назви покаже ~kubectl get pod web -o jsonpath='{.spec.containers[*].name}'~.
- Журнали kubelet і containerd через ~kubectl logs~ не побачиш, це служби: ~journalctl -u kubelet~.
# Перевір себе
? Под у CrashLoopBackOff, а kubectl logs порожній. Що далі?
= ~kubectl logs --previous~, а потім ~describe~: код завершення в блоці Last State.
? Як витягти рядки з ERROR у файл /opt/errors.txt?
= ~kubectl logs web -n shop | grep ERROR > /opt/errors.txt~
? Чим sidecar відрізняється від звичайного init-контейнера?
= Полем ~restartPolicy: Always~. Він стартує перед основними контейнерами й працює разом із ними.
# Документація
+ Архітектура журналів | concepts/cluster-administration/logging/
+ Sidecar-контейнери | concepts/workloads/pods/sidecar-containers/
+ Діагностика подів | tasks/debug/debug-application/debug-pods/
`;

  L['t-usage'] = String.raw`
# Коротко
- ~kubectl top~ показує **фактичне** споживання CPU і пам’яті. Дані дає ~metrics-server~, без нього команда не працює.
- ~kubectl describe node~ показує **замовлене** через requests. Планувальник зважає на нього, а не на факт.
- Типове завдання: знайти под, що їсть найбільше, і записати його ім’я у файл.
# Розбір
## Команди
~~~
kubectl top nodes
kubectl top pods -A --sort-by=cpu
kubectl top pods -n shop --sort-by=memory
kubectl top pods -n shop -l app=web --containers
kubectl top pods -n shop --sort-by=cpu --no-headers | head -1 | awk '{print $1}' > /opt/top.txt
~~~
З ключем ~-A~ першою колонкою стає namespace, тож ім’я пода буде в другій: ~awk '{print $2}'~.
## Одиниці
- CPU: ~1~ це одне ядро, ~500m~ це пів ядра.
- Пам’ять: ~Mi~ і ~Gi~ це степені двійки, ~M~ і ~G~ це степені десятки. Мала літера ~m~ для пам’яті майже завжди помилка.
## requests і limits
- **requests**: скільки зарезервувати. За ними вибирають ноду.
- **limits**: вище не можна. CPU понад ліміт сповільнюють, за пам’ять понад ліміт контейнер убивають: ~OOMKilled~.
~~~
kubectl describe node worker-1      # блок Allocated resources
kubectl set resources deploy/web -n shop --requests=cpu=200m,memory=128Mi --limits=memory=256Mi
~~~
## Коли top не працює
~~~
error: Metrics API not available
~~~
~~~
kubectl get apiservices | grep metrics
kubectl get pods -n kube-system | grep metrics-server
kubectl logs -n kube-system deploy/metrics-server
~~~
У навчальних кластерах metrics-server часто не довіряє сертифікату kubelet. Там йому додають прапорець ~--kubelet-insecure-tls~. Для справжнього середовища це не рішення.
# Пастки
- Нода майже вільна за ~top~, а под у ~Pending~ з ~Insufficient cpu~. Суперечності немає: зарезервовано все, хоч і не використовується.
- Після встановлення metrics-server перші цифри з’являються приблизно за хвилину.
- Просять найбільший под серед тих, що мають певну мітку: не забудь ~-l~.
# Спробуй
- Встанови metrics-server у кластері kind або minikube.
- Запусти под, що навантажує процесор: ~kubectl run burn --image=busybox:1.37 -- sh -c 'while true; do :; done'~.
- Знайди його через ~top~ одним рядком і запиши ім’я у файл. Потім постав йому ліміт ~200m~ і подивись, як зміниться цифра.
# Перевір себе
? Под у Pending: Insufficient memory. Допоможе kubectl top nodes?
= Ні. Дивись Allocated resources у ~kubectl describe node~: планувальник рахує requests.
? Що станеться з контейнером, який перевищив limits.cpu? А limits.memory?
= За CPU його сповільнять, але не вб’ють. За пам’ять ядро його вб’є, статус буде ~OOMKilled~.
# Документація
+ Моніторинг ресурсів | tasks/debug/debug-cluster/resource-usage-monitoring/
+ Requests і limits | concepts/configuration/manage-resources-containers/
`;

  L['t-net'] = String.raw`
# Коротко
- Іди ланцюжком і перевіряй кожну ланку: **DNS → Service → EndpointSlice → под → NetworkPolicy**.
- Найчастіша поломка: selector сервісу не збігається з мітками подів. Ознака: порожні endpoints.
- Друга за частотою: ~targetPort~ не той, на якому слухає застосунок.
# Розбір
## Тимчасовий под для перевірок
~~~
kubectl run tmp -n shop --rm -it --image=busybox:1.37 --restart=Never -- sh
# усередині:
nslookup api
wget -qO- -T 2 http://api:80
nc -zv -w 2 api 80
~~~
Запускай його в тому namespace, звідки має ходити клієнт: від цього залежать і короткі імена, і NetworkPolicy.
## Ланцюжок
1. Ім’я: ~nslookup api~. Не працює жодне ім’я, лікуй CoreDNS. Не працює одне, перевір назву й namespace.
2. Сервіс: ~kubectl get svc api -n shop -o wide~. Подивись порт і selector.
3. Адреси: ~kubectl get endpointslices -n shop -l kubernetes.io/service-name=api~. Порожньо, отже selector не збігся або поди не Ready.
4. Под напряму: ~kubectl get pods -o wide~, потім ~wget~ на адресу пода й порт контейнера. Працює, отже проблема в сервісі.
5. Політики: ~kubectl get netpol -n shop~. З’єднання висить до тайм-ауту, а не відхиляється одразу, це типова ознака.
## Порівняти selector і мітки
~~~
kubectl get svc api -n shop -o jsonpath='{.spec.selector}'
kubectl get pods -n shop --show-labels
kubectl patch svc api -n shop -p '{"spec":{"selector":{"app":"api"}}}'
~~~
## Що означає помилка
- ~Connection refused~: до пода дійшли, але на цьому порту ніхто не слухає. Перевір ~targetPort~.
- ~timed out~: пакет зник дорогою. NetworkPolicy, мережевий плагін або kube-proxy.
- ~NXDOMAIN~: такого імені немає. Описка або інший namespace.
## kube-proxy
Якщо сервіси не працюють лише з однієї ноди, подивись под kube-proxy саме на ній:
~~~
kubectl get pods -n kube-system -o wide | grep kube-proxy
kubectl logs -n kube-system kube-proxy-x7k2p
~~~
# Пастки
- ~patch~ для selector **додає** ключі до наявних. Зайвий ключ треба прибрати окремо, найпростіше через ~kubectl edit svc~.
- ~ping~ на адресу сервісу нічого не доводить: ClusterIP обслуговує лише свої порти. Перевіряй через ~nc~ або ~wget~.
- Под Running, але не Ready, до сервісу не потрапляє. Дивись ~readinessProbe~.
# Перевір себе
? Сервіс є, поди Running, endpoints порожні. Дві найімовірніші причини?
= Selector не збігається з мітками або поди не проходять readiness.
? З пода на адресу іншого пода запит проходить, а через сервіс Connection refused. Де шукати?
= У ~targetPort~ сервісу: він вказує не на той порт контейнера.
# Документація
+ Діагностика сервісів | tasks/debug/debug-application/debug-service/
+ Діагностика DNS | tasks/administer-cluster/dns-debugging-resolution/
`;

  // ==================== Cluster Architecture ====================

  L['a-rbac'] = String.raw`
# Коротко
- **Role** каже, що можна робити. **RoleBinding** каже, кому. Обидва діють у межах одного namespace.
- **ClusterRole** і **ClusterRoleBinding** діють на весь кластер, зокрема на ноди, PV і namespaces.
- Перевіряй результат від імені користувача: ~kubectl auth can-i ... --as=...~.
# Розбір
## Швидкий шлях без YAML
~~~
kubectl create sa bot -n dev
kubectl create role pod-reader -n dev --verb=get,list,watch --resource=pods
kubectl create rolebinding bot-reads -n dev --role=pod-reader --serviceaccount=dev:bot
kubectl auth can-i list pods -n dev --as=system:serviceaccount:dev:bot
~~~
## Чотири поєднання
- Role + RoleBinding: права в одному namespace.
- ClusterRole + ClusterRoleBinding: права всюди.
- ClusterRole + **RoleBinding**: права з ClusterRole, але лише в namespace прив’язки. Зручно, коли одну роль треба дати в кількох місцях.
- Role + ClusterRoleBinding: так не буває.
~~~
kubectl create clusterrole node-viewer --verb=get,list --resource=nodes
kubectl create clusterrolebinding bot-nodes --clusterrole=node-viewer --serviceaccount=dev:bot
kubectl create rolebinding dev-view -n dev --clusterrole=view --user=olena
~~~
## Як читати правило
~~~
rules:
- apiGroups: ["apps"]            # "" для core: pods, services, configmaps, secrets
  resources: ["deployments"]
  verbs: ["get", "list", "watch", "create", "update", "patch", "delete"]
- apiGroups: [""]
  resources: ["pods/log"]        # журнали це окремий підресурс
  verbs: ["get"]
~~~
Групу й множину ресурсу покаже ~kubectl api-resources~.
## Суб’єкти
- ServiceAccount: ~--serviceaccount=namespace:ім’я~, для ~--as~ пиши ~system:serviceaccount:namespace:ім’я~.
- Користувач: ~--user=olena~. Група: ~--group=devs~. Об’єктів для них у Kubernetes немає, імена приходять із сертифіката чи іншого способу входу.
~~~
kubectl auth can-i --list -n dev --as=system:serviceaccount:dev:bot
kubectl auth can-i delete deploy -n dev --as=olena
~~~
## Підключити ServiceAccount до подів
~~~
kubectl set serviceaccount deploy/report bot -n dev
~~~
# Пастки
- Після створення прив’язки її ~roleRef~ змінити не можна. Видали її та створи заново.
- RBAC лише дозволяє, заборон у ньому немає. Зайве право забирають, прибравши роль або прив’язку.
- ~list~ не містить ~get~, а ~pods~ не містить ~pods/log~ чи ~pods/exec~.
- Забутий ~-n~ у ~can-i~ перевіряє права в default, а не там, де треба.
# Перевір себе
? Треба дати bot право читати pods у трьох namespaces. Скільки ролей потрібно?
= Одна ClusterRole і три RoleBinding, по одному в кожному namespace.
? Чому Role не може дати доступ до nodes?
= Ноди не належать жодному namespace. Для них потрібні ClusterRole і ClusterRoleBinding.
# Документація
+ RBAC | reference/access-authn-authz/rbac/
+ ServiceAccount для подів | tasks/configure-pod-container/configure-service-account/
`;

  L['a-infra'] = String.raw`
# Коротко
- Ноді потрібні: Linux, container runtime (зазвичай containerd), kubelet і kubeadm, увімкнений ~ip_forward~.
- kubelet і containerd мають однаково керувати cgroup. На системах із systemd це ~systemd~.
- Swap або вимкнений, або kubelet явно налаштований його терпіти. Інакше він не стартує.
# Розбір
## Мінімум для ноди
- Control plane: 2 CPU і 2 ГБ пам’яті.
- Унікальні hostname, MAC-адреса і product_uuid.
- Мережа між усіма нодами й відкриті порти.
## Мережеве налаштування ядра
~~~
cat <<EOF | sudo tee /etc/sysctl.d/k8s.conf
net.ipv4.ip_forward = 1
EOF
sudo sysctl --system
sysctl net.ipv4.ip_forward        # має бути 1
~~~
Файл у ~/etc/sysctl.d~ потрібен, щоб значення пережило перезавантаження. Деякі мережеві плагіни додатково вимагають модуль ~br_netfilter~ і ~net.bridge.bridge-nf-call-iptables = 1~: дивись документацію плагіна.
## Swap
~~~
sudo swapoff -a
sudo sed -i '/ swap / s/^/#/' /etc/fstab      # щоб не ввімкнувся після перезавантаження
~~~
Інший шлях: лишити swap і поставити ~failSwapOn: false~ у конфігурації kubelet.
## containerd
~~~
containerd config default | sudo tee /etc/containerd/config.toml
# у секції runc.options: SystemdCgroup = true
sudo systemctl restart containerd
~~~
Секція називається по-різному:
~~~
# containerd 2.x
[plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.runc.options]
  SystemdCgroup = true
# containerd 1.x
[plugins."io.containerd.grpc.v1.cri".containerd.runtimes.runc.options]
  SystemdCgroup = true
~~~
## Пакети
~~~
# репозиторій pkgs.k8s.io окремий для кожної мінорної версії
sudo apt-get update
sudo apt-get install -y kubelet kubeadm kubectl
sudo apt-mark hold kubelet kubeadm kubectl
~~~
## Порти
~~~
control plane   6443 API-сервер · 2379-2380 etcd · 10250 kubelet
                10259 scheduler · 10257 controller-manager
worker          10250 kubelet · 10256 kube-proxy · 30000-32767 NodePort
~~~
# Пастки
- Змінив sysctl командою ~sysctl -w~, а файл не створив: після перезавантаження все пропаде.
- До ~kubeadm init~ kubelet постійно перезапускається. Це нормально: він чекає на конфігурацію.
- Пакет containerd з деяких репозиторіїв має ~cri~ у списку ~disabled_plugins~. Прибери його звідти, інакше kubeadm не побачить runtime.
# Спробуй
- Підніми віртуалку з Ubuntu і пройди всі кроки до ~kubeadm init~, не підглядаючи.
- Перезавантаж її й перевір: ~sysctl net.ipv4.ip_forward~, ~swapon --show~, ~systemctl is-active containerd~.
# Перевір себе
? Що буде, якщо kubelet використовує systemd, а containerd cgroupfs?
= Два керівники для одних ресурсів. Нода працює нестабільно, особливо під навантаженням. Постав ~SystemdCgroup = true~.
? Який порт відкрити на worker-ноді, щоб працював kubectl logs?
= ~10250~: API-сервер бере журнали в kubelet.
# Документація
+ Container runtimes | setup/production-environment/container-runtimes/
+ Встановлення kubeadm | setup/production-environment/tools/kubeadm/install-kubeadm/
+ Порти | reference/networking/ports-and-protocols/
`;

  L['a-kubeadm'] = String.raw`
# Коротко
- Три кроки: ~kubeadm init~ на control plane, мережевий плагін, ~kubeadm join~ на інших нодах.
- Доки немає мережевого плагіна, ноди ~NotReady~, а CoreDNS у ~Pending~.
- Загубив команду join: ~kubeadm token create --print-join-command~.
# Розбір
## Control plane
~~~
sudo kubeadm init --pod-network-cidr=10.244.0.0/16 --apiserver-advertise-address=192.168.10.11

mkdir -p $HOME/.kube
sudo cp -i /etc/kubernetes/admin.conf $HOME/.kube/config
sudo chown $(id -u):$(id -g) $HOME/.kube/config
~~~
- ~--pod-network-cidr~ має збігатися з налаштуванням плагіна й не перетинатися з мережею нод.
- ~--control-plane-endpoint~ став одразу, якщо колись планується кілька control plane.
- ~--cri-socket~ потрібен, коли на ноді кілька runtime.
## Мережевий плагін
~~~
kubectl apply -f <маніфест плагіна>
kubectl get pods -A -w        # чекай, доки CoreDNS стане Running
kubectl get nodes             # тепер Ready
~~~
NetworkPolicy підтримує не кожен плагін. Calico і Cilium підтримують, Flannel сам по собі ні.
## Приєднати worker
~~~
# на control plane
kubeadm token create --print-join-command
# на worker, від root
kubeadm join 192.168.10.11:6443 --token <token> --discovery-token-ca-cert-hash sha256:<hash>
~~~
Токен типово живе 24 години.
## Що зробив init
1. Перевірив систему (preflight).
2. Створив сертифікати в ~/etc/kubernetes/pki~.
3. Створив kubeconfig-файли: ~admin.conf~, ~controller-manager.conf~, ~scheduler.conf~, ~kubelet.conf~.
4. Поклав маніфести static pods у ~/etc/kubernetes/manifests~.
5. Поставив taint на control plane, щоб звичайні поди туди не потрапляли.
6. Встановив CoreDNS і kube-proxy.
## Почати спочатку
~~~
sudo kubeadm reset
sudo rm -rf /etc/cni/net.d $HOME/.kube/config
~~~
## Кластер з однієї ноди
~~~
kubectl taint nodes --all node-role.kubernetes.io/control-plane-
~~~
# Пастки
- Preflight скаржиться. Спершу виправ причину, а ~--ignore-preflight-errors~ лише коли завдання прямо дозволяє.
- ~kubectl~ каже, що з’єднання з localhost:8080 відхилено: не скопійовано kubeconfig.
- Join виконують на новій ноді, а команду для нього створюють на control plane. Легко переплутати термінал.
# Спробуй
- Дві віртуалки: одна control plane, друга worker. Збери кластер, розгорни nginx, а тоді зроби ~kubeadm reset~ і повтори на час.
- Видали токен через ~kubeadm token delete~ і приєднай ноду з новим.
# Перевір себе
? Одразу після init нода NotReady, CoreDNS Pending. Що зламалося?
= Нічого. Ще немає мережевого плагіна.
? Де лежить kubeconfig адміністратора?
= ~/etc/kubernetes/admin.conf~ на control plane.
# Документація
+ Створення кластера | setup/production-environment/tools/kubeadm/create-cluster-kubeadm/
+ Додавання worker-нод | tasks/administer-cluster/kubeadm/adding-linux-nodes/
`;

  L['a-life'] = String.raw`
# Коротко
- Оновлення: спершу control plane, потім worker-и, по одній мінорній версії за раз.
- На кожній ноді: ~kubeadm~ → ~kubeadm upgrade~ → ~drain~ → ~kubelet~ → перезапуск → ~uncordon~.
- Вмій зробити копію etcd і відновити з неї, а також поновити сертифікати.
# Розбір
## Оновлення першої control plane
~~~
# версія репозиторію в /etc/apt/sources.list.d/kubernetes.list має бути нова: v1.37
apt-mark unhold kubeadm
apt-get update && apt-get install -y kubeadm='1.37.x-*'
apt-mark hold kubeadm

kubeadm upgrade plan
kubeadm upgrade apply v1.37.x

kubectl drain cp-1 --ignore-daemonsets
apt-mark unhold kubelet kubectl
apt-get install -y kubelet='1.37.x-*' kubectl='1.37.x-*'
apt-mark hold kubelet kubectl
systemctl daemon-reload
systemctl restart kubelet
kubectl uncordon cp-1
~~~
Замість ~x~ став число, яке покаже ~apt-cache madison kubeadm~.
## Інші ноди
Усе так само, але замість ~plan~ і ~apply~ одна команда: ~kubeadm upgrade node~. Для worker-а ~drain~ і ~uncordon~ виконуй там, де налаштований ~kubectl~.
## Правила версій
- kubelet не може бути новішим за API-сервер. Старішим може, до трьох мінорних версій.
- Перестрибувати мінорну версію не можна: з 1.35 спершу на 1.36, потім на 1.37.
## Звільнити ноду
- ~cordon~: нові поди не приходять, старі працюють.
- ~drain~: те саме плюс виселення. Часто потрібні ~--ignore-daemonsets~ і ~--delete-emptydir-data~.
- ~uncordon~: нода знову приймає поди. Старі самі назад не повернуться.
- ~drain~ зациклився: його тримає PodDisruptionBudget. Дивись ALLOWED DISRUPTIONS у ~kubectl get pdb -A~. Додай репліку, а не ламай бюджет.
## Резервна копія etcd
Шляхи до сертифікатів візьми з ~/etc/kubernetes/manifests/etcd.yaml~:
~~~
etcdctl --endpoints=https://127.0.0.1:2379 \
  --cacert=/etc/kubernetes/pki/etcd/ca.crt \
  --cert=/etc/kubernetes/pki/etcd/server.crt \
  --key=/etc/kubernetes/pki/etcd/server.key \
  snapshot save /opt/etcd.db

etcdutl --write-out=table snapshot status /opt/etcd.db
~~~
## Відновлення etcd
~~~
etcdutl --data-dir /var/lib/etcd-restored snapshot restore /opt/etcd.db
~~~
Далі в ~/etc/kubernetes/manifests/etcd.yaml~ зміни шлях ~hostPath~ тому ~etcd-data~ на ~/var/lib/etcd-restored~. Шлях усередині контейнера лишається старий. kubelet перестворить etcd, за хвилину-дві відповість і API-сервер. Щоб усі компоненти точно побачили відновлені дані, перезапусти решту static pods і kubelet.
Старіші інструкції відновлюють через ~etcdctl snapshot restore~. Цей спосіб застарів, використовуй ~etcdutl~.
## Сертифікати
~~~
kubeadm certs check-expiration
kubeadm certs renew all
~~~
Після поновлення перезапусти static pods: забери маніфести з теки, зачекай близько 20 секунд і поверни. Онови також свій ~$HOME/.kube/config~ з ~admin.conf~. Під час ~kubeadm upgrade~ сертифікати поновлюються самі.
# Пастки
- Забутий ~uncordon~: нода оновлена, але лишилася ~SchedulingDisabled~.
- ~kubectl get nodes~ показує стару версію: kubelet не перезапущено.
- ~snapshot save~ без сертифікатів зависає або відмовляє в доступі.
- Відновлювати поверх робочої теки ~/var/lib/etcd~ не можна, бери нову.
# Перевір себе
? Чим відрізняються upgrade apply та upgrade node?
= ~apply~ виконують раз, на першій control plane: він оновлює сам кластер. ~node~ виконують на всіх інших нодах.
? drain не завершується, у виводі violate the pod's disruption budget. Що робити?
= Подивитись ~kubectl get pdb~ і додати репліку, щоб бюджет дозволив виселення.
? Де взяти шляхи до сертифікатів для etcdctl?
= З прапорців у ~/etc/kubernetes/manifests/etcd.yaml~.
# Документація
+ Оновлення kubeadm | tasks/administer-cluster/kubeadm/kubeadm-upgrade/
+ Робота з etcd | tasks/administer-cluster/configure-upgrade-etcd/
+ Сертифікати | tasks/administer-cluster/kubeadm/kubeadm-certs/
+ Безпечний drain | tasks/administer-cluster/safely-drain-node/
`;

  L['a-ha'] = String.raw`
# Коротко
- Кілька control plane стоять за однією адресою. Це балансувальник, і його вказують у ~--control-plane-endpoint~.
- etcd потребує більшості голосів: 3 учасники переживають втрату одного, 5 втрату двох.
- Нову control plane приєднує той самий ~join~, але з ~--control-plane --certificate-key~.
# Розбір
## Дві схеми
- **Stacked**: etcd працює на тих самих нодах, що й control plane. Простіше й дешевше, так робить kubeadm типово. Втрачаєш ноду, втрачаєш і учасника etcd.
- **External**: etcd на окремих машинах. Надійніше, але машин треба вдвічі більше.
## Створення
~~~
# перша нода
sudo kubeadm init --control-plane-endpoint "lb.lab.example:6443" \
  --upload-certs --pod-network-cidr=10.244.0.0/16

# наступні control plane
sudo kubeadm join lb.lab.example:6443 --token <token> \
  --discovery-token-ca-cert-hash sha256:<hash> \
  --control-plane --certificate-key <key>

# worker-и: та сама команда без двох останніх прапорців
~~~
~--upload-certs~ кладе зашифровані сертифікати в Secret ~kubeadm-certs~. Він і ключ живуть **дві години**. Пізніше потрібен новий ключ:
~~~
sudo kubeadm init phase upload-certs --upload-certs
kubeadm token create --print-join-command
~~~
До надрукованої команди допиши ~--control-plane --certificate-key <новий ключ>~.
## Чому непарна кількість
~~~
учасників   більшість   можна втратити
1           1           0
2           2           0
3           2           1
4           3           1
5           3           2
~~~
Четвертий учасник надійності не додає, а місць для збою більше.
## Хто працює одночасно
API-сервери активні всі. ~kube-scheduler~ і ~kube-controller-manager~ вибирають лідера, решта чекають:
~~~
kubectl get lease -n kube-system
~~~
## Перевірка
~~~
kubectl get nodes
kubectl get pods -n kube-system -l component=etcd
etcdctl ... member list                # з тими самими сертифікатами, що й для snapshot
etcdctl ... endpoint health --cluster
~~~
# Пастки
- Кластер створено без ~--control-plane-endpoint~. Перетворити його на високодоступний kubeadm просто так не дасть, тому спільну адресу задавай одразу, навіть для однієї ноди.
- Не показуй ~certificate-key~ стороннім: він відкриває ключі кластера.
- Вийшла з ладу control plane. Перед заміною прибери її старого учасника з etcd: ~etcdctl member remove <id>~.
# Спробуй
- У kind опиши кластер із трьома нодами ~role: control-plane~: балансувальник він додасть сам.
- Зупини один контейнер-ноду й перевір, що ~kubectl~ працює. Зупини другий і подивись, що зміниться.
# Перевір себе
? Є 4 учасники etcd. Скільки можна втратити?
= Одного, як і з трьома: більшість від чотирьох це три.
? Минуло три години після init, треба додати control plane. Що спершу?
= Заново завантажити сертифікати через ~kubeadm init phase upload-certs --upload-certs~ і взяти новий ключ.
# Документація
+ HA через kubeadm | setup/production-environment/tools/kubeadm/high-availability/
+ Схеми HA | setup/production-environment/tools/kubeadm/ha-topology/
`;

  L['a-pkg'] = String.raw`
# Коротко
- **Helm** встановлює готові пакети (charts) зі своїми значеннями й пам’ятає версії релізу.
- **Kustomize** бере звичайні маніфести й накладає зміни без шаблонів. Вбудований у kubectl: ~apply -k~.
- Перш ніж щось задавати в Helm, дивись назви параметрів: ~helm show values~.
# Розбір
## Helm: основний шлях
~~~
helm repo add lab https://charts.lab.example
helm repo update
helm search repo web -l                       # усі версії
helm show values lab/web --version 1.4.2

helm install web lab/web -n front --create-namespace \
  --version 1.4.2 --set replicaCount=3
helm list -A
~~~
## Helm: зміни й відкат
~~~
helm upgrade web lab/web -n front --reuse-values --set image.tag=1.29
helm history web -n front
helm rollback web 1 -n front
helm get values web -n front
helm get manifest web -n front
helm uninstall web -n front
~~~
Отримати маніфести, нічого не встановлюючи:
~~~
helm template web lab/web --version 1.4.2 -f values.yaml > web.yaml
~~~
Якщо CRD уже встановлені окремо, для ~install~ і ~template~ стане в пригоді ~--skip-crds~.
## Kustomize: база й оверлей
~~~
shop/
  base/kustomization.yaml
  base/deployment.yaml
  overlays/prod/kustomization.yaml
~~~
~~~
# overlays/prod/kustomization.yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
- ../../base
namespace: prod
namePrefix: prod-
replicas:
- name: web
  count: 3
images:
- name: nginx
  newTag: "1.29"
labels:
- pairs:
    env: prod
patches:
- target:
    kind: Deployment
    name: web
  patch: |-
    - op: add
      path: /spec/template/spec/priorityClassName
      value: high
~~~
~~~
kubectl kustomize shop/overlays/prod       # лише показати
kubectl diff -k shop/overlays/prod         # що зміниться
kubectl apply -k shop/overlays/prod
~~~
## Що коли
Чужий застосунок із багатьма налаштуваннями: Helm. Свої маніфести для кількох середовищ: Kustomize.
# Пастки
- Помилка в назві параметра для ~--set~ зазвичай не дає жодної помилки: значення просто не подіє.
- ~helm upgrade~ із новими ~--set~, але без ~--reuse-values~ повертає інші значення до типових.
- Релізи Helm живуть у namespace. ~helm list~ порожній: додай ~-n~ або ~-A~.
- У Kustomize тег пиши в лапках: ~"1.30"~ без них стане числом 1.3.
# Перевір себе
? Як дізнатися, з якими значеннями встановлено реліз?
= ~helm get values web -n front~, а з типовими разом: додай ~--all~.
? Чому kubectl apply -f overlays/prod не працює?
= ~-f~ сприймає ~kustomization.yaml~ як звичайний маніфест. Потрібен ~-k~.
# Документація
+ Kustomize | tasks/manage-kubernetes-objects/kustomization/
+ Документація Helm | https://helm.sh/docs/
`;

  L['a-ext'] = String.raw`
# Коротко
- **CRI**: як kubelet запускає контейнери. **CNI**: як под отримує мережу. **CSI**: як під’єднують томи.
- Це домовленості, а не програми. За кожною стоїть плагін: containerd, Calico, драйвер сховища.
- На іспиті корисно знати, де лежать файли й на що схожа поломка кожного.
# Розбір
## CRI, запуск контейнерів
kubelet говорить із runtime через сокет:
~~~
systemctl status containerd
cat /etc/crictl.yaml
crictl --runtime-endpoint unix:///run/containerd/containerd.sock ps
kubectl get nodes -o wide        # колонка CONTAINER-RUNTIME
~~~
Зламався: нода ~NotReady~, у журналі kubelet помилка з’єднання із сокетом.
## CNI, мережа подів
~~~
ls /etc/cni/net.d       # конфігурація: який плагін і мережа
ls /opt/cni/bin         # самі програми
kubectl get pods -A -o wide | grep -Ei 'calico|cilium|flannel'
~~~
Якщо файлів конфігурації кілька, береться перший за абеткою. Зламався: нода ~NotReady~ з ~cni plugin not initialized~ або поди застрягли в ~ContainerCreating~.
Вибираючи плагін, перевір, чи потрібна NetworkPolicy. Flannel сам її не застосовує: політика створиться, але нічого не заблокує.
## CSI, томи
~~~
kubectl get csidrivers
kubectl get csinodes
kubectl get sc            # PROVISIONER має збігатися з назвою драйвера
~~~
Драйвер зазвичай має дві частини: контролер (створює томи) і DaemonSet (під’єднує їх на нодах). Не працює перший: PVC у ~Pending~. Не працює другий: под застряг у ~ContainerCreating~ з ~FailedMount~.
## Інші розширення
- **CRD і оператори**: нові типи об’єктів.
- **Admission webhooks**: перевіряють або змінюють об’єкти під час створення.
- **Device plugins**: GPU та інше обладнання.
# Пастки
- ~crictl~ і ~docker~ не те саме. На сучасних нодах docker зазвичай немає.
- Два мережеві плагіни одразу: лишилася стара конфігурація в ~/etc/cni/net.d~. Прибери зайву.
- NetworkPolicy не діє: спершу подумай про плагін, а тоді про YAML.
# Спробуй
- Створи kind-кластер із ~disableDefaultCNI: true~, подивись на ~NotReady~, потім встанови Calico.
- Знайди на ноді конфігурацію CNI і сокет containerd без підказок.
# Перевір себе
? Под висить у ContainerCreating, подія failed to setup network for sandbox. Який інтерфейс винен?
= CNI. Дивись поди плагіна на цій ноді й файли в ~/etc/cni/net.d~.
? PVC у Pending, у StorageClass provisioner, якого немає серед csidrivers. Що це означає?
= Драйвер не встановлено, тому створити том нема кому.
# Документація
+ Розширення Kubernetes | concepts/extend-kubernetes/
+ Мережеві плагіни | concepts/extend-kubernetes/compute-storage-net/network-plugins/
+ CRI | concepts/containers/cri/
`;

  L['a-crd'] = String.raw`
# Коротко
- **CRD** додає в API новий тип. **Custom resource** це об’єкт цього типу. **Оператор** це програма, яка на нього реагує.
- Без оператора ресурс збережеться, але нічого не станеться.
- Незнайомий тип вивчай через ~kubectl api-resources~ та ~kubectl explain~.
# Розбір
## Розвідка
~~~
kubectl get crd
kubectl api-resources --api-group=ops.lab.example
kubectl explain backup.spec --recursive
kubectl describe crd backups.ops.lab.example
~~~
## Як виглядає CRD
~~~
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: backups.ops.lab.example      # завжди множина.група
spec:
  group: ops.lab.example
  scope: Namespaced                  # або Cluster
  names:
    plural: backups
    singular: backup
    kind: Backup
    shortNames: ["bkp"]
  versions:
  - name: v1
    served: true
    storage: true                    # рівно одна версія зі storage: true
    schema:
      openAPIV3Schema:
        type: object
        properties:
          spec:
            type: object
            required: ["schedule"]
            properties:
              schedule:
                type: string
~~~
## Об’єкт цього типу
~~~
apiVersion: ops.lab.example/v1       # група/версія
kind: Backup
metadata:
  name: nightly
  namespace: data
spec:
  schedule: "0 2 * * *"
~~~
## Встановити оператор
Зазвичай це набір: CRD, namespace, ServiceAccount, RBAC і Deployment. Ставлять через Helm або ~kubectl apply -f~. Після цього:
~~~
kubectl get pods -n ops
kubectl logs -n ops deploy/backup-operator
kubectl get crd | grep ops.lab.example
~~~
## Записати результат у файл
~~~
kubectl get crd -o name | grep cert-manager > /opt/crds.txt
kubectl explain certificate.spec.subject > /opt/subject.txt
~~~
# Пастки
- ~no matches for kind~: CRD ще не встановлено або неправильна ~apiVersion~.
- Видалиш CRD, і зникнуть **всі** об’єкти цього типу в усіх namespaces.
- Об’єкт є, а нічого не відбувається: дивись журнал оператора, часто бракує прав RBAC.
- Великі CRD не влазять у звичайний ~apply~ через розмір анотації. Допомагає ~kubectl apply --server-side~.
# Перевір себе
? Звідки взяти apiVersion для незнайомого ресурсу?
= З ~kubectl api-resources~ або першого рядка ~kubectl explain~.
? Створив Backup, помилок немає, копії теж немає. Що перевіриш?
= Чи працює под оператора і що він пише в журнал.
# Документація
+ Custom resources | concepts/extend-kubernetes/api-extension/custom-resources/
+ Створення CRD | tasks/extend-kubernetes/custom-resources/custom-resource-definitions/
+ Оператори | concepts/extend-kubernetes/operator/
`;
})();
