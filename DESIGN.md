# Design

What the code cannot say about this app's interface: why the palette and the motion are
shaped this way, what was rejected, and what breaks if it changes. The values themselves
live in `nsh.json` `"theme"`, `src/theme.ts` and `src/motion.ts`; a check holds the docs
to them (`make lint`), so nothing here repeats a number.

## Design thesis

Nexo is a window a person keeps open all day over work another machine is doing. It is
read more than it is operated, so the interface is quiet by default: chrome recedes to a
hairline and a muted label, and color is spent on meaning (an agent, a state, a diff)
rather than on decoration. Feedback is at the pointer and no slower than the app's `instant` tempo, because a
person who does this all day notices lag before they notice polish.

The palette and the components follow T3 Code's, and the layout follows macOS: the app
deliberately looks like a developer tool the person already reads, not like a new brand.
Where it departs from T3 Code, that is noted below.

## Establish the app's design system first

**Color.** `nsh.json` `"theme.cssVars"` holds every value, with the same role names in
both appearances, so a Tailwind class naming a role (`bg-message-surface`,
`text-secondary-label`) and nsh's own components follow the appearance with no code of
ours between them. `src/theme.ts` is the vocabulary the presenters read, one getter per
role; the getters rather than constants because a `token()` read resolves the theme of
the appearance *shown*, and a module-scope constant would freeze the palette the module
loaded with, which is the bug that made an app window stop following a dark-mode switch.

Presentation code has no color literals. The one exception the rule keeps is the mask:
a `mask-image` gradient's channels are coverage, so black there is a shape's ink and a
theme has no say in it; those uses say so where they are. `scripts/lint-architecture.py`
holds the rest: a literal may be declared once at a module's top level, and a component
may only read a role.

Two kinds of color are deliberately **not** palette roles, and live as named values in
the file that owns them:

- **Identity hues** — local machine versus remote, an agent's brand mark, a project's
  hashed color. They say *which thing*, not *what state*, and stay identical in both
  appearances. Settings navigation uses monochrome icons from the theme rather than
  per-section hues, so `src/projectIdentity.ts` and the agent marks own these values.
  In `nsh.json` a future theme could restyle an entity by accident; a role would also be
  wrong because `warning` and `success` describe how a thing is going, not which thing
  it is.
- **A channel, not a state** — the development and release badge colors. They say which
  package landed, so they are theme roles (a dark theme may want a brighter one) while
  `success`/`warning` would have implied the build is good or bad.

**The styled layer.** `nsh/base` supplies unstyled behavior; the app's styled controls are
in `src/ui/` (one file per control or family, with the settings family in
`src/ui/settings.tsx`). They are the app's, not the engine's, because the shapes are
T3 Code's (a rail entry, a segmented control that lifts the chosen segment onto a
card, a status pill with its test id on the word). A community library was rejected
for that reason: it would have meant restyling the app to look like the tool its
users already read.

**Motion.** `src/motion.ts` is the single set of tempos, curves and press scales, and it
is TypeScript rather than `nsh.json` because that file carries color and font only, and
a duration has to reach a `transitionDuration` or a `LayoutAnimation` as a number the app
decides. Before it, each presenter carried its own tuned number, and the same gesture ran
at four tempos across the window. The set is small on purpose: nothing in the app enters
unhurriedly or slides a label, so the guides' longer tempos and travel distances are
absent with a reason rather than defined and unused.

**Targets.** Desktop (AppKit on macOS, GTK on Linux, Win32) is the primary surface and
owns the sidebar, the composer and the details panel. Mobile devices are remotes that
list and drive machines over LAN or SSH without running an agent locally, and each mobile
platform keeps its own native design language rather than sharing one cross-platform skin:

