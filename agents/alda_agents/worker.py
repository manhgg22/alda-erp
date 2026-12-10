"""Temporal worker + lịch quét hằng ngày.

    .venv/Scripts/python -m alda_agents.worker            # chạy worker (giữ tiến trình)
    .venv/Scripts/python -m alda_agents.worker --schedule # tạo/cập nhật lịch 07:00 rồi thoát
    .venv/Scripts/python -m alda_agents.worker --once     # chạy DailySweepWorkflow một lần, in kết quả
"""

import asyncio
import uuid
from concurrent.futures import ThreadPoolExecutor

from temporalio.client import (Client, Schedule, ScheduleActionStartWorkflow, ScheduleAlreadyRunningError,
	ScheduleSpec, ScheduleUpdate)
from temporalio.worker import Worker

import sys

from . import config
from .workflows import (DailySweepWorkflow, ProposalFollowUpWorkflow, action_status_activity, inbox_activity,
	remind_activity, sweep_activity)

SCHEDULE_ID = "alda-daily-sweep"


async def ensure_schedule(client: Client):
	sched = Schedule(
		action=ScheduleActionStartWorkflow(DailySweepWorkflow.run, None, id="daily-sweep", task_queue=config.TEMPORAL_QUEUE),
		spec=ScheduleSpec(cron_expressions=["0 7 * * *"], time_zone_name="Asia/Ho_Chi_Minh"),
	)
	try:
		await client.create_schedule(SCHEDULE_ID, sched)
		print("Đã tạo lịch", SCHEDULE_ID)
	except ScheduleAlreadyRunningError:
		await client.get_schedule_handle(SCHEDULE_ID).update(lambda _: ScheduleUpdate(schedule=sched))
		print("Đã cập nhật lịch", SCHEDULE_ID)


async def main(argv: list[str]):
	sys.stdout.reconfigure(encoding="utf-8")
	client = await Client.connect(config.TEMPORAL_ADDRESS)
	if "--schedule" in argv:
		await ensure_schedule(client)
		return
	worker = Worker(client, task_queue=config.TEMPORAL_QUEUE, workflows=[DailySweepWorkflow, ProposalFollowUpWorkflow],
		activities=[sweep_activity, inbox_activity, action_status_activity, remind_activity],
		activity_executor=ThreadPoolExecutor(max_workers=4))
	if "--once" in argv:
		async with worker:
			res = await client.execute_workflow(DailySweepWorkflow.run, None, id=f"sweep-once-{uuid.uuid4().hex[:8]}",
				task_queue=config.TEMPORAL_QUEUE)
			for r in res:
				print(f"{r['agent']}: {len(r['created'])} đề xuất mới, {r['duplicates']} trùng, lỗi={r['errors']}")
		return
	print(f"Worker đang chạy (queue {config.TEMPORAL_QUEUE} @ {config.TEMPORAL_ADDRESS})")
	await worker.run()


if __name__ == "__main__":
	asyncio.run(main(sys.argv[1:]))
