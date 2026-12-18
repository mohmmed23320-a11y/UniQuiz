import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import jwt from "jsonwebtoken"
import {randomBytes} from "node:crypto"
const {NODE_ENV,MONGODB_URI,QA_RUN,PORT}=process.env
if(NODE_ENV!=="test" || QA_RUN!=="disposable" || !/^mongodb:\/\/127\.0\.0\.1:\d+\/uniquiz_test$/.test(MONGODB_URI) || !/^\d+$/.test(PORT))throw Error("Use npm test with a disposable local database")

test(
  "UniQuiz end-to-end API",

  async () => {
    const call = async (
      path,
      body,
      token = "",
      status = 200,
      method = body ? "POST" : "GET",
    ) => {
      const r = await fetch(
        "http://127.0.0.1:" + process.env.PORT + "/api/" + path,
        {
          method,
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        },
      );
      const json = await r.json();
      assert.equal(r.status, status, path+" returned "+r.status);
      return json;
    };
    await call("admin/exams", undefined, "", 401);
    const { token } = await call("login", {
      password: process.env.ADMIN_PASSWORD,
    });
    const b = {
      title: "اختبار",
      faculty: "التربية",
      university: "الفيوم",
      department: "كيمياء",
      year: "الثالثة",
      duration: 1,
      questions: [
        { question: "مثال", options: ["صح", "خطأ"], correctAnswer: 0 },
      ],
    };
    const e = await call("admin/exams", b, token, 201);
    const path = "exams/" + e.id;
    assert.equal((await call(path)).questions, undefined);
    const start = () =>
      call(path + "/start", { name: "محمد أحمد علي حسن" }, "", 201);
    const a = await start();
    assert.equal(a.questions[0].correctAnswer, undefined);
    await call("attempt/save", { rev: 0, answers: [2] }, a.secret, 400);
    await call("attempt/save", { rev: 0, answers: [0] }, a.secret);
    await call("attempt/save", { rev: 0, answers: [1] }, a.secret, 409);
    assert.deepEqual((await call("attempt/read", {}, a.secret)).answers, [0]);
    assert.equal(
      (await call("attempt/submit", { rev: 1, answers: [0] }, a.secret)).result
        .score,
      1,
    );
    assert.equal(
      (await call("attempt/submit", { rev: 1, answers: [1] }, a.secret)).result
        .score,
      1,
    );
    const a2 = await start();
    const conn = await mongoose
      .createConnection(process.env.MONGODB_URI, { dbName: "uniquiz_test" })
      .asPromise();
    try {
      await conn
        .collection("attempts")
        .updateMany(
          { examId: e.id, result: { $exists: false } },
          { $set: { end: Date.now() - 1 } },
        );
    } finally {
      await conn.close();
    }
    const late = await call(
      "attempt/submit",
      { rev: 0, answers: [0] },
      a2.secret,
    );
    assert.equal(late.result.score, 0);
    assert.equal(late.result.submissionType, "automatic");
    await call("admin/" + path, { open: false }, token, 200, "PATCH");
    await call(path + "/start", { name: "محمد أحمد علي حسن" }, "", 403);
    const rows = await call("admin/results/" + e.id, undefined, token);
    assert.equal(rows.length, 2);
    await call("admin/results/" + rows[0].id, undefined, token, 200, "DELETE");
    assert.equal(
      (await call("admin/results/" + e.id, undefined, token)).length,
      1,
    );
  },
);

const origin="http://127.0.0.1:"+PORT
async function request(path,body,token,method=body?"POST":"GET"){
 return fetch(origin+"/api/"+path,{method,headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(body)})
}
async function call(...args){
 const r=await request(...args)
 assert.ok(r.ok,args[0]+" HTTP "+r.status)
 return r.json()
}
const name="طالب تجربة محلية فقط"
const fixture={title:"اختبار",year:"1",faculty:"كلية",department:"قسم",university:"جامعة",duration:2,
 questions:[0,1,2].map(i=>({question:"Question "+i,options:["صح","خطأ"],correctAnswer:0,explanation:i===2?"":"شرح "+i}))}
