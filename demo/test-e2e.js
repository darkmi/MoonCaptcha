'use strict';
/**
 * MoonCaptcha demo 端到端测试（零外部依赖）：
 *   node demo/test-e2e.js
 * 覆盖：
 * - CSPRNG 令牌/密钥、blockPuzzle/clickWord 轨迹校验与二次校验绑定/防重放
 * - 图形验证码回退（JSON + 无 JS 表单页面）
 * - 弹出式 UI 静态契约（dialog/aria-modal/触发按钮/嵌入式入口）
 */
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const { spawn } = require('child_process');
const fs = require('fs');
const { decodePNG } = require('./lib/png');
const captcha = require('./lib/captcha');

let PORT = Number(process.env.DEMO_TEST_PORT || 0);
let BASE = '';
const ASSETS = path.join(__dirname, 'assets');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

function aesEncrypt(content, key) {
  const c = crypto.createCipheriv('aes-128-ecb', Buffer.from(key, 'utf8'), null);
  return Buffer.concat([c.update(Buffer.from(content, 'utf8')), c.final()]).toString('base64');
}

function humanTrack(finalX) {
  const mid = Math.floor(finalX / 2);
  return [
    { x: 0, y: 20, t: 0 },
    { x: 10, y: 20, t: 55 },
    { x: mid, y: 20, t: 120 },
    { x: finalX - 2, y: 20, t: 190 },
    { x: finalX, y: 20, t: 260 },
  ];
}

const results = [];
function check(name, cond) {
  results.push([name, !!cond]);
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name);
}

function listPNG(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.png'))
    .map((f) => decodePNG(fs.readFileSync(path.join(dir, f))));
}

async function postJSON(pathname, body) {
  const r = await fetch(BASE + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
}

async function waitServer(child) {
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) {
      throw new Error(`demo server exited early with code ${child.exitCode}`);
    }
    try {
      const r = await fetch(BASE + '/');
      if (r.ok) return;
    } catch (e) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error('demo server did not start');
}

