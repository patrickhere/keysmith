import { useKeyboard, usePaste, useTerminalDimensions } from "@opentui/solid";
import { createSignal, For, Match, onCleanup, Show, Switch } from "solid-js";

export type Tone = "info" | "ok" | "warn" | "err" | "dim";
export type Choice<T> = { name: string; value: T; description?: string };
type Capture = { text: string; enter: boolean };

type Prompt =
  | { kind: "text"; label: string; initial: string; resolve: (v: string | null) => void }
  | { kind: "secret"; label: string; resolve: (v: string | null) => void }
  | { kind: "capture"; label: string; resolve: (v: Capture | null) => void }
  | { kind: "choice"; label: string; options: Choice<unknown>[]; resolve: (v: unknown) => void }
  | { kind: "busy"; label: string }
  | { kind: "wait"; label: string; resolve: (v: null) => void };

const ACCENT = "#c9a227";
const TONES: Record<Tone, string> = {
  info: "#d4d4d4",
  ok: "#8fbf6a",
  warn: "#e2b54d",
  err: "#e07060",
  dim: "#808080",
};

const [title, setTitle] = createSignal("");
const [notice, setNotice] = createSignal("");
const [lines, setLines] = createSignal<{ text: string; tone: Tone }[]>([]);
const [prompt, setPrompt] = createSignal<Prompt | null>(null);
// shared so "type it again" keeps whatever the first prompt was switched to
const [reveal, setReveal] = createSignal(false);

function ask<T>(make: (resolve: (v: T) => void) => Prompt): Promise<T> {
  return new Promise((resolve) => {
    setPrompt(
      make((v: T) => {
        setPrompt(null);
        resolve(v);
      }),
    );
  });
}

export const ui = {
  screen(name: string) {
    setTitle(name);
    setLines([]);
    setReveal(false);
  },
  notice(text: string) {
    setNotice(text);
  },
  say(text: string, tone: Tone = "info") {
    setLines((l) => [...l, { text, tone }]);
  },
  text(label: string, initial = ""): Promise<string | null> {
    return ask((resolve) => ({ kind: "text", label, initial, resolve }));
  },
  secret(label: string): Promise<string | null> {
    return ask((resolve) => ({ kind: "secret", label, resolve }));
  },
  capture(label: string): Promise<Capture | null> {
    return ask((resolve) => ({ kind: "capture", label, resolve }));
  },
  // interrupt gives up on this prompt (null, like esc) if it is still the one on screen
  choose<T>(label: string, options: Choice<T>[], interrupt?: Promise<unknown>): Promise<T | null> {
    return ask((resolve) => {
      const p: Prompt = { kind: "choice", label, options, resolve: resolve as (v: unknown) => void };
      void interrupt?.then(() => {
        if (prompt() === p) resolve(null as T);
      });
      return p;
    });
  },
  // null means esc, which callers treat as cancel
  confirm(label: string, yesFirst = false): Promise<boolean | null> {
    const yes = { name: "yes", value: true };
    const no = { name: "no", value: false };
    return ui.choose(label, yesFirst ? [yes, no] : [no, yes]);
  },
  async pause(label = "done") {
    await ui.choose(label, [{ name: "back", value: true }]);
  },
  // polls until it returns a value; esc gives null. an unanswered poll after esc is dropped
  async wait<T>(label: string, poll: () => Promise<T | undefined>, ms: number): Promise<T | null> {
    let live = true;
    const cancelled = new Promise<null>((resolve) => {
      setPrompt({ kind: "wait", label, resolve: () => { live = false; setPrompt(null); resolve(null); } });
    });
    const found = (async () => {
      while (live) {
        const v = await poll();
        if (!live) return null;
        if (v !== undefined) {
          live = false;
          setPrompt(null);
          return v;
        }
        await Bun.sleep(ms);
      }
      return null;
    })();
    return Promise.race([cancelled, found]);
  },
  async busy<T>(label: string, work: () => Promise<T>): Promise<T> {
    setPrompt({ kind: "busy", label });
    try {
      return await work();
    } finally {
      setPrompt(null);
    }
  },
  relabel(label: string) {
    if (prompt()?.kind === "busy") setPrompt({ kind: "busy", label });
  },
};

function TextPrompt(props: { p: Extract<Prompt, { kind: "text" }> }) {
  return (
    <box flexDirection="column">
      <text fg={ACCENT}>{props.p.label}</text>
      <input focused scrollMargin={0} value={props.p.initial} onSubmit={(v: string) => props.p.resolve(v.trim())} />
    </box>
  );
}

