"""Automatisierte End-to-End-Testsuite für ALPEN 3D.

Prüft:
1. Lokalen HTTP-Server (Bindung an 127.0.0.1, /api/health, MIME-Typen, Header, Pfadschutz).
2. Statische Asset-Referenzen und vollständigen ES-Modul-Import-/Export-Graphen inklusive SPEC.md-Vertrag.
3. Sprach-, Sicherheits-, Design- und ResizeObserver-Guardrails.
4. Projekt- und Deployment-Konfiguration (vercel.json, start.bat, start.sh, .gitignore, README.md).
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import re
import sys
import threading
import unittest
from pathlib import Path
from typing import NamedTuple
from unittest import mock

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import server  # noqa: E402

REQUIRED_MODULES: tuple[str, ...] = (
    "src/engine/math3d.js",
    "src/engine/terrain.js",
    "src/engine/routing.js",
    "src/engine/camera.js",
    "src/engine/webglRenderer.js",
    "src/engine/exporters.js",
    "src/ui/icons.js",
    "src/ui/profileChart.js",
    "src/ui/app.js",
)

REQUIRED_EXPORTS: dict[str, set[str]] = {
    "src/engine/math3d.js": {
        "vec3",
        "add3",
        "sub3",
        "scale3",
        "dot3",
        "cross3",
        "len3",
        "norm3",
        "clamp",
        "lerp",
        "mat4Identity",
        "mat4Multiply",
        "mat4Perspective",
        "mat4LookAt",
        "mat4Invert",
        "projectPoint",
        "unprojectRay",
    },
    "src/engine/terrain.js": {
        "TERRAIN_PRESETS",
        "TerrainModel",
    },
    "src/engine/routing.js": {
        "computeAlpineRoute",
        "formatDuration",
    },
    "src/engine/camera.js": {
        "AlpineCamera",
    },
    "src/engine/webglRenderer.js": {
        "AlpineRenderer",
    },
    "src/engine/exporters.js": {
        "exportTerrainOBJ",
        "exportProfileSVG",
        "exportPosterPNG",
        "triggerDownload",
    },
    "src/ui/icons.js": {
        "icon",
    },
    "src/ui/profileChart.js": {
        "ElevationProfileChart",
    },
}


class Token(NamedTuple):
    kind: str  # 'id' | 'str' | 'punc' | 'num'
    value: str
    line: int


class ImportRef(NamedTuple):
    specifier: str
    named: tuple[str, ...]
    needs_default: bool
    is_namespace: bool
    line: int


class ModuleInfo(NamedTuple):
    imports: list[ImportRef]
    local_exports: set[str]
    reexport_named: list[tuple[str, str, str, int]]  # (spec, orig, exported_as, line)
    reexport_all: list[tuple[str, int]]  # (spec, line)


REGEX_PREV_KEYWORDS = frozenset(
    {
        "return",
        "throw",
        "case",
        "in",
        "of",
        "typeof",
        "void",
        "delete",
        "new",
        "yield",
        "await",
        "else",
        "do",
    }
)

REGEX_PREV_PUNCS = frozenset(
    {
        "(",
        "[",
        "{",
        ",",
        ";",
        ":",
        "=",
        "!",
        "?",
        "&",
        "|",
        "^",
        "+",
        "-",
        "*",
        "%",
        "<",
        ">",
        "~",
        "=>",
    }
)

NON_HANDLER_IDENTIFIERS = frozenset(
    {
        "this",
        "window",
        "globalThis",
        "self",
        "document",
        "bind",
        "call",
        "apply",
        "function",
        "async",
        "return",
        "if",
        "else",
        "const",
        "let",
        "var",
        "entries",
        "entry",
        "observer",
        "new",
        "true",
        "false",
        "null",
        "undefined",
    }
)


def strip_js_comments(source: str) -> str:
    """Entfernt // und /* */ Kommentare, ohne Strings oder Template-Literale zu beschädigen."""
    out: list[str] = []
    i = 0
    n = len(source)
    in_quote: str | None = None
    in_template = False
    template_expr_depth: list[int] = []

    while i < n:
        ch = source[i]
        nxt = source[i + 1] if i + 1 < n else ""

        if in_quote is not None:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(nxt)
                i += 2
                continue
            if ch == in_quote:
                in_quote = None
            i += 1
            continue

        if in_template:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(nxt)
                i += 2
                continue
            if ch == "`":
                in_template = False
                i += 1
                continue
            if ch == "$" and nxt == "{":
                out.append("{")
                in_template = False
                template_expr_depth.append(1)
                i += 2
                continue
            i += 1
            continue

        if ch == "/" and nxt == "/":
            i += 2
            while i < n and source[i] != "\n":
                i += 1
            continue

        if ch == "/" and nxt == "*":
            i += 2
            while i + 1 < n and not (source[i] == "*" and source[i + 1] == "/"):
                if source[i] == "\n":
                    out.append("\n")
                i += 1
            i += 2
            continue

        if ch in ("'", '"'):
            in_quote = ch
            out.append(ch)
            i += 1
            continue

        if ch == "`":
            in_template = True
            out.append(ch)
            i += 1
            continue

        if template_expr_depth:
            if ch == "{":
                template_expr_depth[-1] += 1
            elif ch == "}":
                template_expr_depth[-1] -= 1
                if template_expr_depth[-1] == 0:
                    template_expr_depth.pop()
                    in_template = True

        out.append(ch)
        i += 1

    return "".join(out)


def strip_css_comments(source: str) -> str:
    """Entfernt /* ... */ Kommentare aus CSS."""
    return re.sub(r"/\*.*?\*/", "", source, flags=re.DOTALL)