- **iOS / iPadOS** follows Apple HIG (UIKit) in `src/mobile/ios/`: true UIKit system
  roles (`ios-*` in `nsh.json`, read through `iosTheme` in `src/theme.ts` — `#f2f2f7`
  over `#ffffff` borderless inset-grouped cards in light mode, pure `#000000` over
  `#1c1c1e` cards in dark mode, borderless system fills for search bars, segmented
  controls, and the rounded iOS composer), a single root native `NavStack` with large
  titles (`headerLargeTitle` on compact widths with the search pill as item 0 inside
  `<List>`), shadowless iOS 26 navigation bars, SF Symbols via `ios.headerLeftItems` /
  `ios.headerRightItems`, and interactive swipe-back for multi-step flows (Settings,
  Machines, SSH keys, Workspace changes, Project scripts, Message search), native
  `pageSheet` modals with detents and grabbers only for quick contextual pickers,
  restrained `Haptics`, 44pt+ touch targets across iOS controls, and an adaptive layout
  that switches at `840pt` between single-pane phone/narrow navigation and a collapsible
  iPad two-pane list-detail split (`SplitView` was evaluated and deferred because NSH's
  current `UISplitViewController` wrapper renders blank on iOS 27 Simulator and stacks
  both columns in headless `platform: "ios"` runs).
- **Android** follows Material Design 3 in `src/mobile/android/`: a tonal surface
  hierarchy (`m3-*` roles in `nsh.json`, read through `m3` in `src/theme.ts`, with a
  charcoal dark ground and tonal containers), native `NavStack` pages with predictive
  back for multi-step flows (Settings, Machines, SSH keys, Workspace changes, Project
  scripts, Message search), modal bottom sheets only for quick contextual pickers,
  Material ripple feedback, a FAB for creating threads, and an adaptive layout that
  switches between single-pane phone navigation and a collapsible list-detail split on
  tablets and unfolded foldables.

Web and TUI are not shipped targets; the native boundary lint keeps OS processes and
file access in `crates/nexo-core` (through `src/lib.rs`), and mobile shells read what
their platform is through `src/platform.ts` rather than assuming a desktop window.

**App icon.** The desktop artwork already contains a rounded black tile for macOS. iOS
and Android launchers mask the icon themselves, so both get the cat and robot on a
full-bleed black ground instead: iOS as an opaque square, Android as an adaptive icon
with the artwork inside the safe circle and a monochrome silhouette for themed
launchers. Reusing the desktop tile would be masked twice (and iOS would keep an opaque
white border around it); omitting the monochrome layer would leave themed launchers on
the colored icon.

## Motion inventory

Required by the Design Guides, written before the code and checked against the running
app after. The tool and the token, not the number; `reduceMotion()` behavior is its own
line. Where a screen's change has no motion, that is written with its reason.

### Transcript (a conversation's timeline)

