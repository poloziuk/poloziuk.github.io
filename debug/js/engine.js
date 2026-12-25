/* Debug Challenge — рушій: термінал, знахідки, діагноз, метрики, фінал. */
(function () {
  const params = new URLSearchParams(location.search);
  const SC = window.SCENARIOS[params.get('s')] || window.SCENARIOS['502-friday'];
  const $ = (id) => document.getElementById(id);

  let state, startedAt, timerId, tickId, clockBase;
  let game;

  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // {r}..{/} {y} {g} {c} {d} {b} → span
  const promptText = () => (typeof SC.prompt === 'function' ? SC.prompt(state) : SC.prompt);
  const fmt = (t) => esc(t).replace(/\{([rygcdb])\}/g, '<span class="t-$1">').replace(/\{\/\}/g, '</span>');

  function reset() {
    state = SC.initialState();
    game = { cmds: 0, hints: 0, wrong: 0, clues: new Set(), diagnosed: false, finished: false, history: [], hIdx: 0, series: seedSeries() };
    $('termOut').innerHTML = '';
    $('cmdCount').textContent = '0';
    $('timer').textContent = '00:00';
    $('diagFeedback').hidden = true;
    renderClues();
    renderDiagnosis();
    renderHints();
    refresh();
    $('terminal').classList.add('fresh');
    $('prompt').textContent = promptText();
    print([
      `{d}${SC.intro.connected}{/}`,
      '',
      '{b}Це симулятор термінала: друкуй команди самостійно і натискай Enter.{/}',
      `  Наприклад: ${SC.intro.examples.map((x) => `{c}${x}{/}`).join('   ·   ')}`,
      '  Набери {c}help{/}, щоб побачити все, що підтримує симулятор.',
      '  {d}Tab: автодоповнення, ↑/↓: попередні команди.{/}',
    ].join('\n'));
  }

  // ---------- термінал ----------

  function print(text, cls) {
    const out = $('termOut');
    const el = document.createElement('pre');
    if (cls) el.className = cls;
    el.innerHTML = fmt(text);
    out.appendChild(el);
    out.scrollTop = out.scrollHeight;
  }

  function echo(cmd) {
    print(`{g}${promptText()}{/} ${cmd}`, 'echo');
  }

  /* Фільтри після «|» для сценаріїв, які це дозволяють (SC.pipes). Кольорова розмітка на пошук не впливає. */
  function applyPipes(text, segs) {
    const bare = (l) => l.replace(/\{[rygcdb/]\}/g, '');
    let lines = text.split('\n');
    for (const seg of segs) {
      const [cmd, ...a] = seg.split(/\s+/);
      const n = Number((seg.match(/-n?\s*(\d+)/) || [])[1] || 10);
      if (cmd === 'head') lines = lines.slice(0, n);
      else if (cmd === 'tail') lines = lines.slice(-n);
      else if (cmd === 'wc') lines = [String(lines.length)];
      else if (cmd === 'less' || cmd === 'more' || cmd === 'cat') continue;
      else if (cmd === 'sort') {
        const size = (l) => { const m = bare(l).trim().match(/^([\d.]+)([KMGT]?)/); return m ? Number(m[1]) * { '': 1, K: 1e3, M: 1e6, G: 1e9, T: 1e12 }[m[2]] : -1; };
        lines = [...lines].sort((x, y) => (a.join('').includes('h') || a.join('').includes('n') ? size(x) - size(y) : bare(x).localeCompare(bare(y))));
        if (/r/.test(a.join(''))) lines.reverse();
      } else if (cmd === 'grep') {
        const flags = a.filter((x) => x.startsWith('-')).join(''), pat = (a.find((x) => !x.startsWith('-')) || '').replace(/^["']|["']$/g, '');
        const has = (l) => pat.split(/\\?\|/).some((p) => (flags.includes('i') ? bare(l).toLowerCase().includes(p.toLowerCase()) : bare(l).includes(p)));
        lines = lines.filter((l) => has(l) !== flags.includes('v'));
      } else return `{r}${cmd}: у симуляторі після | працюють grep, head, tail, sort, wc{/}`;
    }
    return lines.join('\n');
  }

  function exec(raw) {
    const cmd = raw.trim();
    echo(cmd);
    if (!cmd) return;
    game.history.push(cmd);
    game.hIdx = game.history.length;
    game.cmds++;
    $('cmdCount').textContent = game.cmds;
    $('terminal').classList.remove('fresh');

    if (cmd === 'clear' || cmd === 'cls') { $('termOut').innerHTML = ''; return; }
    if (cmd === 'help' || cmd === 'kubectl help' || cmd === '?') { print(SC.help); return; }
    if (cmd === 'history') { print(game.history.map((h, i) => `  ${String(i + 1).padStart(3)}  ${h}`).join('\n')); return; }
    if (cmd === 'hint') { showHint(); return; }
    const wasBroken = SC.isBroken(state);
    const [first, ...segs] = SC.pipes ? cmd.split(/\s+\|\s+/) : [cmd];
    const res = SC.run(first, state);
    if (!res) {
      if (/^(whoami)$/.test(cmd)) print('oncall');
      else if (/^(ls|pwd|cd)\b/.test(cmd)) print(`{d}${SC.intro.noFiles}{/}`);
      else if (/^(ssh|sudo)\b/.test(cmd)) print(`{d}${SC.intro.noSsh}{/}`);
      else if (/^(rm|shutdown|reboot)\b/.test(cmd)) print('{y}Гарна спроба 🙂{/}');
      else print(`{r}${(cmd.split(' ')[0])}: command not found{/}`);
      return;
    }
    const text = segs.length ? applyPipes(res.out, segs) : res.out;
    if (text) print(text);
    $('prompt').textContent = promptText();
    if (res.clue) addClue(res.clue);
    if (res.changed) {
      refresh();
      if (wasBroken && !SC.isBroken(state)) {
        print(`{g}✔ ${SC.messages.fixed}{/}`);
        if (!game.diagnosed) print('{d}Тепер зафіксуй першопричину в панелі праворуч.{/}');
      } else if (!wasBroken && SC.isBroken(state)) {
        print(`{r}✘ ${SC.messages.broken}{/}`);
      }
      checkFinish();
    }
  }

  function complete(input) {
    const val = input.value;
    const parts = val.split(' ');
    const last = parts.pop();
    if (!last) return;
    const words = [...new Set(SC.completions(state))];
    const matches = words.filter((w) => w.startsWith(last));
    if (matches.length === 1) {
      input.value = [...parts, matches[0]].join(' ') + ' ';
    } else if (matches.length > 1) {
      let pre = matches[0];
      for (const m of matches) while (!m.startsWith(pre)) pre = pre.slice(0, -1);
      if (pre.length > last.length) input.value = [...parts, pre].join(' ');
      else { echo(val); print(matches.join('   ')); }
    }
  }

  function bindTerminal() {
    const input = $('termInput');
    $('termForm').addEventListener('submit', (e) => {
      e.preventDefault();
      exec(input.value);
      input.value = '';
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (game.hIdx > 0) input.value = game.history[--game.hIdx];
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (game.hIdx < game.history.length - 1) input.value = game.history[++game.hIdx];
        else { game.hIdx = game.history.length; input.value = ''; }
      } else if (e.key === 'Tab') {
        e.preventDefault();
        complete(input);
      } else if (e.key === 'l' && e.ctrlKey) {
        e.preventDefault();
        $('termOut').innerHTML = '';
      }
    });
    $('terminal').addEventListener('mouseup', () => {
      if (!window.getSelection().toString()) input.focus();
    });
  }

  function suggest(cmd) {
    const input = $('termInput');
    input.value = cmd;
    input.focus();
    input.setSelectionRange(cmd.length, cmd.length);
    if (window.matchMedia('(max-width: 900px)').matches) $('terminal').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---------- знахідки, підказки, діагноз ----------

  function addClue(id) {
    if (!SC.clues[id] || game.clues.has(id)) return;
    game.clues.add(id);
    renderClues(id);
  }

  function renderClues(fresh) {
    const ul = $('clues');
    const key = SC.keyClues;
    $('clueCount').textContent = `· ${key.filter((k) => game.clues.has(k)).length}/${key.length} ключових`;
    if (!game.clues.size) {
      ul.innerHTML = '<li class="empty">Поки що нічого. Досліджуй систему, і важливі факти з’являтимуться тут.</li>';
      return;
    }
    ul.innerHTML = [...game.clues].map((id) => `<li class="${id === fresh ? 'fresh' : ''} ${key.includes(id) ? 'key' : ''}">${SC.clues[id]}</li>`).join('');
  }

  function renderHints() {
    const left = SC.hints.length - game.hints;
    $('hintLeft').textContent = left ? `(${left})` : '';
    $('hintBtn').disabled = !left;
  }

  function showHint() {
    if (game.hints >= SC.hints.length) { print('{d}Підказок більше немає. Ти впораєшся!{/}'); return; }
    const h = SC.hints[game.hints++];
    const el = document.createElement('div');
    el.className = 'hint';
    el.innerHTML = `<b>Підказка ${game.hints}/${SC.hints.length}.</b> ${h}`;
    $('termOut').appendChild(el);
    $('termOut').scrollTop = $('termOut').scrollHeight;
    renderHints();
  }

  function renderDiagnosis() {
    const d = SC.diagnosis;
    $('diagQuestion').textContent = d.question;
    const form = $('diagForm');
    form.innerHTML = d.options.map((o) => `
      <label class="opt"><input type="radio" name="dx" value="${o.id}"><span>${o.text}</span></label>`).join('') +
      '<button class="btn btn-primary" type="submit">Зафіксувати діагноз</button>';
    form.onsubmit = (e) => {
      e.preventDefault();
      const v = new FormData(form).get('dx');
      if (!v) return;
      const fb = $('diagFeedback');
      fb.hidden = false;
      const opt = d.options.find((o) => o.id === v);
      const lbl = form.querySelector(`input[value="${v}"]`).closest('.opt');
      if (v === d.correct) {
        game.diagnosed = true;
        fb.className = 'diag-feedback ok';
        fb.innerHTML = SC.isBroken(state)
          ? '<b>Так, це першопричина.</b> Тепер полагодь систему в терміналі.'
          : '<b>Так, це першопричина.</b>';
        form.querySelectorAll('input, button').forEach((x) => (x.disabled = true));
        lbl.classList.add('right');
        refresh();
        checkFinish();
      } else {
        game.wrong++;
        fb.className = 'diag-feedback bad';
        fb.innerHTML = `<b>Не зовсім.</b> ${opt.why}`;
        lbl.classList.add('wrong');
        lbl.querySelector('input').disabled = true;
        lbl.querySelector('input').checked = false;
      }
    };
  }

  // ---------- схема, метрики, статус ----------

  function renderArch() {
    const st = SC.nodeStatus(state);
    $('arch').innerHTML = SC.architecture.map((n, i) => {
      const [cls, txt] = st[n.id];
      return `${i ? '<div class="arrow" aria-hidden="true"></div>' : ''}
        <button type="button" class="node ${cls}" data-cmd="${esc(n.cmd)}" title="${esc(n.cmd)}">
          <span class="node-dot"></span>
          <span class="node-label">${n.label}</span>
          <span class="node-sub">${n.sub}</span>
          <span class="node-badge">${txt}</span>
        </button>`;
    }).join('');
    $('arch').querySelectorAll('.node').forEach((b) => b.addEventListener('click', () => suggest(b.dataset.cmd)));
  }

  function seedSeries() {
    return Array.from({ length: 30 }, (_, i) => SC.chart.seed(i));
  }

  function renderChart() {
    const svg = $('chart');
    const s = game.series;
    const W = 300, H = 110, pad = 6;
    const x = (i) => (i / (s.length - 1)) * W;
    const y = (v) => H - pad - (v / 100) * (H - pad * 2);
    const line = s.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const deployIdx = SC.chart.marker - (game.shift || 0);
    svg.innerHTML = `
      <line class="grid" x1="0" x2="${W}" y1="${y(50)}" y2="${y(50)}"/>
      <line class="grid" x1="0" x2="${W}" y1="${y(100)}" y2="${y(100)}"/>
      ${deployIdx >= 0 ? `<line class="deploy" x1="${x(deployIdx)}" x2="${x(deployIdx)}" y1="0" y2="${H}"/>` : ''}
      <polygon class="area ${SC.isBroken(state) ? 'bad' : 'ok'}" points="0,${H} ${line} ${W},${H}"/>
      <polyline class="line ${SC.isBroken(state) ? 'bad' : 'ok'}" points="${line}"/>`;
    const last = s[s.length - 1];
    $('errRate').innerHTML = `<b class="${last > SC.chart.limit ? 't-r' : 't-g'}">${last.toFixed(1)}%</b>`;
  }

  function tick() {
    // нова точка кожні 3 секунди реального часу (стискаємо час)
    game.series.push(SC.chart.next(state, game.series[game.series.length - 1]));
    game.series.shift();
    game.shift = (game.shift || 0) + 1;
    renderChart();
  }

  function refresh() {
    renderArch();
    renderChart();
    const broken = SC.isBroken(state);
    $('alertCard').classList.toggle('resolved', !broken);
    $('alertState').textContent = broken ? 'FIRING' : 'RESOLVED';
    $('chkFix').textContent = broken ? '○' : '✔';
    $('chkFix').classList.toggle('done', !broken);
    $('chkDiag').textContent = game.diagnosed ? '✔' : '○';
    $('chkDiag').classList.toggle('done', game.diagnosed);
  }

  function updateClock() {
    const sec = Math.floor((Date.now() - startedAt) / 1000);
    $('timer').textContent = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
    const t = new Date(clockBase + sec * 1000);
    $('simClock').textContent = t.toTimeString().slice(0, 8);
  }

  // ---------- фінал ----------

  function checkFinish() {
    if (game.finished || !game.diagnosed || SC.isBroken(state)) return;
    game.finished = true;
    clearInterval(timerId);
    setTimeout(showFinish, 700);
  }

  function showFinish() {
    const sec = Math.floor((Date.now() - startedAt) / 1000);
    const pm = SC.postmortem(state);
    let pts = 1000 - game.hints * 150 - game.wrong * 100 - Math.max(0, sec - 300);
    pts -= (SC.penalty?.[state.fixKind] || 0) + (state.extraPenalty || 0);
    pts = Math.max(100, pts);
    const stars = pts >= 850 ? 3 : pts >= 550 ? 2 : 1;
    const keyFound = SC.keyClues.filter((k) => game.clues.has(k)).length;
    $('score').innerHTML = `
      <div class="stars" aria-label="${stars} з 3">${'★'.repeat(stars)}<span>${'★'.repeat(3 - stars)}</span></div>
      <div class="score-grid">
        <div><b>${pts}</b><span>балів</span></div>
        <div><b>${$('timer').textContent}</b><span>час</span></div>
        <div><b>${game.cmds}</b><span>команд</span></div>
        <div><b>${game.hints}</b><span>підказок</span></div>
        <div><b>${keyFound}/${SC.keyClues.length}</b><span>ключових знахідок</span></div>
      </div>`;
    $('postmortem').innerHTML = `
      <h2>Що сталося</h2><p>${pm.what}</p>
      <h2>Як ти полагодив</h2><p>${pm.fix}</p>
      <h2>Чому моніторинг не допоміг</h2><p>${pm.why}</p>
      <h2>Як не допустити знову</h2><ul>${pm.prevent.map((p) => `<li>${p}</li>`).join('')}</ul>`;
    $('finish').hidden = false;
  }

  // ---------- старт ----------

  function start() {
    $('briefing').hidden = true;
    startedAt = Date.now();
    clockBase = new Date(SC.clockStart).getTime();
    clearInterval(timerId); clearInterval(tickId);
    timerId = setInterval(updateClock, 1000);
    tickId = setInterval(tick, 3000);
    updateClock();
    $('termInput').focus();
  }

  function init() {
    document.title = `${SC.title} · Debug Challenge`;
    $('scenarioTitle').textContent = SC.title;
    $('chartTitle').textContent = SC.chart.title;
    $('chart').setAttribute('aria-label', `Графік: ${SC.chart.title}`);
    $('chartLegend').textContent = SC.chart.legend;
    $('termTitle').textContent = SC.termTitle;
    $('termInput').placeholder = `впиши команду, напр. ${SC.intro.examples[0]}, або help`;
    $('howExamples').innerHTML = SC.intro.examples.map((x) => `<code>${esc(x)}</code>`).join(', ');
    $('fixLabel').textContent = SC.messages.goal;
    $('alertTitle').textContent = SC.briefing.alert;
    $('alertSource').textContent = SC.briefing.source;
    $('briefAlert').textContent = SC.briefing.alert;
    $('briefTitle').textContent = SC.title;
    $('briefTags').innerHTML = [SC.difficulty, ...SC.tags].map((t, i) => `<span class="tag ${i ? '' : 'tag-level'}">${t}</span>`).join('');
    $('briefStory').innerHTML = SC.briefing.story.map((p) => `<p>${p}</p>`).join('');
    bindTerminal();
    $('startBtn').addEventListener('click', start);
    $('hintBtn').addEventListener('click', showHint);
    $('closeFinish').addEventListener('click', () => { $('finish').hidden = true; });
    $('restartBtn').addEventListener('click', () => { $('finish').hidden = true; reset(); start(); });
    reset();
    $('startBtn').focus();
  }

  init();
})();
