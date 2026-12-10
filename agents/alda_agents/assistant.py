"""Trợ lý ALDA trên web: làm việc trên giao diện thay người dùng, bằng ĐÚNG QUYỀN của người đó.

- Mọi truy vấn dữ liệu đi qua Supabase REST với token phiên của người dùng → RLS + has_perm quyết định thấy gì.
  Trợ lý không có khoá service, không đọc được thứ người dùng không được xem.
- Trợ lý không tự ghi dữ liệu. Thao tác ghi được trả về dạng "chờ xác nhận"; web chỉ thực hiện khi người dùng bấm
  Xác nhận, và thực hiện bằng chính phiên của họ.
- Điều hướng chỉ tới các trang có trong menu mà web gửi lên (menu đã lọc theo quyền).

Hai chế độ:
- "rule" (mặc định, không gửi dữ liệu ra ngoài): hiểu các câu lệnh thường gặp (mở…, tìm…, việc của tôi, nhắc tôi…).
- "ai" (khi ALDA_ALLOW_EXTERNAL_LLM=1): Claude hiểu câu tự do và gọi đúng các tool trên.
"""

import json
import re
import unicodedata
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any

import httpx

from . import config


class AuthError(Exception):
	pass


# ───────────── Supabase dưới quyền người dùng ─────────────
class SupabaseUser:
	def __init__(self, token: str, transport: httpx.BaseTransport | None = None):
		if not token:
			raise AuthError("Thiếu phiên đăng nhập.")
		self.http = httpx.Client(base_url=config.SUPABASE_URL, timeout=20, transport=transport,
			headers={"apikey": config.SUPABASE_ANON_KEY, "Authorization": f"Bearer {token}"})
		r = self.http.get("/auth/v1/user")
		if r.status_code != 200:
			raise AuthError("Phiên đăng nhập không hợp lệ hoặc đã hết hạn.")
		u = r.json()
		self.user_id, self.email = u["id"], u.get("email")
		perms = self.rpc("my_permissions") or []
		self.perms = {f"{p['module']}:{p['action']}" for p in perms}

	def can(self, module: str, action: str = "view") -> bool:
		return f"{module}:{action}" in self.perms

	def rpc(self, fn: str, **args: Any) -> Any:
		r = self.http.post(f"/rest/v1/rpc/{fn}", json=args)
		r.raise_for_status()
		return r.json()

	def select(self, table: str, params: dict) -> list[dict]:
		r = self.http.get(f"/rest/v1/{table}", params=params)
		if r.status_code >= 400:
			return []  # bảng bị RLS/quyền chặn → coi như không thấy
		return r.json()

	def close(self):
		self.http.close()


def _clean(s: str) -> str:
	"""Bỏ ký tự đặc biệt của bộ lọc PostgREST."""
	return re.sub(r"[,()*%\\:\"']", " ", s).strip()


def _fold(s: str) -> str:
	s = unicodedata.normalize("NFD", (s or "").lower().replace("đ", "d"))
	return "".join(c for c in s if unicodedata.category(c) != "Mn")


# Thực thể tra cứu được: bảng, cột hiển thị (không lấy giá / SĐT / MST), cột tìm, module quyền, đường dẫn mở.
ENTITIES: dict[str, dict] = {
	"material": {"label": "Vật tư", "table": "materials", "select": "id,code,name,spec", "search": ["code", "name"],
		"module": "materials.items", "to": "/materials/{id}", "title": "{code} · {name}"},
	"project": {"label": "Dự án / mã đơn", "table": "projects", "select": "id,code,name,status,due_date", "search": ["code", "name"],
		"module": "production", "to": "/orders", "title": "{code} · {name}"},
	"pr": {"label": "Yêu cầu mua (PR)", "table": "purchase_requests", "select": "id,code,title,status,need_date", "search": ["code", "title"],
		"module": "pr", "to": "/purchasing/pr/{id}", "title": "{code} · {title}"},
	"sales_order": {"label": "Đơn bán", "table": "sales_orders", "select": "id,code,status,due_date", "search": ["code"],
		"module": "sales", "to": "/sales/orders/{id}", "title": "{code}"},
	"stock_doc": {"label": "Phiếu kho", "table": "stock_docs", "select": "id,doc_no,doc_type,status,reason", "search": ["doc_no", "reason"],
		"module": "warehouse", "to": "/warehouse/docs/{id}", "title": "{doc_no} · {reason}"},
	"qc": {"label": "Phiếu QC", "table": "qc_inspections", "select": "id,code,kind,status,result,heat_no", "search": ["code", "heat_no"],
		"module": "qc", "to": "/qc/{id}", "title": "{code} · {kind}"},
	"ncr": {"label": "NCR", "table": "qc_ncrs", "select": "id,code,title,status", "search": ["code", "title"],
		"module": "qc", "to": "/qc", "title": "{code} · {title}"},
	"work_order": {"label": "Lệnh sản xuất", "table": "work_orders", "select": "id,code,status,due_date", "search": ["code"],
		"module": "mfg", "to": "/mfg", "title": "{code}"},
	"partner": {"label": "Đối tác", "table": "partners", "select": "id,code,name,kind,city", "search": ["code", "name"],
		"module": "materials.partners", "to": "/partners", "title": "{code} · {name}"},
}


