# svelte-markdown-renderer

A dependency-free Vite plugin that compiles Markdown into Svelte 5 components.

## Elements

Each element kind renders as a plain HTML tag by default, or as a component you map it to. A component target
is `{ component, from, export? }`: `from` is emitted as written, and the default export is used unless `export`
names another. Components receive these props, plus their content as `children`:

| Kind | Props |
| --- | --- |
| `heading` | `level` |
| `list` | `ordered` |
| `codeBlock` | `lang` |
| `link` | `href` |
| `image` | `src`, `alt` |
| `group` | `element` |

A `{ tag }` target is handled per kind:

- `heading`, `list` and `group` ignore it. A heading always renders `h1` to `h6` from its level, a list `ul` or
  `ol`, and a group the element its layout rule chose.
- `body`, `lead`, `paragraph`, `quote` and `codeBlock` take their default tag or one of the group elements
  (`section`, `article`, `aside`, `div`, `header`, `footer`, `main`, `nav`, `figure`, `details`, `address`,
  `hgroup`, `search`). `figcaption` and `summary` are left out, since they need a `figure` or `details` parent.
  A `codeBlock` tag wraps a `<code>`: `<pre><code>` by default.
- Every other kind only takes its default tag.

