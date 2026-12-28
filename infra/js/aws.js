/* Спрощений AWS CLI над хмарою в пам’яті вкладки. Назви команд, параметрів і полів справжні, повідомлення поза ними українською.
 *
 * w.aws = { now, Vpcs, Subnets, RouteTables, NatGateways, Addresses, VpcEndpoints, SecurityGroups, Instances, Volumes, Snapshots,
 *           LoadBalancers, Listeners, TargetGroups, Asgs, Activities, Dbs, DbSnapshots, Buckets, Users, Roles, Profiles, Policies, Events, Costs }
 * Об’єкти мають ту саму форму, що й у відповідях AWS. Поля, які починаються з «_», службові: у вивід вони не потрапляють.
 *
 * window.AWS = { run(w, argv, readFile), host(w, instance, argv), base(over), words(w), egress, connect, s3Allowed, can, health, … } */
(function () {
  class AwsError extends Error {}
  const ACCOUNT = '111122223333', REGION = 'eu-central-1';
  const usage = (m) => { throw new AwsError(`aws: error: ${m}`); };
  let opName = '';
  const fail = (code, msg) => { throw new AwsError(`An error occurred (${code}) when calling the ${opName} operation: ${msg}`); };
  const pascal = (s) => s.split(/[-_]/).map((x) => x[0].toUpperCase() + x.slice(1)).join('');
  function hash(s, n = 17) {
    let out = '', h = 2166136261;
    for (let r = 0; out.length < n; r++) { for (const c of `${r}/${s}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; out += h.toString(16).padStart(8, '0'); }
    return out.slice(0, n);
  }
  const id = (kind, name) => `${kind}-0${hash(`${kind}:${name}`, 16)}`;
  const next = (a, kind) => id(kind, `new-${a.n = (a.n || 0) + 1}`);
  const Name = (name, more = {}) => Object.entries({ Name: name, ...more }).map(([Key, Value]) => ({ Key, Value }));
  const tag = (o, k) => (o.Tags || []).find((t) => t.Key === k)?.Value;
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

  // ---------- --query: підмножина JMESPath ----------
  function jmes(src) {
    const T = [];
    const re = /\s*(?:(\|\||&&|==|!=|<=|>=|\[\?|\[\]|[.,:()[\]{}|&!<>*@])|'((?:\\'|[^'])*)'|`([^`]*)`|"((?:\\"|[^"])*)"|(-?\d+)|([A-Za-z_]\w*))/y;
    const bad = (why) => usage(`Bad value for --query ${src}: ${why}`);
    while (re.lastIndex < src.trimEnd().length) {
      const m = re.exec(src);
      if (!m) bad('не вдалося розібрати вираз');
      if (m[1]) T.push({ t: m[1] }); else if (m[2] !== undefined) T.push({ t: 'lit', v: m[2] }); else if (m[3] !== undefined) { let v = m[3]; try { v = JSON.parse(v); } catch (e) { /* лишаємо рядком */ } T.push({ t: 'lit', v }); } else if (m[4] !== undefined) T.push({ t: 'id', v: m[4] }); else if (m[5]) T.push({ t: 'num', v: Number(m[5]) }); else T.push({ t: 'id', v: m[6] });
    }
    let i = 0;
    const at = (t) => T[i]?.t === t, take = (t) => (at(t) ? T[i++] : null), need = (t) => take(t) || bad(`очікував ${t}`);
    const get = (o, k) => (o && typeof o === 'object' && !Array.isArray(o) ? o[k] ?? null : null), here = (v) => v;
    const project = (list, f) => (Array.isArray(list) ? list.map(f).filter((x) => x !== null && x !== undefined) : null);
    const truthy = (v) => !(v === null || v === undefined || v === false || v === '' || (Array.isArray(v) && !v.length));
    const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    const F = {
      length: (x) => (x && typeof x === 'object' ? Object.keys(x).length : String(x).length), sort: (x) => [...x].sort(cmp), reverse: (x) => [...x].reverse(), keys: Object.keys, values: Object.values,
      join: (s, x) => x.join(s), contains: (x, y) => (x ? x.includes(y) : false), starts_with: (x, y) => String(x ?? '').startsWith(y), ends_with: (x, y) => String(x ?? '').endsWith(y),
      sort_by: (x, f) => [...x].sort((a, b) => cmp(f(a), f(b))), max_by: (x, f) => [...x].sort((a, b) => cmp(f(b), f(a)))[0] ?? null, min_by: (x, f) => [...x].sort((a, b) => cmp(f(a), f(b)))[0] ?? null,
      sum: (x) => x.reduce((a, b) => a + b, 0), not_null: (...x) => x.find((v) => v !== null && v !== undefined) ?? null, to_string: (x) => (typeof x === 'string' ? x : JSON.stringify(x)), to_number: Number, max: (x) => [...x].sort(cmp).pop() ?? null, min: (x) => [...x].sort(cmp)[0] ?? null,
    };
    const list = (end) => { const out = []; if (!at(end)) do out.push(pipe()); while (take(',')); need(end); return out; };
    const hash_ = () => { const kv = []; do { const k = need('id').v; need(':'); kv.push([k, pipe()]); } while (take(',')); need('}'); return (v) => (v === null ? null : Object.fromEntries(kv.map(([k, f]) => [k, f(v)]))); };
    const multi = () => { const fs = list(']'); return (v) => (v === null ? null : fs.map((f) => f(v))); };
    const call = (name) => { if (!F[name]) bad(`функція ${name} тут не підтримується`); const args = list(')'); return (v) => { try { return F[name](...args.map((f) => (f.ref ? f : f(v)))); } catch (e) { return bad(`${name}: неправильний тип аргументу`); } }; };
    function primary() {
      if (at('id')) { const k = T[i++].v; return take('(') ? call(k) : (v) => get(v, k); }
      if (at('lit')) { const { v } = T[i++]; return () => v; }
      if (take('@')) return here;
      if (take('&')) { const f = or(), r = (v) => f(v); r.ref = true; return r; }
      if (take('(')) { const f = pipe(); need(')'); return f; }
      if (take('{')) return hash_();
      if (take('!')) { const f = postfix(primary()); return (v) => !truthy(f(v)); }
      if (at('[?') || at('[]')) return here;
      if (at('[')) { const n = T[i + 1]?.t; if (n === '*' || n === 'num' || n === ':') return here; i++; return multi(); }
      return bad(T[i] ? `несподівано «${T[i].v ?? T[i].t}»` : 'вираз обірвано');
    }
    function postfix(first, inner) {
      let f = first;
      for (;;) {
        const l = f;
        if (at('[]')) { if (inner) return f; i++; const r = postfix(here, true); f = (v) => { const x = l(v); return Array.isArray(x) ? project(x.flat(1), r) : null; }; continue; }
        if (take('[?')) { const c = or(); need(']'); const r = postfix(here, true); f = (v) => { const x = l(v); return Array.isArray(x) ? project(x.filter((e) => truthy(c(e))), r) : null; }; continue; }
        if (at('[')) {
          i++;
          if (take('*')) { need(']'); const r = postfix(here, true); f = (v) => project(l(v), r); continue; }
          const a = take('num');
          if (take(':')) { const b = take('num'); need(']'); const r = postfix(here, true); f = (v) => { const x = l(v); return Array.isArray(x) ? project(x.slice(a?.v ?? 0, b?.v), r) : null; }; continue; }
          if (!a) bad('у дужках очікував індекс');
          need(']'); f = (v) => { const x = l(v); return Array.isArray(x) ? x[a.v < 0 ? x.length + a.v : a.v] ?? null : null; }; continue;
        }
        if (take('.')) {
          if (take('*')) { const r = postfix(here, true); f = (v) => { const x = l(v); return x && typeof x === 'object' ? project(Object.values(x), r) : null; }; continue; }
          const g = take('{') ? hash_() : take('[') ? multi() : (() => { const k = need('id').v; return take('(') ? call(k) : (v) => get(v, k); })();
          f = (v) => { const x = l(v); return x === null || x === undefined ? null : g(x); }; continue;
        }
        return f;
      }
    }
    function compare() {
      const l = postfix(primary());
      for (const op of ['==', '!=', '<=', '>=', '<', '>']) if (take(op)) { const r = postfix(primary()); return (v) => { const a = l(v), b = r(v); return op === '==' ? same(a, b) : op === '!=' ? !same(a, b) : op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b; }; }
      return l;
    }
    function and() { let l = compare(); while (take('&&')) { const a = l, b = compare(); l = (v) => (truthy(a(v)) ? b(v) : a(v)); } return l; }
    function or() { let l = and(); while (take('||')) { const a = l, b = and(); l = (v) => (truthy(a(v)) ? a(v) : b(v)); } return l; }
    function pipe() { let l = or(); while (take('|')) { const a = l, b = or(); l = (v) => b(a(v)); } return l; }
    const f = pipe();
    if (i < T.length) bad(`зайве «${T[i].v ?? T[i].t}»`);
    return f;
  }

  // ---------- вивід ----------
  const strip = (x) => (Array.isArray(x) ? x.map(strip) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([k, v]) => !k.startsWith('_') && v !== undefined).map(([k, v]) => [k, strip(v)])) : x);
  const cell = (v) => (v === null || v === undefined ? 'None' : v === true ? 'True' : v === false ? 'False' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  const flat = (x) => x === null || typeof x !== 'object';
  function text(x) {
    if (flat(x)) return cell(x);
    if (Array.isArray(x)) return x.every(flat) ? x.map(cell).join('\t') : x.map(text).join('\n');
    const keys = Object.keys(x).sort(), own = keys.filter((k) => flat(x[k])), deep = keys.filter((k) => !flat(x[k]));
    return [own.map((k) => cell(x[k])).join('\t'), ...deep.map((k) => [].concat(x[k]).map((v) => `${k.toUpperCase()}\t${text(v)}`).join('\n'))].filter(Boolean).join('\n');
  }
  function table(x) {
    if (x && !Array.isArray(x) && typeof x === 'object') { const only = Object.values(x); if (only.length === 1 && Array.isArray(only[0])) return table(only[0]); return table([x]); }
    if (!Array.isArray(x)) return cell(x);
    const isObj = x.some((r) => r && typeof r === 'object' && !Array.isArray(r)), heads = isObj ? [...new Set(x.flatMap((r) => Object.keys(r)))] : null;
    const rows = x.map((r) => (heads ? heads.map((k) => cell(r[k])) : Array.isArray(r) ? r.map(cell) : [cell(r)])), all = heads ? [heads, ...rows] : rows;
    if (!all.length) return '';
    const w = all[0].map((_, i) => Math.max(...all.map((r) => (r[i] ?? '').length))), bar = `+${w.map((n) => '-'.repeat(n + 2)).join('+')}+`, line = (r) => `|${w.map((n, i) => ` ${(r[i] ?? '').padEnd(n)} `).join('|')}|`;
    return [bar, ...(heads ? [line(heads), bar] : []), ...rows.map(line), bar].join('\n');
  }

  // ---------- параметри ----------
  function shorthand(s) {
    let i = 0;
    const bad = () => usage(`Error parsing parameter: не вдалося розібрати «${s}». Приклад: Key=Value,Key2=Value2`);
    const value = () => { if (s[i] === '[') { i++; const out = []; while (s[i] !== ']') { if (i >= s.length) bad(); out.push(value()); if (s[i] === ',') i++; } i++; return out; } if (s[i] === '{') { i++; const o = object('}'); i++; return o; } const m = s.slice(i).match(/^[^,\]}]*/)[0]; i += m.length; return m; };
    function object(end) {
      const o = {};
      let last = null;
      while (i < s.length && s[i] !== end) {
        const m = s.slice(i).match(/^([\w:.-]+)=/);
        if (m) { i += m[0].length; last = m[1]; o[last] = value(); } else { if (!last) bad(); o[last] = [].concat(o[last], value()); }
        if (s[i] === ',') i++;
      }
      return o;
    }
    return object('');
  }
  class Args {
    constructor(argv, spec, name, readFile) {
      this.pos = []; this.o = {}; this.read = readFile;
      const known = new Map(spec.map((x) => [x.replace(/\?$/, ''), !x.endsWith('?')])), GLOBAL = ['query', 'output', 'region', 'profile', 'no-cli-pager', 'max-items', 'no-paginate'];
      let cur = null;
      argv.forEach((t) => {
        const m = /^--([a-z][\w-]*)(?:=([\s\S]*))?$/.exec(t);
        if (!m) { if (cur && !this.o[cur].closed) this.o[cur].push(t); else this.pos.push(t); return; }
        cur = m[1];
        if (cur.startsWith('no-') && known.has(cur.slice(3))) { this.o[cur.slice(3)] = ['false']; this.o[cur.slice(3)].closed = true; return; }
        if (!known.has(cur) && !GLOBAL.includes(cur)) usage(`Unknown options: --${cur}${known.size ? `\nУ ${name} симулятор знає: ${[...known.keys()].map((k) => `--${k}`).join(' ')}` : ''}`);
        this.o[cur] = m[2] !== undefined ? [m[2]] : [];
      });
      const miss = [...known].filter(([k, req]) => req && !this.o[k]).map(([k]) => `--${k}`);
      if (miss.length) usage(`the following arguments are required: ${miss.join(', ')}`);
      const empty = [...known].filter(([k, req]) => req && !this.o[k].length).map(([k]) => `--${k}`);
      if (empty.length) usage(`argument ${empty[0]}: expected at least one argument`);
    }
    has(k) { return !!this.o[k]; }
    file(v) { return /^file:\/\//.test(v) ? this.read(v.slice(7)) : v; }
    one(k, d) { return this.o[k]?.[0] === undefined ? d : this.file(this.o[k][0]); }
    num(k, d) { const v = this.one(k); if (v === undefined) return d; if (!/^\d+$/.test(v)) usage(`argument --${k}: invalid literal for int(): '${v}'`); return Number(v); }
    flag(k) { return !this.o[k] ? undefined : !/^false$/i.test(this.o[k][0] ?? 'true'); }
    list(k) { const v = this.o[k] || []; if (v.length === 1 && /^\s*(\[|file:)/.test(v[0])) return this.json(k); return v.flatMap((x) => (/^[\w./:-]+(,[\w./:-]+)+$/.test(x) ? x.split(',') : [x])); }
    json(k) { const v = this.one(k); try { return JSON.parse(v); } catch (e) { return usage(`Error parsing parameter '--${k}': Invalid JSON: ${e.message}`); } }
    struct(k) { const v = this.one(k); return v === undefined ? undefined : /^\s*[{[]/.test(v) ? this.json(k) : shorthand(v); }
    structs(k) { const v = this.o[k] || []; if (!v.length) return []; if (/^\s*(\[|file:)/.test(v[0])) return this.json(k); return v.map((x) => { try { return /^\s*\{/.test(x) ? JSON.parse(x) : shorthand(x); } catch (e) { if (e instanceof AwsError) throw e; return usage(`Error parsing parameter '--${k}': Invalid JSON`); } }); }
  }

  // ---------- мережа ----------
  const ip2n = (ip) => ip.split('.').reduce((a, b) => a * 256 + Number(b), 0);
  const inCidr = (ip, cidr) => { const [net, bits = 32] = cidr.split('/'), size = 2 ** (32 - Number(bits)); return Math.floor(ip2n(ip) / size) === Math.floor(ip2n(net) / size); };
  const cidrOk = (c) => /^(\d{1,3}\.){3}\d{1,3}\/([12]?\d|3[0-2])$/.test(c) && c.split('/')[0].split('.').every((x) => x < 256);
  const tableOf = (a, subnet) => a.RouteTables.find((r) => r.Associations.some((x) => x.SubnetId === subnet)) || a.RouteTables.find((r) => r.VpcId === a.Subnets.find((s) => s.SubnetId === subnet)?.VpcId && r.Associations.some((x) => x.Main));
  const target = (r) => r.GatewayId || r.NatGatewayId || r.InstanceId || r.VpcPeeringConnectionId || '';
  const route = (a, subnet, ip) => (tableOf(a, subnet)?.Routes || []).filter((r) => r.DestinationCidrBlock && inCidr(ip, r.DestinationCidrBlock)).sort((x, y) => y.DestinationCidrBlock.split('/')[1] - x.DestinationCidrBlock.split('/')[1])[0];
  /* Чи дістанеться сервер інтернету. */
  function egress(a, inst) {
    const r = route(a, inst.SubnetId, '8.8.8.8'), t = r ? target(r) : '';
    if (!r || r.State === 'blackhole') return false;
    if (t.startsWith('igw-')) return !!inst.PublicIpAddress;
    const nat = a.NatGateways.find((n) => n.NatGatewayId === t);
    if (!nat || nat.State !== 'available' || nat.ConnectivityType !== 'public') return false;
    const up = route(a, nat.SubnetId, '8.8.8.8');
    return !!up && up.State === 'active' && target(up).startsWith('igw-');
  }
  const s3Endpoint = (a, subnet) => a.VpcEndpoints.some((e) => e.VpcEndpointType === 'Gateway' && e.ServiceName.endsWith('.s3') && e.RouteTableIds.includes(tableOf(a, subnet)?.RouteTableId));
  const permits = (a, perms, port, ip, sgs) => perms.some((p) => (p.IpProtocol === '-1' || (p.IpProtocol === 'tcp' && p.FromPort <= port && port <= p.ToPort)) && (p.IpRanges.some((r) => inCidr(ip, r.CidrIp)) || p.UserIdGroupPairs.some((g) => sgs.includes(g.GroupId))));
  const sg = (a, x) => a.SecurityGroups.find((g) => g.GroupId === x);
  /* from і to: { ip, sgs: [id] }. Групи безпеки пам’ятають з’єднання, тож дивимося вихід джерела і вхід цілі. */
  function connect(a, from, to, port) {
    return (!from.sgs.length || from.sgs.some((g) => sg(a, g) && permits(a, sg(a, g).IpPermissionsEgress, port, to.ip, to.sgs))) && to.sgs.some((g) => sg(a, g) && permits(a, sg(a, g).IpPermissions, port, from.ip, from.sgs));
  }
  const nic = (i) => ({ ip: i.PrivateIpAddress, sgs: i.SecurityGroups.map((g) => g.GroupId) });
  const dbNic = (d) => ({ ip: d._ip, sgs: d.VpcSecurityGroups.map((g) => g.VpcSecurityGroupId) });

  // ---------- політики ----------
  const arr = (x) => (x === undefined ? [] : Array.isArray(x) ? x : [x]);
  const wild = (pat, s, ci) => new RegExp(`^${String(pat).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, ci ? 'is' : 's').test(s);
  function condition(c, ctx) {
    return Object.entries(c || {}).every(([raw, kv]) => {
      const opt = /IfExists$/.test(raw), op = raw.replace(/IfExists$/, '');
      return Object.entries(kv).every(([k, vals]) => {
        const v = Object.entries(ctx).find(([x]) => x.toLowerCase() === k.toLowerCase())?.[1];
        if (v === undefined) return opt || /Not/.test(op);
        const any = (f) => arr(vals).some((x) => f(String(x)));
        if (/^(StringLike|ArnLike)$/.test(op)) return any((x) => wild(x, String(v)));
        if (/^(StringNotLike|ArnNotLike)$/.test(op)) return !any((x) => wild(x, String(v)));
        if (/^(StringEquals|ArnEquals)$/.test(op)) return any((x) => x === String(v));
        if (/^(StringNotEquals|ArnNotEquals)$/.test(op)) return !any((x) => x === String(v));
        if (op === 'Bool') return any((x) => x.toLowerCase() === String(v));
        if (op === 'IpAddress') return any((x) => inCidr(String(v), x));
        if (op === 'NotIpAddress') return !any((x) => inCidr(String(v), x));
        return false;
      });
    });
  }
  const whoMatches = (P, who) => P === '*' || arr(P?.AWS).some((x) => x === '*' || x === who.arn || (who.account && (x === who.account || x === `arn:aws:iam::${who.account}:root`)));
  /* Повертає 'deny', 'allow' або null, якщо жоден дозвіл не підійшов. */
  function evaluate(docs, action, resource, ctx = {}, who = null) {
    let out = null;
    for (const d of docs) for (const s of arr(d.Statement)) {
      if (who && !(s.NotPrincipal ? !whoMatches(s.NotPrincipal, who) : whoMatches(s.Principal, who))) continue;
      if (s.Action !== undefined ? !arr(s.Action).some((x) => wild(x, action, true)) : arr(s.NotAction).some((x) => wild(x, action, true))) continue;
      if (s.Resource !== undefined ? !arr(s.Resource).some((x) => wild(x, resource)) : arr(s.NotResource).some((x) => wild(x, resource))) continue;
      if (!condition(s.Condition, ctx)) continue;
      if (s.Effect === 'Deny') return 'deny';
      out = 'allow';
    }
    return out;
  }
  const MANAGED = {
    AdministratorAccess: { Statement: [{ Effect: 'Allow', Action: '*', Resource: '*' }] },
    AmazonS3FullAccess: { Statement: [{ Effect: 'Allow', Action: ['s3:*', 's3-object-lambda:*'], Resource: '*' }] },
    AmazonS3ReadOnlyAccess: { Statement: [{ Effect: 'Allow', Action: ['s3:Get*', 's3:List*', 's3:Describe*'], Resource: '*' }] },
    ReadOnlyAccess: { Statement: [{ Effect: 'Allow', Action: ['*:Get*', '*:List*', '*:Describe*'], Resource: '*' }] },
    AmazonSSMManagedInstanceCore: { Statement: [{ Effect: 'Allow', Action: ['ssm:UpdateInstanceInformation', 'ssm:GetParameter', 'ssmmessages:*', 'ec2messages:*'], Resource: '*' }] },
  };
  const policyDoc = (a, arn) => { const p = a.Policies.find((x) => x.Arn === arn); if (p) return p._versions.find((v) => v.VersionId === p.DefaultVersionId).Document; return arn.startsWith('arn:aws:iam::aws:policy/') ? MANAGED[arn.split('/').pop()] : undefined; };
  const docsOf = (a, x) => [...x._attached.map((p) => policyDoc(a, p)), ...Object.values(x._inline)].filter(Boolean);
  const can = (a, principal, action, resource, ctx) => evaluate(docsOf(a, principal), action, resource, ctx) === 'allow';
  const PIN = /^(aws:(PrincipalOrgID|PrincipalArn|PrincipalAccount|SourceArn|SourceAccount|SourceVpc|SourceVpce|SourceIp|userid)|s3:(x-amz-server-side.*|DataAccessPoint.*))$/i;
  const isPublic = (doc) => !!doc && arr(doc.Statement).some((s) => s.Effect === 'Allow' && (s.Principal === '*' || arr(s.Principal?.AWS).includes('*')) && !Object.entries(s.Condition || {}).some(([op, kv]) => !/Not/.test(op) && Object.entries(kv).some(([k, v]) => PIN.test(k) && !arr(v).some((x) => /^\*$|\/0$/.test(x)))));
  /* who: {anonymous:true} | {arn, account} з чужого акаунту | роль чи користувач цього акаунту. */
  function s3Allowed(a, who, action, bucket, key) {
    const b = a.Buckets.find((x) => x.Name === bucket);
    if (!b) return false;
    const arn = `arn:aws:s3:::${bucket}${key === undefined || action === 's3:ListBucket' ? '' : `/${key}`}`, ctx = action === 's3:ListBucket' ? { 's3:prefix': key ?? '', 'aws:SecureTransport': 'true' } : { 'aws:SecureTransport': 'true' };
    const own = !!who._attached, docs = b._policy ? [b._policy] : [];
    const byBucket = evaluate(docs, action, arn, ctx, own ? { arn: who.Arn, account: ACCOUNT } : who);
    const direct = own ? evaluate(docs, action, arn, ctx, { arn: who.Arn, account: null }) : byBucket, byUser = own ? evaluate(docsOf(a, who), action, arn, ctx) : null;
    if (byBucket === 'deny' || byUser === 'deny') return false;
    if (own) return byUser === 'allow' || direct === 'allow';
    if (b._pab?.RestrictPublicBuckets && isPublic(b._policy)) return false;
    return byBucket === 'allow';
  }
  function parsePolicy(o, k, bucket) {
    const src = o.one(k), code = bucket ? 'MalformedPolicy' : 'MalformedPolicyDocument';
    let d;
    try { d = JSON.parse(src); } catch (e) { fail(code, /^\{/.test(src.trim()) ? `Syntax errors in policy: ${e.message}` : `Syntax errors in policy. Файл передають так: --${k} file://policy.json`); }
    const st = arr(d.Statement);
    if (!st.length) fail(code, 'Missing required field Statement');
    st.forEach((s) => {
      if (!['Allow', 'Deny'].includes(s.Effect)) fail(code, `Invalid effect: ${s.Effect}`);
      const extra = Object.keys(s).find((x) => !['Sid', 'Effect', 'Action', 'NotAction', 'Resource', 'NotResource', 'Principal', 'NotPrincipal', 'Condition'].includes(x));
      if (extra) fail(code, `Unknown field ${extra}`);
      if (s.Action === undefined && s.NotAction === undefined) fail(code, 'Missing required field Action');
      if (k === 'policy-document' && !o.trust && (s.Principal || s.NotPrincipal)) fail(code, 'Policy document should not specify a principal.');
      if ((bucket || o.trust) && !s.Principal && !s.NotPrincipal) fail(code, 'Missing required field Principal');
      if (o.trust) { if (s.Resource) fail(code, 'Has prohibited field Resource'); return; }
      if (s.Resource === undefined && s.NotResource === undefined) fail(code, 'Missing required field Resource');
      const act = [...arr(s.Action), ...arr(s.NotAction)].find((x) => x !== '*' && !/^[\w-]+:[\w*?]+$/.test(x));
      if (act) fail(code, 'Actions/Conditions must be prefaced by a vendor, e.g., iam, sdb, ec2, etc.');
      const r = [...arr(s.Resource), ...arr(s.NotResource)].find((x) => x !== '*' && !/^arn:/.test(x));
      if (r) fail(code, `Resource ${r} must be in ARN format or "*".`);
      if (bucket && arr(s.Resource).some((x) => !wild(x, `arn:aws:s3:::${bucket}`) && !x.startsWith(`arn:aws:s3:::${bucket}/`))) fail(code, 'Policy has invalid resource');
    });
    return d;
  }

  // ---------- команди ----------
  const OPS = {};
  const def = (name, spec, run) => { OPS[name] = { spec: spec ? spec.split(' ') : [], run }; };
  const gone = (code, msg) => fail(code, msg);
  const find = (list, key, v, code, what) => list.find((x) => x[key] === v) || fail(code, `The ${what} '${v}' does not exist`);

  const tagsFrom = (o) => o.structs('tag-specifications').flatMap((t) => t.Tags || []).map((t) => ({ Key: t.Key, Value: t.Value }));
  const deep = (x, k) => (x && typeof x === 'object' ? Object.entries(x).flatMap(([n, v]) => [...(n === k ? arr(v).filter((y) => typeof y !== 'object').map(String) : []), ...deep(v, k)]) : []);
  function filtered(list, fs) {
    return fs.reduce((l, f) => {
      if (!f.Name || f.Values === undefined) usage("--filters: формат Name=vpc-id,Values=vpc-…");
      const vals = arr(f.Values), any = (xs) => xs.some((x) => vals.some((v) => wild(v, x)));
      if (f.Name.startsWith('tag:')) return l.filter((o) => any([tag(o, f.Name.slice(4))].filter((x) => x !== undefined)));
      if (f.Name === 'tag-key') return l.filter((o) => any((o.Tags || []).map((t) => t.Key)));
      if (f.Name === 'instance-state-name') return l.filter((o) => any([o.State.Name]));
      if (f.Name === 'group-id' || f.Name === 'instance.group-id') return l.filter((o) => any(deep(o, 'GroupId')));
      const special = { 'attachment.status': 'State', status: 'State', 'route.destination-cidr-block': 'DestinationCidrBlock', 'association.main': 'Main', 'ip-permission.cidr': 'CidrIp', 'ip-permission.from-port': 'FromPort', 'ip-permission.group-id': 'GroupId', cidr: 'CidrBlock', 'instance-type': 'InstanceType', 'availability-zone': 'AvailabilityZone' };
      const k = special[f.Name] || pascal(f.Name.split('.').pop());
      return l.filter((o) => any(deep(o, k)));
    }, list);
  }
  const NOTFOUND = { VpcId: 'InvalidVpcID.NotFound', SubnetId: 'InvalidSubnetID.NotFound', RouteTableId: 'InvalidRouteTableID.NotFound', InternetGatewayId: 'InvalidInternetGatewayID.NotFound', NatGatewayId: 'NatGatewayNotFound', GroupId: 'InvalidGroup.NotFound', InstanceId: 'InvalidInstanceID.NotFound', VolumeId: 'InvalidVolume.NotFound', SnapshotId: 'InvalidSnapshot.NotFound', AllocationId: 'InvalidAllocationID.NotFound', VpcEndpointId: 'InvalidVpcEndpointId.NotFound' };
  const look = (a, table, key, v) => a[table].find((x) => x[key] === v) || fail(NOTFOUND[key], `The ID '${v}' does not exist`);
  [['vpcs', 'Vpcs', 'VpcId', 'vpc-ids'], ['subnets', 'Subnets', 'SubnetId', 'subnet-ids'], ['route-tables', 'RouteTables', 'RouteTableId', 'route-table-ids'], ['internet-gateways', 'InternetGateways', 'InternetGatewayId', 'internet-gateway-ids'], ['nat-gateways', 'NatGateways', 'NatGatewayId', 'nat-gateway-ids'], ['security-groups', 'SecurityGroups', 'GroupId', 'group-ids'], ['instances', 'Instances', 'InstanceId', 'instance-ids'], ['volumes', 'Volumes', 'VolumeId', 'volume-ids'], ['snapshots', 'Snapshots', 'SnapshotId', 'snapshot-ids'], ['addresses', 'Addresses', 'AllocationId', 'allocation-ids'], ['vpc-endpoints', 'VpcEndpoints', 'VpcEndpointId', 'vpc-endpoint-ids']].forEach(([n, table, key, ids]) => {
    const fk = n === 'nat-gateways' ? 'filter' : 'filters';
    def(`ec2 describe-${n}`, `${ids}? ${fk}?${n === 'snapshots' ? ' owner-ids?' : ''}${n === 'security-groups' ? ' group-names?' : ''}`, (o, a) => {
      let l = a[table];
      if (o.has(ids)) { const want = o.list(ids); want.forEach((v) => look(a, table, key, v)); l = l.filter((x) => want.includes(x[key])); }
      if (o.has('group-names')) l = l.filter((x) => o.list('group-names').includes(x.GroupName));
      l = filtered(l, o.structs(fk));
      return table === 'Instances' ? { Reservations: l.map((i) => ({ ReservationId: id('r', i.InstanceId), OwnerId: ACCOUNT, Instances: [i] })) } : { [table]: l };
    });
  });
  const addTags = (x, tags) => { x.Tags = [...(x.Tags || []).filter((t) => !tags.some((n) => n.Key === t.Key)), ...tags.map(({ Key, Value = '' }) => ({ Key, Value }))]; };
  const anyRes = (a, v) => ['Vpcs', 'Subnets', 'RouteTables', 'InternetGateways', 'NatGateways', 'SecurityGroups', 'Instances', 'Volumes', 'Snapshots', 'Addresses', 'VpcEndpoints'].flatMap((t) => a[t]).find((x) => Object.entries(x).some(([k, y]) => /Id$/.test(k) && k in NOTFOUND && y === v && a)) || fail('InvalidID', `The ID '${v}' is not valid`);
  def('ec2 create-tags', 'resources tags', (o, a) => { o.list('resources').forEach((r) => addTags(anyRes(a, r), o.structs('tags'))); });
  def('ec2 delete-tags', 'resources tags', (o, a) => { const ks = o.structs('tags').map((t) => t.Key); o.list('resources').forEach((r) => { const x = anyRes(a, r); x.Tags = x.Tags.filter((t) => !ks.includes(t.Key)); }); });

  def('ec2 allocate-address', 'domain? tag-specifications?', (o, a) => { const x = { PublicIp: `203.0.113.${40 + (a.ips = (a.ips || 0) + 1)}`, AllocationId: next(a, 'eipalloc'), Domain: 'vpc', NetworkBorderGroup: REGION, Tags: tagsFrom(o) }; a.Addresses.push(x); return { PublicIp: x.PublicIp, AllocationId: x.AllocationId, PublicIpv4Pool: 'amazon', NetworkBorderGroup: REGION, Domain: 'vpc' }; });
  def('ec2 release-address', 'allocation-id', (o, a) => { const x = look(a, 'Addresses', 'AllocationId', o.one('allocation-id')); if (x.AssociationId) fail('InvalidIPAddress.InUse', `Address ${x.AllocationId} is in use.`); a.Addresses = a.Addresses.filter((y) => y !== x); });
  def('ec2 create-nat-gateway', 'subnet-id? allocation-id? connectivity-type? availability-mode? vpc-id? tag-specifications?', (o, a) => {
    if (o.one('availability-mode') === 'regional') fail('UnsupportedOperation', 'Регіональний NAT gateway у симуляторі не підтримується. Створи зональний: --subnet-id і --allocation-id');
    if (!o.has('subnet-id')) fail('MissingParameter', 'The request must contain the parameter subnetId');
    const s = look(a, 'Subnets', 'SubnetId', o.one('subnet-id')), kind = o.one('connectivity-type', 'public');
    if (kind === 'public' && !o.has('allocation-id')) fail('MissingParameter', 'The request must contain the parameter allocationId. Спершу візьми адресу: aws ec2 allocate-address --domain vpc');
    const ip = o.has('allocation-id') ? look(a, 'Addresses', 'AllocationId', o.one('allocation-id')) : null;
    if (ip?.AssociationId) fail('Resource.AlreadyAssociated', `Elastic IP address [${ip.AllocationId}] is already associated`);
    const n = { NatGatewayId: next(a, 'nat'), State: 'pending', VpcId: s.VpcId, SubnetId: s.SubnetId, ConnectivityType: kind, CreateTime: a.now, NatGatewayAddresses: ip ? [{ AllocationId: ip.AllocationId, PublicIp: ip.PublicIp }] : [], Tags: tagsFrom(o), _wait: 'available' };
    if (ip) ip.AssociationId = id('eipassoc', n.NatGatewayId);
    a.NatGateways.push(n);
    return { NatGateway: n };
  });
  def('ec2 delete-nat-gateway', 'nat-gateway-id', (o, a) => {
    const n = look(a, 'NatGateways', 'NatGatewayId', o.one('nat-gateway-id'));
    n.State = 'deleted'; delete n._wait;
    n.NatGatewayAddresses.forEach((x) => { const e = a.Addresses.find((y) => y.AllocationId === x.AllocationId); if (e) delete e.AssociationId; });
    a.RouteTables.forEach((t) => t.Routes.forEach((r) => { if (r.NatGatewayId === n.NatGatewayId) r.State = 'blackhole'; }));
    return { NatGatewayId: n.NatGatewayId };
  });
  const TARGETS = 'gateway-id? nat-gateway-id? instance-id? vpc-peering-connection-id? transit-gateway-id?';
  function makeRoute(o, a, t) {
    const cidr = o.one('destination-cidr-block');
    if (!cidrOk(cidr)) fail('InvalidParameterValue', `Value (${cidr}) for parameter destinationCidrBlock is invalid. This is not a valid CIDR block.`);
    if (o.has('nat-gateway-id')) { const n = look(a, 'NatGateways', 'NatGatewayId', o.one('nat-gateway-id')); if (n.State === 'deleted') fail('InvalidNatGatewayID.NotFound', `The natGateway ID '${n.NatGatewayId}' does not exist`); return { DestinationCidrBlock: cidr, NatGatewayId: n.NatGatewayId, Origin: 'CreateRoute', State: 'active' }; }
    if (o.has('gateway-id')) {
      const g = o.one('gateway-id');
      if (g.startsWith('nat-')) fail('InvalidParameterValue', `Value (${g}) for parameter gatewayId is invalid. Для NAT є --nat-gateway-id`);
      const x = look(a, 'InternetGateways', 'InternetGatewayId', g);
      if (!x.Attachments.some((y) => y.VpcId === t.VpcId)) fail('InvalidParameterValue', `route table ${t.RouteTableId} and network gateway ${g} belong to different networks`);
      return { DestinationCidrBlock: cidr, GatewayId: g, Origin: 'CreateRoute', State: 'active' };
    }
    return fail('MissingParameter', 'Вкажи ціль маршруту: --nat-gateway-id або --gateway-id');
  }
  def('ec2 create-route', `route-table-id destination-cidr-block ${TARGETS}`, (o, a) => { const t = look(a, 'RouteTables', 'RouteTableId', o.one('route-table-id')), r = makeRoute(o, a, t); if (t.Routes.some((x) => x.DestinationCidrBlock === r.DestinationCidrBlock)) fail('RouteAlreadyExists', `The route identified by ${r.DestinationCidrBlock} already exists.`); t.Routes.push(r); return { Return: true }; });
  const noRoute = (t, c) => fail('InvalidParameterValue', `There is no route defined for '${c}' in the route table. Use CreateRoute instead.`);
  const local = (r) => { if (r.GatewayId === 'local') fail('InvalidParameterValue', 'Маршрут local прибрати не можна'); };
  def('ec2 replace-route', `route-table-id destination-cidr-block ${TARGETS}`, (o, a) => { const t = look(a, 'RouteTables', 'RouteTableId', o.one('route-table-id')), r = makeRoute(o, a, t), i = t.Routes.findIndex((x) => x.DestinationCidrBlock === r.DestinationCidrBlock); if (i < 0) noRoute(t, r.DestinationCidrBlock); local(t.Routes[i]); t.Routes[i] = r; });
  def('ec2 delete-route', 'route-table-id destination-cidr-block', (o, a) => { const t = look(a, 'RouteTables', 'RouteTableId', o.one('route-table-id')), c = o.one('destination-cidr-block'), i = t.Routes.findIndex((x) => x.DestinationCidrBlock === c); if (i < 0) fail('InvalidRoute.NotFound', `no route with destination-cidr-block ${c} in route table ${t.RouteTableId}`); local(t.Routes[i]); t.Routes.splice(i, 1); });
  def('ec2 create-route-table', 'vpc-id tag-specifications?', (o, a) => { const v = look(a, 'Vpcs', 'VpcId', o.one('vpc-id')), t = { RouteTableId: next(a, 'rtb'), VpcId: v.VpcId, Associations: [], Routes: [{ DestinationCidrBlock: v.CidrBlock, GatewayId: 'local', Origin: 'CreateRouteTable', State: 'active' }], Tags: tagsFrom(o) }; a.RouteTables.push(t); return { RouteTable: t }; });
  const associate = (a, t, subnet) => { const x = { Main: false, RouteTableAssociationId: next(a, 'rtbassoc'), RouteTableId: t.RouteTableId, SubnetId: subnet, AssociationState: { State: 'associated' } }; t.Associations.push(x); return x.RouteTableAssociationId; };
  def('ec2 associate-route-table', 'route-table-id subnet-id', (o, a) => { const t = look(a, 'RouteTables', 'RouteTableId', o.one('route-table-id')), s = look(a, 'Subnets', 'SubnetId', o.one('subnet-id')), old = a.RouteTables.flatMap((x) => x.Associations).find((x) => x.SubnetId === s.SubnetId); if (old) fail('Resource.AlreadyAssociated', `the specified association for route table ${t.RouteTableId} conflicts with an existing association. Є ec2 replace-route-table-association --association-id ${old.RouteTableAssociationId}`); return { AssociationId: associate(a, t, s.SubnetId), AssociationState: { State: 'associated' } }; });
  def('ec2 replace-route-table-association', 'association-id route-table-id', (o, a) => { const v = o.one('association-id'), from = a.RouteTables.find((x) => x.Associations.some((y) => y.RouteTableAssociationId === v)) || fail('InvalidAssociationID.NotFound', `The association ID '${v}' does not exist`), t = look(a, 'RouteTables', 'RouteTableId', o.one('route-table-id')), old = from.Associations.find((y) => y.RouteTableAssociationId === v); if (old.Main) fail('UnsupportedOperation', 'Заміна головної таблиці в симуляторі не підтримується'); from.Associations = from.Associations.filter((y) => y !== old); return { NewAssociationId: associate(a, t, old.SubnetId), AssociationState: { State: 'associated' } }; });
  def('ec2 disassociate-route-table', 'association-id', (o, a) => { const v = o.one('association-id'), t = a.RouteTables.find((x) => x.Associations.some((y) => y.RouteTableAssociationId === v)) || fail('InvalidAssociationID.NotFound', `The association ID '${v}' does not exist`); t.Associations = t.Associations.filter((y) => y.RouteTableAssociationId !== v || y.Main); });

  // групи безпеки
  const perm = (p) => ({ IpProtocol: String(p.IpProtocol), ...(p.IpProtocol === '-1' ? {} : { FromPort: Number(p.FromPort), ToPort: Number(p.ToPort) }), IpRanges: arr(p.IpRanges), Ipv6Ranges: [], PrefixListIds: [], UserIdGroupPairs: arr(p.UserIdGroupPairs).map((g) => ({ UserId: ACCOUNT, ...g })) });
  function permsFrom(o, a) {
    if (o.has('ip-permissions')) return arr(o.structs('ip-permissions')).flat().map(perm);
    const proto = o.one('protocol', 'tcp').replace(/^all$/, '-1'), port = o.one('port', ''), m = port.match(/^(\d+)(?:-(\d+))?$/);
    if (proto !== '-1' && !m) usage('потрібен --port, наприклад --port 5432');
    if (!o.has('cidr') && !o.has('source-group')) usage('вкажи джерело: --cidr або --source-group');
    if (o.has('cidr') && !cidrOk(o.one('cidr'))) fail('InvalidParameterValue', `CIDR block ${o.one('cidr')} is malformed`);
    if (o.has('source-group')) look(a, 'SecurityGroups', 'GroupId', o.one('source-group'));
    return [perm({ IpProtocol: proto, FromPort: m?.[1], ToPort: m?.[2] || m?.[1], IpRanges: o.has('cidr') ? [{ CidrIp: o.one('cidr') }] : [], UserIdGroupPairs: o.has('source-group') ? [{ GroupId: o.one('source-group') }] : [] })];
  }
  /* Кожне джерело це окреме правило з власним ID, як у describe-security-group-rules. */
  const rulesOf = (g) => ['IpPermissions', 'IpPermissionsEgress'].flatMap((side) => g[side].flatMap((p) => [...p.IpRanges.map((r) => ({ side, p, r })), ...p.UserIdGroupPairs.map((u) => ({ side, p, u }))])).map((x) => ({ ...x, id: id('sgr', [g.GroupId, x.side, x.p.IpProtocol, x.p.FromPort, x.p.ToPort, x.r?.CidrIp || x.u.GroupId].join('/')) }));
  const samePort = (p, q) => p.IpProtocol === q.IpProtocol && (p.IpProtocol === '-1' || (p.FromPort === q.FromPort && p.ToPort === q.ToPort));
  const dropRule = (g, side, q, r, u) => {
    const p = g[side].find((x) => samePort(x, q) && (r ? x.IpRanges.some((y) => y.CidrIp === r.CidrIp) : x.UserIdGroupPairs.some((y) => y.GroupId === u.GroupId))) || fail('InvalidPermission.NotFound', 'The specified rule does not exist in this security group.');
    if (r) p.IpRanges = p.IpRanges.filter((y) => y.CidrIp !== r.CidrIp); else p.UserIdGroupPairs = p.UserIdGroupPairs.filter((y) => y.GroupId !== u.GroupId);
    g[side] = g[side].filter((x) => x.IpRanges.length || x.UserIdGroupPairs.length);
  };
  [['ingress', 'IpPermissions'], ['egress', 'IpPermissionsEgress']].forEach(([dir, side]) => {
    const spec = `group-id${dir === 'ingress' ? '? group-name?' : ''} protocol? port? cidr? source-group? ip-permissions?`;
    const group = (o, a) => (o.has('group-id') ? look(a, 'SecurityGroups', 'GroupId', o.one('group-id')) : a.SecurityGroups.find((g) => g.GroupName === o.one('group-name')) || fail('InvalidGroup.NotFound', `The security group '${o.one('group-name')}' does not exist`));
    def(`ec2 authorize-security-group-${dir}`, `${spec} tag-specifications?`, (o, a) => {
      const g = group(o, a), add = permsFrom(o, a), old = rulesOf(g).map((x) => x.id);
      add.forEach((q) => {
        const p = g[side].find((x) => samePort(x, q));
        if (p && (q.IpRanges.some((r) => p.IpRanges.some((y) => y.CidrIp === r.CidrIp)) || q.UserIdGroupPairs.some((u) => p.UserIdGroupPairs.some((y) => y.GroupId === u.GroupId)))) fail('InvalidPermission.Duplicate', 'the specified rule already exists');
        if (!p) g[side].push(q); else { p.IpRanges.push(...q.IpRanges); p.UserIdGroupPairs.push(...q.UserIdGroupPairs); }
      });
      return { Return: true, SecurityGroupRules: ruleView(g).filter((r) => !old.includes(r.SecurityGroupRuleId)) };
    });
    def(`ec2 revoke-security-group-${dir}`, `${spec} security-group-rule-ids?`, (o, a) => {
      const g = group(o, a);
      if (o.has('security-group-rule-ids')) o.list('security-group-rule-ids').forEach((v) => { const x = rulesOf(g).find((y) => y.id === v && y.side === side) || fail('InvalidSecurityGroupRuleId.NotFound', `The security group rule ID '${v}' does not exist`); dropRule(g, side, x.p, x.r, x.u); });
      else permsFrom(o, a).forEach((q) => { q.IpRanges.forEach((r) => dropRule(g, side, q, r)); q.UserIdGroupPairs.forEach((u) => dropRule(g, side, q, null, u)); });
      return { Return: true };
    });
  });
  const ruleView = (g) => rulesOf(g).map((x) => ({ SecurityGroupRuleId: x.id, GroupId: g.GroupId, IsEgress: x.side !== 'IpPermissions', IpProtocol: x.p.IpProtocol, FromPort: x.p.FromPort ?? -1, ToPort: x.p.ToPort ?? -1, ...(x.r ? { CidrIpv4: x.r.CidrIp, Description: x.r.Description } : { ReferencedGroupInfo: { GroupId: x.u.GroupId, UserId: ACCOUNT } }) }));
  def('ec2 describe-security-group-rules', 'filters? security-group-rule-ids?', (o, a) => ({ SecurityGroupRules: filtered(a.SecurityGroups.flatMap(ruleView), o.structs('filters')).filter((r) => !o.has('security-group-rule-ids') || o.list('security-group-rule-ids').includes(r.SecurityGroupRuleId)) }));
  def('ec2 modify-instance-attribute', 'instance-id groups', (o, a) => { const i = look(a, 'Instances', 'InstanceId', o.one('instance-id')); i.SecurityGroups = o.list('groups').map((g) => { const x = look(a, 'SecurityGroups', 'GroupId', g); return { GroupId: x.GroupId, GroupName: x.GroupName }; }); });

  // сервери й диски
  const prof = (a, o) => { const v = o.struct('iam-instance-profile'), n = v.Name || v.Arn?.split('/').pop(); return a.Profiles.find((p) => p.InstanceProfileName === n) || fail('InvalidParameterValue', `Value (${n}) for parameter iamInstanceProfile.name is invalid. Invalid IAM Instance Profile name`); };
  const assocView = (i) => ({ AssociationId: i._assoc, InstanceId: i.InstanceId, IamInstanceProfile: i.IamInstanceProfile, State: 'associated' });
  const setProfile = (a, i, p) => { i.IamInstanceProfile = { Arn: p.Arn, Id: p.InstanceProfileId }; i._assoc = next(a, 'iip-assoc'); return { IamInstanceProfileAssociation: assocView(i) }; };
  def('ec2 associate-iam-instance-profile', 'instance-id iam-instance-profile', (o, a) => { const i = look(a, 'Instances', 'InstanceId', o.one('instance-id')), p = prof(a, o); if (i.IamInstanceProfile) fail('IncorrectState', `There is an existing association for instance ${i.InstanceId}`); return setProfile(a, i, p); });
  def('ec2 describe-iam-instance-profile-associations', 'association-ids? filters?', (o, a) => ({ IamInstanceProfileAssociations: filtered(a.Instances.filter((i) => i.IamInstanceProfile).map(assocView), o.structs('filters')) }));
  const byAssoc = (a, v) => a.Instances.find((i) => i._assoc === v && i.IamInstanceProfile) || fail('InvalidAssociationID.NotFound', `An invalid association-id of '${v}' was given`);
  def('ec2 replace-iam-instance-profile-association', 'association-id iam-instance-profile', (o, a) => setProfile(a, byAssoc(a, o.one('association-id')), prof(a, o)));
  def('ec2 disassociate-iam-instance-profile', 'association-id', (o, a) => { const i = byAssoc(a, o.one('association-id')); delete i.IamInstanceProfile; });
  def('ec2 terminate-instances', 'instance-ids', (o, a) => ({ TerminatingInstances: o.list('instance-ids').map((v) => look(a, 'Instances', 'InstanceId', v)).map((i) => { const was = i.State.Name; terminate(a, i); return { InstanceId: i.InstanceId, CurrentState: { Name: 'shutting-down' }, PreviousState: { Name: was } }; }) }));
  def('ec2 delete-volume', 'volume-id', (o, a) => { const v = look(a, 'Volumes', 'VolumeId', o.one('volume-id')); if (v.State === 'in-use') fail('VolumeInUse', `Volume ${v.VolumeId} is currently attached to ${v.Attachments[0].InstanceId}`); a.Volumes = a.Volumes.filter((x) => x !== v); });
  def('ec2 modify-volume', 'volume-id volume-type? size? iops? throughput?', (o, a) => { const v = look(a, 'Volumes', 'VolumeId', o.one('volume-id')), was = { ...v }; if (o.has('volume-type')) { v.VolumeType = o.one('volume-type'); if (!['gp2', 'gp3', 'io1', 'io2', 'st1', 'sc1'].includes(v.VolumeType)) { v.VolumeType = was.VolumeType; fail('InvalidParameterValue', 'Value for parameter volumeType is invalid.'); } if (v.VolumeType === 'gp3') { v.Iops = o.num('iops', 3000); v.Throughput = o.num('throughput', 125); } } if (o.has('size')) { if (o.num('size') < v.Size) fail('InvalidParameterValue', 'New size cannot be smaller than existing size'); v.Size = o.num('size'); } return { VolumeModification: { VolumeId: v.VolumeId, ModificationState: 'modifying', TargetSize: v.Size, TargetVolumeType: v.VolumeType, OriginalSize: was.Size, OriginalVolumeType: was.VolumeType, Progress: 0 } }; });
  def('ec2 create-snapshot', 'volume-id description? tag-specifications?', (o, a) => { const v = look(a, 'Volumes', 'VolumeId', o.one('volume-id')), s = { SnapshotId: next(a, 'snap'), VolumeId: v.VolumeId, VolumeSize: v.Size, State: 'completed', StartTime: a.now, Description: o.one('description', ''), OwnerId: ACCOUNT, Tags: tagsFrom(o) }; a.Snapshots.push(s); return { ...s, State: 'pending' }; });
  def('ec2 delete-snapshot', 'snapshot-id', (o, a) => { const s = look(a, 'Snapshots', 'SnapshotId', o.one('snapshot-id')); a.Snapshots = a.Snapshots.filter((x) => x !== s); });

  // точки доступу
  const S3SVC = `com.amazonaws.${REGION}.s3`;
  const gwRoutes = (a, e) => a.RouteTables.forEach((t) => { t.Routes = t.Routes.filter((r) => r.GatewayId !== e.VpcEndpointId); if (a.VpcEndpoints.includes(e) && e.RouteTableIds?.includes(t.RouteTableId)) t.Routes.push({ DestinationPrefixListId: 'pl-6ea54007', GatewayId: e.VpcEndpointId, Origin: 'CreateRoute', State: 'active' }); });
  def('ec2 create-vpc-endpoint', 'vpc-id service-name vpc-endpoint-type? route-table-ids? subnet-ids? security-group-ids? policy-document? private-dns-enabled? tag-specifications?', (o, a) => {
    const v = look(a, 'Vpcs', 'VpcId', o.one('vpc-id')), type = o.one('vpc-endpoint-type', 'Gateway'), svc = o.one('service-name');
    if (!/^com\.amazonaws\.eu-central-1\.[\w.-]+$/.test(svc)) fail('InvalidServiceName', `The Vpc Endpoint Service '${svc}' does not exist`);
    if (type === 'Gateway' && !/\.(s3|dynamodb)$/.test(svc)) fail('InvalidParameter', 'Endpoint type (Gateway) does not match available service types ([Interface]).');
    const rts = o.list('route-table-ids').map((r) => look(a, 'RouteTables', 'RouteTableId', r).RouteTableId);
    const e = { VpcEndpointId: next(a, 'vpce'), VpcEndpointType: type, VpcId: v.VpcId, ServiceName: svc, State: 'available', RouteTableIds: type === 'Gateway' ? rts : [], SubnetIds: o.list('subnet-ids'), Tags: tagsFrom(o) };
    a.VpcEndpoints.push(e); gwRoutes(a, e);
    return { VpcEndpoint: e };
  });
  def('ec2 modify-vpc-endpoint', 'vpc-endpoint-id add-route-table-ids? remove-route-table-ids?', (o, a) => { const e = look(a, 'VpcEndpoints', 'VpcEndpointId', o.one('vpc-endpoint-id')), rm = o.list('remove-route-table-ids'); e.RouteTableIds = [...new Set([...e.RouteTableIds, ...o.list('add-route-table-ids').map((r) => look(a, 'RouteTables', 'RouteTableId', r).RouteTableId)])].filter((r) => !rm.includes(r)); gwRoutes(a, e); return { Return: true }; });
  def('ec2 delete-vpc-endpoints', 'vpc-endpoint-ids', (o, a) => { o.list('vpc-endpoint-ids').forEach((v) => { const e = look(a, 'VpcEndpoints', 'VpcEndpointId', v); a.VpcEndpoints = a.VpcEndpoints.filter((x) => x !== e); gwRoutes(a, e); }); return { Unsuccessful: [] }; });

  // балансування й автомасштабування
  function health(a, tg, t) {
    const i = a.Instances.find((x) => x.InstanceId === t.Id);
    if (!i || i.State.Name !== 'running') return { State: 'unused', Reason: 'Target.InvalidState', Description: 'Target is in the stopped state' };
    const port = tg.HealthCheckPort === 'traffic-port' ? t.Port : Number(tg.HealthCheckPort), lb = a.LoadBalancers.find((l) => tg.LoadBalancerArns.includes(l.LoadBalancerArn));
    if (!lb || !connect(a, { ip: '10.30.1.50', sgs: lb.SecurityGroups }, nic(i), port) || i._app?.port !== port) return { State: 'unhealthy', Reason: 'Target.Timeout', Description: 'Request timed out' };
    const code = i._app.paths[tg.HealthCheckPath] ?? 404, ok = tg.Matcher.HttpCode.split(',').some((m) => { const [x, y = x] = m.split('-').map(Number); return code >= x && code <= y; });
    return ok ? { State: 'healthy' } : { State: 'unhealthy', Reason: 'Target.ResponseCodeMismatch', Description: `Health checks failed with these codes: [${code}]` };
  }
  const by = (list, key, vals) => (vals.length ? list.filter((x) => vals.includes(x[key])) : list);
  const LBNF = 'LoadBalancerNotFound', TGNF = 'TargetGroupNotFound';
  const some = (l, code, what) => (l.length ? l : fail(code, `One or more ${what} not found`));
  def('elbv2 describe-load-balancers', 'names? load-balancer-arns?', (o, a) => ({ LoadBalancers: some(by(by(a.LoadBalancers, 'LoadBalancerName', o.list('names')), 'LoadBalancerArn', o.list('load-balancer-arns')), LBNF, 'load balancers') }));
  def('elbv2 describe-target-groups', 'names? target-group-arns? load-balancer-arn?', (o, a) => ({ TargetGroups: some(by(by(a.TargetGroups, 'TargetGroupName', o.list('names')), 'TargetGroupArn', o.list('target-group-arns')).filter((t) => !o.has('load-balancer-arn') || t.LoadBalancerArns.includes(o.one('load-balancer-arn'))), TGNF, 'target groups') }));
  def('elbv2 describe-listeners', 'load-balancer-arn? listener-arns?', (o, a) => ({ Listeners: by(a.Listeners, 'LoadBalancerArn', o.list('load-balancer-arn')) }));
  const tgOf = (o, a) => a.TargetGroups.find((t) => t.TargetGroupArn === o.one('target-group-arn')) || fail(TGNF, `Target groups '${o.one('target-group-arn')}' not found`);
  def('elbv2 describe-target-health', 'target-group-arn targets?', (o, a) => { const t = tgOf(o, a); return { TargetHealthDescriptions: t._targets.map((x) => ({ Target: x, HealthCheckPort: String(tgPort(t, x)), TargetHealth: health(a, t, x) })) }; });
  const tgPort = (t, x) => (t.HealthCheckPort === 'traffic-port' ? x.Port : t.HealthCheckPort);
  def('elbv2 modify-target-group', 'target-group-arn health-check-path? health-check-port? health-check-protocol? health-check-interval-seconds? health-check-timeout-seconds? healthy-threshold-count? unhealthy-threshold-count? matcher?', (o, a) => {
    const t = tgOf(o, a), path = o.one('health-check-path');
    if (path !== undefined && !path.startsWith('/')) fail('ValidationError', `Health check path '${path}' must begin with a '/' character`);
    if (path) t.HealthCheckPath = path;
    if (o.has('health-check-port')) t.HealthCheckPort = o.one('health-check-port');
    [['health-check-interval-seconds', 'HealthCheckIntervalSeconds'], ['health-check-timeout-seconds', 'HealthCheckTimeoutSeconds'], ['healthy-threshold-count', 'HealthyThresholdCount'], ['unhealthy-threshold-count', 'UnhealthyThresholdCount']].forEach(([k, f]) => { if (o.has(k)) t[f] = o.num(k); });
    if (o.has('matcher')) { const m = String(o.struct('matcher').HttpCode ?? ''), v = [].concat(o.struct('matcher').HttpCode ?? []).join(','); if (!/^[2-4]\d\d([,-]\d{3})*$/.test(v)) fail('ValidationError', `Health check matcher HTTP code '${m}' must be within '200-499' inclusive`); t.Matcher = { HttpCode: v }; }
    return { TargetGroups: [t] };
  });
  function terminate(a, i) {
    i.State = { Code: 48, Name: 'terminated' };
    a.TargetGroups.forEach((t) => { t._targets = t._targets.filter((x) => x.Id !== i.InstanceId); });
    a.Asgs.forEach((g) => { if (!g.Instances.some((x) => x.InstanceId === i.InstanceId)) return; g.Instances = g.Instances.filter((x) => x.InstanceId !== i.InstanceId); settle(a, g); });
  }
  const activity = (a, g, d, cause) => a.Activities.unshift({ ActivityId: hash(`act${a.Activities.length}`, 32), AutoScalingGroupName: g.AutoScalingGroupName, Description: d, Cause: cause, StartTime: a.now, EndTime: a.now, StatusCode: 'Successful', Progress: 100 });
  const subnetsOf = (g) => g.VPCZoneIdentifier.split(',');
  function settle(a, g) {
    const subs = subnetsOf(g), live = () => g.Instances.map((x) => a.Instances.find((i) => i.InstanceId === x.InstanceId)), count = (s) => live().filter((i) => i.SubnetId === s).length;
    const drop = (i, why) => { i.State = { Code: 48, Name: 'terminated' }; g.Instances = g.Instances.filter((x) => x.InstanceId !== i.InstanceId); a.TargetGroups.forEach((t) => { t._targets = t._targets.filter((x) => x.Id !== i.InstanceId); }); activity(a, g, `Terminating EC2 instance: ${i.InstanceId}`, why); };
    const launch = (why) => {
      const s = a.Subnets.find((x) => x.SubnetId === [...subs].sort((x, y) => count(x) - count(y))[0]), v = next(a, 'i'), like = g._template;
      const i = { ...like, InstanceId: v, SubnetId: s.SubnetId, VpcId: s.VpcId, Placement: { AvailabilityZone: s.AvailabilityZone }, PrivateIpAddress: s.CidrBlock.replace(/0\/\d+$/, String(100 + a.n)), State: { Code: 16, Name: 'running' }, LaunchTime: a.now, Tags: [...like.Tags, { Key: 'aws:autoscaling:groupName', Value: g.AutoScalingGroupName }] };
      a.Instances.push(i);
      g.Instances.push({ InstanceId: v, AvailabilityZone: s.AvailabilityZone, LifecycleState: 'InService', HealthStatus: 'Healthy', InstanceType: i.InstanceType, ProtectedFromScaleIn: false });
      a.TargetGroups.filter((t) => g.TargetGroupARNs.includes(t.TargetGroupArn)).forEach((t) => t._targets.push({ Id: v, Port: t.Port }));
      activity(a, g, `Launching a new EC2 instance: ${v}`, why);
    };
    live().filter((i) => !subs.includes(i.SubnetId)).forEach((i) => { launch('instances were launched to balance instances in zones'); drop(i, 'an instance was taken out of service because its subnet is no longer used by the group'); });
    while (g.Instances.length < g.DesiredCapacity) launch(`an instance was started in response to a difference between desired and actual capacity, increasing the capacity to ${g.Instances.length + 1}`);
    while (g.Instances.length > g.DesiredCapacity) drop(live().sort((x, y) => count(y.SubnetId) - count(x.SubnetId))[0], 'an instance was taken out of service in response to a difference between desired and actual capacity');
    for (;;) { const [min, max] = [Math.min, Math.max].map((f) => f(...subs.map(count))); if (max - min < 2) break; launch('rebalancing zones'); drop(live().sort((x, y) => count(y.SubnetId) - count(x.SubnetId))[0], 'rebalancing zones'); }
  }
  const asgOf = (o, a) => a.Asgs.find((g) => g.AutoScalingGroupName === o.one('auto-scaling-group-name')) || fail('ValidationError', `AutoScalingGroup name not found - no such group: ${o.one('auto-scaling-group-name')}`);
  def('autoscaling describe-auto-scaling-groups', 'auto-scaling-group-names?', (o, a) => ({ AutoScalingGroups: by(a.Asgs, 'AutoScalingGroupName', o.list('auto-scaling-group-names')).map((g) => ({ ...g, Instances: g.Instances.map((x) => ({ ...x, HealthStatus: g.HealthCheckType === 'ELB' && a.TargetGroups.some((t) => g.TargetGroupARNs.includes(t.TargetGroupArn) && t._targets.some((y) => y.Id === x.InstanceId && health(a, t, y).State !== 'healthy')) ? 'Unhealthy' : 'Healthy' })) })) }));
  def('autoscaling describe-scaling-activities', 'auto-scaling-group-name?', (o, a) => ({ Activities: by(a.Activities, 'AutoScalingGroupName', o.list('auto-scaling-group-name')) }));
  def('autoscaling update-auto-scaling-group', 'auto-scaling-group-name min-size? max-size? desired-capacity? vpc-zone-identifier? availability-zones? health-check-type? health-check-grace-period?', (o, a) => {
    const g = asgOf(o, a), min = o.num('min-size', g.MinSize), max = o.num('max-size', g.MaxSize), want = o.num('desired-capacity', Math.min(max, Math.max(min, g.DesiredCapacity)));
    if (min > max) fail('ValidationError', `Max bound, ${max}, must be greater than or equal to min bound, ${min}`);
    if (want < min || want > max) fail('ValidationError', `Desired capacity:${want} must be between the specified min size:${min} and max size:${max}`);
    const subs = o.has('vpc-zone-identifier') ? o.o['vpc-zone-identifier'].join(',').split(',').map((s) => s.trim()).filter(Boolean) : null;
    subs?.forEach((s) => { if (!a.Subnets.some((x) => x.SubnetId === s)) fail('ValidationError', `The subnet ID '${s}' does not exist`); });
    const type = o.one('health-check-type');
    if (type && !['EC2', 'ELB'].includes(type)) fail('ValidationError', `Invalid health check type ${type}`);
    Object.assign(g, { MinSize: min, MaxSize: max, DesiredCapacity: want, ...(type ? { HealthCheckType: type } : {}), HealthCheckGracePeriod: o.num('health-check-grace-period', g.HealthCheckGracePeriod) });
    if (subs) { g.VPCZoneIdentifier = subs.join(','); g.AvailabilityZones = [...new Set(subs.map((s) => a.Subnets.find((x) => x.SubnetId === s).AvailabilityZone))]; }
    settle(a, g);
  });
  def('autoscaling set-desired-capacity', 'auto-scaling-group-name desired-capacity honor-cooldown?', (o, a) => { const g = asgOf(o, a), n = o.num('desired-capacity'); if (n < g.MinSize || n > g.MaxSize) fail('ValidationError', `New SetDesiredCapacity value ${n} is ${n < g.MinSize ? `below min value ${g.MinSize}` : `above max value ${g.MaxSize}`} for the AutoScalingGroup.`); g.DesiredCapacity = n; settle(a, g); });

  // бази
  const dbOf = (a, v) => a.Dbs.find((d) => d.DBInstanceIdentifier === v) || fail('DBInstanceNotFound', `DBInstance ${v} not found.`);
  const endpoint = (v) => ({ Address: `${v}.c9xk2example.${REGION}.rds.amazonaws.com`, Port: 5432, HostedZoneId: 'Z1RLNUO7B9Q6NB' });
  const sgRefs = (o, a) => o.list('vpc-security-group-ids').map((g) => ({ VpcSecurityGroupId: look(a, 'SecurityGroups', 'GroupId', g).GroupId, Status: 'active' }));
  const defaultSg = (a) => [{ VpcSecurityGroupId: a.SecurityGroups.find((g) => g.GroupName === 'default').GroupId, Status: 'active' }];
  const okDbName = (a, v) => { if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/i.test(v)) fail('InvalidParameterValue', 'The parameter DBInstanceIdentifier is not a valid identifier.'); if (a.Dbs.some((d) => d.DBInstanceIdentifier === v)) fail('DBInstanceAlreadyExists', 'DB instance already exists'); };
  def('rds describe-db-instances', 'db-instance-identifier? filters?', (o, a) => ({ DBInstances: o.has('db-instance-identifier') ? [dbOf(a, o.one('db-instance-identifier'))] : a.Dbs }));
  def('rds describe-db-snapshots', 'db-instance-identifier? db-snapshot-identifier? snapshot-type?', (o, a) => ({ DBSnapshots: by(by(a.DbSnapshots, 'DBInstanceIdentifier', o.list('db-instance-identifier')), 'DBSnapshotIdentifier', o.list('db-snapshot-identifier')) }));
  const newDb = (o, a, src, name, data) => { const d = { ...src, DBInstanceIdentifier: name, DBInstanceArn: `arn:aws:rds:${REGION}:${ACCOUNT}:db:${name}`, DbiResourceId: `db-${hash(name + a.now, 26).toUpperCase()}`, DBInstanceStatus: 'creating', Endpoint: undefined, InstanceCreateTime: a.now, VpcSecurityGroups: o.has('vpc-security-group-ids') ? sgRefs(o, a) : defaultSg(a), MultiAZ: o.flag('multi-az') ?? false, DeletionProtection: o.flag('deletion-protection') ?? false, DBInstanceClass: o.one('db-instance-class', src.DBInstanceClass), PubliclyAccessible: o.flag('publicly-accessible') ?? false, PendingModifiedValues: {}, LatestRestorableTime: undefined, _ip: `10.30.12.${60 + a.Dbs.length}`, _data: data, _wait: 'available' }; a.Dbs.push(d); return { DBInstance: d }; };
  const RESTORE = 'vpc-security-group-ids? db-subnet-group-name? db-instance-class? multi-az? deletion-protection? publicly-accessible? copy-tags-to-snapshot? db-parameter-group-name?';
  def('rds restore-db-instance-to-point-in-time', `source-db-instance-identifier target-db-instance-identifier restore-time? use-latest-restorable-time? ${RESTORE}`, (o, a) => {
    const s = dbOf(a, o.one('source-db-instance-identifier'));
    okDbName(a, o.one('target-db-instance-identifier'));
    const latest = Date.parse(s.LatestRestorableTime), raw = o.one('restore-time');
    if (!raw && !o.flag('use-latest-restorable-time')) fail('InvalidParameterCombination', 'Вкажи --restore-time або --use-latest-restorable-time');
    const t = raw ? Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(raw) ? raw : `${raw}Z`) : latest;
    if (Number.isNaN(t)) usage(`Invalid timestamp "${raw}". Формат: 2026-12-14T09:41:00Z`);
    if (t > latest) fail('InvalidParameterValue', `The specified instance cannot be restored to a time later than ${s.LatestRestorableTime}`);
    if (t < Date.parse(a.now) - s.BackupRetentionPeriod * 864e5) fail('InvalidParameterValue', 'The specified instance cannot be restored to a time earlier than its backup retention period');
    return newDb(o, a, s, o.one('target-db-instance-identifier'), s._history ? s._history(t) : { ...s._data });
  });
  def('rds restore-db-instance-from-db-snapshot', `db-instance-identifier db-snapshot-identifier ${RESTORE}`, (o, a) => { const n = a.DbSnapshots.find((x) => x.DBSnapshotIdentifier === o.one('db-snapshot-identifier')) || fail('DBSnapshotNotFound', `DBSnapshot not found: ${o.one('db-snapshot-identifier')}`); okDbName(a, o.one('db-instance-identifier')); return newDb(o, a, a.Dbs.find((d) => d.DBInstanceIdentifier === n.DBInstanceIdentifier) || a.Dbs[0], o.one('db-instance-identifier'), { ...n._data }); });
  def('rds create-db-snapshot', 'db-instance-identifier db-snapshot-identifier', (o, a) => { const d = dbOf(a, o.one('db-instance-identifier')), s = { DBSnapshotIdentifier: o.one('db-snapshot-identifier'), DBInstanceIdentifier: d.DBInstanceIdentifier, SnapshotCreateTime: a.now, Status: 'available', SnapshotType: 'manual', AllocatedStorage: d.AllocatedStorage, _data: { ...d._data } }; a.DbSnapshots.push(s); return { DBSnapshot: { ...s, Status: 'creating' } }; });
  def('rds modify-db-instance', 'db-instance-identifier new-db-instance-identifier? vpc-security-group-ids? deletion-protection? backup-retention-period? multi-az? db-instance-class? allocated-storage? publicly-accessible? apply-immediately?', (o, a) => {
    const d = dbOf(a, o.one('db-instance-identifier'));
    if (d.DBInstanceStatus !== 'available') fail('InvalidDBInstanceState', `Database instance is not in available state. Зараз: ${d.DBInstanceStatus}. Дочекайся: aws rds wait db-instance-available`);
    const refs = o.has('vpc-security-group-ids') ? sgRefs(o, a) : null, name = o.one('new-db-instance-identifier'), later = {};
    if (name) { okDbName(a, name); later.DBInstanceIdentifier = name; }
    if (o.has('multi-az')) later.MultiAZ = o.flag('multi-az');
    if (o.has('db-instance-class')) later.DBInstanceClass = o.one('db-instance-class');
    if (o.has('allocated-storage')) later.AllocatedStorage = o.num('allocated-storage');
    if (refs) d.VpcSecurityGroups = refs;
    if (o.has('deletion-protection')) d.DeletionProtection = o.flag('deletion-protection');
    if (o.has('backup-retention-period')) d.BackupRetentionPeriod = o.num('backup-retention-period');
    if (o.has('publicly-accessible')) d.PubliclyAccessible = o.flag('publicly-accessible');
    if (o.flag('apply-immediately')) { Object.assign(d, later); if (name) { d.Endpoint = endpoint(name); d.DBInstanceArn = `arn:aws:rds:${REGION}:${ACCOUNT}:db:${name}`; } } else Object.assign(d.PendingModifiedValues, later);
    return { DBInstance: d };
  });
  def('rds delete-db-instance', 'db-instance-identifier skip-final-snapshot? final-db-snapshot-identifier? delete-automated-backups?', (o, a) => { const d = dbOf(a, o.one('db-instance-identifier')); if (d.DeletionProtection) fail('InvalidParameterCombination', 'Cannot delete protected DB Instance, please disable deletion protection and try again.'); if (!o.flag('skip-final-snapshot') && !o.has('final-db-snapshot-identifier')) fail('InvalidParameterCombination', 'FinalDBSnapshotIdentifier is required unless SkipFinalSnapshot is specified.'); a.Dbs = a.Dbs.filter((x) => x !== d); return { DBInstance: { ...d, DBInstanceStatus: 'deleting' } }; });

  // S3
  const bucketOf = (o, a) => a.Buckets.find((b) => b.Name === o.one('bucket')) || fail('NoSuchBucket', 'The specified bucket does not exist');
  def('s3api list-buckets', '', (o, a) => ({ Buckets: a.Buckets.map((b) => ({ Name: b.Name, CreationDate: b.CreationDate })), Owner: { ID: hash('owner', 32) } }));
  def('s3api get-bucket-policy', 'bucket', (o, a) => { const b = bucketOf(o, a); return b._policy ? { Policy: JSON.stringify(b._policy) } : fail('NoSuchBucketPolicy', 'The bucket policy does not exist'); });
  def('s3api get-bucket-policy-status', 'bucket', (o, a) => { const b = bucketOf(o, a); return b._policy ? { PolicyStatus: { IsPublic: isPublic(b._policy) } } : fail('NoSuchBucketPolicy', 'The bucket policy does not exist'); });
  def('s3api put-bucket-policy', 'bucket policy', (o, a) => { const b = bucketOf(o, a), d = parsePolicy(o, 'policy', b.Name); if (b._pab?.BlockPublicPolicy && isPublic(d)) fail('AccessDenied', `User: arn:aws:iam::${ACCOUNT}:user/engineer is not authorized to perform: s3:PutBucketPolicy because public policies are blocked by the BlockPublicPolicy block public access setting.`); b._policy = d; });
  def('s3api delete-bucket-policy', 'bucket', (o, a) => { delete bucketOf(o, a)._policy; });
  def('s3api get-public-access-block', 'bucket', (o, a) => { const b = bucketOf(o, a); return b._pab ? { PublicAccessBlockConfiguration: b._pab } : fail('NoSuchPublicAccessBlockConfiguration', 'The public access block configuration was not found'); });
  def('s3api put-public-access-block', 'bucket public-access-block-configuration', (o, a) => { const b = bucketOf(o, a), v = o.struct('public-access-block-configuration'), keys = ['BlockPublicAcls', 'IgnorePublicAcls', 'BlockPublicPolicy', 'RestrictPublicBuckets'], bad = Object.keys(v).find((k) => !keys.includes(k)); if (bad) usage(`Unknown parameter in PublicAccessBlockConfiguration: "${bad}", must be one of: ${keys.join(', ')}`); b._pab = Object.fromEntries(keys.map((k) => [k, String(v[k]).toLowerCase() === 'true'])); });
  def('s3api delete-public-access-block', 'bucket', (o, a) => { delete bucketOf(o, a)._pab; });
  def('s3api get-bucket-versioning', 'bucket', (o, a) => { const b = bucketOf(o, a); return b._versioning ? { Status: b._versioning } : undefined; });
  def('s3api put-bucket-versioning', 'bucket versioning-configuration', (o, a) => { const s = o.struct('versioning-configuration').Status; if (!['Enabled', 'Suspended'].includes(s)) fail('MalformedXML', 'Status: Enabled або Suspended'); bucketOf(o, a)._versioning = s; });
  def('s3api list-objects-v2', 'bucket prefix?', (o, a) => ({ Contents: Object.entries(bucketOf(o, a)._objects).filter(([k]) => k.startsWith(o.one('prefix', ''))).map(([Key, Size]) => ({ Key, Size, StorageClass: 'STANDARD' })) }));
  const s3ls = (a, path) => {
    if (!path) return a.Buckets.map((b) => `${b.CreationDate.slice(0, 19).replace('T', ' ')} ${b.Name}`).join('\n');
    const [, name, pre = ''] = path.match(/^(?:s3:\/\/)?([^/]+)\/?(.*)$/) || [], b = a.Buckets.find((x) => x.Name === name) || fail('NoSuchBucket', 'The specified bucket does not exist'), out = new Map();
    Object.entries(b._objects).filter(([k]) => k.startsWith(pre)).forEach(([k, size]) => { const r = k.slice(pre.length), cut = r.indexOf('/'); if (cut >= 0) out.set(`                           PRE ${r.slice(0, cut + 1)}`, 1); else out.set(`2026-12-01 08:00:00 ${String(size).padStart(10)} ${r || k.split('/').pop()}`, 1); });
    return [...out.keys()].join('\n');
  };
  def('s3 ls', '', (o, a) => { opName = 'ListObjectsV2'; return { _text: s3ls(a, o.pos[0]) }; });

  // IAM
  const nse = (what, v) => fail('NoSuchEntity', `The ${what} with name ${v} cannot be found.`);
  const userOf = (o, a) => a.Users.find((u) => u.UserName === o.one('user-name')) || nse('user', o.one('user-name'));
  const roleOf = (o, a) => a.Roles.find((r) => r.RoleName === o.one('role-name')) || nse('role', o.one('role-name'));
  const keyOf = (o, a) => { const u = userOf(o, a), k = u._keys.find((x) => x.AccessKeyId === o.one('access-key-id')) || fail('NoSuchEntity', `The Access Key with id ${o.one('access-key-id')} cannot be found.`); return [u, k]; };
  def('iam list-users', '', (o, a) => ({ Users: a.Users }));
  def('iam get-user', 'user-name', (o, a) => ({ User: userOf(o, a) }));
  def('iam delete-user', 'user-name', (o, a) => { const u = userOf(o, a); if (u._keys.length) fail('DeleteConflict', 'Cannot delete entity, must delete access keys first.'); if (u._attached.length) fail('DeleteConflict', 'Cannot delete entity, must detach all policies first.'); if (Object.keys(u._inline).length) fail('DeleteConflict', 'Cannot delete entity, must delete policies first.'); a.Users = a.Users.filter((x) => x !== u); });
  def('iam list-access-keys', 'user-name?', (o, a) => ({ AccessKeyMetadata: o.has('user-name') ? userOf(o, a)._keys.map((k) => ({ UserName: o.one('user-name'), ...k })) : [] }));
  def('iam update-access-key', 'user-name access-key-id status', (o, a) => { const [, k] = keyOf(o, a), s = o.one('status'); if (!['Active', 'Inactive'].includes(s)) fail('ValidationError', 'Status: Active або Inactive'); k.Status = s; });
  def('iam delete-access-key', 'user-name access-key-id', (o, a) => { const [u, k] = keyOf(o, a); u._keys = u._keys.filter((x) => x !== k); });
  def('iam get-access-key-last-used', 'access-key-id', (o, a) => { const v = o.one('access-key-id'), u = a.Users.find((x) => x._keys.some((k) => k.AccessKeyId === v)) || fail('AccessDenied', `Ключа ${v} у цьому акаунті немає`); return { UserName: u.UserName, AccessKeyLastUsed: u._keys.find((k) => k.AccessKeyId === v)._last || { ServiceName: 'N/A', Region: 'N/A' } }; });
  const polName = (arn) => ({ PolicyName: arn.split('/').pop(), PolicyArn: arn });
  [['user', userOf], ['role', roleOf]].forEach(([w, of]) => {
    def(`iam list-attached-${w}-policies`, `${w}-name`, (o, a) => ({ AttachedPolicies: of(o, a)._attached.map(polName) }));
    def(`iam attach-${w}-policy`, `${w}-name policy-arn`, (o, a) => { const x = of(o, a), p = o.one('policy-arn'); if (!policyDoc(a, p)) fail('NoSuchEntity', `Policy ${p} does not exist or is not attachable.`); if (!x._attached.includes(p)) x._attached.push(p); });
    def(`iam detach-${w}-policy`, `${w}-name policy-arn`, (o, a) => { const x = of(o, a), p = o.one('policy-arn'); if (!x._attached.includes(p)) fail('NoSuchEntity', `Policy ${p} was not found.`); x._attached = x._attached.filter((y) => y !== p); });
    def(`iam list-${w}-policies`, `${w}-name`, (o, a) => ({ PolicyNames: Object.keys(of(o, a)._inline) }));
    def(`iam get-${w}-policy`, `${w}-name policy-name`, (o, a) => { const x = of(o, a), n = o.one('policy-name'); return x._inline[n] ? { [w === 'role' ? 'RoleName' : 'UserName']: x.RoleName || x.UserName, PolicyName: n, PolicyDocument: x._inline[n] } : nse(`${w} policy`, n); });
    def(`iam put-${w}-policy`, `${w}-name policy-name policy-document`, (o, a) => { of(o, a)._inline[o.one('policy-name')] = parsePolicy(o, 'policy-document'); });
    def(`iam delete-${w}-policy`, `${w}-name policy-name`, (o, a) => { const x = of(o, a), n = o.one('policy-name'); if (!x._inline[n]) nse(`${w} policy`, n); delete x._inline[n]; });
  });
  def('iam list-roles', '', (o, a) => ({ Roles: a.Roles }));
  def('iam get-role', 'role-name', (o, a) => ({ Role: roleOf(o, a) }));
  def('iam update-assume-role-policy', 'role-name policy-document', (o, a) => { o.trust = true; roleOf(o, a).AssumeRolePolicyDocument = parsePolicy(o, 'policy-document'); });
  const profOf = (o, a) => a.Profiles.find((p) => p.InstanceProfileName === o.one('instance-profile-name')) || fail('NoSuchEntity', `Instance Profile ${o.one('instance-profile-name')} cannot be found.`);
  const profView = (a, p) => ({ ...p, Roles: p._roles.map((r) => a.Roles.find((x) => x.RoleName === r)).filter(Boolean) });
  def('iam list-instance-profiles', '', (o, a) => ({ InstanceProfiles: a.Profiles.map((p) => profView(a, p)) }));
  def('iam get-instance-profile', 'instance-profile-name', (o, a) => ({ InstanceProfile: profView(a, profOf(o, a)) }));
  def('iam create-instance-profile', 'instance-profile-name', (o, a) => { const n = o.one('instance-profile-name'); if (a.Profiles.some((p) => p.InstanceProfileName === n)) fail('EntityAlreadyExists', `Instance Profile ${n} already exists.`); const p = profile(n, []); a.Profiles.push(p); return { InstanceProfile: profView(a, p) }; });
  def('iam add-role-to-instance-profile', 'instance-profile-name role-name', (o, a) => { const p = profOf(o, a), r = roleOf(o, a); if (p._roles.length) fail('LimitExceeded', 'Cannot exceed quota for InstanceSessionsPerInstanceProfile: 1'); p._roles.push(r.RoleName); });
  def('iam remove-role-from-instance-profile', 'instance-profile-name role-name', (o, a) => { const p = profOf(o, a), r = roleOf(o, a); p._roles = p._roles.filter((x) => x !== r.RoleName); });
  const polOf = (o, a) => a.Policies.find((p) => p.Arn === o.one('policy-arn')) || fail('NoSuchEntity', `Policy ${o.one('policy-arn')} was not found.`);
  def('iam list-policies', 'scope? only-attached?', (o, a) => ({ Policies: [...a.Policies, ...(o.one('scope') === 'Local' ? [] : Object.keys(MANAGED).map((n) => ({ PolicyName: n, Arn: `arn:aws:iam::aws:policy/${n}`, DefaultVersionId: 'v1' })))] }));
  def('iam get-policy', 'policy-arn', (o, a) => ({ Policy: a.Policies.find((p) => p.Arn === o.one('policy-arn')) || (policyDoc(a, o.one('policy-arn')) ? { ...polName(o.one('policy-arn')), Arn: o.one('policy-arn'), PolicyArn: undefined, DefaultVersionId: 'v1' } : polOf(o, a)) }));
  def('iam get-policy-version', 'policy-arn version-id', (o, a) => { const arn = o.one('policy-arn'); if (!a.Policies.some((p) => p.Arn === arn) && policyDoc(a, arn)) return { PolicyVersion: { Document: policyDoc(a, arn), VersionId: 'v1', IsDefaultVersion: true } }; const p = polOf(o, a), v = p._versions.find((x) => x.VersionId === o.one('version-id')) || fail('NoSuchEntity', `Policy ${p.Arn} version ${o.one('version-id')} does not exist or is not attachable.`); return { PolicyVersion: { ...v, IsDefaultVersion: v.VersionId === p.DefaultVersionId } }; });
  def('iam list-policy-versions', 'policy-arn', (o, a) => { const p = polOf(o, a); return { Versions: p._versions.map((v) => ({ VersionId: v.VersionId, IsDefaultVersion: v.VersionId === p.DefaultVersionId, CreateDate: v.CreateDate })) }; });
  def('iam create-policy', 'policy-name policy-document description?', (o, a) => { const p = policy(o.one('policy-name'), parsePolicy(o, 'policy-document'), a.now); if (a.Policies.some((x) => x.Arn === p.Arn)) fail('EntityAlreadyExists', `A policy called ${p.PolicyName} already exists. Duplicate names are not allowed.`); a.Policies.push(p); return { Policy: p }; });
  def('iam create-policy-version', 'policy-arn policy-document set-as-default?', (o, a) => { const p = polOf(o, a), d = parsePolicy(o, 'policy-document'); if (p._versions.length >= 5) fail('LimitExceeded', 'A managed policy can have up to 5 versions. Before you create a new version, you must delete an existing version.'); const v = { VersionId: `v${p._n = (p._n || p._versions.length) + 1}`, CreateDate: a.now, Document: d }; p._versions.unshift(v); if (o.flag('set-as-default')) p.DefaultVersionId = v.VersionId; return { PolicyVersion: { VersionId: v.VersionId, IsDefaultVersion: v.VersionId === p.DefaultVersionId, CreateDate: a.now } }; });
  def('iam set-default-policy-version', 'policy-arn version-id', (o, a) => { const p = polOf(o, a); if (!p._versions.some((v) => v.VersionId === o.one('version-id'))) fail('NoSuchEntity', `Policy version ${o.one('version-id')} does not exist.`); p.DefaultVersionId = o.one('version-id'); });
  def('iam delete-policy-version', 'policy-arn version-id', (o, a) => { const p = polOf(o, a), v = o.one('version-id'); if (v === p.DefaultVersionId) fail('DeleteConflict', 'Cannot delete the default version of a policy.'); p._versions = p._versions.filter((x) => x.VersionId !== v); });
  def('iam simulate-principal-policy', 'policy-source-arn action-names resource-arns? context-entries?', (o, a) => {
    const arn = o.one('policy-source-arn'), x = [...a.Roles, ...a.Users].find((y) => y.Arn === arn) || fail('NoSuchEntity', `Entity ${arn} does not exist`), ctx = Object.fromEntries(o.structs('context-entries').map((c) => [c.ContextKeyName, arr(c.ContextKeyValues)[0]]));
    return { EvaluationResults: o.list('action-names').flatMap((act) => (o.has('resource-arns') ? o.list('resource-arns') : ['*']).map((r) => ({ EvalActionName: act, EvalResourceName: r, EvalDecision: { allow: 'allowed', deny: 'explicitDeny' }[evaluate(docsOf(a, x), act, r, ctx)] || 'implicitDeny' }))) };
  });

  // решта
  def('sts get-caller-identity', '', () => ({ UserId: 'AIDAEXAMPLEENGINEER', Account: ACCOUNT, Arn: `arn:aws:iam::${ACCOUNT}:user/engineer` }));
  def('cloudtrail lookup-events', 'lookup-attributes? start-time? end-time? max-results?', (o, a) => {
    const at = o.structs('lookup-attributes'), ks = ['EventId', 'EventName', 'ReadOnly', 'Username', 'ResourceType', 'ResourceName', 'EventSource', 'AccessKeyId'];
    if (at.length > 1) fail('InvalidLookupAttributesException', 'You can only specify one lookup attribute');
    if (at[0] && !ks.includes(at[0].AttributeKey)) usage(`lookup-attributes: формат AttributeKey=EventName,AttributeValue=…; ключі: ${ks.join(', ')}`);
    const from = o.has('start-time') ? Date.parse(o.one('start-time')) : 0, to = o.has('end-time') ? Date.parse(o.one('end-time')) : Infinity;
    if (Number.isNaN(from) || Number.isNaN(to)) usage('Invalid timestamp. Формат: 2026-12-14T00:00:00Z');
    const l = a.Events.filter((e) => { const t = Date.parse(e.EventTime); return (e._region || REGION) === o.one('region', REGION) && t >= from && t <= to && (!at[0] || (at[0].AttributeKey.startsWith('Resource') ? e.Resources.some((r) => r[at[0].AttributeKey] === at[0].AttributeValue) : String(e[at[0].AttributeKey]) === at[0].AttributeValue)); }).sort((x, y) => Date.parse(y.EventTime) - Date.parse(x.EventTime));
    return { Events: l.slice(0, o.num('max-results', 50)) };
  });
  def('ce get-cost-and-usage', 'time-period granularity metrics group-by? filter?', (o, a) => {
    const g = o.structs('group-by')[0], k = g?.Key;
    if (g && !['SERVICE', 'USAGE_TYPE'].includes(k)) fail('ValidationException', 'Симулятор знає групування за SERVICE та USAGE_TYPE: Type=DIMENSION,Key=USAGE_TYPE');
    const m = o.one('metrics'), sum = {};
    (a.Costs || []).forEach((c) => { const n = k === 'SERVICE' ? c.service : c.usage; sum[n] = (sum[n] || 0) + c.usd; });
    const view = (v) => ({ [m]: { Amount: v.toFixed(2), Unit: 'USD' } });
    return { ResultsByTime: [{ TimePeriod: o.struct('time-period'), Total: g ? {} : view(Object.values(sum).reduce((x, y) => x + y, 0)), Groups: g ? Object.entries(sum).sort((x, y) => y[1] - x[1]).map(([n, v]) => ({ Keys: [n], Metrics: view(v) })) : [], Estimated: false }] };
  });
  const roleOn = (a, i) => { const p = i.IamInstanceProfile && a.Profiles.find((x) => x.Arn === i.IamInstanceProfile.Arn), r = p && a.Roles.find((x) => x.RoleName === p._roles[0]); return r && arr(r.AssumeRolePolicyDocument.Statement).some((s) => s.Effect === 'Allow' && arr(s.Principal?.Service).includes('ec2.amazonaws.com')) ? r : null; };
  const managed = (a, i) => { const r = roleOn(a, i); return i.State.Name === 'running' && !!r && can(a, r, 'ssm:UpdateInstanceInformation', '*') && can(a, r, 'ssmmessages:CreateDataChannel', '*') && (egress(a, i) || ['ssm', 'ssmmessages'].every((s) => a.VpcEndpoints.some((e) => e.VpcEndpointType === 'Interface' && e.VpcId === i.VpcId && e.ServiceName.endsWith(`.${s}`)))); };
  def('ssm describe-instance-information', '', (o, a) => ({ InstanceInformationList: a.Instances.filter((i) => managed(a, i)).map((i) => ({ InstanceId: i.InstanceId, PingStatus: 'Online', PlatformName: 'Amazon Linux', IPAddress: i.PrivateIpAddress })) }));
  def('ssm start-session', 'target', (o, a) => { const v = o.one('target'), i = a.Instances.find((x) => x.InstanceId === v); if (!i || !managed(a, i)) fail('TargetNotConnected', `${v} is not connected.`); return { _session: i, _text: `Starting session with SessionId: engineer-${hash(v, 17)}\nВийти: exit` }; });
  const WAIT = { 'ec2 nat-gateway-available': ['NatGateways', 'NatGatewayId', 'nat-gateway-ids', 'State'], 'rds db-instance-available': ['Dbs', 'DBInstanceIdentifier', 'db-instance-identifier', 'DBInstanceStatus'], 'ec2 snapshot-completed': ['Snapshots', 'SnapshotId', 'snapshot-ids', 'State'], 'elbv2 target-in-service': [] };

  // ---------- запуск ----------
  const ready = (x, field) => { x[field] = x._wait; delete x._wait; if (field === 'DBInstanceStatus') { x.Endpoint = endpoint(x.DBInstanceIdentifier); x.LatestRestorableTime = x.InstanceCreateTime; } };
  function run(w, argv, readFile) {
    const a = w.aws, i0 = argv.findIndex((x) => !x.startsWith('--')), [svc, op, ...rest] = argv.slice(Math.max(0, i0));
    const services = [...new Set(Object.keys(OPS).map((k) => k.split(' ')[0]))];
    if (!svc || svc === 'help' || svc === '--version') return `aws-cli/2 (симулятор). Сервіси: ${services.join(', ')}\nКоманди сервісу: aws ec2 help`;
    if (!services.includes(svc)) usage(`argument command: Invalid choice. Симулятор знає сервіси: ${services.join(', ')}`);
    const ops = Object.keys(OPS).filter((k) => k.startsWith(`${svc} `)).map((k) => k.slice(svc.length + 1));
    if (!op || op === 'help') return `Команди ${svc} у симуляторі:\n  ${ops.sort().join('\n  ')}`;
    if (op === 'wait') {
      const k = `${svc} ${rest[0]}`, d = WAIT[k];
      if (!d) usage(`aws ${svc} wait: симулятор знає ${Object.keys(WAIT).filter((x) => x.startsWith(svc)).join(', ') || 'лише ec2, rds та elbv2'}`);
      opName = pascal(rest[0]);
      if (d.length) { const o = new Args(rest.slice(1), [d[2]], k, readFile); o.list(d[2]).forEach((v) => { const x = a[d[0]].find((y) => y[d[1]] === v) || fail('NotFound', `${v} does not exist`); if (x._wait) ready(x, d[3]); }); }
      return '';
    }
    const cmd = OPS[`${svc} ${op}`];
    if (!cmd) { const common = (x) => { let n = 0; while (n < x.length && x[n] === op[n]) n++; return n; }, near = ops.filter((x) => common(x) > 3).sort((x, y) => common(y) - common(x) || x.length - y.length); usage(`argument operation: Invalid choice: '${op}'. ${near.length ? `Може, ${near.slice(0, 3).join(', ')}?` : `Список: aws ${svc} help`}`); }
    if (rest[0] === 'help') return `aws ${svc} ${op}\n${cmd.spec.filter(Boolean).map((s) => `  --${s.replace(/\?$/, '')}${s.endsWith('?') ? '' : '   (обов’язковий)'}`).join('\n')}`;
    opName = pascal(op).replace(/Db(?=[A-Z])/g, 'DB');
    const o = new Args(argv.filter((x, i) => i !== i0 && i !== i0 + 1), cmd.spec.filter(Boolean), `aws ${svc} ${op}`, readFile);
    if (o.pos.length && `${svc} ${op}` !== 's3 ls') usage(`Unknown options: ${o.pos.join(', ')}`);
    a.NatGateways.forEach((n) => { if (n._wait && (n._seen = (n._seen || 0) + 1) > 2) ready(n, 'State'); });
    a.Dbs.forEach((n) => { if (n._wait && (n._seen = (n._seen || 0) + 1) > 2) ready(n, 'DBInstanceStatus'); });
    const q = o.has('query') ? jmes(o.one('query', '')) : null;
    let out = cmd.run(o, a);
    if (out === undefined) return '';
    if (out._session) { w.host = out._session; return out._text; }
    if (out._text !== undefined) return out._text;
    out = strip(out);
    if (q) out = q(out);
    const f = o.one('output', 'json');
    if (!['json', 'text', 'table', 'yaml'].includes(f)) usage(`argument --output: Invalid choice: ${f}. Є json, text, table`);
    return f === 'text' ? text(out) : f === 'table' ? table(out) : JSON.stringify(out ?? null, null, 4);
  }

  /* Команда всередині сесії на сервері. */
  function host(w, i, [cmd, ...args]) {
    const a = w.aws, die = (m) => { throw new AwsError(m); }, name = (h) => a.Dbs.find((d) => d.Endpoint?.Address === h), role = roleOn(a, i);
    if (i.State.Name !== 'running') { w.host = null; die('Сесію закрито: сервер більше не працює.'); }
    if (cmd === 'sudo') return host(w, i, args);
    const reach = (h, port) => { const d = name(h); if (d) return connect(a, nic(i), dbNic(d), port) && port === 5432 ? 'ok' : 'timeout'; const s = a.Instances.find((x) => x.PrivateIpAddress === h); if (s) return connect(a, nic(i), nic(s), port) ? (s._app?.port === port ? 'ok' : 'refused') : 'timeout'; if (/rds\.amazonaws\.com$/.test(h)) return 'dns'; if (/(^|\.)s3[.-].*amazonaws\.com$/.test(h) && s3Endpoint(a, i.SubnetId)) return 'ok'; return egress(a, i) ? 'ok' : 'timeout'; };
    switch (cmd) {
      case 'exit': case 'logout': w.host = null; return `Exiting session with sessionId: engineer-${hash(i.InstanceId, 17)}.`;
      case 'whoami': return 'ssm-user';
      case 'hostname': return `ip-${i.PrivateIpAddress.replace(/\./g, '-')}`;
      case 'ip': return `inet ${i.PrivateIpAddress}/24 scope global dynamic ens5`;
      case 'curl': {
        const url = args.find((x) => /^(https?:\/\/|localhost|127\.|[\w-]+\.[\w.-]+)/.test(x)) || die('curl: вкажи адресу'), m = url.match(/^(?:(https?):\/\/)?([^/:]+)(?::(\d+))?(\/.*)?$/), h = m[2], port = Number(m[3] || (m[1] === 'https' ? 443 : 80)), path = m[4] || '/';
        if (h === '169.254.169.254') return path.includes('iam') ? role?.RoleName || '404 - Not Found' : '401 - Unauthorized (IMDSv2 спершу просить токен)';
        if (/^(localhost|127\.0\.0\.1)$/.test(h)) { if (i._app?.port !== port) die(`curl: (7) Failed to connect to ${h} port ${port}: Connection refused`); const c = i._app.paths[path] ?? 404; return `HTTP/1.1 ${c} ${{ 200: 'OK', 302: 'Found', 404: 'Not Found' }[c] || ''}${c === 302 ? '\nLocation: /login' : ''}${c === 200 ? '\n\nok' : ''}`; }
        const r = reach(h, port);
        if (r === 'dns') die(`curl: (6) Could not resolve host: ${h}`);
        return r === 'ok' ? 'HTTP/2 200' : die(r === 'refused' ? `curl: (7) Failed to connect to ${h} port ${port}: Connection refused` : `curl: (28) Failed to connect to ${h} port ${port} after 10002 ms: Timeout was reached`);
      }
      case 'nc': case 'telnet': {
        const [h, p] = args.filter((x) => !x.startsWith('-') && !/^\d$/.test(x)), port = Number(p);
        if (!h || !port) die('Приклад: nc -zv адреса 5432');
        const r = reach(h, port);
        return { ok: `Connection to ${h} ${port} port [tcp] succeeded!`, timeout: `nc: connect to ${h} port ${port} (tcp) timed out: Operation timed out`, refused: `nc: connect to ${h} port ${port} (tcp) failed: Connection refused`, dns: `nc: getaddrinfo for host "${h}" port ${port}: Name or service not known` }[r];
      }
      case 'dnf': case 'yum': return egress(a, i) ? 'Last metadata expiration check: 0:00:01 ago.\nNothing to do.\nComplete!' : die('Error: Failed to download metadata for repo \'amazonlinux\': Curl error (28): Timeout was reached');
      case 'psql': {
        const h = args[args.indexOf('-h') + 1] || '', d = name(h), sql = args[args.indexOf('-c') + 1] || '';
        if (!args.includes('-h') || !args.includes('-c')) die("Приклад: psql -h адреса -c 'select count(*) from orders'");
        if (!d) die(`psql: error: could not translate host name "${h}" to address: Name or service not known`);
        if (!connect(a, nic(i), dbNic(d), 5432)) die(`psql: error: connection to server at "${h}" (${d._ip}), port 5432 failed: Connection timed out`);
        if (/\\dt/.test(sql)) return Object.keys(d._data).map((t) => ` public | ${t} | table | shop`).join('\n');
        const t = (sql.match(/from\s+"?(\w+)/i) || [])[1];
        if (!t) die('Симулятор розуміє \\dt і select count(*) from <таблиця>');
        return d._data[t] === undefined ? die(`ERROR:  relation "${t}" does not exist`) : ` count\n-------\n ${d._data[t]}\n(1 row)`;
      }
      case 'aws': {
        const p = args.filter((x) => !x.startsWith('-'));
        if (!role) die('Unable to locate credentials. You can configure credentials by running "aws configure".');
        if (p[0] === 'sts') return JSON.stringify({ Account: ACCOUNT, Arn: `arn:aws:sts::${ACCOUNT}:assumed-role/${role.RoleName}/${i.InstanceId}` }, null, 4);
        const m = (p.find((x) => x.startsWith('s3://')) || '').match(/^s3:\/\/([^/]+)\/?(.*)$/);
        if (p[0] !== 's3' || !m || !['ls', 'cp'].includes(p[1])) die('На сервері симулятор знає: aws sts get-caller-identity, aws s3 ls s3://…, aws s3 cp <файл> s3://…, aws s3 cp s3://… .');
        const to = p[1] === 'cp' && (p[3] || '').startsWith('s3://'), act = p[1] === 'ls' ? 's3:ListBucket' : to ? 's3:PutObject' : 's3:GetObject', deny = { 's3:ListBucket': 'ListObjectsV2', 's3:PutObject': 'PutObject', 's3:GetObject': 'GetObject' }[act], b = a.Buckets.find((x) => x.Name === m[1]);
        if (!egress(a, i) && !s3Endpoint(a, i.SubnetId)) die(`Connect timeout on endpoint URL: "https://${m[1]}.s3.${REGION}.amazonaws.com/"`);
        opName = deny;
        if (!b) fail('NoSuchBucket', 'The specified bucket does not exist');
        const key = to && (!m[2] || m[2].endsWith('/')) ? m[2] + p[2].split('/').pop() : m[2];
        if (!s3Allowed(a, role, act, m[1], key)) die(`${p[1] === 'cp' ? `${to ? 'upload' : 'download'} failed: ` : ''}An error occurred (AccessDenied) when calling the ${deny} operation: User: arn:aws:sts::${ACCOUNT}:assumed-role/${role.RoleName}/${i.InstanceId} is not authorized to perform: ${act}`);
        if (act === 's3:ListBucket') return s3ls(a, `s3://${m[1]}/${m[2]}`);
        if (to) b._objects[key] = 1024; else if (b._objects[key] === undefined) fail('404', `Key "${key}" does not exist`);
        return `${to ? `upload: ./${p[2]} to s3://${m[1]}/${key}` : `download: s3://${m[1]}/${key} to ./${key.split('/').pop()}`}`;
      }
      default: return die(`bash: ${cmd}: command not found. На сервері є: curl, nc, psql, aws, dnf, ls, cat, grep, tail, exit`);
    }
  }

  // ---------- заготовки ----------
  const policy = (name, doc, now) => ({ PolicyName: name, PolicyId: `ANPA${hash(name, 17).toUpperCase()}`, Arn: `arn:aws:iam::${ACCOUNT}:policy/${name}`, DefaultVersionId: 'v1', CreateDate: now, _versions: [{ VersionId: 'v1', CreateDate: now, Document: doc }] });
  const role = (name, service, attached = [], inline = {}) => ({ RoleName: name, RoleId: `AROA${hash(name, 17).toUpperCase()}`, Arn: `arn:aws:iam::${ACCOUNT}:role/${name}`, AssumeRolePolicyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: service }, Action: 'sts:AssumeRole' }] }, _attached: attached, _inline: inline });
  const profile = (name, roles = [name]) => ({ InstanceProfileName: name, InstanceProfileId: `AIPA${hash(name, 17).toUpperCase()}`, Arn: `arn:aws:iam::${ACCOUNT}:instance-profile/${name}`, _roles: roles });
  const user = (name, keys = [], attached = [], inline = {}) => ({ UserName: name, UserId: `AIDA${hash(name, 17).toUpperCase()}`, Arn: `arn:aws:iam::${ACCOUNT}:user/${name}`, _keys: keys, _attached: attached, _inline: inline });
  const allOut = () => [perm({ IpProtocol: '-1', IpRanges: [{ CidrIp: '0.0.0.0/0' }] })];
  const inbound = (port, src, Description) => perm({ IpProtocol: 'tcp', FromPort: port, ToPort: port, ...(src.startsWith('sg-') ? { UserIdGroupPairs: [{ GroupId: src }] } : { IpRanges: [{ CidrIp: src, ...(Description ? { Description } : {}) }] }) });
  const bucket = (Name_, objects = {}, more = {}) => ({ Name: Name_, CreationDate: '2025-03-04T09:12:00+00:00', _objects: objects, _pab: { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true }, ...more });
  const SSM = 'arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore';

  /* Мережа магазину: VPC 10.30.0.0/16, по дві публічні й приватні підмережі, інтернет-шлюз і NAT. */
  function base() {
    const v = id('vpc', 'shop'), igw = id('igw', 'shop'), nat = id('nat', 'shop'), eip = id('eipalloc', 'nat');
    const sub = (n, cidr, az) => ({ SubnetId: id('subnet', n), VpcId: v, CidrBlock: cidr, AvailabilityZone: `${REGION}${az}`, MapPublicIpOnLaunch: n.startsWith('public'), State: 'available', Tags: Name(n) });
    const rt = (n, subs, routes, Main) => { const RouteTableId = id('rtb', n); return { RouteTableId, VpcId: v, Associations: Main ? [{ Main: true, RouteTableAssociationId: id('rtbassoc', n), RouteTableId, AssociationState: { State: 'associated' } }] : subs.map((s) => ({ Main: false, RouteTableAssociationId: id('rtbassoc', s), RouteTableId, SubnetId: id('subnet', s), AssociationState: { State: 'associated' } })), Routes: [{ DestinationCidrBlock: '10.30.0.0/16', GatewayId: 'local', Origin: 'CreateRouteTable', State: 'active' }, ...routes], Tags: Name(n) }; };
    const out = (t) => ({ DestinationCidrBlock: '0.0.0.0/0', ...t, Origin: 'CreateRoute', State: 'active' });
    const g = (n, d, inn) => ({ GroupId: id('sg', n), GroupName: n, Description: d, VpcId: v, IpPermissions: inn, IpPermissionsEgress: allOut(), Tags: Name(n) });
    return {
      now: '2026-12-14T10:20:00+00:00',
      Vpcs: [{ VpcId: v, CidrBlock: '10.30.0.0/16', State: 'available', IsDefault: false, Tags: Name('shop') }],
      Subnets: [sub('public-a', '10.30.1.0/24', 'a'), sub('public-b', '10.30.2.0/24', 'b'), sub('private-a', '10.30.11.0/24', 'a'), sub('private-b', '10.30.12.0/24', 'b')],
      InternetGateways: [{ InternetGatewayId: igw, Attachments: [{ State: 'available', VpcId: v }], Tags: Name('shop') }],
      NatGateways: [{ NatGatewayId: nat, State: 'available', VpcId: v, SubnetId: id('subnet', 'public-a'), ConnectivityType: 'public', CreateTime: '2026-03-02T08:00:00+00:00', NatGatewayAddresses: [{ AllocationId: eip, PublicIp: '203.0.113.10' }], Tags: Name('shop') }],
      Addresses: [{ PublicIp: '203.0.113.10', AllocationId: eip, AssociationId: id('eipassoc', 'nat'), Domain: 'vpc', Tags: Name('shop-nat') }],
      RouteTables: [rt('main', [], [], true), rt('public', ['public-a', 'public-b'], [out({ GatewayId: igw })]), rt('private', ['private-a', 'private-b'], [out({ NatGatewayId: nat })])],
      VpcEndpoints: [],
      SecurityGroups: [
        { ...g('default', 'default VPC security group', []), Tags: [] },
        g('alb', 'Public load balancer', [inbound(443, '0.0.0.0/0')]), g('app', 'Application servers', [inbound(8080, id('sg', 'alb'))]), g('db', 'Database', [inbound(5432, id('sg', 'app'))]),
      ].map((x) => (x.GroupName === 'default' ? { ...x, IpPermissions: [perm({ IpProtocol: '-1', UserIdGroupPairs: [{ GroupId: x.GroupId }] })] } : x)),
      Instances: [], Volumes: [], Snapshots: [], LoadBalancers: [], Listeners: [], TargetGroups: [], Asgs: [], Activities: [], Dbs: [], DbSnapshots: [], Buckets: [],
      Users: [user('engineer', [], ['arn:aws:iam::aws:policy/AdministratorAccess'])], Roles: [role('shop-app', 'ec2.amazonaws.com', [SSM])], Profiles: [profile('shop-app')], Policies: [], Events: [], Costs: [],
    };
  }
  function instance(a, name, subnet, ip, over = {}) {
    const s = a.Subnets.find((x) => tag(x, 'Name') === subnet), groups = over.groups || ['app'], p = a.Profiles.find((x) => x.InstanceProfileName === (over.profile === undefined ? 'shop-app' : over.profile));
    const i = { InstanceId: id('i', name), InstanceType: 't3.small', ImageId: 'ami-0a1b2c3d4e5f60718', State: { Code: 16, Name: 'running' }, LaunchTime: '2026-11-20T07:30:00+00:00', Placement: { AvailabilityZone: s.AvailabilityZone }, VpcId: s.VpcId, SubnetId: s.SubnetId, PrivateIpAddress: ip, ...(over.publicIp ? { PublicIpAddress: over.publicIp } : {}), SecurityGroups: groups.map((g) => ({ GroupId: id('sg', g), GroupName: g })), ...(p ? { IamInstanceProfile: { Arn: p.Arn, Id: p.InstanceProfileId } } : {}), Tags: Name(name), _assoc: id('iip-assoc', name), _files: {}, _app: { port: 8080, paths: { '/': 302, '/login': 200, '/healthz': 200 } }, ...over.extra };
    a.Instances.push(i);
    return i;
  }
  function database(a, name, over = {}) {
    const d = { DBInstanceIdentifier: name, DBInstanceArn: `arn:aws:rds:${REGION}:${ACCOUNT}:db:${name}`, DbiResourceId: `db-${hash(name, 26).toUpperCase()}`, DBInstanceClass: 'db.t4g.medium', Engine: 'postgres', EngineVersion: '17.6', DBInstanceStatus: 'available', MasterUsername: 'shop', DBName: 'shop', Endpoint: endpoint(name), AllocatedStorage: 50, StorageType: 'gp3', StorageEncrypted: true, InstanceCreateTime: '2026-03-02T08:20:00+00:00', BackupRetentionPeriod: 7, LatestRestorableTime: '2026-12-14T10:15:00+00:00', MultiAZ: false, DeletionProtection: true, PubliclyAccessible: false, DBSubnetGroup: { DBSubnetGroupName: 'shop-private', VpcId: a.Vpcs[0].VpcId }, VpcSecurityGroups: [{ VpcSecurityGroupId: id('sg', 'db'), Status: 'active' }], PendingModifiedValues: {}, _ip: '10.30.12.50', _data: { orders: 48211 }, ...over };
    a.Dbs.push(d);
    return d;
  }
  const world = (files, prep) => { const w = { files: { ...files }, cloud: {}, states: {}, locks: {}, backend: null, modules: [], events: [], env: {}, n: 0, aws: base(), host: null }; prep?.(w.aws, w); return w; };
  const words = (w) => { const a = w.aws, out = Object.keys(OPS).flatMap((k) => k.split(' ')); Object.values(OPS).forEach((o) => o.spec.forEach((s) => s && out.push(`--${s.replace(/\?$/, '')}`))); const ids = (x, k = '') => { if (Array.isArray(x)) x.forEach((y) => ids(y, k)); else if (x && typeof x === 'object') Object.entries(x).forEach(([n, y]) => !n.startsWith('_') && ids(y, n)); else if (typeof x === 'string' && /(Id|Arn|Name|Identifier|Address)$/.test(k) && !/\s/.test(x)) out.push(x); }; ids(a); return [...out, 'aws', 'help', 'wait', '--query', '--output', 'text', 'table', 'curl', 'nc', 'psql', 'exit', 'clear', 'cat', 'vim', ...Object.keys(w.files), ...(w.host ? Object.keys(w.host._files) : [])]; };

  window.AWS = { AwsError, ACCOUNT, REGION, S3SVC, SSM, run, host, words, world, id, hash, tag, Name, instance, database, bucket, user, role, profile, policy, inbound, perm, egress, connect, nic, dbNic, tableOf, target, s3Endpoint, s3Allowed, isPublic, can, health, roleOn, jmes };
})();
