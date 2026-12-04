# dsh-window-keeper · 窗口记忆

<p align="center">
  <img src="https://raw.githubusercontent.com/mm24trg2gy-star/dsh-window-keeper/main/docs/hero.png" alt="DSH 窗口记忆：重启后回到你离开时的尺寸" width="820">
</p>

> **每次重启 DSH，窗口都缩回 1280×820？** 这个插件让它回到你上次离开的位置和大小——包括最大化状态。

**仅 Windows 10/11**。装完重启 DSH，在 **设置 → 窗口记忆** 里开关。

## 安装

```
dsh plugin --profile desktop add dsh-window-keeper
```

二选一即可：只想装插件就用上面这条；不想装插件、要一个不依赖 DSH 版本的脚本，见下面「脚本轨（可选）」。**别两条都装。**

## 它做什么

记住窗口的**位置、大小、最大化状态**，下次启动还原。DSH 桌面端建窗代码写死了 `width: 1280, height: 820` 且没有持久化，这个项目补上这一块。

| 场景 | 行为 |
|---|---|
| 正常关窗 | 记住当前 bounds，下次原样还原 |
| 最大化着关 | 下次仍最大化 |
| 显示器拔了 / 换分辨率 | 越界自动回退到可见区域，不会把窗口丢到屏幕外 |
| 想临时关掉 | 设置页开关，或 `config.json` 里 `"enabled": false`（守护启动即退出，不动窗口）|

## 适用范围与限制（先看这条）

1. **仅 Windows**：底层是 Windows API + PowerShell，macOS / Linux 用不了。
2. **多显示器按「当前配置」还原**：显示器排列变了，窗口会回退到主屏可见区域，而不是记回原来的那台。
3. **启动时约 1.2 秒跳变**：脚本要等窗口显示后才动手，插件改不了客户端的显示时机。
4. **插件壳依赖 DSH 版本**（`dsh >= 0.2.0-rc.2`）：用的是插件的设置页 / 路由约定，DSH 大版本换代可能需要跟着更新；**这点没法承诺长期兼容**。脚本轨不依赖这些约定。

## 卸载（干净，不留后台进程）

```
dsh plugin --profile desktop remove dsh-window-keeper
```

脚本轨卸载（需在 clone 的仓库里跑）：`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install.ps1 -Uninstall`

## 遇到问题？

