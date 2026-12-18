import { Exam, Attempt } from "./models.js"
import { check,fail } from "./validation.js"
// UniQuizScaleV1: immutable question sets only; never cache open/closed state.
const questionSets=new Map(), loadingSets=new Map();
function rememberSet(e){
  const data={questions:e.questions,mode:e.mode,review:e.review};
  questionSets.set(e._id,data);
  if(questionSets.size>16) questionSets.delete(questionSets.keys().next().value);
  return data;
}
export async function getSet(id){
  if(questionSets.has(id))return questionSets.get(id);
  if(!loadingSets.has(id))loadingSets.set(id,findExam(id).then(rememberSet).finally(()=>loadingSets.delete(id)));
  return loadingSets.get(id);
}
async function findExam(key) {
  const e = await Exam.findById(key).lean();
  check(e, "الامتحان غير موجود", 404);
  return e;
}
export function view(a, e) {
  const base = {
    name: a.name,
    end: a.end,
    now: Date.now(),
    answers: a.answers,
    rev: a.rev,
  };
  // UniQuizReviewV1
  const policy=e.review||"score";
  function feedback(q,j){
    const chosen=a.answers[j],correct=chosen===q.correctAnswer;
    const show=policy==="all"||policy==="closed"||(policy==="wrong"&&!correct);
    return {question:q.question,chosen:chosen===-1?null:q.options[chosen],correct,
      solution:q.options[q.correctAnswer],explanation:show?(q.explanation||""):""};
  }
  if(a.result){
    const data={...base,result:a.result};
    if(policy==="closed"&&e.open) data.waiting=true;
    else if(["answers","wrong","all","closed"].includes(policy)) data.review=e.questions.map(feedback);
    return data;
  }
  if(e.mode==="practice")base.feedback=e.questions.map((q,j)=>a.answers[j]===-1?null:feedback(q,j));
  return {
    ...base,
    questions: e.questions.map(({ id, question, options }) => ({
      id,
      question,
      options,
    })),
  };
}
export async function saveChoice(key,body){
  const {index,choice,rev,examId,delta}=body;
  check(typeof examId==="string"&&/^[a-f0-9]{32}$/.test(examId)&&Number.isSafeInteger(rev)&&rev>=0);
  check(Number.isSafeInteger(index)&&index>=0&&Number.isInteger(choice)&&choice>=0);
  const e=await getSet(examId);
  const q=e.questions[index];
  check(q&&choice<q.options.length);
  const field="answers."+index;
  const filter={_id:key,examId,rev,result:{$exists:false},$expr:{$gt:["$end",{$toLong:"$$NOW"}]}};
  if(e.mode==="practice")filter[field]=-1;
  const saved=await Attempt.findOneAndUpdate(filter,
    {$set:{[field]:choice},$inc:{rev:1}},
    {returnDocument:"after",projection:{_id:0,rev:1,end:1,...(delta===true?{}:{answers:1})}}).lean();
  if(!saved){
    const current=await update(key,"read",{},examId);
    if(current.result)return current;
    fail("تم تحديث المحاولة بالفعل. راجع الإجابات المحفوظة.",409);
  }
  const response={compact:true,rev:saved.rev,...(delta===true?{index,choice}:{answers:saved.answers}),end:saved.end,now:Date.now()};
  if(e.mode==="practice"){
    const correct=q.correctAnswer===choice;
    response.feedbackItem={question:q.question,chosen:q.options[choice],correct,solution:q.options[q.correctAnswer],
      explanation:e.review==="all"||!correct?q.explanation||"":""};
  }
  return response;
}
export async function update(key, action = "read", body = {}, expectedExam) {
  for (let i = 0; i < 5; i++) {
    const a = await Attempt.findById(key).lean();
    check(a && (!expectedExam || expectedExam===a.examId), "المحاولة غير موجودة", 404);
    const e=await getSet(a.examId)
    async function present(attempt){
      if(attempt.result && e.review==="closed"){
        const current=await Exam.findById(attempt.examId).select("open").lean()
        check(current,"الامتحان غير موجود",404)
        return view(attempt,{...e,open:current.open})
      }
      return view(attempt,e)
    }

    if (a.result) return present(a);
    const now = Date.now(),
      expired = now >= a.end;
    if (!expired && action === "read") return view(a, e);
    if (!expired) {
      check(body && Number.isSafeInteger(body.rev) && body.rev >= 0);
      check(
        body.rev === a.rev,
        "المحاولة مفتوحة في نافذة أخرى. حدّث الصفحة",
        409,
      );
      check(
        Array.isArray(body.answers) &&
          body.answers.length === e.questions.length &&
          body.answers.every(
            (v, j) =>
              Number.isInteger(v) &&
              v >= -1 &&
              v < e.questions[j].options.length,
          ),
      );
      if(e.mode==="practice"){
        check(a.answers.every((v,j)=>v===-1||v===body.answers[j]),"تم تصحيح الإجابة بالفعل",409);
      }
      a.answers = body.answers;
    }
    const changes = { answers: a.answers };
    if (expired || action === "submit") {
      const total = e.questions.length,
        score = e.questions.filter(
          (q, j) => q.correctAnswer === a.answers[j],
        ).length;
      const unanswered = a.answers.filter((x) => x === -1).length,
        finish = Math.min(now, a.end);
      const elapsedSeconds = Math.floor((finish - a.start) / 1000);
      changes.result = {
        score,
        total,
        correct: score,
        wrong: total - score - unanswered,
        unanswered,
        percentage: Math.round((100 * score) / total),
        elapsedSeconds,
        time: [Math.floor(elapsedSeconds / 60), elapsedSeconds % 60]
          .map((n) => String(n).padStart(2, "0"))
          .join(":"),
        date: new Date(finish).toISOString(),
        submissionType: expired ? "automatic" : "manual",
      };
    }
    const saved = await Attempt.findOneAndUpdate(
      { _id: key, rev: a.rev, result:{$exists:false},
        // A queued request can cross the deadline between read and write.
        ...(!expired ? {$expr:{$gt:["$end",{$toLong:"$$NOW"}]}}:{}) },
      { $set: changes, $inc: { rev: 1 } },
      { returnDocument: "after" },
    ).lean();
    if (saved) return present(saved);
  }
  fail("أعد المحاولة", 409);
}
export async function expire(examId) {
  const query = { end: { $lte: Date.now() }, result: { $exists: false } };
  if (examId) query.examId = examId;
  for await (const a of Attempt.find(query).select("_id").lean().cursor()) {
    try {
      await update(a._id);
    } catch (err) {
      if (err.status !== 404) throw err;
    }
  }
}