def tokenize_js(source: str) -> list[Token]:
    """Leichtgewichtiger JS-Tokenizer für präzises Import/Export- und AST-Parsing."""
    tokens: list[Token] = []
    i = 0
    n = len(source)
    line = 1

    def can_start_regex() -> bool:
        if not tokens:
            return True
        prev = tokens[-1]
        if prev.kind == "id" and prev.value in REGEX_PREV_KEYWORDS:
            return True
        if prev.kind == "punc" and prev.value in REGEX_PREV_PUNCS:
            return True
        return False

    while i < n:
        ch = source[i]
        nxt = source[i + 1] if i + 1 < n else ""

        if ch in " \t\r\f\v":
            i += 1
            continue
        if ch == "\n":
            line += 1
            i += 1
            continue

        # Line comment
        if ch == "/" and nxt == "/":
            i += 2
            while i < n and source[i] != "\n":
                i += 1
            continue

        # Block comment
        if ch == "/" and nxt == "*":
            i += 2
            while i + 1 < n and not (source[i] == "*" and source[i + 1] == "/"):
                if source[i] == "\n":
                    line += 1
                i += 1
            i += 2
            continue

        # String literal
        if ch in ("'", '"'):
            quote = ch
            start_line = line
            i += 1
            buf: list[str] = []
            while i < n:
                c = source[i]
                if c == "\\" and i + 1 < n:
                    buf.append(source[i + 1])
                    if source[i + 1] == "\n":
                        line += 1
                    i += 2
                    continue
                if c == quote:
                    i += 1
                    break
                if c == "\n":
                    line += 1
                buf.append(c)
                i += 1
            tokens.append(Token("str", "".join(buf), start_line))
            continue

        # Template literal (unterstützt verschachtelte `${...}`-Ausdrücke)
        if ch == "`":
            start_line = line
            i += 1
            in_tpl = True
            expr_depths: list[int] = []
            while i < n:
                c = source[i]
                c_next = source[i + 1] if i + 1 < n else ""
                if in_tpl:
                    if c == "\\" and i + 1 < n:
                        if c_next == "\n":
                            line += 1
                        i += 2
                        continue
                    if c == "`":
                        i += 1
                        if not expr_depths:
                            break
                        in_tpl = False
                        continue
                    if c == "$" and c_next == "{":
                        in_tpl = False
                        expr_depths.append(1)
                        i += 2
                        continue
                    if c == "\n":
                        line += 1
                    i += 1
                else:
                    if c == "/" and c_next == "/":
                        i += 2
                        while i < n and source[i] != "\n":
                            i += 1
                        continue
                    if c == "/" and c_next == "*":
                        i += 2
                        while i + 1 < n and not (source[i] == "*" and source[i + 1] == "/"):
                            if source[i] == "\n":
                                line += 1
                            i += 1
                        i += 2
                        continue
                    if c in ("'", '"'):
                        q = c
                        i += 1
                        while i < n:
                            if source[i] == "\\" and i + 1 < n:
                                if source[i + 1] == "\n":
                                    line += 1
                                i += 2
                                continue
                            if source[i] == q:
                                i += 1
                                break
                            if source[i] == "\n":
                                line += 1
                            i += 1
                        continue
                    if c == "`":
                        in_tpl = True
                        i += 1
                        continue
                    if c == "{":
                        expr_depths[-1] += 1
                    elif c == "}":
                        expr_depths[-1] -= 1
                        if expr_depths[-1] == 0:
                            expr_depths.pop()
                            in_tpl = True
                    elif c == "\n":
                        line += 1
                    i += 1
            tokens.append(Token("str", "", start_line))
            continue

        # Regex literal
        if ch == "/" and can_start_regex():
            start_line = line
            i += 1
            in_class = False
            while i < n:
                c = source[i]
                if c == "\\" and i + 1 < n:
                    i += 2
                    continue
                if c == "[":
                    in_class = True
                elif c == "]":
                    in_class = False
                elif c == "/" and not in_class:
                    i += 1
                    while i < n and source[i].isalpha():
                        i += 1
                    break
                elif c == "\n":
                    line += 1
                    break
                i += 1
            tokens.append(Token("str", "", start_line))
            continue

        # Identifier
        if ch.isalpha() or ch in ("_", "$"):
            start = i
            start_line = line
            i += 1
            while i < n and (source[i].isalnum() or source[i] in ("_", "$")):
                i += 1
            tokens.append(Token("id", source[start:i], start_line))
            continue

        # Number
        if ch.isdigit():
            start = i
            start_line = line
            i += 1
            while i < n and (source[i].isalnum() or source[i] in (".", "_")):
                i += 1
            tokens.append(Token("num", source[start:i], start_line))
            continue

        # Two-char punctuators relevant to JS grammar
        if ch == "=" and nxt == ">":
            tokens.append(Token("punc", "=>", line))
            i += 2
            continue
        if (ch == "+" and nxt == "+") or (ch == "-" and nxt == "-"):
            tokens.append(Token("punc", ch + nxt, line))
            i += 2
            continue

        tokens.append(Token("punc", ch, line))
        i += 1

    return tokens


def _extract_binding_names(tokens: list[Token], idx: int) -> tuple[list[str], int]:
    """Liest Variablennamen aus einfacher Deklaration oder Objekt-/Array-Destructuring."""
    names: list[str] = []
    n = len(tokens)
    if idx >= n:
        return names, idx

    tok = tokens[idx]
    if tok.kind == "id":
        return [tok.value], idx + 1

    if tok.kind == "punc" and tok.value == "{":
        idx += 1
        while idx < n and not (tokens[idx].kind == "punc" and tokens[idx].value == "}"):
            if tokens[idx].kind == "punc" and tokens[idx].value in (",", "."):
                idx += 1
                continue
            if tokens[idx].kind == "id":
                key_name = tokens[idx].value
                idx += 1
                if idx < n and tokens[idx].kind == "punc" and tokens[idx].value == ":":
                    idx += 1
                    nested, idx = _extract_binding_names(tokens, idx)
                    names.extend(nested)
                else:
                    names.append(key_name)
                if idx < n and tokens[idx].kind == "punc" and tokens[idx].value == "=":
                    idx += 1
                    depth = 0
                    while idx < n:
                        t = tokens[idx]
                        if t.kind == "punc" and t.value in ("(", "[", "{"):
                            depth += 1
                        elif t.kind == "punc" and t.value in (")", "]", "}"):
                            if depth == 0:
                                break
                            depth -= 1
                        elif depth == 0 and t.kind == "punc" and t.value == ",":
                            break
                        idx += 1
            else:
                idx += 1
        if idx < n and tokens[idx].kind == "punc" and tokens[idx].value == "}":
            idx += 1
        return names, idx

    if tok.kind == "punc" and tok.value == "[":
        idx += 1
        while idx < n and not (tokens[idx].kind == "punc" and tokens[idx].value == "]"):
            if tokens[idx].kind == "punc" and tokens[idx].value in (",", "."):
                idx += 1
                continue
            nested, idx = _extract_binding_names(tokens, idx)
            names.extend(nested)
            if idx < n and tokens[idx].kind == "punc" and tokens[idx].value == "=":
                idx += 1
                depth = 0
                while idx < n:
                    t = tokens[idx]
                    if t.kind == "punc" and t.value in ("(", "[", "{"):
                        depth += 1
                    elif t.kind == "punc" and t.value in (")", "]", "}"):
                        if depth == 0:
                            break
                        depth -= 1
                    elif depth == 0 and t.kind == "punc" and t.value == ",":
                        break
                    idx += 1
        if idx < n and tokens[idx].kind == "punc" and tokens[idx].value == "]":
            idx += 1
        return names, idx

    return names, idx


