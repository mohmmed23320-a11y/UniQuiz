"""Use npm run browser. The parent is responsible for MongoDB, API and teardown."""
import os
import json
import re
import subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from urllib.parse import urlsplit

assert os.environ.get('QA_RUN') == 'disposable'
base = "http://127.0.0.1:" + str(int(os.environ["PORT"]))
out = Path(os.environ["QA_OUTPUT"])
pwd = os.environ["ADMIN_PASSWORD"]
fixtures = ["node","client/qa/fixtures.mjs"]
subprocess.run(fixtures,check=True)
sizes = [(1920,1080),(1366,768),(768,1024),(430,932),(390,844),(360,800)]
diagnostics = {"layouts":[], "console":[], "failed":[], "http":[], "errors":[]}

def visit(tab,path):
    tab.goto(base+path, wait_until="networkidle")

def watch(tab):
    tab.on("pageerror",lambda error:diagnostics["errors"].append(error.name))
    tab.on("console",lambda msg:diagnostics["console"].append(msg.text[:100]) if msg.type=="error" else None)
    tab.on("requestfailed",lambda req:diagnostics["failed"].append([urlsplit(req.url).path,req.failure]))
    tab.on("response",lambda res:diagnostics["http"].append([urlsplit(res.url).path,res.status]) if res.status>=400 else None)
    tab.set_default_timeout(12000)
    return tab

def button(tab,name):
    return tab.get_by_role("button",name=name,exact=True)

def click(tab,name):
    button(tab,name).click()

def shown(tab,text):
    expect(tab.get_by_text(text,exact=True).first).to_be_visible()

def layout(tab,stage):
    for w,h in sizes:
        tab.set_viewport_size(dict(width=w,height=h))
        tab.evaluate("window.scrollTo(0,0)")
        info=tab.evaluate("""() => {
          const elements=s=>[...document.querySelectorAll(s)].filter(el=>el.getBoundingClientRect().width>0)
          return {
            rtl:getComputedStyle(document.documentElement).direction==="rtl",
            overflow:document.documentElement.scrollWidth-innerWidth,
            clipped:elements("button,h2,article,p,.stats b").filter(e=>e.scrollWidth>e.clientWidth+1).length,
            smallButtons:elements("button").filter(e=>e.offsetHeight<44||e.offsetWidth<44).length,
            outside:elements("button,input,textarea,select").filter(e=>{const r=e.getBoundingClientRect();return r.left< -1||r.right>innerWidth+1}).length
          }
        }""")
        diagnostics["layouts"].append(dict(stage=stage,width=w,**info))
        tab.screenshot(path=out/f"{stage}-{w}.png",full_page=True)
        if info['overflow']>0 or not info['rtl'] or info['outside'] or info['clipped'] or info['smallButtons']:
            print("Layout finding",stage,w,info,flush=True)
    tab.set_viewport_size(dict(width=1366,height=768))

def publish(tab):
    with tab.expect_response(lambda r:r.url.endswith("/api/admin/exams") and r.request.method=="POST") as event:
        click(tab,"نشر الامتحان")
    assert event.value.status==201
    exam=event.value.json()
    expect(tab.locator("input[readonly]").first).to_have_value(base+"/exam/"+exam['id'])
    return exam['id']

def start(tab,eid,name="طالب تجربة محلية فقط"):
    visit(tab,"/exam/"+eid)
    tab.locator("[name=student]").fill(name)
    click(tab,"ابدأ الامتحان")
    expect(tab.locator(".choice").first).to_be_visible()

def answer(tab,index):
    item=tab.locator(".choice").nth(index)
    item.click()
    expect(item).to_have_class(re.compile("selected"))

def submit(tab):
    tab.once("dialog",lambda d:d.accept())
    click(tab,"تسليم الامتحان")
    shown(tab,"تم تسليم الامتحان")

