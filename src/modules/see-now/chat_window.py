"""Small Tk chat window for the Aurabot see-now owner conversation."""

import json
import queue
import sys
import threading
import tkinter as tk
from tkinter import scrolledtext


def main():
    root = tk.Tk()
    root.title("看屏幕 · 主人私聊")
    root.geometry("420x520")
    root.minsize(320, 360)
    root.configure(bg="#17191d")

    transcript = scrolledtext.ScrolledText(
        root, wrap="word", state="disabled", bg="#202329", fg="#e5e8ed",
        insertbackground="#ffffff", relief="flat", padx=12, pady=10,
    )
    transcript.pack(fill="both", expand=True, padx=10, pady=(10, 6))
    transcript.tag_configure("owner", foreground="#82b8ff", spacing1=8)
    transcript.tag_configure("assistant", foreground="#e5e8ed", spacing1=8)
    transcript.tag_configure("notice", foreground="#e4b76b", spacing1=4)

    status = tk.StringVar(value="连接到 Aurabot 主人会话")
    tk.Label(root, textvariable=status, anchor="w", bg="#17191d", fg="#9299a5").pack(
        fill="x", padx=12, pady=(0, 4)
    )
    bottom = tk.Frame(root, bg="#17191d")
    bottom.pack(fill="x", padx=10, pady=(0, 10))
    entry = tk.Entry(bottom, bg="#25282e", fg="#ffffff", insertbackground="#ffffff", relief="flat")
    entry.pack(side="left", fill="x", expand=True, ipady=9, padx=(0, 8))
    send = tk.Button(bottom, text="发送", command=lambda: submit(), bg="#3478c9", fg="#ffffff",
                     activebackground="#4388d6", relief="flat", padx=14)
    send.pack(side="right", fill="y")

    incoming = queue.Queue()
    shutting_down = threading.Event()

    def emit(event):
        sys.stdout.write(json.dumps(event, ensure_ascii=False) + "\n")
        sys.stdout.flush()

    def append(text, tag):
        transcript.configure(state="normal")
        transcript.insert("end", text.strip() + "\n", tag)
        transcript.see("end")
        transcript.configure(state="disabled")

    def submit(_event=None):
        text = entry.get().strip()
        if not text or str(send.cget("state")) == "disabled":
            return "break"
        entry.delete(0, "end")
        append("你：" + text, "owner")
        send.configure(state="disabled")
        status.set("正在回复…")
        emit({"type": "message", "text": text})
        return "break"

    def read_stdin():
        for line in sys.stdin:
            try:
                incoming.put(json.loads(line))
            except (ValueError, TypeError):
                continue
        if not shutting_down.is_set():
            incoming.put({"type": "close"})

    def drain():
        try:
            while True:
                event = incoming.get_nowait()
                kind = event.get("type")
                if kind == "reply":
                    append("大肥鱼：" + str(event.get("text", "")), "assistant")
                    send.configure(state="normal")
                    status.set("已连接")
                elif kind == "error":
                    append("未发送：" + str(event.get("text", "操作失败")), "notice")
                    send.configure(state="normal")
                    status.set("发送失败")
                elif kind == "busy":
                    is_busy = bool(event.get("busy"))
                    send.configure(state="disabled" if is_busy else "normal")
                    status.set("正在回复…" if is_busy else "已连接")
                elif kind == "close":
                    shutting_down.set()
                    root.destroy()
                    return
        except queue.Empty:
            pass
        root.after(100, drain)

    entry.bind("<Return>", submit)
    root.protocol("WM_DELETE_WINDOW", lambda: (emit({"type": "close"}), root.destroy()))
    threading.Thread(target=read_stdin, daemon=True).start()
    entry.focus_set()
    root.after(100, drain)
    root.mainloop()
    shutting_down.set()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr, flush=True)
        raise SystemExit(1)
