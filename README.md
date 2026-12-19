<div align="center">

# MoonCaptcha

**基于 MoonBit 的行为验证码组件**

**A Behavioral CAPTCHA Component Based on MoonBit**

![Language](https://img.shields.io/badge/language-MoonBit-9B4DFF)
![License](https://img.shields.io/badge/license-Apache_2.0-blue)
![Status](https://img.shields.io/badge/status-WIP-orange)
![PRs](https://img.shields.io/badge/PRs-welcome-brightgreen)

**简体中文 · [English](./README.en.md)**

</div>

---

### 项目简介

MoonCaptcha 是一个基于 [MoonBit](https://www.moonbitlang.com/) 的行为验证码组件，计划将 [AJ-Captcha](https://gitee.com/belief-team/captcha) 的行为验证码能力移植到 MoonBit 生态，为 Web 应用、移动端应用、管理后台、开放平台及各类业务接口提供可复用的交互式人机验证方案。

传统图形验证码要求用户辨认并输入扭曲的字符，操作成本高、体验差。MoonCaptcha 采用行为验证码：用户只需完成拼图滑动，或按指定顺序点击文字，即可完成验证，无需手动输入字符。前端负责采集用户行为及交互结果，后端对验证码令牌、答案、时效性和请求上下文进行二次校验，最终返回人机验证结果。

除行为验证码外，MoonCaptcha 继续保留图形验证码能力，用于不支持脚本执行、无障碍访问、嵌入式环境受限或业务仍依赖传统字符验证的场景。项目还将提供弹出式和嵌入式两种 UI 接入方式，使同一套验证逻辑能够适配登录弹窗、表单页面、独立验证页及移动端界面。

### 核心特性

**🧩 多种验证方式**

- **滑动拼图**：拖动滑块，将拼图块对准底图缺口即可完成验证；
- **文字点选**：按提示顺序依次点击图片中的文字，即可完成验证；
- **图形验证码**（保留）：面向不支持脚本执行、无障碍访问、嵌入式环境受限或仍依赖传统字符验证的场景。

**🪟 两种 UI 接入方式**

- **弹出式**：点击触发，以浮层形式呈现，适合登录弹窗等场景；
- **嵌入式**：直接嵌入表单页面，适合注册、评论等表单场景；
- 同一套验证逻辑，可适配登录弹窗、表单页面、独立验证页及移动端界面。

**🔐 安全的二次校验机制**

- 默认随机源直接使用平台 CSPRNG（`@env.rand`），token/密钥/坐标独立取值，公开 token 无法反推答案；熵不可用时 fail closed；
- 行为轨迹校验（采样点、时长、终点一致性、瞬移/机器人特征）默认开启；
- 验证码与二次校验凭证均原子取出并删除（一次性），绑定客户端上下文，防重放；
- 不信任前端提交的结果；`secretKey` 仅为协议兼容公开字段，不作为认证秘密。

**🚀 MoonBit 生态优势**

- 核心验证逻辑使用 MoonBit 实现，可编译到 WASM / JS / Native 等多种目标；
- 同一套核心代码可在浏览器、服务端与边缘环境中复用，降低多端接入成本。

### 工作原理

```mermaid
sequenceDiagram
    autonumber
    participant C as 前端 (Client)
    participant S as 后端 (Server / MoonCaptcha)

    C->>S: 请求验证码
    S-->>C: 返回底图、拼图/点选数据与验证码令牌
    C->>C: 用户完成滑动/点选交互，采集行为结果
    C->>S: 提交互结果 + 验证码令牌
    S->>S: 二次校验：令牌、答案、时效性、请求上下文
    S-->>C: 返回人机验证结果
    Note over C,S: 校验通过后，业务流程继续
```

1. 业务前端向业务后端请求验证码；
2. MoonCaptcha 生成底图与拼图 / 点选数据，并返回一次性验证码令牌；
3. 用户完成滑动或点选交互，前端采集交互结果（如滑动距离、点击坐标）；
4. 前端将交互结果与验证码令牌一并提交至后端；
5. 后端进行二次校验：令牌有效性、答案匹配、时效性与请求上下文；
6. 校验通过后返回验证结果，业务流程继续。

### 项目状态与路线图

> 🚧 MoonCaptcha 目前处于规划设计阶段，接口与模块划分尚未定型，欢迎通过 Issue 参与讨论。

| 能力 | 状态 |
| --- | --- |
| 滑动拼图验证（生成 → 轨迹 → 校验 → 二次校验全链路） | ✅ 已实现（图像栈完整 + 轨迹校验） |
| 文字点选验证（布点 + 文字烧录 + 逐点校验 + 轨迹） | ✅ 已实现（TTF 字体光栅化） |
| 图形验证码（含无 JS 表单回退） | ✅ 已实现（服务端点阵绘制 + `/graphic` 表单页） |
| 弹出式 / 嵌入式 UI | ✅ 已实现（demo 默认弹出式，`?ui=embed` 嵌入式） |
| 后端二次校验 API | ✅ 已实现（CSPRNG fail-closed + 频控 + 原子消费 + 客户端绑定） |
| HTTP 服务示例 | ✅ [examples/js-server](examples/js-server/README.md)（MoonBit 引擎 + Node 宿主，协议 E2E 10/10） |
| 文档与示例 | 🔄 开发中（[源码分析](docs/aj-captcha-analysis.md) / [迁移设计](docs/migration-design.md) 已发布） |

当前进度详见 [docs/migration-design.md](docs/migration-design.md) §5 里程碑。

### 快速开始

项目尚在开发中，暂未提供稳定版本。安装方式、API 文档与接入示例将随首个可用版本一同发布，敬请期待。

可以先通过 `demo/` 目录下的 Web 登录演示页体验两种行为验证码的完整流程（见 [demo/README.md](demo/README.md)）：

```bash
node demo/server.js              # 弹出式演示，/?ui=embed 嵌入式，/graphic 图形回退
node demo/test-e2e.js            # 26 项端到端与安全回归测试
moon test                        # MoonBit 核心 94 项测试
```

安全设计与验收说明见 [SECURITY.md](./SECURITY.md)。

### 相关项目

- [AJ-Captcha](https://gitee.com/belief-team/captcha) — 本项目的移植来源，行为验证码（滑动拼图、点选文字）
- [MoonBit](https://www.moonbitlang.com/) / [MoonBit 文档](https://docs.moonbitlang.com/) — MoonCaptcha 所使用的开发语言

### 参与贡献

欢迎提交 Issue 与 Pull Request！

1. Fork 本仓库并创建你的分支；
2. 提交更改；
3. 发起 Pull Request。

### 开源协议与致谢

- 本项目基于 [Apache-2.0 License](./LICENSE) 开源；
- 感谢 [AJ-Captcha (anji-plus/captcha)](https://gitee.com/belief-team/captcha)（Apache-2.0）提供的设计灵感与移植基础。
