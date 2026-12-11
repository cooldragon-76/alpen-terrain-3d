"""Lokaler HTTP-Server für ALPEN 3D.

Bindet strikt an 127.0.0.1, schützt vor Pfad-Traversal sowie Zugriff auf
versteckte Dateien oder Verzeichnisauflistungen und liefert statische Assets
mit expliziten UTF-8-MIME-Typen aus.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Final
from urllib.parse import unquote

HOST: Final[str] = "127.0.0.1"
DEFAULT_PORT: Final[int] = 8102
APP_NAME: Final[str] = "ALPEN 3D"
APP_VERSION: Final[str] = "1.0.0"
ROOT_DIR: Final[Path] = Path(__file__).resolve().parent

MIME_TYPES: Final[dict[str, str]] = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".ico": "image/x-icon",
    ".obj": "text/plain; charset=utf-8",
    ".md": "text/plain; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".woff2": "font/woff2",
}

BLOCKED_TOP_LEVEL: Final[frozenset[str]] = frozenset(
    {
        "tests",
        "server.py",
        "start.bat",
        "start.sh",
        "vercel.json",
    }
)

BLOCKED_SUFFIXES: Final[frozenset[str]] = frozenset(
    {
        ".py",
        ".pyc",
        ".pyo",
        ".pyd",
        ".bat",
        ".sh",
    }
)

SECURITY_HEADERS: Final[tuple[tuple[str, str], ...]] = (
    ("X-Content-Type-Options", "nosniff"),
    ("Referrer-Policy", "no-referrer"),
    ("X-Frame-Options", "SAMEORIGIN"),
    ("Cache-Control", "no-cache"),
)


def _has_forbidden_segments(parts: tuple[str, ...] | list[str]) -> bool:
    """Prüft Pfadsegmente auf versteckte Pfade, Traversal und gesperrte Ziele."""
    if not parts:
        return False

    if parts[0].lower() in BLOCKED_TOP_LEVEL:
        return True

    for segment in parts:
        lower = segment.lower()
        if segment in (".", "..") or segment.startswith("."):
            return True
        if segment.endswith((".", " ")):
            return True
        if lower == "__pycache__":
            return True

    last_suffix = Path(parts[-1]).suffix.lower()
    if last_suffix in BLOCKED_SUFFIXES:
        return True

    return False


def _extract_raw_path(raw_url_path: str) -> str:
    """Extrahiert den Pfadteil vor Query und Fragment ohne Authority-Interpretation."""
    return raw_url_path.split("#", 1)[0].split("?", 1)[0]


def _decode_variants(raw_path: str, max_rounds: int = 4) -> list[str]:
    """Erzeugt schrittweise URL-dekodierte Varianten zur Erkennung mehrfacher Kodierung."""
    variants = [raw_path]
    current = raw_path
    for _ in range(max_rounds):
        nxt = unquote(current)
        if nxt == current:
            break
        variants.append(nxt)
        current = nxt
    return variants


def resolve_safe_path(raw_url_path: str, root_dir: Path) -> tuple[Path | None, int]:
    """Löst einen HTTP-Pfad sicher innerhalb von root_dir auf.

    Gibt (Path, 200) bei gültiger Datei zurück, sonst (None, 403|404).
    """
    parsed_path = _extract_raw_path(raw_url_path)
    variants = _decode_variants(parsed_path)

    for variant in variants:
        if variant.startswith("//"):
            return None, HTTPStatus.FORBIDDEN
        if "\x00" in variant or "\\" in variant or ":" in variant:
            return None, HTTPStatus.FORBIDDEN
        split_parts = variant.split("/")
        if ".." in split_parts or "." in split_parts:
            return None, HTTPStatus.FORBIDDEN

    decoded = variants[-1]
    if decoded != "/" and decoded.endswith("/"):
        return None, HTTPStatus.FORBIDDEN

    root_resolved = root_dir.resolve()

    if decoded in ("", "/"):
        segments = ["index.html"]
    else:
        segments = [seg for seg in decoded.split("/") if seg]
        if not segments:
            segments = ["index.html"]

    if _has_forbidden_segments(segments):
        return None, HTTPStatus.FORBIDDEN

    try:
        candidate = root_resolved.joinpath(*segments).resolve()
    except (OSError, ValueError):
        return None, HTTPStatus.FORBIDDEN

    if not candidate.is_relative_to(root_resolved):
        return None, HTTPStatus.FORBIDDEN

    rel_parts = candidate.relative_to(root_resolved).parts
    if _has_forbidden_segments(rel_parts):
        return None, HTTPStatus.FORBIDDEN

    if not candidate.exists():
        return None, HTTPStatus.NOT_FOUND

    if not candidate.is_file():
        return None, HTTPStatus.FORBIDDEN

    return candidate, HTTPStatus.OK


class AlpenHTTPServer(ThreadingHTTPServer):
    """ThreadingHTTPServer mit strikter Localhost-Bindung und Root-Verzeichnis."""

    allow_reuse_address = True
    daemon_threads = True

    def __init__(
        self,
        server_address: tuple[str, int],
        handler_class: type[BaseHTTPRequestHandler],
        *,
        root_dir: Path = ROOT_DIR,
        quiet: bool = False,
    ) -> None:
        host, port = server_address
        if host != HOST:
            raise ValueError(f"Ungültige Bind-Adresse: {host}. Nur {HOST} ist erlaubt.")
        self.root_dir = root_dir.resolve()
        self.quiet = quiet
        super().__init__((HOST, port), handler_class)


class AlpenRequestHandler(BaseHTTPRequestHandler):
    """HTTP-Handler für ALPEN 3D mit striktem Pfadschutz und Health-Endpoint."""

    protocol_version = "HTTP/1.1"
    server_version = "ALPEN-HTTP/1.0"
    sys_version = ""

    def log_message(self, format: str, *args: object) -> None:
        if getattr(self.server, "quiet", False):
            return
        message = format % args
        sys.stdout.write(f"[{self.log_date_time_string()}] {message}\n")
        sys.stdout.flush()

    def _send_security_headers(self) -> None:
        for name, value in SECURITY_HEADERS:
            self.send_header(name, value)

    def _send_bytes(
        self,
        status: int,
        content_type: str,
        payload: bytes,
        *,
        head_only: bool = False,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self._send_security_headers()
        self.end_headers()
        if not head_only and payload:
            try:
                self.wfile.write(payload)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def _send_json(
        self,
        status: int,
        data: dict[str, object],
        *,
        head_only: bool = False,
    ) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self._send_bytes(
            status,
            "application/json; charset=utf-8",
            body,
            head_only=head_only,
        )

    def _send_error_text(
        self,
        status: int,
        message: str,
        *,
        head_only: bool = False,
    ) -> None:
        body = f"{status} {message}\n".encode("utf-8")
        self._send_bytes(
            status,
            "text/plain; charset=utf-8",
            body,
            head_only=head_only,
        )

    def _handle_request(self, *, head_only: bool) -> None:
        parsed_path = _extract_raw_path(self.path)

        if parsed_path == "/api/health":
            self._send_json(
                HTTPStatus.OK,
                {
                    "status": "ok",
                    "app": APP_NAME,
                    "version": APP_VERSION,
                },
                head_only=head_only,
            )
            return

        root_dir: Path = getattr(self.server, "root_dir", ROOT_DIR)
        target, status = resolve_safe_path(self.path, root_dir)

        if target is None:
            if status == HTTPStatus.FORBIDDEN:
                self._send_error_text(
                    HTTPStatus.FORBIDDEN,
                    "Zugriff verweigert",
                    head_only=head_only,
                )
            else:
                self._send_error_text(
                    HTTPStatus.NOT_FOUND,
                    "Nicht gefunden",
                    head_only=head_only,
                )
            return

        mime_type = MIME_TYPES.get(target.suffix.lower(), "application/octet-stream")
        try:
            payload = target.read_bytes()
        except OSError:
            self._send_error_text(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                "Lesefehler",
                head_only=head_only,
            )
            return

        self._send_bytes(HTTPStatus.OK, mime_type, payload, head_only=head_only)

    def do_GET(self) -> None:
        self._handle_request(head_only=False)

    def do_HEAD(self) -> None:
        self._handle_request(head_only=True)


def parse_port(raw_value: str) -> int:
    """Validiert eine Port-Nummer zwischen 1 und 65535."""
    try:
        port = int(raw_value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"Ungültiger Port: {raw_value}") from exc
    if not (1 <= port <= 65535):
        raise argparse.ArgumentTypeError(
            f"Port ausserhalb des Bereichs 1..65535: {port}"
        )
    return port


def resolve_default_port() -> int:
    """Liest den Standard-Port aus der Umgebungsvariable PORT oder nutzt 8102."""
    env_port = os.environ.get("PORT", "").strip()
    if not env_port:
        return DEFAULT_PORT
    try:
        return parse_port(env_port)
    except argparse.ArgumentTypeError:
        return DEFAULT_PORT


def create_server(
    port: int = DEFAULT_PORT,
    *,
    root_dir: Path = ROOT_DIR,
    quiet: bool = False,
) -> AlpenHTTPServer:
    """Erstellt eine ALPEN-HTTP-Server-Instanz gebunden an 127.0.0.1."""
    if not (0 <= port <= 65535):
        raise ValueError(f"Port ausserhalb des Bereichs 0..65535: {port}")
    return AlpenHTTPServer(
        (HOST, port),
        AlpenRequestHandler,
        root_dir=root_dir,
        quiet=quiet,
    )


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="server.py",
        description="Lokaler HTTP-Server für ALPEN 3D (strikt auf 127.0.0.1).",
    )
    parser.add_argument(
        "--port",
        type=parse_port,
        default=resolve_default_port(),
        help=f"Lokaler TCP-Port (Standard: {DEFAULT_PORT} oder Umgebungsvariable PORT).",
    )
    parser.add_argument(
        "--open",
        action="store_true",
        dest="open_browser",
        help="Öffnet die Adresse nach dem Start im Standardbrowser.",
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="Unterdrückt einzelne Zugriffsprotokolle.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)

    try:
        httpd = create_server(port=args.port, root_dir=ROOT_DIR, quiet=args.quiet)
    except OSError as exc:
        sys.stderr.write(f"Fehler beim Start auf {HOST}:{args.port}: {exc}\n")
        return 1

    actual_port = httpd.server_address[1]
    url = f"http://{HOST}:{actual_port}/"

    sys.stdout.write(f"{APP_NAME} v{APP_VERSION} aktiv unter {url}\n")
    sys.stdout.write(f"Healthcheck: {url}api/health\n")
    sys.stdout.write("Beenden mit Ctrl+C.\n")
    sys.stdout.flush()

    timer: threading.Timer | None = None
    if args.open_browser:
        timer = threading.Timer(0.25, webbrowser.open, args=(url,))
        timer.daemon = True
        timer.start()

    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        sys.stdout.write("\nServer wird beendet.\n")
    finally:
        if timer is not None:
            timer.cancel()
        httpd.server_close()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
