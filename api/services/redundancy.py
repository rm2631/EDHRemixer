import math
import re
from collections import Counter

from services.moxfield_connector import MoxfieldConnector


BASIC_LANDS = {
    "plains", "island", "swamp", "mountain", "forest", "wastes",
    "snow-covered plains", "snow-covered island", "snow-covered swamp",
    "snow-covered mountain", "snow-covered forest",
}
BOARD_NAMES = ("mainboard", "commander", "commanders", "companions", "sideboard", "maybeboard")


def parse_collection(payload, *, require_cards=False):
    if not isinstance(payload, dict) or not isinstance(payload.get("decks"), list) or not payload["decks"]:
        raise ValueError("Expected a JSON object with a non-empty decks array.")
    decks = []
    seen = set()
    for deck in payload["decks"]:
        if not isinstance(deck, dict):
            raise ValueError("Each deck must be an object.")
        pid, name = deck.get("publicId"), deck.get("name")
        if not isinstance(pid, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", pid):
            raise ValueError("Each deck must have a valid publicId.")
        if pid in seen:
            raise ValueError("The deck list contains duplicate public IDs.")
        if not isinstance(name, str) or not name.strip():
            raise ValueError("Each deck must have a name.")
        seen.add(pid)
        folder = deck.get("folder")
        if isinstance(folder, dict):
            folder = folder.get("name")
        if folder is not None and not isinstance(folder, str):
            raise ValueError("A deck folder name must be a string.")
        deck_format = deck.get("format")
        if deck_format is not None and not isinstance(deck_format, str):
            raise ValueError("A deck format must be a string.")
        auto_bracket = deck.get("autoBracket")
        if auto_bracket is not None and (
            isinstance(auto_bracket, bool)
            or not isinstance(auto_bracket, int)
            or auto_bracket < 0
        ):
            raise ValueError("A deck autoBracket must be a non-negative integer.")
        normalized = {
            "publicId": pid,
            "name": name,
            "folder": folder or "Unsorted",
            "format": deck_format,
            "autoBracket": auto_bracket,
        }
        if require_cards:
            cards = deck.get("cards")
            if not isinstance(cards, dict):
                raise ValueError("Each saved deck must have a cards object.")
            if any(not isinstance(name, str) or not name.strip() or
                   isinstance(quantity, bool) or not isinstance(quantity, int) or quantity < 1
                   for name, quantity in cards.items()):
                raise ValueError("Card names must be non-empty and quantities must be positive integers.")
            normalized["cards"] = cards
        decks.append(normalized)
    return decks


def fetch_deck(deck):
    payload = MoxfieldConnector.get_deck_details(deck["publicId"])
    if not isinstance(payload, dict):
        raise ValueError("Moxfield returned an unexpected deck response.")
    auto_bracket = payload.get("autoBracket")
    if auto_bracket is not None and (
        isinstance(auto_bracket, bool)
        or not isinstance(auto_bracket, int)
        or auto_bracket < 0
    ):
        raise ValueError("Moxfield returned an invalid autoBracket.")
    boards = payload.get("boards")
    source = boards if isinstance(boards, dict) else payload
    if not any(key in source for key in BOARD_NAMES):
        raise ValueError("Moxfield returned a deck without card boards.")
    cards = {}

    def visit(collection):
        if isinstance(collection, dict):
            for value in collection.values():
                if isinstance(value, dict):
                    card = value.get("card")
                    name = card.get("name") if isinstance(card, dict) else None
                    name = name or value.get("name") or value.get("cardName") or value.get("printedName")
                    if name:
                        quantity = value.get("quantity", 1)
                        if isinstance(quantity, bool) or not isinstance(quantity, int) or quantity < 1:
                            raise ValueError("Moxfield returned an invalid card quantity.")
                        cards[str(name).strip()] = cards.get(str(name).strip(), 0) + quantity
                        continue
                visit(value)
        elif isinstance(collection, list):
            for value in collection:
                if isinstance(value, dict):
                    visit({"entry": value})

    for board in BOARD_NAMES:
        if board in source:
            visit(source[board])
    return {**deck, "autoBracket": auto_bracket, "cards": cards}


def analyze_decks(decks):
    prepared = []
    comparison = []
    for deck in decks:
        cards = Counter()
        for name, quantity in deck["cards"].items():
            cards[" ".join(name.strip().lower().split())] += quantity
        prepared.append({**deck, "cards": dict(cards), "cardCount": sum(cards.values()),
                         "uniqueCardCount": len(cards)})
        comparison.append({name: count for name, count in cards.items() if name not in BASIC_LANDS})
    pairs = []
    for i, left in enumerate(prepared):
        a = comparison[i]
        for j in range(i + 1, len(prepared)):
            right, b = prepared[j], comparison[j]
            shared = sorted(a.keys() & b.keys())
            union = a.keys() | b.keys()
            norm = math.sqrt(sum(x * x for x in a.values()) * sum(x * x for x in b.values()))
            pairs.append({
                "leftId": left["publicId"], "leftName": left["name"],
                "rightId": right["publicId"], "rightName": right["name"],
                "sharedCount": len(shared), "sharedCards": shared,
                "jaccard": round(len(shared) / len(union) * 100, 2) if union else 0,
                "cosine": round(sum(a[name] * b[name] for name in shared) / norm * 100, 2) if norm else 0,
            })
    pairs.sort(key=lambda pair: (-pair["jaccard"], -pair["sharedCount"], pair["leftName"].lower(), pair["rightName"].lower()))
    return {"decks": prepared, "pairs": pairs}
