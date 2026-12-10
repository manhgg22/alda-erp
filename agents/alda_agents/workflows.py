"""Temporal: workflow bền vững cho agent.

- DailySweepWorkflow: chạy lượt quét của các agent (lịch 07:00 giờ VN). Đề xuất "Nghiêm trọng" mới sinh ra
  được giao cho ProposalFollowUpWorkflow theo dõi.
  Sau lượt quét, mỗi agent xử lý hộp việc A2A (việc agent khác giao).
- ProposalFollowUpWorkflow: chờ người duyệt đề xuất trong ERPNext — có thể nhiều ngày, không giữ tiến trình nào
  chạy; sau mỗi khoảng chờ mà vẫn "Chờ duyệt" thì tạo cảnh báo nhắc lại (tối đa N lần). Server khởi động lại
  vẫn tiếp tục đúng chỗ.
"""

from datetime import timedelta

from temporalio import activity, workflow
from temporalio.common import RetryPolicy

with workflow.unsafe.imports_passed_through():
	from . import config

RETRY = RetryPolicy(initial_interval=timedelta(seconds=10), maximum_interval=timedelta(minutes=10), maximum_attempts=8)


# ───────────── activities (chạy trong thread pool của worker) ─────────────
@activity.defn
def sweep_activity(agent_id: str) -> dict:
	from .sweeps import run_sweep

	return run_sweep(agent_id, trace_id=activity.info().workflow_id)


@activity.defn
def inbox_activity(agent_id: str) -> dict:
	"""A2A: xử lý việc agent khác giao (không dùng AI trừ khi ALDA đã cho phép)."""
	from .a2a import process_inbox

	runner = None
	if config.ALLOW_EXTERNAL_LLM:
		from .llm import AgentRunner
		runner = AgentRunner(agent_id)
	return process_inbox(agent_id, runner=runner)


@activity.defn
def action_status_activity(agent_id: str, action: str) -> str:
	from .erp import Gateway

	gw = Gateway(agent_id)
	try:
		r = gw._http.get(f"/api/resource/Agent Action/{action}")
		r.raise_for_status()
		return r.json()["data"]["status"]
	finally:
		gw.close()


@activity.defn
def remind_activity(agent_id: str, action: str, summary: str, n: int) -> str:
	from .erp import Gateway

	gw = Gateway(agent_id)
	try:
		r = gw.call("propose_action", action_type="Cảnh báo", severity="Nghiêm trọng",
			summary=f"Nhắc lần {n}: đề xuất {action} vẫn chờ duyệt — {summary}"[:140],
			details=f"Đề xuất {action} chưa được xử lý. Mở Agent Action {action} để duyệt hoặc từ chối.",
			reference_doctype="Agent Action", reference_name=action, dedupe_key=f"{agent_id}:remind-{action}-{n}",
			trace_id=activity.info().workflow_id, model="temporal")
		return r["name"]
	finally:
		gw.close()


# ───────────── workflows ─────────────
@workflow.defn
class ProposalFollowUpWorkflow:
	@workflow.run
	async def run(self, agent_id: str, action: str, summary: str, wait_hours: int = 24, max_reminders: int = 3) -> str:
		for n in range(1, max_reminders + 1):
			await workflow.sleep(timedelta(hours=wait_hours))
			status = await workflow.execute_activity(action_status_activity, args=[agent_id, action],
				start_to_close_timeout=timedelta(minutes=2), retry_policy=RETRY)
			if status != "Chờ duyệt":
				return f"{action}: {status}"
			await workflow.execute_activity(remind_activity, args=[agent_id, action, summary, n],
				start_to_close_timeout=timedelta(minutes=2), retry_policy=RETRY)
		return f"{action}: vẫn chờ duyệt sau {max_reminders} lần nhắc"


@workflow.defn
class DailySweepWorkflow:
	@workflow.run
	async def run(self, agents: list[str] | None = None) -> list[dict]:
		out = []
		for agent in agents or list(config.AGENTS):
			res = await workflow.execute_activity(sweep_activity, agent, start_to_close_timeout=timedelta(minutes=15),
				retry_policy=RETRY)
			out.append(res)
			for p in res["created"]:
				if p["severity"] == "Nghiêm trọng":
					await workflow.start_child_workflow(
						ProposalFollowUpWorkflow.run, args=[agent, p["name"], p["summary"]],
						id=f"followup-{p['name']}", parent_close_policy=workflow.ParentClosePolicy.ABANDON)
		# A2A: sau khi quét (có thể đã giao việc cho nhau), mỗi agent xử lý hộp việc của mình
		for agent in agents or list(config.AGENTS):
			res = await workflow.execute_activity(inbox_activity, agent, start_to_close_timeout=timedelta(minutes=15),
				retry_policy=RETRY)
			out.append({"agent": agent, "created": [], "duplicates": 0, "errors": res["errors"], "inbox": res["processed"]})
		return out
