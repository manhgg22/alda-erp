"""Cấu hình từ biến môi trường (agents/.env, agents/.env.agents)."""

import os
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")
load_dotenv(ROOT / ".env.agents")

ERP_URL = os.getenv("ERP_URL", "http://127.0.0.1:8080").rstrip("/")
ERP_SITE = os.getenv("ERP_SITE", "frontend")  # Host header cho nginx của frappe_docker
AGENT_DB_URL = os.getenv("AGENT_DB_URL", "postgresql://alda_agents:alda_agents_dev@127.0.0.1:54340/alda_agents")
TEMPORAL_ADDRESS = os.getenv("TEMPORAL_ADDRESS", "127.0.0.1:7233")
TEMPORAL_QUEUE = os.getenv("TEMPORAL_QUEUE", "alda-agents")

# Gửi dữ liệu ERP ra dịch vụ AI bên ngoài (Anthropic) cần ALDA đồng ý → mặc định TẮT.
ALLOW_EXTERNAL_LLM = os.getenv("ALDA_ALLOW_EXTERNAL_LLM", "0") == "1"
MODEL = os.getenv("ALDA_AGENT_MODEL", "claude-opus-5-5")
EMBED_MODEL = os.getenv("ALDA_EMBED_MODEL", "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2")
EMBED_DIM = int(os.getenv("ALDA_EMBED_DIM", "384"))
FASTEMBED_CACHE = os.getenv("FASTEMBED_CACHE_PATH", str(ROOT / ".venv" / "fastembed"))

# Trợ lý trên web ALDA: xác thực bằng phiên Supabase của người dùng (lấy mặc định từ frontend/.env.local).
_FE_ENV = ROOT.parent / "frontend" / ".env.local"
if _FE_ENV.exists():
	from dotenv import dotenv_values

	_fe = dotenv_values(_FE_ENV)
else:
	_fe = {}
SUPABASE_URL = (os.getenv("SUPABASE_URL") or _fe.get("VITE_SUPABASE_URL") or "http://127.0.0.1:54321").rstrip("/")
SUPABASE_ANON_KEY = os.getenv("SUPABASE_ANON_KEY") or _fe.get("VITE_SUPABASE_ANON_KEY") or ""
WEB_ORIGINS = [o.strip() for o in os.getenv("ALDA_WEB_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",") if o.strip()]

AGENTS = ("material-agent", "document-agent", "welding-agent", "engineering-agent")


def agent_token(agent_id: str) -> str:
	key = "ERP_KEY_" + agent_id.upper().replace("-", "_")
	tok = os.getenv(key)
	if not tok:
		raise RuntimeError(f"Thiếu {key} trong agents/.env.agents — cấp khoá bằng bench execute alda_cim.setup.issue_agent_keys (xem agents/README.md).")
	return tok
