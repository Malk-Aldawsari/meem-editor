//! تجربة (spike): طرفية حقيقية. PTY يشغّل صدفة المستخدم، وحالة الشاشة (الشبكة، المؤشر، السمات،
//! الشاشة البديلة) من مكتبة vt100 — لا محاكي VT مكتوب هنا. الواجهة تستقبل لقطات الشاشة أسطراً
//! من مقاطع نصية (ليتولى المتصفح وصل الحروف العربية واتجاهها)، وتستقبل البايتات الخام أيضاً إن
//! طلبتها (لصفحة المقارنة بـ xterm.js على الـ PTY نفسه).
//!
//! الأحداث:  "term-screen" لقطة (الأسطر التي تغيّرت فقط)   "term-raw" بايتات base64   "term-exit"

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use base64::Engine;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::AppState;

const SCROLLBACK: usize = 5000;
/// أقل فاصل بين لقطتين: برنامج يطبع بغزارة يُعرض آخر حاله لا كل سطر مرّ.
const FRAME: Duration = Duration::from_millis(16);

struct Term {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    parser: Arc<Mutex<vt100::Parser>>,
    dirty: Arc<AtomicBool>,
    /// يُصفَّر لتُرسل كل الأسطر من جديد (بعد تغيير الحجم أو طلب الواجهة).
    full: Arc<AtomicBool>,
    closed: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct Terminals {
    map: Mutex<HashMap<u64, Term>>,
    next: AtomicU64,
}

impl Terminals {
    pub fn kill_all(&self) {
        for (_, mut term) in self.map.lock().unwrap().drain() {
            term.closed.store(true, Ordering::SeqCst);
            let _ = term.killer.kill();
        }
    }
}

/// مقطع من سطر: خلايا متتالية بالسمات نفسها.
#[derive(Serialize, Clone, PartialEq)]
struct Run {
    /// أول عمود، وعدد الأعمدة التي يشغلها المقطع.
    c: u16,
    w: u16,
    t: String,
    /// إزاحة كل خلية داخل النص (بوحدات UTF-16)؛ تُحذف حين كل خلية حرف واحد بعرض عمود (الإزاحة = رقم الخلية).
    #[serde(skip_serializing_if = "Option::is_none")]
    o: Option<Vec<u16>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fg: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bg: Option<String>,
    /// سمات: b عريض، d باهت، i مائل، u تحته خط، v معكوس.
    #[serde(skip_serializing_if = "String::is_empty")]
    a: String,
}

#[derive(Serialize, Clone)]
struct Line {
    y: u16,
    runs: Vec<Run>,
    /// السطر يكمل في الذي بعده (التفاف لا نهاية سطر).
    wrapped: bool,
}

#[derive(Serialize, Clone)]
struct Snapshot {
    id: u64,
    rows: u16,
    cols: u16,
    cursor: (u16, u16),
    hide_cursor: bool,
    alternate: bool,
    application_cursor: bool,
    bracketed_paste: bool,
    scrollback: usize,
    lines: Vec<Line>,
}

fn color(c: vt100::Color) -> Option<String> {
    match c {
        vt100::Color::Default => None,
        vt100::Color::Idx(i) => Some(i.to_string()),
        vt100::Color::Rgb(r, g, b) => Some(format!("#{r:02x}{g:02x}{b:02x}")),
    }
}

fn attrs(cell: &vt100::Cell) -> String {
    let mut a = String::new();
    for (on, ch) in [(cell.bold(), 'b'), (cell.dim(), 'd'), (cell.italic(), 'i'), (cell.underline(), 'u'), (cell.inverse(), 'v')] {
        if on {
            a.push(ch);
        }
    }
    a
}

/// سطر الشاشة مقاطعَ متتالية بالسمات نفسها؛ الخلايا الفارغة في آخره تُحذف.
fn line_runs(screen: &vt100::Screen, row: u16, cols: u16) -> Vec<Run> {
    let mut runs: Vec<Run> = Vec::new();
    let mut offsets: Vec<Vec<u16>> = Vec::new();
    let mut simple: Vec<bool> = Vec::new();
    for col in 0..cols {
        let Some(cell) = screen.cell(row, col) else { continue };
        if cell.is_wide_continuation() {
            continue;
        }
        let text = if cell.has_contents() { cell.contents() } else { " " };
        let width = if cell.is_wide() { 2 } else { 1 };
        let (fg, bg, a) = (color(cell.fgcolor()), color(cell.bgcolor()), attrs(cell));
        let same = runs.last().is_some_and(|r| r.fg == fg && r.bg == bg && r.a == a);
        if !same {
            runs.push(Run { c: col, w: 0, t: String::new(), o: None, fg, bg, a });
            offsets.push(Vec::new());
            simple.push(true);
        }
        let i = runs.len() - 1;
        offsets[i].push(runs[i].t.encode_utf16().count() as u16);
        if width != 1 || text.encode_utf16().count() != 1 {
            simple[i] = false;
        }
        runs[i].t.push_str(text);
        runs[i].w += width;
    }
    // ذيل السطر الفارغ بلا خلفية ولا سمات لا يُرسل
    if let Some(last) = runs.last_mut() {
        if last.bg.is_none() && !last.a.contains('v') && !last.a.contains('u') {
            let kept = last.t.trim_end_matches(' ').encode_utf16().count();
            let i = offsets.len() - 1;
            let cells = offsets[i].iter().filter(|&&o| (o as usize) < kept).count();
            last.t.truncate(last.t.trim_end_matches(' ').len());
            last.w = if simple[i] { cells as u16 } else { last.w - (offsets[i].len() - cells) as u16 };
            offsets[i].truncate(cells);
        }
    }
    for (i, run) in runs.iter_mut().enumerate() {
        if !simple[i] {
            run.o = Some(std::mem::take(&mut offsets[i]));
        }
    }
    runs.retain(|r| r.w > 0);
    runs
}

fn snapshot(id: u64, parser: &vt100::Parser, sent: &mut Vec<Option<(Vec<Run>, bool)>>, full: bool) -> Snapshot {
    let screen = parser.screen();
    let (rows, cols) = screen.size();
    if full || sent.len() != rows as usize {
        *sent = vec![None; rows as usize];
    }
    let mut lines = Vec::new();
    for y in 0..rows {
        let runs = line_runs(screen, y, cols);
        let wrapped = screen.row_wrapped(y);
        let now = Some((runs, wrapped));
        if sent[y as usize] != now {
            let (runs, wrapped) = now.clone().unwrap();
            lines.push(Line { y, runs, wrapped });
            sent[y as usize] = now;
        }
    }
    Snapshot {
        id, rows, cols,
        cursor: screen.cursor_position(),
        hide_cursor: screen.hide_cursor(),
        alternate: screen.alternate_screen(),
        application_cursor: screen.application_cursor(),
        bracketed_paste: screen.bracketed_paste(),
        scrollback: screen.scrollback(),
        lines,
    }
}

#[derive(Serialize, Clone)]
struct RawEvent {
    id: u64,
    data: String,
}

/// يفتح PTY ويشغّل فيه صدفة المستخدم ($SHELL). raw = أرسل البايتات الخام أيضاً (لصفحة xterm.js).
#[tauri::command]
pub fn term_open(
    app: AppHandle,
    state: State<AppState>,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    raw: bool,
) -> Result<u64, String> {
    let size = PtySize { rows: rows.max(2), cols: cols.max(2), pixel_width: 0, pixel_height: 0 };
    let pair = native_pty_system().openpty(size).map_err(|e| format!("تعذّر فتح PTY: {e}"))?;
    let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/sh".into());
    let mut cmd = CommandBuilder::new(&shell);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    let dir = cwd
        .filter(|d| std::path::Path::new(d).is_dir())
        .or_else(|| state.settings.lock().unwrap().project_dir.clone())
        .or_else(|| std::env::var("HOME").ok());
    if let Some(dir) = dir {
        cmd.cwd(dir);
    }
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| format!("تعذّر تشغيل الصدفة {shell}: {e}"))?;
    drop(pair.slave);
    let killer = child.clone_killer();
    let mut reader = pair.master.try_clone_reader().map_err(|e| format!("تعذّر قراءة PTY: {e}"))?;
    let writer = pair.master.take_writer().map_err(|e| format!("تعذّر الكتابة إلى PTY: {e}"))?;

