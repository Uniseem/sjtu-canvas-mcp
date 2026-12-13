---
name: sjtu-canvas
description: Control SJTU Canvas (oc.sjtu.edu.cn) and Classroom recordings/AI transcripts (v.sjtu.edu.cn) via CLI or MCP, with one-time jAccount QR login and mandatory human confirmation for write actions.
---

Use the `sjtu-canvas` CLI (or the `sjtu-canvas-mcp` MCP server if connected) to inspect SJTU Canvas courses, files, assignments, grades, announcements, discussions, modules, wiki pages, todos, messages, and SJTU Classroom (`v.sjtu.edu.cn`) video recordings & AI transcripts.

## Authentication (One-Time QR Login)

Check login status first:

```bash
sjtu-canvas status --classroom
```

If not logged in, run default jAccount QR login:

```bash
sjtu-canvas login
```

- One-time QR scan automatically mints a long-lived Canvas Personal Access Token and persists cookies to `~/.sjtu-canvas/credentials.json` (`0600`), so the user will NOT be asked to re-scan repeatedly.
- Classroom (`v.sjtu.edu.cn`) sessions are silently renewed via Canvas LTI without re-scanning.
- Never print or read `~/.sjtu-canvas/credentials.json`.

## Common Read Workflows

```bash
# Courses & materials
sjtu-canvas courses --latest
sjtu-canvas files <courseId>
sjtu-canvas download --file <fileId>
sjtu-canvas download --course <courseId>

# Assignments, grades, announcements, discussions, pages
sjtu-canvas assignments <courseId>
sjtu-canvas assignment <courseId> <assignmentId>
sjtu-canvas grades <courseId>
sjtu-canvas announcements <courseId>
sjtu-canvas discussions <courseId>
sjtu-canvas discussion <courseId> <topicId>
sjtu-canvas todo

# Classroom recordings & AI transcripts (v.sjtu.edu.cn)
sjtu-canvas classroom courses
sjtu-canvas classroom videos <courseId>
sjtu-canvas classroom transcript <videoId> --start 0 --end 300
sjtu-canvas classroom export-transcripts <videoId1> <videoId2> --course <courseId>
```

For large files or full transcripts, download/export them to local disk first and then read them with standard file tools instead of dumping huge text into stdout.

## Write Actions (Mandatory Human Confirmation)

All write commands (`submit`, `comment`, `post-discussion`, `reply-discussion`, `send-message`, `mark-read`, `calendar-create`, `calendar-delete`) are guarded by a mandatory native human confirmation prompt.

- Never attempt to bypass confirmation.
- Always show the user what you intend to submit/post before invoking the command, and let the user manually approve the confirmation dialog.
