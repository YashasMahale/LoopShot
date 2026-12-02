// "New version available" prompt for the Android app.
//
// Two sources decide whether this build is old:
//  1. Google Play itself (In-App Updates API): prompts as soon as Play offers a newer version.
//  2. The server (/api/config -> app.android, see api/game-config.js):
//       latestVersionCode -> a skippable prompt, at most once a day
//       minVersionCode    -> a blocking screen with only an Update button
// Update opens Google Play's own update screen, or the LoopShot page in the Play Store.
(function () {
  'use strict';

  if (!window.LOOPSHOT_IS_APP) return;
  var cap = window.Capacitor;
  var AU = cap && cap.Plugins && cap.Plugins.AppUpdate;
  var isAndroid = cap && cap.getPlatform && cap.getPlatform() === 'android';
  if (!AU || !isAndroid) return;

  var PACKAGE = 'com.yashasmahale.loopshot';
  var DAY_KEY = 'ls_update_prompt_day';
  var playInfo = null;

  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  async function goUpdate() {
    try {
      // Play's own full-screen update flow, when Play allows it
      if (playInfo && playInfo.updateAvailability === 2 && playInfo.immediateUpdateAllowed) {
        await AU.performImmediateUpdate();
        return;
      }
    } catch (e) { /* fall back to the store page */ }
    try { await AU.openAppStore({ androidPackageName: PACKAGE }); }
    catch (e) { location.href = 'https://play.google.com/store/apps/details?id=' + PACKAGE; }
  }

  // Blocking screen for builds below minVersionCode
  function showRequired(message) {
    if (document.getElementById('update-required')) return;
    var el = document.createElement('div');
    el.id = 'update-required';
    el.className = 'update-required';
    el.setAttribute('role', 'alertdialog');
    el.setAttribute('aria-modal', 'true');
    el.innerHTML =
      '<div class="update-card">' +
      '<div class="update-icon" aria-hidden="true">⬆️</div>' +
      '<h3>Update required</h3>' +
      '<p></p>' +
      '<button type="button" class="btn-modal-submit">Update now</button>' +
      '</div>';
    el.querySelector('p').textContent = (message || 'This version of LoopShot is no longer supported.') +
      ' Please update to keep playing. Your scores and progress are saved.';
    el.querySelector('button').addEventListener('click', goUpdate);
    document.body.appendChild(el);
  }

  async function check() {
    var build = window.LOOPSHOT_BUILD || 0;
    try {
      playInfo = await AU.getAppUpdateInfo();
      var v = parseInt(playInfo.currentVersionCode, 10);
      if (v) build = v;
    } catch (e) { playInfo = null; } // not installed from Play, or Play unavailable

    var cfg = null;
    try {
      var r = await fetch(API_BASE + '/api/config', { cache: 'no-store' });
      if (r.ok) cfg = await r.json();
    } catch (e) { }
    var rules = (cfg && cfg.app && cfg.app.android) || {};
    var message = cfg && cfg.app && cfg.app.message;

    if (rules.minVersionCode && build < rules.minVersionCode) {
      showRequired(message);
      return;
    }

    var playHasUpdate = playInfo && playInfo.updateAvailability === 2;
    var serverHasUpdate = rules.latestVersionCode && build < rules.latestVersionCode;
    if (!playHasUpdate && !serverHasUpdate) return;

    // A skippable prompt, at most once a day
    var stamp = today();
    try { if (localStorage.getItem(DAY_KEY) === stamp) return; } catch (e) { }
    if (!window.UI) return;
    // Wait for the opening animation and any open sheet
    if (document.body.classList.contains('intro-on') || document.querySelector('.modal:not(.hidden), .ui-dialog-backdrop')) {
      setTimeout(check, 3000);
      return;
    }
    try { localStorage.setItem(DAY_KEY, stamp); } catch (e) { }
    var yes = await UI.confirm(message || 'A new version of LoopShot is available.', { title: 'Update available', ok: 'Update', cancel: 'Later' });
    if (yes) goUpdate();
  }

  setTimeout(check, 1500);
  // Check again when the player comes back to the app (e.g. from the Play Store)
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && document.getElementById('update-required')) check();
  });

  window.AppUpdates = { check: check, update: goUpdate };
})();
