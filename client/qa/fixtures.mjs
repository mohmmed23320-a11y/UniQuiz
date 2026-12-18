import ExcelJS from "exceljs"
import {join} from "node:path"
import assert from "node:assert/strict"

const out=process.env.QA_OUTPUT
const header=["السؤال","أ","ب","ج","د","الإجابة","التفسير"]
if(process.argv[2]==="verify"){
 const book=new ExcelJS.Workbook()
 await book.xlsx.readFile(join(out,"template.xlsx"))
 assert.deepEqual(book.worksheets[0].getRow(1).values.slice(1),header)
 await book.xlsx.readFile(join(out,"results.xlsx"))
 const sheet=book.worksheets[0]
 assert.equal(sheet.rowCount,3)
 assert.ok(sheet.getColumn(1).values.includes("=Test طالب محلي فقط"))
 sheet.eachRow(row=>row.eachCell(cell=>assert.notEqual(cell.type,ExcelJS.ValueType.Formula)))
}else{
 for(const count of [60,200,201,"formula"]){
  const book=new ExcelJS.Workbook()
  const sheet=book.addWorksheet("الأسئلة")
  sheet.addRow(header)
  if(count==="formula")sheet.addRow([{formula:"1+1",result:2},"صح","خطأ","","","أ",""])
  for(let i=0;i<count;i++){
   const opts=i%3===0?["صح","خطأ","",""]:["H₂O","CH₄","CO₂","NaCl"]
   sheet.addRow([(i%2?"Chemistry ":"سؤال كيمياء ")+i+" CH₄",...opts,"أبجد"[i%(i%3===0?2:4)],i%5?"التفسير "+i:""])
  }
  await book.xlsx.writeFile(join(out,count+".xlsx"))
 }
}
