/* Конспект однієї теми: learn.html?t=<id>. Без id показує зміст. Розмітку описано в lessons.js, увесь текст іде через textContent. */
(function () {
  const $ = (id) => document.getElementById(id);
  const { LEVELS, solved, level, mark } = window.INFRA_PROGRESS;
  const ALL = window.INFRA_TOPICS.filter((s) => window.INFRA_LESSONS[s.id]);
  const DOCS = 'https://developer.hashicorp.com/terraform/';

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
    document.title = `${s.name}: конспект Infra Engineer`;
    $('crumb').textContent = 'Конспект';
    const sections = render(window.INFRA_LESSONS[s.id]);
    sections[0].classList.add('short');

    const practice = h('section', 'practice', h('h2', '', 'Потренуйся'));
    s.tasks.forEach((id) => practice.append(h('p', '', link(`lab.html?task=${id}`, `${solved[id] ? '✔' : '▶'} ${window.INFRA_TASKS.find((t) => t.id === id).title}`))));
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
      h('header', 'learn-head', h('div', 'meta', `${i + 1} з ${ALL.length} · ${s.area.name}`), h('h1', '', s.name), ...(before ? [h('p', 'before', 'Спершу варто: ', link(`?t=${before.id}`, before.name))] : [])),
      toc, ...sections, h('section', 'done', h('h2', '', 'Як тобі ця тема?'), levels), turn,
    );
  }

  function contents() {
    const boxes = window.INFRA_AREAS.filter((d) => d.items.some((x) => ALL.includes(x))).map((d) => {
      const ul = h('ul');
      d.items.filter((x) => ALL.includes(x)).forEach((x) => ul.append(h('li', `l${level(x)}`, h('i', '', level(x) === 2 ? '✔' : String(x.n)), link(`?t=${x.id}`, x.name))));
      return h('div', 'domain', h('h3', '', d.name), ul);
    });
    $('page').replaceChildren(h('header', 'learn-head', h('h1', '', 'Конспекти'), h('p', 'lead', 'Головне з теми, розбір із прикладами, типові пастки й питання для самоперевірки. Поки що готовий Terraform, інші напрями з’являтимуться тут.')), ...boxes);
  }

  const s = ALL.find((x) => x.id === new URLSearchParams(location.search).get('t'));
  if (s) topic(s); else contents();
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
})();
