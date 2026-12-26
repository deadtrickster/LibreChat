"""The mock's assistant model: a tool call from the words, a reply from the tool's result, and the
page check's verdict. e2e/specs/staging/40-assistant.spec.ts reads those replies."""

import json
import pathlib
import sys
import unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402

SYSTEM = "You are a personal voice assistant. Answer briefly."
TOOLS = [
    {"type": "function", "function": {"name": name, "parameters": {}}}
    for name in ("reminder_create", "web_fetch", "handoff_to_session", "memory_remember")
]


def plan(user, tools=TOOLS, extra=None, system=SYSTEM):
    messages = [{"role": "system", "content": system}, {"role": "user", "content": user}] + (extra or [])
    return server.reply_plan({"messages": messages, "tools": tools})


class AssistantPlan(unittest.TestCase):
    def test_reminder_in_seconds(self):
        _, _, call = plan("[now 2026-12-24 18:05 Thu (Europe/Berlin)]\nremind me to stretch in 3 seconds")
        self.assertEqual(call, ("reminder_create", {"text": "stretch", "in_minutes": 0.05}))

    def test_reminder_for_someone(self):
        _, _, call = plan("[now x]\nremind kid to practice piano in 30 minutes")
        self.assertEqual(call[1]["for_person"], "kid")

    def test_reply_from_result(self):
        extra = [
            {"role": "assistant", "content": "", "tool_calls": []},
            {"role": "tool", "content": json.dumps({"created": "r1", "text": "stretch", "when": "today 18:05"})},
        ]
        _, text, call = plan("[now x]\nremind me to stretch in 3 seconds", extra=extra)
        self.assertIsNone(call)
        self.assertEqual(text, "OK, stretch: today 18:05.")

    def test_plain_answer_without_tools(self):
        _, text, call = plan("[now x]\nwhat is the capital of France", tools=[])
        self.assertIsNone(call)
        self.assertEqual(text, "Mock assistant: what is the capital of France")

    def test_page_check(self):
        _, verdict, _ = plan("Page example.test:\ngraphic violence described", system="You check web pages before")
        self.assertEqual(json.loads(verdict), {"ok": False, "reason": "graphic violence"})
        _, verdict, _ = plan("Page x:\nA volcano is a mountain", system="You check web pages before")
        self.assertTrue(json.loads(verdict)["ok"])

    def test_other_callers_untouched(self):
        self.assertIsNone(server.assistant_plan({}, [], "You decide whether", "hi"))


if __name__ == "__main__":
    unittest.main()
