/* Конспект однієї теми: learn.html?t=<id>. Без id показує зміст. Розмітку описано в lessons.js, увесь текст іде через textContent. */
(function () {
  const $ = (id) => document.getElementById(id);
  const { LEVELS, solved, level, mark } = window.CKA_PROGRESS;
  const ALL = window.CKA_SKILLS.flatMap((d) => d.items.map((s) => ({ ...s, domain: d })));
  const DOCS = 'https://kubernetes.io/docs/';

  function h(tag, cls, ...kids) { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids); return e; }
  function link(href, text, out) { const a = h('a', '', text); a.href = href; if (out) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } return a; }
  const inline = (text) => text.split(/(~[^~]+~|\*\*[^*]+\*\*)/).filter(Boolean).map((p) => (/^~.+~$/.test(p) ? h('code', '', p.slice(1, -1)) : /^\*\*.+\*\*$/.test(p) ? h('strong', '', p.slice(2, -2)) : p));

  function render(source) {
    const out = [];
    let box = null, list = null, quiz = null;
    const lines = source.trim().split('\n');
    const put = (e) => { list = null; box.append(e); };
    const item = (tag, li) => { if (list?.localName !== tag) { put(h(tag)); list = box.lastElementChild; } list.append(li); };
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i], rest = l.slice(2);
      if (l === '~~~') {
        const code = [];
        while (lines[++i] !== '~~~' && i < lines.length) code.push(lines[i]);
        const pre = h('pre', '', code.join('\n'));
        pre.tabIndex = 0;
        put(pre);
      } else if (l.startsWith('# ')) { box = h('section', '', h('h2', '', rest)); box.id = `s${out.length + 1}`; list = null; out.push(box); }
      else if (l.startsWith('## ')) put(h('h3', '', ...inline(l.slice(3))));
      else if (l.startsWith('- ')) item('ul', h('li', '', ...inline(rest)));
      else if (/^\d+\. /.test(l)) item('ol', h('li', '', ...inline(l.replace(/^\d+\. /, ''))));
      else if (l.startsWith('+ ')) { const [name, path] = rest.split(' | '); item('ul', h('li', '', link(/^https:/.test(path) ? path : DOCS + path, `${name} ↗`, true))); }
      else if (l.startsWith('? ')) { quiz = h('details', '', h('summary', '', ...inline(rest))); put(quiz); }
      else if (l.startsWith('= ')) quiz.append(h('p', '', ...inline(rest)));
      else if (l) put(h('p', '', ...inline(l)));
    }
    return out;
  }

  function topic(s) {
    const i = ALL.indexOf(s);
    document.title = `${s.name}: конспект CKA`;
    $('crumb').textContent = 'Конспект';
    const sections = render(window.CKA_LESSONS[s.id]);
    sections[0].classList.add('short');

    const practice = h('section', 'practice', h('h2', '', 'Потренуйся'));
    s.tasks.forEach((id) => practice.append(h('p', '', link(`./?task=${id}`, `${solved[id] ? '✔' : '▶'} ${window.CKA_TASKS.find((t) => t.id === id).title}`))));
    if (!s.tasks.length) practice.append(h('p', '', 'Завдання в симуляторі для цієї теми ще немає. Пройди вправи з розділу «Спробуй» у справжньому кластері, наприклад kind або minikube.'));
    sections.splice(sections.length - 1, 0, practice);
    practice.id = 'practice';

    const levels = h('div', 'levels');
    const drawLevels = () => levels.replaceChildren(...LEVELS.map((name, n) => { const b = h('button', 'btn', name); b.type = 'button'; b.setAttribute('aria-pressed', String(n === level(s))); b.onclick = () => { mark(s.id, n); drawLevels(); levels.children[n].focus(); }; return b; }));
    drawLevels();

    const toc = h('nav', 'toc', ...sections.map((x) => link(`#${x.id}`, x.firstChild.textContent)));
    toc.setAttribute('aria-label', 'Розділи конспекту');
    const turn = h('nav', 'turn');
    turn.setAttribute('aria-label', 'Сусідні теми');
    turn.append(ALL[i - 1] ? link(`?t=${ALL[i - 1].id}`, `← ${ALL[i - 1].name}`) : h('span'), ALL[i + 1] ? link(`?t=${ALL[i + 1].id}`, `${ALL[i + 1].name} →`) : h('span'));

    const before = ALL.find((x) => x.id === s.after);
    $('page').replaceChildren(
      h('header', 'learn-head', h('div', 'meta', `${i + 1} з ${ALL.length} · ${s.domain.name} · ${s.domain.weight}% іспиту`), h('h1', '', s.name), ...(before ? [h('p', 'before', 'Спершу варто: ', link(`?t=${before.id}`, before.name))] : [])),
      toc, ...sections, h('section', 'done', h('h2', '', 'Як тобі ця тема?'), levels), turn,
    );
  }

  function contents() {
    const box = h('div', 'domains');
    window.CKA_SKILLS.forEach((d) => {
      const ul = h('ul');
      d.items.forEach((s) => { const n = ALL.findIndex((x) => x.id === s.id) + 1; ul.append(h('li', `l${level(s)}`, h('i', '', level(s) === 2 ? '✔' : String(n)), link(`?t=${s.id}`, s.name))); });
      box.append(h('div', 'domain', h('h3', '', d.name, h('span', '', `${d.weight}%`)), ul));
    });
    $('page').replaceChildren(h('header', 'learn-head', h('h1', '', 'Конспекти'), h('p', 'lead', 'По одній сторінці на кожну тему програми CKA: головне, розбір із прикладами, типові пастки й питання для самоперевірки.')), box, ...render(window.CKA_EXAM));
  }

  const s = ALL.find((x) => x.id === new URLSearchParams(location.search).get('t'));
  if (s && window.CKA_LESSONS[s.id]) topic(s); else contents();
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
})();
