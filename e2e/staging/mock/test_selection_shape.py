"""The mock keeps a session's selection the way head-api does (S13): the fence digest both heads
compute, an optimistic rev, a write that names a diagram by its digest, and the shared vector the
fork's own mapper and head-api pin too.
"""

import json
import pathlib
import sys
import unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402

VECTOR = HERE.parents[2] / "packages" / "api" / "src" / "letibot" / "__tests__" / "fixtures" / "selection-fences.json"
MODEL = "e2e-session@staging"


def entry(container, path="node/Start"):
    return {"ref": {"type": "mermaid", "container": container, "version": 1, "path": path}, "kind": "node", "label": path}


class Selection(unittest.TestCase):
    def setUp(self):
        server.HEAD_SELECTION.clear()
        server.HEAD_TEXTS.clear()
        server.record_head_text(MODEL, "hello")
        server.record_head_text(MODEL, server.mermaid_reply())
        self.sha = server.diagram_fences(server.mermaid_reply())[0][2]

    def test_the_shared_vector(self):
        vector = json.loads(VECTOR.read_text())
        found = [{"block": b, "kind": k, "sha": s} for b, k, s in server.diagram_fences(vector["text"])]
        self.assertEqual(found, vector["fences"])

    def test_the_mock_answers_in_head_apis_shape(self):
        status, _, text = (HERE / "fixtures" / "head_api" / "selection-200.json").read_text().partition("\n")
        golden = json.loads(text)
        self.assertEqual(int(status.split()[1]), 200)
        vector = "flowchart LR\n  A --> B"
        self.assertEqual(golden["entries"][0]["ref"]["container"]["fence"], server.fence_digest(vector))
        server.record_head_text(MODEL, f"```mermaid\n{vector}\n```")
        sent = json.loads(json.dumps(golden["entries"][0]))
        sent["ref"]["container"] = {"fence": server.fence_digest(vector)}
        _, body = server.write_selection(MODEL, {"entries": [sent]})
        self.assertEqual(sorted(body), sorted(golden))
        self.assertEqual(sorted(body["entries"][0]["ref"]["container"]), sorted(golden["entries"][0]["ref"]["container"]))

    def test_a_named_item_keeps_its_name_and_drops_a_digest_beside_it(self):
        _, body = server.write_selection(MODEL, {"entries": [entry({"message": "it-1", "part": 0, "block": 0, "fence": "0" * 64})]})
        self.assertEqual(server.HEAD_SELECTION[MODEL]["entries"][0]["ref"]["container"], {"message": "it-1", "part": 0, "block": 0})

    def test_a_digest_is_resolved_to_its_item_and_read_back_with_it(self):
        status, body = server.write_selection(MODEL, {"rev": 0, "entries": [entry({"fence": self.sha})]})
        self.assertEqual(status, 200)
        self.assertEqual(body["rev"], 1)
        self.assertEqual(
            body["entries"][0]["ref"]["container"],
            {"message": "it-2", "part": 0, "block": 0, "fence": self.sha},
        )
        self.assertEqual(server.HEAD_SELECTION[MODEL]["entries"][0]["ref"]["container"], {"message": "it-2", "part": 0, "block": 0})

    def test_a_stale_rev_is_refused_with_the_current_state(self):
        server.write_selection(MODEL, {"entries": [entry({"fence": self.sha})], "attached": True})
        status, body = server.write_selection(MODEL, {"rev": 0, "entries": []})
        self.assertEqual(status, 409)
        self.assertEqual((body["error"], body["rev"], len(body["entries"])), ("stale_rev", 1, 1))

    def test_attached_is_kept_unless_said_and_dropped_with_the_last_entry(self):
        server.write_selection(MODEL, {"entries": [entry({"fence": self.sha})], "attached": True})
        _, body = server.write_selection(MODEL, {"entries": [entry({"fence": self.sha}, "node/Done")]})
        self.assertTrue(body["attached"])
        _, body = server.write_selection(MODEL, {"entries": []})
        self.assertFalse(body["attached"])

    def test_an_unknown_digest_and_a_malformed_body_are_refused(self):
        self.assertEqual(server.write_selection(MODEL, {"entries": [entry({"fence": "0" * 64})]})[0], 422)
        self.assertEqual(server.write_selection(MODEL, {"items": []})[0], 400)
        self.assertEqual(server.write_selection(MODEL, {"entries": [entry({"fence": self.sha})] * 201})[0], 413)

    def test_a_head_turn_reads_the_selection_the_fork_carries(self):
        hint = (
            'make it bigger sel-e2e-bigger\n\n[selection: the person has 1 node in mermaid '
            '"flowchart" (flowchart) selected; call get_selection to read it if the request refers to it]'
        )
        tools = {
            "tools": [
                {"function": {"name": "get_selection"}},
                {"function": {"name": "selection_edit"}},
            ]
        }
        without = {"messages": [{"role": "user", "content": hint}]}
        _, text, call = server.selection_plan(without, without["messages"], hint)
        self.assertIsNone(call)
        self.assertEqual(text, "bigger - which part do you mean?")
        _, _, call = server.selection_plan({**without, **tools}, without["messages"], hint)
        self.assertEqual(call, ("get_selection", {}))

        block = (
            'make this red sel-e2e-red\n\n```selection\n'
            'selected: 1 node in mermaid "flowchart" (flowchart) v1\n'
            '- node/Check "ok?"\nsource:\n2: Check -->|yes| Done\n```'
        )
        body = {**tools, "messages": [{"role": "user", "content": block}]}
        _, _, call = server.selection_plan(body, body["messages"], block)
        self.assertEqual(call[0], "selection_edit")
        self.assertEqual(call[1]["base_version"], 1)
        self.assertEqual(call[1]["edits"][0]["path"], "node/Check")


if __name__ == "__main__":
    unittest.main()