    let id = state.terminals.next.fetch_add(1, Ordering::SeqCst) + 1;
    let parser = Arc::new(Mutex::new(vt100::Parser::new(size.rows, size.cols, SCROLLBACK)));
    let dirty = Arc::new(AtomicBool::new(true));
    let full = Arc::new(AtomicBool::new(true));
    let closed = Arc::new(AtomicBool::new(false));

    // القارئ: بايتات الصدفة ← حالة الشاشة (والبايتات الخام إن طُلبت)
    {
        let (parser, dirty, closed, app) = (Arc::clone(&parser), Arc::clone(&dirty), Arc::clone(&closed), app.clone());
        thread::spawn(move || {
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        parser.lock().unwrap().process(&buf[..n]);
                        dirty.store(true, Ordering::SeqCst);
                        if raw {
                            let data = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
                            let _ = app.emit("term-raw", RawEvent { id, data });
                        }
                    }
                }
            }
            let _ = child.wait();
            closed.store(true, Ordering::SeqCst);
            dirty.store(true, Ordering::SeqCst);
        });
    }
    // الراسم: لقطة كل إطار إن تغيّر شيء، بالأسطر التي تغيّرت فقط
    {
        let (parser, dirty, full, closed) = (Arc::clone(&parser), Arc::clone(&dirty), Arc::clone(&full), Arc::clone(&closed));
        thread::spawn(move || {
            let mut sent: Vec<Option<(Vec<Run>, bool)>> = Vec::new();
            loop {
                thread::sleep(FRAME);
                let done = closed.load(Ordering::SeqCst);
                if dirty.swap(false, Ordering::SeqCst) {
                    let all = full.swap(false, Ordering::SeqCst);
                    let snap = snapshot(id, &parser.lock().unwrap(), &mut sent, all);
                    let _ = app.emit("term-screen", snap);
                }
                if done {
                    let _ = app.emit("term-exit", id);
                    break;
                }
            }
        });
    }
    state.terminals.map.lock().unwrap().insert(id, Term { master: pair.master, writer, killer, parser, dirty, full, closed });
    Ok(id)
}

