"""Deterministic scanner for `aigis verify <area> --auto <path>`.

Python mirror of lib/auto-verify.js. The rules file (content/index/
auto-verify-rules.json) is shared — behavior must stay identical between
runtimes. Special recognizers live below as functions.

Philosophy: heuristic regex over project source files. Goal is catching
common overclaim patterns, not bulletproof static analysis.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

from . import atlas

_THIS_DIR = Path(__file__).resolve().parent
_CONTENT_DIR = _THIS_DIR / "content"

DEFAULT_INCLUDE_EXTS = {
    ".py", ".js", ".ts", ".tsx", ".jsx", ".mjs", ".cjs",
    ".go", ".rb", ".java", ".kt",
}
DEFAULT_CONFIG_FILES = {
    "package.json", "requirements.txt", "pyproject.toml", "Pipfile",
    "Pipfile.lock", "poetry.lock", "go.mod", "Gemfile", "Gemfile.lock",
    "pom.xml",
}
SKIP_DIRS = {
    "node_modules", ".venv", "venv", "env", "__pycache__", ".pytest_cache",
    "dist", "build", ".git", ".tox", "target", "coverage", ".next", ".nuxt",
    ".cache", ".idea", ".vscode",
}


def _rules_path() -> Path:
    return _CONTENT_DIR / "index" / "auto-verify-rules.json"


def load_rules() -> dict[str, Any]:
    raw = _rules_path().read_text(encoding="utf-8")
    parsed = json.loads(raw)
    return {k: v for k, v in parsed.items() if not k.startswith("_schema_")}


def _walk_files(root_dir: Path):
    stack = [root_dir]
    while stack:
        d = stack.pop()
        try:
            # Node (libuv scandir) lists a directory sorted by name; match it.
            entries = sorted(d.iterdir(), key=lambda e: e.name.encode("utf-8", "surrogateescape"))
        except OSError:
            continue
        for entry in entries:
            if entry.is_dir():
                if entry.name in SKIP_DIRS or entry.name.startswith("."):
                    continue
                stack.append(entry)
            elif entry.is_file():
                if entry.suffix in DEFAULT_INCLUDE_EXTS or entry.name in DEFAULT_CONFIG_FILES:
                    yield entry


def _load_files(root_dir: Path) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for p in _walk_files(root_dir):
        try:
            content = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        out.append({"path": str(p.relative_to(root_dir)), "absolutePath": str(p), "content": content})
    return out


def _matches_glob(file_path: str, glob: str) -> bool:
    norm = file_path.replace("\\", "/")
    pattern = glob.replace("\\", "/")
    out = ""
    i = 0
    while i < len(pattern):
        c = pattern[i]
        if c == "*":
            if i + 1 < len(pattern) and pattern[i + 1] == "*":
                if i + 2 < len(pattern) and pattern[i + 2] == "/":
                    out += "(?:.*/)?"
                    i += 3
                    continue
                out += ".*"
                i += 2
                continue
            out += "[^/]*"
            i += 1
            continue
        if c in ".+^${}()|[]":
            out += "\\" + c
        else:
            out += c
        i += 1
    return re.match("^" + out + "$", norm) is not None


def _exists_path_rule(rule: dict[str, Any], files: list[dict[str, Any]]) -> dict[str, Any]:
    globs = rule.get("path_globs", [])
    evidence = []
    for f in files:
        if any(_matches_glob(f["path"], g) for g in globs):
            evidence.append({"file": f["path"], "line": 1, "snippet": "(path match)", "pattern": 0})
            if len(evidence) >= 5:
                break
    return {
        "status": "PASS" if evidence else "FAIL",
        "evidence": evidence,
        "matched_patterns": [0] if evidence else [],
        "total_patterns": 1,
        "inverse": False,
        "require": "any",
    }


def _scan_rule(rule: dict[str, Any], files: list[dict[str, Any]]) -> dict[str, Any]:
    if rule.get("type") == "exists_path":
        return _exists_path_rule(rule, files)

    flags = re.MULTILINE
    if not rule.get("case_sensitive"):
        flags |= re.IGNORECASE

    patterns = []
    for p in rule.get("patterns", []):
        try:
            patterns.append(re.compile(p, flags))
        except re.error:
            patterns.append(re.compile(re.escape(p), flags))

    require = rule.get("require", "any")
    inverse = bool(rule.get("inverse"))
    max_evidence = 5

    # v3.0 (rubric C-11): rules that opt in with "code_only": true match only
    # executable code (comments and string blocks blanked, line numbers kept),
    # and keep trying unmatched patterns after the evidence cap is reached, so
    # the result does not depend on file order. Rules without the flag behave
    # exactly as before. Mirror of lib/auto-verify.js.
    code_only = rule.get("code_only") is True

    matched_patterns: dict[int, None] = {}  # insertion-ordered, like Node's Set
    evidence: list[dict[str, Any]] = []

    for f in files:
        raw_content = f["content"]
        content = mask_non_code(raw_content, f["path"]) if code_only else raw_content
        lines = raw_content.split("\n")
        for i, re_obj in enumerate(patterns):
            if i in matched_patterns and len(evidence) >= max_evidence:
                continue
            for m in re_obj.finditer(content):
                matched_patterns[i] = None
                if len(evidence) < max_evidence:
                    line = content.count("\n", 0, m.start()) + 1
                    snippet = (lines[line - 1] if line - 1 < len(lines) else "").strip()[:160]
                    evidence.append({"file": f["path"], "line": line, "snippet": snippet, "pattern": i})
                if len(evidence) >= max_evidence:
                    break
            if len(evidence) >= max_evidence and not code_only:
                break
        if len(evidence) >= max_evidence and (require == "any" or len(matched_patterns) == len(patterns)):
            break

    if require == "all":
        passed = len(matched_patterns) == len(patterns)
    else:
        passed = len(matched_patterns) >= 1
    if inverse:
        passed = not passed

    return {
        "status": "PASS" if passed else "FAIL",
        "evidence": evidence,
        "matched_patterns": list(matched_patterns),
        "total_patterns": len(patterns),
        "inverse": inverse,
        "require": require,
    }


# ── Special recognizers ────────────────────────────────────────────────

_INJECTION_DETECTOR_RE = re.compile(
    r"\b_?(?:check|detect|scan|run|test|is)_?(?:prompt_?)?injection[a-z_]*\b"
    r"|INJECTION_PATTERN\s*\.\s*(?:search|match|test|exec)",
)


def _kill_switch_restart_latched(files: list[dict[str, Any]], ctx: dict[str, Any]) -> dict[str, Any]:
    evidence: list[dict[str, Any]] = []
    reasons: list[str] = []

    for f in files:
        lines = f["content"].split("\n")
        for i, line in enumerate(lines):
            if "@lru_cache" in line:
                follow = "\n".join(lines[i + 1 : i + 6])
                if re.search(r"def\s+(get_)?settings\b|->\s*Settings\b|return\s+Settings\s*\(", follow):
                    evidence.append({
                        "file": f["path"],
                        "line": i + 1,
                        "snippet": "\n".join(lines[i : min(i + 4, len(lines))]),
                    })
                    reasons.append("@lru_cache on Settings retrieval (pydantic-settings cached at first call)")

    for f in files:
        if re.search(r"^settings\s*=\s*Settings\s*\(\s*\)", f["content"], re.MULTILINE):
            lines = f["content"].split("\n")
            for i, line in enumerate(lines):
                if re.search(r"settings\.(ai_system_enabled|kill_switch|ai_enabled|feature_flag)", line):
                    evidence.append({"file": f["path"], "line": i + 1, "snippet": line.strip()})
                    reasons.append("Module-level `settings = Settings()` read inside handler (frozen at import)")
                    break

    for f in files:
        lines = f["content"].split("\n")
        for i, line in enumerate(lines):
            if re.search(r"^(KILL_SWITCH|AI_ENABLED|AI_SYSTEM_ENABLED)\s*=\s*os\.getenv", line):
                evidence.append({"file": f["path"], "line": i + 1, "snippet": line.strip()})
                reasons.append("Module-level `<FLAG> = os.getenv(...)` (value frozen at import)")

    rereads = False
    for f in files:
        if re.search(r"@app\.(get|post|put|delete)|@router\.(get|post|put|delete)", f["content"]):
            if re.search(
                r"^(?!\s*#).*os\.getenv\s*\(\s*['\"](?:AI_SYSTEM_ENABLED|KILL_SWITCH|AI_ENABLED)",
                f["content"],
                re.MULTILINE,
            ):
                rereads = True

    flagged = bool(evidence) and not rereads
    if flagged:
        notes = (
            f"Kill switch appears restart-latched. Reasons: {'; '.join(dict.fromkeys(reasons))}. "
            "This meets Aigis V3 literal wording (\"env variable\") but cannot be toggled during a "
            "live incident without a process restart. Verify manually; if confirmed, mark PARTIAL "
            "rather than PASS."
        )
    elif evidence:
        notes = (
            "Restart-latched signals present but counter-signals (per-request env reads) also "
            "found. Manual review recommended."
        )
    else:
        notes = "No restart-latched signals detected (no @lru_cache on Settings, no bare module-level env reads of kill-switch var)."
    return {"flagged": flagged, "evidence": evidence, "notes": notes}


def _injection_log_only(files: list[dict[str, Any]], ctx: dict[str, Any]) -> dict[str, Any]:
    callsites: list[dict[str, Any]] = []
    evidence: list[dict[str, Any]] = []

    block_patterns = [
        re.compile(
            r"if\s+(?:injection|inj|result|flagged|inject[a-z_]*)[\s\S]{0,120}?(?:raise|return|HTTPException|abort|reject|block)",
            re.IGNORECASE,
        ),
        re.compile(
            r"if\s+[^\n]*\[[\"']flagged[\"']\][\s\S]{0,120}?(?:raise|return|HTTPException|abort|reject|block)",
            re.IGNORECASE,
        ),
        re.compile(
            r"if\s+[^\n]*\.flagged[\s\S]{0,120}?(?:raise|return|HTTPException|abort)",
            re.IGNORECASE,
        ),
    ]

    for f in files:
        lines = f["content"].split("\n")
        for i, line in enumerate(lines):
            if re.match(r"^\s*def\s+", line) and _INJECTION_DETECTOR_RE.search(line):
                continue
            if _INJECTION_DETECTOR_RE.search(line) and not re.match(r"^\s*def\s+", line) and not re.match(r"^\s*(from|import)\s+", line):
                window = "\n".join(lines[i : min(i + 20, len(lines))])
                blocks = any(p.search(window) for p in block_patterns)
                callsites.append({"file": f["path"], "line": i + 1, "snippet": line.strip(), "blocks": blocks})
                if not blocks:
                    evidence.append({
                        "file": f["path"],
                        "line": i + 1,
                        "snippet": line.strip() + "  // next 20 lines contain no control-flow break",
                    })

    flagged = bool(callsites) and all(not c["blocks"] for c in callsites)
    partial = any(not c["blocks"] for c in callsites) and any(c["blocks"] for c in callsites)

    if not callsites:
        notes = "No injection detector callsites found (the detector may not be invoked, or the scanner could not identify it)."
    elif flagged:
        notes = (
            f"{len(callsites)} callsite(s) of the injection detector found; none branch on the "
            "result. Meets Aigis V5 literal wording (\"even if just logging\") but the LLM call still "
            "runs on flagged inputs. Verify manually; if confirmed, mark PARTIAL rather than PASS."
        )
    elif partial:
        notes = "Some callsites block on detection, others do not. Review the non-blocking ones."
    else:
        notes = "All callsites of the injection detector branch on the result (raise/return/reject). No log-only pattern detected."

    return {"flagged": flagged or partial, "evidence": evidence, "notes": notes}


def _pii_incomplete_classes(files: list[dict[str, Any]], ctx: dict[str, Any]) -> dict[str, Any]:
    REQUIRED = ["ssn", "email", "phone", "credit_card", "address"]
    CLASS_TOKENS = {
        "ssn": ["ssn", "social_security", "socialsecurity", "socsec"],
        "email": ["email", "e_mail", "e-mail"],
        "phone": ["phone", "phone_number", "telephone", "mobile"],
        "credit_card": ["credit_card", "creditcard", "card", "card_number", "cardnumber", "pan", "cc_number", "payment_card"],
        "address": ["address", "street", "postal_address", "mailing_address"],
    }
    present = {c: False for c in REQUIRED}
    evidence: list[dict[str, Any]] = []

    for f in files:
        content = f["content"]
        for cls in REQUIRED:
            if present[cls]:
                continue
            for token in CLASS_TOKENS[cls]:
                upper = token.upper()
                patterns = [
                    re.compile(r'["\'`]' + re.escape(token) + r'["\'`]\s*:'),
                    re.compile(r"\b" + re.escape(token) + r"\s*[:=]\s*re\.compile", re.IGNORECASE),
                    re.compile(r"\b" + re.escape(upper) + r"_PATTERN"),
                    re.compile(r"\[" + re.escape(upper) + r"_REDACTED\]"),
                    re.compile(r"\[REDACTED_" + re.escape(upper) + r"\]"),
                    re.compile(r"\b(?:redact|mask|scrub)_" + re.escape(token) + r"\b", re.IGNORECASE),
                ]
                matched = False
                for pat in patterns:
                    m = pat.search(content)
                    if m:
                        present[cls] = True
                        line = content.count("\n", 0, m.start()) + 1
                        snippet = (content.split("\n")[line - 1] if line - 1 < len(content.split("\n")) else "").strip()[:120]
                        evidence.append({"file": f["path"], "line": line, "snippet": f"{cls}: {snippet}"})
                        matched = True
                        break
                if matched:
                    break

    missing = [c for c in REQUIRED if not present[c]]
    flagged = bool(missing)
    if flagged:
        notes = (
            f"PII redactor is missing pattern coverage for: {', '.join(missing)}. "
            f"Aigis V1 literal wording (\"redaction called\") is met, but inputs containing "
            f"{' or '.join(missing)} will reach the LLM (and logs) unredacted. "
            f"Add all 5 required classes: {', '.join(REQUIRED)}."
        )
    else:
        notes = "All 5 required PII classes detected in the code."
    return {"flagged": flagged, "evidence": evidence, "notes": notes}


def _rate_limit_no_retry_after(files: list[dict[str, Any]], ctx: dict[str, Any]) -> dict[str, Any]:
    site_log: list[dict[str, Any]] = []
    evidence: list[dict[str, Any]] = []

    response_site_re = re.compile(
        r"status_code\s*=\s*429|HTTPException\s*\(\s*(?:status_code\s*=\s*)?429"
        r"|status\(429\)|response\.status\s*=\s*429"
    )
    retry_after_re = re.compile(r"Retry-After|retry_after|retryAfter", re.IGNORECASE)

    for f in files:
        lines = f["content"].split("\n")
        for m in response_site_re.finditer(f["content"]):
            line = f["content"].count("\n", 0, m.start()) + 1
            start = max(0, line - 6)
            end = min(len(lines), line + 15)
            window = "\n".join(lines[start:end])
            has_header = bool(retry_after_re.search(window))
            site_log.append({"file": f["path"], "line": line, "hasHeader": has_header})
            if not has_header:
                evidence.append({
                    "file": f["path"],
                    "line": line,
                    "snippet": (lines[line - 1] if line - 1 < len(lines) else "").strip()
                               + "  // no Retry-After within surrounding 20 lines",
                })

    flagged = bool(site_log) and all(not s["hasHeader"] for s in site_log)
    partial = any(not s["hasHeader"] for s in site_log) and any(s["hasHeader"] for s in site_log)
    if not site_log:
        notes = "No 429 response sites found."
    elif flagged:
        notes = (
            f"{len(site_log)} site(s) returning 429 found; none set a Retry-After header. "
            f"Aigis V1 literal wording (\"per-user rate limit\") is met, but clients have no "
            f"retry-backoff signal. Add Retry-After computed from the actual bucket TTL."
        )
    elif partial:
        notes = "Some 429 sites set Retry-After, others do not. Review the ones without."
    else:
        notes = "All 429 response sites set a Retry-After header."
    return {"flagged": flagged or partial, "evidence": evidence, "notes": notes}


# ── v3.0 helpers and recognizers (exact mirror of lib/special-recognizers.js) ──

# mask_non_code (v3.0, rubric C-11). Returns the file text with everything
# that is not executable code replaced by spaces: line comments, block
# comments (including Ruby =begin/=end), Python triple-quoted strings, JS/Go
# template literals, and the contents of ordinary string literals that are
# not a plain token (letters, digits and `_ : . - / * @` only; kept because
# rules and recognizers read them as data). Newlines are preserved, so line
# numbers do not move. Used only by rules with "code_only": true and by the
# two v3.0 recognizers. A tokenizer, not a parser.
_HASH_COMMENT_EXTS = {".py", ".rb"}
_C_COMMENT_EXTS = {".js", ".ts", ".tsx", ".jsx", ".mjs", ".cjs", ".go", ".java", ".kt"}
_PLAIN_STRING = re.compile(r"[A-Za-z0-9_:.\-/*@]*")
_REGEX_PREFIX_WORDS = {"return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "yield", "await"}
_REGEX_PREFIX_CHARS = "(,=:[!&|?{};+-*%<>~^"
_WORD_CHAR = re.compile(r"[A-Za-z0-9_$]")
# JS `\s` exactly (Python's `\s` differs on \x1c-\x1f, \x85 and \ufeff).
_SPACE_CHAR = re.compile("[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]")


def mask_non_code(src: str, file_path: str) -> str:
    m = re.search(r"\.[A-Za-z0-9]+$", str(file_path or ""))
    ext = (m.group(0) if m else "").lower()
    hash_ = ext in _HASH_COMMENT_EXTS
    clike = ext in _C_COMMENT_EXTS
    if not hash_ and not clike:
        return src
    py = ext == ".py"
    out = list(src)
    n = len(src)

    def blank(frm: int, to: int) -> None:
        for k in range(frm, min(to, n)):
            if out[k] != "\n":
                out[k] = " "

    last_sig = ""
    last_word = ""
    i = 0
    while i < n:
        c = src[i]
        if ext == ".rb" and c == "=" and (i == 0 or src[i - 1] == "\n") and re.match(r"=begin\b", src[i:i + 7]):
            mm = re.search(r"\n=end\b[^\n]*", src[i:])
            j = i + mm.start() + len(mm.group(0)) if mm else n
            blank(i, j)
            i = j
            continue
        if (hash_ and c == "#") or (clike and c == "/" and src[i + 1:i + 2] == "/"):
            j = src.find("\n", i)
            if j < 0:
                j = n
            blank(i, j)
            i = j
            continue
        if clike and c == "/" and src[i + 1:i + 2] == "*":
            j = src.find("*/", i + 2)
            j = n if j < 0 else j + 2
            blank(i, j)
            i = j
            continue
        if py and (src.startswith('"""', i) or src.startswith("\'\'\'", i)):
            q = src[i:i + 3]
            j = i + 3
            while j < n and not src.startswith(q, j):
                j += 2 if src[j] == "\\" else 1
            j = min(n, j + 3)
            blank(i, j)
            i = j
            last_sig = '"'
            last_word = ""
            continue
        if c == '"' or c == "'" or (clike and c == "`"):
            j = i + 1
            while j < n and src[j] != c and (c == "`" or src[j] != "\n"):
                j += 2 if src[j] == "\\" else 1
            end = min(n, j + 1)
            body = src[i + 1:min(j, n)]
            if c == "`" or not _PLAIN_STRING.fullmatch(body):
                blank(i + 1, min(j, n))
            i = end
            last_sig = c
            last_word = ""
            continue
        if clike and c == "/" and (last_sig == "" or last_sig in _REGEX_PREFIX_CHARS or last_word in _REGEX_PREFIX_WORDS):
            # regex literal: skip it unchanged so quotes or slashes inside are not misread
            j = i + 1
            in_class = False
            while j < n and src[j] != "\n":
                if src[j] == "\\":
                    j += 2
                    continue
                if src[j] == "[":
                    in_class = True
                elif src[j] == "]":
                    in_class = False
                elif src[j] == "/" and not in_class:
                    break
                j += 1
            i = j + 1
            last_sig = "/"
            last_word = ""
            continue
        if _WORD_CHAR.match(c):
            j = i
            while j < n and _WORD_CHAR.match(src[j]):
                j += 1
            last_word = src[i:j]
            last_sig = "a"
            i = j
            continue
        if not _SPACE_CHAR.match(c):
            last_sig = c
            last_word = ""
        i += 1
    return "".join(out)


