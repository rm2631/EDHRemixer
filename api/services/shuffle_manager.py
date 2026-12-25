from typing import List, ByteString, Dict, Set
from models import Collection, Card, Movement
from services.moxfield_connector import MoxfieldConnector
from services.edhrec import get_card_overall_inclusion
from collections import Counter, defaultdict, deque
import pandas as pd
from io import BytesIO
from concurrent.futures import ThreadPoolExecutor
import logging

logger = logging.getLogger(__name__)


class ShuffleManager:
    MAX_CONCURRENT_FETCHES = 3

    def __init__(
        self,
        inputs: List[Collection],
        moxfield_connector: MoxfieldConnector = MoxfieldConnector(),
        cache=None,
    ):
        self.inputs = [collection for collection in inputs if collection.active]
        self._handle_card_extractions(moxfield_connector, cache)

    def _handle_card_extractions(self, moxfield_connector, cache) -> None:
        def fetch(collection):
            kind = "deck" if collection.is_deck else "binder"
            include_sideboard = collection.is_deck and collection.include_sideboard
            if cache is not None:
                cached, version = cache.get_cached_collection(
                    kind, collection.moxfield_id, include_sideboard
                )
                if cached is not None:
                    logger.info("Using cached %s %s", kind, collection.moxfield_id)
            else:
                cached = None
            if cached is None:
                logger.info(
                    "Loading %s %s (source=%s)",
                    kind,
                    collection.moxfield_id,
                    collection.is_source,
                )
                if collection.is_deck:
                    deck_cards = moxfield_connector.get_deck_content(
                        collection.moxfield_id, collection.include_sideboard
                    )
                else:
                    deck_cards = moxfield_connector.get_binder_content(collection.moxfield_id)
                logger.info("Loaded %d entries from %s", len(deck_cards), collection.moxfield_id)
            else:
                deck_cards = cached
            cards = [
                Card(
                    source=collection if collection.is_source else None,
                    target=collection if not collection.is_source else None,
                    price_usd=card["card"].get("prices").get("usd", 0),
                    **card["card"],
                )
                for card in deck_cards for _ in range(card["quantity"])
            ]
            if cache is not None and cached is None:
                cache.cache_collection(kind, collection.moxfield_id, include_sideboard, deck_cards, version)
            return cards

        cards = []
        with ThreadPoolExecutor(max_workers=self.MAX_CONCURRENT_FETCHES) as executor:
            # map yields in input order even if downloads complete out of order.
            for collection_cards in executor.map(fetch, self.inputs):
                cards.extend(collection_cards)

        self.initially_available_cards = [
            card for card in cards if card.source is not None
        ]
        self.initially_required_cards = [card for card in cards if card.source is None]
        self.available_cards = self.initially_available_cards.copy()
        self.required_cards = self.initially_required_cards.copy()
        self.allocated_cards = []

        # Build indexes for fast lookups
        self._build_indexes()

    def _build_indexes(self):
        """Build indexes for O(1) lookups instead of O(n) filters"""
        self.available_by_source: Dict[Collection, List[Card]] = defaultdict(list)
        self.required_by_target: Dict[Collection, List[Card]] = defaultdict(list)

        for card in self.available_cards:
            if card.source:
                self.available_by_source[card.source].append(card)

        for card in self.required_cards:
            if card.target:
                self.required_by_target[card.target].append(card)

        # Pre-compute Counters for each collection
        self.available_counters: Dict[Collection, Counter] = {}
        self.required_counters: Dict[Collection, Counter] = {}

        for source, cards in self.available_by_source.items():
            self.available_counters[source] = Counter([c.uniqueCardId for c in cards])

        for target, cards in self.required_by_target.items():
            self.required_counters[target] = Counter([c.uniqueCardId for c in cards])

    def _find_intersection(self, deck_1: List[Card], deck_2: List[Card]) -> List[str]:
        """
        This method compares two decks and returns the number of similar cards between them
        :param deck1: list of cards
        :param deck2: list of cards
        :return: int - number of similar cards
        """
        deck1_cards = Counter([c.uniqueCardId for c in deck_1])
        deck2_cards = Counter([c.uniqueCardId for c in deck_2])
        intersection = (deck1_cards & deck2_cards).elements()
        result = list(intersection)
        return result

    def _find_intersection_fast(
        self, source: Collection, target: Collection
    ) -> List[str]:
        """Fast intersection using pre-computed Counters"""
        source_counter = self.available_counters.get(source, Counter())
        target_counter = self.required_counters.get(target, Counter())
        intersection = (source_counter & target_counter).elements()
        return list(intersection)

    def _find_optimal_movement(
        self, available_cards: List[Card], required_cards: List[Card]
    ):
        # Use pre-built indexes instead of filtering
        source_collections = list(self.available_by_source.keys())
        target_collections = list(self.required_by_target.keys())

        # Sort sources by priority (highest first)
        source_collections.sort(key=lambda c: c.priority, reverse=True)
        # Sort targets by priority (highest first)
        target_collections.sort(key=lambda c: c.priority, reverse=True)

        best_movement = None
        best_score = (
            -float("inf"),
            -float("inf"),
            -float("inf"),
        )  # (source_priority, target_priority, intersection_count)

        # Iterate through all combinations to find the best one
        for source_collection in source_collections:
            for target_collection in target_collections:
                # Use fast intersection with pre-computed Counters
                intersection = self._find_intersection_fast(
                    source_collection, target_collection
                )
                intersection_count = len(intersection)

                # Skip combinations with no matches
                if intersection_count == 0:
                    continue

                # Score: higher priority and higher intersection count is better
                current_score = (
                    source_collection.priority,
                    target_collection.priority,
                    intersection_count,
                )

                # If this is better than our best, update
                if current_score > best_score:
                    best_score = current_score
                    best_movement = Movement(
                        source=source_collection,
                        target=target_collection,
                        intersection=intersection_count,
                        intersection_cards=intersection,
                    )

        return best_movement

    def _validate_shuffling(self):
        assert len(self.initially_available_cards) == (
            len(self.available_cards) + len(self.allocated_cards)
        )
        assert len(self.initially_required_cards) == (
            len(self.required_cards) + len(self.allocated_cards)
        )

    def _update_indexes_after_movement(
        self, source: Collection, target: Collection, card_ids: List[str]
    ):
        """Update indexes after moving cards - more efficient than rebuilding"""
        # Count how many of each card_id to remove (respects duplicates in the list)
        cards_to_remove = Counter(card_ids)

        # Update available_by_source
        if source in self.available_by_source:
            remaining_cards = []
            for card in self.available_by_source[source]:
                # Only remove if we still have cards of this ID to remove
                if cards_to_remove[card.uniqueCardId] > 0:
                    cards_to_remove[card.uniqueCardId] -= 1
                else:
                    remaining_cards.append(card)

            self.available_by_source[source] = remaining_cards
            if not self.available_by_source[source]:
                del self.available_by_source[source]
                del self.available_counters[source]
            else:
                # Update counter
                self.available_counters[source] = Counter(
                    [c.uniqueCardId for c in self.available_by_source[source]]
                )

        # Reset counter for required_by_target removal
        cards_to_remove = Counter(card_ids)

        # Update required_by_target
        if target in self.required_by_target:
            remaining_cards = []
            for card in self.required_by_target[target]:
                # Only remove if we still have cards of this ID to remove
                if cards_to_remove[card.uniqueCardId] > 0:
                    cards_to_remove[card.uniqueCardId] -= 1
                else:
                    remaining_cards.append(card)

            self.required_by_target[target] = remaining_cards
            if not self.required_by_target[target]:
                del self.required_by_target[target]
                del self.required_counters[target]
            else:
                # Update counter
                self.required_counters[target] = Counter(
                    [c.uniqueCardId for c in self.required_by_target[target]]
                )

    def reshuffle(self):
        while True:
            if not self.available_cards or not self.required_cards:
                break
            best_movement = self._find_optimal_movement(
                self.available_cards, self.required_cards
            )
            if not best_movement or best_movement.intersection == 0:
                break

            available_by_id = defaultdict(deque)
            required_by_id = defaultdict(deque)
            for card in self.available_by_source[best_movement.source]:
                available_by_id[card.uniqueCardId].append(card)
            for card in self.required_by_target[best_movement.target]:
                required_by_id[card.uniqueCardId].append(card)

            moved_available = set()
            moved_required = set()
            for card_id in best_movement.intersection_cards:
                available_card = available_by_id[card_id].popleft()
                required_card = required_by_id[card_id].popleft()
                moved_available.add(id(available_card))
                moved_required.add(id(required_card))
                available_card.target = best_movement.target
                self.allocated_cards.append(available_card)

            # Remove exact instances; equal card copies can have different destinations.
            self.available_cards = [
                card for card in self.available_cards if id(card) not in moved_available
            ]
            self.required_cards = [
                card for card in self.required_cards if id(card) not in moved_required
            ]
            self._update_indexes_after_movement(
                best_movement.source, best_movement.target, best_movement.intersection_cards
            )

        self._validate_shuffling()
        logger.info(
            "Shuffle finished: %d moved, %d still required, %d unused",
            len(self.allocated_cards),
            len(self.required_cards),
            len(self.available_cards),
        )
        return self._build_excel_file()

    def movement_summary(self):
        sources = list(dict.fromkeys(c.name for c in self.inputs if c.is_source))
        targets = list(dict.fromkeys(c.name for c in self.inputs if not c.is_source))
        moved = Counter(
            (card.target.name, card.source.name)
            for card in self.allocated_cards
        )
        needed = Counter(card.target.name for card in self.required_cards)
        return {
            "sources": sources,
            "targets": [
                {
                    "name": target,
                    "counts": [moved[target, source] for source in sources],
                    "to_obtain": needed[target],
                }
                for target in targets
            ],
        }

    def _build_excel_file(self) -> ByteString:
        cards = self.allocated_cards + self.required_cards + self.available_cards
        cards.sort(key=lambda x: x.name)

        # Build DataFrame
        df = pd.DataFrame(
            [
                {
                    **card.model_dump(),
                    "source": card.source.name if card.source is not None else None,
                    "target": card.target.name if card.target is not None else None,
                }
                for card in cards
            ]
        )

        with BytesIO() as buffer:
            with pd.ExcelWriter(buffer, engine="xlsxwriter") as writer:  # type: ignore
                df.to_excel(writer, sheet_name="Sheet1")
                writer.close()  # This will save the content to the buffer
            return buffer.getvalue()  # Returns the Excel file in memory
