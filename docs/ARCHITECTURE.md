# 鲸鱼娘管家架构与自部署

鲸鱼娘管家用一个家庭服务器保存账号、日程、物品、家庭记忆和附件。每台设备可以选择自己的服务器，无需重新编译客户端。对外访问使用已安装有效证书的 HTTPS 根地址。

## 客户端和数据流

```text
浏览器、Android WebView、鸿蒙 Web、Windows Edge
                 │ HTTPS 同源请求和 SSE 实时事件
                 ▼
       Nginx 终止 TLS，关闭事件流缓冲
                 │ 本机 127.0.0.1:3100
                 ▼
     Fastify API、React 静态资源、单实例调度器
                 │
                 ├─ SQLite WAL，管理账号、会话、家庭权限和记录
                 ├─ families/<家庭 ID>/，存放附件和自动生成的摘要
                 └─ _backups/，仅供运维人员访问
```

- 页面会向所选的服务器发出登录请求。切换前核对完整的域名、IP 和端口。家庭数据留在原服务器，想加入同一家人的空间需选同一地址并使用邀请码。
- 登录页和家庭设置都可以换服务器。普通浏览器只在当前站点记住最近的目标地址，再次访问可用书签。移动 App 有独立的原生设置。Windows 在当前系统用户的本地目录保存选择。
- 点击登录页头像、导航区的鲸鱼娘或家庭设置中的立绘，可选择 Q 版和标准比例。导航区还可看最近的待办、进入日程或聊天。Windows 桌宠独立运行。详见[各端设置和构建](JSBRIDGE_PROTOCOL.md)。
- 默认启用本地规则，可查询、记账式录入物品、记录日程和整理家庭记忆。规则不识别的请求会给出示例。服务端不会调用付费模型。浏览器语音输入使用设备或浏览器自身的识别功能，具体处理方式取决于平台。
- 私聊仅当前账号可见。服务管理员能访问数据库和运维快照，应只使用信任的服务器。时间、权限和备份格式见[技术设计](../TDD.md)。

## 先在本机启动

在仓库根目录使用 Node.js 22.11 或更新的 22.x 和 pnpm 10.34.4。

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm start
```

打开 [本机页面](http://localhost:3100/)，注册账号并建家。默认数据在根目录的 `data/`。仅本机开发可以使用 HTTP。开发库与生产库各自使用独立目录。模拟数据只在非生产模式显式设置 `DEMO_MODE=1` 且家庭表为空时创建。

## 自部署选项

### Ubuntu 专用服务器

适用于独立的 Ubuntu 24.04 x86-64 主机。以下步骤会安装 Node.js、Nginx、Certbot 和 systemd 服务。已有其他站点的机器需要先检查 Nginx 配置和端口使用情况。

1. 在 Windows 上用 OpenSSH 核实目标主机指纹并确认可以使用密钥登录。用 Windows PowerShell 执行 `./deploy/connection.ps1`，在本机填写 SSH 连接参数。脚本使用当前用户的 DPAPI 加密保存到 `.deploy-local/`，密钥内容不写入仓库。
2. 在服务器上以 root 身份运行已审阅的 [prepare-ubuntu.sh](../deploy/prepare-ubuntu.sh)。脚本创建专用服务账号和仅 root 可读的 `/etc/ai-housekeeper/server.env`。发布工具按 root SSH 和专用主机设计。
3. 在本机完成 `pnpm check` 后，使用 PowerShell 7 执行 `./deploy/publish.ps1`。它仅上传构建结果、依赖清单和服务单元，并验证文件哈希。服务以 housekeeper 用户运行，只监听回环地址。新版本健康检查失败会尝试切回旧版本。
4. 在仅有 SSH 时，双击 [open-tunnel.cmd](../deploy/open-tunnel.cmd)，保留窗口并访问 [本机 SSH 隧道](http://localhost:18351/)。双击 [open-access.cmd](../deploy/open-access.cmd) 可在本机查看首次建家授权码。注册第一个家庭后，其他账号使用家庭邀请码。隧道只供当前电脑使用。
5. 如果需要公网 IP 证书，先检查入站 TCP 80、443。保持 3100 和 3199 不对公网开放。把 [https-ip.sh](../deploy/https-ip.sh) 放到服务器上，以 root 执行 `bash https-ip.sh <公网IPv4> challenge`，将占位符替换为自己的地址。确认外网可读取 `http://<公网IPv4>/.well-known/acme-challenge/check` 且正文为 `housekeeper-ready`。
6. 确认同意 [Let’s Encrypt 订户协议](https://letsencrypt.org/repository/) 和 IP 出现在公开证书日志后，再运行 `bash https-ip.sh <公网IPv4> issue`。脚本申请短期 IP 证书，配置 Nginx 反代和每日两次续期检查。保留 HTTP 验证路径。核验服务可用性和证书有效期后，手机可直接填写该 IP。使用已有域名的用户可自行在反向代理配置域名证书。
7. 通过 `systemctl list-timers 'ai-housekeeper*'` 检查定时器。查看 `journalctl -u ai-housekeeper.service` 了解启动错误。备份每天北京时间 03:30 运行，最多保留最近七份自动快照。按需另外保存加密的异地副本。

### Docker Compose

在本机生成两段独立的随机值，可使用 `node -p "require('node:crypto').randomBytes(32).toString('hex')"` 分别执行两次。将它们分别保存为仓库根目录本机 `.env` 中的 `ENCRYPTION_SECRET`（至少 32 个字符）和 `SETUP_CODE`（至少 20 个字符）。妥善保存，避免提交、共享或随重启更改。

执行 `docker compose up -d --build`。生产模式只发布到本机 3100，数据保存在 `housekeeper_data` 命名卷。远程使用时在前方配置 HTTPS 反向代理，转发真实客户端地址，对 SSE 禁用缓冲。Compose 自身不安装上述 systemd 定时器。

## 运维快照

在构建后的仓库根目录执行下列命令，先把 `DATA_DIR` 指向正确的数据目录。恢复目标必须是新的目录。生产环境还应确认服务用户对恢复文件有读写权限。

```sh
node --experimental-sqlite apps/server/dist/systemBackup.js backup
node --experimental-sqlite apps/server/dist/systemBackup.js verify <快照目录>
node --experimental-sqlite apps/server/dist/systemBackup.js restore <快照目录> <新数据目录>
```

恢复后先独立验证账号、日程和附件，再停服切换数据目录。快照包含私聊和密码哈希，排除登录会话与模型密钥。户主在应用里下载的共享资料 JSON 仅供查阅或迁移共享记录，不能用于上述整库恢复。
