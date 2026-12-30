# EDHRemixer

A web application for managing and optimizing Magic: The Gathering EDH (Elder Dragon Highlander) collections and decks using Moxfield integration.

## Architecture

This application consists of two main components:

### Frontend (Angular SPA)
- Located in `/frontend` directory
- Built with Angular 18
- Provides a clean, user-friendly interface for collection management
- Communicates with the Flask API backend

### Backend (Flask API)
- Located in `/api` directory
- Python Flask REST API
- Handles Moxfield integration
- Processes card shuffling and optimization logic

## Features

- **Deck Redundancy**: Import a Moxfield deck collection, select folders before fetching public decks, and compare card overlap.
- **Collection Management**: Add and manage Moxfield decks and binders
- **Type Classification**: Mark collections as Source or Target
- **Reshuffle Engine**: Optimally redistribute cards between collections
- **Sortable Interface**: Sort collections by name, URL, or type
- **Excel Export**: Download reshuffled collection data as Excel files

## Workflow

1. In **Analyze redundancies**, paste a Moxfield JSON response containing a
   `decks` array, or choose a saved JSON file. Each deck needs a `publicId` and
   `name`; its `folder` is optional. Select folders before loading their public
   card lists. Mainboard, commander, companion, sideboard, and maybeboard cards
   are included. A failed fetch leaves the previous results intact.
2. Filter the decks to inspect independently from the decks to compare. Jaccard
   and quantity-aware cosine similarity exclude basic lands, including Wastes and
   snow-covered basics. Review Jaccard scores of 20% or more; 30% suggests strong
   overlap, although common staples can inflate the score. Matrix colors scale
   to the highest displayed Jaccard score. Repeated-card counts include basics.
   The inspected-deck summary ranks decks by average Jaccard score against
   selected comparison decks, with most- and least-similar ordering. It also
   shows minimum and maximum scores; self-comparisons and basic lands are excluded.
   Select **Clear analysis** to remove the saved results and return to the setup
   cards; the imported collection and selected fetch folders are kept.
3. From a pair's details, add either deck to **Plan deck building**. It is
   initially a source; change its role as needed before running the reshuffle.
   Updating the collection and checking the resulting changes remain manual.
   After a reshuffle, a summary shows card counts by target and source, including
   cards to obtain. The Excel file is downloaded automatically and can be
   downloaded again from the summary. The last summary remains available until
   the page is reloaded.
   Active collections are fetched from Moxfield with up to three concurrent
   requests per reshuffle; allocation still follows the original collection order.
   Successfully fetched card lists are cached in SQLite until **Clear cache**
   is selected for that collection. Clear the cache after changing a deck or
   binder in Moxfield to fetch current cards. Decks with and without sideboards
   are cached separately; clearing a deck removes both variants. A binder is
   cached only after all pages load successfully. Cached data is used for
   reshuffling, not redundancy analysis, and may include outdated prices.
   If Moxfield rejects a fetch, the reshuffle reports the HTTP status and
   affected collection; binder errors also identify the page. A 403 can mean
   the request is blocked or the collection is inaccessible.

To migrate data from the standalone analyzer, choose its
`data\collection.json` to fetch cards again, or `data\decks.json` to restore
and analyze the already-fetched card lists without fetching. The old files are
not changed. Collections, imported metadata, analysis results, and folder
selections are stored in the SQLite database on the server. Public deck requests
are made by that backend and may be blocked by Moxfield.

## Development Setup

### Prerequisites
- Python 3.12+
- Node.js 18+
- npm

### Backend Setup

```bash
cd api
python -m venv .venv
source .venv/bin/activate  # On Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

### Frontend Setup

```bash
cd frontend
npm install
```

### Running Locally

1. Start the Flask API:
```bash
cd api
source .venv/bin/activate
python app.py
```

The API will run on `http://localhost:5000`

2. In another terminal, start the Angular dev server:
```bash
cd frontend
npm start
```

The frontend will run on `http://localhost:4200`

