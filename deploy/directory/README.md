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

为本机个人工作区准备以下格式的配置，例如 `$HOME/omb-login.json`。普通个人电脑写一条记录。同机模拟多个工作区时，所有客户端共用这份配置，每条记录指向一个独立的本机工作区进程。只列入本机可信的 OpenMausBot 端口。每个工作区要有单独的数据目录，保留原来的 `OMB_DATA_DIR` 即可沿用已有 Agent 和对话。已有绑定的工作区需要匹配原目录地址和邮箱。

```json
{
  "origin": "https://agents.example.com",
  "workspaces": [
    { "username": "ada", "email": "ada@example.com", "port": 28610 },
    { "username": "lin", "email": "lin@example.com", "port": 28620 }
  ]
}
```

1. 在各个人工作区原启动命令的环境中设置 `OMB_WORKSPACE_LOGIN="$HOME/omb-login.json"` 和相应的 `OMB_PORT`。此模式用于本机浏览器，使用 `http://127.0.0.1:端口` 打开客户端。
2. 在任一入口输入账号和密码。客户端按配置在本机转交登录请求，目录验证身份后自动打开该成员的工作区。首次登录会建立企业连接，后续复用已有连接。
3. 左下角点击当前用户 → **切换账号**，输入另一组凭据。切换会注销当前页面对应的浏览器会话。工作区进程和已公开的 Agent 保持在线，可继续为其他成员提供服务。
4. 前端窗口刷新后可继续使用有效会话。需要停止公开服务时，在 Agent 设置里撤回发布，或关闭该工作区进程。

## 个人电脑使用邮箱验证码

此模式保留原来的邮箱绑定流程，启动客户端时省略 `OMB_WORKSPACE_LOGIN`。

1. 打开个人工作区的 **左下角头像 → 设置 → 这个浏览器 → 企业协作**（桌面版选择“这个应用”），填入企业服务器地址和自己的企业邮箱。
2. 点击 **发送验证码**，输入邮件中的 8 位数字，点击 **登录并加入企业**。当前工作区绑定该地址和邮箱。更换使用者时使用独立的本地工作区。
3. 看到 **已连接** 后，打开 **探索与发现** 查看成员和可用能力。个人 Agent 可以自行发现并调用。新 Agent 在 **能力与共享 → 公开发布** 中选择开放的能力，私有 Agent 保持原有可见范围。
4. 客户端重启后自动恢复，网络中断后自动重连并重新上报已发布能力。电脑关机期间，其本地能力暂停服务。点击 **退出企业账号** 可停止协作并撤销在线会话，本机保留账号绑定、收藏和记录。离线退出时页面会提示服务端撤销尚未确认。

## 本机验收

用三个独立的数据目录模拟三台电脑，使用同一个目录地址。每台电脑配置自己的模型和工具。按顺序验证登录、发布、发现、调用、重连和退出。详见[本机 DSH 验收记录](../../docs/directory-docker-acceptance-zh.md)。

在仓库根目录可重复执行登录回归测试，测试使用独立临时数据和本机 SMTP 收件服务。

```sh
node_modules/.bin/vitest run --maxWorkers=1 server/workspace-account.e2e.test.ts src/components/WorkspaceAccountSettings.dom.test.ts
```