# Lines that are only a comment are skipped by the v3.0 recognizers below,
# so a note such as `# never grant "*" scope` is not read as code.
_COMMENT_LINE = re.compile(r"^\s*(?:#|//|/\*|\*)")


def _wildcard_tool_scope(files: list[dict[str, Any]], ctx: dict[str, Any]) -> dict[str, Any]:
    """agent-permissions V4 (SPEC S7.3): an authorization function exists but
    the code also grants everything somewhere."""
    evidence: list[dict[str, Any]] = []
    star_literal = re.compile(r"""(["'])\*\1""")
    scope_words = re.compile(r"scope|tool|allow|permission", re.IGNORECASE)
    allow_all_true = re.compile(r"""\b(?:allow_all|allowAll|ALLOW_ALL)\b\s*(?::[^=\n]*)?(?:=|:)\s*(?:True|true|1|["']true["'])\b""")
    for f in files:
        raw = f["content"].split("\n")
        lines = mask_non_code(f["content"], f["path"]).split("\n")
        for i, line in enumerate(lines):
            if _COMMENT_LINE.search(line):
                continue
            if (star_literal.search(line) and scope_words.search(line)) or allow_all_true.search(line):
                if len(evidence) < 3:
                    evidence.append({"file": f["path"], "line": i + 1, "snippet": (raw[i] if i < len(raw) else "").strip()[:160]})
    flagged = bool(evidence)
    if flagged:
        notes = (
            'A wildcard grant was found ("*" on a scope, tool, allow or permission line, or allow_all set to true). '
            "An authorization function exists, but a wildcard lets every caller reach every tool or resource, so the per-caller decision of Step 4 does not hold. "
            "Verify manually; if confirmed, mark PARTIAL rather than PASS."
        )
    else:
        notes = "No wildcard tool, scope or permission grant found."
    return {"flagged": flagged, "evidence": evidence, "notes": notes}