fn with_term<T>(state: &State<AppState>, id: u64, f: impl FnOnce(&mut Term) -> Result<T, String>) -> Result<T, String> {
    let mut map = state.terminals.map.lock().unwrap();
    f(map.get_mut(&id).ok_or("الطرفية أُغلقت")?)
}

/// بايتات من لوحة المفاتيح (أو اللصق) إلى الصدفة.
#[tauri::command]
pub fn term_write(state: State<AppState>, id: u64, data: String) -> Result<(), String> {
    with_term(&state, id, |t| {
        t.parser.lock().unwrap().screen_mut().set_scrollback(0);      // الكتابة تعيد العرض إلى آخر الشاشة
        t.writer.write_all(data.as_bytes()).and_then(|_| t.writer.flush()).map_err(|e| format!("تعذّرت الكتابة: {e}"))
    })
}

/// تغيير الحجم: الـ PTY (فتصل SIGWINCH للبرنامج الجاري) وحالة الشاشة معاً.
#[tauri::command]
pub fn term_resize(state: State<AppState>, id: u64, cols: u16, rows: u16) -> Result<(), String> {
    with_term(&state, id, |t| {
        let (rows, cols) = (rows.max(2), cols.max(2));
        t.master
            .resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
            .map_err(|e| format!("تعذّر تغيير حجم PTY: {e}"))?;
        t.parser.lock().unwrap().screen_mut().set_size(rows, cols);
        t.full.store(true, Ordering::SeqCst);
        t.dirty.store(true, Ordering::SeqCst);
        Ok(())
    })
}

