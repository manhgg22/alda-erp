"""OpenTelemetry: span cho mỗi lượt quét / câu hỏi / tool. Xuất ra console khi ALDA_OTEL_CONSOLE=1
(cắm OTLP exporter vào đây khi có Grafana/Tempo)."""

import os

from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import ConsoleSpanExporter, SimpleSpanProcessor

_provider = TracerProvider()
if os.getenv("ALDA_OTEL_CONSOLE") == "1":
	_provider.add_span_processor(SimpleSpanProcessor(ConsoleSpanExporter()))
trace.set_tracer_provider(_provider)
tracer = trace.get_tracer("alda_agents")


def current_trace_id() -> str:
	ctx = trace.get_current_span().get_span_context()
	return format(ctx.trace_id, "032x") if ctx.trace_id else ""
