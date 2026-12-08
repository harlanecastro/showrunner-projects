"""Shot previews: one still picture per planned shot, made from the shot's own prompt with its cast and place pictures as references.

A shot's preview lives on the shot ({"preview": {...}}, a key the Showrunner keeps as it is) and its file in <production>/media/previews/.
The first preview of a shot is made directly (no language model); a new preview always comes with the user's note and goes through the
showrunner (Deepy), which changes the shot as the note says and calls the plugin's `preview` action. The last preview of a shot is then one
of its reference pictures when it is shot (hooks.py), never its first frame."""
from __future__ import annotations

import importlib
import random
import re
import threading
import time
import traceback
from collections import deque
from pathlib import Path
from typing import Any

PREVIEW_KEY = "preview"      # on a shot
BRIEF_KEY = "previews"       # in the brief: make the previews once the plan is ready
TOOLBOX_ID = "showrunner_projects"
STILL = ("The target image is one still frame of this shot, at its key moment: {moment} "
         "A single sharp still picture of the scene, no motion blur, no text, no letters, no logos.")
SECTION = re.compile(r"^(subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music)\s*:\s*", re.M)


def _sr(name: str):
    return importlib.import_module(f"showrunner.{name}")


def sections(prompt: str) -> dict[str, str]:
    """The named sections of a MiniMax H3 Ref2VA prompt (subject_definitions: ..., summary: ...)."""
    found = list(SECTION.finditer(prompt or ""))
    return {match[1]: prompt[match.end(): found[index + 1].start() if index + 1 < len(found) else len(prompt)].strip() for index, match in enumerate(found)}


def still_prompt(shot: dict[str, Any]) -> str:
    """A picture prompt from the shot's video prompt: who is who (the same <Picture N> as its references), then the moment as one still."""
    prompt = str(((shot.get("generation") or {}).get("settings") or {}).get("prompt") or "")
    parts = sections(prompt)
    if not parts:  # a free prompt, or none: what the shot is about
        moment = " ".join(part for part in (prompt.strip() or shot.get("intent") or shot.get("title") or "", shot.get("camera") or "") if part)
        return STILL.format(moment=moment.strip().rstrip(".") + ".")
    summary = re.sub(r"\[[^\]]*generation\]\s*", "", parts.get("summary", ""))
    detail = re.sub(r"\[Shot \d+\]\s*", "", parts.get("detailed_description", ""))
    moment = " ".join(part for part in (summary, detail) if part)
    return "\n".join(part for part in (parts.get("subject_definitions", ""), STILL.format(moment=moment)) if part)


def pictures(doc: dict[str, Any], shot: dict[str, Any]) -> list[str]:
    """The shot's cast and place pictures, in the order render gives them (its previews never count)."""
    return [path for _, path in _sr("toolbox").ShowrunnerToolbox._pictured_cast(doc, shot)]


def settings_for(showrunner, production, doc: dict[str, Any], shot: dict[str, Any], prompt: str | None, path_of) -> dict[str, Any]:
    templates, model = _sr("templates"), _sr("production")
    picks = templates.effective(doc, showrunner.catalog(doc))
    refs = [path_of(production.resolve(path)) for path in pictures(doc, shot)]
    settings = {"prompt": prompt or still_prompt(shot), "resolution": model.resolution(doc["brief"]), "seed": random.randint(0, 2 ** 31 - 1)}
    if refs and picks.get("image_edits"):
        settings.update(template=picks["image_edits"], image_refs=refs, video_prompt_type="I")
    else:
        settings["template"] = picks.get("images") or "gen_image"
    return settings


def _set_preview(showrunner, production, shot_id: str, preview: dict[str, Any] | None) -> None:
    """Write a shot's preview (None: it has none) and tell the pages: a key the Showrunner's operations do not write."""
    with production.lock:
        shot = next(item for item in production.doc["shots"] if item["id"] == shot_id)
        if preview:
            shot[PREVIEW_KEY] = preview
        else:
            shot.pop(PREVIEW_KEY, None)
        production.doc["revision"] += 1
        production.doc["updated"] = time.time()
        production.save()
        revision = production.doc["revision"]
    showrunner.store.publish({"type": "doc", "production": production.id, "revision": revision, "by": "system", "ops": ["preview"]})


def _folder(production) -> Path:
    return production.folder / "media" / "previews"


