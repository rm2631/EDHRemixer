import random
import threading
import unittest
from unittest.mock import patch

from models import Collection
from services.shuffle_manager import ShuffleManager


def entry(card_id, quantity=1, price=1):
    return {
        "quantity": quantity,
        "card": {
            "uniqueCardId": card_id,
            "name": card_id,
            "type_line": "Artifact",
            "color_identity": [],
            "prices": {"usd": price},
        },
    }


class Connector:
    def __init__(self, decks):
        self.decks = decks
        self.calls = []

    def get_deck_content(self, deck_id, include_sideboard):
        self.calls.append((deck_id, include_sideboard))
        main, side = self.decks[deck_id]
        return main + side if include_sideboard else main


class OriginalShuffleManager(ShuffleManager):
    def reshuffle(self):
        while self.available_cards and self.required_cards:
            movement = self._find_optimal_movement(self.available_cards, self.required_cards)
            if not movement or movement.intersection == 0:
                break
            moved = []
            for card_id in movement.intersection_cards:
                available = next((card for card in self.available_cards
                                  if card.uniqueCardId == card_id and card.source == movement.source), None)
                required = next((card for card in self.required_cards
                                 if card.uniqueCardId == card_id and card.target == movement.target), None)
                if available and required:
                    self.available_cards.remove(available)
                    self.required_cards.remove(required)
                    available.target = movement.target
                    self.allocated_cards.append(available)
                    moved.append(card_id)
            if moved:
                self._update_indexes_after_movement(movement.source, movement.target, moved)
        self._validate_shuffling()


def collection(name, source, priority=3, active=True, sideboard=False):
    return Collection(
        id=name,
        name=name,
        url=f"https://www.moxfield.com/decks/{name}",
        is_source=source,
        priority=priority,
        active=active,
        include_sideboard=sideboard,
    )


def snapshots(manager):
    return [
        [card.model_dump() for card in cards]
        for cards in (manager.allocated_cards, manager.required_cards, manager.available_cards)
    ]


