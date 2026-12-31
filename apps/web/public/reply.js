// Carte d'un message au-dessus du jeu (application PC). Texte seulement ; la réponse part de la fenêtre principale.
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var input = $('input'), s = {}, sent = false;
  var done = function (text) {
    if (sent) return;
    sent = true;
    window.__TAURI_INTERNALS__.invoke('reply_done', { text: text });
  };
  window.veloxReply = function (x) {
    s = x || {};
    $('who').textContent = s.author || '';
    $('text').textContent = s.text || '';
    $('keys').textContent = s.hint || '';
    input.placeholder = s.placeholder || '';
    var face = $('face');
    face.style.background = 'hsl(' + (Number(s.hue) || 0) + ' 55% 42%)';
    face.replaceChildren();
    if (/^https:\/\//.test(s.avatar || '')) {
      var i = document.createElement('img');
      i.alt = '';
      i.src = s.avatar;
      face.appendChild(i);
    } else face.textContent = String(s.author || '').slice(0, 2).toUpperCase();
  };
  window.veloxWrite = function () {
    input.hidden = false;
    $('keys').textContent = s.keys || '';
    input.focus();
  };
  input.addEventListener('keydown', function (e) {
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); done(input.value.trim() || null); }
  });
  window.addEventListener('keydown', function (e) { if (e.key === 'Escape') done(null); });
  // Retour au jeu à la souris : la carte se ferme sans rien envoyer.
  window.addEventListener('blur', function () { if (!input.hidden) done(null); });
  if (window.__veloxState) window.veloxReply(window.__veloxState);
})();
