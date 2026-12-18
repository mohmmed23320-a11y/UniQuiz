import {useState,useEffect,useRef} from "react"
import { Link,Plus,Trash2 } from "lucide-react"
import api from "../services/api"
import BulkImport from "../components/BulkImport"
import Results from "../components/Results"
import {date} from "../utils/date"
const href = (id) => location.origin + "/exam/" + id;
const labels = {
  title: "اسم الامتحان",
  duration: "المدة بالدقائق",
  university: "الجامعة",
  faculty: "الكلية",
  department: "القسم",
  year: "الفرقة",
};
const blank = (n) => ({
  question: "",
  options: n === 2 ? ["صح", "خطأ"] : ["", "", "", ""],
  correctAnswer: -1,
});
const initial = {
  title: "",
  duration: 30,
  university: "جامعة الفيوم",
  faculty: "كلية التربية",
  department: "كيمياء عام",
  year: "الفرقة الثالثة",
  questions: [blank(4)],
};
export default function AdminPage() {
  const [token, T] = useState(() => sessionStorage.getItem("uq-admin")),
    [list, S] = useState([]),
    [id, D] = useState(""),
    [draft, U] = useState(null),
    [err, F] = useState(""),
    [busy, B] = useState(false),
    [copied, C] = useState("");
  const clipboardTimer=useRef()
  const e = list.find((x) => x.id === id);
  async function work(fn) {
    F("");
    B(true);
    try {
      await fn();
    } catch (error) {
      F(error.message);
    } finally {
      B(false);
    }
  }
  function load(t, preferred) {
    return api("admin/exams", undefined, t).then((rows) => {
      S(rows);
      D(preferred || rows[0]?.id || "");
    });
  }
  useEffect(() => {
    const timer=setTimeout(()=>{
 if(token)load(token).catch((x)=>F(x.message))
},0)
return ()=>{clearTimeout(timer);clearTimeout(clipboardTimer.current)}
  }, [token]);
  function editQuestion(i, patch) {
    U({
      ...draft,
      questions: draft.questions.map((q, j) =>
        i === j ? { ...q, ...patch } : q,
      ),
    });
  }
  function importOld() {
    try {
      const old = JSON.parse(localStorage.getItem("uniquiz_exam"));
      if(!Array.isArray(old?.questions) || !old.questions.length ||
 !old.questions.every(q=>typeof q?.question==="string" && Array.isArray(q.options) &&
 [2,4].includes(q.options.length) && q.options.every(o=>typeof o==="string"))) throw Error();
      U(old);
      F("");
    } catch {
      F("مفيش امتحان محلي محفوظ على العنوان ده");
    }
  }
  if (!token)
    return (
      <main>
        <section>
          <h1>دخول الأدمن</h1>
          <form
            onSubmit={(ev) => {
              ev.preventDefault();
              const password = ev.target.elements.pass.value;
              work(async () => {
                const r = await api("login", { password });
                sessionStorage.setItem("uq-admin", r.token);
                T(r.token);
              });
            }}
          >
            <input
              autoComplete="current-password"
              type="password"
              name="pass"
              required
              placeholder="كلمة المرور"
            />
            <button disabled={busy} className="primary full">
              تسجيل الدخول
            </button>
          </form>
          <p role="alert">{err}</p>
        </section>
      </main>
    );
  return (
    <main className="wide">
      <div className="row">
        <h1>لوحة التحكم</h1>
        <button
          onClick={() => {
            sessionStorage.removeItem("uq-admin");
            location.reload();
          }}
        >
          تسجيل الخروج
        </button>
      </div>
      {!draft ? (
        <>
          <div className="row">
            <button className="primary" onClick={() => U(initial)}>
              <Plus /> امتحان جديد
            </button>
            <button onClick={importOld}>استيراد الامتحان المحلي</button>
          </div>
          {!e ? (
            <section>أنشئ امتحانك الأول عشان يظهر رابط المشاركة هنا.</section>
          ) : (
            <>
              <section>
                <label>
                  الامتحان
                  <select disabled={busy} value={id} onChange={(ev) => D(ev.target.value)}>
                    {list.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.title} · {date(x.createdAt)} ·{" "}
                        {x.open ? "مفتوح" : "مغلق"}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="row">
                  <h2>{e.title}</h2>
                  <span>
                    {e.total} سؤال · {e.duration} دقيقة
                  </span>
                </div>
                <input
                  readOnly
                  dir="ltr"
                  value={href(id)}
                  onFocus={(ev) => ev.target.select()}
                />
                <div className="row">
                  <button
                    className="primary"
                    onClick={() =>
                      work(async () => {
                        await navigator.clipboard.writeText(href(id));
                        C(id);
                        clearTimeout(clipboardTimer.current)
                        clipboardTimer.current=setTimeout(() => C(""), 2200);
                      })
                    }
                  >
                    <Link />
                    {copied === id ? "تم النسخ" : "نسخ الرابط"}
                  </button>
                  <button onClick={() => U(e)}>تعديل كنسخة جديدة</button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      work(async () => {
                        await api(
                          "admin/exams/" + id,
                          { open: !e.open },
                          token,
                          "PATCH",
                        );
                        await load(token, id);
                      })
                    }
                  >
                    {e.open ? "إغلاق الامتحان" : "فتح الامتحان"}
                  </button>
                </div>
                <small>
                  الإغلاق يمنع المحاولات الجديدة ويتيح للطلاب الحاليين إكمال
                  الامتحان.
                </small>
              </section>
              <Results key={id} exam={e} token={token} />
            </>
          )}
        </>
      ) : (
        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            work(async () => {
              const created = await api(
                "admin/exams",
                { ...draft,mode:draft.mode||"exam",review:draft.review||"wrong",duration: Number(draft.duration) },
                token,
              );
              await load(token, created.id);
              U(null);
              window.scrollTo(0, 0);
            });
          }}
        >
          <section>
            <h2>إعداد الامتحان</h2>
            <div className="fields">
              {Object.entries(labels).map(([k, label]) => (
                <label key={k}>
                  {label}
                  <input
                    required
                    maxLength={160}
                    min={1}
                    max={360}
                    type={k === "duration" ? "number" : "text"}
                    value={draft[k]}
                    onChange={(ev) => U({ ...draft, [k]: ev.target.value })}
                  />
                </label>
              ))}
            </div>
            <p>
              حدد الإجابة الصحيحة بالدائرة. كل نشر ينشئ رابطًا جديدًا ويحافظ على
              النسخ السابقة.
            </p>
          </section>
          <section><h2>التصحيح والمراجعة</h2>
          <div className="fields">
            <label>الوضع<select value={draft.mode||"exam"} onChange={ev=>U({...draft,mode:ev.target.value,review:"wrong"})}>
              <option value="exam">امتحان · التصحيح بعد التسليم</option>
              <option value="practice">تدريب · تصحيح فوري وتثبيت الاختيار</option>
            </select></label>
            <label>مراجعة الإجابات<select value={draft.review||"wrong"} onChange={ev=>U({...draft,review:ev.target.value})}>
              <option value="wrong">تفسير الأخطاء والمتروك فقط</option>
              <option value="all">تفسير كل الإجابات</option>
              {draft.mode!=="practice"&&<><option value="score">الدرجة فقط</option>
              <option value="answers">الإجابات بدون تفسير</option>
              <option value="closed">كل التفسيرات بعد إغلاق الامتحان</option></>}
            </select></label>
          </div>
          <small>التفسير اختياري لكل سؤال. في المراجعة المؤجلة يستطيع الطالب رؤية الحل بعد الإغلاق بتحديث نفس التبويب.</small>
          </section>
          <BulkImport draft={draft} update={U} />
          {draft.questions.map((q, i) => (
            <section key={i}>
              <div className="row">
                <h2>السؤال {i + 1}</h2>
                <button
                  type="button"
                  aria-label="حذف سؤال"
                  onClick={() => {
                    if (confirm("حذف السؤال؟"))
                      U({
                        ...draft,
                        questions: draft.questions.filter((_, j) => j !== i),
                      });
                  }}
                >
                  <Trash2 />
                </button>
              </div>
              <textarea
                required
                maxLength={2000}
                placeholder="نص السؤال"
                value={q.question}
                onChange={(ev) =>
                  editQuestion(i, { question: ev.target.value })
                }
              />
              <div className="fields">
                {q.options.map((x, j) => (
                  <div className="option" key={j}>
                    <input
                      type="radio"
                      required
                      name={"q" + i}
                      aria-label={"الإجابة الصحيحة " + (j + 1)}
                      checked={q.correctAnswer === j}
                      onChange={() => editQuestion(i, { correctAnswer: j })}
                    />
                    <input
                      required
                      maxLength={500}
                      readOnly={q.options.length === 2}
                      value={x}
                      placeholder={"الاختيار " + (j + 1)}
                      onChange={(ev) =>
                        editQuestion(i, {
                          options: q.options.map((v, k) =>
                            k === j ? ev.target.value : v,
                          ),
                        })
                      }
                    />
                  </div>
                ))}
              </div>
              <label>تفسير الإجابة (اختياري)<textarea rows={2} maxLength={1500} value={q.explanation||""} placeholder="ليه الإجابة دي صح؟" onChange={ev=>editQuestion(i,{explanation:ev.target.value})}/></label>
            </section>
          ))}
          <div className="row">
            {[4, 2].map((n) => (
              <button
                disabled={draft.questions.length>=200}
                key={n}
                type="button"
                onClick={() =>
                  U({ ...draft, questions: [...draft.questions, blank(n)] })
                }
              >
                <Plus />
                {n === 4 ? "اختيار من متعدد" : "صح أو خطأ"}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                U(null);
                F("");
              }}
            >
              إلغاء
            </button>
            <button disabled={busy || !draft.questions.length || draft.questions.length>200} className="primary">
              نشر الامتحان
            </button>
          </div>
        </form>
      )}
      {err && <p role="alert">{err}</p>}
    </main>
  );
}
