import { GraduationCap } from "lucide-react";

function Navbar() {
  return (
    <header className="bg-black border-b border-[#08b9f5]/20">
      <div className="max-w-6xl mx-auto px-6 py-5 flex items-center justify-between">

        <div className="flex items-center gap-3">
          <GraduationCap size={35} color="#08b9f5" />

          <h1 dir="ltr" className="text-3xl font-bold text-white">
            Uni<span className="text-[#08b9f5]">Quiz</span>
          </h1>
        </div>

        <p className="text-gray-400 text-sm hidden sm:block">
          منصة الامتحانات التجريبية
        </p>

      </div>
    </header>
  );
}

export default Navbar;