def parse_es_module(source: str) -> ModuleInfo:
    """Extrahiert alle Top-Level ES-Module Imports und Exports aus einer JS-Datei."""
    tokens = tokenize_js(source)
    imports: list[ImportRef] = []
    local_exports: set[str] = set()
    reexport_named: list[tuple[str, str, str, int]] = []
    reexport_all: list[tuple[str, int]] = []

    brace_depth = 0
    paren_depth = 0
    bracket_depth = 0
    i = 0
    n = len(tokens)

    while i < n:
        tok = tokens[i]

        if brace_depth == 0 and paren_depth == 0 and bracket_depth == 0:
            # Static import declaration
            if tok.kind == "id" and tok.value == "import":
                if i + 1 < n and tokens[i + 1].kind == "punc" and tokens[i + 1].value in (".", "("):
                    i += 1
                    continue

                stmt_line = tok.line
                j = i + 1
                if j < n and tokens[j].kind == "str":
                    imports.append(ImportRef(tokens[j].value, (), False, False, stmt_line))
                    i = j + 1
                    continue

                needs_default = False
                is_namespace = False
                named_list: list[str] = []

                if j < n and tokens[j].kind == "id":
                    needs_default = True
                    j += 1
                    if j < n and tokens[j].kind == "punc" and tokens[j].value == ",":
                        j += 1

                if j < n and tokens[j].kind == "punc" and tokens[j].value == "*":
                    is_namespace = True
                    j += 1
                    if j < n and tokens[j].kind == "id" and tokens[j].value == "as":
                        j += 2

                if j < n and tokens[j].kind == "punc" and tokens[j].value == "{":
                    j += 1
                    while j < n and not (tokens[j].kind == "punc" and tokens[j].value == "}"):
                        if tokens[j].kind in ("id", "str"):
                            orig = tokens[j].value
                            j += 1
                            if j < n and tokens[j].kind == "id" and tokens[j].value == "as":
                                j += 2
                            if orig == "default":
                                needs_default = True
                            else:
                                named_list.append(orig)
                        else:
                            j += 1
                    if j < n and tokens[j].kind == "punc" and tokens[j].value == "}":
                        j += 1

                if j < n and tokens[j].kind == "id" and tokens[j].value == "from":
                    j += 1
                    if j < n and tokens[j].kind == "str":
                        imports.append(
                            ImportRef(
                                tokens[j].value,
                                tuple(named_list),
                                needs_default,
                                is_namespace,
                                stmt_line,
                            )
                        )
                        i = j + 1
                        continue

            # Static export declaration
            if tok.kind == "id" and tok.value == "export":
                stmt_line = tok.line
                j = i + 1
                if j >= n:
                    break

                nxt = tokens[j]
                if nxt.kind == "id" and nxt.value == "default":
                    local_exports.add("default")
                    i = j + 1
                    continue

                if nxt.kind == "id" and nxt.value == "async":
                    j += 1
                    if j < n:
                        nxt = tokens[j]

                if nxt.kind == "id" and nxt.value in ("function", "class"):
                    j += 1
                    if j < n and tokens[j].kind == "punc" and tokens[j].value == "*":
                        j += 1
                    if j < n and tokens[j].kind == "id":
                        local_exports.add(tokens[j].value)
                        i = j + 1
                        continue

                if nxt.kind == "id" and nxt.value in ("const", "let", "var"):
                    j += 1
                    while j < n:
                        names, j = _extract_binding_names(tokens, j)
                        local_exports.update(names)
                        d_brace = d_paren = d_bracket = 0
                        while j < n:
                            t = tokens[j]
                            if t.kind == "punc":
                                if t.value == "{":
                                    d_brace += 1
                                elif t.value == "}":
                                    d_brace -= 1
                                elif t.value == "(":
                                    d_paren += 1
                                elif t.value == ")":
                                    d_paren -= 1
                                elif t.value == "[":
                                    d_bracket += 1
                                elif t.value == "]":
                                    d_bracket -= 1
                                elif d_brace == 0 and d_paren == 0 and d_bracket == 0:
                                    if t.value in (",", ";"):
                                        break
                            j += 1
                        if j < n and tokens[j].kind == "punc" and tokens[j].value == ",":
                            j += 1
                            continue
                        break
                    i = j
                    continue

                if nxt.kind == "punc" and nxt.value == "*":
                    j += 1
                    alias: str | None = None
                    if j < n and tokens[j].kind == "id" and tokens[j].value == "as":
                        j += 1
                        if j < n and tokens[j].kind in ("id", "str"):
                            alias = tokens[j].value
                            j += 1
                    if j < n and tokens[j].kind == "id" and tokens[j].value == "from":
                        j += 1
                        if j < n and tokens[j].kind == "str":
                            spec = tokens[j].value
                            if alias is not None:
                                local_exports.add(alias)
                                imports.append(ImportRef(spec, (), False, True, stmt_line))
                            else:
                                reexport_all.append((spec, stmt_line))
                            i = j + 1
                            continue

                if nxt.kind == "punc" and nxt.value == "{":
                    j += 1
                    pairs: list[tuple[str, str]] = []
                    while j < n and not (tokens[j].kind == "punc" and tokens[j].value == "}"):
                        if tokens[j].kind in ("id", "str"):
                            orig = tokens[j].value
                            exported_as = orig
                            j += 1
                            if j < n and tokens[j].kind == "id" and tokens[j].value == "as":
                                j += 1
                                if j < n and tokens[j].kind in ("id", "str"):
                                    exported_as = tokens[j].value
                                    j += 1
                            pairs.append((orig, exported_as))
                        else:
                            j += 1
                    if j < n and tokens[j].kind == "punc" and tokens[j].value == "}":
                        j += 1
                    if j < n and tokens[j].kind == "id" and tokens[j].value == "from":
                        j += 1
                        if j < n and tokens[j].kind == "str":
                            spec = tokens[j].value
                            for orig, exported_as in pairs:
                                reexport_named.append((spec, orig, exported_as, stmt_line))
                            i = j + 1
                            continue
                    for _, exported_as in pairs:
                        local_exports.add(exported_as)
                    i = j
                    continue

        if tok.kind == "punc":
            if tok.value == "{":
                brace_depth += 1
            elif tok.value == "}":
                brace_depth = max(0, brace_depth - 1)
            elif tok.value == "(":
                paren_depth += 1
            elif tok.value == ")":
                paren_depth = max(0, paren_depth - 1)
            elif tok.value == "[":
                bracket_depth += 1
            elif tok.value == "]":
                bracket_depth = max(0, bracket_depth - 1)

        i += 1

    return ModuleInfo(
        imports=imports,
        local_exports=local_exports,
        reexport_named=reexport_named,
        reexport_all=reexport_all,
    )