| Change | Motion | Reduced motion |
| --- | --- | --- |
| Hover a process, think or group row | its text and glyph change color, `instant`, ease-out | instant |
| Expand or fold a process group, a think block, a compaction row | disclosure glyph rotates and cross-fades with the title, `instant`, ease-in-out | instant, both glyphs at rest |
| Open a think block's or a process chain's body | none of ours: its first frame is at its end, with no scroll through the lines | same |
| A turn's timestamp is revealed by the pointer | opacity, `instant`, ease-out | instant |
| A finished reply's actions (copy, rate, time) | opacity, `fast`, ease-out | instant |
| Reply arriving: streaming prose | none: no trailing caret at the end of the text — the working row and arriving prose already show the reply is in flight | same |
| Live work: the think sweep, a running tool label's shimmer | a band swept across muted text, its own period, linear, infinite | the loop is never started; the text reads at rest |
| Working spinner | NSH `createMotion` "spin", infinite | NSH's own: the arc still draws, the row says the state in words |
| A row's running state changes (running → done) | color only, `instant` | instant |
| A tool in a process chain returns a picture | none of ours: the box joins the chain's grid with the layout commit at the size the picture's header states, "Loading image…" inside it until the bytes arrive, then the picture replaces it in place | same |
| A program sub-call arrives under its running code card | none: the row is appended inside the open card with the layout commit, the way any tool row joins an open chain, so the card grows by the line it gained rather than animating a list | same |
| A subagent's step or nested tool call arrives under its subagent card | none: the step or tool row joins the open card with the layout commit while the header's latest activity and tabular duration update in place; elapsed timers never animate | same |
| Expand or fold a subagent card | disclosure glyph rotates and cross-fades with the bot icon, `instant`, ease-out; the card joins or leaves beneath the row with the layout commit | instant; glyphs and card settle at rest |
| Jump to a subagent card from the composer's subagent dock | the enclosing turn fold, process group and subagent card open in place and the list scrolls once to the row; none of ours, the list owns the scroll | same; the list jumps to the row |
| A retry, plan or goal notice arrives | none: the daemon-owned line joins the flow with the layout commit, read in place like a status, not animated in | same |
| A picture a reply's Markdown names arrives | none: the block takes no room until it is here, with the size its header states, then the picture is drawn at once, so the reply does not resize under the reader | same |
| Click a file link in Markdown | desktop opens the contextual `File` tab in the unified resizable right sidebar with the layout commit; mobile pushes the native `NavStack` preview page; if a line target was given, `Editor` jumps to that line with a static highlight and gutter mark | desktop panel joins at once; mobile follows system reduced motion; line highlight stays static |
| Toggle Markdown preview / source, copy path, or open externally in file preview | content and copy check icon swap in place; hover wash and press scale come from `IconButton` / `Button` (`instant`, soft settle) | instant |
| Hover a turn on the transcript minimap | the strip's scale and tone change, `instant`, ease-out, and its preview appears with the pointer | the strip changes at once; the preview appears at once |
| Jump to a turn from the transcript minimap | the list scrolls once to the turn's row; none of ours, the list owns the scroll | the list jumps to the row |
| A new message lands, the list scrolls | none of ours: the list keeps its distance from the end | same |
| A prompt is sent | the list jumps to its end at once; for plain-text prompts without attachments or block Markdown, the composer clears and the same words lift off from the input box on a critically damped spring (`createAnimatedValue`, no overshoot), swinging across ahead of the rise while the user bubble pill fades and expands around them; the real bubble stays transparent while reporting its frame (following scroll and keyboard dismissal) and takes over on landing, with timeouts so words never hang | `motionAllowed()` is false; no flight runs and the bubble appears at rest at once |
| A row is appended while the list is at its end | the list keeps its distance from the end; none of ours, and its estimate is a lower bound, so the newest row growing to its measured height does not pass the end and snap back | same |
| Switching to a thread while its fresh snapshot is read | the cached transcript is held back; a working spinner turns beside the label that says the state | NSH's own: the arc still draws, and the label says the state in words |
| A picture is enlarged (the lightbox) | NSH's `Dialog` fade; none of ours beyond it, and the picture arrives already at its frame — the size its box learned opens the fit, so there is no resize under the reader | same |
| Closing the lightbox | a press off the picture is the system's close (the backdrop's), the fade out; no motion of ours | same |
| Details panel opens or closes | `LayoutAnimation` for that commit, `base`, ease-in-out both ways | `duration()` gives 0; the panel jumps |
| A dialog opens (add project, palette) | none of ours today — NSH's `Dialog` owns the sheet | same |
| A diff line | color and a rule at its edge, set at once; no motion, a dense data cell read at a glance | same |

### Sidebar

| Change | Motion | Reduced motion |
| --- | --- | --- |
| Hover a thread row, a project shelf header | row wash, color only, `instant` | instant |
| A new-thread draft row appears or leaves | none: it appears when switching away from a draft with text and leaves when returning to it or clearing it, arriving and leaving with the layout commit rather than as an entrance | same |
| The current thread's row | one active surface, switched rather than slid; the row is already under the pointer | same |
| Sidebar collapses or expands | `LayoutAnimation` for that commit, `base`, ease-in-out | jumps |
| A shelf opens or folds (Pinned, Active, Working, Settled, Archived) | the rows arrive or leave with the layout commit; no per-row wave, a person opens a shelf to read, not to watch | same |
| A thread's status word changes | color and words; no motion, a value that ticks with runs | same |
| A thread's menu opens | none of ours — NSH's menu | same |

### Right sidebar (unified workspace panel)

Terminal, workspace changes, project scripts, and contextual Markdown file previews share
one resizable right sidebar per thread, with one persisted width and one top tab bar
aligned to the window's title bar.

