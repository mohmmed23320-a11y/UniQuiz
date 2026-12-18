import axios from "axios";
const base=(import.meta.env.VITE_API_URL || "/api").replace(/\/+$/, "")
export default async function api(path, body, token, method = body ? "POST" : "GET") {
  let r;
  try {
    r = await axios.request({
      url: base + "/" + path,
      method,
      data: body,
      headers: token ? { Authorization: "Bearer " + token } : {},
      timeout: 15000,
      validateStatus: () => true,
    });
  } catch {
    throw Error("تعذر الاتصال بالسيرفر. تأكد من الإنترنت وحاول مجددًا");
  }
  const data = r.data;
  if (!data || typeof data !== "object")
    throw Error("راجع عنوان API في إعدادات الواجهة");
  if (r.status >= 400) {
    if (token && path.startsWith("admin/") && r.status === 401) {
      sessionStorage.removeItem("uq-admin");
      location.reload();
    }
    throw Object.assign(Error(data.error || "حدث خطأ"),{status:r.status});
  }
  return data;
}
