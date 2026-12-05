Update the repository documentation to reflect recent code changes. Keep edits targeted, accurate, and concise. Do not rewrite unrelated sections.

Workflow:
1. Run `git status --short` (and `git diff` if needed) to inspect changes. Leave unrelated edits untouched.
2. Locate the repository's doc structure, navigation/index files, and any generated doc targets. Never edit generated documentation files directly.
3. Read the changed source files and the matching documentation before editing. Never infer behavior from filenames alone.
4. Update only what the code change affects:
   - Added, moved, renamed, or removed files: update file maps and directory trees.
   - Public types, interfaces, exports, hooks, stores, or flows: update API references, type definitions, and architecture/flow sections.
   - Commands, CLI flags, endpoints, tools, or IPC handlers: update command and integration tables.
   - Settings, environment variables, persistence, privacy, or dependencies: update feature docs and top-level setup/overview docs if cross-cutting.
5. If a change introduces a new documented area, create a new doc matching the existing structure and register it in the repo's index, sidebar, or manifest if required.
6. If the repository has a doc build, lint, or combine script, run it after editing source docs.

Style and constraints:
- Match the repository's existing tone: practical, contributor-focused, and specific. No marketing copy.
- Use Markdown tables for file maps, options, and command lists, and code blocks for key types or usage examples.
- Wrap file paths and symbols in backticks, and match the repo's target platform/shell conventions.
- Skip churn-prone private internals, secrets, local user data, and machine-specific paths.
- Do not modify application code, build output directories, or commit/push/open a PR unless explicitly asked.
- Verify that all documented paths, symbol names, and internal links match the source, then summarize which docs changed, whether generated docs were rebuilt, and what checks ran.