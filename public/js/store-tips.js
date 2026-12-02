// Tips inside the Android / iOS app.
// Google Play and the App Store require their own billing for in-app payments, so in the
// app the UPI and card options are replaced by Google Play (or App Store) tip products.
// The website keeps UPI / card / PayPal.
//
// Products (create them in Play Console > Monetize > In-app products, as consumables):
//   tip_small, tip_medium, tip_large
(function () {
  'use strict';

  var PRODUCTS = ['tip_small', 'tip_medium', 'tip_large'];

  function plugin() {
    return window.LOOPSHOT_IS_APP && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.NativePurchases;
  }
  var NP = plugin();
  if (!NP) return; // website: nothing to do

  var modal = document.getElementById('modal-support-creator');
  var pane = document.getElementById('support-pane-store');
  if (!modal || !pane) return;

  var isIOS = window.Capacitor.getPlatform && window.Capacitor.getPlatform() === 'ios';

  // Show only the store pane in the app
  modal.classList.add('store-only');
  pane.hidden = false;
  ['support-pane-upi', 'support-pane-card'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) { el.classList.add('hidden'); el.hidden = true; }
  });
  var tabs = modal.querySelector('.support-tabs');
  if (tabs) tabs.hidden = true;
  var desc = modal.querySelector('.support-header .modal-desc');
  if (desc) desc.textContent = 'Tips keep the servers running and help new levels and balls get made. Thank you!';
  var note = document.getElementById('store-note');
  if (note && isIOS) note.textContent = 'Paid securely through the App Store.';

  var buttons = Array.prototype.slice.call(pane.querySelectorAll('.store-tip'));
  var loaded = false, busy = false;

  async function loadProducts() {
    if (loaded) return;
    try {
      var sup = await NP.isBillingSupported();
      if (!sup.isBillingSupported) throw new Error('unsupported');
      var r = await NP.getProducts({ productIdentifiers: PRODUCTS, productType: 'inapp' });
      var byId = {};
      (r.products || []).forEach(function (p) { byId[p.identifier] = p; });
      buttons.forEach(function (b) {
        var p = byId[b.dataset.product];
        var price = b.querySelector('.preset-price');
        if (p) { price.textContent = p.priceString; b.disabled = false; }
        else { price.textContent = '—'; b.disabled = true; }
      });
      loaded = Object.keys(byId).length > 0;
      if (!loaded && note) note.textContent = 'Tips aren’t available right now. Please try again later.';
    } catch (e) {
      if (note) note.textContent = isIOS ? 'The App Store isn’t available right now.' : 'Google Play isn’t available right now. Check that you’re signed in to the Play Store.';
    }
  }

  // Load prices the first time the sheet opens
  new MutationObserver(function () {
    if (!modal.classList.contains('hidden')) loadProducts();
  }).observe(modal, { attributes: true, attributeFilter: ['class'] });

  async function confirmWithServer(tx, productId) {
    var token = localStorage.getItem('ls_token');
    try {
      await fetch(API_BASE + '/api/store/tip', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { 'Authorization': 'Bearer ' + token } : {}),
        body: JSON.stringify({
          platform: isIOS ? 'ios' : 'android',
          productId: productId,
          purchaseToken: tx.purchaseToken || null,
          transactionId: tx.transactionId || null,
          orderId: tx.orderId || null
        })
      });
    } catch (e) { /* the tip already went through; recording it is best effort */ }
  }

  buttons.forEach(function (b) {
    b.addEventListener('click', async function () {
      if (busy || b.disabled) return;
      busy = true;
      b.classList.add('active');
      try {
        var tx = await NP.purchaseProduct({
          productIdentifier: b.dataset.product,
          productType: 'inapp',
          isConsumable: true,          // tips can be bought again
          quantity: 1
        });
        await confirmWithServer(tx || {}, b.dataset.product);
        if (window.LS) LS.haptic('success');
        if (window.UI) UI.alert('Your tip went through. Thank you for supporting LoopShot!', { title: 'Thank you! 💖' });
      } catch (e) {
        var msg = String((e && (e.message || e.code)) || '');
        if (!/cancel/i.test(msg) && window.UI) UI.toast('The payment didn’t go through. You haven’t been charged.');
      } finally {
        busy = false;
        b.classList.remove('active');
      }
    });
  });
})();
