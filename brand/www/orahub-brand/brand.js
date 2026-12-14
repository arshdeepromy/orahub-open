/* OraHub brand layer. Keeps every visible name, logo and help link on OraHub. */
(function () {
  'use strict';
  // Drop the upstream product's console banner and job advert.
  ['log', 'info'].forEach(function (k) {
    var orig = console[k];
    console[k] = function () {
      for (var i = 0; i < arguments.length; i++) { var a = arguments[i]; if (typeof a === 'string' && /zammad|\| (\/|\\)|_____/i.test(a)) return; }
      return orig.apply(console, arguments);
    };
  });
  var NAME = 'OraHub';
  var SPRITE = '/orahub-brand/sprite.svg?v=1';
  var RE = /Zammad/g;
  var ATTRS = ['title', 'placeholder', 'alt', 'aria-label', 'data-original-title'];
  var SKIP = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, CODE: 1, PRE: 1 };

  // The built-in AI is called Ora Assistant. Not inside ticket messages, which are customer text.
  var AI_NAMES = [
    [/\bAI Writing Assistant Tools\b/g, 'Ora Assistant writing tools'], [/\bAI writing assistant tools\b/g, 'Ora Assistant writing tools'],
    [/\bAI Writing Assistant\b/g, 'Ora Assistant'], [/\bAI writing assistant\b/g, 'Ora Assistant'],
    [/\bAI Summary\b/g, 'Ora Assistant summary'], [/\bAI summary\b/g, 'Ora Assistant summary'],
    [/\bAI-generated content\b/g, 'Ora Assistant answers'], [/\bAI draft\b/g, 'Ora Assistant draft'],
    [/\bAI Agents\b/g, 'Ora Assistant agents'], [/\bAI Agent\b/g, 'Ora Assistant agent'],
    [/\bAI agents\b/g, 'Ora Assistant agents'], [/\bAI agent\b/g, 'Ora Assistant agent'],
    [/\bAI Feedback & Logs\b/g, 'Ora Assistant feedback and logs'], [/\bAI Knowledge Base\b/g, 'Ora Assistant knowledge base'],
    [/^(\s*)AI(\s*)$/, '$1Ora Assistant$2']
  ];
  var AI_TEST = /\bAI\b/;
  var CUSTOMER_TEXT = '.article-content, .textBubble, .richtext-content, [data-test-id="article-bubble-body"]';
  // Menus that pop up inside the reply box are our UI, not customer text.
  var UI_INSIDE = '.js-bubbleMenu, .dropup-container, [role="menu"], [role="menuitem"]';
  function isCustomerText(el) {
    return !!(el && el.closest && el.closest(CUSTOMER_TEXT) && !el.closest(UI_INSIDE));
  }
  function rename(v, el) {
    if (v.indexOf('Zammad') !== -1) v = v.replace(RE, NAME);
    if (AI_TEST.test(v) && !isCustomerText(el)) {
      for (var i = 0; i < AI_NAMES.length; i++) v = v.replace(AI_NAMES[i][0], AI_NAMES[i][1]);
    }
    return v;
  }
  function fixText(node) {
    var v = node.nodeValue;
    if (!v || (v.indexOf('Zammad') === -1 && !AI_TEST.test(v))) return;
    var nv = rename(v, node.parentElement);
    if (nv !== v) node.nodeValue = nv;
  }
  function fixEl(el) {
    if (el.nodeType !== 1 || SKIP[el.tagName] || el.isContentEditable) return;
    for (var i = 0; i < ATTRS.length; i++) {
      var v = el.getAttribute(ATTRS[i]);
      if (v && (v.indexOf('Zammad') !== -1 || AI_TEST.test(v))) { var nv = rename(v, el); if (nv !== v) el.setAttribute(ATTRS[i], nv); }
    }
    if (el.tagName === 'use') {
      var h = el.getAttribute('xlink:href') || el.getAttribute('href') || '';
      var m = h.match(/#icon-(logo|logotype)$/);
      if (m && h.indexOf(SPRITE) !== 0) { el.setAttribute('xlink:href', SPRITE + '#icon-' + m[1]); el.setAttribute('href', SPRITE + '#icon-' + m[1]); }
    }
    if (el.tagName === 'A') {
      var href = el.getAttribute('href') || '';
      if (/zammad\.(org|com|foundation)|zammad-foundation/i.test(href)) {
        el.removeAttribute('href'); el.removeAttribute('target'); el.style.display = 'none';
        var li = el.closest('li'); if (li && li.querySelectorAll('a').length === 1) li.style.display = 'none';
      }
    }
  }
  function walk(root) {
    if (root.nodeType === 3) return fixText(root);
    if (root.nodeType !== 1 || SKIP[root.tagName]) return;
    fixEl(root);
    var tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, null);
    var n;
    while ((n = tw.nextNode())) {
      if (n.nodeType === 3) { if (!n.parentNode || !SKIP[n.parentNode.tagName]) fixText(n); } else fixEl(n);
    }
  }

  function brandSignIn() {
    var body = document.querySelector('.login.fullscreen .fullscreen-body');
    if (body && !body.querySelector('.oh-brand')) {
      var b = document.createElement('div');
      b.className = 'oh-brand';
      b.innerHTML = '<div class="oh-wordmark">Ora<span>Hub</span></div><div class="oh-tagline">Support desk for OraFlows products</div>';
      body.insertBefore(b, body.firstChild);
    }
    var hero = document.querySelector('.login.fullscreen .hero-unit');
    var form = hero && hero.querySelector('form#login');
    var providers = hero && hero.querySelector('.auth-providers');
    if (hero && form && providers && !hero.querySelector('.oh-password-toggle')) {
      var sep = hero.querySelector('.separator');
      hero.insertBefore(providers, form);
      form.classList.add('oh-hidden');
      if (sep) sep.classList.add('oh-hidden');
      var t = document.createElement('button');
      t.type = 'button'; t.className = 'oh-password-toggle'; t.textContent = 'Admin sign-in with password';
      t.addEventListener('click', function () { form.classList.toggle('oh-hidden'); });
      hero.appendChild(t);
      var foot = document.querySelector('.login.fullscreen .js-footer');
      if (foot) foot.classList.add('oh-hidden');
    }
  }
  function legal() {
    if (!document.body || document.querySelector('.oh-legal')) return;
    if (!document.querySelector('.fullscreen')) return;
    var d = document.createElement('div');
    d.className = 'oh-legal';
    d.innerHTML = '<a href="/orahub-brand/licences.html" target="_blank" rel="noopener">Licences and source code</a>';
    document.body.appendChild(d);
  }
  function titleFix() { if (document.title.indexOf('Zammad') !== -1) document.title = document.title.replace(RE, NAME); }

  var pending = false;
  function tick() { pending = false; titleFix(); brandSignIn(); legal(); var l = document.querySelector('.oh-legal'); if (l && !document.querySelector('.fullscreen')) l.remove(); }
  function schedule() { if (!pending) { pending = true; requestAnimationFrame(tick); } }

  var mo = new MutationObserver(function (list) {
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (r.type === 'characterData') fixText(r.target);
      else if (r.type === 'attributes') fixEl(r.target);
      else for (var j = 0; j < r.addedNodes.length; j++) walk(r.addedNodes[j]);
    }
    schedule();
  });
  mo.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS.concat(['href', 'xlink:href']) });
  var t = document.querySelector('title');
  if (t) new MutationObserver(titleFix).observe(t, { childList: true, characterData: true, subtree: true });
  function start() { walk(document.body || document.documentElement); schedule(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
