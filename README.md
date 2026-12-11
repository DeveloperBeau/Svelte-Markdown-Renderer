# svelte-markdown-renderer

A dependency-free Vite plugin that compiles Markdown into Svelte 5 components.

Write blog posts in Markdown. Each `.md` file becomes a Svelte page component, and its frontmatter becomes data
you can list without loading the page. The Markdown is strict: anything the plugin does not support fails the
build with the file, line and column. Nothing is changed silently.

- No runtime dependencies. Svelte and Vite are peer dependencies.
- Map any element to a tag or your own component.
- Use Svelte components inside posts.
- Reshape the page with layout rules, such as wrapping each section in a `<section>`.
- Every link and image URL is checked against a list of allowed schemes.

## Contents

- [Install](#install)
- [Set up](#set-up)
- [Writing posts](#writing-posts)
- [Options](#options)
- [Elements](#elements)
- [Layout rules](#layout-rules)
- [Frontmatter](#frontmatter)
- [Errors](#errors)
- [API](#api)
- [Things to know](#things-to-know)
- [Security](#security)
- [Licence](#licence)

## Install

```sh
npm install --save-dev svelte-markdown-renderer
```

You need Node 22.12 or later, Svelte 5.60 or later and Vite 8.4 or later.

## Set up

### Vite

Add the plugin before the Svelte plugin, and tell the Svelte plugin to compile `.md` files too.

<!-- check: options name=basic -->
```ts
// vite.config.ts
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { svelteMarkdown } from 'svelte-markdown-renderer';

export default defineConfig({
	plugins: [svelteMarkdown({ include: 'src/posts/**/*.md' }), svelte({ extensions: ['.svelte', '.md'] })]
});
```

### SvelteKit

Add the plugin before `sveltekit()` in `vite.config.ts`, and add `.md` to `extensions` in `svelte.config.js`.

```js
// vite.config.ts
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import { svelteMarkdown } from 'svelte-markdown-renderer';

export default defineConfig({
	plugins: [svelteMarkdown({ include: 'src/posts/**/*.md' }), sveltekit()]
});
```

```js
// svelte.config.js
export default {
	extensions: ['.svelte', '.md']
};
```

With `.md` in `extensions`, every `.md` file imported without a query must match `include`. Any other one fails
with this error:

```text
Expected a .md file matched by include, but this one is not in include; add it to include, or import it with a query such as ?raw.
```

### TypeScript

Declare the module shape of `.md` files, for example in `src/markdown.d.ts`. `MarkdownModule` takes the type of
your metadata. Without a `frontmatter` validator, the metadata is `Record<string, string>`. The second
declaration types `?metadata` imports, such as `import { metadata } from './posts/hello.md?metadata'`, which
`*.md` does not match.

<!-- check: types name=markdown.d.ts -->
```ts
declare module '*.md' {
	import type { MarkdownModule } from 'svelte-markdown-renderer';

	const component: MarkdownModule['default'];
	export default component;
	export const metadata: MarkdownModule['metadata'];
}

declare module '*.md?metadata' {
	import type { MarkdownModule } from 'svelte-markdown-renderer';

	export const metadata: MarkdownModule['metadata'];
}
```

### Using posts

A post module has a default export (the page component) and a `metadata` export.

```svelte
<script lang="ts">
	import Post, { metadata } from './posts/hello.md';
</script>

<h1>{metadata.title}</h1>
<Post />
```

To list posts without loading their pages, import `?metadata`. It gives only the frontmatter. The body is never
parsed.

<!-- check: types name=posts.ts -->
```ts
import type { MarkdownModule } from 'svelte-markdown-renderer';

const pages = import.meta.glob<MarkdownModule['default']>('./posts/*.md', { import: 'default' });
const metadata = import.meta.glob<MarkdownModule['metadata']>('./posts/*.md', {
	query: '?metadata',
	import: 'metadata',
	eager: true
});
```

The query must be exactly `?metadata`, after a path that ends in `.md`. Do not enable Vite's
`experimental.importGlobRestoreExtension` for these globs.

## Writing posts

A post is optional frontmatter, then Markdown. This post:

<!-- check: html -->
````md
---
title: Hello
---
## Getting started

Some **bold** text, some *emphasis*, `code` and a [link](/about).

- One
- Two

> A quote.

```js
let x = 1;
```

---

![A cat](/cat.png)
````

renders as:

```html
<div><h2>Getting started</h2>
<p>Some <strong>bold</strong> text, some <em>emphasis</em>, <code>code</code> and a <a href="/about">link</a>.</p>
<ul><li>One</li><li>Two</li></ul>
<blockquote><p>A quote.</p></blockquote>
<pre><code>let x = 1;</code></pre>
<hr/>
<p><img src="/cat.png" alt="A cat"/></p></div>
```

### What is supported

- Headings with `#`, from `##` to `###` by default. Change the range with `headingLevels`.
- Paragraphs. Lines next to each other join into one paragraph.
- `**strong**` and `*emphasis*`. Underscores are always plain text.
- `` `code` `` spans, with any number of backticks.
- `[links](/url)` and `![images](/url.png)`. A link may hold an image.
- Flat lists: `- item`, or `1. item` numbered from 1 with no gaps. A list item may continue on lines indented
  under it.
- Block quotes with `> `. They hold paragraphs only.
- Fenced code blocks with ` ``` `, with at most one language word.
- Horizontal rules, written exactly `---` with a blank line before it.
- Svelte components, one `<script>` and one `<style>`. See [Components in posts](#components-in-posts).

Text is always text. `{`, `}` and `&` are shown as written, and never run as Svelte or HTML.

### What is not supported

These all fail with a clear message at the file, line and column. Nothing is dropped or changed silently.

- Raw HTML tags and HTML comments.
- Setext headings (`Title` over `===`) and a closing `#` run on a heading.
- Indented code. Use a ` ``` ` fence.
- Tabs at the start of a block.
- Tables, autolinks (`<https://...>`), reference links (`[text][ref]`) and link titles.
- Hard line breaks: two or more trailing spaces, or a trailing backslash.
- Nested lists, a blank line inside a list, and list markers other than `- ` and `1. `.
- Rules other than `---`, such as `***` or `___`.
- Anything but paragraphs inside a block quote.

For example, this post:

<!-- check: error -->
```md
## Prices

Two items cost 2 * 3 dollars.
```

fails with:

```text
3:18: Expected "*" to touch text: write "\*" for a literal asterisk.
```

### Escaping

A backslash before one of these characters gives the character itself: `\*`, `\_`, `` \` ``, `\[`, `\]`,
`\\`, `\<` and `\#`. A backslash before any other character stays as written.

You need an escape when the character would start syntax:

- `*` that does not touch text on one side, such as `2 * 3`.
- `<` before a letter or `/`, which would start an HTML tag or a component.
- `[` that does not start a link. A lone `]` is plain text, and `\]` works too.
- `` ` `` that is not part of a code span.
- `#` at the start of a line, which would start a heading.
- `\` at the end of a line, which would be a hard line break. Write `\\` there.

<!-- check: html -->
```md
\# Not a heading, and 2 \* 3 is \<b> \[six\].
```

```html
<div><p># Not a heading, and 2 * 3 is &lt;b> [six].</p></div>
```

### Components in posts

A post can use a Svelte component in two ways. Import it in the post's `<script>`, or list it in the
`components` option so every post can use it without an import.

<!-- check: compiles options=basic -->
```md
<script lang="ts">
	import Note from '$lib/Note.svelte';
	import { stars } from '$lib/data';
</script>

## Review

<Note kind="tip" count={3} rating={stars} open>
Read the **whole** thing.
</Note>

<style>
	:global(.note) {
		border: 1px solid;
	}
</style>
```

Rules for components:

- A component sits on its own lines, never inside a paragraph. Its name starts with a capital letter.
- It is self-closing (`<Note />`) or holds inline Markdown on the lines between its tags, with no blank lines.
- A prop is a string (`"..."` or `'...'`), a number, `true` or `false` in braces, a name imported in the
  `<script>` in braces, or bare (`open`), which means `true`.
- The `<script>` holds only `import` declarations. Its only allowed attribute is `lang="ts"`. Imports are
  relative (`./`, `../`), aliases (starting `$` or `#`) or packages. Node built-ins and dynamic `import()` are
  refused.
- Reserved names fail: an import named `metadata`, a prop named `children`, `__proto__`, `constructor` or
  `prototype`, and any import or component name starting `Smr__`.
- The `<style>` takes no attributes. Svelte scopes it to the post, as in any component.

## Options

`svelteMarkdown(options)` and `compileMarkdown(source, file, options)` take the same options. Only `include` is
required. Bad options throw a `MarkdownError` for the file `<options>` when the plugin is created.

| Option | Default | What it does |
| --- | --- | --- |
| `include` | (required) | The `.md` files to compile: a glob, a RegExp, a non-empty list of them, or a function given each absolute id. Globs resolve against the Vite root. |
| `exclude` | none | Files to leave out of `include`: a glob, a RegExp or a list of them. |
| `elements` | `DEFAULT_ELEMENTS` | Maps element kinds to tags or components. See [Elements](#elements). |
| `components` | `{}` | Components every post may use without an import: `{ Name: { from, export? } }`. |
| `layout` | `[]` | Rules that reshape the top-level blocks, in order. See [Layout rules](#layout-rules). |
| `frontmatter` | none | A validator that turns the frontmatter into your metadata. See [Frontmatter](#frontmatter). |
| `headingLevels` | `{ min: 2, max: 3 }` | The heading levels a post may use, each from 1 to 6. |
| `allowedSchemes` | `{ link: ['http', 'https', 'mailto'], image: ['http', 'https'] }` | The URL schemes links and images may use. Relative URLs are always allowed. |
| `urlProps` | `['href', 'src']` | The component props checked as URLs. |

Here is a fuller set of options:

<!-- check: options name=site -->
```ts
// vite.config.ts
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { leadParagraph, MarkdownError, svelteMarkdown, wrapSections } from 'svelte-markdown-renderer';

export default defineConfig({
	plugins: [
		svelteMarkdown({
			include: 'src/posts/**/*.md',
			exclude: 'src/posts/drafts/**',
			elements: { body: { tag: 'article' } },
			layout: [leadParagraph(), wrapSections({ level: 2 })],
			frontmatter: (fields, file) => {
				const title = fields.get('title');
				if (title === undefined) throw new MarkdownError(file, 1, 1, 'Expected a title.');
				return { title: title.value, tags: (fields.get('tags')?.value ?? '').split(', ') };
			},
			allowedSchemes: { link: ['https', 'mailto'] }
		}),
		svelte({ extensions: ['.svelte', '.md'] })
	]
});
```

With these options, this post:

<!-- check: html options=site -->
```md
---
title: Hello
tags: svelte, markdown
---
Welcome to the blog.

## First

Some text.

## Second

More text.
```

renders as:

```html
<article><p>Welcome to the blog.</p>
<section><h2>First</h2>
<p>Some text.</p></section>
<section><h2>Second</h2>
<p>More text.</p></section></article>
```

and its metadata is:

<!-- check: metadata options=site -->
```md
---
title: Hello
tags: svelte, markdown
---
Welcome to the blog.
```

```json
{ "title": "Hello", "tags": ["svelte", "markdown"] }
```

### URL checks

Every link `href` and image `src` must be relative or use an allowed scheme. `allowedSchemes` replaces the
default list for `link`, `image` or both. A kind you leave out keeps its default. The lists may not contain
`javascript`, `vbscript`, `data`, `file` or `blob`.

A URL that starts with `//` or holds a backslash anywhere is always refused, since browsers read both as
another host. Write `https://` in full.

<!-- check: error -->
```md
See [the docs](//example.com/docs).
```

```text
1:5: Expected a relative URL or one with the scheme http, https or mailto, with no "\" and not starting with "//", but found "//example.com/docs".
```

Component props named in `urlProps` are checked too. `src` is checked against the image schemes. Every other
prop in the list is checked against the link schemes. Only listed props are checked, so add any prop that your
components pass on to a link. `urlProps: []` turns off the checks on component props. Links and images written
in Markdown are always checked.

A checked prop must be a string, not an imported name, because a name can not be checked. `href` and `src` must
always be strings, even when `urlProps` leaves them out.

<!-- check: options name=urls -->
```ts
// vite.config.ts
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { svelteMarkdown } from 'svelte-markdown-renderer';

export default defineConfig({
	plugins: [
		svelteMarkdown({
			include: 'src/posts/**/*.md',
			components: { Button: { from: '$lib/Button.svelte' } },
			urlProps: ['href', 'src', 'to']
		}),
		svelte({ extensions: ['.svelte', '.md'] })
	]
});
```

<!-- check: error options=urls -->
```md
<Button to="javascript:alert(1)">Click</Button>
```

```text
1:12: Expected a relative URL or one with the scheme http, https or mailto, with no "\" and not starting with "//", but found "javascript:alert(1)".
```

## Elements

Each element kind renders as a plain HTML tag by default (`DEFAULT_ELEMENTS`), or as a tag or component you map
it to in `elements`.

| Kind | Default | Component props |
| --- | --- | --- |
| `body` | `div` | |
| `lead` | `p` | |
| `group` | `section` | `element` |
| `heading` | `h2` | `level` |
| `paragraph` | `p` | |
| `list` | `ul` | `ordered` |
| `listItem` | `li` | |
| `quote` | `blockquote` | |
| `codeBlock` | `pre` | `lang` |
| `rule` | `hr` | |
| `strong` | `strong` | |
| `em` | `em` | |
| `code` | `code` | |
| `link` | `a` | `href` |
| `image` | `img` | `src`, `alt` |

A component target is `{ from, export? }`. `from` is emitted as written, and the default export is used
unless `export` names another. Use an alias or package path for `from`: a relative path would resolve
against each post. A component gets the props above and its content as `children`. `rule` and `image` have no
content. A `codeBlock` component gets the code as its children, as text, and `lang` is `null` when the fence has
no language word.

A `{ tag }` target is handled per kind:

- `heading`, `list` and `group` ignore it. A heading always renders `h1` to `h6` from its level, a list `ul` or
  `ol`, and a group the element its layout rule chose.
- `body`, `lead`, `paragraph`, `quote` and `codeBlock` take their default tag or one of the group elements
  (`section`, `article`, `aside`, `div`, `header`, `footer`, `main`, `nav`, `figure`, `details`, `address`,
  `hgroup`, `search`). `figcaption` and `summary` are left out, since they need a `figure` or `details` parent.
  A `codeBlock` tag wraps a `<code>`: `<pre><code>` by default.
- Every other kind only takes its default tag.

<!-- check: options name=components -->
```ts
// vite.config.ts
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { svelteMarkdown } from 'svelte-markdown-renderer';

export default defineConfig({
	plugins: [
		svelteMarkdown({
			include: 'src/posts/**/*.md',
			elements: {
				heading: { from: '$lib/Heading.svelte' },
				codeBlock: { from: '$lib/ui', export: 'CodeBlock' }
			},
			components: { Note: { from: '$lib/Note.svelte' } }
		}),
		svelte({ extensions: ['.svelte', '.md'] })
	]
});
```

<!-- check: compiles options=components -->
````md
## Brewing notes

<Note>No import needed here.</Note>

```ts
const tea = steep('green', 3);
```
````

## Layout rules

A layout rule is a function from the list of top-level nodes to a new list. The rules run in order. Their
output is checked like a parsed post, so a rule can not add unsafe URLs, unknown components or bad names.

Two rules come with the package:

- `leadParagraph()` turns the first top-level paragraph into a `lead`.
- `wrapSections({ level, element?, breakOn? })` wraps each heading of `level`, and the nodes after it, in a
  `group` (`element`, by default `section`). A group ends at the next heading of the same level or a shallower
  one, or at a top-level component named in `breakOn`. With `level: 3`, the next `###` or `##` closes the
  section, and a deeper heading (when `headingLevels` allows one) stays inside it.

Write your own with the `LayoutRule` and `LayoutNode` types. A group may use only the group elements listed in
[Elements](#elements). Heading levels must stay inside `headingLevels`.

## Frontmatter

Frontmatter is a block of `key: value` lines between two `---` lines at the very top of the file.

- A key matches `[A-Za-z_][\w-]*` and appears once.
- The value is everything after the first `: `, trimmed. If the whole value is one quoted string, the quotes are
  removed and the inside is kept as written.
- Blank lines are skipped. There is no nesting and there are no lists.

Without a `frontmatter` validator, the metadata is an object of the raw strings. A post with no frontmatter gets
`{}`. The keys `__proto__`, `constructor` and `prototype` are refused.

A validator gets the fields and the file name, and returns your metadata. The fields are a `ReadonlyMap` from key
to `{ value, line }`, in source order, and empty when the post has no frontmatter. Throw a `MarkdownError` to
point at a line. Anything else it throws is reported at line 1, column 1, starting `frontmatter validator: `.

The metadata must be JSON-safe: plain objects, arrays, strings, finite numbers, booleans and `null`. A `Date`, a
`Map` or a class instance fails. Store a date as a string.

`splitFrontmatter(source, file)` is exported from `svelte-markdown-renderer/frontmatter` too. It returns the
fields, the body and the line the body starts on, so other tools can read posts the same way.

## Errors

Every problem is a `MarkdownError` with `file`, `line` and `column`, all 1-based. In Vite, the error message
starts with `file:line:column: ` and shows a code frame.

<!-- check: error -->
```md
---

Text.
```

```text
1:1: Expected a closing "---" line for the frontmatter.
```

## API

The package has three entry points.

`svelte-markdown-renderer`:

- `svelteMarkdown(options)`: the Vite plugin.
- `compileMarkdown(source, file, options)`: compiles one post to Svelte source.
- `metadataModule(source, file, options)`: the module `?metadata` serves, from the frontmatter alone.
- `parseMarkdown(body, file, firstLine, options?)`: the parsed tree of a post body.
- `applyLayout`, `leadParagraph`, `wrapSections`: layout rules.
- `splitFrontmatter(source, file)`: splits and reads the frontmatter.
- `validateOptions(options)`: throws on the first bad option.
- `isSafeUrl(url, allowed)`: the URL check.
- `DEFAULT_ELEMENTS` and `MarkdownError`.
- Types: `MarkdownOptions`, `MarkdownModule`, `FrontmatterFields`, `FrontmatterValidator`, `ElementKind`,
  `ElementTarget`, `LayoutNode`, `LayoutRule`, `LayoutLimits`, `MarkdownDocument`, `Block`, `Inline` and
  `ScriptImport`.

`svelte-markdown-renderer/compiler` has the same exports without `svelteMarkdown`, so it does not load Vite.

`svelte-markdown-renderer/frontmatter` has `splitFrontmatter`, `MarkdownError`, `FrontmatterFields` and
`FrontmatterValidator`.

## Things to know

- **A post that starts with `---`.** A first line of `---` always opens frontmatter. A post that starts with a
  horizontal rule and has no frontmatter fails with `Expected a closing "---" line for the frontmatter.` Start
  the post with text, or add frontmatter.
- **Styles and mapped elements.** A post's `<style>` with an element selector, such as `p { }`, for an element
  mapped to a component gets a Svelte `css_unused_selector` warning. The post has no `<p>` of its own to style.
  Use `:global(...)` or a class in the component instead.
- **Errors in a post's own Svelte code.** An error inside a post's `<script>`, or in a component's props, is
  reported by Svelte or TypeScript against the generated Svelte source, not the `.md` file. Version 0.1.0 has
  no line mapping back to the post.
- **`exclude` is not a secret.** In dev, Vite serves raw files under the root, `.md` files included, whatever
  `exclude` says. Keep drafts you do not want seen out of the project.
- **`server.fs.allow`.** Keep posts inside Vite's `server.fs.allow`. In dev and in Vitest, the plugin refuses
  `?metadata` for a file outside it. A build does not check it.
- **Symlinks.** With Vite's `resolve.preserveSymlinks: true`, `?metadata` for a post reached through a symlink
  is refused, since the plugin reads metadata only by a file's real path. Import posts by their real path, or
  leave `preserveSymlinks` off.
- **Quick saves in dev.** Two saves of the same file within about 50 ms may lose the second hot update, because
  Vite's file watcher throttles changes. Set `server.watch.awaitWriteFinish` if your editor saves in bursts.

## Security

Markdown files compile to Svelte source. Treat them as you treat `.svelte` files: as code you trust.

- Do not compile Markdown that users submit. A post can import any module and render any component.
- A post's `<style>` can affect the whole page through `:global(...)`.
- URL checks stop `javascript:` links and similar mistakes. They are not a sandbox for untrusted content.

## Licence

[MPL-2.0](./LICENSE)