def workflow(browser):
    ctx=browser.new_context(viewport={"width":1366,"height":768},permissions=["clipboard-read","clipboard-write"])
    admin=watch(ctx.new_page())
    visit(admin,"/admin")
    field=admin.locator("[name=pass]")
    field.fill("invalid")
    click(admin,"تسجيل الدخول")
    shown(admin,"كلمة المرور غير صحيحة")
    field.fill(pwd)
    click(admin,"تسجيل الدخول")
    shown(admin,"لوحة التحكم")
    auth={"Authorization":"Bearer "+admin.evaluate("sessionStorage.getItem('uq-admin')")}
    def api(method,path,data=None):
        response=ctx.request.fetch(base+"/api/"+path,method=method,headers=auth,data=data)
        assert response.ok,(path,response.status)
        return response.json()
    tiny=dict(title="تجربة مؤقتة",year="1",faculty="التربية",department="كيمياء",university="جامعة",duration=1,
              questions=[dict(question="CH₄",options=["صح","خطأ"],correctAnswer=0,explanation="تفسير الميثان")])
    timed=api("POST","admin/exams",tiny)["id"]
    auto=watch(ctx.new_page())
    start(auto,timed)
    answer(auto,0)
    admin.evaluate("value=>localStorage.setItem('uniquiz_exam',JSON.stringify(value))",tiny)
    click(admin,"استيراد الامتحان المحلي")
    expect(admin.get_by_placeholder("نص السؤال")).to_have_value("CH₄")
    click(admin,"إلغاء")
    click(admin,"امتحان جديد")
    title=admin.get_by_label("اسم الامتحان")
    title.fill("اختبار الطالب")
    admin.get_by_label("المدة بالدقائق").fill("4")
    admin.locator("select").nth(1).select_option("closed")
    qs=admin.get_by_placeholder("نص السؤال")
    qs.first.fill("نص مبدئي")
    qs.first.fill("حدد صيغة الميثان CH₄. "+("السؤال طويل لاختبار التفاف النص " * 9))
    for i,v in enumerate(["H₂O","CH₄","C₂H₆","NaCl"+"H₂O"*60]):
        admin.get_by_placeholder("الاختيار "+str(i+1)).fill(v)
    admin.locator("input[type=radio]").nth(1).check()
    admin.get_by_placeholder("ليه الإجابة دي صح؟").first.fill("التفسير الصحيح للميثان")
    for i in range(2):
        click(admin,"صح أو خطأ")
        qs.last.fill("صح أم خطأ "+str(i+1))
        admin.locator("input[type=radio]").nth(4+i*2).check()
    click(admin,"اختيار من متعدد")
    admin.once("dialog",lambda d:d.accept())
    button(admin,"حذف سؤال").last.click()
    expect(qs).to_have_count(3)
    layout(admin,"editor")
    eid=publish(admin)
    click(admin,"نسخ الرابط")
    shown(admin,"تم النسخ")
    assert admin.evaluate("navigator.clipboard.readText()")==base+"/exam/"+eid
    click(admin,"تعديل كنسخة جديدة")
    title.fill("نسخة ثانية")
    second=publish(admin)
    assert eid!=second
    admin.locator("select").first.select_option(eid)
    click(admin,"إغلاق الامتحان")
    shown(admin,"فتح الامتحان")
    tab=watch(ctx.new_page())
    visit(tab,"/exam/invalid")
    shown(tab,"لا يوجد امتحان متاح حاليًا")
    visit(tab,"/exam/"+eid)
    shown(tab,"الامتحان مغلق")
    click(admin,"فتح الامتحان")
    shown(admin,"إغلاق الامتحان")
    visit(tab,"/exam/"+eid)
    layout(tab,"start")
    tab.locator("[name=student]").fill("ثلاث كلمات فقط")
    click(tab,"ابدأ الامتحان")
    shown(tab,"اكتب اسمك الرباعي")
    tab.locator("[name=student]").fill("طالب تجربة محلية فقط")
    with tab.expect_response("**/start") as response:
        click(tab,"ابدأ الامتحان")
    initial=response.value.json()
    assert not any("correctAnswer" in q or "explanation" in q for q in initial["questions"])
    answer(tab,0)
    answer(tab,1)
    expect(tab.locator("progress")).to_have_attribute("value","1")
    layout(tab,"student")
    click(tab,"التالي")
    click(tab,"السابق")
    with tab.expect_response("**/attempt/read") as update:
        tab.reload(wait_until="networkidle")
    restored=update.value.json()
    assert restored['end']==initial['end'] and restored['now']>initial['now']
    expect(tab.locator(".choice.selected")).to_have_text("CH₄")
    click(tab,"2")
    tab.context.set_offline(True)
    tab.locator(".choice").nth(1).click()
    expect(tab.get_by_role("alert")).to_contain_text("تأكيد الحفظ")
    tab.context.set_offline(False)
    tab.route("**/attempt/save",lambda route:route.abort(),times=1)
    answer(tab,1)
    expect(tab.locator("progress")).to_have_attribute("value","2")
    click(tab,"3")
    submit(tab)
    shown(tab,"1 / 3 · 33%")
    for text in ["صحيحة 1","خاطئة 1","بدون إجابة 1"]:shown(tab,text)
    expect(tab.locator("summary")).to_have_count(0)
    click(admin,"إغلاق الامتحان")
    shown(admin,"فتح الامتحان")
    tab.reload(wait_until="networkidle")
    tab.locator("summary").click()
    expect(tab.locator("body")).to_contain_text("التفسير الصحيح للميثان")
    layout(tab,"review")
    tab.get_by_role("checkbox").check()
    expect(tab.locator("body")).not_to_contain_text("التفسير الصحيح للميثان")
    click(admin,"فتح الامتحان")
    shown(admin,"إغلاق الامتحان")
    click(tab,"محاولة جديدة")
    tab.locator("[name=student]").fill("=Test طالب محلي فقط")
    click(tab,"ابدأ الامتحان")
    for index,choice in enumerate([1,0,0]):
        click(tab,str(index+1))
        answer(tab,choice)
    submit(tab)
    click(admin,"تحديث")
    shown(admin,"المحاولات 2")
    shown(admin,"المتوسط 67%")
    admin.get_by_placeholder("البحث باسم الطالب").fill("تجربة")
    expect(button(admin,"التفاصيل")).to_have_count(1)
    admin.get_by_placeholder("البحث باسم الطالب").fill("")
    admin.locator("select").last.select_option(label="أعلى درجة")
    expect(admin.locator("article").first).to_contain_text("100%")
    button(admin,"التفاصيل").first.click()
    expect(admin.locator("article").first).to_contain_text("إجابة الطالب")
    layout(admin,"results")
    with admin.expect_download() as download:click(admin,"تصدير Excel")
    download.value.save_as(out/"results.xlsx")
    admin.once("dialog",lambda d:d.dismiss())
    button(admin,"حذف نتيجة").first.click()
    expect(admin.locator("article")).to_have_count(2)
    admin.once("dialog",lambda d:d.accept())
    button(admin,"حذف نتيجة").first.click()
    shown(admin,"المحاولات 1")
    print("Admin, student, restore, retry, review and results OK",flush=True)
    click(admin,"امتحان جديد")
    with admin.expect_download() as download:click(admin,"تحميل قالب Excel")
    download.value.save_as(out/"template.xlsx")
    subprocess.run(fixtures+["verify"],check=True)
    paste=admin.get_by_label("الأسئلة المجمعة")
    for text,why in [("س|صح|خطأ|","الإجابة"),("س|صح|خطأ|3","الإجابة"),("|صح|خطأ|أ","نص السؤال"),
                     ("س|صح|خطأ|أ\nس|صح|خطأ|ب","مكرر")]:
        paste.fill(text)
        click(admin,"معاينة النص")
        expect(admin.get_by_role("status")).to_contain_text(why)
    paste.fill("كيمياء | CH₄ | CO₂ | H₂O | NaCl | أ | شرح\nتجربة | صح | خطأ | ب")
    click(admin,"معاينة النص")
    shown(admin,"معاينة 2 سؤال")
    click(admin,"إضافة للمسودة")
    expect(qs).to_have_count(2)
    paste.fill("كيمياء | صح | خطأ | أ")
    click(admin,"معاينة النص")
    click(admin,"إضافة للمسودة")
    expect(admin.get_by_role("status")).to_contain_text("مكرر")
    upload=admin.get_by_label("رفع الأسئلة")
    upload.set_input_files(dict(name="bad.xlsx",mimeType="application/octet-stream",buffer=b"invalid"))
    expect(admin.get_by_role("status")).to_contain_text("تعذر")
    for file,reason in [("formula","قيمًا ثابتة"),("201","200 سؤال")]:
        upload.set_input_files(out/(file+".xlsx"))
        expect(admin.get_by_role("status")).to_contain_text(reason)
    for count in [60,200]:
        title.fill("استيراد "+str(count))
        upload.set_input_files(out/f"{count}.xlsx")
        shown(admin,f"معاينة {count} سؤال")
        admin.once("dialog",lambda d:d.accept())
        click(admin,"استبدال الأسئلة")
        expect(qs).to_have_count(count)
        bulk=publish(admin)
        exams=api("GET","admin/exams")
        imported=next(x for x in exams if x["id"]==bulk)["questions"]
        assert len(imported)==count
        for i,q in enumerate(imported):
            assert q["question"]==("Chemistry " if i%2 else "سؤال كيمياء ")+str(i)+" CH₄"
            assert q["correctAnswer"]==i%(2 if i%3==0 else 4)
            assert q["explanation"]==("التفسير "+str(i) if i%5 else "")
        if count==60:
            click(admin,"تعديل كنسخة جديدة")
    visit(tab,"/")
    assert tab.url.endswith("/exam/"+bulk)
    start(tab,bulk)
    click(tab,"200")
    shown(tab,"Chemistry 199 CH₄")
    print("Excel template, invalid inputs, 60/200, mapping and export OK",flush=True)
    practice=api("POST","admin/exams",dict(tiny,mode="practice",review="wrong"))["id"]
    start(tab,practice)
    answer(tab,1)
    shown(tab,"إجابة خاطئة")
    expect(tab.locator("body")).to_contain_text("تفسير الميثان")
    expect(tab.locator(".choice").first).to_be_disabled()
    tab.reload(wait_until="networkidle")
    expect(tab.locator(".choice").first).to_be_disabled()
    submit(tab)
    click(admin,"تسجيل الخروج")
    shown(admin,"دخول الأدمن")
    field.fill(pwd)
    click(admin,"تسجيل الدخول")
    shown(admin,"لوحة التحكم")
    admin.evaluate("sessionStorage.setItem('uq-admin','expired')")
    admin.reload(wait_until="networkidle")
    shown(admin,"دخول الأدمن")
    expect(auto.get_by_text("انتهى الوقت")).to_be_visible(timeout=75000)
    shown(auto,"1 / 1 · 100%")
    auto.screenshot(path=out/"automatic.png",full_page=True)
    assert not diagnostics["errors"]
    assert all(s in (400,401,404) for _,s in diagnostics["http"])
    assert all(u in ("/api/attempt/save","/api/attempt/read") for u,_ in diagnostics["failed"])
    assert all(x.startswith("Failed to load resource:") for x in diagnostics["console"])
    assert all(x["rtl"] and not any(x[k] for k in ("overflow","clipped","smallButtons","outside")) for x in diagnostics["layouts"])
    print("Practice, logout, auth recovery, automatic expiry and layout checks OK")
    ctx.close()

with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True)
    try:
        workflow(browser)
    finally:
        (out/"browser.json").write_text(json.dumps(diagnostics,indent=2),encoding="utf8")
        browser.close()
