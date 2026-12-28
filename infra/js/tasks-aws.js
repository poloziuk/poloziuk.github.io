/* Завдання з AWS. Формат як у tasks.js. Перевіряється, що вийшло в хмарі: чи доходить трафік, що дозволяють політики, де дані. */
(function () {
  const A = window.AWS, { id, tag, inbound, instance, database, bucket, user, role, policy, connect, nic, egress, s3Allowed, roleOn } = A;
  const by = (list, name) => list.find((x) => tag(x, 'Name') === name);
  const subnet = (a, n) => by(a.Subnets, n);
  const S = (n) => id('subnet', n), SG = (n) => id('sg', n), RT = (n) => id('rtb', n);
  const doc = (x) => `${JSON.stringify({ Version: '2012-10-17', Statement: x }, null, 2)}\n`;
  const at = (a, name, ip = '10.30.11.200') => ({ SubnetId: subnet(a, name).SubnetId, PrivateIpAddress: ip, SecurityGroups: [{ GroupId: SG('app') }] });
  const ADMIN = 'arn:aws:iam::aws:policy/AdministratorAccess';

  // ---------- політики для розв’язків ----------
  const REPORTS = [
    { Sid: 'ListDaily', Effect: 'Allow', Action: 's3:ListBucket', Resource: 'arn:aws:s3:::lab-reports', Condition: { StringLike: { 's3:prefix': 'daily/*' } } },
    { Sid: 'ReadDaily', Effect: 'Allow', Action: 's3:GetObject', Resource: 'arn:aws:s3:::lab-reports/daily/*' },
    { Sid: 'WriteSummary', Effect: 'Allow', Action: 's3:PutObject', Resource: 'arn:aws:s3:::lab-reports/summary/*' },
  ];
  const TRUST = [{ Effect: 'Allow', Principal: { Service: 'ec2.amazonaws.com' }, Action: 'sts:AssumeRole' }];
  const PARTNER = 'arn:aws:iam::444455556666:role/accounting';
  const EXPORT = [{ Sid: 'PartnerReadsExport', Effect: 'Allow', Principal: { AWS: PARTNER }, Action: 's3:GetObject', Resource: 'arn:aws:s3:::lab-invoices/export/*' }];

  // ---------- журнал для завдання про інцидент ----------
  const ev = (time, name, source, who, key, ip, req, res = []) => {
    const EventId = id('ev', time + name).slice(3);
    const _region = source === 'iam' ? 'us-east-1' : A.REGION; // IAM глобальний, його події CloudTrail показує в us-east-1
    return { _region, EventId, EventName: name, ReadOnly: String(/^(List|Get|Describe)/.test(name)), AccessKeyId: key, EventTime: `2026-12-14T${time}+00:00`, EventSource: `${source}.amazonaws.com`, Username: who, Resources: res.map(([ResourceType, ResourceName]) => ({ ResourceType, ResourceName })), CloudTrailEvent: JSON.stringify({ eventTime: `2026-12-14T${time}Z`, eventName: name, userIdentity: { type: 'IAMUser', userName: who, accessKeyId: key }, sourceIPAddress: ip, awsRegion: _region, requestParameters: req }) };
  };
  const LEAKED = 'AKIAEXAMPLEBOT1', CURRENT = 'AKIAEXAMPLEBOT2', DROP = Date.parse('2026-12-14T09:41:52Z');

  window.INFRA_TASKS.push(
    {
      id: 'aws-route', title: 'Приватні сервери без інтернету', minutes: 10,
      text: [
        'Сервер <code>worker</code> стоїть у приватній підмережі й не може завантажити оновлення: будь-який запит назовні завершується таймаутом. Учора хтось «прибирав зайве» в мережі. Адреси 10.30.11.0/24 і 10.30.12.0/24 це приватні підмережі, 10.30.1.0/24 і 10.30.2.0/24 публічні.',
        '1. З’ясуй, куди веде маршрут за замовчуванням із приватних підмереж.',
        '2. Поверни серверам в обох приватних підмережах вихід в інтернет через NAT gateway.',
        '3. З інтернету приватні сервери мають лишитися недосяжними.',
      ],
      world: () => A.world({ 'NETWORK.md': '# Мережа shop, 10.30.0.0/16\n\npublic-a   10.30.1.0/24    eu-central-1a\npublic-b   10.30.2.0/24    eu-central-1b\nprivate-a  10.30.11.0/24   eu-central-1a\nprivate-b  10.30.12.0/24   eu-central-1b\n\nСесії на сервери відкриваємо через SSM, для нього є окремі точки доступу.\n' }, (a) => {
        a.NatGateways = []; a.Addresses = [];
        Object.assign(by(a.RouteTables, 'private').Routes[1], { NatGatewayId: id('nat', 'old'), State: 'blackhole' });
        ['ssm', 'ssmmessages', 'ec2messages'].forEach((s) => a.VpcEndpoints.push({ VpcEndpointId: id('vpce', s), VpcEndpointType: 'Interface', VpcId: a.Vpcs[0].VpcId, ServiceName: `com.amazonaws.eu-central-1.${s}`, State: 'available', RouteTableIds: [], SubnetIds: [S('private-a'), S('private-b')], Tags: [] }));
        instance(a, 'worker', 'private-a', '10.30.11.24');
      }),
      check({ aws: a }) {
        const out = ['private-a', 'private-b'].map((n) => egress(a, at(a, n))), closed = ['private-a', 'private-b'].every((n) => !A.tableOf(a, S(n)).Routes.some((r) => (r.GatewayId || '').startsWith('igw-')));
        return [
          [out[0] && a.Instances[0].State.Name === 'running', 'Сервер worker виходить в інтернет'],
          [out[1], 'Підмережа private-b теж має вихід'],
          [(out[0] || out[1]) && closed, 'Приватні підмережі не мають маршруту на інтернет-шлюз'],
        ];
      },
      hint: 'Подивись <code>aws ec2 describe-route-tables</code>: стан <code>blackhole</code> означає, що цілі маршруту вже немає. Новому NAT gateway потрібні публічна підмережа й Elastic IP. Маршрут уже існує, тому його замінюють через <code>replace-route</code>, а не створюють.',
      solution: `aws ec2 describe-route-tables --query 'RouteTables[].{name: Tags[0].Value, id: RouteTableId, routes: Routes[].[DestinationCidrBlock, State, NatGatewayId || GatewayId]}'
EIP=$(aws ec2 allocate-address --domain vpc --query AllocationId --output text)
NAT=$(aws ec2 create-nat-gateway --subnet-id ${S('public-a')} --allocation-id $EIP --query NatGateway.NatGatewayId --output text)
aws ec2 wait nat-gateway-available --nat-gateway-ids $NAT
aws ec2 replace-route --route-table-id ${RT('private')} --destination-cidr-block 0.0.0.0/0 --nat-gateway-id $NAT
# перевірка із самого сервера
aws ssm start-session --target ${id('i', 'worker')}
curl -I https://example.com
exit`,
      why: 'Підмережу робить публічною маршрут на інтернет-шлюз, а не назва. NAT gateway стоїть у публічній підмережі й сам виходить через цей шлюз, тому в приватній він нікого не випустить. Маршрут на видалений NAT не зникає, а стає <code>blackhole</code>: пакети мовчки губляться, і видно лише таймаут. Один NAT в одній зоні це ще й спільна точка відмови: якщо зона впаде, без виходу лишаться обидві підмережі. Для prod беруть NAT у кожній зоні або регіональний NAT gateway.',
    },
    {
      id: 'aws-sg', title: 'Застосунок не бачить базу', minutes: 8,
      text: [
        'Застосунок переїхав у нові підмережі, і з’єднання з базою <code>shop-db</code> завершується таймаутом. Сервери мають групу безпеки <code>app</code>, база має групу <code>db</code>.',
        '1. Знайди, чому трафік не доходить до порту 5432.',
        '2. Дозволь доступ до бази серверам із групою <code>app</code>. Автомасштабування додає сервери з новими адресами, вони мають працювати без змін у правилах.',
        '3. Прибери з групи <code>db</code> решту дозволів: вони застарілі.',
      ],
      world: () => A.world({}, (a) => {
        const db = by(a.SecurityGroups, 'db');
        db.IpPermissions = [A.perm({ IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432, IpRanges: [{ CidrIp: '10.30.9.0/24', Description: 'app servers' }, { CidrIp: '10.30.1.0/24', Description: 'temp, debug from bastion' }] })];
        instance(a, 'app-1', 'private-a', '10.30.11.24'); instance(a, 'app-2', 'private-b', '10.30.12.31');
        instance(a, 'bastion', 'public-a', '10.30.1.15', { groups: ['default'], publicIp: '203.0.113.21' });
        database(a, 'shop-db');
      }),
      check({ aws: a }) {
        const d = a.Dbs[0], to = A.dbNic(d), app = a.Instances.filter((i) => /^app/.test(tag(i, 'Name'))), ok = app.every((i) => connect(a, nic(i), to, 5432));
        return [
          [ok && app[0].SecurityGroups.some((g) => g.GroupId === SG('app')), 'app-1 і app-2 з’єднуються з базою'],
          [ok && connect(a, { ip: '10.30.12.177', sgs: [SG('app')] }, to, 5432), 'Новий сервер із групою app теж матиме доступ'],
          [ok && !['10.30.9.4', '10.30.1.15', '10.30.11.99', '10.30.12.99', '8.8.8.8'].some((ip) => connect(a, { ip, sgs: [SG('default')] }, to, 5432)), 'Решті доступ до бази закрито'],
        ];
      },
      hint: 'Порівняй адреси серверів із <code>IpRanges</code> у групі <code>db</code>. Джерелом правила може бути не лише діапазон адрес, а й інша група: <code>--source-group</code>.',
      solution: `aws ec2 describe-instances --query 'Reservations[].Instances[].[Tags[0].Value, PrivateIpAddress, SecurityGroups[0].GroupName]' --output table
aws ec2 describe-security-group-rules --filters Name=group-id,Values=${SG('db')} --query 'SecurityGroupRules[?!IsEgress].[SecurityGroupRuleId, CidrIpv4, Description]' --output table
aws ec2 authorize-security-group-ingress --group-id ${SG('db')} --protocol tcp --port 5432 --source-group ${SG('app')}
aws ec2 revoke-security-group-ingress --group-id ${SG('db')} --protocol tcp --port 5432 --cidr 10.30.9.0/24
aws ec2 revoke-security-group-ingress --group-id ${SG('db')} --protocol tcp --port 5432 --cidr 10.30.1.0/24
# перевірка із сервера
aws ssm start-session --target ${id('i', 'app-1')}
nc -zv shop-db.c9xk2example.eu-central-1.rds.amazonaws.com 5432
exit`,
      why: 'Група безпеки мовчки відкидає зайві пакети, тому на боці клієнта таймаут. <code>Connection refused</code> означав би, що пакет дійшов, але порт ніхто не слухає. Посилання на групу краще за діапазон: воно описує, хто саме має доступ, і не ламається, коли змінюються адреси. Правила для відповіді не потрібні, бо групи пам’ятають з’єднання.',
    },
    {
      id: 'aws-policy', title: 'Роль, якій дозволено все', minutes: 11,
      text: [
        'Сервер <code>reports</code> щоранку читає звіти й записує підсумок. Його роль <code>report-builder</code> має власну політику <code>report-builder-s3</code>, а в ній <code>s3:*</code> на всі бакети. Аудит просить звузити права.',
        'Ролі потрібно лише це, усе в бакеті <code>lab-reports</code>:',
        '1. Бачити перелік об’єктів із префіксом <code>daily/</code>, але не решту бакета.',
        '2. Читати об’єкти з <code>daily/</code>.',
        '3. Записувати об’єкти в <code>summary/</code>.',
        'Чернетка чинної політики лежить у <code>policy.json</code>. Після змін робота сервера не має зламатися.',
      ],
      world: () => A.world({ 'policy.json': doc([{ Effect: 'Allow', Action: 's3:*', Resource: '*' }]) }, (a) => {
        const p = policy('report-builder-s3', { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 's3:*', Resource: '*' }] }, '2026-02-10T09:00:00+00:00');
        a.Policies.push(p);
        a.Roles.push(role('report-builder', 'ec2.amazonaws.com', [A.SSM, p.Arn]));
        a.Profiles.push(A.profile('report-builder'));
        a.Buckets.push(bucket('lab-reports', { 'daily/2026-12-12.csv': 18230, 'daily/2026-12-13.csv': 18944, 'payroll/2026-11.csv': 5210, 'summary/2026-12-12.json': 812 }), bucket('lab-invoices', { 'raw/1001.pdf': 90211 }));
        instance(a, 'reports', 'private-a', '10.30.11.40', { profile: 'report-builder' });
      }),
      check({ aws: a }) {
        const r = roleOn(a, a.Instances[0]), can = (act, b, k) => !!r && s3Allowed(a, r, `s3:${act}`, b, k), R = 'lab-reports';
        const list = can('ListBucket', R, 'daily/'), read = can('GetObject', R, 'daily/2026-12-13.csv') && can('GetObject', R, 'daily/2027-01-02.csv'), put = can('PutObject', R, 'summary/2026-12-13.json'), works = list && read && put;
        const extra = [['GetObject', R, 'payroll/2026-11.csv'], ['GetObject', 'lab-invoices', 'raw/1001.pdf'], ['PutObject', R, 'daily/2026-12-13.csv'], ['PutObject', R, 'payroll/x'], ['DeleteObject', R, 'daily/2026-12-13.csv'], ['DeleteObject', R, 'summary/2026-12-12.json'], ['PutObject', 'lab-invoices', 'summary/x']].some((x) => can(...x)) || ['PutBucketPolicy', 'DeleteBucket'].some((x) => can(x, R));
        const wide = ['', 'payroll/'].some((k) => can('ListBucket', R, k)) || can('ListBucket', 'lab-invoices', '');
        return [
          [works && !extra, 'Читання й запис лише там, де треба'],
          [list && !wide, 'Перелік об’єктів лише для daily/'],
          [works && !extra && !wide, 'Щоденна робота сервера не зламалася'],
        ];
      },
      hint: '<code>s3:ListBucket</code> це дія над бакетом, її ресурс <code>arn:aws:s3:::lab-reports</code> без скісної риски. <code>GetObject</code> і <code>PutObject</code> це дії над об’єктами, їхній ресурс закінчується на <code>/daily/*</code> чи <code>/summary/*</code>. Перелік обмежують умовою на <code>s3:prefix</code>. Нову версію створює <code>aws iam create-policy-version … --set-as-default</code>.',
      solution: `aws iam list-attached-role-policies --role-name report-builder
vim policy.json
# вміст policy.json:
${doc(REPORTS).trimEnd()}
# далі
aws iam create-policy-version --policy-arn arn:aws:iam::111122223333:policy/report-builder-s3 --policy-document file://policy.json --set-as-default
aws iam simulate-principal-policy --policy-source-arn arn:aws:iam::111122223333:role/report-builder --action-names s3:GetObject s3:DeleteObject --resource-arns arn:aws:s3:::lab-reports/daily/2026-12-13.csv --query 'EvaluationResults[].[EvalActionName, EvalDecision]' --output table
# перевірка від імені ролі
aws ssm start-session --target ${id('i', 'reports')}
aws s3 ls s3://lab-reports/daily/
aws s3 cp s3://lab-reports/payroll/2026-11.csv .
exit`,
      why: 'Усе, що не дозволено, заборонено, тож достатньо перелічити потрібне. Найчастіша помилка це один ресурс <code>lab-reports/*</code> для всіх дій: тоді <code>ListBucket</code> не працює, бо стосується самого бакета. Керована політика зберігає до п’яти версій, і повернути попередню можна однією командою <code>set-default-policy-version</code>.',
    },
    {
      id: 'aws-role', title: 'Роль замість вічного ключа', minutes: 11,
      text: [
        'Застосунок на сервері <code>shop</code> завантажує файли в бакет <code>lab-uploads</code> з ключем користувача <code>shop-app</code>, який не міняли два роки. Нова версія ключів уже не читає: вона бере доступ із ролі сервера. Роль <code>shop-uploader</code> хтось підготував, але до кінця справу не довів.',
        '1. Зроби так, щоб сервер <code>shop</code> отримав роль <code>shop-uploader</code> і міг записувати в <code>lab-uploads</code>.',
        '2. Коли роль запрацює, вимкни або видали всі ключі користувача <code>shop-app</code>.',
        '3. Ключ користувача <code>ci-deploy</code> не чіпай: ним користується CI.',
      ],
      world: () => A.world({}, (a) => {
        a.Roles.push(role('shop-uploader', 'lambda.amazonaws.com', [A.SSM], { uploads: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 's3:PutObject', Resource: 'arn:aws:s3:::lab-uploads/*' }] } }));
        const put = { uploads: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 's3:PutObject', Resource: 'arn:aws:s3:::lab-uploads/*' }] } };
        a.Users.push(user('shop-app', [
          { AccessKeyId: 'AKIAEXAMPLESHOP1', Status: 'Active', CreateDate: '2023-05-11T10:00:00+00:00', _last: { LastUsedDate: '2024-12-02T08:11:00+00:00', ServiceName: 's3', Region: A.REGION } },
          { AccessKeyId: 'AKIAEXAMPLESHOP2', Status: 'Active', CreateDate: '2024-12-02T08:00:00+00:00', _last: { LastUsedDate: '2026-12-14T10:12:00+00:00', ServiceName: 's3', Region: A.REGION } },
        ], [], put), user('ci-deploy', [{ AccessKeyId: 'AKIAEXAMPLECI1', Status: 'Active', CreateDate: '2026-11-03T12:00:00+00:00', _last: { LastUsedDate: '2026-12-14T09:58:00+00:00', ServiceName: 'ec2', Region: A.REGION } }], ['arn:aws:iam::aws:policy/ReadOnlyAccess']));
        a.Buckets.push(bucket('lab-uploads', { 'photos/1.jpg': 220100 }));
        instance(a, 'shop', 'private-a', '10.30.11.24', { profile: null });
      }),
      check({ aws: a }) {
        const r = roleOn(a, a.Instances[0]), ok = r?.RoleName === 'shop-uploader' && s3Allowed(a, r, 's3:PutObject', 'lab-uploads', 'photos/2.jpg'), keys = (n) => (a.Users.find((u) => u.UserName === n)?._keys || []).filter((k) => k.Status === 'Active').length;
        return [
          [ok, 'Сервер shop працює з роллю shop-uploader'],
          [ok && !A.can(a, r, 's3:DeleteObject', 'arn:aws:s3:::lab-uploads/photos/1.jpg') && !A.can(a, r, 's3:PutObject', 'arn:aws:s3:::other/x'), 'Роль не отримала зайвих прав'],
          [ok && !keys('shop-app'), 'Ключі shop-app більше не діють'],
          [ok && keys('ci-deploy') === 1, 'Ключ CI працює, як і раніше'],
        ];
      },
      hint: 'Сервер отримує роль через <b>instance profile</b>: створи його, додай у нього роль, прив’яжи до сервера. І подивись <code>aws iam get-role</code>: політика довіри каже, <b>хто</b> може взяти роль. Зараз це не EC2.',
      solution: `aws iam get-role --role-name shop-uploader --query Role.AssumeRolePolicyDocument
vim trust.json
# вміст trust.json:
${doc(TRUST).trimEnd()}
# далі
aws iam update-assume-role-policy --role-name shop-uploader --policy-document file://trust.json
aws iam create-instance-profile --instance-profile-name shop-uploader
aws iam add-role-to-instance-profile --instance-profile-name shop-uploader --role-name shop-uploader
aws ec2 associate-iam-instance-profile --instance-id ${id('i', 'shop')} --iam-instance-profile Name=shop-uploader
# перевірка: роль працює
aws ssm start-session --target ${id('i', 'shop')}
aws sts get-caller-identity
aws s3 cp test.txt s3://lab-uploads/test.txt
exit
# тепер ключі
aws iam list-access-keys --user-name shop-app
aws iam update-access-key --user-name shop-app --access-key-id AKIAEXAMPLESHOP1 --status Inactive
aws iam update-access-key --user-name shop-app --access-key-id AKIAEXAMPLESHOP2 --status Inactive`,
      why: 'У ролі дві різні політики: політика довіри каже, хто може її взяти, а політики дозволів кажуть, що вона може. Роль видає тимчасові ключі, які самі оновлюються, тож витік старого значення мало що дає. Порядок важливий: спершу переконайся, що нове працює, потім вимикай старе. <code>Inactive</code> краще за негайне видалення: якщо щось зламається, ключ можна ввімкнути назад, а видалити його через тиждень.',
    },
    {
      id: 'aws-alb', title: 'Сервери перестворюються щокілька хвилин', minutes: 11,
      text: [
        'Група автомасштабування <code>shop</code> раз у раз видаляє сервер і піднімає новий, хоча застосунок працює. До того ж уся група стоїть в одній зоні.',
        '1. Знайди, чому балансувальник вважає здоровий сервер хворим, і виправ причину. Опис застосунку лежить у <code>shop/README.md</code>.',
        '2. Перевірку справності з боку балансувальника (<code>ELB</code>) у групі лиши ввімкненою.',
        '3. Розмісти групу в обох приватних підмережах, щонайменше два сервери.',
      ],
      world: () => A.world({ 'shop/README.md': '# shop\n\nСлухає порт 8080.\n\nGET /         302, веде на /login\nGET /login    200, сторінка входу\nGET /healthz  200, якщо сервер готовий приймати запити\n' }, (a) => {
        const lb = `arn:aws:elasticloadbalancing:eu-central-1:${A.ACCOUNT}:loadbalancer/app/shop/${A.hash('lb', 16)}`, tg = `arn:aws:elasticloadbalancing:eu-central-1:${A.ACCOUNT}:targetgroup/shop/${A.hash('tg', 16)}`;
        const i = instance(a, 'shop', 'private-a', '10.30.11.24'), v = a.Vpcs[0].VpcId;
        a.LoadBalancers.push({ LoadBalancerArn: lb, LoadBalancerName: 'shop', DNSName: 'shop-1234.eu-central-1.elb.amazonaws.com', Scheme: 'internet-facing', Type: 'application', VpcId: v, State: { Code: 'active' }, SecurityGroups: [SG('alb')], AvailabilityZones: ['a', 'b'].map((z) => ({ ZoneName: `eu-central-1${z}`, SubnetId: S(`public-${z}`) })) });
        a.Listeners.push({ ListenerArn: `${lb.replace('loadbalancer', 'listener')}/443`, LoadBalancerArn: lb, Port: 443, Protocol: 'HTTPS', DefaultActions: [{ Type: 'forward', TargetGroupArn: tg }] });
        a.TargetGroups.push({ TargetGroupArn: tg, TargetGroupName: 'shop', Protocol: 'HTTP', Port: 8080, VpcId: v, HealthCheckProtocol: 'HTTP', HealthCheckPort: 'traffic-port', HealthCheckEnabled: true, HealthCheckPath: '/', HealthCheckIntervalSeconds: 30, HealthCheckTimeoutSeconds: 5, HealthyThresholdCount: 5, UnhealthyThresholdCount: 2, Matcher: { HttpCode: '200' }, TargetType: 'instance', LoadBalancerArns: [lb], _targets: [{ Id: i.InstanceId, Port: 8080 }] });
        a.Asgs.push({ AutoScalingGroupName: 'shop', LaunchTemplate: { LaunchTemplateName: 'shop', Version: '7' }, MinSize: 1, MaxSize: 4, DesiredCapacity: 1, AvailabilityZones: ['eu-central-1a'], VPCZoneIdentifier: S('private-a'), TargetGroupARNs: [tg], HealthCheckType: 'ELB', HealthCheckGracePeriod: 120, Instances: [{ InstanceId: i.InstanceId, AvailabilityZone: 'eu-central-1a', LifecycleState: 'InService', HealthStatus: 'Healthy', InstanceType: 't3.small', ProtectedFromScaleIn: false }], _template: { ...i, Tags: A.Name('shop') } });
        ['10:12', '10:05', '09:58'].forEach((t, n) => a.Activities.push({ ActivityId: A.hash(`old${n}`, 32), AutoScalingGroupName: 'shop', Description: `Terminating EC2 instance: ${id('i', `gone${n}`)}`, Cause: `At 2026-12-14T${t}:00Z an instance was taken out of service in response to an ELB system health check failure.`, StartTime: `2026-12-14T${t}:00+00:00`, StatusCode: 'Successful', Progress: 100 }));
      }),
      check({ aws: a }) {
        const g = a.Asgs[0], t = a.TargetGroups[0], fine = t._targets.length > 0 && t._targets.every((x) => A.health(a, t, x).State === 'healthy') && ['/healthz', '/login'].includes(t.HealthCheckPath);
        const subs = g.VPCZoneIdentifier.split(','), zones = new Set(g.Instances.map((x) => x.AvailabilityZone));
        return [
          [fine, 'Балансувальник бачить усі сервери справними'],
          [fine && g.HealthCheckType === 'ELB', 'Група зважає на перевірку балансувальника'],
          [[S('private-a'), S('private-b')].every((x) => subs.includes(x)) && subs.length === 2 && g.MinSize >= 2 && zones.size === 2, 'Щонайменше два сервери у двох зонах, усі в приватних підмережах'],
        ];
      },
      hint: 'Причину назве <code>aws elbv2 describe-target-health</code>: там є код відповіді, який отримав балансувальник. Порівняй <code>HealthCheckPath</code> і <code>Matcher</code> з описом застосунку. Підмережі групи задає <code>--vpc-zone-identifier</code>, через кому.',
      solution: `aws autoscaling describe-scaling-activities --auto-scaling-group-name shop --query 'Activities[].Cause'
TG=$(aws elbv2 describe-target-groups --names shop --query 'TargetGroups[0].TargetGroupArn' --output text)
aws elbv2 describe-target-health --target-group-arn $TG --query 'TargetHealthDescriptions[].TargetHealth'
cat shop/README.md
aws elbv2 modify-target-group --target-group-arn $TG --health-check-path /healthz
aws autoscaling update-auto-scaling-group --auto-scaling-group-name shop --vpc-zone-identifier "${S('private-a')},${S('private-b')}" --min-size 2 --desired-capacity 2
aws elbv2 describe-target-health --target-group-arn $TG --query 'TargetHealthDescriptions[].[Target.Id, TargetHealth.State]' --output table`,
      why: 'Застосунок відповідав 302, а балансувальник чекав 200, тож група щоразу видаляла справний сервер. Перемкнути групу на перевірку <code>EC2</code> означало б сховати симптом: тоді вона не помітить застосунок, який завис. Дозволити код 302 теж гірше: переспрямування не доводить, що сервер готовий. Окремий <code>/healthz</code> каже саме це. Не став у таку перевірку запит до бази, бо збій бази тоді знесе всі сервери одразу.',
    },
    {
      id: 'aws-public', title: 'Рахунки, відкриті всьому світу', minutes: 9,
      text: [
        'Сканер безпеки повідомив: файли в бакеті <code>lab-invoices</code> може завантажити будь-хто. Колись так «швидко дали доступ» партнеру, і він досі щодня забирає файли з <code>export/</code>.',
        `1. Партнер працює з ролі <code>${PARTNER}</code>. Лиши йому читання об’єктів у <code>export/</code> і нічого більше.`,
        '2. Закрий бакет для всіх інших.',
        '3. Увімкни всі чотири налаштування Block Public Access, щоб помилка не повторилася.',
      ],
      world: () => A.world({}, (a) => {
        a.Buckets.push(bucket('lab-invoices', { 'export/2026-11.csv': 44120, 'export/2026-12.csv': 20110, 'raw/1001.pdf': 90211, 'raw/1002.pdf': 88120 }, { _pab: { BlockPublicAcls: false, IgnorePublicAcls: false, BlockPublicPolicy: false, RestrictPublicBuckets: false }, _policy: { Version: '2012-10-17', Statement: [{ Sid: 'QuickAccess', Effect: 'Allow', Principal: '*', Action: 's3:GetObject', Resource: 'arn:aws:s3:::lab-invoices/*' }] } }), bucket('lab-uploads', {}));
      }),
      check({ aws: a }) {
        const b = a.Buckets[0], p = { arn: PARTNER, account: '444455556666' }, anon = { arn: '', account: '' }, other = { arn: 'arn:aws:iam::999900001111:role/x', account: '999900001111' }, sib = { arn: 'arn:aws:iam::444455556666:user/intern', account: '444455556666' };
        const can = (w, act, k) => s3Allowed(a, w, `s3:${act}`, 'lab-invoices', k), closed = ![anon, other, sib].some((w) => can(w, 'GetObject', 'export/2026-12.csv') || can(w, 'GetObject', 'raw/1001.pdf') || can(w, 'ListBucket', ''));
        const partner = can(p, 'GetObject', 'export/2026-12.csv');
        return [
          [closed, 'Стороннім файли недоступні'],
          [closed && partner, 'Партнер читає export/'],
          [partner && !can(p, 'GetObject', 'raw/1001.pdf') && !can(p, 'PutObject', 'export/x') && !can(p, 'DeleteObject', 'export/2026-12.csv'), 'Більше нічого партнеру не дозволено'],
          [!!b._pab && Object.values(b._pab).every(Boolean), 'Block Public Access увімкнено повністю'],
        ];
      },
      hint: 'Спершу заміни політику, потім увімкни блокування. Якщо зробити навпаки, партнер на цей час утратить доступ: <code>RestrictPublicBuckets</code> відрізає чужі акаунти, доки політика публічна. Конкретного партнера вказують через <code>"Principal": {"AWS": "arn:…"}</code>.',
      solution: `aws s3api get-bucket-policy --bucket lab-invoices --query Policy --output text
aws s3api get-public-access-block --bucket lab-invoices
vim policy.json
# вміст policy.json:
${doc(EXPORT).trimEnd()}
# далі
aws s3api put-bucket-policy --bucket lab-invoices --policy file://policy.json
aws s3api get-bucket-policy-status --bucket lab-invoices
aws s3api put-public-access-block --bucket lab-invoices --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true`,
      why: '<code>"Principal": "*"</code> це кожна людина в інтернеті, з акаунтом AWS чи без нього. Для доступу з чужого акаунту потрібні дві згоди: політика твого бакета й політика ролі на боці партнера. Block Public Access діє поверх політик: навіть якщо хтось знову впише зірочку, AWS її не прийме. Нові бакети мають його від початку, старі часто ні. У справжньому інциденті ще подивись журнали доступу: хто встиг щось завантажити.',
    },
    {
      id: 'aws-restore', title: 'Таблицю видалено, повернути дані', minutes: 12,
      text: [
        'Міграція випадково видалила таблицю <code>orders</code> у базі <code>shop-db</code>. Час є в <code>migration.log</code>, автоматичні резервні копії ввімкнено.',
        '1. Віднови базу на момент якнайближче до збою, але до нього. Втратити можна не більше п’яти хвилин даних.',
        '2. Застосунок звертається за адресою <code>shop-db</code>, тож відновлена база має отримати саме цю назву. Група безпеки <code>db</code> і захист від видалення мають бути, як у старої.',
        '3. Стару базу не видаляй: перейменуй її на <code>shop-db-old</code>. У ній лишилися дані, записані після збою.',
      ],
      world: () => A.world({ 'migration.log': '09:40:03 migrate: start 0142_cleanup\n09:40:04 migrate: ALTER TABLE customers ADD COLUMN locale text\n09:41:52 migrate: DROP TABLE orders CASCADE\n09:41:53 migrate: done\n09:42:10 app: ERROR relation "orders" does not exist\n\nЧас усюди UTC, 2026-12-14.\n' }, (a) => {
        instance(a, 'app-1', 'private-a', '10.30.11.24');
        database(a, 'shop-db', { _data: { customers: 9120 }, _history: (t) => (t < DROP ? { customers: 9120, orders: 48211 - Math.ceil((DROP - t) / 60000) * 7 } : { customers: 9120 }) });
      }),
      check({ aws: a }) {
        const d = a.Dbs.find((x) => x.DBInstanceIdentifier === 'shop-db'), old = a.Dbs.find((x) => x.DBInstanceIdentifier === 'shop-db-old'), n = d?._data.orders, live = !!n && !!d.Endpoint && d.DBInstanceStatus === 'available';
        return [
          [live, 'База shop-db знову має таблицю orders'],
          [live && n >= 48211 - 35, 'Втрачено не більше п’яти хвилин даних'],
          [live && connect(a, nic(a.Instances[0]), A.dbNic(d), 5432) && same(d.VpcSecurityGroups.map((g) => g.VpcSecurityGroupId), [SG('db')]) && d.DeletionProtection, 'Застосунок має доступ, група db і захист від видалення на місці'],
          [!!old && old._data.orders === undefined, 'Стару базу збережено як shop-db-old'],
        ];
      },
      hint: 'Відновлення завжди створює <b>нову</b> базу, стару воно не змінює: <code>aws rds restore-db-instance-to-point-in-time</code>. Без <code>--vpc-security-group-ids</code> нова база отримає групу за замовчуванням, і застосунок до неї не достукається. Назви міняють через <code>modify-db-instance --new-db-instance-identifier … --apply-immediately</code>, спершу в старої.',
      solution: `cat migration.log
aws rds describe-db-instances --db-instance-identifier shop-db --query 'DBInstances[0].[BackupRetentionPeriod, LatestRestorableTime, DeletionProtection, VpcSecurityGroups]'
aws rds restore-db-instance-to-point-in-time --source-db-instance-identifier shop-db --target-db-instance-identifier shop-db-restored --restore-time 2026-12-14T09:41:00Z --vpc-security-group-ids ${SG('db')} --db-subnet-group-name shop-private --deletion-protection
aws rds wait db-instance-available --db-instance-identifier shop-db-restored
# перевірка даних до перемикання
aws ssm start-session --target ${id('i', 'app-1')}
psql -h shop-db-restored.c9xk2example.eu-central-1.rds.amazonaws.com -c 'select count(*) from orders'
exit
# перемикання: спершу звільняємо назву
aws rds modify-db-instance --db-instance-identifier shop-db --new-db-instance-identifier shop-db-old --apply-immediately
aws rds modify-db-instance --db-instance-identifier shop-db-restored --new-db-instance-identifier shop-db --apply-immediately`,
      why: 'Відновлення на момент часу поєднує щоденний знімок і журнали транзакцій, які RDS вивантажує кожні п’ять хвилин. Нова база не успадковує всього: групу безпеки, захист від видалення й Multi-AZ треба задати самому. Дані перевіряй <b>до</b> перемикання. У житті відновлення великої бази триває десятки хвилин, тож виміряй цей час заздалегідь: це і є твій справжній RTO. Записи, що з’явилися після 09:41, доведеться перенести зі старої бази вручну.',
    },
    {
      id: 'aws-trail', title: 'Хто відкрив SSH', minutes: 12,
      text: [
        'Уранці виявилося, що сервер <code>bastion</code> приймає SSH з усього інтернету. Ніхто з команди цього не робив. Схоже, витік ключ.',
        '1. Закрий SSH для світу. Правило для офісу, 198.51.100.0/24, лиши.',
        '2. Знайди в CloudTrail, яким ключем це зробили, і знешкодь цей ключ.',
        '3. З’ясуй, що ще ним зробили, і прибери те, що залишив зловмисник.',
        '4. CI використовує того самого користувача, але новий ключ. Він має працювати далі.',
      ],
      world: () => A.world({ 'NOTES.md': '# Доступи\n\nОфіс і CI виходять в інтернет з мережі 198.51.100.0/24.\nCI працює від користувача deploy-bot. Ключ замінили 1 грудня, старий обіцяли видалити.\n' }, (a) => {
        const sg = SG('bastion'), g = { GroupId: sg, GroupName: 'bastion', Description: 'SSH entry point', VpcId: a.Vpcs[0].VpcId, IpPermissions: [A.perm({ IpProtocol: 'tcp', FromPort: 22, ToPort: 22, IpRanges: [{ CidrIp: '198.51.100.0/24', Description: 'office' }, { CidrIp: '0.0.0.0/0' }] })], IpPermissionsEgress: [A.perm({ IpProtocol: '-1', IpRanges: [{ CidrIp: '0.0.0.0/0' }] })], Tags: A.Name('bastion') };
        a.SecurityGroups.push(g);
        instance(a, 'bastion', 'public-a', '10.30.1.15', { groups: ['bastion'], publicIp: '203.0.113.21' });
        const key = (k, d, last) => ({ AccessKeyId: k, Status: 'Active', CreateDate: d, _last: { LastUsedDate: last, ServiceName: 'iam', Region: 'us-east-1' } });
        a.Users.push(user('deploy-bot', [key(LEAKED, '2025-01-15T09:00:00+00:00', '2026-12-14T03:21:40+00:00'), key(CURRENT, '2026-12-01T09:00:00+00:00', '2026-12-14T09:30:12+00:00')], [ADMIN]), user('backup-svc', [key('AKIAEXAMPLEBAK1', '2026-12-14T03:19:05+00:00', '2026-12-14T03:21:58+00:00')], [ADMIN]), user('olena', [], ['arn:aws:iam::aws:policy/ReadOnlyAccess']));
        const bad = '192.0.2.77', ci = '198.51.100.20', U = 'deploy-bot';
        a.Events.push(
          ev('03:12:44', 'GetCallerIdentity', 'sts', U, LEAKED, bad, null), ev('03:13:10', 'ListUsers', 'iam', U, LEAKED, bad, null), ev('03:13:31', 'ListBuckets', 's3', U, LEAKED, bad, null),
          ev('03:18:20', 'CreateUser', 'iam', U, LEAKED, bad, { userName: 'backup-svc' }, [['AWS::IAM::User', 'backup-svc']]),
          ev('03:18:47', 'AttachUserPolicy', 'iam', U, LEAKED, bad, { userName: 'backup-svc', policyArn: ADMIN }, [['AWS::IAM::User', 'backup-svc']]),
          ev('03:19:05', 'CreateAccessKey', 'iam', U, LEAKED, bad, { userName: 'backup-svc' }, [['AWS::IAM::User', 'backup-svc']]),
          ev('03:21:40', 'AuthorizeSecurityGroupIngress', 'ec2', U, LEAKED, bad, { groupId: sg, ipPermissions: '22 tcp 0.0.0.0/0' }, [['AWS::EC2::SecurityGroup', sg]]),
          ev('03:21:58', 'DescribeInstances', 'ec2', 'backup-svc', 'AKIAEXAMPLEBAK1', bad, null),
          ev('08:55:02', 'DescribeInstances', 'ec2', U, CURRENT, ci, null), ev('09:30:12', 'UpdateAutoScalingGroup', 'autoscaling', U, CURRENT, ci, { autoScalingGroupName: 'shop' }), ev('08:10:33', 'DescribeSecurityGroups', 'ec2', 'olena', 'ASIAEXAMPLEOLENA', '198.51.100.31', null),
        );
      }),
      check({ aws: a }) {
        const sg = a.SecurityGroups.find((g) => g.GroupName === 'bastion'), hit = (ip) => connect(a, { ip, sgs: [] }, { ip: '10.30.1.15', sgs: [sg.GroupId] }, 22), closed = !['8.8.8.8', '192.0.2.77', '1.2.3.4'].some(hit);
        const bot = a.Users.find((u) => u.UserName === 'deploy-bot'), act = (k) => bot?._keys.some((x) => x.AccessKeyId === k && x.Status === 'Active'), dead = !act(LEAKED);
        return [
          [closed && hit('198.51.100.31'), 'SSH доступний лише з офісу'],
          [dead, 'Ключ, що витік, більше не діє'],
          [!a.Users.some((u) => u.UserName === 'backup-svc'), 'Користувача, якого створив зловмисник, видалено'],
          [dead && act(CURRENT) && bot._attached.includes(ADMIN) && a.Users.some((u) => u.UserName === 'olena'), 'CI і колеги працюють, як раніше'],
        ];
      },
      hint: 'Почни з події: <code>aws cloudtrail lookup-events --lookup-attributes AttributeKey=EventName,AttributeValue=AuthorizeSecurityGroupIngress</code>. У ній є <code>AccessKeyId</code>. Потім шукай усі події з цим ключем: <code>AttributeKey=AccessKeyId</code>. Дії IAM глобальні, їх CloudTrail показує лише з <code>--region us-east-1</code>. Користувача можна видалити лише після його ключів і політик.',
      solution: `aws cloudtrail lookup-events --lookup-attributes AttributeKey=EventName,AttributeValue=AuthorizeSecurityGroupIngress --query 'Events[].[EventTime, Username, AccessKeyId]' --output table
aws iam update-access-key --user-name deploy-bot --access-key-id ${LEAKED} --status Inactive
aws ec2 revoke-security-group-ingress --group-id ${SG('bastion')} --protocol tcp --port 22 --cidr 0.0.0.0/0
# IAM глобальний, його події лежать у us-east-1
aws cloudtrail lookup-events --region us-east-1 --lookup-attributes AttributeKey=AccessKeyId,AttributeValue=${LEAKED} --query 'Events[?ReadOnly==\`"false"\`].[EventTime, EventName, Resources[0].ResourceName]' --output table
aws iam list-access-keys --user-name backup-svc
aws iam delete-access-key --user-name backup-svc --access-key-id AKIAEXAMPLEBAK1
aws iam detach-user-policy --user-name backup-svc --policy-arn ${ADMIN}
aws iam delete-user --user-name backup-svc`,
      why: 'Спершу зупини, потім досліджуй: ключ вимикають одразу, бо поки він діє, зловмисник відкриє все знову. Закрити порт і заспокоїтися не можна: справжня мета тут була створити собі окремий вхід, користувача з правами адміністратора. CloudTrail показує, <b>хто</b>, <b>коли</b>, <b>звідки</b> і <b>що</b> зробив. Історія подій зберігає 90 днів керівних дій в одному регіоні, а дії IAM шукай у <code>us-east-1</code>. Для довшого строку потрібен окремий trail. А боту не варто мати права адміністратора: для CI є OIDC і вузька роль.',
    },
    {
      id: 'aws-cost', title: 'Рахунок виріс, а навантаження ні', minutes: 11,
      text: [
        'Рахунок за місяць помітно виріс. Подивись, за що платимо, і прибери зайве. Робота магазину не має постраждати.',
        '1. Видали диски, які ні до чого не під’єднані. Диски з тегом <code>retain</code> лиши: їх тримають навмисно.',
        '2. Поверни адреси Elastic IP, які нічому не належать.',
        '3. Сервери в обох приватних підмережах постійно читають S3 через NAT gateway, і це найдорожчий рядок. Направ цей трафік повз NAT.',
        '4. Під’єднаний диск <code>shop-data</code> переведи з gp2 на gp3.',
      ],
      world: () => A.world({}, (a) => {
        const p = by(a.RouteTables, 'private'), two = JSON.parse(JSON.stringify(p)), move = p.Associations.pop();
        p.Tags = A.Name('private-a');
        two.RouteTableId = RT('private-b'); two.Tags = A.Name('private-b'); two.Associations = [{ ...move, RouteTableId: two.RouteTableId }];
        a.RouteTables.push(two);
        const i = instance(a, 'shop-1', 'private-a', '10.30.11.24'), b = instance(a, 'bastion', 'public-a', '10.30.1.15', { groups: ['default'], publicIp: '203.0.113.21' });
        instance(a, 'shop-2', 'private-b', '10.30.12.31');
        a.Addresses.push({ PublicIp: '203.0.113.21', AllocationId: id('eipalloc', 'bastion'), AssociationId: id('eipassoc', 'bastion'), InstanceId: b.InstanceId, Domain: 'vpc', Tags: A.Name('bastion') }, { PublicIp: '203.0.113.34', AllocationId: id('eipalloc', 'vpn'), Domain: 'vpc', Tags: A.Name('old-vpn') }, { PublicIp: '203.0.113.35', AllocationId: id('eipalloc', 'test'), Domain: 'vpc', Tags: [] });
        const vol = (n, Size, VolumeType, more, at_) => a.Volumes.push({ VolumeId: id('vol', n), Size, VolumeType, Iops: VolumeType === 'gp2' ? Size * 3 : 3000, State: at_ ? 'in-use' : 'available', AvailabilityZone: 'eu-central-1a', CreateTime: '2026-06-18T11:00:00+00:00', Encrypted: true, Attachments: at_ ? [{ InstanceId: at_, Device: '/dev/sdf', State: 'attached' }] : [], Tags: A.Name(n, more) });
        vol('shop-data', 500, 'gp2', {}, i.InstanceId); vol('migration-tmp', 800, 'gp2'); vol('old-db-copy', 400, 'gp3'); vol('audit-2025', 100, 'gp3', { retain: '2027-06' });
        a.Buckets.push(bucket('lab-media', { 'video/1.mp4': 91022000 }));
        [['EC2 - Other', 'EUC1-NatGateway-Bytes', 486.2], ['EC2 - Other', 'EUC1-EBS:VolumeUsage.gp2', 154.7], ['Amazon Relational Database Service', 'EUC1-InstanceUsage:db.t4g.md', 58.4], ['EC2 - Other', 'EUC1-EBS:VolumeUsage.gp3', 47.6], ['Amazon Elastic Compute Cloud - Compute', 'EUC1-BoxUsage:t3.small', 52.6], ['EC2 - Other', 'EUC1-NatGateway-Hours', 38], ['Amazon Virtual Private Cloud', 'EUC1-PublicIPv4:IdleAddress', 7.3], ['Amazon Virtual Private Cloud', 'EUC1-PublicIPv4:InUseAddress', 7.3]].forEach(([service, usage, usd]) => a.Costs.push({ service, usage, usd }));
      }),
      check({ aws: a }) {
        const v = (n) => by(a.Volumes, n), keep = !!v('audit-2025') && v('shop-data')?.State === 'in-use', up = ['private-a', 'private-b'].every((n) => egress(a, at(a, n))) && a.Instances.every((i) => i.State.Name === 'running');
        const s3 = ['private-a', 'private-b'].every((n) => A.s3Endpoint(a, S(n)));
        return [
          [keep && !v('migration-tmp') && !v('old-db-copy'), 'Нічийні диски видалено, потрібні на місці'],
          [a.Addresses.length === 2 && a.Addresses.every((x) => x.AssociationId), 'Вільних Elastic IP не лишилося'],
          [s3 && up, 'S3 іде через gateway endpoint з обох підмереж, решта через NAT'],
          [v('shop-data')?.VolumeType === 'gp3' && v('shop-data').Size === 500, 'Диск shop-data тепер gp3'],
        ];
      },
      hint: 'Перелік витрат: <code>aws ce get-cost-and-usage … --group-by Type=DIMENSION,Key=USAGE_TYPE</code>. Вільні диски мають стан <code>available</code>, у вільної адреси немає <code>AssociationId</code>. Для S3 є безплатний gateway endpoint: його прив’язують до таблиць маршрутів через <code>--route-table-ids</code>, і таблиць тут дві.',
      solution: `aws ce get-cost-and-usage --time-period Start=2026-11-01,End=2026-12-01 --granularity MONTHLY --metrics UnblendedCost --group-by Type=DIMENSION,Key=USAGE_TYPE --query 'ResultsByTime[0].Groups[].[Keys[0], Metrics.UnblendedCost.Amount]' --output table
aws ec2 describe-volumes --filters Name=status,Values=available --query 'Volumes[].[VolumeId, Size, Tags[0].Value, Tags[?Key==\`"retain"\`].Value | [0]]' --output table
aws ec2 delete-volume --volume-id ${id('vol', 'migration-tmp')}
aws ec2 delete-volume --volume-id ${id('vol', 'old-db-copy')}
aws ec2 describe-addresses --query 'Addresses[?AssociationId==null].AllocationId' --output text
aws ec2 release-address --allocation-id ${id('eipalloc', 'vpn')}
aws ec2 release-address --allocation-id ${id('eipalloc', 'test')}
aws ec2 create-vpc-endpoint --vpc-id ${id('vpc', 'shop')} --service-name ${A.S3SVC} --route-table-ids ${RT('private')} ${RT('private-b')}
aws ec2 modify-volume --volume-id ${id('vol', 'shop-data')} --volume-type gp3`,
      why: 'NAT gateway бере гроші за кожен гігабайт, а gateway endpoint для S3 безплатний: AWS лише додає маршрут у таблиці, які ти назвеш. Забудеш другу таблицю, і половина трафіку далі піде через NAT. gp3 за гігабайт на 20 відсотків дешевший за gp2, і перевести диск можна без зупинки. У житті перед видаленням диска роблять знімок і питають власника, тому теги на кшталт <code>retain</code> і <code>owner</code> варті того, щоб вимагати їх від усіх.',
    },
  );
  function same(x, y) { return JSON.stringify(x) === JSON.stringify(y); }
})();