def _match_balanced(tokens: list[Token], open_idx: int, open_ch: str, close_ch: str) -> int:
    """Gibt den Index des schliessenden Klammer-Tokens zurück oder -1."""
    depth = 0
    for idx in range(open_idx, len(tokens)):
        tok = tokens[idx]
        if tok.kind == "punc":
            if tok.value == open_ch:
                depth += 1
            elif tok.value == close_ch:
                depth -= 1
                if depth == 0:
                    return idx
    return -1


def _extract_named_function_bodies(tokens: list[Token]) -> dict[str, list[Token]]:
    """Sammelt Funktions- und Methodenrümpfe innerhalb einer Datei nach Name."""
    bodies: dict[str, list[Token]] = {}
    n = len(tokens)
    control_keywords = frozenset({"if", "for", "while", "switch", "catch", "with"})

    for i, tok in enumerate(tokens):
        if tok.kind != "id":
            continue
        name = tok.value
        if name in control_keywords or name in NON_HANDLER_IDENTIFIERS:
            continue

        # Pattern 1: function foo(...) { ... } oder Klassenmethode foo(...) { ... }
        if i + 1 < n and tokens[i + 1].kind == "punc" and tokens[i + 1].value == "(":
            prev = tokens[i - 1] if i > 0 else None
            if prev is not None and prev.kind == "punc" and prev.value == ".":
                continue
            if prev is not None and prev.kind == "id" and prev.value in ("new", "return", "await"):
                continue
            close_paren = _match_balanced(tokens, i + 1, "(", ")")
            if close_paren != -1 and close_paren + 1 < n:
                nxt = tokens[close_paren + 1]
                if nxt.kind == "punc" and nxt.value == "{":
                    close_brace = _match_balanced(tokens, close_paren + 1, "{", "}")
                    if close_brace != -1:
                        bodies.setdefault(name, []).extend(tokens[close_paren + 1 : close_brace + 1])
                        continue

        # Pattern 2: const foo = (...) => { ... } oder this.foo = (...) => expr
        if i + 1 < n and tokens[i + 1].kind == "punc" and tokens[i + 1].value in ("=", ":"):
            j = i + 2
            if j < n and tokens[j].kind == "id" and tokens[j].value == "async":
                j += 1
            if j < n and tokens[j].kind == "id" and tokens[j].value == "function":
                j += 1
                if j < n and tokens[j].kind == "id":
                    j += 1
                if j < n and tokens[j].kind == "punc" and tokens[j].value == "(":
                    close_paren = _match_balanced(tokens, j, "(", ")")
                    if close_paren != -1 and close_paren + 1 < n:
                        if tokens[close_paren + 1].kind == "punc" and tokens[close_paren + 1].value == "{":
                            close_brace = _match_balanced(tokens, close_paren + 1, "{", "}")
                            if close_brace != -1:
                                bodies.setdefault(name, []).extend(tokens[close_paren + 1 : close_brace + 1])
                                continue
            else:
                arrow_idx = -1
                if j < n and tokens[j].kind == "punc" and tokens[j].value == "(":
                    close_paren = _match_balanced(tokens, j, "(", ")")
                    if close_paren != -1 and close_paren + 1 < n:
                        if tokens[close_paren + 1].kind == "punc" and tokens[close_paren + 1].value == "=>":
                            arrow_idx = close_paren + 1
                elif j + 1 < n and tokens[j].kind == "id" and tokens[j + 1].kind == "punc" and tokens[j + 1].value == "=>":
                    arrow_idx = j + 1

                if arrow_idx != -1 and arrow_idx + 1 < n:
                    body_start = arrow_idx + 1
                    if tokens[body_start].kind == "punc" and tokens[body_start].value == "{":
                        close_brace = _match_balanced(tokens, body_start, "{", "}")
                        if close_brace != -1:
                            bodies.setdefault(name, []).extend(tokens[body_start : close_brace + 1])
                    else:
                        end = body_start
                        depth = 0
                        while end < n:
                            t = tokens[end]
                            if t.kind == "punc":
                                if t.value in ("(", "[", "{"):
                                    depth += 1
                                elif t.value in (")", "]", "}"):
                                    if depth == 0:
                                        break
                                    depth -= 1
                                elif depth == 0 and t.value in (";", ","):
                                    break
                            end += 1
                        bodies.setdefault(name, []).extend(tokens[body_start:end])

    return bodies


