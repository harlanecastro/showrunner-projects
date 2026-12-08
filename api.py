"""The plugin's web app, mounted by WanGP at /showrunner-projects: the projects page and its JSON API."""
from __future__ import annotations

import re
import shutil
import tempfile
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from pydantic import BaseModel
from starlette.background import BackgroundTask

from .apply import PROJECT_KEY, apply_project

WEB = Path(__file__).parent / "web"
ASSET = re.compile(r"[A-Za-z0-9_./-]+")


class Named(BaseModel):
    name: str


class Applied(BaseModel):
    production_id: str
    project_id: str


class PreviewPath(BaseModel):
    path: str


class PreviewRequest(BaseModel):
    production: str
    shots: list[str]
    note: str = ""


class PreviewApproval(BaseModel):
    shots: list[str]
    ok: bool = True


def _saved_upload(upload: UploadFile) -> Path:
    handle = tempfile.NamedTemporaryFile(delete=False, suffix=Path(upload.filename or "").suffix)
    with handle:
        shutil.copyfileobj(upload.file, handle)
    return Path(handle.name)


def create_app(plugin) -> FastAPI:
    app = FastAPI(title="Showrunner Projects", docs_url=None, redoc_url=None, openapi_url=None)

    def store():
        return plugin.projects()

    def showrunner():
        runner = plugin.showrunner()
        if runner is None:
            raise HTTPException(503, "The Showrunner is not available: enable it in Apps & PlugIn Manager.")
        return runner

    def project(project_id: str) -> dict[str, Any]:
        try:
            return store().get(project_id)
        except KeyError as error:
            raise HTTPException(404, str(error.args[0]))

    @app.exception_handler(ValueError)
    async def invalid(request, error):
        return JSONResponse({"detail": str(error)}, status_code=400)

    @app.get("/", response_class=HTMLResponse)
    def index():
        return HTMLResponse((WEB / "index.html").read_text(encoding="utf-8"), headers={"Cache-Control": "no-cache"})

    @app.get("/assets/{name:path}")
    def asset(name: str):
        path = (WEB / name).resolve()
        if not ASSET.fullmatch(name) or ".." in name or WEB.resolve() not in path.parents or not path.is_file():
            raise HTTPException(404)
        return FileResponse(path, headers={"Cache-Control": "no-cache"})

    @app.get("/api/status")
    def status():
        return {"ok": True, "hooks": plugin.hooks, "showrunner": plugin.showrunner() is not None, "folder": str(store().root)}

    @app.get("/api/projects")
    def projects():
        return {"projects": store().list()}

    @app.post("/api/projects")
    def create(request: Named):
        return store().create(request.name.strip() or "Project")

    @app.get("/api/projects/{project_id}")
    def read(project_id: str):
        return project(project_id)

    @app.put("/api/projects/{project_id}")
    def save(project_id: str, doc: dict[str, Any]):
        project(project_id)
        return store().save(project_id, doc)

    @app.delete("/api/projects/{project_id}")
    def delete(project_id: str):
        project(project_id)
        store().delete(project_id)
        return {"ok": True}

    @app.post("/api/projects/{project_id}/duplicate")
    def duplicate(project_id: str):
        project(project_id)
        return store().duplicate(project_id)

    @app.post("/api/projects/{project_id}/media")
    def upload(project_id: str, file: UploadFile = File(...)):
        project(project_id)
        temp = _saved_upload(file)
        try:
            return {"path": store().add_media(project_id, file.filename or temp.name, temp)}
        finally:
            temp.unlink(missing_ok=True)

    @app.get("/api/projects/{project_id}/file")
    def file(project_id: str, path: str):
        try:
            return FileResponse(store().resolve(project_id, path), headers={"Cache-Control": "private, max-age=3600"})
        except KeyError as error:
            raise HTTPException(404, str(error.args[0]))

    @app.get("/api/projects/{project_id}/export")
    def export(project_id: str):
        doc = project(project_id)
        target = Path(tempfile.mkdtemp()) / f"{project_id}.zip"
        store().export(project_id, target)
        return FileResponse(target, filename=f"{doc['name']}.zip", background=BackgroundTask(shutil.rmtree, target.parent, ignore_errors=True))

    @app.post("/api/projects/import")
    def import_project(file: UploadFile = File(...)):
        temp = _saved_upload(file)
        try:
            return store().import_zip(temp)
        finally:
            temp.unlink(missing_ok=True)

    @app.get("/api/productions")
    def productions():
        runner = showrunner()
        items = []
        for production_id in runner.store.ids():
            try:
                doc = runner.store.get(production_id).snapshot()
            except Exception:
                continue
            items.append({"id": production_id, "title": doc.get("title"), "kind": doc["brief"].get("kind"), "project_id": doc.get(PROJECT_KEY) or "",
                          "updated": doc.get("updated"), "archived": bool(doc.get("archived"))})
        return {"productions": items}

    @app.post("/api/apply")
    def apply(request: Applied):
        runner = showrunner()
        try:
            runner.store.get(request.production_id)
        except KeyError as error:
            raise HTTPException(404, str(error.args[0]))
        chosen = project(request.project_id)
        try:
            return apply_project(runner, store(), request.production_id, chosen)
        except (KeyError, ValueError) as error:
            raise HTTPException(400, str(error.args[0] if error.args else error))
        except Exception as error:  # the Showrunner refused an operation (a locked member, a field it does not know)
            raise HTTPException(409, str(error))

    @app.get("/api/prefs")
    def read_prefs():
        return store().prefs()

    @app.put("/api/prefs")
    def save_prefs(fields: dict[str, Any]):
        return store().save_prefs(fields)

    @app.post("/api/previews")
    def make_previews(request: PreviewRequest):
        previews = getattr(plugin, "previews", None)
        if previews is None:
            raise HTTPException(503, "Shot previews are not available.")
        try:
            return previews.request(request.production, request.shots, request.note)
        except KeyError as error:
            raise HTTPException(404, str(error.args[0] if error.args else error))
        except RuntimeError as error:
            raise HTTPException(409, str(error))

    @app.post("/api/previews/{production_id}/stop")
    def stop_previews(production_id: str):
        previews = getattr(plugin, "previews", None)
        if previews is None:
            raise HTTPException(503, "Shot previews are not available.")
        return previews.stop(production_id)

    def _production(production_id: str):
        try:
            return showrunner().store.get(production_id)
        except KeyError as error:
            raise HTTPException(404, str(error.args[0] if error.args else error))

    @app.post("/api/previews/{production_id}/approve")
    def approve_previews(production_id: str, request: PreviewApproval):
        """Approve the previews of these shots, or take the approval back (ok: false). Optional: nothing waits for it."""
        from .previews import approve
        try:
            return approve(showrunner(), _production(production_id), request.shots, request.ok)
        except ValueError as error:
            raise HTTPException(400, str(error))

    @app.get("/api/previews/{production_id}/{shot_id}/versions")
    def preview_versions(production_id: str, shot_id: str):
        from .previews import versions
        return {"versions": versions(_production(production_id), shot_id)}

    @app.post("/api/previews/{production_id}/{shot_id}/use")
    def use_preview(production_id: str, shot_id: str, request: PreviewPath):
        from .previews import use_version
        try:
            return use_version(showrunner(), _production(production_id), shot_id, request.path)
        except KeyError as error:
            raise HTTPException(404, str(error.args[0] if error.args else error))

    @app.post("/api/previews/{production_id}/{shot_id}/remove")
    def remove_preview(production_id: str, shot_id: str, request: PreviewPath):
        from .previews import remove_version
        try:
            return remove_version(showrunner(), _production(production_id), shot_id, request.path)
        except KeyError as error:
            raise HTTPException(404, str(error.args[0] if error.args else error))

    @app.get("/api/previews/{production_id}")
    def preview_status(production_id: str):
        previews = getattr(plugin, "previews", None)
        return previews.status(production_id) if previews is not None else {"queued": [], "current": None, "errors": [], "running": False, "agent": []}

    return app
