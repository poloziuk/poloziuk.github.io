/* Сторінка завдань: lab.html?task=<id>. Вивід термінала завжди йде через textContent, тож введене ніколи не стає HTML. */
(function () {
  const TASKS = window.INFRA_TASKS, TOPICS = window.INFRA_TOPICS, { solved, solve } = window.INFRA_PROGRESS;
  const { Shell } = window.InfraShell, Box = window.InfraBox.Shell;
  const $ = (id) => document.getElementById(id);
  const slots = {}; // кожне завдання пам’ятає свій термінал, доки відкрита вкладка
  const topicOf = (t) => TOPICS.find((x) => x.tasks[0] === t.id) || TOPICS.find((x) => x.tasks.includes(t.id));
  const areaOf = (t) => topicOf(t).area;
  let task = null, s = null, editing = null;

  function fresh(t) {
    const x = { log: [], hist: [], hi: 0, hint: false, open: false, done: false, checks: null };
    const w = t.world();
    x.sh = new (w.box ? Box : Shell)(w, openEditor);
    x.log.push({ note: true, text: `Це симулятор: ${w.box ? 'машина існує' : 'хмара існує'} лише в пам’яті цієї вкладки.\n${t.id.startsWith('ci-') ? 'Ти вже в локальному репозиторії. Почни з ls -a, cat і gh run view.' : t.id.startsWith('gt-') ? 'Ти вже в репозиторії. Почни з git status і git log --oneline --graph --all.' : t.id.startsWith('dk-') ? 'Docker уже працює. Почни з ls, docker ps -a і docker images.' : t.id.startsWith('ob-') ? 'Почни з команд, названих у завданні. Файл відкриває vim, далі Ctrl+S і Esc у редакторі.' : t.id.startsWith('an-') ? 'Ти на машині з Ansible. Почни з ls -R. Файл відкриває vim, далі Ctrl+S і Esc у редакторі.' : t.id.startsWith('aws-') ? 'Почни з описаного в завданні: aws ec2 describe-…, aws iam list-…' : w.box ? 'Почни з ls. Файл відкриває vim, далі Ctrl+S і Esc у редакторі.' : 'Почни з ls і terraform init або plan.'} Список команд: help` });
    return x;
  }

  // ---------- термінал ----------
  function draw(e) {
    const el = document.createElement('pre');
    if (e.prompt) { const p = document.createElement('span'); p.className = 'pr'; p.textContent = `${e.prompt} `; el.append(p, e.text); } else el.textContent = e.text;
    if (e.note) el.className = 'note';
    $('out').append(el);
    return el;
  }
  function say(text, extra) { const e = { text, ...extra }; s.log.push(e); return draw(e); }
  function submit(line) {
    const ask = !!s.sh.pending, box = !!s.sh.w.box, cmd = ask && box ? line : line.trim();
    say(cmd, { prompt: s.sh.prompt() });
    if (!cmd && !ask) { $('out').scrollTop = $('out').scrollHeight; return; }
    if (!ask) { s.hist.push(cmd); s.hi = s.hist.length; }
    if (cmd === 'clear' && !ask) { s.log = []; $('out').textContent = ''; return; }
    const out = s.sh.exec(cmd);
    if (out) say(out);
    $('prompt').textContent = s.sh.prompt();
    $('out').scrollTop = $('out').scrollHeight;
  }
  function complete(input) {
    const m = input.value.match(/^([\s\S]*?)([^\s=,']*)$/);
    if (!m[2]) return;
    const hit = s.sh.words(m[2]).filter((w) => w.startsWith(m[2]));
    if (!hit.length) return;
    let pre = hit[0];
    hit.forEach((h) => { while (!h.startsWith(pre)) pre = pre.slice(0, -1); });
    if (hit.length === 1) input.value = m[1] + pre + (/[=/]$/.test(pre) ? '' : ' ');
    else if (pre.length > m[2].length) input.value = m[1] + pre;
    else { say(hit.join('   '), { note: true }); $('out').scrollTop = $('out').scrollHeight; }
  }

  // ---------- редактор ----------
  function openEditor(job) {
    editing = job;
    $('edTitle').textContent = job.title;
    $('edText').value = job.text;
    $('editor').hidden = false;
    $('edText').focus();
    $('edText').setSelectionRange(0, 0);
  }
  function closeEditor() { editing = null; $('editor').hidden = true; $('cmd').focus(); }
  function saveEditor() {
    if (!editing) return;
    const job = editing, msg = job.save($('edText').value) || job.done;
    closeEditor();
    if (msg) say(msg);
  }

  // ---------- завдання ----------
  function render() {
    const mine = TASKS.filter((t) => areaOf(t) === areaOf(task)), areas = [...new Set(TASKS.map(areaOf))];
    $('areas').replaceChildren(...areas.map((d) => { const a = document.createElement('a'); a.textContent = d.name; a.href = `?task=${(TASKS.find((t) => areaOf(t) === d && !solved[t.id]) || TASKS.find((t) => areaOf(t) === d)).id}`; if (d === areaOf(task)) a.setAttribute('aria-current', 'true'); return a; }));
    $('tabs').replaceChildren(...mine.map((t, i) => {
      const a = document.createElement('a'), ok = slots[t.id]?.done || solved[t.id];
      a.href = `?task=${t.id}`;
      a.className = `tab${t === task ? ' on' : ''}${ok ? ' ok' : ''}`;
      a.textContent = ok ? `✔ ${i + 1}` : String(i + 1);
      a.title = t.title;
      a.setAttribute('aria-label', `${i + 1}. ${t.title}${ok ? ', розв’язано' : ''}`);
      if (t === task) a.setAttribute('aria-current', 'true');
      a.onclick = (e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); history.pushState(null, '', a.href); open(t); };
      return a;
    }));
    const topic = topicOf(task);
    $('tMeta').textContent = `${topic.area.name} · ${topic.name} · ~${task.minutes} хв`;
    $('tTitle').textContent = task.title;
    $('tText').innerHTML = task.text.map((p) => `<p>${p}</p>`).join('');
    $('bLearn').href = `learn.html?t=${topic.id}`;
    $('hint').hidden = !s.hint;
    $('hint').innerHTML = task.hint;
    $('checks').replaceChildren(...(s.checks || []).map(([ok, text]) => { const li = document.createElement('li'); li.className = ok ? 'ok' : 'no'; li.textContent = text; return li; }));
    $('sol').hidden = !(s.open || s.done);
    $('solWhy').innerHTML = task.why;
    $('solCode').textContent = task.solution;
    document.title = `${task.title}: Infra Engineer`;
  }
  function open(t) {
    if (editing) closeEditor();
    task = t;
    s = slots[t.id] = slots[t.id] || fresh(t);
    render();
    $('out').textContent = '';
    s.log.forEach(draw);
    $('out').scrollTop = $('out').scrollHeight;
    $('prompt').textContent = s.sh.prompt();
    $('cmd').value = '';
    if (!matchMedia('(max-width: 860px)').matches) $('cmd').focus();
  }
  const wanted = () => TASKS.find((t) => t.id === new URLSearchParams(location.search).get('task')) || TASKS.find((t) => !solved[t.id]) || TASKS[0];

  // ---------- події ----------
  $('bCheck').onclick = () => { s.checks = task.check(s.sh.w); if (s.checks.every((x) => x[0])) { s.done = true; if (!s.open) solve(task.id); } render(); };
  $('bHint').onclick = () => { s.hint = true; render(); };
  $('bSol').onclick = () => { s.open = true; render(); };
  $('bReset').onclick = () => { delete slots[task.id]; open(task); };
  $('edSave').onclick = saveEditor;
  $('edCancel').onclick = closeEditor;
  $('form').onsubmit = (e) => { e.preventDefault(); const v = $('cmd').value; $('cmd').value = ''; submit(v); };
  $('cmd').onkeydown = (e) => {
    if (e.key === 'ArrowUp') { e.preventDefault(); if (s.hi > 0) $('cmd').value = s.hist[--s.hi]; }
    else if (e.key === 'ArrowDown') { e.preventDefault(); s.hi = Math.min(s.hist.length, s.hi + 1); $('cmd').value = s.hist[s.hi] || ''; }
    else if (e.key === 'Tab' && !e.shiftKey && $('cmd').value) { e.preventDefault(); complete($('cmd')); }
    else if (e.key === 'c' && e.ctrlKey && s.sh.pending && !String(getSelection())) { e.preventDefault(); if (s.sh.cancel) { s.sh.cancel(); say('^C', { note: true }); $('cmd').value = ''; $('prompt').textContent = s.sh.prompt(); } else submit('no'); }
  };
  /* Відступ наступного рядка: блоки Python, YAML, bash і дужки. */
  function indent(line) { const f = editing.title.replace(/ \(.*$/, ''); if (/\.py$/.test(f)) return /[:[{(]\s*$/.test(line) ? '    ' : ''; if (/\.ya?ml$/.test(f)) return /^\s*- [\w-]+: *[^|>]*[^:|>\s]\s*$/.test(line) ? '  ' : /(:|[|>]-?)\s*$/.test(line) ? `${/^\s*- /.test(line) ? '  ' : ''}  ` : ''; return /([{[(]|\b(then|do|else|in))\s*$/.test(line) ? '  ' : ''; }
  $('edText').onkeydown = (e) => {
    const t = $('edText');
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') { e.preventDefault(); saveEditor(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeEditor(); }
    else if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); t.setRangeText(/\.py$/.test(editing.title) ? '    ' : '  ', t.selectionStart, t.selectionEnd, 'end'); }
    else if (e.key === 'Enter') { const line = t.value.slice(0, t.selectionStart).split('\n').pop(); e.preventDefault(); t.setRangeText(`\n${line.match(/^ */)[0]}${indent(line)}`, t.selectionStart, t.selectionEnd, 'end'); }
  };
  $('out').onmouseup = () => { if (!String(getSelection())) $('cmd').focus(); };
  window.onpopstate = () => open(wanted());
  open(wanted());
})();
