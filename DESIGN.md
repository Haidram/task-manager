---
version: beta
name: Task Manager — Dark Green
description: The design language for Task Manager. A calm, dark-first interface on a near-black green canvas, with one emerald brand colour for primary actions and an emerald accent for links, active states and dates. Large rounded cards with hairline borders, bold tightly-tracked headings in Geist, and priority shown through coloured checkbox rings. Light mode mirrors the same roles on a pale green-white canvas.

colors:
  # Each role has a light and a dark value. Dark is the default theme.
  surface:        { light: "#f3f7f5", dark: "#0a1210" }   # page background
  panel:          { light: "#ffffff", dark: "#0e1815" }   # sidebar, drawers
  elevated:       { light: "#ffffff", dark: "#122019" }   # cards, inputs, menus, dialogs
  hover:          { light: "#e9f1ed", dark: "#1a2a23" }   # hover fills, tracks, tags
  ink:            { light: "#11201a", dark: "#e6f0eb" }   # primary text
  secondary:      { light: "#4b5f56", dark: "#9db3a9" }   # body and secondary text
  mute:           { light: "#62766d", dark: "#7b9389" }   # metadata, placeholders
  divider:        { light: "#dbe7e1", dark: "#20332b" }   # 1px borders
  ring:           { light: "#0b7a4b", dark: "#4fd69b" }   # focus ring
  brand:          { light: "#0e8150", dark: "#0f8a57" }   # primary button fill (white text)
  brand-hover:    { light: "#0b6e44", dark: "#0c784b" }
  accent:         { light: "#0b7347", dark: "#5ee0a6" }   # links, active nav, dates, medium priority
  accent-soft:    { light: "#e1f4ea", dark: "#13291f" }   # active nav fill, chips
  danger:         { light: "#cc2338", dark: "#ff7180" }   # overdue, urgent, destructive
  danger-soft:    { light: "#ffeced", dark: "#34161b" }
  warning:        { light: "#a05700", dark: "#ffbb55" }   # high priority, due today, blocked
  warning-soft:   { light: "#fff2de", dark: "#2f2410" }
  info:           { light: "#1d68c6", dark: "#74b6ff" }   # in-progress stat
  info-soft:      { light: "#e7f0fd", dark: "#12233a" }
  violet:         { light: "#5b45d6", dark: "#b2a6ff" }   # avatar variety only
  category:       { blue: "#0070f3", violet: "#7928ca", teal: "#0a9e86", pink: "#eb367f", amber: "#f5a623", gray: "#8f8f8f" }

typography:
  family:
    sans: Geist Variable, Geist, Arial, sans-serif
    mono: Geist Mono Variable, Geist Mono, ui-monospace, SFMono-Regular, Menlo, monospace
  greeting:     { size: 36px, weight: 700, lineHeight: 1.15, letterSpacing: -0.035em }
  page-title:   { size: 30px, weight: 700, lineHeight: 1.2,  letterSpacing: -0.03em }
  card-title:   { size: 17px, weight: 700, lineHeight: 1.4,  letterSpacing: -0.02em }
  stat-value:   { size: 26px, weight: 700, lineHeight: 1,    letterSpacing: -0.03em, numeric: tabular }
  task-title:   { size: 15px, weight: 500, lineHeight: 1.4 }
  body:         { size: 14px, weight: 400, lineHeight: 20px }
  meta:         { size: 13px, weight: 500, lineHeight: 18px }
  eyebrow:      { size: 13px, weight: 500, color: mute }
  caption:      { size: 12px, weight: 400, lineHeight: 16px }
  task-id:      { family: mono, size: 11px, color: mute }

rounded:
  checkbox: 7px
  sm: 10px        # buttons, inputs, menu items (Tailwind rounded-sm)
  control: 14px   # search bar, top-bar buttons, task cards
  md: 16px        # cards (Tailwind rounded-md)
  lg: 20px        # large cards, stat tiles (Tailwind rounded-lg)
  full: 9999px    # avatars, badges, landing-page pills

