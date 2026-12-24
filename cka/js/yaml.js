/* Маленький парсер підмножини YAML, якої вистачає для маніфестів Kubernetes.
 * Підтримує: мапи, списки, скаляри, лапки, коментарі, [a, b], {a: b}, блоки | і >, кілька документів через ---.
 * Не підтримує: якорі, теги, складні ключі. */
(function () {
  class YamlError extends Error {}
  const fail = (n, msg) => { throw new YamlError(`error parsing YAML: line ${n}: ${msg}`); };

  function stripComment(s) {
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { if (c === q) q = null; }
      else if ((c === '"' || c === "'") && (i === 0 || /[\s[{,:]/.test(s[i - 1]))) q = c;
      else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
    }
    return s;
  }

  function plain(s) {
    if (s === '' || s === '~' || s === 'null') return null;
    if (s === 'true') return true;
    if (s === 'false') return false;
    if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(s)) return Number(s);
    return s;
  }

  function scalar(src, n) {
    const s = src.trim();
    if (!/^[[{"']/.test(s)) return plain(s);
    let i = 0;
    const ws = () => { while (/\s/.test(s[i] || '')) i++; };
    function value() {
      ws();
      const c = s[i];
      if (c === '"' || c === "'") {
        const end = s.indexOf(c, i + 1);
        if (end < 0) fail(n, 'незакриті лапки');
        const v = s.slice(i + 1, end);
        i = end + 1;
        return v;
      }
      if (c === '[') {
        const arr = [];
        i++; ws();
        while (s[i] !== ']') {
          if (i >= s.length) fail(n, 'незакрита дужка [');
          arr.push(value()); ws();
          if (s[i] === ',') { i++; ws(); } else if (s[i] !== ']') fail(n, 'очікувалась , або ]');
        }
        i++;
        return arr;
      }
      if (c === '{') {
        const obj = {};
        i++; ws();
        while (s[i] !== '}') {
          if (i >= s.length) fail(n, 'незакрита дужка {');
          const k = value(); ws();
          if (s[i] !== ':') fail(n, 'очікувалась : у {…}');
          i++;
          obj[k] = value(); ws();
          if (s[i] === ',') { i++; ws(); } else if (s[i] !== '}') fail(n, 'очікувалась , або }');
        }
        i++;
        return obj;
      }
      const st = i;
      while (i < s.length && !/[,\]}]/.test(s[i]) && !(s[i] === ':' && /\s|$/.test(s[i + 1] || ''))) i++;
      return plain(s.slice(st, i).trim());
    }
    const v = value(); ws();
    if (i < s.length) fail(n, `зайві символи після значення: ${s.slice(i)}`);
    return v;
  }

  const KEY = /^("[^"]*"|'[^']*'|[^\s:"'[{-][^:]*?|-[^\s:][^:]*?)\s*:(?:\s+(.*))?$/;

  function parseDoc(lines) {
    let p = 0;
    const rows = lines; // {n, indent, text, raw}

    function skip() { while (p < rows.length && rows[p].text === '') p++; }
    const isItem = (t) => t === '-' || t.startsWith('- ');

    function block(indent) {
      skip();
      return isItem(rows[p].text) ? list(indent) : map(indent);
    }

    function list(indent) {
      const out = [];
      for (skip(); p < rows.length; skip()) {
        const r = rows[p];
        if (r.indent < indent || (r.indent === indent && !isItem(r.text))) break;
        if (r.indent > indent) fail(r.n, 'неправильний відступ');
        const rest = r.text.slice(1).replace(/^\s+/, '');
        if (rest === '') {
          p++; skip();
          out.push(p < rows.length && rows[p].indent > indent ? block(rows[p].indent) : null);
        } else if (isItem(rest) || (KEY.test(rest) && !/^[[{]/.test(rest))) {
          const inner = indent + (r.text.length - rest.length);
          rows[p] = { ...r, indent: inner, text: rest };
          out.push(block(inner));
        } else {
          p++;
          out.push(scalar(rest, r.n));
        }
      }
      return out;
    }

    function map(indent) {
      const out = {};
      for (skip(); p < rows.length; skip()) {
        const r = rows[p];
        if (r.indent < indent) break;
        if (r.indent > indent) fail(r.n, 'неправильний відступ');
        if (isItem(r.text)) break;
        const m = r.text.match(KEY);
        if (!m) fail(r.n, `очікувалось «ключ: значення», а тут «${r.text}»`);
        const key = m[1].replace(/^(["'])(.*)\1$/, '$2');
        if (Object.prototype.hasOwnProperty.call(out, key)) fail(r.n, `ключ "${key}" вказано двічі`);
        const val = (m[2] || '').trim();
        p++;
        if (/^[|>][-+]?$/.test(val)) {
          const buf = [];
          let base = null;
          while (p < rows.length && (rows[p].raw.trim() === '' || rows[p].indent > indent)) {
            if (base === null && rows[p].raw.trim()) base = rows[p].indent;
            buf.push(rows[p].raw.slice(base || 0));
            p++;
          }
          out[key] = buf.join(val[0] === '|' ? '\n' : ' ').replace(/\s+$/, '') + (val[1] === '-' ? '' : '\n');
        } else if (val !== '') {
          out[key] = scalar(val, r.n);
        } else {
          skip();
          const nx = rows[p];
          if (nx && (nx.indent > indent || (nx.indent === indent && isItem(nx.text)))) out[key] = block(nx.indent);
          else out[key] = null;
        }
      }
      return out;
    }

    skip();
    if (p >= rows.length) return null;
    const v = block(rows[p].indent);
    skip();
    if (p < rows.length) fail(rows[p].n, 'неправильний відступ');
    return v;
  }

  function parseAll(text) {
    const docs = [[]];
    text.replace(/\r/g, '').split('\n').forEach((raw, i) => {
      if (/^---\s*$/.test(raw)) { docs.push([]); return; }
      if (/^\s*\t/.test(raw)) fail(i + 1, 'у відступах не можна використовувати табуляцію');
      const t = stripComment(raw);
      docs[docs.length - 1].push({ n: i + 1, raw, indent: raw.length - raw.trimStart().length, text: t.trim() });
    });
    return docs.map(parseDoc).filter((d) => d !== null);
  }

  function str(v) {
    if (v === null || v === undefined) return 'null';
    if (typeof v !== 'string') return String(v);
    if (v === '' || typeof plain(v) !== 'string' || /^[\s\-?:,[\]{}#&*!|>'"%@`]/.test(v) || /: |:$| #|\s$/.test(v)) return v.includes('"') ? `'${v}'` : `"${v}"`;
    return v;
  }

  function dump(v, ind = 0) {
    const pad = ' '.repeat(ind);
    const multi = (x) => typeof x === 'string' && x.trim().includes('\n');
    const lines = (x) => `|${x.endsWith('\n') ? '' : '-'}\n${x.replace(/\n$/, '').split('\n').map((l) => (l ? `${pad}  ${l}` : '')).join('\n')}`;
    const empty = (x) => x && typeof x === 'object' && !Object.keys(x).length;
    const nested = (x) => x && typeof x === 'object' && Object.keys(x).length;
    if (Array.isArray(v)) {
      return v.map((x) => (nested(x) ? `${pad}- ${dump(x, ind + 2).trimStart()}` : `${pad}- ${empty(x) ? (Array.isArray(x) ? '[]' : '{}') : str(x)}`)).join('\n');
    }
    return Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => {
      if (nested(x)) return `${pad}${k}:\n${dump(x, Array.isArray(x) ? ind : ind + 2)}`;
      return `${pad}${k}: ${multi(x) ? lines(x) : empty(x) ? (Array.isArray(x) ? '[]' : '{}') : str(x)}`;
    }).join('\n');
  }

  window.MiniYaml = { parseAll, dump, YamlError };
})();
