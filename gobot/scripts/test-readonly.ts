// Kiểm tra khoá CHỈ ĐỌC: mọi hàm gửi/thay đổi đều bị chặn, chỉ hàm đọc trong danh sách được gọi.
import { readOnly, READ_ONLY_API } from "../src/readonly.js";

const calls: string[] = [];
const fake = new Proxy({}, { get: (_t, p) => () => { calls.push(String(p)); return "ok"; } }) as Record<string, () => unknown>;
const api = readOnly(fake);
const mustBlock = ["sendMessage", "createGroup", "addReaction", "sendSeenEvent", "sendDeliveredEvent",
  "sendTypingEvent", "sendSticker", "forwardMessage", "addUserToGroup", "sendFriendRequest", "deleteMessage",
  "updateProfile", "logout", "custom"];
let fail = 0;
for (const fn of mustBlock) {
  try { api[fn](); console.log(`✗ KHÔNG chặn ${fn}`); fail++; } catch { console.log(`✓ chặn ${fn}`); }
}
for (const fn of READ_ONLY_API) {
  try { api[fn](); console.log(`✓ cho phép đọc ${fn}`); } catch { console.log(`✗ chặn nhầm ${fn}`); fail++; }
}
if (calls.some((c) => mustBlock.includes(c))) { console.log("✗ hàm bị cấm vẫn chạm tới API thật"); fail++; }
console.log(fail ? `THẤT BẠI: ${fail}` : "OK — khoá chỉ đọc hoạt động");
process.exit(fail ? 1 : 0);
