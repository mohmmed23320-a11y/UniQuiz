// Imported only by the local runner. Keep instrumentation out of production.
import mongoose from "mongoose"
import {setTimeout as sleep} from "node:timers/promises"

if (!process.send || !/^mongodb:\/\/127\.0\.0\.1:\d+\/uniquiz_test$/.test(process.env.MONGODB_URI)) throw Error("Use qa/run.js")
const {server,shutdown}=await import("../index.js")
const counters={}
let next=0
const paced=process.argv.includes("--constrained")
for(const model of Object.values(mongoose.models)){
 for(const name of ["find","findOne","findOneAndUpdate","aggregate","insertOne","deleteOne"]){
  const collection=model.collection
  const original=collection[name]
  collection[name]=function(...args){
   counters[name]=(counters[name]||0)+1
   if (!paced) return original.apply(this,args)
   // Reserve one slot per 10 ms plus a simulated 40 ms DB round trip.
   // find/aggregate must return cursors synchronously, so delay their reads.
   const slot=Math.max(performance.now(),next)
   next=slot+10
   const wait=()=>sleep(Math.max(0,slot-performance.now())+40)
   if(name==="find"||name==="aggregate"){
     const cursor=original.apply(this,args)
     for(const op of ["toArray","next"]){
       const fn=cursor[op].bind(cursor)
       let first=true
       cursor[op]=async(...params)=>{
        if(first){first=false;await wait()}
        return fn(...params)
       }
     }
     return cursor
   }
   return wait().then(()=>original.apply(this,args))
  }
 }
}
let peak=0
const sample=()=>peak=Math.max(peak,process.memoryUsage.rss())
const monitor=setInterval(sample,100).unref()
process.on("message",msg=>{
 if(msg==="stop"){
  clearInterval(monitor)
  shutdown()
  process.disconnect()
 }else{
  sample()
  process.send({cpu:process.cpuUsage(),peak,counters})
  peak=0
 }
})
process.on("disconnect",shutdown)
if(!server.listening)await new Promise(resolve=>server.once("listening",resolve))
process.send({port:server.address().port})
