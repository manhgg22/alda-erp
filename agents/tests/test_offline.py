"""Kiểm thử offline: không gọi ERPNext thật, không gọi Claude thật.

    .venv/Scripts/python -m pytest -q tests
"""

import json
import os
from datetime import date, timedelta
from types import SimpleNamespace

import httpx
import pytest

os.environ.setdefault("ERP_KEY_DOCUMENT_AGENT", "k:s")
os.environ.setdefault("ERP_KEY_MATERIAL_AGENT", "k:s")

from alda_agents import sweeps  # noqa: E402
from alda_agents.erp import Gateway, GatewayError  # noqa: E402
from alda_agents.knowledge import chunk  # noqa: E402
from alda_agents.llm import AgentRunner, ExternalLLMDisabled  # noqa: E402
from alda_agents.tools import TOOL_SPECS, claude_tools  # noqa: E402


class FakeGateway:
	def __init__(self, agent_id, answers):
		self.agent_id, self.answers, self.calls = agent_id, answers, []
		self.proposed = {}

	def call(self, tool, **kw):
		self.calls.append((tool, kw))
		if tool == "propose_action":
			k = kw["dedupe_key"]
			if k in self.proposed:
				return {"name": self.proposed[k], "duplicate": True}
			self.proposed[k] = f"AGA-{len(self.proposed) + 1}"
			return {"name": self.proposed[k], "duplicate": False}
		v = self.answers[tool]
		return v(**kw) if callable(v) else v

	def close(self):
		pass


# ───────────── Gateway client ─────────────
def test_gateway_reports_server_message():
	def handler(req):
		assert req.headers["Authorization"] == "token k:s"
		assert req.url.path == "/api/method/alda_cim.agent_gateway.check_welder"
		msg = json.dumps([json.dumps({"message": "Agent material-agent không được phép dùng tool check_welder."})])
		return httpx.Response(403, json={"exc_type": "PermissionError", "_server_messages": msg})

	gw = Gateway("material-agent", transport=httpx.MockTransport(handler))
	with pytest.raises(GatewayError) as e:
		gw.call("check_welder", welder="x")
	assert e.value.status == 403 and "không được phép" in str(e.value)


def test_gateway_serializes_dict_payload():
	seen = {}

	def handler(req):
		seen.update(dict(httpx.QueryParams(req.content.decode())))
		return httpx.Response(200, json={"message": {"name": "AGA-1", "duplicate": False}})

	gw = Gateway("document-agent", transport=httpx.MockTransport(handler))
	gw.call("propose_action", action_type="Đề xuất", summary="s", details="d", payload={"a": "ổ"}, project=None)
	assert json.loads(seen["payload"]) == {"a": "ổ"} and "project" not in seen


# ───────────── Sweeps ─────────────
def test_document_sweep_severity_and_dedupe():
	soon = (date.today() + timedelta(days=5)).isoformat()
	late = (date.today() - timedelta(days=2)).isoformat()
	gw = FakeGateway("document-agent", {
		"list_active_orders": [{"name": "DA-2026-0001", "expected_end_date": soon},
			{"name": "DA-2026-0002", "expected_end_date": late}, {"name": "DA-2026-0003", "expected_end_date": None}],
		"dossier_gaps": lambda project: {"completeness": 50, "missing": [] if project == "DA-2026-0003" else ["Biên bản thử áp"]},
	})
	r1 = sweeps.run_sweep("document-agent", gw)
	assert [c["severity"] for c in r1["created"]] == ["Nghiêm trọng", "Nghiêm trọng"]
	assert "quá hạn giao 2 ngày" in r1["created"][1]["summary"]
	r2 = sweeps.run_sweep("document-agent", gw)
	assert r2["created"] == [] and r2["duplicates"] == 2


