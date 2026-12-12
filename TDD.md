# 鲸鱼娘管家技术设计文档

> 最后更新：2026-12-12

## 1. 项目概述

鲸鱼娘管家为小型家庭提供共享物资、提醒、家庭记忆与私密对话。见[本机启动、服务器部署和备份恢复](docs/ARCHITECTURE.md)。

## 2. 技术栈

- Node.js 22、TypeScript、Fastify、SQLite WAL、React 18 和 Vite。原生端使用 Kotlin 和 ArkTS。

## 3. 仓库结构

- `apps/server` 提供 API、静态资源、提醒调度和备份，`apps/web` 为浏览器和原生壳共用的网页。
- `apps/desktop-win`、`apps/shell-android`、`apps/shell-harmony` 对接平台能力。
- `packages/shared` 提供 TypeScript 接口，`deploy` 存放部署工具。家庭数据和私有配置不纳入 Git。

## 4. 架构与核心模块

- 入口 `index.ts` 在启动时检查配置、升级日程表、注册 Fastify 路由，并由单个调度器处理到期任务。每个数据目录只运行一个进程。
- `aiEngine.ts` 处理本地意图和工具调用。私聊只开放查询，写入必须换到共享会话。`modelClient.ts` 负责可选模型的地址约束、月度预算与统计。
- `familyRepo.ts` 从 SQLite 生成 Markdown 快照。直接编辑快照会在下次同步时被覆盖。
- App 和 Windows 桌宠共用 [Q 版与标准比例静态立绘](docs/whale-portraits.md)。应用以站点为单位在本机保存选择，并按账号记住收起状态。独立桌宠将选择保存至 Windows 本地用户目录。
- 0.3.3 支持森野绿（默认）和海盐蓝（蓝白）。可在登录页或应用顶部点调色盘，也可进入「家庭 → 主题配色」。浏览器按站点保存 `hk_theme`。移动应用与原生设置页共享本机主题，Windows 调试窗口与同机桌宠共享 `theme.txt`。立绘选择独立保存。
- 每台设备独立指定服务器 IP 或域名。远程端需要有效 HTTPS 证书。切换服务器不迁移家庭资料。

## 5. 关键数据流与接口

- 生产环境首户需初始化码，后续使用家庭邀请码。会话使用 HttpOnly Cookie，成员切换家庭或退出会断开原实时事件流。服务端对写请求检查同源自定义请求头。
- `/api/events` 发送当前家庭的库存、任务、通知和共享对话更新。页面重新加载数据时取消旧请求。
- 时间入库用 UTC，界面按设备本地时间显示。周期和 Cron 以北京时间计算。单次提醒持久化去重，离线跨过多个周期时合并补发。
- 户主 JSON 导出包括共享会话正文和附件，不含私聊、登录凭据或密钥。运维快照可恢复账号、私聊与附件，存放在非公开目录，恢复后重新登录并按需配置模型。

## 6. 构建与测试

### 构建

- 根目录执行 `pnpm install --frozen-lockfile`、`pnpm build` 和 `pnpm start`。默认监听本机 3100。
- 开发时先执行 `pnpm build:shared`，再分别运行 `pnpm dev:server` 和 `pnpm dev:web`。联调请为 DATA_DIR 指定专用目录。
- 原生端构建参见 [桥接协议](docs/JSBRIDGE_PROTOCOL.md)。

### 测试

- `pnpm check` 运行生产构建、Web 类型检查、服务端和地址测试、Windows 启动器测试与鸿蒙模拟测试。测试使用独立临时库和模拟模型响应。

## 7. 外部依赖

- pnpm 10.34.4 及锁文件固定依赖。ECS 使用 Node.js 与 systemd。LOCAL_ONLY=1 会拒绝模型密钥设置与外部模型调用。

## 8. 已知限制

- Web 关闭时无法保证系统提醒。规则模式支持常见家庭指令，不能执行任意自然语言任务。JSON 导出附件总量上限 32 MiB。服务器快照不能替代异地备份。

## 9. 路线图

- 验证安卓与鸿蒙真机离线提醒及更新。上线前按目标设备决定签名和分发方案。
