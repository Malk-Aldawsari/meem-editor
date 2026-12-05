//! الطرفية الحقيقية: PTY يشغّل صدفة المستخدم، وحالة الشاشة (الشبكة، المؤشر، السمات، الشاشة البديلة،
//! السجل، إعادة لفّ النص عند تغيير الحجم) من مكتبة alacritty_terminal — لا محاكي VT مكتوب هنا.
//! الواجهة تستقبل لقطات الشاشة أسطراً من مقاطع نصية، ليتولى المتصفح وصل الحروف العربية واتجاهها.
//!
//! الأحداث:  "term-screen" لقطة (الأسطر التي تغيّرت فقط)   "term-exit" { id, code }

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use alacritty_terminal::event::{Event, EventListener};
use alacritty_terminal::grid::{Dimensions, Scroll};
use alacritty_terminal::index::{Column, Line};
use alacritty_terminal::term::cell::Flags;
use alacritty_terminal::term::{Config, TermMode};
use alacritty_terminal::vte::ansi::{Color, CursorShape, NamedColor, Processor};
use alacritty_terminal::Term;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::AppState;

const SCROLLBACK: usize = 10_000;
/// أقل فاصل بين لقطتين: برنامج يطبع بغزارة يُعرض آخر حاله لا كل سطر مرّ.
const FRAME: Duration = Duration::from_millis(16);

/// مقطع من سطر: خلايا متتالية بالسمات نفسها.
#[derive(Serialize, Clone, PartialEq, Debug)]
pub struct Run {
    /// أول عمود، وعدد الأعمدة التي يشغلها المقطع.
    pub c: u16,
    pub w: u16,
    pub t: String,
    /// إزاحة كل خلية داخل النص (بوحدات UTF-16)؛ تُحذف حين كل خلية حرف واحد بعرض عمود (الإزاحة = رقم الخلية).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub o: Option<Vec<u16>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fg: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bg: Option<String>,
    /// سمات: b عريض، d باهت، i مائل، u تحته خط، v معكوس، s مشطوب.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub a: String,
}

#[derive(Serialize, Clone, PartialEq, Debug)]
pub struct ScreenLine {
    pub y: u16,
    pub runs: Vec<Run>,
    /// السطر يكمل في الذي بعده (التفاف لا نهاية سطر).
    pub wrapped: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct Snapshot {
    pub id: u64,
    pub rows: u16,
    pub cols: u16,
    pub cursor: (u16, u16),
    pub hide_cursor: bool,
    pub alternate: bool,
    pub application_cursor: bool,
    pub bracketed_paste: bool,
    /// تقارير الفأرة التي يطلبها البرنامج: c نقر، d سحب، m حركة، s ترميز SGR.
    pub mouse: String,
    /// كم سطراً صعد العرض في السجل (0 = آخر الشاشة)، وطول السجل.
    pub scrollback: usize,
    pub history: usize,
    pub title: Option<String>,
    pub lines: Vec<ScreenLine>,
}

#[derive(Clone, Copy)]
struct Size {
    rows: u16,
    cols: u16,
}

impl Dimensions for Size {
    fn total_lines(&self) -> usize {
        self.rows as usize
    }
    fn screen_lines(&self) -> usize {
        self.rows as usize
    }
    fn columns(&self) -> usize {
        self.cols as usize
    }
}

/// ما تطلبه حالة الطرفية من خارجها: ردود تُكتب إلى الـ PTY (موضع المؤشر...)، وعنوان النافذة.
#[derive(Clone, Default)]
struct Events {
    replies: Arc<Mutex<Vec<String>>>,
    title: Arc<Mutex<Option<String>>>,
}

impl EventListener for Events {
    fn send_event(&self, event: Event) {
        match event {
            Event::PtyWrite(text) => self.replies.lock().unwrap().push(text),
            Event::Title(title) => *self.title.lock().unwrap() = Some(title),
            Event::ResetTitle => *self.title.lock().unwrap() = None,
            _ => {}
        }
    }
}

fn color(c: Color) -> Option<String> {
    match c {
        Color::Named(NamedColor::Foreground | NamedColor::Background) => None,
        Color::Named(n) if (n as usize) < 16 => Some((n as usize).to_string()),
        Color::Named(_) => None,
        Color::Indexed(i) => Some(i.to_string()),
        Color::Spec(rgb) => Some(format!("#{:02x}{:02x}{:02x}", rgb.r, rgb.g, rgb.b)),
    }
}

fn attrs(flags: Flags) -> String {
    let mut a = String::new();
    for (flag, ch) in [
        (Flags::BOLD, 'b'), (Flags::DIM, 'd'), (Flags::ITALIC, 'i'), (Flags::ALL_UNDERLINES, 'u'),
        (Flags::INVERSE, 'v'), (Flags::STRIKEOUT, 's'),
    ] {
        if flags.intersects(flag) {
            a.push(ch);
        }
    }
    a
}

/// حالة شاشة طرفية واحدة (بلا PTY): تُغذّى بالبايتات وتعطي لقطات. مفصولة ليُختبر منطقها مباشرة.
pub struct Screen {
    term: Term<Events>,
    parser: Processor,
    events: Events,
    size: Size,
    /// آخر ما أُرسل من كل سطر، لإرسال ما تغيّر فقط.
    sent: Vec<Option<(Vec<Run>, bool)>>,
    /// موضع آخر نتيجة بحث (رقم السطر المطلق من أول السجل)، والنص الذي بُحث عنه.
    search_at: Option<usize>,
    search_query: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct SearchResult {
    /// عدد الأسطر التي فيها النص، وترتيب السطر الحالي بينها (من 1)؛ 0 إن لم يوجد.
    pub total: usize,
    pub current: usize,
}

impl Screen {
    pub fn new(rows: u16, cols: u16) -> Self {
        let size = Size { rows: rows.max(2), cols: cols.max(2) };
        let events = Events::default();
        let config = Config { scrolling_history: SCROLLBACK, ..Config::default() };
        Screen {
            term: Term::new(config, &size, events.clone()),
            parser: Processor::new(),
            events,
            size,
            sent: Vec::new(),
            search_at: None,
            search_query: String::new(),
        }
    }

