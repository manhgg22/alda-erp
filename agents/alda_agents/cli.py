"""Dòng lệnh:
    python -m alda_agents.cli sweep [material-agent|...|all]
    python -m alda_agents.cli ask "Đơn DA-2026-0001 còn thiếu hồ sơ gì?" [--agent document-agent]
    python -m alda_agents.cli reindex
    python -m alda_agents.cli search "thử áp thuỷ lực"
    python -m alda_agents.cli build-agent "Tạo agent theo dõi hồ sơ vật liệu..." [--dry-run]
    python -m alda_agents.cli inbox [material-agent|...|all]        # A2A: xử lý việc agent khác giao
    python -m alda_agents.cli trace Batch EXAMPLE-HEAT [--depth 3] [--mermaid]
    python -m alda_agents.cli heat 77812                             # truy hồi theo Heat No.
"""

import argparse
import json
import logging

import sys

from . import config, graph


def main():
	sys.stdout.reconfigure(encoding="utf-8")
	logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
	logging.getLogger("httpx").setLevel(logging.WARNING)
	p = argparse.ArgumentParser(prog="alda_agents")
	sub = p.add_subparsers(dest="cmd", required=True)
	s = sub.add_parser("sweep"); s.add_argument("agent", nargs="?", default="all")
	a = sub.add_parser("ask"); a.add_argument("question"); a.add_argument("--agent")
	sub.add_parser("reindex")
	q = sub.add_parser("search"); q.add_argument("query"); q.add_argument("--limit", type=int, default=5)
	b = sub.add_parser("build-agent"); b.add_argument("description"); b.add_argument("--dry-run", action="store_true")
	i = sub.add_parser("inbox"); i.add_argument("agent", nargs="?", default="all")
	t = sub.add_parser("trace"); t.add_argument("doctype"); t.add_argument("name"); t.add_argument("--depth", type=int, default=2)
	t.add_argument("--mermaid", action="store_true"); t.add_argument("--agent", default="material-agent")
	h = sub.add_parser("heat"); h.add_argument("heat_no"); h.add_argument("--agent", default="material-agent")
	args = p.parse_args()

	if args.cmd == "sweep":
		for ag in (config.AGENTS if args.agent == "all" else [args.agent]):
			r = graph.sweep(ag)
			print(f"\n== {ag}: {len(r['created'])} đề xuất mới, {r['duplicates']} đã có, lỗi: {r['errors'] or 'không'}")
			for c in r["created"]:
				print(f"  [{c['severity']}] {c['name']}: {c['summary']}")
	elif args.cmd == "ask":
		r = graph.ask(args.question, args.agent)
		print(r["answer"])
		print(f"\n(agent={r['agent']} trace={r['trace_id']} tools={[c['tool'] for c in r['tool_calls']]} usage={r['usage']})")
	elif args.cmd == "reindex":
		from .erp import Gateway
		from .knowledge import Knowledge
		print(Knowledge().reindex(Gateway("document-agent")))
	elif args.cmd == "search":
		from .knowledge import Knowledge
		print(json.dumps(Knowledge().search(args.query, args.limit), ensure_ascii=False, indent=1))
	elif args.cmd == "build-agent":
		import os

		from .builder import AgentBuilder
		from .erp import Gateway
		token = os.getenv("ERP_ADMIN_KEY")
		if not token:
			sys.exit("Thiếu ERP_ADMIN_KEY (khoá API của một người có quyền dựng agent) trong agents/.env.")
		builder = AgentBuilder(Gateway("admin", token=token))
		if args.dry_run:
			r = builder.draft(args.description)
			print(json.dumps(r["spec"], ensure_ascii=False, indent=1))
			if r["warnings"]:
				print("\nCảnh báo:", *r["warnings"], sep="\n - ")
		else:
			r = builder.create(args.description)
			print(json.dumps(r, ensure_ascii=False, indent=1))
			print("\n" + r["note"])

	elif args.cmd == "inbox":
		from .a2a import process_inbox
		for ag in (config.AGENTS if args.agent == "all" else [args.agent]):
			runner = None
			if config.ALLOW_EXTERNAL_LLM:
				from .llm import AgentRunner
				runner = AgentRunner(ag)
			r = process_inbox(ag, runner=runner)
			print(f"== {ag}: {len(r['processed'])} việc, lỗi: {r['errors'] or 'không'}")
			for x in r["processed"]:
				print(f"  {x['task']}: {x['status']}")
	elif args.cmd in ("trace", "heat"):
		from .erp import Gateway
		gw = Gateway(args.agent)
		if args.cmd == "heat":
			print(json.dumps(gw.call("heat_impact", heat_no=args.heat_no), ensure_ascii=False, indent=1, default=str))
		else:
			r = gw.call("trace_graph", doctype=args.doctype, name=args.name, depth=args.depth, fmt="mermaid" if args.mermaid else "json")
			print(r["mermaid"] if args.mermaid else json.dumps(r, ensure_ascii=False, indent=1, default=str))


if __name__ == "__main__":
	main()
