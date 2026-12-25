from flask import Flask, request, jsonify, send_file, send_from_directory, g
from flask_cors import CORS
from typing import List
import logging
import os
import time
import sqlite3
import base64
from io import BytesIO

from logging_config import setup_logging

setup_logging()

from models import Collection
from services.shuffle_manager import ShuffleManager
from services.moxfield_connector import MoxfieldConnector
from services.redundancy import parse_collection, fetch_deck, analyze_decks
from services.state_store import StateStore
from cloudscraper.exceptions import CloudflareException
from requests.exceptions import RequestException

logger = logging.getLogger(__name__)

app = Flask(
    __name__, static_folder="../frontend/dist/frontend/browser", static_url_path=""
)
CORS(app)
state_store = StateStore()


@app.get("/api/state/collections")
def get_collections():
    return jsonify({"collections": state_store.get_collections()}), 200


@app.put("/api/state/collections")
def save_collections():
    data = request.get_json()
    if not isinstance(data, list):
        return jsonify({"error": "Invalid input format. Expected an array of collections"}), 400
    try:
        state_store.replace_collections(data)
    except (KeyError, TypeError, sqlite3.Error) as exc:
        logger.exception("Could not save collections")
        return jsonify({"error": str(exc)}), 500
    return jsonify({"collections": state_store.get_collections()}), 200


@app.post("/api/cache/clear")
def clear_collection_cache():
    data = request.get_json()
    if not isinstance(data, dict) or not isinstance(data.get("url"), str) or not data["url"].strip():
        return jsonify({"error": "A collection URL is required"}), 400
    collection = Collection(name="", url=data["url"], is_source=True)
    state_store.clear_collection_cache(
        "deck" if collection.is_deck else "binder", collection.moxfield_id
    )
    return jsonify({"status": "cleared"}), 200


@app.get("/api/state/redundancy")
def get_redundancy_state():
    return jsonify(state_store.get_redundancy_state()), 200


@app.put("/api/state/redundancy")
def save_redundancy_state():
    data = request.get_json()
    if not isinstance(data, dict):
        return jsonify({"error": "Invalid redundancy state"}), 400
    state_store.save_redundancy_state(data)
    return jsonify(state_store.get_redundancy_state()), 200


@app.get("/api/state/ui")
def get_ui_state():
    return jsonify(state_store.get_ui_state()), 200


@app.put("/api/state/ui")
def save_ui_state():
    data = request.get_json()
    if not isinstance(data, dict):
        return jsonify({"error": "Invalid UI state"}), 400
    state_store.save_ui_state(data)
    return jsonify(state_store.get_ui_state()), 200


@app.before_request
def _start_timer():
    g.start_time = time.perf_counter()


@app.after_request
def _log_request(response):
    start = getattr(g, "start_time", None)
    elapsed_ms = (time.perf_counter() - start) * 1000 if start else 0
    logger.info(
        "%s %s -> %s %.0fms",
        request.method,
        request.path,
        response.status_code,
        elapsed_ms,
    )
    return response


@app.route("/api/health", methods=["GET"])
def health_check():
    """Health check endpoint"""
    return jsonify({"status": "healthy"}), 200


@app.post("/api/redundancy/import")
def import_redundancy_collection():
    try:
        decks = parse_collection(request.get_json())
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify({"decks": decks})


@app.post("/api/redundancy/deck")
def fetch_redundancy_deck():
    try:
        deck = parse_collection({"decks": [request.get_json()]})[0]
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    try:
        return jsonify(fetch_deck(deck))
    except (RuntimeError, ValueError, TypeError, KeyError, RequestException, CloudflareException):
        logger.exception("Could not retrieve deck %s", deck["publicId"])
        return jsonify({"error": f"Could not retrieve public deck {deck['name']} from Moxfield."}), 502


@app.post("/api/redundancy/analyze")
def analyze_redundancy():
    try:
        decks = parse_collection(request.get_json(), require_cards=True)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify(analyze_decks(decks))


@app.route("/api/deck-name", methods=["POST"])
def get_deck_name():
    """
    Extract deck name from Moxfield URL
    Expected JSON: {"url": "https://www.moxfield.com/decks/..."}
    """
    try:
        data = request.get_json()
        url = data.get("url", "")

        if not url:
            return jsonify({"error": "URL is required"}), 400

        if "moxfield" not in url.lower():
            return jsonify({"error": "URL must be from Moxfield"}), 400

        deck_id = url.split("/")[-1]
        is_binder = "binder" in url.lower()
        deck_name = MoxfieldConnector.get_deck_name(deck_id, is_binder=is_binder)

        return jsonify({"name": deck_name}), 200
    except Exception as e:
        logger.exception("Failed to get deck name")
        return jsonify({"error": str(e)}), 500


@app.route("/api/reshuffle", methods=["POST"])
def reshuffle():
    """
    Perform reshuffle operation
    Expected JSON: [{"name": "...", "url": "...", "is_source": true/false}, ...]
    """
    try:
        data = request.get_json()

        if not data or not isinstance(data, list):
            return (
                jsonify(
                    {"error": "Invalid input format. Expected array of collections"}
                ),
                400,
            )

        if len(data) == 0:
            return jsonify({"error": "No collections provided"}), 400

        # Validate all URLs are from Moxfield
        for collection in data:
            if "moxfield" not in collection.get("url", "").lower():
                return jsonify({"error": "All URLs must be from Moxfield"}), 400

        # Filter active collections for validation
        active_data = [c for c in data if c.get("active", True)]

        # Check for at least one source and one target among active collections
        has_source = any(c.get("is_source") for c in active_data)
        has_target = any(not c.get("is_source") for c in active_data)

        if not has_source:
            return jsonify({"error": "At least one collection must be a source"}), 400
        if not has_target:
            return jsonify({"error": "At least one collection must be a target"}), 400

        # Convert to Collection objects
        collections = [Collection(**collection) for collection in data]

        # Run the shuffle manager
        manager = ShuffleManager(collections, cache=state_store)
        logger.info(
            "Starting reshuffle: %d collections (%d active)",
            len(collections),
            len(active_data),
        )
        excel_file = manager.reshuffle()
        logger.info("Reshuffle complete (%d bytes)", len(excel_file))

        if request.args.get("format") == "json":
            return jsonify({
                "summary": manager.movement_summary(),
                "workbook": base64.b64encode(excel_file).decode("ascii"),
            })

        # Return the Excel file
        return send_file(
            BytesIO(excel_file),
            mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            as_attachment=True,
            download_name="reshuffled.xlsx",
        )
    except Exception as e:
        logger.exception("Reshuffle failed")
        return jsonify({"error": str(e)}), 500


@app.route("/", defaults={"path": ""})
@app.route("/<path:path>")
def serve_angular(path):
    """Serve Angular application"""
    if path and os.path.exists(os.path.join(app.static_folder, path)):
        return send_from_directory(app.static_folder, path)
    else:
        return send_from_directory(app.static_folder, "index.html")


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    logger.info("Starting EDHRemixer API on port %s", port)
    app.run(host="0.0.0.0", port=port, debug=False)