    /// يغذّي الحالة ببايتات من البرنامج؛ يرجع ما يجب كتابته رداً إلى الـ PTY (استعلامات الطرفية).
    pub fn process(&mut self, bytes: &[u8]) -> Vec<String> {
        self.parser.advance(&mut self.term, bytes);
        std::mem::take(&mut *self.events.replies.lock().unwrap())
    }

    /// تغيير الحجم: النص الملتف يُعاد لفّه على العرض الجديد (لا يُقصّ).
    pub fn resize(&mut self, rows: u16, cols: u16) {
        self.size = Size { rows: rows.max(2), cols: cols.max(2) };
        self.term.resize(self.size);
        self.sent.clear();
    }

    pub fn scroll(&mut self, delta: i32) {
        self.term.scroll_display(Scroll::Delta(delta));
    }

    pub fn scroll_to_bottom(&mut self) {
        self.term.scroll_display(Scroll::Bottom);
    }

    fn line_text(&self, line: Line) -> String {
        let row = &self.term.grid()[line];
        let mut text = String::new();
        for col in 0..self.size.cols as usize {
            let cell = &row[Column(col)];
            if cell.flags.intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER) {
                continue;
            }
            text.push(cell.c);
            text.extend(cell.zerowidth().unwrap_or(&[]));
        }
        text.truncate(text.trim_end().len());
        text
    }

    /// نص الشاشة والسجل كله، سطراً سطراً من الأقدم (للبحث وللاختبارات).
    pub fn all_lines(&self) -> Vec<String> {
        let history = self.term.grid().history_size() as i32;
        (-history..self.size.rows as i32).map(|l| self.line_text(Line(l))).collect()
    }

    /// آخر max سطر منطقي من السجل والشاشة (الصف الملتف يُضم إلى ما بعده)، من الأقدم. لقراءة ما طبعه برنامج انتهى
    /// (أخطاء التشغيل لقائمة المشاكل) ولو التفّ سطر الخطأ الطويل على أكثر من صف.
    pub fn logical_tail(&self, max: usize) -> Vec<String> {
        let history = self.term.grid().history_size() as i32;
        let last_col = Column(self.size.cols.saturating_sub(1) as usize);
        let mut lines: Vec<String> = Vec::new();
        let mut current = String::new();
        for l in -history..self.size.rows as i32 {
            let line = Line(l);
            if self.term.grid()[line][last_col].flags.contains(Flags::WRAPLINE) {
                // الصف كله نص يكمل في التالي: لا تُقص الفراغات من آخره
                let row = &self.term.grid()[line];
                for col in 0..self.size.cols as usize {
                    let cell = &row[Column(col)];
                    if !cell.flags.intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER) {
                        current.push(cell.c);
                        current.extend(cell.zerowidth().unwrap_or(&[]));
                    }
                }
            } else {
                current.push_str(&self.line_text(line));
                lines.push(std::mem::take(&mut current));
            }
        }
        if !current.is_empty() {
            lines.push(current);
        }
        // الأسطر الفارغة في أسفل الشاشة (بعد المحث) ليست مخرجات
        while lines.last().is_some_and(|l| l.trim().is_empty()) {
            lines.pop();
        }
        let skip = lines.len().saturating_sub(max);
        lines.split_off(skip)
    }

    /// يبحث في السجل والشاشة عن نص (بلا تمييز حالة الأحرف) ويمرّر العرض إلى السطر التالي أو السابق فيه.
    pub fn search(&mut self, query: &str, forward: bool) -> SearchResult {
        let needle = query.to_lowercase();
        if needle.is_empty() {
            self.search_at = None;
            return SearchResult { total: 0, current: 0 };
        }
        if needle != self.search_query {
            self.search_at = None;          // نص جديد: البحث يبدأ من أسفل ما يُعرض
            self.search_query = needle.clone();
        }
        let lines = self.all_lines();
        let hits: Vec<usize> =
            lines.iter().enumerate().filter(|(_, l)| l.to_lowercase().contains(&needle)).map(|(i, _)| i).collect();
        if hits.is_empty() {
            self.search_at = None;
            return SearchResult { total: 0, current: 0 };
        }
        // البداية من آخر نتيجة، وإلا من أسفل ما يُعرض الآن
        let history = self.term.grid().history_size();
        let visible_bottom = history + self.size.rows as usize - self.term.grid().display_offset();
        let pick = match (self.search_at, forward) {
            (Some(at), true) => hits.iter().position(|&h| h > at).unwrap_or(0),
            (Some(at), false) => hits.iter().rposition(|&h| h < at).unwrap_or(hits.len() - 1),
            (None, _) => hits.iter().rposition(|&h| h < visible_bottom).unwrap_or(hits.len() - 1),
        };
        let target = hits[pick];
        self.search_at = Some(target);
        // نضع السطر في وسط الشاشة: الإزاحة = كم سطراً نصعد من آخر الشاشة
        let from_bottom = (history + self.size.rows as usize - 1).saturating_sub(target);
        let offset = from_bottom.saturating_sub(self.size.rows as usize / 2).min(history);
        self.term.scroll_display(Scroll::Bottom);
        self.term.scroll_display(Scroll::Delta(offset as i32));
        SearchResult { total: hits.len(), current: pick + 1 }
    }

