# Client examples — DockAnything REST API from any language

Every example renders the same document (`Kontrak Contoh`, one heading +
one paragraph) with a single `POST /api/v1/render` and saves `output.docx`.
Start the server first (`dock serve 8000`), then run one:

| Example | Run |
|---|---|
| JavaScript (Node 18+) | `node render.js [base-url] [output.docx]` |
| Python 3 (stdlib only) | `python3 render.py [base-url] [output.docx]` |
| PHP 7+ (no ext-curl) | `php render.php [base-url] [output.docx]` |
| Go (stdlib only) | `go run render.go [base-url] [output.docx]` |
| cURL | `./render.sh [base-url] [output.docx]` |

Base URL defaults to `http://127.0.0.1:8000` (or `DOCK_API_URL`). Against
a server with tenant keys (`dock keys create`), pass the key via
`DOCK_API_KEY` — every example sends it as `Authorization: Bearer`.

The machine-readable contract is `GET /api/v1/openapi.json` — generate a
client from it instead of reading prose. The five examples are verified by
`tests/openapi.test.mjs`: JS, Python, and cURL run for real against a live
server; PHP and Go are verified by replaying the exact request they encode
(PHP/Go runtimes are not installed in this environment — see the test).
