/* Showrunner Projects: a "Project" selector in the Showrunner's new production dialog.
 * Runs in the WanGP page and installs itself in every Showrunner iframe (same origin), as a module that shares the Showrunner's own
 * api.js instance. When a project is picked, the new production is created as usual, then the project is applied to it before the
 * Brief opens. With no project picked, nothing changes. */
;(function () {
  "use strict";
  if (window.__srProjectsOuter) return;
  window.__srProjectsOuter = true;

  // Runs INSIDE the Showrunner iframe as a module; the rest of the code is served by the plugin (inner.js).
  var INNER = "import { api } from './assets/js/api.js';\n" +
    "import { state, actions } from './assets/js/app.js';\n" +
    "import { shotPoster } from './assets/js/storyboard.js';\n" +
    "import { toast } from './assets/js/ui.js';\n" +
    "import(new URL('../showrunner-projects/assets/inner.js', location.href).href).then(m => m.install(api, { state, actions, shotPoster, toast })).catch(e => console.error('[showrunner-projects]', e));";

  function install(frame) {
    try {
      var w = frame.contentWindow, d = w && w.document;
      if (!d || w.location.href === "about:blank" || w.location.pathname.indexOf("/showrunner") < 0 || w.location.pathname.indexOf("/showrunner-projects") >= 0) return;
      if (w.__srProjectsInjected) return;
      if (!d.querySelector('script[src*="assets/js/app.js"]')) return; // a launch page: its inner iframe gets it
      w.__srProjectsInjected = true;
      var s = d.createElement("script");
      s.type = "module";
      s.textContent = INNER;
      d.head.appendChild(s);
    } catch (e) { /* another origin */ }
  }

  function watch(frame) {
    if (frame.__srProjectsWatch) return;
    frame.__srProjectsWatch = true;
    frame.addEventListener("load", function () { install(frame); scan(frame.contentDocument); });
    install(frame);
  }

  function scan(doc) {
    try { (doc || document).querySelectorAll("iframe").forEach(watch); } catch (e) {}
  }

  scan(document);
  new MutationObserver(function () { scan(document); }).observe(document.documentElement, { childList: true, subtree: true });
  install({ contentWindow: window }); // the Showrunner page opened on its own
})();