def test_material_sweep_flags_batches_and_old_mtc():
	gw = FakeGateway("material-agent", {
		"mtc_gaps": {"batches_without_accepted_mtc": [{"item": "THEP", "batch": "B1", "heat_no": "77812", "qty": 3,
			"supplier": "NCC", "pending_mtc": None}],
			"mtc_waiting_qc": [{"name": "MTC-1", "item_code": "THEP", "heat_no": "1", "waiting_days": 1},
				{"name": "MTC-2", "item_code": "THEP", "heat_no": "2", "waiting_days": 4}]},
		"list_active_orders": [{"name": "DA-2026-0001"}],
		"work_order_readiness": [{"work_order": "WO-1", "issues": ["vật tư THEP: không có lô tồn kho nào có MTC được chấp nhận"]}],
	})
	r = sweeps.run_sweep("material-agent", gw)
	s = [c["summary"] for c in r["created"]]
	assert len(s) == 3 and "77812" in s[0] and "MTC-2" in s[1] and "WO-1" in s[2]


# ───────────── Vòng lặp Claude (client giả) ─────────────
def _block(**kw):
	return SimpleNamespace(**kw)


class FakeMessages:
	def __init__(self):
		self.requests = []
		self.replies = [
			SimpleNamespace(stop_reason="tool_use", usage=SimpleNamespace(input_tokens=10, output_tokens=5, cache_read_input_tokens=0),
				content=[_block(type="text", text="Kiểm tra..."), _block(type="tool_use", id="t1", name="dossier_gaps",
					input={"project": "DA-2026-0001"}),
					_block(type="tool_use", id="t2", name="propose_action",
					input={"action_type": "Cập nhật hồ sơ", "summary": "Thiếu biên bản thử áp", "details": "QI chưa có"})]),
			SimpleNamespace(stop_reason="end_turn", usage=SimpleNamespace(input_tokens=20, output_tokens=7, cache_read_input_tokens=15),
				content=[_block(type="text", text="DA-2026-0001 còn thiếu biên bản thử áp. Đã tạo đề xuất AGA-1.")]),
		]

	def create(self, **kw):
		self.requests.append(kw)
		return self.replies.pop(0)


def test_agent_loop_dispatches_tools_and_tags_proposals():
	gw = FakeGateway("document-agent", {
		"whoami": {"agent": {"title": "Agent Hồ sơ", "description": "hồ sơ", "allowed_tools": "dossier_gaps\npropose_action\nmtc_gaps_typo"}},
		"dossier_gaps": {"completeness": 80, "missing": ["Biên bản thử áp"]},
	})
	client = SimpleNamespace(beta=SimpleNamespace(messages=FakeMessages()))
	r = AgentRunner("document-agent", gateway=gw, client=client).run("DA-2026-0001 thiếu gì?")
	req = client.beta.messages.requests[0]
	assert [t["name"] for t in req["tools"]] == ["dossier_gaps", "propose_action"]  # chỉ tool được cấp, thứ tự cố định
	assert req["model"] == "claude-opus-5-5" and req["fallbacks"] == "default" and req["cache_control"] == {"type": "ephemeral"}
	prop = [kw for t, kw in gw.calls if t == "propose_action"][0]
	assert prop["trace_id"] == r["trace_id"] and prop["model"] == "claude-opus-5-5"
	results = client.beta.messages.requests[1]["messages"][2]["content"]
	assert len(results) == 2 and {x["tool_use_id"] for x in results} == {"t1", "t2"}  # một message chứa mọi tool_result
	assert "AGA-1" in r["answer"] and r["usage"]["cache_read_input_tokens"] == 15


def test_external_llm_is_off_by_default(monkeypatch):
	from alda_agents import config
	monkeypatch.setattr(config, "ALLOW_EXTERNAL_LLM", False)
	with pytest.raises(ExternalLLMDisabled):
		AgentRunner("document-agent", gateway=FakeGateway("document-agent", {}))


def test_tool_specs_are_strict_objects():
	for name, spec in TOOL_SPECS.items():
		assert spec["input_schema"]["additionalProperties"] is False, name
	assert claude_tools(["unknown"]) == []


def test_chunking_keeps_all_text():
	text = ("Bước thử áp thuỷ lực theo UG-99. " * 80).strip()
	parts = chunk(text, size=300, overlap=50)
	assert len(parts) > 3 and all(len(p) <= 300 for p in parts)
	assert parts[0].startswith("Bước") and parts[-1].endswith("UG-99.")