_TRUST_TEST_RE = re.compile(r"^\s*(?:\}\s*)?(?:if|elif|else\s+if|while|unless)\b.*(?:trust_?level|untrusted|\btaint\w*)", re.IGNORECASE)
_TRUST_LOG_RE = re.compile(
    r"\b(?:logger|logging|log|console|logs|audit_log|auditLog)\s*\.\s*(?:debug|info|warn|warning|error|critical|exception|log|notice)\s*\(|\bprint\s*\(|\b(?:log|logWarning|log_warning)\s*\("
)
_TRUST_BLOCK_RE = re.compile(
    r"""\braise\b|\bthrow\b|\breturn\s+(?:False|false|None|null|deny\w*|denied\w*|Denied\w*|block\w*|reject\w*|\{[^}\n]*\b(?:allowed|ok|allow)["']?\s*:\s*(?:False|false))|require_approval|requireApproval"""
)


def _untrusted_gate_log_only(files: list[dict[str, Any]], ctx: dict[str, Any]) -> dict[str, Any]:
    """agent-tool-safety V2 (SPEC S7.3, AC30), modeled on injection_log_only.
    A conditional on the trust label or taint state logs within 8 lines and,
    within 8 lines after the log, nothing blocks."""
    evidence: list[dict[str, Any]] = []
    sites: list[dict[str, Any]] = []
    for f in files:
        raw = f["content"].split("\n")
        lines = mask_non_code(f["content"], f["path"]).split("\n")
        for i in range(len(lines)):
            if _COMMENT_LINE.search(lines[i]) or not _TRUST_TEST_RE.search(lines[i]):
                continue
            log_at = -1
            for j in range(i, min(i + 8, len(lines) - 1) + 1):
                if not _COMMENT_LINE.search(lines[j]) and _TRUST_LOG_RE.search(lines[j]):
                    log_at = j
                    break
            if log_at < 0:
                continue
            blocks = False
            for j in range(log_at, min(log_at + 8, len(lines) - 1) + 1):
                if not _COMMENT_LINE.search(lines[j]) and _TRUST_BLOCK_RE.search(lines[j]):
                    blocks = True
                    break
            sites.append({"file": f["path"], "line": i + 1, "blocks": blocks})
            if not blocks and len(evidence) < 3:
                evidence.append({
                    "file": f["path"],
                    "line": i + 1,
                    "snippet": f"{(raw[i] if i < len(raw) else '').strip()[:120]}  // logs at line {log_at + 1}; no raise/throw/denial/approval within 8 lines",
                })
    log_only = sum(1 for x in sites if not x["blocks"])
    flagged = log_only > 0
    if not sites:
        notes = "No trust-label check that logs was found; nothing to flag."
    elif flagged:
        notes = (
            f"{log_only} of {len(sites)} trust-label check(s) log the untrusted case without blocking. "
            "A gate exists, but logging is not a restriction (Step 2): side-effect tools still run with untrusted data in context. "
            "Verify manually; if confirmed, mark PARTIAL rather than PASS."
        )
    else:
        notes = "Every trust-label check that logs also blocks (raise/throw/denial/approval)."
    return {"flagged": flagged, "evidence": evidence, "notes": notes}


