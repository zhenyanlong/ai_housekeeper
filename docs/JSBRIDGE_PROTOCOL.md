# 鲸鱼娘管家跨端桥接协议

适用于 Web 0.3.3。业务组件通过 [Web 适配器](../apps/web/src/api.ts)使用宿主能力，接口类型见 [共享包](../packages/shared/src/index.ts)。Android 和 HarmonyOS 向页面注入 `window.HousekeeperBridge`，Windows 调试窗口通过仅监听本机的 HTTP 服务桥接。普通浏览器也能使用同一套家庭业务页面。

## 1. 调用约定

`nativeBridge` 的方法都返回 Promise。移动端桥接参数只传字符串。Android 返回 JSON 字符串，鸿蒙返回 JSON 字符串或解析为该字符串的 Promise。Web 适配器等待返回并统一解析。Windows 请求和响应直接使用 JSON。

| Web 调用 | 移动端方法及参数 | Windows 路径，前缀为 `/bridge/` | 结果 |
| --- | --- | --- | --- |
| `getPlatformInfo()` | `getPlatformInfo()` | `GET platform` | 平台、版本和能力 |
| `getTheme()` | 同名，无参数 | `GET theme` | `{ theme }`，尚未设置或值无效时字段为空字符串 |
| `setTheme(theme)` | 同名，传字符串 | `POST theme`，正文为 `{ theme }` | `{ ok }`，仅接受 `green` 和 `blue` |
| `showNotification(title, body)` | 同名，两个字符串 | `POST notify`，正文含 `title`、`body` | `{ ok }` |
| `scheduleLocalReminder(payload)` | `scheduleLocalReminder(JSON.stringify(payload))` | `POST reminder/schedule`，正文为 payload | `{ ok, nativeId?, exact? }` |
| `cancelLocalReminder(id)` | 同名，传日程 ID | `POST reminder/cancel`，正文为 `{ id }` | `{ ok }` |
| 单独导出的 `clearLocalReminders()` | `clearReminders()` | `POST reminder/clear`，正文为 `{}` | 宿主返回 `{ ok }`，Web 调用方只等待完成 |
| 手机登录页或家庭设置中的服务器入口 | `changeServer()`，无参数 | 移动端专用方法 | `{ ok }`，只表示已请求打开原生设置页 |
| `checkOtaUpdate(window.location.origin)` | 由 Web 实现 | 由 Web 实现 | `{ hasUpdate, currentVersion, latestVersion, changelog }` |

平台标识为 `windows`、`android`、`harmonyos` 或 `web`。其他字段包括 `shellVersion`、`webBundleVersion`、`supportsNativeReminder`、`supportsOtaHotUpdate`。Web 使用当前加载的前端版本覆盖宿主报告的 Web 版本。移动端依据通知授权报告提醒能力。桥接不可用时回退为 `web`，本地定时提醒返回 `{ ok: false }`。即时通知可以回退到已获授权的浏览器 Notification。

```ts
import type { NativeReminderPayload } from '@housekeeper/shared';
import { nativeBridge } from './api'; // 从 apps/web/src 下的模块调用

const payload: NativeReminderPayload = {
  id: 'sch_sample',
  title: '家庭日程提醒',
  body: '给绿植浇水',
  triggerAtIso: new Date(Date.now() + 120_000).toISOString(),
};
const result = await nativeBridge.scheduleLocalReminder(payload);
if (result.ok) await nativeBridge.cancelLocalReminder(payload.id);
```

日程 ID 使用 1 至 100 个英文字母、数字、下划线或连字符。时间为带时区的未来 ISO 8601 时间，建议统一传 UTC。相同 ID 重复注册会替换原计划。取消始终传原日程 ID，宿主的 `nativeId` 仅供诊断。注册成功只说明宿主已接收计划，实际显示受系统权限、节电设置和设备状态影响。

## 2. 同步和更新

- [日程同步](../apps/web/src/components/ScheduleView.tsx)在支持原生提醒的设备上先清理旧队列，再按 `GET /api/schedules` 同步未来、未提醒的待办。完成、删除或改期后重新核对。重复日程由服务端推进下次触发时间，设备每次只注册下一次。若设备一直断网，其他成员的修改和下一周期可能无法及时同步。
- [Web 主程序](../apps/web/src/App.tsx)通过同源 `/api/events` 订阅 SSE。收到通知时按日程 ID 和到期时间检查本机队列，已排队的提醒仅显示页面提示，避免再弹一次系统通知。退出、切换家庭、会话过期时会尝试清理本机提醒。浏览器关闭后无法依靠 SSE 收到通知。
- “检查更新”以 `no-store` 请求同源 `/api/ota/manifest`，比较 `webBundleVersion`。版本不一致时询问用户是否刷新页面。发版时在[共享包](../packages/shared/src/index.ts)更新 WEB_BUNDLE_VERSION，Web 与服务端共用同一个版本号。目前不强制检查 `minShellVersion`，也不下载离线 ZIP、APK 或 HAP。原生代码变更需要重新构建安装。
- 会话通过 HttpOnly Cookie 维护，桥接无需传递账号密码、家庭密钥或登录令牌。

