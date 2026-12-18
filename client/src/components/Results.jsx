import {useEffect,useState} from "react"
import {Trash2} from "lucide-react"
import api from "../services/api"
import {date} from "../utils/date"
export default function Results({ exam, token }) {
  const [rows, R] = useState([]),
    [search, H] = useState(""),
    [sort, O] = useState("أحدث"),
    [err, F] = useState(""),
    [focus, V] = useState(null),
    [tick, P] = useState(0);
  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      try {
        const data = await api("admin/results/" + exam.id, undefined, token);
        if (alive) {
          R(data);
          F("");
        }
      } catch (e) {
        if (alive) F(e.message);
      } finally {
       if(alive) t=setTimeout(refresh,15000)
      }
    };
    let t=setTimeout(refresh,0);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [exam.id, token, tick]);
  const sorts = {
    أحدث: (a, b) => b.date.localeCompare(a.date),
    أقدم: (a, b) => a.date.localeCompare(b.date),
    "أعلى درجة": (a, b) =>
      b.score - a.score || a.elapsedSeconds - b.elapsedSeconds,
    "أقل درجة": (a, b) => a.score - b.score,
    الأسرع: (a, b) => a.elapsedSeconds - b.elapsedSeconds,
    الاسم: (a, b) => a.name.localeCompare(b.name, "ar"),
  };
  const visible = rows
    .filter((r) => r.name.toLowerCase().includes(search.trim().toLowerCase()))
    .sort(sorts[sort]);
  async function download() {
    try {
      const { default: ExcelJS } = await import("exceljs");
      const book = new ExcelJS.Workbook(),
        sheet = book.addWorksheet("النتائج", {
          views: [{ rightToLeft: true }],
        });
      sheet.addRow([
        "الاسم",
        "الامتحان",
        "الدرجة",
        "النهائية",
        "النسبة",
        "الوقت",
        "تاريخ التسليم بالقاهرة",
        "صحيحة",
        "خاطئة",
        "متروكة",
        "نوع التسليم",
      ]);
      for (const r of visible)
        sheet.addRow([
          r.name,
          exam.title,
          r.score,
          r.total,
          r.percentage + "%",
          r.time,
          date(r.date),
          r.correct,
          r.wrong,
          r.unanswered,
          r.submissionType === "automatic" ? "تلقائي" : "يدوي",
        ]);
      sheet.columns.forEach((c) => (c.width = 25));
      sheet.getRow(1).font = { bold: true };
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([await book.xlsx.writeBuffer()]));
      a.download = "UniQuiz.xlsx";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch {
      alert("تعذر تصدير الملف");
    }
  }
  return (
    <>
      <div className="stats">
        <b>المحاولات {rows.length}</b>
        <b>
          المتوسط{" "}
          {Math.round(
            (rows.reduce((n, r) => n + r.score / r.total, 0) * 100) /
              (rows.length || 1),
          )}
          %
        </b>
        <b>أعلى درجة {rows.reduce((n, r) => Math.max(n, r.score), 0)}</b>
        <b>العلامة الكاملة {rows.filter((r) => r.score === r.total).length}</b>
      </div>
      <section>
        <div className="row">
          <h2>نتائج الطلاب</h2>
          <button onClick={() => P(value=>value+1)}>تحديث</button>
          <button disabled={!visible.length} onClick={download}>
            تصدير Excel
          </button>
        </div>
        <div className="fields">
          <input
            placeholder="البحث باسم الطالب"
            value={search}
            onChange={(ev) => H(ev.target.value)}
          />
          <select value={sort} onChange={(ev) => O(ev.target.value)}>
            {Object.keys(sorts).map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </div>
        {err && <p role="alert">{err}</p>}
        {!visible.length && <p>لا توجد نتائج</p>}
        {visible.map((r) => (
          <article key={r.id}>
            <div className="row">
              <b>{r.name}</b>
              <span dir="ltr">
                {r.score}/{r.total} · {r.percentage}%
              </span>
              <small>
                {date(r.date)} · {r.time}
              </small>
              <button onClick={() => V(focus === r.id ? null : r.id)}>
                التفاصيل
              </button>
              <button
                aria-label="حذف نتيجة"
                onClick={async () => {
                  if (confirm("حذف نتيجة " + r.name + " نهائيًا؟"))
                    try {
                      await api(
                        "admin/results/" + r.id,
                        undefined,
                        token,
                        "DELETE",
                      );
                      P(value=>value+1);
                    } catch (e) {
                      F(e.message);
                    }
                }}
              >
                <Trash2 />
              </button>
            </div>
            {focus === r.id && (
              <div>
                <p>
                  {r.submissionType === "automatic"
                    ? "تسليم تلقائي"
                    : "تسليم يدوي"}{" "}
                  · صحيحة {r.correct} · خاطئة {r.wrong} · متروكة {r.unanswered}
                </p>
                {exam.questions.map((q) => (
                  <div key={q.id}>
                    <b>
                      {q.id}. {q.question}
                    </b>
                    <p>
                      إجابة الطالب {q.options[r.answers[q.id]] ?? "متروك"} ·{" "}
                      <span>الصحيحة {q.options[q.correctAnswer]}</span>
                    </p>
                  </div>
                ))}
              </div>
            )}
          </article>
        ))}
      </section>
    </>
  );
}