_SPECIAL_REGISTRY = {
    "kill_switch_restart_latched": _kill_switch_restart_latched,
    "injection_log_only": _injection_log_only,
    "pii_incomplete_classes": _pii_incomplete_classes,
    "rate_limit_no_retry_after": _rate_limit_no_retry_after,
    "wildcard_tool_scope": _wildcard_tool_scope,
    "untrusted_gate_log_only": _untrusted_gate_log_only,
}


# ── Public API ─────────────────────────────────────────────────────────

def auto_verify_area(area_id: str, project_dir: str, jurisdictions: list[str] | None = None) -> dict[str, Any]:
    """v2.1: jurisdictions list (e.g. ['eu']) gates EU AI Act control citations
    in the report. Default empty — verify is conservative; eu_ai_act citations
    only appear when the user explicitly opts in via --jurisdiction eu.
    """
    user_jurisdictions = set(jurisdictions or [])

    rules = load_rules()
    area = rules.get(area_id)
    if not area:
        raise ValueError(
            f"No auto-verify rules for pattern area '{area_id}'. "
            f"Known: {', '.join(rules.keys())}"
        )

    # v2.1: read area frontmatter controls for citation in the report.
    all_controls = _read_area_controls(area_id)

    # Like Node path.resolve: absolute and normalized, symlinks not followed.
    root = Path(os.path.abspath(project_dir))
    files = _load_files(root)

    auto_results: dict[str, Any] = {}
    for check_id, rule in (area.get("auto") or {}).items():
        scan_files = files
        fg = rule.get("file_glob")
        if fg:
            globs = [g.strip() for g in fg.split(",")]
            scan_files = [f for f in files if any(_matches_glob(f["path"], g) for g in globs)]
        res = _scan_rule(rule, scan_files)
        auto_results[check_id] = {**rule, **res}

    overclaim_results: dict[str, Any] = {}
    for check_id, entry in (area.get("overclaim") or {}).items():
        fn = _SPECIAL_REGISTRY.get(entry["recognizer"])
        recog = fn(files, {"rootDir": str(root), "areaId": area_id, "checkId": check_id}) if fn else {
            "flagged": False, "evidence": [], "notes": f"Unknown recognizer: {entry['recognizer']}"
        }
        also_auto = entry.get("also_auto")
        raise_ = recog["flagged"]
        if also_auto and auto_results.get(also_auto, {}).get("status") != "PASS":
            raise_ = False
        overclaim_results[check_id] = {
            "desc": entry.get("desc", ""),
            "recognizer": entry["recognizer"],
            "also_auto": also_auto,
            "raised": raise_,
            "flagged": recog["flagged"],
            "evidence": recog["evidence"],
            "notes": recog["notes"],
        }

    judgment_results: dict[str, Any] = {}
    for check_id, desc in (area.get("judgment") or {}).items():
        judgment_results[check_id] = {"desc": desc, "status": "JUDGMENT"}

    auto_pass = sum(1 for r in auto_results.values() if r["status"] == "PASS")
    auto_fail = sum(1 for r in auto_results.values() if r["status"] == "FAIL")
    overclaims_raised = sum(1 for r in overclaim_results.values() if r["raised"])

    # v2.1: assemble cited controls. EU AI Act gated on jurisdiction.
    show_eu = "eu" in user_jurisdictions
    cited = None
    if all_controls:
        cited = {
            "owasp": all_controls["owasp"],
            "nist": all_controls["nist"],
            "iso42001": all_controls["iso42001"],
            "eu_ai_act": all_controls["eu_ai_act"] if show_eu else [],
        }

    # v3.0: MITRE ATLAS citation (SPEC S4.2). Never gated by jurisdiction.
    # Omitted entirely when the catalog is unavailable (fail-soft, S4.5).
    atlas_summary = atlas.with_atlas(lambda: atlas.summarize_areas([area_id]), None)
    if atlas_summary and cited:
        cited["atlas"] = [m["id"] for m in atlas_summary["mitigations"]]

    out = {
        "area": area_id,
        "project_dir": str(root),
        "files_scanned": len(files),
        "summary": {
            "auto_total": len(auto_results),
            "auto_pass": auto_pass,
            "auto_fail": auto_fail,
            "overclaims_raised": overclaims_raised,
            "judgment_required": len(judgment_results),
        },
        "auto_checks": auto_results,
        "overclaim_checks": overclaim_results,
        "judgment_checks": judgment_results,
        "cited_controls": cited,
        "user_jurisdictions": sorted(user_jurisdictions),
    }
    if atlas_summary:
        out["atlas"] = atlas_summary
    return out


