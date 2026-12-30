import base64
import unittest
from collections import Counter
from io import BytesIO
from unittest.mock import patch

from openpyxl import load_workbook

from app import app
from services.shuffle_manager import ShuffleManager


def entry(name, quantity):
    return {
        "quantity": quantity,
        "card": {
            "uniqueCardId": name,
            "name": name,
            "type_line": "Artifact",
            "color_identity": [],
            "prices": {"usd": 1},
        },
    }


class Connector:
    decks = {
        "source1": [entry("Ring", 2), entry("Unused", 1)],
        "source2": [entry("Signet", 1)],
        "target1": [entry("Ring", 2), entry("Missing", 1)],
        "target2": [entry("Signet", 1), entry("Missing", 2)],
        "empty": [],
    }

    def get_deck_content(self, deck_id, include_sideboard):
        return self.decks[deck_id]


class ReshuffleSummaryTests(unittest.TestCase):
    def setUp(self):
        self.collections = [
            {"name": name, "url": f"https://www.moxfield.com/decks/{deck_id}",
             "is_source": source, "active": active}
            for name, deck_id, source, active in [
                ("Source one", "source1", True, True),
                ("Source two", "source2", True, True),
                ("Empty source", "empty", True, True),
                ("Target one", "target1", False, True),
                ("Target two", "target2", False, True),
                ("Empty target", "empty", False, True),
                ("Paused", "empty", True, False),
            ]
        ]

    def test_summary_matches_workbook_and_counts_unavailable_cards(self):
        with patch("app.ShuffleManager", side_effect=lambda collections, cache: ShuffleManager(collections, Connector())):
            response = app.test_client().post("/api/reshuffle?format=json", json=self.collections)
        self.assertEqual(response.status_code, 200)
        summary = response.json["summary"]
        self.assertEqual(summary, {
            "sources": ["Source one", "Source two", "Empty source"],
            "targets": [
                {"name": "Target one", "counts": [2, 0, 0], "to_obtain": 1},
                {"name": "Target two", "counts": [0, 1, 0], "to_obtain": 2},
                {"name": "Empty target", "counts": [0, 0, 0], "to_obtain": 0},
            ],
        })
        workbook = load_workbook(BytesIO(base64.b64decode(response.json["workbook"])), read_only=True)
        rows = list(workbook.active.values)
        header = rows[0]
        source_col, target_col = header.index("source"), header.index("target")
        workbook_counts = Counter((row[target_col], row[source_col]) for row in rows[1:] if row[target_col])
        for target in summary["targets"]:
            for index, source in enumerate(summary["sources"]):
                self.assertEqual(target["counts"][index], workbook_counts[target["name"], source])
            self.assertEqual(target["to_obtain"], workbook_counts[target["name"], None])
        workbook.close()

    def test_existing_endpoint_still_returns_excel(self):
        with patch("app.ShuffleManager", side_effect=lambda collections, cache: ShuffleManager(collections, Connector())):
            response = app.test_client().post("/api/reshuffle", json=self.collections)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.mimetype, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        self.assertEqual(response.data[:2], b"PK")

    def test_fetch_error_is_returned_to_the_client(self):
        message = "Moxfield returned HTTP 403 while fetching binder content page 2 (id=example) after 5 attempts."
        with patch("app.ShuffleManager", side_effect=RuntimeError(message)):
            response = app.test_client().post("/api/reshuffle?format=json", json=self.collections)
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json["error"], message)

    def test_collections_with_the_same_name_are_grouped_as_in_the_workbook(self):
        self.collections[1]["name"] = "Source one"
        self.collections[4]["name"] = "Target one"
        with patch("app.ShuffleManager", side_effect=lambda collections, cache: ShuffleManager(collections, Connector())):
            response = app.test_client().post("/api/reshuffle?format=json", json=self.collections)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["summary"], {
            "sources": ["Source one", "Empty source"],
            "targets": [
                {"name": "Target one", "counts": [3, 0], "to_obtain": 3},
                {"name": "Empty target", "counts": [0, 0], "to_obtain": 0},
            ],
        })


if __name__ == "__main__":
    unittest.main()