def _fmt(tpl: str, row: dict) -> str:
	return re.sub(r"\{(\w+)\}", lambda m: str(row.get(m.group(1)) or "").strip(), tpl).strip(" ·")


# ───────────── tool ─────────────
@dataclass
class Session:
	su: SupabaseUser
	pages: list[dict]
	actions: list[dict] = field(default_factory=list)
	results: list[dict] = field(default_factory=list)


def search(s: Session, query: str, entity: str | None = None, limit: int = 5) -> dict:
	q = _clean(query)
	if len(q) < 2:
		return {"error": "Cần ít nhất 2 ký tự để tìm."}
	keys = [entity] if entity in ENTITIES else list(ENTITIES)
	out = []
	for k in keys:
		e = ENTITIES[k]
		if not s.su.can(e["module"]):
			continue
		cond = ",".join(f"{c}.ilike.*{q}*" for c in e["search"])
		for row in s.su.select(e["table"], {"select": e["select"], "or": f"({cond})", "limit": str(limit)}):
			hit = {"entity": e["label"], "title": _fmt(e["title"], row), "to": e["to"].format(**row),
				**{k2: row.get(k2) for k2 in ("status", "due_date", "need_date", "result") if row.get(k2)}}
			out.append(hit)
	s.results.extend(out[:20])
	return {"query": query, "hits": out[:20]}


def list_recent(s: Session, entity: str, status: str | None = None, limit: int = 10) -> dict:
	e = ENTITIES.get(entity)
	if not e:
		return {"error": f"Không có loại {entity}. Có: {', '.join(ENTITIES)}"}
	if not s.su.can(e["module"]):
		return {"error": f"Bạn không có quyền xem {e['label']}."}
	p = {"select": e["select"], "order": "created_at.desc", "limit": str(min(int(limit or 10), 30))}
	if status:
		p["status"] = f"eq.{_clean(status)}"
	rows = s.su.select(e["table"], p)
	hits = [{"entity": e["label"], "title": _fmt(e["title"], r), "to": e["to"].format(**r), "status": r.get("status")} for r in rows]
	s.results.extend(hits)
	return {"entity": e["label"], "rows": hits}


def my_tasks(s: Session) -> dict:
	rows = s.su.select("tasks", {"select": "id,title,due_date,status", "assignee_id": f"eq.{s.su.user_id}",
		"status": "in.(open,in_progress)", "order": "due_date.asc.nullslast", "limit": "20"})
	hits = [{"entity": "Việc của tôi", "title": r["title"], "to": "/inbox", "status": r["status"], "due_date": r.get("due_date")} for r in rows]
	s.results.extend(hits)
	return {"tasks": hits}


def navigate(s: Session, path: str) -> dict:
	allowed = {p["path"]: p for p in s.pages}
	base = path.split("?")[0]
	if base not in allowed and not any(base.startswith(p.rstrip("/") + "/") for p in allowed if p != "/"):
		return {"error": f"Trang {path} không có trong menu bạn được dùng."}
	label = allowed.get(base, {}).get("label") or path
	s.actions.append({"type": "navigate", "path": path, "label": label})
	return {"ok": True, "opening": label}


def draft_task(s: Session, title: str, due_date: str | None = None, description: str | None = None) -> dict:
	title = (title or "").strip()[:200]
	if not title:
		return {"error": "Việc cần có tiêu đề."}
	if due_date:
		try:
			datetime.strptime(due_date, "%Y-%m-%d")
		except ValueError:
			return {"error": "Ngày hạn phải dạng YYYY-MM-DD."}
	values = {"title": title, "due_date": due_date, "description": description, "assignee_id": s.su.user_id}
	s.actions.append({"type": "confirm", "kind": "create_task", "id": uuid.uuid4().hex[:8], "values": values,
		"summary": f"Tạo việc \"{title}\"" + (f", hạn {datetime.strptime(due_date, '%Y-%m-%d').strftime('%d/%m/%Y')}" if due_date else "")})
	return {"ok": True, "pending_confirmation": True}


