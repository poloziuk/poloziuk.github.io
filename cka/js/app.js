/* CKA Practice: інтерфейс. Вивід термінала завжди йде через textContent, тож введене ніколи не стає HTML. */
(function () {
  const TASKS = window.CKA_TASKS;
  const { Shell, CmdError } = window.KubeSim;
  const MINUTES = 120; // як на справжньому іспиті
  const LIMIT = MINUTES * 60;
  const DOMAINS = window.CKA_SKILLS;
  const $ = (id) => document.getElementById(id);
  let run = null; // { exam, started, finished, cur, tasks, slots }
  let timer = null;

  // Розв’язані завдання запам’ятовує лише цей браузер. Їх читає карта підготовки (map.html).
  function remember(id) {
    try { const d = JSON.parse(localStorage.getItem('cka.solved') || '{}'); d[id] = Date.now(); localStorage.setItem('cka.solved', JSON.stringify(d)); } catch (e) { /* сховище вимкнене */ }
  }
  function solvedBefore() { try { return JSON.parse(localStorage.getItem('cka.solved') || '{}'); } catch (e) { return {}; } }

  const slot = () => run.slots[run.cur];
  const newSlot = (t) => { const s = { log: [], hist: [], hi: 0, hint: false, solved: false, revealed: false, checks: null }; s.sh = new Shell(t.world(), openEditor); return s; };
  /* Кожен розділ важить стільки, скільки на іспиті, а завдання ділять цю вагу між собою. */
  const share = (t, tasks) => DOMAINS.find((d) => d.name === t.domain).weight * t.weight / tasks.filter((x) => x.domain === t.domain).reduce((s, x) => s + x.weight, 0);
  const score = (i) => { const t = run.tasks[i], c = t.check(run.slots[i].sh.cl); return { checks: c, pts: share(t, run.tasks) * c.filter((x) => x[0]).length / c.length }; };

  function shuffle(list) {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  /* Випадкова добірка: розділ отримує частину двох годин за своєю вагою і щонайменше одне завдання. Решта часу на перевірку. */
  function pickExam() {
    const picked = new Set();
    DOMAINS.forEach((d) => {
      let left = MINUTES * d.weight / 100;
      shuffle(TASKS.filter((t) => t.domain === d.name)).forEach((t, i) => { if (!i || t.minutes <= left) { picked.add(t); left -= t.minutes; } });
    });
    return TASKS.filter((t) => picked.has(t));
  }

  // ---------- термінал ----------
  function draw(entry) {
    const el = document.createElement('pre');
    if (entry.prompt) {
      const p = document.createElement('span');
      p.className = 'pr';
      p.textContent = entry.prompt + ' ';
      el.append(p, entry.text);
    } else el.textContent = entry.text;
    if (entry.note) el.className = 'note';
    $('out').append(el);
    $('out').scrollTop = $('out').scrollHeight;
  }
  function say(text, extra = {}) { const e = { text, ...extra }; slot().log.push(e); draw(e); }

  function submit(line) {
    const s = slot(), cmd = line.trim();
    say(cmd, { prompt: s.sh.prompt() });
    if (!cmd) return;
    s.hist.push(cmd); s.hi = s.hist.length;
    if (cmd === 'clear') { s.log = []; $('out').textContent = ''; return; }
    const out = s.sh.exec(cmd);
    if (out) say(out);
    $('prompt').textContent = s.sh.prompt();
  }

  function complete(input) {
    const m = input.value.match(/^([\s\S]*?)([^\s=,]*)$/);
    if (!m[2]) return;
    const hit = slot().sh.words().filter((w) => w.startsWith(m[2]));
    if (!hit.length) return;
    let pre = hit[0];
    hit.forEach((h) => { while (!h.startsWith(pre)) pre = pre.slice(0, -1); });
    if (hit.length === 1) input.value = m[1] + pre + (/[=/]$/.test(pre) ? '' : ' ');
    else if (pre.length > m[2].length) input.value = m[1] + pre;
    else say(hit.join('   '), { note: true });
  }

  // ---------- редактор ----------
  let editing = null;
  function openEditor(job) {
    editing = job;
    $('edTitle').textContent = job.title;
    $('edText').value = job.text;
    $('edErr').hidden = true;
    $('editor').hidden = false;
    $('edText').focus();
    $('edText').setSelectionRange(0, 0);
  }
  function closeEditor() { editing = null; $('editor').hidden = true; $('cmd').focus(); }
  function saveEditor() {
    if (!editing) return;
    try {
      const msg = editing.save($('edText').value);
      closeEditor();
      if (msg) say(msg);
    } catch (e) {
      if (!(e instanceof CmdError || e instanceof window.MiniYaml.YamlError)) throw e;
      $('edErr').textContent = e.message;
      $('edErr').hidden = false;
    }
  }

  // ---------- завдання ----------
  function renderList() {
    $('tabs').replaceChildren(...run.tasks.map((t, i) => {
      const b = document.createElement('button');
      const s = run.slots[i];
      b.type = 'button';
      b.className = 'tab' + (i === run.cur ? ' on' : '') + (s.solved ? ' ok' : '');
      b.textContent = `${s.solved ? '✔' : i + 1} · ${Math.round(share(t, run.tasks))}%`;
      b.title = t.title;
      b.setAttribute('aria-current', i === run.cur ? 'true' : 'false');
      b.onclick = () => open(i);
      return b;
    }));
  }
  function renderChecks(box, checks) {
    box.replaceChildren(...checks.map(([ok, text]) => {
      const li = document.createElement('li');
      li.className = ok ? 'ok' : 'no';
      li.textContent = text;
      return li;
    }));
  }
  // Тема карти для завдання: спершу та, де воно основне.
  const topicOf = (t) => { const fit = window.CKA_SKILLS.flatMap((d) => d.items.map((s) => [d, s])).filter(([, s]) => s.tasks.includes(t.id)); return (fit.find(([, s]) => s.tasks[0] === t.id) || fit[0])[1].id; };
  function renderTask() {
    const t = run.tasks[run.cur], s = slot();
    const free = !run.exam || run.finished;
    $('tDomain').textContent = `${t.domain} · ${Math.round(share(t, run.tasks))}% · ~${t.minutes} хв`;
    $('tTitle').textContent = t.title;
    $('tHost').textContent = `ssh ${t.host}`;
    $('tText').innerHTML = t.text.map((p) => `<p>${p}</p>`).join('');
    $('tools').hidden = !free;
    $('bLearn').href = `learn.html?t=${topicOf(t)}`;
    $('hint').hidden = !(free && s.hint);
    $('hint').innerHTML = t.hint;
    $('checks').hidden = !(free && s.checks);
    if (s.checks) renderChecks($('checks'), s.checks);
    $('sol').hidden = !(free && (s.revealed || s.solved));
    $('solWhy').innerHTML = t.why;
    $('solCode').textContent = t.solution;
  }
  function open(i) {
    if (editing) closeEditor();
    run.cur = i;
    renderList(); renderTask();
    $('out').textContent = '';
    slot().log.forEach(draw);
    $('prompt').textContent = slot().sh.prompt();
    $('cmd').value = '';
    $('cmd').focus();
  }
  function check() {
    const s = slot(), r = score(run.cur);
    s.checks = r.checks;
    if (r.checks.every((x) => x[0])) { s.solved = true; if (!s.revealed) remember(run.tasks[run.cur].id); }
    renderList(); renderTask();
  }
  function resetTask() {
    run.slots[run.cur] = newSlot(run.tasks[run.cur]);
    greet(run.cur);
    open(run.cur);
  }
  function greet(i) {
    run.slots[i].log.push({ note: true, text: `Це симулятор: кластер існує лише в пам’яті цієї вкладки.\nПочни так само, як на іспиті: ssh ${run.tasks[i].host}\nСписок команд: help` });
  }

  // ---------- час і фінал ----------
  function tick() {
    const sec = Math.floor((Date.now() - run.started) / 1000);
    const left = run.exam ? Math.max(0, LIMIT - sec) : sec;
    $('time').textContent = `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
    $('time').classList.toggle('low', run.exam && left < 300);
    if (run.exam && left === 0) finish();
  }
  function finish() {
    if (editing) closeEditor();
    clearInterval(timer);
    run.finished = true;
    let total = 0;
    $('resRows').replaceChildren(...run.tasks.map((t, i) => {
      const r = score(i);
      const s = run.slots[i];
      s.checks = r.checks;
      s.solved = r.checks.every((x) => x[0]);
      if (s.solved && !s.revealed) remember(t.id);
      total += r.pts;
      const li = document.createElement('li');
      li.className = s.solved ? 'ok' : 'no';
      li.textContent = `${t.title}: ${Math.round(r.pts)} з ${Math.round(share(t, run.tasks))}`;
      return li;
    }));
    $('resScore').textContent = `${Math.round(total)}%`;
    $('resTime').textContent = `Час: ${Math.floor((Date.now() - run.started) / 60000)} хв`;
    $('result').hidden = false;
    renderList(); renderTask();
  }
  function renderPlan() {
    const done = solvedBefore();
    $('plan').replaceChildren(...TASKS.map((t, i) => {
      const li = document.createElement('li'), b = document.createElement('b'), a = document.createElement('button'), s = document.createElement('span');
      b.textContent = `${t.weight}%`;
      a.type = 'button'; a.className = 'link'; a.textContent = (done[t.id] ? '✔ ' : '') + t.title; a.onclick = () => start(false, i);
      s.textContent = t.domain;
      li.append(b, a, s);
      return li;
    }));
  }
  function start(exam, first = 0) {
    const tasks = exam ? pickExam() : TASKS;
    run = { exam, started: Date.now(), finished: false, cur: 0, tasks, slots: tasks.map(newSlot) };
    tasks.forEach((_, i) => greet(i));
    $('intro').hidden = true;
    $('result').hidden = true;
    $('lab').hidden = false;
    $('mode').textContent = exam ? 'Іспит' : 'Тренування';
    clearInterval(timer);
    timer = setInterval(tick, 1000);
    tick();
    open(first);
    window.scrollTo(0, 0);
  }

  // Прогрес живе лише у вкладці, тож питаємо, перш ніж закрити її посеред іспиту.
  window.addEventListener('beforeunload', (e) => { if (run?.exam && !run.finished) e.preventDefault(); });

  // ---------- події ----------
  $('goTrain').onclick = () => start(false);
  $('goExam').onclick = () => start(true);
  $('goExam').textContent = `Іспит на ${MINUTES / 60} години`;
  $('bCheck').onclick = check;
  $('bHint').onclick = () => { slot().hint = true; renderTask(); };
  $('bSol').onclick = () => { slot().revealed = true; renderTask(); };
  $('bReset').onclick = resetTask;
  $('bFinish').onclick = finish;
  $('resReview').onclick = () => { $('result').hidden = true; open(run.cur); };
  $('resAgain').onclick = () => { $('result').hidden = true; $('lab').hidden = true; $('intro').hidden = false; renderPlan(); };
  $('edSave').onclick = saveEditor;
  $('edCancel').onclick = closeEditor;
  $('form').onsubmit = (e) => { e.preventDefault(); const v = $('cmd').value; $('cmd').value = ''; submit(v); };
  $('cmd').onkeydown = (e) => {
    const s = slot();
    if (e.key === 'ArrowUp') { e.preventDefault(); if (s.hi > 0) $('cmd').value = s.hist[--s.hi]; }
    else if (e.key === 'ArrowDown') { e.preventDefault(); s.hi = Math.min(s.hist.length, s.hi + 1); $('cmd').value = s.hist[s.hi] || ''; }
    else if (e.key === 'Tab' && !e.shiftKey && $('cmd').value) { e.preventDefault(); complete($('cmd')); }
  };
  $('edText').onkeydown = (e) => {
    const t = $('edText');
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') { e.preventDefault(); saveEditor(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeEditor(); }
    else if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); t.setRangeText('  ', t.selectionStart, t.selectionEnd, 'end'); }
    else if (e.key === 'Enter') {
      const line = t.value.slice(0, t.selectionStart).split('\n').pop();
      e.preventDefault();
      t.setRangeText('\n' + line.match(/^ */)[0], t.selectionStart, t.selectionEnd, 'end');
    }
  };
  renderPlan();
  const wanted = TASKS.findIndex((t) => t.id === new URLSearchParams(location.search).get('task'));
  if (wanted >= 0) start(false, wanted);
  $('out').onmouseup = () => { if (!String(getSelection())) $('cmd').focus(); };
})();
