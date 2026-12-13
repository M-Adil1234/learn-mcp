# Step 00 — Setup Notes (plain English)

This file explains, in simple words, what Step 00 is and what was done on this computer.
It is my own notes. The bootcamp's `README.md` in this folder is unchanged.

---

## 1. What Step 00 is for

Step 00 is a check-up, not a lesson.

It asks one question: **is my computer and my knowledge ready for Step 01?**

It does not teach MCP. It tests 7 basic skills. If I pass a test, I skip the reading.
If I fail, the step sends me to the exact book pages to read, and then I try again.

Nothing gets built in this step. It only sets up my tools and records the result.

---

## 2. What was done on this computer

| # | Work done | Result |
|---|---|---|
| 1 | Cloned the repo from GitHub to `D:\adeel.project\learn-mcp` | Done |
| 2 | Confirmed my GitHub account already has a fork: `M-Adil1234/learn-mcp` (parent: `panaversity/learn-mcp`) | Done |
| 3 | Installed the command-line tools (see below) | Done |
| 4 | Ran the version checks | All print a version |
| 5 | Tested a terminal variable (set it, read it back) | Works |
| 6 | Tested internet + JSON with `curl.exe` | Works |
| 7 | Checked that secrets are kept out of git | Safe |
| 8 | Wrote the results in `NOTES.md` | Done |
| 9 | Commit, tag `step-00-done`, push (GitHub Desktop) | **Still to do by me** |
| 10 | Claude project with the local folder + fork + "never commit" rule | **Still to do by me** |

---

## 3. Tools on this machine

| Tool | Version | Needed? |
|---|---|---|
| Node.js | v24.22.3 | Yes — must be 24.22.1 or newer |
| npm | 11.19.1 | Yes |
| git | 2.54.0 | Yes — Claude uses it to read my changes |
| wrangler | 4.173.1 | Yes — deploys to Cloudflare |
| GitHub Desktop | installed | Yes — I commit and push with it, not Claude |
| Claude app | installed | Yes — I work in a Claude project |
| curl | 8.13.0 | Yes — Step 00 check 4 (use `curl.exe` on Windows) |
| mcp-inspector | 2.19.0 | Yes — used from Step 01 to test the server |
| tsx | 4.23.16 | Yes — runs TypeScript files directly |
| TypeScript (tsc) | 7.0.2 | Yes — checks types |
| mcpb | 2.1.2 | Optional — packages local MCP bundles |
| mcp-remote | 0.18.3 | Optional — connects Claude Desktop to a remote server |
| neonctl | 9.15.5 | Optional — Neon database CLI (Step 05) |
| Python | 3.14.2 | Not needed for this bootcamp |

Everything listed as "Yes" is installed and works.

---

## 4. The seven checks, in plain words

| # | Check | What it really asks | Result |
|---|---|---|---|
| 1 | Git and GitHub | Can I fork, clone, read a diff, commit, tag and push myself? | Fork and clone done; commit, tag and push still to do |
| 2 | The terminal | Can I open a terminal, run commands and read the output? | Passed |
| 3 | Reading TypeScript | Can I read a small function and say what it does? | To answer in `NOTES.md` |
| 4 | HTTP, JSON and APIs | Can I read a web response: status, headers, JSON? | Passed |
| 5 | SQL basics | Can I read a `SELECT` with `JOIN` and `GROUP BY`? | To answer in `NOTES.md` |
| 6 | Keeping secrets safe | Do I know where keys live and what to do if one leaks? | Passed |
| 7 | Claude project | Can I set up a project, approve a plan, refuse a push? | To do in the Claude app |

Notes on the three that were actually tested:

- **Check 2:** `node --version`, `npm --version`, `git --version` and `npx wrangler --version` all print numbers. I set `$env:STOCKROOM_ENV = "dev"`, read it back and got `dev`. A new terminal shows nothing, because a variable set that way belongs to that one window only.
- **Check 4:** `curl.exe -i https://api.github.com/repos/panaversity/learn-mcp` answered `200 OK`, `Content-Type: application/json`, `"default_branch": "main"`. A repo that does not exist would answer `404`.
- **Check 6:** `.gitignore` already ignores `.dev.vars` and `.dev.vars.*`, so keys stay out of git. If a real key is ever pushed, the first move is to **rotate the key** (make a new one, cancel the old one), because the public fork may already have been copied.

---

## 5. Commands I can reuse

```powershell
# versions (Step 00, check 2)
node --version
npm --version
git --version
npx wrangler --version

# environment variable test
$env:STOCKROOM_ENV = "dev"
echo $env:STOCKROOM_ENV

# HTTP and JSON test (Windows: curl.exe, not curl)
curl.exe -i https://api.github.com/repos/panaversity/learn-mcp

# from Step 01 on, inside a step folder
npm install
npm run dev      # local server
npm test         # tests
npm run deploy   # deploy to Cloudflare
```

---

## 6. Rules about secrets

1. Keys go in `.dev.vars` locally. That file is ignored by git.
2. The file that gets committed is `.dev.vars.example`, with fake values only.
3. In production, keys are set with `wrangler secret put NAME`, never in code.
4. Never paste a key into a chat or a prompt.
5. If a key leaks: rotate first, clean history second. Deleting the commit is not enough.

---

## 7. Important thing about packages

This repo has **no `package.json` at the top**. There is no shared `node_modules`.

Each step is its own small project. When Step 01 starts, it creates its own
`package.json` inside `step-01-hello-world/`, and `npm install` is run **there**.

That is why nothing was installed for the whole repo: the top-level tools are global,
and the step libraries (zod, MCP SDK, better-auth, pg, react, stripe) live inside each step folder.

---

## 8. What is finished and what is left

Finished on this machine:

- Repo cloned
- Fork confirmed
- Tools installed and checked
- Terminal, HTTP and secrets checks passed
- `NOTES.md` written

Left for me to do by hand:

1. Add the local folder to GitHub Desktop (**File → Add Local Repository**).
2. Read the `NOTES.md` diff, commit it with message `step-00: readiness check`.
3. Create tag `step-00-done` on that commit.
4. Push to my fork.
5. Create the Claude project: add the local folder, add the fork, write instructions
   saying Claude must never commit or push.
6. Answer checks 3, 5 and 7 in `NOTES.md`, then commit and push again.
7. Fill the three reflection lines at the end of `NOTES.md`.

---

## 9. Accounts needed later (not now)

| Account | Needed from | Cost |
|---|---|---|
| GitHub | Step 00 | Free |
| Cloudflare | Step 01 | Free plan, no card |
| Neon (Postgres) | Step 05 | Free plan |
| Stripe (test mode) | Step 20 | Free |

---

## 10. One-line summary

Step 00 = my tools work, my repo is cloned, my secrets are safe; the rest is
committing the notes and setting up the Claude project.
