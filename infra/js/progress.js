/* Прогрес розділу. Дані лише в localStorage цього браузера. */
(function () {
  const load = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch (e) { return {}; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* сховище вимкнене */ } };
  const solved = load('infra.solved');
  let marks = load('infra.map');
  window.INFRA_PROGRESS = {
    LEVELS: ['Ще не вчив', 'Вчу', 'Вмію'],
    solved,
    solve(id) { solved[id] = Date.now(); save('infra.solved', solved); },
    /* Власна позначка важливіша. Без неї рівень дають розв’язані завдання. */
    level(s) {
      if ([0, 1, 2].includes(marks[s.id])) return marks[s.id];
      const done = s.tasks.filter((t) => solved[t]).length;
      return !done ? 0 : done === s.tasks.length ? 2 : 1;
    },
    mark(id, n) { marks[id] = n; save('infra.map', marks); },
    reset() { marks = {}; save('infra.map', marks); },
  };
})();
