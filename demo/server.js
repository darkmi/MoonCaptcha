'use strict';
/**
 * MoonCaptcha 行为验证码演示服务（Node.js，零外部依赖）。
 *
 * 端点（协议对齐 AJ-Captcha）：
 *   POST /captcha/get     { captchaType: "blockPuzzle" | "clickWord" }
 *   POST /captcha/check   { captchaType, token, pointJson }
 *   POST /captcha/verify  { captchaVerification }
 *   POST /login           { username, password, captchaVerification }
 *   GET  /*               静态文件（public/）
 *
 * 启动：node demo/server.js   →  http://localhost:3000
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { decodePNG } = require('./lib/png');
const captcha = require('./lib/captcha');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const ASSET_DIR = path.join(__dirname, 'assets');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

function listPNG(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.png'))
    .map((f) => decodePNG(fs.readFileSync(path.join(dir, f))));
}

const store = {
  cache: new captcha.TTLCache(),
  backgrounds: listPNG(path.join(ASSET_DIR, 'backgrounds')),
  sliders: listPNG(path.join(ASSET_DIR, 'sliders')),
  clickBackgrounds: listPNG(path.join(ASSET_DIR, 'click')),
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 5 * 1024 * 1024) reject(new Error('body too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function send(res, status, type, body) {
  res.writeHead(status, { 'Content-Type': type });
  res.end(body);
}

function sendJSON(res, obj) {
  send(res, 200, 'application/json; charset=utf-8', JSON.stringify(obj));
}

function clientIdFor(req) {
  return crypto
    .createHash('sha256')
    .update((req.socket.remoteAddress || '') + '|' + (req.headers['user-agent'] || ''))
    .digest('hex')
    .slice(0, 24);
}

function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function handle(req, res) {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname.startsWith('/captcha/') && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}');
    body.clientId = body.clientId || clientIdFor(req);
    const action = url.pathname.slice('/captcha/'.length);
    if (action === 'get') {
      if (body.captchaType === 'blockPuzzle') return sendJSON(res, captcha.getBlockPuzzle(store));
      if (body.captchaType === 'clickWord') return sendJSON(res, captcha.getClickWord(store));
      if (body.captchaType === 'graphic') return sendJSON(res, captcha.getGraphic(store));
      return sendJSON(res, { repCode: '0011', repMsg: 'captchaType不能为空' });
    }
    if (action === 'check') {
      let r;
      if (body.captchaType === 'graphic') r = captcha.checkGraphic(store, body);
      else if (body.captchaType === 'clickWord') r = captcha.checkClickWord(store, body);
      else r = captcha.checkBlockPuzzle(store, body);
      return sendJSON(res, r);
    }
    if (action === 'verify') {
      return sendJSON(res, captcha.verify(store, body.captchaVerification, body.clientId));
    }
    return send(res, 404, 'text/plain', 'not found');
  }
  // 图形验证码无 JS 回退页面（表单直接提交，禁用脚本也可完成验证）
  if (url.pathname === '/graphic' && req.method === 'GET') {
    const created = captcha.getGraphic(store);
    if (created.repCode !== '0000') {
      return send(res, 200, 'text/html; charset=utf-8', `<!doctype html><meta charset="utf-8"><p>图形验证码生成失败：${escHtml(created.repMsg)}</p>`);
    }
    const d = created.repData;
    const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MoonCaptcha 图形验证码（无 JS 回退）</title>
<style>body{font-family:system-ui,sans-serif;background:#f7fafc;padding:24px}form{background:#fff;padding:20px;border-radius:12px;max-width:360px;margin:auto;box-shadow:0 8px 24px #0002}input,button{height:38px;font-size:15px;margin-top:10px;width:100%;box-sizing:border-box}img{display:block;margin:8px 0;width:100%;max-width:320px}button{background:#667eea;color:#fff;border:0;border-radius:8px}</style></head>
<body><form method="post" action="/graphic/verify">
<h2>图形验证码（无 JavaScript）</h2>
<p>请辨认图片中的 4 个字符并输入：</p>
<img src="data:image/png;base64,${d.originalImageBase64}" alt="图形验证码，请辨认其中的字符"/>
<input type="hidden" name="token" value="${d.token}"/>
<input type="text" name="code" autocomplete="off" maxlength="8" aria-label="验证码" required/>
<button type="submit">提交验证</button>
<p><a href="/graphic">看不清？刷新图形验证码</a> · <a href="/">返回行为验证码演示</a></p>
</form></body></html>`;
    return send(res, 200, 'text/html; charset=utf-8', html);
  }
  if (url.pathname === '/graphic/verify' && req.method === 'POST') {
    const rawBody = await readBody(req);
    const form = new URLSearchParams(rawBody);
    const r = captcha.checkGraphic(store, {
      token: form.get('token') || '',
      code: form.get('code') || '',
      clientId: clientIdFor(req),
    });
    const ok = r.repCode === '0000';
    const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>图形验证码结果</title>
<style>body{font-family:system-ui,sans-serif;background:#f7fafc;padding:24px}.card{background:#fff;padding:20px;border-radius:12px;max-width:360px;margin:auto;box-shadow:0 8px 24px #0002}a{display:block;margin-top:12px}</style></head>
<body><div class="card"><h2>${ok ? '验证通过' : '验证失败'}</h2><p>${ok ? '图形验证码二次校验已通过（无 JS 场景）。' : escHtml(r.repMsg || '验证失败')}</p><a href="/graphic">再来一次</a><a href="/">返回行为验证码演示</a></div></body></html>`;
    return send(res, 200, 'text/html; charset=utf-8', html);
  }
  if (url.pathname === '/login' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}');
    if (!body.username || !body.password) {
      return sendJSON(res, { ok: false, message: '用户名和密码不能为空' });
    }
    const v = captcha.verify(store, body.captchaVerification, clientIdFor(req));
    if (v.repCode !== '0000') {
      return sendJSON(res, { ok: false, message: `二次校验失败（repCode=${v.repCode}）：${v.repMsg}` });
    }
    return sendJSON(res, { ok: true, message: `欢迎，${body.username}！验证码二次校验通过。` });
  }
  // 静态文件
  let file = url.pathname === '/' ? '/index.html' : url.pathname;
  file = path.normalize(file).replace(/^([.][.][/\\])+/, '');
  const full = path.join(PUBLIC_DIR, file);
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
    return send(res, 404, 'text/plain; charset=utf-8', '404 not found');
  }
  send(res, 200, MIME[path.extname(full)] || 'application/octet-stream', fs.readFileSync(full));
}

http
  .createServer((req, res) => {
    handle(req, res).catch((e) => {
      sendJSON(res, { repCode: '9999', repMsg: '服务器内部异常: ' + e.message });
    });
  })
  .listen(PORT, () => {
    console.log(`MoonCaptcha demo server: http://localhost:${PORT}`);
    console.log(
      `assets: ${store.backgrounds.length} backgrounds, ${store.sliders.length} sliders, ${store.clickBackgrounds.length} click images`,
    );
  });
