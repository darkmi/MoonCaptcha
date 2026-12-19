# MoonCaptcha 安全设计与验收说明

本文记录 MoonCaptcha 的安全边界、随机源策略、二次校验与轨迹校验机制，以及针对历史驳回意见的修复点。

## 1. 随机源与令牌

- **生产默认 CSPRNG**：`CaptchaService::new()` 使用 `Rng::from_secure_source()`，底层每次随机取值直接调用平台安全随机源 `@env.rand`（WASM/WASI `random_get`、JS `crypto.getRandomValues`、Native OS 熵源）。不再使用“安全种子 + splitmix64”构造生产随机源。
- **公开输出不可反推**：splitmix64 的可逆混合函数不再参与 token、坐标、secretKey 或验证码字符生成；公开的 `token = rng.uuid()` 是两次独立的 128 位 CSPRNG 输出，与答案生成互不共享可逆状态。
- **Fail closed**：`@env.rand` 不可用时 `Rng::has_failed()` 置位，`get` 返回 6115（`安全随机源不可用`），不签发 token、不写缓存。已删除时间戳降级路径。
- **测试专用确定性 RNG**：`Rng::new(seed)` / `Rng::of(seed)` 仍保留用于可复现测试；`CaptchaService::with_rng` 仅用于测试注入，生产不得使用。

## 2. 二次校验

- `get` 返回的 `secretKey` 是 AJ-Captcha 协议兼容字段，**按公开数据处理，不作为认证秘密**；安全性来自服务端缓存中的答案与一次性状态。
- `check` 与 `verify` 使用缓存原子 `take(key)`：先判断 TTL，再一次性取出并删除，避免“先 get/exists 再 delete”的并发重放窗口。Node 演示中 `TTLCache.take()` 同样原子消费。
- 二次校验缓存值为结构化元数据 `{token, captchaType, clientId}`；`verify` 校验类型与客户端上下文匹配后才通过，不匹配或已消费均返回 6110。
- token 与二次校验凭证均为一次性、有限 TTL（默认 120s / 180s）；过期或重放均失败。

## 3. 行为轨迹校验

- 前端在 `pointerdown/pointermove/pointerup` 与点击事件中采集 `{x, y, t}` 采样，随 `check` 提交 `track`。
- 后端 `src/service/trajectory.mbt` 与 `demo/lib/captcha.js` 校验：
  - 点数（默认至少 4，最多 300）、总耗时（默认至少 200ms）、时间戳单调递增；
  - 坐标范围、单步位移上限（拒绝瞬移/大跳变）、时间戳不能完全恒定；
  - 滑动终点必须与提交的最终坐标一致（误差 ≤10px）；
  - 点选轨迹覆盖期望点击数且存在真实点击间隔。
- 轨迹校验默认开启（`CaptchaConfig.track_required = true`），失败返回 6114 并计入失败频控。旧版 AJ 客户端可通过配置显式关闭。

## 4. 图形验证码回退

- MoonBit 核心新增 `CaptchaKind::Graphic`（`src/service/graphic_captcha.mbt`），Node 演示新增 `getGraphic/checkGraphic`：
  - 使用 CSPRNG 选字（默认 16 字符无易混字符集、4 位）；
  - 服务端点阵绘制 PNG + 随机噪声/干扰线，不依赖外部字体与脚本；
  - `get` 响应只含图片与 token，答案仅保存在服务端缓存；
  - `check` 规范化（去空白、转大写）后常量流程比较，token 一次性消费；
  - Node 演示提供 `GET /graphic` + `POST /graphic/verify` 无 JavaScript 表单页面，禁用脚本也可完成验证。

## 5. UI 接入

- Node 演示默认使用**弹出式**浮层（`role="dialog"`、`aria-modal="true"`、焦点陷阱、ESC/遮罩关闭、关闭后恢复焦点、移动端底部抽屉样式），并支持 `?ui=embed` **嵌入式**模式；两种模式复用同一套 get/check/verify 与轨迹采集逻辑。

## 6. 浏览器自动化验证

- `demo/public/e2e-drag.html` 在真实浏览器 iframe 中打开弹出式浮层，对滑块派发带时间间隔的 pointerdown/pointermove/pointerup 事件，验证轨迹采集、check 成功与浮层自动关闭；
- `demo/test-e2e.js` 使用动态空闲端口并等待子进程退出，26 项 HTTP/安全/UI 检查稳定可复现；
- MoonBit 核心已在 WASM 与 Native 目标各通过 94 项测试，JS 目标示例服务通过 11 项 E2E。

## 7. 已知边界

- `demo/lib/captcha.js` 的 `wordPositions` 是 Node 演示为免内置字体而保留的演示字段，生产请使用 MoonBit 核心（文字烧录进图片）或为演示接入服务端字体；生产响应不得返回答案坐标。
- 轨迹校验是启发式风控，不替代服务端一次性凭证、频控与业务侧会话校验；阈值为 `CaptchaConfig` 可调项。
- Node 演示未实现频控与水印，生产安全默认值在 MoonBit 核心中提供。
