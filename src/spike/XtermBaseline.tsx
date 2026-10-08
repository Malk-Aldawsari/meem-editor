// خط أساس للمقارنة فقط: xterm.js على الـ PTY نفسه (البايتات الخام)، لنرى ما يفعله بالعربية.
import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

interface Props { id: number | null; cols: number; rows: number; fontSize?: number }

export function XtermBaseline({ id, cols, rows, fontSize = 15 }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);

  useEffect(() => {
    if (id === null || !host.current) return;
    const t = new Terminal({
      cols, rows, fontSize, fontFamily: '"DejaVu Sans Mono", monospace', scrollback: 5000,
      theme: { background: "#101010", foreground: "#d4d4d4" },
    });
    t.open(host.current);
    term.current = t;
    (window as unknown as Record<string, unknown>).__xterm = t;
    const typed = t.onData((data) => void invoke("term_write", { id, data }));
    let off: (() => void) | undefined;
    void listen<{ id: number; data: string }>("term-raw", ({ payload }) => {
      if (payload.id !== id) return;
      const bin = atob(payload.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      t.write(bytes);
    }).then((un) => { off = un; });
    return () => {
      typed.dispose();
      off?.();
      t.dispose();
      term.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    term.current?.resize(Math.max(2, cols), Math.max(2, rows));
  }, [cols, rows]);

  return <div ref={host} className="xterm-host" data-testid="xterm-baseline" />;
}
