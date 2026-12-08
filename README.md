# Showrunner Projects (WanGP plugin)

In WanGP's Showrunner, a production's cast, places, style and rules live inside that production. If you make a new episode of a series every day, or ads for several brands, you start from zero each time.

**Showrunner Projects** keeps them in a **project**: a series bible or a brand's design system. When you name a new production, pick its project and the production starts from it. The project's rules then reach every task of the showrunner (Deepy) for that production.

## What a project holds

| Part | What it does |
|---|---|
| Rules | Editorial line, look, what to avoid. Added to every task the showrunner gets for a production of the project. |
| Prompt rules | Rules for every prompt the showrunner writes (shots, pictures, cards), such as fixed character descriptions or "no text on screen". Added to the template advice of the project's productions only. |
| Brief defaults | Format, aspect, target and draft resolution, language, pacing, shot length, style, review options and the models (templates) for each kind of shot. |
| Style | Look, palette, camera, lighting, continuity notes, text design and props. |
| Cast | People and recurring objects: description, reference pictures, voice sample or voice description, locked or not. |
| Places | Recurring sets, each with one picture. |
| Music recipe | Style prompt, what never goes in the music, tempo, key, length, language and lyrics rules, used when the showrunner composes or judges a song. |
| Brand files | Logos, jingles or fonts copied into the media bin of every production made from the project. |

## How it works

- **New production:** on the Showrunner's home page, pick a format. The dialog that asks for the name shows a **Project** selector. With a project picked, the production is created with the project's brief defaults, then the project's style, cast, places and brand files are copied into it (files are copied into the production's own folder, so a duplicated or exported production keeps them).
- **Existing production:** the **Projects** tab has **Apply to a production**. Applying again adds what is missing and refreshes the words; it never duplicates a member.
- **Every task:** the production remembers its project (`project_id` in its document). The plugin adds the project's rules to the showrunner's task prompt and its prompt rules to the template advice. Edits to the project reach the next task of every production that follows it.
- A production made without a project is not changed in any way.

Projects are stored in WanGP's settings folder, `settings/showrunner-projects/projects/<id>/` (`project.json` and `media/`), outside the plugin folder: updating or removing the plugin keeps them. Use **Export** and **Import** to move a project to another WanGP.

## Shot previews

The Showrunner's plan is words only: a shot's first picture comes when it is shot. Previews add one still picture per shot to review before shooting.

- **Make previews** in the Brief (Directing): once the plan is ready, a preview of every shot is made. It also turns on the plan review, so nothing is shot before you look.
- **Make previews** in the Storyboard toolbar, and **Make preview / Redo preview** in a shot's panel, open a dialog: pick the shots (one, several or all).
  - A shot without a preview gets one straight from its plan: its prompt, with its cast and place pictures as references (H3-Image, the brief's image edits model). No language model takes part.
  - A shot that already has a preview is made again only with a note saying what should change. The note goes to the showrunner, which changes the shots as it asks, makes their new previews with the plugin's `preview` action and stops without shooting.
- The preview shows on the shot's card and in its panel until the shot has a take.
- **The last preview of a shot becomes one of its reference pictures** when it is shot, after its cast and place pictures: never its first frame. The showrunner is told to bind it in the shot's prompt, and if the prompt does not name it, a sentence saying what it is is added at render time.
- **Approving a preview is optional.** The ✓ **Approve preview** button in a shot's panel (or **Approve previews (N)** for several shots) marks the previews you want; the card then says *Preview approved*.
  - The Storyboard shows how many previews are approved; a click selects those shots, and **Shoot approved (N)** shoots only them.
  - Nothing waits for an approval: **Shoot**, **Assemble** and **Deliver** work the same with or without them, and every preview stays a reference picture.
  - A new preview of a shot is not approved: the mark belongs to the picture it was given to. The showrunner keeps an approved preview's composition and does not remake it unless asked.

Previews are kept in the production's folder (`media/previews/`) and on the shot (`preview` key of the production document).

## Installation

In WanGP: **Apps & PlugIn Manager → Install from URL** → `https://github.com/harlanecastro/showrunner-projects` → enable it → restart WanGP.

Requires the Showrunner plugin (it comes with WanGP).

## Limits

- The project selector is added to the Showrunner's page from outside it. If a Showrunner update changes that dialog, the selector does not appear and production creation works as before; **Apply to a production** still works.
- The rules reach the showrunner by patching two of its functions in memory (`director.build_prompt` and `templates.advice`). Nothing on disk is changed.
- The Showrunner has no automatic export to another aspect ratio: a vertical cut is a production of its own.

## License

MIT
