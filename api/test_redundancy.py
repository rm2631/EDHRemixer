import unittest
from unittest.mock import patch

from app import app
from services.redundancy import analyze_decks, fetch_deck, parse_collection


class RedundancyTests(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()
        self.decks = [
            {"publicId": "a", "name": "A", "folder": {"name": "Active"}},
            {"publicId": "b", "name": "B", "folder": None},
        ]

    def test_collection_validation_and_folders(self):
        result = self.client.post("/api/redundancy/import", json={"decks": self.decks})
        self.assertEqual(result.status_code, 200)
        self.assertEqual([d["folder"] for d in result.json["decks"]], ["Active", "Unsorted"])
        self.assertEqual([d["autoBracket"] for d in result.json["decks"]], [None, None])
        bracket_result = self.client.post(
            "/api/redundancy/import",
            json={"decks": [{**self.decks[0], "autoBracket": 3}]},
        )
        self.assertEqual(bracket_result.status_code, 200)
        self.assertEqual(bracket_result.json["decks"][0]["autoBracket"], 3)
        for decks in ([], [self.decks[0], self.decks[0]], [{"publicId": "../bad", "name": "Bad"}]):
            self.assertEqual(self.client.post("/api/redundancy/import", json={"decks": decks}).status_code, 400)

    def test_public_fetch_includes_all_supported_boards(self):
        entry = lambda name, count: {"card": {"name": name}, "quantity": count}
        payload = {"boards": {
            "mainboard": {"cards": {"a": entry("Island", 4), "b": entry("Sol Ring", 1)}},
            "commanders": {"cards": {"a": entry("Commander", 1)}},
            "companions": {"cards": {}},
            "sideboard": {"cards": {"a": entry("Sol Ring", 2)}},
            "maybeboard": {"cards": {"a": entry("Maybe", 1)}},
        }, "autoBracket": 2}
        with patch("services.redundancy.MoxfieldConnector.get_deck_details", return_value=payload) as get:
            response = self.client.post("/api/redundancy/deck", json=self.decks[0])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["cards"], {"Island": 4, "Sol Ring": 3, "Commander": 1, "Maybe": 1})
        self.assertEqual(response.json["autoBracket"], 2)
        get.assert_called_once_with("a")
        with patch("services.redundancy.MoxfieldConnector.get_deck_details", return_value={}):
            self.assertEqual(self.client.post("/api/redundancy/deck", json=self.decks[0]).status_code, 502)

    def test_similarity_excludes_basic_lands_and_preserves_quantities(self):
        decks = [
            {**self.decks[0], "cards": {"ISLAND": 20, "Wastes": 2, "Snow-Covered Forest": 1,
                                       "Sol Ring": 2, "Signet": 1, "Ash Barrens": 1}},
            {**self.decks[1], "cards": {"Island": 10, "Wastes": 2, "Snow-Covered Forest": 1,
                                       "Sol Ring": 1, "Ritual": 1, "Ash Barrens": 1}},
        ]
        result = self.client.post("/api/redundancy/analyze", json={"decks": decks})
        self.assertEqual(result.status_code, 200)
        pair = result.json["pairs"][0]
        self.assertEqual(pair["sharedCards"], ["ash barrens", "sol ring"])
        self.assertEqual(pair["jaccard"], 50)
        self.assertEqual(pair["cosine"], 70.71)
        self.assertEqual(result.json["decks"][0]["cardCount"], 27)
        self.assertEqual(self.client.post("/api/redundancy/analyze", json={"decks": self.decks}).status_code, 400)

    def test_all_basic_decks_produce_zero_similarity(self):
        decks = parse_collection({"decks": [
            {"publicId": "a", "name": "A", "cards": {"Forest": 10}},
            {"publicId": "b", "name": "B", "cards": {"Forest": 5}},
        ]}, require_cards=True)
        pair = analyze_decks(decks)["pairs"][0]
        self.assertEqual((pair["jaccard"], pair["cosine"], pair["sharedCards"]), (0, 0, []))

    def test_basic_land_counts_do_not_change_comparison_metrics(self):
        decks = [
            {"publicId": "a", "name": "A", "cards": {"Sol Ring": 2, "Signet": 1}},
            {"publicId": "b", "name": "B", "cards": {"Sol Ring": 1, "Ritual": 1}},
        ]
        expected = analyze_decks(decks)["pairs"][0]
        basics = [
            "Plains", "Island", "Swamp", "Mountain", "Forest", "Wastes",
            "Snow-Covered Plains", "Snow-Covered Island", "Snow-Covered Swamp",
            "Snow-Covered Mountain", "Snow-Covered Forest",
        ]
        for i, deck in enumerate(decks):
            deck["cards"].update({f"  {name.upper()}  ": (i + 1) * 10 for name in basics})
        actual = analyze_decks(decks)["pairs"][0]
        self.assertEqual(actual, expected)


if __name__ == "__main__":
    unittest.main()
