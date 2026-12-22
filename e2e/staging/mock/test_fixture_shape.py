"""The mock's `/cards` reply carries head-api's own key set and value types, per owner kind.

The fixture is head-api's real answer with the seat handle made neutral; the mock seeds
`head_card()` with the same three cards and this test keeps the two shapes from drifting.
"""

import json
import pathlib
import sys
import unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402

FIXTURE = HERE / "fixtures" / "head_api" / "cards-list.json"


def load_fixture():
    status, _, body = FIXTURE.read_text().partition("\n")
    assert status.strip() == "HTTP/1.1 200", status
    body = body.replace("<created_ms>", "1734567890000").replace("<req_id>", "e2e")
    return json.loads(body)["cards"]


def mock_cards(fixture):
    """The three fixture cards, seeded through the mock's own `head_card()`."""
    return [
        server.head_card(
            card["req_id"],
            card["title"],
            card["body"],
            card["choices"],
            kind=card["kind"],
            free_reply=card["free_reply"],
            created_ms=card["created_ms"],
            owner=card["owner"],
            seat=card.get("seat"),
            seat_id=card.get("seat_id"),
            board_row=card.get("board_row"),
            allow_always_hidden=card.get("allow_always_hidden"),
        )
        for card in fixture
    ]


def shape(value):
    """A value's type shape, so a nested dict or list is compared field by field."""
    if isinstance(value, dict):
        return {key: shape(inner) for key, inner in sorted(value.items())}
    if isinstance(value, list):
        return [shape(inner) for inner in value]
    return type(value).__name__


def by_owner(cards):
    grouped = {}
    for card in cards:
        grouped.setdefault(card["owner"], []).append(card)
    return grouped


class FixtureShape(unittest.TestCase):
    def setUp(self):
        self.fixture = load_fixture()
        self.mock = mock_cards(self.fixture)

    def test_the_fixture_holds_one_board_and_two_session_cards(self):
        self.assertEqual(len(self.fixture), 3)
        self.assertEqual([c["owner"] for c in self.fixture], ["board", "session", "session"])

    def test_the_mock_serves_the_same_key_set_per_owner_kind(self):
        fixture, mock = by_owner(self.fixture), by_owner(self.mock)
        self.assertEqual(sorted(fixture), sorted(mock))
        for owner in fixture:
            fixture_keys = {frozenset(card) for card in fixture[owner]}
            mock_keys = {frozenset(card) for card in mock[owner]}
            self.assertEqual(mock_keys, fixture_keys, f"owner {owner} key set differs")
            self.assertEqual(len(fixture_keys), 1, f"fixture owner {owner} has two shapes")

    def test_every_value_has_the_fixtures_type(self):
        for expected, actual in zip(self.fixture, self.mock):
            self.assertEqual(actual["req_id"], expected["req_id"])
            self.assertEqual(shape(actual), shape(expected), expected["req_id"])

    def test_the_fence_card_has_the_session_shape(self):
        expected = next(card for card in self.fixture if card["owner"] == "session")
        self.assertEqual(set(server.HEAD_OPEN_CARD), set(expected))
        self.assertEqual(
            {key: type(value).__name__ for key, value in server.HEAD_OPEN_CARD.items()},
            {key: type(value).__name__ for key, value in expected.items()},
        )


if __name__ == "__main__":
    unittest.main()
