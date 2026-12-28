/* Конспекти з CI/CD. Тексти власні, факти звірено з docs.github.com. Розмітку описано в lessons.js. Знак долара з дужкою пишеться як ${"${"}{. */
(function () {
  const L = window.INFRA_LESSONS;

  L['ci-pipe'] = String.raw`
# Коротко
- CI перевіряє кожну зміну автоматично, CD доводить її до користувачів тим самим шляхом щоразу.
- Workflow складається з job, а job із кроків. Кожен job це **нова чиста машина**.
- Пайплайн судить за кодом виходу. Усе, що його ховає, ховає й помилку.
# Розбір
## Найменший робочий файл
~~~
# .github/workflows/ci.yml
name: ci
on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v7        # готова дія
      - uses: actions/setup-python@v7
        with:
          python-version: "3.12"
      - run: pip install -r requirements.txt
      - run: pytest                      # звичайна команда
~~~
~uses~ бере готову дію, ~run~ виконує команди. Без ~checkout~ тека порожня: код сам не з’явиться.
## Коли запускати
~~~
push               після коміту в гілку
pull_request       зміна ще не злита
workflow_dispatch  кнопкою, можна з параметрами
schedule           за розкладом: cron у UTC
workflow_call      викликає інший workflow
~~~
Для ~pull_request~ перевіряється результат пробного злиття з ~main~, а не гілка сама по собі.
## Що ставити в пайплайн
1. Найшвидше спершу: формат, лінтер, перевірка типів.
2. Тести без мережі, потім з базою та іншими сервісами.
3. Збірка артефакту чи образу.
4. Перевірка залежностей і образу на відомі вразливості.
5. Викладка на staging, коротка перевірка, викладка в прод.
## Оболонка й коди виходу
~~~
без shell          bash -e {0}
shell: bash        bash --noprofile --norc -eo pipefail {0}
~~~
Тому ~pytest | tee report.txt~ без ~shell: bash~ буде зеленим із червоними тестами: каналу дістався код від ~tee~. Найпростіше поставити оболонку для всіх кроків одразу:
~~~
defaults:
  run:
    shell: bash
~~~
Кожен ~run~ це окремий процес: змінна чи ~cd~ не доживуть до наступного кроку.
## Коли крок упав
Решта кроків пропускається. Щоб усе одно зберегти звіт, додай умову ~if: ${"${"}{ !cancelled() }}~. Є ще ~failure()~ та ~always()~.
## Те саме в GitLab CI
~~~
stages: [test, build]        # порядок за етапами, needs теж є

test:
  stage: test
  image: python:3.12         # job іде в контейнері
  script:
    - pip install -r requirements.txt
    - pytest
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == "main"
~~~
Код GitLab бере сам, ~checkout~ не потрібен. Runner, артефакти, кеш, середовища й секрети мають обидві системи, різняться лише назви.
# Пастки
- ~python-version: 3.10~ без лапок YAML читає як число 3.1.
- ~|| true~ і ~continue-on-error~ роблять перевірку прикрасою.
- Перевірка є, а злити можна й з червоною: зроби її обов’язковою в правилах гілки.
- Файл має лежати саме в ~.github/workflows~, інакше GitHub його мовчки не помітить.
# Перевір себе
? Чим відрізняються безперервна доставка й безперервне розгортання?
= За доставки кожна зміна готова до випуску, але в прод її відправляє людина. За розгортання вона їде сама.
? Чому job не бачить файлу, створеного попереднім job?
= Це інша машина. Файл передають артефактом.
? Тести падають, а пайплайн зелений. Що шукати?
= Канал без ~pipefail~, ~|| true~, ~continue-on-error~ або скрипт, який не повертає код помилки.
# Документація
+ Синтаксис workflow | https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax
+ Події, що запускають workflow | https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows
+ GitLab CI/CD: синтаксис | https://docs.gitlab.com/ci/yaml/
`;

  L['ci-art'] = String.raw`
# Коротко
- Збирай **один раз** і веди той самий артефакт через усі середовища.
- Порядок між job задає ~needs~. Без нього вони йдуть одночасно.
- Файли передають артефактом, короткі значення через outputs.
# Розбір
## Порядок
~~~
jobs:
  build:
    …
  staging:
    needs: build            # лише після успіху build
  production:
    needs: staging
~~~
Якщо ~build~ упав, решту пропущено. Так червоні тести не дають нічого викласти.
## Передати файли
~~~
# у build
- uses: actions/upload-artifact@v7
  with:
    name: shop
    path: dist/
    if-no-files-found: error      # за замовчуванням лише попередження

# у staging
- uses: actions/download-artifact@v8
  with:
    name: shop
    path: dist
~~~
Артефакт не зберігає прав на виконання. Скрипти бери через ~checkout~ або поверни право командою ~chmod~.
## Передати значення
~~~
build:
  outputs:
    version: ${"${"}{ steps.ver.outputs.version }}
  steps:
    - id: ver
      run: echo "version=$(git rev-parse --short HEAD)" >> "$GITHUB_OUTPUT"

deploy:
  needs: build
  steps:
    - run: echo "$V"
      env:
        V: ${"${"}{ needs.build.outputs.version }}
~~~
~~~
$GITHUB_OUTPUT        значення для інших кроків
$GITHUB_ENV           змінна для наступних кроків цього job
$GITHUB_STEP_SUMMARY  короткий звіт на сторінці запуску
~~~
## Образи контейнерів
Для контейнера артефакт це образ у реєстрі.
~~~
- uses: docker/login-action@v4
  with:
    registry: ghcr.io
    username: ${"${"}{ github.actor }}
    password: ${"${"}{ secrets.GITHUB_TOKEN }}     # потрібен дозвіл packages: write
- id: image
  uses: docker/build-push-action@v7
  with:
    push: true
    tags: ghcr.io/acme/shop:${"${"}{ github.sha }}
~~~
Тег можна перезаписати, а digest (~sha256:…~) завжди вказує на той самий вміст. У прод надійніше передавати його.
## Чому не збирати двічі
Між двома збірками могла вийти нова версія бібліотеки чи базового образу. Тоді staging перевірив одне, а в прод поїхало інше.
# Пастки
- Гілки ~staging~ і ~production~ зі своєю збіркою в кожній ламають правило «один раз». Різницю між середовищами тримай у налаштуваннях, а не в коді.
- ~checkout~ після завантаження артефакту може стерти його: спершу код, потім файли.
- Секрет, записаний у outputs, GitHub викине, а в артефакті він лишиться доступним усім, хто бачить запуск.
# Перевір себе
? Чим артефакт відрізняється від кешу?
= Артефакт це результат роботи, без нього наступний job не працює. Кеш лише прискорює, і його може не бути.
? Навіщо тегувати образ через SHA коміту?
= Видно, який саме код працює, і є до чого відкотитися.
? Де тримати різницю між staging і prod?
= У змінних і секретах середовища, які отримує той самий артефакт.
# Документація
+ Артефакти | https://docs.github.com/en/actions/tutorials/store-and-share-data
+ Передати дані між job | https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/pass-job-outputs
+ Публікація образів | https://docs.github.com/en/actions/tutorials/publish-packages/publish-docker-images
`;

  L['ci-speed'] = String.raw`
# Коротко
- Довгий пайплайн люди обходять. Для pull request цілься в кілька хвилин.
- Матриця запускає той самий job з різними параметрами паралельно.
- Ключ кешу містить хеш файлу залежностей: змінився файл, змінився кеш.
# Розбір
## Матриця
~~~
strategy:
  fail-fast: false              # не скасовувати решту після першої невдачі
  max-parallel: 4
  matrix:
    python: ["3.10", "3.12", "3.13"]
    os: [ubuntu-latest, macos-latest]
    exclude:
      - { os: macos-latest, python: "3.10" }
runs-on: ${"${"}{ matrix.os }}
~~~
Три версії на двох системах це шість job, після винятку п’ять. Матриця росте множенням, а з нею й рахунок.
## Кеш
~~~
- uses: actions/setup-python@v7
  with:
    python-version: "3.12"
    cache: pip                  # найпростіший шлях

- uses: actions/cache@v6        # для всього іншого
  with:
    path: ~/.cache/pip
    key: pip-${"${"}{ runner.os }}-${"${"}{ hashFiles('requirements.txt') }}
    restore-keys: pip-${"${"}{ runner.os }}-
~~~
Готовий кеш не змінюється: новий запис це новий ключ. ~restore-keys~ бере найсвіжіший схожий, якщо точного немає.
Гілка бачить свій кеш і кеш ~main~, а чужі гілки ні. Тому кеш варто наповнювати й на ~main~.
## Одна обов’язкова перевірка на всю матрицю
~~~
done:
  needs: test
  if: always()
  runs-on: ubuntu-latest
  steps:
    - run: test "$RESULT" = success
      env:
        RESULT: ${"${"}{ needs.test.result }}
~~~
Без ~if: always()~ після невдачі цей job пропускається, а пропущену обов’язкову перевірку GitHub вважає успішною.
## Скасувати застарілий запуск
~~~
concurrency:
  group: ci-${"${"}{ github.ref }}
  cancel-in-progress: true
~~~
Новий коміт у PR робить старий запуск марним. Для **викладки** так не роби.
## Що ще прискорює
- Подивись, що займає час: у ~gh run view -v~ видно тривалість кожного кроку.
- Незалежні перевірки рознеси по окремих job.
- Образи: спершу копіюй файл залежностей і став їх, потім копіюй код. Тоді шар із залежностями береться з кешу.
- Запускай лише те, чого торкнулася зміна (~paths~).
# Пастки
- Ключ без ~hashFiles~ навіки лишає старі залежності, а ключ із ~github.sha~ ніколи не збігається.
- Кеш із секретом усередині прочитає будь-який pull request.
- Тест, який падає через раз, гірший за відсутній: люди звикають перезапускати не дивлячись.
# Перевір себе
? Запуск без кешу впав. Чия це помилка?
= Пайплайна: він має працювати й без кешу.
? Скільки job дасть матриця 3 × 2 з одним exclude?
= П’ять.
? Коли cancel-in-progress доречний, а коли ні?
= Для перевірок доречний. Для викладки ні: обірвана вона лишає систему в невідомому стані.
# Документація
+ Матриці | https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/run-job-variations
+ Кешування залежностей | https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching
+ Concurrency | https://docs.github.com/en/actions/concepts/workflows-and-actions/concurrency
`;

  L['ci-env'] = String.raw`
# Коротко
- Середовище (environment) має власні секрети, правила й історію викладок.
- Для прод увімкни затвердження та дозволь лише гілку ~main~.
- Дві викладки в одне середовище ніколи не йдуть одночасно.
# Розбір
## Середовище в job
~~~
production:
  needs: staging
  environment:
    name: production
    url: https://shop.example.com
  runs-on: ubuntu-latest
  steps:
    - run: ./deploy.sh production
~~~
Правила задають у налаштуваннях репозиторію, а не у файлі, щоб їх не можна було обійти зміною workflow:
- затвердження однією з названих людей чи команд;
- список гілок і тегів, з яких можна викладати;
- пауза перед початком.
Секрети середовища job отримує лише **після** всіх правил.
## Умови
~~~
staging:
  if: github.event_name == 'push' && github.ref == 'refs/heads/main'
~~~
~~~
if: failure()                      # щось до цього впало
if: always()                       # за будь-якого результату
if: contains(github.ref, 'rc')     # рядки у виразах беруть в одинарні лапки
~~~
Коли job пропущено, залежні від нього теж пропускаються. Умову досить написати на першому.
## Черга викладок
~~~
concurrency:
  group: deploy-production
  cancel-in-progress: false
~~~
Одна викладка йде, наступна чекає. За замовчуванням у черзі лишається тільки найновіша: проміжні скасовуються, і це зазвичай те, що треба.
## Ручний запуск із параметрами
~~~
on:
  workflow_dispatch:
    inputs:
      version:
        required: true
      env:
        type: choice
        options: [staging, production]
~~~
~~~
gh workflow run deploy.yml -f version=1.4 -f env=staging
~~~
## Перевірка після викладки
Останній крок кожного середовища це короткий тест живої системи: сторінка відкривається, вхід працює. Без нього «викладено» означає лише «команда не впала».
# Пастки
- Секрет репозиторію бачить кожен workflow з будь-якої гілки цього репозиторію. Для прод бери секрет середовища.
- Рев’юер, який затверджує не дивлячись, нічого не захищає. Покажи йому план або список змін у звіті запуску.
- Середовище, назване в job, але не створене заздалегідь, GitHub створить сам без жодних правил.
# Перевір себе
? Чому правила середовища не лежать у файлі workflow?
= Інакше їх міг би прибрати той самий pull request, який вони мають стримати.
? Що станеться з production, якщо staging пропущено через if?
= Його теж буде пропущено.
? Навіщо чекати людину, якщо всі тести зелені?
= Щоб обрати час і взяти на себе рішення. Якщо довіри до перевірок досить, від цього кроку відмовляються.
# Документація
+ Середовища | https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments
+ Керування чергою | https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency
+ Вирази | https://docs.github.com/en/actions/reference/workflows-and-actions/expressions
`;

  L['ci-secret'] = String.raw`
# Коротко
- Пайплайн це найпривабливіша ціль: у нього є доступ до коду й до проду.
- Хмарний доступ бери через **OIDC**: тимчасові ключі замість вічних.
- Дані з pull request ніколи не підставляй у скрипт виразом.
# Розбір
## Як працює OIDC
1. Job просить у GitHub підписаний токен. Для цього потрібен дозвіл ~id-token: write~.
2. У токені є поле ~sub~: який репозиторій, гілка чи середовище просить доступ.
3. AWS перевіряє підпис і порівнює ~sub~ з умовою довіри ролі.
4. Job отримує ключі, які за замовчуванням живуть годину.
~~~
permissions:
  contents: read
  id-token: write

steps:
  - uses: aws-actions/configure-aws-credentials@v6
    with:
      aws-region: eu-central-1
      role-to-assume: arn:aws:iam::111122223333:role/shop-deploy
~~~
Умова довіри в ролі:
~~~
"Condition": {
  "StringEquals": {
    "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
    "token.actions.githubusercontent.com:sub": "repo:acme/shop:environment:production"
  }
}
~~~
~~~
repo:acme/shop:ref:refs/heads/main        без середовища, гілка main
repo:acme/shop:environment:production     job із середовищем
repo:acme/shop:pull_request               з pull request
~~~
Репозиторії, створені після 15 липня 2026 року, мають у ~sub~ ще й числові ідентифікатори: ~repo:acme@123/shop@456:…~. Старі лишилися з попереднім форматом, якщо їх не переключити, перейменувати чи перенести.
## Права вбудованого токена
Кожен запуск має ~GITHUB_TOKEN~. Щойно написано ~permissions~, усе не згадане отримує ~none~. Починай із ~contents: read~ і додавай права лише тому job, якому вони потрібні.
## Чужі дані в скрипті
~~~
# небезпечно: вираз підставиться до запуску bash
- run: echo "${"${"}{ github.event.pull_request.title }}"

# безпечно: значення йде через змінну
- run: echo "$TITLE"
  env:
    TITLE: ${"${"}{ github.event.pull_request.title }}
~~~
Заголовок, опис, назву гілки й коментар пише будь-хто.
## Чужі дії
Тег власник може пересунути, SHA коміту ні:
~~~
- uses: actions/checkout@<повний SHA з 40 символів> # v7
~~~
У 2025 році зламали популярну дію ~tj-actions/changed-files~ саме так: теги перевели на шкідливий коміт, і він друкував секрети в журнал.
## Pull request із форку
Запуск ~pull_request~ із форку не отримує секретів. ~pull_request_target~ отримує, тому ніколи не бери й не виконуй у ньому код із форку.
# Пастки
- Маскування ~***~ шукає точний збіг. Секрет у base64 або частинами потрапить у журнал відкритим.
- Умова ~repo:acme/*~ дає роль кожному репозиторію організації.
- Секрет, що потрапив у git, вважай украденим: спершу заміни його, потім чисти історію.
# Перевір себе
? Чим OIDC кращий за ключ у секретах?
= Немає чого красти й міняти: ключі тимчасові, а роль можна взяти лише з названого репозиторію й середовища.
? Job отримує «Not authorized to perform sts:AssumeRoleWithWebIdentity». Що перевірити?
= Чи збігається ~sub~ з умовою ролі. Поява ~environment~ у job змінює ~sub~.
? Чому права пишуть на рівні job?
= Щоб тести з чужими бібліотеками не мали доступу до хмари.
# Документація
+ OIDC у GitHub Actions | https://docs.github.com/en/actions/reference/security/oidc
+ Безпечне використання | https://docs.github.com/en/actions/reference/security/secure-use
+ Ін’єкції в скрипти | https://docs.github.com/en/actions/concepts/security/script-injections
`;

  L['ci-release'] = String.raw`
# Коротко
- Викладка завершена, коли нова версія **працює**, а не коли команда виконалась.
- Відкат має бути однією командою або автоматичним. Перевіряй його до аварії.
- Зміни бази роби сумісними з попередньою версією коду.
# Розбір
## Способи викладки
~~~
rolling      поди замінюються по кілька, обидві версії живуть разом
blue-green   поруч стоїть повна копія, трафік перемикають за раз
canary       спершу 5% трафіку, дивимось на помилки, далі більше
recreate     старе зупинити, нове запустити: простій, зате без змішування
~~~
~~~
              відкат           ціна            коли
rolling       хвилини          майже нуль      звичайні сервіси
blue-green    секунди          подвійні сервери важливі релізи
canary        секунди          потрібні метрики багато користувачів
~~~
## Викладка в Kubernetes з відкатом
~~~
- name: Викладка
  id: deploy
  run: |
    kubectl set image deployment/shop shop="$IMAGE" -n prod
    kubectl rollout status deployment/shop -n prod --timeout=90s
- name: Відкат
  if: failure() && steps.deploy.outcome == 'failure'
  run: |
    kubectl rollout undo deployment/shop -n prod
    kubectl rollout status deployment/shop -n prod --timeout=90s
~~~
~rollout status~ повертає 1, якщо нові поди не стали готовими. Що таке «готовий», вирішує readiness probe: без неї под готовий одразу після старту.
Зламана версія за звичайного rolling не зупиняє сервіс: старі поди працюють, доки нові не готові.
## Відокремити викладку від увімкнення
Прапорець функції (feature flag) дозволяє привезти код вимкненим і ввімкнути пізніше частині користувачів. Вимкнути його швидше, ніж відкотити версію. Старі прапорці треба прибирати.
## База даних
Код відкочується, дані ні. Тому зміна схеми йде кількома випусками:
1. Додати нову колонку, старий код її не помічає.
2. Писати в обидві, перенести старі дані, читати з нової.
3. Коли попередня версія вже не знадобиться, видалити стару колонку.
## Як вимірюють випуски
Чотири класичні метрики DORA: як часто викладаєте, скільки часу від коміту до проду, яка частка викладок щось ламає, скільки триває відновлення.
# Пастки
- Тег ~latest~: Deployment не бачить різниці, а відкат веде на той самий тег із новим вмістом.
- Відкат зробили руками, а в Git лишилася зламана версія: наступна викладка поверне її.
- Великий рідкий випуск ризикованіший за десять малих: важче знайти, що саме зламало.
# Перевір себе
? Пайплайн зелений, а поди у CrashLoopBackOff. Чого бракує?
= Кроку ~kubectl rollout status~ з таймаутом.
? Коли blue-green не допоможе?
= Коли нова версія вже змінила спільну базу так, що стара з нею не працює.
? Чому після автоматичного відкату запуск має лишитися червоним?
= Зміна не потрапила до користувачів, і команда має про це дізнатися.
# Документація
+ Deployment: оновлення й відкат | https://kubernetes.io/docs/concepts/workloads/controllers/deployment/
+ Blue-green | https://martinfowler.com/bliki/BlueGreenDeployment.html
+ Метрики DORA | https://dora.dev/guides/dora-metrics/
`;

  L['ci-reuse'] = String.raw`
# Коротко
- Однакові файли в багатьох репозиторіях розходяться. Винось спільне в один workflow.
- Reusable workflow ділиться цілими job, composite action ділиться кроками.
- Фільтр ~paths~ запускає лише те, чого торкнулася зміна.
# Розбір
## Спільний workflow
~~~
# .github/workflows/service.yml
on:
  workflow_call:
    inputs:
      name:
        type: string
        required: true
    secrets:
      token:
        required: false

jobs:
  test:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: services/${"${"}{ inputs.name }}
    steps:
      - uses: actions/checkout@v7
      - run: make test
~~~
Виклик стоїть на рівні job, а не кроку:
~~~
jobs:
  api:
    uses: ./.github/workflows/service.yml                    # з цього репозиторію
    with:
      name: api

  scan:
    uses: acme/ci/.github/workflows/scan.yml@v3              # зі спільного
    secrets: inherit
~~~
Змінні з ~env~ того, хто викликає, туди не потрапляють: передавай значення входами.
## Спільні кроки
~~~
# .github/actions/setup/action.yml
name: setup
inputs:
  python:
    default: "3.12"
runs:
  using: composite
  steps:
    - uses: actions/setup-python@v7
      with:
        python-version: ${"${"}{ inputs.python }}
    - run: pip install -r requirements.txt
      shell: bash                                            # тут обов’язково
~~~
~~~
- uses: actions/checkout@v7        # спершу код, у ньому лежить дія
- uses: ./.github/actions/setup
~~~
## Кілька сервісів в одному репозиторії
~~~
on:
  push:
    branches: [main]
    paths:
      - services/api/**
      - libs/**                               # спільний код
      - .github/workflows/service.yml         # сам пайплайн
~~~
Перелічи все, від чого сервіс залежить. Забута спільна тека означає, що сервіс зламають непомітно.
## Обов’язкова перевірка і paths
Workflow, який не запустився через ~paths~, лишає обов’язкову перевірку в очікуванні, і злити PR не можна. Вихід: запускати workflow завжди, а вибір робити всередині.
~~~
jobs:
  changes:            # визначає, що змінилося, і віддає outputs
  api:
    needs: changes
    if: needs.changes.outputs.api == 'true'
~~~
Пропущений job із ~if~ вважається успішним, тож злиттю не заважає.
# Пастки
- Спільний workflow без версії: одна зміна ламає пайплайни всіх команд. Давай теги, як бібліотеці.
- Надто розумний шаблон із двадцятьма входами читати важче, ніж три прості копії.
- ~secrets: inherit~ передає все. Краще назвати потрібні секрети.
# Перевір себе
? Reusable workflow чи composite action, якщо треба однаково готувати Python?
= Composite action: це кілька кроків усередині чужого job.
? Чому зміна в libs не запустила тести api?
= Теки немає у фільтрі ~paths~.
? Що буде з обов’язковою перевіркою, якщо workflow відсіяв paths?
= Вона чекатиме вічно й заблокує злиття.
# Документація
+ Спільні workflow | https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows
+ Composite action | https://docs.github.com/en/actions/tutorials/create-actions/create-a-composite-action
+ Обов’язкові перевірки | https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks
`;

  L['ci-gitops'] = String.raw`
# Коротко
- Git описує, **що має бути** в кластері. Агент у кластері сам зводить реальність до цього.
- Пайплайн не ходить у кластер: він збирає образ і змінює рядок у репозиторії з маніфестами.
- Відкат це ~git revert~.
# Розбір
## Push чи pull
~~~
push   CI → kubectl apply → кластер      CI має ключі від кластера
pull   CI → Git ← Argo CD у кластері     ключі не виходять із кластера
~~~
За схеми pull агент помічає і ручні зміни, бо порівнює постійно, а не лише під час викладки.
## Застосунок Argo CD
~~~
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: shop
  namespace: argocd
spec:
  project: default
  source:
    repoURL: https://github.com/acme/gitops.git
    targetRevision: main
    path: apps/shop
  destination:
    server: https://kubernetes.default.svc
    namespace: prod
  syncPolicy:
    automated:
      prune: true        # видалене з Git видалити з кластера
      selfHeal: true     # ручну зміну повернути назад
~~~
Обидва ключі за замовчуванням вимкнені.
## Два різні стани
~~~
Sync    Synced / OutOfSync           чи збігається кластер із Git
Health  Healthy / Progressing / …    чи працює те, що застосовано
~~~
Можна мати ~Synced~ і ~Degraded~ разом: у Git записано зламаний образ, і його чесно застосовано.
~~~
argocd app get shop
argocd app diff shop
argocd app sync shop
argocd app history shop
~~~
## Де що лежить
- Код і маніфести тримають у різних репозиторіях: інакше кожна зміна тегу запускає збірку, а збірка зміну тегу.
- Середовища розділяють теками (~envs/staging~, ~envs/prod~) з Kustomize або файлами значень Helm, а не гілками.
- Просування в прод це pull request, який міняє тег образу.
## Секрети
Відкритий секрет у Git не кладуть. Варіанти: External Secrets Operator бере значення зі сховища хмари, Sealed Secrets або SOPS зберігають у Git зашифроване.
## Коли кластер і Git сперечаються
Якщо копіями керує HPA, прибери ~replicas~ з маніфесту: Argo та HPA інакше переписуватимуть одне одного. Для полів, які змінює хтось інший, є ~ignoreDifferences~.
# Пастки
- Під час аварії хтось править кластер руками, а ~selfHeal~ за мить усе повертає. Аварійна зміна теж іде через Git, або автоматику свідомо вимикають.
- Увімкнув ~prune~ і перейменував теку: Argo видалить усе, чого «більше немає».
- Відкат в Argo без зміни в Git тимчасовий, а з автосинхронізацією його навіть не дозволено.
# Перевір себе
? Хтось змінив Deployment руками. Що покаже Argo?
= ~OutOfSync~. Із ~selfHeal~ він сам поверне стан із Git.
? Чому pull вважають безпечнішим за push?
= Доступ до кластера не треба віддавати системі збірки.
? Як відкотити випуск?
= ~git revert~ у репозиторії з маніфестами, і агент застосує попередній стан.
# Документація
+ Argo CD: автосинхронізація | https://argo-cd.readthedocs.io/en/stable/user-guide/auto_sync/
+ Argo CD: добрі практики | https://argo-cd.readthedocs.io/en/stable/user-guide/best_practices/
+ Принципи GitOps | https://opengitops.dev/
`;
})();
