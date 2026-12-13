# Step 00: Readiness Check — Notes

## Tool versions (verified on this machine)

| Tool | Version | Meets requirement? |
| --- | --- | --- |
| Node.js | v24.22.3 | Yes (needs 24.22.1 or later) |
| npm | 11.19.1 | Yes |
| git | 2.54.0.windows.1 | Yes |
| npx wrangler | 4.173.1 | Yes |
| GitHub Desktop | installed | Yes |
| Claude app | installed | Yes |
| curl | 8.13.0 | Yes |
| Python | 3.14.2 | Not required (optional side paths only) |

Platform: Windows (PowerShell). Repo cloned to `D:\adeel.project\learn-mcp`.

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | | |
| 2. The terminal | | |
| 3. Reading TypeScript | | |
| 4. HTTP, JSON and APIs | | |
| 5. SQL basics | | |
| 6. Keeping secrets safe | | |
| 7. Working with Claude in a Claude project | | |

Fill in the two columns above with your own results. Checks that were already verified on this machine:

- Check 1: `M-Adil1234/learn-mcp` is a fork of `panaversity/learn-mcp` on GitHub. Still to do by hand: add the local folder to GitHub Desktop, commit, tag `step-00-done`, push.
- Check 2: `node`, `npm`, `git` and `npx wrangler` all print versions; `$env:STOCKROOM_ENV = "dev"` then `echo $env:STOCKROOM_ENV` prints `dev` in the same window and prints nothing in a new window, because environment variables set in PowerShell belong to that process only.
- Check 4: `curl.exe -i https://api.github.com/repos/panaversity/learn-mcp` answered `HTTP/1.1 200 OK`, `Content-Type: application/json; charset=utf-8`, `"default_branch": "main"`. A missing repo would answer `404 Not Found`.
- Check 6: `.gitignore` ignores `.dev.vars` and `.dev.vars.*`, so secrets stay out of git. If a real key were pushed, rotate it first, then clean the history.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
