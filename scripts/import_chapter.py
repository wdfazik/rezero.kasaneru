#!/usr/bin/env python3
"""Import a chapter from a .docx file into the Kasaneru site.

Creates data/chapters/<id>.json (with each paragraph as a separate entry in
"paragraphs") and registers or updates the chapter in data/chapters/index.json.

Zero external dependencies — uses only the Python 3 standard library.

Examples:
  python scripts/import_chapter.py path/to/prologue-02.docx
  python scripts/import_chapter.py chapter.docx --id chapter-01 --arc arc-1 --arc-title "Глава 1" --title "Название" --label "Глава первая" --jp "日本語"
  python scripts/import_chapter.py chapter.docx --dry-run
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W = f"{{{W_NS}}}"

SCENE_BREAK_RE = re.compile(r"^(?:[×x*✳•·~—–-]\s*){3,}$", re.IGNORECASE)
SECTION_NUM_RE = re.compile(r"^\d{1,3}$")
JP_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]")
QUOTES_RE = re.compile(r'^[«"„“](.+)[»"“”]$')

CYR_TO_LAT = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "yo",
    "ж": "zh", "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m",
    "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u",
    "ф": "f", "х": "h", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "sch",
    "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya",
}


def is_scene_break(line: str) -> bool:
    return bool(SCENE_BREAK_RE.match(line.strip()))


def clean_line(text: str) -> str:
    text = text.replace("\u00a0", " ").replace("\u200b", "")
    text = re.sub(r"[ \t]+", " ", text).strip()
    return text


def normalize_all_caps(text: str) -> str:
    letters = [c for c in text if c.isalpha()]
    if letters and all(c.isupper() for c in letters):
        return text[0].upper() + text[1:].lower()
    return text


def slugify(text: str) -> str:
    out: list[str] = []
    for ch in text.lower():
        if ch in CYR_TO_LAT:
            out.append(CYR_TO_LAT[ch])
        elif ch.isascii() and ch.isalnum():
            out.append(ch)
        else:
            out.append("-")
    slug = re.sub(r"-+", "-", "".join(out)).strip("-")
    return slug or "chapter"


def _flag_enabled(rpr: ET.Element | None, tag: str) -> bool:
    if rpr is None:
        return False
    el = rpr.find(f"{W}{tag}")
    if el is None:
        return False
    val = el.attrib.get(f"{W}val", "true").lower()
    return val not in ("0", "false", "off", "none")


def _wrap_styled(text: str, bold: bool, italic: bool) -> str:
    if not (bold or italic) or not text.strip():
        return text
    lead_len = len(text) - len(text.lstrip(" \t"))
    trail_len = len(text) - len(text.rstrip(" \t"))
    lead = text[:lead_len]
    trail = text[len(text) - trail_len :] if trail_len else ""
    core = text[lead_len : len(text) - trail_len if trail_len else len(text)]
    if bold and italic:
        return f"{lead}***{core}***{trail}"
    if bold:
        return f"{lead}**{core}**{trail}"
    return f"{lead}*{core}*{trail}"


def extract_paragraph_lines(p_elem: ET.Element) -> list[str]:
    """Extract text from a <w:p> element, preserving bold/italic and splitting on line breaks."""
    # Each line is a list of (bold, italic, text) segments.
    lines: list[list[tuple[bool, bool, str]]] = [[]]

    def append_seg(bold: bool, italic: bool, text: str) -> None:
        if not text:
            return
        cur = lines[-1]
        if cur and cur[-1][0] == bold and cur[-1][1] == italic:
            cur[-1] = (bold, italic, cur[-1][2] + text)
        else:
            cur.append((bold, italic, text))

    def walk(node: ET.Element, bold: bool = False, italic: bool = False) -> None:
        tag = node.tag
        if tag in (f"{W}del", f"{W}instrText", f"{W}pPr", f"{W}rPr"):
            return
        if tag == f"{W}r":
            rpr = node.find(f"{W}rPr")
            bold = _flag_enabled(rpr, "b")
            italic = _flag_enabled(rpr, "i")
        elif tag == f"{W}t":
            if node.text:
                append_seg(bold, italic, node.text)
            return
        elif tag == f"{W}tab":
            append_seg(False, False, " ")
            return
        elif tag == f"{W}noBreakHyphen":
            append_seg(bold, italic, "-")
            return
        elif tag in (f"{W}br", f"{W}cr"):
            lines.append([])
            return
        for child in node:
            walk(child, bold, italic)

    walk(p_elem)

    result: list[str] = []
    for segs in lines:
        plain = clean_line("".join(t for _, _, t in segs))
        if not plain:
            continue
        if is_scene_break(plain):
            result.append(plain)
            continue
        if SECTION_NUM_RE.match(plain):
            result.append(plain)
            continue
        formatted = "".join(_wrap_styled(t, b, i) for b, i, t in segs)
        cleaned = clean_line(formatted)
        if cleaned:
            result.append(cleaned)
    return result


def read_docx_paragraphs(docx_path: Path) -> list[str]:
    if not docx_path.is_file():
        raise FileNotFoundError(f"Файл не найден: {docx_path}")

    with zipfile.ZipFile(docx_path, "r") as zf:
        try:
            xml_bytes = zf.read("word/document.xml")
        except KeyError as exc:
            raise ValueError(f"{docx_path.name} не похож на корректный .docx (нет word/document.xml)") from exc

    root = ET.fromstring(xml_bytes)
    body = root.find(f"{W}body")
    if body is None:
        raise ValueError("В документе не найден элемент w:body")

    paragraphs: list[str] = []
    for child in body:
        if child.tag == f"{W}p":
            paragraphs.extend(extract_paragraph_lines(child))
        elif child.tag == f"{W}sdt":
            for p_elem in child.findall(f".//{W}p"):
                paragraphs.extend(extract_paragraph_lines(p_elem))
    return paragraphs


def split_header_and_body(
    lines: list[str], keep_header: bool = False
) -> tuple[dict[str, str], list[str]]:
    """Detect optional leading header block (lines before the first scene break)."""
    detected: dict[str, str] = {}
    body = list(lines)

    if not keep_header:
        first_break = next((i for i, line in enumerate(lines) if is_scene_break(line)), -1)
        if 0 < first_break <= 5 and all(len(l) < 80 for l in lines[:first_break]):
            header_lines = [strip_inline_markers(l) for l in lines[:first_break]]
            body = lines[first_break + 1 :]

            remaining: list[str] = []
            for h in header_lines:
                if JP_RE.search(h) and "japanese" not in detected:
                    detected["japanese"] = h
                else:
                    remaining.append(h)

            if len(remaining) == 1:
                m = QUOTES_RE.match(remaining[0])
                detected["title"] = normalize_all_caps(m.group(1) if m else remaining[0])
            elif len(remaining) >= 2:
                # Prefer a quoted line as the title if present.
                quoted_idx = next((i for i, l in enumerate(remaining) if QUOTES_RE.match(l)), -1)
                if quoted_idx != -1:
                    m = QUOTES_RE.match(remaining[quoted_idx])
                    assert m is not None
                    detected["title"] = normalize_all_caps(m.group(1))
                    others = [l for i, l in enumerate(remaining) if i != quoted_idx]
                    detected["subtitle"] = normalize_all_caps(others[0])
                else:
                    detected["subtitle"] = normalize_all_caps(remaining[0])
                    detected["title"] = normalize_all_caps(remaining[1])

    # Normalize scene breaks and collapse duplicate consecutive breaks.
    normalized: list[str] = []
    last_was_break = True
    for line in body:
        if is_scene_break(line):
            if not last_was_break:
                normalized.append("× × ×")
                last_was_break = True
        else:
            normalized.append(line)
            last_was_break = False

    if normalized and is_scene_break(normalized[-1]):
        normalized.pop()

    return detected, normalized


def strip_inline_markers(text: str) -> str:
    return re.sub(r"\*{1,3}([^*]+)\*{1,3}", r"\1", text)


def count_words(paragraphs: list[str]) -> int:
    return sum(
        len(strip_inline_markers(p).split())
        for p in paragraphs
        if not is_scene_break(p) and not SECTION_NUM_RE.match(strip_inline_markers(p).strip())
    )


def load_catalog(index_path: Path) -> dict:
    if index_path.is_file():
        data = json.loads(index_path.read_text(encoding="utf-8"))
        data.pop("arcs", None)
        return data
    return {"chapters": []}


def infer_kind(chapter_id: str, label: str) -> str:
    low_id = chapter_id.lower()
    low_label = label.lower()
    if low_id.startswith("prologue") or low_label.startswith("пролог"):
        return "prologue"
    return "chapter"


def renumber_chapters(chapters: list[dict]) -> None:
    num = 0
    for ch in chapters:
        ch.pop("arc", None)
        kind = ch.get("kind") or infer_kind(ch.get("id", ""), ch.get("label", ""))
        ch["kind"] = kind
        if kind == "prologue":
            ch.pop("number", None)
        else:
            num += 1
            ch["number"] = num


def upsert_catalog(
    catalog: dict,
    *,
    chapter_id: str,
    kind: str,
    label: str,
    title: str,
    japanese: str,
    words: int,
    position: int | None,
) -> tuple[dict, str]:
    catalog.pop("arcs", None)
    chapters: list[dict] = catalog.setdefault("chapters", [])

    entry: dict = {
        "id": chapter_id,
        "kind": kind,
        "label": label,
        "title": title,
        "japanese": japanese,
        "file": f"{chapter_id}.json",
        "words": words,
    }

    existing_idx = next((i for i, c in enumerate(chapters) if c.get("id") == chapter_id), -1)
    if existing_idx != -1:
        chapters[existing_idx] = entry
        action = "updated"
    elif position is not None and 1 <= position <= len(chapters) + 1:
        chapters.insert(position - 1, entry)
        action = "added"
    else:
        chapters.append(entry)
        action = "added"

    renumber_chapters(chapters)
    return catalog, action


def prompt_if_empty(prompt_text: str, default: str) -> str:
    if not sys.stdin.isatty():
        return default
    suffix = f" [{default}]" if default else ""
    try:
        answer = input(f"{prompt_text}{suffix}: ").strip()
    except EOFError:
        return default
    return answer or default


def main(argv: list[str] | None = None) -> int:
    repo_root = Path(__file__).resolve().parent.parent
    chapters_dir = repo_root / "data" / "chapters"
    index_path = chapters_dir / "index.json"

    parser = argparse.ArgumentParser(
        description="Конвертирует .docx в файл главы JSON (по абзацам) и добавляет её в оглавление сайта."
    )
    parser.add_argument("docx", type=Path, help="Путь к исходному .docx файлу")
    parser.add_argument("--id", dest="chapter_id", help="ID главы для URL и имени файла (например, prologue-02)")
    parser.add_argument("--title", help="Название главы (например, «Щит Святилища»)")
    parser.add_argument("--label", "--subtitle", dest="label", help="Подзаголовок / номер (например, «Пролог второй»)")
    parser.add_argument("--jp", "--japanese", dest="japanese", help="Японское название (например, 聖域の盾)")
    parser.add_argument(
        "--kind",
        choices=("prologue", "chapter"),
        help="Тип записи: prologue (без номера) или chapter (нумеруется с 1); по умолчанию определяется автоматически",
    )
    parser.add_argument("--position", type=int, help="Позиция в оглавлении (начиная с 1); по умолчанию — в конец")
    parser.add_argument("--keep-header", action="store_true", help="Не вырезать строки до первого разделителя × × ×")
    parser.add_argument("-i", "--interactive", action="store_true", help="Подтвердить/уточнить метаданные в консоли")
    parser.add_argument("--dry-run", action="store_true", help="Показать результат без записи файлов")

    args = parser.parse_args(argv)

    raw_lines = read_docx_paragraphs(args.docx)
    if not raw_lines:
        print("Ошибка: в документе не найдено ни одного абзаца.", file=sys.stderr)
        return 1

    detected, paragraphs = split_header_and_body(raw_lines, keep_header=args.keep_header)
    if not paragraphs:
        print("Ошибка: после удаления шапки не осталось текста главы.", file=sys.stderr)
        return 1

    catalog = load_catalog(index_path)

    chapter_id = args.chapter_id or slugify(args.docx.stem)
    title = args.title or detected.get("title") or args.docx.stem
    label = args.label if args.label is not None else detected.get("subtitle", "")
    japanese = args.japanese if args.japanese is not None else detected.get("japanese", "")
    kind = args.kind or infer_kind(chapter_id, label)

    if args.interactive:
        chapter_id = prompt_if_empty("ID главы", chapter_id)
        title = prompt_if_empty("Название главы", title)
        label = prompt_if_empty("Подзаголовок (label)", label)
        japanese = prompt_if_empty("Японское название", japanese)
        kind = prompt_if_empty("Тип (prologue / chapter)", kind)

    words = count_words(paragraphs)
    chapter_payload = {
        "id": chapter_id,
        "title": title,
        "subtitle": label,
        "japanese": japanese,
        "paragraphs": paragraphs,
    }

    chapter_path = chapters_dir / f"{chapter_id}.json"
    catalog, action = upsert_catalog(
        catalog,
        chapter_id=chapter_id,
        kind=kind,
        label=label,
        title=title,
        japanese=japanese,
        words=words,
        position=args.position,
    )

    if args.dry_run:
        print(f"[dry-run] Файл главы: {chapter_path}")
        print(f"[dry-run] ID: {chapter_id} | Тип: {kind} | Статус в index.json: {action}")
        print(f"[dry-run] Заголовок: {title!r} | Подзаголовок: {label!r} | JP: {japanese!r}")
        print(f"[dry-run] Абзацев: {len(paragraphs)} | Слов: {words}")
        print(f"[dry-run] Первый абзац: {paragraphs[0][:100]}")
        return 0

    chapters_dir.mkdir(parents=True, exist_ok=True)
    chapter_path.write_text(
        json.dumps(chapter_payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    index_path.write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )

    minutes = max(1, round(words / 200))
    verb = "Обновлена" if action == "updated" else "Добавлена"
    print(f"{verb} глава «{title}» ({chapter_id})")
    print(f"  Файл:      {chapter_path}")
    print(f"  Каталог:   {index_path}")
    print(f"  Абзацев:   {len(paragraphs)} | Слов: {words} (≈ {minutes} мин)")
    print(f"  Ссылка:    chapter.html?id={chapter_id}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
