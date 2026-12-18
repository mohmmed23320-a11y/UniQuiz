import {lazy,Suspense} from "react"
import StudentPage from "./pages/StudentPage"
const AdminPage=lazy(()=>import("./pages/AdminPage"))
import Navbar from "./components/Navbar";
import "./uniquiz-api.css";
export default function App() {
  return (
    <>
      <Navbar />
      <div dir="rtl" className="uq">
        {location.pathname.replace(/\/$/, "") === "/admin" ? (
          <Suspense fallback={<main>جارٍ التحميل…</main>}><AdminPage /></Suspense>
        ) : (
          <StudentPage />
        )}
      </div>
    </>
  );
}
