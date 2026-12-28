/* Невеликий bash: розбір, розкриття змінних і виконання над машиною в пам’яті вкладки.
 * Машина m: { fs, now, … } з box.js. Програми беруться з window.BIN: функція (c) → код виходу. */
(function () {
  class ShErr extends Error { constructor(m, code) { super(m); this.code = code || 1; } }
  class Incomplete extends Error {}
  class Flow extends Error { constructor(kind, n) { super(kind); this.kind = kind; this.n = n; } }
  const META = ' \t\n;&|<>()';
  const KW = new Set(['then', 'elif', 'else', 'fi', 'do', 'done', 'esac', '}', 'in']);
  const ARRAYISH = new Set(['declare', 'local', 'export', 'readonly', 'typeset']);

  // ---------- розбір ----------
  class Parser {
    constructor(src, line) { this.s = src; this.i = 0; this.line = line || 1; this.docs = []; }
    get c() { return this.s[this.i]; }
    at(x) { return this.s.startsWith(x, this.i); }
    fail(tok) { throw new ShErr(`line ${this.line}: syntax error near unexpected token \`${tok === undefined ? this.token() : tok}'`, 2); }
    token() { const m = this.s.slice(this.i).match(/^(\n|&&|\|\||;;|[;&|()<>]|[^\s;&|()<>]+)/); return !m ? 'end of file' : m[0] === '\n' ? 'newline' : m[0]; }
    more(what) { throw new Incomplete(`line ${this.line}: unexpected EOF while looking for matching \`${what}'`); }
    ws() {
      for (;;) {
        if (this.c === ' ' || this.c === '\t' || this.c === '\r') this.i++;
        else if (this.at('\\\n')) { this.i += 2; this.line++; } else if (this.c === '#' && (this.i === 0 || /[\s;&|()]/.test(this.s[this.i - 1]))) { while (this.i < this.s.length && this.c !== '\n') this.i++; } else return;
      }
    }
    nl() { // проходить порожні рядки й дочитує heredoc
      for (;;) {
        this.ws();
        if (this.c !== '\n') return;
        this.i++; this.line++;
        while (this.docs.length) {
          const d = this.docs.shift(), body = [];
          for (;;) {
            if (this.i >= this.s.length) this.more(d.end);
            let e = this.s.indexOf('\n', this.i); if (e < 0) e = this.s.length;
            let l = this.s.slice(this.i, e); this.i = Math.min(e + 1, this.s.length); this.line++;
            if (d.dash) l = l.replace(/^\t+/, '');
            if (l === d.end) break;
            body.push(l);
          }
          const text = body.length ? `${body.join('\n')}\n` : '';
          d.redir.word = d.quoted ? [{ k: 'lit', v: text, q: true }] : new Parser(text, this.line).dq(true);
        }
      }
    }
    peek() { this.ws(); const m = this.s.slice(this.i).match(/^[^\s;&|<>()'"\\$`]+/); return m ? m[0] : ''; }
    kw(k) { if (this.peek() !== k) return false; const n = this.s[this.i + k.length]; if (n !== undefined && !META.includes(n)) return false; this.i += k.length; return true; }
    need(k) { this.nl(); if (!this.kw(k)) { if (this.i >= this.s.length) this.more(k); this.fail(); } }

    program() { const l = this.list([]); this.nl(); if (this.i < this.s.length) this.fail(); return l; }
    /* Список команд до одного зі слів stop або до закритої дужки. */
    list(stop) {
      const items = [];
      for (;;) {
        this.nl();
        if (this.i >= this.s.length || this.c === ')' || this.at(';;')) break;
        const w = this.peek();
        if (stop.includes(w)) break;
        if (KW.has(w) && w !== 'in') this.fail(w);
        const c = this.andor();
        this.ws();
        let bg = false;
        if (this.c === '&' && !this.at('&&')) { bg = true; this.i++; } else if (this.c === ';' && !this.at(';;')) this.i++;
        else if (this.i < this.s.length && this.c !== '\n' && this.c !== ')' && !this.at(';;')) this.fail();
        items.push({ c, bg });
      }
      return { t: 'list', items };
    }
    body(stop) { const l = this.list(stop); if (!l.items.length) { if (this.i >= this.s.length) this.more(stop[0]); this.fail(); } return l; }
    andor() {
      const first = this.pipe(), rest = [];
      for (;;) {
        this.ws();
        const op = this.at('&&') ? '&&' : this.at('||') ? '||' : null;
        if (!op) break;
        this.i += 2; this.nl();
        if (this.i >= this.s.length) this.more(op);
        rest.push([op, this.pipe()]);
      }
      return rest.length ? { t: 'and', first, rest } : first;
    }
    pipe() {
      let neg = false;
      while (this.kw('!')) neg = !neg;
      const cmds = [this.command()];
      for (;;) {
        this.ws();
        if (this.c !== '|' || this.at('||')) break;
        this.i++; if (this.c === '&') { this.i++; cmds[cmds.length - 1].both = true; }
        this.nl(); if (this.i >= this.s.length) this.more('|');
        cmds.push(this.command());
      }
      return cmds.length > 1 || neg ? { t: 'pipe', neg, cmds } : cmds[0];
    }
    command() {
      this.ws();
      const line = this.line, w = this.peek();
      let n = null;
      if (this.at('((')) { this.i += 2; n = { t: 'arith', text: this.arithText() }; } else if (this.c === '(') { this.i++; n = { t: 'sub', body: this.body([')']) }; this.nl(); if (this.c !== ')') this.more(')'); this.i++; } else if (this.kw('{')) { n = { t: 'group', body: this.body(['}']) }; this.need('}'); } else if (this.kw('[[')) n = { t: 'cond', e: this.condOr() }, this.ws(), this.condEnd();
      else if (this.kw('if')) n = this.ifs();
      else if (w === 'while' || w === 'until') { if (this.kw(w)) { const cond = this.body(['do']); this.need('do'); const body = this.body(['done']); this.need('done'); n = { t: 'while', until: w === 'until', cond, body }; } } else if (this.kw('for')) n = this.fors();
      else if (this.kw('case')) n = this.cases();
      else if (this.kw('function')) { this.ws(); const name = this.peek(); this.i += name.length; this.ws(); if (this.c === '(') { this.i++; this.ws(); if (this.c !== ')') this.fail(); this.i++; } this.nl(); return { t: 'func', name, body: this.command(), line }; } else {
        const m = this.s.slice(this.i).match(/^([\w.-]+)[ \t]*\([ \t]*\)/);
        if (m) { this.i += m[0].length; this.nl(); if (this.i >= this.s.length) this.more('{'); return { t: 'func', name: m[1], body: this.command(), line }; }
      }
      if (n) { n.line = line; n.redirs = []; for (;;) { this.ws(); const r = this.redir(); if (!r) break; n.redirs.push(r); } return n; }
      return this.simple(line);
    }
    ifs() {
      const clauses = []; let els = null;
      const cond = this.body(['then']); this.need('then'); clauses.push([cond, this.body(['elif', 'else', 'fi'])]);
      for (;;) {
        this.nl();
        if (this.kw('elif')) { const c = this.body(['then']); this.need('then'); clauses.push([c, this.body(['elif', 'else', 'fi'])]); } else if (this.kw('else')) { els = this.body(['fi']); this.need('fi'); break; } else { this.need('fi'); break; }
      }
      return { t: 'if', clauses, els };
    }
    fors() {
      this.ws();
      if (this.at('((')) {
        this.i += 2; const p = this.arithText().split(';'); if (p.length !== 3) this.fail(';');
        this.ws(); if (this.c === ';') this.i++;
        this.need('do'); const body = this.body(['done']); this.need('done');
        return { t: 'cfor', p, body };
      }
      const name = this.peek(); if (!/^[A-Za-z_]\w*$/.test(name)) { if (!name) this.fail(); throw new ShErr(`line ${this.line}: \`${name}': not a valid identifier`); }
      this.i += name.length; this.nl();
      let words = null;
      if (this.kw('in')) { words = []; for (;;) { this.ws(); if (this.i >= this.s.length) this.more('do'); if (this.c === ';' || this.c === '\n') break; words.push(this.word()); } }
      this.ws(); if (this.c === ';') this.i++;
      this.need('do'); const body = this.body(['done']); this.need('done');
      return { t: 'for', name, words, body };
    }
    cases() {
      this.ws(); const word = this.word(), items = [];
      this.need('in');
      for (;;) {
        this.nl();
        if (this.i >= this.s.length) this.more('esac');
        if (this.kw('esac')) break;
        if (this.c === '(') this.i++;
        const pats = [];
        for (;;) { this.ws(); pats.push(this.word()); this.ws(); if (this.c === '|') { this.i++; continue; } if (this.c !== ')') { if (this.i >= this.s.length) this.more(')'); this.fail(); } this.i++; break; }
        const body = this.list(['esac']); let end = ';;';
        if (this.at(';;&')) { end = ';;&'; this.i += 3; } else if (this.at(';;')) this.i += 2;
        else if (this.at(';&')) { end = ';&'; this.i += 2; }
        items.push({ pats, body, end });
      }
      return { t: 'case', word, items };
    }
    redir() {
      const m = this.s.slice(this.i).match(/^(?:(&>>|&>)|(\d*)(<<<|<<-|<<|>>|>&|<&|>\||<(?!\()|>(?!\()))/);
      if (!m) return null;
      this.i += m[0].length; this.ws();
      const r = { op: m[1] || m[3], fd: m[2] === '' || m[2] === undefined ? null : Number(m[2]), line: this.line };
      if (r.op === '<<' || r.op === '<<-') {
        const from = this.i, w = this.word(); r.dash = r.op === '<<-';
        this.docs.push({ redir: r, dash: r.dash, end: w.map((p) => p.v || '').join(''), quoted: /['"\\]/.test(this.s.slice(from, this.i)) });
        r.op = '<<';
      } else { if (this.i >= this.s.length || this.c === '\n') this.fail(this.c === '\n' ? 'newline' : undefined); r.word = this.word(); }
      return r;
    }
    simple(line) {
      const n = { t: 'simple', assigns: [], words: [], redirs: [], line };
      for (;;) {
        this.ws();
        if (this.i >= this.s.length) break;
        const r = this.redir();
        if (r) { n.redirs.push(r); continue; }
        if (this.c === '<' && this.at('<(')) { n.words.push(this.word()); continue; }
        if (META.includes(this.c)) { if (this.c === '(') this.fail('('); break; }
        const m = this.s.slice(this.i).match(/^([A-Za-z_]\w*)(?:\[([^\]]*)\])?(\+?)=/), decl = n.words.length && ARRAYISH.has(n.words[0].map((p) => p.v).join(''));
        if (m && (!n.words.length || (decl && this.s[this.i + m[0].length] === '('))) {
          this.i += m[0].length;
          const a = { name: m[1], idx: m[2] === undefined ? null : new Parser(m[2], line).dq(true), add: !!m[3] };
          if (this.c === '(') a.list = this.array(); else a.word = this.i >= this.s.length || META.includes(this.c) ? [] : this.word();
          if (n.words.length) n.words.push([{ k: 'assign', a }]); else n.assigns.push(a);
          continue;
        }
        n.words.push(this.word());
      }
      if (!n.words.length && !n.assigns.length && !n.redirs.length) { if (this.i >= this.s.length) this.more('команда'); this.fail(); }
      return n;
    }
    array() {
      this.i++; const out = [];
      for (;;) {
        this.nl();
        if (this.i >= this.s.length) this.more(')');
        if (this.c === ')') { this.i++; return out; }
        const m = this.s.slice(this.i).match(/^\[([^\]]+)\]=/);
        if (m) { this.i += m[0].length; out.push({ key: new Parser(m[1].replace(/^(["'])(.*)\1$/, '$2'), this.line).dq(true), word: META.includes(this.c) ? [] : this.word() }); } else { if (META.includes(this.c)) this.fail(); out.push({ word: this.word() }); }
      }
    }
    arithText() {
      let deep = 0; const from = this.i;
      for (; this.i < this.s.length; this.i++) {
        const c = this.c;
        if (c === '\n') this.line++;
        if (c === '(') deep++; else if (c === ')') { if (!deep && this.s[this.i + 1] === ')') { const t = this.s.slice(from, this.i); this.i += 2; return t; } deep--; }
      }
      return this.more('))');
    }
    word() {
      const p = this.parts((c) => META.includes(c));
      if (!p.length) this.fail();
      return p;
    }
    /* Частини слова до символу, на якому stop повертає true. */
    parts(stop) {
      const out = [], lit = (v, q) => { const l = out[out.length - 1]; if (l && l.k === 'lit' && !!l.q === !!q) l.v += v; else out.push({ k: 'lit', v, q: !!q }); };
      while (this.i < this.s.length) {
        const c = this.c;
        if (this.at('<(') && !out.length) { this.i += 2; const b = this.list([]); if (this.c !== ')') this.more(')'); this.i++; out.push({ k: 'proc', body: b }); continue; }
        if (stop(c)) break;
        if (c === "'") { const e = this.s.indexOf("'", this.i + 1); if (e < 0) this.more("'"); const t = this.s.slice(this.i + 1, e); this.line += t.split('\n').length - 1; lit(t, true); this.i = e + 1; } else if (c === '"') { this.i++; const d = this.dq(false); if (d.length) d.forEach((x) => (x.k === 'lit' ? lit(x.v, true) : out.push(x))); else lit('', true); } else if (c === '\\') { if (this.s[this.i + 1] === '\n') { this.line++; } else if (this.i + 1 >= this.s.length) this.more('\\'); else lit(this.s[this.i + 1], true); this.i += 2; } else if (this.at("$'")) { let j = this.i + 2, t = ''; for (; j < this.s.length && this.s[j] !== "'"; j++) t += this.s[j] === '\\' ? this.s[j] + this.s[++j] : this.s[j]; if (j >= this.s.length) this.more("'"); lit(escapes(t), true); this.i = j + 1; } else if (c === '$' || c === '`') { const d = this.dollar(false); if (typeof d === 'string') lit(d); else out.push(d); } else { if (c === '\n') this.line++; lit(c); this.i++; }
      }
      return out;
    }
    /* Уміст подвійних лапок; heredoc: до кінця тексту. */
    dq(doc) {
      const out = [], lit = (v) => { const l = out[out.length - 1]; if (l && l.k === 'lit') l.v += v; else out.push({ k: 'lit', v, q: true }); };
      for (;;) {
        if (this.i >= this.s.length) { if (doc) return out; this.more('"'); }
        const c = this.c;
        if (c === '"' && !doc) { this.i++; return out; }
        if (c === '\\') { const n = this.s[this.i + 1]; if (n === '\n') { this.i += 2; this.line++; continue; } if (n !== undefined && (doc ? '$`\\' : '$`"\\').includes(n)) { lit(n); this.i += 2; continue; } lit(c); this.i++; continue; }
        if (c === '$' || c === '`') { const d = this.dollar(true); if (typeof d === 'string') lit(d); else out.push(d); continue; }
        if (c === '\n') this.line++;
        lit(c); this.i++;
      }
    }
    dollar(q) {
      if (this.c === '`') { const e = this.s.indexOf('`', this.i + 1); if (e < 0) this.more('`'); const src = this.s.slice(this.i + 1, e); this.i = e + 1; return { k: 'cmd', body: new Parser(src, this.line).program(), q }; }
      this.i++;
      if (this.at('((')) { this.i += 2; return { k: 'arith', text: this.arithText(), q }; }
      if (this.c === '(') { this.i++; const body = this.list([]); if (this.c !== ')') { if (this.i >= this.s.length) this.more(')'); this.fail(); } this.i++; return { k: 'cmd', body, q }; }
      const m = this.s.slice(this.i).match(/^([A-Za-z_]\w*|[?#@*$!\-0-9])/);
      if (m) { this.i += m[0].length; return { k: 'var', name: m[0], q }; }
      if (this.c !== '{') return '$';
      this.i++;
      const v = { k: 'var', q }, bad = () => { throw new ShErr(`line ${this.line}: bad substitution`); };
      if (this.c === '#' && this.s[this.i + 1] !== '}') { v.len = true; this.i++; } else if (this.c === '!') { v.ind = true; this.i++; }
      const n = this.s.slice(this.i).match(/^([A-Za-z_]\w*|[?#@*$!\-]|\d+)/) || bad();
      v.name = n[0]; this.i += n[0].length;
      if (this.c === '[') { this.i++; v.idx = new Parser('', this.line); const f = this.i; let deep = 0; while (this.i < this.s.length && (deep || this.c !== ']')) { if (this.c === '[') deep++; if (this.c === ']') deep--; this.i++; } const t = this.s.slice(f, this.i); this.i++; v.idx = t === '@' || t === '*' ? t : new Parser(t.replace(/^(["'])(.*)\1$/, '$2'), this.line).dq(true); }
      const o = this.s.slice(this.i).match(/^(:-|:=|:\?|:\+|##|%%|\/\/|\/#|\/%|\^\^|,,|[-=?+#%/^,:])/);
      if (o) {
        v.op = o[0]; this.i += o[0].length;
        const until = (chars) => { const p = this.parts((c) => chars.includes(c)); return q ? p.map((x) => (x.k === 'lit' ? x : { ...x, q: true })) : p; };
        if (v.op === ':') { const p = until('}'); v.arg = p; } else if (v.op[0] === '/') { v.arg = until('/}'); if (this.c === '/') { this.i++; v.arg2 = until('}'); } } else v.arg = until('}');
      }
      if (this.c !== '}') { if (this.i >= this.s.length) this.more('}'); bad(); }
      this.i++;
      return v;
    }
    // [[ … ]]
    condEnd() { if (!this.at(']]')) { if (this.i >= this.s.length) this.more(']]'); this.fail(); } this.i += 2; }
    condOr() { let a = this.condAnd(); for (;;) { this.nl(); if (!this.at('||')) return a; this.i += 2; a = { o: '||', a, b: this.condAnd() }; } }
    condAnd() { let a = this.condNot(); for (;;) { this.nl(); if (!this.at('&&')) return a; this.i += 2; a = { o: '&&', a, b: this.condNot() }; } }
    condNot() {
      this.nl();
      if (this.kw('!')) return { o: '!', a: this.condNot() };
      if (this.c === '(') { this.i++; const e = this.condOr(); this.nl(); if (this.c !== ')') this.fail(); this.i++; return e; }
      if (this.i >= this.s.length) this.more(']]');
      const un = this.s.slice(this.i).match(/^-([a-zA-Z])(?=\s)/);
      if (un) { this.i += 2; this.ws(); if (this.at(']]')) this.fail(']]'); return { o: 'un', op: un[1], a: this.word() }; }
      if (this.at(']]')) this.fail(']]');
      const a = this.word(); this.ws();
      const m = this.s.slice(this.i).match(/^(==|!=|=~|=|<|>|-(?:eq|ne|lt|le|gt|ge|nt|ot)(?=\s))/);
      if (!m) return { o: 'un', op: 'n', a };
      this.i += m[0].length; this.ws();
      let deep = 0;
      const b = m[0] === '=~' ? this.parts((c) => { if (c === '(' || c === '[') deep++; else if ((c === ')' || c === ']') && deep) { deep--; return false; } return !deep && ' \t\n'.includes(c); }) : this.word();
      return { o: 'bin', op: m[0], a, b };
    }
  }

  function escapes(t) { return t.replace(/\\(n|t|r|a|b|e|0[0-7]{1,3}|x[0-9a-fA-F]{1,2}|\\|'|")/g, (_, c) => ({ n: '\n', t: '\t', r: '\r', a: '', b: '\b', e: '\x1b', '\\': '\\', "'": "'", '"': '"' }[c] ?? String.fromCharCode(c[0] === 'x' ? parseInt(c.slice(1), 16) : parseInt(c, 8)))); }

  /* Шаблон оболонки → текст регулярного виразу. path: зірочка не переходить через /. */
  function globRe(p, path, lazy) {
    let r = '';
    const any = path ? '[^/]' : '[\\s\\S]';
    for (let i = 0; i < p.length; i++) {
      const c = p[i];
      if (c === '\\') { i++; if (p[i] !== undefined) r += p[i].replace(/[.*+?^${}()|[\]\\/]/, '\\$&'); } else if (c === '*') r += any + (lazy ? '*?' : '*'); else if (c === '?') r += any;
      else if (c === '[') { const m = p.slice(i).match(/^\[([!^]?)(\]?[^\]]*(?:\[:\w+:\][^\]]*)*)\]/); if (!m) r += '\\['; else { r += `[${m[1] ? '^' : ''}${posix(m[2]).replace(/\\(?!\w)/g, '\\\\').replace(/\[/g, '\\[')}]`; i += m[0].length - 1; } } else r += c.replace(/[.*+?^${}()|[\]\\/]/, '\\$&');
    }
    return r;
  }
  const posix = (s) => s.replace(/\[:(\w+):\]/g, (_, n) => ({ digit: '0-9', alpha: 'A-Za-z', alnum: 'A-Za-z0-9', space: '\\s', upper: 'A-Z', lower: 'a-z', punct: '!-/:-@\\[-`{-~', xdigit: '0-9A-Fa-f', blank: ' \\t' }[n] || ''));

  // ---------- арифметика ----------
  function arith(src, sh) {
    const T = src.match(/\s+|0[xX][\da-fA-F]+|\d+#\w+|\d+|[A-Za-z_]\w*(?:\[[^\]]*\])?|\*\*=?|<<=?|>>=?|&&|\|\||\+\+|--|[-+*/%<>=!&|^]=|./g)?.filter((x) => x.trim()) || [];
    let i = 0;
    const bad = (t) => { throw new ShErr(`${src.trim()}: syntax error: ${t === undefined ? 'operand expected' : `invalid arithmetic operator (error token is "${t}")`}`); };
    const num = (v, deep) => { const s = String(v ?? '').trim(); if (!s) return 0; if (/^-?\d+$/.test(s)) { if (/^-?0\d*[89]/.test(s)) throw new ShErr(`${s}: value too great for base (error token is "${s}")`); return /^-?0\d/.test(s) ? parseInt(s, 8) : Number(s); } if (/^0x/i.test(s)) return parseInt(s, 16); if (/^\d+#/.test(s)) return parseInt(s.split('#')[1], Number(s.split('#')[0])); if ((deep || 0) > 5) bad(s); if (/^[A-Za-z_]\w*$/.test(s)) return num(sh.get(s), (deep || 0) + 1); return arith(s, sh); };
    const ref = (t) => { const m = t.match(/^(\w+)(?:\[(.*)\])?$/); return { get: () => num(m[2] === undefined ? sh.getOr(m[1]) : sh.elem(m[1], sh.assoc(m[1]) ? m[2] : arith(m[2], sh))), set: (v) => { sh.set(m[1], String(v), m[2] === undefined ? null : sh.assoc(m[1]) ? m[2] : arith(m[2], sh)); return v; } }; };
    const isName = (t) => /^[A-Za-z_]/.test(t || '');
    const PREC = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
    const div = (a, b, rem) => { if (!b) throw new ShErr(`${src.trim()}: division by 0 (error token is "${T[i - 1]}")`); return rem ? a % b : Math.trunc(a / b); };
    const OP = { '||': (a, b) => +(!!a || !!b), '&&': (a, b) => +(!!a && !!b), '|': (a, b) => a | b, '^': (a, b) => a ^ b, '&': (a, b) => a & b, '==': (a, b) => +(a === b), '!=': (a, b) => +(a !== b), '<': (a, b) => +(a < b), '>': (a, b) => +(a > b), '<=': (a, b) => +(a <= b), '>=': (a, b) => +(a >= b), '<<': (a, b) => a * 2 ** b, '>>': (a, b) => Math.floor(a / 2 ** b), '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => div(a, b), '%': (a, b) => div(a, b, true) };
    const bin = (l) => { if (l === PREC.length) return pow(); let a = bin(l + 1); while (PREC[l].includes(T[i])) { const o = T[i++]; const b = bin(l + 1); a = OP[o](a, b); } return a; };
    const pow = () => { const a = unary(); if (T[i] === '**') { i++; return a ** pow(); } return a; };
    const unary = () => { const t = T[i]; if (t === '-') { i++; return -unary(); } if (t === '+') { i++; return unary(); } if (t === '!') { i++; return +!unary(); } if (t === '~') { i++; return ~unary(); } if (t === '++' || t === '--') { i++; const r = ref(T[i++]); return r.set(r.get() + (t === '++' ? 1 : -1)); } return prim(); };
    const prim = () => {
      const t = T[i++];
      if (t === undefined) bad();
      if (t === '(') { const v = expr(); if (T[i++] !== ')') bad(T[i - 1]); return v; }
      if (/^\d/.test(t)) return num(t);
      if (isName(t)) { const r = ref(t); if (T[i] === '++' || T[i] === '--') { const v = r.get(); r.set(v + (T[i++] === '++' ? 1 : -1)); return v; } return r.get(); }
      return bad(t);
    };
    const expr = () => {
      if (isName(T[i]) && /^([-+*/%&|^]|<<|>>|\*\*)?=$/.test(T[i + 1] || '')) { const r = ref(T[i]), o = T[i + 1].slice(0, -1); i += 2; const v = expr(); return r.set(o ? OP[o](r.get(), v) : v); }
      const c = bin(0);
      if (T[i] !== '?') return c;
      i++; const a = expr(); if (T[i++] !== ':') bad(T[i - 1]); const b = expr(); return c ? a : b;
    };
    if (!T.length) return 0;
    let v = expr();
    while (T[i] === ',') { i++; v = expr(); }
    if (i < T.length) bad(T[i]);
    return v;
  }

  // ---------- виконання ----------
  const inBuf = (s) => ({ s: s || '', i: 0, line() { if (this.i >= this.s.length) return null; let e = this.s.indexOf('\n', this.i); const last = e < 0; if (last) e = this.s.length; const t = this.s.slice(this.i, e); this.i = e + 1; this.eof = last; return t; }, all() { const t = this.s.slice(this.i); this.i = this.s.length; return t; } });

  class Sh {
    constructor(m, o) {
      Object.assign(this, { m, cwd: '/', user: 'root', vars: {}, funcs: {}, opts: {}, args: [], name: 'bash', status: 0, traps: {}, soft: 0, frames: [], loop: 0, steps: { n: 0 }, line: 0, script: false }, o);
    }
    sub(o) { return new Sh(this.m, { ...this, vars: structuredClone(this.vars), opts: { ...this.opts }, funcs: { ...this.funcs }, traps: {}, frames: this.frames.map((f) => structuredClone(f)), ...o }); }
    env() { return Object.fromEntries(Object.entries(this.vars).filter(([, v]) => v.x && typeof v.v === 'string').map(([k, v]) => [k, v.v])); }
    die(m, code) { throw new ShErr(m, code); }
    get(n) {
      if (n === '?') return String(this.status); if (n === '#') return String(this.args.length); if (n === '$') return '4242'; if (n === '!') return this.lastBg || ''; if (n === '-') return Object.keys(this.opts).filter((k) => k.length === 1 && this.opts[k]).join('');
      if (n === '@' || n === '*') return this.args.length ? this.args.join(' ') : undefined;
      if (n === '0') return this.name; if (/^\d+$/.test(n)) return this.args[n - 1];
      if (n === 'RANDOM') return String(Math.floor(Math.random() * 32768)); if (n === 'SECONDS') return String(Math.floor((this.m.now - (this.born ??= this.m.now)) / 1000)); if (n === 'PWD') return this.cwd; if (n === 'LINENO') return String(this.line); if (n === 'EUID' || n === 'UID') return this.user === 'root' ? '0' : '1000';
      const v = this.vars[n]; if (!v) return undefined;
      return typeof v.v === 'string' || v.v === undefined ? v.v : v.v[v.assoc ? '0' : 0];
    }
    getOr(n) { const v = this.get(n); if (v === undefined && this.opts.u) this.die(`${n}: unbound variable`); return v ?? ''; }
    assoc(n) { return !!this.vars[n]?.assoc; }
    elem(n, k) { const v = this.vars[n]?.v; if (v === undefined) return this.get(n); if (typeof v === 'string') return Number(k) === 0 ? v : undefined; if (!this.vars[n].assoc && k < 0) k = Object.keys(v).length + Number(k); return v[k]; }
    all(n) { if (n === '@' || n === '*') return this.args; const v = this.vars[n]?.v; return v === undefined ? [] : typeof v === 'string' ? [v] : Object.values(v); }
    set(n, val, k) {
      const v = this.vars[n] || (this.vars[n] = {});
      if (v.ro) this.die(`${n}: readonly variable`);
      if (v.int && typeof val === 'string') val = String(arith(val, this));
      if (k === null || k === undefined) v.v = v.v !== undefined && typeof v.v === 'object' && typeof val === 'string' ? Object.assign(v.v, { 0: val }) : val;
      else { if (typeof v.v !== 'object') v.v = v.v === undefined ? {} : { 0: v.v }; if (!v.assoc && k < 0) k = Object.keys(v.v).length + k; v.v[k] = val; }
    }
    assign(a, x) {
      const cur = this.vars[a.name];
      if (a.list) {
        if (cur?.ro) this.die(`${a.name}: readonly variable`);
        const o = a.add && cur?.v !== undefined ? (typeof cur.v === 'string' ? { 0: cur.v } : cur.v) : {}, as = cur?.assoc; let n = as ? 0 : Object.keys(o).length;
        a.list.forEach((e) => { if (e.key) { const k = this.str(e.key); o[as ? k : arith(k, this)] = this.str(e.word); } else this.words([e.word]).forEach((w) => { o[n++] = w; }); });
        this.vars[a.name] = { ...cur, v: o };
      } else {
        const k = a.idx ? (this.assoc(a.name) ? this.str(a.idx) : arith(this.str(a.idx), this)) : null;
        let v = this.str(a.word, true);
        if (a.add) { const old = (k === null ? this.get(a.name) : this.elem(a.name, k)) ?? ''; v = cur?.int ? String(arith(`${old || 0}+(${v})`, this)) : old + v; }
        this.set(a.name, v, k);
      }
      if (x) this.vars[a.name].x = true;
    }

    // ---- розкриття ----
    param(p) {
      let val, list = null;
      const { name } = p, multi = p.idx === '@' || p.idx === '*' || ((name === '@' || name === '*') && !p.idx);
      if (p.ind && p.idx && multi) { const v = this.vars[name]?.v; return { list: typeof v === 'object' ? Object.keys(v) : v === undefined ? [] : ['0'], star: p.idx === '*' }; }
      if (multi) { list = this.all(name); val = list.length ? list.join(' ') : undefined; } else if (p.idx) { val = this.elem(name, this.assoc(name) ? this.str(p.idx) : arith(this.str(p.idx), this)); } else val = this.get(name);
      if (p.ind) val = this.get(val ?? '');
      if (p.len) { if (multi) return { v: String(list.length) }; if (val === undefined && this.opts.u) this.die(`${name}: unbound variable`); return { v: String([...(val ?? '')].length) }; }
      const { op } = p, arg = () => this.str(p.arg || []);
      if (op && /^:?[-=?+]$/.test(op)) {
        const none = val === undefined || (op[0] === ':' && val === ''), o = op.slice(-1);
        if (o === '+') return none ? { v: '' } : { parts: p.arg };
        if (none) { if (o === '-') return { parts: p.arg }; if (o === '=') { this.set(name, arg()); return { v: this.get(name) }; } throw new Flow('fatal', `${name}: ${arg() || 'parameter null or not set'}`); }
        return list ? { list, star: name === '*' || p.idx === '*' } : { v: val };
      }
      if (val === undefined && this.opts.u && !multi) this.die(`${name}${p.idx ? '[…]' : ''}: unbound variable`);
      const each = (f) => (list ? { list: list.map(f), star: name === '*' || p.idx === '*' } : { v: f(val ?? '') });
      if (!op) return each((x) => x);
      if (op === ':') {
        const [a, b] = this.str(p.arg).split(/:(?![^(]*\))/), o = arith(a, this), n = b === undefined ? undefined : arith(b, this);
        if (list) { const from = name === '@' || name === '*' ? [this.name, ...list] : list; return { list: from.slice(o, n === undefined ? undefined : o + n) }; }
        const s = val ?? '', st = o < 0 ? Math.max(0, s.length + o) : o;
        return { v: s.slice(st, n === undefined ? undefined : n < 0 ? s.length + n : st + n) };
      }
      const pat = this.pat(p.arg || []);
      if (op === '#' || op === '##') return each((s) => s.replace(new RegExp(`^${globRe(pat, false, op === '#')}`), ''));
      if (op === '%' || op === '%%') return each((s) => { const re = new RegExp(`^${globRe(pat)}$`), idx = [...Array(s.length + 1).keys()]; if (op === '%') idx.reverse(); const k = idx.find((j) => re.test(s.slice(j))); return k === undefined ? s : s.slice(0, k); });
      if (op[0] === '/') { const to = p.arg2 ? this.str(p.arg2) : '', r = globRe(pat), re = op === '/#' ? new RegExp(`^${r}`) : op === '/%' ? new RegExp(`${r}$`) : new RegExp(r, op === '//' ? 'g' : ''); return each((s) => (pat ? s.replace(re, () => to) : s)); }
      if (op === '^^') return each((s) => s.toUpperCase()); if (op === ',,') return each((s) => s.toLowerCase());
      if (op === '^') return each((s) => s.slice(0, 1).toUpperCase() + s.slice(1)); return each((s) => s.slice(0, 1).toLowerCase() + s.slice(1));
    }
    capture(body) {
      let out = '';
      const s = this.sub({ insub: true });
      this.status = s.run(body, { in: this.io?.in || inBuf(''), out: (t) => { out += t; }, err: this.io?.err || (() => {}) });
      return out.replace(/\n+$/, '');
    }
    /* Слово без поділу на поля. */
    str(parts, tilde) {
      return (parts || []).map((p, i) => {
        if (p.k === 'lit') return (i === 0 || tilde) && !p.q && i === 0 ? this.tilde(p.v) : p.v;
        if (p.k === 'cmd') return this.capture(p.body);
        if (p.k === 'arith') return String(arith(this.str(new Parser(p.text, this.line).dq(true)), this));
        if (p.k === 'proc') return this.proc(p);
        const r = this.param(p);
        return r.parts ? this.str(r.parts) : r.list ? r.list.join(r.star ? (this.get('IFS') ?? ' ').slice(0, 1) : ' ') : r.v ?? '';
      }).join('');
    }
    pat(parts) { return (parts || []).map((p) => (p.k === 'lit' && !p.q ? p.v : p.q ? this.str([p]).replace(/[\\*?[\]]/g, '\\$&') : this.str([p]))).join(''); }
    tilde(v) { return v.replace(/^~(\w*)(?=\/|$)/, (all, u) => { const h = u ? this.m.users?.[u]?.home : this.get('HOME') || this.m.users?.[this.user]?.home; return h || all; }); }
    proc(p) { const s = this.sub(); let out = ''; s.run(p.body, { in: inBuf(''), out: (t) => { out += t; }, err: this.io?.err || (() => {}) }); const f = `/dev/fd/${(this.m._fd = (this.m._fd || 62) + 1)}`; this.m.fs[f] = { t: out, m: 0o600, o: this.user, g: this.user, mt: this.m.now }; return f; }
    words(ws) { return ws.flatMap((w) => braces(w).flatMap((x) => this.fields(x))); }
    fields(parts) {
      const out = [], ifs = this.get('IFS') ?? ' \t\n'; let cur = null;
      const add = (s, q) => { cur = cur || { s: '', p: '' }; cur.s += s; cur.p += q ? s.replace(/[\\*?[\]]/g, '\\$&') : s; };
      const cut = () => { if (cur) out.push(cur); cur = null; };
      const split = (s) => {
        if (!ifs) { if (s) add(s); return; }
        const soft = [...ifs].filter((c) => /\s/.test(c)).join(''), hard = [...ifs].filter((c) => !/\s/.test(c)).join('');
        for (let i = 0; i < s.length; i++) { if (soft.includes(s[i])) cut(); else if (hard.includes(s[i])) { cur = cur || { s: '', p: '' }; cut(); } else add(s[i]); }
      };
      const walk = (ps, first) => ps.forEach((p, i) => {
        if (p.k === 'lit') return add(i === 0 && first && !p.q ? this.tilde(p.v) : p.v, p.q);
        if (p.k === 'var') {
          const r = this.param(p);
          if (r.parts) { if (p.q) return add(this.str(r.parts), true); return walk(r.parts); }
          if (r.list) {
            if (p.q && r.star) return add(r.list.join(ifs.slice(0, 1)), true);
            return r.list.forEach((x, n) => { if (n) cut(); if (p.q) add(x, true); else split(x); });
          }
          return p.q ? add(r.v ?? '', true) : split(r.v ?? '');
        }
        const s = this.str([p]);
        return p.q || p.k === 'proc' ? add(s, true) : split(s);
      });
      walk(parts, true); cut();
      return out.flatMap((f) => {
        if (!/(^|[^\\])[*?[]/.test(f.p)) return [f.s];
        const hit = this.glob(f.p);
        return hit.length ? hit : this.opts.nullglob ? [] : [f.s];
      });
    }
    glob(p) {
      const abs = p.startsWith('/'), seg = p.split('/').filter(Boolean); let at = [abs ? '' : null];
      const V = this.m.vfs;
      for (const s of seg) {
        const next = [];
        for (const b of at) {
          const dir = b === null ? this.cwd : b === '' ? '/' : b.startsWith('/') ? b : `${this.cwd}/${b}`, join = (n) => (b === null ? n : `${b}/${n}`);
          if (!/[*?[]/.test(s.replace(/\\./g, ''))) { const n = s.replace(/\\(.)/g, '$1'); if (V.stat(V.abs(`${dir}/${n}`))) next.push(join(n)); continue; }
          const re = new RegExp(`^${globRe(s, true)}$`);
          V.names(V.abs(dir)).filter((n) => re.test(n) && (s.startsWith('.') || !n.startsWith('.'))).forEach((n) => next.push(join(n)));
        }
        at = next;
      }
      return at.filter((x) => x !== null).sort();
    }

    // ---- команди ----
    tick() { if (++this.steps.n > 60000) throw new Flow('limit'); }
    run(node, io) {
      const old = this.io; if (io) this.io = io;
      try { this.exec(node); } catch (e) {
        if (e instanceof Flow && e.kind === 'exit') this.status = e.n;
        else if (e instanceof Flow && e.kind === 'fatal') { this.say(e.n); this.status = this.script ? 1 : 1; } else if (e instanceof Flow && e.kind === 'return' && this.insub) this.status = e.n; else if (e instanceof ShErr) { this.say(e.message); this.status = e.code; } else { this.io = old; throw e; }
      }
      if (this.traps.EXIT && !this.trapping) { this.trapping = true; const st = this.status; this.exitCode = undefined; try { this.exec(new Parser(this.traps.EXIT).program()); this.status = st; } catch (e) { if (e instanceof Flow && e.kind === 'exit') this.status = e.n; else throw e; } this.trapping = false; }
      this.io = old;
      return this.status;
    }
    say(m) { this.io.err(`${this.script ? `${this.name}: line ${this.line}: ` : 'bash: '}${m}\n`); }
    cond(n) { this.soft++; try { this.exec(n); } finally { this.soft--; } return this.status === 0; }
    fail(st) { // код виходу простої команди: set -e і trap ERR
      this.status = st;
      if (!st || this.soft) return;
      if (this.traps.ERR && !this.trapping) { this.trapping = true; this.exec(new Parser(this.traps.ERR).program()); this.trapping = false; this.status = st; }
      if (this.opts.e) throw new Flow('exit', st);
    }
    exec(n) {
      this.tick();
      switch (n.t) {
        case 'list': if (!n.items.length) this.status = 0; for (const x of n.items) { if (x.bg) { const s = this.sub(); this.lastBg = String(5000 + (this.m._bg = (this.m._bg || 0) + 1)); const st = s.run(x.c, this.io); (this.jobs ||= {})[this.lastBg] = st; this.status = 0; } else this.exec(x.c); } return;
        case 'and': {
          let ok = this.cond(n.first);
          n.rest.forEach(([op, c], i) => { if ((op === '&&') !== ok) return; if (i === n.rest.length - 1) this.exec(c); else this.cond(c); ok = this.status === 0; });
          return;
        }
        case 'pipe': {
          if (n.cmds.length === 1) { this.cond(n.cmds[0]); this.status = this.status ? 0 : 1; return; }
          let data = null; const sts = [];
          n.cmds.forEach((c, i) => {
            let out = ''; const last = i === n.cmds.length - 1, w = (t) => { out += t; if (out.length > 4e6) throw new Flow('limit'); };
            const s = this.sub({ insub: true });
            sts.push(s.run(c, { in: data === null ? this.io.in : inBuf(data), out: last ? this.io.out : w, err: c.both ? w : this.io.err }));
            data = out;
          });
          this.vars.PIPESTATUS = { v: { ...sts } };
          let st = sts[sts.length - 1]; if (this.opts.pipefail) st = [...sts].reverse().find((x) => x) ?? 0;
          if (n.neg) { this.status = st ? 0 : 1; return; }
          return this.fail(st);
        }
        case 'simple': return this.simple(n);
        case 'func': this.funcs[n.name] = n.body; this.status = 0; return;
        default: return this.redirect(n.redirs, () => this.compound(n));
      }
    }
    looped(body) { this.loop++; try { this.exec(body); return true; } catch (e) { if (!(e instanceof Flow) || !['break', 'continue'].includes(e.kind)) throw e; if (e.n > 1 && this.loop > 1) throw new Flow(e.kind, e.n - 1); this.status = 0; return e.kind === 'continue'; } finally { this.loop--; } }
    compound(n) {
      switch (n.t) {
        case 'group': return this.exec(n.body);
        case 'sub': { const st = this.sub({ insub: true }).run(n.body, this.io); return this.fail(st); }
        case 'if': for (const [c, b] of n.clauses) if (this.cond(c)) return this.exec(b); this.status = 0; if (n.els) this.exec(n.els); return;
        case 'while': { let st = 0; while (this.cond(n.cond) !== n.until) { this.tick(); const go = this.looped(n.body); st = this.status; if (!go) break; } this.status = st; return; }
        case 'for': { const list = n.words ? this.words(n.words) : [...this.args]; this.status = 0; for (const x of list) { this.tick(); this.set(n.name, x); if (!this.looped(n.body)) break; } return; }
        case 'cfor': { const a = (t) => arith(this.str(new Parser(t, this.line).dq(true)), this); a(n.p[0]); this.status = 0; while (!n.p[1].trim() || a(n.p[1])) { this.tick(); if (!this.looped(n.body)) break; a(n.p[2]); } return; }
        case 'case': {
          const v = this.str(n.word); let through = false; this.status = 0;
          for (const it of n.items) {
            if (!through && !it.pats.some((p) => new RegExp(`^(?:${globRe(this.pat(p))})$`).test(v))) continue;
            this.exec(it.body);
            if (it.end === ';;') return; through = it.end === ';&';
          }
          return;
        }
        case 'arith': return this.fail(arith(this.str(new Parser(n.text, this.line).dq(true)), this) ? 0 : 1);
        case 'cond': return this.fail(this.test2(n.e) ? 0 : 1);
        default: throw new Error(n.t);
      }
    }
    redirect(rs, fn) {
      if (!rs?.length) return fn();
      const io = { ...this.io }, old = this.io, V = this.m.vfs, open = [];
      for (const r of rs) {
        if (r.op === '<<') { io.in = inBuf(this.str(r.word)); continue; }
        const f = this.str(r.word);
        if (r.op === '<<<') { io.in = inBuf(`${f}\n`); continue; }
        if (r.op === '<') { try { io.in = inBuf(V.read(V.abs(f, this.cwd), this.user)); } catch (e) { this.say(`${f}: ${e.message}`); return this.fail(1); } continue; }
        if (r.op === '>&') { if (f === '1' || f === '2') { const t = f === '1' ? io.out : io.err; if ((r.fd ?? 1) === 2) io.err = t; else io.out = t; continue; } if (f === '-') { if ((r.fd ?? 1) === 2) io.err = () => {}; else io.out = () => {}; continue; } }
        if (r.op === '<&') continue;
        const add = r.op === '>>' || r.op === '&>>', p = V.abs(f, this.cwd);
        let w = () => {};
        if (p !== '/dev/null') { try { if (!add || !V.stat(p)) V.write(p, '', this.user); else V.write(p, '', this.user, true); } catch (e) { this.say(`${f}: ${e.message}`); return this.fail(1); } w = (t) => { try { V.write(p, t, this.user, true); } catch (e) { old.err(`bash: write error: ${e.message}\n`); throw new Flow('ioerr'); } }; if (p === '/dev/stderr') w = io.err; if (p === '/dev/stdout') w = io.out; open.push(p); }
        if (r.op[0] === '&' || r.op === '>&') { io.out = w; io.err = w; } else if ((r.fd ?? 1) === 2) io.err = w; else io.out = w;
      }
      this.io = io;
      try { return fn(); } catch (e) { if (e instanceof Flow && e.kind === 'ioerr') { this.io = old; return this.fail(1); } throw e; } finally { this.io = old; }
    }
    simple(n) {
      this.line = n.line;
      const st0 = this.status; this.status = st0;
      const cmd = n.words.length ? n.words.filter((w) => w[0]?.k !== 'assign') : [], arrs = n.words.filter((w) => w[0]?.k === 'assign').map((w) => w[0].a);
      const decl = cmd.length && ARRAYISH.has(cmd[0].map((p) => p.v).join(''));
      const a = decl ? cmd.flatMap((w) => (w[0]?.k === 'lit' && /^\w+\+?=/.test(w[0].v) ? [this.str(w, true)] : this.words([w]))) : this.words(cmd);
      if (this.opts.x && (a.length || n.assigns.length)) this.io.err(`+ ${[...n.assigns.map((x) => (x.list ? `${x.name}=(…)` : `${x.name}=${this.str(x.word)}`)), ...a.map((x) => (/^[\w./:=@%+,-]+$/.test(x) ? x : `'${x}'`))].join(' ')}\n`);
      if (!a.length) {
        const had = n.assigns.some((x) => (x.word || []).some((p) => p.k === 'cmd'));
        this.status = 0;
        return this.redirect(n.redirs, () => { this.status = 0; n.assigns.forEach((x) => this.assign(x)); this.fail(had ? this.status : 0); });
      }
      return this.redirect(n.redirs, () => {
        const name = a[0], args = a.slice(1);
        if (n.assigns.length) {
          const s = this.sub({ insub: false }); n.assigns.forEach((x) => s.assign(x, true));
          if (name === 'read') { const keep = this.vars.IFS; n.assigns.forEach((x) => this.assign(x)); const st = this.call(name, args, arrs); if (keep) this.vars.IFS = keep; else delete this.vars.IFS; return this.fail(st); }
          s.io = this.io; return this.fail(s.call(name, args, arrs));
        }
        return this.fail(this.call(name, args, arrs));
      });
    }
    call(name, a, arrs) {
      if (this.funcs[name]) {
        if (this.frames.length > 60) this.die(`${name}: maximum function nesting level exceeded`);
        const args = this.args, loop = this.loop; this.args = a; this.loop = 0; this.frames.push({});
        try { this.exec(this.funcs[name]); } catch (e) { if (e instanceof Flow && e.kind === 'return') this.status = e.n; else throw e; } finally {
          const f = this.frames.pop(); Object.entries(f).forEach(([k, v]) => { if (v === null) delete this.vars[k]; else this.vars[k] = v; });
          this.args = args; this.loop = loop;
        }
        return this.status;
      }
      if (BUILTIN[name]) { try { return BUILTIN[name].call(this, a, arrs || []) ?? 0; } catch (e) { if (!(e instanceof ShErr)) throw e; this.say(e.message); return e.code; } }
      return this.program(name, a);
    }
    /* Програма з PATH або файл за шляхом. */
    program(name, a, o) {
      const V = this.m.vfs, B = window.BIN;
      let p = null;
      if (name.includes('/')) p = V.abs(name, this.cwd);
      else p = ['/usr/local/bin', '/usr/bin', '/opt/bin'].map((d) => `${d}/${name}`).find((x) => V.stat(x)) || null;
      if (p && !name.includes('/') && B[name] && !this.m.fs[p]) p = null;
      const known = name.includes('/') ? name.match(/^\/(?:usr\/)?s?bin\/([\w.-]+)$/) : null;
      if (p && !(known && B[known[1]] && !V.stat(p))) {
        const f = V.stat(p);
        if (!f) { this.say(`${name}: No such file or directory`); return 127; }
        if (f.d) { this.say(`${name}: Is a directory`); return 126; }
        if (!V.may(this.user, f, 1) || !(f.m & 0o111)) { this.say(`${name}: Permission denied`); return 126; }
        return this.file(p, name, a, o);
      }
      const b = B[known ? known[1] : name];
      if (!b || (this.m.lacks || []).includes(name)) { this.say(`${name}: command not found`); return 127; }
      const c = { a: [...a], name, sh: this, m: this.m, user: this.user, cwd: this.cwd, env: this.env(), in: this.io.in, out: this.io.out, err: this.io.err, stdin: () => this.io.in.all() };
      try { return b(c) ?? 0; } catch (e) { if (e instanceof ShErr) { if (e.message) this.io.err(`${name}: ${e.message}\n`); return e.code; } throw e; }
    }
    file(p, name, a) {
      const f = this.m.vfs.stat(p);
      if (f.prog) { const c = { a: [...a], name, sh: this, m: this.m, user: this.user, cwd: this.cwd, env: this.env(), in: this.io.in, out: this.io.out, err: this.io.err, stdin: () => this.io.in.all() }; try { return window.BIN[f.prog](c) ?? 0; } catch (e) { if (e instanceof ShErr) { if (e.message) this.io.err(`${name}: ${e.message}\n`); return e.code; } throw e; } }
      let src; try { src = this.m.vfs.read(p, this.user); } catch (e) { this.say(`${name}: ${e.message}`); return 126; }
      const bang = src.match(/^#!\s*(\S+)(?:\s+(\S+))?/), int = bang ? (/env$/.test(bang[1]) ? bang[2] : bang[1].split('/').pop()) : 'bash';
      if (/\r/.test(src.split('\n')[0]) && bang) { this.say(`${name}: ${bang[1]}^M: bad interpreter: No such file or directory`); return 126; }
      if (/^python3?/.test(int || '')) return window.BIN.python3({ a: [name, ...a], name: 'python3', sh: this, m: this.m, user: this.user, cwd: this.cwd, env: this.env(), in: this.io.in, out: this.io.out, err: this.io.err, stdin: () => this.io.in.all() });
      if (!/^(ba|da)?sh$/.test(int || '')) { this.say(`${name}: ${bang[1]}: bad interpreter: No such file or directory`); return 126; }
      return this.script_(src, name, a, bang && /-\w*e/.test(src.split('\n')[0]) ? { e: true } : {});
    }
    script_(src, name, a, opts) {
      const s = new Sh(this.m, { cwd: this.cwd, user: this.user, steps: this.steps, name, args: a, script: true, opts: opts || {}, io: this.io, vars: Object.fromEntries(Object.entries(this.env()).map(([k, v]) => [k, { v, x: true }])) });
      let ast; try { ast = new Parser(src).program(); } catch (e) { if (!(e instanceof ShErr || e instanceof Incomplete)) throw e; this.io.err(`${name}: ${e.message}\n`); return 2; }
      return s.run(ast, this.io);
    }

    // ---- умови ----
    fileTest(op, f) {
      const V = this.m.vfs, p = V.abs(f, this.cwd), s = V.stat(p);
      switch (op) { case 'e': case 'a': return !!s; case 'f': return !!s && !s.d; case 'd': return !!s && !!s.d; case 's': return !!s && (!!s.d || V.size(s) > 0); case 'L': case 'h': return !!this.m.fs[p]?.l; case 'r': return !!s && V.may(this.user, s, 4); case 'w': return !!s && V.may(this.user, s, 2); case 'x': return !!s && V.may(this.user, s, 1) && (!!s.d || !!(s.m & 0o111)); case 'S': case 'p': case 'b': case 'c': return false; case 'O': return s?.o === this.user; default: return this.die(`-${op}: unary operator expected`, 2); }
    }
    unary(op, v) { if (op === 'z') return v === ''; if (op === 'n') return v !== ''; if (op === 'v') { const m = v.match(/^(\w+)\[(.*)\]$/); return (m ? this.elem(m[1], m[2]) : this.get(v)) !== undefined; } if (op === 't') return false; return this.fileTest(op, v); }
    int(v) { if (!/^\s*[-+]?\d+\s*$/.test(v)) this.die(`[: ${v}: integer expression expected`, 2); return Number(v); }
    cmp(op, a, b) { const x = { '-eq': a === b, '-ne': a !== b, '-lt': a < b, '-le': a <= b, '-gt': a > b, '-ge': a >= b }; return x[op]; }
    times(op, a, b) { const V = this.m.vfs, s = V.stat(V.abs(a, this.cwd)), t = V.stat(V.abs(b, this.cwd)); return op === '-nt' ? !!s && (!t || s.mt > t.mt) : !!t && (!s || s.mt < t.mt); }
    test2(e) {
      if (e.o === '||') return this.test2(e.a) || this.test2(e.b);
      if (e.o === '&&') return this.test2(e.a) && this.test2(e.b);
      if (e.o === '!') return !this.test2(e.a);
      if (e.o === 'un') return this.unary(e.op, this.str(e.a));
      const a = this.str(e.a);
      if (e.op === '=~') { let re; try { re = new RegExp(posix(e.b.map((p) => (p.k === 'lit' && !p.q ? p.v : p.q ? this.str([p]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : this.str([p]))).join(''))); } catch (x) { return this.die('invalid regular expression', 2); } const m = a.match(re); this.vars.BASH_REMATCH = { v: m ? { ...[...m].map((x) => x ?? '') } : {} }; return !!m; }
      if (['==', '=', '!='].includes(e.op)) return new RegExp(`^(?:${globRe(this.pat(e.b))})$`).test(a) === (e.op !== '!=');
      const b = this.str(e.b);
      if (e.op === '<') return a < b; if (e.op === '>') return a > b;
      if (e.op === '-nt' || e.op === '-ot') return this.times(e.op, a, b);
      return this.cmp(e.op, arith(a, this), arith(b, this));
    }
    test(a) {
      let i = 0; const end = a.length;
      const or = () => { let x = and(); while (a[i] === '-o') { i++; const y = and(); x = x || y; } return x; };
      const and = () => { let x = not(); while (a[i] === '-a') { i++; const y = not(); x = x && y; } return x; };
      const BIN2 = ['=', '==', '!=', '<', '>', '-eq', '-ne', '-lt', '-le', '-gt', '-ge', '-nt', '-ot'];
      const not = () => {
        if (a[i] === '!' && end - i > 1) { i++; return !not(); }
        if (BIN2.includes(a[i + 1])) { const x = a[i], op = a[i + 1], y = a[i + 2]; i += 3; if (y === undefined) this.die('[: argument expected', 2); if (op === '=' || op === '==') return x === y; if (op === '!=') return x !== y; if (op === '<') return x < y; if (op === '>') return x > y; if (op === '-nt' || op === '-ot') return this.times(op, x, y); return this.cmp(op, this.int(x), this.int(y)); }
        if (/^-[a-zA-Z]$/.test(a[i] || '') && end - i > 1 && a[i + 1] !== '-a' && a[i + 1] !== '-o') { const op = a[i][1], v = a[i + 1]; i += 2; return this.unary(op, v); }
        if (BIN2.includes(a[i]) && end - i > 1) this.die(`[: ${a[i]}: unary operator expected`, 2);
        return !!a[i++];
      };
      if (!end) return false;
      const r = or();
      if (i < end) this.die('[: too many arguments', 2);
      return r;
    }
  }

  /* {a,b} і {1..5} поза лапками. */
  function braces(w) {
    if (!w.some((p) => p.k === 'lit' && !p.q && p.v.includes('{'))) return [w];
    const it = w.flatMap((p) => (p.k === 'lit' && !p.q ? [...p.v] : [p]));
    const join = (l) => l.reduce((o, x) => { const t = o[o.length - 1]; if (typeof x === 'string') { if (t && t.k === 'lit' && !t.q) t.v += x; else o.push({ k: 'lit', v: x, q: false }); } else o.push(x); return o; }, []);
    const go = (l) => {
      for (let i = 0; i < l.length; i++) {
        if (l[i] !== '{') continue;
        let deep = 0, j = i; const cuts = [];
        for (; j < l.length; j++) { if (l[j] === '{') deep++; else if (l[j] === '}') { if (!--deep) break; } else if (l[j] === ',' && deep === 1) cuts.push(j); }
        if (j >= l.length) continue;
        const inner = l.slice(i + 1, j); let alts = null;
        if (cuts.length) { alts = []; let f = i + 1; [...cuts, j].forEach((k) => { alts.push(...go(l.slice(f, k))); f = k + 1; }); } else if (inner.every((x) => typeof x === 'string')) {
          const m = inner.join('').match(/^(-?\d+|[a-zA-Z])\.\.(-?\d+|[a-zA-Z])(?:\.\.(-?\d+))?$/);
          if (m && /\d/.test(m[1]) === /\d/.test(m[2])) { const n = /\d/.test(m[1]), a = n ? +m[1] : m[1].charCodeAt(0), b = n ? +m[2] : m[2].charCodeAt(0), st = Math.abs(+m[3] || 1), pad = n && /^-?0\d/.test(m[1]) ? m[1].length : 0; alts = []; for (let x = a; a <= b ? x <= b : x >= b; x += a <= b ? st : -st) alts.push([...(n ? String(x).padStart(pad, '0') : String.fromCharCode(x))]); }
        }
        if (!alts) continue;
        const tails = go(l.slice(j + 1));
        return alts.flatMap((x) => tails.map((t) => [...l.slice(0, i), ...x, ...t]));
      }
      return [l];
    };
    return go(it).map(join);
  }

  function printf(f, a) {
    let out = '', i = 0;
    const fmt = escapes(f), once = () => fmt.replace(/%(?:%|([-+ 0#]*)(\*|\d+)?(?:\.(\*|\d+))?([a-zA-Z]))/g, (m, fl, w, p, c) => {
      if (m === '%%') return '%';
      if (w === '*') w = a[i++]; if (p === '*') p = a[i++];
      const v = a[i++]; let s;
      if (c === 's' || c === 'b') { s = c === 'b' ? escapes(v ?? '') : v ?? ''; if (p !== undefined) s = s.slice(0, +p); } else if (c === 'd' || c === 'i' || c === 'u') { s = String(v === undefined || v === '' ? 0 : /^'/.test(v) ? v.charCodeAt(1) : Math.trunc(Number(v)) || 0); if (/\+/.test(fl) && s[0] !== '-') s = `+${s}`; } else if (c === 'f') s = (Number(v) || 0).toFixed(p === undefined ? 6 : +p); else if (c === 'e' || c === 'g') s = String(Number(v) || 0); else if (c === 'x') s = (Number(v) || 0).toString(16); else if (c === 'X') s = (Number(v) || 0).toString(16).toUpperCase(); else if (c === 'o') s = (Number(v) || 0).toString(8); else if (c === 'c') s = (v ?? '').slice(0, 1); else if (c === 'q') s = /^[\w./-]+$/.test(v ?? '') ? v : `'${(v ?? '').replace(/'/g, "'\\''")}'`; else s = '';
      if (w) s = /-/.test(fl) ? s.padEnd(+w) : /0/.test(fl) && c !== 's' ? (s[0] === '-' ? `-${s.slice(1).padStart(w - 1, '0')}` : s.padStart(+w, '0')) : s.padStart(+w);
      return s;
    });
    do { const was = i; out += once(); if (i === was) break; } while (i < a.length);
    return out;
  }

  // ---------- вбудовані команди ----------
  const declare = (sh, a, arrs, o) => {
    const fl = a.filter((x) => /^-[a-zA-Z]+$/.test(x)).join(''), names = a.filter((x) => !/^-[a-zA-Z]+$/.test(x));
    const one = (n) => {
      if (o.local) { if (!sh.frames.length) sh.die('local: can only be used in a function'); const f = sh.frames[sh.frames.length - 1]; if (!(n in f)) { f[n] = sh.vars[n] || null; sh.vars[n] = {}; } }
      const v = sh.vars[n] || (sh.vars[n] = {});
      if (/A/.test(fl)) { v.assoc = true; v.v = v.v || {}; } if (/a/.test(fl)) v.v = v.v || {}; if (/i/.test(fl)) v.int = true; if (/x/.test(fl) || o.x) v.x = true;
      return v;
    };
    arrs.forEach((x) => { one(x.name); sh.assign(x); });
    names.forEach((x) => { const m = x.match(/^([A-Za-z_]\w*)(\+?)=([\s\S]*)$/), n = m ? m[1] : x; if (!/^[A-Za-z_]\w*$/.test(n)) sh.die(`${o.name}: \`${x}': not a valid identifier`); const v = one(n); if (m) sh.set(n, m[2] ? (sh.get(n) ?? '') + m[3] : m[3]); if (/r/.test(fl) || o.ro) v.ro = true; });
    if (o.ro) arrs.forEach((x) => { sh.vars[x.name].ro = true; });
    return 0;
  };
  const BUILTIN = {
    ':': () => 0, true: () => 0, false: () => 1,
    echo(a) { let n = true, e = false; while (/^-[neE]+$/.test(a[0] || '')) { if (/n/.test(a[0])) n = false; if (/e/.test(a[0])) e = true; a = a.slice(1); } const t = a.join(' '); this.io.out((e ? escapes(t) : t) + (n ? '\n' : '')); },
    printf(a) { if (a[0] === '-v') { this.set(a[1], printf(a[2] ?? '', a.slice(3))); return 0; } if (!a.length) this.die('printf: usage: printf [-v var] format [arguments]', 2); if (a[0] === '--') a = a.slice(1); this.io.out(printf(a[0], a.slice(1))); return 0; },
    cd(a) { const V = this.m.vfs, to = a[0] === '-' ? this.get('OLDPWD') : a[0] ?? this.get('HOME') ?? '/', p = V.abs(to, this.cwd), f = V.stat(p); if (!f) this.die(`cd: ${to}: No such file or directory`); if (!f.d) this.die(`cd: ${to}: Not a directory`); if (!V.may(this.user, f, 1)) this.die(`cd: ${to}: Permission denied`); this.set('OLDPWD', this.cwd); this.cwd = p; if (a[0] === '-') this.io.out(`${p}\n`); },
    pwd() { this.io.out(`${this.cwd}\n`); },
    exit(a) { if (a[0] !== undefined && !/^\d+$/.test(a[0])) { this.say(`exit: ${a[0]}: numeric argument required`); throw new Flow('exit', 2); } throw new Flow('exit', a[0] === undefined ? this.status : Number(a[0]) & 255); },
    return(a) { if (!this.frames.length && !this.sourced) this.die("return: can only `return' from a function or sourced script"); throw new Flow('return', a[0] === undefined ? this.status : Number(a[0]) & 255); },
    break(a) { if (!this.loop) { this.say("break: only meaningful in a `for', `while', or `until' loop"); return 0; } throw new Flow('break', Number(a[0] || 1)); },
    continue(a) { if (!this.loop) { this.say("continue: only meaningful in a `for', `while', or `until' loop"); return 0; } throw new Flow('continue', Number(a[0] || 1)); },
    shift(a) { const n = Number(a[0] || 1); if (n > this.args.length) return 1; this.args = this.args.slice(n); return 0; },
    export(a, x) { if (!a.length && !x.length) { Object.entries(this.env()).forEach(([k, v]) => this.io.out(`declare -x ${k}="${v}"\n`)); return 0; } return declare(this, a, x, { x: true, name: 'export' }); },
    readonly(a, x) { return declare(this, a, x, { ro: true, name: 'readonly' }); },
    declare(a, x) { if (a[0] === '-p') { a.slice(1).forEach((n) => { const v = this.vars[n]; if (!v) this.die(`declare: ${n}: not found`); this.io.out(typeof v.v === 'object' ? `declare -${v.assoc ? 'A' : 'a'} ${n}=(${Object.entries(v.v).map(([k, y]) => `[${k}]="${y}"`).join(' ')})\n` : `declare -- ${n}="${v.v}"\n`); }); return 0; } return declare(this, a, x, { local: this.frames.length > 0 && !a.some((y) => /^-\w*g/.test(y)), name: 'declare' }); },
    typeset(a, x) { return BUILTIN.declare.call(this, a, x); },
    local(a, x) { return declare(this, a, x, { local: true, name: 'local' }); },
    unset(a) { a.filter((x) => !/^-/.test(x)).forEach((n) => { const m = n.match(/^(\w+)\[(.+)\]$/); if (m) { if (this.vars[m[1]]) delete this.vars[m[1]].v[m[2].replace(/^["']|["']$/g, '')]; } else if (this.vars[n]?.ro) this.die(`unset: ${n}: cannot unset: readonly variable`); else if (this.vars[n] && !a.includes('-f')) delete this.vars[n]; else delete this.funcs[n]; }); },
    set(a) {
      const long = { errexit: 'e', nounset: 'u', xtrace: 'x', pipefail: 'pipefail', noglob: 'f' };
      if (!a.length) { Object.entries(this.vars).forEach(([k, v]) => typeof v.v === 'string' && this.io.out(`${k}=${v.v}\n`)); return 0; }
      for (let i = 0; i < a.length; i++) {
        const x = a[i];
        if (x === '--') { this.args = a.slice(i + 1); return 0; }
        if (/^[-+]/.test(x) && x.length > 1) { const on = x[0] === '-'; for (const c of x.slice(1)) { if (c === 'o') { const n = a[++i]; if (!long[n]) this.die(`set: ${n}: invalid option name`, 2); this.opts[long[n]] = on; } else this.opts[c] = on; } } else { this.args = a.slice(i); return 0; }
      }
      return 0;
    },
    shopt(a) { const on = a[0] === '-s'; a.slice(1).forEach((x) => { this.opts[x] = on; }); },
    trap(a) { if (!a.length) { Object.entries(this.traps).forEach(([k, v]) => this.io.out(`trap -- '${v}' ${k}\n`)); return 0; } const [c, ...sig] = a; sig.forEach((x) => { const k = x === '0' ? 'EXIT' : x.replace(/^SIG/, ''); if (c === '-' || c === '') delete this.traps[k]; else { new Parser(c).program(); this.traps[k] = c; } }); return 0; },
    '[': function (a) { if (a[a.length - 1] !== ']') this.die("[: missing `]'", 2); return this.test(a.slice(0, -1)) ? 0 : 1; },
    test(a) { return this.test(a) ? 0 : 1; },
    let(a) { let v = 0; a.forEach((x) => { v = arith(x, this); }); return v ? 0 : 1; },
    eval(a) { this.exec(new Parser(a.join(' '), this.line).program()); return this.status; },
    source(a) { const V = this.m.vfs; let t; if (!a[0]) this.die('source: filename argument required', 2); try { t = V.read(V.abs(a[0], this.cwd), this.user); } catch (e) { this.die(`${a[0]}: ${e.message}`); } const was = this.sourced, args = this.args; this.sourced = true; if (a.length > 1) this.args = a.slice(1); try { this.exec(new Parser(t).program()); } catch (e) { if (e instanceof Flow && e.kind === 'return') this.status = e.n; else if (e instanceof Incomplete) this.die(`${a[0]}: ${e.message}`); else throw e; } finally { this.sourced = was; this.args = args; } return this.status; },
    '.': function (a) { return BUILTIN.source.call(this, a); },
    read(a) {
      let raw = false, arr = null, d = '\n', silent = 0; const names = [];
      for (let i = 0; i < a.length; i++) { if (/^-/.test(a[i]) && a[i].length > 1) { const x = a[i]; if (/r/.test(x)) raw = true; if (/s/.test(x)) silent = 1; if (/a$/.test(x)) arr = a[++i]; else if (/p$/.test(x)) this.io.err(a[++i]); else if (/d$/.test(x)) { d = a[++i]; if (d === '') d = '\0'; } else if (/[tnu]$/.test(x)) i++; } else names.push(a[i]); }
      if (silent && !this.io) return 1;
      const b = this.io.in; let l;
      if (d === '\n') l = b.line(); else if (b.i >= b.s.length) l = null; else { let e = b.s.indexOf(d, b.i); b.eof = e < 0; if (e < 0) e = b.s.length; l = b.s.slice(b.i, e); b.i = e + 1; }
      const eof = l === null || b.eof; l = l ?? '';
      if (!raw) l = l.replace(/\\(.)/g, '$1');
      const ifs = this.get('IFS') ?? ' \t\n', soft = [...ifs].filter((c) => /\s/.test(c)).join(''), trim = (s) => { let x = 0, y = s.length; while (x < y && soft.includes(s[x])) x++; while (y > x && soft.includes(s[y - 1])) y--; return s.slice(x, y); };
      const take = (s) => { if (!ifs) return [s, '']; let j = 0; while (j < s.length && !ifs.includes(s[j])) j++; let k = j; while (k < s.length && soft.includes(s[k])) k++; if (k < s.length && ifs.includes(s[k]) && !soft.includes(s[k])) { k++; while (k < s.length && soft.includes(s[k])) k++; } return [s.slice(0, j), s.slice(k)]; };
      if (arr) { const o = {}; let r = trim(l), n = 0; while (r) { const [x, y] = take(r); o[n++] = x; r = y; } this.vars[arr] = { v: o }; return eof ? 1 : 0; }
      if (!names.length) { this.set('REPLY', l); return eof ? 1 : 0; }
      let r = trim(l);
      names.forEach((n, i) => { if (i === names.length - 1) { this.set(n, r); } else { const [x, y] = take(r); this.set(n, x); r = y; } });
      return eof ? 1 : 0;
    },
    mapfile(a) { const strip = a.includes('-t'), n = a.filter((x) => !/^-/.test(x))[0] || 'MAPFILE', l = this.io.in.all().split('\n'); if (l[l.length - 1] === '') l.pop(); this.vars[n] = { v: { ...l.map((x) => (strip ? x : `${x}\n`)) } }; },
    readarray(a) { return BUILTIN.mapfile.call(this, a); },
    getopts(a) {
      const [spec, name] = a, quiet = spec[0] === ':', s = quiet ? spec.slice(1) : spec, list = a.length > 2 ? a.slice(2) : this.args;
      let ind = Number(this.get('OPTIND') || 1); this.optpos = this.optpos || 1;
      const w = list[ind - 1];
      if (!w || w[0] !== '-' || w === '-' || w === '--') { if (w === '--') ind++; this.set('OPTIND', String(ind)); this.set(name, '?'); this.optpos = 1; return 1; }
      const c = w[this.optpos], k = s.indexOf(c); delete this.vars.OPTARG;
      const next = () => { ind++; this.optpos = 1; };
      if (k < 0 || c === ':') { if (quiet) this.set('OPTARG', c); else this.io.err(`${this.name}: illegal option -- ${c}\n`); this.set(name, '?'); if (++this.optpos >= w.length) next(); } else if (s[k + 1] === ':') {
        let v = w.slice(this.optpos + 1); if (!v) { v = list[ind]; ind++; } next();
        if (v === undefined) { if (quiet) { this.set('OPTARG', c); this.set(name, ':'); } else { this.io.err(`${this.name}: option requires an argument -- ${c}\n`); this.set(name, '?'); } } else { this.set('OPTARG', v); this.set(name, c); }
      } else { this.set(name, c); if (++this.optpos >= w.length) next(); }
      this.set('OPTIND', String(ind)); return 0;
    },
    wait(a) { return a[0] ? this.jobs?.[a[0]] ?? 127 : 0; },
    exec(a) { if (!a.length) return 0; throw new Flow('exit', this.call(a[0], a.slice(1))); },
    command(a) { if (/^-[vV]$/.test(a[0])) { const n = a[1]; if (this.funcs[n] || BUILTIN[n]) { this.io.out(`${n}\n`); return 0; } const V = this.m.vfs, p = ['/usr/local/bin', '/opt/bin'].find((d) => V.stat(`${d}/${n}`)); if (p) { this.io.out(`${p}/${n}\n`); return 0; } if (window.BIN[n] && !(this.m.lacks || []).includes(n)) { this.io.out(`/usr/bin/${n}\n`); return 0; } return 1; } return BUILTIN[a[0]] ? BUILTIN[a[0]].call(this, a.slice(1), []) ?? 0 : this.program(a[0], a.slice(1)); },
    type(a) { const n = a[a.length - 1]; if (this.funcs[n]) this.io.out(`${n} is a function\n`); else if (BUILTIN[n]) this.io.out(`${n} is a shell builtin\n`); else if (window.BIN[n]) this.io.out(`${n} is /usr/bin/${n}\n`); else this.die(`type: ${n}: not found`); },
    umask() { this.io.out('0022\n'); }, hash: () => 0, ulimit() { this.io.out('1024\n'); }, disown: () => 0, jobs: () => 0,
  };

  window.BASH = { Sh, Parser, ShErr, Incomplete, Flow, inBuf, globRe, posix, printf, escapes, BUILTIN };
})();
