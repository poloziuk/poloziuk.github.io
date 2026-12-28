/* Симулятор Terraform: plan, apply, state, модулі, moved, import. Хмара несправжня й живе в пам’яті вкладки.
 *
 * world = { files: { 'main.tf': … }, cloud: { ключ: { type, id, attrs, objects } }, states: { ключ: { serial, resources, outputs } },
 *           locks: { ключ: … }, backend: null | 'local' | 's3://…', modules: [шляхи], events: [{ op, type, id, changes }], env: {} }.
 * Файли лежать відносно кореня проєкту. events це журнал справжніх змін у хмарі: його читають перевірки. */
(function () {
  const { TfError, TfSet, UNK, fail, isObj, hasUnk, parse, parseExpr, evaluate, refs, fmt } = window.HCL;
  const VERSION = '1.17.3', PROVIDER = '6.75.0';

  // ---------- схема ресурсів ----------
  // тип: s рядок, n число, b логічне, l список, t set, m map; ! обов’язковий, * зміна перестворює ресурс, ? значення дає хмара, =x типове
  const attr = (d) => { const m = d.match(/^(\w)([!*?]*)(?:=(.*))?$/); return { t: m[1], req: m[2].includes('!'), force: m[2].includes('*'), comp: m[2].includes('?'), def: m[3] === undefined ? undefined : m[1] === 'n' ? Number(m[3]) : m[1] === 'b' ? m[3] === 'true' : m[3] }; };
  const make = (prefix, attrs, blocks = {}, name) => ({ prefix, name, attrs: Object.fromEntries(Object.entries({ id: 's?', arn: 's?', ...attrs }).map(([k, v]) => [k, attr(v)])), blocks: Object.fromEntries(Object.entries(blocks).map(([k, b]) => [k, { ...b, attrs: Object.fromEntries(Object.entries(b.attrs).map(([x, v]) => [x, attr(v)])) }])) });
  const RULE = { from_port: 'n!', to_port: 'n!', protocol: 's!', cidr_blocks: 't', security_groups: 't', description: 's=' };
  const TYPES = {
    aws_vpc: make('vpc-0', { cidr_block: 's!*', enable_dns_hostnames: 'b=false', enable_dns_support: 'b=true', tags: 'm' }),
    aws_subnet: make('subnet-0', { vpc_id: 's!*', cidr_block: 's!*', availability_zone: 's*?', map_public_ip_on_launch: 'b=false', tags: 'm' }),
    aws_security_group: make('sg-0', { name: 's!*', description: 's*=Managed by Terraform', vpc_id: 's*?', tags: 'm' }, { ingress: { comp: true, attrs: RULE }, egress: { comp: true, attrs: RULE } }, 'name'),
    aws_instance: make('i-0', { ami: 's!*', instance_type: 's!', subnet_id: 's*?', vpc_security_group_ids: 't?', associate_public_ip_address: 'b*=false', private_ip: 's?', tags: 'm' }),
    aws_s3_bucket: make('', { bucket: 's!*', force_destroy: 'b=false', tags: 'm' }, {}, 'bucket'),
    aws_s3_bucket_versioning: make('', { bucket: 's!*' }, { versioning_configuration: { req: true, one: true, attrs: { status: 's!' } } }, 'bucket'),
    aws_db_instance: make('db-', { identifier: 's!', engine: 's!*', engine_version: 's?', instance_class: 's!', allocated_storage: 'n!', storage_encrypted: 'b*=false', db_name: 's*', username: 's!*', manage_master_user_password: 'b', backup_retention_period: 'n=0', deletion_protection: 'b=false', skip_final_snapshot: 'b=false', final_snapshot_identifier: 's', apply_immediately: 'b=false', endpoint: 's?', tags: 'm' }, {}, 'identifier'),
  };
  const RANK = ['aws_vpc', 'aws_subnet', 'aws_security_group', 'aws_s3_bucket', 'aws_s3_bucket_versioning', 'aws_db_instance', 'aws_instance'];
  const META = ['count', 'for_each', 'depends_on', 'provider'];
  const ROOT_BLOCKS = ['terraform', 'provider', 'resource', 'data', 'variable', 'output', 'locals', 'module', 'moved', 'import', 'removed', 'check'];

  // ---------- хмара ----------
  const hash = (s) => { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } let o = ''; for (let i = 0; i < 2; i++) { h = Math.imul(h ^ (h >>> 13), 1540483477); o += (h >>> 0).toString(16).padStart(8, '0'); } return o; };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const ck = (type, id) => `${type}/${id}`;
  const cloudFind = (w, type, id) => w.cloud[ck(type, id)] || (type === 'aws_db_instance' ? Object.values(w.cloud).find((o) => o.type === type && o.attrs.identifier === id) : undefined);
  const awsErr = (op, code, msg) => fail(op, `api error ${code}: ${msg}`);
  function cloudCreate(w, type, attrs) {
    const T = TYPES[type], a = clone(attrs);
    if (type === 'aws_s3_bucket' && w.cloud[ck(type, a.bucket)]) awsErr(`creating S3 Bucket (${a.bucket})`, 'BucketAlreadyOwnedByYou', 'Your previous request to create the named bucket succeeded and you already own it.');
    if (type === 'aws_db_instance' && cloudFind(w, type, a.identifier)) awsErr(`creating RDS DB Instance (${a.identifier})`, 'DBInstanceAlreadyExists', 'DB instance already exists');
    if (type === 'aws_security_group' && Object.values(w.cloud).some((o) => o.type === type && o.attrs.name === a.name && o.attrs.vpc_id === a.vpc_id)) awsErr(`creating Security Group (${a.name})`, 'InvalidGroup.Duplicate', `The security group '${a.name}' already exists for VPC '${a.vpc_id}'`);
    w.n = (w.n || 0) + 1;
    const h = hash(`${type}${w.n}`), id = T.prefix ? T.prefix + (type === 'aws_db_instance' ? h.toUpperCase() : h) : a.bucket;
    a.id = id;
    if (T.attrs.arn && type !== 'aws_s3_bucket_versioning') a.arn = type === 'aws_s3_bucket' ? `arn:aws:s3:::${id}` : type === 'aws_db_instance' ? `arn:aws:rds:eu-central-1:111122223333:db:${a.identifier}` : `arn:aws:ec2:eu-central-1:111122223333:${type.slice(4).replace('_', '-')}/${id}`;
    if (type === 'aws_instance') { a.private_ip = a.private_ip || `10.20.1.${10 + (parseInt(h.slice(0, 4), 16) % 200)}`; a.subnet_id = a.subnet_id ?? 'subnet-0default'; a.vpc_security_group_ids = a.vpc_security_group_ids ?? ['sg-0default']; }
    if (type === 'aws_subnet') a.availability_zone = a.availability_zone ?? 'eu-central-1a';
    if (type === 'aws_security_group') { a.vpc_id = a.vpc_id ?? 'vpc-0default'; a.ingress = a.ingress ?? []; a.egress = a.egress ?? []; }
    if (type === 'aws_db_instance') { a.engine_version = a.engine_version ?? '17.6'; a.endpoint = `${a.identifier}.c9xk2.eu-central-1.rds.amazonaws.com:5432`; }
    Object.keys(a).forEach((k) => { if (a[k] === undefined) a[k] = null; });
    w.cloud[ck(type, id)] = { type, id, attrs: a, objects: 0 };
    w.events.push({ op: 'create', type, id });
    return clone(a);
  }
  function cloudUpdate(w, type, id, want, changes) {
    const o = w.cloud[ck(type, id)];
    if (type === 'aws_db_instance' && want.allocated_storage < o.attrs.allocated_storage) awsErr(`updating RDS DB Instance (${o.attrs.identifier})`, 'InvalidParameterCombination', 'Invalid storage size for engine postgres: диск бази можна лише збільшити.');
    Object.assign(o.attrs, clone(want));
    w.events.push({ op: 'update', type, id, changes });
    return clone(o.attrs);
  }
  function cloudDelete(w, type, id) {
    const o = w.cloud[ck(type, id)];
    if (!o) return;
    const a = o.attrs;
    if (type === 'aws_s3_bucket' && o.objects && !a.force_destroy) awsErr(`deleting S3 Bucket (${id})`, 'BucketNotEmpty', 'The bucket you tried to delete is not empty');
    if (type === 'aws_db_instance' && a.deletion_protection) awsErr(`deleting RDS DB Instance (${a.identifier})`, 'InvalidParameterCombination', 'Cannot delete protected DB Instance, please disable deletion protection and try again.');
    if (type === 'aws_db_instance' && !a.skip_final_snapshot && !a.final_snapshot_identifier) fail(`deleting RDS DB Instance (${a.identifier}): final_snapshot_identifier is required when skip_final_snapshot is false`, '');
    const uses = Object.values(w.cloud).find((x) => x !== o && x.type !== 'aws_s3_bucket_versioning' && Object.values(x.attrs).flat().includes(id));
    if (uses) awsErr(`deleting ${type} (${id})`, 'DependencyViolation', `resource ${id} has a dependent object (${uses.id})`);
    delete w.cloud[ck(type, id)];
    if (type === 'aws_s3_bucket') delete w.cloud[ck('aws_s3_bucket_versioning', id)];
    w.events.push({ op: 'delete', type, id });
  }

  // ---------- конфігурація ----------
  const dirOf = (p) => (p.includes('/') ? p.replace(/\/[^/]*$/, '') : '');
  const inDir = (files, dir, re) => Object.keys(files).filter((p) => dirOf(p) === dir && re.test(p)).sort();
  const joinPath = (dir, p) => { const o = dir ? dir.split('/') : []; p.split('/').forEach((x) => { if (x === '..') o.pop(); else if (x && x !== '.') o.push(x); }); return o.join('/'); };
  const about = (b) => `${b.type}${b.labels.map((l) => ` "${l}"`).join('')}`;
  const addrText = (e) => { if (e.k !== 'ref' || !e.root) fail('Invalid address', 'Потрібна адреса ресурсу, наприклад aws_instance.web.', e); return e.root + e.steps.map((s) => (s.a ? `.${s.a}` : s.i ? `[${JSON.stringify(s.i.v)}]` : '')).join(''); };

  class Module {
    constructor(files, dir, prefix, parent, call) {
      Object.assign(this, { dir, prefix, parent, call, res: {}, vars: {}, locals: {}, outs: {}, mods: {}, moved: [], imports: [], removed: [], backend: null, memo: {}, src: files });
      const put = (map, key, b, what) => { if (map[key]) fail(`Duplicate ${what}`, `${about(b)} уже описано у ${map[key].file}, рядок ${map[key].line}. Імена мають бути унікальні в межах модуля.`, b, about(b)); map[key] = b; };
      inDir(files, dir, /\.tf$/).forEach((f) => {
        const body = parse(files[f], f);
        const stray = Object.values(body.attrs)[0];
        if (stray) fail('Unsupported argument', 'Аргумент стоїть поза блоком. Значення змінних записують у .tfvars, а не в .tf.', stray);
        body.blocks.forEach((b) => {
          if (!ROOT_BLOCKS.includes(b.type)) fail('Unsupported block type', `Блоків типу "${b.type}" немає. Може, resource?`, b);
          const want = { resource: 2, data: 2, variable: 1, output: 1, module: 1, provider: 1 }[b.type] || 0;
          if (b.labels.length !== want) fail(b.labels.length < want ? 'Missing name for block' : 'Extraneous label for block', `Для ${b.type} потрібно назв у лапках: ${want}.`, b);
          if (b.type === 'resource') put(this.res, b.labels.join('.'), b, `resource "${b.labels[0]}" configuration`);
          else if (b.type === 'variable') put(this.vars, b.labels[0], b, 'variable declaration');
          else if (b.type === 'output') put(this.outs, b.labels[0], b, 'output definition');
          else if (b.type === 'module') put(this.mods, b.labels[0], b, 'module call');
          else if (b.type === 'locals') Object.entries(b.attrs).forEach(([k, e]) => { this.locals[k] = e; });
          else if (b.type === 'moved' || b.type === 'removed') { this[b.type].push(b); if (!b.attrs.from || (b.type === 'moved' && !b.attrs.to)) fail('Missing required argument', b.type === 'moved' ? 'Блоку moved потрібні from і to.' : 'Блоку removed потрібен from.', b, b.type); }
          else if (b.type === 'import') { this.imports.push(b); if (!b.attrs.to || !b.attrs.id) fail('Missing required argument', 'Блоку import потрібні to і id.', b, 'import'); if (parent) fail('Invalid import configuration', 'Блоки import дозволені лише в кореневому модулі.', b, 'import'); }
          else if (b.type === 'terraform') { const x = b.blocks.find((y) => y.type === 'backend'); if (x) this.backend = x; }
          else if (b.type === 'data') fail('Data sources', 'Блоків data симулятор не підтримує.', b, about(b));
        });
      });
      this.kids = {};
      Object.entries(this.mods).forEach(([n, b]) => {
        const s = b.attrs.source;
        if (!s) fail('Missing required argument', 'Модулю потрібен аргумент source.', b, about(b));
        if (b.attrs.for_each || b.attrs.count) fail('Unsupported module argument', 'count і for_each для модулів симулятор не підтримує.', b, about(b));
        if (s.k !== 'lit' || !/^\.\.?\//.test(s.v)) fail('Module source', 'Симулятор знає лише локальні модулі: source = "./modules/назва".', s, about(b));
        const d = joinPath(dir, s.v);
        if (!inDir(files, d, /\.tf$/).length) fail('Unreadable module directory', `У теці ${d} немає файлів .tf.`, s, about(b));
        this.kids[n] = new Module(files, d, `${prefix}module.${n}.`, this, b);
      });
    }
    all() { return [this, ...Object.values(this.kids).flatMap((m) => m.all())]; }
  }
  const backendKey = (b) => {
    if (!b) return 'local';
    if (b.labels[0] === 'local') return 'local';
    if (b.labels[0] !== 's3') fail('Unsupported backend type', `Backend "${b.labels[0]}" симулятор не знає, є s3 і local.`, b);
    Object.entries(b.attrs).forEach(([k, e]) => { if (!['bucket', 'key', 'region', 'use_lockfile', 'encrypt', 'profile', 'dynamodb_table'].includes(k)) fail('Unsupported argument', `Аргументу "${k}" у backend s3 немає.`, e, 'backend "s3"'); if (e.k !== 'lit') fail('Variables not allowed', 'У блоці backend можна писати лише готові значення: його читають до змінних.', e, 'backend "s3"'); });
    ['bucket', 'key', 'region'].forEach((k) => { if (!b.attrs[k]) fail('Missing required argument', `Backend s3 потребує ${k}.`, b, 'backend "s3"'); });
    return `s3://${b.attrs.bucket.v}/${b.attrs.key.v}`;
  };

  // ---------- перевірка ----------
  function validate(root) {
    const errs = [];
    const add = (...a) => errs.push(new TfError(...a));
    const near = (name, list) => list.find((x) => x !== name && (x.startsWith(name) || name.startsWith(x) || [...name].filter((c) => x.includes(c)).length >= Math.max(name.length, x.length) - 1));
    root.all().forEach((m) => {
      const where = m.parent ? `модулі ${m.dir}` : 'кореневому модулі';
      const look = (e, ctx, own = {}) => refs(e).forEach((r) => {
        const n = r.steps[0]?.a;
        if (r.root === 'var') { if (!m.vars[n]) add('Reference to undeclared input variable', `Змінної "${n}" у ${where} не оголошено.${near(n || '', Object.keys(m.vars)) ? ` Може, "${near(n, Object.keys(m.vars))}"?` : ''}`, r, ctx); }
        else if (r.root === 'local') { if (!m.locals[n]) add('Reference to undeclared local value', `Значення local "${n}" не оголошено.`, r, ctx); }
        else if (r.root === 'module') { if (!m.kids[n]) add('Reference to undeclared module', `Модуля "${n}" немає.`, r, ctx); else if (r.steps[1]?.a && !m.kids[n].outs[r.steps[1].a]) add('Unsupported attribute', `Модуль "${n}" не має output "${r.steps[1].a}". Ззовні видно лише його outputs.`, r, ctx); }
        else if (r.root === 'each') { if (!own.each) add('Reference to "each" in context without for_each', 'Об’єкт each доступний лише там, де задано for_each.', r, ctx); }
        else if (r.root === 'count') { if (!own.count) add('Reference to "count" in non-counted context', 'Об’єкт count доступний лише там, де задано count.', r, ctx); }
        else if (['path', 'terraform', 'self'].includes(r.root)) { /* готові значення */ }
        else if (r.root === 'data') add('Data sources', 'Блоків data симулятор не підтримує.', r, ctx);
        else if (!n) add('Invalid reference', `"${r.root}" не схоже на посилання. Якщо це рядок, візьми його в лапки.`, r, ctx);
        else {
          const b = m.res[`${r.root}.${n}`], T = TYPES[r.root];
          if (!b) add('Reference to undeclared resource', `Ресурсу "${r.root}" "${n}" у ${where} не оголошено.`, r, ctx);
          else {
            const s = r.steps.find((x, i) => i && x.a);
            if (T && s && !T.attrs[s.a] && !T.blocks[s.a]) add('Unsupported attribute', `У ${r.root} немає атрибута "${s.a}".`, r, ctx);
            if (r.steps[1]?.a && (b.attrs.count || b.attrs.for_each)) add('Missing resource instance key', `${r.root}.${n} має ${b.attrs.count ? 'count' : 'for_each'}, тож треба вказати, який саме екземпляр: ${r.root}.${n}[${b.attrs.count ? '0' : '"ключ"'}].`, r, ctx);
          }
        }
      });
      Object.values(m.res).forEach((b) => {
        const T = TYPES[b.labels[0]], ctx = about(b), own = { each: !!b.attrs.for_each, count: !!b.attrs.count };
        if (!T) { add('Invalid resource type', `Провайдер hashicorp/aws не підтримує тип "${b.labels[0]}" (або його не знає симулятор).`, b, ctx); return; }
        if (own.each && own.count) add('Invalid combination of "count" and "for_each"', 'Можна задати лише щось одне.', b, ctx);
        const body = (x, S, name) => {
          Object.entries(x.attrs).forEach(([k, e]) => {
            if (!(name === ctx && META.includes(k))) {
              if (S.blocks?.[k]) add('Unsupported argument', `"${k}" записують блоком: ${k} { … }, без знака =.`, e, name);
              else if (!S.attrs[k]) { const g = near(k, Object.keys(S.attrs)); add('Unsupported argument', `Аргументу "${k}" тут немає.${g ? ` Може, "${g}"?` : ''}`, e, name); } else if (S.attrs[k].comp && ['id', 'arn', 'endpoint'].includes(k)) add('Value for unconfigurable attribute', `Значення "${k}" визначає сам провайдер.`, e, name);
            }
            look(e, name, own);
          });
          Object.entries(S.attrs).forEach(([k, d]) => { if (d.req && !x.attrs[k]) add('Missing required argument', `Аргумент "${k}" обов’язковий, але його не задано.`, x, name); });
          Object.entries(S.blocks || {}).forEach(([k, d]) => { if (d.req && !x.blocks.some((y) => y.type === k)) add('Insufficient blocks', `Потрібен блок "${k}".`, x, name); });
          x.blocks.forEach((y) => {
            if (name === ctx && y.type === 'lifecycle') { Object.entries(y.attrs).forEach(([k, e]) => { if (!['prevent_destroy', 'create_before_destroy', 'ignore_changes', 'replace_triggered_by'].includes(k)) add('Unsupported argument', `У lifecycle немає "${k}".`, e, name); else if (k !== 'ignore_changes' && k !== 'replace_triggered_by' && e.k !== 'lit') add('Variables not allowed', `Для ${k} потрібне готове значення true або false.`, e, name); }); return; }
            if (y.type === 'timeouts') return;
            const D = S.blocks?.[y.type];
            if (!D) add('Unsupported block type', `Блоків "${y.type}" тут немає.${S.attrs[y.type] ? ` Це аргумент: ${y.type} = …` : ''}`, y, name);
            else body(y, D, name);
          });
        };
        body(b, T, ctx);
      });
      Object.values(m.locals).forEach((e) => look(e, 'locals'));
      Object.values(m.outs).forEach((b) => { if (!b.attrs.value) add('Missing required argument', 'Блоку output потрібен value.', b, about(b)); else look(b.attrs.value, about(b)); });
      Object.values(m.vars).forEach((b) => {
        if (b.attrs.default) refs(b.attrs.default).forEach((r) => add('Variables not allowed', 'У default можна писати лише готові значення.', r, about(b)));
        b.blocks.forEach((v) => { if (v.type !== 'validation') add('Unsupported block type', `У variable немає блоку "${v.type}".`, v, about(b)); else if (!v.attrs.condition || !v.attrs.error_message) add('Missing required argument', 'Блоку validation потрібні condition та error_message.', v, about(b)); else look(v.attrs.condition, about(b)); });
        Object.entries(b.attrs).forEach(([k, e]) => { if (!['type', 'default', 'description', 'sensitive', 'nullable', 'ephemeral'].includes(k)) add('Unsupported argument', `У variable немає "${k}".${k === 'validation' ? ' Це блок: validation { … }.' : ''}`, e, about(b)); });
      });
      Object.entries(m.mods).forEach(([n, b]) => {
        const kid = m.kids[n];
        Object.entries(b.attrs).forEach(([k, e]) => { if (['source', 'version', 'depends_on', 'providers'].includes(k)) return; if (!kid.vars[k]) add('Unsupported argument', `Модуль "${n}" не має змінної "${k}".`, e, about(b)); look(e, about(b)); });
        Object.entries(kid.vars).forEach(([k, v]) => { if (!v.attrs.default && !b.attrs[k]) add('Missing required argument', `Модуль "${n}" вимагає змінну "${k}".`, b, about(b)); });
      });
      m.moved.forEach((b) => { const f = addrText(b.attrs.from), t = addrText(b.attrs.to); if (f === t) add('Redundant move statement', 'from і to однакові.', b, 'moved'); else if (m.res[f] && !m.res[f].attrs.count && !m.res[f].attrs.for_each && !/\[/.test(t)) add('Moved object still exists', `${f} досі описано в конфігурації. Прибери старий блок або виправ from.`, b, 'moved'); });
    });
    return errs;
  }

  // ---------- план ----------
  const list = (v) => (v instanceof TfSet ? v.items : v);
  const norm = (v, d) => (v === undefined || (isObj(v) && !Object.keys(v).length) || (Array.isArray(v) && !v.length) ? null : d?.t === 't' && Array.isArray(v) ? [...v].sort() : d?.blocks ? [...v].map((x) => JSON.stringify(Object.keys(x).sort().map((k) => [k, norm(x[k])]))).sort() : isObj(v) ? Object.keys(v).sort().map((k) => [k, v[k]]) : v);
  const equal = (a, b, d) => !hasUnk(b) && JSON.stringify(norm(a, d)) === JSON.stringify(norm(b, d));
  const KIND = { s: 'string', n: 'number', b: 'bool', l: 'list of string', t: 'set of string', m: 'map of string' };
  function coerce(v, d, k, e, ctx) {
    if (v === UNK || v === null) return v;
    v = list(v);
    const bad = () => { throw new TfError('Incorrect attribute value type', `Неправильне значення для "${k}": потрібно ${KIND[d.t]}.${Array.isArray(v) && d.t === 's' ? ' Тут список, а треба один рядок.' : ''}${typeof v === 'string' && 'lt'.includes(d.t) ? ' Візьми значення в [ ].' : ''}`, e, ctx); };
    if (d.t === 's') return typeof v === 'object' ? bad() : String(v);
    if (d.t === 'n') return typeof v === 'object' || v === '' || typeof v === 'boolean' || Number.isNaN(Number(v)) ? bad() : Number(v);
    if (d.t === 'b') return v === true || v === 'true' ? true : v === false || v === 'false' ? false : bad();
    if (d.t === 'm') return isObj(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([a, x]) => [a, x === UNK ? x : typeof x === 'object' ? bad() : String(x)])) : bad();
    return Array.isArray(v) ? v.map((x) => (x === UNK ? x : typeof x === 'object' ? bad() : String(x))) : bad();
  }
  const splitAddr = (a) => { const m = a.match(/^((?:module\.[\w-]+\.)*)([\w-]+)\.([\w-]+)(\[.*\])?$/); return m && { prefix: m[1], type: m[2], name: m[3], key: m[4] || '', base: `${m[1]}${m[2]}.${m[3]}` }; };
  const covers = (target, a) => a === target || a.startsWith(`${target}[`) || a.startsWith(`${target}.`);

  /* Одне проходження конфігурації. У режимі apply одразу виконує зміни. */
  class Run {
    constructor(w, opts, act) {
      Object.assign(this, { w, opts, act, log: [], changes: [], notes: [], warn: [], outputs: {} });
      this.files = opts.files || w.files;
      this.root = new Module(this.files, '', '', null, null);
      const errs = validate(this.root);
      if (errs.length) throw Object.assign(new TfError(''), { list: errs });
      ready(w, this.root);
      this.key = w.backend;
      this.state = w.states[this.key] || { serial: 0, resources: {}, outputs: {} };
      this.inputs();
      this.refresh();
      this.move();
      this.adopt();
    }
    inputs() {
      const vals = {}, V = this.root.vars, files = this.files;
      const load = (f) => { const b = parse(files[f] ?? fail('Failed to read variables file', `Файлу ${f} немає.`), f); if (b.blocks.length) fail('Unexpected block', 'У .tfvars бувають лише рядки name = value.', b.blocks[0]); Object.entries(b.attrs).forEach(([k, e]) => { if (V[k]) vals[k] = { v: evaluate(e, (r) => fail('Variables not allowed', 'У .tfvars можна писати лише готові значення.', r)), e }; else this.warn.push(`Warning: Value for undeclared variable\n\nУ конфігурації немає змінної "${k}" з файлу ${f}.`); }); };
      Object.entries(this.w.env || {}).forEach(([k, v]) => { if (k.startsWith('TF_VAR_') && V[k.slice(7)]) vals[k.slice(7)] = { v: raw(v, V[k.slice(7)]) }; });
      if (files['terraform.tfvars'] !== undefined) load('terraform.tfvars');
      inDir(files, '', /\.auto\.tfvars$/).forEach(load);
      (this.opts.vars || []).forEach(([kind, x]) => { if (kind === 'file') load(joinPath('', x)); else { const i = x.indexOf('='), k = x.slice(0, i); if (i < 0) fail('Invalid -var option', `Треба -var name=value, а тут "${x}".`); if (!V[k]) fail('Value for undeclared variable', `Змінної "${k}" немає в конфігурації, тож значення з командного рядка нікуди подіти.`); vals[k] = { v: raw(x.slice(i + 1), V[k]) }; } });
      this.root.given = vals;
      const lost = Object.keys(V).filter((k) => !vals[k] && !V[k].attrs.default);
      if (lost.length) throw Object.assign(new TfError(''), { list: lost.map((k) => new TfError('No value for required variable', `Змінна "${k}" не має default. Передай значення через -var, -var-file або terraform.tfvars.`, V[k], about(V[k]))) });
      this.root.all().forEach((m) => Object.keys(m.vars).forEach((k) => this.variable(m, k)));
    }
    variable(m, k) {
      const memo = `var.${k}`;
      if (memo in m.memo) return m.memo[memo];
      const b = m.vars[k], from = m.parent ? m.call.attrs[k] : m.given[k];
      let v = m.parent ? (from ? evaluate(from, this.get(m.parent)) : undefined) : from?.v;
      if (v === undefined || (v === null && b.attrs.default)) v = b.attrs.default ? evaluate(b.attrs.default, this.get(m)) : null;
      v = typed(v, b.attrs.type, k, b);
      m.memo[memo] = v;
      b.blocks.filter((x) => x.type === 'validation').forEach((x) => { if (v !== UNK && evaluate(x.attrs.condition, this.get(m)) === false) fail('Invalid value for variable', `${evaluate(x.attrs.error_message, this.get(m))}\n\nПеревірку задано в ${x.file}, рядок ${x.line}. Отримано: ${JSON.stringify(list(v))}.`, from?.e || b, about(b)); });
      return v;
    }
    get(m, own = {}) {
      return (r) => {
        const n = r.steps[0]?.a;
        if (r.root === 'var') return { v: this.variable(m, n), used: 1 };
        if (r.root === 'local') { const k = `local.${n}`; if (!(k in m.memo)) { if (m.busy === k) fail('Self-referential local value', `local.${n} посилається на себе.`, r); m.busy = k; m.memo[k] = evaluate(m.locals[n], this.get(m)); } return { v: m.memo[k], used: 1 }; }
        if (r.root === 'module') { const kid = m.kids[n], o = r.steps[1]?.a; return o ? { v: this.output(kid, o), used: 2 } : { v: Object.fromEntries(Object.keys(kid.outs).map((x) => [x, this.output(kid, x)])), used: 1 }; }
        if (r.root === 'each' || r.root === 'count') return { v: own[r.root] ?? fail(`Reference to "${r.root}"`, 'Тут його немає.', r), used: 0 };
        if (r.root === 'path') return { v: { module: m.dir || '.', root: '.', cwd: '/home/engineer/infra' }, used: 0 };
        if (r.root === 'terraform') return { v: { workspace: 'default' }, used: 0 };
        return { v: this.resource(m, `${r.root}.${n}`, r), used: 1 };
      };
    }
    output(m, k) { const memo = `out.${k}`; if (!(memo in m.memo)) m.memo[memo] = evaluate(m.outs[k].attrs.value, this.get(m)); return m.memo[memo]; }
    refresh() {
      this.prior = {};
      this.drift = [];
      Object.entries(this.state.resources).forEach(([a, r]) => {
        const o = this.w.cloud[ck(r.type, r.id)];
        this.log.push(`${a}: Refreshing state... [id=${r.id}]`);
        if (!o) { this.drift.push([a, r, null]); return; }
        const now = { type: r.type, id: r.id, attrs: clone(o.attrs) };
        const T = TYPES[r.type], differs = [...Object.keys(T.attrs), ...Object.keys(T.blocks)].filter((k) => !equal(r.attrs[k], now.attrs[k], T.attrs[k] || { blocks: true }));
        if (differs.length) this.drift.push([a, r, now]);
        this.prior[a] = now;
      });
    }
    move() {
      this.from = {};
      const shift = (from, to) => Object.keys(this.prior).forEach((a) => {
        if (!covers(from, a)) return;
        const b = to + a.slice(from.length);
        if (this.prior[b]) { this.warn.push(`Warning: Unresolved resource instance address changes\n\n${a} не перенесено: адреса ${b} у state вже зайнята.`); return; }
        this.prior[b] = this.prior[a]; this.from[b] = this.from[a] || a; delete this.prior[a]; delete this.from[a];
      });
      this.root.all().forEach((m) => m.moved.forEach((b) => shift(m.prefix + addrText(b.attrs.from), m.prefix + addrText(b.attrs.to))));
      this.root.all().forEach((m) => Object.entries(m.res).forEach(([k, b]) => { const a = m.prefix + k; if (b.attrs.count && this.prior[a]) shift(a, `${a}[0]`); else if (!b.attrs.count && !b.attrs.for_each && this.prior[`${a}[0]`] && !this.prior[a]) shift(`${a}[0]`, a); }));
    }
    adopt() {
      this.imported = {}; this.generate = [];
      this.root.imports.forEach((b) => {
        const a = addrText(b.attrs.to), id = evaluate(b.attrs.id, this.get(this.root)), s = splitAddr(a);
        if (this.prior[a]) return;
        if (!s || !TYPES[s.type]) fail('Invalid import address', `Адреса ${a} неправильна.`, b.attrs.to, 'import');
        const m = this.root.all().find((x) => x.prefix === s.prefix), has = m?.res[`${s.type}.${s.name}`];
        const o = cloudFind(this.w, s.type, id) || fail('Cannot import non-existent remote object', `Провайдер не знайшов ${s.type} з ID "${id}". Перевір ID, тип і регіон.`, b.attrs.id, 'import');
        const mine = Object.entries(this.prior).find(([, r]) => r.type === s.type && r.id === o.id);
        if (mine) fail('Resource already managed by Terraform', `${o.id} уже є у state як ${mine[0]}.`, b, 'import');
        if (!has) { if (this.opts.generate) { this.generate.push([s, o]); return; } fail('Configuration for import target does not exist', `Блоку resource "${s.type}" "${s.name}" немає. Напиши його або запусти terraform plan -generate-config-out=generated.tf.`, b, 'import'); }
        this.prior[a] = { type: s.type, id: o.id, attrs: clone(o.attrs) }; this.imported[a] = id;
      });
    }
    resource(m, k, at) {
      const memo = `res.${k}`;
      if (memo in m.memo) return m.memo[memo];
      if (m[`busy ${k}`]) fail('Cycle', `Ресурси посилаються один на одного по колу: ${m.prefix}${k}.`, at);
      m[`busy ${k}`] = true;
      const b = m.res[k], base = m.prefix + k, ctx = about(b);
      let v;
      if (b.attrs.count) {
        const n = evaluate(b.attrs.count, this.get(m));
        if (hasUnk(n)) fail('Invalid count argument', 'Значення count має бути відоме до apply.', b.attrs.count, ctx);
        if (typeof n === 'boolean' || !Number.isInteger(Number(n)) || Number(n) < 0) fail('Invalid count argument', 'count має бути цілим числом.', b.attrs.count, ctx);
        v = Array.from({ length: Number(n) }, (_, i) => this.instance(m, b, `${base}[${i}]`, { count: { index: i } }));
      } else if (b.attrs.for_each) {
        const e = b.attrs.for_each, x = evaluate(e, this.get(m));
        if (hasUnk(x)) fail('Invalid for_each argument', 'Ключі for_each мають бути відомі до apply.', e, ctx);
        if (!isObj(x) && !(x instanceof TfSet)) fail('Invalid for_each argument', 'for_each приймає map або set рядків, а тут список. Перетвори його через toset(...).', e, ctx);
        v = Object.fromEntries((x instanceof TfSet ? x.items.map((i) => [String(i), i]) : Object.entries(x)).map(([key, value]) => [key, this.instance(m, b, `${base}[${JSON.stringify(key)}]`, { each: { key, value } })]));
      } else v = this.instance(m, b, base, {});
      m.memo[memo] = v;
      return v;
    }
    /* З -target у план ідуть сама ціль і все, від чого вона залежить, але не сусідні екземпляри того ж ресурсу. */
    wants(a) { const T = this.opts.targets, { base } = splitAddr(a); return !T?.length || T.some((t) => covers(t, a)) || !T.some((t) => covers(base, t)); }
    instance(m, b, a, own) {
      const T = TYPES[b.labels[0]], ctx = about(b), get = this.get(m, own), prior = this.prior[a], P = prior?.attrs;
      const life = b.blocks.find((x) => x.type === 'lifecycle')?.attrs || {};
      const want = {};
      const take = (S, body, old) => {
        const o = {};
        Object.entries(S.attrs).forEach(([k, d]) => {
          let v = body.attrs[k] ? coerce(evaluate(body.attrs[k], get), d, k, body.attrs[k], ctx) : null;
          if (v === null) v = d.comp ? (old ? old[k] ?? null : UNK) : d.def ?? null;
          o[k] = v;
        });
        return o;
      };
      if (b.attrs.depends_on) refs(b.attrs.depends_on).forEach((r) => (r.root === 'module' ? 0 : this.resource(m, `${r.root}.${r.steps[0].a}`, r)));
      Object.assign(want, take(T, b, P));
      Object.entries(T.blocks).forEach(([k, D]) => { const l = b.blocks.filter((x) => x.type === k).map((x) => take(D, x)); want[k] = l.length || !D.comp ? l : P ? P[k] : []; });
      if (b.labels[0] === 'aws_s3_bucket_versioning') want.arn = null;
      this.seen = this.seen || {}; this.seen[a] = true;
      if (life.ignore_changes && P) { const all = life.ignore_changes.k === 'ref'; (all ? Object.keys(want) : life.ignore_changes.items.map((x) => x.root || x.v)).forEach((k) => { want[k] = P[k]; }); }
      const D = (k) => T.attrs[k] || { blocks: true };
      const diff = P ? Object.keys(want).filter((k) => !equal(P[k], want[k], D(k))) : Object.keys(want);
      const forced = P ? diff.filter((k) => T.attrs[k]?.force) : [];
      const again = P && this.opts.replace?.includes(a);
      let op = !P ? 'create' : forced.length || again ? 'replace' : diff.length ? 'update' : 'noop';
      if (!this.wants(a)) { if (P) return P; op = 'skip'; return { ...want, id: UNK }; }
      if (this.opts.destroy) return P || want;
      if (op === 'create' || op === 'replace') Object.entries(T.attrs).forEach(([k, d]) => { if (d.comp && !(b.attrs[k] && want[k] !== null)) want[k] = k === 'arn' && want.arn === null ? null : UNK; });
      const ch = { op, a, type: b.labels[0], prior: P, id: prior?.id, want, diff, forced, again, cbd: life.create_before_destroy?.v === true, from: this.from[a], imported: this.imported[a] };
      if (life.prevent_destroy?.v === true && op === 'replace') fail('Instance cannot be destroyed', `${a} має lifecycle.prevent_destroy, але план хоче його перестворити${forced.length ? ` через зміну ${forced.join(', ')}` : ''}. Прибери цю зміну або свідомо зніми захист.`, b, ctx);
      if (op !== 'noop' || ch.from || ch.imported) this.changes.push(ch);
      return this.act ? this.act(ch) : { ...want };
    }
    go() {
      const mods = this.root.all();
      mods.forEach((m) => Object.entries(m.res).forEach(([k, b]) => { const base = m.prefix + k; if (!this.opts.targets?.length) this.resource(m, k, b); else if (this.opts.targets.some((t) => covers(base, t) || covers(t, base))) { this.resource(m, k, b); } }));
      const T = this.opts.targets;
      Object.entries(this.prior).forEach(([a, r]) => {
        if (this.seen?.[a] && !this.opts.destroy) return;
        if (T?.length && !T.some((t) => covers(t, a))) return;
        const s = splitAddr(a), m = mods.find((x) => x.prefix === s.prefix), b = m?.res[`${s.type}.${s.name}`];
        const gone = mods.flatMap((x) => x.removed.map((y) => [x.prefix + addrText(y.attrs.from), y])).find(([f]) => covers(f, a));
        if (gone && gone[1].blocks.find((x) => x.type === 'lifecycle')?.attrs.destroy?.v === false) { this.changes.push({ op: 'forget', a, type: r.type, prior: r.attrs, id: r.id }); return; }
        if (b?.blocks.find((x) => x.type === 'lifecycle')?.attrs.prevent_destroy?.v === true) fail('Instance cannot be destroyed', `${a} має lifecycle.prevent_destroy, але план хоче його видалити.`, b, about(b));
        this.changes.push({ op: 'delete', a, type: r.type, prior: r.attrs, id: r.id, why: this.opts.destroy ? '' : b ? `(екземпляра ${s.key || 'без ключа'} більше немає в конфігурації)` : `(${s.base} немає в конфігурації)` });
      });
      if (!this.opts.destroy && !T?.length) Object.entries(this.root.outs).forEach(([k, b]) => { this.outputs[k] = { value: list(this.output(this.root, k)), sensitive: b.attrs.sensitive?.v === true }; });
      this.changes.sort((x, y) => (x.a < y.a ? -1 : x.a > y.a ? 1 : 0));
      this.outDiff = T?.length ? [] : [...new Set([...Object.keys(this.state.outputs), ...Object.keys(this.outputs)])].filter((k) => !this.outputs[k] || !this.state.outputs[k] || !equal(this.state.outputs[k].value, this.outputs[k].value)).sort();
      return this;
    }
    count(op) { return this.changes.filter((c) => (op === 'add' ? c.op === 'create' || c.op === 'replace' : op === 'del' ? c.op === 'delete' || c.op === 'replace' : c.op === op)).length; }
    get busy() { return this.changes.length > 0; }
  }
  const raw = (v, b) => { const t = b.attrs.type; if (!t || t.k !== 'call') return v; return evaluate(parseExpr(v), () => fail('Invalid value for input variable', 'Тут можна лише готове значення.')); };
  function typed(v, t, k, b) {
    if (v === null || v === UNK || !t) return v;
    const name = t.k === 'call' ? t.fn : t.root, bad = () => fail('Invalid value for input variable', `Змінна "${k}" має тип ${name}, а значення ${JSON.stringify(list(v))} не підходить.`, b, about(b));
    if (name === 'string') return typeof v === 'object' ? bad() : String(v);
    if (name === 'number') return typeof v === 'object' || v === '' || Number.isNaN(Number(v)) ? bad() : Number(v);
    if (name === 'bool') return v === true || v === 'true' ? true : v === false || v === 'false' ? false : bad();
    if (name === 'list') return Array.isArray(list(v)) ? [...list(v)] : bad();
    if (name === 'set') return Array.isArray(list(v)) ? new TfSet(list(v)) : bad();
    if (name === 'map' || name === 'object') return isObj(v) ? v : bad();
    return v;
  }

  /* Чи виконано terraform init для поточної конфігурації. */
  function ready(w, root) {
    if (!w.backend) fail('Inconsistent dependency lock file', 'Провайдер registry.terraform.io/hashicorp/aws ще не встановлено.\n\nСпершу запусти: terraform init');
    const key = backendKey(root.backend);
    if (key !== w.backend) fail(w.backend === 'local' ? 'Backend initialization required, please run "terraform init"' : 'Backend configuration changed', 'Причина: блок backend змінився після останнього init.\n\nЗапусти terraform init, щоб Terraform підхопив новий backend.');
    const missing = root.all().find((m) => m.parent && !w.modules.includes(m.prefix));
    if (missing) fail('Module not installed', 'Цей модуль ще не встановлено. Запусти terraform init.', missing.call, about(missing.call));
  }

  // ---------- вивід ----------
  const q = (v) => (v === UNK ? '(known after apply)' : typeof v === 'string' ? JSON.stringify(v) : String(v));
  const keyq = (k) => JSON.stringify(k);
  function show(v, pad, sign = '') {
    const s = sign ? `${sign} ` : '';
    if (Array.isArray(v)) return v.length ? `[\n${v.map((x) => `${pad}    ${s}${show(x, `${pad}    `, sign)},`).join('\n')}\n${pad}${sign ? '  ' : ''}]` : '[]';
    if (isObj(v)) { const k = Object.keys(v).filter((x) => v[x] !== null).sort(), w = Math.max(0, ...k.map((x) => keyq(x).length)); return k.length ? `{\n${k.map((x) => `${pad}    ${s}${keyq(x).padEnd(w)} = ${show(v[x], `${pad}    `, sign)}`).join('\n')}\n${pad}${sign ? '  ' : ''}}` : '{}'; }
    return q(v);
  }
  const block = (name, o, pad, sign) => { const k = Object.keys(o).filter((x) => o[x] !== null && o[x] !== ''), w = Math.max(...k.map((x) => x.length)); return [`${pad}${sign} ${name} {`, ...k.map((x) => `${pad}    ${sign} ${x.padEnd(w)} = ${show(o[x], `${pad}    `, sign)}`), `${pad}  }`]; };
  function changed(name, w, a, b, pad, tail) {
    const head = `${pad}~ ${name.padEnd(w)} = `;
    if (isObj(a) || isObj(b)) {
      if (b === UNK) return [`${head}${show(a, pad)} -> (known after apply)${tail}`];
      const A = a || {}, B = b || {}, ks = [...new Set([...Object.keys(A), ...Object.keys(B)])].sort(), kw = Math.max(...ks.map((k) => keyq(k).length)), same = ks.filter((k) => A[k] === B[k]).length;
      return [`${head}{${tail}`, ...ks.filter((k) => A[k] !== B[k]).map((k) => (!(k in A) ? `${pad}    + ${keyq(k).padEnd(kw)} = ${q(B[k])}` : !(k in B) ? `${pad}    - ${keyq(k).padEnd(kw)} = ${q(A[k])} -> null` : `${pad}    ~ ${keyq(k).padEnd(kw)} = ${q(A[k])} -> ${q(B[k])}`)), ...(same ? [`${pad}      # (незмінних елементів приховано: ${same})`] : []), `${pad}  }`];
    }
    if (Array.isArray(a) || Array.isArray(b)) {
      if (b === UNK) return [`${head}${show(a, pad)} -> (known after apply)${tail}`];
      const A = a || [], B = b || [];
      return [`${head}[${tail}`, ...A.filter((x) => !B.includes(x)).map((x) => `${pad}    - ${q(x)},`), ...B.filter((x) => !A.includes(x)).map((x) => `${pad}    + ${q(x)},`), `${pad}  ]`];
    }
    if (a === null) return [`${pad}+ ${name.padEnd(w)} = ${show(b, pad, '+')}${tail}`];
    return [`${head}${q(a)} -> ${b === null ? 'null' : q(b)}${tail}`];
  }
  function describe(c) {
    const T = TYPES[c.type], names = Object.keys(T.attrs).filter((k) => k !== 'id').sort(), s = splitAddr(c.a), L = [];
    const verb = { create: 'will be created', update: 'will be updated in-place', delete: 'will be destroyed', replace: c.again && !c.forced.length ? 'will be replaced, as requested' : 'must be replaced', noop: c.imported ? 'will be imported' : `has moved to ${c.a}`, forget: 'will no longer be managed by Terraform, but will not be destroyed' }[c.op];
    L.push(`  # ${c.op === 'noop' && !c.imported ? c.from : c.a} ${verb}`);
    if (c.from && c.op !== 'noop') L.push(`  # (moved from ${c.from})`);
    if (c.imported && c.op !== 'noop') L.push(`  # (imported from "${c.imported}")`);
    if (c.why) L.push(`  # ${c.why}`);
    const mark = { create: '  +', update: '  ~', delete: '  -', replace: c.cbd ? '+/-' : '-/+', noop: '   ', forget: '  .' }[c.op];
    L.push(`${mark} resource "${c.type}" "${s.name}" {`);
    const pad = '      ';
    if (c.op === 'create') {
      const on = ['id', ...names].sort().filter((k) => c.want[k] !== null && !(isObj(c.want[k]) && !Object.keys(c.want[k]).length)), w = Math.max(...on.map((k) => k.length));
      on.forEach((k) => L.push(`${pad}+ ${k.padEnd(w)} = ${show(c.want[k], pad, '+')}`));
      Object.keys(T.blocks).forEach((k) => c.want[k].forEach((o) => L.push('', ...block(k, o, pad, '+'))));
    } else if (c.op === 'delete' || c.op === 'noop' || c.op === 'forget') {
      const g = c.op === 'delete' ? '- ' : '  ', on = ['id', ...names].sort().filter((k) => c.prior[k] !== null && !(isObj(c.prior[k]) && !Object.keys(c.prior[k]).length)), some = c.op === 'delete' ? on : on.filter((k) => k === 'id' || k === T.name || k === 'tags'), w = Math.max(...some.map((k) => k.length));
      some.forEach((k) => L.push(`${pad}${g}${k.padEnd(w)} = ${show(c.prior[k], pad, c.op === 'delete' ? '-' : ' ')}${c.op === 'delete' ? ' -> null' : ''}`));
      if (c.op === 'delete') Object.keys(T.blocks).forEach((k) => (c.prior[k] || []).forEach((o) => L.push('', ...block(k, o, pad, '-'))));
      if (on.length > some.length) L.push(`${pad}  # (незмінних атрибутів приховано: ${on.length - some.length})`);
    } else {
      const diff = Object.keys(T.attrs).filter((k) => !(c.prior[k] === null && c.want[k] === null) && !equal(c.prior[k], c.want[k], T.attrs[k])).sort(), on = [...new Set(['id', ...diff])].sort(), w = Math.max(...on.map((k) => k.length));
      on.forEach((k) => { if (!diff.includes(k)) L.push(`${pad}  ${k.padEnd(w)} = ${q(c.prior[k])}`); else L.push(...changed(k, w, c.prior[k] ?? null, c.want[k], pad, c.forced.includes(k) ? ' # forces replacement' : '')); });
      const rest = names.filter((k) => !on.includes(k) && c.prior[k] !== null).length;
      if (rest) L.push(`${pad}  # (незмінних атрибутів приховано: ${rest})`);
      Object.keys(T.blocks).forEach((k) => {
        const id = (o) => JSON.stringify(norm([o], { blocks: true })), A = c.prior[k] || [], B = c.want[k] || [], a = A.map(id), b = B.map(id);
        A.forEach((o, i) => { if (!b.includes(a[i])) L.push('', ...block(k, o, pad, '-')); });
        B.forEach((o, i) => { if (!a.includes(b[i])) L.push('', ...block(k, o, pad, '+')); });
      });
    }
    L.push('    }');
    return L.join('\n');
  }
  function summary(r) {
    const im = Object.keys(r.imported).length, fg = r.count('forget');
    return `Plan: ${im ? `${im} to import, ` : ''}${r.count('add')} to add, ${r.count('update')} to change, ${r.count('del')} to destroy${fg ? `, ${fg} to forget` : ''}.`;
  }
  function outLines(r) {
    return r.outDiff.map((k) => { const a = r.state.outputs[k], b = r.outputs[k], hide = (o) => (o.sensitive ? '(sensitive value)' : show(o.value, '    ')); return !b ? `  - ${k} = ${hide(a)} -> null` : !a ? `  + ${k} = ${hide(b)}` : `  ~ ${k} = ${hide(a)} -> ${hide(b)}`; });
  }
  function planText(r) {
    const L = [...r.log, ''], ops = new Set(r.changes.map((c) => (c.op === 'replace' && c.cbd ? 'cbd' : c.op)));
    if (!r.busy && !r.outDiff.length) return [...L, 'No changes. Your infrastructure matches the configuration.', '', 'Terraform порівняв справжню інфраструктуру з конфігурацією і не знайшов, що змінювати.', ...tail(r)].join('\n');
    if (r.busy) {
      if (r.changes.some((c) => c.op !== 'noop')) L.push('Terraform used the selected providers to generate the following execution plan. Resource actions are indicated with the following symbols:');
      [['create', '  + create'], ['update', '  ~ update in-place'], ['delete', '  - destroy'], ['replace', '-/+ destroy and then create replacement'], ['cbd', '+/- create replacement and then destroy']].forEach(([k, t]) => { if (ops.has(k)) L.push(t); });
      if (L[L.length - 1]) L.push('');
      L.push('Terraform will perform the following actions:', '', r.changes.map(describe).join('\n\n'), '', summary(r));
    }
    const o = outLines(r);
    if (o.length) L.push('', 'Changes to Outputs:', ...o);
    if (!r.busy) L.push('', 'Зміняться лише outputs у state. Справжня інфраструктура лишиться як є.');
    return [...L, ...tail(r)].join('\n');
  }
  const tail = (r) => [...(r.opts.targets?.length ? ['', box('Warning: Resource targeting is in effect\n\nПлан створено з -target, тож він охоплює не всю конфігурацію. Це засіб для винятків, а не для щоденної роботи.')] : []), ...r.warn.map((x) => `\n${box(x)}`)];
  const box = (t) => ['╷', ...t.split('\n').map((l) => `│ ${l}`), '╵'].join('\n');
  function errText(e, files) {
    if (e.list) return e.list.map((x) => errText(x, files)).join('\n');
    const L = [`Error: ${e.title}`], n = e.node;
    if (n?.file && n.line) { const src = (files[n.file] || '').split('\n')[n.line - 1]; L.push('', `  on ${n.file} line ${n.line}${e.ctx ? `, in ${e.ctx}` : ''}:`, ...(src === undefined ? [] : [`  ${n.line}: ${src}`])); }
    if (e.detail) L.push('', e.detail);
    return box(L.join('\n'));
  }

  // ---------- apply ----------
  const stateOf = (w) => (w.states[w.backend] = w.states[w.backend] || { serial: 0, resources: {}, outputs: {} });
  function apply(w, opts) {
    const plan = new Run(w, opts).go(), S = stateOf(w), L = [];
    const done = { add: 0, upd: 0, del: 0, imp: Object.keys(plan.imported).length };
    const took = (c) => `after ${{ aws_db_instance: 214, aws_instance: 13, aws_s3_bucket: 2 }[c.type] || 1}s`.replace('214s', '3m34s');
    S.resources = Object.fromEntries(Object.entries(plan.prior).map(([a, r]) => [a, clone(r)]));
    S.serial++;
    const drop = (c, id = c.id) => { L.push(`${c.a}: Destroying... [id=${id}]`); cloudDelete(w, c.type, id); L.push(`${c.a}: Destruction complete ${took(c)}`); done.del++; };
    try {
      plan.changes.filter((c) => c.op === 'forget').forEach((c) => { delete S.resources[c.a]; });
      plan.changes.filter((c) => c.op === 'delete' || (c.op === 'replace' && !c.cbd)).sort((x, y) => RANK.indexOf(y.type) - RANK.indexOf(x.type)).forEach((c) => { drop(c); delete S.resources[c.a]; });
      if (!opts.destroy) {
        const old = {};
        const fresh = Object.fromEntries(plan.changes.filter((c) => c.op === 'replace' && c.cbd).map((c) => [c.a, c]));
        const run = new Run(w, { ...opts, replace: [] }, (c) => {
          if (c.op === 'noop') return c.want;
          if (c.op === 'create' || c.op === 'replace') {
            if (fresh[c.a]) old[c.a] = { ...c, id: fresh[c.a].id };
            const want = Object.fromEntries(Object.entries(c.want).filter(([, v]) => v !== UNK));
            L.push(`${c.a}: Creating...`);
            const attrs = cloudCreate(w, c.type, want);
            S.resources[c.a] = { type: c.type, id: attrs.id, attrs };
            L.push(`${c.a}: Creation complete ${took(c)} [id=${attrs.id}]`); done.add++;
            return attrs;
          }
          L.push(`${c.a}: Modifying... [id=${c.id}]`);
          const attrs = cloudUpdate(w, c.type, c.id, Object.fromEntries(c.diff.map((k) => [k, c.want[k]])), c.diff);
          S.resources[c.a] = { type: c.type, id: c.id, attrs };
          L.push(`${c.a}: Modifications complete ${took(c)} [id=${c.id}]`); done.upd++;
          return attrs;
        });
        run.go();
        Object.values(old).forEach((c) => drop(c));
        if (!opts.targets?.length) S.outputs = run.outputs;
      } else if (!opts.targets?.length) S.outputs = {};
    } catch (e) {
      if (!(e instanceof TfError)) throw e;
      return { text: [...L, '', errText(e, opts.files || w.files), '', 'Apply перервано. Те, що вже виконано, записано у state.'].join('\n'), failed: true };
    }
    const outs = Object.entries(S.outputs);
    L.push('', `${opts.destroy ? 'Destroy' : 'Apply'} complete! Resources: ${done.imp ? `${done.imp} imported, ` : ''}${opts.destroy ? '' : `${done.add} added, ${done.upd} changed, `}${done.del} destroyed.`);
    if (outs.length) L.push('', 'Outputs:', '', ...outs.map(([k, o]) => `${k} = ${o.sensitive ? '<sensitive>' : show(o.value, '')}`));
    return { text: L.join('\n') };
  }

  // ---------- команди ----------
  const usage = (m) => { throw new TfError(m, ''); };
  const LOCK_INFO = (l) => `Lock Info:\n  ID:        ${l.ID}\n  Path:      ${l.Path}\n  Operation: ${l.Operation}\n  Who:       ${l.Who}\n  Version:   ${VERSION}\n  Created:   ${l.Created}`;
  function locked(w, f) { const l = w.locks?.[w.backend]; if (l && f.lock !== 'false') fail('Error acquiring the state lock', `Error message: operation error S3: PutObject, StatusCode: 412, api error PreconditionFailed\n${LOCK_INFO(l)}\n\nTerraform блокує state, щоб двоє не змінювали його одночасно. Спершу з’ясуй, чи операція власника ще триває.`); }
  function flags(a) {
    const pos = [], f = { vars: [], targets: [], replace: [] }, BOOL = ['auto-approve', 'destroy', 'refresh-only', 'json', 'raw', 'check', 'recursive', 'diff', 'migrate-state', 'reconfigure', 'upgrade', 'force', 'no-color', 'compact-warnings', 'help', 'force-copy', 'detailed-exitcode'];
    for (let i = 0; i < a.length; i++) {
      const m = a[i].match(/^--?([a-z][\w-]*)(?:=([\s\S]*))?$/);
      if (!m) { pos.push(a[i]); continue; }
      const v = m[2] ?? (BOOL.includes(m[1]) ? 'true' : a[++i] ?? usage(`Прапорець -${m[1]} потребує значення.`));
      if (m[1] === 'var') f.vars.push(['var', v]); else if (m[1] === 'var-file') f.vars.push(['file', v]); else if (m[1] === 'target') f.targets.push(v); else if (m[1] === 'replace') f.replace.push(v); else f[m[1]] = v;
    }
    return { pos, f };
  }
  const options = (f) => ({ vars: f.vars, targets: f.targets, replace: f.replace, destroy: f.destroy === 'true', generate: f['generate-config-out'] });
  const only = (f, allowed, cmd) => { const bad = Object.keys(f).find((k) => ![...allowed, 'vars', 'targets', 'replace', 'no-color', 'input', 'compact-warnings', 'parallelism'].includes(k)); if (bad) usage(`Прапорця -${bad} у terraform ${cmd} немає (або симулятор його не знає).`); };

  function init(w, f, ask) {
    const root = new Module(w.files, '', '', null, null), key = backendKey(root.backend), L = ['Initializing the backend...'], from = w.backend || 'local';
    const finish = () => {
      w.backend = key;
      if (key !== 'local' && from !== key) L.push('', 'Successfully configured the backend "s3"! Terraform will automatically use this backend unless the backend configuration changes.');
      w.modules = root.all().filter((m) => m.parent).map((m) => m.prefix);
      if (w.modules.length) L.push('Initializing modules...', ...root.all().filter((m) => m.parent).map((m) => `- ${m.prefix.slice(7, -1)} in ${m.dir}`));
      L.push('Initializing provider plugins...', w.files['.terraform.lock.hcl'] === undefined ? `- Installing hashicorp/aws v${PROVIDER}...\n- Installed hashicorp/aws v${PROVIDER} (signed by HashiCorp)\nTerraform has created a lock file .terraform.lock.hcl to record the provider selections it made above. Include this file in your version control repository.` : `- Reusing previous version of hashicorp/aws from the dependency lock file\n- Using previously-installed hashicorp/aws v${PROVIDER}`, '', 'Terraform has been successfully initialized!');
      w.files['.terraform.lock.hcl'] = w.files['.terraform.lock.hcl'] ?? `provider "registry.terraform.io/hashicorp/aws" {\n  version     = "${PROVIDER}"\n  constraints = "~> 6.0"\n}\n`;
      return L.join('\n');
    };
    if (key !== 'local') { const b = root.backend.attrs.bucket; if (!w.cloud[ck('aws_s3_bucket', b.v)]) fail(`Failed to get existing workspaces: S3 bucket "${b.v}" does not exist.`, 'Бакет для state має існувати до init: сам backend його не створює.', b, 'backend "s3"'); }
    const has = w.states[from] && (Object.keys(w.states[from].resources).length || w.states[from].serial);
    if (from === key || !has) return finish();
    if (f.reconfigure) return finish();
    if (w.backend !== 'local' && !f['migrate-state']) fail('Backend configuration changed', 'Щоб перенести state на нове місце, запусти terraform init -migrate-state. Щоб просто підключити новий backend без перенесення, terraform init -reconfigure.');
    const copy = (yes) => {
      if (yes && w.states[key]?.serial) fail('State already exists', `За адресою ${key} уже лежить інший state. Симулятор не перезаписує його.`);
      if (yes) { w.states[key] = clone(w.states[from]); if (from === 'local') { w.states['backup'] = w.states.local; delete w.states.local; } }
      return finish();
    };
    if (f['force-copy']) return copy(true);
    return ask(`${L.splice(0).join('\n')}\nDo you want to copy existing state to the new backend?\n  Pre-existing state was found while migrating the previous "${from === 'local' ? 'local' : 's3'}" backend to the newly configured "${key === 'local' ? 'local' : 's3'}" backend. Do you want to copy this state to the new backend? Enter "yes" to copy and "no" to start with an empty state.`, (x) => copy(x === 'yes'));
  }

  const body = (type, a, T = TYPES[type]) => {
    const names = Object.keys(T.attrs).filter((k) => a[k] !== null && a[k] !== undefined && !(isObj(a[k]) && !Object.keys(a[k]).length)).sort(), w = Math.max(...names.map((k) => k.length));
    return [...names.map((k) => `    ${k.padEnd(w)} = ${show(a[k], '    ')}`), ...Object.keys(T.blocks).flatMap((k) => (a[k] || []).flatMap((o) => { const on = Object.keys(o).filter((x) => o[x] !== null && o[x] !== ''), n = Math.max(...on.map((x) => x.length)); return ['', `    ${k} {`, ...on.map((x) => `        ${x.padEnd(n)} = ${show(o[x], '        ')}`), '    }']; }))].join('\n');
  };
  const generated = (l) => '# __generated__ by Terraform\n# Please review these resources and move them into your main configuration files.\n\n' + l.map(([s, o]) => {
    const T = TYPES[s.type], hcl = (v) => (Array.isArray(v) ? `[${v.map(q).join(', ')}]` : isObj(v) ? `{\n${Object.keys(v).sort().map((k) => `${/^[\w-]+$/.test(k) ? k : keyq(k)} = ${q(v[k])}`).join('\n')}\n}` : q(v));
    const lines = Object.entries(T.attrs).filter(([k, d]) => !['id', 'arn', 'endpoint'].includes(k) && o.attrs[k] !== null && !(isObj(o.attrs[k]) && !Object.keys(o.attrs[k]).length) && !(d.def !== undefined && o.attrs[k] === d.def && k !== 'description')).map(([k]) => `${k} = ${hcl(o.attrs[k])}`);
    Object.keys(T.blocks).forEach((k) => (o.attrs[k] || []).forEach((x) => lines.push('', `${k} {`, ...Object.entries(x).filter(([, v]) => v !== null && v !== '').map(([n, v]) => `${n} = ${hcl(v)}`), '}')));
    return `# __generated__ by Terraform from ${JSON.stringify(o.attrs[T.name] || o.id)}\nresource "${s.type}" "${s.name}" {\n${lines.join('\n')}\n}\n`;
  }).join('\n');

  const HELP = ['Usage: terraform <команда>', '', '  init          підготувати теку: backend, модулі, провайдери', '  validate      перевірити конфігурацію', '  plan          показати, що зміниться (-out, -var, -var-file, -target, -replace, -destroy, -refresh-only)', '  apply         виконати зміни', '  destroy       видалити все, чим керує ця конфігурація', '  fmt           вирівняти файли', '  output        показати outputs', '  show          показати state або збережений план', '  state         list | show | mv | rm', '  import        додати наявний ресурс у state', '  force-unlock  зняти завислий замок', '  version'].join('\n');

  /* ask(питання, далі) ставить питання в термінал; далі отримає наступний рядок. */
  function terraform(w, argv, ask) {
    const [cmd, ...rest] = argv, { pos, f } = flags(rest), S = () => w.states[w.backend || 'local'];
    if (!cmd || cmd === '-help' || cmd === '--help' || cmd === 'help' || f.help) return HELP;
    if (cmd === 'version' || cmd === '-version' || cmd === '--version') return `Terraform v${VERSION}\non linux_amd64${w.backend ? `\n+ provider registry.terraform.io/hashicorp/aws v${PROVIDER}` : ''}`;
    if (cmd === 'fmt') { const names = Object.keys(w.files).filter((p) => /\.(tf|tfvars)$/.test(p) && (f.recursive || !p.includes('/')) && (!pos[0] || pos[0] === '.' || p === pos[0])), bad = names.filter((p) => { parse(w.files[p], p); return fmt(w.files[p]) !== w.files[p]; }); if (!f.check) bad.forEach((p) => { w.files[p] = fmt(w.files[p]); }); return bad.join('\n'); }
    if (!Object.keys(w.files).some((p) => /^[^/]+\.tf$/.test(p)) && !['output', 'show', 'state'].includes(cmd)) fail('No configuration files', 'У цій теці немає файлів .tf.');
    if (cmd === 'init') { only(f, ['migrate-state', 'reconfigure', 'upgrade', 'force-copy', 'backend'], cmd); return init(w, f, ask); }
    if (cmd === 'validate') { const r = new Module(w.files, '', '', null, null); if (!w.backend) ready(w, r); const miss = r.all().find((m) => m.parent && !w.modules.includes(m.prefix)); if (miss) ready({ ...w, backend: backendKey(r.backend) }, r); const e = validate(r); if (e.length) throw Object.assign(new TfError(''), { list: e }); return 'Success! The configuration is valid.'; }
    if (cmd === 'plan') {
      only(f, ['out', 'destroy', 'refresh-only', 'lock', 'generate-config-out', 'detailed-exitcode', 'refresh'], cmd);
      if (pos.length) usage(`Зайвий аргумент "${pos[0]}". plan не приймає назв файлів чи ресурсів, для ресурсу є -target=адреса.`);
      locked(w, f);
      const o = options(f), r = new Run(w, o);
      if (f['refresh-only']) return driftText(r);
      if (r.generate.length) {
        const file = joinPath('', f['generate-config-out']);
        if (w.files[file] !== undefined) fail('Target generated file already exists', `Файл ${file} уже існує. Видали його або вкажи іншу назву.`);
        w.files[file] = fmt(generated(r.generate));
        return `${planText(new Run(w, { ...o, generate: null }).go())}\n\n${box(`Warning: Config generation is experimental\n\nКонфігурацію записано у ${file}. Переглянь її, прибери зайве й перенеси у свої файли.`)}`;
      }
      r.go();
      let text = planText(r);
      if (f.out) { w.plans = w.plans || {}; w.plans[joinPath('', f.out)] = { opts: { ...o, files: { ...w.files } }, serial: S()?.serial || 0, text }; w.files[joinPath('', f.out)] = '(двійковий файл плану, читай його через terraform show)\n'; text += `\n\nSaved the plan to: ${f.out}\n\nTo perform exactly these actions, run:\n    terraform apply "${f.out}"`; } else if (r.busy) text += '\n\nNote: план не збережено через -out, тож apply порахує його заново.';
      return text;
    }
    if (cmd === 'apply' || cmd === 'destroy') {
      only(f, ['auto-approve', 'destroy', 'refresh-only', 'lock'], cmd);
      locked(w, f);
      if (pos[0]) {
        const p = w.plans?.[joinPath('', pos[0])];
        if (!p || w.files[joinPath('', pos[0])] === undefined) fail('Failed to load plan', `"${pos[0]}" не збережений план. Щоб застосувати поточну конфігурацію, запусти terraform apply без назв файлів.`);
        if ((S()?.serial || 0) !== p.serial) fail('Saved plan is stale', 'Після створення плану state змінився. Зроби новий terraform plan -out=…');
        return apply(w, p.opts).text.trimStart();
      }
      const o = { ...options(f), destroy: cmd === 'destroy' || f.destroy === 'true' }, r = new Run(w, o);
      if (f['refresh-only']) { const go = () => { const s = stateOf(w); s.resources = Object.fromEntries(Object.entries(r.prior).map(([a, x]) => [r.from[a] || a, clone(x)])); s.serial++; return 'Apply complete! Resources: 0 added, 0 changed, 0 destroyed.'; }; if (!r.drift.length || f['auto-approve']) { go(); return `${driftText(r)}${r.drift.length ? '\n\nState оновлено.' : ''}`; } return ask(`${driftText(r)}\n\nWould you like to update the Terraform state to reflect these detected changes?\n  Only 'yes' will be accepted to confirm.`, (x) => (x === 'yes' ? go() : 'Apply cancelled.')); }
      r.go();
      if (!r.busy && !r.outDiff.length) return o.destroy ? 'No changes. No objects need to be destroyed.' : `${planText(r)}\n\nApply complete! Resources: 0 added, 0 changed, 0 destroyed.`;
      if (f['auto-approve']) return `${planText(r)}\n${apply(w, o).text}`;
      return ask(`${planText(r)}\n\nDo you ${o.destroy ? 'really want to destroy all resources' : 'want to perform these actions'}?\n  Only 'yes' will be accepted to approve.`, (x) => (x === 'yes' ? apply(w, o).text : `${o.destroy ? 'Destroy' : 'Apply'} cancelled.`));
    }
    if (cmd === 'output') {
      const o = S()?.outputs || {};
      if (!pos[0]) return Object.keys(o).length ? Object.entries(o).map(([k, x]) => `${k} = ${x.sensitive ? '<sensitive>' : show(x.value, '')}`).join('\n') : box('Warning: No outputs found\n\nУ state немає outputs. Після додавання блоку output потрібен apply.');
      const x = o[pos[0]] || fail(`Output "${pos[0]}" not found`, 'Такого output у state немає. Якщо він щойно з’явився в конфігурації, спершу зроби terraform apply.');
      return f.raw ? String(x.value) : f.json ? JSON.stringify(x.value) : show(x.value, '');
    }
    if (cmd === 'show') { if (pos[0]) return (w.plans?.[joinPath('', pos[0])] || fail('Failed to read the given file as a state or plan file', `"${pos[0]}" не збережений план.`)).text; const r = S()?.resources || {}; return Object.keys(r).length ? Object.keys(r).sort().map((a) => one(a, r[a])).join('\n\n') : 'The state file is empty. No resources are represented.'; }
    if (cmd === 'state') return stateCmd(w, pos, f, S());
    if (cmd === 'import') {
      if (pos.length !== 2) usage('Потрібно: terraform import <адреса> <ID>');
      locked(w, f);
      const s = splitAddr(pos[0]) || usage(`Адреса "${pos[0]}" неправильна.`), r = new Run(w, options(f)), m = r.root.all().find((x) => x.prefix === s.prefix);
      if (!m?.res[`${s.type}.${s.name}`]) fail(`resource address "${pos[0]}" does not exist in the configuration`, `Спершу додай блок resource "${s.type}" "${s.name}" у конфігурацію.`);
      const st = stateOf(w), o = cloudFind(w, s.type, pos[1]) || fail('Cannot import non-existent remote object', `Провайдер не знайшов ${s.type} з ID "${pos[1]}".`);
      if (st.resources[pos[0]]) fail('Resource already managed by Terraform', `Адреса ${pos[0]} у state вже зайнята.`);
      const mine = Object.entries(st.resources).find(([, x]) => x.type === s.type && x.id === o.id);
      if (mine) fail('Resource already managed by Terraform', `${o.id} уже є у state як ${mine[0]}.`);
      st.resources[pos[0]] = { type: s.type, id: o.id, attrs: clone(o.attrs) }; st.serial++;
      return `${pos[0]}: Importing from ID "${pos[1]}"...\n${pos[0]}: Import prepared!\n${pos[0]}: Refreshing state... [id=${o.id}]\n\nImport successful!\n\nТепер запусти terraform plan: конфігурація має збігтися зі справжнім ресурсом.`;
    }
    if (cmd === 'force-unlock') {
      const l = w.locks?.[w.backend];
      if (!pos[0]) usage('Потрібно: terraform force-unlock <LOCK_ID>. ID є в повідомленні про замок.');
      if (!l) fail('Failed to unlock state', 'Замка немає, state вільний.');
      if (l.ID !== pos[0]) fail('Failed to unlock state', `lock ID "${pos[0]}" does not match existing lock ID "${l.ID}"\n${LOCK_INFO(l)}`);
      const go = () => { delete w.locks[w.backend]; return 'Terraform state has been successfully unlocked!\n\nThe state has been unlocked, and Terraform commands should now be able to obtain a new lock on the remote state.'; };
      return f.force ? go() : ask('Do you really want to force-unlock?\n  Terraform will remove the lock on the remote state.\n  This will allow local Terraform commands to modify this state, even though it may still be in use. Only \'yes\' will be accepted to confirm.', (x) => (x === 'yes' ? go() : 'force-unlock cancelled.'));
    }
    if (cmd === 'refresh') usage('terraform refresh застаріла: вона міняє state без перегляду. Візьми terraform apply -refresh-only.');
    if (cmd === 'taint') usage('terraform taint застаріла. Візьми terraform apply -replace=<адреса>.');
    if (cmd === 'workspace') return pos[0] === 'show' ? 'default' : pos[0] === 'list' ? '* default' : usage('Інших workspace у симуляторі немає.');
    return usage(`Terraform has no command named "${cmd}" (або симулятор її не знає). Список: terraform -help`);
  }
  const one = (a, r) => { const s = splitAddr(a); return `# ${a}:\nresource "${r.type}" "${s.name}" {\n${body(r.type, r.attrs)}\n}`; };
  function driftText(r) {
    if (!r.drift.length) return [...r.log, '', 'No changes. Your infrastructure still matches the configuration.', '', 'State збігається зі справжньою інфраструктурою.'].join('\n');
    return [...r.log, '', 'Note: Objects have changed outside of Terraform', '', 'Terraform виявив зміни, зроблені поза ним після останнього apply:', '', r.drift.map(([a, was, now]) => {
      if (!now) return `  # ${a} has been deleted\n  - resource "${was.type}" "${splitAddr(a).name}" {\n      - id = ${q(was.id)} -> null\n    }`;
      const T = TYPES[was.type], diff = [...Object.keys(T.attrs), ...Object.keys(T.blocks)].filter((k) => !equal(was.attrs[k], now.attrs[k], T.attrs[k] || { blocks: true }));
      return describe({ op: 'update', a, type: was.type, prior: was.attrs, want: now.attrs, id: was.id, diff, forced: [] }).replace('will be updated in-place', 'has changed');
    }).join('\n\n'), '', 'Це план -refresh-only: він оновить лише state і нічого не змінить у хмарі.'].join('\n');
  }
  function stateCmd(w, [sub, ...a], f, st) {
    const R = st?.resources || {};
    const need = () => { if (!st || !Object.keys(R).length) fail('No state file was found!', 'State порожній: terraform apply ще не запускали або backend не ініціалізовано.'); };
    if (sub === 'list') { need(); return Object.keys(R).filter((x) => !a.length || a.some((t) => covers(t, x))).sort().join('\n'); }
    if (sub === 'show') { need(); if (!a[0]) usage('Потрібно: terraform state show <адреса>'); return one(a[0], R[a[0]] || fail('No instance found for the given address!', `Адреси ${a[0]} у state немає. Список: terraform state list${/\[\w+\]/.test(a[0]) ? '\nКлюч у лапках треба захистити від shell: \'aws_x.y["key"]\'' : ''}`)); }
    if (sub === 'pull') { need(); return JSON.stringify({ version: 4, terraform_version: VERSION, serial: st.serial, outputs: st.outputs, resources: R }, null, 2); }
    if (sub === 'mv') {
      need(); locked(w, f);
      if (a.length !== 2) usage('Потрібно: terraform state mv <звідки> <куди>');
      const hit = Object.keys(R).filter((x) => covers(a[0], x));
      if (!hit.length) fail('Invalid source address', `Адреси ${a[0]} у state немає.`);
      if (/\[\w*[A-Za-z]\w*\]/.test(a[0] + a[1])) fail('Invalid target address', 'Ключ у дужках має бути в лапках. Захисти їх від shell: \'aws_x.y["key"]\'.');
      const moves = hit.map((x) => [x, a[1] + x.slice(a[0].length)]);
      moves.forEach(([x, y]) => { const s = splitAddr(y); if (!s || s.type !== splitAddr(x).type) fail('Invalid target address', `Не можна перенести ${x} у ${y}: тип ресурсу має збігатися.`); if (R[y]) fail('Invalid target address', `Адреса ${y} уже зайнята.`); });
      moves.forEach(([x, y]) => { R[y] = R[x]; delete R[x]; }); st.serial++;
      return `${moves.map(([x, y]) => `Move "${x}" to "${y}"`).join('\n')}\nSuccessfully moved ${moves.length} object(s).`;
    }
    if (sub === 'rm') {
      need(); locked(w, f);
      const hit = Object.keys(R).filter((x) => a.some((t) => covers(t, x)));
      if (!hit.length) fail('Invalid target address', 'No matching objects found.');
      hit.forEach((x) => delete R[x]); st.serial++;
      return `${hit.map((x) => `Removed ${x}`).join('\n')}\nSuccessfully removed ${hit.length} resource instance(s).`;
    }
    return usage('Є: terraform state list | show | mv | rm | pull');
  }

  /* Для перевірок: план без виводу. Повертає Run або { error }. */
  function plan(w, opts = {}) { try { return new Run(w, opts).go(); } catch (e) { if (e instanceof TfError) return { error: e, busy: true, changes: [] }; throw e; } }
  /* Готує світ: застосовує початкові файли, а потім дає змінити файли й хмару. */
  function world(files, { apply: first = files, before, after } = {}) {
    const w = { files: { ...first }, cloud: {}, states: {}, locks: {}, backend: null, modules: [], events: [], env: {}, n: 0 };
    before?.(w);
    terraform(w, ['init'], (text, next) => next('yes'));
    const r = apply(w, { vars: [] });
    if (r.failed) throw new Error(r.text);
    const lock = w.files['.terraform.lock.hcl'];
    w.files = { ...files, ...(lock ? { '.terraform.lock.hcl': lock } : {}) };
    after?.(w);
    w.events = [];
    return w;
  }
  const empty = (files, prep) => { const w = { files: { ...files }, cloud: {}, states: {}, locks: {}, backend: null, modules: [], events: [], env: {}, n: 0 }; prep?.(w); w.events = []; return w; };

  window.TF = { terraform, plan, world, empty, errText, TYPES, cloudCreate, cloudFind, Module, evaluate, parse };
})();
