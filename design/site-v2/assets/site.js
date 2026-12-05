/* Shared behaviour: language, theme, menus, copy buttons, code highlighting. */
(function () {
  'use strict';
  var root = document.documentElement;
  var store = {
    get: function (k) {
      try {
        return localStorage.getItem(k);
      } catch (e) {
        return null;
      }
    },
    set: function (k, v) {
      try {
        localStorage.setItem(k, v);
      } catch (e) {
        /* private mode: the choice lasts for this page only */
      }
    }
  };

  // ---------------------------------------------------------------- language
  function setLang(lang, remember) {
    root.lang = lang;
    document.querySelectorAll('[data-set-lang]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-set-lang') === lang));
    });
    var t = document.querySelector('title[data-' + lang + ']');
    if (t) document.title = t.getAttribute('data-' + lang);
    if (remember) store.set('iwpc-lang', lang);
    window.dispatchEvent(new Event('resize')); // canvases re-measure
  }
  document.querySelectorAll('[data-set-lang]').forEach(function (b) {
    b.addEventListener('click', function () {
      setLang(b.getAttribute('data-set-lang'), true);
    });
  });
  setLang(root.lang === 'ja' ? 'ja' : 'en', false);

  // ---------------------------------------------------------------- theme
  var themeBtn = document.querySelector('[data-theme-toggle]');
  var isDark = function () {
    var forced = root.getAttribute('data-theme');
    if (forced) return forced === 'dark';
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  };
  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      var next = isDark() ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      store.set('iwpc-theme', next);
    });
  }

  // ---------------------------------------------------------------- menus
  var nav = document.querySelector('.nav');
  var menuBtn = document.querySelector('.menu-btn');
  if (nav && menuBtn) {
    menuBtn.addEventListener('click', function () {
      var open = nav.toggleAttribute('data-open');
      menuBtn.setAttribute('aria-expanded', String(open));
    });
  }
  var sideBtn = document.querySelector('.side-toggle');
  var side = document.querySelector('.side');
  if (sideBtn && side) {
    sideBtn.addEventListener('click', function () {
      var open = side.toggleAttribute('data-open');
      sideBtn.setAttribute('aria-expanded', String(open));
    });
  }

  // ---------------------------------------------------------------- copy
  document.querySelectorAll('[data-copy]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var sel = btn.getAttribute('data-copy');
      var src = sel ? document.querySelector(sel) : btn.closest('.code').querySelector('code');
      var text = src ? src.textContent : '';
      var done = function () {
        btn.setAttribute('data-done', '');
        setTimeout(function () {
          btn.removeAttribute('data-done');
        }, 1400);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () {});
      }
    });
  });

  // ---------------------------------------------------------------- highlight
  // Two-tone on purpose: weight for keywords, the accent for literals.
  var esc = function (s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  };
  var TS = new RegExp(
    [
      '(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)',
      '(\'(?:\\\\.|[^\'\\\\\\n])*\'|"(?:\\\\.|[^"\\\\\\n])*"|`(?:\\\\.|[^`\\\\])*`)',
      '\\b(import|from|export|const|let|async|await|function|return|new|if|else|try|catch|finally|throw|type|typeof|instanceof|void|null|undefined|true|false|as)\\b',
      '\\b(\\d[\\d_]*(?:\\.\\d+)?)\\b'
    ].join('|'),
    'g'
  );
  var SH = /(#[^\n]*)/g;
  document.querySelectorAll('code[data-hl]').forEach(function (code) {
    var kind = code.getAttribute('data-hl');
    var src = code.textContent;
    var out = '';
    var last = 0;
    var re = kind === 'sh' ? SH : TS;
    re.lastIndex = 0;
    var m;
    while ((m = re.exec(src))) {
      out += esc(src.slice(last, m.index));
      var cls = m[1] ? 'c' : m[2] ? 's' : m[3] ? 'k' : 'n';
      out += '<span class="tok-' + cls + '">' + esc(m[0]) + '</span>';
      last = m.index + m[0].length;
    }
    code.innerHTML = out + esc(src.slice(last));
  });

  // ---------------------------------------------------------------- on this page
  var toc = document.querySelectorAll('.toc a[href^="#"]');
  if (toc.length && 'IntersectionObserver' in window) {
    var byId = {};
    var heads = [];
    toc.forEach(function (a) {
      var id = a.getAttribute('href').slice(1);
      var h = document.getElementById(id);
      if (h) {
        byId[id] = byId[id] || [];
        byId[id].push(a);
        if (heads.indexOf(h) < 0) heads.push(h);
      }
    });
    var mark = function () {
      var line = window.innerHeight * 0.3;
      var current = heads[0];
      heads.forEach(function (h) {
        if (h.getBoundingClientRect().top <= line) current = h;
      });
      toc.forEach(function (a) {
        a.removeAttribute('aria-current');
      });
      (byId[current.id] || []).forEach(function (a) {
        a.setAttribute('aria-current', 'true');
      });
    };
    document.addEventListener('scroll', mark, { passive: true });
    mark();
  }
})();
