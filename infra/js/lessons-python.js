/* Конспекти з Python для автоматизації. Тексти власні. Розмітку описано в lessons.js. */
(function () {
  const L = window.INFRA_LESSONS;

  L['py-base'] = String.raw`
# Коротко
- Python беруть, коли в bash з’являються структури даних, JSON, API або складна обробка помилок.
- Блоки позначають відступами по чотири пробіли, а не дужками.
- Головні типи: список ~[]~, словник ~{}~, множина ~set~, кортеж ~()~.
# Розбір
## Коли bash, а коли Python
Bash зручний, щоб запустити кілька команд одну за одною. Переходь на Python, якщо скрипт довший за сотню рядків, розбирає JSON, ходить в API або мусить розрізняти види помилок.
## Те саме, що в bash
~~~
for host in hosts:              # цикл
    print(host)

if load > 5:                    # умова
    print("багато")
elif load > 2:
    print("терпимо")
else:
    print("добре")

while tries < 5:                # поки
    tries += 1
    if ok():
        break                   # вийти з циклу
    continue                    # наступне коло
~~~
Аналог ~case~ з’явився у версії 3.10:
~~~
match action:
    case "start" | "restart":
        start()
    case "stop":
        stop()
    case _:
        print("невідома дія")
~~~
## Структури даних
~~~
hosts = ["web1", "web2"]
hosts.append("db1")
hosts[0]   hosts[-1]   hosts[1:]        # перший, останній, усі крім першого

server = {"name": "web1", "cpu": 4}
server["cpu"]                           # KeyError, якщо ключа немає
server.get("env", "prod")               # типове значення
for key, value in server.items():
    print(key, value)

prod = {"web1", "web2"}                 # множина: перевірка швидка
"web1" in prod
~~~
## Генератори списків
~~~
names = [s["name"] for s in servers if s["env"] == "prod"]
by_name = {s["name"]: s for s in servers}
busy = sum(1 for s in servers if s["cpu"] > 80)
~~~
## Рядки
~~~
f"{name}: {used / total:.1%}"           # web1: 93.4%
f"{name:<12} {size:>8,}"                # вирівнювання, коми в числах
line.strip()   line.split()   ",".join(names)
~~~
## Лічба й сортування
~~~
from collections import Counter, defaultdict

codes = Counter(line.split()[8] for line in log)
codes.most_common(3)

by_env = defaultdict(list)
for s in servers:
    by_env[s["env"]].append(s["name"])

sorted(servers, key=lambda s: (-s["cpu"], s["name"]))   # більші спершу, далі за назвою
~~~
# Пастки
- Типове значення ~def f(items=[])~ створюється один раз і живе між викликами. Пиши ~items=None~.
- ~/~ завжди дає дробове число, ціле дає ~//~.
- ~a = b~ для списку не копіює його: обидві назви вказують на той самий список. Копія: ~b.copy()~.
- Рядки порівнюються посимвольно, тож "10" менше за "9".
# Перевір себе
? Як порахувати рядки за третім словом?
= ~Counter(line.split()[2] for line in f)~.
? Чим відрізняються d["x"] і d.get("x")?
= Перше без ключа падає з ~KeyError~, друге повертає ~None~.
? Коли переписати bash-скрипт на Python?
= Коли потрібні структури даних, JSON, API, тести або різна реакція на різні помилки.
# Документація
+ Підручник Python | https://docs.python.org/3/tutorial/index.html
+ collections | https://docs.python.org/3/library/collections.html
+ Формат f-рядків | https://docs.python.org/3/library/string.html#format-specification-mini-language
`;

  L['py-files'] = String.raw`
# Коротко
- Файл відкривай через ~with~: він закриється навіть після помилки.
- JSON перетворюється на словники й списки, далі це звичайний Python.
- Лови лише ті винятки, які вмієш обробити.
# Розбір
## Читання й запис
~~~
with open("app.log", encoding="utf-8") as f:
    for line in f:                      # рядок за рядком, пам’ять не росте
        if "ERROR" in line:
            print(line.rstrip())

with open("out.txt", "w", encoding="utf-8") as f:   # "w" стирає, "a" дописує
    f.write("готово\n")
~~~
## Шляхи
~~~
from pathlib import Path

p = Path("/var/log") / "nginx" / "access.log"
p.exists()   p.name   p.suffix   p.parent
p.read_text(encoding="utf-8")
for f in Path("/etc").rglob("*.conf"):
    print(f, f.stat().st_size)
~~~
## JSON, YAML, CSV
~~~
import json

data = json.loads(text)                 # з рядка
data = json.load(f)                     # з файлу
print(json.dumps(data, indent=2, ensure_ascii=False))

import yaml                             # пакет PyYAML
config = yaml.safe_load(f)              # саме safe_load

import csv
for row in csv.DictReader(f):
    print(row["name"])
~~~
Звичайний ~yaml.load~ з небезпечним завантажувачем може виконати код із файлу. Бери ~safe_load~.
## Винятки
~~~
try:
    with open(path) as f:
        config = json.load(f)
except FileNotFoundError:
    config = {}
except json.JSONDecodeError as e:
    sys.exit(f"{path}: не JSON, рядок {e.lineno}")
finally:
    cleanup()                           # виконається завжди
~~~
Traceback читай знизу вгору: останній рядок каже, що сталося, а рядки над ним, де саме.
## Безпечний запис
Якщо програма впаде посеред запису, файл лишиться обрізаним. Пиши в тимчасовий файл поруч, а потім перейменуй: перейменування в межах однієї файлової системи відбувається за одну дію.
~~~
tmp = path.with_suffix(".tmp")
tmp.write_text(text, encoding="utf-8")
os.replace(tmp, path)
~~~
# Пастки
- ~except:~ без назви й ~pass~ усередині ховають навіть одруківки в коді.
- ~f.read()~ на великому журналі забирає всю пам’ять. Обходь файл циклом.
- Без ~encoding="utf-8"~ результат залежить від налаштувань сервера.
- ~open(path, "w")~ стирає файл одразу. Спершу прочитай і порахуй, потім відкривай на запис.
# Перевір себе
? Навіщо with, якщо є f.close()?
= ~with~ закриє файл і тоді, коли всередині станеться виняток.
? Поля може не бути. Як узяти його без падіння?
= ~s.get("disk")~, а потім перевірити на ~None~.
? Чому небезпечно писати просто в робочий файл налаштувань?
= Збій посередині лишить його обрізаним. Краще тимчасовий файл і ~os.replace~.
# Документація
+ pathlib | https://docs.python.org/3/library/pathlib.html
+ json | https://docs.python.org/3/library/json.html
+ Помилки й винятки | https://docs.python.org/3/tutorial/errors.html
`;

  L['py-cli'] = String.raw`
# Коротко
- ~argparse~ дає ключі, перевірку типів і ~--help~ майже без коду.
- Небезпечна програма має режим ~--dry-run~, який лише показує наміри.
- Дані друкуй у stdout, повідомлення в stderr, а код виходу хай каже правду.
# Розбір
## Кістяк програми
~~~
#!/usr/bin/env python3
"""Видаляє старі журнали."""
import argparse
import sys


def parse_args():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("directory")
    p.add_argument("--days", type=int, default=14)
    p.add_argument("--env", choices=["dev", "prod"], required=True)
    p.add_argument("--dry-run", action="store_true")
    return p.parse_args()


def main():
    args = parse_args()
    print(args.directory, args.days, args.dry_run)   # дефіс стає підкресленням
    return 0


if __name__ == "__main__":
    sys.exit(main())
~~~
Рядок ~if __name__ == "__main__"~ дозволяє імпортувати файл у тест і не запускати програму.
## Коди виходу
~~~
sys.exit(0)            # усе добре
sys.exit(1)            # помилка в роботі
sys.exit("текст")      # друкує текст у stderr і повертає 1
parser.error("текст")  # підказка й код 2, як за неправильних аргументів
~~~
Код виходу читають cron, systemd і пайплайн. Програма, яка впала, але повернула 0, для них успішна.
## Журнал замість print
~~~
import logging

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
)
log = logging.getLogger("cleanup")
log.info("видалено %d файлів", n)
log.exception("не вийшло")              # додає traceback, лише всередині except
~~~
За замовчуванням журнал іде в stderr, тому не змішується з даними.
## Змінні середовища
~~~
token = os.environ["API_TOKEN"]         # немає: KeyError
region = os.environ.get("REGION", "eu-central-1")
~~~
Секрет не передавай ключем командного рядка: його видно в ~ps~ та в історії shell.
# Пастки
- Окремий код для ~--dry-run~ з часом розходиться зі справжнім. Лишай одну гілку, а умову став біля самої дії.
- ~type=bool~ в argparse робить із рядка "False" правду. Бери ~action="store_true"~.
- Перевіряй межі значень: ~--days 0~ може означати «видалити все».
# Перевір себе
? Куди друкувати повідомлення про хід роботи?
= У stderr, щоб stdout можна було передати далі каналом.
? Де в коді має стояти перевірка dry-run?
= Біля самого видалення чи зміни, а весь відбір спільний.
? Чому токен не можна передати через --token?
= Аргументи видно всім у списку процесів. Краще змінна середовища або файл із правами 600.
# Документація
+ argparse | https://docs.python.org/3/library/argparse.html
+ logging: перші кроки | https://docs.python.org/3/howto/logging.html
+ Дванадцять факторів: налаштування | https://12factor.net/config
`;

  L['py-proc'] = String.raw`
# Коротко
- Чужі команди запускає ~subprocess.run~. Аргументи передавай списком.
- ~check=True~ робить із ненульового коду виняток, ~timeout~ не дає зависнути.
- ~shell=True~ разом із чужими даними це діра в безпеці.
# Розбір
## Запустити команду
~~~
import subprocess

r = subprocess.run(
    ["systemctl", "is-active", "nginx"],
    capture_output=True, text=True, timeout=30,
)
r.returncode   r.stdout.strip()   r.stderr
~~~
Без ~text=True~ у stdout будуть байти, а без ~capture_output~ вивід піде просто на екран.
## Помилки
~~~
try:
    subprocess.run(cmd, check=True, capture_output=True, text=True, timeout=60)
except subprocess.CalledProcessError as e:
    print(e.returncode, e.stderr)
except subprocess.TimeoutExpired:
    print("зависло")
except FileNotFoundError:
    print("такої програми немає")
~~~
## Чому не shell=True
~~~
name = "x; rm -rf /"
subprocess.run(f"systemctl restart {name}", shell=True)    # виконає обидві команди
subprocess.run(["systemctl", "restart", name])             # дивна назва служби, та й годі
~~~
Канал між командами найчастіше не потрібен: забери вивід першої та оброби його в Python.
## Не викликай те, що вже є в Python
~~~
ls, find     Path.glob, Path.rglob
cat, grep    open і цикл
curl         requests
date         datetime
df           shutil.disk_usage
cp, rm -r    shutil.copy, shutil.rmtree
~~~
Команди лишай для того, що інакше не зробити: ~systemctl~, ~terraform~, ~kubectl~, ~git~.
## Кілька команд одночасно
~~~
from concurrent.futures import ThreadPoolExecutor

with ThreadPoolExecutor(max_workers=10) as pool:
    for host, ok in zip(hosts, pool.map(check, hosts)):
        print(host, ok)
~~~
Потоки пришвидшують саме очікування: мережу й дочірні процеси. Обчислення в стандартному CPython вони не прискорюють.
# Пастки
- Без ~check=True~ програма мовчки піде далі після невдалої команди.
- ~subprocess.run("ls -l")~ шукає програму з назвою "ls -l". Потрібен список.
- Успіх ~systemctl restart~ ще не означає, що служба жива за секунду. Перевір стан окремо.
# Перевір себе
? Команда впала, а скрипт пішов далі. Чого бракувало?
= ~check=True~ або перевірки ~returncode~.
? Навіщо timeout?
= Завислий дочірній процес зупинить усю автоматизацію, і ніхто про це не дізнається.
? Як передати команді текст на вхід?
= ~subprocess.run(cmd, input=text, text=True)~.
# Документація
+ subprocess | https://docs.python.org/3/library/subprocess.html
+ Безпека subprocess | https://docs.python.org/3/library/subprocess.html#security-considerations
+ concurrent.futures | https://docs.python.org/3/library/concurrent.futures.html
`;

  L['py-http'] = String.raw`
# Коротко
- Для HTTP бери ~requests~ і завжди став ~timeout~: без нього запит може чекати вічно.
- Повторюй лише тимчасові помилки: обрив, таймаут, 429 і 5xx.
- Список з API майже завжди розбитий на сторінки. Перевір, чи прочитано всі.
# Розбір
## Простий запит
~~~
import requests

r = requests.get(
    "https://api.example.com/v1/servers",
    params={"env": "prod"},
    headers={"Authorization": f"Bearer {token}"},
    timeout=10,
)
r.raise_for_status()                    # 4xx і 5xx стають винятком
servers = r.json()
~~~
Без ~raise_for_status~ код 500 не є винятком: програма спробує прочитати сторінку з помилкою як дані.
## Повтори з паузою
~~~
RETRY = {429, 500, 502, 503, 504}

for attempt in range(5):
    try:
        r = requests.get(url, timeout=10)
        if r.status_code not in RETRY:
            r.raise_for_status()
            break
    except (requests.ConnectionError, requests.Timeout):
        pass
    time.sleep(2 ** attempt + random.random())    # 1, 2, 4, 8… і трохи випадкового
else:
    sys.exit("API не відповідає")
~~~
Випадкова добавка (jitter) потрібна, щоб сто клієнтів не повторили запит в одну мить. Гілка ~else~ циклу виконується, коли ~break~ не було.
Якщо сервер прислав ~Retry-After~, чекай щонайменше стільки. Значенням може бути число секунд або дата.
## Що можна повторювати
GET, PUT і DELETE за правилами HTTP можна повторити без шкоди. POST може створити другий ресурс: шукай в API ключ ідемпотентності.
~~~
401   токен неправильний, повтор не допоможе
403   прав бракує
404   немає такого
409   конфлікт, спершу дізнайся стан
429   забагато запитів, почекай
5xx   проблема на сервері, повтори
~~~
## Сторінки
~~~
servers, page = [], 1
while page:
    data = get(url, page)
    servers.extend(data["items"])
    page = data["next_page"]
~~~
Буває і номер сторінки, і курсор, і посилання в заголовку ~Link~. Логіка та сама: йди, доки сервер каже, що є далі.
## AWS через boto3
~~~
import boto3

ec2 = boto3.client("ec2")
for page in ec2.get_paginator("describe_instances").paginate():
    for group in page["Reservations"]:
        for i in group["Instances"]:
            print(i["InstanceId"], i["State"]["Name"])
~~~
Ключі в коді не потрібні: boto3 сам знаходить роль сервера або профіль.
# Пастки
- Забув про сторінки: на тесті з п’ятьма серверами все працює, на справжніх трьохстах звіт неповний.
- Нескінченні повтори під час аварії добивають сервіс. Обмеж кількість спроб.
- ~verify=False~ вимикає перевірку сертифіката. Додай свій центр сертифікації, а не вимикай захист.
# Перевір себе
? Який таймаут у requests за замовчуванням?
= Ніякого: запит може чекати вічно.
? Чи повторювати після 403?
= Ні, без нових прав відповідь не зміниться.
? Навіщо до паузи додають випадкову частку?
= Щоб клієнти не повторювали запити одночасно й не створювали нову хвилю.
# Документація
+ requests: швидкий старт | https://requests.readthedocs.io/en/latest/user/quickstart/
+ Повтори, паузи й jitter | https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/
+ boto3: сторінки | https://docs.aws.amazon.com/boto3/latest/guide/paginators.html
`;

  L['py-test'] = String.raw`
# Коротко
- Відокрем обчислення від дій: функцію без мережі й файлів легко перевірити.
- ~pytest~ шукає файли ~test_*.py~ і в них функції ~test_*~, а перевірка це звичайний ~assert~.
- Залежності став у віртуальне середовище й фіксуй їхні версії.
# Розбір
## Розділити логіку й дії
~~~
def outdated(servers, target):            # чиста функція, легко перевірити
    return [s["name"] for s in servers if s["agent"] != target]

def main():                               # тут мережа, файли, команди
    for name in outdated(fetch_servers(), "3.0"):
        update(name)
~~~
## Тести
~~~
import pytest
from plan import outdated, parse

def test_outdated():
    servers = [{"name": "a", "agent": "2.9"}, {"name": "b", "agent": "3.0"}]
    assert outdated(servers, "3.0") == ["a"]

@pytest.mark.parametrize("text, want", [("1.9", (1, 9)), ("1.10", (1, 10))])
def test_parse(text, want):
    assert parse(text) == want

def test_bad_version():
    with pytest.raises(ValueError):
        parse("latest")
~~~
~~~
python3 -m pytest                  # усі
python3 -m pytest -k outdated -v   # лише схожі за назвою
~~~
Знайшов помилку: спершу напиши тест, який її показує, тоді виправляй.
## Віртуальне середовище
~~~
python3 -m venv .venv
source .venv/bin/activate
pip install requests==2.32.3
pip freeze > requirements.txt
pip install -r requirements.txt    # те саме на іншій машині
~~~
На сучасних Debian та Ubuntu ~pip install~ у системний Python заборонений: він міг би зламати інструменти самої системи.
## Перевірки без запуску
~~~
ruff check .            # помилки й стиль
ruff format .           # однакове оформлення
mypy app/               # перевірка типів
~~~
~~~
def batches(names: list[str], size: int) -> list[list[str]]:
~~~
Типи не змінюють роботу програми, але ловлять частину помилок ще до запуску.
## Знайти причину
~~~
print(f"{servers=}")     # друкує назву й значення
breakpoint()             # зупинка: n далі, s всередину, p змінна, c продовжити
~~~
# Пастки
- Тест, що ходить у справжній API, падає не через твій код. Підміняй мережу.
- Зелений тест, який ніколи не був червоним, може нічого не перевіряти.
- Незафіксовані версії: сьогодні працює, завтра вийшла нова бібліотека й усе впало.
# Перевір себе
? Як перевірити код, що викликає API?
= Винести обчислення в чисту функцію, а виклик підмінити, наприклад через ~monkeypatch~.
? Навіщо віртуальне середовище?
= Кожен проєкт має свої версії пакетів і не чіпає системний Python.
? Чому def f(found=[]) ламає повторні виклики?
= Список створено один раз разом із функцією, тож він накопичує старі значення.
# Документація
+ pytest | https://docs.pytest.org/en/stable/getting-started.html
+ venv | https://docs.python.org/3/library/venv.html
+ Ruff | https://docs.astral.sh/ruff/
`;
})();
