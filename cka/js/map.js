/* Карта підготовки: дерево тем, позначки й порада, що робити далі. Дані лише в localStorage. */
(function () {
  const $ = (id) => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const LEVELS = ['Ще не вчив', 'Вчу', 'Вмію'];
  const DOMAINS = window.CKA_SKILLS;
  const ALL = DOMAINS.flatMap((d) => d.items.map((s) => Object.assign(s, { domain: d })));
  ALL.forEach((s, i) => { s.n = i + 1; });
  const by = (id) => ALL.find((s) => s.id === id);
  const task = (id) => window.CKA_TASKS.find((t) => t.id === id);

  const load = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch (e) { return {}; } };
  let marks = load('cka.map');
  const solved = load('cka.solved');
  const save = () => { try { localStorage.setItem('cka.map', JSON.stringify(marks)); } catch (e) { /* сховище вимкнене */ } };

  /* Власна позначка важливіша. Без неї рівень дають розв’язані завдання. */
  function level(s) {
    if ([0, 1, 2].includes(marks[s.id])) return marks[s.id];
    const done = s.tasks.filter((t) => solved[t]).length;
    return !done ? 0 : done === s.tasks.length ? 2 : 1;
  }
  const progress = (d) => d.items.reduce((a, s) => a + level(s), 0) / (d.items.length * 2);
  const total = () => Math.round(DOMAINS.reduce((a, d) => a + d.weight * progress(d), 0));
  function suggestion() {
    const open = ALL.filter((s) => level(s) < 2 && (!s.after || level(by(s.after)) > 0));
    const value = (s) => (s.domain.weight / s.domain.items.length) * (s.tasks.some((t) => !solved[t]) ? 1.5 : 1) + (level(s) === 1 ? 1 : 0);
    return open.sort((a, b) => value(b) - value(a) || a.n - b.n)[0];
  }

  let cur = suggestion() || ALL[0];

  // ---------- дерево ----------
  function el(name, attrs, text) {
    const e = document.createElementNS(NS, name);
    Object.entries(attrs || {}).forEach(([k, v]) => e.setAttribute(k, v));
    if (text !== undefined) e.textContent = text;
    return e;
  }
  const at = (angle, r) => [Math.cos(angle) * r, Math.sin(angle) * r];
  const depth = (s) => (s.after ? 1 + depth(by(s.after)) : 0);
  (function layout() {
    const gap = 0.9, sum = ALL.length + gap * DOMAINS.length;
    let a = -Math.PI / 2 - (DOMAINS[0].items.length / sum) * Math.PI;
    DOMAINS.forEach((d) => {
      const from = a, step = (Math.PI * 2) / sum;
      // гілки одна за одною: спершу предок, потім його нащадки, щоб лінії не перетиналися
      const order = [];
      const walk = (s) => { order.push(s); d.items.filter((x) => x.after === s.id).forEach(walk); };
      d.items.filter((s) => !s.after).forEach(walk);
      order.forEach((s, i) => { s.pos = at(from + step * (i + 0.5), 208 + depth(s) * 57); });
      a += step * (d.items.length + gap);
      d.angle = from + (step * d.items.length) / 2;
      d.pos = at(d.angle, 108);
    });
  })();

  function drawTree() {
    const svg = $('tree');
    const lines = [], dots = [];
    DOMAINS.forEach((d) => {
      lines.push(el('line', { class: 'edge', x1: 0, y1: 0, x2: d.pos[0], y2: d.pos[1] }));
      d.items.forEach((s) => {
        const p = s.after ? by(s.after).pos : d.pos;
        lines.push(el('line', { class: `edge${level(s) === 2 ? ' on' : ''}`, x1: p[0], y1: p[1], x2: s.pos[0], y2: s.pos[1] }));
        const g = el('g', { class: `dot l${level(s)}${s === cur ? ' on' : ''}`, transform: `translate(${s.pos[0].toFixed(1)} ${s.pos[1].toFixed(1)})`, tabindex: 0, role: 'button', 'aria-label': `${s.name}: ${LEVELS[level(s)]}`, 'data-id': s.id });
        g.append(el('title', {}, s.name), el('circle', { r: 16 }), el('text', {}, s.n));
        dots.push(g);
      });
      dots.push(el('circle', { class: 'hub', cx: d.pos[0], cy: d.pos[1], r: 24 }), el('text', { class: 'hub-w', x: d.pos[0], y: d.pos[1] }, `${d.weight}%`));
    });
    svg.replaceChildren(...lines, ...dots, el('circle', { class: 'core', r: 50 }), el('text', { class: 'core-n', y: 5 }, `${total()}%`), el('text', { class: 'core-t', y: 24 }, 'готовність'));
  }

  // ---------- картка теми ----------
  function h(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function link(href, text, out) { const a = h('a', '', text); a.href = href; if (out) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } return a; }
  function drawSide() {
    const s = cur, lv = level(s), box = [];
    box.push(h('div', 'meta', `${s.n} · ${s.domain.name} · ${s.domain.weight}%`), h('h2', '', s.name), h('p', '', s.know), h('pre', '', s.cmd));
    if (s.after) { const p = h('p'); const b = h('button', 'link', by(s.after).name); b.type = 'button'; b.dataset.id = s.after; p.append('Спершу варто: ', b); box.push(p); }
    const links = h('div', 'side-links');
    s.tasks.forEach((id) => links.append(link(`./?task=${id}`, `${solved[id] ? '✔' : '▶'} Завдання: ${task(id).title}`)));
    links.append(link(s.doc, 'Документація ↗', true));
    if (!s.tasks.length) links.prepend(h('span', 'meta', 'Завдання на сайті ще немає, потренуйся у справжньому кластері.'));
    const lev = h('div', 'levels');
    LEVELS.forEach((name, i) => { const b = h('button', 'btn', name); b.type = 'button'; b.dataset.level = i; b.setAttribute('aria-pressed', String(i === lv)); lev.append(b); });
    box.push(links, lev);
    const nx = suggestion(), div = h('div', 'next');
    if (nx && nx !== s) { const b = h('button', 'link', `${nx.n}. ${nx.name} →`); b.type = 'button'; b.dataset.id = nx.id; div.append('Далі раджу: ', b); } else div.append(nx ? 'Це найкорисніша тема для тебе зараз.' : 'Усі теми позначено як «Вмію». Час на іспит!');
    box.push(div);
    $('side').replaceChildren(...box);
  }

  function drawList() {
    $('domains').replaceChildren(...DOMAINS.map((d) => {
      const box = h('div', 'domain'), t = h('h3', '', d.name), bar = h('progress'), ul = h('ul');
      t.append(h('span', '', `${d.weight}%`));
      bar.max = 1; bar.value = progress(d); bar.setAttribute('aria-label', `Прогрес: ${d.name}`);
      d.items.forEach((s) => { const li = h('li', `l${level(s)}`), b = h('button', 'link'); b.type = 'button'; b.dataset.id = s.id; b.append(h('i', '', level(s) === 2 ? '✔' : String(s.n)), h('span', '', s.name)); li.append(b); ul.append(li); });
      box.append(t, bar, ul);
      return box;
    }));
  }
  const draw = () => { drawTree(); drawSide(); drawList(); };
  function pick(id, scroll) {
    cur = by(id); draw();
    if (scroll || matchMedia('(max-width: 860px)').matches) $('side').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  $('tree').onclick = (e) => { const g = e.target.closest('.dot'); if (g) pick(g.dataset.id); };
  $('tree').onkeydown = (e) => { const g = e.target.closest('.dot'); if (g && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); const { id } = g.dataset; pick(id); $('tree').querySelector(`[data-id="${id}"]`).focus(); } };
  $('domains').onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) pick(b.dataset.id, true); };
  $('side').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.id) pick(b.dataset.id);
    else { const n = Number(b.dataset.level); marks[cur.id] = n; save(); draw(); $('side').querySelector(`[data-level="${n}"]`).focus(); }
  };
  $('reset').onclick = () => { if (confirm('Прибрати всі твої позначки? Розв’язані завдання залишаться.')) { marks = {}; save(); draw(); } };
  draw();
})();
