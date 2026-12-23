"""The counter MCP App keeps the shape the fork's renderer reads.

The View is a hand-written MCP Apps client, so nothing checks it compiles or speaks the protocol
but this file: the tool declares its App by `_meta`, the resource answers under the App mime type,
the document performs the handshake and steps the counter through `tools/call`, and the count the
server keeps is what the View is shown.
"""

import pathlib
import sys
import unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402

PATH = "/counter/mcp"
MIME = "text/html;profile=mcp-app"


def call(method, params=None, mid=1):
    return server.mcp_handle(PATH, {"jsonrpc": "2.0", "id": mid, "method": method, "params": params or {}})


def tool(name):
    return next(t for t in server.mcp_handle(PATH, {"id": 1, "method": "tools/list"})["result"]["tools"] if t["name"] == name)


class CounterApp(unittest.TestCase):
    def setUp(self):
        with server.COUNTER_LOCK:
            server.COUNTER_COUNTS.clear()

    def test_the_app_tool_declares_its_view(self):
        meta = tool("open_counter")["_meta"]["ui"]
        self.assertEqual(meta["resourceUri"], server.COUNTER_URI)

    def test_the_step_tool_is_visible_to_the_app_only(self):
        # The model gets the App; only the View may step it.
        self.assertEqual(tool("step_counter")["_meta"]["ui"]["visibility"], ["app"])

    def test_no_tool_name_carry_the_server_prefix(self):
        """The catalog strips a leading `<server>_` from a tool key, so a tool `counter_demo` on
        the server `counter` is advertised as `demo_mcp_counter`; the seed names the agent's tool
        by that key, so the fixture keeps the prefix out of its own names."""
        for entry in server.COUNTER_TOOLS:
            self.assertFalse(entry["name"].startswith("counter_"), entry["name"])

    def test_initialize_declares_resources(self):
        result = call("initialize", {"protocolVersion": "2025-06-18"})["result"]
        # A client refuses resources/read against a server that did not declare it.
        self.assertIn("resources", result["capabilities"])
        self.assertEqual(result["serverInfo"]["name"], "e2e-counter")

    def test_the_view_is_served_under_the_app_mime_type(self):
        listed = call("resources/list")["result"]["resources"]
        self.assertEqual([r["uri"] for r in listed], [server.COUNTER_URI])
        contents = call("resources/read", {"uri": server.COUNTER_URI})["result"]["contents"]
        self.assertEqual(len(contents), 1)
        self.assertEqual(contents[0]["mimeType"], MIME)
        self.assertEqual(contents[0]["uri"], server.COUNTER_URI)

    def test_an_unknown_resource_is_an_error_not_an_empty_read(self):
        answer = call("resources/read", {"uri": "ui://counter/nope"})
        self.assertIn("error", answer)
        self.assertNotIn("result", answer)

    def test_the_view_shakes_hands_and_steps_through_the_host(self):
        html = server.COUNTER_VIEW_HTML
        for needle in (
            "ui/initialize",
            "ui/notifications/initialized",
            "ui/notifications/tool-result",
            "ui/notifications/size-changed",
            "step_counter",
            'data-testid="counter-plus"',
        ):
            self.assertIn(needle, html, needle)

    def test_the_view_paints_in_the_theme_the_host_names(self):
        # The host sends `theme` in `ui/initialize`'s hostContext and again on a
        # host-context-changed. A View that reads only the style tokens paints a light box in a
        # dark chat, which is what the dark reflow sheets of `mcp-app-view` caught.
        html = server.COUNTER_VIEW_HTML
        self.assertIn("context.theme === 'dark'", html)
        self.assertIn("document.documentElement.style.colorScheme", html)

    def test_the_view_reaches_nothing_outside_the_bridge(self):
        # The sandbox serves the View with `connect-src 'none'`: a fetch would only fail in staging.
        html = server.COUNTER_VIEW_HTML
        for needle in ("fetch(", "XMLHttpRequest", "WebSocket", "import(", "src=http"):
            self.assertNotIn(needle, html, needle)
        self.assertIn("window.parent.postMessage", html)

    def test_the_count_is_the_servers(self):
        opened = call("tools/call", {"name": "open_counter", "arguments": {"key": "e2e"}})["result"]
        self.assertEqual(opened["structuredContent"]["count"], 0)
        first = call("tools/call", {"name": "step_counter", "arguments": {"key": "e2e"}})["result"]
        second = call("tools/call", {"name": "step_counter", "arguments": {"key": "e2e"}})["result"]
        self.assertEqual(first["structuredContent"]["count"], 1)
        self.assertEqual(second["structuredContent"]["count"], 2)
        self.assertIn("is now 2", second["content"][0]["text"])

    def test_a_tools_only_server_still_answers_an_empty_resource_list(self):
        self.assertEqual(server.mcp_handle("/cad/mcp", {"id": 1, "method": "resources/list"})["result"], {"resources": []})
        capabilities = server.mcp_handle("/cad/mcp", {"id": 1, "method": "initialize", "params": {}})["result"]["capabilities"]
        self.assertNotIn("resources", capabilities)


if __name__ == "__main__":
    unittest.main()
