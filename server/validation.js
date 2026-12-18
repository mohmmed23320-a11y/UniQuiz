export const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status, public: true });
};
export const check = (ok, msg = "بيانات غير صالحة", status = 400) => {
  if (!ok) fail(msg, status);
};
export const str = (x, max = 160, min = 1) => {
  check(
    typeof x === "string" && x.trim().length >= min && x.trim().length <= max,
    "راجع الحقول المطلوبة وطول النص",
  );
  return x.trim();
};
