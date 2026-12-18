
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import {connectDatabase,JWT_SECRET,ADMIN_PASSWORD,CLIENT_URL,HOST,PORT,TRUST_PROXY} from "./config.js"
import {Exam,Attempt} from "./models.js"
import {check,str} from "./validation.js"
import {view,getSet,saveChoice,update,expire} from "./attempts.js"

try {
  await connectDatabase()
  await Promise.all([Exam.init(),Attempt.init()])
} catch(error) {
 console.error("Database initialization failed",error.name,error.code)
 process.exit(1)
}
const app = express();
if(TRUST_PROXY) app.set("trust proxy", TRUST_PROXY);
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        "upgrade-insecure-requests":
          process.env.NODE_ENV === "production" ? [] : null,
      },
    },
  }),
);
app.use(
  "/api",
  cors({ origin: [CLIENT_URL] }),
  
  (req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  },
);
const parseBody=express.json({limit:"16kb"})
const hash = (s) => createHash("sha256").update(s).digest();
const id = () => randomBytes(16).toString("hex");
const auth = (req) => req.get("Authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1] || "";
const limit = (count, minutes) =>
  rateLimit({
    limit: count,
    windowMs: minutes * 60000,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "طلبات كثيرة، حاول لاحقًا" },
  });
app.post("/api/login", limit(10, 10), parseBody, (req, res) => {
  check(
    typeof req.body?.password === "string" &&
      timingSafeEqual(hash(req.body.password), hash(ADMIN_PASSWORD)),
    "كلمة المرور غير صحيحة",
    401,
  );
  res.json({
    token: jwt.sign({ role: "admin" }, JWT_SECRET, {
      expiresIn: "8h",
      audience: "uniquiz",
    }),
  });
});
app.use("/api/admin", (req, res, next) => {
  try {
    if (
      jwt.verify(auth(req), JWT_SECRET, {
        algorithms: ["HS256"],
        audience: "uniquiz",
      }).role !== "admin"
    )
      throw Error();
  } catch {
    return res.status(401).json({ error: "سجل الدخول مجددًا" });
  }
  next();
});
app.use("/api/admin/exams",express.json({limit:"5mb"}))
function info(e) {
  return {
    id: e._id,
    title: e.title,
    faculty: e.faculty,
    department: e.department,
    university: e.university,
    year: e.year,
    duration: e.duration,
    open: e.open,
    mode: e.mode || "exam", review: e.review || "score",
    total: e.total ?? e.questions.length,
    createdAt: e.createdAt,
  };
}
app.get("/api/admin/exams", async (req, res) =>
  res.json(
    (await Exam.find().sort({ createdAt: -1 }).lean()).map((e) => ({
      ...info(e),
      questions: e.questions,
    })),
  ),
);
app.post("/api/admin/exams", async (req, res) => {
  const b = req.body || {};
  check(
    Number.isInteger(b.duration) && b.duration >= 1 && b.duration <= 360,
    "المدة من دقيقة إلى 360 دقيقة",
  );
  check(
    Array.isArray(b.questions) &&
      b.questions.length &&
      b.questions.length <= 200,
    "أضف من 1 إلى 200 سؤال",
  );
  const questions = b.questions.map((q, i) => {
    check(
      Array.isArray(q?.options) && [2, 4].includes(q.options.length),
      "راجع الاختيارات",
    );
    const options = q.options.map((o) => str(o, 500));
    check(
      new Set(options).size === options.length &&
        Number.isInteger(q.correctAnswer) &&
        q.correctAnswer >= 0 &&
        q.correctAnswer < options.length,
      "راجع الاختيارات والإجابة الصحيحة للسؤال " + (i + 1),
    );
    return {
      id: i + 1,
      question: str(q.question, 2000),
      options,
      correctAnswer: q.correctAnswer,
      explanation: str(q.explanation ?? "",1500,0),
    };
  });
  
  const mode=b.mode??"exam",review=b.review??"score";
  check(["exam","practice"].includes(mode)&&["score","answers","wrong","all","closed"].includes(review),"راجع إعدادات المراجعة");
  check(mode!=="practice"||["wrong","all"].includes(review),"اختر مراجعة مناسبة للتدريب");
  const exam = { _id: id(), open: true, questions, duration: b.duration,mode,review };
  for (const k of ["title", "faculty", "department", "year", "university"])
    exam[k] = str(b[k]);
  res.status(201).json(info(await Exam.create(exam)));
});
app.patch("/api/admin/exams/:id", async (req, res) => {
  check(typeof req.body?.open === "boolean");
  const e = await Exam.findByIdAndUpdate(
    req.params.id,
    { $set: { open: req.body.open } },
    { returnDocument: "after" },
  );
  check(e, "غير موجود", 404);
  res.json(info(e));
});
app.get("/api/exams/:id", async (req, res) => {
  const latest=req.params.id==="latest"
  const [e]=await Exam.aggregate([
    {$match:latest?{open:true}:{_id:req.params.id}},
    ...(latest?[{$sort:{createdAt:-1}},{$limit:1}]:[]),
    {$set:{total:{$size:"$questions"}}},{$unset:"questions"}
  ])
  check(e, "لا يوجد امتحان متاح حاليًا", 404);
  res.json(info(e));
});
app.post("/api/exams/:id/start", limit(500, 5), parseBody, async (req, res) => {
  const metadata=await Exam.findById(req.params.id).select("open duration").lean()
  check(metadata,"الامتحان غير موجود",404)
  check(metadata.open, "الامتحان مغلق", 403);
  const name = str(req.body?.name, 120).replace(/\s+/g, " ");
  check(name.split(" ").length >= 4, "اكتب اسمك الرباعي");
  const e=await getSet(metadata._id);
  const secret = randomBytes(32).toString("hex"),
    start = Date.now();
  const a = await Attempt.create({
    _id: hash(secret).toString("hex"),
    examId: metadata._id,
    name,
    start,
    end: start + metadata.duration * 60000,
    rev: 0,
    answers: e.questions.map(() => -1),
  });
  res.status(201).json({ secret, ...view(a, e) });
});
for (const action of ["read", "save", "submit"])
  app.post("/api/attempt/" + action, parseBody, async (req, res) => {
    const secret = auth(req);
    check(/^[a-f0-9]{64}$/.test(secret), "محاولة غير صالحة", 401);
    const key=hash(secret).toString("hex");
    if(action==="save"&&req.body?.index!==undefined)return res.json(await saveChoice(key,req.body));
    res.json(await update(key,action,req.body));
  });
