<div align="center">

# Suitcase

**非官方 Windows 优先的 Koofr 桌面文件管理客户端（Unofficial Windows Client for Koofr）**

基于 Tauri v2、React、TypeScript 与 Rust 构建，目标是提供贴近 Windows 原生文件管理器的操作体验，而非网页界面的简单封装。

[![Source: GitHub](https://img.shields.io/badge/Source-GitHub-181717?logo=github)](https://github.com/haohowhow/Suitcase)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6?logo=windows)](#系统要求)
[![Tauri](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri)](https://v2.tauri.app/)

[English](README.en.md) · [下载安装包](https://github.com/haohowhow/Suitcase/releases) · [构建指南](docs/BUILDING.md) · [架构说明](docs/ARCHITECTURE.md) · [快捷键](docs/SHORTCUTS.md) · [更新日志](CHANGELOG.md)

</div>

---

## 目录

- [Suitcase](#suitcase)
  - [目录](#目录)
  - [简介](#简介)
  - [截图](#截图)
  - [功能](#功能)
    - [已实现的功能](#已实现的功能)
    - [尚未实现的功能](#尚未实现的功能)
  - [下载与使用](#下载与使用)
  - [系统要求](#系统要求)
    - [运行](#运行)
    - [从源码构建](#从源码构建)
  - [从源码构建](#从源码构建-1)
  - [常用命令](#常用命令)
  - [快捷键](#快捷键)
  - [架构与安全边界](#架构与安全边界)
  - [数据存储](#数据存储)
  - [路线图](#路线图)
  - [报告安全问题](#报告安全问题)
  - [许可证](#许可证)
  - [致谢](#致谢)

## 简介

[Koofr](https://koofr.eu) 是一家欧洲的云存储服务商，支持把 Google Drive、OneDrive、Dropbox 等第三方存储聚合到同一个账户。

Suitcase 是一个第三方、Windows 优先、面向原生文件管理器体验的替代客户端，与 Koofr 官方无关联。Koofr 官方已提供桌面客户端，本项目则提供另一种更贴近 Windows 原生文件管理器操作习惯的选择。当前版本已实现 Koofr 文件管理、可续传传输、分享链接管理、常用文件本地预览，以及与 Koofr Vault / rclone crypt 互操作的端到端加密工作区。

## 截图

> 主界面截图待补充。当前设计目标为 1280×720，最小窗口 980×640，遵循 [DESIGN.md](DESIGN.md) 定义的设计系统。

## 功能

### 已实现的功能

- **登录与凭据**
  - 使用 Koofr 应用专用密码登录，下次启动自动恢复会话，并支持主动退出登录。
  - 应用专用密码可选择保存到 Windows 凭据管理器，不会写入普通配置文件或 WebView 存储。

- **文件浏览与操作**
  - 浏览挂载点、目录、最近文件、共享内容和回收站。
  - 将常用云端文件夹固定到侧栏「收藏夹」，一键直达；支持从当前目录工具栏、文件夹右键菜单或目录空白菜单固定 / 取消固定，按账户隔离保存。
  - 识别账户中已连接的 Koofr、Google Drive、OneDrive、Dropbox 等存储。
  - 支持新建文件夹、上传、下载、重命名、移动、复制、删除及从回收站恢复。
  - `Ctrl+K` 查询 Koofr 账户的搜索索引，可按位置、文件类型、大小和修改日期筛选，直接预览、下载或定位到结果所在目录。
  - 右键打开文件、文件夹或空白处的菜单（并显示快捷键提示）。支持方向键 / `Home` / `End` 移动与扩展选择、`Alt+←/→` 或鼠标侧键浏览历史、`Alt+↑` / `Backspace` 返回上级、`Ctrl+X/C/V` 在应用内跨目录剪切、复制或粘贴、`Ctrl+Shift+N` 新建文件夹、`Ctrl+U` / `Ctrl+Shift+U` 上传文件或文件夹、`Ctrl+D` 下载、`F2` 重命名、`Alt+Enter` 查看属性、空格快速预览，以及 `Ctrl+L` 直接输入路径。
  - 在应用内可随时按 `Ctrl+/`、`?`、点击侧栏底部快捷键按钮或进入「设置 → 快捷键」查看并搜索完整快捷键列表；详见 [快捷键说明](docs/SHORTCUTS.md)。
  - 分享链接：查询、创建、撤销下载链接与接收文件链接，撤销操作需要二次确认。

- **文件工具**
  - 按存储位置统计空间占用，查找空文件夹与重复文件，覆盖 Koofr 主存储、可访问的共享目录和已连接网盘。
  - 扫描并发数可在「设置 → 存储与日志」调整（1–1024，默认 128），从下次扫描生效；普通扫描复用有时效的元数据缓存，也可强制从云端重新扫描。
  - 缺少可比较校验值时先显示预计读取量，确认后才下载内容核验。清理仅接受本次扫描中的项目，使用 Koofr 主存储条件删除；共享与网盘位置只提供查看与核验。

- **传输**
  - 传输队列面板提供实时进度，支持取消与暂停。
  - 已选中的文件与文件夹可以共用一个保存位置批量下载。支持原生多选上传、保留目录结构及空目录的文件夹上传，以及从资源管理器拖放上传。
  - 文件夹上传失败或取消时会保留云端已完成的部分。文件夹内的文件按整文件发送，单文件的分卷上传仍从上传菜单单独选择。
  - 上传速度曲线会在重试后继续更新，整文件重试从本次上传重新采样。
  - 分卷上传在列表与详情中显示数据分卷、整文件校验进度与预计剩余时间，以及辅助文件的处理进度。
  - 清单上传中断后可从传输面板继续，复用已保存的整文件校验值，并补传缺少的校验文件、清单和还原脚本。
  - 可选置顶传输悬浮窗，聚合显示并发上传 / 下载百分比，暂停或空闲时收为单图标方块。自动收起、单击批量暂停 / 继续与双击打开应用可分别关闭；整个表面仍可用左键拖动，右键菜单可打开应用、关闭悬浮窗或退出应用。该窗口只接收脱敏汇总状态。
  - **单文件下载**：基于 HTTP Range 与磁盘检查点实现字节级续传。
  - **分卷上传**：将大文件切分为用户可配置大小的 `part-*.bin`，中断后从最后一个已确认完整的分卷继续传输。远端表现为一个由用户命名的普通文件夹，可直接使用 Windows `copy /b` 或 POSIX `cat` 还原原文件。
  - **分卷下载与还原**：从文件列表识别的分卷包选择「下载并还原为原文件」，逐卷下载和续传。各卷和原文件通过 SHA-256 校验后，按原文件名保存为单个文件。遇到重名时不会覆盖已有文件。
  - **递归文件夹下载**：先暂存到临时目录，失败或取消时清理整个暂存树。

- **本地文件夹同步（Windows 10/11）**
  - 支持多组“本地文件夹 ↔ Koofr 主存储普通文件夹”双向同步；客户端运行或最小化到托盘时保持同步，完全退出后停止。
  - 可选“按需同步（预览）”：通过 Windows Cloud Files API 在资源管理器中显示原生状态，目录展开时创建占位符，打开在线文件时才下载，并支持系统“始终保留在此设备”与“释放空间”。
  - 按需同步支持统一的 `%USERPROFILE%\Koofr` 根（映射 `/`）与自定义映射；同一账户的本地与远端范围不得重叠，暂不支持 Vault、共享空间或第三方挂载。
  - 采用本地监听加 60 秒远端扫描：首轮仅合并、不传播删除；后续依据三方基线传播单侧修改 / 删除，并为双侧修改保留冲突副本。
  - 每组可立即同步、暂停 / 继续、查看文件级问题或移除配置。经典同步的移除仅删除索引；按需根解除注册会将已水合文件保留为普通文件、移除纯在线占位符，云端数据不变。根目录 `.syncignore` 支持注释、glob 与 `!` 反向包含。
  - 在同步详情的「文件状态」按文件名或相对路径搜索，查看等待、失败和最近核对时间。按需模式分别显示云端信息、本机可用性和上次成功下载；内容读取失败时，可按「问题」中的提示在资源管理器重试。
  - 同步状态与索引写入工作目录的 `sync-state.sqlite3`，按账户隔离，不进入手动传输恢复列表或悬浮传输窗。

- **本地文件预览**
  - 可在“我的文件”、最近文件、已共享和 Vault 中预览 PDF、纯文本 / 代码、常用及 RAW 图片、视频与音频；回收站不提供预览。双击受支持格式会打开预览，不支持的格式仍直接下载。
  - PDF 按 Range 分页读取；文本最多显示前 5 MiB，支持 UTF-8、UTF-16、GB18030 与 Big5；SVG 会经净化处理，TIFF / HEIC / RAW 均由离线打包的本地解码器处理。Office、OpenDocument、PSD、AI 与电子书仍需下载后打开。
  - Rust 侧通过自定义 `koofr-stream` URI scheme 代理 Range 请求，Koofr 令牌不会暴露给 WebView。普通文件完整解码上限为 100 MiB；Vault 明文仅驻留 Rust 内存且上限 50 MiB，关闭、锁定、切换账户或会话过期时立即清零。

- **Koofr Vault（端到端加密）**
  - 支持创建、导入、导出、解锁、锁定与移除 Vault 注册，并可解密浏览、新建文件夹、重命名、移动、复制和删除。
  - Safe Key 由应用内弹窗提交给 Rust，提交后即清空输入。解锁后，界面使用短期不透明句柄执行文件操作。
  - 文件名使用 AES-EME，内容使用 rclone crypt 的 `RCLONE\0\0` + XSalsa20-Poly1305 分块格式，密钥由兼容 rclone 默认参数的 scrypt 派生。
  - 加密上传支持整文件安全重试；加密下载先按密文字节 Range 续传，完成认证与解密后再原子写入最终明文文件。
  - 支持导入 / 导出 rclone crypt 配置。导出的配置包含可恢复 Safe Key 的混淆值，须按敏感凭据保管。

- **设置**
  - 应用启动即加载全部设置；界面语言可在简体中文、英文与跟随系统之间即时切换，紧凑密度与减少动态效果立即生效。
  - 支持开机启动、关闭 / 最小化到系统托盘、退出传输确认、原生完成通知与任务栏活动数角标。应用以单实例运行，再次启动会唤起已有窗口；开机自启且启用关闭到托盘时仅驻留托盘。
  - 退出应用、退出登录（含空闲自动登出）或切换账户时，进行中的传输会暂停而非取消；可续传的任务在再次登录后可继续。
  - 首次使用时询问是否启用传输悬浮窗，之后可随时在通知设置中开关；拖动位置会在多显示器范围内恢复。
  - 上传 / 下载并发数与全局 / 单任务 KiB/s 限速实时生效；“系统空闲时全速”以 Windows 连续 5 分钟无键盘鼠标输入为准。
  - 下载冲突可设为询问、跳过或稳定加序号，始终不覆盖现有文件；可启用 Koofr MD5 校验、失败分片保留期限与完成后打开文件夹。
  - 分享链接可设置默认类型、有效期与服务端随机密码；密码仅在创建结果中显示一次，不写入本地数据。
  - 下载历史按账户应用保留天数与条数限制，`0` 表示永久保留 / 不限。
  - 默认下载文件夹可配置，每次下载可选择“询问位置”。
  - 可选择在 `network_error` 后自动恢复传输；最大重试次数与固定重试间隔均可设置，次数可设为无限，等待期间仍可暂停或取消。连接停滞（下载 60 秒无数据、上传 5 分钟无进度）同样按网络错误处理。
  - 应用工作目录可自定义；切换时可选择在下次启动前全量迁移当前设置、传输状态、下载历史、缓存与日志。
  - 元数据缓存可选内存 / 磁盘 / 关闭；诊断日志的级别、保留时间与单文件大小可配置，并支持查看占用与一键清理。
  - 排查停滞时，可在「设置 → 诊断日志」选择「调试信息」，查看请求耗时、分卷校验进度和收尾、同步或预览当前所处的阶段。
  - 提供 5 套主题（koofr / ocean / iris / coral / berry），仅覆盖 accent 色。

### 尚未实现的功能

- OAuth 登录，以及第三方存储的新增、移除与重新授权。当前登录仅支持 Koofr 应用专用密码；第三方挂载管理需在 Koofr 官方网页端完成。
- macOS / Linux 支持。

> **普通上传为什么不能续传？** Koofr 公开上传接口仅提供整文件 `FilesPut`，不支持分块会话或服务端偏移确认，因此普通上传中断后必须重新传输整个文件。分卷上传是针对该限制选定的互操作方案，详见 [ARCHITECTURE.md](docs/ARCHITECTURE.md#分卷上传设计)。

## 下载与使用

已发布的便携压缩包（如有）会列在 Releases 页面。建议从 [Releases 页面](https://github.com/haohowhow/Suitcase/releases) 下载最新的便携版 ZIP（例如 `Suitcase_<version>_x64-portable.zip`），解压到任意目录后直接运行 `suitcase.exe` 即可，无需安装。

> ⚠️ **未签名警告**：发布包当前不做代码签名，Windows SmartScreen 可能提示“未知发布者”。请仅从本仓库的 Releases 页面下载，不要使用第三方镜像。校验方式详见 [RELEASING.md](docs/RELEASING.md)。

首次运行需要 Microsoft Edge WebView2 Runtime。受支持的 Windows 10 / 11 通常已自带；若缺失，请从 Microsoft 官方安装 Evergreen WebView2 Runtime。如曾启用 Windows 按需同步（CFAPI），删除解压目录前请先在应用内移除按需同步组（或运行 `suitcase.exe --unregister-sync-roots`）。

## 系统要求

### 运行

- Windows 10 或 11（x64）
- Microsoft Edge WebView2 Runtime（通常自带）
- Koofr 账户 + [应用专用密码](https://app.koofr.net/app-password)

### 从源码构建

- Node.js **24 LTS**（推荐；兼容 22.12 及以上的 22.x LTS）
- npm **10+**
- Rust **1.88+**，`x86_64-pc-windows-msvc` 工具链
- Visual Studio 2022 Build Tools 的“使用 C++ 的桌面开发”工作负载及 Windows SDK

完整安装步骤见 [BUILDING.md](docs/BUILDING.md#1-环境要求)。

## 从源码构建

```powershell
git clone https://github.com/haohowhow/Suitcase.git
Set-Location Suitcase
npm ci
npm run dev:desktop          # 开发模式：完整桌面应用
```

仅启动前端开发服务器（在浏览器中查看，无法测试 Tauri 命令）：

```powershell
npm run dev
```

发布构建：

```powershell
npm run check                # 完整质量检查：lint + 测试 + Rust fmt/clippy
npm run build:desktop        # 生成 src-tauri/target/release/suitcase.exe
npm run build:portable       # 打包 Windows x64 便携 ZIP 和 SHA256SUMS
```

详细说明与常见问题见 [BUILDING.md](docs/BUILDING.md)。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm ci` | 按 `package-lock.json` 安装依赖，保证可复现 |
| `npm run dev` | 启动 Vite 前端开发服务器（仅浏览器） |
| `npm run dev:desktop` | 启动完整的 Tauri 桌面开发环境 |
| `npm run build` | 类型检查并生成 `dist/` 前端资源 |
| `npm run build:desktop` | 构建 Windows 发布版 exe（不生成安装包） |
| `npm run build:portable` | 构建 Windows x64 便携包及校验文件 |
| `npm run verify:quick` | 快速验证：lint + 拆分上传测试 + 前端构建 |
| `npm run check` | 完整验证：lint + 测试 + 前端构建 + Rust fmt + clippy + Rust 测试 |
| `npm run clean` | 清理构建产物，保留 `node_modules/` |
| `npm run clean:all` | 清理构建产物与 `node_modules/`（之后需重新执行 `npm ci`） |

## 快捷键

应用内提供可搜索的快捷键说明页（按 `Ctrl+/`、`?`，或从侧栏底部按钮 /「设置 → 快捷键」打开）。以下为常用按键速览，完整说明见 [docs/SHORTCUTS.md](docs/SHORTCUTS.md)：

| 快捷键 | 操作 | 说明 |
| --- | --- | --- |
| `Ctrl+/` / `?` | 快捷键说明 | 打开或关闭应用内快捷键说明窗口 |
| `Ctrl+K` / `Ctrl+F` | 云端搜索 / 筛选 | `Ctrl+K` 打开云端搜索；`Ctrl+F` 聚焦当前筛选框或搜索 |
| `Ctrl+1` – `Ctrl+8` | 切换视图 | 快速切换文件、最近、共享、回收站、同步、保险箱、文件工具、存储位置 |
| `Ctrl+J` / `Ctrl+,` | 传输面板 / 设置 | 打开或收起传输面板 / 打开或关闭设置 |
| `F5` / `Ctrl+R` | 刷新 | 刷新当前页面 |
| `↑` / `↓` / `Home` / `End` | 移动与多选 | 选中或配合 `Shift` 扩展选择；`Ctrl+A` 全选，`Esc` 清除 |
| `Enter` / `空格` | 打开 / 快速预览 | 打开文件夹，或快速预览支持的文件 |
| `Ctrl+Shift+N` / `Ctrl+U` / `Ctrl+D` | 新建 / 上传 / 下载 | 新建文件夹、上传文件（`Ctrl+Shift+U` 上传文件夹）、下载所选项目 |
| `F2` / `Delete` / `Alt+Enter` | 重命名 / 删除 / 属性 | 常见文件管理操作；`Ctrl+X/C/V` 剪切、复制与粘贴 |

## 架构与安全边界

```
┌──────────────────────────────────────────────┐
│ React + TypeScript UI (src/)                 │
│ - 只调用受限的 Tauri 命令                    │
│ - 密码和 Safe Key 仅用于提交，令牌留在 Rust           │
└──────────────┬───────────────────────────────┘
               │ typed Tauri commands + events
               ▼
┌──────────────────────────────────────────────┐
│ Rust + Tauri core (src-tauri/src/)           │
│ ├─ file_ops/           路径与操作校验         │
│ ├─ transfer/           上传/下载/续传/进度    │
│ ├─ koofr_api/          Koofr REST 客户端      │
│ ├─ credential_manager  Windows 凭据管理器     │
│ ├─ metadata_cache      内存/磁盘缓存          │
│ ├─ crypto/             rclone crypt 兼容边界   │
│ └─ vault_core/         Vault 会话与不透明句柄  │
└──────────────────────────────────────────────┘
```

关键规则：

- **凭据不越出 Rust 边界**：会话令牌仅存于内存；应用专用密码可选择存入 Windows 凭据管理器。
- **Safe Key 仅用于 Vault 操作**。应用内弹窗通过 Tauri IPC 提交后清空输入，Rust 在命令入口使用 `Zeroizing`。Safe Key 不写入日志或磁盘检查点。
- **路径必须规范**：远程路径拒绝 `.`、`..`、NUL 及超长段；本地下载目录必须为绝对路径、已存在且不是符号链接。
- **不覆盖现有文件**：下载先写入 `.koofr-part-*` 临时文件；选择名称时避开已有文件与其他未完成下载的目标，发布到最终位置时也不会替换已有文件，名称被占用时自动追加序号。
- **错误消息不泄露路径、令牌或响应正文**，仅返回稳定错误码与安全消息。

完整设计与数据流见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 数据存储

应用数据默认保存在 Windows 用户目录下（`identifier = app.suitcase.desktop`），也可在设置中改为已有的空目录：

```
<应用工作目录>\
├─ settings.json                # 应用设置
├─ transfer-checkpoints.json    # 传输恢复检查点
├─ download-history.json        # 按账户隔离的下载历史、文件位置与限量速度采样
├─ sync-state.sqlite3           # 按账户隔离的同步组、基线、问题与操作日志（WAL）
├─ cache/metadata-cache.json    # 磁盘元数据缓存
└─ logs/suitcase*.jsonl         # 脱敏诊断日志
```

默认工作目录为 `%LOCALAPPDATA%\app.suitcase.desktop`。其旁边另有一个体积很小的
`app.suitcase.desktop.work-directory.json` 定位文件，用于应用重启后定位自定义
工作目录；全量迁移不会迁移该定位文件。迁移在下次启动时、任何工作文件被打开前执行，
支持跨磁盘复制，并在成功切换后清理旧目录；目标目录必须为空，失败时保留可用副本并在下次启动时重试。

**凭据不保存在工作目录中**：Koofr 应用密码通过 Windows 凭据管理器保存，重装或
重构建应用后仍然存在，也不会随工作目录迁移。

## 路线图

- [x] Koofr Vault 解锁、加解密与 Vault 传输（兼容 rclone crypt）
- [ ] OAuth 登录与第三方存储管理（等待 Koofr 公开桌面客户端 API）
- [ ] 代码签名 / SmartScreen 信誉
- [ ] macOS 支持
- [ ] Linux 支持

## 报告安全问题

**请勿**通过公开 Issue 上报漏洞，请使用 [SECURITY.md](SECURITY.md) 中的私密渠道。

## 许可证

[MIT](LICENSE) © 2026 Suitcase 贡献者

第三方组件许可证及随包文本说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 [`licenses/`](licenses/)。

本项目与 Koofr d.o.o. 无关联。“Koofr”是 [Koofr d.o.o.](https://koofr.eu) 的商标。

## 致谢

- [Koofr](https://koofr.eu) 提供的云存储服务，以及 [Go 客户端](https://github.com/koofr/go-koofrclient) / [Java SDK](https://github.com/koofr/java-koofr) 参考实现。
- [Tauri](https://tauri.app) 团队提供的桌面框架。
- 加密库使用 [Koofr Vault](https://github.com/koofr/vault) 提供的 `vault-crypto`，并与 [rclone](https://rclone.org) 的 crypt 格式保持互操作。
- [Lucide](https://lucide.dev) 提供的图标集。
