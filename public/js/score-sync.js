// Reliable score saving.
// Every finished run's score goes into an "outbox" on the device first, then is sent to
// the server. If the network drops, the app is closed mid-request, or the sign-in has
// expired, the score stays in the outbox and is sent again later (next launch, when the
// connection comes back, or after signing in), so a high score is never silently lost.
(function () {
  'use strict';

  var KEY = 'ls_score_outbox';
  var RANKED = ['easy', 'hard', 'nightmare', 'free'];
  var sending = false;

  function read() {
    try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; }
  }
  function write(box) {
    try {
      if (Object.keys(box).length) localStorage.setItem(KEY, JSON.stringify(box));
      else localStorage.removeItem(KEY);
    } catch (e) { }
  }
  function token() { return localStorage.getItem('ls_token'); }

  // Keep only the highest unsent score per mode
  function add(mode, score) {
    if (RANKED.indexOf(mode) < 0 || !(score > 0)) return;
    var box = read();
    if (!box[mode] || score > box[mode]) box[mode] = score;
    write(box);
  }

  function emit(name, detail) {
    try { window.dispatchEvent(new CustomEvent(name, { detail: detail })); } catch (e) { }
  }

  // Sends everything in the outbox. Resolves to { sent: [...results], needsLogin: bool }
  async function flush() {
    var out = { sent: [], needsLogin: false };
    if (sending) return out;
    var t = token();
    var box = read();
    var modes = Object.keys(box);
    if (!t || !modes.length) return out;
    sending = true;
    try {
      for (var i = 0; i < modes.length; i++) {
        var mode = modes[i], score = box[mode];
        var res;
        try {
          res = await fetch(API_BASE + '/api/scores', {
            method: 'POST',
            keepalive: true, // finishes even if the player leaves the page right away
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + t },
            body: JSON.stringify({ mode: mode, score: score })
          });
        } catch (e) {
          break; // offline: try again later
        }
        if (res.ok) {
          var data = {};
          try { data = await res.json(); } catch (e) { }
          var now = read();
          if (now[mode] && now[mode] <= score) { delete now[mode]; write(now); }
          data.mode = mode; data.score = score;
          out.sent.push(data);
          emit('ls:score-saved', data);
        } else if (res.status === 401) {
          // Sign-in expired: keep the score and ask the player to sign in again
          out.needsLogin = true;
          emit('ls:score-needs-login', { mode: mode, score: score });
          break;
        } else if (res.status === 400) {
          // The server will never accept this one, drop it
          var n = read(); delete n[mode]; write(n);
        } else {
          break; // server trouble: try again later
        }
      }
    } finally {
      sending = false;
    }
    return out;
  }

  // Saves a run's score. Guests' scores wait in the outbox until they sign in.
  function submit(mode, score) {
    add(mode, score);
    return flush();
  }

  // Move a guest score kept by older versions into the outbox
  try {
    var old = JSON.parse(localStorage.getItem('ls_pending_score') || 'null');
    if (old && old.score > 0) add(old.mode, old.score);
    localStorage.removeItem('ls_pending_score');
  } catch (e) { }

  window.addEventListener('online', flush);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) flush(); });

  window.ScoreSync = {
    submit: submit,
    add: add,
    flush: flush,
    pending: function () { return read(); },
    hasPending: function () { return Object.keys(read()).length > 0; }
  };

  flush();
})();
