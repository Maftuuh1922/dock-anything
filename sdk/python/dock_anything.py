"""
DockAnything Python SDK — Zero Dependencies, Zero Containers.

Runs the full DockAnything OOXML Document API from Python 3 without Docker,
without LibreOffice, and without any pip packages:

  - Stdio mode (default, zero ports / zero server): spawns `dock rpc` over stdin/stdout.
  - HTTP mode (remote server): pass `url="http://127.0.0.1:8000"`.

Example:
    from dock_anything import DockClient

    with DockClient() as client:
        doc = client.create(title="Service Agreement", paragraphs=["Payment is due in 60 days."])
        doc.set_mode("suggesting")
        hits = doc.query_match(select={"type": "text", "pattern": "60 days"}, require="first")
        receipt = doc.replace(target=hits["items"][0]["target"], text="30 days")
        doc.save("agreement-reviewed.docx")
"""

from __future__ import annotations

import base64
import json
import os
import shutil
import subprocess
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Union


class DockError(RuntimeError):
    def __init__(self, message: str, code: str = "ERROR", data: Any = None):
        super().__init__(message)
        self.code = code
        self.data = data


def _default_rpc_command() -> List[str]:
    env_bin = os.environ.get("DOCK_BIN")
    if env_bin and os.path.isfile(env_bin):
        return [env_bin]
    env_cmd = os.environ.get("DOCK_RPC_CMD")
    if env_cmd:
        return env_cmd.split()
    native_bin = Path(__file__).resolve().parents[2] / "dist" / ("dock-rpc.exe" if os.name == "nt" else "dock-rpc")
    if native_bin.exists() and os.access(native_bin, os.X_OK):
        return [str(native_bin)]
    repo_bin = Path(__file__).resolve().parents[2] / "bin" / "dock.js"
    if repo_bin.exists():
        return [shutil.which("node") or "node", str(repo_bin), "rpc"]
    dock_bin = shutil.which("dock") or shutil.which("dock-anything")
    if dock_bin:
        return [dock_bin, "rpc"]
    raise DockError("Could not find `dock` binary or Node.js bin/dock.js (install with `npm i -g dock-anything`)")


