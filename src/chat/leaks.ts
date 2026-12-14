/**
 * Служебные метки Gemma, которые просачиваются в текст ответа.
 *
 * Зачем: после вызова инструмента gemma иногда печатает конец блока рассуждений как текст —
 * строку «thought» и затем «<channel|>» перед ответом. Человек видит это на экране, и оно
 * попадает в конспект.
 *
 * Как: `stripLeaks` чистит текст целиком (конспект, факты проверки); `createLeakFilter` делает
 * то же для потока. Он придерживает только начало строки, которое ещё может стать меткой, —
 * ответ продолжает идти потоком.
 */

/** Все формы метки; этот список используют и чистка целого текста, и фильтр потока. */
const MARKERS = [
  "<channel|>",
  "<|channel>",
  "<channel>",
  "<|channel|>",
] as const;
const THOUGHT = "thought";

const escapeRegExp = (text: string): string =>
  text.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&");
const MARKER_PATTERN = MARKERS.map(escapeRegExp).join("|");
const MARKER_RE = new RegExp(MARKER_PATTERN, "g");
const THOUGHT_BEFORE_MARKER_RE = new RegExp(
  `(^|\\n)[ \\t]*${THOUGHT}[ \\t]*\\n(?=[ \\t]*(?:${MARKER_PATTERN}))`,
  "g",
);

const removeMarkers = (text: string): string => text.replace(MARKER_RE, "");

/** Текст целиком без просочившихся меток и строки «thought» перед ними. */
export const stripLeaks = (text: string): string =>
  removeMarkers(text.replace(THOUGHT_BEFORE_MARKER_RE, "$1"));

const startsWithMarker = (text: string): string | undefined =>
  MARKERS.find((m) => text.startsWith(m));
const mayBecomeMarker = (text: string): boolean =>
  MARKERS.some((m) => m.startsWith(text));

export interface LeakFilter {
  readonly push: (delta: string) => void;
  /** Выпускает придержанное: поток закончился. */
  readonly end: () => void;
}

/** Что делать с началом строки: выпустить, ждать продолжения или выкинуть утечку. */
type LineStart =
  | { readonly kind: "emit" }
  | { readonly kind: "wait" }
  | { readonly kind: "drop"; readonly rest: string };

/** `text` начинает строку; `final` — больше текста не будет. */
function judgeLineStart(text: string, final: boolean): LineStart {
  const trimmed = text.trimStart();
  const marker = startsWithMarker(trimmed);
  if (marker !== undefined)
    return { kind: "drop", rest: trimmed.slice(marker.length) };
  if (!final && (mayBecomeMarker(trimmed) || THOUGHT.startsWith(trimmed)))
    return { kind: "wait" };
  if (!trimmed.startsWith(THOUGHT)) return { kind: "emit" };

  const after = trimmed.slice(THOUGHT.length);
  const newline = after.indexOf("\n");
  const restOfLine = newline < 0 ? after : after.slice(0, newline);
  if (restOfLine.trim() !== "") return { kind: "emit" };
  if (newline < 0) return final ? { kind: "emit" } : { kind: "wait" };
  const next = after.slice(newline + 1);
  if (startsWithMarker(next.trimStart()) !== undefined)
    return { kind: "drop", rest: next };
  if (!final && mayBecomeMarker(next.trimStart())) return { kind: "wait" };
  return { kind: "emit" };
}

export function createLeakFilter(emit: (text: string) => void): LeakFilter {
  let pending = "";
  let atLineStart = true;

  const drain = (final: boolean): void => {
    while (pending !== "") {
      if (atLineStart) {
        const verdict = judgeLineStart(pending, final);
        if (verdict.kind === "wait") return;
        if (verdict.kind === "drop") {
          pending = verdict.rest;
          continue;
        }
        atLineStart = false;
      }
      const newline = pending.indexOf("\n");
      const piece = newline < 0 ? pending : pending.slice(0, newline + 1);
      emit(removeMarkers(piece));
      pending = pending.slice(piece.length);
      atLineStart = newline >= 0;
    }
  };

  return {
    push: (delta) => {
      pending += delta;
      drain(false);
    },
    end: () => drain(true),
  };
}