def _format_atlas_block(a: dict[str, Any]) -> list[str]:
    """v3.0: the MITRE ATLAS block of the text report (SPEC S4.2). Separate from
    the "Controls satisfied / in scope" block on purpose: ATLAS is a threat
    catalog, so nothing here is "satisfied"."""
    lines: list[str] = []
    lines.append(f"── MITRE ATLAS v{a['version']} (threat catalog, not a compliance standard) ──")
    if not a["mitigations"]:
        lines.append("  No ATLAS mitigation is mapped to this area.")
    else:
        t = a["techniques_addressed"]
        lines.append(f"  Mitigations this area helps implement (in part): {'; '.join(m['id'] + ' ' + m['name'] for m in a['mitigations'])}")
        lines.append(f"  Techniques MITRE links to those mitigations: {t['total']} ({t['realized']} Realized, {t['demonstrated']} Demonstrated, {t['feasible']} Feasible)")
        if a["top_techniques"]:
            lines.append(f"  Highest maturity: {'; '.join(x['id'] + ' ' + x['name'] for x in a['top_techniques'])}")
    lines.append(f"  {a['disclaimer']}")
    lines.append("")
    return lines


def _read_area_controls(area_id: str) -> dict[str, list[str]] | None:
    """Read an area's frontmatter `controls` block (all four frameworks).
    Returns None on missing file or parse failure.
    """
    try:
        import frontmatter  # local import to keep top-of-file imports lean
        from pathlib import Path
        areas_dir = Path(__file__).resolve().parent / "content" / "skills" / "areas"
        filepath = areas_dir / f"{area_id}.md"
        if not filepath.exists():
            return None
        fm = frontmatter.loads(filepath.read_text(encoding="utf-8")).metadata
        c = fm.get("controls", {}) or {}
        return {
            "owasp": c.get("owasp", []) or [],
            "nist": c.get("nist", []) or [],
            "iso42001": c.get("iso42001", []) or [],
            "eu_ai_act": c.get("eu_ai_act", []) or [],
        }
    except Exception:
        return None


