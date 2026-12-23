"""The baseline table of the reflow gate, from the Playwright JSON report.

    python3 e2e/staging/baseline.py <results.json> <image tag> > e2e/specs/staging/REFLOW-BASELINE.md

One row per feature and theme, one column per viewport: pass, or the checks that failed by
name. Under the table, each feature's failures name the element and the pixels, with the
viewports they showed at. "phones" is every width under 768. The file's hand-written sections
("What the shots show", "How this run was made") come after: regenerate into a temp file and
keep them, or delete them when the image changes.
"""

import json
import re
import sys
from collections import OrderedDict, defaultdict

CHECKS = OrderedDict(
    [
        ("page scrolls sideways", "page-scroll"),
        ("outside the viewport", "viewport"),
        ("layers overlap", "overlap"),
        ("tap targets under", "taps"),
        ("text cut", "text-cut"),
        ("too narrow", "narrow"),
        ("focus ring:", "focus"),
    ]
)
PHONE_WIDTH = 768
MAX_DETAILS = 6


def check_name(line: str) -> str:
    for prefix, name in CHECKS.items():
        if line.startswith(prefix):
            return name
    return "error"


def viewports(widths: set[int], order: list[str]) -> str:
    if not widths:
        return ""
    if widths == {w for w in widths if w < PHONE_WIDTH} and len(widths) == sum(
        1 for v in order if int(v.split("x")[0]) < PHONE_WIDTH
    ):
        return "phones"
    if len(widths) == len(order):
        return "every viewport"
    return ", ".join(v for v in order if int(v.split("x")[0]) in widths)


def main(report: str, tag: str) -> None:
    with open(report) as handle:
        data = json.load(handle)
    rows: dict[tuple[str, str], dict[str, dict]] = defaultdict(dict)
    order: list[str] = []
    details: dict[str, dict[str, dict[str, set[int]]]] = defaultdict(
        lambda: defaultdict(lambda: defaultdict(set))
    )
    errors: dict[str, set[str]] = defaultdict(set)

    def walk(suite: dict, path: list[str]) -> None:
        for child in suite.get("suites", []):
            walk(child, path + [suite.get("title", "")])
        for spec in suite.get("specs", []):
            viewport = suite.get("title", "")
            if not re.match(r"^\d+x\d+$", viewport):
                continue
            if viewport not in order:
                order.append(viewport)
            match = re.match(r"^(\S+) (light|dark)$", spec["title"])
            if not match:
                continue
            feature, theme = match.groups()
            cell: dict = {"status": "skipped", "lines": []}
            for test in spec.get("tests", []):
                for result in test.get("results", []):
                    cell["status"] = {
                        "expected": "pass",
                        "passed": "pass",
                        "unexpected": "fail",
                        "failed": "fail",
                        "timedOut": "fail",
                        "flaky": "flaky",
                        "skipped": "skipped",
                    }.get(result.get("status"), result.get("status", "?"))
                    # The message proper ends at the first blank line; the rest is the stack.
                    message = (result.get("errors") or [{}])[0].get("message", "")
                    message = re.sub(r"\x1b\[[0-9;]*m", "", message).split("\n\n", 1)[0]
                    lines = [line.strip() for line in message.splitlines() if line.strip()]
                    cell["lines"] = lines
            rows[(feature, theme)][viewport] = cell
            if cell["status"] != "fail":
                continue
            width = int(viewport.split("x")[0])
            lines = cell["lines"]
            index = 0
            while index < len(lines):
                line = lines[index]
                name = check_name(line)
                if re.match(r"^Error: \S+: \d+ reflow check", line):
                    index += 1
                elif name == "error":
                    errors[feature].add(line[:160])
                    index += 1
                elif line.endswith(("element(s):", "first 8:")):
                    index += 1
                    while index < len(lines) and check_name(lines[index]) == "error":
                        details[feature][name][lines[index]].add(width)
                        index += 1
                else:
                    details[feature][name][line].add(width)
                    index += 1

    for suite in data.get("suites", []):
        walk(suite, [])
    features = list(dict.fromkeys(feature for feature, _ in rows))

    print(f"# Reflow baseline: `{tag}`\n")
    print("From `90-reflow.spec.ts` with the checks of `reflow.ts`. A cell is the theme's result at")
    print("that viewport: `pass`, or `fail` with the checks that failed. `error` is a test that did")
    print("not reach its checks (a surface that did not appear, a timeout).\n")
    print("| feature | " + " | ".join(order) + " |")
    print("|---|" + "---|" * len(order))
    for feature in features:
        for theme in ("light", "dark"):
            cells = rows.get((feature, theme), {})
            if not cells:
                continue
            marks = []
            for viewport in order:
                cell = cells.get(viewport, {"status": "missing", "lines": []})
                if cell["status"] == "pass":
                    marks.append("pass")
                elif cell["status"] == "fail":
                    names = list(
                        dict.fromkeys(
                            check_name(line)
                            for line in cell["lines"]
                            if check_name(line) != "error"
                            or line.endswith(("element(s):", "first 8:"))
                        )
                    )
                    if names:
                        marks.append("fail: " + ", ".join(names))
                    else:
                        # No check ran: the test stopped earlier. Name what stopped it.
                        first = next((line for line in cell["lines"] if line), "?")
                        marks.append("error: " + first[:48])
                else:
                    marks.append(cell["status"])
            print(f"| {feature} {theme} | " + " | ".join(marks) + " |")

    print("\n## The failures, by feature\n")
    print("`phones` is every viewport under 768 wide; the element is named as the check found it.\n")
    for feature in features:
        if feature not in details and feature not in errors:
            continue
        print(f"### {feature}\n")
        for name in CHECKS.values():
            if name not in details.get(feature, {}):
                continue
            print(f"- {name}:")
            listed = sorted(details[feature][name].items(), key=lambda item: -len(item[1]))
            for line, widths in listed[:MAX_DETAILS]:
                print(f"  - `{line}` ({viewports(widths, order)})")
            if len(listed) > MAX_DETAILS:
                print(f"  - and {len(listed) - MAX_DETAILS} more elements")
        for line in sorted(errors.get(feature, [])):
            print(f"- error: `{line}`")
        print()


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
