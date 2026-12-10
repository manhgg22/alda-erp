"""Client Agent Gateway: mỗi agent gọi ERPNext bằng token API của CHÍNH nó (role ALDA Agent)."""

import json
from typing import Any

import httpx

from . import config


class GatewayError(Exception):
	def __init__(self, message: str, status: int | None = None, exc_type: str | None = None):
		super().__init__(message)
		self.status, self.exc_type = status, exc_type


def _server_message(body: dict) -> str:
	msgs = body.get("_server_messages")
	if msgs:
		try:
			return " ".join(json.loads(m).get("message", "") for m in json.loads(msgs))
		except (ValueError, TypeError):
			pass
	return body.get("exception") or body.get("exc_type") or "lỗi không rõ"


class Gateway:
	"""Gọi alda_cim.agent_gateway.<tool> qua REST."""

	def __init__(self, agent_id: str, transport: httpx.BaseTransport | None = None, token: str | None = None):
		self.agent_id = agent_id
		self._http = httpx.Client(
			base_url=config.ERP_URL,
			headers={"Authorization": f"token {token or config.agent_token(agent_id)}", "Host": config.ERP_SITE,
				"Accept": "application/json"},
			timeout=60,
			transport=transport,
		)

	def call(self, tool: str, **kwargs: Any) -> Any:
		data = {k: (json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else v)
			for k, v in kwargs.items() if v is not None}
		r = self._http.post(f"/api/method/alda_cim.agent_gateway.{tool}", data=data)
		try:
			body = r.json()
		except ValueError:
			raise GatewayError(f"ERPNext trả về không phải JSON ({r.status_code})", r.status_code)
		if r.status_code >= 400:
			raise GatewayError(_server_message(body), r.status_code, body.get("exc_type"))
		return body.get("message")

	def close(self):
		self._http.close()
