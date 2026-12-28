/* Спільний прогрес для карти й конспектів. Дані лише в localStorage цього браузера. */
(function () {
  const load = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch (e) { return {}; } };
  let marks = load('cka.map');
  const solved = load('cka.solved');
  const save = () => { try { localStorage.setItem('cka.map', JSON.stringify(marks)); } catch (e) { /* сховище вимкнене */ } };

  window.CKA_PROGRESS = {
    LEVELS: ['Ще не вчив', 'Вчу', 'Вмію'],
    solved,
    /* Власна позначка важливіша. Без неї рівень дають розв’язані завдання. */
    level(s) {
      if ([0, 1, 2].includes(marks[s.id])) return marks[s.id];
      const done = s.tasks.filter((t) => solved[t]).length;
      return !done ? 0 : done === s.tasks.length ? 2 : 1;
    },
    mark(id, n) { marks[id] = n; save(); },
    reset() { marks = {}; save(); },
  };
})();
