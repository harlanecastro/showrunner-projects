"""Projects: reusable settings for Showrunner productions (a series bible, a brand's design system).

A project lives in <WanGP settings>/showrunner-projects/projects/<id>/: project.json and its media/ folder. Nothing here
depends on the Showrunner: apply.py copies a project into a production.
"""
from __future__ import annotations

import copy
import json
import os
import re
import shutil
import tempfile
import threading
import time
import unicodedata
import uuid
import zipfile
from pathlib import Path
from typing import Any

DOCUMENT = "project.json"
SCHEMA = 1

# Brief keys a project may preset. Media of a production (song, source, references) and its singers stay out: they belong to one production.
BRIEF_KEYS = ("kind", "text", "script", "duration_s", "aspect", "resolution", "draft_resolution", "style_tags", "style", "pacing", "language",
              "plan_first", "review_before_edit", "previews", "read_other_productions", "budget_minutes", "shot_min_s", "shot_max_s", "voices_from_model", "templates")
STYLE_KEYS = ("look", "palette", "camera", "lighting", "notes", "text_design", "props")
MEMBER_KEYS = ("name", "role", "description", "images", "master", "voice", "voice_description", "voice_text", "locked", "looks")
MUSIC_KEYS = ("style_prompt", "exclude", "bpm", "key", "duration_s", "language", "lyrics_rules")
ASSET_KEYS = ("path", "name", "note")


def _slug(text: str) -> str:
    text = unicodedata.normalize("NFKD", str(text)).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:48] or "project"


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temp = tempfile.mkstemp(dir=path.parent, prefix=".tmp-", suffix=".json")
    with os.fdopen(handle, "w", encoding="utf-8") as stream:
        json.dump(data, stream, ensure_ascii=False, indent=1)
    for attempt in range(20):  # Windows: a reader may hold the file for a moment
        try:
            os.replace(temp, path)
            return
        except PermissionError:
            time.sleep(0.05 * (attempt + 1))
    os.replace(temp, path)


def _text(value: Any) -> str:
    return "" if value is None else str(value)


def _member(raw: Any, default_role: str = "") -> dict[str, Any]:
    raw = raw if isinstance(raw, dict) else {}
    member = {"id": _text(raw.get("id")) or uuid.uuid4().hex[:8]}
    for key in MEMBER_KEYS:
        member[key] = raw.get(key)
    member["name"] = _text(member["name"]).strip()
    member["role"] = _text(member["role"]).strip() or default_role
    member["description"] = _text(member["description"])
    member["images"] = [str(path) for path in (member["images"] or []) if path]
    member["master"] = _text(member["master"]) or (member["images"][0] if member["images"] else "")
    member["voice"] = _text(member["voice"])
    member["voice_description"] = _text(member["voice_description"])
    member["voice_text"] = _text(member["voice_text"])
    member["locked"] = bool(member["locked"])
    member["looks"] = [look for look in (member["looks"] or []) if isinstance(look, dict)]
    return member


def normalize(doc: dict[str, Any]) -> dict[str, Any]:
    """Fill every field a project has, dropping unknown brief and style keys."""
    doc = copy.deepcopy(doc or {})
    out: dict[str, Any] = {"schema": SCHEMA, "id": _text(doc.get("id")), "name": _text(doc.get("name")).strip() or "Project",
                           "description": _text(doc.get("description")), "created": doc.get("created") or time.time(), "updated": doc.get("updated") or time.time(),
                           "rules": _text(doc.get("rules")), "prompt_rules": _text(doc.get("prompt_rules"))}
    brief = doc.get("brief") if isinstance(doc.get("brief"), dict) else {}
    out["brief"] = {key: copy.deepcopy(brief[key]) for key in BRIEF_KEYS if key in brief and brief[key] not in (None, "", [], {})}
    style = doc.get("style") if isinstance(doc.get("style"), dict) else {}
    out["style"] = {key: copy.deepcopy(style[key]) for key in STYLE_KEYS if key in style and style[key] not in (None, "", [])}
    out["cast"] = [_member(item) for item in doc.get("cast") or []]
    out["places"] = [_member(item, "place") for item in doc.get("places") or []]
    music = doc.get("music") if isinstance(doc.get("music"), dict) else {}
    out["music"] = {key: copy.deepcopy(music[key]) for key in MUSIC_KEYS if key in music and music[key] not in (None, "", [])}
    out["assets"] = [{"id": _text(item.get("id")) or uuid.uuid4().hex[:8], **{key: _text(item.get(key)) for key in ASSET_KEYS}}
                     for item in doc.get("assets") or [] if isinstance(item, dict) and item.get("path")]
    return out


