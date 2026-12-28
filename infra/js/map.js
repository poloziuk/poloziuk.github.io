/* Карта розділу: десять напрямів, позначки й порада, що робити далі. */
(function () {
  const $ = (id) => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const AREAS = window.INFRA_AREAS, ALL = window.INFRA_TOPICS, TASKS = window.INFRA_TASKS;
  const { LEVELS, solved, level, mark, reset } = window.INFRA_PROGRESS;
  const by = (id) => ALL.find((s) => s.id === id);
  const ready = (s) => s.tasks.length > 0; // теми з конспектом і завданнями
  const progress = (d) => d.items.reduce((a, s) => a + level(s), 0) / (d.items.length * 2);
  const total = () => Math.round((100 * AREAS.reduce((a, d) => a + progress(d), 0)) / AREAS.length);
  const suggestion = () => { const open = ALL.filter((s) => level(s) < 2); return open.find((s) => ready(s) && (!s.after || level(by(s.after)) > 0)) || open.find((s) => s.site.length) || open[0]; };
  let cur = suggestion() || ALL[0];

  function el(name, attrs, text) {
    const e = document.createElementNS(NS, name);
    Object.entries(attrs || {}).forEach(([k, v]) => e.setAttribute(k, v));
    if (text !== undefined) e.textContent = text;
    return e;
  }
  const at = (angle, r) => [Math.cos(angle) * r, Math.sin(angle) * r];
  (function layout() {
    const gap = 0.9, step = (Math.PI * 2) / (ALL.length + gap * AREAS.length);
    let a = -Math.PI / 2 - (AREAS[0].items.length / 2) * step;
    AREAS.forEach((d) => {
      d.items.forEach((s, i) => { s.pos = at(a + step * (i + 0.5), i % 2 ? 300 : 232); });
      d.hub = a + (step * d.items.length) / 2;
      a += step * (d.items.length + gap);
    });
    /* Малі напрями поруч тиснуть один на одного: розсуваємо кружки, доки між ними не буде місця. */
    const near = Math.min(0.5, (Math.PI * 2) / AREAS.length - 0.01);
    for (let k = 0; k < 200; k++) AREAS.forEach((d, i) => { const n = AREAS[(i + 1) % AREAS.length], lack = near - (n.hub + (i + 1 === AREAS.length ? Math.PI * 2 : 0) - d.hub); if (lack > 0) { d.hub -= lack / 2; n.hub += lack / 2; } });
    AREAS.forEach((d) => { d.pos = at(d.hub, 138); });
  })();

  function drawTree() {
    const lines = [], dots = [];
    AREAS.forEach((d) => {
      lines.push(el('line', { class: 'edge', x1: 0, y1: 0, x2: d.pos[0], y2: d.pos[1] }));
      d.items.forEach((s) => {
        lines.push(el('line', { class: `edge${level(s) === 2 ? ' on' : ''}`, x1: d.pos[0], y1: d.pos[1], x2: s.pos[0], y2: s.pos[1] }));
        const g = el('g', { class: `dot l${level(s)}${s === cur ? ' on' : ''}${ready(s) || s.site.length ? '' : ' later'}`, transform: `translate(${s.pos[0].toFixed(1)} ${s.pos[1].toFixed(1)})`, tabindex: 0, role: 'button', 'aria-label': `${d.name}. ${s.name}: ${LEVELS[level(s)]}`, 'data-id': s.id });
        g.append(el('title', {}, s.name), el('circle', { r: 16 }), el('text', {}, s.n));
        dots.push(g);
      });
      dots.push(el('circle', { class: 'hub', cx: d.pos[0], cy: d.pos[1], r: 31 }), el('text', { class: 'hub-w', x: d.pos[0], y: d.pos[1] }, d.short));
    });
    $('tree').replaceChildren(...lines, ...dots, el('circle', { class: 'core', r: 50 }), el('text', { class: 'core-n', y: 5 }, `${total()}%`), el('text', { class: 'core-t', y: 24 }, 'готовність'));
  }

  function h(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function link(href, text, out) { const a = h('a', '', text); a.href = href; if (out) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } return a; }
  function jump(s, text) { const b = h('button', 'link', text); b.type = 'button'; b.dataset.id = s.id; return b; }
  function drawSide() {
    const s = cur, lv = level(s), box = [h('div', 'meta', `${s.n} · ${s.area.name}`), h('h2', '', s.name), h('p', '', s.know), h('pre', '', s.cmd)];
    if (s.after) { const p = h('p'); p.append('Спершу варто: ', jump(by(s.after), by(s.after).name)); box.push(p); }
    if (ready(s)) { const a = link(`learn.html?t=${s.id}`, 'Відкрити конспект →'); a.className = 'btn btn-primary'; box.push(a); }
    const links = h('div', 'side-links');
    if (!ready(s)) links.append(h('span', 'meta', s.site.length ? 'Потренуватися можна в іншому розділі сайту:' : 'Конспекту й завдань ще немає. Поки що почни з документації.'));
    s.tasks.forEach((id) => links.append(link(`lab.html?task=${id}`, `${solved[id] ? '✔' : '▶'} Завдання: ${TASKS.find((t) => t.id === id).title}`)));
    s.site.forEach(([href, name]) => links.append(link(href, `▶ ${name}`)));
    links.append(link(s.doc, 'Документація ↗', true));
    const lev = h('div', 'levels');
    LEVELS.forEach((name, i) => { const b = h('button', 'btn', name); b.type = 'button'; b.dataset.level = i; b.setAttribute('aria-pressed', String(i === lv)); lev.append(b); });
    const nx = suggestion(), div = h('div', 'next');
    if (nx && nx !== s) div.append('Далі раджу: ', jump(nx, `${nx.n}. ${nx.name} →`)); else div.append(nx ? 'З цієї теми раджу почати зараз.' : 'Усі теми позначено як «Вмію».');
    $('side').replaceChildren(...box, links, lev, div);
  }
  function taskList(d) {
    const ol = h('ol', 'tasks');
    ol.append(...TASKS.filter((t) => d.items.some((s) => s.tasks.includes(t.id))).map((t) => { const li = h('li', solved[t.id] ? 'ok' : ''); li.append(link(`lab.html?task=${t.id}`, t.title), h('span', '', solved[t.id] ? '✔ розв’язано' : `~${t.minutes} хв`)); return li; }));
    return ol;
  }
  function drawLists() {
    $('count').textContent = `розв’язано ${TASKS.filter((t) => solved[t.id]).length} з ${TASKS.length}`;
    $('tasks').replaceChildren(...AREAS.filter((d) => d.items.some(ready)).flatMap((d) => [h('h3', '', d.name), taskList(d)]));
    $('domains').replaceChildren(...AREAS.map((d) => {
      const box = h('div', 'domain'), t = h('h3', '', d.name), bar = h('progress'), ul = h('ul');
      t.append(h('span', '', d.items.every(ready) ? 'готово' : d.id === 'k8s' ? 'у CKA' : 'згодом'));
      bar.max = 1; bar.value = progress(d); bar.setAttribute('aria-label', `Прогрес: ${d.name}`);
      d.items.forEach((s) => { const li = h('li', `l${level(s)}`), b = jump(s, ''); b.append(h('i', '', level(s) === 2 ? '✔' : String(s.n)), h('span', '', s.name)); li.append(b); ul.append(li); });
      box.append(t, bar, ul);
      return box;
    }));
  }
  const draw = () => { drawTree(); drawSide(); drawLists(); };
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
    else { const n = Number(b.dataset.level); mark(cur.id, n); draw(); $('side').querySelector(`[data-level="${n}"]`).focus(); }
  };
  $('reset').onclick = () => { if (confirm('Прибрати всі твої позначки? Розв’язані завдання залишаться.')) { reset(); draw(); } };
  draw();
})();
