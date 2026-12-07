"""Patches on the Showrunner, installed once: a production made from a project carries the project's rules into every task of the
showrunner (Deepy) and into the template advice it reads before writing prompts. A production without a project is left as it was."""
from __future__ import annotations

import functools
import importlib
import sys
import traceback

from .apply import PROJECT_KEY, rules_text

FLAG = "_showrunner_projects"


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


def install(store_getter) -> list[str]:
    """store_getter returns the ProjectStore (or None). Returns what was patched."""
    done = []
    if "showrunner" not in sys.modules:  # the Showrunner plugin is not loaded: nothing to patch
        return done
    director = importlib.import_module("showrunner.director")  # the same modules the Showrunner runs (its package is "showrunner")
    if director is not None and not getattr(director.build_prompt, FLAG, False):
        original = director.build_prompt

        @functools.wraps(original)
        def build_prompt(doc, *args, **kwargs):
            prompt = original(doc, *args, **kwargs)
            project = _project_of(store_getter, doc)
            if project is None:
                return prompt
            try:
                return f"{prompt}\n\n{rules_text(project)}"
            except Exception:
                traceback.print_exc()
                return prompt

        setattr(build_prompt, FLAG, True)
        director.build_prompt = build_prompt
        done.append("showrunner.director.build_prompt")

    templates = importlib.import_module("showrunner.templates")
    if templates is not None and not getattr(templates.advice, FLAG, False):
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
    return done
