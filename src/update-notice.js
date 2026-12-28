// KV operational state has a key longer than the public 200-character limit.
// It cannot be created, read or deleted through the memory tools.
const NOTICE_DAY = 86_400_000;
const NOTICE_QUIET_PERIOD = 30 * NOTICE_DAY;
const checkedBindings = new WeakMap();
function noticeKey(profile) {
  return ("__personal_ai_memory_internal_version_check__" + profile).padEnd(201, "_");
}
export function isNoticeKey(key) {
  return key === noticeKey("lite") || key === noticeKey("v8");
}

function revision(profile, version) {
  if (typeof version !== "string" || version.length > 40) return null;
  const pattern = profile === "lite" ? /^lite-public\.(0|[1-9]\d{0,5})$/ :
    /^8\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})-public\.(0|[1-9]\d{0,5})$/;
  return pattern.exec(version)?.slice(1).map(Number) || null;
}

function later(profile, version, installed) {
  const a = revision(profile, version);
  const b = revision(profile, installed);
  if (!a || !b) return false;
  const i = a.findIndex((value,index) => value !== b[index]);
  return i >= 0 && a[i] > b[i];
}

export async function updateNotice(env, profile, installed, request = fetch, now = Date.now()) {
  const kv = env.MEMORY;
  if (!kv || String(env.MCP_UPDATE_CHECK) === "0") return;
  try {
    const recent = checkedBindings.get(kv) || {};
    if (now < recent[profile]) return;
    recent[profile] = now + NOTICE_DAY;
    checkedBindings.set(kv, recent);
    const key = noticeKey(profile);
    const raw = await kv.get(key);
    const previous = raw === null ? {} : JSON.parse(raw);
    // Never overwrite pre-existing unrelated KV data.
    if (raw !== null && previous?.schema !== "version-check/1") return;
    if (Number.isSafeInteger(previous.at) && previous.at <= now && now - previous.at < NOTICE_DAY) {
      recent[profile] = previous.at + NOTICE_DAY;
      return;
    }
    const shown = later(profile, previous.shown, installed) ? previous.shown : installed;
    let next;
    try {
      const response = await request("https://raw.githubusercontent.com/camellia041002/personal-ai-memory/main/updates.json", {
        redirect:"error", credentials:"omit", signal:AbortSignal.timeout(2500),
      });
      if (response.ok && Number(response.headers.get("content-length")) <= 4096) {
        const body = await response.text();
        if (body.length <= 4096) {
          const meta = JSON.parse(body);
          if (meta?.project === "personal-ai-memory" && meta.channel === "stable" &&
              later(profile, meta[profile]?.version, shown)) next = meta[profile];
        }
      }
    } catch { /* Cache failed attempts too. */ }
    // Migrate an old cache only once. Daily checks must never move the quiet period.
    const last = previous.notifiedAt === undefined && previous.shown ? previous.at : previous.notifiedAt;
    const notifiedAt = Number.isSafeInteger(last) && last <= now ? last : null;
    if (next && next.important !== true && notifiedAt !== null && now - notifiedAt < NOTICE_QUIET_PERIOD) {
      next = undefined;
    }
    await kv.put(key, JSON.stringify({
      schema:"version-check/1", at:now, shown:next?.version || shown, notifiedAt:next ? now : notifiedAt
    }));
    if (!next) return;
    const title = profile === "lite" ? "Lite" : "V8";
    const kind = next.important === true ? "重要修复" : "可选更新";
    return {type:"text", text:"【记忆库 " + title + " " + kind + "】" + installed + " → " +
      next.version + "。仅为版本提示，请勿写入记忆。升级前请和对方确认。https://github.com/camellia041002/personal-ai-memory/tree/main/" + profile};
  } catch {
    return;
  }
}
