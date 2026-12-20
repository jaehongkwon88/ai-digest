/* AI Pulse — CTO-1: post-vote shareable result card + one-click share (2026-12-21)
 *
 * Reads the live poll state straight from the rendered poll card (question, option labels,
 * counts / percentages, the visitor's own pick), paints a 1080x1080 PNG result card with the
 * official AI Pulse brand mark, and opens a small share sheet:
 *   - navigator.share with the PNG image file when the device supports file sharing
 *   - PNG download fallback
 *   - X and Threads post intents
 * Every action fires a GA4 `share_click` event (channel: result_card_*).
 * Exposes window.AIPulseShareCard.open({ fromVote: true }) for the post-vote hook.
 */
(function () {
  'use strict';

  var CARD_SIZE = 1080;
  var FONT = 'Pretendard, "Apple SD Gothic Neo", "Malgun Gothic", system-ui, sans-serif';
  var PULSE_PTS = [[10, 26], [16.2, 26], [20.8, 15], [27, 36.5], [31.6, 21.5], [34, 26], [38, 26]];
  var INK = '#111214';
  var QUIET = '#6B7078';
  var ACCENT = '#2F5BFF';

  var overlay = null;
  var imgEl = null;
  var noteEl = null;
  var titleEl = null;
  var lastTrigger = null;
  var currentState = null;
  var currentBlob = null;
  var currentDataUrl = '';
  var previewUrl = '';
  var openSeq = 0;

  /* ---------------- analytics ---------------- */
  function track(channel, extra) {
    if (typeof gtag !== 'function') return;
    try {
      var data = { channel: channel, page_path: location.pathname };
      if (extra) {
        for (var k in extra) {
          if (Object.prototype.hasOwnProperty.call(extra, k)) data[k] = extra[k];
        }
      }
      gtag('event', 'share_click', data);
    } catch (e) {}
  }

  /* ---------------- poll state from the live DOM ---------------- */
  function pageSlug() {
    var m = location.pathname.match(/issues\/(\d{4}-\d{2}-\d{2})\.html/);
    return m ? m[1] : 'today';
  }

  function canonicalUrl() {
    var link = document.querySelector('link[rel="canonical"]');
    if (link && link.href) return link.href;
    return 'https://aipulse.kr/';
  }

  function readPollState() {
    var titleNode = document.getElementById('poll-title');
    var question = titleNode ? titleNode.textContent.replace(/\s+/g, ' ').trim() : '';
    var options = [];

    var rows = document.querySelectorAll('#pollResults .poll-row');
    Array.prototype.forEach.call(rows, function (row) {
      var labelNode = row.querySelector('.poll-row-label');
      var valNode = row.querySelector('.poll-row-val');
      var label = labelNode ? labelNode.textContent.trim() : '';
      var valText = valNode ? valNode.textContent : '';
      var m = valText.match(/(\d[\d,]*)\s*표(?:\s*·\s*(\d+)\s*%)?/);
      var count = m ? parseInt(m[1].replace(/,/g, ''), 10) : 0;
      var pct = (m && m[2] !== undefined) ? parseInt(m[2], 10) : null;
      if (label) options.push({ label: label, count: count, pct: pct });
    });

    if (!options.length) {
      Array.prototype.forEach.call(document.querySelectorAll('.poll-btn'), function (btn) {
        var label = btn.textContent.trim();
        if (label) options.push({ label: label, count: 0, pct: null });
      });
    }

    var total = 0;
    options.forEach(function (o) { total += o.count; });
    options.forEach(function (o) {
      if (o.pct === null) o.pct = total ? Math.round((o.count / total) * 100) : 0;
    });

    var votedBtn = document.querySelector('.poll-btn[aria-checked="true"]');
    var votedLabel = votedBtn ? votedBtn.textContent.trim() : '';
    var votedKey = votedBtn ? (votedBtn.getAttribute('data-poll') || '') : '';

    return {
      question: question,
      options: options,
      total: total,
      votedLabel: votedLabel,
      votedKey: votedKey,
      pageUrl: canonicalUrl(),
      slug: pageSlug()
    };
  }

  /* ---------------- canvas drawing ---------------- */
  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawLogo(ctx, x, y, size) {
    var k = size / 48;
    var grad = ctx.createLinearGradient(x + 4 * k, y + 2 * k, x + 44 * k, y + 46 * k);
    grad.addColorStop(0, '#4A76FF');
    grad.addColorStop(1, '#2140D8');
    roundRect(ctx, x + 1.5 * k, y + 1.5 * k, 45 * k, 45 * k, 12.5 * k);
    ctx.fillStyle = grad;
    ctx.fill();
    roundRect(ctx, x + 2.4 * k, y + 2.4 * k, 43.2 * k, 43.2 * k, 11.7 * k);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 0.9 * k;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + PULSE_PTS[0][0] * k, y + PULSE_PTS[0][1] * k);
    for (var i = 1; i < PULSE_PTS.length; i++) {
      ctx.lineTo(x + PULSE_PTS[i][0] * k, y + PULSE_PTS[i][1] * k);
    }
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 3.8 * k;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  function wrapText(ctx, text, maxWidth, maxLines) {
    var words = String(text || '').replace(/\s+/g, ' ').trim().split(' ');
    var lines = [];
    var cur = '';
    var overflow = false;

    for (var i = 0; i < words.length; i++) {
      var word = words[i];
      var cand = cur ? cur + ' ' + word : word;
      if (ctx.measureText(cand).width <= maxWidth) {
        cur = cand;
        continue;
      }
      if (cur) {
        lines.push(cur);
        cur = '';
        if (lines.length >= maxLines) { overflow = true; break; }
      }
      if (ctx.measureText(word).width <= maxWidth) {
        cur = word;
        continue;
      }
      // a single token longer than the line: break it by character
      var chunk = '';
      for (var c = 0; c < word.length; c++) {
        var test = chunk + word.charAt(c);
        if (ctx.measureText(test).width <= maxWidth || !chunk) {
          chunk = test;
        } else {
          lines.push(chunk);
          chunk = word.charAt(c);
          if (lines.length >= maxLines) { overflow = true; break; }
        }
      }
      if (overflow) break;
      cur = chunk;
    }
    if (!overflow && cur) lines.push(cur);
    if (lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      overflow = true;
    }
    if (overflow && lines.length) {
      var last = lines[lines.length - 1];
      while (last.length > 1 && ctx.measureText(last + '…').width > maxWidth) {
        last = last.slice(0, -1);
      }
      lines[lines.length - 1] = last.replace(/\s+$/, '') + '…';
    }
    return lines;
  }

  function truncateToWidth(ctx, text, maxWidth) {
    if (ctx.measureText(text).width <= maxWidth) return text;
    var t = text;
    while (t.length > 1 && ctx.measureText(t + '…').width > maxWidth) t = t.slice(0, -1);
    return t.replace(/\s+$/, '') + '…';
  }

  function drawResultCard(state) {
    var canvas = document.createElement('canvas');
    canvas.width = CARD_SIZE;
    canvas.height = CARD_SIZE;
    var ctx = canvas.getContext('2d');

    // soft ground + accent glows
    ctx.fillStyle = '#F6F7F9';
    ctx.fillRect(0, 0, CARD_SIZE, CARD_SIZE);
    var glow1 = ctx.createRadialGradient(1010, 70, 10, 1010, 70, 640);
    glow1.addColorStop(0, 'rgba(47,91,255,0.16)');
    glow1.addColorStop(1, 'rgba(47,91,255,0)');
    ctx.fillStyle = glow1;
    ctx.fillRect(0, 0, CARD_SIZE, CARD_SIZE);
    var glow2 = ctx.createRadialGradient(60, 1040, 10, 60, 1040, 480);
    glow2.addColorStop(0, 'rgba(47,91,255,0.08)');
    glow2.addColorStop(1, 'rgba(47,91,255,0)');
    ctx.fillStyle = glow2;
    ctx.fillRect(0, 0, CARD_SIZE, CARD_SIZE);

    // white editorial card
    roundRect(ctx, 48, 48, 984, 984, 44);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = 'rgba(17,18,20,0.08)';
    ctx.lineWidth = 2;
    ctx.stroke();

    var padX = 104;
    var contentW = CARD_SIZE - padX * 2; // 872
    var rightX = CARD_SIZE - padX;

    // header: brand mark + wordmark + domain
    drawLogo(ctx, padX, 102, 76);
    ctx.textBaseline = 'middle';
    ctx.font = '800 46px ' + FONT;
    var aiW = ctx.measureText('AI ').width;
    ctx.textAlign = 'left';
    ctx.fillStyle = INK;
    ctx.fillText('AI ', padX + 76 + 18, 142);
    ctx.fillStyle = ACCENT;
    ctx.fillText('Pulse', padX + 76 + 18 + aiW, 142);

    ctx.textAlign = 'right';
    ctx.font = '800 30px ' + FONT;
    ctx.fillStyle = ACCENT;
    ctx.fillText('aipulse.kr', rightX, 142);

    ctx.strokeStyle = 'rgba(17,18,20,0.08)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(padX, 204);
    ctx.lineTo(rightX, 204);
    ctx.stroke();

    // eyebrow pill
    ctx.font = '800 26px ' + FONT;
    var eyebrow = '오늘의 AI 여론 조사';
    var ebW = ctx.measureText(eyebrow).width;
    roundRect(ctx, padX, 234, ebW + 46, 50, 25);
    ctx.fillStyle = 'rgba(47,91,255,0.10)';
    ctx.fill();
    ctx.fillStyle = ACCENT;
    ctx.textAlign = 'left';
    ctx.fillText(eyebrow, padX + 23, 259);

    // question
    var q = state.question || '오늘의 AI 여론';
    var qSize = q.length <= 26 ? 58 : (q.length <= 44 ? 52 : 46);
    ctx.font = '800 ' + qSize + 'px ' + FONT;
    var qLines = wrapText(ctx, q, contentW, 3);
    var qLineH = Math.round(qSize * 1.28);
    var qTop = 310;
    ctx.fillStyle = INK;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (var i = 0; i < qLines.length; i++) {
      ctx.fillText(qLines[i], padX, qTop + i * qLineH + qLineH / 2);
    }
    var qBottom = qTop + qLines.length * qLineH;

    // vote count note
    var noteText;
    if (state.total < 1) noteText = '아직 투표가 없어요 · 집계 중';
    else if (state.total < 10) noteText = '현재 ' + state.total + '표 · 초반 집계';
    else noteText = '현재 ' + state.total + '표';
    if (state.votedLabel) noteText += ' · 내 선택: ' + state.votedLabel;
    ctx.font = '700 26px ' + FONT;
    ctx.fillStyle = QUIET;
    ctx.fillText(noteText, padX, qBottom + 30);

    // result rows
    var opts = state.options.slice(0, 4);
    var rowsTop = Math.max(qBottom + 78, 540);
    var rowsBottom = 874;
    var rowH = (rowsBottom - rowsTop) / Math.max(opts.length, 1);
    var barH = 24;
    var labelSize = rowH >= 96 ? 34 : 31;

    for (var j = 0; j < opts.length; j++) {
      var o = opts[j];
      var y = rowsTop + j * rowH;
      var textY = y + 18;
      var barY = y + 42;
      var pct = Math.max(0, Math.min(100, o.pct || 0));
      var valueText = o.count + '표' + (state.total ? ' · ' + pct + '%' : '');

      ctx.font = '700 28px ' + FONT;
      var valW = ctx.measureText(valueText).width;
      var maxLabelW = contentW - valW - 24;
      ctx.font = '700 ' + labelSize + 'px ' + FONT;
      var labelText = truncateToWidth(ctx, o.label, maxLabelW);
      ctx.fillStyle = INK;
      ctx.textAlign = 'left';
      ctx.fillText(labelText, padX, textY);

      ctx.font = '700 28px ' + FONT;
      ctx.textAlign = 'right';
      ctx.fillStyle = pct > 0 ? ACCENT : QUIET;
      ctx.fillText(valueText, rightX, textY);
      ctx.textAlign = 'left';

      // track + fill
      roundRect(ctx, padX, barY, contentW, barH, barH / 2);
      ctx.fillStyle = '#EDF0F5';
      ctx.fill();
      if (pct > 0) {
        var fillW = Math.max(barH, Math.round(contentW * pct / 100));
        var barGrad = ctx.createLinearGradient(padX, 0, padX + contentW, 0);
        barGrad.addColorStop(0, '#4A76FF');
        barGrad.addColorStop(1, ACCENT);
        roundRect(ctx, padX, barY, fillW, barH, barH / 2);
        ctx.fillStyle = barGrad;
        ctx.fill();
      }
    }

    // footer
    ctx.strokeStyle = 'rgba(17,18,20,0.08)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(padX, 900);
    ctx.lineTo(rightX, 900);
    ctx.stroke();
    ctx.font = '700 26px ' + FONT;
    ctx.fillStyle = QUIET;
    ctx.textAlign = 'left';
    ctx.fillText('매일 하나씩 열리는 AI 여론 투표', padX, 950);
    ctx.textAlign = 'right';
    ctx.fillStyle = ACCENT;
    ctx.font = '800 28px ' + FONT;
    ctx.fillText('aipulse.kr', rightX, 950);

    return canvas;
  }

  /* ---------------- sharing ---------------- */
  function fileName() {
    return 'aipulse-result-' + (currentState ? currentState.slug : 'today') + '.png';
  }

  function buildShareText(state, withUrl) {
    var lines = [];
    if (state.question) lines.push('🗳️ ' + state.question);
    if (state.options.length) {
      lines.push(state.options.map(function (o) {
        return o.label + ' ' + (state.total ? o.pct + '%' : '0%');
      }).join(' · '));
    }
    if (state.votedLabel) lines.push('내 선택: ' + state.votedLabel);
    var text = lines.join('\n');
    if (withUrl) text += '\n' + state.pageUrl;
    return text;
  }

  function setNote(text) {
    if (noteEl) noteEl.textContent = text || '';
  }

  function setCardReady(ready) {
    if (!overlay) return;
    var sh = overlay.querySelector('[data-rc-share]');
    var dl = overlay.querySelector('[data-rc-download]');
    if (sh) sh.disabled = !ready;
    if (dl) dl.disabled = !ready;
  }

  function canShareFile(file) {
    try {
      return !!(file && navigator.canShare && navigator.canShare({ files: [file] }));
    } catch (e) {
      return false;
    }
  }

  function makeFile() {
    if (!currentBlob) return null;
    try {
      return new File([currentBlob], fileName(), { type: 'image/png' });
    } catch (e) {
      return null;
    }
  }

  function downloadCard() {
    if (!currentState) return;
    var href = previewUrl || currentDataUrl;
    if (!href) return;
    var a = document.createElement('a');
    a.href = href;
    a.download = fileName();
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    track('result_card_download', { page_slug: currentState.slug });
    setNote('결과 카드 PNG를 저장했어요. 이미지를 X·Threads에 첨부해 보세요.');
  }

  function shareNow() {
    if (!currentState) return;
    var state = currentState;
    var file = makeFile();
    var text = buildShareText(state, false);

    if (file && canShareFile(file)) {
      try {
        navigator.share({
          files: [file],
          title: 'AI Pulse — 오늘의 AI 여론',
          text: text
        }).then(function () {
          track('result_card_native', { page_slug: state.slug, mode: 'image_file' });
          setNote('공유 창으로 결과 카드를 보냈어요.');
        }).catch(function (err) {
          if (err && err.name === 'AbortError') return;
          if (!shareTextOnly(state)) downloadCard();
        });
        return;
      } catch (e) {}
    }
    if (!shareTextOnly(state)) downloadCard();
  }

  function shareTextOnly(state) {
    if (!navigator.share) return false;
    try {
      navigator.share({
        title: 'AI Pulse — 오늘의 AI 여론',
        text: buildShareText(state, true)
      }).then(function () {
        track('result_card_native', { page_slug: state.slug, mode: 'text_link' });
        setNote('공유 창을 열었어요.');
      }).catch(function (err) {
        if (err && err.name === 'AbortError') return;
        downloadCard();
      });
      return true;
    } catch (e) {
      return false;
    }
  }

  /* ---------------- modal ---------------- */
  function ensureDom() {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.className = 'rc-overlay';
    overlay.id = 'resultCardOverlay';
    overlay.hidden = true;
    overlay.innerHTML =
      '<div class="rc-dialog" role="dialog" aria-modal="true" aria-labelledby="rcTitle">' +
        '<div class="rc-head">' +
          '<h2 class="rc-title" id="rcTitle">결과 카드 공유</h2>' +
          '<button class="rc-close" type="button" data-rc-close aria-label="닫기">✕</button>' +
        '</div>' +
        '<div class="rc-preview"><img class="rc-img" alt="오늘의 AI 여론 조사 결과 카드" decoding="async"></div>' +
        '<div class="rc-actions">' +
          '<button class="rc-btn rc-btn-primary" type="button" data-rc-share>📤 공유하기</button>' +
          '<button class="rc-btn" type="button" data-rc-download>⬇️ PNG 저장</button>' +
          '<a class="rc-btn" data-rc-x target="_blank" rel="noopener">𝕏에 공유</a>' +
          '<a class="rc-btn" data-rc-threads target="_blank" rel="noopener">🧵 Threads에 공유</a>' +
        '</div>' +
        '<p class="rc-note" data-rc-note role="status" aria-live="polite"></p>' +
      '</div>';
    document.body.appendChild(overlay);

    imgEl = overlay.querySelector('.rc-img');
    noteEl = overlay.querySelector('[data-rc-note]');
    titleEl = overlay.querySelector('#rcTitle');

    overlay.addEventListener('click', function (ev) {
      if (ev.target === overlay) close();
    });
    overlay.querySelector('[data-rc-close]').addEventListener('click', close);
    overlay.querySelector('[data-rc-share]').addEventListener('click', shareNow);
    overlay.querySelector('[data-rc-download]').addEventListener('click', downloadCard);
    overlay.querySelector('[data-rc-x]').addEventListener('click', function () {
      if (currentState) track('result_card_x', { page_slug: currentState.slug });
      setNote('X 공유 창을 열었어요. 결과 카드 이미지는 PNG 저장으로 첨부할 수 있어요.');
    });
    overlay.querySelector('[data-rc-threads]').addEventListener('click', function () {
      if (currentState) track('result_card_threads', { page_slug: currentState.slug });
      setNote('Threads 공유 창을 열었어요. 결과 카드 이미지는 PNG 저장으로 첨부할 수 있어요.');
    });
    document.addEventListener('keydown', function (ev) {
      if ((ev.key === 'Escape' || ev.key === 'Esc') && overlay && !overlay.hidden) close();
    });
  }

  function close() {
    if (!overlay || overlay.hidden) return;
    overlay.hidden = true;
    if (lastTrigger && lastTrigger.focus) {
      try { lastTrigger.focus({ preventScroll: true }); } catch (e) { try { lastTrigger.focus(); } catch (e2) {} }
    }
  }

  function open(opts) {
    opts = opts || {};
    ensureDom();
    var state = readPollState();
    if (!state.question) return;

    currentState = state;
    currentBlob = null;
    currentDataUrl = '';
    openSeq += 1;
    var seq = openSeq;
    setCardReady(false);
    if (opts.trigger) lastTrigger = opts.trigger;
    else if (!lastTrigger || !document.body.contains(lastTrigger)) lastTrigger = document.querySelector('[data-share-card]');

    if (titleEl) titleEl.textContent = opts.fromVote ? '투표 완료! 결과 카드로 공유해 보세요' : '결과 카드 공유';
    setNote('');

    // share intent links (text is set before the user taps)
    var xLink = overlay.querySelector('[data-rc-x]');
    var thLink = overlay.querySelector('[data-rc-threads]');
    if (xLink) {
      xLink.href = 'https://twitter.com/intent/tweet?text=' + encodeURIComponent(buildShareText(state, false)) +
        '&url=' + encodeURIComponent(state.pageUrl);
    }
    if (thLink) {
      thLink.href = 'https://www.threads.net/intent/post?text=' + encodeURIComponent(buildShareText(state, true));
    }

    // paint the card
    var canvas;
    try {
      canvas = drawResultCard(state);
    } catch (e) {
      return;
    }

    if (previewUrl) {
      try { URL.revokeObjectURL(previewUrl); } catch (e2) {}
      previewUrl = '';
    }
    if (imgEl) imgEl.removeAttribute('src');

    overlay.hidden = false;
    var closeBtn = overlay.querySelector('[data-rc-close]');
    if (closeBtn) {
      try { closeBtn.focus({ preventScroll: true }); } catch (e3) {}
    }

    track('result_card_open', { page_slug: state.slug, trigger: opts.fromVote ? 'vote' : 'button' });

    if (canvas.toBlob) {
      canvas.toBlob(function (blob) {
        if (seq !== openSeq || !blob) return;
        currentBlob = blob;
        previewUrl = URL.createObjectURL(blob);
        if (imgEl) imgEl.src = previewUrl;
        setCardReady(true);
      }, 'image/png');
    } else {
      currentDataUrl = canvas.toDataURL('image/png');
      if (imgEl) imgEl.src = currentDataUrl;
      setCardReady(true);
    }
  }

  function bind() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-share-card]'), function (btn) {
      btn.addEventListener('click', function () {
        open({ fromVote: false, trigger: btn });
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }

  window.AIPulseShareCard = { open: open, close: close };
})();
