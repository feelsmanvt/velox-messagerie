// Recherche du centre d'aide : index local (search-index.js), sans appel au serveur.
(function () {
  var INDEX = window.AIDE_INDEX || [];
  var norm = function (s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); };
  var esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
  var prepared = INDEX.map(function (it) { return { it: it, t: norm(it.t), s: norm(it.s), k: norm(it.k), b: norm(it.b), c: norm(it.c) }; });

  function search(q) {
    var words = norm(q).split(/[^a-z0-9]+/).filter(function (w) { return w.length > 1; });
    if (!words.length) return [];
    var out = [];
    prepared.forEach(function (p) {
      var score = 0;
      for (var i = 0; i < words.length; i++) {
        var w = words[i], s = 0;
        if (p.t.indexOf(w) >= 0) s += 10;
        if (p.k.indexOf(w) >= 0) s += 6;
        if (p.s.indexOf(w) >= 0) s += 4;
        if (p.c.indexOf(w) >= 0) s += 2;
        if (p.b.indexOf(w) >= 0) s += 1;
        if (!s) return; // tous les mots doivent apparaître
        score += s;
      }
      out.push({ it: p.it, score: score });
    });
    out.sort(function (a, b) { return b.score - a.score; });
    return out.map(function (r) { return r.it; });
  }

  function highlight(text, q) {
    var words = norm(q).split(/[^a-z0-9]+/).filter(function (w) { return w.length > 1; });
    var src = String(text), n = norm(src), marks = [];
    words.forEach(function (w) { var i = n.indexOf(w); if (i >= 0) marks.push([i, i + w.length]); });
    marks.sort(function (a, b) { return a[0] - b[0]; });
    var html = '', pos = 0;
    marks.forEach(function (m) { if (m[0] < pos) return; html += esc(src.slice(pos, m[0])) + '<mark>' + esc(src.slice(m[0], m[1])) + '</mark>'; pos = m[1]; });
    return html + esc(src.slice(pos));
  }

  function row(it, q) {
    return '<a href="' + esc(it.u) + '"><span class="cat">' + esc(it.c) + '</span><b>' + highlight(it.t, q) + '</b><small>' + highlight(it.s, q) + '</small></a>';
  }

  document.querySelectorAll('form.search').forEach(function (form) {
    var input = form.querySelector('input');
    var box = form.querySelector('.results');
    var sel = -1;
    var full = document.getElementById('full-results');
    if (full) { // page de résultats : pas de liste déroulante
      var q0 = new URLSearchParams(location.search).get('q') || '';
      input.value = q0;
      var render = function () {
        var q = input.value.trim();
        var res = search(q);
        full.innerHTML = q ? (res.length ? res.map(function (it) { return row(it, q); }).join('') : '<p class="none" style="padding:14px;color:var(--muted)">Aucun résultat pour « ' + esc(q) + ' ». Essayez un autre mot (ex. : rôle, appel, thème).</p>') : '';
      };
      input.addEventListener('input', render);
      form.addEventListener('submit', function (e) { e.preventDefault(); history.replaceState(null, '', '?q=' + encodeURIComponent(input.value.trim())); render(); });
      render();
      input.focus();
      return;
    }
    var update = function () {
      var q = input.value.trim();
      sel = -1;
      if (q.length < 2) { box.hidden = true; box.innerHTML = ''; return; }
      var res = search(q).slice(0, 8);
      box.innerHTML = res.length ? res.map(function (it) { return row(it, q); }).join('') : '<div class="none">Aucun résultat. Appuyez sur Entrée pour une recherche complète.</div>';
      box.hidden = false;
    };
    input.addEventListener('input', update);
    input.addEventListener('focus', update);
    input.addEventListener('keydown', function (e) {
      var links = box.querySelectorAll('a');
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!links.length) return;
        e.preventDefault();
        sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length;
        links.forEach(function (a, i) { a.classList.toggle('sel', i === sel); });
      } else if (e.key === 'Enter' && sel >= 0 && links[sel]) {
        e.preventDefault();
        location.href = links[sel].getAttribute('href');
      } else if (e.key === 'Escape') {
        box.hidden = true;
      }
    });
    document.addEventListener('click', function (e) { if (!form.contains(e.target)) box.hidden = true; });
  });
})();
