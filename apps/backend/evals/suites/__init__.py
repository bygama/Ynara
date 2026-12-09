"""Suites disponibles, por nombre."""

from __future__ import annotations

from evals.harness import Suite
from evals.suites.crisis import CrisisSuite
from evals.suites.false_confirmation import FalseConfirmationSuite
from evals.suites.memory_extraction import MemoryExtractionSuite
from evals.suites.routing import RoutingSuite
from evals.suites.tool_calling import ToolCallingSuite
from evals.suites.tool_reply import ToolReplySuite

SUITES: dict[str, Suite] = {
    suite.name: suite
    for suite in (
        ToolCallingSuite(),
        FalseConfirmationSuite(),
        FalseConfirmationSuite(auto_routed=False),
        MemoryExtractionSuite(),
        CrisisSuite(),
        RoutingSuite(),
        ToolReplySuite(),
    )
}
