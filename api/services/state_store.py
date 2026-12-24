import json
import os
import sqlite3
from pathlib import Path


DEFAULT_DB_PATH = Path(__file__).resolve().parent.parent / "data" / "edhremixer.db"


class StateStore:
    def __init__(self, db_path=None):
        self.db_path = Path(db_path or os.environ.get("EDHREMIXER_DB_PATH", DEFAULT_DB_PATH))
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.initialize()

    def connect(self):
        connection = sqlite3.connect(self.db_path, timeout=30)
        connection.row_factory = sqlite3.Row
        return connection

    def initialize(self):
        with self.connect() as connection:
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS collections (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    url TEXT NOT NULL,
                    is_source INTEGER NOT NULL,
                    priority INTEGER NOT NULL,
                    active INTEGER NOT NULL,
                    include_sideboard INTEGER NOT NULL,
                    sort_order INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS redundancy_state (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    collection_json TEXT NOT NULL,
                    report_json TEXT,
                    fetch_folders_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );

                CREATE TABLE IF NOT EXISTS ui_state (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                """
            )

    def get_collections(self):
        with self.connect() as connection:
            rows = connection.execute(
                "SELECT * FROM collections ORDER BY sort_order, name"
            ).fetchall()
        return [
            {
                "id": row["id"],
                "name": row["name"],
                "url": row["url"],
                "is_source": bool(row["is_source"]),
                "priority": row["priority"],
                "active": bool(row["active"]),
                "include_sideboard": bool(row["include_sideboard"]),
            }
            for row in rows
        ]

    def replace_collections(self, collections):
        with self.connect() as connection:
            connection.execute("DELETE FROM collections")
            connection.executemany(
                """
                INSERT INTO collections
                    (id, name, url, is_source, priority, active, include_sideboard, sort_order)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        collection.get("id") or f"collection-{index}",
                        collection["name"],
                        collection["url"],
                        int(collection["is_source"]),
                        int(collection.get("priority", 3)),
                        int(collection.get("active", True)),
                        int(collection.get("include_sideboard", False)),
                        index,
                    )
                    for index, collection in enumerate(collections)
                ],
            )

    def get_redundancy_state(self):
        with self.connect() as connection:
            row = connection.execute(
                "SELECT * FROM redundancy_state WHERE id = 1"
            ).fetchone()
        if not row:
            return {"collection": [], "report": None, "fetchFolders": []}
        return {
            "collection": json.loads(row["collection_json"]),
            "report": json.loads(row["report_json"]) if row["report_json"] else None,
            "fetchFolders": json.loads(row["fetch_folders_json"]),
        }

    def save_redundancy_state(self, state):
        with self.connect() as connection:
            connection.execute(
                """
                INSERT INTO redundancy_state
                    (id, collection_json, report_json, fetch_folders_json)
                VALUES (1, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    collection_json = excluded.collection_json,
                    report_json = excluded.report_json,
                    fetch_folders_json = excluded.fetch_folders_json,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (
                    json.dumps(state.get("collection", [])),
                    json.dumps(state["report"]) if state.get("report") is not None else None,
                    json.dumps(state.get("fetchFolders", [])),
                ),
            )

    def get_ui_state(self):
        with self.connect() as connection:
            rows = connection.execute("SELECT key, value_json FROM ui_state").fetchall()
        return {row["key"]: json.loads(row["value_json"]) for row in rows}

    def save_ui_state(self, state):
        with self.connect() as connection:
            connection.executemany(
                """
                INSERT INTO ui_state (key, value_json)
                VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value_json = excluded.value_json,
                    updated_at = CURRENT_TIMESTAMP
                """,
                [(key, json.dumps(value)) for key, value in state.items()],
            )
