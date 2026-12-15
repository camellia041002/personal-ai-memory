import { createHmac } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

class Stop extends Error {}
function requireThat(ok, message) {
  if (!ok) throw new Stop(message);
}

// Only the V8 admin API is used. No client, KV or resource binding changes.
export async function migrate({
  origin, token, mode = "preview", confirmation, fetchFn = fetch,
  directory = path.join(homedir(), ".personal-ai-memory"), report = console.log,
}) {
  requireThat(["preview", "apply", "verify", "reconcile"].includes(mode), "请使用 preview、apply、verify 或 reconcile。");
  let url;
  try { url = new URL(origin); } catch { throw new Stop("请设置 V8_ORIGIN 为自己的 HTTPS 根地址。"); }
  requireThat(url.protocol === "https:" && [url.origin, url.origin + "/"].includes(origin),
    "只填 HTTPS 根地址，不带 /mcp、路径、凭据或参数。");
  requireThat(typeof token === "string" && token.length >= 24 && !/\s/.test(token), "请在本机设置 ADMIN_TOKEN。");

  async function post(action, body) {
    let response;
    try {
      response = await fetchFn(url.origin + "/admin/" + action, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(60000),
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch { throw new Stop(action + " 未完成。请检查网络、HTTPS 和根地址。"); }
    requireThat(response.ok, action + " 返回 HTTP " + response.status +
      (response.status === 401 ? "，请核对管理密钥。" : "，请核对部署和额度。"));
    try { return await response.json(); } catch { throw new Stop(action + " 没有返回有效 JSON。"); }
  }

  const status = await post("index-status", {});
  requireThat(typeof status?.indexVersion === "string" && Array.isArray(status.rows), "无法识别 V8 索引状态。");
  const items = new Map();
  const seen = new Set();
  let cursor;
  for (;;) {
    const page = await post("keys", { limit: 1000, cursor });
    requireThat(Array.isArray(page?.keys) && typeof page.listComplete === "boolean", "无法识别分页结果。");
    for (const item of page.keys) {
      requireThat(typeof item?.key === "string" && item.key && typeof item.index === "boolean" &&
        !items.has(item.key), "列表异常或有重复项。请暂停写入后重新预览。");
      items.set(item.key, item.index);
    }
    if (page.listComplete) break;
    cursor = page.cursor;
    requireThat(typeof cursor === "string" && cursor && !seen.has(cursor), "分页游标缺失或重复，已停止。");
    seen.add(cursor);
  }
  requireThat(items.size, "读到 0 条。请核对 V8 的 MEMORY 是否指向原 Lite KV。");
  const entries = [...items.keys()].sort();
  const keys = entries.filter(key => items.get(key));
  const digest = value => createHmac("sha256", token).update(JSON.stringify(value)).digest("hex");
  const id = digest([url.origin, status.indexVersion, entries.map(key => [key, items.get(key)])]).slice(0, 16);
  report(`总计 ${entries.length}，待建索引 ${keys.length}，按规则排除 ${entries.length - keys.length}。`);
  requireThat(keys.length, "全部记录均按规则排除，无需补建。");
  if (mode === "preview") {
    report("请人工核对旧 KV 绑定、备份和索引就绪情况。清单确认码 " + id);
    return { id };
  }
  const file = path.join(directory, "v8-" + id + ".json");
  let progress;
  try { progress = JSON.parse(await readFile(file, "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") throw new Stop("无法读取本机进度，请检查文件。");
  }
  if (progress) {
    const { done, skipped, pass, check } = progress;
    requireThat(Number.isSafeInteger(done) && done >= 0 && done <= keys.length &&
      Number.isSafeInteger(skipped) && skipped >= 0 && skipped <= done &&
      ["apply", "reconcile"].includes(pass) && digest([id, done, skipped, pass]) === check,
      "本机进度校验失败。请先保留旧进度并核对文件。");
  }
  if (mode === "verify") {
    requireThat(progress?.done === keys.length, "当前清单尚未跑完或已改变。请重新预览，核对绑定及进度。");
    const counts = { ok: 0, skipped: 0 };
    for (const row of status.rows) {
      requireThat(["ok", "skipped"].includes(row.status) && Number.isSafeInteger(row.count) && row.count >= 0,
        "发现待处理或未知的索引状态。请核对 D1，再决定是否重新补建。");
      counts[row.status] += row.count;
    }
    requireThat(counts.ok === keys.length - progress.skipped && counts.skipped === progress.skipped,
      "D1 数量与本次结果不符。请检查旧索引、并发写入或删除。不要自动清理。");
    report("当前清单与 D1 汇总相符。仍需用普通客户端抽查旧内容及换说法检索。");
    return counts;
  }
  requireThat(confirmation === id, "清单确认码不符。请重新 preview 并核对绑定。");
  if (mode === "reconcile" && progress?.pass !== "reconcile") {
    requireThat(progress?.done === keys.length, "先完成当前清单的 apply。");
    progress = null;
  }
  if (progress?.pass === "reconcile" && mode === "apply") {
    throw new Stop("已进入复核轮，请使用 reconcile 继续。");
  }
  let { done = 0, skipped = 0 } = progress || {};
  await mkdir(directory, { recursive: true, mode: 0o700 });
  async function checkpoint() {
    const check = digest([id, done, skipped, mode]);
    const temp = file + "." + process.pid + ".tmp";
    await writeFile(temp, JSON.stringify({ done, skipped, pass: mode, check }), { mode: 0o600 });
    await rename(temp, file);
  }
  await checkpoint();
  while (done < keys.length) {
    const key = keys[done];
    report(`正在处理第 ${done + 1}/${keys.length} 条。`);
    const result = await post("reindex-key", { key });
    requireThat(result?.key === key && (result.index === "ok" ||
      (result.index === "skipped" && result.reason === "empty_content")),
      "未确认本条写入。请检查索引配置，修复后用同一命令续跑。");
    if (result.index === "skipped") skipped++;
    done++;
    await checkpoint();
  }
  report(`本轮已完成 ${done} 条，其中空内容 ${skipped} 条。下一步运行 verify。`);
  return { done, skipped };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    await migrate({ origin: process.env.V8_ORIGIN, token: process.env.ADMIN_TOKEN,
      mode: process.argv[2], confirmation: process.argv[3] });
  } catch (error) {
    console.error(error instanceof Stop ? error.message : "未能完成操作，请检查本机进度目录和服务器响应。");
    process.exitCode = 1;
  }
}