    /// أسطر العرض الحالي مقاطعَ متتالية بالسمات نفسها؛ الخلايا الفارغة في آخر السطر تُحذف.
    fn rows(&self) -> Vec<(Vec<Run>, bool)> {
        let offset = self.term.grid().display_offset() as i32;
        let mut rows: Vec<(Vec<Run>, bool)> = vec![(Vec::new(), false); self.size.rows as usize];
        let mut meta: Vec<Vec<(Vec<u16>, bool)>> = vec![Vec::new(); self.size.rows as usize];
        for indexed in self.term.grid().display_iter() {
            let y = indexed.point.line.0 + offset;
            if y < 0 || y >= self.size.rows as i32 {
                continue;
            }
            let (runs, wrapped) = &mut rows[y as usize];
            let cell = indexed.cell;
            if cell.flags.contains(Flags::WRAPLINE) {
                *wrapped = true;
            }
            if cell.flags.intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER) {
                continue;
            }
            let mut text = String::new();
            text.push(if cell.flags.contains(Flags::HIDDEN) || cell.c == '\0' { ' ' } else { cell.c });
            text.extend(cell.zerowidth().unwrap_or(&[]));
            let width = if cell.flags.contains(Flags::WIDE_CHAR) { 2 } else { 1 };
            let (fg, bg, a) = (color(cell.fg), color(cell.bg), attrs(cell.flags));
            let col = indexed.point.column.0 as u16;
            let same = runs.last().is_some_and(|r| r.fg == fg && r.bg == bg && r.a == a);
            if !same {
                runs.push(Run { c: col, w: 0, t: String::new(), o: None, fg, bg, a });
                meta[y as usize].push((Vec::new(), true));
            }
            let run = runs.last_mut().unwrap();
            let (offsets, simple) = meta[y as usize].last_mut().unwrap();
            offsets.push(run.t.encode_utf16().count() as u16);
            if width != 1 || text.encode_utf16().count() != 1 {
                *simple = false;
            }
            run.t.push_str(&text);
            run.w += width;
        }
        for (y, (runs, _)) in rows.iter_mut().enumerate() {
            // ذيل السطر الفارغ بلا خلفية ولا سمات ظاهرة لا يُرسل
            if let (Some(last), Some((offsets, simple))) = (runs.last_mut(), meta[y].last_mut()) {
                if last.bg.is_none() && !last.a.contains('v') && !last.a.contains('u') && !last.a.contains('s') {
                    let kept = last.t.trim_end_matches(' ').encode_utf16().count();
                    let cells = offsets.iter().filter(|&&o| (o as usize) < kept).count();
                    let dropped = (offsets.len() - cells) as u16;
                    last.t.truncate(last.t.trim_end_matches(' ').len());
                    last.w = if *simple { cells as u16 } else { last.w - dropped };
                    offsets.truncate(cells);
                }
            }
            for (run, (offsets, simple)) in runs.iter_mut().zip(meta[y].iter_mut()) {
                if !*simple {
                    run.o = Some(std::mem::take(offsets));
                }
            }
            runs.retain(|r| r.w > 0);
        }
        rows
    }

    /// لقطة فيها الأسطر التي تغيّرت منذ آخر لقطة (أو كلها إن full).
    pub fn snapshot(&mut self, id: u64, full: bool) -> Snapshot {
        let rows = self.rows();
        if full || self.sent.len() != rows.len() {
            self.sent = vec![None; rows.len()];
        }
        let mut lines = Vec::new();
        for (y, row) in rows.into_iter().enumerate() {
            if self.sent[y].as_ref() != Some(&row) {
                lines.push(ScreenLine { y: y as u16, runs: row.0.clone(), wrapped: row.1 });
                self.sent[y] = Some(row);
            }
        }
        let content = self.term.renderable_content();
        let offset = content.display_offset;
        let cursor_y = content.cursor.point.line.0 + offset as i32;
        let visible = cursor_y >= 0 && cursor_y < self.size.rows as i32;
        let mode = content.mode;
        let mut mouse = String::new();
        for (flag, ch) in [
            (TermMode::MOUSE_REPORT_CLICK, 'c'), (TermMode::MOUSE_DRAG, 'd'), (TermMode::MOUSE_MOTION, 'm'),
            (TermMode::SGR_MOUSE, 's'),
        ] {
            if mode.contains(flag) {
                mouse.push(ch);
            }
        }
        Snapshot {
            id,
            rows: self.size.rows,
            cols: self.size.cols,
            cursor: (cursor_y.max(0) as u16, content.cursor.point.column.0 as u16),
            hide_cursor: !visible || content.cursor.shape == CursorShape::Hidden,
            alternate: mode.contains(TermMode::ALT_SCREEN),
            application_cursor: mode.contains(TermMode::APP_CURSOR),
            bracketed_paste: mode.contains(TermMode::BRACKETED_PASTE),
            mouse,
            scrollback: offset,
            history: self.term.grid().history_size(),
            title: self.events.title.lock().unwrap().clone(),
            lines,
        }
    }
}

