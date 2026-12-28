/* Термінал розділу Infra Engineer: робоча станція з текою ~/infra, terraform і aws для перегляду хмари. */
(function () {
  const { terraform, errText, TYPES } = window.TF;
  const { TfError } = window.HCL;
  class ShellError extends Error {}
  const die = (m) => { throw new ShellError(m); };
  const ROOT = '/home/engineer/infra';

  const HELP = [
    'Команди:',
    '  terraform (або tf): init · validate · plan · apply · destroy · fmt · output · show',
    '                      state list|show|mv|rm · import · force-unlock',
    '                      прапорці: -out=план · -var a=b · -var-file=… · -target=… · -replace=…',
    '                      -refresh-only · -generate-config-out=… · -auto-approve',
    '  Файли: ls · cat · vim <файл> · cp · mv · rm · mkdir · grep · sed -i · head · tail · tree · diff',
    '  Хмара, лише перегляд: aws s3 ls · aws s3api get-bucket-tagging --bucket …',
    '                        aws ec2 describe-instances | describe-security-groups | describe-vpcs | describe-subnets',
    '                        aws rds describe-db-instances',
    '  Також: cd · export TF_VAR_a=b · | grep · > файл · && · Tab · ↑/↓ · clear',
    '  Адресу з лапками бери в одинарні: \'aws_s3_bucket.x["key"]\'',
  ].join('\n');

  function tokenize(line) {
    const out = [];
    let cur = null, quote = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quote) { if (c === quote) quote = null; else if (quote === '"' && c === '\\' && /["\\$]/.test(line[i + 1] || '')) cur += line[++i]; else cur += c; continue; }
      if (c === '"' || c === "'") { quote = c; cur = cur ?? ''; continue; }
      if (c === '\\' && i + 1 < line.length) { cur = (cur ?? '') + line[++i]; continue; }
      if (/\s/.test(c)) { if (cur !== null) { out.push(cur); cur = null; } continue; }
      if (c === '#' && cur === null) break;
      const op = line.startsWith('&&', i) ? '&&' : line.startsWith('>>', i) ? '>>' : '|>;'.includes(c) ? c : null;
      if (op) { if (cur !== null) { out.push(cur); cur = null; } out.push({ op }); i += op.length - 1; continue; }
      cur = (cur ?? '') + c;
    }
    if (quote) die('bash: незакриті лапки');
    if (cur !== null) out.push(cur);
    return out;
  }

  class Shell {
    constructor(world, openEditor) { this.w = world; this.openEditor = openEditor; this.cwd = ''; this.pending = null; this.rest = []; }
    prompt() { return this.pending ? '  Enter a value:' : `engineer@lab:~/infra${this.cwd && `/${this.cwd}`}$`; }
    get files() { return this.w.files; }

    path(p) {
      const abs = p.replace(/^~(?=\/|$)/, '/home/engineer'), out = [];
      (abs.startsWith('/') ? abs : `${ROOT}/${this.cwd}/${abs}`).split('/').forEach((x) => { if (x === '..') out.pop(); else if (x && x !== '.') out.push(x); });
      const full = `/${out.join('/')}`;
      if (full !== ROOT && !full.startsWith(`${ROOT}/`)) die(`${p}: симулятор знає лише теку ~/infra`);
      return full.slice(ROOT.length + 1);
    }
    read(p) {
      const f = this.path(p);
      if (f === 'terraform.tfstate' && this.w.states.local) return `${terraform(this.w.backend === 'local' ? this.w : { ...this.w, backend: 'local' }, ['state', 'pull'])}\n`;
      return this.files[f] ?? die(this.isDir(f) ? `${p}: Is a directory` : `${p}: No such file or directory`);
    }
    isDir(f) { return f === '' || Object.keys(this.files).some((x) => x.startsWith(`${f}/`)) || (this.w.dirs || []).includes(f); }
    write(p, text) {
      const f = this.path(p), dir = f.includes('/') ? f.replace(/\/[^/]*$/, '') : '';
      if (/(^|\/)terraform\.tfstate/.test(f)) die('State руками не правлять: одна помилка, і Terraform втратить ресурси. Для цього є terraform state.');
      if (this.isDir(f)) die(`${p}: Is a directory`);
      if (!this.isDir(dir)) die(`${p}: No such file or directory (теки ${dir} ще немає, створи її через mkdir -p)`);
      this.files[f] = text;
    }
    list(dir) {
      const names = new Set(), pre = dir ? `${dir}/` : '';
      [...Object.keys(this.files), ...(this.w.dirs || []).map((d) => `${d}/`)].filter((p) => p.startsWith(pre)).forEach((p) => { const r = p.slice(pre.length); if (r) names.add(r.includes('/') ? `${r.split('/')[0]}/` : r); });
      if (!dir && this.w.states.local) names.add('terraform.tfstate');
      return [...names].sort();
    }

    /* Повертає текст виводу. Якщо команда поставила запитання, наступний рядок піде їй як відповідь. */
    exec(line) {
      const chunks = [];
      try {
        if (this.pending) { const next = this.pending; this.pending = null; chunks.push(next(line.trim())); } else {
          const seqs = [[]];
          tokenize(line).forEach((t) => (t.op === '&&' || t.op === ';' ? seqs.push([]) : seqs[seqs.length - 1].push(t)));
          this.rest = seqs.filter((s) => s.length);
        }
        while (this.rest.length && !this.pending) { const o = this.pipeline(this.rest.shift()); if (o) chunks.push(o); }
      } catch (e) {
        this.rest = [];
        if (e instanceof TfError) chunks.push(errText(e, this.files));
        else if (e instanceof ShellError) chunks.push(e.message);
        else throw e;
      }
      return chunks.join('\n');
    }
    pipeline(tokens) {
      const r = tokens.findIndex((t) => t.op === '>' || t.op === '>>'), dest = r >= 0 ? tokens[r + 1] : null;
      if (r >= 0 && typeof dest !== 'string') die('bash: syntax error near unexpected token `newline\'');
      const cmds = [[]];
      (r >= 0 ? tokens.slice(0, r) : tokens).forEach((t) => (t.op === '|' ? cmds.push([]) : cmds[cmds.length - 1].push(t)));
      let data = null;
      for (const c of cmds) { if (!c.length) die('bash: syntax error near unexpected token `|\''); data = this.run(c, data); }
      if (r < 0) return data;
      if (dest === '/dev/null') return '';
      this.write(dest, (tokens[r].op === '>>' ? this.files[this.path(dest)] || '' : '') + (data ? `${data}\n` : ''));
      return '';
    }

    run([cmd, ...a], stdin) {
      const args = a.filter((x) => !/^-./.test(x));
      const input = (f) => (f ? this.read(f) : stdin ?? die(`${cmd}: потрібен файл`));
      const lines = (t) => { const l = t.split('\n'); if (l[l.length - 1] === '') l.pop(); return l; };
      const count = () => Number((a.join(' ').match(/-n?\s*(\d+)/) || [0, 10])[1]);
      switch (cmd) {
        case 'terraform': case 'tf': {
          if (this.cwd) die('terraform: у симуляторі кореневий модуль один, ~/infra. Повернись туди: cd ~/infra');
          return terraform(this.w, a, (text, next) => { if (stdin !== null) return `${text}\n\n${next(stdin.trim().split('\n')[0])}`; this.pending = next; return text; });
        }
        case 'aws': return this.aws(a);
        case 'help': case '?': return HELP;
        case 'whoami': return 'engineer';
        case 'hostname': return 'lab';
        case 'pwd': return ROOT + (this.cwd && `/${this.cwd}`);
        case 'echo': return a.join(' ');
        case 'clear': return '';
        case 'cd': { const d = args[0] ? this.path(args[0]) : ''; if (!this.isDir(d)) die(`bash: cd: ${args[0]}: No such file or directory`); this.cwd = d; return ''; }
        case 'export': { const m = a.join(' ').match(/^(\w+)=([\s\S]*)$/); if (m) this.w.env[m[1]] = m[2]; return ''; }
        case 'unset': args.forEach((k) => delete this.w.env[k]); return '';
        case 'env': case 'printenv': return Object.entries(this.w.env).map((x) => x.join('=')).join('\n');
        case 'ls': {
          const f = this.path(args[0] || '.');
          if (!this.isDir(f)) { this.read(args[0]); return args[0]; }
          return this.list(f).filter((n) => a.some((x) => /^-\w*a/.test(x)) || !n.startsWith('.')).join('\n');
        }
        case 'tree': case 'find': { const d = this.path(args[0] || '.'); return Object.keys(this.files).filter((p) => !d || p.startsWith(`${d}/`)).sort().join('\n'); }
        case 'mkdir': if (!args.length) die('mkdir: missing operand'); args.forEach((d) => { const f = this.path(d), up = f.replace(/\/?[^/]*$/, ''); if (!a.some((x) => /^-\w*p/.test(x))) { if (this.isDir(f)) die(`mkdir: cannot create directory '${d}': File exists`); if (!this.isDir(up)) die(`mkdir: cannot create directory '${d}': No such file or directory`); } (this.w.dirs = this.w.dirs || []).push(f); }); return '';
        case 'cat': case 'less': case 'more': return (args.length ? args : [undefined]).map((p) => input(p).replace(/\n$/, '')).join('\n');
        case 'head': return lines(input(args.find((x) => !/^\d+$/.test(x)))).slice(0, count()).join('\n');
        case 'tail': return lines(input(args.find((x) => !/^\d+$/.test(x)))).slice(-count()).join('\n');
        case 'wc': return String(lines(input(args[0])).length);
        case 'rm': {
          const deep = a.some((x) => /^-\w*r/.test(x));
          if (!args.length) die('rm: missing operand');
          args.forEach((p) => {
            const f = this.path(p);
            if (/^terraform\.tfstate/.test(f)) die('rm: видалити state означає забути про всі ресурси. Симулятор цього не дозволяє.');
            if (this.files[f] !== undefined) { delete this.files[f]; return; }
            if (!this.isDir(f) || !f) die(`rm: cannot remove '${p}': No such file or directory`);
            if (!deep) die(`rm: cannot remove '${p}': Is a directory`);
            Object.keys(this.files).filter((x) => x.startsWith(`${f}/`)).forEach((x) => delete this.files[x]);
            this.w.dirs = (this.w.dirs || []).filter((x) => x !== f && !x.startsWith(`${f}/`));
          });
          return '';
        }
        case 'cp': case 'mv': {
          const [s, d] = args;
          if (!d) die(`${cmd}: missing destination file operand`);
          const from = this.path(s), text = this.read(s), to = this.isDir(this.path(d)) ? `${d}/${s.split('/').pop()}` : d;
          if (this.path(to) === from) die(`${cmd}: '${s}' and '${d}' are the same file`);
          if (from === 'terraform.tfstate') die(`${cmd}: state переносить terraform init -migrate-state, а не ${cmd}`);
          this.write(to, text);
          if (cmd === 'mv') delete this.files[from];
          return '';
        }
        case 'grep': {
          const has = (c) => a.some((x) => new RegExp(`^-\\w*${c}`).test(x)), deep = has('r') || has('R'), [pat, ...fs] = args;
          if (pat === undefined) die('usage: grep <текст> <файл>');
          let re;
          try { re = new RegExp(has('F') ? pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : pat, has('i') ? 'i' : ''); } catch (e) { die(`grep: неправильний вираз ${pat}`); }
          const names = deep ? Object.keys(this.files).filter((p) => fs.length === 0 || fs.some((f) => { const d = this.path(f); return !d || p === d || p.startsWith(`${d}/`); })).sort() : fs.flatMap((f) => (/\*/.test(f) ? this.list('').filter((n) => new RegExp(`^${f.replace(/\./g, '\\.').replace(/\*/g, '.*')}$`).test(n)) : [f]));
          const pick = (t, n) => lines(t).map((l, i) => [l, i + 1]).filter(([l]) => re.test(l) !== has('v')).map(([l, i]) => `${n && (names.length > 1 || deep) ? `${n}:` : ''}${has('n') ? `${i}:` : ''}${l}`);
          return (names.length ? names.flatMap((n) => pick(deep ? this.files[n] : this.read(n), n)) : deep ? [] : pick(input())).join('\n');
        }
        case 'sed': {
          const m = (args[0] || '').match(/^s(.)((?:\\.|(?!\1).)*)\1((?:\\.|(?!\1).)*)\1(g?)$/);
          if (!a.includes('-i') || !m || !args[1]) die("sed: симулятор підтримує лише sed -i 's/старе/нове/' <файл>");
          const plain = (x) => x.replace(/\\(.)/g, '$1');
          this.write(args[1], this.read(args[1]).split('\n').map((l) => (m[4] ? l.split(plain(m[2])).join(plain(m[3])) : l.replace(plain(m[2]), () => plain(m[3])))).join('\n'));
          return '';
        }
        case 'diff': { const [x, y] = args.map((f) => lines(this.read(f))); if (!y) die('diff: missing operand'); return [...x.filter((l) => !y.includes(l)).map((l) => `< ${l}`), ...y.filter((l) => !x.includes(l)).map((l) => `> ${l}`)].join('\n'); }
        case 'vim': case 'vi': case 'nano': {
          const p = args[0] || die(`${cmd}: вкажи файл, наприклад ${cmd} main.tf`), f = this.path(p);
          if (this.isDir(f)) die(`${cmd}: ${p} це тека`);
          if (/(^|\/)terraform\.tfstate/.test(f)) this.write(p, '');
          this.openEditor({ title: `~/infra/${f}`, text: this.files[f] ?? '', save: (text) => { try { this.write(p, text && !text.endsWith('\n') ? `${text}\n` : text); } catch (e) { if (e instanceof ShellError) return e.message; throw e; } return ''; } });
          return '';
        }
        case 'exit': case 'logout': return 'Це єдина машина в завданні, виходити нікуди.';
        case 'git': return die('git: у симуляторі його немає. Початкові файли поверне кнопка «Почати завдання заново».');
        case 'sudo': return die('sudo: тут не потрібен');
        default: return die(`bash: ${cmd}: command not found. Список команд: help`);
      }
    }

    /* Перегляд хмари. Поля названо так, як у Terraform, щоб їх легко було порівняти. */
    aws(a) {
      const [svc, op, ...rest] = a, all = (t) => Object.values(this.w.cloud).filter((o) => o.type === t);
      const opt = (re) => { const i = rest.findIndex((x) => re.test(x)); return i < 0 ? [] : [...(rest[i].includes('=') ? [rest[i].split('=')[1]] : []), ...rest.slice(i + 1, rest.findIndex((x, j) => j > i && x.startsWith('--')) + 1 || undefined).filter((x) => !x.startsWith('--'))]; };
      const json = (x) => JSON.stringify(x, null, 2);
      if (svc === 'sts') return json({ Account: '111122223333', Arn: 'arn:aws:iam::111122223333:user/engineer' });
      if (svc === 's3' && op === 'ls') {
        if (!rest[0]) return all('aws_s3_bucket').map((o) => o.id).sort().join('\n');
        const b = this.w.cloud[`aws_s3_bucket/${rest[0].replace(/^s3:\/\//, '').replace(/\/.*$/, '')}`] || die('An error occurred (NoSuchBucket) when calling the ListObjectsV2 operation: The specified bucket does not exist');
        const own = Object.keys(this.w.states).filter((k) => k.startsWith(`s3://${b.id}/`)).map((k) => k.slice(6 + b.id.length));
        return [...own, ...(b.objects ? [`(об’єктів: ${b.objects})`] : [])].join('\n') || '(порожньо)';
      }
      if (svc === 's3api') {
        if (op === 'list-buckets') return json(all('aws_s3_bucket').map((o) => o.id).sort());
        const name = opt(/^--bucket/)[0] || die('aws: error: the following arguments are required: --bucket');
        const b = this.w.cloud[`aws_s3_bucket/${name}`] || die('An error occurred (NoSuchBucket): The specified bucket does not exist');
        if (op === 'get-bucket-tagging') return json(b.attrs.tags || {});
        if (op === 'get-bucket-versioning') return json({ Status: this.w.cloud[`aws_s3_bucket_versioning/${name}`]?.attrs.versioning_configuration[0].status || 'Off' });
      }
      const types = { 'ec2 describe-instances': 'aws_instance', 'ec2 describe-security-groups': 'aws_security_group', 'ec2 describe-vpcs': 'aws_vpc', 'ec2 describe-subnets': 'aws_subnet', 'rds describe-db-instances': 'aws_db_instance' }, type = types[`${svc} ${op}`];
      if (!type) die(/^(create|delete|modify|put|terminate|authorize|revoke|run|rm|mb|rb|cp)/.test(op || '') ? 'aws: у симуляторі лише перегляд. Зміни роби через Terraform.' : 'aws: симулятор знає s3 ls, s3api get-bucket-tagging|get-bucket-versioning, ec2 describe-…, rds describe-db-instances');
      const ids = opt(/^--(instance|group|vpc|subnet)-ids|^--db-instance-identifier/), hit = all(type).filter((o) => !ids.length || ids.includes(o.id) || ids.includes(o.attrs.identifier));
      if (ids.length && !hit.length) die(`An error occurred: ${ids.join(', ')} does not exist`);
      return json(hit.map((o) => Object.fromEntries(Object.entries(o.attrs).filter(([, v]) => v !== null))));
    }

    words() {
      const base = ['terraform', 'init', 'validate', 'plan', 'apply', 'destroy', 'fmt', 'output', 'show', 'state', 'list', 'mv', 'rm', 'pull', 'import', 'force-unlock', '-auto-approve', '-out=', '-var-file=', '-var', '-target=', '-replace=', '-refresh-only', '-generate-config-out=', '-migrate-state', '-reconfigure', 'aws', 's3', 's3api', 'ec2', 'rds', 'describe-instances', 'describe-security-groups', 'describe-vpcs', 'describe-subnets', 'describe-db-instances', 'get-bucket-tagging', 'get-bucket-versioning', '--bucket', 'help', 'clear', 'cat', 'vim', 'grep', 'export', 'mkdir'];
      const state = Object.keys(this.w.states[this.w.backend || 'local']?.resources || {});
      return [...new Set([...base, ...Object.keys(this.files).flatMap((p) => (this.cwd && p.startsWith(`${this.cwd}/`) ? [p, p.slice(this.cwd.length + 1)] : [p])), ...state, ...Object.keys(TYPES)])];
    }
  }
  window.InfraShell = { Shell };
})();
