// Affichage en jeu de l'application PC : liste des personnes de l'appel. Texte seulement.
(function () {
  var list = document.getElementById('list');
  var timer;
  window.veloxOverlay = function (s) {
    list.className = s.right ? 'right' : '';
    list.style.setProperty('--s', (Number(s.size) || 34) + 'px');
    list.replaceChildren.apply(list, s.people.map(function (p) {
      var row = document.createElement('div');
      row.className = 'p' + (p.on ? ' on' : '');
      var a = document.createElement('span');
      a.className = 'a';
      a.style.background = 'hsl(' + (Number(p.hue) || 0) + ' 55% 42%)';
      if (/^https:\/\//.test(p.avatar || '')) {
        var i = document.createElement('img');
        i.alt = '';
        i.src = p.avatar;
        a.appendChild(i);
      } else a.textContent = String(p.name || '').slice(0, 2).toUpperCase();
      var n = document.createElement('span');
      n.className = 'n' + (p.muted ? ' m' : '');
      n.textContent = p.name;
      row.append(a, n);
      return row;
    }));
    // Plus de nouvelles de Zouplin : rien ne reste affiché par-dessus le jeu.
    clearTimeout(timer);
    timer = setTimeout(function () { list.replaceChildren(); }, 8000);
  };
})();