TOOLS = {"search": search, "list_recent": list_recent, "my_tasks": my_tasks, "navigate": navigate, "draft_task": draft_task}

ENTITY_ENUM = list(ENTITIES)
CLAUDE_TOOLS = [
	{"name": "search", "description": "Tìm chứng từ / danh mục theo mã hoặc tên trong web ALDA (theo quyền người dùng).",
		"input_schema": {"type": "object", "additionalProperties": False, "required": ["query"], "properties": {
			"query": {"type": "string"}, "entity": {"type": "string", "enum": ENTITY_ENUM}}}},
	{"name": "list_recent", "description": "Danh sách bản ghi mới nhất của một loại, có thể lọc trạng thái.",
		"input_schema": {"type": "object", "additionalProperties": False, "required": ["entity"], "properties": {
			"entity": {"type": "string", "enum": ENTITY_ENUM}, "status": {"type": "string"}, "limit": {"type": "integer"}}}},
	{"name": "my_tasks", "description": "Việc đang mở được giao cho người dùng.", "input_schema": {"type": "object", "additionalProperties": False, "properties": {}}},
	{"name": "navigate", "description": "Mở một trang của web (chỉ trang trong danh sách được cung cấp).",
		"input_schema": {"type": "object", "additionalProperties": False, "required": ["path"], "properties": {"path": {"type": "string"}}}},
	{"name": "draft_task", "description": "Soạn một việc nhắc cho chính người dùng. Chỉ được tạo sau khi người dùng bấm Xác nhận.",
		"input_schema": {"type": "object", "additionalProperties": False, "required": ["title"], "properties": {
			"title": {"type": "string"}, "due_date": {"type": "string", "description": "YYYY-MM-DD"}, "description": {"type": "string"}}}},
]


# ───────────── chế độ quy tắc (không AI) ─────────────
def _parse_date(text: str) -> str | None:
	t = _fold(text)
	today = date.today()
	if "ngay mai" in t:
		return (today + timedelta(days=1)).isoformat()
	if "hom nay" in t:
		return today.isoformat()
	m = re.search(r"(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?", text)
	if m:
		d, mo, y = int(m.group(1)), int(m.group(2)), m.group(3)
		y = int(y) + (2000 if y and len(y) == 2 else 0) if y else today.year
		try:
			return date(y, mo, d).isoformat()
		except ValueError:
			return None
	return None