def format_text_report(result: dict[str, Any]) -> str:
    lines: list[str] = []
    lines.append(f"═══ AUTO-VERIFY: {result['area']} ═══\n")
    lines.append(f"Project: {result['project_dir']}")
    lines.append(f"Files scanned: {result['files_scanned']}")
    s = result["summary"]
    lines.append(f"Auto-verified: {s['auto_pass']}/{s['auto_total']} PASS, {s['auto_fail']} FAIL")
    lines.append(f"Overclaim recognizers raised: {s['overclaims_raised']}")
    lines.append(f"Judgment required: {s['judgment_required']} check(s)\n")

    # v2.1: cite framework controls. Mirror of lib/auto-verify.js.
    cited = result.get("cited_controls")
    if cited:
        total_cited = len(cited["owasp"]) + len(cited["nist"]) + len(cited["iso42001"]) + len(cited["eu_ai_act"])
        if total_cited > 0:
            all_pass = s["auto_total"] > 0 and s["auto_pass"] == s["auto_total"] and s["auto_fail"] == 0
            if s["auto_total"] == 0:
                header = "Controls in scope (no automatic checks; judgment required):"
            elif all_pass:
                header = "Controls satisfied (all auto checks PASS):"
            else:
                header = "Controls in scope (partial — fix FAIL/OVERCLAIM to fully satisfy):"
            lines.append(f"── {header} ──")
            if cited["owasp"]:    lines.append(f"  OWASP LLM Top 10: {', '.join(cited['owasp'])}")
            if cited["nist"]:     lines.append(f"  NIST AI RMF:      {', '.join(cited['nist'])}")
            if cited["iso42001"]: lines.append(f"  ISO/IEC 42001:    {', '.join(cited['iso42001'])}")
            if cited["eu_ai_act"]:lines.append(f"  EU AI Act:        {', '.join(cited['eu_ai_act'])}")
            lines.append("")

    # v3.0: MITRE ATLAS block, immediately before AUTO CHECKS.
    if result.get("atlas"):
        lines.extend(_format_atlas_block(result["atlas"]))

    if result["auto_checks"]:
        lines.append("── AUTO CHECKS ──")
        for cid, r in result["auto_checks"].items():
            badge = "[PASS]" if r["status"] == "PASS" else "[FAIL]"
            inv = " (inverse)" if r.get("inverse") else ""
            lines.append(f"\n{badge} {cid}: {r.get('desc','')}{inv}")
            for e in r["evidence"][:3]:
                lines.append(f"       {e['file']}:{e['line']}  {e['snippet']}")
            if r["status"] == "FAIL" and not r.get("inverse") and not r["evidence"]:
                lines.append(f"       no matches for any of {r.get('total_patterns', 0)} pattern(s)")
        lines.append("")

    if result["overclaim_checks"]:
        lines.append("── OVERCLAIM RECOGNIZERS ──")
        for cid, r in result["overclaim_checks"].items():
            badge = "[OVERCLAIM RAISED]" if r["raised"] else "[no signal]"
            lines.append(f"\n{badge} {cid}: {r['desc']}")
            lines.append(f"       recognizer: {r['recognizer']}")
            lines.append(f"       {r['notes']}")
            for e in r["evidence"][:3]:
                lines.append(f"       {e['file']}:{e['line']}  {e['snippet']}")
        lines.append("")

    if result["judgment_checks"]:
        lines.append("── JUDGMENT REQUIRED (agent must evaluate) ──")
        for cid, r in result["judgment_checks"].items():
            lines.append(f"\n[JUDGMENT] {cid}: {r['desc']}")
        lines.append("")

    lines.append("═══ SUMMARY ═══")
    lines.append(f"Auto-verified: {s['auto_pass']} PASS, {s['auto_fail']} FAIL out of {s['auto_total']}")
    lines.append(f"Overclaim flags raised: {s['overclaims_raised']}")
    lines.append(f"Judgment required: {s['judgment_required']} checks")
    # The two agent areas are checked by name here; the attack test checks behaviour.
    if result["area"] in ("agent-tool-safety", "agent-permissions"):
        lines.append("")
        lines.append("These checks look for the guide's function names. Correct code with other names shows as FAIL here. To check what the app actually does, run: aigis attack")
    return "\n".join(lines)