class ShuffleManagerTests(unittest.TestCase):
    def run_shuffle(self, collections, decks):
        connector = Connector(decks)
        manager = ShuffleManager(collections, connector)
        with patch.object(manager, "_build_excel_file", return_value=b""):
            manager.reshuffle()
        return manager, connector

    def test_source_priority_precedes_target_priority_and_match_count(self):
        collections = [
            collection("high-source", True, 5),
            collection("low-source", True, 1),
            collection("high-target", False, 5),
            collection("low-target", False, 1),
        ]
        decks = {
            "high-source": ([entry("x")], []),
            "low-source": ([entry("y", 4)], []),
            "high-target": ([entry("y", 4)], []),
            "low-target": ([entry("x")], []),
        }
        manager, _ = self.run_shuffle(collections, decks)
        self.assertEqual([(c.source.name, c.target.name) for c in manager.allocated_cards], [
            ("high-source", "low-target"),
            *[("low-source", "high-target")] * 4,
        ])

    def test_target_priority_precedes_match_count(self):
        collections = [
            collection("source", True),
            collection("low-target", False, 1),
            collection("high-target", False, 5),
        ]
        decks = {
            "source": ([entry("x"), entry("y", 3)], []),
            "low-target": ([entry("y", 3)], []),
            "high-target": ([entry("x")], []),
        }
        manager, _ = self.run_shuffle(collections, decks)
        self.assertEqual([card.target.name for card in manager.allocated_cards],
                         ["high-target", "low-target", "low-target", "low-target"])

    def test_equal_priorities_favor_larger_intersection(self):
        collections = [
            collection("first-source", True),
            collection("second-source", True),
            collection("target", False),
        ]
        decks = {
            "first-source": ([entry("x")], []),
            "second-source": ([entry("y", 3)], []),
            "target": ([entry("x"), entry("y", 3)], []),
        }
        manager, _ = self.run_shuffle(collections, decks)
        self.assertEqual([card.source.name for card in manager.allocated_cards],
                         ["second-source", "second-source", "second-source", "first-source"])

    def test_priority_ties_duplicates_and_sideboard(self):
        collections = [
            collection("high", True, 5, sideboard=True),
            collection("low", True, 1),
            collection("first", False, 4),
            collection("second", False, 4),
            collection("paused", True, 5, active=False),
        ]
        decks = {
            "high": ([entry("shared", 2, 1), entry("shared", 1, 2)], [entry("side")]),
            "low": ([entry("shared", 3), entry("unused")], []),
            "first": ([entry("shared", 2), entry("side"), entry("missing")], []),
            "second": ([entry("shared", 3), entry("other")], []),
            "paused": ([entry("missing", 10)], []),
        }
        manager, connector = self.run_shuffle(collections, decks)
        self.assertEqual([(c.source.name, c.target.name, c.uniqueCardId, c.price_usd)
                          for c in manager.allocated_cards], [
            ("high", "first", "shared", 1),
            ("high", "first", "shared", 1),
            ("high", "first", "side", 1),
            ("high", "second", "shared", 2),
            ("low", "second", "shared", 1),
            ("low", "second", "shared", 1),
        ])
        self.assertEqual([(c.target.name, c.uniqueCardId) for c in manager.required_cards],
                         [("first", "missing"), ("second", "other")])
        self.assertEqual([(c.source.name, c.uniqueCardId) for c in manager.available_cards],
                         [("low", "shared"), ("low", "unused")])
        self.assertCountEqual(connector.calls, [
            ("high", True), ("low", False), ("first", False), ("second", False)
        ])

    def test_fetches_concurrently_without_changing_allocation_order(self):
        collections = [
            collection("first", True, sideboard=True),
            collection("second", True),
            collection("third", True),
            collection("target", False),
            collection("paused", True, active=False),
        ]
        decks = {
            "first": ([entry("shared")], [entry("side")]),
            "second": ([entry("shared")], []),
            "third": ([entry("unused")], []),
            "target": ([entry("shared"), entry("side")], []),
            "paused": ([entry("shared")], []),
        }

        class ConcurrentConnector(Connector):
            def __init__(self):
                super().__init__(decks)
                self.barrier = threading.Barrier(3)
                self.completed_other_fetches = threading.Event()
                self.lock = threading.Lock()
                self.active = 0
                self.maximum = 0
                self.completed = []

            def get_deck_content(self, deck_id, include_sideboard):
                with self.lock:
                    self.active += 1
                    self.maximum = max(self.maximum, self.active)
                try:
                    if deck_id in ("first", "second", "third"):
                        self.barrier.wait(timeout=5)
                    if deck_id == "first" and not self.completed_other_fetches.wait(timeout=5):
                        raise TimeoutError("Concurrent fetches did not complete")
                    result = super().get_deck_content(deck_id, include_sideboard)
                    with self.lock:
                        self.completed.append(deck_id)
                        if "second" in self.completed and "third" in self.completed:
                            self.completed_other_fetches.set()
                    return result
                finally:
                    with self.lock:
                        self.active -= 1

        connector = ConcurrentConnector()
        manager = ShuffleManager(collections, connector)
        with patch.object(manager, "_build_excel_file", return_value=b""):
            manager.reshuffle()
        self.assertEqual(connector.maximum, 3)
        self.assertLess(connector.completed.index("second"), connector.completed.index("first"))
        self.assertLess(connector.completed.index("third"), connector.completed.index("first"))
        self.assertCountEqual(connector.calls, [
            ("first", True), ("second", False), ("third", False), ("target", False)
        ])
        self.assertEqual([(c.source.name, c.uniqueCardId) for c in manager.allocated_cards],
                         [("first", "shared"), ("first", "side")])
        self.assertEqual([(c.source.name, c.uniqueCardId) for c in manager.available_cards],
                         [("second", "shared"), ("third", "unused")])

    def test_fetch_failure_is_propagated(self):
        class FailingConnector(Connector):
            def get_deck_content(self, deck_id, include_sideboard):
                if deck_id == "broken":
                    raise RuntimeError("Moxfield unavailable")
                return super().get_deck_content(deck_id, include_sideboard)

        collections = [collection("ok", True), collection("broken", False)]
        with self.assertRaisesRegex(RuntimeError, "Moxfield unavailable"):
            ShuffleManager(collections, FailingConnector({"ok": ([entry("x")], [])}))

    def test_fetches_binders_and_preserves_deck_sideboard_setting(self):
        binder = collection("binder", True)
        binder.url = "https://www.moxfield.com/binders/binder"
        collections = [binder, collection("target", False, sideboard=False)]

        class BinderConnector(Connector):
            def get_binder_content(self, binder_id):
                self.calls.append((binder_id, "binder"))
                return [entry("shared")]

        connector = BinderConnector({"target": ([entry("shared")], [entry("excluded")])})
        manager = ShuffleManager(collections, connector)
        with patch.object(manager, "_build_excel_file", return_value=b""):
            manager.reshuffle()
        self.assertCountEqual(connector.calls, [("binder", "binder"), ("target", False)])
        self.assertEqual([card.uniqueCardId for card in manager.allocated_cards], ["shared"])
        self.assertEqual(manager.required_cards, [])

    def test_allocations_match_original_algorithm_across_mixed_inputs(self):
        for seed in range(75):
            with self.subTest(seed=seed):
                rng = random.Random(seed)
                collections = [
                    collection(str(i), i < 3, priority=rng.randrange(1, 4),
                               active=rng.random() > 0.15, sideboard=rng.choice([True, False]))
                    for i in range(6)
                ]
                decks = {
                    c.name: (
                        [entry(str(rng.randrange(5)), rng.randrange(1, 4), rng.randrange(1, 4))
                         for _ in range(rng.randrange(5))],
                        [entry(str(rng.randrange(5)), rng.randrange(1, 3))],
                    )
                    for c in collections
                }
                original = OriginalShuffleManager(collections, Connector(decks))
                original.reshuffle()
                optimized, _ = self.run_shuffle(collections, decks)
                self.assertEqual(snapshots(optimized), snapshots(original))
                self.assertEqual(optimized.movement_summary(), original.movement_summary())


if __name__ == "__main__":
    unittest.main()
