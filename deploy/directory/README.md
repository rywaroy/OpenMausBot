# 企业目录部署与个人客户端接入

企业提供一个 HTTPS 地址，员工使用各自电脑上的 OpenMausBot。目录负责验证邮箱、同步成员和公开能力、转发协作请求。模型、Skill、MCP 和本地文件留在提供方。任务内容、结果与调用身份会经过目录，目录会保存会话、索引和涉及个人协作的请求记录。

每个工作区主动发起出站连接。个人电脑无需开放入站端口。需要长期在线的团队可以把自己的工作区部署在常开机器上。成员名单中的 `official` 仅用于标识官方来源。仅启动目录容器时，目录中还没有可执行的 Agent。

## 管理员首次部署

在安装了 Docker Compose 的服务器上，从仓库根目录执行以下命令。

```sh
cd deploy/directory
cp .env.example .env
cp members.example.json members.json
chmod 600 .env
```

1. 将 `.env` 中的 `OMB_PUBLIC_URL` 改为客户端能访问的 HTTPS 地址，例如 `https://agents.example.com`。仅同机联调可用 `http://127.0.0.1:8787`。
2. 将 `OMB_SIGNIN_SMTP_URL` 和 `OMB_SIGNIN_SMTP_FROM` 改为企业 SMTP 地址和发件人。用户名和密码中的特殊字符需做 URL 编码。
   仅使用账号密码时，删除两行 SMTP 配置，按下方步骤生成账号后再启动。
3. 在 `members.json` 中填写每个成员的唯一邮箱和姓名，可选 `department`、`employeeId`、`official`。示例邮箱仅用于测试。确保容器内的 node 用户能读取该文件。
4. 已有 HTTPS 网关时，转发至宿主机的 `127.0.0.1:8787`，保留 Origin 和 Cookie，关闭 SSE 响应缓冲，允许长连接和至少 125 秒的上游响应时间。网关和证书由部署方提供。
5. 如需语义检索，使用项目支持的 Node 版本在当前目录运行 `OMB_EMBEDDING_DIR="$PWD/model" node ../../scripts/install-directory-model.ts`，并在个人电脑的仓库根目录运行 `node scripts/install-directory-model.ts`。已有模型可在服务端 `.env` 指定 `OMB_EMBEDDING_DIR` 的绝对路径。两端使用相同的 BGE 模型后，目录同步能力向量，查询向量在本地计算。缺少模型时采用文本检索。

### 创建或重置密码

先在 `members.json` 中添加成员。从 `deploy/directory` 目录执行下列命令，为已有邮箱分配唯一登录名。

```sh
node ../../scripts/directory-account.ts members.json ada@example.com ada
```

命令将随机生成的密码打印一次，重复执行会重置密码。将密码交给对应成员，保护好名单文件，确保容器的 node 用户可读。文件中的 login 字段只包含登录名、随机盐和 scrypt 摘要。密码更新后重新创建目录容器。已经签发的浏览器会话将继续有效到退出或到期。

### 启动目录

```sh
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:8787/api/health
docker compose logs --tail=30 directory
```

健康检查应返回 `{"service":"openmausbot-directory"}`。变更名单后执行 `docker compose up -d --force-recreate --wait` 重新加载成员并复核已有会话。日常升级用 `docker compose up -d --build --wait`。备份时保存成员名单、受保护的环境配置与 Compose 的 data 卷，保留该卷可在重启后继续使用已签发的会话。

## 个人电脑使用账号密码

每台电脑只需启动一个客户端。管理员先在企业目录中创建成员并设置密码。个人电脑在仓库根目录安装依赖并构建前端，然后启动客户端。

```sh
pnpm install --frozen-lockfile
pnpm exec vite build
export OMB_DIRECTORY_ORIGIN=https://agents.example.com
export OMB_WORKSPACES_DIR="$HOME/.openmausbot-workspaces"
export OMB_PORT=28610
export OMB_WORKSPACE_MODE=desktop
node server/workspace-client.ts
```