/// التمرير في السجل: delta أسطر (موجب = للأقدم). redraw = أعد إرسال كل الأسطر.
#[tauri::command]
pub fn term_scroll(state: State<AppState>, id: u64, delta: i64, redraw: bool) -> Result<(), String> {
    with_term(&state, id, |t| {
        let mut parser = t.parser.lock().unwrap();
        let now = parser.screen().scrollback() as i64;
        parser.screen_mut().set_scrollback((now + delta).max(0) as usize);
        if redraw {
            t.full.store(true, Ordering::SeqCst);
        }
        t.dirty.store(true, Ordering::SeqCst);
        Ok(())
    })
}

#[tauri::command]
pub fn term_close(state: State<AppState>, id: u64) {
    if let Some(mut term) = state.terminals.map.lock().unwrap().remove(&id) {
        term.closed.store(true, Ordering::SeqCst);
        let _ = term.killer.kill();
    }
}

/// نص الحافظة (للصق بـ Ctrl+Shift+V). حل مؤقت للتجربة: يستعمل أداة النظام؛ البناء الفعلي يحتاج إضافة
/// الحافظة في Tauri (tauri-plugin-clipboard-manager) بدل الاعتماد على xclip أو wl-paste.
#[tauri::command]
pub fn term_clipboard() -> Result<String, String> {
    for (program, args) in [("wl-paste", &["--no-newline"][..]), ("xclip", &["-o", "-selection", "clipboard"][..])] {
        if let Ok(out) = std::process::Command::new(program).args(args).output() {
            if out.status.success() {
                return Ok(String::from_utf8_lossy(&out.stdout).to_string());
            }
        }
    }
    Err("تعذّرت قراءة الحافظة (لا wl-paste ولا xclip)".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn runs_of(bytes: &[u8]) -> Vec<Run> {
        let mut parser = vt100::Parser::new(4, 40, 0);
        parser.process(bytes);
        line_runs(parser.screen(), 0, 40)
    }

    #[test]
    fn groups_cells_by_attributes_and_trims_blank_tail() {
        let runs = runs_of("ab\x1b[1;31mcd\x1b[0m  ".as_bytes());
        assert_eq!(runs.len(), 2);
        assert_eq!((runs[0].c, runs[0].w, runs[0].t.as_str(), runs[0].a.as_str()), (0, 2, "ab", ""));
        assert_eq!((runs[1].c, runs[1].w, runs[1].t.as_str(), runs[1].a.as_str()), (2, 2, "cd", "b"));
        assert_eq!(runs[1].fg.as_deref(), Some("1"));
        assert!(runs_of(b"").is_empty());
    }

    #[test]
    fn arabic_stays_in_logical_order_one_cell_per_letter() {
        let runs = runs_of("echo مرحبا 5".as_bytes());
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].t, "echo مرحبا 5");
        assert_eq!(runs[0].w, 12);
        assert!(runs[0].o.is_none());
    }

    #[test]
    fn combining_marks_and_wide_cells_carry_offsets() {
        let runs = runs_of("مَد漢x".as_bytes());
        assert_eq!(runs[0].t, "مَد漢x");
        // م+فتحة خلية واحدة (وحدتان)، د، 漢 خليتان، x
        assert_eq!(runs[0].w, 5);
        assert_eq!(runs[0].o.as_deref(), Some(&[0u16, 2, 3, 4][..]));
    }
}