def find_resize_observers_without_raf(source: str) -> list[int]:
    """Gibt Zeilennummern aller `new ResizeObserver(...)` ohne requestAnimationFrame zurück."""
    tokens = tokenize_js(source)
    bodies: dict[str, list[Token]] | None = None
    violations: list[int] = []
    n = len(tokens)

    for i in range(n - 1):
        if (
            tokens[i].kind == "id"
            and tokens[i].value == "ResizeObserver"
            and tokens[i + 1].kind == "punc"
            and tokens[i + 1].value == "("
        ):
            prev = tokens[i - 1] if i > 0 else None
            is_ctor = (
                prev is not None
                and (
                    (prev.kind == "id" and prev.value == "new")
                    or (prev.kind == "punc" and prev.value == ".")
                )
            )
            if not is_ctor:
                continue

            close_idx = _match_balanced(tokens, i + 1, "(", ")")
            if close_idx == -1:
                violations.append(tokens[i].line)
                continue

            arg_tokens = tokens[i + 2 : close_idx]
            if any(t.kind == "id" and t.value == "requestAnimationFrame" for t in arg_tokens):
                continue

            if bodies is None:
                bodies = _extract_named_function_bodies(tokens)

            candidate_names = {
                t.value
                for t in arg_tokens
                if t.kind == "id" and t.value not in NON_HANDLER_IDENTIFIERS
            }
            uses_raf_via_helper = False
            for cname in candidate_names:
                helper_tokens = bodies.get(cname)
                if helper_tokens and any(
                    t.kind == "id" and t.value == "requestAnimationFrame"
                    for t in helper_tokens
                ):
                    uses_raf_via_helper = True
                    break

            if not uses_raf_via_helper:
                violations.append(tokens[i].line)

    return violations


