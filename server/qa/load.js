import {writeFileSync} from "node:fs"
import {join} from "node:path"
import {setTimeout as sleep} from "node:timers/promises"
import assert from "node:assert/strict"

const round=x=>Number(x.toFixed(2))
function summarize(requests){
 const times=requests.map(r=>r.ms).sort((a,b)=>a-b)
 const p=n=>round(times[Math.ceil(times.length*n)-1])
 const count=times.length
 const failed=requests.filter(r=>!r.ok).length
 const bytes=requests.map(r=>r.bytes)
 const seconds=(Math.max(...requests.map(r=>r.end))-Math.min(...requests.map(r=>r.start)))/1000
 return {count,success:count-failed,failed,errorPercent:round(100*failed/count),seconds:round(seconds),rps:round(count/seconds),
 avg:round(times.reduce((x,y)=>x+y,0)/count),p50:p(.5),p95:p(.95),p99:p(.99),max:p(1),
 avgBytes:round(bytes.reduce((x,y)=>x+y,0)/count),maxBytes:Math.max(...bytes)}
}

export async function load({env,db,metrics,output}){
 const size=Number(process.argv[3]||200)
 assert.ok([20,50,100,200].includes(size))
 const mode=process.argv.includes("--constrained")?"constrained":process.argv.includes("--paced")?"paced":"burst"
 const url="http://127.0.0.1:"+env.PORT+"/api/"
 const requests=[]
 const errors=[]
 const report={size,mode}
 const file=join(output,"load-"+mode+"-"+size+".json")
 async function api(label,path,body,token){
   const start=performance.now()
   let status=0,bytes=0,ok=false
   try{
     const r=await fetch(url+path,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},
       body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000)})
     status=r.status
     const buffer=await r.arrayBuffer()
     bytes=buffer.byteLength
     const data=JSON.parse(Buffer.from(buffer))
     if(!r.ok)throw Error(label+" HTTP "+status)
     ok=true
     return data
   }finally{
    const end=performance.now()
    if(label)requests.push({label,start,end,ms:end-start,ok,status,bytes})
   }
 }
 const {token}=await api(null,"login",{password:env.ADMIN_PASSWORD})
 const questions=Array.from({length:60},(_,j)=>({question:"السؤال "+j+" عن CH₄ والميثان",options:["واحد","اثنان","ثلاثة","أربعة"],correctAnswer:j%4,explanation:"شرح "+j}))
 const {id}=await api(null,"admin/exams",{title:"Local load",year:"1",department:"قسم",faculty:"كلية",university:"جامعة",duration:30,mode:"exam",review:"score",questions},token)
 const students=Array.from({length:size},(_,i)=>i)
 const all=async fn=>{
   const r=await Promise.allSettled(students.map(fn))
   const failures=r.filter(x=>x.status==="rejected")
   if(failures.length)throw Error(failures.length+" student operations failed: "+failures[0].reason.message.slice(0,120))
   return r.map(x=>x.value)
 }
 const start=label=>all(i=>api(label,"exams/"+id+"/start",{name:"طالب اختبار محلي "+label+i}))
 const expected=i=>questions.map((q,j)=>(j+i)%3===0?(q.correctAnswer+1)%4:q.correctAnswer)
 const dashboard=()=>api("dashboard","admin/results/"+id,null,token)
 const before=await metrics()
 const begin=performance.now()
 try{
   await all(async()=>{const e=await api("open","exams/"+id);assert.ok(e.open&&!e.questions&&e.total===60)})
   const sessions=await start("start")
   let answering=true
   const poll=(async()=>{
    do {
      await dashboard()
      await sleep(mode==="paced"?15000:1000)
    }while(answering)
   })().catch(e=>errors.push(e.message))
   try{
    await all(async i=>{
     const answers=expected(i)
     for(let index=0;index<60;index++){
       if(mode==="paced")await sleep(1500+Math.random()*3000)
       const choice=answers[index]
       const saved=await api("save","attempt/save",{examId:id,index,choice,rev:index,delta:true},sessions[i].secret)
       assert.ok(saved.compact&&saved.rev===index+1&&saved.index===index&&saved.choice===choice&&!saved.questions&&!saved.answers&&!saved.feedbackItem)
     }
    })
   }finally{answering=false}
   await all(async i=>{
    const a=await api("restore","attempt/read",{},sessions[i].secret)
    assert.deepEqual(a.answers,expected(i))
    assert.equal(a.end,sessions[i].end)
   })
   await all(async i=>{
     const r=await api("manual","attempt/submit",{answers:expected(i),rev:60},sessions[i].secret)
     assert.equal(r.result.score,40)
     assert.equal(r.result.submissionType,"manual")
   })
   const timed=await start("timedStart")
   await all(i=>api("timedSave","attempt/save",{examId:id,index:0,choice:0,rev:0,delta:true},timed[i].secret))
   const end=Date.now()+350
   const changed=await db.collection("attempts").updateMany({examId:id,result:{$exists:false}},{$set:{end}})
   assert.equal(changed.modifiedCount,size)
   await sleep(Math.max(0,end-Date.now()+20))
   await all(async i=>{
     const r=await api("automatic","attempt/read",{},timed[i].secret)
     assert.equal(r.result.submissionType,"automatic")
     assert.equal(r.result.score,1)
   })
   const rows=await api("results","admin/results/"+id,null,token)
   assert.equal(rows.length,size*2)
   await poll
 }catch(e){errors.push(e.message.slice(0,200))}
 const after=await metrics()
 const elapsed=performance.now()-begin
 const cpu=(after.cpu.user+after.cpu.system-before.cpu.user-before.cpu.system)/1000
 const attempts=await db.collection("attempts").find({examId:id}).toArray()
 let lost=0,incorrect=0
 for(const a of attempts){
  const manual=a.name.includes("start")
  const i=Number(a.name.match(/\d+$/)[0])
  const answers=manual?expected(i):[0,...Array(59).fill(-1)]
  lost+=answers.filter((v,j)=>v!==a.answers[j]).length
  const r=a.result
  if(!r||r.score!==(manual?40:1)||r.correct!==r.score||r.wrong!==(manual?20:0)||r.unanswered!==(manual?0:59)||r.percentage!==(manual?67:2)||r.submissionType!==(manual?"manual":"automatic"))incorrect++
 }
 const submitted=attempts.filter(x=>x.result)
 const duplicate=submitted.length-new Set(submitted.map(x=>x.name)).size
 const queries=Object.fromEntries(Object.entries(after.counters).map(([k,v])=>[k,v-(before.counters[k]||0)]))
 Object.assign(report,{errors,summary:requests.length?summarize(requests):null,
   phases:Object.fromEntries([...new Set(requests.map(r=>r.label))].map(k=>[k,summarize(requests.filter(r=>r.label===k))])),
   cpuMs:round(cpu),elapsedMs:round(elapsed),cpuOneCorePercent:round(cpu*100/elapsed),peakRSSMiB:round(after.peak/1048576),queries,
   attempts:attempts.length,submitted:submitted.length,lost,duplicate,incorrect})
 writeFileSync(file,JSON.stringify(report,null,2))
 console.log(JSON.stringify({...report,phases:report.phases.save}))
 assert.ok(!errors.length && !report.summary.failed && !lost && !duplicate && !incorrect && submitted.length===2*size && report.phases.save.count===60*size)
}
