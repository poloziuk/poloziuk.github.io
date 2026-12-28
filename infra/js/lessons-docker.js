/* Конспекти з Docker. Тексти власні, факти звірено з docs.docker.com. Розмітку описано в lessons.js. */
(function () {
  const L = window.INFRA_LESSONS;

  L['d-run'] = String.raw`
# Коротко
- Образ це незмінний шаблон. Контейнер це процес, запущений з нього, зі своїм диском і мережею.
- Контейнер живе, доки живе його головний процес.
- Контейнер не лагодять, а створюють наново з правильними параметрами.
# Розбір
## Це не віртуальна машина
Процес працює на ядрі сервера. **Namespaces** ховають від нього чужі процеси, мережу й файли, **cgroups** обмежують пам’ять і процесор. Тому старт займає частки секунди, але ядро спільне для всіх.
## Запуск
~~~
docker run -d --name shop \
  -p 8080:8000 \
  -e SHOP_TITLE="Чай і кава" \
  -v shop-data:/data \
  --restart unless-stopped \
  -m 256m --cpus 0.5 \
  shop:2.0
~~~
У ~-p~ ліворуч порт сервера, праворуч порт контейнера. Усі ключі стоять **перед** назвою образу. Що написано після неї, замінює CMD.
## Подивитися
~~~
docker ps -a                 # усі, також зупинені
docker logs -f --tail 50 shop
docker exec -it shop sh      # зайти всередину
docker inspect shop          # усі параметри в JSON
docker stats --no-stream     # пам’ять і процесор
~~~
## Життя контейнера
~~~
docker stop shop     SIGTERM, 10 секунд на завершення, потім SIGKILL
docker start shop    той самий контейнер, ті самі параметри
docker rm -f shop    видалити разом із його записаними файлами
~~~
Усе, що застосунок записав поза томом, зникає разом із контейнером.
## Політика перезапуску
- ~no~: типово, не піднімати.
- ~on-failure:5~: лише після помилки, до п’яти разів.
- ~always~: завжди, також після перезапуску Docker.
- ~unless-stopped~: як always, але зупинений вручну не чіпає.
Паузи між спробами ростуть від 100 мс до хвилини.
# Пастки
- ~-p 8080:8000~ відкриває порт на **всіх** адресах сервера і в обхід правил ufw. Для внутрішнього доступу пиши ~-p 127.0.0.1:8080:8000~.
- Порти, змінні й томи готового контейнера змінити не можна, ~docker restart~ нічого нового не прочитає.
- Код ~125~ це помилка самого docker, ~126~ файл не запускається, ~127~ програми немає.
# Перевір себе
? Контейнер одразу переходить у Exited. З чого почати?
= docker logs і код виходу: головний процес завершився.
? У -p 80:3000 який порт слухає застосунок?
= 3000, праворуч порт контейнера.
? Чим unless-stopped відрізняється від always?
= Зупинений вручну контейнер не підніметься після перезапуску Docker.
# Документація
+ docker run | https://docs.docker.com/reference/cli/docker/container/run/
+ Автоматичний перезапуск | https://docs.docker.com/engine/containers/start-containers-automatically/
+ Публікація портів | https://docs.docker.com/engine/network/port-publishing/
`;

  L['d-file'] = String.raw`
# Коротко
- Dockerfile це рецепт образу: база, залежності, код, користувач, команда запуску.
- CMD пиши списком у квадратних дужках, запускай не від root.
- ~.dockerignore~ не пускає в образ секрети, ~.git~ і зайві файли.
# Розбір
~~~
# база з точною версією
FROM python:3.12-slim

# створює теку й переходить у неї
WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

RUN useradd --uid 10001 --no-create-home app
USER app

# лише підказка, порт не відкриває
EXPOSE 8000
CMD ["python", "app.py"]
~~~
~~~
docker build -t shop:1.0 .         # крапка це контекст: тека з файлами
docker run -d -p 8080:8000 shop:1.0
~~~
## CMD і ENTRYPOINT
- ~CMD~ типова команда, її легко замінити під час запуску.
- ~ENTRYPOINT~ незмінна частина. Аргументи з ~docker run~ або CMD дописуються до неї.
~~~
ENTRYPOINT ["python", "tool.py"]
CMD ["--help"]
~~~
## Дві форми запису
~~~
CMD ["python", "app.py"]     exec: процес запускається напряму
CMD python app.py            shell: через /bin/sh -c
~~~
Docker радить першу: сигнали йдуть прямо до застосунку, а ~docker build~ попереджає про другу.
## Сигнали та PID 1
~docker stop~ надсилає SIGTERM процесу з номером 1. Ядро не застосовує до нього стандартну реакцію, тож якщо застосунок сам не обробляє SIGTERM, Docker чекає 10 секунд і вбиває його.
- Обробляй SIGTERM у коді: дай завершитися поточним запитам.
- У скрипті запуску останній рядок пиши з ~exec~: ~exec python app.py~.
- Або запускай з ~docker run --init~: маленький init передасть сигнал.
## .dockerignore
~~~
.git
.env
**/__pycache__
*.md
~~~
Правила рахуються від кореня контексту. На відміну від ~.gitignore~, рядок ~.env~ не закриє ~config/.env~, для цього потрібно ~**/.env~.
# Пастки
- ~latest~ це просто назва тега. Завтра під нею буде інша версія. Для відтворюваної збірки вказують версію або digest.
- Файл, скопійований без ~--chown~, належить root. Якщо застосунок пише у свою теку, дай права саме на неї.
- ~RUN cd /app~ діє лише в межах цього рядка. Для зміни теки є WORKDIR.
- ~ENV~ видно всім через ~docker inspect~. Секретам там не місце.
# Перевір себе
? Чи відкриває EXPOSE порт назовні?
= Ні, це документація. Відкриває ключ -p.
? docker stop триває рівно 10 секунд. Що не так?
= Процес з PID 1 не реагує на SIGTERM: сигнал не обробляється або його отримала оболонка.
? Чому не ADD замість COPY?
= ADD ще й розпаковує архіви та качає з мережі. COPY робить лише одне й передбачуване.
# Документація
+ Довідник Dockerfile | https://docs.docker.com/reference/dockerfile/
+ Поради щодо збірки | https://docs.docker.com/build/building/best-practices/
+ Контекст і .dockerignore | https://docs.docker.com/build/concepts/context/
`;

  L['d-cache'] = String.raw`
# Коротко
- Кожна інструкція, що змінює файли, додає шар. Незмінений шар береться з кешу.
- Перша зміна скасовує кеш для всього, що нижче.
- Рідкісні зміни вгору, часті вниз: спершу залежності, потім код.
# Розбір
## Як працює кеш
Docker бере шар із кешу, якщо не змінилися попередній шар, текст інструкції та, для COPY, вміст файлів. Для RUN порівнюють лише **текст** команди: що ~apt-get update~ сьогодні дав би інше, Docker не знає.
~~~
погано                                добре
COPY . .                              COPY requirements.txt .
RUN pip install -r requirements.txt   RUN pip install -r requirements.txt
                                      COPY . .
~~~
Ліворуч правка одного рядка коду ставить усі залежності заново.
## Подивитися на шари
~~~
docker history shop:dev      # команда й розмір кожного шару
docker build .               # рядки CACHED показують, що взято з кешу
docker build --no-cache .    # зібрати все наново
~~~
## Apt в одному рядку
~~~
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/*
~~~
Update окремо від install закешується, і через місяць install шукатиме пакети за старим списком. Прибирають у тому ж RUN: шар зберігає те, що лишилося **наприкінці** команди.
## Кеш між збірками
~~~
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install -r requirements.txt
~~~
Тека з завантаженим лишається на машині збірки й не потрапляє в образ. Навіть коли список залежностей змінився, качати треба лише нове.
## Кеш у CI
Кожна збірка в CI часто йде на чистій машині. Кеш зберігають зовні:
~~~
docker buildx build \
  --cache-from type=registry,ref=ghcr.io/acme/shop:cache \
  --cache-to type=registry,ref=ghcr.io/acme/shop:cache,mode=max \
  -t ghcr.io/acme/shop:1.4 --push .
~~~
# Пастки
- Великий контекст гальмує збірку ще до першої інструкції. Дані й ~.git~ винось у ~.dockerignore~.
- Файл, який змінюється щоразу (номер збірки, дата), копіюй або задавай якнайнижче.
- Видалення файлу в новому шарі не зменшує образ.
# Перевір себе
? Змінився лише README, а залежності встановлюються знову. Чому?
= COPY . . стоїть перед встановленням, і README входить у контекст.
? Чому apt-get update і install в одному RUN?
= Інакше список пакетів береться зі старого кешу.
? Куди потрапляє вміст --mount=type=cache?
= Лише на машину збірки, в образі його немає.
# Документація
+ Як працює кеш | https://docs.docker.com/build/cache/
+ Оптимізація кешу | https://docs.docker.com/build/cache/optimize/
+ Сховища кешу | https://docs.docker.com/build/cache/backends/
`;

  L['d-size'] = String.raw`
# Коротко
- Багатоетапна збірка: в одному етапі збираєш, в інший копіюєш лише готове.
- Менший образ швидше їде на сервер і має менше вразливостей.
- Вибір бази дає найбільший виграш: повна, slim, alpine, distroless.
# Розбір
## Два етапи
~~~
FROM python:3.12-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends gcc libpq-dev
RUN python -m venv /venv
COPY requirements.txt .
RUN /venv/bin/pip install --no-cache-dir -r requirements.txt

FROM python:3.12-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends libpq5 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /venv /venv
ENV PATH=/venv/bin:$PATH
WORKDIR /app
COPY app.py .
USER 10001
CMD ["python", "app.py"]
~~~
Компілятор лишається в етапі ~build~. У готовий образ їде тільки ~/venv~ і бібліотека, потрібна під час роботи.
Для Go, де результат це один файл, другий етап може бути майже порожнім:
~~~
FROM golang:1.25 AS build
WORKDIR /src
COPY . .
RUN CGO_ENABLED=0 go build -o /app .

FROM gcr.io/distroless/static:nonroot
COPY --from=build /app /app
ENTRYPOINT ["/app"]
~~~
## Яку базу взяти
- **Повна** (~python:3.12~): близько гігабайта, є компілятори. Зручна для збірки.
- **slim**: Debian без зайвого, понад сто мегабайтів. Добрий вибір за замовчуванням.
- **alpine**: найменша, але бібліотека musl замість glibc. Частину пакетів Python доведеться збирати з коду.
- **distroless**: лише середовище для запуску, навіть оболонки немає. Зайти через ~docker exec sh~ не вийде.
## Збирати лише частину
~~~
docker build --target build -t shop:test .
~~~
Так у CI проганяють тести в етапі з компілятором, а у продакшен їде останній етап.
## Кілька архітектур
~~~
docker buildx build --platform linux/amd64,linux/arm64 -t ghcr.io/acme/shop:1.4 --push .
~~~
Під одним тегом лежатимуть обидва образи. Потрібно, коли ноутбук на ARM, а сервери на x86, або навпаки.
# Пастки
- ~exec format error~ під час старту означає, що образ зібрано для іншої архітектури.
- Версії бази в обох етапах мають збігатися: зібране під Debian може не запуститися на Alpine.
- Забута бібліотека проявиться лише під час запуску. Завжди запускай готовий образ, а не тільки збирай.
# Перевір себе
? Чому RUN apt-get remove gcc не зменшує образ?
= Файли лишаються в попередньому шарі, новий лише позначає їх видаленими.
? Що потрапляє в готовий образ із першого етапу?
= Лише те, що скопійовано через COPY --from.
? Навіщо distroless, якщо в ньому незручно працювати?
= У ньому майже нічого зламувати й оновлювати.
# Документація
+ Багатоетапна збірка | https://docs.docker.com/build/building/multi-stage/
+ Базові образи | https://docs.docker.com/build/building/base-images/
+ Кілька платформ | https://docs.docker.com/build/building/multi-platform/
`;

  L['d-sec'] = String.raw`
# Коротко
- Секрет в ~ARG~, ~ENV~ або скопійованому файлі прочитає кожен, хто має образ.
- Для збірки є ~--secret~, для запуску файли або сховище секретів.
- Не root, без зайвих прав, свіжа база, сканування в CI.
# Розбір
## Звідки видно секрет
~~~
docker history --no-trunc shop:3.0    # значення ARG у RUN
docker inspect shop:3.0               # усі ENV
docker save shop:3.0 | tar -x         # файли кожного шару, також «видалені»
~~~
## Секрет під час збірки
~~~
RUN --mount=type=secret,id=pip_token,env=PIP_TOKEN \
    pip install --extra-index-url "https://ci:${"${"}PIP_TOKEN}@pypi.acme.example/simple" -r requirements.txt
~~~
~~~
docker build --secret id=pip_token,src=pip_token.txt .
docker build --secret id=pip_token,env=PIP_TOKEN .      # або зі змінної
~~~
Секрет існує лише протягом цього RUN. Без ~env=~ він з’являється файлом ~/run/secrets/pip_token~. Параметр ~required=true~ зупиняє збірку, якщо секрет не передали.
## Менше прав у контейнера
~~~
docker run --read-only --tmpfs /tmp \
  --cap-drop ALL \
  --security-opt no-new-privileges \
  --user 10001 \
  shop:3.1
~~~
- ~--read-only~: файли образу не змінити.
- ~--cap-drop ALL~: root у контейнері втрачає особливі права ядра.
- ~--privileged~ вимикає майже весь захист. У звичайному застосунку його бути не повинно.
## Вразливості
~~~
trivy image --severity HIGH,CRITICAL --exit-code 1 ghcr.io/acme/shop:1.4
docker scout cves shop:3.1
~~~
Більшість знахідок приходить з бази, тому лікують їх свіжою базою й перезбіркою, навіть якщо код не мінявся.
## Точна версія бази
~~~
FROM python:3.12-slim@sha256:…
~~~
Тег можуть пересунути, digest завжди вказує на той самий вміст. Оновлює його Dependabot або Renovate.
# Пастки
- Сокет ~/var/run/docker.sock~, підключений у контейнер, дає повний контроль над сервером. Група ~docker~ на машині теж дорівнює root.
- Витеклий токен спершу відкликають. Видалити образ мало: хтось міг його вже завантажити.
- ~RUN rm token.txt~ після COPY нічого не ховає.
# Перевір себе
? Чому --build-arg не підходить для пароля?
= Його значення лишається в історії образу.
? Навіщо USER, якщо контейнер і так ізольований?
= Ядро спільне. Якщо процес вирветься, root у контейнері буде root на сервері.
? Код не змінювався місяць, а сканер знайшов критичну вразливість. Чому?
= Її знайшли в пакетах базового образу. Треба перезібрати на свіжій базі.
# Документація
+ Секрети збірки | https://docs.docker.com/build/building/secrets/
+ Безпека Docker | https://docs.docker.com/engine/security/
+ Docker Scout | https://docs.docker.com/scout/
+ Trivy | https://trivy.dev/docs/latest/guide/target/container_image/
`;

  L['d-data'] = String.raw`
# Коротко
- Дані живуть у томі, контейнер можна видалити будь-коли.
- У власній мережі контейнери знаходять один одного за іменем. У стандартній ~bridge~ ні.
- Назовні публікують лише те, до чого ходять ззовні.
# Розбір
## Куди писати
~~~
-v pgdata:/var/lib/postgresql/data     том: ним керує Docker
-v /srv/conf/nginx.conf:/etc/nginx/nginx.conf:ro   тека або файл сервера
--tmpfs /tmp                           пам’ять, зникає зі зупинкою
~~~
Том підходить для даних, bind mount для конфігурації та розробки.
~~~
docker volume ls
docker volume inspect pgdata
docker volume prune          # анонімні томи без контейнерів
docker volume prune -a       # усі томи без контейнерів, обережно
~~~
## Анонімні томи
Образ може сам оголосити ~VOLUME~, як ~postgres~. Якщо не дати ім’я, Docker створить том із довгим номером. Новий контейнер отримає **новий** порожній том, і здаватиметься, що дані зникли. Старий том ще лежить на диску, доки його не почистять.
## Резервна копія
~~~
docker exec db pg_dump -U shop shop > backup.sql
docker exec -i db psql -U shop -d shop < backup.sql

docker run --rm -v pgdata:/data -v "$PWD":/backup alpine \
  tar czf /backup/pgdata.tgz -C /data .      # копія самого тому, база зупинена
~~~
## Мережі
~~~
docker network create shop-net
docker run -d --name db  --network shop-net postgres:17.6
docker run -d --name web --network shop-net -p 8080:8000 shop:2.4
~~~
Усередині ~shop-net~ ім’я ~db~ веде на контейнер, його обслуговує вбудований DNS за адресою 127.0.0.11. IP після пересоздання інший, тому в налаштуваннях пишуть ім’я.
- ~bridge~: типово, окрема мережа на сервері.
- ~host~: без ізоляції, порти сервера напряму.
- ~none~: мережі немає.
- ~overlay~: одна мережа на кілька серверів.
# Пастки
- ~localhost~ усередині контейнера це сам контейнер, а не сервер і не сусід.
- Новий порожній том Docker заповнює файлами образу з цієї теки. Bind mount їх просто закриває.
- Файли в bind mount мають власника з сервера. Процес з UID 10001 не запише в теку root.
- Postgres не відкриє дані іншої головної версії. Крім того, з версії 18 образ зберігає їх в іншій теці, і том підключають до ~/var/lib/postgresql~.
# Перевір себе
? Чим іменований том кращий за анонімний?
= Його можна свідомо підключити до нового контейнера, і prune без -a його не чіпає.
? web не знаходить db за іменем, хоча обидва працюють. Що перевірити?
= Чи обидва в одній власній мережі. У стандартній bridge імена не працюють.
? Чи треба публікувати порт бази, щоб web її бачив?
= Ні, усередині спільної мережі порти доступні й так.
# Документація
+ Томи | https://docs.docker.com/engine/storage/volumes/
+ Bind mounts | https://docs.docker.com/engine/storage/bind-mounts/
+ Мережі | https://docs.docker.com/engine/network/
+ Образ postgres | https://hub.docker.com/_/postgres
`;

  L['d-compose'] = String.raw`
# Коротко
- ~compose.yaml~ описує кілька контейнерів, їхні мережі й томи одним файлом.
- ~docker compose up -d~ приводить машину до описаного стану й чіпає лише те, що змінилося.
- Щоб дочекатися готовності бази, потрібні healthcheck і ~condition: service_healthy~.
# Розбір
~~~
services:
  web:
    build: .
    ports:
      - "8080:8000"
    environment:
      DATABASE_URL: postgresql://shop:${"${"}DB_PASSWORD}@db:5432/shop
    depends_on:
      db:
        condition: service_healthy
    restart: unless-stopped

  db:
    image: postgres:17.6
    environment:
      POSTGRES_USER: shop
      POSTGRES_PASSWORD: ${"${"}DB_PASSWORD:?задай DB_PASSWORD}
      POSTGRES_DB: shop
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U shop -d shop"]
      interval: 5s
      timeout: 3s
      retries: 10

volumes:
  pgdata:
~~~
Compose сам створює мережу для проєкту, і назва сервісу стає адресою. Рядок ~version~ угорі вже не потрібен.
## Команди
~~~
docker compose up -d --build     # зібрати й застосувати зміни
docker compose ps                # стан і healthcheck
docker compose logs -f web
docker compose exec db psql -U shop
docker compose config            # підсумковий файл з підставленими змінними
docker compose down              # контейнери й мережа; томи лишаються
docker compose down -v           # разом із томами: база зникне
~~~
## Змінні
Файл ~.env~ поруч із ~compose.yaml~ підставляється у сам файл. Щоб передати змінні в контейнер, їх пишуть в ~environment~ або ~env_file~.
~~~
${"${"}TAG}              порожньо, якщо немає
${"${"}TAG:-latest}      типове значення
${"${"}TAG:?потрібен}    зупинитися з помилкою
~~~
## Healthcheck
Команда виконується **в контейнері**: код 0 означає здоровий. ~retries~ невдач поспіль дають ~unhealthy~, а ~start_period~ дає час на запуск. Сам Docker нездоровий контейнер не перезапускає, він лише показує стан.
## Кілька середовищ
~~~
docker compose -f compose.yaml -f compose.prod.yaml up -d
~~~
Другий файл доповнює або замінює поля першого. Сервіс із ~profiles: [debug]~ стартує лише з ~--profile debug~.
# Пастки
- Короткий ~depends_on~ чекає старту контейнера, а не готовності програми в ньому.
- Застосунок усе одно має вміти повторити підключення: база може перезапуститися пізніше.
- Зміна в коді не видна після ~up -d~, якщо забути ~--build~.
- Compose працює на одній машині. Для кількох серверів потрібен оркестратор, наприклад Kubernetes.
# Перевір себе
? Що станеться з базою після docker compose down?
= Контейнер зникне, іменований том лишиться. Дані стирає лише down -v.
? Як web звертається до бази в тому ж compose?
= За назвою сервісу: db:5432.
? Healthcheck викликає curl, але контейнер завжди unhealthy. Чому?
= Можливо, в образі немає curl. Перевірка виконується всередині контейнера.
# Документація
+ Довідник compose | https://docs.docker.com/reference/compose-file/services/
+ Порядок запуску | https://docs.docker.com/compose/how-tos/startup-order/
+ Змінні середовища | https://docs.docker.com/compose/how-tos/environment-variables/
`;

  L['d-debug'] = String.raw`
# Коротко
- Порядок: стан і код виходу, журнал, параметри, потім зайти всередину.
- Код 137 означає SIGKILL. ~OOMKilled: true~ каже, що не вистачило пам’яті.
- Застосунок має слухати ~0.0.0.0~, а не ~127.0.0.1~.
# Розбір
## П’ять команд
~~~
docker ps -a                                      # стан і код виходу
docker logs --tail 50 shop
docker inspect -f '{{.State.OOMKilled}} {{.State.ExitCode}} {{.RestartCount}}' shop
docker exec -it shop sh
docker events --since 30m                         # що відбувалося
~~~
## Коди виходу
~~~
0      процес завершив роботу сам. Для сервера це теж проблема
1      помилка застосунку: дивись журнал
125    помилка в параметрах docker run
126    файл є, але не запускається: права
127    програми немає: помилка в команді або в образі
137    128 + 9, SIGKILL: брак пам’яті, docker kill або минув час docker stop
139    128 + 11, програма звернулася до чужої пам’яті
143    128 + 15, SIGTERM: звичайна зупинка
~~~
## Порт відкритий, відповіді немає
1. ~docker ps~: чи той порт опубліковано.
2. ~docker logs~: на якій адресі слухає застосунок. ~127.0.0.1~ у контейнері доступна лише з нього самого.
3. ~docker exec shop curl localhost:8000~: чи відповідає зсередини.
~~~
curl: (52) Empty reply from server        порт є, у контейнері ніхто не слухає
curl: (7) Connection refused              на сервері порт не опубліковано
~~~
## В образі немає інструментів
~~~
docker run --rm -it --network container:shop nicolaka/netshoot
docker run --rm -it --pid container:shop alpine ps
~~~
Другий контейнер бачить мережу або процеси першого, а образ застосунку лишається чистим.
## Закінчився диск
~~~
docker system df               # образи, контейнери, томи, кеш
docker builder prune           # кеш збірки
docker image prune -a          # образи, якими ніхто не користується
~~~
Журнали драйвера ~json-file~ типово ростуть без межі. Обмеження для всього сервера:
~~~
/etc/docker/daemon.json
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
~~~
Діє воно лише на **нові** контейнери, старі треба створити наново.
# Пастки
- У разі OOM журнал застосунку мовчить: ядро вбиває без попередження.
- ~docker system prune -a --volumes~ на сервері може стерти потрібне. Чисти частинами.
- Зміни, зроблені через ~docker exec~, зникнуть з новим контейнером. Виправляй образ або параметри.
# Перевір себе
? Exited (137) і OOMKilled false. Що могло статися?
= Хтось виконав docker kill, або застосунок не встиг завершитися після docker stop.
? Як подивитися мережу контейнера, в якому немає навіть sh?
= Запустити поруч другий контейнер з ключем --network container:ім’я.
? Змінили daemon.json, а журнал старого контейнера далі росте. Чому?
= Нові налаштування діють лише на контейнери, створені після зміни.
# Документація
+ Журнали контейнерів | https://docs.docker.com/engine/logging/configure/
+ Обмеження ресурсів | https://docs.docker.com/engine/containers/resource_constraints/
+ docker inspect | https://docs.docker.com/reference/cli/docker/inspect/
+ Очищення | https://docs.docker.com/engine/manage-resources/pruning/
`;
})();
