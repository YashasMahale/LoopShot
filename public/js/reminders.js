// Daily streak reminders (Android / iOS app only).
// Uses the Capacitor Local Notifications plugin: everything is scheduled on the phone,
// no server or push service needed. After every run the reminders are moved so they
// only fire on days the player hasn't played yet.
(function () {
  'use strict';

  var KEY = 'ls_reminders';         // 'true' | 'false' | unset (never asked)
  var IDS = [101, 102, 103];
  var HOUR = 19;                    // 7 pm local time

  function plugin() {
    return window.LOOPSHOT_IS_APP && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications;
  }
  function available() { return Boolean(plugin()); }
  function enabled() { return localStorage.getItem(KEY) === 'true'; }
  function asked() { return localStorage.getItem(KEY) !== null; }

  function at(daysAhead) {
    var d = new Date();
    d.setDate(d.getDate() + daysAhead);
    d.setHours(HOUR, 0, 0, 0);
    return d;
  }

  async function cancelAll() {
    var LN = plugin();
    if (!LN) return;
    try { await LN.cancel({ notifications: IDS.map(function (id) { return { id: id }; }) }); } catch (e) { }
  }

  async function reschedule() {
    var LN = plugin();
    if (!LN) return;
    await cancelAll();
    if (!enabled()) return;
    try {
      var perm = await LN.checkPermissions();
      if (perm.display !== 'granted') return;
      var LSx = window.LS;
      var streak = LSx ? LSx.streak() : 0;
      var playedToday = LSx ? LSx.playedToday() : false;
      var now = Date.now();
      var list = [];
      // Next three evenings, skipping today if the player already played
      for (var day = playedToday ? 1 : 0; list.length < IDS.length && day < 4; day++) {
        var when = at(day);
        if (when.getTime() <= now + 60 * 1000) continue;
        var first = list.length === 0;
        var keep = first && streak > 0 && (day === 0 || (playedToday && day === 1));
        list.push({
          id: IDS[list.length],
          title: keep ? 'Keep your ' + streak + '-day streak 🔥' : 'LoopShot misses you',
          body: keep ? 'One quick run today keeps your streak alive.' : 'Your daily missions are waiting. One tap, one loop.',
          schedule: { at: when, allowWhileIdle: true },
          // Inexact is fine for a daily nudge. Without this the plugin opens Android's
          // "Alarms and reminders" settings screen every time it schedules.
          isExactNotification: false,
          channelId: 'streak'
        });
      }
      if (list.length) await LN.schedule({ notifications: list });
    } catch (e) {
      console.warn('Could not schedule reminders:', e);
    }
  }

  // Turns reminders on (asks the OS for permission if needed). Resolves to true when on.
  async function enable() {
    var LN = plugin();
    if (!LN) return false;
    try {
      var perm = await LN.checkPermissions();
      if (perm.display !== 'granted') perm = await LN.requestPermissions();
      if (perm.display !== 'granted') { localStorage.setItem(KEY, 'false'); return false; }
      try { await LN.createChannel({ id: 'streak', name: 'Daily streak', description: 'A reminder to keep your daily streak', importance: 3 }); } catch (e) { }
      localStorage.setItem(KEY, 'true');
      await reschedule();
      return true;
    } catch (e) {
      return false;
    }
  }

  async function disable() {
    localStorage.setItem(KEY, 'false');
    await cancelAll();
  }

  window.addEventListener('ls:played', reschedule);
  if (available() && enabled()) reschedule();

  window.Reminders = {
    available: available,
    enabled: enabled,
    asked: asked,
    enable: enable,
    disable: disable,
    reschedule: reschedule
  };
})();