# ───────────── Temporal: nhắc duyệt (thời gian tua nhanh) ─────────────
@pytest.mark.asyncio
async def test_followup_reminds_until_reviewed():
	pytest.importorskip("pytest_asyncio")
	from temporalio import activity
	from temporalio.testing import WorkflowEnvironment
	from temporalio.worker import Worker

	from alda_agents.workflows import ProposalFollowUpWorkflow

	statuses = iter(["Chờ duyệt", "Chờ duyệt", "Đã duyệt"])
	reminders = []

	@activity.defn(name="action_status_activity")
	async def fake_status(agent_id: str, action: str) -> str:
		return next(statuses)

	@activity.defn(name="remind_activity")
	async def fake_remind(agent_id: str, action: str, summary: str, n: int) -> str:
		reminders.append(n)
		return f"AGA-R{n}"

	async with await WorkflowEnvironment.start_time_skipping() as env:
		async with Worker(env.client, task_queue="t", workflows=[ProposalFollowUpWorkflow], activities=[fake_status, fake_remind]):
			res = await env.client.execute_workflow(ProposalFollowUpWorkflow.run, args=["document-agent", "AGA-9", "x", 24, 5],
				id="wf-test", task_queue="t")
	assert reminders == [1, 2] and res == "AGA-9: Đã duyệt"


# ───────────── Agent Builder (tạo agent bằng mô tả) ─────────────
from alda_agents.builder import AgentBuilder, validate_spec  # noqa: E402

CATALOG = {
	"tools": [
		{"name": "order_status", "description": "trạng thái đơn"},
		{"name": "mtc_gaps", "description": "thiếu MTC"},
		{"name": "propose_action", "description": "tạo đề xuất chờ duyệt"},
	],
	"actions": ["Cảnh báo", "Tạo NCR nháp"],
	"schedules": ["Không", "Hằng giờ", "Hằng ngày", "Hằng tuần"],
	"default_model": "claude-opus-5-5",
}


def test_validate_spec_drops_unknown_tools_and_actions():
	raw = {"title": "Agent Vật tư", "description": "Theo dõi MTC",
		"allowed_tools": ["mtc_gaps", "delete_everything"], "allowed_actions": ["Tạo NCR nháp", "Xoá đơn"],
		"schedule": "Mỗi phút", "daily_budget_usd": "3"}
	r = validate_spec(raw, CATALOG)
	assert "mtc_gaps" in r["spec"]["allowed_tools"]
	assert "delete_everything" not in r["spec"]["allowed_tools"]
	assert "propose_action" in r["spec"]["allowed_tools"]        # tự thêm vì có action
	assert r["spec"]["allowed_actions"] == ["Tạo NCR nháp"]
	assert r["spec"]["schedule"] == "Không"                       # lịch lạ → mặc định
	assert r["spec"]["daily_budget_usd"] == 3.0
	assert any("delete_everything" in w for w in r["warnings"])
	assert any("Xoá đơn" in w for w in r["warnings"])


class FakeBuilderGateway:
	def __init__(self):
		self.created = None

	def call(self, tool, **kw):
		if tool == "agent_catalog":
			return CATALOG
		if tool == "draft_agent_profile":
			self.created = kw["spec"]
			return {"agent_id": "agent-vat-tu-agent", "enabled": 0,
				"allowed_tools": kw["spec"]["allowed_tools"], "allowed_actions": kw["spec"]["allowed_actions"],
				"rejected_tools": [], "rejected_actions": [], "note": "đã tạo ở trạng thái TẮT"}
		raise AssertionError(tool)


def _msg(text):
	return SimpleNamespace(content=[_block(type="text", text=text)])


class FakeBuilderClient:
	def __init__(self, text):
		self._text = text
		self.messages = SimpleNamespace(create=lambda **kw: _msg(self._text))