Note: The Angular dev server is configured with a proxy (`proxy.conf.json`) that forwards `/api/*` requests to the Flask backend at `http://localhost:5000`.

## Docker Deployment

### Building and Running with Docker

This application includes a multi-stage Dockerfile that builds both the Angular frontend and Python backend into a single container.

#### Local Docker Build

```bash
docker build -t edh-remixer:latest .
docker run -p 8000:8000 edh-remixer:latest
```

The application will be available at `http://localhost:8000`

#### Using GitHub Container Registry

The application automatically builds and pushes Docker images to GitHub Container Registry (GHCR) on every push to the `main` or `master` branch.

**Pull the latest image:**
```bash
docker login ghcr.io
docker pull ghcr.io/rm2631/edhremixer:latest
docker run -p 8000:8000 ghcr.io/rm2631/edhremixer:latest
```

**Pull a specific version (by commit SHA):**
```bash
docker pull ghcr.io/rm2631/edhremixer:<commit-sha>
docker run -p 8000:8000 ghcr.io/rm2631/edhremixer:<commit-sha>
```

**View build logs:**
Navigate to your repository's **Actions** tab to see Docker build logs and history.

## Deployment on Render

This application is configured for deployment on Render using the `render.yaml` blueprint.

### Deployment Steps

1. Push your code to GitHub
2. Connect your repository to Render
3. Render will automatically detect the `render.yaml` file
4. The build process will:
   - Install Python dependencies
   - Build the Angular application
   - Configure the Flask app to serve the Angular SPA

### Environment Variables

No additional environment variables are required for basic operation. All Moxfield API calls are made server-side.

- `LOG_LEVEL` (optional, default `INFO`) - Console log verbosity (`DEBUG`, `INFO`, `WARNING`, `ERROR`). Outbound calls to Moxfield and EDHRec log a request ID, URL, attempt, status and latency. Binder logs include page progress; failed responses also log selected diagnostic headers. Response bodies and other headers are not logged. `DEBUG` also enables low-level HTTP library logs.

## API Endpoints

- `GET /api/health` - Health check endpoint
- `POST /api/deck-name` - Get deck name from Moxfield URL
  - Body: `{"url": "https://www.moxfield.com/decks/..."}`
- `POST /api/reshuffle` - Process card redistribution
  - Body: Array of collections with `name`, `url`, and `is_source` fields
  - Add `?format=json` to receive the movement summary and base64-encoded Excel workbook.
- `POST /api/cache/clear` - Clear cached card lists for a collection URL
- `POST /api/redundancy/import` - Validate a deck collection extract
- `POST /api/redundancy/deck` - Load one public deck's card lists
- `POST /api/redundancy/analyze` - Compare decks with card lists
- `GET/PUT /api/state/collections` - Load or replace persisted collections
- `GET/PUT /api/state/redundancy` - Load or replace persisted redundancy results
- `GET/PUT /api/state/ui` - Load or replace persisted UI state

## Project Structure

```
EDHRemixer/
├── api/                      # Flask backend
│   ├── app.py               # Main Flask application
│   ├── models/              # Data models
│   ├── services/            # Business logic
│   └── requirements.txt     # Python dependencies
├── frontend/                 # Angular frontend
│   ├── src/
│   │   ├── app/            # Angular components and services
│   │   ├── environments/   # Environment configuration
│   │   └── styles.css      # Global styles
│   ├── angular.json         # Angular CLI configuration
│   └── package.json         # Node dependencies
├── models/                   # Shared models (legacy)
├── services/                 # Shared services (legacy)
├── render.yaml              # Render deployment configuration
├── Dockerfile               # Multi-stage Docker build configuration
├── .github/
│   └── workflows/
│       └── docker-build.yml # GitHub Actions workflow for Docker builds
└── README.md                # This file
```

## Legacy Files

The following files are from the previous Streamlit implementation and are kept for reference:
- `main.py` - Original main application logic
- `test.py` - Test file

## License

This project is licensed under the MIT License.
