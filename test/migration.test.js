import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { migrate } from "../scripts/v8-migrate.mjs";
import worker from "../v8/worker.js";

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "v8-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = [], writes = [];
  const config = { fail: false, rows: [], keys: ["archive_old", "private-a", "private-b"] };
  const token = "z".repeat(48);
  const options = {
    origin: "https://example.invalid", token, directory, report: msg => output.push(msg),
    fetchFn: async (url, init) => {
      assert.equal(init.redirect, "error");
      const { key } = JSON.parse(init.body);
      if (url.endsWith("/reindex-key")) {
        writes.push(key);
        if (config.fail && key === "private-b") return new Response("sensitive response", { status: 500 });
        return Response.json(key === "private-b" ?
          { key, index: "skipped", reason: "empty_content" } : { key, index: "ok" });
      }
      // Exercise the actual packaged Worker for key classification, auth and D1 status.
      return worker.fetch(new Request(url, init), {
        ADMIN_TOKEN: token,
        MEMORY: { list: async ({ cursor }) => ({
          keys: (cursor ? config.keys.slice(1) : config.keys.slice(0, 1)).map(name => ({ name })),
          list_complete: Boolean(cursor), cursor: "next",
        }) },
        DB: { prepare: () => ({ all: async () => ({ results: config.rows }) }) },
      });
    },
  };
  const run = (mode, confirmation) => migrate({ ...options, mode, confirmation });
  return { run, options, config, writes, output };
}

test("preview is read-only, detects a changed list and never follows redirects", async t => {
  const { run, options, config, writes } = await fixture(t);
  const { id } = await run();
  assert.deepEqual(await readdir(options.directory), []);
  await assert.rejects(run("apply"), /确认码/);
  config.keys.push("private-c");
  await assert.rejects(run("apply", id), /确认码/);
  assert.deepEqual(writes, []);
  for (const origin of ["http://example.invalid", "https://example.invalid/mcp", "https://user@example.invalid"]) {
    await assert.rejects(migrate({ ...options, origin }), /HTTPS/);
  }
});

test("resumes after a failed item, skips history, checks counts and reconciles once", async t => {
  const { run, options, config, writes, output } = await fixture(t);
  const { id } = await run();
  config.fail = true;
  await assert.rejects(run("apply", id), /HTTP 500/);
  await assert.rejects(run("verify"), /跑完/);
  config.fail = false;
  await run("apply", id);
  await run("apply", id);
  assert.deepEqual(writes, ["private-a", "private-b", "private-b"]);
  await assert.rejects(run("verify"), /数量/);
  config.rows = [{ status: "pending", count: 1 }];
  await assert.rejects(run("verify"), /待处理/);
  config.rows = [{ status: "ok", count: 1 }, { status: "skipped", count: 1 }];
  assert.deepEqual(await run("verify"), { ok: 1, skipped: 1 });
  await run("reconcile", id);
  await run("reconcile", id);
  assert.equal(writes.length, 5);
  const [file] = await readdir(options.directory);
  const state = await readFile(path.join(options.directory, file), "utf8");
  assert.doesNotMatch(output.join("") + state, /private-|archive_old|zzz|sensitive response|example.invalid/);
});

test("empty source, repeated cursor and bad credentials stop before any write", async t => {
  const { run, config, options, writes } = await fixture(t);
  config.keys = [];
  await assert.rejects(run(), /0 条/);
  options.fetchFn = async () => Response.json({ rows: [], indexVersion: "test", keys: [], listComplete: false, cursor: "stuck" });
  await assert.rejects(run(), /游标/);
  options.fetchFn = async () => new Response(null, { status: 401 });
  await assert.rejects(run(), /管理密钥/);
  assert.deepEqual(writes, []);
});