class DockDocument:
    """Stateful handle to an open OOXML document."""

    def __init__(self, client: "DockClient", doc_id: str, meta: Dict[str, Any]):
        self._client = client
        self.doc_id = doc_id
        self.revision = meta.get("revision", 1)
        self.mode = meta.get("mode", "editing")

    def _call(self, method: str, params: Optional[Dict[str, Any]] = None) -> Any:
        payload = {"docId": self.doc_id}
        if params:
            payload.update(params)
        res = self._client.call(method, payload)
        if isinstance(res, dict) and "revision" in res:
            self.revision = res["revision"]
        if isinstance(res, dict) and "mode" in res and method == "doc.setMode":
            self.mode = res["mode"]
        return res

    def stats(self) -> Dict[str, Any]:
        return self._call("doc.stats")

    def set_mode(self, mode: str) -> Dict[str, Any]:
        return self._call("doc.setMode", {"mode": mode})

    def set_author(self, author: str) -> Dict[str, Any]:
        return self._call("doc.setAuthor", {"author": author})

    def query_match(self, select: Dict[str, Any], require: str = "all") -> Dict[str, Any]:
        return self._call("doc.query.match", {"select": select, "require": require})

    def replace(self, target: Dict[str, Any], text: str, change_mode: Optional[str] = None,
                author: Optional[str] = None, allow_stale: bool = False) -> Dict[str, Any]:
        p: Dict[str, Any] = {"target": target, "text": text, "allowStale": allow_stale}
        if change_mode:
            p["changeMode"] = change_mode
        if author:
            p["author"] = author
        return self._call("doc.replace", p)

    def insert(self, *, text: Optional[str] = None, markdown: Optional[str] = None,
               html: Optional[str] = None, target: Optional[Dict[str, Any]] = None,
               after_block_id: Optional[str] = None, position: str = "after",
               style: Optional[str] = None, change_mode: Optional[str] = None) -> Dict[str, Any]:
        p: Dict[str, Any] = {"position": position}
        if text is not None:
            p["text"] = text
        if markdown is not None:
            p["markdown"] = markdown
        if html is not None:
            p["html"] = html
        if target is not None:
            p["target"] = target
        if after_block_id is not None:
            p["afterBlockId"] = after_block_id
        if style is not None:
            p["style"] = style
        if change_mode is not None:
            p["changeMode"] = change_mode
        return self._call("doc.insert", p)

    def delete(self, target: Dict[str, Any], change_mode: Optional[str] = None) -> Dict[str, Any]:
        p: Dict[str, Any] = {"target": target}
        if change_mode:
            p["changeMode"] = change_mode
        return self._call("doc.delete", p)

    def format(self, target: Dict[str, Any], **attrs: Any) -> Dict[str, Any]:
        return self._call("doc.format", {"target": target, **attrs})

    def plan(self, ops: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
        return self._call("doc.plan", {"ops": list(ops)})

    def apply_plan(self, ops: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
        return self._call("doc.applyPlan", {"ops": list(ops)})

    # Tracked changes
    def list_tracked_changes(self) -> List[Dict[str, Any]]:
        return self._call("doc.trackChanges.list")["items"]

    def decide_tracked_change(self, change_id: str, decision: str) -> Dict[str, Any]:
        return self._call("doc.trackChanges.decide", {"id": change_id, "decision": decision})

    def accept_all_changes(self) -> Dict[str, Any]:
        return self._call("doc.trackChanges.acceptAll")

    def reject_all_changes(self) -> Dict[str, Any]:
        return self._call("doc.trackChanges.rejectAll")

    # Threaded comments
    def list_comments(self, include_resolved: bool = True) -> List[Dict[str, Any]]:
        return self._call("doc.comments.list", {"includeResolved": include_resolved})["items"]

    def add_comment(self, text: str, block_id: Optional[str] = None,
                    target: Optional[Dict[str, Any]] = None, author: Optional[str] = None) -> Dict[str, Any]:
        p: Dict[str, Any] = {"text": text}
        if block_id:
            p["blockId"] = block_id
        if target:
            p["target"] = target
        if author:
            p["author"] = author
        return self._call("doc.comments.add", p)

    def reply_comment(self, comment_id: int, text: str, author: Optional[str] = None) -> Dict[str, Any]:
        p: Dict[str, Any] = {"commentId": comment_id, "text": text}
        if author:
            p["author"] = author
        return self._call("doc.comments.reply", p)

    def resolve_comment(self, comment_id: int, resolved: bool = True) -> Dict[str, Any]:
        return self._call("doc.comments.resolve", {"commentId": comment_id, "resolved": resolved})

    # Content Controls (SDT fields)
    def list_fields(self) -> List[Dict[str, Any]]:
        return self._call("doc.fields.list")["items"]

    def create_field(self, block_id: str, tag: str, alias: Optional[str] = None,
                     lock: str = "unlocked", value: Optional[str] = None) -> Dict[str, Any]:
        p: Dict[str, Any] = {"blockId": block_id, "tag": tag, "lock": lock}
        if alias:
            p["alias"] = alias
        if value is not None:
            p["value"] = value
        return self._call("doc.fields.create", p)

    def set_field(self, tag: str, value: str, change_mode: Optional[str] = None, force: bool = False) -> Dict[str, Any]:
        p: Dict[str, Any] = {"tag": tag, "value": value, "force": force}
        if change_mode:
            p["changeMode"] = change_mode
        return self._call("doc.fields.set", p)

    def lock_field(self, tag: str, lock: str) -> Dict[str, Any]:
        return self._call("doc.fields.lock", {"tag": tag, "lock": lock})

    # Tables
    def list_tables(self) -> List[Dict[str, Any]]:
        return self._call("doc.tables.list")["items"]

    def add_table_row(self, table_id: str, cells: Optional[Sequence[str]] = None,
                      after_row: Optional[int] = None) -> Dict[str, Any]:
        p: Dict[str, Any] = {"tableId": table_id}
        if cells is not None:
            p["cells"] = list(cells)
        if after_row is not None:
            p["afterRow"] = after_row
        return self._call("doc.tables.addRow", p)

    def set_table_cell(self, table_id: str, row: int, col: int, text: str,
                       change_mode: Optional[str] = None) -> Dict[str, Any]:
        p: Dict[str, Any] = {"tableId": table_id, "row": row, "col": col, "text": text}
        if change_mode:
            p["changeMode"] = change_mode
        return self._call("doc.tables.setCell", p)

    def apply_table_style(self, table_id: str, style: str = "striped") -> Dict[str, Any]:
        return self._call("doc.tables.applyStyle", {"tableId": table_id, "style": style})

    # Watermark & Bookmarks & Compare
    def set_watermark(self, text: str, color: str = "#cbd5e1", opacity: float = 0.35,
                      diagonal: bool = True) -> Dict[str, Any]:
        return self._call("doc.watermark.set", {"text": text, "color": color, "opacity": opacity, "diagonal": diagonal})

    def remove_watermark(self) -> Dict[str, Any]:
        return self._call("doc.watermark.remove")

    def add_bookmark(self, block_id: str, name: str) -> Dict[str, Any]:
        return self._call("doc.bookmarks.add", {"blockId": block_id, "name": name})

    def compare_with(self, other: Union["DockDocument", str, Path, bytes], author: Optional[str] = None) -> Dict[str, Any]:
        p: Dict[str, Any] = {}
        if author:
            p["author"] = author
        if isinstance(other, DockDocument):
            p["otherDocId"] = other.doc_id
        elif isinstance(other, (bytes, bytearray)):
            p["otherBytesBase64"] = base64.b64encode(bytes(other)).decode("ascii")
        else:
            p["otherFile"] = str(Path(other).resolve())
        return self._call("doc.compare", p)

    # Mail-Merge Template Engine & Cryptographic Audit Seal
    def render_template(self, data: Dict[str, Any], keep_unresolved: bool = False) -> Dict[str, Any]:
        return self._call("doc.renderTemplate", {"data": data, "keepUnresolved": keep_unresolved})

    def seal_sign(self, signer: Optional[str] = None, note: Optional[str] = None,
                  private_key_pem: Optional[str] = None, public_key_pem: Optional[str] = None) -> Dict[str, Any]:
        p: Dict[str, Any] = {}
        if signer:
            p["signer"] = signer
        if note:
            p["note"] = note
        if private_key_pem:
            p["privateKeyPem"] = private_key_pem
        if public_key_pem:
            p["publicKeyPem"] = public_key_pem
        return self._call("doc.seal.sign", p)

    def seal_verify(self, public_key_pem: Optional[str] = None) -> Dict[str, Any]:
        p: Dict[str, Any] = {}
        if public_key_pem:
            p["publicKeyPem"] = public_key_pem
        return self._call("doc.seal.verify", p)

    def seal_get(self) -> Optional[Dict[str, Any]]:
        return self._call("doc.seal.get").get("seal")

    # Export & Save
    def export_pdf(self, title: Optional[str] = None, author: Optional[str] = None) -> bytes:
        p: Dict[str, Any] = {"format": "pdf"}
        if title:
            p["title"] = title
        if author:
            p["author"] = author
        res = self._call("doc.export", p)
        return base64.b64decode(res["bytesBase64"])

    def export_docx(self) -> bytes:
        res = self._call("doc.export", {"format": "docx"})
        return base64.b64decode(res["bytesBase64"])

    def export_text(self) -> str:
        return self._call("doc.export", {"format": "text"})["content"]

    def export_markdown(self) -> str:
        return self._call("doc.export", {"format": "markdown"})["content"]

    def export_html(self) -> str:
        return self._call("doc.export", {"format": "html"})["content"]

    def save(self, out: Optional[Union[str, Path]] = None) -> Dict[str, Any]:
        if out is not None:
            return self._call("doc.save", {"out": str(Path(out).resolve())})
        return self._call("doc.save", {"returnBase64": True})

    def close(self) -> Dict[str, Any]:
        return self._call("doc.close")


class DockClient:
    """Zero-container DockAnything client (stdio `dock rpc` or HTTP REST)."""

    def __init__(self, *, url: Optional[str] = None, api_key: Optional[str] = None,
                 command: Optional[Sequence[str]] = None, dock_cmd: Optional[Sequence[str]] = None, workspace: Optional[str] = None,
                 author: str = "DockAnything Python"):
        self.url = url.rstrip("/") if url else None
        self.api_key = api_key
        self.author = author
        self.workspace = workspace
        self._cmd = list(command or dock_cmd) if (command or dock_cmd) else None
        self._proc: Optional[subprocess.Popen] = None
        self._req_id = 0

    def _ensure_proc(self) -> subprocess.Popen:
        if self._proc is None or self._proc.poll() is not None:
            cmd = self._cmd or _default_rpc_command()
            if self.workspace:
                cmd = [*cmd, self.workspace]
            self._proc = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                bufsize=1,
            )
        return self._proc

    def call(self, method: str, params: Optional[Dict[str, Any]] = None) -> Any:
        self._req_id += 1
        req = {"jsonrpc": "2.0", "id": self._req_id, "method": method, "params": params or {}}
        if self.url:
            headers = {"Content-Type": "application/json"}
            if self.api_key:
                headers["Authorization"] = f"Bearer {self.api_key}"
            http_req = urllib.request.Request(
                f"{self.url}/api/v1/doc-api",
                data=json.dumps(req).encode("utf-8"),
                headers=headers,
                method="POST",
            )
            try:
                with urllib.request.urlopen(http_req, timeout=60) as resp:
                    body = json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as exc:
                raw = exc.read().decode("utf-8", errors="replace")
                try:
                    body = json.loads(raw)
                except Exception:
                    raise DockError(f"HTTP {exc.code}: {raw}")
        else:
            proc = self._ensure_proc()
            assert proc.stdin and proc.stdout
            proc.stdin.write(json.dumps(req) + "\n")
            proc.stdin.flush()
            line = proc.stdout.readline()
            if not line:
                err_txt = proc.stderr.read() if proc.stderr else ""
                raise DockError(f"dock rpc exited unexpectedly: {err_txt}")
            body = json.loads(line)

        if "error" in body and body["error"]:
            err = body["error"]
            code = (err.get("data") or {}).get("code", "RPC_ERROR")
            raise DockError(err.get("message", "RPC error"), code=code, data=err.get("data"))
        return body.get("result")

    def ping(self) -> Dict[str, Any]:
        return self.call("system.ping")

    def capabilities(self) -> Dict[str, Any]:
        return self.call("system.capabilities")

    def create(self, *, title: Optional[str] = None, paragraphs: Optional[Sequence[str]] = None,
               page: str = "A4", mode: str = "editing", author: Optional[str] = None) -> DockDocument:
        p: Dict[str, Any] = {"page": page, "documentMode": mode, "author": author or self.author}
        if title is not None:
            p["title"] = title
        if paragraphs is not None:
            p["paragraphs"] = list(paragraphs)
        res = self.call("doc.create", p)
        return DockDocument(self, res["docId"], res)

    def open(self, source: Union[str, Path, bytes], *, mode: str = "editing",
             author: Optional[str] = None) -> DockDocument:
        p: Dict[str, Any] = {"documentMode": mode, "author": author or self.author}
        if isinstance(source, (bytes, bytearray)):
            p["bytesBase64"] = base64.b64encode(bytes(source)).decode("ascii")
        else:
            p["file"] = str(Path(source).resolve())
        res = self.call("doc.open", p)
        return DockDocument(self, res["docId"], res)

    def close(self) -> None:
        if self._proc is not None:
            try:
                if self._proc.stdin:
                    self._proc.stdin.close()
                self._proc.wait(timeout=3)
            except Exception:
                self._proc.kill()
            finally:
                self._proc = None

    def __enter__(self) -> "DockClient":
        return self

    def __exit__(self, *args: Any) -> None:
        self.close()