| Change | Motion | Reduced motion |
| --- | --- | --- |
| Hover or press a chat-header panel toggle (`Thread details`, `Terminal`, `Workspace changes`) or the right sidebar's close button | hover wash color `instant`, ease-out; press scales by `SCALE.icon`, `instant`, soft settle | instant; no scale |
| Open or close the right sidebar | none: joins or leaves with the layout commit so an embedded PTY never receives intermediate resize frames | same |
| Drag the resize handle between the chat column and the right sidebar | follows the pointer 1:1 in the same frame natively in `ResizablePanelGroup`; handle indicator highlights on hover and drag | same (direct manipulation) |
| Switch tabs in the right sidebar (`Terminal`, `Changes`, `Scripts`, `File`) | `Tabs` native sliding pill indicator moves to the chosen tab (`spring_move`), tab foreground swaps in place, and the panel body swaps with the layout commit | indicator jumps to the chosen tab at once |
| Hover or press a right sidebar tab | hover wash color `instant`, ease-out; press scales by `SCALE.press`, `instant`, soft settle | instant; no scale |
| Contextual `File` tab appears or leaves when opening or closing a Markdown file link | none: joins or leaves the tab strip with the layout commit | same |

### Composer

On a phone, a prompt that becomes a submission attempt dismisses the software
keyboard. The shared dispatch path does this, so Return, the send button and the
alternate-send shortcut agree. A draft rejected before dispatch keeps the
keyboard for the edit, and desktop composers keep their focus. Android also
gives up the focused field as the app leaves the foreground when the keyboard
was already closed: its window would otherwise bring the soft keyboard back on
return, even after the person had dismissed it, so no field they put the
keyboard away for raises it again. A keyboard still up when the app leaves is
left to the system to restore. The Android shell does this for every field, so
the composer, message search and sheets agree.

The composer has one action control. Send, its steer and queue variants, a
submission's wait, and a live run's Stop are the same button in the same slot:
its glyph, fill and accessible name change while its size and the footer's right
edge stay put. The wait is the button's own spinner, not a separate progress row
that takes the line and hands it back; the word for it (the existing `Preparing…`,
`Starting agent…` or `Submitting…`) is the control's label and tooltip.

A phone or tablet keeps the composer at one pill-height row while nothing is
attached and the draft fits one line: the attach control at the left end, the
input between them, then the agent's logo in the action's own circle on the
model picker's background, and the action at the right end. The input is one
field in both layouts: it spans the row's width in the card and in the pill, and
only its height, its inset and the controls around it change. In the pill the
footer lies over the input's ends, the space between the controls belonging to
the input. The row does not morph while the input method is composing — a
phone's dictation arrives as composing text — so the switch to the card waits
for the composition to end, and the caret and keyboard stay where they were.
The model's name and thinking level are the logo's accessible name and tooltip
in that row. The compact field is one line high and the row centers it, because
NSH Android aligns multiline fields to their top even when asked to center;
Android's compact agent-logo option carries right padding so the circle keeps a
clear gutter from the action rather than sharing its edge.

A draft's model picker offers thinking levels for the route in view: its chosen
model when that row is listed, otherwise the first route shown. Choosing a level
for a route that is not yet the draft's model also chooses that route, because
the levels belong to the route and the first prompt inherits both.

When the thread has a todo list, Harness's todo dock sits above the composer:
a checklist lead, the title, a progress line counting completed, in-progress and
pending items, and a disclosure chevron. It starts collapsed so a long plan
costs one line until opened; the expanded list scrolls inside a capped height and
each item carries a status dot and one line that ellipsizes rather than wrapping.
The dock is hidden while the list is empty. The list is thread state, not a
transcript row, so task changes never push the conversation around; the header
is the only disclosure, with no pointer-hover expansion.

