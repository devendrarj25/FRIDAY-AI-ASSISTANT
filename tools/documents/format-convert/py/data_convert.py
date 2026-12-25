"""FRIDAY Format Converter helper (tools/documents/format-convert): data formats in memory.

Run by the toolkit with the kernel's Python (`-I`): one JSON request on stdin, one JSON answer on stdout.
Reads JSON, YAML (safe_load only), TOML (tomllib), XML, CSV and INI; writes JSON, YAML, TOML, XML, CSV and a
Markdown table. XML that declares a DOCTYPE or an ENTITY is refused before it is parsed, which rules out entity
expansion ("billion laughs") and external entities (XXE).
"""

from __future__ import annotations

import configparser
import csv
import datetime as dt
import io
import json
import re
import sys
import xml.etree.ElementTree as ET

READ = ("json", "yaml", "toml", "xml", "csv", "ini")
WRITE = ("json", "yaml", "toml", "xml", "csv", "markdown_table")


def _emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=True, default=str))
    sys.stdout.flush()


# ---------------------------------------------------------------- read


def _xml_to_obj(node: ET.Element):
    children = list(node)
    attrs = {f"@{k}": v for k, v in node.attrib.items()}
    text = (node.text or "").strip()
    if not children and not attrs:
        return text
    out: dict = dict(attrs)
    for child in children:
        value = _xml_to_obj(child)
        if child.tag in out:
            if not isinstance(out[child.tag], list):
                out[child.tag] = [out[child.tag]]
            out[child.tag].append(value)
        else:
            out[child.tag] = value
    if text:
        out["#text"] = text
    return out


def parse_xml(text: str):
    if re.search(r"<!\s*(DOCTYPE|ENTITY)", text, re.IGNORECASE):
        raise ValueError(
            "This XML declares a DOCTYPE or an ENTITY, which FRIDAY does not read (it can hide entity attacks)."
        )
    # DOCTYPE and ENTITY were refused above, so no entity can expand or reach a file.
    root = ET.fromstring(text)  # noqa: S314
    return {root.tag: _xml_to_obj(root)}


def parse(text: str, fmt: str):
    if fmt == "json":
        return json.loads(text)
    if fmt == "yaml":
        import yaml

        return yaml.safe_load(text)
    if fmt == "toml":
        import tomllib

        return tomllib.loads(text)
    if fmt == "xml":
        return parse_xml(text)
    if fmt == "csv":
        sample = text[:4096]
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
        except csv.Error:
            dialect = csv.excel
        return [dict(row) for row in csv.DictReader(io.StringIO(text), dialect=dialect)]
    if fmt == "ini":
        parser = configparser.ConfigParser(interpolation=None)
        parser.optionxform = str  # keep the case of keys
        parser.read_string(text)
        out = {}
        if parser.defaults():
            out["DEFAULT"] = dict(parser.defaults())
        for section in parser.sections():
            out[section] = {k: v for k, v in parser.items(section, raw=True) if k not in parser.defaults()}
        return out
    raise ValueError(f"I do not read {fmt!r}.")


# ---------------------------------------------------------------- write

_BARE_KEY = re.compile(r"^[A-Za-z0-9_-]+$")


def _toml_key(key) -> str:
    key = str(key)
    return key if _BARE_KEY.match(key) else json.dumps(key, ensure_ascii=False)


def _toml_value(value, where: str) -> str:
    if value is None:
        raise ValueError(f"TOML has no empty value, and {where} is empty (null).")
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        if isinstance(value, float) and value != value:
            return "nan"
        return repr(value)
    if isinstance(value, (dt.datetime, dt.date, dt.time)):
        return value.isoformat()
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return "[" + ", ".join(_toml_value(v, f"{where}[]") for v in value) + "]"
    if isinstance(value, dict):
        return "{ " + ", ".join(f"{_toml_key(k)} = {_toml_value(v, f'{where}.{k}')}" for k, v in value.items()) + " }"
    return json.dumps(str(value), ensure_ascii=False)


def _is_table_list(value) -> bool:
    return isinstance(value, list) and bool(value) and all(isinstance(v, dict) for v in value)


def to_toml(obj, prefix: str = "") -> str:
    if not isinstance(obj, dict):
        raise ValueError("TOML needs a table (key = value pairs) at the top, not a list or a single value.")
    lines: list[str] = []
    tables: list[tuple[str, object]] = []
    for key, value in obj.items():
        if isinstance(value, dict) or _is_table_list(value):
            tables.append((key, value))
        else:
            lines.append(f"{_toml_key(key)} = {_toml_value(value, f'{prefix}{key}')}")
    out = "\n".join(lines)
    for key, value in tables:
        name = f"{prefix}{_toml_key(key)}"
        if isinstance(value, dict):
            block = to_toml(value, f"{name}.")
            out += f"\n\n[{name}]\n{block}" if block.strip() else f"\n\n[{name}]"
        else:
            for item in value:
                out += f"\n\n[[{name}]]\n{to_toml(item, f'{name}.')}"
    return out.strip() + "\n"


_TAG = re.compile(r"[^A-Za-z0-9_.-]")


def _tag(name) -> str:
    tag = _TAG.sub("_", str(name)) or "item"
    return tag if re.match(r"^[A-Za-z_]", tag) else f"_{tag}"


