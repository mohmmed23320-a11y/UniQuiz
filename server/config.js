import "dotenv/config"
import dns from "node:dns"
import mongoose from "mongoose"

const {MONGODB_URI, MONGODB_DNS_SERVERS, NODE_ENV} = process.env
export const {
 JWT_SECRET, ADMIN_PASSWORD, PORT="5000", HOST, TRUST_PROXY,
 CLIENT_URL=NODE_ENV==="production" ? "" : "http://localhost:5173"
}=process.env

if(!MONGODB_URI || !(JWT_SECRET?.length>=32) || !(ADMIN_PASSWORD?.length>=12))
 throw Error("Check MONGODB_URI, JWT_SECRET and ADMIN_PASSWORD")
if (!/^https?:\/\//.test(CLIENT_URL) || URL.parse(CLIENT_URL)?.origin !== CLIENT_URL)
 throw Error("CLIENT_URL must be an HTTP(S) origin without a trailing slash")
if (!/^\d+$/.test(PORT) || Number(PORT)>65535) throw Error("Invalid PORT")
if (NODE_ENV==="test" && !/^mongodb:\/\/127\.0\.0\.1:\d+\/uniquiz_test$/.test(MONGODB_URI))
 throw Error("Tests require a disposable loopback MongoDB")

export async function connectDatabase(){
 if(MONGODB_URI.startsWith("mongodb+srv://") && MONGODB_DNS_SERVERS?.trim()){
   const servers=MONGODB_DNS_SERVERS.split(",").map(v=>v.trim())
   dns.setServers(servers)
   dns.promises.setServers(servers)
 }
 mongoose.set("bufferCommands",false)
 await mongoose.connect(MONGODB_URI,{
   dbName:NODE_ENV==="test"?"uniquiz_test":"uniquiz",
   serverSelectionTimeoutMS:12000, connectTimeoutMS:10000,
   maxPoolSize:20,minPoolSize:0,maxIdleTimeMS:60000,waitQueueTimeoutMS:10000
 })
}
