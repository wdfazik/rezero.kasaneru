#!/usr/bin/env python3
"""Import chapter(s) from a .docx file into the Kasaneru (Greed IF) site.

Supports two modes:
  1. Single-chapter .docx: converts one file into data/chapters/<id>.json and
     registers or updates it in data/chapters/index.json.
  2. Full-book .docx (--split-book): splits a combined .docx (using Word styles
     like Heading 1 / ChapterTitle / ChapterJapanese / ChapterDivider) into all
     chapters at once (or a subset via --only).

Zero external dependencies — uses only the Python 3 standard library.

Examples:
  python scripts/import_chapter.py path/to/prologue-01.docx
  python scripts/import_chapter.py "F:\\РеЗеро\\Мои переводы\\Greed IF\\GREED IF.docx" --split-book --dry-run
  python scripts/import_chapter.py "F:\\РеЗеро\\Мои переводы\\Greed IF\\GREED IF.docx" --split-book --no-upcoming
  python scripts/import_chapter.py "F:\\РеЗеро\\Мои переводы\\Greed IF\\GREED IF.docx" --split-book --only prologue-01,chapter-01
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
SECTION_NUM_RE = re.compile(r"^(?:[—–-]\s*)?(\d{1,3})(?:\s*[—–-])?$")
ENDING_RE = re.compile(r"^КОНЕЦ$")
JP_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]")
QUOTES_RE = re.compile(r'^[«"„“](.+)[»"“”]$')

CYR_TO_LAT = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "yo",
    "ж": "zh", "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m",
    "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u",
    "ф": "f", "х": "h", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "sch",
    "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya",
}

VALID_KINDS = ("prologue", "chapter", "interlude", "special", "afterword")


def is_scene_break(line: str) -> bool:
    return bool(SCENE_BREAK_RE.match(line.strip()))


def extract_section_num(line: str) -> str | None:
    m = SECTION_NUM_RE.match(strip_inline_markers(line).strip())
    return m.group(1) if m else None


def is_ending_marker(line: str) -> bool:
    return bool(ENDING_RE.match(strip_inline_markers(line).strip()))


def clean_line(text: str) -> str:
    text = text.replace("\u00a0", " ").replace("\u200b", "")
    text = re.sub(r"[ \t]+", " ", text).strip()
    return text


def normalize_all_caps(text: str) -> str:
    letters = [c for c in text if c.isalpha()]
    if letters and all(c.isupper() for c in letters):
        return text[0].upper() + text[1:].lower()
    return text


def strip_quotes(text: str) -> str:
    m = QUOTES_RE.match(text.strip())
    return m.group(1).strip() if m else text.strip()


def strip_inline_markers(text: str) -> str:
    return re.sub(r"\*{1,3}([^*]+)\*{1,3}", r"\1", text)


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


def _paragraph_style(p_elem: ET.Element) -> str:
    ppr = p_elem.find(f"{W}pPr")
    if ppr is None:
        return ""
    pstyle = ppr.find(f"{W}pStyle")
    if pstyle is None:
        return ""
    return pstyle.attrib.get(f"{W}val", "")


def extract_paragraph_lines(p_elem: ET.Element) -> list[str]:
    """Extract text from a <w:p> element, preserving bold/italic and splitting on line breaks."""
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
            result.append("× × ×")
            continue
        sec_num = extract_section_num(plain)
        if sec_num is not None:
            result.append(sec_num)
            continue
        if is_ending_marker(plain):
            result.append("КОНЕЦ")
            continue
        formatted = "".join(_wrap_styled(t, b, i) for b, i, t in segs)
        cleaned = clean_line(formatted)
        if cleaned:
            result.append(cleaned)
    return result


def read_docx_styled_paragraphs(docx_path: Path) -> list[tuple[str, str]]:
    """Read (style, text) pairs from a .docx file."""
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

    items: list[tuple[str, str]] = []
    for child in body:
        if child.tag == f"{W}p":
            style = _paragraph_style(child)
            for line in extract_paragraph_lines(child):
                items.append((style, line))
        elif child.tag == f"{W}sdt":
            for p_elem in child.findall(f".//{W}p"):
                style = _paragraph_style(p_elem)
                for line in extract_paragraph_lines(p_elem):
                    items.append((style, line))
    return items


def normalize_body(lines: list[str]) -> list[str]:
    """Normalize scene breaks, section numbers, and collapse consecutive breaks."""
    normalized: list[str] = []
    last_was_break = True
    for line in lines:
        if is_scene_break(line):
            if not last_was_break:
                normalized.append("× × ×")
                last_was_break = True
        else:
            sec_num = extract_section_num(line)
            if sec_num is not None:
                normalized.append(sec_num)
                last_was_break = True
            else:
                normalized.append(line)
                last_was_break = False

    if normalized and is_scene_break(normalized[-1]):
        normalized.pop()
    return normalized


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
                detected["title"] = normalize_all_caps(strip_quotes(remaining[0]))
            elif len(remaining) >= 2:
                quoted_idx = next((i for i, l in enumerate(remaining) if QUOTES_RE.match(l)), -1)
                if quoted_idx != -1:
                    detected["title"] = normalize_all_caps(strip_quotes(remaining[quoted_idx]))
                    others = [l for i, l in enumerate(remaining) if i != quoted_idx]
                    detected["subtitle"] = normalize_all_caps(others[0])
                else:
                    detected["subtitle"] = normalize_all_caps(remaining[0])
                    detected["title"] = normalize_all_caps(remaining[1])

    return detected, normalize_body(body)


KATAKANA_RE = re.compile(r"[\u30A0-\u30FF]")
POVTORYAT_RE = re.compile(r"(?<![А-ЯЁа-яё])Повторять(?=\s|$|[.,!?;:»\"—–-])", re.IGNORECASE)


def format_fractured_title(title: str, japanese: str) -> str:
    """Convert Greed IF 'Повторять' chapter titles to space-separated fracture format
    mirroring the katakana progression (重ねル -> Повторя т ь, ..., カサネル -> П о в т о р я т ь).
    """
    kana_count = len(KATAKANA_RE.findall(japanese or ""))
    if not kana_count:
        return title
    tail_len = 9 if kana_count >= 4 else kana_count * 2

    def _repl(match: re.Match[str]) -> str:
        word = "Повторять"
        cut = max(0, len(word) - tail_len)
        stem = word[:cut]
        tail = " ".join(word[cut:])
        return f"{stem} {tail}" if stem else tail

    return POVTORYAT_RE.sub(_repl, title)


def infer_kind(chapter_id: str, label: str, title: str = "") -> str:
    low_id = chapter_id.lower()
    low_label = label.lower()
    low_title = title.lower()
    if low_id.startswith("prologue") or low_label.startswith("пролог"):
        return "prologue"
    if low_id.startswith("interlude") or low_label.startswith("интерлюдия"):
        return "interlude"
    if low_id.startswith("afterword") or low_label.startswith("послесловие") or low_title == "послесловие":
        return "afterword"
    if "final" in low_id or "special" in low_id or "■" in label:
        return "special"
    return "chapter"


def split_book_chapters(items: list[tuple[str, str]]) -> list[dict]:
    """Split a full Greed IF .docx into individual chapter dicts using Word styles."""
    chapters: list[dict] = []
    cur: dict | None = None
    in_header = False

    def flush() -> None:
        nonlocal cur
        if cur is None:
            return
        body = normalize_body(cur["raw_body"])
        if body:
            cur["paragraphs"] = body
            chapters.append(cur)
        cur = None

    for style, text in items:
        plain = strip_inline_markers(text).strip()
        is_heading_1 = style in ("1", "Heading1")
        is_standalone_title = style == "ChapterTitle" and (cur is None or not in_header)

        if is_heading_1:
            flush()
            cur = {"label": plain, "title": "", "japanese": "", "raw_body": []}
            in_header = True
            continue

        if is_standalone_title:
            flush()
            cur = {"label": "", "title": strip_quotes(plain), "japanese": "", "raw_body": []}
            in_header = True
            continue

        if cur is None:
            # Skip front-matter title page before the first chapter heading.
            continue

        if in_header:
            if style == "ChapterTitle" and not cur["title"]:
                cur["title"] = strip_quotes(plain)
                continue
            if style == "ChapterJapanese" and not cur["japanese"]:
                cur["japanese"] = plain
                continue
            if style == "ChapterDivider" or is_scene_break(plain):
                in_header = False
                continue
            # If body starts without a divider, exit header mode and process line.
            in_header = False

        cur["raw_body"].append(text)

    flush()

    # Assign clean deterministic IDs and kinds.
    counts = {"prologue": 0, "chapter": 0, "interlude": 0, "special": 0, "afterword": 0}
    total_prologues = sum(1 for c in chapters if infer_kind("", c["label"], c["title"]) == "prologue")
    total_afterwords = sum(1 for c in chapters if infer_kind("", c["label"], c["title"]) == "afterword")

    for ch in chapters:
        if not ch["title"] and ch["label"]:
            ch["title"] = ch["label"]
            ch["label"] = ""
        ch["title"] = format_fractured_title(ch["title"], ch["japanese"])
        kind = infer_kind("", ch["label"], ch["title"])
        counts[kind] += 1
        ch["kind"] = kind

        if kind == "prologue":
            ch["id"] = "prologue" if total_prologues == 1 else f"prologue-{counts[kind]:02d}"
        elif kind == "interlude":
            ch["id"] = f"interlude-{counts[kind]:02d}"
        elif kind == "special":
            ch["id"] = "chapter-final" if counts[kind] == 1 else f"chapter-special-{counts[kind]:02d}"
        elif kind == "afterword":
            ch["id"] = "afterword" if total_afterwords == 1 else f"afterword-{counts[kind]:02d}"
            if not ch["label"]:
                ch["label"] = "От автора"
        else:
            ch["id"] = f"chapter-{counts[kind]:02d}"

        ch.pop("raw_body", None)

    return chapters


def count_words(paragraphs: list[str]) -> int:
    return sum(
        len(strip_inline_markers(p).split())
        for p in paragraphs
        if not is_scene_break(p) and extract_section_num(p) is None and not is_ending_marker(p)
    )


def load_catalog(index_path: Path) -> dict:
    if index_path.is_file():
        data = json.loads(index_path.read_text(encoding="utf-8"))
        data.pop("arcs", None)
        return data
    return {"chapters": []}


def renumber_chapters(chapters: list[dict]) -> None:
    num = 0
    for ch in chapters:
        ch.pop("arc", None)
        kind = ch.get("kind") or infer_kind(ch.get("id", ""), ch.get("label", ""), ch.get("title", ""))
        ch["kind"] = kind
        if kind == "chapter":
            num += 1
            ch["number"] = num
        else:
            ch.pop("number", None)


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
        description="Конвертирует .docx (одну главу или всю книгу целиком) в JSON-главы и обновляет оглавление сайта Kasaneru."
    )
    parser.add_argument("docx", type=Path, help="Путь к исходному .docx файлу")
    parser.add_argument("--split-book", action="store_true", help="Разобрать единый .docx всей книги на отдельные главы по стилям заголовков")
    parser.add_argument("--only", help="В режиме --split-book: импортировать только указанные ID через запятую (например, prologue-01,chapter-01)")
    parser.add_argument("--id", dest="chapter_id", help="ID главы для URL и имени файла (например, prologue-01)")
    parser.add_argument("--title", help="Название главы (например, «Щит Святилища»)")
    parser.add_argument("--label", "--subtitle", dest="label", help="Подзаголовок / номер (например, «Пролог первый»)")
    parser.add_argument("--jp", "--japanese", dest="japanese", help="Японское название (например, 聖域の盾)")
    parser.add_argument(
        "--kind",
        choices=VALID_KINDS,
        help="Тип записи: prologue, chapter, interlude, special или afterword; по умолчанию определяется автоматически",
    )
    parser.add_argument("--position", type=int, help="Позиция в оглавлении (начиная с 1); по умолчанию — в конец")
    parser.add_argument("--upcoming", nargs="?", const="", help="Задать текст строки «Скоро» внизу оглавления (без значения — убрать)")
    parser.add_argument("--no-upcoming", action="store_true", help="Убрать строку «Скоро» внизу оглавления")
    parser.add_argument("--keep-header", action="store_true", help="Не вырезать строки до первого разделителя × × × (для одиночной главы)")
    parser.add_argument("-i", "--interactive", action="store_true", help="Подтвердить/уточнить метаданные в консоли (для одиночной главы)")
    parser.add_argument("--dry-run", action="store_true", help="Показать результат без записи файлов")

    args = parser.parse_args(argv)

    styled_items = read_docx_styled_paragraphs(args.docx)
    if not styled_items:
        print("Ошибка: в документе не найдено ни одного абзаца.", file=sys.stderr)
        return 1

    catalog = load_catalog(index_path)

    if args.no_upcoming:
        catalog.pop("upcoming", None)
    elif args.upcoming is not None:
        if args.upcoming.strip():
            catalog["upcoming"] = args.upcoming.strip()
        else:
            catalog.pop("upcoming", None)

    if args.split_book:
        chapters = split_book_chapters(styled_items)
        if not chapters:
            print("Ошибка: не удалось найти главы по стилям документа. Попробуйте импортировать файл без --split-book.", file=sys.stderr)
            return 1

        if args.only:
            wanted = {x.strip() for x in args.only.split(",") if x.strip()}
            chapters = [c for c in chapters if c["id"] in wanted]
            if not chapters:
                print(f"Ошибка: среди распознанных глав нет ID из --only ({args.only}).", file=sys.stderr)
                return 1

        total_words = 0
        for ch in chapters:
            words = count_words(ch["paragraphs"])
            total_words += words
            sections = sum(1 for p in ch["paragraphs"] if extract_section_num(p) is not None)
            catalog, action = upsert_catalog(
                catalog,
                chapter_id=ch["id"],
                kind=ch["kind"],
                label=ch["label"],
                title=ch["title"],
                japanese=ch["japanese"],
                words=words,
                position=None,
            )

            if args.dry_run:
                print(
                    f"[dry-run] {ch['id']:14s} | {ch['kind']:9s} | {action:7s} | "
                    f"{ch['label']} — «{ch['title']}» ({ch['japanese']}) | "
                    f"абз.: {len(ch['paragraphs'])}, разд.: {sections}, слов: {words}"
                )
            else:
                chapters_dir.mkdir(parents=True, exist_ok=True)
                chapter_payload = {
                    "id": ch["id"],
                    "title": ch["title"],
                    "subtitle": ch["label"],
                    "japanese": ch["japanese"],
                    "paragraphs": ch["paragraphs"],
                }
                chapter_path = chapters_dir / f"{ch['id']}.json"
                chapter_path.write_text(
                    json.dumps(chapter_payload, ensure_ascii=False, indent=2) + "\n",
                    encoding="utf-8",
                    newline="\n",
                )
                verb = "Обновлена" if action == "updated" else "Добавлена"
                print(f"{verb} глава {ch['id']}: «{ch['title']}» ({words} слов, разд.: {sections})")

        if args.dry_run:
            print(f"[dry-run] Всего глав: {len(chapters)} | Всего слов: {total_words} (≈ {max(1, round(total_words / 200))} мин)")
            return 0

        index_path.write_text(
            json.dumps(catalog, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
            newline="\n",
        )
        print(f"Каталог обновлён: {index_path} (всего глав: {len(catalog['chapters'])}, ≈ {max(1, round(total_words / 200))} мин)")
        return 0

    # Single-chapter mode
    raw_lines = [text for _, text in styled_items]
    detected, paragraphs = split_header_and_body(raw_lines, keep_header=args.keep_header)
    if not paragraphs:
        print("Ошибка: после удаления шапки не осталось текста главы.", file=sys.stderr)
        return 1

    chapter_id = args.chapter_id or slugify(args.docx.stem)
    title = args.title or detected.get("title") or args.docx.stem
    label = args.label if args.label is not None else detected.get("subtitle", "")
    japanese = args.japanese if args.japanese is not None else detected.get("japanese", "")
    if not args.title:
        title = format_fractured_title(title, japanese)
    kind = args.kind or infer_kind(chapter_id, label, title)

    if args.interactive:
        chapter_id = prompt_if_empty("ID главы", chapter_id)
        title = prompt_if_empty("Название главы", title)
        label = prompt_if_empty("Подзаголовок (label)", label)
        japanese = prompt_if_empty("Японское название", japanese)
        kind = prompt_if_empty("Тип (prologue / chapter / interlude / special / afterword)", kind)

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
