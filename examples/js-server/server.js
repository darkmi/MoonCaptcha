'use strict';
/**
 * MoonCaptcha JS 目标 HTTP 服务示例。
 *
 * 宿主只做 HTTP ↔ JSON 搬运：验证码生成、AES 校验、坐标比对、
 * 缓存、频控全部由 MoonBit 核心完成（moon build --target js 产物）。
 *
 * 启动：
 *   node examples/js-server/build.js
 *   node examples/js-server/server.js [port]
 *
 * 可选环境变量：
 *   MOONCAPTCHA_FONT  TTF 字体路径——提供后 clickWord 文字烧录到底图
 *                     （如 AJ-Captcha 自带的 WenQuanZhengHei.ttf）
 *   MOONCAPTCHA_CLIENT_ID  调试时固定 client_id（默认按远程地址）
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

// 加载 MoonBit 核心（构建产物；加载即完成全局状态初始化）
const moon = require(path.join(__dirname, 'build', 'moonbit_lib.cjs'));

const PORT = Number(process.argv[2] || process.env.PORT || 3300);

// 初始化：可带字体
const fontPath = process.env.MOONCAPTCHA_FONT;
let fontB64 = '';
if (fontPath) {
  fontB64 = fs.readFileSync(fontPath).toString('base64');
  console.log(`font: ${fontPath}`);
}
const initResp = moon.js_captcha_init(fontB64);
if (!initResp.startsWith('OK')) {
  console.error('init failed:', initResp);
  process.exit(1);
}

function clientId(req) {
  if (process.env.MOONCAPTCHA_CLIENT_ID) return process.env.MOONCAPTCHA_CLIENT_ID;
  return req.socket.remoteAddress || '';
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1024 * 1024) reject(new Error('body too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function sendHtml(res, html) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

const server = http.createServer(async (req, res) => {
  const pathname = req.url.split('?')[0];
  // 图形验证码无 JS 表单回退：与 demo 保持同一入口语义，核心逻辑仍由 MoonBit 引擎执行
  if (req.method === 'GET' && pathname === '/graphic') {
    let created;
    try {
      created = JSON.parse(moon.js_captcha_get(JSON.stringify({ kind: 'graphic', clientId: clientId(req) })));
    } catch (e) {
      return sendHtml(res, `<!doctype html><meta charset="utf-8"><p>graphic init failed: ${escHtml(e.message)}</p>`);
    }
    if (created.repCode !== '0000') {
      return sendHtml(res, `<!doctype html><meta charset="utf-8"><p>图形验证码生成失败：${escHtml(created.repMsg || created.repCode)}</p>`);
    }
    const d = created.repData;
    return sendHtml(res, `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MoonCaptcha 图形验证码（无 JS 回退）</title>
<style>body{font-family:system-ui,sans-serif;background:#f7fafc;padding:24px}form{background:#fff;padding:20px;border-radius:12px;max-width:360px;margin:auto;box-shadow:0 8px 24px #0002}input,button{height:38px;font-size:15px;margin-top:10px;width:100%;box-sizing:border-box}img{display:block;margin:8px 0;width:100%;max-width:320px}button{background:#667eea;color:#fff;border:0;border-radius:8px}</style></head>
<body><form method="post" action="/graphic/verify">
<h2>图形验证码（无 JavaScript）</h2>
<p>请辨认图片中的 4 个字符并输入：</p>
<img src="data:image/png;base64,${d.originalImageBase64}" alt="图形验证码，请辨认其中的字符"/>
<input type="hidden" name="token" value="${d.token}"/>
<input type="text" name="code" autocomplete="off" maxlength="8" aria-label="验证码" required/>
<button type="submit">提交验证</button>
<p><a href="/graphic">看不清？刷新图形验证码</a></p>
</form></body></html>`);
  }
  if (req.method === 'POST' && pathname === '/graphic/verify') {
    const raw = await readBody(req);
    const form = new URLSearchParams(raw);
    let checked;
    try {
      checked = JSON.parse(moon.js_captcha_check(JSON.stringify({
        kind: 'graphic',
        token: form.get('token') || '',
        pointJson: form.get('code') || '',
        clientId: clientId(req),
      })));
    } catch (e) {
      checked = { repCode: '9999', repMsg: 'exception: ' + e.message };
    }
    const ok = checked.repCode === '0000';
    return sendHtml(res, `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>图形验证码结果</title>
<style>body{font-family:system-ui,sans-serif;background:#f7fafc;padding:24px}.card{background:#fff;padding:20px;border-radius:12px;max-width:360px;margin:auto;box-shadow:0 8px 24px #0002}a{display:block;margin-top:12px}</style></head>
<body><div class="card"><h2>${ok ? '验证通过' : '验证失败'}</h2><p>${ok ? '图形验证码二次校验已通过（无 JS 场景）。' : escHtml(checked.repMsg || '验证失败')}</p><a href="/graphic">再来一次</a></div></body></html>`);
  }
  const route = req.method + ' ' + pathname;
  let payload = '{}';
  if (req.method === 'POST') payload = (await readBody(req)) || '{}';
  let out;
  try {
    // 把远程地址并入请求体作为 client_id（应用可改为 ip+UA 哈希）
    const merged = JSON.stringify({ ...JSON.parse(payload), clientId: clientId(req) });
    switch (route) {
      case 'POST /captcha/get':
        out = moon.js_captcha_get(merged);
        break;
      case 'POST /captcha/check':
        out = moon.js_captcha_check(merged);
        break;
      case 'POST /captcha/verify':
        out = moon.js_captcha_verify(merged);
        break;
      case 'GET /health':
        out = JSON.stringify({ ok: true, engine: 'moonbit' });
        break;
      default:
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ repCode: '404', repMsg: 'not found' }));
        return;
    }
  } catch (e) {
    out = JSON.stringify({ repCode: '9999', repMsg: 'exception: ' + e.message });
  }
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(out);
});

server.listen(PORT, () => {
  console.log(`MoonCaptcha js-server (MoonBit engine): http://localhost:${PORT}`);
  console.log('endpoints: POST /captcha/get | /captcha/check | /captcha/verify');
});
