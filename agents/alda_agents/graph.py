"""Điều phối (LangGraph): định tuyến yêu cầu tới agent chuyên trách → chạy quét hoặc hội thoại.

    START → route ─┬─ sweep  → END      (quét định kỳ, không cần LLM)
                   └─ answer → END      (hỏi đáp / giao việc bằng ngôn ngữ tự nhiên, Claude + tool)
"""

import re
from typing import Any, TypedDict

from langgraph.graph import END, START, StateGraph

from . import config
from .telemetry import current_trace_id, tracer


class State(TypedDict, total=False):
	mode: str            # "sweep" | "ask"
	question: str
	agent: str
	result: dict[str, Any]


ROUTES = [
	("welding-agent", r"\b(hàn|thợ hàn|wps|pqr|wpq|mối hàn|nde|rt|ut)\b"),
	("material-agent", r"\b(vật tư|thép|heat|mtc|chứng chỉ vật liệu|co/cq|lô)\b"),
	("engineering-agent", r"\b(bản vẽ|bom|itp|kỹ thuật|rev)\b"),
	("document-agent", r"\b(hồ sơ|mdr|giao hàng|bàn giao|tiến độ|mốc|đơn)\b"),
]


def route(state: State) -> State:
	if state.get("agent"):
		return {}
	q = (state.get("question") or "").lower()
	for agent, pat in ROUTES:
		if re.search(pat, q):
			return {"agent": agent}
	return {"agent": "document-agent"}


def sweep_node(state: State) -> State:
	from .sweeps import run_sweep

	with tracer.start_as_current_span("sweep", attributes={"agent": state["agent"]}):
		return {"result": run_sweep(state["agent"], trace_id=current_trace_id() or None)}


def answer_node(state: State) -> State:
	from .knowledge import Knowledge
	from .llm import AgentRunner

	with tracer.start_as_current_span("ask", attributes={"agent": state["agent"]}):
		try:
			kb = Knowledge()
		except Exception:
			kb = None  # chưa bật agent-db → tool search_knowledge dùng tìm từ khoá của gateway
		return {"result": AgentRunner(state["agent"], knowledge=kb).run(state["question"])}


def build():
	g = StateGraph(State)
	g.add_node("route", route)
	g.add_node("sweep", sweep_node)
	g.add_node("answer", answer_node)
	g.add_edge(START, "route")
	g.add_conditional_edges("route", lambda s: "sweep" if s.get("mode") == "sweep" else "answer", ["sweep", "answer"])
	g.add_edge("sweep", END)
	g.add_edge("answer", END)
	return g.compile()


GRAPH = build()


def ask(question: str, agent: str | None = None) -> dict:
	return GRAPH.invoke({"mode": "ask", "question": question, **({"agent": agent} if agent else {})})["result"]


def sweep(agent: str) -> dict:
	assert agent in config.AGENTS, agent
	return GRAPH.invoke({"mode": "sweep", "agent": agent})["result"]
