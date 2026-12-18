import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const secret = () => randomBytes(32).toString("hex");
writeFileSync(
  ".env",
  `MONGODB_URI=""
ADMIN_PASSWORD="${secret().slice(0, 24)}"
JWT_SECRET="${secret()}"
CLIENT_URL="http://localhost:5173"
PORT=5000
`,
  { flag: "wx", mode: 0o600 },
);
console.log("Created server/.env");
