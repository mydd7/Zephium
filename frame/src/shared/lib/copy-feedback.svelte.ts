type Attempt = { key: unknown; state: "pending" | "copied" | "failed" };

/** A write belongs to the displayed result. A new result or another Copy retires its feedback. */
export function copyFeedback(source: () => unknown) {
  let last = $state.raw<Attempt>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function reset() {
    clearTimeout(timer);
    last = undefined;
  }
  $effect(() => {
    source();
    return reset;
  });

  function state(key?: unknown) {
    return last && last.key === key ? last.state : "idle";
  }
  async function write(text: string, key?: unknown) {
    if (state(key) === "pending") return;
    clearTimeout(timer);
    const attempt: Attempt = { key, state: "pending" };
    last = attempt;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      if (last === attempt) last = { key, state: "failed" };
      return;
    }
    if (last !== attempt) return;
    last = { key, state: "copied" };
    timer = setTimeout(reset, 1600);
  }
  return { state, write };
}