/// ما تبلّغ به الجلسة مستمعها.
pub enum SessionEvent {
    Screen(Snapshot),
    /// انتهت الصدفة؛ رمز خروجها إن عُرف.
    Exit(Option<u32>),
}

/// طرفية حية: PTY فيه صدفة، وحالة شاشتها.
pub struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    screen: Arc<Mutex<Screen>>,
    dirty: Arc<AtomicBool>,
    full: Arc<AtomicBool>,
    closed: Arc<AtomicBool>,
    /// رقم عملية الصدفة (قائدة جلستها ومجموعتها).
    pid: Option<u32>,
    /// مجلد المجمّع الذي أُضيف إلى PATH هذه الطرفية عند فتحها.
    meem_dir: Option<String>,
}

pub struct SpawnOptions {
    pub shell: String,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub rows: u16,
    pub cols: u16,
    /// مجلد المجمّع (المضمَّن أو المخصص): يوضع أول PATH الصدفة، فيعمل «meem ملف.م» فيها مباشرة.
    pub meem_dir: Option<String>,
}

/// PATH للصدفة: مجلد المجمّع أولاً ثم ما كان.
pub fn path_with(dir: &str, current: Option<std::ffi::OsString>) -> Option<std::ffi::OsString> {
    let rest: Vec<std::path::PathBuf> = current.as_ref().map(|p| std::env::split_paths(p).collect()).unwrap_or_default();
    let first = std::path::PathBuf::from(dir);
    std::env::join_paths(std::iter::once(first.clone()).chain(rest.into_iter().filter(|p| *p != first))).ok()
}

/// الصدفة الافتراضية: $SHELL، وإلا صدفة النظام.
pub fn default_shell() -> String {
    std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| {
        if cfg!(windows) { std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into()) } else { "/bin/sh".into() }
    })
}

impl Session {
    pub fn spawn(id: u64, options: SpawnOptions, sink: impl Fn(SessionEvent) + Send + Sync + 'static) -> Result<Session, String> {
        let size = PtySize { rows: options.rows.max(2), cols: options.cols.max(2), pixel_width: 0, pixel_height: 0 };
        let pair = native_pty_system().openpty(size).map_err(|e| format!("Could not open a PTY: {e}"))?;
        let mut cmd = CommandBuilder::new(&options.shell);
        cmd.args(&options.args);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        if let Some(path) = options.meem_dir.as_deref().and_then(|dir| path_with(dir, std::env::var_os("PATH"))) {
            cmd.env("PATH", path);
        }
        // ما ضبطه المحرر لنفسه (عرض WebKit) لا يتسرب إلى صدفة المستخدم وبرامجه
        for name in crate::own_render_env() {
            cmd.env_remove(name);
        }
        // ترميز UTF-8: إن لم تحدده بيئة المستخدم يُضبط، وإلا عدّت الصدفة الحرف العربي بايتين وأفسدت السطر
        let utf8 = ["LC_ALL", "LC_CTYPE", "LANG"].iter().filter_map(|k| std::env::var(k).ok()).find(|v| !v.is_empty());
        if !utf8.is_some_and(|v| v.to_lowercase().replace('-', "").contains("utf8")) {
            cmd.env("LC_CTYPE", "C.UTF-8");
        }
        if let Some(dir) = options.cwd.filter(|d| std::path::Path::new(d).is_dir()).or_else(|| std::env::var("HOME").ok()) {
            cmd.cwd(dir);
        }
        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("Could not start the shell \"{}\": {e}", options.shell))?;
        drop(pair.slave);
        let pid = child.process_id();
        let killer = child.clone_killer();
        let mut reader = pair.master.try_clone_reader().map_err(|e| format!("Could not read the PTY: {e}"))?;
        let writer = Arc::new(Mutex::new(pair.master.take_writer().map_err(|e| format!("Could not write to the PTY: {e}"))?));

        let screen = Arc::new(Mutex::new(Screen::new(size.rows, size.cols)));
        let dirty = Arc::new(AtomicBool::new(true));
        let full = Arc::new(AtomicBool::new(true));
        let closed = Arc::new(AtomicBool::new(false));
        let exit_code: Arc<Mutex<Option<u32>>> = Arc::new(Mutex::new(None));

