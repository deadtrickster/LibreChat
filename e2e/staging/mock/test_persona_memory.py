"""The mock's persona memory answers: what the extractor stores and what a persona reports.

`e2e-extract <fact>` in a message makes the extractor store it; `e2e-remember <fact>` makes a
persona call `memory_remember`; `e2e-recall <needle>` makes it say whether its prompt carried the
needle in `<known_facts>` and a `<home_memory>` block at all. e2e/specs/staging/18-fact-scope.spec.ts
reads those replies.
"""

import json
import pathlib
import sys
import unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402

EXTRACTOR_PROMPT = "\n".join(
    [
        "You maintain the long-term memory of Sage.",
        "Known facts:",
        "(none)",
        "",
        "NEW messages:",
        "[m1] 2026-12-22T10:00 Alex: hello there",
        "[m2] 2026-12-22T10:01 Alex: e2e-extract my locker code is 4711",
    ]
)

WITH_FACTS = "\n".join(
    [
        "You are Sage.",
        "<home_memory>",
        "Alex: e2e-extract my locker code is 4711",
        "</home_memory>",
        "<known_facts>",
        "- [91] my locker code is 4711 (since 2026-12-22)",
        "</known_facts>",
    ]
)


def turn(cue, system="", tool_result=None):
    """A persona turn's request: the human line, "[Sage, it is your turn to speak. ...]", and
    when the persona just called a tool, the call and its result after that."""
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": f"Alex: {cue}"},
        {"role": "user", "content": "[Sage, it is your turn to speak.]"},
    ]
    if tool_result is not None:
        messages.append({"role": "assistant", "content": None})
        messages.append({"role": "tool", "content": tool_result})
    return {
        "messages": messages,
        "tools": [{"type": "function", "function": {"name": "memory_remember", "parameters": {}}}],
    }


def extractor(prompt):
    return {"messages": [{"role": "user", "content": prompt}]}


class Extractor(unittest.TestCase):
    def test_one_fact_per_marked_new_message(self):
        ops = [{"op": "ADD", "text": "my locker code is 4711", "message_id": "m2"}]
        self.assertEqual(server.extract_ops(EXTRACTOR_PROMPT), ops)
        self.assertEqual(server.reply_plan(extractor(EXTRACTOR_PROMPT))[1], json.dumps({"ops": ops}))

    def test_nothing_marked_is_a_noop(self):
        prompt = EXTRACTOR_PROMPT.replace("e2e-extract ", "")
        self.assertEqual(server.extract_ops(prompt), [])
        self.assertEqual(
            server.reply_plan(extractor(prompt))[1], json.dumps({"ops": [{"op": "NOOP"}]})
        )


class PersonaTurn(unittest.TestCase):
    def test_remember_calls_the_tool_then_reports_its_result(self):
        reasoning, text, call = server.reply_plan(turn("@sage e2e-remember Sam's sailboat is called Marlin"))
        self.assertEqual((reasoning, text), (None, None))
        self.assertEqual(call, ("memory_remember", {"text": "Sam's sailboat is called Marlin"}))
        after = server.reply_plan(turn("@sage e2e-remember Sam's sailboat is called Marlin", tool_result='{"remembered":"91"}'))
        self.assertEqual(after[1], 'Sage remembered Sam\'s sailboat is called Marlin: {"remembered":"91"}')

    def test_another_tool_result_still_reads_as_the_quiz(self):
        self.assertEqual(server.reply_plan(turn("quiz me", tool_result="{}"))[1], "Sage posted the quiz.")

    def test_without_the_memory_tool_nothing_is_remembered(self):
        body = turn("@sage e2e-remember a fact")
        body["tools"] = []
        self.assertIsNone(server.reply_plan(body)[2])

    def test_recall_reports_the_facts_block_and_the_home_block(self):
        self.assertEqual(
            server.reply_plan(turn("@sage e2e-recall 47+11", system=WITH_FACTS))[1],
            "Sage recall 4711: facts=YES home=YES",
        )
        self.assertEqual(
            server.reply_plan(turn("@sage e2e-recall MAR+LIN", system=WITH_FACTS))[1],
            "Sage recall marlin: facts=NO home=YES",
        )
        self.assertEqual(
            server.reply_plan(turn("@sage e2e-recall 4711", system=WITH_FACTS))[1],
            "Sage recall 4711: facts=YES home=YES",
        )
        self.assertEqual(
            server.reply_plan(turn("@sage e2e-recall 4711", system="You are Sage."))[1],
            "Sage recall 4711: facts=NO home=NO",
        )

    def test_the_cues_own_line_is_not_a_recalled_fact(self):
        # The conversation's own messages are recalled too: the cue must not carry its needle.
        cue_line = "<known_facts>\n- [message] Alex: @sage e2e-recall 47+11\n</known_facts>"
        self.assertEqual(
            server.reply_plan(turn("@sage e2e-recall 47+11", system=cue_line))[1],
            "Sage recall 4711: facts=NO home=NO",
        )


if __name__ == "__main__":
    unittest.main()
