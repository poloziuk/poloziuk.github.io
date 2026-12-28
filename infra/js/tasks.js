/* Завдання розділу Infra Engineer. Перевіряється стан хмари, state і план, а не набрані команди.
 * Завдання: { id, title, minutes, text, world(), check(w) → [[добре, текст]], hint, solution, why }. */
(function () {
  const { plan, world, empty, cloudCreate, Module } = window.TF;
  const VERSIONS = 'terraform {\n  required_version = ">= 1.10"\n\n  required_providers {\n    aws = {\n      source  = "hashicorp/aws"\n      version = "~> 6.0"\n    }\n  }\n}\n\nprovider "aws" {\n  region = "eu-central-1"\n}\n';
  const VPC = 'resource "aws_vpc" "main" {\n  cidr_block = "10.20.0.0/16"\n\n  tags = {\n    Name = "shop"\n  }\n}\n';
  const AMI = 'ami-0a1b2c3d4e5f60718';

  const res = (w) => w.states[w.backend]?.resources || {};
  const all = (w, type) => Object.values(w.cloud).filter((o) => o.type === type);
  const clean = (w, opts) => { const r = plan(w, opts); return !r.error && !r.busy; };
  const did = (w, op, type) => w.events.some((e) => e.op === op && (!type || e.type === type));

  window.INFRA_TASKS = [
    {
      id: 'first', title: 'Перший apply', minutes: 8,
      text: [
        'У теці <code>~/infra</code> лежить конфігурація невеликого магазину. Її ще жодного разу не застосовували, і в ній є помилки.',
        '1. Знайди й виправ помилки. Сервер <code>web</code> має тип <code>t3.micro</code> і стоїть у підмережі <code>app</code>.',
        '2. Додай бакет S3 з адресою <code>aws_s3_bucket.logs</code>, назвою <code>lab-shop-logs</code> і тегом <code>Team = "platform"</code>.',
        '3. Застосуй конфігурацію. Наступний <code>terraform plan</code> має показати, що змін немає.',
      ],
      world: () => empty({
        'versions.tf': VERSIONS,
        'network.tf': `${VPC}\nresource "aws_subnet" "app" {\n  vpc_id     = aws_vpc.main.id\n  cidr_block = "10.20.1.0/24"\n}\n`,
        'web.tf': `resource "aws_instance" "web" {\n  ami          = "${AMI}"\n  instance_typ = "t3.micro"\n  subnet_id    = aws_subnet.web.id\n\n  tags = {\n    Name = "web"\n  }\n}\n`,
      }),
      check(w) {
        const i = all(w, 'aws_instance'), s = all(w, 'aws_subnet')[0], b = w.cloud['aws_s3_bucket/lab-shop-logs'], R = res(w);
        return [
          [i.length === 1 && !!s && i[0].attrs.instance_type === 't3.micro' && i[0].attrs.subnet_id === s.id, 'Сервер t3.micro працює в підмережі app'],
          [!!b && R['aws_s3_bucket.logs']?.id === b.id, 'Бакет lab-shop-logs створено через Terraform'],
          [b?.attrs.tags?.Team === 'platform', 'У бакета тег Team = platform'],
          [Object.keys(R).length >= 4 && clean(w), 'Повторний plan не показує змін'],
        ];
      },
      hint: 'Спершу <code>terraform init</code>, потім <code>terraform validate</code>: він назве файл, рядок і причину кожної помилки. Ресурс бакета це <code>resource "aws_s3_bucket" "logs"</code> з аргументом <code>bucket</code>.',
      solution: 'terraform init\nterraform validate\nsed -i \'s/instance_typ /instance_type /\' web.tf\nsed -i \'s/aws_subnet.web.id/aws_subnet.app.id/\' web.tf\nvim logs.tf\n# вміст logs.tf:\nresource "aws_s3_bucket" "logs" {\n  bucket = "lab-shop-logs"\n\n  tags = {\n    Team = "platform"\n  }\n}\n# далі\nterraform fmt\nterraform validate\nterraform plan\nterraform apply\nyes\nterraform plan',
      why: '<code>validate</code> перевіряє файли й не звертається до хмари, тому ловить помилки за секунди. Порядок створення ти не задавав: Terraform сам вивів його з посилань. Сервер посилається на підмережу, підмережа на VPC, тож спершу буде VPC. Файли <code>.tf</code> в одній теці це одна конфігурація, імена файлів нічого не означають.',
    },
    {
      id: 'vars', title: 'Один код для dev і prod', minutes: 9,
      text: [
        'Сервер описано лише для dev: назву й тип вписано прямо в <code>main.tf</code>. Зроби так, щоб той самий код розгортав і prod.',
        '1. Змінна <code>environment</code> уже є. Нехай вона приймає лише <code>dev</code> або <code>prod</code>, а з іншим значенням план зупиняється.',
        '2. Додай змінну <code>instance_type</code> з типовим значенням <code>t3.micro</code>. Тег <code>Name</code> має бути <code>web-dev</code> або <code>web-prod</code>, залежно від середовища.',
        '3. Значення для prod запиши в <code>prod.tfvars</code>: середовище <code>prod</code>, тип <code>t3.large</code>. Застосуй саме їх.',
        '4. Приватну адресу сервера виведи через output <code>web_ip</code>.',
      ],
      world: () => empty({
        'versions.tf': VERSIONS,
        'variables.tf': 'variable "environment" {\n  type        = string\n  description = "Середовище"\n}\n',
        'main.tf': `resource "aws_instance" "web" {\n  ami           = "${AMI}"\n  instance_type = "t3.micro"\n\n  tags = {\n    Name = "web-dev"\n  }\n}\n`,
      }),
      check(w) {
        const v = (e) => plan(w, { vars: [['var', `environment=${e}`]] }), dev = v('dev'), web = (r) => r.root?.memo['res.aws_instance.web'];
        const i = all(w, 'aws_instance'), file = w.files['prod.tfvars'] !== undefined;
        return [
          [v('staging').error?.title === 'Invalid value for variable' && !dev.error && !v('prod').error, 'environment приймає лише dev і prod'],
          [web(dev)?.instance_type === 't3.micro' && web(dev)?.tags?.Name === 'web-dev', 'Для dev план дає t3.micro і web-dev'],
          [i.length === 1 && i[0].attrs.instance_type === 't3.large' && i[0].attrs.tags?.Name === 'web-prod', 'У хмарі працює web-prod типу t3.large'],
          [i.length === 1 && file && clean(w, { vars: [['file', 'prod.tfvars']] }), 'plan з prod.tfvars не показує змін'],
          [i.length === 1 && w.states[w.backend]?.outputs.web_ip?.value === i[0].attrs.private_ip, 'Output web_ip дає адресу сервера'],
        ];
      },
      hint: 'Обмеження пишуть блоком <code>validation</code> усередині <code>variable</code>: у ньому <code>condition</code> та <code>error_message</code>. Перевірити список зручно через <code>contains(["dev", "prod"], var.environment)</code>. Файл не з назвою <code>terraform.tfvars</code> сам не підхоплюється, його передають через <code>-var-file</code>.',
      solution: 'vim variables.tf\n# вміст variables.tf:\nvariable "environment" {\n  type        = string\n  description = "Середовище"\n\n  validation {\n    condition     = contains(["dev", "prod"], var.environment)\n    error_message = "Дозволено лише dev або prod."\n  }\n}\n\nvariable "instance_type" {\n  type    = string\n  default = "t3.micro"\n}\n# далі\nvim main.tf\n# вміст main.tf:\nresource "aws_instance" "web" {\n  ami           = "' + AMI + '"\n  instance_type = var.instance_type\n\n  tags = {\n    Name = "web-${var.environment}"\n  }\n}\n\noutput "web_ip" {\n  value = aws_instance.web.private_ip\n}\n# далі\nvim prod.tfvars\n# вміст prod.tfvars:\nenvironment   = "prod"\ninstance_type = "t3.large"\n# далі\nterraform init\nterraform plan -var environment=staging\nterraform apply -var-file=prod.tfvars\nyes\nterraform output web_ip\nterraform plan -var-file=prod.tfvars',
      why: 'Код спільний, а різниця між середовищами лежить у файлах значень, тож prod не розходиться з dev непомітно. <code>validation</code> зупиняє описку ще до плану. Забутий <code>-var-file</code> це типова аварія: Terraform візьме типові значення й захоче змінити prod. Тому в реальних проєктах dev і prod мають ще й різні state.',
    },
    {
      id: 'moved', title: 'Перейменувати й нічого не знищити', minutes: 9,
      text: [
        'Колега прибрав у коді: дав ресурсам зрозумілі імена, а бакет переніс у модуль <code>modules/storage</code>. Код правильний, але <code>terraform plan</code> хоче видалити сервер, групу безпеки й бакет і створити їх заново.',
        '1. Зроби так, щоб Terraform зрозумів перейменування. Ресурси в хмарі мають лишитися тими самими.',
        '2. Наступний <code>terraform plan</code> не показує змін.',
        'Старі адреси видно через <code>terraform state list</code>. Імена в новому коді не змінюй.',
      ],
      world: () => {
        const sg = (n) => `resource "aws_security_group" "${n}" {\n  name        = "shop-web"\n  description = "Web access"\n  vpc_id      = aws_vpc.main.id\n\n  ingress {\n    from_port   = 443\n    to_port     = 443\n    protocol    = "tcp"\n    cidr_blocks = ["0.0.0.0/0"]\n  }\n}\n`;
        const vm = (n, g) => `resource "aws_instance" "${n}" {\n  ami                    = "${AMI}"\n  instance_type          = "t3.small"\n  vpc_security_group_ids = [aws_security_group.${g}.id]\n\n  tags = {\n    Name = "web"\n  }\n}\n`;
        return world({
          'versions.tf': VERSIONS, 'network.tf': `${VPC}\n${sg('web')}`, 'web.tf': vm('web', 'web'),
          'storage.tf': 'module "storage" {\n  source = "./modules/storage"\n  name   = "lab-shop-assets"\n}\n',
          'modules/storage/main.tf': 'variable "name" {\n  type = string\n}\n\nresource "aws_s3_bucket" "this" {\n  bucket = var.name\n}\n\noutput "arn" {\n  value = aws_s3_bucket.this.arn\n}\n',
        }, {
          apply: { 'versions.tf': VERSIONS, 'network.tf': `${VPC}\n${sg('sg')}`, 'web.tf': vm('web1', 'sg'), 'storage.tf': 'resource "aws_s3_bucket" "assets" {\n  bucket = "lab-shop-assets"\n}\n' },
          after: (w) => { w.cloud['aws_s3_bucket/lab-shop-assets'].objects = 5120; },
        });
      },
      check(w) {
        const R = res(w), safe = !did(w, 'delete') && !did(w, 'create'), at = (a) => !!R[a] && !!w.cloud[`${R[a].type}/${R[a].id}`];
        return [
          [safe && at('aws_instance.web') && !R['aws_instance.web1'], 'Сервер той самий, тепер це aws_instance.web'],
          [safe && at('aws_security_group.web') && !R['aws_security_group.sg'], 'Група безпеки та сама, тепер це aws_security_group.web'],
          [safe && at('module.storage.aws_s3_bucket.this'), 'Бакет із файлами той самий і належить модулю storage'],
          [safe && at('aws_instance.web') && clean(w), 'plan не показує змін'],
        ];
      },
      hint: 'Блок <code>moved { from = … to = … }</code> каже, що ресурс під старою адресою це той самий ресурс під новою. Адреса ресурсу в модулі: <code>module.storage.aws_s3_bucket.this</code>. Новий модуль спершу потребує <code>terraform init</code>. Після цього план має показати <code>has moved to</code> і нуль змін.',
      solution: 'terraform init\nterraform state list\nterraform plan\nvim moved.tf\n# вміст moved.tf:\nmoved {\n  from = aws_security_group.sg\n  to   = aws_security_group.web\n}\n\nmoved {\n  from = aws_instance.web1\n  to   = aws_instance.web\n}\n\nmoved {\n  from = aws_s3_bucket.assets\n  to   = module.storage.aws_s3_bucket.this\n}\n# далі\nterraform plan\nterraform apply\nyes\nterraform state list\nterraform plan',
      why: 'Terraform впізнає ресурс за адресою в state. Нова адреса для нього це новий ресурс, а стара це зайвий. Те саме робить <code>terraform state mv</code>, але він міняє state одразу й лише в одному місці. Блок <code>moved</code> проходить через code review, видно його в плані, і він спрацює в усіх середовищах, де застосують цей код.',
    },
    {
      id: 'drift', title: 'Хтось змінив руками', minutes: 8,
      text: [
        'Уночі був інцидент, і черговий правив інфраструктуру прямо в консолі. Нотатки лежать у <code>incident.md</code>.',
        '1. З’ясуй, що саме відрізняється від коду.',
        '2. Зміну, яку вирішили лишити, перенеси в код. Сервер при цьому не можна зупиняти чи змінювати.',
        '3. Зміну, яку лишати не можна, прибери через Terraform.',
        '4. Наступний <code>terraform plan</code> не показує змін.',
      ],
      world: () => world({
        'versions.tf': VERSIONS,
        'main.tf': `${VPC}\nresource "aws_security_group" "web" {\n  name        = "shop-web"\n  description = "Web access"\n  vpc_id      = aws_vpc.main.id\n\n  ingress {\n    description = "HTTPS"\n    from_port   = 443\n    to_port     = 443\n    protocol    = "tcp"\n    cidr_blocks = ["0.0.0.0/0"]\n  }\n}\n\nresource "aws_instance" "web" {\n  ami                    = "${AMI}"\n  instance_type          = "t3.small"\n  vpc_security_group_ids = [aws_security_group.web.id]\n\n  tags = {\n    Name = "web"\n  }\n}\n`,
        'incident.md': '# Інцидент, ніч на вівторок\n\n02:10  Сайт відповідає повільно, на web бракує пам’яті.\n02:25  Збільшив сервер web у консолі. Допомогло, лишаємо такий розмір.\n02:40  Відкрив SSH, щоб подивитися журнали. Закрити вранці!\n03:05  Усе стабільно.\n',
      }, {
        after(w) {
          all(w, 'aws_instance')[0].attrs.instance_type = 't3.large';
          all(w, 'aws_security_group')[0].attrs.ingress.push({ from_port: 22, to_port: 22, protocol: 'tcp', cidr_blocks: ['0.0.0.0/0'], security_groups: null, description: '' });
        },
      }),
      check(w) {
        const i = all(w, 'aws_instance'), g = all(w, 'aws_security_group')[0], calm = !did(w, 'update', 'aws_instance') && !did(w, 'delete', 'aws_instance'), ports = g ? g.attrs.ingress.map((r) => r.from_port) : [];
        const r = plan(w);
        const inCode = r.root?.memo['res.aws_instance.web']?.instance_type === 't3.large';
        return [
          [inCode, 'Новий розмір сервера записано в код'],
          [calm && i.length === 1 && i[0].attrs.instance_type === 't3.large' && inCode, 'Сервер увесь час лишався t3.large'],
          [!!g && !ports.includes(22) && ports.includes(443), 'SSH закрито, HTTPS відкрито'],
          [!r.error && !r.busy, 'plan не показує змін'],
        ];
      },
      hint: '<code>terraform plan -refresh-only</code> покаже, що змінилося поза Terraform. Звичайний <code>plan</code> хоче повернути все до коду, зокрема зменшити сервер. Тому спершу виправ код, а вже потім роби <code>apply</code>.',
      solution: 'cat incident.md\nterraform plan -refresh-only\nterraform plan\nsed -i \'s/t3.small/t3.large/\' main.tf\nterraform plan\nterraform apply\nyes\nterraform plan',
      why: 'Для звичайного плану правда це код: усе інше він пропонує повернути. Якби ти одразу зробив <code>apply</code>, сервер зменшився б посеред робочого дня. Після правки в коді план для сервера порожній, лишається тільки зайве правило SSH. Регулярний <code>plan</code> у CI ловить такі розбіжності раніше, ніж про них забудуть.',
    },
    {
      id: 'import', title: 'Взяти під контроль створене вручну', minutes: 10,
      text: [
        'Бакет <code>lab-invoices</code> із рахунками й групу безпеки <code>invoices-worker</code> колись створили в консолі. Їх треба передати Terraform. У бакеті живі дані, тож у хмарі нічого не має змінитися.',
        '1. Бакет: адреса <code>aws_s3_bucket.invoices</code>.',
        '2. Версіонування цього бакета: адреса <code>aws_s3_bucket_versioning.invoices</code>.',
        '3. Група безпеки: адреса <code>aws_security_group.worker</code>.',
        '4. Наступний <code>terraform plan</code> не показує змін.',
      ],
      world: () => world({ 'versions.tf': VERSIONS, 'main.tf': VPC }, {
        after(w) {
          const vpc = all(w, 'aws_vpc')[0].id;
          cloudCreate(w, 'aws_s3_bucket', { bucket: 'lab-invoices', force_destroy: false, tags: { Team: 'finance', Contains: 'invoices' } });
          w.cloud['aws_s3_bucket/lab-invoices'].objects = 1840;
          cloudCreate(w, 'aws_s3_bucket_versioning', { bucket: 'lab-invoices', versioning_configuration: [{ status: 'Enabled' }] });
          cloudCreate(w, 'aws_security_group', { name: 'default', description: 'default VPC security group', vpc_id: vpc, tags: null });
          cloudCreate(w, 'aws_security_group', { name: 'invoices-worker', description: 'Worker that renders invoices', vpc_id: vpc, tags: { Team: 'finance' }, ingress: [], egress: [{ from_port: 443, to_port: 443, protocol: 'tcp', cidr_blocks: ['0.0.0.0/0'], security_groups: null, description: 'S3 and APIs' }] });
        },
      }),
      check(w) {
        const R = res(w), g = all(w, 'aws_security_group').find((o) => o.attrs.name === 'invoices-worker'), calm = !w.events.length;
        const got = ['aws_s3_bucket.invoices', 'aws_s3_bucket_versioning.invoices', 'aws_security_group.worker'].every((a) => R[a]);
        return [
          [R['aws_s3_bucket.invoices']?.id === 'lab-invoices' && calm, 'Бакет lab-invoices у state, дані на місці'],
          [R['aws_s3_bucket_versioning.invoices']?.id === 'lab-invoices' && calm, 'Версіонування бакета у state'],
          [!!g && R['aws_security_group.worker']?.id === g.id && calm, 'Група invoices-worker у state'],
          [got && calm && clean(w), 'plan не показує змін, у хмарі нічого не змінено'],
        ];
      },
      hint: 'Для бакета й версіонування ID це назва бакета, для групи це <code>sg-…</code>: знайди його через <code>aws ec2 describe-security-groups</code>. Напиши блоки <code>import { to = … id = "…" }</code> і запусти <code>terraform plan -generate-config-out=generated.tf</code>: Terraform сам складе конфігурацію. Або напиши її вручну й порівнюй із планом, доки він не стане без змін.',
      solution: () => `aws s3api get-bucket-tagging --bucket lab-invoices\naws s3api get-bucket-versioning --bucket lab-invoices\naws ec2 describe-security-groups\nvim imports.tf\n# вміст imports.tf:\nimport {\n  to = aws_s3_bucket.invoices\n  id = "lab-invoices"\n}\n\nimport {\n  to = aws_s3_bucket_versioning.invoices\n  id = "lab-invoices"\n}\n\nimport {\n  to = aws_security_group.worker\n  id = "${workerId()}"\n}\n# далі\nterraform plan -generate-config-out=generated.tf\ncat generated.tf\nterraform apply\nyes\nterraform plan`,
      why: 'Import лише додає ресурс у state. Конфігурацію маєш ти, і доки вона не збігається з реальністю, план пропонує зміни. Рядок <code>1 to change</code> перед apply це сигнал дописати код, а не натиснути yes. Згенерований файл це чернетка: у справжньому проєкті замість <code>vpc-…</code> впиши посилання <code>aws_vpc.main.id</code>. Після apply блоки <code>import</code> можна видалити.',
    },
    {
      id: 'replace', title: 'План хоче видалити базу', minutes: 8,
      text: [
        'На рев’ю прийшла зміна «збільшити диск бази до 100 ГБ». Вона вже лежить у <code>database.tf</code>, але ще не застосована. База <code>shop-db</code> робоча, копій немає.',
        '1. Прочитай план і з’ясуй, що насправді станеться з базою.',
        '2. Доможися потрібного результату: диск 100 ГБ, база та сама.',
        '3. Захисти базу так, щоб Terraform відмовлявся від будь-якого плану, який її видаляє.',
        '4. Наступний <code>terraform plan</code> не показує змін.',
      ],
      world: () => {
        const db = (size, name) => `resource "aws_db_instance" "main" {\n  identifier                  = "shop-db"\n  engine                      = "postgres"\n  instance_class              = "db.t4g.medium"\n  allocated_storage           = ${size}\n  db_name                     = "${name}"\n  username                    = "shop"\n  manage_master_user_password = true\n  skip_final_snapshot         = true\n}\n`;
        return world({ 'versions.tf': VERSIONS, 'database.tf': db(100, 'shop_prod') }, { apply: { 'versions.tf': VERSIONS, 'database.tf': db(50, 'shop') } });
      },
      check(w) {
        const d = all(w, 'aws_db_instance'), safe = !did(w, 'delete', 'aws_db_instance') && d.length === 1 && d[0].attrs.db_name === 'shop';
        const kill = plan(w, { destroy: true });
        return [
          [safe && d[0].attrs.allocated_storage === 100, 'Диск бази 100 ГБ'],
          [safe && did(w, 'update', 'aws_db_instance'), 'База та сама, її не видаляли'],
          [kill.error?.title === 'Instance cannot be destroyed', 'Terraform відмовляється видаляти базу'],
          [safe && d[0].attrs.allocated_storage === 100 && clean(w), 'plan не показує змін'],
        ];
      },
      hint: 'Шукай у плані <code># forces replacement</code>: цей рядок називає аргумент, через який ресурс перестворюється. Диск збільшується на місці, а ім’я початкової бази змінити не можна. Захист це <code>lifecycle { prevent_destroy = true }</code> усередині ресурсу.',
      solution: 'terraform plan\nvim database.tf\n# вміст database.tf:\nresource "aws_db_instance" "main" {\n  identifier                  = "shop-db"\n  engine                      = "postgres"\n  instance_class              = "db.t4g.medium"\n  allocated_storage           = 100\n  db_name                     = "shop"\n  username                    = "shop"\n  manage_master_user_password = true\n  skip_final_snapshot         = true\n\n  lifecycle {\n    prevent_destroy = true\n  }\n}\n# далі\nterraform plan\nterraform apply\nyes\nterraform plan -destroy\nterraform plan',
      why: 'Знак <code>-/+</code> і підсумок <code>1 to add, 1 to destroy</code> означають: стару базу видалять разом із даними, а нова буде порожня. З <code>skip_final_snapshot = true</code> не лишилося б навіть знімка. <code>prevent_destroy</code> захищає лише від Terraform і лише доки блок є в коді. Для справжньої бази додай ще <code>deletion_protection</code> у самій хмарі та резервні копії.',
    },
    {
      id: 'foreach', title: 'Прибрати елемент із середини', minutes: 10,
      text: [
        'Три бакети з даними створено через <code>count</code> зі списку. Бакет <code>staging</code> порожній і більше не потрібен. Проста правка списку зсуне номери, і Terraform зачепить бакет <code>reports</code>.',
        '1. Перейди з <code>count</code> на <code>for_each</code>, щоб ключами були самі назви: <code>aws_s3_bucket.data["raw"]</code> і <code>aws_s3_bucket.data["reports"]</code>.',
        '2. Бакет <code>lab-data-staging</code> видали, решту двох не чіпай: у них дані.',
        '3. Наступний <code>terraform plan</code> не показує змін.',
      ],
      world: () => world({
        'versions.tf': VERSIONS,
        'data.tf': 'locals {\n  buckets = ["raw", "staging", "reports"]\n}\n\nresource "aws_s3_bucket" "data" {\n  count  = length(local.buckets)\n  bucket = "lab-data-${local.buckets[count.index]}"\n}\n',
      }, { after: (w) => { w.cloud['aws_s3_bucket/lab-data-raw'].objects = 9300; w.cloud['aws_s3_bucket/lab-data-reports'].objects = 412; } }),
      check(w) {
        const R = res(w), kept = ['raw', 'reports'].every((n) => w.cloud[`aws_s3_bucket/lab-data-${n}`]?.objects > 0), keys = ['raw', 'reports'].every((n) => R[`aws_s3_bucket.data["${n}"]`]?.id === `lab-data-${n}`);
        return [
          [kept && keys, 'raw і reports мають адреси з назвами'],
          [kept && keys && !did(w, 'create') && w.events.filter((e) => e.op === 'delete').length <= 1, 'Їхні дані на місці, бакети ті самі'],
          [!w.cloud['aws_s3_bucket/lab-data-staging'], 'Бакет lab-data-staging видалено'],
          [keys && Object.keys(R).length === 2 && clean(w), 'plan не показує змін'],
        ];
      },
      hint: '<code>for_each</code> не приймає список, його перетворюють через <code>toset(...)</code>, а назву дає <code>each.key</code>. Щоб старі екземпляри не перестворилися, опиши перехід: <code>moved { from = aws_s3_bucket.data[0] to = aws_s3_bucket.data["raw"] }</code>. Номери рахуй за старим списком.',
      solution: 'terraform state list\nvim data.tf\n# вміст data.tf:\nlocals {\n  buckets = ["raw", "reports"]\n}\n\nresource "aws_s3_bucket" "data" {\n  for_each = toset(local.buckets)\n  bucket   = "lab-data-${each.key}"\n}\n\nmoved {\n  from = aws_s3_bucket.data[0]\n  to   = aws_s3_bucket.data["raw"]\n}\n\nmoved {\n  from = aws_s3_bucket.data[2]\n  to   = aws_s3_bucket.data["reports"]\n}\n# далі\nterraform plan\nterraform apply\nyes\nterraform state list\nterraform plan',
      why: 'З <code>count</code> ресурс це номер у списку. Прибрав другий, і третій стає другим: для Terraform це інший бакет. З <code>for_each</code> ресурс має ім’я, і сусіди на нього не впливають. Правило просте: <code>count</code> для «нуль або один» і для однакових копій, <code>for_each</code> для всього, що має власну назву.',
    },
    {
      id: 'backend', title: 'Перенести state зі свого ноутбука', minutes: 7,
      text: [
        'State проєкту лежить у файлі <code>terraform.tfstate</code> на одному комп’ютері. До команди приєднується ще двоє людей.',
        '1. Перенеси state у бакет <code>lab-tfstate</code>, ключ <code>shop/terraform.tfstate</code>, регіон <code>eu-central-1</code>. Бакет уже існує.',
        '2. Увімкни блокування state засобами самого S3, без DynamoDB.',
        '3. Ресурси в хмарі не мають змінитися, а <code>terraform plan</code> не показує змін.',
      ],
      world: () => world({
        'versions.tf': VERSIONS,
        'main.tf': `${VPC}\nresource "aws_instance" "web" {\n  ami           = "${AMI}"\n  instance_type = "t3.small"\n}\n`,
      }, { after: (w) => { cloudCreate(w, 'aws_s3_bucket', { bucket: 'lab-tfstate', force_destroy: false, tags: null }); } }),
      check(w) {
        const key = 's3://lab-tfstate/shop/terraform.tfstate', moved = w.backend === key && Object.keys(w.states[key]?.resources || {}).length === 2;
        let lock = false;
        try { lock = new Module(w.files, '', '', null, null).backend?.attrs.use_lockfile?.v === true; } catch (e) { /* файли з помилкою */ }
        return [
          [moved, 'State лежить у s3://lab-tfstate/shop/terraform.tfstate'],
          [lock && w.backend === key, 'Блокування через use_lockfile увімкнено'],
          [moved && !w.events.length && clean(w), 'Хмару не змінено, plan порожній'],
        ];
      },
      hint: 'Блок <code>backend "s3" { … }</code> живе всередині <code>terraform { … }</code>. Йому потрібні <code>bucket</code>, <code>key</code> і <code>region</code>, а блокування вмикає <code>use_lockfile = true</code>. Після зміни backend запусти <code>terraform init</code>: він запитає, чи скопіювати наявний state.',
      solution: 'vim backend.tf\n# вміст backend.tf:\nterraform {\n  backend "s3" {\n    bucket       = "lab-tfstate"\n    key          = "shop/terraform.tfstate"\n    region       = "eu-central-1"\n    use_lockfile = true\n  }\n}\n# далі\nterraform plan\nterraform init\nyes\naws s3 ls s3://lab-tfstate\nterraform plan',
      why: 'State це пам’ять Terraform: без нього план захотів би створити все вдруге. Відповідь <code>no</code> під час init саме це й зробила б. Спільний backend дає всім одну правду, а блокування не дозволяє двом apply працювати одночасно. Раніше для цього брали таблицю DynamoDB, тепер цей спосіб застарілий. У справжньому бакеті для state ввімкни версіонування й обмеж доступ: у state бувають секрети.',
    },
    {
      id: 'lock', title: 'Замок, який ніхто не знімає', minutes: 9,
      text: [
        'Нічний запуск у CI обірвався. Відтоді будь-який <code>terraform plan</code> каже, що state заблоковано. Журнал запуску й список агентів лежать у теці <code>ci</code>.',
        '1. Переконайся, що той запуск справді вже не працює, і зніми замок.',
        '2. Доведи обірваний apply до кінця: бакет <code>lab-shop-exports</code> і його версіонування мають бути під керуванням Terraform.',
        '3. Бакет не видаляй: у ньому вже є файли.',
        '4. Наступний <code>terraform plan</code> не показує змін.',
      ],
      world: () => {
        const key = 's3://lab-tfstate/shop/terraform.tfstate', BACK = 'terraform {\n  backend "s3" {\n    bucket       = "lab-tfstate"\n    key          = "shop/terraform.tfstate"\n    region       = "eu-central-1"\n    use_lockfile = true\n  }\n}\n';
        const ID = '3f1c9a52-7b0e-4d86-a1f4-60c2de98b715';
        return world({
          'versions.tf': VERSIONS, 'backend.tf': BACK, 'main.tf': VPC,
          'exports.tf': 'resource "aws_s3_bucket" "exports" {\n  bucket = "lab-shop-exports"\n}\n\nresource "aws_s3_bucket_versioning" "exports" {\n  bucket = aws_s3_bucket.exports.id\n\n  versioning_configuration {\n    status = "Enabled"\n  }\n}\n',
          'ci/job-4821.log': `02:14:07 runner-7: terraform apply -auto-approve\n02:14:09 Acquiring state lock. ID ${ID}\n02:14:15 Plan: 2 to add, 0 to change, 0 to destroy.\n02:14:16 aws_s3_bucket.exports: Creating...\n02:14:18 aws_s3_bucket.exports: Creation complete after 2s [id=lab-shop-exports]\n02:14:18 ERROR: lost connection to runner-7\n02:44:18 job 4821 failed: runner did not respond for 30m\n`,
          'ci/runners.txt': 'NAME       STATUS    LAST SEEN   JOB\nrunner-5   idle      now         -\nrunner-6   running   now         4830 (docs, terraform не запускає)\nrunner-7   removed   02:14:18    -\n',
        }, {
          apply: { 'versions.tf': VERSIONS, 'backend.tf': BACK, 'main.tf': VPC },
          before: (w) => { cloudCreate(w, 'aws_s3_bucket', { bucket: 'lab-tfstate', force_destroy: false, tags: null }); },
          after(w) {
            cloudCreate(w, 'aws_s3_bucket', { bucket: 'lab-shop-exports', force_destroy: false, tags: null });
            w.cloud['aws_s3_bucket/lab-shop-exports'].objects = 37;
            w.locks[key] = { ID, Path: 'lab-tfstate/shop/terraform.tfstate', Operation: 'OperationTypeApply', Who: 'ci@runner-7', Created: '02:14:09 UTC' };
          },
        });
      },
      check(w) {
        const R = res(w), b = w.cloud['aws_s3_bucket/lab-shop-exports'], safe = b?.objects > 0 && !did(w, 'delete');
        return [
          [!w.locks[w.backend], 'Замок знято'],
          [safe && R['aws_s3_bucket.exports']?.id === 'lab-shop-exports', 'Бакет у state, файли на місці'],
          [w.cloud['aws_s3_bucket_versioning/lab-shop-exports']?.attrs.versioning_configuration[0].status === 'Enabled' && !!R['aws_s3_bucket_versioning.exports'], 'Версіонування ввімкнено через Terraform'],
          [safe && !w.locks[w.backend] && clean(w), 'plan не показує змін'],
        ];
      },
      hint: 'ID замка є в повідомленні про помилку, його приймає <code>terraform force-unlock</code>. Порівняй журнал зі state: бакет створено о 02:14:18, але зв’язок обірвався раніше, ніж це записали. Тому apply спробує створити його вдруге. Такий ресурс треба імпортувати.',
      solution: 'terraform plan\ncat ci/job-4821.log\ncat ci/runners.txt\nterraform force-unlock 3f1c9a52-7b0e-4d86-a1f4-60c2de98b715\nyes\nterraform state list\nterraform plan\nterraform import aws_s3_bucket.exports lab-shop-exports\nterraform plan\nterraform apply\nyes\nterraform plan',
      why: 'Замок це захист, а не перешкода. Якщо зняти його, доки чужий apply триває, обидва писатимуть у state, і хтось із них зіпсує його. Тому спершу доказ, що власник мертвий, і лише потім <code>force-unlock</code>. Прапорець <code>-lock=false</code> замок не знімає, а просто ігнорує. Після обірваного apply завжди порівнюй state з хмарою: останній створений ресурс міг туди не потрапити.',
    },
  ];
  const { INFRA_TASKS: T } = window;
  function workerId() { return all(T.find((t) => t.id === 'import').world(), 'aws_security_group').find((o) => o.attrs.name === 'invoices-worker').id; }
  T.forEach((t) => { if (typeof t.solution === 'function') t.solution = t.solution(); });
})();