def store_preview(showrunner, production, shot_id: str, made: str | Path, prompt: str, by: str, note: str = "") -> str:
    """Keep the made picture as the shot's preview (its earlier ones stay, as its other versions), and tell the pages."""
    import json
    media = _sr("media")
    folder = _folder(production)
    folder.mkdir(parents=True, exist_ok=True)
    with production.lock:
        shot = next(item for item in production.doc["shots"] if item["id"] == shot_id)
        known = [version["number"] for version in versions(production, shot_id)]
        number = max([int((shot.get(PREVIEW_KEY) or {}).get("number") or 0), *known, 0]) + 1
        stored = media.import_file(Path(made), folder, name=f"{shot_id}-{number}{Path(made).suffix or '.png'}")
        record = {"path": production.rel(stored), "prompt": prompt, "made": time.time(), "by": by, "note": note, "number": number}
        stored.with_suffix(".json").write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")  # what each version was made from
    _set_preview(showrunner, production, shot_id, record)
    return record["path"]


def versions(production, shot_id: str) -> list[dict[str, Any]]:
    """Every preview made for the shot, oldest first: its file, number and, when known, what it was made from."""
    import json
    folder = _folder(production)
    found = []
    pattern = re.compile(rf"^{re.escape(shot_id)}-(\d+)(?:-[0-9a-f]{{6}})?\.(png|jpe?g|webp)$", re.I)  # import_file adds a short unique suffix
    for path in folder.glob(f"{shot_id}-*") if folder.is_dir() else []:
        match = pattern.match(path.name)
        if not match:
            continue
        record = {"path": production.rel(path), "number": int(match[1]), "made": path.stat().st_mtime}
        sidecar = path.with_suffix(".json")
        if sidecar.is_file():
            try:
                record = {**json.loads(sidecar.read_text(encoding="utf-8")), **record}
            except Exception:
                pass
        found.append(record)
    return sorted(found, key=lambda record: record["number"])


def use_version(showrunner, production, shot_id: str, path: str) -> dict[str, Any]:
    """Make one of the shot's earlier previews its preview again (the one its card shows and its take refers to)."""
    record = next((version for version in versions(production, shot_id) if version["path"] == path), None)
    if record is None:
        raise KeyError(f"No such preview of {shot_id}: {path}")
    if (_shot(production, shot_id).get(PREVIEW_KEY) or {}).get("path") == path:
        return record  # already its preview: nothing changes, its approval stays
    _set_preview(showrunner, production, shot_id, {**record, "chosen": time.time()})  # another picture: not approved yet
    return record


def _shot(production, shot_id: str) -> dict[str, Any]:
    return next((shot for shot in production.snapshot()["shots"] if shot["id"] == shot_id), None) or {}


def approve(showrunner, production, shot_ids: list[str], ok: bool) -> dict[str, Any]:
    """Mark the previews of these shots as approved by the user, or take the approval back. A mark only: it helps pick what to shoot,
    and nothing waits for it. A new preview of the shot is not approved (the mark belongs to the picture it was given to)."""
    changed, skipped = [], []
    with production.lock:
        shots = {shot["id"]: shot for shot in production.doc["shots"]}
        for shot_id in dict.fromkeys(shot_ids):
            preview = (shots.get(shot_id) or {}).get(PREVIEW_KEY)
            if not preview:
                skipped.append(shot_id)
                continue
            if ok and not preview.get("approved"):
                preview["approved"] = {"by": "user", "time": time.time()}
                changed.append(shot_id)
            elif not ok and preview.pop("approved", None):
                changed.append(shot_id)
        if changed:
            production.doc["revision"] += 1
            production.doc["updated"] = time.time()
            production.save()
            revision = production.doc["revision"]
    if changed:
        showrunner.store.publish({"type": "doc", "production": production.id, "revision": revision, "by": "user", "ops": ["preview"]})
    if not changed and skipped and len(skipped) == len(dict.fromkeys(shot_ids)):
        raise ValueError("No preview to approve: make the shot's preview first.")
    return {"changed": changed, "skipped": skipped, "approved": bool(ok)}


def approved_shots(doc: dict[str, Any]) -> list[str]:
    return [shot["id"] for shot in doc["shots"] if ((shot.get(PREVIEW_KEY) or {}).get("approved"))]


def remove_version(showrunner, production, shot_id: str, path: str) -> dict[str, Any]:
    """Put a preview aside (media/previews/.trash, recoverable by hand). When it was the shot's preview, the newest one left takes its place."""
    import shutil
    record = next((version for version in versions(production, shot_id) if version["path"] == path), None)
    if record is None:
        raise KeyError(f"No such preview of {shot_id}: {path}")
    trash = _folder(production) / ".trash"
    trash.mkdir(parents=True, exist_ok=True)
    source = production.resolve(path)
    for item in (source, source.with_suffix(".json")):
        if item.is_file():
            shutil.move(str(item), str(trash / item.name))
    current = (next((shot for shot in production.snapshot()["shots"] if shot["id"] == shot_id), {}) or {}).get(PREVIEW_KEY) or {}
    if current.get("path") == path:
        left = versions(production, shot_id)
        _set_preview(showrunner, production, shot_id, left[-1] if left else None)
    return {"removed": path}


