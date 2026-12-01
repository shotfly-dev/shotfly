# Recipes

Each recipe uses `scripts/shotfly.mjs`. Report `credits_charged` after each run; see [billing.md](billing.md) for costs.

## Images for a README or docs

Capture desktop and phone views straight into the project, as WebP to keep the repository small:

```bash
node scripts/shotfly.mjs https://example.com --format=webp --out=docs/images/home-desktop.webp
node scripts/shotfly.mjs https://example.com --device=iphone_15 --format=webp --out=docs/images/home-mobile.webp
```

Then reference the files from the Markdown with relative paths. For a crisp desktop image add `--device-scale-factor=2`. If the site has a chat widget or promo bar, hide it with `--hide-selectors`.

## Check a link preview

The metadata in every result is what link previews are built from:

```bash
node scripts/shotfly.mjs https://example.com/blog/post --format=webp
```

Check `metadata.title`, `metadata.description` and `metadata.image` (the Open Graph image). Missing fields are simply absent. Tell the user which ones are missing or look wrong, and whether `metadata.image` is an absolute URL.

## Compare devices or color schemes

```bash
node scripts/shotfly.mjs https://example.com --device=desktop --out=compare/desktop.png
node scripts/shotfly.mjs https://example.com --device=ipad --out=compare/ipad.png
node scripts/shotfly.mjs https://example.com --device=iphone_15 --out=compare/iphone.png
node scripts/shotfly.mjs https://example.com --dark-mode --out=compare/dark.png
```

Each capture is a separate request and costs credits on its own. Ask before capturing many pages × devices.

## Read a page as Markdown

```bash
node scripts/shotfly.mjs https://example.com/docs/page --markdown --format=webp
```

Read `markdown_file` for the text and `file` for the layout. This works on pages that need JavaScript to render, unlike a plain HTTP fetch.

## Archive a page

```bash
node scripts/shotfly.mjs https://example.com --full-page --fresh --out=archive/example-2026-12-01.png
node scripts/shotfly.mjs https://example.com --format=pdf --fresh --out=archive/example-2026-12-01.pdf
```

`--fresh` makes sure the capture is new rather than served from cache; it is the one case where it is worth the credit. Very long pages are cut at `full_page_max_height` (see [parameters.md](parameters.md)).

## Capture one element

```bash
node scripts/shotfly.mjs https://example.com --selector="#pricing" --out=pricing.png
```

`--selector` cannot be combined with `--full-page`.
