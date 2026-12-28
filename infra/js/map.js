/* Дерево навичок: рівні, напрями, теми з назвами і порада, що робити далі. Лінії беруться з поля after у topics.js. */
(function () {
  const $ = (id) => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const AREAS = window.INFRA_AREAS, ALL = window.INFRA_TOPICS, TASKS = window.INFRA_TASKS;
  const { LEVELS, solved, level, mark, reset } = window.INFRA_PROGRESS;
  const TIERS = [
    ['Основа', 'На цьому тримається решта', ['linux', 'net', 'git', 'bash', 'py']],
    ['Платформа', 'Сервери, хмара й кластер як код', ['docker', 'k8s', 'cloud', 'tf', 'auto']],
    ['Доставка й надійність', 'Зміни виходять часто, збої видно одразу', ['cicd', 'obs']],
  ];
  const ICONS = { // 24×24, лише контур
    linux: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01M12 7h5M12 17h5',
    net: 'M12 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM5 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM10.5 7.6 6.5 16.4M13.5 7.6l4 8.8M8 19h8',
    bash: 'M4 6l6 6-6 6M12 19h8',
    py: 'M8 4c-3 0-3 2-3 4s0 4-3 4c3 0 3 2 3 4s0 4 3 4M16 4c3 0 3 2 3 4s0 4 3 4c-3 0-3 2-3 4s0 4-3 4',
    git: 'M6 3v12M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
    docker: 'M3 11h4v4H3zM7 11h4v4H7zM11 11h4v4h-4zM7 7h4v4H7zM11 7h4v4h-4zM2 15h20c0 4-4 6-9 6s-10-1-11-6z',
    cloud: 'M7 19a5 5 0 0 1-.6-9.96A6 6 0 0 1 18 9.5 4.8 4.8 0 0 1 17.5 19z',
    tf: 'M12 2l9 5-9 5-9-5zM3 12l9 5 9-5M3 17l9 5 9-5',
    auto: 'M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4',
    k8s: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 2v7M12 15v7M3.3 7l6.1 3.5M14.6 13.5l6.1 3.5M3.3 17l6.1-3.5M14.6 10.5 20.7 7',
    cicd: 'M4 12a8 8 0 0 1 13.7-5.6L20 9M20 4v5h-5M20 12a8 8 0 0 1-13.7 5.6L4 15M4 20v-5h5',
    obs: 'M2 12h4l3-8 5 16 3-8h5',
  };
  const by = (id) => ALL.find((s) => s.id === id);
  const areas = TIERS.flatMap((t) => t[2].map((id) => AREAS.find((d) => d.id === id)));
  const ready = (s) => s.tasks.length > 0; // теми з конспектом і завданнями
  const progress = (d) => d.items.reduce((a, s) => a + level(s), 0) / (d.items.length * 2);
  const pct = (x) => `${Math.round(100 * x)}%`;
  const total = () => AREAS.reduce((a, d) => a + progress(d), 0) / AREAS.length;
  /* Спершу доробити почате, далі за порядком дерева. */
  const suggestion = () => {
    const open = areas.flatMap((d) => d.items).filter((s) => level(s) < 2), can = open.filter((s) => ready(s) && (!s.after || level(by(s.after)) > 0));
    return can.find((s) => level(s) === 1) || can[0] || open.find((s) => s.site.length) || open[0];
  };
  let cur = null, wide = 0;

  function el(name, attrs) { const e = document.createElementNS(NS, name); Object.entries(attrs || {}).forEach(([k, v]) => e.setAttribute(k, v)); return e; }
  function h(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function link(href, text, out) { const a = h('a', '', text); a.href = href; if (out) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } return a; }
  function jump(s, text) { const b = h('button', 'link', text); b.type = 'button'; b.dataset.id = s.id; return b; }

  // ---------- дерево ----------
  const ROW = 56, CARD = 46, HUB = 148, HEX = 'M36 4 64 20V52L36 68 8 52V20z';
  /* Глибина задає стовпець. Гілки займають рядки по черзі, а тема стоїть посередині своїх гілок. */
  AREAS.forEach((d) => {
    let row = 0, line = 0;
    const kids = (id) => d.items.filter((s) => (s.after || '') === id);
    const walk = (s, depth) => {
      s.depth = depth; s.line = line++;
      const k = kids(s.id);
      k.forEach((x) => walk(x, depth + 1));
      s.row = k.length ? (k[0].row + k[k.length - 1].row) / 2 : row++;
    };
    const roots = kids('');
    roots.forEach((s) => walk(s, 0));
    d.cols = Math.max(4, ...d.items.map((s) => s.depth + 1)); d.rows = row; d.mid = (roots[0].row + roots[roots.length - 1].row) / 2;
  });
  /* Лінія з двома заокругленими кутами: горизонтально, вертикально на x = m, знову горизонтально. */
  function wire(x1, y1, x2, y2, m) {
    const dy = y2 - y1, r = Math.min(9, Math.abs(dy) / 2), k = Math.sign(dy) * r;
    return Math.abs(dy) < 1 ? `M${x1} ${y1}H${x2}` : `M${x1} ${y1}H${m - r}Q${m} ${y1} ${m} ${y1 + k}V${y2 - k}Q${m} ${y2} ${m + r} ${y2}H${x2}`;
  }
  function hub(d) {
    const box = h('div', 'hub'), svg = el('svg', { viewBox: '0 0 72 72', 'aria-hidden': 'true' }), p = progress(d);
    svg.append(el('path', { class: 'hex', d: HEX }));
    if (p) svg.append(el('path', { class: 'ring', d: HEX, pathLength: 100, 'stroke-dasharray': `${100 * p} 100` }));
    svg.append(el('path', { class: 'ico', d: ICONS[d.id], transform: 'translate(22 22) scale(1.1667)' }));
    box.append(svg, h('h3', '', d.short), h('span', '', pct(p)));
    return box;
  }
  const compact = () => wide < 1120; // п’ять стовпців із читабельним текстом уже не вміщаються
  function lane(d, next) {
    const narrow = compact(), box = h('div', `lane a-${d.id}${narrow ? ' narrow' : ''}`), field = h('div', 'field'), svg = el('svg', { 'aria-hidden': 'true' }), H = hub(d);
    const step = (wide - HUB - 20) / d.cols, w = narrow ? 0 : Math.min(230, step - 32);
    const pos = (s) => (narrow ? { x: 14 + s.depth * 20, y: s.line * 52 + 23 } : { x: 14 + s.depth * step, y: s.row * ROW + ROW / 2 });
    field.style.height = `${narrow ? d.items.length * 52 - 6 : Math.max(d.rows * ROW, d.mid * ROW + ROW / 2 + 68)}px`;
    if (!narrow) H.style.top = `${16 + d.mid * ROW + ROW / 2}px`;
    d.items.forEach((s) => {
      const p = pos(s), up = s.after && pos(by(s.after)), lv = level(s), b = h('button', `skill l${lv}${s === cur ? ' on' : ''}${s === next ? ' go' : ''}`);
      const path = narrow ? (up ? `M${up.x + 8} ${up.y + 23}V${p.y - 8}Q${up.x + 8} ${p.y} ${p.x} ${p.y}` : `M4 ${-10}V${p.y - 8}Q4 ${p.y} ${p.x} ${p.y}`)
        : up ? wire(up.x + w, up.y, p.x, p.y, p.x - 16) : wire(-HUB / 2 + 30, d.mid * ROW + ROW / 2, p.x, p.y, p.x - 16);
      svg.append(el('path', { class: `edge e${lv}`, d: path, 'data-to': s.id }));
      b.type = 'button'; b.dataset.id = s.id; b.setAttribute('aria-label', `${s.name}: ${LEVELS[lv]}${s === next ? ', раджу зараз' : ''}`);
      b.style.left = `${p.x}px`; b.style.top = `${p.y - CARD / 2}px`; b.style.width = narrow ? `calc(100% - ${p.x}px)` : `${w}px`;
      const pips = h('span', 'pips'); pips.append(...s.tasks.map((t) => h('i', solved[t] ? 'on' : '')));
      b.append(h('i', 'gem'), h('span', '', s.label || s.name)); if (s.tasks.length) b.append(pips);
      field.append(b);
    });
    svg.append(...[...svg.children].sort((a, b) => a.classList[1].localeCompare(b.classList[1]))); // яскраві лінії поверх тьмяних
    field.prepend(svg); box.append(H, field);
    return box;
  }
  function drawTree() {
    const next = suggestion();
    wide = $('tree').clientWidth; $('tree').classList.toggle('compact', compact());
    $('tree').replaceChildren(...TIERS.flatMap(([name, about, ids], i) => {
      const t = h('div', 'tier'); t.append(h('i', '', 'I'.repeat(i + 1)), h('h2', '', name), h('span', '', about));
      return [t, ...ids.map((id) => lane(AREAS.find((d) => d.id === id), next))];
    }));
  }
  /* Підсвітити шлях від напряму до теми. */
  function trace(id) {
    const ids = []; for (let s = id && by(id); s; s = s.after && by(s.after)) ids.push(s.id);
    $('tree').querySelectorAll('.path').forEach((e) => e.classList.remove('path'));
    ids.forEach((x) => { $('tree').querySelector(`[data-to="${x}"]`).classList.add('path'); if (x !== id) node(x).classList.add('path'); });
  }
  const node = (id) => $('tree').querySelector(`[data-id="${id}"]`);

  function drawHud() {
    const p = total(), next = suggestion(), a = h('div'), xp = h('div', 'xp');
    const stat = (name, n, of) => { const e = h('div'), b = h('b', '', `${n} `); b.append(h('i', '', `з ${of}`)); e.append(h('small', '', name), b); return e; };
    a.append(h('small', '', 'Готовність'), h('b', '', pct(p)), xp);
    for (let i = 0; i < 20; i++) xp.append(h('i', p > 0 && i < Math.max(1, Math.round(p * 20)) ? 'on' : ''));
    const q = h('button', 'quest'); q.type = 'button';
    if (next) { q.dataset.id = next.id; q.append(h('small', '', `Наступний крок · ${next.area.short}`), h('strong', '', `${next.name} →`)); } else q.append(h('small', '', 'Дерево пройдено'), h('strong', '', 'Усі теми позначено як «Вмію»'));
    $('hud').replaceChildren(a, stat('Опановано тем', ALL.filter((s) => level(s) === 2).length, ALL.length), stat('Розв’язано завдань', TASKS.filter((t) => solved[t.id]).length, TASKS.length), q);
  }

  // ---------- картка теми ----------
  function drawSide() {
    $('side').hidden = !cur;
    if (!cur) return;
    const s = cur, lv = level(s), x = h('button', 'close', '×'), head = h('h2', '', s.name), box = [x, h('div', 'meta', s.area.name), head, h('p', '', s.know), h('pre', '', s.cmd)];
    x.type = 'button'; x.setAttribute('aria-label', 'Закрити'); head.tabIndex = -1;
    if (s.after) { const p = h('p'); p.append('Спершу варто: ', jump(by(s.after), by(s.after).name)); box.push(p); }
    if (ready(s)) { const a = link(`learn.html?t=${s.id}`, 'Відкрити конспект →'); a.className = 'btn btn-primary'; box.push(a); }
    const links = h('div', 'side-links');
    if (!ready(s)) links.append(h('span', 'meta', 'Потренуватися можна в іншому розділі сайту:'));
    s.tasks.forEach((id) => links.append(link(`lab.html?task=${id}`, `${solved[id] ? '✔' : '▶'} Завдання: ${TASKS.find((t) => t.id === id).title}`)));
    s.site.forEach(([href, name]) => links.append(link(href, `▶ ${name}`)));
    links.append(link(s.doc, 'Документація ↗', true));
    const lev = h('div', 'levels');
    LEVELS.forEach((name, i) => { const b = h('button', 'btn', name); b.type = 'button'; b.dataset.level = i; b.setAttribute('aria-pressed', String(i === lv)); lev.append(b); });
    $('side').className = `drawer a-${s.area.id}`;
    $('side').replaceChildren(...box, links, lev);
  }
  function taskList(d) {
    const ol = h('ol', 'tasks');
    ol.append(...TASKS.filter((t) => d.items.some((s) => s.tasks.includes(t.id))).map((t) => { const li = h('li', solved[t.id] ? 'ok' : ''); li.append(link(`lab.html?task=${t.id}`, t.title), h('span', '', solved[t.id] ? '✔ розв’язано' : `~${t.minutes} хв`)); return li; }));
    return ol;
  }
  function drawLists() {
    $('count').textContent = `розв’язано ${TASKS.filter((t) => solved[t.id]).length} з ${TASKS.length}`;
    $('tasks').replaceChildren(...areas.filter((d) => d.items.some(ready)).map((d) => { const e = h('div'); e.append(h('h3', '', d.name), taskList(d)); return e; }));
  }
  const draw = () => { drawTree(); drawHud(); drawSide(); trace(cur && cur.id); };
  function pick(id, scroll) {
    const old = cur && node(cur.id);
    if (old) old.classList.remove('on');
    cur = id ? by(id) : null;
    drawSide(); trace(id);
    if (!cur) return;
    node(id).classList.add('on');
    if (scroll) node(id).scrollIntoView({ block: 'center', behavior: 'instant' });
    /* Картка не має закривати вибрану тему: на широкому екрані вона переходить униз, на вузькому сторінка підсувається. */
    const hides = () => { const a = node(id).getBoundingClientRect(), b = $('side').getBoundingClientRect(); return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom; };
    if (hides()) $('side').classList.add('low');
    if (hides()) scrollBy({ top: node(id).getBoundingClientRect().bottom - $('side').getBoundingClientRect().top + 16, behavior: 'instant' });
    $('side').querySelector('h2').focus({ preventScroll: true });
  }
  function close() { if (!cur) return; const { id } = cur; pick(null); node(id).focus({ preventScroll: true }); }
  $('tree').onclick = (e) => { const b = e.target.closest('.skill'); if (b) pick(b.dataset.id); };
  $('tree').onmouseover = (e) => { const b = e.target.closest('.skill'); trace(b ? b.dataset.id : cur && cur.id); };
  $('tree').onmouseleave = () => trace(cur && cur.id);
  $('hud').onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) pick(b.dataset.id, true); };
  $('side').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('close')) close();
    else if (b.dataset.id) pick(b.dataset.id, true);
    else { const n = Number(b.dataset.level); mark(cur.id, n); draw(); $('side').querySelector(`[data-level="${n}"]`).focus(); }
  };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  $('reset').onclick = () => { if (confirm('Прибрати всі твої позначки? Розв’язані завдання залишаться.')) { reset(); draw(); } };
  addEventListener('resize', () => { if ($('tree').clientWidth !== wide) { drawTree(); trace(cur && cur.id); } });
  draw(); drawLists();
})();