class TestAlpenServer(unittest.TestCase):
    """Prüft HTTP-Sicherheit, Bind-Adresse, MIME-Typen und Health-Endpoint."""

    httpd: server.AlpenHTTPServer
    thread: threading.Thread
    port: int

    @classmethod
    def setUpClass(cls) -> None:
        cls.httpd = server.create_server(port=0, root_dir=PROJECT_ROOT, quiet=True)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join(timeout=3)

    def _request(self, method: str, path: str) -> tuple[int, dict[str, str], bytes]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(method, path)
            resp = conn.getresponse()
            body = resp.read()
            headers = {k.lower(): v for k, v in resp.getheaders()}
            return resp.status, headers, body
        finally:
            conn.close()

    def test_binds_strictly_to_loopback(self) -> None:
        self.assertEqual(self.httpd.server_address[0], "127.0.0.1")
        with self.assertRaises(ValueError):
            server.AlpenHTTPServer(("0.0.0.0", 0), server.AlpenRequestHandler, quiet=True)

    def test_health_endpoint(self) -> None:
        status, headers, body = self._request("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("content-type"), "application/json; charset=utf-8")
        self.assertEqual(headers.get("x-content-type-options"), "nosniff")
        self.assertEqual(headers.get("referrer-policy"), "no-referrer")
        self.assertEqual(headers.get("x-frame-options"), "SAMEORIGIN")
        self.assertEqual(headers.get("cache-control"), "no-cache")
        payload = json.loads(body.decode("utf-8"))
        self.assertEqual(
            payload,
            {"status": "ok", "app": "ALPEN 3D", "version": "1.0.0"},
        )

    def test_head_request_returns_headers_without_body(self) -> None:
        status, headers, body = self._request("HEAD", "/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("content-type"), "application/json; charset=utf-8")
        self.assertEqual(body, b"")

    def test_serves_index_html_with_security_headers(self) -> None:
        index_file = PROJECT_ROOT / "index.html"
        self.assertTrue(index_file.is_file(), "index.html fehlt im Projektstamm.")
        for path in ("/", "/index.html"):
            status, headers, body = self._request("GET", path)
            self.assertEqual(status, 200, f"Unerwarteter Status für {path}")
            self.assertEqual(headers.get("content-type"), "text/html; charset=utf-8")
            self.assertEqual(headers.get("x-content-type-options"), "nosniff")
            self.assertEqual(headers.get("referrer-policy"), "no-referrer")
            self.assertEqual(headers.get("x-frame-options"), "SAMEORIGIN")
            self.assertEqual(headers.get("cache-control"), "no-cache")
            self.assertGreater(len(body), 0)

    def test_serves_javascript_and_css_mime_types(self) -> None:
        expected_mimes = {
            ".html": "text/html; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".svg": "image/svg+xml; charset=utf-8",
            ".json": "application/json; charset=utf-8",
            ".png": "image/png",
        }
        for ext, expected in expected_mimes.items():
            self.assertEqual(server.MIME_TYPES.get(ext), expected)

        js_files = sorted((PROJECT_ROOT / "src").rglob("*.js"))
        css_files = sorted((PROJECT_ROOT / "src").rglob("*.css"))
        self.assertTrue(js_files, "Keine JS-Dateien unter src/ gefunden.")
        self.assertTrue(css_files, "Keine CSS-Dateien unter src/ gefunden.")

        js_rel = "/" + js_files[0].relative_to(PROJECT_ROOT).as_posix()
        status, headers, _ = self._request("GET", js_rel)
        self.assertEqual(status, 200)
        self.assertEqual(
            headers.get("content-type"),
            "application/javascript; charset=utf-8",
            f"Falscher MIME-Typ für {js_rel}: {headers.get('content-type')}",
        )

        css_rel = "/" + css_files[0].relative_to(PROJECT_ROOT).as_posix()
        status, headers, _ = self._request("GET", css_rel)
        self.assertEqual(status, 200)
        self.assertEqual(
            headers.get("content-type"),
            "text/css; charset=utf-8",
            f"Falscher MIME-Typ für {css_rel}: {headers.get('content-type')}",
        )

    def test_blocks_path_traversal_and_sensitive_paths(self) -> None:
        blocked_paths = (
            "/../SPEC.md",
            "/%2e%2e/server.py",
            "/%2e%2e/%2e%2e/etc/passwd",
            "/%252e%252e/server.py",
            "/%2e%2e%2fserver.py",
            "/..%5cserver.py",
            "/src\\ui\\app.js",
            "//server.py",
            "/%2fserver.py",
            "/server.py.",
            "/server.py::$DATA",
            "/.git/config",
            "/.claude/napkin.md",
            "/.gitignore",
            "/server.py",
            "/SERVER.PY",
            "/tests/test_suite.py",
            "/tests/",
            "/src/",
            "/src",
        )
        for path in blocked_paths:
            status, headers, _ = self._request("GET", path)
            self.assertEqual(
                status,
                403,
                f"Pfad {path} sollte explizit mit 403 blockiert werden (erhalten: {status}).",
            )
            self.assertEqual(headers.get("x-content-type-options"), "nosniff")
            self.assertEqual(headers.get("x-frame-options"), "SAMEORIGIN")

    def test_returns_404_for_missing_file(self) -> None:
        status, headers, _ = self._request("GET", "/src/nicht-vorhanden-alpen.js")
        self.assertEqual(status, 404)
        self.assertEqual(headers.get("x-content-type-options"), "nosniff")

    def test_cli_port_and_env_configuration(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("PORT", None)
            self.assertEqual(server.resolve_default_port(), 8102)
            args = server.build_arg_parser().parse_args([])
            self.assertEqual(args.port, 8102)
            self.assertFalse(args.open_browser)
            self.assertFalse(args.quiet)

        with mock.patch.dict(os.environ, {"PORT": "8252"}):
            self.assertEqual(server.resolve_default_port(), 8252)
            args = server.build_arg_parser().parse_args(["--open", "--quiet"])
            self.assertEqual(args.port, 8252)
            self.assertTrue(args.open_browser)
            self.assertTrue(args.quiet)
            override = server.build_arg_parser().parse_args(["--port", "8302"])
            self.assertEqual(override.port, 8302)

        for invalid in ("0", "70000", "abc"):
            with self.assertRaises(argparse.ArgumentTypeError):
                server.parse_port(invalid)


class TestModuleGraph(unittest.TestCase):
    """Prüft HTML-Asset-Referenzen sowie den vollständigen ES-Modul-Import-/Export-Graphen."""

    def test_required_modules_exist(self) -> None:
        missing = [rel for rel in REQUIRED_MODULES if not (PROJECT_ROOT / rel).is_file()]
        self.assertEqual(missing, [], f"Fehlende Pflichtmodule gemäss SPEC.md: {missing}")

    def test_index_html_local_assets_exist(self) -> None:
        index_path = PROJECT_ROOT / "index.html"
        self.assertTrue(index_path.is_file(), "index.html fehlt.")
        html = index_path.read_text(encoding="utf-8")

        refs = re.findall(r"""(?:src|href)\s*=\s*["']([^"']+)["']""", html)
        self.assertTrue(refs, "index.html enthält keine Asset-Referenzen.")

        for ref in refs:
            if ref.startswith(("data:", "http://", "https://", "#", "mailto:")):
                continue
            clean_ref = ref.split("?", 1)[0].split("#", 1)[0].lstrip("/")
            resolved = (PROJECT_ROOT / clean_ref).resolve()
            self.assertTrue(
                resolved.is_relative_to(PROJECT_ROOT.resolve()),
                f"Asset-Referenz ausserhalb Projektstamm: {ref}",
            )
            self.assertTrue(
                resolved.is_file(),
                f"Referenziertes Asset in index.html existiert nicht: {ref}",
            )

    def test_es_module_imports_and_named_exports_match(self) -> None:
        src_dir = PROJECT_ROOT / "src"
        js_files = sorted(src_dir.rglob("*.js"))
        self.assertTrue(js_files, "Keine JS-Dateien unter src/ gefunden.")

        parsed: dict[Path, ModuleInfo] = {}
        for js_file in js_files:
            parsed[js_file.resolve()] = parse_es_module(js_file.read_text(encoding="utf-8"))

        root_resolved = PROJECT_ROOT.resolve()

        def resolve_spec(importer: Path, spec: str) -> Path:
            return (importer.parent / spec).resolve()

        def collect_exports(module_path: Path, seen: set[Path] | None = None) -> set[str]:
            if seen is None:
                seen = set()
            if module_path in seen or module_path not in parsed:
                return set()
            seen.add(module_path)
            info = parsed[module_path]
            names = set(info.local_exports)
            for _, _, exported_as, _ in info.reexport_named:
                names.add(exported_as)
            for spec, _ in info.reexport_all:
                if spec.startswith("."):
                    target = resolve_spec(module_path, spec)
                    target_exports = collect_exports(target, seen)
                    names.update(e for e in target_exports if e != "default")
            return names

        errors: list[str] = []

        for mod_path, info in parsed.items():
            rel_mod = mod_path.relative_to(root_resolved).as_posix()

            for imp in info.imports:
                if not imp.specifier.startswith("."):
                    errors.append(
                        f"{rel_mod}:{imp.line}: Nicht-relativer Modul-Import '{imp.specifier}' ist nicht erlaubt."
                    )
                    continue

                target = resolve_spec(mod_path, imp.specifier)
                if not target.is_relative_to(root_resolved) or not target.is_file():
                    errors.append(
                        f"{rel_mod}:{imp.line}: Importierte Datei '{imp.specifier}' existiert nicht."
                    )
                    continue

                target_exports = collect_exports(target)
                rel_target = target.relative_to(root_resolved).as_posix()

                if imp.needs_default and "default" not in target_exports:
                    errors.append(
                        f"{rel_mod}:{imp.line}: Default-Import aus '{rel_target}', aber Ziel hat keinen Default-Export."
                    )

                for name in imp.named:
                    if name not in target_exports:
                        errors.append(
                            f"{rel_mod}:{imp.line}: Benannter Import '{name}' fehlt in '{rel_target}' "
                            f"(vorhanden: {sorted(target_exports)})."
                        )

            for spec, orig, _, line in info.reexport_named:
                if not spec.startswith("."):
                    errors.append(
                        f"{rel_mod}:{line}: Nicht-relativer Re-Export '{spec}' ist nicht erlaubt."
                    )
                    continue
                target = resolve_spec(mod_path, spec)
                if not target.is_relative_to(root_resolved) or not target.is_file():
                    errors.append(
                        f"{rel_mod}:{line}: Re-Export-Ziel '{spec}' existiert nicht."
                    )
                    continue
                target_exports = collect_exports(target)
                if orig not in target_exports:
                    rel_target = target.relative_to(root_resolved).as_posix()
                    errors.append(
                        f"{rel_mod}:{line}: Re-Export '{orig}' fehlt in '{rel_target}'."
                    )

            for spec, line in info.reexport_all:
                if not spec.startswith("."):
                    errors.append(
                        f"{rel_mod}:{line}: Nicht-relativer Wildcard-Re-Export '{spec}'."
                    )
                    continue
                target = resolve_spec(mod_path, spec)
                if not target.is_relative_to(root_resolved) or not target.is_file():
                    errors.append(
                        f"{rel_mod}:{line}: Wildcard-Re-Export-Ziel '{spec}' existiert nicht."
                    )

        for rel_path, expected_names in REQUIRED_EXPORTS.items():
            full_path = (PROJECT_ROOT / rel_path).resolve()
            if full_path not in parsed:
                errors.append(f"Vertragsmodul fehlt: {rel_path}")
                continue
            actual_exports = collect_exports(full_path)
            missing_exports = sorted(expected_names - actual_exports)
            if missing_exports:
                errors.append(
                    f"{rel_path}: Fehlende SPEC.md-Exporte {missing_exports} "
                    f"(gefunden: {sorted(actual_exports)})."
                )

        self.assertEqual(errors, [], "\n".join(errors))


class TestGuardrails(unittest.TestCase):
    """Prüft Sprach-, Sicherheits-, ResizeObserver- und Anti-AI-Slop-Regeln."""

    def _project_content_files(self) -> list[Path]:
        files: list[Path] = []
        for top_name in ("index.html", "README.md"):
            candidate = PROJECT_ROOT / top_name
            if candidate.is_file():
                files.append(candidate)
        src_dir = PROJECT_ROOT / "src"
        if src_dir.is_dir():
            for path in sorted(src_dir.rglob("*")):
                if path.is_file() and path.suffix.lower() in (
                    ".js",
                    ".mjs",
                    ".css",
                    ".html",
                    ".json",
                    ".svg",
                    ".md",
                    ".txt",
                ):
                    files.append(path)
        return files

    def test_no_eszett_anywhere(self) -> None:
        forbidden = "\u00df"
        files = self._project_content_files()
        for ops_name in ("server.py", "start.bat", "start.sh", "vercel.json", ".gitignore"):
            candidate = PROJECT_ROOT / ops_name
            if candidate.is_file():
                files.append(candidate)
        test_file = PROJECT_ROOT / "tests" / "test_suite.py"
        if test_file.is_file():
            files.append(test_file)

        hits: list[str] = []
        for path in files:
            rel = path.relative_to(PROJECT_ROOT).as_posix()
            for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
                if forbidden in line:
                    hits.append(f"{rel}:{lineno}: {line.strip()}")

        self.assertEqual(hits, [], "Verbotenes Eszett gefunden:\n" + "\n".join(hits))

    def test_no_eval_or_new_function_in_js(self) -> None:
        pattern = re.compile(r"\b(?:eval\s*\(|new\s+Function\s*\()")
        src_dir = PROJECT_ROOT / "src"
        hits: list[str] = []

        for js_file in sorted(src_dir.rglob("*.js")):
            cleaned = strip_js_comments(js_file.read_text(encoding="utf-8"))
            rel = js_file.relative_to(PROJECT_ROOT).as_posix()
            for lineno, line in enumerate(cleaned.splitlines(), start=1):
                if pattern.search(line):
                    hits.append(f"{rel}:{lineno}: {line.strip()}")

        self.assertEqual(hits, [], "Verbotenes eval() oder new Function() gefunden:\n" + "\n".join(hits))

    def test_no_external_cdn_urls(self) -> None:
        cdn_pattern = re.compile(
            r"(?:cdn\.jsdelivr|unpkg\.com|cdnjs\.cloudflare|cdnjs|fonts\.googleapis\.com|"
            r"fonts\.gstatic\.com|esm\.sh|skypack\.dev|cdn\.tailwindcss\.com|threejs\.org)",
            re.IGNORECASE,
        )
        hits: list[str] = []

        for path in self._project_content_files():
            rel = path.relative_to(PROJECT_ROOT).as_posix()
            for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
                if cdn_pattern.search(line):
                    hits.append(f"{rel}:{lineno}: {line.strip()}")

        index_path = PROJECT_ROOT / "index.html"
        if index_path.is_file():
            html = index_path.read_text(encoding="utf-8")
            ext_assets = re.findall(
                r"""<(?:script|link)\b[^>]+(?:src|href)\s*=\s*["']https?://[^"']+["']""",
                html,
                re.IGNORECASE,
            )
            for tag in ext_assets:
                hits.append(f"index.html: Externes Asset verboten: {tag}")

        self.assertEqual(hits, [], "Verbotene externe CDN-URLs gefunden:\n" + "\n".join(hits))

    def test_no_neon_or_ai_slop_markers(self) -> None:
        slop_markers = re.compile(
            r"(?:animate-pulse|animate-bounce|bg-gradient-to-|text-gradient|neon-glow|cyber-glow)",
            re.IGNORECASE,
        )
        gradient_text_css = re.compile(r"(?:-webkit-)?background-clip\s*:\s*text\b", re.IGNORECASE)
        neon_hex = re.compile(
            r"#(?:a855f7|9333ea|8b5cf6|7c3aed|d946ef|ec4899|f472b6|00ffff|00f5ff|ff00ff|39ff14|06b6d4|22d3ee)\b",
            re.IGNORECASE,
        )
        emoji_pattern = re.compile(r"[\U0001F300-\U0001FAFF\u2728\u26A1]")

        hits: list[str] = []

        for path in self._project_content_files():
            rel = path.relative_to(PROJECT_ROOT).as_posix()
            text = path.read_text(encoding="utf-8")

            for lineno, line in enumerate(text.splitlines(), start=1):
                if emoji_pattern.search(line):
                    hits.append(f"{rel}:{lineno}: Verbotenes Emoji gefunden")

            suffix = path.suffix.lower()
            if suffix == ".css":
                cleaned = strip_css_comments(text)
            elif suffix in (".js", ".mjs"):
                cleaned = strip_js_comments(text)
            else:
                cleaned = text

            for lineno, line in enumerate(cleaned.splitlines(), start=1):
                if slop_markers.search(line):
                    hits.append(f"{rel}:{lineno}: Verbotener AI-Slop-Marker: {line.strip()}")
                if suffix in (".css", ".html") and gradient_text_css.search(line):
                    hits.append(f"{rel}:{lineno}: Verbotener Text-Farbverlauf: {line.strip()}")
                if suffix in (".css", ".html") and neon_hex.search(line):
                    hits.append(f"{rel}:{lineno}: Verbotene Neon-Farbe: {line.strip()}")

        self.assertEqual(hits, [], "Neon-/AI-Slop-Verstösse gefunden:\n" + "\n".join(hits))

    def test_readme_has_no_exclamation_marks(self) -> None:
        readme = PROJECT_ROOT / "README.md"
        self.assertTrue(readme.is_file(), "README.md fehlt.")
        text = readme.read_text(encoding="utf-8")
        self.assertNotIn("!", text, "README.md darf keine Ausrufezeichen enthalten.")

    def test_resize_observer_analyzer_detects_missing_raf(self) -> None:
        bad_code = "const ro = new ResizeObserver(() => { this.resize(); });"
        self.assertEqual(find_resize_observers_without_raf(bad_code), [1])

        good_inline = "const ro = new ResizeObserver(() => { requestAnimationFrame(() => this.resize()); });"
        self.assertEqual(find_resize_observers_without_raf(good_inline), [])

        good_helper = (
            "class View {\n"
            "  constructor() { this.ro = new ResizeObserver(() => this._schedule()); }\n"
            "  _schedule() { this._raf = requestAnimationFrame(() => this.resize()); }\n"
            "}\n"
        )
        self.assertEqual(find_resize_observers_without_raf(good_helper), [])

    def test_every_resize_observer_in_src_uses_request_animation_frame(self) -> None:
        src_dir = PROJECT_ROOT / "src"
        js_files = sorted(src_dir.rglob("*.js"))
        self.assertTrue(js_files, "Keine JS-Dateien unter src/ gefunden.")

        hits: list[str] = []
        for js_file in js_files:
            rel = js_file.relative_to(PROJECT_ROOT).as_posix()
            bad_lines = find_resize_observers_without_raf(js_file.read_text(encoding="utf-8"))
            for lineno in bad_lines:
                hits.append(
                    f"{rel}:{lineno}: ResizeObserver muss über requestAnimationFrame entkoppelt werden."
                )

        self.assertEqual(hits, [], "\n".join(hits))


class TestProjectConfig(unittest.TestCase):
    """Prüft Deployment-, Start- und Repository-Konfigurationen."""

    def test_vercel_json_is_valid_with_security_headers(self) -> None:
        vercel_path = PROJECT_ROOT / "vercel.json"
        self.assertTrue(vercel_path.is_file(), "vercel.json fehlt.")
        config = json.loads(vercel_path.read_text(encoding="utf-8"))
        self.assertIn("headers", config)
        self.assertIsInstance(config["headers"], list)
        header_keys = {
            item["key"].lower()
            for rule in config["headers"]
            for item in rule.get("headers", [])
        }
        self.assertIn("x-content-type-options", header_keys)
        self.assertIn("referrer-policy", header_keys)
        self.assertIn("x-frame-options", header_keys)
        self.assertIn("cache-control", header_keys)
        self.assertIn("content-type", header_keys)

    def test_launch_scripts_and_gitignore_exist(self) -> None:
        start_bat = PROJECT_ROOT / "start.bat"
        start_sh = PROJECT_ROOT / "start.sh"
        gitignore = PROJECT_ROOT / ".gitignore"

        self.assertTrue(start_bat.is_file(), "start.bat fehlt.")
        self.assertTrue(start_sh.is_file(), "start.sh fehlt.")
        self.assertTrue(gitignore.is_file(), ".gitignore fehlt.")

        bat_bytes = start_bat.read_bytes()
        self.assertIn(b"\r\n", bat_bytes, "start.bat muss CRLF-Zeilenenden verwenden.")
        bat_text = bat_bytes.decode("utf-8")
        self.assertIn("%~dp0", bat_text)
        self.assertIn("server.py --port 8102 --open", bat_text)
        self.assertNotIn("!", bat_text, "start.bat darf keine Ausrufezeichen enthalten.")

        sh_bytes = start_sh.read_bytes()
        self.assertNotIn(b"\r\n", sh_bytes, "start.sh muss LF-Zeilenenden verwenden.")
        sh_text = sh_bytes.decode("utf-8")
        self.assertTrue(sh_text.startswith("#!/usr/bin/env sh\n"))
        self.assertIn("8102", sh_text)
        self.assertIn("server.py", sh_text)
        self.assertIn("--open", sh_text)
        sh_body = "\n".join(sh_text.splitlines()[1:])
        self.assertNotIn("!", sh_body, "start.sh-Meldungen dürfen keine Ausrufezeichen enthalten.")

        gi_text = gitignore.read_text(encoding="utf-8")
        for entry in ("__pycache__/", "*.pyc", ".DS_Store", "Thumbs.db", ".vercel"):
            self.assertIn(entry, gi_text)


if __name__ == "__main__":
    unittest.main()
