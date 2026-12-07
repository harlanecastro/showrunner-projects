"""Showrunner Projects: reusable projects (a series bible, a brand's design system) for WanGP's Showrunner.

A project keeps rules, cast, places, style, brief defaults, prompt rules, a music recipe and brand files. Pick it when you name a new
production and the production starts from it; its rules then reach every task of the showrunner for that production.
Nothing of WanGP or of the Showrunner is changed on disk: the plugin adds a page, a selector and two in-memory patches.
"""
from __future__ import annotations

import os
import threading
import traceback
from pathlib import Path

from shared.utils.plugins import WAN2GPPlugin

WEB_PATH = "/showrunner-projects"
TAB_ID = "showrunner_projects"
HERE = Path(__file__).parent


class ShowrunnerProjectsPlugin(WAN2GPPlugin):
    def __init__(self):
        super().__init__()
        self.name = "Showrunner Projects"
        self.version = "1.0.0"
        self.description = "Reusable projects for the Showrunner: rules, cast, places, style and brand files picked when a production is created."
        self.type = ["extension"]
        self.hooks: list[str] = []
        self._store = None
        self._lock = threading.Lock()

    # WanGP
    def setup_ui(self):
        try:
            self.request_global("args")
            self.request_global("app")
            self.add_tab(tab_id=TAB_ID, label="Projects", component_constructor=self.create_ui)
            self.register_web_app(WEB_PATH, self.create_web_app)
            self.add_custom_js((HERE / "inject.js").read_text(encoding="utf-8"))
        except Exception:  # an error here must not keep WanGP from opening
            print("[showrunner-projects] disabled:")
            traceback.print_exc()
        try:
            from .previews import Previews, TOOLBOX_ID
            self.previews = Previews(self.showrunner)
            self.register_deepy_toolbox("Shot previews for Showrunner productions: one still picture per planned shot, made with its cast and place pictures.",
                                        guide="Call `preview` inside a Showrunner task when the user asks for new previews of shots. It changes no shot: change their plan first with the showrunner's update_shot.",
                                        toolbox_id=TOOLBOX_ID, display_name="Showrunner Projects")
            self.register_deepy_action(self._deepy_preview, name="preview", uses_gpu=True,
                                       summary="Make a new preview picture of each listed shot of a production (its cast and place pictures as references), from the shot's prompt or a prompt given for it.")
        except Exception:
            print("[showrunner-projects] shot previews disabled:")
            traceback.print_exc()

    def _deepy_preview(self, ctx, production: str, shots: list[str], prompts: dict[str, str] | None = None) -> dict:
        """Make a new preview picture of each listed shot (ids such as s3), from its own prompt, or from prompts[shot] when given."""
        return self.previews.deepy_preview(ctx, production, shots, prompts)

    def post_ui_setup(self, components):
        self._install_hooks()
        return {}

    def _install_hooks(self):
        try:
            from .hooks import install
            self.hooks = install(self.projects) or self.hooks
            if self.hooks:
                print(f"[showrunner-projects] project rules and shot previews reach the showrunner ({', '.join(self.hooks)}).")
            self._attach_previews()
        except Exception:
            print("[showrunner-projects] could not hook into the Showrunner; projects still preset new productions:")
            traceback.print_exc()

    def _attach_previews(self):
        """Previews follow the end of each plan: listen to the Showrunner once it exists (it is made on first use)."""
        previews = getattr(self, "previews", None)
        if previews is None or getattr(self, "_attaching", False):
            return
        self._attaching = True

        def attach():
            import time
            for _ in range(120):
                try:
                    if previews.attach():
                        return
                except Exception:
                    traceback.print_exc()
                time.sleep(5)
            print("[showrunner-projects] the Showrunner never came up: previews after the plan are off.")
        threading.Thread(target=attach, name="showrunner-projects-attach", daemon=True).start()

    def create_ui(self):
        import gradio as gr
        gr.HTML(f"""<div class="wangp-addon-web-view">
  <iframe data-src=".{WEB_PATH}/?embedded=1" title="Showrunner Projects" style="width:100%;height:calc(100vh - 150px);min-height:640px;border:0;background:#0b0d12"></iframe>
</div>
""", padding=False)

    def create_web_app(self):
        from .api import create_app
        if not self.hooks:  # the web app starts with the server, after the Showrunner is loaded
            self._install_hooks()
        return create_app(self)

    # Data
    def settings_folder(self) -> Path:
        args = getattr(self, "args", None)
        return Path(getattr(args, "settings", None) or "settings").resolve() / "showrunner-projects"

    def projects(self):
        with self._lock:
            if self._store is None:
                from .projects import ProjectStore
                self._store = ProjectStore(self.settings_folder())
            return self._store

    def showrunner(self):
        """The running Showrunner (the same object its page talks to), or None when it is not enabled."""
        try:
            manager = getattr(getattr(self, "app", None), "plugin_manager", None)
            plugin = (getattr(manager, "plugins", None) or {}).get("showrunner")
            return plugin.showrunner if plugin is not None else None
        except Exception:
            traceback.print_exc()
            return None
