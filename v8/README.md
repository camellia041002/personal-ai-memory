# personal-ai-memory V8

[返回项目首页](../README.md) · [查看完整文档导航](../docs/README.md)

V8 是带混合搜索和索引恢复能力的完整版本。它仍是一个部署在你自己 Cloudflare 账号里的外置 MCP 记忆系统；一个 AI 可以使用，也可以让多个支持远程 MCP 的客户端连接同一份记忆。

- **还没存过记忆**，从[新建 V8](#新建-v8)开始。
- **已有 Lite 数据**，先看[升级脚本的使用说明](../docs/LITE_TO_V8.md)，确认备份和绑定后再部署。
- **只差连接**，直接看[连接示例](../CLIENTS.md)。

> [!WARNING]
> **已经在用 Lite 的朋友，不要直接点击下面的 V8 部署按钮。** 按钮会新建一个空的 KV，因此刚部署好的 V8 暂时看不到旧记忆。原来的记忆没有丢，只是新 Worker 的 `MEMORY` 还没有接到原来的 KV。请先阅读[《从 Lite 升级到 V8》](../README.md#从-lite-升级到-v8)：部署后把 `MEMORY` 绑定回原来的 KV，再为旧记忆补建索引。

## 新建 V8

先准备两条不同的 64 位随机字母数字串，按[生成说明](../docs/GENERATE_TOKEN.md)保存在自己的密码管理器。

[![Deploy V8 to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/camellia041002/personal-ai-memory/tree/main/v8)

部署页会自动准备 Worker、KV、D1、Vectorize 和 Workers AI。你需要完成三项输入：

1. `MEMORY_TOKEN`：至少 43 位的随机字母数字串，是普通保存和读取的钥匙。
2. `ADMIN_TOKEN`：另一条不同的随机串，只用于索引检查和恢复。
3. Vectorize：填写 `Dimensions = 1024`、`Metric = cosine`。

部署命令会自动执行 D1 migration，并请求创建 `cat`、`owner`、`date` 三个 Vectorize metadata index。Cloudflare 的 metadata index 创建是异步的；部署后应等它们在控制台中显示，再测试带筛选的语义搜索。

连接方式与 Lite 相同：

```text
Bearer: https://你的项目名.你的子域名.workers.dev/mcp
单 URL: https://你的项目名.你的子域名.workers.dev/mcp/你的MEMORY_TOKEN
```

当前这个 V8 按钮已完成本地配置、打包和 dry-run 检查，但还没有使用全新 Cloudflare 资源做端到端验证，因此不能把它宣传成“已验证的一键部署”。

## 试一条能看出区别的记录

等 [Vectorize 元数据索引](https://developers.cloudflare.com/vectorize/get-started/intro/) 创建完成，再存第一条测试内容。先用普通客户端确认工具里有 `search_memories`。在新库里可以这样测试。

~~~text
生成一个全新的随机测试名称，确认无同名记录。保存“野餐毯放在玄关竹篮里”，按名称读回来。
再实际调用 search_memories 搜“周末去草坪坐，该去哪里找坐垫？”。告诉我工具是否命中刚才的名称。
不要靠聊天上下文猜答案。核对名称和内容后，只删这次创建的那条。
~~~

读得到、搜不到时，先看保存结果的 `index`。若为 `pending`，请核对 D1、Workers AI 和 Vectorize 绑定。若为 `ok`，等向量可见后再试一次原句和另一种说法。换句话检索不保证每次命中。

## 交给 Agent

~~~text
我想新建 V8。请先读 v8/README.md，已有 Lite 数据就停下并转到 docs/LITE_TO_V8.md。
帮我核对 V8 的资源、维度 1024、距离 cosine 和三个筛选索引。需要我在控制台输入两把不同的密钥时提醒我，不要索取或打印。
只用虚构记录测试，分别报告按名称读取、实际搜索命中和清理结果。不要改动旧库。
~~~
