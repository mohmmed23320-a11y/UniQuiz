import {spawnSync} from "node:child_process"
import {fileURLToPath} from "node:url"
for(const count of [20,50,100,200]){
 const result=spawnSync(process.execPath,[fileURLToPath(new URL("./run.js",import.meta.url)),"load",String(count)],{stdio:"inherit",windowsHide:true})
 if(result.status!==0)process.exit(1)
}
