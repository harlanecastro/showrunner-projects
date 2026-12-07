"""Copy a project into a Showrunner production, and the project's words for the showrunner (Deepy)."""
from __future__ import annotations

import copy
import time
from typing import Any

PROJECT_KEY = "project_id"  # top-level key of the production document: which project the production follows


def _norm(name: str) -> str:
    return " ".join(str(name or "").lower().split())


def apply_project(showrunner, store, production_id: str, project: dict[str, Any]) -> dict[str, Any]:
    """Preset the production's brief, style, cast, places and media bin from the project, and remember the project.
    Applying again adds what is missing and refreshes the words, never duplicating a member or a file."""
    production = showrunner.store.get(production_id)
    doc = production.snapshot()
    report = {"brief": [], "style": [], "cast_added": [], "cast_updated": [], "assets": 0}

    def adopt(path: str) -> str:
        return production.adopt(store.resolve(project["id"], path)) if path else ""

    ops: list[dict[str, Any]] = []
    # the production keeps the format it was made as; previews only turn on (off is the user's own choice, made when the production was created)
    brief = {key: copy.deepcopy(value) for key, value in project["brief"].items() if key != "kind" and not (key == "previews" and not value)}
    if brief.get("previews"):
        brief["plan_first"] = True
    if "templates" in brief:
        brief["templates"] = {**(doc["brief"].get("templates") or {}), **brief["templates"]}
    if brief:
        ops.append({"op": "brief", "fields": brief})
        report["brief"] = sorted(brief)
    if project["style"]:
        ops.append({"op": "style", "fields": copy.deepcopy(project["style"])})
        report["style"] = sorted(project["style"])
    if ops:
        production.apply(ops, by="user")

    existing = {_norm(member.get("name")): member for member in production.snapshot()["cast"]}
    ops = []
    for member in [*project["cast"], *project["places"]]:
        if not member["name"]:
            continue
        fields = {"name": member["name"], "role": member["role"], "description": member["description"], "voice_description": member["voice_description"],
                  "voice_text": member["voice_text"], "locked": member["locked"]}
        current = existing.get(_norm(member["name"]))
        if current is None:
            images = [adopt(path) for path in member["images"]]
            master = images[member["images"].index(member["master"])] if member["master"] in member["images"] else adopt(member["master"])
            fields.update(images=images, master=master or (images[0] if images else ""), voice=adopt(member["voice"]))
            if member["looks"]:
                fields["looks"] = [{**look, "master": adopt(look["master"]) if look.get("master") else ""} for look in member["looks"]]
            ops.append({"op": "add_cast", "fields": fields})
            report["cast_added"].append(member["name"])
        else:  # pictures and voice made in the production stay; missing ones come from the project
            if not current.get("images") and member["images"]:
                images = [adopt(path) for path in member["images"]]
                fields.update(images=images, master=images[member["images"].index(member["master"])] if member["master"] in member["images"] else images[0])
            if not current.get("voice") and member["voice"]:
                fields["voice"] = adopt(member["voice"])
            ops.append({"op": "update_cast", "cast": current["id"], "fields": fields})
            report["cast_updated"].append(member["name"])
    in_bin = {item.get("project_asset") for item in production.snapshot()["bin"]}
    for asset in project["assets"]:
        key = f"{project['id']}:{asset['id']}"
        if key in in_bin:
            continue
        stored = production.resolve(adopt(asset["path"]))
        facts = showrunner.take_facts(production, stored)
        ops.append({"op": "bin_add", "item": {**facts, "name": asset["name"] or stored.name, "by": "user", "project_asset": key}})
        report["assets"] += 1
    if ops:
        production.apply(ops, by="user")

    with production.lock:
        production.doc[PROJECT_KEY] = project["id"]
        production.doc["updated"] = time.time()
        production.save()
    showrunner.store.publish({"type": "productions"})
    showrunner.store.publish({"type": "doc", "production": production_id, "revision": production.snapshot()["revision"], "by": "user", "ops": ["project"]})
    return report


def _member_line(member: dict[str, Any]) -> str:
    parts = [member["name"]]
    if member["role"]:
        parts.append(f"({member['role']})")
    if member["description"]:
        parts.append(f"- {member['description'].strip()}")
    if member["voice_description"]:
        parts.append(f"Voice: {member['voice_description'].strip()}")
    return " ".join(parts)


def rules_text(project: dict[str, Any]) -> str:
    """The project's standing rules, added to every task the showrunner gets for a production of the project."""
    sections = [f"## Project \"{project['name']}\"\nThe user made this production from a project: its rules below hold for every task of the production, "
                "before your own defaults. What the user asks in the chat comes first. Cast members and places the project brought are locked when the user locked them: "
                "never redraw or rename them."]
    if project["rules"].strip():
        sections.append("### Project rules\n" + project["rules"].strip())
    if project["prompt_rules"].strip():
        sections.append("### Rules for every prompt you write (shots, pictures, cards)\n" + project["prompt_rules"].strip())
    members = [member for member in project["cast"] if member["name"]]
    if members:
        sections.append("### The project's cast (keep each description word for word in every prompt that shows them)\n" + "\n".join(f"- {_member_line(m)}" for m in members))
    places = [member for member in project["places"] if member["name"]]
    if places:
        sections.append("### The project's places\n" + "\n".join(f"- {_member_line(m)}" for m in places))
    music = project["music"]
    if music:
        lines = []
        if music.get("style_prompt"):
            lines.append(f"Style of the music (the prompt of any song you compose, in full): {music['style_prompt']}")
        if music.get("exclude"):
            lines.append(f"Never in the music: {music['exclude']}")
        for key, label in (("bpm", "Tempo (BPM)"), ("key", "Key"), ("duration_s", "Length of a song (seconds)"), ("language", "Language of the lyrics")):
            if music.get(key):
                lines.append(f"{label}: {music[key]}")
        if music.get("lyrics_rules"):
            lines.append(f"Lyrics: {music['lyrics_rules']}")
        sections.append("### Music recipe (when you compose a song or judge one)\n" + "\n".join(lines))
    assets = project["assets"]
    if assets:
        sections.append("### Brand files in the media bin\n" + "\n".join(f"- {a['name'] or a['path']}" + (f": {a['note']}" if a["note"] else "") for a in assets))
    return "\n\n".join(sections)
