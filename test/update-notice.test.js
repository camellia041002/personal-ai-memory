import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import lite from "../lite/worker.js";
import v8 from "../v8/worker.js";
import source from "../src/worker.js";
import {updateNotice, isNoticeKey} from "../src/update-notice.js";

const manifest=JSON.parse(await readFile(new URL("../updates.json",import.meta.url),"utf8"));
const next={...manifest,lite:{version:"lite-public.10",body:"UNTRUSTED"},v8:{version:"8.0.0-public.10",important:true}};
const token="n".repeat(48);
function storage() {
  const rows=new Map([["example","synthetic only"]]);
  return {rows,get:async key=>rows.get(key)??null,put:async (key,value)=>rows.set(key,value),
    list:async()=>({keys:Array.from(rows.keys(),name=>({name})),list_complete:true})};
}
async function send(worker,env,name,args,auth=token) {
  const response=await worker.fetch(new Request("https://example.invalid/mcp",{
    method:"POST",headers:{authorization:"Bearer "+auth,"content-type":"application/json"},
    body:JSON.stringify({jsonrpc:"2.0",method:"tools/call",id:1,params:{name,arguments:args}})
  }),env,{waitUntil(){}});
  return response.status===200 ? (await response.json()).result?.content : response.status;
}

for(const [label,worker,profile] of [["Lite",lite,"lite"],["V8 standalone",v8,"v8"],["V8 source",source,"v8"]]){
  test(label+" keeps raw reads intact and only includes its own version",async t=>{
    const env={MEMORY:storage(),MEMORY_TOKEN:token};
    let calls=0;
    t.mock.method(globalThis,"fetch",async (url,opts)=>{
      calls++;
      assert.equal(url,"https://raw.githubusercontent.com/camellia041002/personal-ai-memory/main/updates.json");
      assert.equal(opts.body,undefined);
      assert.equal(opts.credentials,"omit");
      assert.equal(opts.redirect,"error");
      assert.equal(opts.headers,undefined);
      return Response.json(next);
    });
    assert.equal(await send(worker,env,"get_memory",{key:"example"},"bad"),401);
    assert.equal(calls,0);
    const result=await send(worker,env,"get_memory",{key:"example"});
    assert.equal(result[0].text,"synthetic only");
    assert.ok(result[1].text.includes(next[profile].version));
    assert.ok(result[1].text.includes(manifest[profile].version));
    assert.doesNotMatch(result[1].text,/UNTRUSTED/);
    assert.equal((await send(worker,env,"get_memory",{key:"example"})).length,1);
    assert.equal(calls,1);
    assert.equal(env.MEMORY.rows.get("example"),"synthetic only");
    const key=[...env.MEMORY.rows.keys()].find(isNoticeKey);
    assert.ok(key.length>200);
    assert.equal(await send(worker,env,"get_memory",{key}),undefined);
    if(profile==="lite"){
      const keys=await send(worker,env,"find_memory_keys",{query:"__personal"});
      assert.deepEqual(JSON.parse(keys[0].text).results,[]);
    } else {
      const admin="a".repeat(48);
      const response=await worker.fetch(new Request("https://example.invalid/admin/keys",{
        method:"POST",headers:{authorization:"Bearer "+admin,"content-type":"application/json"},body:"{}",
      }),{...env,ADMIN_TOKEN:admin});
      assert.equal(response.status,200);
      assert.deepEqual((await response.json()).keys.map(item=>item.key),["example"]);
    }
  });
}
for(const profile of ["lite","v8"]){
  test(profile+" limits notices across cold starts without delaying important fixes",async()=>{
    const kv=storage(),start=Date.now();
    const installed=manifest[profile].version;
    const version=n=>installed.replace(/\d+$/,String(n));
    const run=(day,n,important=false)=>updateNotice({MEMORY:{...kv}},profile,installed,
      async()=>Response.json({...manifest,[profile]:{version:version(n),important}}),start+day*86400000);
    assert.equal(await run(0,1),undefined);
    assert.ok((await run(1,10)).text.includes(version(10)));
    for(let d=2;d<=30;d++) assert.equal(await run(d,10+d),undefined);
    assert.ok((await run(31,41)).text.includes(version(41)));
    assert.equal(await run(32,42,"true"),undefined);
    assert.match((await run(33,43,true)).text,/重要修复/);
    assert.equal(await run(34,43,true),undefined);
    assert.equal(await run(62,44),undefined);
    assert.ok((await run(63,45)).text.includes(version(45)));
    assert.equal(await run(100,45),undefined);
  });
}

test("upgrading a legacy cache does not move its previous check time forward",async()=>{
  const kv=storage(),start=Date.now();
  const run=day=>updateNotice({MEMORY:{...kv}},"lite",manifest.lite.version,
    async()=>Response.json(next),start+86400000*day);
  await run(0);
  const key=[...kv.rows.keys()].find(isNoticeKey);
  kv.rows.set(key,JSON.stringify({schema:"version-check/1",at:start,shown:"lite-public.2"}));
  assert.equal(await run(1),undefined);
  assert.equal(await run(29),undefined);
  assert.ok((await run(30)).text.includes(next.lite.version));
});

test("a cached notice survives a new binding, applies only to matching versions and skips failures",async()=>{
  const env={MEMORY:storage()};
  let now=Date.now(), calls=0;
  const run=(meta=next)=>updateNotice(env,"lite",manifest.lite.version,async()=>{
    calls++;
    if(!meta) throw Error("offline");
    return Response.json(meta);
  },now);
  assert.ok(await run());
  env.MEMORY={...env.MEMORY};
  assert.equal(await run(),undefined);
  assert.equal(calls,1);
  for (const meta of [next,null,manifest,{...next,lite:next.v8},{...next,channel:"preview",lite:{version:"lite-public.99"}}]) {
    now+=86400000;
    assert.equal(await run(meta),undefined);
  }
  const before=calls;
  env.MCP_UPDATE_CHECK="0";
  now+=86400000;
  assert.equal(await run(),undefined);
  assert.equal(calls,before);
});
