use nsh_base::{
    Terminal, TerminalApi, TerminalCursor, TerminalEmulator, TerminalEmulatorEvent,
    TerminalEmulatorFactory, TerminalEvent, TerminalLine, TerminalModes, TerminalSize, VtEmulator,
    terminal,
};
use nsh_core::prelude::*;
use std::{cell::Cell, rc::Rc};

#[derive(Clone, Copy, PartialEq, Props)]
pub struct TerminalScreenProps {
    /// The label of the terminal for assistive technology.
    pub accessibility_label: Prop<Option<SharedString>>,
}

#[derive(Debug, Clone, PartialEq, Event)]
pub enum TerminalScreenEvent {
    /// Input and replies destined for a live PTY.
    #[args(data)]
    Data(SharedString),
    /// The viewport measured a new size in cells.
    #[args(cols, rows)]
    Resize(u32, u32),
    /// The native input gained or lost keyboard focus.
    #[args(focused)]
    FocusChange(bool),
}

#[derive(Clone, Default)]
struct Playback {
    frame: Rc<Cell<Option<TerminalSize>>>,
    quiet: Rc<Cell<bool>>,
    reset: Rc<Cell<bool>>,
}

pub struct TerminalScreenApi {
    screen: ComponentRef<Terminal>,
    playback: Playback,
}

#[methods]
impl TerminalScreenApi {
    /// Feeds output recorded at the given PTY dimensions.
    pub fn write_frame(&self, data: String, cols: u16, rows: u16, replay: bool) {
        if let Some(api) = self.screen.api::<TerminalApi>() {
            let size = TerminalSize::new(cols.clamp(1, 512), rows.clamp(1, 512));
            self.playback.frame.set(Some(size));
            self.playback.quiet.set(replay);
            api.write(data);
        }
    }

    /// Clears the emulator and any partially parsed escape sequence.
    pub fn reset(&self) {
        if let Some(api) = self.screen.api::<TerminalApi>() {
            self.playback.reset.set(true);
            self.playback.quiet.set(true);
            api.write(String::new());
        }
    }

    /// Returns the plain text of the screen and its scrollback.
    pub fn text(&self) -> String {
        self.screen
            .api::<TerminalApi>()
            .map_or_else(String::new, |api| api.text())
    }

    /// Gives the terminal's native input keyboard focus.
    pub fn focus(&self) {
        if let Some(api) = self.screen.api::<TerminalApi>() {
            api.focus();
        }
    }
}

#[component(methods = TerminalScreenApi)]
/// An NSH terminal connected to an ordered stream of PTY output and resize events.
pub fn TerminalScreen(
    props: TerminalScreenProps,
    cx: Scope<TerminalScreenEvent>,
) -> impl IntoElement {
    let playback = Playback::default();
    let emulator = playback.clone();
    provide_context(TerminalEmulatorFactory::new(move |size, scrollback| {
        Box::new(ReplayEmulator {
            emulator: VtEmulator::new(size, scrollback),
            size,
            layout: size,
            scrollback,
            playback: emulator.clone(),
        })
    }));
    let screen = component_ref::<Terminal>();
    let root = element_ref();
    root.on_focus_in(move || cx.emit(TerminalScreenEvent::FocusChange(true)));
    root.on_focus_out(move || cx.emit(TerminalScreenEvent::FocusChange(false)));
    cx.methods(TerminalScreenApi { screen, playback });
    view()
        .element_ref(&root)
        .min_w(px(0.))
        .min_h(px(0.))
        .overflow_hidden()
        .child(
            terminal()
                .accessibility_label(props.accessibility_label)
                .scrollback(5000)
                .font_size(px(12.))
                .line_height(px(17.))
                .app_class("flex-1 min-w-0 min-h-0")
                .component_ref(&screen)
                .on_data(move |data: &SharedString| {
                    cx.emit(TerminalScreenEvent::Data(data.clone()))
                })
                .on_resize(move |event: &TerminalEvent| {
                    if let TerminalEvent::Resize(cols, rows) = *event {
                        cx.emit(TerminalScreenEvent::Resize(cols, rows));
                    }
                }),
        )
}

struct ReplayEmulator {
    emulator: VtEmulator,
    size: TerminalSize,
    layout: TerminalSize,
    scrollback: usize,
    playback: Playback,
}

impl TerminalEmulator for ReplayEmulator {
    fn feed(&mut self, bytes: &[u8]) {
        if self.playback.reset.replace(false) {
            self.emulator = VtEmulator::new(self.size, self.scrollback);
        }
        if let Some(size) = self.playback.frame.take() {
            if self.size != size {
                self.emulator.resize(size);
                self.size = size;
            }
        }
        self.emulator.feed(bytes);
    }

    fn resize(&mut self, size: TerminalSize) {
        self.layout = size;
    }

    fn line_count(&self) -> usize {
        self.emulator.line_count().max(self.layout.rows as usize)
    }

    fn line(&self, index: usize) -> TerminalLine {
        let padding = self.line_count() - self.emulator.line_count();
        index
            .checked_sub(padding)
            .map_or_else(TerminalLine::default, |row| self.emulator.line(row))
    }

    fn cursor(&self) -> Option<TerminalCursor> {
        self.position(self.emulator.cursor()?)
    }

    fn cursor_position(&self) -> TerminalCursor {
        self.position(self.emulator.cursor_position())
            .unwrap_or_default()
    }

    fn take_events(&mut self) -> Vec<TerminalEmulatorEvent> {
        let events = self.emulator.take_events();
        if self.playback.quiet.get() {
            Vec::new()
        } else {
            events
        }
    }

    fn modes(&self) -> TerminalModes {
        self.emulator.modes()
    }
}

impl ReplayEmulator {
    fn position(&self, mut cursor: TerminalCursor) -> Option<TerminalCursor> {
        cursor.row = (self.layout.rows as i32 - self.size.rows as i32 + cursor.row as i32)
            .try_into()
            .ok()?;
        Some(cursor)
    }
}
