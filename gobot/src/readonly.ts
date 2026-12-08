// Khoá CHỈ ĐỌC cho đối tượng API của zca-js.
// Chỉ những hàm trong READ_ONLY_API được gọi; mọi hàm khác (sendMessage, createGroup, addReaction,
// sendSeenEvent, sendTypingEvent, ...) bị thay bằng hàm ném lỗi → không thể gửi/thay đổi gì trên tài khoản.
export const READ_ONLY_API = new Set(["listener", "getOwnId", "fetchAccountInfo", "getGroupInfo", "getContext"]);

export function readOnly<T extends object>(api: T, onBlocked: (msg: string) => void = () => {}): T {
  return new Proxy(api, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && !READ_ONLY_API.has(prop)) {
        return () => {
          const msg = `CHẶN: gọi "${prop}" bị cấm (GoBot chạy chế độ CHỈ ĐỌC)`;
          onBlocked(msg);
          throw new Error(msg);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}