### 本机主题

在登录页或应用顶部点调色盘，也可进入「家庭 → 主题配色」。默认使用「森野绿」`green`，可切换至蓝白配色「海盐蓝」`blue`。切换配色保留当前立绘。

- 浏览器按站点在 localStorage 的 `hk_theme` 中保存选择。宿主缺少主题方法或桥接请求失败时，Web 适配器返回 `null`，网页仍可使用站点偏好。
- Android 和鸿蒙将主题保存在本机应用配置中，网页和服务器设置页共用。Android 状态栏和导航栏同步变色。未保存时，宿主返回 `{"theme":""}`，使网页能沿用已有选择。鸿蒙写入操作返回 Promise。
- Windows 调试窗口和桌宠共用 `%LOCALAPPDATA%\AIHousekeeper\theme.txt`。桌宠右键菜单中的「主题配色」也可修改该文件。无界面测试模式只在内存中保存主题。主题接口沿用桥接令牌与来源校验，非法值返回 HTTP 400。

### 每台手机的服务器设置

首次打开 App 时直接进入原生设置页。已有连接后，登录页和家庭设置中的[切换服务器](../apps/web/src/components/ServerPicker.tsx)可通过 `window.HousekeeperBridge.changeServer()` 请求打开同一页面。页面加载失败时可以从原生错误提示返回设置。旧版壳需从原生设置页切换。普通浏览器使用网页的地址输入框与确认弹窗。Windows 调试窗口还可通过下文的 `HOUSEKEEPER_URL` 指定初始地址。

1. 输入户主确认过的 IP 地址或域名，可带端口。例如 `192.0.2.1:8443` 会显示为 `https://192.0.2.1:8443`，`home.example.com:443` 会显示为 `https://home.example.com`。IPv6 可以直接填 `2001:db8::1`，指定端口时使用方括号，如 `[2001:db8::1]:8443`。示例地址仅用于说明。也可直接填写完整 HTTPS 源。
2. 只在原生设置页输入新地址。桥接方法不接收目标地址。首次连接或更换服务器时，核对弹窗中的完整地址后再确认。禁止明文 HTTP、账号、路径、查询参数和片段。证书必须覆盖该 IP 或域名，输入 IP 不会跳过证书检查。
3. 取消确认或选择“返回当前服务器”会保留原设置。确认换源会先清除该 App 的旧 Cookie、网页存储与本地提醒，需要在新服务器重新登录。设置按本机应用保存，其他设备不受影响。换源不迁移家庭数据，也不会注销旧服务器上其他设备的会话。
4. 只有设置页负责补全 `https://`。加载后的地址限定为所选 HTTPS 源，跨域、跨协议或端口不同的页面不得继续使用该桥接。

## 3. 构建与联调

以下命令在仓库根目录的 PowerShell 运行。已验证的本地环境为 Node.js 22.11.0、pnpm 10.34.4。使用新的终端启动隔离的测试服务，避免将测试日程写入已有家庭数据。

```powershell
pnpm install --frozen-lockfile
pnpm build
$env:NODE_ENV = 'development'
$env:DATA_DIR = Join-Path ([IO.Path]::GetTempPath()) ('housekeeper-' + [guid]::NewGuid())
$env:HOST = '127.0.0.1'
$env:PORT = '3100'
$env:DEFAULT_DEEPSEEK_API_KEY = ''
pnpm start
```

先在浏览器访问 `http://127.0.0.1:3100/`，注册临时家庭，进入家庭设置检查平台和版本。手机使用独立可达、证书有效的 HTTPS 服务地址。手机上的回环地址指向手机自身。

### Windows

首次执行 `pnpm win:debug` 可输入服务器 IP 或域名。当前服务不可用时，运行 `pnpm win:setup` 可以重新设置。启动时优先使用 `--server=地址`，随后是 `HOUSEKEEPER_URL` 和已保存的地址。配置文件位于 `%LOCALAPPDATA%\AIHousekeeper\server.txt`。应用内的切换请求会触发 Windows 确认窗口，确认后更新本机地址、清空旧定时器并轮换桥接令牌。

双击 [start-pet.cmd](../apps/desktop-win/start-pet.cmd) 或执行 `pnpm win:pet` 启动桌宠。拖动角色调整位置，双击打开当前服务器。右键选择「角色形象」可在「Q 版」与「标准比例」两幅静态立绘间切换。默认使用 Q 版，选择保存在 `%LOCALAPPDATA%\AIHousekeeper\pet-style.txt`。右键还可设置服务器、大小、透明度和置顶状态或退出。服务器设置对 Windows 启动器下次启动生效。独立运行时把 `start-pet.cmd`、`pet.ps1` 和 [公共资源目录](../apps/web/public/)里的 `whale-chibi.png`、`whale-standard.png`、`whale-credits.txt` 放在同一文件夹，无需 Node.js。

在 App 中点登录页头像或导航区鲸鱼娘即可切换比例，也可打开「家庭 → 鲸鱼娘立绘」对照两幅图、放大或查看来源。点收起后通过波浪图标唤回。应用使用当前站点的本地存储 `hk_whale_portrait`，同一浏览器的同站点标签页同步切换。禁用存储时仅在本次页面保留。独立桌宠和应用分别记住选择。

