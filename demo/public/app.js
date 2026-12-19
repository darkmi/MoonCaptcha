'use strict';
/**
 * MoonCaptcha 登录演示页逻辑。
 * - 支持弹出式（默认）与嵌入式（?ui=embed）两种 UI 接入；
 * - get → 用户交互（采集拖动/点击轨迹）→ check（AES 加密 + 轨迹）
 *   → 本地构造 captchaVerification → 登录提交服务端 verify 二次校验（一次性）。
 */
(function () {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const IMG_W = 310,
    IMG_H = 155;

  const uiMode = new URLSearchParams(location.search).get('ui') === 'embed' ? 'embed' : 'popup';
  const state = {
    mode: 'blockPuzzle',
    captcha: null,
    clicks: [],
    clickStart: 0,
    captchaVerification: null,
    verified: false,
    widgetMounted: false,
    lastFocus: null,
  };

  // ---------- 协议日志 ----------

  function log(api, req, resp, note) {
    const box = $('#proto-log');
    if (!box) return;
    const empty = box.querySelector('.log-empty');
    if (empty) empty.remove();
    const item = document.createElement('div');
    item.className = 'log-item';
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const summary = (o) => {
      if (o == null) return 'null';
      const s = JSON.stringify(o);
      return s.length > 120 ? s.slice(0, 120) + '…' : s;
    };
    item.innerHTML =
      `<div class="log-time">${time} · ${api}${note ? ' · ' + note : ''}</div>` +
      `<div class="log-line">→ ${summary(req)}</div>` +
      `<div class="log-line ${resp && resp.repCode === '0000' ? 'log-ok' : 'log-err'}">← ${summary(resp)}</div>`;
    box.prepend(item);
  }

  async function api(path, body) {
    const resp = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return resp.json();
  }

  // ---------- 可复用验证码组件（弹出式/嵌入式共用同一套 DOM） ----------

  function buildWidget(container) {
    container.innerHTML = `
      <div class="mode-tabs" role="tablist" aria-label="验证码类型">
        <button class="mode-tab active" data-mode="blockPuzzle" role="tab" aria-selected="true">🧩 滑动拼图</button>
        <button class="mode-tab" data-mode="clickWord" role="tab" aria-selected="false">🔤 文字点选</button>
        <button id="btn-refresh" type="button" title="刷新验证码">&#8635; 刷新</button>
      </div>
      <div id="captcha-panel"><!-- 验证码组件挂载点 --></div>`;
    $$('.mode-tab', container).forEach((tab) => {
      tab.addEventListener('click', () => {
        if (tab.dataset.mode === state.mode) return;
        $$('.mode-tab', container).forEach((t) => {
          t.classList.toggle('active', t === tab);
          t.setAttribute('aria-selected', t === tab ? 'true' : 'false');
        });
        state.mode = tab.dataset.mode;
        refresh();
      });
    });
    $('#btn-refresh', container).addEventListener('click', refresh);
    state.widgetMounted = true;
  }

  function openModal() {
    if (uiMode !== 'popup') return;
    const modal = $('#captcha-modal');
    state.lastFocus = document.activeElement;
    modal.classList.remove('hidden');
    if (!state.widgetMounted) {
      buildWidget($('#captcha-modal-body'));
    }
    refresh();
    const closeBtn = $('#btn-close-captcha');
    if (closeBtn) closeBtn.focus();
  }

  function closeModal(restoreFocus = true) {
    if (uiMode !== 'popup') return;
    const modal = $('#captcha-modal');
    if (modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    if (restoreFocus && state.lastFocus && typeof state.lastFocus.focus === 'function') {
      state.lastFocus.focus();
    }
  }

  function mountUI() {
    const trigger = $('#btn-open-captcha');
    const inline = $('#captcha-inline');
    const modal = $('#captcha-modal');
    if (uiMode === 'embed') {
      trigger.classList.add('hidden');
      inline.classList.remove('hidden');
      buildWidget(inline);
      refresh();
    } else {
      inline.classList.add('hidden');
      trigger.addEventListener('click', openModal);
      const closeBtn = $('#btn-close-captcha');
      if (closeBtn) closeBtn.addEventListener('click', () => closeModal());
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
      });
      document.addEventListener('keydown', (e) => {
        if (modal.classList.contains('hidden')) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          closeModal();
        } else if (e.key === 'Tab') {
          // 简单焦点陷阱：仅在弹层内循环
          const focusable = $$('button, input, [tabindex]:not([tabindex="-1"])', modal).filter(
            (el) => !el.disabled && el.offsetParent !== null,
          );
          if (focusable.length === 0) return;
          const first = focusable[0],
            last = focusable[focusable.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      });
    }
  }

  // ---------- 验证码获取与渲染 ----------

  async function refresh() {
    if (!state.widgetMounted) return;
    // 上一次 check 已通过则不再自动刷新（除非用户显式点刷新/切换类型）
    state.captcha = null;
    state.clicks = [];
    state.clickTimes = [];
    state.clickStart = 0;
    state.captchaVerification = null;
    state.verified = false;
    updateLoginState();
    const panel = $('#captcha-panel');
    if (!panel) return;
    panel.innerHTML = `<div class="cap-status">加载中…</div>`;
    const resp = await api('/captcha/get', { captchaType: state.mode });
    log(`/captcha/get`, { captchaType: state.mode }, resp);
    if (resp.repCode !== '0000') {
      panel.innerHTML = `<div class="cap-fail">获取验证码失败：${resp.repMsg}</div>`;
      return;
    }
    state.captcha = resp.repData;
    if (state.mode === 'blockPuzzle') renderBlockPuzzle();
    else renderClickWord();
  }

  // ---------- 滑动拼图 ----------

  function renderBlockPuzzle() {
    const c = state.captcha;
    $('#captcha-panel').innerHTML = `
      <div class="cap-status" id="cap-status">请拖动滑块完成拼图</div>
      <div class="cap-canvas" id="cap-canvas" style="width:${IMG_W}px;height:${IMG_H}px">
        <img class="cap-bg" src="data:image/png;base64,${c.originalImageBase64}" draggable="false" alt="拼图底图"/>
        <img class="cap-piece" id="cap-piece" src="data:image/png;base64,${c.jigsawImageBase64}" draggable="false" alt="拼图块"/>
        <div class="cap-mask" id="cap-mask"></div>
      </div>
      <div class="cap-track" id="cap-track">
        <div class="cap-handle" id="cap-handle" role="slider" aria-label="拖动滑块完成拼图" aria-valuemin="0" aria-valuemax="${IMG_W}"><span>&#10148;</span></div>
        <div class="cap-track-hint" id="cap-hint">按住滑块，拖动完成上方拼图</div>
      </div>`;
    bindDrag();
  }

  function bindDrag() {
    const canvas = $('#cap-canvas');
    const piece = $('#cap-piece');
    const track = $('#cap-track');
    const handle = $('#cap-handle');
    const hint = $('#cap-hint');
    const status = $('#cap-status');
    const maxDx = IMG_W - (piece.naturalWidth || piece.width || 94);
    let dragging = false,
      startX = 0,
      dx = 0,
      startTime = 0,
      lastSample = 0;
    const points = [];

    const pushPoint = (force = false) => {
      const now = performance.now();
      const t = Math.max(0, Math.round(now - startTime));
      if (!force && now - lastSample < 10) return;
      lastSample = now;
      let y = 0;
      try {
        const rect = canvas.getBoundingClientRect();
        y = Math.round(rect.height ? rect.height / 2 : 0);
      } catch (e) {
        y = 0;
      }
      points.push({ x: Math.round(dx), y, t });
      if (points.length > 280) points.splice(1, 40);
    };

    handle.addEventListener('pointerdown', (e) => {
      if (state.verified) return;
      dragging = true;
      startTime = performance.now();
      lastSample = 0;
      points.length = 0;
      pushPoint(true);
      startX = e.clientX - dx;
      try {
        handle.setPointerCapture(e.pointerId);
      } catch (err) { /* ignore */ }
      hint.textContent = '';
      status.textContent = '正在采集拖动轨迹…';
      status.className = 'cap-status';
    });
    handle.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      dx = Math.max(0, Math.min(maxDx, e.clientX - startX));
      piece.style.left = dx + 'px';
      handle.style.left = dx + 'px';
      handle.setAttribute('aria-valuenow', String(Math.round(dx)));
      pushPoint();
    });
    const finish = async () => {
      if (!dragging) return;
      dragging = false;
      pushPoint(true);
      // 如果用户拖动极快导致采样点不足，仍提交真实轨迹由服务端按阈值裁决
      const raw = JSON.stringify({ x: dx, y: 5.0 });
      const pointJson = moonAES.aesEncrypt(raw, state.captcha.secretKey);
      const resp = await api('/captcha/check', {
        captchaType: 'blockPuzzle',
        token: state.captcha.token,
        pointJson,
        track: points,
      });
      log(
        '/captcha/check',
        { captchaType: 'blockPuzzle', token: short(state.captcha.token), pointJson: '…', trackPoints: points.length },
        resp,
        `x=${Math.round(dx)}`,
      );
      handleCheckResult(resp, raw, status, canvas);
    };
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
  }

  // ---------- 文字点选 ----------

  function renderClickWord() {
    const c = state.captcha;
    const words = (c.wordList || []).map((w) => `【${w}】`).join('');
    $('#captcha-panel').innerHTML = `
      <div class="cap-status" id="cap-status">请按顺序点击：<b>${words}</b></div>
      <div class="cap-canvas" id="cap-canvas" style="width:${IMG_W}px;height:${IMG_H}px">
        <img class="cap-bg" src="data:image/png;base64,${c.originalImageBase64}" draggable="false" alt="文字点选底图"/>
        ${(c.wordPositions || [])
          .map(
            (p) => `<span class="cap-word" style="left:${p.x}px;top:${p.y}px;transform:translate(-50%,-50%) rotate(${p.rotate}deg);color:rgb(${p.color.join(',')})">${p.word}</span>`,
          )
          .join('')}
        <div class="cap-mask" id="cap-mask"></div>
        <div id="cap-markers"></div>
      </div>`;
    const canvas = $('#cap-canvas');
    canvas.addEventListener('pointerdown', onClickWordClick);
  }

  async function onClickWordClick(e) {
    if (state.verified) return;
    const canvas = $('#cap-canvas');
    const rect = canvas.getBoundingClientRect();
    const x = Math.round(e.clientX - rect.left);
    const y = Math.round(e.clientY - rect.top);
    if (x < 0 || y < 0 || x > IMG_W || y > IMG_H) return;
    if (state.clicks.length === 0) state.clickStart = performance.now();
    state.clicks.push({ x, y });
    state.clickTimes = state.clickTimes || [];
    state.clickTimes.push({ x, y, t: Math.max(0, Math.round(performance.now() - state.clickStart)) });
    const marker = document.createElement('div');
    marker.className = 'cap-marker';
    marker.style.left = x + 'px';
    marker.style.top = y + 'px';
    marker.textContent = state.clicks.length;
    $('#cap-markers').appendChild(marker);
    const need = state.captcha.wordList.length;
    if (state.clicks.length < need) return;
    canvas.removeEventListener('pointerdown', onClickWordClick);
    const raw = JSON.stringify(state.clicks);
    const pointJson = moonAES.aesEncrypt(raw, state.captcha.secretKey);
    const status = $('#cap-status');
    const resp = await api('/captcha/check', {
      captchaType: 'clickWord',
      token: state.captcha.token,
      pointJson,
      track: state.clickTimes,
    });
    log(
      '/captcha/check',
      { captchaType: 'clickWord', token: short(state.captcha.token), pointJson: '…', trackPoints: state.clickTimes.length },
      resp,
      `${state.clicks.length} 个点击`,
    );
    state.clickTimes = [];
    handleCheckResult(resp, raw, status, canvas);
  }

  // ---------- check 结果与登录 ----------

  function handleCheckResult(resp, rawPointJson, status, canvas) {
    if (resp.repCode === '0000') {
      state.verified = true;
      state.captchaVerification = moonAES.aesEncrypt(
        state.captcha.token + '---' + rawPointJson,
        state.captcha.secretKey,
      );
      status.textContent = '✓ 验证成功';
      status.className = 'cap-status ok';
      canvas.classList.add('cap-success');
      const mask = $('#cap-mask');
      if (mask) mask.style.display = 'block';
      updateLoginState();
      if (uiMode === 'popup') {
        setTimeout(() => closeModal(), 450);
      }
    } else if (resp.repCode === '6114') {
      status.textContent = `✗ ${resp.repMsg}（轨迹校验未通过，正在刷新）`;
      status.className = 'cap-status bad';
      canvas.classList.add('cap-fail');
      setTimeout(refresh, 700);
    } else {
      status.textContent = `✗ ${resp.repMsg}`;
      status.className = 'cap-status bad';
      canvas.classList.add('cap-fail');
      setTimeout(refresh, 700);
    }
  }

  function updateLoginState() {
    const btn = $('#btn-login');
    const tip = $('#captcha-tip');
    const trigger = $('#btn-open-captcha');
    if (btn) btn.disabled = !state.verified;
    if (tip) tip.textContent = state.verified ? '验证码校验通过，可以登录' : '请先完成验证码';
    if (trigger) {
      trigger.textContent = state.verified ? '✓ 已完成人机验证（点击重新验证）' : '点击进行人机验证';
      trigger.classList.toggle('verified', state.verified);
    }
  }

  function mountPostLogin() {
    $('#btn-login').addEventListener('click', async () => {
      const username = $('#username').value.trim();
      const password = $('#password').value;
      const msg = $('#login-msg');
      if (!username || !password) {
        msg.textContent = '请输入用户名和密码';
        msg.className = 'msg bad';
        return;
      }
      const resp = await api('/login', {
        username,
        password,
        captchaVerification: state.captchaVerification,
      });
      log('/login', { username, password: '***', captchaVerification: '…' }, {
        repCode: resp.ok ? '0000' : '0001',
        repMsg: resp.message,
      });
      if (resp.ok) {
        $('#login-card').classList.add('hidden');
        const done = $('#done-card');
        done.classList.remove('hidden');
        $('#done-text').textContent = resp.message;
      } else {
        msg.textContent = resp.message;
        msg.className = 'msg bad';
        refresh();
      }
    });

    $('#btn-again').addEventListener('click', () => {
      $('#done-card').classList.add('hidden');
      $('#login-card').classList.remove('hidden');
      $('#login-msg').textContent = '';
      state.verified = false;
      state.captchaVerification = null;
      updateLoginState();
      if (uiMode === 'embed') refresh();
    });
  }

  function short(s) {
    return s ? s.slice(0, 8) + '…' : s;
  }

  mountUI();
  mountPostLogin();
})();