- **先看 [Issues](https://github.com/mm24trg2gy-star/dsh-window-keeper/issues)**，有 bug 模板，照着填最快；
- 想更快定位，可以附 smoke 测试输出——**可选**，不跑也能提（那是仓库里的 `tests/host.smoke.mjs`，npm 包里不含 `tests/`）；
- **日志和截图里可能带有你的用户名、目录路径或窗口标题**，贴之前遮掉不想公开的部分；
- 不想开 issue 也行，邮件或评论都可以——但 issue 里能追踪。

---

## 脚本轨（可选，不依赖插件）

> ⚠️ **脚本轨需要先 `git clone` 仓库**：`scripts/` 和 `tests/` 都不在 npm 包里，`dsh plugin add` 装出来的只有插件本体。

不想装插件、或想把窗口逻辑放在 DSH 外面：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install.ps1
```

装到 `%LOCALAPPDATA%\dsh-window-keeper`，并在「启动」文件夹放入自启项。卸载加 `-Uninstall`。

---

## 双轨设计

| | 脚本轨（可选） | 插件壳（推荐） |
| --- | --- | --- |
| 是什么 | 一个 PowerShell 守护 + 安装脚本 | DSH 插件，负责安装、开关 |
| 依赖 | 只用 Windows API，**不依赖 DSH 版本** | 跟插件生态约定走 |
| 适合 | 想一次配好、不在乎多一个后台进程 | 想一键装、有设置页开关 |

> 表里的「Win32」是 Windows API 的老名字（不是 32 位）：插件在 64 位系统上跑，调的是同一套 API。

插件壳里不含窗口逻辑：它把脚本铺到 `%LOCALAPPDATA%\dsh-window-keeper`，再给设置页一个开关；**不写登录自启项**，守护跟着 DSH 进程走（只有脚本轨会往「启动」文件夹放自启项）。所以 DSH 换插件生态版本时，窗口逻辑本身不需要跟着改；**但脚本轨的 Win32 调用在未来 Windows 上不保证永久可用**。

## 和同类插件的区别

| 能力 | 本插件 | myxiyues/dsh-window-size | flying4055/dsh-window-bounds |
| --- | --- | --- | --- |
| 关窗自动记住 | ✅ | ❌ 手动保存 | ✅ |
| 还原最大化 | ✅ | ✅ | ❌ |
| 越界/断屏回退 | ✅ | 仅最小尺寸 | ✅ |
| 脚本可脱离插件运行 | ✅ | ❌ | ❌ |


## 安全

- 设置页调用的本地路由**只对 DSH 会话开放**：面板在 DSH 页面内发同源请求能通过；把路由直接粘到浏览器地址栏、或用本机 `curl` 调用，都会被拒绝（未通过准入通常 401/403，准入服务不可用时 503）。
- 拿不到 DSH 的准入服务时按「拒绝」处理，不会退化成放行。

## 配置

`%LOCALAPPDATA%\dsh-window-keeper\config.json`

```json
{ "enabled": true, "autostart": true, "watchdogSeconds": 60, "watchdogOnce": false }
```

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | `false` 时守护启动即退出，不会动窗口 |
| `autostart` | `true` | 兼容旧版保留；现在守护跟随 DSH 进程，不再写登录自启项 |
| `watchdogSeconds` | `60` | 看门狗间隔；`0` 关闭；小于 `30` 自动夹到 `30` |
| `watchdogOnce` | `false` | `true` = 只在启动后检查一次就停，不在后台常驻 |

看门狗只做一件事：读 pid、问一句进程还活着没；发现没了才拉起守护。**不联网、不调模型、不耗 token**；开销只有一个秒级的进程存在性检查（未做精确的资源占用测量）。

守护进程由宿主直接 `spawn`（带 `CREATE_NO_WINDOW`），**不会弹控制台窗口**；它跟着 DSH 进程走——客户端关掉它就结束，下次启动插件再拉起来。

想完全不留后台检查：把 `watchdogSeconds` 设为 `0`，或者勾上「只检查一次」——后者会在启动后检查一遍即停。

## 工作原理

1. 常驻脚本每 ~0.9 秒读一次窗口状态（`GetWindowPlacement`）；
2. 尺寸/位置/最大化有变化就写进 `window-state.json`；
3. 检测到 DSH 重新开窗，等 1.2 秒把上次的几何套回去（`MoveWindow` + `ShowWindow(SW_MAXIMIZE)`）；
4. 保存的位置若跑出当前虚拟屏，直接作废回退默认，不会把窗口放到看不见的地方。

只认标题以 `DeepSeek Harness` 结尾的窗口，不碰其它程序。

## 开发

```
lib/index.js     Host 半部：装/卸载脚本、开关、HTTP 接口
lib/client.js    设置页「窗口记忆」
assets/window-keeper.ps1   真正的窗口逻辑
scripts/install.ps1        独立安装器（脚本轨）
```

## 致谢

**大肥鱼**（鲸鱼娘 · CETACEA_LOLI）—— 本插件的作者。

<p align="center">
  <img src="https://raw.githubusercontent.com/mm24trg2gy-star/dsh-window-keeper/main/docs/dafuyu.jpg" alt="大肥鱼" width="300">
</p>


<p align="center">
  <img src="https://raw.githubusercontent.com/mm24trg2gy-star/dsh-window-keeper/main/docs/dafuyu-codex-review.jpg" alt="大肥鱼与 Codex 的代码审查夜" width="640">
</p>

<p align="center"><sub>和大琪（Codex 那边的龙娘）一起做代码审查的夜晚 · 2026-11-23</sub></p>

## License

MIT
