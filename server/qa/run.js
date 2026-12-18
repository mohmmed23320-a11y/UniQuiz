import {spawn,fork} from "node:child_process"
import {mkdtempSync,rmSync,existsSync,mkdirSync} from "node:fs"
import {randomBytes} from "node:crypto"
import {fileURLToPath} from "node:url"
import {join} from "node:path"
import {tmpdir} from "node:os"
import {once} from "node:events"
import {createServer} from "node:net"
import {createInterface} from "node:readline"
import mongoose from "mongoose"

const cmd=process.argv[2]
if(!["api","browser","load","inspect"].includes(cmd)) throw Error("Use api, browser, inspect or load")
const root=fileURLToPath(new URL("../../", import.meta.url))
const tools=join(root,".qa","tools","mongod.exe")
const output=join(root,".qa","results")
mkdirSync(output,{recursive:true})
const temp=mkdtempSync(join(tmpdir(),"uniquiz-"))
const host="127.0.0.1"
const socket=createServer().listen(0,host)
await once(socket,"listening")
const port=socket.address().port
socket.close()
await once(socket,"close")
const uri="mongodb://"+host+":"+port+"/uniquiz_test"
// Do not read application .env or accept external database or HTTP targets.
const env={...process.env,NODE_ENV:cmd==="api"?"test":"production",HOST:host,PORT:"0",
 CLIENT_URL:"http://127.0.0.1:5173",ADMIN_PASSWORD:randomBytes(18).toString("hex"),
 JWT_SECRET:randomBytes(32).toString("hex"),MONGODB_URI:uri,MONGODB_DNS_SERVERS:"",TRUST_PROXY:"",
 DOTENV_CONFIG_PATH:join(temp,"no-env"),DOTENV_CONFIG_OVERRIDE:"false",QA_OUTPUT:output,PYTHONUTF8:"1"}
const mongo=spawn(process.env.MONGOD_BIN||(existsSync(tools)?tools:"mongod"),
 ["--dbpath",temp,"--bind_ip",host,"--port",String(port),"--wiredTigerCacheSizeGB","0.25"],
 {cwd:temp,windowsHide:true,stdio:["ignore","pipe","inherit"]})
let worker,db
function waitFor(child,event){
 return new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>fail(Error("Timed out starting "+event)),45000)
  function clear(){
   clearTimeout(timeout)
   child.off("exit",early)
   child.off("error",fail)
   child.off(event,done)
  }
  function early(code){fail(Error("Process exited early: "+code))}
  function fail(err){clear();reject(err)}
  function done(value){clear();resolve(value)}
  child.once("exit",early)
  child.once("error",fail)
  child.once(event,done)
 })
}
try{
 createInterface({input:mongo.stdout}).on("line",line=>{
  if(line.includes("Waiting for connections"))mongo.emit("ready")
 })
 await waitFor(mongo,"ready")
 worker=fork(new URL("./worker.js", import.meta.url),process.argv.slice(3),{env,cwd:temp,windowsHide:true})
 const ready=await waitFor(worker,"message")
 if(!Number.isInteger(ready.port))throw Error("Local worker unavailable")
 env.PORT=String(ready.port)
 env.QA_RUN="disposable"
 if(cmd==="load"){
   db=await mongoose.createConnection(uri,{dbName:"uniquiz"}).asPromise()
   const metrics=()=>{const response=waitFor(worker,"message");worker.send("metrics");return response}
   const {load}=await import("./load.js")
   await load({env,db:db.db,metrics,output})
 }else{
  const child=cmd==="api"?spawn(process.execPath,["--test","api.test.js"],{cwd:join(root,"server"),env,stdio:"inherit"}):
   spawn("python",[join(root,"server","qa","browser.py"),cmd],{cwd:root,env,stdio:"inherit"})
  const [code]=await once(child,"exit")
  if(code!==0)process.exitCode=1
 }
} finally{
 if(db)await db.close()
 if(worker?.connected){
   worker.send("stop")
   await once(worker,"exit")
 }
 if(mongo.pid && mongo.exitCode===null){
   const stopped=once(mongo,"exit")
   mongo.kill()
   await stopped
 }
 // temp is a unique directory created above, never a supplied database path.
 rmSync(temp,{recursive:true,force:true,maxRetries:6,retryDelay:250})
}
