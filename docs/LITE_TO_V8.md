# 保留 Lite 记忆，给 V8 补索引

[返回首页](../README.md) · [没有旧数据，直接新建 V8](../v8/README.md) · [客户端连接](../CLIENTS.md)

你需要的是让 V8 读到原来的存储空间，再给里面的内容做搜索目录。下面的升级脚本在本机运行，只调用现有 V8 管理接口，不创建资源、不切换客户端、不写入或删除 KV 原文。建索引会用到 Workers AI、D1 和 Vectorize 额度。

## 第一步，确认你拿到的是原来的库

1. 确认旧数据有可恢复的备份。记录原 Lite Worker、客户端地址和 `MEMORY` 绑定的 KV 命名空间 ID。在升级期间暂停旧客户端写入，尤其是删除。保留原有服务和绑定。
2. 在同一 Cloudflare 账号按 [V8 新建步骤](../v8/README.md#新建-v8) 创建**独立**的 V8 Worker 和新索引。按钮会创建空 KV。等 D1 迁移成功和 `cat`、`owner`、`date` 可用，暂时不要在新库里写入测试内容。
3. 打开新 Worker 的 **Settings → Bindings**。把 `MEMORY` 改为原 Lite 的 KV，保持绑定名称不变，保存部署。在自己后续部署用的 `wrangler.jsonc` 里同步更新这一项的 `id`。再次部署后重新核对两处的 KV ID。保留新建的空 KV。
4. 用 V8 的普通凭据在单独的客户端按已知名称读取一条旧记录，自己核对内容。找不到就先停，核对绑定和生效时间。升级脚本只能看到 V8 暴露的清单，**记录数量相同无法证明绑定正确**。

## 第二步，先预览

需要 Node.js 20 或更高版本。从本仓库首页下载并解压完整源码，在含根目录 `package.json` 和 `scripts/v8-migrate.mjs` 的目录打开终端。不需要安装依赖。下面的地址要换成自己的 V8 根地址。管理密钥只在本人可信的本机终端输入，避免屏幕共享和会话录制。

PowerShell 7

~~~powershell
$env:V8_ORIGIN = 'https://your-worker.example.com'
$env:ADMIN_TOKEN = Read-Host '输入 V8 管理密钥' -MaskInput
npm run migrate:v8 -- preview
~~~

Bash

~~~bash
export V8_ORIGIN='https://your-worker.example.com'
read -rs -p '输入 V8 管理密钥 ' ADMIN_TOKEN
echo
export ADMIN_TOKEN
npm run migrate:v8 -- preview
~~~

预览只读 `/admin/index-status` 和所有分页的 `/admin/keys`，不会开始补建或写本地进度。显示总数、可索引数、按规则排除数和本次清单确认码。读到 0 条、分页异常或全部被排除会停止。出现 401 时核对 V8 管理密钥。不要把任何密钥给 AI。

## 第三步，按顺序补建和复核

确认备份、绑定和模型额度后，将下面的 `清单确认码` 换为刚才输出的 16 位字符。请在同一个终端操作，不要同时运行多个升级脚本。此时才开始通过 `/admin/reindex-key` 逐条重建索引。

~~~sh
npm run migrate:v8 -- apply 清单确认码
npm run migrate:v8 -- verify
~~~

- 可按 Ctrl+C 中断。修好报错后重跑同一条 apply 命令，从未确认的那条继续。服务端成功但尚未写本机进度时，最后一条可能再处理一次。空正文会被标记为跳过。进度位于用户主目录的 `.personal-ai-memory`，只保留轮次、计数和校验摘要，不保存地址、密钥、名称或正文。
- 清单确认码取决于访问目标、管理密钥、索引版本、名称与分类。若清单变化，重新预览并核对，使用新码从头补建。相同名称下的**正文修改**无法从清单判断。
- verify 检查当前进度和 D1 状态汇总。数量不符时先查是否混入旧索引、仍有并发写入或已删除的记录。脚本不会清理残留索引。数量相符后，按名称读取几条旧记录，再换一种说法检索。向量写入可能延迟可见。

抽查通过后将客户端改到 V8，先不恢复写入。若升级过程中 Lite 仍有同名内容更新，执行一次复核轮，按同一清单重新处理。中断后仍用 reconcile 续跑。完成后再次执行同一命令不会再扣一轮额度。

~~~sh
npm run migrate:v8 -- reconcile 清单确认码
npm run migrate:v8 -- verify
~~~

最后用普通客户端再次抽查，再恢复写入。完成后关闭该终端，或在 PowerShell 运行 `Remove-Item Env:ADMIN_TOKEN,Env:V8_ORIGIN`，Bash 运行 `unset ADMIN_TOKEN V8_ORIGIN`。

**想退回 Lite** 时，停止运行升级脚本，将客户端指回保留的原 Lite 地址和凭据。两端共用 KV，切回客户端不会撤销原文修改。若后续还要切回 V8，需要根据后续变化重新核对索引。保留数据和备份，避免两端同时写入。

## 交给 AI 的部分

~~~text
先读 docs/LITE_TO_V8.md。帮我检查 Node 版本、当前目录、备份准备和索引配置步骤。
不要索取我的密钥、记忆内容和资源 ID，不要修改绑定或启动写操作。
我自己核对两端绑定并在本机执行预览。请只根据脱敏的数量和报错阶段告诉我下一步。
~~~

如果需要自己调用接口，参见[逐条操作示例](../README.md#从-lite-升级到-v8)。
