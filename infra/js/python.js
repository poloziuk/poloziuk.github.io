/* Невеликий інтерпретатор Python: розбір із відступами й обхід дерева. Стандартна бібліотека живе в pylib.js.
 * Значення: None → null, bool → boolean, int → number, float → Fl, str → рядок, list → масив, решта має свої класи.
 * Генератори обчислюються одразу цілком (до 5000 значень), тож нескінченний генератор просто обривається. */
(function () {
  const { Flow } = window.BASH;
  class Fl { constructor(v) { this.v = v; } }
  class Tup { constructor(a) { this.a = a; } }
  class Bytes { constructor(s) { this.s = s; } }
  class PSet { constructor(it) { this.m = new Map(); (it || []).forEach((x) => this.m.set(hk(x), x)); } }
  class Dict { constructor(e) { this.m = new Map(); (e || []).forEach(([k, v]) => this.set(k, v)); } set(k, v) { const h = hk(k), o = this.m.get(h); this.m.set(h, [o ? o[0] : k, v]); } get(k) { return this.m.get(hk(k))?.[1]; } has(k) { return this.m.has(hk(k)); } del(k) { return this.m.delete(hk(k)); } ents() { return [...this.m.values()]; } }
  class Cls { constructor(name, bases, d, make) { this.name = name; this.bases = bases || []; this.d = d || {}; this.make = make; this.mro = [this]; this.bases.forEach((b) => b.mro.forEach((x) => { this.mro = this.mro.filter((y) => y !== x).concat(x); })); } }
  class Obj { constructor(cls) { this.cls = cls; this.d = {}; } }
  class Nat { constructor(cls, d, hooks) { this.cls = cls; this.d = d || {}; Object.assign(this, hooks); } }
  class Fn { constructor(n, env, name, I) { Object.assign(this, { n, env, name, I, d: {} }); } }
  class Bound { constructor(f, self) { this.f = f; this.self = self; } }
  class Mod { constructor(name, d) { this.name = name; this.d = d; } }
  class Iter { constructor(next, kind) { this.next = next; this.kind = kind || 'iterator'; } }
  class Range { constructor(a, b, s) { Object.assign(this, { a, b, s }); } get len() { return Math.max(0, Math.ceil((this.b - this.a) / this.s)); } arr() { return Array.from({ length: this.len }, (_, i) => this.a + i * this.s); } }
  class Slice { constructor(a, b, s) { Object.assign(this, { a, b, s }); } }
  class PyErr extends Error { constructor(v) { super('py'); this.v = v; } }
  class Ret { constructor(v) { this.v = v; } }
  const BRK = { b: 1 }, CNT = { c: 1 }, UNSET = {}, END = {};

  // ---------- класи й винятки ----------
  const T = {}, tobj = (T.object = new Cls('object', []));
  const type = (n, make) => (T[n] = new Cls(n, [tobj], {}, make)), E = {};
  const exc = (n, b) => (E[n] = new Cls(n, [b ? E[b] : tobj])); exc('BaseException'); exc('Exception', 'BaseException'); ['SystemExit', 'KeyboardInterrupt', 'GeneratorExit'].forEach((n) => exc(n, 'BaseException'));
  Object.entries({ Exception: 'ValueError TypeError LookupError ArithmeticError AttributeError NameError OSError RuntimeError ImportError AssertionError StopIteration EOFError SyntaxError', LookupError: 'KeyError IndexError', ArithmeticError: 'ZeroDivisionError OverflowError', OSError: 'FileNotFoundError PermissionError FileExistsError IsADirectoryError NotADirectoryError ConnectionError TimeoutError', ConnectionError: 'ConnectionRefusedError ConnectionResetError', NameError: 'UnboundLocalError', RuntimeError: 'NotImplementedError RecursionError', ImportError: 'ModuleNotFoundError', ValueError: 'UnicodeDecodeError' }).forEach(([b, l]) => l.split(' ').forEach((n) => exc(n, b)));
  E.IOError = E.OSError; E.EnvironmentError = E.OSError;
  const mkexc = (cls, ...a) => { const o = new Obj(cls); o.args = a; if (cls.mro.includes(E.OSError) && a.length > 1 && typeof a[0] === 'number') Object.assign(o.d, { errno: a[0], strerror: a[1], filename: a[2] ?? null }); return o; };
  const raise = (cls, ...a) => { throw new PyErr(mkexc(typeof cls === 'string' ? E[cls] : cls, ...a)); };
  ['int', 'float', 'str', 'bool', 'bytes', 'list', 'tuple', 'dict', 'set', 'frozenset', 'range', 'slice', 'function', 'module', 'type', 'NoneType', 'generator', 'builtin_function_or_method', 'method'].forEach((n) => type(n));
  T.bool.mro = [T.bool, T.int, tobj];
  const typeOf = (v) => (v === null || v === undefined ? T.NoneType : typeof v === 'boolean' ? T.bool : typeof v === 'number' ? T.int : typeof v === 'string' ? T.str : v instanceof Fl ? T.float : Array.isArray(v) ? T.list : v instanceof Dict ? v.cls || T.dict : v instanceof Tup ? v.cls || T.tuple : v instanceof PSet ? T.set : v instanceof Bytes ? T.bytes : v instanceof Obj || v instanceof Nat ? v.cls : v instanceof Cls ? T.type : v instanceof Mod ? T.module : v instanceof Range ? T.range : v instanceof Iter ? T.generator : v instanceof Fn ? T.function : v instanceof Bound ? T.method : v instanceof Slice ? T.slice : T.builtin_function_or_method);
  const isinst = (v, c) => (c instanceof Tup ? c.a.some((x) => isinst(v, x)) : c.check ? c.check(v) : typeOf(v).mro.includes(c));
  let ids = 1; const idm = new WeakMap(), id = (o) => { if (!idm.has(o)) idm.set(o, 140200 + ids++ * 48); return idm.get(o); };
  function hk(v) {
    if (typeof v === 'string') return `s${v}`; if (typeof v === 'number' || typeof v === 'boolean') return `n${Number(v)}`; if (v instanceof Fl) return `n${v.v}`; if (v === null) return 'N';
    if (v instanceof Tup) return `t(${v.a.map(hk).join('\u0001')})`; if (v instanceof Bytes) return `b${v.s}`; if (v instanceof Nat && v.key) return `k${v.key()}`;
    if (Array.isArray(v) || v instanceof Dict || v instanceof PSet) raise('TypeError', `unhashable type: '${typeOf(v).name}'`);
    if (v instanceof Obj && look(v.cls, '__hash__')) return `h${call(new Bound(look(v.cls, '__hash__'), v), [])}`; if (v instanceof Obj && v.cls.frozen) return `z${v.cls.fields.map((f) => hk(v.d[f.n])).join('\u0001')}`;
    return `o${id(v)}`;
  }

  // ---------- текст ----------
  const fstr = (x) => { if (Number.isNaN(x)) return 'nan'; if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf'; const a = Math.abs(x); if (a && (a >= 1e16 || a < 1e-4)) return x.toExponential().replace(/e([+-])(\d)$/, 'e$10$2'); const s = String(x); return /[.]/.test(s) ? s : Object.is(x, -0) ? '-0.0' : `${s}.0`; };
  const istr = (n) => (Math.abs(n) >= 1e21 && Number.isFinite(n) ? BigInt(n).toString() : String(n));
  const qs = (s) => { const q = s.includes("'") && !s.includes('"') ? '"' : "'"; return q + [...s].map((ch) => (ch === '\\' ? '\\\\' : ch === '\n' ? '\\n' : ch === '\t' ? '\\t' : ch === '\r' ? '\\r' : ch === q ? `\\${q}` : ch < ' ' || ch === '\x7f' ? `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}` : ch)).join('') + q; };
  function repr(v) {
    if (v === null || v === undefined) return 'None'; if (v === true) return 'True'; if (v === false) return 'False'; if (typeof v === 'number') return istr(v); if (v instanceof Fl) return fstr(v.v); if (typeof v === 'string') return qs(v);
    if (Array.isArray(v)) return `[${v.map(repr).join(', ')}]`; if (v instanceof Tup) return v.cls ? `${v.cls.name}(${v.cls.fields.map((f, i) => `${f}=${repr(v.a[i])}`).join(', ')})` : `(${v.a.map(repr).join(', ')}${v.a.length === 1 ? ',' : ''})`;
    if (v instanceof Dict) { const b = `{${(v.order ? v.order() : v.ents()).map(([k, x]) => `${repr(k)}: ${repr(x)}`).join(', ')}}`; return v.cls ? (v.cls.name === 'defaultdict' ? `defaultdict(${v.factory ? repr(v.factory) : 'None'}, ${b})` : `${v.cls.name}(${v.m.size ? b : ''})`) : b; }
    if (v instanceof PSet) return v.m.size ? `{${[...v.m.values()].map(repr).join(', ')}}` : 'set()'; if (v instanceof Bytes) return `b${qs([...unescape(encodeURIComponent(v.s))].join('')).replace(/[\x80-\xff]/g, (c) => `\\x${c.charCodeAt(0).toString(16)}`)}`;
    if (v instanceof Cls) return `<class '${v.d.__module__ || (Object.values(T).includes(v) || Object.values(E).includes(v)) ? '' : '__main__.'}${v.name}'>`; if (v instanceof Fn) return `<function ${v.name} at 0x7f${id(v).toString(16)}>`; if (v instanceof Mod) return `<module '${v.name}'>`; if (v instanceof Range) return `range(${v.a}, ${v.b}${v.s === 1 ? '' : `, ${v.s}`})`;
    if (v instanceof Iter) return `<${v.kind} object at 0x7f${id(v).toString(16)}>`; if (v instanceof Nat) return v.repr ? v.repr() : v.str ? v.str() : `<${v.cls.name} object>`;
    if (v instanceof Obj) { const r = look(v.cls, '__repr__'); if (r) return call(new Bound(r, v), []); if (v.args) return `${v.cls.name}(${v.args.map(repr).join(', ')})`; if (v.cls.fields) return `${v.cls.name}(${v.cls.fields.filter((f) => f.repr !== false).map((f) => `${f.n}=${repr(v.d[f.n])}`).join(', ')})`; return `<__main__.${v.cls.name} object at 0x7f${id(v).toString(16)}>`; }
    return '<built-in function>';
  }
  const str = (v) => { if (typeof v === 'string') return v; if (v instanceof Nat && v.str) return v.str(); if (v instanceof Obj) { const s = look(v.cls, '__str__'); if (s) { const r = call(new Bound(s, v), []); if (typeof r !== 'string') raise('TypeError', `__str__ returned non-string (type ${typeOf(r).name})`); return r; } if (v.args) return exstr(v); } return repr(v); };
  const exstr = (v) => (v.d.errno !== undefined && v.args.length > 1 ? `[Errno ${v.d.errno}] ${v.d.strerror}${v.d.filename != null ? `: ${repr(v.d.filename)}` : ''}` : v.args.length === 1 ? (v.cls.mro.includes(E.KeyError) ? repr(v.args[0]) : str(v.args[0])) : v.args.length ? repr(new Tup(v.args)) : '');
  const truth = (v) => (v === null || v === undefined || v === false || v === 0 || v === '' ? false : v instanceof Fl ? v.v !== 0 : Array.isArray(v) ? v.length > 0 : v instanceof Tup ? v.a.length > 0 : v instanceof Dict || v instanceof PSet ? v.m.size > 0 : v instanceof Bytes ? v.s.length > 0 : v instanceof Range ? v.len > 0 : v instanceof Obj && look(v.cls, '__bool__') ? truth(call(new Bound(look(v.cls, '__bool__'), v), [])) : v instanceof Obj && look(v.cls, '__len__') ? truth(call(new Bound(look(v.cls, '__len__'), v), [])) : v instanceof Nat && v.truth ? v.truth() : v instanceof Nat && v.iter && v.len ? v.len() > 0 : true);
  const isnum = (v) => typeof v === 'number' || typeof v === 'boolean' || v instanceof Fl, nv = (v) => (v instanceof Fl ? v.v : Number(v));
  const group = (s, ch) => { const [a, b] = s.split('.'); return a.replace(/\B(?=(\d{3})+(?!\d))/g, ch) + (b === undefined ? '' : `.${b}`); };
  function format(v, spec) {
    if (v instanceof Nat && v.fmt) return v.fmt(spec); if (v instanceof Obj && look(v.cls, '__format__')) return call(new Bound(look(v.cls, '__format__'), v), [spec]); if (!spec) return str(v);
    const m = spec.match(/^(?:(.)?([<>=^]))?([+\- ])?(#)?(0)?(\d+)?([,_])?(?:\.(\d+))?([bcdeEfFgGnosxX%])?$/s); if (!m) raise('ValueError', `Invalid format specifier '${spec}' for object of type '${typeOf(v).name}'`);
    let [, fill, al, sign, alt, z, w, gr, pr, t] = m, s; const num = isnum(v);
    if (num) {
      if (t === 's') raise('ValueError', `Unknown format code 's' for object of type '${typeOf(v).name}'`); const x = nv(v), a = Math.abs(x), neg = x < 0 || Object.is(x, -0) ? '-' : sign === '+' ? '+' : sign === ' ' ? ' ' : '';
      if (t === 'd' && v instanceof Fl) raise('ValueError', "Unknown format code 'd' for object of type 'float'");
      if (t === 'f' || t === 'F') s = a.toFixed(pr ?? 6); else if (t === '%') s = `${(a * 100).toFixed(pr ?? 6)}%`; else if (t === 'e' || t === 'E') s = a.toExponential(+(pr ?? 6)).replace(/e([+-])(\d)$/, 'e$10$2'); else if (t === 'x') s = (alt ? '0x' : '') + a.toString(16); else if (t === 'X') s = a.toString(16).toUpperCase(); else if (t === 'o') s = (alt ? '0o' : '') + a.toString(8); else if (t === 'b') s = (alt ? '0b' : '') + a.toString(2); else if (t === 'c') s = String.fromCharCode(a);
      else if (v instanceof Fl && pr !== undefined || t === 'g') { const p = +(pr ?? 6) || 1; const ex = a ? Math.floor(Math.log10(a)) : 0; s = ex < -4 || ex >= p ? a.toExponential(p - 1).replace(/\.?0+e/, 'e').replace(/e([+-])(\d)$/, 'e$10$2') : String(Number(a.toPrecision(p))); } else s = v instanceof Fl ? fstr(a) : istr(a);
      if (gr) s = group(s, gr); if (z && !al) { al = '='; fill = '0'; } al = al || '>'; if (al === '=') return neg + s.padStart((w || 0) - neg.length, fill || ' '); s = neg + s;
    } else { if (t && t !== 's') raise('ValueError', `Unknown format code '${t}' for object of type '${typeOf(v).name}'`); if (v === null || (!['string'].includes(typeof v) && !(v instanceof Nat))) raise('TypeError', `unsupported format string passed to ${typeOf(v).name}.__format__`); s = str(v); if (pr !== undefined) s = s.slice(0, pr); al = al || (z ? '<' : '<'); if (z && !fill) fill = '0'; }
    const n = (w || 0) - [...s].length; if (n <= 0) return s; const f = fill || ' '; return al === '<' ? s + f.repeat(n) : al === '^' ? f.repeat(n >> 1) + s + f.repeat(n - (n >> 1)) : f.repeat(n) + s;
  }
  function percent(f, arg) { const a = arg instanceof Tup ? arg.a : [arg]; let i = 0; const out = f.replace(/%(?:\((\w+)\))?([-+ 0#]*)(\*|\d+)?(?:\.(\d+))?([sdifrxXeg%])/g, (_, k, fl, w, p, t) => { if (t === '%') return '%'; if (!k && i >= a.length) raise('TypeError', 'not enough arguments for format string'); const v = k ? item(arg, k) : a[i++]; let s; if (t === 's') s = str(v); else if (t === 'r') s = repr(v); else { if (!isnum(v)) raise('TypeError', `%${t} format: a real number is required, not ${typeOf(v).name}`); s = t === 'f' ? format(new Fl(nv(v)), `.${p ?? 6}f`) : format(t === 'd' || t === 'i' ? Math.trunc(nv(v)) : v, t === 'i' ? 'd' : t); } if (t === 's' && p) s = s.slice(0, p); if (w) s = fl.includes('-') ? s.padEnd(w) : fl.includes('0') && t !== 's' ? s.padStart(w, '0') : s.padStart(w); return s; }); if (!(arg instanceof Dict) && i < a.length) raise('TypeError', 'not all arguments converted during string formatting'); return out; }

  // ---------- порівняння й операції ----------
  function eq(a, b) {
    if (a === b) return true; if (a === undefined) a = null; if (b === undefined) b = null; if (isnum(a) && isnum(b)) return nv(a) === nv(b); if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => eq(x, b[i])); if (a instanceof Tup && b instanceof Tup) return eq(a.a, b.a); if (a instanceof Bytes && b instanceof Bytes) return a.s === b.s;
    if (a instanceof Dict && b instanceof Dict) return a.m.size === b.m.size && a.ents().every(([k, v]) => b.has(k) && eq(v, b.get(k))); if (a instanceof PSet && b instanceof PSet) return a.m.size === b.m.size && [...a.m.keys()].every((k) => b.m.has(k));
    if (a instanceof Nat && b instanceof Nat && a.key && b.key) return a.key() === b.key(); if (a instanceof Range && b instanceof Range) return a.a === b.a && a.b === b.b && a.s === b.s;
    if (a instanceof Obj) { const f = look(a.cls, '__eq__'); if (f) return truth(call(new Bound(f, a), [b])); if (a.cls.fields && a.cls === b.cls) return a.cls.fields.every((x) => eq(a.d[x.n], b.d[x.n])); } return false;
  }
  function cmp(a, b, op) {
    if (isnum(a) && isnum(b)) return nv(a) - nv(b) || 0; if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0; const seq = (x, y) => { for (let i = 0; i < Math.min(x.length, y.length); i++) if (!eq(x[i], y[i])) return cmp(x[i], y[i], op); return x.length - y.length; };
    if (Array.isArray(a) && Array.isArray(b)) return seq(a, b); if (a instanceof Tup && b instanceof Tup) return seq(a.a, b.a); if (a instanceof Nat && b instanceof Nat && a.ord && b.ord) return a.ord() - b.ord() || 0;
    if (a instanceof Obj && look(a.cls, '__lt__')) return truth(call(new Bound(look(a.cls, '__lt__'), a), [b])) ? -1 : eq(a, b) ? 0 : 1; if (a instanceof Obj && a.cls.order && a.cls === b.cls) return seq(a.cls.fields.map((f) => a.d[f.n]), b.cls.fields.map((f) => b.d[f.n]));
    return raise('TypeError', `'${op || '<'}' not supported between instances of '${typeOf(a).name}' and '${typeOf(b).name}'`);
  }
  const compare = (op, a, b) => {
    switch (op) {
      case '==': return eq(a, b); case '!=': return !eq(a, b); case 'is': return a === b || (a == null && b == null); case 'is not': return !compare('is', a, b); case 'in': return has(b, a); case 'not in': return !has(b, a);
      default: if (a instanceof PSet && b instanceof PSet) { const sub = (x, y) => [...x.m.keys()].every((k) => y.m.has(k)); return op === '<=' ? sub(a, b) : op === '>=' ? sub(b, a) : op === '<' ? sub(a, b) && a.m.size < b.m.size : sub(b, a) && a.m.size > b.m.size; } { const r = cmp(a, b, op); return op === '<' ? r < 0 : op === '>' ? r > 0 : op === '<=' ? r <= 0 : r >= 0; }
    }
  };
  function has(c, x) { if (typeof c === 'string') { if (typeof x !== 'string') raise('TypeError', `'in <string>' requires string as left operand, not ${typeOf(x).name}`); return c.includes(x); } if (c instanceof Dict || c instanceof PSet) return c.m.has(hk(x)); if (c instanceof Bytes) return c.s.includes(x.s ?? x); if (c instanceof Nat && c.has) return c.has(x); if (c instanceof Obj && look(c.cls, '__contains__')) return truth(call(new Bound(look(c.cls, '__contains__'), c), [x])); return iter(c).some((y) => eq(y, x)); }
  const DU = { '+': '__add__', '-': '__sub__', '*': '__mul__', '/': '__truediv__', '//': '__floordiv__', '%': '__mod__', '|': '__or__', '&': '__and__' };
  function bin(op, a, b) {
    if (isnum(a) && isnum(b)) {
      const f = a instanceof Fl || b instanceof Fl, x = nv(a), y = nv(b), W = (r) => (f ? new Fl(r) : r);
      switch (op) { case '+': return W(x + y); case '-': return W(x - y); case '*': return W(x * y); case '/': if (!y) raise('ZeroDivisionError', f ? 'float division by zero' : 'division by zero'); return new Fl(x / y); case '//': if (!y) raise('ZeroDivisionError', 'integer division or modulo by zero'); return W(Math.floor(x / y)); case '%': if (!y) raise('ZeroDivisionError', 'integer modulo by zero'); return W(x - Math.floor(x / y) * y); case '**': return f || y < 0 ? new Fl(x ** y) : x ** y; case '&': return typeof a === 'boolean' && typeof b === 'boolean' ? a && b : Number(BigInt(x) & BigInt(y)); case '|': return typeof a === 'boolean' && typeof b === 'boolean' ? a || b : Number(BigInt(x) | BigInt(y)); case '^': return Number(BigInt(x) ^ BigInt(y)); case '<<': return x * 2 ** y; case '>>': return Math.floor(x / 2 ** y); default: }
    }
    if (op === '+') { if (typeof a === 'string' && typeof b === 'string') return a + b; if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b]; if (a instanceof Tup && b instanceof Tup) return new Tup([...a.a, ...b.a]); if (a instanceof Bytes && b instanceof Bytes) return new Bytes(a.s + b.s); }
    if (op === '*') { const [s, n] = typeof b === 'number' ? [a, b] : [b, a]; if (typeof n === 'number') { if (typeof s === 'string') { if (n * s.length > 1e6) throw new Flow('limit'); return s.repeat(Math.max(0, n)); } if (Array.isArray(s) || s instanceof Tup) { const l = []; if (n * (s.a || s).length > 1e5) throw new Flow('limit'); for (let i = 0; i < n; i++) l.push(...(s.a || s)); return s instanceof Tup ? new Tup(l) : l; } } }
    if (op === '%' && typeof a === 'string') return percent(a, b);
    if (a instanceof PSet && b instanceof PSet) { const A = [...a.m.values()], B = [...b.m.values()]; if (op === '|') return new PSet([...A, ...B]); if (op === '&') return new PSet(A.filter((x) => has(b, x))); if (op === '-') return new PSet(A.filter((x) => !has(b, x))); if (op === '^') return new PSet([...A.filter((x) => !has(b, x)), ...B.filter((x) => !has(a, x))]); }
    if (op === '|' && a instanceof Dict && b instanceof Dict) return new Dict([...a.ents(), ...b.ents()]); if (a instanceof Dict && b instanceof Dict && a.counter && (op === '+' || op === '-')) { const r = a.fresh(); [...a.ents(), ...b.ents().map(([k, v]) => [k, op === '+' ? v : -v])].forEach(([k, v]) => r.set(k, (r.get(k) || 0) + v)); r.ents().forEach(([k, v]) => v <= 0 && r.del(k)); return r; }
    if (op === '|' && (a instanceof Cls || a === null) && (b instanceof Cls || b === null)) return new Tup([a ?? T.NoneType, b ?? T.NoneType]);
    if (a instanceof Nat && a.bin) { const r = a.bin(op, b); if (r !== undefined) return r; } if (b instanceof Nat && b.rbin) { const r = b.rbin(op, a); if (r !== undefined) return r; }
    if (a instanceof Obj && DU[op] && look(a.cls, DU[op])) return call(new Bound(look(a.cls, DU[op]), a), [b]);
    if (op === '+' && typeof a === 'string') raise('TypeError', `can only concatenate str (not "${typeOf(b).name}") to str`); if (op === '+' && Array.isArray(a)) raise('TypeError', `can only concatenate list (not "${typeOf(b).name}") to list`);
    return raise('TypeError', `unsupported operand type(s) for ${op}: '${typeOf(a).name}' and '${typeOf(b).name}'`);
  }

  // ---------- колекції ----------
  function iter(v) {
    if (Array.isArray(v)) return v; if (typeof v === 'string') return [...v]; if (v instanceof Tup) return v.a; if (v instanceof Dict) return v.ents().map((x) => x[0]); if (v instanceof PSet) return [...v.m.values()]; if (v instanceof Range) return v.arr();
    if (v instanceof Iter) { const l = []; for (;;) { const x = v.next(); if (x === END) return l; l.push(x); if (l.length > 1e5) throw new Flow('limit'); } } if (v instanceof Nat && v.iter) return v.iter(); if (v instanceof Bytes) return [...unescape(encodeURIComponent(v.s))].map((c) => c.charCodeAt(0));
    if (v instanceof Cls && v.members) return v.members;
    if (v instanceof Obj && look(v.cls, '__iter__')) { const it = call(new Bound(look(v.cls, '__iter__'), v), []); if (it instanceof Obj && look(it.cls, '__next__')) { const l = []; for (;;) { try { l.push(call(new Bound(look(it.cls, '__next__'), it), [])); } catch (e) { if (e instanceof PyErr && e.v.cls.mro.includes(E.StopIteration)) return l; throw e; } if (l.length > 5000) return l; } } return iter(it); }
    return raise('TypeError', `'${typeOf(v).name}' object is not iterable`);
  }
  /* Обхід по одному, щоб for бачив зміни списку й зупинявся вчасно. */
  function cursor(v) { if (v instanceof Iter) return v; if (Array.isArray(v)) { let i = 0; return new Iter(() => (i < v.length ? v[i++] : END)); } if (v instanceof Nat && v.lazy) return new Iter(v.lazy()); if (v instanceof Dict) { const n = v.m.size, k = iter(v); let i = 0; return new Iter(() => { if (i < k.length || v.m.size !== n) { if (v.m.size !== n) raise('RuntimeError', 'dictionary changed size during iteration'); return k[i++]; } return END; }); } const a = iter(v); let i = 0; return new Iter(() => (i < a.length ? a[i++] : END)); }
  const lenOf = (v) => (typeof v === 'string' ? [...v].length : Array.isArray(v) ? v.length : v instanceof Tup ? v.a.length : v instanceof Dict || v instanceof PSet ? v.m.size : v instanceof Range ? v.len : v instanceof Bytes ? unescape(encodeURIComponent(v.s)).length : v instanceof Nat && v.len ? v.len() : v instanceof Obj && look(v.cls, '__len__') ? call(new Bound(look(v.cls, '__len__'), v), []) : raise('TypeError', `object of type '${typeOf(v).name}' has no len()`));
  const idx = (i, n, what) => { if (typeof i === 'boolean') i = Number(i); if (typeof i !== 'number') raise('TypeError', `${what} indices must be integers or slices, not ${typeOf(i).name}`); const k = i < 0 ? i + n : i; if (k < 0 || k >= n) raise('IndexError', `${what} index out of range`); return k; };
  const cut = (n, s) => { const st = s.s ?? 1; if (!st) raise('ValueError', 'slice step cannot be zero'); const lim = (x, d) => (x === null || x === undefined ? d : Math.min(Math.max(x < 0 ? x + n : x, st < 0 ? -1 : 0), st < 0 ? n - 1 : n)); const a = lim(s.a, st < 0 ? n - 1 : 0), b = lim(s.b, st < 0 ? -1 : n), out = []; for (let i = a; st > 0 ? i < b : i > b; i += st) out.push(i); return out; };
  function item(o, k) {
    if (o instanceof Dict) { const e = o.m.get(hk(k)); if (e) return e[1]; if (o.counter) return 0; if (o.factory) { const v = call(o.factory, []); o.set(k, v); return v; } raise('KeyError', k); }
    if (k instanceof Slice) { if (Array.isArray(o)) return cut(o.length, k).map((i) => o[i]); if (typeof o === 'string') { const c = [...o]; return cut(c.length, k).map((i) => c[i]).join(''); } if (o instanceof Tup) return new Tup(cut(o.a.length, k).map((i) => o.a[i])); if (o instanceof Range) return cut(o.len, k).map((i) => o.a + i * o.s); if (o instanceof Bytes) return new Bytes(o.s.slice(k.a ?? 0, k.b ?? undefined)); }
    if (Array.isArray(o)) return o[idx(k, o.length, 'list')]; if (typeof o === 'string') { const c = [...o]; return c[idx(k, c.length, 'string')]; } if (o instanceof Tup) return o.a[idx(k, o.a.length, 'tuple')]; if (o instanceof Range) return o.a + idx(k, o.len, 'range object') * o.s;
    if (o instanceof Nat && o.item) return o.item(k); if (o instanceof Obj && look(o.cls, '__getitem__')) return call(new Bound(look(o.cls, '__getitem__'), o), [k]); if (o instanceof Cls) return o.members ? o.d[k] ?? raise('KeyError', k) : o; if (typeof o === 'function') return o;
    return raise('TypeError', `'${typeOf(o).name}' object is not subscriptable`);
  }
  function setitem(o, k, v) { if (o instanceof Dict) o.set(k, v); else if (Array.isArray(o)) { if (k instanceof Slice) { const ix = cut(o.length, k); o.splice(ix[0] ?? Math.min(k.a ?? 0, o.length), ix.length, ...iter(v)); } else o[idx(k, o.length, 'list assignment')] = v; } else if (o instanceof Nat && o.setitem) o.setitem(k, v); else if (o instanceof Obj && look(o.cls, '__setitem__')) call(new Bound(look(o.cls, '__setitem__'), o), [k, v]); else raise('TypeError', `'${typeOf(o).name}' object does not support item assignment`); }
  const delitem = (o, k) => { if (o instanceof Dict) { if (!o.del(k)) raise('KeyError', k); } else if (Array.isArray(o)) { if (k instanceof Slice) { const s = new Set(cut(o.length, k)); const keep = o.filter((_, i) => !s.has(i)); o.splice(0, o.length, ...keep); } else o.splice(idx(k, o.length, 'list assignment'), 1); } else if (o instanceof Nat && o.delitem) o.delitem(k); else raise('TypeError', `'${typeOf(o).name}' object doesn't support item deletion`); };

  // ---------- атрибути ----------
  const look = (cls, n) => { for (const c of cls.mro) if (Object.hasOwn(c.d, n)) return c.d[n]; return undefined; };
  const M = {}; // методи вбудованих типів: M.str.upper(self, args, kw); заповнює pylib.js
  function attr(o, n, miss) {
    if (o instanceof Mod) { if (Object.hasOwn(o.d, n)) return o.d[n]; if (miss !== undefined) return miss; raise('AttributeError', `module '${o.name}' has no attribute '${n}'`); }
    if (o instanceof Cls) { const v = look(o, n); if (v !== undefined) return v instanceof Nat && v.classm ? new Bound(v.classm, o) : v instanceof Nat && v.staticm ? v.staticm : v; if (n === '__name__' || n === '__qualname__') return o.name; if (n === '__members__' && o.members) return new Dict(o.members.map((m) => [m.d.name, m])); const t = M[o.name]?.[n]; if (t) return (a, k) => t(a[0], a.slice(1), k || {}); }
    else if (o instanceof Obj) {
      const c = look(o.cls, n); if (c instanceof Nat && c.get) return call(c.get, [o]); if (Object.hasOwn(o.d, n)) return o.d[n];
      if (c !== undefined) return c instanceof Fn || typeof c === 'function' ? new Bound(c, o) : c instanceof Nat && c.classm ? new Bound(c.classm, o.cls) : c instanceof Nat && c.staticm ? c.staticm : c; if (n === '__class__') return o.cls; if (n === '__dict__') return new Dict(Object.entries(o.d)); if (o.args) { if (n === 'args') return new Tup(o.args); if (n === 'code' && o.cls === E.SystemExit) return o.args[0] ?? null; if (n === 'with_traceback') return () => o; }
      const g = look(o.cls, '__getattr__'); if (g) return call(new Bound(g, o), [n]);
    } else if (o instanceof Nat) { if (Object.hasOwn(o.d, n)) { const v = o.d[n]; return v instanceof Nat && v.live ? v.live() : v; } const c = look(o.cls, n); if (c !== undefined) return typeof c === 'function' || c instanceof Fn ? new Bound(c, o) : c; } else if (o instanceof Fn || o instanceof Bound || typeof o === 'function') { if (o.d && Object.hasOwn(o.d, n)) return o.d[n]; if (n === '__name__') return o.name || o.f?.name || 'function'; if (n === '__doc__') return o.n?.doc ?? null; if (o.attrs?.[n] !== undefined) return o.attrs[n]; }
    else { if (o instanceof Tup && o.cls) { const i = o.cls.fields.indexOf(n); if (i >= 0) return o.a[i]; if (n === '_asdict') return () => new Dict(o.cls.fields.map((f, j) => [f, o.a[j]])); } const t = (o instanceof Dict && o.meth?.[n]) || M[o === null ? 'NoneType' : typeOf(o).name]?.[n] || (o instanceof Dict ? M.dict[n] : null); if (t) { const f = (a, k) => t(o, a, k || {}); f.isM = true; return f; } }
    if (n === '__class__') return typeOf(o); if (n === '__doc__') return null; if (miss !== undefined) return miss;
    return raise('AttributeError', o instanceof Cls ? `type object '${o.name}' has no attribute '${n}'` : `'${typeOf(o).name}' object has no attribute '${n}'`);
  }
  function setattr(o, n, v) { if (o instanceof Obj) { const c = look(o.cls, n); if (c instanceof Nat && c.get) { if (!c.set) raise('AttributeError', `property '${n}' of '${o.cls.name}' object has no setter`); call(c.set, [o, v]); return; } if (o.cls.frozen && !o.init) raise('AttributeError', `cannot assign to field '${n}'`); o.d[n] = v; } else if (o instanceof Cls || o instanceof Mod || o instanceof Nat || o instanceof Fn) { if (o.onset) o.onset(n, v); o.d[n] = v; } else raise('AttributeError', `'${typeOf(o).name}' object has no attribute '${n}'`); }

  // ---------- виклик ----------
  let depth = 0;
  function call(f, a, k) {
    if (typeof f === 'function') return f(a, k || {}) ?? null;
    if (f instanceof Bound) return call(f.f, [f.self, ...a], k);
    if (f instanceof Fn) return f.I.invoke(f, a, k || {});
    if (f instanceof Cls) {
      const init = look(f, '__init__'); if (f.make && !init) return f.make(a, k || {}); const mk = f.mro.find((c) => c.make); if (mk && mk !== tobj && !f.mro.includes(E.BaseException) && !init) return mk.make(a, k || {});
      if (f.abs?.length) raise('TypeError', `Can't instantiate abstract class ${f.name} without an implementation for abstract method${f.abs.length > 1 ? 's' : ''} ${f.abs.map((x) => `'${x}'`).join(', ')}`);
      const o = new Obj(f); if (f.mro.includes(E.BaseException)) { Object.assign(o, mkexc(f, ...a)); o.cls = f; }
      if (init) { o.init = true; call(new Bound(init, o), a, k); delete o.init; } else if (f.fields) { dataInit(o, a, k || {}); } else if (!o.args && (a.length || Object.keys(k || {}).length)) raise('TypeError', `${f.name}() takes no arguments`); return o;
    }
    if (f instanceof Obj && look(f.cls, '__call__')) return call(new Bound(look(f.cls, '__call__'), f), a, k); if (f instanceof Nat && f.call) return f.call(a, k || {});
    return raise('TypeError', `'${typeOf(f).name}' object is not callable`);
  }
  function dataInit(o, a, k) { const F = o.cls.fields.filter((f) => f.init !== false); if (a.length > F.length) raise('TypeError', `${o.cls.name}.__init__() takes ${F.length + 1} positional arguments but ${a.length + 1} were given`); const bad = Object.keys(k).find((x) => !F.some((f) => f.n === x)); if (bad) raise('TypeError', `${o.cls.name}.__init__() got an unexpected keyword argument '${bad}'`); const no = F.filter((f, i) => i >= a.length && !(f.n in k) && f.def === undefined && !f.fac).map((f) => `'${f.n}'`); if (no.length) raise('TypeError', `${o.cls.name}.__init__() missing ${no.length} required positional argument${no.length > 1 ? 's' : ''}: ${no.join(' and ')}`); o.cls.fields.forEach((f) => { const i = F.indexOf(f); o.d[f.n] = i >= 0 && i < a.length ? a[i] : f.n in k && i >= 0 ? k[f.n] : f.fac ? call(f.fac, []) : f.def; }); const p = look(o.cls, '__post_init__'); if (p) { o.init = true; call(new Bound(p, o), []); delete o.init; } }

  // ---------- лексер ----------
  const KW = new Set('False None True and as assert break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield async await'.split(' '));
  const OPS = ['**=', '//=', '>>=', '<<=', '...', '**', '//', '>>', '<<', '<=', '>=', '==', '!=', '->', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', ':=', '+', '-', '*', '/', '%', '@', '&', '|', '^', '~', '<', '>', '(', ')', '[', ']', '{', '}', ',', ':', '.', ';', '='];
  E.IndentationError = new Cls('IndentationError', [E.SyntaxError]); E.TabError = new Cls('TabError', [E.IndentationError]);
  const serr = (msg, line, cls) => { const e = mkexc(E[cls || 'SyntaxError'], msg); e.syn = { line }; throw new PyErr(e); };
  function lex(src) {
    const t = [], ind = [0]; let i = 0, line = 1, par = [], bol = true; const n = src.length, push = (k, v, x) => t.push({ k, v, line, ...x });
    while (i < n) {
      if (bol && !par.length) { let w = 0, j = i; while (src[j] === ' ' || src[j] === '\t') { w += src[j] === '\t' ? 8 - (w % 8) : 1; j++; } if (src[j] === '#') while (j < n && src[j] !== '\n') j++; if (src[j] === '\r') j++; if (j >= n || src[j] === '\n') { i = j + 1; line++; continue; } i = j; if (w > ind[ind.length - 1]) { ind.push(w); push('in'); } else { while (w < ind[ind.length - 1]) { ind.pop(); push('de'); } if (w !== ind[ind.length - 1]) serr('unindent does not match any outer indentation level', line, 'IndentationError'); } bol = false; }
      const ch = src[i];
      if (ch === '\n') { if (!par.length) { push('nl'); bol = true; } i++; line++; continue; } if (ch === ' ' || ch === '\t' || ch === '\r') { i++; continue; } if (ch === '#') { while (i < n && src[i] !== '\n') i++; continue; } if (ch === '\\' && /^\\\r?\n/.test(src.slice(i, i + 3))) { i = src.indexOf('\n', i) + 1; line++; continue; }
      const sm = src.slice(i, i + 5).match(/^([rRbBuUfF]{0,2})('''|"""|'|")/); if (sm) { const pre = sm[1].toLowerCase(), q = sm[2], l0 = line; let j = i + sm[0].length, s = ''; for (;;) { if (j >= n || (q.length === 1 && src[j] === '\n')) serr(q.length === 3 ? `unterminated triple-quoted string literal (detected at line ${line})` : `unterminated string literal (detected at line ${l0})`, l0); if (src[j] === '\\') { s += src[j] + (src[j + 1] || ''); if (src[j + 1] === '\n') line++; j += 2; continue; } if (src.startsWith(q, j)) break; if (src[j] === '\n') line++; s += src[j++]; } i = j + q.length; t.push({ k: 'str', v: s, pre, line: l0 }); continue; }
      const nm = src.slice(i, i + 60).match(/^(0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*)?\.\d[\d_]*(?:[eE][+-]?\d+)?|\d[\d_]*\.?(?:[eE][+-]?\d+)?)/); if (nm) { const r = nm[0].replace(/_/g, ''); i += nm[0].length; if (/[A-Za-z_\u0400-\u04ff]/.test(src[i] || '')) serr('invalid decimal literal', line); push('num', /^0[xXbBoO]/.test(r) || /^\d+$/.test(r) ? Number(r) : new Fl(Number(r))); continue; }
      const id_ = src.slice(i, i + 80).match(/^[\p{L}_][\p{L}\p{N}_]*/u); if (id_) { i += id_[0].length; push(KW.has(id_[0]) ? 'kw' : 'id', id_[0]); continue; }
      const op = OPS.find((o) => src.startsWith(o, i)); if (!op) serr(ch === '!' || ch === '?' || ch === '$' ? 'invalid syntax' : `invalid character '${ch}' (U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')})`, line); if ('([{'.includes(op)) par.push([op, line]); else if (')]}'.includes(op)) { const o = par.pop(); if (!o) serr(`unmatched '${op}'`, line); if ('([{'.indexOf(o[0]) !== ')]}'.indexOf(op)) serr(`closing parenthesis '${op}' does not match opening parenthesis '${o[0]}'`, line); } i += op.length; push('op', op);
    }
    if (par.length) serr(`'${par[par.length - 1][0]}' was never closed`, par[par.length - 1][1]); if (!bol) push('nl'); while (ind.length > 1) { ind.pop(); push('de'); } push('eof'); return t;
  }
  const unesc = (s) => s.replace(/\\(\r?\n|x[\da-fA-F]{2}|u[\da-fA-F]{4}|[0-7]{1,3}|N\{[^}]+\}|.)/gs, (m, e) => (/^\r?\n$/.test(e) ? '' : e[0] === 'x' || e[0] === 'u' ? String.fromCharCode(parseInt(e.slice(1), 16)) : /^[0-7]/.test(e) ? String.fromCharCode(parseInt(e, 8)) : { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', a: '\x07', b: '\b', f: '\f', v: '\v' }[e] ?? m));

  // ---------- розбір ----------
  class Parser {
    constructor(src, l0) { this.t = lex(src); this.i = 0; if (l0) this.t.forEach((x) => { x.line += l0 - 1; }); this.fn = []; }
    get c() { return this.t[this.i]; }
    is(v) { const c = this.c; return (c.k === 'op' || c.k === 'kw') && c.v === v; }
    eat(v) { if (this.is(v)) { this.i++; return true; } return false; }
    need(v) { if (!this.eat(v)) this.bad(v === ':' ? "expected ':'" : v === ')' && this.c.k !== 'eof' ? "invalid syntax. Perhaps you forgot a comma?" : `expected '${v}'`); }
    bad(m) { serr(m || 'invalid syntax', this.c.k === 'nl' || this.c.k !== 'eof' ? this.c.line : (this.t[this.i - 1] || this.c).line); }
    name() { if (this.c.k !== 'id') this.bad(); return this.t[this.i++].v; }
    nl() { if (this.c.k === 'eof') return; if (this.c.k !== 'nl') this.bad(); this.i++; }
    program() { const b = []; while (this.c.k !== 'eof') { if (this.c.k === 'nl') { this.i++; continue; } if (this.c.k === 'in') serr('unexpected indent', this.c.line, 'IndentationError'); b.push(...this.stmt()); } return b; }
    block(what) { const l = (this.t[this.i - 1] || {}).line; if (this.c.k !== 'nl') return this.simple(); this.nl(); if (this.c.k !== 'in') serr(`expected an indented block after ${what} on line ${l}`, this.c.k === 'eof' ? l : this.c.line, 'IndentationError'); this.i++; const b = []; while (this.c.k !== 'de') { if (this.c.k === 'nl') { this.i++; continue; } if (this.c.k === 'in') serr('unexpected indent', this.c.line, 'IndentationError'); b.push(...this.stmt()); } this.i++; return b; }
    stmt() {
      const l = this.c.line, k = this.c, S = (x) => [{ ...x, l }];
      if (this.is('@')) { const ds = []; while (this.eat('@')) { ds.push(this.expr()); this.nl(); } const [d] = this.stmt(); d.dec = ds; return [d]; }
      if (this.is('async')) serr("симулятор не вміє async: перепиши звичайними функціями або ThreadPoolExecutor", l);
      if (k.k === 'kw') switch (k.v) {
        case 'if': { this.i++; const c = this.nexpr(); this.need(':'); const b = this.block("'if' statement"); let e = []; if (this.is('elif')) { this.c.v = 'if'; e = this.stmt(); } else if (this.eat('else')) { this.need(':'); e = this.block("'else' statement"); } return S({ t: 'if', c, b, e }); }
        case 'while': { this.i++; const c = this.nexpr(); this.need(':'); const b = this.block("'while' statement"); let e = null; if (this.eat('else')) { this.need(':'); e = this.block("'else' statement"); } return S({ t: 'while', c, b, e }); }
        case 'for': { this.i++; const v = this.target(); this.need('in'); const it = this.exprs(); this.need(':'); const b = this.block("'for' statement"); let e = null; if (this.eat('else')) { this.need(':'); e = this.block("'else' statement"); } return S({ t: 'for', v, it, b, e }); }
        case 'def': return S(this.def());
        case 'class': { this.i++; const n = this.name(); let a = { a: [], k: [] }; if (this.eat('(')) a = this.args(); this.need(':'); return S({ t: 'class', n, bases: a.a, kw: a.k, b: this.block('class definition') }); }
        case 'try': { this.i++; this.need(':'); const b = this.block("'try' statement"), h = []; let e = null, f = null; while (this.eat('except')) { const hl = this.t[this.i - 1].line; let ty = null, n = null; if (!this.is(':')) { ty = this.exprs(); if (this.eat('as')) n = this.name(); } this.need(':'); h.push({ ty, n, l: hl, b: this.block("'except' statement") }); } if (this.eat('else')) { this.need(':'); e = this.block("'else' statement"); } if (this.eat('finally')) { this.need(':'); f = this.block("'finally' statement"); } if (!h.length && !f) this.bad("expected 'except' or 'finally' block"); return S({ t: 'try', b, h, e, f }); }
        case 'with': { this.i++; const it = [], par = this.is('(') && this.wparen(); if (par) this.i++; do { if (par && this.is(')')) break; const x = this.expr(); it.push([x, this.eat('as') ? this.target1() : null]); } while (this.eat(',')); if (par) this.need(')'); this.need(':'); return S({ t: 'with', it, b: this.block("'with' statement") }); }
        default:
      }
      if (k.k === 'id' && k.v === 'match' && this.ismatch()) return S(this.match());
      return this.simple();
    }
    wparen() { let d = 0, j = this.i; for (; this.t[j].k !== 'nl'; j++) { const x = this.t[j]; if (x.k !== 'op' && x.v !== 'as') continue; if ('([{'.includes(x.v)) d++; else if (')]}'.includes(x.v)) { d--; if (!d) return this.t[j + 1].v === ':'; } } return false; }
    ismatch() { let d = 0; const n = this.t[this.i + 1]; if (n.k === 'op' && !'([{-'.includes(n.v)) return false; for (let j = this.i + 1; this.t[j].k !== 'nl' && this.t[j].k !== 'eof'; j++) { const x = this.t[j]; if (x.k === 'op') { if ('([{'.includes(x.v)) d++; else if (')]}'.includes(x.v)) d--; else if (x.v === ':' && !d) return this.t[j + 1].k === 'nl' && this.t[j + 2].k === 'in'; } } return false; }
    match() { this.i++; const s = this.exprs(); this.need(':'); this.nl(); this.i++; const cs = []; while (this.c.k !== 'de') { if (this.c.k === 'nl') { this.i++; continue; } if (this.c.v !== 'case') this.bad(); this.i++; let p = this.pat(); if (this.is(',')) { const a = [p]; while (this.eat(',')) a.push(this.pat()); p = { p: 'seq', a }; } const g = this.eat('if') ? this.nexpr() : null; this.need(':'); cs.push({ p, g, b: this.block("'case' statement") }); } this.i++; return { t: 'match', s, cs }; }
    pat() { let p = this.pat1(); if (this.is('|')) { const a = [p]; while (this.eat('|')) a.push(this.pat1()); p = { p: 'or', a }; } if (this.eat('as')) p = { p: 'as', x: p, n: this.name() }; return p; }
    pat1() { const c = this.c; if (c.k === 'id') { if (this.t[this.i + 1].v === '.' || this.t[this.i + 1].v === '(') { const e = this.postfix(true); if (this.eat('(')) { const a = [], k = []; while (!this.eat(')')) { if (this.c.k === 'id' && this.t[this.i + 1].v === '=') { const n = this.name(); this.i++; k.push([n, this.pat()]); } else a.push(this.pat()); if (!this.is(')')) this.need(','); } return { p: 'cls', e, a, k }; } return { p: 'val', e }; } this.i++; return { p: 'cap', n: c.v }; } if (this.eat('[') || this.eat('(')) { const cl = c.v === '[' ? ']' : ')', a = []; let comma = c.v === '['; while (!this.eat(cl)) { if (this.eat('*')) a.push({ p: 'star', n: this.name() }); else a.push(this.pat()); if (!this.is(cl)) { this.need(','); comma = true; } } return comma ? { p: 'seq', a } : a[0]; } if (this.eat('{')) { const a = []; while (!this.eat('}')) { const k = this.expr(); this.need(':'); a.push([k, this.pat()]); if (!this.is('}')) this.need(','); } return { p: 'map', a }; } return { p: 'val', e: this.unary() }; }
    params(end) { const p = []; let kwo = false; while (!this.is(end)) { if (this.eat('**')) p.push({ n: this.name(), kk: true }); else if (this.eat('*')) { if (this.is(',')) kwo = true; else { p.push({ n: this.name(), st: true }); kwo = true; } } else if (this.eat('/')) { /* позиційні */ } else { const x = { n: this.name(), kwo }; p.push(x); if (end === ')' && this.eat(':')) this.expr(); if (this.eat('=')) x.d = this.expr(); } if (p.length && end === ')' && (p[p.length - 1].st || p[p.length - 1].kk) && this.eat(':')) this.expr(); if (!this.is(end)) this.need(','); } this.i++; return p; }
    def() { this.i++; const n = this.name(); this.need('('); const p = this.params(')'); if (this.eat('->')) this.expr(); this.need(':'); this.fn.push({ y: false }); const b = this.block('function definition'), f = this.fn.pop(); return fin({ t: 'def', n, p, b, gen: f.y, doc: b[0]?.t === 'expr' && b[0].e.t === 'const' && typeof b[0].e.v === 'string' ? b[0].e.v : null }); }
    simple() { const o = []; do { if (this.c.k === 'nl') break; o.push(this.small()); } while (this.eat(';')); this.nl(); return o; }
    small() {
      const l = this.c.line, k = this.c, S = (x) => ({ ...x, l });
      if (k.k === 'kw') switch (k.v) {
        case 'pass': this.i++; return S({ t: 'pass' }); case 'break': this.i++; return S({ t: 'break' }); case 'continue': this.i++; return S({ t: 'continue' });
        case 'return': this.i++; if (!this.fn.length) serr("'return' outside function", l); return S({ t: 'return', e: this.c.k === 'nl' || this.is(';') ? null : this.exprs() });
        case 'raise': { this.i++; if (this.c.k === 'nl') return S({ t: 'raise' }); const e = this.expr(); return S({ t: 'raise', e, from: this.eat('from') ? this.expr() : undefined }); }
        case 'global': case 'nonlocal': { this.i++; const n = [this.name()]; while (this.eat(',')) n.push(this.name()); return S({ t: k.v, n }); }
        case 'del': this.i++; return S({ t: 'del', e: this.exprs() }); case 'assert': { this.i++; const c = this.expr(); return S({ t: 'assert', c, m: this.eat(',') ? this.expr() : null }); }
        case 'import': { this.i++; const a = []; do { const n = this.dotted(); a.push([n, this.eat('as') ? this.name() : null]); } while (this.eat(',')); return S({ t: 'import', a }); }
        case 'from': { this.i++; const m = this.dotted(); this.need('import'); const par = this.eat('('), a = []; if (this.eat('*')) return S({ t: 'from', m, a: '*' }); do { if (par && this.is(')')) break; const n = this.name(); a.push([n, this.eat('as') ? this.name() : null]); } while (this.eat(',')); if (par) this.need(')'); return S({ t: 'from', m, a }); }
        default:
      }
      if (k.k === 'id' && ['print', 'exec'].includes(k.v) && ['str', 'id', 'num'].includes(this.t[this.i + 1].k)) serr("Missing parentheses in call to 'print'. Did you mean print(...)?", l);
      const e = this.exprs();
      if (this.eat(':')) { this.expr(); return S({ t: 'ann', to: e, e: this.eat('=') ? this.exprs() : null }); }
      const au = this.c.k === 'op' && this.c.v.match(/^(\*\*|\/\/|>>|<<|[+\-*/%&|^])=$/); if (au) { this.i++; return S({ t: 'aug', op: au[1], to: e, e: this.exprs() }); }
      if (this.is('=')) { const to = [e]; let v; while (this.eat('=')) { v = this.exprs(); to.push(v); } to.pop(); to.forEach((x) => { if (!['name', 'attr', 'idx', 'tuple', 'list', 'star'].includes(x.t)) serr(x.t === 'call' ? "cannot assign to function call here. Maybe you meant '==' instead of '='?" : "cannot assign to expression here. Maybe you meant '==' instead of '='?", l); }); return S({ t: 'assign', to, e: v }); }
      return S({ t: 'expr', e });
    }
    dotted() { let n = ''; while (this.eat('.')) n += '.'; n += this.name(); while (this.eat('.')) n += `.${this.name()}`; return n; }
    target1() { return this.postfix(); }
    target() { const a = [this.eat('*') ? { t: 'star', e: this.postfix() } : this.postfix()]; let c = false; while (this.eat(',')) { c = true; if (this.is('in') || this.is('=')) break; a.push(this.eat('*') ? { t: 'star', e: this.postfix() } : this.postfix()); } return c ? { t: 'tuple', a } : a[0]; }
    exprs() { const st = () => (this.eat('*') ? { t: 'star', e: this.expr() } : this.nexpr()), a = [st()]; if (!this.is(',')) return a[0]; while (this.eat(',')) { if (this.c.k === 'nl' || this.is('=') || this.is(')') || this.is(':') || this.is(']')) break; a.push(st()); } return { t: 'tuple', a, l: a[0].l }; }
    nexpr() { const e = this.expr(); if (e.t === 'name' && this.eat(':=')) return { t: 'walrus', n: e.n, e: this.expr() }; return e; }
    expr() {
      const l = this.c.line; if (this.eat('lambda')) { const p = this.params(':'); this.fn.push({ y: false }); const e = this.expr(); this.fn.pop(); return fin({ t: 'lambda', n: '<lambda>', p, b: [{ t: 'return', e, l }], l }); }
      if (this.eat('yield')) { if (!this.fn.length) serr("'yield' outside function", l); this.fn[this.fn.length - 1].y = true; if (this.eat('from')) return { t: 'yfrom', e: this.expr(), l }; return { t: 'yield', e: this.c.k === 'nl' || this.is(')') ? null : this.exprs(), l }; }
      const a = this.or(); if (this.is('if')) { this.i++; const c = this.or(); if (!this.eat('else')) this.bad("expected 'else' after 'if' expression"); return { t: 'tern', c, a, b: this.expr(), l }; } return a;
    }
    or() { let a = this.and(); while (this.eat('or')) a = { t: 'or', a, b: this.and() }; return a; }
    and() { let a = this.not(); while (this.eat('and')) a = { t: 'and', a, b: this.not() }; return a; }
    not() { if (this.eat('not')) return { t: 'not', e: this.not() }; return this.comp(); }
    comp() { const l = this.c.line, a = this.bin(0), ops = []; for (;;) { let o = null; if (this.c.k === 'op' && ['<', '>', '<=', '>=', '==', '!='].includes(this.c.v)) o = this.t[this.i++].v; else if (this.eat('in')) o = 'in'; else if (this.eat('is')) o = this.eat('not') ? 'is not' : 'is'; else if (this.is('not') && this.t[this.i + 1].v === 'in') { this.i += 2; o = 'not in'; } if (!o) break; ops.push([o, this.bin(0)]); } return ops.length ? { t: 'cmp', a, ops, l } : a; }
    bin(p) { const P = [['|'], ['^'], ['&'], ['<<', '>>'], ['+', '-'], ['*', '/', '//', '%', '@']]; if (p === P.length) return this.unary(); let a = this.bin(p + 1); while (this.c.k === 'op' && P[p].includes(this.c.v)) { const l = this.c.line, op = this.t[this.i++].v; a = { t: 'bin', op, a, b: this.bin(p + 1), l }; } return a; }
    unary() { const l = this.c.line; if (this.c.k === 'op' && '+-~'.includes(this.c.v)) { const op = this.t[this.i++].v; return { t: 'un', op, e: this.unary(), l }; } const a = this.postfix(); if (this.eat('**')) return { t: 'bin', op: '**', a, b: this.unary(), l }; return a; }
    args() { const a = [], k = []; while (!this.eat(')')) { if (this.eat('**')) k.push([null, this.expr()]); else if (this.eat('*')) a.push({ t: 'star', e: this.expr() }); else if (this.c.k === 'id' && this.t[this.i + 1].k === 'op' && this.t[this.i + 1].v === '=') { const n = this.name(); this.i++; k.push([n, this.expr()]); } else { const e = this.nexpr(); if (this.is('for')) { a.push({ t: 'gen', e, fs: this.fors() }); } else { if (k.length && k.some((x) => x[0])) this.bad('positional argument follows keyword argument'); a.push(e); } } if (!this.is(')')) this.need2(); } return { a, k }; }
    need2() { if (!this.eat(',')) this.bad(this.c.k === 'nl' || this.c.k === 'eof' ? "'(' was never closed" : 'invalid syntax. Perhaps you forgot a comma?'); }
    postfix(noCall) { let e = this.atom(); for (;;) { const l = this.c.line; if (this.eat('.')) { if (this.c.k !== 'id') this.bad(); e = { t: 'attr', e, n: this.t[this.i++].v, l }; } else if (!noCall && this.is('(')) { this.i++; const a = this.args(); e = { t: 'call', f: e, ...a, l }; } else if (this.eat('[')) { const k = this.sub(); this.need(']'); e = { t: 'idx', e, k, l }; } else return e; } }
    sub() { const one = () => { let a = null, b = null, s = null; if (!this.is(':')) { a = this.nexpr(); if (!this.is(':')) return a; } this.i++; if (!this.is(':') && !this.is(']') && !this.is(',')) b = this.expr(); if (this.eat(':') && !this.is(']') && !this.is(',')) s = this.expr(); return { t: 'slice', a, b, s }; }; const x = one(); if (!this.is(',')) return x; const a = [x]; while (this.eat(',')) { if (this.is(']')) break; a.push(one()); } return { t: 'tuple', a }; }
    fors() { const f = []; while (this.eat('for')) { const v = this.target(); this.need('in'); const it = this.or(), c = []; while (this.eat('if')) c.push(this.orn()); f.push({ v, it, c }); } return f; }
    orn() { const e = this.or(); if (e.t === 'name' && this.eat(':=')) return { t: 'walrus', n: e.n, e: this.or() }; return e; }
    atom() {
      const c = this.c, l = c.line; if (c.k === 'num') { this.i++; return { t: 'const', v: c.v }; } if (c.k === 'str') return this.strs(); if (c.k === 'id') { this.i++; return { t: 'name', n: c.v, l }; }
      if (c.k === 'kw') { if (c.v === 'None') { this.i++; return { t: 'const', v: null }; } if (c.v === 'True' || c.v === 'False') { this.i++; return { t: 'const', v: c.v === 'True' }; } if (c.v === 'lambda' || c.v === 'yield') return this.expr(); if (c.v === 'await') serr('симулятор не вміє async', l); }
      const st = () => (this.eat('*') ? { t: 'star', e: this.expr() } : this.nexpr());
      if (this.eat('(')) { if (this.eat(')')) return { t: 'tuple', a: [], l }; if (this.is('yield')) { const y = this.expr(); this.need(')'); return y; } const e = st(); if (this.is('for')) { const fs = this.fors(); this.need(')'); return { t: 'gen', e, fs, l }; } if (this.is(',')) { const a = [e]; while (this.eat(',')) { if (this.is(')')) break; a.push(st()); } this.need(')'); return { t: 'tuple', a, l }; } this.need(')'); return e; }
      if (this.eat('[')) { if (this.eat(']')) return { t: 'list', a: [], l }; const e = st(); if (this.is('for')) { const fs = this.fors(); this.need(']'); return { t: 'lcomp', e, fs, l }; } const a = [e]; while (this.eat(',')) { if (this.is(']')) break; a.push(st()); } if (!this.eat(']')) this.bad('invalid syntax. Perhaps you forgot a comma?'); return { t: 'list', a, l }; }
      if (this.eat('{')) { if (this.eat('}')) return { t: 'dict', a: [], l }; if (this.eat('**')) { const a = [[null, this.or()]]; return this.dictrest(a, l); } const k = st(); if (this.eat(':')) { const v = this.expr(); if (this.is('for')) { const fs = this.fors(); this.need('}'); return { t: 'dcomp', k, v, fs, l }; } return this.dictrest([[k, v]], l); } if (this.is('for')) { const fs = this.fors(); this.need('}'); return { t: 'scomp', e: k, fs, l }; } const a = [k]; while (this.eat(',')) { if (this.is('}')) break; a.push(st()); } this.need('}'); return { t: 'set', a, l }; }
      if (this.eat('...')) return { t: 'const', v: null }; return this.bad();
    }
    dictrest(a, l) { while (this.eat(',')) { if (this.is('}')) break; if (this.eat('**')) { a.push([null, this.or()]); continue; } const k = this.expr(); if (!this.eat(':')) this.bad("':' expected after dictionary key"); a.push([k, this.expr()]); } if (!this.eat('}')) this.bad('invalid syntax. Perhaps you forgot a comma?'); return { t: 'dict', a, l }; }
    strs() { const parts = [], l = this.c.line; let by = false; while (this.c.k === 'str') { const s = this.t[this.i++]; if (s.pre.includes('b')) by = true; if (s.pre.includes('f')) parts.push(...fparse(s.v, s.pre.includes('r'), s.line, this.fn)); else parts.push(s.pre.includes('r') ? s.v : unesc(s.v)); } if (parts.every((p) => typeof p === 'string')) { const v = parts.join(''); return { t: 'const', v: by ? new Bytes(v) : v }; } return { t: 'fstr', parts, l }; }
  }
  function fparse(s, raw, line, fn) {
    const out = []; let i = 0, b = ''; const lit = () => { if (b) out.push(raw ? b : unesc(b)); b = ''; };
    while (i < s.length) {
      if (s[i] === '{' && s[i + 1] === '{') { b += '{'; i += 2; continue; } if (s[i] === '}') { if (s[i + 1] !== '}') serr("f-string: single '}' is not allowed", line); b += '}'; i += 2; continue; } if (s[i] !== '{') { b += s[i++]; continue; }
      lit(); i++; let d = 0, q = null, j = i; for (; j < s.length; j++) { const c = s[j]; if (q) { if (c === q) q = null; continue; } if (c === '"' || c === "'") q = c; else if ('([{'.includes(c)) d++; else if (d && ')]}'.includes(c)) d--; else if (!d && (c === '}' || c === ':' || (c === '!' && s[j + 1] !== '='))) break; }
      if (j >= s.length) serr("f-string: expecting '}'", line); let src = s.slice(i, j), dbg = null, conv = null, spec = null; if (/[^=!<>]=\s*$/.test(src)) { dbg = src; src = src.replace(/=\s*$/, ''); } if (!src.trim()) serr("f-string: valid expression required before '}'", line); if (s[j] === '!') { conv = s[j + 1]; j += 2; }
      if (s[j] === ':') { let k = j + 1, dd = 0; for (; k < s.length; k++) { if (s[k] === '{') dd++; else if (s[k] === '}') { if (!dd) break; dd--; } } spec = fparse(s.slice(j + 1, k), raw, line, fn); j = k; } if (s[j] !== '}') serr("f-string: expecting '}'", line);
      const P = new Parser(`(${src.replace(/\\n/g, '\n')})`, line); P.fn = fn; if (dbg) out.push(dbg); out.push({ e: P.exprs(), conv: conv || (dbg && !spec ? 'r' : null), spec }); i = j + 1;
    } lit(); return out;
  }
  /* Які імена функція вважає локальними. */
  function fin(n) {
    const loc = new Set(n.p.map((x) => x.n)), out = new Set(), tg = (x) => { if (!x) return; if (x.t === 'name') loc.add(x.n); else if (x.a && (x.t === 'tuple' || x.t === 'list')) x.a.forEach(tg); else if (x.t === 'star') tg(x.e); }, pt = (p) => { if (!p) return; if (p.p === 'cap' && p.n !== '_') loc.add(p.n); if (p.n && p.p !== 'cap') loc.add(p.n); if (p.x) pt(p.x); (p.a || []).forEach((y) => pt(Array.isArray(y) ? y[1] : y)); (p.k || []).forEach((y) => pt(y[1])); };
    const ex = (x) => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) { x.forEach(ex); return; } if (x.t === 'walrus') loc.add(x.n); if (x.t === 'lambda') return; Object.entries(x).forEach(([k, v]) => { if (k !== 'b' || x.t) if (v && typeof v === 'object' && !(v instanceof Fl)) ex(v); }); };
    const w = (b) => (b || []).forEach((s) => { switch (s.t) { case 'assign': s.to.forEach(tg); ex(s.e); break; case 'aug': case 'ann': tg(s.to); ex(s.e); break; case 'for': tg(s.v); w(s.b); w(s.e); break; case 'if': case 'while': ex(s.c); w(s.b); w(s.e); break; case 'with': s.it.forEach((x) => tg(x[1])); w(s.b); break; case 'try': w(s.b); s.h.forEach((h) => { if (h.n) loc.add(h.n); w(h.b); }); w(s.e); w(s.f); break; case 'def': case 'class': loc.add(s.n); break; case 'import': s.a.forEach(([m, a]) => loc.add(a || m.split('.')[0])); break; case 'from': if (s.a !== '*') s.a.forEach(([m, a]) => loc.add(a || m)); break; case 'global': case 'nonlocal': s.n.forEach((x) => out.add(x)); break; case 'match': s.cs.forEach((c) => { pt(c.p); w(c.b); }); break; case 'expr': case 'return': ex(s.e); break; default: } });
    w(n.b); out.forEach((x) => loc.delete(x)); n.loc = loc; return n;
  }

  // ---------- виконання ----------
  class Env { constructor(up, G, loc) { this.v = new Map(); this.up = up; this.G = G || this; this.loc = loc; } }
  class Interp {
    constructor(c, file, src) { Object.assign(this, { c, file, src: src.split('\n'), steps: 0, mods: {}, line: 0, stack: [], curexc: null }); this.g = new Env(null); this.g.v.set('__name__', '__main__'); this.g.v.set('__file__', file); this.B = window.PYLIB.builtins(this); }
    tick() { if (++this.steps > 600000) throw new Flow('limit'); }
    find(env, n) { for (let e = env; e; e = e.up) { if (e.cls && e !== env) continue; const v = e.v.get(n); if (v !== undefined) return v; if (e.loc?.has(n) && e === env) raise('UnboundLocalError', `cannot access local variable '${n}' where it is not associated with a value`); } if (Object.hasOwn(this.B, n)) return this.B[n]; const near = this.near(n, env); return raise('NameError', `name '${n}' is not defined${near ? `. Did you mean: '${near}'?` : window.PYLIB.modules[n] ? `. Did you forget to import '${n}'?` : ''}`); }
    near(n, env) { const l = []; for (let e = env; e; e = e.up) l.push(...e.v.keys()); l.push(...Object.keys(this.B)); const d = (a, b) => { let p = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { const q = [i]; for (let j = 1; j <= b.length; j++) q[j] = Math.min(q[j - 1] + 1, p[j] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = q; } return p[b.length]; }; return n.length > 2 ? l.map((x) => [d(n, x), x]).filter((x) => x[0] <= Math.max(1, Math.floor(n.length / 4)) && x[1] !== n).sort((a, b) => a[0] - b[0])[0]?.[1] : null; }
    set(env, n, v) { if (env.gl?.has(n)) env.G.v.set(n, v); else if (env.nl?.has(n)) { let e = env.up; while (e && !e.v.has(n)) e = e.up; (e || env).v.set(n, v); } else { let e = env; while (e.comp) e = e.up; (env.comp && !env.own?.has(n) ? e : env).v.set(n, v); } }
    assign(env, t, v) {
      switch (t.t) {
        case 'name': this.set(env, t.n, v); break; case 'attr': setattr(this.ev(t.e, env), t.n, v); break; case 'idx': setitem(this.ev(t.e, env), this.ev(t.k, env), v); break;
        case 'tuple': case 'list': { if (v === null || isnum(v)) raise('TypeError', `cannot unpack non-iterable ${typeOf(v).name} object`); const a = iter(v), s = t.a.findIndex((x) => x.t === 'star'), n = t.a.length; if (s < 0) { if (a.length < n) raise('ValueError', `not enough values to unpack (expected ${n}, got ${a.length})`); if (a.length > n) raise('ValueError', `too many values to unpack (expected ${n})`); t.a.forEach((x, i) => this.assign(env, x, a[i])); } else { const r = n - s - 1; if (a.length < n - 1) raise('ValueError', `not enough values to unpack (expected at least ${n - 1}, got ${a.length})`); t.a.forEach((x, i) => this.assign(env, x.t === 'star' ? x.e : x, i < s ? a[i] : i === s ? a.slice(s, a.length - r) : a[a.length - (n - i)])); } break; }
        default: raise('SyntaxError', 'cannot assign here');
      }
    }
    run(b, env) { for (const s of b) { const r = this.st(s, env); if (r) return r; } return null; }
    st(s, env) {
      this.tick(); this.line = s.l;
      switch (s.t) {
        case 'expr': this.ev(s.e, env); return null;
        case 'assign': { const v = this.ev(s.e, env); s.to.forEach((t) => this.assign(env, t, v)); return null; }
        case 'ann': if (env.cls) { (env.ann ||= []).push(s.to.n); } if (s.e) this.assign(env, s.to, this.ev(s.e, env)); return null;
        case 'aug': { const t = s.to, f = (a) => { const b = this.ev(s.e, env); if (s.op === '+' && Array.isArray(a)) { a.push(...iter(b)); return a; } if (s.op === '|' && a instanceof Dict) { b.ents().forEach(([k, v]) => a.set(k, v)); return a; } return bin(s.op, a, b); }; if (t.t === 'name') this.set(env, t.n, f(env.gl?.has(t.n) ? env.G.v.get(t.n) ?? this.find(env, t.n) : this.find(env, t.n))); else if (t.t === 'attr') { const o = this.ev(t.e, env); setattr(o, t.n, f(attr(o, t.n))); } else { const o = this.ev(t.e, env), k = this.ev(t.k, env); setitem(o, k, f(item(o, k))); } return null; }
        case 'if': return this.run(truth(this.ev(s.c, env)) ? s.b : s.e, env);
        case 'while': { while (truth(this.ev(s.c, env))) { this.tick(); const r = this.run(s.b, env); if (r === BRK) return null; if (r && r !== CNT) return r; this.line = s.l; } return s.e ? this.run(s.e, env) : null; }
        case 'for': { const it = cursor(this.ev(s.it, env)); for (;;) { this.line = s.l; const v = it.next(); if (v === END) break; this.tick(); this.assign(env, s.v, v); const r = this.run(s.b, env); if (r === BRK) return null; if (r && r !== CNT) return r; } return s.e ? this.run(s.e, env) : null; }
        case 'def': { let f = this.fn(s, env); (s.dec || []).slice().reverse().forEach((d) => { f = call(this.ev(d, env), [f]); }); this.set(env, s.n, f); return null; }
        case 'class': { const bases = s.bases.map((b) => this.ev(b, env)), e = new Env(env, env.G); e.cls = true; const r = this.run(s.b, e); if (r) return r; const nt = bases.find((b) => b.named); if (nt) { this.set(env, s.n, nt.named(s.n, e.ann || [], Object.fromEntries(e.v))); return null; } let c = new Cls(s.n, bases.length ? bases : [tobj], Object.fromEntries(e.v)); c.ann = e.ann || []; c.make = undefined; const enu = c.mro.find((x) => x.isEnum); if (enu) window.PYLIB.enumerate(c); if (c.mro.some((x) => x.isABC)) c.abs = [...new Set(c.mro.flatMap((x) => Object.keys(x.d)))].filter((n) => look(c, n)?.abstract || look(c, n)?.get?.abstract); (s.dec || []).slice().reverse().forEach((d) => { c = call(this.ev(d, env), [c]); }); this.set(env, s.n, c); return null; }
        case 'return': return new Ret(s.e ? this.ev(s.e, env) : null); case 'pass': return null; case 'break': return BRK; case 'continue': return CNT;
        case 'raise': { if (!s.e) { if (!this.curexc) raise('RuntimeError', 'No active exception to reraise'); throw this.curexc; } let v = this.ev(s.e, env); if (v instanceof Cls) v = call(v, []); if (!(v instanceof Obj) || !v.args) raise('TypeError', 'exceptions must derive from BaseException'); if (s.from !== undefined) { v.cause = this.ev(s.from, env); v.sup = true; } throw new PyErr(v); }
        case 'global': s.n.forEach((n) => (env.gl ||= new Set()).add(n)); return null; case 'nonlocal': s.n.forEach((n) => (env.nl ||= new Set()).add(n)); return null;
        case 'del': (s.e.t === 'tuple' ? s.e.a : [s.e]).forEach((t) => { if (t.t === 'name') env.v.delete(t.n); else if (t.t === 'idx') delitem(this.ev(t.e, env), this.ev(t.k, env)); else delete this.ev(t.e, env).d[t.n]; }); return null;
        case 'assert': if (!truth(this.ev(s.c, env))) raise('AssertionError', ...(s.m ? [this.ev(s.m, env)] : [])); return null;
        case 'import': s.a.forEach(([m, a]) => { this.load(m); const top = m.split('.')[0]; this.set(env, a || top, a ? this.load(m) : this.load(top)); }); return null;
        case 'from': { const m = this.load(s.m); if (s.a === '*') Object.entries(m.d).forEach(([k, v]) => this.set(env, k, v)); else s.a.forEach(([n, a]) => { let v = m.d[n]; if (v === undefined) { try { v = this.load(`${s.m}.${n}`); } catch (e) { raise('ImportError', `cannot import name '${n}' from '${s.m}'`); } } this.set(env, a || n, v); }); return null; }
        case 'try': return this.tryst(s, env);
        case 'with': return this.withst(s.it, 0, s.b, env);
        case 'match': { const v = this.ev(s.s, env); for (const c of s.cs) if (this.mat(c.p, v, env) && (!c.g || truth(this.ev(c.g, env)))) return this.run(c.b, env); return null; }
        default: throw new Error(`stmt ${s.t}`);
      }
    }
    mat(p, v, env) { switch (p.p) { case 'cap': if (p.n !== '_') this.set(env, p.n, v); return true; case 'val': return eq(this.ev(p.e, env), v); case 'or': return p.a.some((x) => this.mat(x, v, env)); case 'as': if (!this.mat(p.x, v, env)) return false; this.set(env, p.n, v); return true; case 'seq': { if (!Array.isArray(v) && !(v instanceof Tup)) return false; const a = v.a || v, s = p.a.findIndex((x) => x.p === 'star'); if (s < 0) return a.length === p.a.length && p.a.every((x, i) => this.mat(x, a[i], env)); const r = p.a.length - s - 1; if (a.length < p.a.length - 1) return false; if (p.a[s].n !== '_') this.set(env, p.a[s].n, a.slice(s, a.length - r)); return p.a.slice(0, s).every((x, i) => this.mat(x, a[i], env)) && p.a.slice(s + 1).every((x, i) => this.mat(x, a[a.length - r + i], env)); } case 'map': return v instanceof Dict && p.a.every(([k, x]) => { const kk = this.ev(k, env); return v.has(kk) && this.mat(x, v.get(kk), env); }); case 'cls': { const c = this.ev(p.e, env); if (!isinst(v, c)) return false; if (p.a.length === 1 && !c.fields) return this.mat(p.a[0], v, env); return p.a.every((x, i) => this.mat(x, v.d[c.fields[i].n], env)) && p.k.every(([n, x]) => { const y = attr(v, n, UNSET); return y !== UNSET && this.mat(x, y, env); }); } default: return false; } }
    tryst(s, env) {
      let r = null, e0 = null; const dep = this.stack.length, d0 = depth;
      try {
        try { r = this.run(s.b, env); if (!r && s.e) r = this.run(s.e, env); } catch (e) {
          const pe = this.wrap(e); if (!pe) throw e; this.mark(pe); this.stack.length = dep; depth = d0;
          const h = s.h.find((x) => { if (!x.ty) return true; const t = this.ev(x.ty, env); const chk = (c) => { if (!(c instanceof Cls) || !c.mro.includes(E.BaseException)) raise('TypeError', 'catching classes that do not inherit from BaseException is not allowed'); }; (t instanceof Tup ? t.a : [t]).forEach(chk); return isinst(pe.v, t); }); if (!h) throw pe;
          const old = this.curexc; this.curexc = pe; if (h.n) this.set(env, h.n, pe.v); try { r = this.run(h.b, env); } catch (e2) { const p2 = this.wrap(e2); if (p2 && p2.v !== pe.v && !p2.v.ctx) p2.v.ctx = pe.v; throw p2 || e2; } finally { this.curexc = old; if (h.n) env.v.delete(h.n); }
        }
      } catch (e) { e0 = e; if (s.f && e instanceof PyErr) this.mark(e); }
      if (s.f && !(e0 && !(e0 instanceof PyErr))) { const st = this.stack.slice(); this.stack.length = dep; const f = this.run(s.f, env); if (f) return f; this.stack = st; } if (e0) throw e0; return r;
    }
    withst(it, i, b, env) {
      if (i === it.length) return this.run(b, env); const m = this.ev(it[i][0], env); let en, ex;
      if (m instanceof Nat && (m.enter || m.exit)) { en = () => (m.enter ? m.enter() : m); ex = (e) => (m.exit ? m.exit(e) : false); } else if (m instanceof Obj && look(m.cls, '__enter__')) { en = () => call(new Bound(look(m.cls, '__enter__'), m), []); ex = (e) => truth(call(new Bound(look(m.cls, '__exit__'), m), e ? [e.cls, e, null] : [null, null, null])); } else raise('TypeError', `'${typeOf(m).name}' object does not support the context manager protocol`);
      const v = en(); if (it[i][1]) this.assign(env, it[i][1], v); let r; const dep = this.stack.length, d0 = depth; try { r = this.withst(it, i + 1, b, env); } catch (e) { const pe = this.wrap(e); if (!pe) throw e; this.mark(pe); const st = this.stack.slice(), sd = depth; this.stack.length = dep; depth = d0; if (ex(pe.v)) return null; this.stack = st; depth = sd; throw pe; } ex(null); return r;
    }
    /* Помилки симулятора перетворюються на винятки Python. */
    wrap(e) { if (e instanceof PyErr) return e; if (e instanceof RangeError && /call stack|recursion/i.test(e.message)) return new PyErr(mkexc(E.RecursionError, 'maximum recursion depth exceeded')); return null; }
    mark(e) { if (!e.v.tb) e.v.tb = [...this.stack.map((f) => ({ ...f })), { fn: this.stack.length ? null : '<module>', line: this.line }]; }
    fn(n, env) { const f = new Fn(n, env, n.n, this); f.defs = n.p.map((p) => (p.d ? this.ev(p.d, env) : undefined)); return f; }
    invoke(f, a, k) {
      const { n } = f, env = new Env(f.env, f.env.G, n.loc), P = n.p, pos = P.filter((p) => !p.st && !p.kk && !p.kwo), left = { ...k }; let i = 0; if (f.env.cls) env.up = f.env;
      pos.forEach((p) => { if (i < a.length) { if (Object.hasOwn(left, p.n)) raise('TypeError', `${f.name}() got multiple values for argument '${p.n}'`); env.v.set(p.n, a[i++]); } });
      const st = P.find((p) => p.st); if (st) env.v.set(st.n, new Tup(a.slice(i))); else if (i < a.length) { const md = pos.filter((p) => P[P.indexOf(p)].d).length; raise('TypeError', `${f.name}() takes ${md ? `from ${pos.length - md} to ${pos.length}` : pos.length} positional argument${pos.length === 1 ? '' : 's'} but ${a.length} ${a.length === 1 ? 'was' : 'were'} given`); }
      const known = (x) => P.some((p) => p.n === x && !p.st && !p.kk); if (!P.some((p) => p.kk)) { const x = Object.keys(left).find((y) => !known(y)); if (x) raise('TypeError', `${f.name}() got an unexpected keyword argument '${x}'`); }
      const no = []; P.forEach((p, j) => { if (p.st || p.kk || env.v.has(p.n)) return; if (Object.hasOwn(left, p.n)) { env.v.set(p.n, left[p.n]); delete left[p.n]; } else if (p.d) env.v.set(p.n, f.defs[j]); else no.push(p); }); if (no.length) { const kwo = no[0].kwo; raise('TypeError', `${f.name}() missing ${no.length} required ${kwo ? 'keyword-only' : 'positional'} argument${no.length > 1 ? 's' : ''}: ${no.map((p) => `'${p.n}'`).join(no.length > 2 ? ', ' : ' and ')}`); }
      const kk = P.find((p) => p.kk); if (kk) env.v.set(kk.n, new Dict(Object.entries(left))); else if (Object.keys(left).length) raise('TypeError', `${f.name}() got an unexpected keyword argument '${Object.keys(left)[0]}'`);
      if (depth > 400) raise('RecursionError', 'maximum recursion depth exceeded'); depth++; this.stack.push({ fn: null, line: this.line, name: f.name }); const line = this.line; if (n.gen) env.out = []; let r;
      try { r = this.run(n.b, env); } catch (e) { if (n.gen && e === END) r = null; else { const pe = this.wrap(e); if (pe) { this.mark(pe); throw pe; } throw e; } } this.stack.pop(); depth--; this.line = line;
      if (n.gen) { let j = 0; return new Iter(() => (j < env.out.length ? env.out[j++] : END), 'generator'); } return r instanceof Ret ? r.v : null;
    }
    load(name) { if (this.mods[name]) return this.mods[name]; const own = window.DOCKER?.pkg(this, name); if (own === null) raise('ModuleNotFoundError', `No module named '${name}'`); if (own) { const e = new Env(null); e.v.set('__name__', name); this.run(new Parser(own).program(), e); return (this.mods[name] = new Mod(name, Object.fromEntries(e.v))); } const mk = window.PYLIB.modules[name]; if (mk) return (this.mods[name] = new Mod(name, mk(this))); const dir = this.file.replace(/[^/]*$/, ''), p = `${dir}${name.replace(/\./g, '/')}.py`, f = this.c.m.vfs.stat(this.c.m.vfs.abs(p, this.c.cwd)); if (f && !f.d) { const e = new Env(null); e.v.set('__name__', name); this.run(new Parser(f.t).program(), e); return (this.mods[name] = new Mod(name, Object.fromEntries(e.v))); } return raise('ModuleNotFoundError', `No module named '${name}'`); }
    comp(fs, env, out) { const go = (i, e) => { if (i === fs.length) { out(e); return; } const f = fs[i], it = cursor(this.ev(f.it, e)), ne = new Env(e, env.G); ne.comp = true; ne.own = new Set(); const nm = (t) => (t.t === 'name' ? ne.own.add(t.n) : t.a ? t.a.forEach(nm) : t.e && nm(t.e)); nm(f.v); for (;;) { const v = it.next(); if (v === END) break; this.tick(); this.assign(ne, f.v, v); if (f.c.every((c) => truth(this.ev(c, ne)))) go(i + 1, ne); } }; go(0, env); }
    list(a, env) { const o = []; a.forEach((x) => { if (x.t === 'star') o.push(...iter(this.ev(x.e, env))); else o.push(this.ev(x, env)); }); return o; }
    ev(n, env) {
      if (n.l) this.line = n.l;
      switch (n.t) {
        case 'const': return n.v; case 'name': return this.find(env, n.n);
        case 'fstr': return this.fs(n.parts, env);
        case 'bin': return bin(n.op, this.ev(n.a, env), this.ev(n.b, env));
        case 'un': { const v = this.ev(n.e, env); if (!isnum(v)) raise('TypeError', `bad operand type for unary ${n.op}: '${typeOf(v).name}'`); return n.op === '-' ? (v instanceof Fl ? new Fl(-v.v) : 0 - Number(v)) : n.op === '~' ? -Number(v) - 1 : v; }
        case 'and': { const a = this.ev(n.a, env); return truth(a) ? this.ev(n.b, env) : a; } case 'or': { const a = this.ev(n.a, env); return truth(a) ? a : this.ev(n.b, env); } case 'not': return !truth(this.ev(n.e, env));
        case 'cmp': { let a = this.ev(n.a, env); for (const [o, x] of n.ops) { const b = this.ev(x, env); if (!compare(o, a, b)) return false; a = b; } return true; }
        case 'tern': return truth(this.ev(n.c, env)) ? this.ev(n.a, env) : this.ev(n.b, env); case 'walrus': { const v = this.ev(n.e, env); this.set(env, n.n, v); return v; }
        case 'attr': return attr(this.ev(n.e, env), n.n); case 'idx': { const o = this.ev(n.e, env); this.line = n.l; return item(o, this.ev(n.k, env)); } case 'slice': return new Slice(...[n.a, n.b, n.s].map((x) => (x ? this.ev(x, env) : null)));
        case 'call': { this.tick(); if (n.f.t === 'name' && n.f.n === 'super' && !n.a.length) { let e = env; while (e.comp) e = e.up; const self = e.v.get([...e.v.keys()][0]); const own = this.owner(e, self); return new Nat(T.object, {}, { sup: true, d: new Proxy({}, { getOwnPropertyDescriptor: (_, k) => ({ configurable: true, enumerable: true, value: this.sup(self, own, k) }), get: (_, k) => this.sup(self, own, k), has: () => true }) }); } const f = this.ev(n.f, env), a = this.list(n.a, env), k = {}; n.k.forEach(([nm, x]) => { const v = this.ev(x, env); if (nm === null) v.ents().forEach(([p, q]) => { k[p] = q; }); else k[nm] = v; }); this.line = n.l; return call(f, a, k) ?? null; }
        case 'list': return this.list(n.a, env); case 'tuple': return new Tup(this.list(n.a, env)); case 'set': return new PSet(this.list(n.a, env));
        case 'dict': { const d = new Dict(); n.a.forEach(([k, v]) => { if (k === null) this.ev(v, env).ents().forEach(([p, q]) => d.set(p, q)); else d.set(this.ev(k, env), this.ev(v, env)); }); return d; }
        case 'lcomp': { const o = []; this.comp(n.fs, env, (e) => o.push(this.ev(n.e, e))); return o; } case 'gen': { const o = []; let i = 0; let done = false; return new Iter(() => { if (!done) { done = true; this.comp(n.fs, env, (e) => o.push(this.ev(n.e, e))); } return i < o.length ? o[i++] : END; }, 'generator'); } case 'scomp': { const o = []; this.comp(n.fs, env, (e) => o.push(this.ev(n.e, e))); return new PSet(o); } case 'dcomp': { const d = new Dict(); this.comp(n.fs, env, (e) => d.set(this.ev(n.k, e), this.ev(n.v, e))); return d; }
        case 'lambda': return this.fn(n, env);
        case 'yield': case 'yfrom': { let e = env; while (e.comp) e = e.up; const v = n.e ? this.ev(n.e, env) : null; if (n.t === 'yfrom') e.out.push(...iter(v)); else e.out.push(v); if (e.out.length >= 5000) throw END; return null; }
        case 'star': return raise('SyntaxError', "can't use starred expression here"); default: throw new Error(`expr ${n.t}`);
      }
    }
    owner(env, self) { let e = env; while (e && !e.cls) e = e.up; const c = self instanceof Cls ? self : self.cls; return c.mro.find((x) => Object.values(x.d).some((f) => { const g = f instanceof Nat ? f.classm || f.staticm || f.get || f : f; return g instanceof Fn && g.env === e; })) || c; }
    sup(self, own, n) { const c = self instanceof Cls ? self : self.cls, m = c.mro.slice(c.mro.indexOf(own) + 1), h = m.find((x) => Object.hasOwn(x.d, n)); if (h) { const f = h.d[n]; return f instanceof Fn || typeof f === 'function' ? new Bound(f, self) : f; } if (n === '__init__') return (a) => { if (self.args) self.args = a; return null; }; if (n === '__str__' && self.args) return () => exstr(self); if (n === '__init_subclass__') return () => null; return raise('AttributeError', `'super' object has no attribute '${String(n)}'`); }
    fs(parts, env) { return parts.map((p) => { if (typeof p === 'string') return p; let v = this.ev(p.e, env); if (p.conv) v = p.conv === 's' ? str(v) : repr(v); return format(v, p.spec ? this.fs(p.spec, env) : ''); }).join(''); }
    trace(v) {
      const short = v.cls.name, one = (x) => { let s = ''; if (x.syn) return `  File "${this.file}", line ${x.syn.line}\n    ${(this.src[x.syn.line - 1] || '').trim()}\n    ^\n${x.cls.name}: ${str(x.args[0])}\n`; const nx = x.sup ? x.cause : x.ctx; if (nx) s += `${one(nx)}\n${x.sup ? 'The above exception was the direct cause of the following exception:' : 'During handling of the above exception, another exception occurred:'}\n\n`; const tb = x.tb || [{ line: this.line }]; s += 'Traceback (most recent call last):\n'; let nm = '<module>'; tb.forEach((f) => { s += `  File "${this.file}", line ${f.line}, in ${nm}\n    ${(this.src[f.line - 1] || '').trim()}\n`; nm = f.name; }); const m = str(x), mod = x.cls.d.__module__; return `${s}${mod ? `${mod}.` : ''}${x.cls.name}${m ? `: ${m}` : ''}\n`; }; return short ? one(v) : '';
    }
  }
  /* Запуск програми: повертає код виходу. */
  function exec(c, file, src, argv) {
    let I; depth = 0; try { I = new Interp(c, file, src); I.argv = argv; I.run(new Parser(src).program(), I.g); return 0; } catch (e) {
      const pe = e instanceof PyErr ? e : I?.wrap(e); if (!pe) throw e; if (pe.v.cls.mro.includes(E.SystemExit)) { const x = pe.v.args[0]; if (x === undefined || x === null) return 0; if (typeof x === 'number' || typeof x === 'boolean') return Number(x) & 255; c.err(`${str(x)}\n`); return 1; }
      if (I && !pe.v.syn) I.mark(pe); I = I || { file, src: src.split('\n'), trace: Interp.prototype.trace }; c.err(I.trace(pe.v)); return 1;
    }
  }
  window.PY = { Fl, Tup, Bytes, PSet, Dict, Cls, Obj, Nat, Fn, Bound, Mod, Iter, Range, Slice, PyErr, END, UNSET, T, E, M, tobj, exc, mkexc, raise, typeOf, isinst, hk, id, repr, str, truth, format, percent, isnum, nv, eq, cmp, bin, has, iter, cursor, lenOf, item, setitem, look, attr, setattr, call, exec, Parser, fstr };
})();
