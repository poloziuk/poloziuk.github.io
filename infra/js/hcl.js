/* Невеликий HCL: розбір файлів .tf і .tfvars, обчислення виразів, terraform fmt.
 * Вираз: { k: 'lit'|'tpl'|'ref'|'call'|'list'|'obj'|'for'|'un'|'bin'|'cond', file, line, … }. Блок: { type, labels, attrs, blocks, file, line }. */
(function () {
  /* Помилка Terraform: заголовок, пояснення й місце у файлі. */
  class TfError extends Error {
    constructor(title, detail, node, ctx) { super(title); Object.assign(this, { title, detail, node, ctx }); }
  }
  const UNK = Object.freeze({ unknown: true }); // значення, відоме лише після apply
  class TfSet { constructor(items) { this.items = [...new Set(items)].sort(); } }
  const fail = (title, detail, node, ctx) => { throw new TfError(title, detail, node, ctx); };
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && v !== UNK && !(v instanceof TfSet);
  const hasUnk = (v) => v === UNK || (Array.isArray(v) ? v.some(hasUnk) : v instanceof TfSet ? v.items.some(hasUnk) : isObj(v) && Object.values(v).some(hasUnk));

  // ---------- лексика ----------

  /* Ділить рядок у лапках на шматки тексту й вирази ${…}. from вказує на перший символ після лапки. */
  function template(src, from, line, file, end) {
    const parts = [];
    let cur = '', i = from, at = line;
    for (;;) {
      if (i >= src.length || (end === '"' && src[i] === '\n')) fail('Invalid multi-line string', 'Рядок у лапках не закрито: бракує ".', { file, line });
      if (end === '"' ? src[i] === '"' : src.startsWith(end, i)) break;
      if (src.startsWith('$${', i)) { cur += '${'; i += 3; continue; }
      if (src.startsWith('${', i)) {
        let depth = 1, j = i + 2, q = false;
        for (; j < src.length && depth; j++) { const c = src[j]; if (c === '"' && src[j - 1] !== '\\') q = !q; else if (!q && c === '{') depth++; else if (!q && c === '}') depth--; }
        if (depth) fail('Unterminated template string', 'Немає закритої } для ${.', { file, line: at });
        if (cur) parts.push(cur);
        cur = '';
        const p = new Parser(src.slice(i + 2, j - 1), file, at);
        p.paren = 1;
        parts.push(p.expr());
        p.peek().t === 'eof' || p.oops(p.peek());
        i = j;
        continue;
      }
      if (end === '"' && src[i] === '\\') { cur += { n: '\n', t: '\t', '"': '"', '\\': '\\' }[src[i + 1]] ?? fail('Invalid escape sequence', `Невідома послідовність \\${src[i + 1]}.`, { file, line: at }); i += 2; continue; }
      if (src[i] === '\n') at++;
      cur += src[i++];
    }
    if (cur || !parts.length) parts.push(cur);
    return { parts, next: i + end.length };
  }

  function lex(src, file, line) {
    const out = [];
    let i = 0;
    const push = (t, v) => out.push({ t, v, line, file });
    while (i < src.length) {
      const c = src[i], rest = src.slice(i);
      let m;
      if (c === '\n') { push('nl', '\n'); line++; i++; }
      else if (/\s/.test(c)) i++;
      else if (c === '#' || rest.startsWith('//')) { while (i < src.length && src[i] !== '\n') i++; }
      else if (rest.startsWith('/*')) { const e = src.indexOf('*/', i); const s = src.slice(i, e < 0 ? src.length : e + 2); line += s.split('\n').length - 1; i += s.length; }
      else if (c === '"') { const { parts, next } = template(src, i + 1, line, file, '"'); push('str', parts); i = next; }
      else if ((m = rest.match(/^<<(-?)(\w+)\n/))) {
        const e = rest.slice(m[0].length).match(new RegExp(`^[ \\t]*${m[2]}[ \\t]*$`, 'm'));
        if (!e) fail('Unterminated heredoc', `Немає рядка ${m[2]}, який закриває текст.`, { file, line });
        let body = rest.slice(m[0].length, m[0].length + e.index);
        const len = m[0].length + e.index + e[0].length;
        if (m[1]) { const pad = Math.min(...body.split('\n').filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length)); body = body.split('\n').map((l) => l.slice(pad)).join('\n'); }
        push('str', template(body + '\0', 0, line + 1, file, '\0').parts);
        line += rest.slice(0, len).split('\n').length - 1; i += len;
      } else if ((m = rest.match(/^\d+(\.\d+)?/))) { push('num', Number(m[0])); i += m[0].length; }
      else if ((m = rest.match(/^[A-Za-z_][\w-]*/))) { push('id', m[0]); i += m[0].length; }
      else if ((m = rest.match(/^(\.\.\.|=>|==|!=|<=|>=|&&|\|\||[{}[\]().,:?=<>!+\-*/%])/))) { push('op', m[0]); i += m[0].length; }
      else fail('Invalid character', `Символ ${c} тут не дозволений.${/[“”„«»‘’]/.test(c) ? ' Потрібні прямі лапки ".' : ''}`, { file, line });
    }
    out.push({ t: 'eof', v: 'кінець файлу', line, file });
    return out;
  }

  // ---------- синтаксис ----------

  const PREC = [['||'], ['&&'], ['==', '!='], ['<', '>', '<=', '>='], ['+', '-'], ['*', '/', '%']];
  class Parser {
    constructor(src, file, line = 1) { this.toks = lex(src, file, line); this.i = 0; this.paren = 0; }
    peek(k = 0) { if (this.paren) while (this.toks[this.i].t === 'nl') this.i++; return this.toks[Math.min(this.i + k, this.toks.length - 1)]; }
    next() { const t = this.peek(); if (t.t !== 'eof') this.i++; return t; }
    is(v) { const t = this.peek(); return t.t === 'op' && t.v === v; }
    eat(v) { if (this.is(v)) { this.next(); return true; } return false; }
    need(v) { return this.is(v) ? this.next() : this.oops(this.peek(), v); }
    oops(t, want) { return fail('Invalid expression', `Несподівано тут: ${t.t === 'nl' ? 'кінець рядка' : t.t === 'str' ? 'рядок у лапках' : t.v}${want ? `, а потрібно ${want}` : ''}.`, { file: t.file, line: t.line }); }
    skip() { while (this.toks[this.i].t === 'nl') this.i++; }
    node(k, t, more) { return { k, file: t.file, line: t.line, ...more }; }

    body(end) {
      const out = { attrs: {}, blocks: [] };
      for (;;) {
        this.skip();
        const t = this.peek();
        if (end ? this.is(end) : t.t === 'eof') { this.next(); return out; }
        if (t.t !== 'id') fail(t.t === 'eof' ? 'Unclosed configuration block' : 'Argument or block definition required', t.t === 'eof' ? 'Файл закінчився, а блок не закрито: бракує }.' : 'Тут має бути аргумент вигляду name = value або блок.', { file: t.file, line: t.line });
        this.next();
        if (this.eat('=')) {
          if (out.attrs[t.v]) fail('Attribute redefined', `Аргумент ${t.v} уже задано в рядку ${out.attrs[t.v].at}.`, t);
          const e = this.expr();
          out.attrs[t.v] = Object.assign(e, { at: t.line });
          const n = this.peek();
          if (n.t !== 'nl' && n.t !== 'eof' && !(end && this.is(end))) fail('Missing newline after argument', 'Після значення має починатися новий рядок.', n);
        } else {
          const labels = [];
          while (this.peek().t === 'str' || this.peek().t === 'id') labels.push([].concat(this.next().v).join(''));
          if (!this.is('{')) fail('Invalid block definition', `Після ${t.v} потрібен знак = для аргументу або { для блоку.`, t);
          this.next();
          out.blocks.push({ type: t.v, labels, file: t.file, line: t.line, ...this.body('}') });
        }
      }
    }
    expr() {
      const c = this.bin(0);
      if (!this.is('?')) return c;
      const t = this.next(), a = this.expr();
      this.need(':');
      return this.node('cond', t, { c, a, b: this.expr() });
    }
    bin(p) {
      if (p === PREC.length) return this.unary();
      let l = this.bin(p + 1);
      while (this.peek().t === 'op' && PREC[p].includes(this.peek().v)) { const t = this.next(); l = this.node('bin', t, { op: t.v, l, r: this.bin(p + 1) }); }
      return l;
    }
    unary() { const t = this.peek(); return t.t === 'op' && (t.v === '!' || t.v === '-') ? (this.next(), this.node('un', t, { op: t.v, e: this.unary() })) : this.post(this.atom()); }
    post(e) {
      for (;;) {
        const t = this.peek();
        let step;
        if (this.is('.')) { this.next(); const n = this.next(); step = n.t === 'id' ? { a: n.v } : n.t === 'num' ? { i: this.node('lit', n, { v: n.v }) } : n.v === '*' ? { all: true } : this.oops(n); }
        else if (this.is('[')) { this.paren++; this.next(); if (this.is('*')) { this.next(); step = { all: true }; } else step = { i: this.expr() }; this.need(']'); this.paren--; }
        else return e;
        if (e.k !== 'ref') e = this.node('ref', t, { on: e, steps: [] });
        e.steps.push(step);
      }
    }
    atom() {
      const t = this.next();
      if (t.t === 'num') return this.node('lit', t, { v: t.v });
      if (t.t === 'str') return t.v.length === 1 && typeof t.v[0] === 'string' ? this.node('lit', t, { v: t.v[0] }) : this.node('tpl', t, { parts: t.v });
      if (t.t === 'id') {
        if (['true', 'false', 'null'].includes(t.v)) return this.node('lit', t, { v: { true: true, false: false, null: null }[t.v] });
        if (!this.is('(')) return this.node('ref', t, { root: t.v, steps: [] });
        this.paren++; this.next();
        const args = [];
        while (!this.is(')')) { args.push(this.expr()); this.eat('...'); if (!this.eat(',')) break; }
        this.need(')'); this.paren--;
        return this.node('call', t, { fn: t.v, args });
      }
      if (t.v === '(') { this.paren++; const e = this.expr(); this.need(')'); this.paren--; return e; }
      if (t.v === '[') {
        this.paren++;
        if (this.peek().v === 'for' && this.peek().t === 'id') { const f = this.loop(t); this.need(']'); this.paren--; return f; }
        const items = [];
        while (!this.is(']')) { items.push(this.expr()); if (!this.eat(',')) break; }
        this.need(']'); this.paren--;
        return this.node('list', t, { items });
      }
      if (t.v === '{') {
        const keep = this.paren;
        this.paren = 0; this.skip();
        if (this.peek().v === 'for' && this.peek().t === 'id') { this.paren = 1; const f = this.loop(t, true); this.need('}'); this.paren = keep; return f; }
        const items = [];
        for (this.skip(); !this.is('}'); this.skip()) {
          const n = this.peek(), bare = n.t === 'id' && ['=', ':'].includes(this.peek(1).v);
          const key = bare ? this.node('lit', this.next(), { v: n.v }) : this.expr();
          if (!this.eat('=')) this.need(':');
          items.push([key, this.expr()]);
          if (!this.eat(',') && this.peek().t !== 'nl' && !this.is('}')) this.oops(this.peek(), 'новий рядок або кома');
        }
        this.next(); this.paren = keep;
        return this.node('obj', t, { items });
      }
      return this.oops(t);
    }
    loop(t, map) {
      this.next();
      const names = [this.next().v];
      if (this.eat(',')) names.push(this.next().v);
      if (this.next().v !== 'in') this.oops(t, 'in');
      const over = this.expr();
      this.need(':');
      const a = this.expr();
      let b = null, cond = null;
      if (map) { this.need('=>'); b = this.expr(); }
      if (this.peek().v === 'if' && this.peek().t === 'id') { this.next(); cond = this.expr(); }
      return this.node('for', t, { names, over, a, b, cond });
    }
  }
  const parse = (src, file) => new Parser(src, file).body();
  const parseExpr = (src) => { const p = new Parser(src, '<адреса>'); const e = p.expr(); p.skip(); if (p.peek().t !== 'eof') p.oops(p.peek()); return e; };

  // ---------- значення ----------

  const str = (v, node) => (v === null ? fail('Invalid template interpolation value', 'Значення null не можна вставити в рядок.', node) : typeof v === 'object' ? fail('Invalid template interpolation value', 'У рядок можна вставити лише рядок, число або true/false, а не список чи map.', node) : String(v));
  const seq = (v, node) => (v instanceof TfSet ? v.items : Array.isArray(v) ? v : fail('Invalid function argument', 'Потрібен список або set.', node));
  const ip2n = (s) => s.split('.').reduce((n, x) => n * 256 + Number(x), 0);
  const n2ip = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');
  const FN = {
    length: ([v], n) => (typeof v === 'string' ? v.length : isObj(v) ? Object.keys(v).length : seq(v, n).length),
    tostring: ([v], n) => (v === null ? null : str(v, n)), tonumber: ([v], n) => (v === null ? null : v === '' || Number.isNaN(Number(v)) ? fail('Invalid function argument', `Не вдалося перетворити ${JSON.stringify(v)} на число.`, n) : Number(v)),
    toset: ([v], n) => new TfSet(seq(v, n)), tolist: ([v], n) => [...seq(v, n)], tomap: ([v]) => ({ ...v }),
    merge: (a) => Object.assign({}, ...a.filter(Boolean)), concat: (a, n) => a.flatMap((x) => seq(x, n)), flatten: ([v], n) => seq(v, n).flat(Infinity), distinct: ([v], n) => [...new Set(seq(v, n))], sort: ([v], n) => [...seq(v, n)].sort(),
    lookup: ([m, k, d], n) => (k in m ? m[k] : d !== undefined ? d : fail('Error in function call', `Ключа ${JSON.stringify(k)} у map немає.`, n)),
    keys: ([m]) => Object.keys(m).sort(), values: ([m]) => Object.keys(m).sort().map((k) => m[k]), zipmap: ([k, v]) => Object.fromEntries(k.map((x, i) => [x, v[i]])),
    contains: ([l, x], n) => seq(l, n).includes(x), element: ([l, i], n) => seq(l, n)[i % seq(l, n).length], index: ([l, x], n) => { const i = seq(l, n).indexOf(x); return i < 0 ? fail('Error in function call', 'Елемент не знайдено.', n) : i; },
    join: ([s, l], n) => seq(l, n).map((x) => str(x, n)).join(s), split: ([s, x]) => x.split(s), upper: ([s]) => s.toUpperCase(), lower: ([s]) => s.toLowerCase(), trimspace: ([s]) => s.trim(),
    replace: ([s, a, b]) => s.split(a).join(b), startswith: ([s, p]) => s.startsWith(p), endswith: ([s, p]) => s.endsWith(p), substr: ([s, o, l]) => (l < 0 ? s.slice(o) : s.slice(o, o + l)),
    format: ([f, ...a], n) => { let i = 0; return f.replace(/%(0?)(\d*)([sdvq%])/g, (_, z, w, c) => (c === '%' ? '%' : c === 'q' ? JSON.stringify(a[i++]) : str(a[i++], n).padStart(Number(w) || 0, z || ' '))); },
    coalesce: (a, n) => a.find((x) => x !== null && x !== '') ?? fail('Error in function call', 'Усі аргументи порожні.', n), min: (a) => Math.min(...a), max: (a) => Math.max(...a), abs: ([x]) => Math.abs(x), floor: ([x]) => Math.floor(x), ceil: ([x]) => Math.ceil(x),
    regex: ([r, s], n) => { const m = s.match(new RegExp(r)); return m ? (m.length > 1 ? m.slice(1) : m[0]) : fail('Error in function call', 'Рядок не збігається з виразом.', n); },
    cidrsubnet: ([c, add, num], n) => { const [ip, len] = c.split('/'), to = Number(len) + add; return to > 32 || num >= 2 ** add ? fail('Error in function call', `У ${c} немає підмережі номер ${num} такого розміру.`, n) : `${n2ip(ip2n(ip) + num * 2 ** (32 - to))}/${to}`; },
    cidrhost: ([c, num]) => n2ip(ip2n(c.split('/')[0]) + num), jsonencode: ([v]) => JSON.stringify(v instanceof TfSet ? v.items : v),
  };
  const same = (a, b) => JSON.stringify(a instanceof TfSet ? a.items : a) === JSON.stringify(b instanceof TfSet ? b.items : b);

  /* get(вираз) повертає { v, used }: значення кореня і скільки кроків уже враховано. */
  function evaluate(e, get) {
    const ev = (x) => evaluate(x, get);
    const bool = (x) => { const v = ev(x); return v === UNK || typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : fail('Invalid operand', 'Тут потрібне true або false.', x); };
    switch (e.k) {
      case 'lit': return e.v;
      case 'tpl': { const p = e.parts.map((x) => (typeof x === 'string' ? x : ev(x))); if (e.parts.length === 1) return p[0]; return p.some(hasUnk) ? UNK : p.map((x) => str(x, e)).join(''); }
      case 'list': return e.items.map(ev);
      case 'obj': return Object.fromEntries(e.items.map(([k, v]) => [str(ev(k), k), ev(v)]));
      case 'cond': { const c = bool(e.c); return c === UNK ? UNK : ev(c ? e.a : e.b); }
      case 'un': { if (e.op === '!') { const v = bool(e.e); return v === UNK ? v : !v; } const v = ev(e.e); return v === UNK ? v : -Number(v); }
      case 'bin': {
        if (e.op === '&&' || e.op === '||') { const l = bool(e.l); if (l === (e.op === '||')) return l; const r = bool(e.r); return r === (e.op === '||') ? r : l === UNK ? l : r; }
        const l = ev(e.l), r = ev(e.r);
        if (hasUnk(l) || hasUnk(r)) return UNK;
        if (e.op === '==') return same(l, r);
        if (e.op === '!=') return !same(l, r);
        const [a, b] = [l, r].map((v) => (v === null || typeof v === 'object' || v === '' || Number.isNaN(Number(v)) ? fail('Invalid operand', `Для ${e.op} потрібні числа.${e.op === '+' ? ' Рядки з’єднують так: "${a}${b}".' : ''}`, e) : Number(v)));
        return { '<': a < b, '>': a > b, '<=': a <= b, '>=': a >= b, '+': a + b, '-': a - b, '*': a * b, '/': a / b, '%': a % b }[e.op];
      }
      case 'call': {
        if (e.fn === 'try' || e.fn === 'can') { for (const a of e.args) { try { const v = ev(a); return e.fn === 'can' ? true : v; } catch (x) { if (!(x instanceof TfError)) throw x; } } return e.fn === 'can' ? false : fail('Error in function call', 'Жоден варіант try не спрацював.', e); }
        const f = FN[e.fn] || fail('Call to unknown function', `Функції ${e.fn} немає (або симулятор її не знає).`, e);
        const a = e.args.map(ev);
        if (a.some((x) => x === UNK) || (hasUnk(a) && !['length', 'merge', 'concat', 'tolist', 'values', 'keys', 'flatten'].includes(e.fn))) return UNK;
        try { return f(a, e); } catch (x) { if (x instanceof TfError) throw x; return fail('Invalid function argument', `Функція ${e.fn} отримала аргументи неправильного типу.`, e); }
      }
      case 'for': {
        const over = ev(e.over);
        if (over === UNK) return UNK;
        const rows = isObj(over) ? Object.keys(over).sort().map((k) => [k, over[k]]) : seq(over, e).map((v, i) => [over instanceof TfSet ? v : i, v]);
        const out = [];
        rows.forEach(([k, v]) => {
          const own = e.names.length === 2 ? { [e.names[0]]: k, [e.names[1]]: v } : { [e.names[0]]: v };
          const inner = (r) => (r.root in own ? { v: own[r.root], used: 0 } : get(r));
          if (!e.cond || evaluate(e.cond, inner)) out.push(e.b ? [str(evaluate(e.a, inner), e), evaluate(e.b, inner)] : evaluate(e.a, inner));
        });
        return e.b ? Object.fromEntries(out) : out;
      }
      default: {
        const { v, used } = e.on ? { v: ev(e.on), used: 0 } : get(e);
        const walk = (x, steps) => {
          if (!steps.length || x === UNK) return x;
          const [s, ...rest] = steps;
          if (s.all) return (x instanceof TfSet ? x.items : Array.isArray(x) ? x : isObj(x) && !('id' in x) ? fail('Unsupported attribute', 'Зірочка [*] працює зі списками. Для for_each візьми values(...)[*] або for.', e) : [x]).map((y) => walk(y, rest));
          const k = s.a ?? ev(s.i);
          if (k === UNK) return UNK;
          if (x === null) return fail('Attempt to get attribute from null value', 'Значення null не має атрибутів.', e);
          if (Array.isArray(x)) return typeof k === 'number' || /^\d+$/.test(k) ? (k < x.length ? walk(x[k], rest) : fail('Invalid index', `У списку ${x.length} елементів, номера ${k} немає.`, e)) : fail('Unsupported attribute', `Це список об’єктів. Спершу вибери елемент, наприклад [0], а вже потім .${k}.`, e);
          if (!isObj(x)) return fail(x instanceof TfSet ? 'Invalid index' : 'Unsupported attribute', x instanceof TfSet ? 'До елемента set не можна звернутися за номером.' : `Це просте значення, у нього немає ${k}.`, e);
          return k in x ? walk(x[k], rest) : fail(s.a ? 'Unsupported attribute' : 'Invalid index', `Елемента ${JSON.stringify(k)} тут немає. Є: ${Object.keys(x).slice(0, 8).join(', ') || 'нічого'}.`, e);
        };
        return walk(v, e.steps.slice(used));
      }
    }
  }
  /* Усі звернення виразу, без змінних циклів for. */
  function refs(e, skip = []) {
    if (!e || typeof e !== 'object') return [];
    const all = (l, s = skip) => l.flatMap((x) => refs(x, s));
    switch (e.k) {
      case 'tpl': return all(e.parts);
      case 'list': return all(e.items);
      case 'obj': return all(e.items.flat());
      case 'cond': return all([e.c, e.a, e.b]);
      case 'un': return refs(e.e, skip);
      case 'bin': return all([e.l, e.r]);
      case 'call': return all(e.args);
      case 'for': return [...refs(e.over, skip), ...all([e.a, e.b, e.cond], [...skip, ...e.names])];
      case 'ref': return [...(e.on ? refs(e.on, skip) : skip.includes(e.root) ? [] : [e]), ...all(e.steps.map((s) => s.i))];
      default: return [];
    }
  }

  // ---------- terraform fmt ----------

  function fmt(src) {
    const bare = (l) => l.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/(#|\/\/).*$/, '');
    let depth = 0;
    const lines = src.split('\n').map((raw) => {
      const l = raw.trim(), b = bare(l), close = (b.match(/^[}\])]+/) || [''])[0].length;
      const pad = '  '.repeat(Math.max(0, depth - close));
      depth = Math.max(0, depth + (b.match(/[{[(]/g) || []).length - (b.match(/[}\])]/g) || []).length);
      return l && pad + l;
    });
    const at = (l) => l.match(/^(\s*)("[^"]*"|[\w.-]+)\s*=(?![=>])\s*(.*)$/);
    for (let i = 0; i < lines.length; i++) {
      const group = [];
      for (let j = i; j < lines.length; j++) { const m = at(lines[j]); if (!m || (group.length && m[1] !== group[0][1])) break; group.push(m); if (/[{[(]$/.test(bare(m[3]).trim())) break; }
      if (!group.length) continue;
      const open = /[{[(]$/.test(bare(group[group.length - 1][3]).trim()) && group.length > 1 ? group.pop() : null;
      const w = Math.max(...group.map((m) => m[2].length));
      group.forEach((m, k) => { lines[i + k] = `${m[1]}${m[2].padEnd(w)} = ${m[3]}`; });
      if (open) lines[i + group.length] = `${open[1]}${open[2]} = ${open[3]}`;
      i += group.length - 1 + (open ? 1 : 0);
    }
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '\n');
  }

  window.HCL = { TfError, TfSet, UNK, fail, isObj, hasUnk, parse, parseExpr, evaluate, refs, fmt };
})();
