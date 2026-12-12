# Changelog

## Unreleased

- A `v*` tag now publishes straight to npm, with provenance, instead of staging for approval.

## 0.1.1

No changes to the package code.

- Releases are now published from CI with npm trusted publishing (OIDC) and provenance. CI stages each
  version, and it goes live once a maintainer approves it on npmjs.com.
- Mutation-test reports are now deleted when their pull request closes, including after a merge.

## 0.1.0

First release.

- `svelteMarkdown`, a Vite plugin that compiles `.md` files into Svelte 5 components and serves their frontmatter
  as `?metadata` modules.
- A strict Markdown parser: anything unsupported fails with the file, line and column.
- Element mapping to tags or components, Svelte components inside posts, and layout rules (`leadParagraph`,
  `wrapSections`).
- Frontmatter validators, with JSON-safe metadata.
- URL scheme checks for links, images and component props.
- `compileMarkdown`, `metadataModule` and `splitFrontmatter` for use outside Vite, through the
  `svelte-markdown-renderer/compiler` and `svelte-markdown-renderer/frontmatter` entry points.