let busy = false;
const sweep=setInterval(async () => {
  if (busy) return;
  busy = true;
  try {
    await expire();
  } catch {
    console.error("Retrying expired attempts later");
  } finally {
    busy = false;
  }
}, 15000).unref();
app.get("/api/admin/results/:id", async (req, res) => {
  const e = await Exam.findById(req.params.id).select("title").lean();
  check(e,"غير موجود",404);
  await expire(e._id);
  const rows = await Attempt.find({ examId: e._id, result: { $exists: true } })
    .select("name result answers")
    .sort({ "result.date": -1 })
    .lean();
  res.json(
    rows.map((a) => ({
      id: a._id,
      name: a.name,
      examId: e._id,
      examTitle: e.title,
      ...a.result,
      answers: Object.fromEntries(
        a.answers.flatMap((v, i) => (v < 0 ? [] : [[i + 1, v]])),
      ),
    })),
  );
});
app.delete("/api/admin/results/:id", async (req, res) => {
  const r = await Attempt.deleteOne({
    _id: req.params.id,
    result: { $exists: true },
  });
  check(r.deletedCount, "النتيجة غير موجودة", 404);
  res.json({ ok: true });
});
app.use("/api", (req, res) =>
  res.status(404).json({ error: "مسار غير موجود" }),
);
const dist = fileURLToPath(new URL("../client/dist/", import.meta.url));
if (existsSync(dist + "index.html")) {
  app.use(express.static(dist));
  app.get(["/", "/admin", "/exam/:id"], (req, res) =>
    res.sendFile(dist + "index.html"),
  );
}
app.use((err, req, res, next) => {
  res
    .status(err.status || 500)
    .json({
      error: err.public
        ? err.message
        : "تعذر تنفيذ الطلب. راجع البيانات والاتصال",
    });
});
export const server=app.listen(Number(PORT), HOST, () => console.log("UniQuiz ready on port " + server.address().port))
let closing=false
export function shutdown(){
 if(closing)return
 closing=true
 clearInterval(sweep)
 const timeout=setTimeout(()=>process.exit(1),30000).unref()
 server.close(async ()=>{
   while(busy)await new Promise(resolve=>setTimeout(resolve,50))
   await mongoose.disconnect()
   clearTimeout(timeout)
 })
}
process.once("SIGINT",shutdown)
process.once("SIGTERM",shutdown)
export default app;