// opentui's input has no masking, so this keeps the secret in a signal and only draws stars
function SecretPrompt(props: { p: Extract<Prompt, { kind: "secret" }> }) {
  const [secret, setSecret] = createSignal("");
  onCleanup(() => setSecret(""));
  usePaste((event) => {
    event.preventDefault();
    if (event.metadata?.kind === "binary") return;
    // copying a whole line from notepad brings its line break along
    const value = new TextDecoder().decode(event.bytes).replace(/[\r\n]+$/, "");
    if (!/\p{Cc}/u.test(value)) setSecret((s) => s + value);
  });
  useKeyboard((key) => {
    if (key.ctrl || key.meta || key.name === "escape") return;
    key.preventDefault();
    if (key.name === "tab") {
      setReveal((r) => !r);
    } else if (key.name === "return" || key.name === "kpenter" || key.name === "linefeed") {
      const value = secret();
      setSecret("");
      props.p.resolve(value);
    } else if (key.name === "backspace") {
      setSecret((s) => s.slice(0, -1));
    } else if (key.sequence && !/\p{Cc}/u.test(key.sequence)) {
      setSecret((s) => s + key.sequence);
    }
  });
  return (
    <box flexDirection="column">
      <text fg={ACCENT}>{props.p.label}</text>
      <text>{(reveal() ? secret() : "*".repeat(secret().length)) || " "}</text>
      <text fg={TONES.dim}>{reveal() ? "tab hides it" : "tab shows what you type"}</text>
    </box>
  );
}

function CapturePrompt(props: { p: Extract<Prompt, { kind: "capture" }> }) {
  let text = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const [length, setLength] = createSignal(0);
  const finish = (enter: boolean) => props.p.resolve({ text, enter });
  onCleanup(() => {
    clearTimeout(timer);
    text = "";
  });
  useKeyboard((key) => {
    if (key.ctrl || key.meta || key.name === "escape") return;
    key.preventDefault();
    if (key.name === "return" || key.name === "kpenter" || key.name === "linefeed") {
      finish(true);
      return;
    }
    if (key.name === "tab") text += "\t";
    else if (key.sequence && !/\p{Cc}/u.test(key.sequence)) text += key.sequence;
    else return;
    setLength([...text].length);
    clearTimeout(timer);
    timer = setTimeout(() => finish(false), 1500);
  });
  return (
    <box flexDirection="column">
      <text fg={ACCENT}>{props.p.label}</text>
      <text>{".".repeat(length()) || " "}</text>
      <text fg={TONES.dim}>touch the key now. esc cancels</text>
    </box>
  );
}

function ChoicePrompt(props: { p: Extract<Prompt, { kind: "choice" }> }) {
  const options = props.p.options.map((o) => ({ name: o.name, description: o.description ?? "", value: o.value }));
  const withDesc = options.some((o) => o.description);
  return (
    <box flexDirection="column">
      <text fg={ACCENT}>{props.p.label}</text>
      <select
        focused
        options={options}
        showDescription={withDesc}
        height={Math.min(options.length * (withDesc ? 2 : 1), 16)}
        selectedTextColor="#000000"
        selectedBackgroundColor={ACCENT}
        onSelect={(_i: number, o: { value?: unknown } | null) => {
          if (o) props.p.resolve(o.value);
        }}
      />
    </box>
  );
}

export function App() {
  const dims = useTerminalDimensions();
  useKeyboard((key) => {
    const p = prompt();
    if (key.name === "escape" && p && p.kind !== "busy") p.resolve(null);
  });
  return (
    <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingTop={1} width="100%" height="100%">
      <ascii_font text="keysmith" font={dims().width >= 70 ? "block" : "tiny"} color={ACCENT} flexShrink={0} />
      <text fg={TONES.dim} flexShrink={0}>{title()}</text>
      <Show when={notice()}>
        <text fg={ACCENT} flexShrink={0}>{notice()}</text>
      </Show>
      <scrollbox flexGrow={1} stickyScroll stickyStart="bottom" marginTop={1}>
        <For each={lines()}>{(l) => <text fg={TONES[l.tone]}>{l.text}</text>}</For>
      </scrollbox>
      <box flexDirection="column" flexShrink={0} marginTop={1}>
        <Show when={prompt()} keyed>
        {(p) => (
          <Switch>
            <Match when={p.kind === "text"}>
              <TextPrompt p={p as Extract<Prompt, { kind: "text" }>} />
            </Match>
            <Match when={p.kind === "secret"}>
              <SecretPrompt p={p as Extract<Prompt, { kind: "secret" }>} />
            </Match>
            <Match when={p.kind === "capture"}>
              <CapturePrompt p={p as Extract<Prompt, { kind: "capture" }>} />
            </Match>
            <Match when={p.kind === "choice"}>
              <ChoicePrompt p={p as Extract<Prompt, { kind: "choice" }>} />
            </Match>
            <Match when={p.kind === "busy"}>
              <text fg={TONES.dim}>{p.label}...</text>
            </Match>
            <Match when={p.kind === "wait"}>
              <text fg={ACCENT}>{p.label}</text>
            </Match>
          </Switch>
        )}
        </Show>
      </box>
      <text fg={TONES.dim} marginTop={1} flexShrink={0}>
        arrows and enter to pick, esc goes back, ctrl+c quits
      </text>
    </box>
  );
}