class ProjectStore:
    def __init__(self, root: str | os.PathLike):
        self.root = Path(root)
        (self.root / "projects").mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()

    # The user's own choices for the next productions (whether they like previews), beside the projects.
    PREF_KEYS = ("previews",)

    def prefs(self) -> dict[str, Any]:
        path = self.root / "prefs.json"
        try:
            data = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
        except Exception:
            data = {}
        return {key: data[key] for key in self.PREF_KEYS if key in data}

    def save_prefs(self, fields: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            data = {**self.prefs(), **{key: bool(fields[key]) for key in self.PREF_KEYS if key in (fields or {})}}
            _write_json(self.root / "prefs.json", data)
            return data

    def folder(self, project_id: str) -> Path:
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", project_id or ""):
            raise KeyError(f"No project has the id {project_id!r}.")
        return self.root / "projects" / project_id

    def list(self) -> list[dict[str, Any]]:
        items = []
        for path in sorted((self.root / "projects").glob(f"*/{DOCUMENT}")):
            try:
                doc = normalize(json.loads(path.read_text(encoding="utf-8")))
            except Exception as error:  # a broken file must not hide the others
                print(f"[showrunner-projects] Could not read {path}: {error}")
                continue
            items.append({"id": doc["id"], "name": doc["name"], "description": doc["description"], "kind": doc["brief"].get("kind", ""),
                          "cast": len(doc["cast"]), "places": len(doc["places"]), "updated": doc["updated"]})
        return sorted(items, key=lambda item: item["name"].lower())

    def get(self, project_id: str) -> dict[str, Any]:
        path = self.folder(project_id) / DOCUMENT
        if not path.is_file():
            raise KeyError(f"No project has the id {project_id!r}.")
        doc = normalize(json.loads(path.read_text(encoding="utf-8")))
        doc["id"] = project_id
        return doc

    def find(self, project_id: str | None) -> dict[str, Any] | None:
        try:
            return self.get(project_id) if project_id else None
        except (KeyError, ValueError, OSError):
            return None

    def create(self, name: str, doc: dict[str, Any] | None = None) -> dict[str, Any]:
        with self._lock:
            base = _slug(name)
            project_id, suffix = base, 1
            while (self.root / "projects" / project_id).exists():
                suffix += 1
                project_id = f"{base}-{suffix}"
            data = normalize({**(doc or {}), "name": name, "id": project_id, "created": time.time(), "updated": time.time()})
            (self.folder(project_id) / "media").mkdir(parents=True, exist_ok=True)
            _write_json(self.folder(project_id) / DOCUMENT, data)
            return data

    def save(self, project_id: str, doc: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            current = self.get(project_id)
            data = normalize({**doc, "id": project_id, "created": current["created"], "updated": time.time()})
            _write_json(self.folder(project_id) / DOCUMENT, data)
            return data

    def delete(self, project_id: str) -> None:
        """Move the project to .trash (recoverable by hand)."""
        with self._lock:
            folder = self.folder(project_id)
            if not folder.is_dir():
                raise KeyError(f"No project has the id {project_id!r}.")
            trash = self.root / ".trash"
            trash.mkdir(exist_ok=True)
            shutil.move(str(folder), str(trash / f"{time.strftime('%Y%m%d-%H%M%S')}-{project_id}"))

    def duplicate(self, project_id: str) -> dict[str, Any]:
        source = self.get(project_id)
        copy_ = self.create(f"{source['name']} (copy)")
        shutil.copytree(self.folder(project_id) / "media", self.folder(copy_["id"]) / "media", dirs_exist_ok=True)
        return self.save(copy_["id"], {**source, "name": copy_["name"]})

    # Media: stored inside the project, referenced by paths relative to the project folder.
    def add_media(self, project_id: str, filename: str, data_path: Path) -> str:
        folder = self.folder(project_id) / "media"
        folder.mkdir(parents=True, exist_ok=True)
        name = Path(filename or "file").name
        stem, suffix = Path(name).stem, Path(name).suffix.lower()
        stem = re.sub(r"[^\w\-. ]+", "_", stem).strip() or "file"
        target = folder / f"{stem}{suffix}"
        if target.exists():
            target = folder / f"{stem}-{uuid.uuid4().hex[:6]}{suffix}"
        shutil.copyfile(data_path, target)
        return target.relative_to(self.folder(project_id)).as_posix()

    def resolve(self, project_id: str, path: str) -> Path:
        folder = self.folder(project_id).resolve()
        candidate = (folder / path).resolve()
        if folder not in candidate.parents or not candidate.is_file():
            raise KeyError(f"No such file in the project: {path}")
        return candidate

    def export(self, project_id: str, target: Path) -> Path:
        folder = self.folder(project_id)
        self.get(project_id)
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED, allowZip64=True) as archive:
            for path in folder.rglob("*"):
                if path.is_file():
                    archive.write(path, path.relative_to(folder).as_posix())
        return target

    def import_zip(self, source: Path) -> dict[str, Any]:
        with zipfile.ZipFile(source) as archive:
            names = archive.namelist()
            if DOCUMENT not in names:
                raise ValueError("This file is not an exported project (project.json is missing).")
            doc = json.loads(archive.read(DOCUMENT).decode("utf-8"))
            project = self.create(_text(doc.get("name")) or "Imported project")
            folder = self.folder(project["id"]).resolve()
            for name in names:
                if name == DOCUMENT or name.endswith("/"):
                    continue
                target = (folder / name).resolve()
                if folder not in target.parents:  # a path that leaves the folder
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(name) as stream, open(target, "wb") as out:
                    shutil.copyfileobj(stream, out)
        return self.save(project["id"], {**doc, "name": project["name"]})