spacing:
  base: 4px
  scale: [4, 8, 12, 16, 20, 24, 32, 40, 64, 96]
  card-padding: 20px
  page-gutter: { mobile: 16px, tablet: 24px, desktop: 40px }
  section-gap: 24px

elevation:
  flat: 1px divider border, no shadow
  float: "0 2px 4px rgb(0 0 0 / 0.06), 0 12px 32px -8px rgb(0 0 0 / 0.28)"

motion:
  duration: 120–200ms for hover and state, 300–500ms for progress bars
  easing: ease-out; pop-in uses cubic-bezier(0.2, 0.8, 0.2, 1)
  reduced-motion: all animation and transition durations collapse to ~0
---

## Overview

Task Manager is a focused, dark-first productivity app. The canvas is a near-black green (`surface` #0a1210) and cards rise one step to `elevated` (#122019), separated by a quiet 1px `divider`. There is one brand colour, emerald, used in two forms:

- **Brand** (#0f8a57): the solid fill of primary buttons (Add task, Plan My Day, Save) with white text.
- **Accent** (#5ee0a6 on dark): text and icons for links, the active nav item, dates and Medium priority, plus the soft `accent-soft` fill behind active items.

Everything else is neutral. Status colours (danger, warning, info) are reserved for meaning, such as overdue, high priority and in progress, and they always come with an icon or a text label.

Shapes are generous and soft: rounded cards (16–20px), rounded controls (10–14px) and rounded-square checkboxes. Headings are bold and tightly tracked. Body text stays at neutral spacing.

**Key characteristics**
- Dark green canvas, with cards one step lighter and 1px hairline borders. Depth comes from the surface step, not shadows.
- A single emerald brand colour for primary actions, and an emerald accent for links, active states and dates.
- Priority is shown by the **checkbox ring colour** (red urgent, amber high, green medium, grey low) *and* by a text badge.
- Stat tiles pair a large bold number with a soft-tinted icon square.
- Light mode keeps the same roles on a pale green-white canvas. Dark is the default.

## Colors

All colours are CSS custom properties in `src/styles/site-theme.css`, defined with `light-dark()` and exposed to Tailwind through `@theme inline` (for example `bg-elevated`, `text-accent`, `border-divider`). Never hard-code hex values in components. Use the role.

### Surfaces
| Role | Use |
| --- | --- |
| `surface` | Page background. |
| `panel` | Sidebar and mobile drawer. |
| `elevated` | Cards, inputs, menus, dialogs, Kanban cards. |
| `hover` | Hover fills, progress tracks, neutral tags, `Kbd`. |

### Text
`ink` → `secondary` → `mute`, from most to least emphasis. `ink` and `secondary` must meet WCAG AA (4.5:1) on `surface` and `panel` in both themes. This is enforced by `tests/unit/theme.test.mjs`.

### Brand and accent
- `brand` / `brand-hover`: primary button fills only. Always with white text.
- `accent`: link text, active nav text and icon, date metadata, Medium priority.
- `accent-soft`: active nav background, selected rows, parse-preview chips, empty-state icon circles.

### Status
| Role | Meaning |
| --- | --- |
| `danger` | Overdue dates, Urgent priority, destructive actions, error toasts. |
| `warning` | High priority, due today, Blocked tag. |
| `info` | In-progress stat. |
| `*-soft` | Matching tinted backgrounds for badges and icon squares. |

### Category colours
Six fixed dot colours (blue, violet, teal, pink, amber, gray), shown as small dots beside the category name, never on their own.

## Typography

**Geist Sans** for all UI, self-hosted via `@fontsource-variable/geist`. **Geist Mono** only for task IDs (`TM-12`) and code. Weights: 700 for page titles, greeting, card titles and stat numbers; 600 for buttons and nav emphasis; 500 for task titles and metadata; 400 for body.

- Large headings use negative tracking: -0.035em for the greeting, -0.03em for page titles, -0.02em for card titles.
- Numbers in stats, counts, dates and tables use `tabular-nums`.
- Headings use `text-wrap: balance`. Long titles truncate with an ellipsis.
- Copy uses curly quotes and `…`, and button labels are Title Case (for example "Move All to Today", "Save Changes").

## Layout

### App shell
- **Sidebar** (272px, collapsible to 76px with `[`): logo at the top, then the main nav (Home, Inbox, Calendar, Tasks, Insights) with count badges, then Categories with coloured dots and open-task counts. Trash, Settings and Collapse sit at the bottom. On screens below `lg` it becomes a labelled drawer behind a menu button.
- **Top bar** (80px, sticky, translucent `surface` with backdrop blur): a wide search button that opens the command palette (`Ctrl/⌘ K`), then the **Add task** brand button, the notifications bell and the round account avatar button.
- **Content**: max width 1320px, 40px side gutters on desktop, 24px gaps between cards.

### Pages
The page structure is defined by the product requirements and must not change because of a style update:
- **Home**: greeting and date, Plan My Day, inline quick add, four stat tiles (Due today, Overdue, In progress, Done this week), Today's plan, Upcoming deadlines, Overdue, Momentum.
- **Inbox**: source filters, item list with a detail pane, Convert to Task and Archive actions.
- **Calendar**: Day, Week and Month views with drag-and-drop, plus an Unscheduled panel.
- **Tasks**: List (with priority, due, category and assignee columns) and Kanban (To Do, In Progress, Done), with filters, sorting and bulk actions.
- **Insights**, **Settings**, **Profile**, **Trash**.

### Responsive
| Breakpoint | Behaviour |
| --- | --- |
| < 640px | Single column; filters two per row; Kanban columns scroll horizontally with snap; month calendar shows dots instead of chips. |
| 640–1023px | Two-column grids; sidebar becomes a drawer. |
| ≥ 1024px | Full sidebar; multi-column dashboard. |

Task rows use **container queries** (`@3xl`). They show columns when the row is wide and a compact stacked layout when it is narrow, such as inside dashboard cards.

## Elevation & Depth

| Level | Treatment | Use |
| --- | --- | --- |
| Flat | `elevated` fill + 1px `divider` | Cards, stat tiles, inputs, task rows. |
| Float | `--shadow-float` | Menus, popovers, dialogs, toasts, hovered Kanban cards. |

On hover, cards may tint their border with `accent/40–50%`. Don't stack shadows or use glows.

## Shapes

| Token | Value | Use |
| --- | --- | --- |
| checkbox | 7px | Task completion checkboxes (22px square, 2px ring). |
| `rounded-sm` | 10px | Buttons, inputs, selects, menu items, segmented controls. |
| control | 14px | Search bar, top-bar buttons, Kanban cards. |
| `rounded-md` | 16px | Cards. |
| `rounded-lg` | 20px | Stat tiles, large cards. |
| `rounded-full` | 9999px | Avatars, count badges, landing-page CTA pills. |

## Components

### Buttons
- **Primary**: `bg-brand text-white`, `hover:bg-brand-hover`. Height 40px (32px small). One primary action per area.
- **Secondary**: `bg-elevated` with a `divider` border and `ink` text; hover fills with `hover`.
- **Ghost**: transparent with `secondary` text; hover fills with `hover` and switches to `ink`.
- **Danger**: `bg-danger text-white`, only inside confirmations or for clearly destructive actions.
- **Icon button**: 40×40 (32 small), always with an `aria-label`.

### Task checkbox
A rounded square (7px radius, 22px) with a 2px ring in the priority colour: `danger` for Urgent, `warning` for High, `accent` for Medium, `mute` for Low. The ring is dashed for perpetual or blocked tasks. When done, it's filled with `brand` and shows a white check. It's exposed as `role="checkbox"` with a descriptive label.

### Task row (list)
Checkbox, title (15px/500) with the mono ID and flags (subtasks, repeat, perpetual, blocked) beneath it, then the Priority badge, Due, Category and Assignee columns and an actions menu. Due dates use `accent`, or `warning` for today and `danger` with an alert icon when overdue. Title, priority, due date, category and assignee are always visible.

### Kanban card
An `elevated` card (14px radius) with checkbox, title, actions menu, a subtask progress bar (`brand` on `hover`), priority and due, then category and assignee separated by a divider. Each column shows a heading, a count, an empty drop area, and a keyboard "Move to" action in the card menu.

### Badges
- **Priority**: soft tinted background, flag icon and text label (Urgent, High, Medium, Low).
- **Count**: round `hover` pill with `secondary` text and tabular numbers.

### Stat tile
An `elevated` tile (20px radius) with a 44px soft-tinted icon square (`*-soft` background, matching text colour), a 26px bold number and a `secondary` label. The whole tile links to the filtered task list.

### Cards
`elevated` fill, 1px `divider` border, 16px radius. The header has an optional `eyebrow`, a 17px bold title and an optional action link in `accent` (600 weight), separated from the body by a divider.

### Inputs
40px tall, 10px radius, `elevated` fill, `divider` border. On focus the border turns `ring` with a 3px soft ring. Invalid fields get a `danger` border, and the message appears inline below. Placeholders end with "…".

### Navigation item
44px tall, 12px radius, 15px text. The active item shows `accent-soft` background, `accent` text and `aria-current="page"`. Others are `secondary`, filling with `hover` on hover.

### Dialogs, menus, toasts
- **Dialogs** use native `<dialog>` (focus trap, Escape), return focus to the opener, and confirm unsaved changes before closing.
- **Menus** are anchored to their trigger, support arrow keys and close on Escape or an outside click.
- **Toasts** are announced in a polite live region and offer Undo where possible. Error toasts stay until dismissed.

### Empty, loading and error states
- **Empty states**: an icon in an `accent-soft` circle, a title, one sentence, and an optional action.
- **Loading**: skeletons match the final layout and stop animating under reduced motion.
- **Errors**: an error boundary offers Reload, and error toasts say what to do next.

## Do's and Don'ts

### Do
- Use the colour roles (`bg-elevated`, `text-accent`…), never raw hex values in components.
- Keep one brand-filled primary button per area. Use secondary or ghost for the rest.
- Pair every status colour with an icon or text label.
- Keep the page layouts and navigation defined by the product requirements when restyling.
- Give every interactive element a visible focus ring and an accessible name.
- Respect `prefers-reduced-motion`.

### Don't
- Don't fill large areas with the brand colour. It's for primary buttons and small highlights.
- Don't use pure black or pure white text on dark surfaces. Use `ink`.
- Don't add pages, nav items or features to match a visual reference. A reference changes style, not structure.
- Don't stack shadows or add glows. Depth is the surface step plus a hairline.
- Don't use colour alone to convey priority, status or category.

## Public pages

The landing, sign-in and 404 pages share the same tokens. The landing hero adds a soft emerald and teal mesh gradient behind the headline, and its calls to action are full pills (`rounded-full`) in `brand`. Inside the app, buttons use the 10–14px radii.

<!-- new-site:app-v2 -->
## Application screens

Use the Vercel direction above for public pages. For signed-in views, use the
following conventions when the component is present. They do not require
adding screens or features to the product.

| Role | Light | Dark |
| --- | --- | --- |
| Background | #ffffff | #0a0a0a |
| Panel | #fafafa | #171717 |
| Text | #171717 | #ededed |
| Secondary text | #525252 | #a3a3a3 |
| Divider | #e5e5e5 | #333333 |
| Focus ring | #005fcc | #70b7ff |

Use system color preference by default. An explicit theme on the root element
overrides it. Use 6px corners for app buttons (rounded-sm with this project's
theme). Reserve pill buttons for the public landing page. Keep labels visible,
give interactive controls a clear focus ring and respect reduced motion.

- Sidebar. Show the active route with a background and a text label. Collapse to a labelled drawer on small screens.
- Table row. Align numeric columns to the right. Keep row actions reachable by keyboard and provide an empty state.
- Kanban column. Include a heading, count and empty drop area. Provide a keyboard-accessible move action.
- Dialog. Give it a title, trap focus, support Escape and return focus to the opener.
- Toast. Announce updates in a live region. Keep errors visible until dismissed.
- Popover. Anchor it to its trigger and close on Escape or outside click.
- Badge. Pair the status color with readable text.
- Skeleton. Match the final content dimensions and disable animation for reduced motion.