        // القارئ: بايتات الصدفة ← حالة الشاشة، وردود الطرفية تعود إلى الـ PTY
        {
            let (screen, dirty, closed, writer, exit_code) =
                (Arc::clone(&screen), Arc::clone(&dirty), Arc::clone(&closed), Arc::clone(&writer), Arc::clone(&exit_code));
            thread::spawn(move || {
                let mut buf = vec![0u8; 64 * 1024];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let replies = screen.lock().unwrap().process(&buf[..n]);
                            if !replies.is_empty() {
                                let mut w = writer.lock().unwrap();
                                for reply in replies {
                                    let _ = w.write_all(reply.as_bytes());
                                }
                                let _ = w.flush();
                            }
                            dirty.store(true, Ordering::SeqCst);
                        }
                    }
                }
                *exit_code.lock().unwrap() = child.wait().ok().map(|s| s.exit_code());
                closed.store(true, Ordering::SeqCst);
                dirty.store(true, Ordering::SeqCst);
            });
        }
        // الراسم: لقطة كل إطار إن تغيّر شيء، ثم حدث النهاية بعد آخر لقطة
        {
            let (screen, dirty, full, closed) = (Arc::clone(&screen), Arc::clone(&dirty), Arc::clone(&full), Arc::clone(&closed));
            thread::spawn(move || loop {
                thread::sleep(FRAME);
                let done = closed.load(Ordering::SeqCst);
                if dirty.swap(false, Ordering::SeqCst) {
                    let all = full.swap(false, Ordering::SeqCst);
                    let snap = screen.lock().unwrap().snapshot(id, all);
                    sink(SessionEvent::Screen(snap));
                }
                if done {
                    sink(SessionEvent::Exit(*exit_code.lock().unwrap()));
                    break;
                }
            });
        }
        Ok(Session { master: pair.master, writer, killer, screen, dirty, full, closed, pid, meem_dir: options.meem_dir })
    }

    pub fn write(&self, data: &[u8]) -> Result<(), String> {
        self.screen.lock().unwrap().scroll_to_bottom();        // الكتابة تعيد العرض إلى آخر الشاشة
        let mut w = self.writer.lock().unwrap();
        w.write_all(data).and_then(|_| w.flush()).map_err(|e| format!("Could not write to the terminal: {e}"))
    }

    /// تغيير الحجم: الـ PTY (فتصل SIGWINCH للبرنامج الجاري) وحالة الشاشة معاً.
    pub fn resize(&self, rows: u16, cols: u16) -> Result<(), String> {
        let (rows, cols) = (rows.max(2), cols.max(2));
        self.master
            .resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
            .map_err(|e| format!("Could not resize the PTY: {e}"))?;
        self.screen.lock().unwrap().resize(rows, cols);
        self.redraw();
        Ok(())
    }

    pub fn redraw(&self) {
        self.full.store(true, Ordering::SeqCst);
        self.dirty.store(true, Ordering::SeqCst);
    }

    pub fn with_screen<T>(&self, f: impl FnOnce(&mut Screen) -> T) -> T {
        let out = f(&mut self.screen.lock().unwrap());
        self.dirty.store(true, Ordering::SeqCst);
        out
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn pid(&self) -> Option<u32> {
        self.pid
    }

    /// هل يعمل في الطرفية برنامج غير الصدفة نفسها؟ (مجموعة الواجهة في الـ PTY ليست مجموعة الصدفة.)
    pub fn busy(&self) -> bool {
        #[cfg(unix)]
        {
            match (self.master.process_group_leader(), self.pid) {
                (Some(foreground), Some(shell)) => foreground as u32 != shell,
                _ => false,
            }
        }
        #[cfg(not(unix))]
        {
            false
        }
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    /// ينهي الصدفة وكل ما شغّلته: لا عمليات يتيمة بعد إغلاق التبويب أو التطبيق.
    pub fn kill(&mut self) {
        if let Some(pid) = self.pid {
            kill_session(pid);
        }
        let _ = self.killer.kill();
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.kill();
    }
}

/// كل العمليات التي جلستها (session) هي جلسة الصدفة: هي وأبناؤها ومهامها في الخلفية.
#[cfg(target_os = "linux")]
fn session_members(session: u32) -> Vec<i32> {
    let mut found = Vec::new();
    let Ok(entries) = std::fs::read_dir("/proc") else { return found };
    for entry in entries.flatten() {
        let Some(pid) = entry.file_name().to_str().and_then(|n| n.parse::<i32>().ok()) else { continue };
        let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else { continue };
        // الحقول بعد اسم العملية (الذي قد يحوي فراغات وأقواساً): الحالة، الأب، المجموعة، الجلسة
        let Some(rest) = stat.rsplit_once(')').map(|(_, r)| r) else { continue };
        if rest.split_whitespace().nth(3).and_then(|s| s.parse::<u32>().ok()) == Some(session) {
            found.push(pid);
        }
    }
    found
}

#[cfg(all(unix, not(target_os = "linux")))]
fn session_members(session: u32) -> Vec<i32> {
    vec![session as i32]
}

/// SIGHUP للجلسة كلها (كما يفعل إغلاق نافذة طرفية)، ثم SIGKILL لمن بقي.
#[cfg(unix)]
pub fn kill_session(session: u32) {
    let members = session_members(session);
    for &pid in &members {
        unsafe { libc::kill(pid, libc::SIGHUP) };
    }
    unsafe { libc::kill(-(session as i32), libc::SIGHUP) };
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(250));
        for pid in session_members(session).into_iter().chain(members) {
            unsafe { libc::kill(pid, libc::SIGKILL) };
        }
    });
}

#[cfg(not(unix))]
pub fn kill_session(_session: u32) {}

// ---------------------------------------------------------------- أوامر الواجهة

#[derive(Default)]
pub struct Terminals {
    map: Mutex<HashMap<u64, Session>>,
    next: AtomicU64,
}

impl Terminals {
    pub fn kill_all(&self) {
        for (_, mut session) in self.map.lock().unwrap().drain() {
            session.kill();
        }
    }
}

#[derive(Serialize, Clone)]
struct ExitEvent {
    id: u64,
    code: Option<u32>,
}

