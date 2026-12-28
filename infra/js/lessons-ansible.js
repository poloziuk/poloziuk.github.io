/* Конспекти з Ansible. Тексти власні, факти звірено з docs.ansible.com. Розмітку описано в lessons.js. */
(function () {
  const L = window.INFRA_LESSONS;

  L['au-ans'] = String.raw`
# Коротко
- Ansible заходить на сервери через ssh і приводить їх до описаного стану. Агентів ставити не треба.
- Інвентар каже де, playbook що, модуль як.
- Перевірка якості проста: другий запуск показує ~changed=0~.
# Розбір
## Інвентар
~~~
[web]
web[1:3]

[db]
db1 ansible_host=10.30.0.21

[prod:children]
web
db
~~~
Те саме можна писати в YAML. У хмарі список машин беруть динамічно: плагін ~amazon.aws.aws_ec2~ сам питає AWS і групує сервери за тегами.
~~~
ansible-inventory --graph
ansible web -m ping              # чи є доступ і Python
ansible web -a 'uptime'          # разова команда
ansible web -b -m apt -a 'name=htop state=present'
~~~
## Playbook
~~~
- name: Веб-сервери                 # play: до кого й від чийого імені
  hosts: web
  become: true                      # sudo
  tasks:
    - name: Встановити nginx        # задача: один модуль
      ansible.builtin.apt:
        name: nginx
        state: present
        update_cache: true
        cache_valid_time: 3600

    - name: Увімкнути nginx
      ansible.builtin.service:
        name: nginx
        state: started
        enabled: true
~~~
Ansible проганяє першу задачу на всіх машинах, потім другу. Машина, де задача впала, далі не бере участі, решта продовжує.
## Налаштування проєкту
~~~
# ansible.cfg у теці проєкту
[defaults]
inventory = inventory.ini
forks = 20                          # скільки машин одночасно, типово 5
~~~
## Запуск
~~~
ansible-playbook site.yml --syntax-check
ansible-playbook site.yml --check --diff     показати, що змінилося б
ansible-playbook site.yml --limit web1       лише одна машина
ansible-playbook site.yml --tags config      лише позначені задачі
ansible-playbook site.yml -e version=1.5     змінна з найвищим пріоритетом
~~~
## Підсумок
~~~
web1 : ok=4  changed=2  unreachable=0  failed=0  skipped=0  rescued=0  ignored=0
~~~
- ~changed~ скільки задач щось змінили, ~ok~ скільки пройшло разом із ними.
- ~unreachable~ проблема зі з’єднанням, ~failed~ із самою задачею.
## Ansible чи Terraform
Terraform створює сервери, мережі й бази та пам’ятає їх у state. Ansible налаштовує те, що всередині сервера, і state не має: щоразу дивиться на саму машину. Часто їх ставлять один за одним. Якщо образи готують заздалегідь, а сервери не лагодять, а замінюють, Ansible переїжджає у збірку образу.
# Пастки
- ~mode: 644~ без лапок і нуля це десяткове число, права вийдуть дивні. Пиши ~mode: "0644"~.
- Значення, що починається з ~{{~, бери в лапки цілком: ~"{{ version }}"~.
- ~hosts: all~ у файлі, який запускають щодня, одного разу зачепить зайве. Групи й ~--limit~ безпечніші.
- Типово ~ansible.cfg~ не читається з теки, у яку можуть писати всі.
# Перевір себе
? Що потрібно на сервері, щоб ним керував Ansible?
= Доступ через ssh і Python. Окремий агент не потрібен.
? Чим play відрізняється від task?
= Play прив’язує список задач до групи машин і прав. Task це один виклик модуля.
? web2 упав на другій задачі з п’яти. Що буде з рештою?
= web2 далі не виконує нічого, інші машини доробляють усе.
? Прибрав задачу з playbook. Чи зникне пакет із сервера?
= Ні. Ansible не пам’ятає минулого. Щоб прибрати, потрібна задача зі state: absent.
# Документація
+ Playbook | https://docs.ansible.com/ansible/latest/playbook_guide/playbooks_intro.html
+ Інвентар | https://docs.ansible.com/ansible/latest/inventory_guide/intro_inventory.html
+ Модулі ansible.builtin | https://docs.ansible.com/ansible/latest/collections/ansible/builtin/index.html
`;

  L['au-idem'] = String.raw`
# Коротко
- Ідемпотентна задача робить щось лише тоді, коли стан відрізняється.
- Для ~shell~ і ~command~ Ansible цього не знає, тож завжди пише ~changed~.
- Спершу шукай модуль. Команда це останній варіант, і їй треба пояснити, коли вона щось змінила.
# Розбір
## Модулі замість команд
~~~
apt-get install       ansible.builtin.apt
systemctl             ansible.builtin.service або systemd_service
useradd, usermod      ansible.builtin.user
mkdir, chmod, chown   ansible.builtin.file
cp, scp               ansible.builtin.copy
sed -i, echo >>       ansible.builtin.lineinfile, краще template
crontab               ansible.builtin.cron
curl                  ansible.builtin.uri, get_url
~~~
Параметри модуля покаже ~ansible-doc copy~.
## Коли без команди ніяк
~~~
- name: Запустити міграції
  ansible.builtin.command: shopctl migrate
  register: migrate
  changed_when: "'applied 0' not in migrate.stdout"

- name: Розпакувати один раз
  ansible.builtin.command: tar xzf /tmp/app.tgz -C /opt/app
  args:
    creates: /opt/app/bin/app        # є файл, команда не потрібна

- name: Дізнатися версію
  ansible.builtin.command: app --version
  register: ver
  changed_when: false                # лише читає
  check_mode: false                  # запускати навіть із --check
~~~
~command~ не розуміє ~|~, ~>~ та ~&&~. Для них є ~shell~, але тоді бережи лапки: чужий текст у команді пропускай через фільтр ~quote~.
## Коли задача справді впала
~~~
- ansible.builtin.command: grep -q ready /run/app.state
  register: g
  failed_when: g.rc > 1              # 1 це «не знайдено», не помилка
  changed_when: false
~~~
## Пробний запуск
~--check~ рахує різницю й нічого не пише. Команди в ньому пропускаються, тому задача, що чекає на їхній ~register~, може впасти. ~--diff~ показує рядки, що змінилися б. Регулярний ~--check~ за розкладом знаходить ручні правки на серверах.
## lineinfile
~~~
- ansible.builtin.lineinfile:
    path: /etc/sysctl.conf
    regexp: '^\s*vm\.swappiness\s*='
    line: vm.swappiness=10
~~~
Вираз має збігатися **і з новим** рядком, інакше кожен запуск додаватиме ще один. Міняється лише останній збіг. Коли правиш понад два рядки, бери шаблон усього файлу.
## Перевірка коду
~~~
ansible-lint site.yml
~~~
Він знаходить команди замість модулів, ~command~ без ~changed_when~ і файли без прав. Ролі тестують у Molecule: створити контейнер, запустити, запустити ще раз і чекати ~changed=0~.
# Пастки
- ~state: restarted~ у звичайній задачі перезапускає службу щоразу. Йому місце в handler.
- ~state: latest~ робить кожен запуск можливим оновленням.
- ~ignore_errors: true~ ховає і ту помилку, якої ти не чекав.
- ~groups~ в модулі ~user~ без ~append: true~ забирає користувача з решти груп.
# Перевір себе
? Чому changed=0 важливий, якщо й так усе працює?
= Тоді changed щось означає: видно справжні зміни, а handlers не спрацьовують даремно.
? Коли підійде creates?
= Коли команда лишає після себе файл і повторювати її не треба.
? lineinfile щоразу додає рядок. Що не так?
= regexp не збігається з рядком, який сам модуль щойно записав.
? Чому задача падає лише з --check?
= Попередню команду пропущено, тож її register порожній. Додай check_mode: false для команд, які тільки читають.
# Документація
+ Обробка помилок, changed_when, failed_when | https://docs.ansible.com/ansible/latest/playbook_guide/playbooks_error_handling.html
+ Режим --check і --diff | https://docs.ansible.com/ansible/latest/playbook_guide/playbooks_checkmode.html
+ ansible-lint | https://docs.ansible.com/projects/lint/rules/
`;

  L['au-vars'] = String.raw`
# Коротко
- Задачі однакові для всіх, відмінності живуть у змінних інвентарю.
- Шаблон Jinja2 збирає файл зі змінних і фактів про машину.
- Handler виконується один раз наприкінці play і лише тоді, коли щось змінилося.
# Розбір
## Де лежать змінні
~~~
inventory.ini
group_vars/
  all.yml            для всіх
  prod.yml           для групи prod
  web/vars.yml       теку теж можна
host_vars/
  web1.yml           для однієї машини
~~~
Пріоритет від слабкого до сильного, скорочено:
~~~
defaults ролі < group_vars/all < group_vars/група < host_vars
  < факти < vars у play < vars ролі < vars задачі < set_fact, register < -e
~~~
Якщо машина у двох групах одного рівня, перемагає та, чия назва пізніша за абеткою. Краще не покладатися на це.
## Факти
~~~
ansible web1 -m setup -a 'filter=ansible_processor*'

{{ ansible_facts['processor_vcpus'] }}
{{ ansible_facts['default_ipv4']['address'] }}
{{ inventory_hostname }}       назва з інвентарю
{{ groups['db'] }}             машини групи
{{ hostvars['db1']['port'] }}  змінна іншої машини
~~~
Збір фактів займає час. Якщо вони не потрібні: ~gather_facts: false~.
## Шаблон
~~~
# {{ ansible_managed }}
port = {{ shop_port }}
workers = {{ ansible_facts['processor_vcpus'] }}
{% if shop_debug | default(false) %}
log_level = debug
{% endif %}
{% for h in groups['db'] %}
db = {{ h }}:5432
{% endfor %}
~~~
Корисні фільтри: ~default~, ~join~, ~to_nice_json~, ~selectattr~, ~map~, ~regex_replace~, ~mandatory~.
## Умови та цикли
~~~
- name: Створити теки
  ansible.builtin.file:
    path: "{{ item.path }}"
    state: directory
    mode: "{{ item.mode | default('0755') }}"
  loop:
    - { path: /srv/shop }
    - { path: /srv/secret, mode: "0700" }
  when: ansible_facts['os_family'] == 'Debian'
~~~
У ~when~ дужки ~{{ }}~ не потрібні. З ansible-core 2.19 умова має давати саме true або false: текст ~"yes"~ пропусти через ~| bool~.
## Handler
~~~
tasks:
  - name: Покласти налаштування
    ansible.builtin.template:
      src: shop.conf.j2
      dest: /etc/shop/shop.conf
      validate: /opt/shop/bin/shop --check %s
    notify: Перезапустити магазин

handlers:
  - name: Перезапустити магазин
    ansible.builtin.service: { name: shop, state: restarted }
~~~
- Скільки б задач його не покликало, він виконається раз.
- Порядок такий, як у списку handlers, а не як у викликах.
- ~meta: flush_handlers~ виконує їх негайно.
- ~validate~ перевіряє новий файл, перш ніж замінити старий.
# Пастки
- Playbook упав після зміни файлу: handler не виконався, а наступний запуск зміни вже не бачить. Рятує ~--force-handlers~.
- ~-e flag=false~ передає текст «false», а не логічне значення. Пиши ~-e '{"flag": false}'~ або додай ~| bool~.
- Шаблон із ~groups['db']~ і ~hostvars~ потребує фактів тих машин. З ~--limit web1~ їх може не бути.
- Однакові назви змінних у різних ролях зіткнуться. Додавай префікс ролі.
# Перевір себе
? Змінна є в group_vars/all.yml, group_vars/prod.yml і передана через -e. Яка переможе?
= Та, що з -e. Без неї prod, бо група точніша за all.
? П’ять задач покликали один handler. Скільки буде перезапусків?
= Один, наприкінці play. Або жодного, якщо жодна задача не дала changed.
? Навіщо default у шаблоні?
= Без нього невизначена змінна зупинить задачу з помилкою. Для обов’язкових змінних це якраз добре.
? Як перевірити, які змінні отримає машина?
= ansible-inventory --host web1, а в playbook модуль debug.
# Документація
+ Змінні та пріоритет | https://docs.ansible.com/ansible/latest/playbook_guide/playbooks_variables.html
+ Шаблони | https://docs.ansible.com/ansible/latest/playbook_guide/playbooks_templating.html
+ Handlers | https://docs.ansible.com/ansible/latest/playbook_guide/playbooks_handlers.html
`;

  L['au-role'] = String.raw`
# Коротко
- Роль це тека з умовленою будовою: задачі, шаблони, handlers і типові значення разом.
- Усе, що може захотіти змінити користувач ролі, лежить у ~defaults~.
- Чужі ролі й колекції закріплюй точною версією.
# Розбір
## Будова
~~~
roles/site/
  defaults/main.yml     типові значення, найслабші
  vars/main.yml         внутрішні сталі, сильніші за інвентар
  tasks/main.yml        з цього починається роль
  handlers/main.yml
  templates/            src шукається тут
  files/                і тут, для copy
  meta/main.yml         залежності, автор
~~~
Каркас: ~ansible-galaxy role init roles/site~. Порожні теки сміливо видаляй.
## Як її кличуть
~~~
- hosts: web
  become: true
  roles:
    - common
    - role: site
      vars:
        site_port: 8080
      tags: site
~~~
~~~
pre_tasks → handlers → roles → tasks → handlers → post_tasks → handlers
~~~
## import чи include
~~~
import_role, import_tasks     читається заздалегідь; when і tags лягають на кожну задачу
include_role, include_tasks   під час виконання; можна в циклі та зі змінною в назві
~~~
~--list-tasks~ показує лише імпортоване.
## Проєкт
~~~
ansible.cfg
requirements.yml
inventories/
  prod/hosts.yml   prod/group_vars/
  stage/hosts.yml  stage/group_vars/
roles/
site.yml
~~~
Окремий інвентар на середовище: ~-i inventories/stage~. Помилитися продом складніше.
## Колекції та версії
~~~
# requirements.yml
collections:
  - name: community.postgresql
    version: 4.1.0
roles:
  - name: geerlingguy.docker
    version: 7.4.1
~~~
~~~
ansible-galaxy install -r requirements.yml
~~~
Повна назва ~community.postgresql.postgresql_db~ каже, звідки модуль, і не залежить від встановленого поруч. Номери тут для прикладу, свіжі дивись на galaxy.ansible.com.
## Добра роль
- Робить одне: ставить і налаштовує одну річ.
- Працює без жодної заданої змінної.
- Усі змінні з префіксом: ~site_port~, ~site_title~.
- Не знає назв груп і серверів, їх передають змінними.
- Має ~README~ з таблицею змінних і тест у Molecule.
# Пастки
- Змінна у ~vars/main.yml~ ролі не зміниться через ~group_vars~. Для цього існує ~defaults~.
- Та сама роль двічі з однаковими параметрами в ~roles~ виконається один раз.
- ~when~ на ~include_tasks~ перевіряється раз, а на ~import_tasks~ для кожної задачі окремо.
- Роль на всі випадки з двадцятьма перемикачами важча за три прості.
# Перевір себе
? Куди покласти порт, який різні команди захочуть змінити?
= У defaults/main.yml ролі.
? Чому не vars/main.yml?
= vars ролі сильніші за group_vars і host_vars, тож змінити їх з інвентарю не вийде.
? Потрібна роль, назва якої залежить від змінної. import чи include?
= include_role: він виконується тоді, коли змінна вже відома.
? Навіщо requirements.yml?
= Щоб усі й CI мали однакові версії чужого коду, а оновлення було свідомою зміною.
# Документація
+ Ролі | https://docs.ansible.com/ansible/latest/playbook_guide/playbooks_reuse_roles.html
+ import та include | https://docs.ansible.com/ansible/latest/playbook_guide/playbooks_reuse.html
+ Приклад будови проєкту | https://docs.ansible.com/ansible/latest/tips_tricks/sample_setup.html
`;

  L['au-vault'] = String.raw`
# Коротко
- Vault шифрує файл або значення, тож його можна тримати в git.
- На час роботи Ansible все розшифровує. Щоб секрет не вийшов у вивід, потрібен ~no_log~.
- Пароль, який хоч раз потрапив у git відкритим, міняють, а не лише видаляють.
# Розбір
## Команди
~~~
ansible-vault create  group_vars/prod/vault.yml
ansible-vault edit    group_vars/prod/vault.yml
ansible-vault view    group_vars/prod/vault.yml
ansible-vault encrypt старий.yml
ansible-vault rekey   group_vars/prod/vault.yml      новий пароль
ansible-vault encrypt_string 's3cret' --name db_password
~~~
Алгоритм AES256, у файлі перший рядок ~$ANSIBLE_VAULT;1.1;AES256~.
## Зручний поділ
~~~
group_vars/prod/vars.yml
  db_user: shop
  db_password: "{{ vault_db_password }}"

group_vars/prod/vault.yml        # зашифрований
  vault_db_password: s3cret
~~~
Назви змінних видно через ~grep~, хоч значення сховані. У змінах коду видно, що саме чіпали.
## Звідки пароль від vault
~~~
ansible-playbook site.yml --ask-vault-pass
ansible-playbook site.yml --vault-password-file .vault_pass

# ansible.cfg
[defaults]
vault_password_file = .vault_pass
~~~
Файл із правами ~600~, у ~.gitignore~. Якщо він виконуваний, Ansible запускає його й бере те, що надруковано: так пароль дістають з менеджера секретів. У CI його кладуть зі сховища секретів на час запуску. Різні паролі для середовищ: ~--vault-id prod@файл~.
## Щоб не вийшло у вивід
~~~
- name: Доступ до бази
  ansible.builtin.template:
    src: db.env.j2
    dest: /etc/shop/db.env
    owner: shop
    group: shop
    mode: "0600"
  no_log: true
~~~
Без ~no_log~ значення покажуть ~--diff~, ~-v~ та повідомлення про помилку. Щоб сховати лише різницю, є ~diff: false~.
## Не все у vault
Vault простий і працює без окремого сервера. Його слабкі місця: пароль спільний, неясно, хто читав, міняти треба руками. Коли людей і секретів багато, беруть HashiCorp Vault чи AWS Secrets Manager і читають значення через lookup:
~~~
db_password: "{{ lookup('amazon.aws.secretsmanager_secret', 'prod/db') }}"
~~~
Ще краще, коли застосунок сам отримує тимчасовий доступ через роль і пароля немає зовсім.
# Пастки
- ~ansible-vault decrypt~ лишає файл відкритим на диску, а звідти один крок до коміту. Для правки є ~edit~.
- Пароль в аргументі команди потрапляє в історію оболонки. ~encrypt_string~ без аргументу прочитає його зі stdin.
- Секрет у ~command~ видно всім через ~ps~. Передавай файлом або через ~environment~.
- ~no_log~ заважає розбирати помилку. Знімай його лише на тестовому сервері.
# Перевір себе
? Файл зашифрували й закомітили, а минулого тижня він був відкритим. Чи все добре?
= Ні. Старе значення лежить в історії. Його треба змінити всюди, де воно діє.
? Навіщо окремі vars.yml і vault.yml?
= Щоб назви змінних можна було знайти пошуком, а в шифрі лежали тільки самі секрети.
? Vault увімкнено, а пароль видно в журналі CI. Як?
= Його показала задача без no_log: через --diff, -v або текст помилки.
? Як дати пароль від vault у CI?
= Зі сховища секретів CI або скриптом, який бере його з менеджера секретів, а не з репозиторію.
# Документація
+ Ansible Vault | https://docs.ansible.com/ansible/latest/vault_guide/index.html
+ Паролі від vault | https://docs.ansible.com/ansible/latest/vault_guide/vault_managing_passwords.html
+ no_log | https://docs.ansible.com/ansible/latest/reference_appendices/logging.html
`;

  L['au-roll'] = String.raw`
# Коротко
- Типово Ansible виконує задачу на всіх машинах одразу. Для перезапуску це простій.
- ~serial~ ділить машини на партії: весь play проходить для однієї, потім для наступної.
- Сервер виводять з балансування, оновлюють, перевіряють і лише тоді повертають.
# Розбір
## Уся схема
~~~
- name: Викотити магазин
  hosts: shop
  become: true
  serial: [1, "25%", "100%"]        # спершу одна, далі сміливіше
  max_fail_percentage: 0            # перша невдача зупиняє все
  tasks:
    - name: Вивести з балансування
      ansible.builtin.command: "lbctl drain {{ inventory_hostname }}"
      delegate_to: lb
      changed_when: true

    - name: Поставити версію
      ansible.builtin.template: { src: app.env.j2, dest: /etc/shop/app.env, mode: "0644" }

    - name: Перезапустити
      ansible.builtin.service: { name: shop, state: restarted }

    - name: Дочекатися готовності
      ansible.builtin.uri:
        url: http://localhost:8080/health
      register: health
      until: health.status == 200
      retries: 10
      delay: 3

    - name: Повернути в балансування
      ansible.builtin.command: "lbctl enable {{ inventory_hostname }}"
      delegate_to: lb
      changed_when: true
~~~
~lbctl~ тут умовна команда. Насправді це модуль для твого балансувальника: HAProxy, AWS target group.
## Коли play зупиняється
~~~
усі машини партії впали        play далі не йде, це типова поведінка
max_fail_percentage: 0         досить однієї невдачі в партії
any_errors_fatal: true         невдача на одній зупиняє всіх негайно
~~~
За ~serial: 1~ партія це одна машина, тож перша ж невдача зупиняє оновлення. За ~serial: 5~ без додаткових налаштувань чотири вдалі машини потягнуть play далі.
## Задача на іншій машині
~~~
delegate_to: lb             виконати на lb, але зі змінними поточного сервера
delegate_to: localhost      на машині з Ansible: запит до API, запис у чат
run_once: true              лише раз на партію
~~~
Щоб виконати щось раз на все оновлення, наприклад міграцію бази, винеси це в окремий play перед основним.
## Чекати правильно
- ~wait_for~ з портом каже лише, що процес слухає.
- ~uri~ з адресою ~/health~ каже, що застосунок готовий.
- ~retries~ на ~delay~ це твоя найдовша терпимість: тут пів хвилини.
## Якщо щось пішло не так
~~~
- block:
    - ansible.builtin.include_tasks: update.yml
  rescue:
    - ansible.builtin.include_tasks: rollback.yml
    - ansible.builtin.fail:
        msg: "{{ inventory_hostname }}: повернуто стару версію"
  always:
    - ansible.builtin.include_tasks: report.yml
~~~
Без ~fail~ наприкінці ~rescue~ машина вважається врятованою, і зламана версія поїде на наступну.
## База даних
Під час оновлення працюють обидві версії. Тому міграція спершу лише додає колонки, які стара версія не помітить, а видаляє їх наступний випуск.
# Пастки
- Повернення сервера в ~always~ віддає зламаній версії справжні запити.
- Поки одна машина виведена, решта несе її навантаження. Дві машини по 60% не переживуть оновлення.
- Handlers виконуються наприкінці play. Якщо перевірка здоров’я стоїть у ~tasks~, перед нею потрібен ~meta: flush_handlers~, інакше перевіриш стару версію.
- З ~--limit~ у ~groups~ лишаються всі машини, а факти будуть лише з вибраних.
# Перевір себе
? Десять серверів, serial: 5, у першій партії впав один. Що далі?
= Чотири доробляють, і play іде до другої партії. Щоб зупинитись, потрібен max_fail_percentage: 0.
? Чому перевірка порту не доводить готовності?
= Процес може слухати порт і ще гріти кеш або не мати зв’язку з базою.
? Навіщо delegate_to: lb, якщо можна зробити окремий play для балансувальника?
= Дія потрібна саме між кроками кожного сервера, а окремий play виконався б до або після всіх.
? rescue відкотив версію, а оновлення поїхало далі. Чому?
= Після rescue машина не вважається невдалою. Додай fail наприкінці блоку.
# Документація
+ serial, стратегії, max_fail_percentage | https://docs.ansible.com/ansible/latest/playbook_guide/playbooks_strategies.html
+ Делегування | https://docs.ansible.com/ansible/latest/playbook_guide/playbooks_delegation.html
+ Поетапне оновлення, приклад | https://docs.ansible.com/ansible/latest/playbook_guide/guide_rolling_upgrade.html
+ Блоки й rescue | https://docs.ansible.com/ansible/latest/playbook_guide/playbooks_blocks.html
`;
})();
