import {useState,useRef,useEffect} from "react"
import { Clock,ClipboardList,ArrowLeft,Trophy,CheckCircle } from "lucide-react"
import api from "../services/api"
const clock = (s) =>
  [Math.floor(s / 60), s % 60].map((n) => String(n).padStart(2, "0")).join(":");
// UniQuizReviewV1
function Feedback({item}) {
  const ok=item.correct;
  return <article dir="rtl" style={{textAlign:"right",padding:"14px",margin:"12px 0",borderRadius:14,background:ok?"#09251e":"#27161c"}}>
    <b style={{color:ok?"#59e3af":"#ffadb8"}}>{ok?"إجابة صحيحة":item.chosen===null?"لم تُجب عن السؤال":"إجابة خاطئة"}</b>
    {item.chosen!==null&&<p>إجابتك · {item.chosen}</p>}
    {!ok&&<div style={{color:"#59e3af"}}>الإجابة الصحيحة · {item.solution}</div>}
    {item.explanation&&<p style={{color:"#e0eff8",whiteSpace:"pre-wrap"}}><span>التفسير · </span>{item.explanation}</p>}
  </article>
}
function ReviewPanel({data}){
  const [errorsOnly,setErrorsOnly]=useState(false);
  if(data.waiting)return <p>المراجعة متاحة بعد إغلاق الامتحان. احتفظ بالتبويب وحدّث الصفحة وقتها.</p>
  if(!data.review)return null;
  return <details style={{textAlign:"right",margin:"20px 0"}}>
    <summary style={{cursor:"pointer",color:"#08b9f5",fontWeight:"bold"}}>مراجعة الإجابات</summary>
    <label><input type="checkbox" style={{width:"auto",marginLeft:8}} checked={errorsOnly} onChange={ev=>setErrorsOnly(ev.target.checked)}/>الأخطاء والأسئلة المتروكة فقط</label>
    {errorsOnly&&data.review.every(x=>x.correct)&&<p>كل إجاباتك صحيحة.</p>}
    {data.review.map((item,i)=>errorsOnly&&item.correct?null:<div key={i}><b>{i+1}. {item.question}</b><Feedback item={item}/></div>)}
  </details>
}
export default function StudentPage() {
  const [exam, E] = useState(),
    [a, A] = useState(),
    [err, F] = useState(""),
    [i, I] = useState(0),
    [busy, B] = useState(false),
    [left, L] = useState(0);
  const pending = useRef(false),
    deadline = useRef(0);
  function accept(data) {
    deadline.current = performance.now() + data.end - data.now;
    L(Math.max(0, Math.ceil((data.end - data.now) / 1000)));
    A(data);
  }
  useEffect(() => {
    let active = true;
    async function load() {
      const id =
        location.pathname === "/" ? "latest" : location.pathname.split("/")[2];
      const e = await api("exams/" + encodeURIComponent(id));
      if (!active) return;
      if (id === "latest") history.replaceState(null, "", "/exam/" + e.id);
      const token = sessionStorage.getItem("attempt-" + e.id);
      if (token) {
        try {
          const data = await api("attempt/read", {}, token);
          if (active) accept(data);
        } catch (error) {
          if ([404,401].includes(error.status))
            sessionStorage.removeItem("attempt-" + e.id);
          else throw error;
        }
      }
      if (active) E(e);
    }
    const startLoad=setTimeout(()=>load().catch((e) => {
      if (active) F(e.message);
    }),0);
    return () => {
      clearTimeout(startLoad)
      active = false;
    };
  }, []);
  const key = "attempt-" + exam?.id;
  useEffect(() => {
    if (!a || a.result) return;
    let active = true;
    const tick = async () => {
      const n = Math.max(
        0,
        Math.ceil((deadline.current - performance.now()) / 1000),
      );
      L(n);
      if (n || pending.current) return;
      pending.current = true;
      try {
        const data = await api("attempt/read", {}, sessionStorage.getItem(key));
        if (active) {
          accept(data);
          F("");
        }
      } catch (e) {
        if (active) F(e.message);
      } finally {
        pending.current = false;
      }
    }
    const t = setInterval(tick,1000);
    window.addEventListener("online",tick)
    return () => {
      window.removeEventListener("online",tick)
      active = false;
      clearInterval(t);
    };
  }, [a, key]);
  async function run(action, body) {
    if (pending.current) return;
    pending.current = true;
    B(true);
    F("");
    try {
      const data =
        action === "start"
          ? await api("exams/" + exam.id + "/start", body)
          : await api("attempt/" + action, body, sessionStorage.getItem(key));
      // UniQuizScaleV1
      if (data.secret) sessionStorage.setItem(key, data.secret);
      if(data.compact){
        const answers=data.answers ?? a.answers.with(data.index,data.choice)
        const feedback=a.feedback?.slice();
        if(data.feedbackItem&&feedback)feedback[body.index]=data.feedbackItem;
        accept({...a,rev:data.rev,answers,end:data.end,now:data.now,feedback});
      }else accept(data);
    } catch (e) {
      if(action!=="start" && (e.status===409||!e.status||e.status>=500)){
        try{
          const latest=await api("attempt/read",{},sessionStorage.getItem(key));
          accept(latest);
          if(latest.result||(action==="save"&&latest.answers[body.index]===body.choice))return;
          if(action==="save" && e.status!==409 && latest.rev===body.rev){
            const retry=await api("attempt/save",{...body,delta:false},sessionStorage.getItem(key))
            if(retry.result)accept(retry)
            else accept(await api("attempt/read",{},sessionStorage.getItem(key)))
            return
          }
        }catch{
          F("تعذّر تأكيد الحفظ. راجع الاتصال وحدّث الصفحة قبل المتابعة.");return;
        }
      }
      F(e.message);
    } finally {
      pending.current = false;
      B(false);
    }
  }
  if (!exam)
    return (
      <main>
        <section>{err || "جارٍ تحميل الامتحان…"}</section>
      </main>
    );
  const q = a?.questions?.[i],
    r = a?.result;
  return (
    <main>
      {err && <p role="alert">{err}</p>}
      {!a ? (
        <section className="center">
          <ClipboardList className="symbol" />
          <h1>{exam.title}</h1>
          {exam.mode==="practice"&&<p>تدريب فوري · أول اختيار بيتصحح فورًا ومش هتقدر تغيّره.</p>}
          <p>
            {exam.university} · {exam.faculty}
          </p>
          <p>
            {exam.department} · {exam.year}
          </p>
          <div className="stats">
            <b>{exam.total} سؤال</b>
            <b>{exam.duration} دقيقة</b>
            <b>{exam.total} درجة</b>
          </div>
          {exam.open ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                run("start", { name: e.target.elements.student.value });
              }}
            >
              <label>
                الاسم الرباعي
                <input
                  name="student"
                  placeholder="اكتب اسمك الرباعي"
                  required
                  maxLength={120}
                />
              </label>
              <button className="primary full" disabled={busy}>
                ابدأ الامتحان <ArrowLeft />
              </button>
              <p>
                يبدأ الوقت فور الضغط. انتظر تأكيد حفظ كل إجابة. عند انتهاء الوقت
                تُصحّح الإجابات المحفوظة تلقائيًا.
              </p>
            </form>
          ) : (
            <p>الامتحان مغلق</p>
          )}
        </section>
      ) : r ? (
        <section className="center">
          <Trophy className="symbol" />
          <h1>
            {r.submissionType === "automatic"
              ? "انتهى الوقت"
              : "تم تسليم الامتحان"}
          </h1>
          <p>
            {a.name} · {exam.title}
          </p>
          <h1 dir="ltr">
            <span>
              {r.score} / {r.total} · {r.percentage}%
            </span>
          </h1>
          <div className="stats">
            <b>صحيحة {r.correct}</b>
            <b>خاطئة {r.wrong}</b>
            <b>بدون إجابة {r.unanswered}</b>
          </div>
          <ReviewPanel data={a}/>
          <button
            onClick={() => {
              sessionStorage.removeItem(key);
              location.reload();
            }}
          >
            محاولة جديدة
          </button>
        </section>
      ) : (
        <>
          <div className="row">
            <h2>{exam.title}</h2>
            <b dir="ltr">
              <Clock /> {clock(left)}
            </b>
          </div>
          <p>
            {a.name} · السؤال {i + 1} من {a.questions.length}
          </p>
          <progress
            max={a.answers.length}
            value={a.answers.filter((v) => v >= 0).length}
          />
          <section>
            <h2>{q.question}</h2>
            {q.options.map((x, j) => (
              <button
                key={j}
                disabled={busy || !left || Boolean(a.feedback?.[i])}
                className={"choice " + (a.answers[i] === j ? "selected" : "")}
                onClick={() =>
                  run("save", {
                    rev: a.rev,
                    delta:true, examId: exam.id, index: i, choice: j,
                  })
                }
              >
                {x}
                {a.answers[i] === j && <CheckCircle />}
              </button>
            ))}
            {a.feedback?.[i]&&<Feedback item={a.feedback[i]}/>}
            <small>
              {!left
                ? "جارٍ استرجاع النتيجة…"
                : busy
                  ? "جارٍ الحفظ…"
                  : err
                    ? "راجع الإجابة المختارة قبل المتابعة"
                    : "كل اختيار بيتحفظ على السيرفر"}
            </small>
          </section>
          <div className="row">
            <button disabled={!i || busy} onClick={() => I(i - 1)}>
              السابق
            </button>
            {i < a.questions.length - 1 ? (
              <button
                disabled={busy}
                className="primary"
                onClick={() => I(i + 1)}
              >
                التالي
              </button>
            ) : (
              <button
                disabled={busy || !left}
                className="primary"
                onClick={() => {
                  if (
                    confirm(
                      "تسليم الامتحان؟ عدد الأسئلة المتروكة " +
                        a.answers.filter((v) => v < 0).length,
                    )
                  )
                    run("submit", { rev: a.rev, answers: a.answers });
                }}
              >
                تسليم الامتحان
              </button>
            )}
          </div>
          <div className="numbers">
            {a.answers.map((v, k) => (
              <button
                disabled={busy}
                key={k}
                className={i === k ? "primary" : v >= 0 ? "selected" : ""}
                onClick={() => I(k)}
              >
                {k + 1}
              </button>
            ))}
          </div>
        </>
      )}
    </main>
  );
}