function testLibraryDirect() {
  // 直接验证 Node 参考实现的 CSPRNG、轨迹与图形回退（不经过 HTTP）
  const store = {
    cache: new captcha.TTLCache(),
    backgrounds: listPNG(path.join(ASSETS, 'backgrounds')),
    sliders: listPNG(path.join(ASSETS, 'sliders')),
    clickBackgrounds: listPNG(path.join(ASSETS, 'click')),
  };
  const g = captcha.getBlockPuzzle(store);
  check('lib: getBlockPuzzle 0000', g.repCode === '0000');
  const d = g.repData;
  check('lib: token 32 hex (CSPRNG)', /^[0-9a-f]{32}$/.test(d.token));
  check('lib: secretKey 16 位', d.secretKey.length === 16);
  const stored = JSON.parse(store.cache.get('RUNNING:CAPTCHA:' + d.token));
  const raw = JSON.stringify({ x: stored.x, y: 5.0 });
  const pointJson = aesEncrypt(raw, d.secretKey);
  // 缺轨迹 → 6114
  const noTrack = captcha.checkBlockPuzzle(store, { token: d.token, pointJson });
  check('lib: 缺少轨迹 → 6114', noTrack.repCode === '6114');

  // 新 token 带轨迹通过
  const g2 = captcha.getBlockPuzzle(store);
  const d2 = g2.repData;
  const stored2 = JSON.parse(store.cache.get('RUNNING:CAPTCHA:' + d2.token));
  const raw2 = JSON.stringify({ x: stored2.x, y: 5.0 });
  const r2 = captcha.checkBlockPuzzle(store, {
    token: d2.token,
    pointJson: aesEncrypt(raw2, d2.secretKey),
    track: humanTrack(stored2.x),
    clientId: 'client-A',
  });
  check('lib: 合法轨迹 check → 0000', r2.repCode === '0000');
  const verification = aesEncrypt(d2.token + '---' + raw2, d2.secretKey);
  check(
    'lib: 跨客户端二次校验拒绝',
    captcha.verify(store, verification, 'client-B').repCode === '6110',
  );
  // 已被跨客户端消费，说明凭证原子销毁；新流程验证同客户端通过
  const g3 = captcha.getBlockPuzzle(store);
  const d3 = g3.repData;
  const stored3 = JSON.parse(store.cache.get('RUNNING:CAPTCHA:' + d3.token));
  const raw3 = JSON.stringify({ x: stored3.x, y: 5.0 });
  const r3 = captcha.checkBlockPuzzle(store, {
    token: d3.token,
    pointJson: aesEncrypt(raw3, d3.secretKey),
    track: humanTrack(stored3.x),
    clientId: 'client-A',
  });
  const ver3 = aesEncrypt(d3.token + '---' + raw3, d3.secretKey);
  check('lib: 同客户端 verify → 0000', r3.repCode === '0000' && captcha.verify(store, ver3, 'client-A').repCode === '0000');
  check('lib: verify 重放 → 6110', captcha.verify(store, ver3, 'client-A').repCode === '6110');

  // 图形验证码
  // 文字点选 get/check（回归：randomInt 范围必须为整数）
  const cw = captcha.getClickWord(store);
  check('lib: clickWord get 0000', cw.repCode === '0000' && cw.repData.wordList.length === 3);
  const cwd = cw.repData;
  const cwExpected = JSON.parse(store.cache.get('RUNNING:CAPTCHA:' + cwd.token));
  const cwClicked = cwExpected.map((p) => ({ x: p.x, y: p.y }));
  const cwPointJson = aesEncrypt(JSON.stringify(cwClicked), cwd.secretKey);
  const cwTrack = cwClicked.map((p, i) => ({ x: p.x, y: p.y, t: i * 150 }));
  const cwCheck = captcha.checkClickWord(store, {
    token: cwd.token,
    pointJson: cwPointJson,
    track: cwTrack,
    clientId: 'client-cw',
  });
  check('lib: clickWord 带点击轨迹 check → 0000', cwCheck.repCode === '0000');

  const gr = captcha.getGraphic(store);
  check('lib: graphic get 0000 且不含答案字段', gr.repCode === '0000' && !('answer' in gr.repData) && !('wordPositions' in gr.repData));
  const gd = gr.repData;
  const answer = store.cache.get('RUNNING:CAPTCHA:' + gd.token);
  check('lib: graphic 答案仅存服务端', typeof answer === 'string' && answer.length === 4);
  check(
    'lib: graphic 错误输入 → 6111',
    captcha.checkGraphic(store, { token: gd.token, code: 'ZZZZ' }).repCode === '6111',
  );
  const gr2 = captcha.getGraphic(store);
  const gd2 = gr2.repData;
  const ans2 = store.cache.get('RUNNING:CAPTCHA:' + gd2.token);
  const gc = captcha.checkGraphic(store, { token: gd2.token, code: ans2.toLowerCase() });
  check('lib: graphic 大小写不敏感通过', gc.repCode === '0000');
}

