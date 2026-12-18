import { sealPayload, openPayload, WrongPasswordError } from "../../frontend/src/lib/protected-crypto.ts";
const p = { v: 1 as const, body: "비밀 본문 🔒", references: [{ url: "javascript:alert(1)" }, { url: "https://ok.example/x" }, { entryId: "AbCdEfGh1234" }], files: [] };
const sealed = await sealPayload("pa55-워드", p);
const back = await openPayload("pa55-워드", sealed);
console.log("roundtrip body ok:", back.body === p.body);
console.log("javascript: url dropped:", JSON.stringify(back.references));
try { await openPayload("wrong", sealed); console.log("wrong pw: NOT detected"); } catch (e) { console.log("wrong pw detected:", e instanceof WrongPasswordError); }
console.log(JSON.stringify({ password: "pa55-워드", ...sealed }));