浏览器打开 [本机客户端](http://127.0.0.1:28610/)。同机测试时，把 `OMB_DIRECTORY_ORIGIN` 换成 Docker 目录的实际地址。前端默认读取仓库的 `dist`，也可用 `OMB_STATIC_DIR` 指定构建目录。

1. 输入企业账号和密码。目录验证成功后，客户端按企业地址和成员邮箱确认本机工作区。首次登录自动创建独立目录、个人 Agent 和企业连接。再次登录恢复原工作区。改登录名并保留成员邮箱时仍使用原工作区。
2. 新建工作区沿用应用的模型设置流程。部署方可通过 `OMB_WORKSPACE_CONFIG` 指定为新成员单独准备的模型配置 JSON 文件，仅在首次创建时复制。请只放允许所有新成员使用的配置，已有工作区沿用各自的配置。
3. 点击左下角当前用户 → **切换账号**。同一浏览器的其他标签页随之更新，地址始终保持不变。工作区、对话和工具配置保存在本机，换电脑登录会建立独立工作区。

### 三种运行模式

选择模式后再启动客户端。企业目录服务继续由 Docker 运行。客户端的登录页和企业协作设置显示当前模式，也可通过 `curl -fsS http://127.0.0.1:28610/api/workspace/mode` 查看。

| `OMB_WORKSPACE_MODE` | 适用场景 | 启动和登录 | 切换或退出账号 |
|---|---|---|---|
| `desktop`（默认） | 员工电脑 | 冷启动仅运行入口进程，打开有效会话或登录时启动一个工作区 | 等待原工作区停止，释放模型和工具进程，回到登录页 |
| `service` | 常开机器 | 恢复名单中已绑定并连接过的工作区。仅名单成员可登录 | 已上线的工作区继续提供能力 |
| `lab` | 同机联调 | 恢复当前企业在本机已连接的工作区，登录新成员后也保持在线 | 其他账号可以继续使用先前账号发布的能力 |

在上文配置好目录地址、工作区父目录和浏览器端口后，三个启动示例如下。每次选一条。切换模式前，先让任务结束，用 Ctrl+C 停止旧客户端，等它退出后再启动。不同客户端应使用各自独立的数据根目录。

```sh
OMB_WORKSPACE_MODE=desktop node server/workspace-client.ts

OMB_WORKSPACE_MODE=service \
  OMB_SERVICE_ACCOUNTS='support@example.com,finance@example.com' \
  node server/workspace-client.ts

OMB_WORKSPACE_MODE=lab node server/workspace-client.ts
```

常驻名单使用企业目录中的成员邮箱，逗号分隔。首次部署时，在这台机器上用名单中各账号逐个登录，完成模型与工具配置并发布能力。之后重启服务会自动恢复。已就绪的常驻工作区进程退出时，客户端会重新启动它。整台服务器重启后的自启由操作系统的服务管理器负责。客户端入口只监听本机，其他成员通过企业目录调用。名单用于指定这台机器托管哪些工作区，能力共享范围沿用原有的发布设置。

### 任务和资源的生命周期

- 个人模式下，切换或退出时若有对话、群组任务、自动化或正在执行的协作请求，界面会提示。点 **返回工作区** 可继续等待，完成后再切换。点 **停止任务并退出** 会中断执行，已完成的外部操作仍然生效。
- 退出成功后，旧浏览器会话失效。客户端等待旧工作区进程真正退出后再返回登录页。新账号沿用同一个入口，内部工作区和 Webhook 的本机端口由系统分配。
- 关闭浏览器标签页会保留客户端进程和会话。个人模式下想释放资源，请使用 **切换账号** 或 **退出登录**。要停止所有常驻工作区，停止客户端进程。
- 客户端正常停止时会向目录报告离线，公开能力随连接断开转为离线。目录服务也需更新镜像。网络突然断开时，成员在线状态按最近一次心跳计算，约 30 秒过期。重新登录后恢复已发布的能力。
- 多人联调优先使用 `lab`。如果只启动一个 `desktop` 客户端，切走丫丫后，她在这台电脑上的 Agent 会离线。要模拟实际部署，可用两个独立客户端分别运行个人工作区和常驻工作区。

### 从多端口版本升级

先停止旧客户端并备份工作区。将 `OMB_WORKSPACES_DIR` 指向旧工作区的共同父目录，各子目录保留原有的 `company-account.json`、`company-link.json`、Agent 配置和数据库。用上面的命令启动一次即可。旧的 `OMB_WORKSPACE_LOGIN` 账号端口表已停用。已有绑定按企业地址和邮箱匹配，未绑定的旧目录保留原样，避免按目录名猜测归属。同一个企业地址下的同一邮箱应只对应一份本机工作区。

## 个人电脑使用邮箱验证码

使用原有个人工作区的单独启动命令进入邮箱绑定流程。

1. 打开个人工作区的 **左下角头像 → 设置 → 这个浏览器 → 企业协作**（桌面版选择“这个应用”），填入企业服务器地址和自己的企业邮箱。
2. 点击 **发送验证码**，输入邮件中的 8 位数字，点击 **登录并加入企业**。当前工作区绑定该地址和邮箱。更换使用者时使用独立的本地工作区。
3. 看到 **已连接** 后，打开 **探索与发现** 查看成员和可用能力。个人 Agent 可以自行发现并调用。新 Agent 在 **能力与共享 → 公开发布** 中选择开放的能力，私有 Agent 保持原有可见范围。
4. 客户端重启后自动恢复，网络中断后自动重连并重新上报已发布能力。电脑关机期间，其本地能力暂停服务。点击 **退出企业账号** 可停止协作并撤销在线会话，本机保留账号绑定、收藏和记录。离线退出时页面会提示服务端撤销尚未确认。

## 本机验收

账号密码模式使用一个本机入口，切换成员并验证发布、发现、调用、资源释放和重启。此前的三客户端邮箱验证记录也已保留。详见[本机 DSH 验收记录](../../docs/directory-docker-acceptance-zh.md)。

在仓库根目录可重复执行登录回归测试，测试使用独立临时数据和本机 SMTP 收件服务。

```sh
node_modules/.bin/vitest run --maxWorkers=1 server/workspace-login.e2e.test.ts server/workspace-account.e2e.test.ts src/components/WorkspaceAccountSettings.dom.test.ts
```