async function testHTTP() {
  const g = await postJSON('/captcha/get', { captchaType: 'blockPuzzle' });
  check('HTTP: get blockPuzzle → 0000', g.repCode === '0000');
  const d = g.repData;
  check('HTTP: token/密钥来自 CSPRNG 形状', /^[0-9a-f]{32}$/.test(d.token) && d.secretKey.length === 16);
  let solved = null;
  // 每次 get 的 x ∈ [200,216)，±5 容差下单个候选命中率约 69%；多轮重试避免概率波动
  const dxGuesses = [200, 207, 214];
  for (let attempt = 0; attempt < 12; attempt++) {
    const dx = dxGuesses[attempt % dxGuesses.length];
    const raw = JSON.stringify({ x: dx, y: 5.0 });
    const r = await postJSON('/captcha/check', {
      captchaType: 'blockPuzzle',
      token: d.token,
      pointJson: aesEncrypt(raw, d.secretKey),
      track: humanTrack(dx),
    });
    if (r.repCode === '0000') {
      solved = { raw, token: d.token, secretKey: d.secretKey };
      break;
    }
    // 坐标错误应是 6111；token 一次消耗后下一轮需重新 get
    const g2 = await postJSON('/captcha/get', { captchaType: 'blockPuzzle' });
    Object.assign(d, g2.repData);
  }
  check('HTTP: blockPuzzle 带轨迹 check 成功', !!solved);
  if (!solved) return;
  const ver = aesEncrypt(solved.token + '---' + solved.raw, solved.secretKey);
  const login = await postJSON('/login', {
    username: 'alice',
    password: 'pw',
    captchaVerification: ver,
  });
  check('HTTP: /login 二次校验通过', login.ok === true);
  const replay = await postJSON('/login', {
    username: 'alice',
    password: 'pw',
    captchaVerification: ver,
  });
  check('HTTP: 登录重放被拒绝', replay.ok === false);

  // 缺轨迹 6114：坐标需先命中（±5 容差），因此用候选 dx 依次尝试新 token
  let noTrackRep = '';
  for (let attempt = 0; attempt < 12; attempt++) {
    const dx = dxGuesses[attempt % dxGuesses.length];
    const gTrack = await postJSON('/captcha/get', { captchaType: 'blockPuzzle' });
    const dt = gTrack.repData;
    const rawT = JSON.stringify({ x: dx, y: 5.0 });
    const rNoTrack = await postJSON('/captcha/check', {
      captchaType: 'blockPuzzle',
      token: dt.token,
      pointJson: aesEncrypt(rawT, dt.secretKey),
    });
    noTrackRep = rNoTrack.repCode;
    if (noTrackRep === '6114') break;
  }
  check('HTTP: 缺少轨迹 → 6114', noTrackRep === '6114');

  // 文字点选 JSON API（回归：避免 randomInt 浮点区间报错）
  const cwGet = await postJSON('/captcha/get', { captchaType: 'clickWord' });
  check(
    'HTTP: clickWord get → 0000 且 wordList 3 项',
    cwGet.repCode === '0000' && cwGet.repData && cwGet.repData.wordList.length === 3,
  );

  // 图形验证码 JSON API
  const gr = await postJSON('/captcha/get', { captchaType: 'graphic' });
  check('HTTP: graphic get 0000 且不泄露答案', gr.repCode === '0000' && !('answer' in gr.repData));
  // 无 JS 表单页面
  const page = await fetch(BASE + '/graphic');
  const html = await page.text();
  check(
    'HTTP: /graphic 无 JS 表单页面',
    page.ok && html.includes('<form method="post" action="/graphic/verify"') && html.includes('data:image/png;base64,'),
  );
  const wrongForm = await fetch(BASE + '/graphic/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'token=bad&code=XXXX',
  });
  const wrongHtml = await wrongForm.text();
  check('HTTP: /graphic/verify 错误输入返回失败页', wrongForm.ok && wrongHtml.includes('验证失败'));

  // 弹出式 / 嵌入式 UI 静态契约
  const indexHtml = await (await fetch(BASE + '/')).text();
  check(
    'UI: 首页包含弹出式 dialog 与触发按钮',
    indexHtml.includes('id="captcha-modal"') &&
      indexHtml.includes('role="dialog"') &&
      indexHtml.includes('aria-modal="true"') &&
      indexHtml.includes('id="btn-open-captcha"') &&
      indexHtml.includes('?ui=embed'),
  );
  const appJs = await (await fetch(BASE + '/app.js')).text();
  check(
    'UI: JS 支持 popup/embed、ESC/遮罩关闭与轨迹采集',
    appJs.includes("get('ui') === 'embed'") &&
      appJs.includes("e.key === 'Escape'") &&
      appJs.includes('pushPoint') &&
      appJs.includes('track: points'),
  );
}

async function main() {
  if (!PORT) PORT = await getFreePort();
  BASE = `http://127.0.0.1:${PORT}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (c) => (logs += c));
  child.stderr.on('data', (c) => (logs += c));
  try {
    await waitServer(child);
    testLibraryDirect();
    await testHTTP();
  } finally {
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 1000);
      timer.unref();
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill();
    });
  }
  const passed = results.filter(([, ok]) => ok).length;
  console.log(`\n${passed}/${results.length} passed`);
  if (passed !== results.length) {
    console.error(logs);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error('E2E error:', e);
  process.exit(1);
});
