<div align="center">

**English** · [简体中文](README.md)

# HiNote

**A local-first Markdown notebook — minimal, fast, 100% local storage**

A lightweight desktop note app built with Tauri 2 + Vue 3, focused on the Markdown writing experience.
All notes are plain text files kept in your own folders — no cloud services, no database, no lock-in.

[![Version](https://img.shields.io/github/v/release/hicode0101/HiNote?label=version&color=blue)](https://github.com/hicode0101/HiNote/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2B%20%7C%20macOS%20%7C%20Linux-lightgrey)](https://github.com/hicode0101/HiNote)
[![Tauri](https://img.shields.io/badge/Tauri-2.0-FFC131?logo=tauri&logoColor=black)](https://v2.tauri.app/)
[![Vue](https://img.shields.io/badge/Vue-3.5-4FC08D?logo=vuedotjs&logoColor=white)](https://vuejs.org/)

<br />

<img src="docs/screenshots/HiNote-1.png" alt="HiNote split-screen editing: Markdown source on the left, live preview on the right" width="860" />

<sub><b>Split-screen editing</b> — source on the left, live preview on the right, synchronized scrolling</sub>

</div>

> ### ✨ Core feature: pasted images are saved to disk automatically
>
> While editing, **paste a screenshot directly with `Ctrl+V`** and HiNote immediately saves it as a real
> file on disk (by default in an `assets/` folder next to the current note; the folder name is configurable
> in Settings) and inserts a relative-path reference `![](assets/xxx.png)` at the cursor.
>
> From then on your notes stay **plain text + standalone image files**: no base64 bloat, Git can diff and
> version them normally, and migrating is as simple as copying the whole workspace folder — no lock-in,
> no cloud, not a single image lost.

---

## Contents

- [Features](#features)
- [Tech Stack](#tech-stack)
- [Quick Start](#quick-start)
- [Project Layout](#project-layout)
- [Keyboard Shortcuts](#keyboard-shortcuts)
- [FAQ](#faq)

## Features

### Classic-mode editor

- Markdown source editing based on CodeMirror 6, with syntax highlighting and line numbers; an Edit / Split / Preview switcher below the toolbar
- **Split-screen editing**: source editing on the left, live preview on the right, synchronized scrolling on both sides
- Markdown preview supports task lists, tables, code-block highlighting, and embedded HTML

### Smart file & encoding handling

- **Automatic encoding detection**: UTF-8 / UTF-8 BOM / UTF-16 LE/BE / GBK / GB18030 / ANSI detected automatically; the original encoding is preserved on save (based on `encoding_rs` + `chardetng`)
- **External-change detection**: when a file is modified on disk by another program, HiNote asks whether to reload it
- **Unsaved-changes protection**: a dot after the breadcrumb file name marks unsaved edits; a Save / Don't save prompt appears when switching or closing files
- **Auto-save toggle**: can be enabled in Settings (off by default)

### Workspace management

- File tree: create / rename / delete documents and folders, context menus, reveal in the system file manager
- **Full-text search**: type a keyword in the sidebar search box to match file / folder names and document contents at once (20+ text file types supported, with automatic UTF-8 / GBK / UTF-16 detection); results include matched-snippet previews; the search runs on backend threads with a time budget and result caps, so the UI never freezes
- The directory tree refreshes automatically on external file-system changes (Rust-side FS watcher)
- Recently opened workspaces are remembered
- Drag files from the file tree into the editor: images insert a `![](relative path)` reference, other files insert a link
- **Linked image deletion**: deleting an image reference (a full image tag) from a document prompts whether to also delete the physical image file on disk

### Links & images

- Relative-path links inside a note jump directly to other documents in the workspace
- Web links (`http(s)` / `mailto`) open in the system default browser
- **Paste screenshots straight to disk** (core feature): paste with `Ctrl+V` and the image is saved into the `assets` folder next to the note (folder name configurable in Settings), with a relative-path reference inserted
- Double-click an image in a document to open the gallery preview (batch browsing within the same folder)

### Search & editing enhancements

- **VS Code-style Ctrl+F search panel**: find & replace in Edit / Split mode; full-text find with highlighting in Preview and the preview side of Split (CSS Custom Highlight API), at the same top-centered position
- Syntax highlighting for 20+ languages: JS/TS, Python, Java, C#, C/C++, Go, Rust, SQL, PHP, YAML, Shell, Batch, INI/TOML, and more
- JSON / XML format & minify (shortcuts / context menu)
- PDF reading (separate read-only view)
- Context menus: undo / redo, cut / copy / paste, case conversion (UPPER / lower / Title Case), reload file; the native WebView2 menu is disabled — all menus use the app's own custom-drawn ones

### Vector diagrams (embedded drawio)

- **Create `*.dio` diagram files** from the sidebar / context menu / empty-state page; the content is standard drawio mxfile XML (plain text) — the official drawio app can open it directly, and Git can diff it
- **Full drawio editor**: embeds the official drawio webapp (v32.7.4, Apache-2.0) with the same menu bar / shape library / multi-page canvas / style panel as the official site, fully usable offline
- **Drag-and-drop editing**: the complete drawio interaction set — dragging shapes onto the canvas, connection snapping, zoom, multi-page management, and more
- **Export SVG / PNG**: one click in the editor toolbar, written to disk via the system save dialog
- Save / auto-save / external-change detection reuse the existing text pipeline; the UI language and dark/light theme follow the app settings

### Interface

- Custom frameless title bar, dark / light theme switching
- Chinese / English bilingual UI
- Status bar: line & column, character count, encoding, line ending

## Tech Stack

| Layer | Technology |
|-------|------------|
| Desktop framework | [Tauri 2](https://v2.tauri.app/) (Rust backend + system WebView) |
| Frontend | Vue 3.5 + TypeScript + Vite 7 |
| Editor | CodeMirror 6 |
| Preview rendering | markdown-it + highlight.js |
| Encoding detection | encoding_rs + chardetng (Rust) |
| File watching | notify (Rust FS watcher) |
| PDF | pdfjs-dist |
| Diagrams | Embedded official [drawio](https://github.com/jgraph/drawio) webapp (embed JSON protocol, modeled on the vscode-drawio architecture) |

## Quick Start

### Prerequisites

- **Node.js** ≥ 20.19 (LTS recommended)
- **Rust** ≥ 1.77 (install via `rustup`: <https://rustup.rs>)
- **Operating system**:
  - Windows 10+ — WebView2 runtime required (built into Win11; Tauri guides the installation when missing)
  - macOS — Xcode Command Line Tools
  - Linux — WebKitGTK 4.1 and GTK 3 development libraries

### Development

```bash
# 1. Clone the repository
git clone https://github.com/hicode0101/HiNote.git
cd HiNote

# 2. Install frontend dependencies
npm install

# 3. Fetch the diagram editor assets (~63 MB, not committed; see the note below)
node scripts/fetch-drawio.mjs

# 4. Start development mode (frontend HMR + incremental Rust builds)
npm run tauri dev
```

> On Windows you can also use the one-click `build.bat` in the repository root:
> `build.bat dev` (development) / `build.bat release` (release bundle) / `build.bat debug` (quick debug bundle) /
> `build.bat exe` (debug exe only) / `build.bat check` (type check + cargo check).

> **Diagram assets**: `public/drawio/` (the embedded official drawio webapp, ~63 MB) is not distributed with the
> repository. When missing, it is automatically downloaded from the official `draw.war` (~51 MB) on GitHub and
> trimmed — both `build.bat` and GitHub Actions (Release workflow, with cache) run this before building; you can
> also run `node scripts/fetch-drawio.mjs` manually (skipped automatically when the assets exist, `--force` re-downloads).
> The download goes through proxy `http://127.0.0.1:7891` by default; override it with the `DIO_PROXY` environment
> variable (e.g. `DIO_PROXY=socks5://127.0.0.1:7891`), or set `DIO_PROXY=` to connect directly.

### Build for release

```bash
npm run tauri build
# or the one-click script on Windows
build.bat release
```

> **Automated releases**: pushing a `v*` tag (e.g. `git tag v0.1.0 && git push origin v0.1.0`) triggers
> GitHub Actions (`.github/workflows/release.yml`) to automatically build Windows / Linux / macOS installers
> and publish a Release, including a portable Windows zip. The tag is the single source of truth for the version
> number and is synced into `Cargo.toml` / `package.json` before building (`Cargo.toml` is authoritative); the
> diagram drawio assets are fetched and cached during the build (see "Diagram assets" above).

Build outputs are located under `src-tauri/target/release/bundle/`:

| Folder | Contents |
|--------|----------|
| `msi/` | Windows installer (`.msi`) |
| `nsis/` | NSIS installer (`.exe`, when enabled) |
| `release/` | Portable single-file executable `HiNote.exe` |

On Linux / macOS, `npm run tauri build` produces the corresponding bundle folders (`deb/`, `appimage/`, `dmg/`, `macos/`).

> Make sure crates.io and npm are reachable before building (the first build downloads Rust dependencies); if the
> `public/drawio/` assets are missing, run `node scripts/fetch-drawio.mjs` first (see the "Diagram assets" note above).

### Basic usage

1. Launch HiNote and open (or create) a folder as your workspace — that folder is where all your notes live
2. Create a Markdown document in the file tree on the left, or drag existing `.md` files (or folders) in from the system file manager
3. Switch between Edit / Split / Preview below the toolbar
4. **Take a screenshot and paste it in directly with `Ctrl+V`** — the image is saved to the `assets/` folder next to the note and referenced automatically, with no manual steps
5. Create a diagram (sidebar / context menu / empty-state page): drag shapes in the embedded drawio editor and export SVG / PNG from the toolbar
6. All notes are ordinary files — open them with any editor, or put the workspace under Git for version control

## Project Layout

```
HiNote/
├── src/                        # Frontend (Vue 3 + TypeScript)
│   ├── components/             # UI components
│   │   ├── EditorClassic.vue   #   Classic-mode editor (CodeMirror 6)
│   │   ├── PreviewPane.vue     #   Markdown preview (markdown-it rendering)
│   │   ├── EditorSearch.vue    #   VS Code-style find & replace panel (classic editing)
│   │   ├── PreviewSearch.vue   #   Full-text find panel (preview, Highlight API)
│   │   ├── EditorHeader.vue    #   Breadcrumb navigation / close document
│   │   ├── FormatToolbar.vue   #   Markdown format toolbar (disabled in preview view)
│   │   ├── ViewTabs.vue        #   Edit / Split / Preview view switcher
│   │   ├── Sidebar.vue         #   Sidebar (search + file tree)
│   │   ├── TreeNodeItem.vue    #   File tree node (recursive, drag & drop)
│   │   ├── PdfViewer.vue       #   Read-only PDF viewer
│   │   ├── DrawioEditor.vue    #   Embedded drawio diagram editor (*.dio)
│   │   ├── ImagePreview.vue    #   Image gallery preview
│   │   ├── ContextMenu.vue     #   Unified context menu (editor / file tree)
│   │   ├── PromptDialog.vue    #   Dialogs (confirm / input, draggable title bar)
│   │   ├── SettingsDialog.vue  #   Settings
│   │   ├── AboutDialog.vue     #   About
│   │   ├── StatusBar.vue       #   Status bar
│   │   └── TitleBar.vue        #   Custom title bar
│   ├── stores/                 # Reactive state (Vue reactive singletons)
│   │   ├── editor.ts           #   Current document: content / encoding / dirty flag / save / external-change detection
│   │   ├── dio.ts              #   Diagram export state (DrawioEditor ↔ toolbar export button)
│   │   ├── workspace.ts        #   Workspace: file tree / open files / linked image deletion
│   │   ├── settings.ts         #   Persisted settings (theme / mode / auto-save…)
│   │   ├── ui.ts               #   Menu / dialog / toast toggles
│   │   ├── dialog.ts           #   Global confirm / prompt dialogs
│   │   └── imgpreview.ts       #   Image gallery state
│   ├── lib/                    # Utility layer decoupled from Vue components
│   │   ├── tauri.ts            #   Backend invoke wrapper (type-safe API)
│   │   ├── markdownActions.ts  #   Editor actions: formatting / clipboard / image-deletion detection
│   │   ├── imgSrc.ts           #   Image path relative ↔ absolute ↔ asset URL conversion
│   │   ├── languages.ts        #   File-type registry (20+ languages / icons / highlighting)
│   │   ├── hljsAuto.ts         #   Automatic code-block language detection & highlighting
│   │   ├── formatActions.ts    #   JSON / XML format & minify
│   │   ├── i18n.ts             #   Chinese / English UI strings
│   │   ├── theme.ts            #   Dark / light theme
│   │   ├── dropRef.ts          #   File tree → editor drag data protocol
│   │   └── ops.ts              #   Document / folder create, rename, delete
│   ├── styles/                 # Global styles (design tokens / theme variables)
│   ├── App.vue                 # Root component (layout / global events / shortcuts)
│   └── main.ts
│
├── src-tauri/                  # Backend (Rust)
│   ├── src/
│   │   ├── commands/           # Tauri command layer
│   │   │   ├── fs_cmds.rs      #   File read/write / directory tree / delete / rename (with workspace boundary checks)
│   │   │   ├── search_cmd.rs   #   Workspace full-text search (filenames + content, cancellable with limits)
│   │   │   ├── encoding.rs     #   Encoding detection & transcoding (ported from HiEditor FR-6)
│   │   │   ├── image_cmd.rs    #   Save pasted images to disk
│   │   │   ├── format_cmd.rs   #   (helper commands for frontend formatting)
│   │   │   └── system_cmds.rs  #   Open browser / app version / WebView2 menu suppression
│   │   ├── watcher.rs          #   FS watcher: workspace changes / external modification of open files
│   │   ├── recent.rs           #   Recent workspaces persistence
│   │   ├── config.rs           #   App configuration
│   │   └── lib.rs              #   Command registration / initialization
│   ├── tauri.conf.json         # Window / packaging configuration
│   └── Cargo.toml
│
├── public/
│   ├── locales/                # i18n strings (zh-CN / en-US)
│   └── drawio/                 # Embedded drawio editor webapp (generated by fetch-drawio.mjs, not committed)
│
├── scripts/                    # Build helper scripts
│   ├── gen-icon.mjs            #   App icon generation
│   └── fetch-drawio.mjs        #   Download & trim the official drawio webapp → public/drawio
│
└── package.json
```

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Ctrl+S` | Save the current document |
| `Ctrl+F` | Find / replace (Edit mode); full-text find (Preview) |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| `Ctrl+Shift+J` / `Ctrl+Alt+J` | Format / minify JSON |
| `Ctrl+Shift+L` / `Ctrl+Alt+L` | Format / minify XML |
| `Tab` / `Shift+Tab` | Indent / outdent |

## FAQ

**Q: Where is my note data stored? Will it be locked into some proprietary format?**
A: Everything is plain text files (`.md` / `.txt` / `.json` …) inside your workspace folder, and attachments such as images live in the `assets` folder next to the documents. There are no proprietary formats and no cloud dependencies — open them with any other tool at any time.

**Q: Will files in legacy encodings such as GBK show garbled text?**
A: No. HiNote detects the encoding automatically (UTF-8 / UTF-16 / GBK / GB18030 / ANSI), shows the current encoding in the status bar, and preserves the original encoding on save.

**Q: What if a file was modified by another program?**
A: HiNote watches the disk. When it detects that an open file was changed externally, it asks whether to reload, so other programs' changes are not overwritten.

**Q: Which operating systems are supported?**
A: Windows 10+, macOS, and Linux. Installers for all three platforms are built automatically by GitHub Actions on every release and published on the [Releases](https://github.com/hicode0101/HiNote/releases/latest) page.

**Q: A diagram (.dio) fails to open with "Failed to load the diagram editor"?**
A: The `public/drawio/` assets are missing (~63 MB, not distributed with the repository). Run
`node scripts/fetch-drawio.mjs` in the repository root and restart the app; the download goes through proxy
`http://127.0.0.1:7891` by default — override it with the `DIO_PROXY` environment variable, or set `DIO_PROXY=` to connect directly.

---

<div align="center">

Developed and maintained by [hicode0101](https://github.com/hicode0101) · Issues and PRs welcome

</div>