def _best_page(pages: list[dict], text: str) -> dict | None:
	t = _fold(text)
	best, score = None, 0
	for p in pages:
		lab = _fold(p["label"])
		words = [w for w in re.split(r"\W+", lab) if len(w) > 1]
		if lab and lab in t:
			sc = 100 + len(lab)
		else:
			sc = sum(1 for w in words if re.search(rf"\b{re.escape(w)}\b", t)) * 10
			sc = sc if words and sc >= 10 * max(1, len(words) // 2) else 0
		if sc > score:
			best, score = p, sc
	return best


HELP = ("Tôi làm được: \"mở tồn kho\", \"tìm VT-001\" hoặc \"tìm PR-2026\", \"PR mới nhất\", \"việc của tôi\", "
	"\"nhắc tôi gọi nhà cung cấp ngày mai\". Thao tác ghi luôn chờ bạn bấm Xác nhận.")

LIST_WORDS = {"pr": ["pr", "yeu cau mua"], "sales_order": ["don ban"], "project": ["du an", "ma don"], "qc": ["phieu qc", "kiem tra"],
	"ncr": ["ncr"], "work_order": ["lenh san xuat", "lenh sx"], "stock_doc": ["phieu kho", "phieu nhap", "phieu xuat"]}


TASK_CMD = re.compile(r"^\s*(nhắc tôi|nhac toi|tạo việc|tao viec|ghi việc|ghi viec|thêm việc|them viec)\s*:?\s*", re.I)
SEARCH_CMD = re.compile(r"^\s*(tìm kiếm|tim kiem|tìm|tim|tra cứu|tra cuu|tra|search|find)\s*:?\s*", re.I)
DATE_WORDS = re.compile(r"(ngày mai|ngay mai|hôm nay|hom nay|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)", re.I)


def rule_reply(s: Session, message: str) -> str:
	raw = message.strip()
	t = _fold(raw)
	if not t or t in ("help", "?") or "giup" in t or "lam duoc gi" in t:
		return HELP
	m = TASK_CMD.match(raw)
	if m:
		due = _parse_date(raw)
		title = DATE_WORDS.sub(" ", raw[m.end():])
		title = re.sub(r"\s+(vào|vao|ngày|ngay|lúc|luc)\s*$", "", re.sub(r"\s+", " ", title).strip(), flags=re.I).strip(" ,.")
		r = draft_task(s, title, due)
		return r.get("error") or "Tôi đã soạn việc, bạn bấm Xác nhận để tạo."
	if "viec cua toi" in t or t in ("viec", "viec toi"):
		tasks = my_tasks(s)["tasks"]
		return f"Bạn có {len(tasks)} việc đang mở." if tasks else "Bạn không có việc nào đang mở."
	m = re.match(r"^(mo|vao|di toi|den|xem trang|chuyen sang|open)\s+(.*)$", t)
	if m:
		p = _best_page(s.pages, m.group(2))
		if p:
			navigate(s, p["path"])
			return f"Đang mở {p['label']}."
		return "Không thấy trang đó trong menu bạn được dùng."
	if re.search(r"(moi nhat|gan day|danh sach)", t):
		for ent, words in LIST_WORDS.items():
			if any(w in t for w in words):
				r = list_recent(s, ent)
				return r.get("error") or f"{len(r['rows'])} {ENTITIES[ent]['label']} gần đây."
	m = SEARCH_CMD.match(raw)
	query = raw[m.end():].strip() if m else raw
	if not m:
		p = _best_page(s.pages, raw)
		if p and len(t.split()) <= 4:
			navigate(s, p["path"])
			return f"Đang mở {p['label']}."
	r = search(s, query)
	if r.get("error"):
		return r["error"]
	n = len(r["hits"])
	return f"Tìm thấy {n} kết quả cho \"{query}\"." if n else f"Không tìm thấy \"{query}\" trong phạm vi bạn được xem. {HELP}"


# ───────────── chế độ AI ─────────────
SYSTEM = """Bạn là Trợ lý ALDA trong web nội bộ của xưởng chế tạo thiết bị áp lực ALDA. Trả lời tiếng Việt, ngắn.
Bạn thao tác thay người dùng bằng các tool, theo đúng quyền của họ. Chỉ nói theo dữ liệu tool trả về.
Mở trang bằng navigate (chỉ dùng path trong danh sách trang). Muốn ghi dữ liệu thì dùng draft_task: việc chỉ được tạo
khi người dùng bấm Xác nhận — hãy nói rõ điều đó. Không hứa làm việc mà không có tool."""


def ai_reply(s: Session, message: str, history: list[dict], client: Any) -> str:
	pages = "\n".join(f"- {p['label']} ({p.get('group') or ''}): {p['path']}" for p in s.pages)
	system = [{"type": "text", "text": SYSTEM}, {"type": "text", "text": f"Trang người dùng được dùng:\n{pages}"}]
	msgs = [{"role": h["role"], "content": h["content"]} for h in history[-8:] if h.get("role") in ("user", "assistant") and h.get("content")]
	msgs.append({"role": "user", "content": message})
	for _ in range(6):
		resp = client.messages.create(model=config.MODEL, max_tokens=4000, system=system, tools=CLAUDE_TOOLS, messages=msgs)
		msgs.append({"role": "assistant", "content": resp.content})
		uses = [b for b in resp.content if b.type == "tool_use"]
		if resp.stop_reason != "tool_use" or not uses:
			return "\n".join(b.text for b in resp.content if b.type == "text").strip()
		results = []
		for b in uses:
			fn = TOOLS.get(b.name)
			try:
				out = fn(s, **(b.input or {})) if fn else {"error": f"Không có tool {b.name}"}
			except Exception as e:  # tool lỗi → báo cho model
				out = {"error": str(e)}
			results.append({"type": "tool_result", "tool_use_id": b.id, "content": json.dumps(out, ensure_ascii=False, default=str)[:20000]})
		msgs.append({"role": "user", "content": results})
	return "Dừng vì quá nhiều bước."


def assist(token: str, message: str, pages: list[dict], history: list[dict] | None = None,
		client: Any = None, transport: httpx.BaseTransport | None = None) -> dict:
	su = SupabaseUser(token, transport=transport)
	try:
		s = Session(su, [p for p in pages if isinstance(p, dict) and p.get("path") and p.get("label")])
		use_ai = client is not None or config.ALLOW_EXTERNAL_LLM
		if use_ai:
			if client is None:
				import anthropic
				client = anthropic.Anthropic()
			reply, mode = ai_reply(s, message, history or [], client), "ai"
		else:
			reply, mode = rule_reply(s, message), "rule"
		return {"reply": reply, "actions": s.actions, "results": s.results[:20], "mode": mode}
	finally:
		su.close()
