"""Kho tri thức cho agent: Knowledge Document (ERPNext, phạm vi Nội bộ) → chia đoạn → pgvector + full-text.

- Nguồn sự thật vẫn là ERPNext; bảng ở đây chỉ là chỉ mục tìm kiếm, dựng lại được bất cứ lúc nào.
- Tài liệu "Hạn chế" (VD tiêu chuẩn có bản quyền) không bao giờ được gateway trả về nên không vào chỉ mục.
- Embedding chạy CỤC BỘ (fastembed, mô hình đa ngôn ngữ) — không gửi nội dung ra ngoài.
  Nếu chưa tải được mô hình, tìm kiếm tự lùi về full-text của Postgres.
"""

import hashlib
import html
import logging
import re

import psycopg
from pgvector.psycopg import register_vector

from . import config

log = logging.getLogger("alda_agents.knowledge")

SCHEMA = f"""
create extension if not exists vector;
create table if not exists kb_chunk (
  doc_name text not null,
  chunk_no int not null,
  title text not null,
  category text,
  standard_ref text,
  content text not null,
  content_hash text not null,
  embedding vector({config.EMBED_DIM}),
  tsv tsvector generated always as (to_tsvector('simple', title || ' ' || content)) stored,
  indexed_at timestamptz not null default now(),
  primary key (doc_name, chunk_no)
);
create index if not exists kb_chunk_tsv on kb_chunk using gin (tsv);
create index if not exists kb_chunk_vec on kb_chunk using hnsw (embedding vector_cosine_ops);
"""


def _clean(text: str) -> str:
	text = re.sub(r"<[^>]+>", " ", text or "")
	return re.sub(r"\s+", " ", html.unescape(text)).strip()


def chunk(text: str, size: int = 900, overlap: int = 150) -> list[str]:
	text = _clean(text)
	if len(text) <= size:
		return [text] if text else []
	out, i = [], 0
	while i < len(text):
		end = min(len(text), i + size)
		cut = text.rfind(". ", i + size // 2, end)
		end = cut + 1 if cut > 0 and end < len(text) else end
		out.append(text[i:end].strip())
		if end >= len(text):
			break
		i = max(end - overlap, i + 1)
	return out


class Knowledge:
	def __init__(self, dsn: str = config.AGENT_DB_URL):
		self.conn = psycopg.connect(dsn, autocommit=True)
		self.conn.execute(SCHEMA)
		register_vector(self.conn)
		self._embedder = None
		self._embed_failed = False

	def _embed(self, texts: list[str]):
		if self._embed_failed:
			return None
		if self._embedder is None:
			try:
				from fastembed import TextEmbedding
				self._embedder = TextEmbedding(config.EMBED_MODEL, cache_dir=config.FASTEMBED_CACHE)
			except Exception as e:
				log.warning("Không tải được mô hình embedding (%s) — dùng full-text", e)
				self._embed_failed = True
				return None
		return list(self._embedder.embed(texts))

	def reindex(self, gateway) -> dict:
		docs = gateway.call("list_knowledge") or []
		seen, written = set(), 0
		for d in docs:
			parts = chunk(d["content"])
			hashes = [hashlib.sha1(p.encode()).hexdigest() for p in parts]
			old = dict(self.conn.execute("select chunk_no, content_hash from kb_chunk where doc_name=%s", (d["name"],)).fetchall())
			seen.add(d["name"])
			if [old.get(i) for i in range(len(parts))] == hashes and len(old) == len(parts):
				continue
			vecs = self._embed(parts) or [None] * len(parts)
			self.conn.execute("delete from kb_chunk where doc_name=%s", (d["name"],))
			for i, (p, h, v) in enumerate(zip(parts, hashes, vecs)):
				self.conn.execute(
					"insert into kb_chunk (doc_name, chunk_no, title, category, standard_ref, content, content_hash, embedding)"
					" values (%s,%s,%s,%s,%s,%s,%s,%s)",
					(d["name"], i, d["title"], d.get("category"), d.get("standard_ref"), p, h, v))
				written += 1
		# tài liệu đã xoá hoặc chuyển sang "Hạn chế" → gỡ khỏi chỉ mục
		removed = self.conn.execute("delete from kb_chunk where not (doc_name = any(%s))", (list(seen),)).rowcount
		return {"documents": len(docs), "chunks_written": written, "chunks_removed": removed}

	def search(self, query: str, limit: int = 5) -> list[dict]:
		vec = self._embed([query])
		cols = "doc_name, title, standard_ref, content"
		if vec is not None:
			rows = self.conn.execute(
				f"""with v as (select {cols}, 1 - (embedding <=> %(q)s) as score from kb_chunk
				      where embedding is not null order by embedding <=> %(q)s limit %(k)s * 3),
				    t as (select {cols}, ts_rank(tsv, plainto_tsquery('simple', %(t)s)) as score from kb_chunk
				      where tsv @@ plainto_tsquery('simple', %(t)s) limit %(k)s * 3)
				   select doc_name, title, standard_ref, content, max(score) as score
				   from (select * from v union all select doc_name, title, standard_ref, content, score + 0.5 from t) u
				   group by doc_name, title, standard_ref, content order by score desc limit %(k)s""",
				{"q": vec[0], "t": query, "k": limit}).fetchall()
		else:
			rows = self.conn.execute(
				f"select {cols}, ts_rank(tsv, plainto_tsquery('simple', %(t)s)) s from kb_chunk "
				"where tsv @@ plainto_tsquery('simple', %(t)s) order by s desc limit %(k)s", {"t": query, "k": limit}).fetchall()
		return [{"source": r[0], "title": r[1], "standard_ref": r[2], "excerpt": r[3], "score": round(float(r[4]), 3)} for r in rows]