def test_builder_drafts_then_creates_disabled_profile():
	gw = FakeBuilderGateway()
	# Claude trả JSON có kèm ```json và một tool bịa
	reply = '```json\n' + json.dumps({
		"title": "Agent Vật tư", "description": "Theo dõi hồ sơ vật liệu đầu vào",
		"instructions": "Chỉ đọc, không phê duyệt.",
		"allowed_tools": ["mtc_gaps", "order_status", "make_coffee"],
		"allowed_actions": ["Tạo NCR nháp"], "schedule": "Hằng ngày", "daily_budget_usd": 2,
	}, ensure_ascii=False) + '\n```'
	b = AgentBuilder(gw, client=FakeBuilderClient(reply))
	out = b.create("Tạo agent theo dõi hồ sơ vật liệu, được đề xuất mở NCR nhưng chờ người duyệt")
	assert out["enabled"] == 0
	assert "make_coffee" not in gw.created["allowed_tools"]
	assert set(gw.created["allowed_tools"]) >= {"mtc_gaps", "order_status", "propose_action"}
	assert gw.created["created_via" if "created_via" in gw.created else "source_request"]  # spec carries source_request
	assert any("make_coffee" in w for w in out["warnings"])


def test_builder_blocked_when_external_llm_off(monkeypatch):
	from alda_agents import config
	monkeypatch.setattr(config, "ALLOW_EXTERNAL_LLM", False)
	with pytest.raises(ExternalLLMDisabled):
		AgentBuilder(FakeBuilderGateway())


# ───────────── A2A ─────────────
def test_document_sweep_delegates_by_missing_category():
	from alda_agents.a2a import delegate_dossier_gaps

	delegated = []

	def delegate(**kw):
		delegated.append(kw)
		return {"name": f"AGT-{len(delegated)}", "duplicate": False}

	gw = FakeGateway("document-agent", {
		"list_active_orders": [{"name": "DA-2026-0009", "expected_end_date": None}],
		"dossier_gaps": {"completeness": 40, "missing": ["Chứng chỉ vật liệu (MTC) (Thiếu MTC cho THEP Heat 1)",
			"Báo cáo NDE (Chưa có chứng từ)", "Giấy hiệu chuẩn đồng hồ áp suất"]},
		"delegate_task": delegate,
	})
	r = sweeps.run_sweep("document-agent", gw=gw)
	assert {d["to_agent"] for d in delegated} == {"material-agent", "welding-agent"}  # hiệu chuẩn: không agent nào nhận
	assert all(d["project"] == "DA-2026-0009" and d["dedupe_key"].startswith("dossier-a2a-DA-2026-0009-") for d in delegated)
	assert len(r["delegated"]) == 2 and not r["errors"]
	# dedupe key ổn định giữa các lần chạy (không dùng hash() ngẫu nhiên theo tiến trình)
	k1 = [d["dedupe_key"] for d in delegated]
	delegated.clear()
	delegate_dossier_gaps(gw, "DA-2026-0009", ["Chứng chỉ vật liệu (MTC) (Thiếu MTC cho THEP Heat 1)"])
	assert delegated[0]["dedupe_key"] in k1


def test_process_inbox_rule_based_completes_tasks():
	from alda_agents.a2a import process_inbox

	completed = []
	gw = FakeGateway("material-agent", {
		"my_tasks": [{"name": "AGT-1", "from_agent": "document-agent", "request": "Rà MTC", "project": "DA-2026-0009",
			"context": {"heat_no": "77812"}}],
		"start_task": {"status": "Đang xử lý"},
		"mtc_gaps": lambda project=None: {"batches_without_accepted_mtc": [], "mtc_waiting_qc": [], "project": project},
		"heat_impact": lambda heat_no: {"summary": f"Heat {heat_no}: 1 lệnh SX"},
		"complete_task": lambda **kw: completed.append(kw) or {"status": kw.get("status", "Hoàn thành")},
	})
	r = process_inbox("material-agent", gw=gw)
	assert r["processed"] == [{"task": "AGT-1", "status": "Hoàn thành"}] and not r["errors"]
	res = completed[0]["result"]
	assert res["mtc_gaps"]["project"] == "DA-2026-0009" and "77812" in res["heat_impact"]["summary"]
	assert [c[0] for c in gw.calls] == ["my_tasks", "start_task", "mtc_gaps", "heat_impact", "complete_task"]


