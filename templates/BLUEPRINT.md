# Writing `.planlens/blueprint.json`

A plan in Markdown does not count by itself: `planlens init --from-plan` turns it into a first version, without the tasks whose boxes are all ticked. What the project already has is not written here by hand either: `planlens map` prints how to map it, and only that command sets `existing`. Keep the plan short (about 1.5k tokens), and never invent outputs.

- Only in a new plan: pin `baseRef` to the output of `git rev-parse HEAD`, never the literal `"HEAD"`. In a plan that exists leave it alone, or nobody can tell any more what changed in open work.
- Write `title`, `goal`, `summary`, `behaviorDeltas` and `assumptions` in the user's language.

## Each node

- `summary`: one plain sentence.
- `behaviorDeltas[]`: what changes for whoever uses it, at most three things someone can see, briefly. What a command or a request can show goes into an example instead: `planlens example add --node <id>`.
- `expectedFiles`: exact paths or globs. Work outside them is reported as drift.
- `verifyCmd`: the command that checks this node. The owner does not look at every node: it is done once this command or an example passes. So check what was asked for, not only that something runs, and do not leave tests out with `-k "not ..."` or `--skip`.
- `look[]`: only for what no command can tell, such as how it looks. At most three steps: where to go, what to do, what should come out. The owner is asked to look at nodes that have this, and at no others.
- `assumptions[]`: only decisions that are the owner's to make: costly to change later, or a matter of taste. For everything else take the option you would recommend and go on. Each has 2-3 `options`, `recommended`, `risk` and short `optionDetails[]` (`{ option, summary, behaviorBefore?, behaviorAfter, affectedNodeIds?, pros?, cons?, extraFiles? }`). Work steps do not belong here.

## The whole plan

- What the owner wants to hold beyond this plan is a rule, not part of the blueprint: record it with `planlens rule set`.
- Delivered rounds are kept in `.planlens/iterations/iter-N.md`. Read one only when you change what it delivered.
