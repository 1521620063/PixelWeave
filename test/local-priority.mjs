import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StdioClientTransport} from "@modelcontextprotocol/sdk/client/stdio.js";
import {createServer} from "node:http";
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import assert from "node:assert/strict";
const dir=mkdtempSync(tmpdir()+"/pw-test-");
const cfg=JSON.parse(readFileSync("pixelweave.config.json","utf8"));
const order=cfg.modelPriority;
let expectedQuality;
let calls=[],status=503,win=0,reason="no available channel";
const png="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const server=createServer(async(req,res)=>{
 let s="";for await(const part of req)s+=part;
 if(req.url.endsWith("/edits")){
   assert.ok(s.includes('name="quality"\r\n\r\n'+expectedQuality+'\r\n'));
   res.end(JSON.stringify({data:[{b64_json:png}]}));return;
 }
 const body=JSON.parse(s);
 assert.equal(body.quality,expectedQuality ?? (body.model.startsWith("gpt-image-")?"high":undefined));
 calls.push(body.model);
 assert.equal(body.aspect_ratio,"16:9");
 if(calls.length!==win){res.writeHead(status);res.end(reason);return}
 res.end(JSON.stringify(body.messages?{choices:[{message:{content:"![image](data:image/png;base64,"+png+")"}}]}:{data:[{b64_json:png}]}));
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const providers=cfg.providers.map(({name,protocol,models,defaultModel})=>({name,protocol,models,defaultModel,baseUrl:"http://127.0.0.1:"+server.address().port,apiKey:"mock"}));
writeFileSync(dir+"/config.json",JSON.stringify({modelPriority:order,providers,outputDir:dir}));
const client=new Client({name:"local-test",version:"1"});
try{
 await client.connect(new StdioClientTransport({command:process.execPath,args:["dist/index.js"],env:{PIXELWEAVE_CONFIG:dir+"/config.json"}}));
 async function run(args={}){
 calls=[];
 return client.callTool({name:"generate_image",arguments:{prompt:"test",aspect_ratio:"16:9",...args}});
 }
 for(win=1;win<=order.length;win++){
 const r=await run();assert.deepEqual(calls,order.slice(0,win));assert.equal(r.content[1]?.type,"image",r.content[0].text);
 }
 win=0;
 for(const [code,msg,n] of [[429,"rate limit",7],[403,"insufficient balance",1],[503,"content policy",1],[504,"timeout",1],[400,"bad input",1]]){
 status=code;reason=msg;assert.ok((await run()).isError);assert.equal(calls.length,n);
 }
 status=503;reason="unavailable";await run({model:order[2]});assert.deepEqual(calls,[order[2]]);
 win=1;
 for(const quality of ["auto","low","medium","high"]){
   expectedQuality=quality;
   for(const model of order.slice(0,2)){
     assert.ok(!(await run({model,quality,extra:{quality:"legacy"}})).isError);
   }
 }
 expectedQuality="low";
 assert.ok(!(await run({extra:{quality:"low"}})).isError);
 for(const quality of [undefined,"medium"]){
   expectedQuality=quality ?? "high";
   const result=await client.callTool({name:"edit_image",arguments:{prompt:"test",quality,images:["data:image/png;base64,"+png]}});
   assert.ok(!result.isError,result.content[0].text);
 }
 console.log("PASS",order);
}finally{await client.close();server.close();rmSync(dir,{recursive:true,force:true})}