def test_process_inbox_marks_error_when_gateway_refuses():
	from alda_agents.a2a import process_inbox

	completed = []

	def refuse(**kw):
		raise GatewayError("Agent welding-agent không được phép dùng tool welding_status.", 403)

	gw = FakeGateway("welding-agent", {
		"my_tasks": [{"name": "AGT-2", "from_agent": "document-agent", "request": "Rà NDE", "project": "DA-2026-0009"}],
		"start_task": {"status": "Đang xử lý"},
		"welding_status": refuse,
		"complete_task": lambda **kw: completed.append(kw) or {},
	})
	r = process_inbox("welding-agent", gw=gw)
	assert r["processed"] == [{"task": "AGT-2", "status": "Lỗi"}] and "không được phép" in r["errors"][0]
	assert completed[0]["status"] == "Lỗi"


def test_new_tool_specs_registered():
	for name in ("trace_graph", "heat_impact", "delegate_task", "my_tasks", "complete_task"):
		assert name in TOOL_SPECS and TOOL_SPECS[name]["input_schema"]["additionalProperties"] is False


# ───────────── Trợ lý web (FE agent) ─────────────
def _supabase_mock(perms, tables, seen=None):
	def handler(req):
		if seen is not None:
			seen.append(req)
		assert req.headers["Authorization"] == "Bearer user-token"  # luôn dùng phiên của người dùng
		p = req.url.path
		if p == "/auth/v1/user":
			return httpx.Response(200, json={"id": "u1", "email": "kythuat@alda.vn"})
		if p == "/rest/v1/rpc/my_permissions":
			return httpx.Response(200, json=[{"module": m, "action": "view"} for m in perms])
		t = p.rsplit("/", 1)[-1]
		if t in tables:
			return httpx.Response(200, json=tables[t])
		return httpx.Response(403, json={"message": "permission denied"})
	return httpx.MockTransport(handler)


PAGES = [{"label": "Tồn kho", "path": "/warehouse/stock", "group": "Kho"}, {"label": "Định mức BOM", "path": "/engineering/bom", "group": "Kỹ thuật"}]


def test_assistant_navigates_only_to_allowed_pages():
	from alda_agents.assistant import assist

	tr = _supabase_mock(["engineering"], {})
	r = assist("user-token", "mở định mức bom", PAGES, transport=tr)
	assert r["mode"] == "rule" and r["actions"] == [{"type": "navigate", "path": "/engineering/bom", "label": "Định mức BOM"}]
	r = assist("user-token", "mở báo cáo tài chính", PAGES, transport=tr)
	assert r["actions"] == [] and "không thấy" in r["reply"].lower()


def test_assistant_search_respects_permissions():
	from alda_agents.assistant import assist

	seen = []
	tr = _supabase_mock(["materials.items"], {"materials": [{"id": "m1", "code": "VT-1", "name": "Thép tấm SA516"}]}, seen)
	r = assist("user-token", "tìm thép", PAGES, transport=tr)
	assert [h["to"] for h in r["results"]] == ["/materials/m1"]
	queried = {q.url.path.rsplit("/", 1)[-1] for q in seen if q.url.path.startswith("/rest/v1/") and "rpc" not in q.url.path}
	assert queried == {"materials"}  # không chạm bảng của module không có quyền (PR, QC, đơn bán...)


def test_assistant_task_needs_confirmation():
	from alda_agents.assistant import assist

	tr = _supabase_mock([], {})
	r = assist("user-token", "nhắc tôi kiểm tra bản vẽ bình 5m3 ngày mai", PAGES, transport=tr)
	a = r["actions"][0]
	assert a["type"] == "confirm" and a["kind"] == "create_task"
	assert a["values"]["title"] == "kiểm tra bản vẽ bình 5m3" and a["values"]["assignee_id"] == "u1"
	assert a["values"]["due_date"] == (date.today() + timedelta(days=1)).isoformat()


def test_assistant_rejects_bad_session():
	from alda_agents.assistant import AuthError, assist

	tr = httpx.MockTransport(lambda req: httpx.Response(401, json={"msg": "bad jwt"}))
	with pytest.raises(AuthError):
		assist("user-token", "mở tồn kho", PAGES, transport=tr)
