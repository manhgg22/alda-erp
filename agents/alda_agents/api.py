"""HTTP API nội bộ của dịch vụ agents (chỉ nghe 127.0.0.1).

    .venv/Scripts/python -m uvicorn alda_agents.api:app --host 127.0.0.1 --port 8098
"""

from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from . import config, graph
from .erp import GatewayError
from .llm import ExternalLLMDisabled

app = FastAPI(title="ALDA Agents", version="0.1")
# Chỉ web ALDA (localhost:5173) được gọi /assist từ trình duyệt.
app.add_middleware(CORSMiddleware, allow_origins=config.WEB_ORIGINS, allow_methods=["GET", "POST"],
	allow_headers=["authorization", "content-type"])


class Ask(BaseModel):
	question: str
	agent: str | None = None


@app.get("/health")
def health():
	return {"ok": True, "erp": config.ERP_URL, "external_llm": config.ALLOW_EXTERNAL_LLM, "agents": config.AGENTS}


@app.post("/sweep/{agent}")
def sweep(agent: str):
	if agent not in config.AGENTS:
		raise HTTPException(404, "agent không tồn tại")
	return graph.sweep(agent)


@app.post("/ask")
def ask(body: Ask):
	try:
		return graph.ask(body.question, body.agent)
	except ExternalLLMDisabled as e:
		raise HTTPException(409, str(e))
	except GatewayError as e:
		raise HTTPException(502, str(e))


@app.post("/knowledge/reindex")
def reindex():
	from .erp import Gateway
	from .knowledge import Knowledge

	return Knowledge().reindex(Gateway("document-agent"))


@app.get("/knowledge/search")
def search(q: str, limit: int = 5):
	from .knowledge import Knowledge

	return Knowledge().search(q, limit)


class Assist(BaseModel):
	message: str
	pages: list[dict] = []
	history: list[dict] = []


@app.post("/assist")
def assist(body: Assist, authorization: str = Header(default="")):
	"""Trợ lý ALDA trên web: chạy bằng phiên Supabase của người dùng (Authorization: Bearer <access_token>)."""
	from .assistant import AuthError, assist as run

	token = authorization[7:] if authorization.startswith("Bearer ") else ""
	try:
		return run(token, body.message[:2000], body.pages[:200], body.history[-10:])
	except AuthError as e:
		raise HTTPException(401, str(e))