/// يفتح طرفية جديدة تشغّل صدفة المستخدم (من الإعدادات، وإلا $SHELL) في مجلد المشروع.
#[tauri::command]
pub fn term_open(app: AppHandle, state: State<AppState>, cols: u16, rows: u16, cwd: Option<String>) -> Result<u64, String> {
    let settings = state.settings.lock().unwrap().clone();
    let shell = settings.shell.clone().filter(|s| !s.trim().is_empty()).unwrap_or_else(default_shell);
    let id = state.terminals.next.fetch_add(1, Ordering::SeqCst) + 1;
    // مجلد المجمّع يُحدَّد بالمسار وحده (بلا انتظار فحصه): الطرفية تُفتح فوراً عند البدء
    let meem_dir = crate::compiler::resolve(&settings, &crate::compiler::bundled(&app))
        .ok()
        .map(|m| m.dir.to_string_lossy().to_string());
    let options = SpawnOptions { shell, args: Vec::new(), cwd: cwd.or(settings.project_dir.clone()), rows, cols, meem_dir };
    let session = Session::spawn(id, options, move |event| {
        let _ = match event {
            SessionEvent::Screen(snapshot) => app.emit("term-screen", snapshot),
            SessionEvent::Exit(code) => app.emit("term-exit", ExitEvent { id, code }),
        };
    })?;
    state.terminals.map.lock().unwrap().insert(id, session);
    Ok(id)
}

fn with_session<T>(state: &State<AppState>, id: u64, f: impl FnOnce(&Session) -> Result<T, String>) -> Result<T, String> {
    f(state.terminals.map.lock().unwrap().get(&id).ok_or("The terminal was closed")?)
}

/// هل PATH هذه الطرفية يشير إلى مجلد المجمّع dir؟ (طرفية فُتحت قبل تغيير المجمّع المخصص تشير إلى غيره.)
#[tauri::command]
pub fn term_has_compiler(state: State<AppState>, id: u64, dir: String) -> Result<bool, String> {
    with_session(&state, id, |s| Ok(s.meem_dir.as_deref() == Some(dir.as_str())))
}

/// بايتات من لوحة المفاتيح (أو اللصق أو زر التشغيل) إلى الصدفة.
#[tauri::command]
pub fn term_write(state: State<AppState>, id: u64, data: String) -> Result<(), String> {
    crate::debug_input::record(&state, &format!("pty-write term={id} bytes={data:?}"));
    with_session(&state, id, |s| s.write(data.as_bytes()))
}

#[tauri::command]
pub fn term_resize(state: State<AppState>, id: u64, cols: u16, rows: u16) -> Result<(), String> {
    with_session(&state, id, |s| s.resize(rows, cols))
}

/// التمرير في السجل: delta أسطر (موجب = للأقدم)؛ bottom = إلى آخر الشاشة.
#[tauri::command]
pub fn term_scroll(state: State<AppState>, id: u64, delta: i32, bottom: bool) -> Result<(), String> {
    with_session(&state, id, |s| {
        s.with_screen(|screen| if bottom { screen.scroll_to_bottom() } else { screen.scroll(delta) });
        Ok(())
    })
}

/// بحث في السجل: يمرّر العرض إلى السطر التالي (أو السابق) الذي فيه النص.
#[tauri::command]
pub fn term_search(state: State<AppState>, id: u64, query: String, forward: bool) -> Result<SearchResult, String> {
    with_session(&state, id, |s| Ok(s.with_screen(|screen| screen.search(&query, forward))))
}

/// آخر الأسطر المنطقية في طرفية (لقراءة أخطاء التشغيل بعد انتهاء برنامج).
#[tauri::command]
pub fn term_tail(state: State<AppState>, id: u64, lines: usize) -> Result<Vec<String>, String> {
    with_session(&state, id, |s| Ok(s.with_screen(|screen| screen.logical_tail(lines.min(5000)))))
}

/// يطلب إعادة إرسال الشاشة كاملة (حين يُعرض تبويب كان مخفياً).
#[tauri::command]
pub fn term_redraw(state: State<AppState>, id: u64) -> Result<(), String> {
    with_session(&state, id, |s| {
        s.redraw();
        Ok(())
    })
}

/// هل يعمل في الطرفية برنامج الآن (غير الصدفة)؟ لزر الإيقاف وحالة التشغيل.
#[tauri::command]
pub fn term_busy(state: State<AppState>, id: u64) -> Result<bool, String> {
    with_session(&state, id, |s| Ok(s.busy() && !s.is_closed()))
}

