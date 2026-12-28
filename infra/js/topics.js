/* Карта ролі інфраструктурного інженера. Готові теми мають конспект у lessons.js, решта поки що лише напрям і документація.
 * after: з якої теми почати; tasks: id завдань із tasks.js і tasks-aws.js; site: практика в інших розділах сайту [адреса, назва]. */
(function () {
  const T = 'https://developer.hashicorp.com/terraform/', A = 'https://docs.aws.amazon.com/', M = 'https://man7.org/linux/man-pages/';
  window.INFRA_AREAS = [
    { id: 'tf', name: 'Terraform', short: 'TF', items: [
      { id: 'tf-cycle', name: 'Робочий цикл: init, plan, apply', tasks: ['first'], know: 'Конфігурація каже, що має бути, plan показує різницю, apply її виконує. Читай план до кінця щоразу.', cmd: 'terraform init\nterraform plan -out=tfplan\nterraform apply tfplan', doc: `${T}intro/core-workflow` },
      { id: 'tf-vars', name: 'Змінні, outputs і середовища', after: 'tf-cycle', tasks: ['vars'], know: 'Один код, різні значення. Змінні можуть мати тип, типове значення й перевірку.', cmd: 'terraform plan -var-file=prod.tfvars\nterraform output -raw web_ip', doc: `${T}language/values/variables` },
      { id: 'tf-state', name: 'State і перейменування', after: 'tf-cycle', tasks: ['moved'], know: 'State зв’язує адресу в коді зі справжнім ресурсом. Перейменування без moved це видалення й створення.', cmd: 'terraform state list\nterraform state show aws_instance.web', doc: `${T}language/state` },
      { id: 'tf-backend', name: 'Спільний state і блокування', after: 'tf-state', tasks: ['backend', 'lock'], know: 'State команди лежить у спільному сховищі, а замок не дає двом apply працювати одночасно.', cmd: 'terraform init -migrate-state\nterraform force-unlock <ID>', doc: `${T}language/backend/s3` },
      { id: 'tf-drift', name: 'Drift: зміни поза кодом', after: 'tf-state', tasks: ['drift'], know: 'Хтось змінив ресурс у консолі. Виріши, що правильне, і лише тоді роби apply.', cmd: 'terraform plan -refresh-only', doc: `${T}tutorials/state/resource-drift` },
      { id: 'tf-import', name: 'Import наявних ресурсів', after: 'tf-state', tasks: ['import'], know: 'Import додає ресурс у state. Готово тоді, коли план не показує змін.', cmd: 'terraform plan -generate-config-out=generated.tf', doc: `${T}language/import` },
      { id: 'tf-modules', name: 'Модулі, count і for_each', after: 'tf-vars', tasks: ['foreach', 'moved'], know: 'Модуль це тека з кодом і входами. for_each дає екземплярам імена, count лише номери.', cmd: 'for_each = toset(["raw", "reports"])\nbucket   = "data-${each.key}"', doc: `${T}language/meta-arguments/for_each` },
      { id: 'tf-safe', name: 'Безпечні зміни', after: 'tf-drift', tasks: ['replace'], know: 'Шукай у плані forces replacement. Для даних додавай prevent_destroy і захист у самій хмарі.', cmd: 'terraform plan | grep -E "replace|destroy"', doc: `${T}language/meta-arguments/lifecycle` },
    ] },
    { id: 'cloud', name: 'Хмара: AWS', short: 'AWS', items: [
      { id: 'cl-net', name: 'Мережа: VPC, маршрути, групи безпеки', tasks: ['aws-route', 'aws-sg'], know: 'Підмережу робить публічною маршрут на інтернет-шлюз. Групи безпеки дозволяють трафік і пам’ятають з’єднання.', cmd: 'aws ec2 describe-route-tables\naws ec2 describe-security-groups', doc: `${A}vpc/latest/userguide/what-is-amazon-vpc.html` },
      { id: 'cl-iam', name: 'IAM: ролі та політики', tasks: ['aws-policy', 'aws-role'], know: 'Хто, що й над чим може робити. Ролі з тимчасовими ключами замість вічних, найменші права.', cmd: 'aws sts get-caller-identity\naws iam simulate-principal-policy …', doc: `${A}IAM/latest/UserGuide/best-practices.html` },
      { id: 'cl-comp', name: 'Сервери, балансувальник, автомасштабування', after: 'cl-net', tasks: ['aws-alb'], know: 'Сервер можна замінити будь-якої миті. Справність вирішує перевірка, тож вона має казати правду.', cmd: 'aws elbv2 describe-target-health \\\n  --target-group-arn …', doc: `${A}autoscaling/ec2/userguide/what-is-amazon-ec2-auto-scaling.html` },
      { id: 'cl-s3', name: 'S3: доступ і збереження даних', after: 'cl-iam', tasks: ['aws-public'], know: 'Block Public Access увімкнено завжди. Доступ чужому акаунту дають поіменно, а не зірочкою.', cmd: 'aws s3api get-bucket-policy-status \\\n  --bucket …', doc: `${A}AmazonS3/latest/userguide/access-control-block-public-access.html` },
      { id: 'cl-rel', name: 'Надійність і відновлення', after: 'cl-comp', tasks: ['aws-restore'], know: 'RPO це скільки даних можна втратити, RTO скільки часу можна лежати. Копія, яку не відновлювали, не рахується.', cmd: 'aws rds restore-db-instance-to-point-in-time …', doc: `${A}wellarchitected/latest/reliability-pillar/welcome.html` },
      { id: 'cl-watch', name: 'CloudTrail і CloudWatch', after: 'cl-iam', tasks: ['aws-trail'], know: 'CloudTrail каже, хто що змінив, CloudWatch показує, як система почувається.', cmd: 'aws cloudtrail lookup-events \\\n  --lookup-attributes AttributeKey=…', doc: `${A}awscloudtrail/latest/userguide/view-cloudtrail-events.html` },
      { id: 'cl-cost', name: 'Вартість', after: 'cl-net', tasks: ['aws-cost'], know: 'Дорого коштує не лише те, що працює: нічийні диски, трафік через NAT, вільні адреси.', cmd: 'aws ce get-cost-and-usage … \\\n  --group-by Type=DIMENSION,Key=USAGE_TYPE', doc: `${A}cost-management/latest/userguide/ce-what-is.html` },
    ] },
    { id: 'linux', name: 'Linux', short: 'Linux', items: [
      { id: 'lx-systemd', name: 'systemd і журнали', know: 'Служби, їхні залежності, автозапуск, перезапуск після падіння і пошук причини в журналі.', cmd: 'systemctl status nginx\njournalctl -u nginx -b -p err', doc: 'https://www.freedesktop.org/software/systemd/man/latest/systemctl.html' },
      { id: 'lx-proc', name: 'Процеси й пам’ять', know: 'Стани процесів, сигнали, OOM killer, ліміти cgroup. Чому «вільної» пам’яті майже не буває.', cmd: 'ps aux --sort=-%mem | head\nfree -h', doc: `${M}man1/ps.1.html` },
      { id: 'lx-disk', name: 'Диски, файли й LVM', know: 'Чим df відрізняється від du, inode, видалені, але відкриті файли, розширення тому без зупинки.', cmd: 'df -h; df -i\nlvextend -r -L +10G /dev/vg0/data', doc: `${M}man8/lvm.8.html`, site: [['../debug/play.html?s=full-disk', 'Диск заповнений о 3-й ночі']] },
      { id: 'lx-perm', name: 'Користувачі та права', know: 'Права на файл і на теку, sudo, власник процесу. Найменші права замість 777.', cmd: 'namei -l /srv/app/config\nsudo -l', doc: `${M}man1/chmod.1.html` },
      { id: 'lx-perf', name: 'Пошук вузького місця', know: 'Метод USE: для CPU, пам’яті, диска й мережі дивись завантаженість, черги та помилки.', cmd: 'uptime\nvmstat 1\niostat -xz 1', doc: 'https://www.brendangregg.com/usemethod.html' },
    ] },
    { id: 'net', name: 'Мережі', short: 'Net', items: [
      { id: 'nt-cidr', name: 'Адреси й підмережі', know: 'Маска, розмір мережі, приватні діапазони. План адрес, який не перетнеться з сусідами.', cmd: '10.20.0.0/16  → 65 536 адрес\n10.20.1.0/24  → 256 адрес', doc: 'https://www.rfc-editor.org/rfc/rfc4632' },
      { id: 'nt-route', name: 'Маршрути й NAT', know: 'Найточніший маршрут перемагає. Куди піде пакет і яким шляхом повернеться відповідь.', cmd: 'ip route get 10.20.1.7\ntraceroute -n 10.20.1.7', doc: `${M}man8/ip-route.8.html` },
      { id: 'nt-port', name: 'Порти та з’єднання', know: 'Хто слухає і на якій адресі. refused означає, що дійшли, а timeout, що ні.', cmd: 'ss -tlnp\nnc -zv 10.20.1.7 443', doc: `${M}man8/ss.8.html`, site: [['../debug/play.html?s=502-friday', '502 у п’ятницю ввечері']] },
      { id: 'nt-dns', name: 'DNS', know: 'Записи, TTL, кеш, первинний і вторинний сервер. Чому «в мене працює» ще нічого не доводить.', cmd: 'dig +trace shop.example.com\ndig @ns2 shop.example.com SOA', doc: 'https://www.rfc-editor.org/rfc/rfc1034', site: [['../debug/play.html?s=lying-dns', 'DNS, який бреше']] },
      { id: 'nt-tls', name: 'TLS і сертифікати', know: 'Ланцюжок сертифікатів, SNI, строки дії. Де саме завершується TLS.', cmd: 'openssl s_client -connect shop:443 \\\n  -servername shop.example.com', doc: 'https://docs.openssl.org/master/man1/openssl-s_client/' },
      { id: 'nt-lb', name: 'Балансування', know: 'Рівень 4 і рівень 7, перевірки справності, алгоритми, повторні спроби й таймаути.', cmd: 'curl -sv -o /dev/null https://shop.example.com', doc: 'https://nginx.org/en/docs/http/load_balancing.html' },
      { id: 'nt-dump', name: 'tcpdump', know: 'Коли журнали мовчать, дивись на пакети: чи прийшов SYN, чи є відповідь, хто розірвав з’єднання.', cmd: 'tcpdump -ni any port 443 and host 10.20.1.7', doc: 'https://www.tcpdump.org/manpages/tcpdump.1.html' },
    ] },
    { id: 'k8s', name: 'Kubernetes', short: 'K8s', items: [
      { id: 'ks-arch', name: 'Кластер і його життєвий цикл', know: 'Створення, оновлення, RBAC, високодоступний control plane.', cmd: 'kubeadm upgrade plan', doc: 'https://kubernetes.io/docs/setup/production-environment/', site: [['../cka/map.html', 'Карта CKA']] },
      { id: 'ks-work', name: 'Застосунки й планування', know: 'Deployment, проби, ресурси, автомасштабування.', cmd: 'kubectl rollout status deploy/web', doc: 'https://kubernetes.io/docs/concepts/workloads/', site: [['../cka/map.html', 'Карта CKA']] },
      { id: 'ks-net', name: 'Мережа кластера', know: 'Сервіси, Ingress, Gateway API, NetworkPolicy.', cmd: 'kubectl get svc,ingress -A', doc: 'https://kubernetes.io/docs/concepts/services-networking/', site: [['../cka/map.html', 'Карта CKA']] },
      { id: 'ks-stor', name: 'Сховища', know: 'PV, PVC, StorageClass, що стається з даними після видалення.', cmd: 'kubectl get pv,pvc -A', doc: 'https://kubernetes.io/docs/concepts/storage/', site: [['../cka/map.html', 'Карта CKA']] },
      { id: 'ks-debug', name: 'Діагностика', know: 'Від симптому до причини: ноди, control plane, мережа, застосунок.', cmd: 'kubectl describe pod web', doc: 'https://kubernetes.io/docs/tasks/debug/', site: [['../cka/map.html', 'Карта CKA']] },
    ] },
    { id: 'cicd', name: 'CI/CD і GitOps', short: 'CI/CD', items: [
      { id: 'ci-pipe', name: 'Пайплайн', know: 'Збірка один раз, той самий артефакт у всіх середовищах. Швидкі перевірки спереду.', cmd: 'build → test → scan → deploy', doc: 'https://docs.github.com/en/actions/concepts/workflows-and-actions/workflows' },
      { id: 'ci-secret', name: 'Секрети й доступ', know: 'CI отримує короткоживучий доступ через OIDC замість ключів, що лежать роками.', cmd: 'permissions:\n  id-token: write', doc: 'https://docs.github.com/en/actions/concepts/security/openid-connect' },
      { id: 'ci-gitops', name: 'GitOps і Argo CD', know: 'Бажаний стан лежить у Git, агент у кластері зводить реальність до нього.', cmd: 'argocd app diff shop\nargocd app sync shop', doc: 'https://argo-cd.readthedocs.io/en/stable/' },
      { id: 'ci-release', name: 'Випуск і відкат', know: 'Rolling, blue-green, canary. Відкат має бути звичною дією, а не подвигом.', cmd: 'kubectl rollout undo deploy/web', doc: 'https://martinfowler.com/bliki/BlueGreenDeployment.html' },
    ] },
    { id: 'obs', name: 'Моніторинг', short: 'Obs', items: [
      { id: 'ob-prom', name: 'Prometheus і PromQL', know: 'Типи метрик, rate для лічильників, перцентилі з гістограм, вибухова кількість міток.', cmd: 'sum by (code) (rate(http_requests_total[5m]))', doc: 'https://prometheus.io/docs/prometheus/latest/querying/basics/' },
      { id: 'ob-alert', name: 'Алерти', know: 'Буди людину через симптом, який бачать користувачі. Кожен алерт веде до дії.', cmd: 'for: 10m\nlabels: { severity: page }', doc: 'https://prometheus.io/docs/practices/alerting/' },
      { id: 'ob-slo', name: 'SLO і бюджет помилок', know: 'Скільки збоїв припустимо і що робимо, коли бюджет вичерпано.', cmd: '99.9% за 30 днів ≈ 43 хв простою', doc: 'https://sre.google/workbook/implementing-slos/' },
      { id: 'ob-otel', name: 'Журнали й трейси', know: 'Метрики кажуть, що болить, трейси показують де, журнали пояснюють чому.', cmd: 'trace_id у кожному рядку журналу', doc: 'https://opentelemetry.io/docs/what-is-opentelemetry/' },
    ] },
    { id: 'auto', name: 'Автоматизація', short: 'Auto', items: [
      { id: 'au-ans', name: 'Ansible: playbook', know: 'Опис стану серверів. Другий запуск нічого не міняє, інакше playbook написано неправильно.', cmd: 'ansible-playbook site.yml --check --diff', doc: 'https://docs.ansible.com/ansible/latest/playbook_guide/playbooks_intro.html' },
      { id: 'au-role', name: 'Ansible: ролі', know: 'Повторне використання, змінні за групами, секрети у Vault.', cmd: 'ansible-galaxy role init nginx', doc: 'https://docs.ansible.com/ansible/latest/playbook_guide/playbooks_reuse_roles.html' },
      { id: 'au-bash', name: 'Bash без сюрпризів', know: 'Лапки, коди виходу, pipefail. Коли скрипт уже час переписати на Python.', cmd: 'set -euo pipefail\nshellcheck deploy.sh', doc: 'https://google.github.io/styleguide/shellguide.html' },
      { id: 'au-py', name: 'Python для інфраструктури', know: 'Виклик команд і API, повтори з паузою, зрозумілі помилки, запуск без наслідків.', cmd: 'subprocess.run(cmd, check=True)', doc: 'https://docs.python.org/3/library/subprocess.html' },
    ] },
  ];
  let n = 0;
  window.INFRA_TOPICS = window.INFRA_AREAS.flatMap((a) => a.items.map((s) => Object.assign(s, { area: a, n: ++n, tasks: s.tasks || [], site: s.site || [] })));
})();