class Previews:
    """The direct previews, one production's queue at a time on WanGP's GPU queue, and what the pages ask about them."""

    def __init__(self, showrunner_getter):
        self.showrunner = showrunner_getter
        self._lock = threading.Lock()
        self._queues: dict[str, deque] = {}
        self._state: dict[str, dict[str, Any]] = {}
        self._attached = None

    # Pages
    def status(self, production_id: str) -> dict[str, Any]:
        with self._lock:
            state = self._state.get(production_id) or {}
            status = {"queued": list(self._queues.get(production_id) or []), "current": state.get("current"), "errors": list(state.get("errors") or []),
                      "running": bool(state.get("running"))}
        status["agent"] = self._agent_shots(production_id)
        try:
            status["approved"] = approved_shots(self.showrunner().store.get(production_id).snapshot())
        except Exception:
            status["approved"] = []
        return status

    def _agent_shots(self, production_id: str) -> list[str]:
        runner = self.showrunner()
        try:
            director = runner.store.get(production_id).snapshot()["director"]
        except Exception:
            return []
        message = str(director.get("message") or "")
        return list(director.get("shots") or []) if director.get("state") in ("queued", "running") and "[previews]" in message else []

    def request(self, production_id: str, shots: list[str], note: str = "") -> dict[str, Any]:
        runner = self.showrunner()
        if runner is None:
            raise RuntimeError("The Showrunner is not available.")
        doc = runner.store.get(production_id).snapshot()
        known = {shot["id"]: shot for shot in doc["shots"]}
        shots = [shot_id for shot_id in dict.fromkeys(shots) if shot_id in known]
        if not shots:
            raise ValueError("Pick at least one shot.")
        note = (note or "").strip()
        if note:
            return self.ask_showrunner(production_id, shots, note)
        if redo := [shot_id for shot_id in shots if known[shot_id].get(PREVIEW_KEY)]:
            raise ValueError(f"Say what should change: {', '.join(redo)} already {'has a preview' if len(redo) == 1 else 'have previews'}.")
        self.queue(production_id, shots)
        return {"mode": "direct", "shots": shots}

    def ask_showrunner(self, production_id: str, shots: list[str], note: str) -> dict[str, Any]:
        runner = self.showrunner()
        text = (f"[previews] The user wants new preview pictures of {', '.join(shots)}. Their note: \"{note}\"\n"
                f"1. Read each of these shots (production, section \"shot\") and change its plan only as the note asks, with update_shot (prompt, cast, camera, intent, title).\n"
                f"2. Make their new previews: wangp_plugins({{\"plugin\": \"{TOOLBOX_ID}\", \"action\": \"preview\", \"arguments\": {{\"production\": \"{production_id}\", \"shots\": {shots!r}, \"prompts\": {{}}}}}}). "
                "A preview is one still picture of the shot at its key moment, made with the shot's cast and place pictures as references in the shot's cast order "
                "(<Picture 1> is its first cast member). Leave prompts empty to have each made from the shot's own prompt, or give a shot an image prompt of its own "
                "(who is who as <Picture N>, then \"The target image shows ...\") when the note asks for something its video prompt does not say.\n"
                "3. Look at each new preview (inspect_media) against the note and the cast's pictures; when one misses, make it again with a better prompt, at most twice.\n"
                "4. Then stop and say in one line per shot what changed. Do not render, shoot or assemble anything: the user reviews the previews first.")
        status = runner.director.status(production_id)
        if status.get("running") or status.get("state") == "paused":  # it waits for the task at work, as a queued note does
            runner.director.queue(production_id, text)
            return {"mode": "agent", "queued": True, "shots": shots}
        runner.director.start(production_id, "message", text, shots, False)
        return {"mode": "agent", "queued": False, "shots": shots}

    def stop(self, production_id: str) -> dict[str, Any]:
        """Stop the previews of a production: the ones waiting are dropped, the one being made is cancelled, a showrunner task making
        previews is stopped. The previews already made stay."""
        with self._lock:
            dropped = list(self._queues.get(production_id) or [])
            self._queues[production_id] = deque()
            state = self._state.setdefault(production_id, {"errors": []})
            current, job = state.get("current"), state.get("job")
            if state.get("running"):
                state["stopping"] = True
        if job is not None:
            try:
                job.cancel()
            except Exception:
                traceback.print_exc()
        agent = self._agent_shots(production_id)
        if agent:
            try:
                self.showrunner().director.stop(production_id)
            except Exception:
                traceback.print_exc()
        return {"dropped": dropped, "cancelled": current, "agent": agent}

    def queue(self, production_id: str, shots: list[str]) -> None:
        with self._lock:
            queue = self._queues.setdefault(production_id, deque())
            queue.extend(shot for shot in shots if shot not in queue)
            state = self._state.setdefault(production_id, {"errors": []})
            if state.get("running"):
                state["stopping"] = False  # asked again after a stop: the new ones are made
                return
            state.update(running=True, errors=[], stopping=False)
        threading.Thread(target=self._work, args=(production_id,), name=f"Shot previews {production_id}", daemon=True).start()

    def _work(self, production_id: str) -> None:
        runner = self.showrunner()
        try:
            production = runner.store.get(production_id)
            while True:
                with self._lock:
                    queue = self._queues.get(production_id)
                    if not queue:
                        break
                    shot_id = queue.popleft()
                    self._state[production_id]["current"] = shot_id
                try:
                    self._make(runner, production, shot_id)
                except Exception as error:
                    with self._lock:
                        stopping = self._state[production_id].get("stopping")
                    if not stopping:  # a stopped preview is no error
                        traceback.print_exc()
                        with self._lock:
                            self._state[production_id]["errors"].append(f"{shot_id}: {error}")
        finally:
            with self._lock:
                self._state.setdefault(production_id, {"errors": []}).update(running=False, current=None, job=None, stopping=False)
            runner.store.publish({"type": "previews", "production": production_id, "done": True})

    def _make(self, runner, production, shot_id: str) -> None:
        doc = production.snapshot()
        shot = next((item for item in doc["shots"] if item["id"] == shot_id), None)
        if shot is None:
            return
        settings = settings_for(runner, production, doc, shot, None, str)
        workspace = runner.host.production_workspace(doc["title"], production.folder / "media")
        state = self._state[production.id]
        cancelled = lambda: bool(state.get("stopping"))
        with runner.host.gpu_turn(cancelled):  # after the showrunners at work, never beside a language model
            if cancelled():
                return
            job = runner.host.submit_generation(settings, workspace)
            with self._lock:
                state["job"] = job
            result = job.result()
            with self._lock:
                state["job"] = None
        if cancelled() or getattr(result, "cancelled", False):
            return
        files = list(getattr(result, "generated_files", None) or [])
        if not (getattr(result, "success", False) and files):
            errors = list(getattr(result, "errors", None) or []) or ["no picture was made"]
            raise RuntimeError(errors[0])
        store_preview(runner, production, shot_id, files[0], settings["prompt"], "auto")

    # After the plan
    def attach(self) -> bool:
        runner = self.showrunner()
        if runner is None or self._attached is runner:
            return self._attached is runner
        runner.store.subscribe(self._on_event)
        self._attached = runner
        return True

    def _on_event(self, event: dict[str, Any]) -> None:
        if not (isinstance(event, dict) and event.get("type") == "director" and event.get("event") == "done"):
            return
        threading.Thread(target=self._after_task, args=(event.get("production"),), daemon=True).start()

    def _after_task(self, production_id: str | None) -> None:
        try:
            runner = self.showrunner()
            doc = runner.store.get(production_id).snapshot()
            director = doc["director"]
            if director.get("task") != "plan" or director.get("state") != "idle" or not doc["brief"].get(BRIEF_KEY):
                return
            missing = [shot["id"] for shot in doc["shots"] if shot.get("included", True) and not shot.get(PREVIEW_KEY) and not shot.get("takes")]
            if missing:
                self.queue(production_id, missing)
        except Exception:
            traceback.print_exc()

    # Deepy's action, inside a showrunner task
    def deepy_preview(self, ctx, production: str, shots: list[str], prompts: dict[str, str] | None = None) -> dict[str, Any]:
        """Make a new preview picture of each listed shot, from its own prompt or from the prompt given for it."""
        runner = self.showrunner()
        target = runner.store.get(production)
        media_entries = _sr("director").media_entries
        made, failed = {}, {}
        for shot_id in shots:
            doc = target.snapshot()
            shot = next((item for item in doc["shots"] if item["id"] == shot_id), None)
            if shot is None:
                failed[shot_id] = "no such shot"
                continue
            settings = settings_for(runner, target, doc, shot, (prompts or {}).get(shot_id) or None, lambda path: ctx.virtualize(str(path)))
            try:
                entries = media_entries(ctx.call("wangp_generate", {"settings": settings}))
                if not entries:
                    raise RuntimeError("no picture was made")
                made[shot_id] = store_preview(runner, target, shot_id, ctx.resolve(entries[0]["path"]), settings["prompt"], "showrunner")
            except Exception as error:
                failed[shot_id] = str(error)
        return {"previews": {shot_id: str(target.resolve(path)) for shot_id, path in made.items()}, **({"failed": failed} if failed else {}),
                "note": "Look at each preview against the user's note and the cast's pictures before you report."}