When the thread has running subagents, a compact subagent capsule sits above
the todo dock and composer (following Alma's subagent pill): a spinning
indicator (or bot icon at rest), count and latest activity line, and a
disclosure chevron. Pressing it opens a bounded scrollable panel listing every
running subagent
(plus any recently finished ones while the panel remains open), where each row
can expand inline to inspect its prompt, nested tool calls and steps or jump to
the card in the transcript. The capsule hides while no subagents are running
and the panel is closed, so idle threads stay quiet.

| Change | Motion | Reduced motion |
| --- | --- | --- |
| The subagent capsule appears or leaves when running subagents start or finish | none: the capsule joins or leaves the composer stack with the layout commit | same |
| Hover or press the subagent capsule or a row in its panel | hover wash color `instant`, ease-out; press scales by `SCALE.press`, `instant`, soft settle (on Android, native Material ripple) | instant |
| Expand or fold the subagent dock panel or an inline subagent entry | its disclosure chevron rotates, `instant`, ease-in-out; the list or nested detail joins with the layout commit | instant; chevron and panel settle at rest |
| The todo dock appears or leaves when the thread's list becomes non-empty or empty | none: the panel joins or leaves the composer stack with the layout commit | same |
| Expand or fold the todo dock | its disclosure glyph rotates, `instant`, ease-in-out; the task list joins beneath the header with the layout commit | instant; the glyph rests and the list appears at rest |
| A phone sends a prompt | the system keyboard dismisses through `Keyboard.dismiss()` | the system's own dismissal |
| The action control changes state (ready, steer, queue, stop, waiting) | fill and glyph swap, `instant`, a soft settle; the control keeps its slot and size, so neither the footer nor its neighbors move | instant; each glyph or spinner rests at its final frame |
| A prompt becomes a submission attempt | the same control turns into its disabled spinner in place; no separate progress row appears or leaves, and the input keeps the rest of the card | the spinner still draws, and its label still names the wait |
| Hover the action control | wash deepens and it grows past its size, `instant`, a soft settle; it does not move its neighbors | same |
| The action control's press | none today: it changes glyph and fill with the draft's state, and the hover growth already answers the pointer | same |
| An attachment chip's remove button is revealed by the pointer | opacity, `instant` | instant |
| The model picker's trigger | color only, `instant` | instant |
| The model picker, the project filter and the preset popover close | the surface fades and settles by the press scale, `instant`, ease-out; the overlay stops taking input as it leaves | `duration()` gives 0; the overlay is gone at once |
| Hover a model row | the model's full info card fades and settles by the press scale, `instant`, ease-out | `duration()` gives 0; the card appears and disappears at once |
| Hover a control with a tooltip | the tooltip bubble fades and settles by the press scale, `instant`, ease-out (instant inside NSH's grace period) | `duration()` gives 0; the bubble appears and disappears at once |
| The background-tasks control appears, and its panel opens or closes | none when the control appears; the panel fades and settles by the press scale, `instant`, ease-out | `duration()` gives 0; the panel appears and disappears at once |
| The composer's statistics appear centred under the card once the active thread has a reading: on the context strip's own line between the workspace and the permissions wherever the strip holds all three (a desktop, a tablet, a landscape phone), and on a portrait phone, whose strip is too narrow for them beside those two, on a centred line of their own between the card and the strip. They are absent while the thread has none | none: it is a reading that follows the thread's state, so it arrives with the layout commit rather than as an entrance | same |
| The composer's one pill row grows into the card when the draft wraps to a second line, and shrinks back to the row when it fits one again | `card.animateLayout` with `fast` and `settle` bezier, plus `border-radius` transition on the card; the row and the card are the same views so the input never remounts and the caret stays; waits for IME composition to end before switching | `duration()` gives 0; the card switches at once with no animation |
| The composer's caret moves on a desktop: a predicted keystroke or a line change snaps, a caret key leaves a trail, a click glides and trails | the bar is laid where the caret now is; a click's 120ms glide and a 180ms trail (up to 96pt, one per 32ms, anchored at the caret's end) run on `createAnimatedValue` with the `settle` bezier; the trail fades out as it shrinks, so the caret itself is the state that stays | `duration()` gives 0; the caret jumps and no trail is drawn |
| The composer's caret rests after a move | it blinks on its own 1.2s cycle (solid, down to `CARET_BLINK_LOW`, back) and rests solid 8s after the last move; under reduced motion the loop never starts and it is solid | solid, always visible |
| The composer's caret is hidden while the input is unfocused or the draft has a selection | none: it is simply not drawn, as the system caret is not | same |
| The rate reading hands off from a turn's estimate to the agent's reported sum | none: the words change in the same slot, which keeps its place and does not empty the slot between turns or tool steps | same |
| A draft image arrives or leaves | none of ours | same |
| A question in an `ask` card is answered | the next question replaces it in place and the header's count says where the person is; no slide or fade, the card stays under the pointer | same |

### Notifications (toasts)

Window-level failures live in one toast stack over the shell: a command or stream
failure, a startup failure with its two next steps, and an invalid draft. Desktop
shows a card in the bottom-right corner and swipes right; a phone or tablet shows a
capsule across the width above the composer and swipes down. Inline field and
panel errors stay where the control that caused them is.

| Change | Motion | Reduced motion |
| --- | --- | --- |
| A notification arrives | the card rises 8pt and fades in, `fast`, ease-out; the stack takes it as newest with its own spring reflow sized by `base` | `duration()` gives 0; it appears in its final place |
| A toast's text or action changes in place | none: its words change, its slot and phase stay | same |
| The pointer or a finger holds the stack | the layers expand by NSH's stack motion and their timeouts pause | the layers open at once; timeouts still pause |
| A toast leaves by timeout, Escape, its close button or a swipe | it fades and narrows to 95% in place, `fast`, ease-out; a swipe follows the finger until release | it is gone at once |

### Settings window

A control whose daemon call has a precondition does not offer the press and then refuse it:
relay access needs a server address, so the switch stays off and the row carries the line
saying to enter one until an address is typed or saved. Flipping the switch with an address
typed saves and dials in the same request, so filling the field and turning the tunnel on is
one act rather than a trip to the save button first. What the daemon refuses still arrives in
the error line, as the sentence it sent rather than the HTTP status and JSON around it.

Relay access follows Alma's Remote Access page where the two overlap. The pairing link is
drawn as a QR code, so a phone scans the screen rather than typing the connect code; the
picture is black on white by the encoder, because a scanner reads the code's ink and not the
theme, and it carries its own quiet zone so no presenter paints a light card under it. The
registration key is optional and says so: a typed key travels with the address it was typed
beside, and a saved key can be removed.

| Change | Motion | Reduced motion |
| --- | --- | --- |
| Window open / close | native OS window animation | system setting |
| Sidebar nav hover and selection | background and text color, `instant`, ease-out (no horizontal shift) | instant |
| Select trigger hover and press | background and border color `instant`, ease-out; press scales by `SCALE.press`, `instant`, soft settle | instant |
| Select popup open and close | opacity fade, `0.97` scale and 3pt slide from trigger, `instant`, ease-out | instant, appears and leaves at rest |
| Select option highlight | background color, `instant`, ease-out | instant |
| Switch toggle | NSH `Switch` track color and knob transform | instant |
| Agent row hover, expand or collapse | row wash `instant` ease-out; disclosure chevron rotates `90deg` `instant` ease-in-out while the indented binary-path drawer joins or leaves with the layout commit | instant; chevron and drawer settle at rest |
| Button hover and press | wash color `instant`; press scales by `SCALE.press`, `instant`, soft settle (hover does not grow the button) | instant |
| Text field focus | border and focus ring, `instant`, ease-out | instant |
| Relay access: the hint that asks for a server address appears or leaves as the address is typed, saved or imported | none: the line joins the enable row with the layout commit, so the row grows by the line it gained | same |
| Relay access: the pairing QR picture appears when the tunnel has a link, and leaves when the code is rotated or the tunnel closes | none: the picture joins the row with the layout commit at full contrast (`fadeDuration` 0), because a code fading in cannot be scanned while it arrives | same |

### The phone & tablet

Mobile is a native presenter on each platform: iOS / iPadOS (`src/mobile/ios/`) uses
UIKit's navigation stack, large titles, SF Symbol bar items, grouped inset lists, and
native `pageSheet` modals, while Android (`src/mobile/android/`) uses Material 3 with
NSH's navigation stack, predictive back, and modal bottom sheets. Both platforms push
multi-step flows (threads, settings, machines, SSH keys, workspace changes, project
scripts, message search) onto the native `NavStack`, reserve modal sheets for quick
contextual pickers, and adapt between single-pane navigation and a collapsible two-pane
list-detail split on wide tablet widths. The app adds no custom navigation transitions
on either platform — a motion of ours inside a system transition reads as a hitch, and
the device's own navigation already carries the motion.

| Change | Motion | Reduced motion |
| --- | --- | --- |
| Open or close a modal sheet (model picker, new thread, thread details, project filter, background tasks) | iOS: native UIKit `pageSheet`; Android: NSH bottom sheet slides from the edge while the scrim fades | both appear and disappear at rest; no slide or fade |
| The Android model picker opens on the selected model and agent chip | the list and chip row jump to them with no scroll animation, so they arrive already at rest with the sheet | same |
| Drag a sheet's grabber between detents | NSH `Sheet` / UIKit sheet follows the finger and settles to the nearest detent | the sheet jumps to the chosen detent |
| Open a thread, draft, settings, machines, SSH keys, changes, scripts, file preview or search page, or go back | iOS: native UIKit push/pop and swipe back; Android: native stack push/pop and predictive back | both settle at once |
| iPad / Android tablet: collapse or expand the left thread list pane | `LayoutAnimation` for that commit, `base`, ease-in-out | `duration()` gives 0; the pane jumps |
| Back inside a multi-page contextual modal sheet (model picker, new thread) | the body swaps back to the previous page in place, with no transition | same |
| Fold or unfold Pinned, In progress, Working, Settled or Archived rows under their section headers | rows arrive or leave with the layout commit; no per-row wave | same |
| Long-press a thread row for its context menu | iOS: native `UIContextMenuInteraction`; Android: native popup menu with template icons | system reduced motion |
| Press a list row, chip, top-bar action or button | iOS: opacity dim on press (plus restrained `Haptics.selection()` on segment, picker, or filter changes); Android: native Material ripple (`android.ripple`) | system reduced motion |
| Open or close a Settings picker (theme, text size, language, Android update channel) | NSH `Select` bottom sheet slides from the bottom edge while the scrim fades; choosing an option dismisses the sheet and updates the trailing value in place | appears and leaves at rest; no slide or fade |
| Android Settings update state, download progress or install button changes | none: the status text and action button swap in place | same |

#### Machines & LAN pairing

| Change | Motion | Reduced motion |
| --- | --- | --- |
| Nearby host list updates after mDNS scan | none: rows appear and status text switches from `Scanning…` to the result | same |
| Open a discovered host, manual LAN pair, SSH machine editor or SSH keys | iOS: native `NavStack` push with swipe back; Android: native `NavStack` push with predictive back | settles at once |
| Press a host row, scan action or pair button | iOS: opacity dim on press; Android: native Material ripple | system reduced motion |
| Open the pairing QR scanner; a code returns to the form | system camera preview; iOS: native `NavStack` push and back; Android: native push with predictive back; the form fields change in place | settles at once |
| Desktop Settings → Environments LAN switch & pairing code | `Switch` track/thumb uses existing theme transition; pairing code and paired device rows appear in place | instant |

## Usage dialog

The Usage dialog is one page across the window's live environments. Its header
owns the one period every number and chart reads. The activity calendar is the
exception and says so in its header: it keeps a fixed 26-week window so it reads as
a rhythm rather than becoming a one-column ribbon under the 7-day period. The
overview says how much first, then threads, active days, reported updates and the
cache-hit rate. The token mix is a donut because its four parts are a whole; the
calendar is a heatmap because usage is a rhythm over days; the trend is stacked
bars because agents are both a total and their composition; ranked share bars
give models and projects a readable magnitude where a slice or tile would hide
the small entries. All of these are NSH Plot marks (or one share bar for the
ranked lists) and take the `chart-*` roles and `chart-empty`, never a semantic
status colour. Hover and the plot's own arrow-key hover use the same tooltips.

The ledger keeps token counts only. A dollar figure would need a price source
this product does not own; estimating one here would put a number on screen that
the code cannot defend. The records start with this build: a thread that has
already spent before the upgrade is not backfilled, because the daemon's old
meter has no timestamps, and placing that total on an invented day would be
worse than saying in the dialog's footnote that history begins here. An agent
that reports context but not tokens (agy) contributes no token rows; absence is
not zero.

On a phone the same dialog opens from Settings → Usage as a full-screen surface
with touch-sized period segments and icon buttons; its cards stack, the trend runs
full width, and the fixed-width calendar is the one region that scrolls sideways.

### Usage dialog (motion inventory)

| Change | Motion | Reduced motion |
| --- | --- | --- |
| Open or close the Usage dialog | none of ours — NSH's `Dialog` is `animation="none"`; the page appears and leaves at rest | same |
| Change the period: the charts take new values | the plots' `update` step, `fast`, ease-out; labels and numbers swap in place at once | `duration()` gives 0; every mark is at its new value at once |
| Read the window for the first time | the loading arc is NSH's `createMotion` spin, the same as the composer's Working spinner; its words say the state | the arc still draws, the words name the wait |
| Hover or arrow between days, trend rows or pie slices | NSH Plot's hover fade, `instant`, ease-out; a pie slice lifts and the other slices dim by the app's hover share; the tooltip fades with it | the plot settles at once; the same slice, lift and tooltip are the state at rest |
| Refresh while a report is on screen | the refresh control is disabled and the old report stays in the same places; new values then use the chart `update` step | old report stays; new values appear at once |
| Focus a plot with Tab | NSH Plot's own focus ring, `instant`, ease-out | the ring appears at once |
| Hover a period segment, Refresh or Close | the existing `SegmentedControl` / `IconButton` answer: wash, `instant`, ease-out; a press uses `SCALE` | instant |
| Loading becomes empty or unavailable | the state swaps under the same header with no entrance wave | the same state appears at once |

### What is deliberately not animated

Token counts, working durations, model prices and any value that updates many times a
second: animating them reads as flicker. A row's hover wash never grows a row or moves a
neighbor. Cards do not lift. Nothing in the app slides as ambient decoration, and nothing
plays on data arrival alone.

## Motion policy

`duration(ms)` returns 0 under `reduceMotion()`, so a transition or layout animation
settles at once without each call site remembering; `loops()` says whether a continuous
loop should be started at all. NSH covers the rest, and the split is deliberate: a
`createMotion` entrance or exit already settles itself under reduced motion, while a
driver the app started with `keyframes` or an animated value plays as written — so the
continuous loops in the app (the think sweep, the label shimmer) are guarded here
instead. A new continuous effect must be guarded the same way, and its state must remain
understandable at rest: in both cases the words already say what is live.

Reduced motion is read through these helpers rather than `reduceMotion()` in a
presenter, because a rule a call site can forget is a rule that will be forgotten, and a
test of one helper covers every screen.

## Interface language

Copy follows the same restraint: a label names the thing (`Working`, `Settled`,
`Archived`), a status says what is happening in words rather than by color alone, and a
failure names what to do. Every string is in `locales/` with the app's three locales;
nothing the person reads is written in a presenter.

## Finishing checklist

Before a UI change is called done, on screenshots of the affected states in light and
dark:

- **Color** — no literal in a component; each role names a state or a surface, and the
  identity hues stayed out of the theme.
- **Radius, typography, spacing** — the app's own scale; a new control reuses a neighbor's
  rather than picking a number.
- **Hover, pressed, disabled, selected** — each answers the pointer in layers, and press
  feedback is the app's.
- **Motion** — every line of the affected screen's inventory verified in the running app,
  plus its reduced-motion line with `reducedMotion` set.
- **Both appearances and both targets that ship** — desktop and the phone.

What is not yet true, stated plainly: the add-project dialog and the palette open
without an entrance of ours (NSH's `Dialog` gives the sheet, and no popup grows from
its trigger), the sidebar's selection switches rather than slides, and the transcript
has no list entrance wave. Each is a gap against the guides' motion patterns, not a
decision against them; the inventory above says which is which, so the next pass has a
list to close.
