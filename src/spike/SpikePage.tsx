// صفحة تجربة الطرفية (spike). لا تُحمَّل إلا مع VITE_TERMINAL_SPIKE=1؛ لا علاقة لها بزر التشغيل ولا بالمحرر.
// PTY واحد يشغّل صدفة المستخدم، وله عارضان جنباً إلى جنب: عناصر نص عادية (المقترح)، و xterm.js (للمقارنة).
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { DomTerminal, Line, Snapshot } from "./DomTerminal";
import { XtermBaseline } from "./XtermBaseline";
import "./spike.css";

export interface SpikeHooks {
  id: () => number | null;
  snapshot: () => Snapshot | null;
  /** عدد اللقطات المستلمة حتى الآن (للقياس). */
  frames: () => number;
  exited: () => boolean;
}

export default function SpikePage() {
  const [id, setId] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [size, setSize] = useState({ cols: 0, rows: 0 });
  const [exited, setExited] = useState(false);
  const [baseline, setBaseline] = useState(true);
  const state = useRef({
    id: null as number | null, snapshot: null as Snapshot | null, lines: [] as (Line | undefined)[], frames: 0, exited: false,
  });

  // الحجم الأول يفتح الـ PTY؛ وما بعده يغيّر حجمه (فتصل SIGWINCH للبرنامج الجاري)
  useEffect(() => {
    if (size.cols === 0) return;
    if (state.current.id === null) {
      const cwd = (import.meta.env.VITE_SPIKE_CWD as string | undefined) ?? null;
      void invoke<number>("term_open", { cols: size.cols, rows: size.rows, cwd, raw: true }).then((opened) => {
        state.current.id = opened;
        setId(opened);
      });
    } else {
      void invoke("term_resize", { id: state.current.id, cols: size.cols, rows: size.rows });
    }
  }, [size]);

  useEffect(() => {
    const offs: Array<() => void> = [];
    void listen<Snapshot>("term-screen", ({ payload }) => {
      if (payload.id !== state.current.id) return;
      // اللقطة تحمل ما تغيّر من الأسطر فقط: تُطبَّق على نموذج الشاشة الكامل، والأسطر التي لم تتغير
      // تحتفظ بهويتها فلا يُعاد رسمها
      const held = state.current.lines;
      const lines = held.length === payload.rows ? held.slice() : new Array<Line | undefined>(payload.rows).fill(undefined);
      for (const line of payload.lines) lines[line.y] = line;
      state.current.lines = lines;
      const screen = { ...payload, all: lines };
      state.current.snapshot = screen;
      state.current.frames++;
      setSnapshot(screen);
    }).then((un) => offs.push(un));
    void listen<number>("term-exit", ({ payload }) => {
      if (payload !== state.current.id) return;
      state.current.exited = true;
      setExited(true);
    }).then((un) => offs.push(un));
    (window as unknown as { __spike: SpikeHooks }).__spike = {
      id: () => state.current.id, snapshot: () => state.current.snapshot,
      frames: () => state.current.frames, exited: () => state.current.exited,
    };
    return () => offs.forEach((un) => un());
  }, []);

  return (
    <div className="spike-root">
      <div className="spike-bar">
        <b>تجربة الطرفية (spike)</b>
        <span>PTY واحد: {id === null ? "…" : `#${id}`} · {size.cols}×{size.rows}{exited ? " · انتهت الصدفة" : ""}</span>
        <span className="spike-hint">نسخ Ctrl+Shift+C · لصق Ctrl+Shift+V</span>
        <label><input type="checkbox" checked={baseline} onChange={(e) => setBaseline(e.target.checked)} /> xterm.js للمقارنة</label>
      </div>
      <div className="spike-pane">
        <div className="spike-label">عناصر نص عادية (span لكل مقطع) — المتصفح يصل ويرتّب</div>
        <DomTerminal id={id} snapshot={snapshot} onSize={(cols, rows) => setSize((s) => (s.cols === cols && s.rows === rows ? s : { cols, rows }))} />
      </div>
      {baseline && (
        <div className="spike-pane">
          <div className="spike-label">xterm.js على الـ PTY نفسه — خط أساس للمقارنة</div>
          <XtermBaseline id={id} cols={size.cols} rows={size.rows} />
        </div>
      )}
    </div>
  );
}
