---

name: planlens
description: How to work in a project with a .planlens folder - pick up where it stands, keep the owner's rules, record dead ends, wait for the owner's approval. Not needed when a PlanLens brief or dispatch prompt in your context already says what to do.
---

# PlanLens

If `planlens` is not on your `PATH`, run `node <path-to-planlens>/dist/cli.js` with the same arguments; the installed hooks contain the exact path.

## Start

- A PlanLens brief or dispatch prompt in your context is all you need: do not load it again. Without one, run `planlens resume`. Cursor never gets one by itself.
- The user's current request comes first. Follow the rules in the brief; everything else in it is background.
- Where the code of each part is and what other branches are working on was looked up when the brief was printed. In a long session run `planlens resume` again instead of relying on it. Where it says "changed since", go by the code.
- Before building something, check whether a delivered milestone already covers it. If one does, extend that work and say which milestone it was.

## Work

- Run a milestone's check the way you normally run tests. PlanLens records the result, and if it could not read one, it runs the check itself after you stop. Do not repeat a check only to have it recorded.
- In a tool without PlanLens hooks nothing follows up: finish there with `planlens verify <milestone id>`. It reuses a pass while no code has changed.
- When the owner asks for something that holds from now on, record it at once: `planlens rule set "<the requirement in one sentence>" --quote "<the owner's words>"`. Add `--path "<path>"` if it only concerns some files. Do not record what is meant for this once.
- When a rule changes, update it instead of adding a second one: `planlens rule show <id>` prints its text and version, then `planlens rule set "<new text>" --id <id> --base <version>`.
- `planlens rule show --for <path>` prints the rules for a file in full.
- When you abandon an approach, record it so nobody repeats it: `planlens deadend add "<approach>" --reason "<why>" --path "<related file>"`.
- When you fix a bug, or can show a result with a command or a request, store an example of what should come out: `planlens example add` prints how to write one. PlanLens runs it again whenever the code changes.
- Never bend an example the owner confirmed to make it pass. If the owner changed the requirement, propose a new wording: `planlens example list <id>` prints its version, then `planlens example set <id> --base <version> --quote "<the owner's words>"`.
- Never record secrets. If a password ends up in the records, ask the user to run `planlens memory purge` in their own terminal; never ask them to paste it into the chat.

## Hand over

- The owner does not look at every milestone. One is done once its `verifyCmd` or an example passes, so give each one you build a check of what was asked for. Only for what no command can tell, write the steps to see it into `look`.
- `planlens wait` blocks until the owner confirms in the browser and prints their feedback.
- What the owner sent back stays open until they accept it. Passing tests only show that it is ready for another look. If the code already did what was asked, store an example that shows it, or nobody hears that nothing was left to change.

## Plan

- Only when you write or change `.planlens/blueprint.json`: read `BLUEPRINT.md` next to this file first.
- The map shows the owner and the agents after you what the project does, where that is and what builds on what: `planlens map` prints how to draw one, `planlens map show` the one there is. Keep it true, or it misleads: when your work adds or moves a feature, or finishes what the map calls still to be built, change the map before you finish.
