/* AI Pulse — 사이트 전 페이지 공용 '오늘의 투표' 플로팅 바 + 바텀시트 1탭 투표 (2026-12-25)
 *
 * - 설정 단일 소스: assets/today-poll.json  (매일 06:00 아침 업데이트 루틴이 이 파일만 갱신)
 * - Supabase 스키마·localStorage 키(aid_poll_{slug})는 index.html #daily-poll 과 완전히 동일하게 공유한다.
 *   GET  /rest/v1/poll_votes?page_slug=eq.{slug}&select=choice
 *   POST /rest/v1/poll_votes  { page_slug, choice }   (publishable apikey 헤더만 사용)
 * - index.html 처럼 #daily-poll 섹션이 있는 페이지에서는 그 섹션이 보이는 동안 바를 숨기고,
 *   스크롤해 지나간 뒤에만 노출한다.
 */
(function () {
  'use strict';

  if (window.__aiPulsePollFloatLoaded) return;
  window.__aiPulsePollFloatLoaded = true;

  var SUPABASE_URL = 'https://fifakdyoevwbduheaxbt.supabase.co';
  var SUPABASE_KEY = 'sb_publishable_YDXFQx15wJQGPHb1zbkpIQ_Tzj13ze_';
  var POLL_MIN_VOTES = 1;   /* show % bars from the very first vote (index.html 과 동일) */
  var POLL_LOW_SAMPLE = 10; /* below this many votes, add a compact '초반 집계' note */

  /* ---- resolve asset base from this script's own src (root / issues / reports 모두 동일 동작) ---- */
  var scriptEl = document.currentScript;
  if (!scriptEl) {
    var scripts = document.querySelectorAll('script[src]');
    for (var si = scripts.length - 1; si >= 0; si--) {
      if (/(^|\/)poll-float\.js(\?|#|$)/.test(scripts[si].getAttribute('src') || '')) { scriptEl = scripts[si]; break; }
    }
  }
  var scriptSrc = (scriptEl && (scriptEl.src || scriptEl.getAttribute('src'))) || '/assets/poll-float.js';
  var ASSET_BASE;
  try { ASSET_BASE = new URL('.', new URL(scriptSrc, window.location.href)).href; }
  catch (e) { ASSET_BASE = window.location.origin + '/assets/'; }
  var SITE_BASE = ASSET_BASE.replace(/assets\/$/, '');
  var POLL_JSON_URL = ASSET_BASE + 'today-poll.json';

  function track(name, params) {
    if (typeof window.gtag === 'function') {
      try { window.gtag('event', name, params || {}); } catch (e) {}
    }
  }

  function make(tag, cls) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    return node;
  }

  function fetchJson(url, options) {
    return fetch(url, options).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (t) {
          throw new Error('HTTP ' + res.status + (t ? ' ' + t.slice(0, 160) : ''));
        });
      }
      return res.text().then(function (t) { return t ? JSON.parse(t) : null; });
    });
  }

  fetch(POLL_JSON_URL, { cache: 'no-store' })
    .then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    })
    .then(function (poll) {
      if (!poll || !poll.slug || !poll.question || !Array.isArray(poll.options) || !poll.options.length) return;
      init(poll);
    })
    .catch(function () { /* 설정을 못 불러오면 바를 띄우지 않는다 (조용히 실패) */ });

  function init(poll) {
    if (document.querySelector('.poll-float-bar')) return;

    var slug = String(poll.slug);
    var storageKey = poll.localStorageKey || ('aid_poll_' + slug);
    var dismissKey = 'aid_poll_float_dismissed_' + slug;
    var order = [];
    var labels = {};
    var i;
    for (i = 0; i < poll.options.length; i++) {
      var opt = poll.options[i];
      if (!opt || !opt.key) continue;
      order.push(String(opt.key));
      labels[String(opt.key)] = String(opt.label || opt.key);
    }
    if (!order.length) return;

    var issueHref = SITE_BASE + (poll.issueUrl || 'index.html#daily-poll');
    var shortQ = (typeof poll.shortQuestion === 'string' && poll.shortQuestion.trim()) ? poll.shortQuestion.trim() : '';
    if (!shortQ) {
      var qText = String(poll.question);
      var cut = qText.indexOf('…');
      if (cut < 0) cut = qText.indexOf('...');
      shortQ = cut > 0 ? qText.slice(0, cut + 1) : qText;
    }

    /* ---------------- state ---------------- */
    var voted = readVote();
    var dismissed = readDismissed();
    var counts = null;
    var errorText = '';
    var busy = false;
    var loadingCounts = false;
    var sheetOpen = false;
    var lastFocus = null;

    var pollSection = document.getElementById('daily-poll');
    var pollSectionVisible = !!pollSection; /* index.html: 페이지 상단에서는 섹션이 보이므로 바 숨김 */
    var barVisible = false;

    function readVote() {
      try {
        var v = localStorage.getItem(storageKey);
        return (v && Object.prototype.hasOwnProperty.call(labels, v)) ? v : null;
      } catch (e) { return null; }
    }

    function readDismissed() {
      try { return sessionStorage.getItem(dismissKey) === '1'; } catch (e) { return false; }
    }

    function sbHeaders(extra) {
      var h = { 'apikey': SUPABASE_KEY };
      if (extra) {
        for (var k in extra) {
          if (Object.prototype.hasOwnProperty.call(extra, k)) h[k] = extra[k];
        }
      }
      return h;
    }

    /* ---------------- floating bar ---------------- */
    var bar = make('div', 'poll-float-bar');
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', '오늘의 투표');

    var mainBtn = make('button', 'poll-float-main');
    mainBtn.type = 'button';
    var kicker = make('span', 'poll-float-kicker');
    kicker.textContent = '🗳️ 오늘의 투표';
    var qSpan = make('span', 'poll-float-q');
    qSpan.textContent = shortQ;
    mainBtn.appendChild(kicker);
    mainBtn.appendChild(qSpan);

    var cta = make('button', 'poll-float-cta');
    cta.type = 'button';
    cta.textContent = voted ? '결과 보기' : '투표하기';

    var barClose = make('button', 'poll-float-close');
    barClose.type = 'button';
    barClose.setAttribute('aria-label', '오늘의 투표 바 닫기');
    barClose.textContent = '✕';

    bar.appendChild(mainBtn);
    bar.appendChild(cta);
    bar.appendChild(barClose);

    /* ---------------- bottom sheet ---------------- */
    var backdrop = make('div', 'poll-sheet-backdrop');
    backdrop.setAttribute('aria-hidden', 'true');

    var sheet = make('div', 'poll-sheet');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-labelledby', 'pollSheetTitle');
    sheet.setAttribute('aria-hidden', 'true');
    sheet.tabIndex = -1;

    var grabber = make('div', 'poll-sheet-grabber');
    grabber.setAttribute('aria-hidden', 'true');

    var sheetHead = make('div', 'poll-sheet-head');
    var sheetEyebrow = make('p', 'poll-sheet-eyebrow');
    sheetEyebrow.textContent = '🗳️ 오늘의 투표';
    var sheetClose = make('button', 'poll-sheet-close');
    sheetClose.type = 'button';
    sheetClose.setAttribute('aria-label', '오늘의 투표 닫기');
    sheetClose.textContent = '✕';
    sheetHead.appendChild(sheetEyebrow);
    sheetHead.appendChild(sheetClose);

    var sheetQ = make('h2', 'poll-sheet-q');
    sheetQ.id = 'pollSheetTitle';
    sheetQ.textContent = String(poll.question);

    var statusEl = make('p', 'poll-sheet-status');
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');

    var optionsEl = make('div', 'poll-sheet-options');
    optionsEl.setAttribute('role', 'radiogroup');
    optionsEl.setAttribute('aria-labelledby', 'pollSheetTitle');

    var optBtns = [];
    var optVals = [];
    for (i = 0; i < order.length; i++) {
      (function (key) {
        var btn = make('button', 'poll-sheet-opt');
        btn.type = 'button';
        btn.setAttribute('role', 'radio');
        btn.setAttribute('aria-checked', 'false');
        btn.setAttribute('data-key', key);
        var lab = make('span', 'poll-sheet-opt-label');
        lab.textContent = labels[key];
        var val = make('span', 'poll-sheet-opt-val');
        btn.appendChild(lab);
        btn.appendChild(val);
        btn.addEventListener('click', function () { submitVote(key); });
        optionsEl.appendChild(btn);
        optBtns.push(btn);
        optVals.push(val);
      })(order[i]);
    }

    var resultsEl = make('div', 'poll-sheet-results');
    resultsEl.setAttribute('aria-live', 'polite');

    var moreLink = make('a', 'poll-sheet-more');
    moreLink.href = issueHref;
    moreLink.textContent = '전체 데일리 시선·한줄 의견 보기 →';

    sheet.appendChild(grabber);
    sheet.appendChild(sheetHead);
    sheet.appendChild(sheetQ);
    sheet.appendChild(statusEl);
    sheet.appendChild(optionsEl);
    sheet.appendChild(resultsEl);
    sheet.appendChild(moreLink);

    document.body.appendChild(bar);
    document.body.appendChild(backdrop);
    document.body.appendChild(sheet);

    /* ---------------- rendering ---------------- */
    function totalCount() {
      var total = 0;
      for (var n = 0; n < order.length; n++) total += (counts && counts[order[n]]) || 0;
      return total;
    }

    function renderResults() {
      while (resultsEl.firstChild) resultsEl.removeChild(resultsEl.firstChild);
      if (!voted || !counts) return;
      var total = totalCount();
      var collecting = total < POLL_MIN_VOTES;
      var note = make('p', 'poll-sheet-res-note');
      if (collecting) note.textContent = '현재 ' + total + '표 · 집계 중';
      else if (total < POLL_LOW_SAMPLE) note.textContent = '현재 ' + total + '표 · 초반 집계';
      else note.textContent = '총 ' + total + '표';
      resultsEl.appendChild(note);
      for (var n = 0; n < order.length; n++) {
        var k = order[n];
        var count = counts[k] || 0;
        var pct = total ? Math.round((count / total) * 100) : 0;
        var row = make('div', 'poll-sheet-res-row');
        var top = make('div', 'poll-sheet-res-top');
        var lab = make('span', 'poll-sheet-res-label');
        lab.textContent = labels[k] + (k === voted ? ' · 내 선택' : '');
        var val = make('span', 'poll-sheet-res-val');
        val.textContent = collecting ? (count + '표') : (count + '표 · ' + pct + '%');
        top.appendChild(lab);
        top.appendChild(val);
        var track = make('span', 'poll-sheet-track');
        var fill = make('span', 'poll-sheet-fill');
        fill.style.width = pct + '%';
        track.appendChild(fill);
        row.appendChild(top);
        row.appendChild(track);
        resultsEl.appendChild(row);
      }
    }

    function render() {
      var total = counts ? totalCount() : 0;
      for (var n = 0; n < order.length; n++) {
        var b = optBtns[n];
        var k = order[n];
        var on = k === voted;
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.disabled = !!voted || busy;
        b.classList.toggle('is-chosen', on);
        if (voted && counts) {
          var c = counts[k] || 0;
          var pct = total ? Math.round((c / total) * 100) : 0;
          optVals[n].textContent = (total < POLL_MIN_VOTES) ? (c + '표') : (c + '표 · ' + pct + '%');
        } else {
          optVals[n].textContent = '';
        }
      }

      if (errorText) {
        statusEl.textContent = errorText;
        statusEl.classList.add('is-error');
      } else {
        statusEl.classList.remove('is-error');
        if (busy) statusEl.textContent = '투표를 저장하는 중…';
        else if (voted) statusEl.textContent = '내 선택: ' + labels[voted] + (counts ? ' · 총 ' + total + '표' : '');
        else if (loadingCounts) statusEl.textContent = '집계를 불러오는 중…';
        else statusEl.textContent = '';
      }

      renderResults();
      cta.textContent = voted ? '결과 보기' : '투표하기';
      mainBtn.setAttribute('aria-label', '오늘의 투표: ' + poll.question + (voted ? ' — 결과 보기' : ' — 투표하기'));
    }

    /* Vote cast in the sheet on a page that also renders today's inline #daily-poll (index.html,
       issues/{today}.html): bring that card's buttons/status/results in line without a reload.
       Only touches the page whose inline poll question is the same as today's poll. */
    function syncInlinePoll() {
      var title = document.getElementById('poll-title');
      if (!title || title.textContent.trim() !== String(poll.question).trim()) return;
      var inlineBtns = document.querySelectorAll('.poll-btn[data-poll]');
      if (!inlineBtns.length) return;
      var n;
      for (n = 0; n < inlineBtns.length; n++) {
        var b = inlineBtns[n];
        var on = b.getAttribute('data-poll') === voted;
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.disabled = !!voted;
      }
      var inlineStatus = document.getElementById('pollStatus');
      if (inlineStatus && voted) inlineStatus.textContent = '내 선택: ' + labels[voted];
      var actions = document.getElementById('pollActions');
      var hint = document.getElementById('pollActionsHint');
      if (actions) actions.classList.toggle('is-voted', !!voted);
      if (hint && voted) {
        hint.textContent = '투표 완료! 결과 카드를 공유하거나 한 줄 의견을 남겨 보세요.';
        hint.hidden = false;
      }
      var results = document.getElementById('pollResults');
      if (!results || !counts) return;
      while (results.firstChild) results.removeChild(results.firstChild);
      var total = totalCount();
      var collecting = total < POLL_MIN_VOTES;
      results.classList.toggle('is-collecting', collecting);
      if (collecting || total < POLL_LOW_SAMPLE) {
        var note = make('p', collecting ? 'poll-collecting' : 'poll-low-sample');
        note.textContent = '현재 ' + total + '표 · ' + (collecting ? '집계 중' : '초반 집계');
        results.appendChild(note);
      }
      for (n = 0; n < order.length; n++) {
        var k = order[n];
        var count = counts[k] || 0;
        var pct = total ? Math.round((count / total) * 100) : 0;
        var row = make('div', 'poll-row');
        var lab = make('span', 'poll-row-label');
        lab.textContent = labels[k];
        var track = make('span', 'poll-track');
        var fill = make('span', 'poll-fill');
        fill.style.width = pct + '%';
        track.appendChild(fill);
        var val = make('span', 'poll-row-val');
        val.textContent = collecting ? (count + '표') : (count + '표 · ' + pct + '%');
        row.appendChild(lab);
        row.appendChild(track);
        row.appendChild(val);
        results.appendChild(row);
      }
    }

    /* ---------------- Supabase (index.html #daily-poll 과 동일) ---------------- */
    function loadCounts() {
      loadingCounts = true;
      errorText = '';
      render();
      return fetchJson(
        SUPABASE_URL + '/rest/v1/poll_votes?page_slug=eq.' + encodeURIComponent(slug) + '&select=choice',
        { headers: sbHeaders() }
      ).then(function (rows) {
        var c = {};
        for (var n = 0; n < order.length; n++) c[order[n]] = 0;
        if (Array.isArray(rows)) {
          for (var r = 0; r < rows.length; r++) {
            var row = rows[r];
            if (row && Object.prototype.hasOwnProperty.call(c, row.choice)) c[row.choice] += 1;
          }
        }
        counts = c;
        loadingCounts = false;
        errorText = '';
        render();
        syncInlinePoll();
      }).catch(function () {
        loadingCounts = false;
        errorText = '투표 결과를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.';
        render();
      });
    }

    function submitVote(key) {
      if (busy || voted) return;
      if (!Object.prototype.hasOwnProperty.call(labels, key)) return;
      busy = true;
      errorText = '';
      render();
      fetchJson(SUPABASE_URL + '/rest/v1/poll_votes', {
        method: 'POST',
        headers: sbHeaders({ 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }),
        body: JSON.stringify({ page_slug: slug, choice: key })
      }).then(function () {
        try { localStorage.setItem(storageKey, key); } catch (e) {}
        voted = key;
        busy = false;
        track('poll_float_vote', { page_slug: slug, choice: key });
        render();
        syncInlinePoll();
        return loadCounts();
      }).catch(function () {
        busy = false;
        errorText = '투표를 저장하지 못했어요. 잠시 후 다시 시도해 주세요.';
        render();
      });
    }

    /* ---------------- bottom sheet open / close ---------------- */
    function focusFirst() {
      var target = (!voted && optBtns.length) ? optBtns[0] : sheet;
      try { target.focus({ preventScroll: true }); } catch (e) { try { target.focus(); } catch (e2) {} }
    }

    function openSheet() {
      if (sheetOpen) return;
      sheetOpen = true;
      lastFocus = document.activeElement;
      errorText = '';
      backdrop.classList.add('is-open');
      sheet.classList.add('is-open');
      backdrop.setAttribute('aria-hidden', 'false');
      sheet.setAttribute('aria-hidden', 'false');
      document.body.classList.add('poll-sheet-open');
      track('poll_float_open', { page_slug: slug, already_voted: !!voted });
      render();
      window.setTimeout(focusFirst, 60);
      if (voted) loadCounts();
    }

    function closeSheet() {
      if (!sheetOpen) return;
      sheetOpen = false;
      backdrop.classList.remove('is-open');
      sheet.classList.remove('is-open');
      backdrop.setAttribute('aria-hidden', 'true');
      sheet.setAttribute('aria-hidden', 'true');
      document.body.classList.remove('poll-sheet-open');
      var back = lastFocus;
      lastFocus = null;
      if (back && typeof back.focus === 'function') {
        try { back.focus({ preventScroll: true }); } catch (e) { try { back.focus(); } catch (e2) {} }
      }
    }

    mainBtn.addEventListener('click', openSheet);
    cta.addEventListener('click', openSheet);
    backdrop.addEventListener('click', closeSheet);
    sheetClose.addEventListener('click', closeSheet);
    moreLink.addEventListener('click', function () { closeSheet(); });

    document.addEventListener('keydown', function (e) {
      if (!sheetOpen) return;
      var key = e.key || '';
      if (key === 'Escape' || key === 'Esc') {
        e.preventDefault();
        closeSheet();
        return;
      }
      if (key === 'Tab') {
        var nodes = sheet.querySelectorAll('button:not([disabled]), a[href]');
        if (!nodes.length) { e.preventDefault(); return; }
        var first = nodes[0];
        var last = nodes[nodes.length - 1];
        var active = document.activeElement;
        if (!sheet.contains(active)) {
          e.preventDefault();
          first.focus();
        } else if (e.shiftKey && (active === first || active === sheet)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    });

    /* ---------------- dismiss (same session only) ---------------- */
    function dismissBar() {
      try { sessionStorage.setItem(dismissKey, '1'); } catch (e) {}
      dismissed = true;
      track('poll_float_dismiss', { page_slug: slug });
      updateBar();
    }
    barClose.addEventListener('click', dismissBar);

    /* ---------------- visibility ---------------- */
    function updateBar() {
      var show = !dismissed && !pollSectionVisible;
      barVisible = show;
      bar.classList.toggle('is-on', show);
      document.body.classList.toggle('poll-float-on', show);
      document.body.classList.toggle('poll-float-ready', !dismissed);
    }

    if (pollSection) {
      if ('IntersectionObserver' in window) {
        try {
          var io = new IntersectionObserver(function (entries) {
            var entry = entries[entries.length - 1];
            pollSectionVisible = !!(entry && entry.isIntersecting);
            updateBar();
          }, { threshold: 0.01 });
          io.observe(pollSection);
        } catch (e) {
          pollSectionVisible = false;
        }
      } else {
        var checkSection = function () {
          var r = pollSection.getBoundingClientRect();
          pollSectionVisible = r.bottom > 0 && r.top < (window.innerHeight || 0);
          updateBar();
        };
        window.addEventListener('scroll', checkSection, { passive: true });
        window.addEventListener('resize', checkSection);
        checkSection();
      }
    }

    /* keep in sync if the vote is cast in another tab (e.g. on index.html #daily-poll) */
    window.addEventListener('storage', function (e) {
      if (e.key === storageKey) {
        voted = readVote();
        render();
        if (sheetOpen && voted && !counts) loadCounts();
      }
    });

    render();
    updateBar();
  }
})();