#[tauri::command]
pub fn term_close(state: State<AppState>, id: u64) {
    if let Some(mut session) = state.terminals.map.lock().unwrap().remove(&id) {
        session.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Instant;

    fn text(screen: &mut Screen) -> Vec<String> {
        screen.all_lines().into_iter().filter(|l| !l.is_empty()).collect()
    }

    fn first_row(bytes: &[u8]) -> Vec<Run> {
        let mut screen = Screen::new(4, 40);
        screen.process(bytes);
        screen.snapshot(1, true).lines.into_iter().find(|l| l.y == 0).map(|l| l.runs).unwrap_or_default()
    }

    #[test]
    fn groups_cells_by_attributes_and_trims_blank_tail() {
        let runs = first_row("ab\x1b[1;31mcd\x1b[0m  ".as_bytes());
        assert_eq!(runs.len(), 2);
        assert_eq!((runs[0].c, runs[0].w, runs[0].t.as_str(), runs[0].a.as_str()), (0, 2, "ab", ""));
        assert_eq!((runs[1].c, runs[1].w, runs[1].t.as_str(), runs[1].a.as_str()), (2, 2, "cd", "b"));
        assert_eq!(runs[1].fg.as_deref(), Some("1"));
        assert!(first_row(b"").is_empty());
        // ألوان حقيقية (24 بت) و256 لوناً
        let colored = first_row("\x1b[38;2;10;200;30mx\x1b[48;5;196my".as_bytes());
        assert_eq!(colored[0].fg.as_deref(), Some("#0ac81e"));
        assert_eq!(colored[1].bg.as_deref(), Some("196"));
    }

    #[test]
    fn arabic_stays_in_logical_order_one_cell_per_letter() {
        let runs = first_row("echo مرحبا 5".as_bytes());
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].t, "echo مرحبا 5");
        assert_eq!(runs[0].w, 12);
        assert!(runs[0].o.is_none());
    }

    #[test]
    fn combining_marks_and_wide_cells_carry_offsets() {
        let runs = first_row("مَد漢x".as_bytes());
        assert_eq!(runs[0].t, "مَد漢x");
        // م+فتحة خلية واحدة (وحدتان)، د، 漢 خليتان، x
        assert_eq!(runs[0].w, 5);
        assert_eq!(runs[0].o.as_deref(), Some(&[0u16, 2, 3, 4][..]));
    }

    #[test]
    fn resize_reflows_wrapped_text_instead_of_cutting_it() {
        let mut screen = Screen::new(6, 40);
        let sentence = "كلمة عربية طويلة word ".repeat(5);        // 110 خلايا: ثلاثة أسطر على عرض 40
        screen.process(sentence.trim_end().as_bytes());
        let wide = text(&mut screen);
        assert_eq!(wide.len(), 3);
        assert!(screen.snapshot(1, true).lines[0].wrapped);

        // التصغير: الحالة التي كان vt100 يقصّ فيها النص. هنا يُعاد لفّه ولا يضيع حرف
        screen.resize(12, 20);
        let narrow = text(&mut screen);
        assert_eq!(narrow.len(), 6);
        assert_eq!(narrow.concat().replace(' ', ""), sentence.replace(' ', ""));
        // والتكبير يعيده كما كان
        screen.resize(6, 40);
        assert_eq!(text(&mut screen), wide);
    }

    #[test]
    fn logical_tail_joins_wrapped_rows_and_keeps_order() {
        let mut screen = Screen::new(5, 30);
        for i in 1..=40 {
            screen.process(format!("سطر {i}\r\n").as_bytes());
        }
        // سطر خطأ أطول من عرض الطرفية (30): يلتف على ثلاثة صفوف ويعود سطراً واحداً
        let error = "[خطأ تشغيل E0429] سطر 6:7 - استعمال القائمة أو القاموس بعد التحرير (أُنشئت في السطر 2 وحُرّرت في السطر 4)";
        screen.process(format!("{error}\r\n  اطبع(ب[0])\r\n$ ").as_bytes());
        let tail = screen.logical_tail(4);
        assert_eq!(tail.len(), 4, "{tail:?}");
        assert_eq!(tail[0], "سطر 40");
        assert_eq!(tail[1], error);
        assert_eq!(tail[2], "  اطبع(ب[0])");
        assert_eq!(tail[3], "$");
        assert!(screen.logical_tail(1000).len() >= 43, "السجل كله");
    }

    #[test]
    fn scrollback_and_search() {
        let mut screen = Screen::new(5, 30);
        for i in 1..=200 {
            screen.process(format!("سطر رقم {i}\r\n").as_bytes());
        }
        let snap = screen.snapshot(1, true);
        assert!(snap.history >= 195 && snap.scrollback == 0);
        assert_eq!(snap.lines[0].runs[0].t, "سطر رقم 197");
        screen.scroll(10);
        assert_eq!(screen.snapshot(1, true).lines[0].runs[0].t, "سطر رقم 187");
        screen.scroll_to_bottom();

        // «رقم 42»: سطر واحد؛ يُمرَّر إليه العرض
        assert_eq!(screen.search("رقم 42", false), SearchResult { total: 1, current: 1 });
        let shown: Vec<String> = screen.snapshot(1, true).lines.iter().flat_map(|l| l.runs.iter().map(|r| r.t.clone())).collect();
        assert!(shown.contains(&"سطر رقم 42".to_string()), "{shown:?}");
        // نتائج متعددة: التالي والسابق يدوران
        screen.scroll_to_bottom();
        assert_eq!(screen.search("رقم 19", false), SearchResult { total: 11, current: 11 });          // 19 و 190..199
        let back = screen.search("رقم 19", false).current;
        assert_eq!(screen.search("رقم 19", true).current, back + 1);
        assert_eq!(screen.search("لا وجود له", true), SearchResult { total: 0, current: 0 });
    }

    #[test]
    fn modes_and_terminal_replies() {
        let mut screen = Screen::new(5, 30);
        // استعلام موضع المؤشر (كما تفعل vim و fish): الرد يعود إلى الـ PTY
        assert_eq!(screen.process(b"ab\x1b[6n"), ["\x1b[1;3R"]);
        screen.process(b"\x1b[?1049h\x1b[?1h\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[?25l\x1b]0;\xd8\xb9\xd9\x86\xd9\x88\xd8\xa7\xd9\x86\x07");
        let snap = screen.snapshot(1, true);
        assert!(snap.alternate && snap.application_cursor && snap.bracketed_paste && snap.hide_cursor);
        assert_eq!(snap.mouse, "cs");
        assert_eq!(snap.title.as_deref(), Some("عنوان"));
        screen.process(b"\x1b[?1049l\x1b[?25h");
        let snap = screen.snapshot(1, true);
        assert!(!snap.alternate && !snap.hide_cursor);
    }

    // ------------------------------------------------------------ دورة PTY كاملة (صدفة حقيقية)

    struct Live {
        session: Session,
        events: mpsc::Receiver<SessionEvent>,
        lines: Vec<Option<ScreenLine>>,
        exit: Option<Option<u32>>,
    }

    #[test]
    fn compiler_folder_goes_first_in_the_shell_path() {
        let joined = |dir: &str, current: &str| path_with(dir, Some(current.into())).unwrap().to_string_lossy().to_string();
        let sep = if cfg!(windows) { ";" } else { ":" };
        assert_eq!(joined("/opt/محرر/meem", &format!("/usr/bin{sep}/bin")), format!("/opt/محرر/meem{sep}/usr/bin{sep}/bin"));
        // لا يتكرر إن كان موجوداً، ويبقى أولاً
        assert_eq!(joined("/a", &format!("/usr/bin{sep}/a{sep}/bin")), format!("/a{sep}/usr/bin{sep}/bin"));
        assert_eq!(path_with("/a", None).unwrap().to_string_lossy(), "/a");
    }

    impl Live {
        fn start(shell: &str, args: &[&str]) -> Live {
            let (tx, events) = mpsc::channel();
            let tx = Mutex::new(tx);
            let options = SpawnOptions {
                shell: shell.into(), args: args.iter().map(|a| a.to_string()).collect(),
                cwd: Some(std::env::temp_dir().to_string_lossy().to_string()), rows: 12, cols: 60, meem_dir: None,
            };
            let session = Session::spawn(1, options, move |e| {
                let _ = tx.lock().unwrap().send(e);
            })
            .expect("spawn");
            Live { session, events, lines: Vec::new(), exit: None }
        }

        fn pump(&mut self, wait: Duration) {
            while let Ok(event) = self.events.recv_timeout(wait) {
                match event {
                    SessionEvent::Screen(snap) => {
                        self.lines.resize(snap.rows as usize, None);
                        for line in snap.lines {
                            let y = line.y as usize;
                            self.lines[y] = Some(line);
                        }
                    }
                    SessionEvent::Exit(code) => self.exit = Some(code),
                }
            }
        }

        fn text(&self) -> String {
            self.lines.iter().flatten().map(|l| l.runs.iter().map(|r| r.t.as_str()).collect::<String>()).collect::<Vec<_>>().join("\n")
        }

        fn wait_for(&mut self, what: &str) {
            let start = Instant::now();
            while !self.text().contains(what) {
                assert!(start.elapsed() < Duration::from_secs(10), "لم يظهر «{what}» في:\n{}", self.text());
                self.pump(Duration::from_millis(50));
            }
        }
    }

    fn alive(pid: i32) -> bool {
        std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|s| !s.contains(") Z "))
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn pty_round_trip_arabic_resize_and_exit_code() {
        let mut live = Live::start("/bin/sh", &[]);
        live.session.write("echo 'مرحبا بالعالم' 42 items\n".as_bytes()).unwrap();
        live.wait_for("مرحبا بالعالم 42 items");
        // البيئة التي تراها البرامج، وتغيير الحجم يصلها
        live.session.write(b"echo $TERM-$COLORTERM; stty size\n").unwrap();
        live.wait_for("xterm-256color-truecolor");
        live.wait_for("12 60");
        live.session.resize(20, 100).unwrap();
        live.session.write(b"stty size\n").unwrap();
        live.wait_for("20 100");
        // الصدفة تنتهي بنفسها: يصل رمز خروجها
        live.session.write(b"exit 7\n").unwrap();
        let start = Instant::now();
        while live.exit.is_none() && start.elapsed() < Duration::from_secs(10) {
            live.pump(Duration::from_millis(50));
        }
        assert_eq!(live.exit, Some(Some(7)));
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn closing_kills_the_shell_and_everything_it_started() {
        let mut live = Live::start("/bin/sh", &[]);
        // مهمة في الخلفية، وبرنامج في الواجهة له ابن: ثلاثة أنواع من الأبناء
        live.session.write(b"sleep 300 & echo bg=$!\n").unwrap();
        live.wait_for("bg=");
        live.session.write(b"sh -c 'sleep 301 & echo child=$!; wait'\n").unwrap();
        live.wait_for("child=");
        let text = live.text();
        let pid_after = |key: &str| -> i32 {
            text.rsplit(key).next().unwrap().chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap()
        };
        let (background, child) = (pid_after("bg="), pid_after("child="));
        let shell = live.session.pid().unwrap() as i32;
        assert!(alive(shell) && alive(background) && alive(child));
        assert!(live.session.busy(), "برنامج يعمل في الواجهة");

        drop(live.session);
        let start = Instant::now();
        while (alive(shell) || alive(background) || alive(child)) && start.elapsed() < Duration::from_secs(5) {
            thread::sleep(Duration::from_millis(50));
        }
        assert!(!alive(shell), "الصدفة ما زالت تعمل");
        assert!(!alive(background), "مهمة الخلفية يتيمة");
        assert!(!alive(child), "ابن البرنامج الجاري يتيم");
    }
}
