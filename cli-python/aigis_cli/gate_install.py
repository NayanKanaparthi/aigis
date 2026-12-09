"""Mirror of lib/gate/install.js: merge the AIGIS gate hook into the agent's project settings.

Merge only: every existing key, hook and rule is kept, an invalid file is refused (nothing is
written), and running twice adds nothing twice. `aigis gate` itself runs in the Node CLI only.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import sys
from pathlib import Path

HOOK_TIMEOUT_SECONDS = 900
SUBCOMMAND = {"claude-code": "gate --hook claude-code", "codex": "gate --hook codex"}
DENY_RULE = "Bash(aigis gate --waive:*)"


def _shell_quote(p: str) -> str:
    return "'" + p.replace("'", "'\\''") + "'"


def _is_node_script(path: str) -> bool:
    try:
        with open(path, "rb") as f:
            first = f.readline(200)
        return first.startswith(b"#!") and b"node" in first
    except OSError:
        return False


def resolve_aigis() -> dict:
    """Absolute paths of node and the Node aigis, so the hook works when neither is on the agent's PATH.
    `aigis gate` runs only in the Node CLI, so this never writes the Python entry point. Falls back to
    `aigis` from PATH. Mirror of resolveAigis in lib/gate/install.js."""
    if os.name != "nt":
        node = shutil.which("node")
        for cand in (sys.argv[0] if sys.argv else "", shutil.which("aigis") or ""):
            try:
                if cand and os.path.isfile(cand) and _is_node_script(cand) and node:
                    script, node_abs = os.path.abspath(cand), os.path.abspath(node)
                    return {"command": f"{_shell_quote(node_abs)} {_shell_quote(script)}", "bin": script, "node": node_abs}
            except OSError:
                pass
    return {"command": "aigis", "bin": None, "node": None}


def deny_rules(aigis: dict) -> list:
    rules = [DENY_RULE]
    if aigis["bin"]:
        rules += [f"Bash({_shell_quote(aigis['bin'])} gate --waive:*)", f"Bash({aigis['bin']} gate --waive:*)",
                  f"Bash({aigis['command']} gate --waive:*)", f"Bash({aigis['node']} {aigis['bin']} gate --waive:*)"]
    return rules


def _command_for(agent: str, aigis: dict) -> str:
    return f"{aigis['command']} {SUBCOMMAND[agent]}"


def _hook_entry(agent: str, aigis: dict) -> dict:
    return {"hooks": [{"type": "command", "command": _command_for(agent, aigis), "timeout": HOOK_TIMEOUT_SECONDS}]}


def _has_gate_hook(stop: list) -> bool:
    for g in stop:
        if isinstance(g, dict) and isinstance(g.get("hooks"), list):
            for h in g["hooks"]:
                if isinstance(h, dict) and isinstance(h.get("command"), str) and re.search(r"aigis\S*\s+gate --hook\b", h["command"]):
                    return True
    return False


def plan(root: Path, agent: str, aigis: dict | None = None) -> dict:
    """Work out the merged file without writing. Returns {error} or {file, display, text|None, added}."""
    aigis = aigis or resolve_aigis()
    rel = ".codex/hooks.json" if agent == "codex" else ".claude/settings.json"
    file = root.joinpath(*rel.split("/"))
    exists = file.exists()
    raw = ""
    data: dict = {}
    if exists:
        try:
            raw = file.read_bytes().decode("utf-8")
        except (OSError, UnicodeDecodeError) as e:
            return {"error": f"Could not read {rel}: {e}"}
        text = raw[1:] if raw[:1] == "﻿" else raw
        if text.strip() == "":
            return {"error": f"{rel} is empty. Put {{}} in it or remove it, then re-run."}
        try:
            data = json.loads(text)
        except ValueError as e:
            return {"error": f"{rel} is not valid JSON ({e})."}
        if not isinstance(data, dict):
            return {"error": f"{rel} must hold a JSON object."}
        raw = text

    hooks = data.get("hooks")
    if hooks is not None and not isinstance(hooks, dict):
        return {"error": f'{rel}: "hooks" must be an object.'}
    if hooks is not None and hooks.get("Stop") is not None and not isinstance(hooks["Stop"], list):
        return {"error": f'{rel}: "hooks.Stop" must be a list.'}
    if agent == "claude-code" and data.get("permissions") is not None:
        perms = data["permissions"]
        if not isinstance(perms, dict):
            return {"error": f'{rel}: "permissions" must be an object.'}
        if perms.get("deny") is not None and not isinstance(perms["deny"], list):
            return {"error": f'{rel}: "permissions.deny" must be a list.'}

    added: list[str] = []
    hooks = data.get("hooks") or {}
    stop = hooks.get("Stop") if isinstance(hooks.get("Stop"), list) else []
    if not _has_gate_hook(stop):
        stop.append(_hook_entry(agent, aigis))
        hooks["Stop"] = stop
        data["hooks"] = hooks
        added.append(f"Stop hook: {_command_for(agent, aigis)} (timeout {HOOK_TIMEOUT_SECONDS} seconds)")
    if agent == "claude-code":
        perms = data.get("permissions") or {}
        deny = perms.get("deny") if isinstance(perms.get("deny"), list) else []
        for rule in deny_rules(aigis):
            if rule in deny:
                continue
            deny.append(rule)
            perms["deny"] = deny
            data["permissions"] = perms
            added.append(f"permission rule (deny): {rule}")
    if not added:
        return {"file": file, "display": rel, "text": None, "added": added, "existed": exists, "aigis": aigis}
    m = re.search(r"^([ \t]+)\S", raw, re.MULTILINE) if exists else None
    indent = m.group(1) if m else "  "
    return {"file": file, "display": rel, "text": json.dumps(data, indent=indent, ensure_ascii=False) + "\n", "added": added, "existed": exists, "aigis": aigis}


def apply(p: dict) -> None:
    if p["text"] is None:
        return
    file: Path = p["file"]
    file.parent.mkdir(parents=True, exist_ok=True)
    mode = 0o644
    try:
        mode = file.stat().st_mode & 0o777
    except OSError:
        pass
    tmp = file.with_name(f"{file.name}.{os.getpid()}.tmp")
    tmp.write_bytes(p["text"].encode("utf-8"))
    os.chmod(tmp, mode)
    os.replace(tmp, file)