在第二个终端运行以下命令。手机模拟窗口可将最后一行替换为 `pnpm win:mobile`。

```powershell
$env:HOUSEKEEPER_URL = 'http://127.0.0.1:3100'
pnpm win:debug
```

[启动器](../apps/desktop-win/launch-win.mjs)用 Edge 打开 1200×820 或 420×860 的窗口。视口只在启动时选择，`setDebugViewport` 当前返回失败。每次启动生成新的随机桥接令牌，通过 URL 片段 `hkBridge` 交给 Web。页面将其存入 sessionStorage 并立即移除片段。请求需携带 `X-Bridge-Token`，宿主校验来源与 `127.0.0.1:3199` 主机名，POST 正文限 16 KiB。仅将 `HOUSEKEEPER_URL` 指向可信站点。不要记录或分享启动链接。

计划保存在 Node 进程内，使用 PowerShell 调用 WinRT Toast。进程退出后提醒失效。直接在普通浏览器打开网页不会获得该桥接令牌。

### Android

[Android 工程](../apps/shell-android/)采用 Kotlin，最低 API 26，目标 API 34。可用 Android Studio 打开工程，或使用包含 JBR 17 和 Kotlin 1.9.22 编译器的 Android Studio 配合 SDK 34、Build Tools 34.0.0 离线构建。将下方参数替换为本机安装路径。

```powershell
& ./apps/shell-android/build-debug.ps1 -AndroidStudio 'C:\Program Files\Android\Android Studio' -Sdk "$HOME\AppData\Local\Android\Sdk"
```

[构建脚本](../apps/shell-android/build-debug.ps1)先运行服务器地址和主题测试，输出 `apps/shell-android/build/offline/Housekeeper-debug.apk`，并用 apksigner 验证。构建目录内的调试密钥只用于本地测试，禁止用于正式发布或随服务器部署上传。

首次启动填写服务器地址并授权通知。在首页按返回键可重新设置。授予精确闹钟权限时使用 AlarmManager 的精确提醒，未授权时回退为允许系统延迟的提醒，返回 `exact: false`。计划保存在应用私有存储，设备重启、应用升级或重新打开时尝试恢复。相关限制见 [Android 系统闹钟说明](https://developer.android.com/develop/background-work/services/alarms)。

### HarmonyOS NEXT

使用 DevEco Studio 打开 [鸿蒙工程](../apps/shell-harmony/)，工程指定 HarmonyOS 5.0.0（API 12）、Stage 模型及 `entry` 模块。同步 Hvigor 工程，按测试设备配置本地签名后构建 HAP。设备上首次启动填写服务器地址并授权通知。首页按返回键可重新设置。

[鸿蒙桥接类](../apps/shell-harmony/entry/src/main/ets/pages/HousekeeperBridge.ets)通过 ArkWeb 的 `methodList` 暴露方法，限制受信源。通知使用 Notification Kit，日历提醒由系统代理，日程 ID 与代理 ID 的对应关系保存在 Preferences。需要 `ohos.permission.PUBLISH_AGENT_REMINDER`，设备还可能限制代理提醒，见 [华为代理提醒指南](https://developer.huawei.com/consumer/cn/doc/harmonyOS-guides/agent-powered-reminder)。

已安装 Web 依赖时可单独执行 `node --test apps/shell-harmony/test/bridge.test.mjs`。该测试模拟通知、存储和系统代理，只验证地址处理和桥接约定，不能证明 HAP 可编译或手机可收到通知。

## 4. 设备验收

1. 使用测试账号登录，在家庭设置检查平台和版本。拒绝通知权限后验证普通业务仍可操作，再开启权限并重新打开应用。
2. 添加两分钟后的日程，切至后台观察系统通知。重复同步同一 ID，仅应保留一项。另建一项提前完成或删除，确认原定时间不再提醒。
3. 用第二台设备修改日程并重连，核对改期、重复日程和退出后清理。Android 分别测试精确闹钟授权和回退模式。
4. 在测试服务器发布不同 Web 版本，分别验证取消更新和确认刷新。移动端应拒绝明文地址、错误证书和跨源导航。
5. 分别从登录页和家庭设置打开服务器设置。输入带端口的测试 IP，核对补全后的地址。先取消并验证仍可回原账号，再确认切换并验证本机旧提醒已清空、新站点要求重新登录，其他手机仍连接各自原来的服务器。
6. 在登录页选海盐蓝，登录、重启并打开原生服务器设置页，核对颜色是否保留。在「家庭」切回森野绿，确认立绘未变。Windows 另从桌宠右键菜单切换主题，核对同机调试窗口。

当前工程未接入原生录音、拍照、系统文件下载或远程离线推送。需要导出备份时优先在桌面浏览器操作。Android 调试包已完成离线构建与签名验证，鸿蒙已通过模拟契约测试。两端的真机通知、后台恢复和鸿蒙 HAP 构建仍待验证。
