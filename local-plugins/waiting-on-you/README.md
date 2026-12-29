# waiting-on-you

Claude keeps its open questions and current goals in `docs/open-questions.md`. This mod counts the questions in the footer, and `/waiting` opens a pane to answer them, comment, or get a simpler or more thorough explanation. Answers reach Claude only when you press Send.

Claude has to be told to write the file. Add this to your `~/.claude/CLAUDE.md`:

```````markdown
- **Open questions**: keep `docs/open-questions.md` (in the project root) current, and remove what is answered.
  - Anything you need the user to decide goes under `## Waiting on user`, as well as in your reply. The `/waiting` pane reads only that section and `## Current goals`, so write it before you end the turn, and never say something is "still waiting on you" without an entry there. Skip a small question that only matters right now.
  - One entry per decision, in exactly this shape:
    ```
    ### <the question, readable without the conversation, answerable with yes or no where possible>
    Asked: <date>, <your session name>
    Default: <what you recommend>

    <the explanation shown under Details: what it is about and why it came up, what each option means in practice, what you recommend and why. Plain words, terms defined, under about 150 words.>
    ```
  - Work that will outlast the turn goes under `## Current goals`, one entry per goal, in this shape. Before you end a turn, update your own goals and remove finished ones; leave other sessions' goals alone.
    ```
    ### <the goal>
    Started: <date and time work on it began, as 2026-12-29 14:30; never changes>
    Updated: <date>, <your session name>
    Progress: <your honest estimate of how much is done, as 40%>
    Next: <the next step, or what it is blocked on>

    <what is done, what is left, and anything running or waiting to land. Plain words, under about 100 words.>
    ```
```````