let admin
const create=async (overrides={})=>(await call("admin/exams",{...fixture,...overrides},admin)).id
const start=id=>call("exams/"+id+"/start",{name})
const save=(a,index,choice,rev=0)=>({examId:a,index,choice,rev,delta:true})
test("admin, CORS, content restrictions and validation",async()=>{
 admin=(await call("login",{password:process.env.ADMIN_PASSWORD})).token
 const expired=jwt.sign({role:"admin"},process.env.JWT_SECRET,{audience:"uniquiz",expiresIn:-1})
 for(const [path,method] of [["admin/exams","GET"],["admin/exams","POST"],["admin/results/no","GET"],["admin/results/no","DELETE"],["admin/exams/no","PATCH"]]){
   for (const token of [undefined,expired])assert.equal((await request(path,undefined,token,method)).status,401)
 }
 for(const o of [process.env.CLIENT_URL,"http://127.0.0.1:8888"]){
   const r=await fetch(origin+"/api/admin/exams",{headers:{origin:o}})
   assert.equal(r.headers.get("access-control-allow-origin"),o===process.env.CLIENT_URL?o:null)
   assert.equal(r.headers.get("cache-control"),"no-store")
   assert.ok(r.headers.has("content-security-policy"))
 }
 for(const invalid of [{duration:0},{duration:361},{questions:[]},{questions:Array(201).fill(fixture.questions[0])},{mode:"practice",review:"closed"},{questions:[{...fixture.questions[0],correctAnswer:2}]},{title:{}}]){
   assert.equal((await request("admin/exams",{...fixture,...invalid},admin)).status,400)
 }
 assert.equal((await request("login",{password:"x".repeat(17000)})).status,413)
 const id=await create({questions:Array.from({length:200},(_,i)=>({...fixture.questions[0],question:"ع".repeat(1990)+i,explanation:"ع".repeat(1500)}))})
 assert.equal((await start(id)).questions.length,200)
 assert.equal((await request("exams/"+id+"/start",{name:"ثلاث كلمات فقط"})).status,400)
})
for(const review of ["score","answers","wrong","all","closed","legacy"]){
 test("exam review: "+review,async()=>{
 const id=await create({review:review==="legacy"?"all":review})
 if(review==="legacy"){
   const db=await mongoose.createConnection(MONGODB_URI).asPromise()
   try{await db.collection("exams").updateOne({_id:id},{$unset:{mode:1,review:1}})}finally{await db.close()}
 }
 const a=await start(id)
 assert.ok(!a.feedback && !a.review && !a.questions.some(q=>"correctAnswer" in q || "explanation" in q))
 const b=await call("attempt/save",save(id,0,0),a.secret)
 assert.deepEqual(Object.keys(b).sort(),["choice","compact","end","index","now","rev"])
 const result=await call("attempt/submit",{rev:1,answers:[0,1,-1]},a.secret)
 assert.deepEqual(["correct","wrong","unanswered","percentage"].map(k=>result.result[k]),[1,1,1,33])
 if(["score","legacy","closed"].includes(review))assert.ok(!result.review)
 else assert.deepEqual(result.review.map(x=>x.explanation),[review==="all"?"شرح 0":"",review==="answers"?"":"شرح 1",""])
 if(review==="closed"){
   assert.equal(result.waiting,true)
   const active=await start(id)
   for(const open of [false,true]){
    await call("admin/exams/"+id,{open},admin,"PATCH")
    const r=await call("attempt/read",{},a.secret)
    assert.equal(r.review?.[0].explanation,open?undefined:"شرح 0")
    assert.equal((await call("attempt/read",{},active.secret)).review,undefined)
   }
 }
 })
}
for(const review of ["wrong","all"])test("practice locks graded choices: "+review,async()=>{
 const id=await create({mode:"practice",review})
 const a=await start(id)
 assert.deepEqual(a.feedback,[null,null,null])
 const b=await call("attempt/save",save(id,0,0),a.secret)
 assert.equal(b.feedbackItem.explanation,review==="wrong"?"":"شرح 0")
 assert.equal((await request("attempt/save",save(id,0,1,1),a.secret)).status,409)
 for(const op of ["save","submit"])assert.equal((await request("attempt/"+op,{rev:1,answers:[1,0,0]},a.secret)).status,409)
 const c=await call("attempt/save",save(id,1,1,1),a.secret)
 assert.equal(c.feedbackItem.explanation,"شرح 1")
 assert.equal((await call("attempt/read",{},a.secret)).feedback[2],null)
})
test("ownership, compare-and-set saves and simultaneous submissions",async()=>{
 const id=await create(),other=await create(),a=await start(id)
 assert.equal((await request("attempt/read",{},randomBytes(32).toString("hex"))).status,404)
 assert.equal((await request("attempt/save",save(other,0,0),a.secret)).status,404)
 const responses=await Promise.all([0,1].map(i=>request("attempt/save",save(id,i,i),a.secret)))
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,409])
 const b=await call("attempt/read",{},a.secret)
 assert.equal(b.rev,1)
 assert.equal(b.end,a.end)
 const results=await Promise.all([0,1,0,1].map(i=>call("attempt/submit",{rev:1,answers:[i,i,i]},a.secret)))
 for(const c of results)assert.deepEqual(c.result,results[0].result)
 assert.equal((await call("admin/results/"+id,undefined,admin)).length,1)
})
test("login rate limit",async()=>{
 const statuses=[]
 for(let i=0;i<11;i++)statuses.push((await request("login",{password:"invalid"})).status)
 assert.equal(statuses[0],401)
 assert.equal(statuses.at(-1),429)
})
