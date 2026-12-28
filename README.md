# Особистий сайт і лабораторія проєктів

Повністю статичний сайт (HTML + CSS + JS, без збірки й бекенду) на GitHub Pages. Кожен проєкт живе у власній папці й не залежить від інших.

```
/                 головна: хто я і список проєктів
/404.html         сторінка «не знайдено» (GitHub Pages віддає її сам)
/assets/          спільні стилі й іконка для головної та каталогів
/debug/           Debug Challenge: каталог сценаріїв
/debug/play.html  гра; сценарій обирається через ?s=<id>
/cka/             CKA Practice: 30 завдань у симуляторі термінала
/cka/map.html     карта тем іспиту з позначками прогресу
/cka/learn.html   конспекти тем; тема обирається через ?t=<id>
/infra/           Infra Engineer: карта дванадцяти напрямів ролі
/infra/lab.html   завдання з Terraform, AWS, Linux, мереж, bash, Python, Git, Docker, CI/CD, моніторингу й Ansible; завдання обирається через ?task=<id>
/infra/learn.html конспекти; тема обирається через ?t=<id>
```

Термінали на сайті не підключені до жодного кластера: команди розбирає JavaScript у браузері, а «кластер» існує в пам’яті вкладки. У CKA Practice завдання лежать у `cka/js/tasks.js`, `tasks-more.js`, `tasks-extra.js` і `tasks-cluster.js`; ядро симулятора в `kube.js`, DNS, Gateway API, kustomize, helm, apt і kubeadm в `addons.js`, а планувальник, PodDisruptionBudget, HPA, CRD і crictl у `workloads.js`, ConfigMap, Secret і проби в `config.js`, PV, StorageClass і sidecar у `storage.js`, типи сервісів, Ingress і `kubectl top` у `network.js`, підготовка ноди, `kubeadm init` і `join`, DaemonSet та CNI у `nodes.js`. Теми карти описані в `skills.js`, конспекти до них у `lessons.js` і `lessons-more.js` (розмітка пояснена на початку файлу). «Іспит» бере випадкову добірку на 120 хвилин: кожен розділ отримує час за своєю вагою, тож нові завдання його не подовжують. Прогрес зберігається лише в localStorage (`cka.solved`, `cka.map`). Умови мають бути власними: правила іспиту забороняють поширювати його питання.

У розділі Infra Engineer напрями й теми описані в `infra/js/topics.js`, конспекти в `lessons*.js`, завдання в `tasks*.js`. Terraform теж несправжній: `hcl.js` розбирає файли `.tf` і обчислює вирази, `tf.js` тримає схему ресурсів, рахує plan і виконує apply над хмарою в пам’яті вкладки, `shell.js` це термінал. Тип ресурсу, якого бракує, додається одним рядком у `TYPES`. Команди `aws` виконує `aws.js`: нова команда додається через `def`, а чи доходить трафік і що дозволяють політики, він обчислює, тож завдання перевіряють результат. Решта завдань працює на машині з `box.js`: файли, права й базові команди. Скрипти розбирає `bash.js`, служби, диски й журнали тримає `sys.js`, маршрути, DNS, TLS і балансувальник `net.js`, Python виконують `python.js` і `pylib.js`, а git, GitHub Actions, Docker, kubectl і Argo CD `ci.js`. Prometheus, PromQL і Alertmanager рахує `obs.js`, шаблони Jinja2 `jinja.js`, а плейбуки виконує `ansible.js` над тими самими машинами. Злиття, rebase, reflog і bisect додає `git.js`, а `docker.js` збирає образи з шарами й кешем і запускає контейнери як окремі машини. Нова команда це запис у `BIN`. Перевірка запускає скрипт або пайплайн на копії машини з іншими даними, тож вгадати відповідь не вийде. Прогрес лежить у `infra.solved` та `infra.map`.

Новий проєкт = нова папка в корені (наприклад, `/payments/`) + картка на головній.

## Debug Challenge

Інтерактивний тренажер з troubleshooting: тобі дають зламаний продакшен, термінал і графіки. Треба знайти першопричину й полагодити.

## Локальний запуск

```powershell
powershell -ExecutionPolicy Bypass -File serve.ps1
```

Потім відкрий http://localhost:8080.

### Як влаштовано

- `debug/play.html`, `debug/css/style.css`: інтерфейс гри.
- `debug/js/engine.js`: рушій (термінал, знахідки, діагноз, метрики, фінал).
- `debug/js/scenarios/*.js`: сценарії. Кожен реєструє себе у `window.SCENARIOS`. Новий сценарій: файл тут + `<script>` у `play.html` + картка в `debug/index.html`.

### Сценарії

| id | Назва | Тема |
|----|-------|------|
| `502-friday` | 502 у п’ятницю ввечері | Kubernetes, Ingress, Service |
| `full-disk` | Диск заповнений о 3-й ночі | Linux, відкриті видалені файли |
| `lying-dns` | DNS, який бреше | BIND, serial, вторинний сервер імен |
