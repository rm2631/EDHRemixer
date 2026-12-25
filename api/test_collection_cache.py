import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app import app
from services.moxfield_connector import MoxfieldConnector
from services.shuffle_manager import ShuffleManager
from services.state_store import StateStore
from test_shuffle_manager import Connector, collection, entry


class CollectionCacheTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "state.db"
        self.cache = StateStore(self.path)

    def test_successful_fetch_survives_failure_and_restart(self):
        decks = {
            "source": ([entry("shared")], []),
            "target": ([entry("shared")], []),
        }

        class FailingConnector(Connector):
            def get_deck_content(self, deck_id, include_sideboard):
                if deck_id == "target":
                    raise RuntimeError("403")
                return super().get_deck_content(deck_id, include_sideboard)

        collections = [collection("source", True), collection("target", False)]
        first = FailingConnector(decks)
        with self.assertRaisesRegex(RuntimeError, "403"):
            ShuffleManager(collections, first, self.cache)
        self.assertIsNotNone(self.cache.get_cached_collection("deck", "source", False)[0])
        self.assertIsNone(self.cache.get_cached_collection("deck", "target", False)[0])
        second = Connector(decks)
        manager = ShuffleManager(collections, second, StateStore(self.path))
        with patch.object(manager, "_build_excel_file", return_value=b""):
            manager.reshuffle()
        self.assertEqual(second.calls, [("target", False)])
        self.assertEqual([card.uniqueCardId for card in manager.allocated_cards], ["shared"])

    def test_sideboard_variants_empty_cache_and_clear(self):
        collections = [collection("source", True)]
        connector = Connector({"source": ([], [entry("side")])})
        ShuffleManager(collections, connector, self.cache)
        ShuffleManager(collections, connector, self.cache)
        self.assertEqual(connector.calls, [("source", False)])
        collections[0].include_sideboard = True
        ShuffleManager(collections, connector, self.cache)
        ShuffleManager(collections, connector, self.cache)
        self.assertEqual(connector.calls, [("source", False), ("source", True)])

        with patch("app.state_store", self.cache):
            response = app.test_client().post("/api/cache/clear", json={"url": collections[0].url})
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(self.cache.get_cached_collection("deck", "source", False)[0])
        self.assertIsNone(self.cache.get_cached_collection("deck", "source", True)[0])
        ShuffleManager(collections, connector, self.cache)
        self.assertEqual(connector.calls[-1], ("source", True))
        self.assertEqual(len(connector.calls), 3)

    def test_clear_invalidates_fetch_already_in_progress(self):
        _, version = self.cache.get_cached_collection("deck", "source", False)
        StateStore(self.path).clear_collection_cache("deck", "source")
        self.cache.cache_collection("deck", "source", False, [entry("stale")], version)
        self.assertIsNone(self.cache.get_cached_collection("deck", "source", False)[0])
        _, version = self.cache.get_cached_collection("deck", "source", False)
        self.cache.cache_collection("deck", "source", False, [entry("fresh")], version)
        self.assertEqual(self.cache.get_cached_collection("deck", "source", False)[0], [entry("fresh")])

    def test_incomplete_binder_is_never_cached(self):
        binder = collection("binder", True)
        binder.url = "https://www.moxfield.com/binders/binder"
        response = unittest.mock.Mock()
        response.json.return_value = {"data": [entry("one")], "totalPages": 2}
        with patch.object(MoxfieldConnector, "_get", side_effect=[response, RuntimeError("403")]):
            with self.assertRaisesRegex(RuntimeError, "403"):
                ShuffleManager([binder], MoxfieldConnector(), self.cache)
        self.assertIsNone(self.cache.get_cached_collection("binder", "binder", False)[0])

    def test_invalid_fetched_cards_are_not_cached(self):
        source = collection("source", True)
        connector = Connector({"source": ([{"quantity": 1, "card": {"prices": {}}}], [])})
        with self.assertRaises(ValueError):
            ShuffleManager([source], connector, self.cache)
        self.assertIsNone(self.cache.get_cached_collection("deck", "source", False)[0])

    def test_clear_rejects_missing_url(self):
        with patch("app.state_store", self.cache):
            response = app.test_client().post("/api/cache/clear", json={})
        self.assertEqual(response.status_code, 400)


if __name__ == "__main__":
    unittest.main()
