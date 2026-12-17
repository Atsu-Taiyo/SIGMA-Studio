---
name: sigma-materials
description: Use when the user wants to find, read, summarize or reuse their Sigma Studio math materials, or turn problems, solutions and explanations written in ChatGPT into a printable Sigma Studio material or add them to one.
---

# Writing good Sigma Studio materials

Sigma Studio makes printable math materials: worksheets, problem sets with solutions, and handouts. This app reads the materials saved to the user's Sigma Studio account and can create a new material or add to the end of one. It cannot delete, move or rewrite what is already there.

## Which tool

| The user wants to | Use |
| --- | --- |
| know which account is connected or what is allowed | `get_profile` |
| browse their materials or a folder | `list_materials` |
| find a material, a topic or a formula | `search_materials` (`scope: "problems"` for problems only) |
| see what a material says | `read_material` |
| make a new worksheet or handout | `create_material` |
| put more text or problems into an existing material | `add_to_material` |

- Questions that do not involve the user's materials (explaining a concept, solving one problem) need no tool.
- Find a material with `search_materials` or `list_materials` before reading or adding to it. Never guess a `materialId`.
- Read a long material in parts: `read_material` returns `nextBlock`; pass it as `fromBlock`. The outline lists headings and problems with their block numbers.
- If the user asks to delete, move, rename or rewrite something, say that this app cannot, and that they can do it in Sigma Studio. Offer to add a corrected version at the end, or to create a new material, and let them choose. Do not call `add_to_material` to imitate a rewrite.
- Call `create_material` once per material. Calling it again with the same title and content on the same day returns the same material.

## Writing the content

Write `content`, `prompt`, `solution` and `hints` in Markdown:

- Headings with `#`, `##`, `###`. Paragraphs separated by a blank line.
- Lists with `-` or `1.`. A line starting with `(1) ` or `① ` becomes a list numbered that way; do not type the numbers into the text as well.
- `**bold**` for emphasis. Tables, images, links and quotes do not become structure; describe a figure in words if one is needed.
- Formulas in TeX between `$…$`. For a formula on its own line, put `$$…$$` alone in a paragraph. Do not put `$` inside the TeX, and write a literal dollar sign as `\$`.
- Keep prose out of formulas. Write "Multiply both sides by k:" as text, and the formula before and after it as separate formulas. Do not push sentences into `\text{}` or into one line of `aligned`.
- Use standard school notation: `\frac{a}{b}`, `\sqrt{x}`, `\left( … \right)`, `\leqq`, `\geqq`, `\begin{cases} … \end{cases}`, `\begin{aligned} … \end{aligned}`. Start every command with one backslash.

## Problems

Put every exercise in `problems`, not in `content`. Each problem has:

- `prompt`: the statement. Give the conditions, what to find, and the form of the answer ("in simplest form", "to two decimal places"). Copy conditions from a source exactly.
- `solution`: the worked answer, printed only in the teacher's copy and the answer book. Write the approach, then the calculation one step per line, then the result.
- `hints`: optional comments or hints.
- `tags`: optional short labels such as the unit or the level.

Rules:

- Sub-questions go inside one `prompt` as a `(1)`, `(2)` list. Do not make a separate problem for each.
- Add a solution only when the source has one or the user asks for one. Do not invent answers for problems copied from a source.
- Problems are numbered automatically in order. Do not write "Problem 1" in the text.
- Check every calculation, case split and final answer again before sending.

## After writing

- After `create_material` or `add_to_material`, give the user the "Open in Sigma Studio" link from the result. There they can lay out the pages, add figures and graphs, and print.
- `add_to_material` adds at the end only. Say that the earlier version can be restored from the version history in Sigma Studio.
- If a tool refuses, tell the user the reason in the result and what they can do next. Do not retry a refusal unchanged.
