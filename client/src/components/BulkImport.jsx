import {useState} from "react"
export default function BulkImport({draft,update}) {
 const [paste,setPaste]=useState("");
 const [preview,setPreview]=useState([]);
 const [note,setNote]=useState("");
 const [working,setWorking]=useState(false);
 const headers=["السؤال","أ","ب","ج","د","الإجابة","التفسير"];
 const existing=draft.questions.filter(q=>q.question.trim()||q.correctAnswer>=0||q.explanation?.trim()||(q.options.length!==2&&q.options.some(v=>v.trim())));
 const example="ما الصيغة الجزيئية للميثان؟ | CH₄ | C₂H₆ | C₃H₈ | C₂H₄ | أ | يرتبط الكربون بأربع ذرات هيدروجين.\nالألكانات مشبعة | صح | خطأ | صح | روابط الكربون فيها أحادية.";
 function parse(rows){
   const errors=[],items=[],seen=new Set();
   for(let i=0;i<rows.length;i++){
    const cells=rows[i].map(v=>String(v??'').trim());
    if(!cells.some(Boolean))continue;
    const question=cells[0];
    if(i===0&&/^(السؤال|نص السؤال|question)$/i.test(question)&&/إجابة|اجابة|answer/i.test(cells[5]||cells[3]||""))continue;
    const fail=why=>errors.push("سطر "+(i+1)+" · "+why);
    if(!question||question.length>2000){fail("راجع نص السؤال");continue}
    const explanation=[5,7].includes(cells.length)?cells.pop():"";if(explanation.length>1500){fail("التفسير أطول من 1500 حرف");continue}
    if(![4,6].includes(cells.length)){fail("اكتب السؤال ثم الاختيارات ثم الإجابة ثم التفسير الاختياري");continue}
    let options=cells.slice(1,-1);
    if(options.length===4&&!options[2]&&!options[3])options=options.slice(0,2);
    if(options.some(v=>!v||v.length>500)||new Set(options).size!==options.length){fail("اختيارات ناقصة أو متكررة");continue}
    const key=cells.at(-1);
    const aliases=[["A","أ","ا","1","١"],["B","ب","2","٢"],["C","ج","3","٣"],["D","د","4","٤"]];
    let correctAnswer=aliases.findIndex(x=>x.includes(key.toUpperCase()));
    if(correctAnswer===-1)correctAnswer=options.indexOf(key);
    if(correctAnswer<0||correctAnswer>=options.length){fail("الإجابة غير صالحة");continue}
    if(seen.has(question)){fail("سؤال مكرر");continue}
    seen.add(question);items.push({question,options,correctAnswer,explanation});
   }
   if(errors.length||!items.length||items.length>200){
    setPreview([]);setNote(errors.length?errors.slice(0,8).join("\n"):"المطلوب من 1 إلى 200 سؤال");return
   }
   setPreview(items);setNote("");
 }
 async function excel(file){
  setWorking(true);setNote("");setPreview([]);
  try{
   if(file&&!/\.xlsx$/i.test(file.name)) throw Error("اختر ملف xlsx");
   if(file&&file.size>5*1024*1024)throw Error("حجم الملف أكبر من 5 ميجابايت");
const ExcelModule = await import("exceljs");
const Excel = ExcelModule.default ?? ExcelModule;
const book = new Excel.Workbook();
   if(!file){
    const sh=book.addWorksheet("الأسئلة",{views:[{state:"frozen",ySplit:1,rightToLeft:true}]});
    sh.addRow(headers);
    sh.columns.forEach((col,i)=>{col.width=i===0||i===6?55:21;col.numFmt="@"});
    sh.getRow(1).height=28;sh.getRow(1).eachCell(c=>{c.font={bold:true,color:{argb:"FF000000"}};c.fill={type:"pattern",pattern:"solid",fgColor:{argb:"FF08B9F5"}}});
    for(let i=2;i<=201;i++)sh.getCell("F"+i).dataValidation={type:"list",allowBlank:true,formulae:['"أ,ب,ج,د"']};
    const demo=book.addWorksheet("أمثلة",{views:[{rightToLeft:true}]});
    demo.addRows([headers,["ما الصيغة الجزيئية للميثان؟","CH₄","C₂H₆","C₃H₈","C₂H₄","أ","الميثان فيه ذرة كربون واحدة وأربع ذرات هيدروجين."],["الألكانات مشبعة","صح","خطأ","","","أ","جميع الروابط بين ذرات الكربون أحادية."]]);
    demo.columns.forEach((c,i)=>c.width=i===0?55:20);
    const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([await book.xlsx.writeBuffer()]));a.download="UniQuiz-Questions.xlsx";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
    return
   }
   const arrayBuffer = await file.arrayBuffer();

const buffer = new Uint8Array(arrayBuffer);

await book.xlsx.load(buffer);

if (!book.worksheets?.length) {
  throw new Error("ملف Excel لا يحتوي على أوراق عمل صالحة");
}
   const sheet=book.worksheets[0],rows=[];
   if(!sheet||sheet.rowCount>501)throw Error("راجع عدد الصفوف في أول ورقة");
   sheet.eachRow((row,n)=>{
    if(row.cellCount>7&&row.values.slice(8).some(v=>v!=null))throw Error("أعمدة إضافية في السطر "+n);
    rows[n-1]=Array.from({length:7},(_,j)=>{
       const cell=row.getCell(j+1)
       if(cell.type===Excel.ValueType.Formula||cell.type===Excel.ValueType.Error)
         throw Error("استخدم قيمًا ثابتة في السطر "+n)
       return cell.text
    });
   });
   parse(Array.from(rows,r=>r||[]));
  }catch(err){setNote("تعذر تجهيز الملف. "+err.message)}finally{setWorking(false)}
 }
 function apply(replace){
  const merged=replace?preview:[...existing,...preview];
  if(!replace && preview.some(q=>existing.some(item=>item.question.trim()===q.question))){
    setNote("سؤال مكرر في المسودة");return
  }
  if(merged.length>200){setNote("الإجمالي أكبر من 200 سؤال");return}
  if(replace&&existing.length&&!confirm("استبدال أسئلة المسودة الحالية؟"))return;
  update({...draft,questions:merged});setNote("تمت إضافة "+preview.length+" سؤال للمسودة. راجعها قبل النشر.");setPaste("");setPreview([]);
 }
 return <section>
 <h2>استيراد الأسئلة دفعة واحدة</h2>
 <p>ألصق الأسئلة أو ارفع ملف Excel. يُقرأ أول شيت فقط. العمود السابع للتفسير اختياري. استخدم حرف الإجابة لتجنب الالتباس مع الاختيارات الرقمية.</p>
 <div className="row"><button type="button" disabled={working} onClick={()=>excel(null)}>تحميل قالب Excel</button>
 <input type="file" aria-label="رفع الأسئلة" accept=".xlsx" disabled={working} onChange={e=>{const file=e.target.files[0];e.target.value="";if(file)excel(file)}}/></div>
 <textarea aria-label="الأسئلة المجمعة" rows={5} value={paste} disabled={working} placeholder={example} onChange={e=>{setPaste(e.target.value);setPreview([]);setNote("")}}/>
 <button type="button" disabled={!paste.trim()||working} onClick={()=>parse(paste.trim().split(/\r?\n/).map(s=>s.split(s.includes("\t")?"\t":"|")))}>معاينة النص</button>
 {working&&<p>جارٍ تجهيز الملف…</p>}
 <p role="status" style={{whiteSpace:"pre-wrap"}}>{note}</p>
 {!!preview.length&&<><h2>معاينة {preview.length} سؤال</h2>
 <div style={{maxHeight:260,overflowY:"auto"}}>{preview.map((q,i)=><article key={i}>{i+1}. {q.question}<br/><span>الإجابة الصحيحة · {q.options[q.correctAnswer]}</span>{q.explanation&&<p>{q.explanation}</p>}</article>)}</div>
 <div className="row"><button type="button" className="primary" onClick={()=>apply(false)}>إضافة للمسودة</button>
 {!!existing.length&&<button type="button" onClick={()=>apply(true)}>استبدال الأسئلة</button>}</div></>}
 <small>العدد الحالي في المسودة {existing.length} من 200</small>
 </section>
}
