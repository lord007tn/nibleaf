These fictional clipboard samples retain the characteristic Google Docs internal
GUID wrapper, CSS marks, paragraph-wrapped lists and Notion block/checkbox
wrappers. They are representative regression fixtures, reconstructed from those
formats, not authenticated captures from a live Google Docs or Notion account.
No customer content or identifiers are included.

`google-docs.reconstructed.html` and `notion.reconstructed.html` describe the same three-level
bullet/numbered tree, including editor filler paragraphs and breaks.
Google Docs includes `aria-level`, `role="presentation"`, styled spans and
sibling child lists, rather than assuming every list is already inside its li.
`mixed-document.reconstructed.html` also covers headings, marks, links, code, tables, tasks and
Arabic text. Browser media uses synthetic paste events carrying these samples.

`jsx-openers-main.json` holds main's (14209455) results for the component opening tags
that `jsx-openers-match-main.test.ts` generates: the nodes each page loads as, its save, and
its save after the title or caption is edited, plus whether `@mdx-js/mdx` compiles the page.
The test checks the editor still gives main's results, except for the Frames #579 reads with
no backslash escapes, which the test sets out. Regenerate it only when attribute parsing
changes on purpose, by running the test's generator against that version's editor.

`non-frame-main.json` holds a digest of main's result (nodes, save, save after an attribute
edit) for each page without a Frame that `frame-main-differential.test.ts` generates: seeded
component openers and the serializer corpus's pages. It was made by running that test against
main's editor with `WRITE_NON_FRAME_MAIN=1`.

`non-frame-714-main.json` holds main's result (nodes, save, save after an attribute edit) for
the pages of that test with a value #714 reads differently or a character inserted into the
opener, where main saves the page with a loss; each record hashes to its digest in
`non-frame-main.json`. For the `{/"/}` value it also holds main's save of the same page with the
value a plain `"x"`, and for a component with a body of blocks, main's save of that body as a
page of its own. The test's #714 exception reads them. It was made by running that test
against main's `mdx-roundtrip.ts` with `WRITE_NON_FRAME_714_MAIN=1`.

`blank-line-attribute-main.json` holds a digest of main's result (nodes with their attributes,
save, save after an attribute edit) for each page that `attribute-blank-line-main-differential.test.ts`
generates: seeded openers for every registry component with no blank line inside any attribute
value, the serializer corpus, the generated opening tags above and the hard-wrapped pages. It was
made by running that test against main's `mdx-roundtrip.ts` with `WRITE_BLANK_LINE_MAIN=1` (#721).

`autosave-writes-main.json` holds how many writes main (5eae6bf7) sent for each seeded sequence
of edits, undos, flushes and landed writes in the #728 differential of
`routes/app/projects/$projectId/-editor-typing-latency.test.tsx`. The test checks the editor never
sends more (#735). It was made by running that test against main's `editor-save-queue.ts` with
`WRITE_AUTOSAVE_WRITES_MAIN=1`. Regenerate it only when the sequences change on purpose.

`autosave-review-main.json` holds main's (5eae6bf7) result for each seed of the #735 review
differential in the same test file: the writes sent, and whether the server ended with the final
draft. Those sequences add another client's copy arriving and the server storing a write
normalized. The test checks the editor never sends more writes, and stores the final draft
whenever main did. It was made against main's `editor-save-queue.ts` with
`WRITE_AUTOSAVE_REVIEW_MAIN=1`.

`autosave-adoption-main.json` holds main's (a804d679, whose editor, draft and save-queue sources
are a716947c's) result for each seed of the #757 differential in the same test file: the writes
sent, and the seed's outcome. Those sequences add another client's copy arriving and the server
storing a write normalized, against a server with the real one's checks (later stamps, a refused
stale `expectedUpdatedAt`). The outcomes are `stored` (the server holds the final draft),
`conflict` (the editor showed the conflict banner; a write refused after the editor unmounted is
not one), `untouched` and `lost`. The test checks every seed ends `stored` or `conflict`, and never
sends more writes than main except to store a final draft main lost.

`untouched` is a known divergence main has too, not counted as stored (#790): the author types,
another client's copy arrives while the draft is dirty, and the author undoes back to the loaded
text. The draft compares clean, so nothing is written and no conflict is raised, and the server
keeps the other client's copy. The test names the seeds that end this way (95756 and 246217, the
same on main) and allows that outcome for them only. The fixture was made against main's
`editor.tsx`, `editor-draft.ts` and `editor-save-queue.ts` with `WRITE_AUTOSAVE_ADOPTION_MAIN=1`.

`list-item-leads-main.json` and `list-item-lead-matrix-main.json` hold main's (3d23d292)
results for the list item lead tests (#604, #865). The first holds, for each serializer
corpus page, a hash of its nodes and saves (unedited and after the corpus edits) and how
those saves did on the fixed point, reload, text and source checks, with the characters a
reload lost and added. The text count includes the source displayed by opaque inline
nodes. Its 53 updated text records were measured against the same pinned editor and
all existing hashes and non-text checks were verified unchanged.
`list-item-leads-main.test.ts` checks every page against it and pins the named changes in
`list-item-leads.ts`. The second holds, for each page and edit of
`list-item-lead-matrix.test.ts`, the save's hash, checks and characters lost and added, and
the edit's target, caret, undo depth and draft change. `list-item-lead-emptied-main.json` holds,
for each page of `list-item-lead-emptied.test.ts` (a chain of list markers whose item's only
text is deleted), the save's fixed point and reload checks, the characters lost and added, and
whether the reload held a rule or code block. All three are recorded by
`list-item-leads-main.generate.mjs`, which runs the three tests against main's editor.

`developer-pages.ts` holds invented pages in the Markdown styles developers write by hand or
with Prettier, English and Arabic, with how many of each page's lines the serializer alone does
not write back. `source-splice.test.ts` edits every block of every page and checks that only that
block's lines change (`source-splice.ts`).
