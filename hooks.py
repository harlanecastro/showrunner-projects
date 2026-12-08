"""Patches on the Showrunner, installed once and in memory only:
- a production made from a project carries the project's rules into every task of the showrunner (Deepy) and into the template advice;
- shot previews: the brief accepts the "previews" option, a shot's last preview is one of its reference pictures when it is shot (never
  its first frame), and the showrunner is told how previews work.
A production without a project or previews is left as it was."""
from __future__ import annotations

import functools
import importlib
import re
import sys
import traceback

from .apply import PROJECT_KEY, rules_text
from .previews import BRIEF_KEY, PREVIEW_KEY, TOOLBOX_ID

FLAG = "_showrunner_projects"

PREVIEW_RULES = ("## Shot previews\nThis production has preview pictures: one still per shot, made from the shot's prompt with its cast and place pictures. "
                 "A shot with a preview (its \"preview\" key) gets that picture as its LAST reference picture when it is rendered, after its cast and place pictures: "
                 "it is the composition the user approved (framing, setting, positions, colours), never the first frame. When you write or revise the prompt of such a shot, "
                 "bind it, e.g. \"<Picture N> is the approved preview of this shot: follow its composition, framing, setting and the characters' positions\", N being "
                 "its place among the reference pictures (start or end pictures come first). Before shooting, check the prompts of the shots with previews. "
                 "A preview with an \"approved\" key was approved by the user: keep its composition, and do not remake it or change that shot's plan unless the "
                 "user asks. Approval is optional: shoot what the user asks you to shoot, approved or not, and never wait for approvals.")
PLAN_RULES = ("Once this plan is ready, a preview picture of every shot is made from its prompt, with its cast and place pictures as <Picture 1..N> in the shot's cast order: "
              "write every shot's prompt complete, its subject_definitions binding each cast member and place to its picture.")
PREVIEW_TOOL = (f"New previews are made with wangp_plugins(plugin=\"{TOOLBOX_ID}\", action=\"preview\", arguments={{\"production\": id, \"shots\": [...], \"prompts\": {{}}}}); "
                "never shoot a shot to show the user what it will look like.")


def _project_of(store_getter, doc):
    try:
        project_id = (doc or {}).get(PROJECT_KEY)
        if not project_id:
            return None
        store = store_getter()
        return store.find(project_id) if store else None
    except Exception:
        traceback.print_exc()
        return None


def _has_previews(doc) -> bool:
    return bool((doc or {}).get("brief", {}).get(BRIEF_KEY)) or any((shot or {}).get(PREVIEW_KEY) for shot in (doc or {}).get("shots") or [])


def preview_path(shot) -> str:
    preview = (shot or {}).get(PREVIEW_KEY) or {}
    return str(preview.get("path") or "") if preview.get("use", True) else ""


def install(store_getter) -> list[str]:
    """store_getter returns the ProjectStore (or None). Returns what was patched."""
    done = []
    if "showrunner" not in sys.modules:  # the Showrunner plugin is not loaded: nothing to patch
        return done
    model = importlib.import_module("showrunner.production")  # the same modules the Showrunner runs (its package is "showrunner")
    if BRIEF_KEY not in model.BRIEF_FIELDS:
        model.BRIEF_FIELDS.add(BRIEF_KEY)
        done.append("showrunner.production.BRIEF_FIELDS")

    director = importlib.import_module("showrunner.director")
    if not getattr(director.build_prompt, FLAG, False):
        original = director.build_prompt

        @functools.wraps(original)
        def build_prompt(doc, task, *args, **kwargs):
            prompt = original(doc, task, *args, **kwargs)
            try:
                parts = [prompt]
                if project := _project_of(store_getter, doc):
                    parts.append(rules_text(project))
                if _has_previews(doc):
                    parts.append(" ".join([PREVIEW_RULES, *([PLAN_RULES] if task == "plan" and doc["brief"].get(BRIEF_KEY) else []), PREVIEW_TOOL]))
                return "\n\n".join(parts)
            except Exception:
                traceback.print_exc()
                return prompt

        setattr(build_prompt, FLAG, True)
        director.build_prompt = build_prompt
        done.append("showrunner.director.build_prompt")

    templates = importlib.import_module("showrunner.templates")
    if not getattr(templates.advice, FLAG, False):
        original_advice = templates.advice

        @functools.wraps(original_advice)
        def advice(doc, *args, **kwargs):
            result = original_advice(doc, *args, **kwargs)
            project = _project_of(store_getter, doc)
            if project is not None and isinstance(result, dict) and project["prompt_rules"].strip():
                result["project_prompt_rules"] = project["prompt_rules"].strip()
                result["project_prompt_rules_note"] = (f"The rules of the project \"{project['name']}\" this production follows: apply them in every prompt you write "
                                                       "(shots, pictures, cards), together with user_prompt_rules. What the user asks in the chat comes first.")
            return result

        setattr(advice, FLAG, True)
        templates.advice = advice
        done.append("showrunner.templates.advice")

    toolbox = importlib.import_module("showrunner.toolbox")
    Toolbox = toolbox.ShowrunnerToolbox
    if not getattr(Toolbox._cast_pictures, FLAG, False):
        original_pictures = Toolbox._cast_pictures.__func__

        def _cast_pictures(cls, doc, shot):
            paths = original_pictures(cls, doc, shot)
            extra = preview_path(shot)
            return [*paths, extra] if extra and extra not in paths else paths

        setattr(_cast_pictures, FLAG, True)
        Toolbox._cast_pictures = classmethod(_cast_pictures)
        done.append("showrunner.toolbox.ShowrunnerToolbox._cast_pictures")

    if not getattr(Toolbox._generation, FLAG, False):
        original_generation = Toolbox._generation

        @functools.wraps(original_generation)
        def _generation(self, ctx, target, shot, *args, **kwargs):
            settings = original_generation(self, ctx, target, shot, *args, **kwargs)
            try:
                bind_preview(settings, shot, ctx.virtualize(str(target.resolve(preview_path(shot)))) if preview_path(shot) else "")
            except Exception:
                traceback.print_exc()
            return settings

        setattr(_generation, FLAG, True)
        Toolbox._generation = _generation
        done.append("showrunner.toolbox.ShowrunnerToolbox._generation")
    return done


def bind_preview(settings: dict, shot, preview: str) -> None:
    """When the shot's preview is among its reference pictures and its prompt does not name that picture yet, say what it is."""
    refs = settings.get("image_refs") or []
    if not preview or not refs or refs[-1] != preview or not settings.get("prompt"):
        return
    number = len(refs) + sum(1 for key in ("image_start", "image_end") if settings.get(key))  # start and end pictures come before the references
    tag = f"<Picture {number}>"
    if re.search(re.escape(tag), settings["prompt"]):
        return
    settings["prompt"] = (settings["prompt"].rstrip() + f"\n{tag} is the approved preview of this shot: follow its composition, framing, setting, colours and the "
                          "characters' positions. It is a reference picture, not the first frame.")
