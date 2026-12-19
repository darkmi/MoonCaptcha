# MoonCaptcha 行为验证码演示（Web 登录页）

基于 Web 的登录测试页面，演示：

- 行为验证码：**滑动拼图（blockPuzzle）**、**文字点选（clickWord）**；
- UI 两种接入：默认**弹出式**浮层与 `/?ui=embed` **嵌入式**；
- **轨迹校验**（前端采集 pointermove 采样点，后端校验采样密度/耗时/终点/瞬移）；
- **图形验证码回退**（`/graphic` 无 JavaScript 表单页，服务端点阵绘制 + 一次性校验）；
- 默认随机源为 Node `crypto` CSPRNG，二次校验凭证原子消费并绑定客户端。

```
demo/
├── server.js          # Node.js HTTP 服务（零外部依赖，Node ≥ 18）
├── test-e2e.js        # 端到端 + 安全回归测试（26 项）
├── lib/
│   ├── png.js         # 极简 PNG 编解码器（Node 内置 zlib 实现）
│   └── captcha.js     # 行为/图形验证码的 get / check / verify 实现
├── public/
│   ├── index.html     # 登录页（弹出式浮层 + 嵌入式挂载点）
│   ├── app.js         # 验证码组件、轨迹采集、弹层交互与登录逻辑
│   ├── aes.js         # 浏览器端 AES-128/ECB/PKCS7（WebCrypto 不支持 ECB）
│   └── style.css
└── assets/            # 底图与模板（复制自 AJ-Captcha，Apache-2.0）
    ├── backgrounds/   # 滑动拼图底图 310×155
    ├── sliders/       # 滑块模板 94×310（透明画布）
    └── click/         # 点选底图 310×155
```

## 运行

```bash
node demo/server.js
# → http://localhost:3000（可用 PORT 环境变量覆盖）
```

打开页面后：点击“点击进行人机验证”打开弹出式浮层 → 选择验证模式 → 完成验证（拖动滑块 / 按顺序点击文字）→ 输入任意用户名密码 → 登录。右侧协议日志实时展示 `get / check / verify` 的请求与 `repCode` 应答。

其他入口：

- `http://localhost:3000/?ui=embed`：嵌入式 UI 演示；
- `http://localhost:3000/graphic`：图形验证码无 JS 回退演示；
- `http://localhost:3000/e2e-drag.html`：真实浏览器内的滑块拖拽/轨迹校验端到端测试页；
- `node demo/test-e2e.js`：运行 26 项端到端与安全回归测试。

## 演示的协议要点（与 AJ-Captcha 字节级兼容）

| 环节 | 行为 |
| --- | --- |
| `POST /captcha/get` | 服务端随机底图 + 抠图（blockPuzzle）或分列布点（clickWord），坐标存缓存（TTL 120s），返回 `token` 与 `secretKey` |
| `POST /captcha/check` | token **一次性**；前端提交 `AES-ECB(pointJson)`；滑动容差 `|Δx|≤5` 且 **y 严格相等**；点选逐点容差 ±25px；通过后生成二次校验凭证（TTL 180s） |
| 行为轨迹 | `check` 请求携带 `track` 采样点；服务端校验点数、耗时、时间单调、跳跃与终点一致性，异常返回 6114 |
| `POST /login` → `verify` | 业务侧二次校验；凭证原子取出并删除、绑定 clientId，重放返回 6110 |
| `captchaVerification` | 由**前端本地**构造 `AES(token + "---" + pointJson)`（依赖 ECB 确定性，与 AJ-Captcha 前端行为一致） |
| `POST /captcha/get` `graphic` | 图形验证码：服务端 CSPRNG 选字 + 点阵绘制 PNG + 噪声，仅返回 token 与图片，答案只存缓存 |
| `GET /graphic` / `POST /graphic/verify` | 不依赖 JavaScript 的 HTML 表单回退接入 |

## 已验证

- `node demo/test-e2e.js`：26/26 通过（CSPRNG 形状、轨迹通过/缺少轨迹 6114、跨客户端 verify 拒绝、重放 6110、clickWord 带点击轨迹、图形验证码错误/正确/大小写、无 JS 表单页、弹层/嵌入式静态契约）
- MoonBit 核心：`moon test` 94/94 通过（含 CSPRNG 默认服务、轨迹校验、图形验证码、客户端绑定回归测试）
- 浏览器真实输入实测：弹出式浮层开关与 ESC/遮罩关闭、拖拽滑块带轨迹通过、点选带点击轨迹通过、登录二次校验通过
- 浏览器指针事件 E2E：`/e2e-drag.html` 在 iframe 内打开弹出式浮层并向真实滑块派发带 260ms+ 轨迹的 pointerdown/move/up，完成 check 成功并自动关闭浮层（显示 `PASS`）

## 与真实实现的差异（演示简化）

- **`wordPositions` 演示专用字段**：真实 MoonBit 核心把文字烧录进图片，不回传坐标；Node 演示为免内置字体而用 DOM 渲染文字，坐标随 get 响应下发（仅供本地演示，生产请使用 MoonBit 核心或提供服务端 TTF 字体）
- 底图输出 PNG（AJ-Captcha 为 JPG，体积更小）；Node 演示未加水印与频控，MoonBit 核心已含频控/水印
- 服务端为 Node 参考实现；生产形态是 MoonBit 核心编译到 WASM/JS/Native（见 `docs/migration-design.md` 里程碑 M4），两者协议语义一致

## 资源版权

`demo/assets/` 下的底图与模板复制自 [AJ-Captcha](https://gitee.com/belief-team/captcha)（Apache-2.0），仅作演示用途。
