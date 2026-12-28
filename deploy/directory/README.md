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

## 个人电脑优先使用本机工作区

在仓库根目录用 Node.js 24 安装依赖、构建前端并启动。每台电脑只需一个客户端。

```sh
pnpm install --frozen-lockfile
pnpm exec vite build
export OMB_DIRECTORY_ORIGIN=https://agents.example.com
export OMB_LOCAL_WORKSPACE="$HOME/.openmausbot-workspaces/local"
export OMB_PORT=28610
node server/workspace-client.ts
```

打开[本机客户端](http://127.0.0.1:28610/)。同机测试可将 `OMB_DIRECTORY_ORIGIN` 改为实际目录地址，例如 `http://127.0.0.1:8787`。前端默认读取仓库的 `dist`，也可通过 `OMB_STATIC_DIR` 指定构建目录。

1. 默认 `desktop` 模式直接打开本机工作区。未登录即可使用本机 Agent、群组和对话。模型本身所需的网络与凭据由各模型决定。
2. 在左侧 **本机工作区** 输入企业账号和密码，登录后打开 **探索与发现** 查看公开能力。配置过目录的客户端会恢复已有企业连接。未指定目录地址时可先使用本机，或从企业协作设置走邮箱验证。
3. 有管理权的账号在 **本机工作区 → 远程工作区** 下选择目标，点击 **进入管理**。同一浏览器的标签页一起切换，地址保持不变。确认侧栏显示 **远程 · 工作区名称** 后再修改配置。
4. 通过 **新建或分享** 创建 Agent，选择服务器可用的模型。在服务器的 MCP 设置中添加并启用服务，为 Agent 选用该服务。在 Agent 的技能设置中添加并启用 Skill。打开 **能力与共享 → 公开发布**，扫描并选择要公开的工具、技能及能力说明后保存。命令、路径、凭据及网络地址均从服务器容器解析。
5. 点击 **返回本机** 即可让个人 Agent 查询刚发布的内容。关闭管理页面后，服务器继续运行。本机的 Agent、群组、收藏缓存和对话保存在本机。企业索引、收藏和对外分享设置按目录及成员身份区分，换账号后本机对话和 Agent 仍然可见。
6. **退出企业账号** 断开目录，保留本机工作区。企业登录用于协作与发现。多人共用一台电脑且希望各自保有私密记录时，请用下文的 `shared` 模式或独立系统账号。

## Docker 托管团队工作区

同一主机可以运行多个常驻工作区，所有工作区共用一个管理入口。每个工作区有独立数据目录、身份和执行进程。管理者能配置命令型 MCP，拥有服务器工作区管理权限。请只将彼此信任的工作区放在同一个容器里，独立信任范围请分别部署。成员的公开调用权与管理权分别配置。

### 准备服务身份和模型

先按上文建立成员和管理员账号。下例使用 `support@example.com` 作为常驻工作区，`ada@example.com` 作为管理员。请换成实际名单中的邮箱。在仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm exec vite build
node scripts/bundle-server.mjs
cd deploy/directory
umask 077
mkdir -p workspaces service-config
node ../../scripts/directory-workspace.ts members.json services.json \
  support@example.com https://manage.example.com ada@example.com
```

脚本为目标创建服务密钥，写入 `services.json`，把密钥摘要、管理地址和管理员邮箱列表写入 `members.json`。末尾可传多个管理员邮箱。再次执行会替换该目标的管理员名单并保留密钥。为其他工作区重复执行即可。目录服务只挂载成员文件。管理服务只挂载服务密钥。两份文件及工作区目录都需要容器内 UID 1000 有相应的读取或写入权限。

在 `service-config/client.json` 放入新工作区的模型模板。可从 `{}` 起步，再通过管理页配置模型。模板只在新建时复制。已部署工作区从各自的 `config.json` 读取。默认镜像基于 Node.js 24，命令型模型和工具需要另外提供 Linux 可执行程序。使用 DSH 时将 `OMB_WORKSPACE_RUNTIME` 指向已安装 Linux 版 DSH 的基础镜像，使用 `customAcp` 实例，CLI 指向容器内的启动程序，服务凭据放在服务器只读配置中。可在 `/config` 挂载启动脚本和配置文件，使用每个工作区独立的 `$HOME`。本机验收使用的镜像为 linux/amd64，ARM 主机运行该镜像需要在 Compose 覆盖文件为 workspaces 指定 `platform: linux/amd64`。

### 启动和管理

将下列设置追加到同目录的 `.env`。管理地址需与上一步一致，目录地址继续用 `OMB_PUBLIC_URL`。管理地址和目录地址分别由 HTTPS 网关转发到对应端口，保留原始 Host，支持长连接、WebSocket 和流式响应。同机可用 `http://127.0.0.1:28630` 作为管理地址。

```dotenv
OMB_SERVICE_PUBLIC_URL=https://manage.example.com
OMB_WORKSPACE_PORT=28630
OMB_SERVICE_KEYS=./services.json
OMB_SERVICE_CONFIG=./service-config
OMB_SERVICE_DATA=./workspaces
```

```sh
docker compose -f compose.yaml -f workspaces.yaml up -d --build --wait
docker compose -f compose.yaml -f workspaces.yaml logs --tail=30 workspaces
```

服务启动时根据密钥文件恢复或创建工作区，主动连接目录。重启容器时沿用挂载目录。修改成员或管理员配置后，加上 `--force-recreate` 重新创建两个容器。已签发的管理会话可延续到退出或过期，紧急撤权还需撤销已有会话。

- 日常管理推荐使用个人客户端。客户端向目录申请一次性凭据，30 秒内由目标工作区兑换。远程会话保存在本机客户端进程中，退出远程管理时请求注销。
- 也可直接打开管理地址，输入管理员自己的账号密码，有多个工作区时选择目标。服务运行与浏览器登录互相独立。
- 备份时保留目录数据卷、成员名单、服务密钥、配置及所有工作区。迁移已有工作区时先停旧进程，再把整个目录放入 `OMB_SERVICE_DATA`，根据 `company-account.json` 中的企业地址和邮箱匹配。把宿主机工具路径换成容器路径后，重新扫描、核对并发布受影响的能力。

### 运行模式和旧版升级

| `OMB_WORKSPACE_MODE` | 用途 | 行为 |
|---|---|---|
| `desktop`（默认） | 个人电脑 | 固定使用 `OMB_LOCAL_WORKSPACE`，默认是 `OMB_WORKSPACES_DIR/local`。退出企业账号后继续运行 |
| `shared` | 共用电脑 | 延续旧个人模式，登录时按企业地址与邮箱选择独立工作区。切换时等待旧进程退出，有任务进行中会提示 |
| `service` | 常驻服务器 | 自动托管密钥文件中的工作区。兼容旧的 `OMB_SERVICE_ACCOUNTS` 逗号分隔名单，单用名单时需首次登录建立连接 |
| `lab` | 同机联调 | 并行恢复多个已绑定工作区，切走或退出浏览器后继续在线 |

从旧版升级先关闭旧进程并备份。已有个人数据时，明确将 `OMB_LOCAL_WORKSPACE` 指向之前含有 `bots.json` 和 `messages.db` 的个人目录，例如 `$HOME/.openmausbot-experience/workspaces/owner`。首次使用时按原绑定复制发布设置、私有能力和协作线程到 `collaboration` 子目录。每个运行实例使用独立的数据目录，同一份工作区只启动一次。使用 `shared` 或 `lab` 时将 `OMB_WORKSPACES_DIR` 指向相应工作区的共同父目录。

## 个人电脑使用邮箱验证码

使用原有个人工作区的单独启动命令进入邮箱绑定流程。

1. 打开个人工作区的 **左下角头像 → 设置 → 这个浏览器 → 企业协作**（桌面版选择“这个应用”），填入企业服务器地址和自己的企业邮箱。
2. 点击 **发送验证码**，输入邮件中的 8 位数字，点击 **登录并加入企业**。当前工作区绑定该地址和邮箱。更换使用者时使用独立的本地工作区。
3. 看到 **已连接** 后，打开 **探索与发现** 查看成员和可用能力。个人 Agent 可以自行发现并调用。新 Agent 在 **能力与共享 → 公开发布** 中选择开放的能力，私有 Agent 保持原有可见范围。
4. 客户端重启后自动恢复，网络中断后自动重连并重新上报已发布能力。电脑关机期间，其本地能力暂停服务。点击 **退出企业账号** 可停止协作并撤销在线会话，本机保留账号绑定、收藏和记录。离线退出时页面会提示服务端撤销尚未确认。

## 本机验收

本轮覆盖本机使用、企业登录、远程管理、发布、发现、调用和重启。此前的三客户端邮箱验证记录也已保留。详见[本机 DSH 验收记录](../../docs/directory-docker-acceptance-zh.md)。

在仓库根目录可重复执行登录回归测试，测试使用独立临时数据和本机 SMTP 收件服务。

```sh
node_modules/.bin/vitest run --maxWorkers=1 server/workspace-login.e2e.test.ts server/workspace-account.e2e.test.ts src/components/WorkspaceAccountSettings.dom.test.ts
```