def _fill(node: ET.Element, value) -> None:
    if isinstance(value, dict):
        for key, child in value.items():
            key = str(key)
            if key.startswith("@"):
                node.set(_tag(key[1:]), "" if child is None else str(child))
            elif key == "#text":
                node.text = "" if child is None else str(child)
            elif isinstance(child, list):
                for item in child:
                    _fill(ET.SubElement(node, _tag(key)), item)
            else:
                _fill(ET.SubElement(node, _tag(key)), child)
    elif isinstance(value, list):
        for item in value:
            _fill(ET.SubElement(node, "item"), item)
    elif value is not None:
        node.text = str(value).lower() if isinstance(value, bool) else str(value)


def to_xml(obj) -> str:
    if isinstance(obj, dict) and len(obj) == 1 and not str(next(iter(obj))).startswith(("@", "#")):
        name, body = next(iter(obj.items()))
        root = ET.Element(_tag(name))
        _fill(root, body)
    else:
        root = ET.Element("root")
        _fill(root, obj)
    ET.indent(root)
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode") + "\n"


def _rows(obj) -> list[dict]:
    """Tabular data: a list of objects, or an object holding one such list (through single-key wrappers such as an XML
    root), a table of sections (an INI file: one row per section, its name first), or one object as one row."""
    while isinstance(obj, dict) and len(obj) == 1 and isinstance(next(iter(obj.values())), (dict, list)):
        key, inner = next(iter(obj.items()))
        if isinstance(inner, dict) and not any(isinstance(v, (dict, list)) for v in inner.values()):
            obj = {key: inner}
            break
        obj = inner
    if isinstance(obj, dict):
        values = list(obj.values())
        if (
            values
            and all(isinstance(v, dict) for v in values)
            and not any(isinstance(x, (dict, list)) for v in values for x in v.values())
        ):
            obj = [{"section": key, **value} for key, value in obj.items()]
        else:
            obj = [obj]
    if not isinstance(obj, list):
        return [{"value": obj}]
    rows = []
    for item in obj:
        if isinstance(item, dict):
            rows.append(item)
        elif isinstance(item, list):
            rows.append({f"col{i + 1}": v for i, v in enumerate(item)})
        else:
            rows.append({"value": item})
    return rows


def _cell(value) -> str:
    if value is None:
        return ""
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False, default=str)
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def _columns(rows: list[dict]) -> list[str]:
    cols: list[str] = []
    for row in rows:
        for key in row:
            if key not in cols:
                cols.append(str(key))
    return cols


def to_csv(obj) -> str:
    rows = _rows(obj)
    cols = _columns(rows)
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\r\n")
    writer.writerow(cols)
    for row in rows:
        writer.writerow([_cell(row.get(c)) for c in cols])
    return out.getvalue()


def to_markdown_table(obj) -> str:
    rows = _rows(obj)
    cols = _columns(rows)
    esc = lambda v: _cell(v).replace("|", "\\|").replace("\r", " ").replace("\n", " ")  # noqa: E731
    lines = ["| " + " | ".join(esc(c) for c in cols) + " |", "| " + " | ".join("---" for _ in cols) + " |"]
    lines += ["| " + " | ".join(esc(row.get(c)) for c in cols) + " |" for row in rows]
    return "\n".join(lines) + "\n"


def emit(obj, fmt: str) -> str:
    if fmt == "json":
        return json.dumps(obj, ensure_ascii=False, indent=2, default=str) + "\n"
    if fmt == "yaml":
        import yaml

        return yaml.safe_dump(obj, sort_keys=False, allow_unicode=True)
    if fmt == "toml":
        # TOML has no top-level list: a table of rows becomes [[rows]], one value becomes value = ...
        if isinstance(obj, list):
            obj = {"rows": obj} if _is_table_list(obj) else {"values": obj}
        elif not isinstance(obj, dict):
            obj = {"value": obj}
        return to_toml(obj)
    if fmt == "xml":
        return to_xml(obj)
    if fmt == "csv":
        return to_csv(obj)
    if fmt == "markdown_table":
        return to_markdown_table(obj)
    raise ValueError(f"I do not write {fmt!r}.")


def convert(text: str, src: str, dst: str) -> str:
    if src not in READ:
        raise ValueError(f"Read one of: {', '.join(READ)}.")
    if dst not in WRITE:
        raise ValueError(f"Write one of: {', '.join(WRITE)}.")
    return emit(parse(text, src), dst)


def main() -> int:
    try:
        req = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        _emit({"ok": False, "error": "The request was not JSON."})
        return 0
    if req.get("op") == "probe":
        import importlib.util as util

        _emit({"ok": True, "modules": {m: bool(util.find_spec(m)) for m in ("yaml", "tomllib", "markitdown")}})
        return 0
    try:
        out = convert(str(req.get("text") or ""), str(req.get("from") or ""), str(req.get("to") or ""))
        _emit({"ok": True, "from": req.get("from"), "to": req.get("to"), "text": out})
    except ModuleNotFoundError as error:
        _emit(
            {
                "ok": False,
                "needsPython": True,
                "error": f"The Python package {error.name} is missing; run Setup or Doctor.",
            }
        )
    except Exception as error:  # noqa: BLE001 - a parse error is the answer, never a traceback
        _emit({"ok": False, "error": f"Could not convert {req.get('from')} to {req.get('to')}: {error}"[:500]})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
